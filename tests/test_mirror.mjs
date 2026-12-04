// suite: mirror (the GitHub mirror daemon: its cycle, store, reads, waits and service)
// layer: L2
// covers: desk/bin/mirror/*.mjs
// The mirror's cycle against a stub GitHub (a function standing in for gh: scripted GraphQL pages,
// more than 100 PRs, ETag'd list reads answered 304, rate-limit buckets) on a fake clock; the wait on
// a real file watch; the service installed through fake launchctl and systemctl. Scratch directory
// only: nothing touches GitHub, launchd, systemd or your real ~/.claude.
import { spawnSync } from 'node:child_process';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('mirror-');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'mirror', 'mirror.mjs');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const M = await import('../desk/bin/mirror/mirror.mjs');
const S = await import('../desk/bin/mirror/store.mjs');

// ---- the stub GitHub ----------------------------------------------------------------------------
// One repo's open PRs as GraphQL nodes; the list's ETag changes whenever they do. Each answer carries
// its bucket's rate-limit headers, as GitHub's do.
const node = (n, { running = false, threads = 0, head = `sha${n}`, check = 'SUCCESS' } = {}) => ({
  number: n, title: `PR ${n}`, isDraft: false, author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main',
  updatedAt: '2026-12-03T00:00:00Z', mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: null, autoMergeRequest: null,
  latestReviews: { nodes: [] },
  reviewThreads: { totalCount: threads, pageInfo: { hasNextPage: threads > 20, endCursor: threads > 20 ? `t${n}` : null },
    nodes: Array.from({ length: Math.min(threads, 20) }, (_, i) => ({ isResolved: i % 2 === 0 })) },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: running ? 'PENDING' : check,
    contexts: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'CheckRun', name: 'tests', status: running ? 'IN_PROGRESS' : 'COMPLETED', conclusion: running ? null : check }] } } } }] },
});
// `refused(token)` answers 401 for a read made with that GH_TOKEN; `tokens` keeps each read's GH_TOKEN
// and DESK_GH_IDENTITY (null for the gh login).
function github(prs, { threadsFail = false, refused = () => false } = {}) {
  const w = { prs, version: 1, calls: [], tokens: [], buckets: { core: { limit: 5000, remaining: 4000, reset: 2000000000 }, graphql: { limit: 5000, remaining: 4000, reset: 2000000000 } }, threadsFail };
  const answer = (status, resource, body, extra = []) => {
    const b = w.buckets[resource];
    b.remaining = Math.max(0, b.remaining - (status === 304 ? 0 : 1));
    const head = [`HTTP/2.0 ${status} X`, ...extra, `X-Ratelimit-Limit: ${b.limit}`, `X-Ratelimit-Remaining: ${b.remaining}`, `X-Ratelimit-Reset: ${b.reset}`, `X-Ratelimit-Resource: ${resource}`];
    return { status: status === 200 ? 0 : 1, stdout: `${head.join('\r\n')}\r\n\r\n${body == null ? '' : JSON.stringify(body)}`, stderr: '' };
  };
  w.change = (fn) => { fn(w.prs); w.version++; };
  w.run = (args, env) => {
    w.tokens.push({ token: env?.GH_TOKEN ?? null, identity: env?.DESK_GH_IDENTITY ?? null });
    if (env?.GH_TOKEN && refused(env.GH_TOKEN)) {
      w.calls.push({ kind: 'refused', token: env.GH_TOKEN });
      return { status: 1, stdout: 'HTTP/2.0 401 Unauthorized\r\n\r\n{"message":"Bad credentials"}', stderr: 'gh: Bad credentials (HTTP 401)' };
    }
    if (args[0] === 'api' && args[1] === '-i' && /\/pulls\?/.test(args[2])) {
      const h = args[args.indexOf('-H') + 1] ?? '';
      const etag = `"v${w.version}"`;
      const status = args.includes('-H') && h === `If-None-Match: ${etag}` ? 304 : 200;
      w.calls.push({ kind: 'list', status });
      return answer(status, 'core', status === 200 ? w.prs.length : null, [`Etag: ${etag}`]);
    }
    const query = args.find((a) => a.startsWith('query='))?.slice(6) ?? '';
    const after = args.find((a) => a.startsWith('after='))?.slice(6) ?? null;
    if (/pullRequest\(number: (\d+)\)/.test(query)) {
      const n = Number(/pullRequest\(number: (\d+)\)/.exec(query)[1]);
      w.calls.push({ kind: 'threads', n, after });
      if (w.threadsFail) return answer(502, 'graphql', { message: 'Bad gateway' });
      const p = w.prs.find((x) => x.number === n);
      const rest = Array.from({ length: p.reviewThreads.totalCount - 20 }, () => ({ isResolved: false }));
      return answer(200, 'graphql', { data: { rateLimit: { cost: 1 }, repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: rest } } } } });
    }
    const from = after ? Number(after.slice(1)) : 0;
    w.calls.push({ kind: 'snapshot', after });
    const page = w.prs.slice(from, from + 100);
    const more = from + 100 < w.prs.length;
    return answer(200, 'graphql', { data: { rateLimit: { cost: 3 }, repository: { pullRequests: { pageInfo: { hasNextPage: more, endCursor: more ? `c${from + 100}` : null }, nodes: page } } } });
  };
  return w;
}

