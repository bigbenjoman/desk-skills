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
//     "threshold": 0.6,
//     "activities": {"review": {"routes": ["codex/gpt-6.1-sol@codex:high"], "tools": ["bash"]}},
//     "sensitive": {"data_handling": ["zero-retention"]},
//     "allowance": {"reserve": 0.65, "band": 0.15},   (allowance-price.mjs ALLOWANCE_DEFAULTS, each optional)
//     "economics": {"value_of_time_gbp_per_hour": <n>, "allowance_rate": <n>, "order": ["<route id>", ...],
//                   "data_handling": {"claude": "no-training"}}}
// `economics` is optional, as is each field of it, and is the economic pick's alone (model-router-rank.mjs), whose
// candidates are the Models data's and not the ones here: the pounds an hour is worth, the pounds charged for each
// pound of API price drawn from a plan at its reserve line, the approved fixed order for when no score can be
// worked out, which adds no candidate, and how each provider handles data.
// `activities` and `sensitive` are optional, `activities` read by model-router-activity.mjs alone. An activity's
// `routes` are the only ones approved for it, in its static order, and its `tools`, `context_tokens` and
// `data_handling` stand in for the requirements'. One not named has no approved route, but for `build`,
// which every candidate may do. `sensitive` names the data handling a sensitive ticket may go to; without
// it no route may take one.
// Candidates are in the control's order. A rule's conditions all hold for it to match, `min` and `max`
// inclusive; rules are tried in order and the first whose route is eligible wins. The threshold gates
// complexity's confidence, the one answer that carries one; with a threshold set, a missing confidence
// is below it. An unknown field, a wrong type, a bad date (evidence verified at or after it expires
// included), a repeated route or a rule preferring a route no candidate names makes the whole policy
// invalid, never a default.
//
// A route id is `<provider>/<model>@<harness>:<effort>`, each part free of `/`, `@` and `:`, but that an endpoint
// subscription's model may be `<maker>/<model>`: its provider ends at the first slash.
//
// A candidate of provider `local` runs on a computer of the person's own, and alone carries
//   "local": {"licence": "MIT", "host": "studio", "host_key": "SHA256:…", "boundary": "owner-network", "context_tokens": 200000}
// its weights' licence, its host's pinned key, where its prompts may go (local-inference.mjs
// localProblems) and the context each agent has. A fact left out or null is not known, which excludes the
// route. Every local route is excluded as local_inactive besides: no setting here turns one on, and the
// configured fallback being one gives the Jev arm no route.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { isMain } from './is-main.mjs';
import { readQueue, readTriage } from './batch-state.mjs';
import { benchStanding, endpointGate, isEndpointModel, readResults } from './bench-gate.mjs';
import { armVendor, metered } from './bench-quota.mjs';
import { allowancePrice, allowanceSettings, codexAllowance, recordedAllowance, unknownPrice } from './allowance-price.mjs';
import { stable } from './desk-ci.mjs';
import { SAFE_ID, queueFile, stateDir, subscriptionsPath } from './desk-env.mjs';
import { callLogin, subscriptionOf } from './call-login.mjs';
import { loginOf } from './claude-logins.mjs';
import { VERCEL_TOKEN_PASS, isEndpointKind } from './endpoint-subscriptions.mjs';
import { endpointSubscriptions } from './go-usage.mjs';
import { localProblems } from './local-inference.mjs';
import { QUESTIONS, SKIP, assess, has, only, plain, settingsPath, unit } from './model-router-classify.mjs';
import { contextWindow } from './model-windows.mjs';
import { isFable } from './models-common.mjs';
import { readCatalog } from './codex-catalog.mjs';
import { codexReading } from './codex-login.mjs';
import { codexLogins } from './codex-usage.mjs';
import { readSubscriptions, subTitle, toolDefault } from './logins.mjs';
import { keyOf, readSnapshots } from './quota-snapshot.mjs';
import { creditSpentWhy, creditWhy } from './token-pass-usage.mjs';
import { fullWindow, newestReading, usageDir } from './usage-pace.mjs';
import { loginProbeLog } from './usage-probe.mjs';
import { workerEndpoint } from './worker-endpoint.mjs';

