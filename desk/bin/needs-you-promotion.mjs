// The needs-you items of a batch's promotion or epic PR, for needs-you.mjs: a red promotion PR
// (promotionItems), an epic PR out of review tries (epicReviewItems) and one its owner has not moved
// (ownerItems), and when a batch child's code is out (outAt, which needs-you.mjs exports as its own).
import { heldOnBase } from './base-fix.mjs';
import { epicBatch, heldInRepo, promotedAt } from './batch-state.mjs';
import { andList, ghRepoOf, timeOf } from './desk-q-model.mjs';
import { mergeCommand } from './gate.mjs';
import { followOnPending } from './harvest.mjs';
import { plainWords } from './needs-you-shared.mjs';
import { stopWords } from './needs-you-unblock.mjs';
import { ownerWords, staleOwner } from './promotion-owner.mjs';
import * as SO from './step-owner.mjs';

// A child of a feature or epic batch merged into the base, not the default branch: its code is out once
// a promotion PR merged after it, as the pass records each (promotion.merged, merged_at, since) or the
// archive check stamps it on the ticket before archiving the batch (promoted_at, batch.mjs). Null until
// then. A batch with a base desk opens no promotion PR for, and a ticket carried in from an earlier
// batch, are judged by the ticket's own merge.
export const viaBase = (q, t) => !t.promoted_at && (q?.feature === true || epicBatch(q)) && !!q.base && !('carried_from' in t);
export function outAt(q, t) {
  if (t.promoted_at) return t.promoted_at;
  return viaBase(q, t) ? promotedAt(q, t) : t.merged_at;
}

// ---- a feature batch's red promotion PR (pass.mjs promotion.red) ---------------------------------
// A promotion PR still red once its check tries are spent is one `pr` item, `promotion:<n>`, naming the
// checks it fails and what desk tried. The follow steps of every child merged into the base since the
// last promotion wait on it reaching the default branch: outAt holds their follow items off the list
// until it merges, so this item names them and ranks above any follow item, by their count. It names too the
// children's PRs held on a check it fails (base-fix.mjs heldOnBase), which are no items of their own. done
// records nothing: the next pass reads the PR again and clears it once it is not red.
export const PROMOTION = 'promotion:';
export function promotionItems(r) {
  const p = r.q?.promotion, red = p?.red;
  if (!red || red.pr == null || red.pr !== p.pr || p.merged_at) return [];
  const follows = Object.values(r.q.tickets ?? {}).filter((t) => followOnPending(t) && t.merged_at && !outAt(r.q, t)).map((t) => t.key);
  const base = r.q.base ?? 'the base';
  const checks = Array.isArray(red.checks) ? red.checks : [];
  // `why` (base-fix.mjs promotionChecksCall) says how many check tries desk made and how the last ended.
  const why = plainWords(red.why ?? `still red after ${Number(red.tried) || 0} check tries`);
  const what = /^still /.test(why) ? `it is ${why}` : why;
  const held = Object.values(r.q.tickets ?? {}).filter((t) => heldOnBase(t).some((n) => checks.includes(n)));
  const holds = held.length ? `. It holds ${andList(held.map((t) => `#${t.result.pr} (${t.key})`))}, which the pass updates from ${base} once ${base} passes` : '';
  const waits = follows.length ? `. The follow steps of ${andList(follows)} wait on it reaching the default branch` : '';
  return [{ r, t: { key: `${PROMOTION}${red.pr}` }, behind: follows.length + held.length,
    item: { kind: 'pr', promotion: red.pr, head: red.head ?? '', checks,
      need: `promotion PR #${red.pr} (${base} into the default branch) is red, failing ${andList(checks)}; ${what}, so no more workers go to it. Fix what fails on ${base} and push it, then say done; merging it stays yours, pinned to its head (${mergeCommand(red.pr, ghRepoOf(r))})${holds}${waits}`,
      actions: [['done', 'once it is fixed on the base, the next pass reads its checks again and this item goes while they pass'], ['not-now']],
      since: timeOf(red.since) } }];
}

