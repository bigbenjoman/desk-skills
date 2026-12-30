// The machine's worker cap (the machine profile's autopilot-concurrency) lowered on purpose: set by hand
// with `desk-env machine set`, so its row's Why is an override (machine.mjs isOverride) that
// worker-cap-adjust did not write. A pass held only by that cap is a hold the person chose, not a stall:
// the repo-stalled check raises nothing for it unless a worker flagged NOT PROGRESSING holds a slot
// (repo-stall.mjs stallOf), the pass's why-idle line names the cap and its note (pass/report.mjs whyIdle),
// and a promised flow that needs a spawn reads it as the cause rather than a broken flow, for the tickets
// that pass refused a local slot (promises.mjs `spawns`).
// A cap worker-cap-adjust lowered, and a machine held by its memory ceiling, are neither.
import * as E from './desk-env.mjs';
import { isOverride } from './machine.mjs';

const ADJUSTED = /^override:\s*worker-cap-adjust\b/i;

// -> { value, why } for a cap set by hand, else null: unset, the proposal's size, or worker-cap-adjust's.
export function handCap({ value, why } = {}) {
  let v = value, w = why;
  try {
    v ??= E.machineValue('autopilot-concurrency');
    w ??= E.machineWhy('autopilot-concurrency');
  } catch { return null; }
  const note = String(w ?? '').trim();
  if (v == null || String(v).trim() === '' || !isOverride({ why: note }) || ADJUSTED.test(note)) return null;
  return { value: String(v).trim(), why: note };
}

// Whether a pass's hold (pass/report.mjs holdOf) is the machine at its worker cap, not at its memory
// ceiling (borrow.mjs machineBudget's words for each).
export const capHold = (hold) => hold?.cause === 'machine' && /the machine is at its cap/.test(String(hold.detail ?? ''));

// The hold's words where a cap set by hand is what held the pass, naming the cap and its override note,
// else null. `cap` is handCap()'s, read from the machine profile unless given.
export function handCapHold(hold, cap) {
  if (!capHold(hold)) return null;
  const c = cap === undefined ? handCap() : cap;
  return c ? `the machine's worker cap (autopilot-concurrency) is ${c.value}, set by hand: "${c.why}"` : null;
}

// Those words where that hold refused ticket `key` a local slot, else null. A machine hold names each
// ticket its pass refused one (`tickets`, pass/report.mjs holdOf), so a ticket it does not name waited on
// something the cap never gates: a send to its live cloud session, a cloud session, another batch's pass.
export const handCapRefused = (hold, key, cap) => (key != null && (hold?.tickets ?? []).includes(key) ? handCapHold(hold, cap) : null);
