// The levers controller's daily evaluation: once a day, in every repo whose levers row reads `auto`,
// each trialled lever on trial, adopted or reverted is weighed on its tickets' outcomes and adopted,
// reverted, settled or held. A quality-risk lever on trial adopts only once a blind audit of its merged
// PRs is recorded in that repo and none due is still waiting (levers-audit.mjs), and while its audited P0s
// do not lead its other arm's by the margin that turns it off (levers-auto.mjs p0sLead), at the layer's 40 per
// arm; so does a pair trial of two quality-risk levers kept alone (levers-auto.mjs pairTrial), weighed
// on the cost and time bounds and the guardrails, which on an adopt becomes the repo's default. The mechanism metric and the cost ratio pool every such repo's tickets
// (cost through a Student-t fit of log cost with repo, band and week as covariates); the guardrails are
// judged per repo, so a harm in one repo cannot hide in the pool. Every interval and probability is
// read from a seeded bootstrap of the per-ticket rows, so the same inputs give the same decision.
//
// The rule (lever-registry.mjs DECISION_RULE): an adopt needs the mechanism better by its registered
// minimum with 90% probability, the cost ratio's 90% upper bound under 1.00, the time per ticket
// ratio's (each arm's median hours from first start to merge) 90% upper bound under 1.05 (or, in a repo whose
// config §3b "Lever time test" is `balanced`, under a 90% chance that it is above 1.25) and every repo guardrail
// within its margin, on at least the layer's minimum tickets per arm in the repo. An outcome that was due and
// not recorded (a review round's findings, a shadow sample's, the post-merge watch's) never drops its ticket:
// its decision line says how many each arm lacks, and an adopt, revert or settle stands only where counting each
// the other way would not change it (decide); otherwise the lever holds. The stop rule is a sequential likelihood-ratio test per signal (lever-sprt.mjs), checked after
// every ticket whose outcome is in: one that crosses its boundary holds the lever for harm in that repo,
// at any sample, and asks Ben once. A finder lever's signal is its shadow sample's missed findings, its
// review P0/P1 guardrail not applying; a worker model lever's are each band's non-converged tickets; a
// Stage 7 lever's include its redos. At the maximum sample a lever that cannot adopt
// reverts. A lever changes state at most once per repo every `cooldown_days`; a second revert freezes
// it in that repo and raises one needs-you item. An adopted lever settles once its holdback ends with
// no guardrail breached. A ticket counts once its outcome is in (merged, done, parked or failed), and in
// acceptance alone once it was admitted ACCEPT_DAYS ago, whatever its state (acceptanceOf);
// one listed as a pin mismatch, with an incomplete cost (a run with no cost, or no line, in the usage
// ledger: withLedgerCost), or run on lever code other than the code
// installed now (its recorded fingerprint) is left out and counted as excluded, though one left out for its
// cost alone still counts in the guardrail rates. A red base's repair is no ticket: no sample counts it, and
// the run prints what the repairs cost (repairSpend).
//
// A worker model lever is judged only where its arms are proven to have run their models, by the model each
// start's own session named (launched-model.mjs). A start that fell back to the row's model stays in the
// arm its ticket drew, its cost with it, and one whose log names no model is unproven. With under 90% of an
// arm's starts proven, the lever holds, naming the arm and its share.
//
// The effort lever on trial is judged only where its arms launched as drawn: each worker start is checked
// on the effort and model its spawn line names (launched-model.mjs effortProof). A mismatched start stays in
// the arm its ticket drew, its cost with it, and the decision line counts it; with over 10% of an arm's
// starts mismatched, the lever holds, naming the arm and its share.
//
// A lever with more than two arms (lever-registry.mjs `values`) on trial is weighed value by value, each
// against its baseline arm, by the same rule, but with the mechanism's probability corrected for the k
// values weighed at once (Bonferroni): each must clear 1 - (1 - p) / k, p the rule's probability, so a
// lever with one value beside its baseline is weighed as an on/off one. A guardrail breach on any value
// reverts the lever to its baseline, whatever another value shows; otherwise it adopts the value with the
// best mechanism estimate among those every adopt condition holds for, carried as the transition's
// `value`, and it reverts at the maximum sample only once no value can adopt. Its row holds each value's
// figures under `values`, the probability each needed as `p_required`, and the leading value's figures
// at the top level.
//
// A worker model lever on trial (lever-registry.mjs stopsArms) is not held for one arm's harm: that arm
// alone stops, one `arm_stop` event naming the signal that crossed, and the others are weighed on without
// it, the correction counting only them. A stop lasts while the lever stays in that run of its state,
// until Ben clears it (levers clear, an `arm_clear` event); the cleared arm's tests then count only its
// tickets admitted since. With every arm but the baseline stopped the lever holds (`arms_all_stopped`)
// and one needs-you item asks Ben to clear an arm or turn it off. Its row names them under `stopped_arms`.
//
// It writes, under ~/.desk-autopilot/<slug>/: one lever-evals.jsonl row per lever evaluated, whatever
// the decision; the rows each evaluation used in levers-evidence/<eval_id>.jsonl (kept 180 days), whose
// sha256 the row holds; and transition, fp_reset, evidence_incomplete and needs_you events in the lever
// log, with each adopt and revert logged as a taken call in decisions.jsonl (lever-changes.mjs). An
// overridden lever is not evaluated. The pooled estimates go once a day to ~/.desk-autopilot/levers/pooled-evals.jsonl, by whichever
// run takes the machine-wide lock first; that run evaluates every `auto` repo.
//
// A ticket's recorded fingerprints are read through the recount's map (lever-fp-history.mjs), so one
// recorded before a lever's fingerprint covered only its part counts where that part is today's.
//
//   import { evaluate, evaluateDue, recount } from './levers-evaluate.mjs'
//   node levers-auto.mjs evaluate                      runs it now if today's has not run
//   node levers-evaluate.mjs --recount [--dry-run]     counts each lever's latest evidence again (recount)
//   node levers-evaluate.mjs --recount --accept-reset  the same, writing the map for a trial it would empty
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { REGISTRY, DECISION_RULE, BALANCED_TIME, GUARDRAILS, OFF_STATES, TESTING_STATES, NON_CONVERGENCE, REDO_GUARDRAIL, SHADOW_MISSES, leverFingerprints, isValued, armOn, evalsFile, notDrawing, stopsArms, trialArms, trialValues, inBand } from './lever-registry.mjs';
import { bandTest, binomialTest, boundaryOf, breakEven, sequentialTest } from './lever-sprt.mjs';
import { appendWith, isStateChange, read, spendsNeedsYou, stampAfter } from './lever-log.mjs';
import { leverStatesIn, p0sLead, tripHeldFor, trialId, trialIdArms, holdbackEnd, pairAsked, pairTrial, armStops, armClears, sinceClears, ACTOR } from './levers-auto.mjs';
import { recordLeverDecision } from './lever-changes.mjs';
import { isHeld, tryLock, unlock } from './dir-lock.mjs';
import { journalMemo } from './log-fingerprints.mjs';
import { seededRandom } from './seeded-random.mjs';
import { bootstrap, costRatio, interval, meanDiff, rateRatio, seedOf } from './lever-stats.mjs';
import { guardrailStatus, leversDir, autopilotRoot, readJsonl } from './levers-view.mjs';
import { findingsPath, flaggedRound, openGaps, runsPath } from './findings.mjs';
import { ARMS as SEATS_ARMS, pickSeats, shadowSampled } from './rereview-seats.mjs';
import { postMergePath, readPostMerge, SCAN_EVERY_MS } from './post-merge.mjs';
import { parkedHours, liveOf, batchIdentity } from './stuck-time.mjs';
import { perTicket, allBatches, failedRuns, spawnRecords, ticketHours, timeMissing } from './phase0-report.mjs';
import { holdsStart, matchesLogs, pointsByStage, readCallLog, readUsageLog, ticketRunCost } from './usage-ledger.mjs';
import { admissionsOf, archivedOf, everyTicket } from './queue-store.mjs';
import { handRewritten } from './hand-edits.mjs';
import { armProof, proofWords, shortArms, effortProof, mismatchedArms, mismatchWords, EFFORT_LEVER } from './launched-model.mjs';
import { jiraTarget } from './digest.mjs';
import { readQueue } from './batch-state.mjs';
import { readAsks } from './ask-ledger.mjs';
import { fold, read as readLedger, ASK_TOKEN_STEPS } from './ticket-ledger.mjs';
import { ledgerTarget } from './queue-ledger.mjs';
import { quantile } from './quantile.mjs';
import { TOKEN_KINDS, tokenTotal } from './worker-cost.mjs';
import { fpMapFile, readFpMap, mapFp, historyMap, writeFpMap, changedCode } from './lever-fp-history.mjs';
import { readInstalled } from './installed.mjs';
import { legacyModelValue } from './config-schema.mjs';

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;
export const EVIDENCE_KEEP_DAYS = 180;
// The states the evaluation weighs; a settled, frozen or off lever is not evaluated.
export const EVALUATED = Object.freeze(['trial', 'adopted', 'reverted']);
// Queue states in which a ticket's outcome is in.
const OUTCOME_STATES = Object.freeze(['done', 'parked', 'failed']);
// Park classes the parks guardrail does not count (the registry's `excludes`).
const PARK_EXCLUDES = GUARDRAILS['fix-tries-parks'].excludes;

export const evidenceDir = (state) => join(state, 'levers-evidence');
export const pooledFile = (root = autopilotRoot()) => join(leversDir(root), 'pooled-evals.jsonl');
const snake = (k) => k.replace(/-/g, '_');
// The reason code a revert on guardrail `name` is logged under.
const guardCode = (name) => `guardrail_${snake(String(name))}`;
const dayOf = E.localDay;
const fin = (v) => (Number.isFinite(v) ? v : 0);
const groupBy = (xs, keyOf) => { const g = new Map(); for (const x of xs) { const k = keyOf(x); if (!g.has(k)) g.set(k, []); g.get(k).push(x); } return g; };
const r4 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 1e4) / 1e4);

// ---- what a row measures -----------------------------------------------------------------------------
// A row's starts with every one of `keys` recorded, and the sum of those keys over them.
const startsWith = (keys) => (r) => (r.start_records ?? []).filter((s) => keys.every((k) => Number.isFinite(s[k])));
const bytesOver = (keys) => (r) => startsWith(keys)(r).reduce((n, s) => n + keys.reduce((m, k) => m + s[k], 0), 0);
// What memory weighs: the system prompt and first message a start was handed.
const START_BYTES = ['system_bytes', 'prompt_bytes'];
// The desk text a start loaded: its system prompt, first message and --agents file, and the desk skill
// files it Read before its first edit. Only starts with all four recorded count.
const DESK_BYTES = ['system_bytes', 'prompt_bytes', 'agents_bytes', 'desk_read_bytes'];
const deskStarts = startsWith(DESK_BYTES);
export const deskBytes = bytesOver(DESK_BYTES);
// The sum of `key` over a row's runs started at one of `stages` (`by`, withLedgerCost's `cost_by_stage` or
// `points_by_stage`), or null where one of them has none, the row has a run whose stage is not recorded,
// no run started at one of them, or it has no figures by stage.
const overStages = (by, key, stages) => (r) => {
  const rows = r[by];
  if (!Array.isArray(rows) || rows.some((s) => s.stage === 'not recorded')) return null;
  let n = null;
  for (const s of rows) {
    if (!stages.includes(s.stage)) continue;
    if (!Number.isFinite(s[key])) return null;
    n = (n ?? 0) + s[key];
  }
  return n;
};
// The worker starts the worker-model lever governs (lever-registry.mjs `mechanism.starts`): their dollars,
// and the 7-day window points they saw used.
const WORKER_STARTS = REGISTRY['worker-model'].mechanism.starts;
export const workerUsd = overStages('cost_by_stage', 'usd', WORKER_STARTS);
export const workerPoints = overStages('points_by_stage', 'points', WORKER_STARTS);
// The effort lever sets the same worker starts: its mechanism is workerUsd over how many of them a ticket
// made (a Fable escalation's run is booked as `escalation`, so neither counts it).
export const effortStarts = (r) => (r.start_records ?? []).filter((s) => WORKER_STARTS.includes(String(s.stage)) && s.escalate !== 'fable').length;
// What review cost a ticket: its `cost_by_stage` (withLedgerCost) under every run that can hold a desk-review
// round, and the seats run in shadow beside them. `cost_by_stage` books a run under the stage it started at,
// so these are the runs started at Stage 4b or later (a worker hands off before 4b), the fix tries (`task`)
// that re-run review, Fable tries (`escalation`, a fix try usage-ledger.mjs runStage books apart), and resumed
// runs; a shadow seat's dollars then count only beside a run that counts on both arms. Null where the ticket's
// cost or a stage of them has no dollars known, or the row carries no stages.
const REVIEW_STAGES = Object.freeze(['4b', '5', '6', '7', 'task', 'escalation', 'resume', 'shadow']);
export function reviewCost(r) {
  if (!Array.isArray(r.cost_by_stage) || !Number.isFinite(r.cost)) return null;
  const mine = r.cost_by_stage.filter((s) => REVIEW_STAGES.includes(String(s.stage)));
  return mine.some((s) => !Number.isFinite(s.usd)) ? null : mine.reduce((n, s) => n + s.usd, 0);
}
// Each trialled lever's mechanism metric as a rate: the sum of `num` over the sum of `den` per arm.
// `merged`: dollars per ticket, read on merged tickets only, as the cost estimate is.
export const MECHANISMS = Object.freeze({
  preflight: { num: (r) => r.preflight_cost, den: (r) => r.starts },
  wrappers: { num: (r) => r.denials, den: (r) => r.starts },
  memory: { num: bytesOver(START_BYTES), den: (r) => startsWith(START_BYTES)(r).length },
  'failure-class': { num: (r) => r.fix_tries, den: () => 1 },
  codex: { num: (r) => r.codex_dead, den: (r) => r.review_rounds },
  'review-reuse': { num: (r) => r.review_rounds, den: () => 1 },
  // Worker-stage dollars per worker start.
  effort: { num: workerUsd, den: effortStarts },
  'finder-model': { num: (r) => r.cost, den: (r) => r.starts },
  // Dollars at list prices over every measured step of the ticket's asks (withAsks), per asking ticket.
  'question-handling': { num: (r) => r.ask_usd, den: () => 1 },
  'handoff-threshold': { num: (r) => r.cost, den: () => 1, merged: true },
  // Its worker starts' dollars alone; its cost ratio stays the whole ticket's, so spend moved into review
  // or rework counts against the arm.
  'worker-model': { num: workerUsd, den: () => 1, merged: true },
  meter: { num: (r) => r.cost, den: () => 1, merged: true },
  // `cost` on its rows is the ticket's Stage 7 dollars (stage7Row).
  'text-model': { num: (r) => r.cost, den: () => 1, merged: true },
  'start-text': { num: deskBytes, den: (r) => deskStarts(r).length },
  'rereview-seats': { num: reviewCost, den: () => 1, merged: true },
  'command-chaining': { num: (r) => r.cost, den: () => 1, merged: true },
});

// The tickets a lever is weighed on, by the registry's `rows`: every ticket unless it names some.
const ASKING = 'tickets that raised an ask';
const ROW_FILTERS = Object.freeze({
  [ASKING]: (r) => r.asks > 0,
  'tickets that ran Stage 7': (r) => r.stage7_starts > 0,
});
const rowFilter = (reg) => (reg?.rows ? ROW_FILTERS[reg.rows] ?? (() => false) : () => true);
// Of those, the tickets its decision counts toward the sample and weighs: an asking ticket only once
// its asks' dollars are whole. One whose cost is still incomplete shows in the ask report alone, so
// tickets with no priced ask can never make up an arm's minimum.
const weighable = (reg) => (reg?.rows === ASKING ? (r) => Number.isFinite(r.ask_usd) : () => true);

// ---- the blind audit ---------------------------------------------------------------------------------
// The audit queue states of an audit due and not yet recorded (levers-audit.mjs); a failed one is not
// coming.
const AUDIT_PENDING = Object.freeze(['queued', 'deferred', 'starting', 'running', 'recording']);
// A repo's audits (levers-audit.mjs's audit.jsonl and audit-queue.json in its state folder).
//   -> { rows: [audit row], items: [queue item], newest: ms | null }
export function auditsOf(state) {
  const rows = readJsonl(join(state, 'audit.jsonl')).rows;
  let items = [];
  try { items = Object.values(JSON.parse(readFileSync(join(state, 'audit-queue.json'), 'utf8')).items ?? {}); } catch { /* none queued */ }
  const ats = rows.map((r) => Date.parse(r.at)).filter(Number.isFinite);
  return { rows, items, newest: ats.length ? Math.max(...ats) : null };
}
// A quality-risk trial's audits in one repo: how many are recorded with their review's counts, and how
// many are due and not. An audit that ended with no findings line (levers-audit.mjs findings_missing)
// measured nothing, so it is not counted as recorded.
const auditCount = (a, id) => ({
  recorded: a.rows.filter((x) => x.trial_id === id && !x.findings_missing && Number.isInteger(x.p0)).length,
  pending: a.items.filter((i) => i.trial_id === id && AUDIT_PENDING.includes(i.state)).length,
});
// The decision `d` held where it would adopt a trial whose audited P0s lead by the margin that turns it off
// (levers-auto.mjs p0sLead): it waits on more audits, as the sides are not evenly audited yet.
const heldByP0s = (d) => ({ decision: 'hold', to: null, reason_code: 'audit_p0_held', reason: `would ${d.decision} (${d.reason}), but its audited P0s lead those without it by enough to turn it off once as many are audited on each side`,
  next: { earliest_change: null, needs: 'more blind audits, to turn it off or bring its lead in P0s down' }, ...(d.value ? { value: d.value } : {}) });
// The share of the repo's tickets admitted in the 7 days to `now` that carried every one of `levers`.
function shareOf(events, levers, now) {
  const assigns = (events ?? []).filter((e) => e.kind === 'assign' && Date.parse(e.at) >= now - WEEK_MS && Date.parse(e.at) <= now);
  return assigns.length ? r4(assigns.filter((e) => levers.every((l) => (e.set ?? []).includes(l))).length / assigns.length) : null;
}

// ---- acceptance --------------------------------------------------------------------------------------
// Every ticket is scored at the same age: accepted if it merged within this many days of its admission.
export const ACCEPT_DAYS = 7;
// A ticket moved between batches is admitted again there under the same arm: its age counts from the first.
const acceptFrom = (r) => Date.parse(r.first_admitted_at ?? r.admitted_at ?? '');
const acceptBy = (r) => acceptFrom(r) + ACCEPT_DAYS * DAY_MS;
// A row's acceptance at `now`: `pending` until it was admitted ACCEPT_DAYS ago, merged or not, then
// `accepted` or `not_accepted` for good; null with no admission to count from.
export function acceptanceOf(r, now) {
  const by = acceptBy(r);
  if (!Number.isFinite(by)) return null;
  if (now < by) return 'pending';
  return Date.parse(r.merged_at ?? '') <= by ? 'accepted' : 'not_accepted';
}
// Per arm of `rows`, its tickets by acceptance, and beside them its `failures`: those that failed within
// their ACCEPT_DAYS (withFailures), whatever their acceptance.
//   -> { on: { accepted, not_accepted, pending, failures }, off: the same }
export function acceptanceCounts(rows) {
  const arm = (rs) => {
    const count = (a) => rs.filter((r) => r.acceptance === a).length;
    return { accepted: count('accepted'), not_accepted: count('not_accepted'), pending: count('pending'), failures: rs.filter((r) => r.failed_early).length };
  };
  return { on: arm(rows.filter((r) => r.on)), off: arm(rows.filter((r) => !r.on)) };
}
// Each row with `failed_early`, whether its ticket failed within ACCEPT_DAYS of its admission. A requeue
// clears a ticket's failure from its queue entry, so its failures are read from the repo's ticket ledger;
// the entry's own (`failed_at`) stands where the ledger holds none.
export function withFailures(rows, batches) {
  let events = [];
  try { const dir = ledgerDir(batches); if (dir) events = readLedger(dir).events; } catch { /* the entries' own */ }
  // A failure before a worker ran is no `failed` event: the ledger holds it as the field alone.
  const failed = events.map((e) => ({ key: e.key, at: Date.parse(e.data?.fields?.failed?.at ?? (e.type === 'failed' ? e.at : '')) })).filter((e) => Number.isFinite(e.at));
  const byKey = groupBy(failed, (e) => e.key);
  return rows.map((r) => {
    const ats = [Date.parse(r.failed_at ?? ''), ...(byKey.get(r.key) ?? []).map((e) => e.at)];
    return { ...r, failed_early: ats.some((at) => at >= acceptFrom(r) && at < acceptBy(r)) };
  });
}

