// What the Models Compare page says of GET /api/compare's answer (desk-ui-models.mjs): each model's cost on the one
// basis chosen, which is a trade-off and which is beaten, where each sits on the chart, and what desk's own work on
// it came to. Nothing here fills a figure the server does not know.
import { poundsOf, poundText } from './models-catalogue.js';

export const MAX_PICKED = 4;
// A pick is a model at the effort its row showed when it was ticked, by the id the server compares it by.
export const pickOf = (id, effort) => `${id}:${effort ?? ''}`;
export const pickedModel = (pick) => pick.slice(0, pick.lastIndexOf(':'));
export const pickedEffort = (pick) => pick.slice(pick.lastIndexOf(':') + 1) || null;

// ---- one cost, on one basis -----------------------------------------------------------------------------
// `cost` is { basis: 'published' }, a result's own API cost, or { basis: 'example', cache }, the example task's with
// `cache` percent of its input read from the cache. Both are in pounds at the same rate.
export function costOf(item, cost, fx) {
  if (cost.basis === 'published') return poundsOf(item.figures, fx);
  const at = item.example?.gbp;
  return at ? at.at_0 + (at.at_100 - at.at_0) * (cost.cache / 100) : null;
}
const NO_EXAMPLE = { no_price: 'No list price', no_cache_price: 'No cache price', no_fx: 'No exchange rate' };
export const whyNoCost = (item, cost) => (cost.basis === 'published' ? (item.figures.cost_micro == null ? 'No API price' : NO_EXAMPLE.no_fx) :NO_EXAMPLE[item.example?.why] ?? NO_EXAMPLE.no_price);
export const perHundred = (gbp) => (gbp > 0 ? Math.floor(100 / gbp + 1e-9).toLocaleString('en-GB') : 'No charge');

// ---- the trade-off --------------------------------------------------------------------------------------
export const pointsOf = (items, cost, fx) => items.map((i) => ({ id: i.id, name: i.model.release, index: i.figures.coding_index, minutes: i.figures.time_s == null ? null : i.figures.time_s / 60, gbp: costOf(i, cost, fx) }));
const whole = (p) => p.index != null && p.minutes != null && p.gbp != null;
const beats = (a, b) => a.index >= b.index && a.minutes <= b.minutes && a.gbp <= b.gbp && (a.index > b.index || a.minutes < b.minutes || a.gbp < b.gbp);
// Each point on the frontier, or dominated by one at least as good at all three and better at one. One with a figure
// missing is neither, and with fewer than two whole ones there is no trade-off to speak of.
//   -> Map id -> { word, by: the name of one that beats it }
export function paretoOf(points) {
  const able = points.filter(whole);
  return new Map(points.map((p) => {
    if (!whole(p)) return [p.id, { word: 'Unknown', by: null }];
    if (able.length < 2) return [p.id, { word: 'Not compared', by: null }];
    const by = able.find((x) => beats(x, p));
    return [p.id, by ? { word: 'Dominated', by: by.name } : { word: 'Frontier', by: null }];
  }));
}

// What keeps results from being ranked, by the server's word for it.
const DIFFERS = {
  version: 'their benchmark versions differ or aren’t given', source: 'they come from different benchmarks', basis: 'they weren’t all measured independently',
  harness: 'they were run in different tools', currency: 'their costs are in different currencies',
  history: 'some are older, from an archived copy of their source',
};
export const differsText = (fields) => fields.map((f) => DIFFERS[f] ?? 'they weren’t measured alike');