const T0 = Date.parse('2026-12-03T10:00:00Z');
const at = (min) => T0 + min * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
let logs = [];
const log = (l) => logs.push(l);
const REPO = { slug: 'acme__widgets', ghRepo: 'acme/widgets' };
// Marks the test process itself as the running daemon, started at `started`.
const daemonAt = (root, started, on = true, cycle = started) => S.writeMirror({ pid: process.pid, started_at: iso(started), cycle_at: iso(cycle), on }, root);
const cycleAt = (root, w, min, started = T0) => M.cycle({ repos: [REPO], root, now: at(min), run: w.run, log, rand: () => 0.5, startedAt: iso(started) });

// ---- AC1: one snapshot a cycle while checks run, every open PR past the first 100 ---------------------
{
  const root = join(T, 'ac1');
  const w = github(Array.from({ length: 130 }, (_, i) => node(i + 1, { running: i === 0 })));
  cycleAt(root, w, 0);
  w.calls.length = 0;
  const r = cycleAt(root, w, 1);
  t('AC1 one snapshot read for the repo in a cycle with checks running', r.snapshots.length, 1);
  t('AC1 that snapshot is one query from the first page, paged on', w.calls.filter((c) => c.kind === 'snapshot').map((c) => c.after), [null, 'c100']);
  const prs = S.readPrs('acme__widgets', root).prs;
  t('AC1 the mirror holds every open PR, past the first 100', [Object.keys(prs).length, !!prs['130'], !!prs['101']], [130, true, true]);
  t('AC1 the list read went first, answered 304', w.calls[0], { kind: 'list', status: 304 });
  t('AC1 the snapshot cost is kept for measuring', S.readRepo('acme__widgets', root).snapshot_cost, 6);
}

// ---- AC2 and AC9: no change and nothing running ------------------------------------------------------
{
  const root = join(T, 'ac2');
  const w = github(Array.from({ length: 5 }, (_, i) => node(i + 1)));
  cycleAt(root, w, 0);
  w.calls.length = 0;
  for (let m = 1; m <= 10; m++) cycleAt(root, w, m);
  t('AC2 at most 2 snapshot reads in 10 minutes', w.calls.filter((c) => c.kind === 'snapshot').length <= 2, true);
  t('AC2 every open-PR list read is answered 304', w.calls.filter((c) => c.kind === 'list').map((c) => c.status), Array(10).fill(304));
  daemonAt(root, T0, true, at(11));
  w.calls.length = 0;
  cycleAt(root, w, 11);
  const p = S.readPr('acme__widgets', 3, { root, now: at(11) });
  t('AC9 a 304 with nothing running counts every stored PR as fetched then', [w.calls.map((c) => c.kind), p.fetched_at, p.source, p.age_s, p.stale], [['list'], iso(at(11)), 'list 304', 0, false]);
  const all = Object.values(S.readPrs('acme__widgets', root).prs).every((x) => x.fetched_at === iso(at(11)));
  t('AC9 every PR in the repo, not just one', all, true);
}

