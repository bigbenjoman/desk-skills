// Ending one worker session's processes, for queue.mjs stop. spawn-worker.sh records no pid it can
// trust (setsid may fork), so the session id on the command line is the handle: the claude CLI and the
// wrapper spawn-worker.sh runs it under both carry `--session-id <sid>` or `--resume <sid>`.
// And the stop row each ended session leaves in its exit file (stopRowOf, writeStopRow below).
import { appendFileSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sleepSync, writeTextAtomic } from './dir-lock.mjs';
import { readRows, treeTarget } from './lock-orphans.mjs';

// Every live process as { pid, ppid, pgid, stat, tty, args } (lock-orphans.mjs readRows); a zombie is
// already gone. Throws when ps cannot be read.
export function processRows() {
  const rows = readRows();
  if (!rows) throw new Error('ps could not be read');
  return rows;
}

// Whether command line `args` starts session `sid`: the flag and the id as two whole words.
export function startsSession(args, sid) {
  const words = String(args).split(/\s+/);
  return words.some((w, i) => (w === '--session-id' || w === '--resume') && words[i + 1] === sid)
    || words.includes(`--session-id=${sid}`) || words.includes(`--resume=${sid}`);
}

// What to end for session `sid`, from `rows` (processRows): { groups, pids }. Every process starting the
// session and every descendant of one is ended (lock-orphans.mjs treeTarget): the groups such a process
// leads (setsid makes the wrapper a leader; a detached child leads its own) whole, the rest by pid (no
// setsid: the group is the spawner's). Never `self`, its ancestors, or a group any of them is in.
export function workerProcs(sid, rows, self = process.pid) {
  return treeTarget(rows.filter((r) => startsSession(r.args, sid)).map((r) => r.pid), rows, self);
}

// The pids still alive of what `target` names, read from `rows` (processRows): the one rule for which
// processes a stop target covers, so the pids queue.mjs stop records are the ones endProcs signals.
export const targetPids = (target, rows) => rows.filter((r) => target.groups.includes(r.pgid) || target.pids.includes(r.pid)).map((r) => r.pid);

// SIGTERM every group and pid `target` names, wait up to `graceMs` for them to go, then SIGKILL what is
// left and wait up to `killMs`. -> { ended: [pid], left: [pid] }: those that were signalled and went,
// and those still alive at the end.
export function endProcs(target, { graceMs = 10_000, killMs = 3_000, rows = processRows, kill = (p, s) => process.kill(p, s) } = {}) {
  const before = targetPids(target, rows());
  // A SIGKILL goes only to what is still alive, so a pid freed since the SIGTERM is never signalled.
  const signal = (sig, alive = null) => {
    const live = alive && rows().filter((r) => alive.includes(r.pid));
    for (const g of target.groups) if (!live || live.some((r) => r.pgid === g)) { try { kill(-g, sig); } catch { /* already gone */ } }
    for (const p of target.pids) if (!alive || alive.includes(p)) { try { kill(p, sig); } catch { /* already gone */ } }
  };
  const waitGone = (ms) => {
    for (const until = Date.now() + ms; ;) {
      const now = targetPids(target, rows());
      if (!now.length || Date.now() >= until) return now;
      sleepSync(100);
    }
  };
  signal('SIGTERM');
  let still = waitGone(graceMs);
  if (still.length) {
    signal('SIGKILL', still);
    still = waitGone(killMs);
  }
  return { ended: before.filter((p) => !still.includes(p)), left: still };
}

// ---- stop rows -----------------------------------------------------------
// Every worker session that ends leaves one stop row in its exit file ($DESK_STATE/workers/<key>.exit.json,
// beside the { session, code, at } spawn-worker.sh writes), so why sessions stop is read from data
// rather than rebuilt from logs. The pass writes it once it has acted on the ended session: the dead
// session's exit handling, and the kill it makes of a wedged or hung one (pass/advance.mjs); queue.mjs
// stop writes it for the session it ends. Each row is also appended to <key>.stops.jsonl beside it, since
// the next session's spawn deletes the exit file.
//
//   class                done, parked, failed, handoff or killed. What the session's last end marker says
//                        (logMarkers): done, parked, handoff (a stop for a planned reboot is one: its
//                        work goes on in a resumed session)
//   end_marker_inferred  true when the session printed no end marker, so class was inferred: handoff
//                        where it wrote its handoff briefing, else killed where it was ended or died,
//                        else done where the pass found its PR, else failed. Never parked: a park the
//                        pass makes for a silent session is the pass's, not the session's
//   marker               the end marker read (AUTOPILOT_DONE, _PARK, _HANDOFF, _REBOOT), or null
//   reaped               the pass ended the session's processes this pass (a wedge, or a hang after its marker)
//   left_running         the pass acted on the ticket but the session is still live: it had no pid to end.
//                        The row is the pass's record of the ticket's end, not of the process's
//   host_action          what the pass did with the ticket: record-done, park, mark-failed,
//                        start-stage-<stage>, resume-<why>
//   owner                who acts next: desk (the merge driver, a resume, a clears_when a script reads)
//                        or person
//   clears_when          a parked ticket's clears_when as the pass recorded it, else null
const MARKERS = { done: 'AUTOPILOT_DONE', park: 'AUTOPILOT_PARK', handoff: 'AUTOPILOT_HANDOFF', reboot: 'AUTOPILOT_REBOOT' };
const MARKED = { done: 'done', park: 'parked', handoff: 'handoff', reboot: 'handoff' };

