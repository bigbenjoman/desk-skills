import { capacityHold, isHeld } from '../batch-state.mjs';
import { blockersOf } from '../queue-states.mjs';

// The blocker list a release_due stamp records and is matched against, in one order.
const dueBlockers = (t) => blockersOf(t).slice().sort();

// The fields a release by the pass clears beside the hold itself.
export const DUE_CLEARS = ['release_due=null', 'held_outside=null', 'outside_read=null'];

// Null while a blocker still holds it; otherwise who releases it on this pass.
export function dueRelease(t, driverLive, through) {
  const blockers = dueBlockers(t);
  if (!isHeld(t) || !blockers.length || !blockers.every(through)) return null;
  if (!driverLive) return 'pass';
  // The driver's release plan excludes these holds (merge-driver.sh release_chain).
  if (capacityHold(t) || t.held_outside) return 'excluded';
  if (t.release_due?.at && JSON.stringify(t.release_due.blockers) === JSON.stringify(blockers)) return 'missed';
  return 'driver';
}

// The queue write that records a release first seen due and left to a live driver.
export const dueStamp = (t, now = new Date()) =>
  `release_due=${JSON.stringify({ at: now.toISOString(), blockers: dueBlockers(t) })}`;

// Keys of tickets whose earlier due read is stale: the hold is gone or a blocker is no longer through.
export const staleDues = (tickets, due) =>
  Object.values(tickets).filter((t) => t.release_due && !due.includes(t)).map((t) => t.key);

// Why the pass releases a ticket itself, for a mode other than 'driver'.
export function dueWhy(mode, preds) {
  const who = mode === 'pass' ? 'no merge driver is running'
    : mode === 'excluded' ? 'the merge driver excludes this hold'
      : 'the merge driver left it held since the previous pass';
  return `every blocker merged (${preds.join(', ')}) and ${who}`;
}

// The pass's line for a release it does not make now: left to the driver, or a dry run.
export const dueNote = (key, mode, preds) => (mode === 'driver'
  ? `release due: ${key} (every blocker merged; the merge driver releases it on its next loop; the next pass releases it if still held)`
  : `release due (dry run): ${key} would be released, every blocker merged (${preds.join(', ')})`);
