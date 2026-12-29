// What an open PR waits on before it can merge, for the unblock map (unblock-view.mjs): the person's ask, or
// desk's own step. The map offers a merge only where both answers here are "nothing", so whatever the queue
// records against a PR, a note this code has never seen included, is never read as desk's to merge.
//
// Everything here is read from what the merge driver, the pass and desk-q already recorded or worded. What
// the driver holds a PR for in its log alone, or has not looked at yet, no reader of the queue can see.
import * as E from './desk-env.mjs';
import { prStatusOf } from './batch-state.mjs';
import { NOBODY, prNeed } from './desk-q-model.mjs';
import { RED_NOTE, mergeNote, noteOf, promotionNote, promotionSeat } from './desk-q-merge-holds.mjs';
import { approvalOnly } from './feedback-options.mjs';
import { mergeCommand } from './gate.mjs';
import { epicReviewItems, ownerItems, ownerNext, promotionItems } from './needs-you-promotion.mjs';
import { stallOf } from './pass/merge-stall.mjs';
import { REVIEW_STEP, UNDRAFT_STEP, draftStep, epicKept, mergeIsNext } from './promotion-owner.mjs';
import { stepAct } from './step-acts.mjs';
import { approvalAsk } from './step-owner.mjs';

// The words before the PR, by what the person does to it (step-acts.mjs).
const VERBS = {
  merge: 'merge',
  approve: 'approve',
  hold: 'approve and merge by hand',
  undraft: 'undraft',
  conflict: 'resolve the conflict on',
  checks: 'fix or re-run the checks on',
  feedback: 'answer the review feedback on',
  review: 'review',
  settle: 'settle the review of',
  push: 'push a new commit to',
  update: 'update the branch of',
  designs: 'take the design files out of',
  tree: 'fix the merged-tree check of',
  shots: 'put in the screenshots of',
  spine: 'approve the specs of',
  setup: 'set the config row that holds',
};
// How the person merges PR #`n` of repo `slug`: by the one command that refuses while Codex has not read its head,
// as GitHub's own button never asks. A batch's own PR takes a merge commit (`method`).
export const byCommand = (n, { slug, method = null }) => `, pinned to its head (${mergeCommand(n, E.ghRepoOfSlug(slug), { method })})`;
// The acts that end in the person's merge. `by` ({ slug, method }) is how they make it, null only for desk's own.
const MERGES = ['merge', 'hold'];
const does = (act, label, why = null, by = null) => ({ action: `${VERBS[act]} ${label}${by && MERGES.includes(act) ? byCommand(label.replace(/^.*#/, ''), by) : ''}${why ? `: ${why}` : ''}`, ...stepAct(act) });
export const mergeAsk = (label, by = null) => does('merge', label, null, by);
// The ask of a record that carries code `act`. One with no code known here (written before records carried
// one, or a note nobody has named) is a step of its own, in the record's words.
const byAct = (act, label, words, why, by) => (Object.hasOwn(VERBS, act ?? '') ? does(act, label, why, by)
  : { action: `settle ${label}${words ? `: ${words}` : ''}`, ...stepAct('look', label) });
const find = (label, next) => ({ action: `find what holds ${label}: ${next}`, ...stepAct('look', label) });
const onBase = (act, label, base) => ({ action: `${act === 'sync' ? 'sync' : 'add'} ${base ?? 'its base'} ${act === 'sync' ? 'for' : 'to the CI trigger of'} ${label}`, ...stepAct(act, base ?? 'one base') });
const allowPush = (base, label) => ({ action: `allow the push of ${base} that ${label} waits on`, ...stepAct('base-push', base) });
// A hold's note also says why the PR still owes a Codex read (`seat`), where it does.
const byNote = (label, note, by, seat = null) => { const n = noteOf(note); return byAct(n.act, label, n.text, seat && n.act === 'hold' ? `${n.text}; ${seat}` : n.text, by); };

