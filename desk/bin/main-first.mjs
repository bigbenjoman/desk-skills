// §3b "Feature main first": a batch on a base does not restructure code the default branch is still
// changing. plan-batch.mjs sends a ticket that would from such a batch to the standing batch
// (mainFirstWhy); the pass names a file its base sync keeps conflicting on (conflict-record.mjs
// repeatBaseConflicts) and holds spawns on a base past its lag (pass/batch-base.mjs).
import { isSweep } from './spawn-order.mjs';

export const MAIN_FIRST_ROW = 'Feature main first';
const MODES = ['off', 'shadow', 'on'];

// The row as read: off, shadow or on. Unset is off; anything else is said and read as off.
// -> { mode, bad: null | message }
export function mainFirstMode(raw) {
  const v = String(raw ?? '').trim().replace(/^`|`$/g, '').toLowerCase();
  if (v === '' || /^todo\b/.test(v)) return { mode: 'off', bad: null };
  if (MODES.includes(v)) return { mode: v, bad: null };
  return { mode: 'off', bad: `config §3b "${MAIN_FIRST_ROW}" is "${raw}" — want off, shadow or on; read as off` };
}

// Why a ticket planned into a batch on a base lands on the default branch first, or null. Read from its
// triage record `rec` and scope alone, never judged by a model:
//   paths      its scope's paths in this repo
//   sweepAt    §3b "Sweep: files in scope" as read (spawn-order.mjs sweepFiles)
//   labels     §4 Refactor labels, lowercased
//   onDefault  a Set of the paths the default branch has, or null where it could not be read
//   standing   the open standing-batch tickets' scopes: [{ key, files }]
// A ticket moves code out of a file when its scope names a file the default branch lacks beside one it
// has; that counts only for a file an open standing-batch ticket also lists.
export function mainFirstWhy(rec, paths, { sweepAt, labels, onDefault, standing }) {
  if (isSweep(rec, sweepAt)) return 'it is a sweep (config §3b "Sweep: files in scope")';
  const label = (Array.isArray(rec?.labels) ? rec.labels : []).map((l) => String(l).trim().toLowerCase()).find((l) => labels.includes(l));
  if (label) return `it is labelled ${label} (config §4 Refactor labels)`;
  if (!onDefault) return null;
  const added = paths.filter((p) => !onDefault.has(p));
  if (!added.length) return null;
  for (const s of standing) {
    const shared = paths.filter((p) => onDefault.has(p) && s.files.includes(p));
    if (shared.length) return `it moves code out of ${shared.join(', ')} (its scope adds ${added.join(', ')}), which standing-batch ticket ${s.key} also lists`;
  }
  return null;
}
