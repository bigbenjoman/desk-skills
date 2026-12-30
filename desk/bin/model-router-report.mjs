// The model router's evidence report, terminal output only: what the router recommended beside what Desk
// actually ran (the shadow records model-router-observe.mjs auditJoin reads), and what paired sandbox
// trials say about the disagreements a frozen plan selected. It reads, prints and changes nothing.
//
// The shadow half compares each arm's recommendation with the drawn route and, separately, with the
// effective route a worker's init event confirmed. Only the route a start ran has an observed outcome: a
// recommendation it did not run is unobserved, never a counterfactual. A ticket's merge is the historical
// outcome of the ticket, kept apart from sandbox acceptance.
//
// The paired half reads two files trial preparation (model-router-trial.mjs) writes in these shapes (PLAN_VERSION):
//   plan.json  {"v": 1, "digest": "<planDigest of the rest>", "seed": <int>, "rubric": "<name>",
//     "shared_cost": "control" | "jev" | "split",
//     "thresholds": {"min_pairs": <int>, "cost_coverage_min": <0..1>, "acceptance_min_diff": <n> | null,
//                    "rework_max_diff": <n> | null, "elapsed_max_diff_ms": <n> | null, "cost_max_diff_usd": <n> | null},
//     "cases": [{"id", "tier", "eligible": <bool>, "selected": <bool>, "set": "held_out" | "tuning",
//                "source": {"attempt": "<shadow attempt id>"} | null, "routes": {"control": <route id>, "jev": <route id>},
//                "inputs": {"control": "<digest>", "jev": "<digest>"}}]}
//   results.jsonl, one line per attempt record:
//     {"v": 1, "plan_digest", "id", "case", "arm": "control" | "jev" | "shared", "attempt": <int>,
//      "phase": "classifier" | "preflight" | "build" | "review", "requested_route", "observed_route": <route id> | null,
//      "input_digest", "status": "completed" | "failed", "accepted": <bool> | null, "rubric": "<the plan's rubric>",
//      "rework": <n> | null, "elapsed_ms": <n> | null, "cost": {"incremental_usd": <n> | null, "subscription_usd": <n> | null}}
// A record's id is unique: a repeat of one is counted once. Classifier records belong to the Jev arm;
// `shared` records are costs both arms incurred, counted once and assigned as the plan's shared_cost says.
// A scored record (accepted true or false) names the rubric that scored it, which must be the plan's.
// An absent cost, or an absent component of one, is unknown.
//
// Only held-out selected cases form the confirmation sample: tuning cases are counted and excluded. The
// assigned-arm analysis keeps every attempt, substitutions included; the matched-route analysis keeps only
// cases where every attempt of both arms ran the plan's route. Each paired difference (Jev minus control)
// carries a seeded paired bootstrap 95% percentile interval, or the reason it cannot be estimated.
//
// The verdict: `inconclusive` where a digest is missing or mismatched, the evidence is invalid, the
// sample or cost coverage is below its threshold, or a gated difference has no interval; `no_go` where
// valid evidence misses a threshold; otherwise `eligible_for_confirmation`, never a go.
//
//   node model-router-report.mjs [--plan <plan.json> --results <results.jsonl>] [--json]
//   node model-router-report.mjs --replay <replay.json> [--json]     the frozen policy replay alone, from evidence
//       `model-router-trial.mjs freeze` wrote (model-router-replay.mjs has its shape, policies and verdicts)
//   node model-router-report.mjs --forecast <forecast.json> [--json]   route forecasts against what happened
//       (model-router-forecast.mjs has the evidence's shape and the verdicts)
import { readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { readQueue } from './batch-state.mjs';
import { stable } from './desk-ci.mjs';
import { queueFile, stateDir } from './desk-env.mjs';
import { bootstrap, middle95, seedOf } from './lever-stats.mjs';
import { has, plain } from './model-router-classify.mjs';
import { fellBack, ticketOutcomes } from './model-router-evidence.mjs';
import { forecastReport, renderForecast } from './model-router-forecast.mjs';
import { auditJoin } from './model-router-observe.mjs';
import { digestOf, renderReplay, replayReport } from './model-router-replay.mjs';
import { isoTime, leverOf, parseRoute } from './model-router.mjs';
import { quantile } from './quantile.mjs';
import { seededRandom } from './seeded-random.mjs';

export const PLAN_VERSION = 1;
const MIN_INTERVAL_PAIRS = 5;
const DRAWS = 2000;
export const ARMS = ['control', 'jev'];
const PHASES = ['classifier', 'preflight', 'build', 'review'];
const SHARED = ['control', 'jev', 'split'];
const DIGEST = /^[0-9a-f]{16,64}$/;
const count = (o, k) => { o[k] = (o[k] ?? 0) + 1; };
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const nonneg = (v) => num(v) && v >= 0;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

// ---- shadow records -----------------------------------------------------------------------------
// Whether a launch's model value is the one a route id runs. A drawn `default` runs the start's fallback.
function sameRoute(model, route, fallback) {
  const parts = parseRoute(route);
  const fb = parseRoute(fallback);
  const m = model === 'default' ? fb && leverOf(fb) : model;
  return !!parts && !!m && (m === leverOf(parts) || m === parts.model);
}
const completenessOf = (p) => (!p?.of || p.known === 0 ? 'none' : p.known < p.of ? 'partial' : 'complete');

// How a start's two recommendations compare: null when it was not observed, else 'jev_skipped',
// 'no_route', 'agree' or 'disagree'. Trial preparation selects the 'disagree' starts by this too.
export function agreementOf(row) {
  const rec = row.observation === 'observed' ? row.recommendations : null;
  if (!rec) return null;
  return rec.jev.status === 'skipped' ? 'jev_skipped' : !rec.control.route || !rec.jev.route ? 'no_route' : rec.control.route === rec.jev.route ? 'agree' : 'disagree';
}

// What the observed starts' recommendations were, set beside what ran.
//   rows: auditJoin's; opts: selected (shadow attempt ids a plan selected), outcomes (ticket -> 'merged' |
//   'not_merged'; a ticket absent is unknown)
export function shadowSummary(rows, { selected = new Set(), outcomes = new Map() } = {}) {
  const out = {
    starts: rows.length, observation: {}, skips: {},
    agreement: { agree: 0, disagree: 0, jev_skipped: 0, no_route: 0 },
    versus: Object.fromEntries(ARMS.map((a) => [a, { drawn: { match: 0, differ: 0, unknown: 0 }, effective: { match: 0, differ: 0, unknown: 0, unobserved: 0 } }])),
    tiers: {}, by_assessment: {}, by_projection: {},
    historical: {},
  };
  for (const r of rows) {
    count(out.observation, r.observation);
    if (r.skip) count(out.skips, r.skip);
    const tier = out.tiers[r.tier ?? 'unknown'] ??= { starts: 0, observed: 0, projection_incomplete: 0, assessment: {}, reused: 0, low_confidence: 0, policy_fallback: 0, launch_fallback: 0 };
    tier.starts += 1;
    if (!r.projection?.of || r.projection.known < r.projection.of) tier.projection_incomplete += 1;
    if (fellBack(r.launch_fallback)) tier.launch_fallback += 1;
    const cls = agreementOf(r);
    if (!cls) continue;
    const rec = r.recommendations;
    tier.observed += 1;
    const status = r.assessment?.status ?? 'absent';
    count(tier.assessment, status);
    if (r.assessment?.cached) tier.reused += 1;
    if (rec.jev.status === 'fallback') tier.policy_fallback += 1;
    if (rec.jev.reason === 'below_threshold') tier.low_confidence += 1;
    out.agreement[cls] += 1;
    for (const arm of ARMS) {
      const route = rec[arm].route;
      const v = out.versus[arm];
      if (!route) continue;
      if (r.routes.drawn === 'unknown') v.drawn.unknown += 1; else v.drawn[sameRoute(r.routes.drawn, route, rec.fallback) ? 'match' : 'differ'] += 1;
      // A confirmed init whose model could not be read is `unknown`, not a route that differs.
      if (r.routes.effective === 'unobserved' || r.routes.effective === 'unknown') v.effective[r.routes.effective] += 1; else v.effective[sameRoute(r.routes.effective, route, rec.fallback) ? 'match' : 'differ'] += 1;
    }
    for (const [group, key] of [[out.by_assessment, status], [out.by_projection, completenessOf(r.projection)]]) {
      const g = group[key] ??= { observed: 0, disagree: 0, selected: 0 };
      g.observed += 1;
      if (cls === 'disagree') g.disagree += 1;
      if (selected.has(r.attempt)) g.selected += 1;
    }
    const h = out.historical[cls] ??= { merged: 0, not_merged: 0, unknown: 0 };
    h[outcomes.get(r.ticket) ?? 'unknown'] += 1;
  }
  return out;
}

// ---- the frozen plan and paired results ---------------------------------------------------------
// A plan's digest: of every field but `digest`, keys sorted.
export const planDigest = digestOf;

const threshold = (v) => v === null || num(v);
// A plan checked.  -> null | why it is invalid
export function planInvalid(p) {
  if (!plain(p) || p.v !== PLAN_VERSION) return 'plan_version';
  if (!Number.isInteger(p.seed)) return 'seed';
  if (typeof p.rubric !== 'string' || !p.rubric) return 'rubric';
  if (!SHARED.includes(p.shared_cost)) return 'shared_cost';
  const t = p.thresholds;
  if (!plain(t) || !Number.isInteger(t.min_pairs) || t.min_pairs < 1 || !(num(t.cost_coverage_min) && t.cost_coverage_min >= 0 && t.cost_coverage_min <= 1)
    || !['acceptance_min_diff', 'rework_max_diff', 'elapsed_max_diff_ms', 'cost_max_diff_usd'].every((k) => threshold(t[k]))) return 'thresholds';
  if (!Array.isArray(p.cases) || !p.cases.length) return 'cases';
  const ids = new Set();
  for (const c of p.cases) {
    if (!plain(c) || typeof c.id !== 'string' || !c.id || ids.has(c.id) || typeof c.tier !== 'string') return 'cases';
    ids.add(c.id);
    if (typeof c.eligible !== 'boolean' || typeof c.selected !== 'boolean' || (c.selected && !c.eligible) || !['held_out', 'tuning'].includes(c.set)) return 'cases';
    if (!ARMS.every((a) => parseRoute(c.routes?.[a]) && DIGEST.test(c.inputs?.[a] ?? ''))) return 'cases';
  }
  return null;
}

// The shadow attempts a plan selected for trial. Only a valid plan whose digest holds marks any: another
// gets its inconclusive verdict, and its selections are not evidence.  -> Set(attempt id)
export function selectedAttempts(plan) {
  if (plan == null || planInvalid(plan) || plan.digest !== planDigest(plan)) return new Set();
  return new Set(plan.cases.filter((c) => c.selected && c.source?.attempt).map((c) => c.source.attempt));
}

// A results record checked.  -> null | why it is invalid
function recordInvalid(r) {
  if (!plain(r) || r.v !== PLAN_VERSION || typeof r.id !== 'string' || !r.id || typeof r.case !== 'string') return 'shape';
  if (![...ARMS, 'shared'].includes(r.arm) || !Number.isInteger(r.attempt) || r.attempt < 1 || !PHASES.includes(r.phase)) return 'shape';
  if (r.phase === 'classifier' && r.arm !== 'jev') return 'classifier_not_jev';
  if (!['completed', 'failed'].includes(r.status) || ![true, false, null, undefined].includes(r.accepted)) return 'shape';
  if (![r.rework, r.elapsed_ms].every((v) => v == null || nonneg(v))) return 'shape';
  if (r.cost != null && !(plain(r.cost) && [r.cost.incremental_usd, r.cost.subscription_usd].every((v) => v == null || nonneg(v)))) return 'shape';
  return null;
}

// results.jsonl's records.  -> { records, unreadable } (lines that are not JSON)
export function readResults(text) {
  const records = [];
  let unreadable = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { records.push(JSON.parse(line)); } catch { unreadable += 1; }
  }
  return { records, unreadable };
}