// Each classifier skip: a refusal to disclose (`skip`, the Jev arm has no candidate) or a failure to
// classify (`fallback`, the Jev arm takes the configured route).
export const SKIP_ROUTE = Object.freeze({
  shadow_off: 'skip', settings_invalid: 'skip', approval_absent: 'skip', approval_revoked: 'skip', approval_mismatch: 'skip',
  deadline_unset: 'skip', request_limit_unset: 'skip', billing_unverified: 'skip', overage_enabled: 'skip', quota_shared: 'skip',
  quota_unverified: 'skip', key_unreadable: 'fallback', projection_invalid: 'fallback', no_reservation: 'fallback',
  reservation_pending: 'fallback',
});
if (SKIP.some((s) => !Object.hasOwn(SKIP_ROUTE, s))) throw new Error('model-router: a classifier skip has no route in SKIP_ROUTE');

// Each activity: whether desk's own software does it (`only`) or tries first and a model takes what it
// cannot settle (`first`), whether it works on one fixed commit (`head`), and whether its model must
// come from another maker than the work's author (`independent`).
export const ACTIVITIES = Object.freeze({
  intake: { software: 'first' }, research: {}, planning: {}, build: {},
  review: { head: true, independent: true }, refutation: { head: true, independent: true },
  tests: { software: 'only', head: true }, repairs: {}, release: { software: 'only', head: true }, recovery: { software: 'first' },
});

const COMPLEXITY = Object.keys(QUESTIONS.complexity.criteria);
const PART = /^[A-Za-z0-9][A-Za-z0-9._[\]-]{0,63}$/;
const ROUTE = /^([^/@:]+)\/([^@:]+)@([^/@:]+):([^/@:]+)$/;

// Whether `model` is one a route on `provider` can name. A maker that is the provider itself is its name given twice.
const modelPart = (provider, model) => {
  const parts = model.split('/');
  return parts.length <= (isEndpointKind(provider) ? 2 : 1) && parts.every((p) => PART.test(p)) && !(parts.length > 1 && parts[0] === provider);
};

export const routeId = (r) => `${r.provider}/${r.model}@${r.harness}:${r.effort}`;
// A route id's parts, or null when it is not one.
export function parseRoute(id) {
  const m = typeof id === 'string' ? ROUTE.exec(id) : null;
  if (!m || ![m[1], m[3], m[4]].every((p) => PART.test(p)) || !modelPart(m[1], m[2])) return null;
  return { provider: m[1], model: m[2], harness: m[3], effort: m[4] };
}
// The route id of a session on record, or null where its model is not known or is not one a route can name.
export function routeOfRun({ provider, model, effort }) {
  if (!model) return null;
  const id = routeId({ provider, model: model.startsWith(`${provider}/`) ? model.slice(provider.length + 1) : model, harness: provider === 'codex' ? 'codex' : 'claude-code', effort: effort ?? 'default' });
  return parseRoute(id) ? id : null;
}
// The worker-model lever value a route runs: a bare model on Claude or Codex, `<provider>/<model>` elsewhere.
export const leverOf = (r) => (metered(r.provider) ? r.model : `${r.provider}/${r.model}`);

// Equal content, keys sorted, hashes equally.
const digest = (v) => createHash('sha256').update(stable(v)).digest('hex').slice(0, 16);

// ---- the policy ---------------------------------------------------------------------------------
const tokens = (a) => Array.isArray(a) && a.every((s) => typeof s === 'string' && PART.test(s)) && new Set(a).size === a.length;
export const isoTime = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT/.test(s) && Number.isFinite(Date.parse(s));

const isLocal = (r) => r?.provider === 'local';
const LOCAL_FACTS = ['licence', 'host', 'host_key', 'boundary', 'context_tokens'];
const contextTokens = (n) => Number.isInteger(n) && n > 0;
const checkLocal = (l) => only(l, LOCAL_FACTS) && Object.entries(l).every(([k, v]) => v === null || (k === 'context_tokens' ? contextTokens(v) : typeof v === 'string'));

