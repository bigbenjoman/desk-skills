// The frozen policy replay: what each routing policy would have picked for the same finished tickets, and what is
// known of how that would have gone. Pure: it reads the evidence it is given, starts nothing, sends nothing and
// runs no comparator. model-router-freeze.mjs makes the evidence and model-router-report.mjs prints the report.
//
// The policies (POLICIES): `current`, the route Desk ran; `opus` and `kimi`, one fixed route each; `deterministic`,
// the control pick; `jev`, the Jev arm's; `hybrid`, the economic pick, Jev's difficulty where it is sure and the
// fixed rules where not; and `auto_router`, Auto Model Router, which is described and never run.
//
// The evidence (`checkReplay`), with times in ms from the window's start, and no ticket, session, path or login:
//   { v, digest: <digestOf the rest>, seed, slots, fx: { gbp, as_of }, notes: [<NOTES key>],
//     window: { from, until, days, covered_days (how many of them the pass log reaches) },
//     comparators: [{ policy, name, version, licence, source, unsupported: [<text>] }],   one for each policy
//     closures: [{ provider, from, until (null: it never reopened), kind: 'limit' | 'outage' }], wakes: [<time>],
//     unread (how many more tickets started in the window with no finished session on record),
//     cases: [{ id: 'c1', kind, size, ready, start, ran, settled, accepted, first_time, elapsed_ms, usd,
//               picks: { <policy but current>: { route: <route id> | null, reason } } }] }
// A case is one ticket, with every attempt at it: `accepted` that a head of it merged, `first_time` that its first
// attempt was that head, `elapsed_ms` and `usd` (API prices, notional on a plan) over them all. `ran` is null where
// they ran on several routes or one was not confirmed. An unsettled case has no result, and is only counted.
//
// A policy's pick has the case's own result where the case ran on it. Any other pick was never seen: it is
// estimated by the mean of the cohort's cases that did run on that route, or, with under MIN_DONORS of them,
// is a missing counterfactual. One missing in a cohort withholds the policy's every figure there. An estimate
// is confounded by why those tickets had that route, so the best verdict is `eligible_for_confirmation`:
//   baseline         the current routing
//   same_picks       it picked what ran, every time
//   not_comparable   a limitation stands: no licence, never run, a short window, a missing counterfactual, a small cohort
//   no_go            it is worse than current routing on some measure, by the whole interval
//   eligible_for_confirmation   better on heads per hour or per pound by the whole interval, and quality no lower
//   inconclusive     anything else
//
// The simulation replays the same arrivals, slots and closed providers under each policy (simulate), and how idle
// it left the slots is measured from the starts it made alone (measure), never taken from the scheduler.
import { createHash } from 'node:crypto';
import { stable } from './desk-ci.mjs';
import { bootstrap, middle95, seedOf } from './lever-stats.mjs';
import { has, plain } from './model-router-classify.mjs';
import { isoTime, parseRoute } from './model-router.mjs';
import { isFable } from './models-common.mjs';
import { wilson } from './quantile.mjs';
import { MIN_ATTEMPTS } from './quota-snapshot.mjs';
import { seededRandom } from './seeded-random.mjs';

export const REPLAY_VERSION = 1;
export const POLICIES = Object.freeze(['current', 'opus', 'kimi', 'deterministic', 'jev', 'hybrid', 'auto_router']);
export const PICKED = Object.freeze(POLICIES.slice(1));
export const REPLAY_DAYS = 14;
export const MIN_DONORS = 5;
const DRAWS = 1000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;

// What the frozen records could not say, by the code the evidence carries.
export const NOTES = Object.freeze({
  outages_unrecorded: 'no record says how long a provider outage lasted, so only usage limits close a provider',
  model_limits_left_out: 'limits on one model rather than a whole plan were left out',
  login_limits_left_out: 'limits that no new session was seen to wait for, as on a login only one ticket used, were left out',
  slots_now: 'the worker slots are the repo\'s cap when this was frozen',
  policy_changed: 'the router\'s policy changed inside the window, so its picks are of more than one version',
  passes_missing: 'no pass was recorded in the window, so no ticket has a time it was ready',
});

