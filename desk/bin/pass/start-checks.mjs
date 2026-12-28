// The checks a start makes before its worker runs: a free port and its lease, the memory share, the model
// its levers draw, the preflight, and what each records. pass.mjs calls these from its spawn loop, and the
// modules that start a worker through the pass context (pass/ctx.mjs). Each takes that context first and
// reads from it, at the call, the pass's state and helpers by their pass.mjs names (STATE and DRY as its
// state and dry), what reads the process table, a port or another batch's files among them, so a stand-in
// context starts no process.
import { recordAsks } from '../ask-ledger.mjs';
import { isEndpointModel } from '../bench-gate.mjs';
import { ALIAS } from '../config-schema.mjs';
import { leverValueFor } from '../lever-pin.mjs';
import { memLeases } from '../mem-lease.mjs';
import {
  spawnedPid,
  workerLabel,
} from '../port-lease.mjs';
import { LEASE_ENV } from '../preview-slot.mjs';
import { ledgerOn } from '../queue-ledger.mjs';
import { logPreflight as logPreflightIn } from '../worker-cost.mjs';
import { endpointStartWhy } from '../worker-endpoint.mjs';
import { preflight } from './start-login.mjs';
import { join } from 'node:path';

// Ports held by running workers in every other batch's queue, this repo's other batches included. Two
// batches' worker blocks can meet, and a worker's port is unbound until it starts a server, so probing
// cannot see one another batch's pass has just handed out. Only running tickets and a running base
// conflict fix hold one. A queue that will not parse is named in the report and skipped, never a hold.
export const unreadableQueues = new Set();
function otherQueuePorts(ctx) {
  const { QUEUE_FILE, otherQueues } = ctx;
  const ports = new Set();
  for (const { q: other, error } of otherQueues({ self: QUEUE_FILE })) {
    if (error) { unreadableQueues.add(error); continue; }
    for (const r of Object.values(other.tickets ?? {})) if (r?.state === 'running' && Number(r.port) > 0) ports.add(Number(r.port));
    if (other.base_fix?.running && Number(other.base_fix.port) > 0) ports.add(Number(other.base_fix.port));
  }
  return ports;
}
// Assign a port nothing else holds. Five things make one unavailable: another ticket in this batch
// already holds it (a worker's port is unbound until it starts a server, so a bind check alone races),
// a running worker in another batch's queue holds it (two batches' worker blocks can meet), a peer
// session claimed it at handshake (port-claims.mjs: its server may be down just now), with the port
// lease kind on another session leases it (port-lease.mjs), or something is listening on it. The
// floor is one above the user's own dev port (E.workerPortFloor, shared with spawn-worker.sh;
// AUTOPILOT_PORT_FLOOR overrides). A resumed worker keeps its own port if it is free. Unless the port
// kind is off, the port is leased to this pass, and leaseToWorker hands it to the worker it spawns.
export const portLeaseLines = new Set();
const portLeases = new Map();
// The batch name the leases are labelled with, read once a pass; null where it cannot be read.
let leaseBatch;
function readLeaseBatch(E) {
  if (leaseBatch === undefined) {
    try { leaseBatch = E.batchName(); } catch { leaseBatch = null; }
  }
  return leaseBatch;
}
export async function freePort(ctx, own = null, key = own?.key ?? ctx.BASE_FIX_KEY) {
  const { dry: DRY, E, GH_REPO, passClaims, pickPort, queue } = ctx;
  const now = queue();
  // A lapsed claim it drops, or a claims file it cannot read, goes in the report's port lines.
  const claims = passClaims({ drop: !DRY });
  for (const l of claims.lines) portLeaseLines.add(l);
  const taken = new Set([...Object.values(now.tickets).filter((r) => r.key !== own?.key).map((r) => Number(r.port)).filter(Boolean), Number(now.base_fix?.port) || 0, ...otherQueuePorts(ctx), ...claims.ports]);
  const p = await pickPort({ env: E, taken, inUse: (n) => E.portInUse(n), own: own?.port, floor: E.workerPortFloor(), repo: GH_REPO, batch: readLeaseBatch(E), key, take: !DRY });
  for (const l of p.notes) portLeaseLines.add(l);
  portLeases.set(key, p.lease ? { port: p.port, id: p.lease } : null);
  return p.port;
}
// Reserves `key`'s memory share under this pass's pid, before its port is picked and its worker
// spawned (mem-lease.mjs). -> null, or why the mem kind on refuses it: the share no longer fits beside
// what a session or another pass reserved since this pass counted, so the worker is not started and
// waits for a later pass. A broker that failed reserves nothing and holds nothing, and says so.
export function memHeld(ctx, key) {
  const { dry: DRY, E, GH_REPO, MEM_POOL, reserveForWorker } = ctx;
  if (DRY) return null;
  const mem = reserveForWorker({ env: LEASE_ENV, pool: MEM_POOL, key, label: workerLabel(GH_REPO, readLeaseBatch(E), key) });
  memLeases.set(key, mem.id ?? null);
  if (mem.why) portLeaseLines.add(`memory: ${key} starts with no memory reservation: ${mem.why}`);
  if (!mem.refused) return null;
  const why = `memory: ${key} not started, its ${MEM_POOL.share}G share no longer fits under the ${MEM_POOL.ceiling}G ceiling: ${mem.refused}`;
  portLeaseLines.add(why);
  return why;
}
// Once spawn-worker.sh has started `key`'s worker, its port lease and memory reservation move from this
// pass to the worker's pid.
export function leaseToWorker(ctx, key, port, spawnOut) {
  const { E, GH_REPO, MEM_POOL, handMemToWorker, handToWorker } = ctx;
  const label = workerLabel(GH_REPO, readLeaseBatch(E), key);
  const mem = memLeases.get(key);
  const memWhy = handMemToWorker({ env: LEASE_ENV, id: mem, key, share: MEM_POOL.share, workerPid: spawnedPid(spawnOut), label });
  if (memWhy) portLeaseLines.add(`memory: ${key}'s reservation stays with this pass, which returns it on exit: ${memWhy}`);
  const l = portLeases.get(key);
  if (!l || l.port !== port) return;
  const why = handToWorker({ env: E, id: l.id, port, workerPid: spawnedPid(spawnOut), label });
  if (why) portLeaseLines.add(`ports: ${key}'s lease on port ${port} stays with this pass, which frees it on exit: ${why}`);
}