function checkCandidate(c) {
  if (!only(c, ['provider', 'model', 'harness', 'effort', 'tools', 'data_handling', 'evidence', 'local'])) return null;
  if (c.local !== undefined && !(isLocal(c) && checkLocal(c.local))) return null;
  if (!['provider', 'harness', 'effort', 'data_handling'].every((k) => typeof c[k] === 'string' && PART.test(c[k]))) return null;
  if (typeof c.model !== 'string' || !modelPart(c.provider, c.model)) return null;
  if (!tokens(c.tools)) return null;
  const parts = { provider: c.provider, model: c.model, harness: c.harness, effort: c.effort };
  if (armVendor({ model: leverOf(parts) }) !== c.provider) return null;
  const e = c.evidence;
  if (e !== undefined && !(has(e, ['verified_at', 'expires_at']) && isoTime(e.verified_at) && isoTime(e.expires_at)
    && Date.parse(e.verified_at) < Date.parse(e.expires_at))) return null;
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

function checkActivity([name, a], routes) {
  if (!Object.hasOwn(ACTIVITIES, name) || ACTIVITIES[name].software === 'only') return false;
  if (!only(a, ['routes', 'tools', 'context_tokens', 'data_handling'])) return false;
  if (!Array.isArray(a.routes) || !a.routes.length || new Set(a.routes).size !== a.routes.length || !a.routes.every((r) => routes.has(r))) return false;
  return ['tools', 'data_handling'].every((k) => a[k] === undefined || tokens(a[k])) && (a.context_tokens === undefined || contextTokens(a.context_tokens));
}

const amount = (n) => Number.isFinite(n) && n >= 0;
const namedRoute = (id) => { const r = parseRoute(id); return !!r && !isFable(r.model); };
const checkEconomics = (e) => only(e, ['value_of_time_gbp_per_hour', 'allowance_rate', 'order', 'data_handling'])
  && ['value_of_time_gbp_per_hour', 'allowance_rate'].every((k) => e[k] === undefined || amount(e[k]))
  && (e.order === undefined || (Array.isArray(e.order) && e.order.length > 0 && new Set(e.order).size === e.order.length && e.order.every(namedRoute)))
  && (e.data_handling === undefined || (plain(e.data_handling) && Object.entries(e.data_handling).flat().every((s) => typeof s === 'string' && PART.test(s))));

// A router block checked.  -> { policy, digest } | { invalid: <why> }
export function checkPolicy(block) {
  if (block === undefined) return { invalid: 'policy_absent' };
  if (!only(block, ['requirements', 'candidates', 'rules', 'threshold', 'allowance', 'activities', 'sensitive', 'economics'])) return { invalid: 'policy_fields' };
  const q = block.requirements;
  if (!has(q, ['harnesses', 'tools', 'context_tokens', 'data_handling']) || !tokens(q.harnesses) || !tokens(q.tools)
    || !tokens(q.data_handling) || !contextTokens(q.context_tokens)) return { invalid: 'requirements' };
  if (!Array.isArray(block.candidates) || !block.candidates.length) return { invalid: 'candidates' };
  const candidates = block.candidates.map(checkCandidate);
  if (candidates.includes(null)) return { invalid: 'candidates' };
  const routes = new Set(candidates.map((c) => c.route));
  if (routes.size !== candidates.length) return { invalid: 'candidate_repeated' };
  const rules = block.rules ?? [];
  if (!Array.isArray(rules) || !rules.every((r) => checkRule(r, routes)) || new Set(rules.map((r) => r.id)).size !== rules.length) return { invalid: 'rules' };
  if (block.threshold !== undefined && !unit(block.threshold)) return { invalid: 'threshold' };
  const allowance = allowanceSettings(block.allowance);
  if (!allowance) return { invalid: 'allowance' };
  const { activities, sensitive, economics } = block;
  if (activities !== undefined && !(plain(activities) && Object.entries(activities).every((a) => checkActivity(a, routes)))) return { invalid: 'activities' };
  if (sensitive !== undefined && !(has(sensitive, ['data_handling']) && tokens(sensitive.data_handling))) return { invalid: 'sensitive' };
  if (economics !== undefined && !checkEconomics(economics)) return { invalid: 'economics' };
  // Each only where set, so a policy without them keeps the digest its recorded decisions carry.
  const policy = { requirements: q, candidates, rules, threshold: block.threshold ?? null, allowance, ...(activities ? { activities } : {}), ...(sensitive ? { sensitive } : {}),
    ...(economics ? { economics } : {}) };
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
// A Claude or Codex route's allowance from its login's newest local reading, with no probe: a Claude
// login's from its own recent worker logs and its own usage probe's output, a Codex login's from its
// own session logs (codex-login.mjs codexReading). A window at its limit before its reset makes it
// exhausted (for Codex, one its log marks limited too); a reading with no window at its limit is ok; no
// reading at all is unread.
//   opts: claude, codex: `(now) -> reading`, Claude's in newestReading's shape, or { missing: why }
//   where no login here can run it; Codex's codexReading's
//
// The Claude login read is the one this repo's new workers start on, picked by call-login.mjs
// callLogin as the pass picks it for a call whose model is fixed, which every route's is: the repo's
// subscription, or, with no subscriptions file or a subscription that is the caller's own login, the
// caller's own login (CLAUDE_CONFIG_DIR). A repo that codes on a Codex or endpoint subscription, for which
// callLogin runs no Claude call, is read on this computer's Claude default (`other`): the reading starts
// nothing. A subscription naming an account no login here is signed in to has no login to run on.
//   -> { login } or { missing: why }
export function claudeRouteLogin({ env = process.env, now = Date.now(), call = callLogin, other = claudeBesideCoding } = {}) {
  const c = call({ env, now, fixed: true });
  if (!c.refuse) return { login: c.login ?? loginOf(env.CLAUDE_CONFIG_DIR) };
  const login = other();
  return login ? { login } : { missing: c.refuse };
}
// The Claude login call-login.mjs subscriptionOf gives this repo, null where the subscriptions file has errors.
function claudeBesideCoding() {
  const subs = readSubscriptions(subscriptionsPath());
  return subs.errors.length ? null : subscriptionOf(subs, {}).login;
}
// A Claude login's newest reading: its worker logs across every state directory and its own probe's
// output.
//   opts: dir (the usage directory), dirs (the state directories; usage-pace.mjs stateDirs when absent)
export const loginReading = ({ login, now, dir = usageDir(), dirs }) =>
  newestReading({ dirs, files: [loginProbeLog(dir, login)], login, now });
//   opts: route (claudeRouteLogin's answer), read: `({ login, now }) -> reading` (loginReading)
export function claudeRouteReading(now, { route = claudeRouteLogin({ now }), read = loginReading } = {}) {
  return route.missing ? { missing: route.missing } : read({ login: route.login, now });
}
const claudeReading = (now) => claudeRouteReading(now);
const codexDefaultLogin = () => toolDefault(readSubscriptions(subscriptionsPath()), 'codex') ?? codexLogins()[0] ?? null;
function codexDefaultReading(now) {
  const login = codexDefaultLogin();
  return login?.dir ? codexReading(login, now) : null;
}
// A Codex route's window as its login's own model catalog gives it, where it does.  -> { context_tokens } | {}
function catalogWindow(c) {
  const dir = c.provider === 'codex' ? codexDefaultLogin()?.dir : null, tokens = dir ? readCatalog({ CODEX_HOME: dir }).contexts?.[c.model] : null;
  return tokens ? { context_tokens: tokens } : {};
}
const resetAt = (s) => new Date(s * 1000).toISOString();
const someWindow = (r) => !!(r && (r.five_hour || r.seven_day));
// Each standing carries `price`, the plan's allowance priced from the same reading (allowance-price.mjs
// allowancePrice, under `pricing`, its settings). Nothing here or in eligibility reads it.
export function subscriptionStanding(c, at, { claude = claudeReading, codex = codexDefaultReading, pricing } = {}) {
  if (c.provider === 'codex') {
    const r = codex(at);
    const price = allowancePrice(codexAllowance(r?.reading), at, pricing);
    if (!someWindow(r?.reading)) return { allowance: 'unread', price };
    return r.until != null && r.until * 1000 > at ? { allowance: 'exhausted', why: `at its limit until ${resetAt(r.until)}`, resets_at: resetAt(r.until), price } : { allowance: 'ok', price };
  }
  const reading = claude(at);
  if (reading?.missing) return { allowance: 'no_login', why: reading.missing, price: unknownPrice('no_login') };
  const price = allowancePrice(reading, at, pricing);
  if (!someWindow(reading)) return { allowance: 'unread', price };
  const asOf = Number.isFinite(reading.at) ? { as_of: new Date(reading.at).toISOString() } : {};
  const full = fullWindow(reading, at);
  return full ? { allowance: 'exhausted', why: `the ${full.type} window is at ${full.pct}% until ${resetAt(full.resetsAt)}`, resets_at: resetAt(full.resetsAt), ...asOf, price } : { allowance: 'ok', ...asOf, price };
}

// Endpoint subscription `sub`'s row of the daily quota snapshot, the last recorded by `at`: its provider is never asked.
const recordedRow = (sub, at, snapshots) => (sub ? snapshots.filter((r) => keyOf(r) === keyOf(sub) && Date.parse(r.at) <= at).at(-1) : undefined);
// The credit of Token Pass subscription `sub` as that row has it. One read longer ago than CREDIT_MAX_AGE_MS, or whose
// credit has reset since, says nothing about now.
const CREDIT_MAX_AGE_MS = 48 * 60 * 60 * 1000;
function creditStanding(sub, at, { snapshots, pricing }) {
  const off = (why) => ({ allowance: 'unusable', why: `${subTitle(sub)}: ${why}` });
  const row = recordedRow(sub, at, snapshots);
  if (!row?.credit) return off('no credit reading is recorded');
  const { remaining_usd: remaining, granted_usd: granted, resets_at: resets, why } = row.credit;
  const readAt = Date.parse(row.read_at ?? row.at);
  if (at - readAt > CREDIT_MAX_AGE_MS) return off(`its newest credit reading is from ${row.read_at ?? row.at}, too old to go by`);
  if (resets != null && Date.parse(resets) <= at) return off(`its credit has reset since it was read at ${row.read_at}`);
  const check = why ? { state: 'error', why } : { state: 'accepted', credit: { remaining, granted, resetsAt: resets == null ? null : Date.parse(resets) / 1000 } };
  const short = creditWhy(check);
  const as_of = new Date(readAt).toISOString();
  if (!short) return { allowance: 'ok', as_of, price: allowancePrice(recordedAllowance(row), at, pricing) };
  return creditSpentWhy(check) ? { allowance: 'exhausted', why: `${subTitle(sub)}: ${short}`, ...(resets == null ? {} : { resets_at: resets }), as_of } : off(short);
}
// A Token Pass route's standing: its bench row, then the first subscription set to be used that has its key file and
// credit over the reserve, else why the first of them has not.
function tokenPassStanding(lever, at, { rows, results, providers, subs, snapshots, pricing }) {
  const st = benchStanding(lever, rows ?? readResults(results));
  if (!st.passed) return { allowance: 'unread', bench: 'unpassed', why: `waiting on the bench: ${st.why}` };
  const mine = (subs ?? endpointSubscriptions()).filter((s) => s.tool === VERCEL_TOKEN_PASS.kind && s.rule !== 'off');
  if (!mine.length) return { allowance: 'unusable', bench: 'passed', why: `no ${VERCEL_TOKEN_PASS.label} subscription here is set to be used` };
  const recorded = snapshots ?? readSnapshots();
  const each = mine.map((sub) => {
    const { why } = workerEndpoint(lever, { providers, keyFile: sub.dir });
    return why ? { allowance: 'unusable', why } : creditStanding(sub, at, { snapshots: recorded, pricing });
  });
  return { ...(each.find((s) => s.allowance === 'ok') ?? each[0]), bench: 'passed' };
}

// A candidate's standing read now from local files, with no probe. An endpoint model's through the gate
// the pass draws endpoint models by (bench-gate.mjs endpointGate, with worker-endpoint.mjs's key-file
// check): its bench row, key file and allowance ledger; a Token Pass one's by tokenPassStanding, which that
// gate has no guard for. Either's allowance is priced from the quota snapshot's row of the subscription whose key it
// was judged by. A Claude or Codex route's by subscriptionStanding.
//   opts: rows (the bench results, read when absent), results, providers, readings ({ claude, codex }:
//   each `(now) -> reading`, for subscriptionStanding), pricing (the policy's allowance settings), subs and
//   snapshots (the endpoint subscriptions and the quota snapshot's rows, read when absent), and the gate's plansOf, ledger, settings and env
// A local route has no allowance to read, and its host is never asked.
//   -> { allowance: 'ok' | 'exhausted' | 'unread' | 'unusable' | 'no_login' | 'none', bench?: 'passed' | 'unpassed', why?,
//        resets_at?: when an exhausted login's window or Token Pass credit resets (ISO), as_of?, price?: its plan's allowance, priced,
//        context_tokens?: a Codex model's window (catalogWindow) }
export function readStanding(c, at, { rows = null, results, providers, readings, pricing, subs, snapshots, ...opts } = {}) {
  if (isLocal(c)) return { allowance: 'none' };
  const lever = leverOf(c);
  if (!isEndpointModel(lever)) return { ...subscriptionStanding(c, at, { ...readings, pricing }), ...catalogWindow(c) };
  if (c.provider === VERCEL_TOKEN_PASS.kind) return tokenPassStanding(lever, at, { rows, results, providers, subs, snapshots, pricing });
  const endpointWhy = (v) => workerEndpoint(v, { providers }).why ?? null;
  const hold = endpointGate({ rows, results, endpointWhy, ...opts, now: at })(lever);
  if (!hold) {
    const { keyFile } = workerEndpoint(lever, { providers }).endpoint;
    const sub = (subs ?? endpointSubscriptions()).find((s) => s.dir === keyFile);
    return { allowance: 'ok', bench: 'passed', price: allowancePrice(recordedAllowance(recordedRow(sub, at, snapshots ?? readSnapshots())), at, pricing) };
  }
  if (hold.kind === 'bench') return { allowance: 'unread', bench: 'unpassed', why: hold.why };
  return { allowance: hold.kind === 'allowance' && !hold.unreadable ? 'exhausted' : 'unusable', bench: 'passed', why: hold.why };
}

// Where a route's eligibility evidence comes from, read with no probe, as of when and until when, and
// how it stands at the snapshot's time: `absent` with no evidence, `expired` past its expiry,
// `unverified` verified after the snapshot; its allowance reading `absent` where none was read. Its
// `allowance_price` is allowance-price.mjs allowancePrice's; an endpoint plan's is not worked out where its
// standing was not read as far as its allowance, and a local route has no plan to price.
//   -> { source, verified_at, expires_at, evidence, reading_as_of, reading, allowance_price }
function provenanceOf(c, s, at) {
  const e = c.evidence;
  const evidence = !e ? 'absent' : Date.parse(e.verified_at) > at ? 'unverified' : Date.parse(e.expires_at) <= at ? 'expired' : 'current';
  const endpoint = isEndpointModel(leverOf(c));
  // Only `ok` and `exhausted` come from an allowance actually read; `unusable` stops before it.
  const unread = !s || !['ok', 'exhausted'].includes(s.allowance);
  return {
    source: isLocal(c) ? 'local_policy' : endpoint ? 'endpoint_gate' : 'login_reading',
    verified_at: e?.verified_at ?? null, expires_at: e?.expires_at ?? null, evidence,
    reading_as_of: unread ? null : endpoint ? s.as_of ?? new Date(at).toISOString() : s.as_of ?? null,
    reading: unread ? 'absent' : 'read',
    allowance_price: s?.price ?? unknownPrice(isLocal(c) ? 'local_route' : endpoint ? 'endpoint_plan' : 'no_reading'),
  };
}

// One timestamped reading of every candidate's standing, which both arms judge eligibility against. A
// standing that cannot be read (a key file that will not open, say) leaves that route unusable, never
// the snapshot unmade. With `startedAt` (a start's time), a snapshot taken at or after it is `observational`:
// what stood when it was taken, never what stood when that start launched.
//   -> { id, at, policy_digest, timing: 'observational' | 'launch' | null, routes: { <route id>: <standing> },
//        provenance: { <route id>: provenanceOf } }
//   opts: now, startedAt (ms), standing (readStanding), and readStanding's own options
export function takeSnapshot({ policy, digest: policyDigest }, { now = Date.now(), startedAt = null, standing = readStanding, ...opts } = {}) {
  const at = new Date(now).toISOString();
  const rows = opts.rows ?? (policy.candidates.some((c) => isEndpointModel(leverOf(c))) ? readResults(opts.results) : []);
  const read = (c) => { try { return standing(c, now, { ...opts, rows, pricing: policy.allowance }); } catch (e) { return { allowance: 'unusable', why: e.message }; } };
  const routes = Object.fromEntries(policy.candidates.map((c) => [c.route, read(c)]));
  const provenance = Object.fromEntries(policy.candidates.map((c) => [c.route, provenanceOf(c, routes[c.route], now)]));
  const timing = Number.isFinite(startedAt) ? (now >= startedAt ? 'observational' : 'launch') : null;
  return { id: digest({ policy_digest: policyDigest, at, timing, routes, provenance }), at, policy_digest: policyDigest, timing, routes, provenance };
}

// A route's window: a candidate of the Models data's as its route there gives it, a local one's as the policy
// does, a Claude model's from its family and version, and any other model's as model-windows.json records it
// under `<provider>/<model>`, else, for Codex, as its standing `s` has it.
const windowOf = (c, s) => (isLocal(c) ? c.local?.context_tokens ?? null : c.context_tokens ?? contextWindow(c.provider === 'claude' ? c.model : `${c.provider}/${c.model}`) ?? s?.context_tokens ?? null);

// `login` and `password` may hold a break of their own, as `LogInForm` does once split into `Log-In-Form`.
const SENSITIVE = /(^|[^a-z])(o?auth|authentication|authorization|log[-_]?ins?|credentials?|secrets?|pass[-_]?words?|payments?|billing|legal|privacy|permissions?|migrations?)([^a-z]|$)/i;
// A path with a break wherever its case starts a new word: `useAuth.ts` as `use-Auth.ts`, `JWTAuth` as `JWT-Auth`.
const wordsApart = (path) => path.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])([A-Z][a-z])/g, '$1-$2');
// Whether a triage record's planned files touch sensitive ground.  -> 'sensitive' | 'ordinary' | 'unknown'
// with no record, or none that names its files
export function sensitivityOf(record) {
  const files = record?.files_in_scope;
  if (!Array.isArray(files) || !files.length || !files.every((f) => typeof f === 'string')) return 'unknown';
  // As written too: `PASSword.ts` splits inside its word, as `PAS-Sword`.
  return files.some((f) => SENSITIVE.test(f) || SENSITIVE.test(wordsApart(f))) ? 'sensitive' : 'ordinary';
}

