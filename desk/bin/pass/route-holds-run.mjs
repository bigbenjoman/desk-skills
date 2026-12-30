// A start desk's own checks refuse before any worker runs, where one check of the same login and settings
// is refused for the same reason: the route is at fault, not the ticket. The route is held once for the
// repo (route-holds.mjs), each ticket that meets it stays as ready to run as it was, and no start is tried
// on it. The first pass ROUTE_CHECK_MS after its last check makes one more, and lifts it once that passes.
// A hold only waits: it moves no work to another model or login. Where the check passes, the failure is the
// ticket's own and is handled as any other.
//
// Config §3b "Hold a refused route" (HOLD_ROW): `on` holds; `report` handles the start as with no hold and
// logs the hold it would have made; `off` checks nothing. A usage limit is never a hold here: it has its own
// (start-login.mjs).
//
// Each call takes the pass context (pass/ctx.mjs) first, and `env`, the variables the start's spawn takes.
// `ctx.routeCheck` stands in for the check.
import { listBatches } from '../batches.mjs';
import { dbVarNames } from '../cloud-worker.mjs';
import { workerArgs, workerEnv } from '../codex-worker.mjs';
import * as E from '../desk-env.mjs';
import { splitModel } from '../endpoint-subscriptions.mjs';
import { secretEnvNames } from '../env-secrets.mjs';
import {
  ROUTE_CHECK_MS,
  changeRouteHolds,
  holdId,
  logRouteHold,
  readRouteHolds,
  stillWaits,
} from '../route-holds.mjs';
import { batchOf } from '../token-log.mjs';
import { launchGate } from '../worker-endpoint.mjs';
import { safeWorkerModel } from '../worker-model.mjs';
import {
  HOLD,
  fixedExec,
  nativeModel,
  policyRefusal,
  routeGuard,
  startRefusal,
  startedOn,
} from '../worker-policy.mjs';
import { turnBack } from './ctx.mjs';
import { toHandoff, toResume } from './shared.mjs';
import { loginVars, onSubscription } from './start-login.mjs';
import { join } from 'node:path';

const HOLD_ROW = 'route-hold';
// What a start that is no queue ticket's says while its route is held.
export const ROUTE_HELD = 'the subscription it starts on can start no worker (a held route)';
const PROBE_MS = 120_000;
const holdMode = (ctx) => {
  let v = null;
  try { v = ctx.E.configValue(HOLD_ROW); } catch { /* unread: the default */ }
  return ['off', 'report'].includes(v) ? v : 'on';
};
const repoState = (ctx) => E.repoStateOf(ctx.state);
const lastLine = (e) => String(e?.message ?? e).trim().split('\n').at(-1);

// ---- what a refusal says --------------------------------------------------------------------------
// The preflight's checks of the reviews' Codex settings, which refuse every start: the script behind each.
const REVIEW_CHECKS = { CODEXCAT: ['codex-catalog.mjs', 'check'], CODEXM: ['desk-codex.mjs', 'probe'] };
const faultOf = (line) => line.replace(/^config fault: /, '');
const REVIEW_LINE =/^\s*(CODEXCAT|CODEXM)\s+FAIL\s+\((.*)\)\s*$/m;
// The reason alone, without the ticket and model worker-endpoint.mjs names before it, or the bracket a
// preflight line closes round it.
function reasonOf(said) {
  const s = said.replace(/^worker-endpoint: (?:refusing to start \S+ on )?\S+: /, '').replace(/\s+/g, ' ').trim();
  return s.endsWith(')') && s.split('(').length < s.split(')').length ? s.replace(/\)$/, '') : s;
}
const isLimit = (reason) => reason.startsWith('usage_limit_reached: ');
const sameReason = (a, b) => a === b || [a, b].every((r) => r.startsWith('key_unusable: '));
// What refused a start before any worker ran, from its preflight's or spawn's output.
//   -> { reason, review } | null, for a usage limit and any other failure
function refusalIn(out) {
  const said = startRefusal(out);
  if (said) return isLimit(reasonOf(said)) ? null : { reason: reasonOf(said), review: null };
  const m = REVIEW_LINE.exec(String(out ?? ''));
  return m && { reason: faultOf(m[2]), review: m[1] };
}