// Each guardrail's per-ticket value (null when not recorded), and how the arms compare against its
// margin: `diff` the on arm's mean less the off arm's, worse below the margin; `ratio` on over off,
// worse above it, or below it where `below` is set. A ratio with `den` is a rate: the sum of the values
// over the sum of `den` on each arm, rather than a mean per ticket.
const parksCounted = (r) => Object.entries(r.parks_by_class ?? {}).filter(([c]) => !PARK_EXCLUDES.includes(c)).reduce((n, [, v]) => n + v, 0);
export const GUARDS = Object.freeze({
  acceptance: { kind: 'diff', margin: -GUARDRAILS.acceptance.margin.max_drop_points / 100, value: (r) => ({ accepted: 1, not_accepted: 0 })[r.acceptance] ?? null },
  'fix-tries-parks': { kind: 'ratio', margin: GUARDRAILS['fix-tries-parks'].margin.max_rate_ratio, value: (r) => (Number.isFinite(r.fix_tries) ? r.fix_tries + parksCounted(r) : null) },
  'ci-reds': { kind: 'ratio', margin: GUARDRAILS['ci-reds'].margin.max_rate_ratio, value: (r) => (Number.isFinite(r.ci_reds) ? r.ci_reds : null) },
  'review-p0-p1': { kind: 'ratio', margin: GUARDRAILS['review-p0-p1'].margin.max_rate_ratio, value: (r) => r.review_p0_p1 ?? null },
  'post-merge': { kind: 'ratio', margin: GUARDRAILS['post-merge'].margin.max_rate_ratio, value: (r) => r.post_merge ?? null },
  'parked-hours': { kind: 'ratio', margin: GUARDRAILS['parked-hours'].margin.max_rate_ratio, value: (r) => (Number.isFinite(r.parked_hours) ? r.parked_hours : null) },
  // A lever's own guardrails, their margins from the registry entry declaring them.
  interruptions: { kind: 'ratio', margin: ownGuardrail('interruptions')?.margin.max_rate_ratio ?? null, value: (r) => (Number.isFinite(r.interruptions) ? r.interruptions : null) },
  // The codex lever's: its seat's confirmed P0 and P1 findings per run, and its unique share of the
  // confirmed findings, each read from the rounds that recorded the seat's figures.
  'codex-p0-p1': { kind: 'ratio', below: true, margin: ownGuardrail('codex-p0-p1')?.margin.min_rate_ratio ?? null,
    value: (r) => (Number.isFinite(r.codex_p0_p1) && Number.isFinite(r.codex_runs) ? r.codex_p0_p1 : null), den: (r) => fin(r.codex_runs) },
  'codex-unique-share': { kind: 'ratio', below: true, margin: ownGuardrail('codex-unique-share')?.margin.min_rate_ratio ?? null,
    value: (r) => (Number.isFinite(r.codex_unique) && Number.isFinite(r.codex_confirmed) ? r.codex_unique : null), den: (r) => fin(r.codex_confirmed) },
  // A Stage 7 lever's: the times Stage 7 ran again on the ticket.
  redo: { kind: 'ratio', margin: REDO_GUARDRAIL.margin.max_rate_ratio, value: (r) => (Number.isFinite(r.stage7_redos) ? r.stage7_redos : null) },
});

// A guardrail of a lever's own (lever-registry.mjs `guardrails`), from whichever entry declares it.
function ownGuardrail(name) {
  return Object.values(REGISTRY).map((l) => l.guardrails?.[name]).find((g) => g && !Object.hasOwn(GUARDRAILS, name)) ?? null;
}
const guardMetric = (name) => GUARDRAILS[name]?.metric ?? (name === 'redo' ? REDO_GUARDRAIL.metric : null) ?? ownGuardrail(name)?.metric ?? name;
// What a signal measures: a sequential-only signal carries its own metric.
const metricOf = (g) => g.metric ?? guardMetric(g.name);

// ---- the sequential stop rule (lever-sprt.mjs) -----------------------------------------------------------
// A lever whose dropped seats run in shadow (the registry's `shadow`: a finder model lever, or
// rereview-seats) is judged on its shadow sample, and a worker model lever on each band's non-convergence.
// `lever` is a registry entry, or a pair trial's two.
const anyLever = (lever, model) => [lever].flat().some((l) => l?.model === model);
export const isShadowed = (lever) => [lever].flat().some((l) => !!l?.shadow || l?.model === 'finder');
const isRouted = (lever) => anyLever(lever, 'worker');
// Whether a shadowed lever's arm carries a shadow sample: only then is it judged on it, its review P0/P1
// guardrail set aside; with none it keeps that guardrail.
const onShadow = (rows, lever) => isShadowed(lever) && rows.some((r) => r.on && Number.isFinite(r.shadow_confirmed) && Number.isFinite(r.shadow_missed));
// A ticket's band: its size (XS to XL), or `unsized`.
export const bandOf = (r) => r.size ?? 'unsized';
// A ticket that did not converge: more than two model-sensitive fix tries (conflict and the person's own
// left out), an application-defect park, a stuck mark, or a spent progress budget.
export const nonConverged = (r) => (r.model_tries ?? r.fix_tries ?? 0) > NON_CONVERGENCE.max_model_tries
  || (r.parks_by_class?.['application defect'] ?? 0) > 0 || !!r.stuck || !!r.budget_spent;
const sprtView = (t) => ({ statistic: r4(t.statistic), boundary: r4(t.boundary), crossed: t.crossed, at: t.at, rule: t.rule, dispersion: r4(t.dispersion), checks: t.checks });
// The bands with tickets on both arms of `rows`.
const bandsOf = (rows) => [...new Set(rows.map(bandOf))].sort().filter((b) => rows.some((r) => r.on && bandOf(r) === b) && rows.some((r) => !r.on && bandOf(r) === b));
// The shared guardrails of `names` a trial over `rows` of `lever` is tested on.
const testedGuards = (names, onReview) => Object.keys(GUARDS).filter((name) => names.includes(name) && !(name === 'review-p0-p1' && !onReview));
// The signals of a lever's own a trial over `rows` is tested on: its shadow sample and each band.
const ownCount = (rows, lever) => (onShadow(rows, lever) ? 1 : 0) + (isRouted(lever) ? bandsOf(rows).length : 0);
// The boundaries a trial over `rows` tests its signals against, each family's ALPHA split across its
// members: `shared`, the guardrails of `names` it is tested on; `own`, a shadowed lever's shadow sample and a
// worker model lever's bands. A lever with signals of its own is so bounded by ALPHA per family; its
// identical-arms hold rate, all signals together, is simulated in tests/test_lever_sprt.mjs. `onReview`:
// whether the review P0/P1 guardrail applies.
export const stopBoundary = (rows, { names = Object.keys(GUARDRAILS), lever = null, onReview = !onShadow(rows, lever) } = {}) => ({
  shared: boundaryOf(testedGuards(names, onReview).length),
  own: boundaryOf(ownCount(rows, lever)),
});

// The sequential test of guardrail `g` over rows with its value: a rate at its margin against an equal
// rate; acceptance as the share not accepted, at the off arm's share (with half a ticket added) plus its
// drop margin, its tickets in admission order, as each is scored at the same age. A rate with `den` is
// counted over its denominator, as its estimate is, never per ticket: a
// row with none (a ticket whose codex seats all died) moves neither.
export const guardTest = (rows, name, boundary) => guardSprt(rows.filter((r) => GUARDS[name].value(r) != null), GUARDS[name], boundary);
function guardSprt(rows, g, boundary) {
  if (g.kind !== 'diff') return sequentialTest(rows, { value: g.value, ratio: g.margin, boundary, ...(g.den ? { exposure: g.den } : {}) });
  const drop = -g.margin;
  return sequentialTest(rows, {
    value: (r) => { const v = g.value(r); return v == null ? null : 1 - v; },
    ratio: (s) => { const p = (s.kOff + 0.5) / (s.nOff + 1); return Math.min(p + drop, 1) / p; },
    overdispersion: false, boundary, time: acceptFrom,
  });
}

// A shadowed lever's shadow-miss signal: rows on its arm carrying `shadow_confirmed` (the confirmed findings
// its shadow sample found) and `shadow_missed` (how many of them the arm missed), both summed as
// `confirmed` and `missed` for the Levers page.
export function shadowSignal(rows, boundary) {
  const k = (r) => r.shadow_missed;
  const n = (r) => r.shadow_confirmed;
  const base = { name: 'shadow-misses', kind: 'sequential', scope: 'repo', metric: SHADOW_MISSES.metric, margin: SHADOW_MISSES.p1, lo90: null, hi90: null, p_worse: null };
  const have = rows.filter((r) => r.on && Number.isFinite(k(r)) && Number.isFinite(n(r)));
  const N = have.reduce((x, r) => x + n(r), 0);
  if (!N) return { ...base, est: null, confirmed: 0, missed: 0, status: 'no_data', sprt: null };
  const K = have.reduce((x, r) => x + k(r), 0);
  const t = binomialTest(have, { k, n, p0: SHADOW_MISSES.p0, p1: SHADOW_MISSES.p1, boundary });
  return { ...base, est: r4(K / N), confirmed: N, missed: K, status: t.crossed ? 'breached' : 'ok', sprt: sprtView(t) };
}

// A worker model lever's non-convergence, one signal per band with tickets on both arms: tested against
// the band's break-even multiplier (lever-sprt.mjs breakEven, on its merged tickets' cost), never under
// NON_CONVERGENCE.min_ratio; with no non-converged ticket off the lever, its arm holds at its second.
export function bandSignals(rows, boundary) {
  return bandsOf(rows).map((band) => {
    const rs = rows.filter((r) => bandOf(r) === band);
    const on = rs.filter((r) => r.on);
    const off = rs.filter((r) => !r.on);
    // A ticket left out of the cost estimate has no whole cost to average, though its convergence counts.
    const mean = (all) => { const xs = all.filter((r) => !r.excluded); return xs.length ? xs.reduce((n, r) => n + fin(r.cost), 0) / xs.length : null; };
    const offNc = off.filter(nonConverged);
    // The off arm's rate with half a ticket added, so a band with none yet still has a multiplier, and a
    // non-converged ticket's cost, with none to cost, the off arm's mean.
    const m = breakEven({ saving: (mean(merged(off)) ?? 0) - (mean(merged(on)) ?? 0), ncCost: mean(offNc) ?? mean(off), ncRate: (offNc.length + 0.5) / (off.length + 1) });
    const ratio = Math.max(m ?? NON_CONVERGENCE.min_ratio, NON_CONVERGENCE.min_ratio);
    const t = bandTest(rs, { value: (r) => (nonConverged(r) ? 1 : 0), ratio, boundary });
    const rate = (xs) => xs.filter(nonConverged).length / xs.length;
    return {
      name: `non-convergence-${band}`, kind: 'sequential', scope: 'repo', band, metric: `${NON_CONVERGENCE.metric} in band ${band}`,
      est: rate(off) > 0 ? r4(rate(on) / rate(off)) : null, lo90: null, hi90: null, p_worse: null, margin: r4(ratio), break_even: r4(m),
      status: t.crossed ? 'breached' : 'ok', sprt: sprtView(t),
    };
  });
}

// ---- asks ------------------------------------------------------------------------------------------------
// The token records an ask needs before its cost is whole: the parked round's once raised, the
// round's that acted once acted, and its presentation's where a decider or the person's session (or
// shell) answered it. A push or a digest costs no tokens.
function wantedSteps(a) {
  const want = [];
  if (a.raised_at) want.push('raise:log');
  if (a.presented?.some((p) => p.via === 'decider')) want.push('present:decider');
  if (a.answered?.by === 'person') want.push(a.answered.session ? 'present:session' : 'present:shell');
  if (a.acted) want.push('act:log');
  return want;
}
// One ticket's asks (ask-ledger.mjs readAsks records) as the evaluation reads them: their count, their
// dollars and tokens by step, its interruptions, how many were answered and by default, and each
// answer's latency. Interruptions count notifications: a push is one; a digest listing is the `share`
// of that digest's one push it was written with (digest.mjs presentAsks: 1 over the fresh, unpushed
// parks of every repo on its page, 0 for one pushed already or with no push sent). A listing written
// with no share counts none, as does any listing of an ask pushed already. A step with a record that is incomplete or
// unpriced, or a record still missing, makes its figure null, and the ticket's dollars null with it,
// so the ticket leaves the mechanism as a ticket with an incomplete cost does, never read as 0.
function askFigures(asks) {
  const steps = Object.fromEntries(ASK_TOKEN_STEPS.map((k) => [k, { tokens: 0, usd: 0 }]));
  let pushes = 0, digests = 0, interruptions = 0, answered = 0, defaulted = 0;
  const latencies = [];
  for (const a of asks) {
    for (const want of wantedSteps(a)) if (!a.tokens?.[want]) steps[want.split(':')[0]] = { tokens: null, usd: null };
    for (const t of Object.values(a.tokens ?? {})) {
      const st = steps[t.step];
      if (!st || st.usd == null) continue;
      if (t.complete !== true || !Number.isFinite(t.usd) || TOKEN_KINDS.some((k) => !Number.isFinite(t[k]))) { steps[t.step] = { tokens: null, usd: null }; continue; }
      st.tokens += tokenTotal(t);
      st.usd = Math.round((st.usd + t.usd) * 1e6) / 1e6;
    }
    const pushed = (a.presented ?? []).filter((p) => p.via === 'push').length;
    const listed = (a.presented ?? []).filter((p) => p.via === 'digest');
    pushes += pushed;
    digests += listed.length;
    interruptions += pushed + (pushed ? 0 : listed.reduce((n, p) => n + (Number.isFinite(p.share) ? p.share : 0), 0));
    if (a.answered) {
      answered += 1;
      if (a.answered.by === 'default') defaulted += 1;
      if (Number.isFinite(a.answered.latency_s)) latencies.push(a.answered.latency_s);
    }
  }
  const whole = ASK_TOKEN_STEPS.every((k) => steps[k].usd != null);
  return {
    asks: asks.length, ask_usd: whole ? Math.round(ASK_TOKEN_STEPS.reduce((n, k) => n + steps[k].usd, 0) * 1e6) / 1e6 : null, ask_steps: steps,
    pushes, digests, interruptions: Math.round(interruptions * 1e4) / 1e4, answered, defaulted, latencies,
  };
}

// The folder of the repo's ticket ledger, beside the queue of `batches`' first live batch; null with none.
function ledgerDir(batches) {
  const queue = batches.find((b) => b.queue && !b.archived)?.queue;
  return queue ? ledgerTarget(queue).repoDir : null;
}

// Each row with its ticket's asks from the repo's ticket ledger: every ask of its key raised since it was
// admitted. A ledger that cannot be read leaves
// every row's `asks` null, so none counts as an asking ticket.
function withAsks(rows, batches) {
  let all = null;
  try { const dir = ledgerDir(batches); if (dir) all = readAsks(fold(dir)); } catch { all = null; }
  if (!all) return rows.map((r) => ({ ...r, asks: null }));
  const byKey = groupBy(all, (a) => a.key);
  return rows.map((r) => {
    const from = Date.parse(r.admitted_at ?? '');
    const mine = (byKey.get(r.key) ?? []).filter((a) => !Number.isFinite(from) || !(Date.parse(a.since) < from));
    return { ...r, ...askFigures(mine) };
  });
}

// Per arm of `rows` (a lever's asking tickets, each with its `arm`, else on or off), what its asks cost
// and how they reached the person: tokens and dollars per ticket by step (over the tickets whose step
// was whole), pushes and digest presentations per ticket, the share of answered asks answered by
// default, and the median answer latency in seconds.
// `rows` by arm (its `arm`, else on or off), sorted, each arm's rows given to `report`; and a mean per ticket.
function byArm(rows, report) {
  const by = groupBy(rows, (r) => r.arm ?? (r.on ? 'on' : 'off'));
  return Object.fromEntries([...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([arm, rs]) => [arm, report(rs)]));
}
const per = (rs, f) => (rs.length ? r4(rs.reduce((n, r) => n + f(r), 0) / rs.length) : null);
function askReport(rows) {
  return byArm(rows, (rs) => {
    const answered = rs.reduce((n, r) => n + (r.answered ?? 0), 0);
    return {
      tickets: rs.length, asks: rs.reduce((n, r) => n + (r.asks ?? 0), 0),
      steps: Object.fromEntries(ASK_TOKEN_STEPS.map((k) => {
        const whole = rs.filter((r) => r.ask_steps?.[k]?.usd != null);
        return [k, { tokens_per_ticket: per(whole, (r) => r.ask_steps[k].tokens), usd_per_ticket: per(whole, (r) => r.ask_steps[k].usd), tickets: whole.length }];
      })),
      pushes_per_ticket: per(rs, (r) => r.pushes ?? 0), digests_per_ticket: per(rs, (r) => r.digests ?? 0),
      defaulted_share: answered ? r4(rs.reduce((n, r) => n + (r.defaulted ?? 0), 0) / answered) : null,
      median_latency_s: quantile(rs.flatMap((r) => r.latencies ?? []), 0.5),
    };
  });
}

// Per value of `rows` (a valued lever's tickets, each with its `arm`; in a holdback, `adopted` read as the
// adopted `value` and `holdback` as the `baseline`), the tickets, dollars per ticket and handoffs to a
// fresh session per ticket: what the handoff-threshold lever's row shows for each value.
const namedArms = (rows, value, baseline) => rows.map((r) => {
  const a = r.pin?.arms?.[r.lever] ?? r.arm;
  return a === 'adopted' && value ? { ...r, arm: value } : a === 'holdback' ? { ...r, arm: baseline } : r;
});

const costByArm = (rows, value, baseline, more = () => ({})) =>
  byArm(namedArms(rows, value, baseline), (rs) => ({ tickets: rs.length, usd_per_ticket: per(rs, (r) => fin(r.cost)), ...more(rs) }));

export function handoffReport(rows, value, baseline) {
  return costByArm(rows, value, baseline, (rs) => ({ handoffs_per_ticket: per(rs, (r) => fin(r.handoffs)) }));
}
// Per arm of the start-text lever's tickets: the tickets, the starts with every desk text figure
// recorded, and desk text bytes loaded per such start (deskBytes), what its row shows for each arm.
export function startTextReport(rows, value, baseline) {
  return byArm(namedArms(rows, value, baseline), (rs) => {
    const starts = rs.reduce((n, r) => n + deskStarts(r).length, 0);
    return { tickets: rs.length, starts, bytes_per_start: starts ? Math.round(rs.reduce((n, r) => n + deskBytes(r), 0) / starts) : null };
  });
}
// The same per value of a model lever (lever-registry.mjs `model`): the tickets and dollars per ticket,
// and for each value but the baseline its own decision against the baseline (`decided`, by value).
// A text-model lever's (`text`) is the Stage 7 dollars and redos per ticket.
export function valueReport(rows, value, baseline, decided = {}, text = false) {
  const out = costByArm(rows, value, baseline, (rs) => (text ? { redos_per_ticket: per(rs, (r) => fin(r.stage7_redos)) } : {}));
  for (const [v, d] of Object.entries(decided)) if (out[v]) out[v] = { ...out[v], decision: d.decision, reason: d.reason };
  return out;
}