const num = (v) => typeof v === 'number' && Number.isFinite(v);
const amount = (v) => v === null || (num(v) && v >= 0);
const time = (v) => Number.isInteger(v);
const text = (v) => typeof v === 'string' && v !== '';
const CODE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const add = (into, k, n = 1) => { into[k] = (into[k] ?? 0) + n; };
const providerOf = (route) => parseRoute(route)?.provider ?? null;

// The digest of every field but `digest`, keys sorted.
export function digestOf({ digest, ...body }) {
  return createHash('sha256').update(stable(body)).digest('hex');
}

// ---- the evidence ---------------------------------------------------------------------------------
const pickOk = (p) => has(p, ['route', 'reason']) && CODE.test(p.reason ?? '') && (p.route === null || (!!parseRoute(p.route) && !isFable(p.route)));
const caseOk = (c) => has(c, ['id', 'kind', 'size', 'ready', 'start', 'ran', 'settled', 'accepted', 'first_time', 'elapsed_ms', 'usd', 'picks'])
  && /^c\d+$/.test(c.id) && CODE.test(c.kind) && CODE.test(c.size) && (c.ready === null || (time(c.ready) && c.ready <= c.start)) && time(c.start)
  && (c.ran === null || !!parseRoute(c.ran)) && typeof c.settled === 'boolean'
  && (c.settled ? typeof c.accepted === 'boolean' && typeof c.first_time === 'boolean' && !(c.first_time && !c.accepted) : c.accepted === null && c.first_time === null)
  && amount(c.elapsed_ms) && amount(c.usd) && has(c.picks, PICKED) && PICKED.every((p) => pickOk(c.picks[p]));
const comparatorOk = (c) => has(c, ['policy', 'name', 'version', 'licence', 'source', 'unsupported']) && text(c.name)
  && ['version', 'licence', 'source'].every((k) => c[k] === null || text(c[k])) && Array.isArray(c.unsupported) && c.unsupported.every(text);
const closureOk = (c) => has(c, ['provider', 'from', 'until', 'kind']) && text(c.provider) && time(c.from) && (c.until === null || (time(c.until) && c.until > c.from))
  && ['limit', 'outage'].includes(c.kind);

export const fxOk = (fx) => has(fx, ['gbp', 'as_of']) && num(fx.gbp) && fx.gbp > 0 && text(fx.as_of);

// Evidence checked. A field it does not know is refused, so nothing unredacted is read past.  -> null | why it is invalid
export function checkReplay(e) {
  if (!plain(e) || e.v !== REPLAY_VERSION) return 'version';
  if (!has(e, ['v', 'digest', 'seed', 'slots', 'fx', 'notes', 'window', 'comparators', 'closures', 'wakes', 'unread', 'cases'])) return 'fields';
  if (!Number.isInteger(e.unread) || e.unread < 0) return 'unread';
  if (!Number.isInteger(e.seed)) return 'seed';
  if (!Number.isInteger(e.slots) || e.slots < 1) return 'slots';
  if (!fxOk(e.fx)) return 'fx';
  if (!Array.isArray(e.notes) || !e.notes.every((n) => Object.hasOwn(NOTES, n))) return 'notes';
  const w = e.window;
  if (!has(w, ['from', 'until', 'days', 'covered_days']) || !isoTime(w.from) || !isoTime(w.until) || !(num(w.days) && w.days > 0) || !amount(w.covered_days) || w.covered_days === null
    || Date.parse(w.until) - Date.parse(w.from) !== w.days * 24 * HOUR_MS || w.covered_days > w.days) return 'window';
  if (!Array.isArray(e.comparators) || !e.comparators.every(comparatorOk) || stable(e.comparators.map((c) => c.policy).sort()) !== stable([...POLICIES].sort())) return 'comparators';
  if (!Array.isArray(e.closures) || !e.closures.every(closureOk)) return 'closures';
  if (!Array.isArray(e.wakes) || !e.wakes.every(time)) return 'wakes';
  if (!Array.isArray(e.cases) || !e.cases.every(caseOk) || new Set(e.cases.map((c) => c.id)).size !== e.cases.length) return 'cases';
  return null;
}

