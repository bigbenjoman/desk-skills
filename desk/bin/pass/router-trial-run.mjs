// The pass's side of a live model pilot (model-router-pilot.mjs, whose gate alone admits a start): a review repair the
// approved plan names starts on the plan's route, held to its limit, and its matched control on the model this repo
// configures. Every other start, and every start the gate refuses, goes ahead as if there were no pilot. Each function
// takes the pass context (pass/ctx.mjs) first.
//
//   trialNamed     whether the plan names a ticket's review repair, as a pilot or a control: a file read, no more
//   trialOffer     what the gate says of starting it now, as the spawn loop reaches it
//   trialPreflight its reservation, then its preflight on the trial's model, which falls back to the ordinary start
//                  where either cannot be had
//   trialBegin     a last reading of its approval, as it is recorded running, and trialVoid where no session came of it
//   trialStarted   a control's start on the ledger, once its worker runs, and trialResumed what a resume of it keeps
//   settleTrial    each pass, before the spawn loop: ended attempts settled, one on another model stopped, a cut-short
//                  one given back, and each finished ticket's outcome recorded
//
// No attempt's session is ever resumed: a resume's spending limit starts afresh, so the plan's would not hold. One cut
// short ends there, and its repair starts again as a new session, on the trial where the plan has a retry left for it.
//
// An attempt on a Codex route runs as a review fix-up on this computer's Codex subscription (start-login.mjs
// routerCodexPick), and leaves a patch that the pass checks and pushes to the pull request (pass.mjs publishCodexPatch): it
// is open until that is done, and has failed where the patch was not published.
import { codexPatchOf } from '../batch-state.mjs';
import { codexAttemptOf, codexFixUp } from '../codex-attempt.mjs';
import { parseRoute, leverOf } from '../model-router.mjs';
import { ticketOutcomes } from '../model-router-evidence.mjs';
import { factsNow } from '../model-router-observe.mjs';
import { append, ledgerFile, readLedger, withLedgerLock } from '../model-router-paid.mjs';
import { LIVE_ACTIVITY, LIVE_ADAPTER, controlStart, endsOf, launchFault, liveStarts, pilotDir, pilotHolds, pilotStart, planIn, replayPilot, saveReport, sessionRun, startsOf } from '../model-router-pilot.mjs';
import { readReport } from '../router-codex.mjs';
import { recordStop, repoSlug } from '../desk-env.mjs';
import { triesMade, workerFinished } from '../fix-tries.mjs';
import { deskMerged, readLog } from '../merge-log.mjs';
import { everyTicket } from '../queue-store.mjs';
import { limitModel } from '../usage-limit.mjs';
import { endProcs, processRows, targetPids, workerProcs } from '../worker-stop.mjs';
import { toResume } from './shared.mjs';
import { preflightCost, routerCodexPick, sumCosts } from './start-login.mjs';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

// The share of an attempt's limit its preflight and worker are given: Claude checks its budget between turns, so the
// last one can pass it.
const HEADROOM = 0.9;
const COMMIT = /^[0-9a-f]{40}$/;

export const outOf = (ctx) => ctx.pilotOut ?? pilotDir();
export const slugOf = (ctx) => ctx.pilotOpts?.repo ?? repoSlug();
export const ticketsOf = (ctx) => everyTicket(ctx.queue());
// Ticket `t` with no pull request status where its worktree already holds the commit that status names: an attempt cut
// short after it committed leaves one read before it, and its work is at the worktree's own commit. A status naming a
// commit the worktree lacks, someone else's push, is kept.
function atItsWork(t) {
  const head = t.pr_status?.head;
  const held = head && t.worktree && spawnSync('git', ['-C', t.worktree, 'merge-base', '--is-ancestor', head, 'HEAD'], { stdio: 'ignore' }).status === 0;
  return held ? { ...t, pr_status: null } : t;
}
// What every question to the gate is asked with; ctx.pilotOpts stands in for this computer's in a test.
const asking = (ctx) => ({ out: outOf(ctx), adapter: LIVE_ADAPTER, facts: (key) => { const t = ticketsOf(ctx)[key]; return t ? factsNow(ctx.state, atItsWork(t)) : { head: null }; }, ...ctx.pilotOpts });
export const inRepair = (t) => t.fix?.kind === 'review' && !t.fix.finished;