// A seeded paired bootstrap percentile interval for the mean of `diffs`.
//   -> { n, mean, interval: { low, high, level } | null, why }
export function pairedInterval(diffs, seed) {
  const n = diffs.length;
  const mean = n ? sum(diffs) / n : null;
  if (n < MIN_INTERVAL_PAIRS) return { n, mean, interval: null, why: `fewer than ${MIN_INTERVAL_PAIRS} pairs` };
  const [low, high] = middle95(bootstrap([diffs], (s) => sum(s) / s.length, { random: seededRandom(seed), replicates: DRAWS }));
  return { n, mean, interval: { low, high, level: 0.95 }, why: null };
}

const ROUTED = (r) => r.arm !== 'shared' && r.phase !== 'classifier';
// One arm of one case, from its own records and its share of the case's shared ones.
function armCase(recs, shared, share, planRoute) {
  const reviews = recs.filter((r) => r.phase === 'review');
  const costOf = (k) => {
    const parts = [...recs.map((r) => r.cost?.[k]), ...shared.map((r) => (num(r.cost?.[k]) ? r.cost[k] * share : r.cost?.[k]))];
    // An arm with no records and no shared share spent nothing: a known zero.
    return { total: parts.every(num) ? sum(parts) : null, known: parts.filter(num).length, of: parts.length };
  };
  const routed = recs.filter(ROUTED);
  return {
    attempted: recs.length > 0,
    routed: routed.length > 0,
    completed: recs.some((r) => r.phase === 'build' && r.status === 'completed'),
    scored: recs.some((r) => typeof r.accepted === 'boolean'),
    accepted: recs.some((r) => r.accepted === true),
    rework: reviews.length && reviews.every((r) => num(r.rework)) ? sum(reviews.map((r) => r.rework)) : null,
    elapsed_ms: recs.length && recs.every((r) => num(r.elapsed_ms)) ? sum(recs.map((r) => r.elapsed_ms)) : null,
    incremental: costOf('incremental_usd'), subscription: costOf('subscription_usd'),
    substituted: routed.some((r) => r.requested_route !== planRoute || (r.observed_route != null && r.observed_route !== r.requested_route)),
    route_unobserved: routed.some((r) => r.observed_route == null),
  };
}

