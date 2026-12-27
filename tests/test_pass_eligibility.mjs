// suite: pass phase: eligibility, the batch budget and slots (the candidates, what holds every spawn, the slot count)
// layer: L1
import {
  PACE_HELD,
  decideEligibility,
  decideSlots,
  expediteLine,
  fairOrder,
  machineWait,
  runningHereOf,
  startTurn,
  strainHeld,
  ticketSlotsOf,
  toHandoff,
  toResume,
} from '../desk/bin/pass/eligibility.mjs';
import { heldHoldOf, holdOf } from '../desk/bin/pass/report.mjs';
import { readyOrder } from '../desk/bin/pass/ready-order.mjs';
import {
  runPhase,
  runSteps,
} from '../desk/bin/pass/run-phase.mjs';
import {
  frontHeldWhy,
  frontSlotLedger,
  frontWaitsAfter,
  frontWaitsPass,
  unverifiedStart,
  usageHeldText,
} from '../desk/bin/pass/shared.mjs';
import { decideSpawn } from '../desk/bin/pass/spawn-loop.mjs';
import { holdUntilRelease, releaseCapacity } from '../desk/bin/queue-writer.mjs';
import { firstTier } from '../desk/bin/spawn-order.mjs';
import { buildGraph } from '../desk/bin/wait-graph.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const triaged = (key, fields = {}) => ({ key, state: 'triaged', open_questions: 0, ...fields });
const keys = (rs) => rs.map((r) => r.key);

// A snapshot with nothing holding: a budget of none, every row reading, memory and the test lock clear.
const snap = (tickets, more = {}) => ({
  tickets, budget: { raw: 'none', label: 'the batch budget' }, modelsBad: null, checkin: { ok: true },
  health: { stalls: [], holding: [] }, pace: { bad: null, hold: false, line: 'pace: on pace' }, paceProbe: '',
  memory: { low: false, avail: 20, hold: 4, start: 8, dropTo: 1 }, lockQueue: null,
  spawnGrant: { may: true, key: 'autopilot-workers', perm: 'yes', queueBin: '/bin/queue.mjs' },
  maintHold: false, usageHold: null, probes: [], pacingRow: 'Usage pacing headroom (points)', ...more,
});

// The runner with stub handlers: each read answers from `answers` (a value, or a function of the
// action), else from READS; `stall` and `report` lines are collected.
const READS = { unverified: false, collides: false, finished: false, 'reboot-wait': null };
function eligibility(s, answers = {}) {
  let out = null;
  const lines = [];
  const stalls = [];
  const handlers = {
    ...Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
      const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
      return typeof v === 'function' ? v(a) : v;
    }])),
    report: (a) => lines.push(a.line),
    stall: (a) => { lines.push(a.line); stalls.push(a.line); },
    eligibility: (a) => { out = a; },
  };
  const report = { failed: [] };
  const actions = runSteps({ name: 'eligibility', snapshot: () => s, decide: decideEligibility, handlers, report });
  return { ...out, lines, stalls, actions, failed: report.failed };
}

// decideSlots's snapshot for an eligibility result `e`: a batch of 2 with nothing running, no machine
// profile and no other batch, unless `more` says otherwise.
const slotsSnap = (e, more = {}) => ({
  borrowOn: false, concurrency: 2, cap: 3, running: 0, spawnable: e.spawnable.length, others: [], machineCap: null,
  memory: { avail: 20, start: 8 }, spawnHeld: e.spawnHeld, lockWhy: null, ownBaseFix: 0, baseWanted: false,
  machineProfiled: false, repoCaps: {}, otherRepos: [], repoBatches: [], batch: null, lastStart: null, maintHold: false, ...more,
});
function slots(s) {
  let out = null;
  runPhase({ name: 'slots', snapshot: () => s, decide: decideSlots, handlers: { slots: (a) => { out = a; } }, report: { failed: [] } });
  return out;
}

// ---- the batch budget ----
// AC1: a budget that does not read as a number holds every spawn: nothing starts, and the stall says so.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B')), { budget: { raw: '25 USD', label: 'the batch budget' } }));
  t('AC1 a budget of "25 USD" holds every spawn', e.held, 'the batch budget holds every spawn');
  t('AC1 and no candidate may start: no slot', slots(slotsSnap(e)).slots, 0);
  t('AC1 the person is told why, and that nothing spawns until it is fixed',
    j(e.stalls), j(['desk: the batch budget is "25 USD" — want a positive number of USD, or none/off/no cap. Refusing to guess. — not spawning until it is fixed']));
}
{
  const e = eligibility(snap(byKey(triaged('A')), { budget: { raw: '25 USD', label: 'the queue\'s budget_usd' } }));
  t('the queue\'s own budget is named as such', e.stalls[0].startsWith('desk: the queue\'s budget_usd is "25 USD"'), true);
  const unread = eligibility(snap(byKey(triaged('A')), { budget: { error: 'desk: config unreadable' } }));
  t('a budget that could not be read at all holds every spawn too', j([unread.held, unread.stalls]), j(['the batch budget holds every spawn', ['desk: config unreadable — not spawning until it is fixed']]));
}
{
  const spentOut = byKey({ key: 'A', state: 'done', cost: 6 }, { key: 'B', state: 'done', cost: 4.5 }, triaged('C'));
  const e = eligibility(snap(spentOut, { budget: { raw: '10', label: 'the batch budget' } }));
  t('a batch that spent its budget holds every spawn', e.held, 'the batch budget holds every spawn');
  t('and says how much of it went', j(e.stalls), j(['batch budget reached: $10.50 of $10 — not spawning anything further']));
  const under = eligibility(snap(spentOut, { budget: { raw: '11', label: 'the batch budget' } }));
  t('under its budget nothing holds, and nothing is said', j([under.held, under.lines]), j([null, []]));
  t('no cap holds nothing whatever was spent', eligibility(snap(spentOut, { budget: { raw: 'off', label: 'the batch budget' } })).held, null);
}
{
  const due = byKey({ key: 'A', state: 'done', cost: 11 }, triaged('B', { resume: 'budget', session_id: 's-b' }), triaged('C'));
  const e = eligibility(snap(due, { budget: { raw: '10', label: 'the batch budget' } }));
  t('DS-849 AC5 a budget-stop resume due while the batch budget is spent waits, and the report says on what',
    j([e.held, slots(slotsSnap(e)).slots, e.lines.includes('waiting on the batch budget ($11.00 of $10) to resume after a per-worker budget stop: B')]),
    j(['the batch budget holds every spawn', 0, true]));
  t('DS-849 a budget-stop resume is a resume, ahead of new tickets', j([toResume(due.B), keys(eligibility(snap(due)).spawnable)]), j([true, ['B', 'C']]));
}

// A ticket waiting for its subscription's credit is no candidate, and no slot is wanted for it.
{
  const W = triaged('W', { resume: 'usage', session_id: 's-w', expedited: true });
  const creditWaits = new Map([['W', { why: 'at its credit limit' }]]);
  const e = eligibility(snap(byKey(W), { creditWaits }));
  t('DS-1956 AC2 a ticket waiting for credit is no candidate, and is listed apart', j([keys(e.eligible), keys(e.spawnable), keys(e.creditWaiting)]), j([[], [], ['W']]));
  const got = slots(slotsSnap(e, { borrowOn: true, machineCap: 4, concurrency: 1, running: 1 }));
  t('DS-1956 AC2 so decideSlots wants, borrows and gives no slot', j([got.slots, got.plan.slots]), j([0, 0]));
  const both = eligibility(snap(byKey(W, triaged('N')), { creditWaits }));
  t('DS-1956 AC2 beside a new ticket, one slot is borrowed above the batch\'s number, not two', j([keys(both.spawnable), slots(slotsSnap(both, { borrowOn: true, machineCap: 4, concurrency: 1, running: 1 })).slots]), j([['N'], 1]));
  t('DS-1956 once its credit is back it is a candidate again', j(keys(eligibility(snap(byKey(W), { creditWaits: new Map() })).spawnable)), j(['W']));
}

