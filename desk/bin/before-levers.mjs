// What a ticket costs since a repo's levers started against before, over tickets followed for the same time.
// A repo's admissions are grouped by the day each was admitted, and one counts only if it merged within
// FOLLOW_DAYS: grouped by the day it merged, a side would also hold the tickets that ran for weeks. A day whose
// tickets have not all had that long is maturing, and is in neither side.
//
//   import { compareCost, leversStart, leadOf } from './before-levers.mjs'
import { DAY_MS } from './day-keys.mjs';
import { localDay } from './desk-env.mjs';
import { isStateChange } from './lever-log.mjs';
import { OFF_STATES } from './lever-registry.mjs';
import { bootstrap, interval, seedOf } from './lever-stats.mjs';
import { mean, quantile } from './quantile.mjs';
import { seededRandom } from './seeded-random.mjs';

// How long after its admission a ticket is followed, here and in the weekly spend (admission-weeks.mjs).
export const FOLLOW_DAYS = 7;
// The fewest merges with a complete cost each side needs before the two are compared.
export const MIN_COSTED = 30;

// When a repo's levers started, in epoch ms, from its lever log's events: the first that named, drew or turned
// on a lever. Null while none has.
const starts = (e) => (e.kind === 'row_change' ? !!e.after && e.after !== 'none' : e.kind === 'assign' || (isStateChange(e) && !['off', ...OFF_STATES].includes(e.to)));
export function leversStart(events) {
  const at = events.filter(starts).map((e) => Date.parse(e.at)).filter(Number.isFinite);
  return at.length ? Math.min(...at) : null;
}

// The ratio of the later side's mean cost to the earlier's, over [{ cost, since }].
const meanRatio = (xs) => {
  const [was, now] = [false, true].map((s) => mean(xs.filter((x) => x.since === s).map((x) => x.cost)));
  return was && now != null ? now / was : null;
};
const daysOf = (groups) => ({ from: groups[0]?.day ?? null, to: groups.at(-1)?.day ?? null });
const total = (groups, k) => groups.reduce((n, g) => n + g[k], 0);

// One repo's cost per ticket before and since `start` (leversStart). `admitted` is its admissions, [{ key, at }]
// with `at` ISO, and `rows` its merges, each with its `admitted_at`, `merged_at` and `cost`, and `cost_why` where
// that cost is not complete (levers-view.mjs shipmentRow).
//   -> { state, follow_days, min, before, since, maturing, ratio, lo90, hi90 }, null with no start.
//      Each side is { from, to, admissions, merges, costed, mean, median }, over the days between `from` and `to`;
//      `maturing` { from, to, admissions, merges }, or null. `ratio` is of the means, with its 90% interval, and
//      is set only where `state` is 'ready': 'too_few' is a side under `min`, and 'maturing' where each such side
//      only has days not yet followed for long enough, so that waiting is what it needs.
export function compareCost({ admitted, rows, start, now, tz, seed = '' }) {
  if (start == null) return null;
  const follow = FOLLOW_DAYS * DAY_MS;
  const merges = new Map();
  for (const r of rows) {
    const id = `${r.key}|${Date.parse(r.admitted_at)}`;
    if (Date.parse(r.merged_at) - Date.parse(r.admitted_at) <= follow) merges.set(id, [...(merges.get(id) ?? []), r]);
  }
  const groups = new Map();
  for (const a of admitted) {
    const at = Date.parse(a.at);
    const since = at >= start;
    const day = localDay(at, tz);
    const k = `${day}|${since}`;
    const g = groups.get(k) ?? { day, since, last: at, admissions: 0, merges: 0, costs: [] };
    const mine = merges.get(`${a.key}|${at}`) ?? [];
    g.last = Math.max(g.last, at);
    g.admissions += 1;
    g.merges += mine.length;
    g.costs.push(...mine.filter((r) => !r.cost_why).map((r) => r.cost));
    groups.set(k, g);
  }
  const all = [...groups.values()].sort((a, b) => a.last - b.last);
  const isMature = (g) => g.last + follow <= now;
  const side = (since) => {
    const gs = all.filter((g) => g.since === since && isMature(g));
    const costs = gs.flatMap((g) => g.costs);
    return { ...daysOf(gs), admissions: total(gs, 'admissions'), merges: total(gs, 'merges'), costed: costs.length, mean: mean(costs), median: quantile(costs, 0.5), costs };
  };
  const young = all.filter((g) => !isMature(g));
  const [before, since] = [side(false), side(true)];
  const short = [before, since].filter((s) => s.costed < MIN_COSTED);
  const waits = (s) => !s.admissions && young.some((g) => g.since === (s === since));
  const state = !short.length ? 'ready' : short.every(waits) ? 'maturing' : 'too_few';
  const out = { state, follow_days: FOLLOW_DAYS, min: MIN_COSTED,
    before: shown(before), since: shown(since),
    maturing: young.length ? { ...daysOf(young), admissions: total(young, 'admissions'), merges: total(young, 'merges') } : null, ratio: null, lo90: null, hi90: null };
  if (state !== 'ready') return out;
  const strata = [before, since].map((s) => s.costs.map((cost) => ({ cost, since: s === since })));
  const { lo90, hi90 } = interval(bootstrap(strata, meanRatio, { random: seededRandom(seedOf(`before-levers|${seed}`)) }));
  return { ...out, ratio: meanRatio(strata.flat()), lo90, hi90 };
}
const shown = ({ costs: _costs, ...s }) => s;

// The one comparison of `list` a headline gives: one that is ready, then the largest smaller side.
export function leadOf(list) {
  const rank = (c) => [c.state === 'ready' ? 1 : 0, Math.min(c.before.costed, c.since.costed)];
  return [...list].sort((a, b) => rank(b)[0] - rank(a)[0] || rank(b)[1] - rank(a)[1])[0] ?? null;
}

// Which side of the cost before levers a comparison's 90% interval puts the cost since: 'over', 'under', or
// 'same' where it reaches both. Null where there is no comparison.
export function sideOf(c) {
  if (c?.state !== 'ready') return null;
  return c.lo90 > 1 ? 'over' : c.hi90 < 1 ? 'under' : 'same';
}
