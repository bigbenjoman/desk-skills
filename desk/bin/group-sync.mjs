// spawnSync for a command whose time limit covers all it started. spawnSync's own `timeout` signals only
// the command, so what the command was waiting on would run on without it, still holding its locks.
import { spawnSync } from 'node:child_process';
import { treeOf } from './desk-wait.mjs';
import { endProcs, processRows } from './worker-stop.mjs';

// How long what is left has to end after the TERM before it is killed. It is longer than the 10 s
// run-for.mjs gives the group it leads, so that one is stopped too. The tests shorten it.
const GRACE_MS = Number(process.env.DESK_STOP_GRACE_MS) || 15_000;

// The process groups to end once `leader`, which led a session of its own, is gone: its group, and each
// group a process under that one leads in the same session, as desk_timeout's command does. A job started
// detached leads a session (`s` in ps's stat), so it and all under it are left out.
function groupsLeft(leader, rows) {
  const attached = rows.filter((r) => !r.stat.includes('s'));
  const tree = treeOf(attached.filter((r) => r.pgid === leader).map((r) => r.pid), attached);
  return [...new Set(attached.filter((r) => tree.has(r.pid)).map((r) => r.pgid))];
}

// As spawnSync, with the command leading a session of its own. Stopped at `timeout` (or past
// `maxBuffer`), the command is killed at once, so none that ignores a TERM can hold the caller, and what
// it started gets a TERM, then a KILL. A job it started detached goes on.
export function spawnGroupSync(cmd, args, opts) {
  const r = spawnSync(cmd, args, { ...opts, detached: true, killSignal: 'SIGKILL' });
  if (r.error && r.pid > 0) {
    try { endProcs({ groups: groupsLeft(r.pid, processRows()), pids: [] }, { graceMs: GRACE_MS }); } catch {
      // No process table to read: its own group, which needs none, is killed.
      try { process.kill(-r.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }
  return r;
}
