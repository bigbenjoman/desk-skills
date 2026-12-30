// The desk app's Models reads, for desk-ui.mjs: one owner's Models snapshot (models-store.mjs), the
// shadow router's policy and its recorded decisions, a page at a time. Each only reads: none starts a
// model, probes a login, reserves anything or changes a policy.
//
//   GET /api/models?order=&view=&harness=&provider=&weights=&runnable=&lifecycle=   the catalogue, a model an item
//   GET /api/models/<model id>             one model: its routes, their entitlements, its pools and evidence
//   GET /api/compare?ids=<id>,…&order=&harness=&basis=   up to MAX_COMPARE side by side, in the order asked for, each
//                                          a route id or a model at one effort (`<model id>:<effort>`, none where
//                                          its result gives none)
//   GET /api/decisions?of=routing          what the shadow router would have chosen for each new build, newest first, with
//                                          what its session `ran` on
//   GET /api/decisions?of=stages           the same for every stage ahead of each ticket a pass judged (stageDecisions);
//                                          `observer` on both is whether it is recording now (recording), and `silent` each
//                                          repo it is on for and has recorded nothing of for a day while workers started,
//                                          with the last error (model-router-observer-run.mjs silentRepos)
//   GET /api/performance?month=&activity=&host=&repo=&size=&harness=&effort=   what the owner's attempts came to, a route an item
//   GET /api/policy                        the shadow router's candidates, in its order, its rules, and how far a live
//                                          trial of it has got (model-router-pilot.mjs trialProgress), null with none
//   GET /api/sources                       where all of it comes from: each source's last good reading and what is wrong with it
//
// Each answers { v, rev, asOf, stale, state, items, next, total }, with more beside them where a read
// says so. `rev` names what was read, `asOf` when that was put in force (the newest decision's time, when the
// policy's file was last written, and when the month's last attempt ended), `stale` whether it cannot be trusted or, but for those three, is over STALE_MS old, and
// `next` the cursor of the next page (?cursor=, with the same other parameters), null on the last. `state` is
// `current` (`applied` or `reversed` for performance), else why there is nothing: `absent`, `unreadable` or
// `owner_unset`. `limit` is 1 to MAX_LIMIT. A cursor holds the revision and a hash of the order it was cut
// from: once either has moved it is refused, so no row is skipped or given twice.
// Every read takes `owner`, which may only be the owner this computer reads for (sessionOwner): any
// other is answered as an id nobody has is, so neither says the other exists.
//
// The figures ranked are three observations of one model at one effort: `coding_index` in `points`,
// `cost_per_task` in `micro` of its currency, `time_per_task` in `seconds`. An order weighs them by
// ORDERS, cost and time on a log scale, each placed between the best and worst of the models the owner
// can run, or of every model where those do not differ or none can be run. A model beyond them ranks by how far, and its score
// is shown as 0 or 100. Only results measured alike (models-store.mjs unlike) and in one currency are ranked: an
// independent benchmark's before a provider's own, then the newest observed. A model with a figure missing, or
// measured otherwise, has no score and comes last. An estimate, or a figure whose source's rights have ended, is
// evidence of its model alone: it is no measurement, in the ranks, a comparison or a verdict.
// harness=any ranks results of every harness together, for an index that scores each model in one of its own:
// each row still says which. A model measured at one effort in several keeps the one that does best in the order
// asked for. `scores_read_at` is the day the newest set of scores ranked was read, never when it was imported.
// A figure from a public archive's copy (models-archive.mjs) is dated history while its source has later scores: it is
// shown under its own date, and is no part of the ranking or that day.
// Costs stay in their own currency, with FX beside them to show them in pounds.
//
// A comparison of models at an effort gives the figures the catalogue shows for the same order and harness, what an
// EXAMPLE task costs at each one's list price, and, with basis=desk, what this computer's own work on each came to
// in the last whole month (usage-ledger.mjs planCosts). Work is one model's only where every run of its ticket was.
//
// A local run is an observation of `local_total_speed` in `tokens_per_second` with its `run`
// (models-store.mjs RUN), and a build's published size is one with a `run` of its build and weights alone and no speed
// (models-speeds.mjs). view=local gives every open-weight model one verdict for LOCAL
// (local-inference.mjs localVerdict). It also gives each model Arena's coding score where Arena has one (models-arena.mjs),
// `arena` { score, low, high, rank }, with `arena` beside the items saying whose board it is and its day, null with none
// kept. A model only Artificial Analysis's list holds has a row there too, where Arena says its weights are open. No
// verdict, rank or order goes by that score.
//
// A route says what its plan's allowance was last read as (`quota`: `read`, `stale` or `unread`, null where no plan
// covers it) and when its price last moved, for REPRICED_MS. One of a retired model can never be run.
// In a model's detail it also has `catalogue_held`, the part of `held` that is its sources' lists', `listings`, what each source that lists its path says of it (listingsOf), `list_price`,
// what desk's own undated list charges for it (worker-cost.mjs listPrices), and `last_start`, null where the ledger
// holds none, with why in `missing` where which repos to look in is not known.
//
// A source is { id, kind, status, code, good_at, until, retry_at, attribution, licence, site }, with `plan`, `of` and
// `short` (how many of its `of` accounts are at that status) on a quota's. `kind` is `scores`, `speeds`, `ratings`
// (Arena's), `models`, `tariffs`, `quota` or `outcomes`; `status` `ok`, `stale`, `offline`, `limited` (asked to wait until
// `retry_at`), `refused` (a sign-in or its rights), `failed` (what came back could not be used), `unread` or
// `missing`. `good_at` is its last good reading, which a failure never moves (for scores and speeds the day they are of, not of their import), and `until` how long that stands.
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { atCacheShare, costBill } from './costs.mjs';
import { addMonths } from './day-keys.mjs';
import * as E from './desk-env.mjs';
import { legacyIdentity } from './launched-model.mjs';
import { LOCAL, hostMemory, localVerdict, sourceOf } from './local-inference.mjs';
import { readSubscriptions, subscriptionPools } from './logins.mjs';
import { ARENA, ARENA_SITE, isOpen, matchBoard, nameOf } from './models-arena.mjs';
import { FEEDS, readCatalogue } from './models-catalogue.mjs';
import { FX, isFable, iso, over as past, site } from './models-common.mjs';
import { GENERAL } from './models-general.mjs';
import { sessionOwner } from './models-owner.mjs';
import { SIZES } from './desk-q-eta.mjs';
import { ANY_HARNESS, LIFECYCLES, TRUST, UUID, effortAt, readCrosswalk, readModels, unlike } from './models-store.mjs';
import { usageDir } from './usage-files.mjs';
import { listPrices } from './worker-cost.mjs';

