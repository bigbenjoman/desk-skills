#!/usr/bin/env node
// The Levers view model: one machine-wide file, ~/.desk-autopilot/levers/view.json, holding every
// figure the Levers page, the desk-q Levers line and the digest show, with the age of each input and
// the honesty rules already applied, so no renderer words a result on its own.
//
//   node levers-view.mjs build      writes view.json, one slice per page under view/ (levers-slices.mjs),
//                                   build.json and the Changes page's slices (view/changes-<n>.json),
//                                   and prints where; a build
//                                   another process is running is waited for first. One whose desk-q
//                                   line reads broken leaves an earlier build in place, records the
//                                   failure in build.json and exits 1
//                                   (`levers-view build` on PATH runs the same)
//   node levers-view.mjs render     writes the Levers pages (index.html, levers.html, lever-<name>.html,
//                                   trends.html and trends-<repo>.html, changes.html and changes-<n>.html)
//                                   from view.json beside it
//
// It only reads its sources: every configured repo's levers row (config §3b "Phase 0 levers"), and
// under ~/.desk-autopilot/<slug>/ its levers.jsonl, lever-evals.jsonl, audit.jsonl, levers-evidence/
// (the per-ticket outcome rows each evaluation used), the newest phase0-baseline-*.txt, and in the
// repo's state folder and each named batch's its supervisor.json, health.json and post-merge.jsonl;
// plus the machine-wide ~/.desk-autopilot/levers/pooled-evals.jsonl, the bench's results file
// (bench-results.jsonl in the desk usage dir, bench-report.mjs), each repo's change log
// (desk-changes.mjs: git on its primary checkout, its config backups), and its stuck intervals and every
// batch's passes.jsonl; and, for the trends, every repo's shipments (shipments.mjs: its queues and merge
// records, never lever evidence). A line that does not parse makes
// the panels that read its file `error`, naming the file and line, and the rest build. The files it
// writes as it builds are its own caches of each merged ticket's spend, levers/change-spend.json, and
// row, levers/measured-rows.json (spendMemo), so a build re-reads only the worker logs that changed.
//
// The honesty rules: no verdict below the minimum sample in the smaller arm; every effect carries its
// 90% interval and n; a point estimate is hidden below 10 per arm; a guardrail may read breached early
// but never ok early; cost is worded against its non-inferiority margin, and a saving is stated only
// for an adopted lever whose whole interval is under 1.00; unknown is null, never 0.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { HOME, BATCHES_DIR, codingPinOf, configuredRepos, deskConfigRoot, isNone, leverRow, localDay, parseLevers, parseWorkerLocation, repoConfigValue, repoConfigValues, repoDirs, rowArms, rowStates, rowTrial, shownNames, subscriptionsPath } from './desk-env.mjs';
import { changeLog, costRecorded } from './desk-changes.mjs';
import { newBuild } from './build-memo.mjs';
import { changesSlices } from './changes-slices.mjs';
import { DAY_MS, addDays, addMonths, keyMs, monthOf, weekStart } from './day-keys.mjs';
import { REGISTRY, DECISION_RULE, BALANCED_TIME, KEPT_STATES as KEPT, OFF_STATES, PAIR_CHOICES, TESTING_STATES, armOn, decideChoices, drawWords, evaluatedIn, heldValues, isValued, preconditions, LOCAL_SHARE_ONLY, reasonWording, repoValuesOf, stopsArms, trialArms, trialValues, unassignableText } from './lever-registry.mjs';
import { compareCost, leadOf, leversStart } from './before-levers.mjs';
import { parseBaseline, resultsPath } from './bench-report.mjs';
import { benchStanding, endpointGate, isEndpointModel, lineBaseline, readResults } from './bench-gate.mjs';
import { ageWords, dayLabel, isPageFile, renderPages } from './levers-page.mjs';
import { recordBroken } from './levers-refresh.mjs';
import { reworkSummary } from './rework.mjs';
import { withDirLock, writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';
import { isStateChange, spendsNeedsYou } from './lever-log.mjs';
import { ASKED_RUNNING, REVIEW_LEVER, TRIAGE_LEVER, armStops, codingWhy, harmHeld, laneStop, leverStatesIn, lightGate, pairAsked, pairTrial, qualityTrials } from './levers-auto.mjs';
import { workerEndpoint } from './worker-endpoint.mjs';
import * as MS from './merge-stages.mjs';
import * as RM from './review-misses.mjs';
import * as ST from './stuck-time.mjs';
import { allBatches, listBatches, repoTickets } from './batches.mjs';
import { answeredAsks } from './asks.mjs';
import { readAsks } from './ask-ledger.mjs';
import { fold } from './ticket-ledger.mjs';
import { matchSessions, readCallLog, readLines, readUsageLog } from './usage-ledger.mjs';
import { SPLIT_KINDS, addSplits } from './worker-cost.mjs';
import { holdFigures, repoIntervals } from './hold-hours.mjs';
import { idleFrom, idleWeeks } from './idle-hours.mjs';
import { repoStates, runningSince } from './pass-metrics.mjs';
import { BANDS, CALIBRATION_DAYS, NO_WEIGHTS, READING, bandTrend, localRequests, quotaFigures, requestsCachePath } from './quota-per-ticket.mjs';
import { weightsPath } from './usage-files.mjs';
import { claudeLogins } from './claude-logins.mjs';
import { loginAccount, readSubscriptions, repoSubscription } from './logins.mjs';
import { worktreeDirs } from './cache-report.mjs';
import { sizeOf } from './desk-q-eta.mjs';
import { ranInCloud } from './cloud-worker.mjs';
import { readQueue } from './batch-state.mjs';
import { everyTicket } from './queue-store.mjs';
import { logMemo } from './log-fingerprints.mjs';
import { CLOUD_USAGE_MISSING, EVIDENCE_KEEP_DAYS, cloudUsageMissing, excludedWhy, priorRevertsOf, repairSpend, revertTarget } from './levers-evaluate.mjs';
import { readEnded } from './cloud-worker.mjs';
import { inputsOf, leverTally, writeSlices } from './levers-slices.mjs';
import { ticketHours, ticketSig, ticketSpend, timeMissing } from './phase0-report.mjs';
import { mean, quantile } from './quantile.mjs';
import { isBaseRedRepair } from './queue-states.mjs';
import { shippedRows } from './shipments.mjs';
import { admissionWeeks, untiedRuns } from './admission-weeks.mjs';

export const VERSION = 1;
const HOUR_S = 3600;
// How old each input may be before the panels that read it show stale.
export const MAX_AGE_S = Object.freeze({ supervisor: 10 * 60, health: 20 * 60, evals: 26 * HOUR_S, pooled: 26 * HOUR_S, post_merge: 26 * HOUR_S });
// Below this many tickets per arm a point estimate is not shown, only its interval.
export const POINT_MIN_N = 10;
const WEEK_DAYS = 7;
// Events the change list shows: every automatic or manual change, not the per-ticket assignments.
const CHANGE_KINDS = Object.freeze(['transition', 'trip', 'ramp', 'override', 'freeze', 'thaw', 'row_change', 'fp_reset', 'evidence_incomplete', 'pair']);

export const autopilotRoot = () => join(HOME, '.desk-autopilot');
export const leversDir = (root = autopilotRoot()) => join(root, 'levers');

// ---- the honesty rules -----------------------------------------------------------------------------
const round = (v, dp) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);
const smallerArm = (n) => (n && Number.isFinite(n.on) && Number.isFinite(n.off) ? Math.min(n.on, n.off) : null);
const tooEarly = (n, minN) => (n == null ? `too early: sample not recorded, needs ${minN}` : `too early: ${n} of ${minN}`);

// A mechanism effect, lower being better: its interval and n always, a verdict only at the minimum
// sample, and its point estimate only from POINT_MIN_N per arm.
export function effectView(m, n, minN) {
  if (!m) return null;
  const lo = m.lo90 ?? null;
  const hi = m.hi90 ?? null;
  const out = {
    metric: m.metric ?? null, unit: m.unit ?? null, scope: m.scope ?? null, n, min_n: minN,
    est: n != null && n >= POINT_MIN_N ? m.est ?? null : null, lo90: lo, hi90: hi, min_benefit: m.min_benefit ?? null,
  };
  if (n == null || n < minN) return { ...out, verdict: null, label: tooEarly(n, minN) };
  if (lo == null || hi == null) return { ...out, verdict: null, label: 'no interval recorded' };
  if (lo <= 0 && hi >= 0) return { ...out, verdict: 'no_clear_effect', label: 'no clear effect yet' };
  if (lo > 0) return { ...out, verdict: 'worse', label: "can't rule out worse" };
  if (m.min_benefit != null && hi <= m.min_benefit) return { ...out, verdict: 'better', label: 'better by at least the minimum' };
  return { ...out, verdict: 'below_minimum', label: 'no clear effect yet' };
}

// The cost ratio on against off, worded against its margin; a saving in dollars per admitted ticket
// only for an adopted lever whose whole interval is under 1.00.
export function costView(c, n, minN, adopted = false) {
  if (!c) return null;
  const lo = c.lo90 ?? null;
  const hi = c.hi90 ?? null;
  const margin = c.margin ?? DECISION_RULE.cost_ratio_max;
  const out = { ratio: n != null && n >= POINT_MIN_N ? c.ratio ?? null : null, lo90: lo, hi90: hi, margin, scope: c.scope ?? null, n, min_n: minN,
    usd_per_admitted: c.usd_per_admitted ?? null, saving_usd: null };
  if (n == null || n < minN) return { ...out, verdict: null, label: tooEarly(n, minN) };
  if (lo == null || hi == null) return { ...out, verdict: null, label: 'no interval recorded' };
  const off = c.usd_per_admitted?.off;
  const saving = adopted && hi < 1 && Number.isFinite(off) ? { lo: round((1 - hi) * off, 2), hi: round((1 - lo) * off, 2) } : null;
  return hi < margin
    ? { ...out, verdict: 'not_worse', label: 'not worse than off', saving_usd: saving }
    : { ...out, verdict: 'cant_rule_out_worse', label: "can't rule out worse" };
}

// Time per ticket on against off: each side's median hours, and the ratio of the medians worded
// against its margin under the same minimum sample as cost. `n` is the smaller side of the tickets with
// a time, which can be fewer than the lever's.
export function timeView(t, minN) {
  if (!t) return null;
  const n = smallerArm(t.n);
  const lo = t.lo90 ?? null;
  const hi = t.hi90 ?? null;
  const margin = t.margin ?? DECISION_RULE.time_ratio_max;
  const out = { ratio: n != null && n >= POINT_MIN_N ? t.ratio ?? null : null, lo90: lo, hi90: hi, margin, scope: t.scope ?? null, n, min_n: minN,
    hours: t.hours ?? null, excluded: t.n?.excluded ?? null };
  if (n == null || n < minN) return { ...out, verdict: null, label: tooEarly(n, minN) };
  if (lo == null || hi == null) return { ...out, verdict: null, label: 'no interval recorded' };
  // An estimate on the balanced time test (levers-evaluate.mjs timeEstimate) is worded by its probability of being slower.
  if (t.test === 'balanced') {
    if (t.p_slower == null) return { ...out, verdict: null, label: 'no interval recorded' };
    return t.p_slower >= BALANCED_TIME.probability ? { ...out, verdict: 'likely_slower', label: `likely over ${Math.round((margin - 1) * 100)}% slower` } : { ...out, verdict: 'not_likely_slower', label: `not shown to be over ${Math.round((margin - 1) * 100)}% slower` };
  }
  return hi < margin ? { ...out, verdict: 'not_slower', label: 'no slower than off' } : { ...out, verdict: 'cant_rule_out_slower', label: "can't rule out slower" };
}

// A guardrail's status from its probability of being worse than its margin: breached may show before
// the minimum sample, because the revert rule fires early; ok and watching may not. One with no
// estimate but a probability, or recorded too early, has no figure yet: too early, never breached. One
// whose sequential test crossed its boundary is breached; one that does not apply to the lever, or a
// signal read by its sequential test alone (levers-evaluate.mjs), keeps the status it was written with.
export function guardrailStatus(g, n, minN) {
  // Acceptance has a sample of its own: the tickets old enough to be scored (levers-evaluate.mjs acceptanceCounts).
  if (g?.tickets) n = Math.min(...[g.tickets.on, g.tickets.off].map((a) => a.accepted + a.not_accepted));
  if (g?.sprt?.crossed) return 'breached';
  if (g?.status === 'not_applicable' || g?.kind === 'sequential') return g.status ?? 'no_data';
  if (g && g.est == null && (g.p_worse != null || g.status === 'too_early')) return 'too_early';
  if (!g || (g.p_worse == null && g.est == null)) return 'no_data';
  if (g.p_worse != null && g.p_worse >= DECISION_RULE.probability) return 'breached';
  if (n == null || n < minN) return 'too_early';
  if (g.p_worse == null) return 'no_data';
  return g.p_worse >= 0.5 ? 'watching' : 'ok';
}

