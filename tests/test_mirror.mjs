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
import { rsaKey, edKey, pemOf } from './lib/private_keys.mjs';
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
const C = await import('../desk/bin/mirror/client.mjs');

// ---- the stub GitHub ----------------------------------------------------------------------------
// One repo's open PRs as GraphQL nodes; the list's ETag changes whenever they do. Each answer carries
// its bucket's rate-limit headers, as GitHub's do.
// Review thread i of PR n, as THREADS_QUERY asks for it: opened by review R<n>, answered since.
const threadNode = (n, i, resolved) => ({ id: `T${n}-${i}`, isResolved: resolved, path: `f${i}.js`, line: i + 1, originalLine: i + 2,
  comments: { nodes: [{ author: { login: 'rev' }, body: `finding ${i}`, pullRequestReview: { id: `R${n}`, commit: { oid: `c${n}` } } }] },
  latest: { nodes: [{ author: { login: 'octo' }, body: `fixed ${i}`, createdAt: '2026-12-03T00:00:00Z' }] } });
// Check context i of PR n's head: a completed check run named c<i>.
const ctxNode = (i, check = 'SUCCESS') => ({ __typename: 'CheckRun', name: `c${i}`, status: 'COMPLETED', conclusion: check });
const node = (n, { running = false, threads = 0, head = `sha${n}`, check = 'SUCCESS', state = 'OPEN', contexts = 0 } = {}) => ({
  number: n, title: `PR ${n}`, state, isDraft: false, author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main',
  updatedAt: '2026-12-03T00:00:00Z', mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: null, autoMergeRequest: null,
  reviews: { nodes: [] },
  reviewThreads: { totalCount: threads, pageInfo: { hasNextPage: threads > 20, endCursor: threads > 20 ? `t${n}` : null },
    nodes: Array.from({ length: Math.min(threads, 20) }, (_, i) => threadNode(n, i, i % 2 === 0)) },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: running ? 'PENDING' : check,
    contexts: contexts
      ? { totalCount: contexts, pageInfo: { hasNextPage: contexts > 100, endCursor: contexts > 100 ? `k${n}` : null }, nodes: Array.from({ length: Math.min(contexts, 100) }, (_, i) => ctxNode(i, check)) }
      : { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'CheckRun', name: 'tests', status: running ? 'IN_PROGRESS' : 'COMPLETED', conclusion: running ? null : check }] } } } }] },
});
// A PR node as the light snapshot asks for it: its own fields and its head's check rollup state.
const lightNode = ({ reviews, reviewThreads, commits, ...own }) => {
  const c = commits.nodes[0].commit;
  return { ...own, commits: { nodes: [{ commit: { oid: c.oid, committedDate: c.committedDate, statusCheckRollup: { state: c.statusCheckRollup.state } } }] } };
};
// `closed` are PRs outside the open set, read only by number. A number in neither answers as GitHub
// does: HTTP 200, the alias null, a NOT_FOUND error. `refused(token)` answers 401 for a read made with
// that GH_TOKEN; `tokens` keeps each read's GH_TOKEN and DESK_GH_IDENTITY (null for the gh login).
// `slowAbove` answers a snapshot page of more PRs than it with `slowStatus` (502), as GitHub does a query
// too slow to resolve. `snapshotFails(size)`, where set, decides instead (see below); `pages` keeps the
// size of every snapshot page asked for.
function github(prs, { threadsFail = false, closed = [], refused = () => false, slowAbove = Infinity, slowStatus = 502 } = {}) {
  const w = { prs, closed, version: 1, calls: [], pages: [], snapshotFails: null, tokens: [], buckets: { core: { limit: 5000, remaining: 4000, reset: 2000000000 }, graphql: { limit: 5000, remaining: 4000, reset: 2000000000 } }, threadsFail, slowAbove };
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
    const named = [...query.matchAll(/pr\d+: pullRequest\(number: (\d+)\)/g)].map((m) => Number(m[1]));
    if (named.length) {
      // A recheck's two reads of the stored PRs, 'merge' and 'checks', ask for no review threads.
      w.calls.push({ kind: query.includes('reviewThreads') ? 'prs' : query.includes('totalCount') ? 'checks' : 'merge', numbers: named });
      const repository = {}, errors = [];
      for (const n of named) {
        repository[`pr${n}`] = [...w.prs, ...w.closed].find((x) => x.number === n) ?? null;
        if (!repository[`pr${n}`]) errors.push({ type: 'NOT_FOUND', path: ['repository', `pr${n}`], locations: [{ line: 1, column: 65 }], message: `Could not resolve to a PullRequest with the number of ${n}.` });
      }
      return answer(200, 'graphql', { data: { rateLimit: { cost: 1 }, repository }, ...(errors.length ? { errors } : {}) });
    }
    // The rest of a PR's check contexts, 100 to a page, at the head `contextsHead(n)` gives (its own by
    // default); `contextsFail` answers it 502.
    if (/pullRequest\(number: (\d+)\)/.test(query) && /contexts\(first: \d+, after: \$after\)/.test(query)) {
      const n = Number(/pullRequest\(number: (\d+)\)/.exec(query)[1]);
      w.calls.push({ kind: 'contexts', n, after });
      if (w.contextsFail) return answer(502, 'graphql', { message: 'Bad gateway' });
      const p = w.prs.find((x) => x.number === n);
      const total = p.commits.nodes[0].commit.statusCheckRollup.contexts.totalCount;
      const from = after === `k${n}` ? 100 : Number(after.split(':')[1]);
      const to = Math.min(total, from + 100);
      const oid = w.contextsHead?.(n) ?? p.headRefOid;
      return answer(200, 'graphql', { data: { rateLimit: { cost: 1 }, repository: { pullRequest: { commits: { nodes: [{ commit: { oid, statusCheckRollup: { contexts: {
        pageInfo: { hasNextPage: to < total, endCursor: to < total ? `k${n}:${to}` : null }, nodes: Array.from({ length: to - from }, (_, i) => ctxNode(from + i)) } } } }] } } } } });
    }
    if (/pullRequest\(number: (\d+)\)/.test(query)) {
      const n = Number(/pullRequest\(number: (\d+)\)/.exec(query)[1]);
      w.calls.push({ kind: 'threads', n, after });
      if (w.threadsFail) return answer(502, 'graphql', { message: 'Bad gateway' });
      const p = w.prs.find((x) => x.number === n);
      const rest = Array.from({ length: p.reviewThreads.totalCount - 20 }, (_, i) => threadNode(n, 20 + i, false));
      return answer(200, 'graphql', { data: { rateLimit: { cost: 1 }, repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: rest } } } } });
    }
    const from = after ? Number(after.slice(1)) : 0;
    const size = Number(/pullRequests\([^)]*first: (\d+)/.exec(query)[1]);
    w.pages.push(size);
    // `snapshotFails(size)` gives the status GitHub answers a snapshot page of that size, null for 200,
    // or 'unanswered' for a call that got no HTTP answer at all.
    const fails = w.snapshotFails ? w.snapshotFails(size) : size > w.slowAbove ? slowStatus : null;
    if (fails) {
      w.calls.push({ kind: 'snapshot', after, size, status: fails });
      if (fails === 'unanswered') return { status: 1, stdout: '', stderr: 'error connecting to api.github.com' };
      // GitHub's refusal of a query costing more than the bucket has left: HTTP 200, a RATE_LIMITED error,
      // and headers that still name points left.
      if (fails === 'rate_limited') return answer(200, 'graphql', { errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded for installation ID 1.' }] });
      return answer(fails, 'graphql', { message: 'Bad gateway' });
    }
    // A light snapshot (no review threads asked for) answers each PR without its checks, reviews or threads.
    const light = !query.includes('reviewThreads');
    w.calls.push({ kind: 'snapshot', after, ...(size !== 100 ? { size } : {}), ...(light ? { light } : {}) });
    const page = w.prs.slice(from, from + size).map((p) => (light ? lightNode(p) : p));
    const more = from + size < w.prs.length;
    return answer(200, 'graphql', { data: { rateLimit: { cost: light ? 1 : 3 }, repository: { pullRequests: { pageInfo: { hasNextPage: more, endCursor: more ? `c${from + size}` : null }, nodes: page } } } });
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
  t('AC1 the snapshot cost is kept for measuring: two light pages and the running PR read in full', S.readRepo('acme__widgets', root).snapshot_cost, 3);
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
  t('AC9 a 304 with nothing running counts every stored PR as fetched then', [w.calls.map((c) => c.kind), p.fetched_at, p.source, p.age_s, p.stale], [['list', 'merge'], iso(at(11)), 'list 304', 0, false]);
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
  t('AC6 a read carries the value, fetched time, source, age, staleness, fingerprint and whether GitHub has no such PR',
    [p.value.number, p.value.head_sha, p.fetched_at, p.source, p.age_s, p.stale, p.gone, Object.keys(p).sort()],
    [7, 'sha7', iso(at(0)), 'snapshot', 30, false, false, ['age_s', 'fetched_at', 'fingerprint', 'gone', 'source', 'stale', 'value', 'why']]);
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
  const summary = ({ total, unresolved, complete }) => ({ total, unresolved, complete });
  t('AC10 the remaining threads are read in the same cycle, after the snapshot\'s', w.calls.filter((c) => c.kind === 'threads'), [{ kind: 'threads', n: 1, after: 't1' }]);
  t('AC10 the summary then counts every thread', summary(th), { total: 45, unresolved: 10 + 25, complete: true });
  t('AC10 a PR within 20 threads needs no second read', summary(S.readPrs('acme__widgets', root).prs['2'].value.threads), { total: 4, unresolved: 2, complete: true });
  // DS-1391 AC5: the threads past the first page carry every field the first page's do.
  t('DS-1391 AC5 every thread is stored, in order, past the snapshot\'s first page too', [th.list.length, th.list.map((x) => x.id).join() === Array.from({ length: 45 }, (_, i) => `T1-${i}`).join()], [45, true]);
  t('DS-1391 AC5 a thread from the second read carries the AC4 fields', th.list[44], { id: 'T1-44', resolved: false, path: 'f44.js', line: 45, original_line: 46,
    first: { author: 'rev', body: 'finding 44', review: { id: 'R1', commit: 'c1' } }, latest: { author: 'octo', body: 'fixed 44', at: '2026-12-03T00:00:00Z' } });
  const root2 = join(T, 'ac10b');
  const w2 = github([node(1, { threads: 45 })], { threadsFail: true });
  logs = [];
  cycleAt(root2, w2, 0);
  t('AC10 a summary whose rest could not be read stays marked incomplete', summary(S.readPrs('acme__widgets', root2).prs['1'].value.threads), { total: 45, unresolved: 10, complete: false });
  t('AC10 and says so', logs.some((l) => /acme\/widgets#1: the rest of its review threads could not be read/.test(l)), true);
}

// ---- DS-1250 AC1: more than 100 check contexts ---------------------------------------------------------
// pr-watch waits on the mirror only while a PR's checks are complete, so the mirror pages through the
// rest of a PR's check contexts as it does its review threads.
{
  const root = join(T, 'ds1250-contexts');
  const w = github([node(1, { contexts: 230 }), node(2, { contexts: 30 })]);
  cycleAt(root, w, 0);
  const prs = S.readPrs('acme__widgets', root).prs;
  const checks = (n) => { const c = prs[n].value.checks; return { complete: c.complete, count: c.contexts.length, last: c.contexts.at(-1)?.name }; };
  t('DS-1250 AC1 the rest of a PR\'s check contexts are read in the same cycle, 100 to a page', w.calls.filter((c) => c.kind === 'contexts'), [{ kind: 'contexts', n: 1, after: 'k1' }, { kind: 'contexts', n: 1, after: 'k1:200' }]);
  t('DS-1250 AC1 so its checks are stored whole and complete', checks('1'), { complete: true, count: 230, last: 'c229' });
  t('DS-1250 AC1 a PR within 100 check contexts needs no second read', checks('2'), { complete: true, count: 30, last: 'c29' });
  t('DS-1250 AC1 the snapshot query asks for the cursor to page from', M.snapshotQuery('acme', 'widgets').includes('contexts(first: 100) { totalCount pageInfo { hasNextPage endCursor }'), true);

  const failed = github([node(1, { contexts: 130 })]);
  failed.contextsFail = true;
  logs = [];
  cycleAt(join(T, 'ds1250-contexts-fail'), failed, 0);
  const f = S.readPrs('acme__widgets', join(T, 'ds1250-contexts-fail')).prs['1'].value.checks;
  t('DS-1250 AC1 checks whose rest could not be read stay marked incomplete, and say so',
    [f.complete, f.contexts.length, logs.some((l) => /acme\/widgets#1: the rest of its check contexts could not be read/.test(l))], [false, 100, true]);

  const moved = github([node(1, { contexts: 130 })]);
  moved.contextsHead = () => 'newer';
  logs = [];
  cycleAt(join(T, 'ds1250-contexts-moved'), moved, 0);
  const m = S.readPrs('acme__widgets', join(T, 'ds1250-contexts-moved')).prs['1'].value.checks;
  t('DS-1250 AC1 a head that moved between the reads is not stitched onto the first page',
    [m.complete, m.contexts.length, logs.some((l) => /its head moved while the rest of its check contexts were read/.test(l))], [false, 100, true]);
}

// ---- DS-1391: the stored PR carries what the gate, the merge driver and the pass read ---------------------
{
  const run = (name, workflow) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: '2026-12-03T00:00:00Z', completedAt: '2026-12-03T00:05:00Z',
    detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1', checkSuite: { workflowRun: { workflow: { name: workflow } } } });
  const review = (id, head, at) => ({ id, author: { login: 'rev' }, body: `review ${id}`, state: 'COMMENTED', submittedAt: at, commit: { oid: head } });
  const n = {
    ...node(5, { threads: 1 }), url: 'https://github.com/acme/widgets/pull/5', body: 'Closes DS-1', createdAt: '2026-12-01T00:00:00Z', baseRefOid: 'base5', mergeCommit: null,
    reviews: { nodes: [review('A', 'h1', '2026-12-02T01:00:00Z'), review('B', 'h1', '2026-12-02T02:00:00Z'), review('C', 'sha5', '2026-12-02T03:00:00Z')] },
  };
  n.reviewThreads.nodes[0].isResolved = false;
  n.commits.nodes[0].commit.committedDate = '2026-12-02T00:30:00Z';
  n.commits.nodes[0].commit.statusCheckRollup.contexts.nodes = [run('build', 'ci'), run('build', 'nightly'),
    { __typename: 'StatusContext', context: 'deploy', state: 'FAILURE', description: 'Deployment has failed', targetUrl: 'https://deploy.example/1', createdAt: '2026-12-03T00:00:00Z' }];
  const p = M.prOf(n);
  {
    const R = await import('../desk/bin/mirror/reads.mjs');
    const kept = M.prOf({ ...n, reviews: { nodes: [{ ...review('A', 'h1', '2026-12-02T01:00:00Z'), authorAssociation: 'COLLABORATOR' }] } });
    t('DS-1668 a review\'s author association is stored, and read back as gh pr view gives it', [kept.reviews[0].association, R.viewOf(kept).reviews[0].authorAssociation, R.viewOf(p).reviews[0].authorAssociation], ['COLLABORATOR', 'COLLABORATOR', '']);
  }
  t('DS-1391 AC1 two checks of one name: each stored with the workflow that reported it', p.checks.contexts.filter((c) => c.kind === 'check').map((c) => [c.name, c.workflow]), [['build', 'ci'], ['build', 'nightly']]);
  t('DS-1391 AC2 a status context keeps its description', p.checks.contexts.find((c) => c.kind === 'status').description, 'Deployment has failed');
  t('DS-1391 AC3 every review, in GitHub\'s order, with its id, author, association, state, body, time and commit', p.reviews, [
    { id: 'A', author: 'rev', association: null, state: 'COMMENTED', body: 'review A', submitted_at: '2026-12-02T01:00:00Z', commit: 'h1' },
    { id: 'B', author: 'rev', association: null, state: 'COMMENTED', body: 'review B', submitted_at: '2026-12-02T02:00:00Z', commit: 'h1' },
    { id: 'C', author: 'rev', association: null, state: 'COMMENTED', body: 'review C', submitted_at: '2026-12-02T03:00:00Z', commit: 'sha5' }]);
  t('DS-1391 AC4 an unresolved thread opened by a review carries its id, place, opener and latest comment', p.threads.list, [{ id: 'T5-0', resolved: false, path: 'f0.js', line: 1, original_line: 2,
    first: { author: 'rev', body: 'finding 0', review: { id: 'R5', commit: 'c5' } }, latest: { author: 'octo', body: 'fixed 0', at: '2026-12-03T00:00:00Z' } }]);
  t('DS-1391 AC6 an open PR: its URL, body, creation time, base commit, no merge commit and its head\'s commit time',
    [p.url, p.body, p.created_at, p.base_sha, p.merge_commit, p.head_at], ['https://github.com/acme/widgets/pull/5', 'Closes DS-1', '2026-12-01T00:00:00Z', 'base5', null, '2026-12-02T00:30:00Z']);
  t('DS-1391 AC6 a merged PR: its merge commit', M.prOf({ ...n, state: 'MERGED', mergeCommit: { oid: 'm5' } }).merge_commit, 'm5');
  // AC7, AC8: the fingerprint moves with a second review in the same state by the same author, and only then.
  const again = { ...p, reviews: [...p.reviews, { ...p.reviews[2], id: 'D', submitted_at: '2026-12-02T04:00:00Z' }] };
  t('DS-1391 AC7 a second review by the same author, same state, same head: the fingerprint changes', S.fingerprint(again) !== S.fingerprint(p), true);
  t('DS-1391 AC8 the same fields read again: the same fingerprint', S.fingerprint(M.prOf(JSON.parse(JSON.stringify(n)))), S.fingerprint(p));
  // The queries ask GitHub for each of these.
  const q = M.snapshotQuery('acme', 'widgets');
  t('DS-1391 the snapshot query asks for every widened field',
    ['url body createdAt', 'baseRefOid', 'mergeCommit { oid }', 'committedDate', 'checkSuite { workflowRun { workflow { name } } }', 'description', 'reviews(last: 100) { nodes { id url author { login } authorAssociation body state submittedAt commit { oid } } }',
      'pullRequestReview { id commit { oid } }', 'latest: comments(last: 1) { nodes { author { login } body createdAt } }', 'id isResolved isOutdated path line originalLine'].filter((s) => !q.includes(s)), []);
  // The live threads read asks for the same review and thread fields, so both sides of the shadow compare carry them.
  const { THREADS_QUERY } = await import('../desk/bin/review-threads.mjs');
  t('DS-1391 review-threads.mjs THREADS_QUERY asks for the reviews and threads as the mirror does',
    [`reviews(last:100){nodes{${S.REVIEW_NODE}}}`, `reviewThreads(first:100){nodes{${S.THREAD_NODE}}}`].filter((s) => !THREADS_QUERY.includes(s)), []);
  t('DS-1391 AC5 so do the queries for the rest of a PR\'s threads and for named PRs',
    [M.threadsQuery('acme', 'widgets', 5).includes('pullRequestReview { id commit { oid } }'), M.prsQuery('acme', 'widgets', [5]).includes('checkSuite { workflowRun')], [true, true]);

  // AC10: a snapshot of 100 open PRs, the widened query asked at a smaller page where GitHub refuses it,
  // and its reported cost what the call log reads (gh-calls.mjs graphqlCost).
  const { graphqlCost } = await import('../desk/bin/gh-calls.mjs');
  const root = join(T, 'widened-100');
  const w = github(Array.from({ length: 100 }, (_, i) => ({ ...JSON.parse(JSON.stringify(n)), number: i + 1 })), { slowAbove: 50 });
  const costs = [];
  const run0 = w.run;
  w.run = (args, env) => { const r = run0(args, env); if (args.includes('graphql')) costs.push(graphqlCost(r.stdout)); return r; };
  logs = [];
  cycleAt(root, w, 0);
  t('DS-1391 AC10 a page GitHub refuses as too heavy is asked again at half the size', w.pages, [100, 50, 50]);
  t('DS-1391 AC10 every open PR is stored, widened', [Object.keys(S.readPrs('acme__widgets', root).prs).length, S.readPrs('acme__widgets', root).prs['100'].value.reviews.length], [100, 3]);
  t('DS-1391 AC10 each answered page\'s reported cost is what the call log reads, and the snapshot keeps their sum', [costs.filter((c) => c != null), S.readRepo('acme__widgets', root).snapshot_cost], [[3, 3], 6]);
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
  t('AC5 and logs until when each bucket waits: the reset plus the random wait', logs,
    ['core', 'graphql'].map((b) => `the ${b} rate-limit bucket is empty: no ${b} read until ${until} (its reset ${iso(reset * 1000)} plus 60s)`));
  logs = [];
  cycleAt(root, w, 5.5);
  t('AC5 still nothing past the reset but inside the random wait', w.calls, []);
  t('AC5 a bucket logs its wait once', logs, []);
  cycleAt(root, w, 6.1);
  t('AC5 reads again once the wait is over', w.calls.map((c) => c.kind), ['list', 'snapshot']);
  t('AC5 the jitter is 0 to 120 seconds', [M.JITTER_MS, (() => { const ctx = { buckets: { graphql: { remaining: 0, reset: 100 } }, rand: () => 0.999999, log() {}, now: 0 }; M.bucketOpen(ctx, 'graphql'); return Date.parse(ctx.buckets.graphql.resume_at) - 100000; })()], [120000, 120000]);
  t('AC5 each bucket\'s figures come from the answer headers', S.readBuckets(root).graphql.remaining, w.buckets.graphql.remaining);
}

// ---- DS-1487 AC5: a refusal with points left in its headers ------------------------------------------
{
  const root = join(T, 'ds1487-ac5');
  const w = github([node(1, { running: true })]);
  cycleAt(root, w, 0);
  w.buckets.graphql.remaining = 33;
  w.snapshotFails = () => 'rate_limited';
  w.calls.length = 0; logs = [];
  cycleAt(root, w, 1);
  const b = S.readBuckets(root).graphql;
  t('DS-1487 AC5 a RATE_LIMITED answer whose headers name points left reads its bucket empty until the reset', [b.remaining, b.reset], [0, w.buckets.graphql.reset]);
  w.calls.length = 0;
  cycleAt(root, w, 2);
  cycleAt(root, w, 7);
  t('DS-1487 AC5 and the mirror sends no GraphQL read into it again before then', w.calls.filter((c) => c.kind !== 'list'), []);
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
// The installations hold statuses write as well as their reads (DS-1693's local-gate status); a mint
// answers with the permissions asked for, or all of the installation's where none were, as GitHub does.
const INSTALL_PERMS = { pull_requests: 'read', metadata: 'read', statuses: 'write' };
function appApi(installs = { acme: 11, globex: 22 }, { grant = null } = {}) {
  const g = { calls: [], minted: 0 };
  g.http = ({ method, url, bearer, body = null }) => {
    const path = url.slice(A.API.length);
    const [h, p, s] = String(bearer).split('.');
    const valid = !!s && createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(s, 'base64url'));
    const claims = valid ? JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) : null;
    g.calls.push({ method, path, valid, claims, body, bearer });
    if (method === 'DELETE' && path === '/installation/token') return { status: 204, json: null };
    if (!valid) return { status: 401, json: { message: 'A JSON web token could not be decoded' } };
    if (method === 'GET' && path.startsWith('/app/installations?')) {
      return { status: 200, json: Object.entries(installs).map(([login, id]) => ({ id, app_id: 6024934, target_type: 'Organization', account: { login, id: id * 10, type: 'Organization' }, permissions: INSTALL_PERMS })) };
    }
    const m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(path);
    if (method === 'POST' && m) {
      g.minted++;
      return { status: 201, json: { token: `ghs_i${m[1]}_${g.minted}`, expires_at: new Date((claims.iat + 60) * 1000 + 3600 * 1000).toISOString(), permissions: grant ?? body?.permissions ?? INSTALL_PERMS, repository_selection: 'all' } };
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
  t('DS-1245 the App\'s answers go to the machine\'s budget under the installation\'s identity, not the gh login\'s',
    Object.keys(JSON.parse(readFileSync(join(root, 'budget.json'), 'utf8'))), ['app installation 11 (acme)']);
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
  t('DS-1693 the mirror\'s token asks for the installation\'s permissions at read level, statuses write included',
    mint.body, { permissions: { pull_requests: 'read', metadata: 'read', statuses: 'read' } });
}

{
  // DS-1693: a mirror token that comes back able to write is revoked unused, and the owner reads on gh.
  const root = join(T, 'app-write');
  const g = appApi(undefined, { grant: { pull_requests: 'read', statuses: 'write' } });
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  const as = auth.as('acme', at(0));
  const del = g.calls.at(-1);
  t('DS-1693 a mirror token that can write is revoked unused and never kept',
    [as.app, /could write, so it was revoked unused/.test(as.why), del.method, del.path, del.bearer, existsSync(A.tokensFile(root)) && readFileSync(A.tokensFile(root), 'utf8').includes('ghs_i11_1')],
    [false, true, 'DELETE', '/installation/token', 'ghs_i11_1', false]);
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
  t('DS-1255 AC5 refused twice: one new token, then the read, and the cycle\'s next, go on the gh login', [g.minted, w.tokens.map((x) => x.token)], [3, ['ghs_i11_2', 'ghs_i11_3', null, null]]);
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

  const other = pemOf(rsaKey(), 'pkcs8');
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
  const ed = pemOf(edKey(), 'pkcs8');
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

// A clock that starts at `base` and runs at real speed, for a client waiting on a daemon cycled by hand.
const ticking = (base) => { const s = Date.now(); return () => base + (Date.now() - s); };
const SLUG = 'acme__widgets';

// ---- a write notice: the next read shows a copy fetched after the write ---------------------------------
{
  const root = join(T, 'touch');
  const w = github([node(1), node(2)]);
  daemonAt(root, T0, true, at(2));
  cycleAt(root, w, 0);
  // A review GitHub's open-PR list does not show: its ETag stays, so the list answers 304.
  w.prs[0].reviewDecision = 'APPROVED';
  const notice = C.touch(SLUG, 1, { root, now: at(1.5) });
  const before = S.readPr(SLUG, 1, { root, now: at(1.5) });
  t('touch: a read before the mirror fetches it again is stale, saying why', [before.stale, before.why], [true, `asked at ${iso(at(1.5))} (a write) for a copy newer than this one`]);
  w.calls.length = 0;
  const r = cycleAt(root, w, 2);
  t('touch: the next cycle fetches that PR alone, though its list read was 304', w.calls.map((c) => c.kind + (c.numbers ? `:${c.numbers}` : '')), ['list', 'merge:1,2', 'prs:1']);
  const p = S.readPr(SLUG, 1, { root, now: at(2) });
  t('touch: the next read shows a copy fetched after the write', [p.fetched_at >= notice.at, p.value.review_decision, p.source, p.stale], [true, 'APPROVED', 'request', false]);
  t('touch: the served request is gone, and the change woke waiters', [S.readRequest(SLUG, 1, root), S.readSeq(SLUG, root), r.fetches.filter((f) => !f.why).length], [null, 2, 1]);
  t('touch: a PR nobody touched still counts the 304 as fetched', S.readPr(SLUG, 2, { root, now: at(2) }).source, 'list 304');

  // A write that merged the PR: it leaves the open set and is still read, merged.
  const merged = w.prs.splice(1, 1)[0];
  w.closed.push({ ...merged, state: 'MERGED', mergedAt: '2026-12-03T10:02:30Z' });
  C.touch(SLUG, 2, { root, now: at(2.5) });
  cycleAt(root, w, 3);
  t('touch: a PR the write merged leaves the open set and reads merged', [!!S.readPrs(SLUG, root).prs['2'], S.readClosed(SLUG, root).prs['2'].value.state, S.readPr(SLUG, 2, { root, now: at(3) }).value.merged_at, S.readSeq(SLUG, root)], [false, 'MERGED', '2026-12-03T10:02:30Z', 3]);
  const cli = spawnSync(process.execPath, [BIN, 'touch', SLUG, '1'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_DIR: root } });
  t('touch: mirror.mjs touch writes the notice', [cli.status, JSON.parse(cli.stdout).number, S.readRequest(SLUG, 1, root)?.why], [0, 1, 'a write']);
}

// ---- ten refresh requests for one PR in a cycle are one fetch ---------------------------------------------
{
  const root = join(T, 'coalesce');
  const w = github([node(1), node(2)]);
  daemonAt(root, T0, true, at(1));
  cycleAt(root, w, 0);
  w.calls.length = 0;
  const clock = ticking(at(1));
  const asks = Array.from({ length: 10 }, () => C.refresh(SLUG, 1, { root, clock, timeoutMs: 5000, poll: 50 }));
  setTimeout(() => M.serve({ repos: [REPO], root, now: clock(), run: w.run, log, rand: () => 0.5 }), 200);
  const got = await Promise.all(asks);
  t('refresh: ten requests for one PR send one fetch', w.calls, [{ kind: 'prs', numbers: [1] }]);
  t('refresh: and answer all ten with that copy', got.map((g) => g.refreshed).every(Boolean) && new Set(got.map((g) => g.fetched_at)).size === 1, true);
  for (let i = 0; i < 10; i++) C.touch(SLUG, 2, { root, now: at(1.2) + i });
  w.calls.length = 0;
  cycleAt(root, w, 2);
  t('refresh: ten notices before a cycle are one fetch in it', w.calls.filter((c) => c.kind === 'prs'), [{ kind: 'prs', numbers: [2] }]);
}

// ---- requests spread across one cycle: a PR is fetched on request once between cycles ----------------------
{
  const root = join(T, 'window');
  const w = github([node(1)]);
  daemonAt(root, T0, true, at(1));
  cycleAt(root, w, 0);
  cycleAt(root, w, 1);
  w.calls.length = 0;
  C.touch(SLUG, 1, { root, now: at(1.1) });
  M.serve({ repos: [REPO], root, now: at(1.15), run: w.run, log, rand: () => 0.5, cycleAt: at(1) });
  C.touch(SLUG, 1, { root, now: at(1.3) });
  M.serve({ repos: [REPO], root, now: at(1.35), run: w.run, log, rand: () => 0.5, cycleAt: at(1) });
  t('window: a second request in the same cycle is held for the next cycle', [w.calls.filter((c) => c.kind === 'prs').length, S.readRequest(SLUG, 1, root)?.at], [1, iso(at(1.3))]);
  w.calls.length = 0;
  cycleAt(root, w, 2);
  t('window: and the next cycle fetches it', [w.calls.filter((c) => c.kind === 'prs').length, S.readRequest(SLUG, 1, root), S.readPr(SLUG, 1, { root, now: at(2) }).source], [1, null, 'request']);
}

// ---- a read while a write notice waits waits for the fetch it asked for ------------------------------------
{
  const root = join(T, 'read-touch');
  const w = github([node(1)]);
  daemonAt(root, T0, true, at(1));
  cycleAt(root, w, 0);
  w.prs[0].reviewDecision = 'APPROVED';
  const clock = ticking(at(1));
  C.touch(SLUG, 1, { root, now: clock() });
  w.calls.length = 0;
  setTimeout(() => M.serve({ repos: [REPO], root, now: clock(), run: w.run, log, rand: () => 0.5 }), 150);
  const r = await C.read(SLUG, 1, { root, clock, timeoutMs: 5000, poll: 50 });
  t('read after touch: waits for the copy the notice asked for', [r.refreshed, r.value.review_decision, r.stale, w.calls], [true, 'APPROVED', false, [{ kind: 'prs', numbers: [1] }]]);
}

// ---- a timeout that is not a number of milliseconds is refused before anything is asked -------------------
{
  const root = join(T, 'timeout');
  let threw = null;
  try { C.refresh(SLUG, 1, { root, timeoutMs: NaN }); } catch (e) { threw = e.name; }
  const rejected = await C.read(SLUG, 1, { root, timeoutMs: -1 }).then(() => null, (e) => e.name);
  t('timeout: NaN or negative is a RangeError, and no request is written', [threw, rejected, S.readRequest(SLUG, 1, root)], ['RangeError', 'RangeError', null]);
  const cli = spawnSync(process.execPath, [BIN, 'refresh', SLUG, '1', '--timeout', 'soon'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_DIR: root } });
  t('timeout: mirror.mjs --timeout takes seconds, else a usage error', [cli.status, /--timeout takes a number of seconds/.test(cli.stderr)], [2, true]);
}

// ---- the request file: dropped only for a copy that answers it --------------------------------------------
{
  const root = join(T, 'drop');
  S.writeRequest(SLUG, 1, { at: iso(at(3)), why: 'a write' }, root);
  t('drop: a request newer than the copy fetched stays', [S.dropRequest(SLUG, 1, at(2), root), S.readRequest(SLUG, 1, root)?.at], [false, iso(at(3))]);
  t('drop: one the copy answers goes', [S.dropRequest(SLUG, 1, at(3), root), S.readRequest(SLUG, 1, root)], [true, null]);
  S.writeRequest(SLUG, 1, { at: iso(at(3)), why: 'a write' }, root);
  const kept = S.writeRequest(SLUG, 1, { at: iso(at(2)), why: 'asked again' }, root);
  t('drop: an older request written late never replaces a newer one', [kept.at, S.readRequest(SLUG, 1, root)], [iso(at(3)), { slug: SLUG, number: 1, at: iso(at(3)), why: 'a write' }]);
  t('drop: and no lock is left behind', existsSync(join(root, 'requests', `${SLUG}@1.json.lock`)), false);

  // A request read by a serve that began before it was written is answered by that serve's fetch.
  const root2 = join(T, 'drop-late');
  const w = github([node(1)]);
  daemonAt(root2, T0, true, at(1));
  cycleAt(root2, w, 0);
  C.touch(SLUG, 1, { root: root2, now: at(1.2) });
  M.serve({ repos: [REPO], root: root2, now: at(1.1), run: w.run, log, rand: () => 0.5 });
  t('drop: a fetch is stamped no earlier than the requests it served', [S.readPr(SLUG, 1, { root: root2, now: at(1.2) }).fetched_at, S.readRequest(SLUG, 1, root2)], [iso(at(1.2)), null]);
}

// ---- a reopened PR leaves closed.json -----------------------------------------------------------------------
{
  const root = join(T, 'reopen');
  const w = github([node(1)], { closed: [node(40, { state: 'CLOSED' })] });
  daemonAt(root, T0, true, at(1));
  cycleAt(root, w, 0);
  C.touch(SLUG, 40, { root, now: at(0.5) });
  M.serve({ repos: [REPO], root, now: at(1), run: w.run, log, rand: () => 0.5 });
  const kept = !!S.readClosed(SLUG, root).prs['40'];
  w.change(() => { w.closed.length = 0; w.prs.push(node(40)); });
  cycleAt(root, w, 2);
  t('reopen: a closed PR back in the open set is read from it alone', [kept, !!S.readClosed(SLUG, root).prs['40'], S.readPr(SLUG, 40, { root, now: at(2) }).value.state], [true, false, 'OPEN']);
}

// ---- the daemon's nap: a request written while it was busy, and an empty bucket reopening ------------------
{
  const root = join(T, 'nap');
  S.writeRequest(SLUG, 1, { at: new Date().toISOString(), why: 'a write' }, root);
  const began = Date.now();
  const woke = await S.napUntilAsked(5000, root, Date.now() - 1000);
  t('nap: a request written since the cycle began wakes it, though no watch saw it', [woke, Date.now() - began < 3000], [true, true]);
  t('nap: one written before that does not', await S.napUntilAsked(300, root, Date.now() + 60000), false);

  const root2 = join(T, 'nap-bucket');
  const w = github([node(1)]);
  S.writeBuckets({ graphql: { limit: 5000, remaining: 0, reset: Math.floor(at(1) / 1000), at: iso(at(0)), resume_at: iso(at(1) + 20000) } }, root2);
  C.touch(SLUG, 1, { root: root2, now: at(0.9) });
  const naps = [];
  let calls = 0;
  await M.daemon({ root: root2, run: w.run, log, rand: () => 0.5, clock: () => at(1), on: () => true, repos: () => [REPO], commit: () => (calls++ < 2 ? 'c1' : 'c2'),
    sleep: async (ms) => { naps.push(ms); } });
  t('nap: with a request waiting on an empty bucket, the daemon wakes when it reopens', naps, [20000]);

  // The bucket reopens while the cycle is still running: the daemon serves soon after, not a cycle later.
  const root3 = join(T, 'nap-bucket-during');
  S.writeBuckets({ graphql: { limit: 5000, remaining: 0, reset: Math.floor(at(1) / 1000), at: iso(at(0)), resume_at: iso(at(1) + 20000) } }, root3);
  C.touch(SLUG, 1, { root: root3, now: at(0.9) });
  const naps2 = [];
  let now3 = at(1), calls3 = 0;
  await M.daemon({ root: root3, run: (args) => { now3 = at(1) + 30000; return w.run(args); }, log, rand: () => 0.5, clock: () => now3, on: () => true, repos: () => [REPO],
    commit: () => (calls3++ < 2 ? 'c1' : 'c2'), sleep: async (ms) => { naps2.push(ms); } });
  t('nap: a bucket that reopened during the cycle wakes the daemon at once', naps2, [1000]);
}

// ---- a PR outside the open set is fetched on demand -------------------------------------------------------
{
  const root = join(T, 'demand');
  const w = github([node(1)], { closed: [node(40, { state: 'CLOSED' }), node(50, { state: 'MERGED' })] });
  daemonAt(root, T0, true, at(1));
  cycleAt(root, w, 0);
  w.calls.length = 0;
  const clock = ticking(at(1));
  const serveSoon = () => setTimeout(() => M.serve({ repos: [REPO], root, now: clock(), run: w.run, log, rand: () => 0.5 }), 150);
  serveSoon();
  const merged = await C.read(SLUG, 50, { root, clock, timeoutMs: 5000, poll: 50 });
  t('demand: a merged PR outside the open set reads its current state', [merged.value?.number, merged.value?.state, merged.refreshed, w.calls], [50, 'MERGED', true, [{ kind: 'prs', numbers: [50] }]]);
  t('demand: kept beside the open set, not in it', [!!S.readPrs(SLUG, root).prs['50'], !!S.readClosed(SLUG, root).prs['50']], [false, true]);
  serveSoon();
  const closed = await C.read(SLUG, 40, { root, clock, timeoutMs: 5000, poll: 50 });
  t('demand: a closed one too', [closed.value?.state, closed.stale], ['CLOSED', false]);
  w.calls.length = 0;
  const again = await C.read(SLUG, 50, { root, clock: () => at(5), timeoutMs: 5000 });
  t('demand: a merged copy is read again with no fetch, however old', [again.value.state, again.stale, w.calls], ['MERGED', false, []]);
  serveSoon();
  const none = await C.read(SLUG, 99, { root, clock, timeoutMs: 5000, poll: 50 });
  t('demand: a number GitHub has no PR for answers so, not empty', [none.value, none.why], [null, 'GitHub has no PR 99 in this repo']);
  const down = await C.read(SLUG, 77, { root, clock: () => at(30), timeoutMs: 5000 });
  t('demand: with no daemon to fetch it, an answer at once saying why', [down.value, down.refreshed, down.why], [null, false, 'no mirror daemon is running']);
}

// ---- status, with the mirror up and down -----------------------------------------------------------------
{
  const root = join(T, 'status');
  const w = github([node(1)]);
  daemonAt(root, T0, true, at(3));
  cycleAt(root, w, 0);
  cycleAt(root, w, 3);
  const up = S.status({ root, now: at(3) + 5000 });
  t('status up: heartbeat, mode, and each repo\'s last sync and sequence number',
    [up.running, up.mode, up.heartbeat_at, up.repos],
    [true, 'on', iso(at(3)), [{ slug: SLUG, repo: 'acme/widgets', synced_at: iso(at(3)), snapshot_at: iso(at(0)), list_at: iso(at(3)), seq: 1, requests: 0, snapshot_failing: null, cadence: 'idle', cadence_ms: S.SNAPSHOT_IDLE_MS, over_budget: null, base_tip: null }]]);
  daemonAt(root, T0, false, at(3));
  t('status up but off on this computer', S.status({ root, now: at(3) }).mode, 'off');
  const dead = Number(spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout);
  S.writeMirror({ ...S.readMirror(root), pid: dead }, root);
  const began = Date.now();
  const cli = spawnSync(process.execPath, [BIN, 'status'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_DIR: root } });
  const took = Date.now() - began;
  const down = JSON.parse(cli.stdout);
  t('status down: the last heartbeat from disk and a not-running answer', [cli.status, down.running, down.mode, down.heartbeat_at, down.why], [1, false, 'not running', iso(at(3)), `no mirror daemon is running; its last heartbeat was ${iso(at(3))}`]);
  t('status down: within 1 second', took < 1000, true);
  t('status with no store at all', S.status({ root: join(T, 'status-none') }), { running: false, mode: 'not running', heartbeat_at: null, pid: null, started_at: null, why: 'no mirror daemon has run on this computer', repos: [], events: null });
}

// ---- a refresh or demand while the bucket is empty -------------------------------------------------------
{
  const root = join(T, 'bucket');
  const w = github([node(1)]);
  daemonAt(root, T0, true, at(2));
  cycleAt(root, w, 0);
  const reset = Math.floor(at(5) / 1000);
  S.writeBuckets({ graphql: { limit: 5000, remaining: 0, reset, at: iso(at(1)) } }, root);
  C.touch(SLUG, 1, { root, now: at(1) });
  w.calls.length = 0;
  cycleAt(root, w, 2);
  t('bucket: an empty bucket holds the fetch, like any mirror read', [w.calls.map((c) => c.kind), !!S.readRequest(SLUG, 1, root)], [['list'], true]);
  const began = Date.now();
  const r = await C.refresh(SLUG, 1, { root, clock: ticking(at(2)), timeoutMs: 3000 });
  t('bucket: the asking process is answered at once when the reset is past its timeout', [r.refreshed, r.stale, /graphql rate-limit bucket is empty until .*past this request's timeout/.test(r.why), Date.now() - began < 1000], [false, true, true, true]);
  S.writeBuckets({}, root);
  const began2 = Date.now();
  const r2 = await C.refresh(SLUG, 1, { root, clock: ticking(at(2)), timeoutMs: 1000, poll: 50 });
  t('bucket: and never held past its own timeout', [r2.refreshed, r2.why, Date.now() - began2 < 2000], [false, 'the mirror did not fetch it within 1s', true]);
  S.writeBuckets({ graphql: { limit: 5000, remaining: 0, reset, at: iso(at(1)) } }, root);
  w.calls.length = 0;
  cycleAt(root, w, 6.1);
  t('bucket: once the bucket\'s wait is over the request is served', [w.calls.map((c) => c.kind), S.readRequest(SLUG, 1, root)], [['list', 'snapshot'], null]);
}

// ---- the daemon wakes for a request between cycles ---------------------------------------------------------
{
  const root = join(T, 'wake');
  const w = github([node(1)]);
  let calls = 0;
  const asked = { at: null };
  setTimeout(() => { asked.at = C.touch(SLUG, 1, { root }).at; }, 300);
  await M.daemon({ root, run: w.run, log, rand: () => 0.5, on: () => true, repos: () => [REPO], commit: () => (calls++ < 3 ? 'c1' : 'c2'),
    sleep: (ms) => S.napUntilAsked(Math.min(ms, 3000), root) });
  const p = S.readPr(SLUG, 1, { root });
  t('wake: a request between cycles is served then, not at the next cycle', [w.calls.map((c) => c.kind), Date.parse(p.fetched_at) - Date.parse(asked.at) < 2500, S.readRequest(SLUG, 1, root)], [['list', 'snapshot', 'prs'], true, null]);
}

// ---- DS-1255 with DS-1264: a fetch on request reads as the repo owner's App installation too ---------------
{
  const root = join(T, 'app-serve');
  const w = github([node(1)]);
  const g = appApi();
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  daemonAt(root, T0, true, at(1));
  appCycle(root, w, auth, 0);
  C.touch(SLUG, 1, { root, now: at(1.1) });
  w.calls.length = 0; w.tokens.length = 0;
  M.serve({ repos: [REPO], root, now: at(1.2), run: w.run, auth, log, rand: () => 0.5, cycleAt: at(1) });
  t('DS-1255 a fetch on request between cycles carries the owner\'s installation token', [w.calls.map((c) => c.kind), w.tokens.map((x) => x.token)], [['prs'], ['ghs_i11_1']]);
  t('DS-1255 and spends the installation\'s bucket, not the gh login\'s', Object.keys(S.readBuckets(root)).sort(), ['core@acme', 'graphql@acme']);
}

{
  // A process asking, and the daemon's wake, read the bucket the repo is read on: its installation's.
  const root = join(T, 'app-bucket');
  const w = github([node(1)]);
  const g = appApi();
  const auth = A.appAuth({ root, read: keyring(KEYS), http: g.http, log });
  daemonAt(root, T0, true, at(1));
  appCycle(root, w, auth, 0);
  const reset = Math.floor(at(5) / 1000);
  const empty = { limit: 5000, remaining: 0, reset, at: iso(at(1)) }, full = { limit: 5000, remaining: 4000, reset, at: iso(at(1)) };
  t('DS-1255 the store names the repo\'s bucket from app.json', [S.repoBucket(SLUG, 'graphql', root), S.repoBucket('initech__tps', 'graphql', root)], ['graphql@acme', 'graphql']);
  S.writeBuckets({ graphql: empty, 'graphql@acme': full }, root);
  const open = await C.refresh(SLUG, 1, { root, clock: ticking(at(2)), timeoutMs: 600, poll: 50 });
  t('DS-1255 an empty gh login bucket does not refuse a request for a repo read on the App', [open.refreshed, open.why], [false, 'the mirror did not fetch it within 1s']);
  S.writeBuckets({ graphql: full, 'graphql@acme': empty }, root);
  const shut = await C.refresh(SLUG, 1, { root, clock: ticking(at(2)), timeoutMs: 3000 });
  t('DS-1255 an empty installation bucket refuses at once, naming its reset', [shut.refreshed, /graphql rate-limit bucket is empty until .*past this request's timeout/.test(shut.why)], [false, true]);

  S.writeBuckets({ 'graphql@acme': { limit: 5000, remaining: 0, reset: Math.floor(at(1) / 1000), at: iso(at(0)), resume_at: iso(at(1) + 20000) } }, root);
  C.touch(SLUG, 1, { root, now: at(0.9) });
  const naps = [];
  let calls = 0;
  await M.daemon({ root, run: w.run, auth, log, rand: () => 0.5, clock: () => at(1), on: () => true, repos: () => [REPO], commit: () => (calls++ < 2 ? 'c1' : 'c2'),
    sleep: async (ms) => { naps.push(ms); } });
  t('DS-1255 with a request waiting on an empty installation bucket, the daemon wakes when it reopens', naps, [20000]);
}

// ---- DS-1348: a failing snapshot backs off, asks for smaller pages, and is told once it lasts -------------
{
  const root = join(T, 'backoff');
  const w = github([node(1), node(2), node(3)]);
  w.snapshotFails = () => 502;
  const tried = [], calls = {};
  logs = [];
  for (let m = 0; m < 5; m++) {
    const r = cycleAt(root, w, m);
    if (r.snapshots.length) { tried.push(m); calls[m] = r.snapshots[0].calls; }
  }
  t('DS-1348 AC1 five cycles a minute apart try the snapshot once, then again only after its back-off', tried, [0, 2]);
  t('DS-1348 AC2 a failing page is asked again smaller, down to 10', w.pages.slice(0, 5), [100, 50, 25, 12, 10]);
  t('DS-1348 AC4 the cycle records every call the failed snapshot made', calls[0], 5);
  const r1 = S.readRepo(SLUG, root);
  t('DS-1348 AC1 repo.json holds the failure count, last error and next try',
    [r1.snapshot_failures, r1.snapshot_failed_since, /^HTTP 502/.test(r1.snapshot_error), r1.backoff_until], [2, iso(at(0)), true, iso(at(6))]);
  t('DS-1348 AC1 the failure is logged with when it is tried again', logs.some((l) => l.includes(`no snapshot until ${iso(at(2))}`)), true);
  t('DS-1348 AC2 the next try starts at the size the last one failed at', [w.pages.slice(5), S.readRepo(SLUG, root).page], [[10], 10]);
  let firstHour = null;
  for (let m = 5; m < 120; m++) {
    if (m === 60) firstHour = w.calls.slice();
    const r = cycleAt(root, w, m);
    if (r.snapshots.length) tried.push(m);
  }
  t('DS-1348 AC1 the back-off doubles from 2 minutes up to 30', tried, [0, 2, 6, 14, 30, 60, 90]);
  // Counted calls: a list read that answers 200 and every snapshot page; a 304 is not counted.
  const counted = (calls) => calls.filter((c) => c.kind !== 'list' || c.status !== 304).length;
  t('DS-1348 AC6 the first hour of failing spends about 10 counted calls: one list read of 200, then 304s, and 9 snapshot pages',
    [counted(firstHour), firstHour.filter((c) => c.kind === 'snapshot').length], [10, 9]);
  t('DS-1348 AC6 and each hour after it 2', counted(w.calls.slice(firstHour.length)), 2);

  daemonAt(root, T0, true, at(20));
  t('DS-1348 AC5 under 30 minutes of failing, neither status nor health names it',
    [S.snapshotFailing(S.readRepo(SLUG, root), at(20)), H.mirrorSnapshotItem(SLUG, { root, now: at(20) })], [null, null]);
  daemonAt(root, T0, true, at(119));
  const st = S.status({ root, now: at(119) }).repos[0].snapshot_failing;
  t('DS-1348 AC5 after 30 minutes, mirror.mjs status names the repo\'s last error, failure count and next try',
    [/^HTTP 502/.test(st.error), st.failures, st.since, st.next_try_at], [true, 7, iso(at(0)), iso(at(120))]);
  const item = H.mirrorSnapshotItem(SLUG, { root, now: at(119) });
  t('DS-1348 AC5 and a health item names the repo, last error, count and next try',
    [item.push.key, ['acme/widgets', 'HTTP 502', '7 times', iso(at(120))].every((s) => item.push.text.includes(s)), item.stall.startsWith('health: ')], [`health:${SLUG}:mirror-snapshot`, true, true]);
  const read = S.repoStale(SLUG, { root, now: at(119) });
  t('DS-1348 a read of a repo never snapshotted says its snapshot is failing', /has not reconciled this repo since it started: its snapshot is failing \(HTTP 502/.test(read), true);

  w.snapshotFails = null;
  cycleAt(root, w, 120);
  const ok = S.readRepo(SLUG, root);
  daemonAt(root, T0, true, at(120));
  t('DS-1348 AC1 the first snapshot that answers resets the back-off',
    [ok.snapshot_failures, ok.backoff_until, ok.backoff_ms, ok.snapshot_error, ok.snapshot_failed_since, Object.keys(S.readPrs(SLUG, root).prs).length], [undefined, undefined, undefined, undefined, undefined, 3]);
  w.pages.length = 0;
  cycleAt(root, w, 125);
  t('DS-1348 AC2 after a run of failures, the next snapshot starts at the size that answered (DS-1350 AC2)', [w.pages, S.readRepo(SLUG, root).page], [[10], 10]);
  t('DS-1348 AC5 and clears the status entry and the health item',
    [S.status({ root, now: at(120) }).repos[0].snapshot_failing, H.mirrorSnapshotItem(SLUG, { root, now: at(120) })], [null, null]);
}

{
  // A page of 100 that GitHub fails, answered at 50: every PR is stored, every call counted, and the
  // next snapshot starts at the size that answered.
  const root = join(T, 'pages');
  const w = github(Array.from({ length: 83 }, (_, i) => node(i + 1)));
  w.snapshotFails = (size) => (size > 50 ? 502 : null);
  const r = cycleAt(root, w, 0);
  t('DS-1348 AC2 a page failing at 100 and answering at 50 stores every open PR', [w.pages, Object.keys(S.readPrs(SLUG, root).prs).length], [[100, 50, 50], 83]);
  t('DS-1348 AC4 the cycle records every call, the failed page included', [r.snapshots[0].calls, r.snapshots[0].error], [3, null]);
  t('DS-1348 AC2 no failure is kept once the snapshot answered', S.readRepo(SLUG, root).snapshot_failures, undefined);
  w.pages.length = 0;
  cycleAt(root, w, 5);
  t('DS-1348 AC2 the next snapshot asks for the size that answered', w.pages, [50, 50]);
}

{
  // A list that changed while the snapshot fails: its ETag is kept, so the next read is a 304, which
  // neither makes the snapshot due inside the back-off nor counts the stored PRs as fetched.
  const root = join(T, 'etag');
  const w = github([node(1), node(2)]);
  daemonAt(root, T0, true, at(0));
  cycleAt(root, w, 0);
  w.snapshotFails = () => 502;
  w.change((prs) => prs.push(node(3)));
  cycleAt(root, w, 1);
  w.calls.length = 0;
  cycleAt(root, w, 2);
  t('DS-1348 AC3 in back-off, the second list read sends the ETag kept from the first and costs a 304, with no snapshot', w.calls, [{ kind: 'list', status: 304 }, { kind: 'merge', numbers: [1, 2] }]);
  daemonAt(root, T0, true, at(2));
  const p = S.readPr(SLUG, 1, { root, now: at(4) });
  t('DS-1348 AC3 the 304 does not count the stored PRs as fetched while a changed list waits for a snapshot', [p.fetched_at, p.source], [iso(at(0)), 'snapshot']);
  t('DS-1348 a stale read says the repo\'s snapshot is failing', /over 180s: its snapshot is failing \(HTTP 502.*1 try since/.test(p.why), true);
  w.snapshotFails = null;
  w.calls.length = 0;
  cycleAt(root, w, 3);
  t('DS-1348 AC3 once the back-off ends the snapshot runs, though the list read was a 304, and reads the new PR in full', [w.calls.map((c) => c.kind + (c.status ? `:${c.status}` : '')), !!S.readPrs(SLUG, root).prs['3'], S.readRepo(SLUG, root).list_pending], [['list:304', 'snapshot', 'prs'], true, undefined]);
}

{
  // A snapshot that got no HTTP answer (the network, not GitHub) is tried again the next cycle and
  // starts no back-off.
  const root = join(T, 'unanswered');
  const w = github([node(1)]);
  w.snapshotFails = () => 'unanswered';
  const tried = [0, 1, 2].filter((m) => cycleAt(root, w, m).snapshots.length);
  const r = S.readRepo(SLUG, root);
  t('DS-1348 AC1 a snapshot with no HTTP answer is tried again next cycle, with no back-off', [tried, r.snapshot_failures, r.backoff_until], [[0, 1, 2], undefined, undefined]);
}

// ---- DS-1350: a snapshot GitHub answers 502 or 504 retries with a smaller page and backs off ------------
{
  const root = join(T, 'ds1350');
  const w = github(Array.from({ length: 60 }, (_, i) => node(i + 1)), { slowAbove: 25 });
  logs = [];
  cycleAt(root, w, 0);
  const sizes = (c) => c.filter((x) => x.kind === 'snapshot').map((x) => [x.size ?? 100, x.after, x.status ?? 200]);
  t('DS-1350 AC1 a page answered 502 is asked again at half the size until one succeeds, paging on from there',
    sizes(w.calls), [[100, null, 502], [50, null, 502], [25, null, 200], [25, 'c25', 200], [25, 'c50', 200]]);
  t('DS-1350 AC1 the snapshot is recorded once a page size succeeds', [Object.keys(S.readPrs('acme__widgets', root).prs).length, !!S.readRepo('acme__widgets', root).snapshot_at], [60, true]);
  t('DS-1350 AC1 each halving is logged', logs.filter((l) => /the snapshot at \d+ PRs a page was answered HTTP 502, so it is asked again at/.test(l)).length, 2);
  w.calls.length = 0;
  cycleAt(root, w, 6);
  t('DS-1350 AC2 the next snapshot starts at the size that last worked', sizes(w.calls)[0], [25, null, 200]);
  t('DS-1350 AC2 and a repo with a working page size is not backing off', S.readRepo('acme__widgets', root).backoff_until, undefined);
}
{
  const root = join(T, 'ds1350b');
  const w = github([node(1), node(2)], { slowAbove: 5, slowStatus: 504 });
  logs = [];
  cycleAt(root, w, 0);
  const sizes = () => w.calls.filter((x) => x.kind === 'snapshot').map((x) => x.size);
  t('DS-1350 AC3 a 504 halves the page down to the smallest size, 10', sizes(), [100, 50, 25, 12, 10]);
  const r0 = S.readRepo('acme__widgets', root);
  t('DS-1350 AC3 failing at the smallest size backs off two minutes, and the log says until when',
    [r0.backoff_ms, r0.backoff_until, logs.some((l) => l.includes('acme/widgets: the snapshot fails at 10 PRs a page too, so the repo is backing off: no snapshot until ' + iso(at(2))))], [120000, iso(at(2)), true]);
  w.calls.length = 0;
  cycleAt(root, w, 1);
  t('DS-1350 AC3 no snapshot is asked for while it backs off', sizes(), []);
  const waits = [];
  for (let m = 2; m <= 90; m++) {
    w.calls.length = 0;
    cycleAt(root, w, m);
    if (sizes().length) waits.push([m, sizes(), S.readRepo('acme__widgets', root).backoff_ms / 60000]);
  }
  t('DS-1350 AC3 each later try starts at the smallest size, and the wait doubles up to 30 minutes',
    waits, [[2, [10], 4], [6, [10], 8], [14, [10], 16], [30, [10], 30], [60, [10], 30], [90, [10], 30]]);
  w.slowAbove = Infinity;
  w.calls.length = 0;
  cycleAt(root, w, 120);
  const r1 = S.readRepo('acme__widgets', root);
  t('DS-1350 AC3 a snapshot that succeeds again ends the backoff and keeps the size',
    [sizes(), r1.backoff_ms, r1.backoff_until, r1.page, Object.keys(S.readPrs('acme__widgets', root).prs).length], [[10], undefined, undefined, 10, 2]);
}
{
  const root = join(T, 'ds1350c');
  const w = github(Array.from({ length: 130 }, (_, i) => node(i + 1)));
  for (const m of [0, 6]) cycleAt(root, w, m);
  const r = S.readRepo('acme__widgets', root);
  t('DS-1350 AC4 a repo that never failed reads 100 to a page and keeps no page size or backoff',
    [w.calls.filter((c) => c.kind === 'snapshot').map((c) => c.size ?? 100), 'page' in r, 'backoff_until' in r, 'backoff_ms' in r], [[100, 100, 100, 100], false, false, false]);
  const failOnce = (status, dir) => {
    const w2 = github([node(1)], { slowAbove: 0, slowStatus: status });
    cycleAt(join(T, dir), w2, 0);
    const r2 = S.readRepo('acme__widgets', join(T, dir));
    return [w2.pages, r2.page, r2.backoff_until];
  };
  t('DS-1350 AC4 a failure other than a 5xx or a timeout is not retried smaller', failOnce(422, 'ds1350d'), [[100], undefined, iso(at(2))]);
  t('DS-1348 AC2 a 500 is retried smaller, down to 10', failOnce(500, 'ds1350e'), [[100, 50, 25, 12, 10], 10, iso(at(2))]);
}

// ---- DS-1379: a reduced snapshot page grows back after a run of successes --------------------------------
// Every PR has a check running, so a snapshot is due each cycle; each cycle gives the first page size asked.
const firstSizes = (root, w, mins) => mins.map((m) => { w.pages.length = 0; cycleAt(root, w, m); return w.pages[0] ?? null; });
{
  const root = join(T, 'ds1379');
  const w = github(Array.from({ length: 30 }, (_, i) => node(i + 1, { running: true })));
  S.writeRepo(SLUG, { repo: 'acme/widgets', page: 12 }, root);
  logs = [];
  t('DS-1379 AC1 five snapshots in a row at 12 make the next one ask for 24', firstSizes(root, w, [0, 1, 2, 3, 4, 5]), [12, 12, 12, 12, 12, 24]);
  t('DS-1379 AC1 the growth is logged', logs.includes('acme/widgets: 5 snapshots in a row answered at 12 PRs a page, so the next asks for 24'), true);
  t('DS-1379 AC1 the size keeps doubling after each run of five, capped at 100',
    firstSizes(root, w, [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]), [24, 24, 24, 24, 48, 48, 48, 48, 48, 96, 96, 96, 96, 96, 100]);
  t('DS-1379 AC3 at 100 the snapshots stay at 100, with no page size or count kept',
    [firstSizes(root, w, [21, 22, 23, 24, 25, 26]), 'page' in S.readRepo(SLUG, root), 'page_successes' in S.readRepo(SLUG, root)], [[100, 100, 100, 100, 100, 100], false, false]);
  w.slowAbove = 50;
  firstSizes(root, w, [27]);
  const r = S.readRepo(SLUG, root);
  t('DS-1379 AC2 a 502 after growing back halves the page again', [w.pages, r.page, r.page_successes], [[100, 50], 50, undefined]);
}
{
  const root = join(T, 'ds1379b');
  const w = github(Array.from({ length: 30 }, (_, i) => node(i + 1, { running: true })));
  S.writeRepo(SLUG, { repo: 'acme/widgets', page: 12 }, root);
  firstSizes(root, w, [0, 1, 2]);
  const counted = S.readRepo(SLUG, root).page_successes;
  w.snapshotFails = () => 422;
  firstSizes(root, w, [3]);
  w.snapshotFails = null;
  const r = S.readRepo(SLUG, root);
  t('DS-1379 AC4 a failure before five successes clears the count', [counted, r.page, r.page_successes, r.backoff_until], [3, 12, undefined, iso(at(5))]);
  t('DS-1379 AC4 the count starts again from zero once the back-off ends', firstSizes(root, w, [5, 6, 7, 8, 9, 10]), [12, 12, 12, 12, 12, 24]);
}

// ---- DS-1487: fewer GraphQL points for the same freshness ---------------------------------------------------
const snapCalls = (w) => w.calls.filter((c) => c.kind === 'snapshot');
const fullReads = (w) => w.calls.filter((c) => c.kind === 'prs').flatMap((c) => c.numbers);
{
  const q = M.snapshotQuery('acme', 'widgets', 100, true);
  t('DS-1487 AC2 the light snapshot asks for each PR\'s head, updatedAt and rollup state, and no checks, reviews or threads',
    [['headRefOid', 'updatedAt', 'statusCheckRollup { state }', 'mergeStateStatus'].every((s) => q.includes(s)), ['contexts', 'reviewThreads', 'reviews('].some((s) => q.includes(s))], [true, false]);
}
{
  const root = join(T, 'ds1487-reuse');
  const w = github([node(1, { threads: 3 }), node(2), node(3)]);
  daemonAt(root, T0);
  cycleAt(root, w, 0);
  t('DS-1487 AC2 the daemon\'s first snapshot of a repo reads every PR in full', [snapCalls(w).map((c) => !!c.light), fullReads(w)], [[false], []]);
  w.calls.length = 0;
  w.change((prs) => { prs[1] = node(2, { head: 'sha2b' }); prs[2] = { ...node(3), updatedAt: '2026-12-03T00:01:00Z' }; });
  w.prs[0].mergeStateStatus = 'BEHIND';
  cycleAt(root, w, 1);
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-1487 AC2 the next snapshot is light, and reads in full only the PRs whose head or updatedAt moved', [snapCalls(w).map((c) => !!c.light), fullReads(w)], [[true], [2, 3]]);
  t('DS-1487 AC2 an unchanged PR keeps its checks, reviews and threads, and takes its own fields from the light read',
    [prs['1'].value.threads.total, prs['1'].value.checks.contexts.length, prs['1'].value.merge_state, prs['1'].full_at, prs['1'].fetched_at], [3, 1, 'BEHIND', iso(at(0)), iso(at(1))]);
  t('DS-1487 AC2 a changed PR is stored as read in full now', [prs['2'].value.head_sha, prs['2'].full_at, prs['3'].value.updated_at], ['sha2b', iso(at(1)), '2026-12-03T00:01:00Z']);
  t('DS-1487 AC2 the snapshot records how many PRs it kept', cycleAt(root, w, 6).snapshots[0].reused, 3);
  w.calls.length = 0;
  w.prs[0].commits.nodes[0].commit.statusCheckRollup.state = 'PENDING';
  w.change(() => {});
  cycleAt(root, w, 7);
  t('DS-1487 AC2 a PR whose check rollup moved with the same head and updatedAt (a re-run) is read in full', fullReads(w), [1]);
}
{
  const root = join(T, 'ds1487-asked');
  const w = github([node(1), node(2)]);
  cycleAt(root, w, 0);
  S.writeRequest(SLUG, 2, { at: iso(at(0.5)), why: 'resolved a thread' }, root);
  w.calls.length = 0;
  w.change(() => {});
  cycleAt(root, w, 1);
  t('DS-1487 AC2 a PR a process asked for again after a write (a resolve need not move updatedAt) is read in full', fullReads(w), [2]);
  t('DS-1487 AC2 and that read answers the request', S.readRequest(SLUG, 2, root), null);
  w.calls.length = 0;
  w.change(() => {});
  cycleAt(root, w, M.FULL_EVERY_MS / 60000 + 0.5);
  t('DS-1487 AC2 a PR kept for FULL_EVERY_MS is read in full again however unchanged', fullReads(w), [1]);
}
{
  const root = join(T, 'ds1487-running');
  const w = github([node(1, { running: true }), node(2, { running: true })]);
  cycleAt(root, w, 0);
  w.calls.length = 0;
  cycleAt(root, w, 1);
  t('DS-1487 AC2 with every PR\'s check running, nothing can be kept: one full snapshot, no light read', [snapCalls(w).map((c) => !!c.light), fullReads(w)], [[false], []]);
}

// ---- a failed check re-run, its rollup state held FAILURE by another failed check -----------------------------
{
  const root = join(T, 'ds1788-rerun');
  const w = github([node(1, { contexts: 2, check: 'FAILURE' }), node(2)]);
  cycleAt(root, w, 0);
  t('DS-1788 AC1 the repo records a PR with a failed check', S.readRepo(SLUG, root).failed, true);
  w.calls.length = 0;
  cycleAt(root, w, 1);
  const kept = S.readPrs(SLUG, root).prs;
  t('DS-1788 AC1 a failed check makes the snapshot due every cycle, a light read that reads that PR in full',
    [w.calls.map((c) => c.kind), snapCalls(w).map((c) => !!c.light), fullReads(w)], [['list', 'snapshot', 'prs'], [true], [1]]);
  t('DS-1788 AC1 repo.json names the cadence', [S.readRepo(SLUG, root).cadence, S.readRepo(SLUG, root).cadence_ms], ['checks failed', S.CYCLE_MS]);
  t('DS-1788 AC1 so the PR with a failed check is never left unread between idle snapshots', [kept['1'].fetched_at, kept['2'].fetched_at], [iso(at(1)), iso(at(1))]);
  const roll = w.prs[0].commits.nodes[0].commit.statusCheckRollup;
  roll.contexts.nodes[0] = { __typename: 'CheckRun', name: 'c0', status: 'IN_PROGRESS', conclusion: null };
  w.calls.length = 0;
  cycleAt(root, w, 2);
  const p = S.readPrs(SLUG, root).prs['1'];
  t('DS-1788 AC1 the list answers 304 and the rollup state is unchanged, so nothing but the failed check shows the re-run', roll.state === 'FAILURE', true);
  t('DS-1788 AC1 the next snapshot reads the PR in full, though its head, updatedAt and rollup state are unchanged', [snapCalls(w).map((c) => !!c.light), fullReads(w)], [[true], [1]]);
  t('DS-1788 AC1 its stored checks are the re-run attempt', [p.value.checks.contexts.map((c) => [c.name, c.status, c.conclusion === 'FAILURE']), p.full_at], [[['c0', 'IN_PROGRESS', false], ['c1', 'COMPLETED', true]], iso(at(2))]);
  t('DS-1788 AC1 and the re-run running makes the snapshot due every cycle', S.readRepo(SLUG, root).running, true);
}
{
  // With no snapshot and no recheck (the hourly budget spent) the 304 counts PRs current: one with a failed check is not.
  const root = join(T, 'ds1788-failed-304');
  const w = github([node(1, { contexts: 2, check: 'FAILURE' }), node(2)]);
  cycleAt(root, w, 0);
  M.cycle({ repos: [REPO], root, now: at(1), run: w.run, log, rand: () => 0.5, startedAt: iso(T0), repoPoints: 1 });
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-1788 AC1 a 304 does not count the PR with a failed check as fetched; the others it does',
    [prs['1'].fetched_at, prs['2'].fetched_at, prs['2'].source], [iso(at(0)), iso(at(1)), 'list 304']);
}

// ---- a merge state GitHub answered UNKNOWN is read again at the next cycle --------------------------------
{
  const root = join(T, 'ds1788-unknown');
  const w = github([{ ...node(1), mergeStateStatus: 'UNKNOWN', mergeable: 'UNKNOWN' }, node(2)]);
  cycleAt(root, w, 0);
  t('DS-1788 AC2 the repo records a PR whose merge state is not yet known', S.readRepo(SLUG, root).unknown, true);
  w.calls.length = 0;
  cycleAt(root, w, 1);
  t('DS-1788 AC2 the next cycle snapshots the repo, a light read, though nothing else made it due', [w.calls.map((c) => c.kind), snapCalls(w).map((c) => !!c.light), fullReads(w)], [['list', 'snapshot'], [true], []]);
  t('DS-1788 AC2 repo.json names the cadence', [S.readRepo(SLUG, root).cadence, S.readRepo(SLUG, root).cadence_ms], ['merge state unknown', S.CYCLE_MS]);
  w.prs[0].mergeStateStatus = 'BLOCKED';
  w.prs[0].mergeable = 'MERGEABLE';
  cycleAt(root, w, 2);
  const p = S.readPrs(SLUG, root).prs['1'].value;
  t('DS-1788 AC2 once GitHub has worked it out, the snapshot stores the value', [p.merge_state, p.mergeable, S.readRepo(SLUG, root).unknown], ['BLOCKED', 'MERGEABLE', false]);
  w.calls.length = 0;
  cycleAt(root, w, 3);
  t('DS-1788 AC2 and the repo goes back to its idle cadence', [w.calls.map((c) => c.kind), S.readRepo(SLUG, root).cadence], [['list', 'merge'], 'idle']);
}

// ---- while polling, an idle repo's merge states are read again each cycle -------------------------------------
{
  const root = join(T, 'ds2072-poll');
  const w = github([{ ...node(1), mergeStateStatus: 'BLOCKED' }, node(2), node(3)]);
  cycleAt(root, w, 0);
  Object.assign(w.prs[0], { mergeStateStatus: 'CLEAN' });
  Object.assign(w.prs[1], { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' });
  w.calls.length = 0;
  cycleAt(root, w, 1);
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-2072 AC2 AC3 one query with the list unchanged stores a late CLEAN and a new conflict', [w.calls.map((c) => c.kind), prs['1'].value.merge_state, prs['2'].value.merge_state, prs['2'].value.mergeable, prs['2'].fetched_at],
    [['list', 'merge'], 'CLEAN', 'DIRTY', 'CONFLICTING', iso(at(1))]);
  t('DS-2072 AC4 its points count against the repo\'s budget', M.spentIn(S.readRepo(SLUG, root), at(1)), 4);
  const run = w.prs[2].commits.nodes[0].commit.statusCheckRollup;
  run.state = 'PENDING';
  run.contexts.nodes[0] = { __typename: 'CheckRun', name: 'tests', status: 'IN_PROGRESS', conclusion: null };
  cycleAt(root, w, 2);
  const p = S.readPrs(SLUG, root).prs['3'];
  t('DS-2072 AC1 a check started again is read the same cycle, and makes the next snapshot due', [p.value.checks.contexts[0].status, p.fetched_at, S.readRepo(SLUG, root).running], ['IN_PROGRESS', iso(at(2)), true]);
}
{
  const root = join(T, 'ds2072-poll-budget');
  const w = github([{ ...node(1), mergeStateStatus: 'BLOCKED' }, node(2)]);
  const cycle = (m) => M.cycle({ repos: [REPO], root, now: at(m), run: w.run, log, rand: () => 0.5, startedAt: iso(T0), repoPoints: 4 });
  cycle(0);
  cycle(1);
  w.calls.length = 0;
  cycle(2);
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-2072 AC4 with the hour\'s budget spent no recheck is made, and a BLOCKED copy does not count as fetched', [w.calls.map((c) => c.kind), prs['1'].fetched_at, prs['2'].fetched_at], [['list'], iso(at(1)), iso(at(2))]);
}
{
  // With no snapshot and no recheck (the hourly budget spent) the 304 counts PRs current: an UNKNOWN one is not.
  const root = join(T, 'ds1788-unknown-304');
  const w = github([{ ...node(1), mergeStateStatus: 'UNKNOWN' }, node(2)]);
  cycleAt(root, w, 0);
  M.cycle({ repos: [REPO], root, now: at(1), run: w.run, log, rand: () => 0.5, startedAt: iso(T0), repoPoints: 1 });
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-1788 AC2 a 304 does not count a PR whose merge state is UNKNOWN as fetched', [prs['1'].fetched_at, prs['2'].fetched_at], [iso(at(0)), iso(at(1))]);
}
{
  // A failed check keeps the snapshot due, and the snapshot is backing off: the recheck is made all the same.
  const root = join(T, 'ds2072-backoff');
  const w = github([node(1, { contexts: 2, check: 'FAILURE' }), { ...node(2), mergeStateStatus: 'BLOCKED' }, node(3)]);
  cycleAt(root, w, 0);
  S.writeRepo(SLUG, { ...S.readRepo(SLUG, root), backoff_until: iso(at(10)) }, root);
  w.prs[0].commits.nodes[0].commit.statusCheckRollup.contexts.nodes[0] = { __typename: 'CheckRun', name: 'c0', status: 'IN_PROGRESS', conclusion: null };
  w.prs[1].mergeStateStatus = 'CLEAN';
  Object.assign(w.prs[2], { mergeStateStatus: 'DIRTY', mergeable: 'CONFLICTING' });
  w.calls.length = 0;
  cycleAt(root, w, 1);
  const prs = S.readPrs(SLUG, root).prs;
  t('DS-2072 AC1 AC2 AC3 a repo whose snapshot is backing off has its re-run check, late CLEAN and conflict read',
    [w.calls.map((c) => c.kind), prs['1'].value.checks.contexts[0].status, prs['2'].value.merge_state, prs['3'].value.merge_state], [['list', 'merge', 'checks'], 'IN_PROGRESS', 'CLEAN', 'DIRTY']);
}

// AC1: a repo with no open PRs and no change is snapshotted every SNAPSHOT_EMPTY_MS, one with open PRs every
// SNAPSHOT_IDLE_MS, and repo.json and status say which.
{
  const root = join(T, 'ds1487-cadence');
  const empty = github([]), busy = github([node(1)]);
  const GLOBEX = { slug: 'globex__api', ghRepo: 'globex/api' };
  const run = (args, env) => (args.join(' ').includes('globex') ? busy : empty).run(args, env);
  const snapshotsAt = [];
  for (let m = 0; m <= 40; m++) {
    const r = M.cycle({ repos: [REPO, GLOBEX], root, now: at(m), run, log, rand: () => 0.5, startedAt: iso(T0) });
    for (const s of r.snapshots) snapshotsAt.push(`${s.repo}@${m}`);
  }
  t('DS-1487 AC1 a repo with no open PRs is snapshotted every 30 minutes; one with an open PR every 5',
    [snapshotsAt.filter((s) => s.startsWith('acme/')), snapshotsAt.filter((s) => s.startsWith('globex/')).length], [['acme/widgets@0', 'acme/widgets@30'], 9]);
  t('DS-1487 AC1 repo.json gives each repo\'s cadence', [S.readRepo(SLUG, root).cadence, S.readRepo(SLUG, root).cadence_ms, S.readRepo('globex__api', root).cadence], ['no open PRs', S.SNAPSHOT_EMPTY_MS, 'idle']);
  t('DS-1487 AC1 status shows it', S.status({ root, now: at(40) }).repos.map((r) => [r.slug, r.cadence]), [['acme__widgets', 'no open PRs'], ['globex__api', 'idle']]);
  empty.change((prs) => prs.push(node(9)));
  t('DS-1487 AC1 a PR opened in it is snapshotted the next cycle', M.cycle({ repos: [REPO], root, now: at(41), run, log, rand: () => 0.5, startedAt: iso(T0) }).snapshots.map((s) => s.repo), ['acme/widgets']);
}

// AC4: a repo over its hourly budget is slowed alone, and that is recorded.
{
  const root = join(T, 'ds1487-budget');
  const costly = github([node(1, { running: true })]), cheap = github([node(2, { running: true })]);
  const GLOBEX = { slug: 'globex__api', ghRepo: 'globex/api' };
  const run = (args, env) => (args.join(' ').includes('globex') ? cheap : costly).run(args, env);
  const cycleWith = (m, repoPoints) => M.cycle({ repos: [REPO, GLOBEX], root, now: at(m), run, log, rand: () => 0.5, startedAt: iso(T0), repoPoints });
  const budgets = { acme: 10, globex: 1000 };
  logs = [];
  const snapshotsAt = { acme: [], globex: [] };
  for (let m = 0; m <= 25; m++) {
    // Each repo's budget: the row's figure is one for all repos, so each cycle names the one under test.
    for (const r of [REPO, GLOBEX]) {
      const key = r.ghRepo.split('/')[0];
      const got = M.cycle({ repos: [r], root, now: at(m), run, log, rand: () => 0.5, startedAt: iso(T0), repoPoints: budgets[key] });
      if (got.snapshots.length) snapshotsAt[key].push(m);
    }
  }
  t('DS-1487 AC4 a repo past its hourly points budget is snapshotted every 10 minutes, not every cycle', snapshotsAt.acme, [0, 1, 2, 3, 13, 23]);
  t('DS-1487 AC4 another repo on the same installation keeps its cadence', snapshotsAt.globex.length, 26);
  const r = S.readRepo(SLUG, root);
  t('DS-1487 AC4 repo.json records it: when, the spend and the budget', [r.over_budget, r.cadence, r.cadence_ms], [{ since: iso(at(4)), spent: 12, budget: 10 }, 'over budget', M.OVER_BUDGET_EVERY_MS]);
  t('DS-1487 AC4 and it is logged once', logs.filter((l) => /acme\/widgets: the mirror spent 12 GraphQL points on it in the last hour, over its budget of 10/.test(l)).length, 1);
  t('DS-1487 AC4 status names it', S.status({ root, now: at(25) }).repos.find((x) => x.slug === SLUG).over_budget, { since: iso(at(4)), spent: 12, budget: 10 });
  logs = [];
  cycleWith(26, 1000);
  t('DS-1487 AC4 under the budget again: read as usual, logged, and the record gone', [logs.some((l) => /acme\/widgets: the last hour's spend \(\d+ GraphQL points\) is under its budget of 1000 again/.test(l)), 'over_budget' in S.readRepo(SLUG, root)], [true, false]);
  t('DS-1487 AC4 a fetch on request counts against the repo too', (() => {
    S.writeRequest(SLUG, 77, { at: iso(at(26.5)), why: 'test' }, root);
    costly.closed.push({ ...node(77), state: 'MERGED' });
    const before = M.spentIn(S.readRepo(SLUG, root), at(27));
    M.serve({ repos: [REPO], root, now: at(27), run, log, rand: () => 0.5, cycleAt: at(26) });
    return M.spentIn(S.readRepo(SLUG, root), at(27)) - before;
  })(), 1);
  t('DS-1487 AC4 only the last hour counts', M.spentIn({ spent: [[iso(at(0)), 5], [iso(at(30)), 7]] }, at(60)), 7);
}
{
  const { benchSettingError } = await import('../desk/bin/machine.mjs');
  t('DS-1487 AC4 the budget\'s default is a quarter of the hourly limit of the bucket the repo reads from',
    [M.repoBudget({ buckets: { graphql: { limit: 5000 } } }), M.repoBudget({ as: { app: true, owner: 'acme' }, buckets: { 'graphql@acme': { limit: 5400 } } }), M.repoBudget({ buckets: {} })], [1250, 1350, 1250]);
  t('DS-1487 AC4 the machine profile row sets it', [M.repoBudget({ buckets: { graphql: { limit: 5400 } }, repoPoints: 600 }), M.repoPointsRow('600'), M.repoPointsRow(null), M.repoPointsRow('0'), M.repoPointsRow('lots'), M.repoPointsRow('1e3')], [600, 600, null, null, null, null]);
  t('DS-1487 AC4 desk-env machine set takes a whole number of points and refuses anything else',
    [benchSettingError(M.REPO_POINTS_KEY, '1350'), /want a whole number of GraphQL points an hour/.test(benchSettingError(M.REPO_POINTS_KEY, '0') ?? '')], [null, true]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
