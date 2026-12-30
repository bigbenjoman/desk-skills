// The model router's shadow observer: a separately invoked, bounded host process that reads the launch
// evidence pass.mjs already recorded (model-router-evidence.mjs) and, for each start it has not yet
// observed, records the classifier's assessment and both recommendations (model-router.mjs) for a later
// join with the route the start actually ran on. The supervisor starts it once passes have ended, on its own
// and waited for by nothing (model-router-observer-run.mjs), so nothing it does (a slow classifier, a store
// it cannot write) can delay or change a launch.
//
// It is off unless model-router.json (the classifier's settings) carries an `observe` block:
//   "observe": {"activated_at": "<ISO time>", "until": "<ISO time>" | null, "retention_days": 30,
//               "routes": {"default": "claude/claude-opus-5-5@claude-code:high"}}
// A start is observed only at or after activated_at and, with `until`, before it. `routes` names the
// route a configured model value runs where no candidate's worker-model value is it (`default` among
// them); otherwise the first candidate whose value it is. Only fresh local builds that spawned are
// assessed; every other start, and every start while it is off, gets its skip and no request.
//
// Its store is under the usage dir, apart from worker state and worker locks: one audit file per repo,
// <usage>/model-router-observer/<slug>.jsonl, holding codes, routes, ids and figures only. Each start is observed
// once; a `--dry-run` line is marked so, sends nothing and leaves the start to observe. Each run looks
// at no more than MAX_PER_RUN starts, those before activated_at recorded as skipped and not counted, and
// starts older than the retention window not at all; it then prunes this store, the classifier's cache and audit to that window, the request ledger keeping today.
//
// While it is on, each run also reads the passes this batch recorded since the last (pass-decisions.jsonl)
// and recommends a route for every activity each candidate's next session goes through
// (model-router-activity.mjs), with no request sent. One line per pass with candidates, at most MAX_PER_RUN
// a run, and one for all the passes with none, whose activities are judged with no ticket:
//   { v, type: 'activities', at, batch, pass: { from, to, count }, status: 'observed', policy_digest,
//     snapshot: { id, at, timing }, tickets: [{ ticket, stage, fix? (the try's kind), attempt,
//     real: { verdict, reason, vendor }, head, sensitivity, decisions (evaluateActivities') }] }
// `attempt` is the start that pass made, null where it recorded none (a resume of a session), and `real`
// what the pass did: the recommendation changes neither. The authors are those before the pass, so a head
// committed since is `head_moved`; every other fact is the one at the observer's time, and the snapshot is
// observational here too. With no usable policy the line is a skip and recommends nothing.
//
// Each observed start's decision, and each ticket of a pass that a build is among the activities of, also has the
// `economic` pick (model-router-rank.mjs rankRoutes), beside the control and Jev ones and changing neither. A
// pass's is ranked by the fixed rules, since nothing is sent for it. `figures` holds the scores, prices, times and
// allowances it was made of, with their dates: in the decision for a start, and once on the line for a pass.
//
// An assessment is keyed by repo, provider, the approved projection, the question and model versions
// and the grant (the approval in force), so a repeated start with the same projection under the same
// grant reuses it. A decision is keyed (recommend's decision_id) by the assessment or skip, the policy,
// the configured fallback and the snapshot, which is taken after the start and labelled observational.
//
//   node model-router-observe.mjs [--dry-run]      observe this repo's new starts, and its passes unless dry
//   node model-router-observe.mjs --audit [<KEY>]  each observed start joined with its launch evidence
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { readQueue, readTriage } from './batch-state.mjs';
import { stable } from './desk-ci.mjs';
import { SAFE_ID, queueFile, repoSlug, stateDir } from './desk-env.mjs';
import { tryLock, unlock, withDirLock } from './dir-lock.mjs';
import { jsonlRows } from './jsonl-rows.mjs';
import { activitiesOf, evaluateActivities, rejectionsOf } from './model-router-activity.mjs';
import {
  MODEL, PROJECTION_VERSION, PROVIDER, QUESTION_VERSION, SCHEMA, assessProjection, keepLines, only, plain, prune, rowsOf, settingsPath,
  validProjection,
} from './model-router-classify.mjs';
import { authorsOf, caseOf, classify, launchEvidence, launchKeys, launchLines } from './model-router-evidence.mjs';
import { prepareRanking, rankRoutes, readEconomics } from './model-router-rank.mjs';
import { ACTIVITIES, isoTime, leverOf, loadPolicy, parseRoute, recommend, sensitivityOf, takeSnapshot } from './model-router.mjs';
import { decisionsPath } from './next-activity.mjs';
import { spawnRecords } from './phase0-report.mjs';
import { usageDir } from './usage-pace.mjs';