// Each candidate in order, eligible or excluded with every reason, judged at the snapshot's time, for a
// ticket of `sensitivity` (sensitivityOf's; null judges none). The
// reasons, in the order checked: not_in_snapshot, evidence_missing, evidence_unverified (verified after
// the snapshot), evidence_expired, bench_unpassed, endpoint_unusable, harness_unsupported,
// tools_unknown (it names none) or tools_insufficient, context_unknown, context_insufficient,
// handling_unknown (a candidate of the Models data whose provider the policy's `economics` names no handling for) or handling_disallowed, sensitive_disallowed (the
// ticket is sensitive, or not known not to be, and the policy's `sensitive` does not name how the route
// handles data), model_prohibited (any
// Fable), spend_unapproved (a provider that is no plan of the person's, so paid per use), login_missing,
// allowance_exhausted, then for a local route licence_unknown, host_unpinned, boundary_unknown and
// local_inactive, which every local route has. A Claude route this repo's subscription has no login here to run on is
// login_missing. A Claude or Codex route whose login has a window at its limit is allowance_exhausted,
// read from that login's newest local reading. An eligible one with no local reading at all carries the caveat
// allowance_unread: only a probe, which this does not run, would read it.
export function eligibility(policy, snapshot, { sensitivity = null } = {}) {
  const at = Date.parse(snapshot.at);
  const q = policy.requirements;
  return policy.candidates.map((c) => {
    const s = snapshot.routes?.[c.route];
    const why = [];
    if (!s) why.push('not_in_snapshot');
    if (!c.evidence) why.push('evidence_missing');
    else if (Date.parse(c.evidence.verified_at) > at) why.push('evidence_unverified');
    else if (Date.parse(c.evidence.expires_at) <= at) why.push('evidence_expired');
    if (s?.bench === 'unpassed') why.push('bench_unpassed');
    if (s?.allowance === 'unusable') why.push('endpoint_unusable');
    if (!q.harnesses.includes(c.harness)) why.push('harness_unsupported');
    if (!c.tools.length) why.push('tools_unknown');
    else if (!q.tools.every((t) => c.tools.includes(t))) why.push('tools_insufficient');
    const window = windowOf(c, s);
    if (window == null) why.push('context_unknown');
    else if (window < q.context_tokens) why.push('context_insufficient');
    if (c.data_handling == null) why.push('handling_unknown');
    else if (!q.data_handling.includes(c.data_handling)) why.push('handling_disallowed');
    if (sensitivity !== null && sensitivity !== 'ordinary' && !policy.sensitive?.data_handling.includes(c.data_handling)) why.push('sensitive_disallowed');
    if (isFable(c.model)) why.push('model_prohibited');
    if (!metered(c.provider) && !isEndpointKind(c.provider) && !isLocal(c)) why.push('spend_unapproved');
    if (s?.allowance === 'no_login') why.push('login_missing');
    if (s?.allowance === 'exhausted') why.push('allowance_exhausted');
    if (isLocal(c)) why.push(...localProblems(c.local), 'local_inactive');
    const caveats = s?.allowance === 'unread' && s.bench !== 'unpassed' ? ['allowance_unread'] : [];
    return { route: c.route, eligible: !why.length, excluded: why, caveats };
  });
}

