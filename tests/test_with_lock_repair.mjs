// suite: with-lock repair lane (lock-repair-lane on: a repair's test run finding every shared slot held takes the lane; a standing run never does; shadow logs would-lane; unset changes nothing)
// layer: L2
// budget: 30 DS-1654
// covers: desk/bin/with-lock.sh desk/bin/slot-lease.mjs desk/bin/leases.mjs desk/bin/machine.mjs desk/bin/suite-wait.mjs
// Real wrapper runs against a scratch lock directory, lease directory and machine profile per case, on
// the mkdir path, the flock path where flock(1) exists, and the slot lease kind on. A repair's run is one
// whose DESK_EXIT_KEY is a base sync's (base-<branch>), as spawn-worker.sh exports it.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'desk', 'bin', 'with-lock.sh');
const S = scratch('with-lock-repair-');
let n = 0;
const fresh = (p) => { const d = join(S, `${p}${n++}`); mkdirSync(d, { recursive: true }); return d; };
const profileText = (rows) => `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |`).join('\n')}\n`;
const machine = (rows) => { const p = join(S, `machine-${n++}.md`); writeFileSync(p, profileText(rows)); return p; };
// A PATH with no flock(1), so the mkdir fallback runs wherever this does (test_with_lock_express.mjs).
const noFlock = fresh('bin');
for (const tool of ['bash', 'sh', 'node', 'git', 'mkdir', 'cat', 'rm', 'mv', 'find', 'sleep', 'dirname', 'ps', 'true', 'pwd', 'sysctl']) {
  const at = spawnSync('bash', ['-c', `type -P ${tool}`], { encoding: 'utf8' }).stdout.trim();
  if (at.startsWith('/')) symlinkSync(at, join(noFlock, tool));
}
const hasFlock = spawnSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).status === 0;
const PATHS = [['mkdir', { PATH: noFlock }], ...(hasFlock ? [['flock', {}]] : [])];

const ROWS = { 'lease-kinds': 'slot=off', 'lock-repair-lane': 'on', 'test-lock-slots': '1', 'test-cap': '4' };
const caseOf = ({ rows = ROWS, extra = {} } = {}) => {
  const c = { locks: fresh('k'), leases: fresh('l'), profile: machine(rows), sampleFile: join(S, `sample-${n++}.json`) };
  writeFileSync(c.sampleFile, JSON.stringify({ load_1m: 10, mem_free_pct: 50, mem_total_gb: 80, mem_pressure: 1, compressed_gb: 1 }));
  c.env = { ...process.env, HOME: S, DESK_LEASE_DIR: c.leases, DESK_LOCK_DIR: c.locks, DESK_MACHINE: c.profile, DESK_CONFIG: join(S, 'no-config.md'),
    DESK_ADMIT_SAMPLE: `@${c.sampleFile}`, ...extra };
  for (const k of ['DESK_TEST_LOCK_SLOTS', 'DESK_EXIT_KEY', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_TASK', 'AUTOPILOT_NO_HANDOFF']) delete c.env[k];
  c.repair = { ...c.env, DESK_EXIT_KEY: 'base-main' };
  return c;
};
const log = (c) => (existsSync(join(c.leases, 'leases.log.jsonl')) ? readFileSync(join(c.leases, 'leases.log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const grants = (c) => log(c).filter((e) => e.event === 'grant').map((e) => e.lane ?? null);
const wouldLane = (c) => log(c).filter((e) => e.event === 'would-lane').map((e) => [e.key, e.caller]);
const wl = (env, args) => spawnSync('bash', [script, ...args], { env, encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const held = [];
const hold = async (env, args, { ms = 10_000 } = {}) => {
  const mark = join(S, `held-${n++}`);
  const c = spawn('bash', [script, ...args, '--', 'sh', '-c', `: > '${mark}'; while [ ! -e '${mark}.go' ]; do sleep 0.05; done`], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; c.stderr.on('data', (d) => { err += d; });
  const h = { c, mark, err: () => err, started: () => existsSync(mark), release: () => writeFileSync(`${mark}.go`, ''), done: new Promise((r) => c.on('exit', (code) => r(code))) };
  held.push(h);
  for (let i = 0; i < ms / 50 && !existsSync(mark); i++) await sleep(50);
  return h;
};
// The test lock's holders by where they hold it: pool slot numbers, and `repair` for the lane.
const holding = (c) => readdirSync(c.locks).flatMap((f) => {
  const m = /^desk-test\.lock(?:\.(\d+|repair))?(\.d|\.pid)$/.exec(f);
  if (!m) return [];
  const file = m[2] === '.d' ? join(c.locks, f, 'pid') : join(c.locks, f);
  const pids = existsSync(file) ? readFileSync(file, 'utf8').split(/\s+/).filter(Boolean).map(Number) : [];
  return pids.some(alive) ? [m[1] === 'repair' ? 'repair' : Number(m[1] ?? 1)] : [];
}).sort();
const seenHolders = (c) => spawnSync('node', ['--input-type=module', '-e',
  `import { lockHolders } from ${JSON.stringify(join(root, 'desk', 'bin', 'suite-wait.mjs'))}; console.log(JSON.stringify([...lockHolders(process.argv[1], { locks: 'test' })]));`, c.locks],
{ env: c.env, encoding: 'utf8' }).stdout.trim();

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
  for (const h of held) { h.release(); if (h.c.exitCode === null) h.c.kill(); }
  rmSync(S, { recursive: true, force: true });
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
