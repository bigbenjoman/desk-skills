// Runs a command for at most a number of milliseconds, then stops it. It goes inside with-lock.sh, so the
// time it counts starts once the lock is held: a timeout on with-lock.sh itself also counts the wait for
// the lock, and a run that waited behind other suites is stopped before its own tests finish.
//
//   with-lock.sh test --cwd <dir> -- node run-for.mjs <ms> -- sh -c '<command>'
//
// Exits with the command's code, or with 124, having said so on stderr, when the time ran out. The
// command runs in a process group of its own, all of which is stopped: TERM, then KILL 10 s later. A
// TERM, INT or HUP sent to this process (with-lock.sh's caller watch) is passed on to that group.
// with-lock.sh bounds a Jest or `turbo run` the command starts (run-bounds.mjs sees past this wrapper).
import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RUN_FOR_STOPPED, stoppedLine } from './baseline.mjs';

function cli(argv) {
  const [ms, sep, ...ws] = argv;
  if (!/^\d+$/.test(ms ?? '') || sep !== '--' || !ws.length) {
    console.error('usage: run-for.mjs <ms> -- <command...>');
    return 2;
  }
  // DESK_RUN_FOR_REAP=1 (baseline.mjs runItem `reap`): once the command ends, whatever it left running in
  // its group is stopped too, and this exits only once the group is gone, so nothing it started writes
  // after its caller has moved on.
  const reap = process.env.DESK_RUN_FOR_REAP === '1';
  const { DESK_RUN_FOR_REAP: _reap, ...env } = process.env;
  const c = spawn(ws[0], ws.slice(1), { stdio: 'inherit', detached: true, env });
  const stop = (sig) => { try { process.kill(-c.pid, sig); } catch { /* the group is gone */ } };
  const alive = () => { try { process.kill(-c.pid, 0); return true; } catch { return false; } };
  // Resolves once no process is left in the group, or after `ms` with one still there.
  const gone = (ms = 15_000) => new Promise((done) => {
    const until = Date.now() + ms;
    const tick = () => (!alive() || Date.now() > until ? done() : setTimeout(tick, 50));
    tick();
  });
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    stop('SIGTERM');
    setTimeout(() => stop('SIGKILL'), 10_000).unref();
  }, Number(ms));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { stop(s); setTimeout(() => stop('SIGKILL'), 10_000).unref(); });
  return new Promise((resolve) => {
    c.on('error', (e) => { clearTimeout(timer); console.error(`run-for.mjs: ${e.message}`); resolve(127); });
    c.on('exit', async (code, sig) => {
      clearTimeout(timer);
      if (!late && !reap) return resolve(code ?? 128 + (constants.signals[sig] ?? 0));
      stop('SIGKILL');
      if (reap) await gone();
      if (!late) return resolve(code ?? 128 + (constants.signals[sig] ?? 0));
      console.error(stoppedLine(ms));
      resolve(RUN_FOR_STOPPED);
    });
  });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(await cli(process.argv.slice(2)));
