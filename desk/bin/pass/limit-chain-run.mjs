// pass.mjs's side of the fallback order (pass/limit-chain.mjs): what it reads before the usage-limit
// step, what it decides and records after it, and which tickets the order takes. Kept here, not in
// pass.mjs, so pass.mjs does not grow.
import { slowHold, slowWhy } from '../codex-holds.mjs';
import { codexReading } from '../codex-usage.mjs';
import * as E from '../desk-env.mjs';
import {
  readFallbackState,
  writeFallbackState,
} from '../fallback-state.mjs';
import { goStartGate } from '../go-usage.mjs';
import { resumedStage } from '../handoff.mjs';
import { subTitle } from '../logins.mjs';
import { isEndpointVendor } from '../machine.mjs';
import { creditType } from '../usage-limit.mjs';
import { fullWindow } from '../usage-pace.mjs';
import { readLoginUsage } from '../usage-probe.mjs';
import { endpointStartWhy } from '../worker-endpoint.mjs';
import {
  codexRefused,
  nativeModel,
  pinnedToTokenPass,
  recordedVendor,
  routeGuard,
  startedOn,
  vendorRoute,
} from '../worker-policy.mjs';
import {
  chainApplies,
  chainRecord,
  chainTakes,
  decideChain,
  decidePinned,
  stageWait,
  walkChain,
} from './limit-chain.mjs';
import {
  creditMark,
  sameLogin,
  toHandoff,
  toResume,
} from './shared.mjs';
import { freshPick, loginGate, movedPick, recordedPick } from './start-login.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export { chainTakes };
export { storedReading, withReading } from './hold-reading.mjs';
export { chainPick } from './start-login.mjs';

