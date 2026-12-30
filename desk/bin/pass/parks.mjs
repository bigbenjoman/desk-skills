// Every park and hold a pass settles, as decisions: parks whose condition cleared (and those waiting on
// the base, after the base sync), person-step holds, date holds, outside blockers, outside holds, and
// merge holds on the person's steps. Each runs where its section of the pass runs, so each is its own
// decision, called there.
//
// A decision that needs a read only some cases make (a clears-when check, whether a blocker landed), or
// the result of a write, is a generator (pass/run-phase.mjs runSteps): it yields the read or write as an
// action, and what the action's handler returns is what the yield gives back. The rest are plain
// functions run by runPhase. None starts a process, calls git, gh or Jira, or writes the queue: the
// handlers that do are pass.mjs's.
//
// Actions, beside the shared `set` and `report` ({ type, key, ... }; "->" is what the handler returns):
//   merge-park {key, cond}        -> the park asks only who merges its PR: {call, pr, head, grant}, or null
//   check {key, cond}             -> the clears-when check (clears-when.mjs checkCond): {holds, note} or {error}
//   wait {key, cause, line}       a line for the person this pass, said once however many steps say it
//   own-merged {key}              -> {pr: the ticket's own merged PR, or null, open, earlier}, or {error} where
//                                    unread (own-merge.mjs)
//   assign-back, post-once        the end of a routed step's route (route-steps.mjs withdrawRoute)
//   tail-after-merge {key}        -> false where its after-merge steps were not requeued (tailAfterMerge)
//   other-merged {key, pr}        -> {why, at, others, covered?} where PR pr is not the ticket's own (shared.mjs
//                                    notOwnPr) and the ticket holds no work of its own (pr itself, recorded on
//                                    it, is not; nor commits changing only files pr changed, which `covered`
//                                    names), `at` when pr merged, `others` the tickets it names instead of
//                                    this one (namesOthers); else null, or {error} where unread
//   drop-worktree {key}           -> what became of its worktree, a line for the report, or null with none
//   write {key, fields}           -> whether the queue write was recorded
//   requeue {key}                 -> queue.mjs requeue's {ok, out}
//   lift-put-off {key, question}  -> not-now.mjs clearPutOff's {ok, why}
//   front {key}                   move the ticket to the front of the queue
//   park {key, question, kind?}   park the ticket, on that park kind where one is named
//   date-line {line}              a line of the report's date-hold list
//   epic-line {line}              a line of the report's epic list
//   read-blockers {keys}          -> {unread, why}: keys' blockers read from Jira into their triage records
//   triage {keys}                 -> each key's triage record, read again
//   epic-merged {key}             -> whether epic key's batch recorded its epic PR merged
//   other-repo {key}              -> whether key's Jira Repository is another configured repo
//   landed {key}                  -> intake.mjs blockerTruth(key) on the default branch: {landed, onBase, open}
//   unpromoted {key, into}        -> intake.mjs unpromotedBase(key, into): the branch key merged into instead, and its promotion PR into `into`
//   landed-here {key}             -> whether key is in another configured repo, or landed on the default branch
//   db-exists {key, names}        -> {missing: the names the Postgres container does not list}, or {error}
import {
  HELD_PREFIX,
  IDLE_RECHECK_MS,
  UNPROMOTED_AFTER_MS,
  UNTIL_PREFIX,
  badLabelText,
  capacityHold,
  containerSubtasks,
  dateHeld,
  dateHoldOf,
  deferredChild,
  deferredMovable,
  doneOnPr,
  holdsKept,
  inheritedBlockers,
  isHeld,
  leftPark,
  mergedCurrent,
  mergedTailPr,
  needsSession,
  noDbPark,
  passRuns,
  personStep,
  promotionWords,
  spinePark,
  stepLabel,
  stoppedHold,
  ticketDbs,
  untilHeld,
} from '../batch-state.mjs';
import {
  RESTATE_MS,
  describeCond,
  recorded,
  restateLapsed,
} from '../clears-when.mjs';
import { cutText } from '../cut-text.mjs';
import {
  closedUnlanded,
  isEpic,
  openLanded,
  splitOwnEpic,
} from '../desk-q-eta.mjs';
import { keysOf } from '../desk-q-model.mjs';
import {
  redraftable,
  unrunFields,
} from '../fix-tries.mjs';
import {
  describeUntil,
  parseUntil,
  untilMet,
} from '../hold-until.mjs';
import { INTAKE_EVERY_MS } from '../intake.mjs';
import { mergeAfterState, mergeOrderLift } from '../merge-lifts.mjs';
import { blockersOf, isBaseRedRepair } from '../queue-states.mjs';
import { personMoves } from '../wait-graph.mjs';
import { tryLabel } from './fix-tries.mjs';
import { LOCK_PARK_KIND } from './lock-requests.mjs';
import { withdrawRoute } from './route-steps.mjs';
import {
  LINKS_MADE,
  deskSteps,
  foreignParkPr,
  openPrLine,
  ownWords,
  parkFollowOn,
  say,
  set,
  stepWait,
} from './shared.mjs';

// ---- parks whose condition cleared ---------------------------------------------
// A park that recorded what clears it (clears-when.mjs) is checked each pass, and settled once that
// holds, as the recovery rules say and with no model: closed out where the ticket's own PR merged, whatever
// its question says, left for a person on lane C or a lane D parked at triage on its design, requeued
// otherwise. A check that cannot run leaves the park as it is.
//
// A claimed ticket is released only by the claims loop, once its session is idle and its worktree
// clean, so a condition that holds never hands it to a worker under a live session. A ticket left in a
// finished feature batch is the person's to move, whatever its earlier park waited on.
// A park the ask gate asks the person on (park.gate, ask-gate.mjs routeOf) is theirs, whatever its
// condition: never requeued off it until they answer (settleClear's answered park), only closed out.
const clearable = (t) => {
  const c = t.park?.clears_when;
  return !(t.state !== 'parked' || isHeld(t) || spinePark(t) || leftPark(t) || t.park?.claim?.session || !recorded(c) || passRuns(c.kind));
};
const gateAsked = (t, s) => !!t.park?.gate?.asked && !s.answered?.has(t.key);
// "base contains <branch>" is checked after the base sync, so the pass that syncs the base also
// requeues what waited on it ("parks waiting on the base").
const BASE_CONTAINS = 'base-contains';

// A park whose unreadable clears-when no restate reached in time (a decider that never came, or a
// session that left it) is the person's: recorded none, so the digest and needs-you list it. Not while
// the batch is on a usage hold: no decider starts then (supervisor.mjs decide), and the supervisor
// restarts the hour for each one it could not hand a decider, so it lapses only once one could run.
//
// The snapshot: tickets, passAt (when the pass started, in ms), dry, usageHold (the queue's usage_hold).
export function decideLapsedRestates(s) {
  if (s.dry || s.usageHold) return [];
  return Object.values(s.tickets).filter((x) => x.state === 'parked' && restateLapsed(x.park?.clears_when, s.passAt)).flatMap((t) => [
    set(t.key, `park.clears_when=${JSON.stringify({ kind: 'none' })}`),
    say(t.key, 'clears', `${t.key}: unreadable clears-when "${t.park.clears_when.text}" not restated within ${RESTATE_MS / 60000} minutes: recorded as none, to wait for an answer`),
  ]);
}

// Each clearable park in turn: those on "base contains" where `onBase`, every other one where not. A hold for
// capacity waits on no condition, so it is only closed out.
//
// The snapshot: tickets, onBase, dry, putOff (the keys whose park the person put off with not-now), passAt
// (when the pass started, ISO), answered (the keys whose briefing holds an answer saved since their park,
// other than a not-now), routeNote (whether §3 jira-others or jira-comment lets desk tell a routed step's
// person it is no longer needed).
export function* decideClears(s) {
  for (const t of Object.values(s.tickets)) {
    if (clearable(t) && (t.park.clears_when.kind === BASE_CONTAINS) === s.onBase) yield* settleClear(t, s);
    else if (!s.onBase && capacityHold(t)) yield* settleCapacity(t);
    else if (!s.onBase && foreignOf(t)) yield* settleForeign(t, foreignOf(t), s);
  }
}
// A park on "its PR #X is not its own" (shared.mjs foreignQuestion) records no clears-when: one parked
// before a "PR #X merged" park was settled as done by #X never would. Once #X has merged, with no work
// of the ticket's own beside it, #X did it: done by #X, as such a park is below. Otherwise (#X did other
// tickets' work, doneInstead, say), or where either read fails, it stays the person's, as it was, and nothing is said.
const foreignOf = (t) => (t.state !== 'parked' || isHeld(t) || spinePark(t) || leftPark(t) || t.park?.claim?.session || recorded(t.park?.clears_when)
  ? null : foreignParkPr(t.park?.question));
