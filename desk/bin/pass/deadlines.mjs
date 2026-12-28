// The "deadlines" step of a pass, as a decision: every wait a ticket is in carries when it started, its
// deadline and where it escalates to, and one sweep a pass escalates a wait past its deadline once.
//
// The waits a ticket is in are kept on it as `waits`, { <on>: { since, deadline, escalate_to, ... } },
// or null once none is open: `escalated` records when the sweep escalated it, so a wait is escalated
// once until it ends and a new one starts. With the ledger lever on, a wait starting, escalated or
// ending is a waiting or waited event in the ticket ledger (queue-ledger.mjs). An escalated wait's line
// stays under WAITING ON YOU while the wait is open, as every line there does: the decider keys it on
// its ticket, class and PR (decider.mjs waitKey), so it is one item however many passes list it, and a
// pass that lists it no more lets the supervisor drop it as settled.
//
// The waits (WAITS):
//   mergeability  a done ticket's open PR whose mergeability GitHub reads UNKNOWN, kept per PR. Desk
//                 already acts on it: undraft.mjs for a draft, merge-driver.sh for a ready PR, each
//                 updating its branch once past UNKNOWN_LIMIT_MS and making it the person's past the
//                 limit again. The wait takes its start from the draft's undraft record where that
//                 record keeps this spell (unknownSpell), else this pass, and is escalated when its
//                 owner makes it the person's: a draft's undraft call, said by the undraft step as its
//                 DRAFT line, or a ready PR's `merge ref:` note, said here. Past its deadline with
//                 neither owner on it (no undraft record keeps the spell, or no merge driver runs), it
//                 is said here. It ends once GitHub answers or the PR closes. A wait about to be said,
//                 or said already, is read again from GitHub first (`mergeAnswers`, mergeRecheck): a
//                 PR GitHub now reads MERGEABLE or CONFLICTING (or DIRTY) ends it, unsaid, as the
//                 pass's own read of the PR can be an UNKNOWN GitHub has answered since.
//   handoff       a ticket handed off between sessions whose next session has not started: it starts
//                 at the pass that first sees the handoff pending, and ends once the session starts.
//                 While every slot it could use is held (`held_by`, the tickets holding them) it has no
//                 deadline and is said as waiting for a slot, not to the person; its clock starts at the
//                 first pass that finds a slot free. While a running ticket's files hold it back
//                 (`collision`, [{ file, with }]) it is likewise said as held by that collision, with no
//                 deadline, its clock starting at the first pass that finds the file free. Past its
//                 deadline with config §3b "Requeue an unstarted handoff" on and no memory, usage, lock or
//                 maintenance hold open (`hold`), it is requeued once from its handoff stage (`requeued`,
//                 with a fresh deadline from then), and a second miss is escalated to the person; one a
//                 hold keeps waits for it to lift. With the row off it is escalated with the requeue to run.
//   progress     a running worker's time since its last progress: a stage change, a new commit on its
//                 worktree's HEAD or a push to its branch (progress_at, which the advance step keeps).
//                 Log growth is not progress: a hung call's heartbeat grows the log. Progress closes the
//                 wait, and the next pass with none opens a new one from it. While the advance step holds a suite wait (suite_wait_since) the wait
//                 is that step's: under SUITE_WAIT_CEILING_MS its clock is paused (the advance step moves
//                 progress_at on by the wait once it ends), and past it the ceiling's own report is made, or,
//                 for a wait still held past suiteHoldMs, the clock runs again with the hold added to its deadline.
//                 With config §3b "Progress clock pauses for test runs" (`progress-run-aware`) on, a live run
//                 of its own queued inside its queue deadline or running inside its run deadline pauses it the
//                 same way (runPause, kept on the ticket as `run_pause`, with the ids of the runs holding it): once
//                 none holds it, progress_at moves on by the paused span, to when the last of them closed or
//                 reached its deadline, capped at suiteHoldMs; a run that began before then joins the hold. At shadow nothing changes, and each NOT
//                 PROGRESSING line the rule would have spared is a `spared` line in progress-run-aware.jsonl
//                 (an `unspared` one once the rule would have said it after all). Past its deadline it is a diagnostic, said once: it never stops the worker or moves
//                 another wait's deadline. Only the restart check below, at twice it, may stop one.
//   lock_wait    a running worker's test run queued for its lock (its run record, test-runs.mjs), with
//                 the queue deadline the record holds. Past it, one line names the ticket and the runs
//                 holding the lock; the worker is left waiting.
//   test_run     a running worker's test run that runs, with the running deadline its record holds. Past
//                 it, one line says so, and the wait stays escalated: the mark a restart check reads to
//                 stop counting the worker as live. Nothing here stops it.
//   A run record whose process has gone with no close is closed as orphaned, and said once.
//
// The restart check (config §3b "Restart a hung worker", `stall-restart`: off, shadow or on; unset is
// shadow), read on a running worker's open progress wait: a worker that has written nothing but waiting
// (output_at, which the advance step keeps) and made no progress for STALL_RESTART_FACTOR times its
// progress deadline, with no lock wait or test run inside its deadline and no suite wait the advance
// step holds, reads as hung. At shadow one would-restart line is said, once per hang, and it is left
// running; at on it is restarted (`restart`): stopped, parked as wedged with its stage as its last
// round, and requeued, so its next session resumes there (from Stage 3 on; before it, Stage 0), once
// per head commit (`stall_restarts`, { <head>: when }). Hung again at a head it was restarted at, it is
// not restarted twice: its NOT PROGRESSING line goes to the person, naming the restart, while the wait
// stays open. A pass whose session registry did not read checks none. Each step is a line in the state
// directory's stall-restart.jsonl (`restart-log`), to read against its session log.
//
// The snapshot: { tickets (the queue's, as the pass read them for this step), at (the pass's time, ISO),
// dry, slotHeld ({ <key>: [the tickets holding the slots] } for each pending handoff the spawn loop
// left for want of a slot), collisionHeld ({ <key>: [{ file, with }] } for each pending handoff a
// running ticket's files hold back), handoffRequeue (config §3b "Requeue an unstarted handoff" on; unset
// is off), stallRestart (config §3b "Restart a hung worker": off, shadow or on; unset is shadow), registryRead (whether
// the session registry read this pass; false holds every restart check), runAware (config §3b "Progress clock pauses
// for test runs": off, shadow or on; unset is off), handoffHolds ({ <key>: why } for each pending handoff a memory, usage, lock or maintenance hold
// keeps this pass), mergeAnswers ({ <key>: { mergeable, mergeState } }, GitHub's answer read again
// this pass for each ticket mergeRecheck names; a read that failed is left out), testRuns (every open
// run record, each with `alive`, test-runs.mjs openRuns), closedRuns (the run records closed since the
// oldest open run pause began, test-runs.mjs closedRuns; none with runAware off) }. The actions are the shared `set` and
// `report` (pass/shared.mjs), `requeue`, `close-run` {key, run, cause, line}: close the run record
// `run` as orphaned, and say `line` with its `cause` (pass/causes.mjs) only once it is closed,
// `restart` {key, sid, question, sets, line, entry, then}: stop session `sid`, park it on `question`, set
// `sets`, requeue it, and once requeued say `line`, log `entry` and write `then` (its waits), and
// `restart-log` {entry}: a line for stall-restart.jsonl, and `run-aware-log` {entry}: a line for
// progress-run-aware.jsonl.
import { basename } from 'node:path';
import { set, say, stepOn, waitOn, SUITE_WAIT_CEILING_MS } from './shared.mjs';
import { requeueStage } from '../handoff.mjs';
import { toHandoff } from './eligibility.mjs';
import { prStatusOf, slotWaitWords, collisionWaitWords } from '../batch-state.mjs';
import { UNKNOWN_LIMIT_MS, unknownSpell, freshMergeRef } from '../undraft.mjs';
import { mergeWords } from '../base-red.mjs';
import { mergeNote } from '../desk-q-merge-holds.mjs';
import { revertFirstMode } from '../revert-first.mjs';
import { QUEUE_DEFAULT_MS, RUN_DEFAULT_MS } from '../test-runs.mjs';
import { SLOTS } from '../leases.mjs';
import { prInConflict } from '../fix-tries.mjs';

