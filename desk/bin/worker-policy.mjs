// Only qualified local Claude, Codex and fixed-model Go and Token Pass routes may launch.
// Unverified adapters, including cloud, remain held regardless of quota.
import { readCatalog } from './codex-catalog.mjs';
import { approvedLogin } from './checkpoint.mjs';
import { claudeModel, ownModelVar } from './claude-policy.mjs';
import { START_LIMIT_MS, mismatchFile } from './codex-holds.mjs';
import * as E from './desk-env.mjs';
import { VERCEL_TOKEN_PASS, isEndpointKind, servesModel, splitModel } from './endpoint-subscriptions.mjs';
import { readFallbackState } from './fallback-state.mjs';
import * as L from './logins.mjs';
import { vendorKind, vendorWord } from './machine.mjs';
import { codexGranted } from './router-codex.mjs';
import { existsSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, resolve } from 'node:path';

export const FIXED_MODEL = 'gpt-6.1-sol';
const nativeModelPattern = /^gpt-[0-9]+\.[0-9]+-(sol|astra|terra|luna)$/;
export const isFixedNativeModel = (model) => nativeModelPattern.test(model ?? '');
const isFixedGoModel = (model) => /^opencode-go\/[a-z0-9.-]+$/i.test(model ?? '') && !/fable/i.test(model ?? '');
// A Token Pass model names its maker after the provider: vercel-token-pass/zai/glm-5.3.
const isFixedTokenPassModel = (model) => /^vercel-token-pass\/[a-z0-9.-]+\/[a-z0-9.-]+$/i.test(model ?? '') && !/fable/i.test(model ?? '');
export const isFixedEndpointModel = (model) => isFixedGoModel(model) || isFixedTokenPassModel(model);
export const HOLD = 'Worker held: a fixed non-Fable model cannot be verified';
export const claudeHold = () => HOLD;

// Resolve the configured coding subscription. An alternate route may never be
// supplied by an environment override, a retry, an exhausted quota or a probe:
// movedRoute, for a Token Pass pin alone, recordedRoute, for a ticket already under way, and approvedRoute and
// routerRoute, on the owner's approval, are the exceptions.
export function configuredRoute() {
  try {
    const subs = L.readSubscriptions(E.subscriptionsPath());
    if (subs.errors.length || !E.parseConfig().exists) return null;
    return E.thisRepoSubscription(L, subs, {});
  } catch { return null; }
}

// The repo is pinned to a Token Pass subscription by its own row, not by the coding default.
export const pinnedToTokenPass = (route) => route?.source === 'row' && route.go?.tool === VERCEL_TOKEN_PASS.kind;

// Why this repo's work may not move to Codex, or null: its config §3 codex-review must be `yes`.
export function codexRefused() {
  let v;
  try { v = E.permission('codex-review'); } catch { v = 'not readable'; }
  return v === 'yes' ? null : `is not allowed here (config §3 codex-review is ${v})`;
}

// The route onto fallback vendor `vendor`: its subscription and model as set up now, where this repo's
// config §3 allows it.   -> { go } | { codex }, as configuredRoute gives them, or null
export function vendorRoute(vendor, subs = L.readSubscriptions(E.subscriptionsPath())) {
  const sub = subs.errors?.length ? null : L.fallbackSubscription(subs, vendor);
  if (!sub) return null;
  if (vendor === 'codex') return codexRefused() ? null : { codex: sub };
  const kind = vendorKind(vendor);
  return servesModel(kind, sub.model) && !E.endpointModelWhy(kind, sub.model) ? { go: sub } : null;
}

// Whether `ticket` is the key of the batch base's own worker (a base fix, epic review or check try).
const onBase = (ticket) => { try { const base = ticket ? E.batchBase() : null; return !!base && ticket === E.baseFixKey(base); } catch { return false; } };

// Where new work of a repo pinned to Token Pass `route` moved to, as the pass recorded it, its credit used
// up (fallback-state.mjs `pinned`). The record names only the vendor: the pin, the setting, the order and
// that vendor's subscription and permission are read again here, so neither the record nor the
// environment supplies a key, a login or a model. The batch base's worker (`ticket` its key) goes
// to `base_to` where the record has one, as it never moves to Codex.   -> vendorRoute's, or null
export function movedRoute(route, ticket = null) {
  try {
    if (!pinnedToTokenPass(route)) return null;
    const { pinned } = readFallbackState();
    const { on, order } = E.vendorFallback();
    const to = onBase(ticket) ? pinned?.base_to ?? pinned?.to : pinned?.to;
    if (!to || pinned.key_file !== route.go.dir || !on || !order.includes(to)) return null;
    return vendorRoute(to);
  } catch { return null; }
}