// ---- AC6: what a read carries ---------------------------------------------------------------------------
{
  const root = join(T, 'ac6');
  const w = github([node(7, { threads: 3 })]);
  daemonAt(root, T0);
  cycleAt(root, w, 0);
  const p = S.readPr('acme__widgets', 7, { root, now: at(0) + 30000 });
  t('AC6 a read carries the value, fetched time, source, age, staleness and fingerprint',
    [p.value.number, p.value.head_sha, p.fetched_at, p.source, p.age_s, p.stale, Object.keys(p).sort()],
    [7, 'sha7', iso(at(0)), 'snapshot', 30, false, ['age_s', 'fetched_at', 'fingerprint', 'source', 'stale', 'value', 'why']]);
  t('AC6 the fingerprint is head, then check rollup, reviews and threads', /^sha7\.[0-9a-f]{8}\.[0-9a-f]{8}\.[0-9a-f]{8}$/.test(p.fingerprint), true);
  const parts = (f) => f.split('.');
  const red = S.fingerprint({ ...p.value, checks: { ...p.value.checks, state: 'FAILURE' } });
  const reviewed = S.fingerprint({ ...p.value, review_decision: 'APPROVED' });
  const threaded = S.fingerprint({ ...p.value, threads: { ...p.value.threads, unresolved: 0 } });
  t('AC6 each part moves only with its own field', [parts(red)[1] !== parts(p.fingerprint)[1], parts(red)[2] === parts(p.fingerprint)[2],
    parts(reviewed)[2] !== parts(p.fingerprint)[2], parts(threaded)[3] !== parts(p.fingerprint)[3]], [true, true, true, true]);
  t('AC6 an old fetch reads stale, saying why', [S.readPr('acme__widgets', 7, { root, now: at(4) }).stale, /fetched 240s ago/.test(S.readPr('acme__widgets', 7, { root, now: at(4) }).why)], [true, true]);
  t('AC6 a PR the mirror does not hold reads null', S.readPr('acme__widgets', 8, { root }), null);
  const cli = spawnSync(process.execPath, [BIN, 'read', 'acme__widgets', '7'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_DIR: root } });
  t('AC6 mirror.mjs read prints it', [cli.status, JSON.parse(cli.stdout).value.number], [0, 7]);
}