// -> { arm: 'pilot' | 'control', plan, kase } | null
export function trialNamed(ctx, t) {
  if (!inRepair(t) || ctx.dry) return null;
  const { plan } = planIn(outOf(ctx));
  if (plan?.activity !== LIVE_ACTIVITY || plan.repo !== slugOf(ctx)) return null;
  const kase = plan.cases.find((c) => c.ticket === t.key || c.control === t.key);
  return kase ? { arm: kase.ticket === t.key ? 'pilot' : 'control', plan, kase } : null;
}

// How review repair `t` starts on parsed route `r` for the router's `side`: its spawn variables, and on Codex the pick that
// stands in for the start's own.  -> { env, pick: null | <pick> } | { why } it cannot
export function routeStart(ctx, t, r, side) {
  const env = { AUTOPILOT_ROUTER_TRIAL: side, AUTOPILOT_MODEL: leverOf(r), AUTOPILOT_EFFORT: r.effort };
  if (r.provider !== 'codex') return { env, pick: null };
  // As for a pull request Codex built.
  if (!codexFixUp({ ...t, codex_built: true }) || !Number.isInteger(Number(t.fix.pr ?? NaN))) return { why: 'a Codex worker only edits the pull request\'s own branch, which this repair does not' };
  const { pick, why } = routerCodexPick(ctx, leverOf(r));
  return pick ? { env: { ...env, AUTOPILOT_CODEX_FIX: String(t.fix.pr) }, pick } : { why };
}
// -> { arm, env (its spawn variables; a control's model is the start's own, trialPreflight), ... } to start it on the
//    trial, { arm: null, why } to start it as usual, or null where it has nothing to say of it. Each side runs at the
//    effort its route in the plan names, whatever this repo's row or a lever gives the start, as it is evidence for that.
export function trialOffer(ctx, t) {
  const named = trialNamed(ctx, t);
  if (!named) return null;
  const { arm, plan, kase } = named, usual = (why) => ({ arm: null, why });
  if (arm === 'control') {
    // One control is one repair: the same one started again is still it, and a later one is an ordinary repair.
    const begun = liveStarts(readLedger(outOf(ctx)), plan.digest).get(t.key);
    if (begun && begun.ready_at !== (t.fix.at ?? null)) return null;
    const ask = controlStart({ ticket: t.key, activity: LIVE_ACTIVITY }, asking(ctx));
    if (!ask.admitted) return usual(ask.refusal.why);
    const own = parseRoute(ask.control_route), bad = own.provider === 'claude' ? launchFault(own) : 'desk starts a control on Claude alone';
    return bad ? usual(bad) : { arm, pair: kase.ticket, plan_digest: ask.plan_digest, env: { AUTOPILOT_ROUTER_TRIAL: arm, AUTOPILOT_EFFORT: own.effort } };
  }
  const route = parseRoute(plan.route), fault = launchFault(route);
  if (fault) return usual(fault);
  const ask = pilotStart({ ticket: t.key, activity: LIVE_ACTIVITY, plan_digest: plan.digest }, asking(ctx));
  if (!ask.admitted) return usual(ask.refusal.why);
  const { env, pick, why } = routeStart(ctx, t, route, arm);
  return why ? usual(why) : { arm, route: plan.route, plan_digest: plan.digest, attempt_usd: ask.attempt_usd, model: leverOf(route), env, pick };
}