// ---- outcome files -----------------------------------------------------------------------------------
// A reader of a row's hours stuck (stuck-time.mjs parkedHours, its options passed on) from `from` (ms),
// read from the repo's stuck-intervals.jsonl, its batch named as the pass named it, an archived one's
// interval still open closed at its last pass: (row, from, opts) -> hours, null where its batch is not
// among `batches` or that file cannot be read.
export function stuckReader(batches, now = Date.now()) {
  const batchOf = new Map(batches.map((b) => [b.name ?? null, b]));
  const stuck = new Map();
  const live = liveOf(batches);
  return (r, from = -Infinity, opts = {}) => {
    const b = batchOf.get(r.batch ?? null);
    if (!b?.state) return null;
    const repoState = b.repoState ?? E.repoStateOf(b.state);
    if (!stuck.has(repoState)) stuck.set(repoState, parkedHours(repoState, { now, live }));
    // The batch as its passes recorded it (its identity), or by its name where it has none.
    const id = b.archived ? { name: b.archived, created: b.created ?? null } : batchIdentity(b.state) ?? { name: b.name ?? null, created: null };
    return stuck.get(repoState)?.(id.name, id.created, r.key, from, opts) ?? null;
  };
}

// Why a row's outcome is missing, where one is: its `outcome_gaps`, { review, post_merge, shadow }, each
// present only where that outcome was due and not recorded. `review` holds what its recorded rounds did
// show ({ p0_p1, codex }), `post_merge` the reverts and red mains recorded so far, and `shadow` the rounds sampled
// for shadow that recorded no counts. A review is due where a round ran or the ticket merged, a
// post-merge outcome where it merged; a ticket parked or failed before either misses neither.

// The rereview-seats arm a ticket's round recorded at `at` ran on: the one it drew, else the value its pin ran the
// lever on, and from a rollback (levers-auto.mjs rollbackPin) on, what it rolled back to. A pin carrying the
// lever with no value recorded reads as the arm that drops the most.
function seatsArm(pin, at = null) {
  const back = pin?.rollbacks?.['rereview-seats'];
  if (back && Date.parse(at ?? '') >= Date.parse(back.at)) return back.to;
  const a = [pin?.arms?.['rereview-seats'], pin?.values?.['rereview-seats']].find((v) => SEATS_ARMS.includes(v));
  return a ?? ((pin?.set ?? []).includes('rereview-seats') ? 'narrow+small' : 'config');
}
// Whether seats arm `arm` can drop a seat on round `round`, whatever the panel, the open findings or the diff's
// size, none of them recorded: asked of a seat no narrowed round always keeps, nothing open, on the smallest
// diff. A round not recorded reads as a later one, which drops the most.
const mayDrop = (arm, round) => pickSeats({ arm, round: Number.isInteger(round) ? round : 2, panel: ['simplicity'], lines: 0, files: 0 }).dropped.length > 0;
// Whether a round of the ticket pinned by `pin` with no shadow counts recorded is one sampled for shadow. The
// seats it dropped are recorded nowhere, so any its arm could drop counts, as does a round whose full head,
// which the sample is drawn by (`desk-env seats`), cannot be read.
const shadowDue = (pin, { head, round, at } = {}) => mayDrop(seatsArm(pin, at), round)
  && (!/^[0-9a-f]{40}$/.test(String(head ?? '')) || !Number.isInteger(round) || shadowSampled(`${head}:${round}`));
// The review rounds the recorder noted lost (findings.mjs recordFindings) in `notes`, each { head, round, at }
// as far as its note can be read, one noted twice given once: a self-review and a PR review at one head and
// round are two.
function lostRounds(notes) {
  const out = new Map();
  notes.forEach((n, i) => {
    const m = flaggedRound(n);
    const r = { head: m.head ?? null, round: m.round ?? null, at: n.at ?? null };
    const k = r.head && r.round ? `${m.reviewer}|${r.head}|${r.round}` : i;
    if (!out.has(k)) out.set(k, r);
  });
  return [...out.values()];
}
// A ticket's reverts and red mains among post-merge records `recs`. A red main its workflow has since gone
// green on (red_recovered) is not the ticket's.
function postMergeCount(recs, key) {
  const mine = recs.filter((x) => x.ticket === key);
  const recovered = new Set(mine.filter((x) => x.kind === 'red_recovered').map((x) => x.run?.id));
  return mine.filter((x) => x.kind === 'revert' || (x.kind === 'red_main' && !recovered.has(x.run?.id))).length;
}

// Each row with its review P0 and P1 count (from its findings file) and its post-merge records (from
// its batch's post-merge.jsonl). A merged ticket whose file is missing, or whose post-merge file's
// latest scan did not complete or is overdue since its merge, gets null, the file is named in its
// `outcome_missing`, and its `outcome_gaps` say which outcome is missing (above). Its
// `parked_hours` are its hours stuck from its admission to `now` (stuck-time.mjs, the repo's
// stuck-intervals.jsonl, its batch named as the pass named it, an archived one's interval still open
// closed at its last pass), 0 with none recorded, null where that file cannot be read.
//   -> { rows, newest: { findings, post_merge } }, the newest as ms
export function withOutcomes(rows, batches, now = Date.now()) {
  const stateOf = new Map(batches.map((b) => [b.name ?? null, b.state]));
  const postMerge = new Map();
  const stuckOf = stuckReader(batches, now);
  let newestFindings = null;
  let newestScan = null;
  const out = rows.map((x) => {
    const r = { ...x, acceptance: acceptanceOf(x, now) };
    const state = stateOf.get(r.batch ?? null);
    if (!state) {
      const gaps = r.merged_at ? { review: { p0_p1: 0, codex: null }, post_merge: { known: 0 }, ...(shadowDue(r.pin) ? { shadow: 1 } : {}) } : null;
      return { ...r, review_p0_p1: null, post_merge: null, parked_hours: null, ...(gaps ? { outcome_gaps: gaps } : {}) };
    }
    const from = Date.parse(r.admitted_at ?? '');
    const parked = stuckOf(r, Number.isFinite(from) ? from : -Infinity);
    const missing = [];
    const unrecorded = {};
    let review = 0;
    // A round that ran seats in shadow (verdict.mjs findingsLine) adds what they confirmed and what of it
    // the arm's seats missed, and counts in `shadow_rounds`; with no such round the row carries none of them.
    let shadow = null;
    // The codex seat's figures summed over the rounds that printed them (findings.mjs `codex`); null where
    // none did, so a ticket reviewed before they were printed is no figure, never a seat that found nothing.
    let seat = null;
    const f = findingsPath(state, r.key);
    const lines = [];
    if (existsSync(f)) {
      try { newestFindings = Math.max(newestFindings ?? 0, statSync(f).mtimeMs); } catch { /* age only */ }
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        let d;
        try { d = JSON.parse(line); } catch { continue; }
        if (!d || typeof d !== 'object') continue;
        lines.push(d);
        if (!d.carried) review += fin(d.p0) + fin(d.p1);
        if (!d.carried && Number.isInteger(d.shadow_confirmed) && Number.isInteger(d.shadow_missed)) {
          shadow = { shadow_confirmed: (shadow?.shadow_confirmed ?? 0) + d.shadow_confirmed, shadow_missed: (shadow?.shadow_missed ?? 0) + d.shadow_missed, shadow_rounds: (shadow?.shadow_rounds ?? 0) + 1 };
        }
        if (!d.carried && d.codex && typeof d.codex === 'object') {
          seat ??= { runs: 0, p0_p1: 0, unique: 0, confirmed: 0 };
          for (const k of Object.keys(seat)) seat[k] += fin(d.codex[k]);
        }
      }
    }
    // A round the recorder noted as missing or unreadable (findings.mjs recordFindings), and never
    // recorded since at its head and round, leaves the count partial: never read as clean. Read
    // whether or not the findings file exists: a ticket whose only round was lost has none.
    const gaps = openGaps(readJsonl(runsPath(state, r.key)).rows, lines);
    // The rounds with no line: those noted lost, or, for a merged ticket with no findings file, whatever it ran.
    const lost = gaps.length ? lostRounds(gaps) : !existsSync(f) && r.merged_at ? [{}] : [];
    if (lost.length) {
      missing.push(gaps.length ? runsPath(state, r.key) : f);
      unrecorded.review = { p0_p1: review, codex: seat };
      review = null;
      seat = null;
    }
    const silent = lines.filter((d) => !d.carried && !d.from && d.reviewer !== 'audit' && !(Number.isInteger(d.shadow_confirmed) && Number.isInteger(d.shadow_missed)));
    const shadowless = [...silent, ...lost].filter((d) => shadowDue(r.pin, d)).length;
    if (shadowless) unrecorded.shadow = shadowless;
    if (!postMerge.has(state)) {
      const recs = existsSync(postMergePath(state)) ? readPostMerge(state) : null;
      const scans = (recs ?? []).filter((s) => s.kind === 'scan' && Number.isFinite(Date.parse(s.at)));
      for (const s of scans) newestScan = Math.max(newestScan ?? 0, Date.parse(s.at));
      // A watch whose latest scan could not read its sources has not seen every revert or red main.
      postMerge.set(state, { recs: recs ?? [], read: !!recs, complete: !!recs && scans.at(-1)?.complete === true, at: Date.parse(scans.at(-1)?.at ?? '') });
    }
    const watch = postMerge.get(state);
    let pm = watch.complete ? postMergeCount(watch.recs, r.key) : 0;
    const mergedAt = Date.parse(r.merged_at ?? '');
    const unscanned = watch.complete && watch.at < mergedAt;
    // A merge no scan has covered has no outcome yet; it is missing one once a scan was due since
    // (post-merge.mjs SCAN_EVERY_MS) and none ran.
    if (unscanned) pm = null;
    if (r.merged_at && (!watch.complete || (unscanned && now - mergedAt > SCAN_EVERY_MS))) {
      unrecorded.post_merge = { known: postMergeCount(watch.recs, r.key) };
      pm = null;
      missing.push(`${postMergePath(state)}${unscanned ? ' (its latest scan was before the merge)' : watch.read ? ' (its latest scan is incomplete)' : ''}`);
    }
    return { ...r, review_p0_p1: review, post_merge: pm, parked_hours: parked, codex_runs: seat?.runs ?? null, codex_p0_p1: seat?.p0_p1 ?? null,
      codex_unique: seat?.unique ?? null, codex_confirmed: seat?.confirmed ?? null, ...(shadow ?? {}), ...(missing.length ? { outcome_missing: missing } : {}),
      ...(Object.keys(unrecorded).length ? { outcome_gaps: unrecorded } : {}) };
  });
  return { rows: out, newest: { findings: newestFindings, post_merge: newestScan } };
}

// ---- which rows a lever's evaluation reads -------------------------------------------------------------
const ARMS = { trial: ['on', 'off'], reverted: ['on', 'off'], adopted: ['adopted', 'holdback'] };
// The arms a lever's evaluation in state `state` reads: a valued lever's values on trial or reverted
// from one, its adopted and holdback arms once adopted.
const armsOf = (l, state) => (isValued(l) && state !== 'adopted' ? l.values : ARMS[state]);
// The arm a row on lever `l` is off on, read in state `state`: a valued lever's baseline on trial or
// reverted from one, else the state's second arm.
const offArm = (l, state) => (isValued(l) && state !== 'adopted' ? l.baseline : armsOf(l, state)?.[1]);
// A ticket requeued after merging (batch-state.mjs reworked: its row's `reworked`) has no outcome until its
// current round finishes: merged_at keeps only its first merge.
export const outcomeIn = (r) => !r.reworked && (!!r.merged_at || OUTCOME_STATES.includes(r.state));

// The fingerprints of a lever's code a row ran on: its starts' records, else its pin's at admission.
// Each is read through the recount's `map` (lever-fp-history.mjs) as that code's part-only fingerprint;
// with no map, as recorded.
export function rowFps(r, lever, map = null) {
  const starts = (r.start_records ?? []).map((s) => s.lever_fp?.[lever]).filter(Boolean);
  const p = r.pin?.fp?.[lever];
  return (starts.length ? starts : p ? [p] : []).map((x) => mapFp(map, lever, x));
}

// A cloud ticket whose session ended with its usage not captured (cloud-worker.mjs collectCloudUsage):
// left out of every arm, never counted as zero, ahead of the incomplete cost it also has.
export const CLOUD_USAGE_MISSING = 'cloud usage missing';
export const cloudUsageMissing = (r) => r.location === 'cloud' && r.tokens?.input == null;

// A ticket that ran in the cloud, on a lever needing local workers (its worker-location precondition):
// the arm its pin drew never reached it, so it is weighed under none.
export const RAN_IN_CLOUD = 'ran in the cloud';
// A ticket on the text-model lever whose Stage 7 starts did not all run on the model of the arm it drew:
// a start rolled back to the row's model, one whose model its log does not name, or a baseline ticket's
// on a model the lever tries.
export const OTHER_STAGE7_MODEL = 'Stage 7 ran on another model';
const otherStage7Model = (r, l) => {
  const arm = r.pin?.arms?.[l.name];
  const tried = l.values.filter((v) => v !== l.baseline);
  const ran = (m) => (tried.includes(arm) ? m === arm : tried.includes(m) === (arm === 'adopted'));
  return (r.stage7_models ?? []).some((m) => m == null || !ran(m));
};
// A text-model lever's row: its cost is the ticket's Stage 7 starts' alone, and its redos the starts that
// wrote the ticket's text again.
const stage7Row = (r) => ({ ...r, cost: r.stage7_cost, stage7_redos: r.text_redos });
const needsLocal = (l) => !!l?.preconditions?.some((p) => p.id === 'worker-location' && p.want === 'local');

// Whether a row's cost is whole: every run it expected has one (withLedgerCost).
const costKnown = (r) => r.cost_complete === true && Number.isFinite(r.cost);
// Each arm of `rows` (a lever's tickets whose outcome is in, those left out of its evidence included), its
// tickets and how many have a complete cost: { <arm>: { tickets, complete } }.
export const costCompleteByArm = (rows) => byArm(rows, (rs) => ({ tickets: rs.length, complete: rs.filter(costKnown).length }));

// Why a row is left out of a lever's evidence, or null. `map` is the recount's fingerprint map. A row off
// its pin for nothing but starts its drawn worker model could not run (phase0-report.mjs
// worker_fallback_only) stays in a worker lever's evidence, under the arm it drew; one off it for nothing
// but a model fallback (model_fallback_only) stays in a same_model lever's, whose launch check counts it.
export function excludedWhy(r, lever, fp, map = null, registry = REGISTRY) {
  if (r.pin_mismatch && !(r.worker_fallback_only && registry[lever]?.model === 'worker') && !(r.model_fallback_only && registry[lever]?.same_model)) return 'pin_mismatch';
  if (cloudUsageMissing(r)) return CLOUD_USAGE_MISSING;
  if (lever && r.location === 'cloud' && needsLocal(registry[lever])) return RAN_IN_CLOUD;
  if (registry[lever]?.model === 'text' && otherStage7Model(r, registry[lever])) return OTHER_STAGE7_MODEL;
  if (!costKnown(r)) return 'cost_incomplete';
  if (fp && rowFps(r, lever, map).some((x) => x !== fp)) return 'fp_reset';
  return null;
}
// Whether a row counts in the guardrail rates: left out for nothing but an incomplete cost, which the
// estimates of dollars cannot read and a rate of merges, reds or findings does not need.
const ratesRow = (r, ...args) => !excludedWhy({ ...r, cost: 0, cost_complete: true }, ...args);
// Why a row does not count in acceptance, or null: as ratesRow, and a cloud ticket whose usage is not captured
// counts too, since one still open never has it and would otherwise leave its arm.
export const acceptExcludedWhy = (r, ...args) => excludedWhy({ ...r, cost: 0, cost_complete: true, tokens: { ...r.tokens, input: r.tokens?.input ?? 0 } }, ...args);
const acceptRow = (r, ...args) => !acceptExcludedWhy(r, ...args);

// The rows of one repo's evaluation of `lever` in state `s`: those whose ticket drew one of the state's arms
// under its trial id, open ones included (acceptance alone reads those), each with
// `on`, `excluded`, whether the guardrail rates count it (`rated`, ratesRow) and whether acceptance does
// (`accepts`, acceptRow). A red base's repair is no ticket, so it is never one. A valued
// lever's row carries its `arm` too, and is `on` on any value but the baseline; valueRows pairs each
// value with the baseline. `named` is the arms the repo's row names for the lever's trial (trialArms):
// on trial, only the tickets drawn under that arm set count, and of a lever with bands only those of its
// sizes (lever-registry.mjs inBand), so a ticket drawn before it had bands does not weigh in.
export function leverRows(rows, slug, lever, s, fp, registry = REGISTRY, map = null, named = null) {
  const arms = s.state === 'trial' && isValued(registry[lever]) ? trialValues(registry[lever], named) : armsOf(registry[lever], s.state);
  const valued = isValued(registry[lever]) && s.state !== 'adopted';
  const off = offArm(registry[lever], s.state);
  const filter = rowFilter(registry[lever]);
  const keep = s.state === 'trial' ? (r) => filter(r) && inBand(registry[lever], r.size) : filter;
  const drew = rows.filter((r) => !r.base_red_repair && arms.includes(r.pin?.arms?.[lever]) && keep(r)).map(registry[lever]?.model === 'text' ? stage7Row : (r) => r);
  let id;
  if (s.state === 'reverted') {
    // The trial it was reverted from: the latest trial id its tickets drew under.
    id = [...drew].sort((a, b) => Date.parse(a.admitted_at) - Date.parse(b.admitted_at)).at(-1)?.pin?.trial_ids?.[lever] ?? null;
  } else id = trialId(slug, lever, s, s.state === 'trial' ? named : null);
  return drew.filter((r) => r.pin?.trial_ids?.[lever] === id)
    .map((r) => ({ ...r, slug: r.slug ?? slug, on: r.pin.arms[lever] !== off, ...(valued ? { arm: r.pin.arms[lever] } : {}), excluded: excludedWhy(r, lever, fp, map, registry),
      rated: ratesRow(r, lever, fp, map, registry), accepts: acceptRow(r, lever, fp, map, registry) }));
}
// A valued lever's rows on `value` against its `baseline`, `on` marking the value's.
const valueRows = (rows, value, baseline) => rows.filter((r) => r.arm === value || r.arm === baseline).map((r) => ({ ...r, on: r.arm === value }));

// ---- estimates -------------------------------------------------------------------------------------------
const strata = (rows) => {
  const g = groupBy(rows, (r) => `${r.slug}|${r.on}`);
  return [...g.keys()].sort().map((k) => g.get(k));
};
const counts = (rows) => ({ on: rows.filter((r) => r.on).length, off: rows.filter((r) => !r.on).length });
// The tickets whose cost is final: merged, and (as every counted row) with complete cost. One parked,
// failed or never started has spent less than it will, and would read as a saving.
const merged = (rows) => rows.filter((r) => r.merged_at);
// An arm's sample: its merged tickets per arm, which the cost and the minimum sample read, and in
// `outcomes` every ticket the guardrails read (`rated`: those whose outcome is in, an incomplete cost
// included).
const sampleOf = (rows, rated) => ({ ...counts(merged(rows)), outcomes: counts(rated) });

// The mechanism effect over `rows`: the on arm's rate relative to the off arm's (-0.6 is 60% lower),
// with its interval and the probability it is lower by at least the lever's minimum.
export function mechanismEstimate(all, lever, { seed, scope, registry = REGISTRY }) {
  const m = MECHANISMS[lever];
  const rows = m.merged ? merged(all) : all;
  const reg = registry[lever];
  const minimum = reg.mechanism.minimum;
  const num = (r) => fin(m.num(r));
  const den = (r) => (Number.isFinite(m.num(r)) ? fin(m.den(r)) : 0);
  const rel = (rs) => { const x = rateRatio(rs, num, den); return x == null ? null : x - 1; };
  const draws = bootstrap(strata(rows), rel, { random: seededRandom(seedOf(seed)) });
  const iv = interval(draws, (d) => minimum != null && d <= -minimum);
  return {
    metric: reg.mechanism.metric, unit: 'ratio', min_benefit: minimum == null ? null : -minimum,
    est: r4(rel(rows)), lo90: r4(iv.lo90), hi90: r4(iv.hi90), p_benefit: minimum == null ? null : r4(iv.p), scope,
  };
}