// ---- the candidates and their order ----
// AC2: five new triaged tickets and two free slots: all five are candidates, in queue order, and two slots.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'), triaged('C'), triaged('D'), triaged('E'))));
  t('AC2 every new triaged ticket is a candidate, in queue rank order', j(keys(e.spawnable)), j(['A', 'B', 'C', 'D', 'E']));
  t('AC2 and two free slots are two slots', slots(slotsSnap(e)).slots, 2);
  t('AC2 nothing holds and nothing is said', j([e.held, e.lines]), j([null, []]));
}
// AC3: a killed worker waiting to resume goes ahead of new tickets ranked above it, as a handoff does.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'), triaged('C', { resume: 'pending' }))));
  t('AC3 the resuming ticket is the first candidate', j(keys(e.spawnable)), j(['C', 'A', 'B']));
  const h = eligibility(snap(byKey(triaged('A'), triaged('B', { handoff: 'pending' }), triaged('C', { resume: 'usage' }))));
  t('a handoff goes first too, and the two keep their queue order', j(keys(h.spawnable)), j(['B', 'C', 'A']));
  t('toResume and toHandoff read the queue fields', j([toResume({ resume: 'maintenance' }), toResume({ resume: 'done' }), toHandoff({ handoff: 'pending' })]), j([true, false, true]));
}
{
  const tickets = byKey(triaged('A', { open_questions: 1 }), { key: 'B', state: 'running' }, triaged('C'), { key: 'D', state: 'parked' }, triaged('E'));
  t('only a triaged ticket with no open question is a candidate', j(keys(eligibility(snap(tickets)).spawnable)), j(['C', 'E']));
  t('one whose files are at their budget is not, and its read is asked only for a triaged ticket with no question',
    j(keys(eligibility(snap(tickets), { collides: (a) => { if (!['C', 'E'].includes(a.key)) throw new Error(a.key); return a.key === 'C'; } }).spawnable)), j(['E']));
  t('an epic batch\'s deferred child is not, as it waits for its move to the standing batch',
    j(keys(eligibility(snap(byKey(triaged('C', { deferred: true }), triaged('E')))).spawnable)), j(['E']));
  t('but one started before and waiting to resume or hand off carries on',
    j(keys(eligibility(snap(byKey(triaged('C', { deferred: true, resume: 'maintenance' }), triaged('H', { deferred: true, handoff: 'pending' }),
      triaged('W', { deferred: true, worktree: '/w/W' })))).spawnable).sort()), j(['C', 'H', 'W']));
}
{
  const e = eligibility(snap(byKey(triaged('A', { cycle_link: 'B' }), triaged('C', { cycle_link: 'D|E' }), triaged('F'))));
  t('a ticket in a link cycle waits', j(keys(e.spawnable)), j(['F']));
  t('and the report says which comes first is asked', j(e.lines),
    j(['not spawning A (linked in Jira as blocked by B, which is held behind it), C (linked in Jira as blocked by D, E, which are held behind it): which comes first is asked in needs-you']));
  t('a cycle is not a person stall', j(e.stalls), '[]');
}
// DS-1864 AC3: a ticket whose last triage did not finish has no verified record to start on, however it
// came to be triaged. Work begun on a triage that finished carries on.
{
  const pr = (state) => ({ result: { pr: 7 }, pr_status: { pr: 7, state } });
  const tickets = byKey(triaged('A'), triaged('B'), triaged('R', { resume: 'pending' }), triaged('H', { handoff: 'pending' }),
    triaged('O', { ...pr('OPEN'), fix: { kind: 'review' } }), triaged('C', pr('CLOSED')), triaged('W', { worktree: '/w/W' }), { key: 'P', state: 'parked' });
  const aside = (k) => k !== 'B';
  const e = eligibility(snap(tickets), { unverified: (a) => unverifiedStart(tickets[a.key], aside) });
  t('DS-1864 AC3 only a ticket with a finished triage, or work begun on one, may start', j(keys(e.spawnable).sort()), j(['B', 'H', 'O', 'R']));
  t('DS-1864 AC3 and the report names each held one and what clears it', j(e.lines),
    j(['not spawning A, C, W: the last triage of each did not finish, so its record is unverified; run triage.sh <TICKET> until it finishes']));
  // Sent back with requeue --fresh while its own PR is open, then a re-triage fails: a restart, not a try on that PR.
  const fresh = byKey(triaged('F', { ...pr('OPEN'), requeued_fresh: true }), triaged('O', { ...pr('OPEN'), requeued_fresh: null }));
  const spawnable = (unfinished) => j(keys(eligibility(snap(fresh), { unverified: (a) => unverifiedStart(fresh[a.key], () => unfinished) }).spawnable));
  t('DS-1864 AC3 a ticket requeued --fresh on its own open PR is held once a re-triage fails', spawnable(true), j(['O']));
  t('DS-1864 AC3 and starts again once its triage finishes', spawnable(false), j(['F', 'O']));
}
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'), triaged('C'))), { finished: (a) => a.key !== 'B' });
  t('a ticket whose worker already printed AUTOPILOT_DONE is not respawned', j(keys(e.spawnable)), j(['B']));
  t('and the person is told how to re-run it', j(e.stalls), j(['not respawning (its worker already printed AUTOPILOT_DONE): A, C — if the re-run is deliberate: node /bin/queue.mjs requeue <TICKET>']));
  t('and a finished ticket is not counted eligible', e.eligible.length, 1);
}
{
  const tickets = byKey(triaged('A', { resume: 'reboot' }), triaged('B', { resume: 'reboot' }), triaged('C'));
  const e = eligibility(snap(tickets), { 'reboot-wait': (a) => (a.key === 'A' ? 'waits for the restart' : null) });
  t('a worker stopped for a planned reboot waits until it may resume', j(keys(e.spawnable)), j(['B', 'C']));
  const asked = [];
  eligibility(snap(tickets), { 'reboot-wait': (a) => { asked.push(a.key); return null; } });
  t('and only a reboot stop is asked about', j(asked), j(['A', 'B']));
}

// ---- what holds every spawn ----
// AC4: usage ahead of pace starts no ticket and says so; a fix try still starts.
{
  const pace = { bad: null, hold: true, line: 'pace: 7-day 70% against 50% even' };
  const e = eligibility(snap(byKey(triaged('A'), triaged('B')), { pace, paceProbe: '; read by a probe call just now' }));
  t('AC4 usage ahead of pace holds every spawn', j([e.held, e.spawnHeld]), j([PACE_HELD, PACE_HELD]));
  t('AC4 no ticket starts this pass', j([keys(e.spawnable), slots(slotsSnap(e)).slots]), j([[], 0]));
  t('AC4 the pace-held line is returned', j(e.lines), j(['pace: 7-day 70% against 50% even (0 running carry on; fix tries still start; read by a probe call just now)']));
  const fix = eligibility(snap(byKey(triaged('A'), triaged('B', { fix: { finished: false } })), { pace }));
  t('a fix try still starts under pacing, within the worker count', j([keys(fix.spawnable), fix.held, fix.spawnHeld, slots(slotsSnap(fix)).slots]), j([['B'], PACE_HELD, null, 2]));
}
{
  const e = eligibility(snap(byKey(triaged('A')), { pace: { bad: 'desk: config §3b "Usage pacing headroom (points)" is "lots"', hold: false, line: '' } }));
  t('a pacing row that does not read holds every spawn, as a person stall', j([e.held, e.stalls]),
    j(['config §3b "Usage pacing headroom (points)" holds every spawn', ['desk: config §3b "Usage pacing headroom (points)" is "lots" — not spawning until it is fixed']]));
}
{
  const usageHold = { type: 'five_hour', resetsAt: null };
  const e = eligibility(snap(byKey(triaged('A')), { usageHold, probes: [null, 'HTTP 429'] }));
  t('the usage limit holds every spawn and resume', e.held.endsWith('holds every spawn and resume, until it lifts or a probe call succeeds'), true);
  t('and its line names the probe call', e.lines[0].endsWith('(probe: HTTP 429)'), true);
  t('with no probe run, it says so', eligibility(snap(byKey(triaged('A')), { usageHold })).lines[0].endsWith('(probe: not run)'), true);
}
{
  // DS-1724: with the fallback order taking new coding work, Claude's hold still holds everything else
  // (base workers, resumes, reviews read `held`) and every cloud start, but not the order's local slots.
  const usageHold = { type: 'five_hour', resetsAt: null };
  const e = eligibility(snap(byKey(triaged('A')), { usageHold, chain: true }));
  t('DS-1724 under the fallback order the usage hold still holds the rest', e.held.endsWith('holds every spawn and resume, until it lifts or a probe call succeeds'), true);
  t('DS-1724 and every cloud start', !!e.cloudHeld, true);
  t('DS-1724 but not the slots its starts take', e.spawnHeld, null);
  const m = eligibility(snap(byKey(triaged('A')), { usageHold, chain: true, maintHold: true }));
  t('DS-1724 another hold still holds them', m.spawnHeld, 'the maintenance window holds every spawn');
}
{
  const all = snap(byKey(triaged('A')), {
    maintHold: true, usageHold: { type: 'five_hour', resetsAt: null }, budget: { raw: 'x', label: 'b' }, modelsBad: 'm', checkin: { ok: false, why: 'c' },
    health: { stalls: ['h'], holding: ['disk'] }, spawnGrant: { may: false, key: 'autopilot-workers', perm: 'no', queueBin: '/q' }, pace: { bad: 'p', hold: false, line: '' },
  });
  const order = [];
  const without = { maintHold: false, usageHold: null, budget: { raw: 'none', label: 'b' }, modelsBad: null, checkin: { ok: true },
    health: { stalls: [], holding: [] }, spawnGrant: { may: true, key: 'autopilot-workers', perm: 'yes', queueBin: '/q' }, pace: { bad: null, hold: false, line: '' } };
  let s = all;
  for (const k of Object.keys(without)) { order.push(eligibility(s).held); s = { ...s, [k]: without[k] }; }
  order.push(eligibility(s).held);
  t('what holds every spawn is named in its order of precedence', j(order), j([
    'the maintenance window holds every spawn', usageHeldText({ type: 'five_hour', resetsAt: null }), 'the batch budget holds every spawn', 'config §3b "Worker models" holds every spawn',
    'config §3b "Check-in times" holds every spawn', 'a failing health check (disk) holds every spawn', 'config §3 autopilot-workers is "no"',
    'config §3b "Usage pacing headroom (points)" holds every spawn', null]));
  t('every person stall is said, in the order the pass checks them', j(eligibility(all).stalls), j([
    'desk: b is "x" — want a positive number of USD, or none/off/no cap. Refusing to guess. — not spawning until it is fixed',
    'm — not spawning until it is fixed', 'c — not spawning until it is fixed', 'h', 'p — not spawning until it is fixed',
    'not spawning 1 ticket(s): config §3 autopilot-workers is "no" — run /desk-setup to grant it']));
}
{
  const ask = eligibility(snap(byKey(triaged('A'), triaged('B')), { spawnGrant: { may: false, key: 'autopilot-workers', perm: 'ask', queueBin: '/q' } }));
  t('a grant at ask says how to confirm the batch', j(ask.stalls), j(['not spawning 2 ticket(s): config §3 autopilot-workers is "ask" — confirm the batch with the user, then run passes with AUTOPILOT_USER_APPROVED=1']));
  t('with no candidate, a missing grant says nothing', j(eligibility(snap({}, { spawnGrant: { may: false, key: 'k', perm: 'no', queueBin: '/q' } })).stalls), '[]');
}
{
  const low = (avail) => eligibility(snap(byKey({ key: 'R', state: 'running' }, triaged('A')), { memory: { low: true, avail, hold: 4, start: 8, dropTo: 1 } })).lines;
  t('memory under the floor says to drop workers', j(low(3)), j(['memory: 3.0G available, under the 4G floor — §3b says drop to 1 worker(s); holding spawns (1 running; a worker mid-suite will drain)']));
  t('memory in the hold band holds this pass', j(low(6.3)), j(['memory: 6.3G available, in the §3b hold band (4–8G) — holding spawns this pass (1 running; a worker mid-suite will drain)']));
  t('low memory is not a person stall and holds nothing itself', j(eligibility(snap(byKey(triaged('A')), { memory: { low: true, avail: 3, hold: 4, start: 8, dropTo: 1 } })).stalls), '[]');
  t('a test lock queue that could not be read is said', j(eligibility(snap({}, { lockQueue: { queues: [{ unread: true, line: 'test lock: queue unread' }] } })).lines), j(['test lock: queue unread']));
  const gate = { unread: false, line: 'test lock queue: 0 run(s)', queues: [{ unread: false, line: 'test lock queue: 0 run(s)' }, { unread: true, line: 'light lock queue: not read' }] };
  t('AC5 a light lock queue not read is said, beside a test lock queue that was', j(eligibility(snap({}, { lockQueue: gate })).lines), j(['light lock queue: not read']));
  const harm = 'memory harm: SWAP-GROWING within the last 10m (SWAP-GROWING: swap used 4.0G, up 2.5G in 10m: hold new spawns)';
  const held = eligibility(snap(byKey({ key: 'R', state: 'running' }, triaged('A')), { memory: { low: true, avail: 20, hold: 4, start: 8, dropTo: 1, harm } }));
  t('a recent harm signal holds spawns with avail high, naming the signal', j(held.lines), j([`${harm} — holding spawns (1 running carry on)`]));
  t('and it is not a person stall', j(held.stalls), '[]');
  t('AC7 it holds every spawn, so no ticket gets a slot with avail high', j([held.spawnHeld, slots(slotsSnap(held)).slots]), j([harm, 0]));
  t('AC9 with no harm signal, avail high gives the slots as before', slots(slotsSnap(eligibility(snap(byKey(triaged('A'), triaged('B')))))).slots, 2);
  // #1564 AC3: memory harm is this computer's, so it holds no cloud start; every other hold does, and a
  // pacing hold behind it still does.
  const harmed = { memory: { low: false, avail: 20, hold: 4, start: 8, dropTo: 1, harm } };
  const pace = { bad: null, hold: true, line: 'pace: 7-day 70% against 50% even' };
  const cloudOf = (more) => { const e = eligibility(snap(byKey(triaged('A', { location: 'cloud' })), more)); return [e.spawnHeld, e.cloudHeld, keys(e.spawnable)]; };
  t('#1564 AC3 memory harm alone holds the local starts, not a cloud one', j(cloudOf(harmed)), j([harm, null, ['A']]));
  t('#1564 AC3 behind memory harm, pacing still holds a cloud start', j(cloudOf({ ...harmed, pace })), j([harm, PACE_HELD, []]));
  t('#1564 AC3 pacing alone holds a cloud start', j(cloudOf({ pace })), j([PACE_HELD, PACE_HELD, []]));
  t('#1564 AC3 so do the maintenance window and the usage limit', j([cloudOf({ maintHold: true })[1], cloudOf({ usageHold: { type: 'five_hour', resetsAt: null } })[1] != null]), j(['the maintenance window holds every spawn', true]));
  const fixTry = eligibility(snap(byKey(triaged('A', { location: 'cloud' }), triaged('B', { location: 'cloud', fix: { finished: false } })), { ...harmed, pace }));
  t('#1564 AC3 behind memory harm and pacing, a cloud fix try still may start', j([fixTry.cloudHeld, keys(fixTry.spawnable)]), j([null, ['B']]));
}