// lever-part: startModel start
// The model a ticket's start runs on: the model its pin's worker-model lever drew, other than the
// baseline, else `base`, §3b Worker models' model for the start. A pin that cannot be read keeps `base`.
export function startModel(ctx, t, base) {
  const { E } = ctx;
  let v = null;
  try { v = leverValueFor('worker-model', t); } catch { /* a mangled pin: the row's model */ }
  return v && v !== E.MODEL_BASELINE ? v : base;
}
// lever-part: startModel end
// lever-part: textModel start
// What a ticket's Stage 7 start runs on where its pin carries the text-model lever: the drawn model at
// `high` effort, or on the baseline `base`, §3b Worker models' text model (its tier's with none), at the
// effort its row gives. The worker-model lever's draw never reaches it. Null where the pin carries none:
// with no arm drawn, a pin holds the baseline of every lever the row leaves on `auto`, enrolled or not.
//   -> { env, base, text: the pin's value } | null
export function textModel(ctx, t, tierBase) {
  const { E, models } = ctx;
  let v = null;
  try { v = leverValueFor('text-model', t); } catch { /* a mangled pin: the row's model */ }
  if (!v || (v === E.MODEL_BASELINE && !t.levers?.arms?.['text-model'])) return null;
  const base = models.text || tierBase;
  return { env: v === E.MODEL_BASELINE ? { AUTOPILOT_MODEL: base } : { AUTOPILOT_MODEL: v, AUTOPILOT_EFFORT: 'high' }, base, text: v };
}
// lever-part: textModel end
// A start's preflight on workerEnv's model. Where that is the model the worker-model lever drew, or for a
// Stage 7 start the text-model lever's (`text`, its pin's value for it), and the CLI cannot start on it
// (the MODEL check fails), the start runs on `base` instead: workerEnv is moved to it, with AUTOPILOT_MODEL_FALLBACK naming the drawn model for the start's record, and preflighted
// again. The same for the finder-model lever's drawn finder model and the FINDER check.
//   -> preflight's result, every call's cost, `fellBack`, the drawn model, with `fellBackWhy` where its
//   endpoint refused the start, and `finderFellBack`, the drawn finder model, each where it fell back.
export async function preflightStart(ctx, t, wt, workerEnv, base, text = null) {
  const { E } = ctx;
  const drew = workerEnv.AUTOPILOT_MODEL;
  // A start on the repo's Go subscription runs its model, not a lever's draw, and never falls back. A
  // model the worker-model lever drew is recorded as fallen back from, so the lever's evaluation does not
  // count the Go model's run under the drawn arm.
  // Its baseline arm (base) included: a Go run is evidence for no arm. The baseline's model is `base`,
  // which is '' where §3b Worker models is `default`: that arm's model is read as `default`, so a
  // baseline-arm start on the Go model is recorded as fallen back too, not counted as baseline evidence.
  const leverDrew = !text ? startModel(ctx, t, base) : text === E.MODEL_BASELINE ? base : text;
  let pinned = text;
  try { pinned ??= leverValueFor('worker-model', t); } catch { /* a mangled pin: no arm */ }
  const armModel = pinned ? (leverDrew || 'default') : null;
  // A start on its Codex subscription is the same: codex exec runs Codex's model, never a Claude one.
  const codex = !!workerEnv.AUTOPILOT_CODEX_HOME;
  // The text-model lever's effort goes with its model, so a start on any other keeps its row's.
  const noTextEffort = () => { if (text) delete workerEnv.AUTOPILOT_EFFORT; };
  if (workerEnv.AUTOPILOT_GO_KEY || codex) noTextEffort();
  if ((workerEnv.AUTOPILOT_GO_KEY || codex) && armModel && armModel !== drew && !workerEnv.AUTOPILOT_MODEL_FALLBACK) {
    Object.assign(workerEnv, { AUTOPILOT_MODEL_FALLBACK: armModel, AUTOPILOT_MODEL_FALLBACK_WHY: codex ? 'this repo codes on its Codex subscription, whose codex exec runs instead'
      : `this repo codes on its OpenCode Go subscription, whose model ${drew} runs instead` });
  }
  let drawn = !workerEnv.AUTOPILOT_GO_KEY && !codex && drew !== base && drew === leverDrew;
  // An endpoint model the worker may not start on now (its key file, its bench row or its allowance,
  // worker-endpoint.mjs) runs the start on `base`, AUTOPILOT_MODEL_FALLBACK_WHY saying why.
  const refused = drawn && isEndpointModel(drew) ? endpointStartWhy(drew) : null;
  if (refused) {
    Object.assign(workerEnv, { AUTOPILOT_MODEL: base, AUTOPILOT_MODEL_FALLBACK: drew, AUTOPILOT_MODEL_FALLBACK_WHY: refused });
    drawn = false;
  }
  const fell = refused ? { fellBack: drew, fellBackWhy: refused } : {};
  // The alias the finder-model lever drew is proved too, beside the row's finder.
  let finder = startFinder(ctx, t);
  // On a drawn model, AUTOPILOT_MODEL_DRAWN tells spawn-worker.sh that a model the CLI rejects is the
  // worker-model lever's, retried below, so it is not recorded as the preflight lever's own step failing.
  const checkedEnv = drawn ? { ...workerEnv, AUTOPILOT_MODEL_DRAWN: '1' } : workerEnv;
  let pre = { ...await preflight(ctx, t.key, wt, checkedEnv, finder), ...fell };
  workerEnv.AUTOPILOT_MODEL = checkedEnv.AUTOPILOT_MODEL;
  const sum = (a, b) => (a == null || b == null ? null : a + b);
  const retry = async (out) => {
    const again = await preflight(ctx, t.key, wt, workerEnv, finder);
    const cost = again.cost.skipped ? out.cost : { usd: sum(out.cost.usd, again.cost.usd), turns: sum(out.cost.turns, again.cost.turns), skipped: false };
    return { ...again, cost, fellBack: out.fellBack, fellBackWhy: out.fellBackWhy, finderFellBack: out.finderFellBack };
  };
  if (pre.failure && !pre.limit && drawn && /^\s*MODEL\s+FAIL/m.test(pre.failure)) {
    workerEnv.AUTOPILOT_MODEL = base;
    workerEnv.AUTOPILOT_MODEL_FALLBACK = drew;
    noTextEffort();
    pre = await retry({ ...pre, fellBack: drew });
  }
  // A drawn finder model the CLI cannot start on: the finders run on the row's model, the worker told so
  // by AUTOPILOT_FINDER_FALLBACK (spawn-worker.sh moves its value back to the baseline). Only where that
  // was the only failure: a breach or any other check failing beside it stops the start as it stands.
  if (pre.failure && !pre.limit && pre.drawnOnly && finder && /^\s*FINDER-DRAWN\s+FAIL/m.test(pre.failure)) {
    workerEnv.AUTOPILOT_FINDER_FALLBACK = finder;
    const finderFellBack = finder;
    finder = null;
    pre = await retry({ ...pre, finderFellBack });
  }
  return pre;
}
// The Agent tool alias the ticket's pin's finder-model lever drew, other than its baseline, or null.
function startFinder(ctx, t) {
  const { E } = ctx;
  let v = null;
  try { v = leverValueFor('finder-model', t); } catch { /* a mangled pin: the row's finder */ }
  return v && v !== E.MODEL_BASELINE && ALIAS.test(v) ? v : null;
}
// A start's preflight into its worker's log (worker-cost.mjs logPreflight). A base worker or an audit has
// no queue row, so its log is never an earlier admission's.
export function logPreflight(ctx, key, cost, { resume = false } = {}) {
  const { state: STATE, E, WORKTREES, userHold } = ctx;
  return logPreflightIn(STATE, key, cost, {
    resume, addedAt: E.readQueueOrNull()?.tickets?.[key]?.added_at, busy: () => userHold(join(WORKTREES, key), { fresh: true }) != null,
  });
}
export const spawnRefusal = (out) => (/\[spawn\] ticket=/.test(out) ? null : `spawn refused — ${out.split('\n').slice(-3).join(' ')}`);

// A fresh worker started after a park's requeue (queue.mjs requeue keeps the park as prev_park) acts on
// its answer: each path that starts one (a plain spawn, a handoff's, a cloud session) records it once
// the worker has started.
export function actedOn(ctx, t) {
  const { dry: DRY, QUEUE_FILE, askLines } = ctx;
  if (t.prev_park?.since) askLines.push(...recordAsks(QUEUE_FILE, [{ step: 'acted', key: t.key, since: t.prev_park.since, round: t.prev_park.round }], { on: !DRY && ledgerOn(), by: 'pass' }));
}