function* settleForeign(t, n, s) {
  const r = yield { type: 'check', key: t.key, cond: { kind: 'pr-merged', pr: n } };
  if (r.error || !r.holds) return;
  const other = yield { type: 'other-merged', key: t.key, pr: n };
  if (other?.why && !doneInstead(t, other)) yield* doneByOther(t, n, other, `PR #${n} merged`, s);
}
// The tickets a merged PR (`other`, the other-merged read) did instead of ticket t, whose own work is still to
// do, or null. A red base's repair is done by whichever PR turned the base green.
const doneInstead = (t, other) => (other?.why && other.others?.length && !isBaseRedRepair(t) ? other.others : null);
// The write that records ticket t done by PR #n, not its own: `other` is { why, at } (#n's merge, kept as
// the ticket's own, so what is held behind it is released), `said` ends its summary. Every other step
// that records a ticket done by another's PR writes these same fields (pass/repair-superseded.mjs).
export const doneByFields = (t, n, other, said) => ['state=done', 'park=null', 'handoff=null', 'handoff_stage=null', 'resume=null',
  ...(t.result?.pr != null ? ['result.pr=null'] : []), ...(t.draft_pr != null ? ['draft_pr=null'] : []), ...(other.at ? [`merged_at=${other.at}`] : []),
  `done_by=${JSON.stringify({ pr: Number(n), why: other.why })}`, `result.summary=done by PR #${n}, not its own ${said}`];
