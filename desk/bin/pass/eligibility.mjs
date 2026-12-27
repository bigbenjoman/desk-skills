// Which tickets may start this pass, as decisions: the candidates and their order, what holds every
// spawn (the batch budget among them), and how many slots there are. Two decisions, because taking the
// borrow lock that the slot count is read under is the runner's: decideEligibility runs before it, and
// decideSlots after it, with the other queues read under it.
//
// decideEligibility is a generator (pass/run-phase.mjs runSteps): a read only some tickets need is
// yielded as an action, and what the action's handler returns is what the yield gives back. decideSlots
// is a plain function run by runPhase. Neither starts a process, calls git, gh or Jira, or writes the
// queue: the handlers that do are pass.mjs's.
//
// Actions, beside the shared `report` ({ type, key, ... }; "->" is what the handler returns):
//   stall {line}       a stall only the person can clear: a line of the report's stalled list that the
//                      push names too
//   unverified {key}   -> whether it would start on a triage that did not finish (pass/shared.mjs unverifiedStart)
//   collides {key}     -> whether a file the ticket names is at its per-file budget
//   finished {key}     -> whether the ticket's worker already printed AUTOPILOT_DONE
//   reboot-wait {key}  -> why a worker stopped for a planned reboot still waits, or null once it may resume
//   eligibility {eligible, spawnable, held, spawnHeld, cloudHeld, repairThrough}   what decideEligibility
//                      decided; cloudHeld what holds every cloud start: spawnHeld but for memory harm;
//                      repairThrough a red base's repair takes its own slot past the GitHub budget hold
//   slots {plan, machine, workerRoom, load, pressure, repo, repoUnlocked, slots, machineLine, repoLine, memLine}
//                      what decideSlots decided; machine is the strictest of the worker count
//                      (machineLine, its room alone workerRoom), the memory reservations (memLine, null
//                      where none are read), pressure, the room measured on the computer (null where it is
//                      not limited), and load, the load limit's room (null while it holds nothing)
import {
  borrowPlan,
  machineBudget,
  pausedIn,
  repoBudget,
} from '../borrow.mjs';
import { parseBudget } from '../desk-env.mjs';
import { keysOf } from '../desk-q-model.mjs';
import { loadHeldLine, loadRoom } from '../machine-load.mjs';
import { memBudget } from '../mem-lease.mjs';
import { isBaseRedRepair } from '../queue-states.mjs';
import { FIRST_TIERS } from '../spawn-order.mjs';
import {
  frontFirst,
  readyToStart,
  say,
  toHandoff,
  toResume,
  usageHeldText,
} from './shared.mjs';

const stall = (line) => ({ type: 'stall', line });

export const PACE_HELD = '7-day usage ahead of pace holds every spawn';

// A killed worker waiting to resume, and a session handed off to its next stage, go ahead of every new
// ticket (pass/shared.mjs, where desk-q reads them too).
export { toResume, toHandoff };
const goesFirst = (r) => toResume(r) || toHandoff(r);
// But a start fronted in the spawn order and held for a free local slot at FRONT_WAITS_FIRST passes in a
// row goes ahead of those, so resumes taking every freed slot in turn never starve it. An expedited
// ticket (config §3b Expedite label, queue-writer.mjs toExpedited) goes ahead of all of them, a ticket the
// user placed included; expedited tickets keep their queue order, the order they were admitted in.
// A red base's repair goes ahead of every one, the tiers below included: the merge driver merges nothing
// until it lands.
// The sync try of the PR next to merge goes ahead of all of those, then a ticket that unblocks desk's own
// release, merging or health, then a fix try on its own PR (`firsts`, pass/budget.mjs firstsOf), each of
// those kinds highest priority first.
// An expedited ticket's extra slot stays its own (pass.mjs ticketsFor). Within one of those kinds at
// one priority the order above still holds, so a killed fix try waiting to resume goes ahead of a fix try
// not yet started: its session is checked against its PR, and ended where the PR closed, before the
// slots go to new starts.
const rankOf = (r) => (isBaseRedRepair(r) ? 4 : r.expedited ? 3 : frontFirst(r) ? 2 : goesFirst(r) ? 1 : 0);
const tierOf = (r, firsts) => firsts[r.key]?.tier ?? FIRST_TIERS.none;
const repairFirst = (a, b) => Number(isBaseRedRepair(b)) - Number(isBaseRedRepair(a));
const inTierOrder = (firsts = {}) => (a, b) => repairFirst(a, b)
  || tierOf(b, firsts) - tierOf(a, firsts)
  || (tierOf(a, firsts) > FIRST_TIERS.none ? firsts[a.key].rank - firsts[b.key].rank : 0)
  || rankOf(b) - rankOf(a);
