// Route forecasts checked against what happened: how well a ticket's chance of passing the gate, worker time, tokens, cost and
// share of its plan's allowance could have been told before it started, by simple estimates and by a small predictor
// trained on this CPU. Pure: it reads the frozen evidence it is given, starts nothing and changes no routing.
// model-router-report.mjs --forecast prints it.
//
// The evidence (`checkForecast`), with times in ms from any fixed start, and no ticket, session, path or repo name:
//   { v, digest: <digestOf the rest>, seed, fx: { gbp, as_of },
//     economics: { value_of_time_gbp_per_hour, allowance_rate,   as model-router-rank.mjs has them
//       allowance: { read: <time>, prices: { <route>: 0 to 1 } } },   each plan's allowance-price.mjs share, no later than `from`
//     features: [<name>], what the predictor is to be trained on, besides the route
//     holdout: { from: <time>, repos: ['r2'] },
//     thresholds: { min_cohort, min_each, min_holdout, throughput_min_ratio, calibration_max, psi_max },
//     rows: [{ id: 'c1', repo: 'r1', route, launched, observed, settled, features: { <classify SCHEMA>: <value> },
//              accepted, elapsed_ms, tokens, usd, share }] }
// A row is one ticket with every attempt at it, so a retry is never on both sides of the holdout: `accepted` that a head
// of it passed the gate and merged, `elapsed_ms`, `tokens` and `usd` (API prices) over all its attempts, `share` the part (0 to 1)
// of its plan's allowance they used. `observed` is when its features were read. An unfinished row has a null `settled`
// and results: it is listed as `held`, and is in no figure. Desk writes no such file yet.
//
// Trained on: the tickets of the other repos that finished before `holdout.from`. Tested on, each on its own: those
// repos' tickets launched from then on (`time`), and the held-out repos' launched from then on (`repo`). A ticket running
// across `from`, or a held-out repo's from before it, is on neither side and is counted.
//
// The simple estimate for a ticket is its cohort's (route, issue type and size): the share accepted, and the median time,
// tokens, cost and allowance. The predictor is boosted one-split trees for each route, over `features`. Both choose a route by
// model-router-rank.mjs's rule (expectedCost). The allowance a ticket uses is forecast beside it and is no part of that rule.
//
// The verdict, and under every one the simple estimates stay in use and nothing is promoted:
//   invalid          the evidence cannot be used
//   rejected         a feature is not one known before launch, or was read after it: nothing is trained
//   deferred         a cohort is too small, a route has too few passes or failures, or a figure is not known
//   baseline_kept    the inputs drifted, the predictor lost its calibration, or it shows no measured gain
//   eligible_for_confirmation   on both holdouts better calibrated by the whole interval, and no interval leaves room for
//                               it to be worse on anything: only a person may take it further, to a paired trial
// Both forecasts' picks are compared on the same tickets drawn together, so the regret of one against the other is the
// throughput ratio: what the best pick would have got is the same for both.
import { SCHEMA, has, notKnownAtLaunch, plain, unit } from './model-router-classify.mjs';
import { bootstrap, middle95, seedOf } from './lever-stats.mjs';
import { expectedCost } from './model-router-rank.mjs';
import { MIN_DONORS, digestOf, found, fxOk, heads_per_hour, middle, outcomes, ratio } from './model-router-replay.mjs';
import { parseRoute } from './model-router.mjs';
import { isFable } from './models-common.mjs';
import { mean, quantile } from './quantile.mjs';
import { MIN_ATTEMPTS } from './quota-snapshot.mjs';
import { seededRandom } from './seeded-random.mjs';

export const FORECAST_VERSION = 1;
const DRAWS = 1000;
const BINS = 5;
const HOUR_MS = 3_600_000;
const HOLDOUTS = Object.freeze(['time', 'repo']);
// The figures forecast beside the chance, by the row's field.
const AMOUNTS = Object.freeze(['elapsed_ms', 'tokens', 'usd', 'share']);

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const time = (v) => Number.isInteger(v);
const whole = (v, least) => Number.isInteger(v) && v >= least;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
// A chance kept off 0 and 1, whose logs are infinite.
const sure = (p) => Math.min(0.99, Math.max(0.01, p));

