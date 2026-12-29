// The shadow router's economic pick for a build: every route of the person's plans that passes the hard checks,
// ranked by what an accepted build on it is expected to cost. It is recorded beside the control and Jev picks
// (model-router-observe.mjs) and starts nothing.
//
// The candidates are the Models snapshot's (models-store.mjs): each route a listed subscription covers, never a
// Fable or retired model. The policy's own candidates are not read; its `economics.order` only orders these.
// They pass model-router.mjs eligibility, and what the Models data itself holds against them.
//
// A route left is scored, lowest first, as
//   (cash + allowance_rate x allowance share x API price + value of time x time) / chance of passing
// Cash is 0: a provider that is no plan of the person's is excluded, and a plan has no cost per build. The share
// is allowance-price.mjs's. Dividing by the chance counts each likely retry once, so the price and the time are
// one attempt's. The price, time and coding score are the Models data's own at the route's exact effort, and the
// chance is this repo's measured one (model-router-chance.mjs) for the ticket's kind and difficulty. The coding
// score is recorded beside it and is no part of the sum.
//
// Nothing missing is filled in. With a setting, the ticket's kind or difficulty, or any figure of any route that
// passed missing, or prices of benchmarks that cannot be compared, the pick is the first route in the approved
// fixed order that passed, and `missing` says why; with none in the order it is a hold.
import { metered } from './bench-quota.mjs';
import { PROVIDER_OF } from './logins.mjs';
import { chanceOf, chanceSettings, finishedHere } from './model-router-chance.mjs';
import { eligibility, parseRoute, readStanding, routeId, takeSnapshot, unsure } from './model-router.mjs';
import { readBenchmarks } from './models-benchmarks.mjs';
import { FX, isFable } from './models-common.mjs';
import { sessionOwner } from './models-owner.mjs';
import { ANY_HARNESS, readModels, unlike } from './models-store.mjs';

// Each difficulty, as Jev names it, and the size bands of finished tickets its chance is taken from. No band is
// above M, the largest a worker is given, so a high one reads M's.
const BANDS = Object.freeze({ low: ['XS', 'S'], medium: ['M'], high: ['M'] });
const LEVELS = Object.keys(BANDS);
const RULE = Object.freeze({ XS: 'low', S: 'low', M: 'medium' });

// How hard a ticket is: Jev's complexity where it is sure, else by the size its triage gave it.
//   -> { level: 'low' | 'medium' | 'high' | null, from: 'jev' | 'rules', size, why_not_jev? }
export function difficultyOf(policy, assessment, projection) {
  const size = projection?.size_band ?? 'unknown';
  const why = unsure(policy, assessment);
  if (!why) return { level: assessment.complexity.value, from: 'jev', size };
  return { level: RULE[size] ?? null, from: 'rules', size, why_not_jev: assessment?.reason ?? why };
}

// ---- the candidates -------------------------------------------------------------------------------
const VENDOR = Object.fromEntries(Object.entries(PROVIDER_OF).map(([vendor, provider]) => [provider, vendor]));
const HARNESS = Object.freeze({ claude: 'claude-code' });
// The router reads each login's allowance itself, so a pool the snapshot has no reading of holds nothing here.
const holds = (reasons) => reasons.filter((why) => why !== 'pool_unread');
// Whether the effort of a route or a result is known: named, or of a model that takes none.
const effortTold = (x) => x.effort !== null || x.missing?.effort === 'not_applicable';
// How many of a route's tools and context nothing gives.
const untold = (tools, context) => Number(!tools.length) + Number(context == null);