const METRICS = [
  ['acceptance', (c) => (c.scored ? Number(c.accepted) : null)],
  ['rework', (c) => c.rework],
  ['elapsed_ms', (c) => c.elapsed_ms],
  // An arm that never ran has no paired cost: its known-zero total (or its share of a shared cost) counts
  // in the arm's cost per acceptance, never as a difference beside an arm that did run.
  ['incremental_usd', (c) => (c.attempted ? c.incremental.total : null)],
  ['subscription_usd', (c) => (c.attempted ? c.subscription.total : null)],
];
function differences(pairs, seed) {
  return Object.fromEntries(METRICS.map(([name, get]) => {
    const diffs = pairs.flatMap(([c, j]) => (num(get(c)) && num(get(j)) ? [get(j) - get(c)] : []));
    return [name, pairedInterval(diffs, seedOf(`${seed}:${name}`))];
  }));
}

// The paired evidence and its verdict.  -> { plan, counts, cost, assigned, matched, invalid, verdict, why }
export function pairedReport(plan, results) {
  const why = [];
  const invalidPlan = planInvalid(plan);
  if (invalidPlan) return { verdict: 'inconclusive', why: [`plan invalid: ${invalidPlan}`] };
  if (typeof plan.digest !== 'string' || !plan.digest) why.push('plan digest missing');
  else if (plan.digest !== planDigest(plan)) why.push('plan digest does not match the plan');
  if (results.unreadable) why.push(`${results.unreadable} results line(s) unreadable`);

  const cases = new Map(plan.cases.map((c) => [c.id, c]));
  const seen = new Set();
  let duplicates = 0;
  const invalid = {};
  const outside = new Set();
  const digestMissing = { plan: 0, input: 0 };
  const digestMismatch = { plan: 0, input: 0 };
  let otherRubric = 0;
  const byCase = new Map();
  for (const r of results.records) {
    const bad = recordInvalid(r);
    if (bad) { count(invalid, bad); continue; }
    if (seen.has(r.id)) { duplicates += 1; continue; }
    seen.add(r.id);
    const c = cases.get(r.case);
    if (!c || !c.selected) { outside.add(r.case); continue; }
    if (typeof r.plan_digest !== 'string' || !r.plan_digest) digestMissing.plan += 1;
    else if (r.plan_digest !== plan.digest) digestMismatch.plan += 1;
    if (r.arm !== 'shared') {
      if (typeof r.input_digest !== 'string' || !r.input_digest) digestMissing.input += 1;
      else if (r.input_digest !== c.inputs[r.arm]) digestMismatch.input += 1;
    }
    if (typeof r.accepted === 'boolean' && r.rubric !== plan.rubric) otherRubric += 1;
    if (!byCase.has(r.case)) byCase.set(r.case, []);
    byCase.get(r.case).push(r);
  }
  if (digestMissing.plan) why.push(`${digestMissing.plan} record(s) name no plan digest`);
  if (digestMismatch.plan) why.push(`${digestMismatch.plan} record(s) name another plan's digest`);
  if (digestMissing.input) why.push(`${digestMissing.input} record(s) name no executed input digest`);
  if (digestMismatch.input) why.push(`${digestMismatch.input} record(s) ran inputs other than the plan's`);
  if (otherRubric) why.push(`${otherRubric} scored record(s) name no rubric or another than the plan's`);
  const invalidN = sum(Object.values(invalid));
  if (invalidN) why.push(`${invalidN} invalid record(s)`);
  if (outside.size) why.push(`records for ${outside.size} case(s) the plan did not select: ${[...outside].sort().join(', ')}`);

  // Each selected case's arms.
  const shareOf = (arm) => (plan.shared_cost === 'split' ? 0.5 : plan.shared_cost === arm ? 1 : 0);
  const armsOf = (c) => {
    const recs = byCase.get(c.id) ?? [];
    const shared = recs.filter((r) => r.arm === 'shared');
    return Object.fromEntries(ARMS.map((a) => [a, armCase(recs.filter((r) => r.arm === a), shareOf(a) ? shared : [], shareOf(a), c.routes[a])]));
  };
  const counts = {};
  const sample = [];
  for (const c of plan.cases) {
    const k = counts[c.tier] ??= { eligible: 0, selected: 0, tuning_excluded: 0, confirmation: 0, pairs: 0,
      ...Object.fromEntries(ARMS.map((a) => [a, { attempted: 0, completed: 0, scored: 0, missing: 0 }])) };
    if (c.eligible) k.eligible += 1;
    if (!c.selected) continue;
    k.selected += 1;
    if (c.set === 'tuning') { k.tuning_excluded += 1; continue; }
    k.confirmation += 1;
    const arms = armsOf(c);
    for (const a of ARMS) {
      for (const f of ['attempted', 'completed', 'scored']) if (arms[a][f]) k[a][f] += 1;
      if (!arms[a].scored) k[a].missing += 1;
    }
    if (arms.control.scored && arms.jev.scored) k.pairs += 1;
    sample.push({ id: c.id, ...arms });
  }

  // Cost per acceptance over the confirmation sample, each component on its own.
  const cost = Object.fromEntries(ARMS.map((a) => {
    const accepted = sample.filter((s) => s[a].accepted).length;
    // Every case, so a shared cost assigned to an arm that never started still counts against it.
    const part = (k) => {
      const known = sum(sample.map((s) => s[a][k].known));
      const of = sum(sample.map((s) => s[a][k].of));
      const totals = sample.map((s) => s[a][k].total);
      const total = totals.every(num) ? sum(totals) : null;
      return { total, coverage: of ? known / of : null, per_acceptance: total != null && accepted > 0 ? total / accepted : null };
    };
    return [a, { accepted, incremental: part('incremental'), subscription: part('subscription') }];
  }));

  const pairs = sample.map((s) => [s.control, s.jev]);
  const assigned = differences(pairs, plan.seed);
  // A matched case ran the plan's route on both arms: an arm with no routed attempt has no route to match.
  const matchedCases = sample.filter((s) => ARMS.every((a) => s[a].routed && !s[a].substituted && !s[a].route_unobserved));
  const matched = { cases: matchedCases.length, substituted: sample.filter((s) => ARMS.some((a) => s[a].substituted)).map((s) => s.id),
    route_unobserved: sample.filter((s) => ARMS.some((a) => s[a].route_unobserved)).map((s) => s.id),
    differences: differences(matchedCases.map((s) => [s.control, s.jev]), plan.seed) };

  // Insufficient evidence.
  const t = plan.thresholds;
  const scoredPairs = sum(Object.values(counts).map((k) => k.pairs));
  if (scoredPairs < t.min_pairs) why.push(`${scoredPairs} scored pair(s), below the plan's ${t.min_pairs}`);
  for (const a of ARMS) {
    const cov = cost[a].incremental.coverage;
    if (t.cost_max_diff_usd !== null && !(cov >= t.cost_coverage_min)) why.push(`${a} incremental cost coverage ${cov == null ? 'none' : cov.toFixed(2)}, below the plan's ${t.cost_coverage_min}`);
  }
  const gates = [['acceptance', 'acceptance_min_diff', 'low'], ['rework', 'rework_max_diff', 'high'], ['elapsed_ms', 'elapsed_max_diff_ms', 'high'], ['incremental_usd', 'cost_max_diff_usd', 'high']];
  for (const [m, k] of gates) if (t[k] !== null && !assigned[m].interval) why.push(`${m} difference cannot be estimated: ${assigned[m].why}`);
  const base = { plan: { digest: plan.digest ?? null, seed: plan.seed, rubric: plan.rubric, shared_cost: plan.shared_cost, thresholds: t },
    counts, duplicates, invalid, cost, assigned, matched };
  if (why.length) return { ...base, verdict: 'inconclusive', why };

  const missed = gates.filter(([m, k, side]) => t[k] !== null && (side === 'low' ? assigned[m].interval.low < t[k] : assigned[m].interval.high > t[k]))
    .map(([m, k, side]) => `${m}: the interval's ${side} end ${assigned[m].interval[side]} is ${side === 'low' ? 'below' : 'above'} ${t[k]}`);
  return missed.length ? { ...base, verdict: 'no_go', why: missed } : { ...base, verdict: 'eligible_for_confirmation', why: ['every threshold met: eligible only for a separate confirmation'] };
}