// ---- the simulation ------------------------------------------------------------------------------
const closed = (closures, provider, t) => closures.some((c) => c.provider === provider && c.from <= t && t < (c.until ?? Infinity));

// `cases` ([{ id, ready, route, ms }]) started on `slots` slots, first ready first, each on its one route and only
// while that route's provider is open: a policy whose route is closed holds the ticket, and never moves it to another.
// Every event wakes it, a provider closing too, as an outage frees the slots of the runs it ends, and the recorded passes
// (`wakes`) come on top. Every wake at one moment decides from what was waiting as that moment began, as two passes at once do, so only the
// claim, whose epoch rises with each one taken, keeps the second from starting a ticket again. An outage ends the runs
// on its provider: their tickets wait again, and what such a run says at its old end is stale. A limit ends none.
//   opts: closures and wakes as the evidence has them
//   -> { runs: [{ id, route, epoch, from, to, cut }], refused: starts a held claim refused, stale: ends of a lost claim }
export function simulate(cases, { slots, closures = [], wakes = [] }) {
  const events = new Map();
  const at = (t, e) => { if (events.has(t)) events.get(t).push(e); else events.set(t, [e]); };
  for (const c of cases) at(c.ready, { type: 'ready', c });
  for (const c of closures) { at(c.from, { type: 'close', c }); if (c.until !== null) at(c.until, { type: 'open' }); }
  for (const t of wakes) at(t, { type: 'wake' });
  const byId = new Map(cases.map((c) => [c.id, c]));
  const waiting = new Map(), claims = new Map(), runs = [];
  let epoch = 0, refused = 0, stale = 0;
  while (events.size) {
    const t = [...events.keys()].reduce((a, b) => Math.min(a, b));
    const now = events.get(t);
    events.delete(t);
    for (const { run } of now.filter((e) => e.type === 'end')) {
      if (claims.get(run.id) === run) claims.delete(run.id); else stale += 1;
    }
    for (const { c } of now.filter((e) => e.type === 'close' && e.c.kind === 'outage')) {
      for (const run of [...claims.values()].filter((r) => providerOf(r.route) === c.provider)) {
        Object.assign(run, { to: t, cut: true });
        claims.delete(run.id);
        waiting.set(run.id, byId.get(run.id));
      }
    }
    for (const { c } of now.filter((e) => e.type === 'ready')) waiting.set(c.id, c);
    const seen = [...waiting.values()].sort((a, b) => a.ready - b.ready || (a.id < b.id ? -1 : 1));
    for (const _ of now) {
      for (const c of seen) {
        if (claims.size >= slots) break;
        if (closed(closures, providerOf(c.route), t)) continue;
        if (claims.has(c.id)) { refused += 1; continue; }
        const run = { id: c.id, route: c.route, epoch: ++epoch, from: t, to: t + c.ms, cut: false };
        claims.set(c.id, run);
        waiting.delete(c.id);
        runs.push(run);
        at(run.to, { type: 'end', run });
      }
    }
  }
  return { runs, refused, stale };
}

