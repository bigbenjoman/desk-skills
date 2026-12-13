// suite: test-runs (with-lock.sh keeps a record of each queued and running test run, with its own deadline)
// layer: L2
// covers: desk/bin/test-runs.mjs desk/bin/with-lock.sh desk/bin/locked-run.mjs desk/bin/slot-lease.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import * as TR from '../desk/bin/test-runs.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'desk', 'bin', 'with-lock.sh');
const MIN = 60_000;
const T0 = Date.parse('2026-11-30T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

// ---- deadlines -------------------------------------------------------------------------------------
t('a queued run\'s deadline with no gate report is 2 hours', [TR.queueMs(), TR.queueMsNow(null)], [120 * MIN, 120 * MIN]);
const report = (n, p90) => ({ waitsIn: () => Array.from({ length: n }, (_, i) => ({ at: T0 - i * 1000, wait_s: p90 })), waitStats: (ws) => ({ n: ws.length, p90: ws[0]?.wait_s ?? null, tooFew: ws.length < 20 }) });
t('with the gate report, twice its lock wait p90', TR.queueMs({ now: T0 + 1, text: '', report: report(20, 3600) }), 120 * MIN * 1);
t('never under the floor', TR.queueMs({ now: T0 + 1, text: '', report: report(20, 60) }), TR.QUEUE_FLOOR_MS);
t('too few waits to judge reads as the default', TR.queueMs({ now: T0 + 1, text: '', report: report(19, 7200) }), 120 * MIN);
t('waits outside the last week are not read', TR.queueMs({ now: T0 + 8 * 24 * 60 * MIN, text: '', report: report(20, 7200) }), 120 * MIN);
t('a report that throws reads as the default', TR.queueMs({ text: '', report: { waitsIn: () => { throw new Error('x'); }, waitStats: () => ({}) } }), 120 * MIN);
t('a running run\'s deadline is §4 Test run deadline, else 45 minutes', [TR.runMs((id) => (id === 'test-run-deadline' ? '90' : null)), TR.runMs(() => null), TR.runMs(() => 'soon'), TR.runMs(() => { throw new Error('no config'); }), TR.runMs()],
  [90 * MIN, 45 * MIN, 45 * MIN, 45 * MIN, 45 * MIN]);

// ---- the records, as functions -----------------------------------------------------------------------
{
  const dir = scratch('test-runs-unit-');
  const q = TR.queued({ pid: 500, cls: 'test', ticket: 'T-1', worktree: '/w/T-1', cmd: 'bash tests/run.sh', start: 's1', ms: 120 * MIN, now: T0, dir });
  t('AC1 a queued run is stored with its state, ticket, process id and queue deadline', [q.state, q.ticket, q.pid, q.queued_at, q.queue_deadline], ['queued', 'T-1', 500, iso(T0), iso(T0 + 120 * MIN)]);
  t('AC1 queued again by the same wrapper, it keeps its record', TR.queued({ pid: 500, cls: 'test', start: 's1', now: T0 + MIN, dir }).queued_at, iso(T0));
  const r = TR.running({ wrapper: 500, pid: 501, start: 's2', cls: 'test', ms: 45 * MIN, now: T0 + 10 * MIN, dir });
  t('AC2 granted, it is running with its running deadline and its owner, keeping its queue time', [r.id, r.state, r.pid, r.started_at, r.run_deadline, r.queued_at, r.ticket], [q.id, 'running', 501, iso(T0 + 10 * MIN), iso(T0 + 55 * MIN), iso(T0), 'T-1']);
  t('it is read as open, alive by its owner', TR.openRuns({ dir, isAlive: (p) => p === 501 }).map((x) => [x.id, x.alive]), [[q.id, true]]);
  t('and as gone once its owner is', TR.openRuns({ dir, isAlive: () => false })[0].alive, false);
  t('and gone where its owner\'s pid now names a later process', TR.openRuns({ dir, isAlive: () => true, startsOf: (ps) => new Map(ps.map((p) => [p, 'other'])) })[0].alive, false);
  const c = TR.closed({ wrapper: 500, code: 3, secs: 61, now: T0 + 11 * MIN, dir });
  t('AC3 closed with its exit status and duration, and no longer open', [c.state, c.outcome, c.code, c.secs, c.closed_at, TR.openRuns({ dir }).length], ['closed', 'exited', 3, 61, iso(T0 + 11 * MIN), 0]);
  t('AC3 its closed record is kept', JSON.parse(readFileSync(join(TR.runsDir(dir), 'closed', `${q.id}.json`), 'utf8')).code, 3);
  t('AC2 a run granted at once is never queued', [TR.running({ wrapper: 600, pid: 600, cls: 'tsc', now: T0, dir }).queued_at, TR.openRuns({ dir }).length], [null, 1]);
  TR.queued({ pid: 700, cls: 'light', start: 'a', now: T0, dir });
  const reused = TR.queued({ pid: 700, cls: 'light', start: 'b', now: T0 + MIN, dir });
  t('a record left by an earlier process given the same pid is closed as orphaned, not taken over', [reused.queued_at, readdirSync(join(TR.runsDir(dir), 'closed')).length], [iso(T0 + MIN), 2]);
  const open600 = TR.openRuns({ dir }).find((x) => x.wrapper === 600);
  t('AC6 an open record is closed as orphaned', TR.orphaned(open600, { now: T0, dir }).outcome, 'orphaned');
  t('AC6 once: a second close finds nothing open', TR.orphaned(open600, { now: T0, dir }), null);
  t('a gave-up wait is closed as gave-up', TR.closed({ wrapper: 700, outcome: 'gave-up', secs: 30, dir }).outcome, 'gave-up');
  // closedRuns: the closed records written at or after `since`, each with its closed_at.
  const qFile = join(TR.runsDir(dir), 'closed', `${q.id}.json`);
  utimesSync(qFile, new Date(T0 - 60 * MIN), new Date(T0 - 60 * MIN));
  const closedQ = (since) => TR.closedRuns({ dir, since }).filter((x) => x.id === q.id).map((x) => x.closed_at);
  t('closedRuns reads a closed record with its close time', closedQ(0), [iso(T0 + 11 * MIN)]);
  t('and leaves out one written before `since`', [closedQ(T0 - 30 * MIN), TR.closedRuns({ dir, since: T0 - 30 * MIN }).length > 0], [[], true]);
  // Pruning: a closed record past a week goes; an open one whose process left a day ago is closed.
  const old = join(TR.runsDir(dir), 'closed', `${q.id}.json`);
  utimesSync(old, new Date(T0 - 8 * 24 * 60 * MIN), new Date(T0 - 8 * 24 * 60 * MIN));
  TR.queued({ pid: 800, cls: 'test', now: T0, dir });
  utimesSync(join(TR.runsDir(dir), 'open', '800.json'), new Date(T0 - 25 * 60 * MIN), new Date(T0 - 25 * 60 * MIN));
  TR.prune({ now: T0, dir, isAlive: () => false });
  t('prune drops closed records past a week and closes long-dead open ones', [existsSync(old), TR.openRuns({ dir }).length], [false, 0]);
}

// ---- a lock client's wait, and the pool a record is in -----------------------------------------------
{
  const dir = scratch('test-runs-wait-');
  const was = process.env.DESK_EXIT_KEY;
  process.env.DESK_EXIT_KEY = 'J-1';
  const prevDir = process.env.DESK_LEASE_DIR;
  process.env.DESK_LEASE_DIR = dir;
  TR.queueWait({ cls: 'light', pool: 'job', pid: 900, cmd: 'bash tests/run.sh', worktree: '/w/J-1', startsOf: () => new Map([[900, 's9']]) });
  const w = TR.openRuns({ dir })[0];
  t('AC1 a job-token wait is queued for the worker, in the job pool, with the default queue deadline', [w?.state, w?.ticket, w?.pool, w?.start, Date.parse(w?.queue_deadline) - Date.parse(w?.queued_at)], ['queued', 'J-1', 'job', 's9', 120 * MIN]);
  TR.queueWait({ cls: 'browser', pid: 901 });
  t('a browser wait keeps no record', TR.openRuns({ dir }).length, 1);
  TR.gaveUp({ cls: 'light', pid: 900, secs: 12 });
  t('a wait given up is closed as gave-up', [TR.openRuns({ dir }).length, JSON.parse(readFileSync(join(TR.runsDir(dir), 'closed', `${w?.id}.json`), 'utf8')).outcome], [0, 'gave-up']);
  if (was == null) delete process.env.DESK_EXIT_KEY; else process.env.DESK_EXIT_KEY = was;
  if (prevDir == null) delete process.env.DESK_LEASE_DIR; else process.env.DESK_LEASE_DIR = prevDir;
  t('a record\'s pool is its class\'s slots', [TR.queued({ pid: 910, cls: 'lint', now: T0, dir }).pool, TR.running({ wrapper: 911, pid: 911, cls: 'light', now: T0, dir }).pool], ['heavy', 'light']);
  TR.queued({ pid: 912, cls: 'light', now: T0, dir });
  t('a queued run granted the express lane runs in it', TR.running({ wrapper: 912, pid: 912, cls: 'light', pool: 'express', now: T0, dir }).pool, 'express');
  t('and one granted its own pool keeps it', TR.running({ wrapper: 910, pid: 910, cls: 'lint', now: T0, dir }).pool, 'heavy');
}

// ---- with-lock.sh, with a fake test child that exits, waits, hangs and vanishes ---------------------
const S = scratch('test-runs-');
const app = join(S, 'app'), locks = join(S, 'locks'), leases = join(S, 'leases');
for (const d of [app, locks, leases]) mkdirSync(d, { recursive: true });
const env = (extra = {}) => {
  const e = { ...process.env, HOME: S, DESK_LOCK_DIR: locks, DESK_LEASE_DIR: leases, DESK_MACHINE: join(S, 'no-machine.md'), DESK_CONFIG: join(S, 'no-config.md'),
    DESK_RUN_PEAK: 'off', DESK_TEST_LOCK_SLOTS: '1', ...extra };
  for (const k of ['DESK_LOCK_HELD', 'DESK_EXIT_KEY', 'TEST_JOB_TOKENS', 'DESK_AUTOPILOT_WORKER', 'DESK_RUN_RECORD', 'DESK_RUN_POOL']) if (!(k in extra)) delete e[k];
  return e;
};
const closedRuns = () => { try { return readdirSync(join(TR.runsDir(leases), 'closed')).map((n) => JSON.parse(readFileSync(join(TR.runsDir(leases), 'closed', n), 'utf8'))); } catch { return []; } };
const open = () => TR.openRuns({ dir: leases });
const waitFor = (f, what) => { for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; spawnSync('sleep', ['0.05']); } console.log(`FAIL timed out waiting for ${what}`); fails++; return null; };
const until = (file) => `while [ ! -f "${file}" ]; do sleep 0.05; done`;