// The endpoint vendor queue row `t` records its last session on, other than the one its repo is pinned to
// (`route`), or null. A Codex one is not given: a later stage never runs on Codex.
export function recordedVendor(t, route) {
  const kind = splitModel(t?.login?.go?.model).provider;
  return isEndpointKind(kind) && kind !== route?.go?.tool ? vendorWord(kind) : null;
}

const REMOVED = "is no longer one of this computer's subscriptions";
const nameOf = (s) => `${L.KIND_LABEL[s.tool] ?? s.tool} ${s.name}`;
// The folder of the Claude login queue row `t`'s last session ran on, `on` the login it records, or undefined
// where neither the row nor spawn-worker.sh recorded one.
function claudeDirOf(t, on) {
  const dir = on || t.session_id ? E.rowLoginDir(E.stateDir(), { key: t.key, login: on }, false) : false;
  return dir === false ? undefined : resolve(dir || join(E.HOME, '.claude'));
}
// Why Claude login `login` takes no session of a ticket recorded on account `email` there, or null. A folder
// bound to an account takes one only while it is signed in to it (logins.mjs repoSubscription), and no folder
// takes one once it is signed in to another than the ticket's, bound to that one since or not.
function claudeWhy(login, email) {
  if (login.rule === 'off') return 'is off';
  const [live, bound, was] = [L.claudeAccount(login).email, login.account, email].map((e) => e?.toLowerCase());
  const want = bound && live !== bound ? bound : was && live && live !== was ? was : null;
  return want && (live ? `is signed in to ${live}, not ${want}` : `is not signed in to ${want}`);
}
// The Claude or endpoint subscription queue row `t` records its last session on, where that is not `route`, the
// repo's now: its later sessions stay there. The row names only which one: its folder, key file and model are
// read from the subscriptions `subs`, and `why` says what keeps it from a start now, or is null. Null for a
// ticket that started on `route` or on Codex, which no later session runs on, and in a repo pinned to Token
// Pass, whose later sessions leave the pin only for recordedVendor's.
//   -> { go, why, label } | { login, why, label } | null
export function startedOn(t, route, subs = L.readSubscriptions(E.subscriptionsPath())) {
  if (!t || !route || pinnedToTokenPass(route) || subs.errors?.length || !subs.exists || t.login?.codex) return null;
  const was = t.login?.go;
  if (was) {
    if (!was.key_file || was.key_file === route.go?.dir) return null;
    const sub = L.numbered(subs).find((s) => isEndpointKind(s.tool) && s.dir === was.key_file);
    if (!sub) return { go: { ...was, dir: was.key_file }, why: REMOVED, label: was.label ?? was.name ?? was.key_file };
    const row = servesModel(sub.tool, sub.model) ? E.endpointModelWhy(sub.tool, sub.model) : null;
    const why = !servesModel(sub.tool, sub.model) ? 'has no model it can code with' : row && `is not allowed for this repo (${row})`;
    return { go: sub, why, label: nameOf(sub) };
  }
  // A cloud session's login is kept apart from a local one's (start-cloud.mjs).
  const on = t.login ?? t.cloud?.login ?? null;
  // With no login on the row, a Codex repo's ticket had its one Claude session by approval (approvedRoute).
  if (!on && route.codex) return null;
  const dir = claudeDirOf(t, on);
  if (!dir || dir === route.login?.dir) return null;
  const removed = subs.removed?.some((r) => r.tool === 'claude' && r.dir === dir);
  const login = removed ? null : L.toolLogins('claude', subs).find((l) => l.dir === dir);
  const name = on?.name ?? dir;
  if (!login) return { login: { tool: 'claude', name, dir }, why: REMOVED, label: `Claude ${name}` };
  return { login, why: claudeWhy(login, on?.email), label: nameOf(login) };
}