// ---- the two arms -------------------------------------------------------------------------------
const within = (v, b) => b === undefined || (typeof v === 'number' && (b.min === undefined || v >= b.min) && (b.max === undefined || v <= b.max));
const matches = (when, a) => (when.complexity === undefined || when.complexity.includes(a.complexity?.value))
  && within(a.ambiguity?.value, when.ambiguity) && within(a.verifiability?.value, when.verifiability);
const assessed = (a) => a?.status === 'assessed' && COMPLEXITY.includes(a.complexity?.value) && unit(a.ambiguity?.value) && unit(a.verifiability?.value);
// Why assessment `a` is not one to go by under `policy`, or null where it is.
export function unsure(policy, a) {
  if (!assessed(a)) return 'classification_unavailable';
  return policy.threshold != null && !(unit(a.complexity.confidence) && a.complexity.confidence >= policy.threshold) ? 'below_threshold' : null;
}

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
  const first = ranked.find((e) => e.eligible);
  // A fallback the snapshot does not find eligible is not recommended: the first eligible route in order
  // is, or none, marked `unqualified`.
  const fall = (reason) => {
    if (isLocal(parseRoute(fallback))) return { status: 'fallback', route: null, reason: 'local_inactive' };
    if (ranked.find((e) => e.route === fallback)?.eligible) return { status: 'fallback', route: fallback, reason };
    return { status: 'fallback', route: first?.route ?? null, reason, unqualified: true };
  };
  const why = unsure(policy, a);
  if (why) return fall(why);
  const eligible = new Set(ranked.filter((e) => e.eligible).map((e) => e.route));
  const rule = policy.rules.find((r) => eligible.has(r.prefer) && matches(r.when, a));
  if (rule) return { status: 'recommended', route: rule.prefer, reason: 'rule', rule: rule.id };
  return first ? { status: 'recommended', route: first.route, reason: 'order' } : { status: 'recommended', route: null, reason: 'none_eligible' };
}