// The routes of `models` (readModels) the person's plans cover, as model-router.mjs candidates, one for each route
// id: where several records come to one, the least held, then the one with fewer of its tools and context unknown (a
// login whose list could not be read keeps the record it had). `handling` is the policy's, by provider.
//   -> [{ route, provider, model, harness, effort, tools, data_handling, context_tokens, evidence?,
//         source: { route_id, model_id, effort, told (effortTold), held: [reason], windows } }]
export function modelsCandidates({ routes }, handling = {}) {
  const by = new Map();
  for (const r of routes) {
    if (!r.entitlements.length || r.model.lifecycle === 'retired' || isFable(r.path) || isFable(r.model.release)) continue;
    const provider = VENDOR[r.provider] ?? r.provider;
    const model = r.path.startsWith(`${provider}/`) ? r.path.slice(provider.length + 1) : r.path;
    const parts = { provider, model, harness: HARNESS[r.harness] ?? r.harness, effort: r.effort ?? 'default' };
    const route = routeId(parts);
    for (const e of r.entitlements) {
      const spent = e.windows.some((w) => !w.stale && w.used != null && w.limit != null && w.used >= w.limit);
      const held = [...new Set([...holds(e.held), ...r.catalogue_held, ...(spent ? ['allowance_exhausted'] : []), ...(parseRoute(route) ? [] : ['route_unnamed'])])];
      const had = by.get(route);
      if (had && (had.source.held.length - held.length || untold(had.tools, had.context_tokens) - untold(r.tools, r.context)) <= 0) continue;
      by.set(route, { ...parts, route, tools: r.tools.map((t) => t.toLowerCase()), data_handling: handling[provider] ?? null, context_tokens: r.context,
        ...(e.expires_at ? { evidence: { verified_at: e.observed_at, expires_at: e.expires_at } } : {}),
        source: { route_id: r.id, model_id: r.model_id, effort: r.effort, told: effortTold(r), held, windows: e.windows } });
    }
  }
  return [...by.values()].sort((a, b) => (a.route < b.route ? -1 : 1));
}

// ---- the figures ----------------------------------------------------------------------------------
const round = (n) => (n == null ? null : Math.round(n * 1e6) / 1e6);
const known = (f) => (f?.value != null ? f : null);

// What the Models data and the snapshot say of candidate `c`, each figure with its date, null where there is none.
// Two efforts nobody told are no proof they are the same one, so such a route has no measured figure.
function figuresOf(c, benchmarks, snapshot) {
  const at = benchmarks.models.find((m) => m.id === c.source.model_id)?.efforts.find((e) => e.effort === c.source.effort);
  const found = at?.result ? Object.values(benchmarks.results).flat().find((r) => r.id === at.result) : null;
  const [row, result] = found && c.source.told && effortTold(found) ? [at, found] : [null, null];
  const [index, cost, time] = ['coding_index', 'cost_per_task', 'time_per_task'].map((k) => known(row?.[k]));
  const fx = cost ? (cost.currency === 'GBP' ? { gbp: 1, as_of: null } : FX[cost.currency] ?? null) : null;
  const price = snapshot.provenance[c.route].allowance_price;
  return {
    result,
    figures: {
      route_id: c.source.route_id,
      measured: result ? { result: result.id, source: result.source.attribution ?? result.source.site, as_of: result.as_of, basis: result.basis, version: result.version, harness: result.harness } : null,
      coding_index: index?.value ?? null,
      price: cost ? { micro: cost.value, currency: cost.currency, gbp: fx ? round((cost.value / 1e6) * fx.gbp) : null, fx_as_of: fx?.as_of ?? null, ...(cost.caveat ? { caveat: true } : {}) } : null,
      time_s: time?.value ?? null,
      allowance: { share: price.share, window: price.window, why: price.why, as_of: price.as_of,
        windows: c.source.windows.map(({ window, used, limit, unit, resets_at, observed_at, stale }) => ({ window, used, limit, unit, resets_at, observed_at, stale })) },
    },
  };
}

// What the ranking reads beside the policy: this computer's Models data and `state`'s finished tickets. What cannot
// be read is said, never thrown.  -> { state, rev, at, routes, benchmarks, results, chance }
export function readEconomics(state, { dir, now = Date.now() } = {}) {
  const none = (why) => ({ state: why, rev: null, at: null, routes: [], benchmarks: null, results: null, chance: null });
  const { owner, state: named } = sessionOwner();
  if (!owner) return none(named);
  let models;
  let benchmarks;
  try { models = readModels(owner, { usage: dir, now }); benchmarks = readBenchmarks(owner, { usage: dir, now }); } catch { return none('unreadable'); }
  if (models.state !== 'current') return none(models.state);
  let results = null;
  try { results = finishedHere(state); } catch { /* every chance is then unknown */ }
  const chance = chanceSettings(dir);
  return { state: models.state, rev: models.rev, at: models.at, routes: models.routes, benchmarks, results, chance: chance.invalid ? null : chance };
}