// `ticket`'s queue row, or for the batch base's worker one made from the queue's base_fix.
const rowOf = (ticket) => {
  const q = E.readQueueOrNull();
  if (!onBase(ticket)) return q?.tickets?.[ticket] ?? null;
  const b = q?.base_fix;
  return b ? { key: ticket, session_id: b.running, login: b.go ? { go: b.go } : b.login } : null;
};
// Where a later session of `ticket` runs once it started on another subscription than `route`, the repo's now:
// the one its own queue row records (startedOn), or, on a repo pinned to Token Pass, that row's endpoint
// vendor, read again as movedRoute reads its own. It needs no move recorded now, as credit coming back clears
// that record.   -> { go } | { login } | null
export function recordedRoute(route, ticket) {
  try {
    if (!ticket) return null;
    const row = rowOf(ticket);
    const vendor = pinnedToTokenPass(route) ? recordedVendor(row, route) : null;
    if (vendor) return vendorRoute(vendor);
    const was = startedOn(row, route);
    return was && !was.why ? was : null;
  } catch { return null; }
}

// Whether the subscription this repo codes on is no longer `was`, the one a pass read as it began: a start
// planned on `was` is then refused for that. False where it cannot be read now.
export function routeMoved(was, now = configuredRoute()) {
  const of = (r) => { const s = r.go ?? r.codex ?? r.login; return s ? `${s.tool} ${s.dir} ${r.go?.model ?? ''}` : null; };
  return !!was && !!now && of(was) !== of(now);
}

// Where a repo that codes on Codex may run one Claude session of `ticket`: the login its owner approved for
// an interrupted build's checkpoint (checkpoint.mjs approvedLogin), as the ticket's queue row records it. The
// row gives only that login's name: its folder is read from the subscriptions.   -> { login } | null
export function approvedRoute(route, ticket) {
  try {
    if (!ticket || !route?.codex) return null;
    const to = approvedLogin(E.readQueueOrNull()?.tickets?.[ticket], { owner: E.configValue('github-handle') });
    const login = to && L.toolLogins('claude', L.readSubscriptions(E.subscriptionsPath())).find((l) => l.name === to && l.rule !== 'off');
    return login ? { login } : null;
  } catch { return null; }
}

// Where a repo that codes on Claude may start a Codex worker for the model router: its trial, or live routing
// (router-codex.mjs codexGranted), for `ticket` where one is given. The router's files name only the model: the login is
// read from the subscriptions, config §3 must allow it, and that login must code with that model.   -> { codex } | null
export function routerRoute(route, ticket = null, modelFor = nativeModel) {
  try {
    if (!route?.login) return null;
    const models = codexGranted(E.repoSlug(), ticket), to = models.length ? vendorRoute('codex') : null;
    return to && models.includes(modelFor(to.codex.dir)) ? to : null;
  } catch { return null; }
}

export function qualifiedRoute(route, home) {
  // Native Codex is the only adapter with a qualified local launch guard today.
  // A different configured method waits for its own qualification.
  return route?.codex?.rule !== 'off' && isAbsolute(home || '') && route?.codex?.dir === home;
}

// Resolve the selected adapter's native model, never a guessed CLI default. The
// config reader returns only a validated model and server names, never credentials.
export const nativeConfig = (home, cwd) => readNative(home, cwd).cfg ?? null;

const POLICY = 'worker-policy.mjs';
const SETTINGS = 'native-worker-config.py';
const no = (why, fix = null, policy = POLICY) => ({ refused: { policy, why, fix } });
// Why the settings check failed: its own `refused:` line, or, where it ended some other way, the kind of
// error alone. A review posts this, and any other line it prints may quote a path or a setting's value.
function settingsWhy(e) {
  if (e.code === 'ETIMEDOUT') return `its check did not finish in ${START_LIMIT_MS / 1000}s`;
  if (e.code === 'ENOENT') return 'python3 did not start';
  const err = String(e.stderr ?? '').trim();
  return /^refused: (.+)$/.exec(err)?.[1] ?? `its check failed (${/^\w+/.exec(err.split('\n').at(-1))?.[0] ?? 'no error text'})`;
}
// The person's step for a review model the login does not serve: the models its catalog `cat` lists, and those
// of them the row can name.
const REREAD = 'Start codex once on that login, which reads its catalog again';
function rowFix(cat) {
  if (!cat?.models) return `${REREAD}, then set config §3b Codex review to a model it lists`;
  const usable = cat.models.filter(isFixedNativeModel);
  const lists = `the login's catalog lists ${cat.models.join(', ')}`;
  return usable.length ? `Set config §3b Codex review to ${usable.join(' or ')} (${lists}). If the model you want is newer than that list: ${REREAD}`
    : `${REREAD}, then set config §3b Codex review to one desk can verify: ${lists}, and desk can verify none of those`;
}
// What refuses a configured `model` desk cannot verify, whatever the login's own settings name.
export const unqualifiedModel = (model, cat = null) => no(`${model} is not a model desk can verify`, rowFix(cat)).refused;
// What refuses `model` on a login whose catalog reads `cat` (readCatalog), null where the catalog lists it.
// `row`: the call is a review's, so config §3b Codex review can name another model for it.
export const catalogRefusal = (cat, model, row = false) => (cat.models?.includes(model) ? null
  : no(cat.unreadable ? "the login's model catalog is unreadable" : `the login's catalog does not list ${model}`, row ? rowFix(cat) : `${REREAD}, or name a model it lists`).refused);