// ---- slots, and borrowing ----
// AC5: another repo's queue that cannot be read counts at that repo's cap.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  const s = slots(slotsSnap(e, { machineCap: 4, machineProfiled: true, otherRepos: [{ slug: 'o__r', batch: null, error: 'bad JSON' }], repoCaps: { o__r: 3 } }));
  t('AC5 an unreadable queue counts at its repo\'s cap', s.machineLine,
    'machine budget: 3 of the machine\'s 4 worker(s) running across every repo; o/r\'s queue cannot be read (bad JSON), so it counts at its cap of 3 workers: starting at most 1; the next free machine slot is held for this batch');
  t('AC5 and the slots are what is left of the machine', s.slots, 1);
}
// issue-1938: another repo's blind audits and shadow reviews (repoSides) count against the machine's cap.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  const other = { slug: 'o__r', batch: null, q: { tickets: { 'R-1': { key: 'R-1', state: 'running' } } } };
  const s = slots(slotsSnap(e, { machineCap: 3, machineProfiled: true, otherRepos: [other], repoSides: { o__r: 1 } }));
  t('issue-1938 another repo\'s running ticket and audit leave 1 of the machine\'s 3', s.slots, 1);
  t('issue-1938 and the machine line counts both', s.machineLine.startsWith('machine budget: 2 of the machine\'s 3'), true);
}
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  t('with no machine profile, the repo uses its own rows', slots(slotsSnap(e)).machineLine, 'machine budget: none — no machine profile, so this repo uses its own §3b rows');
  t('one with no worker cap says so', slots(slotsSnap(e, { machineProfiled: true })).machineLine, 'machine budget: none — the machine profile has no autopilot-concurrency, so this repo uses its own §3b rows');
  t('a count made without the lock says why', slots(slotsSnap(e, { machineCap: 4, lockWhy: 'lock busy' })).machineLine.endsWith(' (counted without the lock: lock busy)'), true);
  t('the maintenance window leaves no slot', slots(slotsSnap(e, { maintHold: true })).slots, 0);
  t('running workers take the batch\'s own number', slots(slotsSnap(e, { running: 1 })).slots, 1);
  const sibling = { slug: 's', batch: 'other', live: true, running: 1, ready: 0, share: 2, last: null };
  const unlocked = slots(slotsSnap(e, { lockWhy: 'lock busy', repoBatches: [sibling] }));
  t('a live sibling batch counted without the lock starts nothing', j([unlocked.slots, unlocked.repoUnlocked, unlocked.repoLine]),
    j([0, true, 'repo workers: nothing starts this pass: the repo\'s batches share its §3b cap, and lock busy']));
  t('an idle one shares nothing', slots(slotsSnap(e, { lockWhy: 'lock busy', repoBatches: [{ ...sibling, live: false, running: 0 }] })).repoUnlocked, false);
  const shared = slots(slotsSnap(e, { repoBatches: [sibling] }));
  t('under the lock, the repo\'s cap is shared with its sibling', j([shared.slots, shared.repo.room]), j([2, 2]));
  const base = slots(slotsSnap(eligibility(snap({})), { machineCap: 1, machineProfiled: true, baseWanted: true, otherRepos: [{ slug: 'x', batch: null, q: { tickets: { Z: { state: 'running' } } } }] }));
  t('a base worker with no ticket still wants its one slot', base.machineLine.endsWith(': the machine is at its cap, so nothing starts this pass; the next free machine slot is held for this batch'), true);
  // DS-1034 AC1: a conflict the sync meets later in the pass wants its slot under the shared repo cap,
  // though no ticket is spawnable and the gate has not failed.
  const idle = slots(slotsSnap(eligibility(snap({})), { repoBatches: [sibling] }));
  t('DS-1034 AC1 with a live sibling and nothing spawnable, the base conflict fix still has room', j([idle.repo.room, idle.baseRepo.room, idle.slots]), j([0, 1, 0]));
  const full = slots(slotsSnap(eligibility(snap({})), { cap: 1, repoBatches: [sibling] }));
  t('DS-1034 and none where the sibling fills the repo cap', full.baseRepo.room, 0);
  t('DS-1034 with a ticket wanting a slot, the base fix reads the same budget', shared.baseRepo, shared.repo);
}
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  const s = slotsSnap(e, { concurrency: 1, borrowOn: true, machineCap: 4 });
  t('a live base conflict fix in a batch of 1 holds its one worker', j(ticketSlotsOf(s, 1, { baseFixLive: true, baseFixOn: true })), j({ workers: 1, plan: { slots: 0, own: 0, borrow: 0, line: null, next: 'the next free machine slot is held for this batch' }, slots: 0, plain: 0 }));
  t('with none, a ticket takes the slot', ticketSlotsOf(s, 1, { baseFixLive: false, baseFixOn: false }).slots, 1);
  t('the ticket slots are never above the pass\'s', ticketSlotsOf(slotsSnap(e), 1, { baseFixLive: false, baseFixOn: false }).slots, 1);
}
// issue-1938: a higher Batch priority claim filling the machine's free slots leaves none for this
// batch's audit or base worker either: the pass gates both on priorityRoom and says why on priorityLine.
{
  const high = { slug: 'acme__hi', batch: null, live: true, running: 0, share: 2, ready: 2, priority: 'high' };
  const idle = eligibility(snap({}));
  const behind = (more) => slots(slotsSnap(idle, { running: 1, machineCap: 3, machineProfiled: true, auditWanted: true, baseWanted: true, others: [high], ...more }));
  const full = behind({});
  t('issue-1938 behind a high claim filling the free slots, no room is left for an audit or base worker', j([full.slots, full.priorityRoom]), j([0, 0]));
  t('issue-1938 and the line says which batch the slots go to',
    full.priorityLine, 'batch priority: the 2 free slots go first to acme/hi (2 ready, 0 of its own 2 running, Batch priority high), below its own number with ready tickets (machine 3: 1 running, 2 claimed by other batches)');
  t('issue-1938 a slot the claim leaves is room for one', behind({ machineCap: 4 }).priorityRoom, 1);
  t('issue-1938 with borrowing on, the same', behind({ borrowOn: true }).priorityRoom, 0);
  t('issue-1938 a normal claim leaves the room as before', behind({ others: [{ ...high, priority: 'normal' }] }).priorityRoom, Infinity);
  t('issue-1938 so does a high batch behind no one', behind({ priority: 'high' }).priorityRoom, Infinity);
  // The machine's room behind the claim counts this batch's base conflict fix and the repo's audits, as
  // machineBudget does: on a machine of 4 with 1 ticket, a base fix and an audit running, the high claim
  // of 2 is past the 1 free slot, so nothing is left for this batch.
  const crowded = behind({ machineCap: 4, ownBaseFix: 1, auditWorkers: 1 });
  t('issue-1938 a running base fix and audit leave the high claim no room to spare', j([crowded.slots, crowded.priorityRoom]), j([0, 0]));
  t('issue-1938 and the line counts them as running', /machine 4: 3 running, 2 claimed/.test(crowded.priorityLine), true);
  t('issue-1938 with only the audit, a slot is left over the claim', behind({ machineCap: 5, auditWorkers: 1 }).priorityRoom, 1);
  // ticketSlotsOf counts a live base fix in its workers, so its plan does not count it again.
  const tk = ticketSlotsOf(slotsSnap(idle, { running: 1, concurrency: 3, machineCap: 5, others: [high], ownBaseFix: 1 }), 3, { baseFixLive: true, baseFixOn: true });
  t('issue-1938 ticketSlotsOf counts the live base fix once', j([tk.workers, tk.plan.priorityRoom]), j([2, 1]));
}