// What `runs` left undone, worked out from them alone. A minute is idle where a slot was free while a ticket that
// was ready, not running and not finished had its provider open; a cohort's are those one of its own tickets waited in.
//   cases: [{ id, cohort, ready, route }]
//   -> { delay_min: { <cohort>: [each started ticket's wait] }, idle_min, idle_by: { <cohort>: n },
//        duplicates: tickets with two runs at once, held: tickets no run finished }
export function measure(cases, runs, { slots, closures = [] }) {
  const mine = Map.groupBy(runs, (r) => r.id);
  const doneAt = (id) => Math.min(Infinity, ...(mine.get(id) ?? []).filter((r) => !r.cut).map((r) => r.to));
  const rows = cases.map((c) => ({ ...c, runs: mine.get(c.id) ?? [], done: doneAt(c.id) }));
  const times = [...new Set([...cases.map((c) => c.ready), ...runs.flatMap((r) => [r.from, r.to]), ...closures.flatMap((c) => [c.from, c.until ?? c.from])])].sort((a, b) => a - b);
  let idle = 0;
  const idle_by = {}, delay_min = {};
  times.slice(0, -1).forEach((t, i) => {
    const running = (r) => r.from <= t && t < r.to;
    if (runs.filter(running).length >= slots) return;
    const waiting = rows.filter((c) => c.ready <= t && t < c.done && !c.runs.some(running) && !closed(closures, providerOf(c.route), t));
    if (!waiting.length) return;
    const minutes = (times[i + 1] - t) / MINUTE_MS;
    idle += minutes;
    for (const k of new Set(waiting.map((c) => c.cohort))) add(idle_by, k, minutes);
  });
  for (const c of rows) if (c.runs.length) (delay_min[c.cohort] ??= []).push((Math.min(...c.runs.map((r) => r.from)) - c.ready) / MINUTE_MS);
  return { delay_min, idle_min: idle, idle_by,
    duplicates: rows.filter((c) => c.runs.some((a, i) => c.runs.some((b, j) => j > i && a.from < b.to && b.from < a.to))).map((c) => c.id),
    held: rows.filter((c) => c.done === Infinity).map((c) => c.id) };
}

// ---- one policy in one cohort --------------------------------------------------------------------
const cohortKey = (c) => `${c.kind} ${c.size}`;
const FIELDS = ['accepted', 'first_time', 'elapsed_ms', 'usd'];
const meanOf = (rows, k) => (rows.every((c) => num(Number(c[k])) && c[k] !== null) ? sum(rows.map((c) => Number(c[k]))) / rows.length : null);

// What is known of each of `cases` under `pick`: its own result, or the mean of those that ran on the pick, `least` of
// them at the fewest.  -> [{ basis: 'observed' | 'estimated' | <why it is missing>, accepted, first_time, elapsed_ms, usd }]
export function outcomes(cases, pick, least) {
  const cells = new Map();
  const cell = (route) => {
    if (!cells.has(route)) {
      const donors = cases.filter((c) => c.ran === route);
      cells.set(route, donors.length < least ? { basis: 'too_few_ran_on_it' } : { basis: 'estimated', ...Object.fromEntries(FIELDS.map((k) => [k, meanOf(donors, k)])) });
    }
    return cells.get(route);
  };
  return cases.map((c) => {
    const p = pick(c);
    if (p === null || (p.route !== null && p.route === c.ran)) return { basis: 'observed', ...Object.fromEntries(FIELDS.map((k) => [k, c[k] === null ? null : Number(c[k])])) };
    return p.route === null ? { basis: p.reason } : cell(p.route);
  });
}
export const found = (o) => ['observed', 'estimated'].includes(o.basis);

// Each measure of a list of outcomes, null where any part of it is unknown.
const total = (os, k) => (os.length && os.every((o) => num(o[k])) ? sum(os.map((o) => o[k])) : null);
export const ratio = (a, b) => (a === null || !b ? null : a / b);
export const heads_per_hour = (os) => ratio(total(os, 'accepted'), (total(os, 'elapsed_ms') ?? 0) / HOUR_MS);
const METRICS = Object.freeze({
  heads_per_hour,
  heads_per_gbp: (os, fx) => ratio(total(os, 'accepted'), (total(os, 'usd') ?? 0) * fx),
  quality: (os) => ratio(total(os, 'first_time'), os.length),
});

// The middle 95% of `values`, or null with none, or where too many draws left a pick with nothing to go by.
export function middle(values) {
  const v = values.filter((x) => x !== null);
  return v.length < 0.95 * values.length ? null : middle95(v);
}

