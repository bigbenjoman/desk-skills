// The model router's shadow observer: a separately invoked, bounded host process that reads the launch
// evidence pass.mjs already recorded (model-router-evidence.mjs) and, for each start it has not yet
// observed, records the classifier's assessment and both recommendations (model-router.mjs) for a later
// join with the route the start actually ran on. No pass runs it, so nothing it does (a slow
// classifier, a store it cannot write) can delay or change a launch.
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
// <usage>/model-router-observer/<slug>.jsonl, holding codes, routes and ids only. Each start is observed
// once; a `--dry-run` line is marked so, sends nothing and leaves the start to observe. Each run looks
// at no more than MAX_PER_RUN starts, and starts older than the retention window not at all; it then
// prunes this store, the classifier's cache and audit to that window, the request ledger keeping today.
//
// An assessment is keyed by repo, provider, the approved projection, the question and model versions
// and the grant (the approval in force), so a repeated start with the same projection under the same
// grant reuses it. A decision is keyed (recommend's decision_id) by the assessment or skip, the policy,
// the configured fallback and the snapshot, which is taken after the start and labelled observational.
//
//   node model-router-observe.mjs [--dry-run]      observe this repo's new starts
//   node model-router-observe.mjs --audit [<KEY>]  each observed start joined with its launch evidence
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stable } from './desk-ci.mjs';
import { SAFE_ID, repoSlug, stateDir } from './desk-env.mjs';
import { tryLock, unlock, withDirLock, writeTextAtomic } from './dir-lock.mjs';
import {
  MODEL, PROJECTION_VERSION, PROVIDER, QUESTION_VERSION, SCHEMA, assessProjection, only, plain, prune, settingsPath, validProjection,
} from './model-router-classify.mjs';
import { launchEvidence } from './model-router-evidence.mjs';
import { leverOf, loadPolicy, parseRoute, recommend, takeSnapshot } from './model-router.mjs';
import { usageDir } from './usage-pace.mjs';

export const AUDIT_VERSION = 1;
export const MAX_PER_RUN = 25;
const DAY_MS = 86_400_000;
export const OBSERVE_SKIP = Object.freeze(['not_fresh_local', 'not_started', 'observer_off', 'settings_invalid', 'dry_run',
  'before_activation', 'outside_window']);

export const storeDir = (dir = usageDir()) => join(dir, 'model-router-observer');
export const auditFile = (slug, dir = usageDir()) => join(storeDir(dir), `${slug}.jsonl`);

const isoTime = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT/.test(s) && Number.isFinite(Date.parse(s));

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
const lines = (text) => text.split('\n').flatMap((l) => { try { const d = l ? JSON.parse(l) : null; return plain(d) ? [d] : []; } catch { return []; } });
export function auditLines(slug, dir = usageDir()) {
  try { return lines(readFileSync(auditFile(slug, dir), 'utf8')).filter((l) => l.v === AUDIT_VERSION && typeof l.attempt === 'string'); } catch { return []; }
}
function appendAudit(slug, dir, line) {
  const path = auditFile(slug, dir);
  withDirLock(`${path}.lock`, () => appendFileSync(path, `${JSON.stringify(line)}\n`));
}
// Removes every repo's audit lines written before `cutoff`.  -> how many
function pruneStore(dir, cutoff) {
  let n = 0;
  let names = [];
  try { names = readdirSync(storeDir(dir)).filter((f) => f.endsWith('.jsonl')); } catch { return 0; }
  for (const name of names) {
    const path = join(storeDir(dir), name);
    n += withDirLock(`${path}.lock`, () => {
      const all = readFileSync(path, 'utf8').split('\n').filter(Boolean);
      const kept = all.filter((l) => { try { return Date.parse(JSON.parse(l).at) >= cutoff; } catch { return false; } });
      if (kept.length !== all.length) writeTextAtomic(path, kept.length ? `${kept.join('\n')}\n` : '');
      return all.length - kept.length;
    });
  }
  return n;
}