// Both arms' recommendations for one ticket.
//   opts: policy ({ policy, digest } from loadPolicy), snapshot (takeSnapshot), assessment (assess()'s
//   result, or null), fallback (the configured pre-draw route id), work ('build' is in scope), ticket,
//   sensitivity (the ticket's, as eligibility takes it)
//   -> { decision_id, ticket, policy_digest, snapshot: { id, at }, fallback, assessment, eligibility,
//        control, jev, diverges }
export function recommend({ policy: loaded, snapshot, assessment = null, fallback, work, ticket = null, sensitivity = null }) {
  const { policy, digest: policyDigest } = loaded;
  if (snapshot.policy_digest !== policyDigest) throw new Error('model-router: the snapshot was taken for another policy');
  const fb = parseRoute(fallback);
  if (!fb) throw new Error(`model-router: the fallback ${JSON.stringify(fallback)} is not a route id`);
  const ranked = eligibility(policy, snapshot, { sensitivity });
  const first = ranked.findIndex((e) => e.eligible);
  const control = first < 0 ? { route: null, reason: 'none_eligible' } : { route: ranked[first].route, reason: 'order', rank: first + 1 };
  const jev = jevArm(policy, ranked, assessment, fallback, work);
  let diverges = null;
  if (control.route && jev.route && control.route !== jev.route) diverges = jev.reason === 'rule' ? { rule: jev.rule } : { reason: jev.status };
  const parts = (r) => (r ? parseRoute(r) : null);
  const fbRow = ranked.find((e) => e.route === fallback);
  const out = {
    ticket, policy_digest: policyDigest, snapshot: { id: snapshot.id, at: snapshot.at, timing: snapshot.timing ?? null },
    fallback: { route: fallback, parts: fb, eligible: fbRow ? fbRow.eligible : null },
    assessment: assessmentOf(assessment), work: work ?? null,
    eligibility: ranked,
    control: { ...control, parts: parts(control.route) },
    jev: jev.status === 'skipped' ? jev : { ...jev, parts: parts(jev.route) },
    diverges,
  };
  return { decision_id: digest(out), ...out };
}