// ---- AC10: more than 20 review threads -------------------------------------------------------------
{
  const root = join(T, 'ac10');
  const w = github([node(1, { threads: 45 }), node(2, { threads: 4 })]);
  cycleAt(root, w, 0);
  const th = S.readPrs('acme__widgets', root).prs['1'].value.threads;
  t('AC10 the remaining threads are read in the same cycle, after the snapshot\'s', w.calls.filter((c) => c.kind === 'threads'), [{ kind: 'threads', n: 1, after: 't1' }]);
  t('AC10 the summary then counts every thread', th, { total: 45, unresolved: 10 + 25, complete: true });
  t('AC10 a PR within 20 threads needs no second read', S.readPrs('acme__widgets', root).prs['2'].value.threads, { total: 4, unresolved: 2, complete: true });
  const root2 = join(T, 'ac10b');
  const w2 = github([node(1, { threads: 45 })], { threadsFail: true });
  logs = [];
  cycleAt(root2, w2, 0);
  t('AC10 a summary whose rest could not be read stays marked incomplete', S.readPrs('acme__widgets', root2).prs['1'].value.threads, { total: 45, unresolved: 10, complete: false });
  t('AC10 and says so', logs.some((l) => /acme\/widgets#1: the rest of its review threads could not be read/.test(l)), true);
}

// ---- AC5: an empty bucket ----------------------------------------------------------------------------
{
  const root = join(T, 'ac5');
  const w = github([node(1)]);
  cycleAt(root, w, 0);
  const reset = Math.floor(at(5) / 1000);
  S.writeBuckets({ core: { limit: 5000, remaining: 0, reset, at: iso(at(0)) }, graphql: { limit: 5000, remaining: 0, reset, at: iso(at(0)) } }, root);
  w.calls.length = 0; logs = [];
  cycleAt(root, w, 1);
  const until = iso(reset * 1000 + 60000);
  t('AC5 an empty bucket sends nothing before its reset', w.calls, []);
  t('AC5 and logs until when it waits: the reset plus the random wait', logs.filter((l) => l.includes(until) && l.includes('core')).length, 1);
  logs = [];
  cycleAt(root, w, 5.5);
  t('AC5 still nothing past the reset but inside the random wait', w.calls, []);
  t('AC5 a bucket logs its wait once; the snapshot now due logs its own', logs, [`the graphql rate-limit bucket is empty: no graphql read until ${until} (its reset ${iso(reset * 1000)} plus 60s)`]);
  cycleAt(root, w, 6.1);
  t('AC5 reads again once the wait is over', w.calls.map((c) => c.kind), ['list', 'snapshot']);
  t('AC5 the jitter is 0 to 120 seconds', [M.JITTER_MS, (() => { const ctx = { buckets: { graphql: { remaining: 0, reset: 100 } }, rand: () => 0.999999, log() {}, now: 0 }; M.bucketOpen(ctx, 'graphql'); return Date.parse(ctx.buckets.graphql.resume_at) - 100000; })()], [120000, 120000]);
  t('AC5 each bucket\'s figures come from the answer headers', S.readBuckets(root).graphql.remaining, w.buckets.graphql.remaining);
}

// ---- AC5: a bucket that empties part way through a snapshot ------------------------------------------
{
  const root = join(T, 'ac5b');
  const w = github(Array.from({ length: 130 }, (_, i) => node(i + 1)));
  w.buckets.graphql.remaining = 1;
  logs = [];
  cycleAt(root, w, 0);
  t('AC5 a page that empties the bucket is the last one sent', w.calls.filter((c) => c.kind === 'snapshot').map((c) => c.after), [null]);
  t('AC5 and no part of the open PRs is stored', [S.readPrs('acme__widgets', root), logs.some((l) => /emptied part way through/.test(l))], [null, true]);
  const root2 = join(T, 'ac5c');
  const w2 = github([node(1, { threads: 45 })]);
  w2.buckets.graphql.remaining = 1;
  cycleAt(root2, w2, 0);
  t('AC5 nor are the rest of a PR\'s threads read: its summary stays incomplete', [w2.calls.filter((c) => c.kind === 'threads').length, S.readPrs('acme__widgets', root2).prs['1'].value.threads.complete], [0, false]);
}

// ---- AC4: a restarted daemon reconciles before any read is fresh ---------------------------------------
{
  const root = join(T, 'ac4');
  const w = github([node(1), node(2)]);
  daemonAt(root, T0);
  cycleAt(root, w, 0);
  t('AC4 fresh under the daemon that read it', S.readPr('acme__widgets', 1, { root, now: at(0) }).stale, false);
  const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  S.writeMirror({ ...S.readMirror(root), pid: Number(dead) }, root);
  t('AC4 killed: every read is stale', S.readPr('acme__widgets', 1, { root, now: at(0) }).why, 'no mirror daemon is running');
  daemonAt(root, at(2));
  t('AC4 restarted, before it reconciles: still stale', S.readPr('acme__widgets', 1, { root, now: at(2) }).why, 'the mirror has not reconciled this repo since it started');
  w.calls.length = 0;
  await M.daemon({ root, run: w.run, log, rand: () => 0.5, clock: () => at(2), on: () => true, repos: () => [REPO], commit: () => 'c1', once: true });
  t('AC4 its first cycle snapshots the repo, unchanged or not', w.calls.map((c) => c.kind), ['list', 'snapshot']);
  t('AC4 then reads are fresh', S.readPr('acme__widgets', 1, { root, now: at(2) }).stale, false);
  t('the daemon\'s gh calls carry the mirror role in the call log', process.env.DESK_GH_ROLE, 'mirror');
}

// ---- AC8: the machine profile's row; the service -------------------------------------------------------
{
  const root = join(T, 'ac8');
  const w = github([node(1)]);
  cycleAt(root, w, 0);
  w.calls.length = 0;
  await M.daemon({ root, run: w.run, log, clock: () => at(0), on: () => false, repos: () => [REPO], commit: () => 'c1', once: true });
  t('AC8 off: the daemon reads nothing', w.calls, []);
  const off = S.readPr('acme__widgets', 1, { root, now: at(0) });
  t('AC8 off: it says so, and a PR it still holds reads stale', [S.readMirror(root).on, off.stale, off.why], [false, true, 'the mirror is off on this computer (machine profile row github-mirror)']);
  logs = [];
  const updated = await M.daemon({ root, run: w.run, log, clock: () => at(0), on: () => true, repos: () => [REPO], commit: (() => { let n = 0; return () => (n++ ? 'c2' : 'c1'); })(), once: true });
  t('a desk update ends the daemon for the service to start the new code', [updated, w.calls, logs.some((l) => /desk was updated/.test(l))], [0, [], true]);

  // One daemon at a time, but a record left from before a reboot, its pid now another process's, holds nothing.
  const root2 = join(T, 'ac8-held');
  const other = process.ppid;
  S.writeMirror({ pid: other, started_at: iso(at(0)), cycle_at: iso(at(0)), on: true }, root2);
  logs = [];
  const held = await M.daemon({ root: root2, run: w.run, log, clock: () => at(1), on: () => false, repos: () => [REPO], commit: () => 'c1', once: true });
  t('AC4 a daemon that marked a cycle recently keeps this one out', [held, logs.some((l) => /another mirror daemon is running/.test(l))], [1, true]);
  const after = await M.daemon({ root: root2, run: w.run, log, clock: () => at(0) + S.HELD_MS + 60000, on: () => false, repos: () => [REPO], commit: () => 'c1', once: true });
  t('AC4 a record whose last cycle is long past holds nothing, though its pid is live', [after, S.readMirror(root2).pid], [0, process.pid]);

  // The row is read from the profile again each cycle, so turning it on or off reaches a running daemon.
  const profile = (v) => writeFileSync(process.env.DESK_MACHINE, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`github-mirror\` | \`${v}\` | test |\n`);
  const root3 = join(T, 'ac8-row');
  profile('off');
  await M.daemon({ root: root3, run: w.run, log, clock: () => at(0), repos: () => [REPO], commit: () => 'c1', once: true });
  const offNow = S.readMirror(root3).on;
  profile('on');
  await M.daemon({ root: root3, run: w.run, log, clock: () => at(1), repos: () => [REPO], commit: () => 'c1', once: true });
  t('AC8 the profile row turned on reaches a daemon that read it off', [offNow, S.readMirror(root3).on], [false, true]);

  // The service, through fake launchctl and systemctl that keep what is loaded in files.
  const FAKES = join(T, 'fakes');
  mkdirSync(FAKES, { recursive: true });
  writeFileSync(join(FAKES, 'launchctl'), `#!/bin/sh\necho "$@" >> "${join(T, 'launchctl.calls')}"\ncase "$1" in\n  print) [ -f "${join(T, 'loaded')}" ] ;;\n  bootstrap) : > "${join(T, 'loaded')}" ;;\n  bootout) rm -f "${join(T, 'loaded')}" ;;\nesac\n`, { mode: 0o755 });
  writeFileSync(join(FAKES, 'systemctl'), `#!/bin/sh\necho "$@" >> "${join(T, 'systemctl.calls')}"\ncase "$2" in\n  is-active) [ -f "${join(T, 'active')}" ] ;;\n  restart) : > "${join(T, 'active')}" ;;\nesac\n`, { mode: 0o755 });
  const svc = (sub, platform) => {
    const p = spawnSync(process.execPath, [BIN, sub], { encoding: 'utf8', env: { PATH: `${FAKES}:${process.env.PATH}`, HOME: join(T, 'svc-home'), DESK_HOME: join(T, 'svc-home', '.claude', 'desk'),
      DESK_MIRROR_DIR: join(T, 'svc-state'), DESK_PLATFORM: platform, XDG_CONFIG_HOME: join(T, 'svc-home', '.config') } });
    try { return JSON.parse(p.stdout); } catch { return { raw: p.stdout, err: p.stderr }; }
  };
  const plist = join(T, 'svc-home', 'Library', 'LaunchAgents', 'com.desk-skills.github-mirror.plist');
  const first = svc('install', 'darwin');
  const second = svc('install', 'darwin');
  t('AC8 the mirror service installs once per computer', [first.ok, first.installed, second.ok, second.installed], [true, true, true, false]);
  const text = existsSync(plist) ? readFileSync(plist, 'utf8') : '';
  t('AC8 launchd keeps it alive and runs mirror.mjs run', [/<key>KeepAlive<\/key>\s*<true\/>/.test(text), /mirror\.mjs<\/string>\s*<string>run<\/string>/.test(text)], [true, true]);
  t('AC8 launchd was asked to load it once', readFileSync(join(T, 'launchctl.calls'), 'utf8').split('\n').filter((l) => l.startsWith('bootstrap')).length, 1);
  const linux = svc('install', 'linux');
  const unit = join(T, 'svc-home', '.config', 'systemd', 'user', 'com.desk-skills.github-mirror.service');
  t('AC8 on Linux a systemd user service that restarts always', [linux.ok, linux.installed, existsSync(unit) && /Restart=always/.test(readFileSync(unit, 'utf8'))], [true, true, true]);
  t('AC8 and a second install leaves it as it is', svc('install', 'linux').installed, false);
}

// ---- AC7: a store that cannot be written -----------------------------------------------------------
if (process.getuid?.() !== 0) {
  const root = join(T, 'ac7');
  const w = github([node(1), node(2)]);
  cycleAt(root, w, 0);
  const before = readFileSync(join(root, 'acme__widgets', 'prs.json'), 'utf8');
  w.change((prs) => { prs[0] = node(1, { head: 'new' }); });
  chmodSync(join(root, 'acme__widgets'), 0o500);
  chmodSync(root, 0o500);
  logs = [];
  cycleAt(root, w, 1);
  chmodSync(root, 0o700);
  chmodSync(join(root, 'acme__widgets'), 0o700);
  t('AC7 the failure is logged once for the cycle', logs.filter((l) => /could not be written/.test(l)).length, 1);
  const after = readFileSync(join(root, 'acme__widgets', 'prs.json'), 'utf8');
  t('AC7 the files already stored stay whole', [after === before, !!JSON.parse(after).prs['1']], [true, true]);
  t('AC7 the sequence number did not move', S.readSeq('acme__widgets', root), 1);
} else console.log('skip AC7: root ignores file permissions');

// ---- AC3: a waiter wakes within 2 seconds of a change (a real file watch) -------------------------------
{
  const root = join(T, 'ac3');
  const w = github([node(1), node(2)]);
  cycleAt(root, w, 0);
  const since = S.readSeq('acme__widgets', root);
  let changedAt = null;
  setTimeout(() => {
    w.change((prs) => { prs[1] = node(2, { check: 'FAILURE' }); });
    cycleAt(root, w, 1);
    changedAt = Date.now();
  }, 300);
  const r = await S.waitChange('acme__widgets', since, { root, timeoutMs: 5000 });
  const took = Date.now() - changedAt;
  t('AC3 the wait returns the new sequence number', [r.changed, r.seq], [true, since + 1]);
  t('AC3 within 2 seconds of the change', took < 2000, true);
  const quiet = await S.waitChange('acme__widgets', r.seq, { root, timeoutMs: 300 });
  t('AC3 with no change the wait times out unchanged', quiet, { seq: r.seq, changed: false });
  const unchanged = S.readSeq('acme__widgets', root);
  cycleAt(root, w, 2);
  t('AC3 a snapshot that changes nothing bumps nothing', S.readSeq('acme__widgets', root), unchanged);
  w.change((prs) => { prs[0].isDraft = true; });
  cycleAt(root, w, 3);
  t('AC3 a change outside the fingerprint (a PR turned draft) wakes waiters too', S.readSeq('acme__widgets', root), unchanged + 1);
}

// ---- AC3: a PR write lost after the sequence moved announces the change again --------------------------
{
  const root = join(T, 'ac3b');
  const w = github([node(1)]);
  cycleAt(root, w, 0);
  const file = join(root, 'acme__widgets', 'prs.json');
  const before = readFileSync(file, 'utf8');
  w.change((prs) => { prs[0] = node(1, { head: 'new' }); });
  rmSync(file);
  mkdirSync(join(file, 'blocked'), { recursive: true });
  cycleAt(root, w, 1);
  const seq = S.readSeq('acme__widgets', root);
  rmSync(file, { recursive: true });
  writeFileSync(file, before);
  cycleAt(root, w, 2);
  t('AC3 the sequence moves before the PRs are written, and again once they are', [seq, S.readSeq('acme__widgets', root), S.readPrs('acme__widgets', root).prs['1'].value.head_sha], [2, 3, 'new']);
}

// ---- DS-1255: the mirror reads with a GitHub App installation token per repo owner ---------------------
// A stub GitHub App API (the shapes of GitHub's REST reference: GET /app/installations answers 200 with
// Installation objects, POST .../access_tokens 201 with token and expires_at) that checks each JWT's
// signature against the public half of a key made here, and a stub Keychain.
const A = await import('../desk/bin/mirror/app-token.mjs');
const H = await import('../desk/bin/health.mjs');
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });
const KEYS = { [A.ID_ITEM]: '6024934', [A.KEY_ITEM]: Buffer.from(PEM).toString('base64') };
const keyring = (items) => (item) => (items[item] ? { value: items[item] } : { value: null, why: `no ${item} item in the Keychain` });
function appApi(installs = { acme: 11, globex: 22 }) {
  const g = { calls: [], minted: 0 };
  g.http = ({ method, url, bearer }) => {
    const path = url.slice(A.API.length);
    const [h, p, s] = String(bearer).split('.');
    const valid = !!s && createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url'));
    const claims = valid ? JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) : null;
    g.calls.push({ method, path, valid, claims });
    if (!valid) return { status: 401, json: { message: 'A JSON web token could not be decoded' } };
    if (method === 'GET' && path.startsWith('/app/installations?')) {
      return { status: 200, json: Object.entries(installs).map(([login, id]) => ({ id, app_id: 6024934, target_type: 'Organization', account: { login, id: id * 10, type: 'Organization' }, permissions: { pull_requests: 'read' } })) };
    }
    const m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (method === 'POST' && m) {
      g.minted++;
      return { status: 201, json: { token: `ghs_i${m[1]}_${g.minted}`, expires_at: new Date((claims.iat + 60) * 1000 + 3600 * 1000).toISOString(), permissions: { pull_requests: 'read' }, repository_selection: 'all' } };
    }
    return { status: 404, json: { message: 'Not Found' } };
  };
  return g;
}
const ACME = { slug: 'acme__widgets', ghRepo: 'acme/widgets' };
const INITECH = { slug: 'initech__tps', ghRepo: 'initech/tps' };
const appCycle = (root, w, auth, min, repos = [ACME]) => M.cycle({ repos, root, now: at(min), run: w.run, auth, log, rand: () => 0.5, startedAt: iso(T0) });