// Ticket t recorded done by PR #n, not its own (`other`, the other-merged read), with no worker. #n stays
// out of result.pr (a not-its-own park's, cleared), which the PR status step would read as not its own,
// and #n's merge is recorded as the ticket's, so what is held behind it is released.
function* doneByOther(t, n, other, what, s) {
  if (yield { type: 'write', key: t.key, fields: doneByFields(t, n, other, `(${other.why}): "${what}" holds`) }) {
    const wt = s.dry ? null : yield { type: 'drop-worktree', key: t.key };
    const beside = other.covered ? `, and ${other.covered}` : ' with no work of its own beside it';
    yield say(t.key, 'done', `${t.key}: "${what}" holds, and #${n} is not its own (${other.why})${beside}: recorded done by #${n}, no worker spawned${wt ? `; ${wt}` : ''}`);
  }
}
// A ticket held for capacity whose own PR merged has nothing left to hold back: the hold ends and it is
// recorded done. Any other stays held until queue.mjs release, as does one sent back for more work since.
function* settleCapacity(t) {
  const own = yield { type: 'own-merged', key: t.key };
  if (own.error) { yield say(t.key, 'clears', `${t.key}: held for capacity, and whether its own PR merged could not be read (${own.error}): left held`); return; }
  if (own.pr == null || own.earlier) return;
  if (own.open != null) { yield say(t.key, 'clears', `${t.key}: held for capacity, and its PR #${own.pr} merged, but its PR #${own.open} is still open: left held`); return; }
  if (yield { type: 'write', key: t.key, fields: [...doneOnPr(own.pr, { summary: `closed out: its PR #${own.pr} merged while it was held for capacity` }), 'handoff=null', 'resume=null'] }) {
    yield say(t.key, 'done', `${t.key}: its PR #${own.pr} merged while it was held for capacity: hold ended, recorded done`);
  }
}
// Why a worker never takes park t, for its line: its lane, or a question naming a step no worker may take.
const sessionWhy = (t) => (['C', 'D'].includes(t.lane) ? `it is lane ${t.lane}` : 'its park names a step no worker may take');
function* settleClear(t, s) {
  const c = t.park.clears_when;
  const cond = describeCond(c);
  // Asked of the person by the ask gate and not answered: only a merge of its own PR settles it.
  const asked = gateAsked(t, s);
  if (asked && c.kind === 'push-ok') return;
  // A lane left for a person never has its push made for it.
  if (c.kind === 'push-ok' && needsSession(t)) { yield say(t.key, 'clears', `${t.key}: "${cond}" not tried, since ${sessionWhy(t)}: left parked for a person`); return; }
  // A merge question whose rows now let desk merge its green, clean PR (mergeParkOf) is done on it, as
  // the harvest records one: the undraft step and the merge driver take it from there.
  const merges = asked ? null : yield { type: 'merge-park', key: t.key, cond: c };
  if (merges?.call === 'done') {
    yield set(t.key, ...doneOnPr(merges.pr, { summary: `parked only on who merges PR #${merges.pr}, which desk now merges: recorded done` }),
      // Steps desk made alone (link and upload steps) do not hold the park's words: those are added after them.
      ...(t.follow_on?.length > deskSteps(t.follow_on).length ? [] : [parkFollowOn(ownWords(t.park.question), t.follow_on)]), 'follow_on_comment=due');
    const review = yield { type: 'pr-verdict', key: t.key, pr: String(merges.pr) };
    yield say(t.key, 'done', `${t.key}: ${review ? `${review}; ` : ''}PR #${merges.pr} recorded done, no longer parked: its park waited only on #${merges.pr} merging, #${merges.pr} is green with a clean review at ${String(merges.head).slice(0, 9)}, and desk may now undraft and merge it (${merges.grant})`);
    return;
  }
  const r = yield { type: 'check', key: t.key, cond: c };
  const unread = () => say(t.key, 'clears', `${t.key}: could not check "${cond}" (${r.error}): left parked`);
  if (asked && !r.holds) { if (r.error) yield unread(); return; }
  // A park the person has answered since it parked is theirs settled: its check usually measures what
  // the answered worker is about to do (a sign-off the worker writes, a check its push turns green), so
  // one that does not hold yet is not waited on, or the answer never reaches a worker. Not a lane left
  // for a person, nor a done ticket waiting on links only the person makes: no worker acts on either.
  if (!r.holds && s.answered?.has(t.key) && c.kind !== LINKS_MADE && !needsSession(t)) {
    const why = r.error ? `could not be checked (${r.error})` : r.never ? `can never hold (${r.never})` : `does not hold yet${r.note ? ` (${r.note})` : ''}`;
    yield* requeueCleared(t, null, `${t.key}: answered since its park, so "${cond}", which ${why}, no longer holds it`, s);
    return;
  }
  // A park on a blocker that holds only the merge (merge_after) never holds the build: built now, once.
  const again = t.prev_park?.clears_when?.kind === 'ticket-done' && t.prev_park.clears_when.ticket === c.ticket;
  if (!r.holds && c.kind === 'ticket-done' && keysOf(t.merge_after).includes(c.ticket) && !needsSession(t) && !again) {
    const what = `${c.ticket} holds only this ticket's merge, not its build: build now through to the PR; the merge driver holds the merge until ${c.ticket} is Done`;
    yield* requeueCleared(t, what, `${t.key}: parked on "${cond}", which holds only its merge`, s);
    return;
  }
  if (r.error) { yield unread(); return; }
  // A condition that can never hold no longer moves by itself: recorded none, so needs-you puts the park
  // to the person with why (park.stale).
  if (r.never) {
    yield set(t.key, `park.clears_when=${JSON.stringify({ kind: 'none' })}`, `park.stale=${r.never}`);
    yield say(t.key, 'clears', `${t.key}: "${cond}" can never hold (${r.never}): recorded as none, to wait for an answer`);
    return;
  }
  // A condition that says how far it has got (an Actions run in progress) is reported as waited on.
  if (!r.holds) { if (r.note) yield say(t.key, 'clears', `${t.key}: waiting on "${cond}" (${r.note}): left parked`); return; }
  const what = r.note ? `${cond}, ${r.note}` : cond;
  // "ticket <KEY> done" holds on Jira alone: KEY Done there with a PR of it still open closes nothing. One
  // item names that PR (the reconcile step's words, so it is said once), and the park waits. Where git
  // cannot say whether KEY has an open PR, it is left parked too.
  if (c.kind === 'ticket-done') {
    const truth = yield { type: 'landed', key: c.ticket };
    if (truth?.open?.length) {
      yield stepWait(c.ticket, openPrLine(c.ticket, truth.open[0], s.repo));
      yield say(t.key, 'clears', `${t.key}: "${cond}" holds in Jira, but ${c.ticket}'s PR #${truth.open[0]} is still open: left parked`);
      return;
    }
    if (truth?.onBase == null) {
      yield say(t.key, 'clears', `${t.key}: "${cond}" holds in Jira, but whether ${c.ticket} has a PR still open could not be read: left parked`);
      return;
    }
  }
  // A done ticket parked only on links the pass did not make (parkLinks) goes back to done on its PR.
  if (c.kind === LINKS_MADE && !asked) {
    yield set(t.key, 'state=done', 'park=null', ...(c.pr ? [`result.pr=${c.pr}`] : []));
    const review = c.pr ? yield { type: 'pr-verdict', key: t.key, pr: String(c.pr) } : null;
    yield say(t.key, 'done', `${t.key}: ${review ? `${review}; ` : ''}${what}, each read on Jira: recorded done again${c.pr ? ` on PR #${c.pr}` : ''}, no longer parked`);
    return;
  }
  // Its own PR's merge is read before whose park it is: merged, nothing its question asks for is left to do.
  const own = yield { type: 'own-merged', key: t.key };
  if (own.error) {
    yield say(t.key, 'clears', `${t.key}: "${what}" holds, but whether its own PR merged could not be read (${own.error}): left parked`);
    return;
  }
  if (own.open != null) {
    yield say(t.key, 'clears', `${t.key}: "${what}" holds and its PR #${own.pr} merged, but its PR #${own.open} is still open: left parked`);
    return;
  }
  // No worker takes this one, so it is never requeued, not even for its after-merge steps: recorded done, and
  // the pass's Done step moves it in Jira. A merge from before it was sent back for more work ends nothing here.
  const theirs = asked || needsSession(t);
  if (own.pr != null && !(theirs && own.earlier)) {
    const route = yield* withdrawRoute(t, own.pr, s);
    if (!route.ok) { yield say(t.key, 'clears', `${t.key}: "${what}" holds and its PR #${own.pr} merged, but ${route.why}: left parked, tried again next pass`); return; }
    // Its ticket not done in Jira: the after-merge steps are still to run. One whose Jira could not be read
    // is left parked, not recorded done.
    if (!theirs && own.pr === mergedTailPr(t) && (yield { type: 'tail-after-merge', key: t.key }) !== false) {
      if (route.said) yield say(t.key, 'clears', `${t.key}: "${what}" holds and its PR #${own.pr} merged${route.said}`);
      return;
    }
    if (yield { type: 'write', key: t.key, fields: doneOnPr(own.pr, { summary: `closed out: ${what}, and its PR #${own.pr} merged` }) }) {
      yield say(t.key, 'clears', `${t.key}: "${what}" holds and its PR #${own.pr} merged: recorded done${route.said}`);
    }
    return;
  }
  if (asked) return;
  if (theirs) {
    yield say(t.key, 'clears', `${t.key}: "${what}" holds, but ${sessionWhy(t)}: left parked for a person, never requeued for a headless worker`);
    return;
  }
  // A fix try parked before its worker started was drafted from the PR as it read then, and the park
  // is what changed since: it is dropped, not spawned, as fixTryStale drops one whose PR moved, and the
  // ticket is done on its PR again, so the PR's reading drafts the try it needs now. A person's call
  // (gaps, an instruction, a review sent back) and a renames try are theirs, so they still spawn.
  const f = t.fix;
  if (f && !f.finished && !f.started && f.pr != null && redraftable(f)) {
    if (yield { type: 'write', key: t.key, fields: [`fix.finished=${s.passAt}`, `fix.ended=parked before its worker started, and "${what}" holds`,
      ...unrunFields(t, f), 'state=done', 'park=null', 'handoff_stage=null', `result.pr=${f.pr}`] }) {
      yield say(t.key, 'clears', `${t.key}: "${what}" holds: its ${tryLabel(f)} on PR #${f.pr}, parked before its worker started, is dropped, and the PR is read again for what it needs now`);
    }
    return;
  }
  // "PR #X merged" on another branch's or author's PR, with no work of the ticket's own (no PR, no commit
  // past the base): #X did it. Requeued, its worker could only report #X, which is not its own, and park
  // again, so it is done by #X instead, with no worker. #X stays out of result.pr, which the PR
  // status step would read as not its own. A ticket with work of its own waits on #X as a prerequisite,
  // and is requeued as before. So is one whose #X names other tickets and not this one (doneInstead). Parked
  // on #X again after a requeue made once #X had merged, it is the person's, or each pass would send it
  // round again; a requeue made before then (an answer, a person's) was not on that merge.
  if (c.kind === 'pr-merged' && !c.repo) {
    const other = yield { type: 'other-merged', key: t.key, pr: c.pr };
    if (other?.error) { yield say(t.key, 'clears', `${t.key}: "${what}" holds, but whether #${c.pr} is its own could not be read (${other.error}): left parked`); return; }
    const others = doneInstead(t, other);
    if (others) {
      const names = `#${c.pr} names ${others.slice(0, 3).join(', ')} and not ${t.key}`;
      const prev = t.prev_park?.clears_when;
      const beforeMerge = Date.parse(t.prev_park?.requeued_at ?? '') < Date.parse(other.at ?? '');
      if (prev?.kind === 'pr-merged' && !prev.repo && Number(prev.pr) === Number(c.pr) && !beforeMerge) {
        const stale = `${names}, and it parked on #${c.pr} again after it was requeued on that merge`;
        yield set(t.key, `park.clears_when=${JSON.stringify({ kind: 'none' })}`, `park.stale=${stale}`);
        yield say(t.key, 'clears', `${t.key}: "${what}" holds, but ${stale}: recorded as none, to wait for an answer`);
        return;
      }
      yield* requeueCleared(t, what, `${t.key}: "${what}" holds, and ${names}, so its own work is still to do`, s);
      return;
    }
    if (other?.why) { yield* doneByOther(t, c.pr, other, what, s); return; }
  }
  yield* requeueCleared(t, what, `${t.key}: "${what}" holds`, s);
}
// Ticket t requeued off its park, the report line led by `lead`. `what` is the condition that held,
// recorded for the next worker's briefing (writeBrief), so it acts on the result; null for a park the
// person answered, whose answer the briefing already carries.
function* requeueCleared(t, what, lead, s) {
  const wasPutOff = s.putOff.has(t.key);
  const rq = yield { type: 'requeue', key: t.key };
  if (rq.ok && what) yield set(t.key, `cleared=${JSON.stringify({ what })}`);
  // A park on its lock (lock-exit-resume) that cleared: requeued at the front like any cleared park, its
  // resume starts as the same run, keeping its handoff counters (pass.mjs recordRunning's spawn reads
  // lock_resume), so the exit counts as no handoff.
  const lock = what && t.park?.clears_when?.kind === LOCK_PARK_KIND ? t.park.clears_when : null;
  if (rq.ok && lock) yield set(t.key, `lock_resume=${JSON.stringify({ pool: lock.pool, at: s.passAt })}`);
  // A park put off with not-now that clears is no longer put off: the same question parked again is
  // asked, and desk-needs-you no longer lists it under Put off.
  let lifted = '';
  if (rq.ok && wasPutOff && !s.dry) {
    const cl = yield { type: 'lift-put-off', key: t.key, question: t.park.question };
    lifted = cl.ok ? ', its not-now entry lifted' : `, but its not-now entry could not be lifted (${cl.why})`;
  }
  yield say(t.key, 'clears', rq.ok ? `${lead}: requeued${lifted}` : `${lead}, but the requeue was refused (${String(rq.out).split('\n').pop()}): left parked`);
}

// ---- parks claiming no database --------------------------------------------
// A worker that parks saying its worktree has no database of its own (batch-state.mjs noDbPark) is
// checked against the container: where setup recorded the ticket's per-ticket database (t.database) and
// the container lists it, the park is a question the machine answers, so the ticket is requeued saying
// the database exists (cleared.what), never handed to the person; its next briefing names the database
// and §4 Database migrate (start-local.mjs databaseBrief). Otherwise the result is recorded on the park
// (park.db_check), so it is checked once and the decider's presort, which leaves an unchecked one to this
// step, sorts it as any other park. A read that fails is tried again on the next pass, up to
// DB_READ_TRIES passes (park.db_read_errors), as a container that is restarting answers soon. A second
// such park right after a requeue that named the database is not requeued again: it is the person's.
//
// The snapshot: tickets, dry, container (the Postgres container §4 Local database names, or null), noDb
// (why no per-ticket database is made, or null: health.mjs perTicketDb). Actions: db-exists {key, names}
// -> {missing: [names the container does not list]} or {error}.
export const DB_READ_TRIES = 3;
const dbCheckable = (t) => t.state === 'parked' && !isHeld(t) && !spinePark(t) && !leftPark(t) && !t.park?.claim?.session && !needsSession(t)
  && !t.park?.db_check && noDbPark(t.park?.question);
export function* decideDbParks(s) {
  for (const t of Object.values(s.tickets)) {
    if (!dbCheckable(t)) continue;
    const names = ticketDbs(t.database);
    const record = (found, why) => set(t.key, `park.db_check=${JSON.stringify({ found, why, at: s.passAt })}`);
    const why = s.noDb ? `${s.noDb}, so no per-ticket database is made`
      : !s.container ? 'no Postgres container is named'
        : !names.length ? 'setup recorded no per-ticket database for it'
          : noDbPark(t.prev_park?.question) ? 'it parked on its database again after a requeue that named it'
            : null;
    if (why) {
      if (!s.dry) yield record(false, why);
      yield say(t.key, 'clears', `${t.key}: parked saying it has no database, and ${why}: left parked, to wait for an answer`);
      continue;
    }
    const r = yield { type: 'db-exists', key: t.key, names };
    // Only a read that lists every name requeues. One with no answer, or an error, is tried again on the
    // next pass, and left for the person once DB_READ_TRIES passes in a row have failed.
    if (!Array.isArray(r?.missing)) {
      const tries = (Number(t.park?.db_read_errors) || 0) + 1;
      const what = `the container ${s.container} could not be read (${r?.error ?? 'no answer'})`;
      if (tries < DB_READ_TRIES) {
        if (!s.dry) yield set(t.key, `park.db_read_errors=${tries}`);
        yield say(t.key, 'clears', `${t.key}: parked saying it has no database, and ${what}: tried again next pass (${tries} of ${DB_READ_TRIES})`);
        continue;
      }
      if (!s.dry) yield record(false, `${what}, ${tries} passes in a row`);
      yield say(t.key, 'clears', `${t.key}: parked saying it has no database, and ${what}, ${tries} passes in a row: left parked, to wait for an answer`);
      continue;
    }
    if (r.missing.length) {
      const what = `${r.missing.join(', ')} is not in the container ${s.container}`;
      if (!s.dry) yield record(false, what);
      yield say(t.key, 'clears', `${t.key}: parked saying it has no database, and ${what}: left parked, to wait for an answer`);
      continue;
    }
    const what = `its per-ticket database ${names.join(', ')} exists in the container ${s.container}, and its worktree's §4 Database URL variables point at it`;
    yield* requeueCleared(t, what, `${t.key}: parked saying it has no database, but ${names.join(', ')} exists in ${s.container}`, s);
  }
}

// ---- person-step holds ---------------------------------------------------
// Holds are set at admit, but what counts as the person's step can change after it (a Person-step or
// Person-input labels row set, a label added in Jira, a step named in ben_steps), so every pass reads
// each open blocker in no batch again (personStep) before spawning. A full hold (held_outside) on one
// that is now a step of the person's holding only the merge becomes a merge-only gate (merge_after), and
// a ticket with no hold left is released to spawn in this pass. The step decides here, not triage's
// blocker_needs call: a ticket is held outside on a blocker that is no input step only because triage
// called it 'build' (or `true`, written before the calls), so a call that outranked the step would keep
// every such ticket held. A step the build reads carries a Person-input label (personStep 'build'),
// which keeps the hold. The one way back: a not-yet-started ticket's merge-only gate on a blocker that
// has since gained a Person-input label becomes a full hold again (decidePersonInputs, read after).
//
// The snapshot of both: tickets, triage (each ticket's triage record by key, null where unread),
// stepLabels, inputLabels (config §4 Person-step and Person-input labels), dry.
// outsideStepOf is also stuck-time's person-wait read (pass.mjs), with a snapshot of tickets and the labels.
const openOutside = (s, rec, p) => (s.tickets[p] ? null : (Array.isArray(rec?.blockers) ? rec.blockers : []).find((b) => b?.key === p && b.category !== 'done') ?? null);
export const outsideStepOf = (s, rec, p) => { const b = openOutside(s, rec, p); return b ? personStep(b, rec, s.stepLabels, s.inputLabels) : null; };
export function decidePersonSteps(s) {
  const out = [];
  // A capacity hold ends only on queue.mjs release: nothing here re-parks or releases it.
  for (const t of Object.values(s.tickets).filter((x) => isHeld(x) && x.held_outside && !capacityHold(x))) {
    const rec = s.triage[t.key] ?? null;
    // Only keys still in held_by: a person's release (held_by=null) leaves held_outside behind, and a
    // stale key there is no hold to lift (a date hold set since would be released on it).
    const holding = blockersOf(t);
    const steps = keysOf(t.held_outside).filter((p) => holding.includes(p) && outsideStepOf(s, rec, p) === 'merge');
    if (!steps.length) continue;
    const what = steps.map((p) => `RECLASSIFIED ${t.key}: ${p} is a person step: build now, merge after`);
    if (s.dry) { out.push(...what.map((l) => dateLine(`${l} (dry run)`))); continue; }
    const by = holding.filter((p) => !steps.includes(p));
    const outside = keysOf(t.held_outside).filter((p) => !steps.includes(p));
    const mergeAfter = [...new Set([...keysOf(t.merge_after), ...steps])];
    if (by.length) out.push(set(t.key, `held_by=${by.join('|')}`, `held_outside=${outside.join('|') || 'null'}`, `merge_after=${mergeAfter.join('|')}`));
    else out.push(set(t.key, 'state=triaged', 'park=null', 'held_by=null', 'held_outside=null', `merge_after=${mergeAfter.join('|')}`), { type: 'front', key: t.key });
    out.push(...[...what, by.length ? `person-step hold: ${t.key}: still held behind ${by.join(', ')}` : `person-step hold: ${t.key}: RELEASED`].map(dateLine));
  }
  return out;
}
// Not yet started: triaged, or held, and never given a worktree. Read after decidePersonSteps' writes,
// so a ticket both change keeps the step just moved to its merge gate.
export function decidePersonInputs(s) {
  const out = [];
  for (const t of Object.values(s.tickets).filter((x) => keysOf(x.merge_after).length && !x.worktree && (x.state === 'triaged' || isHeld(x)) && !capacityHold(x))) {
    const rec = s.triage[t.key] ?? null;
    const inputs = keysOf(t.merge_after).filter((p) => outsideStepOf(s, rec, p) === 'build');
    if (!inputs.length) continue;
    const line = `person-step hold: ${t.key}: ${inputs.join(', ')} now labelled as a person's input (config §4 Person-input labels), so the build waits for ${inputs.length === 1 ? 'it' : 'them'}: HELD again`;
    if (s.dry) { out.push(dateLine(`${line} (dry run)`)); continue; }
    const by = [...new Set([...blockersOf(t), ...inputs])];
    const outside = [...new Set([...keysOf(t.held_outside), ...inputs])];
    const mergeAfter = keysOf(t.merge_after).filter((p) => !inputs.includes(p));
    const others = by.filter((p) => !inputs.includes(p));
    out.push({ type: 'park', key: t.key, kind: 'hold', question: `${HELD_PREFIX}: blocked by ${by.join(', ')} — starts once ${inputs.join(', ')} ${inputs.length === 1 ? 'is' : 'are'} Done in Jira${others.length ? ` and ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} no longer holding it` : ''}` });
    // A date hold waits behind these, and is read again once they release it (queue.mjs hold).
    out.push(set(t.key, `held_by=${by.join('|')}`, `held_outside=${outside.join('|')}`, `merge_after=${mergeAfter.join('|') || 'null'}`, ...(dateHeld(t) ? ['held_label=null'] : [])));
    out.push(dateLine(line));
  }
  return out;
}

