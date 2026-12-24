// What an open PR waits on before it can merge, for the unblock map (unblock-view.mjs): the person's ask, or
// desk's own step. The map offers a merge only where both answers here are "nothing", so whatever the queue
// records against a PR, a note this code has never seen included, is never read as desk's to merge.
//
// Everything here is read from what the merge driver, the pass and desk-q already recorded or worded. What
// the driver holds a PR for in its log alone, or has not looked at yet, no reader of the queue can see.
import * as E from './desk-env.mjs';
import { prStatusOf } from './batch-state.mjs';
import { NOBODY, conflictRecord, prNeed } from './desk-q-model.mjs';
import { noteOf } from './desk-q-merge-holds.mjs';
import { approvalOnly } from './feedback-options.mjs';
import { PERSON_GAPS } from './fix-tries.mjs';
import { epicReviewItems, ownerItems, promotionItems } from './needs-you-promotion.mjs';
import { approvalAsk } from './needs-you.mjs';
import { REVIEW_STEP, UNDRAFT_STEP, draftStep, mergeIsNext } from './promotion-owner.mjs';

// Each thing a person does to a PR: [the words before the PR, the action two such PRs share]. The shared
// action is chosen by what is done, never by which reason, check or record asked for it.
const DOES = {
  merge: ['merge', 'one round of merges'],
  approve: ['approve', 'one round of PR approvals'],
  hold: ['settle the merge hold of', 'one round of merge holds'],
  undraft: ['undraft', 'one round of undrafts'],
  conflict: ['resolve the conflict on', 'one round of merge conflicts'],
  checks: ['fix or re-run the checks on', 'one round of failing checks'],
  feedback: ['answer the review feedback on', 'one round of review feedback'],
  review: ['review', 'one round of PR reviews'],
  settle: ['settle the review of', 'one round of reviews to settle'],
  push: ['push a new commit to', 'one round of fresh merge refs'],
  update: ['update the branch of', 'one round of branches to update'],
  designs: ['take the design files out of', 'one round of design files to take out'],
  tree: ['fix the merged-tree check of', 'one round of merged-tree checks'],
};
const does = (act, label, why = null) => ({ action: `${DOES[act][0]} ${label}${why ? `: ${why}` : ''}`, together: DOES[act][1] });
export const mergeAsk = (label) => does('merge', label);
// An ask no act names: PRs whose words are the same, but for their own number and commit, share it.
const byWords = (label, words) => ({ action: `settle ${label}${words ? `: ${words}` : ''}`,
  together: words ? `one round of PRs to settle (${words.replace(/#\d+/g, 'the PR').replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g, 'its head')})` : null });
const onBase = (label, base, verb, what) => ({ action: `${verb} ${base ?? 'its base'} ${what} ${label}`, together: `one round of PRs on ${base ?? 'one base'} (${verb} it ${what} each)` });
const byNote = (label, note) => { const n = noteOf(note); return DOES[n.act] && n.act !== 'settle' ? does(n.act, label, n.text) : byWords(label, n.text); };