// ---- the route a start is on ----------------------------------------------------------------------
// A Claude login's refusal is one model's only where it names the worker's (worker-policy.mjs policyRefusal).
function routeOf(ctx, env, reason = '') {
  const model = env.AUTOPILOT_MODEL ?? null;
  if (env.AUTOPILOT_GO_KEY) return { vendor: splitModel(model).provider, dir: env.AUTOPILOT_GO_KEY, model };
  if (env.AUTOPILOT_CODEX_HOME) return { vendor: 'codex', dir: env.AUTOPILOT_CODEX_HOME, model: null };
  const own = ctx.ownLogin?.dir ?? join(E.HOME, '.claude');
  const dir = Object.hasOwn(env, 'AUTOPILOT_LOGIN_DIR') ? env.AUTOPILOT_LOGIN_DIR || join(E.HOME, '.claude') : own;
  return { vendor: 'claude', dir, model: /Worker models names worker=/.test(reason) ? model : null };
}
const routeLabel = (ctx, { login, go, codex }) => go?.label ?? codex?.label ?? (onSubscription(ctx, login).replace(/^ on /, '') || `Claude ${login?.name ?? 'login'}`);
// The hold a start with `env` would meet: { id, hold } | null.
function holdOn(ctx, env) {
  const { vendor, dir } = routeOf(ctx, env);
  const found = Object.entries(readRouteHolds(repoState(ctx))).find(([, h]) => h.vendor === vendor && h.dir === dir && (h.model == null || h.model === env.AUTOPILOT_MODEL));
  return found ? { id: found[0], hold: found[1] } : null;
}
// The variables a start on hold `h`'s route takes now: a Codex login's model is read from its settings again.
function envOf(ctx, h) {
  if (h.vendor === 'codex') return { AUTOPILOT_CODEX_HOME: h.dir, AUTOPILOT_MODEL: nativeModel(h.dir, ctx.main) ?? '' };
  if (h.vendor === 'claude') return { AUTOPILOT_LOGIN_DIR: h.dir, AUTOPILOT_MODEL: h.worker_model };
  return { AUTOPILOT_GO_KEY: h.dir, AUTOPILOT_MODEL: h.model };
}