// What a preflight is charged at: nothing where no call was made, null where its cost is not known.
export const chargeOf = (cost) => (cost.skipped ? 0 : cost.usd ?? null);
// That of one whose run threw `e`. A start ahead of it stopped the loop (start-lane.mjs Dropped): `got` is what its
// preflight gave, null where none was made. Any other throw leaves its cost unknown.
export const chargeOfThrow = (e) => chargeOf(e.got ? preflightCost(e.got.out) : { usd: null, skipped: e.got === null });
// The preflight of ticket `t`'s start with offer `trial`, for its session `sid`: `run(vars, env)` runs one on login
// variables `vars` with `env` laid over them, and `settled()` is the start's variables as the last one left them, where
// an attempt's budget is set: its limit less what its preflight cost, as the ledger charges both. An attempt is reserved
// before anything is paid for it, on a second reading of its approval, and what its preflight cost is recorded at once.
// One whose reservation is refused, whose model cannot start or is at a limit of its own, that would start on another, or
// whose preflight leaves no known budget, is no attempt: it is given up at that cost, the start is preflighted again as an
// ordinary one, and `trial` says why. On Codex every limit is the model's own, as the ordinary start is on Claude. `base` is the model this repo configures, a control's whatever its own levers drew.
// `next(vars, spent)`, asked before that ordinary preflight with what the attempt's own cost (null for none made), gives the
// start's preflight where something else decides it, or null.
export const trialPreflight = (ctx, t, trial, { sid, base }, run, settled, next = () => null) => async (vars) => {
  if (!trial?.arm) return run(vars, {});
  const drop = (why) => { trialVoid(ctx, trial); Object.assign(trial, { arm: null, why }); };
  const usual = async (spent = null) => {
    const decided = await next(vars, spent);
    if (decided) return decided;
    const again = await run(vars, {});
    return spent ? { ...again, cost: sumCosts(spent, again.cost) } : again;
  };
  if (vars.AUTOPILOT_CODEX_HOME || vars.AUTOPILOT_GO_KEY) { drop('its session starts on no Claude login'); return usual(); }
  if (trial.arm === 'control') return run(vars, { ...trial.env, AUTOPILOT_MODEL: base });
  const held = pilotStart({ ticket: t.key, activity: LIVE_ACTIVITY, plan_digest: trial.plan_digest }, { ...asking(ctx), launcher: liveLauncher(ctx, { session: sid, ready_at: t.fix.at ?? null, now: ctx.pilotOpts?.now }) });
  if (!held.started) { drop(held.refusal?.why ?? held.why); return usual(); }
  trial.attempt_id = held.attempt_id;
  const charge = (usd) => {
    append(outOf(ctx), { kind: 'preflight', attempt_id: trial.attempt_id, usd });
    return usd;
  };
  let pre;
  try { pre = await run(trial.pick?.vars ?? vars, trial.env); } catch (e) {
    // Settled now, as the loop may give the ticket again this pass.
    charge(chargeOfThrow(e));
    trialVoid(ctx, trial);
    replayPilot({ ...asking(ctx), launcher: liveLauncher(ctx) });
    throw e;
  }
  const spent = charge(chargeOf(pre.cost));
  const own = pre.limit && (!!trial.pick || limitModel(pre.limitDetails?.type));
  if (pre.limit && !own) { trialVoid(ctx, trial); return pre; }
  if (own || (!pre.failure && settled().AUTOPILOT_MODEL !== trial.model)) drop(`${trial.model} is at its own limit`);
  else if (pre.failure) drop(`${trial.model} did not pass its preflight`);
  else {
    const budget = spent === null ? 0 : Math.floor((trial.attempt_usd * HEADROOM - spent) * 100) / 100;
    if (budget > 0) {
      settled().AUTOPILOT_BUDGET_USD = String(budget);
      return pre;
    }
    drop(spent === null ? 'its preflight did not say what it cost' : 'its preflight left nothing of its limit');
  }
  return usual(pre.cost);
};

// Whether parked ticket `t`'s Codex session, with log `run` (sessionRun's), was ended from outside, as by a restart: it says how
// it ended where it ends by itself.
const interrupted = (t, run) => t.state === 'parked' && !!codexAttemptOf(t) && !!run && !run.end;
// Whether something other than its own work ended a session, with log `run`; `own` where it is still ticket `t`'s, which is not running.
export const cutShort = (t, run, own) => !!run?.cut || (own && (interrupted(t, run) || (toResume(t) && t.resume !== 'budget')));