const MIN = 60 * 1000;
// How long each wait may last before it escalates, and where to: the person, or a requeue. A PR with no
// mergeability answer has one limit before desk's one repair and one after it.
export const WAITS = Object.freeze({
  mergeability: { ms: 2 * UNKNOWN_LIMIT_MS, escalate_to: 'person' },
  handoff: { ms: 15 * MIN, escalate_to: 'requeue' },
  progress: { ms: 45 * MIN, escalate_to: 'log' },
  lock_wait: { ms: QUEUE_DEFAULT_MS, escalate_to: 'log' },
  test_run: { ms: RUN_DEFAULT_MS, escalate_to: 'log' },
});
// Where a wait escalated to `log` is said, once: a nobody cause (pass/causes.mjs) puts it on `waits`,
// as a worker with no progress that desk leaves running (a time to pass) and a run queued for the test
// lock are; `stalled` is a worker that looks hung, a list of its own with no cause.
const LOG_TO = Object.freeze({ progress: { cause: 'timer' }, lock_wait: { cause: 'test-lock' }, test_run: { list: 'stalled' } });
// The cause an orphaned run record's line is said with: nobody's, a note on the test lock's records.
const ORPHAN_CAUSE = 'test-lock';
// Stage 5 alone has the longer progress deadline: one build turn there can run long with no commit.
export const EVIDENCE_PROGRESS_MS = 90 * MIN;
export const progressMs = (stage) => (parseInt(stage, 10) === 5 ? EVIDENCE_PROGRESS_MS : WAITS.progress.ms);
// How long a held suite wait pauses the progress clock: the suite-wait ceiling, or the stage's progress
// deadline where that is longer, so a worker that only waits is never flagged within its deadline.
export const suiteHoldMs = (stage) => Math.max(SUITE_WAIT_CEILING_MS, progressMs(stage));

// Config §3b "Requeue an unstarted handoff" as read: on only where the row says `on`.
export const handoffRequeueOn = (v) => String(v ?? '').trim().replace(/^`|`$/g, '').toLowerCase() === 'on';

const MERGE_REF = /^merge ref: (.+)$/;

// ---- test run records (test-runs.mjs) --------------------------------------------------------------
// Ticket `t`'s run records among `runs` (openRuns): those its worker made (the record's ticket), and a
// run with no ticket in its worktree.
export const runsOf = (t, runs) => (runs ?? []).filter((r) => (r.ticket ? r.ticket === t.key
  : !!t.worktree && (r.worktree === t.worktree || String(r.worktree ?? '').startsWith(`${t.worktree}/`))));
