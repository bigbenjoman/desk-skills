// The pass's once-a-day watches over the repo's merged work, run after its held tickets are read. Each is
// due by its own record, and one due past the pass's soft deadline waits for the next pass:
//   - merged PRs are watched for reverts and a red default branch (post-merge.mjs). The repo's default
//     branch, not a named batch's base: a child is read there once its promotion has merged. The scan
//     stops at the soft deadline.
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
  postMergeDue,
  postMergeWatch,
} from '../post-merge.mjs';
import {
  imageSweepStep,
  otherQueueFiles,
} from './image-sweep.mjs';
import { join } from 'node:path';

// state the batch's state folder, repoState the repo's (desk-env repoStateOf), queue() the queue as read
// now, queueFile its file, lists the pass's PR lists (pr-lists.mjs prLists), repo its GitHub repo, branch
// its default branch, cwd its main checkout, soft the pass's soft gate (pass/soft-deadline.mjs softGate).
// -> the lines for the pass's output.
export function repoWatches({ state, repoState, queue, queueFile, lists, repo, branch, cwd, soft }) {
  const out = imageSweepStep({ dir: join(state, 'images'), tickets: Object.values(queue().tickets ?? {}), queueFiles: otherQueueFiles(queueFile), lists });
  if (!(postMergeDue({ state, queue: queue() }) && soft.defer('the post-merge watch: its scan stays due'))) {
    const pm = postMergeWatch({ state, queue: queue(), repo, branch, cwd, deadline: soft.deadline });
    if (pm) out.push(pm);
  }
  if (!(designRefSweepDue(repoState) && soft.defer('the design ref sweep: it stays due'))) {
    out.push(...designRefSweep({ root: cwd, state: repoState, branch, deadline: soft.deadline }));
  }
  return out;
}