const V = 1;
const LIMIT = 100, MAX_LIMIT = 200, MAX_COMPARE = 4;
// Two days: the catalogue is read once a day, so one missed read is not yet old.
const STALE_MS = 2 * 24 * 60 * 60 * 1000;
// How long a price move is said beside its route: a month, as a plan or a budget is set by one.
const REPRICED_MS = 30 * 24 * 60 * 60 * 1000;
// Each order's weights, of 100.
const ORDERS = {
  balance: { coding_index: 50, cost: 25, time: 25 },
  quality: { coding_index: 80, cost: 10, time: 10 },
  cost: { coding_index: 30, cost: 60, time: 10 },
  speed: { coding_index: 30, cost: 10, time: 60 },
};
const FIGURES = { coding_index: ['coding_index', 'points'], cost: ['cost_per_task', 'micro'], time: ['time_per_task', 'seconds'] };
// The name desk starts a worker on where a repo's config names no other.
const DEFAULT_MODEL = 'opus';
// The task a cache assumption is priced on: one size for every model, with no cache writes, its input sent over
// requests each short enough for a model's standard price, never the higher one some charge for a long prompt.
const EXAMPLE = { input: 1_000_000, output: 100_000 };
// The runs a model's own results need before a rate is given from them.
const MIN_RUNS = 20;
const VERDICTS = ['passes', 'fast_no_score', 'too_slow', 'not_tested', 'too_big'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// What a performance filter names an attempt by where nothing was recorded.
const UNKNOWN = 'unknown';

// A model at one effort, from its id in a comparison, or null.
const variantOf = (id) => { const [model_id, effort, ...rest] = id.split(':'); return UUID.test(model_id) && !rest.length && (effort === '' || NAME.test(effort ?? '')) ? { model_id, effort: effort || null } : null; };
const oneOf = (...list) => (v) => list.includes(v);
const PAGED = { limit: (v) => /^[1-9]\d{0,2}$/.test(v) && Number(v) <= MAX_LIMIT, cursor: () => true };
const PARAMS = {
  models: { ...PAGED, order: oneOf(...Object.keys(ORDERS)), view: oneOf('local'), harness: oneOf('any'), provider: (v) => NAME.test(v), weights: oneOf('open', 'closed'), runnable: oneOf('true', 'false'),
    lifecycle: oneOf(...LIFECYCLES) },
  model: {},
  compare: { ids: (v) => { const ids = v.split(','); return ids.length <= MAX_COMPARE && new Set(ids).size === ids.length && ids.every((id) => UUID.test(id) || variantOf(id)); },
    order: oneOf(...Object.keys(ORDERS)), harness: oneOf('any'), basis: oneOf('desk') },
  decisions: { ...PAGED, of: oneOf('routing', 'stages') },
  performance: { ...PAGED, month: (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v), activity: oneOf('build', 'review'), host: oneOf('mac', 'cloud'), repo: (v) => SLUG.test(v), size: oneOf(...SIZES, UNKNOWN),
    harness: oneOf('claude', 'codex'), effort: (v) => NAME.test(v) },
  policy: PAGED,
  sources: PAGED,
};

class Refused extends Error { constructor(...refuse) { super(refuse[1]); this.refuse = refuse; } }
const notFound = () => new Refused(404, 'not_found', 'No such record.');
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
const byText = (a, b) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : a < b ? -1 : 1);
const largest = (a, b) => (a === b ? 0 : a == null ? 1 : b == null ? -1 : b - a);
const oldest = (list) => list.filter(Boolean).reduce((a, b) => (a && Date.parse(a) <= Date.parse(b) ? a : b), null);
const newest = (list) => list.filter(Boolean).reduce((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);

// ---- the request ---------------------------------------------------------------------------------------
// The read a path is, with a model's id from it, or null.
function readOf(path) {
  const id = /^\/api\/models\/([^/]+)$/.exec(path)?.[1];
  if (id) return { read: 'model', id };
  const read = path.slice('/api/'.length);
  return read !== 'model' && Object.hasOwn(PARAMS, read) ? { read } : null;
}
// A read's parameters, each named once and valid, or refused.
function paramsOf(read, query, owner) {
  const given = [...new URLSearchParams(query)];
  if (given.some(([k, v]) => k === 'owner' && v !== owner)) throw notFound();
  const known = { ...PARAMS[read], owner: () => true };
  for (const [k, v] of given) {
    if (!Object.hasOwn(known, k)) throw new Refused(400, 'filter', `This read takes only ${Object.keys(known).join(', ')}.`);
    if (given.filter(([x]) => x === k).length > 1 || !known[k](v)) throw new Refused(400, k === 'cursor' || k === 'limit' ? k : 'filter', `${k} is not one this read takes.`);
  }
  return Object.fromEntries(given);
}
function cursorOf(text) {
  try {
    const c = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (/^[A-Za-z0-9_-]{1,200}$/.test(text) && Array.isArray(c) && c.length === 3 && typeof c[0] === 'string' && typeof c[1] === 'string' && Number.isSafeInteger(c[2]) && c[2] > 0) return c;
  } catch { /* refused below */ }
  throw new Refused(400, 'cursor', 'cursor is not one this read gave.');
}

// One page of `items`, which are in their order, read from `from` ({ rev, asOf, state, stale? }).
function page(read, params, items, from, now, more = {}) {
  const { cursor, limit, owner, ...asked } = params;
  const sig = hash([read, Object.entries(asked).sort(([a], [b]) => byText(a, b)), items.map((i) => i.id)]);
  let at = 0;
  if (cursor !== undefined) {
    const [rev, was, start] = cursorOf(cursor);
    if (rev !== String(from.rev) || was !== sig) throw new Refused(409, 'cursor_stale', 'The list has changed since this cursor was given. Read it again from the start.');
    if (start >= items.length) throw new Refused(400, 'cursor', 'cursor is not one this read gave.');
    at = start;
  }
  const end = at + Number(limit ?? LIMIT);
  return { v: V, rev: from.rev, asOf: from.asOf, stale: from.stale ?? !(Date.parse(from.asOf) > now - STALE_MS), state: from.state,
    items: items.slice(at, end), next: end < items.length ? Buffer.from(JSON.stringify([String(from.rev), sig, end])).toString('base64url') : null, total: items.length, ...more };
}

// ---- the figures ---------------------------------------------------------------------------------------
const newer = (a, b) => byText(b.as_of, a.as_of) || byText(b.captured_at, a.captured_at) || byText(a.id, b.id);
const isMeasured = (o, now) => o.basis !== 'estimate' && !past(o.source.rights_until, now);

// Whether observation `o` is of an archived copy older than the scores its source has among `usable`. One read from the
// source itself on the copy's own day is the later.
function historyIn(usable) {
  const last = new Map();
  for (const { o, kind } of usable) {
    if (kind !== 'coding_index' || o.value == null) continue;
    const key = `${site(o.source.url)} ${!!o.source.archive}`;
    last.set(key, Math.max(last.get(key) ?? -Infinity, Date.parse(o.as_of)));
  }
  const since = (o, archived) => last.get(`${site(o.source.url)} ${archived}`) ?? -Infinity;
  return (o) => !!o.source.archive && (since(o, true) > Date.parse(o.as_of) || since(o, false) >= Date.parse(o.as_of));
}

// What was measured of each model at each effort, by model id: a row for each source, basis, harness and its
// version, benchmark version and route, its figures the newest of each kind. A figure with no value is left out, never
// read as zero, and where the reading that gave the index has none for its cost or time, no older one stands in.
// Archived figures that are `history` (historyIn) have a row of their own.
function measured(observations, now) {
  const kindOf = (o) => Object.keys(FIGURES).find((k) => FIGURES[k][0] === o.metric && FIGURES[k][1] === o.unit && (k === 'cost') === (o.currency != null));
  const usable = observations.filter((o) => isMeasured(o, now)).map((o) => ({ o, kind: kindOf(o) })).filter((x) => x.kind), isHistory = historyIn(usable);
  const rows = [...Map.groupBy(usable, ({ o }) => JSON.stringify([o.model_id, o.effort, o.harness, o.harness_version, o.metric_version, o.route_id, o.basis, o.source.url, isHistory(o)])).entries()].flatMap(([key, xs]) => {
    const pick = (k) => xs.filter((x) => x.kind === k && x.o.value != null).map((x) => x.o).sort(newer)[0] ?? null;
    const index = pick('coding_index');
    const beside = (k) => {
      const o = pick(k), blank = index && xs.some((x) => x.kind === k && x.o.value == null && x.o.as_of === index.as_of);
      return o && blank && Date.parse(o.as_of) < Date.parse(index.as_of) ? null : o;
    };
    const [cost, time] = ['cost', 'time'].map(beside);
    const used = [index, cost, time].filter(Boolean);
    return !used.length ? [] : { key, history: isHistory(used[0]), model_id: used[0].model_id, route_id: used[0].route_id, effort: used[0].effort, harness: used[0].harness, version: used[0].metric_version, basis: used[0].basis ?? 'unstated',
      missing: { version: used[0].missing?.metric_version, harness: used[0].missing?.harness },
      coding_index: index?.value ?? null, cost_micro: cost?.value ?? null, currency: cost?.currency ?? null, cost_caveat: cost?.caveat === true, time_s: time?.value ?? null,
      as_of: oldest(used.map((o) => o.as_of)), source: sourceOf(used[0]), dates: { index: index?.as_of ?? null, cost: cost?.as_of ?? null } };
  });
  return Map.groupBy(rows, (r) => r.model_id);
}
// Whether row `r` was measured as `basis` (basisOf) was, where anything is ranked.
const alike = (r, basis) => !!basis && !r.history && !unlike([r, basis], basis.fields).length;
// The row every one ranked must be like, with the currency ranked and the `fields` they must share (unlike's own
// unless given), or null where none can be. Of those measured on one day, it is one that the most others are like.
function basisOf(measuredRows, fields) {
  const rows = measuredRows.filter((r) => !r.history);
  const kindOf = (r) => JSON.stringify([r.source.site, r.version, r.basis, r.harness]);
  const sizes = Map.groupBy(rows, kindOf), size = (r) => sizes.get(kindOf(r)).length;
  const last = (list, date) => list.filter((r) => r.dates[date]).sort((a, b) => TRUST.indexOf(a.basis) - TRUST.indexOf(b.basis) || byText(b.dates[date], a.dates[date]) || byText(b.version, a.version)
    || size(b) - size(a) || byText(kindOf(a), kindOf(b)) || byText(a.currency, b.currency))[0];
  const top = last(rows.filter((r) => alike(r, { ...r, fields })), 'index');
  if (!top) return null;
  const basis = { ...top, fields };
  return { ...basis, currency: last(rows.filter((r) => alike(r, basis)), 'cost')?.currency ?? null };
}
// A cost or time of zero has no place on a log scale, so it ranks as missing.
const rankable = (r, basis) => alike(r, basis) && r.coding_index != null && r.cost_micro > 0 && r.currency === basis.currency && r.time_s > 0;

// A row's place in each figure, more being better, and the least and most of each over `rows`.
const PLACE = { coding_index: (r) => r.coding_index, cost: (r) => -Math.log(r.cost_micro), time: (r) => -Math.log(r.time_s) };
const spansOf = (rows) => Object.fromEntries(Object.entries(PLACE).map(([k, f]) => [k, rows.reduce(([lo, hi], r) => [Math.min(lo, f(r)), Math.max(hi, f(r))], [Infinity, -Infinity])]));

// score(row) in `order`, 0 to 100 for a row within `rows` and past either for one beyond them, which is what
// ranks it; null where it cannot be told.
function scorer(order, rows, basis) {
  const spans = spansOf(rows);
  const part = (k, r) => { const [lo, hi] = spans[k]; return hi > lo ? (PLACE[k](r) - lo) / (hi - lo) : 1; };
  return (r) => (!rows.length || !rankable(r, basis) ? null : Object.entries(ORDERS[order]).reduce((n, [k, w]) => n + w * part(k, r), 0));
}
// What is shown of it. An effort carries both, as only the exact one still ranks two past the same end.
const shown = (exact) => (exact == null ? null : Math.round(Math.max(0, Math.min(100, exact)) * 100) / 100);

// ---- the catalogue -------------------------------------------------------------------------------------
// Whether a route is on a subscription that covers it, whatever is left of its allowance now.
const covers = (e) => e.held.every((why) => why === 'pool_unread');
const covered = (r) => r.entitlements.some(covers);
// The subscriptions that cover it, each kind and plan once.
const plansOf = (r) => [...new Map(r.entitlements.filter(covers).map((e) => [`${e.subscription.kind} ${e.plan}`, { kind: e.subscription.kind, plan: e.plan }])).values()];
const retired = (r) => r.model.lifecycle === 'retired';
// Whether it can be run: covered, not held by the catalogues that have listed it, and of a model still offered.
const canRun = (r) => covered(r) && !r.catalogue_held.length && !retired(r);
const byEffort = (a, b) => effortAt(a.effort) - effortAt(b.effort) || byText(a.effort, b.effort);
// What an allowance's windows were last read as, the best of several first.
const READINGS = ['read', 'stale', 'unread'];
const readingOf = (windows) => (!windows.length || windows.some((w) => w.used == null) ? 'unread' : windows.some((w) => w.stale) ? 'stale' : 'read');
// Snapshot `s` with each route's `quota`: the best reading of the allowances it can draw on.
function withQuota(s) {
  return { ...s, routes: s.routes.map((r) => ({ ...r, quota: r.entitlements.filter(covers).map((e) => readingOf(e.windows)).sort((a, b) => READINGS.indexOf(a) - READINGS.indexOf(b))[0] ?? null })) };
}
const routeLine = (r, now) => ({ id: r.id, provider: r.provider, path: r.path, effort: r.effort, harness: r.harness, region: r.region, tools: r.tools, covered: covered(r), runnable: canRun(r), plans: plansOf(r),
  held: [...r.held, ...(retired(r) ? ['model_retired'] : [])], quota: r.quota, price_changed_at: r.price_changed_at && Date.parse(r.price_changed_at) > now - REPRICED_MS ? r.price_changed_at : null });
const modelLine = (m, routes) => ({ id: m.id, publisher: m.publisher, release: m.release, lifecycle: m.lifecycle, weights: m.weights, weight_licence: m.weight_licence,
  runnable: routes.some(canRun), prohibited: isFable(m.release) });
const figuresOf = (r) => ({ effort: r.effort, measured: true, harness: r.harness, version: r.version, basis: r.basis, coding_index: r.coding_index, cost_micro: r.cost_micro, currency: r.currency, cost_caveat: r.cost_caveat, time_s: r.time_s,
  as_of: r.as_of, source: r.source });
const UNMEASURED = { measured: false, harness: null, version: null, basis: null, coding_index: null, cost_micro: null, currency: null, cost_caveat: false, time_s: null, as_of: null, source: null };

// One row for each effort a model was measured at, one like those ranked first and history last, then the best by `score`
// where one is given, the most trusted and the fullest, and one for each effort only its routes have, which reads as not measured.
function effortsOf(rows, routes, basis, score = () => null) {
  const full = (r) => [r.coding_index, r.cost_micro, r.time_s].filter((v) => v != null).length;
  const best = [...Map.groupBy(rows, (r) => r.effort).values()].map((rs) => rs.sort((a, b) => alike(b, basis) - alike(a, basis) || a.history - b.history
    || rankable(b, basis) - rankable(a, basis) || largest(score(a), score(b)) || TRUST.indexOf(a.basis) - TRUST.indexOf(b.basis) || full(b) - full(a) || byText(b.as_of, a.as_of) || byText(a.key, b.key))[0]);
  const have = new Set(best.map((r) => r.effort));
  const none = [...new Set(routes.map((r) => r.effort))].filter((e) => e !== null && !have.has(e));
  return { best, none: none.map((effort) => ({ effort, ...UNMEASURED })) };
}

// ---- eight agents on one Mac ---------------------------------------------------------------------------
const NO_RUN = { verdict: 'not_tested', memory_gb: null, weights_gb: null, context_gb: null, total_tokens_per_second: null, tokens_per_second_each: null, at_most: false, tested_agents: null,
  context_per_agent: null, build: null, host: null, host_gb: null, as_of: null, source: null, size_source: null };
// The context each agent has in the test a row shows, where a model was tested with it.
const CONTEXT = 16384;
// Where an engine's release sorts: [major, minor, patch, 1 for a release or 0 for a build made on the way to it], zeros where it is not one.
const releaseOf = (v) => { const [, ...n] = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(v ?? '') ?? [null, 0, 0, 0, '-']; return [...n.slice(0, 3).map(Number), n[3] === '' ? 1 : 0]; };
const byRelease = (a, b) => { const [x, y] = [a, b].map((o) => releaseOf(o.metric_version)); return x.map((n, i) => y[i] - n).find((d) => d !== 0) ?? 0; };
// Which of a model's speed tests comes first: eight agents, then CONTEXT or else the most, the Mac asked about or else the
// nearest above it, any preset before the fast one, the newest release, and the last measured.
const COMES_FIRST = [
  ({ run: r }) => (r.agents === LOCAL.agents ? 0 : r.agents > LOCAL.agents ? 1 : 2),
  ({ run: r }) => (r.context_per_agent === CONTEXT ? -Infinity : -(r.context_per_agent ?? 0)),
  ({ run: r }) => { const gb = hostMemory(r.host); return gb == null ? Infinity : gb >= LOCAL.memory_gb ? gb : 1e6 - gb; },
  ({ run: r }) => (r.preset === 'fast' ? 1 : 0),
];
const byTest = (a, b) => COMES_FIRST.map((of) => [of(a), of(b)]).reduce((d, [x, y]) => d || (x === y ? 0 : x < y ? -1 : 1), 0) || byRelease(a, b) || newer(a, b);
// What makes two runs the same test. One its source gave no id for is a test of its own.
const testOf = ({ run: r, ...o }) => JSON.stringify([r.agents, r.context_per_agent, r.host, r.build, r.preset, r.setup, o.metric_version, o.harness, o.basis, site(o.source.url), r.row === undefined ? o.id : null]);
// The speed test a row shows, of `tests`, at the average of its runs; undefined with none.
function testShown(tests) {
  const top = [...tests].sort(byTest)[0];
  if (!top) return undefined;
  const runs = tests.filter((o) => testOf(o) === testOf(top));
  // Rounded, so an average that is the pass mark never falls just short of it.
  return { ...top, value: Number((runs.reduce((n, o) => n + o.value, 0) / runs.length).toFixed(3)) };
}
// How a model does on one Mac, by its `runs`: the speed test a row shows with its build's published size, or its smallest
// copy where none was tested. One whose smallest copy is over the Mac's memory is too big, whatever was tested.
function localOf(runs, scored) {
  const last = [...runs].sort(newer), weighed = last.filter((o) => o.run.weights_gb != null);
  const sizeOf = new Map(weighed.filter((o) => o.value == null && o.run.build != null).reverse().map((o) => [o.run.build, o]));
  const sizeFor = (o) => sizeOf.get(o.run.build) ?? null, gbOf = (o) => o.run.weights_gb ?? sizeFor(o)?.run.weights_gb ?? null;
  // Of one build, only the size read last counts.
  const smallest = weighed.filter((o) => o.value != null || o.run.build == null || sizeFor(o) === o).sort((a, b) => a.run.weights_gb - b.run.weights_gb)[0];
  const test = smallest?.run.weights_gb > LOCAL.memory_gb ? undefined : testShown(last.filter((o) => o.value != null && !(gbOf(o) > LOCAL.memory_gb)));
  const shownRun = test ?? smallest ?? last[0];
  return shownRun ? localVerdict(shownRun, scored, sizeFor(shownRun)) : NO_RUN;
}

// Arena's scores for the local view, from `feeds` (models-catalogue.mjs readCatalogue): its last good board, whatever a
// later read came to, unless its licence has ended. `others` are the models only Artificial Analysis's list holds.
//   -> { credit: { site, attribution, licence, board_at } | null, rowOf(model id), others: [{ row, creator }] }
function arenaOf(s, feeds) {
  const f = feeds.find((x) => x.id === ARENA && x.state === 'current' && !x.held.some(aRight));
  if (!f || s.state !== 'current') return { credit: null, rowOf: () => null, others: [] };
  const { of, others } = matchBoard(f.rows, s.models, feeds.find((x) => x.id === GENERAL)?.rows ?? []);
  return { credit: { site: ARENA_SITE, attribution: f.source.attribution, licence: f.source.licence, board_at: f.rows[0].board_at }, rowOf: (id) => of.get(id) ?? null, others: others.filter((o) => isOpen(o.row)) };
}
const arenaScore = (row) => row && { score: row.score, low: row.low, high: row.high, rank: row.rank };
// A model only `others` holds, as an item of the local view. Nothing says where it is in its life or that it can be run.
const arenaItem = ({ row, creator }) => ({ id: `arena:${row.path}`, publisher: creator ?? row.organization, release: nameOf(row.name), lifecycle: null, weights: 'open', weight_licence: row.licence, runnable: false, prohibited: isFable(row.name),
  coding_index: null, coding_source: null, arena: arenaScore(row), local: NO_RUN });

// Every model of snapshot `s` with its routes and rows, and what `order` ranks a row by among them.
//   -> { all: [{ m, routes, rows, line }], basis, over, scale, score }
function ranker(s, { order, harness }, now) {
  const routesOf = Map.groupBy(s.routes, (r) => r.model_id), rowsOf = measured(s.observations, now);
  const basis = basisOf([...rowsOf.values()].flat(), harness ? ANY_HARNESS : undefined);
  const all = s.models.map((m) => ({ m, routes: routesOf.get(m.id) ?? [], rows: rowsOf.get(m.id) ?? [] })).map((x) => ({ ...x, line: modelLine(x.m, x.routes) }));
  // With any harness the scale takes in every one a model was measured in, as which of them is best goes by it.
  const rankedRows = (xs) => xs.flatMap((x) => (harness ? x.rows : effortsOf(x.rows, x.routes, basis).best)).filter((r) => rankable(r, basis));
  const own = rankedRows(all.filter((x) => x.line.runnable));
  const over = Object.values(spansOf(own)).every(([lo, hi]) => hi > lo) ? 'runnable' : 'all';
  const scale = over === 'all' ? rankedRows(all) : own;
  return { all, basis, over, scale, score: order ? scorer(order, scale, basis) : () => null };
}

// Every model of snapshot `s` the filters keep, in the order asked for, the local view with Arena's scores (arenaOf).
//   -> { items, more }
function catalogue(s, { order, view, harness, provider, weights, runnable, lifecycle }, now, arena = null) {
  if (view && order) throw new Refused(400, 'filter', 'The local view has an order of its own.');
  const { all, basis, over, scale, score } = ranker(s, { order, harness }, now);
  // Weights the snapshot knows nothing of are open where Arena names their licence.
  if (view) for (const { line } of all) { const row = arena.rowOf(line.id); if (line.weights === 'unknown' && row && isOpen(row)) Object.assign(line, { weights: 'open', weight_licence: row.licence }); }
  const standard = new Set(s.aliases.filter((a) => a.name === DEFAULT_MODEL && past(a.from, now) && !past(a.to, now)).map((a) => a.model_id));
  const kept = all.filter(({ m, routes, line }) => (!provider || routes.some((r) => r.provider === provider)) && (!weights || line.weights === weights)
    && (!runnable || String(line.runnable) === runnable) && (!lifecycle || m.lifecycle === lifecycle));
  const byName = (a, b) => byText(a.publisher, b.publisher) || byText(a.release, b.release) || byText(a.id, b.id);

  if (view) {
    const runs = Map.groupBy(s.observations.filter((o) => o.metric === 'local_total_speed' && o.unit === 'tokens_per_second' && o.run && isMeasured(o, now)), (o) => o.model_id);
    const items = kept.filter((x) => x.line.weights === 'open').map(({ m, rows, line }) => {
      const top = rows.filter((r) => alike(r, basis) && r.coding_index != null).sort((a, b) => b.coding_index - a.coding_index)[0];
      return { ...line, coding_index: top?.coding_index ?? null, coding_source: top?.source ?? null, arena: arenaScore(arena.rowOf(m.id)), local: localOf(runs.get(m.id) ?? [], !!top) };
    });
    // A filter on what is not known of a model only Arena and Artificial Analysis have leaves it out.
    if (!provider && !lifecycle && weights !== 'closed' && runnable !== 'true') items.push(...arena.others.map(arenaItem));
    items.sort((a, b) => VERDICTS.indexOf(a.local.verdict) - VERDICTS.indexOf(b.local.verdict) || largest(a.coding_index, b.coding_index) || byName(a, b));
    return { items, more: { local: LOCAL, arena: arena.credit } };
  }

  const items = kept.map(({ routes, rows, line }) => {
    const { best, none } = effortsOf(rows, routes, basis, harness && score);
    const scored = best.map((r) => ({ exact: score(r), r })).sort((a, b) => largest(a.exact, b.exact) || byEffort(a.r, b.r));
    const efforts = [...scored.map(({ exact, r }) => ({ ...figuresOf(r), ...(order ? { score: shown(exact), exact } : {}) })), ...none.sort(byEffort).map((e) => ({ ...e, ...(order ? { score: null, exact: null } : {}) }))];
    return { exact: scored[0]?.exact ?? null, item: { ...line, desk_default: standard.has(line.id) ? E.DEFAULT_EFFORT : null, ...(order ? { best_effort: scored[0]?.exact == null ? null : scored[0].r.effort } : {}), efforts, routes: routes.map((r) => routeLine(r, now)) } };
  });
  items.sort((a, b) => (order ? largest(a.exact, b.exact) || largest(a.item.efforts[0]?.coding_index, b.item.efforts[0]?.coding_index) : 0) || byName(a.item, b.item));
  const used = scale.length ? [...scale, ...kept.flatMap((x) => x.rows.filter((r) => rankable(r, basis)))] : [];
  return {
    items: items.map(({ exact, item }, i) => (order ? { ...item, rank: exact == null ? null : i + 1 } : item)),
    more: order ? { ranking: { order, weights: ORDERS[order], log_scale: ['cost', 'time'], over, version: basis?.version ?? null, basis: basis?.basis ?? null, harness: harness ? null : basis?.harness ?? null, currency: basis?.currency ?? null,
      scores_read_at: newest(used.map((r) => r.dates.index)), sources: [...new Set(used.map((r) => r.source.site))].sort(byText) }, fx: FX } : {},
  };
}

// ---- one model, and routes side by side ----------------------------------------------------------------
const evidenceOf = (o) => ({ id: o.id, route_id: o.route_id, metric: o.metric, version: o.metric_version, value: o.value, unit: o.unit, currency: o.currency, token_class: o.token_class, tier: o.tier,
  basis: o.basis ?? 'unstated', harness: o.harness, harness_version: o.harness_version ?? null, effort: o.effort, as_of: o.as_of, read_at: o.captured_at,
  source: { ...sourceOf(o), sha256: o.source.sha256, rights_until: o.source.rights_until ?? null }, ...(o.run ? { run: o.run } : {}), missing: o.missing ?? {} });
const entitlementOf = (e) => ({ id: e.id, pool_id: e.pool_id, kind: e.subscription.kind, plan: e.plan, source: e.source, status: e.status, observed_at: e.observed_at, expires_at: e.expires_at, held: e.held });
const poolOf = (p) => ({ id: p.id, provider: p.provider, routes: p.routes, windows: p.windows.map((w) => ({ window: w.window, model_ids: w.model_ids, used: w.used, limit: w.limit, unit: w.unit,
  resets_at: w.resets_at, observed_at: w.observed_at, stale: w.stale, missing: w.missing ?? {} })) });
const routeFull = (r, now) => ({ ...routeLine(r, now), harness_version: r.harness_version, context: r.context, missing: r.missing ?? {}, entitlements: r.entitlements.map(entitlementOf) });

// What each source of `feeds` (models-catalogue.mjs readCatalogue) that lists route `r`'s path says of it, its prices
// in millionths of `currency` per million tokens, null with why in `missing`.
const listingsOf = (r, feeds) => feeds.filter((f) => f.state === 'current' && f.provider === r.provider).flatMap((f) => f.rows.filter((row) => row.path === r.path).map((row) => ({
  id: f.id, as_of: f.as_of, held: row.held, source: sourceOf(f),
  currency: row.currency, input: row.input, output: row.output, cache_read: row.cache_read, cache_write: row.cache_write, missing: row.missing ?? {} })));

// The runs the usage ledger holds of the owner's repos, by the id of the route each ran on (ranOn).
async function startsOf(s, cw) {
  const { readLines, readUsageLog } = await import('./usage-ledger.mjs');
  const repos = new Set(reposOf(cw));
  return Map.groupBy(readLines(readUsageLog().filter((l) => repos.has(l.repo))), (l) => ranOn(l, s).route_id);
}

async function oneModel(s, id, feeds, cw, now) {
  const m = s.models.find((x) => x.id === id);
  if (!m) throw notFound();
  const routes = s.routes.filter((r) => r.model_id === id), mine = new Set(routes.map((r) => r.id));
  const started = cw.state === 'applied' ? await startsOf(s, cw) : null;
  const untold = started ? {} : { last_start: cw.state === 'unreadable' ? 'unreadable' : 'not_observed' };
  const extra = (r) => ({ catalogue_held: r.catalogue_held, listings: listingsOf(r, feeds), list_price: listPrices(r.path), last_start: newest((started?.get(r.id) ?? []).map((l) => l.started_at)), missing: { ...r.missing, ...untold } });
  return { ...modelLine(m, routes), missing: m.missing ?? {}, aliases: s.aliases.filter((a) => a.model_id === id).map((a) => ({ name: a.name, from: a.from, to: a.to })),
    routes: routes.map((r) => ({ ...routeFull(r, now), ...extra(r) })), pools: s.pools.filter((p) => p.routes.some((r) => mine.has(r))).map(poolOf), observations: s.observations.filter((o) => o.model_id === id).sort(newer).map(evidenceOf) };
}

// What an EXAMPLE task costs in pounds on the first of `routes` with a list price, with none and with all of its
// input read from the cache: any share between is on the line between them. A price is the one a source's
// catalogue in good standing lists for the route's path, else desk's own list's.
//   -> { gbp: { at_0, at_100 } | null, why (null, `no_price`, `no_cache_price` or `no_fx`), path, source: { site, attribution } | null, as_of }
const KINDS = ['input', 'cache_read', 'output'];
function exampleCost(routes, feeds, now) {
  const at = iso(now);
  const tariffs = [...routes].sort((a, b) => byText(a.path, b.path)).flatMap((r) => {
    const listed = listingsOf(r, feeds).filter((l) => l.currency && !l.held.length).map((l) => ({ path: r.path, currency: l.currency, prices: l, source: { site: l.source.site, attribution: l.source.attribution }, as_of: l.as_of }));
    const own = listPrices(r.path);
    return [...listed, ...(own ? [{ path: r.path, currency: own.currency, prices: own.prices, source: null, as_of: null }] : [])];
  });
  const has = (t, kinds) => kinds.every((k) => t.prices[k] != null);
  const t = tariffs.find((x) => has(x, KINDS)) ?? tariffs.find((x) => has(x, ['input', 'output']));
  const none = (why) => ({ gbp: null, why, path: t?.path ?? null, source: t?.source ?? null, as_of: t?.as_of ?? null });
  if (!t) return none('no_price');
  if (!has(t, KINDS)) return none('no_cache_price');
  if (t.currency !== 'GBP' && !FX[t.currency]) return none('no_fx');
  const terms = { from: at, to: null, source: 'list price' };
  const tariff = { ...terms, route: t.path, currency: t.currency, tax: null, tax_rate: null, prices: Object.fromEntries(KINDS.map((k) => [k, t.prices[k]])) };
  const fx = Object.entries(FX).map(([currency, r]) => ({ ...terms, currency, gbp: String(r.gbp) }));
  const cost = (share) => Number(costBill({ usage: [{ route: t.path, at, tokens: atCacheShare({ input: EXAMPLE.input, cache_read: 0, output: EXAMPLE.output, reasoning: 0 }, share) }], tariffs: [tariff], fx }).total.gbp.total);
  return { ...none(null), gbp: { at_0: cost(0), at_100: cost(100) } };
}

// Routes, or models at one effort, side by side: a route with what was measured on it, else of its model at its
// effort, and a model with what the catalogue shows. `differs` names what keeps their figures from being compared,
// and then nothing ranks them.
function compared(s, ids, params, feeds, now) {
  const { all, basis, score } = ranker(s, params, now), found = [];
  const modelOf = new Map(all.map((x) => [x.m.id, x]));
  const items = ids.map((id) => {
    const v = variantOf(id), r = v ? null : s.routes.find((x) => x.id === id);
    const x = modelOf.get((v ?? r)?.model_id);
    if (!x) throw notFound();
    const { effort } = v ?? r;
    const rows = x.rows.filter((row) => row.effort === effort);
    const own = rows.filter((row) => row.route_id === id);
    const got = effortsOf(v ? rows : own.length ? own : rows.filter((row) => row.route_id === null), [], basis, params.harness && score).best[0];
    if (got) found.push(got);
    return { ...(v ? { id, effort, routes: x.routes.map((row) => routeLine(row, now)), example: exampleCost(x.routes, feeds, now) } : routeFull(r, now)),
      model: { id: x.m.id, publisher: x.m.publisher, release: x.m.release, weights: x.m.weights, runnable: x.line.runnable, prohibited: x.line.prohibited }, figures: got ? figuresOf(got) : { effort, ...UNMEASURED } };
  });
  const differs = found.length < 2 ? [] : [...unlike(found, params.harness ? ANY_HARNESS : undefined).map((d) => d.field), ...(found.some((r) => r.history) ? ['history'] : []), ...(new Set(found.map((r) => r.currency).filter(Boolean)).size > 1 ? ['currency'] : [])];
  return { items, more: { differs, unmeasured: items.filter((i) => !i.figures.measured).map((i) => i.id), example: EXAMPLE, fx: FX } };
}

// Which model and route of snapshot `s` the session of ledger line `l` ran on, by the name its session gave: the
// line's own `model` is the one that used the most tokens, which a run's review seats can be. A session on a
// provider's endpoint is told only the part of its model's path after the provider.
function ranOn(l, s) {
  const name = l.actual_model ?? l.model, of = (model) => legacyIdentity({ model, runner: l.runner, effort: l.effort, at: l.started_at }, s);
  const got = of(name);
  return got.model_id || !name ? got : of(`${l.runner}/${name}`);
}

// What desk's own work on each of `ids` came to in the last whole month, in the owner's repos alone. A rate or a
// cost is given only from MIN_RUNS runs, and one that cannot be known is null, never zero.
//   -> { items: [{ id, attempts, retries, accepted, unverified, ms, per_task_usd: { low, high } | null, status, why }], more: { desk: { state, month, min_attempts } } }
async function deskResults(s, cw, ids, now) {
  const month = addMonths(iso(now).slice(0, 7), -1); // cut-ok: an ISO time's month
  const none = { attempts: 0, retries: 0, accepted: 0, unverified: 0, ms: null, per_task_usd: null, status: 'insufficient_evidence', why: ['no_attempts'] };
  const answer = (state, of = () => none) => ({ items: ids.map((id) => ({ id, ...of(id) })), more: { desk: { state, month, min_attempts: MIN_RUNS } } });
  if (cw.state !== 'applied') return answer(cw.state);
  E.forgetReads(); // this thread outlives edits to the machine profile, which names the shared accounts
  const { readLines, readPlanCosts, readUsageLog } = await import('./usage-ledger.mjs');
  const repos = new Set(reposOf(cw)), ran = new Map(), seen = [], keyOf = (repo, ticket) => `${repo}\0${ticket}`;
  for (const l of readLines(readUsageLog())) { // each run's latest reading, the one planCosts counts
    if (!repos.has(l.repo)) continue;
    const { model_id } = ranOn(l, s);
    const on = model_id && l.effort && l.effort !== E.NO_EFFORT ? `${model_id}:${l.effort}` : null, k = keyOf(l.repo, l.ticket);
    ran.set(k, !ran.has(k) || ran.get(k) === on ? on : null);
    if (String(l.ended_at ?? l.at).startsWith(month)) seen.push({ model_id, on });
  }
  // Why no ticket is `id`'s alone, though it ran or may have: null where it is known not to have.
  const unmatched = (id) => {
    const { model_id } = variantOf(id);
    return seen.some((r) => r.on === id) ? 'runs_mixed' : seen.some((r) => r.model_id === model_id && !r.on) ? 'effort_not_recorded' : seen.some((r) => !r.model_id) ? 'runs_unidentified' : null;
  };
  let workloads;
  try { ({ workloads } = await readPlanCosts(E, { month, now, workloadOf: (repo, ticket) => ran.get(keyOf(repo, ticket)) ?? null })); } catch {
    // Its message can quote the machine profile, which names accounts, so the log says only where to read it.
    console.error(`desk-ui: models: desk's own results for ${month} could not be read; usage-ledger.mjs plan-cost ${month} says why`);
    return answer('unreadable');
  }
  return answer('current', (id) => {
    const w = workloads.find((x) => x.workload === id), why = w ? null : unmatched(id);
    if (why) return { ...none, attempts: null, retries: null, accepted: null, unverified: null, why: [why] };
    if (!w) return none;
    const few = w.attempts.runs < MIN_RUNS;
    return { attempts: w.attempts.runs, retries: w.attempts.retries, accepted: w.tasks.accepted, unverified: w.tasks.unverified, ms: few ? null : w.attempts.ms, per_task_usd: few ? null : w.per_task?.usd ?? null,
      status: few ? none.status : w.status, why: few ? ['too_few_attempts'] : w.why };
  });
}

// ---- the router and what ran ---------------------------------------------------------------------------
// The repos an owner's sidecar names, so another owner's repo is never read.
const reposOf = (cw) => (cw.body.repos ?? []).filter((r) => SLUG.test(r));

const timed = (at) => Number.isFinite(Date.parse(at));
// What each start of `repos` is known to have run on, by `<repo> <attempt>`: `route` only where its session named the
// model, else null with `asked`, the route it was set to. A start whose session has not ended has none yet.
async function executions(repos) {
  const [{ readLines, readUsageLog }, { routeOfRun }] = await Promise.all([import('./usage-ledger.mjs'), import('./model-router.mjs')]);
  const runs = Map.groupBy(readLines(readUsageLog().filter((l) => l.attempt && repos.includes(l.repo))), (l) => `${l.repo} ${l.attempt}`);
  return new Map([...runs].map(([key, its]) => {
    const named = its.find((l) => l.actual_model), l = named ?? its[0], routeOf = (model) => routeOfRun({ provider: l.runner ?? 'claude', model, effort: l.effort });
    return [key, { route: named ? routeOf(named.actual_model) : null, asked: named ? null : routeOf(l.model), started_at: its[0].started_at ?? null, ended_at: its.at(-1).ended_at ?? null }];
  }));
}
// Whether the shadow router is recording: `on`, `off`, or `invalid` where its settings cannot be used.
function recording({ observe, off }, now, inWindow) {
  if (off) return off === 'settings_invalid' ? 'invalid' : 'off';
  return inWindow(observe, now) ? 'on' : 'off';
}

// The starts observed, by when each began: one observed late is as old as its start. One skipped has no decision, and
// is logged while the router is off too, so it is neither an item nor what the list's `asOf` is taken from.
function startDecisions(repos, usage, auditLines, ran) {
  const by = new Map(); // a start is observed once; a line written later is the one that stands
  for (const repo of repos) for (const l of auditLines(repo, usage)) if (l.status === 'observed' && !l.dry_run && timed(l.at)) by.set(`${repo} ${l.attempt}`, { repo, l });
  const pick = (a) => (a ? { status: a.status ?? null, route: a.route ?? null, reason: a.reason ?? null, rule: a.rule ?? null } : null);
  const items = [...by].map(([key, { repo, l }]) => ({ id: l.attempt, at: l.at, start_at: timed(l.start_at) ? l.start_at : l.at, repo, ticket: l.ticket ?? null, status: l.status, decision_id: l.decision?.decision_id ?? null,
    policy_digest: l.decision?.policy_digest ?? null, fallback: l.decision?.fallback ?? null, control: pick(l.decision?.control), jev: pick(l.decision?.jev), diverges: l.decision?.diverges ?? null, ran: ran.get(key) ?? null }));
  return items.sort((a, b) => Date.parse(b.start_at) - Date.parse(a.start_at) || byText(a.id, b.id));
}

// What each pass's tickets were recommended for every stage ahead, one item per ticket, start and commit: the last
// pass's that judged it. `latest` is the ticket's from its newest pass, so one recorded late for an older pass, or an
// older commit, never takes its place.
function stageDecisions(repos, usage, { auditLines, activityLines }, ran) {
  const by = new Map(), last = new Map();
  for (const repo of repos) {
    const configured = new Map(auditLines(repo, usage).filter((l) => !l.dry_run).map((l) => [l.attempt, l.decision?.fallback ?? null]));
    for (const l of activityLines(repo, usage)) {
      if (l.status !== 'observed' || !timed(l.at) || !timed(l.pass?.to)) continue;
      const order = [Date.parse(l.pass.to), Date.parse(l.at)], after = (was) => !was || order[0] > was[0] || (order[0] === was[0] && order[1] >= was[1]);
      for (const t of (l.tickets ?? []).filter((x) => x.ticket)) {
        const attempt = t.attempt ?? null, head = t.head ?? null, ticket = `${repo} ${t.ticket}`, id = hash([repo, t.ticket, attempt, head]);
        if (after(last.get(ticket)?.order)) last.set(ticket, { order, id });
        if (after(by.get(id)?.order)) by.set(id, { order, ticket, item: { id, at: l.at, pass_at: l.pass.to, repo, ticket: t.ticket, stage: t.stage ?? null, attempt, head, policy_digest: l.policy_digest ?? null, facts_at: l.snapshot?.at ?? null,
          real: { verdict: t.real?.verdict ?? null, reason: t.real?.reason ?? null, vendor: t.real?.vendor ?? null }, configured: configured.get(attempt) ?? null, ran: ran.get(`${repo} ${attempt}`) ?? null,
          decisions: (t.decisions ?? []).map((d) => ({ activity: d.activity, route: d.route ?? null, basis: d.basis ?? null, escalation: d.escalation?.route ?? null, rejections: (d.rejections ?? []).map((r) => ({ route: r.route, reasons: r.reasons ?? [] })), next_check: d.next_check ?? null })) } });
      }
    }
  }
  return [...by.values()].map(({ ticket, item }) => ({ ...item, latest: last.get(ticket).id === item.id })).sort((a, b) => Date.parse(b.pass_at) - Date.parse(a.pass_at) || byText(a.id, b.id));
}

async function decisions(cw, usage, of, now) {
  const { activityLines, auditLines, inWindow, observeSettings } = await import('./model-router-observe.mjs');
  const { silentRepos } = await import('./model-router-observer-run.mjs');
  const observer = recording(observeSettings(usage), now, inWindow);
  if (!cw.body) return { items: [], more: { observer, silent: [] }, from: { rev: null, asOf: null, state: cw.state, stale: true } };
  const repos = reposOf(cw), ran = await executions(repos), silent = silentRepos(repos, { dir: usage, now });
  const items = of === 'stages' ? stageDecisions(repos, usage, { auditLines, activityLines }, ran) : startDecisions(repos, usage, auditLines, ran);
  return { items, more: { observer, silent }, from: { rev: hash(items), asOf: newest(items.map((i) => i.at)), state: 'current', stale: false } };
}

// What the attempts at the owner's tickets came to in one month (route-performance.mjs): those every filter keeps
// as one `cohort`, and each route they ran on as an item, the best rate first and those with too few attempts
// after, in no order of merit. Without `activity` it is build. The repos are the ledger sidecar's, so with none
// applied there is nothing to give, whatever the ledger holds. A repo that is not one of them is a record nobody has.
const HELD_BY = { host: (a) => a.host, repo: (a) => a.repo, size: (a) => a.size ?? UNKNOWN, harness: (a) => a.harness, effort: (a) => a.effort ?? UNKNOWN };
async function performance(s, cw, params, now) {
  const { ACTIVITIES, cohortOf, readPerformance } = await import('./route-performance.mjs');
  const applied = cw.state === 'applied', repos = applied ? reposOf(cw) : [];
  if (params.repo && !repos.includes(params.repo)) throw notFound();
  const { month, months, rev, attempts } = applied ? readPerformance({ repos, month: params.month ?? null, now }) : { month: null, months: [], rev: null, attempts: [] };
  const activity = params.activity ?? ACTIVITIES[0], asked = Object.keys(HELD_BY).filter((k) => params[k] !== undefined);
  const mine = attempts.filter((a) => a.activity === activity && asked.every((k) => HELD_BY[k](a) === params[k]));
  const models = new Map(s.models.map((m) => [m.id, m]));
  const named = new Map(mine.map((a) => { const got = ranOn(a.run, s); return [a, { model_id: got.model_id, route_id: got.route_id, release: models.get(got.model_id)?.release ?? a.model }]; }));
  const cohort = cohortOf(mine);
  const items = [...Map.groupBy(mine, (a) => JSON.stringify([a.harness, a.provider, named.get(a).release, a.effort]))].map(([key, its]) => {
    const { harness, provider, effort } = its[0], { result, ...count } = cohortOf(its);
    return { id: hash(key), ...named.get(its[0]), harness, provider, effort, last_at: newest(its.map((a) => a.ended_at)), ...count,
      result: result && { accepted: result.accepted, rate: result.rate, interval: result.interval, elapsed_ms: result.elapsed_ms, spend: result.spend } };
  });
  items.sort((a, b) => b.enough - a.enough || (b.result?.rate ?? 0) - (a.result?.rate ?? 0) || b.attempts - a.attempts || byText(a.id, b.id));
  const seen = (k) => [...new Set(attempts.map(HELD_BY[k]))].sort(byText);
  const counts = applied ? cw.body.counts : null;
  return { items, more: { cohort, fx: FX, filters: { owner: params.owner ?? null, month, activity, ...Object.fromEntries(Object.keys(HELD_BY).map((k) => [k, params[k] ?? null])) },
    options: { month: months, activity: ACTIVITIES, ...Object.fromEntries(Object.keys(HELD_BY).map((k) => [k, k === 'repo' ? [...repos].sort(byText) : seen(k)])) },
    starts: counts ? { total: counts.lines, route_known: counts.resolved, model_known: counts.model_only, unknown: counts.unresolved } : null },
  from: { rev: applied ? hash([cw.pin.n, rev]) : null, asOf: newest(attempts.map((a) => a.ended_at)), state: cw.state, stale: !applied || cw.body.rev !== s.rev } };
}

async function policy(now) {
  const [{ loadPolicy }, { settingsPath }, { trialProgress }] = await Promise.all([import('./model-router.mjs'), import('./model-router-classify.mjs'), import('./model-router-pilot.mjs')]);
  // A trial that cannot be read costs the screen its one line, never the policy.
  let trial = null;
  try { trial = trialProgress({ now: () => now }); } catch (e) { console.error(`desk-ui: router trial: ${e.message}`); }
  const { policy: p, digest, invalid } = loadPolicy(usageDir());
  const items = (p?.candidates ?? []).map((c) => ({ id: c.route, provider: c.provider, model: c.model, harness: c.harness, effort: c.effort, tools: c.tools, data_handling: c.data_handling,
    evidence: c.evidence ? { verified_at: c.evidence.verified_at, expires_at: c.evidence.expires_at, expired: Date.parse(c.evidence.expires_at) <= now } : null }));
  return { items, more: { mode: 'shadow', requirements: p?.requirements ?? null, rules: p?.rules ?? [], threshold: p?.threshold ?? null, prohibited: ['fable'], trial },
    from: { rev: digest ?? null, asOf: statSync(settingsPath(usageDir()), { throwIfNoEntry: false })?.mtime.toISOString() ?? null, state: p ? 'current' : invalid === 'policy_absent' ? 'absent' : 'unreadable', stale: !p } };
}

// ---- the sources ---------------------------------------------------------------------------------------
// A right that is missing or over. One recorded differently since (`rights_changed`) is met by reading the source again.
const aRight = (code) => code.startsWith('rights_') && code !== 'rights_changed';
// What is wrong with source `f` (models-catalogue.mjs readCatalogue) and the code that says so: a copy that cannot be read, a
// right no refresh can do without, its last refresh's failure, then what else holds its rows.  -> { status, code }
function feedStatus({ state, failed, held = [] }) {
  const as = (status, code = null) => ({ status, code });
  if (state === 'unreadable') return as('failed', 'unreadable');
  const right = held.find(aRight);
  if (right) return as('refused', right);
  // A refresh refused over a damaged copy says nothing once that copy is gone, nor one refused for want of a right that
  // the copy kept now has.
  if (failed && failed.code !== 'current_unreadable' && !(state === 'current' && aRight(failed.code))) {
    const { code, http } = failed;
    if (http === 429) return as('limited', code);
    if ([401, 403].includes(http) || aRight(code)) return as('refused', code);
    if (code === 'list_stale') return as('stale', code);
    return as(['timeout', 'transport_error'].includes(code) || http >= 500 || [408, 425].includes(http) ? 'offline' : 'failed', code);
  }
  return state === 'absent' ? as('missing') : held.length ? as('stale', held[0]) : as('ok');
}
// What each source has listed for `owner`, less those this screen has no design for.
const shownFeeds = (owner, now) => (owner ? readCatalogue(owner, { now }).filter((f) => !FEEDS[f.id]?.offScreen) : []);
const SOURCE = { code: null, good_at: null, until: null, retry_at: null, attribution: null, licence: null, site: null };
// A copy put back was read when it says it was: the pointer's `checked_at` is still that of the one it replaced.
const feedItem = (f) => ({ ...SOURCE, id: f.id, kind: FEEDS[f.id]?.kind ?? ((FEEDS[f.id] ? !FEEDS[f.id].read : f.rows.some((r) => r.currency)) ? 'tariffs' : 'models'), ...feedStatus(f),
  good_at: (f.held?.includes('rolled_back') ? f.as_of : f.checked_at) ?? null, until: f.fresh_until ?? null, retry_at: f.failed?.retry_at ?? null, attribution: f.source?.attribution ?? null, licence: f.source?.licence ?? null, site: f.source ? FEEDS[f.id]?.site ?? site(f.source.url) : null });

// Whose figures of `metrics` the snapshot holds, a source each, an estimate's left out; one with nothing usable any more is refused.
const figureItems = (s, kind, metrics, now) => [...Map.groupBy(s.observations.filter((o) => metrics.includes(o.metric) && o.value != null && o.basis !== 'estimate'), (o) => site(o.source.url))].map(([from, os]) => {
  const lapsed = !os.some((o) => isMeasured(o, now)), { attribution, licence } = sourceOf([...os].sort(newer)[0]);
  return { ...SOURCE, id: `${kind}:${from}`, kind, status: lapsed ? 'refused' : 'ok', code: lapsed ? 'rights_expired' : null, good_at: newest(os.map((o) => o.as_of)), attribution, licence, site: from };
});

// Each kind of plan that covers a route: how its accounts' allowances were last read, the worst of them. `until` on one
// that is stale is when it went so, null where a reading never said how long it stands.
function quotaItems(s, now) {
  const kinds = new Map(s.routes.flatMap((r) => r.entitlements.filter(covers).map((e) => [e.pool_id, e.subscription.kind])));
  const pools = s.pools.filter((p) => kinds.has(p.id)).map((p) => ({ plan: kinds.get(p.id), windows: p.windows, status: readingOf(p.windows) }));
  return [...Map.groupBy(pools, (p) => p.plan)].map(([plan, ps]) => {
    const worst = ps.map((p) => p.status).sort((a, b) => READINGS.indexOf(b) - READINGS.indexOf(a))[0], at = ps.filter((p) => p.status === worst), windows = at.flatMap((p) => p.windows);
    return { ...SOURCE, id: `quota:${plan}`, kind: 'quota', status: worst === 'read' ? 'ok' : worst, good_at: oldest(windows.filter((w) => w.used != null).map((w) => w.observed_at)),
      until: worst === 'unread' ? null : oldest(windows.flatMap((w) => [w.expires_at, w.resets_at]).filter((t) => worst === 'read' || past(t, now))), plan, of: ps.length, short: worst === 'read' ? 0 : at.length };
  });
}

// Every source of `owner`'s, whether or not the snapshot itself can be read.
function sources(s, cw, owner, now) {
  if (!owner && s.state === 'owner_unset') return { items: [], from: { rev: null, asOf: null, state: s.state, stale: true } };
  const broken = s.state === 'unreadable', none = (kind) => ({ ...SOURCE, id: kind, kind, status: broken ? 'failed' : 'missing', code: broken ? 'unreadable' : null });
  const some = (items, kind) => (items.length ? items : [none(kind)]);
  const tried = shownFeeds(owner, now);
  const feeds = [...tried, ...Object.keys(FEEDS).filter((id) => !FEEDS[id].offScreen && !tried.some((f) => f.id === id)).map((id) => ({ id, state: 'absent', failed: null, rows: [] }))].sort((a, b) => byText(a.id, b.id));
  const items = [...some(figureItems(s, 'scores', Object.values(FIGURES).map(([metric]) => metric), now), 'scores'), ...figureItems(s, 'speeds', ['local_total_speed'], now), ...feeds.map(feedItem),
    ...some(quotaItems(s, now), 'quota'), { ...SOURCE, id: 'outcomes', kind: 'outcomes', status: cw.state === 'applied' ? 'ok' : cw.state === 'unreadable' ? 'failed' : 'missing', good_at: cw.state === 'applied' ? cw.pin.at : null }];
  return { items, from: { rev: hash(items), asOf: newest(items.map((i) => i.good_at)), state: 'current', stale: false } };
}

// ---- one subscription's routes, for GET /api/subscriptions/<n> ------------------------------------------
// The routes that draw on the allowance of subscription `kind` `name`, by its login's own entitlements or another
// login's on the same account: each once, by model then effort. None says what is left of the allowance, which is
// the subscription's own and is read once.  -> { routes_state, routes }
export function planRoutes(kind, name, now = Date.now()) {
  const { owner, state } = sessionOwner();
  if (!owner) return { routes_state: state, routes: [] };
  let s;
  let subs;
  try { subs = readSubscriptions(E.subscriptionsPath()); s = readModels(owner, { subs, now }); } catch (e) { console.error(`desk-ui: models: ${e.message}`); return { routes_state: 'unreadable', routes: [] }; }
  if (s.why) console.error(`desk-ui: models: ${s.why}`);
  const names = new Set((subscriptionPools(subs).find((p) => p.kind === kind && p.names.includes(name))?.names ?? [name]).map((n) => `${kind} ${n}`));
  const pools = new Set(s.pools.filter((p) => p.subscriptions.some((x) => names.has(x))).map((p) => p.id));
  // Judged on this allowance alone, whatever else covers the route.
  const routes = s.routes.map((r) => ({ ...r, entitlements: r.entitlements.filter((e) => pools.has(e.pool_id)) })).filter((r) => r.entitlements.length).sort((a, b) => byText(a.model.release, b.model.release) || byEffort(a, b) || byText(a.id, b.id));
  return { routes_state: s.state, routes: routes.map((r) => ({ id: r.id, release: r.model.release, publisher: r.model.publisher, effort: r.effort, harness: r.harness, path: r.path,
    state: isFable(r.model.release) ? 'prohibited' : retired(r) ? 'retired' : canRun(r) ? 'ready' : 'held' })) };
}

// ---- the read ------------------------------------------------------------------------------------------
// Answers GET `path`?`query` at `now`.  -> { body } | { refuse: [status, code, message] }
export async function modelsRead(path, query, now = Date.now()) {
  try {
    const { owner, state } = sessionOwner();
    const { read, id } = readOf(path) ?? {};
    if (!read) throw notFound();
    const params = paramsOf(read, query, owner);
    if (read === 'policy') { const p = await policy(now); return { body: page(read, params, p.items, p.from, now, p.more) }; }
    const none = { state, rev: null, at: null, models: [], aliases: [], routes: [], pools: [], observations: [] };
    const s = withQuota(owner ? readModels(owner, { now }) : none);
    if (s.why) console.error(`desk-ui: models: ${s.why}`);
    const from = { rev: s.state === 'current' ? s.rev : null, asOf: s.at, state: s.state, ...(s.state === 'current' ? {} : { stale: true }) };
    if (read === 'models') { const c = catalogue(s, params, now, params.view ? arenaOf(s, owner ? readCatalogue(owner, { now }) : []) : null); return { body: page(read, params, c.items, from, now, c.more) }; }
    // As the catalogue does, so the window keeps the model or comparison it has rather than hearing that it is gone.
    const untold = s.state === 'unreadable' ? { body: page(read, params, [], from, now) } : null;
    if (read === 'model') return untold ?? { body: page(read, params, [await oneModel(s, id, shownFeeds(owner, now), owner ? readCrosswalk(owner) : { state }, now)], from, now) };
    if (read === 'compare') {
      if (!params.ids) throw new Refused(400, 'filter', `ids names 1 to ${MAX_COMPARE} routes or models.`);
      const ids = params.ids.split(',');
      if (params.basis && !ids.every(variantOf)) throw new Refused(400, 'filter', 'Desk’s own results are of models at an effort, never of a route.');
      if (untold) return untold;
      const c = compared(s, ids, params, shownFeeds(owner, now), now);
      if (!params.basis) return { body: page(read, params, c.items, from, now, c.more) };
      const own = await deskResults(s, readCrosswalk(owner), ids, now);
      return { body: page(read, params, own.items, from, now, own.more) };
    }
    const cw = owner ? readCrosswalk(owner) : { state };
    if (cw.why) console.error(`desk-ui: models: ${cw.why}`);
    const got = read === 'decisions' ? await decisions(cw, usageDir(), params.of, now) : read === 'sources' ? sources(s, cw, owner, now) : await performance(s, cw, params, now);
    return { body: page(read, params, got.items, got.from, now, got.more) };
  } catch (e) {
    if (e instanceof Refused) return { refuse: e.refuse };
    throw e;
  }
}