// The launcher the gate starts, watches and stops an attempt through. Its start only records the session: the worker
// itself is the spawn loop's to start, once the reservation is held.
export function liveLauncher(ctx, { session = null, ready_at = null, now = Date.now } = {}) {
  const out = outOf(ctx);
  // `usd` is what its preflight cost, null where that is not known.
  const launchOf = (id) => {
    const rows = readLedger(out).filter((r) => r.attempt_id === id), of = (kind) => rows.find((r) => r.kind === kind) ?? null;
    return { row: of('launch'), voided: !!of('launch_void'), usd: of('preflight')?.usd ?? null };
  };
  return {
    adapter: LIVE_ADAPTER,
    start({ attempt_id, ticket, plan_digest }) {
      append(out, { kind: 'launch', attempt_id, plan_digest, ticket, session, ready_at, at: new Date(now()).toISOString() });
    },
    // One recorded and not seen since (its worker still starting, or another repo's) is out of sight, never ended.
    observe(id) {
      const { row, voided, usd } = launchOf(id);
      if (!row) return null;
      // One that never ran still cost its preflight.
      if (voided) return { live: false, ran: false, usd };
      const t = ticketsOf(ctx)[row.ticket], run = sessionRun(ctx.state, row.ticket, row.session), own = t?.session_id === row.session;
      if (own && t.state === 'running') return { live: true, launched: run?.launched ?? null, silent: !!run?.silent };
      const patched = run?.end === 'patch';
      if (patched && own && t.state === 'parked' && codexPatchOf(ctx.state, t.key, t.park?.question)) return null;
      return run && { live: false, ...run, ...(run.ran ? {} : { usd }), ...(patched ? { ok: own && t.state === 'done' } : {}), cut: cutShort(t, run, own) };
    },
    stop(id) {
      const { row } = launchOf(id), silent = sessionRun(ctx.state, row.ticket, row.session)?.silent;
      if (stopSession(ctx, row, now())) ctx.report.recovered.push(`${row.ticket}: router trial attempt ${id} ${silent ? 'named no model by the end of its start check\'s wait' : 'ran on another model than the approved one'}, so it was stopped; its repair starts again on the configured model`);
    },
  };
}
// Ends session `session` of ticket `ticket`, which ran on a model it was not started for, and puts the ticket back to start
// again, the commit its worktree is at recorded as its own, so that work holds up no later start (pass.mjs busyWorktree).
// Throws where the session outlives it.  -> whether the ticket was still that session's
export function stopSession(ctx, { ticket, session }, at) {
  const rows = ctx.processRows ?? processRows, target = workerProcs(session, rows());
  recordStop(ctx.state, { key: ticket, at, pids: targetPids(target, rows()) });
  const { left } = (ctx.endProcs ?? endProcs)(target, { graceMs: 5000 });
  if (left.length) throw new Error(`pid ${left.join(', ')} outlived its stop`);
  const t = ticketsOf(ctx)[ticket];
  if (t?.session_id !== session) return false;
  ctx.recordWorkerHead?.(t);
  ctx.q('set', ticket, 'state=triaged', 'session_id=null', 'resume=null', 'usage_paused=null');
  return true;
}

// A last reading, as an attempt is recorded running, of the approval it was reserved under and the stops, either of
// which may have changed while its preflight ran.
//   -> whether the start may go on; where not, the attempt is the caller's to give up (trialVoid), and the next pass
//      decides the start afresh
export function trialBegin(ctx, t, trial) {
  if (trial?.arm !== 'pilot') return true;
  const { refusal } = pilotHolds({ attempt_id: trial.attempt_id }, asking(ctx));
  if (!refusal) return true;
  ctx.report.say('rerun', `${t.key}: its router trial attempt was refused as it was about to start (${refusal.why}), so nothing started; the next pass decides it again`);
  return false;
}
// Gives up the attempt `trial` holds, if any: no session came of it, so it is settled at what its preflight cost.
export function trialVoid(ctx, trial) {
  if (!trial?.attempt_id) return;
  append(outOf(ctx), { kind: 'launch_void', attempt_id: trial.attempt_id });
  trial.attempt_id = null;
}
// `at` is a time before its worker was started, which its log's own start follows.
export function trialStarted(ctx, t, trial, { sid, model, at }) {
  if (trial?.arm === 'control') append(outOf(ctx), { kind: 'control', plan_digest: trial.plan_digest, ticket: t.key, pair: trial.pair, session: sid, model: model || 'default', effort: trial.env.AUTOPILOT_EFFORT, ready_at: t.fix.at ?? null, at });
}
// The spawn variables ticket `t`'s session is resumed with where it is a control's: all of it runs at its route's effort.
export function trialResumed(ctx, t) {
  const own = startsOf(readLedger(outOf(ctx)), ['control']).find((r) => r.session === t.session_id);
  return own ? { AUTOPILOT_ROUTER_TRIAL: 'control', AUTOPILOT_EFFORT: own.effort } : {};
}
export const trialLine = (trial) => (!trial ? '' : trial.arm === 'pilot' ? ` (router trial attempt ${trial.attempt_id})` : trial.arm === 'control' ? ` (router trial control for ${trial.pair})`
  : ` (named in the router trial, started as usual: ${trial.why})`);