// ---- the check ------------------------------------------------------------------------------------
// Whether desk's policy refuses a Codex call on the login in `home`, as a worker's own would be (codex-exec.mjs
// codexExec). It reads the login's settings and lists its MCP servers; no model is called.
function codexRefused(home, cwd) {
  const env = workerEnv(process.env, home);
  if (!routeGuard(env)) return true;
  const args = workerArgs({ wt: cwd, model: nativeModel(home, cwd), last: join(cwd, 'last-message.txt'), prompt: 'check' });
  return !!fixedExec(args, env, cwd).refused;
}
// Whether the review check `name` still refuses for `reason`, asked only where a start asks it (reviews allowed
// on Codex, codex installed, its lever on) and with none of the variables a start clears first (spawn-worker.sh:
// keys, database URLs, Git settings). Any other fault it prints is no refusal here, as a start skips some.
//   -> `reason`, or null
function reviewRefused(ctx, name, reason) {
  if (E.permission('codex-review') !== 'yes' || !E.leverOn('codex') || !ctx.shOut('codex', ['--version'], { timeout: PROBE_MS }).ok) return null;
  const cleared = new Set([...secretEnvNames(process.env, { keepWorker: true }), ...dbVarNames()]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([n]) => !cleared.has(n) && !/^GIT_CONFIG_(?:COUNT$|PARAMETERS$|KEY_|VALUE_)/.test(n)));
  const r = ctx.shOut('node', [join(ctx.bin, REVIEW_CHECKS[name][0]), REVIEW_CHECKS[name][1]], { cwd: ctx.main, timeout: PROBE_MS, env });
  if (r.ok) return null;
  const said = r.out.split('\n').map((l) => REVIEW_LINE.exec(l)?.[2] ?? /^desk-codex: (config fault: .*)$/.exec(l)?.[1]);
  return said.some((l) => l && faultOf(l) === reason) ? reason : null;
}
// Why desk's policy refuses ticket `key`'s start with `env`, or null (worker-policy.mjs policyRefusal).
const refusedFor = (ctx, key, env) => policyRefusal({ ...process.env, ...env, AUTOPILOT_PREFLIGHT: '1', AUTOPILOT_FINDER_MODEL: ctx.models?.finder ?? '', AUTOPILOT_TEXT_MODEL: ctx.models?.text ?? '' }, key);
// One check of the login and settings a start with `env` takes: every refusal spawn-worker.sh makes before a
// worker runs, in its order, with no worktree and no worker. `keys` are the tickets it is made for, since the
// policy lets some onto a route the repo has left (worker-policy.mjs workerHold); one refused fails it, as
// routeWhy lets the others through.   -> { reason, limit } | null where nothing refuses it
async function routeCheck(ctx, env, { keys = [], review = null, reason = null } = {}) {
  const refused = (keys.length ? keys : [null]).map((key) => refusedFor(ctx, key, env)).find(Boolean);
  if (refused) return { reason: reasonOf(refused) };
  if (env.AUTOPILOT_GO_KEY) {
    const { why } = await launchGate({ model: env.AUTOPILOT_MODEL, keyFile: env.AUTOPILOT_GO_KEY });
    if (why) return { reason: why, limit: isLimit(why) };
  }
  if (env.AUTOPILOT_CODEX_HOME && codexRefused(env.AUTOPILOT_CODEX_HOME, ctx.main)) return { reason: HOLD };
  const why = review ? reviewRefused(ctx, review, reason) : null;
  return why && { reason: why };
}
const checkRoute = (ctx, env, opts) => (ctx.routeCheck ?? routeCheck)(ctx, env, opts);

// ---- holding ---------------------------------------------------------------------------------------
const heldText = (h) => `its route is held: ${h.label} can start no worker (${h.reason}); it stays ready to run, and desk checks that route every ${ROUTE_CHECK_MS / 60_000} minutes`;
// Says that `key` waits for hold `h`, and names it on the hold: a queue's ticket, or a worker of no ticket.
function waits(ctx, key, id, h) {
  const extra = !ctx.queue?.().tickets?.[key];
  if (!ctx.dry && !h.tickets[key]) {
    try { changeRouteHolds(repoState(ctx), (all) => { if (all[id]) all[id].tickets[key] = { batch: batchOf(ctx.state), ...(extra ? { extra } : {}) }; }); } catch { /* the next pass names it */ }
  }
  turnBack(ctx, key, heldText(h));
  // Read by pass.mjs handoffHoldOf, so a waiting hand-off's deadline neither requeues nor escalates it.
  (ctx.routeWaits ??= {})[key] = heldText(h);
  return heldText(h);
}