// nativeConfig's reading, or which policy file refused the login's settings and why. `reviewModel` is the model
// the call names, checked in place of the settings' own. `row`, as catalogRefusal takes it: set it for a review
// whose row says `default`, which names none.
//   -> { cfg } | { refused: { policy, why, fix } }
export function readNative(home, cwd = process.cwd(), reviewModel = null, row = !!reviewModel) {
  if (!isAbsolute(home || '')) return no('no Codex login folder is named');
  const cat = readCatalog({ CODEX_HOME: home });
  let cfg;
  try {
    const script = fileURLToPath(new URL('./native-worker-config.py', import.meta.url));
    cfg = JSON.parse(execFileSync('python3', [script, home, cwd, nativeModelPattern.source, ...(reviewModel ? [reviewModel] : [])], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: START_LIMIT_MS }));
  } catch (e) {
    // A review's row naming a model settles two settings files that disagree. One naming a model desk cannot verify
    // holds every call until that file changes, whatever the row says.
    const why = settingsWhy(e), model = row && /^(unqualified|conflicting) model configuration /.exec(why)?.[1];
    return no(why, !model ? 'If that setting is yours, change it where the reason says it is'
      : `${model === 'unqualified' ? 'First change `model`, where the reason says it is, to one desk can verify. ' : ''}${rowFix(cat)}`, SETTINGS);
  }
  if (!Array.isArray(cfg.servers) || cfg.servers.some((name) => !/^[A-Za-z0-9_-]+$/.test(name))) return no('an MCP server in the Codex settings has a name desk cannot turn off', 'Rename that server with letters, digits, - and _ only');
  if (!isFixedNativeModel(cfg.model)) return no("the login's config.toml names no model desk can verify", row ? rowFix(cat) : "Set `model` in the login's config.toml to one its catalog lists");
  const refused = catalogRefusal(cat, cfg.model, row);
  return refused ? { refused } : { cfg };
}

export const nativeModel = (home, cwd) => nativeConfig(home, cwd)?.model ?? null;