// A ticket linked in Jira as blocked by one held behind it (cycle_link) waits until the person says which
// comes first, so neither of the two starts while the triage item asks.
const inCycle = (r) => keysOf(r.cycle_link).length > 0;

// The batch budget, from snapshot.budget: {raw, label} as read (the queue's `budget_usd`, else
// $AUTOPILOT_BATCH_BUDGET_USD, else config §3b, else none), or {error} where the read failed. A positive
// number of USD or none/off/no cap. Anything else ("25 USD") holds every spawn rather than reading as no
// cap: a typo must never silently remove a guard. -> {cap, bad}, cap 0 for no cap.
function budgetOf(budget) {
  if (budget.error != null) return { cap: 0, bad: budget.error };
  try {
    const b = parseBudget(budget.raw, budget.label);
    return { cap: b.off ? 0 : b.usd, bad: null };
  } catch (e) { return { cap: 0, bad: e.message }; }
}

// The candidates this pass may start, in the order they start, what holds every spawn, and the report's
// lines on why any is not starting. Snapshot:
//   tickets       the queue's tickets, in queue order
//   firsts        { [key]: { tier, rank } } for each ticket that goes first (pass/budget.mjs firstsOf)
//   budget       the batch budget as read (budgetOf)
//   modelsBad     why config §3b "Worker models" does not read, or null
//   checkin       checkinTimes's {ok, why}
//   health        health.mjs's {stalls, holding, budgetHold}: budgetHold (null, or { text, ... }) holds
//                 every spawn on this computer, never a cloud session, which spends no token of this machine's
//   pace          usage-pace.mjs's {bad, hold, line}, and paceProbe what a probe call for it read
//   memory        {low, avail, hold, start, dropTo, harm}: the spawn gate (config §3b "Spawn gate"), and
//                 harm, the memory watch's recent harm signal that also holds it, or null
//   lockQueue     suite-wait.mjs lockGate's reading, or null where it is not read
//   spawnGrant    {may, key, perm, queueBin}: config §3 autopilot-workers, and the queue.mjs path
//   maintHold     whether the maintenance window holds
//   timedHold     a timed spawn hold's words (spawn-hold.mjs holdStep), or null: it holds every spawn on
//                 this computer, never a cloud session
//   poolHold      why this computer may start nothing on the account new work spends (pool-owner.mjs), or
//                 null: it holds a cloud session too, as that spends the same account. chainPoolHold is
//                 the same for the vendor `chain` moves new coding work to
//   usageHold    the usage limit holding the batch, or null, and probes each probe call's why
//   pacingRow     config §3b's usage-pacing row name
//   creditWaits   the tickets waiting for their Token Pass subscription (credit-waits.mjs), by key: none is
//                 a candidate, and the verdict lists them as `creditWaiting`
export function* decideEligibility(s) {
  const all = Object.values(s.tickets);
  const running = all.filter((r) => r.state === 'running').length;
  // Spend is reported only when a cap exists.
  const spent = all.reduce((n, r) => n + (Number(r.cost) || 0), 0);
  const { cap, bad: budgetBad } = budgetOf(s.budget);
  if (budgetBad) yield stall(`${budgetBad} — not spawning until it is fixed`);
  const overBudget = !!budgetBad || (cap > 0 && spent >= cap);
  if (cap > 0 && spent >= cap) yield stall(`batch budget reached: $${spent.toFixed(2)} of $${cap} — not spawning anything further`);
  // A malformed Worker models row holds every spawn, the way a malformed budget does, and so does a
  // Check-in times row that does not read, since the questions a new worker parks would reach no check-in.
  if (s.modelsBad) yield stall(`${s.modelsBad} — not spawning until it is fixed`);
  if (!s.checkin.ok) yield stall(`${s.checkin.why} — not spawning until it is fixed`);
  for (const line of s.health.stalls) yield stall(line);
  if (s.pace.bad) yield stall(`${s.pace.bad} — not spawning until it is fixed`);
  else if (s.pace.hold) yield say(null, 'stalled', `${s.pace.line} (${running} running carry on; fix tries still start${s.paceProbe})`);
  // Low memory only delays a spawn by a pass; it never kills anything.
  const m = s.memory;
  if (m.harm) yield say(null, 'stalled', `${m.harm} — holding spawns (${running} running carry on)`);
  else if (m.low) {
    yield say(null, 'stalled', m.avail < m.hold
      ? `memory: ${m.avail.toFixed(1)}G available, under the ${m.hold}G floor — §3b says drop to ${m.dropTo} worker(s); ` +
        `holding spawns (${running} running; a worker mid-suite will drain)`
      : `memory: ${m.avail.toFixed(1)}G available, in the §3b hold band (${m.hold}–${m.start}G) — holding spawns this pass ` +
        `(${running} running; a worker mid-suite will drain)`);
  }
  if (s.health.budgetHold) yield say(null, 'stalled', `${s.health.budgetHold.text} (${running} running carry on; a red base's repair still starts)`);
  if (s.timedHold) yield say(null, 'stalled', `${s.timedHold} (${running} running carry on)`);
  for (const q of s.lockQueue?.queues ?? []) if (q.unread) yield say(null, 'stalled', q.line);

  const eligibleBase = [];
  const unverified = [];
  const creditWaiting = [];
  for (const r of all) {
    if (!readyToStart(r)) continue;
    if (s.creditWaits?.has(r.key)) { creditWaiting.push(r); continue; }
    if (yield { type: 'unverified', key: r.key }) unverified.push(r.key);
    else if (!(yield { type: 'collides', key: r.key })) eligibleBase.push(r);
  }
  if (unverified.length) yield say(null, 'stalled', `not spawning ${unverified.join(', ')}: the last triage of each did not finish, so its record is unverified; run triage.sh <TICKET> until it finishes`);
  const cycleWaits = all.filter((r) => r.state === 'triaged' && inCycle(r));
  if (cycleWaits.length) yield say(null, 'stalled', `not spawning ${cycleWaits.map((r) => `${r.key} (linked in Jira as blocked by ${keysOf(r.cycle_link).join(', ')}, which ${keysOf(r.cycle_link).length === 1 ? 'is' : 'are'} held behind it)`).join(', ')}: which comes first is asked in needs-you`);
  // A ticket whose worker already printed AUTOPILOT_DONE has finished, whatever its state says.
  const finished = new Set();
  for (const r of eligibleBase) if (yield { type: 'finished', key: r.key }) finished.add(r);
  const blockedByDone = eligibleBase.filter((r) => finished.has(r));
  // A worker stopped for a planned reboot is held until it may resume.
  const rebootWaits = [];
  for (const r of eligibleBase) if (r.resume === 'reboot' && (yield { type: 'reboot-wait', key: r.key })) rebootWaits.push(r);
  const eligible = eligibleBase.filter((r) => !finished.has(r) && !rebootWaits.includes(r)).sort(inTierOrder(s.firsts));
  const g = s.spawnGrant;
  if (!g.may && eligible.length) {
    yield stall(`not spawning ${eligible.length} ticket(s): config §3 ${g.key} is "${g.perm}"` +
      (g.perm === 'ask' ? ' — confirm the batch with the user, then run passes with AUTOPILOT_USER_APPROVED=1' : ' — run /desk-setup to grant it'));
  }
  // Say why a triaged ticket is not spawning: a silent refusal reads as slowness.
  if (blockedByDone.length) {
    yield stall(`not respawning (its worker already printed AUTOPILOT_DONE): ${blockedByDone.map((r) => r.key).join(', ')} — ` +
      `if the re-run is deliberate: node ${g.queueBin} requeue <TICKET>`);
  }

  // A resume after a per-worker budget stop spends more, so the batch budget holds it too: said by name.
  const budgetWaits = cap > 0 && spent >= cap ? eligible.filter((r) => r.resume === 'budget') : [];
  if (budgetWaits.length) {
    yield say(null, 'stalled', `waiting on the batch budget ($${spent.toFixed(2)} of $${cap}) to resume after a per-worker budget stop: ${budgetWaits.map((r) => r.key).join(', ')}`);
  }
  for (const line of new Set([s.poolHold, s.chain ? s.chainPoolHold : null])) if (line) yield say(null, 'stalled', `${line} (${running} running carry on)`);
  if (s.usageHold) yield say(null, 'stalled', `${usageHeldText(s.usageHold)} (probe: ${s.probes.filter(Boolean).join('; ') || 'not run'})`);
  // What holds every spawn, the first that applies. `harm` false leaves out a timed spawn hold, memory
  // harm and the GitHub budget, which are this computer's and so hold no cloud session: what is left holds those too (cloudHeld).
  const holdOf = (harm, usage = true, budget = true) => s.maintHold ? 'the maintenance window holds every spawn' : usage && s.poolHold ? s.poolHold : usage && s.usageHold ? usageHeldText(s.usageHold) : overBudget ? 'the batch budget holds every spawn' : s.modelsBad ? 'config §3b "Worker models" holds every spawn'
    : !s.checkin.ok ? 'config §3b "Check-in times" holds every spawn'
    : s.health.holding.length ? `a failing health check (${s.health.holding.join(', ')}) holds every spawn`
    : !g.may ? `config §3 ${g.key} is "${g.perm}"`
    : harm && s.timedHold ? s.timedHold
    : harm && s.memory.harm ? s.memory.harm
    : harm && budget && s.health.budgetHold ? s.health.budgetHold.text
    : s.pace.bad ? `config §3b "${s.pacingRow}" holds every spawn`
    : s.pace.hold ? PACE_HELD : null;
  const held = holdOf(true);
  const cloudHold = holdOf(false);
  // Pacing holds new tickets, never a fix try: its PR is already out and stalls until the try runs, so
  // it starts within the worker count as any spawn does. Memory harm hides a pacing hold from `held`,
  // never from a cloud start, so pacing filters the candidates whichever of the two names it.
  const paced = held === PACE_HELD || cloudHold === PACE_HELD;
  const spawnable = paced ? eligible.filter((r) => r.fix && !r.fix.finished) : eligible;
  // While the fallback order takes new coding work (`chain`, pass/limit-chain.mjs), Claude's usage hold
  // still holds everything else (`held`), but not the slots the chain's starts take.
  const spawnHeld = s.chain ? s.chainPoolHold ?? holdOf(true, false) : held === PACE_HELD && spawnable.length ? null : held;
  const cloudHeld = cloudHold === PACE_HELD && spawnable.length ? null : cloudHold;
  // The GitHub budget, where it alone holds every spawn, still lets a red base's repair take its own slot
  // (decideSlots repairSlotDue): the merge driver merges nothing until the repair lands. Every other
  // ticket stays held. Any hold behind it (a bad pacing row, the pace) still holds the repair.
  const repairThrough = spawnHeld != null && spawnHeld === s.health.budgetHold?.text && holdOf(true, !s.chain, false) == null && spawnable.some(isBaseRedRepair);
  yield { type: 'eligibility', eligible, spawnable, held, spawnHeld, cloudHeld, paced, repairThrough, creditWaiting };
}