// What open PR `label` of ticket `t` in repo `slug` asks of the person, by desk-q's reason for it
// (desk-q-model.mjs prWhy): { action, act, together }. A PR put off has no reason, and is a step of its own.
export function prAsk(label, t, why, slug) {
  const by = { slug };
  // Held only by a missing approval, whichever way desk-q came to it.
  const approval = why && t ? approvalAsk(t, why) : null;
  if (approval && !approval.left.length) return does('approve', label);
  const u = why?.undraft, s = why?.stuck;
  switch (why?.code) {
    case 'seat': return does('review', label, why.seat);
    case 'green': case 'running': return why.seat ? does('review', label, why.seat) : mergeAsk(label, by);
    case 'approval': return does('approve', label);
    case 'hold': return does('hold', label, why.seat ?? null, by);
    case 'held': case 'skipped': return does('undraft', label);
    case 'draft': if (!u) return does('review', label);
      return u.act === 'trigger' ? onBase('trigger', label, prStatusOf(t)?.base) : byAct(u.act, label, u.action || u.why, null, by);
    case 'spine': return does('spine', label);
    case 'conflict': return does('conflict', label);
    // Its feedback only an approval's own words, the check that reads them is what is left to re-run.
    case 'stuck': return byAct(s.checks.length || approvalOnly(t, s.why) ? 'checks' : s.act, label, s.why, null, by);
    case 'red': case 'gate': return does('checks', label);
    case 'feedback': return does('feedback', label);
    case 'merge-ref': return does('push', label);
    case 'blocked': return byNote(label, why.text, by);
    case 'trigger': return onBase('trigger', label, why.base);
    case 'behind': return onBase('sync', label, why.base);
    default: return byAct(null, label);
  }
}

// The needs-you item of its batch or repo that a PR's ask of code `act` is, by that item's key, where it is not
// the PR's own, else null.
const BATCH_ITEM = { 'base-push': 'base-push', sync: 'base-sync', reviewer: 'reviewer', 'outage-hold': 'outage-hold' };
export const batchItem = (act) => BATCH_ITEM[String(act ?? '').split(':')[0]] ?? null;

// What open PR `label` of batch `b` waits on that no edge of the graph says, or null where only the merge is
// left: { by: 'person' | 'desk', action, act?, together? }. `t` is its ticket, null for the batch's own PR.
export function prWaits(b, t, label) {
  return t ? ticketWaits(b, t, label) : ownWaits(b, label);
}

const desk = (label, what) => ({ by: 'desk', action: `clear ${label} (${what})` });
const person = (ask) => ({ by: 'person', ...ask });
const SEAT_REVIEW = 'a review with a Codex seat';
const UNCONFIRMED ='whether its merge went through', unconfirmed = (note) => noteOf(note)?.act === 'confirm';

function ticketWaits(b, t, label) {
  const ps = prStatusOf(t);
  // Not finished, or its PR not read since it was: what holds the PR is not known yet, so never "nothing".
  if (!ps) return desk(label, 'its status is not read yet');
  const m = prNeed(b.q, t, b.ctx ?? NOBODY, null);
  switch (m.on) {
    case 'reviewer': return person({ action: `fix the reviewer check that holds ${label}`, ...stepAct('reviewer') });
    case 'outage': return person({ action: `settle the outage of ${m.login}, whose review ${label} waits on`, ...stepAct('outage', m.login) });
    case 'outage-hold': return person({ action: `let desk re-run the checks an outage holds ${label} on`, ...stepAct('outage-hold') });
    case 'base-push': return person(allowPush(m.base, label));
    case 'feedback': return desk(label, 'review feedback');
    case 'shadow': return desk(label, 'shadow review');
    case 'seat': return desk(label, SEAT_REVIEW);
    case 'first-pr': return desk(label, `held in draft until ${m.first} merges`);
    default:
  }
  // A review round no try is due for until the PR changes: nothing of desk's moves it.
  if (m.k === 'waiting') return person({ action: `change or review ${label}, as no review try is due until it changes`, ...stepAct('change') });
  if (unconfirmed(mergeNote(t))) return desk(label, UNCONFIRMED);
  return t.tree_check?.head && t.tree_check.head === ps.head ? desk(label, 'merged-tree check') : null;
}