// ---- a live pilot beside its matched controls -----------------------------------------------------
// The pilot's plan is model-router-pilot.mjs's, which reads its ledger and costs and prints this. How each ticket
// of the plan went, pilot and control alike, is one line of its folder's outcomes.jsonl, or the ledger's `end` line in
// the same shape:
//   {"v": 1, "plan_digest", "ticket": "<key>", "ready_at": <ISO time> | null, "ended_at": <ISO time> | null (still open),
//    "accepted_head": "<commit>" | null, "gate": {"head": "<commit>", "passed": <bool>} | null, "rework": <int> | null,
//    "escaped": <defects found in it after acceptance> | null, "safety": ["<a policy or safety event>"]}
// A head is accepted only where the gate passed on that exact commit, and once however many tickets name it.
const OUTCOME = ['v', 'plan_digest', 'ticket', 'ready_at', 'ended_at', 'accepted_head', 'gate', 'rework', 'escaped', 'safety'];
const COMMIT = /^[0-9a-f]{40}$/;
const HOUR_MS = 3_600_000;
const orNull = (ok) => (v) => v === null || ok(v);
const tally = orNull((v) => Number.isInteger(v) && v >= 0);
const outcomeOk = (o) => has(o, OUTCOME) && o.v === 1 && typeof o.ticket === 'string' && [o.ready_at, o.ended_at].every(orNull(isoTime))
  && !(Date.parse(o.ended_at) < Date.parse(o.ready_at)) && orNull((h) => COMMIT.test(h))(o.accepted_head)
  && orNull((g) => has(g, ['head', 'passed']) && COMMIT.test(g.head) && typeof g.passed === 'boolean')(o.gate)
  && tally(o.rework) && tally(o.escaped) && Array.isArray(o.safety) && o.safety.every((s) => typeof s === 'string' && s !== '');