// ---- an epic PR out of review tries (pass/promotion-pr.mjs, promotion.review_stuck) -----------------
// An epic PR with no clean review once its review tries are spent, in draft or `ready`, is one `pr` item,
// `epic-review:<n>`, naming the tickets held behind the epic key in any of the repo's batches
// (heldInRepo), or that it holds none, and ranked by them. It goes once the pass records
// the person's comment accepting the gaps its review lists (`accepted`) or the unblock pass grants it one
// fresh review (`fresh`), the PR merges, or the record is cleared. done records nothing: the next pass reads the PR and its comments again.
export const EPIC_REVIEW = 'epic-review:';
// What a PR out of review tries holds, by key: the held tickets waiting behind `key`, or none.
export const holdsLine = (keys, key) => (keys.length ? `It holds ${keys.length} ticket${keys.length === 1 ? '' : 's'} behind ${key}: ${andList(keys)}.` : `It holds no tickets behind ${key}.`);
export function epicReviewItems(r) {
  const p = r.q?.promotion, st = p?.review_stuck;
  if (!epicBatch(r.q) || !st || st.pr == null || st.pr !== p.pr || p.merged_at || st.accepted || st.fresh) return [];
  const holds = heldInRepo(r.q, r.q.epic);
  const base = r.q.base ?? 'the base';
  return [{ r, t: { key: `${EPIC_REVIEW}${st.pr}` }, behind: holds.length,
    item: { kind: 'pr', epicReview: st.pr, head: st.head ?? '', holds,
      need: `epic PR #${st.pr} (${base} into the default branch) ${st.ready ? 'is out of draft, but not to be merged yet' : 'stays in draft'}: ${plainWords(st.why ?? `no clean review after ${Number(st.tried) || 0} review tries`)}, so desk sends it no more review tries. ${holdsLine(holds, r.q.epic)}${p.unblock_stop?.pr === st.pr ? ` ${stopWords(p.unblock_stop)}` : ''} Review it yourself, fix it on ${base}, or post a clean review at its head; a comment from you accepting the gaps its review lists starts one more review try at the next pass. Then say done`,
      actions: [['done', 'once a clean review stands at its head, or you have accepted its gaps on the PR, the next pass reads it again and this item goes'], ['not-now']],
      since: timeOf(st.since) } }];
}

// ---- a promotion PR its owner has not moved (promotion-owner.mjs, promotion.owner) ------------------
// The merge driver records one owner and next step for the batch's open promotion or epic PR. One whose
// step is the owner's to take and has not moved (owner, step and head unchanged) for OWNER_STALE_H hours,
// under §3b "Promotion owner" on, is one `pr` item, `promotion-owner:<n>`, naming the owner and the
// step. done records nothing: the item goes once the driver records the state moving. A PR that already
// has a `promotion:<n>` item (red, its check tries spent) or an `epic-review:<n>` one gets no second one,
// and an epic PR whose gaps the person accepted gets none until the review try that starts has ended. One
// held by an approval the person cannot give, as their account opened it, is the reviewers' once they are
// asked, and until then the person's to ask them (step-owner.mjs batchPrStep).
export const PROMOTION_OWNER = 'promotion-owner:';
// The acceptance, or the grant of a fresh review, is on promotion.review_stuck until the try starts, then on
// the running base_fix try.
function acceptanceTry(q) {
  const p = q.promotion, st = p.review_stuck, bf = q.base_fix;
  const live = bf?.running ? bf.tries?.at(-1) : null;
  return (st?.pr === p.pr && !!(st.accepted || st.fresh)) || (live?.kind === 'review' && live.pr === p.pr && !!(live.accepted || live.fresh));
}
// Owner record `o`'s next step: where a person makes the merge, with the command that refuses while Codex has
// not read its head.
export const ownerNext = (r, o) => (/^a person merges it\b/.test(o.next) ? `${o.next}, pinned to its head (${mergeCommand(o.pr, ghRepoOf(r), { head: o.head ?? undefined, method: 'merge' })})` : o.next);
export function ownerItems(r) {
  const o = staleOwner(r.q);
  if (!o || promotionItems(r).length || epicReviewItems(r).length || acceptanceTry(r.q)) return [];
  const base = r.q.base ?? 'the base', s = SO.batchPrStep(r.slug, r.q);
  const next = s?.sent ? '' : ` ${s ? `${s.said} Then` : 'Take that step, or find what holds it, then'} say done`;
  return [{ r, t: { key: `${PROMOTION_OWNER}${o.pr}` }, behind: 0,
    item: SO.handItem({ kind: 'pr', promotionOwner: o.pr, head: o.head ?? '', owner: o.owner, next: o.next,
      need: `promotion PR #${o.pr} (${base} into the default branch) has not moved for ${o.hours} hours. Its owner is ${ownerWords(o.owner)}, and its next step is: ${ownerNext(r, o)}.${next}`,
      actions: [['done', 'once its state moves, the merge driver records it and this item goes'], ['not-now']],
      since: timeOf(o.since) }, s?.sent ? { name: s.who, said: s.said } : null) }];
}
