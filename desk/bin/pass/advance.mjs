// The "advance running tickets" step of a pass, and "the usage limit" step after it, as decisions:
// each running worker's log is read, a live worker is told from a dead one, and the ticket moves to
// its next state; then the workers paused at a usage limit, and the batch's own hold, are settled.
//
// Each decision is a generator (pass/run-phase.mjs runSteps). A read only some cases make (a gh call,
// the usage probe, a park's clears-when) and a write whose result the decision goes on to use (the
// issue links it made, a lease refusal) is an action it yields, and what the action's handler returns
// is what the yield gives back. So every read and write runs only where it did before, in the same
// order, while the decision itself starts no process and writes nothing: a unit suite answers it with
// stubs. The handlers that do I/O are pass.mjs's.
//
// The advance snapshot, read for each running ticket as its turn comes:
//   t              the ticket, as the pass read the queue when it started
//   log            null where the ticket has no log yet (or runs in the cloud), else
//                  { path, h (harvest.mjs's output), raw (a Buffer), text, size, mtimeMs }
//   registry       the pass's session-registry read (pass/shared.mjs registryView)
//   now            the time, in ms
//   passAt         when the pass started, in ms: the deadline sweep's clock (pass/deadlines.mjs), or now where unset
//   stateDir       the batch's state directory
//   upload         { allowed: §3 pr-images is yes or the person approved, perm: its value, key: its
//                  config key, command: the uploader to show the person }
//   resume         config §3b "Resume a killed worker (times)" (pass/shared.mjs resumeSetting)
//   bootMs         when this computer last started, in ms
//   budget         the per-worker budget (desk-env.mjs workerBudget): {usd}, {off}, or null unread
//   read           { branch, checkout }: the live reads' branch and their clean checkout
//   lockAware      whether the liveness-lock-aware lever is on for the ticket
//   locked         whether the pass holds the pass lock (it always does: pass.mjs claim refuses it otherwise)
//   task           whether the pass gives every worker a task of its own (AUTOPILOT_TASK), not desk-ticket's stages
//
// Actions, beside the shared `set` and `report` ({ type, key, ... }; "->" is what the handler returns):
//   cloud {key}                    advance a cloud session (no log here)
//   open-pr {key, branch}          -> the number of the open PR on branch, or '' (gh pr list)
//   note {line}                    a batch-notes line
//   finding {key, raw, source?}    a desk defect for the findings log: a DESK_FINDING payload (desk-findings.mjs)
//   no-progress {key, repeat}      the shadow record of a failure the worker repeated (no-progress.mjs repeatedFailure)
//   hold {key, limit, was}         the worker is paused at `limit`, its usage_paused `was`
//   suite-wait {key, worktree}     -> the suite the worktree runs or waits for, or null
//   progress {key}                 -> {head (the worktree's HEAD), pushed (origin's branch, or null)}, or null unread
//   kill {key, sid, pid}           stop every process of the worker's session, or `pid` where none is found
//   session-procs {key, sid}       -> how many processes run session sid (worker-stop.mjs workerProcs), or null unread
//   step-label {key, question}     -> {kind, was, cmd, row, id} where the park names a step desk runs (step-label.mjs), else null
//   park {key, question, kind?}    park the ticket, as `kind` where given
//   build-park {key, question}     -> the park waits only on a §4 Check builds check: {pr, head, checks, command}, or null
//   merge-park {key}               -> the park asks only who merges its PR: {call, pr, head, question, grant}, or null
//   shots {key, dir}               -> the screenshot files in dir ([] when missing)
//   cells {key, pr, shots}         -> how many of shots PR #pr's body still has a cell for, or null unread
//   upload {key, pr, dir}          put dir's screenshots in PR #pr's body
//   open-question {key}            -> the question a live worker is waiting on, or null
//   worker-head {key}              record the head the exited worker left
//   pr-conflict {key, pr}         -> { base } where PR #pr is open and in conflict with that base, { unread: true }
//                                    where the GitHub mirror's copy is unread, else null (a failed read too)
//   done {key, pr, summary, line, sets}   record the ticket done
//   clean-at-head {key, pr}        -> whether PR #pr has a review verdict clean at its head that covers all
//                                    the ticket's work (done-verdict.mjs verdictClean; false unread)
//   pr-owner {key, pr}             -> { pr, branch, author, state } of PR #pr, or null unread
//   send-back {key, stage, line}   -> whether the parked ticket was requeued to resume its round at `stage`
//   then-stage {key, pr, stage, line}     finish its fix try on PR #pr and queue `stage` for a fresh session
//   settle-links {key}             -> the issue links the worker asked for that were not made
//   park-links {key, needs, pr}    park a done ticket on the links not made
//   live-read {key, question}      -> {reads, head} where the park asks only for §4 Live reads, or null
//   host-action {key, question}    -> {handler, params, head} where the park asks only for a host action that checks out, with the
//                                     park.gate as `gate` of one only the person's yes runs, or null
//   clears-when {key}              -> the park's clears-when
//   register {key, question, cond} -> the park against the "not now" register: {inputs, status, entry, line}
//   recommends {key, question}     -> the call the park recommends, or null
//   approval {key, question}       -> the write the park awaits approval for: {approve, missing} (batch-state.mjs parkApproval)
//   park-file {key, question}      -> what the park file holds that it does not declare, or null (batch-state.mjs parkFileFault)
//   keep-links {key, needs, pr}    keep links not made as follow-on steps
//   decisions {key, pr}            log the calls the worker took
//   refuse-lease {key, question}   -> true where the park went back to a worker, told to name its lease
//   handoff {key, said, imgs, stopped}   queue the handed-off stage for a fresh session
//   lifted {key, limit}            -> whether the limit on the worker's login has lifted
//   exit-code {key}                -> the exit code spawn-worker.sh recorded, or null
//   outage {key, said, stage}      -> whether a start failing with `said` is an environment outage (pass.mjs envOutage), held if so
//   uncommitted {key}              -> how many files git status lists in the worktree, or null unread
//   fail {key, why, tail, subtype} mark the ticket failed, with the error its session ended in (or null)
import { APPROVED_LANE_C_USD } from '../approved-lane-c.mjs';
import {
  HOST_ACTION,
  LIVE_READ,
  approvalText,
  namedFirst,
  needsSession,
  unnamedForcePush,
} from '../batch-state.mjs';
import {
  codexAttemptOf,
  heldAgain,
  interruptedQuestion,
  refusedQuestion,
  takeoverOf,
} from '../codex-attempt.mjs';
import { cutText } from '../cut-text.mjs';
import { noteLine } from '../decisions.mjs';
import {
  SCREENSHOT_FILE,
  expandHome,
} from '../desk-env.mjs';
import { ticketShotDir } from '../evidence.mjs';
import { STAGE7_CONFLICT } from '../fix-tries.mjs';
import { HANDOFF_UNUSED, roundStage } from '../handoff.mjs';
import {
  alreadyFixedIn,
  budgetStop,
  endedNormally,
  errorSubtype,
  followOnIn,
  hostFault,
  startFailure,
  unreadableFollowOn,
  workerEnd,
} from '../harvest.mjs';
import { repeatedFailure } from '../no-progress.mjs';
import {
  reviewWaitOf,
  reviewWaitText,
} from '../review-wait.mjs';
import { SUITE_WAIT_TEXT } from '../suite-wait.mjs';
import { crashOf } from '../undraft.mjs';
import {
  creditKind,
  fableOnly,
  limitModel,
  limitName,
  resetText,
  usageLimit,
} from '../usage-limit.mjs';
import {
  heartbeatOnly,
  waitOnly,
  workerWrote,
  wroteSince,
} from '../worker-cost.mjs';
import { waitsForGo } from '../worker-endpoint.mjs';
import { workerModel } from '../worker-model.mjs';
import {
  progressMs,
  suiteHoldMs,
} from './deadlines.mjs';
import {
  BUDGET_RESUME_USD,
  FRESH_LOG_MS,
  PR_STAGE,
  QUIET_PASSES,
  STOPPED_SHORT,
  SUITE_WAIT_CEILING_MS,
  TOOL_CALL_CEILING_MS,
  WEDGE_PASSES,
  WORKER_BUDGET_ROW,
  deskSteps,
  foreignQuestion,
  liftedHow,
  linksLine,
  neverStarted,
  notOwnPr,
  parkFollowOn,
  pausedOn,
  resumeRefusal,
  resumeText,
  runsInCloud,
  sameLogin,
  say,
  set,
  staleUpload,
  stepOn,
  untilText,
  waitOn,
} from './shared.mjs';

// A ticket recorded done on PR `pr` drops any upload step kept for an earlier PR of it (one closed
// unmerged before a requeue): that PR will never merge, so its step would never be due.
const staleUploadsOff = (t, pr) => (pr && (t.follow_on ?? []).some((x) => staleUpload(x, pr))
  ? [`follow_on=${JSON.stringify(t.follow_on.filter((x) => !staleUpload(x, pr)))}`] : []);

// Why a worker that is not in the registry, and ended with no marker and no result, stopped.
export const REBOOT = 'the computer restarted after its last log write';
const DIED = 'its process died while the computer stayed up';
const exitText = (code) => (code == null ? 'exit code not recorded' : `exit code ${code}`);