// The order ready tickets of several repos would start in, by fair repo share, then age, then critical path,
// then id. It only orders: no pass starts by it, and every hold and tier above still applies to a start.
//   entries   wait-graph.mjs readiness's entries (an array, or its `entries`); only ready ones are ordered
//   share     what the last fairOrder or startTurn returned, or null: { clock: the turn last started, used:
//             { [repo]: where its last start's turn ended }, turns: { [id]: the turn a ready ticket holds } }
// A ticket takes a turn when it is first ready: the end of its repo's last one, which lasts its hours, and
// never before `clock`, so a repo that had nothing ready neither saves up turns nor loses its next one.
// Tickets ready together take theirs oldest first (one with no known time first of all), then the longest
// critical path. A turn is kept while the ticket stays ready, so another ticket held or released since
// moves nothing else, and nothing ready later passes one ahead of it in its repo.
// -> { order: the entries in order, share }
export function fairOrder(entries, share = null) {
  const ready = (Array.isArray(entries) ? entries : Object.values(entries)).filter((e) => e.ready).sort(byAge);
  const turns = {}, ends = {};
  const take = (e, turn) => {
    turns[e.id] = turn;
    ends[e.repo] = Math.max(ends[e.repo] ?? 0, turn + e.hours);
  };
  for (const e of ready) if (share?.turns?.[e.id] != null) take(e, share.turns[e.id]);
  for (const e of ready) if (turns[e.id] == null) take(e, Math.max(nextTurn(share, e.repo), ends[e.repo] ?? 0));
  return { order: ready.sort((a, b) => turns[a.id] - turns[b.id] || byAge(a, b)), share: { clock: share?.clock ?? 0, used: { ...share?.used }, turns } };
}
const waitingSince = (e) => Date.parse(e.since ?? '') || 0;
const byAge = (a, b) => waitingSince(a) - waitingSince(b) || b.path - a.path || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const nextTurn = (share, repo) => Math.max(share?.clock ?? 0, share?.used?.[repo] ?? 0);
// `share` once entry `e` has started. Only a start is charged to its repo, never a place in an order.
export function startTurn(share, e) {
  const { [e.id]: held, ...turns } = share?.turns ?? {};
  const turn = held ?? nextTurn(share, e.repo);
  return { clock: Math.max(share?.clock ?? 0, turn), used: { ...share?.used, [e.repo]: Math.max(share?.used?.[e.repo] ?? 0, turn + e.hours) }, turns };
}