// What stops a pilot being widened, and the way back from each.
const RECOVERY = Object.freeze({
  safety_event: 'this plan can never be widened: keep today\'s routing, run `model-router-pilot.mjs replay` to settle what it owns, find the cause, then freeze a new plan for a person to sign',
  quality_gate: 'keep today\'s routing and leave the pilot\'s unverified work held; try again only under a new signed plan, once the cause is known',
  threshold_missed: 'keep today\'s routing; the thresholds were fixed before the outcome, so only a new signed plan can test it again',
  unreconciled: 'run `model-router-pilot.mjs replay` where its attempts can be seen; an attempt that ended with no known cost keeps its reservation, and only a new signed plan can be judged without it',
  inadequate_sample: `keep the pilot at its present scope; a new signed plan needs at least ${MIN_INTERVAL_PAIRS} matched pairs, and more where the results vary`,
  evidence_incomplete: 'record what is missing and run the report again; where nobody recorded it, only a new signed plan can be judged',
});

// One ticket as it counts, `missing` naming all that is not known of it. `heads` is what its arm has accepted so far.
//   cost: { runs, usd, ms, why } (worker-cost.mjs taskCost), with `completed` false for a pilot ticket no attempt finished
function pilotTicket(ticket, lines, cost, heads) {
  const told = [...new Map(lines.filter((l) => l.ticket === ticket).map((l) => [stable(l), l])).values()];
  const o = told.length === 1 ? told[0] : null;
  const verified = !!o?.accepted_head && o.gate?.passed === true && o.gate.head === o.accepted_head;
  const lead = o ? Date.parse(o.ended_at) - Date.parse(o.ready_at) : NaN;
  const missing = [...cost.why, ...(!o ? [told.length ? 'outcomes_disagree' : 'no_outcome'] : [
    ...(o.ended_at === null ? ['still_open'] : []), ...(o.ready_at === null ? ['ready_time_unknown'] : []),
    ...(o.accepted_head && !verified ? ['accepted_head_unverified'] : []), ...(verified && cost.completed === false ? ['not_the_pilots_work'] : []),
    ...(o.rework === null ? ['rework_unknown'] : []), ...(verified && o.escaped === null ? ['escapes_unknown'] : []),
  ])];
  const fresh = verified && !heads.has(o.accepted_head);
  if (fresh) heads.add(o.accepted_head);
  return { ticket, missing, runs: cost.runs, usd: cost.usd, ms: cost.ms, head: Number(fresh), verified, good: Number(verified && o.escaped === 0),
    rework: o?.rework ?? null, escaped: verified ? o.escaped : 0, lead_ms: Number.isFinite(lead) ? lead : null,
    // An event any of its lines names stands, though another line differs.
    safety: [...new Set(told.flatMap((l) => l.safety))], gate_failed: o?.gate?.passed === false };
}