// What the pass did with ticket `after` (the queue's row once the session's actions ran), or null while
// it is still running: nothing this pass ended.
function hostAction(after) {
  switch (after?.state) {
    case 'done': return 'record-done';
    case 'parked': return 'park';
    case 'failed': return 'mark-failed';
    case 'triaged':
      if (after.handoff === 'pending') return `start-stage-${after.handoff_stage ?? 'unknown'}`;
      return after.resume ? `resume-${after.resume}` : 'requeue';
    default: return null;
  }
}

// The stop row for one ended session, or null when the session has not ended as far as this pass
// acted: `actions` its advance step yielded, `markers` logMarkers' reading of its log, `after` its
// queue row once those actions ran, `handoffWritten` whether it wrote its handoff briefing, `live`
// whether the registry still lists the session.
export function stopRowOf({ actions, markers = {}, after, handoffWritten = false, live = false, at = new Date().toISOString() }) {
  const host = hostAction(after);
  if (!host) return null;
  const reaped = actions.some((a) => a.type === 'kill');
  // Killed: ended by this pass, or died (a reboot, a process gone) and resumed, or refused a resume.
  const killed = reaped || (after.state === 'triaged' && after.resume === 'pending') || actions.some((a) => a.killed === true);
  const end = ['done', 'park', 'handoff', 'reboot'].find((m) => markers[m] != null) ?? null;
  const cls = end ? MARKED[end]
    : handoffWritten ? 'handoff'
      : killed ? 'killed'
        : after.state === 'done' ? 'done' : 'failed';
  const clears = after.state === 'parked' ? (after.park?.clears_when ?? null) : null;
  const scripted = clears && typeof clears === 'object' && clears.kind && clears.kind !== 'none';
  const owner = after.state === 'failed' || (after.state === 'parked' && !scripted) ? 'person' : 'desk';
  return { class: cls, end_marker_inferred: !end, marker: end ? MARKERS[end] : null, reaped, left_running: live && !reaped, host_action: host, owner, clears_when: clears, at };
}

// Whether `file` was written at or after `since` (a file the session's spawn wrote): false when
// either cannot be read.
export function writtenSince(file, since) {
  try { return statSync(file).mtimeMs >= statSync(since).mtimeMs; } catch { return false; }
}

const readExit = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
// One line, as the wrapper's own printf writes it, so a session with no stop row reads exactly as before.
const writeExit = (file, rec) => writeTextAtomic(file, `${JSON.stringify(rec)}\n`);

// Writes `row` as session `sid`'s stop row into exit file `file`, keeping the code and time the spawn's
// wrapper recorded for that session, and replacing a record left by an earlier session; then appends
// it to the ticket's stop history (stopsFile).
export function writeStopRow(file, sid, row) {
  const e = readExit(file);
  writeExit(file, { ...(e?.session === sid ? e : { session: sid }), stop: row });
  appendFileSync(stopsFile(file), `${JSON.stringify({ session: sid, ...row })}\n`);
}
export const stopsFile = (exitFile) => exitFile.replace(/\.exit\.json$/, '') + '.stops.jsonl';

// The record spawn-worker.sh's wrapper writes once its session's process exits: { session, code, at },
// keeping a stop row the pass already wrote for that session (a kill's), which a plain overwrite would drop.
export function recordExit(file, sid, code, at = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')) {
  const e = readExit(file);
  writeExit(file, { session: sid, code, at, ...(e?.session === sid && e.stop ? { stop: e.stop } : {}) });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
// `worker-stop.mjs exit <exit file> <session> <code> [<at>]`: recordExit, for spawn-worker.sh's wrapper.
if (isMain) {
  const [cmd, file, sid, code, at] = process.argv.slice(2);
  if (cmd !== 'exit' || !file || !sid || !/^-?\d+$/.test(code ?? '')) {
    console.error('usage: worker-stop.mjs exit <exit file> <session> <code> [<at>]');
    process.exit(2);
  }
  recordExit(file, sid, Number(code), ...(at ? [at] : []));
}
