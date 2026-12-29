// suite: pass phase: deadlines (each wait a ticket is in, with its deadline, escalated once past it)
// layer: L1
import { runPhase } from '../desk/bin/pass/run-phase.mjs';
import { decideDeadlines, mergeRecheck, nextWaits, waitsOf, WAITS, EVIDENCE_PROGRESS_MS, BASE_RED_MS, baseRedWait, OUTAGE_MS, outageWait, handoffRequeueOn, STALL_RESTART_FACTOR, hungFor } from '../desk/bin/pass/deadlines.mjs';
import { SUITE_WAIT_CEILING_MS } from '../desk/bin/pass/shared.mjs';
import { deciderItems } from '../desk/bin/decider.mjs';
import { UNKNOWN_LIMIT_MS } from '../desk/bin/undraft.mjs';
import { coerce } from '../desk/bin/queue-writer.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { causedReport, reportAction } from '../desk/bin/pass/causes.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

// A fixed clock: every pass's time is minutes after T0.
const T0 = Date.parse('2026-11-20T10:00:00.000Z');
const at = (mins) => new Date(T0 + mins * 60000).toISOString();
const LIMIT = UNKNOWN_LIMIT_MS / 60000;
const HEAD = 'a'.repeat(40);
const pr = (key, mergeable, isDraft, fields = {}) => ({ key, state: 'done', result: { pr: 801 }, pr_status: { pr: 801, state: 'OPEN', isDraft, mergeable, head: HEAD }, ...fields });
const draft = (key, mergeable, fields) => pr(key, mergeable, true, fields);
const ready = (key, mergeable, fields) => pr(key, mergeable, false, fields);
// The undraft step's record of a draft's spell with no answer, as undraftCall keeps it.
const spell = (call, since, more = {}) => ({ undraft: { call, pr: 801, sha: HEAD, unknown_since: since, ...more } });
const handedOff = (key, fields = {}) => ({ key, state: 'triaged', handoff: 'pending', handoff_stage: '4b', ...fields });
// The decider's item ids for `lines`: one id is one item, however many passes list it.
const ids = (lines) => deciderItems({ waiting: lines, parked: [] }).map((i) => i.id);
// The queue writes a pass made.
const writes = (p) => p.actions.filter((x) => x.type === 'set').length;

// One pass of the sweep over `tickets` at `mins`, its writes laid back onto the tickets as the queue
// would keep them. `slotHeld` is pass.mjs's: the handoffs full slots held, with their holders.
// `handoffRequeue` and `handoffHolds` are pass.mjs's too; a requeue is stubbed: recorded in `requeued`, its
// line said under recovered and its wait written, as pass.mjs's handler does once queue.mjs requeue
// succeeds. `refuse` stubs a refused requeue instead: nothing said under recovered, nothing written.
// `testRuns` is pass.mjs's too, the open run records; a close-run is stubbed: recorded in `closed`, its
// line said under waits, unless `noClose` (its record closed meanwhile).
// `mergeAnswers` is pass.mjs's too: GitHub's mergeability read again for the tickets mergeRecheck names.
// `stallRestart` is pass.mjs's §3b "Restart a hung worker"; a restart is stubbed as pass.mjs's handler
// makes it: recorded in `restarted`, its sets and its wait written, its line said under recovered; a
// restart-log entry is kept in `logged`. `runAware` is pass.mjs's §3b "Progress clock pauses for test runs";
// a run-aware-log entry is kept in `spared`. `closedRuns` is pass.mjs's too, the run records closed since a run pause began.
// -> { actions, lines (the waiting lines), waits (the lines that are nobody's), stalled, recovered, requeued, failed, closed, restarted, logged, spared }
function pass(tickets, mins, { dry = false, slotHeld = {}, collisionHeld = {}, handoffRequeue, handoffHolds, mergeAnswers, refuse = false, testRuns, closedRuns, noClose = false, stallRestart, registryRead, runAware } = {}) {
  const report = causedReport({ failed: [], waiting: [], waits: [], stalled: [], recovered: [] });
  const requeued = [], closed = [], restarted = [], logged = [], spared = [];
  const byKey = Object.fromEntries(tickets.map((x) => [x.key, x]));
  const write = (a) => { for (const f of a.fields) { const i = f.indexOf('='); byKey[a.key][f.slice(0, i)] = coerce(f.slice(i + 1)); } };
  const actions = runPhase({
    name: 'deadlines', snapshot: () => ({ tickets: byKey, at: at(mins), dry, slotHeld, collisionHeld, handoffRequeue, handoffHolds, mergeAnswers, testRuns, closedRuns, stallRestart, registryRead, runAware }), decide: decideDeadlines, report,
    handlers: {
      set: write,
      // As pass.mjs's: a waiting line on the list its cause says.
      report: reportAction(report),
      requeue: (a) => {
        if (refuse) { report.waiting.push(`${a.key}: requeue refused`); return; }
        requeued.push(a.key); report.recovered.push(a.line); if (a.then) write(a.then);
      },
      'close-run': (a) => { if (noClose) return; closed.push(a.run.id); report.say(a.cause, a.line); },
      restart: (a) => { restarted.push(a); write({ key: a.key, fields: a.sets }); Object.assign(byKey[a.key], { state: 'triaged', session_id: null }); report.recovered.push(a.line); if (a.then) write(a.then); },
      'restart-log': (a) => { logged.push(a.entry); },
      'run-aware-log': (a) => { spared.push(a.entry); },
    },
  });
  return { actions, lines: report.waiting, waits: report.waits, stalled: report.stalled, recovered: report.recovered, requeued, failed: report.failed, closed, restarted, logged, spared };
}

t('the deadlines: a mergeability answer has the undraft limit before its repair and again after, to the person; a handoff 15 minutes, to a requeue; progress 45 minutes, a test lock wait 2 hours and a test run 45 minutes, each to the log', j(WAITS),
  j({ mergeability: { ms: 2 * UNKNOWN_LIMIT_MS, escalate_to: 'person' }, handoff: { ms: 900000, escalate_to: 'requeue' }, progress: { ms: 2700000, escalate_to: 'log' },
    lock_wait: { ms: 7200000, escalate_to: 'log' }, test_run: { ms: 2700000, escalate_to: 'log' } }));
t('and progress at Stage 5 90 minutes', EVIDENCE_PROGRESS_MS, 5400000);

// AC3: UNKNOWN for less than its deadline: the wait starts, and nothing is escalated.
{
  const a = draft('A', 'UNKNOWN', spell('wait', at(0)));
  const first = pass([a], 0);
  t('AC3 the first pass to see UNKNOWN starts the wait at the undraft step\'s first sight, with its deadline and escalation', j(a.waits),
    j({ mergeability: { since: at(0), deadline: at(2 * LIMIT), escalate_to: 'person', pr: 801 } }));
  t('AC3 and escalates nothing', first.lines.length, 0);
  const later = pass([a], LIMIT + 5);
  t('AC3 while the undraft step still waits on its one repair, nothing is escalated', later.lines.length, 0);
  t('AC3 and its wait is written once only', later.actions.length, 0);
  const r = ready('R', 'UNKNOWN');
  pass([r], 0);
  t('AC3 a ready PR short of its deadline, with no merge-ref note, escalates nothing', pass([r], 2 * LIMIT - 1).lines.length, 0);
}

// AC1 and AC2: a draft the undraft step has made the person's is escalated once, in the undraft step's
// own DRAFT line, which says how long it has waited; the sweep records it and says no second line.
{
  const a = draft('A', 'UNKNOWN', spell('wait', at(0)));
  pass([a], 0);
  Object.assign(a, spell('person', at(0), { unknown_repair: { at: at(LIMIT), head: HEAD, ok: true } }));
  const due = pass([a], 2 * LIMIT + 1);
  t('AC1 a draft its undraft call made the person\'s is escalated, then', a.waits.mergeability.escalated, at(2 * LIMIT + 1));
  t('AC1 in the undraft step\'s DRAFT line, with no second line from the sweep', due.lines.length, 0);
  const again = pass([a], 2 * LIMIT + 15);
  t('AC2 still UNKNOWN at the next pass, its escalation is not recorded again', j([a.waits.mergeability.escalated, again.actions.length]), j([at(2 * LIMIT + 1), 0]));
  t('AC2 nor said by the sweep', again.lines.length, 0);
}