// How the worker's log says it ended, from its harvested output `h`: each marker read so that the last
// one written describes it, and `t` for the reboot stops already acted on.
export function logMarkers(h, t) {
  // ORDER MATTERS, and getting it wrong re-parks finished tickets. A worker that parks, gets
  // answered, posts and exits leaves BOTH markers in the log. Taking the last PARK unconditionally
  // re-parks a completed ticket — the log is append-only and this function has no
  // notion of which markers it has already actioned, so a spent PARK reads exactly like a live one.
  // Whichever marker appears LAST is the one that describes how the worker actually ended.
  const lastPark = [...h.matchAll(/AUTOPILOT_PARK:\s*(.+)/g)].pop();
  const lastDone = [...h.matchAll(/AUTOPILOT_DONE:\s*(.+)/g)].pop();
  const parkSupersededByDone = lastPark && lastDone && lastDone.index > lastPark.index;
  // A handoff (AUTOPILOT_HANDOFF: <stage>) ends this session so that stage starts in a fresh one.
  // It counts only as the last marker: a session that hands off has neither parked nor finished.
  const lastHandoff = [...h.matchAll(/AUTOPILOT_HANDOFF:\s*(.+)/g)].pop();
  // A stop for a planned reboot (AUTOPILOT_REBOOT) is resumed by the pass after the boot, never parked.
  // It counts only as the last of the four, and only once: a resumed session keeps this log, so the
  // stops already acted on (reboot_stops) are spent. A session that already printed DONE has finished.
  const reboots = [...h.matchAll(/AUTOPILOT_REBOOT:[ \t]*(.*)/g)];
  const lastReboot = reboots.length > (t.reboot_stops ?? 0) && !lastDone ? reboots.at(-1) : null;
  const reboot = lastReboot && [lastPark, lastHandoff].every((m) => !m || lastReboot.index > m.index)
    ? (lastReboot[1].trim() || 'no reason given') : undefined;
  // A DONE naming its PR has finished: a handoff after it (the context hook firing late) starts nothing.
  const doneWithPr = !!lastDone && /\bpr=\d+/.test(lastDone[1]);
  const handoffLast = !reboot && !!lastHandoff && !doneWithPr && [lastPark, lastDone].every((m) => !m || lastHandoff.index > m.index);
  const handoff = handoffLast ? lastHandoff[1].trim() : undefined;
  const park = handoff || reboot || parkSupersededByDone ? undefined : lastPark?.[1];
  // A worker whose last word is DONE has finished, whether or not its session ever exits: one that
  // hangs after printing it must be recorded done, never left running and then parked as wedged.
  const done = park || handoff || reboot ? undefined : lastDone?.[1];
  return { park, done, handoff, reboot, reboots: reboots.length };
}

// ---- advance running tickets --------------------------------------------
// One running ticket's turn: its actions, in the order the pass carries them out.
// An environment park: the worker parked or stopped (`verb`) when the computer could not run commands.
function* hostPark(t, fault, verb) {
  const question = `environment: ${fault} — this computer could not run commands when its worker ${verb}, so nothing about the ticket changed. Free the space, then requeue it with queue.mjs requeue ${t.key}`;
  yield { type: 'park', key: t.key, act: 'requeue', question, cause: 'machine' };
  yield say(t.key, 'parked', `${t.key}: ${question}`);
}

// A session that finished short of its PR (DS-1641). A worker's terminal state is its draft PR with its
// review posted, which Stage 7 gives, so one that says it finished (or exits with no marker) at an
// earlier stage, its PR open, skipped what lies between: self-review, evidence, the PR body, the
// tracker step. Recorded done, its draft read as finished work and nothing sent it back. A fix try ends
// before Stage 7 by design, and a task of the pass's own runs no desk-ticket stages, so neither counts.
// Nor does a DONE whose PR has a verdict clean at its head (clean-at-head), which only its review gives.
// `stage` is the last stage this round's log names: none names no stage, and the DONE stands.
export const stopsShort = (t, stage, s) => !s.task && !(t.fix && !t.fix.finished) && parseInt(String(stage ?? ''), 10) < PR_STAGE;
// Either done clears the stage a stop short was sent back from, so a later round stopping there is sent back too.
const earlyDoneOff = (t) => (t.early_done != null ? ['early_done=null'] : []);

// The ticket parked with why, and the round it stopped in kept as last_round, so its requeue resumes it
// at that stage in its worktree (handoff.mjs resumedStage), as after a worker's own park: sent back
// there once (send-back), and parked for the person where no session resumes it (before Stage 3) or a
// session sent back already stopped short at the same stage (early_done).
// `unread`: GitHub could not say whether the PR is open, which is no evidence it finished either.
function* stoppedShort(t, { stage, pr, said, at, unread }) {
  const from = roundStage(stage);
  const again = from != null && t.early_done != null && String(t.early_done) === from;
  const why = `${STOPPED_SHORT} its worker finished at Stage ${stage} with PR #${pr} ${unread ? 'unread (GitHub could not say whether it is open)' : 'still open'}, before Stage ${PR_STAGE}, where a worker finishes with its PR and its review posted, so the stages between were skipped (it said: ${said})`;
  const question = !from ? `${why}: not recorded done, and no session resumes a round before Stage 3. Requeue it to start again from Stage 0 (queue.mjs requeue ${t.key}), or finish it from its worktree`
    : again ? `${why}: not recorded done, and not sent back again, as the worker sent back to Stage ${from} stopped short there too. Read its log, then requeue it to resume at Stage ${from} (queue.mjs requeue ${t.key}), or finish it from its worktree`
      : `${why}: not recorded done. Resume it at Stage ${from}, and carry on from there through Stage ${PR_STAGE} and the stages after it, finishing only once its PR's review is posted`;
  yield { type: 'decisions', key: t.key, pr: null };
  yield { type: 'park', key: t.key, act: 'requeue', question };
  yield set(t.key, `last_round=${JSON.stringify({ stage, question, at })}`);
  if (from && !again && (yield { type: 'send-back', key: t.key, stage: from, line: `${t.key}: ${why}: sent back to a worker that resumes at Stage ${from}` })) return;
  yield say(t.key, 'parked', `${t.key}: ${question}`);
}

// A wedged worker's park, once the pass has stopped it: `why` says what read as wedged.
function* wedgedPark(t, why) {
  yield { type: 'park', key: t.key, act: 'requeue', question: `wedged — ${why}, worker stopped (session ${t.session_id}). Requeue it with queue.mjs requeue ${t.key} (desk-autopilot's orchestrator-recovery.md); never resume the session by hand, which would run it without the worker sandbox` };
  yield say(t.key, 'stalled', `${t.key}: ${why} — stopped and parked, slot freed`);
}

// The liveness-lock-aware hold's lines, one when it starts and one when it ends, none on a pass where
// neither happens. `held` is suite_wait_since once this pass's sets apply, and `stopped` a worker that
// exited or was stopped this pass. A hold ends when suite_wait_since clears, when its worker stops, or on
// the first pass past suiteHoldMs by the deadline sweep's clock (`passAt`), when the progress clock runs
// again. The last two leave suite_wait_since as it was, so suite_hold_ended marks the end said and its
// later clear adds no line. A hold first read on a pass its worker stopped is never said.
function* holdLines(t, { held, what, why, stopped, now, passAt, stage }) {
  const was = t.suite_wait_since ?? null;
  const said = was != null && !!t.suite_hold_ended;
  const mins = Math.floor(Math.max(0, now - (was ?? now)) / 60000);
  const ended = (text) => say(t.key, 'advanced', `${t.key}: liveness-lock-aware hold on its progress wait ended at Stage ${stage} after ${mins} minutes: ${text}`);
  if (held == null) {
    if (t.suite_hold_ended) yield set(t.key, 'suite_hold_ended=null');
    if (was != null && !said) yield ended(why);
    return;
  }
  if (was == null) {
    if (stopped) yield set(t.key, 'suite_hold_ended=true');
    else {
      if (t.suite_hold_ended) yield set(t.key, 'suite_hold_ended=null');
      yield say(t.key, 'advanced', `${t.key}: liveness-lock-aware holds its progress wait at Stage ${stage}: ${what}`);
    }
    return;
  }
  if (said) return;
  const hold = suiteHoldMs(stage);
  if (!stopped && passAt - held <= hold) return;
  yield set(t.key, 'suite_hold_ended=true');
  yield ended(stopped ? why : `past its ${hold / 60000}-minute hold, so its progress clock runs again`);
}

// A session started from a checkpoint that never ran (`why`): the interrupted build it took over is held
// again and parked (codex-attempt.mjs heldAgain). Back to triaged, its branch would get an ordinary start
// that asks for no approval.
function* parkTakeover(t, from, why) {
  const question = refusedQuestion(t, why);
  yield { ...set(t.key, ...heldAgain(from), 'running_at=null'), cause: 'outage' };
  yield { type: 'park', key: t.key, question };
  yield say(t.key, 'parked', `${t.key}: ${question}`);
}

