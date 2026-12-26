// A review that waits for its repo's reviews subscription (DS-1278 AC5): desk-codex exits 76 when that
// subscription is at its limit, signed out or held after slow starts (codex-holds.mjs), since desk
// reviews the PR on no other, and prints the question its worker parks with. That question is the typed
// cause the pass report, desk-q and the stuck-time report read, naming the subscription and, at a limit
// or in a hold, when it lifts. A leaf module, so desk-codex can print the question without loading the
// queue code.
//
//   review waits for subscription #4 Codex Pro: the Codex default, codex-2, is at its limit until 2026-12-03T16:10:00.000Z
//
// Never "on subscription": that is the line each desk-codex call prints for the subscription it ran on.

import { ENDPOINTS } from './endpoint-subscriptions.mjs';

const LEAD = 'review waits for subscription ';
const LABEL = String.raw`#\d+ (?:Claude|Codex|${ENDPOINTS.map((r) => r.label).join('|')}) [^:\n]+?`;
const QUESTION = new RegExp(String.raw`^\s*${LEAD}(${LABEL}): ([^\n]+?)\s*(?:\bNot reached:[\s\S]*)?$`);
const UNTIL = /\buntil (\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z)/;

// The question for a review waiting on subscription `label` (`#4 Codex Pro`), `why` as codex-login.mjs
// gives it.
export const reviewWaitQuestion = (label, why) => `${LEAD}${label}: ${String(why).replace(/\s+/g, ' ').trim()}`;

// A park's review wait, from its question: { subscription, why, until (ISO, or null when signed out) },
// or null where the park is not one.
export function reviewWaitOf(park) {
  const m = QUESTION.exec(String(park?.question ?? ''));
  if (!m) return null;
  return { subscription: m[1], why: m[2].replace(/[.\s]+$/, ''), until: UNTIL.exec(m[2])?.[1] ?? null };
}

// The words a row or report line gives it: the subscription, why it waits, and that nothing moves it.
export function reviewWaitText(w, { pr = null, clock = (iso) => iso } = {}) {
  const on = `${pr ? `PR #${pr}'s ` : ''}review waits for subscription ${w.subscription}`;
  const why = w.until ? `${/\bis held until\b/.test(w.why) ? 'held after slow starts' : 'at its limit'} until ${clock(w.until)}` : /\b(not signed in|signed out)\b/.test(w.why) ? 'signed out: sign it in (desk-env logins check)' : w.why.replace(/^.*?, (?=is |has |could |answered )/, '');
  return `${on}, ${why}; desk reviews it on no other subscription${w.until ? ', and a pass requeues it at the reset' : ''}`;
}