let r = spawnSync('bash', [script, 'test', '--', 'sh', '-c', 'sleep 1; exit 3'], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-3' }), encoding: 'utf8' });
const ran = closedRuns().find((x) => x.ticket === 'T-3');
t('AC3 a run that exits keeps its status, and its record is closed with it and its duration', [r.status, ran?.state, ran?.outcome, ran?.code, ran?.secs >= 1, ran?.queued_at, open().length], [3, 'closed', 'exited', 3, true, null, 0]);
t('AC2 its running deadline is the default 45 minutes from its start', Date.parse(ran?.run_deadline) - Date.parse(ran?.started_at), 45 * MIN);
r = spawnSync('bash', [script, 'browser', '--', 'true'], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-B' }), encoding: 'utf8' });
t('a browser run keeps no record', closedRuns().some((x) => x.ticket === 'T-B'), false);

// One run holds the only slot; a second waits for it, then runs, then hangs and vanishes.
const go1 = join(S, 'go1'), started1 = join(S, 'started1'), go2 = join(S, 'go2');
const first = spawn('bash', [script, 'test', '--', 'sh', '-c', `: > "${started1}"; ${until(go1)}`], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-1' }), stdio: 'ignore' });
const firstDone = new Promise((res) => first.on('exit', res));
waitFor(() => existsSync(started1), 'the first run to start');
const second = spawn('bash', [script, 'test', '--', 'sh', '-c', until(go2)], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-2' }), stdio: 'ignore' });
const secondDone = new Promise((res) => second.on('exit', res));
const q = waitFor(() => open().find((x) => x.ticket === 'T-2'), 'the second run\'s queued record');
t('AC1 a run that finds every slot held is stored as queued, with its ticket, its wrapper\'s pid and a queue deadline',
  [q?.state, q?.ticket, q?.pid, Date.parse(q?.queue_deadline) - Date.parse(q?.queued_at), q?.cmd.includes(go2)], ['queued', 'T-2', second.pid, 120 * MIN, true]);
const holder = open().find((x) => x.ticket === 'T-1');
t('and the run holding the slot is running', [holder?.state, holder?.alive], ['running', true]);
writeFileSync(go1, '');
await firstDone;
const granted = waitFor(() => open().find((x) => x.ticket === 'T-2' && x.state === 'running'), 'the second run to be granted');
t('AC2 granted, its record changes to running with a running deadline, keeping its queue time', [granted?.id, granted?.state, Date.parse(granted?.run_deadline) - Date.parse(granted?.started_at), granted?.queued_at],
  [q?.id, 'running', 45 * MIN, q?.queued_at]);
// The hung child's owner vanishes: its record stays open with its process gone, for the pass to close.
process.kill(granted.pid, 'SIGKILL');
await secondDone;
const left = waitFor(() => open().find((x) => x.ticket === 'T-2' && !x.alive), 'the vanished run\'s record');
t('AC6 a run whose process vanishes leaves its record open, read as gone', [left?.id, left?.state, left?.alive], [q?.id, 'running', false]);
writeFileSync(go2, '');
t('AC6 the pass closes it as orphaned', TR.orphaned(left, { dir: leases })?.outcome, 'orphaned');

// Giving up a wait closes its record as gave-up.
const go3 = join(S, 'go3'), started3 = join(S, 'started3');
const third = spawn('bash', [script, 'test', '--', 'sh', '-c', `: > "${started3}"; ${until(go3)}`], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-4' }), stdio: 'ignore' });
const thirdDone = new Promise((res) => third.on('exit', res));
waitFor(() => existsSync(started3), 'the third run to start');
r = spawnSync('bash', [script, 'test', '--timeout', '1', '--', 'true'], { cwd: app, env: env({ DESK_EXIT_KEY: 'T-5' }), encoding: 'utf8' });
const gave = closedRuns().find((x) => x.ticket === 'T-5');
t('a run that gives up waiting exits 75, its record closed as gave-up', [r.status, gave?.outcome, gave?.queued_at != null], [75, 'gave-up', true]);
writeFileSync(go3, '');
await thirdDone;

console.log(fails ? `test-runs: ${fails} failed` : 'test-runs: all passed');
process.exitCode = fails ? 1 : 0;