// What a draft's undraft record (undraft.mjs undraftCall) asks, by its `action`.
const DRAFT_ACTS = [
  [/^undraft #\d+$/, 'undraft'], [/^review #\d+/, 'review'], [/^settle the findings/, 'settle'], [/^push a new commit to #\d+/, 'push'],
  [/^(?:fix or re-run the checks on #|re-run .+ on #\d+|fix "?[^`].* on #\d+|list .+ under §4 Advisory checks)/, 'checks'],
];
function draftAsk(label, u, base) {
  if (!u) return does('review', label);
  if (conflictRecord(u)) return does('conflict', label);
  const words = String(u.action ?? '');
  if (/^add .+ to the pull_request branches/.test(words)) return onBase(label, base, 'add', 'to the CI trigger of');
  const act = DRAFT_ACTS.find(([re]) => re.test(words))?.[1];
  return act ? does(act, label) : byWords(label, words || u.why);
}
// What a PR out of tries asks, by why it is stuck (fix-tries.mjs).
function stuckAsk(label, t, stuck) {
  const why = String(stuck.why ?? '');
  if (stuck.checks.length || /^still red/.test(why) || approvalOnly(t, why)) return does('checks', label);
  if (/^review feedback still open/.test(why)) return does('feedback', label);
  if (/^no review verdict/.test(why)) return does('review', label);
  if (/^review not clean/.test(why) || why.startsWith(PERSON_GAPS)) return does('settle', label);
  return /\bstill in conflict\b/.test(why) ? does('conflict', label) : byWords(label, why);
}

// What open PR `label` of ticket `t` asks of the person, by desk-q's reason for it (desk-q-model.mjs prWhy):
// { action, together }. A PR put off has no reason, and is a step of its own.
export function prAsk(label, t, why) {
  // Held only by a missing approval, whichever way desk-q came to it.
  const approval = why && t ? approvalAsk(t, why) : null;
  if (approval && !approval.left.length) return does('approve', label);
  switch (why?.code) {
    case 'green': case 'running': return does('merge', label);
    case 'approval': return does('approve', label);
    case 'hold': return does('hold', label);
    case 'held': case 'skipped': return does('undraft', label);
    case 'draft': return draftAsk(label, why.undraft, prStatusOf(t)?.base);
    case 'conflict': return does('conflict', label);
    case 'stuck': return stuckAsk(label, t, why.stuck);
    case 'red': case 'gate': return does('checks', label);
    case 'feedback': return does('feedback', label);
    case 'merge-ref': return does('push', label);
    case 'blocked': return byNote(label, why.text);
    case 'trigger': return onBase(label, why.base, 'add', 'to the CI trigger of');
    case 'behind': return onBase(label, why.base, 'sync', 'for');
    default: return { action: `settle ${label}`, together: null };
  }
}

// What open PR `label` of batch `b` waits on that no edge of the graph says, or null where only the merge is
// left: { by: 'person' | 'desk', action, together? }. `t` is its ticket, null for the batch's own PR.
export function prWaits(b, t, label) {
  return t ? ticketWaits(b, t, label) : ownWaits(b, label);
}

const desk = (label, what) => ({ by: 'desk', action: `clear ${label} (${what})` });
const person = (ask) => ({ by: 'person', ...ask });
const UNCONFIRMED = 'whether its merge went through', unconfirmed = (note) => noteOf(note)?.act === 'confirm';

function ticketWaits(b, t, label) {
  const m = prNeed(b.q, t, b.ctx ?? NOBODY, null), ps = prStatusOf(t);
  switch (m.on) {
    case 'reviewer': return person({ action: `fix the reviewer check that holds ${label}`, together: 'one fix of the reviewer check' });
    case 'outage': return person({ action: `settle the outage of ${m.login}, whose review ${label} waits on`, together: `one outage of ${m.login} to settle` });
    case 'base-push': return person({ action: `allow the push of ${m.base} that ${label} waits on`, together: `one push of ${m.base} to allow` });
    case 'feedback': return desk(label, 'review feedback');
    case 'shadow': return desk(label, 'shadow review');
    default:
  }
  // A review round no try is due for until the PR changes: nothing of desk's moves it.
  if (m.k === 'waiting') return person({ action: `change or review ${label}, as no review try is due until it changes`, together: 'one round of PRs to change' });
  if (unconfirmed(t.merge_blocked)) return desk(label, UNCONFIRMED);
  return t.tree_check?.head && t.tree_check.head === ps?.head ? desk(label, 'merged-tree check') : null;
}

// The batch's own epic or promotion PR, once every child is through. The person's asks are needs-you's own
// (needs-you-promotion.mjs), and the driver's note as the pass tells it (pass/promotion-pr.mjs), which reads
// none on a draft: the driver clears one only out of draft.
function ownWaits(b, label) {
  const { q } = b, p = q?.promotion ?? {}, r = { q };
  if (epicReviewItems(r).length) return person(does('settle', label, p.review_stuck.why));
  if (promotionItems(r).length) return person(does('checks', label, p.red.why));
  const o = p.owner?.pr === p.pr ? p.owner : null, draft = draftStep(o?.next);
  if (p.merge_blocked && !draft) return unconfirmed(p.merge_blocked) ? desk(label, UNCONFIRMED) : person(byNote(label, p.merge_blocked));
  // Its gaps accepted, one more review try is desk's (epicAcceptCall).
  if (p.review_stuck?.pr != null && p.review_stuck.pr === p.pr) return desk(label, 'one more review try');
  if (!o || mergeIsNext(o)) return ownerItems(r).length ? person({ action: `find what holds ${label}: ${o.next}`, together: null }) : null;
  // Out of draft only where §3 lets desk take it there; a review try still running is desk's.
  if ((o.next === UNDRAFT_STEP || (o.next === REVIEW_STEP && !q.base_fix?.running)) && !mayUndraft(b.repo)) return person(does('undraft', label, o.next === REVIEW_STEP ? `once ${REVIEW_STEP}` : null));
  if (q.base_sync_stuck || (q.base_push_ask && q.approved?.base_push !== true)) return person(onBase(label, q.base, 'sync', 'for'));
  return ownerItems(r).length ? person({ action: `find what holds ${label}: ${o.next}`, together: null }) : desk(label, o.next);
}
const mayUndraft = (repo) => { try { return E.repoClassPerm(repo, 'undraft') === 'yes'; } catch { return false; } };