// ---- date holds ----------------------------------------------------------
// A triaged ticket whose triage record carries a blocked-until-YYYY-MM-DD label is held until that day
// on this machine's local date, then goes back to triaged in its place in the queue. One whose label's
// date cannot be read is held for the person, who fixes the label or lets it start. A held ticket is
// read against its labels on every pass, so a label fixed, moved or taken away moves its hold with it.
// held_label keeps the label a hold was for, and survives a release, so a ticket the person let start
// is not held on that label again.
//
// The snapshot: tickets, triage (as for person-step holds), today (batch-state.mjs localDay), dry.
export function decideDateHolds(s) {
  const holds = (h) => h && (h.bad || h.until > s.today);
  const out = [];
  for (const t of Object.values(s.tickets)) {
    const held = dateHeld(t);
    if (!held && t.state !== 'triaged') continue;
    const rec = s.triage[t.key] ?? null;
    // Labels not read yet (a triage running again, or its Jira read failed): a held ticket keeps the label
    // it was held on.
    const want = Array.isArray(rec?.labels) && !rec.facts_error ? dateHoldOf(rec.labels) : held;
    if (held && holds(want) && want.label === held.label) continue;
    if (held && !holds(want)) {
      if (s.dry) { out.push(dateLine(`date hold (dry run): ${t.key}: would release it`)); continue; }
      out.push(set(t.key, 'state=triaged', 'park=null', 'held_label=null'));
      out.push(dateLine(`date hold: ${t.key}: ${want ? `${want.until} has come` : 'no longer labelled blocked-until'}; RELEASED`));
      continue;
    }
    if (!holds(want) || (!held && t.held_label === want.label)) continue;
    const why = want.bad
      ? `${HELD_PREFIX}: ${badLabelText(want.label)}`
      : `${HELD_PREFIX}: blocked until ${want.until} (label ${want.label}) — starts on that date by itself`;
    if (s.dry) { out.push(dateLine(`date hold (dry run): ${t.key}: would hold it: ${why}`)); continue; }
    out.push({ type: 'park', key: t.key, kind: 'date', question: why });
    out.push(set(t.key, `held_label=${want.label}`));
    if (held) out.push(dateLine(`date hold: ${t.key}: now held on its label ${want.label}`));
  }
  return out;
}

