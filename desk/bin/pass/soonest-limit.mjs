// Which of the limits a pass met its decision line names (pass-decisions.mjs passRecord): the one whose
// check comes due first, as the batch's one check is set from that line (supervisor.mjs armCheck). A limit
// no held ticket is on, such as a review worker's, gives way to one that holds a ticket.
import { nextCheck } from '../capacity-check.mjs';
import { goRetryAt } from '../go-usage.mjs';

// `usages` are the limits as the line would name them (hold-reading.mjs holdUsage), in the order met,
// `line` the rest of it and `kept` the check the batch has now, whose retries the next one backs off from.
//   -> one of them, the first met on a tie, or null with none
export function soonestLimit(line, usages, kept = null) {
  if (usages.length < 2) return usages[0] ?? null;
  const holdsOne = (u) => line.candidates.some((r) => r.verdict === 'held' && r.pool?.vendor === u.vendor && r.pool.login === u.login);
  const check = (usage) => (holdsOne(usage) ? nextCheck(kept, { ...line, usage }, { now: Date.parse(line.at), retryAt: (pool) => goRetryAt(pool.login), random: () => 0 }) : null);
  const dueAt = (usage) => Date.parse(check(usage)?.due_at ?? '') || Infinity;
  return usages.map((usage) => ({ usage, due: dueAt(usage) })).reduce((a, b) => (b.due < a.due ? b : a)).usage;
}
