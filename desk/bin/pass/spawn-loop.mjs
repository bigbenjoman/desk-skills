// The spawn loop's choices, as a per-ticket step: pass.mjs calls it for each candidate in turn, and it
// ends in one verdict for that ticket: skip, record-done, park (the slot taken), park-ask, hand-away or start.
//
// The step is a generator (pass/run-phase.mjs runSteps). A read only some candidates reach (gh, git,
// the triage record), and a locked write whose result it goes on to use (the upload claim, the
// read-only repos' refresh, the worktree setup), is an action it yields, and what the handler returns
// is what the yield gives back. So each runs only where, and in the order, the loop ran it before,
// while the step itself starts no process and writes nothing. Starting the worker is the runner's,
// after a `start` verdict.
//
// The snapshot, read as the candidate's turn comes:
//   t          the ticket
//   at         the pass's start time, an ISO string
//   dry        a dry run: nothing recorded where the loop records nothing on one
//   stop       the loop is stopped: the batch base holds it, or the usage limit was met this pass
//   attempts   the local slots taken so far this pass, and `slots` how many it has
//   cloudAttempts  the cloud sessions taken so far this pass, and `cloudSlots` how many it has: a ticket
//              that starts in a cloud session takes one of these and no local slot (§3b "Cloud sessions
//              at once"); `cloudRunning` the cloud sessions running with those taken, of `cloudLimit`;
//              `cloudAdjusted` that limit is the cloud cap adjusted from data (cloud-cap.mjs), not the §3b row;
//              `cloudHeld` a hold on every spawn (or the row unreadable) set cloudSlots to 0, not the limit
//   rerun      t is named in AUTOPILOT_RERUN, so a PR shipped elsewhere does not count
//   resume     t is a killed worker waiting to resume, and `handoff` a session handed off to its next stage
//   pool       why a killed worker's session may not resume on the account it started on (pass/start-local.mjs
//              resumePool), or null
//   routesHeld whether any route is held (pass/route-holds-run.mjs anyHeld), so each start asks about its own
//   dbDown     a worktree setup earlier this pass found the local database down
//   dbUp       the database health check answered on this pass
//   fetchLimit the seconds a worktree setup's git fetch is given
//   cloudUntrusted  why the login cloud sessions start on would wait on a first-run prompt for this
//              checkout, or null: while set, a cloud-able ticket
//              is placed as a local-only one
//   cloudFix   where its unfinished fix try on a cloud PR goes (pass/shared.mjs cloudFixRoute): 'send'
//              to its live session, 'new' for a new cloud session on the PR's branch, or null
//   archiveWait the cloud session a local start must wait for the person to archive, or null
//              (pass/shared.mjs cloudArchiveWait); past ARCHIVE_WAIT_LOCAL_MS the try runs here
//              instead where it may (pass/shared.mjs archiveRunsHere, read from `at`, `cloudFix`
//              and `personUse`)
//   pushed     pass/shared.mjs pushedCloud's read of a handoff or fix try that may run in a new cloud
//              session from its pushed branch, or null (the §3b row off, or neither)
//   trial      'live' where live routing covers it, 'trial' where the router trial's plan names it, or null
//              (pass/router-live-run.mjs routerNamed)
//
// Actions, beside the shared `set` and `report` ({ type, key, ... }; "->" is what the handler returns):
//   router-trial {key}   -> how the router would start it (pass/router-live-run.mjs routerOffer): `arm` live, pilot or
//                           control, or null to start it as usual, `why` saying why; `hold` why it waits instead;
//                           null with nothing to say
//   file-budget {key}    -> true where a file it names is at its per-file budget, counting the tickets
//                           running now, those started earlier this pass included (pass.mjs collidesWithRunning)
//   fix-try-stale {key}  -> true where its fix try ended with no worker (pass.mjs fixTryStale)
//   shipped {key}        -> { pr, branch, mergedAt } or { jira: true } where it shipped outside its worker, else null
//   fresh {key}          -> true where it starts from Stage 0, with no session, fix try or PR in this repo behind it
//   placement {key}      -> its triage record's placement in another repo, or null
//   rows-needed {key}    -> the park line asking for a config row it needs that the config lacks, or null
//   busy {key}           -> why its worktree is held, or null (pushing its last worker's commits first)
//   busy-held {key}      the worktree is held this pass
//   lock-queue {key}     -> true where the test-lock queue holds it
//   lock-queue-held {key} the test-lock queue held it
//   claim-upload {key}   -> { ok: true, up }: up its last round's upload still running, else null and the
//                           job dropped; { ok: false, why } where the upload queue could not be read
//   read-repos {}        -> the read-only repos that could not be refreshed, once a pass: [{ repo, why }]
//   login {key}          -> the login a new session starts on (pass.mjs repoLogin; `checkpoint`: start-login.mjs checkpointPick;
//                           `live`: the repo's own, whatever its ticket started on), or null; a cloud one too
//   route-held {key, pick} -> why the route a local start would take is held (route-holds-run.mjs candidateHeld;
//                           no `pick`: a resume, on its session's own; `model`: the one live routing chose), or null
//   take-slot {key}      one of the pass's local slots is taken
//   take-cloud-slot {key} one of the pass's cloud sessions is taken
//   setup {key}          -> the worktree setup: { wt, kept, renamed, hung } where origin was found hung
//                           before it, else { wt, kept, renamed, ok, exitOk, out, retried }
//   remote-hung {why}    origin is marked hung for the rest of the pass
//   db-down {why}        the local database's health check is marked failing
// The verdict, last:
//   skip {key, stop?, full?, cloud?, why?}    nothing more for it; `stop` ends the loop, and `full` says
//                                             its slots are spent (`cloud` its cloud sessions), so a later
//                                             ticket on the other kind may still start; `why` what held it
//   record-done {key, how, pr, mergedAt, line, dropStatus?} record it done, shipped outside its worker;
//                                             dropStatus: its PR status is another repo's PR of that number
//   park {key, line}                          park it
//   park-ask {key, line}                      park it with a question for the person, no slot taken
//   hand-away {key, placement}                admit it in the repo its code is in
//   archive-watch {key} -> { ok: true } once its abandoned session's PR head is recorded (cloud.abandoned_head,
//                        kept where already set), or { ok: false, why } where that head could not be read
//   cloud-archive-wait {key} -> what was recorded: its cloud PR's session recorded abandoned and on
//                        needs-you's archive list, where it is not already
//   start {key, how, pick?, setup?, place?, trial?} start it (`trial` the router-trial answer): `how` is resume, checkpoint (a new session from an
//                                             interrupted Codex build's checkpoint), handoff, cloud-handoff (a handoff
//                                             in a new cloud session from its pushed branch), send (its fix
//                                             try to its cloud session), cloud or local; a local one carries its
//                                             place ({where, why}), recorded once it runs