// ---- the chart ------------------------------------------------------------------------------------------
export const PLOT = { w: 800, h: 190, left: 45, right: 755, top: 15, bottom: 155 };
// The least round figure that is at least `n`: 1, 1.5, 2, 3, 4.5, 6, 8 or 10 of a power of ten.
export function niceTop(n) {
  const p = 10 ** Math.floor(Math.log10(n));
  return Number((([1, 1.5, 2, 3, 4.5, 6, 8, 10].find((m) => m * p >= n * (1 - 1e-9)) ?? 10) * p).toPrecision(3));
}
const CHAR = 6.6, LINE = 14;
const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
// Where each whole point goes in PLOT, its circle by its minutes and its name where it covers no other's.
//   -> null with none, else { points: [{ …point, cx, cy, r, label: { x, y } }], x: [least, most], y: [least, most], left_out: [name] }
export function chartOf(points) {
  const able = points.filter(whole);
  if (!able.length) return null;
  const top = niceTop(Math.max(...able.map((p) => p.gbp)) * 1.05 || 1), slowest = Math.max(...able.map((p) => p.minutes));
  const y = [Math.max(0, Math.floor((Math.min(...able.map((p) => p.index)) - 10) / 5) * 5), Math.ceil((Math.max(...able.map((p) => p.index)) + 5) / 5) * 5];
  const placed = able.map((p) => ({ ...p, cx: PLOT.left + ((PLOT.right - PLOT.left) * p.gbp) / top, cy: PLOT.bottom - ((PLOT.bottom - PLOT.top) * (p.index - y[0])) / (y[1] - y[0]), r: 4 + 9 * Math.sqrt(p.minutes / slowest) }))
    .sort((a, b) => a.cx - b.cx);
  const taken = placed.map((p) => ({ x: p.cx - p.r, y: p.cy - p.r, w: 2 * p.r, h: 2 * p.r }));
  const out = placed.map((p) => {
    const w = p.name.length * CHAR, sides = [p.cx + p.r + 4, p.cx - p.r - 4 - w].filter((x) => x >= PLOT.left && x + w <= PLOT.w);
    const spots = [0, -LINE, LINE, -2 * LINE, 2 * LINE, -3 * LINE, 3 * LINE].flatMap((dy) => (sides.length ? sides : [PLOT.left]).map((x) => ({ x, y: p.cy + dy - LINE / 2, w, h: LINE })))
      .filter((s) => s.y >= 0 && s.y + s.h <= PLOT.bottom);
    const at = spots.find((s) => !taken.some((t) => overlap(s, t))) ?? spots[0];
    taken.push(at);
    return { ...p, label: { x: at.x, y: at.y + LINE - 3 } };
  });
  return { points: out, x: [0, top], y, left_out: points.filter((p) => !able.some((a) => a.id === p.id)).map((p) => p.name) };
}

// ---- desk's own results ---------------------------------------------------------------------------------
const REASONS = {
  no_attempts: 'No attempts', runs_mixed: 'Every ticket used another model or effort too', effort_not_recorded: 'Its runs’ effort wasn’t recorded', runs_unidentified: 'Some runs match no model here', too_few_attempts: (min) => `Under ${min} attempts`, no_accepted_task: 'No verified task', fee_not_entered: 'Plan fee not entered', too_few_readings: 'Too few plan readings',
  run_use_unread: 'A run’s plan use wasn’t read', no_measured_use: 'No plan use measured', pool_unknown: 'A run’s plan isn’t known', month_not_over: 'The month isn’t over',
};
const reasonOf = (why, min) => { const code = Object.keys(REASONS).find((c) => why.includes(c)); const said = REASONS[code] ?? 'Not enough evidence'; return typeof said === 'function' ? said(min) : said; };
const range = (low, high) => (low === high ? low : `${low} to ${high}`);
// What one model's row `r` of the server's results says, each figure { text } or, where it cannot be known, { why }.
export function deskOf(r, min, fx) {
  const why = { why: reasonOf(r.why, min) }, few = !r.attempts || r.why.includes('too_few_attempts');
  const usd = r.per_task_usd, rate = fx?.USD?.gbp;
  const priced = (text) => (!usd ? why : rate ? { text: text(...[usd.low, usd.high].map((n) => (n / 1e6) * rate)) } : { why: NO_EXAMPLE.no_fx });
  return {
    accepted: r.attempts ? { text: `${r.accepted} / ${r.attempts}`, note: r.unverified ? `${r.unverified} more merged, not verified` : '' } : why,
    per_hour: few ? why : !r.accepted ? { why: REASONS.no_accepted_task } : r.ms > 0 ? { text: (r.accepted / (r.ms / 3_600_000)).toFixed(2) } : { why: 'Run time not recorded' },
    each: priced((low, high) => range(poundText(low), poundText(high))),
    per_100: priced((low, high) => (high > 0 && !(low > 0) ? `${perHundred(high)} or more` : range(perHundred(high), perHundred(low)))),
  };
}
export const monthText = (month) => new Date(`${month}-01T00:00:00Z`).toLocaleString('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