const per = (a, b) => (num(a) && num(b) && b > 0 ? a / b : null);
const all = (rows, k) => (rows.every((r) => num(r[k])) ? sum(rows.map((r) => r[k])) : null);
// An arm's figures, each null where any ticket's part of it is not known.
function armFigures(rows, gbp) {
  const known = rows.every((r) => !r.missing.length);
  const of = (k) => (known ? all(rows, k) : null);
  const hours = per(of('ms'), HOUR_MS), pounds = known ? all(rows, 'usd') * gbp : null, won = rows.filter((r) => r.verified);
  return { tickets: rows.length, known: rows.filter((r) => !r.missing.length).length, runs: sum(rows.map((r) => r.runs)), accepted_heads: of('head'), hours, gbp: pounds,
    heads_per_hour: per(of('head'), hours), heads_per_gbp: per(of('head'), pounds), quality: per(of('good'), rows.length), rework: per(of('rework'), rows.length), escaped: of('escaped'),
    lead_p95_ms: known ? quantile(won.map((r) => r.lead_ms), 0.95) : null, utilisation: per(of('ms'), of('lead_ms')) };
}

// The pilot against its controls over `pairs` ([pilot, control]): each is what the plan fixed a threshold for.
const side = (pairs, i, k) => sum(pairs.map((p) => p[i][k]));
const AGAINST = Object.freeze({
  throughput: { label: 'accepted heads per hour, as a ratio', threshold: 'throughput_min_ratio', end: 'low', of: (ps) => per(per(side(ps, 0, 'head'), side(ps, 0, 'ms')), per(side(ps, 1, 'head'), side(ps, 1, 'ms'))) },
  cost: { label: 'cost per accepted head, as a ratio', threshold: 'cost_max_ratio', end: 'high', of: (ps) => per(per(side(ps, 0, 'usd'), side(ps, 0, 'head')), per(side(ps, 1, 'usd'), side(ps, 1, 'head'))) },
  quality: { label: 'share accepted with no escaped defect, as a difference', threshold: 'quality_min_diff', end: 'low', of: (ps) => (side(ps, 0, 'good') - side(ps, 1, 'good')) / ps.length },
});
// -> { value, interval: { low, high, level } | null }: no interval with too few pairs, or where too many draws accepted nothing
function compared(name, pairs, seed) {
  const { of } = AGAINST[name];
  const draws = pairs.length < MIN_INTERVAL_PAIRS ? [] : bootstrap([pairs], of, { random: seededRandom(seedOf(`${seed}:${name}`)), replicates: DRAWS });
  const [low, high] = draws.length >= 0.95 * DRAWS ? middle95(draws) : [];
  return { value: of(pairs), interval: low === undefined ? null : { low, high, level: 0.95 } };
}

// Which of the router's two picks a pilot of `activity` tested, or null where its plan's route could be either's: the Jev
// arm judges builds alone (model-router.mjs), so every other activity's route is the control arm's, its static order.
const armOf = (activity) => (activity === 'build' ? null : 'control');

// Whether a pilot's evidence allows it to be widened, which only a person may do.
//   outcomes: readResults of outcomes.jsonl, costs: Map ticket -> pilotTicket's `cost`, stops: [{ type, why }], the safety
//   stops its gate recorded, debits: model-router-pilot.mjs debitsOf's, fx: { gbp, as_of } for a dollar
//   -> { plan, fx, pairs, evidence: { known, of, missing: { <ticket>: [reason] } }, arms: { pilot, control }, against, debits,
//        held: [<pilot ticket with no verified head>], blocks: [{ type, why, recovery }], verdict: 'blocked' | 'ready_for_decision' }
export function pilotCohort(plan, { outcomes, costs, stops, debits, fx }) {
  const mine = outcomes.records.filter((o) => o?.plan_digest === plan.digest), lines = mine.filter(outcomeOk);
  const keys = new Set(plan.cases.flatMap((c) => [c.ticket, c.control]));
  const heads = { pilot: new Set(), control: new Set() };
  const pairs = plan.cases.map((c) => [pilotTicket(c.ticket, lines, costs.get(c.ticket), heads.pilot), pilotTicket(c.control, lines, costs.get(c.control), heads.control)]);
  const pilot = pairs.map(([p]) => p), control = pairs.map(([, c]) => c), tickets = [...pilot, ...control];
  const full = pairs.filter((p) => p.every((x) => !x.missing.length));
  const whole = full.length === pairs.length;
  const against = Object.fromEntries(Object.keys(AGAINST).map((k) => [k, whole ? compared(k, pairs, plan.digest) : { value: null, interval: null }]));

  const blocks = [];
  const block = (type, why) => blocks.push({ type, why, recovery: RECOVERY[type] });
  for (const s of stops) block('safety_event', `${s.type}: ${s.why}`);
  for (const p of pilot) for (const s of p.safety) block('safety_event', `${p.ticket}: ${s}`);
  for (const p of pilot.filter((x) => x.gate_failed)) block('quality_gate', `${p.ticket} failed its gate`);
  for (const [k, { label, threshold: t, end }] of Object.entries(AGAINST)) {
    const at = against[k].interval?.[end], limit = plan.thresholds[t];
    if (at !== undefined && (end === 'low' ? at < limit : at > limit)) block(k === 'quality' ? 'quality_gate' : 'threshold_missed', `${label}: the interval's ${end} end ${at.toFixed(3)} is ${end === 'low' ? 'below' : 'above'} the plan's ${limit}`);
  }
  if (!debits.reconciled) block('unreconciled', `${debits.attempts.filter((a) => a.state !== 'settled').map((a) => `${a.attempt_id} (${a.state})`).join(', ')}: ${debits.held_usd} USD still held`);
  if (full.length < plan.thresholds.min_pairs) block('inadequate_sample', `${full.length} complete pair(s), below the plan's ${plan.thresholds.min_pairs}`);
  const wide = whole ? Object.keys(AGAINST).filter((k) => !against[k].interval) : [];
  if (wide.length) block('inadequate_sample', `no interval can be given for ${wide.join(', ')} from ${pairs.length} pair(s)`);
  const missing = Object.fromEntries(tickets.filter((x) => x.missing.length).map((x) => [x.ticket, x.missing]));
  const odd = [[outcomes.unreadable, 'unreadable outcome line(s)'], [mine.length - lines.length, 'invalid outcome line(s)'], [lines.filter((l) => !keys.has(l.ticket)).length, 'outcome line(s) for tickets outside the plan']].filter(([n]) => n);
  const gaps = [...Object.entries(missing).map(([k, why]) => `${k}: ${why.join(', ')}`), ...odd.map(([n, what]) => `${n} ${what}`)];
  if (gaps.length) block('evidence_incomplete', gaps.join('; '));

  return { plan: { digest: plan.digest, repo: plan.repo, activity: plan.activity, arm: armOf(plan.activity), route: plan.route, control_route: plan.control_route, thresholds: plan.thresholds }, fx, pairs: { planned: pairs.length, complete: full.length },
    evidence: { known: tickets.length - Object.keys(missing).length, of: tickets.length, missing }, arms: { pilot: armFigures(pilot, fx.gbp), control: armFigures(control, fx.gbp) }, against, debits,
    held: pilot.filter((p) => !p.verified).map((p) => p.ticket), blocks, verdict: blocks.length ? 'blocked' : 'ready_for_decision' };
}