export function* decideAdvance(s) {
  const { t, log, registry } = s;
  if (runsInCloud(t) && t.cloud) { yield { type: 'cloud', key: t.key }; return; }
  // A start that never came up (DS-1553): no log, or one holding only the pass's own preflight lines,
  // read below as a dead worker by no exit. It goes back to wait for a slot, as an environment start
  // failure rather than the ticket's, and its slot frees. Its processes are read only once every other
  // sign of a worker is missing.
  if (!log || !workerWrote(log.text)) {
    const seen = { wrote: false, live: registry.read && t.session_id ? registry.liveSids.has(t.session_id) : null, locked: !!s.locked, now: s.now };
    if (neverStarted(t, { ...seen, procs: 0 }) && neverStarted(t, { ...seen, procs: yield { type: 'session-procs', key: t.key, sid: t.session_id } })) {
      if (takeoverOf(t)) { yield* parkTakeover(t, takeoverOf(t), 'the session started from it never came up'); return; }
      const handoff = t.handoff_stage != null ? String(t.handoff_stage) : null;
      yield { ...set(t.key, 'state=triaged', 'session_id=null', 'port=null', 'running_at=null', 'spawn_failed=true', ...(handoff ? ['handoff=pending', ...HANDOFF_UNUSED] : [])), cause: 'outage' };
      yield say(t.key, 'recovered', `${t.key}: its start never came up (running since ${t.running_at ?? 'a time not recorded'}, with no pid, no worker output in its log, and no process or registry entry for session ${t.session_id}): `
        + `recorded as an environment start failure, its worker slot freed, and queued to start again${handoff ? ` at Stage ${handoff}` : ''}`);
      return;
    }
    if (!log) return;
  }
  // A session repeating the same failure is recorded, in shadow: it changes nothing the pass does with it.
  const repeat = repeatedFailure(log.text);
  if (repeat) yield { type: 'no-progress', key: t.key, repeat };
  const { h } = log;
  const live = registry.read && !!t.session_id && registry.liveSids.has(t.session_id);
  const pidOf = () => registry.sessions.find((a) => a.sessionId === t.session_id)?.pid;

  const stage = [...h.matchAll(/AUTOPILOT_STAGE:\s*(\S+)/g)].pop()?.[1];
  if (stage && stage !== t.stage) yield* setAndSay(t.key, [`stage=${stage}`], 'advanced', `${t.key} → ${stage}`);
  // A worker opens its draft PR at Stage 7 and carries on (review, Jira) before it prints DONE, and
  // only DONE records result.pr. From Stage 7 on, ask GitHub once a pass until the PR shows, and keep
  // it as draft_pr, so the status watch shows a PR opened while its worker still runs.
  if (t.draft_pr == null && t.branch && parseInt(stage ?? t.stage, 10) >= PR_STAGE) {
    const opened = yield { type: 'open-pr', key: t.key, branch: t.branch };
    if (/^\d+$/.test(opened)) yield* setAndSay(t.key, [`draft_pr=${opened}`], 'advanced', `${t.key} opened PR #${opened}`);
  }

  const { park, done, handoff, reboot, reboots } = logMarkers(h, t);
  for (const m of h.matchAll(/AUTOPILOT_NOTE:\s*(.+)/g)) yield { type: 'note', line: noteLine(t.key, m[1]) };
  for (const m of h.matchAll(/DESK_FINDING:\s*(.+)/g)) yield { type: 'finding', key: t.key, raw: m[1].trim() };

  // A worker at a usage limit (usage-limit.mjs decides; nothing here reads the event). Only a worker
  // that has neither parked nor finished, and has not answered since the limit, is acted on.
  const usage = usageLimit(log.text);
  const limit = !park && !done && !handoff && !reboot && usage.last?.kind === 'limit' && !usage.last.resumed ? usage.last : null;
  if (usage.unrecognised.length > (t.usage_unrecognised ?? 0)) {
    yield* setAndSay(t.key, [`usage_unrecognised=${usage.unrecognised.length}`], 'unrecognised', `${t.key}: ${usage.unrecognised.at(-1)}`);
    yield { type: 'finding', key: t.key, source: 'pass', raw: JSON.stringify({
      what: `usage-limit.mjs did not recognise a usage event in a worker's log: ${usage.unrecognised.at(-1)}`,
      evidence: [`ticket ${t.key}`, log.path ?? `logs/${t.key}.log`],
      fix: 'teach usage-limit.mjs this event, so the pass pauses the worker for its limit rather than falling back to the stall check',
    }) };
  }
  for (const l of usage.limits.filter((x) => x.resumed)) {
    yield { type: 'note', line: `- [${t.key}] resumed after ${limitName(l.type)}${l.resetsAt != null ? ` (reset at ${resetText(l.resetsAt)})` : ''}` };
  }
  const pausedOnLimit = t.resume_limits !== usage.limits.length && pausedOn(limit, s.now);
  // Kept by the usage-limit step only while the ticket is still running once every ticket has had its turn.
  // Waiting for a reset is not a stall either: the progress clock starts again once the hold lifts.
  const unpaused = !pausedOnLimit && !!t.usage_paused;
  if (pausedOnLimit && t.resume_limits !== usage.limits.length) yield { type: 'hold', key: t.key, limit, was: t.usage_paused, count: usage.limits.length };
  else if (unpaused) yield set(t.key, 'usage_paused=null', `progress_at=${new Date(s.now).toISOString()}`);

  // Log growth is the honest liveness signal: it comes from the harness, not from self-reporting.
  // It is not sufficient on its own: a hung call (a `codex exec`) keeps the harness writing a
  // tool_progress heartbeat every 30s, so growth that is only that heartbeat, for one call past
  // TOOL_CALL_CEILING_MS, is a hang. Its session's processes are ended, each group whole, so the hung
  // call goes with it and no other session's is touched.
  // Workers log no partial messages, so a long model turn writes nothing until its message ends: six
  // quiet passes is the margin for it. A suite under the test lock, or a wait for it, is read from the
  // worktree's processes instead, up to SUITE_WAIT_CEILING_MS.
  let wedged = false;
  // A suite wait that ended this pass under its ceiling, in ms: the progress clock was paused for it.
  let suitePaused = 0;
  const from = t.log_bytes ?? 0;
  const hung = heartbeatOnly(log.raw, from);
  const wrote = wroteSince(log.raw, from);
  // Only a live session: one that has exited is the exit handling's below, as it is with no ceiling.
  const hungOver = !!hung && hung.secs * 1000 > TOOL_CALL_CEILING_MS && !done && !handoff && !reboot && live;
  // A live worker whose only new output is waiting (heartbeats, desk-wait and with-lock.sh calls) while
  // its worktree runs a suite or waits on the test lock is waiting, not stalled. With the
  // liveness-lock-aware lever on, it holds a suite wait from the first pass that finds it so, as a quiet
  // one does, its quiet count left as it was: the progress clock is paused up to suiteHoldMs and runs
  // again past it (deadlines.mjs), and the wait's end, quiet or not, moves progress_at on by it. Off, it
  // is read as output as before, and the report says where the lever would have kept it from being
  // flagged NOT PROGRESSING.
  const pauseCap = s.lockAware ? suiteHoldMs(t.stage) : SUITE_WAIT_CEILING_MS;
  const sinceProgress = s.now - Date.parse(t.progress_at);
  const waiting = !hungOver && wrote && live && waitOnly(log.raw, from);
  // An unread process-cwd list ('cwds-unread') holds nothing, as no wait does; it is kept only to say so.
  let cwdsUnread = false;
  const readWait = (w) => { if (w === 'cwds-unread') { cwdsUnread = true; return null; } return w; };
  const lockWait = waiting && !done && !handoff && !reboot
    ? readWait(yield { type: 'suite-wait', key: t.key, worktree: t.worktree }) : null;
  // When it last wrote anything but waiting (a heartbeat, a wait call, harness bookkeeping): the restart
  // check (pass/deadlines.mjs hungFor) reads a worker with nothing else for twice its deadline as hung.
  // Only for a worker still at work: one that has ended is the exit handling's. With the registry unread,
  // as progressOf does, any output counts, so a working worker never reads as hung for want of a read.
  const output = wrote && (live || !registry.read) && !hungOver && !waiting && !done && !handoff && !reboot && !park ? [`output_at=${new Date(s.now).toISOString()}`] : [];
  const lockHeld = lockWait === 'suite' || lockWait === 'lock';
  // suite_wait_since once this pass's sets apply, what holds it, and why a hold this pass clears ended (holdLines).
  let held = t.suite_wait_since ?? null;
  let holdWhat = '';
  let endWhy = '';
  if (hungOver) {
    held = null;
    endWhy = `its worker was stopped, one ${hung.tool} call having run past the ${TOOL_CALL_CEILING_MS / 60000}-minute ceiling`;
    yield set(t.key, `log_bytes=${log.size}`, ...(t.suite_wait_since != null ? ['suite_wait_since=null'] : []));
    yield { type: 'kill', key: t.key, sid: t.session_id, pid: pidOf() };
    wedged = true;
    yield* wedgedPark(t, `one ${hung.tool} call${hung.id ? ` (${hung.id})` : ''} running for ${Math.floor(hung.secs / 60)} minutes, past the ${TOOL_CALL_CEILING_MS / 60000}-minute ceiling, with only its tool_progress heartbeat in the log`);
  } else if (lockHeld && s.lockAware) {
    held = t.suite_wait_since ?? s.now;
    holdWhat = `its only output since the last pass is waiting, ${SUITE_WAIT_TEXT[lockWait]}`;
    yield set(t.key, `log_bytes=${log.size}`, ...(t.suite_wait_since == null ? [`suite_wait_since=${s.now}`] : []));
  } else if (wrote) {
    held = null;
    endWhy = !registry.read ? 'it wrote output, read as progress with the session registry unread'
      : lockWait === 'unknown' ? 'it wrote only waiting, read as progress with its worktree\'s processes unread'
      : cwdsUnread ? 'it wrote only waiting, read as progress with its processes\' working directories unread'
      : waiting ? 'its suite and test-lock waits are over' : 'it wrote output other than waiting';
    // Only where the lever, on, would still hold it: up to its hold past the deadline.
    if (lockHeld && sinceProgress >= progressMs(t.stage) && sinceProgress < progressMs(t.stage) + suiteHoldMs(t.stage)) {
      yield waitOn(t.key, 'test-lock', `${t.key}: liveness-lock-aware (shadow) would not flag it NOT PROGRESSING: its only output since the last pass is waiting, ${SUITE_WAIT_TEXT[lockWait]}`);
    }
    if (t.suite_wait_since != null) suitePaused = Math.min(Math.max(0, s.now - t.suite_wait_since), pauseCap);
    yield set(t.key, `log_bytes=${log.size}`, 'idle_passes=0', ...output, ...(t.suite_wait_since != null ? ['suite_wait_since=null'] : []));
  } else if (pausedOnLimit) {
    // Waiting for the reset is not a stall.
    if (t.idle_passes) yield set(t.key, 'idle_passes=0');
  } else if (s.woken) {
    // A pass another worker's exit woke counts no quiet pass: six still take six intervals.
  } else {
    const idle = (t.idle_passes ?? 0) + 1;
    const stall = idle >= WEDGE_PASSES && !done && !handoff && !reboot;
    // Held since the first pass that found it so; the ceiling counts from then.
    const waitOn = stall ? readWait(yield { type: 'suite-wait', key: t.key, worktree: t.worktree }) : null;
    const since = waitOn ? (t.suite_wait_since ?? s.now) : null;
    const overCeiling = since != null && s.now - since > SUITE_WAIT_CEILING_MS;
    if (s.lockAware && since == null && t.suite_wait_since != null) suitePaused = Math.min(Math.max(0, s.now - t.suite_wait_since), pauseCap);
    yield set(t.key, `idle_passes=${idle}`, ...(since !== (t.suite_wait_since ?? null) ? [`suite_wait_since=${since}`] : []));
    held = since;
    holdWhat = waitOn ? `quiet for ${idle} passes, ${SUITE_WAIT_TEXT[waitOn]}` : '';
    endWhy = cwdsUnread ? 'its log went quiet, with its processes\' working directories unread'
      : 'its log went quiet, with no suite or test-lock wait read';
    if (waitOn && !overCeiling) {
      yield say(t.key, 'quiet', `${t.key}: quiet for ${idle} passes, ${SUITE_WAIT_TEXT[waitOn]}`);
    } else if (stall && registry.read) {
      // With no registry the worker cannot be stopped, so it is left for the next pass, never parked as stopped.
      // Free the slot. The worker's session id survives, so it can be resumed later with
      // its context intact; leaving it wedged blocks the whole batch.
      const pid = pidOf();
      if (pid) yield { type: 'kill', key: t.key, sid: t.session_id, pid };
      wedged = true;
      endWhy = 'its worker was stopped as wedged';
      yield* wedgedPark(t, overCeiling
        ? `no output for ${idle} passes, ${SUITE_WAIT_TEXT[waitOn]} for over the ${SUITE_WAIT_CEILING_MS / 60000}-minute ceiling`
        : `no output for ${idle} passes`);
    } else if (idle >= QUIET_PASSES) yield say(t.key, 'quiet', `${t.key}: quiet for ${idle} passes`);
  }
  // The exit handling below takes a worker that exited, or finished while live and is stopped.
  const exits = registry.read && (!live || !!(done || handoff || reboot));
  if (s.lockAware) {
    yield* holdLines(t, { held, what: holdWhat, why: exits && !wedged ? 'its worker exited' : endWhy, stopped: exits || wedged,
      now: s.now, passAt: s.passAt ?? s.now, stage: stage ?? t.stage });
  }

  // Screenshots the worker captured but cannot upload: one shared browser profile, so the
  // orchestrator does it, one PR at a time, and only once per ticket — and only where config §3
  // grants driving the signed-in browser. Otherwise surface it for the user once.
  // The worker prints an absolute path, but a `~/...` one must still work: node does not expand ~,
  // and an unexpanded path made the uploader exit on every pass.
  // A session started from a handoff may open the PR for screenshots an earlier session captured: the
  // directory that session printed is kept on the ticket (images_dir) when it hands off.
  const logImgDir = [...h.matchAll(/AUTOPILOT_IMAGES:\s*(\S+)/g)].pop()?.[1];
  // Where neither names one, the directory every worker is briefed to capture into (the spawn's
  // "Screenshot directory"), since a worker can save its screenshots there and never print the marker
  // (KAN-629: five PNGs, five rounds, no AUTOPILOT_IMAGES, and its cells went to the person).
  const namedImgDir = expandHome(logImgDir ?? t.images_dir ?? undefined);
  const imgDir = namedImgDir ?? ticketShotDir(t, s.stateDir);
  // A park that waits only on a check §4 Check builds names, once its worker has exited (buildParkOf):
  // recorded done below, so its screenshots go to its PR here as a DONE worker's do.
  // A park made after the computer could not run commands (hostFault) is an environment park, so its
  // words are never read as a build-only or merge-only park, nor as its lane.
  const fault = park && !wedged ? hostFault(log.text) : null;
  const built = park && !fault && !wedged && registry.read && !(t.session_id && registry.liveSids.has(t.session_id))
    ? yield { type: 'build-park', key: t.key, question: park.trim() } : null;
  // A park asking only who merges its green, clean PR (mergeParkOf): done where desk may merge it, else
  // the merge question naming the row that keeps desk from it.
  const merging = park && !fault && !built && !wedged && registry.read && !(t.session_id && registry.liveSids.has(t.session_id))
    ? yield { type: 'merge-park', key: t.key } : null;
  const mergeOnly = merging?.call === 'done' ? merging : null;
  // This round's log names the PR first: after a requeue, t.result.pr is the previous round's PR.
  const prNo = [...h.matchAll(/AUTOPILOT_DONE:[^\n]*pr=(\d+)/g)].pop()?.[1] ?? (built ? String(built.pr) : null) ?? (mergeOnly ? String(mergeOnly.pr) : null) ?? t.result?.pr;
  if (imgDir && prNo && !t.images_uploaded) {
    // A directory that is missing or holds no screenshot means no images, not a failed upload. A
    // running worker may still capture into it, so only a finished one is recorded as having none.
    const shots = (yield { type: 'shots', key: t.key, dir: imgDir }).filter((f) => SCREENSHOT_FILE.test(f));
    // A before/after pair whose two files are the same shows no change: the PR body leaves it out
    // (desk-pr screenshots.md), so it is nothing to upload.
    const same = shots.length ? yield { type: 'same-pairs', key: t.key, dir: imgDir, shots } : [];
    const changed = shots.filter((f) => !same.includes(f));
    const finished = done || built || mergeOnly;
    if (!changed.length) {
      if (finished) yield set(t.key, 'images_uploaded=none');
    } else if (!namedImgDir && (crashOf(t, prNo) || !(finished && (yield { type: 'cells', key: t.key, pr: prNo, shots })))) {
      // The briefed directory, unnamed this round, is uploaded only once its worker is finished (with no
      // marker, nothing says its screenshots are all taken) and only while the PR's body still has a
      // `_drag <file>_` cell naming one of them. It keeps every round's screenshots and the uploader
      // sends the whole directory, so a later round's PR whose cells were filled would get each asset
      // again. A body that could not be read waits for the undraft step, which reads it again. An
      // upload of it that crashed is the crashed-uploads step's, which keeps to UPLOAD_TRIES.
    } else if (s.upload.allowed) {
      // A preview-database PR's uploader posts only the files its error-page check passed (upload-batches.mjs
      // runUpload `passed`); the cells it leaves go to the undraft step, which sends them to a capture worker.
      yield { type: 'upload', key: t.key, pr: prNo, dir: imgDir };
    } else if (!t.images_reported) {
      yield set(t.key, 'images_reported=true');
      yield waitOn(t.key, 'grant', `${t.key}: screenshots for PR #${prNo} are in ${imgDir} — config §3 ${s.upload.key} is "${s.upload.perm}". ` +
        `Ask, then: DESK_UPLOAD_APPROVED=1 node ${s.upload.command} ${prNo} ${imgDir}`);
    }
  }

  // A worker still at work (or one the unread registry cannot tell apart from it): its progress time.
  if ((live || !registry.read) && !wedged && !done && !handoff && !reboot && !park) yield* progressOf(t, s.now, stage, suitePaused, unpaused);

  let stopped = '';
  if (live && (done || handoff || reboot)) {
    // Finished (or handed off, or stopped for a reboot) but hung: stop the session (it has nothing left to do) and record it below.
    const pid = pidOf();
    if (pid) yield { type: 'kill', key: t.key, sid: t.session_id, pid };
    const said = done ? 'DONE' : handoff ? 'HANDOFF' : 'REBOOT';
    stopped = pid ? ` (session still live after ${said} — stopped pid ${pid})` : ` (session still live after ${said}, no pid to stop: session ${t.session_id})`;
  } else if (live) {
    // A worker sitting on an unanswered question is waiting, not working.
    const asked = yield { type: 'open-question', key: t.key };
    if (asked) yield stepOn(t.key, `${t.key}: ${asked}`, 'answer');
    return;
  }
  if (!registry.read) return; // cannot tell — leave it alone rather than guess
  // The head its worker left: a later fix try pushes commits up to it rather than hold them (busyWorktree).
  yield { type: 'worker-head', key: t.key };

  // Exited, or finished and stopped above. Decide what it was, from the markers read above.
  // A park waiting only on a check §4 Check builds names (built, read above) is done: the undraft step builds it.
  if (reboot) {
    // Its session, branch, worktree and unpushed commits are kept, and it is not counted as a kill:
    // the spawn resumes it once the computer has restarted, or once no restart came in time (rebootReady).
    yield* setAndSay(t.key, ['state=triaged', 'resume=reboot', `resume_why=stopped for a planned reboot (${reboot})`,
      `reboot_stops=${reboots}`, `reboot_stop_at=${new Date(log.mtimeMs).toISOString()}`],
    'advanced', `${t.key} stopped for a planned reboot (${reboot}): queued to resume in its own session after the restart${stopped}`);
  } else if (built) {
    const checks = built.checks.map((x) => `"${x}"`).join(', ');
    const review = yield { type: 'pr-verdict', key: t.key, pr: String(built.pr) };
    yield {
      type: 'done', key: t.key, pr: String(built.pr), summary: `parked only on ${checks}, which §4 Check builds clears: recorded done`,
      line: `${review ? `${review}; ` : ''}PR #${built.pr} recorded done, not parked: its park waited only on ${checks} red at ${String(built.head).slice(0, 9)}, which §4 Check builds clears, so the undraft step runs \`${built.command}\`. Steps its park named as not reached (a tracker comment or transition) are left undone. The park: ${park.trim()}${stopped}`,
      // The screenshot directory the worker printed, for the undraft step's missing-shot check (shotsOf).
      sets: logImgDir ? [`images_dir=${logImgDir}`] : [],
    };
    yield* linksOnDone(t, built.pr);
  } else if (mergeOnly) {
    // The park's own words are kept as its follow-on: the steps it named for after the merge are listed
    // for the person once the PR merges (needs-you), never a reason to hold it.
    const n = mergeOnly.pr;
    const review = yield { type: 'pr-verdict', key: t.key, pr: String(n) };
    yield {
      type: 'done', key: t.key, pr: String(n), summary: `parked only on who merges PR #${n}, which desk merges: recorded done`,
      line: `${review ? `${review}; ` : ''}PR #${n} recorded done, not parked: its park waited only on #${n} merging, and #${n} is green with a clean review at ${String(mergeOnly.head).slice(0, 9)}, so the undraft step takes it out of draft and the merge driver merges it (${mergeOnly.grant}). What the park said is kept as a follow-on, listed in needs-you once #${n} merges. The park: ${park.trim()}${stopped}`,
      sets: [parkFollowOn(park, t.follow_on), 'follow_on_comment=due', ...(logImgDir ? [`images_dir=${logImgDir}`] : [])],
    };
    yield* linksOnDone(t, n);
  } else if (fault) {
    // The computer could not run commands (no space or no inodes left), so the worker's park says
    // nothing about its ticket: an environment park, requeued once the host is healthy, never a lane.
    // Its own words are not quoted, so a "lane C" said then is never read as its lane.
    yield* hostPark(t, fault, 'parked');
  } else if (park) {
    // Without the rows that let desk merge it, a merge-only park is the merge question, naming them.
    // The links the worker asked for are made now; any not made join its question, and its follow-ons
    // below (keep-links).
    const question = park.trim();
    // A review waiting on its repo's reviews subscription (desk-codex exit 76) is reported as that, naming
    // the subscription and its reset, never as a generic question (review-wait.mjs).
    const reviewWait = reviewWaitOf({ question });
    const linkNeeds = yield { type: 'settle-links', key: t.key };
    const asked = `${merging?.call === 'ask' ? `${merging.question}. The park: ${question}` : question}${linkNeeds.length ? `. ${linksLine(linkNeeds)}` : ''}`;
    // A park naming a command desk runs itself is relabelled host or follow (step-label.mjs), keeping the
    // label it had beside it (park.relabel), which an undo in the digest puts back. A merge question is theirs.
    const label = wedged || merging?.call === 'ask' ? null : yield { type: 'step-label', key: t.key, question };
    // `from`: the worker's own question, which its park file is on (the `lacks` it may give).
    yield { type: 'park', key: t.key, question: asked, from: question, ...(label ? { kind: label.kind } : {}), ...(merging?.call === 'ask' && merging.act ? { act: merging.act } : {}) };
    if (label) yield set(t.key, `park.relabel=${JSON.stringify({ id: label.id, was: label.was })}`);
    // The park and the round a requeue's fresh spawn may resume (resumeRound) are both dated by the
    // log's last write, when the worker parked, not by this pass: an answer given after the worker
    // exited and before this pass saw the park is its answer (answer.mjs saves it to the briefing,
    // and the decider and the resume read answers since these times). Only a worker's own park
    // records a round: a stalled or failed worker starts again at Stage 0.
    const parkedAt = new Date(log.mtimeMs).toISOString();
    yield set(t.key, `park.since=${parkedAt}`, `last_round=${JSON.stringify({ stage: stage ?? t.stage ?? null, question, at: parkedAt })}`);
    // A park asking only for §4 Live reads waits on the pass, which starts them in its "live reads"
    // section and settles it there.
    // So does one asking only for a §4 Host actions handler, with parameters its schema accepts.
    const read = wedged ? null : yield { type: 'live-read', key: t.key, question };
    const host = wedged || read ? null : yield { type: 'host-action', key: t.key, question };
    // One only the person's yes runs (dep-install.mjs) comes with its gate, and is asked as any park is.
    const { gate: hostGate = null, ...request } = host ?? {};
    const cleared = read ? { kind: LIVE_READ, ...read } : host ? { kind: HOST_ACTION, ...request }
      : yield { type: 'clears-when', key: t.key, question };
    const reg = yield { type: 'register', key: t.key, question, cond: cleared };
    const recommends = yield { type: 'recommends', key: t.key, question };
    // The ask gate reads the park beside its text classification, and logs both (ask-gate.mjs). Its
    // route, where it has one, is kept on the park as it was read now: the pass and the decider ask
    // the person on it.
    const gate = wedged ? null : hostGate ?? (yield { type: 'ask-gate', key: t.key, question, recommends });
    // The write it waits for the person to approve, verbatim from its park file, or what that file lacks.
    // The report carries the whole text, so Stage 6c relays it from there rather than the log.
    const approval = yield { type: 'approval', key: t.key, question };
    const approve = approval?.approve ?? null;
    const awaiting = approve ? ` — awaiting approval, ${approvalText(approve)}`
      : approval?.missing ? ` — incomplete: ${approval.missing}` : '';
    // A field its park file does not declare is logged, never a reason to refuse the park.
    const undeclared = yield { type: 'park-file', key: t.key, question };
    if (undeclared) yield say(t.key, 'inputs', `${t.key}: ${undeclared}, taken in as it is`);
    // A merge question keeps the park's words as its follow-on too, so a merge by hand still lists them.
    yield set(t.key, `park.inputs=${JSON.stringify(reg.inputs)}`, `park.clears_when=${JSON.stringify(cleared)}`,
      ...(recommends ? [`park.recommends=${JSON.stringify(recommends)}`] : []), ...(approve ? [`park.approve=${JSON.stringify(approve)}`] : []),
      ...(gate ? [`park.gate=${JSON.stringify(gate)}`] : []),
      ...(merging?.call === 'ask' ? [parkFollowOn(park, t.follow_on)] : []));
    // An answer given in that window found no park to act on (answer.mjs early_answer): applied to this
    // park now that it is recorded with its date and inputs, so its ask is answered and its grant or
    // session step recorded, as for an answer given once the ticket read parked. Asked for on every park,
    // not only where `t` holds one: `t` was read at the start of the pass, and an answer given since
    // reaches the queue file only, where the replay reads it.
    yield { type: 'early-answer', key: t.key };
    yield { type: 'keep-links', key: t.key, needs: linkNeeds.map((n) => n.why), pr: t.result?.pr };
    // Before the requeue, which moves this round's log aside.
    yield { type: 'decisions', key: t.key, pr: null };
    if (!wedged && !read && !host && !needsSession({ ...t, park: { question } }) && unnamedForcePush({ question, inputs: reg.inputs }, t.branch)
      && (yield { type: 'refuse-lease', key: t.key, question })) return;
    if (read) yield say(t.key, 'clears', `${t.key}: parked only on §4 Live reads ${read.reads.join(', ')} at ${read.head.slice(0, 9)}: each runs from the pass's clean checkout of origin/${s.read.branch} (${s.read.checkout}), never the ticket's worktree; requeued once they finish. The park: ${question}`);
    else if (host && !hostGate) yield say(t.key, 'clears', `${t.key}: parked only on §4 Host actions ${host.handler} at ${host.head.slice(0, 9)}: desk's installed handler runs on this computer, never in the ticket's worktree; requeued once it finishes. The park: ${question}`);
    else if (reg.status === 'put_off') yield say(t.key, 'putOff', `${t.key}: ${question} (put off on ${reg.entry.at.slice(0, 10)})${awaiting}`);
    else if (reviewWait && merging?.call !== 'ask') yield say(t.key, 'parked', `${t.key}: ${reviewWaitText(reviewWait, { pr: t.fix?.pr ?? t.result?.pr ?? null })}${reg.status === 'changed' ? ` — ${reg.line}` : ''}${awaiting}`);
    else yield say(t.key, 'parked', `${t.key}: ${asked}${reg.status === 'changed' ? ` — ${reg.line}` : ''}${awaiting}`);
  } else if (handoff) yield { type: 'handoff', key: t.key, said: handoff, imgs: logImgDir, stopped };
  else if (done) {
    // A DONE that names no PR (or names it as pr=#n) is recorded on the PR its branch has open, else on
    // the one open PR whose head, else title, names its key first of the key's family (namedFirst, as the
    // merge driver reads it), so result.pr, which the merge driver and desk-q read, is never left empty
    // while its PR is open. A PR that only mentions the key ("fix(DS-9): follows DS-3") is not DS-3's.
    const marked = /pr=#?(\d+)/.exec(done)?.[1] ?? null;
    const asPr = (n) => (/^\d+$/.test(String(n ?? '')) ? String(n) : null);
    let pr = marked, byName = false;
    if (!pr && t.branch) pr = asPr(yield { type: 'open-pr', key: t.key, branch: t.branch });
    if (!pr) {
      const naming = yield { type: 'open-pr-naming', key: t.key };
      const first = (Array.isArray(naming) ? naming : []).filter((p) => namedFirst(t.key, p));
      pr = first.length === 1 ? asPr(first[0]?.number) : null;
      byName = !!pr;
    }
    // A PR is a ticket's result only on the branch its worker made, opened by desk's account: another
    // person's PR (their epic roll-up, say) taken as one would get desk's fix and review tries pushed to it.
    // One the worker did not report, found open on its branch, is simply not recorded. One found by the key
    // it names is on a head the worker may not have made (a cloud session's), so it is judged by who opened
    // it alone, and is not recorded where that could not be read.
    const owner = pr ? yield { type: 'pr-owner', key: t.key, pr } : null;
    const foreign = !pr ? null
      : byName ? (owner?.author ? notOwnPr(t, { ...owner, branch: null }, s.logins) : `who opened PR #${pr} could not be read`)
      : notOwnPr(t, owner, s.logins);
    if (foreign && !marked) pr = null;
    else if (foreign) {
      yield { type: 'decisions', key: t.key, pr: null };
      yield { type: 'park', key: t.key, act: 'drop', question: foreignQuestion(pr, foreign) };
      yield say(t.key, 'parked', `${t.key}: its worker reported PR #${pr}, which is not its own (${foreign}): parked, not recorded done`);
      return;
    }
    // A DONE short of Stage 7 on its open PR is not done (stoppedShort). Whether the PR is open is read
    // with whose it is. Unread, it stops short too: only a PR read merged or closed lets the DONE stand,
    // and waiting on a read that never succeeds (a PR number not in the repo) would hold the ticket running.
    // A clean verdict at the PR's head, covering all the ticket's work, is what the stages between lead to,
    // posted by an earlier session: the ticket is at the PR stages, whatever stage this session named last,
    // and no handoff is left to start.
    let reached = stage ?? t.stage, moved = [];
    if (pr && stopsShort(t, stage, s) && (!owner || owner.state === 'OPEN')) {
      if (!(yield { type: 'clean-at-head', key: t.key, pr })) {
        yield* stoppedShort(t, { stage, pr, said: done.trim(), at: new Date(log.mtimeMs).toISOString(), unread: !owner });
        return;
      }
      reached = `${PR_STAGE}/9`;
      moved = [`stage=${reached}`, 'handoff=null'];
    }
    // A Stage 7 session that finishes with its PR in conflict with the base has not brought the base in
    // (issue-1669): parked naming the conflict, not recorded done, and the pass sends it to a conflict
    // fix try (pass.mjs). A fix try's own DONE is the fix tries' to judge.
    if (pr && parseInt(reached, 10) === PR_STAGE && !(t.fix && !t.fix.finished)) {
      const conflict = yield { type: 'pr-conflict', key: t.key, pr };
      // The GitHub mirror's copy predates the session's finish, and a fresh one is asked for: neither
      // recorded done nor parked until a pass can read it.
      if (conflict?.unread) {
        yield say(t.key, 'quiet', `${t.key}: finished with PR #${pr}, whose copy in the GitHub mirror predates the finish — whether it conflicts with its base is read next pass, before it is recorded done`);
        return;
      }
      // The mirror's copy is GitHub answering it has no such PR: parked naming that, as a refresh would
      // only store the same answer and leave the ticket neither done nor parked on every pass.
      if (conflict?.gone) {
        const question = `its worker reported PR #${pr}, which is not on GitHub in this repo (${conflict.gone}): not recorded done. Check the PR number its worker said (${done.trim()})`;
        yield { type: 'decisions', key: t.key, pr: null };
        yield { type: 'park', key: t.key, question };
        yield say(t.key, 'parked', `${t.key}: ${question}`);
        return;
      }
      if (conflict) {
        const question = `${STAGE7_CONFLICT} PR #${pr} conflicts with ${conflict.base}, and its Stage 7 session finished without bringing ${conflict.base} in (it said: ${done.trim()}): not recorded done. It goes to a conflict fix try, which merges ${conflict.base} in, resolves the conflict, runs the targeted suites and pushes`;
        yield { type: 'decisions', key: t.key, pr: null };
        yield { type: 'park', key: t.key, act: 'conflict', question };
        yield set(t.key, `last_round=${JSON.stringify({ stage: reached ?? null, question, at: new Date(log.mtimeMs).toISOString() })}`,
          // The conflict step reads the PR from the ticket, where no Stage 7 round has recorded it.
          ...(moved.length ? [...moved, `draft_pr=${pr}`] : []));
        yield say(t.key, 'parked', `${t.key}: ${question}`);
        return;
      }
    }
    // A finished ticket sent back later (a spec check, a spine rejected) is rework: from Stage 0, not
    // the stage its last handoff named.
    // A capture try's said= names each screen it could not take and why: kept whole (result.done.said), as
    // the summary's 200 characters cut all but the first few (fix-tries.mjs captureTry). Written as JSON,
    // so a said= opening with a bracket is never parsed by queue.mjs as JSON and refused.
    const said = /\bsaid=(.*)$/.exec(done.trim())?.[1]?.trim();
    // Steps that wait on the merge (follow_on=), kept for needs-you once the PR merges.
    const follow = followOnIn(done);
    if (follow.repaired) yield say(t.key, 'recovered', `${t.key}: repaired follow_on on its DONE marker (${follow.repaired}): ${follow.raw}`);
    if (follow.error) yield say(t.key, 'recovered', `${t.key}: ${unreadableFollowOn(follow.raw)} (${follow.error}), nothing kept; on its row and in the digest`);
    // The ticket keeps an unreadable field until a later DONE reads, so its row and the digest say it.
    const unreadable = follow.error ? [`follow_on_unreadable=${JSON.stringify({ raw: follow.raw, error: follow.error, at: new Date(s.now).toISOString() })}`]
      : t.follow_on_unreadable ? ['follow_on_unreadable=null'] : [];
    // The review the line states is the verdict on the PR at its head, whatever the marker says; the
    // worker's own words follow it.
    const review = pr ? yield { type: 'pr-verdict', key: t.key, pr } : null;
    // A review try sent in place of a Stage 7 or 4b session (fix-tries.mjs emptySevenTry) is followed by the
    // stage its try names, in a fresh session, rather than recorded done.
    if (pr && t.fix && !t.fix.finished && t.fix.then) {
      yield { type: 'then-stage', key: t.key, pr, stage: String(t.fix.then), line: `${review ? `${review}; its worker said: ` : ''}${done.trim()}${stopped}` };
      return;
    }
    // Finished with no PR because the default branch already has the fix: its tracker close is owed (pass/tracker-done.mjs).
    const fixed = pr ? null : alreadyFixedIn(done);
    const early = moved.length ? `; its log's last stage is ${stage}, but PR #${pr}'s review is clean at its head, so it is recorded at Stage ${PR_STAGE}` : '';
    yield { type: 'done', key: t.key, pr, summary: done.trim(), line: `${review ? `${review}; its worker said: ` : ''}${done.trim()}${early}${stopped}`, sets: [
      ...moved,
      ...(fixed ? [`already_fixed=${JSON.stringify(fixed)}`, 'tracker_done=due'] : []),
      ...(said ? [`result.done=${JSON.stringify({ said: cutText(said, 2000) })}`] : []),
      ...earlyDoneOff(t),
      // An upload step kept for an earlier PR of this ticket is dropped: it names a PR that will not merge.
      ...(follow.steps.length ? [`follow_on=${JSON.stringify([...deskSteps(t.follow_on, pr), ...follow.steps])}`] : staleUploadsOff(t, pr)),
      ...unreadable,
    ] };
    yield* linksOnDone(t, pr);
  } else if (limit && !wedged && t.session_id && t.resume_limits !== usage.limits.length) {
    // Exited at a usage limit, PR open or not: a headless worker ends its session there rather than
    // waiting for the reset, often mid-edit. It stays running, reported paused, until the limit lifts,
    // then is resumed in its own session on its own login, never failed or taken as done. Once per
    // limit: a resume that
    // ends before the model answers, with no new rejection, leaves the same count of limits in the log,
    // and is then handled as any other exit below rather than resumed on every pass.
    // One whose endpoint subscription's credit is used up is queued to resume at once instead, as that
    // credit can be weeks from its reset: it holds no worker slot while it waits, and it is no candidate
    // to start until the credit is back (credit-waits.mjs).
    const paused = `usage_paused=${JSON.stringify({ type: limit.type, resets_at: limit.resetsAt })}`;
    if (creditKind(limit.type) && pausedOn(limit, s.now)) {
      const why = `exited at ${limitName(limit.type)}${untilText(limit)}`;
      yield* setAndSay(t.key, ['state=triaged', 'resume=usage', `resume_why=${why}`, `resume_limits=${usage.limits.length}`, paused],
        'paused', `${t.key} ${why}: its worker slot is free, and it resumes in its own session once the credit is back`);
    } else if (yield { type: 'lifted', key: t.key, limit }) {
      const why = `exited at ${limitName(limit.type)}, which lifted (${liftedHow(limit, s.now)})`;
      yield* setAndSay(t.key, ['state=triaged', 'resume=usage', `resume_why=${why}`, `resume_limits=${usage.limits.length}`, ...(limitModel(limit.type) ? [paused] : [])],
        'advanced', `${t.key} ${why}: queued to resume in its own session`);
    }
  } else {
    // Stopped at the per-worker budget, often with its work done and not yet committed: resumed once
    // in its own session (budget_resumed names it) with BUDGET_RESUME_USD more, not counted as a kill,
    // to commit, push and finish its stage. A second stop in that session parks, naming the budget and
    // what the worktree holds.
    if (!wedged && t.session_id && budgetStop(log.text, s.budget)) {
      const ceiling = t.approved_lane_c ? `its approved debugging budget ($${APPROVED_LANE_C_USD})` : `the per-worker budget (${s.budget?.usd ? `$${s.budget.usd}, ` : ''}${WORKER_BUDGET_ROW})`;
      if (t.budget_resumed !== t.session_id) {
        yield* setAndSay(t.key, ['state=triaged', 'resume=budget', `resume_why=stopped at ${ceiling}`, `budget_resumed=${t.session_id}`],
          'advanced', `${t.key} stopped at ${ceiling}: queued to resume once in its own session with $${BUDGET_RESUME_USD} more, to commit, push and finish its stage`);
        return;
      }
      const dirty = yield { type: 'uncommitted', key: t.key };
      const where = t.worktree ?? '(none recorded)';
      const left = dirty == null ? `its worktree ${where} may hold uncommitted work (git status could not be read)`
        : dirty > 0 ? `its worktree ${where} holds uncommitted work (${dirty} changed file(s))`
          : `its worktree ${where} holds no uncommitted work, but may hold unpushed commits on ${t.branch}`;
      const why = `stopped at ${ceiling} again after its one resume with $${BUDGET_RESUME_USD} more, and ${left}. Commit and push it by hand, or ${t.approved_lane_c ? '' : 'raise the budget and '}requeue it with queue.mjs requeue ${t.key}`;
      yield { type: 'decisions', key: t.key, pr: null };
      yield { type: 'park', key: t.key, act: 'requeue', question: why };
      yield say(t.key, 'parked', `${t.key}: ${why}`);
      return;
    }
    // A session whose round wrote no session event, only a line, and whose process exited non-zero:
    // claude refused to start, as on a preflight skipped on a fingerprint match. Where a probe start fails
    // the same way it is an environment outage: the ticket goes back to where it stood before the start,
    // not resumed and not failed. A resume goes back to wait to resume as it was (`resumed_as`, written
    // with this round's log_bytes); a fresh session to no session, a handoff to its handoff_stage. A
    // resumed session with no record of how is left to the paths below.
    const resumedAs = t.resumed_as && t.resumed_as.log_bytes === t.log_bytes ? t.resumed_as : null;
    const refused = !wedged && t.session_id && t.log_bytes != null && (resumedAs || !t.resumes)
      ? startFailure(Buffer.from(log.raw ?? log.text ?? '').subarray(t.log_bytes).toString()) : null;
    if (refused) {
      const code = yield { type: 'exit-code', key: t.key };
      const handoffAt = !resumedAs && t.handoff_stage != null ? String(t.handoff_stage) : null;
      // Its Go subscription refused the start after the pass recorded it running (worker-endpoint.mjs
      // runWorker): it made no session, so it goes back the same way, and the next start check waits for Go.
      const goWait = waitsForGo(refused);
      if (code != null && code !== 0 && (goWait || (yield { type: 'outage', key: t.key, said: refused, stage: handoffAt }))) {
        if (!resumedAs && takeoverOf(t)) { yield* parkTakeover(t, takeoverOf(t), `the session started from it was refused (${refused})`); return; }
        if (goWait) yield say(t.key, 'advanced', `${t.key}: its start was refused, so it waits: ${refused}`);
        const back = resumedAs ? [`resume=${resumedAs.resume ?? 'pending'}`, `resumes=${resumedAs.resumes ?? 'null'}`, 'resumed_as=null']
          : ['session_id=null', ...(handoffAt ? ['handoff=pending', ...HANDOFF_UNUSED] : [])];
        yield { ...set(t.key, 'state=triaged', 'port=null', ...back), cause: 'outage' };
        return;
      }
    }
    // Killed mid-run, PR open or not: resumed in its own session by the spawn, ahead of new
    // tickets, unless config §3b refuses another resume.
    const killed = !wedged && !endedNormally(log.text) && t.session_id ? (log.mtimeMs < s.bootMs ? REBOOT : DIED) : null;
    // A Codex build cannot be resumed (codex-attempt.mjs): it is never queued to resume.
    const codex = killed ? codexAttemptOf(t) : null;
    const stop = killed && !codex ? resumeRefusal(s.resume, t, killed) : null;
    // A log written in the last two minutes, since this computer started, is a worker the registry
    // has not caught up with, not a dead one: resuming it would put two processes on one session.
    if (killed && killed !== REBOOT && s.now - log.mtimeMs < FRESH_LOG_MS) {
      yield say(t.key, 'quiet', `${t.key}: not in the session registry, but its log was written in the last 2 minutes — left running, checked again next pass`);
      return;
    }
    // A Codex build whose process is gone with no exit record was interrupted: it waits with its
    // worktree kept for inspection. One with an exit code ended on its own, and fails below as any
    // worker that left no marker.
    if (codex) {
      const code = yield { type: 'exit-code', key: t.key };
      if (code == null) {
        const question = interruptedQuestion(t);
        yield { type: 'decisions', key: t.key, pr: null };
        yield { type: 'park', key: t.key, question, killed: true };
        yield say(t.key, 'parked', `${t.key}: ${question}`);
        return;
      }
    }
    if (killed && !stop && !codex) {
      yield* setAndSay(t.key, ['state=triaged', 'resume=pending', `resume_why=${killed}`], 'advanced', `${t.key} killed before it finished (${killed}): queued to resume`);
      return;
    }
    // A Codex build that said it failed (codex-worker.mjs failed) built nothing to publish, so an open PR
    // on its branch (a rebuild requeued with its PR kept) is an earlier worker's, never this one's done.
    if (errorSubtype(log.text) === 'codex_failed') {
      const code = yield { type: 'exit-code', key: t.key };
      yield { type: 'decisions', key: t.key, pr: null };
      yield { type: 'fail', key: t.key, why: `its Codex build failed (${workerEnd(log.text)}, ${exitText(code)})`, tail: ` — check ${log.path}`, subtype: 'codex_failed' };
      return;
    }
    // No marker is not evidence of failure. A worker can do everything and exit without
    // announcing it. Ask GitHub what actually exists before believing the silence. An open PR
    // means a PR exists, NOT that the review posted or that it merged — verify those separately.
    const pr = yield { type: 'open-pr', key: t.key, branch: t.branch ?? '' };
    const prOpen = /^\d+$/.test(pr);
    // A fix that holds the merge is the exception: the person's instruction, or a migration rename try.
    // An open PR says nothing about whether it was carried out, and done would close the fix that holds
    // the merge (merge-driver.sh instruction_held) and, for a rename, spend its one try (renamesFix).
    const held = !t.fix?.finished && ['instruction', 'renames'].includes(t.fix?.kind) ? t.fix.kind : null;
    if (prOpen && !held && stopsShort(t, stage, s)) yield* stoppedShort(t, { stage, pr, said: 'nothing: it printed no marker', at: new Date(log.mtimeMs).toISOString() });
    else if (prOpen && !held) {
      const review = yield { type: 'pr-verdict', key: t.key, pr };
      yield { type: 'done', key: t.key, pr, summary: 'completed without printing a marker', line: `${review ? `${review}; ` : ''}PR #${pr} (no marker printed — PR exists on GitHub; verify its merge state)`, sets: [...staleUploadsOff(t, pr), ...earlyDoneOff(t)] };
    } else {
      yield { type: 'decisions', key: t.key, pr: null };
      if (prOpen) {
        const why = held === 'renames'
          ? `its worker ended with no marker, so the migrations PR #${pr} names may not be updated to their base's new names (${(t.fix.renames ?? []).map((r) => `${r.old} → ${r.new}`).join(', ') || 'see its fix'}), and the PR stays held from merging. Requeue it for a new worker on the same renames — check ${log.path}`
          : `its worker ended with no marker, so your instruction on PR #${pr} may not be carried out, and the PR stays held from merging. Requeue it for a new worker on the same instruction — check ${log.path}`;
        yield { type: 'park', key: t.key, act: 'requeue', question: why };
        yield say(t.key, 'parked', `${t.key}: ${why}`);
      } else if (stop?.fail) {
        const code = yield { type: 'exit-code', key: t.key };
        yield { type: 'fail', key: t.key, why: `killed before it finished (${killed}), with no marker and no open PR on ${t.branch} (${workerEnd(log.text)}, ${exitText(code)}). ${stop.fail}`, tail: ` — check ${log.path}`, killed: true };
      } else if (stop?.park) {
        yield { type: 'park', key: t.key, act: 'requeue', question: stop.park, killed: true };
        yield say(t.key, 'parked', `${t.key}: ${stop.park}`);
      } else if (hostFault(log.text)) {
        // Stopped when the computer could not run commands: the host's fault, not the ticket's.
        yield* hostPark(t, hostFault(log.text), 'stopped');
      } else {
        const code = yield { type: 'exit-code', key: t.key };
        yield { type: 'fail', key: t.key, why: `exited with no marker and no open PR on ${t.branch}${limit ? `, last seen at ${limitName(limit.type)}${limit.resetsAt != null ? ` (resets ${resetText(limit.resetsAt)})` : ''}` : ''} (${workerEnd(log.text)}, ${exitText(code)})`, tail: ` — check ${log.path}`, subtype: errorSubtype(log.text) };
      }
    }
  }
}