// ---- each pass --------------------------------------------------------------------------------------------
// The fix tries after the trial's that changed code: a review of a head or a screenshot try is none.
const reworkOf = (t, since) => triesMade((t.fix_tries ?? []).filter((x) => Date.parse(x.at) > Date.parse(since) && !['rereview', 'capture'].includes(x.kind) && (!x.finished || workerFinished(x))));
// How ticket `t`, started live as `start`, went, as an outcomes.jsonl line, or null while it is open. `words` is how each
// ticket ended (ticketOutcomes). Its gate passed only where desk itself merged the head recorded, as the merge log's
// `events` show (deskMerged), never by hand.
function outcomeOf(ctx, t, start, digest, { now, events, words }) {
  const word = words.get(t.key);
  // merged_at keeps a ticket's first merge, which may be of an earlier pull request.
  const merged = word === 'merged' ? t.merge?.at ?? t.merged_at : null;
  const ended = merged ?? (word === 'not_merged' ? new Date(now).toISOString() : null);
  if (!ended || Date.parse(ended) < Date.parse(start.at)) return null;
  const m = merged && COMMIT.test(t.merge?.head_sha ?? '') ? t.merge : null;
  const head = m && deskMerged(events, { repo: ctx.GH_REPO, pr: m.pr, by: m.by, head: m.head_sha }) ? m.head_sha : null;
  return { v: 1, plan_digest: digest, ticket: t.key, ready_at: start.ready_at, ended_at: ended, accepted_head: head, gate: head && { head, passed: true },
    rework: start.ready_at ? reworkOf(t, start.ready_at) : null, escaped: null, safety: [] };
}

export function settleTrial(ctx) {
  const out = outOf(ctx);
  if (ctx.dry || !existsSync(ledgerFile(out))) return;
  const now = (ctx.pilotOpts?.now ?? Date.now)();
  try {
    const before = readLedger(out).length;
    replayPilot({ ...asking(ctx), launcher: liveLauncher(ctx) });
    for (const why of new Set(readLedger(out).slice(before).filter((r) => r.kind === 'stop').map((r) => r.why))) ctx.report.advanced.push(`router trial: no new attempt starts, and later repairs use the configured model: ${why}`);
    const { plan } = planIn(out);
    if (plan?.repo === slugOf(ctx)) {
      const q = ctx.queue(), tickets = everyTicket(q), events = readLog(), words = ticketOutcomes(q);
      withLedgerLock(out, () => {
        const rows = readLedger(out), told = new Set(endsOf(rows, plan.digest).map((r) => r.ticket));
        for (const [key, start] of liveStarts(rows, plan.digest)) {
          const t = tickets[key], outcome = t && !told.has(key) ? outcomeOf(ctx, t, start, plan.digest, { now, events, words }) : null;
          if (outcome) append(out, { kind: 'end', plan_digest: plan.digest, ticket: key, pr: t.merge?.pr ?? t.result?.pr ?? null, outcome });
        }
      });
      // Only where this batch holds every ticket of the plan, as its costs are read from this batch's logs.
      const first = !readReport(out, plan.digest), report = plan.cases.every((c) => tickets[c.ticket] && tickets[c.control]) ? saveReport(asking(ctx)) : null;
      if (report && first) ctx.report.advanced.push(`router trial: every repair it started has ended, and its report is kept (${report.verdict}): model-router-pilot.mjs report prints it`);
    }
  } catch (e) { ctx.report.failed.push(`router trial: its attempts were not settled this pass (${e.message}); the next pass tries again`); }
  // Whatever was settled above, so that no attempt's session is resumed past its limit.
  startAfresh(ctx, new Set(startsOf(readLedger(out), ['launch']).map((r) => r.session)), 'its router trial session ended before its repair was done, so the repair starts again as a new session');
}
// Has each ticket whose session is one of `sessions` and was to be resumed start again as a new one, saying `line`. One
// stopped for a planned reboot is left until that is over, as its wait is read from the resume. So does a Codex one that
// waits for its subscription, was interrupted or stopped at its budget: its repair need not wait for that, as this repo codes on Claude.
export function startAfresh(ctx, sessions, line) {
  for (const t of Object.values(ctx.queue().tickets)) {
    if (t.state === 'parked' && sessions.has(t.session_id)) {
      const run = sessionRun(ctx.state, t.key, t.session_id);
      if (!run?.cut && run?.end !== 'budget' && !interrupted(t, run)) continue;
      const { ok, out } = ctx.qRun(['requeue', t.key]);
      if (ok) ctx.report.advanced.push(`${t.key}: ${line}`);
      else ctx.report.failed.push(`${t.key}: ${line}, but it could not be requeued (${String(out).trim().split('\n').at(-1)})`);
      continue;
    }
    if (!toResume(t) || !sessions.has(t.session_id) || (t.resume === 'reboot' && ctx.rebootReady(t).wait)) continue;
    ctx.q('set', t.key, 'resume=null', 'resume_why=null', 'usage_paused=null', 'budget_resumed=null');
    ctx.report.advanced.push(`${t.key}: ${line}`);
  }
}