// Config §3b Expedite label: with an expedited ticket ready to start on this computer (`s.expedite`,
// { key, paced }) and the batch's own number (`s.concurrency`) all in use, its base conflict fix
// included, the batch's number for this pass is one higher, never above the §3b cap (`s.cap`). The
// memory gate, the usage pace and every other hold on spawning still apply (borrowPlan, machineBudget,
// repoBudget), and nothing running is stopped. The extra slot is the expedited ticket's alone: decideSlots
// says how many slots there are without it (`plainSlots`), which every other ticket is held to. A worker
// count of 0 is a pause, which expediting does not undo. -> the number the borrow plan reads.
const shareOf = (s) => (wantsExtra(s) ? Math.max(s.concurrency, Math.min(s.concurrency + 1, s.cap)) : s.concurrency);
const ownBusy = (s) => s.running + (s.ownBaseFix ?? 0);
const wantsExtra = (s) => !!s.expedite?.key && !s.expedite.paced && s.concurrency > 0 && ownBusy(s) >= s.concurrency;

// What became of the expedited ticket's extra slot, for the report: null where there is no expedited
// ticket, or the batch's own number has room for it; else { key, extra: whether the slots include the
// extra one, why: the gate holding it where they do not }.
function expediteOf(s, slots, machine, repo, unlocked) {
  const e = s.expedite;
  if (!e?.key || s.concurrency <= 0 || ownBusy(s) < s.concurrency) return null;
  const lowMemory = !!s.memory && s.memory.start > 0 && s.memory.avail < s.memory.start;
  const why = e.paced ? PACE_HELD
    : s.maintHold ? 'the maintenance window holds every spawn'
    : s.spawnHeld ? s.spawnHeld
    : lowMemory ? `the memory gate: available memory ${s.memory.avail.toFixed(1)}G is under the ${s.memory.start}G spawn gate`
    : Math.max(ownBusy(s), s.concurrency) >= s.cap ? `the batch is at its §3b cap of ${s.cap}`
    : machine.room <= 0 ? machine.line
    : repo.room <= 0 ? repo.line
    : unlocked ?? (slots <= 0 ? 'no slot is free this pass' : null);
  return { key: e.key, extra: why == null, why };
}

