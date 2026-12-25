// The hours each repo sat with no worker running while work was queued, per week, for the local Trends
// page. Time is cut into half-hour slots. In each, the latest pass of every batch of the repo gives that
// batch's running workers, cloud sessions included, and a slot whose sum is 0 is idle with work when at least one ticket has a
// stuck interval (stuck-time.mjs) open at the slot's last pass. Each such slot is half an hour.
//
// A slot is left out, neither idle nor busy, where nothing says which it was: no pass of any batch ran
// in it, one of those passes did not record the cloud sessions of a repo that uses them, it has not
// finished, or it is before the repo's first stuck interval. A week with no slot
// counted is null with the reason, never 0.
import { localDay } from './desk-env.mjs';
import { addDays, weekStart } from './day-keys.mjs';

const SLOT_MS = 30 * 60_000;
// The finished weeks shown beside the one in progress, as many as the charts' weekly points.
const FINISHED_WEEKS = 6;
const NO_PASSES = 'no pass ran in it';
const NO_CLOUD = 'its passes did not record cloud sessions';
const NO_INTERVALS = 'no stuck time was recorded by then';
const ms = (iso) => Date.parse(iso ?? '');

// Each finished slot a pass ran in, oldest first: [{ start, at, workers }], `at` its last pass and
// `workers` the running workers summed over the batches, null where one of them is not known. `batches`
// holds one list of passes ([{ at, running }], `at` in ms, pass-metrics.mjs runningSince) per batch.
function slotsOf(batches, now) {
  const slots = new Map();
  batches.forEach((passes, batch) => {
    for (const p of passes) {
      const start = Math.floor(p.at / SLOT_MS) * SLOT_MS;
      if (start + SLOT_MS > now) continue;
      if (!slots.has(start)) slots.set(start, new Map());
      const had = slots.get(start).get(batch);
      if (!had || had.at <= p.at) slots.get(start).set(batch, p);
    }
  });
  return [...slots].sort(([a], [b]) => a - b).map(([start, by]) => {
    const last = [...by.values()];
    return { start, at: Math.max(...last.map((p) => p.at)), workers: last.some((p) => p.running == null) ? null : last.reduce((n, p) => n + p.running, 0) };
  });
}

// One repo's weeks, oldest first and the one holding `now` last, in the time zone `tz`. `intervals` are
// its stuck intervals as a reader counts them (stuck-time.mjs readCounted).
//   -> [{ week, idle_hours, counted_hours, so_far?, reason? }], `week` its Monday's day key
export function idleWeeks({ batches, intervals, now = Date.now(), tz }) {
  const spans = intervals.map((e) => [ms(e.start), e.end == null ? Infinity : ms(e.end)]);
  const recorded = spans.reduce((first, [a]) => Math.min(first, a), Infinity);
  const queued = (at) => spans.some(([a, b]) => a <= at && at < b);
  const current = weekStart(localDay(now, tz));
  const weeks = new Map(Array.from({ length: FINISHED_WEEKS + 1 }, (_, i) => [addDays(current, (i - FINISHED_WEEKS) * 7), { passed: 0, known: 0, counted: 0, idle: 0 }]));
  for (const s of slotsOf(batches, now)) {
    const w = weeks.get(weekStart(localDay(s.start, tz)));
    if (!w) continue;
    w.passed += 1;
    if (s.workers == null) continue;
    w.known += 1;
    if (s.at < recorded) continue;
    w.counted += 1;
    if (s.workers === 0 && queued(s.at)) w.idle += 1;
  }
  const hours = (n) => (n * SLOT_MS) / 3_600_000;
  return [...weeks].map(([week, w]) => ({
    week, idle_hours: w.counted ? hours(w.idle) : null, counted_hours: hours(w.counted),
    ...(week === current ? { so_far: true } : {}), ...(w.counted ? {} : { reason: !w.passed ? NO_PASSES : !w.known ? NO_CLOUD : NO_INTERVALS }),
  }));
}

// The first moment idleWeeks can count at `now`, a day early so no time zone cuts its first week.
export const idleFrom = (now) => now - ((FINISHED_WEEKS + 1) * 7 + 1) * 24 * 3_600_000;
