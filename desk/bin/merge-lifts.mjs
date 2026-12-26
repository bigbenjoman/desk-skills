// When a merge hold lifts, one key at a time: the one rule the pass lifts merge_after and merge_order keys
// by (pass/parks.mjs decideMergeHolds, decideMergeOrder) and the unblock map reads them with
// (unblock-view.mjs addAfter). Pure: neither asks git or GitHub anything.
import { holdThrough, mergedCurrent, triageGate } from './batch-state.mjs';
import { closedUnlanded } from './desk-q-eta.mjs';

// How merge_after key `k` stands by its ticket's triage record `rec`:
//   open      it holds: not Done in Jira, or the record's blockers were not read
//   unlinked  it lifts: the record no longer lists it
//   done      it lifts: Done, and no gate triage set (triageGate)
//   landing   a gate triage set, Done: it lifts once its code is on the batch's base, or it is another repo's
//   closed    a gate triage set, Done under a resolution that ships nothing (closedUnlanded): it holds until
//             its link is removed
export function mergeAfterState(k, rec, { stepLabels = [], inputLabels = [] } = {}) {
  if (!Array.isArray(rec?.blockers)) return 'open';
  const mine = rec.blockers.filter((b) => b?.key === k), done = mine.filter((b) => b.category === 'done');
  if (!mine.length) return 'unlinked';
  if (!done.length) return 'open';
  if (done.some((b) => !triageGate(b, rec, stepLabels, inputLabels))) return 'done';
  return done.some((b) => !closedUnlanded(b)) ? 'landing' : 'closed';
}

// Why merge_order key `k` lifts, of its batch's `tickets`, or null while it holds: `merged`, its current PR
// has (merged_at keeps a ticket's first merge, and one requeued since has not merged its current PR);
// `no-pr`, done with none, which lands nothing to merge after; `gone`, no longer in the batch. One done by
// another ticket's PR (done_by) lands with that PR, whose merge is its merged_at.
export function mergeOrderLift(tickets, k) {
  if (!tickets[k]) return 'gone';
  if (mergedCurrent(tickets, k)) return 'merged';
  return !tickets[k].done_by && holdThrough(tickets, k) ? 'no-pr' : null;
}