// `current` picks what ran: null, for a case's own result whatever it ran on.
const pickOf = (policy) => (policy === 'current' ? () => null : (c) => c.picks[policy]);

// Each measure with its 95% interval, from the cohort's tickets drawn again, donors included; none with too few of them.
function figuresOf(cases, policy, { fx, seed, draws }) {
  const names = Object.keys(METRICS);
  const valued = (sample) => {
    const own = outcomes(sample, pickOf(policy), 1), now = outcomes(sample, pickOf('current'), 1);
    return Object.fromEntries(names.map((m) => { const [a, b] = [METRICS[m](own, fx), METRICS[m](now, fx)]; return [m, { value: a, against: a === null || b === null ? null : a - b }]; }));
  };
  const at = valued(cases);
  const drawn = cases.length < MIN_DONORS ? [] : bootstrap([cases], valued, { random: seededRandom(seedOf(`${seed}:${policy}`)), replicates: draws });
  return Object.fromEntries(names.map((m) => {
    const { value, against } = at[m];
    // A share of tickets that were all seen has an exact interval; drawing them again gives none where all agree.
    const interval = value === null ? null : m === 'quality' && policy === 'current' ? wilson(sum(cases.map((c) => Number(c.first_time))), cases.length) : middle(drawn.map((d) => d[m].value));
    return [m, { value, interval, against: policy === 'current' || against === null ? null : { value: against, interval: middle(drawn.map((d) => d[m].against)) } }];
  }));
}

// What stands against comparing `c`'s policy at all, whatever the cohort.
function limitsOf(c, e) {
  return [
    ...(c.licence === null ? ['no licence is recorded for it, so nothing of it is compared'] : []),
    ...(e.window.covered_days < REPLAY_DAYS ? [`the records reach ${e.window.covered_days} of the ${REPLAY_DAYS} days a replay needs`] : []),
  ];
}

function verdictOf(policy, { limits, missing, settled, observed, figures }) {
  if (policy === 'current') return { verdict: 'baseline', why: [] };
  const why = [...limits, ...Object.entries(missing).map(([reason, n]) => `${n} of ${settled} counterfactual(s) missing: ${reason}`),
    ...(settled < MIN_ATTEMPTS ? [`${settled} finished ticket(s), below the ${MIN_ATTEMPTS} a comparison needs`] : [])];
  if (why.length) return { verdict: 'not_comparable', why };
  if (observed === settled) return { verdict: 'same_picks', why: ['it picked the route that ran every time'] };
  const low = (m) => figures[m].against?.interval?.[0] ?? null, high = (m) => figures[m].against?.interval?.[1] ?? null;
  const worse = Object.keys(METRICS).filter((m) => high(m) !== null && high(m) < 0);
  if (worse.length) return { verdict: 'no_go', why: worse.map((m) => `${m} is below current routing by the whole interval`) };
  const better = ['heads_per_hour', 'heads_per_gbp'].filter((m) => low(m) !== null && low(m) > 0);
  if (better.length && low('quality') !== null && low('quality') >= 0) {
    return { verdict: 'eligible_for_confirmation', why: [`${settled - observed} of ${settled} result(s) are estimates, never seen: eligible only for a paired trial, not a win`] };
  }
  return { verdict: 'inconclusive', why: ['no interval shows it better on heads per hour or per pound with quality no lower'] };
}