// The batch's own epic or promotion PR, once every child is through. The person's asks are needs-you's own
// (needs-you-promotion.mjs), and the driver's note as the pass tells it (pass/promotion-pr.mjs), which reads
// none on a draft: the driver clears one only out of draft.
function ownWaits(b, label) {
  const { q } = b, p = q?.promotion ?? {}, r = { q, slug: b.repo }, by = { slug: b.repo, method: 'merge' }, seat = promotionSeat(p);
  if (epicReviewItems(r).length) return person(does('settle', label, p.review_stuck.why));
  if (promotionItems(r).length) return person(does('checks', label, p.red.why));
  const o = p.owner?.pr === p.pr ? p.owner : null, draft = draftStep(o?.next), merges = !!o && mergeIsNext(o);
  // A red check's note is over once the driver reads the PR green, before its next look clears the note.
  const noted = promotionNote(p), note = draft || (merges && RED_NOTE.test(noted ?? '')) ? null : noted;
  if (note) return unconfirmed(note) ? desk(label, UNCONFIRMED) : person(byNote(label, note, by, seat));
  // Its gaps accepted, or a fresh review granted, one more review try is desk's (epicAcceptCall, epicFreshCall).
  if (p.review_stuck?.pr != null && p.review_stuck.pr === p.pr) return desk(label, 'one more review try');
  if (!draft && seat) return desk(label, SEAT_REVIEW);
  // With no owner recorded (the row off, or no look yet) it is still the draft it was opened as, unless the
  // pass took it out.
  if ((draft || (!o && !p.ready_by_pass)) && q.feature !== true && !q.base_fix?.running) {
    const theirs = keptInDraft(b);
    if (theirs) return person(does(theirs.act, label, seat ? `${theirs.why}; ${seat}` : theirs.why, by));
    if (!o && !mayUndraft(b.repo)) return person(does('undraft', label, `once ${REVIEW_STEP}`));
  }
  const base = q.base_push_ask && q.approved?.base_push !== true ? person(allowPush(q.base, label)) : q.base_sync_stuck ? person(onBase('sync', label, q.base)) : null;
  if (!o && base) return base;
  if (!o || merges) return ownerItems(r).length ? person(find(label, ownerNext(r, o))) : null;
  // Out of draft only where §3 lets desk take it there; a review try still running is desk's.
  if ((o.next === UNDRAFT_STEP || (o.next === REVIEW_STEP && !q.base_fix?.running)) && !mayUndraft(b.repo)) return person(does('undraft', label, o.next === REVIEW_STEP ? `once ${REVIEW_STEP}` : null));
  if (base) return base;
  return ownerItems(r).length ? person(find(label, o.next)) : desk(label, o.next);
}
// Why the pass keeps batch `b`'s epic PR in draft for the person, whatever its review says
// (promotion-owner.mjs epicKept), as { act, why }, or null.
function keptInDraft({ q, repo }) {
  let by = null;
  try { by = E.mergeGrant(q, (id) => E.repoPermissionOrUnset(repo, id)).by; } catch { /* unread, no driver is known to merge it */ }
  const kept = epicKept(q.tickets, q.promotion?.since, by != null);
  return kept && (kept.holds.length ? { act: 'hold', why: kept.holds.join('; ') } : { act: 'merge', why: 'no merge driver merges it' });
}
// PR `pr` of batch `b` recorded as a merge stall: clean and green, and desk gave up on the driver merging it.
export function stallWaits(b, pr, label) {
  const m = Object.values(b?.q?.tickets ?? {}).map(stallOf).find((x) => x && Number(x.pr) === Number(pr));
  return m ? person(does('merge', label, m.why, { slug: b.repo })) : null;
}
const mayUndraft = (repo) => { try { return E.repoClassPerm(repo, 'undraft') === 'yes'; } catch { return false; } };