// The report's line on an expedited ticket's extra slot (expediteOf), once the spawn loop has run:
// `started` whether its worker started this pass, `share` the batch's own number, `why` what the spawn
// loop said held it, where it did. -> { cause, line }, or null with nothing to say.
export function expediteLine(e, { started, share, cap, why = null }) {
  if (!e) return null;
  if (e.repair && started) return { cause: null, line: `${e.key}: a red base's repair, started in its own slot above every count (the batch's own number of ${share}, the §3b cap of ${cap}); nothing running was stopped` };
  if (e.repair) return { cause: 'rerun', line: `${e.key}: a red base's repair, its own slot was kept for it but it did not start this pass${why ? ` (${why})` : ''}; no other ticket took the slot, and the next pass tries again` };
  if (e.extra && started) return { cause: null, line: `${e.key}: expedited, started in one extra slot above the batch's own number of ${share} (${share + 1} of the §3b cap of ${cap}); nothing running was stopped` };
  if (e.extra) return { cause: 'rerun', line: `${e.key}: expedited, its extra slot was kept for it but it did not start this pass${why ? ` (${why})` : ''}; no other ticket took the slot, and the next pass tries again` };
  return { cause: 'slot', line: `${e.key}: expedited, but no extra slot above the batch's own number of ${share}: ${e.why}` };
}