// Before the usage-limit step. The order is walked only where it could act this pass: the setting on,
// the repo coding on the Claude default, and a limit on its login stored (`stored`), met by a paused
// worker (`pausedHere`), or still standing by the last decision's record (`still`): once the paused
// workers that showed Claude's limit have moved to Go, nothing on its login shows it again, so its
// recorded reset carries it, and a reset not known holds until a probe succeeds (`lifted`). A reading
// of the login newer than the record that finds no window full lifts it too (`freeSince`): the
// recorded reset can be days out of date once the account's limit moved or was lifted early. The
// reading is usage-probe.mjs readLoginUsage's: the login's own probe output alone, no worker logs.
// A limit on another login holds nothing here: a record, or a stored hold, from before the repo's
// subscription changed is stale, and chainAfter writes the record lifted. `holdLogin(h, on)` is
// pass.mjs storedHoldLogin: the login `h.login_dir` names (undefined is the pass's own login), given
// as `on` where both are on one account.
// `tickets` is the queue's, for the subscriptions its tickets started on (pinBefore, startGates).
//   -> { fallback, applies, prev, still, walk, pin: pinBefore's, gates: startGates' }
export async function chainBefore({ subs, repoSub, repoGo = null, tickets = [], repoLogin, holdLogin, lifted, checkLogin, stored, pausedHere, reading = (login) => readLoginUsage({ login }) }) {
  const fallback = { ...E.vendorFallback(), on: false };
  const applies = chainApplies(repoSub);
  const read = readFallbackState();
  const here = (h) => sameLogin(repoLogin, holdLogin(h, repoLogin));
  const recorded = !!(read.active || read.hold);
  const stale = recorded && !here({ login_dir: read.claude_login });
  // A stale record's start time says nothing of this login.
  const prev = stale ? { ...read, since: null } : read;
  const back = prev.claude_back_at ? Math.floor(Date.parse(prev.claude_back_at) / 1000) : null;
  const resetsAt = Number.isFinite(back) ? back : null;
  const held = applies && recorded && !stale && !lifted({ resetsAt }, repoLogin);
  const judged = held ? reading(repoLogin) : null;
  const still = held && !freeSince(judged, prev.since)
    ? { type: 'unknown', resetsAt, preflight: null, login: repoLogin, reading: judged } : null;
  const walk = fallback.on && fallback.order.length && applies && ((stored && here(stored)) || pausedHere || still)
    ? await walkChain({ fallback, subs, endpointGate: (sub) => goStartGate(sub), codexState: (sub) => codexState(sub, checkLogin), goConfig: E.parseConfig(), since: prev.since })
    : null;
  return { fallback, applies, prev, still, walk, pin: await pinBefore({ subs, repoSub, repoGo, tickets, checkLogin }), gates: await startGates({ subs, repoSub, tickets }) };
}
// The start gate of endpoint provider row `sub`, refusing too where its model may not start here.
async function endpointStartGate(sub) {
  const gate = await goStartGate(sub);
  const why = gate.why ? null : endpointStartWhy(sub.model, { keyFile: sub.dir, check: gate.check });
  return why ? { ...gate, why, kind: 'start' } : gate;
}
// The start gate of each endpoint subscription a ticket of `tickets` started on that the repo no longer codes
// on (worker-policy.mjs startedOn), by its key file.   -> Map
async function startGates({ subs, repoSub, tickets }) {
  const gates = new Map();
  for (const t of tickets) {
    const was = t.state === 'done' ? null : startedOn(t, repoSub, subs);
    // eslint-disable-next-line no-await-in-loop
    if (was?.go && !was.why && !gates.has(was.go.dir)) gates.set(was.go.dir, await endpointStartGate(was.go));
  }
  return gates;
}
// The same for a repo pinned to Token Pass, `repoGo` its start gate as this pass read it: the order is
// walked only with its credit read as used up and the setting on. The pin's own subscription, where the
// order names Token Pass, is not asked again. A vendor counts as usable only where its worker could
// start: an endpoint model the repo's config §3 names and whose allowance reads, a Codex login the worker
// policy has not held, nor slow starts (codex-holds.mjs), with a model it can fix, where config §3
// codex-review is yes. `recorded` is the start gate of each other endpoint provider a ticket of `tickets`
// started on, by vendor, while that provider is set up and allowed, whether or not the credit is back.
//   -> { gate, fallback, walk, baseWalk: the walk for a worker on the batch base, recorded } | null for any other repo
async function pinBefore({ subs, repoSub, repoGo, tickets, checkLogin }) {
  if (!repoGo || !pinnedToTokenPass(repoSub)) return null;
  const fallback = E.vendorFallback();
  const endpointGate = async (sub) => (sub.dir === repoGo.sub.dir ? repoGo : endpointStartGate(sub));
  const codex = (sub) => {
    const refused = codexRefused();
    if (refused) return { unusable: refused, until: null };
    const s = codexState(sub, checkLogin);
    if (s.unusable) return s;
    if (!routeGuard({ CODEX_HOME: sub.dir })) return { ...s, unusable: 'is held, as it ran a model desk did not ask for' };
    const slow = slowHold(sub.dir);
    if (slow) return { ...s, unusable: slowWhy(slow) };
    return nativeModel(sub.dir) ? s : { ...s, unusable: 'has no model desk can fix a worker to' };
  };
  const walkOf = (order) => walkChain({ fallback: { ...fallback, order }, subs, endpointGate, codexState: codex });
  const walk = repoGo.spent && fallback.on ? await walkOf(fallback.order) : null;
  // A worker on the batch base commits and pushes, which Codex does not, so its walk passes Codex over.
  const baseWalk = walk?.pick?.vendor === 'codex' ? await walkOf(fallback.order.filter((v) => v !== 'codex')) : walk;
  const recorded = {};
  for (const vendor of new Set(tickets.map((t) => recordedVendor(t, repoSub)).filter(Boolean))) {
    const route = vendorRoute(vendor, subs);
    // eslint-disable-next-line no-await-in-loop
    if (route) recorded[vendor] = await endpointGate(route.go);
  }
  return { gate: repoGo, fallback, walk, baseWalk, recorded };
}
// Reading `r` (usage-pace.mjs newestReading's) shows the login free since ISO time `since`: read after
// it, naming the 5-hour or 7-day window, with no window full.
export function freeSince(r, since, now = Date.now()) {
  const from = since ? Date.parse(since) : NaN;
  if (!r || r.at == null || !Number.isFinite(from) || r.at <= from) return false;
  if (!r.five_hour && !r.seven_day) return false;
  return fullWindow(r, now) == null;
}
// A Codex login's state for the walk: usable only signed in, and not at its own limit.
function codexState(sub, checkLogin) {
  const c = checkLogin(sub);
  const unusable = c?.state === 'signed in' ? null : c?.state === 'signed out' ? 'is signed out' : `could not be checked (${c?.why ?? 'no answer'})`;
  const { until, claude } = codexReading(sub);
  return { unusable, until, claude };
}