{
  const root = join(T, 'app1');
  const w = github([node(1)]);
  const g = appApi();
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  const envBefore = [process.env.GH_TOKEN ?? null, process.env.DESK_GH_IDENTITY ?? null];
  appCycle(root, w, auth, 0);
  t('DS-1255 AC1 every read of an installed owner\'s repo carries that owner\'s installation token', w.tokens.map((x) => x.token), ['ghs_i11_1', 'ghs_i11_1']);
  t('DS-1255 AC1 and names the installation for the call log, never the token', w.tokens[0].identity, 'app installation 11 (acme)');
  const [list, mint] = g.calls;
  t('DS-1255 AC1 the token came from a JWT the App\'s key signed, the App id its issuer, good for 9 minutes',
    [list.path, mint.method, mint.path, mint.valid, mint.claims.iss, mint.claims.exp - mint.claims.iat], ['/app/installations?per_page=100', 'POST', '/app/installations/11/access_tokens', true, '6024934', 540]);
  t('DS-1255 AC1 the installation\'s rate-limit bucket is kept apart from the gh login\'s', Object.keys(S.readBuckets(root)).sort(), ['core@acme', 'graphql@acme']);
  t('DS-1255 AC1 app.json records the repo as read by the App', S.readApp(root).repos, { 'acme/widgets': { via: 'app', installation: 11 } });
  t('DS-1255 AC6 the token never reaches the daemon\'s own environment, which writes would inherit', [process.env.GH_TOKEN ?? null, process.env.DESK_GH_IDENTITY ?? null], envBefore);

  // AC7: the token file is this user's alone, and holds no key.
  const file = A.tokensFile(root);
  const text = readFileSync(file, 'utf8');
  t('DS-1255 AC7 the minted token is kept in a file only this user can read', (statSync(file).mode & 0o777).toString(8), '600');
  t('DS-1255 AC7 the private key is in no file desk wrote', [text.includes('PRIVATE KEY'), text.includes(KEYS[A.KEY_ITEM].slice(0, 40)), /PRIVATE KEY/.test(readFileSync(join(root, 'app.json'), 'utf8'))], [false, false, false]);

  // AC4: a token 50 minutes old is minted again before the next read; one younger is kept.
  w.tokens.length = 0;
  appCycle(root, w, auth, 49);
  t('DS-1255 AC4 a token 49 minutes old is still used', [g.minted, w.tokens[0].token], [1, 'ghs_i11_1']);
  w.tokens.length = 0;
  appCycle(root, w, auth, 50);
  t('DS-1255 AC4 at 50 minutes a new token is minted before the read', [g.minted, w.tokens.map((x) => x.token)[0]], [2, 'ghs_i11_2']);
  const reborn = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  t('DS-1255 AC7 a restarted daemon picks the kept token up rather than minting one', [reborn.as('acme', at(51)).token, g.minted], ['ghs_i11_2', 2]);
}

