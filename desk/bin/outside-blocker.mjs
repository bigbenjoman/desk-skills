// How desk-q words a blocker `b` in no batch that ticket `t` is held behind (held_outside). `base` is the
// batch's base and `category` the blocker's Jira status category, undefined where no record has it.
import {
  promotionWords,
  unpromotedHolds,
} from './batch-state.mjs';

// The branch of another batch its code is on, while the ticket's other blockers keep the ticket here
// (pass/unblock.mjs), else undefined.
const splitOn = (t, b) => t.base_move?.split?.[b];

// What the ticket waits for, as its hold says it.
export function outsideWait(t, b, base, category) {
  // Its code merged into another branch, raised in needs-you to promote or start without it.
  const u = unpromotedHolds(t).find(([k]) => k === b)?.[1];
  if (u) return `behind ${b}, outside this batch: Done, its code on ${u.branch} with ${promotionWords(u)}, asked whether to promote it`;
  const on = splitOn(t, b);
  if (on) return `behind ${b}, outside this batch: merged into ${on}, still to reach ${base}`;
  return category === 'done' ? `behind ${b}, outside this batch: Done, waiting for its code to reach ${base}`
    : `behind ${b}, outside this batch, until it is Done and on ${base}`;
}

// Its status in the ticket page's list of blockers.
export function outsideStatus(t, b, base, category) {
  const on = splitOn(t, b);
  if (on) return `merged into ${on}, not yet on ${base}`;
  return category === 'done' ? `Done, not yet on ${base}` : category ?? 'outside this batch';
}
