// The shadow model router's recommendation: two deterministic picks of a worker route from the same
// eligibility snapshot. The control arm takes the first eligible candidate in the configured order; the
// Jev arm applies the configured routing rules to Jev's assessment (model-router-classify.mjs) and
// otherwise agrees with the control. Neither starts anything, and neither is the route a worker
// actually ran on: that is recorded beside the recommendation, never in it.
//
// The policy is the `router` block of model-router.json (the classifier's settings file), read and
// checked here on its own, so the control runs whatever the classifier's settings say:
//   "router": {
//     "requirements": {"harnesses": ["claude-code"], "tools": ["bash", "edit"], "context_tokens": 200000,
//                      "data_handling": ["no-training"]},
//     "candidates": [{"provider": "claude", "model": "claude-opus-5-5", "harness": "claude-code", "effort": "high",
//                     "tools": ["bash", "edit"], "data_handling": "no-training",
//                     "evidence": {"verified_at": "<ISO time>", "expires_at": "<ISO time>"}}, ...],
//     "rules": [{"id": "hard-builds", "when": {"complexity": ["high"], "ambiguity": {"max": 0.5}},
//                "prefer": "claude/claude-opus-5-5@claude-code:high"}],
//     "threshold": 0.6}
// Candidates are in the control's order. A rule's conditions all hold for it to match, `min` and `max`
// inclusive; rules are tried in order and the first whose route is eligible wins. The threshold gates
// complexity's confidence, the one answer that carries one; with a threshold set, a missing confidence
// is below it. An unknown field, a wrong type, a bad date, a repeated route or a rule preferring a route
// no candidate names makes the whole policy invalid, never a default.
//
// A route id is `<provider>/<model>@<harness>:<effort>`, each part free of `/`, `@` and `:`.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readQueue, readTriage } from './batch-state.mjs';
import { allowanceWhy, benchStanding, isEndpointModel, readResults } from './bench-gate.mjs';
import { armVendor, metered } from './bench-quota.mjs';
import { SAFE_ID, queueFile, stateDir } from './desk-env.mjs';
import { SKIP, assess, settingsPath } from './model-router-classify.mjs';
import { contextWindow } from './model-windows.mjs';
import { usageDir } from './usage-pace.mjs';
import { endpointAccount, workerEndpoint } from './worker-endpoint.mjs';

// Why a candidate is excluded, each checked in this order and all reported.
export const EXCLUDE = Object.freeze(['not_in_snapshot', 'evidence_missing', 'evidence_expired', 'bench_unpassed', 'endpoint_unusable',
  'harness_unsupported', 'tools_insufficient', 'context_unknown', 'context_insufficient', 'handling_disallowed', 'allowance_exhausted']);
// What an eligible candidate carries without being excluded: a Claude or Codex login's allowance is read
// only by a probe, which this does not run.
export const CAVEAT = Object.freeze(['allowance_unread']);
export const JEV_SKIP = Object.freeze(['disclosure_denied', 'out_of_scope']);
export const JEV_FALLBACK = Object.freeze(['classification_unavailable', 'below_threshold']);

// Each classifier skip: a refusal to disclose (`skip`, the Jev arm has no candidate) or a failure to
// classify (`fallback`, the Jev arm takes the configured route).
export const SKIP_ROUTE = Object.freeze({
  shadow_off: 'skip', settings_invalid: 'skip', approval_absent: 'skip', approval_revoked: 'skip', approval_mismatch: 'skip',
  deadline_unset: 'skip', request_limit_unset: 'skip', billing_unverified: 'skip', overage_enabled: 'skip', quota_shared: 'skip',
  quota_unverified: 'skip', key_unreadable: 'fallback', projection_invalid: 'fallback', no_reservation: 'fallback',
});
if (SKIP.some((s) => !Object.hasOwn(SKIP_ROUTE, s))) throw new Error('model-router: a classifier skip has no route in SKIP_ROUTE');

const COMPLEXITY = ['low', 'medium', 'high'];
const PART = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/;
const ROUTE = /^([^/@:]+)\/([^/@:]+)@([^/@:]+):([^/@:]+)$/;