const oldest = (rs, field) => [...rs].sort((a, b) => Date.parse(a[field]) - Date.parse(b[field]))[0] ?? null;
// How a run is named in a line: its ticket, else its worktree's folder, with its class and pid.
const runName = (r) => `${r.ticket ?? (basename(String(r.worktree ?? '')) || 'a run')} (${r.cls}, pid ${r.pid})`;
// The live runs holding the lock queued run `r` waits for: every running record in its pool (a record
// from before records named one is in its class's).
const poolOf = (x) => x.pool ?? SLOTS[x.cls];
const holdersOf = (r, runs) => runs.filter((x) => x.alive && x.state === 'running' && x.id !== r.id && poolOf(x) === poolOf(r));
// A record's deadline as ms from `since`, or `dflt` where it does not read.
const spanMs = (since, deadline, dflt) => {
  const ms = Date.parse(deadline) - Date.parse(since);
  return Number.isFinite(ms) && ms > 0 ? ms : dflt;
};

// ---- the run pause (config §3b "Progress clock pauses for test runs") ---------------------------------
// The row as read: off, shadow or on; unset, or anything else, is off.
export const runAwareMode = (raw) => revertFirstMode(raw, 'off');
// A run record's deadline (ms) in the state it is in, or ended in: its run deadline once it started,
// else its queue deadline.
const deadlineOf = (r) => (r.started_at
  ? Date.parse(r.started_at) + spanMs(r.started_at, r.run_deadline, WAITS.test_run.ms)
  : Date.parse(r.queued_at) + spanMs(r.queued_at, r.queue_deadline, WAITS.lock_wait.ms));
// When it began: queued, or started where it was granted at once.
const startOf = (r) => Math.min(...[r.queued_at, r.started_at].map((x) => Date.parse(x)).filter(Number.isFinite));
// Until when (ms) it held the clock, as read at `now`: the sooner of its deadline and its close, or now
// while open (an orphaned record ends at the pass that finds it gone).
const heldTo = (r, now) => Math.min(now, deadlineOf(r), Number.isFinite(Date.parse(r.closed_at)) ? Date.parse(r.closed_at) : now);
// Ticket `t`'s live runs among `runs` that hold the clock at `at`: queued inside its queue deadline or
// running inside its run deadline, so an orphaned record or a run past its deadline holds nothing.
const holdingRuns = (t, runs, at) => runsOf(t, runs).filter((r) => r.alive && (r.state === 'queued' || r.state === 'running') && deadlineOf(r) > Date.parse(at));
// The real progress ticket `t` has made, as the advance step reads it (progressOf's `moved`): its stage
// and the head it last saw. A suite wait's end moves progress_at on with no change here.
const progressMark = (t) => {
  const sha = t.progress_sha && typeof t.progress_sha === 'object' ? t.progress_sha : {};
  return { stage: String(t.stage ?? '?'), head: sha.head ?? null, pushed: sha.pushed ?? null };
};
const sameMark = (a, b) => !!a && typeof a === 'object' && a.stage === b.stage && (a.head ?? null) === b.head && (a.pushed ?? null) === b.pushed;
// Running ticket `t`'s run pause after this pass at `at`, with `mode`: { pause, progress_at }. `pause` is
// what is kept as `run_pause`, { from (the progress_at it counts from), mark (the progress it was made
// at, progressMark), since (when the open hold began, or null), until (the latest deadline of the runs
// holding it), runs (the ids of the runs holding it, [] with none open), ms (at shadow, the span closed
// holds would have paused since that progress) }, or null with none. `closed` is the run records closed
// since it began (test-runs.mjs closedRuns). A hold opens at the first pass a run holds it and none of the
// advance step's suite waits does. Each of its runs held it until the sooner of its deadline (in the state
// it is in: a queued run that starts takes its run deadline) and its close, as its record reads now; one
// whose record is not read held it until the pass that finds it gone, at most its deadline as last read.
// The hold lasts while one of its runs holds it, or a run that holds it now began before the last of them
// ended, which then joins it; otherwise it closed when the last of them ended (a run holding it now opens
// a hold of its own from this pass, so the gap between them is not paused). A closed hold's span, from its
// start or a later progress_at to that end, capped at suiteHoldMs, moves progress_at on at on, or is added
// to `ms` at shadow. `ms` is kept until real progress (a new stage or head): a suite wait's end moving
// progress_at on keeps it. Off, under a usage hold or not running, none.
export function runPause(t, runs, at, mode, closed = []) {
  const none = { pause: null, progress_at: t.progress_at };
  const now = Date.parse(at);
  if (mode === 'off' || t.state !== 'running' || t.usage_paused || !Number.isFinite(Date.parse(t.progress_at))) return none;
  const was = t.run_pause && typeof t.run_pause === 'object' ? t.run_pause : {};
  const mark = progressMark(t);
  let since = was.since ?? null, until = was.until ?? null;
  let ids = Array.isArray(was.runs) ? was.runs : [];
  let ms = was.from === t.progress_at || sameMark(was.mark, mark) ? (was.ms ?? 0) : 0;
  let progress = t.progress_at;
  const close = (endMs) => {
    const from = Date.parse(progress);
    const span = Math.min(Math.max(0, Math.min(now, endMs) - Math.max(Date.parse(since), from)), suiteHoldMs(mark.stage));
    if (mode === 'on') progress = new Date(Math.min(now, from + span)).toISOString();
    else ms += span;
    since = null;
    until = null;
    ids = [];
  };
  const holding = t.suite_wait_since == null ? holdingRuns(t, runs, at) : [];
  if (since != null && !holding.some((r) => ids.includes(r.id))) {
    // None of its runs holds it now: when the last of them ended, as their records read.
    const recs = new Map([...runsOf(t, closed), ...runsOf(t, runs)].map((r) => [r.id, r]));
    const lastSeen = Math.min(now, Date.parse(until ?? at));
    const ended = ids.length ? Math.max(...ids.map((id) => (recs.has(id) ? heldTo(recs.get(id), now) : lastSeen))) : lastSeen;
    if (!holding.some((r) => startOf(r) <= ended)) close(ended);
  }
  if (holding.length) {
    since ??= at;
    until = new Date(Math.max(...holding.map(deadlineOf))).toISOString();
    ids = holding.map((r) => r.id);
  }
  return { pause: since == null && !ms ? null : { from: progress, mark, since, until, runs: ids, ms }, progress_at: progress };
}
// Whether the progress clock at on would be past its deadline at `at`, for running ticket `t` with its
// run pause `pause` (at shadow): the progress wait waitsOf reads with progress_at moved on by the closed
// holds' span and the open run hold as its runHold, due as nextWaits judges an unowned one.
function onDue(t, pause, at) {
  const moved = { ...t, progress_at: new Date(Date.parse(t.progress_at) + (pause?.ms ?? 0)).toISOString() };
  const w = waitsOf(moved, at, null, null, [], null, pause?.since ?? null).progress;
  return !!w && !w.owner && Date.parse(at) >= Date.parse(w.since) + w.ms;
}

