// The pass's side of the model router: which model a review repair starts on where the router trial
// (router-trial-run.mjs) or live routing (model-router-live.mjs) has a say in it. pass.mjs asks only here, so one start
// has one decision: the trial's for a repair its plan names, else live routing's for the repo it is approved for, else
// null, which leaves it to the rules there were before. Each function takes the pass context (pass/ctx.mjs) first.
//
//   routerNamed     whether either may have a say in a ticket: 'live', 'trial' or null; file reads, no more
//   routerOffer     how the ticket would start, as the spawn loop reaches it: the trial's offer, or live routing's
//                     { arm: 'live', route, model, env, routes, starts, passed_over }, or that with `hold`, why it waits;
//                     `starts` is how each route starts (router-trial-run.mjs routeStart)
//   routerPreflight its preflight; live routing's goes on to the next approved route where one is refused
//   routerHeld      what limitPreflight said, on Codex's own pick where the route that passed is Codex's, or the hold where
//                     no approved route passed
//   routerBegin     its start on the record as it is recorded running, on a last reading of the approval; routerVoid where
//                     no session came of it, and routerStarted once its worker runs
//   settleRouter    each pass, before the spawn loop: ended live starts recorded, one on another model stopped, and live
//                     routing ended where a limit is crossed
//
// A live session cut short is not resumed, as a trial's is not: a resume may move it to another model at a usage limit,
// which would be a second decision. Its repair starts again in the same worktree, and the router chooses again.
import { launchIdentity } from '../launched-model.mjs';
import { chooseRoutes, limitCrossed, liveDir, liveStanding } from '../model-router-live.mjs';
import { sensitivityNow } from '../model-router-observe.mjs';
import { append, ledgerFile, readLedger, withLedgerLock } from '../model-router-paid.mjs';
import { cliOf, sessionRun } from '../model-router-pilot.mjs';
import { leverOf, loadPolicy, parseRoute } from '../model-router.mjs';
import { limitModel } from '../usage-limit.mjs';
import { startRefusal } from '../worker-policy.mjs';
import { turnBack } from './ctx.mjs';
import * as TR from './router-trial-run.mjs';
import { sumCosts } from './start-login.mjs';
import { existsSync } from 'node:fs';

const outOf = (ctx) => ctx.liveOut ?? liveDir();
const clock = (ctx) => (ctx.pilotOpts?.now ?? Date.now)();
const modelOf = (route) => leverOf(parseRoute(route));
const isLive = (offer) => offer?.arm === 'live';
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
  const policy = ctx.pilotOpts?.policy ?? loadPolicy();
  if (policy.invalid) return { arm: 'live', hold: heldWhy(`the router's settings cannot be used: ${policy.invalid}`) };
  const { routes: chosen, passed_over, outside } = chooseRoutes(s, { ticket: t.key, ready_at: t.fix.at ?? null }, { rows: readLedger(outOf(ctx)), policy, now: clock(ctx),
    sensitivity: ctx.pilotOpts?.facts?.(t.key).sensitivity ?? sensitivityNow(ctx.state, t.key), standing: ctx.pilotOpts?.standing, pilot: TR.outOf(ctx) });
  const starts = new Map(chosen.map((route) => [route, TR.routeStart(ctx, t, parseRoute(route), 'live')])), routes = chosen.filter((route) => !starts.get(route).why);
  passed_over.push(...chosen.filter((route) => !routes.includes(route)).map((route) => ({ route, why: starts.get(route).why })));
  if (outside) return { arm: null, live: true, why: 'its files are sensitive, or not known not to be, and no approved route may take such work' };
  if (!routes.length) return { arm: 'live', hold: heldWhy(over(passed_over)) };
  return { arm: 'live', id: s.id, route: routes[0], model: modelOf(routes[0]), env: starts.get(routes[0]).env, routes, starts, passed_over };
}
//   cloud: its try writes to a cloud session's pull request, which no trial start does
export function routerOffer(ctx, t, { cloud = false } = {}) {
  const trial = cloud ? null : TR.trialOffer(ctx, t);
  return trial?.arm ? trial : liveOffer(ctx, t) ?? trial;
}

// Why a preflight that gave `pre` says its route's model cannot start, or null where that is not what it says. Any that Codex
// fails is that route's alone, as no other approved one starts on its login.
function refusedModel(pre, settledOn, model, codex) {
  if (codex && pre.failure) return pre.limitWhy ?? pre.heldWhy ?? pre.signedOutWhy ?? startRefusal(pre.failure) ?? 'Codex did not pass its preflight';
  if (pre.limit ? limitModel(pre.limitDetails?.type) : !pre.failure && settledOn !== model) return 'its model is at its own limit';
  if (!pre.failure || pre.limit) return null;
  return startRefusal(pre.failure) ?? (/^\s*MODEL\s+FAIL/m.test(pre.failure) ? 'the CLI did not start on its model' : null);
}
// Holds the start of `offer`, whose last preflight, if any, gave `pre`, for `why`.
function holdStart(ctx, t, offer, why, pre, cost) {
  offer.held = why;
  turnBack(ctx, t.key, why);
  ctx.report.say('rerun', `${t.key}: ${why}`);
  ctx.logPreflight?.(t.key, cost);
  return { ...pre, failure: null, limit: false, cost };
}
const NO_COST = { usd: null, turns: null, skipped: true };
// As router-trial-run.mjs trialPreflight. A trial start given up at its preflight is live routing's where that is on, as one
// refused at its offer is: `offer` becomes its offer, and what the trial's preflight cost stays the trial's.
export const routerPreflight = (ctx, t, offer, start, run, settled) => (isLive(offer) ? livePreflight(ctx, t, offer, start, run, settled)
  : TR.trialPreflight(ctx, t, offer, start, run, settled, (vars, spent) => {
    const live = liveOffer(ctx, t);
    if (!live?.arm) return null;
    if (spent && !spent.skipped) ctx.logPreflight?.(t.key, spent);
    Object.assign(offer, { pick: null }, live);
    return live.hold ? holdStart(ctx, t, offer, live.hold, {}, NO_COST) : livePreflight(ctx, t, offer, start, run, settled)(vars);
  }));