export const AUDIT_VERSION = 1;
export const MAX_PER_RUN = 25;
const DAY_MS = 86_400_000;

export const storeDir = (dir = usageDir()) => join(dir, 'model-router-observer');
export const auditFile = (slug, dir = usageDir()) => join(storeDir(dir), `${slug}.jsonl`);

// The observe block and the approval in force, read now.
//   -> { observe: { activatedAt, until, retentionDays, routes }, grant } | { off: 'observer_off' | 'settings_invalid' }
export function observeSettings(dir = usageDir()) {
  const path = settingsPath(dir);
  if (!existsSync(path)) return { off: 'observer_off' };
  let s;
  try { s = JSON.parse(readFileSync(path, 'utf8')); } catch { return { off: 'settings_invalid' }; }
  if (!plain(s)) return { off: 'settings_invalid' };
  const o = s.observe;
  if (o === undefined || o === null) return { off: 'observer_off' };
  if (!only(o, ['activated_at', 'until', 'retention_days', 'routes']) || !isoTime(o.activated_at)) return { off: 'settings_invalid' };
  if (o.until !== undefined && o.until !== null && !(isoTime(o.until) && Date.parse(o.until) > Date.parse(o.activated_at))) return { off: 'settings_invalid' };
  if (!Number.isInteger(o.retention_days) || o.retention_days < 1 || o.retention_days > 3650) return { off: 'settings_invalid' };
  const routes = o.routes ?? {};
  if (!plain(routes) || !Object.values(routes).every((r) => parseRoute(r))) return { off: 'settings_invalid' };
  const ap = plain(s.approval) ? s.approval : null;
  const grant = ap ? { provider: ap.provider ?? null, origin: ap.origin ?? null, projection_version: ap.projection_version ?? null, approved_at: ap.approved_at ?? null } : null;
  return {
    observe: { activatedAt: Date.parse(o.activated_at), until: o.until ? Date.parse(o.until) : null, retentionDays: o.retention_days, routes },
    grant,
  };
}

// Whether `observe` takes in what happened at `at` (ms).
export const inWindow = ({ activatedAt, until }, at) => at >= activatedAt && (until == null || at < until);

// The projection's fields, in the schema's order.
const canonical = (p) => Object.fromEntries(Object.keys(SCHEMA).map((k) => [k, p[k]]));
// How much of a launch's projection was recorded.  -> { known, of }
export function completeness(pilot) {
  const of = Object.keys(SCHEMA).length;
  const p = pilot?.projection;
  if (pilot?.projection_version !== PROJECTION_VERSION || !validProjection(p)) return { known: 0, of };
  return { known: Object.keys(SCHEMA).filter((k) => p[k] !== 'unknown').length, of };
}
// An assessment's key: equal for an equal approved projection under the same grant and versions.
export function assessmentKey({ slug, projection, grant }) {
  const material = { repo: slug, provider: PROVIDER, projection: canonical(projection), projection_version: PROJECTION_VERSION,
    question_version: QUESTION_VERSION, model: MODEL, grant };
  return createHash('sha256').update(stable(material)).digest('hex');
}
// The route id a configured model value runs, or null.
export function fallbackRoute(configured, policy, routes = {}) {
  if (typeof configured !== 'string') return null;
  if (Object.hasOwn(routes, configured)) return routes[configured];
  return policy.candidates.find((c) => leverOf(c) === configured)?.route ?? null;
}

// ---- the store ----------------------------------------------------------------------------------
export function auditLines(slug, dir = usageDir()) {
  try { return rowsOf(readFileSync(auditFile(slug, dir), 'utf8')).filter((l) => l.v === AUDIT_VERSION && typeof l.attempt === 'string'); } catch { return []; }
}
function appendAudit(slug, dir, ...lines) {
  const path = auditFile(slug, dir);
  withDirLock(`${path}.lock`, () => appendFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join('')));
}
// Removes every repo's audit lines written before `cutoff`.  -> how many
function pruneStore(dir, cutoff) {
  let n = 0;
  let names = [];
  try { names = readdirSync(storeDir(dir)).filter((f) => f.endsWith('.jsonl')); } catch { return 0; }
  for (const name of names) n += keepLines(join(storeDir(dir), name), (l) => Date.parse(l?.at) >= cutoff);
  return n;
}