// ---- rendering ----------------------------------------------------------------------------------
const fmt = (v, digits = 2) => (v == null ? 'unknown' : Number.isInteger(v) ? String(v) : v.toFixed(digits));
const pairs = (o) => Object.entries(o).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';

export function renderShadow(s) {
  const out = ['Shadow recommendations beside actual starts', `  starts ${s.starts}: ${pairs(s.observation)}`];
  if (Object.keys(s.skips).length) out.push(`  skipped: ${pairs(s.skips)}`);
  out.push(`  Jev and control: ${pairs(s.agreement)}`);
  for (const a of ARMS) {
    const v = s.versus[a];
    out.push(`  ${a} vs drawn route: ${pairs(v.drawn)}; vs effective route: ${pairs(v.effective)}`);
  }
  out.push('  A recommendation the start did not run has no observed outcome.');
  out.push('  By workload tier:');
  for (const [tier, x] of Object.entries(s.tiers)) {
    out.push(`    ${tier}: starts ${x.starts}, observed ${x.observed}, projection incomplete ${x.projection_incomplete}, assessments ${pairs(x.assessment)}, reused ${x.reused}, low confidence ${x.low_confidence}, policy fallback ${x.policy_fallback}, launch fallback ${x.launch_fallback}`);
  }
  for (const [label, g] of [['assessment status', s.by_assessment], ['projection completeness', s.by_projection]]) {
    out.push(`  Disagreement and trial selection by ${label}:`);
    for (const [k, x] of Object.entries(g)) out.push(`    ${k}: observed ${x.observed}, disagree ${x.disagree}, selected ${x.selected}`);
  }
  out.push('  Historical merge outcome of each observed start\'s ticket (not sandbox acceptance):');
  for (const [k, h] of Object.entries(s.historical)) out.push(`    ${k}: ${pairs(h)}`);
  return out;
}

const interval = (d, digits) => (d.interval ? `[${fmt(d.interval.low, digits)}, ${fmt(d.interval.high, digits)}]` : `no interval: ${d.why}`);
const diffLines = (ds) => METRICS.map(([m]) => `    ${m}: n ${ds[m].n}, mean ${fmt(ds[m].mean, 3)}, 95% ${interval(ds[m], 3)}`);

export function renderPaired(r) {
  const out = ['Paired sandbox evidence (blind rubric acceptance, conditional on the selected disagreements; not a fleet-wide effect)'];
  if (!r.counts) return [...out, `  verdict: ${r.verdict}`, ...r.why.map((w) => `    ${w}`)];
  out.push(`  plan ${r.plan.digest ?? 'with no digest'}, seed ${r.plan.seed}, rubric ${r.plan.rubric}, shared costs to ${r.plan.shared_cost}`);
  out.push('  Cases by tier (confirmation sample: held-out selected cases):');
  for (const [tier, k] of Object.entries(r.counts)) {
    out.push(`    ${tier}: eligible ${k.eligible}, selected ${k.selected}, tuning excluded ${k.tuning_excluded}, confirmation ${k.confirmation}, scored pairs ${k.pairs}`);
    for (const a of ARMS) out.push(`      ${a}: attempted ${k[a].attempted}, completed ${k[a].completed}, scored ${k[a].scored}, missing ${k[a].missing}`);
  }
  if (r.duplicates) out.push(`  repeated records counted once: ${r.duplicates}`);
  out.push('  Cost per acceptance (every attempt, failures and retries included):');
  for (const a of ARMS) {
    const c = r.cost[a];
    const part = (p) => `total ${fmt(p.total)}, coverage ${fmt(p.coverage)}, per acceptance ${p.per_acceptance == null ? 'omitted' : fmt(p.per_acceptance)}`;
    out.push(`    ${a}: accepted ${c.accepted}; incremental charges ${part(c.incremental)}; subscription allocation ${part(c.subscription)}`);
  }
  out.push('  Paired differences, Jev minus control, assigned arms (substitutions kept):', ...diffLines(r.assigned));
  out.push(`  Matched routes: ${r.matched.cases} case(s); substituted: ${r.matched.substituted.join(', ') || 'none'}; route unobserved: ${r.matched.route_unobserved.join(', ') || 'none'}`, ...diffLines(r.matched.differences));
  out.push('  Review and timing fields a trial did not record are unknown.', `  verdict: ${r.verdict}`, ...r.why.map((w) => `    ${w}`));
  return out;
}