// AC1 and AC2: a ready PR the merge driver has made the person's is escalated with its note, which
// says how long; the line stays listed while it waits, as one decider item, and is not escalated again.
{
  const note = 'GitHub has not worked out whether #801 conflicts with its base at aaaaaaaaa for 61 minutes, and starts no run for that head; desk already updated its branch from its base once, and GitHub still has no answer: push a new commit (an empty one will do) for a fresh merge ref, or open a new PR from its branch';
  const r = ready('R', 'UNKNOWN');
  pass([r], 0);
  r.merge_blocked = `merge ref: ${note}`;
  const due = pass([r], 40);
  t('AC1 a ready PR with the merge driver\'s merge-ref note is escalated to the person with how long it has waited', j(due.lines), j([`R: NO MERGE ANSWER — PR #801: ${note}`]));
  t('AC1 the escalation is recorded on the wait', r.waits.mergeability.escalated, at(40));
  r.merge_blocked = `merge ref: ${note.replace('61 minutes', '75 minutes')}`;
  const again = pass([r], 55);
  t('AC2 the next pass records no new escalation and writes nothing', j([r.waits.mergeability.escalated, writes(again)]), j([at(40), 0]));
  t('AC2 its line, still listed while it waits, is the same decider item', j(ids(again.lines)), j(ids(due.lines)));
  const lone = ready('L', 'UNKNOWN');
  pass([lone], 0);
  const late = pass([lone], 2 * LIMIT + 1);
  t('AC1 with no merge driver acting on it, a ready PR past its deadline is escalated by the sweep, with how long', j(late.lines),
    j([`L: NO MERGE ANSWER — PR #801: GitHub has not worked out whether it conflicts with its base for ${2 * LIMIT + 1} minutes, since ${at(0)}, past its ${2 * LIMIT}-minute deadline; push a new commit to #801 (an empty one will do) for a fresh merge ref; if it still has no answer, open a new PR from its branch`]));
}

// The undraft record's spell is the wait's start only where it is this spell.
{
  const a = draft('A', 'UNKNOWN', spell('wait', at(-40)));
  pass([a], 0);
  t('a wait first seen by the undraft step starts then', a.waits.mergeability.since, at(-40));
  const other = draft('B', 'UNKNOWN', { undraft: { call: 'wait', pr: 799, sha: HEAD, unknown_since: at(-40) } });
  pass([other], 0);
  t('an undraft record for another PR is not this wait\'s start', other.waits.mergeability.since, at(0));
  const head = draft('C', 'UNKNOWN', { undraft: { call: 'wait', pr: 801, sha: 'b'.repeat(40), unknown_since: at(-4000) } });
  pass([head], 0);
  t('an undraft record kept from another head, with no repair, is not this wait\'s start', head.waits.mergeability.since, at(0));
  const ready2 = draft('D', 'UNKNOWN', { undraft: { call: 'ready', pr: 801, sha: HEAD, unknown_since: at(-4000) } });
  pass([ready2], 0);
  t('nor is one whose call no longer waits on the answer', ready2.waits.mergeability.since, at(0));
  t('and with no owner keeping it, it is past no deadline on its first pass', pass([ready2], 1).lines.length, 0);
  const bad = draft('E', 'UNKNOWN', spell('wait', 'whenever'));
  pass([bad], 0);
  t('an unknown_since that is not a time starts the wait at this pass', bad.waits.mergeability.since, at(0));
}

// AC4: UNKNOWN, then MERGEABLE: the wait is closed and nothing is escalated.
{
  const a = draft('A', 'UNKNOWN', spell('wait', at(0)));
  pass([a], 0);
  a.pr_status.mergeable = 'MERGEABLE';
  const r = pass([a], 2 * LIMIT + 1);
  t('AC4 once GitHub answers, the wait is closed', a.waits, null);
  t('AC4 and nothing is escalated', r.lines.length, 0);
  a.pr_status.mergeable = 'UNKNOWN';
  a.undraft.unknown_since = at(70);
  pass([a], 70);
  t('AC4 a later spell with no answer is a new wait, from its own start', j([a.waits.mergeability.since, a.waits.mergeability.escalated ?? null]), j([at(70), null]));
  const c = draft('B', 'UNKNOWN');
  pass([c], 0);
  c.pr_status = { ...c.pr_status, state: 'MERGED' };
  pass([c], 5);
  t('a PR that merged ends its wait', c.waits, null);
  const d = ready('D', 'UNKNOWN');
  pass([d], 0);
  d.result.pr = 802; d.pr_status = { pr: 802, state: 'OPEN', isDraft: false, mergeable: 'UNKNOWN', head: HEAD };
  pass([d], 2 * LIMIT + 1);
  t('a new PR is a new wait, not escalated on the old one\'s clock', j([d.waits.mergeability.pr, d.waits.mergeability.since, d.waits.mergeability.escalated ?? null]), j([802, at(2 * LIMIT + 1), null]));
  t('a CONFLICTING answer is no wait', j(waitsOf(draft('E', 'CONFLICTING'))), '{}');
  t('an unread mergeability is no wait', j(waitsOf(draft('E', null))), '{}');
  t('a ticket not done is no mergeability wait', j(waitsOf({ ...draft('E', 'UNKNOWN'), state: 'running' })), '{}');
}