// A ticket's launch lines without the model each session's log names, which observing a start never reads: every
// worker log of the repo, after every pass, would be most of a run.
const unlogged = (state, k) => launchLines(state, k).map((l) => classify(l, new Map()));
// Each start recorded in `state`, oldest first: its launch line as `read`, with its ticket.
function starts(state, read = (s, k) => launchEvidence(s, k).launches) {
  return launchKeys(state).flatMap((k) => read(state, k).map((l) => ({ ...l, ticket: k })))
    .filter((l) => Number.isFinite(Date.parse(l.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// ---- observing ----------------------------------------------------------------------------------
// The skip a start gets before any request, or null.
function skipOf(start, cfg, dry) {
  if (!start.fresh_local) return 'not_fresh_local';
  if (start.outcome !== 'spawned') return 'not_started';
  if (cfg.off) return cfg.off;
  if (dry) return 'dry_run';
  const at = Date.parse(start.at);
  if (at < cfg.observe.activatedAt) return 'before_activation';
  if (!inWindow(cfg.observe, at)) return 'outside_window';
  return null;
}

const decisionOf = (d) => ({
  decision_id: d.decision_id, policy_digest: d.policy_digest, snapshot: d.snapshot, fallback: d.fallback.route,
  control: { route: d.control.route, reason: d.control.reason },
  jev: { status: d.jev.status, route: d.jev.route ?? null, reason: d.jev.reason, ...(d.jev.rule ? { rule: d.jev.rule } : {}), ...(d.jev.unqualified ? { unqualified: true } : {}) },
  diverges: d.diverges,
});

// The fields every audit line for `start` opens with.
const baseLine = (start, now) => ({ v: AUDIT_VERSION, at: new Date(now()).toISOString(), attempt: start.attempt, ticket: start.ticket,
  session: start.session, start_at: start.at, case_revision: start.case_revision, projection: completeness(start.pilot) });

// How sensitive `key`'s triage record makes it now, unknown with none readable.
export const sensitivityNow =(state, key) => { try { return sensitivityOf(readTriage(state, key)); } catch { return 'unknown'; } };

// One start observed.  -> its audit line
async function observeOne(start, { state, cfg, slug, dir, fetch, now, snapshotOpts, economics }) {
  const base = baseLine(start, now);
  const loaded = loadPolicy(dir);
  if (loaded.invalid) return { ...base, status: 'skipped', skip: 'policy_invalid', why: loaded.invalid };
  const fallback = fallbackRoute(start.configured, loaded.policy, cfg.observe.routes);
  if (!fallback) return { ...base, status: 'skipped', skip: 'fallback_unmapped' };
  const p = start.pilot;
  const valid = p?.projection_version === PROJECTION_VERSION && validProjection(p.projection);
  const key = valid ? assessmentKey({ slug, projection: p.projection, grant: cfg.grant }) : null;
  // A classifier that fails outright (its ledger lock held past its wait, say) leaves the Jev arm on the
  // fallback, never the start unrecorded.
  let assessment;
  try { assessment = await assessProjection(valid ? p.projection : null, { key, dir, fetch, now }); } catch { assessment = { status: 'unavailable', reason: 'classifier_error' }; }
  const when = { now: now(), startedAt: Date.parse(start.at), ...snapshotOpts };
  const snapshot = takeSnapshot(loaded, when);
  const sensitivity = sensitivityNow(state, start.ticket);
  const d = recommend({ policy: loaded, snapshot, assessment, fallback, work: 'build', ticket: start.ticket, sensitivity });
  const ready = prepareRanking(loaded, economics(), { ...when, snapshot });
  const economic = rankRoutes(ready, { projection: valid ? p.projection : null, assessment, sensitivity });
  return { ...base, status: 'observed', sensitivity, assessment_key: key, assessment: d.assessment,
    decision: { ...decisionOf(d), economic, figures: ready.figures, rejections: rejectionsOf(d.eligibility, snapshot), provenance: snapshot.provenance } };
}

// ---- the passes ---------------------------------------------------------------------------------
export const activityLines = (slug, dir = usageDir()) => jsonlRows(auditFile(slug, dir)).filter((l) => l.v === AUDIT_VERSION && l.type === 'activities');
// The recorded passes not yet observed that the window takes in, oldest first, each with `until`, when the
// pass after it began (Infinity for the last).
function newPasses(state, { cfg, slug, dir, cutoff }) {
  const lines = activityLines(slug, dir);
  // The passes with no candidates are taken together, so the last one taken marks those before it.
  const seen = (p) => lines.some((l) => l.batch === (p.batch ?? null)
    && (p.candidates.length ? !l.empty && l.pass?.to === p.at : l.empty && Date.parse(l.pass?.to) >= Date.parse(p.at)));
  const all = jsonlRows(decisionsPath(state)).filter((p) => Number.isFinite(Date.parse(p.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return all.map((p, i) => ({ ...p, until: all[i + 1] ? Date.parse(all[i + 1].at) : Infinity })).filter((p) => {
    const at = Date.parse(p.at);
    return at >= cutoff && inWindow(cfg.observe, at) && Array.isArray(p.candidates) && !seen(p);
  });
}

// The kind of the fix try a pass had before it: the last one queued by then and not finished, else the
// first queued before the next pass.  -> a fix-tries.mjs kind, or null
function fixKindAt(ticket, { at, until }) {
  const passAt = Date.parse(at);
  const tries = [...(ticket?.fix_tries ?? []), ticket?.fix].filter((x) => Date.parse(x?.at) < until && !(Date.parse(x.finished) <= passAt))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return (tries.findLast((x) => Date.parse(x.at) <= passAt) ?? tries[0])?.kind ?? null;
}
// The commit `ticket`'s work is at, and whether it left it or reached it only after `passAt`: its current
// pull request's, else its worktree's. One with no known time is unknown.  -> { head, moved }
function headOf(ticket, passAt) {
  const log = ticket?.worktree ? spawnSync('git', ['-C', ticket.worktree, 'log', '-1', '--format=%H %cI'], { encoding: 'utf8' }) : null;
  const [local = null, localAt] = log?.status === 0 ? log.stdout.trim().split(' ') : [];
  const pr = (ticket?.fix && !ticket.fix.finished ? ticket.fix.pr : null) ?? ticket?.result?.pr ?? ticket?.draft_pr ?? null;
  // A status kept from an earlier pull request says nothing of this one.
  const status = pr !== null && Number(ticket.pr_status?.pr) === Number(pr) ? ticket.pr_status : null;
  const head = status?.head ?? local;
  const committed = Date.parse(head === local ? localAt : status?.head_at);
  if (!head || !Number.isFinite(committed)) return { head: null, moved: false };
  // Git keeps whole seconds, so one in the pass's own second may have come after it.
  return { head, moved: (local !== null && local !== head) || committed + 1000 > passAt };
}
// What the gates read of candidate `c` of `pass`, and the start the pass made of it. A fact that cannot be
// read is unknown, which every gate that needs it refuses. A resume carries its session on and records no
// start, but for one from a checkpoint.
function factsOf(state, c, ticket, pass, records) {
  const passAt = Date.parse(pass.at);
  const evidence = launchEvidence(state, c.key, records);
  const made = c.verdict === 'started' ? evidence.launches.find((l) => l.outcome === 'spawned' && Date.parse(l.at) >= passAt && Date.parse(l.at) < pass.until && (c.kind !== 'resume' || l.path === 'checkpoint')) : null;
  return { sensitivity: sensitivityNow(state, c.key), ...headOf(ticket, passAt), authors: authorsOf(evidence, records, passAt), attempt: made?.attempt ?? null };
}
// The same facts of `ticket` as they stand now, for a caller outside any pass (model-router-pilot.mjs).
export const factsNow = (state, ticket) => factsOf(state, { key: ticket.key }, ticket, { at: new Date().toISOString() }, spawnRecords(state));

// The activities of every pass not yet observed, each line appended as it is made.
//   -> { passes: how many were taken, passes_left }
function observePasses(state, { cfg, slug, dir, cutoff, now, snapshotOpts, max, tickets, economics }) {
  const fresh = newPasses(state, { cfg, slug, dir, cutoff });
  if (!fresh.length) return { passes: 0, passes_left: 0 };
  const busy = fresh.filter((p) => p.candidates.length);
  const empty = fresh.filter((p) => !p.candidates.length);
  const groups = [...busy.slice(0, max).map((p) => [p]), ...(empty.length ? [empty] : [])];
  const loaded = loadPolicy(dir);
  const when = { now: now(), startedAt: Date.parse(fresh.at(-1).at), ...snapshotOpts };
  const snapshot = loaded.invalid ? null : takeSnapshot(loaded, when);
  const ready = loaded.invalid ? null : prepareRanking(loaded, economics(), { ...when, snapshot });
  const queued = loaded.invalid ? {} : tickets();
  const records = loaded.invalid ? [] : spawnRecords(state);
  const judge = (activities, facts) => evaluateActivities({ policy: loaded.policy, snapshot, activities, facts });
  const rank = (activities, facts, projection = null) => (activities.includes('build') ? { economic: rankRoutes(ready, { projection, sensitivity: facts.sensitivity }) } : {});
  for (const group of groups) {
    const [pass] = group;
    const base = { v: AUDIT_VERSION, type: 'activities', at: new Date(now()).toISOString(), batch: pass.batch ?? null,
      pass: { from: pass.at, to: group.at(-1).at, count: group.length }, ...(pass.candidates.length ? {} : { empty: true }) };
    if (loaded.invalid) { appendAudit(slug, dir, { ...base, status: 'skipped', skip: 'policy_invalid', why: loaded.invalid }); continue; }
    const rows = pass.candidates.map((c) => {
      const { attempt, ...facts } = factsOf(state, c, queued[c.key], pass, records);
      const fix = c.stage === 'fix' ? fixKindAt(queued[c.key], pass) : null;
      const activities = activitiesOf({ ...c, fix });
      return { ticket: c.key, stage: c.stage ?? null, ...(fix ? { fix } : {}), attempt, real: { verdict: c.verdict, reason: c.reason, vendor: c.vendor ?? null },
        head: facts.head, sensitivity: facts.sensitivity, decisions: judge(activities, facts),
        ...rank(activities, facts, caseOf(state, queued[c.key] ?? { key: c.key }).pilot?.projection) };
    });
    // With no candidate there is no ticket to be sensitive, and no work to have a head or an author.
    const free = { sensitivity: 'ordinary', head: null, moved: false, authors: [] }, every = Object.keys(ACTIVITIES);
    const judged = rows.length ? rows : [{ ticket: null, decisions: judge(every, free), ...rank(every, free) }];
    appendAudit(slug, dir, { ...base, status: 'observed', policy_digest: loaded.digest, snapshot: { id: snapshot.id, at: snapshot.at, timing: snapshot.timing },
      ...(judged.some((r) => r.economic) ? { figures: ready.figures } : {}), tickets: judged });
  }
  return { passes: groups.reduce((n, g) => n + g.length, 0), passes_left: Math.max(0, busy.length - max) };
}
const queuedTickets = () => { try { return readQueue(queueFile()).tickets ?? {}; } catch { return {}; } };

// One run over `state`'s starts and passes.  -> { observed, skipped, left, pruned, passes, passes_left } | { busy: true } | { error }
//   opts: dir (the usage dir), dry, fetch, now, slug, snapshotOpts (takeSnapshot's options), max, tickets
//   (`() -> the queue's tickets by key`, this batch's queue when absent), economics (model-router-rank.mjs readEconomics)
export async function observe(state = stateDir(), { dir = usageDir(), dry = false, fetch = globalThis.fetch, now = Date.now, slug = repoSlug(),
  snapshotOpts = {}, max = MAX_PER_RUN, tickets = queuedTickets, economics: read = readEconomics } = {}) {
  // The Models data and the finished tickets are the slow part, so a run reads them once, and only if it ranks.
  let held = null;
  const economics = () => (held ??= read(state, { dir, now: now() }));
  try { mkdirSync(storeDir(dir), { recursive: true }); } catch (e) { return { error: `the observer store cannot be made: ${e.code ?? e.message}` }; }
  const lock = join(storeDir(dir), `${slug}.lock`);
  let got;
  try { got = tryLock(lock); } catch (e) { return { error: `the observer lock cannot be taken: ${e.code ?? e.message}` }; }
  if (got !== true) return { busy: true };
  try {
    const cfg = observeSettings(dir);
    const cutoff = cfg.observe ? now() - cfg.observe.retentionDays * DAY_MS : -Infinity;
    const done = new Set(auditLines(slug, dir).filter((l) => !l.dry_run).map((l) => l.attempt));
    const found = starts(state, unlogged).filter((s) => !done.has(s.attempt) && Date.parse(s.at) >= cutoff);
    const skipped = (start, skip) => ({ ...baseLine(start, now), status: 'skipped', skip, ...(dry ? { dry_run: true } : {}) });
    // Those from before it was switched on take one write and none of the run's MAX_PER_RUN.
    const isEarly = (s) => Boolean(cfg.observe) && !dry && Date.parse(s.at) < cfg.observe.activatedAt;
    const early = found.filter(isEarly), todo = found.filter((s) => !isEarly(s));
    if (early.length) appendAudit(slug, dir, ...early.map((s) => skipped(s, skipOf(s, cfg, dry))));
    const out = { observed: 0, skipped: early.length, left: Math.max(0, todo.length - max), pruned: null };
    for (const start of todo.slice(0, max)) {
      const skip = skipOf(start, cfg, dry);
      const line = skip
        ? skipped(start, skip)
        // eslint-disable-next-line no-await-in-loop
        : await observeOne(start, { state, cfg, slug, dir, fetch, now, snapshotOpts, economics });
      appendAudit(slug, dir, line);
      out[line.status === 'observed' ? 'observed' : 'skipped'] += 1;
    }
    if (cfg.observe && !dry) Object.assign(out, observePasses(state, { cfg, slug, dir, cutoff, now, snapshotOpts, max, tickets, economics }));
    if (cfg.observe && !dry) out.pruned = { store: pruneStore(dir, cutoff), ...prune(cutoff, dir, now()) };
    return out;
  } catch (e) {
    return { error: `the observer stopped: ${e.code ?? e.message}` };
  } finally { unlock(lock); }
}

// ---- the audit join -----------------------------------------------------------------------------
// Each start of `key` (every key with none) joined with what the observer recorded for it: the newest
// line not a dry run, else the newest dry run. A start with no init event naming its model has its
// effective route `unobserved`, whatever was configured, drawn or recommended.
export function auditJoin(state = stateDir(), { dir = usageDir(), slug = repoSlug(), key = null } = {}) {
  const byAttempt = new Map();
  for (const l of auditLines(slug, dir)) {
    const had = byAttempt.get(l.attempt);
    if (!had || !l.dry_run || had.dry_run) byAttempt.set(l.attempt, l);
  }
  return starts(state).filter((s) => !key || s.ticket === key).map((s) => {
    const o = byAttempt.get(s.attempt) ?? null;
    return {
      attempt: s.attempt, session: s.session, ticket: s.ticket, start_at: s.at, kind: s.kind, outcome: s.outcome,
      case_revision: s.case_revision,
      routes: { configured: s.configured, drawn: s.drawn, preflight: s.preflight, effective: s.init === 'confirmed' ? s.effective : 'unobserved' },
      launch_fallback: s.fallback,
      projection: completeness(s.pilot),
      tier: completeness(s.pilot).known ? s.pilot.projection.size_band : 'unknown',
      observation: !o ? 'none' : o.dry_run ? 'dry_run' : o.status,
      skip: o?.skip ?? null,
      assessment: o?.assessment ? { status: o.assessment.status, ...(o.assessment.reason ? { reason: o.assessment.reason } : {}), ...(o.assessment.cached !== undefined ? { cached: o.assessment.cached } : {}) } : null,
      assessment_key: o?.assessment_key ?? null,
      decision_id: o?.decision?.decision_id ?? null,
      policy_digest: o?.decision?.policy_digest ?? null,
      snapshot: o?.decision?.snapshot ?? null,
      recommendations: o?.decision ? { fallback: o.decision.fallback, control: o.decision.control, jev: o.decision.jev, diverges: o.decision.diverges,
        ...(o.decision.economic ? { economic: { route: o.decision.economic.route, basis: o.decision.economic.basis, reason: o.decision.economic.reason } } : {}) } : null,
    };
  });
}

if (isMain(import.meta.url, process.argv[1])) {
  const args = process.argv.slice(2);
  const usage = () => { console.error('usage: model-router-observe.mjs [--dry-run] | --audit [<TICKET>]'); process.exit(2); };
  if (args[0] === '--audit') {
    if (args.length > 2 || (args[1] && !SAFE_ID.test(args[1]))) usage();
    console.log(JSON.stringify(auditJoin(stateDir(), { key: args[1] ?? null }), null, 2));
  } else {
    if (args.length > 1 || (args[0] && args[0] !== '--dry-run')) usage();
    const r = await observe(stateDir(), { dry: args[0] === '--dry-run' });
    console.log(JSON.stringify(r));
    process.exit(r.error ? 1 : 0);
  }
}