// ---- deferred children ---------------------------------------------------
// In an epic batch, a child whose triage record carries the deferred label is recorded `deferred`, so
// until it is through it holds no epic PR and no new start of it is made here (batch-state.mjs deferredChild). One
// not started and not parked is moved to the standing batch (queue.mjs transfer); a move refused (the
// standing batch not running, a sibling held behind it) is said and tried again next pass. One already
// started, or parked, stays where it is. One whose label is taken away is a child again. Labels not read
// (a triage running again, or its Jira read failed) leave it as it is.
//
// The snapshot: epicOn (an epic batch not in feature mode), tickets, triage, dry.
// Its read: move-standing {key} -> { ok, out } from queue.mjs transfer <key> standing.
export function* decideDeferred(s) {
  if (!s.epicOn) return;
  for (const t of Object.values(s.tickets)) {
    const rec = s.triage[t.key] ?? null;
    if (!Array.isArray(rec?.labels) || rec.facts_error) continue;
    if (!stepLabel(rec.labels, ['deferred'])) {
      if (t.deferred && !s.dry) yield set(t.key, 'deferred=null');
      continue;
    }
    if (!deferredChild({ ...t, deferred: true })) continue;
    const movable = deferredMovable({ ...t, deferred: true });
    if (s.dry) {
      if (!t.deferred || movable) yield dateLine(`deferred (dry run): ${t.key}: would stop it holding the epic PR${movable ? ' and move it to the standing batch' : ''}`);
      continue;
    }
    if (!t.deferred) yield set(t.key, 'deferred=true');
    if (!movable) {
      if (!t.deferred) yield dateLine(`deferred: ${t.key} carries the deferred label, so it holds no epic PR; it stays in this batch, ${t.state === 'parked' ? 'parked' : 'already started'}`);
      continue;
    }
    const r = yield { type: 'move-standing', key: t.key };
    yield dateLine(`deferred: ${t.key} carries the deferred label, so it holds no epic PR; ${r?.ok ? 'MOVED to the standing batch'
      : `not moved to the standing batch (${String(r?.out ?? 'no answer').split('\n').pop()}), tried again next pass`}`);
  }
}

// ---- waits only the epic PR meets ----------------------------------------
// In an epic batch, a child parked until a commit is on the default branch (`commit <sha> on main`: a
// sibling "Done and on main") whose commit is already on the base waits on the epic PR, which is what
// takes it there. It is recorded `promotion_wait=<sha>`, so it holds no epic PR (batch-state.mjs
// epicChildren). A wait on a commit not on the base, or on another branch, still holds it. A commit not
// read leaves the record as it is.
//
// The snapshot: epicOn, defaultBranch, tickets, dry.
// Its read: on-base {sha} -> true | false, or null where it could not be read.
export function* decidePromotionWaits(s) {
  if (!s.epicOn) return;
  for (const t of Object.values(s.tickets)) {
    const c = t.state === 'parked' ? t.park?.clears_when : null;
    const sha = c?.kind === 'commit-on' && c.branch === s.defaultBranch ? String(c.sha) : null;
    const had = t.promotion_wait == null ? null : String(t.promotion_wait);
    if (had === sha) continue;
    const on = sha ? yield { type: 'on-base', sha } : false;
    if (on == null) continue;
    if (s.dry) { if (on) yield dateLine(`promotion wait (dry run): ${t.key}: would stop it holding the epic PR`); continue; }
    if (on) {
      yield set(t.key, `promotion_wait=${sha}`);
      yield dateLine(`promotion wait: ${t.key} waits for ${sha} on ${s.defaultBranch}, which is on the base already, so only the epic PR meets it: it holds no epic PR`);
    } else if (had) yield set(t.key, 'promotion_wait=null');
  }
}

// ---- condition holds -----------------------------------------------------
// A ticket queue.mjs hold --until holds is released, back to triaged in its place in the queue, once
// its condition is met: another repo has N running, or a time has passed (hold-until.mjs). Nobody is
// asked. One whose condition cannot be read stays held, for the person (desk-q holdOf).
// A blocker hold that took one over (a blocker link, a person input) keeps held_until, and the release
// once its blockers go leaves the ticket triaged with it: held on its condition again, as a date hold is
// read again from its label, unless that is met or cannot be read.
//
// The snapshot: tickets, now (ms), runningOf(slug) (borrow.mjs liveRunning), dry.
export function decideUntilHolds(s) {
  const out = [];
  for (const t of Object.values(s.tickets)) {
    if (t.state === 'triaged' && t.held_until && !t.worktree && !blockersOf(t).length) {
      const p = parseUntil(t.held_until);
      if (p.ok && !untilMet(p.cond, s)) {
        const question = `${UNTIL_PREFIX}${t.held_reason ?? 'held'} — starts by itself once ${describeUntil(p.cond)}`;
        if (s.dry) { out.push(dateLine(`until hold (dry run): ${t.key}: would hold it again: ${question}`)); continue; }
        out.push({ type: 'park', key: t.key, kind: 'until', question });
        out.push(dateLine(`until hold: ${t.key}: released from its blockers, held again until ${describeUntil(p.cond)}`));
      } else if (!s.dry) out.push(set(t.key, 'held_until=null', 'held_reason=null'));
      continue;
    }
    const h = untilHeld(t);
    if (!h || h.bad || !untilMet(h.cond, s)) continue;
    if (s.dry) { out.push(dateLine(`until hold (dry run): ${t.key}: would release it`)); continue; }
    out.push(set(t.key, 'state=triaged', 'park=null', 'held_until=null', 'held_reason=null'));
    out.push(dateLine(`until hold: ${t.key}: ${describeUntil(h.cond)}; RELEASED`));
  }
  return out;
}

// ---- outside blockers ----------------------------------------------------
// The views of a triage record's blockers that the outside-blocker steps read, against the queue's
// `tickets` and the batch's `epic`.
// A link to the ticket's own epic, its parent epic or this batch's, never holds it: ticket-facts.mjs
// leaves it out of `blockers` (own_epic_blockers), and a record written before that is split here.
function blockerViews(tickets, epic) {
  const ownEpicSplit = (rec) => splitOwnEpic(rec?.blockers, rec?.epic?.key, epic);
  return {
    ownEpicOf: (rec) => [...new Set([...(Array.isArray(rec?.own_epic_blockers) ? rec.own_epic_blockers : []), ...ownEpicSplit(rec).own])],
    outsideOf: (rec) => (Array.isArray(rec?.blockers)
      ? ownEpicSplit(rec).blockers.filter((b) => !(b.key in tickets) && b.category !== 'done')
        .map((b) => ({ key: b.key, category: b.category, ...('assignee' in b ? { assignee: b.assignee } : {}) }))
      : null),
    // Its blockers Done under a resolution that ships nothing (closedUnlanded), in no batch or in this one
    // with no merged PR: no hold on one ever lifts by itself, so each link is raised once as a triage item
    // (wont_do_link, read by needs-you), and the record is read again while one is until the link is gone.
    // null when unread.
    wontDoOf: (rec) => (Array.isArray(rec?.blockers)
      ? ownEpicSplit(rec).blockers.filter((b) => !tickets[b.key]?.merged_at && closedUnlanded(b)).map((b) => b.key)
      : null),
    // A blocker in no batch read Done with no resolution or resolution date read (a record from before
    // they were, or a read that failed): read again once, or one closed without landing is never told from
    // one that landed, and how long one has been Done is never known.
    resolutionUnread: (rec) => Array.isArray(rec?.blockers)
      && ownEpicSplit(rec).blockers.some((b) => !(b.key in tickets) && b.category === 'done' && !('resolution' in b && 'resolved' in b)),
  };
}
// Whether ticket `t` of `tickets` waits to merge on the person's steps (merge_after). One requeued since it
// merged does: merged_at keeps its first merge, and the merge driver holds its new PR by the same keys.
const waitsOnStep = (tickets, t) => keysOf(t.merge_after).length > 0 && !mergedCurrent(tickets, t.key);