// Before NO MERGE ANSWER is said, GitHub is read again; an answer ends the wait unsaid.
{
  const answer = (mergeable, mergeState) => ({ mergeable, mergeState });
  const r = ready('R', 'UNKNOWN');
  pass([r], 0);
  t('issue-1934 no re-read is asked for before the deadline', mergeRecheck(r, at(2 * LIMIT - 1)), null);
  t('issue-1934 past the deadline the PR is read again', mergeRecheck(r, at(2 * LIMIT + 1)), 801);
  const ok = pass([r], 2 * LIMIT + 1, { mergeAnswers: { R: answer('MERGEABLE', 'UNSTABLE') } });
  t('AC1/AC3 a PR read MERGEABLE/UNSTABLE past the deadline raises no line', j(ok.lines), '[]');
  t('AC1 and its wait ends, its since cleared', r.waits, null);
  const u = ready('U', 'UNKNOWN');
  pass([u], 0);
  const still = pass([u], 2 * LIMIT + 1, { mergeAnswers: { U: answer('UNKNOWN', 'UNKNOWN') } });
  t('AC3 a PR still read UNKNOWN past the deadline raises the line', j([still.lines.length, /^U: NO MERGE ANSWER — PR #801: /.test(still.lines[0])]), j([1, true]));
  t('AC3 and the wait is escalated', u.waits.mergeability.escalated, at(2 * LIMIT + 1));
  t('issue-1934 an unread re-read leaves the line as it was', pass([ready('V', 'UNKNOWN', { waits: { mergeability: { since: at(0), deadline: at(2 * LIMIT), escalate_to: 'person', pr: 801 } } })], 2 * LIMIT + 1).lines.length, 1);
  t('AC2 an escalated wait is read again at the next pass', mergeRecheck(u, at(2 * LIMIT + 15)), 801);
  const later = pass([u], 2 * LIMIT + 15, { mergeAnswers: { U: answer('MERGEABLE', 'BLOCKED') } });
  t('AC2 once GitHub has answered, the escalated line closes on its own: the next pass lists it no more', j([later.lines, u.waits]), j([[], null]));
  const c = ready('C', 'UNKNOWN');
  pass([c], 0);
  t('issue-1934 a PR read CONFLICTING past the deadline raises no NO MERGE ANSWER', j([pass([c], 2 * LIMIT + 1, { mergeAnswers: { C: answer('CONFLICTING', 'DIRTY') } }).lines, c.waits]), j([[], null]));
  const note = ready('N', 'UNKNOWN');
  pass([note], 0);
  note.merge_blocked = 'merge ref: GitHub has not worked out whether #801 conflicts with its base';
  t('issue-1934 a merge driver\'s merge-ref note is read again too', mergeRecheck(note, at(10)), 801);
  t('issue-1934 and an answer since says no line', j([pass([note], 10, { mergeAnswers: { N: answer('MERGEABLE', 'CLEAN') } }).lines, note.waits]), j([[], null]));
  t('issue-1934 a DIRTY merge state is no mergeability wait', j(waitsOf(ready('D', 'UNKNOWN', { pr_status: { pr: 801, state: 'OPEN', isDraft: false, mergeable: 'UNKNOWN', mergeState: 'DIRTY', head: HEAD } }))), '{}');
}

// AC5: a handoff whose next session has not started by its deadline is escalated once for a requeue.
{
  const h = handedOff('H');
  pass([h], 0);
  t('AC5 a pending handoff starts a wait, escalating to a requeue', j(h.waits), j({ handoff: { since: at(0), deadline: at(15), escalate_to: 'requeue', stage: '4b' } }));
  t('AC5 within its deadline nothing is escalated', pass([h], 14).lines.length, 0);
  const due = pass([h], 16);
  t('AC5 past it, it is escalated for a requeue', j(due.lines),
    j([`H: HANDOFF NOT STARTED — its Stage 4b session has not started 16 minutes after its handoff, since ${at(0)}, past its 15-minute deadline. If nothing in this report holds it back (a slot, memory, a usage limit), requeue it: queue.mjs requeue H`]));
  const again = pass([h], 30);
  t('AC5 and once: the next pass records no new escalation', j([h.waits.handoff.escalated, writes(again)]), j([at(16), 0]));
  t('AC5 its line, still listed while it waits, is the same decider item', j(ids(again.lines)), j(ids(due.lines)));
  Object.assign(h, { state: 'running', handoff: null });
  const started = pass([h], 31);
  t('AC5 once its session starts, the wait ends and its line goes', j([h.waits, started.lines.length]), j([null, 0]));
}

// DS-1185: with config §3b "Requeue an unstarted handoff" on, a handoff past its deadline that nothing
// holds is requeued once from its handoff stage, and a second miss is one item for the person.
{
  const on = { handoffRequeue: true };
  const REQUEUED = (key, mins) => `${key}: handoff not started — its Stage 4b session had not started ${mins} minutes after its handoff, since ${at(0)}, past its 15-minute deadline, with no slot, memory, usage, lock or collision hold open: requeued from Stage 4b, once`;
  const h = handedOff('H');
  pass([h], 0, on);
  t('DS-1185 within its deadline nothing is requeued', pass([h], 14, on).requeued.length, 0);
  const due = pass([h], 16, on);
  t('DS-1185 AC1 past its deadline with no hold open, it is requeued', j(due.requeued), j(['H']));
  t('DS-1185 AC1 the digest has one line naming it, and nothing goes to the person', j([due.recovered, due.lines]), j([[REQUEUED('H', 16)], []]));
  t('DS-1185 AC1 the wait records the requeue, unescalated, with a fresh deadline from it', j(h.waits),
    j({ handoff: { since: at(0), deadline: at(31), escalate_to: 'requeue', stage: '4b', requeued: at(16) } }));
  t('DS-1185 AC1 the wait is written by the requeue, once it is made', j(due.actions.map((a) => [a.type, a.then?.type ?? null])), j([['requeue', 'set']]));
  const quiet = pass([h], 25, on);
  t('DS-1185 within the new deadline, nothing more is done or said', j([quiet.requeued, quiet.recovered, quiet.lines, writes(quiet)]), j([[], [], [], 0]));
  const again = pass([h], 32, on);
  t('DS-1185 AC3 missing its deadline again, it is not requeued again', again.requeued.length, 0);
  t('DS-1185 AC3 and one item is raised', j(ids(again.lines).length), '1');
  t('DS-1185 AC3 naming the requeue that did not start it', again.lines[0],
    `H: HANDOFF NOT STARTED — its Stage 4b session has not started 32 minutes after its handoff, since ${at(0)}, though desk requeued it at ${at(16)} with nothing holding it, and it is past its deadline again: it is not requeued twice. Read why its session does not start (its log and stop record), then requeue it yourself: queue.mjs requeue H`);
  const later = pass([h], 50, on);
  t('DS-1185 AC3 a later pass still requeues nothing, and the line stays the same one item', j([later.requeued.length, writes(later), ids(later.lines)]), j([0, 0, ids(again.lines)]));

  // AC2: a hold open past the deadline makes no requeue, and no line, until it lifts.
  const m = handedOff('M');
  pass([m], 0, on);
  const memory = pass([m], 20, { ...on, handoffHolds: { M: 'available memory holds new workers' } });
  t('DS-1185 AC2 past its deadline while a hold is open, it is not requeued', j([memory.requeued, memory.recovered, memory.lines]), j([[], [], []]));
  t('DS-1185 AC2 nor escalated: the wait stands as it was', j(m.waits), j({ handoff: { since: at(0), deadline: at(15), escalate_to: 'requeue', stage: '4b' } }));
  const slot = pass([m], 22, { ...on, slotHeld: { M: ['A-1'] } });
  t('DS-1185 AC2 full slots hold it as before: waiting for a slot, no requeue', j([slot.requeued, slot.waits.length]), j([[], 1]));
  const clash = pass([m], 24, { ...on, collisionHeld: { M: [{ file: 'a.mjs', with: ['X-1'] }] } });
  t('DS-1185 AC2 so does a collision', j([clash.requeued, clash.waits.length]), j([[], 1]));
  pass([m], 26, on);
  const lifted = pass([m], 42, on);
  t('DS-1185 AC2 once nothing holds it, its fresh deadline passed, it is requeued', j(lifted.requeued), j(['M']));
  pass([m], 50, { ...on, slotHeld: { M: ['A-1'] } });
  pass([m], 52, on);
  t('DS-1185 a requeued handoff later held by full slots keeps its one requeue', pass([m], 70, on).requeued.length, 0);

  // AC4: a requeued handoff that starts closes the wait, and nothing is said.
  const s = handedOff('S');
  pass([s], 0, on);
  pass([s], 16, on);
  Object.assign(s, { state: 'running', handoff: null });
  const started = pass([s], 20, on);
  t('DS-1185 AC4 once its session starts, the wait closes and no line is printed', j([s.waits, started.lines, started.recovered, started.requeued]), j([null, [], [], []]));

  // A dry run requeues nothing and records nothing, and says what it would have done.
  const d = handedOff('D', { waits: { handoff: { since: at(0), deadline: at(15), escalate_to: 'requeue', stage: '4b' } } });
  const dry = pass([d], 16, { ...on, dry: true });
  t('DS-1185 a dry run makes no requeue and writes nothing', j([dry.requeued, dry.actions.filter((a) => a.type !== 'report').length]), j([[], 0]));
  t('DS-1185 and says it would have', dry.recovered[0]?.endsWith('requeued from Stage 4b, once (dry run: not requeued)'), true);

  // A refused requeue writes nothing, so the next pass tries it again rather than counting it as made.
  const r = handedOff('R');
  pass([r], 0, on);
  const refused = pass([r], 16, { ...on, refuse: true });
  t('DS-1185 a refused requeue leaves the wait as it was', j([refused.recovered, r.waits]),
    j([[], { handoff: { since: at(0), deadline: at(15), escalate_to: 'requeue', stage: '4b' } }]));
  t('DS-1185 and the next pass makes it', j(pass([r], 17, on).requeued), j(['R']));

  // Rollout: the row off restores the advisory line (the AC5 block above runs with it off).
  const off = handedOff('O');
  pass([off], 0, { handoffRequeue: false });
  const advised = pass([off], 16, { handoffRequeue: false });
  t('DS-1185 with the row off nothing is requeued, and the advisory line is said', j([advised.requeued, advised.lines[0]?.endsWith('requeue it: queue.mjs requeue O')]), j([[], true]));

  // An unset row reads as off, so the first miss goes to the person as it did before the requeue.
  t('#1929 AC3 the row reads on only where it says on', j([undefined, null, '', 'TODO', 'off', 'maybe', 'on', '`On`'].map(handoffRequeueOn)), j([false, false, false, false, false, false, true, true]));
  const u = handedOff('U');
  pass([u], 0, { handoffRequeue: handoffRequeueOn(undefined) });
  const unset = pass([u], 16, { handoffRequeue: handoffRequeueOn(undefined) });
  t('#1929 AC3 with the row unset nothing is requeued, and the advisory line is said', j([unset.requeued, unset.lines[0]?.endsWith('requeue it: queue.mjs requeue U')]), j([[], true]));
}

// A handoff full slots hold waits for a slot, naming the holders, with no deadline until one frees.
{
  const full = { slotHeld: { H: ['A-1', 'A-2'] } };
  const SLOT = 'H: waiting for a slot (held by A-1, A-2) — its Stage 4b session starts once one frees, and its 15-minute deadline runs from then';
  const h = handedOff('H');
  pass([h], 0, full);
  const held = pass([h], 26, full);
  t('issue-1491 AC1 26 minutes after its handoff with every slot held, it waits for a slot, naming the holders, and is not past its deadline',
    j([held.waits, held.lines]), j([[SLOT], []]));
  t('issue-1491 AC1 its wait records the holders and no deadline, and stays open while held', j(h.waits), j({ handoff: { since: at(0), escalate_to: 'requeue', stage: '4b', held_by: ['A-1', 'A-2'] } }));
  const freed = pass([h], 30);
  t('issue-1491 AC2 once a slot frees, its clock starts then, unescalated', j([h.waits, freed.lines, freed.waits]),
    j([{ handoff: { since: at(30), deadline: at(45), escalate_to: 'requeue', stage: '4b' } }, [], []]));
  t('issue-1491 AC2 within 15 minutes of the slot freeing nothing is escalated', pass([h], 44).lines.length, 0);
  t('issue-1491 AC3 past its deadline with a slot free, it is past its deadline as before', pass([h], 46).lines[0]?.startsWith('H: HANDOFF NOT STARTED — its Stage 4b session has not started 16 minutes after its handoff'), true);

  const e = handedOff('E');
  pass([e], 0);
  pass([e], 16);
  const now = pass([e], 20, { slotHeld: { E: ['A-1'] } });
  t('issue-1491 an escalated handoff later held by full slots waits for a slot instead, and leaves WAITING ON YOU', j([now.lines.length, now.waits.length, e.waits.handoff.escalated ?? null]), j([0, 1, null]));
  const late = handedOff('L');
  pass([late], 0);
  t('issue-1491 AC3 a handoff with no slot hold is past its deadline as today', pass([late], 26).lines.length, 1);
}

// #1515: a handoff a running ticket's files hold back waits on that collision, naming the file and the
// ticket, with no deadline until the file frees.
{
  const clash = { collisionHeld: { C: [{ file: 'desk/bin/logins.mjs', with: ['issue-1423'] }] } };
  const LINE = 'C: held by collision on desk/bin/logins.mjs with issue-1423 — its Stage 4b session starts once that ticket stops running, and its 15-minute deadline runs from then';
  const c = handedOff('C');
  pass([c], 0, clash);
  const held = pass([c], 106, clash);
  t('#1515 AC4 106 minutes after its handoff with a running ticket holding its file, it names the collision and is not past its deadline',
    j([held.waits, held.lines]), j([[LINE], []]));
  t('#1515 AC4 its wait records the collision and no deadline', j(c.waits),
    j({ handoff: { since: at(0), escalate_to: 'requeue', stage: '4b', collision: [{ file: 'desk/bin/logins.mjs', with: ['issue-1423'] }] } }));
  const freed = pass([c], 110);
  t('#1515 once the file frees, its clock starts then, unescalated', j([c.waits, freed.lines]),
    j([{ handoff: { since: at(110), deadline: at(125), escalate_to: 'requeue', stage: '4b' } }, []]));
  const e = handedOff('E2');
  pass([e], 0);
  pass([e], 16);
  const now = pass([e], 20, { collisionHeld: { E2: [{ file: 'a.mjs', with: ['X-1'] }] } });
  t('#1515 an escalated handoff later held by a collision says the collision instead, and leaves WAITING ON YOU', j([now.lines.length, now.waits.length, e.waits.handoff.escalated ?? null]), j([0, 1, null]));
}

// DS-902: a running worker's progress (a stage change, commit or push, kept as progress_at by the advance
// step) has a deadline of 45 minutes, 90 at Stage 5. DS-1173 AC7: past it, it is a diagnostic line said
// once, never under WAITING ON YOU, and it stops nothing.
{
  const running = (key, fields = {}) => ({ key, state: 'running', stage: '3/9', progress_at: at(0), ...fields });
  const NOT = (key, stage, mins, limit) => `${key}: NOT PROGRESSING — its worker at Stage ${stage} has made no stage change, commit or push for ${mins} minutes, since ${at(0)}, past its ${limit}-minute deadline, though its log may still grow (a hung call heartbeats into it). Desk leaves it running: read its log to see what it is doing`;
  const w = running('W');
  const made = pass([w], 0);
  t('progress made this pass opens no wait', j([w.waits ?? null, made.lines.length]), j([null, 0]));
  pass([w], 5);
  t('the next pass with none opens one from the progress time', j(w.waits), j({ progress: { since: at(0), deadline: at(45), escalate_to: 'log', stage: '3/9', head: null, pushed: null } }));
  t('AC1 short of its deadline, nothing is escalated, however much its log grew', pass([w], 44).waits.length, 0);
  const due = pass([w], 46);
  t('DS-1173 AC7 past it, the worker is said not progressing as a diagnostic line, never to the person', j([due.waits, due.lines]), j([[NOT('W', '3/9', 46, 45)], []]));
  t('AC1 and its escalation is recorded on the wait', w.waits.progress.escalated, at(46));
  t('DS-1173 AC7 and nothing stops the worker', due.actions.some((x) => !['set', 'report'].includes(x.type)), false);
  const again = pass([w], 60);
  t('AC2 still not progressing, it is not escalated again and nothing is written', j([w.waits.progress.escalated, writes(again)]), j([at(46), 0]));
  t('DS-1173 AC7 and its line is said once, not again', j([again.waits, again.lines]), j([[], []]));

  const e = running('E', { stage: '5/9' });
  pass([e], 1);
  const long = pass([e], 60);
  t('AC3 at Stage 5, 60 minutes with no progress escalates nothing', long.lines.length, 0);
  t('AC3 its deadline is 90 minutes', e.waits.progress.deadline, at(90));
  t('and past 90 it is escalated', j(pass([e], 91).waits), j([NOT('E', '5/9', 91, 90)]));

  const s = running('S', { suite_wait_since: T0 + 30 * 60000 });
  pass([s], 1);
  t('AC4 a suite wait under its ceiling pauses the clock: past the progress deadline, nothing is escalated', pass([s], 50).lines.length, 0);
  const c = running('C', { suite_wait_since: T0 + 5 * 60000 });
  pass([c], 1);
  t('AC5 a suite wait past its ceiling is the advance step\'s ceiling report: no second escalation for progress', pass([c], 5 + SUITE_WAIT_CEILING_MS / 60000 + 15).lines.length, 0);
  Object.assign(c, { state: 'parked' });
  t('AC5 and once the ceiling parks it, its progress wait ends', (pass([c], 60), c.waits), null);

  const p = running('P');
  pass([p], 1);
  pass([p], 46);
  Object.assign(p, { progress_at: at(50.5) });
  const pushed = pass([p], 50);
  t('AC6 a push this pass closes the open progress wait, escalated or not', j([p.waits ?? null, pushed.lines.length]), j([null, 0]));
  pass([p], 55);
  t('AC6 and the next pass\'s wait runs from the push, not escalated', j([p.waits.progress.since, p.waits.progress.deadline, p.waits.progress.escalated ?? null]), j([at(50.5), at(95.5), null]));
  t('a running ticket with no progress time has no progress wait', j(waitsOf({ key: 'N', state: 'running' }, at(5))), '{}');

  // The advance step moves progress_at on by a suite wait that ended under its ceiling.
  const m = running('M');
  pass([m], 1);
  Object.assign(m, { progress_at: at(20) });
  pass([m], 50);
  t('a wait not yet escalated follows progress_at moved on by a suite wait: its deadline moves too', j([m.waits.progress.since, m.waits.progress.deadline, m.waits.progress.escalated ?? null]), j([at(20), at(65), null]));
  const q = running('Q');
  pass([q], 1);
  const first = pass([q], 46);
  Object.assign(q, { progress_at: at(20) });
  const later = pass([q], 80);
  t('AC2 an escalated wait whose progress_at a suite wait moved on is not escalated again: it keeps its start and escalation', j([q.waits.progress.since, q.waits.progress.escalated, writes(later)]), j([at(0), at(46), 0]));
  t('AC2 and its line is not said again', j([first.waits.length, later.waits.length]), j([1, 0]));
  // A pass that recorded a push and ended before its sweep: the next pass's sweep reads the push.
  const r = running('R', { progress_sha: { head: HEAD, pushed: null } });
  pass([r], 1);
  pass([r], 46);
  Object.assign(r, { progress_at: at(50.5), progress_sha: { head: HEAD, pushed: HEAD } });
  const after = pass([r], 55);
  t('an escalated wait ends at a push a cut-off pass recorded: the next pass\'s wait runs from it, not escalated, and nothing is said', j([r.waits.progress.since, r.waits.progress.escalated ?? null, after.lines.length]), j([at(50.5), null, 0]));

  const u = running('U');
  pass([u], 1);
  Object.assign(u, { usage_paused: { type: 'five_hour', resets_at: null } });
  const held = pass([u], 120);
  t('a worker held at a usage limit has no progress wait, so nothing is escalated however long the hold', j([u.waits, held.lines.length]), j([null, 0]));
}

// DS-1173: a worker's test runs, from the lock wrapper's run records (test-runs.mjs), each with its deadline.
{
  const running = (key, fields = {}) => ({ key, state: 'running', stage: '4/9', progress_at: at(1000), worktree: `/w/${key}`, ...fields });
  const rec = (id, fields) => ({ id, ticket: 'K', worktree: '/w/K', cls: 'test', cmd: 'bash tests/run.sh', pid: 41, alive: true, ...fields });
  const queued = (id, mins, more = {}) => rec(id, { state: 'queued', queued_at: at(mins), queue_deadline: at(mins + 120), ...more });
  const runningRec = (id, mins, more = {}) => rec(id, { state: 'running', started_at: at(mins), run_deadline: at(mins + 45), ...more });
  const holder = runningRec('9-1', 0, { ticket: 'H', worktree: '/w/H', pid: 9, cls: 'tsc' });

  const k = running('K');
  pass([k], 10, { testRuns: [queued('41-1', 5), holder] });
  t('AC1 a queued run opens a lock wait with its record\'s queue deadline', j(k.waits), j({ lock_wait: { since: at(5), deadline: at(125), escalate_to: 'log', run: '41-1', cls: 'test' } }));
  t('AC1 a run with no ticket is matched by its worktree', Object.keys(waitsOf(running('K'), at(10), null, null, [queued('41-1', 5, { ticket: null, worktree: '/w/K/apps/api' })])).join(), 'lock_wait');
  t('and another ticket\'s run is not this one\'s', Object.keys(waitsOf(running('K'), at(10), null, null, [holder])).join(), '');
  const early = pass([k], 120, { testRuns: [queued('41-1', 5), holder] });
  t('AC4 inside its queue deadline nothing is said', j([early.waits, early.stalled, early.lines]), j([[], [], []]));
  const over = pass([k], 130, { testRuns: [queued('41-1', 5), holder] });
  t('AC4 past it, one lock-wait overrun line names the ticket and the run holding the lock', j(over.waits),
    j([`K: LOCK WAIT OVERRUN — its test run has waited 125 minutes for its lock, since ${at(5)}, past its 120-minute queue deadline, held by H (tsc, pid 9). Desk leaves it waiting`]));
  t('AC4 the worker is not stopped, nothing goes to the person, and its lock wait stays open', j([over.actions.some((x) => !['set', 'report'].includes(x.type)), over.lines, k.waits.lock_wait.escalated]), j([false, [], at(130)]));
  t('AC4 and the line is said once', pass([k], 140, { testRuns: [queued('41-1', 5), holder] }).waits.length, 0);
  const lightWait = (holderPool) => waitsOf(running('K'), at(10), null, null, [queued('41-1', 5, { cls: 'light', pool: 'light' }),
    runningRec('8-1', 0, { ticket: 'E', worktree: '/w/E', pid: 8, cls: 'light', pool: holderPool })]).lock_wait.holders;
  t('AC4 a run in another pool of its class (the express lane, a job token) is not named as holding its lock', j([lightWait('light'), lightWait('express'), lightWait('job')]), j([['E (light, pid 8)'], [], []]));
  t('AC4 with no run record holding the lock, the line says so', /held by no run with a run record/.test(pass([running('L')], 130, { testRuns: [queued('5-1', 5, { ticket: 'L' })] }).waits[0]), true);

  const granted = pass([k], 141, { testRuns: [runningRec('41-1', 141), holder] });
  t('AC2 granted, the run is running with its running deadline, and the lock wait ends', j([k.waits, granted.waits]),
    j([{ test_run: { since: at(141), deadline: at(186), escalate_to: 'log', run: '41-1', cls: 'test' } }, []]));
  t('AC2 a running run inside its deadline is not marked overrun', k.waits.test_run.escalated ?? null, null);
  const hung = pass([k], 187, { testRuns: [runningRec('41-1', 141), holder] });
  t('AC5 past its running deadline, one test overrun line', j(hung.stalled),
    j([`K: TEST OVERRUN — its test run (bash tests/run.sh) has run 46 minutes, since ${at(141)}, past its 45-minute running deadline, so it is marked overrun for the restart check. Desk leaves it running`]));
  t('AC5 and its stored wait is marked overrun for the restart check, and the worker is not stopped', j([k.waits.test_run.escalated, hung.actions.some((x) => !['set', 'report'].includes(x.type))]), j([at(187), false]));
  t('AC5 said once', pass([k], 200, { testRuns: [runningRec('41-1', 141), holder] }).stalled.length, 0);
  const ended = pass([k], 201, { testRuns: [holder] });
  t('AC3 a run closed by its wrapper leaves no wait and nothing to say', j([k.waits, ended.waits, ended.closed]), j([null, [], []]));

  const v = running('V');
  const gone = runningRec('77-1', 10, { ticket: 'V', worktree: '/w/V', pid: 77, alive: false });
  const orphan = pass([v], 20, { testRuns: [gone] });
  t('AC6 a record whose process has gone with no close is closed as orphaned, and said once it is', j([orphan.closed, orphan.waits]),
    j([['77-1'], [`V: ORPHANED TEST RUN — its test run (pid 77), running since ${at(10)}, ended with no close: its process has gone, so its record is closed as orphaned`]]));
  t('AC6 and it opens no wait', v.waits ?? null, null);
  t('AC6 one closed meanwhile by its own process is said nowhere', pass([running('V2')], 20, { testRuns: [{ ...gone, ticket: 'V2' }], noClose: true }).waits.length, 0);
  t('AC6 a dry run says it and closes nothing', /\(dry run: not closed\)$/.test(pass([running('V3')], 20, { dry: true, testRuns: [{ ...gone, ticket: 'V3' }] }).waits[0]), true);
  t('a ticket not running has no test-run wait', j(waitsOf({ key: 'K', state: 'parked' }, at(10), null, null, [queued('41-1', 5)])), '{}');
}

// With §3b "Progress clock pauses for test runs" on, the worker's own run, queued or running inside
// its deadline, pauses the progress clock; at shadow each flag the pause would have spared is logged.
{
  const running = (key, fields = {}) => ({ key, state: 'running', stage: '4/9', progress_at: at(0), worktree: `/w/${key}`, ...fields });
  const rec = (key, id, fields) => ({ id, ticket: key, worktree: `/w/${key}`, cls: 'test', cmd: 'bash tests/run.sh', pid: 41, alive: true, ...fields });
  const queued = (key, id, mins) => rec(key, id, { state: 'queued', queued_at: at(mins), queue_deadline: at(mins + 120) });
  const runningRec = (key, id, mins, more = {}) => rec(key, id, { state: 'running', started_at: at(mins), run_deadline: at(mins + 45), ...more });
  const notSaid = (p) => p.waits.filter((l) => l.includes('NOT PROGRESSING')).length;
  // One run: queued at 10, running from 15 (deadline 60), closed by 50.
  const runFor = (key, mins) => (mins < 10 ? [] : mins < 15 ? [queued(key, '1', 10)] : mins < 50 ? [runningRec(key, '1', 15)] : []);
  const walk = (k, upTo, opts) => { const out = {}; for (const m of [5, 10, 15, 30, 46, 50, 84, 86].filter((x) => x <= upTo)) out[m] = pass([k], m, { testRuns: runFor(k.key, m), ...opts }); return out; };

  const a = running('A');
  const on = walk(a, 46, { runAware: 'on' });
  t('AC3 a run inside its deadline pauses the clock: past 45 minutes with no progress, nothing is said', j([notSaid(on[46]), a.waits.progress.escalated ?? null, a.run_pause.since]), j([0, null, at(10)]));
  pass([a], 50, { testRuns: [], runAware: 'on' });
  t('once the run closes, progress_at moves on by the paused span and the pause is cleared', j([a.progress_at, a.run_pause, a.waits.progress.deadline]), j([at(40), null, at(85)]));
  t('and past the moved deadline it is said', j([notSaid(pass([a], 84, { runAware: 'on' })), notSaid(pass([a], 86, { runAware: 'on' }))]), j([0, 1]));

  // A run held from 5 to its deadline at 65: 60 minutes, over the 45-minute suite hold at Stage 4.
  const h = running('H');
  const hung = runningRec('H', '1', 5, { run_deadline: at(65) });
  pass([h], 5, { testRuns: [hung], runAware: 'on' });
  t('the pause holds while its run is inside its deadline', notSaid(pass([h], 46, { testRuns: [hung], runAware: 'on' })), 0);
  const over = pass([h], 66, { testRuns: [hung], runAware: 'on' });
  t('AC3 a run past its deadline resumes the clock: its overrun is said and the pause closes at the run\'s deadline, capped at the suite hold (60 minutes held, 45 paused)',
    j([over.stalled.length, h.run_pause, h.progress_at]), j([1, null, at(45)]));
  t('AC3 and the hung run, still alive, pauses nothing more: past the moved deadline it is said not progressing',
    j([notSaid(pass([h], 91, { testRuns: [hung], runAware: 'on' })), h.run_pause]), j([1, null]));

  const o = running('O');
  pass([o], 5, { testRuns: [runningRec('O', '1', 5)], runAware: 'on' });
  const gone = pass([o], 20, { testRuns: [runningRec('O', '1', 5, { alive: false })], runAware: 'on' });
  t('AC3 an orphaned run record resumes the clock: closed as orphaned, the pause ends at the pass that finds it gone',
    j([gone.closed, o.run_pause, o.progress_at]), j([['1'], null, at(15)]));
  t('AC3 and the clock runs from there', j([notSaid(pass([o], 59, { runAware: 'on' })), notSaid(pass([o], 61, { runAware: 'on' }))]), j([0, 1]));

  const u = running('U', { usage_paused: { type: 'five_hour', resets_at: null } });
  const paused = pass([u], 120, { testRuns: [queued('U', '1', 100)], runAware: 'on' });
  t('AC3 a usage pause still opens no progress wait, and no run pause, with a run held', j([u.waits?.progress ?? null, u.run_pause ?? null, notSaid(paused)]), j([null, null, 0]));

  for (const mode of [undefined, 'off']) {
    const f = running('F');
    const off = walk(f, 46, { runAware: mode });
    t(`AC4 with the row ${mode ?? 'unset'}, a run held changes nothing: said at 46 as before, no run pause kept`, j([notSaid(off[46]), f.run_pause ?? null, f.progress_at, off[46].spared]), j([1, null, at(0), []]));
  }

  const s = running('S');
  const sh = walk(s, 86, { runAware: 'shadow' });
  t('AC3 at shadow the flag is still said, and the pause it would have spared is one spared line keyed on ticket and escalated',
    j([notSaid(sh[46]), s.progress_at, sh[46].spared]), j([1, at(0), [{ at: at(46), key: 'S', mode: 'shadow', kind: 'spared', stage: '4/9', since: at(0), escalated: at(46), held: true, paused_mins: 36 }]]));
  t('at shadow the closed hold is banked, not moved onto progress_at', j([s.run_pause, s.progress_at]), j([{ from: at(0), mark: { stage: '4/9', head: null, pushed: null }, since: null, until: null, runs: [], ms: 40 * 60000 }, at(0)]));
  t('at shadow, once the clock at on would have said it too, one unspared line', j([sh[84].spared, sh[86].spared.map((e) => [e.kind, e.escalated, e.paused_mins])]), j([[], [['unspared', at(46), 40]]]));
  t('and nothing more after it', pass([s], 100, { runAware: 'shadow' }).spared.length, 0);
  const w = running('W');
  walk(w, 50, { runAware: 'shadow' });
  w.suite_wait_since = Date.parse(at(60));
  t('at shadow a suite wait that would hold the clock at on logs no unspared line while it holds', j(pass([w], 86, { runAware: 'shadow' }).spared), j([]));
  t('and past its hold, once the clock at on would say it, one unspared line', j(pass([w], 131, { runAware: 'shadow' }).spared.map((e) => e.kind)), j(['unspared']));
  // A run hold, then a suite wait the advance step holds, then its end moving progress_at on: the banked
  // span is kept, as the clock at on already has it in progress_at; real progress clears it.
  const b = running('B', { progress_sha: { head: HEAD, pushed: null } });
  pass([b], 10, { testRuns: [runningRec('B', '1', 10)], runAware: 'shadow' });
  b.suite_wait_since = Date.parse(at(20));
  pass([b], 20, { testRuns: [runningRec('B', '1', 10)], runAware: 'shadow' });
  t('at shadow a suite wait starting closes the run hold into the bank', j([b.run_pause.ms, b.run_pause.since]), j([10 * 60000, null]));
  b.suite_wait_since = null;
  b.progress_at = at(25);
  pass([b], 30, { runAware: 'shadow' });
  t('at shadow the suite wait\'s end moving progress_at on keeps the banked span, counted from the new progress_at', j([b.run_pause?.ms ?? null, b.run_pause?.from ?? null]), j([10 * 60000, at(25)]));
  b.progress_sha = { head: 'c'.repeat(40), pushed: null };
  b.progress_at = at(35);
  pass([b], 40, { runAware: 'shadow' });
  t('and a new head clears it', b.run_pause ?? null, null);

  // A run whose deadline passes, then a later run found before any pass saw none: the gap between them
  // is not paused.
  const g = running('G');
  pass([g], 10, { testRuns: [runningRec('G', '1', 5, { run_deadline: at(30) })], runAware: 'on' });
  pass([g], 40, { testRuns: [runningRec('G', '2', 36)], runAware: 'on' });
  t('AC3 a later run found past the last run\'s deadline closes that hold at its deadline and opens its own from this pass',
    j([g.progress_at, g.run_pause.since, g.run_pause.until]), j([at(20), at(40), at(81)]));
  pass([g], 45, { runAware: 'on' });
  t('AC3 and the second hold adds only its own span', j([g.progress_at, g.run_pause]), j([at(25), null]));

  // Two runs hold it: X, with the later deadline (65), closes at 25 between passes; A overruns its deadline
  // at 30; C starts at 35. The hold ended at 30, when the last of its runs did, though X's deadline is later.
  const twoRuns = (key, cStart) => {
    const k = running(key);
    pass([k], 10, { testRuns: [runningRec(key, 'A', 5, { run_deadline: at(30) }), runningRec(key, 'X', 8, { run_deadline: at(65) })], runAware: 'on' });
    pass([k], 40, { testRuns: [runningRec(key, 'A', 5, { run_deadline: at(30) }), runningRec(key, 'C', cStart)],
      closedRuns: [runningRec(key, 'X', 8, { run_deadline: at(65), state: 'closed', closed_at: at(25) })], runAware: 'on' });
    return k;
  };
  const k1 = twoRuns('K1', 35);
  t('AC3 two runs: one closing early, the other overrunning, then a third starting after both ended: the hold closes when the last ended, the gap earns no pause',
    j([k1.progress_at, k1.run_pause.since, k1.run_pause.runs]), j([at(20), at(40), ['C']]));
  const k2 = twoRuns('K2', 28);
  t('AC3 and a third run that began before the last of them ended joins the hold, unclosed',
    j([k2.progress_at, k2.run_pause.since, k2.run_pause.runs]), j([at(0), at(10), ['C']]));

  // One run queued at 10 with a 10-minute queue deadline, granted at 18 with its run deadline at 63: the
  // same run, so one hold.
  const q = running('Q');
  pass([q], 10, { testRuns: [rec('Q', '1', { state: 'queued', queued_at: at(10), queue_deadline: at(20) })], runAware: 'on' });
  pass([q], 25, { testRuns: [rec('Q', '1', { state: 'running', queued_at: at(10), queue_deadline: at(20), started_at: at(18), run_deadline: at(63) })], runAware: 'on' });
  t('AC3 a queued run granted after its queue deadline as last read keeps the hold open: its run deadline is read now',
    j([q.progress_at, q.run_pause.since, q.run_pause.until]), j([at(0), at(10), at(63)]));
  // Queued at 10 with its queue deadline at 130, granted at 15 with its run deadline at 40, overrunning it:
  // the hold ends at 40, not at the queue deadline it was last read with.
  const r2 = running('R2');
  pass([r2], 10, { testRuns: [rec('R2', '1', { state: 'queued', queued_at: at(10), queue_deadline: at(130) })], runAware: 'on' });
  pass([r2], 50, { testRuns: [rec('R2', '1', { state: 'running', queued_at: at(10), queue_deadline: at(130), started_at: at(15), run_deadline: at(40) })], runAware: 'on' });
  t('AC3 a run that moved from queued to running and overran closes the hold at its run deadline',
    j([r2.progress_at, r2.run_pause]), j([at(30), null]));

  const n = running('N');
  t('at shadow a flag with no run held logs nothing', j([notSaid(pass([n], 5, { runAware: 'shadow' })), pass([n], 46, { runAware: 'shadow' }).spared]), j([0, []]));
}

// DS-1105: a hung worker (nothing but waiting written, output_at, and no progress for twice its progress
// deadline, with no test run inside its deadline) is restarted once per head at stall-restart on, and only
// said at shadow.
{
  const OTHER = 'b'.repeat(40);
  const running = (key, fields = {}) => ({ key, state: 'running', stage: '3/9', session_id: `sid-${key}`, progress_at: at(0), output_at: at(0), worktree: `/w/${key}`,
    progress_sha: { head: HEAD, pushed: null }, ...fields });
  const rec = (key, fields) => ({ id: `${key}-1`, ticket: key, worktree: `/w/${key}`, cls: 'test', cmd: 'bash tests/run.sh', pid: 41, alive: true, ...fields });
  // Passes every 5 minutes from `from` to `to`, as the pass runs, with the same options: -> the last.
  const passes = (tickets, from, to, opts) => { let last = null; for (let m = from; m <= to; m += 5) last = pass(tickets, m, opts); return last; };
  const all = (tickets, from, to, opts) => { const out = []; for (let m = from; m <= to; m += 5) out.push(pass(tickets, m, opts)); return out; };

  t('the restart reads twice the progress deadline', STALL_RESTART_FACTOR, 2);

  // AC1: at shadow, one would-restart line, and the worker is left running.
  const a = running('A');
  const runs = all([a], 5, 120, { stallRestart: 'shadow' });
  const said = runs.flatMap((r) => r.stalled);
  t('AC1 at shadow, one would-restart line once past twice the deadline',
    j(said), j([`A: WOULD RESTART — stall-restart (shadow): its worker at Stage 3/9 has written nothing but waiting, and made no stage change, commit or push, for 90 minutes, since ${at(0)}, past 2 times its 45-minute progress deadline, with no test run inside its deadline. Desk leaves it running; at on it would be stopped and requeued to start again at Stage 3, once at head ${HEAD.slice(0, 9)}`]));
  t('AC1 not before twice the deadline', runs.findIndex((r) => r.stalled.length), (90 - 5) / 5);
  t('AC1 and it is left running: no restart, its state unchanged', j([runs.flatMap((r) => r.restarted).length, a.state, a.stall_restarts ?? null]), j([0, 'running', null]));
  t('AC1 one would-restart entry in the log, naming its session and head', j(runs.flatMap((r) => r.logged).map((e) => [e.kind, e.mode, e.session, e.head, e.quiet_since])),
    j([['would-restart', 'shadow', 'sid-A', HEAD, at(0)]]));
  t('AC1 nothing goes to the person', runs.flatMap((r) => r.lines).length, 0);
  // Real output ends the hang; silent again for twice the deadline, it is a second hang, said again.
  a.output_at = at(125);
  const later = all([a], 125, 215, { stallRestart: 'shadow' });
  t('AC1 a second hang in the same wait, after real output, is said and logged again',
    j([later.findIndex((r) => r.stalled.length), later.flatMap((r) => r.stalled).length, later.flatMap((r) => r.logged).map((e) => e.quiet_since)]), j([(215 - 125) / 5, 1, [at(125)]]));

  // AC2: at on, the worker is stopped, requeued from its last stage, and the digest's line names it.
  const b = running('B');
  const on = all([b], 5, 95, { stallRestart: 'on' });
  const made = on.flatMap((r) => r.restarted);
  t('AC2 at on, one restart once past twice the deadline', j([made.length, made[0]?.sid]), j([1, 'sid-B']));
  t('AC2 its park is a wedged one', /^wedged — its worker at Stage 3\/9 has written nothing but waiting/.test(made[0]?.question), true);
  t('AC2 its last round is its stage, so the requeue resumes there', j([b.last_round?.stage, b.last_round?.at]), j(['3/9', at(90)]));
  t('AC2 its restart is kept against its head', j(b.stall_restarts), j({ [HEAD]: at(90) }));
  t('AC2 its line names it', j(on.flatMap((r) => r.recovered)), j([made[0]?.line]));
  t('AC2 the line says stopped and requeued, once at its head', /^B: restarted — .*: stopped \(session sid-B\) and requeued to start again at Stage 3, once at head a{9} \(stall-restart\)$/.test(made[0]?.line), true);
  const early = passes([running('B1', { stage: '2/9' })], 5, 90, { stallRestart: 'on' }).restarted[0];
  t('AC2 one hung before Stage 3 says it starts again at Stage 0, where its requeue resumes', [early?.line, early?.question].every((x) => /requeued to start again at Stage 0[,.]/.test(x)), true);
  t('AC2 the entry it logs is a restart', made[0]?.entry.kind, 'restart');
  t('AC2 a dry run says it and restarts nothing', /\(dry run: not restarted\)$/.test(passes([running('B2')], 5, 90, { stallRestart: 'on', dry: true }).recovered[0]), true);

  // AC3: a queued or running test run inside its deadline holds it.
  const c = running('C');
  const queuedIn = rec('C', { state: 'queued', queued_at: at(30), queue_deadline: at(150) });
  const held = all([c], 5, 140, { stallRestart: 'on', testRuns: [queuedIn] });
  t('AC3 a queued run inside its queue deadline: not stopped and no would-restart line', j([held.flatMap((r) => r.restarted).length, held.flatMap((r) => r.stalled), held.flatMap((r) => r.logged)]), j([0, [], []]));
  const d = running('D');
  const runningIn = rec('D', { state: 'running', started_at: at(60), run_deadline: at(105) });
  const busy = all([d], 5, 100, { stallRestart: 'shadow', testRuns: [runningIn] });
  t('AC3 a running run inside its running deadline: no would-restart line', j(busy.flatMap((r) => r.stalled)), '[]');
  t('AC3 a run past its deadline no longer holds it', pass([d], 105, { stallRestart: 'shadow', testRuns: [runningIn] }).stalled.some((l) => /WOULD RESTART/.test(l)), true);
  const s = running('S', { suite_wait_since: T0 + 60 * 60000 });
  t('AC3 a suite wait the advance step holds holds it too', passes([s], 5, 100, { stallRestart: 'on' }).restarted.length + (s.stall_restarts ? 1 : 0), 0);

  // AC4: restarted once at its head, hung again there: handed on with its restart history, not restarted.
  const e = running('E', { stall_restarts: { [HEAD]: at(-200) } });
  const again = all([e], 5, 100, { stallRestart: 'on' });
  t('AC4 not restarted twice at one head', again.flatMap((r) => r.restarted).length, 0);
  const asked = again.flatMap((r) => r.lines);
  t('AC4 its NOT PROGRESSING line goes to the person, naming the earlier restart',
    /^E: NOT PROGRESSING — its worker at Stage 3\/9 .* and desk already restarted it once at head a{9}, at .*\(stall-restart\): it is not restarted twice at one head\./.test(asked[0]) && asked[0].includes(at(-200)), true);
  t('AC4 said while the wait stays open, as one decider item', j([asked.length, new Set(asked.flatMap((l) => ids([l]))).size]), j([3, 1]));
  t('AC4 logged once as held', j(again.flatMap((r) => r.logged).map((x) => x.kind)), j(['held']));
  const f = running('F', { stall_restarts: { [OTHER]: at(-200) } });
  t('AC4 a restart at another head does not hold it: a new head is restarted once', passes([f], 5, 90, { stallRestart: 'on' }).restarted.length, 1);
  t('AC4 and both heads are kept', j(Object.keys(f.stall_restarts).sort()), j([HEAD, OTHER].sort()));

  // AC5: real output with no progress is never restarted.
  const g = running('G');
  const out = [];
  for (let m = 5; m <= 240; m += 5) { g.output_at = at(m - 1); out.push(pass([g], m, { stallRestart: 'on' })); }
  t('AC5 real output but no stage or commit progress: never restarted, no would-restart line', j([out.flatMap((r) => r.restarted).length, out.flatMap((r) => r.stalled).filter((l) => /RESTART/.test(l))]), j([0, []]));
  t('AC5 though it is still said NOT PROGRESSING once, as before', out.flatMap((r) => r.waits).filter((l) => /NOT PROGRESSING/.test(l)).length, 1);

  // A pass whose session registry did not read holds the check: its output clock may be stale.
  const u = running('U');
  const unread = all([u], 5, 120, { stallRestart: 'on', registryRead: false });
  t('with the registry unread nothing is said, logged or restarted', j([unread.flatMap((r) => r.stalled), unread.flatMap((r) => r.logged), unread.flatMap((r) => r.restarted), u.stall_restarts ?? null]), j([[], [], [], null]));
  t('and the next pass that reads it restarts it', pass([u], 125, { stallRestart: 'on' }).restarted.length, 1);

  // Off reads nothing.
  const o = running('O');
  const off = all([o], 5, 120, { stallRestart: 'off' });
  t('at off nothing is said, logged or restarted', j([off.flatMap((r) => r.stalled), off.flatMap((r) => r.logged), off.flatMap((r) => r.restarted)]), j([[], [], []]));
  t('hungFor at Stage 5 waits twice its 90-minute deadline', j([hungFor(running('H5', { stage: '5/9' }), { progress: {} }, at(179)), hungFor(running('H5', { stage: '5/9' }), { progress: {} }, at(180))?.limit]), j([null, 180]));
}

// Two waits on two tickets in one pass, a dry run, and the decision starts no process and writes nothing.
{
  const a = ready('A', 'UNKNOWN', { waits: { mergeability: { since: at(0), deadline: at(2 * LIMIT), escalate_to: 'person', pr: 801 } } });
  const h = handedOff('H', { waits: { handoff: { since: at(0), deadline: at(15), escalate_to: 'requeue', stage: '4b' } } });
  const dry = pass([a, h], 2 * LIMIT + 1, { dry: true });
  t('a dry run says each escalation', dry.lines.length, 2);
  t('and records none', j(dry.actions.filter((x) => x.type === 'set')), '[]');
  const r = withNoIo(() => decideDeadlines({ tickets: { A: a, H: h }, at: at(2 * LIMIT + 1), dry: false }));
  t('the decision starts no process and writes nothing', j([r.threw, r.calls]), j([null, []]));
  t('it sets each ticket\'s waits and says each escalation', j(r.out.map((x) => `${x.type} ${x.key}`)), j(['report A', 'set A', 'report H', 'set H']));
  t('DS-1861 AC2 no merge answer is a step on the ticket\'s PR, its assignee\'s to take; a handoff not started is the person\'s own queue\'s', j(r.out.filter((x) => x.type === 'report').map((x) => [x.key, x.cause, x.whose === true])), j([['A', 'step', true], ['H', 'step', false]]));
  t('a wait kept on another stage is a new one', nextWaits(handedOff('H', { handoff_stage: 7, waits: h.waits }), at(31)).waits.handoff.since, at(31));
}

// DS-903 AC3: the batch's red base escalates once past its 60-minute deadline, saying how long it lasted.
{
  const rec = { branch: 'main', check: 'tests', since: at(0), deadline: at(60), merges: [{ pr: 802, ticket: 'T-2' }] };
  t('AC3 the red base\'s deadline is 60 minutes', BASE_RED_MS, 60 * 60000);
  const before = baseRedWait(rec, at(59));
  t('AC3 before its deadline it is not escalated', j([before.rec.escalated ?? null, before.line]), j([null, null]));
  const due = baseRedWait(rec, at(61));
  t('AC3 past it, it is escalated, the line saying how long', j([due.rec.escalated, /^main: RED BASE — it has been red for 61 minutes, since .*, past its 60-minute deadline: tests still fails there.*#802 \(T-2\)$/.test(due.line)]), j([at(61), true]));
  const next = baseRedWait(due.rec, at(70));
  t('AC3 once only: a later pass keeps when it was escalated', next.rec.escalated, at(61));
  t('AC3 and the decider reads both passes\' lines as one item', new Set([...ids([due.line]), ...ids([next.line])]).size, 1);
}

// DS-904 AC3: the batch's platform outage escalates once past its 2-hour deadline, saying how long it lasted.
{
  const rec = { check: '"Deploy preview"', since: at(0), deadline: at(120) };
  t('AC3 the outage\'s deadline is 2 hours', OUTAGE_MS, 120 * 60000);
  const before = outageWait(rec, at(119), 'main');
  t('AC3 before its deadline it is not escalated', j([before.rec.escalated ?? null, before.line]), j([null, null]));
  const due = outageWait(rec, at(121), 'main');
  t('AC3 past it, it is escalated, the line saying how long', j([due.rec.escalated, /^main: PLATFORM OUTAGE — "Deploy preview" has been red on every open PR with a run of it for 121 minutes, since .*, past its 120-minute deadline: /.test(due.line)]), j([at(121), true]));
  const next = outageWait(due.rec, at(150), 'main');
  t('AC3 once only: a later pass keeps when it was escalated', next.rec.escalated, at(121));
  t('AC3 and the decider reads both passes\' lines as one item', new Set([...ids([due.line]), ...ids([next.line])]).size, 1);
  t('AC3 a held check with an Actions run: the pass keeps re-running it', due.line.includes('the pass keeps re-running it'), true);
  const ungranted = outageWait(rec, at(121), 'main', { ungranted: 'config §3 standing-ci-rerun is "no"' }).line;
  t('DS-2013 AC6 with re-runs not granted it names the row, and never says the pass keeps re-running it',
    j([ungranted.includes('the pass re-runs nothing while config §3 standing-ci-rerun is "no"'), ungranted.includes('keeps re-running')]), j([true, false]));
  const status = outageWait(rec, at(121), 'main', { runnable: false }).line;
  t('AC3 a platform status with no Actions run is never said to be re-run: redeploy or push instead',
    j([status.includes('re-running'), status.includes('no Actions run reports it, so nothing desk re-runs turns it green'), status.includes('redeploy there or push to the PRs')]), j([false, true, true]));
}

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