// ---- the evidence --------------------------------------------------------------------------------
const amount = (v) => v === null || (num(v) && v >= 0);
const rowOk = (r) => has(r, ['id', 'repo', 'route', 'launched', 'observed', 'settled', 'features', 'accepted', ...AMOUNTS])
  && /^c\d+$/.test(r.id) && /^r\d+$/.test(r.repo) && !!parseRoute(r.route) && !isFable(r.route) && time(r.launched) && time(r.observed)
  && plain(r.features) && Object.entries(SCHEMA).every(([k, values]) => values.includes(r.features[k]))
  && (r.settled === null ? [r.accepted, ...AMOUNTS.map((k) => r[k])].every((v) => v === null)
    : time(r.settled) && r.settled >= r.launched && typeof r.accepted === 'boolean' && amount(r.tokens) && amount(r.usd) && (r.share === null || unit(r.share)) && (r.elapsed_ms === null || (num(r.elapsed_ms) && r.elapsed_ms > 0)));
const thresholdsOk = (t) => has(t, ['min_cohort', 'min_each', 'min_holdout', 'throughput_min_ratio', 'calibration_max', 'psi_max'])
  && whole(t.min_cohort, MIN_ATTEMPTS) && whole(t.min_each, MIN_DONORS) && whole(t.min_holdout, MIN_ATTEMPTS)
  && num(t.throughput_min_ratio) && t.throughput_min_ratio >= 1 && unit(t.calibration_max) && num(t.psi_max) && t.psi_max > 0;

// Evidence checked. A field it does not know is refused.  -> null | why it is invalid
export function checkForecast(e) {
  if (!plain(e) || e.v !== FORECAST_VERSION) return 'version';
  if (!has(e, ['v', 'digest', 'seed', 'fx', 'economics', 'features', 'holdout', 'thresholds', 'rows'])) return 'fields';
  if (!Number.isInteger(e.seed)) return 'seed';
  if (!fxOk(e.fx)) return 'fx';
  const c = e.economics;
  if (!has(c, ['value_of_time_gbp_per_hour', 'allowance_rate', 'allowance']) || !(num(c.value_of_time_gbp_per_hour) && c.value_of_time_gbp_per_hour > 0) || !(num(c.allowance_rate) && c.allowance_rate >= 0)) return 'economics';
  if (!Array.isArray(e.features) || !e.features.length || !e.features.every((f) => typeof f === 'string' && f) || new Set(e.features).size !== e.features.length) return 'features';
  if (!has(e.holdout, ['from', 'repos']) || !time(e.holdout.from) || !Array.isArray(e.holdout.repos) || !e.holdout.repos.length) return 'holdout';
  // Read once the holdout has begun, a price is not one its tickets could have been ranked by.
  if (!has(c.allowance, ['read', 'prices']) || !time(c.allowance.read) || c.allowance.read > e.holdout.from || !plain(c.allowance.prices) || !Object.values(c.allowance.prices).every(unit)) return 'allowance prices';
  if (!thresholdsOk(e.thresholds)) return 'thresholds';
  if (!Array.isArray(e.rows) || !e.rows.every(rowOk) || new Set(e.rows.map((r) => r.id)).size !== e.rows.length) return 'rows';
  return null;
}

// What of the evidence could not have been known when each ticket launched.
//   -> { features: [<a feature asked for>], rows: [{ id, why }] }
export function leaksOf(e) {
  const rows = e.rows.flatMap((r) => {
    const later = notKnownAtLaunch(Object.keys(r.features));
    return later.length ? [{ id: r.id, why: `carries ${later.join(', ')}` }] : r.observed > r.launched ? [{ id: r.id, why: 'its features were read after it launched' }] : [];
  });
  return { features: notKnownAtLaunch(e.features), rows };
}