import { codexAttemptOf, codexFixUp, resumeRefusedLine } from '../codex-attempt.mjs';
import { isBaseRedRepair } from '../queue-states.mjs';
import { set, say, waitOn, runsInCloud, startsInCloud, placeAtStart, pushedPlace, cloudCount, archiveRunsHere, ARCHIVE_WAIT_LOCAL_MS } from './shared.mjs';

// Why a skip verdict left the ticket unstarted (its `why`), which the pass names when a fronted start
// promised the next free local slot is passed over for it (issue-1975).
const BUDGET_WHY = 'a file it names is at its per-file budget';
const STALE_WHY = 'its fix try ended with no worker';
const DB_WHY = 'the local database is not answering';
const ORIGIN_WHY = 'origin did not answer';

// The record-done verdict on a ticket shipped outside its worker (the `shipped` action's answer).
export function shippedDone(key, shipped) {
  const how = shipped.pr != null ? `PR #${shipped.pr} merged from ${shipped.branch}` : 'done in Jira with no PR';
  return { type: 'record-done', key, how, pr: shipped.pr ?? null, mergedAt: shipped.mergedAt ?? null, ...(shipped.dropStatus ? { dropStatus: true } : {}),
    line: `${key}: ${how}, outside its worker: recorded done, no worker spawned` };
}

