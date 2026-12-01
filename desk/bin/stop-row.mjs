// The stop row every ticket's worker session that ends leaves in its exit file ($DESK_STATE/workers/<key>.exit.json,
// beside the { session, code, at } spawn-worker.sh writes), so why sessions stop is read from data
// rather than rebuilt from logs. Each stopper writes it once it has acted on the ended session, through
// recordSessionStop: the pass for a dead session's exit handling, the kill it makes of a wedged or hung
// one (pass/advance.mjs) and a maintenance window's stop; queue.mjs for the session stop ends and the
// exited park requeue harvests. Each row is also appended to <key>.stops.jsonl beside it, since the next
// session's spawn deletes the exit file. Kept apart from worker-stop.mjs, whose `exit` command the spawn's
// wrapper runs, so that command loads none of the queue modules this one reads. A base conflict fix's
// session writes none: it is the queue's base_fix, not a ticket, so it has no ticket row to read.
//
//   class                done, parked, failed, handoff or killed. What the session's last end marker says
//                        (logMarkers): done, parked, handoff (a stop for a planned reboot is one: its
//                        work goes on in a resumed session)
//   end_marker_inferred  true when the session printed no end marker, so class was inferred: handoff
//                        where it wrote its handoff briefing, else killed where it was ended or died,
//                        else done where the pass found its PR, else failed. Never parked: a park the
//                        pass makes for a silent session is the pass's, not the session's
//   marker               the end marker read (AUTOPILOT_DONE, _PARK, _HANDOFF, _REBOOT), or null
//   reaped               its stopper ended the session's processes (a wedge, a hang after its marker, a stop)
//   left_running         the pass acted on the ticket but the session is still live: it had no pid to end.
//                        The row is the pass's record of the ticket's end, not of the process's
//   host_action          what was done with the ticket: record-done, park, mark-failed,
//                        start-stage-<stage>, resume-<why>
//   owner                who acts next: desk (the merge driver, a resume, a clears_when a script settles,
//                        batch-state.mjs settlesByScript) or person
//   clears_when          a parked ticket's clears_when as recorded, else null
import { join } from 'node:path';
import { settlesByScript } from './batch-state.mjs';
import { handoffPath } from './handoff.mjs';
import { workerMarkers } from './harvest.mjs';
import { logMarkers } from './pass/advance.mjs';
import { writeStopRow, writtenSince } from './worker-stop.mjs';

const MARKERS = { done: 'AUTOPILOT_DONE', park: 'AUTOPILOT_PARK', handoff: 'AUTOPILOT_HANDOFF', reboot: 'AUTOPILOT_REBOOT' };
const MARKED = { done: 'done', park: 'parked', handoff: 'handoff', reboot: 'handoff' };

// What was done with ticket `after` (the queue's row once the session's actions ran), or null while it
// is still running: nothing ended it.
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

// The stop row for one ended session, or null when the session has not ended as far as its stopper
// acted: `actions` the stopper took (the pass's advance step yields them), `markers` logMarkers' reading
// of its log, `after` its queue row once those actions ran, `handoffWritten` whether it wrote its handoff
// briefing, `live` whether the registry still lists the session.
export function stopRowOf({ actions, markers = {}, after, handoffWritten = false, live = false, at = new Date().toISOString() }) {
  const host = hostAction(after);
  if (!host) return null;
  const reaped = actions.some((a) => a.type === 'kill');
  // Killed: ended by its stopper, or died (a reboot, a process gone) and resumed, or refused a resume.
  const killed = reaped || (after.state === 'triaged' && after.resume === 'pending') || actions.some((a) => a.killed === true);
  const end = ['done', 'park', 'handoff', 'reboot'].find((m) => markers[m] != null) ?? null;
  const cls = end ? MARKED[end]
    : handoffWritten ? 'handoff'
      : killed ? 'killed'
        : after.state === 'done' ? 'done' : 'failed';
  const owner = after.state === 'failed' || (after.state === 'parked' && !settlesByScript(after)) ? 'person' : 'desk';
  const clears = after.state === 'parked' ? (after.park?.clears_when ?? null) : null;
  return { class: cls, end_marker_inferred: !end, marker: end ? MARKERS[end] : null, reaped, left_running: live && !reaped, host_action: host, owner, clears_when: clears, at };
}

// logMarkers' reading of a worker log's whole text `logText`, for ticket `t`: its markers as
// harvest.mjs prints them for the pass, so every stopper reads one log the same way.
export const logMarkersOf = (logText, t) => logMarkers(workerMarkers(logText).map(([k, v]) => `${k}: ${v}`).join('\n'), t);

// Writes ticket `key`'s session `sid` stop row (stopRowOf, from `actions`, `markers`, `after` and `live`)
// into its exit file under state folder `state`, inferring a handoff from a briefing written since the
// session's spawn wrote its settings. Returns the row, or null where `after` shows nothing ended.
export function recordSessionStop(state, key, sid, { actions, markers, after, live = false }) {
  const workers = join(state, 'workers');
  const row = stopRowOf({ actions, markers, after, live,
    handoffWritten: writtenSince(handoffPath(state, key), join(workers, `${key}.settings.json`)) });
  if (row) writeStopRow(join(workers, `${key}.exit.json`), sid, row);
  return row;
}