// The candidates of `data` (readEconomics) read once for every ticket ranked at `now`. A route the other picks'
// `snapshot` (takeSnapshot) holds stands here as it does there, and a login is read once.
//   opts: now, startedAt, and takeSnapshot's own
//   -> what rankRoutes takes, with `figures`, every candidate's (figuresOf), the settings and where they came from,
//      which is recorded once beside the rankings made of it
export function prepareRanking(loaded, data, { snapshot: seen = null, standing = readStanding, now = Date.now(), ...opts } = {}) {
  const economics = loaded.policy.economics ?? {};
  const candidates = modelsCandidates(data, economics.data_handling);
  // A Claude or Codex standing is its login's, so one the snapshot holds stands for each route on that login.
  const logins = new Map(loaded.policy.candidates.filter((c) => metered(c.provider) && seen?.routes[c.route]).map((c) => [c.provider, seen.routes[c.route]]));
  const once = (c, at, o) => {
    if (!metered(c.provider)) return seen?.routes[c.route] ?? standing(c, at, o);
    if (!logins.has(c.provider)) logins.set(c.provider, standing(c, at, o));
    return logins.get(c.provider);
  };
  const policy = { ...loaded.policy, candidates };
  const snapshot = takeSnapshot({ policy, digest: loaded.digest }, { ...opts, now, standing: once });
  const read = new Map(candidates.map((c) => [c.route, figuresOf(c, data.benchmarks, snapshot)]));
  return { policy, economics, candidates, snapshot, data, read, now,
    figures: { models: { state: data.state, rev: data.rev, at: data.at }, snapshot: { id: snapshot.id, at: snapshot.at, timing: snapshot.timing },
      settings: { value_of_time_gbp_per_hour: economics.value_of_time_gbp_per_hour ?? null, allowance_rate: economics.allowance_rate ?? null },
      routes: Object.fromEntries([...read].map(([route, r]) => [route, r.figures])) } };
}

// ---- the ranking ----------------------------------------------------------------------------------
// What an accepted build is expected to cost, by the rule at the top of this file, from one attempt's `gbp` (API price)
// and `hours`, its plan's allowance `share` and its `chance`. A figure that is missing leaves null what needs it.
//   -> { parts: { cash_gbp, allowance_gbp, time_gbp } of one attempt, per: (n) => n for each accepted build, score }
export function expectedCost({ gbp, hours, share, chance }, { value_of_time_gbp_per_hour: value, allowance_rate: rate }) {
  const parts = { cash_gbp: 0, allowance_gbp: rate == null || gbp == null || share == null ? null : rate * share * gbp,
    time_gbp: value == null || hours == null ? null : value * hours };
  // A route none of whose builds passed first time has no expected cost, and comes after every one that has.
  const per = (n) => (n == null || !chance ? null : n / chance);
  return { parts, per, score: per(parts.allowance_gbp == null || parts.time_gbp == null ? null : parts.cash_gbp + parts.allowance_gbp + parts.time_gbp) };
}

// One route's score at difficulty `level`, with what it is made of, and which of its figures are missing.
function scoreOf(ready, route, { level, kind }) {
  const { data, economics, now } = ready;
  const { coding_index, price, time_s, allowance } = ready.read.get(route).figures;
  // Tickets of any band this difficulty reads are its own.
  const own = level && kind && data.results && data.chance ? data.results.map((r) => (BANDS[level].includes(r.difficulty) ? { ...r, difficulty: level } : r)) : null;
  const c = own ? chanceOf(own, { route, kind, difficulty: level }, { settings: data.chance, now }) : null;
  const chance = c?.chance ?? null;
  const missing = Object.entries({ coding_index, price: price?.gbp, time: time_s, allowance: allowance.share, chance }).filter(([, v]) => v == null).map(([k]) => k);
  const hours = time_s == null ? null : time_s / 3600;
  const { parts, per, score } = expectedCost({ gbp: price?.gbp, hours, share: allowance.share, chance }, economics);
  return {
    route, score, missing,
    attempt: { ...parts, hours },
    expected: { attempts: per(1), gbp: per(parts.allowance_gbp == null ? null : parts.cash_gbp + parts.allowance_gbp), hours: per(hours) },
    chance: c ? { value: c.chance, status: c.status, tickets: c.tickets, accepted: c.accepted, minimum: c.minimum, from: c.from, to: c.to } : null,
  };
}
const rounded = ({ attempt, expected, score, ...row }) => ({ ...row, score: round(score),
  ...Object.fromEntries(Object.entries({ attempt, expected }).map(([k, o]) => [k, Object.fromEntries(Object.entries(o).map(([f, n]) => [f, round(n)]))])) });