// A ticket's open "is blocked by" links to tickets outside this queue, from its triage record's
// `blockers`, kept on the ticket as outside_blockers [{key, category, assignee?}] for desk-q and
// needs-you, `assignee` as ticket-facts.mjs read it (absent when it could not be). Of the tickets the
// blocker links step leaves out, only one that has some is read from Jira again here (read-blockers),
// at most once every INTAKE_EVERY_MS, so this reads Jira no more often than intake does. A read that
// fails leaves the record, and so the recorded blockers, as they were. A ticket waiting to merge on the
// person's steps (merge_after) is read while it waits, done or not and whether or not a step has since
// joined this queue.
//
// The snapshot: tickets, epic (the batch's), onJira (§4 Tracker is Jira), trackerKeys (the keys that
// are tracker keys), triage (as for person-step holds), now, dry.
export function* decideOutsideBlockers(s) {
  const { ownEpicOf, outsideOf, wontDoOf, resolutionUnread } = blockerViews(s.tickets, s.epic);
  const onTracker = Object.values(s.tickets).filter((t) => s.onJira && !(t.state === 'done' && !waitsOnStep(s.tickets, t)) && s.trackerKeys.has(t.key));
  const due = onTracker.filter((t) => (waitsOnStep(s.tickets, t) || keysOf(t.wont_do_link).length > 0 || resolutionUnread(s.triage[t.key] ?? null) || (t.outside_blockers ?? outsideOf(s.triage[t.key] ?? null) ?? []).length > 0)
    && !(t.outside_blockers_read && s.now - Date.parse(t.outside_blockers_read) < INTAKE_EVERY_MS)).map((t) => t.key);
  let triage = s.triage;
  if (due.length) {
    const { unread, why } = yield { type: 'read-blockers', keys: due };
    if (unread.length) yield epicLine(`outside blockers: not read, kept as they were and tried again in ${INTAKE_EVERY_MS / 60_000} minutes: ${why}`);
    triage = yield { type: 'triage', keys: onTracker.map((t) => t.key) };
  }
  for (const t of onTracker) {
    const rec = triage[t.key] ?? null;
    const now = outsideOf(rec);
    if (now && JSON.stringify(now) !== JSON.stringify(t.outside_blockers ?? null)) yield set(t.key, `outside_blockers=${JSON.stringify(now)}`);
    // Said once per link: own_epic_link records the links already reported.
    const own = ownEpicOf(rec);
    if (own.join('|') !== keysOf(t.own_epic_link).join('|')) {
      if (own.length) yield epicLine(`lint: ${t.key} is linked as blocked by its own epic ${own.join(', ')}, which is Done only once its children are: the link is ignored`);
      if (!s.dry) yield set(t.key, `own_epic_link=${own.join('|') || 'null'}`);
    }
    const wontDo = wontDoOf(rec);
    if (wontDo && wontDo.join('|') !== keysOf(t.wont_do_link).join('|')) {
      const fresh = wontDo.filter((k) => !keysOf(t.wont_do_link).includes(k));
      if (fresh.length) yield epicLine(`triage: ${t.key} is blocked by ${fresh.join(', ')}, closed without landing (${fresh.map((k) => rec.blockers.find((b) => b.key === k).resolution).join(', ')}): is the link still right? Raised once, in needs-you`);
      if (!s.dry) yield set(t.key, `wont_do_link=${wontDo.join('|') || 'null'}`);
    }
  }
}

// ---- outside holds -------------------------------------------------------
// A ticket admitted behind blockers in no batch (held_outside, also in held_by) waits until each is
// Done in Jira, as its triage record's `blockers` last read it, and its code is on this batch's base
// (landed), or, where its Jira Repository is another configured repo, Done
// alone (plan-batch handed it there). Each such blocker is lifted from the hold, as is one the record
// no longer lists (its link was removed, so it blocks nothing), and one that is the ticket's own epic
// (ownEpicOf) at once; one admitted to this batch since is left in held_by as an ordinary hold,
// released when it merges here. One Done under a resolution that ships nothing is not Done here, even
// with no PR left to land: it stays, raised once (wont_do_link), until its link is removed. The merge driver never releases a
// ticket held outside its batch, so lifting the last blocker releases it here. A ticket parked at
// triage for its own reason (triagePark) loses only the hold: its park stays, and nothing spawns it.
// One not Done in Jira is lifted too once a PR naming it is on this batch's base by git (blockerTruth's
// `onBase`) and none is still open: git is the test, Jira only a hint. A PR whose head the base holds
// counts as on it, and not as still open, so a ticket moved into a feature batch whose base merged its
// blockers' branches is released here, though their PRs into main have not merged.
// One Done for UNPROMOTED_AFTER_MS or more, by its record's `resolved`, whose code merged only into
// another branch is recorded on the ticket with that branch and its promotion PR (raiseUnpromoted), for
// the person to promote it or start without it; the hold stays. One Done whose PR is still open is
// recorded with that PR (raiseOpenPrs), for the person to merge it or reopen the blocker; the hold stays.
//
// Whether a blocker landed reads GitHub, so a pass asks it once per blocker however many tickets wait
// on it, and for a ticket's blockers at most once every IDLE_RECHECK_MS (outside_read): a busy batch
// passes every tick, and an idle one rechecks on that interval (supervisor.mjs), so a blocker that
// lands is seen within it either way. Whether an epic landed through its epic PR reads the batches on
// disk, so it is asked once per pass; the GitHub read it makes for an archived batch whose merge
// nothing recorded keeps its answer in that archive (pass.mjs epicMerged) and so has its own interval.
//
// Whether a blocker in no batch has landed, from its triage record `b` and blockerTruth `truth`: one Done
// in Jira once its code is on the base, any other once a PR naming it is on the base and none is open.
// An epic not Done lands only through its epic PR, never this.
export const outsideLanded = (b, truth) => {
  if (!b || closedUnlanded(b)) return false;
  if (b.category === 'done') return truth?.landed === true;
  return openLanded(b, truth);
};

// Under config §3b wait-graph-dead-roots (`s.deadRoots`), the landed blockers of `keys` whose next move the
// wait graph gives the person (`edge-owner`), or whose owner could not be read, keep ticket t's hold at on,
// as reconcile's landed holds do (pass/reconcile.mjs personEdge); one outside every batch is desk's. At
// shadow the hold is released as before and the line says it would have been kept. -> the Set kept.
function* personKept(t, keys, s) {
  const mode = s.deadRoots ?? 'off';
  const kept = new Set();
  if (mode === 'off') return kept;
  for (const p of keys) {
    const o = yield { type: 'edge-owner', key: t.key, blocker: p };
    if (o && !personMoves(o)) continue;
    if (mode === 'on') kept.add(p);
    else yield epicLine(`outside hold (shadow wait-graph-dead-roots): would keep ${t.key} held behind ${p}: ${o ? 'a person moves it next in the wait graph' : 'who moves it next could not be read from the wait graph'}`);
  }
  return kept;
}

