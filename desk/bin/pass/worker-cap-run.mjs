// The worker cap's write at the end of a pass's reading (worker-cap.mjs nextCap): a change is set in
// the machine profile's autopilot-concurrency, logged beside it and reported, then the state is kept.
// What it decides is nextCap's; this is only the write.
import { writeTextAtomic } from '../dir-lock.mjs';
import {
  overrideWhy,
  setSizingRows,
  withProfileLock,
} from '../machine.mjs';
import {
  capValue,
  changeLine,
  logChange,
  readState,
  writeState,
} from '../worker-cap.mjs';
import { readFileSync } from 'node:fs';

// Writes nextCap's { state, change } for the reading taken from `prev` (the state as this pass read it),
// at `passAt` from repo `repo`, pushing the change's line to report.recovered. Returns the footer's line
// naming what held a raise at this reading (state.held), or null. Another pass that changed the cap
// since `prev` was read wins: its change stands, nothing is written and null is returned. A write that
// fails is reported and returns null.
export function applyCap({ profilePath, prev, state, change, passAt, repo, report }) {
  try {
    // The profile's lock covers the check against `prev` as well as the write, so of two passes
    // only one changes the cap, and a desk-env write in between keeps its rows.
    return withProfileLock(profilePath, () => {
      if (change && JSON.stringify(readState(profilePath)?.last ?? null) !== JSON.stringify(prev?.last ?? null)) return null;
      if (change) {
        const why = overrideWhy(`worker-cap-adjust ${change.to > change.from ? 'raised' : 'lowered'} it ${change.from} → ${change.to} at ${passAt.slice(0, 16)}Z: ${change.why}`);
        writeTextAtomic(profilePath, setSizingRows(readFileSync(profilePath, 'utf8'), [{ key: 'autopilot-concurrency', value: capValue(state.def, change.to), why }]));
        logChange(profilePath, change, { repo: repo ?? null });
        report.recovered.push(changeLine(change));
      }
      writeState(profilePath, state);
      return state.held ? `worker cap: ${state.held}` : null;
    });
  } catch (e) {
    report.recovered.push(`worker cap: not adjusted this pass (${String(e?.message ?? e).split('\n')[0]})`);
    return null;
  }
}
