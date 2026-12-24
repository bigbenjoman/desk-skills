// How desk-q and the desk app name a ticket whose step is not the person's. Its state is still `needs`, as
// nothing moves until someone acts, so a screen that draws the bare state says "needs you" of a step
// another person takes. Every screen that labels one ticket reads it here instead, by the owner the Queue
// lists it under For your information for (needs-you.mjs handedTo).
import { isHeld } from './batch-state.mjs';
import {
  LABEL,
  STATE_SGR,
  groupOf,
  heldAsks,
  outsideOf,
  prRow,
  shownState,
} from './desk-q-model.mjs';
import { handedTo } from './needs-you.mjs';

// Who but the person takes the step of row `x` ({ t, k, pr }) of batch `r`: { who, need }, `need` the Queue's
// words for it, or null where the step is the person's or nobody's.
export const takerOf = (r, x) => (x && groupOf(x.k) === 'needs' ? handedTo(x.b ?? r, x) : null);

// The same for ticket `t` of batch `r`, by name, on lines about it from elsewhere (a ticket held behind it, a
// claim on it, its PR as GitHub has it now), where it needs someone or will once its claim ends. A hold, a
// question on blockers outside the batch and any other state are never handed on (step-owner.mjs
// HANDED_KINDS), so their items are not built: a held one's reads every blocker's, down the whole chain.
export function needsOwner(r, t) {
  const pr = prRow(t);
  if (!pr && (!['parked', 'triaged'].includes(t.state) || (isHeld(t) && !heldAsks(t)) || (outsideOf(t).length && (t.open_questions ?? 0) > 0))) return null;
  return handedTo(r, { t, k: 'needs', ...(pr ? { pr } : {}) })?.who ?? null;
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
