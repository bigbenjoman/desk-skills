// suite: with-lock repair lane (lock-repair-lane on: a repair's test run finding every shared slot held takes the lane; a standing run never does; shadow logs would-lane for the oldest waiting repair; unset changes nothing)
// layer: L2
// budget: 60 DS-1858 (49 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers: desk/bin/with-lock.sh desk/bin/slot-lease.mjs desk/bin/leases.mjs desk/bin/machine.mjs desk/bin/suite-wait.mjs
// Real wrapper runs against a scratch lock directory, lease directory and machine profile per case, on
// the mkdir path, the flock path where flock(1) exists, and the slot lease kind on. A repair's run is one
// whose DESK_EXIT_KEY is a base sync's (base-<branch>), as spawn-worker.sh exports it.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as W from './with_lock_cases.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const { S, next, fresh, machine, PATHS, log, wl, hold, cleanup } = W.wrapperCases('with-lock-repair-');

const ROWS = { 'lease-kinds': 'slot=off', 'lock-repair-lane': 'on', 'test-lock-slots': '1', 'test-cap': '4' };
const caseOf = ({ rows = ROWS, extra = {} } = {}) => {
  const c = { locks: fresh('k'), leases: fresh('l'), profile: machine(rows), sampleFile: join(S, `sample-${next()}.json`) };
  writeFileSync(c.sampleFile, JSON.stringify({ load_1m: 10, mem_free_pct: 50, mem_total_gb: 80, mem_pressure: 1, compressed_gb: 1 }));
  c.env = { ...process.env, HOME: S, DESK_LEASE_DIR: c.leases, DESK_LOCK_DIR: c.locks, DESK_MACHINE: c.profile, DESK_CONFIG: join(S, 'no-config.md'),
    DESK_ADMIT_SAMPLE: `@${c.sampleFile}`, ...extra };
  for (const k of ['DESK_TEST_LOCK_SLOTS', 'DESK_EXIT_KEY', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_TASK', 'AUTOPILOT_NO_HANDOFF']) delete c.env[k];
  c.repair = { ...c.env, DESK_EXIT_KEY: 'base-main' };
  return c;
};
const grants = (c) => log(c).filter((e) => e.event === 'grant').map((e) => e.lane ?? null);
const wouldLane = (c) => log(c).filter((e) => e.event === 'would-lane').map((e) => [e.key, e.caller]);
// The test lock's holders by where they hold it: pool slot numbers, and `repair` for the lane.
const holding = (c) => W.holding(c.locks, 'desk-test', 'repair');
const seenHolders = (c) => W.seenHolders(c.locks, 'test', c.env);

try {
  for (const [path, extra] of PATHS) {
    const c = caseOf({ extra });
    const full = await hold(c.env, ['test']);
    const standing = wl(c.env, ['test', '--timeout', '2', '--', 'true']);
    t(`DS-1654 ${path} path: the pool full, a standing run waits for it (75) and never takes the free lane`, [standing.status, holding(c)], [75, [1]]);
    const t0 = Date.now();
    const r = wl(c.repair, ['test', '--timeout', '30', '--', 'true']);
    t(`DS-1654 ${path} path: the pool full and the lane free, a repair starts at once and says it takes the repair lane`,
      [r.status, Date.now() - t0 < 5000, /^with-lock\.sh: all test slots it may take are held, so this repair takes the repair lane$/m.test(r.stderr)], [0, true, true]);
    t(`DS-1654 ${path} path: its grant line names the repair lane`, grants(c), ['shared', 'repair']);
    const lane = await hold(c.repair, ['test']);
    t(`DS-1654 ${path} path: a repair holds the lane beside the full pool, and the pass sees it holding the test lock`,
      [holding(c), JSON.parse(seenHolders(c) || '[]').includes(lane.c.pid)], [[1, 'repair'], true]);
    const second = wl(c.repair, ['test', '--timeout', '2', '--', 'true']);
    t(`DS-1654 ${path} path: a second repair waits while the pool and the lane are held`, [second.status, /all 1 slots and the repair lane held/.test(second.stderr)], [75, true]);
    full.release(); lane.release();
    t(`DS-1654 ${path} path: each run's command keeps its status`, await Promise.all([full.done, lane.done]), [0, 0]);
    const free = wl(c.repair, ['test', '--timeout', '0', '--', 'true']);
    t(`DS-1654 ${path} path: a free shared slot is taken before the lane`, [free.status, grants(c).at(-1)], [0, 'shared']);
    t(`DS-1654 ${path} path: with the row on no would-lane line is written`, wouldLane(c), []);
  }
  // Shadow on the lock files: the repair waits as today, and logs one would-lane line as it starts to.
  {
    const c = caseOf({ rows: { ...ROWS, 'lock-repair-lane': 'shadow' } });
    const a = await hold(c.env, ['test']);
    const r = wl(c.repair, ['test', '--timeout', '2', '--', 'true']);
    t('DS-1654 shadow: a repair waits for the pool (75), takes no lane, and logs a would-lane line', [r.status, holding(c), wouldLane(c)], [75, [1], [['test', 'repair']]]);
    const s = wl(c.env, ['test', '--timeout', '2', '--', 'true']);
    t('DS-1654 shadow: a standing run that waits logs none', [s.status, wouldLane(c).length], [75, 1]);
    a.release(); await a.done;
  }
  // Shadow on the lock files, two repairs waiting together: `on` gives the one lane slot to one of them,
  // so only the oldest logs a would-lane line, as the broker's shadow does.
  {
    const c = caseOf({ rows: { ...ROWS, 'lock-repair-lane': 'shadow' } });
    const a = await hold(c.env, ['test']);
    const first = await hold(c.repair, ['test', '--timeout', '4'], { ms: 0 });
    await W.sleep(1000);
    const second = await hold(c.repair, ['test', '--timeout', '2'], { ms: 0 });
    const codes = await Promise.all([first.done, second.done]);
    const lines = log(c).filter((e) => e.event === 'would-lane');
    // The oldest's line was written with nobody else waiting; the second's would have counted the first.
    t('DS-1654 shadow: two repairs wait together (75 each), and only the oldest logs a would-lane line',
      [codes, lines.map((e) => [e.caller, e.queue])], [[75, 75], [['repair', 0]]]);
    a.release(); await a.done;
  }
  // Shadow on the lock files, on each path: the oldest repair gives up while a younger one still waits
  // behind the held shared slot, so the younger becomes the oldest and logs its line then, as the broker
  // re-checks on every poll; each repair logs at most once, however many retries it waits through.
  for (const [path, extra] of PATHS) {
    const c = caseOf({ rows: { ...ROWS, 'lock-repair-lane': 'shadow' }, extra });
    const a = await hold(c.env, ['test']);
    const first = await hold(c.repair, ['test', '--timeout', '2'], { ms: 0 });
    await W.sleep(1000);
    const second = await hold(c.repair, ['test', '--timeout', '8'], { ms: 0 });
    const codes = await Promise.all([first.done, second.done]);
    const lines = log(c).filter((e) => e.event === 'would-lane');
    t(`DS-1654 ${path} path, shadow: the oldest repair gives up (75), the younger logs its line once it is the oldest, and each logs once`,
      [codes, lines.map((e) => e.caller), lines.length === 2 && lines[1].wait_s >= 1], [[75, 75], ['repair', 'repair'], true]);
    a.release(); await a.done;
  }
  // AC4: no lock-repair-lane row, or one set off or to a value that does not read: a repair waits as
  // today, with today's line, and nothing names a lane beyond the shared pool.
  for (const v of [null, 'off', 'yes']) {
    const rows = { ...ROWS }; if (v == null) delete rows['lock-repair-lane']; else rows['lock-repair-lane'] = v;
    const c = caseOf({ rows });
    const a = await hold(c.env, ['test']);
    const r = wl(c.repair, ['test', '--timeout', '2', '--', 'true']);
    t(`DS-1654 AC4 lock-repair-lane ${v ?? 'unset'}: a repair waits for the pool's one slot (75) with today's line, and no would-lane or repair lane is written`,
      [r.status, /^with-lock\.sh: waiting for test lock \(held by pid /m.test(r.stderr), holding(c), wouldLane(c), grants(c)], [75, true, [1], [], ['shared']]);
    a.release(); await a.done;
  }
  // AC4 with the slot lease kind on: the row unset, the broker's repair waits for the pool and nothing
  // names the lane.
  {
    const rows = { ...ROWS, 'lease-kinds': 'slot=on' }; delete rows['lock-repair-lane'];
    const c = caseOf({ rows });
    const a = await hold(c.env, ['test']);
    const r = wl(c.repair, ['test', '--timeout', '3', '--', 'true']);
    t('DS-1654 AC4 slot lease on, lock-repair-lane unset: a repair waits for the pool (75), and no would-lane or repair lane is written',
      [r.status, /repair lane/.test(r.stderr), holding(c), wouldLane(c), grants(c)], [75, false, [1], [], ['shared']]);
    a.release(); await a.done;
  }
  // The slot lease kind on: the broker's pool full, a repair takes the lane and holds it while it runs.
  {
    const c = caseOf({ rows: { ...ROWS, 'lease-kinds': 'slot=on' } });
    const a = await hold(c.env, ['test']);
    const standing = wl(c.env, ['test', '--timeout', '3', '--', 'true']);
    t('DS-1654 slot lease on: the pool full, a standing run waits for it (75)', standing.status, 75);
    const t0 = Date.now();
    const lane = await hold(c.repair, ['test', '--timeout', '30'], { ms: 8000 });
    t('DS-1654 slot lease on: a repair starts at once in the repair lane',
      [lane.started(), Date.now() - t0 < 8000, /takes the repair lane$/m.test(lane.err()), holding(c)], [true, true, true, [1, 'repair']]);
    t('DS-1654 slot lease on: its grant line names the repair lane', grants(c), ['shared', 'repair']);
    const second = wl(c.repair, ['test', '--timeout', '3', '--', 'true']);
    t('DS-1654 slot lease on: a second repair waits while the pool and the lane are held (75)', second.status, 75);
    lane.release(); await lane.done;
    a.release(); await a.done;
  }
  // The slot lease kind on, the row shadow: the broker logs one would-lane line for the waiting repair.
  {
    const c = caseOf({ rows: { ...ROWS, 'lease-kinds': 'slot=on', 'lock-repair-lane': 'shadow', 'lock-order': 'fifo-repair-bounded' } });
    const a = await hold(c.env, ['test']);
    const r = wl(c.repair, ['test', '--timeout', '5', '--', 'true']);
    const lines = log(c).filter((e) => e.event === 'would-lane');
    t('DS-1654 slot lease on, shadow: a repair waits (75), takes no lane, and the broker logs one would-lane line with its wait fields',
      [r.status, holding(c), lines.map((e) => [e.key, e.caller, e.order_mode, e.capacity])], [75, [1], [['test', 'repair', 'fifo-repair-bounded', 1]]]);
    a.release(); await a.done;
  }
} finally {
  cleanup();
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