export const routeId = (r) => `${r.provider}/${r.model}@${r.harness}:${r.effort}`;
// A route id's parts, or null when it is not one.
export function parseRoute(id) {
  const m = typeof id === 'string' ? ROUTE.exec(id) : null;
  if (!m || !m.slice(1).every((p) => PART.test(p))) return null;
  return { provider: m[1], model: m[2], harness: m[3], effort: m[4] };
}
// The worker-model lever value a route runs: a bare model on Claude or Codex, `<provider>/<model>` elsewhere.
export const leverOf = (r) => (metered(r.provider) ? r.model : `${r.provider}/${r.model}`);

// JSON with every object's keys sorted, so equal content hashes equally.
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
    : JSON.stringify(v));
const digest = (v) => createHash('sha256').update(canonical(v)).digest('hex').slice(0, 16);

// ---- the policy ---------------------------------------------------------------------------------
const plain = (o) => o && typeof o === 'object' && !Array.isArray(o);
const only = (o, keys) => plain(o) && Object.keys(o).every((k) => keys.includes(k));
const has = (o, keys) => only(o, keys) && keys.every((k) => Object.hasOwn(o, k));
const tokens = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string' && PART.test(s)) && new Set(a).size === a.length;
const unit = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1;
const isoTime = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT/.test(s) && Number.isFinite(Date.parse(s));

function checkCandidate(c) {
  if (!only(c, ['provider', 'model', 'harness', 'effort', 'tools', 'data_handling', 'evidence'])) return null;
  if (!['provider', 'model', 'harness', 'effort', 'data_handling'].every((k) => typeof c[k] === 'string' && PART.test(c[k]))) return null;
  if (!tokens(c.tools)) return null;
  const parts = { provider: c.provider, model: c.model, harness: c.harness, effort: c.effort };
  if (armVendor({ model: leverOf(parts) }) !== c.provider) return null;
  if (c.evidence !== undefined && !(has(c.evidence, ['verified_at', 'expires_at']) && isoTime(c.evidence.verified_at) && isoTime(c.evidence.expires_at))) return null;
  return { ...c, route: routeId(parts) };
}

const bound = (b) => only(b, ['min', 'max']) && Object.keys(b).length > 0 && Object.values(b).every(unit) && !(b.min > b.max);
function checkRule(r, routes) {
  if (!has(r, ['id', 'when', 'prefer']) || typeof r.id !== 'string' || !PART.test(r.id) || !routes.has(r.prefer)) return false;
  const w = r.when;
  if (!only(w, ['complexity', 'ambiguity', 'verifiability']) || !Object.keys(w).length) return false;
  if (w.complexity !== undefined && !(Array.isArray(w.complexity) && w.complexity.length && w.complexity.every((c) => COMPLEXITY.includes(c)))) return false;
  return ['ambiguity', 'verifiability'].every((k) => w[k] === undefined || bound(w[k]));
}

// A router block checked.  -> { policy, digest } | { invalid: <why> }
export function checkPolicy(block) {
  if (block === undefined) return { invalid: 'policy_absent' };
  if (!only(block, ['requirements', 'candidates', 'rules', 'threshold'])) return { invalid: 'policy_fields' };
  const q = block.requirements;
  if (!has(q, ['harnesses', 'tools', 'context_tokens', 'data_handling']) || !tokens(q.harnesses) || !tokens(q.tools)
    || !tokens(q.data_handling) || !Number.isInteger(q.context_tokens) || q.context_tokens <= 0) return { invalid: 'requirements' };
  if (!Array.isArray(block.candidates) || !block.candidates.length) return { invalid: 'candidates' };
  const candidates = block.candidates.map(checkCandidate);
  if (candidates.includes(null)) return { invalid: 'candidates' };
  const routes = new Set(candidates.map((c) => c.route));
  if (routes.size !== candidates.length) return { invalid: 'candidate_repeated' };
  const rules = block.rules ?? [];
  if (!Array.isArray(rules) || !rules.every((r) => checkRule(r, routes)) || new Set(rules.map((r) => r.id)).size !== rules.length) return { invalid: 'rules' };
  if (block.threshold !== undefined && !unit(block.threshold)) return { invalid: 'threshold' };
  const policy = { requirements: q, candidates, rules, threshold: block.threshold ?? null };
  return { policy, digest: digest(policy) };
}

// The policy in model-router.json now.  -> { policy, digest } | { invalid }
export function loadPolicy(dir = usageDir()) {
  const path = settingsPath(dir);
  if (!existsSync(path)) return { invalid: 'policy_absent' };
  let s;
  try { s = JSON.parse(readFileSync(path, 'utf8')); } catch { return { invalid: 'settings_unreadable' }; }
  return plain(s) ? checkPolicy(s.router) : { invalid: 'settings_unreadable' };
}