// Ticket `key`'s start with `env` failed, printing `out`, before any worker ran. Whether its route is held
// for it, so the ticket is left as it was; where it is not, its caller handles the failure as its own.
// `on` is the pick or session login the start was on ({ login, go, codex }).
export async function heldStart(ctx, key, out, env, { on = {} } = {}) {
  const mode = holdMode(ctx);
  const refused = mode === 'off' ? null : refusalIn(out);
  if (!refused) return false;
  const state = repoState(ctx);
  const route = routeOf(ctx, env, refused.reason);
  const id = holdId(route);
  const was = readRouteHolds(state)[id];
  if (mode !== 'on' || !was || !sameReason(was.reason, refused.reason)) {
    let got = null;
    try { got = await checkRoute(ctx, env, { keys: [key], ...refused }); } catch { /* not checked: the ticket's own */ }
    if (!got || got.limit || !sameReason(got.reason, refused.reason)) return false;
  }
  const label = routeLabel(ctx, on);
  const noted = { route: id, label, reason: refused.reason, ticket: key, batch: batchOf(ctx.state) };
  if (mode === 'report') {
    if (!ctx.dry) logRouteHold(state, { kind: 'would_hold', ...noted });
    ctx.sayWait('rerun', `${key}: config §3b "Hold a refused route" is at report, so its start was handled as before; at on, ${label} would be held (${refused.reason})`);
    return false;
  }
  const at = new Date().toISOString();
  const hold = { ...route, worker_model: env.AUTOPILOT_MODEL ?? null, label, ...refused, since: at, checked_at: at, tickets: {} };
  let now = hold;
  if (!ctx.dry) {
    try {
      now = changeRouteHolds(state, (all) => {
        const kept = all[id];
        all[id] = kept ? { ...kept, ...(sameReason(kept.reason, refused.reason) ? {} : { ...refused, checked_at: at }) } : hold;
        return structuredClone(all[id]);
      });
    } catch (e) {
      ctx.report.stalled.push(`${key}: ${label} can start no worker (${refused.reason}), and its hold could not be recorded (${lastLine(e)}), so the start is handled as the ticket's own failure`);
      return false;
    }
    if (now.since === at) logRouteHold(state, { kind: 'held', ...noted });
  }
  ctx.sayWait('timer', `${key}: ${waits(ctx, key, id, now)}`);
  return true;
}

// Why no start with `env` is tried for `key`, its route held, or null. Where the policy made the hold, a ticket
// it lets onto the route is not held: only a Claude or endpoint route lets one on (worker-policy.mjs workerHold).
export function routeWhy(ctx, key, env) {
  if (holdMode(ctx) !== 'on') return null;
  const found = holdOn(ctx, env);
  if (!found || (found.hold.vendor !== 'codex' && found.hold.reason.startsWith(HOLD) && !refusedFor(ctx, key, env))) return null;
  return waits(ctx, key, found.id, found.hold);
}
const startsAt7 = (t) => !(t.fix && !t.fix.finished) && String(t.handoff_stage ?? t.last_round?.stage) === '7';
export const anyHeld = (ctx) => holdMode(ctx) === 'on' && Object.keys(readRouteHolds(repoState(ctx))).length > 0;
// The spawn loop's candidate `t` before it takes a slot, on `pick`, or, with none, resuming on its session's
// own login. A Stage 7 start may run on another model than its tier's, so only a hold of the whole login stops
// it here, and limitPreflight asks again on the model it takes. `routed` is the model live routing chose.
//   -> why it waits, or null
export function candidateHeld(ctx, t, pick, routed = null) {
  const go = t.login?.go;
  const model = routed ?? (pick && startsAt7(t) ? null : safeWorkerModel(pick ? ctx.startModel(t, ctx.models[ctx.tierFor(t)]) : t.model));
  const vars = pick?.vars ?? (go ? { AUTOPILOT_GO_KEY: go.key_file } : loginVars(ctx, ctx.loginDirOf(t)));
  const why = routeWhy(ctx, t.key, { AUTOPILOT_MODEL: model, ...vars });
  if (why) ctx.sayWait('timer', `${t.key}: ${why}`);
  return why;
}

// ---- each pass, before its first start ---------------------------------------------------------------
// The folder or key file new sessions of this repo start on.
const newDir = (ctx) => (ctx.inherits ? ctx.ownLogin : ctx.repoSub?.go ?? ctx.repoSub?.codex ?? ctx.repoSub?.login)?.dir ?? null;
// The models a new session of ticket `t` may start on there now.
const newModels = (ctx, t) => (ctx.repoSub?.go ? [ctx.repoSub.go.model]
  : [ctx.startModel(t, ctx.models?.[ctx.tierFor(t)]), ...(startsAt7(t) ? [ctx.models?.text] : [])].flatMap((m) => [m, safeWorkerModel(m)]));