// The week a ticket was admitted in, counted in whole weeks since the epoch; null with no admission.
const weekOf = (at) => { const t = Date.parse(at ?? ''); return Number.isFinite(t) ? Math.floor(t / WEEK_MS) : null; };
// The factorial arms a row's ticket drew, but `lever`'s own: { <lever>: 1 on, 0 off }, so the cost fit
// takes each as a term and its interaction with the arm weighed (lever-stats.mjs costRatio).
export function factorialArms(r, lever, registry = REGISTRY) {
  const out = {};
  for (const [k, a] of Object.entries(r.pin?.arms ?? {})) if (k !== lever && registry[k]?.layer === 'factorial') out[k] = armOn(registry[k], a) ? 1 : 0;
  return out;
}
// The cost ratio on against off over `rows`, from the Student-t fit with repo, band and admission week as
// covariates, and each factorial arm the tickets drew beside `lever` with its interaction, with its
// interval and each arm's mean dollars per ticket. Callers pass merged tickets only.
export function costEstimate(rows, { seed, scope, lever = null, registry = REGISTRY }) {
  const fit = (rs) => costRatio(rs.map((r) => ({ cost: r.cost, on: r.on, repo: r.slug, size: bandOf(r), week: weekOf(r.admitted_at), factorial: factorialArms(r, lever, registry) })));
  const draws = bootstrap(strata(rows), fit, { random: seededRandom(seedOf(seed)) });
  const iv = interval(draws);
  const mean = (xs) => (xs.length ? r4(xs.reduce((n, r) => n + r.cost, 0) / xs.length) : null);
  return {
    ratio: r4(fit(rows)), lo90: r4(iv.lo90), hi90: r4(iv.hi90), margin: DECISION_RULE.cost_ratio_max,
    usd_per_admitted: { on: mean(rows.filter((r) => r.on)), off: mean(rows.filter((r) => !r.on)) }, scope,
  };
}

// Time per ticket on against off over `rows`: the ratio of each side's median hours from first start to
// merge, with its interval, over the tickets that have a time; the rest are counted by reason. `test` is the
// repo's §3b "Lever time test": `balanced` names itself on the estimate, which the rule reads, with the
// probability the ratio is above its margin (`p_slower`).
const medianHours = (rs) => quantile(rs.map((r) => r.hours), 0.5);
export function timeEstimate(rows, { seed, scope, test = 'current' }) {
  const balanced = test === 'balanced';
  const excluded = {};
  const timed = [];
  for (const r of rows) {
    const why = timeMissing(r);
    if (why) excluded[why] = (excluded[why] ?? 0) + 1;
    else timed.push({ ...r, hours: ticketHours(r) });
  }
  const ratio = (rs) => {
    const on = medianHours(rs.filter((r) => r.on));
    const off = medianHours(rs.filter((r) => !r.on));
    return on == null || off == null || off <= 0 ? null : on / off;
  };
  const iv = interval(bootstrap(strata(timed), ratio, { random: seededRandom(seedOf(seed)) }), (x) => x > BALANCED_TIME.slower_ratio);
  const median = (on) => r4(medianHours(timed.filter((r) => r.on === on)));
  return {
    ratio: r4(ratio(timed)), lo90: r4(iv.lo90), hi90: r4(iv.hi90), margin: balanced ? BALANCED_TIME.slower_ratio : DECISION_RULE.time_ratio_max,
    ...(balanced ? { test, p_slower: r4(iv.p) } : {}),
    hours: { on: median(true), off: median(false) }, n: { ...counts(timed), excluded }, scope,
  };
}

// The guardrails that count an outcome which can be missing (filledIn).
const OUTCOME_GUARDS = Object.freeze(['review-p0-p1', 'post-merge']);

// Each guardrail over one repo's rows: estimate, interval, the probability it is worse than its
// margin, its sequential test (`sprt`, lever-sprt.mjs) and its status as the Levers view words it: breached
// once the test has crossed. A shadowed lever's (`lever`, its registry entry, or a pair trial's two) arm
// with a shadow sample is judged on its misses in place of its review P0/P1 guardrail; a worker model
// lever gets each band's non-convergence. `onReview` is whether the review P0/P1 guardrail applies, where the
// rows' own shadow sample does not decide it, and `against` whether `rows` hold each missing outcome counted
// against the lever (both missingCases). `accepts` is the rows acceptance reads, open tickets among them, its
// estimate and its test both leaving the pending ones out; its entry counts them all in `tickets`
// (acceptanceCounts), and with none scored yet but some pending it reads too early.
export function guardrailEstimates(rows, { seed, minN, names = Object.keys(GUARDRAILS), lever = null, onReview = !onShadow(rows, lever), against = false, accepts = rows }) {
  const n = Math.min(counts(rows).on, counts(rows).off);
  const boundary = stopBoundary(rows, { names, lever, onReview });
  const shared = Object.entries(GUARDS).filter(([name]) => names.includes(name)).map(([name, g]) => {
    const read = name === 'acceptance' ? accepts : rows;
    const tickets = name === 'acceptance' ? { tickets: acceptanceCounts(accepts) } : {};
    const none = { name, scope: 'repo', est: null, lo90: null, hi90: null, margin: g.margin, p_worse: null, ...tickets };
    if (name === 'review-p0-p1' && !onReview) return { ...none, status: 'not_applicable' };
    const have = read.filter((r) => g.value(r) != null);
    const stat = g.kind === 'diff' ? (rs) => meanDiff(rs, g.value) : (rs) => rateRatio(rs, g.value, g.den);
    const est = stat(have);
    if (est == null) return { ...none, status: name === 'acceptance' && accepts.some((r) => r.acceptance === 'pending') ? 'too_early' : 'no_data' };
    const sprt = sprtView(guardTest(read, name, boundary.shared));
    const worse = g.kind === 'diff' || g.below ? (d) => d < g.margin : (d) => d > g.margin;
    const drawn = () => interval(bootstrap(strata(have), stat, { random: seededRandom(seedOf(`${seed}|${name}`)) }), worse);
    // A ratio over an off arm with none to divide by has no figure yet: too early, unless its test crossed or,
    // with missing outcomes counted against the lever, it is as surely worse as any breach.
    if (!Number.isFinite(est)) return { ...none, sprt, status: sprt.crossed || (against && OUTCOME_GUARDS.includes(name) && drawn().p >= DECISION_RULE.probability) ? 'breached' : 'too_early' };
    const iv = drawn();
    const out = { name, scope: 'repo', est: r4(est), lo90: r4(iv.lo90), hi90: r4(iv.hi90), margin: g.margin, p_worse: r4(iv.p), ...tickets, sprt };
    return { ...out, status: guardrailStatus(out, n, minN) };
  });
  return [...shared, ...(onShadow(rows, lever) ? [shadowSignal(rows, boundary.own)] : []), ...(isRouted(lever) ? bandSignals(rows, boundary.own) : [])];
}

// ---- missing outcomes --------------------------------------------------------------------------------------
// The rows with every missing outcome (`outcome_gaps`) filled in: counted against its ticket on one arm, the
// lever's where `againstOn`, and as clean on the other. Against is one more P0 or P1 finding, one more
// post-merge revert, each shadow round a confirmed finding the arm missed, and a Codex run that confirmed one
// finding and nothing of its own; clean adds nothing, and a Codex run that alone found a P0 or P1. What the
// recorded rounds and scans did show stays.
function filledIn(rows, againstOn) {
  return rows.map((r) => {
    const g = r.outcome_gaps;
    if (!g) return r;
    const against = !!r.on === againstOn;
    const bad = against ? 1 : 0;
    const good = against ? 0 : 1;
    const out = { ...r };
    if (g.review) {
      const c = g.review.codex ?? { runs: 0, p0_p1: 0, unique: 0, confirmed: 0 };
      Object.assign(out, { review_p0_p1: g.review.p0_p1 + bad, codex_runs: c.runs + 1, codex_p0_p1: c.p0_p1 + good, codex_unique: c.unique + good, codex_confirmed: c.confirmed + 1 });
    }
    if (g.post_merge) out.post_merge = g.post_merge.known + bad;
    if (g.shadow && against) Object.assign(out, { shadow_confirmed: fin(r.shadow_confirmed) + g.shadow, shadow_missed: fin(r.shadow_missed) + g.shadow });
    return out;
  });
}
// What `decide` checks a change against: the guardrails over `rows` with each missing outcome filled in
// against the lever (`worst`) and for it (`best`), `opts` being guardrailEstimates' own; null with none
// missing. The review P0/P1 guardrail applies in both wherever it does on the recorded outcomes, so a
// shadow outcome counted missed never sets it aside. Each is read only when a change is due.
//   -> { worst: () => [guardrail], best: () => [guardrail] } | null
export function missingCases(rows, opts) {
  if (!rows.some((r) => r.outcome_gaps)) return null;
  const over = (against) => () => guardrailEstimates(filledIn(rows, against), { ...opts, onReview: !onShadow(rows, opts.lever ?? null), against });
  return { worst: over(true), best: over(false) };
}

// How many of `rows` (an evaluation's tickets the guardrails read, under arms key `key`) lack each outcome,
// per arm: a shadow outcome only for a lever judged on its shadow sample. Null with none missing.
//   -> { review: { <arm>: { missing, of, share } }, 'post-merge': …, shadow: … }
export function missingOutcomes(rows, key, lever) {
  const kinds = [['review', 'review'], ['post-merge', 'post_merge'], ...(isShadowed(lever) ? [['shadow', 'shadow']] : [])];
  if (!rows.some((r) => kinds.some(([, k]) => r.outcome_gaps?.[k]))) return null;
  const named = rows.map((r) => ({ ...r, arm: r.pin?.arms?.[key] ?? r.arm }));
  return Object.fromEntries(kinds.map(([kind, k]) => [kind, byArm(named, (rs) => {
    const missing = rs.filter((r) => r.outcome_gaps?.[k]).length;
    return { missing, of: rs.length, share: r4(missing / rs.length) };
  })]));
}
const missingWords = (m) => `missing outcomes: ${Object.entries(m).map(([kind, by]) => `${kind} ${Object.entries(by).map(([arm, x]) => `${arm} ${x.missing} of ${x.of} (${Math.round(x.share * 100)}%)`).join(', ')}`).join('; ')}`;
// The outcome files `named` as a decision line gives them: the first few, and how many more (the row's
// `missing` lists every one).
const FILES_SHOWN = 3;
const fileWords = (named) => `outcome files missing: ${named.slice(0, FILES_SHOWN).join(', ')}${named.length > FILES_SHOWN ? ` and ${named.length - FILES_SHOWN} more` : ''}`;
// A decision's reason with what is missing beside it: the counts whatever it decided, and the files where
// the missing outcomes are why it holds.
const withMissing = (d, missing, named) => [d.reason, ...(missing ? [missingWords(missing)] : []), ...(d.reason_code === 'evidence_incomplete' && named.length ? [fileWords(named)] : [])].join('; ');

// ---- the decision ----------------------------------------------------------------------------------------
const NO_FIGURE = 'no figure yet';
const pct = (v) => (v == null ? NO_FIGURE : `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`);
const x2 = (v) => (v == null ? NO_FIGURE : `${v.toFixed(2)}×`);
const hrs = (v) => (v == null ? NO_FIGURE : `${v.toFixed(1)}h`);
const fig = (v) => (Number.isFinite(v) ? v : NO_FIGURE);
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

// The guardrail logged event `e` ended on where that guardrail had no estimate (an earlier evaluation
// read a check with no figure as breached), or null.
const noEstimateGuard = (e) => (e.guardrails ?? []).find((g) => guardCode(g.name) === e.reason_code && g.est == null) ?? null;
// That guardrail for a logged revert `e`: such a revert is void; null for any other event.
const voidedBy = (e) => (e?.kind === 'transition' && OFF_STATES.includes(e.to) ? noEstimateGuard(e) : null);
// A guardrail with no figure: none to divide by, or no rows to measure. It never stands in the way of
// an adopt as a failure does.
const noFigure = (g) => g.est == null && ['too_early', 'no_data'].includes(g.status);
// Acceptance with too few tickets old enough to be scored: like one with no figure, it is not a failure.
const unscored = (g) => !!g.tickets && g.status === 'too_early';

// How many times repo log `events` have reverted `lever` (an evaluation's transition or a trip), and the
// state its next revert goes to: a lever already reverted once is frozen instead. A void revert does
// not count.
export const priorRevertsOf = (events, lever) => (events ?? [])
  .filter((e) => ['transition', 'trip'].includes(e.kind) && e.lever === lever && OFF_STATES.includes(e.to) && !voidedBy(e)).length;
export const revertTarget = (priorReverts) => (priorReverts >= 1 ? 'frozen' : 'reverted');
// The recount's needs-you item for `lever` among a repo's log `events` that no later change has
// answered, or null.
function recountWaiting(events, lever) {
  const es = events ?? [];
  return es.filter((e, i) => e.kind === 'needs_you' && e.lever === lever && e.reason_code === 'recount_review'
    && !es.slice(i + 1).some((x) => spendsNeedsYou(e, x))).at(-1) ?? null;
}
// The needs-you item a freeze raises, for `lever` in repo `name`, `why` being what reverted it.
export const frozenText = (lever, name, why) => `${lever} is frozen in ${name} after its second revert (${why}): it stays off there until you set it by hand`;
// The needs-you item a void revert `e` raises, for `lever` in repo `name`, `g` the guardrail it named.
const voidedText = (lever, name, e, g) => `${lever} was turned off in ${name} on ${String(e.at).slice(0, 10)} because ${guardMetric(g.name)} read as worse, `
  + `but that check had ${NO_FIGURE}: the tickets with ${lever} off had none to compare against, so the revert no longer counts. Keep ${lever} off, or test it again?`;

// Raises one needs-you item for each void end in repo `r`'s log, never twice for one end: `voidOf(e)` is
// the no-estimate guardrail that voids event `e` (or null), `stands(events, e)` whether the end still
// wants an answer in the log as it now reads, `item(e)` what the item is about, `code` its reason code
// and `text(e, g)` its question.
function raiseVoidItems(r, at, written, { voidOf, stands, item, code, text }) {
  for (const e of r.log.events ?? []) {
    const g = voidOf(e);
    if (!g) continue;
    const ny = appendWith(r.slug, () => {
      const events = read(r.slug).events;
      if (events.some((x) => x.kind === 'needs_you' && x.revert_id === e.id)) return null;
      if (!stands(events, e)) return null;
      return { kind: 'needs_you', ...item(e), actor: ACTOR, reason_code: code, at: stampAfter(events, at), revert_id: e.id,
        eval_id: e.eval_id, evidence_file: e.evidence_file, evidence_sha256: e.evidence_sha256, reason: text(e, g) };
    });
    if (ny) written.events.push(ny);
  }
}

// Raises one needs-you item for each void revert in repo `r`'s log while it is still its lever's latest
// change there, and never twice for one revert.
function raiseVoided(r, at, written) {
  raiseVoidItems(r, at, written, {
    voidOf: voidedBy, item: (e) => ({ lever: e.lever }), code: 'revert_no_figure', text: (e, g) => voidedText(e.lever, r.name, e, g),
    stands: (events, e) => events.filter((x) => isStateChange(x, e.lever)).at(-1)?.id === e.id,
  });
}

// The decision for one lever in one repo (ruled, below, whose inputs it takes), with what is missing
// (`missing`, missingCases, null with none): a change of state stands only where it is also the answer with every
// missing outcome counted the way that argues against it. An adopt and a settle are decided again with each
// counted against the lever, a revert with each counted for it, so a revert resting on the mechanism, the
// cost or the time stands and one resting on a guardrail needs that breach to hold. One that does not
// survive holds. A hold for harm is no such change: the recorded outcomes alone crossed the boundary.
export function decide({ missing = null, ...given }) {
  const { blank, ...d } = ruled(given);
  // All that stands between the lever and an adopt is a guardrail with nothing recorded to read, and the
  // missing outcomes are why: it holds for them.
  if (missing && blank) {
    const filled = missing.best();
    if (blank.every((g) => filled.some((x) => x.name === g && !noFigure(x)))) {
      return { ...d, reason_code: 'evidence_incomplete', reason: `no outcome it could be read on is recorded, so ${d.reason}`, next: { ...d.next, needs: NEEDS_OUTCOMES } };
    }
  }
  if (!missing || !d.to) return d;
  const revert = d.decision === 'revert';
  const guardrails = revert ? missing.best() : missing.worst();
  const again = ruled({ ...given, guardrails, recorded: false });
  if (again.to === d.to) return d;
  // What stands in a settle's way is a breach; in an adopt's, any guardrail not within its margin.
  const failing = (gs) => gs.filter((g) => (d.decision === 'settle' ? g.status === 'breached' : !['ok', 'not_applicable'].includes(g.status))).map((g) => g.name);
  const turns = revert ? failing(given.guardrails).filter((g) => !failing(guardrails).includes(g)) : failing(guardrails);
  const way = revert ? `for the lever, ${turns.join(', ')} no longer stand(s) in its way` : `against the lever, ${turns.join(', ')} would not hold`;
  return { decision: 'hold', to: null, reason_code: 'evidence_incomplete', reason: `would ${d.decision} (${d.reason}), but with each missing outcome counted ${way}`,
    next: { earliest_change: d.next.earliest_change, needs: NEEDS_OUTCOMES } };
}
const NEEDS_OUTCOMES = 'the missing outcomes, or enough tickets that they cannot change the answer';