// Each start recorded in `state`, oldest first: its launch line as read, with its ticket.
function starts(state) {
  let keys = [];
  try { keys = readdirSync(join(state, 'workers')).filter((f) => f.endsWith('.launch.jsonl')).map((f) => f.slice(0, -'.launch.jsonl'.length)); } catch { return []; }
  return keys.filter((k) => SAFE_ID.test(k)).flatMap((k) => launchEvidence(state, k).launches.map((l) => ({ ...l, ticket: k })))
    .filter((l) => Number.isFinite(Date.parse(l.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// ---- observing ----------------------------------------------------------------------------------
// The skip a start gets before any request, or null.
function skipOf(start, cfg, dry) {
  if (start.kind !== 'fresh') return 'not_fresh_local';
  if (start.outcome !== 'spawned') return 'not_started';
  if (cfg.off) return cfg.off;
  if (dry) return 'dry_run';
  const at = Date.parse(start.at);
  if (at < cfg.observe.activatedAt) return 'before_activation';
  if (cfg.observe.until != null && at >= cfg.observe.until) return 'outside_window';
  return null;
}

const decisionOf = (d) => ({
  decision_id: d.decision_id, policy_digest: d.policy_digest, snapshot: d.snapshot, fallback: d.fallback.route,
  control: { route: d.control.route, reason: d.control.reason },
  jev: { status: d.jev.status, route: d.jev.route ?? null, reason: d.jev.reason, ...(d.jev.rule ? { rule: d.jev.rule } : {}) },
  diverges: d.diverges,
});

// One start observed.  -> its audit line
async function observeOne(start, { cfg, slug, dir, fetch, now, snapshotOpts }) {
  const base = { v: AUDIT_VERSION, at: new Date(now()).toISOString(), attempt: start.attempt, ticket: start.ticket, session: start.session,
    start_at: start.at, case_revision: start.case_revision, projection: completeness(start.pilot) };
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
  const snapshot = takeSnapshot(loaded, { now: now(), startedAt: Date.parse(start.at), ...snapshotOpts });
  const d = recommend({ policy: loaded, snapshot, assessment, fallback, work: 'build', ticket: start.ticket });
  return { ...base, status: 'observed', assessment_key: key, assessment: d.assessment, decision: { ...decisionOf(d), provenance: snapshot.provenance } };
}

// One run over `state`'s starts.  -> { observed, skipped, left, pruned } | { busy: true } | { error }
//   opts: dir (the usage dir), dry, fetch, now, slug, snapshotOpts (takeSnapshot's options), max
export async function observe(state = stateDir(), { dir = usageDir(), dry = false, fetch = globalThis.fetch, now = Date.now, slug = repoSlug(),
  snapshotOpts = {}, max = MAX_PER_RUN } = {}) {
  try { mkdirSync(storeDir(dir), { recursive: true }); } catch (e) { return { error: `the observer store cannot be made: ${e.code ?? e.message}` }; }
  const lock = join(storeDir(dir), `${slug}.lock`);
  let got;
  try { got = tryLock(lock); } catch (e) { return { error: `the observer lock cannot be taken: ${e.code ?? e.message}` }; }
  if (got !== true) return { busy: true };
  try {
    const cfg = observeSettings(dir);
    const cutoff = cfg.observe ? now() - cfg.observe.retentionDays * DAY_MS : -Infinity;
    const done = new Set(auditLines(slug, dir).filter((l) => !l.dry_run).map((l) => l.attempt));
    const todo = starts(state).filter((s) => !done.has(s.attempt) && Date.parse(s.at) >= cutoff);
    const out = { observed: 0, skipped: 0, left: Math.max(0, todo.length - max), pruned: null };
    for (const start of todo.slice(0, max)) {
      const skip = skipOf(start, cfg, dry);
      const line = skip
        ? { v: AUDIT_VERSION, at: new Date(now()).toISOString(), attempt: start.attempt, ticket: start.ticket, session: start.session,
          start_at: start.at, case_revision: start.case_revision, projection: completeness(start.pilot), status: 'skipped', skip, ...(dry ? { dry_run: true } : {}) }
        // eslint-disable-next-line no-await-in-loop
        : await observeOne(start, { cfg, slug, dir, fetch, now, snapshotOpts });
      appendAudit(slug, dir, line);
      out[line.status === 'observed' ? 'observed' : 'skipped'] += 1;
    }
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
      observation: !o ? 'none' : o.dry_run ? 'dry_run' : o.status,
      skip: o?.skip ?? null,
      assessment: o?.assessment ? { status: o.assessment.status, ...(o.assessment.reason ? { reason: o.assessment.reason } : {}), ...(o.assessment.cached !== undefined ? { cached: o.assessment.cached } : {}) } : null,
      assessment_key: o?.assessment_key ?? null,
      decision_id: o?.decision?.decision_id ?? null,
      snapshot: o?.decision?.snapshot ?? null,
      recommendations: o?.decision ? { fallback: o.decision.fallback, control: o.decision.control, jev: o.decision.jev, diverges: o.decision.diverges } : null,
    };
  });
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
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
