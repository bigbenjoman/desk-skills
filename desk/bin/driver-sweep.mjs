// What the merge driver's sweep reaches in a repo, as needs-you reads it: which batches it runs a loop
// for, which PRs those record, and which bases its light loop merges.
import { readQueueSeen } from './batch-state.mjs';
import {
  lightLooped,
  listBatches,
  sweepSkip,
} from './batches.mjs';
import * as E from './desk-env.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Why the driver's sweep runs no loop for batch `name` of repo `slug` (null: the standing batch), or null
// where it runs one, as merge-driver-repo.sh judges every batch it lists. A grant that cannot be read is none.
export function batchSkip(slug, name, q, state) {
  let grant = { by: null, why: 'its grant could not be read' };
  try { grant = E.mergeGrant(q, (id) => E.repoPermissionOrUnset(slug, id)); } catch { /* none */ }
  return sweepSkip({ name, state }, q, grant);
}
// Whether a batch of repo `slug` that the driver's sweep runs records PR `pr` among its ticketless_prs. A
// queue that cannot be read records nothing here, so the PR stays the person's rather than hidden.
export function sweptRecords(slug, pr) {
  let batches = [];
  try { batches = listBatches(slug); } catch { return false; }
  return batches.some((b) => {
    let q;
    try { q = readQueueSeen(b.queue); } catch { return false; }
    return (q.ticketless_prs ?? []).some((x) => x?.pr != null && String(x.pr) === String(pr))
      && batchSkip(slug, b.name, q, b.state) == null;
  });
}
// Whether the driver's light loop merges the PRs into `base` (batches.mjs lightLooped). Only a driver that
// runs now, or one the supervisor starts for that base (its last sweep kept it in light-bases), reaches it,
// and neither while a session's own driver holds the standing batch's lock, which a light loop needs.
export function lightLoopRuns(slug, base, home) {
  let batches = [];
  try { batches = listBatches(slug); } catch { return false; }
  if (!lightLooped(base, batches, home)) return false;
  const { state } = batches[0];
  const driver = E.mergeDriverHolder(state, E.REPO_DRIVER_LOCK), standing = E.mergeDriverHolder(state);
  if (standing != null && standing !== driver) return false;
  if (driver != null) return true;
  try { return readFileSync(join(state, 'merge-driver', 'light-bases'), 'utf8').split('\n').includes(base); } catch { return false; }
}