// ---- the report ----------------------------------------------------------------------------------
// The tickets every policy's queue is replayed with: finished ones whose ready time and own length are known.
const placed = (e) => e.cases.filter((c) => c.settled && c.ready !== null && c.elapsed_ms > 0);
function queueOf(policy, e, cohorts) {
  const cases = placed(e);
  const lengths = new Map([...cohorts.values()].flatMap((its) => { const os = outcomes(its, pickOf(policy), MIN_DONORS); return its.map((c, i) => [c.id, os[i]]); }));
  const missing = cases.filter((c) => !(lengths.get(c.id).elapsed_ms > 0)).length;
  if (!cases.length || missing) return { why: cases.length ? `${missing} of ${cases.length} ticket(s) have no known length on its route` : 'no finished ticket has a known ready time and length' };
  const rows = cases.map((c) => ({ id: c.id, cohort: cohortKey(c), ready: c.ready, route: policy === 'current' ? c.ran : c.picks[policy].route, ms: Math.max(1, Math.round(lengths.get(c.id).elapsed_ms)) }));
  const { runs, refused, stale } = simulate(rows, e);
  return { why: null, refused, stale, ...measure(rows, runs, e) };
}
// The queue as it was recorded: each ticket running from its first start for as long as its attempts took.
function recordedQueue(e) {
  const rows = placed(e).map((c) => ({ id: c.id, cohort: cohortKey(c), ready: c.ready, route: c.ran }));
  const runs = placed(e).map((c) => ({ id: c.id, route: c.ran, from: c.start, to: c.start + c.elapsed_ms, cut: false }));
  return measure(rows, runs, e);
}
const queueFor = (q, key) => (q.why ? { delay_min: null, idle_min: null } : { delay_min: q.delay_min[key]?.length ? sum(q.delay_min[key]) / q.delay_min[key].length : null, idle_min: q.delay_min[key] || q.idle_by[key] ? q.idle_by[key] ?? 0 : null });

// Every policy over the same frozen cases, by cohort (the ticket's kind and size), its intervals from `draws` draws.
//   -> { invalid: <why>, cohorts: [] } for evidence that cannot be used, else { invalid: null, window, notes, unread, comparators (each with its
//      `limits`), simulation: { <policy>: { why, idle_min, duplicates, held, refused, stale } }, cohorts: [{ cohort, tickets,
//      settled, unsettled, recorded: { delay_min, idle_min }, policies: { <policy>: { observed, estimated, missing: { <reason>: n },
//      figures: { <metric>: { value, interval, against: { value, interval } } } | null, queue: { delay_min, idle_min }, verdict, why } } }] }
export function replayReport(e, { draws = DRAWS } = {}) {
  const bad = checkReplay(e);
  if (bad) return { invalid: `the evidence is invalid: ${bad}`, cohorts: [] };
  if (e.digest !== digestOf(e)) return { invalid: 'the evidence does not match its digest', cohorts: [] };
  const comparators = POLICIES.map((p) => { const c = e.comparators.find((x) => x.policy === p); return { ...c, limits: limitsOf(c, e) }; });
  const all = Map.groupBy(e.cases, cohortKey);
  const settled = new Map([...all].map(([k, its]) => [k, its.filter((c) => c.settled)]));
  const barred = (c) => c.licence === null;
  const queues = Object.fromEntries(comparators.map((c) => [c.policy, barred(c) ? { why: 'no licence is recorded for it' } : queueOf(c.policy, e, settled)]));
  const recorded = recordedQueue(e);
  const cohorts = [...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, its]) => {
    const cases = settled.get(key);
    const policies = Object.fromEntries(comparators.map((c) => {
      const os = outcomes(cases, pickOf(c.policy), MIN_DONORS), missing = {};
      for (const o of os) if (!found(o)) add(missing, o.basis);
      const count = (basis) => os.filter((o) => o.basis === basis).length;
      const figures = !cases.length || Object.keys(missing).length || barred(c) ? null : figuresOf(cases, c.policy, { fx: e.fx.gbp, seed: `${e.seed}:${key}`, draws });
      const at = { observed: count('observed'), estimated: count('estimated'), missing, figures };
      return [c.policy, { ...at, queue: queueFor(queues[c.policy], key), ...verdictOf(c.policy, { ...at, limits: c.limits, settled: cases.length }) }];
    }));
    return { cohort: key, tickets: its.length, settled: cases.length, unsettled: its.length - cases.length, recorded: queueFor(recorded, key), policies };
  });
  const simulation = Object.fromEntries(Object.entries(queues).map(([p, { why, idle_min = null, duplicates = null, held = null, refused = null, stale = null }]) => [p, { why, idle_min, duplicates, held, refused, stale }]));
  return { invalid: null, digest: e.digest, window: e.window, slots: e.slots, fx: e.fx, notes: e.notes, unread: e.unread, comparators, simulation, cohorts };
}