const ageOf = (at, now) => (at == null ? null : Math.max(0, Math.round((now - Date.parse(at)) / 1000)));
const age = (at, now, max) => { const s = ageOf(at, now); return { as_of: at, age_s: s, words: ageWords(s), stale: s == null || s > max }; };

// ---- reading -----------------------------------------------------------------------------------------
const mtimeIso = (p) => { try { return statSync(p).mtime.toISOString(); } catch { return null; } };
const listDir = (p) => { try { return readdirSync(p).sort(); } catch { return []; } };

// A JSON-lines file: its rows, and the first line that does not parse as an object. A missing file is
// no rows and no error.
export function readJsonl(file) {
  let body;
  try { body = readFileSync(file, 'utf8'); } catch (e) { return { rows: [], error: e.code === 'ENOENT' ? null : { file, line: null, message: e.message }, missing: e.code === 'ENOENT' }; }
  const rows = [];
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let r;
    try { r = JSON.parse(lines[i]); } catch (e) { return { rows, error: { file, line: i + 1, message: e.message }, missing: false }; }
    if (!r || typeof r !== 'object' || Array.isArray(r)) return { rows, error: { file, line: i + 1, message: 'not a JSON object' }, missing: false };
    rows.push(r);
  }
  return { rows, error: null, missing: false };
}

// The repo's own state folder and each named batch's, archived ones aside.
const stateDirs = (state) => [state, ...listDir(join(state, BATCHES_DIR)).filter((n) => !n.startsWith('.')).map((n) => join(state, BATCHES_DIR, n))];

// The config line holding a repo's levers row, for the waiting-on-you item to point at.
function rowNumber(config) {
  try {
    const i = readFileSync(config, 'utf8').split('\n').findIndex((l) => /^\|\s*Phase 0 levers\s*\|/.test(l));
    return i >= 0 ? i + 1 : null;
  } catch { return null; }
}
export const rowLine = (config) => { const n = rowNumber(config); return n ? `${config}:${n}` : config; };

// How a repo's levers row reads, as desk-env's leverRow reads it: no row (not enrolled), `none` (off),
// `auto`, or levers pinned by hand. `invalid` is leverRow's message for a row desk reads as all off.
export function enrolment(items) {
  if (items == null) return { row: 'missing', auto: false, pinned: [], invalid: null };
  const { on, auto, invalid } = leverRow(items);
  return { row: auto ? 'auto' : on.length ? 'pinned' : 'none', auto, pinned: on, invalid };
}

// The Phase 0 baseline's per accepted ticket figures, its window and starts, from bench-report's
// parser of that report. -> { base, error }: a file that cannot be read or is not that report is an
// error naming it, never a missing baseline.
export function readBaseline(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); } catch (e) { return { base: null, error: { file, line: null, message: e.message } }; }
  const b = parseBaseline(text);
  if (b.why) return { base: null, error: { file, line: null, message: `not a Phase 0 baseline report: ${b.why}` } };
  return {
    base: {
      window: b.window, accepted: b.accepted, tickets_costed: b.perTicket?.over ?? null, starts: b.starts,
      cost: b.usdPerTicket, input_tokens: b.perTicket?.input ?? null, output_tokens: b.perTicket?.output ?? null,
      fix_tries: b.fixTries, denials: b.denials, time_hours: b.timeHours, time_why: b.timeWhy,
    },
    error: null,
  };
}

// The files the view reads: the machine's, then each repo's, by what each holds. readRepo and buildView
// read these and inputFiles fingerprints them, so an input is named in one place.
const machineFiles = (root) => ({ pooled: join(leversDir(root), 'pooled-evals.jsonl'), freeze: join(root, 'levers.freeze'), bench: resultsPath() });
function repoFiles(r, root) {
  const state = join(root, r.slug);
  const dirs = stateDirs(state);
  return {
    config: [r.config],
    log: [join(state, 'levers.jsonl')], evals: [join(state, 'lever-evals.jsonl')], audit: [join(state, 'audit.jsonl')],
    evidence: listDir(join(state, 'levers-evidence')).filter((f) => f.endsWith('.jsonl')).map((f) => join(state, 'levers-evidence', f)),
    baselines: listDir(state).filter((f) => /^phase0-baseline-.*\.txt$/.test(f)).map((f) => join(state, f)),
    postMerge: dirs.map((d) => join(d, 'post-merge.jsonl')),
    supervisor: dirs.map((d) => join(d, 'supervisor.json')),
    healths: dirs.map((d) => join(d, 'health.json')),
  };
}
// The repo files a refresh leaves out of its fingerprint: the view shows only when each was last
// written (supervisor.json's age, health.json's `at`), and a refresh rebuilds on age alone often
// enough to keep that current, where fingerprinting them would rebuild on every tick.
const AGE_ONLY = new Set(['supervisor', 'healths']);

// Everything one repo holds, read once.
// `r.name` is the repo's name as desk-q shows it (shownNames), which `levers` and `needs-you` take.
function readRepo(r, root) {
  const f = repoFiles(r, root);
  const { name } = r;
  // A malformed levers row is an error naming the config, never a missing row.
  let items = null;
  let configError = null;
  try { items = repoConfigValues(r.slug, 'levers', r.root); } catch (e) { configError = { file: r.config, line: rowNumber(r.config), message: e.message }; }
  const invalid = configError ? null : enrolment(items).invalid;
  if (invalid) configError = { file: r.config, line: rowNumber(r.config), message: invalid };
  const healths = f.healths.filter(existsSync).map((file) => {
    try { return { file, at: JSON.parse(readFileSync(file, 'utf8')).at ?? null, error: null }; } catch (e) { return { file, at: null, error: { file, line: null, message: e.message } }; }
  });
  return {
    slug: r.slug, name, config: r.config, items, configRead: { error: configError }, values: repoValuesOf(r.slug, r.root),
    enrol: configError ? { row: 'error', auto: false, pinned: [] } : enrolment(items),
    supervisor_at: f.supervisor.map(mtimeIso).filter(Boolean).sort().pop() ?? null, healths,
    log: readJsonl(f.log[0]), evals: readJsonl(f.evals[0]), audit: readJsonl(f.audit[0]),
    postMerge: f.postMerge.map(readJsonl), evidence: f.evidence.map((file) => ({ ...readJsonl(file), at: mtimeIso(file) })),
    baseline: f.baselines.at(-1) ?? null,
  };
}

// Every file whose contents the view's figures read, for a refresh to tell whether any changed.
export function inputFiles({ root = autopilotRoot(), configRoot = deskConfigRoot() } = {}) {
  return [...Object.values(machineFiles(root)), ...configuredRepos(configRoot).flatMap((r) => Object.entries(repoFiles(r, root))
    .filter(([k]) => !AGE_ONLY.has(k)).flatMap(([, files]) => files))];
}

// ---- dates, in the person's own time zone ---------------------------------------------------------------
const dayKey = localDay;

// ---- the per-ticket rows -----------------------------------------------------------------------------------
// Each evidence file is one lever's evaluation: its copy of a ticket carries that lever's own fields, the
// arm it drew (`on`, `arm`) and why that lever left it out (`excluded`, fp_reset when the lever's code
// changed). The fleet-wide figures want the ticket itself, so each ticket is one row: the copy from the
// newest evaluation (files ordered by when each was written and then by name), with those
// per-lever fields dropped and `excluded` only for a reason that holds for every lever (excludedWhy with
// no lever: a pin mismatch, an incomplete cost). `day` is the day it was admitted, `merged_day` the day it
// merged, in `tz`.
const LEVER_FIELDS = ['on', 'arm', 'excluded'];
// An evidence row with its worker logs' spend as its cost, as every figure here reads a ticket's spend. The evaluation weighs the usage ledger's in its place (levers-evaluate.mjs
// withLedgerCost); a row written before it did carries the logs' alone.
const logSpend = (r) => ('log_cost' in r ? { ...r, cost: r.log_cost, cost_complete: r.log_cost_complete } : r);
function ticketRows(repos, tz) {
  const files = repos.flatMap((r) => r.evidence.map((f) => ({ ...f, repo: r }))).sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || (a.file ?? '').localeCompare(b.file ?? ''));
  // Newest copy first, so each ticket's row is made once, from the copy that wins.
  const byTicket = new Map();
  for (const f of files.reverse()) for (let i = f.rows.length - 1; i >= 0; i--) {
    const row = logSpend(f.rows[i]);
    if (!row.key || !row.admitted_at || Number.isNaN(Date.parse(row.admitted_at))) continue;
    // An open ticket is in the evidence for acceptance alone, its spend so far no ticket's cost.
    if (row.open) continue;
    const k = `${row.slug ?? f.repo.slug}|${row.batch ?? ''}|${row.key}`;
    if (byTicket.has(k)) continue;
    byTicket.set(k, viewRow(Object.fromEntries(Object.entries(row).filter(([key]) => !LEVER_FIELDS.includes(key))), f.repo, tz));
  }
  return [...byTicket.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([, v]) => v);
}

// Repo `repo`'s name on a per-ticket row, and the days, in `tz`, it was admitted and merged.
const daysOf = (row, repo, tz) => ({
  slug: row.slug ?? repo.slug, repo: repo.name, day: dayKey(Date.parse(row.admitted_at), tz),
  merged_day: row.merged_at && !Number.isNaN(Date.parse(row.merged_at)) ? dayKey(Date.parse(row.merged_at), tz) : null,
});
// An evidence row of repo `repo` as the panels read it, with any ticket-wide reason that leaves it out.
function viewRow(row, repo, tz) {
  const why = excludedWhy(row, null, null);
  return { ...row, ...daysOf(row, repo, tz), ...(why ? { excluded: why } : {}) };
}

// A shipment's row (shipments.mjs) as the trends read it. It counts in every figure it recorded: `cost_why`
// and `tokens_why` say why one of those two leaves it out. No cloud session reports a cost, but one whose
// usage was captured has its tokens: the session's input with cache reads and writes, as a local run's input
// counts them, and its local runs'.
export const CLOUD_NO_COST = 'cloud_no_cost';
const NO_COST_RECORDED = 'cost_not_recorded';
function shipmentRow(row, repo, tz) {
  const s = row.tokens;
  const cloud = row.location === 'cloud';
  const why = cloudUsageMissing(row) ? CLOUD_USAGE_MISSING : cloud ? CLOUD_NO_COST : row.cost_complete !== true ? 'cost_incomplete' : costRecorded(row.cost) ? null : NO_COST_RECORDED;
  const input = why === CLOUD_NO_COST ? (Number.isFinite(row.input) ? row.input : 0) + s.input + (s.cache_read ?? 0) + (s.cache_write ?? 0) : row.input;
  return { ...row, ...daysOf(row, repo, tz), input, cost_why: why, tokens_why: why === CLOUD_NO_COST ? null : why };
}