// What ticket `t` waits on at `at`: { <on>: { id (what identifies that wait), since (where another step
// first saw it), ms (its deadline, where not WAITS'), owner (whether another step decides when it is the person's), said (that step's
// words once it has: '' where that step says them itself), held (the tickets holding every slot it
// could use, or null), collision (the files and tickets holding it back, or null), holders (for a
// lock wait, the runs holding its lock) } }. `heldBy` and `collision` are those for t, or null; `runs`
// every open run record (openRuns). `answer` is GitHub's mergeability read again this pass
// ({ mergeable, mergeState }), or null unread. `runHold` is when the run pause open at on began (runPause),
// or null: it holds the progress wait as a suite wait does.
export function waitsOf(t, at, heldBy = null, collision = null, runs = [], answer = null, runHold = null) {
  const now = {};
  const s = prStatusOf(t);
  if (s?.state === 'OPEN' && s.mergeable === 'UNKNOWN' && !answered(s) && !answered(answer)) {
    const spell = s.isDraft === true ? unknownSpell(t.undraft, s.pr, s.head) : null;
    const note = s.isDraft === true ? null : MERGE_REF.exec(String(mergeNote(t) ?? ''));
    now.mergeability = {
      id: { pr: s.pr },
      ...(spell ? { since: spell.unknown_since } : {}),
      owner: !!spell,
      said: spell?.call === 'person' ? '' : note ? note[1] : null,
    };
  }
  if (t.state === 'triaged' && toHandoff(t)) now.handoff = { id: { stage: String(t.handoff_stage ?? '?') }, owner: false, said: null, held: heldBy?.length ? heldBy : null, collision: collision?.length ? collision : null };
  if (t.state === 'running' && !t.usage_paused && Date.parse(t.progress_at) < Date.parse(at)) {
    // Progress made this pass (after the pass started) closes the wait, and the next pass with none opens
    // one from it. Progress a pass recorded and then ended before this sweep is a new stage or head, so a
    // new wait too. A suite wait the advance step holds owns it, and moves progress_at on once it ends, so
    // the wait follows progress_at until it is escalated. A usage hold opens none: the clock starts again
    // when it lifts.
    const stage = String(t.stage ?? '?');
    // A suite wait held past its hold no longer owns the wait: the clock runs again, the hold paused.
    const read = t.progress_sha && typeof t.progress_sha === 'object' ? t.progress_sha : {};
    // A run pause at on holds it the same way, from when it began.
    const held = t.suite_wait_since != null || runHold != null;
    const hold = suiteHoldMs(stage);
    const pastHold = held && Date.parse(at) - (t.suite_wait_since ?? Date.parse(runHold)) > hold;
    now.progress = { id: { stage, head: read.head ?? null, pushed: read.pushed ?? null }, since: t.progress_at, follows: true,
      ms: progressMs(stage) + (pastHold ? hold : 0), owner: held && !pastHold, said: null };
  }
  if (t.state === 'running') {
    // The oldest of its live runs in each state: a run inside another's has its own record too.
    const mine = runsOf(t, runs).filter((r) => r.alive);
    const q = oldest(mine.filter((r) => r.state === 'queued'), 'queued_at');
    if (q) {
      now.lock_wait = { id: { run: q.id, cls: q.cls }, since: q.queued_at, ms: spanMs(q.queued_at, q.queue_deadline, WAITS.lock_wait.ms),
        owner: false, said: null, holders: holdersOf(q, runs).map(runName) };
    }
    const r = oldest(mine.filter((x) => x.state === 'running'), 'started_at');
    if (r) now.test_run = { id: { run: r.id, cls: r.cls }, since: r.started_at, ms: spanMs(r.started_at, r.run_deadline, WAITS.test_run.ms), owner: false, said: null, cmd: r.cmd };
  }
  return now;
}

// Whether GitHub has answered whether a PR conflicts with its base, from its status or a read of it
// ({ mergeable, mergeState }). A PR that is MERGEABLE with checks still running waits on those checks.
const answered = (r) => r?.mergeable === 'MERGEABLE' || prInConflict(r);

// The PR whose mergeability pass.mjs reads again for ticket `t` before this sweep at `at`: one whose
// mergeability wait the sweep would say this pass (escalated now or before), or null.
export function mergeRecheck(t, at) {
  const w = nextWaits(t, at).waits.mergeability;
  return w?.escalated ? w.pr : null;
}

const minsSince = (since, at) => Math.max(0, Math.floor((Date.parse(at) - Date.parse(since)) / MIN));