// A limit of the whole login, or a failure that is not the model's, is the start's own whichever route it takes, and is
// returned as it is.
const livePreflight = (ctx, t, offer, start, run, settled) => async (vars) => {
  let cost = NO_COST, pre = { cost };
  // On the ledger as it is paid, as no start may come of it.
  const charge = (usd) => usd !== 0 && append(outOf(ctx), { kind: 'preflight', approval: offer.id, ticket: t.key, session: start.sid, usd, at: new Date(clock(ctx)).toISOString() });
  const claude = !vars.AUTOPILOT_CODEX_HOME && !vars.AUTOPILOT_GO_KEY;
  if (!claude) offer.passed_over = offer.routes.map((route) => ({ route, why: 'this repo codes on no Claude subscription now' }));
  for (const route of claude ? offer.routes : []) {
    const { env, pick } = offer.starts.get(route);
    // eslint-disable-next-line no-await-in-loop
    try { pre = await run(pick?.vars ?? vars, env); } catch (e) { charge(TR.chargeOfThrow(e)); throw e; }
    charge(TR.chargeOf(pre.cost));
    cost = sumCosts(cost, pre.cost);
    const why = refusedModel(pre, settled().AUTOPILOT_MODEL, modelOf(route), !!pick);
    if (!why) { Object.assign(offer, { route, model: modelOf(route), pick, session: start.sid }); return { ...pre, cost }; }
    offer.passed_over = [...offer.passed_over, { route, why }];
  }
  // A computer that can start no claude at all refuses every route alike: said as that, once.
  if (pre.failure) ctx.envOutage?.(t.key, { pre });
  return holdStart(ctx, t, offer, heldWhy(over(offer.passed_over)), pre, cost);
};
export function routerHeld(offer, started) {
  if (offer?.held && !started.wait) return { ...started, wait: offer.held, route: true };
  return offer?.arm && offer.pick && !started.wait ? { ...started, pick: offer.pick } : started;
}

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
export const routerLine = (offer) => (isLive(offer) ? ` (live routing chose ${offer.route}${offer.passed_over.length ? `, passing over ${over(offer.passed_over)}` : ''}${offer.why ? `; its router trial start was given up: ${offer.why}` : ''})`
  : offer?.live ? ` (live routing is on, started as usual: ${offer.why})` : TR.trialLine(offer));

// ---- each pass --------------------------------------------------------------------------------------------
// Live start `s` as it stands: nothing while it runs on its own model. One on another model is stopped and its route
// ruled out for every repair; one that ended without naming its model rules its route out for that repair alone.
function settleStart(ctx, s) {
  const out = outOf(ctx), at = new Date(clock(ctx)).toISOString();
  const t = TR.ticketsOf(ctx)[s.ticket], own = t?.session_id === s.session, running = own && t.state === 'running';
  const run = sessionRun(ctx.state, s.ticket, s.session), launched = run?.launched ?? null, identity = launchIdentity(cliOf(parseRoute(s.route)), modelOf(s.route), launched);
  const cut = TR.cutShort(t, run, own && !running), silent = identity === 'unproven' && !!run?.silent;
  if (running && identity !== 'mismatch' && !silent) return;
  if (running && TR.stopSession(ctx, s, clock(ctx))) ctx.report.recovered.push(`${s.ticket}: live routing started it on ${s.route} and its session ${silent ? 'named no model by the end of its start check\'s wait' : `ran ${launched}`}, so it was stopped; its repair starts again on the next approved route, or waits`);
  // A session that never came to run says nothing of its route: nor does one no log names that its ticket has given up,
  // as where the pass died before its worker started (advance.mjs).
  if (run ? !run.ran : !own) return append(out, { kind: 'void', approval: s.approval, session: s.session });
  // A Codex one that met its budget parks, but its repair starts again (startAfresh): it finished nothing.
  const status = identity === 'mismatch' ? 'failed' : cut ? 'cut_short' : identity === 'matched' && run.end !== 'budget' && (run.ok || run.parked) ? 'completed' : 'failed';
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
    append(out, { kind: 'stop', approval: s.id, approved_at: s.approval.approved_at, ...crossed, at: new Date(clock(ctx)).toISOString() });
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
  TR.startAfresh(ctx, new Set(mine(rows).map((r) => r.session)), 'its live routing session was cut short, so its repair starts again as a new session');
}
export function settleRouter(ctx) {
  TR.settleTrial(ctx);
  try { settleLive(ctx); } catch (e) { ctx.report.failed.push(`live routing: this pass could not settle it (${e.message}); the next pass tries again`); }
}