// DS-1914: a load over the machine profile's limit holds every local start while a worker runs here.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  const held = { state: 'held', load: 73, cores: 18, limit: 2 };
  const at = (load, more = {}) => slots(slotsSnap(e, { machineCap: 9, machineProfiled: true, running: 1, concurrency: 4, cap: 9, load, ...more }));
  const line = 'load 73 on 18 cores (4.1 a core), over the limit of 2 a core (load-limit-per-core) in the last two samples: no new local worker starts until a sample is at or under it, and the 1 running carries on';
  const on = at(held);
  t('DS-1914 AC1 held with a worker running, no slot and no room for any other local start', j([on.slots, on.machine.room]), j([0, 0]));
  t('DS-1914 AC2 the hold and what a waiting start is told give the load, the cores and the limit', j([on.machine.line, machineWait(on)]), j([line, line]));
  t('DS-1914 AC2 the pass\'s hold is the load', j(holdOf({ spawned: 0, eligible: 2, machine: on.machine, repo: on.repo, concurrency: 4, slotted: ['A'] })),
    j({ cause: 'load', scope: 'machine', numbers: { load: 73, cores: 18, limit: 2 }, holders: [], tickets: ['A'], action: null, detail: line }));
  t('DS-1914 AC2 a base fix\'s recorded reason reads as the same hold, with its figures', j([heldHoldOf(line).cause, heldHoldOf(line).numbers]), j(['load', { load: 73, cores: 18, limit: 2 }]));
  t('DS-1914 AC3 AC4 AC8 AC9 a clear, unknown or off reading leaves the slots as with none', j([{ state: 'clear', load: 73, cores: 18, limit: 2 }, { state: 'unknown', limit: 2 }, { state: 'off', problem: null }].map((l) => j(at(l)) === j(at(undefined)))), j([true, true, true]));
  const none = at(held, { running: 0 });
  t('DS-1914 AC5 with no worker running, one may start', j([none.slots, none.machine.line.endsWith('no worker is running on this computer, so one may start')]), j([1, true]));
  const other = { slug: 'o__r', batch: null, q: { tickets: { 'R-1': { key: 'R-1', state: 'running' } } } };
  t('DS-1914 AC5 another repo\'s worker counts as running here, with a machine cap or none',
    j([at(held, { running: 0, otherRepos: [other] }).slots, at(held, { running: 0, otherRepos: [other], machineCap: null }).slots, at(held, { running: 0, machineCap: null }).slots]), j([0, 0, 1]));
  t('DS-1914 AC5 so do its audits', at(held, { running: 0, otherRepos: [{ ...other, q: { tickets: {} } }], repoSides: { o__r: 1 } }).slots, 0);
  // A paused worker keeps its slot in the machine's count, but it is not what loads the computer.
  const limit = { type: 'seven_day', resets_at: 4e9 };
  const paused = { ...other, q: { tickets: { 'R-1': { key: 'R-1', state: 'running', session_id: 's', usage_paused: limit } } } };
  const fixes = [{ running: 'f', usage_paused: true }, { running: 'f', resume: 'maintenance' }].map((base_fix) => ({ ...other, q: { tickets: {}, base_fix } }));
  t('DS-1914 AC5 with only paused workers and base fixes on the computer, one may start',
    j([...[paused, ...fixes].map((o) => at(held, { running: 0, otherRepos: [o] }).slots), at(held, { running: 1, paused: 1 }).slots]), j([1, 1, 1, 1]));
  t('DS-1914 AC5 beside a paused one, a worker at work still holds', at(held, { running: 1, otherRepos: [paused] }).slots, 0);
  t('DS-1914 AC5 the machine cap still counts a paused one', at(held, { running: 0, machineCap: 1, otherRepos: [paused] }).slots, 0);
  const repair = { expedite: { key: 'A', paced: false, repair: true }, concurrency: 1 };
  t('DS-1914 AC1 a red base\'s repair gets no slot of its own past the hold', j([at(null, repair).slots, at(held, repair).slots]), j([1, 0]));
  const cloud = spawnPass(byKey(triaged('A', { cloud_ok: true }), triaged('B')), { ticketSlots: on.slots, cloudSlots: 1 });
  t('DS-1914 AC7 a cloud-able ticket still starts in the cloud while a local one waits', j(cloud.started), j(['A']));
}

// The room measured on the computer holds local starts only, and a shared account another
// computer owns holds cloud ones too.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'), triaged('C'))));
  const at = (pressure, more = {}) => slots(slotsSnap(e, { machineCap: 9, machineProfiled: true, running: 2, concurrency: 6, cap: 9, pressure, ...more }));
  const line = 'host pressure: unknown, no sample in the last 15 minutes: no new local worker starts until it is read; the 2 running carry on';
  const frozen = { room: 0, held: true, line, state: 'unknown' };
  const off = at(null);
  const on = at(frozen);
  t('DS-1894 AC2 unknown pressure: no slot, and the reason a waiting start is told', j([off.slots, on.slots, on.machine.room, machineWait(on)]), j([4, 0, 0, line]));
  t('DS-1894 AC2 with none running too', at(frozen, { running: 0 }).slots, 0);
  t('DS-1894 AC2 the pass\'s hold is the pressure, and a base fix\'s recorded reason reads as it', j([holdOf({ spawned: 0, eligible: 3, machine: on.machine, repo: on.repo, concurrency: 6, slotted: ['A'] }), heldHoldOf(line).cause]),
    j([{ cause: 'pressure', scope: 'machine', numbers: null, holders: [], tickets: ['A'], action: null, detail: line }, 'pressure']));
  t('DS-1894 AC2 a base fix resume and a red base\'s repair are held as well', j([strainHeld(on), strainHeld(off), at(frozen, { expedite: { key: 'A', paced: false, repair: true }, running: 0, concurrency: 1, cap: 9 }).slots]), j([line, null, 0]));
  const one = { room: 1, held: false, line: 'host pressure: room for 1 more', state: 'clear' };
  t('DS-1894 AC3 a recovering computer starts one, though the batch and the machine have room for more', j([at(one).slots, at(one).machine.line]), j([1, one.line]));
  t('DS-1894 AC3 room over the budgets changes nothing', j([at({ ...one, room: 50 }).slots, at({ ...one, room: 50 }).machine]), j([off.slots, off.machine]));
  const cloud = spawnPass(byKey(triaged('A', { cloud_ok: true }), triaged('B')), { ticketSlots: on.slots, cloudSlots: 1 });
  t('DS-1894 a cloud-able ticket still starts in the cloud while the computer is held', j(cloud.started), j(['A']));
  const other = { slug: 'o__r', batch: null, q: { tickets: { 'R-1': { key: 'R-1', state: 'running' } } } };
  t('DS-1894 every repo\'s workers on the computer are counted', runningHereOf(slotsSnap(e, { running: 2, ownBaseFix: 1, otherRepos: [other] })), 4);

  const why = 'the shared account rule holds every spawn on this computer: shared-accounts gives a@example.test to studio, and this computer is laptop';
  const held = eligibility(snap(byKey(triaged('A')), { poolHold: why }));
  t('DS-1894 AC1 an account another computer owns holds local and cloud starts, and says so', j([held.held, held.spawnHeld, held.cloudHeld, held.lines]), j([why, why, why, [`${why} (0 running carry on)`]]));
  t('DS-1894 AC1 the hold reads as the shared account\'s', heldHoldOf(why).cause, 'pool');
  const chained = (more) => eligibility(snap(byKey(triaged('A')), { poolHold: why, chain: true, ...more })).spawnHeld;
  t('DS-1894 AC1 work moved to another vendor is held by that vendor\'s account alone', j([chained({ chainPoolHold: null }), chained({ chainPoolHold: 'x' })]), j([null, 'x']));
}

// DS-916: the memory reservations sit beside the machine's worker count, and the stricter decides.
{
  const e = eligibility(snap(byKey(triaged('A'), triaged('B'))));
  const held = (label, units, pid) => ({ id: `L-${pid}`, kind: 'mem', key: `worker ${label}`, units, owner: { pid, start: '1' }, label });
  const full = { ceiling: 48, share: 8, reserved: 44, holders: [held('acme/shop full suite', 20, 11), held('acme/widgets standing P-1', 8, 12), held('acme/widgets standing P-2', 8, 13), held('acme/widgets standing P-3', 8, 14)] };
  const on = slots(slotsSnap(e, { memPool: { mode: 'on', ...full } }));
  t('DS-916 AC1 with the kind on and 44 of 48 GB reserved, an 8 GB share starts nothing', j([on.slots, on.machine.room]), j([0, 0]));
  t('DS-916 AC1 the reservations decide, so the held reason is their line', on.machine.line, on.memLine);
  t('DS-916 AC1 the report names the ceiling, the reserved total and the largest holders', on.memLine,
    "memory reservations: 44G of the 48G ceiling reserved, a worker's share 8G; largest holders: acme/shop full suite 20G (pid 11), acme/widgets standing P-1 8G (pid 12), acme/widgets standing P-2 8G (pid 13) and 1 more: no worker's share fits under the ceiling, so nothing starts this pass");
  const room = slots(slotsSnap(e, { memPool: { mode: 'on', ceiling: 48, share: 8, reserved: 32, holders: [] } }));
  t('DS-916 with room for two shares, two start, and the line is said beside the machine budget', j([room.slots, room.machineLine.startsWith('machine budget:'), room.memLine]),
    j([2, true, "memory reservations: 32G of the 48G ceiling reserved, a worker's share 8G"]));
  const one = slots(slotsSnap(e, { memPool: { mode: 'on', ceiling: 48, share: 8, reserved: 40, holders: [] } }));
  t('DS-916 with room for one share, one starts', j([one.slots, one.memLine.endsWith(': starting at most 1')]), j([1, true]));
  const strict = slots(slotsSnap(e, { machineCap: 1, machineProfiled: true, memPool: { mode: 'on', ceiling: 48, share: 8, reserved: 0, holders: [] } }));
  t('DS-916 the worker count still decides where it is the stricter', j([strict.slots, strict.machine.line.startsWith('machine budget:')]), j([1, true]));
  const shadow = slots(slotsSnap(e, { memPool: { mode: 'shadow', ...full } }));
  t('DS-916 AC8 in shadow a full pool starts by the legacy rules, saying what on would have done', j([shadow.slots, shadow.memLine.endsWith(': on would start at most 0; in shadow the legacy rules decide')]), j([2, true]));
  const off = slots(slotsSnap(e, { memPool: { mode: 'off', ceiling: null, share: null } }));
  t('DS-916 AC10 with the kind off the pool limits nothing and says nothing', j([off.slots, off.memLine]), j([2, null]));
  const none = slots(slotsSnap(e, { memPool: { mode: 'on', ceiling: null, share: null } }));
  t('DS-916 AC7 with no memory ceiling the pool limits nothing and says nothing', j([none.slots, none.memLine]), j([2, null]));
  const bad = slots(slotsSnap(e, { memPool: { mode: 'on', ceiling: 48, share: 8, unreadable: 'the lease store x is unreadable: y' } }));
  t('DS-916 AC12 an unreadable store limits nothing, and the report says leases were unreadable', j([bad.slots, bad.memLine]),
    j([2, 'memory reservations: leases were unreadable (the lease store x is unreadable: y), so memory is judged by the legacy rules']));
}