// The line for ticket `t`'s escalated wait `w` on `on` at `at`, or null where its owner says it: WAITING
// ON YOU for a wait escalated to the person, else the report's once. `said` is the owner's words, or
// null; `info` the wait's holders (a lock wait) or command (a test run) as waitsOf read them.
function escalation(t, on, w, said, at, info = {}) {
  const mins = minsSince(w.since, at);
  const limit = minsSince(w.since, w.deadline);
  if (on === 'lock_wait') {
    return `${t.key}: LOCK WAIT OVERRUN — its ${w.cls} run has waited ${mins} minutes for its lock, since ${w.since}, past its ${limit}-minute queue deadline, ` +
      `held by ${info.holders?.length ? info.holders.join(', ') : 'no run with a run record (an older wrapper, or a run outside desk)'}. Desk leaves it waiting`;
  }
  if (on === 'test_run') {
    return `${t.key}: TEST OVERRUN — its ${w.cls} run${info.cmd ? ` (${info.cmd})` : ''} has run ${mins} minutes, since ${w.since}, past its ${limit}-minute running deadline, ` +
      'so it is marked overrun for the restart check. Desk leaves it running';
  }
  if (on === 'mergeability') {
    if (said === '') return null;
    return `${t.key}: NO MERGE ANSWER — PR #${w.pr}: ${said ?? `GitHub has not worked out whether it conflicts with its base for ${mins} minutes, since ${w.since}, past its ${limit}-minute deadline; ${freshMergeRef(w.pr)}`}`;
  }
  if (on === 'progress') {
    return `${t.key}: NOT PROGRESSING — its worker at Stage ${w.stage} has made no stage change, commit or push for ${mins} minutes, since ${w.since}, past its ${limit}-minute deadline, ` +
      'though its log may still grow (a hung call heartbeats into it). Desk leaves it running: read its log to see what it is doing';
  }
  if (w.requeued) {
    return `${t.key}: HANDOFF NOT STARTED — its Stage ${w.stage} session has not started ${mins} minutes after its handoff, since ${w.since}, ` +
      `though desk requeued it at ${w.requeued} with nothing holding it, and it is past its deadline again: it is not requeued twice. ` +
      `Read why its session does not start (its log and stop record), then requeue it yourself: queue.mjs requeue ${t.key}`;
  }
  return `${t.key}: HANDOFF NOT STARTED — its Stage ${w.stage} session has not started ${mins} minutes after its handoff, since ${w.since}, past its ${limit}-minute deadline. ` +
    `If nothing in this report holds it back (a slot, memory, a usage limit), requeue it: queue.mjs requeue ${t.key}`;
}
// The line for ticket `t`'s handoff wait `w`, requeued at `at` past its deadline with nothing holding it.
const requeuedLine = (t, w, at) => `${t.key}: handoff not started — its Stage ${w.stage} session had not started ${minsSince(w.since, at)} minutes after its handoff, ` +
  `since ${w.since}, past its ${WAITS.handoff.ms / MIN}-minute deadline, with no slot, memory, usage, lock or collision hold open: requeued from Stage ${w.stage}, once`;

// The line for ticket `t`'s handoff wait `w` while full slots hold it: nothing for the person to do.
const slotLine = (t, w) => `${t.key}: ${slotWaitWords(w.held_by)} — its Stage ${w.stage} session starts once one frees, ` +
  `and its ${WAITS.handoff.ms / MIN}-minute deadline runs from then`;
// The line for ticket `t`'s handoff wait `w` while a running ticket's files hold it back: nothing for the
// person to do either.
const collisionLine = (t, w) => `${t.key}: ${collisionWaitWords(w.collision)} — its Stage ${w.stage} session starts once that ticket stops running, ` +
  `and its ${WAITS.handoff.ms / MIN}-minute deadline runs from then`;