// A running worker's progress time (progress_at, ISO) and what it was read from (progress_sha: its
// worktree's HEAD and its branch's pushed head). Progress is a stage change, a new commit or a push, never
// log growth alone, so a hung call that heartbeats into the log still ages. `paused` is a suite wait that
// ended this pass under its ceiling, which the clock does not count; `restarted`, a usage hold that
// lifted this pass, has already started it again at `now`. The deadline sweep reads both
// (pass/deadlines.mjs, the progress wait). A read that fails changes nothing but a stage change.
function* progressOf(t, now, stage, paused, restarted) {
  const read = yield { type: 'progress', key: t.key };
  const was = t.progress_sha && typeof t.progress_sha === 'object' ? t.progress_sha : null;
  const sha = read?.head ? { head: read.head, pushed: read.pushed ?? null } : was;
  const moved = (stage != null && stage !== t.stage) || !Number.isFinite(Date.parse(t.progress_at))
    || (!!read?.head && (!was || was.head !== sha.head || was.pushed !== sha.pushed));
  const at = restarted ? null : moved ? now : paused ? Math.min(now, Date.parse(t.progress_at) + paused) : null;
  const fields = [
    ...(at != null && new Date(at).toISOString() !== t.progress_at ? [`progress_at=${new Date(at).toISOString()}`] : []),
    ...(sha && JSON.stringify(sha) !== JSON.stringify(was) ? [`progress_sha=${JSON.stringify(sha)}`] : []),
  ];
  if (fields.length) yield set(t.key, ...fields);
}