// The folder or key file of the subscription ticket `t`'s hand-off or fix try stays on, where it started on
// another than the repo's now (limit-chain-run.mjs laterStart) and that may still take it, or null.
function startedDir(ctx, t) {
  const was = toHandoff(t) || (t.fix && !t.fix.finished) ? startedOn(t, ctx.repoSub, ctx.subs) : null;
  return was && !was.why ? (was.go ?? was.login).dir : null;
}
// Whether ticket `t`'s next start would still be on hold `h`: it resumes a session there, its hand-off or fix
// try stays there, or the repo's new sessions start on that login, and on the one model refused where the hold
// is of one.
const meets = (ctx, t, h) => toResume(t) || startedDir(ctx, t) === h.dir || (h.dir === newDir(ctx) && (h.model == null || newModels(ctx, t).includes(h.model)));
// Takes off hold `h` this batch's tickets that wait for it no longer: started, parked or gone, or free to
// start on the login or model the repo has moved to. A worker of no ticket goes once the hold is `due` a check.
// A start that meets the hold names itself again.
function prune(ctx, h, batches, due) {
  const q = ctx.queue();
  for (const [key, w] of Object.entries(h.tickets)) {
    const mine = w.batch === batchOf(ctx.state);
    const waiting = w.extra ? !due : stillWaits(q, key) && meets(ctx, q.tickets[key], h);
    const keep = mine ? waiting : batches.includes(w.batch);
    if (!keep) delete h.tickets[key];
  }
}
// The stored holds: each due one is checked once, by the first pass of a batch with a ticket on it (the policy
// reads that ticket's row in its own batch's queue), and lifted where the check passes. One no ticket waits for goes when it is due. With the switch no longer on, they all go.
export async function openRoutes(ctx) {
  const state = repoState(ctx);
  if (ctx.dry || !Object.keys(readRouteHolds(state)).length) return;
  if (holdMode(ctx) !== 'on') {
    changeRouteHolds(state, (all) => { for (const id of Object.keys(all)) delete all[id]; });
    ctx.report.recovered.push('route holds: config §3b "Hold a refused route" is no longer on, so every held route is let go');
    return;
  }
  const batches = listBatches(E.repoSlug()).map((b) => b.name);
  const now = Date.now();
  // Marked checked before the check is made, so no other batch's pass makes one too.
  const due = changeRouteHolds(state, (all) => Object.entries(all).flatMap(([id, h]) => {
    const was = structuredClone(h);
    const isDue = now - Date.parse(h.checked_at) >= ROUTE_CHECK_MS;
    prune(ctx, h, batches, isDue);
    if (!isDue) return [];
    // One whose last ticket goes now is still checked, as the spawn loop may name that ticket again.
    if (!Object.keys(was.tickets).length) { delete all[id]; return []; }
    if (!Object.values(was.tickets).some((w) => w.batch === batchOf(ctx.state))) return [];
    h.checked_at = new Date(now).toISOString();
    return [[id, was]];
  }));
  for (const [id, h] of due) {
    const keys = Object.entries(h.tickets).filter(([, w]) => w.batch === batchOf(ctx.state)).map(([key]) => key);
    let got;
    // eslint-disable-next-line no-await-in-loop
    try { got = await checkRoute(ctx, envOf(ctx, h), { keys, review: h.review, reason: h.reason }); } catch (e) { got = { reason: h.reason, unread: lastLine(e) }; }
    if (got && !got.limit) {
      if (!sameReason(got.reason, h.reason)) changeRouteHolds(state, (all) => { if (all[id]) all[id].reason = got.reason; });
      continue;
    }
    changeRouteHolds(state, (all) => { delete all[id]; });
    logRouteHold(state, { kind: 'lifted', route: id, label: h.label, reason: h.reason, since: h.since, tickets: Object.keys(h.tickets) });
    ctx.report.recovered.push(`route: ${h.label} passes its check again, so its hold since ${h.since} (${h.reason}) is over; ${Object.keys(h.tickets).join(', ')} can start`);
  }
  for (const h of Object.values(readRouteHolds(state))) {
    ctx.sayWait('timer', `route: ${h.label} can start no worker since ${h.since} (${h.reason}), so none is tried on it; next checked after ${new Date(Date.parse(h.checked_at) + ROUTE_CHECK_MS).toISOString()}`);
  }
}
