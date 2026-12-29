#!/usr/bin/env node
// The autopilot supervisor: launchd on macOS, or a systemd user timer on Linux, runs a pass in this
// repo every few minutes while a batch is live, and within seconds of a worker exiting (its exit file in
// <repo state>/exits wakes a tick), keeps the repo's merge driver running, and starts both again at
// login. No model is in the loop.
// Run it from inside the repo (or with DESK_REPO_DIR set): the repo decides which config applies.
//   node supervisor.mjs install [--interval <s>] [--reload]
//                                                  install or update this repo's launchd agent, or its
//                                                  systemd service, timer and path unit (default: the interval it
//                                                  last ran at, else 180s); --reload reloads it even when unchanged
//   node supervisor.mjs uninstall                  remove it: no further passes run for this repo; its interval is
//                                                  kept for the next install
//   node supervisor.mjs status                     the agent, then each batch: whether it is handed over, its log's tail
//   node supervisor.mjs tick [--foreground]        one interval; launchd or systemd runs this at login and every interval.
//                                                  It starts the work detached and returns; --foreground does it here
//
// A tick acts only on a batch the orchestrator handed over at Stage 4 (`queue.mjs set-batch
// supervised=true`), so a batch still being triaged or planned never gets a pass before Stage 3 asks;
// the log says so once per batch. The one batch it takes over itself is a session's (`supervised` unset)
// in a repo whose config §3b "Batches run by" is `supervisor`, once that session has run a pass and then
// none for two pass intervals (takeOver): its loop stopped, and a standing batch has no next batch to
// hand over at Stage 4. For a handed-over batch, each tick:
//   - skips, saying so in the log, while a pass holds <state>/orchestrator.lock or the previous tick's
//     run still holds <state>/supervisor.lock;
//   - first reads every declared config row through `desk-env get --json`: a fatal error (a value the
//     row's reader refuses today) runs no pass that tick and pushes one item naming the row, once until
//     the row changes. An error that is not fatal never blocks; DESK_CONFIG_PREFLIGHT=off, in the tick's
//     environment or when `install` runs, turns the check off;
//   - runs `pass.mjs --json` with only the Stage 3 approvals recorded with the batch: `approved.workers`
//     becomes AUTOPILOT_USER_APPROVED=1, `approved.base_push` AUTOPILOT_BASE_PUSH_APPROVED=1, and either
//     one inherited from the environment is dropped, so the supervisor never grants what it was not given;
//   - appends the report to <state>/supervisor.log;
//   - sends one desktop notification (notify-sender.mjs: Desk.app's while it runs, else notify.mjs's, and
//     none for what Settings · Notifications holds back) for the pass's `push` entries the last notification did not carry
//     (the check-in digest, a production-broken park, a failing health check), or for a pass that
//     refused or failed, and for each ask handed on whose question-handling arm pushes it
//     (question-arms.mjs), an idle tick included;
//   - once every batch has run, starts the repo's one merge driver (merge-driver.sh --all-batches) when a
//     batch's pass left tickets to merge (where §3 autopilot-merge and pr-merge-green are both `yes`, or
//     the batch's `approved.merge` is true where they are `yes` or `ask`: the driver reads it itself),
//     or, under §3's own grant, the standing batch has a desk PR no ticket owns or §4 Dependabot merge
//     (or §3b "Unblock: untended Dependabot PRs" at `on`) admits a bump, with or without tickets, and no driver holds the repo's lock, the standing batch's <state>/merge-driver/repo.lock.d (a batch's
//     own <state>/merge-driver.lock.d is a session's driver of that batch, which it leaves), its output in that batch's
//     <state>/merge-driver.log. A running driver logs nothing; once the one it started has stopped, the
//     next tick logs why from that log (and keeps it in the standing batch's supervisor.json), and after
//     2 failed starts in a row sends one notification naming the repo and the reason;
//   - when a pass exits needing the person, hands what the recovery rules never settle to the check-in
//     digest and starts one headless decider session (decider.mjs) for the rest, unless one is still
//     running, leaving to code what a code step settles under config §3b "Decider: judgement items
//     only"; each tick stops a decider past its time, and records what an ended one cost, settled
//     and handed on, in the log and the batch notes, and in decider.jsonl what the weekly settle counts read;
//   - first, where config §3b "Intake query" names a query, runs standing intake (intake.mjs) at most
//     every 15 minutes: it admits the new tickets a worker can take, starting a batch handed over at
//     once if none is live, and its lines go into the tick's report, after those of any ticket a
//     producer pushed since the last tick (intake.mjs push, which starts a tick at once); then admits
//     again a ticket refused as already covered whose question the person answered build, or narrow
//     once its Jira ticket was edited (intake.mjs readmit);
//   - then, where config §3 sentry-read is `yes`, runs the Sentry watcher (sentry-watch.mjs) at most
//     every 5 minutes: it records each issue matching §3b Sentry anomaly rule once and starts at most
//     one investigator at a time, or hands the issue to the check-in digest; each tick, whatever
//     sentry-read says now, it records what each investigator found and stops one past its time; its
//     lines follow intake's. An investigation that started no work sends one notification naming the
//     Sentry issue and why (investigationsUnstarted);
//   - once a pass reports the batch idle, runs no pass and starts no driver until the queue changes
//     (a new batch, or a ticket admitted or requeued into this one), a park is answered (answer.mjs),
//     or, with anything parked, failed or held behind a blocker in no batch (held_outside), or a PR
//     no ticket owns recorded (ticketless_prs, which only a pass drops once the PR is merged or closed),
//     or a tracker Done step still owed (tracker_done due: only a pass sees the key's last PR merged),
//     DESK_IDLE_RECHECK_MS (30 minutes) has passed since the batch went idle, so a pass sees what
//     cleared a park, or landed a blocker, outside the queue; DESK_RUN_RECHECK_MS (2 minutes) while a
//     park a pass settles waits on an Actions run, a PR's checks or a lock slot; or a park's timer
//     (timersOver) or a failed ticket's retry (the verdict's next_at) falls due. The standing batch also ends its
//     idle when either free-slot row in config §3b changes, and, with "Propose candidates for a free
//     slot" on, once CANDIDATES_EVERY_MS (30 minutes) has passed, so a pass lists the tracker's
//     candidates and, with "Admit candidates" on too, admits one; with either row off, on the same
//     interval while the last listing named the person's own tickets, so a pass times their wait. Each idle tick refreshes the
//     batch's heartbeat (so desk-q and needs-you read it as run, not stopped), and still runs the
//     check-in (killed past 5 minutes, DESK_CHECKIN_TIMEOUT_MS) and moves the weekly maintenance
//     window and the auto-release on (maintenance.mjs step), pushing what the step pushes, and runs the
//     batch's findings filing (desk-findings.mjs step) once it is due;
//   - once a pass found nothing that could start, no worker running, and changed nothing, runs no pass
//     while the batch is unchanged (unchangedSig), saying so in the log, for at most
//     DESK_IDLE_RECHECK_MS; whatever ends an idle batch's rest ends this one's too.
// Each tick also keeps `code` in supervisor.json: the installed version (installed.mjs), and whether
// this agent and the running merge driver started at an older one (`old_code`), and when (`at`). It
// records what that tick saw, and is written every tick, a resting batch's included: the
// supervisor-code promise (promises.mjs) reads the write as the tick. desk-q judges old code for
// itself, from the loaded agent's plist and the driver's lock.
// A driver on old code that waits between loops is restarted on the installed code (installed.mjs
// restartDriver); one mid-loop is left, logged once, and none is moved while a pass runs (it holds
// supervisor.lock for the restart).
//
// A worker's exit wakes a tick too: spawn-worker.sh renames <KEY>.<ts>.json into <repo state>/exits,
// which launchd watches (WatchPaths, at most one tick per 20s) or a systemd path unit does. A tick
// deletes the exit files its passes have seen, runs another round when exits landed while one ran, and
// runs nothing when it finds none within a minute of deleting some, since that deletion woke it. One
// tick at a time runs woken rounds (supervisor.tick.lock), each at least 20s after the last, and a
// round's passes count a quiet pass only once an interval has passed since the last that did. One more
// woken tick waits (supervisor.tick.wait), passing the batches that round has left overdue (sideRound);
// any other ends at once, as the one waiting reads its exit too.
// A woken round passes the standing batch and the feature batches its exits came from (the batch whose
// queue holds the ticket, or whose state holds its worker's exit record; every batch for a ticket in
// none), and leaves each other feature batch to its timer: the first round an interval after the last
// that passed every batch passes every batch again, whatever started it (exitBatches, wokenSkips).
// A pass that recorded fix tries no worker has started leaves a wake there too (pass/fix-tries-run.mjs
// wakeForTries), which passes the batch it names and no other. One left after the third round in a row is
// deleted, so it starts no fourth: the timer's pass starts the try (supervisor-ticks.mjs roundDone).
//
// A subscription's limit holding a batch's waiting tickets wakes a tick too, at its reset, with no worker
// running (capacity-check.mjs): each pass leaves the batch's next check in <batch state>/supervisor.check.json,
// and the tick that ends with one due before the next interval waits for it. The pass it starts reads an
// OpenCode Go pool again before anything may start; one that cannot be read stays held and is tried again at
// growing waits. A Claude limit has no reader but a model call, and Codex's logs hold nothing newer with no
// worker running, so for either that pass goes by the known reset.
//
// Before the round's passes, each tick reads every open ticket, epic and promotion PR of the round's batches in batched
// GraphQL queries (pr-status-batch.mjs) and names the file it keeps to the passes in DESK_PR_TICK, so a
// pass reads those PRs' status from it rather than one `gh pr view` each.
// Each round records how long each step before its passes took, when its first pass started, its
// total, and the exits that woke it (<repo state>/supervisor.rounds.jsonl, noteRound); a step over 30s
// gets a line in the standing batch's log too.
// After intake, each tick runs repo-templates.mjs check, which at most hourly records in the standing
// batch's templates.json which of the repo's committed copies of desk's templates are behind them.
// After every batch, a tick starts the model router's shadow observer for the repo, detached, where it is on and a
// pass has ended since its last run (model-router-observer-run.mjs).
// After every batch, each tick refreshes the machine-wide Levers page (levers-refresh.mjs) and each repo's
// unblock map (unblock-refresh.mjs), and the first of a UTC day records each subscription's quota use (quota-snapshot.mjs).
// The first of a local day on this computer builds the Models screen's routes (models-routes.mjs),
// and once a week one looks for coding scores in Common Crawl's archive (models-archive.mjs).
// After intake, a tick not pinned to one batch runs the hourly promises check (promiseCheck): a needs-you
// item and a serious desk finding for each promised flow whose evidence stopped, cleared once it is back.
// Before its batches, each tick checks the WSL page-cache reclaim's gap and runs one when it is due
// (reclaimCheck), so the reclaim runs whether or not a session holds `desk-env mem watch`.
// Then it records the machine's load (machine-load.mjs): a sample at most every 5 minutes, whichever
// repo's tick comes first, and an hourly rollup of them.
// Once a local day per computer, the first tick of any configured repo runs graduation.mjs daily: on an
// early-channel computer it records which new behaviour settings read on and opens the flip PR of each
// one due; each PR it opens goes in the standing batch's decision log, so the check-in digest lists it.
// On macOS each tick, at its start, before each batch's pass and after its round, keeps idle system sleep
// off while a pass runs or any batch has a running worker, a handed-over batch not yet at rest, or the merge
// driver with something to merge (keepAwake, a timed
// `caffeinate -i` recorded in <repo state>/keep-awake.json), and lets it go once none has.
// Each tick records, for every batch it finishes its step in, when it did and what kept it from running
// a pass, if anything did (<batch state>/supervisor.ticked, repo-stall.mjs noteTick): a refused config
// row, a run holding the batch's lock, or a pass that refused or failed. Such a tick writes no heartbeat,
// and the record is what tells a batch its supervisor still ticks from one it stopped ticking.
// A tick runs intake once, then every batch the repo holds (batches.mjs listBatches), one after another:
// those with a ticket ready to start and a worker slot free first (passOrder), otherwise the standing
// batch, then each named batch. Each runs as above in its own state folder, with
// notifications titled with the repo and the batch, and with DESK_BATCH naming it and
// DESK_DEFAULT_BRANCH removed, so its pass reads its own base; the one merge driver merges each onto
// its own base too. One batch that fails leaves
// the rest to run. A named batch whose epic's plan has been answered in /desk-needs-you is acted on
// before its pass (epic-plan.mjs actOnPlan): started, started with the edit applied, asked again
// naming what could not be applied, or discarded. Each named batch first gets its archive check (batch.mjs archiveCheck): once its
// last promotion PR is merged, or its promotion PR closed, or its base holds nothing to promote and nothing waits to run in it
// a week on, with no ticket running and no ticket PR open, it is moved under
// batches/.done/, logged in the standing batch's log, and not run. A merge driver still merging for such
// a batch is stopped first (the repo's one driver, started again without it), and the batch is not run until a later tick archives it. An explicit DESK_BATCH, DESK_QUEUE or
// DESK_AUTOPILOT_STATE names one batch, and a tick runs only that one, with no archive check.
import { existsSync, readFileSync, readdirSync, writeFileSync, appendFileSync, mkdirSync, rmSync, renameSync, statSync, openSync, closeSync, fstatSync, readSync, utimesSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { spawnGroupSync } from './group-sync.mjs';
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { effectiveMode } from './ask-gate.mjs';
import { psRows } from './ps-rows.mjs';
import { ghCallPath } from './gh-calls.mjs';
import { startTimes } from './leases.mjs';
import { readQueue, describeCrash, isHeld, localDay, bareHold, dateHeld, untilHeld, spinePark, batchConcurrency, IDLE_RECHECK_MS, RUN_RECHECK_MS, openTicketPrs, waitingOnRun } from './batch-state.mjs';
import { readyToStart, waitsForCredit } from './pass/shared.mjs';
import { batchPinned, runBatches, listBatches, alive, orchestratorHolder, supervisorHolder, sweptByTickets, ticketPrOpen, driverOwed, batchFingerprint as fingerprint, foundIdle, idleAs } from './batches.mjs';
import { blockersOf } from './queue-states.mjs';
import { tryLockFile, unlockFile, writeTextAtomic } from './dir-lock.mjs';
import { archiveCheck } from './batch.mjs';
import { intakeQuery, prOpen, handedByIntake, takePushed, pushWaiting, coveredAnswers, coveredDrops } from './intake.mjs';
import { handedBySentry, unstartedInvestigations } from './sentry-watch.mjs';
import { admitCandidatesOn, slotCandidatesOn, slotOwn, CANDIDATES_EVERY_MS } from './candidates.mjs';
import { actOnPlan } from './epic-plan.mjs';
import {
  TICK_ENV,
  TICK_FILE,
  mirrorFresh,
  readStatuses,
  readTick,
  tickLine,
  writeTick,
} from './pr-status-batch.mjs';
import { checkCond } from './clears-when.mjs';
import { checkDue, deferCheck, nextCheck, readCheck, writeCheck } from './capacity-check.mjs';
import { goRetryAt } from './go-usage.mjs';
import { covers, readApprovals } from './housekeeping.mjs';
import { decisionsPath } from './next-activity.mjs';
import { appendMetrics, killedLine, lastJsonLine } from './pass-metrics.mjs';
import { readCloseouts } from './closeout.mjs';
import { admits, untendedMode } from './dependabot.mjs';
import { postMergeDue } from './post-merge.mjs';
import { ownsDesignRef, sweepDue as designRefSweepDue } from './design-refs.mjs';
import {
  STANDING_ROW,
  promotionRef,
  standingOn,
} from './promotion.mjs';
import { revertFirstDue, revertFirstMode } from './revert-first.mjs';
import { followDueSince } from './follow-steps.mjs';
import { waitsOnPass } from './pass/follow-waits.mjs';
import { followOnPending } from './harvest.mjs';
import { readWatch, WATCH_EVERY_MS } from './promises.mjs';
import { outAt, pushClaim, theirTicket } from './needs-you.mjs';
import { pushList } from './needs-you-contract.mjs';
import { baseFixLive } from './desk-q-audit.mjs';
import { auditEnded } from './levers-audit.mjs';
import { readInstalled, oldCode, lockVersion, plistPath, unitDir, unitPath, readUnit, restartDriver, installedInterval, DEFAULT_PASS_INTERVAL_S, loadLaunchd, unitQuote } from './installed.mjs';
import { supervisorLabel, launchdDomain, supervisorLoaded, backend, systemctl, unloadAgent, platform, runByValue } from './run-by.mjs';
import { notify as show } from './notify.mjs';
import { flushUnread, held as heldBy, holdKeys, kindOf, readNotifyPrefs, routeOf, send, shownOnly } from './notify-sender.mjs';
import { reclaimTick } from './vmmem-reclaim.mjs';
import { loadTick } from './machine-load.mjs';
import { treeTick } from './proc-tree.mjs';
import { limitName, resetText } from './usage-limit.mjs';
import { batchHold } from './call-login.mjs';
import { lastBeat, writeBeat, dueTick, loopFrom, liveRunning, runningIn, PASS_LIMIT_ENV } from './borrow.mjs';
import { untilMet } from './hold-until.mjs';
import { findStalls, lastTick, noteTick, pushStalls, readTickLock, tickLockFile, tickLockStuck } from './repo-stall.mjs';
import { recordAsks } from './ask-ledger.mjs';
import { raised, duePushes, markPushed } from './question-arms.mjs';
import { due as filingDue, retryDue } from './findings-log.mjs';
import { DECIDER_TIMEOUT_MS, deciderItems, presort, freshItems, handItems, pruneHanded, readHanded, dropHanded, answered, liveState, startDecider, readResult, outcome, reportLine, noteOutcome, runningBatches, restateKeys, baseSyncLine, takeGaps, gapTextWanted, withGapText,
  JUDGEMENT_ROW, judgementMode, judgementSort, logDecider, repeatRows, sessionRow, startRow, ticketOfItems } from './decider.mjs';
import { recover } from './run-claims.mjs';
import { recordCalls, recordDebits } from './usage-ledger.mjs';
import { ruleModes } from './reconcile-modes.mjs';
import { dailyDone as graduationDone } from './graduation.mjs';
import { startObserver } from './model-router-observer-run.mjs';
import { archiveDue, routesDue } from './models-owner.mjs';
import { appendDecisions, decisionEntry } from './decisions.mjs';
import { asker } from './subcommands.mjs';
import { supervisorUsage } from './supervisor-commands.mjs';
import { appendTick, appendTrimmed, exitKeys, isOffer, killedPass, lockOutcome, nextWake, roundDone, unchangedTick, wakesOf } from './supervisor-ticks.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// A filing run is due, or a filed ticket's admit refused only for now is due again.
const findingsDue = (state) => filingDue(state) || retryDue(state).length > 0;
const DEFAULT_INTERVAL = DEFAULT_PASS_INTERVAL_S;
const MIN_INTERVAL = 60;
// A pass still going after this is hung, and launchd or systemd starts no tick while one runs. A pass
// can take many minutes: it starts several workers, each a minute and more (spawn-worker.sh's
// preflight). The pass is given this limit (DESK_PASS_LIMIT_MS) and starts nothing that can wait past its
// soft deadline, nor a worker the time left does not cover (pass/soft-deadline.mjs), so it reaches its
// verdict inside it. At the limit all it started ends with it, but for the jobs it detached, which lead
// process groups of their own (group-sync.mjs). The tests shorten it.
const PASS_TIMEOUT_MS = Number(process.env.DESK_PASS_TIMEOUT_MS) || 20 * 60 * 1000;
// What an install passes on to the agent: the location roots, so the tick reads the same config and
// scripts, and the config check's switch.
const PASS_ON = ['DESK_HOME', 'DESK_CONFIG_ROOT', 'DESK_CONFIG_PREFLIGHT'];
// A worker's exit wakes a tick: spawn-worker.sh renames <KEY>.<ts>.json into the repo's exits folder,
// whichever batch the worker is in, and launchd starts a tick at most once per WAKE_THROTTLE_S.
const WAKE_THROTTLE_S = 20;
// The tick's own deletion of the exit files it consumed wakes it again: a tick that finds none this soon
// after one deleted some runs nothing.
const WAKE_QUIET_MS = 60 * 1000;
// Exits that land while a tick's passes run get another round of passes, up to this many in all.
const WAKE_ROUNDS = 3;
// A round starts at least this long after the one before it, on either backend, so the exits of one
// burst fold into one more round however short a pass is (the tests shorten it).
const WAKE_GAP_MS = Number(process.env.DESK_WAKE_GAP_MS) >= 0 && process.env.DESK_WAKE_GAP_MS ? Number(process.env.DESK_WAKE_GAP_MS) : WAKE_THROTTLE_S * 1000;
const exitsDir = E.exitsDir;
const repoFile = (name) => join(E.repoStateOf(E.stateDir()), name);
const wakeFile = () => repoFile('supervisor.wake');
// The interval of the agent uninstall last removed, for an install that names none.
const intervalFile = () => repoFile('supervisor.interval');
const validInterval = (n) => Number.isInteger(n) && n >= MIN_INTERVAL;
// The installed agent's interval, else the one recorded when it was removed, else the default.
function lastInterval() {
  const installed = Number(installedInterval(E.repoSlug()));
  if (validInterval(installed)) return installed;
  try { const n = Number(readFileSync(intervalFile(), 'utf8').trim()); return validInterval(n) ? n : DEFAULT_INTERVAL; } catch { return DEFAULT_INTERVAL; }
}
function recordInterval() {
  const n = Number(installedInterval(E.repoSlug()));
  if (!validInterval(n)) return;
  try { mkdirSync(dirname(intervalFile()), { recursive: true }); writeFileSync(intervalFile(), `${n}\n`); } catch { /* the next install uses an older record, else the default */ }
}
const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

const die = (msg, code = 1) => { console.error(`supervisor: ${msg}`); process.exit(code); };
const label = supervisorLabel;
const domain = launchdDomain;

// ---- launchd ---------------------------------------------------------------------------------
const loaded = supervisorLoaded;

// ---- systemd -----------------------------------------------------------------------------------
// The service runs one tick; the timer runs it at once when started (at install and at login) and an
// interval after each run, the path unit whenever an entry in the exits folder changes, and systemd
// starts no second run while one is still active. The tick returns at once, so a burst of exits (and the
// deletions that consume them) starts the service many times a minute: with systemd's start limit (5 in
// 10 s by default) that would fail the service, and with it the path unit and the timer, so it is lifted.
function units(slug, job) {
  const service = ['[Unit]', `Description=desk-skills supervisor for ${slug}`, 'StartLimitIntervalSec=0', '', '[Service]', 'Type=oneshot',
    `ExecStart=${[process.execPath, job.script].map(unitQuote).join(' ')} tick`,
    `WorkingDirectory=${job.cwd.replace(/%/g, '%%')}`,
    ...Object.entries(job.env).map(([k, v]) => `Environment=${unitQuote(`${k}=${v}`)}`),
    `StandardOutput=append:${job.log.replace(/%/g, '%%')}`, `StandardError=append:${job.log.replace(/%/g, '%%')}`,
    // The tick leaves the merge driver behind it; systemd would otherwise kill it when the tick exits.
    'KillMode=process', ''].join('\n');
  const timer = ['[Unit]', `Description=desk-skills supervisor for ${slug}, every ${job.interval}s`, '', '[Timer]',
    'OnActiveSec=0', `OnUnitActiveSec=${job.interval}s`, 'AccuracySec=1s', '', '[Install]', 'WantedBy=timers.target', ''].join('\n');
  const path = ['[Unit]', `Description=desk-skills supervisor for ${slug}, on a worker's exit`, '', '[Path]',
    `PathChanged=${job.exits.replace(/%/g, '%%')}`, `Unit=${label(slug)}.service`, '', '[Install]', 'WantedBy=paths.target', ''].join('\n');
  return { service, timer, path };
}
const sysFail = (what, r) => die(`systemctl --user ${what} failed: ${(r.stderr || r.stdout || r.error?.message || '').trim()}`);
// Without lingering, systemd stops a user's timers once their last session ends. On WSL that is not
// enough: WSL stops the whole distro once the last process started from Windows exits, and no systemd
// unit, lingering or not, keeps it up, so install says so there whatever lingering is.
function lingerNote() {
  const r = spawnSync('loginctl', ['show-user', String(process.env.USER || process.getuid()), '-p', 'Linger'], { encoding: 'utf8' });
  const linger = /^Linger=no$/m.test(r.stdout ?? '') ? ' Lingering is off, so ticks stop once you log out; `loginctl enable-linger` keeps them running.' : '';
  const wsl = E.isWSL() ? ' On WSL, ticks run only while WSL is up, and lingering does not keep it up: WSL stops once every terminal closes. Keep a terminal open, or add a Windows Task Scheduler entry at logon that runs `wsl.exe --exec sleep infinity` (with `-d <distro>` if this is not your default distro), with "Stop the task if it runs longer than 3 days" turned off.' : '';
  return linger + wsl;
}

function installSystemd(slug, job, reload) {
  const text = units(slug, job);
  const names = [`${label(slug)}.timer`, `${label(slug)}.path`];
  const same = ['service', 'timer', 'path'].every((k) => existsSync(unitPath(slug, k)) && readFileSync(unitPath(slug, k), 'utf8') === text[k]);
  // A path unit that failed (an older service's start limit) wakes nothing, though the timer still runs.
  const pathUp = () => systemctl('is-active', '--quiet', `${label(slug)}.path`).status === 0;
  if (!reload && same && loaded(slug) && pathUp()) {
    console.log(`supervisor: ${label(slug)} is already installed and loaded, unchanged (every ${job.interval}s, log ${join(job.state, 'supervisor.log')})`);
    return;
  }
  mkdirSync(unitDir(), { recursive: true });
  for (const k of ['service', 'timer', 'path']) writeFileSync(unitPath(slug, k), text[k]);
  let r = systemctl('daemon-reload');
  if (r.status !== 0) sysFail('daemon-reload', r);
  const was = loaded(slug);
  // A unit a start limit failed starts again only once its failed state is cleared; one not failed is unaffected.
  systemctl('reset-failed', `${label(slug)}.service`, ...names);
  r = was ? systemctl('restart', ...names) : systemctl('enable', '--now', ...names);
  if (r.status !== 0) sysFail(`${was ? 'restart' : 'enable --now'} ${names.join(' ')}`, r);
  // `enable` covers the next login; a unit restarted while loaded may still be disabled.
  if (was) systemctl('enable', ...names);
  console.log(`supervisor: installed ${label(slug)}: a pass every ${job.interval}s and at login for a batch handed over at Stage 4 (queue.mjs set-batch supervised=true); log ${join(job.state, 'supervisor.log')}.${lingerNote()}`);
}

function install(interval, reload = false) {
  const slug = E.repoSlug();
  if (!backend()) die('the supervisor needs macOS launchd or Linux systemd, so it cannot run on this computer');
  let root;
  try { root = E.repoRoot(); } catch (e) { die(e.message); }
  if (!existsSync(root)) die(`§2 Primary repo root ${root} does not exist here`);
  const state = E.stateDir();
  mkdirSync(state, { recursive: true });
  const exits = exitsDir();
  // launchd and systemd both watch a folder that is not there yet; it only means no worker exit wakes a tick.
  try { mkdirSync(exits, { recursive: true }); } catch { /* the interval still runs every tick */ }
  // A release folder on PATH (its gh-shim) is named through ~/.claude/desk/bin, which outlives it.
  const env = { PATH: E.stablePath(process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'), DESK_REPO_DIR: root };
  for (const k of PASS_ON) if (process.env[k]) env[k] = process.env[k];
  // The desk version the agent was loaded at, so a tick can tell its plist or service predates the install.
  const version = readInstalled()?.commit;
  if (version) env.DESK_AGENT_VERSION = version;
  // Loaded from a release folder, the agent runs through ~/.claude/desk/bin, so each tick loads the
  // release current then and never one an install has since pruned.
  const dir = E.runBin() === HERE ? E.binDir() : HERE;
  if (backend() === 'systemd') {
    installSystemd(slug, { script: join(dir, 'supervisor.mjs'), cwd: root, env, interval, state, exits, log: join(state, 'supervisor.agent.log') }, reload);
    return;
  }
  const job = {
    Label: label(slug),
    ProgramArguments: [process.execPath, join(dir, 'supervisor.mjs'), 'tick'],
    WorkingDirectory: root,
    EnvironmentVariables: env,
    // At login, then every interval, and whenever a worker's exit file lands in the exits folder, at
    // most once per ThrottleInterval. launchd starts no second tick while one still runs.
    RunAtLoad: true,
    StartInterval: interval,
    WatchPaths: [exits],
    ThrottleInterval: WAKE_THROTTLE_S,
    StandardOutPath: join(state, 'supervisor.agent.log'),
    StandardErrorPath: join(state, 'supervisor.agent.log'),
    // The tick leaves the merge driver behind it; launchd would otherwise kill it when the tick exits.
    AbandonProcessGroup: true,
  };
  const r = loadLaunchd(job, plistPath(slug), { loaded: () => loaded(slug), reload });
  if (r.error) die(r.error);
  if (!r.changed) {
    console.log(`supervisor: ${label(slug)} is already installed and loaded, unchanged (every ${interval}s, log ${join(state, 'supervisor.log')})`);
    return;
  }
  console.log(`supervisor: installed ${label(slug)}: a pass every ${interval}s and at login for a batch handed over at Stage 4 (queue.mjs set-batch supervised=true); log ${join(state, 'supervisor.log')}`);
}

function uninstall() {
  const slug = E.repoSlug();
  if (backend() === 'systemd') {
    const names = [`${label(slug)}.timer`, `${label(slug)}.path`];
    const was = loaded(slug);
    if (was) {
      const r = systemctl('disable', '--now', ...names);
      if (r.status !== 0) sysFail(`disable --now ${names.join(' ')}`, r);
    }
    const kinds = ['service', 'timer', 'path'];
    const had = kinds.some((k) => existsSync(unitPath(slug, k)));
    for (const k of kinds) rmSync(unitPath(slug, k), { force: true });
    if (had) systemctl('daemon-reload');
    console.log(was || had
      ? `supervisor: removed ${label(slug)}: no further passes run for this repo. A merge driver it started keeps running until it is stopped`
      : `supervisor: ${label(slug)} was not installed`);
    return;
  }
  const u = unloadAgent(label(slug), plistPath(slug));
  if (!u.ok) die(u.error);
  console.log(u.removed
    ? `supervisor: removed ${label(slug)}: no further passes run for this repo. A merge driver it started keeps running until it is stopped`
    : `supervisor: ${label(slug)} was not installed`);
}

// ---- state -----------------------------------------------------------------------------------
// <state>/supervisor.json: the queue fingerprint a pass reported idle, and the items last notified.
const stateFile = (state) => join(state, 'supervisor.json');
function readState(state) {
  try { return { idle: null, notified: [], ...JSON.parse(readFileSync(stateFile(state), 'utf8')) }; } catch { return { idle: null, notified: [] }; }
}
// Through a temporary file and a rename, so a reader never parses half a file.
const writeState = (state, s) => writeTextAtomic(stateFile(state), `${JSON.stringify(s, null, 2)}\n`);

// Whether the batch records a PR no ticket owns (pass/ticketless-prs.mjs), which keeps its idle rechecking.
const ticketlessHeld = (q) => Array.isArray(q.ticketless_prs) && q.ticketless_prs.length > 0;
// A ticket whose tracker Done step the pass still owes (pass/tracker-done.mjs: another PR on its key open).
const trackerDoneOwed = (q) => Object.values(q.tickets ?? {}).some((t) => t?.tracker_done === 'due');
// A red-base repair whose fix the pass has not pushed yet, the base red or green (pass/repair-superseded.mjs).
const repairPushOwed = (q) => Object.values(q.tickets ?? {}).some((t) => t?.push_owed);

// What a pass of a batch with nothing to start reads, as one hash, or null where its next pass may not be
// skipped as unchanged: a worker runs (a base conflict fix included), a ticket could start (one held only
// on another batch's files, or on a time or condition now met, included), or its base is red or cannot
// sync. The hash is of the queue, less what a pass that changes nothing rewrites (its own record, the
// version, every time gone by), and `outside` (outsideSig). A time still to come stays in it until it
// comes, so a timer falling due is a change. The default branch moving is not one: a base's sync with it
// waits for the recheck.
const UNREAD_FIELDS = new Set(['pass', 'version', 'person_use']);
const ANY_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::[\d.]+)?(?:Z|[+-]\d\d:\d\d)/gi;
function unchangedSig(q, outside, now = Date.now()) {
  const rows = Object.values(q.tickets ?? {});
  if (outside == null || rows.some((t) => t.state === 'running' || readyToStart(t) || holdOver(t)) || baseFixLive(q, null) !== false || q.base_red || q.base_sync_failing) return null;
  const own = JSON.stringify(q, (k, v) => (typeof v === 'string' ? v.replace(ANY_TIME, (at) => (Date.parse(at) > now ? at : 'T')) : v));
  const { tickets, ...batch } = JSON.parse(own);
  for (const k of UNREAD_FIELDS) delete batch[k];
  return createHash('sha1').update(JSON.stringify([batch, tickets, outside])).digest('hex');
}
// Whether a held ticket's date has come or its condition is met, so the next pass releases it.
function holdOver(t) {
  const day = dateHeld(t)?.until, cond = untilHeld(t)?.cond;
  return Boolean(day && day <= localDay()) || Boolean(cond && untilMet(cond, { runningOf: (slug) => liveRunning(slug) }));
}
// The park timers of `q` that had come by `now`, each as `<ticket> <time>`, so a timer moved is another one.
function timersOver(q, now) {
  const due = ({ park }) => park?.clears_when?.kind === 'after' && checkCond(park.clears_when, { now: () => now }).holds;
  return Object.values(q.tickets ?? {}).filter((t) => t.state === 'parked' && due(t)).map((t) => `${t.key} ${t.park.clears_when.at}`);
}
// The PRs a pass of `q` acts on: its tickets' open ones and its unmerged epic or promotion PR.
const passPrs = (q) => [...new Set([...openTicketPrs([q]), ...(q.promotion?.pr && !q.promotion.merged_at ? [Number(q.promotion.pr)] : [])])];
// What such a pass reads outside its queue: those PRs as this tick read them (a waiting tick reads
// none itself, so as the round in progress did), the state of each blocker another batch holds, a
// named batch's base at origin, the installed desk and the repo's config. Null where a PR was not read.
function outsideSig(q) {
  try {
    const prs = passPrs(q);
    const views = prs.length ? readTick(process.env[TICK_ENV] ?? repoFile(TICK_FILE), E.ghRepo()) : new Map();
    if (prs.some((n) => !views.has(n))) return null;
    const keys = new Set(Object.values(q.tickets ?? {}).filter((t) => t.state !== 'done').flatMap(blockersOf).filter((k) => !q.tickets[k]));
    const elsewhere = !keys.size ? [] : listBatches().flatMap((b) => {
      let o;
      try { o = readQueue(b.queue); } catch { return []; }
      return [...keys].filter((k) => o.tickets?.[k]).map((k) => [k, o.tickets[k].state, o.tickets[k].merged_at ?? null]);
    });
    return [prs.map((n) => [n, views.get(n)]), elsewhere, originHead(q), readInstalled()?.commit ?? null, statSync(E.configPathOrNull()).mtimeMs];
  } catch { return null; }
}
// Whether a handed-over batch is at rest: idle, or left unchanged by a pass that had nothing to start
// (s.unchanged, unchangedSig). Its tick skips the pass on either, and keepAwake reads it as no work.
function restOf(q, s) {
  const idle = idleAs(s, q);
  const outside = idle ? null : outsideSig(q);
  const unchanged = !idle && Boolean(s.unchanged) && s.unchanged.sig === unchangedSig(q, outside);
  return { idle, unchanged, outside };
}

// Config §3b "Propose candidates for a free slot" and "Admit candidates for a free slot" as
// `<propose>/<admit>`, for the standing batch only, where the pass lists and admits them; null otherwise.
function slotRows() {
  try { return E.batchName() ? null : `${slotCandidatesOn() ? 'on' : 'off'}/${admitCandidatesOn() ? 'on' : 'off'}`; } catch { return null; }
}

// The pid holding the merge-driver lock, or null. A lock with no pid yet is a driver starting up.
const driverHolder = E.mergeDriverHolder;

// What runs old desk code: this agent, by the version its plist was loaded at, and the running merge
// driver, by the version it wrote into its lock, each against the installed version. A version not
// recorded predates recording it, so it counts as old once an installed version is known.
function codeRecord(state) {
  const installed = readInstalled();
  const agent = process.env.DESK_AGENT_VERSION || null;
  const pid = driverHolder(state);
  let driver = null;
  if (typeof pid === 'number') {
    const version = lockVersion(state);
    driver = { pid, version, old_code: oldCode(version, installed) };
  }
  return { installed: installed?.commit ?? null, supervisor: { version: agent, old_code: oldCode(agent, installed) }, driver, at: new Date().toISOString() };
}
// supervisor.json's `code`, rewritten every tick even when nothing in it moved: a tick that rests an
// unchanged batch writes nothing else, and the promise would read a ticking supervisor as stopped.
// The read and write are a read-modify-write of the whole file, so they run under supervisor.lock, as
// every other writer's that can overlap a tick does. The orchestrator lock is read again once it is taken:
// move-batch.mjs takes that one and then looks for this one, so of the two one always sees the other.
// Where either is held, the holder's own copy of the file would undo this write (or this one its), so
// the content is left to it and only the file's time moves, which is what the promise reads as the tick.
function noteCode(state) {
  if (takeLock(state)) return touchState(state);
  try {
    if (orchestratorHolder(state)) return touchState(state);
    writeState(state, { ...readState(state), code: codeRecord(state) });
  } finally { dropLock(state); }
}
function touchState(state) {
  try { const now = new Date(); utimesSync(stateFile(state), now, now); } catch { /* none yet, or moved: the next tick writes it */ }
}

// A running merge driver on old code is restarted on the installed one once it waits between loops,
// as install.sh's restart does (installed.mjs restartDriver); one mid-loop is left for a later tick.
// `b` is the batch ({name, state, queue}) whose lock it holds, or, with `lock` E.REPO_DRIVER_LOCK, the
// repo's one driver. -> the line to log, or null. A driver left for the same reason as last tick is not
// logged again.
function moveDriver(b) {
  const { state, lock } = b;
  const left = lock ? 'repo_driver_left' : 'driver_left';
  const pid = driverHolder(state, lock);
  const old = typeof pid === 'number' && oldCode(lockVersion(state, lock));
  if (!old && !readState(state)[left]) return null;
  // A pass running now reads the driver, and its own copy of supervisor.json would undo this one's.
  const busy = takeLock(state);
  if (busy) return null;
  try {
    const s = readState(state);
    if (!old) { delete s[left]; writeState(state, s); return null; }
    const from = logSize(driverLog(state));
    const line = restartDriver({ slug: E.repoSlug(), batch: b.name, dir: state, pid, queue: b.queue });
    const now = driverHolder(state, lock);
    if (now !== pid) {
      // The driver this supervisor started carries on under its new pid, so its stop is still read, from
      // where the new one's output starts.
      if (s.driver?.pid === pid && typeof now === 'number') Object.assign(s.driver, { pid: now, started: new Date().toISOString(), from });
      delete s[left];
      s.code = codeRecord(state);
      writeState(state, s);
      return line;
    }
    if (s[left] === line) return null;
    s[left] = line;
    writeState(state, s);
    return line;
  } finally { dropLock(state); }
}

// Tickets whose PR is still to merge: one still to start or running, one held behind a merge or a
// spine, or one done with a PR that is neither merged nor closed. A failed ticket merges nothing.
function toMerge(q) {
  const rows = Object.values(q.tickets ?? {});
  const pending = rows.filter((t) => ['queued', 'triaged', 'running'].includes(t.state) || isHeld(t) || spinePark(t));
  if (pending.length) return pending.map((t) => t.key);
  // A PR the queue records as merged or closed is not read (batches.mjs ticketPrOpen).
  return rows.filter((t) => t.state === 'done' && ticketPrOpen(t)).map((t) => t.key);
}
// The desk PRs no ticket owns (the pass's ticketless_prs) the merge driver may merge: fenced or not (DS-1460) and still
// open, and only under §3's own grant, never a batch's Stage 3 approval (merge-driver.sh try_pr). A named
// batch with no tickets left is one the driver's sweep skips (merge-driver-repo.sh), so it wants none; the
// standing batch is swept with none.
// Whether a base no live batch owns still has the handle's PRs waiting on the driver's light loop, as its
// last sweep kept them (merge-driver-repo.sh), under §3's own grant: no queue records those PRs, so
// after a reboot nothing else would start the driver for them.
const lightWaiting = (state) => {
  try { return readFileSync(join(state, 'merge-driver', 'light-bases'), 'utf8').trim() !== '' && E.mergeGrant().by === 'config'; } catch { return false; }
};
// Short of §3's own grant, only desk's housekeeping PRs the person approved at the head recorded and into this base (housekeeping.mjs).
const ticketlessToMerge = (q, standing = !E.batchName()) => {
  const { by } = E.mergeGrant(q);
  if (!by || !Array.isArray(q.ticketless_prs) || !sweptByTickets(standing ? null : 'named', q)) return [];
  let approved = {};
  if (by !== 'config') try { approved = readApprovals(E.repoStateOf(E.stateDir())); } catch { return []; }
  return q.ticketless_prs.filter((p) => p?.pr != null && (by === 'config' || covers(approved, p.pr, p.head, q.base ?? E.defaultBranch()).ok) && prOpen(p.pr)).map((p) => `#${p.pr}`);
};
// Whether the standing batch wants the driver whatever its tickets: handed over, with a desk PR no ticket
// owns to merge (ticketlessToMerge), or, under §3's own grant, §4 Dependabot merge or the untended rule admitting a bump, since only the
// standing batch's loop lists Dependabot PRs (merge-driver.sh dependabot_prs). Read every tick, as an
// idle batch runs no pass: after a reboot nothing else would start the driver for them.
function standingWantsDriver(batches) {
  const b = batches.find((x) => !x.name);
  let q;
  try { q = b && readQueue(b.queue); } catch { return false; }
  if (!q || q.supervised !== true) return false;
  if (ticketlessToMerge(q, true).length) return true;
  if (E.mergeGrant(q).by !== 'config') return false;
  try { return admits(E.configValue('dependabot-merge'), 'patch') || untendedMode((id) => E.configValue(id)) === 'on'; } catch { return false; }
}

// What a pass's verdict says needs the person, one item per ticket or entry, as pass.mjs's NOTIFY
// line names them. An idle batch can still carry parked and failed tickets, named before the finish.
// What a pass says to push now: its `push` items (the check-in digest, a production-broken park), or
// the pass itself failing. Everything else waits for the check-in.
function toPush(v) {
  if (v.status === 'error') {
    const why = `the pass refused or failed: ${cutText(String(v.message ?? '').split('\n')[0], 120)}`;
    return [{ key: why, text: why }];
  }
  return (Array.isArray(v.push) ? v.push : []).filter((p) => p?.key && p.text);
}
// Settings · Notifications' "Something new needs me" (off by default, and then not built at all): each park and wait the verdict
// hands the person, keyed by its question, so it is told once while it stands and again only when it
// asks something new. -> { pushes, covered }: one another push this pass already names (an urgent park,
// an ask) is not pushed, and its key is `covered`, recorded as told with the rest so a later pass does
// not push it either.
function needsPushes(v, others) {
  const named = new Set(others.map((p) => p.ticket ?? /^urgent:[^:]+:(.+)$/.exec(p.key)?.[1]).filter(Boolean));
  const items = [
    ...(Array.isArray(v.parked) ? v.parked : []).filter((p) => p?.key && !p.theirs).map((p) => ({ ticket: p.key, text: `${p.key}: ${p.question || 'parked'}` })),
    ...(Array.isArray(v.waiting) ? v.waiting : []).filter((w) => typeof w === 'string' && w).map((w) => ({ ticket: w.split(':')[0], text: w })),
  ].map((i) => ({ key: `needs:${cutText(i.text, 160)}`, text: cutText(i.text, 300), ticket: i.ticket }));
  return { pushes: items.filter((i) => !named.has(i.ticket)), covered: items.filter((i) => named.has(i.ticket)).map((i) => i.key) };
}

// The interactive session holding ticket `key` of batch `state`, or null (needs-you.mjs pushClaim).
const claimedBy = (state, q) => pushClaim({ slug: E.repoSlug(), stateDir: state }, q);
// Whether a ticket's park in batch `state` is another person's step, which is never pushed to the person.
const theirsIn = (state) => (t) => theirTicket({ slug: E.repoSlug(), stateDir: state }, t);

// One notification: -> { err, said, unshown }. `err` is why it failed, so the next tick tries again;
// `said` is what the log says went out. A computer with no notifier that works shows none: that is not
// told either (`unshown`), so its keys are not recorded as sent and the next tick tries again, a
// notifier found since (powershell.exe under a moved WSL automount root, notify.mjs windowsTool)
// showing it then; but it is no failure, so a batch can still be recorded idle. Desk.app shows it
// instead while it is the notifier (notify-sender.mjs), and `route` is where its click opens.
function notify(title, body, { key = null, route = '/inbox', prefs } = {}) {
  const n = send({ title, body, key, route }, { show, ...(prefs ? { prefs } : {}) });
  if (n.via === 'desk') return { err: null, unshown: false, said: 'sent to Desk' };
  if (!n.via) return { err: null, unshown: true, said: `none shown, no notifier here could show one (${n.error}); the next tick tries again` };
  return { err: n.error, unshown: false, said: 'sent' };
}
// Settings · Notifications: of `pushes`, those to show now and those it holds back ({ p, why }). A push
// held back counts as told, so it is not sent once quiet hours end or the kind is turned back on.
function sortPushes(pushes) {
  const prefs = readNotifyPrefs();
  const slug = E.repoSlug();
  const shown = [], held = [];
  for (const p of pushes) {
    const why = heldBy(prefs, { kind: kindOf(p.key), slug });
    if (why) held.push({ p, why }); else shown.push(p);
  }
  const note = held.length ? `not shown for ${held.map((h) => `${h.p.key} (${h.why})`).join(', ')}` : null;
  return { shown, held, note, prefs, route: routeOf(slug, shown.find((p) => kindOf(p.key) === 'production') ?? shown[0]) };
}
// A notification's title names the repo, and the batch where it is a named one.
const title = () => `desk: ${E.repoSlug()}${E.batchName() ? ` ${E.batchName()}` : ''}`;

// ---- one interval ----------------------------------------------------------------------------
// launchd or systemd runs `tick`, which starts the interval's work detached and returns at once: neither
// starts a tick while one runs, so a pass still going at the next interval could not otherwise be logged.
function tick(args = []) {
  const child = spawn(process.execPath, [join(HERE, 'supervisor.mjs'), 'tick', '--foreground', ...args], { cwd: process.cwd(), env: process.env, detached: true, stdio: 'inherit' });
  child.unref();
}
// A foreground tick, however it was started, runs gh through desk's gh wrapper, and so does everything
// it starts (passes, the merge driver), each logged with the background role unless it sets its own
// where the machine profile turns the GitHub call log on (gh-calls.mjs).
function backgroundGh() {
  process.env.PATH = ghCallPath(process.env.PATH);
  process.env.DESK_GH_ROLE ||= 'background';
}

// The supervisor's own run, held in <state>/supervisor.lock from the pass to the last log line.
const supervisorLock = (state) => join(state, 'supervisor.lock');

const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
// A log past LOG_ROTATE_BYTES moves to <log>.1 before the next write, the older copies shift up one,
// and only LOG_ROTATE_KEEP are kept. The merge driver rotates its own log the same way.
const LOG_ROTATE_BYTES = Number(process.env.DESK_LOG_ROTATE_BYTES) || 10 * 1024 * 1024;
const LOG_ROTATE_KEEP = 3;
function rotateLog(file) {
  if (logSize(file) <= LOG_ROTATE_BYTES) return;
  rmSync(`${file}.${LOG_ROTATE_KEEP}`, { force: true });
  for (let i = LOG_ROTATE_KEEP - 1; i >= 1; i--) if (existsSync(`${file}.${i}`)) renameSync(`${file}.${i}`, `${file}.${i + 1}`);
  renameSync(file, `${file}.1`);
}
const logTo = (state) => (lines) => {
  const file = join(state, 'supervisor.log');
  try { rotateLog(file); } catch { /* the line is still written, to the unrotated log */ }
  appendFileSync(file, `${lines.join('\n')}\n`);
};

// What this tick has run once already for all its batches.
const ranOnce = new Set();
const firstTime = (what) => !ranOnce.has(what) && ranOnce.add(what);
// Every batch's state folder this tick runs, and the push keys it has sent for any of them.
let tickStates = [];
// The round's batches, which keepAwake reads before each batch's pass.
let roundBatches = [];
const sentThisTick = new Set();
// The push keys Settings · Notifications held back are kept in the batch's state as `held`
// (notify-sender.mjs holdKeys, shownOnly).
// Whether another batch has sent `key`: the repo's own pushes reach every batch, and go out once. Any
// key sent this tick counts. From another batch's stored list only a key that names what it is about
// counts, since it never comes back: the check-in digest (its slot) and main's failed release (its
// commit). An idle batch's stored keys never change, and would silence a repeat of any other. A refused
// config row is recorded for the whole repo instead (configRefused).
// A key that names what it is about is sent once ever: once sent it is kept for the repo, in
// <repo state>/once-pushed.json (the newest ONCE_KEEP), so it is not sent again when it drops out of a
// pass's pushes and comes back, as main's failed release does while main moves and stays red, nor by a
// batch that was idle when it went out.
const ONCE_EVER = ['digest:', 'release-failed-', 'release-rollback-'];
const ONCE_PUSHED = 'once-pushed.json';
const ONCE_KEEP = 200;
const onceEver = (key) => ONCE_EVER.some((p) => key.startsWith(p));
const sentElsewhere = (state, key) => sentThisTick.has(key)
  || (onceEver(key) && (readRepoKeys(state, ONCE_PUSHED).includes(key) || tickStates.some((d) => d !== state && readState(d).notified.includes(key))));
// Records the once-ever keys among `keys` as sent for the repo.
function noteOnce(state, keys) {
  const add = keys.filter(onceEver);
  if (!add.length) return;
  const had = readRepoKeys(state, ONCE_PUSHED);
  try { writeRepoKeys(state, ONCE_PUSHED, [...new Set([...had, ...add])].slice(-ONCE_KEEP)); } catch { /* the batch's own list still holds it */ }
}

// Why this tick ran no pass for the batch it is in, where something kept it from one: a refused config
// row (configRefused), a run holding the batch's lock, or a pass that refused or failed (runPass). Null
// for a tick that ran its pass, or found the batch idle, not handed over or without a queue.
let tickHeld = null;
// Records that this tick finished batch `state`'s step, and `held` with it (repo-stall.mjs noteTick, in
// <state>/supervisor.ticked), so a batch whose ticks run no pass, and so write no heartbeat, is never
// read as one its supervisor stopped ticking (repo-stall.mjs stallOf), with the next tick due one
// installed interval on, so a long --interval never reads as a supervisor gone quiet between ticks. A
// tick that crashes in the batch records nothing. A batch an archive moved away, or with no queue, gets none.
const tickEveryMs = () => (Number(installedInterval(E.repoSlug())) || DEFAULT_INTERVAL) * 1000;
// The exit files the round under way has read, and the state folder this tick takes a push's lines from
// (interval sets both).
let roundRead = new Set();
let pushState = null;
// Appends a tick record (supervisor-ticks.mjs) for batch `state`. Beside the times in `wake`, every record
// counts what already waits to bring the next look forward: a push's lines, and a worker's exit, due
// WAKE_GAP_MS after the last round started. An exit this round has read is deleted as the round ends, so
// it is no wake, except with `kept`: a round whose pass a held lock stopped deletes none.
function recordTick(state, record, { kept = false, ...wake } = {}, batch = E.batchName() || null) {
  try {
    const now = Date.now();
    const waiting = exitFiles(exitsDir()).some((f) => kept || !roundRead.has(f.file));
    appendTick(state, { now, repo: E.repoSlug(), batch, ...record, ...nextWake({
      now, everyMs: tickEveryMs(), exitAt: waiting ? Math.max(now, wakeAt('round') + WAKE_GAP_MS) : null,
      checkAt: readCheck(state)?.due_at, intake: pushWaiting(pushState ?? E.stateDir()), ...wake,
    }) });
  } catch { /* evidence is advisory */ }
}
const ticked = (b, held = null, step = {}) => {
  if (!existsSync(b.queue) || !existsSync(b.state)) return;
  const now = Date.now();
  noteTick(b.state, held, now, now + tickEveryMs(), step);
};

// Points this process, and every child it starts, at batch `name` (null for the standing batch).
function enterBatch(name) {
  delete process.env.DESK_DEFAULT_BRANCH;
  if (name) process.env.DESK_BATCH = name;
  else delete process.env.DESK_BATCH;
}

const tickBatches = runBatches;

// The exit files workers left in `dir`, as [{ file, at }] with `at` their mtime. A dot-named file is one
// still being written, before its rename.
function exitFiles(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => !n.startsWith('.') && n.endsWith('.json')).flatMap((n) => {
    try { return [{ file: join(dir, n), at: statSync(join(dir, n)).mtimeMs }]; } catch { return []; }
  });
}
// The tickets of queue `q`, still held, that this round's wakes say a merge may have unblocked (queue.mjs wakeUnblocked).
const unblockedIn = (q) => [...roundRead].filter((file) => isOffer({ file })).flatMap((file) => {
  try {
    const w = JSON.parse(readFileSync(file, 'utf8'));
    return w.wake === 'unblocked' && isHeld(q.tickets?.[w.ticket]) ? [q.tickets[w.ticket]] : [];
  } catch { return []; }
});
// The state folders of the batches a round woken by `asks` (supervisor-ticks.mjs wakesOf) passes, or null for
// every batch: a batch holding one of its `keys`, or whose worker left that ticket's exit record in its state,
// and every batch where a key is in none, since nothing then says which batch it came from; and each batch
// `tries` names, whichever others hold its ticket. The rest wait for their regular timer (wokenSkips).
function exitBatches(batches, { keys, tries }) {
  const has = (b, k) => {
    if (existsSync(join(b.state, 'workers', `${k}.exit.json`))) return true;
    try { return Boolean(readQueue(b.queue).tickets?.[k]); } catch { return true; }
  };
  const states = new Set(batches.filter((b) => tries.has(b.name || null)).map((b) => b.state));
  for (const k of keys) {
    const own = batches.filter((b) => has(b, k));
    if (!own.length) return null;
    for (const b of own) states.add(b.state);
  }
  return states;
}
// Whether a woken round leaves batch `b` to its timer: no exit is its own (`states`, from
// exitBatches) and its last tick began under an interval ago, so the timer still comes before a missed
// event is left unseen. A batch with no tick recorded is passed.
function wokenSkips(b, states) {
  if (!states || states.has(b.state)) return false;
  const t = lastTick(b.state);
  return Boolean(t) && Date.now() - (t.began ?? t.at) < countDueMs();
}
// <repo state>/supervisor.wake, { consumed, round, full }: when a tick last deleted exit files, last started
// a round, and last started one that passed every batch. Unreadable reads as never.
const readWake = () => { try { return JSON.parse(readFileSync(wakeFile(), 'utf8')) ?? {}; } catch { return {}; } };
const wakeAt = (k) => Date.parse(readWake()[k] ?? '') || 0;
const noteWake = (k, ms) => { try { writeFileSync(wakeFile(), `${JSON.stringify({ ...readWake(), [k]: new Date(ms).toISOString() })}\n`); } catch { /* the next tick runs as if never */ } };
// Whether a round that passes every batch is due: an interval has passed since the last one started.
const fullDue = (ms = Date.now()) => ms - wakeAt('full') >= countDueMs();
// <batch state>/supervisor.counted: when the batch's last pass that counted a quiet pass started. Its own
// file, read and replaced only under the batch's supervisor.lock, so two ticks passing different batches
// at once never write over each other's. Unreadable reads as never.
const countedFile = (state) => join(state, 'supervisor.counted');
const countedAt = (state) => { try { return Date.parse(readFileSync(countedFile(state), 'utf8').trim()) || 0; } catch { return 0; } };
const noteCounted = (state, ms) => { try { writeTextAtomic(countedFile(state), `${new Date(ms).toISOString()}\n`); } catch { /* the next pass counts as if never */ } };
// Deletes the exit files a round of passes has seen, and records when, so the wake that deletion causes
// runs nothing. A file that cannot be deleted stays and wakes nothing again.
function consumeExits(files) {
  let gone = 0;
  for (const f of files) { try { rmSync(f.file); gone += 1; } catch { /* left for the next tick */ } }
  if (gone) noteWake('consumed', Date.now());
}
// A batch's pass counts a quiet pass once an interval has passed since that batch's last pass that did,
// decided as the pass starts, whatever started the tick: so exits never bring a quiet worker's wedge
// limit sooner (a slow batch before it, or a batch skipped for its lock, moves no other batch's count),
// nor an exit file left behind stop it coming. The slack covers a tick starting a moment early.
const COUNT_SLACK_MS = 5000;
const countDueMs = () => tickEveryMs() - COUNT_SLACK_MS;

// The repo's tick lock: one tick at a time runs rounds for exits. -> whether this process holds it.
const TICK_LOCK_WAIT_MS = Number(process.env.DESK_TICK_LOCK_WAIT_MS) || 30 * 60 * 1000;
// With `wait` it waits for the lock, unless another tick already does: that one takes the lock before it
// reads the exits, so it passes this one's too. It lets go of its place only once it holds the lock, so
// an exit landing after that read finds the place free.
const tickLock = () => tickLockFile(E.repoStateOf(E.stateDir()));
const tickWait = () => repoFile('supervisor.tick.wait');
function takeTickLock(wait) {
  const take = (file) => { try { return tryLockFile(file) === true; } catch { return false; } };
  if (take(tickLock())) return true;
  if (!wait || !take(tickWait())) return false;
  const until = Date.now() + TICK_LOCK_WAIT_MS;
  try {
    while (Date.now() <= until) {
      sideRound();
      if (take(tickLock())) return true;
      sleep(1000);
    }
    return false;
  } finally { unlockFile(tickWait()); }
}
// Says in the standing batch's log, on every tick that finds it so, that the tick lock has been held past
// three intervals while the standing batch went unticked (repo-stall.mjs tickLockStuck): feature
// batches still pass through sideRound, so nothing else in the log names it.
function noteTickLock() {
  try {
    const state = E.repoStateOf(E.stateDir());
    const stuck = tickLockStuck({ lock: readTickLock(state), tick: lastTick(state), everyMs: tickEveryMs() });
    if (stuck) logTo(state)([`== ${stamp()} tick lock stuck: ${stuck.why}. Fix: ${stuck.fix}`]);
  } catch { /* the next tick says it */ }
}
// Settles or holds each claim whose run stopped renewing it (run-claims.mjs recover), and records what the
// ended ones spent. Every tick does it before it waits for any lock, so a long round never keeps an expired
// claim past RECOVER_MS. With no claims it reads one missing file.
function recoverClaims() {
  let lines;
  try { lines = [...recover(), ...recordDebits()]; } catch (e) { lines = [`claims: none could be recovered, each still holds all it took, and the next tick tries again: ${describeCrash(e)}`]; }
  if (!lines.length) return;
  try { const state = E.repoStateOf(E.stateDir()); mkdirSync(state, { recursive: true }); logTo(state)(lines.map((l) => `== ${stamp()} ${l}`)); } catch { /* nowhere to say it */ }
}
// What a woken tick does while it waits for the round in progress: passes each batch no tick has finished
// for OVERDUE_TICKS intervals, those that can start a ticket first (passOrder), then the longest waiting,
// so one slow batch never keeps the rest from theirs. Only one tick waits, so one does this at a time, and
// each batch's own lock still keeps two passes off it. Intake, the checks and the exit files stay the round's.
const OVERDUE_TICKS = 2;
const overdueBy = (b) => Date.now() - (lastTick(b.state)?.at ?? 0) - OVERDUE_TICKS * tickEveryMs();
// When this tick last tried each batch's step, so one that fails before it ticks is not tried every second.
const sideTried = new Map();
const overdue = (b) => existsSync(b.queue) && Date.now() - (sideTried.get(b.state) ?? 0) > tickEveryMs()
  && overdueBy(b) > 0 && !supervisorHolder(b.state);
function sideRound() {
  if (batchPinned()) return;
  const batches = tickBatches(null);
  const late = passOrder(batches.filter(overdue).sort((a, b) => overdueBy(b) - overdueBy(a)));
  if (!late.length) return;
  const since = Date.now();
  try {
    driverWanted.clear();
    tickStates = batches.map((b) => b.state);
    roundBatches = batches;
    // Read again before each: the round in progress may have reached it meanwhile.
    for (const b of late) {
      if (!overdue(b)) continue;
      sideTried.set(b.state, Date.now());
      passBatch(b, batches[0].state);
    }
    enterBatch(null);
    wantHeld(batches);
    startDriver(batches, { since });
  } finally { enterBatch(null); }
}
// One tick: a round of every batch, and another while workers exited after the last round started and
// before it ended, so their exits are not left for the next interval. A round whose pass was skipped for
// a lock consumes nothing: the run holding it sees the exits when its own round ends. A tick woken by an
// exit while another tick runs rounds waits for it, then runs only for exits that one left. Every woken
// round starts WAKE_GAP_MS after the last round any tick started, so a burst runs at most two.
// `early` is a tick a capacity check coming due started (awaitCheck): it runs as a woken one does, for the
// batches whose check is due, and runs nothing once another tick's pass has read that pool since.
function interval(early = false) {
  // Every tick renews the keep-awake first, whatever it then runs or skips, so one held up behind
  // a long round never lets it lapse while work remains.
  // Pinned once: a round enters each batch in turn, which would read as a pin to the next round.
  const named = batchPinned();
  pushState = E.stateDir();
  try { keepAwake(tickBatches(named)); } catch { /* the round's own renewal tries again */ }
  noteTickLock();
  recoverClaims();
  const exits = exitsDir();
  const checksDue = () => dueChecks(tickBatches(named)).length > 0;
  if (early && !checksDue()) return;
  const woken = early || exitFiles(exits).length > 0;
  // A round that passes every batch, once due, runs though a woken round has just consumed exits: that
  // one may have left batches to this timer. A pinned tick passes its one batch whatever woke it, so it
  // is never owed one.
  const fullOwed = () => !named && fullDue();
  // A record for each batch of a tick that runs no round. A batch passed while the tick waited for the tick
  // lock (sideRound) had its look then, so it gets one only with `tried`.
  const recordSkipped = (record, { tried = false } = {}) => {
    for (const b of tickBatches(named)) {
      if ((tried || !sideTried.has(b.state)) && (existsSync(b.queue) || existsSync(b.state))) recordTick(b.state, record, {}, b.name || null);
    }
  };
  // A push's lines waiting mean intake push started this tick, which runs whenever it lands.
  if (!woken && !pushWaiting(E.stateDir()) && !fullOwed() && !checksDue() && Date.now() - wakeAt('consumed') < WAKE_QUIET_MS) {
    recordSkipped({ outcome: 'wake_consumed' }); return;
  }
  // An interval's tick that finds the lock held runs as it always has; it takes the lock when free, so a
  // woken tick waits for its round.
  const held = takeTickLock(woken);
  if (woken && !held) {
    const lock = readTickLock(E.repoStateOf(E.stateDir()));
    recordSkipped(lockOutcome(tickLock(), lock?.pid), { tried: true });
    return;
  }
  try {
    if (woken) sleep(wakeAt('round') + WAKE_GAP_MS - Date.now());
    if (woken && !exitFiles(exits).length && !pushWaiting(E.stateDir()) && !fullOwed() && !(early && checksDue())) {
      recordSkipped({ outcome: 'wake_consumed' }); return;
    }
    for (let round = 1; ; round += 1) {
      const start = Date.now();
      noteWake('round', start);
      // A round exits started passes the batches those workers were in; the timer's passes them all, and
      // so does any round once an interval has passed since the last that did, whatever started it. It
      // consumes only the exits it read here: one renamed in later keeps its earlier mtime, and its batch
      // may not have been passed, so it gets the next round.
      const seen = exitFiles(exits);
      roundRead = new Set(seen.map((f) => f.file));
      const asks = (woken || round > 1) && !named && !fullDue(start) ? wakesOf(seen) : null;
      if (!asks && !named) noteWake('full', start);
      const workerExits = (woken || round > 1) ? seen.filter((f) => !isOffer(f)) : [];
      const exited = workerExits.length ? [...exitKeys(workerExits)].sort() : null;
      const offered = (woken || round > 1) ? [...exitKeys(seen.filter(isOffer))].sort() : [];
      const ran = intervalRound(named, asks, exited, offered);
      const left = exitFiles(exits), last = round >= WAKE_ROUNDS;
      consumeExits(roundDone(left, { read: roundRead, ran, last }));
      if (!ran || last || left.every((f) => roundRead.has(f.file))) return;
      sleep(start + WAKE_GAP_MS - Date.now());
    }
  } finally {
    if (held) unlockFile(tickLock());
  }
}

// ---- the capacity check (capacity-check.mjs) ---------------------------------------------------
// The batches of `batches` whose check is due: a limit's reset has come, or a pool that could not be read is
// to be tried again.
const dueChecks = (batches) => batches.filter((b) => checkDue(readCheck(b.state)));
// Keeps the check the pass started at `startedAt` leaves. One that recorded no decision leaves the old one.
function armCheck(state, startedAt) {
  try {
    const line = lastJsonLine(decisionsPath(state));
    if (Date.parse(line?.at) >= Date.parse(startedAt)) writeCheck(state, nextCheck(readCheck(state), line, { retryAt: (pool) => goRetryAt(pool.login) }));
  } catch { /* the interval's ticks still pass the batch */ }
}
// The checks due as a tick starts, by batch state folder: each one's `set_at`.
const checksOwed = () => new Map(dueChecks(tickBatches(batchPinned())).map((b) => [b.state, readCheck(b.state)?.set_at]));
// As a tick ends: a check it owed (`owed`, checksOwed) that is still there had no pass record its answer,
// so it is put off, never dropped. Then, where a check falls due before the interval's next tick, waits for
// it and starts a tick for it. One process waits for the repo (supervisor.check.wait), reading the checks
// again as it does; one killed meanwhile loses nothing, as the next tick finds the check on disk. With
// `installed`, the supervisor was installed as the tick began: once it is not, no tick is waited for or started.
const CHECK_POLL_MS = 5000;
const isInstalled = () => installedInterval(E.repoSlug()) != null;
function awaitCheck(owed, installed) {
  const named = batchPinned();
  const batches = () => tickBatches(named).filter((b) => existsSync(b.queue));
  for (const [state, setAt] of owed) {
    const check = readCheck(state);
    if (check?.set_at === setAt) writeCheck(state, deferCheck(check));
  }
  const until = Date.now() + tickEveryMs();
  const file = repoFile('supervisor.check.wait');
  let mine = false;
  try {
    for (;;) {
      if (installed && !isInstalled()) return;
      const at = Math.min(...batches().map((b) => Date.parse(readCheck(b.state)?.due_at ?? '')).filter(Number.isFinite));
      const due = dueChecks(batches()).length > 0;
      if (!due && !(at < until)) return;
      mine ||= tryLockFile(file) === true;
      if (!mine) return; // another process waits
      if (due) break;
      sleep(Math.min(CHECK_POLL_MS, Math.max(1, at - Date.now())));
    }
  } finally { if (mine) unlockFile(file); }
  tick(['--due']);
}

// The round's batches in the order they pass: those with a ticket ready to start and a worker slot of
// their own free first, so it never waits out the passes of batches with nothing to start; otherwise as
// listed. A queue that cannot be read, or no §3b limits, leaves a batch where it was.
function passOrder(batches) {
  if (batches.length < 2) return batches;
  let limits;
  try { limits = E.concurrencyLimits(); } catch { return batches; }
  const starts = (b) => {
    try {
      const q = readQueue(b.queue), rows = Object.values(q.tickets ?? {});
      return q.supervised === true && rows.some((t) => readyToStart(t) && !waitsForCredit(t)) && runningIn(q) < batchConcurrency(q, limits).n;
    } catch { return false; }
  };
  const first = new Set(batches.filter(starts));
  return [...batches.filter((b) => first.has(b)), ...batches.filter((b) => !first.has(b))];
}

// One batch's step in a round: its archive, its plan's answer or its pass, recorded as ticked.
// -> 'skipped' when another run held its lock. A batch that fails never stops the round.
function passBatch(b, standing, { named = null, intake = [] } = {}) {
  if (!named) enterBatch(b.name);
  try {
    if (!named && b.name && archived(b, standing)) {
      if (existsSync(b.queue)) recordTick(b.state, { outcome: 'archive_pending' });
      ticked(b); return null;
    }
    if (b.name && planAnswered(b, standing)) return null;
    tickHeld = null;
    const began = Date.now();
    const did = batchInterval(intake);
    ticked(b, tickHeld, { began, driver: driverWanted.has(batchWord(E.batchName())) });
    return did;
  } catch (e) {
    try {
      mkdirSync(b.state, { recursive: true });
      logTo(b.state)([`== ${stamp()} batch ${b.name ?? 'standing'}: the tick failed and the next tries again; any other batch still runs: ${describeCrash(e)}`]);
    } catch { /* nowhere to say it */ }
    return null;
  }
}
// Watches or starts the repo's merge driver once a round's passes are done. `since`: when the round began
// (ms); `asked`: its unblock pass asked for the driver.
function startDriver(batches, { since, asked = false }) {
  try { mkdirSync(batches[0].state, { recursive: true }); driverRound(batches, { since, asked }); } catch (e) {
    try { logTo(batches[0].state)([`== ${stamp()} merge driver: the tick could not watch or start it, and the next tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
}

// The model router's shadow observer, started detached once passes have ended (model-router-observer-run.mjs
// startObserver): the round waits for none of it. Off, it starts nothing.
function observeRouter(batches) {
  try { startObserver(batches, { ended: killedThisRound.size > 0 }); } catch (e) {
    try { logTo(batches[0].state)([`== ${stamp()} router observer: it could not be started, and a later tick tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
}

// <repo state>/supervisor.rounds.jsonl: one line per round, { at, pinned, woken, exits, offers, steps, first_pass_ms,
// total_ms }, `pinned` the one batch a pinned tick runs, `woken` and `exits` the worker exits that woke it, `offers`
// the tickets whose lock offer, unblocking or recorded fix try woke it (no worker exited for those), `steps` the wall milliseconds of each step run before the batch passes, in the order run,
// and first_pass_ms null when no batch was passed. The newest ROUNDS_KEEP are kept. A step over
// ROUND_SLOW_MS also gets a line in the standing batch's log.
const ROUNDS_KEEP = 500;
const ROUND_SLOW_MS = Number(process.env.DESK_ROUND_SLOW_MS) || 30 * 1000;
function noteRound(standing, round) {
  try { appendTrimmed(repoFile('supervisor.rounds.jsonl'), round, ROUNDS_KEEP); } catch { /* the round's lines below still say what was slow */ }
  const slow = Object.entries(round.steps).filter(([, ms]) => ms > ROUND_SLOW_MS);
  if (!slow.length) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)(slow.map(([step, ms]) => `== ${stamp()} round: ${step} took ${(ms / 1000).toFixed(1)}s before the batch passes`)); } catch { /* nowhere to say it */ }
}

// -> false when a batch's pass was skipped because another run held its lock. `asks`: what the exits that
// started the round ask for (supervisor-ticks.mjs wakesOf), or null for a round the timer started. `exited`: the
// tickets whose workers' exits woke the round, and `offered` those whose lock offer, unblocking or recorded fix
// try did, for its record, whether or not it passes every batch.
function intervalRound(named, asks = null, exited = null, offered = []) {
  let ran = true;
  const start = Date.now();
  const steps = {};
  const timed = (step, fn) => { const t = Date.now(); try { return fn(); } finally { steps[step] = Date.now() - t; } };
  let firstPass = null;
  driverWanted.clear();
  idleThisRound.clear();
  killedThisRound.clear();
  const batches = timed('batches', () => tickBatches(named));
  tickStates = batches.map((b) => b.state);
  roundBatches = batches;
  // Standing intake first, in the standing batch's environment: it may start the batch this tick passes.
  if (!named) enterBatch(null);
  // What pushes admitted since the last tick goes in this tick's report with intake's own lines. Push
  // leaves them in the state folder it ran in, which a tick pinned to a batch shares with it.
  // Phase gates before intake, so a ticket a gate labels this tick is admitted in the same tick.
  // The expedited push goes before the Sentry poll, which a slow Sentry can hold for a minute.
  const intake = [...timed('pushed', () => takePushed(E.stateDir())), ...(named ? [] : timed('gates', runGates)),
    ...timed('intake', runIntake), ...(named ? [] : timed('readmit', runReadmit))];
  intake.push(...timed('expedited', () => expeditedHanded(E.stateDir())), ...timed('sentry', runSentryWatch),
    ...timed('investigated', () => investigationsUnstarted(E.stateDir())));
  timed('template', () => templateCheck(batches[0].state));
  timed('notify', () => {
    try {
      const f = flushUnread({ show });
      if (f) logTo(batches[0].state)([`== ${stamp()} notification: ${f.error ? `failed (${f.error}) for ${f.count} Desk had not shown before it went; the next tick tries again` : `${f.said} for ${f.count} Desk had not shown before it went`}`]);
    } catch (e) {
      try { logTo(batches[0].state)([`== ${stamp()} notification: could not read Desk's outbox, and the next tick tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
    }
  });
  timed('spend', () => spendCheck(batches[0].state));
  timed('reclaim', () => reclaimCheck(batches[0].state));
  timed('machine_load', () => machineLoad(batches[0].state));
  timed('proc_tree', () => treeCheck(batches));
  timed('graduation', () => graduationDaily(batches[0].state));
  timed('pr_status', () => prStatusTick(batches));
  const own = asks ? timed('exit_batches', () => exitBatches(batches, asks)) : null;
  if (own) for (const b of dueChecks(batches)) own.add(b.state);
  // A round only recorded fix tries woke, with no line of intake's to report, passes the batches they name alone.
  const triesOnly = asks?.tries.size > 0 && asks.keys.size === 0 && !intake.length;
  timed('pass_order', () => passOrder(batches)).forEach((b) => {
    // A waiting tick's pass that began after this round did (sideRound) saw every exit this round answers,
    // so the batch is not passed again. The standing batch always is: its pass reports the intake lines.
    // A woken round leaves a feature batch no exit is in to its timer (wokenSkips), and with triesOnly the
    // standing one too.
    const standing = b === batches[0], t = lastTick(b.state);
    if (!standing && t && !t.held && t.began > start) {
      recordTick(b.state, { outcome: 'already_ticked' }, { passBy: t.next }, b.name || null); return;
    }
    if ((!standing || triesOnly) && wokenSkips(b, own)) {
      recordTick(b.state, { outcome: 'waiting_for_timer' }, { passBy: t?.next }, b.name || null); return;
    }
    firstPass ??= Date.now() - start;
    if (passBatch(b, batches[0].state, { named, intake: standing ? intake : [] }) === 'skipped') ran = false;
  });
  // A batch whose pass was killed at its limit lost every step after the one it was in, so it passes again
  // now, before the slow checks and page refreshes below. Once a round: killed again, it waits for the next.
  for (const b of batches.filter((x) => killedThisRound.has(x.state))) {
    if (passBatch(b, batches[0].state, { named }) === 'skipped') ran = false;
  }
  if (!named) enterBatch(null);
  // A waiting tick's pass may leave tickets to merge while this round holds the lock the driver's start
  // needs, so the round starts it for them.
  for (const b of batches) { const t = lastTick(b.state); if (t?.driver && t.began > start) driverWanted.add(batchWord(b.name)); }
  if (!named && lightWaiting(batches[0].state)) driverWanted.add(batchWord(null));
  wantHeld(batches);
  // Before the driver's start, so a batch left with none is still on the map it reads, and is recorded.
  let asked = false;
  try { asked = unblockPass(batches[0].state); } catch (e) {
    try { logTo(batches[0].state)([`== ${stamp()} unblock pass: the step failed and the next tick tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
  startDriver(batches, { since: start, asked });
  observeRouter(batches);
  leversRefresh(batches[0].state);
  mapRefresh(batches[0].state);
  // After the passes and the maps, which leave the evidence it reads: before them, the first round after the
  // computer slept reads every flow as stopped. Not where a run still going held a batch's lock: its evidence
  // is still to come.
  // A computer's first look in the archive is made before that check asks for it.
  modelsArchive(batches[0].state);
  if (!named && ran) promiseCheck(batches[0].state, start);
  roadmapSync(batches[0].state);
  // After the passes: an idle login's probe can take seconds, and no pass of this round waits on the snapshot.
  quotaSnapshot(batches[0].state);
  modelsRoutes(batches[0].state);
  try { stalledRepos(batches[0].state); } catch (e) {
    try { logTo(batches[0].state)([`== ${stamp()} stalled repos: the check failed and the next tick tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
  try { keepAwake(batches); } catch { /* the next tick tries again */ }
  noteRound(batches[0].state, {
    at: new Date(start).toISOString(), pinned: named ? (batches[0].name ?? 'standing') : null, woken: Boolean(exited), exits: exited ?? [], offers: offered,
    steps, first_pass_ms: firstPass, total_ms: Date.now() - start,
  });
  return ran;
}

// Every open ticket, epic and promotion PR of the round's batches, read in batched queries once for the round
// (pr-status-batch.mjs) and named to its passes in DESK_PR_TICK, so each pass reads them with no GitHub
// read of its own. A round with no such PR, or whose read could not be kept, names none: its passes
// read live. Its line goes to the standing batch's log.
function prStatusTick(batches) {
  delete process.env[TICK_ENV];
  try {
    const repo = E.ghRepo();
    const numbers = [...new Set(batches.flatMap((b) => { try { return passPrs(readQueue(b.queue)); } catch { return []; } }))].sort((a, b) => a - b);
    if (!numbers.length) return;
    const read = readStatuses({ repo, numbers });
    const file = repoFile(TICK_FILE);
    writeTick(file, { repo, at: new Date().toISOString(), prs: read.views, queries: read.queries });
    process.env[TICK_ENV] = file;
    // How many the mirror would serve were mirror reads on: the measure for that switch.
    const fresh = mirrorFresh(repo, numbers);
    logTo(batches[0].state)([`== ${stamp()} ${tickLine(numbers, read, fresh)}`]);
  } catch (e) {
    try { logTo(batches[0].state)([`== ${stamp()} PR status: the round's batched read failed, so each pass reads its PRs live: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
}

// Graduation's daily run (graduation.mjs daily), once a local day per computer: a tick after the day's
// run reads only its stamp. Its lines go to the standing batch's log, and each flip PR it opened to the
// decision log as a call desk took, which the check-in digest lists with its PR.
const GRADUATION_MS = 5 * 60 * 1000;
function graduationDaily(standing) {
  const script = join(HERE, 'graduation.mjs');
  if (!existsSync(script) || graduationDone()) return;
  const r = spawnSync(process.execPath, [script, 'daily', '--json'], { encoding: 'utf8', env: process.env, timeout: GRADUATION_MS, killSignal: 'SIGKILL' });
  let res = null;
  try { res = JSON.parse(String(r.stdout ?? '').trim().split('\n').at(-1)); } catch { /* said below */ }
  // A computer off the early channel records nothing, so its daily run is not logged.
  const lines = !res ? [`failed: ${String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim().split('\n')[0]}`]
    : res.ran && res.channel === 'early' ? res.lines : [];
  try {
    mkdirSync(standing, { recursive: true });
    if (res?.opened?.length) {
      const repo = (() => { try { return E.repoSlug(); } catch { return null; } })();
      appendDecisions(res.opened.map((o) => decisionEntry({
        decision: { question: `\`${o.name}\` has been on for ${o.days} days on this early-channel computer, since ${o.since}, and no serious issue names it: open the PR that turns it on by default?`,
          options: ['open the flip PR', 'leave it opt-in'], chose: 'open the flip PR', category: 'engineering' },
        ticket: 'graduation', run: res.day, repo, pr: o.url, source: 'graduation',
      })), standing);
    }
    if (lines.length) logTo(standing)([`== ${stamp()} graduation:`, ...lines]);
  } catch { /* nowhere to say it */ }
}

// ---- keep-awake (macOS) ----------------------------------------------------------------------
// Idle system sleep freezes passes and workers on a Mac, so while any batch has work the repo holds
// an idle-sleep assertion (`caffeinate -i`: the display may still sleep). Work is a pass about to run or
// running in another tick, a running worker, a handed-over batch not yet at rest (idle, or skipped as
// unchanged), a batch's own merge
// driver, or the repo's merge driver merging, watching a PR or started by this tick and not yet holding
// its lock: the repo's one waiting with nothing to
// merge (its lock's `idle` holds its pid) is not work. The caffeinate is bounded by
// time (-t), long enough to outlast two missed ticks and a pass at its limit, and each tick that finds
// it past one interval old starts its successor before stopping it, so the hold never gaps and lapses
// by itself if the supervisor stops. A tick that finds no work stops it. Its record ({pid, started,
// until}) is <repo state>/keep-awake.json, `started` being the process's start time as startTimes reads it.
// A pid is signalled only while it is before `until`, still named caffeinate and started when the
// record says: after a reboot, or once it has died, the pid may be another process's, so the record
// is dropped and nothing signalled. Anything but darwin changes nothing.
const keepAwakeFile = () => repoFile('keep-awake.json');
const readKeepAwake = () => { try { return JSON.parse(readFileSync(keepAwakeFile(), 'utf8')) ?? {}; } catch { return {}; } };
// A pid's start time (leases.mjs startTimes) and command name, each from a fresh ps; '' when unread.
const startOf = (pid) => { try { return startTimes([pid], psRows).get(pid) ?? ''; } catch { return ''; } };
const commOf = (pid) => { try { return basename(psRows('pid=,comm=', { LC_ALL: 'C' }).find((r) => r.pid === pid)?.comm ?? ''); } catch { return ''; } };
const ourCaffeinate = (k) => Boolean(k.pid && k.started && alive(k.pid)
  && commOf(k.pid) === 'caffeinate' && startOf(k.pid) === k.started);
const driverIdle = (state, pid) => { try { return readFileSync(join(state, E.REPO_DRIVER_LOCK, 'idle'), 'utf8').trim() === String(pid); } catch { return false; } };
function hasWork(batches) {
  if (!batches.length) return false;
  const repo = driverHolder(batches[0].state, E.REPO_DRIVER_LOCK);
  for (const b of batches) {
    // A pass another tick is running, which may start workers.
    if (supervisorHolder(b.state)) return true;
    // A batch's own merge driver (a session's), not the repo's pointing at it, may be merging.
    const own = driverHolder(b.state);
    if (own && own !== repo) return true;
    let q;
    try { q = readQueue(b.queue); } catch { continue; }
    if (Object.values(q.tickets ?? {}).some((t) => t.state === 'running')) return true;
    // At rest (restOf), its recheck pass, when due, holds sleep off as a pass about to run.
    if (q.supervised === true) {
      const r = restOf(q, readState(b.state));
      if (!r.idle && !r.unchanged) return true;
    }
  }
  // The repo's driver this tick started takes its lock only after its setup: work until it does or exits.
  if (!repo && driverStarted?.started && startOf(driverStarted.pid) === driverStarted.started) return true;
  return Boolean(repo) && !driverIdle(batches[0].state, repo);
}
// `passing`: a pass is about to run, which is work whatever the batches read.
function keepAwake(batches, passing = false) {
  if (platform() !== 'darwin') return;
  const now = Date.now();
  const k = readKeepAwake();
  const held = k.pid && now < (Date.parse(k.until ?? '') || 0) && ourCaffeinate(k);
  const stop = () => { if (held) { try { process.kill(k.pid, 'SIGTERM'); } catch { /* gone */ } } };
  const say = (line) => { try { mkdirSync(batches[0].state, { recursive: true }); logTo(batches[0].state)([`== ${stamp()} keep-awake: ${line}`]); } catch { /* nowhere to say it */ } };
  let work;
  try { work = passing || hasWork(batches); } catch { work = Boolean(held); /* unreadable: leave it as it is */ }
  if (!work) {
    if (!k.pid) return;
    stop();
    rmSync(keepAwakeFile(), { force: true });
    if (held) say(`released (caffeinate pid ${k.pid}): nothing runs, so the Mac may sleep when idle`);
    return;
  }
  const every = (Number(installedInterval(E.repoSlug())) || DEFAULT_INTERVAL) * 1000;
  if (held && Date.parse(k.until) - now > every + PASS_TIMEOUT_MS) return;
  const secs = Math.ceil((2 * every + PASS_TIMEOUT_MS) / 1000);
  let child;
  try {
    child = spawn('caffeinate', ['-i', '-t', String(secs)], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
  } catch { /* said below */ }
  // Its start time, read now while the pid is surely this child, is what later ticks check it by.
  const started = child?.pid ? startOf(child.pid) : '';
  if (child?.pid && !started) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  if (!started) {
    if (!k.failed) { writeTextAtomic(keepAwakeFile(), `${JSON.stringify({ ...k, failed: true })}\n`); say('could not start caffeinate, so idle sleep may pause passes; the next tick tries again'); }
    return;
  }
  writeTextAtomic(keepAwakeFile(), `${JSON.stringify({ pid: child.pid, started, until: new Date(now + secs * 1000).toISOString() })}\n`);
  stop();
  if (!held) say(`holding idle system sleep off while work runs (caffeinate pid ${child.pid})`);
}

// Pages rebuilt after the batches by a script of their own, which builds only when an input changed or its last
// attempt is 10 minutes old, under one machine-wide lock. Run apart, so a build that fails or hangs never
// fails the tick; a build, or a failed one, is logged in the standing batch's log as `lineOf(result, why)`. A
// build stopped at `limitMs`, or one that died, records nothing itself, so a second short run records it
// (`--stopped`, with the limit as `limit` says it and when it started, so a build another refresh made since
// is left alone) and clears the lock it left.
const RECORD_MS = 30 * 1000;
function refreshPages(standing, name, { limitMs, limit, lineOf }) {
  const script = join(HERE, name);
  if (!existsSync(script)) return;
  const run = (args, timeout) => {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: process.env, timeout, killSignal: 'SIGKILL' });
    try { return { r, res: JSON.parse(String(r.stdout).trim().split('\n').at(-1)) }; } catch { return { r, res: null }; }
  };
  const started = new Date().toISOString();
  let { r, res } = run([], limitMs);
  const why = String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim().split('\n')[0];
  if (!res) ({ res } = run(['--stopped', ...(r.error?.code === 'ETIMEDOUT' ? ['timeout', limit] : ['error', why]), started], RECORD_MS));
  if (res?.ran === false) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} ${lineOf(res, why)}`]); } catch { /* nowhere to say it */ }
}

const LEVERS_TIMEOUT_MS = Number(process.env.DESK_LEVERS_TIMEOUT_MS) || 2 * 60 * 1000;
const leversRefresh = (standing) => refreshPages(standing, 'levers-refresh.mjs', { limitMs: LEVERS_TIMEOUT_MS, limit: String(LEVERS_TIMEOUT_MS),
  lineOf: (res, why) => (res?.ok ? `levers: built the page (line: ${res.line})` : `levers: couldn't update the page: ${res?.where ?? why}`) });

const MAP_TIMEOUT_MS = Number(process.env.DESK_MAP_TIMEOUT_MS) || 60 * 1000;
const mapRefresh = (standing) => refreshPages(standing, 'unblock-refresh.mjs', { limitMs: MAP_TIMEOUT_MS, limit: `${MAP_TIMEOUT_MS / 1000} seconds`,
  lineOf: (res, why) => `unblock map: ${res?.ok ? `built ${res.pages} page(s)` : `couldn't update every page: ${res?.where ?? why}`}${res?.lost ? `; no root holds ${res.lost}` : ''}` });

// Every configured repo's batches, this one's among them, read for a stall (repo-stall.mjs findStalls:
// a health check holding spawns for 10 minutes, a loaded supervisor that has not ticked a batch for 15,
// one that ticks it and is kept from running a pass for 15 (the batch's supervisor.ticked says by what),
// or passes that started nothing for an hour with work ready), each pushed once for the machine with the
// needs-you item's own words (pushStalls): so one stalled repo is told by any repo's tick, its own
// supervisor stopped or not. A health key the stalled batch's own supervisor has sent is not sent again,
// nor a refused config row or a failed pass whose own push it has shown.
function stalledRepos(standing) {
  if (!firstTime('stalled-repos')) return;
  pushStalls(findStalls(), (fresh) => {
    const r = pushFresh(standing, { notified: [] }, fresh.map((f) => ({ key: f.key, text: f.need })), (ps) => ps.map((p) => p.key).join(', '), 'tick');
    if (r.line) logTo(standing)([`== ${stamp()} stalled repos: ${r.line}`]);
    return r.sent ? fresh.map((f) => f.key).filter((k) => !r.unshown.includes(k)) : [];
  });
}

// Whether this repo's committed copies of desk's templates are behind them (repo-templates.mjs check,
// at most hourly), recorded for needs-you as one repo-level item. Only a failure is logged.
const TEMPLATE_CHECK_MS = 60 * 1000;
function templateCheck(standing) {
  const script = join(HERE, 'repo-templates.mjs');
  if (!existsSync(script) || !existsSync(join(E.deskHome(), 'templates'))) return;
  const r = spawnSync(process.execPath, [script, 'check'], { encoding: 'utf8', env: process.env, timeout: TEMPLATE_CHECK_MS });
  if (r.status === 0) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} template check failed: ${String(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n')[0]}`]); } catch { /* nowhere to say it */ }
}

// The hourly check of every flow desk promises happens on its own (desk-env promises --watch,
// promises.mjs watchTick), in the standing batch's state folder: it raises one needs-you item and one
// serious desk finding for each flow that stopped, and clears the item and comments the finding once its
// evidence is back. A tick within the hour prints nothing. What it did, and a failure, are logged.
// Ages are taken at `start`, when the round of passes began, so a round longer than a flow's window
// never makes what it wrote at its start read as late.
const PROMISE_CHECK_MS = 5 * 60 * 1000;
function promiseCheck(standing, start) {
  if (Date.now() - (Date.parse(readWatch(standing).checked_at ?? '') || 0) < WATCH_EVERY_MS) return;
  const r = spawnSync(process.execPath, [join(HERE, 'desk-env.mjs'), 'promises', '--watch', '--as-of', new Date(start).toISOString()], { encoding: 'utf8', env: process.env, timeout: PROMISE_CHECK_MS, killSignal: 'SIGKILL' });
  const lines = r.status === 0 ? String(r.stdout ?? '').trim().split('\n').filter(Boolean)
    : [`promises: the hourly check failed and a later tick tries again: ${String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim().split('\n')[0]}`];
  if (!lines.length) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} promises check:`, ...lines]); } catch { /* nowhere to say it */ }
}

// One of desk's once-a-UTC-day scripts (`<file> run`), which keeps its own record of the day, so a tick
// after the day's run does nothing. What it recorded, and a failure, are logged under `name`.
function dailyRun(standing, name, file, timeout) {
  const script = join(HERE, file);
  if (!existsSync(script)) return;
  const r = spawnSync(process.execPath, [script, 'run'], { encoding: 'utf8', env: process.env, timeout, killSignal: 'SIGKILL' });
  const lines = r.status === 0 ? String(r.stdout ?? '').trim().split('\n').filter((l) => l && !l.startsWith(`${name}: another`))
    : [`failed: ${String(r.stderr || r.error?.message || `exit ${r.status ?? r.signal}`).trim().split('\n')[0]}`];
  if (!lines.length) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} ${name}:`, ...lines]); } catch { /* nowhere to say it */ }
}
// The spend drift check: it reads each provider at most once a day.
const spendCheck = (standing) => dailyRun(standing, 'spend check', 'spend-check.mjs', 3 * 60 * 1000);
// Each subscription's quota row for the day. A run cut off at its limit leaves the rest to the next tick.
const quotaSnapshot = (standing) => dailyRun(standing, 'quota snapshot', 'quota-snapshot.mjs', 5 * 60 * 1000);
// The roadmap page's per-ticket measures (§4 Roadmap page), after the levers view they are read from.
const roadmapSync = (standing) => dailyRun(standing, 'roadmap sync', 'roadmap-sync.mjs', 2 * 60 * 1000);
// Which scored models the subscriptions offer, for the desk app's Models screen, what Artificial Analysis's free feed
// lists and Arena's coding scores, once a local day per computer.
const modelsRoutes = (standing) => { if (routesDue()) dailyRun(standing, 'models routes', 'models-routes.mjs', 5 * 60 * 1000); };
// The coding scores Common Crawl's archive holds, for the same screen: a look a week after the last one completed, on
// this computer, whose slow index can take a few minutes.
const modelsArchive = (standing) => { if (archiveDue()) dailyRun(standing, 'models archive', 'models-archive.mjs', 5 * 60 * 1000); };

// The machine's load record (machine-load.mjs loadTick): a sample at most every 5 minutes, shared by every
// repo's supervisor, and each finished hour rolled up. Only a failure is logged. AUTOPILOT_MACHINE_LOAD=off
// skips it, as the test suites set.
function machineLoad(standing) {
  if (process.env.AUTOPILOT_MACHINE_LOAD === 'off') return;
  try { loadTick(); } catch (e) {
    try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} machine load: the sample failed and a later tick tries again: ${describeCrash(e)}`]); } catch { /* nowhere to say it */ }
  }
}

// The WSL page-cache reclaim on the gap (vmmem-reclaim.mjs reclaimTick), every tick, idle batches
// included, so it never depends on a session's `desk-env mem watch`. Off the machine profile's
// vmmem-reclaim row `on`, or off WSL, it does nothing. A run, or a check that failed, is logged.
function reclaimCheck(standing) {
  let line;
  try {
    if (!E.wslOrNot()) return;
    const everyMs = (Number(installedInterval(E.repoSlug())) || DEFAULT_INTERVAL) * 1000;
    line = reclaimTick({ settings: E.reclaimSettings(), read: E.vmmemNow, file: E.reclaimLogFile(), by: 'supervisor', everyMs });
  } catch (e) { line = `VMMEM-RECLAIM: failed (supervisor): ${describeCrash(e)}`; }
  if (!line) return;
  try { mkdirSync(standing, { recursive: true }); logTo(standing)([`== ${stamp()} ${line}`]); } catch { /* nowhere to say it */ }
}

// The process-tree watchdog over the round's live workers (proc-tree.mjs): its lines go to the standing
// batch's log, and each tree it ended, or the user at the process cap, is notified.
function treeCheck(batches) {
  let w;
  try { w = treeTick(batches, { get: E.machineValue, standing: batches[0].state }); } catch (e) { w = { lines: [`PROC-TREE: the check failed, and the next tick tries again: ${describeCrash(e)}`], notices: [] }; }
  try { if (w.lines.length) { mkdirSync(batches[0].state, { recursive: true }); logTo(batches[0].state)(w.lines.map((l) => `== ${stamp()} ${l}`)); } } catch { /* nowhere to say it */ }
  for (const n of w.notices) { try { notify('Desk: a worker\'s processes', n, { key: n.startsWith('PROC-CAP') ? 'proc-cap' : `proc-tree:${n.split(' ')[1]}` }); } catch { /* the log says it */ } }
}

// A named batch's archive check (batch.mjs): what it says goes in the batch's own log, and an archive in
// the standing batch's, since the batch's log moves with it. -> whether the batch's tick ends here: it
// was archived, or its merge driver was told to stop for the archive, which no pass may start again.
function archived(b, standing) {
  const a = archiveCheck(b);
  if (a.lines.length) { mkdirSync(b.state, { recursive: true }); logTo(b.state)([`== ${stamp()} ${a.lines.join('\n')}`]); }
  if (a.archived) { mkdirSync(standing, { recursive: true }); logTo(standing)(a.log.map((l) => `== ${stamp()} ${l}`)); }
  if (a.stopped) {
    // A driver stopped for the archive did not fail, so it counts no failed start. It is the repo's
    // one driver, whose record the standing batch keeps.
    const s = readState(standing);
    if (s.driver?.pid) { s.driver.pid = null; writeState(standing, s); }
  }
  return a.archived || Boolean(a.stopped);
}

// A feature batch whose epic's plan the person answered (epic-plan.mjs actOnPlan): started, edited and
// started, asked again, or discarded, as is one every child was moved out of. A discarded batch's lines go in the standing batch's log, since
// its own log went with it. -> whether the batch is gone.
function planAnswered(b, standing) {
  const lock = { take: () => { mkdirSync(b.state, { recursive: true }); return !takeLock(b.state); }, drop: () => dropLock(b.state) };
  const p = actOnPlan(b, { lock });
  if (!p.lines.length) return p.gone;
  const to = p.gone ? standing : b.state;
  mkdirSync(to, { recursive: true });
  logTo(to)([`== ${stamp()} batch ${b.name}: the plan's answer`, ...p.lines]);
  return p.gone;
}

function batchInterval(intake) {
  const state = E.stateDir();
  mkdirSync(state, { recursive: true });
  const log = logTo(state);
  // What runs old code is kept on every tick: with no batch, a queue unreadable, or a pass skipped.
  noteCode(state);
  if (!existsSync(E.queueFile())) {
    if (intake.length) log([`== ${stamp()} intake`, ...intake]);
    // With no batch there is no pass, but what intake or the Sentry watcher handed on still goes out at each check-in.
    if (handedByIntake(state).length || handedBySentry(state).length) idleCheckin(state, readState(state), log, stamp, { maintenance: false });
    recordTick(state, { outcome: 'no_queue' });
    return;
  }
  let q;
  try { q = readQueue(E.queueFile()); } catch (e) { log([`== ${stamp()} queue unreadable, no pass run: ${describeCrash(e)}`, ...intake]); recordTick(state, { outcome: 'queue_unreadable' }); return; }
  const s = readState(state);
  // What intake did goes in the pass's report; a tick that runs no pass logs it alone.
  const intakeAlone = () => { if (intake.length) log([`== ${stamp()} intake`, ...intake]); };
  if (q.supervised !== true) {
    const t = takeOver(state, q);
    if (t.took) {
      log([`== ${stamp()} ${t.line}`]);
      try { q = readQueue(E.queueFile()); } catch (e) { log([`== ${stamp()} queue unreadable, no pass run: ${describeCrash(e)}`, ...intake]); recordTick(state, { outcome: 'queue_unreadable' }); return; }
    }
    if (q.supervised !== true) {
      intakeAlone();
      if (t.line && !t.took) log([`== ${stamp()} ${t.line}`]);
      // Said once per batch, so a batch never handed over is not mistaken for a supervisor that stopped.
      // Keyed by what it says too, so a batch first left for Stage 4 is said again once its session runs it.
      else if (s.unsupervised !== `${q.batch ?? null}${t.wait ? '|session' : ''}`) {
        log([`== ${stamp()} batch ${q.batch ?? '?'} is not handed over: ${t.wait ?? 'no pass until Stage 4 runs queue.mjs set-batch supervised=true'}`]);
        writeState(state, { ...s, unsupervised: `${q.batch ?? null}${t.wait ? '|session' : ''}` });
      }
      // No pass of the supervisor's will answer a check left from when it ran this batch.
      writeCheck(state, null);
      recordTick(state, { outcome: 'not_supervised' });
      return;
    }
  }
  // An answer leaves its ticket parked, so it does not change the fingerprint: an answer to an item
  // handed on, or to any park since the batch went idle, ends idle by itself, so a pass lists it and a
  // decider can act on the answer.
  const { idle, unchanged, outside } = restOf(q, s);
  const idleAt = Date.parse((unchanged ? s.unchanged.at : s.idle_at) ?? '') || 0;
  const answeredNow = Object.values(readHanded(state)).some((e) => answered(state, e))
    || Object.values(q.tickets ?? {}).some((t) => t.state === 'parked' && !isHeld(t)
      && answered(state, { ticket: t.key, at: new Date(Math.max(idleAt, Date.parse(t.park?.since ?? '') || 0)).toISOString() }));
  // So does an interactive close-out's note: only a pass turns it into a done ticket.
  const closedOut = readCloseouts(state).some((c) => !c.queue || c.queue === E.queueFile());
  // And, for a batch with anything parked, failed or held behind a blocker in no batch, the recheck
  // interval passing: what clears a park or an outside hold (a PR merged by hand, a variable set, a
  // blocker landing) is only seen by a pass, which asks GitHub once per distinct outside blocker. An
  // outside key counts only while it is still in held_by and in no ticket here: a person's release
  // clears held_by and leaves held_outside behind.
  const heldOutside = (t) => {
    const by = blockersOf(t);
    return isHeld(t) && String(t.held_outside ?? '').split('|').some((k) => k && by.includes(k) && !q.tickets[k]);
  };
  // A park waiting on an Actions run, a PR's checks or a lock slot is rechecked sooner, so it is requeued
  // within minutes of the run finishing or the slot freeing, and so is a hold left with no blocker (bareHold), which only a pass
  // releases and whose held_by the fingerprint does not read. A PR no ticket owns (ticketless_prs) is
  // rechecked on the same timer as a park: only a pass sees it merged or closed and drops the needs-you item.
  // So is a base sync stuck on needs-you (base_sync_stuck), with no ticket left or none to spawn: only a
  // pass's sync reads the base worktree again and clears the item once it matches origin.
  const all = Object.values(q.tickets ?? {});
  const since = Date.now() - idleAt;
  const recheck = (unchanged && (since >= IDLE_RECHECK_MS || s.settled?.length > 0 || Date.now() >= (Date.parse(s.unchanged.next ?? '') || Infinity))) || ((all.some(waitingOnRun) || all.some(bareHold)) && since >= RUN_RECHECK_MS)
    || ((all.some((t) => (t.state === 'parked' && !isHeld(t)) || t.state === 'failed' || heldOutside(t)) || ticketlessHeld(q) || trackerDoneOwed(q) || repairPushOwed(q)
      || q.base_sync_stuck?.base) && since >= IDLE_RECHECK_MS)
    // A failed ticket's retry falling due, or a park's timer the last pass began too early to act on.
    || (idle && (Date.now() >= (Date.parse(s.idle_next ?? '') || Infinity) || timersOver(q, Date.now()).some((k) => !s.idle_over?.includes(k))));
  // And a post-merge scan falling due while a merged PR is still watched, or a follow step that waits a
  // set time after its merge falling due: only a pass runs either. Or, on the recheck interval, one that
  // waits on a condition (pass/follow-waits.mjs): only a pass checks it.
  // And a merge revert-first is still judging, on the run-recheck timer.
  const watchDue = postMergeDue({ state, queue: q }) || followDueSince(q.tickets, idleAt, (t) => Date.parse(outAt(q, t) ?? ''))
    || (since >= IDLE_RECHECK_MS && all.some((t) => followOnPending(t) && outAt(q, t) && waitsOnPass(t)))
    || (since >= RUN_RECHECK_MS && revertFirstDue({ state }) && (() => { try { return revertFirstMode(E.configValue('revert-first')) !== 'off'; } catch { return false; } })());
  // And a blind audit spawned into this batch's state that has ended: only a pass records it.
  const auditDone = (() => { try { return auditEnded(E.repoSlug(), state); } catch { return false; } })();
  // And, in the standing batch with the standing promotion item on, the recheck interval passing: only a
  // pass refreshes that item (pass.mjs standingPromotion), and a merge or a check finishing on the
  // default branch changes nothing the fingerprint reads. With the item on the check-in asks nothing.
  const promotionDue = !E.batchName() && since >= IDLE_RECHECK_MS && (() => {
    try { return standingOn(E.configValue(STANDING_ROW)) && Boolean(promotionRef(E.configValue('promotion-ref')).ref); } catch { return false; }
  })();
  // And, for the standing batch, a change to either free-slot row, or with Propose on the candidates'
  // interval passing: only a pass reads the tracker for them, and admits one with Admit on too. An idle
  // recorded before the rows were kept has no idle_slots, and is not a change.
  // With either row off, the person's own tickets the last listing named still wake a pass on that
  // interval, so a pass times how long they wait with nothing admitting them (candidates.mjs ownWaitLines).
  const slots = slotRows();
  const ownWaiting = slots != null && slots !== 'on/on' && (() => { try { return slotOwn(state).length > 0; } catch { return false; } })();
  const restSlots = unchanged ? s.unchanged.slots : s.idle_slots;
  const slotDue = (restSlots !== undefined && restSlots !== slots) || ((slots?.startsWith('on/') || ownWaiting) && since >= CANDIDATES_EVERY_MS);
  // And the repo's daily design ref sweep falling due while this batch holds a ticket a design ref lists:
  // only a pass sweeps. Read last, as it reads the clone's refs.
  const designDue = () => { try { return designRefSweepDue(E.repoStateOf(state)) && ownsDesignRef(E.repoRoot(), q); } catch { return false; } };
  // And its capacity check falling due: only a pass reads the pool again.
  const check = readCheck(state), capacityDue = checkDue(check);
  // And a merge that may have unblocked a ticket held here: the blocker's own state need not have changed.
  const unblocked = unblockedIn(q);
  if ((idle || unchanged) && !answeredNow && !closedOut && !recheck && !watchDue && !auditDone && !promotionDue && !slotDue && !capacityDue && !unblocked.length && !designDue()) {
    intakeAlone();
    const retryAt = unchanged ? s.unchanged.next : s.idle_next;
    const parkAt = all.filter((t) => t.state === 'parked' && t.park?.clears_when?.kind === 'after')
      .map((t) => t.park.clears_when.at).filter((at) => Date.parse(at) > Date.now()).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
    const recheckAt = Math.min(unchanged ? idleAt + IDLE_RECHECK_MS : Infinity,
      all.some(waitingOnRun) || all.some(bareHold) ? idleAt + RUN_RECHECK_MS : Infinity);
    const skipped = unchanged ? unchangedTick(s.unchanged.at, recheckAt, retryAt) : null;
    if (skipped) {
      log([`== ${stamp()} skipped as unchanged: nothing could start, no worker runs and nothing changed since the pass at ${skipped.pass_at}; a pass runs on a change, or by ${skipped.pass_by}`]);
      // Its pass would have asked for the driver where PRs wait to merge and none runs.
      if (!driverHolder(state) && E.mergeGrant(q).by && (toMerge(q).length || ticketlessToMerge(q).length)) driverWanted.add(batchWord(E.batchName()));
    }
    const reaped = reapDecider(state, s);
    if (reaped.length) { writeState(state, s); log([`== ${stamp()} ${reaped.join('\n')}`]); }
    idleAskPushes(state, s, log, q);
    idleUnshown(state, s, log);
    idleBeat(state, q);
    idleCheckin(state, s, log, stamp);
    recordTick(state, skipped ?? { outcome: 'idle' }, { retryAt, parkAt, passBy: recheckAt });
    return;
  }
  const holder = takeLock(state, (file, pid) => recordTick(state, lockOutcome(file, pid), { kept: true }));
  if (holder) { tickHeld = { by: 'lock', pid: holder }; log([`== ${stamp()} skipped: a pass is still running (pid ${holder})`, ...intake]); return 'skipped'; }
  try {
    if (!configRefused(state, s, log, intake)) {
      // The pass may start workers, so sleep is held off before it begins, not only after the round.
      try { keepAwake(roundBatches, true); } catch { /* the round's end tries again */ }
      if (capacityDue) log([`== ${stamp()} capacity check due (${check.event}): ${check.pool.vendor} ${check.pool.login ?? '?'}${check.resets_at ? `, reset ${check.resets_at}` : ''}; this pass judges it again`]);
      // The pass asks whether a blocker outside the batch landed at most once an interval (pass/parks.mjs
      // decideOutsideHolds): a merge since then is asked about now.
      for (const t of unblocked) if (t.outside_read) spawnSync(process.execPath, [join(HERE, 'queue.mjs'), 'set', t.key, 'outside_read=null'], { cwd: process.cwd(), env: process.env, stdio: 'ignore' });
      runPass(state, q, s, log, stamp, intake, outside);
    } else recordTick(state, { outcome: 'config_refused' });
  } finally { dropLock(state); }
}

// A batch a session runs, taken over by the supervisor: config §3b "Batches run by" is `supervisor`, or unset,
// the batch's `supervised` is unset (as a session's own queue.mjs init leaves it; false is a batch taken
// back on purpose, which is left), a pass has run (with none, Stage 3 has not asked yet), none holds the
// orchestrator lock now, and the session has run no pass for two pass intervals. The interval is the
// installed one, or the session loop's own where it recorded a longer one (its next pass less the loop
// pass it ran from), so a loop slower than the supervisor is not taken over between its passes. Then queue.mjs set-batch supervised=true, and
// this tick runs the batch's pass. A batch its session still runs is left, and the log says once when
// the supervisor takes it over, and the command that hands it over now.
//   -> { took, line: what to log now, or null; wait: why it is left, for the once-per-batch line, or null }
function takeOver(state, q) {
  const none = { took: false, line: null, wait: null };
  if (q.supervised != null) return none;
  let raw;
  try { raw = E.configValue('batches-run-by'); } catch { return none; }
  if (runByValue(raw) !== 'supervisor') return none;
  const row = String(raw ?? '').trim() ? 'is supervisor' : 'is not set (the supervisor, where it can run)';
  const beat = lastBeat(state, E.queueFile());
  const last = Math.max(beat?.pass ?? -Infinity, Date.parse(q.pass?.at ?? '') || -Infinity);
  if (!Number.isFinite(last)) return none;
  const due = dueTick(beat), from = beat ? loopFrom(beat) : null;
  const every = Math.max((Number(installedInterval(E.repoSlug())) || DEFAULT_INTERVAL) * 1000, due != null && from != null ? due - from : 0);
  const at = last + 2 * every;
  const name = q.batch ?? '?';
  const cmd = `queue.mjs${E.batchName() ? ` --batch ${E.batchName()}` : ''} set-batch supervised=true`;
  const since = new Date(last).toISOString();
  const holder = orchestratorHolder(state);
  if (holder || Date.now() < at) {
    const who = beat?.loop ?? beat?.session;
    return { ...none, wait: `Batches run by ${row}, but ${who ? `session ${who}` : 'a session'} runs it (last pass ${since}${holder ? `, one running now as pid ${holder}` : ''}). `
      + `The supervisor takes it over once that session runs no pass for two intervals (${(2 * every) / 1000}s); to hand it over now, run ${cmd}` };
  }
  const r = spawnSync(process.execPath, [join(HERE, 'queue.mjs'), 'set-batch', 'supervised=true'], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
  if (r.status !== 0) {
    return { ...none, line: `batch ${name}: could not take it over from its session (${String(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop()}); the next tick tries again` };
  }
  return { took: true, line: `batch ${name} taken over from its session: Batches run by ${row}, and the session has run no pass since ${since}, over two intervals (${(2 * every) / 1000}s) (queue.mjs set-batch supervised=true)`, wait: null };
}

// The config check before a pass: every declared row read through `desk-env get --json`. A fatal error
// is a value the row's reader refuses today, which would stop the pass after it spawned workers, tick
// after tick; so the tick runs no pass and pushes one item per refused row, keyed by what the row
// holds, so a row left as it is is not pushed again. An error that is not fatal never blocks: drift
// reports it. A check that cannot run is logged and blocks nothing. -> whether the pass is held back.
// A tick that runs no pass still reaps an ended or overdue decider and watches the merge driver, as an
// idle tick does. The config is the repo's, so the rows pushed are recorded once for the repo, in
// <repo state>/config-pushed.json, not in any batch's state: a batch idle when a row was pushed finds it
// recorded when it wakes. Every check that runs reconciles it: only the rows refused now stay
// recorded, so a row fixed while another still blocks is pushed again if it comes back, and a clean
// check forgets them all.
const CONFIG_CHECK_MS = 60 * 1000;
const CONFIG_KEY = 'config-invalid:';
// Keys pushed for the whole repo, kept in <repo state>/<name> as { keys }.
const repoKeysFile = (state, name) => join(E.repoStateOf(state), name);
function readRepoKeys(state, name) {
  try { const k = JSON.parse(readFileSync(repoKeysFile(state, name), 'utf8')).keys; return Array.isArray(k) ? k : []; } catch { return []; }
}
function writeRepoKeys(state, name, keys) {
  const had = readRepoKeys(state, name);
  if (had.length === keys.length && keys.every((k) => had.includes(k))) return;
  mkdirSync(E.repoStateOf(state), { recursive: true });
  writeFileSync(repoKeysFile(state, name), `${JSON.stringify({ keys }, null, 2)}\n`);
}
const CONFIG_PUSHED = 'config-pushed.json';
const readConfigPushed = (state) => readRepoKeys(state, CONFIG_PUSHED);
const writeConfigPushed = (state, keys) => writeRepoKeys(state, CONFIG_PUSHED, keys);
// Config keys an earlier version kept in a batch's own notified list: nothing reads them now.
const forgetRows = (s) => { s.notified = s.notified.filter((k) => !k.startsWith(CONFIG_KEY)); };
function configRefused(state, s, log, intake) {
  if (String(process.env.DESK_CONFIG_PREFLIGHT ?? '').trim().toLowerCase() === 'off') {
    log([`== ${stamp()} config check: off (DESK_CONFIG_PREFLIGHT=off), so the pass runs whatever the config holds`]);
    return false;
  }
  const r = spawnSync(process.execPath, [join(HERE, 'desk-env-cli.mjs'), 'get', '--json', ...E.SECTIONS.flatMap((x) => ['--section', x])], {
    cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: CONFIG_CHECK_MS, maxBuffer: 16 * 1024 * 1024,
  });
  // Exit 3 is no config: the pass says so itself.
  if (r.status === 3) return false;
  let rows;
  try { rows = JSON.parse(String(r.stdout ?? '')).rows; } catch { /* said below */ }
  if (!rows || ![0, 4].includes(r.status)) {
    log([`== ${stamp()} config check: could not run, so the pass runs (${`${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split('\n')[0] || `exited ${r.status ?? r.signal}`})`]);
    return false;
  }
  const refused = Object.values(rows).flatMap((row) => row.errors.filter((e) => e.fatal).map((e) => E.invalidLine({ ...row, ...e })));
  forgetRows(s);
  if (!refused.length) { writeConfigPushed(state, []); return false; }
  const pushes = [...new Set(refused)].map((line) => ({ key: `${CONFIG_KEY}${line}`, text: `config check: no pass runs until this row is fixed: ${line}` }));
  const keys = new Set(pushes.map((p) => p.key));
  const recorded = readConfigPushed(state).filter((k) => keys.has(k));
  const { sent, line, unshown } = pushFresh(state, { notified: recorded }, pushes, (ps) => (ps.length === 1 ? 'this row' : `these ${ps.length} rows`), 'tick');
  const shown = sent ? [...keys].filter((k) => !unshown.includes(k)) : recorded;
  writeConfigPushed(state, shown);
  // The tick's record names the rows, and whether each one's push has been shown, so a batch held here
  // past 15 minutes is listed as that, and not pushed a second time (repo-stall.mjs no-pass).
  tickHeld = { by: 'config', rows: [...new Set(refused)], told: shown.length === keys.size };
  const reaped = reapDecider(state, s);
  writeState(state, s);
  log([`== ${stamp()} config check: no pass run, no worker spawned`, ...pushes.map((p) => p.text), line, ...reaped, ...intake]);
  return true;
}

// One notification for the pushes whose keys have not gone out, from this batch or another this tick:
// -> { sent, line, unshown }. sent is false only when the notification failed, so the caller records nothing
// and the next run tries again; unshown the keys no notifier could show, which the caller does not record
// as sent either; line is what the log says, null with nothing to push. named(pushes)
// names them in the log, and `again` is what tries again. A `keep` push (report.mjs heldGreenPushes),
// which the pass's verdict lists under `push_keep` and never in `push`, is never sent.
function pushFresh(state, s, all, named, again) {
  const pushes = all.filter((p) => !p.keep);
  const fresh = pushes.filter((p) => !s.notified.includes(p.key) && !sentElsewhere(state, p.key));
  if (!fresh.length) return { sent: true, unshown: [], line: pushes.length ? `notification: not sent, the last one already named ${named(pushes)}` : null };
  const { shown, held, note, prefs, route } = sortPushes(fresh);
  holdKeys(s, held.map((h) => h.p.key));
  // A push the settings hold back counts as told; one no notifier could show does not.
  const tell = (ps) => { ps.forEach((p) => sentThisTick.add(p.key)); noteOnce(state, ps.map((p) => p.key)); };
  if (!shown.length) {
    tell(fresh);
    return { sent: true, unshown: [], line: `notification: ${note}` };
  }
  const { err, said, unshown } = notify(title(), shown.map((p) => p.text).join(' · '), { key: shown[0].key, route, prefs });
  if (err) return { sent: false, unshown: [], line: `notification: failed (${err}) for ${named(shown)}; the next ${again} tries again` };
  if (unshown) {
    tell(held.map((h) => h.p));
    return { sent: true, unshown: shown.map((p) => p.key), line: `notification: ${said} for ${named(shown)}${note ? `; ${note}` : ''}` };
  }
  tell(fresh);
  return { sent: true, unshown: [], line: `notification: ${said} for ${named(shown)}${note ? `; ${note}` : ''}` };
}

// Takes <state>/supervisor.lock for this process: -> null, or the pid of the live run that holds it
// (or the orchestrator's pass lock). Taken exclusively (dir-lock.mjs tryLockFile), so of two ticks
// that both find a dead holder's lock only one takes it over.
function takeLock(state, refused = () => {}) {
  const pass = orchestratorHolder(state);
  if (pass) { refused(join(state, 'orchestrator.lock'), pass); return pass; }
  const got = tryLockFile(supervisorLock(state));
  if (got !== true) refused(supervisorLock(state), got);
  return got === true ? null : (got ?? '?');
}
const dropLock = (state) => unlockFile(supervisorLock(state));

// Standing intake (intake.mjs), where config §3b "Intake query" names a query: the lines for the
// report, empty when it was not due. Triage runs a model per ticket, so it gets the longest wait.
const INTAKE_TIMEOUT_MS = 30 * 60 * 1000;
function runIntake() {
  return intakeQuery() ? intakeLines('run', 'failed') : [];
}
// `intake.mjs <sub> --json`'s report lines: its last line that reads as JSON, else `intake: <failed>`
// with the last of what it printed.
function intakeLines(sub, failed) {
  const r = spawnSync(process.execPath, [join(HERE, 'intake.mjs'), sub, '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: INTAKE_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 });
  try { return JSON.parse(String(r.stdout ?? '').trim().split('\n').filter((l) => l.startsWith('{')).pop()).lines ?? []; } catch {
    return [`intake: ${failed} (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ') || `exited ${r.status ?? r.signal}`}); the next tick tries again`];
  }
}

// A ticket refused as already covered whose question the person answered build or narrow is admitted
// again (intake.mjs readmit), with no /desk-admit, and one answered drop is acted on in Jira: the child
// runs only while such an answer waits.
function runReadmit() {
  try { if (!coveredAnswers(E.stateDir()).length && !coveredDrops(E.stateDir()).length) return []; } catch { return []; }
  return intakeLines('readmit', 'readmit failed');
}

// The Sentry watcher (sentry-watch.mjs), where §3 sentry-read is `yes` or it has a register, whose
// investigators it settles whatever the grant says now: the lines for the report, empty when nothing
// was due. Each Sentry call has its own minute; this bounds the whole poll.
const SENTRY_TIMEOUT_MS = 5 * 60 * 1000;
function runSentryWatch() {
  if (E.permission('sentry-read') !== 'yes' && !existsSync(join(E.stateDir(), 'sentry.json'))) return [];
  const r = spawnSync(process.execPath, [join(HERE, 'sentry-watch.mjs'), 'run', '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: SENTRY_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024 });
  try { return JSON.parse(String(r.stdout ?? '').trim()).lines ?? []; } catch {
    return [`sentry: failed (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ') || `exited ${r.status ?? r.signal}`}); the next tick tries again`];
  }
}

// Phase gates (phase-gate.mjs step), under config §3b gate-advance: the lines for the report. It reads
// only files until a gate is decided, when it reads and labels the admit list's tickets in Jira.
const GATES_TIMEOUT_MS = 15 * 60 * 1000;
function runGates() {
  const r = spawnSync(process.execPath, [join(HERE, 'phase-gate.mjs'), 'step', '--json'], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: GATES_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024 });
  try { return JSON.parse(String(r.stdout ?? '').trim()).lines ?? []; } catch {
    return [`gates: failed (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ') || `exited ${r.status ?? r.signal}`}); the next tick tries again`];
  }
}

// An idle batch runs no pass, but its parked questions still go out at each check-in: the tick runs
// the check-in alone and pushes what it returns, once per key, as a pass's push would be.
// An idle tick runs no pass, so it refreshes the batch's heartbeat itself (pass.mjs writes it on a
// pass): `at` this tick, `next` the agent's next one, and the last pass's time carried, so desk-q's
// "last pass" still says when one ran. Without it, an idle batch the supervisor still runs, and an
// answer still wakes, reads as passes stopped once its last pass is LIVE_MS old.
function idleBeat(state, q) {
  const every = Number(installedInterval(E.repoSlug()));
  const now = Date.now();
  writeBeat(state, E.queueFile(), {
    batch: q.batch ?? null, now, pass: lastBeat(state, E.queueFile())?.pass ?? null, next: every > 0 ? now + every * 1000 : null,
  });
}

// The check-in reads Jira and GitHub; one that hangs is killed so the tick still ends.
const CHECKIN_TIMEOUT_MS = Number(process.env.DESK_CHECKIN_TIMEOUT_MS) || 5 * 60 * 1000;
function idleCheckin(state, s, log, stamp, { maintenance = true } = {}) {
  // Both are the repo's, not a batch's: a tick with several idle batches runs each once.
  // Maintenance moves the weekly window and the auto-release on; its log says the rest.
  if (maintenance && firstTime('maintenance')) idleStep(state, s, log, stamp, { script: 'maintenance.mjs', what: 'maintenance' });
  // The findings log is the batch's, so each idle batch's step runs (desk-findings.mjs, at most once a
  // day under config §3 desk-file-findings).
  if (maintenance && findingsDue(state)) idleStep(state, s, log, stamp, { script: 'desk-findings.mjs', what: 'findings', env: { ...process.env, DESK_AUTOPILOT_STATE: state } });
  if (firstTime('unblock')) idleUnblock(state, log, stamp);
  if (!firstTime('checkin')) return;
  const r = spawnSync(process.execPath, [join(HERE, 'digest.mjs'), 'checkin'], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: CHECKIN_TIMEOUT_MS, killSignal: 'SIGKILL' });
  if (r.error?.code === 'ETIMEDOUT') {
    log([`== ${stamp()} idle check-in: timed out after ${CHECKIN_TIMEOUT_MS / 1000}s and was killed; the next tick tries again`]);
    return;
  }
  let d;
  try { d = JSON.parse(String(r.stdout ?? '').trim()); } catch {
    log([`== ${stamp()} idle check-in: failed (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ')})`]);
    return;
  }
  pushOnce(state, s, log, stamp, 'idle check-in', d.push);
}

// One command of the unblock pass (unblock-pass.mjs): its JSON, or null once its failure is logged as `what`.
function unblockRun(log, what, args, timeout = CHECKIN_TIMEOUT_MS, then = 'the next tick tries again') {
  const r = spawnGroupSync(process.execPath, [join(HERE, 'unblock-pass.mjs'), ...args], { cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout });
  try { return JSON.parse(String(r.stdout ?? '').trim()); } catch {
    log([`== ${stamp()} ${what}: failed (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ') || `exited ${r.status ?? r.signal}`}); ${then}`]);
    return null;
  }
}
// What the unblock pass did and would do about the repo's roots, once a tick and after its passes, so it
// counts this tick's own. What it says for the first time goes in the standing batch's log.
// It may run the machine's checks and their fixes, as a pass does, so it has a pass's time.
// It is told which batches this round's passes found idle and have not recorded so: those want no driver.
// And which want one, so that its start is the first of the tick's repairs.
// -> whether it asks for the repo's merge driver, which this process starts and watches.
function unblockPass(standing) {
  if (!firstTime('unblock-pass')) return false;
  const r = unblockRun(logTo(standing), 'unblock pass', ['step', ...(workersRunning() ? ['--busy'] : []), ...driverArgs()], PASS_TIMEOUT_MS);
  sayUnblock(standing, r);
  return r?.driver === true;
}
function sayUnblock(standing, r) {
  const lines = r?.lines;
  if (lines?.length) logTo(standing)([`== ${stamp()} unblock pass: ${lines[0]}`, ...lines.slice(1)]);
}
// A batch as the unblock pass names it, and the ones this round found idle whose state does not say so yet.
const batchWord = (name) => name || 'standing';
function idleArgs() {
  const recorded = (b) => { try { return foundIdle(b.state, readQueue(b.queue)); } catch { return false; } };
  return roundBatches.filter((b) => idleThisRound.has(b.state) && !recorded(b)).map((b) => `--idle=${batchWord(b.name)}`);
}
// This tick's name in the ledger: the repairs of all its rounds, and any made while it waited for the tick
// lock (sideRound), count towards one limit.
const TICK_ID = `${new Date().toISOString()}-${process.pid}`;
const driverArgs = () => [`--tick=${TICK_ID}`, ...idleArgs(), ...[...driverWanted].map((b) => `--wanted=${b}`)];
// Has the unblock pass's ledger record a driver this tick is about to start, for each batch it starts for that
// the round's step did not ask for: a round can start one with no step, or for what the step does not look at.
// -> whether the start waits for the next tick instead, this one having made all the repairs it may. A failure
// to record it never keeps the driver from starting.
function noteDriverStart(standing, since) {
  try {
    const r = unblockRun(logTo(standing), 'unblock pass: recording the merge driver\'s start',
      ['starting', `--since=${new Date(since).toISOString()}`, ...driverArgs()], CHECKIN_TIMEOUT_MS, 'it starts unrecorded');
    sayUnblock(standing, r);
    return r?.hold === true;
  } catch { return false; /* nowhere to say it */ }
}

// While no worker runs in any of the repo's batches, the item that frees the most, waiting 2 hours or
// more (unblock-pass.mjs push), is pushed once. Its key is recorded for the repo, in
// <repo state>/unblock-pushed.json, not in a batch's notified list, which a pass's own pushes replace:
// so an item is pushed once whichever batch is idle and however many passes run in between. Every batch
// the repo holds is read for a running worker, the round's and the rest, so a tick pinned to one batch
// still sees a worker in another. A batch's base conflict fix is a worker too, recorded on the batch, not
// a ticket; with the registry unread, one recorded running counts as running.
const UNBLOCK_KEEP = 200;
const UNBLOCK_PUSHED = 'unblock-pushed.json';
const workersRunning = () => [...roundBatches, ...listBatches()].some((b) => {
  try {
    const q = readQueue(b.queue);
    return baseFixLive(q, null) !== false || Object.values(q.tickets ?? {}).some((t) => t.state === 'running');
  } catch { return false; }
});
function idleUnblock(state, log, stamp) {
  if (workersRunning()) return;
  const p = unblockRun(log, 'idle unblock', ['push'])?.push;
  if (!p?.key || !p.text) return;
  const had = readRepoKeys(state, UNBLOCK_PUSHED);
  const { sent, line, unshown } = pushFresh(state, { notified: had }, [p], () => p.key, 'tick');
  if (!line || had.includes(p.key)) return;
  log([`== ${stamp()} idle unblock: ${line}`]);
  if (sent && !unshown.length) writeRepoKeys(state, UNBLOCK_PUSHED, [...had, p.key].slice(-UNBLOCK_KEEP));
}

// An expedited ticket (config §3b Expedite label) that intake or a push handed to the digest is pushed
// at once, naming it, its summary and why, and is still listed by the next digest. Its key is the
// ticket's, recorded for the repo in <repo state>/expedite-pushed.json once sent, so a later run handing
// it on again sends nothing. That record keeps a key while intake's register still hands its ticket on,
// however many there are: once-pushed.json keeps only its newest ONCE_KEEP keys, and a key it dropped
// for a ticket still handed on would be sent again. -> the lines for the tick's report.
const EXPEDITE_PUSHED = 'expedite-pushed.json';
function expeditedHanded(state) {
  const items = handedByIntake(state).filter((h) => h.expedited);
  if (!items.length) return [];
  const slug = E.repoSlug();
  const pushes = items.map((h) => ({
    key: `expedited:${slug}:${h.ticket}`,
    text: `${h.ticket}${h.summary ? ` "${h.summary}"` : ''} is expedited but cannot run unattended, so it was handed to the digest: ${h.text}`,
  }));
  const live = new Set(pushes.map((p) => p.key));
  const had = [...new Set([...readRepoKeys(state, EXPEDITE_PUSHED), ...readRepoKeys(state, SENTRY_PUSHED)])].filter((k) => live.has(k));
  const fresh = pushes.filter((p) => !had.includes(p.key));
  if (!fresh.length) return [];
  const { sent, line, unshown } = pushFresh(state, { notified: had }, fresh, (ps) => ps.map((p) => p.key.split(':').pop()).join(', '), 'tick');
  if (sent) writeRepoKeys(state, EXPEDITE_PUSHED, [...had, ...fresh.map((p) => p.key).filter((k) => !unshown.includes(k))]);
  return line ? [`intake: ${line}`] : [];
}

// An investigation that started no work (sentry-watch.mjs unstartedInvestigations) is pushed once, naming
// the Sentry issue and why, and the digest still lists it. Its key is the result's, recorded for the repo in
// <repo state>/sentry-pushed.json once sent, with the expedited key of the Bug it filed, so the push above
// never names that Bug a second time; one that push already named is recorded here unsent.
// -> the lines for the tick's report.
const SENTRY_PUSHED = 'sentry-pushed.json';
function investigationsUnstarted(state) {
  const slug = E.repoSlug();
  const items = unstartedInvestigations(state).map(({ id, at, ticket, short, cleared, text }) => ({
    key: `investigated:${slug}:${id}:${at}`, bug: ticket ? `expedited:${slug}:${ticket}` : null, short, cleared, text,
  }));
  if (!items.length) return [];
  const keysOf = (i) => [i.key, ...(i.bug ? [i.bug] : [])];
  const live = new Set(items.flatMap(keysOf));
  const told = new Set(readRepoKeys(state, SENTRY_PUSHED).filter((k) => live.has(k)));
  const expedited = readRepoKeys(state, EXPEDITE_PUSHED);
  for (const i of items) if (i.bug && expedited.includes(i.bug)) keysOf(i).forEach((k) => told.add(k));
  const fresh = items.filter((i) => !i.cleared && !told.has(i.key));
  const { sent, line, unshown } = pushFresh(state, { notified: [...told] }, fresh, (ps) => ps.map((p) => p.short).join(', '), 'tick');
  if (sent) fresh.filter((i) => !unshown.includes(i.key)).flatMap(keysOf).forEach((k) => told.add(k));
  writeRepoKeys(state, SENTRY_PUSHED, [...told]);
  return line ? [`sentry: ${line}`] : [];
}

// The last pass's pushes no notifier could show (s.unshown), tried again on each idle tick until one is
// shown: an idle batch runs no pass to try them.
function idleUnshown(state, s, log) {
  if (!Array.isArray(s.unshown) || !s.unshown.length) return;
  for (const p of s.unshown) pushOnce(state, s, log, stamp, 'idle retry', p);
  const left = s.unshown.filter((p) => !s.notified.includes(p.key));
  if (left.length !== s.unshown.length) { s.unshown = left; writeState(state, s); }
}

// Sends one push unless its key went out already, and records the key once it has.
function pushOnce(state, s, log, stamp, what, p) {
  if (!p?.key || !p.text || s.notified.includes(p.key)) return;
  if (sentElsewhere(state, p.key)) { s.notified.push(p.key); writeState(state, s); return; }
  const { shown, note, prefs, route } = sortPushes([p]);
  if (!shown.length) {
    log([`== ${stamp()} ${what}: notification ${note}`]);
    s.notified.push(p.key); sentThisTick.add(p.key); noteOnce(state, [p.key]); holdKeys(s, [p.key]); writeState(state, s);
    return;
  }
  const { err, said, unshown } = notify(title(), p.text, { key: p.key, route, prefs });
  log([`== ${stamp()} ${what}: ${err ? `notification failed (${err}) for ${p.key}; the next tick tries again` : `notification ${said} for ${p.key}`}`]);
  if (!err && !unshown) { s.notified.push(p.key); sentThisTick.add(p.key); noteOnce(state, [p.key]); writeState(state, s); }
}

// An idle batch runs no pass, so a pass's scheduled steps run from here: `script step`, whose JSON
// {lines, push} is logged as `idle <what>`, and each push sent once per key, as a pass's would.
function idleStep(state, s, log, stamp, { script, what, env = process.env }) {
  const r = spawnGroupSync(process.execPath, [join(HERE, script), 'step'], { cwd: process.cwd(), env, encoding: 'utf8', timeout: PASS_TIMEOUT_MS });
  let m;
  try { m = JSON.parse(String(r.stdout ?? '').trim()); } catch {
    log([`== ${stamp()} idle ${what}: failed (${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-2).join(' / ')})`]);
    return;
  }
  if (m.lines?.length) log([`== ${stamp()} idle ${what}:`, ...m.lines]);
  for (const p of Array.isArray(m.push) ? m.push : []) pushOnce(state, s, log, stamp, `idle ${what}`, p);
}

function runPass(state, q, s, log, stamp, intake = [], outside = null) {
  const slug = E.repoSlug();
  const qf = E.queueFile();

  const env = { ...process.env };
  delete env.AUTOPILOT_USER_APPROVED;
  delete env.AUTOPILOT_BASE_PUSH_APPROVED;
  const given = [];
  if (q.approved?.workers === true) { env.AUTOPILOT_USER_APPROVED = '1'; given.push('workers'); }
  if (q.approved?.base_push === true) { env.AUTOPILOT_BASE_PUSH_APPROVED = '1'; given.push('base push'); }
  // Reaped before the pass, so the pass sees what an ended session did and a long pass does not
  // stretch a session's time.
  const reaped = reapDecider(state, s);
  // The next tick is this agent's interval away, so the pass records it as its next.
  const every = Number(installedInterval(slug));
  // An answer recorded while the pass runs is after it started, so it still ends the idle it reports.
  const startedAt = new Date().toISOString();
  // The pass reads its time from it, so a read it records is at most the interval before the pass the
  // idle recheck starts (pass/parks.mjs decideOutsideHolds), however long each pass took to reach it.
  env.DESK_PASS_AT = startedAt;
  // The limit the pass is killed at below, from which it works out its soft deadline (pass/soft-deadline.mjs).
  env[PASS_LIMIT_ENV] = String(PASS_TIMEOUT_MS);
  // Before this batch's quiet pass is due (an exit woke the tick), pass.mjs --woken counts none.
  const passStart = Date.parse(startedAt);
  const woken = passStart - countedAt(state) < countDueMs();
  if (!woken) noteCounted(state, passStart);
  const r = spawnGroupSync(process.execPath, [join(HERE, 'pass.mjs'), '--json', '--by', 'supervisor', ...(every > 0 ? ['--next', `+${every}`] : []), ...(woken ? ['--woken'] : [])], {
    cwd: process.cwd(), env, encoding: 'utf8', timeout: PASS_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024,
  });
  const killed = killedPass(r, startedAt);
  let killedStep = null;
  if (killed) {
    killedThisRound.add(state);
    recordTick(state, killed);
    // The line the pass had no time to write, with how long each step took and the one it was in.
    const line = killedLine(state, { at: startedAt, pid: r.pid, repo: slug, batch: E.batchName() || null });
    killedStep = line.killed_in;
    const wrote = appendMetrics(state, line);
    if (!wrote.ok) log([`== ${stamp()} metrics: the killed pass's line was not written (${wrote.why})`]);
  }
  armCheck(state, startedAt);
  let v;
  try { v = JSON.parse(String(r.stdout ?? '').trim()); }
  catch {
    const why = r.error?.code === 'ETIMEDOUT' ? `timed out after ${PASS_TIMEOUT_MS / 60000} minutes, in its "${killedStep}" step` : `exited ${r.status ?? r.signal} without a verdict`;
    v = { status: 'error', code: r.status, message: `pass.mjs ${why}: ${`${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-5).join(' / ')}` };
  }
  // Another run took the orchestrator lock after takeLock looked, so the pass refused and says who holds it.
  if (v.held) recordTick(state, v.held);
  const out = [`== ${stamp()} pass: exit ${r.status ?? r.signal} (${v.status}); approvals passed on: ${given.join(', ') || 'none'}`, ...intake, String(v.message ?? '').trimEnd()];

  let qAfter = q;
  try { qAfter = readQueue(qf); } catch { /* the pass reported it */ }
  out.push(...reaped, ...decide(state, s, v, qAfter));
  s.idle = null;
  if (v.status === 'idle') idleThisRound.add(state);
  const driver = driverHolder(state);
  // A batch idle on its tickets still wants the driver for a desk PR no ticket owns.
  const ticketless = ticketlessToMerge(qAfter);
  if (v.status !== 'idle' || ticketless.length) {
    const keys = [...toMerge(qAfter), ...ticketless];
    const grant = E.mergeGrant(qAfter);
    if (!keys.length) { /* nothing to merge */ }
    else if (driver) { /* running: nothing new to log */ }
    else if (!grant.by) out.push(`merge driver: not started, since ${grant.why}: green PRs wait for you`);
    else driverWanted.add(batchWord(E.batchName()));
  }

  // A pass that crashed or hung gave no verdict, and needs the person as much as one that said so. An
  // ask handed on that its question-handling arm pushes goes out with it.
  // One a live interactive session has claimed is left out: that session is already answering it.
  const held = claimedBy(state, qAfter);
  const due = pushList(duePushes(state, qAfter, { queue: qf, slug, theirs: theirsIn(state) }), held);
  const passPush = pushList(toPush(v), held);
  const asks = due.push;
  // "Something new needs me" skips a ticket a push going out names (recorded as told with it), and one a
  // session has claimed, as the other pushes do; that one is not recorded, so it goes once the claim ends.
  // A `keep` push is never sent, so it names nothing the person is told.
  const told = [...passPush.push, ...asks].filter((p) => !p.keep);
  const needsAll = v.status === 'error' || readNotifyPrefs().off.includes('needs') ? { pushes: [], covered: [] } : needsPushes(v, told);
  const needs = { ...pushList(needsAll.pushes, held), covered: needsAll.covered };
  const pushes = [...passPush.push, ...asks, ...needs.push];
  for (const l of [...passPush.left, ...due.left, ...needs.left]) out.push(`notification: ${l.key} left out, claimed by session ${l.session}`);
  // A key in the verdict's `push_keep` (report.mjs verdictPushes) is never sent, and stays among the keys
  // sent only once it was sent, so green again at that head sends nothing.
  const kept = (Array.isArray(v.push_keep) ? v.push_keep : []).filter((k) => typeof k === 'string' && s.notified.includes(k));
  const items = [...new Set([...pushes.filter((p) => !p.keep).map((p) => p.key), ...needs.covered, ...kept])];
  const { sent, line, unshown } = pushFresh(state, s, pushes, (ps) => ps.map((p) => p.key).join(', '), 'pass');
  if (line) out.push(line);
  if (sent) out.push(...markPushed(state, shownOnly(s, asks).filter((p) => !unshown.includes(p.key)), { queue: qf }));
  // A failed notification records nothing new, so the next pass sends it again, as one no notifier
  // could show does. A pass that refused or failed checked nothing, so it keeps the keys already sent
  // rather than dropping them.
  const shownKeys = items.filter((i) => !unshown.includes(i));
  // What no notifier could show is kept, so an idle tick, which runs no pass, still tries it again.
  s.unshown = pushes.filter((p) => unshown.includes(p.key)).map((p) => ({ key: p.key, text: p.text }));
  if (v.status === 'error') s.notified = sent ? [...new Set([...s.notified, ...shownKeys])] : s.notified;
  else s.notified = sent ? shownKeys : s.notified.filter((i) => items.includes(i));
  // A pass that refused or failed may have written no heartbeat (pass.mjs writes it once it holds the
  // lock), so the tick's record says why no pass ran, and whether its push has been shown.
  if (v.status === 'error') {
    tickHeld = { by: 'pass', why: cutText(String(v.message ?? '').split('\n')[0], 120), told: passPush.push.length > 0 && passPush.push.every((p) => s.notified.includes(p.key)) };
  }
  // A pass that had nothing to start and left the batch as it found it: the next ticks skip it until
  // something changes. Judged on what was read before the pass, so a change made while it ran still counts.
  const sig = unchangedSig(qAfter, outside);
  s.unchanged = sig && sent && !unshown.length && !['idle', 'error'].includes(v.status) && v.unfinished !== true && !s.decider && sig === unchangedSig(q, outside, Date.parse(startedAt))
    ? { sig, at: startedAt, slots: slotRows(), next: v.next_at ?? null } : null;
  // Idle is recorded only once its notification is out: until then the next interval passes again.
  if (v.status === 'idle' && sent) {
    s.idle = fingerprint(qAfter);
    s.idle_at = startedAt;
    s.idle_slots = slotRows();
    s.idle_next = v.next_at ?? null;
    // From the queue before the pass: a timer set while it ran may have missed its checks.
    s.idle_over = timersOver(q, passStart);
    const slotTimer = s.idle_slots?.startsWith('on/') ? `, or ${CANDIDATES_EVERY_MS / 60000} minutes pass with candidates for a free slot on (config §3b)` : '';
    // What rechecks on the shorter interval (the recheck in the idle tick).
    const after = Object.values(qAfter.tickets ?? {});
    const soon = [...(after.some(waitingOnRun) ? ["a park waits on an Actions run, a PR's checks or a lock slot"] : []), ...(after.some(bareHold) ? ['a hold has no blocker left, which a pass releases'] : [])];
    out.push(`supervisor: batch ${qAfter.batch ?? '?'} is idle: ${ticketless.length ? `a merge driver only for ${ticketless.join(', ')}, which no ticket owns` : 'no merge driver'}, and no pass until a new batch starts, a ticket is added to this one, a park is answered, or ${IDLE_RECHECK_MS / 60000} minutes pass with anything parked, failed or held behind a blocker in no batch${ticketlessHeld(qAfter) ? ', or a PR no ticket owns still recorded' : ''}${trackerDoneOwed(qAfter) ? ', or a ticket still owed its move to Done' : ''}${repairPushOwed(qAfter) ? ', or a repair\'s fix still to push' : ''}${soon.length ? ` (${RUN_RECHECK_MS / 60000} minutes while ${soon.join(', or ')})` : ''}${slotTimer}${s.idle_next || timersOver(qAfter, Infinity).length ? ", or a park's timer or a failed ticket's retry falls due" : ''}`);
  }
  writeState(state, s);
  log(out);
}

// ---- the merge driver ------------------------------------------------------------------------
// One driver runs for all of the repo's batches (merge-driver.sh --all-batches): it holds the repo's
// lock (E.REPO_DRIVER_LOCK) and points the lock of each batch it merges for, and its record and log are the
// standing batch's (the one batch's, for a tick that names one). s.driver is the last driver this
// supervisor started ({pid, started, from, failures, notified, reason, code}): `from` is where its
// output starts in merge-driver.log, and `failures` counts the starts in a row that stopped with a
// failure before a tick found a driver running.
const DRIVER_NOTIFY_AFTER = 2;
const driverLog = (state) => join(state, 'merge-driver.log');
// The batches (batchWord) whose pass this round left tickets to merge under a merge grant, with no driver
// running, and the standing one where its light loop has PRs waiting.
const driverWanted = new Set();
// Adds the batches a start held by the last tick was for (s.driver_held), as an idle or unchanged batch may
// run no pass to ask again. One this round's pass found idle is left to what that pass asked.
function wantHeld(batches) {
  const held = readState(batches[0].state).driver_held ?? [];
  for (const b of batches) if (held.includes(batchWord(b.name)) && !idleThisRound.has(b.state)) driverWanted.add(batchWord(b.name));
}
// The repo's driver this tick started, by pid and start time, until it takes the repo's lock (hasWork).
let driverStarted = null;
// The state folders of the batches whose pass this round reported idle (owedBatches), recorded idle or
// not: a pass's verdict read each of their PRs merged or closed.
const idleThisRound = new Set();
// Those whose pass this round killed at its limit (intervalRound).
const killedThisRound = new Set();

// Once every batch has had its round: the repo's driver, and any batch's own driver (one a session
// started, or one from before the repo had one driver), on old code is moved to the installed code;
// the repo's driver that stopped is logged, and it is started when a batch wants it and none holds
// the repo's lock. Its record is the first batch's (the standing one, or the one a tick names), read
// and written under that batch's lock: a tick that finds it held leaves the driver to the next.
function driverRound(batches, { since, asked }) {
  const state = batches[0].state;
  const repo = { name: E.batchName(), state, queue: E.queueFile(), lock: E.REPO_DRIVER_LOCK };
  const ours = driverHolder(state, repo.lock);
  const lines = [repo, ...batches.filter((b) => driverHolder(b.state) !== ours)].map(moveDriver).filter(Boolean);
  if (takeLock(state)) {
    if (lines.length) logTo(state)([`== ${stamp()} merge driver`, ...lines]);
    return;
  }
  try { lines.push(...watchOrStart(state, batches, { since, asked })); } finally { dropLock(state); }
  if (lines.length) logTo(state)([`== ${stamp()} merge driver`, ...lines]);
}
function watchOrStart(state, batches, { since, asked }) {
  const s = readState(state);
  const lines = [];
  const kept = () => JSON.stringify([s.driver ?? null, s.driver_held ?? null]), was = kept();
  const holder = driverHolder(state, E.REPO_DRIVER_LOCK);
  lines.push(...watchDriver(state, s, holder));
  // Read every tick, whatever this round's passes asked: a driver that died, or one stopped for a batch's
  // archive, would otherwise wait on a pass that asks again, which an unchanged batch may not run.
  const owed = holder || asked || driverWanted.size ? [] : owedBatches(batches);
  if (!holder && !asked && !driverWanted.size && standingWantsDriver(batches)) driverWanted.add(batchWord(null));
  const wants = !holder && (asked || driverWanted.size > 0 || owed.length > 0);
  // Recorded before it starts, while the map still has what waits on it.
  const held = wants && noteDriverStart(state, since);
  s.driver_held = held && driverWanted.size ? [...driverWanted] : undefined;
  if (wants && !held) {
    // The driver takes in every batch's queue tickets and holds (held_by) on each sweep by itself. Its
    // output goes to its log from the first line, so what it says before it takes --log is kept too.
    const env = { ...process.env };
    delete env.DESK_DEFAULT_BRANCH;
    const from = logSize(driverLog(state));
    let fd;
    try {
      fd = openSync(driverLog(state), 'a');
      const child = spawn(E.installedDriver(HERE), ['--all-batches', '--log'], { cwd: process.cwd(), env, detached: true, stdio: ['ignore', fd, fd] });
      child.on('error', () => {});
      child.unref();
      if (child.pid) driverStarted = { pid: child.pid, started: startOf(child.pid) };
      s.driver = { failures: 0, notified: false, ...s.driver, pid: child.pid, started: new Date().toISOString(), from };
      const why = owed.length ? `, since none ran while ${owed.map((o) => `${o.name ? `batch ${o.name}` : 'the standing batch'} has ${o.prs.join(', ')} to merge`).join(' and ')}` : '';
      lines.push(`merge driver: started (pid ${child.pid}) for the repo's batches${why}; its log is ${driverLog(state)}`);
    } catch (e) { lines.push(`merge driver: could not start: ${e.message}`); }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  // A running driver ends a run of failed starts, which is kept though nothing is logged.
  if (lines.length || kept() !== was) writeState(state, s);
  return lines;
}
// The batches whose unmerged PRs wait on the repo's driver as their queues record them (batches.mjs
// driverOwed), each { name, prs }. A batch this round's pass found idle, recorded or not, is left out. An
// unreadable queue is left to its own tick.
function owedBatches(batches) {
  return batches.flatMap((b) => {
    try {
      const q = readQueue(b.queue);
      if (idleThisRound.has(b.state)) return [];
      const prs = driverOwed(b, q, E.mergeGrant(q));
      return prs.length ? [{ name: b.name ?? null, prs }] : [];
    } catch { return []; }
  });
}
const logSize = (f) => { try { return statSync(f).size; } catch { return 0; } };
const STAMP = /^\d\d:\d\d:\d\dZ /;
const EXITED = /^merge driver exited (\d+)$/;

// Why a driver stopped, from what it wrote from `from` on: its exit code (null when it logged none,
// as a killed one does) and its last FAIL line, else its last line.
function driverStop(state, from) {
  let text = '';
  try {
    const fd = openSync(driverLog(state), 'r');
    try {
      const size = fstatSync(fd).size;
      // A log cut shorter than `from` is read from its start; a long one by its last 64 KB.
      const start = Math.max(size < from ? 0 : from, size - 64 * 1024);
      const buf = Buffer.alloc(size - start);
      readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { closeSync(fd); }
  } catch { /* no log yet */ }
  const lines = text.split('\n').map((l) => l.trim().replace(STAMP, '')).filter(Boolean);
  const codes = lines.map((l) => EXITED.exec(l)?.[1]).filter(Boolean);
  const said = lines.filter((l) => !EXITED.test(l));
  const reason = cutText(said.filter((l) => l.startsWith('FAIL')).pop() ?? said.pop() ?? 'it wrote nothing to its log', 300);
  return { code: codes.length ? Number(codes.at(-1)) : null, reason };
}

// The lines a tick logs about the driver it last started: nothing while one runs, why it stopped
// once, and one notification after DRIVER_NOTIFY_AFTER failed starts in a row. A driver that exits
// 0 (a one-loop run) did not fail; one that logged no exit code was killed, and counts.
function watchDriver(state, s, holder) {
  const d = s.driver;
  if (!d) return [];
  const lines = [];
  if (holder === 'starting') return lines;
  // `stopped_at`: when a tick first found no driver running after one stopped, kept through failed starts
  // in a row, so promises.mjs's merge-driver-live row reads how long batches have waited on none.
  if (holder) { d.failures = 0; d.notified = false; delete d.stopped_at; return lines; }
  if (d.pid) {
    const { code, reason } = driverStop(state, d.from ?? 0);
    lines.push(`merge driver: stopped (pid ${d.pid}, started ${d.started}, ${code == null ? 'no exit code logged' : `exit ${code}`}): ${reason}`);
    Object.assign(d, { pid: null, code, reason, failures: code === 0 ? 0 : (d.failures ?? 0) + 1, stopped_at: d.stopped_at ?? new Date().toISOString() });
    if (code === 0) d.notified = false;
  }
  // Retried each tick until it is out, so a notification that failed is not lost.
  if (d.failures >= DRIVER_NOTIFY_AFTER && !d.notified) {
    const { shown, note, prefs } = sortPushes([{ key: 'merge-driver' }]);
    const { err, said, unshown } = shown.length ? notify(title(), `The merge driver failed ${d.failures} starts in a row: ${d.reason}`, { key: 'merge-driver', prefs }) : { err: null, said: null, unshown: false };
    d.notified = !err && !unshown;
    lines.push(err ? `notification: failed (${err}) for the merge driver; the next tick tries again`
      : said ? `notification: ${said} for the merge driver (${d.failures} failed starts in a row)` : `notification: ${note.replace('merge-driver', 'the merge driver')}`);
  }
  return lines;
}

// ---- the decider -----------------------------------------------------------------------------
// s.decider is the running session's record ({id, pid, started, out, items}), or null.
const recoveryRules = () => join(E.skillsDir(), 'desk-autopilot', 'references', 'orchestrator-recovery.md');

// Records none as the clears-when of each item's park still waiting on a restate (decider restateKeys):
// a session saw it and left it, or none will, so the park is the person's. Returns the report line.
function restatedNone(items) {
  if (!restateKeys(items).length) return [];
  let q;
  try { q = readQueue(E.queueFile()); } catch { return []; /* left for the next tick */ }
  const done = [];
  const failed = [];
  for (const key of restateKeys(items, q)) {
    const r = spawnSync(process.execPath, [join(HERE, 'queue.mjs'), 'clears-when', key, 'none'], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    (r.status === 0 ? done : failed).push(r.status === 0 ? key : `${key} (${`${r.stderr ?? ''}`.trim().split('\n').pop()})`);
  }
  return [
    ...(done.length ? [`decider: unreadable clears-when recorded as none, to wait for an answer: ${done.join(', ')}`] : []),
    ...(failed.length ? [`decider: an unreadable clears-when could not be recorded as none: ${failed.join(', ')}`] : []),
  ];
}

// Restarts the RESTATE_MS clock on each item's park still waiting on a restate, for a tick that starts
// no decider (the batch on a usage hold, or the repo's subscription at its limit or signed in nowhere): the hour is the decider's to use, so a
// line never lapses to none, and to the person, before one has seen it. Returns the report line.
function restampRestate(items, now) {
  if (!restateKeys(items).length) return [];
  let q;
  try { q = readQueue(E.queueFile()); } catch { return []; /* left for the next tick */ }
  const done = [];
  for (const key of restateKeys(items, q)) {
    const r = spawnSync(process.execPath, [join(HERE, 'queue.mjs'), 'set', key, `park.clears_when.at=${now.toISOString()}`], { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
    if (r.status === 0) done.push(key);
  }
  return done.length ? [`decider: the hour to restate an unreadable clears-when starts again once one runs: ${done.join(', ')}`] : [];
}

// The asks among items `items` (each a park with its since: ask-ledger.mjs) as ask steps `steps`, each
// a function of the item, its park and the queue giving that step's fields (question-arms.mjs raised),
// written to the batch's ticket ledger. -> its report lines.
function asksOf(items, q, steps) {
  const parks = items.filter((i) => i.kind === 'parked' && i.since);
  const park = (i) => q?.tickets?.[i.ticket]?.park ?? {};
  return recordAsks(E.queueFile(), parks.flatMap((i) => steps.map((f) => ({ key: i.ticket, since: i.since, ...f(i, park(i), q) }))), { by: 'supervisor' });
}
// The asks handed on whose question-handling arm pushes them (question-arms.mjs), from an idle tick:
// each sent once, and recorded once out. Read, sent and recorded under the batch's lock, so two ticks
// never send the same one; a tick that finds it held leaves them to the holder.
function idleAskPushes(state, s, log, q) {
  if (takeLock(state)) return;
  try {
    // One a live interactive session has claimed is left out, as a pass leaves it out (runPass, which
    // logs it; an idle tick comes too often to log each one again).
    const due = pushList(duePushes(state, q, { queue: E.queueFile(), slug: E.repoSlug(), theirs: theirsIn(state) }), claimedBy(state, q)).push;
    for (const p of due) pushOnce(state, s, log, stamp, 'ask', p);
    const lines = markPushed(state, shownOnly(s, due.filter((p) => s.notified.includes(p.key))), { queue: E.queueFile() });
    if (lines.length) log([`== ${stamp()} ${lines.join('\n')}`]);
  } finally { dropLock(state); }
}

// Stops a decider past its time and hands its items on; records an ended one's outcome. Returns the
// lines for the batch report. An ask it handed on is raised (handed to the person); one it settled
// whose park is gone was answered by the decider.
function reapDecider(state, s, now = new Date()) {
  const rec = s.decider;
  if (!rec) return [];
  // A written result means the session ended, whatever now holds its pid.
  let result = readResult(rec.out);
  if (result.error && rec.pid && alive(rec.pid)) {
    if (now - Date.parse(rec.started) < DECIDER_TIMEOUT_MS) return [];
    // The session leads its own process group (spawned detached); a pid no longer leading one is not it.
    try { process.kill(-rec.pid, 'SIGTERM'); } catch { /* gone */ }
    result = { cost: result.cost, error: 'timed out' };
  }
  let q = {};
  try { q = readQueue(E.queueFile()); } catch { /* every park reads as still parked */ }
  const o = outcome(rec, result, q, { state });
  // Handed on from the session's start, to the second answers are stamped at: an answer given while it
  // ran never reached it, so it still counts as one since the hand-over and reaches the next session.
  const repeated = handItems(state, o.handed, new Date(Math.floor((Date.parse(rec.started) || now.getTime()) / 1000) * 1000)).filter((x) => x.repeats);
  noteOutcome(state, o, now);
  logDecider(state, [sessionRow(rec, o, q, now)]);
  const unwritten = recordCalls({ queue: E.queueFile(), caller: 'decider', ticket: ticketOfItems(rec.items), admitted_at: rec.admitted_at, id: rec.id, out: rec.out, at: rec.started });
  s.decider = null;
  s.settled = o.settled.map((x) => ({ id: x.item.id, was: liveState(x.item) }));
  // A queue that could not be read says nothing of which parks are gone.
  const gone = (i) => { const t = q.tickets?.[i.ticket]; return !!q.tickets && !(t?.state === 'parked' && t.park?.since === i.since); };
  const asked = [
    ...asksOf(o.handed.map((x) => x.item), q, [raised]),
    ...asksOf(o.settled.map((x) => x.item).filter(gone), q, [() => ({ step: 'answered', by: 'decider', at: now })]),
  ];
  // A session the usage limit refused saw nothing: its items wait for the next one.
  const repeats = repeated.length ? [`decider: handed on again, more than 24 h after it left the digest: ${repeated.map((x) => `${x.item.ticket} (repeat ${x.repeats})`).join(', ')}`] : [];
  return [reportLine(rec, o), ...unwritten, ...repeats, ...(o.kept ? [] : restatedNone(rec.items)), ...asked];
}

// origin's head of the batch base, as the pass fetched it, when the pass lists a base sync line: or null.
const baseHead = (q, v) => (Array.isArray(v?.waiting) && v.waiting.some(baseSyncLine) ? originHead(q) : null);
// origin's head of a named batch's base, as this clone last fetched or pushed it, or null.
function originHead(q) {
  const base = typeof q?.base === 'string' ? q.base.trim() : '';
  if (!base) return null;
  const r = spawnSync('git', ['rev-parse', '--verify', '-q', `refs/remotes/origin/${base}^{commit}`], { cwd: process.cwd(), encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() || null : null;
}

// After a pass that needs the person: hands on what no session may settle, and starts a decider for
// the rest that is neither handed on and unanswered nor waiting on a decider already running.
function decide(state, s, v, q, now = new Date()) {
  if (v.status === 'error') return [];
  const items = deciderItems(v, q, state, { baseSha: baseHead(q, v), askGate: effectiveMode(state, E.configValue('ask-gate')).mode });
  const { back } = pruneHanded(state, items, now, { q, grace: v.status !== 'idle' });
  const lines = back.length ? [`decider: listed again within 24 h of leaving the digest, so not handed on again: ${back.map((e) => `${e.ticket} (repeat ${e.repeats})`).join(', ')}`] : [];
  // What the last session settled, checked against this pass only.
  const settled = (s.settled ?? []).map((x) => (typeof x === 'string' ? { id: x } : x));
  s.settled = [];
  if (!['show_person', 'idle'].includes(v.status)) return lines;
  const judgement = E.permission('autopilot-judgement');
  // A draft's line counts its review gaps without quoting them: needs-you's pr-kind item quotes each,
  // read from the review on GitHub, so it is read once here where a line needs it.
  if (gapTextWanted(items, judgement).length) {
    const r = spawnSync(process.execPath, [join(HERE, 'needs-you.mjs'), 'list', E.repoSlug(), '--json', '--no-settle'], { cwd: process.cwd(), encoding: 'utf8' });
    try { withGapText(items, JSON.parse(r.stdout).items); } catch { lines.push(`decider: needs-you's list could not be read for the review gaps it quotes (${String(r.stderr || r.stdout || '').trim().split('\n').pop() || `exit ${r.status}`}), so each such line is sorted as before`); }
  }
  logDecider(state, repeatRows(state, items, now));
  const { hand, ask: forSession, waits, drop, take } = presort(items, state, { judgement, workerMay: (row) => E.permission(row) === 'yes' });
  // Sorted by cause class under config §3b "Decider: judgement items only" (decider.mjs judgementSort):
  // at `on`, one a code step settles once its preconditions hold is left to that step.
  const row = (id) => { try { return E.configValue(id); } catch { return null; } };
  const mode = judgementMode(row(JUDGEMENT_ROW));
  const pattern = row('ticket-pattern');
  const sorted = judgementSort(forSession, mode, { tickets: q.tickets ?? {}, modes: ruleModes(row), pattern: pattern && !E.isNone(pattern) && !/^todo\b/i.test(String(pattern).trim()) ? pattern : null });
  const ask = sorted.ask;
  // A PR's review gaps the person's call, each recommended outside the ask categories, are taken for the
  // person under autopilot-judgement yes and logged (decider.mjs takeGaps): off the digest, unless taking
  // one is refused or it was taken once already, which hands it on.
  const handedNow = readHanded(state);
  if (take.length) {
    const taken = takeGaps(state, take, { repo: (() => { try { return E.ghRepo(); } catch { return null; } })(), now,
      record: (ticket, text) => {
        const r = spawnSync(process.execPath, [join(HERE, 'needs-you.mjs'), 'record', E.repoSlug(), ticket, 'answer', text, '--by', 'decider'], { cwd: process.cwd(), encoding: 'utf8' });
        return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
      } });
    lines.push(...taken.lines);
    hand.push(...taken.hand);
    const off = take.filter((x) => handedNow[x.item.id] && !taken.hand.some((y) => y.item.id === x.item.id)).map((x) => x.item.id);
    if (off.length) dropHanded(state, off);
  }
  // A park now waiting on a recorded clears-when is no longer the digest's: a pass settles it.
  const waiting = waits.filter((i) => handedNow[i.id]);
  if (waiting.length) {
    dropHanded(state, waiting.map((i) => i.id));
    lines.push(`decider: taken off the digest, each waits on its recorded clears-when: ${waiting.map((i) => i.ticket).join(', ')}`);
  }
  // Nor one a code step settles, at `on`.
  if (mode === 'on' && sorted.code.length) {
    const off = sorted.code.filter((x) => handedNow[x.item.id]).map((x) => x.item.id);
    if (off.length) dropHanded(state, off);
    lines.push(`decider: left to code, as a pass settles each: ${sorted.code.map((x) => `${x.item.ticket} (${x.rule}: ${x.what})`).join(', ')}`);
  }
  // Nor is a done ticket's line, which nothing is left to act on.
  const doneNow = drop.filter((i) => handedNow[i.id]);
  if (doneNow.length) {
    dropHanded(state, doneNow.map((i) => i.id));
    lines.push(`decider: taken off the digest, each ticket is done: ${doneNow.map((i) => i.ticket).join(', ')}`);
  }
  // One the last session settled that a pass still lists, its ticket's state in the queue unchanged, was
  // not settled: another session would only settle it again. One whose state changed was: it is left
  // for the next pass, neither handed on nor given to a session.
  const was = new Map(settled.map((x) => [x.id, x.was]));
  const again = ask.filter((i) => was.has(i.id) && (was.get(i.id) == null || was.get(i.id) === liveState(i)));
  const changed = ask.filter((i) => was.has(i.id) && !again.includes(i));
  if (changed.length) lines.push(`decider: not handed on, the last session settled each and its ticket's state has changed since: ${changed.map((i) => i.ticket).join(', ')}`);
  const added = handItems(state, [...hand, ...again.map((item) => ({ item, why: 'the decider settled it, but the next pass still lists it' }))], now);
  if (added.length) lines.push(`decider: handed to the digest without a session: ${added.map((x) => `${x.item.ticket} (${x.why}${x.repeats ? `; repeat ${x.repeats}` : ''})`).join(', ')}`);
  lines.push(...asksOf(added.map((x) => x.item), q, [raised]));
  const fresh = freshItems(state, ask.filter((i) => !was.has(i.id)));
  // An unreadable clears-when no session will see now (handed on, or handed already and unanswered)
  // is none from here. Not one left to code at `on`: the next pass types it, and a pass records it none
  // itself once its restate lapses (clears-when.mjs restateLapsed), so a write that failed this pass is
  // tried again rather than handed to the person.
  const freshIds = new Set(fresh.map((i) => i.id));
  const toCode = new Set(mode === 'on' ? sorted.code.map((x) => x.item.id) : []);
  lines.push(...restatedNone(items.filter((i) => !freshIds.has(i.id) && !changed.includes(i) && !toCode.has(i.id))));
  if (!fresh.length) return lines;
  if (s.decider) return [...lines, `decider: one is still running (pid ${s.decider.pid}, since ${s.decider.started}), so none starts for ${fresh.map((i) => i.ticket).join(', ')}`];
  // A session started at the limit fails at once; its items wait for the pass that finds it lifted.
  const hold = batchHold(q, { now: now.getTime() });
  if (hold) return [...lines, `decider: not started, the batch is held on ${limitName(hold.type)}${hold.resets_at != null ? ` until ${resetText(hold.resets_at)}` : ''} (usage_hold); ${fresh.map((i) => i.ticket).join(', ')} wait for the next decider once it lifts`, ...restampRestate(fresh, now)];
  const rules = recoveryRules();
  if (!existsSync(rules)) {
    handItems(state, fresh.map((item) => ({ item, why: `no decider: the recovery rules are missing at ${rules}` })), now);
    lines.push(...asksOf(fresh, q, [raised]));
    return [...lines, `decider: not started, the recovery rules are missing at ${rules}; ${fresh.map((i) => i.ticket).join(', ')} handed to the digest`, ...restatedNone(fresh)];
  }
  const started = startDecider({ state, slug: E.repoSlug(), bin: HERE, report: v.message, items: fresh, rules: readFileSync(rules, 'utf8'),
    webRead: E.permission('worker-web-read') === 'yes', judgement, targets: runningBatches(HERE, { cwd: process.cwd() }), cwd: process.cwd(), now });
  if (started.wait) return [...lines, `decider: not started, ${started.wait}; ${fresh.map((i) => i.ticket).join(', ')} wait for the next decider`, ...restampRestate(fresh, now)];
  s.decider = { ...started, admitted_at: q.tickets?.[ticketOfItems(fresh)]?.added_at ?? null };
  lines.push(...asksOf(fresh, q, [raised, () => ({ step: 'presented', via: 'decider', ref: started.id })]));
  const at = now.toISOString();
  const wouldSkip = mode === 'shadow' ? sorted.code.filter((x) => freshIds.has(x.item.id)) : [];
  const unclassified = sorted.unclassified.filter((i) => freshIds.has(i.id));
  logDecider(state, [
    startRow(started, now),
    ...wouldSkip.map((x) => ({ at, kind: 'would-skip', ticket: x.item.ticket, item: x.item.id, rule: x.rule })),
    ...unclassified.map((i) => ({ at, kind: 'unclassified', ticket: i.ticket, item: i.id, text: i.text })),
  ]);
  if (wouldSkip.length) lines.push(`decider (shadow): would have left to code, as a pass settles each: ${wouldSkip.map((x) => `${x.item.ticket} (${x.rule})`).join(', ')}`);
  if (unclassified.length) lines.push(`decider: given with no cause class, logged as unclassified: ${unclassified.map((i) => i.ticket).join(', ')}`);
  return [...lines, `decider: started (pid ${s.decider.pid})${s.decider.login ? ` on login ${s.decider.login}` : ''} for ${fresh.map((i) => i.ticket).join(', ')}; its output is ${s.decider.out}`];
}

function status() {
  const slug = E.repoSlug();
  const interval = installedInterval(slug);
  console.log(`agent: ${label(slug)} ${interval ? `installed (every ${interval}s), ${loaded(slug) ? 'loaded' : 'not loaded'}` : 'not installed (supervisor.mjs install)'}`);
  for (const { name, queue: qf, state } of tickBatches()) {
    // A named batch's lines lead with its name; the standing batch's read as they always have.
    const lead = name ? `${name}: ` : '';
    let batch = 'no batch';
    if (existsSync(qf)) {
      try {
        const q = readQueue(qf);
        batch = `batch ${q.batch ?? '?'}: ${q.supervised !== true ? 'not handed over (queue.mjs set-batch supervised=true at Stage 4)'
          : foundIdle(state, q) ? 'idle, nothing runs until a new batch starts' : 'handed over'}`;
      } catch (e) { batch = `queue unreadable: ${describeCrash(e)}`; }
    }
    console.log(`${lead}${batch}`);
    const logFile = join(state, 'supervisor.log');
    if (existsSync(logFile)) {
      console.log(`${lead}log: ${logFile}, last lines:`);
      for (const l of readFileSync(logFile, 'utf8').trimEnd().split('\n').slice(-10)) console.log(`  ${l}`);
    }
  }
  process.exitCode = interval && loaded(slug) ? 0 : 1;
}

const [cmd, ...rest] = process.argv.slice(2);
const is = asker(cmd, { print: cmd === '--subcommands' });
try {
  if (is('install')) {
    const i = rest.indexOf('--interval');
    const n = i < 0 ? lastInterval() : Number(rest[i + 1]);
    if (!validInterval(n)) die(`--interval wants whole seconds, at least ${MIN_INTERVAL}`, 2);
    install(n, rest.includes('--reload'));
  } else if (is('uninstall')) { recordInterval(); uninstall(); }
  else if (is('status')) status();
  else if (is('tick')) {
    if (rest.includes('--foreground')) {
      backgroundGh();
      const owed = checksOwed(), installed = isInstalled();
      interval(rest.includes('--due'));
      awaitCheck(owed, installed);
    } else tick();
  } else die(supervisorUsage(), 2);
} catch (e) { die(describeCrash(e)); }
