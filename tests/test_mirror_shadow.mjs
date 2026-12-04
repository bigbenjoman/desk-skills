// suite: mirror-shadow (the gate's and the pass's live PR reads compared with the GitHub mirror's copy, and the report)
// layer: L2
// covers: desk/bin/mirror/shadow.mjs desk/bin/mirror/store.mjs desk/bin/gate.mjs desk/bin/pass.mjs
// A stub mirror store (a daemon record naming this process, so it reads as running) holding matching,
// differing, old, stale and missing copies; the gate's and the pass's `gh pr view` answers as fixtures;
// the real `gate.mjs pr` against a fake gh, with and without a running mirror. Scratch directory only:
// nothing touches GitHub or your real mirror.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('mirror-shadow-');
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(SRC, 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const S = await import('../desk/bin/mirror/store.mjs');
const SH = await import('../desk/bin/mirror/shadow.mjs');
const { prOf } = await import('../desk/bin/mirror/mirror.mjs');
const { normaliseRollup: normalise } = await import('../desk/bin/gate.mjs');

const NOW = Date.parse('2026-12-03T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SLUG = 'acme__widgets';
// A GraphQL node as the mirror's snapshot reads it (mirror.mjs prOf).
const node = (n, { head = 'h1', draft = false, merge = 'CLEAN', review = null, checks = [['tests', 'COMPLETED', 'SUCCESS']], complete = true } = {}) => ({
  number: n, title: `PR ${n}`, isDraft: draft, author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main',
  updatedAt: iso(NOW), mergeStateStatus: merge, mergeable: 'MERGEABLE', reviewDecision: review, autoMergeRequest: null,
  latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false }, nodes: [] },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: checks.length, pageInfo: { hasNextPage: !complete },
    nodes: checks.map(([name, status, conclusion]) => ({ __typename: 'CheckRun', name, status, conclusion, startedAt: iso(NOW - 600000), completedAt: conclusion ? iso(NOW - 300000) : null, detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' })) } } } }] },
});
// A mirror root with a daemon running (this process), the repo reconciled, and PRs stored as `prs`
// gives them: { <n>: { node, fetchedAgo (ms) } }.
function mirror(name, prs, { daemon = true, on = true, reconciled = true } = {}) {
  const root = join(T, name);
  mkdirSync(join(root, SLUG), { recursive: true });
  if (daemon) S.writeMirror({ pid: process.pid, started_at: iso(NOW - 3600000), cycle_at: iso(NOW - 10000), on, commit: 'x' }, root);
  S.writeRepo(SLUG, { repo: 'acme/widgets', snapshot_at: iso(reconciled ? NOW - 30000 : NOW - 7200000) }, root);
  S.writePrs(SLUG, { at: iso(NOW), prs: Object.fromEntries(Object.entries(prs).map(([n, p]) => {
    const value = prOf(p.node);
    return [n, { value, fetched_at: iso(NOW - p.fetchedAgo), source: 'snapshot', fingerprint: S.fingerprint(value) }];
  })) }, root);
  return root;
}
// The gate's `gh pr view --json number,title,headRefOid,…,statusCheckRollup` answer.
const gateView = (n, { head = 'h1', draft = false, merge = 'CLEAN', review = '', checks = [['tests', 'COMPLETED', 'SUCCESS', NOW - 300000]], autoMerge = null } = {}) => ({
  number: n, title: `PR ${n}`, headRefOid: head, headRefName: `b${n}`, baseRefName: 'main', isDraft: draft, mergeStateStatus: merge, reviewDecision: review,
  autoMergeRequest: autoMerge,
  statusCheckRollup: checks.map(([name, status, conclusion, at]) => ({ __typename: 'CheckRun', name, status, conclusion, workflowName: 'ci', startedAt: iso(NOW - 600000), completedAt: conclusion ? iso(at) : '0001-01-01T00:00:00Z',
    detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' })),
});
// The pass's `gh pr view --json state,…,commits,mergeCommit` answer.
const passView = (n, { state = 'OPEN', head = 'h1', headAt = NOW - 3600000, mergeable = 'MERGEABLE', review = '', reviews = [] } = {}) => {
  const { autoMergeRequest: _, number: __, title: ___, ...v } = gateView(n, { head, review });
  return { ...v, state, mergeable, reviews, commits: [{ oid: head, committedDate: iso(headAt) }] };
};
const { localDay } = await import('../desk/bin/machine.mjs');
const rec = (root, n, view, reader = 'gate', extra = {}) => SH.shadowRecord({ slug: SLUG, n, reader, view, normalise, root, now: NOW, ...extra });
const pick = (r) => r && { result: r.result, skip: r.skip, age_s: r.age_s, mismatches: (r.mismatches ?? []).map((m) => [m.field, m.live, m.mirror, m.explained]) };

// ---- AC1: a fresh copy is compared, each differing field logged with both values and the age ----------
{
  const root = mirror('ac1', {
    1: { node: node(1), fetchedAgo: 60000 },
    2: { node: node(2, { draft: true, merge: 'BLOCKED', checks: [['tests', 'IN_PROGRESS', null]] }), fetchedAgo: 90000 },
  });
  const same = rec(root, 1, gateView(1));
  t('AC1 a matching copy fetched 60s ago: compared, no mismatch', pick(same), { result: 'compared', skip: undefined, age_s: 60, mismatches: [] });
  t('AC1 every gate field the read carries is compared', same.fields, ['head_sha', 'head_ref', 'base_ref', 'draft', 'merge_state', 'review_decision', 'auto_merge', 'checks']);
  // The live check finished 10s ago, after the mirror fetched its copy 90s ago.
  const diff = rec(root, 2, gateView(2, { checks: [['tests', 'COMPLETED', 'SUCCESS', NOW - 10000]] }));
  t('AC1 a differing copy: each field with the live and the mirror value, and the age', pick(diff), { result: 'compared', skip: undefined, age_s: 90, mismatches: [
    ['draft', false, true, false],
    ['merge_state', 'CLEAN', 'BLOCKED', true],
    ['checks', ['tests: completed/success'], ['tests: in_progress/-'], true],
  ] });
  t('AC1 a check that finished before the mirror fetched: not explained by its age',
    pick(rec(root, 2, gateView(2))).mismatches.map(([f, , , e]) => [f, e]), [['draft', false], ['merge_state', false], ['checks', false]]);
  t('AC1 the mismatch carries the PR, the reader and when the mirror fetched it', [diff.pr, diff.reader, diff.repo, diff.fetched_at], [2, 'gate', SLUG, iso(NOW - 90000)]);
  // The checks are left out where the mirror holds only some of them.
  const partial = mirror('ac1-partial', { 3: { node: node(3, { checks: [['tests', 'IN_PROGRESS', null]], complete: false }), fetchedAgo: 30000 } });
  t('AC1 a copy holding only some checks: the checks are not compared', [rec(partial, 3, gateView(3)).fields.includes('checks'), rec(partial, 3, gateView(3)).mismatches], [false, []]);

  // The pass's read: mergeable and the head's time, no auto-merge.
  const p = mirror('ac1-pass', { 4: { node: node(4, { head: 'old' }), fetchedAgo: 30000 }, 5: { node: node(5, { head: 'old' }), fetchedAgo: 30000 } });
  const newer = rec(p, 4, passView(4, { head: 'new', headAt: NOW - 10000 }), 'pass');
  t('AC1 the pass compares mergeable and not auto-merge', [newer.fields.includes('mergeable'), newer.fields.includes('auto_merge')], [true, false]);
  t('AC1 a head pushed after the mirror fetched: explained by its age', pick(newer).mismatches, [['head_sha', 'new', 'old', true]]);
  t('AC1 a head committed before the mirror fetched: not explained', pick(rec(p, 5, passView(5, { head: 'new', headAt: NOW - 600000 }), 'pass')).mismatches, [['head_sha', 'new', 'old', false]]);
  t('AC1 a closed or merged PR (which the mirror never holds) logs nothing', rec(p, 4, passView(4, { state: 'MERGED' }), 'pass'), null);
  // A review submitted after the fetch explains a review decision the mirror lacks.
  const rv = rec(p, 4, passView(4, { head: 'old', review: 'APPROVED', reviews: [{ state: 'APPROVED', submittedAt: iso(NOW - 5000) }] }), 'pass');
  t('AC1 a review decision changed by a review after the fetch: explained', pick(rv).mismatches, [['review_decision', 'APPROVED', null, true]]);

  // shadowRead writes the record to the day's file and returns it; the live read is untouched.
  const dir = join(T, 'log-ac1');
  const view = gateView(2);
  const before = JSON.stringify(view);
  const r = SH.shadowRead({ repo: 'acme/widgets', n: 2, reader: 'gate', view, normalise, root, now: NOW, dir });
  const lines = readFileSync(join(dir, `${localDay(new Date(NOW))}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('AC1 shadowRead logs one line for the read, the record it returns', [lines.length, lines[0].mismatches.length, r.mismatches.length], [1, 3, 3]);
  t('AC1 the live read is used as it was', JSON.stringify(view), before);
}

// ---- AC2: an old or missing copy is counted as skipped, with no mismatch --------------------------------
{
  const root = mirror('ac2', { 1: { node: node(1, { draft: true }), fetchedAgo: 150000 }, 2: { node: node(2), fetchedAgo: 600000 } });
  t('AC2 a copy fetched 150s ago: skipped as old, no mismatch', pick(rec(root, 1, gateView(1))), { result: 'skipped', skip: 'old', age_s: 150, mismatches: [] });
  t('AC2 one fetched 600s ago too', pick(rec(root, 2, gateView(2))).skip, 'old');
  t('AC2 no copy at all: skipped as missing', pick(rec(root, 9, gateView(9))), { result: 'skipped', skip: 'missing', age_s: null, mismatches: [] });
  const stale = mirror('ac2-stale', { 1: { node: node(1, { draft: true }), fetchedAgo: 30000 } }, { reconciled: false });
  t('AC2 a repo the daemon has not reconciled since it started: skipped as stale', pick(rec(stale, 1, gateView(1))).skip, 'stale');
  t('AC2 a copy exactly 120s old is still compared', pick(rec(mirror('ac2-edge', { 1: { node: node(1), fetchedAgo: 120000 } }), 1, gateView(1))).result, 'compared');
}

// ---- AC3: the report ---------------------------------------------------------------------------------
{
  const L = (pr, mismatches, fields = ['draft', 'checks']) => ({ at: iso(NOW - 3600000), repo: SLUG, pr, reader: 'gate', result: 'compared', age_s: 30, fields, mismatches });
  const lines = [
    L(1, []), L(2, []), L(3, [{ field: 'checks', explained: true }]), L(4, [{ field: 'checks', explained: false }, { field: 'draft', explained: false }]),
    { at: iso(NOW - 3600000), repo: SLUG, pr: 5, reader: 'pass', result: 'skipped', skip: 'old' },
    { at: iso(NOW - 3600000), repo: SLUG, pr: 6, reader: 'pass', result: 'skipped', skip: 'missing' },
    { at: iso(NOW - 3 * 86400000), repo: SLUG, pr: 7, reader: 'gate', result: 'compared', fields: ['draft'], mismatches: [{ field: 'draft' }] },
  ];
  const s = SH.summarise(lines.slice(0, 6));
  t('AC3 per field: comparisons, mismatches and how many the age explains', s.fields, { draft: { compared: 4, mismatched: 1, explained: 0 }, checks: { compared: 4, mismatched: 2, explained: 1 } });
  t('AC3 skipped reads counted by why', [s.compared, s.skipped], [4, { old: 1, missing: 1 }]);
  const dir = join(T, 'log-ac3');
  for (const l of lines) SH.appendRecord(l, dir, new Date(Date.parse(l.at)));
  const from = new Date(NOW - 86400000), to = new Date(NOW);
  const got = SH.readRecords(dir, from, to);
  t('AC3 a day of lines is read, an older day left out', got.length, 6);
  const out = SH.reportLines(got, { from, to }).join('\n');
  t('AC3 the report prints each field with its rate and the age-explained count',
    out.split('\n').slice(3), ['field   compared  mismatched    rate  explained by age', 'checks         4           2  50.00%                 1', 'draft          4           1  25.00%                 0']);
  t('AC3 and the reads compared and skipped', out.split('\n')[1], '4 reads compared, 2 skipped (1 old, 1 missing)');
  t('AC3 a window with no comparisons says so', SH.reportLines([], { from, to }).slice(-1), ['No comparisons in this window.']);
  // The CLI, over the last 24 hours of the folder DESK_MIRROR_SHADOW_DIR names.
  const cliDir = join(T, 'log-cli');
  SH.appendRecord({ ...L(1, [{ field: 'draft', explained: false }]), at: iso(Date.now() - 60000) }, cliDir, new Date());
  const cli = spawnSync(process.execPath, [join(BIN, 'mirror', 'mirror.mjs'), 'shadow'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_SHADOW_DIR: cliDir } });
  t('AC3 mirror.mjs shadow prints the report', [cli.status, /^draft\s+1\s+1\s+100\.00%\s+0$/m.test(cli.stdout)], [0, true]);
}

// ---- AC4: with the mirror not running, nothing is compared or logged ----------------------------------
{
  const copy = { 1: { node: node(1, { draft: true }), fetchedAgo: 30000 } };
  t('AC4 no daemon record: nothing logged', rec(mirror('ac4-none', copy, { daemon: false }), 1, gateView(1)), null);
  t('AC4 the daemon off in the machine profile: nothing logged', rec(mirror('ac4-off', copy, { on: false }), 1, gateView(1)), null);
  t('AC4 a daemon whose pid is gone: nothing logged', rec(mirror('ac4-dead', copy), 1, gateView(1), 'gate', { live: () => false }), null);
  const dir = join(T, 'log-ac4');
  t('AC4 shadowRead writes no file then', [SH.shadowRead({ repo: SLUG, n: 1, reader: 'gate', view: gateView(1), root: join(T, 'ac4-none'), now: NOW, dir }), existsSync(dir)], [null, false]);
  t('AC4 a mirror folder that cannot be read never throws', SH.shadowRead({ repo: SLUG, n: 1, reader: 'gate', view: gateView(1), root: '/nonexistent/\0bad', dir }), null);
}

// ---- the real gate.mjs pr, against a fake gh: the same verdict and gh calls with or without the mirror ----
{
  const stub = join(T, 'stub');
  mkdirSync(stub, { recursive: true });
  writeFileSync(join(T, 'view.json'), JSON.stringify(gateView(1)));
  writeFileSync(join(stub, 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
if (a[0] === 'pr' && a[1] === 'view') console.log(fs.readFileSync(${JSON.stringify(join(T, 'view.json'))}, 'utf8'));
else console.log('[]');
`, { mode: 0o755 });
  const config = join(T, 'config.md');
  writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 4. Tracker, tools and team', '| Field | Value |', '|---|---|', '| Tracker | `none` |', '| Required checks | `tests` |', '| Merge holds | `none` |', ''].join('\n'));
  const gate = (root, log, dir) => spawnSync(process.execPath, [join(BIN, 'gate.mjs'), 'pr', '1', '--repo', 'acme/widgets'], { encoding: 'utf8',
    env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_MIRROR_DIR: root, DESK_MIRROR_SHADOW_DIR: dir, GH_LOG: log } });
  // A running daemon reads as running by its pid and its last cycle, so this one is stamped now.
  const live = join(T, 'gate-live');
  mkdirSync(join(live, SLUG), { recursive: true });
  const now = Date.now();
  S.writeMirror({ pid: process.pid, started_at: iso(now - 3600000), cycle_at: iso(now - 5000), on: true, commit: 'x' }, live);
  S.writeRepo(SLUG, { repo: 'acme/widgets', snapshot_at: iso(now - 10000) }, live);
  const value = prOf(node(1, { draft: true }));
  S.writePrs(SLUG, { at: iso(now), prs: { 1: { value, fetched_at: iso(now - 20000), source: 'snapshot', fingerprint: S.fingerprint(value) } } }, live);
  const off = gate(join(T, 'gate-none'), join(T, 'gh-off.log'), join(T, 'gate-log-off'));
  const on = gate(live, join(T, 'gh-on.log'), join(T, 'gate-log-on'));
  t('the gate reads a verdict with the mirror off', [off.status, JSON.parse(off.stdout || '{}').gate?.state, off.stderr.trim()], [0, 'pass', '']);
  t('AC4 the gate\'s verdict is the same whether the mirror runs or not', on.stdout, off.stdout);
  t('AC4 and so are its gh calls', readFileSync(join(T, 'gh-on.log'), 'utf8'), readFileSync(join(T, 'gh-off.log'), 'utf8'));
  t('AC4 with the mirror off the gate logs nothing', existsSync(join(T, 'gate-log-off')), false);
  const logged = (() => { try { return readFileSync(join(T, 'gate-log-on', `${localDay(new Date())}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } })();
  t('AC1 the gate logs the draft its live read and the mirror disagree on, and decides on the live one',
    logged.map((r) => [r.reader, r.pr, r.mismatches.map((m) => [m.field, m.live, m.mirror])]), [['gate', 1, [['draft', false, true]]]]);
}

// ---- the pass calls it on each live read of a PR ------------------------------------------------------
{
  const src = readFileSync(join(BIN, 'pass.mjs'), 'utf8');
  const body = src.slice(src.indexOf('function readPrStatus('), src.indexOf('\n}\n', src.indexOf('function readPrStatus(')));
  t('the pass compares its readPrStatus read, after parsing it and before building the status',
    /if \(!v\?\.state\) return null;[\s\S]*shadowRead\(\{ repo: GH_REPO, n, reader: 'pass', view: v, normalise: normaliseRollup \}\);[\s\S]*return \{/.test(body), true);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