// AC7: the decisions start no process, call no git, gh or Jira, and write nothing.
{
  const tickets = byKey(triaged('A', { resume: 'reboot' }), triaged('B', { cycle_link: 'A' }), triaged('C'));
  const s = snap(tickets, { budget: { raw: '25 USD', label: 'the batch budget' }, memory: { low: true, avail: 3, hold: 4, start: 8, dropTo: 1 } });
  const run = withNoIo(() => {
    const e = eligibility(s, { finished: (a) => a.key === 'C' });
    const d = slots(slotsSnap(e, { machineCap: 4, otherRepos: [{ slug: 'o', error: 'x' }], repoCaps: { o: 2 } }));
    return { e, d };
  });
  t('AC7 the decisions threw nothing', run.threw, null);
  t('AC7 they started no process and wrote nothing', j(run.calls), '[]');
  t('AC7 every action they returned had a handler', j(run.out.e.failed), '[]');
  t('AC7 their actions are reads, lines and the decision', j([...new Set(run.out.e.actions.map((a) => a.type))]), j(['stall', 'report', 'unverified', 'collides', 'finished', 'reboot-wait', 'eligibility']));
}

// ---- a fronted start held for slots is not starved by resumes ----
// One pass of a full batch where one slot frees: the eligibility order, then the pass's post-loop step
// (frontWaitsPass) given what the spawn loop leaves with one slot: the first candidate started (running
// now) and the loop stopped for want of a slot at the second, every slot it took a running worker.
// `failFirst` has the first candidate picked but refused (a preflight or its memory share), which stops
// the loop's local starts without a stop on slots. The writes are applied as queue.mjs set applies them.
const HOLDERS = 'A1, A2';
function passWithOneSlot(tickets, { failFirst = false } = {}) {
  const e = eligibility(snap(tickets));
  const first = e.spawnable[0]?.key ?? null;
  const running = new Set(Object.values(tickets).filter((r) => r.state === 'running').map((r) => r.key));
  if (first && !failFirst) running.add(first);
  const front = frontWaitsPass(tickets, { spawnable: e.spawnable, slotStopAt: failFirst ? null : 1, slotsHeld: !failFirst, everyHeld: false,
    running, tried: new Set(first ? [first] : []), holders: HOLDERS });
  for (const w of front.writes) for (const kv of w.sets) { const [k, v] = kv.split('='); tickets[w.key][k] = v === 'null' ? null : Number(v); }
  // The next pass's resume or handoff is a new one: the one that started is running now.
  if (first && !failFirst) tickets[first].state = 'running';
  return { got: failFirst ? null : first, e, lines: front.lines };
}
const linesOf = (p, key) => p.lines.filter((l) => l.startsWith(`${key}: `));
{
  // F fronted while R1..R3 hand off or resume in turn, each taking the slot that frees.
  const tickets = byKey(triaged('F', { fronted: true }), triaged('R1', { handoff: 'pending' }), triaged('R2', { resume: 'pending' }), triaged('R3', { handoff: 'pending' }));
  const p1 = passWithOneSlot(tickets);
  t('fronted pass 1: the handoff resume takes the freed slot', p1.got, 'R1');
  t('fronted pass 1: the fronted ticket has waited 1 pass, said once', j([tickets.F.front_waits, linesOf(p1, 'F')]),
    j([1, [`F: at the front of the spawn order, held for a free local slot 1 pass in a row (${HOLDERS} hold the slots); from 2 in a row it takes the next free local slot ahead of the pending resume or handoff of R2, R3`]]));
  const p2 = passWithOneSlot(tickets);
  t('fronted pass 2: the resume still goes first', p2.got, 'R2');
  t('fronted pass 2: the fronted ticket has waited 2 passes, said once', j([tickets.F.front_waits, linesOf(p2, 'F')]),
    j([2, [`F: at the front of the spawn order, held for a free local slot 2 passes in a row (${HOLDERS} hold the slots); it takes the next free local slot ahead of the pending resume or handoff of R3`]]));
  const p3 = passWithOneSlot(tickets);
  t('fronted pass 3: the fronted ticket takes the next free local slot over the pending handoff', p3.got, 'F');
  t('fronted pass 3: the handoff waits behind it, still pending (its worktree kept)', j([keys(p3.e.spawnable), tickets.R3.handoff]), j([['F', 'R3'], 'pending']));
  t('fronted pass 3: one line names it, its waits and the handoff it went ahead of', j(linesOf(p3, 'F')),
    j(['F: took a free local slot ahead of the pending resume or handoff of R3 after 2 passes held at the front of the spawn order; they wait a pass with their worktrees kept']));
  t('fronted once it starts its mark and count are cleared', j([tickets.F.fronted, tickets.F.front_waits]), j([null, null]));
}
{
  // Promoted, picked, but refused at its start (memory share, preflight): it keeps its mark and count, and
  // goes first again on the next pass.
  const tickets = byKey(triaged('F', { fronted: true, front_waits: 2 }), triaged('R', { resume: 'pending' }));
  const p = passWithOneSlot(tickets, { failFirst: true });
  t('a fronted start the loop picked but could not start keeps its mark and count', j([tickets.F.fronted, tickets.F.front_waits, linesOf(p, 'F')]), j([true, 2, []]));
  t('and goes ahead of the resume on the next pass', passWithOneSlot(tickets).got, 'F');
}
{
  // A resume keeps priority over a ticket that is not fronted, however long that one has waited.
  const tickets = byKey(triaged('N', { front_waits: 5 }), triaged('R', { resume: 'pending' }), triaged('H', { handoff: 'pending' }));
  t('a resume and a handoff keep priority over a ticket that is not fronted', keys(eligibility(snap(tickets)).spawnable).join(), 'R,H,N');
  const once = byKey(triaged('F', { fronted: true, front_waits: 1 }), triaged('R', { resume: 'pending' }));
  t('a fronted ticket held only once still waits behind the resume', keys(eligibility(snap(once)).spawnable).join(), 'R,F');
  // A person's placing alone (move, order --placed) marks nothing: it can put a ticket anywhere, even last.
  const placed = byKey(triaged('P', { placed: true }), triaged('R1', { resume: 'usage' }), triaged('R2', { handoff: 'pending' }), triaged('R3', { resume: 'pending' }));
  const got = [0, 1, 2].map(() => passWithOneSlot(placed).got);
  t('a ticket only placed by a person is never counted or promoted', j([got, placed.P.front_waits ?? null]), j([['R1', 'R2', 'R3'], null]));
  const asked = byKey(triaged('F', { fronted: true, front_waits: 2, open_questions: 1 }), triaged('R', { resume: 'pending' }));
  t('one with a question open is not a candidate at all', keys(eligibility(snap(asked)).spawnable).join(), 'R');
}
{
  // The count is of passes in a row: a pass that reached it and did not hold it for a slot starts it
  // again, one that held every spawn leaves it, and a park keeps the mark but starts the count again.
  const f = (more) => triaged('F', { fronted: true, front_waits: 1, ...more });
  t('not held for a slot: the count starts again', j(frontWaitsAfter(f(), {}).sets), j(['front_waits=null']));
  t('a pass that held every spawn leaves the count', j(frontWaitsAfter(f(), { everyHeld: true }).sets), '[]');
  t('parked, the mark stays and the count starts again', j(frontWaitsAfter(f({ state: 'parked' }), { slotHeld: true }).sets), j(['front_waits=null']));
  t('a ticket never fronted writes nothing', j(frontWaitsAfter(triaged('X'), { slotHeld: true })), j({ sets: [], waits: null }));
  t('a running one is cleared', j(frontWaitsAfter(f({ state: 'running' }), {}).sets), j(['fronted=null', 'front_waits=null']));
  const every = frontWaitsPass(byKey(f()), { spawnable: [f()], slotStopAt: 0, slotsHeld: true, everyHeld: true });
  t('a stop on slots under a hold on every spawn counts nothing and says nothing', j(every), j({ writes: [], lines: [] }));
}