// Why the worker `env` describes may not start, or null: it must be on the repo's configured route, or, for
// a Token Pass pin, on the one its new work moved to (movedRoute), or, for a later session of `ticket` in any
// repo, on the one that ticket started on (recordedRoute); or, for a Codex repo's ticket with an approved checkpoint,
// on the login approved (approvedRoute); or, for a ticket the model router starts on Codex, on that login (routerRoute). A preflight does not say which start it is for, so any will do;
// the start itself is checked again.
export function workerHold(env, route = configuredRoute(), modelOf = nativeModel, ticket = null) {
  const hold = routeHold(env, route, modelOf);
  if (!hold) return null;
  const later = ['RESUME', 'START_STAGE', 'TASK'].some((k) => env['AUTOPILOT_' + k]);
  const starts = !later || (!env.AUTOPILOT_RESUME && !env.AUTOPILOT_START_STAGE && onBase(ticket));
  const others = [...(starts ? [movedRoute] : []), ...(later || env.AUTOPILOT_PREFLIGHT ? [recordedRoute, approvedRoute] : []), ...(ticket && env.AUTOPILOT_CODEX_HOME ? [(r, t) => routerRoute(r, t, modelOf)] : [])];
  return others.some((of) => { const r = of(route, ticket); return r && !routeHold(env, r, modelOf); }) ? null : hold;
}
// What the start workerHold refused asked for and what it could have had, as the words after HOLD.
export function holdDetail(env, route, ticket = null) {
  let subs = null, was = null;
  try { subs = L.readSubscriptions(E.subscriptionsPath()); } catch { /* named by folder */ }
  const listed = (tool, dir) => {
    const s = subs && [...L.toolLogins(tool, subs), ...(subs.go ?? [])].find((x) => x.dir === dir);
    return s ? nameOf(s) : null;
  };
  const model = env.AUTOPILOT_MODEL || 'no model';
  const key = env.AUTOPILOT_GO_KEY, codex = env.AUTOPILOT_CODEX_HOME;
  const asked = key ? `${listed('claude', key) ?? 'an unlisted subscription'} for ${model} with the key file ${key}`
    : codex ? `${listed('codex', codex) ?? `an unlisted Codex login, ${codex},`} for ${model}`
      : `${listed('claude', claudeHome(env)) ?? `an unlisted Claude login, ${claudeHome(env)},`} for ${model}`;
  const withModel = (s) => `${nameOf(s)}${isEndpointKind(s.tool) && s.model ? ` for ${s.model}` : ''}`;
  const on = route?.go ?? route?.codex ?? route?.login;
  try { was = ticket ? startedOn(rowOf(ticket), route, subs) : null; } catch { /* the queue unread */ }
  const started = !was ? '' : was.why ? `; ${ticket} started on ${was.label}, which ${was.why}` : `, or ${withModel(was.go ?? was.login)}, where ${ticket} started`;
  return `; it asked for ${asked}; expected ${on ? `${withModel(on)}, which this repo codes on` : 'the subscription this repo codes on, and it has none desk can use'}${started}`;
}
// workerHold's answer for `ticket`'s start with `env`, on the route configured now, with holdDetail's words.
export function policyRefusal(env, ticket = null) {
  const route = configuredRoute();
  const why = workerHold(env, route, nativeModel, ticket);
  if (!why) return null;
  const model = !env.AUTOPILOT_CODEX_HOME && !env.AUTOPILOT_GO_KEY && [
    ['worker', env.AUTOPILOT_MODEL], ['finder', env.AUTOPILOT_FINDER_MODEL],
    ['finder', env.AUTOPILOT_FINDER_DRAWN], ['text', env.AUTOPILOT_TEXT_MODEL],
  ].find(([, value]) => value && !claudeModel(value));
  return why + holdDetail(env, route, ticket) + (model ? `; Worker models names ${model[0]}=${JSON.stringify(model[1])}` : '');
}
// Why a start was refused before any worker ran, from its output, without its FAIL mark: this check's hold, or
// spawn-worker.sh's endpoint refusal (worker-endpoint.mjs deny), as where config §3 no longer names the model,
// or the endpoint's refusal of the preflight's own claude (runWorker), as where the key was refused since the
// pass checked it, which the preflight's MODEL line quotes. Null where none refused. A spawn's output reaches
// here as one line.
export const startRefusal = (out) => /(?:Worker held: a fixed non-Fable model|(?<=FAIL: )worker-endpoint: ).*?(?= FAIL: |$)|(?<=; the CLI said: )worker-endpoint: refusing to start .*(?=\)$)/m.exec(String(out ?? ''))?.[0].trim() ?? null;

// The finder and text models a preflight proves beside the worker's own, on the pass's Claude login: each
// must be a Claude model desk can fix.
const sideModelHeld = (env) => ['FINDER_MODEL', 'FINDER_DRAWN', 'TEXT_MODEL'].some((k) => env['AUTOPILOT_' + k] && !claudeModel(env['AUTOPILOT_' + k]));
// The model a start was drawn on before its subscription's replaced it: only recorded, but never Fable.
const fableFallback = (env) => /fable/i.test(env.AUTOPILOT_MODEL_FALLBACK ?? '');

// The Claude login folder the worker `env` describes runs under.
const claudeHome = (env) => (Object.hasOwn(env, 'AUTOPILOT_LOGIN_DIR') ? env.AUTOPILOT_LOGIN_DIR : env.CLAUDE_CONFIG_DIR) || join(E.HOME, '.claude');