{
  // AC5: a 401 mints one new token and retries once; a second 401 reads on the gh login, flagged.
  const root = join(T, 'app5');
  const g = appApi();
  const refusedTokens = new Set(['ghs_i11_1']);
  const w = github([node(1)], { refused: (tok) => refusedTokens.has(tok) });
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  logs = [];
  appCycle(root, w, auth, 0);
  t('DS-1255 AC5 a read answered 401 mints one new token and is tried once more with it', [g.minted, w.tokens.slice(0, 2).map((x) => x.token)], [2, ['ghs_i11_1', 'ghs_i11_2']]);
  t('DS-1255 AC5 the rest of the cycle reads with the new token', w.tokens.slice(2).map((x) => x.token), ['ghs_i11_2']);
  refusedTokens.add('ghs_i11_2'); refusedTokens.add('ghs_i11_3');
  w.tokens.length = 0; w.calls.length = 0; logs = [];
  appCycle(root, w, auth, 1);
  t('DS-1255 AC5 refused twice: one new token, then the read goes on the gh login', [g.minted, w.tokens.map((x) => x.token)], [3, ['ghs_i11_2', 'ghs_i11_3', null]]);
  t('DS-1255 AC5 and that is logged and recorded for health', [logs.some((l) => /refused twice/.test(l)), S.readApp(root).repos['acme/widgets']], [true, { via: 'login', why: 'its App installation token was refused twice (HTTP 401)' }]);
  w.tokens.length = 0;
  appCycle(root, w, auth, 2);
  t('DS-1255 AC5 the owner stays on the gh login, minting nothing more, until the retry is due', [g.minted, w.tokens.every((x) => x.token === null)], [3, true]);
  appCycle(root, w, auth, 2 + A.RETRY_MS / 60000);
  t('DS-1255 AC5 past the retry the App is tried again', g.minted, 4);
}

