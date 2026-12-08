// A ticket triage found mostly covered by code the repo already has (batch-state.mjs mostlyCovered):
// what refuses it, and the one needs-you question it puts to the person. Shared by every route that
// admits a ticket: intake.mjs (/desk-admit, standing intake, a feature batch's join), queue.mjs admit
// (admitInto, which epic-plan.mjs's children take) and plan-batch.mjs's seeding, so none lets a mostly
// covered ticket through to a worker.
import { addAsk, answeredAsks, readAsks, removeAsk } from './asks.mjs';
import { COVERED_CHOICES, coveredAskPrefix, coveredWhy, mostlyCovered } from './batch-state.mjs';
import { repoStateOf } from './desk-env.mjs';

// The finding a ticket is refused on, or null: none covers half its targets, or the person answered its
// needs-you question with `build`. `state` is any state folder of the repo, a named batch's included:
// the asks are the repo's one file in its standing folder (asks.mjs), wherever the ticket is admitted.
export function coveredRefusal(r, state) {
  const over = mostlyCovered(r);
  if (!over) return null;
  const prefix = coveredAskPrefix(r.ticket);
  return answeredAsks(repoStateOf(state)).some((a) => String(a.text ?? '').startsWith(prefix) && a.chose === 'build') ? null : over;
}

// The one needs-you question for a refused ticket that is already covered, replacing any it asked before
// with another share: build it anyway, narrow it to the uncovered part, or drop it. -> { added }
export function askCovered(at, key, over, now = Date.now()) {
  const state = repoStateOf(at);
  const prefix = coveredAskPrefix(key);
  const text = `${prefix} by ${over.path}: ${over.share}. Build it anyway (then /desk-admit ${key} again admits it), narrow it to the part not covered (answer narrow, then edit the ticket: desk admits it again once it is edited), or drop it?`;
  for (const a of readAsks(state)) if (a.text.startsWith(prefix) && a.text !== text) removeAsk(state, a.id);
  return addAsk(state, text, now, { until: [key], settles: 'admit', choice: { options: COVERED_CHOICES } });
}

// The park a route that seeds or admits a ticket straight into a queue gives a mostly covered one, or
// null. The park is its one needs-you question: an answer reaches the worker the requeue starts, so
// `build` builds it, and narrowing or dropping it is the person's edit or `queue.mjs drop`. The person's
// own step (labelPark) is checked first by every caller, so it never reaches here.
export function coveredPark(r, state) {
  const over = coveredRefusal(r, state);
  if (!over) return null;
  return `${coveredWhy(over)}. Build it anyway (answer build), narrow it to the part not covered (answer narrowed, then edit the ticket), or drop it (queue.mjs drop ${r.ticket})?`;
}