// What keeps every route from being scored, whatever each one's own figures are.
function gapsOf(ready, eligible, kind) {
  const results = eligible.map((e) => ready.read.get(e.route).result).filter(Boolean);
  return [
    ...['value_of_time_gbp_per_hour', 'allowance_rate'].filter((k) => ready.economics[k] === undefined),
    ...(kind ? [] : ['kind']),
    ...(ready.data.results ? [] : ['finished_tickets']), ...(ready.data.chance ? [] : ['chance_settings']),
    ...(results.length > 1 && unlike(results, ANY_HARNESS).length ? ['comparable_figures'] : []),
  ];
}

// One ticket's economic pick.
//   ready: prepareRanking's; projection: the ticket's (model-router-classify.mjs project), or null; assessment: Jev's, or
//   null; sensitivity: as model-router.mjs eligibility takes it
//   -> { route: <route id> | null, basis: 'score' | 'fixed_order' | 'hold', reason, missing, kind, difficulty (difficultyOf's),
//        first_at: { <level>: the route that would come first at that difficulty, null where none can be scored },
//        ranked: [scoreOf's], in the order picked by, excluded: [{ route, reasons }] }
export function rankRoutes(ready, { projection = null, assessment = null, sensitivity = null } = {}) {
  const { policy, economics, candidates, snapshot, data } = ready;
  const heldBy = new Map(candidates.map((c) => [c.route, c.source.held]));
  const rows = eligibility(policy, snapshot, { sensitivity }).map((e) => ({ route: e.route, reasons: [...new Set([...e.excluded, ...heldBy.get(e.route)])] }));
  const eligible = rows.filter((e) => !e.reasons.length);
  const kind = projection && projection.issue_type !== 'unknown' ? projection.issue_type : null;
  const difficulty = difficultyOf(policy, assessment, projection);
  const place = (route) => { const i = (economics.order ?? []).indexOf(route); return i < 0 ? Infinity : i; };
  const inOrder = (a, b) => (place(a.route) === place(b.route) ? 0 : place(a.route) - place(b.route));
  const byScore = (a, b) => ((a.score ?? Infinity) === (b.score ?? Infinity) ? inOrder(a, b) : (a.score ?? Infinity) - (b.score ?? Infinity));
  const gaps = gapsOf(ready, eligible, kind);
  const at = (level) => eligible.map((e) => scoreOf(ready, e.route, { level, kind }));
  const whole = (scored) => !gaps.length && scored.every((r) => !r.missing.length);

  const scored = at(difficulty.level);
  const missing = [...gaps, ...(difficulty.level ? [] : ['difficulty']), ...new Set(scored.flatMap((r) => r.missing))];
  const complete = eligible.length > 0 && !missing.length;
  const ranked = [...scored].sort(complete ? byScore : inOrder);
  const first_at = Object.fromEntries(LEVELS.map((level) => {
    const there = at(level);
    const best = whole(there) ? there.sort(byScore)[0] : null;
    return [level, best?.score != null ? best.route : null];
  }));
  const pick = () => {
    if (data.state !== 'current') return { route: null, basis: 'hold', reason: `models_${data.state}` };
    if (!eligible.length) return { route: null, basis: 'hold', reason: 'none_eligible' };
    if (complete) return ranked[0].score == null ? { route: null, basis: 'hold', reason: 'none_passes' } : { route: ranked[0].route, basis: 'score', reason: 'lowest_expected_cost' };
    if (!economics.order) return { route: null, basis: 'hold', reason: 'order_absent' };
    return place(ranked[0].route) === Infinity ? { route: null, basis: 'hold', reason: 'none_in_order' } : { route: ranked[0].route, basis: 'fixed_order', reason: 'figures_missing' };
  };
  return { ...pick(), missing: eligible.length ? missing : [], kind, difficulty, first_at, ranked: ranked.map(rounded), excluded: rows.filter((e) => e.reasons.length) };
}