// ---- the eligibility snapshot -------------------------------------------------------------------
// A candidate's standing read now from local files, with no probe: an endpoint model's key file, bench
// row and allowance ledger (worker-endpoint.mjs, bench-gate.mjs); a Claude or Codex route is unread.
//   opts: rows (the bench results, read when absent), and worker-endpoint's providers, plansOf, ledger,
//   settings and env
//   -> { allowance: 'ok' | 'exhausted' | 'unread' | 'unusable', bench?: 'passed' | 'unpassed', why? }
export function readStanding(c, at, { rows = null, results, ...opts } = {}) {
  const lever = leverOf(c);
  if (!isEndpointModel(lever)) return { allowance: 'unread' };
  rows ??= readResults(results);
  const st = benchStanding(lever, rows);
  if (!st.passed) return { allowance: 'unread', bench: 'unpassed', why: st.why };
  const ep = workerEndpoint(lever, opts);
  if (ep.why) return { allowance: 'unusable', bench: 'passed', why: ep.why };
  const a = endpointAccount(lever, { rows, ...opts });
  if (a.why) return { allowance: 'unusable', bench: 'passed', why: a.why };
  const full = allowanceWhy(lever, a.standing, { ...opts, now: at });
  return full ? { allowance: 'exhausted', bench: 'passed', why: full } : { allowance: 'ok', bench: 'passed' };
}

// One timestamped reading of every candidate's standing, which both arms judge eligibility against.
//   -> { id, at, policy_digest, routes: { <route id>: <standing> } }
//   opts: now, standing (readStanding), and readStanding's own options
export function takeSnapshot({ policy, digest: policyDigest }, { now = Date.now(), standing = readStanding, ...opts } = {}) {
  const at = new Date(now).toISOString();
  const rows = opts.rows ?? (policy.candidates.some((c) => isEndpointModel(leverOf(c))) ? readResults(opts.results) : []);
  const routes = Object.fromEntries(policy.candidates.map((c) => [c.route, standing(c, now, { ...opts, rows })]));
  return { id: digest({ policy_digest: policyDigest, at, routes }), at, policy_digest: policyDigest, routes };
}

// Each candidate in order, eligible or excluded with every reason, judged at the snapshot's time.
export function eligibility(policy, snapshot) {
  const at = Date.parse(snapshot.at);
  const q = policy.requirements;
  return policy.candidates.map((c) => {
    const s = snapshot.routes?.[c.route];
    const why = [];
    if (!s) why.push('not_in_snapshot');
    if (!c.evidence) why.push('evidence_missing');
    else if (Date.parse(c.evidence.expires_at) <= at) why.push('evidence_expired');
    if (s?.bench === 'unpassed') why.push('bench_unpassed');
    if (s?.allowance === 'unusable') why.push('endpoint_unusable');
    if (!q.harnesses.includes(c.harness)) why.push('harness_unsupported');
    if (!q.tools.every((t) => c.tools.includes(t))) why.push('tools_insufficient');
    const window = contextWindow(leverOf(c));
    if (window == null) why.push('context_unknown');
    else if (window < q.context_tokens) why.push('context_insufficient');
    if (!q.data_handling.includes(c.data_handling)) why.push('handling_disallowed');
    if (s?.allowance === 'exhausted') why.push('allowance_exhausted');
    const caveats = s?.allowance === 'unread' && s.bench !== 'unpassed' ? ['allowance_unread'] : [];
    return { route: c.route, eligible: !why.length, excluded: why, caveats };
  });
}

// ---- the two arms -------------------------------------------------------------------------------
const within = (v, b) => b === undefined || (typeof v === 'number' && (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max));
const matches = (when, a) => (when.complexity === undefined || when.complexity.includes(a.complexity?.value))
  && within(a.ambiguity?.value, when.ambiguity) && within(a.verifiability?.value, when.verifiability);
const assessed = (a) => a?.status === 'assessed' && COMPLEXITY.includes(a.complexity?.value) && unit(a.ambiguity?.value) && unit(a.verifiability?.value);

