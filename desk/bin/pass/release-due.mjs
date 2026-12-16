import { capacityHold, isHeld } from '../batch-state.mjs';
import { blockersOf } from '../queue-states.mjs';

// The blocker list a release_due stamp records and is matched against, in one order.
export const dueBlockers = (t) => blockersOf(t).slice().sort();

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