// ---- the trend metrics ------------------------------------------------------------------------------------
const costed = (r) => !r.excluded && costRecorded(r.cost);
const usdMean = (rows) => mean(rows.filter(costed).map((r) => r.cost));
const sumOver = (rows, k) => rows.reduce((a, r) => a + r[k], 0);
// The day desk began to count a review's repairs and a conflict as fix tries of their own: a figure from before
// it counts fewer tries for the same work.
const TRIES_SPLIT_DAY = '2026-11-28';
// Each metric over the shipments: why a shipment is left out of it (`why`, null where it counts), the value
// of those it reads (`of`), and the field its days are keyed by. Each is keyed by the day its ticket merged:
// keyed by admission, a day's point would hold only the tickets quick enough to have merged so far, and read
// cheaper than it ends up.
export const METRICS = Object.freeze({
  cost: { title: 'Cost per ticket', unit: 'usd', keyed_by: 'merged_at', why: (r) => r.cost_why, of: (rs) => mean(rs.map((r) => r.cost)), base: (b) => b?.cost ?? null, basis: 'per accepted ticket' },
  tokens: { title: 'Tokens per ticket', unit: 'input tokens including cache reads', keyed_by: 'merged_at', why: (r) => r.tokens_why ?? (Number.isFinite(r.input) ? null : NO_COST_RECORDED), of: (rs) => mean(rs.map((r) => r.input)), base: (b) => b?.input_tokens ?? null, basis: 'per accepted ticket' },
  // The median, so one ticket parked for days cannot swamp it.
  time: {
    title: 'Time per ticket', unit: 'hours, first start to merge (median)', keyed_by: 'merged_at', why: timeMissing,
    of: (rs) => quantile(rs.map(ticketHours), 0.5), base: (b) => b?.time_hours ?? null, base_why: (b) => (b ? (b.time_hours == null ? b.time_why ?? null : null) : 'no Phase 0 baseline'), basis: 'per accepted ticket',
  },
  prompts: {
    title: 'Permission prompts per start', unit: 'denials per start', keyed_by: 'merged_at', why: (r) => (r.starts > 0 && Number.isFinite(r.denials) ? null : 'no_start'),
    of: (rs) => { const n = sumOver(rs, 'starts'); return n ? sumOver(rs, 'denials') / n : null; },
    base: (b) => (b?.denials != null && b?.starts ? b.denials / b.starts : null), basis: 'per start',
  },
  fixes: { title: 'Fix tries per ticket', unit: 'fix tries', keyed_by: 'merged_at', recounted: TRIES_SPLIT_DAY, why: (r) => (Number.isFinite(r.fix_tries) ? null : 'fix_tries_not_recorded'), of: (rs) => mean(rs.map((r) => r.fix_tries)), base: (b) => b?.fix_tries ?? null, basis: 'per accepted ticket' },
});
// Whether a reason leaves a ticket out though part of its figure was read, rather than none of it. Read as it
// is asked: desk-q's imports load this module before levers-evaluate.mjs has set its constants.
const partlyRead = (why) => ['cost_incomplete', CLOUD_USAGE_MISSING, CLOUD_NO_COST].includes(why);
const pct = (a, b) => (a == null || b == null || b === 0 ? null : round(((a - b) / b) * 100, 1));
const val = (v) => round(v, 4);

// Why a figure is null, in words: before desk's first recorded day, a period with no tickets, one
// whose merged tickets none recorded what the metric reads, or one whose merged tickets were all left
// out (an incomplete cost, say).
const noData = (first) => (first == null ? 'no data yet' : `no data before ${dayLabel(first)}`);
const NO_TICKETS = 'no tickets merged';
const NOT_RECORDED = 'tickets merged, none with this figure recorded';
const ALL_EXCLUDED = 'tickets merged, every one left out of the figures';
const NO_BASELINE = 'no baseline recorded';
const NO_ADMITTED = 'no tickets admitted';
const NO_ADMITTED_COST = 'tickets admitted, none with their cost recorded';
const ADMITTED_EXCLUDED = 'tickets admitted, every one with a cost left out of the figures';
// Why a percentage change of `a` (a point) against `b` (another) is null.
const pctWhy = (a, b) => (a.value == null ? a.reason : b.value == null ? b.reason : b.exact === 0 ? 'nothing to compare with: the earlier figure is 0' : null);

// The periods a metric's callouts cover, each a test of the day a ticket merged.
function periodsOf(today) {
  const yesterday = addDays(today, -1), thisWeek = weekStart(today), lastWeek = addDays(thisWeek, -WEEK_DAYS), month = monthOf(today);
  return { yesterday: (x) => x === yesterday, last_week: (x) => x >= lastWeek && x < thisWeek, mtd: (x) => monthOf(x) === month && x < today, to_date: (x) => x < today };
}

// One metric's 30 daily points ending yesterday, 6 weekly points ending last week, 12 monthly points
// ending this month, its baseline and its seven callouts, none of them against that baseline: these points
// are grouped by merge day, and only tickets followed for the same time are compared (before-levers.mjs). A
// point with no tickets, or before the first recorded day, is null with a `reason`; `reasons` says the same
// for each null callout. `excluded` is the tickets the metric left out, by reason; a metric with
// `base_why` says why its baseline is null, and one counted another way from a day on names it (`recounted`).
function trend(metric, rows, base, today, first, baseWhy = null) {
  const mine = rows.filter((r) => !metric.why(r));
  const at = (pred) => mine.filter((r) => pred(r.merged_day));
  const point = (pred, before) => {
    if (first == null || before < first) return { value: null, reason: noData(first) };
    const exact = metric.of(at(pred));
    const v = val(exact);
    if (v != null) return { value: v, exact };
    const there = rows.filter((r) => pred(r.merged_day));
    return { value: null, reason: !there.length ? NO_TICKETS : there.every((r) => partlyRead(metric.why(r))) ? ALL_EXCLUDED : NOT_RECORDED };
  };
  const yesterday = addDays(today, -1);
  const daily = Array.from({ length: 30 }, (_, i) => addDays(yesterday, i - 29)).map((d) => ({ date: d, ...point((x) => x === d, d) }));
  const thisWeek = weekStart(today);
  const weekly = Array.from({ length: 6 }, (_, i) => addDays(thisWeek, (i - 6) * WEEK_DAYS)).map((w) => ({ week: w, ...point((x) => x >= w && x < addDays(w, WEEK_DAYS), addDays(w, WEEK_DAYS - 1)) }));
  const month = monthOf(today);
  const monthly = Array.from({ length: 12 }, (_, i) => addMonths(month, i - 11)).map((m) => ({ month: m, ...point((x) => monthOf(x) === m && x < today, `${m}-31`) }));
  const toDate = first == null ? { value: null, reason: noData(first) } : point((x) => x < today, today);
  // Every percentage compares the `exact` figures, never the four-place ones shown: a small figure
  // (denials per start) rounded first would read a change as none, or no change as one.
  const baseline = base == null ? { value: null, reason: baseWhy ?? NO_BASELINE } : { value: val(base) };
  const counts = Object.fromEntries(Object.entries(periodsOf(today)).map(([k, pred]) => [k, at(pred).length]));
  const pts = {
    yesterday: daily.at(-1), dod_pct: [daily.at(-1), daily.at(-2)],
    last_week: weekly.at(-1), wow_pct: [weekly.at(-1), weekly.at(-2)],
    mtd: monthly.at(-1), mom_pct: [monthly.at(-1), monthly.at(-2)],
    to_date: toDate,
  };
  const callouts = Object.fromEntries(Object.entries(pts).map(([k, p]) => [k, Array.isArray(p) ? pct(p[0].exact, p[1].exact) : p.value]));
  const shown = ({ exact: _exact, ...p }) => p;
  const reasons = Object.fromEntries(Object.entries(pts).filter(([k]) => callouts[k] == null).map(([k, p]) => [k, Array.isArray(p) ? pctWhy(...p) : p.reason]));
  const left = rows.map(metric.why).filter(Boolean);
  const excluded = { total: left.length, of: rows.length, by_reason: Object.fromEntries([...new Set(left)].sort().map((k) => [k, left.filter((x) => x === k).length])) };
  return {
    title: metric.title, unit: metric.unit, first_recorded: first, keyed_by: metric.keyed_by, counts, excluded,
    baseline: {
      value: baseline.value, basis: metric.basis, ...(baseline.reason ? { reason: baseline.reason } : {}),
      ...(metric.base_why ? { why: base == null ? baseWhy : null } : {}),
    },
    ...(metric.recounted ? { recounted: metric.recounted } : {}),
    daily: daily.map(shown), weekly: weekly.map(shown), monthly: monthly.map(shown), callouts, reasons,
  };
}

// The cost metric `cost` (trend's) of `rows` split by token kind (worker-cost.mjs costSplit), for each period:
// every figure is per ticket with a cost, so the parts and `gap` add up to the period's cost. `gap` is what
// no part explains, above or below zero: unpriced tokens, a ticket whose tokens were not read (one not
// `covered`), or prices that differ from what was charged.
//   -> { <period>: { cost, reason?, parts: { <kind>: { usd, tokens } }, preflight_usd, no_lifetime, no_price: { tokens, models }, gap,
//        tickets: { merged, costed, covered } } }, `cost` alone null, with its `reason`, where the period has none
const SPLIT_PERIODS = Object.freeze(['last_week', 'mtd', 'to_date']);
function splitOf(rows, cost, today) {
  const periods = periodsOf(today);
  return Object.fromEntries(SPLIT_PERIODS.map((k) => {
    const merged = rows.filter((r) => periods[k](r.merged_day));
    const costedRows = merged.filter((r) => !METRICS.cost.why(r));
    const covered = costedRows.filter((r) => r.cost_split);
    const tickets = { merged: merged.length, costed: costedRows.length, covered: covered.length };
    if (cost.callouts[k] == null) return [k, { cost: null, reason: cost.reasons[k], tickets }];
    const sum = addSplits(covered.map((r) => r.cost_split));
    const per = (total, dp) => round(total / costedRows.length, dp);
    const parts = Object.fromEntries(SPLIT_KINDS.map((kind) => [kind, { usd: per(sum.usd[kind], 2), tokens: per(sum.tokens[kind], 0) }]));
    const usd = round(cost.callouts[k], 2);
    const preflight_usd = per(costedRows.reduce((n, r) => n + (r.preflight_cost ?? 0), 0), 2);
    return [k, { cost: usd, parts, preflight_usd, no_lifetime: per(sum.no_lifetime, 0),
      no_price: { tokens: per(sum.no_price.tokens, 0), models: sum.no_price.models },
      gap: round(usd - preflight_usd - Object.values(parts).reduce((n, p) => n + p.usd, 0), 2), tickets }];
  }));
}

// The trends of `shipped`, one repo's shipments or every repo's ([{ rows, admissions, gaps }], shipments.mjs
// shippedRows with each row as shipmentRow reads it): every metric against `baseline`, and what they count.
// A red base's repair is in no per-ticket figure, its spend told in `repairs` (levers-evaluate.mjs repairSpend).
//   -> { first_recorded, metrics, cost_split (splitOf's), coverage: { days, shipments, admissions, repairs, gaps } }
const ticketsOnly = (shipped) => shipped.flatMap((s) => s.rows).filter((r) => !r.base_red_repair);
function trendsOf(shipped, baseline, today) {
  const all = shipped.flatMap((s) => s.rows);
  const rows = ticketsOnly(shipped);
  const first = rows.map((r) => r.day).sort()[0] ?? null;
  const metrics = Object.fromEntries(Object.entries(METRICS).map(([k, m]) => [k, trend(m, rows, m.base(baseline), today, first, m.base_why?.(baseline) ?? null)]));
  return {
    first_recorded: first, metrics, cost_split: splitOf(rows, metrics.cost, today),
    coverage: { days: EVIDENCE_KEEP_DAYS, shipments: rows.length, admissions: shipped.reduce((n, s) => n + s.admissions, 0), repairs: repairSpend(all),
      gaps: shipped.flatMap((s) => s.gaps).sort((a, b) => (b.merged_at ?? '').localeCompare(a.merged_at ?? '')) },
  };
}

// ---- the build ---------------------------------------------------------------------------------------------
// What one evaluation row showed, with the honesty rules applied: its arms, mechanism effect, cost and
// each guardrail's status. A lever with more than two arms names its lead value and baseline as `arms`,
// the arms its `on` and `off` counts are of.
function evalEvidence(e, layerMin) {
  const minN = e.min_n ?? layerMin;
  const n = smallerArm(e.n);
  return {
    eval_id: e.eval_id ?? null, at: e.at ?? null, state: e.state ?? null,
    n: { on: e.n?.on ?? null, off: e.n?.off ?? null, smaller: n, min: minN, ...(e.value && e.baseline ? { arms: [e.value, e.baseline] } : {}) },
    effect: effectView(e.mechanism, n, minN), cost: costView(e.cost, n, minN, KEPT.includes(e.state)), time: timeView(e.time, minN),
    guardrails: (e.guardrails ?? []).map((g) => ({ ...g, status: guardrailStatus(g, n, minN) })),
  };
}

// What an evidence_incomplete event's `missing` (the outcome files levers-evaluate named, as absolute
// paths) says was not recorded, by ticket or file name: a ticket's runs file is there because one of its
// review rounds' findings were never recorded, a findings file because the ticket has none at all, and
// post-merge.jsonl because the watch has no scan, or its latest did not finish or ran before the merge.
// -> [{ what, tickets } | { what, files }], in that order, each present only when it has any.
const MISSING = Object.freeze([
  { re: /\/workers\/([^/]+)\.runs\.jsonl$/, what: 'a review round’s findings weren’t recorded' },
  { re: /\/workers\/([^/]+)\.findings\.jsonl$/, what: 'no review findings were recorded' },
  { re: /\/post-merge\.jsonl \(its latest scan is incomplete\)$/, what: 'the post-merge watch’s latest scan didn’t finish', file: true },
  { re: /\/post-merge\.jsonl \(its latest scan was before the merge\)$/, what: 'the post-merge watch hasn’t scanned since the merge', file: true },
  { re: /\/post-merge\.jsonl$/, what: 'the post-merge watch has no record', file: true },
]);
export function missingView(paths) {
  const groups = new Map();
  for (const p of paths) {
    const s = String(p);
    const kind = MISSING.find((k) => k.re.test(s));
    const what = kind?.what ?? 'other outcome files weren’t there';
    if (!groups.has(what)) groups.set(what, { file: !kind || kind.file, items: new Set() });
    groups.get(what).items.add(kind && !kind.file ? kind.re.exec(s)[1] : s.replace(/ \(.*\)$/, '').split('/').pop());
  }
  const order = [...MISSING.map((k) => k.what), 'other outcome files weren’t there'];
  return order.filter((w) => groups.has(w)).map((what) => {
    const g = groups.get(what);
    return { what, [g.file ? 'files' : 'tickets']: [...g.items].sort() };
  });
}