// ---- issue-1975: a fronted start promised the next free local slot takes it ----
// The eligibility order, then the spawn loop over it as pass.mjs runs it, with the same ledger
// (frontSlotLedger): settle before each candidate and after the last, its slots from the ledger, the real
// decideSpawn, then the verdict recorded. A start runs (joins `running`) unless `refused` names it, as a
// preflight or memory share refusal leaves it, or `heldStart` does, which gives its slot back. `reads` answers decideSpawn's reads per ticket.
function spawnPass(tickets, { ticketSlots = 1, localSlots = ticketSlots, cloudSlots = 0, personUse = false, reads = {}, refused = [], heldStart = [], firsts = {} } = {}) {
  const order = eligibility(snap(tickets, { firsts })).spawnable;
  const ledger = frontSlotLedger({ slotless: (x) => x.cloudFix === 'send' || !!x.archiveWait });
  const running = new Set();
  const started = [];
  const lines = [];
  let attempts = 0;
  let cloudAttempts = 0;
  const base = { 'file-budget': false, 'fix-try-stale': false, shipped: null, fresh: false, busy: null, 'lock-queue': false,
    'claim-upload': { ok: true, up: null }, 'read-repos': [], login: { login: { name: 'a' }, vars: {}, line: '' },
    setup: { wt: '/wt', kept: true, renamed: '', ok: true, exitOk: true, out: '', retried: '' } };
  order.forEach((tk, i) => {
    lines.push(...ledger.settle(running));
    const ahead = order.slice(i + 1);
    const s = { t: tk, at: 'now', dry: true, stop: false, attempts, slots: ledger.slots(tk, ahead, { ticketSlots, localSlots, attempts }),
      cloudAttempts, cloudSlots, personUse, rerun: false, resume: toResume(tk), handoff: toHandoff(tk), dbDown: false, dbUp: true, fetchLimit: '60',
      pool: tk.pool ?? null, ...(tk.cloudFix ? { cloudFix: tk.cloudFix } : {}), ...(tk.archiveWait ? { archiveWait: tk.archiveWait } : {}) };
    const answer = { ...base, ...(reads[tk.key] ?? {}) };
    const handlers = Object.fromEntries([...Object.keys(answer), 'set', 'report', 'busy-held', 'lock-queue-held', 'place', 'skip', 'start', 'park']
      .map((type) => [type, () => answer[type]]));
    handlers['take-slot'] = () => { attempts += 1; };
    handlers['take-cloud-slot'] = () => { cloudAttempts += 1; };
    const v = runSteps({ name: 'spawn loop', snapshot: () => s, decide: decideSpawn, handlers, report: { failed: [] } }).at(-1);
    ledger.verdict(tk, v);
    if (v.type === 'start' && heldStart.includes(tk.key)) { attempts -= 1; ledger.gaveBack(tk.key); } else if (v.type === 'start' && !refused.includes(tk.key)) { started.push(tk.key); running.add(tk.key); }
  });
  lines.push(...ledger.settle(running));
  return { started, lines };
}
{
  const F = (key = 'F', more = {}) => triaged(key, { fronted: true, front_waits: 2, ...more });
  const ticketsOf = () => byKey(triaged('H', { handoff: 'pending' }), F());
  t('issue-1975 AC3 held 2 passes, a pending handoff and one free slot: the fronted start spawns, the handoff waits', j(spawnPass(ticketsOf())), j({ started: ['F'], lines: [] }));
  // The person-use floor leaves new tickets no slot but a resume's or handoff's: the fronted start takes
  // the handoff's in its place, so the load is the same and the handoff waits a pass.
  t('issue-1975 AC1 under the person-use floor the fronted start takes the handoff\'s slot', j(spawnPass(ticketsOf(), { ticketSlots: 1, localSlots: 0 })), j({ started: ['F'], lines: [] }));
  t('issue-1975 AC1 a swap, not a bypass: with room for 2 past the floor, still only one of them starts', j(spawnPass(ticketsOf(), { ticketSlots: 2, localSlots: 0 }).started), j(['F']));
  // Every start past the floor is backed by a distinct pending resume or handoff: the swap displaces the
  // first one read, A, here held by its worktree anyway, so B still starts: 2 past the floor, of 2 pending.
  t('issue-1975 AC1 the swap displaces the first pending handoff read, so the floor never carries more than its pending resumes and handoffs',
    j(spawnPass(byKey(F(), triaged('A', { handoff: 'pending' }), triaged('B', { handoff: 'pending' })), { ticketSlots: 3, localSlots: 0, reads: { A: { busy: { why: 'x', cause: 'step' } } } }).started), j(['F', 'B']));
  t('issue-1975 AC1 a fronted start placed in a cloud session swaps nothing: the handoff keeps its local slot',
    j(spawnPass(byKey(F('F', { cloud_ok: true }), triaged('H', { handoff: 'pending' })), { ticketSlots: 1, localSlots: 0, cloudSlots: 1, personUse: true }).started), j(['F', 'H']));
  t('DS-1894 AC1 a resume another computer\'s account holds takes no slot: with one, the new ticket behind it starts',
    j(spawnPass(byKey(triaged('R', { resume: 'pending', pool: 'another computer owns it' }), triaged('N'))).started), j(['N']));
  const sendA = () => triaged('A', { handoff: 'pending', cloudFix: 'send', fix: { pr: 9, kind: 'conflict' } });
  t('issue-1975 AC1 a handoff whose fix try is sent to its cloud session backs no swap and spends none: F and it start, the next handoff waits',
    j(spawnPass(byKey(F(), sendA(), triaged('B', { handoff: 'pending' })), { ticketSlots: 3, localSlots: 0 }).started), j(['F', 'A']));
  t('issue-1975 AC1 with only a slotless handoff behind it, the floor caps a fronted start',
    j(spawnPass(byKey(F(), sendA()), { ticketSlots: 3, localSlots: 0 }).started), j(['A']));
  t('issue-1975 AC1 a resume waiting on its cloud session\'s archive backs no swap and spends none',
    j(spawnPass(byKey(F(), triaged('A', { resume: 'pending', archiveWait: 'sess-1', fix: { pr: 9 } }), triaged('B', { handoff: 'pending' })), { ticketSlots: 3, localSlots: 0 }).started), j(['F']));
  t('a fronted start held in its start gives back its slot and the handoff\'s place it took, so the handoff starts', j(spawnPass(ticketsOf(), { ticketSlots: 1, localSlots: 0, heldStart: ['F'] }).started), j(['H']));
  t('... and its place alone: of two fronted starts and two handoffs, the one that runs still takes one',
    j(spawnPass(byKey(F('F1'), F('F2'), triaged('A', { handoff: 'pending' }), triaged('B', { handoff: 'pending' })), { ticketSlots: 3, localSlots: 0, heldStart: ['F1'] }).started), j(['F2', 'B']));
  t('issue-1975 AC1 two fronted starts cannot both swap with one handoff', j(spawnPass(byKey(triaged('H', { handoff: 'pending' }), F('F1'), F('F2')), { ticketSlots: 3, localSlots: 0 }).started), j(['F1']));
  t('issue-1975 AC1 with no pending resume or handoff behind it the floor still caps a fronted start', j(spawnPass(byKey(F()), { ticketSlots: 1, localSlots: 0 }).started), j([]));
  t('issue-1975 AC1 below the threshold the floor caps it as any new ticket, and the handoff goes first',
    j(spawnPass(byKey(triaged('H', { handoff: 'pending' }), F('F', { front_waits: 1 })), { ticketSlots: 1, localSlots: 0 }).started), j(['H']));
  t('issue-1975 AC1 off the floor a pending handoff behind it still starts on a second slot', j(spawnPass(ticketsOf(), { ticketSlots: 2 }).started), j(['F', 'H']));
  const L = frontSlotLedger();
  t('issue-1975 AC1 a priority hold holds no fronted start promised the slot, as it holds no resume or handoff',
    j([L.priorityExempt(F()), L.priorityExempt(triaged('H', { handoff: 'pending' })), L.priorityExempt(F('G', { front_waits: 1 }))]), j([true, true, false]));
  const busy = spawnPass(ticketsOf(), { reads: { F: { busy: { why: 'its last worker is still pushing', cause: 'step' } } } });
  t('issue-1975 AC2 when its worktree rules it out the handoff takes the slot, and the line says why it was passed over', j(busy),
    j({ started: ['H'], lines: ['F: passed over for a free local slot after 2 passes held at the front of the spawn order (its worktree is in use (its last worker is still pushing)); H took it'] }));
  t('issue-1975 AC2 a collision names the per-file budget', spawnPass(ticketsOf(), { reads: { F: { 'file-budget': true } } }).lines[0],
    'F: passed over for a free local slot after 2 passes held at the front of the spawn order (a file it names is at its per-file budget); H took it');
  t('issue-1975 AC2 a taker that never ran is not named, and nothing else took the slot', j(spawnPass(ticketsOf(), { reads: { F: { busy: { why: 'x', cause: 'step' } } }, refused: ['H'] })), j({ started: [], lines: [] }));
  const later = spawnPass(byKey(F(), triaged('H', { handoff: 'pending' }), triaged('R', { resume: 'pending' })), { ticketSlots: 2, reads: { F: { busy: { why: 'x', cause: 'step' } } }, refused: ['H'] });
  t('issue-1975 AC2 the line names the ticket that did run', j(later.lines), j(['F: passed over for a free local slot after 2 passes held at the front of the spawn order (its worktree is in use (x)); R took it']));
  t('issue-1975 AC2 a fix try sent to its cloud session takes no local slot, so it is named as no taker',
    j(spawnPass(byKey(F(), triaged('S', { cloudFix: 'send' })), { reads: { F: { busy: { why: 'x', cause: 'step' } } } })), j({ started: ['S'], lines: [] }));
  t('issue-1975 AC2 a park is named as one', frontHeldWhy({ type: 'park', key: 'F', line: 'x' }), 'it was parked');
}

