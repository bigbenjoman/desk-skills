// suite: mirror-shadow (the gate's and the pass's live PR reads compared with the GitHub mirror's copy, and the report)
// layer: L3
// covers: desk/bin/mirror/shadow.mjs desk/bin/mirror/store.mjs desk/bin/gate.mjs desk/bin/pass.mjs desk/bin/review-threads.mjs
// A stub mirror store (a daemon record naming this process, so it reads as running) holding matching,
// differing, old, stale and missing copies; the gate's and the pass's `gh pr view` answers as fixtures;
// the real `gate.mjs pr` and `held` and the real pass.mjs against a fake gh, with and without a running
// mirror. Scratch directory only:
// nothing touches GitHub or your real mirror.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
const { appendRecord, readCalls } = await import('../desk/bin/gh-calls.mjs');
const { prOf } = await import('../desk/bin/mirror/mirror.mjs');
const { latestPerCheck: latest, normaliseRollup: normalise, requiredPasses: passes } = await import('../desk/bin/gate.mjs');

const NOW = Date.parse('2026-12-03T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SLUG = 'acme__widgets';
// A GraphQL node as the mirror's snapshot reads it (mirror.mjs prOf).
const node = (n, { head = 'h1', headAt = NOW - 3600000, draft = false, merge = 'CLEAN', review = null, checks = [['tests', 'COMPLETED', 'SUCCESS']], complete = true,
  workflow = 'ci', base = 'b1', reviews = [], threads = [] } = {}) => ({
  number: n, title: `PR ${n}`, isDraft: draft, author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main', baseRefOid: base, mergeCommit: null,
  updatedAt: iso(NOW), mergeStateStatus: merge, mergeable: 'MERGEABLE', reviewDecision: review, autoMergeRequest: null,
  reviews: { nodes: reviews }, reviewThreads: { totalCount: threads.length, pageInfo: { hasNextPage: false }, nodes: threads },
  commits: { nodes: [{ commit: { oid: head, committedDate: iso(headAt), statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: checks.length, pageInfo: { hasNextPage: !complete },
    nodes: checks.map(([name, status, conclusion]) => ({ __typename: 'CheckRun', name, status, conclusion, startedAt: iso(NOW - 600000), completedAt: conclusion ? iso(NOW - 300000) : null,
      detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1', checkSuite: { workflowRun: { workflow: { name: workflow } } } })) } } } }] },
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
const rec = (root, n, view, reader = 'gate', extra = {}) => SH.shadowRecord({ slug: SLUG, n, reader, view, normalise, latest, passes, root, now: NOW, ...extra });
const pick = (r) => r && { result: r.result, skip: r.skip, age_s: r.age_s, mismatches: (r.mismatches ?? []).map((m) => [m.field, m.live, m.mirror, m.explained]) };

// ---- AC1: a fresh copy is compared, each differing field logged with both values and the age ----------
{
  const root = mirror('ac1', {
    1: { node: node(1), fetchedAgo: 60000 },
    2: { node: node(2, { draft: true, merge: 'BLOCKED', checks: [['tests', 'IN_PROGRESS', null]] }), fetchedAgo: 90000 },
  });
  const same = rec(root, 1, gateView(1));
  t('AC1 a matching copy fetched 60s ago: compared, no mismatch', pick(same), { result: 'compared', skip: undefined, age_s: 60, mismatches: [] });
  t('AC1 every gate field the read carries is compared', same.fields, ['head_sha', 'head_ref', 'base_ref', 'draft', 'merge_state', 'review_decision', 'auto_merge', 'checks', 'check_workflows']);
  // The live check finished 10s ago, after the mirror fetched its copy 90s ago.
  const diff = rec(root, 2, gateView(2, { checks: [['tests', 'COMPLETED', 'SUCCESS', NOW - 10000]] }));
  t('AC1 a differing copy: each field with the live and the mirror value, and the age', pick(diff), { result: 'compared', skip: undefined, age_s: 90, mismatches: [
    ['draft', false, true, null],
    ['merge_state', 'CLEAN', 'BLOCKED', true],
    ['checks', ['tests: completed/success'], ['tests: in_progress/-'], true],
  ] });
  t('AC1 a check that finished before the mirror fetched: not explained by its age; the draft, with no change time, judged neither way',
    pick(rec(root, 2, gateView(2))).mismatches.map(([f, , , e]) => [f, e]), [['draft', null], ['merge_state', false], ['checks', false]]);
  t('AC1 the mismatch carries the PR, the reader and when the mirror fetched it', [diff.pr, diff.reader, diff.repo, diff.fetched_at], [2, 'gate', SLUG, iso(NOW - 90000)]);
  // The checks are left out where the mirror holds only some of them.
  const partial = mirror('ac1-partial', { 3: { node: node(3, { checks: [['tests', 'IN_PROGRESS', null]], complete: false }), fetchedAgo: 30000 } });
  t('AC1 a copy holding only some checks: the checks are not compared', [rec(partial, 3, gateView(3)).fields.includes('checks'), rec(partial, 3, gateView(3)).mismatches], [false, []]);

  // The pass's read: mergeable and the head's time, no auto-merge.
  const p = mirror('ac1-pass', { 4: { node: node(4, { head: 'old' }), fetchedAgo: 30000 }, 5: { node: node(5, { head: 'old' }), fetchedAgo: 30000 } });
  const newer = rec(p, 4, passView(4, { head: 'new', headAt: NOW - 10000 }), 'pass');
  t('AC1 the pass compares mergeable and not auto-merge', [newer.fields.includes('mergeable'), newer.fields.includes('auto_merge')], [true, false]);
  t('AC1 a head pushed after the mirror fetched: explained by its age', pick(newer).mismatches, [['head_sha', 'new', 'old', true], ['head_at', iso(NOW - 10000), iso(NOW - 3600000), true]]);
  t('AC1 a head committed before the mirror fetched: not explained', pick(rec(p, 5, passView(5, { head: 'new', headAt: NOW - 600000 }), 'pass')).mismatches,
    [['head_sha', 'new', 'old', false], ['head_at', iso(NOW - 600000), iso(NOW - 3600000), false]]);
  t('AC1 a closed or merged PR (which the mirror never holds) logs nothing', rec(p, 4, passView(4, { state: 'MERGED' }), 'pass'), null);
  // A review submitted after the fetch explains a review decision the mirror lacks.
  const rv = rec(p, 4, passView(4, { head: 'old', review: 'APPROVED', reviews: [{ id: 'R9', author: { login: 'rev' }, body: 'ok', state: 'APPROVED', submittedAt: iso(NOW - 5000), commit: { oid: 'old' } }] }), 'pass');
  t('AC1 a review decision changed by a review after the fetch: explained', pick(rv).mismatches.find((m) => m[0] === 'review_decision'), ['review_decision', 'APPROVED', null, true]);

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
  // A write asked for a newer copy after the mirror fetched this one, 30s ago.
  const asked = mirror('ac2-asked', { 1: { node: node(1, { draft: true }), fetchedAgo: 30000 } });
  S.writeRequest(SLUG, 1, { at: iso(NOW - 10000), why: 'pushed' }, asked);
  const ar = rec(asked, 1, gateView(1));
  t('AC2 a fresh copy a write has asked to replace: skipped as stale, no mismatch, saying why', [pick(ar), /asked at .* \(pushed\)/.test(ar.why)],
    [{ result: 'skipped', skip: 'stale', age_s: 30, mismatches: [] }, true]);
  t('AC2 a copy exactly 120s old is still compared', pick(rec(mirror('ac2-edge', { 1: { node: node(1), fetchedAgo: 120000 } }), 1, gateView(1))).result, 'compared');
  t('AC2 one 120.4s old, which rounds to 120s, is skipped as old', pick(rec(mirror('ac2-edge2', { 1: { node: node(1), fetchedAgo: 120400 } }), 1, gateView(1))).skip, 'old');
}

// ---- AC3: the report ---------------------------------------------------------------------------------
{
  const L = (pr, mismatches, fields = ['draft', 'checks']) => ({ at: iso(NOW - 3600000), repo: SLUG, pr, reader: 'gate', result: 'compared', age_s: 30, fields, mismatches });
  const lines = [
    L(1, []), L(2, []), L(3, [{ field: 'checks', explained: true }]), L(4, [{ field: 'checks', explained: false }, { field: 'draft', explained: null }]),
    { at: iso(NOW - 3600000), repo: SLUG, pr: 5, reader: 'pass', result: 'skipped', skip: 'old' },
    { at: iso(NOW - 3600000), repo: SLUG, pr: 6, reader: 'pass', result: 'skipped', skip: 'missing' },
    { at: iso(NOW - 3 * 86400000), repo: SLUG, pr: 7, reader: 'gate', result: 'compared', fields: ['draft'], mismatches: [{ field: 'draft' }] },
  ];
  const s = SH.summarise(lines.slice(0, 6));
  t('AC3 per repo and field: comparisons, harmful mismatches by why, and those only delayed', s.repos[SLUG].fields,
    { draft: { compared: 4, harmful: 1, lacked: 0, unexplained: 0, untimed: 1, delayed: 0, unjudged: 0 }, checks: { compared: 4, harmful: 1, lacked: 0, unexplained: 1, untimed: 0, delayed: 1, unjudged: 0 } });
  t('AC3 skipped reads counted by why', [s.repos[SLUG].compared, s.repos[SLUG].skipped], [4, { old: 1, missing: 1 }]);
  const dir = join(T, 'log-ac3');
  for (const l of lines) appendRecord(l, dir, new Date(Date.parse(l.at)));
  const from = new Date(NOW - 86400000), to = new Date(NOW);
  const got = readCalls(dir, from, to);
  t('AC3 a day of lines is read, an older day left out', got.length, 6);
  const out = SH.reportLines(got, { from, to }).join('\n');
  t('AC3 the report prints each repo\'s field with its harmful rate, why, and those delayed',
    out.split('\n').slice(3).map((l) => l.split(/ {2,}/)), [['repo', 'field', 'compared', 'harmful', 'rate', 'pass GitHub lacks', 'not explained by age', 'no change time', 'delayed', 'unknown'],
      [SLUG, 'checks', '4', '1', '25.00%', '0', '1', '0', '1', '0'], [SLUG, 'draft', '4', '1', '25.00%', '0', '0', '1', '0', '0'],
      [''], ['Check-run lag: the mirror\'s age on the 2 reads with a checks mismatch, median 30s, p90 30s'], [''],
      [`The mirror fails: ${SLUG} checks 25.00% harmful (1 of 4 reads), against under 1%`], [`The mirror fails: ${SLUG} draft 25.00% harmful (1 of 4 reads), against under 1%`]]);
  t('AC3 and the reads compared and skipped', out.split('\n')[1], '4 reads compared, 2 skipped (1 old, 1 missing)');
  t('AC3 a window with no comparisons says so', SH.reportLines([], { from, to }).slice(-3), ['No comparisons in this window.', '', 'Too little to judge: no reads in this window']);
  // The CLI, over the last 24 hours of the folder DESK_MIRROR_SHADOW_DIR names.
  const cliDir = join(T, 'log-cli');
  appendRecord({ ...L(1, [{ field: 'draft', explained: false }]), at: iso(Date.now() - 60000) }, cliDir, new Date());
  const cli = spawnSync(process.execPath, [join(BIN, 'mirror', 'mirror.mjs'), 'shadow'], { encoding: 'utf8', env: { ...process.env, DESK_MIRROR_SHADOW_DIR: cliDir } });
  t('AC3 mirror.mjs shadow prints the report', [cli.status, /^acme__widgets\s+draft\s+1\s+1\s+100\.00%\s+0\s+1\s+0\s+0\s+0$/m.test(cli.stdout)], [0, true]);
  // A day of 23 hours: in London the clocks go forward on Sunday 2027-03-28, so stepping 24 hours from
  // 23:30 the Saturday before lands on Monday. Every day file the window touches is still read.
  const tz = process.env.TZ;
  process.env.TZ = 'Europe/London';
  const dst = join(T, 'log-dst');
  const sunday = new Date(2027, 2, 28, 12, 0);
  appendRecord({ ...L(8, []), at: sunday.toISOString() }, dst, sunday);
  const sat = new Date(2027, 2, 27, 23, 30);
  t('AC3 the day the clocks go forward is read', readCalls(dst, sat, new Date(sat.getTime() + 86400000)).map((r) => r.pr), [8]);
  if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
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

// ---- DS-1694: reads the shadow cannot judge are not counted as mismatches ---------------------------------
{
  const root = mirror('unjudged', { 1: { node: node(1), fetchedAgo: 30000 } });
  // A read whose commits do not hold its head carries no head time.
  const noHead = rec(root, 1, { ...gateView(1), commits: [{ oid: 'h0', committedDate: iso(NOW - 7200000) }] });
  t('DS-1694 AC1 a read whose commits do not hold its head: head_at not compared, no mismatch', [noHead.fields.includes('head_at'), pick(noHead).mismatches], [false, []]);
  const unknown = rec(root, 1, { ...passView(1, { mergeable: 'UNKNOWN' }), mergeStateStatus: 'UNKNOWN' }, 'pass');
  t('DS-1694 AC2 a live UNKNOWN mergeable and merge state: not compared, listed as unjudged, no mismatch',
    [unknown.fields.includes('mergeable'), unknown.fields.includes('merge_state'), unknown.unjudged, pick(unknown).mismatches], [false, false, ['merge_state', 'mergeable'], []]);
  t('DS-1694 AC2 a known mergeable is still compared', pick(rec(root, 1, passView(1, { mergeable: 'CONFLICTING' }), 'pass')).mismatches, [['mergeable', 'CONFLICTING', 'MERGEABLE', false]]);
  // The mirror stored GitHub's UNKNOWN; the live read has the value GitHub has since worked out.
  const held = mirror('unjudged-stored', { 1: { node: { ...node(1, { merge: 'UNKNOWN' }), mergeable: 'UNKNOWN' }, fetchedAgo: 30000 } });
  const stored = rec(held, 1, { ...passView(1, { mergeable: 'CONFLICTING' }), mergeStateStatus: 'DIRTY' }, 'pass');
  t('DS-1788 AC2 a stored UNKNOWN mergeable and merge state: not compared, listed as unjudged, no mismatch',
    [stored.fields.includes('mergeable'), stored.fields.includes('merge_state'), stored.unjudged, pick(stored).mismatches], [false, false, ['merge_state', 'mergeable'], []]);
  // The threads read's GraphQL payload carries its head commit's time.
  const { THREADS_QUERY } = await import('../desk/bin/review-threads.mjs');
  t('DS-1694 AC3 THREADS_QUERY asks for the head commit and its time', THREADS_QUERY.includes('commits(last:1){nodes{commit{oid committedDate}}}'), true);
  const threads = (head, at) => ({ headRefOid: head, reviewDecision: null, commits: { nodes: [{ commit: { oid: head, committedDate: iso(at) } }] } });
  const pushed = rec(root, 1, threads('h2', NOW - 10000), 'threads');
  t('DS-1694 AC3 a threads head pushed after the mirror fetched: the mismatch carries the commit time, explained',
    pushed.mismatches.map((m) => [m.field, m.live, m.mirror, m.changed_at, m.explained]),
    [['head_sha', 'h2', 'h1', iso(NOW - 10000), true], ['head_at', iso(NOW - 10000), iso(NOW - 3600000), iso(NOW - 10000), true]]);
  t('DS-1694 AC3 one committed before the fetch: not explained', pick(rec(root, 1, threads('h2', NOW - 600000), 'threads')).mismatches.map(([f, , , e]) => [f, e]),
    [['head_sha', false], ['head_at', false]]);
  // The report: unjudged reads counted apart, and the mirror's age on reads with a checks mismatch.
  const L = (age_s, mismatches, unjudged) => ({ repo: SLUG, result: 'compared', age_s, fields: ['checks', 'mergeable'], mismatches, ...(unjudged ? { unjudged } : {}) });
  const recs = [L(10, [{ field: 'checks', explained: true }]), L(40, [{ field: 'check_workflows', explained: false }]), L(90, [{ field: 'checks', explained: false }, { field: 'check_workflows', explained: false }]),
    L(115, [{ field: 'mergeable', explained: false }]), L(20, [], ['mergeable']), L(30, [{ field: 'checks', explained: true }])];
  const s = SH.summarise(recs);
  t('DS-1694 AC2 the report counts a live UNKNOWN apart from the mismatches', s.repos[SLUG].fields.mergeable, { compared: 6, harmful: 1, lacked: 0, unexplained: 1, untimed: 0, delayed: 0, unjudged: 1 });
  t('DS-1694 AC4 the mirror\'s age on each read with a checks mismatch, once per read', s.checkAges, [10, 40, 90, 30]);
  const out = SH.reportLines(recs, { from: new Date(NOW - 86400000), to: new Date(NOW) });
  const lag = (ls) => ls.filter((l) => l.startsWith('Check-run lag'));
  t('DS-1694 AC4 the report names the check-run lag, median and p90', lag(out), ['Check-run lag: the mirror\'s age on the 4 reads with a checks mismatch, median 35s, p90 75s']);
  t('DS-1694 AC4 with no checks mismatch it says so', lag(SH.reportLines([L(10, [])], { from: new Date(NOW - 86400000), to: new Date(NOW) })), ['Check-run lag: no read with a checks mismatch']);
}

// ---- DS-2111: only a harmful mismatch fails the report, judged for each repo ------------------------------
{
  const field = (records, f = 'checks') => { const { harmful, lacked, unexplained, untimed, delayed } = SH.summarise(records).repos[SLUG].fields[f]; return { harmful, lacked, unexplained, untimed, delayed }; };
  const HARMFUL = { harmful: 1, lacked: 1, unexplained: 0, untimed: 0, delayed: 0 };
  // The mirror's copy holds `tests` as passed; the live read, a minute later, has it otherwise from a run that
  // began 10s ago, so the copy's age explains every one of them.
  const root = mirror('harm', { 1: { node: node(1), fetchedAgo: 60000 }, 2: { node: node(2, { checks: [['tests', 'COMPLETED', 'SKIPPED']] }), fetchedAgo: 60000 },
    3: { node: node(3, { checks: [['a', 'IN_PROGRESS', null], ['b', 'IN_PROGRESS', null]] }), fetchedAgo: 60000 }, 4: { node: node(4, { checks: [['tests', 'COMPLETED', 'SUCCESS'], ['lint', 'COMPLETED', 'FAILURE']] }), fetchedAgo: 60000 } });
  const run = (name, status, conclusion, { id = 9, started = NOW - 10000, done = NOW - 5000 } = {}) => ({ __typename: 'CheckRun', name, status, conclusion, workflowName: 'ci',
    startedAt: started == null ? null : iso(started), completedAt: conclusion ? iso(done) : null, detailsUrl: `https://github.com/acme/widgets/actions/runs/${id}/job/${id}` });
  const live = (n, ...runs) => rec(root, n, { ...gateView(n), statusCheckRollup: runs });
  const old = { started: NOW - 600000, done: NOW - 300000 };
  t('DS-2111 AC1 a pass GitHub has running, queued, failed or missing is harmful, though the copy\'s age explains it',
    [live(1, run('tests', 'IN_PROGRESS', null)), live(1, run('tests', 'QUEUED', null)), live(1, run('tests', 'COMPLETED', 'FAILURE')), live(1)].map((r) => field([r])), [HARMFUL, HARMFUL, HARMFUL, HARMFUL]);
  t('DS-2111 AC1 so is a skipped check, which the gate passes too', field([live(2, run('tests', 'QUEUED', null))]), HARMFUL);
  t('DS-2111 AC1 and one GitHub lists again beside its old pass, queued in a newer run', field([live(1, run('tests', 'COMPLETED', 'SUCCESS', old), run('tests', 'QUEUED', null, { id: 10 }))]), HARMFUL);
  t('DS-2111 AC1 a record from before the lacked passes were recorded is judged by its lines',
    ['tests: in_progress/-', 'tests: queued/-', 'tests: completed/failure', null].map((l) => field([{ at: iso(NOW), repo: SLUG, result: 'compared', age_s: 60, fields: ['checks'],
      mismatches: [{ field: 'checks', live: l ? [l] : [], mirror: ['tests: completed/success'], changed_at: iso(NOW - 10000), explained: true }] }])), [HARMFUL, HARMFUL, HARMFUL, HARMFUL]);

  const done = { started: NOW - 600000, done: NOW - 5000 };
  t('DS-2111 AC2 a check that changed before the fetch is harmful, beside one that changed after it', field([live(3, run('a', 'COMPLETED', 'SUCCESS', done), run('b', 'COMPLETED', 'SUCCESS', old))]),
    { harmful: 1, lacked: 0, unexplained: 1, untimed: 0, delayed: 0 });
  t('DS-2111 AC2 so is one with no change time, and one only the mirror holds',
    [field([live(3, run('a', 'QUEUED', null, { started: null }), run('b', 'IN_PROGRESS', null))]), field([live(3, run('a', 'COMPLETED', 'SUCCESS', done))])],
    [{ harmful: 1, lacked: 0, unexplained: 0, untimed: 1, delayed: 0 }, { harmful: 1, lacked: 0, unexplained: 0, untimed: 1, delayed: 0 }]);
  t('DS-2111 AC2 and a draft that differs, which carries no change time', field([rec(root, 1, gateView(1, { draft: true }))], 'draft'), { harmful: 1, lacked: 0, unexplained: 0, untimed: 1, delayed: 0 });

  const window = { from: new Date(NOW - 86400000), to: new Date(NOW) };
  const verdict = (records) => { const ls = SH.reportLines(records, window); return ls.slice(ls.lastIndexOf('') + 1); };
  const of = (repo, n, mismatches = [], fields = ['checks', 'draft']) => Array.from({ length: n }, () => ({ at: iso(NOW), repo, result: 'compared', age_s: 60, fields, mismatches }));
  const skipped = (repo, n, skip) => Array.from({ length: n }, () => ({ at: iso(NOW), repo, result: 'skipped', skip }));
  const bad = [{ field: 'checks', live: ['tests: queued/-'], mirror: ['tests: completed/success'], explained: true, lacked: ['tests'] }];
  // Every check in the copy still running, each finished since: half of the reads differ, none harmfully.
  const late = live(3, run('a', 'COMPLETED', 'SUCCESS', done), run('b', 'COMPLETED', 'FAILURE', done));
  const PASSES = 'The mirror passes: every field is under 1% harmful in every repo, and at least half of each repo\'s reads were compared';
  // One check's name on two runs: the copy holds the first passed, and the second still running or not yet there.
  const first = run('gate', 'COMPLETED', 'SUCCESS', { ...old, id: 1 });
  const twice = mirror('twice', { 5: { node: node(5, { checks: [['gate', 'COMPLETED', 'SUCCESS'], ['gate', 'IN_PROGRESS', null]] }), fetchedAgo: 60000 },
    6: { node: node(6, { checks: [['gate', 'COMPLETED', 'SUCCESS']] }), fetchedAgo: 60000 } });
  const again = (n, second) => rec(twice, n, { ...gateView(n), statusCheckRollup: [first, second] });
  const DELAYED = { harmful: 0, lacked: 0, unexplained: 0, untimed: 0, delayed: 1 };
  t('DS-2111 AC3 a second run of a check that finished or started after the fetch is judged by its own time, not the first run\'s',
    [field([again(5, run('gate', 'COMPLETED', 'SUCCESS', { ...done, id: 10 }))]), field([again(6, run('gate', 'IN_PROGRESS', null, { id: 10 }))], 'check_workflows')], [DELAYED, DELAYED]);
  t('DS-2111 AC2 a second run that finished before the fetch is still harmful', field([again(5, run('gate', 'COMPLETED', 'SUCCESS', { ...old, id: 10 }))]),
    { harmful: 1, lacked: 0, unexplained: 1, untimed: 0, delayed: 0 });
  t('DS-2111 AC3 checks that started or finished after the fetch are delayed, and do not fail the field',
    [field([late]), field([live(4, run('tests', 'COMPLETED', 'SUCCESS', old), run('lint', 'IN_PROGRESS', null))]), verdict([...of(SLUG, 1), late])],
    [{ harmful: 0, lacked: 0, unexplained: 0, untimed: 0, delayed: 1 }, { harmful: 0, lacked: 0, unexplained: 0, untimed: 0, delayed: 1 }, [PASSES]]);
  t('DS-2111 AC4 under 1% harmful in every field of every repo, and half of each repo\'s reads compared: passes',
    verdict([...of('a__one', 200), ...of('a__one', 1, bad), ...skipped('a__one', 201, 'old'), ...of('a__two', 3)]), [PASSES]);
  t('DS-2111 AC5 1% in one repo fails, naming the repo, the field and the rate, though it is under 1% over them all',
    verdict([...of('a__one', 99), ...of('a__one', 1, bad), ...of('a__two', 1000)]), ['The mirror fails: a__one checks 1.00% harmful (1 of 100 reads), against under 1%']);
  t('DS-2111 AC6 over half of one repo\'s reads skipped: too little to judge, naming the repo and the share by reason',
    verdict([...of('a__one', 4), ...skipped('a__one', 5, 'old'), ...skipped('a__one', 1, 'missing'), ...of('a__two', 1000)]),
    ['Too little to judge: a__one had 60.00% of its 10 reads skipped (50.00% old, 10.00% missing)']);
  t('DS-2111 AC6 a repo with every read skipped too, and a field that fails is still named',
    verdict([...skipped('a__one', 3, 'stale'), ...of('a__two', 1, bad)]), ['The mirror fails: a__two checks 100.00% harmful (1 of 1 read), against under 1%', 'Too little to judge: a__one had 100.00% of its 3 reads skipped (100.00% stale)']);
}

// A running daemon reads as running by its pid and its last cycle, so this mirror is stamped now: it
// holds PR `n` as `value`, fetched 20s ago.
function liveMirror(name, n, value) {
  const root = join(T, name), now = Date.now();
  mkdirSync(join(root, SLUG), { recursive: true });
  S.writeMirror({ pid: process.pid, started_at: iso(now - 3600000), cycle_at: iso(now - 5000), on: true, commit: 'x' }, root);
  S.writeRepo(SLUG, { repo: 'acme/widgets', snapshot_at: iso(now - 10000) }, root);
  S.writePrs(SLUG, { at: iso(now), prs: { [n]: { value, fetched_at: iso(now - 20000), source: 'snapshot', fingerprint: S.fingerprint(value) } } }, root);
  return root;
}
// Every record in a shadow log folder.
const loggedIn = (dir) => readCalls(dir, new Date(Date.now() - 86400000), new Date(Date.now() + 60000));
const stub = join(T, 'stub');

// ---- DS-1391 AC9: the widened fields are compared, a mismatch in each named and counted per field ---------
{
  const review = (id, at, head = 'h1') => ({ id, author: { login: 'rev' }, body: `review ${id}`, state: 'COMMENTED', submittedAt: iso(at), commit: { oid: head } });
  const thread = (opener) => ({ id: 'T1', isResolved: false, path: 'a.js', line: 3, originalLine: 3,
    comments: { nodes: [{ author: { login: 'rev' }, body: 'P1: a finding', pullRequestReview: { id: opener, commit: { oid: 'h1' } } }] },
    latest: { nodes: [{ author: { login: 'rev' }, body: 'P1: a finding', createdAt: iso(NOW - 7200000) }] } });
  const reviews = [review('RA', NOW - 7200000), review('RB', NOW - 7000000)];
  const root = mirror('ac9', { 1: { node: node(1, { workflow: 'nightly', reviews }), fetchedAgo: 30000 }, 2: { node: node(2, { reviews }), fetchedAgo: 30000 } });
  const fieldsOf = (r) => pick(r).mismatches.map(([f]) => f);
  const wf = rec(root, 1, gateView(1));
  t('DS-1391 AC9 a check\'s workflow name: named, with the line each side holds', pick(wf).mismatches, [['check_workflows', ['tests <- ci'], ['tests <- nightly'], false]]);
  const base = rec(root, 2, { ...passView(2, { reviews }), baseRefOid: 'b2', mergeCommit: { oid: 'm2' } }, 'pass');
  t('DS-1391 AC9 the base commit and the merge commit: each named', [fieldsOf(base), base.fields.includes('base_sha'), base.fields.includes('merge_commit')], [['base_sha', 'merge_commit'], true, true]);
  t('DS-1391 AC9 the head commit\'s time: named', fieldsOf(rec(root, 2, passView(2, { reviews, headAt: NOW - 60000 }), 'pass')), ['head_at']);
  const newer = rec(root, 2, passView(2, { reviews: [...reviews, review('RC', NOW - 5000)] }), 'pass');
  t('DS-1391 AC9 a review the mirror lacks: named, only that review\'s line, explained by its time',
    pick(newer).mismatches.map(([f, l, m, e]) => [f, l.length, l[0].startsWith('RC rev COMMENTED'), m, e]), [['reviews', 1, true, [], true]]);
  t('DS-1391 AC9 the gate\'s latestReviews are not every review, so they are not compared', rec(root, 2, { ...gateView(2), latestReviews: [review('RB', NOW - 7000000)] }).fields.includes('reviews'), false);

  // The threads read: review-threads.mjs readThreads, given the PR, compares its live payload (reader threads).
  const { readThreads } = await import('../desk/bin/review-threads.mjs');
  const live = liveMirror('ac9-threads', 3, prOf(node(3, { reviews, threads: [thread('RA')] })));
  const dir = join(T, 'log-ac9');
  const env = { DESK_MIRROR_DIR: process.env.DESK_MIRROR_DIR, DESK_MIRROR_SHADOW_DIR: process.env.DESK_MIRROR_SHADOW_DIR };
  Object.assign(process.env, { DESK_MIRROR_DIR: live, DESK_MIRROR_SHADOW_DIR: dir });
  const payload = (opener) => ({ data: { repository: { pullRequest: { headRefOid: 'h1', reviewDecision: null, reviews: { nodes: reviews }, reviewThreads: { nodes: [thread(opener)] } } } } });
  const read = readThreads(payload('RB'), { handle: 'me', clean: '', shadow: { repo: 'acme/widgets', n: 3 } });
  readThreads(payload('RA'), { handle: 'me', clean: '', shadow: { repo: 'acme/widgets', n: 3 } });
  readThreads(payload('RB'), { handle: 'me', clean: '' });
  for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  const logged = loggedIn(dir);
  t('DS-1391 AC9 the threads read is still decided on the live payload', read.left.map((x) => x.id), ['T1']);
  t('DS-1391 AC9 each threads read given its PR is logged once, as reader threads, comparing its head, reviews and threads',
    logged.map((r) => [r.reader, r.pr, r.fields]), [['threads', 3, ['head_sha', 'review_decision', 'reviews', 'threads']], ['threads', 3, ['head_sha', 'review_decision', 'reviews', 'threads']]]);
  const opener = logged[0].mismatches;
  t('DS-1391 AC9 a thread opened by another review: named as a threads mismatch, each side\'s line',
    opener.map((m) => [m.field, m.live.length, /review RB on h1/.test(m.live[0]), /review RA on h1/.test(m.mirror[0]), m.explained]), [['threads', 1, true, true, false]]);
  t('DS-1391 AC9 the same thread on both sides: no mismatch', logged[1].mismatches, []);
  const s = SH.summarise([wf, base, newer, ...logged]);
  t('DS-1391 AC9 the report counts each new field\'s mismatches apart',
    ['check_workflows', 'base_sha', 'merge_commit', 'reviews', 'threads'].map((f) => [f, Object.values(s.repos).reduce((a, r) => a + (r.fields[f]?.harmful ?? 0) + (r.fields[f]?.delayed ?? 0), 0)]),
    [['check_workflows', 1], ['base_sha', 1], ['merge_commit', 1], ['reviews', 1], ['threads', 1]]);
}

// ---- the real gate.mjs pr, against a fake gh: the same verdict and gh calls with or without the mirror ----
{
  mkdirSync(stub, { recursive: true });
  // The live head was committed 5s ago, after the mirror fetched its copy of the old head.
  const nowMs = Date.now();
  writeFileSync(join(T, 'view.json'), JSON.stringify({ ...gateView(1), commits: [{ oid: 'h1', committedDate: iso(nowMs - 5000) }], latestReviews: [] }));
  // Answers a PR view with the fields it asks for, as gh does.
  writeFileSync(join(stub, 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, a.join(' ') + '\\n');
if (a[0] === 'pr' && a[1] === 'view') {
  const v = JSON.parse(fs.readFileSync(process.env.GH_VIEW || ${JSON.stringify(join(T, 'view.json'))}, 'utf8'));
  const want = a[a.indexOf('--json') + 1].split(',');
  console.log(JSON.stringify(Object.fromEntries(want.filter((k) => k in v).map((k) => [k, v[k]]))));
} else console.log('[]');
`, { mode: 0o755 });
  const config = join(T, 'config.md');
  writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 4. Tracker, tools and team', '| Field | Value |', '|---|---|', '| Tracker | `none` |', '| Required checks | `tests` |', '| Merge holds | `none` |', ''].join('\n'));
  const gate = (root, log, dir, cmd = 'pr') => spawnSync(process.execPath, [join(BIN, 'gate.mjs'), cmd, '1', '--repo', 'acme/widgets'], { encoding: 'utf8',
    env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_MIRROR_DIR: root, DESK_MIRROR_SHADOW_DIR: dir, GH_LOG: log } });
  const live = liveMirror('gate-live', 1, prOf(node(1, { draft: true, head: 'h0' })));
  const off = gate(join(T, 'gate-none'), join(T, 'gh-off.log'), join(T, 'gate-log-off'));
  const on = gate(live, join(T, 'gh-on.log'), join(T, 'gate-log-on'));
  t('the gate reads a verdict with the mirror off', [off.status, JSON.parse(off.stdout || '{}').gate?.state, off.stderr.trim()], [0, 'pass', '']);
  t('AC4 the gate\'s verdict is the same whether the mirror runs or not', on.stdout, off.stdout);
  const offCalls = readFileSync(join(T, 'gh-off.log'), 'utf8');
  t('AC4 with the mirror off its PR read asks for today\'s fields',
    offCalls.split('\n')[0], 'pr view 1 --repo acme/widgets --json number,title,headRefOid,headRefName,baseRefName,isDraft,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup');
  t('with it running, the read also asks for the commits and reviews, and its other gh calls are the same',
    readFileSync(join(T, 'gh-on.log'), 'utf8').replace(',commits,latestReviews', ''), offCalls);
  t('AC4 with the mirror off the gate logs nothing', existsSync(join(T, 'gate-log-off')), false);
  t('AC1 the gate logs the head and draft its live read and the mirror disagree on, the head explained by its commit time',
    loggedIn(join(T, 'gate-log-on')).map((r) => [r.reader, r.pr, r.mismatches.map((m) => [m.field, m.live, m.mirror, m.explained])]),
    [['gate', 1, [['head_sha', 'h1', 'h0', true], ['draft', false, true, null], ['head_at', iso(nowMs - 5000), iso(NOW - 3600000), true]]]]);
  // gate.mjs held reads the head and base live too, with no commit time to judge the head by.
  const held = gate(live, join(T, 'gh-held.log'), join(T, 'gate-log-held'), 'held');
  t('AC1 gate.mjs held logs its head and base read', [held.status, loggedIn(join(T, 'gate-log-held')).map((r) => [r.reader, r.fields, r.mismatches.map((m) => [m.field, m.explained])])],
    [0, [['gate', ['head_sha', 'base_ref'], [['head_sha', null]]]]]);
}

// ---- the real pass.mjs, its done ticket's PR read against a fake gh, with the mirror running or not --------
{
  const W = join(T, 'pass');
  const bin = join(process.env.DESK_HOME, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) { try { symlinkSync(join(BIN, f), join(bin, f)); } catch { /* there already */ } }
  const repo = join(W, 'repo');
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(T, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
  spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
  spawnSync('git', ['-C', repo, 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
  const config = join(W, 'config.md');
  writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${repo}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, ''].join('\n'));
  const headAt = Date.now() - 3600000;
  writeFileSync(join(W, 'view.json'), JSON.stringify({ ...passView(7, { headAt }), url: 'https://github.com/acme/widgets/pull/7', mergedAt: null,
    baseRefOid: 'b1', author: { login: 'me' }, mergeCommit: null }));
  // No real claude for the pass to ask about sessions or usage.
  writeFileSync(join(stub, 'claude'), "#!/bin/sh\necho '[]'\n", { mode: 0o755 });
  let floor = 47900;
  const pass = (name, root) => {
    const state = join(W, name);
    mkdirSync(join(state, 'logs'), { recursive: true });
    // Its own lock dir, so the pass neither waits on nor leaves a lock in the machine's /tmp, where
    // other suites and passes running at once take theirs.
    mkdirSync(join(state, 'locks'), { recursive: true });
    const q = join(state, 'queue.json');
    writeFileSync(q, JSON.stringify({ version: 1, batch: name, tickets: { 'D-1': { key: 'D-1', state: 'done', branch: 'b7', result: { pr: 7 } } } }));
    const r = spawnSync(process.execPath, [join(BIN, 'pass.mjs')], { encoding: 'utf8', cwd: repo, timeout: 120000,
      env: { ...gitEnv, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: q, DESK_AUTOPILOT_STATE: state, DESK_MACHINE: join(W, 'no-machine.md'),
        DESK_LOCK_DIR: join(state, 'locks'), WT_DIR: join(W, 'wt'), AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_MIN_AVAIL_GB: '0',
        AUTOPILOT_PORT_FLOOR: String(floor += 100),
        DESK_MIRROR_DIR: root, DESK_MIRROR_SHADOW_DIR: join(state, 'shadow'), GH_LOG: join(state, 'gh.log'), GH_VIEW: join(W, 'view.json') } });
    // A pass that read no PR says why, rather than the suite dying on the missing log.
    if (!existsSync(join(state, 'gh.log'))) console.log(`pass ${name} made no gh call: status ${r.status} signal ${r.signal} error ${r.error?.code ?? '-'}\n${String(r.stderr ?? '').split('\n').slice(-15).join('\n')}`);
    const calls = existsSync(join(state, 'gh.log')) ? readFileSync(join(state, 'gh.log'), 'utf8') : '';
    return { calls: calls.split('\n').filter((l) => l.startsWith('pr view 7 ')), logged: loggedIn(join(state, 'shadow')) };
  };
  const off = pass('pass-off', join(T, 'pass-none'));
  const on = pass('pass-on', liveMirror('pass-live', 7, prOf(node(7, { draft: true, headAt }))));
  t('the pass reads its done ticket\'s PR', off.calls.some((l) => l.includes('--json state,url,')), true);
  t('AC1 the pass logs the draft its live read and the mirror disagree on, once for its one live read',
    on.logged.map((r) => [r.reader, r.pr, r.mismatches.map((m) => [m.field, m.live, m.mirror])]), [['pass', 7, [['draft', false, true]]]]);
  t('AC4 with the mirror off the pass logs nothing, and its PR reads are the same', [off.logged, off.calls], [[], on.calls]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