// What the recorded outcomes say to do with one lever in one repo. `recorded` is false where `guardrails` hold
// missing outcomes filled in: a sequential test that crosses there is a breach, never a hold for harm. A hold
// carries as `blank` the guardrails with no data where they alone stand in the way of an adopt. `n` is the repo's arms, `priorReverts` how many
// times the repo's log has reverted it before, `changedAt` when it last changed state there (ms or
// null). A quality-risk trial passes `audits`, its blind audits in the repo: it adopts only once one is
// recorded and none due is still waiting; `auditP0`, one reverted by a blind audit's P0, never adopts.
// `probability` is what the mechanism's benefit must clear: the rule's, or a valued lever's corrected
// one. `time` is timeEstimate's: a lever is kept only if it is no slower, so with none it holds. A
// pair trial (`pair`) is weighed on the rule's cost and time bounds and guardrails alone, each lever's mechanism having been proven when it was adopted alone.
// A lever naming `shadow_rounds` in the registry passes `shadowRounds`, { have, need }: the rounds its arm
// ran in shadow and how many an adopt needs. Short of them it holds, at the maximum sample too, when they
// are all that stands in an adopt's way.
//   -> { decision, to, reason_code, reason, next }
function ruled({ state, n, minN, maxN, mechanism, cost, time = null, guardrails, recorded = true, frozen = false, changedAt = null, priorReverts = 0, now, holdbackWeeks, audits = null, auditP0 = false, pair = false, probability = DECISION_RULE.probability, shadowRounds = null }) {
  const R = { ...DECISION_RULE, probability };
  const smaller = Math.min(n.on, n.off);
  // A guardrail is read on every ticket whose outcome is in, and acceptance on every one old enough to be
  // scored: a lever that stops tickets merging must still be held.
  const outcomeSample = n.outcomes ? `${n.outcomes.on} vs ${n.outcomes.off} tickets with an outcome` : `${n.on} vs ${n.off} tickets`;
  const scoredOn = (a) => a.accepted + a.not_accepted;
  const guardSample = (gs) => [...new Set(gs.map((g) => (g.tickets ? `${scoredOn(g.tickets.on)} vs ${scoredOn(g.tickets.off)} tickets admitted ${ACCEPT_DAYS} or more days ago` : outcomeSample)))].join(' and ');
  const earliest = changedAt == null ? now : changedAt + R.cooldown_days * DAY_MS;
  const cooling = now < earliest;
  const next = (needs) => ({ earliest_change: day(Math.max(earliest, now)), needs });
  const hold = (code, reason, needs) => ({ decision: 'hold', to: null, reason_code: code, reason, next: next(needs) });
  const revertTo = revertTarget(priorReverts);
  const sample = `${n.on} vs ${n.off} merged tickets`;
  if (frozen) return hold('freeze', 'trials are frozen on this computer', 'the freeze lifted (desk-env levers thaw)');

  const breached = state === 'reverted' ? [] : guardrails.filter((g) => g.status === 'breached');
  // The stop rule: a signal whose sequential test crossed its boundary holds the lever for harm, whatever
  // the sample, and a needs-you item names the signal (written in evaluate and evaluatePair).
  const harmed = state === 'reverted' || !recorded ? null : guardrails.find((g) => g.sprt?.crossed);
  if (harmed) {
    const t = harmed.sprt;
    const test = t.rule === 'count' ? `its ${t.statistic} non-converged tickets reached ${t.boundary} while the off arm has none` : `its sequential test reached ${fig(t.statistic)} against a boundary of ${fig(t.boundary)}`;
    return hold('held_for_harm', `${metricOf(harmed)} reads worse on the lever's arm: ${test}${t.at ? `, at ${t.at}` : ''} (${guardSample([harmed])})`, 'your call: turn it off, or keep testing it');
  }
  if (state === 'adopted') {
    // A guardrail over its limit whose sequential test has not crossed neither holds for harm nor lets the
    // lever settle.
    if (breached.length) return hold('holdback_running', `${breached.map((g) => g.name).join(', ')} over the limit at ${guardSample(breached)}, short of its sequential boundary, so it does not settle`, `${breached.map((g) => g.name).join(', ')} back within the limit, or its sequential boundary crossed`);
    if (changedAt != null && now >= holdbackEnd(changedAt, holdbackWeeks)) {
      return { decision: 'settle', to: 'settled', reason_code: 'holdback_ended', reason: `the ${holdbackWeeks}-week holdback ended with no guardrail breached (${sample})`, next: next(null) };
    }
    return hold('holdback_running', `adopted; the holdback runs to ${changedAt == null ? '?' : day(holdbackEnd(changedAt, holdbackWeeks))}`, 'the holdback to end');
  }
  if (smaller < minN) return hold('below_min_sample', `${smaller} of ${minN} merged tickets in the smaller arm`, `${minN - smaller} more merged tickets in the smaller arm`);

  const unmet = [];
  if (pair) { /* no mechanism of its own */ } else if (mechanism.min_benefit == null) unmet.push(`${mechanism.metric} has no registered minimum`);
  else if (!(mechanism.p_benefit >= R.probability)) unmet.push(`${mechanism.metric} ${pct(mechanism.est)} (90%: ${pct(mechanism.lo90)} to ${pct(mechanism.hi90)}) is ${pct(mechanism.min_benefit)} or better with only ${Math.round((mechanism.p_benefit ?? 0) * 100)}% probability${probability !== DECISION_RULE.probability ? `, under the ${Math.round(probability * 1000) / 10}% each of its values needs` : ''}`);
  if (!(Number.isFinite(cost.hi90) && cost.hi90 < R.cost_ratio_max)) unmet.push(`cost ratio ${x2(cost.ratio)} (90%: ${x2(cost.lo90)} to ${x2(cost.hi90)}) does not rule out ${x2(R.cost_ratio_max)}`);
  // Kept only if no slower: a cheaper lever that cannot rule out slower tickets holds. On the balanced test it
  // holds only where its tickets are likely slower than the margin, or the ratio has no figure to judge.
  const balanced = time?.test === 'balanced';
  const likely = balanced ? `${x2(BALANCED_TIME.slower_ratio)} with ${time.p_slower == null ? NO_FIGURE : `${Math.round(time.p_slower * 1000) / 10}% probability`}` : null;
  const timedSmaller = time ? Math.min(time.n?.on ?? 0, time.n?.off ?? 0) : 0;
  if (!time) unmet.push('time per ticket is not recorded, so desk cannot rule out slower tickets');
  else if (timedSmaller < minN) unmet.push(`time per ticket has ${timedSmaller} of ${minN} timed tickets in the smaller arm, so desk cannot rule out slower tickets`);
  else if (balanced) {
    if (!(Number.isFinite(time.p_slower) && time.p_slower < BALANCED_TIME.probability)) unmet.push(`time per ticket ratio ${x2(time.ratio)} (90%: ${x2(time.lo90)} to ${x2(time.hi90)}; median ${hrs(time.hours?.on)} on, ${hrs(time.hours?.off)} off) is above ${likely}`);
  } else if (!(Number.isFinite(time.hi90) && time.hi90 < R.time_ratio_max)) unmet.push(`time per ticket ratio ${x2(time.ratio)} (90%: ${x2(time.lo90)} to ${x2(time.hi90)}; median ${hrs(time.hours?.on)} on, ${hrs(time.hours?.off)} off) does not rule out ${x2(R.time_ratio_max)} slower`);
  const notOk = guardrails.filter((g) => !['ok', 'not_applicable'].includes(g.status));
  if (notOk.length) unmet.push(`guardrails not within margin: ${notOk.map((g) => `${g.name} ${noFigure(g) ? `has ${NO_FIGURE}` : g.status}`).join(', ')}`);
  const noAudit = !!audits && !(audits.recorded > 0);
  if (noAudit) unmet.push('no blind audit of its merged PRs is recorded in this repo yet');
  if (auditP0) unmet.push('a blind audit found a P0 in a merged PR drawn on for it, which reverted it');
  const fewShadow = !!shadowRounds && !(shadowRounds.have >= shadowRounds.need);
  if (fewShadow) unmet.push(`${shadowRounds.have} of the ${shadowRounds.need} review rounds its adopt needs have run its dropped seats in shadow`);

  if (fewShadow && unmet.length === 1) {
    const more = `${shadowRounds.need - shadowRounds.have} more review round(s) on its arm run in shadow`;
    return hold('shadow_rounds_short', `every other adopt condition holds, but ${unmet[0]} (${sample})`, audits?.pending > 0 ? `${more}, and the ${audits.pending} due audit(s) to be recorded` : more);
  }
  if (!unmet.length && audits?.pending > 0) {
    return hold('audits_pending', `every other adopt condition holds, but ${audits.pending} blind audit(s) due are not yet recorded`, `the ${audits.pending} due audit(s) to be recorded`);
  }
  if (!unmet.length) {
    const effect = pair ? 'the pair against the kept set' : `${mechanism.metric} ${pct(mechanism.est)} (90%: ${pct(mechanism.lo90)} to ${pct(mechanism.hi90)}) beat the ${pct(mechanism.min_benefit)} minimum`;
    const why = `${effect}; cost ratio ${x2(cost.ratio)} (${x2(cost.lo90)} to ${x2(cost.hi90)}) under ${x2(R.cost_ratio_max)}; time per ticket ratio ${x2(time.ratio)} (${x2(time.lo90)} to ${x2(time.hi90)}) ${balanced ? `above ${likely}` : `under ${x2(R.time_ratio_max)}`}; ${guardrails.length} guardrails within margin${audits ? `; ${audits.recorded} blind audit(s) recorded` : ''}${shadowRounds ? `; ${shadowRounds.have} review rounds run in shadow` : ''}; ${sample}`;
    if (cooling) return hold('change_cooldown', `every adopt condition holds, but it changed state less than ${R.cooldown_days} days ago`, `the ${R.cooldown_days}-day wait to pass`);
    return { decision: 'adopt', to: 'adopted', reason_code: 'adopt_all_conditions', reason: why, next: next(null) };
  }
  const blank = unmet.length === 1 && notOk.length && notOk.every((g) => g.status === 'no_data') ? { blank: notOk.map((g) => g.name) } : {};
  if (state === 'trial' && smaller >= maxN) {
    // A guardrail with no figure, or an acceptance too few tickets are old enough for, is not a failure: when
    // that is all that stands between the lever and an adopt, the lever holds rather than reverts.
    if (unmet.length === 1 && notOk.length && notOk.every((g) => noFigure(g) || unscored(g))) {
      return { ...hold('no_figure_yet', `every other adopt condition holds, but ${unmet[0]} (${sample})`, notOk.map((g) => (unscored(g) ? `${minN} tickets per arm admitted ${ACCEPT_DAYS} or more days ago for ${g.name}` : `a figure for ${g.name}`)).join(', ')), ...blank };
    }
    const noBenefit = !pair && (mechanism.min_benefit == null || !(mechanism.p_benefit >= R.probability));
    if (cooling) return hold('change_cooldown', `would revert at the maximum sample, but it changed state less than ${R.cooldown_days} days ago`, `the ${R.cooldown_days}-day wait to pass`);
    return { decision: 'revert', to: revertTo, reason_code: noBenefit ? 'no_benefit_max_sample' : 'max_sample_no_adopt', reason: `${noBenefit ? 'no benefit at maximum sample' : 'maximum sample reached'}: ${unmet.join('; ')} (${sample})`, next: next(null) };
  }
  return { ...hold(noAudit && unmet.length === 1 ? 'audit_missing' : 'adopt_conditions_unmet', unmet.join('; '), unmet.join('; ')), ...blank };
}

// The value a valued lever's evaluation acts on, from each value's weighing against the baseline
// ({ <value>: { mechanism, d } }): one held for harm, which holds the lever whatever the others show,
// and no other value's adopt outranks the ask it raises; else, of those that adopt, the best mechanism
// estimate (lowest, every metric falling); else, once every value reverts at the maximum
// sample, the first; else the best estimate among those holding.
export function leadValue(perValue) {
  const all = Object.entries(perValue);
  const best = (xs) => [...xs].sort(([, a], [, b]) => (a.mechanism?.est ?? Infinity) - (b.mechanism?.est ?? Infinity))[0][0];
  const harm = all.find(([, x]) => x.d.reason_code === 'held_for_harm');
  if (harm) return harm[0];
  const adopts = all.filter(([, x]) => x.d.decision === 'adopt');
  if (adopts.length) return best(adopts);
  const holds = all.filter(([, x]) => x.d.decision !== 'revert');
  return holds.length ? best(holds) : all[0][0];
}

