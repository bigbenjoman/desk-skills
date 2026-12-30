// The pass's side of the model router: which model a review repair starts on where the router trial
// (router-trial-run.mjs) or live routing (model-router-live.mjs) has a say in it. pass.mjs asks only here, so one start
// has one decision: the trial's for a repair its plan names, else live routing's for the repo it is approved for, else
// null, which leaves it to the rules there were before. Each function takes the pass context (pass/ctx.mjs) first.
//
//   routerNamed     whether either may have a say in a ticket: 'live', 'trial' or null; file reads, no more
//   routerOffer     how the ticket would start, as the spawn loop reaches it: the trial's offer, or live routing's
//                     { arm: 'live', route, model, env, routes, passed_over }, or that with `hold`, why it waits
//   routerPreflight its preflight; live routing's goes on to the next approved route where one is refused
//   routerHeld      what limitPreflight said, or the hold where no approved route passed
//   routerBegin     its start on the record as it is recorded running, on a last reading of the approval; routerVoid where
//                     no session came of it, and routerStarted once its worker runs
//   settleRouter    each pass, before the spawn loop: ended live starts recorded, one on another model stopped, and live
//                     routing ended where a limit is crossed
//
// A live session cut short is not resumed, as a trial's is not: a resume may move it to another model at a usage limit,
// which would be a second decision. Its repair starts again in the same worktree, and the router chooses again.
import { launchIdentity } from '../launched-model.mjs';
import { readTriage } from '../batch-state.mjs';
import { chooseRoutes, limitCrossed, liveDir, liveStanding } from '../model-router-live.mjs';
import { append, ledgerFile, readLedger, withLedgerLock } from '../model-router-paid.mjs';
import { sessionRun } from '../model-router-pilot.mjs';
import { leverOf, loadPolicy, parseRoute, sensitivityOf } from '../model-router.mjs';
import { limitModel } from '../usage-limit.mjs';
import { startRefusal } from '../worker-policy.mjs';
import { turnBack } from './ctx.mjs';
import * as TR from './router-trial-run.mjs';
import { toResume } from './shared.mjs';
import { existsSync } from 'node:fs';

const outOf = (ctx) => ctx.liveOut ?? liveDir();
const clock = (ctx) => (ctx.pilotOpts?.now ?? Date.now)();
const modelOf = (route) => leverOf(parseRoute(route));
const envOf = (route) => ({ AUTOPILOT_ROUTER_TRIAL: 'live', AUTOPILOT_MODEL: modelOf(route), AUTOPILOT_EFFORT: parseRoute(route).effort });
const isLive = (offer) => offer?.arm === 'live';
const sensitivityIn = (ctx, key) => { try { return sensitivityOf(readTriage(ctx.state, key)); } catch { return 'unknown'; } };
const over = (routes) => routes.map((r) => `${r.route}: ${r.why}`).join('; ');
// Opens as a held route's reason does, which is how the pass's decision record reads it (pass-decisions.mjs WHY_CODES).
const heldWhy = (why) => `its route is held: live routing has no approved route it can start on (${why}). It stays ready, and the next pass tries again; levers route <repo> off puts the previous rules back`;

// The approval in force for this repo's review repair `t`, or null.
function standingFor(ctx, t) {
  if (!TR.inRepair(t) || ctx.dry) return null;
  const s = liveStanding(outOf(ctx));
  return s?.approval?.repo === TR.slugOf(ctx) && !s.why ? s : null;
}
export const routerNamed = (ctx, t) => (standingFor(ctx, t) ? 'live' : TR.trialNamed(ctx, t) ? 'trial' : null);

