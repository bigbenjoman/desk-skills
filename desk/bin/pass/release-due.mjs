import { capacityHold, isHeld } from '../batch-state.mjs';
import { blockersOf } from '../queue-states.mjs';

// The blocker list a release_due stamp records and is matched against, in one order.
const dueBlockers = (t) => blockersOf(t).slice().sort();

// Null while a blocker still holds it; otherwise who releases it on this pass.
export function dueRelease(t, driverLive, through) {
  const blockers = dueBlockers(t);
  // A capacity hold ends only by queue.mjs release, whatever its blockers do.
  if (!isHeld(t) || capacityHold(t) || !blockers.length || !blockers.every(through)) return null;
  if (!driverLive) return 'pass';
  // The driver's release plan excludes these holds (merge-driver.sh release_chain).
  if (t.held_outside) return 'excluded';
  if (t.release_due?.at && JSON.stringify(t.release_due.blockers) === JSON.stringify(blockers)) return 'missed';
  return 'driver';
}

const WHO = {
  pass: 'no merge driver is running',
  excluded: 'the merge driver excludes this hold',
  missed: 'the merge driver left it held since the previous pass',
};

// The pass's steps for the held tickets whose every blocker is through (`due`), in order:
// { set: [key, value] } a queue write, { say } a line for the pass's output, or { t, why } a release
// the pass makes now. A live driver gets one pass to release its planned holds (stamped release_due);
// holds it excludes, and ones still due on the next pass, are the pass's own.
export function dueSteps(tickets, due, { driverLive, dry, through, preds, now = new Date() }) {
  const steps = [];
  // Forget an earlier due read once the hold is gone or a blocker is no longer through.
  if (!dry) for (const t of Object.values(tickets)) if (t.release_due && !due.includes(t)) steps.push({ set: [t.key, 'release_due=null'] });
  for (const t of due) {
    const mode = dueRelease(t, driverLive, through);
    if (!mode) continue;
    if (mode === 'driver') {
      if (!dry) steps.push({ set: [t.key, `release_due=${JSON.stringify({ at: now.toISOString(), blockers: dueBlockers(t) })}`] });
      steps.push({ say: `release due: ${t.key} (every blocker merged; the merge driver releases it on its next loop; the next pass releases it if still held)` });
    } else if (dry) steps.push({ say: `release due (dry run): ${t.key} would be released, every blocker merged (${preds(t).join(', ')})` });
    else steps.push({ t, why: `every blocker merged (${preds(t).join(', ')}) and ${WHO[mode]}` });
  }
  return steps;
}