// The change events that are one fact recorded once per lever (incomplete evidence, a lever's code
// changing), for one repo on one day, as one event naming each lever. A merged event cites no one
// lever's evaluation, and its `missing` is every copy's. Decisions are never merged.
const PER_LEVER = Object.freeze(['evidence_incomplete', 'fp_reset']);
// A machine-wide change (a freeze, a thaw) is written to every repo's log, each copy with its own id
// and `repo: '*'`: it is one change, so one copy is kept.
function onceMachineWide(events) {
  const seen = new Set();
  return events.filter((e) => {
    if (e.repo !== '*') return true;
    const k = `${e.kind}|${e.at}|${e.reason_code}|${e.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
function mergePerLever(events, tz) {
  const out = [];
  const byKey = new Map();
  for (const e of [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!PER_LEVER.includes(e.kind)) { out.push(e); continue; }
    const k = `${e.repo}|${e.kind}|${e.reason_code}|${dayKey(Date.parse(e.at), tz)}`;
    const had = byKey.get(k);
    if (!had) { const first = { ...e, levers: e.lever ? [e.lever] : [] }; byKey.set(k, first); out.push(first); continue; }
    if (e.lever && !had.levers.includes(e.lever)) had.levers.push(e.lever);
    had.levers.sort();
    had.lever = had.levers.length === 1 ? had.levers[0] : null;
    if (had.levers.length > 1) Object.assign(had, { evidence: null, eval_id: null, evidence_file: null, reason: null });
    if (e.missing) {
      const merged = new Map((had.missing ?? []).map((g) => [g.what, g]));
      for (const g of e.missing) {
        const key = g.tickets ? 'tickets' : 'files';
        const into = merged.get(g.what) ?? { what: g.what, [key]: [] };
        into[key] = [...new Set([...into[key], ...g[key]])].sort();
        merged.set(g.what, into);
      }
      had.missing = [...merged.values()];
    }
  }
  return out;
}

// A trip's own-step error as levers-trips.mjs writes it: "<step> exited <n>", then anything after a colon.
const STEP_ERROR = /^(.+?) exited (\d+)(?::|$)/;

// What the person decides on lever needs-you item `e`, given the repo's log events `before` it and `all`
// of them: the lever's state change that raised it where that turned the lever off (with the step and
// exit of a failed own step), its evidence file relative to the repo's state folder `base`, how many
// times desk has turned the lever off there and whether one more would freeze it, the sample a new test
// starts towards, and each `levers decide` choice with its command. Empty for a lever the registry lacks.
function decisionView({ e, before, all, repo, base }) {
  // An item on an ended pair trial (levers-evaluate.mjs raisePairVoided) is decided on the pair's key. A
  // breach held for want of a bound, a hold for harm, or an audited P0 is asked while its trial runs, which
  // `levers decide` refuses: no choices.
  if (e.pair != null) {
    return { reason_code: e.reason_code ?? null, pair: e.pair, levers: e.levers ?? null, evidence: e.evidence_file ? { file: e.evidence_file, line: null } : null,
      choices: ASKED_RUNNING.includes(e.reason_code) ? [] : PAIR_CHOICES.map((choice) => ({ choice, command: `levers decide ${repo} ${e.pair} ${choice}` })) };
  }
  const reg = REGISTRY[e.lever];
  if (!reg) return {};
  const last = before.filter((x) => isStateChange(x, e.lever)).at(-1);
  const off = OFF_STATES.includes(last?.to) ? last : null;
  const step = off?.kind === 'trip' ? STEP_ERROR.exec(String(off.error ?? '')) : null;
  const file = e.evidence_file ?? off?.evidence_file ?? null;
  const reverts = priorRevertsOf(all, e.lever);
  return {
    reason_code: e.reason_code ?? null, ticket: e.ticket ?? off?.ticket ?? null,
    turned_off: off ? { at: off.at, to: off.to } : null,
    // A recount's question is about the evidence, not about the step that turned the lever off.
    step: step && e.reason_code !== 'recount_review' ? { step: step[1], exit: Number(step[2]) } : null,
    evidence: file ? { file: file.startsWith(base) ? file.slice(base.length) : file, line: e.evidence_line ?? off?.evidence_line ?? null } : null,
    reverts, freezes_next: revertTarget(reverts) === 'frozen',
    min: DECISION_RULE.min_per_arm[reg.layer] ?? null, baseline: isValued(reg) ? reg.baseline : null,
    choices: recountTrial(e)
      // A trial a recount left under half its tickets (levers-evaluate.mjs): count it on today's code, or
      // turn it off. Testing it again would leave the fingerprint map held.
      ? [{ choice: 'accept-reset', command: ACCEPT_RESET }, { choice: isValued(reg) ? reg.baseline : 'off', command: `levers decide ${repo} ${e.lever} ${isValued(reg) ? reg.baseline : 'off'}` }]
      // Every arm but the baseline stopped for harm: clear one of them, or turn the lever off.
      : e.reason_code === 'arms_all_stopped'
        ? [...(e.arms ?? []).map((arm) => ({ choice: `clear ${arm}`, command: `levers clear ${repo} ${e.lever} ${arm}` })), { choice: reg.baseline, command: `levers decide ${repo} ${e.lever} ${reg.baseline}` }]
        : decideChoices(e.lever).map((choice) => ({ choice, command: `levers decide ${repo} ${e.lever} ${choice}` })),
  };
}
const ACCEPT_RESET = 'node ~/.claude/desk/bin/levers-evaluate.mjs --recount --accept-reset';
const recountTrial = (e) => e.reason_code === 'recount_review' && TESTING_STATES.includes(e.lever_state);

// What the daily evaluation last found for the lever or pair that needs-you item `a` names in repo `r`, from
// the newest row that weighed it: { check: { at, decision, reason } }. A lever testing more than two arms adds
// `arms`, each arm's own newest result: { arm, baseline: true } for its baseline, else { arm, at, decision,
// reason }, `decision` `stopped` for one stopped for harm and null for one no evaluation has weighed.
function latestCheck(r, a, events) {
  const name = a.pair ?? a.lever;
  const rows = r.evals.rows.filter((e) => evaluatedIn([e], name) && !Number.isNaN(Date.parse(e.at))).sort((x, y) => Date.parse(x.at) - Date.parse(y.at)).reverse();
  const found = (e, d) => ({ at: e.at, decision: d.decision ?? null, reason: d.reason ?? reasonWording(d.reason_code) });
  const out = rows.length ? { check: found(rows[0], rows[0]) } : {};
  const reg = REGISTRY[name];
  const drawn = isValued(reg) ? trialValues(reg, trialArms({ arms: rowArms(r.items ?? []) }).arms[name]) : [];
  if (drawn.length <= 2) return out;
  const stops = stopsArms(reg) ? armStops(events, name, leverStatesIn(events)) : new Map();
  return { ...out, arms: drawn.map((arm) => {
    if (arm === reg.baseline) return { arm, baseline: true };
    const stop = stops.get(arm);
    const e = rows.find((x) => x.values?.[arm] && (!stop || x.eval_id === stop.eval_id));
    if (stop) return { arm, at: stop.at, decision: 'stopped', reason: e?.values[arm].reason ?? stop.reason ?? null };
    return { arm, ...(e ? found(e, e.values[arm]) : { at: null, decision: null, reason: null }) };
  }) };
}

// One card for each lever, or pair trial, a repo's open needs-you items `asks` (oldest first) name: its newest
// item, every choice any of them offers once, `since` its oldest was asked, `asks` each question newest first,
// and what `checked(item)` adds. An item naming neither (a log that cannot be read) is a card of its own.
function leverCards(asks, checked) {
  const by = new Map();
  for (const a of asks) {
    const k = a.pair ?? a.lever ?? a;
    by.set(k, [a, ...(by.get(k) ?? [])]);
  }
  return [...by.values()].map((open) => {
    const [a] = open;
    if (a.pair == null && a.lever == null) return a;
    return {
      ...a, since: open.at(-1).at, choices: [...new Map(open.flatMap((x) => x.choices ?? []).map((c) => [c.command, c])).values()],
      asks: open.map(({ at, reason_code, text, ticket, step, evidence }) => ({ at, reason_code, text, ticket, step, evidence })), ...checked(a),
    };
  });
}

// Each lever's latest state change in a repo's log `rows`: lever -> event.
function latestChanges(rows) {
  const out = new Map();
  for (const x of rows) {
    if (!isStateChange(x) || Number.isNaN(Date.parse(x.at))) continue;
    const had = out.get(x.lever);
    if (!had || Date.parse(had.at) <= Date.parse(x.at)) out.set(x.lever, x);
  }
  return out;
}

// What a lever does to repo `r`'s next tickets, read as the draw reads it (levers-auto.mjs draw): the levers
// row, the lever's preconditions, its state in the log, the freeze, any hold or arm stopped for harm, and the
// values no ticket here can run on. Never the latest evaluation's state, which is up to a day old and is not
// updated once the row names the lever. `gate(value)` is why no ticket on this computer can run a model
// (bench-gate.mjs), and `coding(value)` why this repo's coding subscription starts no worker on it, each or null.
//   -> { is: 'testing' | 'kept' | 'by_hand' | 'off' | 'error', why?, status?, value?, only?, at?, error? },
//   `status` a short word for an off that has one, `only` the tickets it reaches where not all, `at` when a
//   lever that was on or tested went off
function leverMode(lever, r, { frozen, gate, coding }) {
  const reg = REGISTRY[lever];
  const off = (why, more = {}) => ({ is: 'off', ...(why ? { why } : {}), ...more });
  if (r.configRead.error) return { is: 'error', error: r.configRead.error };
  const row = trialArms({ states: rowStates(r.items ?? []), trial: rowTrial(r.items ?? []), arms: rowArms(r.items ?? []) });
  if (row.refused[lever]) return off(row.refused[lever]);
  if (row.states[lever] === 'pinned') {
    if (isValued(reg) && !reg.row_value && !reg.row_set) return off('the levers row names it but can give it no value');
    return { is: 'by_hand', why: 'the levers row names it', ...(reg.row_value ? { value: reg.row_value } : {}) };
  }
  if (row.states[lever] !== 'auto') return off('the levers row does not name it');
  const pre = preconditions(lever, r.values);
  if (!pre.eligible) return off(pre.failed.map((p) => p.why).join('; '), { status: pre.failed.map((p) => p.status ?? p.why).join('; ') });
  if (r.log.error) return { is: 'error', error: r.log.error };
  const states = leverStatesIn(r.log.rows);
  const s = states[lever];
  // A lever whose arms share one model reaches only the sizes it is banded to (levers-auto.mjs sameModel).
  const only = [...pre.notes, ...(reg.same_model && reg.bands ? [`only tickets sized ${reg.bands.join(' or ')}`] : [])].join('; ');
  const on = (is, more = {}) => ({ is, ...more, ...(only ? { only } : {}) });
  const value = isValued(reg) && s.value ? { value: s.value } : {};
  const unfit = lightGate(gate, { slug: r.slug, events: r.log.rows, states: row.states, values: r.values, trial: row.trial, arms: row.arms });
  const gated = (v) => { const g = unfit(v); return g?.why ?? g; };
  const refused = value.value && armOn(reg, s.value) ? (KEPT.includes(s.state) && reg.model === 'worker' ? coding(s.value) : null) ?? gated(s.value) : null;
  if (refused) return off(`it is set to ${s.value}, which no ticket here can run on: ${refused}`, { status: `on ${reg.baseline}` });
  if (s.state === 'overridden') {
    if (lever === TRIAGE_LEVER && laneStop(r.log.rows, states)) return off(reasonWording('lane_differences'), { status: `on ${reg.baseline}` });
    if (s.value ? armOn(reg, s.value) : reg.row_set && s.legacy !== 'off') return on('by_hand', { why: 'it was set by hand', ...value });
    return off(s.value || s.legacy ? `it was set by hand${value.value ? ` to ${value.value}` : ''}` : 'it was set by hand with no value recorded', { at: s.at });
  }
  const held = harmHeld(r.log.rows, { key: lever }, states);
  const stopped = () => off('a check crossed its limit, so no new ticket gets it until you decide', { status: 'held for harm' });
  if (KEPT.includes(s.state)) return held ? stopped() : on('kept', value);
  if (TESTING_STATES.includes(s.state)) {
    if (drawWords(reg, { state: s.state, trial: row.trial })) return off(`its levers row does not name trial:${lever}`, { status: drawWords(reg, { state: s.state, trial: row.trial }) });
    if (frozen) return off('trials are frozen on this computer, so no new ticket draws it', { status: 'trials frozen' });
    if (held) return stopped();
    // No worker model lever is drawn while the review lever's trial is open.
    if (reg.model === 'worker' && qualityTrials({ slug: r.slug, events: r.log.rows, states: row.states, values: r.values, trial: row.trial, arms: row.arms }).some((t) => t.key === REVIEW_LEVER)) {
      return off(`no ticket draws it while the ${REVIEW_LEVER} trial is open`, { status: `waiting for ${REVIEW_LEVER}` });
    }
    if (isValued(reg)) {
      const stops = stopsArms(reg) ? armStops(r.log.rows, lever, states) : new Map();
      const why = (v) => (stops.has(v) ? `${v} is stopped for harm until you clear it` : (reg.model === 'worker' ? coding(v) : null) ?? gated(v));
      const whys = trialValues(reg, row.arms[lever]).filter((v) => v !== reg.baseline).map(why);
      if (whys.every(Boolean)) return off(`every ticket runs on ${reg.baseline}: ${[...new Set(whys)].join('; ')}`, { status: `on ${reg.baseline}` });
    }
    return on('testing');
  }
  return off(reasonWording(latestChanges(r.log.rows).get(lever)?.reason_code), s.at ? { at: s.at } : {});
}

const panel = (state, body = {}, errors = []) => ({ state: errors.length ? 'error' : state, ...(errors.length ? { errors } : {}), ...body });
const errs = (...reads) => reads.flat(Infinity).map((x) => x?.error).filter(Boolean);

// The view model for the inputs under `root` and the configs under `configRoot`, as of `now`.
// `changeLogs`, given, stands in for reading each repo's change log: (repo) -> { log, error }.
// `holdInputs`, given, stands in for what the hold-hours panel reads, { tickets(slug), lines }, and the usage
// ledger's lines, with its `calls` ([] unless given), wherever they are read; `quotaInputs`
// for what the quota panel reads (quotaPanel); `shippedInputs` for a repo's shipments: (repo) -> what
// shippedRows gives. It is one build (build-memo.mjs), so each logs folder is listed once, not once a ticket.
export const buildView = (opts = {}) => newBuild(() => viewOf(opts));
function viewOf({ root = autopilotRoot(), configRoot = deskConfigRoot(), now = Date.now(), tz = Intl.DateTimeFormat().resolvedOptions().timeZone, generatedAt = Date.now(), changeLogs = null, holdInputs = null, quotaInputs = null, shippedInputs = null } = {}) {
  const configured = configuredRepos(configRoot);
  const names = shownNames(configured.map((r) => r.slug));
  const repos = configured.map((r, i) => readRepo({ ...r, root: configRoot, name: names[i] }, root));
  const machine = machineFiles(root);
  const pooled = readJsonl(machine.pooled);
  const frozen = existsSync(machine.freeze);
  const today = dayKey(now, tz);
  const weekAgo = now - WEEK_DAYS * DAY_MS;

  const rows = ticketRows(repos, tz);
  const rowErrors = errs(repos.map((r) => r.evidence));

  // Baseline: the newest Phase 0 baseline file of any repo.
  const bfile = repos.map((r) => r.baseline && { file: r.baseline, repo: r.name }).filter(Boolean).sort((a, b) => (a.file.split('/').pop() < b.file.split('/').pop() ? 1 : -1))[0] ?? null;
  const baseRead = bfile ? readBaseline(bfile.file) : { base: null, error: null };
  const baseline = baseRead.base ? { ...baseRead.base, file: bfile.file, repo: bfile.repo, label: 'per accepted ticket' } : null;
  const configErrors = errs(repos.map((r) => r.configRead));

  // Each repo's latest evaluation row per lever.
  const latest = new Map();
  for (const r of repos) for (const e of r.evals.rows) {
    if (!e.lever || Number.isNaN(Date.parse(e.at))) continue;
    const k = `${r.slug}|${e.lever}`;
    if (!latest.has(k) || Date.parse(latest.get(k).at) <= Date.parse(e.at)) latest.set(k, e);
  }
  const evalAt = [...latest.values()].map((e) => e.at).sort().pop() ?? null;
  const pooledAt = pooled.rows.map((p) => p.at).filter((a) => !Number.isNaN(Date.parse(a))).sort().pop() ?? null;

  // The repos, each with its column's state.
  const repoView = repos.map((r) => {
    const sup = age(r.supervisor_at, now, MAX_AGE_S.supervisor);
    const reads = { missing: 'not enrolled', none: 'off', auto: 'auto', pinned: `pinned: ${r.enrol.pinned.join(', ')}`, error: 'levers row unreadable' }[r.enrol.row];
    const bad = errs(r.configRead, r.evals, r.log);
    return { slug: r.slug, name: r.name, config: r.config, row_at: rowLine(r.config), row: r.enrol.row, reads, pinned: r.enrol.pinned, column: bad.length ? 'error' : sup.stale ? 'stale' : 'ok', supervisor: sup, ...(bad.length ? { errors: bad } : {}) };
  });

  // P1 status strip.
  const healthErrors = repos.flatMap((r) => r.healths.map((h) => h.error).filter(Boolean));
  const health = repos.map((r) => ({ repo: r.name, ...age(r.healths.map((h) => h.at).filter(Boolean).sort().pop() ?? null, now, MAX_AGE_S.health) }));
  const evalAge = age(evalAt, now, MAX_AGE_S.evals);
  const controller = frozen ? 'frozen' : evalAt == null ? 'not running' : evalAge.stale ? 'stale' : 'running';
  const pinnedList = repos.flatMap((r) => r.enrol.pinned.map((lever) => ({ lever, repo: r.name })));
  const status = panel(repoView.some((c) => c.column === 'stale') || (evalAt && evalAge.stale) ? 'stale' : 'ok', {
    controller, repos: repos.length, on_auto: repos.filter((r) => r.enrol.auto).length, pinned: pinnedList,
    last_evaluation: evalAt, evaluation: evalAt ? evalAge : null, stale_repos: repoView.filter((c) => c.column === 'stale').map((c) => c.name), health,
    baseline: baseline ? { file: baseline.file, window: baseline.window, label: baseline.label } : null,
  }, [...healthErrors, ...configErrors, ...errs(baseRead)]);

  // P2 waiting on you: enrolment gaps, then a card for each lever with items raised since it last changed.
  const waitingItems = [];
  for (const r of repos) {
    if (r.enrol.row === 'missing') waitingItems.push({ kind: 'enrol', repo: r.name, text: `set \`auto\` in ${r.name}`, detail: 'no levers row', config: r.config });
    else if (r.enrol.row === 'none') waitingItems.push({ kind: 'enrol', repo: r.name, text: `set \`auto\` in ${r.name}`, detail: 'the levers row reads `none`', config: rowLine(r.config) });
  }
  const leverItems = [];
  for (const r of repos) {
    const evs = r.log.rows.filter((e) => !Number.isNaN(Date.parse(e.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let unassignable = false;
    const asks = [];
    let pt;
    const pairNow = () => (pt === undefined ? (pt = r.items ? pairTrial({ slug: r.slug, events: evs, states: rowStates(r.items), values: null }) : null) : pt);
    evs.forEach((e, i) => {
      if (e.kind !== 'needs_you') return;
      const spent = evs.slice(i + 1).some((x) => spendsNeedsYou(e, x));
      if (spent || (e.pair != null && !pairAsked(e, pairNow()))) return;
      asks.push({ kind: 'lever', repo: r.name, lever: e.lever ?? null, at: e.at, text: e.reason ?? null, command: `needs-you list ${r.name}`,
        ...decisionView({ e, before: evs.slice(0, i), all: evs, repo: r.name, base: `${join(root, r.slug)}/` }) });
      if (e.reason_code === 'state_unreadable') unassignable = true;
    });
    leverItems.push(...leverCards(asks, (a) => latestCheck(r, a, evs)));
    // A log that cannot be opened, or stops at a line that does not parse, also stops an auto repo's
    // tickets being assigned arms, and the item the assignment wrote is beyond what was read.
    if (r.enrol.auto && r.log.error && !unassignable) {
      const why = r.log.error.line == null ? `its lever log cannot be read (${r.log.error.message})` : `line ${r.log.error.line} of its lever log does not parse`;
      leverItems.push({ kind: 'lever', repo: r.name, lever: null, at: null, text: unassignableText(r.name, why), command: `needs-you list ${r.name}` });
    }
  }
  const waiting = panel(waitingItems.length || leverItems.length ? 'ok' : 'empty', { count: waitingItems.length + leverItems.length, items: [...leverItems, ...waitingItems] }, errs(repos.map((r) => r.log)));

  // P5 lever board. A trip newer than a lever's latest evaluation sets its cell's state, since the
  // evaluation's row still reads the state before it.
  const changesBy = new Map(repos.map((r) => [r.slug, latestChanges(r.log.rows)]));
  // A spent allowance passes, so it is no reason to call a lever off.
  const endpoint = endpointGate({ results: machine.bench, now, endpointWhy: (v) => workerEndpoint(v).why ?? null });
  const gate = (v) => { const g = endpoint(v); return g && g.kind !== 'allowance' ? g.why : null; };
  const codingOf = (r) => (v) => codingWhy(v, () => { const subs = readSubscriptions(subscriptionsPath()); return repoSubscription(subs, codingPinOf(null, subs, r.slug, configRoot)); });
  const cells = Object.keys(REGISTRY).map((lever) => {
    const reg = REGISTRY[lever];
    const min = DECISION_RULE.min_per_arm[reg.layer];
    // In an auto repo, the values the draw holds back until the lever has an evaluation on record
    // (levers-auto.mjs), and why, beside whatever the cell says.
    const withHeld = (r, cell) => {
      const h = r.enrol.auto && !r.evals.error && !r.enrol.pinned.includes(lever) && ['off', 'trial'].includes(cell.state) ? heldValues(reg, evaluatedIn(r.evals.rows, lever)) : null;
      return h ? { ...cell, held: { values: h.values, why: h.why.replace('this repo', r.name) } } : cell;
    };
    return {
      lever, layer: reg.layer,
      cells: repos.map((r) => ({ mode: leverMode(lever, r, { frozen, gate, coding: codingOf(r) }), ...withHeld(r, (() => {
        const col = repoView.find((c) => c.slug === r.slug);
        if (r.evals.error) return { repo: r.name, state: 'error', error: r.evals.error };
        const e = latest.get(`${r.slug}|${lever}`);
        // Only a lever with no evaluation reads its state from the levers row.
        if (!e && r.configRead.error) return { repo: r.name, state: 'error', error: r.configRead.error };
        // An auto repo whose config fails the lever's preconditions never draws it, though the daily
        // evaluation still writes it a row until it is kept: one line says why.
        const pre = !r.configRead.error && r.enrol.auto && !r.enrol.pinned.includes(lever) && !KEPT.includes(e?.state) ? preconditions(lever, r.values) : null;
        if (pre && !pre.eligible) {
          // A short status for the cell (needs ledger on), the rationale beside it.
          const why = pre.failed.map((p) => p.why).join('; ');
          const status = pre.failed.map((p) => p.status ?? p.why).join('; ');
          return { repo: r.name, state: 'ineligible', status, why, note: `not tested in ${r.name}: ${why}`, stale: col.column === 'stale' };
        }
        // Eligible only for the tickets a local share keeps on this computer.
        const shareOnly = !r.configRead.error && r.values && preconditions(lever, r.values).notes.length ? { share_only: LOCAL_SHARE_ONLY } : {};
        // Left to auto and named by no `trial:`, a quality-risk lever on trial draws no ticket: the cell
        // keeps any figures, its state `eligible`.
        const last = changesBy.get(r.slug).get(lever);
        const tripped = e && last?.kind === 'trip' && Date.parse(last.at) > Date.parse(e.at) ? last : null;
        const onTrial = tripped ? tripped.to : e ? e.state ?? null : leverStatesIn(r.log.rows)[lever].state;
        const words = !r.configRead.error && r.enrol.auto && !r.enrol.pinned.includes(lever) ? drawWords(reg, { state: onTrial, trial: rowTrial(r.items) }) : null;
        const eligible = words ? { state: 'eligible', status: words, note: `${words} in ${r.name}: its levers row does not name trial:${lever}` } : {};
        if (!e) {
          if (words) return { repo: r.name, ...eligible, stale: col.column === 'stale', ...shareOnly };
          if (r.enrol.pinned.includes(lever)) return { repo: r.name, state: 'pinned', note: 'pinned by hand: before/after only, not a trial', stale: col.column === 'stale' };
          return { repo: r.name, state: r.enrol.auto ? 'off' : 'not_enrolled', stale: col.column === 'stale', ...shareOnly };
        }
        const minN = e.min_n ?? min;
        const n = smallerArm(e.n);
        const { effect, cost, time, guardrails } = evalEvidence(e, min);
        const chip = {};
        for (const g of guardrails) chip[g.status] = (chip[g.status] ?? 0) + 1;
        const state = words ? eligible.state : onTrial;
        // Both arms are past the minimum and the evaluation that weighed them kept testing: held, and why. A row
        // that weighed nothing carries an earlier sample, so it held nothing.
        const hold = TESTING_STATES.includes(state) && n != null && n >= minN && e.decision === 'hold' && evaluatedIn([e], lever) ? { hold: { reason: e.reason ?? reasonWording(e.reason_code) } } : {};
        // The time it went off is its latest change into an off state, never the evaluation that read it later.
        // An undo that restored an off state carries the time that state began (leverStatesIn reads it the same way).
        const offAt = OFF_STATES.includes(state) && OFF_STATES.includes(last?.to) ? (last.kind === 'override' && last.restores?.at) || last.at : null;
        return {
          repo: r.name, ...eligible, state, ...(offAt ? { turned_off_at: offAt } : {}), as_of: e.at, stale: col.column === 'stale' || age(e.at, now, MAX_AGE_S.evals).stale,
          arm_share_7d: e.arm_share_7d ?? null,
          sample: { n, min: minN, max: e.max_n ?? DECISION_RULE.max_per_arm, on: e.n?.on ?? null, off: e.n?.off ?? null, pooled_on: e.n?.pooled_on ?? null, pooled_off: e.n?.pooled_off ?? null },
          effect, cost, time,
          guardrails, guardrail_chip: chip, decision: e.decision ?? null, reason_code: e.reason_code ?? null, reason: reasonWording(e.reason_code), ...hold, next: e.next ?? null, ...shareOnly,
        };
      })()) })),
    };
  });
  const boardErrors = errs(repos.map((r) => r.evals), pooled, repos.map((r) => r.configRead));
  const boardAge = evalAt ? evalAge : null;
  const pooledAge = pooledAt ? age(pooledAt, now, MAX_AGE_S.pooled) : null;
  const board = panel(!evalAt ? 'empty' : evalAge.stale || pooledAge?.stale ? 'stale' : 'ok', { age: boardAge, pooled_age: pooledAge, levers: cells }, boardErrors);

  // P4 guardrails, per repo and lever.
  const guardRows = cells.flatMap((l) => l.cells.filter((c) => c.guardrails).flatMap((c) => c.guardrails.map((g) => ({ repo: c.repo, lever: l.lever, ...g }))));
  const scans = repos.map((r) => ({ repo: r.name, at: r.postMerge.flatMap((p) => p.rows).filter((x) => x.kind === 'scan').map((x) => x.at).sort().pop() ?? null }));
  const scanStale = scans.filter((s) => s.at && age(s.at, now, MAX_AGE_S.post_merge).stale).map((s) => s.repo);
  // Each repo's rework share over its tickets admitted this week, aged by its newest evidence file.
  const rework = repos.map((r) => {
    const mine = rows.filter((x) => x.slug === r.slug && Date.parse(x.admitted_at) >= weekAgo && Date.parse(x.admitted_at) < now);
    const s = reworkSummary(mine);
    const usdOf = (m) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, round(v, 2)]));
    return {
      repo: r.name, admitted: mine.length, known: s.known, unknown: s.unknown.length,
      share: round(s.share, 4), rework_usd: s.known ? round(s.rework_cost, 2) : null, usd: s.known ? round(s.cost, 2) : null,
      by_cause: Object.fromEntries(Object.entries(s.by_cause).map(([c, v]) => [c, { usd: round(v.cost, 2), share: round(v.share, 4) }])),
      by_class: usdOf(s.by_class), age: age(r.evidence.map((f) => f.at).filter(Boolean).sort().pop() ?? null, now, MAX_AGE_S.evals),
    };
  });
  const reworkStale = rework.some((x) => x.admitted && x.age.stale);
  const guardStale = (guardRows.length && (scanStale.length || evalAge.stale)) || reworkStale;
  const guardrails = panel(!guardRows.length && !rework.some((x) => x.admitted) ? 'empty' : guardStale ? 'stale' : 'ok',
    { rows: guardRows, post_merge: scans.map((s) => ({ repo: s.repo, ...age(s.at, now, MAX_AGE_S.post_merge) })), rework },
    errs(repos.map((r) => r.evals), repos.map((r) => r.postMerge), rowErrors.map((error) => ({ error }))));

  // P6 the changes: this week's, and every one, each with the evaluation it cites.
  const evalById = new Map();
  for (const r of repos) for (const e of r.evals.rows) if (e.eval_id) evalById.set(`${r.slug}|${e.eval_id}`, e);
  const changesRaw = repos.flatMap((r) => r.log.rows.filter((e) => CHANGE_KINDS.includes(e.kind) && !Number.isNaN(Date.parse(e.at))).map((e) => {
    const ev = e.eval_id ? evalById.get(`${r.slug}|${e.eval_id}`) : null;
    return {
      at: e.at, repo: e.repo === '*' ? '*' : r.name, lever: e.lever ?? e.pair ?? null, kind: e.kind, from: e.from ?? e.before ?? null, to: e.to ?? e.after ?? null, actor: e.actor ?? null,
      reason_code: e.reason_code ?? null, wording: reasonWording(e.reason_code), reason: e.reason ?? null, ticket: e.ticket ?? null,
      eval_id: e.eval_id ?? null, evidence_file: e.evidence_file ?? null, decision_id: e.decision_id ?? null, desk_commit_range: e.desk_commit_range ?? null,
      evidence: ev ? evalEvidence(ev, DECISION_RULE.min_per_arm[REGISTRY[ev.lever]?.layer] ?? null) : null,
      ...(Array.isArray(e.missing) ? { missing: missingView(e.missing) } : {}),
      // A pair trial's change names both its levers, so each lever's own history shows it.
      ...(e.pair && Array.isArray(e.levers) ? { levers: [...e.levers].sort() } : {}),
    };
  }));
  const changesAll = mergePerLever(onceMachineWide(changesRaw), tz).sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.repo < b.repo ? -1 : 1));
  const week = changesAll.filter((e) => Date.parse(e.at) >= weekAgo);
  const changes = panel(week.length ? 'ok' : 'empty', { events: week, all: changesAll }, errs(repos.map((r) => r.log)));

  // P7 experiment overhead.
  const audits = repos.flatMap((r) => r.audit.rows.filter((a) => Date.parse(a.at) >= weekAgo).map((a) => ({ ...a, repo: r.name })));
  const deferred = repos.flatMap((r) => r.log.rows.filter((e) => e.kind === 'audit_deferred' && Date.parse(e.at) >= weekAgo));
  const byReason = {};
  for (const d of deferred) byReason[d.reason_code ?? 'unknown'] = (byReason[d.reason_code ?? 'unknown'] ?? 0) + 1;
  const quality = [...latest.values()].filter((e) => REGISTRY[e.lever]?.layer === 'quality-risk' && Number.isFinite(e.arm_share_7d));
  const overhead = panel(audits.length || deferred.length || quality.length ? 'ok' : 'empty', {
    audits: audits.length, audit_usd: audits.length && audits.every((a) => Number.isFinite(a.usd)) ? round(audits.reduce((n, a) => n + a.usd, 0), 2) : null,
    deferred: deferred.length, deferred_by_reason: byReason,
    quality_risk_share: quality.length ? Math.max(...quality.map((e) => e.arm_share_7d)) : null,
    quality_risk_cap: Object.values(REGISTRY).find((reg) => reg.layer === 'quality-risk')?.ramp?.cap ?? null,
  }, errs(repos.map((r) => r.audit), repos.map((r) => r.log), repos.map((r) => r.evals)));

  // P8 data quality.
  // Ticket-wide reasons only: a lever's own (fp_reset) is that lever's evaluation's, on its row.
  const excluded = { cost_incomplete: 0, pin_mismatch: 0, [CLOUD_USAGE_MISSING]: 0, other: 0 };
  for (const r of rows) if (r.excluded) excluded[Object.hasOwn(excluded, r.excluded) ? r.excluded : 'other'] += 1;
  const starts = rows.flatMap((r) => r.start_records ?? []);
  const dataQuality = panel(rows.length ? 'ok' : 'empty', {
    tickets: rows.length, excluded, excluded_total: Object.values(excluded).reduce((n, v) => n + v, 0),
    starts: starts.length, starts_with_claude_version: starts.filter((s) => s.claude_version).length,
    desk_commits: [...new Set(starts.map((s) => s.desk_commit).filter(Boolean))].sort(),
    cloud_capture: cloudCapture(configured, root, weekAgo, now),
  }, rowErrors);

  // P3 cost per admitted ticket.
  const window = (from, to) => rows.filter((r) => Date.parse(r.admitted_at) >= from && Date.parse(r.admitted_at) < to);
  // A period's tickets admitted and their mean cost, or null with the reason: none admitted, none with
  // a cost, or every one with a cost left out (a pin mismatch, say).
  const perAdmitted = (rs) => {
    const usd = round(usdMean(rs), 2);
    const why = !rs.length ? NO_ADMITTED : rs.some((r) => costRecorded(r.cost)) ? ADMITTED_EXCLUDED : NO_ADMITTED_COST;
    return { admitted: rs.length, usd_per_admitted: usd, ...(usd == null ? { reasons: { usd_per_admitted: why } } : {}) };
  };
  const thisWeek = window(weekAgo, now);
  const perRepo = repos.map((r) => {
    const mine = thisWeek.filter((x) => x.slug === r.slug);
    const { admitted, ...usd } = perAdmitted(mine);
    return { repo: r.name, admitted, merged: mine.filter((x) => x.merged_at).length, ...usd, cost_incomplete: mine.filter((x) => x.excluded === 'cost_incomplete').length };
  });
  const savings = cells.flatMap((l) => l.cells.filter((c) => c.cost?.saving_usd).map((c) => ({ lever: l.lever, repo: c.repo, ...c.cost.saving_usd })));
  const cost = panel(thisWeek.length ? 'ok' : 'empty', {
    this_week: perAdmitted(thisWeek),
    weeks_before: [1, 2, 3, 4].map((k) => perAdmitted(window(weekAgo - k * WEEK_DAYS * DAY_MS, weekAgo - (k - 1) * WEEK_DAYS * DAY_MS))),
    baseline: baseline ? { usd: baseline.cost, input_tokens: baseline.input_tokens, output_tokens: baseline.output_tokens, tickets: baseline.tickets_costed, window: baseline.window, label: baseline.label, file: baseline.file } : null,
    ...(baseline ? {} : { reasons: { baseline: NO_BASELINE } }),
    per_repo: perRepo, savings,
  }, [...rowErrors, ...errs(repos.map((r) => r.evals), baseRead)]);

  // Trends: every repo's shipments, whatever its levers row, and each repo's alone against its own baseline.
  // With no repo on auto, `measured` says the figures are no trial, with any lever pinned by hand on for all.
  const shipErrors = [];
  const shipMemo = shippedInputs ? null : spendMemo(join(leversDir(root), MEASURED_FILE));
  const shippedOf = shippedInputs ?? ((r) => shippedRows(r.slug, allBatches(r.slug), now, shipMemo));
  const ledgerLines = holdInputs?.lines ?? (() => { try { return readLines(readUsageLog()); } catch { return []; } })();
  const ledgerCalls = holdInputs ? holdInputs.calls ?? [] : (() => { try { return readCallLog(); } catch { return []; } })();
  const shipped = repos.map((r) => {
    let got = { rows: [], admissions: 0, admitted: [], gaps: [], errors: [] };
    try { got = shippedOf(r); } catch (e) { shipErrors.push({ file: join(root, r.slug), line: null, message: e.message }); }
    shipErrors.push(...(got.errors ?? []));
    const rowsOf = got.rows.map((row) => shipmentRow(row, r, tz));
    const compared = compareCost({ admitted: got.admitted ?? [], rows: rowsOf, start: leversStart(r.log.rows), now, tz, seed: r.slug });
    // With a queue unread, a session whose ticket is not held may be that queue's.
    const tickets = got.tickets && !got.errors?.length ? new Set(got.tickets) : null;
    return { rows: rowsOf, admissions: got.admissions, gaps: got.gaps.map((g) => ({ repo: r.name, ...g })), compared: compared && { repo: r.name, ...compared },
      followed: got.followed ?? [], untied: untiedRuns(r.slug, { tickets, lines: ledgerLines, calls: ledgerCalls }) };
  });
  shipMemo?.save();
  const callsFrom = ledgerCalls.map((c) => c.at).filter((at) => Number.isFinite(Date.parse(at))).sort()[0] ?? null;
  // What each week's admissions cost, merged or not, of `list`, one repo's or every repo's (admission-weeks.mjs).
  const weeksOf = (list) => {
    const followed = list.flatMap((s) => s.followed);
    const first = [...ticketsOnly(list).map((r) => r.day), ...followed.map((r) => dayKey(Date.parse(r.at), tz))].sort()[0] ?? null;
    return admissionWeeks({ followed, untied: list.flatMap((s) => s.untied), first, callsFrom, now, tz });
  };
  const every = { ...trendsOf(shipped, baseline, today), admitted_weeks: weeksOf(shipped) };
  // Each repo whose levers have started, its cost since against before (before-levers.mjs).
  const compared = shipped.map((s) => s.compared).filter(Boolean);
  const byRepo = repos.map((r, i) => {
    const own = !r.baseline ? { base: null, error: null } : r.baseline === bfile?.file ? baseRead : readBaseline(r.baseline);
    if (own.error && own !== baseRead) shipErrors.push(own.error);
    return { repo: r.name, ...trendsOf([shipped[i]], own.base, today), admitted_weeks: weeksOf([shipped[i]]) };
  });
  // Data quality again: the merged tickets' sessions in the worker logs against the usage ledger's.
  const sessions = { all: matchSessions(ticketsOnly(shipped), ledgerLines), by_repo: Object.fromEntries(repos.map((r, i) => [r.name, matchSessions(ticketsOnly([shipped[i]]), ledgerLines)])) };
  const measured = repos.length && !repos.some((r) => r.enrol.auto) ? { days: EVIDENCE_KEEP_DAYS, pinned: pinnedList } : null;
  const trends = panel(every.coverage.shipments ? 'ok' : 'empty', { ...every, compared, by_repo: byRepo, ...(measured ? { measured } : {}) }, [...errs(baseRead), ...shipErrors]);

  // The desk-q line.
  const tally = leverTally(repoView, cells);
  const evalCells = tally.cells;
  const testing = new Set(tally.testing);
  const kept = new Set(tally.kept);
  const early = tally.ranked.at(-1) ?? null;
  const lineErrors = errs(repos.map((r) => r.evals), repos.map((r) => r.log), repos.map((r) => r.configRead), baseRead, rowErrors.map((error) => ({ error })));
  const common = { on_auto: status.on_auto, repos: repos.length, pinned: pinnedList };
  // The line's comparison, and whether to name its repo: not where that is the only one on auto, whose counts
  // the rest of the line gives.
  const lead = leadOf(compared);
  const headline = { compared: lead, compared_named: !!lead && !(status.on_auto === 1 && repos.find((r) => r.name === lead.repo).enrol.auto) };
  const figures = { ...headline, kept: kept.size, testing: testing.size, needs_you: leverItems.length };
  let line;
  if (lineErrors.length) line = { state: 'broken', error: lineErrors[0], ...common };
  else if (!testing.size && !kept.size) line = { state: 'today', ...common, needs_you: leverItems.length };
  else if (leverItems.length) line = { state: 'needs_you', ...common, ...figures };
  else if (!kept.size && evalCells.every((c) => !TESTING_STATES.includes(c.state) || c.sample.n == null || c.sample.n < c.sample.min)) {
    line = { state: 'early', ...common, ...headline, testing: testing.size, smaller_arm: early ? { n: early.sample.n, min: early.sample.min } : null };
  } else line = { state: 'working', ...common, ...figures };

  const memo = changeLogs ? null : spendMemo(join(leversDir(root), SPEND_FILE));
  const changeLogView = changeLogPanel(repos, changeLogs ?? ((r) => readChangeLog(r, configRoot, now, tz, memo)), tz);
  memo?.save();
  return {
    v: VERSION, generated_at: new Date(generatedAt).toISOString(), tz,
    repos: repoView, baseline,
    panels: { status, waiting, cost, guardrails, board, changes, change_log: changeLogView, overhead, data_quality: { ...dataQuality, sessions }, trends, hold_hours: holdHoursPanel(repos, root, now, { ...holdInputs, lines: ledgerLines }), quota: quotaPanel(repos, configRoot, now, quotaInputs), merge_stages: mergeStagesPanel(configured, root), stuck_time: stuckTimePanel(configured, root, now), idle_work: idleWorkPanel(configured, root, configRoot, now, tz), asks: armPanel(repos, latest, 'ask_report'), handoffs: armPanel(repos, latest, 'handoff_report'), values: armPanel(repos, latest, 'value_report'), start_text: armPanel(repos, latest, 'start_text_report'), bench: benchPanel(machine.bench, now) },
    line,
  };
}