// ---- DS-208: an expedited ticket goes first, and may take one extra slot ----
{
  // AC2: ahead of a ticket the user placed, and of a resume, a handoff and a long-held fronted start.
  const tickets = byKey(triaged('P', { placed: true }), triaged('R', { resume: 'pending' }), triaged('F', { fronted: true, front_waits: 3 }), triaged('X', { expedited: true }));
  t('DS-208 AC2 an expedited ticket goes first, ahead of a placed one', keys(eligibility(snap(tickets)).spawnable).join(), 'X,F,R,P');
  // AC3: two expedited tickets keep their queue order, the order they were admitted in.
  const two = byKey(triaged('A'), triaged('X1', { expedited: true }), triaged('B', { placed: true }), triaged('X2', { expedited: true }));
  t('DS-208 AC3 two expedited tickets keep the order they were admitted in', keys(eligibility(snap(two)).spawnable).join(), 'X1,X2,A,B');
  // AC8: with nothing expedited, the order is as before.
  t('DS-208 AC8 nothing expedited leaves the order as it was', keys(eligibility(snap(byKey(triaged('A'), triaged('R', { resume: 'pending' })))).spawnable).join(), 'R,A');
}
{
  const e = eligibility(snap(byKey(triaged('X', { expedited: true }), triaged('B'))));
  const full = (more = {}) => slots(slotsSnap(e, { running: 2, expedite: { key: 'X', paced: false }, ...more }));
  // AC4: every slot of the batch's own number in use, the cap and memory leaving room: one extra slot.
  const one = full();
  t('DS-208 AC4 every own slot in use, an expedited ticket gets one extra slot', j([one.slots, one.expedite]), j([1, { key: 'X', extra: true, why: null }]));
  t('DS-208 AC4 and the report says so once it started', expediteLine(one.expedite, { started: true, share: 2, cap: 3 }).line,
    'X: expedited, started in one extra slot above the batch\'s own number of 2 (3 of the §3b cap of 3); nothing running was stopped');
  t('DS-208 AC4 never a second extra slot: one already above the own number leaves none', full({ running: 3, cap: 5 }).slots, 0);
  t('DS-208 AC4 with no expedited ticket, the own number is full', slots(slotsSnap(e, { running: 2 })).slots, 0);
  t('DS-208 AC4 with own slots free it takes one of them, and nothing is said', j([full({ running: 1 }).slots, full({ running: 1 }).expedite]), j([1, null]));
  t('DS-208 AC4 a worker count of 0 is a pause expediting does not undo', full({ concurrency: 0, running: 0 }).slots, 0);
  // AC5: the cap reached, the memory gate holding, or the usage pace holding: nothing extra, and the gate named.
  const capped = full({ cap: 2 });
  t('DS-208 AC5 at the §3b cap nothing extra starts', j([capped.slots, capped.expedite.why]), j([0, 'the batch is at its §3b cap of 2']));
  t('DS-208 AC5 and the report names the cap', expediteLine(capped.expedite, { started: false, share: 2, cap: 2 }).line,
    'X: expedited, but no extra slot above the batch\'s own number of 2: the batch is at its §3b cap of 2');
  const mem = full({ memory: { avail: 5, start: 8 } });
  t('DS-208 AC5 under the memory gate nothing extra starts, and the gate is named', j([mem.slots, mem.expedite.why]), j([0, 'the memory gate: available memory 5.0G is under the 8G spawn gate']));
  const paced = full({ expedite: { key: 'X', paced: true } });
  t('DS-208 AC5 under the usage pace nothing extra starts, and the pace is named', j([paced.slots, paced.expedite.why]), j([0, PACE_HELD]));
  const harm = full({ spawnHeld: 'memory harm: swap growth' });
  t('DS-208 AC5 any other hold on every spawn is named', j([harm.slots, harm.expedite.why]), j([0, 'memory harm: swap growth']));
  const machine = full({ machineCap: 2, machineProfiled: true, otherRepos: [] });
  t('DS-208 AC5 a full machine budget gives nothing extra, and says why', j([machine.slots, machine.expedite.extra, machine.expedite.why === machine.machine.line]), j([0, false, true]));
  // AC6: a hold is a wait: nothing running is stopped, and the line is not the person's.
  t('DS-208 AC6 a held extra slot waits for a free slot', expediteLine(capped.expedite, { started: false, share: 2, cap: 2 }).cause, 'slot');
  t('DS-208 AC8 with nothing expedited there is nothing to say', expediteLine(null, { started: false, share: 2, cap: 3 }), null);
  // The extra slot is the expedited ticket's alone: every other ticket is held to the slots without it.
  t('DS-208 AC4 the slots without the extra one are what any other ticket may take', j([one.slots, one.plainSlots]), j([1, 0]));
  const tk = ticketSlotsOf(slotsSnap(e, { running: 2, expedite: { key: 'X', paced: false } }), one.slots, { baseFixLive: false, baseFixOn: false, plainSlots: one.plainSlots });
  t('DS-208 AC4 ticketSlotsOf gives the extra slot, and keeps it out of the plain count', j([tk.slots, tk.plain]), j([1, 0]));
  t('DS-208 AC4 an extra slot kept but not taken says why and that no other ticket took it',
    expediteLine(one.expedite, { started: false, share: 2, cap: 3, why: 'its worktree is in use (x)' }).line,
    'X: expedited, its extra slot was kept for it but it did not start this pass (its worktree is in use (x)); no other ticket took the slot, and the next pass tries again');
  // A live base conflict fix holds one of the batch's own number, so it counts toward a full batch.
  // decideSlots counts ticket workers only; ticketSlotsOf then takes the live fix's slot.
  const baseFix = full({ running: 1, ownBaseFix: 1 });
  const live = ticketSlotsOf(slotsSnap(e, { running: 1, ownBaseFix: 1, expedite: { key: 'X', paced: false } }), baseFix.slots, { baseFixLive: true, baseFixOn: true, plainSlots: baseFix.plainSlots });
  t('DS-208 AC4 a live base conflict fix fills the batch\'s own number with the running ticket', j([baseFix.expedite, live.slots, live.plain]), j([{ key: 'X', extra: true, why: null }, 1, 0]));
  // A base fix the sync ended this pass frees an own slot: no extra one, so every ticket may take it.
  const before = full({ running: 1, ownBaseFix: 1, cap: 5 });
  const ended = ticketSlotsOf(slotsSnap(e, { running: 1, ownBaseFix: 1, cap: 5, expedite: { key: 'X', paced: false } }), before.slots, { baseFixLive: false, baseFixOn: false, plainSlots: before.plainSlots });
  t('DS-208 AC4 a base fix ended mid-pass earns no extra slot', j([before.slots, before.plainSlots, ended.slots, ended.plain]), j([2, 1, 1, 1]));
}
// DS-1512: a red base's repair starts ahead of every candidate, and never waits for a slot.
{
  const repair = triaged('R', { admitted_by: 'base-red' });
  const order = eligibility(snap(byKey(triaged('X', { expedited: true }), triaged('F', { fronted: true, front_waits: 3 }), triaged('P', { resume: 'pending' }), triaged('A'), repair)));
  t('DS-1512 AC1 the repair goes first, ahead of the expedited, fronted and resumed tickets', keys(order.spawnable).join(), 'R,X,F,P,A');
  const e = eligibility(snap(byKey(triaged('A'), repair)));
  const full = (more = {}) => slots(slotsSnap(e, { running: 2, expedite: { key: 'R', paced: false, repair: true }, ...more }));
  // AC2: every slot taken, the §3b cap and the machine's budget included: one slot of its own, above them all.
  const capped = full({ cap: 2 });
  t('DS-1512 AC2 at the §3b cap the repair still gets its own slot', j([capped.slots, capped.plainSlots, capped.expedite]), j([1, 0, { key: 'R', extra: true, why: null, repair: true }]));
  const machine = full({ machineCap: 2, machineProfiled: true, otherRepos: [] });
  t('DS-1512 AC2 a full machine budget does not hold it', machine.slots, 1);
  const tk = ticketSlotsOf(slotsSnap(e, { running: 2, cap: 2, expedite: { key: 'R', paced: false, repair: true } }), capped.slots, { baseFixLive: false, baseFixOn: false, plainSlots: capped.plainSlots, repair: true });
  t('DS-1512 AC2 ticketSlotsOf keeps that slot, the repair\'s alone', j([tk.slots, tk.plain]), j([1, 0]));
  t('DS-1512 AC2 and the report says it started above every count', expediteLine(capped.expedite, { started: true, share: 2, cap: 2 }).line,
    'R: a red base\'s repair, started in its own slot above every count (the batch\'s own number of 2, the §3b cap of 2); nothing running was stopped');
  // A hold on every spawn is no slot: it still holds the repair.
  t('DS-1512 AC2 the memory gate still holds it', full({ cap: 2, memory: { avail: 5, start: 8 } }).slots, 0);
  t('DS-1512 AC2 the maintenance window still holds it', full({ cap: 2, maintHold: true }).slots, 0);
  t('DS-1512 AC2 a worker count of 0 is still a pause', full({ concurrency: 0, running: 0 }).slots, 0);
  // With a slot free it takes that one, and gets no second.
  t('DS-1512 AC2 with an own slot free it takes that one', j([full({ running: 1 }).slots, full({ running: 1 }).expedite]), j([1, null]));
  // DS-1691: a cap of 0 is a pause too, so the repair takes no slot above it: the §3b cap at 0, the
  // machine's worker cap at 0, or memory reservations with no worker's share free (which would refuse its
  // share once its slot was counted).
  const zero = (more) => { const r = full({ running: 0, ...more }); return j([r.slots, r.expedite?.repair ?? null]); };
  t('DS-1691 AC1 a §3b cap of 0 starts no repair', zero({ cap: 0 }), j([0, null]));
  t('DS-1691 AC1 a machine worker cap of 0 starts no repair', zero({ machineCap: 0, machineProfiled: true }), j([0, null]));
  const pool = (reserved) => ({ mode: 'on', ceiling: 48, share: 8, reserved, holders: [] });
  t('DS-1691 AC1 memory reservations with no share free start no repair', zero({ memPool: pool(44) }), j([0, null]));
  t('DS-1691 AC2 a full cap the repair goes above still has room for its share: DS-1512\'s slot stands', full({ cap: 2, memPool: pool(16) }).slots, 1);
  // The §3b cap less the batch's workers goes out with the slots, for the starts the pass holds to it.
  t('DS-1691 AC2 decideSlots gives the room the §3b cap leaves', j([full({ cap: 3, running: 1 }).capRoom, full({ cap: 2 }).capRoom, full({ cap: 0, running: 0 }).capRoom]), j([2, 0, 0]));
}

// ---- DS-1496: desk's own fixes, then PRs that only need finishing, go first ----
{
  const tickets = byKey(triaged('N'), triaged('P', { placed: true }), triaged('R', { resume: 'pending' }), triaged('F3'), triaged('F1'),
    triaged('X', { expedited: true }), triaged('D'));
  const firsts = { F3: { tier: 1, rank: 2 }, F1: { tier: 1, rank: 0 }, D: { tier: 2, rank: 1 } };
  t('DS-1496 AC2 a ticket that unblocks desk goes ahead of every other, an expedited one included', keys(eligibility(snap(tickets, { firsts })).spawnable)[0], 'D');
  t('DS-1496 AC1 fix tries on their own PRs go ahead of an expedited ticket with no PR, a resume, a placed and a new ticket, highest priority first',
    keys(eligibility(snap(tickets, { firsts })).spawnable).join(), 'D,F1,F3,X,R,N,P');
  t('DS-1496 with no firsts the order is as before', keys(eligibility(snap(tickets)).spawnable).join(), 'X,R,N,P,F3,F1,D');
  const fronted = byKey(triaged('N'), triaged('W', { fronted: true, front_waits: 5 }), triaged('F'));
  t('DS-1496 AC1 a fix try goes ahead of a start fronted for a free slot',
    keys(eligibility(snap(fronted, { firsts: { F: { tier: 1, rank: 3 } } })).spawnable).join(), 'F,W,N');
  const exp = byKey(triaged('E1', { expedited: true }), triaged('E2', { expedited: true }), triaged('E3', { expedited: true }));
  t('DS-1496 expedited tickets with no first tier keep their queue order beside fix tries',
    keys(eligibility(snap(exp, { firsts: { E3: { tier: 1, rank: 0 } } })).spawnable).join(), 'E3,E1,E2');
  // A killed fix try waiting to resume is a fix try on its own PR too: among those at one priority it
  // still goes ahead of the ones not yet started, as a resume goes ahead of a new ticket.
  const tries = byKey(triaged('F1'), triaged('F2'), triaged('R', { resume: 'pending' }), triaged('H', { handoff: 'pending' }), triaged('N'));
  const same = { F1: { tier: 1, rank: 1 }, F2: { tier: 1, rank: 1 }, R: { tier: 1, rank: 1 }, H: { tier: 1, rank: 1 } };
  t('DS-1496 among fix tries at one priority a resume and a handoff go ahead of the ones not yet started',
    keys(eligibility(snap(tries, { firsts: same })).spawnable).join(), 'R,H,F1,F2,N');
  t('DS-1496 AC1 a higher-priority fix try still goes ahead of a lower-priority one waiting to resume',
    keys(eligibility(snap(tries, { firsts: { ...same, F2: { tier: 1, rank: 0 } } })).spawnable).join(), 'F2,R,H,F1,N');
  t('DS-1496 fix tries whose priority does not read keep the resume first',
    keys(eligibility(snap(tries, { firsts: Object.fromEntries(Object.keys(same).map((k) => [k, { tier: 1 }])) })).spawnable).join(), 'R,H,F1,F2,N');
  // DS-1512 beside DS-1496: a red base's repair goes ahead of the first tiers too, since nothing merges
  // until it lands.
  const red = byKey(triaged('D'), triaged('F'), triaged('B', { admitted_by: 'base-red' }), triaged('N'));
  t('DS-1496 a red base\'s repair goes ahead of a ticket that unblocks desk and a fix try',
    keys(eligibility(snap(red, { firsts: { D: { tier: 2, rank: 0 }, F: { tier: 1, rank: 0 } } })).spawnable).join(), 'B,D,F,N');
}