// Ticket `t`'s waits after this pass, the lines for those escalated at `at` (`onPr`, those of them that are a
// step on its PR, so whoever has the ticket takes it), and `held`, the lines for
// those full slots or a collision hold. A wait still open keeps its start, deadline and escalation; a
// wait on another PR or stage is a new one. One past its deadline, or made the person's by its owner, is
// escalated once, and its line said while it stays open. A wait held by full slots or a collision has no
// deadline while held, and starts afresh, unescalated, at the first pass that finds nothing holding it.
// `heldBy` and `collision` are pass.mjs's slotHeld and collisionHeld for t. With `requeue` on, a handoff
// past its deadline is requeued once instead (`requeues`, its line, and `requeued` kept on the wait across
// any slot or collision hold, so a handoff is requeued once however often it is held), unless `hold` (why
// a memory, usage, lock or maintenance hold keeps it this pass) is set: then it waits, unescalated.
// A wait escalated to `log` is said once, on the pass that escalates it, in `logs` ([{ cause or list, line }],
// LOG_TO), never under WAITING ON YOU. `runs` is every open run record (openRuns). `answer` is GitHub's
// mergeability read again for t this pass (waitsOf), or null. `runHold` is waitsOf's.
export function nextWaits(t, at, heldBy = null, collision = null, { requeue = false, hold = null, runs = [], answer = null, runHold = null } = {}) {
  const was = t.waits && typeof t.waits === 'object' ? t.waits : {};
  const next = {};
  const lines = [];
  const onPr = [];
  const held = [];
  const requeues = [];
  const logs = [];
  for (const [on, { id, since: first, follows = false, ms = WAITS[on].ms, owner, said, held: by = null, collision: col = null, holders, cmd }] of Object.entries(waitsOf(t, at, heldBy, collision, runs, answer, runHold))) {
    const matched = was[on] && Object.entries(id).every(([k, v]) => was[on][k] === v) ? was[on] : null;
    const kept = matched?.requeued ? { requeued: matched.requeued } : {};
    // A wait that follows its start keeps it only once escalated: until then its start and deadline move with it.
    // One held by full slots or a collision stays open only while still held, and one held no longer starts again.
    const open = matched && !(follows && !matched.escalated) && !(matched.held_by || matched.collision) === !(by || col) ? matched : null;
    if (by || col) {
      next[on] = { since: open?.since ?? at, escalate_to: WAITS[on].escalate_to, ...id, ...(by ? { held_by: by } : { collision: col }), ...kept };
      held.push(by ? slotLine(t, next[on]) : collisionLine(t, next[on]));
      continue;
    }
    const since = open?.since ?? (Number.isFinite(Date.parse(first)) ? first : at);
    let w = open ?? { since, deadline: new Date(Date.parse(since) + ms).toISOString(), escalate_to: WAITS[on].escalate_to, ...id, ...kept };
    const due = said != null || (!owner && Date.parse(at) >= Date.parse(w.deadline));
    if (requeue && WAITS[on].escalate_to === 'requeue' && due && !w.escalated && (hold || !w.requeued)) {
      if (!hold) {
        w = { ...w, deadline: new Date(Date.parse(at) + ms).toISOString(), requeued: at };
        requeues.push(requeuedLine(t, w, at));
      }
      next[on] = w;
      continue;
    }
    const logged = WAITS[on].escalate_to === 'log';
    if (!w.escalated && due) {
      w = { ...w, escalated: at };
      if (logged) logs.push({ ...LOG_TO[on], line:escalation(t, on, w, said, at, { holders, cmd }) });
    }
    const line = w.escalated && !logged ? escalation(t, on, w, said, at) : null;
    if (line) lines.push(line);
    if (line && on === 'mergeability') onPr.push(line);
    next[on] = w;
  }
  return { waits: next, lines, onPr, held, requeues, logs };
}

// The red base under a batch (pass/base-gate.mjs decideBaseRed) is a wait of the batch's, kept as the
// queue's `base_red`, with its deadline BASE_RED_MS after it began, or BASE_RED_REPAIR_MS while a live
// repair holds it (a repair admitted, being worked or followed, not stalled with nothing replacing it,
// pass.mjs baseRedLive), so the person hears of a base under repair only once the repair has had its
// time. -> { rec, line }: past its deadline
// it is escalated to the person once (`escalated`, kept on the record), and its WAITING ON YOU line is
// said while it stays red, as a ticket's escalated wait's is, led by the branch and its class so the
// decider keys it as one item while its minutes grow (decider.mjs waitKey). Before it, line is null.
export const BASE_RED_MS = 60 * MIN;
export const BASE_RED_REPAIR_MS = 180 * MIN;
// A batch wait's record past its deadline, escalated once: { rec, line }, `line` from lineOf(rec, mins
// it has lasted, its deadline's minutes), or null before the deadline.
function batchWait(rec, at, lineOf) {
  if (!rec.escalated && Date.parse(at) < Date.parse(rec.deadline)) return { rec, line: null };
  const w = rec.escalated ? rec : { ...rec, escalated: at };
  return { rec: w, line: lineOf(w, minsSince(w.since, at), minsSince(w.since, w.deadline)) };
}
export const baseRedWait = (rec, at) => batchWait(rec, at, (w, mins, limit) =>
  `${w.branch}: RED BASE — it has been red for ${mins} minutes, since ${w.since}, past its ${limit}-minute deadline: ` +
  `${w.check} still fails there, so the merge driver merges nothing into it. The last merges desk made: ${mergeWords(w)}`);