// The rows by what they are for.  -> { train, time, repo, held (unfinished), left_out (finished, on neither side) }
export function splitRows({ rows, holdout: { from, repos } }) {
  const out = { train: [], time: [], repo: [], held: [], left_out: [] };
  for (const r of rows) {
    const away = repos.includes(r.repo);
    const side = r.settled === null ? 'held' : r.launched >= from ? (away ? 'repo' : 'time') : !away && r.settled < from ? 'train' : 'left_out';
    out[side].push(r);
  }
  return out;
}

const cohortOf = (r) => `${r.route} ${r.features.issue_type} ${r.features.size_band}`;

// Why a predictor may not be trained yet, or an empty list.
function shortfalls({ train, time: later, repo }, { thresholds: t, economics: { allowance: { prices } } }) {
  const why = [];
  const used = [...train, ...later, ...repo];
  const partial = used.filter((r) => AMOUNTS.some((k) => r[k] === null));
  if (partial.length) why.push(`${partial.length} finished ticket(s) have a time, token count, cost or allowance nobody recorded`);
  const count = Map.groupBy(train, cohortOf);
  for (const k of [...new Set(used.map(cohortOf))].sort()) {
    const n = count.get(k)?.length ?? 0;
    if (n < t.min_cohort) why.push(`cohort ${k}: ${n} of the ${t.min_cohort} earlier tickets it needs`);
  }
  for (const [route, its] of [...Map.groupBy(train, (r) => r.route)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const passed = its.filter((r) => r.accepted).length;
    if (!Object.hasOwn(prices, route)) why.push(`route ${route}: no price of its plan's allowance was read`);
    if (Math.min(passed, its.length - passed) < t.min_each) why.push(`route ${route}: ${passed} accepted and ${its.length - passed} not, of the ${t.min_each} of each it needs`);
  }
  if (!train.length) why.push('no ticket finished before the holdout');
  for (const [name, its] of [['time', later], ['repo', repo]]) if (its.length < t.min_holdout) why.push(`${name} holdout: ${its.length} of the ${t.min_holdout} finished tickets it needs`);
  return why;
}

// ---- the simple estimates ------------------------------------------------------------------------
// -> (row, route) => { chance, elapsed_ms, tokens, usd, share, tickets } from `train`'s cohort of that route and the row's issue
//    type and size, or null with under `least` of them. A figure any of them is missing is null.
export function simpleEstimates(train, least) {
  const cells = new Map([...Map.groupBy(train, cohortOf)].filter(([, its]) => its.length >= least).map(([k, its]) => [k, {
    chance: mean(its.map((r) => Number(r.accepted))), ...Object.fromEntries(AMOUNTS.map((k2) => [k2, its.some((r) => r[k2] === null) ? null : quantile(its.map((r) => r[k2]), 0.5)])), tickets: its.length }]));
  return (row, route) => cells.get(cohortOf({ route, features: row.features })) ?? null;
}

// ---- the predictor -------------------------------------------------------------------------------
const ROUNDS = 60, RATE = 0.1, LEAF = 5, SHRINK = 1;
const sigmoid = (z) => 1 / (1 + Math.exp(-z));
const LOSSES = {
  // [the constant to start from, a row's gradient, its hessian]
  chance: [(ys) => { const p = sure(mean(ys)); return Math.log(p / (1 - p)); }, (y, z) => y - sigmoid(z), (z) => sigmoid(z) * (1 - sigmoid(z))],
  amount: [mean, (y, z) => y - z, () => 1],
};
// Boosted trees of one split each, `feature is value`, on `xs` (rows' features) and `ys`.
//   -> (features) => score, with `contributions`: { <feature>: its share (0 to 1) of the trees' gain }
function boost(xs, ys, features, loss) {
  const [start, gradient, hessian] = LOSSES[loss];
  const base = start(ys), trees = [];
  const splits = features.flatMap((f) => [...new Set(xs.map((x) => x[f]))].sort().map((v) => ({ f, v, on: xs.map((x) => x[f] === v) })))
    .filter(({ on }) => { const n = on.filter(Boolean).length; return n >= LEAF && on.length - n >= LEAF; });
  const zs = ys.map(() => base);
  for (let round = 0; round < ROUNDS && splits.length; round++) {
    const g = ys.map((y, i) => gradient(y, zs[i])), h = zs.map(hessian);
    let best = null;
    for (const s of splits) {
      const side = (want) => { let G = 0, H = 0; s.on.forEach((on, i) => { if (on === want) { G += g[i]; H += h[i]; } }); return { gain: (G * G) / (H + SHRINK), step: (RATE * G) / (H + SHRINK) }; };
      const yes = side(true), no = side(false), gain = yes.gain + no.gain;
      if (!best || gain > best.gain) best = { gain, s, yes: yes.step, no: no.step };
    }
    trees.push(best);
    best.s.on.forEach((on, i) => { zs[i] += on ? best.yes : best.no; });
  }
  const all = sum(trees.map((tree) => tree.gain));
  return Object.assign((x) => trees.reduce((z, { s, yes, no }) => z + (x[s.f] === s.v ? yes : no), base),
    { contributions: Object.fromEntries(features.map((f) => [f, all ? sum(trees.filter((tree) => tree.s.f === f).map((tree) => tree.gain)) / all : 0])) });
}

// The predictor in use here, and the shape any other takes: `fit(train, features)` -> (row, route) => { chance,
// elapsed_ms, tokens, usd, share }, or null for a route it was not trained on, with any `contributions` to the chance by
// route. Amounts are learnt as logs, so one runaway ticket cannot move them on its own.
const BOOSTED = Object.freeze({
  name: 'boosted one-split trees', version: '1',
  fit(train, features) {
    const models = new Map([...Map.groupBy(train, (r) => r.route)].map(([route, its]) => {
      const xs = its.map((r) => r.features);
      const chance = boost(xs, its.map((r) => Number(r.accepted)), features, 'chance');
      const amounts = AMOUNTS.map((k) => [k, boost(xs, its.map((r) => Math.log1p(r[k])), features, 'amount')]);
      return [route, { of: (x) => ({ chance: sigmoid(chance(x)), ...Object.fromEntries(amounts.map(([k, f]) => [k, Math.max(0, Math.expm1(f(x)))])) }), contributions: chance.contributions }];
    }));
    return Object.assign((row, route) => models.get(route)?.of(row.features) ?? null, { contributions: Object.fromEntries([...models].map(([route, m]) => [route, m.contributions])) });
  },
});

// ---- how good a forecast was -----------------------------------------------------------------------
// The gap between the chance given and the share accepted, over each route's BINS equal bands of chance, weighted by their
// tickets. Each route has its own, so one told too high never cancels one told too low.
const calibration = (its) => sum([...Map.groupBy(its, ({ r, f }) => `${r.route} ${Math.min(BINS - 1, Math.floor(f.chance * BINS))}`).values()]
  .map((band) => Math.abs(sum(band.map(({ r, f }) => f.chance - Number(r.accepted)))))) / its.length;
// A difference smaller than this is rounding, not an error.
const ROUNDING = 1e-9;
const forecastsOf = (rows, forecast) => rows.map((r) => ({ r, f: forecast(r, r.route) }));
// Lower is better in every one of these.
const ERRORS = Object.freeze({
  calibration,
  brier: (its) => mean(its.map(({ r, f }) => (f.chance - Number(r.accepted)) ** 2)),
  log_loss: (its) => mean(its.map(({ r, f }) => { const p = sure(f.chance); return -Math.log(r.accepted ? p : 1 - p); })),
  tokens: (its) => mean(its.map(({ r, f }) => Math.abs(f.tokens - r.tokens) / 1e6)),
  hours: (its) => mean(its.map(({ r, f }) => Math.abs(f.elapsed_ms - r.elapsed_ms) / HOUR_MS)),
  usd: (its) => mean(its.map(({ r, f }) => Math.abs(f.usd - r.usd))),
  allowance: (its) => mean(its.map(({ r, f }) => Math.abs(f.share - r.share))),
});

// The routes of `routes` as `forecast` ranks them for `row`, the least expected cost for each accepted ticket first. One
// with no forecast, no allowance price, or a cost or time missing, is left out; one that never passes comes last.
function rankingOf(forecast, row, routes, { economics, fx }) {
  const { prices } = economics.allowance;
  return routes.map((route) => ({ route, f: forecast(row, route) })).filter(({ route, f }) => f && f.usd !== null && f.elapsed_ms !== null && Object.hasOwn(prices, route))
    .map(({ route, f }) => ({ route, score: expectedCost({ gbp: f.usd * fx.gbp, hours: f.elapsed_ms / HOUR_MS, share: prices[route], chance: f.chance }, economics).score ?? Infinity })).sort((a, b) => (a.score === b.score ? (a.route < b.route ? -1 : 1) : a.score - b.score)).map((x) => x.route);
}

// Accepted heads per worker hour had each of `rows` gone to its `picks` route: its own result where it ran on it, else
// the mean of the tickets of its issue type and size that did (model-router-replay.mjs outcomes).  -> { value, missing }
function throughput(rows, picks, least) {
  const os = [...Map.groupBy(rows, (r) => `${r.features.issue_type} ${r.features.size_band}`).values()].flatMap((its) =>
    outcomes(its.map((r) => ({ ...r, ran: r.route, first_time: null })), (c) => ({ route: picks.get(c.id), reason: 'no_forecast' }), least));
  const missing = os.filter((o) => !found(o)).length;
  return { value: missing ? null : heads_per_hour(os), missing, estimated: os.filter((o) => o.basis === 'estimated').length };
}

// One holdout: both forecasts of what ran, and what each one's own picks would have got through.
function compareOn(rows, { simple, predictor, routes, e, name, draws }) {
  const both = { simple: forecastsOf(rows, simple), predictor: forecastsOf(rows, predictor) };
  const picks = Object.fromEntries(Object.entries({ simple, predictor }).map(([k, f]) => [k, new Map(rows.map((r) => [r.id, rankingOf(f, r, routes, e)[0] ?? null]))]));
  const index = rows.map((_, i) => i);
  const valued = (sample) => ({
    ...Object.fromEntries(Object.entries(ERRORS).map(([k, of]) => [k, of(sample.map((i) => both.predictor[i])) - of(sample.map((i) => both.simple[i]))])),
    throughput: ratio(throughput(sample.map((i) => rows[i]), picks.predictor, 1).value, throughput(sample.map((i) => rows[i]), picks.simple, 1).value),
  });
  const drawn = bootstrap([index], valued, { random: seededRandom(seedOf(`${e.seed}:${name}`)), replicates: draws });
  const heads = { simple: throughput(rows, picks.simple, MIN_DONORS), predictor: throughput(rows, picks.predictor, MIN_DONORS) };
  const gain = ratio(heads.predictor.value, heads.simple.value);
  return {
    tickets: rows.length,
    errors: Object.fromEntries(Object.entries(ERRORS).map(([k, of]) => [k, { simple: of(both.simple), predictor: of(both.predictor), interval: middle95(drawn.map((d) => d[k])) }])),
    throughput: { simple: heads.simple, predictor: heads.predictor, ratio: gain, interval: gain === null ? null : middle(drawn.map((d) => d.throughput)) },
  };
}

// ---- drift ---------------------------------------------------------------------------------------
// The population stability index of `key` between two lists of rows, half a ticket added to each value's count.
function psi(before, after, key) {
  const values = [...new Set([...before, ...after].map(key))];
  const share = (rows, v) => (rows.filter((r) => key(r) === v).length + 0.5) / (rows.length + 0.5 * values.length);
  return sum(values.map((v) => { const a = share(after, v), b = share(before, v); return (a - b) * Math.log(a / b); }));
}
// -> { <route or a feature>: psi } for each input of the predictor
const driftOf = (train, rows, features) => Object.fromEntries([['route', (r) => r.route], ...features.map((f) => [f, (r) => r.features[f]])].map(([k, key]) => [k, psi(train, rows, key)]));

// ---- the report ----------------------------------------------------------------------------------
function keepWhy(holdouts, drift, t) {
  const why = [];
  for (const h of HOLDOUTS) {
    const { errors, throughput: tp } = holdouts[h];
    for (const [k, v] of Object.entries(drift[h])) if (v > t.psi_max) why.push(`drift: ${k} in the ${h} holdout moved by ${v.toFixed(3)}, above ${t.psi_max}`);
    if (errors.calibration.predictor > t.calibration_max) why.push(`calibration lost: off by ${errors.calibration.predictor.toFixed(3)} on the ${h} holdout, above ${t.calibration_max}`);
    if (!(errors.calibration.interval[1] < -ROUNDING)) why.push(`no measured gain: its calibration error on the ${h} holdout is not lower by the whole interval`);
    for (const k of Object.keys(errors)) if (k !== 'calibration' && errors[k].interval[1] > ROUNDING) why.push(`no measured gain: its ${LABEL[k]} on the ${h} holdout may be worse, by up to ${fmt(errors[k].interval[1])}`);
    if (tp.interval === null) why.push(`no measured gain: verified throughput on the ${h} holdout cannot be compared, too few tickets ran on the routes picked`);
    else if (tp.interval[0] < t.throughput_min_ratio) why.push(`no measured gain: verified throughput on the ${h} holdout may be only ${tp.interval[0].toFixed(3)} times the simple estimates', below ${t.throughput_min_ratio}`);
  }
  return why;
}

// The forecasts of evidence `e`, judged.
//   opts: draws, predictor (BOOSTED's shape)
//   -> { verdict, why: [<text>], in_use: 'simple_estimates' | null (no usable estimate), promoted: false, held: [id],
//        counts: { train, time, repo, held, left_out } | null, predictor: { name, version, features, trained, contributions },
//        cohorts: [{ kind, size, simple: { ranking: [<route>], estimates: { <route>: simpleEstimates' } } }],
//        holdouts: { time, repo } (compareOn's) | null, drift: { time, repo } | null }
export function forecastReport(e, { draws = DRAWS, predictor = BOOSTED } = {}) {
  const none = { in_use: null, promoted: false, held: [], counts: null, predictor: null, cohorts: [], holdouts: null, drift: null };
  const bad = checkForecast(e) ?? (e.digest === digestOf(e) ? null : 'digest');
  if (bad) return { verdict: 'invalid', why: [`the evidence is invalid: ${bad}`], ...none };
  const split = splitRows(e), t = e.thresholds;
  const about = { ...none, digest: e.digest, held: split.held.map((r) => r.id), counts: Object.fromEntries(Object.entries(split).map(([k, its]) => [k, its.length])),
    predictor: { name: predictor.name, version: predictor.version, features: e.features, trained: false, contributions: null } };
  const leaks = leaksOf(e);
  // Rows that leak spoil the simple estimates too, which read their issue type and size.
  if (leaks.rows.length) return { verdict: 'rejected', why: leaks.rows.map((l) => `leak: ${l.id} ${l.why}`), ...about };

  const simple = simpleEstimates(split.train, t.min_cohort);
  const routes = [...new Set(split.train.map((r) => r.route))].sort();
  const kinds = new Map(split.train.map((r) => [`${r.features.issue_type} ${r.features.size_band}`, r]));
  const cohorts = [...kinds].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => ({ kind: r.features.issue_type, size: r.features.size_band,
    simple: { ranking: rankingOf(simple, r, routes, e), estimates: Object.fromEntries(routes.flatMap((route) => { const f = simple(r, route); return f ? [[route, f]] : []; })) } }));
  const kept = { ...about, cohorts, in_use: cohorts.some((c) => c.simple.ranking.length) ? 'simple_estimates' : null };
  if (leaks.features.length) return { verdict: 'rejected', why: leaks.features.map((f) => `leak: ${f} is not known before launch`), ...kept };
  const short = shortfalls(split, e);
  if (short.length) return { verdict: 'deferred', why: short, ...kept };

  const trained = predictor.fit(split.train, e.features);
  const holdouts = Object.fromEntries(HOLDOUTS.map((h) => [h, compareOn(split[h], { simple, predictor: trained, routes, e, name: h, draws })]));
  const drift = Object.fromEntries(HOLDOUTS.map((h) => [h, driftOf(split.train, split[h], e.features)]));
  const why = keepWhy(holdouts, drift, t);
  const judged = { ...kept, predictor: { ...kept.predictor, trained: true, contributions: trained.contributions ?? null }, holdouts, drift };
  return why.length ? { verdict: 'baseline_kept', why, ...judged }
    : { verdict: 'eligible_for_confirmation', why: ['better than the simple estimates on both holdouts: eligible only for a paired trial a person approves'], ...judged };
}