{
  // AC3: an owner with no installation reads on the gh login, for its repos only, and health names them.
  const root = join(T, 'app3');
  const g = appApi({ acme: 11 });
  const w = github([node(1)]);
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  const r = appCycle(root, w, auth, 0, [ACME, INITECH]);
  t('DS-1255 AC3 the installed owner\'s repo reads on the App, the other on the gh login', [r.reads['acme/widgets'].via, r.reads['initech/tps']], ['app', { via: 'login', why: 'the App is not installed for initech' }]);
  t('DS-1255 AC3 every initech read went on the gh login', w.tokens.slice(-2).map((x) => x.token), [null, null]);
  daemonAt(root, T0, true, at(0));
  t('DS-1255 AC3 health names that repo, and only it', H.mirrorAppNotes({ root, now: at(0) }), ['GitHub mirror: initech/tps reads on the gh login (the App is not installed for initech)']);
}

{
  // AC2: no key, or a key GitHub refuses: every read on the gh login, and health says the App is unavailable.
  const root = join(T, 'app2');
  const g = appApi();
  const w = github([node(1)]);
  const none = A.appAuth({ root, read: keyring({}), http: g.http, log });
  appCycle(root, w, none, 0);
  daemonAt(root, T0, true, at(0));
  t('DS-1255 AC2 no key in the Keychain: every read on the gh login, and GitHub is not asked for a token', [w.tokens.every((x) => x.token === null), g.calls.length], [true, 0]);
  t('DS-1255 AC2 health flags the App token as unavailable', H.mirrorAppNotes({ root, now: at(0) }),
    [`GitHub mirror: the App token is unavailable (no ${A.ID_ITEM} item in the Keychain), so every mirror read uses the gh login`]);

  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const root2 = join(T, 'app2b');
  const w2 = github([node(1)]);
  const wrong = A.appAuth({ root: root2, read: keyring({ ...KEYS, [A.KEY_ITEM]: Buffer.from(other).toString('base64') }), http: g.http, log });
  appCycle(root2, w2, wrong, 0);
  daemonAt(root2, T0, true, at(0));
  t('DS-1255 AC2 a key GitHub refuses: on the gh login, flagged', [w2.tokens.every((x) => x.token === null), H.mirrorAppNotes({ root: root2, now: at(0) })[0]],
    [true, 'GitHub mirror: the App token is unavailable (GitHub refused the App\'s key (HTTP 401 A JSON web token could not be decoded)), so every mirror read uses the gh login']);
  const garbled = A.appKey(keyring({ ...KEYS, [A.KEY_ITEM]: 'bm90IGEga2V5' }));
  t('DS-1255 AC2 a Keychain item that is not a key reads as unavailable, saying so', /is not a private key/.test(garbled.why), true);
  t('DS-1255 AC2 off this Mac there is no Keychain to read', A.keychain(A.KEY_ITEM, { platform: 'linux' }).why, 'this computer has no macOS Keychain');
  const n = g.calls.length;
  appCycle(root2, w2, wrong, 1);
  t('DS-1255 AC2 a refused key is not tried again until the retry is due', g.calls.length, n);
  S.writeMirror({ ...S.readMirror(root), on: false }, root);
  t('DS-1255 health says nothing of the App while the mirror is off', H.mirrorAppNotes({ root, now: at(0) }), []);

  // A key that parses but is not RSA cannot sign the RS256 JWT: unavailable, and every read still made.
  const ed = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' });
  const root3 = join(T, 'app2c');
  const w3 = github([node(1)]);
  const edAuth = A.appAuth({ root: root3, read: keyring({ ...KEYS, [A.KEY_ITEM]: Buffer.from(ed).toString('base64') }), http: g.http, log });
  const r3 = appCycle(root3, w3, edAuth, 0);
  daemonAt(root3, T0, true, at(0));
  t('DS-1255 AC2 an Ed25519 key in the Keychain: the repo is still read, on the gh login',
    [w3.tokens.length > 0, w3.tokens.every((x) => x.token === null), r3.reads['acme/widgets'].via], [true, true, 'login']);
  t('DS-1255 AC2 and health flags the App token as unavailable, naming the key kind', /is a ed25519 key, not the App's RSA key/.test(H.mirrorAppNotes({ root: root3, now: at(0) })[0]), true);

  const hung = A.keychain(A.KEY_ITEM, { platform: 'darwin', run: () => ({ error: Object.assign(new Error('spawnSync security ETIMEDOUT'), { code: 'ETIMEDOUT' }) }) });
  t('DS-1255 AC2 a Keychain read that does not answer gives up and says why', hung.why, `the Keychain did not answer for ${A.KEY_ITEM} (locked, or waiting on an access prompt)`);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