export function* decideSpawn(s) {
  const { t } = s;
  const key = t.key;
  const skip = { type: 'skip', key };
  const wait = (cause, line) => waitOn(key, cause, `${key}: ${line}`);
  if (s.stop) return yield { ...skip, stop: true };
  // Before a cloud send, diagnosis, setup or stale-try recovery can change the record.
  if (t.fix && !t.fix.finished && (t.fix.escalate === 'fable' || t.fix.model != null)) {
    return yield { type: 'park-ask', key, line: 'Prohibited worker escalation. Keep the attempt for review.' };
  }
  // A resume asked of a Codex build (codex-attempt.mjs) waits with its reason, before any slot, login or
  // setup: a Codex session cannot be resumed, and neither another Codex build nor a Claude worker may
  // start on its worktree. One with a checkpoint (checkpoint.mjs) goes on to a new session from it, which
  // is started only where the owner's approval and the worktree hold (start-local.mjs startFromCheckpoint).
  const checkpoint = !!(s.resume && codexAttemptOf(t) && t.checkpoint);
  if (s.resume && codexAttemptOf(t) && !checkpoint) return yield { type: 'park-ask', key, act: 'requeue', line: resumeRefusedLine(t) };
  // A fix try on a cloud PR sent to its live session takes no slot of either kind: that session is
  // running already. The checks that stop any fix try's spawn stop the send too.
  if (s.cloudFix === 'send') {
    if (yield { type: 'file-budget', key }) return yield { ...skip, why: BUDGET_WHY };
    if (yield { type: 'fix-try-stale', key }) return yield { ...skip, why: STALE_WHY };
    if (s.trial === 'live') yield say(key, 'advanced', `${key}: live routing chose no model for this repair: it goes to its pull request's cloud session, which is already running on its own`);
    return yield { type: 'start', key, how: 'send' };
  }
  // Any other try that writes to a cloud PR's branch, a local worker's or a new cloud session's, waits,
  // taking no slot, until the person has archived that PR's session, which is recorded abandoned and put
  // on needs-you's archive list first: until then the old session may still push there, and two writers
  // race each other's pushes, or its late push is read as the new session's. A try its PR no longer needs
  // (merged, closed, or moved past its head) is ended first, as at any spawn, and abandons nothing. A
  // conflict try whose session was recorded abandoned after a fix try was sent there has no wait
  // (pass/shared.mjs cloudArchiveWait): a push from the old session before its new writer starts is
  // reported as a push after an end is (pass.mjs lateCloudPush), and one after is watched for and
  // reported too (pass.mjs abandonedPushed), never overwritten (a new session leases its pushes; a
  // local worker never forces one).
  // Past ARCHIVE_WAIT_LOCAL_MS (DS-1296), a try that may run here takes a local slot instead: the
  // session stays on needs-you's archive list, but no longer holds the try. Its PR's head is recorded
  // as the head it was given up at first (`archive-watch`, cloud.abandoned_head), so its late push is
  // reported and watched for as any abandoned session's is (pass.mjs lateCloudPush, abandonedPushed).
  let archiveHere = null;
  if (s.archiveWait) {
    if (yield { type: 'fix-try-stale', key }) return yield { ...skip, why: STALE_WHY };
    const done = yield { type: 'cloud-archive-wait', key };
    if (!archiveRunsHere(t, { now: s.at, cloudFix: s.cloudFix, personUse: !!s.personUse })) {
      yield wait('step', `its fix try on PR #${t.fix.pr} writes to the PR's branch, which cloud session ${s.archiveWait} may still push to: ${done}. It starts once that session is archived (needs-you: done on its cloud-archive item)`);
      return yield { ...skip, why: `its fix try waits for cloud session ${s.archiveWait} to be archived` };
    }
    const waited = `its fix try on PR #${t.fix.pr} has waited over ${Math.round(ARCHIVE_WAIT_LOCAL_MS / 60000)} min for cloud session ${s.archiveWait} to be archived`;
    if (s.attempts >= s.slots) {
      yield waitOn(key, 'slot', `${key}: ${waited}, so it runs on this computer once a local slot is free. The next pass looks again`);
      return yield { ...skip, full: true, why: 'waits for a local slot' };
    }
    const watch = yield { type: 'archive-watch', key };
    if (!watch.ok) {
      yield wait('rerun', `${waited}, but PR #${t.fix.pr}'s head could not be read to watch that session for a late push (${watch.why}), so it does not start here this pass. The next pass tries again`);
      return yield { ...skip, why: `PR #${t.fix.pr}'s head could not be read` };
    }
    archiveHere = { where: 'local', why: `${waited}, so it runs on this computer`, done };
  }
  // Where it starts is decided now, not at admission (pass/shared.mjs placeAtStart): a cloud-able ticket
  // goes to the cloud while §3b "Cloud sessions at once" has room, and takes a local slot only as that
  // says; a local-only one, and a resume or handoff (which run here), takes a local slot. A fix try on
  // a cloud PR whose session is gone (cloudFix 'new') is placed as a cloud-able ticket is, except that a
  // conflict try takes a free local slot whenever the cloud is full (issue-1743 AC3), not only one left
  // spare all last pass beyond the local-only tickets' reserve: its PR cannot merge until it runs. While
  // the person is using the computer it still waits for the cloud.
  // With the cloud's login yet to trust the checkout (cloudUntrusted), a cloud-able one runs here.
  // A red base's repair never waits for a cloud session: with the cloud full it takes a local slot, as a
  // conflict try does, the person's use of the computer included (pass.mjs gives it its own slot).
  const conflictNew = s.cloudFix === 'new' && t.fix?.kind === 'conflict';
  const repair = isBaseRedRepair(t);
  // A start the router chose runs here, where its model is proved and its spending counted. A try on a cloud PR is
  // never the trial's, whose head it could not follow, but live routing covers every new session.
  const trial = s.trial && (!s.cloudFix || s.trial === 'live') && !s.resume && !s.handoff ? yield { type: 'router-trial', key } : null;
  const live = trial?.arm === 'live';
  const able = !trial?.arm && (startsInCloud(t) || s.cloudFix === 'new');
  const cloudRoom = (s.cloudAttempts ?? 0) < (s.cloudSlots ?? 0);
  const localRoom = s.attempts < s.slots;
  const counted = s.cloudLimit != null && !s.cloudHeld;
  let place = archiveHere ? { where: 'local', why: archiveHere.why } : placeAtStart({
    able: able && !s.cloudUntrusted, untrusted: able ? s.cloudUntrusted ?? null : null, cloudRoom, localRoom,
    localSpare: !!s.localSpare || conflictNew || repair, reserve: conflictNew || repair ? 0 : s.reserve ?? 0, free: s.slots - s.attempts, personUse: !!s.personUse && !repair,
    ...(counted ? { cloudRunning: s.cloudRunning, cloudLimit: s.cloudLimit, cloudAdjusted: !!s.cloudAdjusted } : {}),
  });
  // A handoff or fix try of a ticket worked here, with §3b "Cloud for pushed handoffs and fix tries" on
  // (pass/shared.mjs pushedCloud): with no local slot free and a cloud session free, it runs in a new
  // cloud session from its pushed branch; otherwise it is placed as before, and the line says why it
  // stayed.
  const pushed = s.pushed && !s.cloudFix && !able && !archiveHere && !trial?.arm ? s.pushed : null;
  if (pushed) {
    const count = counted ? cloudCount({ cloudRunning: s.cloudRunning, cloudLimit: s.cloudLimit, cloudAdjusted: !!s.cloudAdjusted }) : '';
    place = pushedPlace(pushed, { place, localRoom, cloudRoom, untrusted: s.cloudUntrusted ?? null, count, branch: t.branch ?? null });
  }
  if (place.where == null) {
    // Held by a hold on every spawn, the pass says that hold; only the limit itself is said here.
    if (place.full === 'cloud' && !s.cloudHeld && s.cloudLimit != null) yield waitOn(key, 'slot', `${key}: ${place.why}. The next pass looks again`);
    else if (pushed) yield waitOn(key, 'slot', `${key}: its ${pushed.kind === 'handoff' ? 'handoff' : 'fix try'} ${place.why}. The next pass looks again`);
    return yield { ...skip, full: true, why: place.why, ...(place.full === 'cloud' ? { cloud: true } : {}) };
  }
  const cloud = place.where === 'cloud';
  // A resume or handoff of a ticket whose cloud session is over runs here, as before.
  const offHere = cloud || ((s.resume || s.handoff) && runsInCloud(t));
  // A ticket spawned earlier in this pass is running too, so it fills a place in the per-file budget.
  if (yield { type: 'file-budget', key }) return yield { ...skip, why: BUDGET_WHY };
  if (yield { type: 'fix-try-stale', key }) return yield { ...skip, why: STALE_WHY };
  // Shipped outside its worker: recorded done without taking a slot, and nothing spawns.
  const shipped = s.rerun ? null : yield { type: 'shipped', key };
  if (shipped) return yield shippedDone(key, shipped);
  // Held without taking a slot: no approved route may start it now, so it starts on no other.
  if (trial?.hold) {
    yield wait('rerun', trial.hold);
    return yield { ...skip, why: trial.hold };
  }
  // Its code wholly in another repo by its triage record: handed over without taking a slot. Whether it
  // starts fresh is read here, not in the snapshot: the fix-try check above can finish its fix try.
  const fresh = yield { type: 'fresh', key };
  const away = fresh ? yield { type: 'placement', key } : null;
  if (away) return yield { type: 'hand-away', key, placement: away };
  // A row it needs that the config lacks is asked for now, not after its PR opens, without taking a slot.
  const needs = fresh ? yield { type: 'rows-needed', key } : null;
  if (needs) return yield { type: 'park-ask', key, act: 'setup', line: needs };
  // Held without taking a slot: another ticket may spawn in its place. `busy` is { why, cause }: the hold,
  // and whose it is (pass.mjs busyWorktree).
  const busy = yield { type: 'busy', key };
  if (busy) {
    yield { type: 'busy-held', key, cause: busy.cause };
    if (!s.dry && t.worktree_busy?.why !== busy.why) yield set(key, `worktree_busy=${JSON.stringify({ why: busy.why, at: s.at })}`);
    yield wait(busy.cause, `WORKTREE IN USE — ${busy.why}, so no worker was spawned. The next pass looks again`);
    return yield { ...skip, why: `its worktree is in use (${busy.why})` };
  }
  // Held without taking a slot: a ticket on an account this computer may use starts in its place.
  // A checkpoint's new session leaves that account: its own is checked as it starts (start-login.mjs limitPreflight).
  if (s.pool && !checkpoint) {
    yield wait('rerun', `${s.pool}; its session is kept, and it waits to resume`);
    return yield { ...skip, why: "another computer owns its session's shared account" };
  }
  // Held without taking a slot: a resume at a stage that runs no suite may still start in its place.
  // A ticket placed in the cloud runs no suite on this computer, so this computer's test lock never holds it.
  if (!cloud && (yield { type: 'lock-queue', key })) {
    yield { type: 'lock-queue-held', key };
    return yield { ...skip, why: 'the test-lock queue holds it' };
  }
  // Its last round's upload running in the machine's upload queue (another repo's pass may be running
  // it) edits the PR body the next round's worker edits too: that round waits until it ends. Otherwise
  // the job is dropped by the claim, in the same locked step, so no pump can start it before the worker runs.
  if (!s.resume && !s.handoff && !offHere) {
    const claim = yield { type: 'claim-upload', key };
    if (!claim.ok) {
      yield wait('rerun', `the machine's upload queue could not be read to drop its last round's upload (${claim.why}), so no worker was spawned. The next pass looks again`);
      return yield { ...skip, why: "the machine's upload queue could not be read" };
    }
    // Nothing for the person to do: it waits for the next pass, so it notifies nobody.
    if (claim.up) {
      yield waitOn(key, 'slot', `${key}: its last round's upload to PR #${claim.up.pr} is running in the machine's upload queue, so its next round's worker waits for it to end. The next pass looks again`);
      return yield { ...skip, why: `its last round's upload to PR #${claim.up.pr} is still running` };
    }
  }
  if (!offHere) {
    const failures = yield { type: 'read-repos' };
    if (failures.length) {
      const failure = `read-only repo could not be refreshed, so no worker was spawned to read a stale copy — ${failures.map((f) => `${f.repo}: ${f.why}`).join('; ')}`;
      // A requeue starts a parked ticket's session afresh, so a killed worker's waits for the next pass.
      if (s.resume) {
        yield wait('rerun', `${failure}. Its session is kept, and the next pass tries again`);
        return yield { ...skip, why: 'a read-only repo could not be refreshed' };
      }
      // Takes the slot its worker would have: a bad refresh parks no more tickets than the pass would have started.
      yield { type: 'take-slot', key };
      yield set(key, 'handoff=null');
      return yield { type: 'park', key, act: 'requeue', line: `${failure}. Once it is reachable: queue.mjs requeue ${key}` };
    }
  }
  // A new session starts on the repo's subscription, a cloud one too; a resumed one has its own, so it still goes ahead.
  // A handoff or a fix try commits and pushes, so on a repo that codes on Codex it starts on Claude. A
  // A review fix-up on a Codex-built PR (codexFixUp) is a Codex worker's, published by the supervisor.
  const fixing = !!(t.fix && !t.fix.finished);
  const pick = s.resume && !checkpoint ? null : yield { type: 'login', key, task: !!s.handoff || fixing, codexFix: !s.handoff && codexFixUp(t), ...(checkpoint ? { checkpoint } : {}), ...(live ? { live } : {}) };
  if ((!s.resume || checkpoint) && !pick) return yield { ...skip, why: 'no login could start a new session' };
  // Held without taking a slot, or setting up a worktree: a ticket on another route may start in its place.
  const routeHeld = s.routesHeld && !cloud ? yield { type: 'route-held', key, pick, ...(live ? { model: trial.model } : {}) } : null;
  if (routeHeld) return yield { ...skip, why: routeHeld };
  // Its place at start, with why: recorded on the ticket for desk-q, and location set to match. A new
  // local session does not record it here: its `start` verdict carries it, and pass.mjs records it
  // once spawn-worker.sh has started the worker. A place 'local' ends its cloud eligibility
  // (shared.mjs cloudAble), so a start that stops before then (the database down, origin hung, the
  // memory share or the preflight refused) must leave the ticket as cloud-able as it was.
  const placed = { where: place.where, why: (s.resume || s.handoff) && !pushed ? 'a resumed or handed-off session runs on this computer' : place.why };
  // A fix try sent to the cloud from its pushed branch makes the ticket its PR's cloud ticket, as a
  // conflict try's 'new' route does (pass/shared.mjs placeTicket).
  const pushedFix = cloud && pushed?.kind === 'fix' ? { cloudFix: 'new', pushed: true } : {};
  if (cloud || s.resume || s.handoff) yield { type: 'place', key, ...placed, ...pushedFix };
  if (archiveHere) yield say(key, 'advanced', `${key}: ${archiveHere.why} (${archiveHere.done}; it stays on needs-you's archive list)`);
  yield { type: cloud ? 'take-cloud-slot' : 'take-slot', key };
  if (checkpoint) return yield { type: 'start', key, how: 'checkpoint', pick };
  if (s.resume) return yield { type: 'start', key, how: 'resume' };
  if (s.handoff) return yield { type: 'start', key, how: cloud ? 'cloud-handoff' : 'handoff', pick };
  if (cloud) return yield { type: 'start', key, how: 'cloud', pick };
  // An earlier setup in this pass found the local database down: no other worktree is set up on it.
  if (s.dbDown) {
    yield wait('rerun', 'held, the local database is not answering (health); it spawns on the first pass it answers');
    return yield { ...skip, why: DB_WHY };
  }
  return yield* afterSetup(s, pick, yield { type: 'setup', key }, { place: placed, ...(trial ? { trial } : {}) });
}