// The assessment's codes, never its content beyond the answers the rules read.
function assessmentOf(a) {
  if (!plain(a) || typeof a.status !== 'string') return { status: 'absent' };
  const keep = ['status', 'reason', 'model', 'question_version', 'projection_version', 'cached'];
  const out = Object.fromEntries(keep.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
  if (assessed(a)) Object.assign(out, { complexity: a.complexity, ambiguity: a.ambiguity, verifiability: a.verifiability });
  return out;
}

function jevArm(policy, ranked, a, fallback, work) {
  if (work !== 'build') return { status: 'skipped', reason: 'out_of_scope' };
  if (a?.status === 'skipped' && SKIP_ROUTE[a.reason] !== 'fallback') return { status: 'skipped', reason: 'disclosure_denied' };
  const fall = (reason) => ({ status: 'fallback', route: fallback, reason });
  if (!assessed(a)) return fall('classification_unavailable');
  if (policy.threshold != null && !(unit(a.complexity.confidence) && a.complexity.confidence >= policy.threshold)) return fall('below_threshold');
  const eligible = new Set(ranked.filter((e) => e.eligible).map((e) => e.route));
  const rule = policy.rules.find((r) => eligible.has(r.prefer) && matches(r.when, a));
  if (rule) return { status: 'recommended', route: rule.prefer, reason: 'rule', rule: rule.id };
  const first = ranked.find((e) => e.eligible);
  return first ? { status: 'recommended', route: first.route, reason: 'order' } : { status: 'recommended', route: null, reason: 'none_eligible' };
}

// Both arms' recommendations for one ticket.
//   opts: policy ({ policy, digest } from loadPolicy), snapshot (takeSnapshot), assessment (assess()'s
//   result, or null), fallback (the configured pre-draw route id), work ('build' is in scope), ticket
//   -> { decision_id, ticket, policy_digest, snapshot: { id, at }, fallback, assessment, eligibility,
//        control, jev, diverges }
export function recommend({ policy: loaded, snapshot, assessment = null, fallback, work, ticket = null }) {
  const { policy, digest: policyDigest } = loaded;
  if (snapshot.policy_digest !== policyDigest) throw new Error('model-router: the snapshot was taken for another policy');
  const fb = parseRoute(fallback);
  if (!fb) throw new Error(`model-router: the fallback ${JSON.stringify(fallback)} is not a route id`);
  const ranked = eligibility(policy, snapshot);
  const first = ranked.findIndex((e) => e.eligible);
  const control = first < 0 ? { route: null, reason: 'none_eligible' } : { route: ranked[first].route, reason: 'order', rank: first + 1 };
  const jev = jevArm(policy, ranked, assessment, fallback, work);
  let diverges = null;
  if (control.route && jev.route && control.route !== jev.route) diverges = jev.reason === 'rule' ? { rule: jev.rule } : { reason: jev.status };
  const parts = (r) => (r ? parseRoute(r) : null);
  const fbRow = ranked.find((e) => e.route === fallback);
  const out = {
    ticket, policy_digest: policyDigest, snapshot: { id: snapshot.id, at: snapshot.at },
    fallback: { route: fallback, parts: fb, eligible: fbRow ? fbRow.eligible : null },
    assessment: assessmentOf(assessment), work: work ?? null,
    eligibility: ranked,
    control: { ...control, parts: parts(control.route) },
    jev: jev.status === 'skipped' ? jev : { ...jev, parts: parts(jev.route) },
    diverges,
  };
  return { decision_id: digest(out), ...out };
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
// Run by hand: `node model-router.mjs <TICKET> --fallback <route id>` assesses the ticket's triage
// record, takes a snapshot and prints both recommendations for a build.
if (isMain()) {
  const [key, flag, fallback, ...rest] = process.argv.slice(2);
  const usage = () => { console.error('usage: model-router.mjs <TICKET> --fallback <provider>/<model>@<harness>:<effort>'); process.exit(2); };
  if (!key || !SAFE_ID.test(key) || flag !== '--fallback' || !parseRoute(fallback) || rest.length) usage();
  const loaded = loadPolicy();
  if (loaded.invalid) { console.error(`model-router: no usable policy in ${settingsPath()}: ${loaded.invalid}`); process.exit(1); }
  const queue = existsSync(queueFile()) ? readQueue(queueFile()) : { tickets: {} };
  const assessment = await assess(readTriage(stateDir(), key), { ticket: queue.tickets?.[key] });
  console.log(JSON.stringify(recommend({ policy: loaded, snapshot: takeSnapshot(loaded), assessment, fallback, work: 'build', ticket: key })));
}
