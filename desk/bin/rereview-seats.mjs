// desk-review's seats for one round under the rereview-seats lever (lever-registry.mjs), which
// `desk-env seats` prints for a worker before Phase 3 dispatches them. The ticket's arm comes from its
// pin (DESK_LEVER_VALUES), so outside a worker every round runs the whole panel.
//
//   config        every round runs the whole panel Phase 2 routed
//   narrow        round 1 runs the whole panel; from round 2, correctness and codex run, with each seat
//                 that still holds an open finding, and requirements while a requirements gap is open
//   narrow+small  as narrow, and a round 1 of a small diff (SMALL) runs correctness and requirements alone
//
// The seats an arm drops run in shadow on a sampled share of rounds (SHADOW_RATE): their findings are
// refuted and recorded in the results file but neither counted nor posted, so a confirmed P0 or P1 the
// arm's seats missed is counted against the lever (levers-evaluate.mjs shadowSignal).
//
//   import { pickSeats, shadowSampled, seatsLines, ARMS, SMALL, SHADOW_RATE } from './rereview-seats.mjs'
import { createHash } from 'node:crypto';

export const ARMS = Object.freeze(['config', 'narrow', 'narrow+small']);
// A small diff: under `lines` changed lines (added and deleted) in at most `files` files.
export const SMALL = Object.freeze({ lines: 100, files: 16 });
// The share of an on-arm round's reviews on which the seats it drops run in shadow.
export const SHADOW_RATE = 0.1;
// The seats a narrowed round always keeps.
const KEPT = Object.freeze(['correctness', 'codex']);
const SMALL_SEATS = Object.freeze(['correctness', 'requirements']);

export const isSmall = ({ lines, files }) => Number.isInteger(lines) && Number.isInteger(files) && lines < SMALL.lines && files <= SMALL.files;

// The seats of `panel` (Phase 2's routed roles) that run on round `round` of arm `arm`, and those it
// drops. `open` names the seats with a finding still open from the earlier rounds, `gaps` the open
// requirement gaps, and `lines` and `files` the size of round 1's diff. An arm desk does not know, or a
// round 1 whose size is not given, runs the whole panel. -> { run: [role], dropped: [role] }
export function pickSeats({ arm = 'config', round, panel, open = [], gaps = 0, lines = null, files = null }) {
  const all = [...new Set(panel)];
  let keep = () => true;
  if (arm === 'narrow' || arm === 'narrow+small') {
    if (round >= 2) keep = (s) => KEPT.includes(s) || open.includes(s) || (s === 'requirements' && gaps > 0);
    else if (arm === 'narrow+small' && isSmall({ lines, files })) keep = (s) => SMALL_SEATS.includes(s);
  }
  return { run: all.filter(keep), dropped: all.filter((s) => !keep(s)) };
}

// Whether the round named by `key` (the reviewed SHA and the round) runs its dropped seats in shadow:
// a hash of the key below `rate`, so a rerun of the same round samples the same way.
export function shadowSampled(key, rate = SHADOW_RATE) {
  const h = createHash('sha256').update(String(key)).digest();
  return h.readUInt32BE(0) / 0x100000000 < rate;
}

// What `desk-env seats` prints: the arm, the seats to dispatch, the dropped seats that run in shadow
// this round and those that do not run at all, `none` for an empty list.
export function seatsLines({ arm, key, ...round }) {
  const { run, dropped } = pickSeats({ arm, ...round });
  const shadow = dropped.length && shadowSampled(key) ? dropped : [];
  const list = (xs) => (xs.length ? xs.join(' ') : 'none');
  return [`arm: ${ARMS.includes(arm) ? arm : `${arm} (not an arm of rereview-seats: the whole panel runs)`}`,
    `run: ${list(run)}`, `shadow: ${list(shadow)}`, `skip: ${list(dropped.filter((s) => !shadow.includes(s)))}`];
}