// The snapshot: tickets, epic, triage (as for person-step holds), defaultBranch (the batch's base),
// repoDefault (the repo's default branch), now (in ms), dry, deadRoots (§3b wait-graph-dead-roots).
export function* decideOutsideHolds(s) {
  const { tickets } = s;
  const { ownEpicOf } = blockerViews(tickets, s.epic);
  const answers = { landed: new Map(), 'epic-merged': new Map() };
  const unpromoted = new Map();
  for (const t of Object.values(tickets).filter((x) => holdsKept(x) && x.held_outside && !stoppedHold(x) && !capacityHold(x))) {
    const outside = keysOf(t.held_outside);
    const rec = s.triage[t.key] ?? null;
    const ownEpic = outside.filter((p) => !tickets[p] && ownEpicOf(rec).includes(p));
    const blockers = rec?.blockers;
    const done = new Set((blockers ?? []).filter((b) => b?.category === 'done' && !closedUnlanded(b)).map((b) => b.key));
    const unlinked = Array.isArray(blockers) ? outside.filter((p) => !tickets[p] && !ownEpic.includes(p) && !blockers.some((b) => b?.key === p)) : [];
    // `now` is when the supervisor started the pass (DESK_PASS_AT), the same clock its idle recheck
    // counts from, so the pass that recheck starts is a whole interval after the last read.
    const recent = !!t.outside_read && s.now - Date.parse(t.outside_read) < IDLE_RECHECK_MS;
    let read = false;
    // The answer for blocker p, asked only where no ticket asked it this pass, and whether it landed
    // only where this ticket's were not read within the interval; undefined when not asked. Only a
    // ticket that asked all its blockers moves its own clock: an answer another ticket fetched, picked
    // up while this one's are recent, would otherwise keep its unshared blockers from ever being asked.
    function* ask(type, p) {
      if (!answers[type].has(p)) { if (recent && type === 'landed') return undefined; answers[type].set(p, yield { type, key: p }); }
      if (type === 'landed' && !recent) read = true;
      return answers[type].get(p);
    }
    // An epic whose own batch (this one, or the batch named for it) landed its base through its epic
    // PR: the epic itself is never transitioned, so this is asked of a blocker not Done in Jira. One
    // Done is asked only whether it landed, which finds its epic PR too, so each blocker costs one read.
    const epicLanded = [];
    for (const p of outside) if (!tickets[p] && !ownEpic.includes(p) && !done.has(p) && (yield* ask('epic-merged', p))) epicLanded.push(p);
    // A blocker whose Jira Repository is another configured repo lands there, never on this base, so
    // Done in Jira alone lifts it.
    const awayDone = [];
    for (const p of outside) if (!tickets[p] && !ownEpic.includes(p) && !epicLanded.includes(p) && done.has(p) && (yield { type: 'other-repo', key: p })) awayDone.push(p);
    const landedNow = [];
    const mergedNow = [];
    const away = {};
    const openPrs = {};
    const linked = (p) => (blockers ?? []).find((b) => b?.key === p);
    for (const p of outside) {
      if (tickets[p] || ownEpic.includes(p) || epicLanded.includes(p) || awayDone.includes(p) || !linked(p) || closedUnlanded(linked(p))) continue;
      // An epic not Done lands only through its epic PR (epic-merged, above): each slice's promotion PR
      // names it and merges into the base long before its last child does, so git's answer would lift it early.
      if (!done.has(p) && isEpic({ name: linked(p).type })) continue;
      const truth = yield* ask('landed', p);
      // Not Done in Jira: git alone lifts it, once a PR naming it is on the base and none is still open.
      if (!done.has(p)) { if (outsideLanded(linked(p), truth)) mergedNow.push(p); continue; }
      const isLanded = truth === undefined ? undefined : truth?.landed ?? null;
      if (isLanded === true) { landedNow.push(p); continue; }
      // A read that failed, or one not asked because this ticket's were read within the interval,
      // keeps what was recorded.
      const kept = t.unpromoted?.[p];
      if (isLanded !== false) { if (kept) away[p] = kept; if (t.open_blocker_pr?.[p]) openPrs[p] = t.open_blocker_pr[p]; continue; }
      // Done in Jira with its PR still open: raised once, in needs-you, naming the PR. That ask stands
      // alone: an older PR merged into another branch is not read for promotion beside it, and a
      // promotion already recorded is kept as it was (needs-you does not list it meanwhile).
      if (truth.open?.length) { openPrs[p] = truth.open; if (kept) away[p] = kept; continue; }
      // Done a day or more with its code merged into another branch, never promoted: raised once, in needs-you.
      const since = Date.parse(linked(p)?.resolved);
      if (!(s.now - since >= UNPROMOTED_AFTER_MS)) continue;
      // Read against the repo's default branch, which needs-you promotes into, never a named batch's base.
      if (!unpromoted.has(p)) unpromoted.set(p, yield { type: 'unpromoted', key: p, into: s.repoDefault });
      const u = unpromoted.get(p);
      // Its branch already merged into the default branch: it lands once the base syncs it, so nothing is asked.
      if (u?.state === 'merged') continue;
      // `promote` is the promotion PR the person asked for in needs-you, kept across reads.
      if (u) away[p] = { ...u, since: new Date(since).toISOString(), ...(kept?.promote != null ? { promote: kept.promote } : {}) };
      else if (kept) away[p] = kept;
    }
    yield* raiseUnpromoted(t, away, s);
    yield* raiseOpenPrs(t, openPrs, s);
    const kept = yield* personKept(t, [...epicLanded, ...awayDone, ...landedNow, ...mergedNow], s);
    for (const list of [epicLanded, awayDone, landedNow, mergedNow]) list.splice(0, list.length, ...list.filter((p) => !kept.has(p)));
    const lifted =[...ownEpic, ...epicLanded, ...awayDone, ...landedNow, ...mergedNow, ...unlinked];
    const left = outside.filter((p) => !tickets[p] && !lifted.includes(p));
    const stamp = read && !s.dry ? [`outside_read=${new Date(s.now).toISOString()}`] : [];
    if (left.length === outside.length) { if (stamp.length) yield set(t.key, ...stamp); continue; }
    const by = blockersOf(t).filter((p) => !lifted.includes(p));
    const joined = outside.filter((p) => tickets[p]);
    const what = [ownEpic.length && `${ownEpic.join(', ')} its own epic, so its link is ignored`, epicLanded.length && `${epicLanded.join(', ')} landed on ${s.repoDefault} through its epic PR`,
      awayDone.length && `${awayDone.join(', ')} Done in Jira, in another repo`,
      landedNow.length && `${landedNow.join(', ')} Done and on ${s.defaultBranch}`,
      mergedNow.length && `${mergedNow.join(', ')} merged and on ${s.defaultBranch}, though not Done in Jira`, unlinked.length && `${unlinked.join(', ')} no longer linked as a blocker`,
      joined.length && `${joined.join(', ')} now in this batch`].filter(Boolean).join('; ');
    if (s.dry) { yield epicLine(`outside hold (dry run): ${t.key}: ${what}`); continue; }
    if (by.length) {
      yield set(t.key, `held_by=${by.join('|')}`, `held_outside=${left.join('|') || 'null'}`, ...(left.length ? stamp : ['outside_read=null']));
      yield epicLine(`outside hold: ${t.key}: ${what}; still held behind ${by.join(', ')}`);
    } else if (!isHeld(t)) {
      yield set(t.key, 'held_by=null', 'held_outside=null', 'outside_read=null');
      yield epicLine(`outside hold: ${t.key}: ${what}; hold lifted, and it stays parked: ${cutText(String(t.park.question), 80)}`);
    } else {
      yield set(t.key, 'state=triaged', 'park=null', 'held_by=null', 'held_outside=null', 'outside_read=null');
      yield { type: 'front', key: t.key };
      yield epicLine(`outside hold: ${t.key}: ${what}; RELEASED`);
    }
  }
}