// The shipped tickets' hold hours by usage cause, the person's minutes per park and per escape, and the
// Codex and OpenCode Go allowance per ticket (hold-hours.mjs), for the local Trends page only, and each
// repo's own in `by_repo`, by name. A red base's repair is no ticket of theirs.
function holdHoursPanel(repos, root, now, inputs) {
  try {
    const tickets = inputs.tickets ?? ((slug) => repoTickets(slug));
    const read = (fn, empty) => { try { return fn(); } catch { return empty; } };
    const held = repos.map((r) => ({ slug: r.slug, name: r.name, tickets: read(() => tickets(r.slug), []).filter((x) => !isBaseRedRepair(x)), ledger: read(() => parseLevers(r.items).on.includes('ledger'), false),
      asks: read(() => readAsks(fold(join(root, r.slug))), []), answered: answeredAsks(join(root, r.slug)) }));
    const shared = { intervals: repoIntervals(root), lines: inputs.lines, now };
    const figures = holdFigures({ repos: held, ...shared });
    return panel(figures.shipped ? 'ok' : 'empty', { ...figures, by_repo: Object.fromEntries(held.map((r) => [r.name, holdFigures({ repos: [r], ...shared })])) });
  } catch (e) {
    return panel('error', {}, [{ file: root, line: null, message: e.message }]);
  }
}

