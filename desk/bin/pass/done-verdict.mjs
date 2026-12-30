// The review verdict on a finished ticket's PR, read from GitHub at the PR's head, for the pass's advance
// and clears steps. `read` is { logins, view }: the logins whose verdicts count (null where there are
// none), and view(pr), the PR's { headRefOid, reviews }, which throws where GitHub cannot be read. `t`,
// the ticket, reads its verdict by the logins the pass's own reads count on that PR (verdictHandle).
import { cleanAtHead, doneVerdictLine } from '../undraft.mjs';
import { verdictHandle } from './shared.mjs';

// What a finished ticket's done line says of its review (doneVerdictLine).
export function verdictLine({ logins, view }, pr, t = null) {
  if (!logins) return 'review read from the PR: unread, no GitHub handle to read verdicts by (§1)';
  try {
    const v = view(pr);
    return doneVerdictLine(v, verdictHandle(t, pr, logins, v?.reviews));
  } catch (e) { return `review read from the PR: unread (${String(e?.message ?? e)})`; }
}

// Whether PR #pr has a verdict clean at its head under §4 Clean review verdict (`row`): false where it
// could not be read.
export function verdictClean({ logins, view }, pr, t, row) {
  if (!logins) return false;
  try {
    const v = view(pr);
    return cleanAtHead(v?.reviews, verdictHandle(t, pr, logins, v?.reviews), v?.headRefOid, row);
  } catch { return false; }
}
