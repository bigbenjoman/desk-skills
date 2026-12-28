// The base moves section's own handlers (pass/unblock.mjs decideBaseMoves lists its actions), run for
// pass.mjs: whether a blocker's code is on a base, read through intake.mjs, the batches a ticket may move
// into, those running as their queues record them, and the move, queue.mjs transfer --chain.
//   slug         the repo; `queueFile` this batch's queue, which is none of the others
//   repoDefault  the repo's default branch; `qTry` runs one queue command, -> { ok, out }
import {
  finishedOnRecord,
  otherRunningBatches,
} from '../batches.mjs';
import {
  blockerTruth,
  unpromotedBase,
} from '../intake.mjs';

export const baseMoveHandlers = ({ slug, queueFile, repoDefault, qTry }) => ({
  unpromoted: (a) => unpromotedBase(a.key, a.into),
  'on-base': (a) => blockerTruth(a.key, a.base, repoDefault).onBase,
  running: () => otherRunningBatches(slug, queueFile, () => repoDefault, finishedOnRecord).map((b) => ({ name: b.name ?? null, base: b.base })),
  transfer: (a) => qTry(['transfer', a.key, a.to, '--chain', ...(a.retarget ? ['--retarget'] : [])]),
});
