// The running tickets whose start never came up (DS-1553), read from disk and the process table: the
// rule is pass/shared.mjs neverStarted. queue.mjs requeue asks it of one ticket, and the pass and
// desk-q of every other queue, so the slot counts (borrow.mjs runningIn) leave such a record out.
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { batchPaths } from './desk-env.mjs';
import { fileHolder, filePid } from './dir-lock.mjs';
import { processRows, workerProcs } from './worker-stop.mjs';
import { workerWrote } from './worker-cost.mjs';
import { neverStarted } from './pass/shared.mjs';

// How many processes run session `sid`, or null where the process table cannot be read.
export function sessionProcs(sid, rows = processRows) {
  try { const p = workerProcs(sid, rows()); return p.groups.length + p.pids.length; } catch { return null; }
}

// Whether the log at `path` holds anything but preflight lines (workerWrote), read from its start a
// chunk at a time: the first line that is not one settles it, so a log of many MB is read no further.
const HEAD_CHUNK = 64 * 1024;
function logWrote(path) {
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(HEAD_CHUNK);
    let rest = Buffer.alloc(0);
    for (let at = 0, n; (n = readSync(fd, buf, 0, buf.length, at)) > 0; at += n) {
      const got = Buffer.concat([rest, buf.subarray(0, n)]);
      const whole = got.lastIndexOf(10) + 1;
      if (workerWrote(got.toString('utf8', 0, whole))) return true;
      rest = got.subarray(whole);
    }
    return workerWrote(rest.toString('utf8'));
  } finally { closeSync(fd); }
}

// Whether ticket `t` of the batch at `stateDir` is one. `liveSids()` gives the registry's live session
// ids, or null unread. The registry and processes are read only once nothing cheaper rules it out.
export function startNeverCame(t, { stateDir, liveSids, locked, now = Date.now(), rows = processRows }) {
  const bare = { wrote: false, live: false, procs: 0, locked, now };
  if (!neverStarted(t, bare)) return false;
  let wrote = false;
  try { wrote = logWrote(join(stateDir, 'logs', `${t.key}.log`)); } catch (e) { if (e.code !== 'ENOENT') return false; }
  if (wrote) return false;
  const sids = liveSids();
  return neverStarted(t, { ...bare, live: sids ? sids.has(t.session_id) : null, procs: sids ? sessionProcs(t.session_id, rows) : null });
}

// The keys of queue `q`'s tickets that are one. A live process holding the batch's pass lock (or a lock
// caught mid-write) may be starting one, so then there are none.
export function unstartedIn(q, { stateDir, ...how }) {
  const lock = join(stateDir, 'orchestrator.lock');
  const pid = existsSync(lock) ? filePid(lock) : undefined;
  const locked = pid === undefined || (pid !== null && fileHolder(lock) === null);
  return new Set(Object.values(q?.tickets ?? {}).filter((t) => startNeverCame(t, { stateDir, locked, ...how })).map((t) => t.key));
}

// The queues `queues` (borrow.mjs otherQueues), each with the keys of its never-started tickets
// (`unstarted`), which hold no slot though their own pass has not reconciled them yet.
export const withUnstarted = (queues, liveSids) => queues.map((o) => (o.q
  ? { ...o, unstarted: unstartedIn(o.q, { stateDir: batchPaths(o.slug, o.batch).state, liveSids }) } : o));