// After the usage-limit step: the decision (decideChain), recorded every pass for desk-q and the Desk
// app (fallback-state.mjs), each switch said in one line. `usageHold` is the batch's hold on the
// repo's Claude login (pass.mjs USAGE_HOLD). Claude's limit known only from the record holds the batch
// as a stored hold would (`hold`), so everything the order does not take still waits for Claude.
// A repo pinned to Token Pass has its own decision (decidePinned), recorded beside it as `pinned`: `moved`
// is where its new coding work goes. The worker policy allows a start there only on that record, so one
// not written (a dry run, a failed write) moves nothing. `ctx.pinStays` is why its work that waits does, and
// `ctx.baseMoved` where a worker on the batch base goes, or null (start-basefix.mjs), and `ctx.baseHeld` what
// holds every such worker (baseCreditHeld), and `ctx.startGates` startGates' answer (recordedGate).
//   -> { chain: the vendor new coding work goes to, or null, hold: the usage hold to set, or null, moved,
//        record: what the pass's decision record says of the Claude order (chainRecord), or null }
export function chainAfter(before, { usageHold, dry, report, ctx = {} }) {
  const claude = usageHold ?? before.still;
  const d = decideChain({ applies: before.applies, fallback: before.fallback, claude, walk: before.walk, prev: before.prev });
  const p = before.pin ? decidePinned({ ...before.pin, prev: before.prev.pinned }) : null;
  let moved = p?.chain ?? null;
  ctx.pinStays = p?.stays ?? null;
  ctx.baseMoved = p?.base ?? null;
  const unrecorded = (why) => { if (moved) ctx.pinStays = `its move to ${moved.label} was not recorded (${why})`; moved = null; ctx.baseMoved = null; };
  if (d.line) report.advanced.push(d.line);
  if (dry) unrecorded('dry run');
  else {
    try { writeFallbackState({ ...d.state, pinned: p?.pinned ?? null }); } catch (e) {
      const why = String(e?.message ?? e).split('\n')[0];
      report.stalled.push(`fallback: its state was not recorded (${why})`);
      unrecorded(why);
    }
  }
  if (p?.line && (moved || !p.chain)) report.advanced.push(p.line);
  ctx.baseHeld = baseCreditHeld(ctx);
  ctx.startGates = before.gates ?? null;
  return { chain: d.chain, hold: !usageHold && before.still ? before.still : null, moved, record: chainRecord({ applies: before.applies, claude, walk: before.walk, decision: d }) };
}
// What holds every worker on the batch base: the repo's Token Pass pin at its credit limit, with nowhere for
// such a worker to move.   -> { why, paused: the credit and its reset, as a queue row keeps them } | null
function baseCreditHeld(ctx) {
  const gate = pinnedToTokenPass(ctx.repoSub) && ctx.repoGo?.kind === 'limit' && !ctx.baseMoved ? ctx.repoGo : null;
  return gate && { why: `${subTitle(gate.sub)} is ${gate.why}; ${ctx.pinStays}`, paused: creditMark(creditType(gate.sub.tool), gate.resetsAt ?? null) };
}
// The pick for ticket `t` where the pinned repo's order takes it (`moved`, chainAfter's), or undefined
// where it does not: new coding work only, as chainTakes reads it. One an older order marked as moved
// (login_moved.to) carries a session's work, so it is not new.
export const movedStart = (ctx, moved, t, worktrees) => (takesMoved(moved, t, chainFacts(t, worktrees)) ? movedPick(ctx, moved) : undefined);
const takesMoved = (moved, t, is) => !!moved && !t.login_moved?.to && chainTakes(moved, t, is);
// The pick for a later session of ticket `t` (a handoff, a fix try, a round resumed at a later stage) that
// started on another subscription than the repo's now: that subscription's, by its gate (recordedGate). So is
// one with a PR and its worktree kept, while that subscription takes a start: it may restart at Stage 3 for
// changed Decisions (start-local.mjs decisionsRestart), known only after this pick, which stagePick settles.
// Undefined for any other ticket, one that started on Codex included, and, on a Token Pass pin, where that
// provider is no longer set up or allowed: its next session is the pin's.
export function laterStart(ctx, pin, t, worktrees) {
  const gate = recordedGate(ctx, pin, t);
  return gate && runsLater(gate, chainFacts(t, worktrees)) ? recordedPick(ctx, gate, t.key) : undefined;
}
const laterFor = (is) => is.handoff || is.fixing || is.later;
const runsLater = (gate, is) => laterFor(is) || (is.pr && is.kept && !gate.why);
// Whether only ticket `t`'s start can tell which provider it runs on: laterStart picks its recorded one for
// its PR and kept worktree alone, and stagePick may give it back to the pin.
export function startDecides(ctx, pin, moved, t, worktrees) {
  const gate = recordedGate(ctx, pin, t);
  const is = chainFacts(t, worktrees);
  return !!gate && !laterFor(is) && runsLater(gate, is) && !takesMoved(moved, t, is);
}
// The start gate of the subscription ticket `t` started on, where it is not the repo's now: an endpoint
// provider's of a Token Pass pin in `pin` (pinBefore's `recorded`), else what worker-policy.mjs startedOn
// names, refusing with its `why` where it is removed, off or not allowed; a Claude login's holds `login`, and
// refuses too where it is signed out, on another account or failing its health check (start-login.mjs loginGate).
function recordedGate(ctx, pin, t) {
  const onPin = pin?.recorded?.[recordedVendor(t, ctx.repoSub)];
  const was = !onPin && ctx.startGates ? startedOn(t, ctx.repoSub, ctx.subs) : null;
  if (!was) return onPin;
  if (was.login) { const gate = was.why ? was : { ...was, ...loginGate(ctx, was.login) }; return { ...gate, kind: gate.why ? 'start' : null }; }
  if (was.why) return { sub: was.go, label: was.label, why: `${was.label} ${was.why}`, kind: 'start' };
  return ctx.startGates.get(was.go.dir) ?? { sub: was.go, why: null, kind: null };
}
// The start gate of the provider ticket `t` started on, where its start at `stage` is that provider's and `pick`
// is another's, or null. A start this gate refuses is held for that ticket alone.
export const stageGate = (ctx, pin, t, pick, { stage, fixing }) => (stage && !fixing && !pick?.recorded ? recordedGate(ctx, pin, t) ?? null : null);
// The spawn loop's pick `pick` once the start's `stage` is known (null is Stage 0): a later stage of a ticket
// that started on another subscription is that subscription's, waiting where it refuses a start, and any
// other start is freshPick's.
export function stagePick(ctx, pin, t, pick, { stage, fixing }) {
  const gate = stageGate(ctx, pin, t, pick, { stage, fixing });
  return gate ? recordedPick(ctx, gate, t.key) : freshPick(ctx, pick, { stage, fixing });
}
// The pick for ticket `t` where it does not start on the repo's subscription, or undefined where it does.
export function offPinStart(ctx, pin, moved, t, worktrees) {
  const later = laterStart(ctx, pin, t, worktrees);
  return later === undefined ? movedStart(ctx, moved, t, worktrees) : later;
}
// The subscription such a ticket's next session draws on, by offPinStart's rules, for the pass's decision
// record: { go }, { codex } or { login, name }, or null where it is the repo's own.
export function offPinSub(ctx, pin, moved, t, worktrees) {
  const gate = recordedGate(ctx, pin, t);
  const is = chainFacts(t, worktrees);
  if (gate && runsLater(gate, is)) return gate.login ? { login: gate.login, name: gate.login.name } : { go: gate.sub };
  if (!takesMoved(moved, t, is)) return null;
  return moved.vendor === 'codex' ? { codex: moved.sub } : { go: moved.sub };
}