// ---- rendering -----------------------------------------------------------------------------------
const fmt = (v, digits = 2) => (v === null || v === undefined ? 'unknown' : v.toFixed(digits));
const range = (i, digits) => (i ? `[${fmt(i[0], digits)}, ${fmt(i[1], digits)}]` : 'no interval');
const LABEL = { heads_per_hour: 'accepted heads per worker hour', heads_per_gbp: 'accepted heads per pound at API prices', quality: 'accepted first time' };

export function renderReplay(r) {
  const out = ['Frozen policy replay (the same finished tickets under each policy; nothing was run)'];
  if (r.invalid) return [...out, `  verdict: inconclusive`, `    ${r.invalid}`];
  out.push(`  evidence ${r.digest}, ${r.window.from} to ${r.window.until}, records reach ${r.window.covered_days} of ${r.window.days} days, ${r.slots} worker slot(s), $1 = £${r.fx.gbp} (${r.fx.as_of})`);
  out.push('  Comparators:');
  for (const c of r.comparators) {
    out.push(`    ${c.policy}: ${c.name}, version ${c.version ?? 'unknown'}, licence ${c.licence ?? 'NONE RECORDED'}${c.source ? `, ${c.source}` : ''}`);
    for (const u of c.unsupported) out.push(`      does not support: ${u}`);
    for (const l of c.limits) out.push(`      limitation: ${l}`);
  }
  if (r.notes.length) out.push('  What the records could not say:', ...r.notes.map((n) => `    ${NOTES[n]}`));
  out.push('  Simulated queue, every policy given the same arrivals, slots and closed providers:');
  for (const [p, s] of Object.entries(r.simulation)) {
    out.push(s.why ? `    ${p}: not simulated, ${s.why}`
      : `    ${p}: avoidable idle ${fmt(s.idle_min, 0)} min, tickets claimed twice ${s.duplicates.length}, repeat starts refused ${s.refused}, stale results refused ${s.stale}, still held ${s.held.length}`);
  }
  if (r.unread) out.push(`  ${r.unread} more ticket(s) started in the window with no finished session on record, so they are in no cohort`);
  if (!r.cohorts.length) out.push('  No ticket started in the window.');
  for (const c of r.cohorts) {
    out.push(`  Cohort ${c.cohort}: ${c.tickets} ticket(s), ${c.settled} finished, ${c.unsettled} with no verified result yet and left out`);
    out.push(`    as recorded: queue delay ${fmt(c.recorded.delay_min, 0)} min, idle at most ${fmt(c.recorded.idle_min, 0)} min (other work in the slots is not seen)`);
    for (const [p, x] of Object.entries(c.policies)) {
      out.push(`    ${p}: ${x.verdict}; ${x.observed} result(s) seen, ${x.estimated} estimated, ${sum(Object.values(x.missing))} missing`, ...x.why.map((w) => `      ${w}`));
      if (!x.figures) out.push('      figures withheld');
      else for (const [m, f] of Object.entries(x.figures)) {
        out.push(`      ${LABEL[m]} ${fmt(f.value, 3)}, 95% ${range(f.interval, 3)}${f.against ? `; against current ${fmt(f.against.value, 3)}, 95% ${range(f.against.interval, 3)}` : ''}`);
      }
      out.push(`      simulated queue delay ${fmt(x.queue.delay_min, 0)} min, idle ${fmt(x.queue.idle_min, 0)} min`);
    }
  }
  return [...out, '  An estimate stands in for a result nobody saw. No verdict here is a win, and none changes a start.'];
}
