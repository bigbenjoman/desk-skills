// What each week's admissions cost, merged or not, for the Trends page. A ticket counts in the week it was
// admitted and spends for the FOLLOW_DAYS after its own admission (shipments.mjs shippedRows `followed`), so one
// week compares with another. A week is maturing until it is over and every ticket in it has had that long.
// Beside the tickets, each on its own: the red bases' repairs, and the runs tied to no ticket.
//
//   import { admissionWeeks, untiedRuns } from './admission-weeks.mjs'
import { FOLLOW_DAYS } from './before-levers.mjs';
import { DAY_MS, addDays, weekStart } from './day-keys.mjs';
import { localDay } from './desk-env.mjs';
import { FOLLOWED_WEEKS } from './shipments.mjs';
import { runUsd } from './usage-ledger.mjs';

// The runs of repo `slug` tied to no ticket, as [{ at, usd }], `usd` null where it is not known: each ledger
// call about no one ticket (`calls`, usage-ledger.mjs readCallLog; a shadow seat's dollars are its run's), and
// each session (`lines`, readLines) of a ticket no queue holds. `tickets` is every ticket the queues hold, or
// null where one could not be read, which leaves the sessions out.
export function untiedRuns(slug, { tickets, lines, calls }) {
  return [
    ...calls.filter((c) => c.repo === slug && c.ticket == null && c.of_run == null).map((c) => ({ at: c.at, usd: c.usd ?? null })),
    ...(tickets ? lines.filter((l) => l.repo === slug && !tickets.has(l.ticket)).map((l) => ({ at: l.ended_at ?? l.at, usd: runUsd(l) })) : []),
  ].filter((r) => Number.isFinite(Date.parse(r.at)));
}

const cents = (xs) => Math.round(xs.reduce((n, x) => n + (x ?? 0), 0) * 100) / 100;
const spendOf = (rows) => ({ n: rows.length, usd: cents(rows.map((r) => r.cost)), incomplete: rows.filter((r) => !r.cost_complete).length });

// The FOLLOWED_WEEKS finished weeks before the one holding `now` and that one, oldest first. `first` is the
// first day desk recorded a ticket, and `callsFrom` when the ledger's first call was written, null with none:
// a week wholly before either has no figure, never 0.
//   -> [{ week, maturing, merged, open, failed, finished, all, per_admission, repairs, untied } | { week, reason }]
//      each group { n, usd, incomplete }, its known dollars and how many of it have a cost not known in full;
//      `per_admission` is all's dollars over its admissions, null with none; `untied` { n, usd, unknown, partial },
//      `partial` where the ledger's calls began part way through the week, or { n: null }
export function admissionWeeks({ followed, untied, first, callsFrom, now, tz }) {
  const today = localDay(now, tz);
  const current = weekStart(today);
  const weekOf = (at) => weekStart(localDay(Date.parse(at), tz));
  const calls = callsFrom == null ? null : localDay(Date.parse(callsFrom), tz);
  return Array.from({ length: FOLLOWED_WEEKS + 1 }, (_, i) => addDays(current, (i - FOLLOWED_WEEKS) * 7)).map((week) => {
    const next = addDays(week, 7);
    const runs = untied.filter((r) => weekOf(r.at) === week);
    const unrecorded = calls == null || calls >= next;
    const loose = unrecorded && !runs.length ? { n: null }
      : { n: runs.length, usd: cents(runs.map((r) => r.usd)), unknown: runs.filter((r) => r.usd == null).length, partial: calls == null || calls > week };
    if (first == null || first >= next) return { week, reason: first == null ? 'no ticket recorded yet' : 'before desk’s first recorded ticket', untied: loose };
    const mine = followed.filter((r) => weekOf(r.at) === week);
    const tickets = mine.filter((r) => !r.repair);
    const all = spendOf(tickets);
    return {
      week, maturing: next > today || mine.some((r) => Date.parse(r.at) + FOLLOW_DAYS * DAY_MS > now),
      ...Object.fromEntries(['merged', 'open', 'failed', 'finished'].map((end) => [end, spendOf(tickets.filter((r) => r.end === end))])),
      all, per_admission: all.n ? cents([all.usd / all.n]) : null, repairs: spendOf(mine.filter((r) => r.repair)), untied: loose,
    };
  });
}