function liveOffer(ctx, t) {
  const s = standingFor(ctx, t);
  if (!s) return null;
  if (s.approval.arm !== 'control') return { arm: 'live', hold: heldWhy('the pilot report it was approved on names none of the router\'s picks') };
  const usual = (why) => ({ arm: null, why, live: true });
  const policy = ctx.pilotOpts?.policy ?? loadPolicy();
  if (policy.invalid) return usual(`the router's settings cannot be used (${policy.invalid})`);
  const { routes, passed_over, outside } = chooseRoutes(s, { ticket: t.key, ready_at: t.fix.at ?? null }, { rows: readLedger(outOf(ctx)), policy, now: clock(ctx),
    sensitivity: ctx.pilotOpts?.facts?.(t.key).sensitivity ?? sensitivityIn(ctx, t.key), standing: ctx.pilotOpts?.standing });
  if (outside) return usual('its files are sensitive, or not known not to be, and no approved route may take such work');
  if (!routes.length) return { arm: 'live', hold: heldWhy(over(passed_over)) };
  return { arm: 'live', id: s.id, route: routes[0], model: modelOf(routes[0]), env: envOf(routes[0]), routes, passed_over };
}
//   cloud: its try writes to a cloud session's pull request, which no trial start does
export function routerOffer(ctx, t, { cloud = false } = {}) {
  const trial = cloud ? null : TR.trialOffer(ctx, t);
  return trial?.arm ? trial : liveOffer(ctx, t) ?? trial;
}

const add = (a, b) => (a == null || b == null ? null : a + b);
const both = (a, b) => (a.skipped ? b : b.skipped ? a : { usd: add(a.usd, b.usd), turns: add(a.turns, b.turns), skipped: false });
// Why a preflight that gave `pre` says its route's model cannot start, or null where that is not what it says.
function refusedModel(pre, settledOn, model) {
  if (pre.limit ? limitModel(pre.limitDetails?.type) : !pre.failure && settledOn !== model) return 'its model is at its own limit';
  if (!pre.failure || pre.limit) return null;
  return startRefusal(pre.failure) ?? (/^\s*MODEL\s+FAIL/m.test(pre.failure) ? 'the CLI did not start on its model' : null);
}
// As router-trial-run.mjs trialPreflight. A limit of the whole login, or a failure that is not the model's, is the
// start's own whichever route it takes, and is returned as it is.
export const routerPreflight = (ctx, t, offer, start, run, settled) => (!isLive(offer) ? TR.trialPreflight(ctx, t, offer, start, run, settled) : async (vars) => {
  let cost = { usd: null, turns: null, skipped: true }, pre = { cost };
  const claude = !vars.AUTOPILOT_CODEX_HOME && !vars.AUTOPILOT_GO_KEY;
  if (!claude) offer.passed_over = offer.routes.map((route) => ({ route, why: 'this repo codes on no Claude subscription now' }));
  for (const route of claude ? offer.routes : []) {
    // eslint-disable-next-line no-await-in-loop
    pre = await run(vars, envOf(route));
    cost = both(cost, pre.cost);
    const why = refusedModel(pre, settled().AUTOPILOT_MODEL, modelOf(route));
    if (!why) { Object.assign(offer, { route, model: modelOf(route), session: start.sid }); return { ...pre, cost }; }
    offer.passed_over = [...offer.passed_over, { route, why }];
  }
  // A computer that can start no claude at all refuses every route alike: said as that, once.
  if (pre.failure) ctx.envOutage?.(t.key, { pre });
  offer.held = heldWhy(over(offer.passed_over));
  turnBack(ctx, t.key, offer.held);
  ctx.report.say('rerun', `${t.key}: ${offer.held}`);
  ctx.logPreflight?.(t.key, cost);
  return { ...pre, failure: null, limit: false, cost };
});
export const routerHeld = (offer, started) => (offer?.held && !started.wait ? { ...started, wait: offer.held, route: true } : started);

export function routerBegin(ctx, t, offer) {
  if (!isLive(offer)) return TR.trialBegin(ctx, t, offer);
  const s = standingFor(ctx, t);
  if (s?.id !== offer.id) {
    ctx.report.say('rerun', `${t.key}: live routing was turned off or approved again as it was about to start, so nothing started; the next pass decides it again`);
    return false;
  }
  append(outOf(ctx), { kind: 'start', approval: offer.id, repo: s.approval.repo, state: ctx.state, ticket: t.key, session: offer.session, route: offer.route, passed_over: offer.passed_over, ready_at: t.fix.at ?? null, at: new Date(clock(ctx)).toISOString() });
  offer.begun = true;
  return true;
}
export function routerVoid(ctx, offer) {
  if (!isLive(offer)) return TR.trialVoid(ctx, offer);
  if (offer.begun) append(outOf(ctx), { kind: 'void', approval: offer.id, session: offer.session });
  offer.begun = false;
}
export const routerStarted = (ctx, t, offer, how) => TR.trialStarted(ctx, t, offer, how);
export const routerLine = (offer) => (isLive(offer) ? ` (live routing chose ${offer.route}${offer.passed_over.length ? `, passing over ${over(offer.passed_over)}` : ''})`
  : offer?.live ? ` (live routing is on, started as usual: ${offer.why})` : TR.trialLine(offer));

