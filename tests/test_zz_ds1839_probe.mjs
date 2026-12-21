// suite: DS-1839 probe (scratch, never committed)
// layer: L2
// covers: desk/bin/with-lock.sh
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { wrapperCases, script, sleep } from './with_lock_cases.mjs';

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const until = async (fn, ms = 15000, step = 100) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(step)) { const v = fn(); if (v) return v; } return fn(); };
const W = wrapperCases('lock-probe-');
try {
  const profile = W.machine({ 'lease-kinds': 'slot=off', 'test-lock-slots': '1' });
  for (let i = 0; i < 8; i++) {
    for (const [path, extra] of W.PATHS) {
      const d = W.fresh('c');
      const env = { ...process.env, HOME: d, DESK_LOCK_DIR: d, DESK_LEASE_DIR: d, DESK_MACHINE: profile, DESK_CONFIG: join(d, 'no-config.md'), DESK_CALLER_WATCH_MS: '200', ...extra };
      for (const k of ['DESK_LOCK_HELD', 'DESK_TEST_LOCK_SLOTS', 'TEST_JOB_TOKENS', 'DESK_AUTOPILOT_WORKER']) delete env[k];
      const err = join(d, 'err'), waiting = join(d, 'desk-test.waiting');
      const queued = (not = []) => () => { try { return readdirSync(waiting).filter((f) => /^\d+$/.test(f)).map(Number).find((p) => !not.includes(p) && alive(p)) ?? null; } catch { return null; } };
      const h1 = await W.hold(env, ['test']);
      const caller = spawn('sh', ['-c', `bash '${script}' test -- true 2>'${err}'; :`], { env, detached: true, stdio: 'ignore' });
      try {
        const run = await until(queued([h1.c.pid]));
        const t0 = Date.now();
        process.kill(caller.pid, 'SIGKILL');
        let detect = null, unqueued = null, at3 = null;
        const gone = await until(() => {
          const ms = Date.now() - t0;
          if (detect === null && existsSync(join(d, `desk-caller-gone.${run}`))) detect = ms;
          if (unqueued === null && !existsSync(join(waiting, String(run)))) unqueued = ms;
          if (!at3 && ms > 3000) at3 = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,args='], { encoding: 'utf8' }).stdout.split('\n').filter((l) => { const w = l.trim().split(/\s+/); return w[0] === String(run) || w[1] === String(run) || w[2] === String(caller.pid); }).map((l) => l.trim().slice(0, 150));
          return !alive(run);
        }, 25000, 25);
        console.log(`PROBE ${path} #${i} run=${run} gone=${gone} detect=${detect} unqueued=${unqueued} exit=${Date.now() - t0} ms; err: ${JSON.stringify(readFileSync(err, 'utf8').slice(-200))}`);
        if (at3) console.log(`PROBE   at 3 s: ${JSON.stringify(at3, null, 1)}`);
      } finally {
        try { process.kill(-caller.pid, 'SIGKILL'); } catch { /* gone */ }
        h1.release(); await h1.done;
      }
    }
  }
} finally { W.cleanup(); }
console.log('\n1 FAILED (probe: always fails, so its output prints)');
process.exit(1);
