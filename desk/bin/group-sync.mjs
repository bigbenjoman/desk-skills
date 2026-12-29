// spawnSync for a command whose time limit covers all it started. spawnSync's own `timeout` signals only
// the command, so what the command was waiting on would run on without it, still holding its locks.
import { spawnSync } from 'node:child_process';

// How long the group has to end after the TERM before it is killed. It is longer than the 10 s run-for.mjs
// gives the group it leads, so that one is stopped too. The tests shorten it.
const GRACE_MS = Number(process.env.DESK_STOP_GRACE_MS) || 15_000;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Whether the signal reached a process of the group: none is left, or only ones already ended, where it throws.
const signalled = (pgid, sig) => { try { process.kill(-pgid, sig); return true; } catch { return false; } };

function endGroup(pgid) {
  if (!signalled(pgid, 'SIGTERM')) return;
  for (const until = Date.now() + GRACE_MS; Date.now() < until;) {
    if (!signalled(pgid, 0)) return;
    pause(100);
  }
  signalled(pgid, 'SIGKILL');
}

// As spawnSync, with the command leading a process group of its own. Stopped at `timeout` (or past
// `maxBuffer`), the command is killed at once, so none that ignores a TERM can hold the caller, and the rest
// of its group gets a TERM, then a KILL. A job it started detached leads a group of its own and goes on.
export function spawnGroupSync(cmd, args, opts) {
  const r = spawnSync(cmd, args, { ...opts, detached: true, killSignal: 'SIGKILL' });
  if (r.error && r.pid > 0) endGroup(r.pid);
  return r;
}