// What chainTakes and laterStart read of ticket `t`: whether it resumes, hands off, runs a fix try, has a PR
// open, has its worktree kept under `worktrees`, or resumes at a later stage there.
export function chainFacts(t, worktrees) {
  const kept = existsSync(join(worktrees, t.key));
  return { resume: toResume(t), handoff: toHandoff(t), fixing: !!(t.fix && !t.fix.finished),
    pr: t.result?.pr != null || t.draft_pr != null, kept, later: kept && resumedStage(t) != null };
}

// What of ticket `t`'s stage keeps it off the order (stageWait), for the pass's decision record: null where
// the order names no vendor (`chain`).
export const recordedWait = (t, { chain, worktrees }) => (chain ? stageWait(chain.vendor, t, chainFacts(t, worktrees)) : null);

// The order's move marker (login_moved.to) is spent once the endpoint provider's start it was for is
// running: a later handoff of that ticket waits for Claude. A start deferred or refused keeps it for the
// next pass.
export function spendMoveMarks(keys, tickets, set) {
  for (const k of keys) if (tickets[k]?.state === 'running' && tickets[k].login_moved?.to) set(k, 'login_moved.to=null');
}
// The endpoint provider the order sends new coding work to now, for the usage-limit step's moves of
// paused workers (pass/advance.mjs decideUsageLimit `chainTo`): { vendor, label }, or null where it sends
// none there (Codex, which takes no paused worker, or nothing).
export function chainTo(before) {
  const p = before.walk?.pick;
  return p && isEndpointVendor(p.vendor) ? { vendor: p.vendor, label: p.label } : null;
}