// The verdict on a local ticket once its worktree setup has run; `more` is what a start's carries besides.
function* afterSetup(s, pick, setup, more) {
  const { t } = s;
  const key = t.key;
  const skip = { type: 'skip', key };
  // A remote that did not answer is the machine's, not the ticket's: it stays queued for the next pass.
  const remoteDown = (why) => waitOn(key, 'rerun',`${key}: held, origin did not answer (${why}); it spawns on a pass origin answers`);
  if (setup.hung) {
    yield remoteDown(setup.hung);
    return yield { ...skip, why: ORIGIN_WHY };
  }
  // A Desk conversation holds the worktree setup would build: the hold is recorded, and it waits.
  if (setup.held) return yield skip;
  const fetchHung = !setup.ok && /FAIL: git fetch origin did not answer within \d+s/.exec(setup.out)?.[0];
  if (fetchHung) {
    yield { type: 'remote-hung', why: `git fetch ran past its ${s.fetchLimit} seconds earlier in this run` };
    yield remoteDown(fetchHung.replace(/^FAIL: /, ''));
    return yield { ...skip, why: ORIGIN_WHY };
  }
  if (!setup.ok) {
    const why = `${setup.retried}${whyOf(setup.out)}`;
    // The local database not answering is the machine's, not the ticket's: it stays queued, and the
    // database health check is marked failing so the hold starts now and lifts once it answers.
    const pgDown = setup.out.split('\n').find((l) => /FAIL: cannot reach Postgres in container/.test(l));
    // Unless the database check answered on this pass, and this ticket waited on it before: then the
    // container is up and setup still cannot use it (a role it lacks, say), which waiting will not fix.
    if (setup.exitOk === false && pgDown && !(s.dbUp && t.db_wait)) {
      if (!s.dry) yield set(key, `db_wait=${s.at}`);
      yield { type: 'db-down', why: pgDown.replace(/^.*?FAIL: /, '').trim() };
      yield waitOn(key, 'rerun', `${key}: worktree setup could not reach the local database, so it stays queued and spawns on the first pass the database answers`);
      return yield { ...skip, why: DB_WHY };
    }
    const answered = pgDown ? ' (the local database check passes, so waiting for it will not clear this)' : '';
    return yield { type: 'park', key, line: `worktree setup failed, not spawned — ${why}${answered}` };
  }
  if (t.db_wait && !s.dry) yield set(key, 'db_wait=null');
  // Its design found nowhere, or no browser to render it: no worker starts to build from a guess.
  const designPark = [...setup.out.matchAll(/\[setup-worktree\] design-park=(.+)/g)].pop()?.[1]?.trim();
  if (designPark) return yield { type: 'park-ask', key, line: designPark, design: true };
  return yield { type: 'start', key, how: 'local', pick, setup, ...more };
}

// The lines of setup-worktree.sh's output that say why it failed, else its tail.
export const whyOf = (out) => out.split('\n').filter((l) => /FAIL|WARNING|failed|cannot lock ref/.test(l)).slice(-3).join(' ') || out.slice(-200);