// Each shipped ticket's use of the usage limits at calibrated weights, the calibration, the unexplained
// share and the band-standardised trend, every repo's and each one's (quota-per-ticket.mjs), for the local
// Trends page only. `inputs`,
// given, stands in for what it reads: { lines, requests, pending, weights, shipped(slug), accountOfLogin }.
const readJsonOr = (f, empty) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return empty; } };
function quotaPanel(repos, configRoot, now, inputs) {
  try {
    const read = (fn, empty) => { try { return fn(); } catch { return empty; } };
    // The caller's own CLAUDE_CONFIG_DIR is left out: the logins on this computer, not the one this runs on.
    const logins = inputs ? [] : read(() => claudeLogins({ ...process.env, CLAUDE_CONFIG_DIR: '' }), []);
    const accountOfLogin = inputs?.accountOfLogin ?? ((name) => { const l = logins.find((x) => x.name === name); return l ? loginAccount(l).key : null; });
    let requests = inputs?.requests ?? [], pending = inputs?.pending ?? 0;
    if (!inputs) {
      const memo = logMemo(requestsCachePath(), 'files', { saveEveryMs: SPEND_SAVE_MS });
      ({ requests, pending } = localRequests({ logins: logins.map((l) => ({ dir: l.dir, account: loginAccount(l).key })), from: now - CALIBRATION_DAYS * DAY_MS, worktrees: read(() => worktreeDirs(configRoot), []), memo }));
      memo.save();
    }
    const shippedOf = inputs?.shipped ?? ((slug) => allBatches(slug).flatMap((b) => repoTickets(slug, [b]).map((t) => ({ ...t, band: sizeOf(b.state, t.key) }))));
    // Each shipped ticket once, by its latest merge, however many batches hold a copy of it, and no red base's repair.
    const once = (ts) => [...new Map(ts.filter((t) => Number.isFinite(Date.parse(t.merged_at ?? '')) && !isBaseRedRepair(t))
      .sort((a, b) => Date.parse(a.merged_at) - Date.parse(b.merged_at)).map((t) => [t.key, t])).values()];
    const shipped = repos.flatMap((r) => once(read(() => shippedOf(r.slug), []))
      .map((t) => ({ slug: r.slug, repo: r.name, key: t.key, merged_at: t.merged_at, band: BANDS.includes(t.band) ? t.band : undefined, cloud: ranInCloud(t) })));
    const figures = quotaFigures({ lines: inputs?.lines ?? read(() => readLines(readUsageLog()), []), requests, weights: inputs?.weights ?? readJsonOr(weightsPath(), {}), shipped, accountOfLogin, now, pending });
    const trendByRepo = Object.fromEntries(repos.map((r) => [r.name, bandTrend(figures.tickets.filter((t) => t.repo === r.name))]));
    return panel(figures.tickets.length ? 'ok' : 'empty', { ...figures, trend_by_repo: trendByRepo, pending, note: pending ? READING : figures.weights ? null : NO_WEIGHTS });
  } catch (e) {
    return panel('error', {}, [{ file: requestsCachePath(), line: null, message: e.message }]);
  }
}