function routeHold(env, route, modelOf) {
  // A later session (a handoff, a fix try, a resume) starts as a first one does: the endpoint proxy fixes
  // the model of every request to the one checked here, whatever the session ran on before.
  if (env.AUTOPILOT_GO_KEY) {
    const go = route?.go;
    if (!go || go.dir !== env.AUTOPILOT_GO_KEY || go.model !== env.AUTOPILOT_MODEL || !isFixedEndpointModel(go.model)) return HOLD;
    if (fableFallback(env) || sideModelHeld(env) || env.AUTOPILOT_CODEX_HOME) return HOLD;
    return inheritedHold(env);
  }
  if (!env.AUTOPILOT_CODEX_HOME && route?.login) {
    if (route.login.dir !== claudeHome(env) || !claudeModel(env.AUTOPILOT_MODEL)) return HOLD;
    if (sideModelHeld(env)) return HOLD;
    return inheritedHold(env);
  }
  const home = env.AUTOPILOT_CODEX_HOME;
  const model = qualifiedRoute(route, home) && modelOf(home);
  if (!model || env.AUTOPILOT_MODEL !== model) return HOLD;
  if (fableFallback(env) || sideModelHeld(env)) return HOLD;
  if (env.AUTOPILOT_TASK && !/^[1-9]\d*$/.test(env.AUTOPILOT_CODEX_FIX ?? '')) return HOLD;
  if (['RESUME', 'START_STAGE', 'GO_KEY'].some((k) => env['AUTOPILOT_' + k])) return HOLD;
  return inheritedHold(env);
}

// A Claude worker's review call inherits the variables fixedClaude set on that worker, which name no other model.
const inheritedNames = (env) => Object.keys(env).filter((k) => env[k] && !ownModelVar(k, env[k]) && /^(?:ANTHROPIC_.*(?:MODEL|BASE_URL)|CLAUDE_CODE_.*MODEL|OPENAI_(?:BASE_URL|API_BASE|MODEL)|CODEX_.*(?:MODEL|PROVIDER|BASE_URL|CONFIG))$/i.test(k));
const inheritedHold = (env) => (inheritedNames(env).length ? HOLD : null);