// The borrow plan (borrow.mjs borrowPlan) for `workers` running, under decideSlots's snapshot `s`.
// `baseFix` is how many of `workers` are the batch's base conflict fix; the rest of the repo's workers
// on the machine (that fix where `workers` leaves it out, its audits and shadow reviews) are `elsewhere`,
// so a higher Batch priority's claim is taken from the machine's room as machineBudget counts it.
const planOf =(s, workers, on = s.borrowOn, baseFix = 0) => borrowPlan({
  on, share: shareOf(s), cap: s.cap, running: workers, wanted: s.spawnable,
  others: s.others, machine: s.machineCap, memory: s.memory, held: s.spawnHeld, lock: s.lockWhy, priority: s.priority, slug: s.slug ?? null, last: s.lastStart ?? null, roomCap: s.roomCap ?? Infinity,
  elsewhere: Math.max(0, (s.ownBaseFix ?? 0) - baseFix) + (s.auditWorkers ?? 0),
});

// How many workers this pass may start: up to the batch's own number, and with config §3b "Borrow idle
// workers" on, above it into slots once no other live batch has a first claim open (borrow.mjs), and a
// higher config §3b "Batch priority"'s claim before its own number (`priority`). With a machine
// profile its worker cap is a hard limit across every repo (machineBudget), and the repo's §3b cap is
// shared by all its batches (repoBudget). Snapshot, beside planOf's:
//   running       this batch's running tickets, and ownBaseFix 1 while its base conflict fix runs
//   auditWorkers  the repo's blind audits, shadow reviews and claimed runs (pass.mjs repoSideOf), which
//                 belong to no batch's queue
//   baseWanted    whether a base worker with no ticket to spawn wants its one slot
//   auditWanted   whether a blind audit due in the repo wants its one slot, within the batch's own number
//   machineProfiled  whether there is a machine profile; repoCaps each repo's §3b cap, by slug
//   repoSides     each other repo's audits, shadow reviews and claimed runs, by slug (pass.mjs repoSideOf)
//   machineCeiling   the machine profile's memory ceiling, or null; weight this repo's workerWeight and
//                    repoWeights each other repo's GB per worker, by slug (borrow.mjs)
//   otherRepos    every other queue (borrow.mjs otherQueues), and repoBatches this repo's other batches
//   batch, lastStart, maintHold
//   memPool       the memory reservations (mem-lease.mjs memPool), or null where they are not read
//   load          the load against the machine profile's limit (machine-load.mjs loadReading), and paused
//                 how many of this batch's running workers are paused (borrow.mjs pausedIn)
//   pressure      the room measured on the computer (host-pressure.mjs pressureNow), or null where unlimited
export function decideSlots(s) {
  // The batch's own workers, its base conflict fix and the repo's blind audits, as other batches count them.
  const busy = s.running + s.ownBaseFix + (s.auditWorkers ?? 0);
  const budgetOf = (wanted) => machineBudget({
    running: busy, wanted, machine: s.machineCap, queues: s.otherRepos,
    profiled: s.machineProfiled, capOf: (slug) => s.repoCaps[slug],
    ceiling: s.machineCeiling ?? null, weight: s.weight ?? null, weightOf: (slug) => s.repoWeights?.[slug] ?? null,
    sideOf: (slug) => s.repoSides?.[slug] ?? 0, slug: s.slug ?? null,
  });
  // The machine's room by memory as well as by count goes into the borrow plan, so a slot the memory
  // ceiling frees is held for the repo whose turn it is, as one the worker count frees is.
  s = { ...s, roomCap: Math.min(budgetOf(0).room, memBudget(s.memPool).room) };
  const plan = planOf(s, s.running);
  const tickets = Math.min(plan.slots, s.spawnable);
  // A due audit adds its one slot where the batch's own number has one the tickets leave free, and a
  // higher Batch priority claim leaves one too (borrow.mjs priorityRoom; the pass gates its base workers
  // and audits on it as well).
  const priorityRoom = plan.priorityRoom ?? Infinity;
  const audit = s.auditWanted && tickets < s.concurrency - s.running - s.ownBaseFix && tickets < priorityRoom ? 1 : 0;
  const wanted = (tickets + audit) || (s.baseWanted ? 1 : 0);
  const workers = budgetOf(wanted);
  // The memory reservations sit beside the worker count, and the stricter of the two decides.
  const mem = memBudget(s.memPool, { wanted });
  const budget = mem.room < workers.room ? mem : workers;
  // A held load reading leaves one worker's room with none running on the computer, else none. It is the
  // hold said wherever it leaves no more room than the budgets do.
  const load = s.load?.state === 'held' ? loadBudget(s, workers.all) : null;
  // Measured pressure binds where it leaves less room than the budgets, or itself holds every start.
  const pressure = s.pressure ? { room: s.pressure.room, line: s.pressure.line, pressure: s.pressure.state } : null;
  const measured = pressure && (pressure.room < budget.room || s.pressure.held) ? pressure : budget;
  const machine = load && load.room <= measured.room ? load : measured;
  const repoOf = (n) => repoBudget({
    batch: s.batch, running: busy, wanted: n, last: s.lastStart, urgent: s.urgent ?? 0, cap: s.cap, batches: s.repoBatches,
  });
  const repo = repoOf(wanted);
  // A base conflict fix the sync meets later in the pass wants one slot whether or not a ticket does.
  const baseRepo = wanted > 0 ? repo : repoOf(1);
  // A repo's batches share its cap only under the lock: without it two passes could each count the same
  // free slot, so a batch with a sibling that is live, running or unreadable (the ones repoBudget counts)
  // starts nothing this pass rather than counting unlocked. An idle sibling shares nothing, so it does not.
  const repoUnlocked = s.lockWhy != null && s.repoBatches.some((o) => o.error || o.live || o.running > 0);
  // The §3b cap the pass read as it started binds whatever number the queue holds: batchConcurrency
  // clamps the batch's number to it, and this holds it should a number above it reach here.
  const capRoom = Number.isFinite(s.cap) ? Math.max(0, s.cap - busy) : Infinity;
  const slots = s.maintHold || repoUnlocked ? 0 : Math.min(plan.slots, machine.room, repo.room, capRoom);
  // A pass the machine budget leaves waiting names the repo the next free slot is held for (borrowPlan next).
  const machineLine = workers.line + (s.machineCap != null && s.lockWhy ? ` (counted without the lock: ${s.lockWhy})` : '')
    + (wanted > 0 && !machine.load && !machine.pressure && machine.room < wanted && plan.next ? `; ${plan.next}` : '');
  const repoLine = repoUnlocked ? `repo workers: nothing starts this pass: the repo's batches share its §3b cap, and ${s.lockWhy}` : repo.line;
  // The slots without an expedited ticket's extra one (shareOf): what every other ticket is held to.
  const plainSlots = s.maintHold || repoUnlocked ? 0 : Math.min(planOf({ ...s, expedite: null }, s.running).slots, machine.room, repo.room);
  // `capRoom` goes out too: the pass holds the starts no ticket slot counts (a shadow review past its
  // hold limit) to it, as no machine profile or sibling batch may bound them.
  if (repairSlotDue(s, slots, repoUnlocked, Math.min(mem.room, load?.room ?? Infinity, pressure?.room ?? Infinity))) {
    return [{ type: 'slots', plan, machine, workerRoom: workers.room, load, pressure, repo, baseRepo, repoUnlocked, slots: 1, plainSlots: 0, capRoom, machineLine, machineAll: workers.all ?? null, repoLine, memLine: mem.line,
      priorityRoom, priorityLine: plan.priorityLine ?? null, expedite: { key: s.expedite.key, extra: true, why: null, repair: true } }];
  }
  const expedite = expediteOf(s, slots, machine, repo, repoUnlocked ? repoLine : null);
  return [{ type: 'slots', plan, machine, workerRoom: workers.room, load, pressure, repo, baseRepo, repoUnlocked, slots, plainSlots, capRoom, machineLine, machineAll: workers.all ?? null, repoLine, memLine: mem.line,
    priorityRoom, priorityLine: plan.priorityLine ?? null, expedite }];
}