// Run by hand: `node model-router.mjs <TICKET> --fallback <route id>` assesses the ticket's triage
// record, takes a snapshot and prints both recommendations for a build.
if (isMain(import.meta.url, process.argv[1])) {
  const [key, flag, fallback, ...rest] = process.argv.slice(2);
  const usage = () => { console.error('usage: model-router.mjs <TICKET> --fallback <provider>/<model>@<harness>:<effort>'); process.exit(2); };
  if (!key || !SAFE_ID.test(key) || flag !== '--fallback' || !parseRoute(fallback) || rest.length) usage();
  const loaded = loadPolicy();
  if (loaded.invalid) { console.error(`model-router: no usable policy in ${settingsPath()}: ${loaded.invalid}`); process.exit(1); }
  const queue = existsSync(queueFile()) ? readQueue(queueFile()) : { tickets: {} };
  // A classifier that fails (its reservation lock or ledger unwritable) leaves the Jev arm on the fallback,
  // never the control unprinted.
  let assessment = null, record = null;
  try { record = readTriage(stateDir(), key); assessment = await assess(record, { ticket: queue.tickets?.[key] }); } catch (e) { console.error(`model-router: no assessment: ${e.message}`); }
  console.log(JSON.stringify(recommend({ policy: loaded, snapshot: takeSnapshot(loaded), assessment, fallback, work: 'build', ticket: key, sensitivity: sensitivityOf(record) })));
}