// The CLI reports its effective MCP configuration without starting a model or a server. A
// root-table override would be merged with existing servers, so disable and verify each effective
// server using the very same CLI and subscription that will run the requested model.
const disabledFeatures = ['--disable', 'multi_agent_v2', '--disable', 'multi_agent', '--disable', 'plugins', '--disable', 'hooks'];
function mcpRestrictions(home, cwd, env) {
  const list = (overrides = []) => {
    const args = ['mcp', 'list', '--json', ...disabledFeatures, ...overrides.flatMap((value) => ['-c', value])];
    const rows = JSON.parse(execFileSync('codex', args, { cwd, env: { ...env, CODEX_HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: START_LIMIT_MS }));
    if (!Array.isArray(rows) || rows.some((row) => !/^[A-Za-z0-9_-]+$/.test(row?.name ?? '') || typeof row.enabled !== 'boolean')) throw new Error(HOLD);
    return rows;
  };
  try {
    const overrides = list().filter(({ enabled }) => enabled).map(({ name }) => `mcp_servers.${name}.enabled=false`);
    return list(overrides).every(({ enabled }) => !enabled) ? overrides : null;
  } catch { return null; }
}

// Reject competing switches, including overrides supplied by JSON callers.
// The prompt after -- is data. Only the verified native adapter and model can run, with
// the existing policy layers and delegated inference tools disabled. With `profile`, a permission
// profile's `-c` items (triage-profile.mjs), the call runs under it in place of a `--sandbox`: Codex
// drops the profile where one is passed or a config layer sets `sandbox_mode`, so either is refused.
//   -> { args } the arguments to run | { refused: { policy, why, fix } }
export function fixedExec(args, env, cwd, review = false, profile = null) {
  if (!Array.isArray(args) || args[0] !== 'exec' || args.at(-2) !== '--') return no('it is not one codex exec call that ends in a prompt');
  const inherited = inheritedNames(env);
  if (inherited.length) return no(`the environment sets ${inherited.join(', ')}, which could change the model or where it runs`, `Unset ${inherited.join(', ')} where desk starts`);
  const codingWorker = env.DESK_AUTOPILOT_WORKER === '1' && !review;
  if (codingWorker) {
    const route = configuredRoute();
    if (![() => route, () => movedRoute(route), () => routerRoute(route)].some((of) => qualifiedRoute(of(), env.CODEX_HOME))) return no("a coding worker's call is not on the repo's coding subscription");
  }
  const badFlag = (flag) => no(`it passes ${flag} in a form the policy does not allow`);
  let model;
  let sandbox = profile ? 'read-only' : undefined;
  for (let i = 1; i < args.length - 2; i++) {
    const flag = args[i];
    if (flag === '--skip-git-repo-check') continue;
    const value = args[++i];
    if (i >= args.length - 2 || typeof value !== 'string' || value.startsWith('-')) return badFlag(flag);
    if (flag === '--sandbox') { if (sandbox || !['workspace-write', 'read-only'].includes(value)) return badFlag(flag); sandbox = value; }
    if (flag === '--cd') {
      if (!isAbsolute(value)) return badFlag(flag);
      cwd = value;
    }
    if (flag === '-m' && model === undefined) model = value;
    else if (flag === '-c' && /^(?:model_reasoning_effort="[a-z]+"|sandbox_workspace_write\.(?:network_access=false|exclude_tmpdir_env_var=true|exclude_slash_tmp=true)|approval_policy="never")$/.test(value)) continue;
    else if (!['--cd', '--sandbox', '--output-last-message'].includes(flag)) return badFlag(flag);
  }
  if (!sandbox || (review && sandbox !== 'read-only')) return no('it does not name the sandbox the policy allows');
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
  if (model && !isFixedNativeModel(model)) return { refused: unqualifiedModel(model, readCatalog({ CODEX_HOME: home })) };
  const named = sandbox === 'read-only' && !codingWorker ? model : null;
  const native = readNative(home, cwd, named, review || !!named);
  if (native.refused) return native;
  if (!model) return no('it names no model');
  const unlisted = catalogRefusal(readCatalog({ CODEX_HOME: home }), model, review);
  if (unlisted) return { refused: unlisted };
  if (codingWorker && model !== native.cfg.model) return no(`a coding worker runs on the login's own model, ${native.cfg.model}`);
  if (profile && native.cfg.sandboxMode !== false) return no('the Codex settings name a sandbox_mode, which would drop the permission profile it runs under');
  // Keep all existing rules; remove access to external tool adapters and delegated agents for this invocation.
  const mcp = mcpRestrictions(home, cwd, env);
  if (!mcp) return no("codex could not list the login's MCP servers with every one turned off", 'Check that codex mcp list runs in a terminal on that login');
  const restrictions = ['model_provider="openai"', 'notify=[]', ...mcp, ...(profile ?? [])];
  return { args: ['exec', '--no-subagents', ...disabledFeatures, ...restrictions.flatMap((item) => ['-c', item]), ...args.slice(1)] };
}

// The repo whose call stopped a login, so its needs-you item is listed there; null outside a repo.
export const ownSlug = () => { try { return E.repoSlug(); } catch { return null; } };

// The one way a login is blocked until a person clears it: a call on it reported another model or provider.
//   -> null where it is blocked, else a function that blocks it, given the reason
const quarantined = new Set();
export function routeGuard(env) {
  const home = env.CODEX_HOME || (env.HOME && join(env.HOME, '.codex'));
  if (!home || !isAbsolute(home) || !existsSync(home)) return null;
  const path = mismatchFile(home);
  if (quarantined.has(path) || existsSync(path)) return null;
  return (reason = 'route mismatch') => {
    quarantined.add(path);
    try { writeFileSync(path, `${HOLD}\n${reason}\n${ownSlug() ?? ''}\n`, { flag: 'wx', mode: 0o600 }); }
    catch { /* still quarantined for this process */ }
  };
}

// spawn-worker.sh passes its own arguments, so the first is the ticket (desk-env.mjs has taken --batch).
if (import.meta.main) {
  const why = policyRefusal(process.env, process.argv[2] ?? null);
  if (why) {
    console.error('FAIL: ' + why);
    process.exitCode = 1;
  }
  // On a Claude login, the family: the CLI runs its newest model whatever version the row names.
  else if (process.env.AUTOPILOT_CODEX_HOME) console.log(nativeModel(process.env.AUTOPILOT_CODEX_HOME));
  else console.log(process.env.AUTOPILOT_GO_KEY ? process.env.AUTOPILOT_MODEL : claudeModel(process.env.AUTOPILOT_MODEL));
}