// Each repo's merged PR time by stage (merge-stages.mjs summary), for the repos with any recorded:
// { repos: [{ name, prs, stages: { <stage>: { n, median, p75 } }, outage, learned }] }, `learned` the outside
// reviewer's re-reviews and undraft-to-approval time before and after the learned review bar, or null.
function mergeStagesPanel(configured, root) {
  const names = shownNames(configured.map((r) => r.slug));
  const repos = configured.map((r, i) => {
    const st = MS.readStages(join(root, r.slug));
    return { name: names[i], ...MS.summary(st), learned: RM.beforeAfter(st, RM.readLearned(join(root, r.slug)).since) };
  }).filter((r) => r.prs);
  return { repos };
}

// Each repo's latest per-arm report under `key` (levers-evaluate.mjs: `ask_report`, the asks' tokens and
// dollars per ticket by step, pushes, digests, the share defaulted and the median answer latency;
// `handoff_report`, tickets, dollars and handoffs per ticket; `value_report`, a model lever's tickets,
// dollars per ticket and each value's decision against the baseline; `start_text_report`, tickets, starts and
// desk text bytes per start), for each lever whose evaluation carries
// one, with that lever's baseline arm: { repos: [{ name, lever, at, state, baseline, arms: { <arm>: report } }] }.
function armPanel(repos, latest, key) {
  return {
    repos: repos.flatMap((r) => [...latest.entries()].filter(([k, e]) => k.startsWith(`${r.slug}|`) && e[key] && Object.keys(e[key]).length)
      .map(([, e]) => ({ name: r.name, lever: e.lever, at: e.at, state: e.state ?? null, baseline: REGISTRY[e.lever]?.baseline ?? null, arms: e[key] }))),
  };
}

// The bench panel: the newest BENCH_REPORTS bench reports' arms, each model's £ per accepted task, pass
// rate and blind score, an endpoint model's beside whether it passed the gate (bench-gate.mjs); and
// each model lever's endpoint value no ticket draws now, with why:
// { reports: [{ at, report, baseline, baseline_why, arms: [{ arm, model, per_task, gbp_per_task, pass_rate,
//   score, score_n, accepted, rejected, failed, gate: { passed, why } | null }] }], waiting: [{ lever, value, kind, why }] }
const BENCH_REPORTS = 5;
export function benchPanel(file, now = Date.now(), registry = REGISTRY) {
  const rows = readResults(file);
  const gate = endpointGate({ rows, now });
  const reports = rows.slice(-BENCH_REPORTS).reverse().map((r) => {
    const { baseline, why } = lineBaseline(r);
    return { at: r.at ?? null, report: r.report ?? null, baseline, baseline_why: why,
      arms: r.arms.map((a) => {
        const st = isEndpointModel(a.model) ? benchStanding(a.model, rows) : null;
        return { arm: a.arm, model: a.model ?? null, per_task: a.per_task ?? null, gbp_per_task: a.gbp_per_task ?? null, pass_rate: a.pass_rate ?? null,
          score: a.score ?? null, score_n: a.score_n ?? 0, accepted: a.accepted ?? null, rejected: a.rejected ?? null, failed: a.failed ?? 0,
          gate: st && st.report === r ? { passed: st.passed, why: st.why } : null };
      }) };
  });
  const waiting = Object.entries(registry).filter(([, l]) => l.model && isValued(l)).flatMap(([lever, l]) => l.values
    .filter(isEndpointModel).map((value) => ({ lever, value, ...gate(value) })).filter((w) => w.why));
  return { reports, waiting };
}

