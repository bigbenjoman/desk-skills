// How this computer's records tell what a ticket's attempts came to and what a run used of its plan. The plan
// costs (usage-ledger.mjs readPlanCosts) and My performance (route-performance.mjs) both read them here, so
// the two never judge one ticket or price one run differently.
import { runAllowance } from './allowance-runs.mjs';
import { sizeOf } from './desk-q-eta.mjs';
import { onClaude } from './logins.mjs';
import { attemptEvidence } from './model-router-evidence.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { attemptOutcomes } from './usage-ledger.mjs';

const timeOf = (iso) => Date.parse(iso ?? '');
const memo = (of) => { const kept = new Map(); return (k) => { if (!kept.has(k)) kept.set(k, of(k)); return kept.get(k); }; };

// One repo's tickets, from `states`, every batch's state folder: a ticket's lines miss a start that left none, and
// still name the batch a move (move-batch.mjs) has since taken the evidence from.
//   outcome   attemptOutcomes for a ticket whose ledger lines are `entries`. Its worker logs are read only where a line
//             of it lacks the model its session's init event named
//   size      its triaged size, or null
export function ticketReader(states) {
  const spawnsOf = memo(spawnRecords);
  return {
    outcome: ({ ticket, entries, ...of }) => {
      const inits = entries.every((l) => l.actual_model) ? new Map(entries.map((l) => [l.session, l.actual_model])) : undefined;
      return attemptOutcomes({ ...of, ticket, entries, attempts: states.flatMap((s) => attemptEvidence(s, ticket, spawnsOf(s), inits)) });
    },
    size: memo((ticket) => states.map((s) => sizeOf(s, ticket)).find((s) => s !== 'unknown') ?? null),
  };
}

// (line) -> { five_hour, seven_day }: the points of each window the run used (allowance-runs.mjs), null where unread.
// `lines` is every run's latest reading, and `shared` the accounts another computer spends too, null where that
// cannot be read: every run is then unread, as another computer's use could be in any.
export function planPoints(lines, shared) {
  // A run is weighed against those live beside it alone. The last line to name each login's account settles it.
  const spans = lines.map((l) => [timeOf(l.started_at), timeOf(l.ended_at ?? l.at), l]);
  const accounts = [...new Map(lines.filter((l) => l.login && typeof l.account === 'string' && l.account.trim()).map((l) => [l.login, l])).values()];
  return (l) => {
    if (!shared || !onClaude(l)) return { five_hour: null, seven_day: null };
    const [from, to] = [timeOf(l.started_at), timeOf(l.ended_at ?? l.at)];
    const beside = spans.filter(([a, b]) => a < to && b > from).map(([, , x]) => x);
    const got = runAllowance(l, { lines: [...beside, ...accounts], shared });
    return { five_hour: got.five_hour.points ?? null, seven_day: got.seven_day.points ?? null };
  };
}
