// How desk-q and the desk app name a ticket whose step is not the person's. Its state is still `needs`, as
// nothing moves until someone acts, so a screen that draws the bare state says "needs you" of a step
// another person takes. Every screen that labels one ticket reads it here instead, by the owner the Queue
// lists it under For your information for (needs-you.mjs handedTo).
import { isHeld, unfinishedPark } from './batch-state.mjs';
import {
  LABEL,
  STATE_SGR,
  groupOf,
  heldAsks,
  heldDraft,
  outsideOf,
  prRow,
  prWhy,
  shownState,
  stalledHandoff,
  worktreeBusy,
} from './desk-q-model.mjs';
import { requeueStage } from './handoff.mjs';
import { workerSaidDone } from './harvest.mjs';
import { handedTo, itemOf, mergeStalls } from './needs-you.mjs';
import { ownerItems } from './needs-you-promotion.mjs';
import { itemTaker } from './step-owner.mjs';
import { batchItem } from './unblock-asks.mjs';

// Who but the person takes the step of row `x` ({ t, k, pr }) of batch `r`: { who, need }, `need` the Queue's
// words for it, or null where the step is the person's or nobody's.
export const takerOf = (r, x) => (x && groupOf(x.k) === 'needs' ? handedTo(x.b ?? r, x) : null);

// Why no pass respawns ticket `t`'s handoff, with no question open on it: { text, requeue }
// (desk-q-model.mjs stalledHandoff), or null. A pass gives `r` with no holdContext, so its log is read here.
function stalledOf(r, t) {
  if ((t.open_questions ?? 0) > 0) return null;
  return stalledHandoff(t, r.ctx ?? { printedDone: (key) => !!r.stateDir && workerSaidDone(r.stateDir, key) === true });
}
// That ticket's needs-you item, or null. Its kind is not one step-owner.mjs hands on: a requeue is a command on
// the person's own queue, and which of two linked tickets comes first is asked by their link's item.
export function stalledItem(r, t) {
  const s = stalledOf(r, t);
  if (!s) return null;
  return { kind: 'handoff', need: s.text, actions: [s.requeue
    ? ['requeue', `no pass starts it again by itself; requeue sends it to a new worker at Stage ${requeueStage(t)?.stage ?? '?'}`]
    : ['done', "once its link's own item is settled, the next pass can start it, and drops this item"], ['not-now']] };
}

// Whether what ticket `t` of batch `r` waits on is the person's whoever it is assigned to, as its needs-you item's
// kind is none of step-owner.mjs HANDED_KINDS: a draft they put back, a worker that stopped, a handoff no pass
// respawns, a ticket never admitted, a worktree in use, a hold, and a question on blockers outside the batch. So is a
// park on a triage that did not finish, which only a drop from their queue settles.
export const personsOwn = (r, t) => (prRow(t) ? heldDraft(t) : ['failed', 'queued'].includes(t.state) || !!worktreeBusy(t) || unfinishedPark(t) || (isHeld(t) && !heldAsks(t))
  || !!stalledOf(r, t) || (outsideOf(t).length > 0 && (t.open_questions ?? 0) > 0));

// Who but the person takes ticket `t` of batch `r`, by name, or null, on lines about it from elsewhere (a ticket held behind it, a
// claim on it, its PR as GitHub has it now), where it needs someone or will once its claim ends. One that is
// the person's own builds no item: a held one's reads every blocker's, down the whole chain.
export function needsOwner(r, t) {
  const pr = prRow(t);
  if (personsOwn(r, t) || !(pr || ['parked', 'triaged'].includes(t.state))) return null;
  return handedTo(r, { t, k: 'needs', ...(pr ? { pr } : {}) })?.who ?? null;
}

// Who but the person takes open PR `pr` of batch `r`, by name, or null, for the unblock map: read from the item
// needs-you lists for it, so the map and the list of asks name one person. That is the item of ticket `t`, whose PR
// it is, else its merge stall's, or, for the batch's own PR, its owner's. An ask of code `act` that is its batch's
// or repo's item (unblock-asks.mjs batchItem) is none of those, and is the person's.
export function prTaker(r, pr, t = null, act = null) {
  try {
    if (t && prWhy(r, t)) return itemTaker(itemOf(r, { t, k: 'needs', pr: true }));
    if (batchItem(act)) return null;
    return itemTaker([...mergeStalls([r]), ...ownerItems(r)].find(({ item }) => [item.pr, item.promotionOwner].some((n) => Number(n) === Number(pr)))?.item);
  } catch { return null; }
}
// The same for the park or open question of ticket `t` of batch `r`.
export function ticketTaker(r, t) {
  if (personsOwn(r, t) || !['parked', 'triaged'].includes(t.state)) return null;
  try { return itemTaker(itemOf(r, { t, k: 'needs' })); } catch { return null; }
}

export const waitingOn = (who) => `waiting on ${who}`;

// Row `x` as a screen draws its state: { k, label, sgr, who }, `k` the key its colour and key line go by. One
// whose step is someone else's reads as waiting, on them by name.
export function stateAs(r, x) {
  const who = takerOf(r, x)?.who ?? null, k = who ? 'waiting' : x.k;
  return { k, label: who ? `${LABEL.waiting[0]} ${waitingOn(who)}` : LABEL[k], sgr: STATE_SGR[k] ?? null, who };
}

// Ticket `key` of batch `r`, drawn as its row is; one with no row (a done ticket) by its state alone.
export function ticketAs(r, key) {
  const t = r.q.tickets[key];
  return stateAs(r, [...(r.rows ?? []), ...(r.prs ?? [])].find((x) => x.t.key === key) ?? { t, k: shownState(r.q, t, r.ctx) });
}

// A STATE column wide enough for `states` (stateAs's), never under `least`; on a screen `width` wide, at most
// a quarter of it, where a longer name is cut.
export const stateWidth = (states, width, least) => Math.min(width == null ? Infinity : Math.max(least, Math.floor(width / 4)),
  Math.max(least, ...states.map((s) => s.label.length + 2)));