// A per-blocker record on ticket `t`, field {BLOCKER: value}, read by needs-you: written when it changes,
// and said once per blocker when first recorded (`say` words it), so a pass that finds it again raises
// nothing. `unpromoted` {BLOCKER: {branch, pr, state, since}} is what waits merged only into another
// branch (desk-q reads it too); `open_blocker_pr` {BLOCKER: [PR numbers]} is a Done blocker's open PRs.
function* raiseRecord(t, field, next, s, say) {
  const was = t[field] ?? {};
  const keys = Object.keys(next);
  for (const p of keys.filter((k) => !was[k])) yield epicLine(`outside hold${s.dry ? ' (dry run)' : ''}: ${t.key}: ${p} ${say(next[p])}: raised once, in needs-you`);
  if (s.dry || JSON.stringify(was) === JSON.stringify(next)) return;
  yield set(t.key, `${field}=${keys.length ? JSON.stringify(next) : 'null'}`);
}
const raiseUnpromoted = (t, away, s) => raiseRecord(t, 'unpromoted', away, s, (u) => `Done since ${u.since.slice(0, 10)}, its code on ${u.branch} with ${promotionWords(u)}`);
const raiseOpenPrs = (t, open, s) => raiseRecord(t, 'open_blocker_pr', open, s,
  (prs) => `is Done in Jira, but ${prs.map((n) => `PR #${n}`).join(', ')} naming it ${prs.length === 1 ? 'is' : 'are'} still open, so its code is not on ${s.defaultBranch}`);

// ---- merge holds on the person's steps -----------------------------------
// A ticket admitted with blockers in no batch that are the person's steps (merge_after) is built as any
// other, and the merge driver holds its PR. Each step is lifted once its triage record's `blockers`
// read it Done (a step has no code to land), or no longer list it; lifting the last lets the driver
// merge it, in the order the batch's own holds give. A blocker in no batch that triage called needed only
// to merge (triageGate) is another ticket's code, so it is lifted as an outside hold is: once Done and on
// this batch's base, or Done alone where its Jira Repository is another configured repo, and never while
// it is Done under a resolution that ships nothing (closedUnlanded), until its link is removed. How each
// key stands is merge-lifts.mjs mergeAfterState, which the unblock map reads too.
//
// The snapshot: tickets, triage, stepLabels, inputLabels (as for person-step holds), dry.
export function* decideMergeHolds(s) {
  const landed = new Map();
  for (const t of Object.values(s.tickets).filter((x) => waitsOnStep(s.tickets, x))) {
    const steps = keysOf(t.merge_after);
    const doneNow = [], unlinked = [];
    for (const p of steps) {
      const state = mergeAfterState(p, s.triage[t.key], s);
      if (state === 'landing' && !landed.has(p)) landed.set(p, yield { type: 'landed-here', key: p });
      if (state === 'unlinked') unlinked.push(p);
      else if (state === 'done' || (state === 'landing' && landed.get(p))) doneNow.push(p);
    }
    const left = steps.filter((p) => !doneNow.includes(p) && !unlinked.includes(p));
    if (left.length === steps.length) continue;
    const what = [doneNow.length && `${doneNow.join(', ')} Done`, unlinked.length && `${unlinked.join(', ')} no longer linked as a blocker`].filter(Boolean).join('; ');
    if (s.dry) { yield epicLine(`merge hold (dry run): ${t.key}: ${what}`); continue; }
    yield set(t.key, `merge_after=${left.join('|') || 'null'}`);
    yield epicLine(`merge hold: ${t.key}: ${what}; ${left.length ? `still merges only after ${left.join(', ')}` : 'free to merge'}`);
  }
}

// ---- merge-order holds -----------------------------------------------------
// A ticket merge-ordered behind others in its batch (merge_order: plan-batch's merge chain, for shared
// files or an in-batch blocker triage judged it needs only to merge after) starts as any other, and the
// merge driver holds its PR. Each ticket named is lifted once its current PR has merged, once it is done
// with no PR, which lands nothing to merge after, or once it is no longer in this queue (dropped, or
// moved: queue.mjs transfer turns a Jira blocker's into a merge_after hold first): merge-lifts.mjs
// mergeOrderLift, which the unblock map reads too.
// It runs after the pass reads PR status, so a PR merged by hand frees its successor that same pass.
//
// The snapshot: tickets, dry.
export function decideMergeOrder(s) {
  const out = [];
  const outLine = (line) => ({ type: 'out', line });
  for (const t of Object.values(s.tickets).filter((x) => keysOf(x.merge_order).length)) {
    const firsts = keysOf(t.merge_order);
    const [merged, noPr, gone, left] = ['merged', 'no-pr', 'gone', null].map((why) => firsts.filter((p) => mergeOrderLift(s.tickets, p) === why));
    if (left.length === firsts.length) continue;
    const what = [merged.length && `${merged.join(', ')} merged`, noPr.length && `${noPr.join(', ')} done with no PR`,
      gone.length && `${gone.join(', ')} no longer in this batch`].filter(Boolean).join('; ');
    if (s.dry) { out.push(outLine(`merge order (dry run): ${t.key}: ${what}`)); continue; }
    out.push(set(t.key, `merge_order=${left.join('|') || 'null'}`),
      outLine(`merge order: ${t.key}: ${what}; ${left.length ? `still merges only after ${left.join(', ')}` : 'free to merge'}`));
  }
  return out;
}

// ---- a parked ticket's file claims -------------------------------------------
// A ticket parked longer than config §3b "Release a parked ticket's file claims after (hours)"
// (`releaseMs`, 0 never) stops holding back the tickets it shares files with (collides_with): each one
// merge-ordered behind it (merge_order), or held behind it to start for that shared file alone (held_by,
// at §3b "Overlap holds" `start`, which plan-batch names in overlap_held), is freed of it, and named in
// its freed_from so the merge driver's --deps skip it too. A start hold overlap_held does not name stays:
// a person's `queue.mjs hold`, which takes its keys out of overlap_held, or one from a queue planned
// before overlap_held was recorded. A key that is the other ticket's Jira blocker stays: one in its
// triage record, or one its epic's container story hands it (batch-state.mjs inheritedBlockers), a
// container blocker standing for each of its subtasks. A ticket whose triage record does not read, or
// reads its links unread, keeps every claim on it: its Jira blockers cannot be told apart. So does a start hold in a feature batch, where the feature plan may
// order the pair too. A park a session has claimed is being worked, so it keeps its claims. Once it
// resumes, its branch meets what the others merged as any conflict does, and the conflict fix covers
// the overlap.
//
// Each write is guarded (claimReleaseStands), checked as it is applied and again under the queue lock,
// where the ticket already holds the write: a `queue.mjs hold` landing meanwhile takes its keys out of
// overlap_held while leaving held_by as it was, and an unguarded write would then drop the person's
// hold. So a release leaves overlap_held as it is (only keys still in held_by are read from it), and the
// guard reads overlap_held and the parked tickets, none of which the release writes. Its line carries the
// ticket's key: pass.mjs says it only once the write is made.
//
// A hold naming another blocker (`queue.mjs hold C Z`) leaves P in overlap_held but writes a new park,
// and the merge keeps the person's held_by and park while the release's state=triaged still lands. So
// the guard also reads the ticket's park: the one the release was decided on, or null, which is all a
// release that frees the ticket (queue-writer.mjs applySet) leaves there.
//
// The snapshot: tickets, triage, containers, feature, releaseMs, now, dry.
// The guard on a release freeing the parked `freed`, `offHold` of them from a start hold, decided on the
// ticket's park `park`: each of `offHold` still named in the ticket's overlap_held, its park still
// `park` or null, and each of `freed` still parked with no session's claim. -> (ticket, queue) => boolean
// With `held` ({ read, wrote }: the held_by the release was decided on and the one it writes), the
// ticket's held_by must also be one of those two: a `queue.mjs set C held_by=P|Z` landing meanwhile
// keeps the person's held_by under the merge while the release's state=triaged and park=null land, so
// it is taken back whole and C stays held by Z.
export function claimReleaseStands(offHold, freed, park = null, held = null) {
  const read = JSON.stringify(park ?? null);
  const heldOk = (x) => !held || [held.read, held.wrote].includes(blockersOf(x).join('|'));
  return (x, cur) => offHold.every((p) => keysOf(x.overlap_held).includes(p))
    && (offHold.length === 0 || x.park == null || JSON.stringify(x.park) === read)
    && (offHold.length === 0 || heldOk(x))
    && freed.every((p) => { const h = cur?.tickets?.[p]; return h?.state === 'parked' && !h.park?.claim?.session; });
}
export function decideClaimRelease(s) {
  const out = [];
  if (!(s.releaseMs > 0)) return out;
  const since = (p) => Date.parse(p.park?.since);
  const stale = new Set(Object.values(s.tickets).filter((p) => p.state === 'parked' && !p.park?.claim?.session
    && s.now - since(p) > s.releaseMs).map((p) => p.key));
  if (!stale.size) return out;
  const hours = (k) => Math.floor((s.now - since(s.tickets[k])) / 3600e3);
  const containers = s.containers ?? {};
  // A ticket's Jira blockers read only from a record ticket-facts.mjs wrote them into: a `blockers`
  // list, or `links: 'n/a'` for a key no tracker holds. Any other record (none, mid-triage, the model's
  // own record a failed triage.sh run left before ticket-facts.mjs ran, or facts_error) has blockers
  // this cannot see, so its ticket keeps every claim on it. -> Set of keys, or null unread.
  const jiraOf = (k) => {
    const rec = s.triage?.[k];
    if (!rec || typeof rec !== 'object' || rec.facts_error) return null;
    if (!Array.isArray(rec.blockers) && rec.links !== 'n/a') return null;
    const own = Array.isArray(rec.blockers) ? rec.blockers : [];
    return new Set(inheritedBlockers(k, own, containers).flatMap((b) => [b?.key, ...containerSubtasks(containers, b?.key)]));
  };
  for (const t of Object.values(s.tickets)) {
    const shares = keysOf(t.collides_with);
    if (!shares.some((p) => stale.has(p))) continue;
    const jira = jiraOf(t.key);
    if (!jira) continue;
    const claim = (p) => p !== t.key && stale.has(p) && shares.includes(p) && !jira.has(p);
    const order = keysOf(t.merge_order);
    const by = blockersOf(t);
    const offOrder = order.filter(claim);
    const overlap = keysOf(t.overlap_held);
    const offHold = s.feature ? [] : by.filter((p) => claim(p) && overlap.includes(p));
    if (!offOrder.length && !offHold.length) continue;
    const freed = [...new Set([...offOrder, ...offHold])];
    const what = `${t.key} no longer waits on ${freed.map((p) => `${p} (parked ${hours(p)} h)`).join(', ')} for the files they share`;
    if (s.dry) { out.push({ type: 'out', line: `file claims (dry run): ${what}` }); continue; }
    const heldLeft = by.filter((p) => !offHold.includes(p)).join('|');
    const fields = [
      ...(offOrder.length ? [`merge_order=${order.filter((p) => !offOrder.includes(p)).join('|') || 'null'}`] : []),
      ...(offHold.length ? [`held_by=${heldLeft || 'null'}`] : []),
      `freed_from=${[...new Set([...keysOf(t.freed_from), ...freed])].join('|')}`,
    ];
    out.push({ ...set(t.key, ...fields), when: claimReleaseStands(offHold, freed, t.park, { read: by.join('|'), wrote: heldLeft }) }, { type: 'out', key: t.key, line: `file claims released: ${what}, parked past §3b's ${s.releaseMs / 3600e3} h` });
  }
  return out;
}

// The report's date-hold and epic lists.
const dateLine = (line) => ({ type: 'date-line', line });
const epicLine = (line) => ({ type: 'epic-line', line });
