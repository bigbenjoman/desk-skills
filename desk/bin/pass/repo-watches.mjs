// The pass's once-a-day watches over the repo's merged work, run after its held tickets are read. Each is
// due by its own record, and one due past the pass's soft deadline waits for the next pass:
//   - merged PRs are watched for reverts and a red default branch (post-merge.mjs). The repo's default
//     branch, not a named batch's base: a child is read there once its promotion has merged. The scan
//     stops at the soft deadline, and one due with less than SCAN_MIN_MS before it waits too.
//   - design refs whose tickets all finished past their revert window are deleted on origin, once a day
//     for the repo (design-refs.mjs), where config §3 branch-delete is yes. Reverts are read on the
//     repo's default branch. One the deadline cuts short is finished by the next pass.
//   - and on every pass, the batch's screenshots no open PR or unfinished ticket is left to take are
//     removed (pass/image-sweep.mjs).
import {
  passSweep as designRefSweep,
  sweepDue as designRefSweepDue,
} from '../design-refs.mjs';
import {
  SCAN_MIN_MS,
  postMergeDue,
  postMergeWatch,
} from '../post-merge.mjs';
import { imageSweepStep } from './image-sweep.mjs';
import { join } from 'node:path';

// The post-merge watch's step: a scan due past the soft deadline, or with less than SCAN_MIN_MS before
// it, is not started and stays due, as nothing is recorded for it. `watch` runs the scan (postMergeWatch,
// which starts none that is not due). -> its line for the pass's output, or null.
export function postMergeStep({ state, queue, repo, branch, cwd, soft, now = Date.now(), watch = postMergeWatch }) {
  if (postMergeDue({ state, queue, now })
    && (soft.defer('the post-merge watch: its scan stays due')
      || soft.defer('the post-merge watch: its scan needs two minutes before the soft deadline and stays due', SCAN_MIN_MS))) return null;
  return watch({ state, queue, repo, branch, cwd, deadline: soft.deadline });
}

// state the batch's state folder, repoState the repo's (desk-env repoStateOf), queue() the queue as read
// now, others the repo's other batches (batches.mjs listBatches), lists the pass's PR lists (pr-lists.mjs
// prLists), isOpen(n) whether PR n reads open, repo its GitHub repo, branch its default branch, cwd its main checkout, soft the pass's soft
// gate (pass/soft-deadline.mjs softGate). -> the lines for the pass's output.
export function repoWatches({ state, repoState, queue, others, lists, isOpen, repo, branch, cwd, soft }) {
  const out = imageSweepStep({ dir: join(state, 'images'), tickets: Object.values(queue().tickets ?? {}), others, lists, isOpen });
  const pm = postMergeStep({ state, queue: queue(), repo, branch, cwd, soft });
  if (pm) out.push(pm);
  if (!(designRefSweepDue(repoState) && soft.defer('the design ref sweep: it stays due'))) {
    out.push(...designRefSweep({ root: cwd, state: repoState, branch, deadline: soft.deadline }));
  }
  return out;
}
