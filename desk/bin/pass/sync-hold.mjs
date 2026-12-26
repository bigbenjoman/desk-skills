// Whether the base sync waits for the base's own open PR into the default branch (a promotion or epic PR),
// as a decision. Merging the default branch into the base pushes a new head, which cancels the PR's test
// run and leaves its review verdict on an older commit, so with the default branch merging more often than
// a run takes, a sync on every pass would keep the PR from ever merging.
//
// The hold is made only on facts read at the PR's head; anything unread syncs as without it, but for the
// branch protection, since the limit bounds a hold that was not needed.
import { mergeTry } from '../base-fix.mjs';
import { reviewGates } from '../fix-tries.mjs';
import { redChecks } from './base-gate.mjs';

// How long after the PR's head was pushed the sync may be held: longer than one full test run, so a run
// that never finishes cannot hold it for good.
export const SYNC_HOLD_MS = 60 * 60_000;

// The base's open PR as the base sync's snapshot holds it, from pass.mjs's read of it ({ pr, state, head,
// checks }): { pr, head, tested, running, red }, or null with none open. `tested` is false where every check
// was skipped, as CI that does not run on a draft leaves them: a new head then cancels nothing. `red` is its
// failed or cancelled §4 Required checks (with none configured, every check but the advisory ones), less its
// review gates: they wait on a review of the head, which a new head only puts off.
export function prAtHead(v, { lists = {}, stateChecks = [] } = {}) {
  if (v?.state !== 'OPEN' || !v.head) return null;
  const checks = v.checks ?? [];
  const only = lists.required?.length ? lists.required : null;
  return { pr: v.pr, head: v.head, tested: checks.some((c) => c.conclusion !== 'skipped'), running: checks.some((c) => c.status !== 'completed'), red: redChecks(checks, { lists, only, aside: reviewGates(stateChecks) }) };
}

// Whether a merge that failed §4 Merged-tree check is on record at `head`, origin's base: the merge itself
// comes in clean, so `merges-clean` cannot see it, and the sync is what checks it again. A recorded
// conflict is not asked after, since `merges-clean` reads whether it is still there.
function checkFailed(q, bf, head) {
  const at = (x) => !!x?.check && x.head === head;
  return (bf?.tries ?? []).some((x) => mergeTry(x) && at(x)) || at(bf?.start) || q.base_sync_stuck?.check_head === head
    || (q.gate?.state === 'failed' && !!q.gate.tree_check && q.gate.sha === head);
}

// The hold on a sync that is due, { pr, head, running, until (ms) }, or null where it goes ahead. `s` is
// the base sync's snapshot (pass/batch-base.mjs) and `bf` its base_fix as the pass has settled it.
// Actions, beside the sync's own `origin-sha`:
//   merges-clean        -> whether origin's default branch merges into origin's base without a conflict, or null unread
//   head-pushed {sha}   -> when origin's base was pushed to sha, in ms, or null unread
//   must-be-current     -> whether the default branch's protection needs a PR up to date with it, or null unread
export function* syncHold(s, bf) {
  const p = s.openPr;
  if (!p?.tested ||p.red.length) return null;
  if (p.head !== (yield { type: 'origin-sha', branch: s.base })) return null;
  if (checkFailed(s.queue, bf, p.head)) return null;
  if ((yield { type: 'merges-clean' }) !== true) return null;
  const pushed = yield { type: 'head-pushed', sha: p.head };
  if (pushed == null || s.now >= pushed + SYNC_HOLD_MS) return null;
  if ((yield { type: 'must-be-current' }) === true) return null;
  return { pr: p.pr, head: p.head, running: p.running, until: pushed + SYNC_HOLD_MS };
}