// A platform outage (pass/fix-tries.mjs decideOutage) is a wait of the batch's too, kept as the queue's
// `platform_outage`, with its deadline OUTAGE_MS after it began, and the outage hold's re-run back-off
// in between. -> { rec, line }, as baseRedWait: escalated to the person once past its deadline, its line
// said while it lasts, led by the base and its class so the decider keys it as one item. `runnable`:
// an Actions run reports a held check, so the pass re-runs it; otherwise nothing desk re-runs turns it green.
// `spent`: its runs have been re-run §3b "Outage re-runs per run" times at their head, so the pass stopped.
// `ungranted`: the §3 row that lets it re-run nothing, in words, or null.
export const OUTAGE_MS = 120 * MIN;
export const outageWait = (rec, at, base, { runnable = true, spent = false, ungranted = null } = {}) => batchWait(rec, at, (w, mins, limit) =>
  `${base}: PLATFORM OUTAGE — ${w.check} has been red on every open PR with a run of it for ${mins} minutes, since ${w.since}, ` +
  `past its ${limit}-minute deadline: no fix try is spent on it${runnable && ungranted
    ? `, and the pass re-runs nothing while ${ungranted}: check the deploy platform's status, and once it is back set that row to yes, or re-run it on one PR yourself`
    : runnable
    ? ' and the pass keeps re-running it, so check the deploy platform\'s status, and once it is back redeploy or re-run it on one PR'
    : spent
      ? ', and its run has been re-run as often as config §3b "Outage re-runs per run" allows and stayed red, so the pass re-runs it no more: check the deploy platform\'s status, and once it is back re-run it or push to the PRs'
      : ', and no Actions run reports it, so nothing desk re-runs turns it green: check the deploy platform\'s status, and once it is back redeploy there or push to the PRs'}`);

// The line for ticket `t`'s run record `r`, whose process has gone with no close.
const orphanLine = (t, r) => `${t.key}: ORPHANED TEST RUN — its ${r.cls} run (pid ${r.pid}), ${r.state} since ${r.state === 'running' ? r.started_at : r.queued_at}, ` +
  'ended with no close: its process has gone, so its record is closed as orphaned';

// ---- the restart check -----------------------------------------------------------------------------
// How many progress deadlines a worker writes nothing but waiting before it reads as hung.
export const STALL_RESTART_FACTOR = 2;
// The key a ticket's restart is kept under: the head its worktree was last read at.
const headKey = (t) => (t.progress_sha && typeof t.progress_sha === 'object' && t.progress_sha.head) || 'unread';
const short = (sha) => (sha === 'unread' ? 'an unread head' : String(sha).slice(0, 9));

// Whether running ticket `t`, with `waits` as nextWaits leaves them at `at`, reads as hung: its progress
// wait open, no suite wait the advance step holds, no lock wait or test run inside its deadline, and
// nothing but waiting written (output_at) and no progress (progress_at) for STALL_RESTART_FACTOR times
// its progress deadline. -> { since, mins, limit } or null.
export function hungFor(t, waits, at) {
  const w = waits.progress;
  if (t.state !== 'running' || !w) return null;
  const now = Date.parse(at);
  const stage = String(t.stage ?? '?');
  if (t.suite_wait_since != null && now - t.suite_wait_since <= suiteHoldMs(stage)) return null;
  if (['lock_wait', 'test_run'].some((on) => waits[on] && !waits[on].escalated)) return null;
  const last = Math.max(...[t.output_at, t.progress_at].map((x) => Date.parse(x)).filter(Number.isFinite));
  if (!Number.isFinite(last)) return null;
  const limit = STALL_RESTART_FACTOR * progressMs(stage);
  if (now - last < limit) return null;
  return { since: new Date(last).toISOString(), mins: minsSince(new Date(last).toISOString(), at), limit: limit / MIN };
}

// What the restart check does for ticket `t` at `at`, with `mode`, its waits as nextWaits left them and
// `dry`: -> { waits (with the progress wait marked, where it acted), actions }.
function restartCheck(t, waits, at, mode, dry, registryRead = true) {
  const none = { waits, actions: [] };
  // With the session registry unread, its output clock may be stale: left for the next pass, as the
  // advance step leaves a wedged worker.
  if (mode === 'off' || !registryRead) return none;
  const hung = hungFor(t, waits, at);
  if (!hung) {
    // Not hung now: a later hang in the same wait is a new one, said and logged again.
    const p = waits.progress;
    if (!p?.would_restart && !p?.restart_held) return none;
    const { would_restart: _w, restart_held: _h, ...rest } = p;
    return { waits: { ...waits, progress: rest }, actions: [] };
  }
  const w = waits.progress;
  const stage = String(t.stage ?? '?');
  // Where its requeue starts again: the stage it hung at from Stage 3 on, else Stage 0 (handoff.mjs).
  const from = requeueStage({ ...t, last_round: { stage } })?.stage ?? '0';
  const head = headKey(t);
  const what = `its worker at Stage ${stage} has written nothing but waiting, and made no stage change, commit or push, for ${hung.mins} minutes, since ${hung.since}, ` +
    `past ${STALL_RESTART_FACTOR} times its ${progressMs(stage) / MIN}-minute progress deadline, with no test run inside its deadline`;
  const entry = (kind) => ({ at, key: t.key, mode, kind, stage, head, session: t.session_id ?? null, quiet_since: hung.since, mins: hung.mins });
  const before = t.stall_restarts && typeof t.stall_restarts === 'object' ? t.stall_restarts[head] : null;
  if (before) {
    // Restarted once at this head already: never twice. The person's while the wait stays open.
    const line = `${t.key}: NOT PROGRESSING — ${what}, and desk already restarted it once at head ${short(head)}, at ${before} (stall-restart): ` +
      `it is not restarted twice at one head. Read its log (logs/${t.key}.log) to see where it hangs, then stop it (queue.mjs stop ${t.key}) and requeue it, or fix what holds it`;
    const marked = w.restart_held ? w : { ...w, restart_held: at };
    return { waits: { ...waits, progress: marked }, actions: [waitOn(t.key, 'step', line), ...(w.restart_held || dry ? [] : [{ type: 'restart-log', entry: entry('held') }])] };
  }
  if (mode === 'shadow') {
    if (w.would_restart) return none;
    const line = `${t.key}: WOULD RESTART — stall-restart (shadow): ${what}. Desk leaves it running; at on it would be stopped and requeued to start again at Stage ${from}, once at head ${short(head)}`;
    return { waits: { ...waits, progress: { ...w, would_restart: at } }, actions: [say(t.key, 'stalled', line), ...(dry ? [] : [{ type: 'restart-log', entry: entry('would-restart') }])] };
  }
  const line = `${t.key}: restarted — ${what}: stopped (session ${t.session_id ?? 'unrecorded'}) and requeued to start again at Stage ${from}, once at head ${short(head)} (stall-restart)`;
  if (dry) return { waits, actions: [say(t.key, 'recovered', `${line} (dry run: not restarted)`)] };
  const question = `wedged — ${what}, worker stopped by stall-restart (session ${t.session_id ?? 'unrecorded'}) and requeued to start again at Stage ${from}. ` +
    `If it is still parked, requeue it with queue.mjs requeue ${t.key} (desk-autopilot's orchestrator-recovery.md); never resume the session by hand, which would run it without the worker sandbox`;
  const sets = [`stall_restarts=${JSON.stringify({ ...(t.stall_restarts ?? {}), [head]: at })}`,
    `last_round=${JSON.stringify({ stage, question: `stopped by stall-restart: ${what}`, at })}`];
  return { waits, actions: [{ type: 'restart', key: t.key, sid: t.session_id ?? null, question, sets, line, entry: entry('restart') }] };
}