// ---- each pass --------------------------------------------------------------------------------------------
// Live start `s` as it stands: nothing while it runs on its own model. One on another model is stopped and its route
// ruled out for every repair; one that ended without naming its model rules its route out for that repair alone.
function settleStart(ctx, s) {
  const out = outOf(ctx), at = new Date(clock(ctx)).toISOString();
  const t = TR.ticketsOf(ctx)[s.ticket], own = t?.session_id === s.session, running = own && t.state === 'running', cut = own && !running && toResume(t) && t.resume !== 'budget';
  const run = sessionRun(ctx.state, s.ticket, s.session), launched = run?.launched ?? null, identity = launchIdentity('claude', modelOf(s.route), launched);
  if (running && identity !== 'mismatch') return;
  if (running && TR.stopSession(ctx, s, clock(ctx))) ctx.report.recovered.push(`${s.ticket}: live routing started it on ${s.route} and its session ran ${launched}, so it was stopped; its repair starts again on the next approved route, or waits`);
  // A session that never came to run says nothing of its route.
  if (run && !run.ran) return append(out, { kind: 'void', approval: s.approval, session: s.session });
  const status = identity === 'mismatch' ? 'failed' : cut ? 'cut_short' : identity === 'matched' && (run.ok || run.parked) ? 'completed' : 'failed';
  if (identity !== 'matched' && !(cut && identity === 'unproven')) {
    const every = identity === 'mismatch';
    append(out, { kind: 'rule_out', approval: s.approval, ticket: every ? null : s.ticket, ready_at: every ? null : s.ready_at, route: s.route, why: every ? `a session started on it ran ${launched}` : 'its last session ended without naming its model', at });
  }
  append(out, { kind: 'end', approval: s.approval, session: s.session, status, identity, launched, usd: run?.usd ?? null, at });
}
// Ends live routing where a limit is crossed, once.
function endAtLimit(ctx) {
  const out = outOf(ctx);
  withLedgerLock(out, () => {
    const s = liveStanding(out), crossed = s?.approval?.repo === TR.slugOf(ctx) && !s.why ? limitCrossed(s, readLedger(out), readLedger(TR.outOf(ctx))) : null;
    if (!crossed) return;
    append(out, { kind: 'stop', approval: s.id, ...crossed, at: new Date(clock(ctx)).toISOString() });
    ctx.report.advanced.push(`live routing: off for ${s.approval.activity} in ${s.approval.repo}, ${crossed.type} limit: ${crossed.why}. New repairs start on the configured model, and running workers finish`);
  });
}
function settleLive(ctx) {
  const out = outOf(ctx), standing = liveStanding(out);
  if (ctx.dry || (!standing && !existsSync(ledgerFile(out)))) return;
  if (standing && !standing.approval) ctx.report.say('rerun', `live routing: off, as ${standing.why}`);
  const mine = (rows) => rows.filter((r) => r.kind === 'start' && r.repo === TR.slugOf(ctx) && r.state === ctx.state);
  const rows = readLedger(out), closed = new Set(rows.filter((r) => ['end', 'void'].includes(r.kind)).map((r) => r.session));
  for (const s of mine(rows).filter((r) => !closed.has(r.session))) {
    try { settleStart(ctx, s); } catch (e) { ctx.report.failed.push(`live routing: ${s.ticket}'s start was not settled this pass (${e.message}); the next pass tries again`); }
  }
  endAtLimit(ctx);
  const sessions = new Set(mine(rows).map((r) => r.session));
  for (const t of Object.values(ctx.queue().tickets)) {
    if (!toResume(t) || !sessions.has(t.session_id)) continue;
    ctx.q('set', t.key, 'resume=null', 'resume_why=null', 'usage_paused=null', 'budget_resumed=null');
    ctx.report.advanced.push(`${t.key}: its live routing session was cut short, so its repair starts again as a new session`);
  }
}
export function settleRouter(ctx) {
  TR.settleTrial(ctx);
  try { settleLive(ctx); } catch (e) { ctx.report.failed.push(`live routing: this pass could not settle it (${e.message}); the next pass tries again`); }
}
