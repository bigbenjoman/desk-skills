// suite: with-lock fallback (slot leases on and the broker failing: a run on the lock files waits while leases hold every slot, its lease log line says why it fell back, and an unreadable store still bounds its wait)
// layer: L2
// budget: 60 DS-1972 (28 CPU s on an M5 Mac over both lock paths, 2026-12-26)
// covers: desk/bin/with-lock.sh desk/bin/slot-lease.mjs desk/bin/leases.mjs desk/bin/suite-wait.mjs
// Real wrapper runs against a scratch lock directory, lease directory and machine profile per case, on the
// mkdir path, and the flock path where flock(1) exists. The broker is made to fail with its store still
// readable by a lease directory nothing can be created in (its store lock is a new directory there; the
// log, already there, still takes lines). A lease is a `sleep`'s, so its slot frees when that is killed.
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as W from './with_lock_cases.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const { S, next, fresh, machine, PATHS, log, hold, cleanup } = W.wrapperCases('with-lock-fallback-');

const caseOf = ({ slots = '2', kinds = 'slot=on', extra = {} } = {}) => {
  const c = { locks: fresh('k'), leases: fresh('l') };
  c.env = { ...process.env, HOME: S, DESK_LEASE_DIR: c.leases, DESK_LOCK_DIR: c.locks, DESK_CONFIG: join(S, 'no-config.md'),
    DESK_MACHINE: machine({ 'lease-kinds': kinds, 'test-lock-slots': slots }), ...extra };
  for (const k of ['DESK_TEST_LOCK_SLOTS', 'DESK_EXIT_KEY', 'DESK_AUTOPILOT_WORKER', 'AUTOPILOT_TASK', 'AUTOPILOT_NO_HANDOFF', 'DESK_LOCK_HELD']) delete c.env[k];
  c.store = join(c.leases, 'leases.json');
  return c;
};
const sleepers = [], shut = [];
const lease = async (c) => {
  const p = spawn('sleep', ['300'], { stdio: 'ignore' });
  sleepers.push(p);
  const r = spawnSync(process.execPath, [join(W.root, 'desk', 'bin', 'leases.mjs'), 'acquire', 'slot', 'test', '--ttl', '600', '--label', 'a leased run', '--pid', String(p.pid)], { env: c.env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`no lease: ${r.stderr}`);
  return { end: () => new Promise((done) => { p.on('exit', done); p.kill(); }) };
};
const breakBroker = (c) => { chmodSync(c.leases, 0o555); shut.push(c.leases); };
// A one-shot run, awaited rather than spawnSync'd: the two lock paths' cases run side by side.
const wl = (env, args) => new Promise((done) => {
  const c = spawn('bash', [W.script, ...args], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = ''; c.stderr.on('data', (d) => { stderr += d; });
  c.on('close', (status) => done({ status, stderr }));
});
const until = async (fn, ms = 30_000) => { for (let i = 0; i < ms / 50; i++) { if (fn()) return true; await W.sleep(50); } return false; };
const lines = (c, event) => log(c).filter((e) => e.event === event && e.id == null);
const holding = (c) => W.holding(c.locks, 'desk-test', 'repair');
const leftOver = (c) => readdirSync(c.locks).filter((f) => f.startsWith('desk-fallback'));
// A slot's holder files whether or not their pid lives: a run that has exited leaves none it gave back.
const slotFiles = (c) => readdirSync(c.locks).filter((f) => /^desk-test\.lock.*\.(d|pid)$/.test(f));

try {
  await Promise.all(PATHS.map(async ([path, extra]) => {
    // AC1, AC2: every slot leased and the broker failing.
    {
      const c = caseOf({ extra });
      const a = await lease(c), b = await lease(c);
      breakBroker(c);
      const r = await wl(c.env, ['test', '--timeout', '2', '--', 'true']);
      t(`DS-1972 AC1 ${path} path: with every slot leased a run whose broker call fails gives up at its timeout, leaving no slot file`, [r.status, slotFiles(c)], [75, []]);
      const h = await hold(c.env, ['test'], { ms: 0 });
      await until(() => h.err().includes('waiting for test lock'));
      await W.sleep(2500);
      t(`DS-1972 AC1 ${path} path: with no timeout it waits, no lock file held`, [h.started(), holding(c)], [false, []]);
      await a.end();
      t(`DS-1972 AC1 ${path} path: it starts once a leased slot is free`, [await until(h.started), holding(c)], [true, [1]]);
      await until(() => lines(c, 'grant').length > 0);
      const second = await wl(c.env, ['test', '--timeout', '2', '--', 'true']);
      t(`DS-1972 AC1 ${path} path: that run and the lease left fill the pool, so the next waits`, second.status, 75);
      h.release();
      t(`DS-1972 ${path} path: the command keeps its status`, await h.done, 0);
      const why = [...lines(c, 'queued'), ...lines(c, 'gave-up'), ...lines(c, 'grant')].map((e) => [e.slot_mode, /^broker failed: .*EACCES/.test(e.fallback ?? ''), e.leases_unread ?? null]);
      t(`DS-1972 AC2 ${path} path: its queued, gave-up and grant lines each say the broker failed and how`, [lines(c, 'grant').length, why.length, why.filter((w) => JSON.stringify(w) !== '["off",true,null]')], [1, 6, []]);
      t(`DS-1972 ${path} path: nothing is left in the lock directory`, leftOver(c), []);
      await b.end();
    }
    // Two such runs starting together for one free slot.
    {
      const c = caseOf({ extra });
      const a = await lease(c);
      breakBroker(c);
      const [x, y] = await Promise.all([hold(c.env, ['test'], { ms: 0 }), hold(c.env, ['test'], { ms: 0 })]);
      await until(() => x.started() || y.started());
      await W.sleep(3000);
      t(`DS-1972 ${path} path: of two runs that fell back, one takes the one free slot and the other waits`, [x, y].filter((h) => h.started()).length, 1);
      const [first, later] = x.started() ? [x, y] : [y, x];
      first.release(); await first.done;
      t(`DS-1972 ${path} path: the other starts once that one ends`, await until(later.started), true);
      later.release(); await later.done; await a.end();
    }
    // AC2, AC4: the store unreadable: the lock files alone, still bounded by the timeout.
    {
      const c = caseOf({ slots: '1', extra });
      writeFileSync(c.store, '{not json');
      const h = await hold(c.env, ['test']);
      // The mkdir path starts its command before it logs the grant, the flock path after.
      await until(() => h.started() && lines(c, 'grant').length > 0);
      const [g] = lines(c, 'grant');
      t(`DS-1972 AC2 ${path} path: with the store unreadable the grant line says so, and that the leases were not counted`,
        [h.started(), g?.slot_mode, /^store unreadable: .*leases\.json is unreadable/.test(g?.fallback ?? ''), /leases\.json is unreadable/.test(g?.leases_unread ?? '')], [true, 'off', true, true]);
      const ran = join(S, `ran-${next()}`);
      const r = await wl(c.env, ['test', '--timeout', '2', '--', 'sh', '-c', `: > '${ran}'`]);
      t(`DS-1972 AC4 ${path} path: a run past its timeout gives up having run nothing, the lock still its holder's`,
        [r.status, existsSync(ran), holding(c), /^with-lock\.sh: gave up waiting for the test lock after 2s$/m.test(r.stderr)], [75, false, [1], true]);
      t(`DS-1972 AC4 ${path} path: its gave-up line names the fallback too`, /^store unreadable: /.test(lines(c, 'gave-up').at(-1)?.fallback ?? ''), true);
      // The store reads again while a run waits, a lease in its one slot: the next retry counts it.
      const w = await hold(c.env, ['test'], { ms: 0 });
      await until(() => w.err().includes('waiting for test lock'));
      writeFileSync(c.store, '{"leases":[]}');
      const a = await lease({ ...c, env: { ...c.env, DESK_LOCK_DIR: fresh('k') } });
      h.release(); await h.done;
      await W.sleep(3000);
      t(`DS-1972 ${path} path: once the store reads again the leases count, the lock file free or not`, [w.started(), holding(c)], [false, []]);
      await a.end();
      t(`DS-1972 ${path} path: and the run starts when that slot frees`, await until(w.started), true);
      w.release(); await w.done;
      const [, g2] = lines(c, 'grant');
      t(`DS-1972 ${path} path: its grant line still says why it fell back, and no longer that the leases were not counted`, [/^store unreadable: /.test(g2?.fallback ?? ''), g2?.leases_unread ?? null], [true, null]);
    }
    // AC3: the kind off names no fallback.
    {
      const c = caseOf({ kinds: 'slot=off', extra });
      const r = await wl(c.env, ['test', '--', 'true']);
      t(`DS-1972 AC3 ${path} path: with the kind off the grant line names no fallback`, [r.status, lines(c, 'grant').map((e) => [e.slot_mode, 'fallback' in e, 'leases_unread' in e])], [0, [['off', false, false]]]);
    }
  }));
  // A lease granted while a run that fell back takes its lock file: the broker, holding the store lock, has
  // read the lock files and not yet written its grant. The run's second count waits for that grant.
  {
    const c = caseOf({ slots: '1' });
    const p = spawn('sleep', ['300'], { stdio: 'ignore' });
    sleepers.push(p);
    const read = join(S, `read-${next()}`);
    const bin = (f) => JSON.stringify(join(W.root, 'desk', 'bin', f));
    const broker = spawn(process.execPath, ['--input-type=module', '-e', `import * as E from ${bin('desk-env.mjs')}; import { tryAcquire } from ${bin('leases.mjs')}; import { sleepSync } from ${bin('dir-lock.mjs')}; import { writeFileSync } from 'node:fs';
      tryAcquire({ kind: 'slot', key: 'test', units: 1, ttl: 600, label: 'a leased run', pid: ${p.pid} }, { env: E, outside: () => { writeFileSync(${JSON.stringify(read)}, ''); sleepSync(2000); return []; } });`], { env: c.env, stdio: ['ignore', 'ignore', 'inherit'] });
    const granted = new Promise((done) => { broker.on('close', done); });
    const midGrant = await until(() => existsSync(read));
    mkdirSync(join(c.locks, 'desk-test.lock.d'));
    writeFileSync(join(c.locks, 'desk-test.lock.d', 'pid'), `${process.pid}\n`);
    const r = spawnSync(process.execPath, [join(W.root, 'desk', 'bin', 'slot-lease.mjs'), 'room', 'test', '--pid', String(process.pid)], { env: c.env, encoding: 'utf8' });
    t('DS-1972 AC1 a run holding a lock file counts a lease whose grant had already read the lock files', [midGrant, r.status, await granted], [true, 3, 0]);
  }
  // A lease client that dies with nothing said, and a mode that does not read, are named too.
  {
    const real = spawnSync('sh', ['-c', 'command -v node'], { encoding: 'utf8' }).stdout.trim();
    const dying = (args) => { const d = fresh('dying'); writeFileSync(join(d, 'node'), `#!/bin/sh\ncase "$1 $2" in *"slot-lease.mjs ${args}") exit 9 ;; esac\nexec '${real}' "$@"\n`); chmodSync(join(d, 'node'), 0o755); return { PATH: `${d}:${process.env.PATH}` }; };
    for (const [sub, want] of [['take', 'broker failed: the lease client exited 9'], ['mode', "broker failed: the slot kind's mode could not be read"]]) {
      const c = caseOf({ extra: dying(sub) });
      const r = await wl(c.env, ['test', '--', 'sh', '-c', 'exit 3']);
      t(`DS-1972 AC2 a lease client that dies in ${sub}: the run keeps its command's status and its grant line says so`, [r.status, lines(c, 'grant').map((e) => e.fallback)], [3, [want]]);
    }
  }
} finally {
  for (const d of shut) chmodSync(d, 0o755);
  for (const p of sleepers) p.kill();
  cleanup();
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