// The room a held load reading (machine-load.mjs loadReading, `s.load`) leaves every local start, whatever
// its kind: -> { room, line, load: the reading }. `all` is machineBudget's count of the workers running on
// the computer, counted here where there is no machine total. A paused worker (borrow.mjs pausedIn) keeps
// its slot in that count but puts no load on the computer, so it is left out here.
function loadBudget(s, all) {
  const counted = all ?? runningHereOf(s);
  const running = Math.max(0, counted - (s.paused ?? 0) - s.otherRepos.reduce((n, o) => n + (o.q ? pausedIn(o.q) : 0), 0));
  return { room: loadRoom(running), line: loadHeldLine(s.load, running), load: s.load };
}

// The local workers running on the computer across every repo, by decideSlots's snapshot: paused ones
// included, as each still holds its memory.
export const runningHereOf = (s) => machineBudget({
  running: s.running + s.ownBaseFix + (s.auditWorkers ?? 0), machine: Infinity, queues: s.otherRepos, capOf: (slug) => s.repoCaps[slug], sideOf: (slug) => s.repoSides?.[slug] ?? 0, slug: s.slug ?? null,
}).all;

// Why the computer itself lets no local worker start, from decideSlots's `d`: a load over its limit with
// one running, or measured pressure with no room left; null where it lets one.
export const strainHeld = (d) => [d.load, d.pressure].find((x) => x && x.room <= 0)?.line ?? null;