// The issue links a ticket recorded done asked for: made, and any not made park it (park-links).
function* linksOnDone(t, pr) {
  const needs = yield { type: 'settle-links', key: t.key };
  yield { type: 'park-links', key: t.key, needs, pr };
}

// ---- the usage limit -----------------------------------------------------
// A paused worker holds the batch while it is still running once every ticket has had its turn. A
// preflight the limit refused holds it through the queue's usage_hold, kept across passes until the
// limit lifts. A hold whose limit has lifted holds nothing, and spawns and resumes go ahead as normal.
// A started worker paused at a limit, or waiting to resume after one, never moves to another Claude login
// (moving work off a Claude subscription at its cap circumvents its usage limit, under Anthropic's
// terms): one on a login other than the one new sessions start on (repoLogin, the repo's
// subscription), a Claude login an older desk stored as `fallback` included, waits for its own login's
// reset without holding the batch. One on repoLogin waits for its limit, and the batch with it. The one
// move is the fallback order's, to an endpoint provider (chainTo below): its worktree is committed and a fresh
// session starts at the stage it stopped in, from a handoff built from its transcript (move-handoff.mjs;
// where none can be built, from its handoff stage), as queue.mjs requeue sends a paused worker whose
// process is gone (requeue --end-paused ends a live one first). A moved worker's limit is noted for the
// login it left (usage-probe.mjs noteLimit), so no probe of that login runs before the reset its worker
// was paused until.
//
// The snapshot:
//   tickets    the queue's tickets, by key
//   holds      the workers the advance step found paused: { key, limit, was, login }
//   waiting    the tickets that exited at a limit and wait to resume their own session: { key, login }
//   stored     the queue's usage_hold, or null
//   preLogin   the login a stored preflight hold ran on
//   repoLogin  the login new sessions start on: only a limit there holds the batch
//   chainTo    { vendor, label }: the endpoint provider (OpenCode Go or another, machine.mjs vendorKind)
//              and its subscription's label where the fallback order (pass/limit-chain.mjs) would send
//              new coding work there now, else null: while a limit on repoLogin holds the batch, a
//              worker paused on that login, or waiting there to resume, moves to a fresh session that
//              starts on that provider. No paused worker ever moves to Codex, which only builds, nor an
//              unfinished fix try, which the order never takes: it waits to resume its session.
//   claudeStill  the fallback order's record says Claude's limit on repoLogin still stands (pass.mjs
//              CLAUDE_STILL): nothing moves onto that login, as while a limit there holds the batch
//   now        the time, in ms
//
// Actions, beside `set` and `report`:
//   move-login {key, from, limit, to, label}  -> requeue's line when the worker went to a fresh session on
//              the endpoint provider the fallback order names (`to` its vendor word, `label` its
//              subscription), else null;
//              once it went, `limit` (the one it was paused at, null when not known) is noted for `from`
//   keep-holds {keys}          the paused workers' holds still running, which hold the pass's spawns
//   lifted {limit, login}      -> whether the limit on that login has lifted
//   usage-hold {hold}          the batch's hold: { type, resetsAt, preflight, login }
export function* decideUsageLimit(s) {
  // A ticket a pass from before this left waiting to move to another login (`login_move`) resumes its own
  // session on its own login instead, as one that exited at the limit does; the field goes from every ticket.
  for (const t of Object.values(s.tickets)) {
    if (t.login_move == null) continue;
    const from = t.login_move.from ?? 'its own';
    const waiting = t.state === 'triaged' && !!t.session_id;
    yield set(t.key, 'login_move=null', ...(waiting ? ['resume=usage', `resume_why=was waiting to move off login ${from}, which desk no longer does`] : []));
    if (waiting) yield say(t.key, 'advanced', `${t.key}: no longer moved off login ${from}: it resumes its own session there`);
  }
  const { repoLogin } = s;
  const modelOnly = (limit) => !!limitModel(limit?.type);
  // -> true when the ticket went to a fresh session on the order's endpoint provider `to` (chainTo); a
  // requeue refused leaves it as it was.
  function* move(key, from, was, paused, limit, to) {
    // Recorded paused first, as queue.mjs requeue reads it to take the worker as paused at a limit.
    if (paused) yield paused;
    // An endpoint subscription's credit limit is not noted for the Claude login the worker leaves.
    const out = yield { type: 'move-login', key, from, limit: creditKind(limit?.type) ? null : limit, to: to.vendor, label: to.label };
    if (out == null) return false;
    // Marked as the order's move, so only an endpoint provider takes its next start (pass/limit-chain.mjs chainTakes).
    yield set(key, `login_moved.to=${to.vendor}`);
    yield say(key, 'advanced', `${key}: ${was} on login ${from.name ?? from.dir}: moved to a fresh session on ${to.label}, the fallback while Claude is at its limit (${out})`);
    return true;
  }
  const running = [];
  for (const h of s.holds) {
    if (s.tickets[h.key]?.state !== 'running') {
      if (s.tickets[h.key]?.usage_paused && !((modelOnly(h.limit) || creditKind(h.limit.type)) && s.tickets[h.key]?.resume === 'usage')) yield set(h.key, 'usage_paused=null');
      continue;
    }
    running.push(h);
  }
  // The batch's hold, read before any move: only a limit on the login new sessions start on holds it,
  // and a worker there never moves. While that login is held nothing moves onto it, as a fresh session
  // there could not run: each worker waits on its own login, as before.
  const stored = s.stored;
  const pre = stored?.preflight ? { key: stored.preflight, limit: { type: stored.type ?? 'unknown', resetsAt: stored.resets_at ?? null }, login: s.preLogin } : null;
  const modelLimits = [...(s.modelLimits ?? []), ...[...(pre ? [pre] : []), ...running].filter((h) => modelOnly(h.limit)).map((h) => ({ ...h.limit, login_dir: h.login?.dir }))];
  const nextModel = (model, login) => workerModel(model, modelLimits, login, s.now);
  let holding = null;
  // An endpoint subscription's credit limit is that subscription's, not the login's: it holds only its worker.
  for (const h of [...(pre ? [pre] : []), ...running]) {
    if (creditKind(h.limit.type) || fableOnly(h.limit)) continue;
    if (sameLogin(repoLogin, h.login) && !(yield { type: 'lifted', limit: h.limit, login: h.login })) { holding = h; break; }
  }
  const holds = [];
  // Held on the repo's Claude login with the fallback order on an endpoint provider: the workers there move to it.
  const blocked = !!holding || !!s.claudeStill;
  const fixing = (key) => !!(s.tickets[key]?.fix && !s.tickets[key].fix.finished);
  // A worker on an endpoint subscription or Codex keeps the pass's Claude folder on its row: paused there,
  // it is at its own vendor's limit, a Token Pass credit one included, and keeps its session.
  const onVendor = (key) => !!(s.tickets[key]?.login?.go || s.tickets[key]?.login?.codex);
  const toChain = (key, login) => (blocked && s.chainTo && sameLogin(repoLogin, login) && !fixing(key) && !onVendor(key) ? s.chainTo : null);
  for (const h of running) {
    if (modelOnly(h.limit)) {
      const model = nextModel(s.tickets[h.key]?.model, h.login);
      if (model && (yield { type: 'resume-model', key: h.key, model, limit: h.limit, login: h.login })) {
        yield say(h.key, 'advanced', `${h.key}: ${limitName(h.limit.type)}${untilText(h.limit)}: queued to resume on ${model} on the same login`);
        continue;
      }
      holds.push(h);
      continue;
    }
    const mark = h.was?.type !== h.limit.type || h.was?.resets_at !== h.limit.resetsAt
      ? set(h.key, `usage_paused=${JSON.stringify({ type: h.limit.type, resets_at: h.limit.resetsAt })}`) : null;
    const go = toChain(h.key, h.login);
    if (go && (yield* move(h.key, h.login, `paused on ${limitName(h.limit.type)}${untilText(h.limit)}`, mark, h.limit, go))) continue;
    // Marked already when the move was tried; desk-q reads the mark to show the ticket paused.
    holds.push(go && mark ? { ...h, marked: true } : h);
  }
  for (const w of s.waiting ?? []) {
    const t = s.tickets[w.key];
    if (modelOnly(t?.usage_paused)) continue;
    const go = toChain(w.key, w.login);
    if (!go) continue;
    // The limit it exited at, where its pause was marked: noted for its login once it moves.
    const limit = t?.usage_paused?.resets_at != null ? { type: t.usage_paused.type, resetsAt: t.usage_paused.resets_at } : null;
    if (t?.state === 'triaged') yield* move(w.key, w.login, 'waiting to resume its session after a usage limit', null, limit, go);
  }
  yield { type: 'keep-holds', keys: holds.map((h) => h.key) };
  for (const h of holds) {
    yield say(h.key, 'paused', `${h.key} on ${limitName(h.limit.type)}${untilText(h.limit)}, ${resumeText(h.limit)}`);
    // desk-q reads this to show the ticket paused rather than at its stage.
    if (!h.marked && (h.was?.type !== h.limit.type || h.was?.resets_at !== h.limit.resetsAt)) {
      yield set(h.key, `usage_paused=${JSON.stringify({ type: h.limit.type, resets_at: h.limit.resetsAt })}`);
    }
  }
  if (holding) yield { type: 'usage-hold', hold: { type: holding.limit.type, resetsAt: holding.limit.resetsAt, preflight: holding === pre ? pre.key : null, login: holding.login } };
  else if (pre && fableOnly(pre.limit)) yield say(null, 'advanced', 'The Fable-only refusal does not hold other models. Fable stays prohibited.');
  else if (pre && !sameLogin(repoLogin, pre.login)) yield say(null, 'advanced', `${limitName(pre.limit.type)} on login ${pre.login.name} no longer holds the batch, as this repo's subscription is another: spawns go ahead`);
  else if (pre && modelOnly(pre.limit) && nextModel('opus', pre.login)) yield say(null, 'advanced', `${limitName(pre.limit.type)} holds only that model: workers use ${nextModel('opus', pre.login)} on the same login`);
  else if (pre) yield say(null, 'advanced', `${limitName(pre.limit.type)} lifted (${liftedHow(pre.limit, s.now)}): spawns and resumes go ahead`);
}

function* setAndSay(key, fields, list, line) { yield set(key, ...fields); yield say(key, list, line); }