// At shadow, what the run pause does for running ticket `t` at `at`, with its waits as the restart check
// left them and its run pause `pause`: -> { waits, actions }. A NOT PROGRESSING line said this pass that
// the clock at on would not have said is a `spared` line, its wait marked `run_spared`; a spared one the
// clock at on then reaches while the wait stays open is an `unspared` line, marked `run_unspared`. Each
// is keyed on the ticket and the wait's `escalated`, once.
function sparedCheck(t, waits, pause, at, dry) {
  const none = { waits, actions: [] };
  const w = waits.progress;
  if (!w?.escalated || w.run_unspared) return none;
  const fresh = w.escalated === at && !w.run_spared;
  if (!fresh && !w.run_spared) return none;
  if (onDue(t, pause, at) === fresh) return none;
  const kind = fresh ? 'spared' : 'unspared';
  const open = pause?.since != null ? Date.parse(at) - Date.parse(pause.since) : 0;
  const entry = { at, key: t.key, mode: 'shadow', kind, stage: String(t.stage ?? '?'), since: w.since, escalated: w.escalated,
    held: pause?.since != null, paused_mins: Math.floor(((pause?.ms ?? 0) + open) / MIN) };
  return { waits: { ...waits, progress: { ...w, [fresh ? 'run_spared' : 'run_unspared']: at } }, actions: dry ? [] : [{ type: 'run-aware-log', entry }] };
}

export function decideDeadlines(snap) {
  const actions = [];
  const runs = snap.testRuns ?? [];
  const mode = revertFirstMode(snap.stallRestart);
  const runAware = runAwareMode(snap.runAware);
  for (const was of Object.values(snap.tickets)) {
    // A record whose process has gone is closed as orphaned, and said once it is: nobody's, a test lock note.
    for (const r of runsOf(was, runs).filter((x) => !x.alive)) {
      actions.push(snap.dry ? waitOn(was.key, ORPHAN_CAUSE, `${orphanLine(was, r)} (dry run: not closed)`)
        : { type: 'close-run', key: was.key, run: r, cause: ORPHAN_CAUSE, line: orphanLine(was, r) });
    }
    // Its run pause first: at on, a hold that closed this pass has moved its progress time on.
    const rp = runPause(was, runs, snap.at, runAware, snap.closedRuns ?? []);
    const t = rp.progress_at === was.progress_at ? was : { ...was, progress_at: rp.progress_at };
    const swept = nextWaits(t, snap.at, snap.slotHeld?.[t.key] ?? null, snap.collisionHeld?.[t.key] ?? null,
      { requeue: snap.handoffRequeue === true, hold: snap.handoffHolds?.[t.key] ?? null, runs, answer: snap.mergeAnswers?.[t.key] ?? null,
        runHold: runAware === 'on' ? rp.pause?.since ?? null : null });
    const { lines, onPr, held, requeues, logs } = swept;
    // A hung worker (the restart check): its line, or its restart, once the waits' own lines are said.
    const check = restartCheck(t, swept.waits, snap.at, mode, snap.dry, snap.registryRead !== false);
    const shadow = runAware === 'shadow' ? sparedCheck(t, check.waits, rp.pause, snap.at, snap.dry) : { waits: check.waits, actions: [] };
    const { waits } = shadow;
    // An escalated wait is made the person's, one on its PR the ticket's assignee's; one held by full slots or
    // a file's budget waits on a slot.
    for (const line of lines) actions.push(onPr.includes(line) ? stepOn(t.key, line) : waitOn(t.key, 'step', line));
    for (const line of held) actions.push(waitOn(t.key, 'slot', line));
    // A wait escalated to the log goes where its cause says, or on its own list where it names none.
    for (const { list, cause, line } of logs) actions.push(cause ? waitOn(t.key, cause, line) : say(t.key, list, line));
    for (const a of shadow.actions) actions.push(a);
    const open = Object.keys(waits).length ? waits : null;
    const fields = [
      ...(JSON.stringify(open) !== JSON.stringify(t.waits ?? null) ? [`waits=${JSON.stringify(open)}`] : []),
      ...(JSON.stringify(rp.pause) !== JSON.stringify(was.run_pause ?? null) ? [`run_pause=${JSON.stringify(rp.pause)}`] : []),
      ...(t.progress_at !== was.progress_at ? [`progress_at=${t.progress_at}`] : []),
    ];
    const write = !snap.dry && fields.length ? set(t.key, ...fields) : null;
    // The restart, its line said, its entry logged and its wait written (`then`) by its handler only once
    // it is requeued; one refused is the handler's to say, and the wait is left as it was for the next pass.
    const restart = check.actions.find((a) => a.type === 'restart');
    for (const a of check.actions) if (a !== restart) actions.push(a);
    if (restart) { actions.push({ ...restart, then: write }); continue; }
    // The requeue, its line said and its wait written (`then`) by its handler only once it is made, so a
    // refused one leaves the wait as it was, to be tried again next pass. A dry run makes none, and says so.
    if (requeues.length && !snap.dry) { actions.push({ type: 'requeue', key: t.key, line: requeues.join('\n'), then: write }); continue; }
    for (const line of requeues) actions.push(say(t.key, 'recovered', `${line} (dry run: not requeued)`));
    if (write) actions.push(write);
  }
  return actions;
}