// Why a worker waits on the machine budget, for a caller that found it full: the budget that binds (the
// worker count's, the memory ceiling's, the load limit's or measured pressure) and the repo the next free
// slot is held for (borrowPlan next), which no slot waits on under the last two.
export const machineWait = (d) => (d.plan?.next && !d.machine.load && !d.machine.pressure ? `${d.machine.line}; ${d.plan.next}` : d.machine.line);

// A red base's repair ready to start on this computer (`s.expedite.repair`) never waits for a slot: with
// none left by the counts above (the batch's own number, the §3b cap, the machine's and the repo's
// budgets, a higher Batch priority's claim), it takes one slot above them all, its own alone. What holds
// every spawn still holds it: the maintenance window, the memory gate, the usage pace, any spawn hold
// but the GitHub budget's (`repairThrough`, decideEligibility), and a repo count made without its lock.
// A worker count of 0 is a pause, which this does not undo, and so is a cap of 0: the §3b cap
// or the machine's worker cap at 0, or `memRoom` at 0: memory reservations with room for no worker's
// share (mem-lease.mjs memBudget), which would refuse the repair's share after its slot was counted, or
// a load over the limit with a worker running (loadBudget).
function repairSlotDue(s, slots, unlocked, memRoom = Infinity) {
  const lowMemory = !!s.memory && s.memory.start > 0 && s.memory.avail < s.memory.start;
  const capZero = (Number.isFinite(s.cap) && s.cap <= 0) || s.machineCap === 0 || memRoom <= 0;
  return !!s.expedite?.repair && slots <= 0 && !s.expedite.paced && s.concurrency > 0 && !capZero
    && !s.maintHold && (!s.spawnHeld || !!s.repairThrough) && !lowMemory && !unlocked;
}

// The slots a ticket worker may take: a base conflict fix worker still at it holds one of the batch's
// own number; the machine and repo budgets have counted it already. In a batch of 1 it holds the batch's
// one worker, from the pass that starts it, and no ticket borrows a way round that. `plainSlots`
// (decideSlots) leaves out an expedited ticket's extra slot, as `plain` does. `repair` is whether
// decideSlots gave a red base's repair its slot above every count (repairSlotDue), which stands whatever
// the plan says.
//   -> {workers, plan, slots, plain: the slots any ticket but the expedited one may take}
export function ticketSlotsOf(s, slots, { baseFixLive, baseFixOn, plainSlots = slots, repair = false }) {
  const workers = s.running + (baseFixLive ? 1 : 0);
  const on = s.borrowOn && !((baseFixLive || baseFixOn) && s.concurrency === 1);
  // A base fix the sync ended this pass no longer fills the batch's own number, so it earns no extra slot.
  const plan = planOf({ ...s, ownBaseFix: baseFixLive ? 1 : 0 }, workers, on, baseFixLive ? 1 : 0);
  const bare = planOf({ ...s, expedite: null }, workers, on, baseFixLive ? 1 : 0);
  const plain = Math.min(plainSlots, bare.slots, slots, plan.slots);
  return { workers, plan, slots: repair ? Math.max(plain + 1, Math.min(slots, plan.slots)) : Math.min(slots, plan.slots), plain };
}
