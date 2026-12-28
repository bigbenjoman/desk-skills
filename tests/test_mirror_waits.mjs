// suite: mirror-waits (pr-watch waiting on the GitHub mirror, needs-you and clearance reading it)
// layer: L2
// covers: desk/bin/pr-watch.mjs desk/bin/needs-you-mirror.mjs desk/bin/pass/pr-read.mjs desk/bin/clears-when.mjs
// A stub mirror store (a daemon record naming this process, so it reads as running, or one whose
// heartbeat is 11 minutes old) and a counting fake gh on PATH that logs each call with the
// DESK_GH_MIRROR it ran under. pr-watch runs as a child; the store is rewritten under it, as the daemon
// would, its sequence number bumped. Scratch directory only: nothing touches GitHub or your real mirror.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('mirror-waits-');
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(SRC, 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const MACHINE_ON = join(T, 'machine-on.md'), MACHINE_OFF = join(T, 'machine-off.md');
writeFileSync(MACHINE_ON, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `github-mirror-reads` | `on` | test |\n');
writeFileSync(MACHINE_OFF, '');
process.env.DESK_MACHINE = MACHINE_ON;

// The counting fake gh: each call one line `<DESK_GH_MIRROR or -> <args>` in gh.log; `pr view <n>`
// answers from pr-<n>.json, `run list` and `run view` from runs.json and run.json, `pr list` from list.json.
mkdirSync(join(T, 'bin'), { recursive: true });
writeFileSync(join(T, 'bin', 'gh'), `#!/usr/bin/env bash
echo "\${DESK_GH_MIRROR:--} $*" >> "${T}/gh.log"
case "$1 $2" in
  "run list") cat "${T}/runs.json" 2>/dev/null || echo '[]' ;;
  "run view") cat "${T}/run.json" ;;
  "pr list") cat "${T}/list.json" ;;
  "pr view") cat "${T}/pr-$3.json" 2>/dev/null || { echo "GraphQL: Could not resolve to a PullRequest with the number of $3." >&2; exit 1; } ;;
  *) echo "fake gh: unexpected $*" >&2; exit 2 ;;
esac
`);
chmodSync(join(T, 'bin', 'gh'), 0o755);
process.env.PATH = `${join(T, 'bin')}:${process.env.PATH}`;
const GH_LOG = join(T, 'gh.log');
const ghCalls = () => (existsSync(GH_LOG) ? readFileSync(GH_LOG, 'utf8').split('\n').filter(Boolean) : []);
const resetGh = () => writeFileSync(GH_LOG, '');

const S = await import('../desk/bin/mirror/store.mjs');
const E = await import('../desk/bin/desk-env.mjs');
const NM = await import('../desk/bin/needs-you-mirror.mjs');
const { checksView } = await import('../desk/bin/pass/pr-read.mjs');
const { checkCond } = await import('../desk/bin/clears-when.mjs');
const { mirrorChecksDone, mirrorStep, main: watchMain } = await import('../desk/bin/pr-watch.mjs');

const REPO = 'acme/widgets', SLUG = 'acme__widgets';
const iso = (ms) => new Date(ms).toISOString();
const SHA = '1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', SHA2 = '2222222bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
// A check context as the store keeps it.
const cx = (name, status, conclusion = null, run = 9) => ({ kind: 'check', name, status, conclusion, workflow: 'ci', url: `https://github.com/acme/widgets/actions/runs/${run}/job/1`, started_at: iso(Date.now() - 600000), completed_at: conclusion ? iso(Date.now() - 1000) : null });
// A stored PR (mirror.mjs prOf's shape).
const prValue = (n, { state = 'OPEN', head = SHA, contexts = [], rollup = 'SUCCESS', merged = null, branch = `b${n}`, base = 'main' } = {}) => ({
  number: n, title: `PR ${n}`, url: `https://github.com/${REPO}/pull/${n}`, body: '', state, draft: false, author: 'octo', head_ref: branch, head_sha: head, base_ref: base,
  merged_at: merged, merge_state: 'CLEAN', mergeable: 'MERGEABLE', review_decision: null, created_at: iso(Date.now() - 86400000),
  checks: { state: rollup, complete: true, contexts }, reviews: [], threads: { total: 0, unresolved: 0, complete: true, list: [] },
});
// A mirror root: a daemon record naming this process, its heartbeat `beat` ms old, the repo reconciled.
function mirror(name, { beat = 5000, synced = 20000 } = {}) {
  const root = join(T, name);
  mkdirSync(join(root, SLUG), { recursive: true });
  S.writeMirror({ pid: process.pid, started_at: iso(Date.now() - 3600000), cycle_at: iso(Date.now() - beat), on: true, commit: 'x' }, root);
  S.writeRepo(SLUG, { repo: REPO, snapshot_at: iso(Date.now() - synced), synced_at: iso(Date.now() - synced) }, root);
  S.writePrs(SLUG, { at: iso(Date.now()), prs: {} }, root);
  return root;
}
// Stores PR values in the open set, fetched `ago` ms ago (or at `at`, exactly), and bumps the sequence
// number, as the daemon does.
function store(root, values, { ago = 1000, at = Date.now() - ago } = {}) {
  const prs = S.readPrs(SLUG, root)?.prs ?? {};
  for (const v of values) prs[v.number] = { value: v, fetched_at: iso(at), source: 'snapshot', fingerprint: S.fingerprint(v) };
  S.writePrs(SLUG, { at: iso(Date.now()), prs }, root);
  S.bumpSeq(SLUG, root);
}

// pr-watch as a child: resolves { code, out, err, ms } once it exits (or is killed after `maxMs`).
function watch(args, { root, machine = MACHINE_ON, maxMs = 15000, interval = '0.2' } = {}) {
  const env = { ...process.env, DESK_MIRROR_DIR: root, DESK_MACHINE: machine };
  const p = spawn(process.execPath, [join(BIN, 'pr-watch.mjs'), ...args, '--repo', REPO, '--interval', interval], { env });
  let out = '', err = '';
  p.stdout.on('data', (d) => { out += d; });
  p.stderr.on('data', (d) => { err += d; });
  const kill = setTimeout(() => p.kill(), maxMs);
  const done = new Promise((res) => p.on('exit', (code) => { clearTimeout(kill); res({ code, out: out.trim(), err: err.trim(), at: Date.now() }); }));
  return { p, done, running: () => p.exitCode === null && !p.killed, out: () => out.trim(), err: () => err.trim() };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits until `ok()` holds, polling every 50 ms, for at most `ms`: a slow child start is waited out, never
// read as a failure. -> whether it held.
async function until(ok, ms = 10000) {
  for (const end = Date.now() + ms; !ok(); await sleep(50)) if (Date.now() > end) return false;
  return true;
}
const degradedLines = (w) => w.err().split('\n').filter((l) => l.includes('mirror-degraded')).length;

// ---- pr-watch on the mirror ------------------------------------------------------------------------
{
  const root = mirror('watch-checks');
  store(root, [prValue(12, { contexts: [cx('lint', 'COMPLETED', 'SUCCESS'), cx('test', 'IN_PROGRESS')], rollup: 'PENDING' })]);
  resetGh();
  const w = watch(['checks', '12'], { root });
  await sleep(1500);
  t('AC1 checks still running: the watch waits on the mirror, prints nothing, and sends no GitHub call', [w.running(), w.out(), ghCalls().length], [true, '', 0]);
  const at = Date.now();
  store(root, [prValue(12, { contexts: [cx('lint', 'COMPLETED', 'SUCCESS'), cx('test', 'COMPLETED', 'FAILURE')], rollup: 'FAILURE' })]);
  const r = await w.done;
  t('AC2 the mirror records the checks finished: one line within 5 seconds', [r.code, r.out, r.at - at < 5000], [0, 'PR #12 checks done on 1111111: 1 of 2 failed: test (failure)', true]);
  t('AC1 the whole watch sent no GitHub call', ghCalls().length, 0);
}
{
  // The daemon's own order: the sequence number moves, then the PRs are written a little later.
  // In process: main reads the sequence number before its first await, so the bump below always comes
  // after the watch's first read, however slowly a child would have started.
  const root = mirror('watch-daemon-order');
  store(root, [prValue(13, { contexts: [cx('test', 'IN_PROGRESS')], rollup: 'PENDING' })]);
  const printed = [], print = console.log;
  console.log = (l) => printed.push(l);
  const running = watchMain(['checks', '13', '--repo', REPO, '--interval', '0.2'], { root, log: () => {} });
  const at = Date.now();
  S.bumpSeq(SLUG, root);
  await sleep(300);
  const prs = S.readPrs(SLUG, root).prs;
  const v = prValue(13, { contexts: [cx('test', 'COMPLETED', 'SUCCESS')] });
  prs[13] = { value: v, fetched_at: iso(Date.now()), source: 'snapshot', fingerprint: S.fingerprint(v) };
  S.writePrs(SLUG, { at: iso(Date.now()), prs }, root);
  const code = await Promise.race([running, sleep(15000).then(() => 'timed out')]);
  console.log = print;
  t('AC2 woken before the copy is written: still reports within 5 seconds', [code, printed, Date.now() - at < 5000], [0, ['PR #13 checks done on 1111111: none failed (1 checks)'], true]);
}
{
  // A repo the mirror does not keep: no copy can come, so the watch polls, marked degraded, and never spins.
  const root = join(T, 'watch-unkept');
  mkdirSync(root, { recursive: true });
  S.writeMirror({ pid: process.pid, started_at: iso(Date.now() - 3600000), cycle_at: iso(Date.now() - 5000), on: true, commit: 'x' }, root);
  writeFileSync(join(T, 'pr-52.json'), JSON.stringify({ number: 52, state: 'OPEN', headRefOid: SHA, mergedAt: null, statusCheckRollup: [] }));
  resetGh();
  const w = watch(['merged', '52'], { root });
  const polled = await until(() => ghCalls().length >= 1 && degradedLines(w) >= 1);
  await sleep(600);
  const polls = ghCalls();
  t('a repo the mirror does not keep: polls GitHub marked degraded, a few reads, not a spin', [polled, w.running(), polls.length <= 8, polls.every((l) => l.startsWith('degraded pr view 52'))], [true, true, true, true]);
  t('and says why once', [degradedLines(w), /does not keep acme__widgets/.test(w.err())], [1, true]);
  writeFileSync(join(T, 'pr-52.json'), JSON.stringify({ number: 52, state: 'MERGED', headRefOid: SHA, mergedAt: '2026-12-01T11:00:00Z', statusCheckRollup: [] }));
  const r = await w.done;
  t('the polled PR merging ends it', [r.code, r.out], [0, 'PR #52 merged at 2026-12-01T11:00:00Z']);
}
{
  // A refresh whose request cannot be written (the requests folder is a file): polls, marked degraded, never exits on it.
  const root = mirror('watch-unwritable');
  store(root, [prValue(53)], { ago: 5 * 60000 });
  writeFileSync(join(root, 'requests'), '');
  writeFileSync(join(T, 'pr-53.json'), JSON.stringify({ number: 53, state: 'OPEN', headRefOid: SHA, mergedAt: null, statusCheckRollup: [] }));
  resetGh();
  const w = watch(['merged', '53'], { root });
  const polled = await until(() => ghCalls().length >= 1 && degradedLines(w) >= 1);
  const polls = ghCalls();
  t('a mirror request that cannot be written: polls GitHub marked degraded, still running', [polled, w.running(), polls.every((l) => l.startsWith('degraded pr view 53')), degradedLines(w)], [true, true, true, 1]);
  writeFileSync(join(T, 'pr-53.json'), JSON.stringify({ number: 53, state: 'MERGED', headRefOid: SHA, mergedAt: '2026-12-01T12:00:00Z', statusCheckRollup: [] }));
  const r = await w.done;
  t('and the polled PR merging ends it', [r.code, r.out], [0, 'PR #53 merged at 2026-12-01T12:00:00Z']);
}
{
  // Every check reported done while the head's rollup is still pending: a workflow run with a job yet to
  // report, as `gh run list` shows in flight on a live read.
  const root = mirror('watch-inflight');
  store(root, [prValue(16, { contexts: [cx('tests (ubuntu)', 'COMPLETED', 'SUCCESS')], rollup: 'PENDING' })]);
  resetGh();
  const w = watch(['checks', '16'], { root });
  await sleep(1200);
  t('AC1 a rollup still pending with every reported check done: keeps waiting', [w.running(), w.out()], [true, '']);
  store(root, [prValue(16, { contexts: [cx('tests (ubuntu)', 'COMPLETED', 'SUCCESS'), cx('tests', 'COMPLETED', 'SUCCESS')], rollup: 'SUCCESS' })]);
  const r = await w.done;
  t('AC1 the rollup settled: none failed, and no GitHub call', [r.code, r.out, ghCalls().length], [0, 'PR #16 checks done on 1111111: none failed (2 checks)', 0]);
}
{
  const root = mirror('watch-head');
  store(root, [prValue(20)]);
  resetGh();
  const w = watch(['head', '20', SHA], { root });
  await sleep(800);
  store(root, [prValue(20, { head: SHA2 })]);
  const r = await w.done;
  t('head on the mirror: the head moving prints the new sha, no GitHub call', [r.code, r.out, ghCalls().length], [0, `PR #20 head moved: 1111111 -> ${SHA2}`, 0]);
  store(root, [prValue(30)]);
  const m = watch(['merged', '30'], { root });
  await sleep(800);
  store(root, [prValue(30, { state: 'MERGED', merged: '2026-12-01T09:00:00Z' })]);
  const mr = await m.done;
  t('merged on the mirror: one line, no GitHub call', [mr.code, mr.out, ghCalls().length], [0, 'PR #30 merged at 2026-12-01T09:00:00Z', 0]);
}
{
  // A copy too old to decide on asks the mirror for a fresh one; nothing is read from GitHub.
  const root = mirror('watch-old');
  store(root, [prValue(40, { contexts: [cx('test', 'IN_PROGRESS')], rollup: 'PENDING' })], { ago: 5 * 60000 });
  resetGh();
  const w = watch(['checks', '40'], { root });
  // readRequests reads the request file alone: its `.lock` directory, there while pr-watch writes it, is not a second request.
  const asked = () => S.readRequests(root).filter((q) => q.slug === SLUG && q.number === 40);
  await until(() => asked().length >= 1);
  t('an old copy: a fresh one is asked of the mirror, no GitHub call', [w.running(), asked().length, ghCalls().length], [true, 1, 0]);
  await sleep(500);
  t('and the watch asking again leaves the request one the mirror may hold for its budget', asked()[0]?.aged, true);
  // The read asks, then the watch asks again: each ask newer than the copy is answered, as the daemon would.
  await until(() => {
    if (S.asksPast(asked()[0], S.storedPr(SLUG, 40, root).p)) store(root, [prValue(40, { contexts: [cx('test', 'COMPLETED', 'SUCCESS')] })], { ago: 0 });
    return !w.running();
  });
  const r = await w.done;
  t('the fresh copy decides it', [r.code, r.out], [0, 'PR #40 checks done on 1111111: none failed (1 checks)']);
}
{
  const root = mirror('watch-gone');
  S.writeClosed(SLUG, { prs: { 999: { value: null, fetched_at: iso(Date.now() - 1000), source: 'request', fingerprint: null } } }, root);
  resetGh();
  const r = await watch(['merged', '999'], { root }).done;
  t('a PR GitHub has no copy of, in the mirror: the error once, exit 1, no GitHub call', [r.code, r.out.startsWith('pr-watch: PR #999 in acme/widgets: GitHub has no PR 999'), ghCalls().length], [1, true, 0]);
}
{
  // AC7: the mirror's heartbeat 11 minutes old: polls GitHub as today, under DESK_GH_MIRROR=degraded.
  const root = mirror('watch-degraded', { beat: 11 * 60000 });
  writeFileSync(join(T, 'pr-50.json'), JSON.stringify({ number: 50, state: 'OPEN', headRefOid: SHA, mergedAt: null, statusCheckRollup: [] }));
  resetGh();
  const w = watch(['merged', '50'], { root });
  const polled = await until(() => ghCalls().length >= 2 && degradedLines(w) >= 1);
  const polls = ghCalls();
  t('AC7 a heartbeat 11 minutes old: polls GitHub, each read marked degraded', [polled, w.running(), polls.every((l) => l.startsWith('degraded pr view 50'))], [true, true, true]);
  t('AC7 logs mirror-degraded once', [degradedLines(w), /heartbeat/.test(w.err())], [1, true]);
  writeFileSync(join(T, 'pr-50.json'), JSON.stringify({ number: 50, state: 'MERGED', headRefOid: SHA, mergedAt: '2026-12-01T10:00:00Z', statusCheckRollup: [] }));
  const r = await w.done;
  t('AC7 the polled PR merging ends it as today', [r.code, r.out], [0, 'PR #50 merged at 2026-12-01T10:00:00Z']);
}
{
  // AC8: the row off: reads as today, live and unmarked, with no word of the mirror.
  const root = mirror('watch-off');
  store(root, [prValue(51)]);
  writeFileSync(join(T, 'pr-51.json'), JSON.stringify({ number: 51, state: 'OPEN', headRefOid: SHA, mergedAt: null, statusCheckRollup: [] }));
  resetGh();
  const w = watch(['merged', '51'], { root, machine: MACHINE_OFF });
  await until(() => ghCalls().length >= 2);
  writeFileSync(join(T, 'pr-51.json'), JSON.stringify({ number: 51, state: 'CLOSED', headRefOid: SHA, mergedAt: null, statusCheckRollup: [] }));
  const r = await w.done;
  t('AC8 mirror reads off: polls GitHub unmarked, as today', [r.code, r.out, ghCalls().length >= 2, ghCalls().every((l) => l.startsWith('- pr view 51')), r.err], [0, 'PR #51 closed without merging', true, true, '']);
}
{
  // pr-watch's decision on one read of the mirror, on a fake clock.
  const root = mirror('watch-clock');
  store(root, [prValue(90, { contexts: [cx('test', 'COMPLETED', 'SUCCESS')] })]);
  const step = (ms) => mirrorStep(REPO, '90', 'checks', () => null, { root, now: Date.now() + ms });
  t('fake clock: a fresh copy decides the watch', step(0), { line: 'PR #90 checks done on 1111111: none failed (1 checks)' });
  t('fake clock: 3 minutes on, the same copy is too old and a fresh one is asked', step(3 * 60000), { wait: 'refresh' });
  t('fake clock: 11 minutes on, the heartbeat is old and the watch polls (AC7)', step(11 * 60000).live, 'degraded');
}
t('a conflicting PR in the mirror ends the checks watch on the conflict',
  mirrorChecksDone({ number: 7, state: 'OPEN', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', baseRefName: 'main', headRefOid: SHA, statusCheckRollup: [] }, prValue(7)),
  'PR #7 conflicts with main at 1111111: no checks run until the branch is updated');

// ---- needs-you -------------------------------------------------------------------------------------
{
  const root = mirror('needs-you');
  process.env.DESK_MIRROR_DIR = root;
  E.forgetMachineProfile();
  const fetched = Date.now() - 4000;
  store(root, [prValue(60, { contexts: [cx('evidence', 'COMPLETED', 'SUCCESS', 777), cx('lint', 'COMPLETED', 'FAILURE', 778)] }), prValue(61, { branch: 'feat/DS-9-x', base: 'main' })], { at: fetched });
  resetGh();
  NM.forgetFacts();
  const v = NM.prView(REPO, 60, 'state,mergedAt,isDraft,headRefOid,reviews', { root });
  t('AC3 a PR from the mirror, as gh gives the fields asked', v, { v: { state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: SHA, reviews: [] }, err: '' });
  t('AC3 its fact is as of the copy\'s fetch', NM.facts(), [{ fact: 'acme/widgets#60', source: 'mirror', as_of: iso(fetched) }]);
  NM.prView('acme/gadgets', 60, 'state', { root, spawn: () => ({ value: prValue(60), fetched_at: iso(fetched - 60000) }) });
  t('the same PR number in another repo is a fact of its own', NM.facts().map((f) => f.fact), ['acme/widgets#60', 'acme/gadgets#60']);
  const runLive = () => { throw new Error('read live'); };
  t('AC3 a run\'s status from its checks on the PR\'s copy', [NM.runView(REPO, 60, 777, runLive, { root }), NM.runView(REPO, 60, 778, runLive, { root })],
    [{ status: 'completed', conclusion: 'success' }, { status: 'completed', conclusion: 'failure' }]);
  const open = NM.openPrs(REPO, 'number,isDraft,mergeStateStatus', () => { throw new Error('read live'); }, { head: 'feat/DS-9-x', base: 'main', root });
  t('AC3 the open promotion PR from the mirror\'s open set', open, [{ number: 61, isDraft: false, mergeStateStatus: 'CLEAN' }]);
  t('AC3 the open set\'s fact is as of when the mirror last confirmed it', NM.facts().find((f) => f.fact.startsWith('open PRs'))?.as_of, S.readRepo(SLUG, root).synced_at);
  t('AC3 no GitHub call for any of them', ghCalls().length, 0);
  // A set the mirror last confirmed 5 minutes ago: listed as of then, but not acted on (promote reads live).
  const oldSet = mirror('needs-you-old-set', { synced: 5 * 60000 });
  store(oldSet, [prValue(61, { branch: 'feat/DS-9-x', base: 'main' })]);
  const liveSet = () => [{ number: 62, isDraft: false, mergeStateStatus: 'CLEAN' }];
  t('an old open set: listed from the mirror, read live by a caller about to act on it',
    [NM.openPrs(REPO, 'number', liveSet, { head: 'feat/DS-9-x', root: oldSet }), NM.openPrs(REPO, 'number,isDraft,mergeStateStatus', liveSet, { head: 'feat/DS-9-x', root: oldSet, fresh: true })],
    [[{ number: 61 }], [{ number: 62, isDraft: false, mergeStateStatus: 'CLEAN' }]]);
  t('AC3 the fresh set is acted on from the mirror', NM.openPrs(REPO, 'number', liveSet, { head: 'feat/DS-9-x', root, fresh: true }), [{ number: 61 }]);
  t('AC3 the facts line names each with its time', /^GitHub facts from the GitHub mirror: acme\/widgets#60 as of \d{4}-\d\d-\d\d \d\d:\d\d UTC, acme\/gadgets#60 as of .+, run 777 as of .+, open PRs in acme\/widgets from feat\/DS-9-x as of .+ UTC\.$/.test(NM.factsLine()), true);
  t('a run no check on the copy names is read live', NM.runView(REPO, 60, 123, () => ({ status: 'queued', conclusion: '' }), { root }), { status: 'queued', conclusion: '' });

  // AC5: a PR missing from the open set is fetched by the mirror on demand; one it cannot get is unread.
  const asked = [];
  const demand = (value) => (repo, n) => { asked.push(n); return value ? { value, fetched_at: iso(Date.now()), why: null } : { value: null, why: 'the mirror did not fetch it within 30s' }; };
  const got = NM.prView(REPO, 70, 'state,mergedAt,isDraft,headRefOid', { root, spawn: demand(prValue(70, { state: 'MERGED', merged: '2026-12-02T08:00:00Z' })) });
  t('AC5 a PR outside the open set is fetched by the mirror on demand', [asked, got.v?.state, got.v?.mergedAt], [[70], 'MERGED', '2026-12-02T08:00:00Z']);
  const miss = NM.prView(REPO, 71, 'state,mergedAt,isDraft,headRefOid', { root, spawn: demand(null) });
  t('AC5 one the mirror could not get is a failed read, never closed', [miss.v, miss.err], [null, 'the mirror did not fetch it within 30s']);
  t('AC5 and no GitHub call', ghCalls().length, 0);

  // A field the mirror's copy does not hold is read live.
  writeFileSync(join(T, 'pr-60.json'), JSON.stringify({ state: 'OPEN', mergedAt: null, isDraft: false, headRefOid: SHA, files: [{ path: 'a' }] }));
  t('a field the mirror does not hold (files) is read live', [NM.prView(REPO, 60, 'state,mergedAt,isDraft,headRefOid,files', { root }).v?.files, ghCalls().length], [[{ path: 'a' }], 1]);

  // A caller about to act on a PR (a record) takes the mirror's copy only while it is fresh or merged.
  store(root, [prValue(63), prValue(64, { state: 'MERGED', merged: '2026-12-02T09:00:00Z' })], { ago: 5 * 60000 });
  writeFileSync(join(T, 'pr-63.json'), JSON.stringify({ state: 'CLOSED', mergedAt: null, isDraft: false, headRefOid: SHA }));
  resetGh();
  NM.forgetFacts();
  const act = (n) => NM.prView(REPO, n, 'state', { root, fresh: true }).v?.state;
  t('a record on a fresh copy reads the mirror', [act(60), ghCalls().length], ['OPEN', 0]);
  t('a record on a copy 5 minutes old reads GitHub, where a listing shows the copy', [NM.prView(REPO, 63, 'state', { root }).v?.state, act(63), ghCalls(), NM.facts().find((f) => f.fact === 'acme/widgets#63')?.source], ['OPEN', 'CLOSED', ['- pr view 63 --repo acme/widgets --json state'], 'live']);
  t('a record on an old merged copy reads the mirror', [act(64), ghCalls().length], ['MERGED', 1]);

  // A request the mirror holds for its budget, made because the copy grew old: a listing takes the copy at
  // once and leaves the request as it is; one made after a write is waited for.
  const held = mirror('needs-you-held');
  store(held, [prValue(65)], { ago: 5 * 60000 });
  S.writeRequest(SLUG, 65, { at: iso(Date.now()), why: 'old', aged: true }, held);
  const waits = [], wait = (repo, n) => { waits.push(n); return { value: null, why: 'waited' }; };
  const usual = NM.prView(REPO, 65, 'state', { root: held, spawn: wait });
  NM.setMirror(true);
  const shown = NM.prView(REPO, 65, 'state', { root: held });
  NM.setMirror(false);
  t('a held request for an old copy: the copy is listed with no wait, and the request is left held', [usual.v?.state, shown.v?.state, waits, S.readRequest(SLUG, 65, held).aged], ['OPEN', 'OPEN', [], true]);
  S.writeRequest(SLUG, 65, { at: iso(Date.now()), why: 'a write' }, held);
  t('a request made after a write is still waited for', [NM.prView(REPO, 65, 'state', { root: held, spawn: wait }).err, waits], ['waited', [65]]);

  // AC4: --live reads through the gh wrapper.
  resetGh();
  NM.setLive(true);
  NM.forgetFacts();
  const lv = NM.prView(REPO, 60, 'state,mergedAt,isDraft,headRefOid', { root });
  t('AC4 asked for live facts: the PR is read from GitHub through gh', [lv.v?.state, ghCalls(), NM.facts()[0]?.source], ['OPEN', ['- pr view 60 --repo acme/widgets --json state,mergedAt,isDraft,headRefOid'], 'live']);
  NM.setLive(false);

  // AC8: the row off: every read as today, and no facts line.
  process.env.DESK_MACHINE = MACHINE_OFF;
  E.forgetMachineProfile();
  resetGh();
  NM.forgetFacts();
  writeFileSync(join(T, 'list.json'), JSON.stringify([{ number: 61, isDraft: false, mergeStateStatus: 'CLEAN' }]));
  writeFileSync(join(T, 'run.json'), JSON.stringify({ status: 'completed', conclusion: 'success' }));
  NM.prView(REPO, 60, 'state,mergedAt,isDraft,headRefOid', { root });
  NM.openPrs(REPO, 'number,isDraft,mergeStateStatus', () => JSON.parse(readFileSync(join(T, 'list.json'), 'utf8')), { root });
  NM.runView(REPO, 60, 777, () => ({ status: 'completed', conclusion: 'success' }), { root });
  t('AC8 mirror reads off: the PR read live as today, nothing noted', [ghCalls(), NM.factsLine()], [['- pr view 60 --repo acme/widgets --json state,mergedAt,isDraft,headRefOid'], '']);
  process.env.DESK_MACHINE = MACHINE_ON;
  E.forgetMachineProfile();

  // The mirror down: read live under DESK_GH_MIRROR=degraded.
  const down = mirror('needs-you-down', { beat: 11 * 60000 });
  resetGh();
  NM.prView(REPO, 60, 'state', { root: down });
  t('the mirror down: read live, marked degraded', ghCalls(), ['degraded pr view 60 --repo acme/widgets --json state']);
}

// ---- clearance ---------------------------------------------------------------------------------------
{
  const root = mirror('clearance');
  process.env.DESK_MIRROR_DIR = root;
  E.forgetMachineProfile();
  store(root, [prValue(80, { contexts: [cx('Lint', 'COMPLETED', 'SUCCESS', 801)] })]);
  store(root, [prValue(81, { contexts: [cx('Lint', 'COMPLETED', 'SUCCESS', 811)] })], { ago: 5 * 60000 });
  let runs = 0;
  const run = () => { runs++; return '{}'; };
  const fresh = checksView(80, { repo: REPO, run });
  t('AC6 clearance reads a PR\'s checks from the mirror', [fresh.headRefOid, fresh.checks.map((c) => [c.name, c.conclusion]), runs], [SHA, [['Lint', 'success']], 0]);
  const cond = { kind: 'checks-pass', pr: 80, checks: ['Lint'] };
  t('AC6 and the condition holds on it', checkCond(cond, { checks: (n) => checksView(n, { repo: REPO, run }) }).holds, true);
  const stale = checksView(81, { repo: REPO, run });
  t('AC9 a stale copy: unread, a refresh asked, no live read', [!!stale.unread, existsSync(join(root, 'requests', `${SLUG}@81.json`)), runs], [true, true, 0]);
  const c = checkCond({ kind: 'checks-pass', pr: 81, checks: ['Lint'] }, { checks: (n) => checksView(n, { repo: REPO, run }) });
  t('AC9 the condition stays uncleared this pass, saying why', [c.holds, /unread this pass: .*; a fresh copy was asked of the GitHub mirror$/.test(c.note)], [false, true]);
  process.env.DESK_MACHINE = MACHINE_OFF;
  E.forgetMachineProfile();
  const off = checksView(81, { repo: REPO, run: () => { runs++; return JSON.stringify({ headRefOid: SHA2, statusCheckRollup: [] }); } });
  t('AC8 mirror reads off: clearance reads live as today', [off.headRefOid, runs], [SHA2, 1]);
  process.env.DESK_MACHINE = MACHINE_ON;
  E.forgetMachineProfile();
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