// ---- one evaluation run ----------------------------------------------------------------------------------
// The desk commits a set of rows' starts ran on, first and last by start time; null with none.
function commitRange(rows) {
  const starts = rows.flatMap((r) => r.start_records ?? []).filter((s) => s.desk_commit).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return starts.length ? [starts[0].desk_commit.slice(0, 12), starts.at(-1).desk_commit.slice(0, 12)] : null;
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
// An outcome file as a reason names it: by its path under the repo's state folder `state`, or by its
// file name where it sits outside it. The `missing` lists keep the full paths.
const shortName = (state, p) => {
  const rel = relative(state, p);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : basename(p);
};
const excludedCounts = (rows) => {
  const out = { pin_mismatch: 0, [CLOUD_USAGE_MISSING]: 0, [RAN_IN_CLOUD]: 0, cost_incomplete: 0, fp_reset: 0 };
  for (const r of rows) if (r.excluded) out[r.excluded] = (out[r.excluded] ?? 0) + 1;
  return out;
};

// Whether a quality-risk lever on trial in repo `r` is outside its trials: its levers row (`r.trial`,
// desk-env rowTrial) does not enrol it with `trial:<lever>`. A repo given no `trial` enrols every one.
const unenrolled = (r, lever, s, registry) => notDrawing(registry[lever], s.state, r.trial);
// A worker lever's trial open in repo `r`: on trial there, enrolled, with a ticket drawn under it.
//   -> { lever, id } | null
function openWorkerTrial(r, registry) {
  for (const [lever, l] of Object.entries(registry)) {
    if (l.model !== 'worker' || r.states[lever] !== 'auto') continue;
    const s = r.byLever[lever];
    if (s?.state !== 'trial' || unenrolled(r, lever, s, registry)) continue;
    const id = trialId(r.slug, lever, s, r.arms?.[lever]);
    if ((r.log.events ?? []).some((e) => e.kind === 'assign' && e.trial_ids?.[lever] === id)) return { lever, id };
  }
  return null;
}

// Evaluates every `auto` repo in `repos` and returns what it wrote. Each repo is { slug, name, state,
// states: { <lever>: 'pinned' | 'auto' | 'off' }, trial: [lever] (its row's `trial:` names), timeTest: its §3b
// "Lever time test" (unset is `current`), rows, batches }: its per-ticket rows (phase0-report
// perTicket) and its batches' state folders. Writes nothing for a repo already evaluated `today`.
//   -> { day, rows: [eval row], events: [event], pooled: [pooled row] }
export function evaluate({
  repos, now = Date.now(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone, root = autopilotRoot(),
  frozen = !!E.leversFrozen(), fingerprints = leverFingerprints().fp, registry = REGISTRY, fpMap = readFpMap(root),
}) {
  const today = dayOf(now, tz);
  const at = new Date(now).toISOString();
  const written = { day: today, rows: [], events: [], pooled: [], repairs: [] };
  const levers = Object.keys(registry).filter((l) => registry[l].trialled && MECHANISMS[l]);

  // Each repo's log, lever states and outcome-filled rows, read once.
  const prepared = repos.filter((r) => Object.values(r.states).includes('auto')).map((r) => {
    let log = null;
    let unreadable = null;
    try { log = read(r.slug); if (log.bad.length) unreadable = `line ${log.bad.map((b) => b.line).join(', ')} of its lever log does not parse`; } catch (e) { unreadable = `its lever log, levers.jsonl, cannot be read (${e.code ?? e.message})`; }
    const outcomes = withOutcomes(r.rows, r.batches, now);
    // A lever weighed on asks reads the repo's ticket ledger, once.
    if (levers.some((l) => registry[l].rows === ASKING)) outcomes.rows = withAsks(outcomes.rows, r.batches);
    outcomes.rows = withFailures(outcomes.rows, r.batches);
    const prior = readJsonl(evalsFile(r.state)).rows;
    return { ...r, log, unreadable, byLever: log ? leverStatesIn(log.events, registry) : null, outcomes, prior, audits: auditsOf(r.state), done: prior.some((p) => p.at && dayOf(Date.parse(p.at), tz) === today) };
  });

  // Each lever's rows in each repo, and the pooled estimates across repos weighing it as a trial.
  const plan = [];
  for (const r of prepared) {
    if (r.done || r.unreadable) continue;
    for (const lever of levers) {
      if (r.states[lever] !== 'auto') continue;
      const s = r.byLever[lever];
      if (!EVALUATED.includes(s.state) || unenrolled(r, lever, s, registry)) continue;
      const all = leverRows(r.outcomes.rows, r.slug, lever, s, fingerprints[lever] ?? null, registry, fpMap, r.arms?.[lever]);
      // An arm Ben cleared of its stop is tested afresh on its tickets admitted since.
      const drew = stopsArms(registry[lever]) && s.state === 'trial' ? sinceClears(all, armClears(r.log.events, lever, r.byLever), r.log.events, lever) : all;
      // `drew` holds the open tickets too, for acceptance alone; every other figure reads `rows`.
      plan.push({ r, lever, s, drew, rows: drew.filter(outcomeIn) });
    }
  }
  // The values a valued lever's trial in a repo drew (`p`, a plan entry): those its row names on trial, and
  // those its trial id names once reverted from one.
  const drawnValues = (p) => trialValues(registry[p.lever], p.s.state === 'trial' ? p.r.arms?.[p.lever] : trialIdArms(p.rows[0]?.pin?.trial_ids?.[p.lever]));
  const pooledBy = {};
  for (const lever of levers) {
    const trials = plan.filter((p) => p.lever === lever && p.s.state !== 'adopted');
    if (!trials.length) continue;
    const rows = trials.flatMap((p) => p.rows.filter((x) => !x.excluded && weighable(registry[lever])(x)));
    const rated = trials.flatMap((p) => p.rows.filter((x) => x.rated));
    const seed = `${today}|${lever}|pooled`;
    // Each repo judges the pooled time on its own test, so a balanced one adds that estimate beside the other.
    const balanced = trials.some((p) => p.r.timeTest === 'balanced');
    const pooled = (rs, rd, sd) => ({
      n: sampleOf(rs, rd),
      mechanism: mechanismEstimate(rs, lever, { seed: `${sd}|mechanism`, scope: 'pooled', registry }),
      cost: costEstimate(merged(rs), { seed: `${sd}|cost`, scope: 'pooled', lever, registry }),
      time: timeEstimate(rs, { seed: `${sd}|time`, scope: 'pooled' }),
      ...(balanced ? { time_balanced: timeEstimate(rs, { seed: `${sd}|time`, scope: 'pooled', test: 'balanced' }) } : {}),
    });
    const reg = registry[lever];
    // A valued lever pools each value a repo's trial drew against its baseline.
    const est = isValued(reg)
      ? { baseline: reg.baseline, values: Object.fromEntries(reg.values.filter((v) => v !== reg.baseline && trials.some((p) => drawnValues(p).includes(v))).map((v) => [v, pooled(valueRows(rows, v, reg.baseline), valueRows(rated, v, reg.baseline), `${seed}|${v}`)])) }
      : pooled(rows, rated, seed);
    pooledBy[lever] = { v: 1, at, day: today, lever, repos: trials.map((p) => p.r.slug), ...est, rows: trials.flatMap((p) => p.rows), drew: trials.flatMap((p) => p.drew) };
  }

  for (const r of prepared) {
    if (r.done) continue;
    const repairs = repairSpend(r.rows);
    if (repairs) written.repairs.push({ repo: r.slug, name: r.name, ...repairs });
    if (!r.unreadable) raiseVoided(r, at, written);
    const lines = [];
    for (const lever of levers) {
      if (r.states[lever] !== 'auto') continue;
      const evalId = `evl_${today}_${r.slug}_${lever}`;
      const reg = registry[lever];
      const minN = DECISION_RULE.min_per_arm[reg.layer];
      const base = { v: 1, eval_id: evalId, at, repo: r.slug, lever, layer: reg.layer, min_n: minN, max_n: DECISION_RULE.max_per_arm, lever_fp: fingerprints[lever] ?? null };
      if (r.unreadable) {
        lines.push({ ...base, state: null, decision: 'hold', reason_code: 'state_unreadable', reason: r.unreadable, next: { earliest_change: null, needs: 'the lever log to be fixed' } });
        continue;
      }
      const p = plan.find((x) => x.r === r && x.lever === lever);
      if (!p) {
        // The lever's last weighed evidence stays on its row, so the board keeps its figures.
        const st = r.byLever[lever];
        const last = r.prior.filter((x) => x.lever === lever && x.n).at(-1);
        const kept = last ? { n: last.n, mechanism: last.mechanism, cost: last.cost, ...(last.time ? { time: last.time } : {}), guardrails: last.guardrails, evidence_from: last.eval_id, evidence_file: last.evidence_file, evidence_sha256: last.evidence_sha256 } : {};
        const why = unenrolled(r, lever, st, registry) ? `${lever} is not enrolled in ${r.name}'s trials: its levers row does not name trial:${lever}` : `${lever} is ${st.state} in ${r.name}${st.at ? ` since ${st.at.slice(0, 10)}` : ''}`;
        lines.push({ ...base, ...kept, state: st.state, decision: 'hold', reason_code: 'not_evaluated', reason: why, next: { earliest_change: null, needs: unenrolled(r, lever, st, registry) ? `trial:${lever} named in the levers row` : 'a change by hand' } });
        continue;
      }
      const { s } = p;
      const used = p.rows.filter((x) => !x.excluded);
      const weighed = used.filter(weighable(reg));
      const rated = p.rows.filter((x) => x.rated);
      const accepts = p.drew.filter((x) => x.accepts);
      const pooled = s.state === 'adopted' ? null : pooledBy[lever];
      const seed = `${evalId}`;
      const guardOpts = { minN, names: Object.keys(reg.guardrails), lever: reg };
      // One arm against its comparison: the pooled estimates for a trial, the repo's guardrails, over `rd`,
      // the tickets a rate counts, and `ac`, those acceptance does, where `rs` are those the estimates weigh.
      const weigh = (rs, rd, ac, pl, sd) => ({
        missing: missingCases(rd, { ...guardOpts, seed: sd, accepts: ac }),
        mechanism: pl ? pl.mechanism : mechanismEstimate(rs, lever, { seed: `${sd}|mechanism`, scope: 'repo', registry }),
        cost: pl ? pl.cost : costEstimate(merged(rs), { seed: `${sd}|cost`, scope: 'repo', lever, registry }),
        time: pl ? (r.timeTest === 'balanced' ? pl.time_balanced : pl.time) : timeEstimate(rs, { seed: `${sd}|time`, scope: 'repo', test: r.timeTest }),
        guardrails: guardrailEstimates(rd, { ...guardOpts, seed: sd, accepts: ac }),
        n: { ...sampleOf(rs, rd), pooled_on: (pl?.n ?? sampleOf(rs, rd)).on, pooled_off: (pl?.n ?? sampleOf(rs, rd)).off, excluded: excludedCounts(p.rows) },
        // The review rounds the arm ran in shadow, over every ticket of it whose outcome is in.
        ...(reg.shadow_rounds ? { shadow_rounds: { have: rd.filter((x) => x.on).reduce((k, x) => k + fin(x.shadow_rounds), 0), need: reg.shadow_rounds } } : {}),
      });
      const incomplete = [...new Set(rated.flatMap((x) => x.outcome_missing ?? []))].sort();
      const lacking = missingOutcomes(rated, lever, reg);
      const named = incomplete.map((f) => shortName(r.state, f));
      const priorReverts = priorRevertsOf(r.log.events, lever);
      const changedAt = s.at ? Date.parse(s.at) : null;
      // A quality-risk lever on trial, or reverted from one, adopts only on audit evidence from this repo
      // for the trial its tickets drew under; one reverted by a blind audit's P0 never adopts again here.
      const quality = reg.layer === 'quality-risk' && ['trial', 'reverted'].includes(s.state);
      const auditedId = s.state === 'trial' ? trialId(r.slug, lever, s, r.arms?.[lever]) : p.rows[0]?.pin?.trial_ids?.[lever] ?? null;
      const audits = quality ? auditCount(r.audits, auditedId) : null;
      const p0sHold = (recs) => quality && d.to === 'adopted' && p0sLead(recs, { key: lever, id: auditedId }, registry);
      const auditP0 = quality && s.state === 'reverted' && (r.log.events ?? []).filter((e) => e.lever === lever && e.id === s.id).some((e) => e.reason_code === 'audit_p0');
      // A model lever's minimum per arm pools its tickets across every repo weighing it; its guardrails are
      // still read on this repo's tickets alone.
      const nFor = (w) => (reg.model && s.state !== 'adopted' && w.n.pooled_on != null ? { ...w.n, on: w.n.pooled_on, off: w.n.pooled_off } : w.n);
      const decideOn = (w, probability) => decide({ state: s.state, n: nFor(w), minN, maxN: DECISION_RULE.max_per_arm, mechanism: w.mechanism, cost: w.cost, time: w.time, guardrails: w.guardrails, missing: w.missing, frozen, changedAt, priorReverts, now, holdbackWeeks: reg.ramp.holdback_weeks, audits, auditP0, probability, shadowRounds: w.shadow_rounds ?? null });
      // A valued lever's values are weighed at once: each clears the rule's probability shared among them.
      // A trial drawn on only some of them weighs those alone.
      // A lever that stops arms alone weighs only the arms not stopped for harm.
      const stopping = stopsArms(reg) && s.state === 'trial';
      const stops = stopping ? armStops(r.log.events, lever, r.byLever) : new Map();
      const drawn = isValued(reg) ? (s.state === 'adopted' ? reg.values : drawnValues(p)).filter((v) => v !== reg.baseline) : [];
      const others = drawn.filter((v) => !stops.has(v));
      const pRequired = r4(1 - (1 - DECISION_RULE.probability) / Math.max(1, others.length));
      let w;
      let d;
      let perValue = null;
      // The arms this evaluation stops: each one held for harm, with the signal that crossed.
      const stopNow = [];
      // Every arm stopped once it has: those stopped before and those it stops.
      const stopped = [];
      if (isValued(reg) && s.state !== 'adopted') {
        // Each value against the baseline; the lead value's figures and decision stand for the lever. With
        // every arm stopped already, the stopped arms are weighed for their figures alone.
        perValue = Object.fromEntries((others.length ? others : drawn).map((v) => {
          const wv = weigh(valueRows(weighed, v, reg.baseline), valueRows(rated, v, reg.baseline), valueRows(accepts, v, reg.baseline), pooled?.values?.[v] ?? null, `${seed}|${v}`);
          return [v, { ...wv, d: decideOn(wv, pRequired) }];
        }));
        if (stopping && others.length) for (const v of others) if (perValue[v].d.reason_code === 'held_for_harm') stopNow.push(v);
        stopped.push(...stops.keys(), ...stopNow);
        const live = stopping ? others.filter((v) => !stopNow.includes(v)) : others;
        const value = leadValue(stopping && live.length ? Object.fromEntries(live.map((v) => [v, perValue[v]])) : perValue);
        ({ d, ...w } = perValue[value]);
        d = { ...d, reason: `${value} against ${reg.baseline}: ${d.reason}`, value };
        if (stopping && !live.length) {
          d = { decision: 'hold', to: null, reason_code: 'arms_all_stopped', reason: `every arm but ${reg.baseline} is stopped for harm (${stopped.join(', ')}), so its tickets run on ${reg.baseline}`,
            next: { earliest_change: null, needs: `your call: clear an arm (levers clear ${r.name} ${lever} <arm>) or turn it off (levers decide ${r.name} ${lever} ${reg.baseline})` } };
        }
      } else {
        w = weigh(weighed, rated, accepts, pooled, seed);
        d = decideOn(w);
        // A valued lever keeps the value it was adopted on when it settles.
        if (isValued(reg) && s.value) d = { ...d, value: s.value };
      }
      // The instrument rule: a finder lever does not adopt while a worker lever's trial is open in the repo,
      // as the adopt would move the baseline that trial's arms are weighed against.
      const open = d.decision === 'adopt' && reg.model === 'finder' ? openWorkerTrial(r, registry) : null;
      if (open) {
        d = { decision: 'hold', to: null, reason_code: 'instrument_trial_open', reason: `would adopt (${d.reason}), but the ${open.lever} trial ${open.id} is open in ${r.name}, and a finder adopt would move the baseline it is weighed against`, next: { earliest_change: null, needs: `the ${open.lever} trial ${open.id} to adopt or stop` }, ...(d.value ? { value: d.value } : {}) };
      }
      // A lever desk turned off whose evidence a recount changed is not judged again: Ben decides.
      const waiting = OFF_STATES.includes(s.state) ? recountWaiting(r.log.events, lever) : null;
      if (waiting) {
        d = { decision: 'hold', to: null, reason_code: 'recount_review', reason: waiting.reason, next: { earliest_change: null, needs: 'your call: keep it off or test it again (levers decide)' }, ...(d.value ? { value: d.value } : {}) };
      }
      const { mechanism, cost, time, guardrails, n } = w;
      // Whether each arm of a worker lever is proven on its model, over the tickets its decision reads. A hold
      // that waits on Ben or the freeze stays that hold, and says so too.
      // A stopped arm is not judged, so its proof does not hold the others.
      const judged = () => (s.state === 'adopted' ? ARMS.adopted : drawnValues(p).filter((v) => !stops.has(v) && !stopNow.includes(v)));
      const proof = reg.model === 'worker' ? armProof((pooled ?? p).rows.filter((x) => x.rated), judged(), registry) : null;
      const quota = proof && armQuota((pooled ?? p).rows.filter((x) => x.rated), Object.keys(proof), lever);
      const short = proof && shortArms(proof);
      if (short && ['held_for_harm', 'recount_review', 'freeze', 'arms_all_stopped'].includes(d.reason_code)) d = { ...d, reason: `${d.reason}; ${short}` };
      else if (short) {
        d = { decision: 'hold', to: null, reason_code: 'arm_model_unproven', reason: `${short}, so its arms cannot be judged (${d.reason})`,
          next: { earliest_change: d.next.earliest_change, needs: 'more starts whose session names the model their arm assigned' }, ...(d.value ? { value: d.value } : {}) };
      }
      // The effort lever's worker starts on trial, each checked on the effort and model it launched with
      // (launched-model.mjs effortProof): a mismatch stays in its arm and is named on the decision line, and
      // an arm with more than 10% of its starts mismatched holds the lever, as a hold that waits on Ben stays.
      const launch = lever === EFFORT_LEVER && isValued(reg) && s.state === 'trial' ? effortProof((pooled ?? p).rows.filter((x) => x.rated), drawnValues(p), registry) : null;
      const over = launch && mismatchedArms(launch);
      if (over && !['held_for_harm', 'recount_review', 'freeze'].includes(d.reason_code)) {
        d = { decision: 'hold', to: null, reason_code: 'arm_launch_mismatch', reason: `${over}, so its arms cannot be judged (${d.reason})`,
          next: { earliest_change: d.next?.earliest_change ?? null, needs: 'more worker starts launched at their arm\'s effort, on the model the other arm\'s starts used' }, ...(d.value ? { value: d.value } : {}) };
      }
      if (launch && Object.values(launch).some((x) => x.mismatched)) d = { ...d, reason: `${d.reason}; starts launched off their arm: ${mismatchWords(launch)}` };

      // The evidence this evaluation used: the pooled rows for a lever on trial, else the repo's.
      const evidence = writeEvidence(r.state, evalId, (pooled ?? p).drew);
      const share = shareOf(r.log.events, [lever], now);
      const versions = [...new Set(used.flatMap((x) => (x.start_records ?? []).map((st) => st.claude_version)).filter(Boolean))].sort();
      const range = commitRange(used);
      const append = (event, unless = null) => {
        const e = appendWith(r.slug, () => (unless && !unless(read(r.slug).events) ? null : event));
        if (e) written.events.push(e);
        return e;
      };

      // The lever's own code changed since its last evaluation here. `counted` is the repo's tickets that
      // count but for that, so the digest can say when a trial lost over half of them (lever-changes.mjs).
      const last = r.prior.filter((x) => x.lever === lever && x.lever_fp).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
      if (last && fingerprints[lever] && mapFp(fpMap, lever, last.lever_fp) !== fingerprints[lever]) {
        append({ kind: 'fp_reset', lever, actor: ACTOR, reason_code: 'fp_reset', at, ...evidence, from_fp: last.lever_fp, to_fp: fingerprints[lever],
          dropped: n.excluded.fp_reset, counted: p.rows.filter((x) => !x.excluded || x.excluded === 'fp_reset').length, lever_state: s.state, reason: `${lever}'s code fingerprint changed from ${last.lever_fp} to ${fingerprints[lever]}: ${n.excluded.fp_reset} ticket(s) run on the old code are left out and the count restarts` });
      }
      // Incomplete evidence, once while the same files stay missing.
      if (incomplete.length) {
        const lastIncomplete = (r.log.events ?? []).filter((e) => e.kind === 'evidence_incomplete' && e.lever === lever).at(-1);
        const lastRow = r.prior.filter((x) => x.lever === lever).at(-1);
        const same = lastIncomplete && !!lastRow?.missing && JSON.stringify(lastIncomplete.missing) === JSON.stringify(incomplete);
        if (!same) append({ kind: 'evidence_incomplete', lever, actor: ACTOR, reason_code: 'evidence_incomplete', at, ...evidence, missing: incomplete, reason: `${lever} in ${r.name} changes state only where its missing outcomes, counted the other way, would not change the answer; ${fileWords(named)}` });
      }

      // A trip held for Ben's call keeps the lever where it is: an adopt or a settle would spend his ask
      // unanswered, so it holds while one is open for this run of the state. A revert still goes ahead.
      if (d.decision !== 'revert' && d.to && tripHeldFor(r.log.events, lever, s.id)) {
        d = { decision: 'hold', to: null, reason_code: 'trip_held', reason: `would ${d.decision} (${d.reason}), but a trip held for your call is open on it`, next: { earliest_change: null, needs: 'your call on the held trip (levers decide or levers undo)' }, ...(d.value ? { value: d.value } : {}) };
      }
      if (p0sHold(r.audits.rows)) d = heldByP0s(d);

      const said = withMissing(d, lacking, named);
      let to = null;
      // What stopped the change while this ran: { reason_code, why, next }.
      let heldLate = null;
      if (d.to) {
        const holdback = d.to === 'adopted' ? { share: reg.ramp.holdback, until: day(holdbackEnd(now, reg.ramp.holdback_weeks)) } : undefined;
        const e = appendWith(r.slug, () => {
          // Written only while the lever is still in the state this evaluation read.
          // Stamped after every event already written, so an undo written while this ran replays first.
          const events = read(r.slug).events;
          const nowState = leverStatesIn(events, registry)[lever];
          if (nowState.state !== s.state || nowState.id !== s.id) return null;
          // A trip held for Ben's call while this ran stops an adopt or a settle as one held before it does.
          if (d.decision !== 'revert' && tripHeldFor(events, lever, s.id)) {
            heldLate = { reason_code: 'trip_held', why: 'a trip was held for your call', next: { earliest_change: null, needs: 'your call on the held trip (levers decide or levers undo)' } };
            return null;
          }
          // So does a P0 audited while this ran that takes the lead to the margin.
          if (p0sHold(auditsOf(r.state).rows)) {
            const { reason_code, next } = heldByP0s(d);
            heldLate = { reason_code, why: 'a blind audit found a P0', next };
            return null;
          }
          return {
            kind: 'transition', lever, from: s.state, to: d.to, ...(d.value && !OFF_STATES.includes(d.to) ? { value: d.value } : {}),
            actor: ACTOR, reason_code: d.reason_code, reason: said, ...evidence, at: stampAfter(events, at),
            n, mechanism, cost, time, guardrails, desk_commit_range: range, lever_fp: fingerprints[lever] ?? null, ...(holdback ? { holdback } : {}),
          };
        });
        if (e) {
          written.events.push(e);
          to = d.to;
          // An adopt or a revert is a call taken without asking: the digest lists it, to be overridden.
          recordLeverDecision([e], { slug: r.slug, repo: r.ghRepo ?? null, state: r.state, registry });
          if (d.to === 'frozen') {
            append({ kind: 'needs_you', lever, actor: ACTOR, reason_code: 'frozen_second_revert', at, ...evidence,
              reason: frozenText(lever, r.name, d.reason) });
          }
        }
      }
      // A hold for harm asks Ben once for each signal in this run of the state.
      if (d.reason_code === 'held_for_harm') {
        const held = guardrails.find((g) => g.sprt?.crossed);
        const keep = isValued(reg) ? reg.baseline : 'off';
        append({ kind: 'needs_you', lever, actor: ACTOR, reason_code: 'held_for_harm', at, ...evidence, guardrail: held?.name ?? null, state_id: s.id ?? null,
          reason: `${lever} in ${r.name} is held for harm: ${d.reason}. It stays ${s.state}, with its evidence, until you turn it off (levers decide ${r.name} ${lever} ${keep}) or keep testing it.` }, (events) => !events.some((x) => x.kind === 'needs_you' && x.lever === lever && x.reason_code === 'held_for_harm' && x.guardrail === (held?.name ?? null) && (x.state_id ?? null) === (s.id ?? null)));
      }
      // An arm held for harm stops alone, once while the lever stays in this run of its state, naming the
      // signal that crossed; it stays stopped until Ben clears it.
      const trial = stopping ? trialId(r.slug, lever, s, r.arms?.[lever]) : null;
      for (const v of stopNow) {
        const g = perValue[v].guardrails.find((x) => x.sprt?.crossed);
        append({ kind: 'arm_stop', lever, arm: v, actor: ACTOR, reason_code: 'arm_stopped_for_harm', at, ...evidence, state_id: s.id ?? null, trial_id: trial,
          guardrail: g?.name ?? null, metric: g ? metricOf(g) : null, sprt: g?.sprt ?? null,
          reason: `${lever}'s ${v} arm in ${r.name} is stopped for harm: ${perValue[v].d.reason}. The other arms keep drawing; levers clear ${r.name} ${lever} ${v} draws it again.` },
        (events) => !armStops(events, lever, leverStatesIn(events, registry)).has(v) && leverStatesIn(events, registry)[lever].id === s.id);
      }
      // With every arm but the baseline stopped, Ben is asked once until he clears one or the lever changes.
      if (d.reason_code === 'arms_all_stopped') {
        append({ kind: 'needs_you', lever, actor: ACTOR, reason_code: 'arms_all_stopped', at, ...evidence, state_id: s.id ?? null, trial_id: trial, arms: stopped,
          reason: `Every arm of ${lever} in ${r.name} but its baseline ${reg.baseline} is stopped for harm (${stopped.join(', ')}), so its tickets run on ${reg.baseline}. Clear an arm to test it again (levers clear ${r.name} ${lever} <arm>) or turn it off (levers decide ${r.name} ${lever} ${reg.baseline}).` },
        (events) => !events.some((x, i) => x.kind === 'needs_you' && x.lever === lever && x.reason_code === 'arms_all_stopped' && (x.state_id ?? null) === (s.id ?? null) && !events.slice(i + 1).some((y) => spendsNeedsYou(x, y))));
      }
      lines.push({
        ...base, state: to ?? s.state, ...(to ? { from: s.state } : {}), arm_share_7d: share, n, cost_complete: costCompleteByArm(p.rows), ...(proof ? { arm_proof: proof, arm_quota: quota } : {}), ...(launch ? { launch_proof: launch } : {}), mechanism, cost, time, guardrails,
        decision: to ? d.decision : 'hold', reason_code: heldLate?.reason_code ?? d.reason_code,
        reason: d.to && !to ? `${said}; not written, as ${heldLate?.why ?? 'the lever changed state'} while it was evaluated` : said, next: heldLate?.next ?? d.next,
        ...(stopping ? { stopped_arms: stopped } : {}),
        ...(lacking ? { missing_outcomes: lacking } : {}), ...(incomplete.length ? { missing: incomplete } : {}), ...(audits ? { audits } : {}), ...(w.shadow_rounds ? { shadow_rounds: w.shadow_rounds } : {}),
        ...(reg.rows === ASKING ? { ask_report: askReport(used) } : {}),
        ...(lever === 'handoff-threshold' ? { handoff_report: handoffReport(merged(used).map((x) => ({ ...x, lever })), s.value ?? null, reg.baseline) } : {}),
        ...(lever === 'start-text' ? { start_text_report: startTextReport(used.map((x) => ({ ...x, lever })), s.value ?? null, reg.baseline) } : {}),
        ...(reg.model ? { value_report: valueReport(merged(used).map((x) => ({ ...x, lever })), s.value ?? null, reg.baseline, Object.fromEntries(Object.entries(perValue ?? {}).map(([v, x]) => [v, x.d])), reg.model === 'text') } : {}),
        ...(perValue ? { value: d.value, baseline: reg.baseline, p_required: pRequired, values: Object.fromEntries(Object.entries(perValue).map(([v, x]) => [v, { n: x.n, mechanism: x.mechanism, cost: x.cost, time: x.time, guardrails: x.guardrails, decision: x.d.decision, reason_code: x.d.reason_code, reason: x.d.reason }])) } : {}),
        ...evidence, desk_commit_range: range, claude_versions: versions, inputs_age_s: inputsAge(r, now),
      });
    }
    // The repo's pair trial, once two quality-risk levers are kept alone.
    if (!r.unreadable) raisePairVoided(r, at, written, registry);
    const pt = r.unreadable ? null : pairTrial({ slug: r.slug, events: r.log.events, states: r.states, values: null, registry, now });
    if (pt?.state === 'trial') lines.push(evaluatePair({ r, pt, today, at, now, frozen, registry, written }));
    if (lines.length) {
      mkdirSync(r.state, { recursive: true });
      appendFileSync(evalsFile(r.state), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
      written.rows.push(...lines);
    }
    sweepEvidence(r.state, now);
  }

  const pooledLines = Object.values(pooledBy).map(({ rows, drew, ...p }) => p);
  pooledLines.push({ v: 1, at, day: today, lever: null, repos: prepared.map((r) => r.slug), levers: Object.keys(pooledBy), ...(written.repairs.length ? { repairs: written.repairs } : {}) });
  const file = pooledFile(root);
  mkdirSync(leversDir(root), { recursive: true });
  appendFileSync(file, pooledLines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  written.pooled = pooledLines;
  return written;
}

// What the red bases' repairs among per-ticket rows `rows` cost: no lever's sample counts one, so their
// spend is told on its own. `unknown` counts those whose cost is not fully recorded, their recorded part
// (their worker logs' sum, withLedgerCost) included.  -> { tickets, usd, unknown } | null
export function repairSpend(rows) {
  const repairs = rows.filter((r) => r.base_red_repair);
  if (!repairs.length) return null;
  return { tickets: repairs.length, usd: Math.round(repairs.reduce((n, r) => n + fin(r.cost ?? r.log_cost), 0) * 100) / 100, unknown: repairs.filter((r) => r.cost_complete !== true).length };
}

// One repo's evaluation of its pair trial `pt` (levers-auto.mjs pairTrial): its `on` arm carries both
// levers, its `off` arm the kept set as it stood. It adopts on the decision rule's cost bound, every
// guardrail and the audit evidence, at the quality-risk minimum per arm; a breach or the maximum
// sample reverts it, each only where its missing outcomes could not change that (decide). A change is one `pair` event, and the row's `lever` is the pair's key.
function evaluatePair({ r, pt, today, at, now, frozen, registry, written }) {
  const key = pt.key;
  const evalId = `evl_${today}_${r.slug}_${key}`;
  const minN = DECISION_RULE.min_per_arm['quality-risk'];
  const drew = r.outcomes.rows.filter((x) => !x.base_red_repair && ['on', 'off'].includes(x.pin?.arms?.[key]) && x.pin?.trial_ids?.[key] === pt.id)
    .map((x) => ({ ...x, slug: x.slug ?? r.slug, on: x.pin.arms[key] === 'on', excluded: excludedWhy(x, null, null), rated: ratesRow(x, null, null), accepts: acceptRow(x, null, null) }));
  const rows = drew.filter(outcomeIn);
  const used = rows.filter((x) => !x.excluded);
  const rated = rows.filter((x) => x.rated);
  const cost = costEstimate(merged(used), { seed: `${evalId}|cost`, scope: 'repo', registry });
  const time = timeEstimate(used, { seed: `${evalId}|time`, scope: 'repo', test: r.timeTest });
  const paired = pt.levers.map((l) => registry[l]).filter(Boolean);
  const names = [...new Set(paired.flatMap((l) => Object.keys(l.guardrails ?? GUARDRAILS)))];
  const guardOpts = { seed: evalId, minN, names: names.length ? names : Object.keys(GUARDRAILS), lever: paired, accepts: drew.filter((x) => x.accepts) };
  const guardrails = guardrailEstimates(rated, guardOpts);
  const n = { ...sampleOf(used, rated), excluded: excludedCounts(rows) };
  const incomplete = [...new Set(rated.flatMap((x) => x.outcome_missing ?? []))].sort();
  const lacking = missingOutcomes(rated, key, paired);
  const audits = auditCount(r.audits, pt.id);
  const kept = pt.levers.map((l) => Date.parse(r.byLever[l]?.at)).filter(Number.isFinite);
  let d = decide({ state: 'trial', n, minN, maxN: DECISION_RULE.max_per_arm, mechanism: null, cost, time, guardrails, missing: missingCases(rated, guardOpts), frozen,
    changedAt: kept.length ? Math.max(...kept) : null, now, holdbackWeeks: registry[pt.levers[0]].ramp.holdback_weeks, audits, pair: true });
  const p0sHold = (recs) => d.to === 'adopted' && p0sLead(recs, pt, registry);
  if (p0sHold(r.audits.rows)) d = heldByP0s(d);
  const said = withMissing(d, lacking, incomplete.map((f) => shortName(r.state, f)));
  const evidence = writeEvidence(r.state, evalId, drew);
  // A hold for harm holds the pair trial: Ben is asked once for each signal in this trial. The item names
  // its pair, so only a later `pair` event of it spends the item, and the view lists it while that trial
  // runs (levers-auto.mjs pairAsked).
  if (d.reason_code === 'held_for_harm') {
    const held = guardrails.find((g) => g.sprt?.crossed);
    const ny = appendWith(r.slug, () => {
      const events = read(r.slug).events;
      if (events.some((x) => x.kind === 'needs_you' && x.reason_code === 'held_for_harm' && x.trial_id === pt.id && x.guardrail === (held?.name ?? null))) return null;
      return { kind: 'needs_you', pair: key, levers: pt.levers, trial_id: pt.id, guardrail: held?.name ?? null, actor: ACTOR, reason_code: 'held_for_harm', at: stampAfter(events, at), ...evidence,
        reason: `The trial of ${pt.levers.join(' with ')} together in ${r.name} is held for harm: ${d.reason}. It stays on trial until you turn one of the two off.` };
    });
    if (ny) written.events.push(ny);
  }
  let to = null;
  if (d.to) {
    const e = appendWith(r.slug, () => {
      // Written only while the same pair trial is still running.
      const events = read(r.slug).events;
      const live = pairTrial({ slug: r.slug, events, states: r.states, values: null, registry, now });
      // A P0 audited while this ran that takes the lead to the margin stops an adopt too.
      if (live?.id !== pt.id || live.state !== 'trial' || p0sHold(auditsOf(r.state).rows)) return null;
      return { kind: 'pair', levers: pt.levers, pair: key, trial_id: pt.id, from: 'trial', to: d.to === 'frozen' ? 'reverted' : d.to, actor: ACTOR, reason_code: d.reason_code, reason: said, ...evidence, at: stampAfter(events, at), n, cost, time, guardrails };
    });
    if (e) { written.events.push(e); to = e.to; }
  }
  return {
    v: 1, eval_id: evalId, at, repo: r.slug, lever: key, pair: pt.levers, layer: 'quality-risk', min_n: minN, max_n: DECISION_RULE.max_per_arm, lever_fp: null,
    state: to ?? 'trial', ...(to ? { from: 'trial' } : {}), trial_id: pt.id, arm_share_7d: shareOf(r.log.events, pt.levers, now), n, cost_complete: costCompleteByArm(rows), mechanism: null, cost, time, guardrails,
    decision: to ? d.decision : 'hold', reason_code: d.reason_code, reason: d.to && !to ? `${said}; not written, as the pair trial changed while it was evaluated` : said, next: d.next,
    ...(lacking ? { missing_outcomes: lacking } : {}), ...(incomplete.length ? { missing: incomplete } : {}), audits, ...evidence, desk_commit_range: commitRange(used), claude_versions: [], inputs_age_s: inputsAge(r, now),
  };
}

// That guardrail for a logged pair event `e` that ended its trial: that end is void; null otherwise.
const pairVoidedBy = (e) => (e?.kind === 'pair' && e.to === 'reverted' ? noEstimateGuard(e) : null);
// The needs-you item a void pair-trial end `e` raises, in repo `name`, `g` the guardrail it named.
const pairVoidedText = (e, name, g) => `The trial of ${e.levers.join(' with ')} together was ended in ${name} on ${String(e.at).slice(0, 10)} because ${guardMetric(g.name)} read as worse, `
  + `but that check had ${NO_FIGURE}: the tickets without the pair had none to compare against, so the end no longer counts. Leave the pair ended, or test it again?`;

// Raises one needs-you item for each void pair-trial end in repo `r`'s log while Ben has not answered it
// (no later `pair` event of the pair) and the repo's pair is still that trial, ended (pairAsked), and
// never twice for one end.
function raisePairVoided(r, at, written, registry) {
  const item = (e) => ({ pair: e.pair, levers: e.levers, trial_id: e.trial_id });
  raiseVoidItems(r, at, written, {
    voidOf: pairVoidedBy, item, code: 'pair_revert_no_figure', text: (e, g) => pairVoidedText(e, r.name, g),
    stands: (events, e) => !events.slice(events.findIndex((x) => x.id === e.id) + 1).some((x) => spendsNeedsYou(item(e), x))
      && pairAsked(item(e), pairTrial({ slug: r.slug, events, states: r.states, values: null, registry })),
  });
}

// Writes an evaluation's evidence rows to its file in the repo's state folder, `open` on each whose outcome
// is not in: acceptance alone reads those.
//   -> { eval_id, evidence_file, evidence_sha256 }
function writeEvidence(state, evalId, rows) {
  const body = rows.map(({ on, excluded, rated, accepts, ...row }) => `${JSON.stringify({ ...row, ...(excluded ? { excluded } : {}), ...(outcomeIn(row) ? {} : { open: true }) })}\n`).join('');
  const evidenceFile = `levers-evidence/${evalId}.jsonl`;
  mkdirSync(evidenceDir(state), { recursive: true });
  writeFileSync(join(state, evidenceFile), body);
  return { eval_id: evalId, evidence_file: evidenceFile, evidence_sha256: sha256(body) };
}

// How old, in seconds at `now`, the newest of each input an evaluation of repo `r` read is.
function inputsAge(r, now) {
  const age = (ms) => (ms == null ? null : Math.max(0, Math.round((now - ms) / 1000)));
  return { outcomes: 0, findings: age(r.outcomes.newest.findings), post_merge: age(r.outcomes.newest.post_merge), audit: age(r.audits.newest) };
}

// Removes evidence files older than EVIDENCE_KEEP_DAYS.
function sweepEvidence(state, now) {
  const dir = evidenceDir(state);
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return; }
  for (const f of names) {
    try { if (now - statSync(join(dir, f)).mtimeMs > EVIDENCE_KEEP_DAYS * DAY_MS) rmSync(join(dir, f), { force: true }); } catch { /* the next run tries again */ }
  }
}

// ---- the daily run -----------------------------------------------------------------------------------------
// gh for the evaluation's reads, ended after GH_TIMEOUT_MS so a hung call cannot hold the pass.
const GH_TIMEOUT_MS = 60_000;
const ghBounded = (args) => spawnSync('gh', args, { encoding: 'utf8', timeout: GH_TIMEOUT_MS, maxBuffer: 64 << 20 });

const jiraOf = (slug) => { try { return jiraTarget({ slug }); } catch (e) { return { why: e.message }; } };

// The rows with one more text redo on each ticket on a text-model arm whose text a person rewrote by
// hand (hand-edits.mjs). `ticketOf` gives a row's queue entry.
function withHandEdits(rows, ticketOf, { slug, ghRepo, gh, search }) {
  const drew = rows.filter((r) => r.stage7_starts > 0 && Object.keys(r.pin?.arms ?? {}).some((l) => REGISTRY[l]?.model === 'text'));
  if (!drew.length) return rows;
  const by = handRewritten(drew.map((r) => ({ key: r.key, pr: Number(ticketOf(r)?.result?.pr) || null, edits: r.text_edits })), { repo: ghRepo, target: jiraOf(slug), gh, search });
  return rows.map((r) => (drew.includes(r) && by.has(r.key) ? { ...r, text_redos: r.text_redos + 1 } : r));
}

// How long after a ticket's first spawn its start record may be and still be that start's: it is written
// within seconds, and no ticket is moved and started again this soon.
const FIRST_START_MS = 5 * 60_000;

// The rows with each ticket's cost read from the usage ledger's lines `entries` (usage-ledger.mjs
// ticketRunCost) in place of its worker logs' sum, which stays in `log_cost` and `log_cost_complete` for
// the Levers page, and that cost by stage in `cost_by_stage`. The runs a ticket should have are the starts
// recorded for this admission of it: each start record, its queue entry's own session and first spawn, and
// the runs its logs hold. One with no line, or a run with no cost (a cloud session reports none), leaves
// the ticket's cost null and incomplete. An admission's starts and lines are the ticket's from when it was
// admitted until it was next admitted, whatever batch they name: a batch is moved, archived and its name
// used again, and a ticket moves between batches, with its lines left as written. A start among them
// recorded by a batch the ticket is not in, nor was moved from, or by the batch it was moved from after
// the move, or by any batch after its queue entry was archived, is an admission since dropped from its
// queue, whose end nothing records: the cost is then not known. Nor is it where a line among them started
// after the entry was archived, or holds none of the admission's own starts: a discarded batch's start
// records go with it (batch.mjs discard) while its lines stay. Nor for a ticket moved between batches
// whose first spawn has no start record left: the batch it ran in was discarded, so whether each run
// made there has its line cannot be told. Nor where a run's worker log now gives other dollars than its
// line (matchesLogs): the pass that writes the line again may be this one, which evaluates first.
// The decider, triage and follow-step calls about a ticket (`calls`, readCallLog's) are in its cost too,
// each in one admission's: the one its line names (`admitted_at`), which a move between batches since
// carries on (queue.mjs transfer's `moved_from.admitted`). A triage made with the ticket in no admission
// names none, and is in the next one. A call whose admission has no row left is in none, nor is a call with
// no ticket. `older` are the admissions with no row of their own ({ key, batch, admitted_at }): those from
// before the rows, and those of a ticket archived and then admitted again. A triage that led to one is not
// a row's.
// `ticketOf` gives an admission's queue entry, and `memo` is matchesLogs'.
export function withLedgerCost(rows, batches, ticketOf, { slug, older = [], entries = readUsageLog(), calls = readCallLog(), memo = null }) {
  const lines = groupBy(entries.filter((l) => l.repo === slug), (l) => l.ticket);
  const records = groupBy(batches.flatMap((b) => spawnRecords(b.state).map((s) => ({ ticket: s.ticket, session: s.session, at: s.at, batch: b }))), (s) => s.ticket);
  const admissions = groupBy(rows, (r) => r.key);
  const everyAdmission = groupBy([...rows, ...older], (r) => r.key);
  const admissionOf = (c) => {
    const all = everyAdmission.get(c.ticket) ?? [];
    if (c.admitted_at) return all.find((r) => r.admitted_at === c.admitted_at || ticketOf(r)?.moved_from?.admitted?.includes(c.admitted_at)) ?? null;
    if (c.caller !== 'triage') return null;
    const later = all.filter((r) => Date.parse(r.admitted_at ?? '') > Date.parse(c.at ?? ''));
    return later.sort((a, b) => Date.parse(a.admitted_at) - Date.parse(b.admitted_at))[0] ?? null;
  };
  const callsOf = groupBy(calls.filter((c) => c.repo === slug && c.ticket && c.of_run == null), admissionOf);
  const seatsOf = groupBy(calls.filter((c) => c.repo === slug && c.of_run != null), (c) => c.ticket);
  return rows.map((r) => {
    const t = ticketOf(r);
    const from = Date.parse(r.admitted_at ?? '');
    const until = Math.min(...admissions.get(r.key).map((x) => Date.parse(x.admitted_at ?? '')).filter((at) => at > from));
    const mine = (iso) => { const at = Date.parse(iso ?? ''); return !(at < from || at >= until); };
    const after = (iso, end) => Date.parse(iso ?? '') > Date.parse(end ?? '');
    const movedWith = ({ batch: b, at }) => !!t?.moved_from && (b.archived ?? b.name ?? null) === (t.moved_from.batch ?? null) && !after(at, t.moved_from.at);
    const ours = (s) => !after(s.at, t?.archived_at) && ((s.batch.name ?? null) === (r.batch ?? null) || movedWith(s));
    const recorded = (records.get(r.key) ?? []).filter((s) => mine(s.at));
    const entrySession = t?.session_id ? [{ session: t.session_id, at: null }] : [];
    const starts = [
      ...recorded,
      ...entrySession,
      ...(t?.spawned_at ? [{ session: null, at: t.spawned_at }] : []),
    ].filter((s) => mine(s.at));
    const startOf = (l) => l.started_at ?? l.ended_at;
    const held = (lines.get(r.key) ?? []).filter((l) => mine(startOf(l)));
    const own = [...recorded.filter(ours), ...entrySession];
    const ownLine = (l) => !after(startOf(l), t?.archived_at) && own.some((s) => holdsStart(l, s));
    const firstKept = !t?.moved_from || !t.spawned_at || recorded.some((s) => ours(s) && Date.parse(s.at) <= Date.parse(t.spawned_at) + FIRST_START_MS);
    const c = ticketRunCost(held, { starts, runs: r.runs, calls: [...callsOf.get(r) ?? [], ...seatsOf.get(r.key) ?? []] });
    const whole = r.cost_complete === true && c.cost != null && firstKept && recorded.every(ours) && held.every(ownLine)
      && matchesLogs(held, batches.map((b) => b.state), r.key, { memo });
    return { ...r, log_cost: r.cost, log_cost_complete: r.cost_complete, cost: whole ? c.cost : null, cost_complete: whole, cost_by_stage: c.by_stage,
      // A ticket whose runs are not all read (a start with no line, a run with no dollars) has no quota reading:
      // its readings would be only the runs it has, read as the whole ticket's.
      points_by_stage: whole ? pointsByStage(held) : null };
  });
}

// The per-ticket rows the evaluation reads for one repo: every row admitted in the evidence window, its
// cost the usage ledger's, with red CI counted from one list of the repo's failed runs since the earliest
// admission among the tickets on an evaluated arm, and the text-model lever's tickets' hand edits. With `memo`
// (log-fingerprints.mjs journalMemo), a ticket's worker logs are read again only once they change.
export function repoRows({ slug, ghRepo, now, batches = allBatches(slug), gh = ghBounded, search, entries, calls, memo = null }) {
  const since = now - EVIDENCE_KEEP_DAYS * DAY_MS;
  const all = perTicket({ slug, batches, since, until: now, ci: false, repo: ghRepo, memo });
  // The rows name no branch or PR, so each is matched through its batch's queue.
  const tickets = new Map();
  const older = [];
  for (const b of batches) {
    try {
      const q = readQueue(b.queue);
      for (const t of Object.values(everyTicket(q))) {
        tickets.set(`${b.name ?? ''}|${t.key}`, t);
        const archived = archivedOf(q);
        const all = new Set([...admissionsOf(t), ...(Object.hasOwn(archived, t.key) ? admissionsOf(archived[t.key]) : [])]);
        for (const at of all) if (at !== t.added_at || Date.parse(at) < since) older.push({ key: t.key, batch: b.name ?? null, admitted_at: at });
      }
    } catch { /* no queue */ }
  }
  const ticketOf = (r) => tickets.get(`${r.batch ?? ''}|${r.key}`);
  const costed = withLedgerCost(all.rows, batches, ticketOf, { slug, older, entries, calls, memo });
  // Every log is read by now, so the store keeps this run's reads alone.
  memo?.save();
  const armed = costed.filter((r) => r.pin?.arms && Object.keys(r.pin.arms).length);
  if (!armed.length) return { rows: costed, batches };
  const rows = withHandEdits(costed, ticketOf, { slug, ghRepo, gh, search });
  const from = Math.min(...armed.map((r) => Date.parse(r.admitted_at)));
  const ci = failedRuns({ repo: ghRepo, since: from, gh, jobs: false });
  if (ci.unreadable) return { rows, batches };
  return {
    rows: rows.map((r) => {
      const branch = ticketOf(r)?.branch;
      return { ...r, ci_reds: branch ? ci.runs.filter((x) => x.branch === branch).length : 0 };
    }),
    batches,
  };
}

// Each of `arms`' quota use over `rows` (a worker lever's): the 7-day window points its merged tickets'
// worker starts saw used (workerPoints), per ticket, over the tickets with a reading for every such start.
//   -> { <arm>: { tickets, read, points } }, `points` null where no ticket has one
export function armQuota(rows, arms, lever) {
  return Object.fromEntries(arms.map((a) => {
    const rs = merged(rows).filter((r) => r.pin?.arms?.[lever] === a);
    const read = rs.map(workerPoints).filter(Number.isFinite);
    return [a, { tickets: rs.length, read: read.length, points: read.length ? Math.round((read.reduce((n, v) => n + v, 0) / read.length) * 100) / 100 : null }];
  }));
}
const quotaWords = (q) => Object.entries(q).map(([arm, n]) => `${arm} ${n.points == null ? 'unknown' : `${n.points} point(s) per merged ticket (${n.read} of ${n.tickets} read)`}`).join(', ');
// The mechanism a row was weighed on, and the least decrease an adopt needs.
const mechanismWords = (m) => (m?.metric ? `, weighed on ${m.metric}${m.min_benefit == null ? ' with no registered minimum' : `, minimum down ${Math.round(-m.min_benefit * 100)}%`}` : '');

// An eval row's acceptance on each arm (its guardrail's `tickets`), with what is pending and what failed.
function acceptanceWords(x) {
  const c = x.guardrails?.find((g) => g.name === 'acceptance')?.tickets;
  if (!c) return '';
  const arm = (a) => `${a.accepted} of ${a.accepted + a.not_accepted} (${a.pending} pending, ${a.failures} failed)`;
  return `; merged within ${ACCEPT_DAYS} days of admission: ${x.value ?? 'on'} ${arm(c.on)}, ${x.baseline ?? 'off'} ${arm(c.off)}`;
}
// One evaluated lever's printed line, from its row `x` in repo `name`: its decision and the mechanism it
// was weighed on, on each arm the share of its tickets with a complete cost and its acceptance, and for a worker lever each
// arm's quota use and its starts by what they are proven to have run on. Null for a lever with no ticket
// whose outcome is in.
export function leverLine(x, name) {
  const arms = Object.entries(x.cost_complete ?? {});
  if (!arms.length) return null;
  const shares = arms.map(([arm, c]) => `${arm} ${Math.round((100 * c.complete) / c.tickets)}% (${c.complete} of ${c.tickets})`);
  return `  ${x.lever} in ${name}: ${x.state}, ${x.decision} (${x.reason_code})${mechanismWords(x.mechanism)}; tickets with a complete cost: ${shares.join(', ')}${acceptanceWords(x)}`
    + `${x.arm_quota ? `; 7-day window points its worker starts saw used: ${quotaWords(x.arm_quota)}` : ''}${x.arm_proof ? `; starts on their arm's model: ${proofWords(x.arm_proof)}` : ''}`
    + `${x.launch_proof ? `; worker starts launched off their arm: ${mismatchWords(x.launch_proof)}` : ''}`;
}

// The printed line of what the control-plane calls about no one ticket cost in the 24 hours to `now`, from
// the ledger's call lines `calls` (readCallLog) over `repos` ([{ slug, name }]): no arm's cost holds them.
export function unattributedLine(calls, repos, now) {
  const day = calls.filter((c) => c.of_run == null && !c.ticket && Date.parse(c.at ?? '') > now - DAY_MS && Date.parse(c.at ?? '') <= now);
  const per = repos.map((r) => ({ name: r.name, calls: day.filter((c) => c.repo === r.slug) }));
  const all = per.flatMap((r) => r.calls);
  const usd = (cs) => `$${cs.reduce((n, c) => n + fin(c.usd), 0).toFixed(2)}`;
  const unknown = all.filter((c) => !Number.isFinite(c.usd)).length;
  return `  unattributed control-plane spend, in no arm, over the last 24 hours: ${usd(all)} over ${all.length} call(s) (${per.map((r) => `${r.name} ${usd(r.calls)}`).join(', ')})${unknown ? `, ${unknown} with no cost recorded` : ''}`;
}

const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const evaluateLock = (root) => join(leversDir(root), 'evaluate.lock.d');
const ranOn = (root, day) => readJsonl(pooledFile(root)).rows.some((p) => p.day === day);
// What an evaluation has read of repo `slug`'s worker logs, kept as it reads them. Under logs/, whose writes
// the Desk app's watcher leaves out (desk-ui-events.mjs counts).
const readsFile = (root, slug) => join(leversDir(root), 'logs', `evaluate-reads.${slug}.jsonl`);

// Whether evaluateDue would run now, read without taking its lock.
//   -> 'due' | 'not_due' | 'busy' | 'none'
export function evaluationState({ now = Date.now(), root = autopilotRoot(), configRoot = E.deskConfigRoot(), tz = localZone() } = {}) {
  if (!autoRepos(configRoot).length) return 'none';
  if (isHeld(evaluateLock(root))) return 'busy';
  return ranOn(root, dayOf(now, tz)) ? 'not_due' : 'due';
}

// The configured repos with a lever at `auto`, each with its levers row read.
function autoRepos(configRoot) {
  return E.configuredRepos(configRoot).map((c) => {
    let items = null;
    try { items = E.repoConfigValues(c.slug, 'levers', configRoot); } catch { /* read as off */ }
    // A lever whose trial names arms it does not have reads as off.
    const t = trialArms({ states: E.rowStates(items), trial: E.rowTrial(items), arms: E.rowArms(items) });
    let timeTest = 'current';
    try { timeTest = String(E.repoConfigValue(c.slug, 'lever-time-test', configRoot) ?? '').trim().toLowerCase() === 'balanced' ? 'balanced' : 'current'; } catch { /* read as current */ }
    return { ...c, states: t.states, trial: t.trial, arms: t.arms, timeTest };
  }).filter((c) => Object.values(c.states).includes('auto'));
}

// The evaluation, run in a process of its own that a pass starts (levers-evaluate-job.mjs): at most once a
// day across every repo on this computer, by whichever run takes the machine-wide lock first; one that finds
// it held, or today's run done, does nothing. One stopped part way leaves what it had read of the worker logs.
// `line` sums the run up; `detail`, on one that ran, is what prints under it: the decision line of each
// lever with missing outcomes, then the unattributed control-plane spend and the base-red repair spend.
//   -> { status: 'ran' | 'not_due' | 'busy' | 'none', line, detail? }
export function evaluateDue({ now = Date.now(), root = autopilotRoot(), configRoot = E.deskConfigRoot(), tz = localZone(), rowsFor = repoRows, calls = readCallLog() } = {}) {
  const repos = autoRepos(configRoot);
  if (!repos.length) return { status: 'none', line: null };
  const lock = evaluateLock(root);
  mkdirSync(leversDir(root), { recursive: true });
  if (tryLock(lock) !== true) return { status: 'busy', line: null };
  try {
    if (ranOn(root, dayOf(now, tz))) return { status: 'not_due', line: null };
    const full = repos.map((c) => {
      const state = join(root, c.slug);
      const { rows, batches } = rowsFor({ slug: c.slug, ghRepo: c.ghRepo, now, calls, memo: journalMemo(readsFile(root, c.slug)) });
      return { slug: c.slug, ghRepo: c.ghRepo ?? null, name: (c.ghRepo ?? c.slug).split('/').pop(), state, states: c.states, trial: c.trial, arms: c.arms, timeTest: c.timeTest, rows, batches };
    });
    const w = evaluate({ repos: full, now, tz, root });
    const changes = w.events.filter((e) => e.kind === 'transition').map((e) => `${e.lever} ${e.from} → ${e.to} in ${e.repo}`);
    return { status: 'ran', line: `levers evaluate: ${w.rows.length} lever row(s) across ${full.length} repo(s)${changes.length ? `; ${changes.join(', ')}` : '; no change'}`, detail: detailLines(w, full, unattributedLine(calls, full, now)) };
  } finally { unlock(lock); }
}
// What evaluateDue prints under its line for run `w` over `repos`, `unattributed` (unattributedLine) among it.
function detailLines(w, repos, unattributed) {
  const name = new Map(repos.map((r) => [r.slug, r.name]));
  const out = w.rows.filter((x) => x.missing_outcomes).map((x) => `  ${x.lever} in ${name.get(x.repo)}: ${x.decision} (${x.reason_code}): ${x.reason}`);
  out.push(...w.rows.map((x) => leverLine(x, name.get(x.repo))).filter(Boolean), unattributed);
  if (w.repairs.length) {
    const sum = (k) => w.repairs.reduce((n, r) => n + r[k], 0);
    const unknown = sum('unknown');
    out.push(`  base-red repair spend, in no lever's sample: $${sum('usd').toFixed(2)} over ${sum('tickets')} repair(s) (${w.repairs.map((r) => `${r.name} $${r.usd.toFixed(2)}`).join(', ')})${unknown ? `, ${unknown} with its cost not fully recorded` : ''}`);
  }
  return out;
}

// ---- the recount -------------------------------------------------------------------------------------------
// Each repo's latest evidence for every lever counted again, its tickets read through the fingerprint map
// the source checkout's history gives (lever-fp-history.mjs historyMap): a ticket whose recorded
// fingerprint is that of code whose own part is today's counts. Each lever's on and off counts before
// (as its evidence file recorded them) and after. A dry run writes nothing; otherwise the map is written,
// which every evaluation from then on reads, and each repo's lever log gets one `recount` event with its
// counts, and one needs_you event for each lever desk turned off whose counts changed, which the
// evaluation then holds until Ben keeps it off or tests it again. A lever on trial whose recount would
// leave under half the tickets its repo counted gets one too, naming the code files that changed since
// they ran (lever-fp-history.mjs changedCode), and the map keeps that lever's entries as they were until
// it is answered: `acceptReset` (--accept-reset) is the answer that writes them as counted.
//   -> { lines: [text], repos: [{ slug, name, counts: { <lever>: { before, after, state, changed? } }, events }], notes, file, held: [lever] }
export function recount({ repos, checkout, dryRun = true, root = autopilotRoot(), fingerprints = leverFingerprints().fp, registry = REGISTRY, now = Date.now(), history = historyMap, changed = changedCode, acceptReset = false }) {
  const opts = { repos, checkout, dryRun, root, fingerprints, registry, now, history, changed, acceptReset };
  if (dryRun) return recountUnder(opts);
  // A real run holds the daily evaluation's lock from its first read to its last write, so no evaluation
  // changes a lever's state or evidence under it, nor reads the map between its writes.
  const lock = evaluateLock(root);
  const got = tryLock(lock);
  if (got !== true) throw new Error(`an evaluation is running (pid ${got ?? '?'}): run the recount again once it finishes`);
  try { return recountUnder(opts); } finally { unlock(lock); }
}
// Whether a lever turned off in `state` is asked about: its counts changed, or those of the pool across
// repos it is weighed on (`c.pool`), which another repo's recounted tickets can change alone. A lever on
// trial is asked about when the recount leaves under half the tickets its own repo counted, unless the
// reset is accepted.
const moved = (b, a) => b.on !== a.on || b.off !== a.off;
const halved = (b, a) => (a.on + a.off) * 2 < b.on + b.off;
export const trialLoses = (state, c) => TESTING_STATES.includes(state) && halved(c.before, c.after);
const recountAsks = (state, c, acceptReset = false) => (OFF_STATES.includes(state) && (moved(c.before, c.after) || (!!c.pool && moved(c.pool.before, c.pool.after))))
  || (!acceptReset && trialLoses(state, c));
function recountUnder({ repos, checkout, dryRun, root, fingerprints, registry, now, history, changed, acceptReset }) {
  const { levers: map, notes } = history({ checkout, registry });
  const at = new Date(now).toISOString();
  const lines = notes.map((n) => `note: ${n}`);
  const out = [];
  // On and off counts as the evaluation that wrote the evidence split them, in the state it read them in.
  // A pin from when a model lever had two arms reads its `on` and `off` as the values they meant.
  const arms = (rows, lever, state) => {
    const off = offArm(registry[lever], state);
    const n = { on: 0, off: 0 };
    for (const x of rows) n[legacyModelValue(lever, x.pin?.arms?.[lever]) === off ? 'off' : 'on'] += 1;
    return n;
  };
  for (const r of repos) {
    const prior = readJsonl(evalsFile(r.state)).rows;
    let events = [];
    try { events = read(r.slug).events; } catch { /* no log: every lever reads as never trialled */ }
    const states = leverStatesIn(events, registry);
    const counts = {};
    for (const lever of Object.keys(registry)) {
      // A turned-off lever evaluations still read (reverted) is judged next on the arms of its state: a
      // revert during holdback wrote adopted and holdback evidence, but its next evaluation reads the
      // trial's on and off tickets, so those are the ones compared.
      const cur = states[lever]?.state ?? null;
      const next = OFF_STATES.includes(cur) && EVALUATED.includes(cur) ? armsOf(registry[lever], cur) : null;
      const readsNext = (x) => !next || String(armsOf(registry[lever], x.from ?? x.state)) === String(next);
      // The row that wrote the latest evidence: a lever not evaluated (frozen, say) carries its last
      // evidence forward on rows of its own (`evidence_from`), in a state that split none of it.
      const last = prior.filter((x) => x.lever === lever && x.evidence_file && !x.evidence_from && readsNext(x)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
      if (!last) continue;
      if (!fingerprints[lever]) { lines.push(`${r.name} ${lever}: not counted again, as its code installed now has no fingerprint`); continue; }
      // A trial's or a reverted lever's evidence holds the pooled rows of every repo it is weighed with.
      // Its open tickets are there for acceptance alone, so no count takes them.
      const all = readJsonl(join(r.state, last.evidence_file)).rows.filter((x) => !x.open && weighable(registry[lever])(x));
      const rows = all.filter((x) => (x.slug ?? r.slug) === r.slug);
      const splitIn = last.from ?? last.state;
      const split = (rs) => [arms(rs.filter((x) => !x.excluded), lever, splitIn), arms(rs.filter((x) => !excludedWhy(x, lever, fingerprints[lever] ?? null, map)), lever, splitIn)];
      const [before, after] = split(rows);
      const pool = all.length > rows.length ? (([b, a]) => ({ before: b, after: a }))(split(all)) : null;
      counts[lever] = { before, after, ...(pool ? { pool } : {}), state: states[lever]?.state ?? null };
      // A trial losing over half its tickets names the code that changed under the ones it loses.
      if (trialLoses(counts[lever].state, counts[lever])) {
        const lost = rows.filter((x) => !x.excluded && excludedWhy(x, lever, fingerprints[lever], map) === 'fp_reset');
        const fps = [...new Set(lost.flatMap((x) => rowFps(x, lever)).filter((f) => mapFp(map, lever, f) !== fingerprints[lever]))].sort();
        const found = fps.length ? changed({ checkout, lever, fps, registry }) : {};
        counts[lever].changed = {
          files: [...new Set(Object.values(found).filter(Boolean).flat())].sort(),
          unfound: fps.filter((f) => !found[f]), to: fingerprints[lever],
        };
      }
      const c = counts[lever];
      const why = !recountAsks(c.state, c, acceptReset) ? ''
        : OFF_STATES.includes(c.state) ? ` (${c.state}: not judged again, Ben decides)`
        : ` (trial: under half its tickets still count, as ${changedText(c.changed)}; ${dryRun ? 'the map would keep' : 'the map keeps'} its entries until Ben decides)`;
      const accepted = acceptReset && trialLoses(c.state, c) ? ` (trial: under half its tickets still count, as ${changedText(c.changed)}; reset accepted)` : '';
      lines.push(`${r.name} ${lever}: on ${before.on} → ${after.on}, off ${before.off} → ${after.off}${why}${accepted}`);
    }
    out.push({ slug: r.slug, name: r.name, counts, events: [] });
  }
  if (dryRun) return { lines: [...lines, 'dry run: nothing written'], repos: out, notes, file: null, held: [] };
  // Every repo's holds are in its log before the map is written, so no evaluation reads the map without
  // the holds it needs. Each hold is decided on the log as it reads under its own lock, so a lever a trip
  // turned off since is asked about too. A recount stopped part way leaves the map unwritten and is safe
  // to run again: a lever whose hold is already waiting gets no second one.
  const file = fpMapFile(root);
  // A lever on trial that would lose over half a repo's tickets keeps its map entries, asked or waiting.
  const held = new Set();
  for (const r of out) {
    if (!Object.keys(r.counts).length) continue;
    const written = appendWith(r.slug, () => {
      const events = read(r.slug).events;
      const states = leverStatesIn(events, registry);
      const cur = Object.entries(r.counts).map(([lever, c]) => [lever, { ...c, state: states[lever]?.state ?? null }]);
      if (!acceptReset) for (const [lever, c] of cur) if (trialLoses(c.state, c)) held.add(lever);
      const asks = cur.filter(([lever, c]) => recountAsks(c.state, c, acceptReset) && !recountWaiting(events, lever));
      const stamp = stampAfter(events, at);
      return [
        { kind: 'recount', actor: ACTOR, reason_code: 'recount', at: stamp, fp_map: file,
          counts: Object.fromEntries(Object.entries(r.counts).map(([l, c]) => [l, { before: c.before, after: c.after }])),
          ...(acceptReset ? { accept_reset: true } : {}),
          reason: `${Object.keys(r.counts).length} lever(s)' latest evidence counted again on the code each ticket ran on, read through ${file}${acceptReset ? ', its reset accepted' : ''}` },
        ...asks.map(([lever, c]) => (OFF_STATES.includes(c.state)
          ? { kind: 'needs_you', lever, actor: ACTOR, reason_code: 'recount_review', at: stamp, reason: recountText(lever, r.name, c, registry) }
          : { kind: 'needs_you', lever, actor: ACTOR, reason_code: 'recount_review', at: stamp, lever_state: c.state, before: c.before, after: c.after,
            ...(c.pool ? { pool: c.pool } : {}), changed_files: c.changed?.files ?? [], reason: trialRecountText(lever, r.name, c, registry) })),
      ];
    });
    r.events = written ?? [];
  }
  // The map as historyMap reads it, but for each held lever's entries as the last map had them.
  const last = readFpMap(root);
  const next = { ...map };
  for (const lever of held) { if (last[lever]) next[lever] = last[lever]; else delete next[lever]; }
  writeFpMap(next, { root, at });
  const kept = held.size ? ` (${[...held].sort().join(', ')} left as it was until Ben decides)` : '';
  return { lines: [...lines, `fingerprint map written: ${file}${kept}`, ...out.filter((r) => r.events.length).map((r) => `${r.name}: ${r.events.length} event(s) in its lever log`)], repos: out, notes, file, held: [...held].sort() };
}
// The pool clause of a recount's needs-you item: the counts of the repos the lever is weighed with, when
// the recount moved them.
const poolText = (c) => (c.pool && moved(c.pool.before, c.pool.after)
  ? ` (with the repos it is weighed with, ${c.pool.before.on} on and ${c.pool.before.off} off, now ${c.pool.after.on} and ${c.pool.after.off})` : '');
// The needs-you item for `lever` in repo `name`, turned off on `c.before` and recounted to `c.after`.
export function recountText(lever, name, c, registry = REGISTRY) {
  const keep = isValued(registry[lever]) ? registry[lever].baseline : 'off';
  return `${lever} was turned off in ${name} (${c.state}) on ${c.before.on} on and ${c.before.off} off tickets; counted again on the code each ran on, it has ${c.after.on} on and ${c.after.off} off${poolText(c)}. Keep it off (levers decide ${name} ${lever} ${keep}) or test it again (levers decide ${name} ${lever} trial)`;
}
// What changed under a trial's lost tickets (`changed`, the recount's): the code files git history names,
// and any of their fingerprints it could not place.
export function changedText(changed) {
  const files = changed?.files ?? [];
  const unfound = changed?.unfound ?? [];
  const named = files.length ? `${files.join(' and ')} changed since they ran` : '';
  const none = unfound.length ? `${files.length ? 'and ' : ''}${unfound.length === 1 ? 'fingerprint' : 'fingerprints'} ${unfound.join(', ')} ${unfound.length === 1 ? 'is' : 'are'} not any version of its code in the git history (today's is ${changed.to})` : '';
  return [named, none].filter(Boolean).join(', ') || 'its code fingerprint changed';
}
// The needs-you item for `lever` on trial in repo `name`, whose recount leaves under half its tickets.
export function trialRecountText(lever, name, c, registry = REGISTRY) {
  const keep = isValued(registry[lever]) ? registry[lever].baseline : 'off';
  return `The ${lever} trial in ${name} has ${c.before.on} on and ${c.before.off} off tickets; counted again on the code each ran on, it has ${c.after.on} on and ${c.after.off} off${poolText(c)}, as ${changedText(c.changed)}. `
    + `The fingerprint map keeps ${lever}'s entries as they were until you decide. Count it on today's code from now (node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset) or turn it off (levers decide ${name} ${lever} ${keep})`;
}

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  if (args[0] !== '--recount' || args.slice(1).some((a) => !['--dry-run', '--accept-reset'].includes(a))) { console.error('usage: levers-evaluate.mjs --recount [--dry-run] [--accept-reset]'); process.exit(2); }
  const checkout = readInstalled()?.from ?? null;
  if (!checkout) { console.error('levers-evaluate: no source checkout is recorded in installed.json, so the fingerprint history cannot be read; run install.sh'); process.exit(1); }
  try {
    const repos = E.configuredRepos(E.deskConfigRoot()).map((c) => ({ slug: c.slug, name: (c.ghRepo ?? c.slug).split('/').pop(), state: join(autopilotRoot(), c.slug) }));
    for (const l of recount({ repos, checkout, dryRun: args.includes('--dry-run'), acceptReset: args.includes('--accept-reset') }).lines) console.log(l);
  } catch (e) { console.error(`levers-evaluate: ${e.message}`); process.exit(1); }
}