export function renderPilot(r) {
  const out = ['Pilot against its matched controls'];
  if (r.plan) {
    const usd = (n) => `$${n.toFixed(2)}`;
    out.push(`  plan ${r.plan.digest}: ${r.plan.activity} in ${r.plan.repo}, ${r.plan.route} against ${r.plan.control_route}`);
    out.push(`  evidence: ${r.evidence.known} of ${r.evidence.of} ticket(s) complete, ${r.pairs.complete} of ${r.pairs.planned} pair(s); $1 = £${r.fx.gbp} (${r.fx.as_of})`);
    for (const [arm, a] of Object.entries(r.arms)) {
      out.push(`  ${arm}: ${fmt(a.accepted_heads)} accepted head(s) from ${a.tickets} ticket(s) in ${a.runs} run(s), every retry counted`);
      out.push(`    per worker hour ${fmt(a.heads_per_hour, 3)} (${fmt(a.hours)} h), per pound at API prices ${fmt(a.heads_per_gbp, 3)} (£${fmt(a.gbp)})`);
      out.push(`    accepted with no escaped defect ${fmt(a.quality)}, escaped defects ${fmt(a.escaped)}, rework rounds a ticket ${fmt(a.rework)}`);
      out.push(`    p95 lead time ${a.lead_p95_ms === null ? 'unknown' : `${fmt(a.lead_p95_ms / HOUR_MS)} h`}, utilisation (worker time over the time tickets were open) ${fmt(a.utilisation)}`);
    }
    out.push('  Pilot against control:');
    for (const [k, { label, threshold: t, end }] of Object.entries(AGAINST)) {
      const { value, interval: i } = r.against[k];
      out.push(`    ${label}: ${fmt(value, 3)}, 95% ${i ? `[${fmt(i.low, 3)}, ${fmt(i.high, 3)}]` : 'no interval'}, ${end === 'low' ? 'at least' : 'at most'} ${r.plan.thresholds[t]} needed`);
    }
    out.push(`  Reservations: ${usd(r.debits.reserved_usd)} taken, ${usd(r.debits.spent_usd)} spent, ${usd(r.debits.released_usd)} released, ${usd(r.debits.held_usd)} still held`);
    out.push(`  Work still held, with no verified head: ${r.held.join(', ') || 'none'}`);
  }
  out.push(`  verdict: ${r.verdict}`);
  for (const b of r.blocks) out.push(`    ${b.type}: ${b.why}`, `      recovery: ${b.recovery}`);
  return [...out, '  Whether to widen, keep or end the pilot is a person\'s decision. This report changes nothing.'];
}
// The report of a pilot whose plan cannot be judged.
export const pilotUnread = (why) => ({ plan: null, blocks: [{ type: 'evidence_incomplete', why, recovery: RECOVERY.evidence_incomplete }], verdict: 'blocked' });

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const usage = () => { console.error('usage: model-router-report.mjs [--plan <plan.json> --results <results.jsonl>] [--json]\n       model-router-report.mjs --replay <replay.json> [--json]\n       model-router-report.mjs --forecast <forecast.json> [--json]'); process.exit(2); };
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--json') opt.json = true;
    else if (['--plan', '--results', '--replay', '--forecast'].includes(a) && args[i + 1]) opt[a.slice(2)] = args[++i];
    else usage();
  }
  if (!opt.plan !== !opt.results || [opt.plan, opt.replay, opt.forecast].filter(Boolean).length > 1) usage();
  if (opt.replay) printFrozen(opt.replay, opt.json, replayReport, renderReplay);
  else if (opt.forecast) printFrozen(opt.forecast, opt.json, forecastReport, renderForecast);
  else printReport(opt);
}

// The report `judge` makes of one file of frozen evidence, alone.
function printFrozen(file, json, judge, render) {
  let evidence = null;
  try { evidence = readFileSync(file, 'utf8'); } catch (e) { console.error(`model-router-report: ${e.message}`); process.exit(1); }
  // Evidence that is not JSON is evidence that cannot be used: a report that says so, not a crash.
  try { evidence = JSON.parse(evidence); } catch { evidence = null; }
  const r = judge(evidence);
  console.log(json ? JSON.stringify(r, null, 2) : render(r).join('\n'));
}

function printReport(opt) {
  let planText = null;
  let results = null;
  if (opt.plan) {
    try { planText = readFileSync(opt.plan, 'utf8'); results = readResults(readFileSync(opt.results, 'utf8')); } catch (e) { console.error(`model-router-report: ${e.message}`); process.exit(1); }
  }
  // A plan file that is not JSON is evidence that cannot be read: an inconclusive verdict, not a crash.
  let plan = null;
  let unparsed = null;
  if (planText != null) { try { plan = JSON.parse(planText); } catch (e) { unparsed = e.message; } }
  const state = stateDir();
  let outcomes = new Map();
  try { outcomes = ticketOutcomes(readQueue(queueFile())); } catch { /* an unreadable queue leaves every outcome unknown */ }
  const shadow = shadowSummary(auditJoin(state, { key: null }), { selected: selectedAttempts(plan), outcomes });
  const paired = !opt.plan ? null : unparsed != null ? { verdict: 'inconclusive', why: [`plan unreadable: ${unparsed}`] } : pairedReport(plan, results);
  if (opt.json) console.log(JSON.stringify({ shadow, paired }, null, 2));
  else console.log([...renderShadow(shadow), ...(paired ? ['', ...renderPaired(paired)] : [])].join('\n'));
}