// How many days back from `now` the change log reads so the charts' first day, 30 calendar days before
// `today`, is read whole: from that day's UTC midnight less 14 hours, the earliest any zone's midnight
// for that date falls, so neither the zone's offset nor a clock change between then and now cuts it.
const EARLIEST_MIDNIGHT_MS = 14 * 3_600_000;
export const changeLogDays = (now, today) => (now - (keyMs(addDays(today, -30)) - EARLIEST_MIDNIGHT_MS)) / DAY_MS;

// One repo's change log (desk-changes.mjs) over the 30 days the trend charts show, read from its §2
// Primary repo root against its own default branch, ticket key pattern and config, `changeLogDays` back,
// its tickets' spend through `memo` (spendMemo). A repo with no root configured has none to read; one
// whose read fails is an error naming the root. -> { log, error }
function readChangeLog(r, configRoot, now, tz, memo) {
  const { root } = repoDirs(r.slug, configRoot);
  if (!root) return { log: null, error: null };
  const value = (id) => { const v = repoConfigValue(r.slug, id, configRoot); return v && !isNone(v) ? v : null; };
  try {
    const batches = allBatches(r.slug);
    return { log: changeLog({ slug: r.slug, now, days: changeLogDays(now, dayKey(now, tz)), root, ref: `origin/${value('default-branch') ?? 'main'}`, pattern: value('ticket-pattern'), configPath: r.config, batches, tickets: mergedSpend(r.slug, batches, now, memo) }), error: null };
  } catch (e) { return { log: null, error: { file: root, line: null, message: e.message } }; }
}

// Each merged ticket of `batches` admitted before `now`, as the change log figures a change by:
// { key, merged_at, cost, cost_complete }, its spend phase0-report's (ticketSpend). Reading a ticket's
// spend parses all its worker logs, so it is kept in `memo` under the ticket's queue entry and the
// names, sizes and times of its logs, and read again only when one of those changes.
export function mergedSpend(slug, batches, now, memo) {
  const out = [];
  for (const b of batches) {
    let q;
    try { q = readQueue(b.queue); } catch { continue; }
    for (const t of Object.values(everyTicket(q))) {
      const at = Date.parse(t.added_at);
      if (!t.merged_at || !(at >= 0 && at < now)) continue;
      const sig = ticketSig(b.state, t);
      const k = `${slug}|${b.name ?? ''}|${t.key}`;
      out.push({ key: t.key, merged_at: t.merged_at, ...(memo.get(k, sig) ?? memo.put(k, sig, ticketSpend(b.state, t))) });
    }
  }
  return out;
}

// What mergedSpend (or shipments.mjs shippedRows) read on earlier builds, kept in `file` as { v, tickets:
// { <slug|batch|key>: { sig, ...what was read } } }. A build that runs out of time still keeps what it
// read, saved every few seconds while reading, so the next build carries on from it; `save` at the end
// keeps only the tickets this build asked for.
const SPEND_SAVE_MS = 5000;
const SPEND_FILE = 'change-spend.json';
const MEASURED_FILE = 'measured-rows.json';
export const spendMemo = (file) => logMemo(file, 'tickets', { saveEveryMs: SPEND_SAVE_MS });

// Every repo's change log entries as one list, oldest first, each numbered from 1 in that order (the
// number its line on the trend charts carries) and dated by its day in `tz` and how far through that day
// it landed, for the charts to place it.
function changeLogPanel(repos, read, tz) {
  const errors = [];
  const entries = [];
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  for (const r of repos) {
    const { log, error } = read(r) ?? {};
    if (error) errors.push(error);
    for (const e of log?.entries ?? []) {
      const ms = Date.parse(e.at);
      if (Number.isNaN(ms)) continue;
      const day = dayKey(ms, tz);
      const [h, m] = clock.format(new Date(ms)).split(':').map(Number);
      entries.push({ ...e, repo: r.name, window_days: log.window_days ?? null, day, day_frac: round((h * 60 + m) / 1440, 4) });
    }
  }
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || (a.repo < b.repo ? -1 : a.repo > b.repo ? 1 : 0));
  entries.forEach((e, i) => { e.n = i + 1; });
  return panel(entries.length ? 'ok' : 'empty', { entries }, errors);
}

// The week's cloud sessions and the share whose usage was not captured (cloud-worker.mjs
// collectCloudUsage): every session the pass ended in [from, now) across the repos, by its ended record.
// One recorded abandoned is left out, as its branch's newer session takes the branch's usage ref.
//   -> { sessions, missing, missing_share } (null with no session)
export function cloudCapture(configured, root, from, now) {
  const ended = configured.flatMap((r) => [...readEnded(join(root, r.slug)).values()])
    .filter((e) => e.via !== 'abandoned' && Date.parse(e.at) >= from && Date.parse(e.at) < now);
  const missing = ended.filter((e) => e.usage?.input == null).length;
  return { sessions: ended.length, missing, missing_share: ended.length ? round(missing / ended.length, 4) : null };
}

// A repo's live batches as stuck-time.mjs's readers take them, null (every batch read as live) where they
// cannot be listed.
const liveBatches = (slug) => { try { return ST.liveOf(listBatches(slug)); } catch { return null; } };

// Each repo's time parked by cause (stuck-time.mjs weekSummary) this ISO week and last, for the repos
// with a ticket stuck in either: { repos: [{ name, weeks: [this week's, last week's] }] }.
function stuckTimePanel(configured, root, now) {
  const names = shownNames(configured.map((r) => r.slug));
  const repos = configured.map((r, i) => {
    const live = liveBatches(r.slug);
    return { name: names[i], weeks: [0, 1].map((weeksAgo) => ST.weekSummary(join(root, r.slug), { now, weeksAgo, live })) };
  })
    .filter((r) => r.weeks.some((w) => w.tickets));
  return { repos };
}

// Whether repo `slug` uses cloud workers: its config starts them (one that cannot be read may), or a cloud
// session of its has ended.
function usesCloud(slug, root, configRoot) {
  const row = (id) => repoConfigValue(slug, id, configRoot);
  try { if (parseWorkerLocation(row('worker-location') ?? 'local') === 'cloud' || row('pushed-cloud') === 'on') return true; } catch { return true; }
  return readEnded(join(root, slug)).size > 0;
}

// Each repo's hours a week with no worker running while a ticket was stuck (idle-hours.mjs), over every
// batch's passes, archived ones included: { repos: [{ name, weeks }] }, a repo with none recorded kept.
function idleWorkPanel(configured, root, configRoot, now, tz) {
  const names = shownNames(configured.map((r) => r.slug));
  const states = new Map(repoStates(root).map((r) => [r.slug, r.states]));
  const repos = configured.map((r, i) => ({ name: names[i], weeks: idleWeeks({
    batches: (states.get(r.slug) ?? []).map((s) => runningSince(s, idleFrom(now), { used: usesCloud(r.slug, root, configRoot) })),
    intervals: ST.readCounted(join(root, r.slug), liveBatches(r.slug)), now, tz,
  }) }));
  return panel(repos.some((r) => r.weeks.some((w) => w.idle_hours != null)) ? 'ok' : 'empty', { repos });
}

// What build.json records: when it built, how long it took, each input's age and every panel error.
export function buildRecord(view, ms) {
  const errors = [];
  for (const [name, p] of Object.entries(view.panels)) for (const e of p.errors ?? []) {
    const had = errors.find((x) => x.file === e.file && x.line === e.line);
    if (had) had.panels.push(name); else errors.push({ ...e, panels: [name] });
  }
  if (view.line.state === 'broken' && !errors.some((x) => x.file === view.line.error.file && x.line === view.line.error.line)) errors.push({ ...view.line.error, panels: ['line'] });
  return { v: VERSION, generated_at: view.generated_at, duration_ms: ms, inputs: inputsOf(view), errors };
}

// The machine-wide lock every build of the view in `out` takes (levers-refresh.mjs's too), so two
// builders never write at once.
export const buildLock = (out = leversDir()) => join(out, 'build.lock');
const BUILD_WAIT_MS = 60_000;

// The Changes page's slices (changes-slices.mjs) as view/changes-<n>.json under `out`, compact, and any
// higher-numbered page an earlier build left removed. Both writers of view.json call it, the build below
// and levers-refresh.mjs. -> the files written, page 1 first
export function writeChangesSlices(view, out, now) {
  const dir = join(out, 'view');
  mkdirSync(dir, { recursive: true });
  const pages = changesSlices(view, { now });
  const files = pages.map((p) => { const f = join(dir, `changes-${p.page}.json`); writeTextAtomic(f, `${JSON.stringify(p)}\n`); return f; });
  for (const f of listDir(dir)) {
    const n = /^changes-(\d+)\.json$/.exec(f)?.[1];
    if (n && Number(n) > pages.length) rmSync(join(dir, f), { force: true });
  }
  return files;
}

// Builds the view and writes view.json, its per-page slices (levers-slices.mjs), build.json and the
// Changes slices into `out`, under the build lock: a build already running is waited for, up to
// `waitMs`, then this one runs. With `keep` (the command line), a build whose desk-q line reads broken
// writes nothing over an earlier view.json: build.json records the failure, as levers-refresh.mjs
// records one, and `kept` is where it couldn't read. -> { view, record, files, kept? }
export function build({ out = leversDir(), waitMs = BUILD_WAIT_MS, keep = false, ...opts } = {}) {
  mkdirSync(out, { recursive: true });
  const held = buildLock(out);
  return withDirLock(held, () => {
    const t0 = Date.now();
    const view = buildView(opts);
    const record = buildRecord(view, Date.now() - t0);
    const files = { view: join(out, 'view.json'), build: join(out, 'build.json') };
    if (keep && view.line.state === 'broken' && existsSync(files.view)) return { view, record, files, kept: recordBroken(out, view, opts.root) };
    writeJsonAtomic(files.view, view);
    files.slices = writeSlices(out, view).files;
    writeJsonAtomic(files.build, record);
    files.changes = writeChangesSlices(view, out, opts.now ?? Date.now());
    return { view, record, files };
  }, { waitMs, timeout: (pid) => new Error(`another Levers build (pid ${pid ?? '?'}) held ${held} past the ${waitMs / 1000}s wait: nothing was written`) });
}

// Writes `pages` (renderPages's, by file name) into `dir`, then removes any lever-<name>.html,
// trends-<repo>.html or changes-<n>.html an earlier build left that this set no longer holds. -> the files
// written, the Overview first
export function writePages(dir, pages) {
  mkdirSync(dir, { recursive: true });
  const files = Object.entries(pages).map(([name, html]) => { const f = join(dir, name); writeTextAtomic(f, html); return f; });
  for (const f of listDir(dir)) {
    if (isPageFile(f) && /^(lever-|trends-|changes-)/.test(f) && !(f in pages)) rmSync(join(dir, f), { force: true });
  }
  return files;
}

// Renders the Levers pages from the view.json in `dir` beside it: index.html (the Overview), levers.html,
// a lever-<name>.html per lever, trends.html with a trends-<repo>.html per repo, and changes.html with
// changes-<n>.html for older pages.
// -> { file (index.html), files, view }
export function render({ dir = leversDir() } = {}) {
  const src = join(dir, 'view.json');
  let view;
  try { view = JSON.parse(readFileSync(src, 'utf8')); } catch (e) { throw new Error(e.code === 'ENOENT' ? `no view.json at ${src}: run \`levers-view.mjs build\` first` : `cannot read ${src}: ${e.message}`); }
  const files = writePages(dir, renderPages(view));
  return { file: join(dir, 'index.html'), files, view };
}

// What each subcommand runs.
export const SUBCOMMANDS = {
  render() {
    const { file } = render();
    console.log(`levers-view: wrote ${file}`);
  },
  build() {
    const { files, record, view, kept } = build({ keep: true });
    if (kept) {
      console.error(`levers-view: couldn't read ${kept}, so the last good build stays: build.json records the failure`);
      process.exit(1);
    }
    console.log(`levers-view: wrote ${files.view} and ${files.build} (line: ${view.line.state}${record.errors.length ? `; ${record.errors.length} input error(s), see build.json` : ''})`);
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: levers-view.mjs build|render'); process.exit(2); }
  try {
    SUBCOMMANDS[cmd]();
  } catch (e) {
    console.error(`levers-view: ${e.message}`);
    process.exit(1);
  }
}