// ---- a ticket admitted held until its release is no candidate, whatever became of its blocker ----
{
  const laid = (key, fields = {}) => { const x = triaged(key, fields); holdUntilRelease(x, { holder: 'ben' }); return x; };
  const ts = () => byKey(laid('A'), laid('B', { held_by: 'A' }), laid('C', { held_by: 'M' }), triaged('M', { state: 'done', merged_at: '2026-12-24T00:00:00Z' }), triaged('N'));
  t('DS-1865 AC1 neither of two linked tickets on hold may start, while one with no hold may', keys(eligibility(snap(ts())).eligible).join(), 'N');
  const freed = ts();
  releaseCapacity(freed.C, undefined, () => ({ by: [], outside: [] }));
  t('DS-1865 AC2 one whose blocker merged may start only once released', keys(eligibility(snap(freed)).eligible).join(), 'C,N');
}

// ---- DS-1555: the sync try of the PR next to merge takes the next free slot ----
{
  const head = 'a'.repeat(40);
  const syncing = (more = {}) => triaged('S', { fix: { kind: 'sync', format: true, extra: true, pr: 2517, head }, base_sync: { head, next: true, at: '2026-12-10T19:44:00Z' }, ...more });
  const firstsFor = (ts, desk = []) => Object.fromEntries(Object.values(ts).map((x) => [x.key, { tier: firstTier(x, { components: desk.includes(x.key) ? ['health'] : [] }, true), rank: 1 }])
    .filter(([, f]) => f.tier > 0));
  const order = (ts, desk) => keys(eligibility(snap(ts, { firsts: firstsFor(ts, desk) })).spawnable).join();
  const F = triaged('F', { fix: { kind: 'conflict', pr: 9, head } });
  const R = triaged('R', { resume: 'pending' });
  t('DS-1555 AC1 it goes ahead of every ticket not yet started, desk-tier and expedited ones included',
    order(byKey(triaged('N'), triaged('X', { expedited: true }), R, F, triaged('D'), syncing()), ['D']), 'S,D,F,X,R,N');
  t('DS-1555 AC1 a red base\'s repair still goes ahead of it', order(byKey(triaged('N'), syncing(), triaged('B', { admitted_by: 'base-red' }))), 'B,S,N');
  t('DS-1555 AC1 one not next in merge order, or asked at another head, is an ordinary fix try',
    j([order(byKey(triaged('D'), syncing({ base_sync: { head, next: false } })), ['D']), order(byKey(triaged('D'), syncing({ base_sync: { head: 'b'.repeat(40), next: true } })), ['D'])]), j(['D,S', 'D,S']));
  // AC3: 3 new tickets hold the 3 slots; one frees with the sync try and a new ticket queued.
  const ts = () => byKey(triaged('N'), syncing());
  const full = (running) => slots(slotsSnap({ spawnable: Object.values(ts()), spawnHeld: null }, { concurrency: 3, cap: 3, running })).slots;
  t('DS-1555 AC3 with 3 slots held by new tickets nothing starts', j([full(3), spawnPass(ts(), { ticketSlots: full(3), firsts: firstsFor(ts()) }).started]), j([0, []]));
  t('DS-1555 AC3 the next free slot goes to the sync try ahead of the queued new ticket', j([full(2), spawnPass(ts(), { ticketSlots: full(2), firsts: firstsFor(ts()) }).started]), j([1, ['S']]));
  const floor = byKey(R, syncing());
  t('DS-1555 AC1 it takes a pending resume\'s slot past the person-use floor with no 2-pass wait',
    j(spawnPass(floor, { ticketSlots: 1, localSlots: 0, firsts: firstsFor(floor) }).started), j(['S']));
  t('DS-1555 AC1 a priority hold never holds it', frontSlotLedger().priorityExempt(syncing()), true);
  t('DS-1555 passed over, the line says what it is, not a count of passes',
    j(spawnPass(byKey(triaged('N'), syncing()), { firsts: firstsFor(ts()), reads: { S: { busy: { why: 'x', cause: 'step' } } } }).lines),
    j(['S: passed over for a free local slot as the sync try of the PR next to merge (its worktree is in use (x)); N took it']));
  const front = syncing({ fronted: true, placed: true });
  t('DS-1555 fronted, its first held pass already promises the next free slot',
    /1 pass in a row \(N1 hold the slots\); it takes the next free local slot/.test(frontWaitsPass(byKey(front), { spawnable: [front], slotStopAt: 0, slotsHeld: true, holders: 'N1' }).lines[0]), true);
}

// ---- DS-1892: ready tickets of several repos in fair order ----
{
  const day = (n) => new Date(Date.UTC(2026, 10, 1) + n * 3600_000).toISOString();
  const entry = (repo, key, more = {}) => ({ id: `${repo}\t${key}`, key, repo, ready: true, since: day(0), hours: 2, path: 2, ...more });
  const line = (r) => keys(r.order).join();
  const mixed = [entry('a', 'A1', { since: day(1) }), entry('a', 'A2', { since: day(2) }), entry('a', 'A3', { since: day(3) }), entry('b', 'B1', { since: day(9) })];
  t('DS-1892 repos take turns whatever their queues\' lengths and ages', line(fairOrder(mixed)), 'A1,B1,A2,A3');
  t('DS-1892 within a repo: oldest first, then the longest critical path, then id', line(fairOrder([
    entry('a', 'Z'), entry('a', 'P', { path: 9 }), entry('a', 'N', { since: day(5), path: 99 }), entry('a', 'B')])), 'P,B,Z,N');
  t('DS-1892 the order does not depend on the order read in', line(fairOrder([...mixed].reverse())), line(fairOrder(mixed)));
  t('DS-1892 one not ready has no place', line(fairOrder([...mixed, entry('b', 'B0', { ready: false })])), line(fairOrder(mixed)));
  const four = ['A1', 'A2', 'A3', 'A4'].map((k) => entry('a', k)).concat(['B1', 'B2'].map((k) => entry('b', k)));
  // AC1: a ticket held again, or released, moves no other.
  const all = fairOrder(four);
  const less = fairOrder(four.filter((e) => e.key !== 'A1'), all.share);
  t('DS-1892 AC1 with one ticket held again the rest keep their order', line(less), keys(all.order).filter((k) => k !== 'A1').join());
  const back = fairOrder([entry('a', 'A0', { since: day(-9) }), ...four], all.share);
  t('DS-1892 AC1 one released since joins behind its repo\'s, and moves none of them', keys(back.order).filter((k) => k !== 'A0').join(), line(all));
  // A repo idle through many starts of another's comes back to the next turn, not to a run of them.
  let idle = null;
  for (let i = 0; i < 50; i += 1) idle = startTurn(idle, entry('a', `X${i}`));
  t('DS-1892 a repo idle for 50 starts gets the next turn and then alternates', line(fairOrder(four, idle)), 'B1,A1,B2,A2,A3,A4');
  // A ticket admitted and started between two passes is first seen running.
  {
    const at = (tickets, kept) => readyOrder(buildGraph([{ repo: 'a', batch: null, stateDir: '/s/a', q: { tickets }, triage: () => null }], { rows: false }), kept);
    const [A1, A2] = ['A1', 'A2'].map((key) => ({ key, state: 'running', added_at: day(0) }));
    const none = at({}, null), one = at({ A1 }, none);
    t('DS-1892 AC3 a ticket first seen running is charged to its repo, once', j([one, at({ A1 }, one), at({ A1, A2 }, one)].map((r) => r.share.used.a / one.share.used.a)), j([1, 1, 2]));
    t('DS-1892 with nothing kept, what runs already is charged to nobody', j(at({ A1 }, null).share.used), j({}));
  }

  // AC3: a long replay over the real graph. The unequal queues (12 ready tickets and 2) are those P0.md's
  // evidence ledger records for 22 December; both repos stay busy, one ticket added for each started. 5 slots.
  const replay = () => {
    const q = { big: {}, small: {} };
    let n = 0;
    const add = (repo, at, size) => { n += 1; q[repo][`${repo}-${n}`] = { key: `${repo}-${n}`, state: 'triaged', added_at: day(at) }; sizes[`${repo}-${n}`] = { size }; };
    const sizes = {};
    for (let i = 0; i < 12; i += 1) add('big', i, i % 3 ? 'M' : 'L');
    for (let i = 0; i < 2; i += 1) add('small', 20 + i, 'S');
    const seen = { big: 0, small: 0 }, hours = { big: 0, small: 0 }, gap = { big: 0, small: 0 }, waited = [];
    let kept = null, running = [];
    for (let step = 0; step < 600; step += 1) {
      const graph = buildGraph(Object.entries(q).map(([repo, tickets]) => ({ repo, batch: null, stateDir: `/s/${repo}`, q: { tickets }, triage: (k) => sizes[k] ?? null })), { rows: false });
      kept = readyOrder(graph, kept);
      const e = kept.readiness.entries[kept.order[0]];
      q[e.repo][e.key].state = 'running';
      running.push(e);
      if (running.length > 5) { const done = running.shift(); delete q[done.repo][done.key]; }
      seen[e.repo] += 1; hours[e.repo] += e.hours;
      for (const r of Object.keys(gap)) gap[r] = r === e.repo ? 0 : gap[r] + 1;
      waited.push(Math.max(...Object.values(gap)));
      add(e.repo, 30 + step, e.repo === 'big' ? (step % 3 ? 'M' : 'L') : 'S');
    }
    // The oldest ticket still waiting, by its place in the order they were added.
    const oldest = Object.fromEntries(Object.entries(q).map(([r, ts]) => [r, Object.values(ts).filter((x) => x.state === 'triaged').map((x) => x.added_at).sort()[0]]));
    return { seen, hours, longest: Math.max(...waited), oldest };
  };
  const run = withNoIo(replay);
  t('DS-1892 AC3 600 starts over two busy repos start no process, and so call no model', j([run.threw, run.calls]), j([null, []]));
  t('DS-1892 AC3 neither repo waits more than 4 starts for its turn', run.out?.longest <= 4, true);
  t('DS-1892 AC3 the two repos\' worker hours stay within one ticket of each other', Math.abs(run.out?.hours.big - run.out?.hours.small) <= 4, true);
  t('DS-1892 AC3 no ticket is left behind: every one still waiting was added near the end', Object.values(run.out?.oldest ?? {}).every((at) => at > day(500)), true);
}

console.log(fails ? `${fails} FAILED` : 'all checks passed');
process.exit(fails ? 1 : 0);