// ---- rendering -----------------------------------------------------------------------------------
const LABEL = { calibration: 'calibration error', brier: 'Brier score', log_loss: 'log loss', tokens: 'error in million tokens', hours: 'error in worker hours', usd: 'error in dollars at API prices', allowance: 'error in share of allowance' };
const fmt = (v) => (v === null ? 'unknown' : v.toFixed(3));
const range = (i) => (i ? `[${fmt(i[0])}, ${fmt(i[1])}]` : 'no interval');

export function renderForecast(r) {
  const out = ['Route forecasts against what happened (frozen tickets; nothing was run)'];
  if (r.counts) {
    const c = r.counts;
    out.push(`  evidence ${r.digest}: trained on ${c.train} ticket(s), tested on ${c.time} later and ${c.repo} in held-out repos, ${c.left_out} on neither side`);
    out.push(`  Unverified work still held, in no figure: ${r.held.join(', ') || 'none'}`);
    out.push(`  predictor: ${r.predictor.name} ${r.predictor.version} on route, ${r.predictor.features.join(', ')}: ${r.predictor.trained ? 'trained for this report only' : 'not trained'}`);
  }
  for (const [route, parts] of Object.entries(r.predictor?.contributions ?? {})) out.push(`    ${route}, share of what it learnt the chance from: ${Object.entries(parts).map(([f, v]) => `${f} ${fmt(v)}`).join(', ')}`);
  for (const c of r.cohorts) {
    out.push(`  Simple estimates, ${c.kind} ${c.size}, cheapest accepted ticket first: ${c.simple.ranking.join(', ') || 'too few tickets on any route'}`);
    for (const [route, f] of Object.entries(c.simple.estimates)) {
      out.push(`    ${route}: accepted ${fmt(f.chance)}, ${fmt(f.elapsed_ms === null ? null : f.elapsed_ms / HOUR_MS)} worker hours, ${fmt(f.tokens === null ? null : f.tokens / 1e6)} million tokens, $${fmt(f.usd)}, ${fmt(f.share)} of its allowance, from ${f.tickets} ticket(s)`);
    }
  }
  for (const [h, x] of Object.entries(r.holdouts ?? {})) {
    out.push(`  ${h} holdout, ${x.tickets} ticket(s), simple estimates then predictor:`);
    for (const [k, v] of Object.entries(x.errors)) out.push(`    ${LABEL[k]} ${fmt(v.simple)}, ${fmt(v.predictor)}; difference 95% ${range(v.interval)}`);
    const { simple: s, predictor: p, ratio: gain, interval } = x.throughput;
    out.push(`    verified heads per worker hour of its picks ${fmt(s.value)} (${s.estimated} estimated), ${fmt(p.value)} (${p.estimated} estimated); ratio ${fmt(gain)}, 95% ${range(interval)}`);
    out.push(`    drift: ${Object.entries(r.drift[h]).map(([k, v]) => `${k} ${fmt(v)}`).join(', ')}`);
  }
  out.push(`  verdict: ${r.verdict}`, ...r.why.map((w) => `    ${w}`));
  return [...out, `  In use: ${r.in_use ? 'the simple estimates' : 'no estimate, so the configured order stands'}. Nothing is promoted by this report, and no start reads it.`];
}
