#!/usr/bin/env node
// The autopilot queue: the orchestrator's only piece of state.
//
// Lives outside any repo so worktree churn cannot take it. Written by the orchestrator's passes, the
// merge driver and desk-q, every one through this file, which locks each change (lock() below);
// workers never touch it — their state is derived from their own logs plus `claude agents --json`.
// Created on first use; never shipped.
// Exits 0, or 11 (show the person) on any refusal or error: EXIT in batch-state.mjs.
import { gapsRoute } from './accept-gaps.mjs';
import {
  APPROVAL_FORM,
  approvesLaneC,
  withApproval,
} from './approved-lane-c.mjs';
import { addAsk } from './asks.mjs';
import {
  EXIT,
  HOST_ACTION,
  LEFT_PREFIX,
  STOPPED_PREFIX,
  UNTIL_PREFIX,
  badLabelText,
  bareHold,
  bareHoldText,
  behindRelease,
  blockerHold,
  capacityHold,
  capacityText,
  chainBehind,
  checksRerun,
  childDone,
  crashShowsPerson,
  dateHeld,
  designPark,
  doneOnPr,
  failedWhy,
  heldBehindOf,
  holdsAmong,
  holdsKept,
  isHeld,
  keyPattern,
  labelPark,
  lanePark,
  leftPark,
  mergedCurrent,
  needsSession,
  neverStep,
  onOpenPr,
  openQuestion,
  ownPr,
  parkKind,
  passRuns,
  personHeld,
  personInputPark,
  personStepPark,
  planPark,
  prStatusOf,
  readQueue,
  readTriage,
  shippedElsewhereOf,
  shippedSet,
  sizePark,
  spineHolds,
  spinePark,
  stepLabel,
  stoppedHold,
  triageGate,
  triagePark,
  triageUnfinished,
  unfinishedPark,
  untilHeld,
  untilWords,
  waitingOnMerge,
  waitingOnPark,
} from './batch-state.mjs';
import {
  batchOnBase,
  belongsElsewhere,
  clearStartMark,
  finished,
  listBatches,
  mergeAfterKinds,
  otherRunningBatches,
  ownRows,
  readAsPass,
  settleStarted,
  useTicketBatch,
} from './batches.mjs';
import {
  LIVE_MS,
  beatFile,
  parseNext,
} from './borrow.mjs';
import {
  collectAnswers,
  saveAnswer,
} from './briefing.mjs';
import {
  SESSION_ID,
  claimHours,
  claimLive,
  claimQuestion,
  transcriptOf,
} from './claims.mjs';
import {
  loginOf,
  projectsDirs,
  readRegistry,
} from './claude-logins.mjs';
import {
  CLEARS_WHEN_FORMS,
  LOCK_KIND,
  describeCond,
  ownDraftWhy,
  parseClearsWhen,
  personClears,
  runCheck,
  withQuestion,
} from './clears-when.mjs';
import {
  LOCAL_SHARE,
  cliNamesEnvironment,
  designFetchSetting,
  featureRole,
  handOver,
  placement,
  runsText,
} from './cloud-worker.mjs';
import {
  isNone,
  onUnlessOff,
} from './config-schema.mjs';
import { coveredPark } from './covered.mjs';
import {
  cutText,
  wellFormed,
} from './cut-text.mjs';
import { answered } from './decider.mjs';
import {
  appendDecisions,
  appendNotes,
  noteLine,
  workerCalls,
} from './decisions.mjs';
import {
  BRANCH_NAME,
  DONTASK_WARNING,
  PRODUCTION_BRANCH,
  SAFE_ID,
  adoptedTicketless,
  cloudEnvironment,
  concurrencyLimits,
  configValue,
  configValues,
  configuredRepos,
  deskHome,
  gateReviewers,
  ghRepo,
  githubHandle,
  isBaseRedKey,
  memStatusLine,
  permission,
  permissionKey,
  permissionOrUnset,
  personInputLabels,
  personStepLabels,
  queueFile,
  recordStop,
  repoRoot,
  repoSlug,
  repoStateOf,
  rotateRound,
  rowLoginDir,
  sameRepo,
  sessionDefaultMode,
  skillsDir,
  stateDir,
  ticketKind,
  ticketedKind,
  verdictLogins,
  wakeMergeDriver,
  workerLocalShare,
  workerLocation,
  worktreesDir,
} from './desk-env.mjs';
import {
  describe as describeHistory,
  ghMergedPrs,
  recordEstimateMerge,
  recordMerge,
  sizeOf,
} from './desk-q-eta.mjs';
import {
  alive,
  fileHolder,
  lock as takeDirLock,
  sleepSync,
  tryLockFile,
  unlock,
} from './dir-lock.mjs';
import {
  MERGED_FORM,
  heldDraft,
  holdLoops,
  parseMerged,
  refOf,
  tapDue,
} from './draft-hold.mjs';
import { fixClass } from './failure-class.mjs';
import {
  addFindings,
  unreadableNote,
  workerFindings,
} from './findings-log.mjs';
import {
  gapsOnOpenPr,
  instructionFix,
  ownEntry,
  reviewOnlyRefusal,
  stuckAtHead,
  stuckFindings,
} from './fix-tries.mjs';
import { pinnedMerge } from './gate.mjs';
import {
  gapPlacesAt,
  gateRows,
  ticketCarryIn,
} from './gap-places.mjs';
import {
  fetchPrHead,
  handoffTarget,
  openPrOf,
  repointToPr,
  requeueStage,
  workerHeadRecord,
  writeHandback,
} from './handoff.mjs';
import {
  followOnPending,
  hostFault,
  lastEnding,
  lastStage,
  logStage,
  postMergeUnmade,
  settleSteps,
  unreadableFollowOn,
  workerMarkers,
} from './harvest.mjs';
import {
  UNTIL_FORMS,
  describeUntil,
  parseUntil,
} from './hold-until.mjs';
import { installPark } from './install-answer.mjs';
import { leverOnFor } from './lever-pin.mjs';
import { fingerprintOf } from './log-fingerprints.mjs';
import { assignPin } from './levers-auto.mjs';
import { markRearmed } from './loop-tick.mjs';
import {
  commitFiles,
  moveText,
  writeMoveHandoff,
} from './move-handoff.mjs';
import { takeOut } from './moved-out.mjs';
import {
  sessionProcs,
  startNeverCame,
} from './never-started.mjs';
import {
  claimOf,
  readRegister,
} from './not-now.mjs';
import { notReached } from './park-words.mjs';
import { repoOfPr } from './pass/pr-status.mjs';
import {
  dirtyOf,
  listed as firstFive,
  unpushedOf,
} from './pass/settle.mjs';
import {
  bootTime,
  isSpineOf,
  notDeskPr,
  ownsSpecsOf,
  pausedOnLimit,
  runsInCloud,
} from './pass/shared.mjs';
import {
  freePreviewSlot,
  keepPreviewSlot,
  takePreviewSlot,
} from './preview-slot.mjs';
import { readyPromotion } from './promotion-owner.mjs';
import {
  QUEUE_COMMANDS,
  unknownQueueCommand,
} from './queue-commands.mjs';
import {
  LEDGER_BY_ENV,
  ledgerOn,
  ledgerTarget,
  queueDifference,
} from './queue-ledger.mjs';
import {
  blockersOf,
  isBaseRedRepair,
} from './queue-states.mjs';
import {
  admissionsOf,
  archivePath,
  archivedOf,
  closedByOther,
  isArchived,
  keepPrs,
  mergedPrs,
  recordedPr,
  versionOf,
  writeQueueFile,
} from './queue-store.mjs';
import {
  CAPACITY_USAGE,
  FINISHED,
  LOCK_WAIT_MS,
  applySet,
  applySetBatch,
  expediteLabel,
  expeditedFirst,
  heldPark,
  holdForCapacity,
  holdUntilRelease,
  layOrder,
  newPark,
  parkArgs,
  releaseCapacity,
  toExpedited,
  toFront,
  unfinished,
} from './queue-writer.mjs';
import { prNames } from './recoveries.mjs';
import {
  REMOTE_GIT_MS,
  execGit,
} from './remote-git.mjs';
import {
  appendOnlyFrom,
  sharedFiles,
} from './scope-report.mjs';
import {
  ownedIds,
  spineMerger,
} from './spine-check.mjs';
import { shownOf } from './standing.mjs';
import {
  logMarkersOf,
  recordSessionStop,
} from './stop-row.mjs';
import {
  closeTicket,
  stuckEvent,
} from './stuck-time.mjs';
import {
  append as ledgerAppend,
  isSha,
} from './ticket-ledger.mjs';
import {
  heldBehind,
  wakePromoted,
  wakeUnblocked,
} from './unblock-wake.mjs';
import {
  carryWriter,
  endProcs,
  lastWriterHeld,
  processRows,
  targetPids,
  workerProcs,
  writerHeld,
} from './worker-stop.mjs';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import {
  dirname,
  join,
  resolve,
} from 'node:path';

crashShowsPerson((e) => console.error(`queue: ${e?.message ?? e}`));

// The batch's base branch (see batchBase() in desk-env.mjs). Empty or `none` clears it. It must be a
// real branch on origin, never the config's default (that is no override) and never a production
// branch: a batch merges into its base, and production only ever takes promotion PRs.
function setBase(q, v) {
  if (!v || /^none$/i.test(v)) { delete q.base; return; }
  if (!BRANCH_NAME.test(v) || v.includes('..') || v.endsWith('.lock')) throw new Error(`base: "${v}" is not a valid branch name`);
  if (PRODUCTION_BRANCH.test(v)) throw new Error(`base: refusing "${v}" — a batch never merges into a production branch`);
  const def = configValue('default-branch');
  if (def && v === def) { delete q.base; return; }
  let found = '';
  try { found = execFileSync('git', ['-C', repoRoot(), 'ls-remote', '--heads', 'origin', `refs/heads/${v}`], { encoding: 'utf8' }).trim(); }
  catch (e) { throw new Error(`base: could not ask origin for ${v} (${e.message.split('\n')[0]})`); }
  if (!found) throw new Error(`base: ${v} does not exist on origin — push it first`);
  q.base = v;
}

// clears-when --check "<condition>": whether a pass reads it (clears-when.mjs runCheck, which a worker
// runs as clears-when.mjs --check). Reads no queue. Exit 0 naming what it reads as, or 1 listing the forms.
if (process.argv[2] === 'clears-when' && process.argv[3] === '--check') await runCheck(process.argv.slice(4));
const hereRepo = () => { try { return ghRepo(); } catch { return null; } };

// requeue's --fresh, taken out of argv first, before the batch routing below and the reads before the lock,
// so they see the ticket wherever --fresh was put.
const freshAt = process.argv[2] === 'requeue' ? process.argv.indexOf('--fresh', 3) : -1;
const requeueFresh = freshAt >= 0 && process.argv.splice(freshAt, 1).length === 1;

// A command about one ticket already in a batch acts on the batch holding it (useTicketBatch). add and
// admit put a ticket in this batch, so they are not looked up.
const TICKET_CMDS = ['hold', 'release', 'set', 'local', 'park', 'clears-when', 'gate-yes', 'requeue', 'handback', 'step-done', 'follow-ran', 'approve', 'reject', 'front', 'move', 'merged', 'drop', 'drop-worktree', 'get', 'transfer', 'stop', 'finish', 'withdraw'];
{
  const [, , c, ...a] = process.argv;
  const at = a.indexOf('--claimed-by');
  if (TICKET_CMDS.includes(c)) useTicketBatch(a.filter((_, i) => at < 0 || (i !== at && i !== at + 1))[0]);
}
const QUEUE = queueFile();
// queue.mjs hold <TICKET> --until "<condition>" --reason "<why>": hold a triaged ticket on purpose
// until a condition the pass reads is met (hold-until.mjs), when the pass releases it by itself
// (pass/parks.mjs decideUntilHolds). Nobody is asked: desk-q shows it waiting, `held: <reason>`. A ticket
// already held this way is held again on the new condition and reason. A repo with no batch folder here
// would never be counted, so it is refused.
const HOLD_UNTIL_USAGE = `queue.mjs hold <TICKET> --until "<condition>" --reason "<why>", the condition ${UNTIL_FORMS}, or on a PR you put back to draft, ${MERGED_FORM}`;
// The same command on a done ticket whose PR the person put back to draft, the condition `<owner/name>#<n>
// merged`: the hold is kept on the ticket (draft-hold.mjs `draft_hold`), and each pass reads that PR.
function holdDraft(q, key, ref, reason) {
  const t = ticket(q, key), here = hereRepo(), n = prStatusOf(t)?.pr;
  const nothing = 'Nothing was changed';
  if (!heldDraft(t)) throw new Error(`hold --until "${refOf(ref)} merged" holds only a PR you put back to draft, and ${key} has ${n == null ? 'no PR a pass has read' : `PR #${n}, which the last pass did not read as one`}: put it back to draft (gh pr ready <n> --undo), and hold it once a pass has read it. ${nothing}`);
  const repo = [here, ...configuredRepos(undefined, { tolerant: true }).map((r) => r.ghRepo)].find((x) => x && sameRepo(x, ref.repo));
  if (!repo) throw new Error(`hold --until: ${ref.repo} has no desk config on this computer, so no pass could be sure to read its PRs: name a PR of a configured repo. ${nothing}`);
  const to = { repo, n: ref.n };
  if (holdLoops(q.tickets, key, to, here)) throw new Error(`hold --until: ${refOf(to)} is ${key}'s own PR, or is held until it merges, so neither would ever be released. ${nothing}`);
  t.draft_hold = { pr: n, ...to, reason, at: new Date().toISOString() };
  t.updated_at = t.draft_hold.at;
  save(q);
  console.log(`${key}: PR #${n} held in draft until ${refOf(to)} merges: ${reason}. ${permissionOrUnset('standing-undraft') === 'yes' ? 'The next pass after that takes it on, and it leaves draft once its checks and review allow' : 'It then comes back to you to undraft, as config §3 standing-undraft is not yes'}. To end the hold sooner, undraft the PR, or queue.mjs set ${key} draft_hold=null puts it back on your list`);
}
function holdUntil(q, args) {
  const flag = (f) => { const i = args.indexOf(f); return i >= 0 ? String(args[i + 1] ?? '').trim() : ''; };
  const rest = args.filter((a, i) => !['--until', '--reason'].includes(a) && !['--until', '--reason'].includes(args[i - 1]));
  const [key] = rest, until = flag('--until'), reason = flag('--reason').replace(/\s+/g, ' ');
  if (!key || rest.length !== 1 || !until || !reason) throw new Error(`usage: ${HOLD_UNTIL_USAGE}`);
  const merged = parseMerged(until);
  if (merged) { holdDraft(q, key, merged, reason); return; }
  const p = parseUntil(until);
  if (!p.ok) throw new Error(`hold --until: ${p.why}. Nothing was changed`);
  if (p.cond.kind === 'repair-pr') throw new Error(`hold --until: only a pass holds a ticket on "${until}": give ${UNTIL_FORMS}. Nothing was changed`);
  const repoDir = p.cond.kind === 'running' ? join(deskHome(), 'repos', p.cond.slug) : null;
  if (repoDir && !existsSync(repoDir)) throw new Error(`hold --until: ${p.cond.repo} has never run a batch on this computer (no ${repoDir}), so its running tickets could not be counted. Nothing was changed`);
  const t = ticket(q, key);
  const again = isHeld(t) && t.park?.kind === 'until';
  if (t.state === 'queued') throw new Error(`${key} has not been triaged: triage it and \`queue.mjs admit\` it before holding it`);
  if (['running', 'done', 'failed'].includes(t.state)) throw new Error(`${key} is ${t.state}: too late to hold it`);
  if (t.state !== 'triaged' && !again) throw new Error(`${key} is parked (${t.park?.question ?? '?'}): a hold on a condition would start it once that is met, before what parks it is settled. Nothing was changed`);
  t.state = 'parked';
  t.park = newPark(`${UNTIL_PREFIX}${reason} — starts by itself once ${describeUntil(p.cond)}`, undefined, 'until');
  t.held_until = until;
  t.held_reason = reason;
  // A label a date hold left behind would read this hold as that date hold (batch-state.mjs dateHeld).
  t.held_label = null;
  t.updated_at = new Date().toISOString();
  save(q);
  console.log(`${key} held: ${reason}; it starts by itself once ${describeUntil(p.cond)}, and needs nobody`);
}
// A ticket's levers pin as it enters the queue (levers-auto.mjs), saying why when its repo could not
// be assigned trial arms. `runs` is where it will run (dealtTo), at a Worker location with a local share.
const admissionPin = (key, size, runs = null) => {
  const { pin, warning } = assignPin(key, { size, runs });
  if (warning) console.error(warning);
  return pin;
};
// The placement options of ticket `key` of queue `q` at Worker location `location`, but the effort lever:
// its part in a feature batch, §3b "Cloud environment", whether the installed CLI can name that
// environment (cliNamesEnvironment, read only where the row names an id) and the local share of a
// `cloud local=<n>%` row.
function placeOpts(q, key, location) {
  const cloud = location === 'cloud';
  const env = cloud ? cloudEnvironment() : null;
  return { feature: featureRole(q.feature === true ? { spine: q.spine, owners: q.owners } : null, key),
    env, cli: env?.id ? cliNamesEnvironment() : null, designFetch: designFetchSetting(location), share: cloud ? workerLocalShare() : 0, key };
}
// Where a ticket runs as its lever draw reads it, from its triage record `r` and placeOpts `opts`, at a
// `cloud local=<n>%` Worker location: 'local' where placement keeps it here, its own reasons or the
// share, else 'cloud'. The effort lever is left out, as only a ticket running here can draw it. null
// at any other Worker location, where the draw reads the row; one with no record draws as 'cloud'.
function dealtTo(r, location, opts) {
  if (!opts.share) return null;
  if (!r) return 'cloud';
  return placement(r, location, opts).where;
}
// dealtTo for a ticket only added, from its triage record where it has a readable one. A row that does
// not parse is left to admission to refuse: the draw reads it as 'cloud', so it draws nothing local.
function recordedDeal(q, key) {
  const file = join(stateDir(), 'triage', `${key}.json`);
  try {
    const location = workerLocation();
    return dealtTo(existsSync(file) ? readTriage(stateDir(), key) : null, location, placeOpts(q, key, location));
  } catch { return 'cloud'; }
}

// The starting concurrency is config §3b "Autopilot worker concurrency" (`<default> / <cap>`); the
// orchestrator's ladder changes it per pass with set-batch, and pass.mjs never exceeds the cap. A
// count the user set carries `concurrency_by=user` (set-batch keeps their number as concurrency_user).
// Version 0: its first save writes version 1 (queue-store.mjs).
const empty = () => ({ version: 0, batch: null, concurrency: concurrencyLimits().def, tickets: {} });

function load() {
  if (!existsSync(QUEUE)) return empty();
  // A torn or hand-mangled queue must never read as "no tickets" — that would
  // silently re-spawn work that is already running.
  return readQueue(QUEUE);
}

// A command that changes the queue holds this lock from its read to its save: two read-change-writes
// that overlap would otherwise each save their own copy, and the first one's change is lost with no
// error. A directory, because creating one is atomic, with the holder's pid inside. Reads take no
// lock: save() renames atomically, so a reader always sees one whole version. transfer also holds the
// other batch's queue lock, taken the same way; save() releases every lock held.
const LOCK = `${QUEUE}.lock`;
// A positive number of milliseconds from env `name`, else `def`: anything else would turn a wait into
// forever or nothing.
const msEnv = (name, def) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : def);
// The wait is LOCK_WAIT_MS (queue-writer.mjs). The lock itself, its stale clearing and its release on exit are dir-lock.mjs's.
function lock(dir = LOCK) {
  takeDirLock(dir, { waitMs: LOCK_WAIT_MS, timeout: (pid) => new Error(`the queue is locked by pid ${pid ?? '? (no pid written yet)'}, which has held it past the ${LOCK_WAIT_MS / 1000}s wait: nothing was changed. Run this again once that process finishes; if it is stuck, stop it and the next write clears its lock (${dir})`) });
}

// Every command saves at most once, so the lock goes with the save: approve's gh call after it, or
// reject's briefing write, never keeps another writer waiting. Each save is one version higher than
// the queue it read (queue-store.mjs), and the ticket ledger names this command as its writer, or the
// process it runs for (queue-ledger.mjs LEDGER_BY_ENV: the pass).
const writeQueue = (file, q) => writeQueueFile(file, q, { by: process.env[LEDGER_BY_ENV] || `queue.mjs ${cmd}` });
function save(q) {
  writeQueue(QUEUE, q);
  unlock();
}

// A live ticket, to change. An archived one is done with its PR merged or closed: nothing about it
// changes, and admitting it again starts it over.
function ticket(q, key) {
  if (isArchived(q, key)) throw new Error(`${key} is done and archived (its PR merged or closed), so there is nothing of it to change: admit it again to start it over`);
  const t = Object.hasOwn(q.tickets, key) ? q.tickets[key] : null;
  if (!t) throw new Error(`no such ticket in the queue: ${key}`);
  return t;
}
// A ticket to read, live or archived.
function found(q, key) {
  const t = q.tickets[key];
  if (!t) throw new Error(`no such ticket in the queue: ${key}`);
  return t;
}

// A running worker as it is now, read from its log rather than the queue, which a pass updates only
// when it runs: its last stage marker since this spawn (harvest.mjs logStage, as desk-q's table reads
// it) and when the log last grew (its heartbeat). A worker spawned and silent since has the log and no
// stage; one with no log has not started.
//   -> { log, stage, said_at, heartbeat_at } (each null where there is none)
function liveOf(t) {
  const log = join(stateDir(), 'logs', `${t.key}.log`);
  let st;
  try { st = statSync(log); } catch { return { log: null, stage: null, said_at: null, heartbeat_at: null }; }
  const s = logStage(log);
  return { log, stage: s?.stage ?? null, said_at: s?.at ? new Date(s.at).toISOString() : null, heartbeat_at: new Date(st.mtimeMs).toISOString() };
}

// Is another orchestrator (a second batch) live right now? Its per-batch notes must survive our init.
// The pass lock only covers the seconds a pass runs, so also read the heartbeats pass.mjs writes per
// queue file: one for a different queue, fresher than 15 minutes (LIVE_MS), is a live batch between passes.
function liveOrchestrator() {
  const pid = fileHolder(join(stateDir(), 'orchestrator.lock'));
  if (pid && pid !== process.pid) return `pid ${pid}`;
  try {
    const dir = join(stateDir(), 'orchestrators');
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      const hb = JSON.parse(readFileSync(join(dir, f), 'utf8'));
      if (hb.queue !== QUEUE && Date.now() - Date.parse(hb.at) < LIVE_MS) return `batch ${hb.batch ?? '?'} on ${hb.queue}, last pass ${hb.at}`;
    }
  } catch { /* advisory */ }
  return null;
}

// Lay `order` (every unfinished key, in their new order) over the unfinished slots.
function reorder(q, order) {
  const next = order[Symbol.iterator]();
  const keys = Object.keys(q.tickets).map((k) => (FINISHED.includes(q.tickets[k].state) ? k : next.next().value));
  q.tickets = Object.setPrototypeOf(Object.fromEntries(keys.map((k) => [k, q.tickets[k]])), Object.getPrototypeOf(q.tickets));
}

// A triaged ticket with triage questions open is never spawned (pass.mjs and borrow.mjs skip it), so
// every place that shows it as ready says why it is not: the table's row, front, and through front the
// merge driver's release line. The wording matches the pass report's BLOCKED ON ANSWERS.
const questionsOpen = (t) => t.open_questions ?? 0;
const answerWith = (t) => `answer with answer.mjs ${t.key} "<answer>"`;

// Send a ticket back for another worker: every field a requeue needs, not one of them left to a hand
// edit that fails silently. The last round's log, park record and mailbox move aside to one
// `.round<n>`, so pass.mjs neither refuses it as finished nor reports an old question as the new
// worker's. The branch is kept: the merge driver finds the ticket's PR by it.
// A ticket the archive check left in a finished feature batch (leftPark) runs there never again: the
// person moves it to the standing batch or drops it, whatever park it carried before.
function refuseLeft(t, key, what) {
  if (!leftPark(t)) return;
  const name = String(t.park.question).slice(LEFT_PREFIX.length).split(/\s/)[0];
  throw new Error(`${key} was left in finished batch ${name} (${t.park.question}), so it is not ${what} there: move it (node queue.mjs --batch ${name} transfer ${key} standing) or drop it`);
}

// Whether running ticket `t` is paused at a usage limit with no worker left: a session recorded, no live
// recorded pid, and no process running that session (sessionProcs). A ps that cannot be read is never
// taken as the worker being gone.
function pausedGone(t) {
  if (!pausedOnLimit(t)) return false;
  if (t.pid != null && alive(Number(t.pid))) return false;
  return sessionProcs(t.session_id) === 0;
}
// Whether triaged ticket `t` is a worker that exited at a usage limit, waiting to resume its own session
// (resume=usage) once that limit lifted: its worktree may hold work its session never committed.
const waitingUsageResume = (t) => t.state === 'triaged' && t.resume === 'usage' && !!t.session_id && !runsInCloud(t);
// Refuses to send an interrupted session's branch to a new worker while something of that session may
// still write to it (worker-stop.mjs writerHeld). One the pass parked or recorded done after it was
// killed is interrupted too, as is a running one whose park only its log holds yet (exitedPark); only a
// session that exited by itself on its park or its PR is not. Any other running ticket is requeue's to refuse.
// One the ticket no longer names (queue.mjs stop, a start that failed) is read from its pid file.
function refuseHeldWriter(t, key) {
  if (runsInCloud(t) || (t.state === 'running' && !t.session_id)) return;
  const workers = join(stateDir(), 'workers');
  const paused = t.state === 'running' && pausedGone(t);
  const onPark = t.state === 'running' && !paused && exitedPark?.key === key && exitedPark.session === t.session_id && !!exitedPark.park;
  if (t.state === 'running' && !paused && !onPark) return;
  const bootMs = bootTime(process.env.DESK_BOOT_TIME, Date.now(), uptime());
  const finished = onPark || (['parked', 'done'].includes(t.state) && !t.resume);
  const held = (t.session_id && !finished ? writerHeld(t.session_id, { pidFile: join(workers, `${key}.pid`), bootMs }) : null)
    ?? lastWriterHeld(workers, key, t.session_id, { bootMs });
  if (held) throw new Error(`${key}'s last session is not known to have ended: ${held}. End what is left of it, then requeue it again. Nothing was changed`);
}
// What a paused worker's worktree keeps when requeue sends it to a fresh session: committed, as stop
// commits it; but an unfinished fix try's is left as it is, so the try spawns over its interrupted
// worker's changes at the head that worker left (pass.mjs busyWorktree), where a commit of them would
// read as work no worker of it made and hold the try. The pass records the head a worker left
// (worker_head) when it finds it exited; one this requeue ended live (endedLive) may have committed
// since, so its head is recorded here. A worker that had already exited keeps the pass's record: a
// commit made since is not its.
function keepPaused(t, key, why) {
  const wt = t.worktree ?? join(worktreesDir(), key);
  if (!(t.fix && !t.fix.finished)) return commitStopped(wt, key, t.branch, why);
  const head = endedLive?.key === key && endedLive.session === t.session_id ? workerHeadRecord(wt, t.worker_head) : null;
  if (head) t.worker_head = head;
  return { nothing: 'left uncommitted for its fix try, which spawns over them' };
}
// Ends worker processes `target` of ticket `key` for `cmd` (stop, requeue): the stop recorded first, so
// the memory watch never reads the exit 137 its SIGKILL leaves in the worker's log as an OOM kill
// (desk-env.mjs harmStep); a record that cannot be written stops nothing. -> endProcs's result; throws
// when a process outlives SIGKILL.
function endWorker(key, target, cmd) {
  const pids = targetPids(target, processRows());
  try { recordStop(stateDir(), { key, at: Date.now(), pids }); } catch (e) { console.error(`queue.mjs ${cmd} ${key}: the stop could not be recorded for the memory watch (${e.message}), so it may read the ended worker as killed for memory and hold spawns for 10m`); }
  const ended = endProcs(target, { graceMs: STOP_GRACE_MS });
  if (ended.left.length) throw new Error(`${key}'s worker did not end: pid ${ended.left.join(', ')} still alive after SIGTERM and SIGKILL. Nothing in the queue was changed`);
  return ended;
}
// The pass lock, held until this process exits (after the save), so no pass starts meanwhile and
// resumes the old session over a requeue that sends it to a new worker. Never waited for under the
// queue lock, which a pass may be waiting on: a pass running now refuses it. One that ran this requeue
// itself (or this process, taking it earlier) holds it. -> true when held.
function holdPassLock(key) {
  const holder = tryLockFile(join(stateDir(), 'orchestrator.lock'), { by: `queue.mjs requeue ${key}` });
  return holder === true || holder === process.ppid || holder === process.pid;
}
// requeue --end-paused, before the queue lock as stop's ending is: a running ticket paused at a usage
// limit whose session still has a process has that process ended (endWorker), so the requeue below finds
// its worker gone, commits its worktree and sends it to a fresh session. pass.mjs runs it to move a
// worker off the login new sessions start on. The pass lock is taken before the ticket is read, so no
// pass resumes the session between the read and the signal. Anything else is left to the requeue's own
// checks.
function endPaused(key) {
  const first = readQueue(QUEUE).tickets?.[key];
  if (!first || !pausedOnLimit(first) || pausedGone(first)) return;
  if (!holdPassLock(key)) throw new Error(`${key} is paused at a usage limit, but a pass is running now and may resume it: requeue it again once the pass has finished. Nothing was changed`);
  const t = readQueue(QUEUE).tickets?.[key];
  if (!t || !pausedOnLimit(t) || t.session_id !== first.session_id) return;
  let target;
  try { target = workerProcs(t.session_id, processRows()); } catch (e) { throw new Error(`${key}'s worker processes could not be read (${e.message}), so nothing was ended. Nothing was changed`); }
  if (!target.groups.length && !target.pids.length) return;
  endWorker(key, target, 'requeue');
  endedLive = { key, session: t.session_id };
}
// The paused worker endPaused ended live this run, as { key, session }, or null.
let endedLive = null;

// A ticket still recorded running whose worker has exited on a park, before a pass harvested it:
// { question, since, stage, markers, notes } from its log (its DESK_FINDING lines among the markers), or null. Its worker is gone when a recorded
// pid is dead and the agent registry, read across every login, lacks its session; a registry that
// cannot be read, or a ticket with neither, is never taken as gone. Its park is the last ending marker
// the worker said after the log's last `desk_spawn` line, so a park an earlier session answered is not
// it; a log with no such line is never read as one. Its calls, notes and link requests are read from
// the whole log, as the pass reads them: a session resumed after a kill or a usage limit appends to
// the same log, and nothing harvested what it printed before. A log that asked for issue links, or a
// pass running now (its lock unreadable included), is left to the pass, which makes the links and
// would otherwise park it again behind this requeue.
function exitedOnPark(t) {
  if (t.pid == null && !t.session_id) return null;
  if (t.pid != null && alive(Number(t.pid))) return null;
  if (t.session_id) {
    const reg = readRegistry();
    if (!reg.ok || reg.live.some((a) => a.sessionId === t.session_id)) return null;
  }
  const log = join(stateDir(), 'logs', `${t.key}.log`);
  const stamp = fingerprintOf(log);
  let text;
  try { text = readFileSync(log, 'utf8'); } catch { return null; }
  const lines = text.split('\n');
  const spawned = lines.findLastIndex((l) => l.startsWith('{"type":"desk_spawn"'));
  if (spawned < 0) return null;
  const round = lines.slice(spawned + 1).join('\n');
  const end = lastEnding(round);
  const markers = workerMarkers(text);
  if (end?.[0] !== 'AUTOPILOT_PARK' || !end[1].trim() || markers.some(([k]) => k === 'AUTOPILOT_LINK')) return null;
  if (passRunning()) return null;
  const notes = markers.filter(([k, v]) => k === 'AUTOPILOT_NOTE' && v.trim()).map(([, v]) => noteLine(t.key, v));
  return { question: end[1].trim(), since: statSync(log).mtime.toISOString(), stage: lastStage(round)?.stage ?? t.stage ?? null, markers, notes, log, logStamp: stamp, text };
}

// Whether running ticket `t`'s start never came up (never-started.mjs). Read before the queue lock, as
// exitedOnPark is; the pass lock is the requeue's to take, and it refuses where it cannot.
const neverCameUp = (t) => startNeverCame(t, { stateDir: stateDir(), locked: true,
  liveSids: () => { const reg = readRegistry(); return reg.ok ? new Set(reg.live.map((a) => a.sessionId)) : null; } });

function passRunning() {
  const passLock = join(stateDir(), 'orchestrator.lock');
  if (!existsSync(passLock)) return false;
  try { JSON.parse(readFileSync(passLock, 'utf8')); } catch { return true; }
  const pid = fileHolder(passLock);
  return pid !== null && pid !== process.ppid;
}

// Read before the queue lock (the registry read can outlast another writer's wait for it), for the
// ticket `requeue` names on the command line, as { key, session, park }.
let exitedPark = null;
// Read alongside it: whether that ticket's start never came up (neverCameUp), as { key, session, never }.
let unstarted = null;
// Read before the queue lock too, for the ticket `handback` or a requeue names: { key, worktree, branch, recordedPr,
// pr, fetchError }, its own open PR (handoff.mjs openPrOf), whether its head could be fetched, and the
// queue fields that chose it, checked again under the lock.
let prePr = null;
// Read there as well, for a `handback` of a ticket done on an open PR: { pr, body, … }, that PR and the gap
// places of the review at its head (gap-places.mjs gapPlacesAt), or null with §3b "Review: gap place lists" off.
let preReview = null;
// The kept PR reads of the pass that started this command (batches.mjs readAsPass), or null for any other.
let asPass = null;
// Read before the queue lock as well, for `finish`: the PR it names, as GitHub shows it, or { error }.
let finishPr = null;

// finish <TICKET> --pr <n>: the orchestrator finished a parked ticket's last step itself (recovery's
// "a single remaining step" row), so the ticket is recorded done on its PR as the pass records one whose
// draft PR it opened: state done, the park cleared, result.pr and a summary, draft_pr while it is a draft.
// Refused unless the ticket is parked and the PR is open or merged, from this repo, on the ticket's
// branch, into the batch's base: the merge driver merges by that branch. A hold, a spine or epic plan
// park (the person's approval, never a step to finish), a park an interactive session claimed, and a
// feature spine or a child owning criteria (whose specs the pass checks only as it records it done,
// pass.mjs recordDone) are refused too.
function finish(q, key, n, pr) {
  const t = ticket(q, key);
  if (t.state === 'running') throw new Error(`${key} has a live worker (it is running), so its park is not finished yet: let it end, or stop it (queue.mjs stop ${key}): nothing recorded`);
  if (t.state !== 'parked') throw new Error(`${key} is ${t.state ?? 'in no state'}, not parked: finish records done only a parked ticket whose last step you finished`);
  if (isHeld(t)) throw new Error(`${key} is held (${t.park?.question}), not parked on a step of its own: nothing recorded`);
  if (spinePark(t) || planPark(t)) throw new Error(`${key} waits on an answer (${t.park.question}), not on a step to finish, so only that answer moves it on: nothing recorded`);
  if (t.park?.claim?.session) throw new Error(`${key} is claimed by interactive session ${t.park.claim.session}, which is working it: leave it to that session: nothing recorded`);
  if (isSpineOf(q, t) || ownsSpecsOf(q, t)) throw new Error(`${key} is ${isSpineOf(q, t) ? "its feature batch's spine" : 'a feature child that owns criteria'}, whose specs the pass checks when it records it done: requeue it to finish (queue.mjs requeue ${key}): nothing recorded`);
  refuseLeft(t, key, 'recorded done');
  if (pr.error) throw new Error(`gh could not read PR #${n} on ${hereRepo() ?? 'this repo'} (${pr.error})`);
  if (pr.isCrossRepository) throw new Error(`PR #${n} is from a fork, not this repo: nothing recorded`);
  if (!['OPEN', 'MERGED'].includes(pr.state)) throw new Error(`PR #${n} is ${String(pr.state).toLowerCase()}, not open or merged: nothing recorded`);
  if (t.branch && pr.headRefName !== t.branch) throw new Error(`PR #${n} is from ${pr.headRefName}, not ${key}'s branch ${t.branch}: nothing recorded`);
  const base = baseOf(q);
  if (pr.baseRefName !== base) throw new Error(`PR #${n} is into ${pr.baseRefName}, not this batch's base ${base}: nothing recorded`);
  const was = cutText(String(t.park?.question ?? '').split('\n')[0], 120);
  applySet(t, [...doneOnPr(n, { draft: pr.isDraft, summary: `PR #${n}: its last step finished by the orchestrator, after the worker parked${was ? ` (${was})` : ''}` }),
    ...(t.branch ? [] : [`branch=${pr.headRefName}`])]);
  save(q);
  return `${key} recorded done on PR #${n} (${pr.isDraft ? 'a draft' : pr.state.toLowerCase()}, ${pr.headRefName} into ${base}): no longer parked`;
}

// withdraw <TICKET> "<why>": a fix try the pass queued (its `fix`, the ticket triaged for it) that no
// worker has started, taken back, because what it was for is settled outside a worker (a gap the
// orchestrating session closed, say). The ticket goes back to done on its PR and `fix` is cleared. The
// try stays in `fix_tries`, marked `withdrawn` with why, so it counts against none of the PR's tries
// (fix-tries.mjs ownCount); a withdrawn review try also holds its head (withdrawnAt), so no review try
// is drafted there again until a push, a clean review or the person's fix moves it. Refused for a running worker (stop it first), for
// a ticket with no queued fix try, and while a pass runs, which may be spawning it.
function withdraw(q, key, why) {
  const t = ticket(q, key);
  if (t.state === 'running') throw new Error(`${key} is running: its fix try has started. Stop it (queue.mjs stop ${key}) if it is no longer wanted: nothing withdrawn`);
  if (t.state !== 'triaged' || !t.fix || t.fix.finished) throw new Error(`${key} is ${t.state ?? 'in no state'}${t.fix ? '' : ' with no fix try'}, so no queued fix try is there to withdraw: nothing withdrawn`);
  const pr = t.fix.pr ?? t.result?.pr ?? null;
  if (pr == null) throw new Error(`${key}'s fix try names no PR to go back to: nothing withdrawn`);
  // A pass under way may already have picked the try to spawn. Its state=running write refuses a
  // ticket done since (set --unless state=done), so none starts; this says so before anything is changed.
  if (passRunning()) throw new Error(`a pass is running, and may be spawning ${key}'s fix try: run queue.mjs withdraw ${key} again once it ends (a try it spawns meanwhile is stopped with queue.mjs stop ${key}): nothing withdrawn`);
  const f = t.fix;
  const at = new Date().toISOString();
  const mark = { withdrawn: at, withdrawn_why: why };
  const own = ownEntry(f);
  const tries = t.fix_tries ?? [];
  const kept = tries.some(own) ? tries.map((x) => (own(x) ? { ...x, ...mark } : x))
    : [...tries, { try: f.try ?? null, head: f.head ?? null, kind: f.kind, what: f.what, at: f.at ?? at, ...mark }];
  Object.assign(t, { state: 'done', fix: null, fix_tries: kept, updated_at: at });
  save(q);
  return `${key}: its queued fix try${f.try ? ` ${f.try}` : ''} on PR #${pr} (${f.what ?? f.kind ?? 'fix'}) withdrawn: no worker is spawned for it, it counts against none of the PR's tries${f.kind === 'review' ? `, and no review try is drafted again at its head ${String(f.head ?? '?').slice(0, 12)}` : ''}: ${why}`;
}

// A requeued ticket whose recorded PR is open on another branch goes back on that branch, so its worker
// is spawned on, and may push, the PR's head: the worktree moves onto it and the queued branch is kept
// as a backup ref, unless that branch holds commits the PR's head lacks. The PR was read and fetched
// before the queue lock (prePr). Returns the clause the requeue line adds.
function repointRequeued(t, key) {
  const pre = prePr?.key === key ? prePr : null;
  if (!pre?.pr?.recorded) return '';
  if (pre.worktree !== t.worktree || pre.branch !== t.branch || pre.recordedPr !== ownPr(t)) {
    return `; its worktree, branch or recorded PR changed while its PR #${pre.pr.number} was being read, so its branch ${t.branch} was left as it was`;
  }
  const moved = repointToPr({ worktree: t.worktree, branch: t.branch, pr: pre.pr, fetchError: pre.fetchError });
  if (moved?.why) return `; left on its branch ${t.branch}: ${moved.why}`;
  if (!moved?.branch) return '';
  const was = t.branch;
  t.branch = moved.branch;
  return `; its branch ${was} re-pointed to its open PR #${pre.pr.number}'s ${moved.branch}${moved.backup ? `, the old one kept as ${moved.backup}` : ''}`;
}

// A ticket requeued after its PR merged keeps that PR as merged_pr from the requeue on, as its spawn does
// (keepPrs, queue-store.mjs; pass.mjs keepMergedPr folds it in again by repo), so the merge driver holds
// what waits on it until its next PR merges whatever happens before a worker spawns: a park, a failed spawn.
const keepRequeuedPr = (t) => {
  const kept = keepPrs(t);
  return kept ? { merged_pr: kept } : {};
};

// Which of `keys`, ticket t's blockers, still hold it: one in the batch whose current work has not merged,
// as the merge driver reads it (batch-state.mjs mergedCurrent), or one in no batch that its held_outside names.
const unmergedBlockers = (q, t, keys) => {
  const outside = String(t.held_outside ?? '').split('|');
  return keys.filter((p) => (q.tickets[p] ? !mergedCurrent(q.tickets, p) : outside.includes(p)));
};

// The blockers a hold until release kept (`by`, `outside` those in no batch) that still hold its ticket in
// `q` as it is released. One dropped from the batch since still does: the pass asks about its link.
const stillBehind = (q) => (by, outside) => ({ by: by.filter((p) => !mergedCurrent(q.tickets, p)), outside: outside.filter((p) => !q.tickets[p]) });

// `release <KEY>` on ticket t held behind blockers (a dependency hold, park kind hold): released once every
// blocker has merged its current work, as merge-driver.sh release_chain releases it, back to triaged at
// the front of the spawn order. A requeue refuses a held ticket and names release, so this is the one
// command that ends such a hold by hand. One still behind an unmerged blocker, or a blocker in no batch
// (held_outside, which pass.mjs lifts once it is Done on the base), is refused naming them; so is any
// other park, which release has no business ending. -> the words saying so.
function releaseMergedHold(q, t, now = new Date().toISOString()) {
  const blockers = blockersOf(t);
  if (!isHeld(t) || parkKind(t) !== 'hold' || !blockers.length) {
    throw new Error(`${t.key} is not held for capacity, nor held behind blockers (state ${t.state}${t.park?.kind ? `, park kind ${t.park.kind}` : ''}), so there is nothing to release. Nothing written`);
  }
  const outside = String(t.held_outside ?? '').split('|').filter((p) => p && !blockers.includes(p));
  const pending = [...unmergedBlockers(q, t, blockers), ...outside];
  if (pending.length) {
    throw new Error(`${t.key} is held behind ${pending.join(', ')}, which ${pending.length === 1 ? 'has' : 'have'} not merged${outside.length ? ` (${outside.join(', ')} in no batch: pass.mjs lifts ${outside.length === 1 ? 'it' : 'them'} once Done on the base)` : ''}: it is released once ${pending.length === 1 ? 'it merges' : 'they merge'}. Nothing written`);
  }
  Object.assign(t, { state: 'triaged', park: null, held_by: null, freed_from: null, ...(t.held_outside ? { held_outside: null } : {}), updated_at: now });
  return `${t.key} released: every blocker merged (${blockers.join(', ')}), so it is triaged again and ${toFront(q, t.key)}`;
}

// A done ticket's PR that is still open, as the pass last read it (pr_status.state is GitHub's OPEN,
// CLOSED or MERGED; a PR never read counts as open): its number, else null. Its PR is result.pr, else
// draft_pr, even after an earlier PR of its merged (merged_at stays set through a rework, so ownPr would
// drop the new one): only a PR of this repo the ticket kept as merged (merged_pr), or result.pr where
// merged_at has no merged_pr beside it (the PR that merged), is not open. A ticket with a fix try queued and not
// finished (needs-you's fix or resume, a pass's recovery: they set `fix`, then requeue) is that try being
// sent, not a restart, so it is null too. So is an adopted PR with no ticket, which no worker takes at
// all: requeue's own refusal says what settles it.
function doneOnOpenPr(t) {
  if (t.state !== 'done' || adoptedTicketless(t) || (t.fix && !t.fix.finished)) return null;
  const pr = [t.result?.pr, t.draft_pr].find((n) => n != null);
  if (pr == null) return null;
  const n = Number(pr);
  // A kept PR with another repo's url (needs-you's elsewhereDone) is that repo's, not this repo's PR of the
  // same number: judged by the url GitHub gave this PR where its status names one, else by this repo, as
  // the pass's own reads judge it (pass.mjs foreign).
  const ownStatus = Number(t.pr_status?.pr) === n ? t.pr_status : null;
  const here = ownStatus?.url ? repoOfPr(ownStatus.url) : hereRepo() ? repoOfPr(`https://github.com/${hereRepo()}/pull/`) : null;
  const kept = mergedPrs(t);
  const keptHere = kept.some((x) => x.pr === n && (!x.url || !here || repoOfPr(x.url) === here));
  if (keptHere || (t.merged_at && !kept.length && Number(t.result?.pr) === n)) return null;
  const st = ownStatus?.state ?? null;
  return st === 'MERGED' || st === 'CLOSED' ? null : n;
}

// What to run instead of restarting a done ticket on open PR #pr (doneOnOpenPr). A PR the pass recorded
// stuck on its review's findings, at the head it is at now (desk-q-model.mjs stuckOf), takes needs-you's
// `fix`: one more review try. Any other open PR is the pass's: it sends a conflict or check fix try itself
// while the PR has tries left, and needs-you lists it once it needs the person.
function openPrRefusal(t, key, pr) {
  const s = stuckAtHead(t, pr);
  const onReview = s && stuckFindings(s.why).length > 0;
  // Review gaps the person settles (a person's call, a measurement) take their answer on the PR.
  const held = gapsOnOpenPr(t);
  const gaps = held ? `PR #${pr} is held on review gaps only a person settles (a person's call or a measurement): ${gapsRoute(key, pr, held, { repo: hereRepo() })}` : null;
  const instead = [gaps, onReview
    ? `PR #${pr} is stuck on its review's findings: for one more review try at them, run needs-you.mjs record <repo> ${key} fix`
    : gaps ? null : `Nothing needs requeueing for PR #${pr}: the next pass sends it its conflict or check fix try itself while it has tries left, and needs-you lists it once it needs a person`].filter(Boolean).join('. ');
  return `${key} is done on PR #${pr}, which is still open: a requeue would restart it from Stage 0 with a new worker, so nothing was requeued. `
    + `${instead}. To send PR #${pr} back for a fix try on what you found: queue.mjs handback ${key} "<what to fix>". Only to start it over from Stage 0: queue.mjs requeue ${key} --fresh`;
}

// A worker moved off its login at a usage limit (requeue --end-paused, pass.mjs move-login): its fresh
// session's handoff built from the stopped session's transcript, read from the old login's projects
// folder (move-handoff.mjs), so it starts at the stage it was in. `wip` is keepPaused's result.
// -> the ticket's login_moved record: { at, from, stage, wip, handoff, why }.
function movedHandoff(t, key, wip) {
  const wt = t.worktree ?? join(worktreesDir(), key);
  const logged = logStage(join(stateDir(), 'logs', `${key}.log`))?.stage ?? t.stage ?? null;
  const from = loginOf(rowLoginDir(stateDir(), t, process.env.CLAUDE_CONFIG_DIR ?? null));
  const rec = { at: new Date().toISOString(), from: from.name, stage: logged == null ? null : String(logged).split('/')[0], wip: wip.sha ?? null, handoff: false, why: null };
  if (t.fix && !t.fix.finished) return { ...rec, why: 'an unfinished fix try, whose next worker takes the same try over' };
  const r = writeMoveHandoff(stateDir(), { key, session: t.session_id, loginDir: from.dir, stage: logged, from: from.name, wip, files: commitFiles(wt, wip.sha) });
  return { ...rec, stage: r.stage ?? rec.stage, handoff: r.ok, why: r.ok ? null : r.why };
}

function requeue(q, key, { handedBack = false, fresh = false, movedOff = false } = {}) {
  const t = ticket(q, key);
  // A done ticket on an open PR requeued restarts from Stage 0 with a new worker, paying for the whole
  // ticket again: what it wants is a fix or review try on that PR. Only --fresh restarts it.
  const openPr = doneOnOpenPr(t);
  if (openPr != null && !fresh) throw new Error(openPrRefusal(t, key, openPr));
  refuseHeldWriter(t, key);
  // Recorded parked as a pass's harvest records it, with the round a fresh spawn may resume and the
  // calls and notes the worker logged, before the requeue moves its log aside.
  let harvested = '';
  let calls = null;
  let p = null;
  let pausedWip = null;
  // The paused session this requeue sends away: its stop row is written once saved, from its log as it
  // was before the round's files move aside.
  let pausedStop = null;
  // What the requeue line says of a running ticket whose start never came up, or ''.
  let neverCame = '';
  if (t.state === 'running') {
    // Read again under the lock: a resume of the same session since appends to the log, and a pass
    // started since would harvest it too.
    p = exitedPark?.key === key && exitedPark.session === (t.session_id ?? null) ? exitedPark.park : null;
    if (p && (fingerprintOf(p.log) !== p.logStamp || passRunning())) p = null;
    if (!p && t.location === 'cloud' && t.cloud && !t.session_id) throw new Error(`${key} is running in a cloud session: queue.mjs stop ${key} first, which records the session abandoned, or it gets a second one`);
    // A worker paused at a usage limit whose process is gone: no pass records how it ended, as it waits to
    // resume on its own login, and stop finds nothing to end. The person sends it to a fresh worker on
    // whichever login the next spawn picks, its worktree committed first as stop commits it.
    if (!p && pausedGone(t)) {
      if (!holdPassLock(key)) throw new Error(`${key} is paused at a usage limit with no worker process, but a pass is running now and may resume it: requeue it again once the pass has finished`);
      pausedWip = keepPaused(t, key, 'its worker, paused at a usage limit, was gone and queue.mjs requeue sent it to a new one');
      let text = '';
      try { text = readFileSync(join(stateDir(), 'logs', `${key}.log`), 'utf8'); } catch { /* no log: no markers */ }
      // Ended here by --end-paused, or gone on its own: a died session reads as killed.
      const ended = endedLive?.key === key && endedLive.session === t.session_id;
      pausedStop = { sid: t.session_id, text, actions: [{ ...(ended ? { type: 'kill', key } : { type: 'requeue', key, killed: true }), cause: 'usage_limit' }] };
    } else if (!p && unstarted?.never && unstarted.key === key && unstarted.session === (t.session_id ?? null)) {
      // A start that never came up (neverCameUp) has no worker to stop. The pass lock keeps a pass from
      // starting it meanwhile; one running now may be, so the requeue waits for it to finish.
      if (!holdPassLock(key)) throw new Error(`${key} is recorded running with no worker that ever started, but a pass is running now and may be starting it: requeue it again once the pass has finished. Nothing was changed`);
      neverCame = `; its start never came up (no pid, no worker output in its log, and no process or registry entry for session ${t.session_id}), so there was no worker to stop`;
    } else if (!p && pausedOnLimit(t)) {
      throw new Error(`${key} is paused at a usage limit, but its worker is still live (a process runs its session ${t.session_id}, or none could be checked): stop it first (queue.mjs stop ${key}), or it gets a second one`);
    } else if (!p) throw new Error(`${key} is running: stop its worker first, or it gets a second one`);
  }
  // One that exited at a usage limit and waits to resume its own session: its worktree committed the
  // same way, as a fresh session takes over from it.
  const resumeWaited = waitingUsageResume(t);
  if (resumeWaited) {
    if (!holdPassLock(key)) throw new Error(`${key} waits to resume its session after a usage limit, but a pass is running now and may resume it: requeue it again once the pass has finished`);
    pausedWip = keepPaused(t, key, 'its worker, which exited at a usage limit, was waiting to resume and queue.mjs requeue sent it to a new one');
  }
  // Read before the round's log moves aside.
  const loginMove = movedOff && pausedWip ? movedHandoff(t, key, pausedWip) : null;
  // The exited session's park, recorded here rather than by a pass: its stop row is written once saved.
  let parkedStop = null;
  if (t.state === 'running' && p) {
    calls = workerCalls(p.markers, { ticket: key, run: t.session_id, repo: ghRepo(), pr: null });
    Object.assign(t, { state: 'parked', park: newPark(p.question, p.since), last_round: { stage: p.stage, question: p.question, at: p.since } });
    parkedStop = { sid: t.session_id, after: { ...t } };
    harvested = `; its worker had exited on a park no pass had recorded yet, kept as prev_park: ${p.question}`
      + `${calls.unreadable.map((u) => `; unreadable ${u.what} (${u.why}), nothing logged: ${u.raw}`).join('')}`;
  }
  // A cloud ticket stopped by queue.mjs stop has no worker or worktree here: a requeue is the person
  // letting it start again with a new session, as needs-you's start does (stopCloud).
  // Pinned local after the stop (location=local, issue-1689), it starts again in a local worker, and
  // unpinned (location=auto) placement at start decides: only stopCloud writes cloud.abandoned_at.
  const cloudStopped = t.cloud?.abandoned_at && stoppedHold(t);
  if (bareHold(t)) throw new Error(`${key} is ${bareHoldText(key)}, rather than requeue it`);
  if (capacityHold(t)) throw new Error(`${key} is ${capacityText(t)}, rather than requeue it`);
  if (isHeld(t) && !cloudStopped) throw new Error(`${key} is held behind ${blockersOf(t).join(', ') || '?'}: release it rather than requeue it`);
  refuseLeft(t, key, 'requeued');
  // pass.mjs spawns any triaged ticket with no open questions and never reads the lane, so this is
  // the one place an untriaged ticket, unanswered triage questions, a triage park (size, a
  // dependency cycle), a lane C, or a lane D parked on its design would slip by. A worker's own park never has open questions:
  // it spawned only once they reached 0.
  if (t.state === 'queued') throw new Error(`${key} has not been triaged: triage it and \`queue.mjs admit\` it`);
  // One whose last triage did not finish has no verified record to start on, whoever sends it back: its park
  // goes only with a new admission or plan. A ticket on an open PR of its own started on a triage that
  // finished, and its tries work from that PR, so a later triage's failure holds only a restart: --fresh
  // now, or one sent back so that no worker has run since (running_at, which its requeue cleared and only a
  // start sets), parked or failed meanwhile or not, whose mark (requeued_fresh) this requeue keeps.
  // Said before its open questions, which answering would not free it from.
  const unverified = unfinishedPark(t);
  const restarting = fresh || (!!t.requeued_fresh && t.running_at == null && t.state !== 'done');
  if (unverified || ((restarting ||!onOpenPr(t)) && triageUnfinished(stateDir(), key))) {
    throw new Error(`${key}'s last triage did not finish, so no worker starts on its unverified record: ${unverified
      ? `\`queue.mjs drop ${key}\`, then /desk-admit ${key}, triages it afresh (before the batch starts: run triage.sh ${key} and re-plan with plan-batch.mjs)`
      : `run triage.sh ${key} until it finishes, then requeue it`}. Nothing was requeued`);
  }
  if ((t.open_questions ?? 0) > 0) throw new Error(`${key} has ${t.open_questions} triage question(s) open: answer them first`);
  if (t.state === 'parked' && /^(size |dependency cycle:)/.test(String(t.park?.question ?? ''))) throw new Error(`${key} was parked at triage (${t.park.question}): split it or fix the links, not requeue it`);
  if (personStepPark(t)) throw new Error(`${key} is a person's own step (${t.park.question}): no worker takes it. Once the step is taken, mark it Done and \`queue.mjs drop ${key}\``);
  if (t.state === 'parked' && t.park?.session_step) throw new Error(`${key} waits on a step the person approved that no worker can run (${t.park.session_step.step}): do it in an interactive session, then \`queue.mjs step-done ${key}\` sends it back to a worker`);
  // A lane D ticket handed back (handback) had its session step done by the person, so its design park
  // no longer keeps it from a worker. A lane C one is moved to lane B first.
  if (!handedBack && t.lane === 'D' && needsSession(t)) throw new Error(`${key} was parked at triage on its design (${t.park.question}): once its canvas is saved on the base, run triage.sh --force ${key} and re-plan (plan-batch.mjs)`);
  // An adopted PR (queue.mjs adopt) with no ticket has none for a worker: what holds it is the PR's own.
  // One adopted with its ticket (--filed, or a ticket key) takes fix and review tries on its PR's branch
  // like any batch PR (desk-env.mjs adoptedTicketless).
  if (adoptedTicketless(t)) throw new Error(`${key} is PR #${t.result?.pr ?? '?'}, adopted with no ticket, so no worker takes it: undraft it, review it or fix its checks on the PR itself, and the merge driver merges it once it is green`);
  // A PR is reviewed once per head: a review-only try at a head with a verdict recorded, or an adopted PR's second there, is refused.
  const reviewRefused = reviewOnlyRefusal(t);
  if (reviewRefused) throw new Error(`${key}'s review-only try is refused: ${reviewRefused}. To send it a worker for other work, queue.mjs set ${key} fix=null first`);
  if (!t.adopted && !['A', 'B', 'D', 'E'].includes(t.lane)) throw new Error(`${key} is lane ${t.lane ?? '?'}, and only lanes A, B and E, and D with its canvas saved, go to a headless worker. Only if the user rules the lane wrong: queue.mjs set ${key} lane=<A, B or E>, then requeue`);
  // A standard-model worker that failed, or was stopped as stalled, comes back one step stronger
  // (config §3b Worker models). A park with a question keeps its model, and so does a ticket whose
  // worker never ran (a failed preflight or spawn): that was not the model falling short.
  const wedged = t.state === 'parked' && /^wedged\b/.test(String(t.park?.question ?? ''));
  const workerFailed = t.state === 'failed' && !t.spawn_failed;
  let bumped = '';
  if (t.model_tier === 'standard' && (wedged || workerFailed)) {
    t.model_tier = 'high';
    t.model_note = `standard → high after a ${wedged ? 'stalled' : 'failed'} worker`;
    bumped = `; its next worker runs on the high model (${t.model_note})`;
  }
  // A spine's approval is for the specs it was given on: a requeued spine needs a fresh one, and its
  // PR, out of draft since, would otherwise be merged by the driver before anyone approved the rework.
  const undrafted = t.approved === true && t.result?.pr != null
    ? `; PR #${t.result.pr} left draft when it was approved: put it back (gh pr ready ${t.result.pr} --repo ${ghRepo()} --undo) before the merge driver merges it`
    : '';
  const moved = rotateRound(key, { answers: true });
  // After the round's files move, which can throw: from here only the queue write can fail, and a requeue
  // run again after it finds the worktree on the PR's branch and records it.
  const repointed = handedBack ? '' : repointRequeued(t, key);
  // A ticket whose sessions handed off starts again at the stage the last handoff named, in its
  // worktree, rather than at Stage 0 (pass.mjs spawnHandoff). `handoff_stage=null` first starts it over.
  // One whose last round parked past that stage resumes that round instead, the handoff kept for a round
  // it cannot resume (pass.mjs spawnHandoff); a handback keeps the Stage 4b it set.
  // A move with a handoff built from its transcript starts at the stage it stopped in, from that handoff.
  const fromStage = loginMove?.handoff ? loginMove.stage : t.handoff_stage ?? null;
  const next = handedBack || loginMove?.handoff || fromStage == null ? null : requeueStage(t);
  const past = next?.from === 'round' ? next.stage : null;
  // The park this requeue clears, and which park in a row it was, so the decider can tell when the
  // next worker parks the same way again (decider.mjs deciderItems). A requeue that clears no park (a
  // fix try, a failed worker) ends the run: the next park is not asking again. So does one that clears
  // a stall: the pass parked it, the worker asked nothing. Its clears-when too, so a worker parking on the
  // same run again is not given that finished run as a timer (pass.mjs clearsWhenOf).
  // A park on the lock (lock-exit-resume, clears-when `lock <class> free`) asked nothing: its worker only
  // left the queue to the resume. It keeps the park before it as it was, so it is no round of its own and
  // the next park is not read as a repeat of it.
  const lockPark = t.state === 'parked' && t.park?.clears_when?.kind === LOCK_KIND;
  const prevPark = lockPark ? (t.prev_park ?? null) : t.state === 'parked' && t.park?.question && !wedged
    ?{ question: String(t.park.question), since: t.park.since ?? null, requeued_at: new Date().toISOString(), round: (t.prev_park?.round ?? 0) + 1, clears_when: t.park.clears_when ?? null }
    : null;
  // A ticket admitted parked on its design kept its blockers in held_by (admit): it goes back behind the
  // ones not yet merged, never straight to a worker. A released hold clears held_by, so nothing else
  // leaves one on a ticket that is not held.
  // Blockers in no batch (held_outside) stay until pass.mjs lifts them.
  const outside = String(t.held_outside ?? '').split('|').filter((p) => p && !q.tickets[p]);
  // A blocker merged once and gone round again since has not merged its current work: it holds this ticket still.
  const pending = unmergedBlockers(q, t, blockersOf(t));
  // Done by another's PR, its merged_at was that PR's merge: sent back for work of its own, it has none
  // yet, or the merge driver and the holds above would read the work as merged.
  const byOther = t.done_by?.pr != null;
  // A fresh session, so a killed worker waiting to resume no longer does.
  Object.assign(t, keepRequeuedPr(t), { prev_park: prevPark, ...(byOther ? { merged_at: null } : {}), state: pending.length ? 'parked' : 'triaged', open_questions: 0, park: pending.length ? heldPark(pending) : null, held_by: pending.join('|') || null, ...(t.held_outside ? { held_outside: outside.join('|') || null } : {}), session_id: null, pid: null, running_at: null, idle_passes: 0, log_bytes: 0, resume: null, resume_why: null, usage_paused: null, login_move: null, failed: null,
    handoff: fromStage ? 'pending' : null,
    ...(loginMove?.handoff ? { handoff_stage: loginMove.stage } : {}),
    // The retry a handoff that already started a session needs to start another (handoff.mjs usedHandoff).
    // A move's or a handback's briefing is a new one.
    ...(loginMove?.handoff || handedBack ? { handoff_used: null, handoff_retry: null }
      : fromStage && t.handoff_used ? { handoff_retry: { at: new Date().toISOString(), why: cutText(String(t.park?.question ?? t.failed?.why ?? 'requeued'), 200) } } : {}),
    // The move off a login at a usage limit this requeue made, or null for any other requeue.
    login_moved: loginMove,
    // Sent to start over (--fresh), kept until its worker runs: the pass records it on no open PR of its own (pass/stuck-prs.mjs).
    requeued_fresh: restarting || null,
    // Done by another's PR no longer, once sent back for work of its own.
    spine_check: null, spec_check: null, approved: null, approved_at: null, approved_relayed_from: null, done_by: null,
    // Nor already fixed, so the tracker close that owed goes with it.
    ...(t.already_fixed ? { already_fixed: null, tracker_done: null } : {}),
    // Its priority holds (pass.mjs, spawn-order.mjs timedPriorityHold) start over, released ones too.
    priority_holds: null,
    // So does a sweep's wait for its files (pass.mjs, spawn-order.mjs timedSweepWait).
    sweep_wait: null,
    // A red-base repair the pass closed as needless is owed its own work again, so what it commits next is pushed.
    ...(t.closed_superseded ? { closed_superseded: null } : {}),
    // A cloud ticket with no PR from its session starts a new one: the old session, abandoned when it was
    // stopped, is on the finished-session list (stopCloud), not this ticket.
    ...(t.location === 'cloud' && t.cloud && t.cloud.pr_at == null && t.result?.pr == null ? { cloud: null } : {}),
    // When it came back: desk-q's no-progress clock counts this ticket from here, not from added_at.
    requeued_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  const placed = toFront(q, key);
  if (calls?.entries.length) appendDecisions(calls.entries, stateDir());
  if (p?.notes.length) appendNotes(p.notes, stateDir());
  if (p) {
    const found = workerFindings(p.markers.filter(([k]) => k === 'DESK_FINDING').map(([, v]) => v), { ticket: key });
    addFindings(found.entries, stateDir());
    // A finding that did not read goes to the batch notes, so it is seen rather than dropped.
    if (found.unreadable.length) appendNotes(found.unreadable.map((u) => noteLine(key, unreadableNote(u))), stateDir());
  }
  save(q);
  // A park made because the computer could not run commands names that, as the pass's does (pass/advance.mjs hostPark).
  if (parkedStop) stopRow(t, parkedStop.sid, p.text, hostFault(p.text) ? [{ type: 'park', key, cause: 'machine' }] : [], parkedStop.after, 'requeue');
  if (pausedStop) stopRow(t, pausedStop.sid, pausedStop.text, pausedStop.actions, t, 'requeue');
  if (pausedWip?.error) process.exitCode = EXIT.SHOW_PERSON;
  // Pushed after the save, which lets the queue lock go before a call to the remote. The pass lock is
  // still held, so no pass spawns into the worktree meanwhile.
  const pushed = pausedWip?.sha ? pushWip(t.worktree ?? join(worktreesDir(), key), pausedWip, t.branch, ownPr(t)) : '';
  const wip = !pausedWip ? '' : `; its worker, ${resumeWaited ? 'waiting to resume after a usage limit' : 'paused at a usage limit, was gone'}: its work so far is ${keptText(pausedWip)}${pushed}, and a new worker starts on whichever login the next spawn picks`;
  const restart = openPr != null ? `; it was done on open PR #${openPr}, and --fresh restarts it${fromStage ? '' : ' from Stage 0'} with a new worker` : '';
  return `${key} requeued: ${placed}${wip}${harvested}${neverCame}${repointed}${pending.length ? `; held behind ${pending.join(', ')} until they merge` : ''}${past ? `; it resumes at Stage ${past}, where its last round parked, not at Stage ${fromStage}, where its handoff began (at Stage ${fromStage} if that round cannot be resumed)` : loginMove?.handoff ? `; it starts again at Stage ${fromStage}, where its session stopped, from a handoff built from its transcript` : fromStage ? `; it starts again at Stage ${fromStage}, where its last session was handed off` : ''}${loginMove && !loginMove.handoff ? `; no handoff was built from its transcript: ${loginMove.why}` : ''}${restart}${bumped}${moved.length ? `; moved aside: ${moved.join(', ')}` : ''}${undrafted}`;
}

// A lane C or D park whose step the person has done (desk-needs-you's resume on a session item), handed
// back to a worker: it starts at Stage 4b in its worktree, on its branch, with what the person did in
// its handoff briefing and, as a binding answer, in its briefing. One parked before anything was built
// (unbuiltWhy) is requeued from the start instead, the answer in its briefing. Only the lane guards of
// requeue are skipped: the person's step was the one a worker could not take.
function handback(q, key, note) {
  const t = ticket(q, key);
  // A done ticket on an open PR is sent back for a fix try on that PR, with the note as its reason.
  if (doneOnOpenPr(t) != null) return handbackPr(q, key, t, doneOnOpenPr(t), note);
  if (t.state !== 'parked' || isHeld(t) || spinePark(t) || planPark(t)) throw new Error(`${key} is not parked on a step of its own (state ${t.state}), so there is nothing to hand back`);
  if (!needsSession(t)) throw new Error(`${key}'s park is not one only a session takes (${t.park?.question ?? '?'}): requeue it instead`);
  // A worker parked mid-build on a step no worker is allowed: a session starting at self-review would
  // skip the rest of its build.
  const never = neverStep(String(t.park?.question ?? ''));
  if (never) throw new Error(`${key} parked mid-build on ${never}, which no worker is allowed, so a worker starting at self-review would skip the rest of its build. Finish it in an interactive session: /desk-ticket ${key}`);
  let missing = handoffTarget({ worktree: t.worktree, branch: t.branch });
  // Its own open PR on another branch is where its work is: the worktree moves onto that branch, the
  // queued one kept as a backup, unless the queued one holds commits the PR does not. The PR was read
  // and fetched before the queue lock (prePr).
  let repointed = '';
  const pre = prePr?.key === key ? prePr : null;
  if (pre && (pre.worktree !== t.worktree || pre.branch !== t.branch || pre.recordedPr !== ownPr(t))) {
    throw new Error(`${key}'s worktree, branch or recorded PR changed while its PR was being read, so nothing was handed back: run this again`);
  }
  // With the queued branch in place, a PR none recorded is taken only when its head branch names the
  // ticket: a title can mention another ticket's key.
  const found = pre?.pr ?? null;
  const pr = found && (found.recorded || missing || prNames(key)({ headRefName: found.head })) ? found : null;
  const moved = repointToPr({ worktree: t.worktree, branch: t.branch, pr, fetchError: pre?.fetchError });
  // A PR found only by naming the ticket does not outrank a queued branch that is in place with work of
  // its own: that one is handed back as before.
  const unrecordedOverWork = moved?.ahead && !missing && !pr.recorded;
  if (moved?.why && !unrecordedOverWork) throw new Error(`${key}: ${moved.why}. Finish it in an interactive session: /desk-ticket ${key}`);
  if (moved?.branch) {
    repointed = `; its branch ${t.branch} re-pointed to its open PR #${pr.number}'s ${moved.branch}${moved.backup ? `, the old one kept as ${moved.backup}` : ''}`;
    t.branch = moved.branch;
    missing = handoffTarget({ worktree: t.worktree, branch: t.branch });
  }
  // A park asked before anything was built (a plan-first question at Stage 2) has nothing to self-review:
  // it starts again from the beginning, the person's answer in its briefing. Either worker needs the
  // queued worktree on its branch: worker setup refuses a kept worktree on any other.
  const unbuilt = unbuiltWhy(t, missing ? null : commitsPastBase(t.worktree, t.branch, baseOf(q)));
  if (missing) throw new Error(`${key}: ${missing}, so no worker can start it${unbuilt ? '' : ' at Stage 4b'}. Finish it in an interactive session: /desk-ticket ${key}`);
  const at = new Date().toISOString();
  const was = { handoff_stage: t.handoff_stage, lane: t.lane };
  // A lane C ticket goes on as lane B, or every later requeue (a fix, an answered park) would refuse
  // it on its lane and its parks would read as session items again. A lane D one leaves its design
  // park behind with the requeue, so it needs no change.
  Object.assign(t, { handoff_stage: unbuilt ? null : '4b', ...(t.lane === 'C' ? { lane: 'B' } : {}) });
  let msg;
  try { msg = requeue(q, key, { handedBack: true }); } catch (e) {
    Object.assign(t, was);
    // The worktree has already moved, so the queue records where it now is even though nothing is requeued.
    if (repointed) { save(q); e.message += `. Not requeued, but${repointed.slice(1)}, and the queue records it`; }
    throw e;
  }
  const laneMoved = was.lane === 'C' ? '; lane C → B, since its session step is done' : '';
  if (unbuilt) {
    saveAnswer(stateDir(), key, `The person answered the question this ticket parked on for an interactive session, before anything was built: ${note}`, at);
    return `${key} requeued from the start, not at Stage 4b (self-review), since nothing was built yet (${unbuilt}): its next worker begins at Stage 0 with the answer in its briefing${laneMoved}${repointed}; ${msg}`;
  }
  // After the requeue, so a refused one leaves an earlier handoff briefing as it was.
  const path = writeHandback(stateDir(), { key, lane: was.lane, note, at });
  saveAnswer(stateDir(), key, `The person did the step this ticket parked for an interactive session on, and handed it back: ${note}`, at);
  return `${key} handed back to a worker that starts at Stage 4b (self-review), with the note in ${path} and its briefing${laneMoved}${repointed}; ${msg.replace(/; it starts again at Stage 4b, where its last session was handed off/, '')}`;
}

// handback on a done ticket whose PR is still open (doneOnOpenPr): a fix try on that PR, not a restart,
// as needs-you's resume sends one (fix-tries.mjs instructionFix, from 'handback'): the note is its reason,
// quoted in the worker's briefing, the merge driver holds the PR until it is done (merge-driver.sh
// instruction_held), and its worker reviews the new head again. The fix is set first, so the requeue reads
// it as a try being sent; a refused requeue takes it back.
function handbackPr(q, key, t, pr, note) {
  const s = Number(t.pr_status?.pr) === Number(pr) ? t.pr_status : null;
  // The gaps the review at the PR's head left go with it, each with its places, as they do with a resume's.
  const places = preReview?.pr === pr ? { ...preReview, t } : null;
  const fix = instructionFix(t, { pr, head: s?.head ?? null, ready: s?.isDraft === false, answer: note, from: 'handback', places });
  const { class: cls, class_rule } = fixClass(fix, t);
  const was = t.fix;
  t.fix = { ...fix, ...(cls ? { class: cls, class_rule } : {}), at: new Date().toISOString() };
  let msg;
  try { msg = requeue(q, key); } catch (e) { t.fix = was; throw e; }
  return `${key} sent back for a fix try on its open PR #${pr}, with the note as its reason, and the PR held from merging until that try is done; ${msg}`;
}

// Why a parked ticket was built nothing yet, or null: its park lists the build among the steps not
// reached, or its branch holds no commits past the base (`past`, commitsPastBase's, null where unread).
function unbuiltWhy(t, past) {
  const built = /\bimplement\w*|^(?:the )?build\b|\bstage 3\b/i;
  if (notReached(t.park?.question).some((s) => built.test(s))) return 'its park lists implement among the steps not reached';
  return past?.ahead === 0 ? `its branch ${t.branch} has no commits past ${past.ref}` : null;
}

// How many commits `branch` holds past the batch's base `base`, as { ahead, ref }, read in `worktree`
// against origin's copy of the base where it has one, else the local one; null where neither, or the
// branch, can be read.
function commitsPastBase(worktree, branch, base) {
  const git = (...a) => { try { return execFileSync('git', ['-C', worktree, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; } };
  const found = [[`origin/${base}`, `refs/remotes/origin/${base}`], [base, `refs/heads/${base}`]].find(([, r]) => git('rev-parse', '--verify', '-q', r) != null);
  const n = found ? git('rev-list', '--count', `refs/heads/${branch}`, '--not', found[1]) : null;
  return n == null || !/^\d+$/.test(n) ? null : { ahead: Number(n), ref: found[0] };
}

// queue.mjs stop: one running ticket's worker ended, what its worktree holds committed on its branch,
// and the ticket held behind no blocker, so nothing starts it until the person lets it (needs-you's
// start, which sets it triaged): its next worker then starts in the same worktree on the same branch, at
// the stage this one reached. It holds the pass's own lock from its first read to its save, waiting for
// a pass running now: a pass that read the ticket as running would record the ended worker as killed and
// resume it over the hold. The wait has no limit unless DESK_STOP_PASS_WAIT_MS sets one; a dead holder
// frees it. --why "<text>" puts why it was stopped in the park needs-you shows; --session <id> refuses,
// changing nothing, once the ticket runs another session than that one.
const STOP_PASS_WAIT_MS = msEnv('DESK_STOP_PASS_WAIT_MS', Infinity);
const STOP_GRACE_MS = msEnv('DESK_STOP_GRACE_MS', 10_000);

// Takes orchestrator.lock the way pass.mjs claim() does (tryLockFile), so a pass starting meanwhile
// refuses; it goes when this process exits.
function claimPassLock(key) {
  const file = join(stateDir(), 'orchestrator.lock');
  for (const until = Date.now() + STOP_PASS_WAIT_MS; ;) {
    const pid = tryLockFile(file, { by: `queue.mjs stop ${key}` });
    if (pid === true) return;
    if (pid === process.ppid) throw new Error(`queue.mjs stop ${key} was run by the pass holding the pass lock (pid ${pid}), which it would wait on forever: run it outside a pass. Nothing was changed`);
    if (Date.now() >= until) throw new Error(`a pass is running (pid ${pid ?? '?'}) and did not finish within ${STOP_PASS_WAIT_MS / 1000}s, so nothing was stopped: run queue.mjs stop ${key} again once it has`);
    sleepSync(500);
  }
}

// Exit 2 for a key the queue does not hold, as the command line's own mistake rather than a refusal.
class NoTicket extends Error { exit = 2; }

// Commit everything in worktree `wt` but desk's own `.claude/` files (setup-worktree.sh leaves agent links
// and a disabled settings file there); ignored files stay out, as git add leaves them.
// -> { sha } | { nothing: why } | { error: why }
function commitStopped(wt, key, branch, why = 'queue.mjs stop ended its worker') {
  if (!wt || !existsSync(wt)) return { nothing: `it has no worktree${wt ? ` at ${wt}` : ''}` };
  const git = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const status = git('status', '--porcelain');
    if (!status) return { nothing: 'its worktree was clean' };
    const mid = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].find((p) => existsSync(resolve(wt, git('rev-parse', '--git-path', p))));
    if (mid || /^(DD|AU|UD|UA|DU|AA|UU) /m.test(status)) return { error: `its worktree ${wt} is mid ${mid ? mid.replace(/_HEAD$|-.*$/, '').toLowerCase() : 'merge'} with conflicts or an operation in progress, so nothing was committed: its changes are left in place` };
    git('add', '-A', '--', '.', ':(exclude).claude');
    try { git('diff', '--cached', '--quiet'); return { nothing: 'its worktree held only desk\'s own .claude files' }; } catch { /* staged changes to commit */ }
    git('commit', '--no-verify', '-q', '-m', `wip(${key}): work in progress when ${why}`);
    return { sha: git('rev-parse', 'HEAD'), branch: git('rev-parse', '--abbrev-ref', 'HEAD') || branch };
  } catch (e) {
    return { error: `committing in ${wt} failed (${String(e.stderr || e.message).trim().split('\n').pop()}): its changes are left in place` };
  }
}

// The commit keepPaused made (commitStopped's result `c`), pushed to origin, so the next spawn finds its
// branch level with origin: one ahead of it is held as work origin lacks (pass.mjs busyWorktree,
// batch-state gitHold), and the ticket stalls until a person pushes. Only that commit, only to the
// ticket's own branch (`branch`, the one its worker's push grant names), and only where origin's copy
// of that branch is the commit's parent: one never pushed holds nothing back (its next worker pushes
// it), and earlier commits origin lacks are its worker's, never published here. The push is a
// fast-forward by one commit, leased on that parent, so a branch origin deleted or moved since the
// last fetch is refused rather than recreated or overwritten, and left to that check; no tags follow
// it. After config §3 git-push and the preview-build slot, as the pass's own pushes. --no-verify, as the commit was: a
// save point of unfinished work is not what the pre-push checks are for, its next worker's push runs
// them, and a hook taking minutes would hold the pass's login move (pass.mjs move-login) that long.
// Bounded at the remote-read limit for the same reason. A commit touching a config §4 Env files path
// (copied in by copy-env.sh, which may hold credentials, and committed here only because git does not
// ignore it) stays local. A push that got no answer may have landed and started a build, so its slot
// is kept to expire rather than freed. `pr`, the ticket's recorded PR, labels the slot. Never throws:
// the requeue is saved by now. -> what is added to keptText's words.
function pushWip(wt, c, branch, pr) {
  const left = `push ${branch} from ${wt}, or its next worker's spawn holds on it as unpushed`;
  try {
    if (!branch || c.branch !== branch) return `; not pushed, as it is on ${c.branch}, not the ticket's branch ${branch ?? '(none recorded)'}`;
    const git = (...a) => String(execGit('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: REMOTE_GIT_MS })).trim();
    let up;
    try { up = git('rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`); } catch { return `; not pushed, as ${branch} is not on origin yet: its next worker pushes it`; }
    const parent = git('rev-parse', `${c.sha}^`);
    if (up !== parent) return `; not pushed, as origin/${branch} is not its parent (${branch} holds earlier commits origin lacks, or origin has moved): ${left}`;
    const env = [].concat(configValues('env-files') ?? []).map((v) => String(v).trim()).filter((v) => v && !isNone(v));
    const touched = new Set(git('diff-tree', '--no-commit-id', '--name-only', '-r', c.sha).split('\n').filter(Boolean));
    const secret = env.filter((f) => touched.has(f.replace(/^\.\//, '')));
    if (secret.length) return `; not pushed, as it changes ${secret.join(', ')}, named in config §4 Env files: check it holds no credentials, then ${left}`;
    const may = permission('git-push');
    if (may !== 'yes') return `; not pushed, as config §3 git-push is "${may}": ${left}`;
    const slot = takePreviewSlot(branch, { repo: hereRepo(), openPr: () => pr });
    if (slot.wait) return `; not pushed: the push ${slot.wait}. Once it is free, ${left}`;
    try {
      git('push', '-q', '--no-verify', '--no-follow-tags', `--force-with-lease=refs/heads/${branch}:${parent}`, 'origin', `${c.sha}:refs/heads/${branch}`);
    } catch (e) {
      if (e.unreached) return `; not known to be pushed (${e.message}): check origin/${branch}, and ${left}`;
      freePreviewSlot(slot);
      return `; not pushed: git push origin ${branch} was refused (${String(e.stderr || e.message).trim().split('\n').pop()}). ${left[0].toUpperCase()}${left.slice(1)}`;
    }
    keepPreviewSlot(slot, { repo: hereRepo(), pr });
    return ' and pushed to origin';
  } catch (e) {
    return `; not pushed, or not known to be (${String(e.message).split('\n')[0]}): ${left}`;
  }
}

// What commitStopped's result `c` kept, for the line that reports it.
const keptText = (c) => (c.sha ? `committed as ${c.sha.slice(0, 12)} on ${c.branch}` : c.nothing ? `nothing to commit (${c.nothing})` : `not committed: ${c.error}`);

// Session `sid`'s stop row for ticket `t` as `after` now holds it, its markers read from log text
// `text` as the pass reads them; one that cannot be written is said, and changes nothing else.
function stopRow(t, sid, text, actions, after, verb) {
  try { recordSessionStop(stateDir(), t.key, sid, { actions, markers: logMarkersOf(text, t), after }); } catch (e) {
    console.error(`queue.mjs ${verb} ${t.key}: its stop row was not written (${e.message})`);
  }
}

function stop(key, why = null, session = null) {
  claimPassLock(key);
  // Read without the queue lock, as every reader does; it is taken only for the write, so ending the
  // worker never keeps another writer waiting past its own wait.
  const t = load().tickets[key];
  if (!t) throw new NoTicket(`no such ticket in the queue: ${key}. Nothing was changed`);
  if (t.state !== 'running') throw new Error(`${key} has no running worker (it is ${t.state}): nothing was changed`);
  if (session && t.session_id !== session) throw new Error(`${key} runs ${t.session_id ? `session ${t.session_id}` : 'no local session'} now, not ${session}, the one --session names: nothing was changed`);
  if (t.location === 'cloud' && t.cloud && !t.session_id) return stopCloud(key, t);
  if (!t.session_id) throw new Error(`${key} has no running worker that can be found: it records no session id. Nothing was changed`);
  const target = workerProcs(t.session_id, processRows());
  if (!target.groups.length && !target.pids.length) throw new Error(`${key} has no running worker: no process runs its session ${t.session_id}, so the next pass records how it ended. Nothing was changed`);
  const log = join(stateDir(), 'logs', `${key}.log`);
  let text = '';
  let round = '';
  try {
    text = readFileSync(log, 'utf8');
    const lines = text.split('\n');
    round = lines.slice(lines.findLastIndex((l) => l.startsWith('{"type":"desk_spawn"')) + 1).join('\n');
  } catch { /* no log: the stage recorded on the ticket */ }
  if (workerMarkers(round).some(([k]) => k === 'AUTOPILOT_DONE')) throw new Error(`${key}'s worker has already printed AUTOPILOT_DONE, so the next pass records it done and stops its session: nothing was changed`);
  const ended = endWorker(key, target, 'stop');
  const wt = t.worktree ?? join(worktreesDir(), key);
  const c = commitStopped(wt, key, t.branch);
  const at = new Date().toISOString();
  const kept = keptText(c);
  const stage = lastStage(round)?.stage ?? t.stage ?? null;
  // The worker is gone and no pass can start, so the hold must land: wait for the queue lock as long as
  // its holder lives (dir-lock clears a dead one's).
  takeDirLock(LOCK, { waitMs: Infinity });
  const q = load();
  const now = q.tickets[key];
  if (now?.state !== 'running' || now.session_id !== t.session_id) {
    unlock();
    throw new Error(`${key}'s worker (pid ${ended.ended.join(', ')}) ended and its work so far is ${kept}, but the queue changed meanwhile (${key} is now ${now?.state ?? 'not in the queue'}), so its record was left as it is`);
  }
  Object.assign(now, { state: 'parked', park: newPark(`${STOPPED_PREFIX} at ${at}${why ? `, ${why}` : ''}; its work so far is ${kept}. Starts again only once you let it`, at, 'stopped'),
    // held_outside a release left behind would let pass.mjs's outside-hold lift release the stop.
    held_by: null, held_outside: null, last_round: stage ? { stage, question: `stopped by queue.mjs stop; its work so far is ${kept}`, at } : now.last_round ?? null,
    session_id: null, pid: null, resume: null, resume_why: null, usage_paused: null, idle_passes: 0, updated_at: at });
  save(q);
  // Its stop row, as the pass writes one for a session it kills.
  stopRow(t, t.session_id, text, [{ type: 'kill', key }], now, 'stop');
  if (c.error) process.exitCode = EXIT.SHOW_PERSON;
  return `${key} stopped: its worker (pid ${ended.ended.join(', ')}) ended; ${kept}; ${key} is held, and starts again only once you let it (needs-you: start)`;
}

// A ticket worked in a cloud session has no process here to end: nothing on this computer can end or
// archive a cloud session either (cloud-worker.mjs), so its session is recorded abandoned
// (`cloud.abandoned_at`) and handed to the repo's finished-session list (handOver), where needs-you asks
// the person to archive it, and the ticket is held as a stopped local worker is. A requeue then starts it
// with a new session (requeue). Whatever the session pushes after this is on its branch for that one.
function stopCloud(key, t) {
  const c = t.cloud ?? {};
  const where = c.url ?? c.session ?? '(its session URL was not recorded)';
  takeDirLock(LOCK, { waitMs: Infinity });
  const q = load();
  const now = q.tickets[key];
  if (now?.state !== 'running' || now.location !== 'cloud' || now.session_id || JSON.stringify(now.cloud ?? null) !== JSON.stringify(t.cloud)) {
    unlock();
    throw new Error(`${key} changed while it was being stopped (it is now ${now?.state ?? 'not in the queue'}), so its record was left as it is. Nothing was changed`);
  }
  const at = new Date().toISOString();
  Object.assign(now, { state: 'parked', park: newPark(`${STOPPED_PREFIX} at ${at}; its cloud session ${where} is recorded abandoned (nothing here can end a cloud session: archive it in claude.ai/code). Starts again only once you let it`, at, 'stopped'),
    cloud: { ...c, abandoned_at: at }, held_by: null, held_outside: null,
    last_round: { stage: now.stage ?? 'cloud', question: `stopped by queue.mjs stop; its cloud session ${where} recorded abandoned`, at },
    resume: null, resume_why: null, usage_paused: null, idle_passes: 0, updated_at: at });
  save(q);
  let listed = '';
  if (c.session && c.url) {
    try { handOver(stateDir(), [{ key, session: c.session, name: c.name ?? null, url: c.url, at }]); listed = '; needs-you asks you to archive it'; } catch (e) { listed = `; it could not be put on needs-you's archive list (${e.message})`; process.exitCode = EXIT.SHOW_PERSON; }
  }
  return `${key} stopped: its cloud session ${where} is recorded abandoned, as nothing here can end one${listed}; ${key} is held, and starts again only once you let it (needs-you: start), with a new session`;
}

// A step the person approved that no worker can run (park.session_step, answer.mjs), done by them:
// the ticket goes back to a worker as a requeue sends it, with the step in its briefing as done.
function stepDone(q, key) {
  const t = ticket(q, key);
  const s = t.park?.session_step;
  if (t.state !== 'parked' || !s?.step) throw new Error(`${key} is not waiting on an approved step no worker can run, so there is no step to record done`);
  delete t.park.session_step;
  let msg;
  try { msg = requeue(q, key); } catch (e) { t.park.session_step = s; throw e; }
  saveAnswer(stateDir(), key, `The person ran the step you approved and no worker can run, and it is done: ${s.step}. Do not run it again or park for it; carry on from there.`, new Date().toISOString());
  return `${key}: the approved step is recorded done (${s.step}); ${msg}`;
}



// Put triaged ticket `key` into queue `q` from its triage record `r`, the way plan-batch seeds one, and
// say how it stands. `state` holds the triage records of q's tickets. `holds` (its blockers in q) gains
// q's spine and plan holds when `holdSpine` is set. `outside`, its blockers in no batch, are held too
// and recorded as held_outside: pass.mjs lifts each once it is Done and on the batch's base. `mergeAfter`, the person's steps in no
// batch, hold nothing until its PR is ready: recorded as merge_after, they hold only its merge.
// `pin` is its levers pin (lever-pin.mjs), drawn as it is admitted (levers-auto.mjs) unless it carries
// one already.
// With `release` ({ holder, why }), it is held until queue.mjs release over all of that, its blockers kept
// for then (queue-writer.mjs holdUntilRelease). The person's own step takes no such hold: nothing starts it.
// With `approved` ({ by, at, line }), the person's approval of a lane C ticket (approved-lane-c.mjs), it takes no lane park
// and goes on as lane B, as one handed back does (handback), carrying the approval for its worker's starts.
function admitInto(q, key, r, { state, by = null, holds = [], outside = [], mergeAfter = [], holdSpine = false, pin, release = null, approved = null }) {
  if (holdSpine) holds.unshift(...spineHolds(q, key).filter((k) => !holds.includes(k)));
  const size = String(r.size ?? '').toUpperCase();
  // A ticket labelled as the person's step is theirs whatever its lane or size: no worker takes it.
  const stepPark = labelPark(r, personStepLabels(), personInputLabels());
  // One triage found mostly covered by code the repo already has waits on the person's call, as intake
  // refuses it (covered.mjs).
  if (!stepPark) r = withApproval(r, approved);
  const park = stepPark ?? lanePark(r) ??designPark(r) ?? sizePark(size) ?? coveredPark(r, state);
  const unknowns = (r.unknowns ?? []).length + (r.facts_error ? 1 : 0);
  // The collision check plan-batch makes, against every ticket still to finish, recorded both ways for
  // the plan and desk-q. It holds nothing: pass.mjs works out the per-file budget at spawn time from
  // the triage records of the tickets running then. The person's step runs on no worker, so it
  // collides with nothing. A file §4 Append-only paths covers is only added to, so sharing it is no
  // collision.
  const mine = stepPark ? [] : r.files_in_scope ?? [];
  const { globs: appendOnly } = appendOnlyFrom(() => configValues('append-only-paths'));
  const collides = [];
  for (const [k, other] of Object.entries(q.tickets)) {
    if (k === key || ['done', 'failed'].includes(other.state) || personStepPark(other)) continue;
    if (!existsSync(join(state, 'triage', `${k}.json`))) continue;
    const files = readTriage(state, k).files_in_scope ?? [];
    if (sharedFiles(mine, files, appendOnly).length) {
      collides.push(k);
      other.collides_with = [...new Set([...String(other.collides_with ?? '').split('|').filter(Boolean), key])].join('|');
    }
  }
  for (const k of outside) if (!holds.includes(k)) holds.push(k);
  // Config §3b "Worker location", applied as plan-batch applies it to each ticket it seeds, the effort
  // lever read from the ticket's pin (the row where it has none), as plan-batch reads it. The row is
  // read before the pin is drawn, so a bad row refuses the admit before any trial arm is drawn.
  const location = workerLocation();
  // §3b "Cloud environment" likewise: what it provides no longer keeps a ticket local. And its local
  // share, where the row has one: a ticket drawn into it is pinned to this computer.
  const opts = placeOpts(q, key, location);
  if (pin === undefined) pin = admissionPin(key, r.size, dealtTo(r, location, opts));
  const effort = location === 'cloud' && leverOnFor('effort', { key, levers: pin });
  const placed = placement(r, location, { ...opts, effort });
  // A held park would let a release send a ticket parked for its own reason to a worker. A lane, size,
  // design or person's-step park keeps its holds in held_by beside it instead, unreleased, and requeue
  // holds it behind the open ones once its own park is settled.
  q.tickets[key] = {
    key, type: r.type ?? 'Bug', lane: r.lane, state: park || holds.length ? 'parked' : 'triaged',
    worktree: null, branch: r.branch ?? null, database: null, port: null,
    session_id: null, pid: null, base_sha: null, stage: null,
    park: park ? newPark(park) : holds.length ? heldPark(holds) : null, log: null, result: null,
    collides_with: collides.join('|') || null, open_questions: unknowns, held_by: holds.join('|') || null,
    ...(outside.length ? { held_outside: outside.join('|') } : {}),
    ...(mergeAfter.length ? { merge_after: mergeAfter.join('|') } : {}),
    ...(by ? { admitted_by: by } : {}),
    ...(r.approved_lane_c ? { approved_lane_c: r.approved_lane_c } : {}),
    ...(pin ? { levers: pin } : {}),
    // Whether it can run in a cloud session; where it does is decided when it starts (pass/shared.mjs placeAtStart).
    // A share ticket can once unpinned, unless the effort lever is on for it.
    ...(placed.where === 'cloud' || (placed.share && !effort) ? { cloud_ok: true } : {}),
    // In the local share: pinned to this computer as `queue.mjs local --reason local-share` pins it.
    ...(placed.share ? { location: 'local', pinned: LOCAL_SHARE } : {}),
    added_at: new Date().toISOString(),
  };
  const kept = release && !stepPark;
  if (kept) holdUntilRelease(q.tickets[key], release);
  const until = kept ? `held until queue.mjs release ${key}, then ` : '';
  // A ticket carrying config §3b "Expedite label" goes first in the spawn order (queue-writer.mjs
  // toExpedited), and the pass may start it in one slot above the batch's own number (pass/eligibility.mjs).
  // A red base's repair goes ahead even of those, label or not.
  const label = expediteLabel(configValue('expedite-label'));
  const expedite = isBaseRedRepair(q.tickets[key]) || (label && stepLabel(r.labels, [label])) ? `; ${toExpedited(q, key)}` : '';
  const merges = mergeAfter.length ? `; merges only once ${mergeAfter.join(', ')} ${mergeAfter.length === 1 ? 'is' : 'are'} Done` : '';
  // `runs:` stays last: intake.mjs runsOf reads it from the end of this line.
  const runs = location === 'cloud' ? `; ${runsText(placed)}` : '';
  return `${until}${park && holds.length ? `${park}; then held behind ${holds.join(', ')}` : holds.length ? `held behind ${holds.join(', ')}` : park ?? `triaged${unknowns ? `, ${unknowns} question(s) open` : ''}`}${merges}${expedite}${runs}`;
}

// What the person set on a `queued` entry that its admit in place keeps: when it was added, its placing,
// its local pin and its fronting.
const KEPT_ON_ADMIT = ['added_at', 'placed', 'expedited', 'location', 'pinned', 'fronted', 'front_waits'];

// Admit `key` into `q` from its triage record and save it -> the admit line. `was`, its `queued` entry
// (added, never admitted), takes the record in place: same slot in the spawn order, same levers pin, the
// fields KEPT_ON_ADMIT, and, with no holds given, its record's blockers held as intake holds them (holdsFor).
// `over`, the live or archived entry this admit starts over, gives the new one its earlier admission times,
// and its last round's files move aside, or the AUTOPILOT_DONE in its log would keep any worker from starting.
// One another ticket's PR closed in another batch is started over here (belongsElsewhere's startOver).
async function admitRecorded(q, key, { was = null, over = null, by = null, holds = [], outside = [], mergeAfter = [], holdSpine = false, release = null, approved = null } = {}) {
  const r = readTriage(stateDir(), key);
  const elsewhere = belongsElsewhere(key, r, QUEUE, { startOver: true });
  if (elsewhere) throw new Error(elsewhere.why);
  let asked = holds.length + outside.length + mergeAfter.length;
  if (was && !asked && r.blockers?.length) {
    // Loaded here alone: intake.mjs pulls in modules no other queue.mjs command needs.
    const { holdsFor, readThrough } = await import('./intake.mjs');
    readThrough(asPass);
    const h = holdsFor(r, q.tickets, baseOf(q));
    const behind = heldBehindOf(q, key, { merges: true });
    const against = [...h.failed.map((b) => `blocked by ${b}, which failed in the batch: requeue or drop it`), ...h.ask,
      ...h.held.filter((b) => behind.has(b)).map((b) => `blocked by ${b}, which waits behind it to start or to merge: settle the link, then admit it`)];
    if (against.length) throw new Error(`${key} not admitted: ${against.join('; ')}`);
    holds.push(...h.held); outside.push(...h.outside); mergeAfter.push(...h.merge);
    asked = 1;
  }
  const said = admitInto(q, key, r, { state: stateDir(), by, holds, outside, mergeAfter, holdSpine, release, approved: approved ?? was?.approved_lane_c ?? null, pin: was ? was.levers ?? null : undefined });
  if (was) Object.assign(q.tickets[key], Object.fromEntries(KEPT_ON_ADMIT.filter((f) => was[f] != null).map((f) => [f, was[f]])));
  const before = [...new Set(admissionsOf(over))].sort();
  if (before.length) Object.assign(q.tickets[key], { first_added_at: before[0], earlier_added_at: before });
  if (over) rotateRound(key, { answers: true });
  save(q);
  return `admitted ${key}${by ? ` by ${by}` : ''}${was ? ' in place of its queued entry' : ''}: ${said}${r.blockers?.length && !asked ? ` — its own Jira blockers (${r.blockers.map((b) => b.key).join(', ')}) are not applied: hold it with queue.mjs hold if they are in this batch` : ''}`;
}

// The holds each lane, size or design park in `q` with no held_by should carry beside its park: its
// triage record's blockers held as intake holds a ticket it admits (holdsFor, passed in), less those in
// the batch already finished (merged, or done with no PR), which nothing would release. One that failed
// in the batch is named and not held, for the same reason. One already waiting behind the park, counting
// the holds this run adds to the parks before it, is left out, as a hold on it would be a cycle.
// -> [{ key, holds, outside, cycles, failed, park }], one per park that gains a hold or skips one.
function missingHolds(q, holdsFor) {
  const view = structuredClone(q);
  const found = [];
  for (const t of Object.values(q.tickets)) {
    if (!triagePark(t) || personStepPark(t) || blockersOf(t).length) continue;
    if (!existsSync(join(stateDir(), 'triage', `${t.key}.json`))) continue;
    const h = holdsFor(readTriage(stateDir(), t.key), q.tickets, baseOf(q));
    const { holds, cycles, outside } = holdsAmong(t.key, [...h.held, ...h.outside], q.tickets, heldBehindOf(view, t.key, { merges: true }));
    if (holds.length) view.tickets[t.key].held_by = holds.join('|');
    if (holds.length || cycles.length || h.failed.length) found.push({ key: t.key, holds, outside, cycles, failed: h.failed, park: t.park.question });
  }
  return found;
}

const batchWord = (b) => (b.name ? `batch ${b.name}` : 'the standing batch');
const baseOf = (bq) => bq.base ?? configValue('default-branch') ?? 'main';
const otherRunning = () => otherRunningBatches(repoSlug(), QUEUE, () => baseOf({}));

// The worktree `wt`: removed with its local branch when `held` finds no work in it. `held` gets its
// uncommitted or untracked paths (`dirty`), its `branch` (`HEAD` when detached) and a `lines` reader of
// git output in it, and returns what it holds. -> the path removed, or null when there is none. Throws
// `refusal(holds)`, removing nothing, when it holds work or git cannot read it. With `look`, one that
// holds no work is left there.
function removeWorktree(wt, held, refusal, look = false) {
  const read = worktreeHolds(wt, held);
  if (!read) return null;
  const { holds, branch } = read;
  if (holds.length) throw new Error(refusal(holds));
  if (look) return wt;
  execFileSync('git', ['-C', repoRoot(), 'worktree', 'remove', '--force', wt], { stdio: ['ignore', 'pipe', 'pipe'] });
  if (branch !== 'HEAD') { try { execFileSync('git', ['-C', repoRoot(), 'branch', '-D', branch], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch { /* already gone */ } }
  return wt;
}
// What worktree `wt` holds, as `held` reads it (removeWorktree), or that git cannot read it, with its
// branch. -> { holds, branch }, or null when there is no worktree. Nothing is removed.
function worktreeHolds(wt, held) {
  if (!existsSync(wt)) return null;
  const lines = (...a) => execFileSync('git', ['-C', wt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\n').filter(Boolean);
  const holds = [];
  let branch = 'HEAD';
  try {
    const dirty = dirtyOf((a) => lines(...a).join('\n'));
    branch = lines('rev-parse', '--abbrev-ref', 'HEAD')[0];
    holds.push(...held({ dirty, branch, lines }));
  } catch (e) { holds.push(`git cannot read it (${String(e.stderr || e.message).trim().split('\n')[0]})`); }
  return { holds, branch };
}

// The worktree a worker of `key` was given, cut from `cut`: removed with its local branch when it holds
// no work of its own, so the next worker's is cut from its new base. -> the path removed, or null when
// there is none. Throws, removing nothing, when it holds work. With `look` nothing is removed either way.
function dropStaleWorktree(key, cut, { look = false } = {}) {
  const wt = join(worktreesDir(), key);
  return removeWorktree(wt, ({ dirty, branch, lines }) => {
    const holds = dirty.length ? ['uncommitted changes or untracked files'] : [];
    const own = Number(lines('rev-list', '--count', `origin/${cut}..HEAD`)[0]);
    if (own > 0) holds.push(`${own} commit(s) not on origin/${cut}`);
    if (branch !== 'HEAD') {
      try { lines('show-ref', '--verify', '--quiet', `refs/remotes/origin/${branch}`); holds.push(`its branch ${branch} pushed to origin`); } catch { /* not pushed */ }
    }
    return holds;
  }, (holds) => `${key}'s worktree ${wt} holds work cut from ${cut} (${holds.join(', ')}), which a worker on another base would start from: move that work by hand or discard it, remove the worktree, then move ${key} again. Nothing was moved`, look);
}

// The worktree a dropped ticket `t` was given: removed with its local branch when nothing in it is
// missing from origin. -> the path removed, or null when there is none. Throws, removing nothing,
// naming the worktree and what it holds, when it has uncommitted files or commits no origin ref has.
function dropWorktree(key, t) {
  const wt = t.worktree || join(worktreesDir(), key);
  return removeWorktree(wt, unsavedWork, (holds) => `${key}'s worktree ${wt} holds work origin does not have (${holds.join('; ')}): push or discard it, then drop ${key} again. Nothing was dropped`);
}
// What a worktree holds that origin lacks, as removeWorktree's `held` reads it: uncommitted or untracked
// files, and commits no origin ref has.
function unsavedWork({ dirty, lines }) {
  const holds = dirty.length ? [`uncommitted or untracked files: ${firstFive(dirty)}`] : [];
  const unpushed = unpushedOf((a) => lines(...a).join('\n'));
  if (unpushed.length) holds.push(`${unpushed.length} commit(s) not pushed: ${firstFive(unpushed)}`);
  return holds;
}
// Why the worktree of `key` (ticket `t`) is not clean, or null when it is or there is none: what it holds
// that origin lacks, or that git cannot read it. Nothing is removed.
function worktreeUnsaved(key, t) {
  const wt = t.worktree || join(worktreesDir(), key);
  const holds = worktreeHolds(wt, unsavedWork)?.holds ?? [];
  return holds.length ? `its worktree ${wt} holds work origin does not have (${holds.join('; ')})` : null;
}

// Why ticket `t`'s open PR may not be moved to another base, or null when it may: only a PR desk opened
// (on the branch its worker made, by desk's account, not adopted) with its head recorded, so the move
// can be pinned to that head.
function retargetRefusal(t, logins) {
  const s = t.pr_status ?? {};
  const n = t.result?.pr;
  if (s.state !== 'OPEN') return `its PR #${n} is ${s.state ? String(s.state).toLowerCase() : 'not read yet'}, not open`;
  const foreign = notDeskPr(t, logins);
  if (foreign) return `its ${foreign}, so it is left on its base`;
  if (!/^[0-9a-f]{40}$/i.test(String(s.head ?? ''))) return `its PR #${n} has no head recorded to pin the move to`;
  return null;
}

// Why moving head `head` from base `from` onto `base` would carry `from`'s own work into the PR, or null
// when it would not: the commits `head` took from `from` (up to their merge base) that neither `base` nor
// the repo's default branch has. A feature base's work would otherwise show in the PR's diff and merge
// with it; the default branch's reaches every base anyway, so its commits are not counted. Reads origin
// fresh; a read that fails is a reason too, since the move cannot be shown safe.
function carriedFrom(head, from, base) {
  const def = configValue('default-branch') ?? 'main';
  const git = (...a) => String(execGit('git', ['-C', repoRoot(), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: REMOTE_GIT_MS })).trim();
  const refs = [...new Set([from, base, def])];
  try {
    git('fetch', '-q', '--no-tags', 'origin', ...refs.map((b) => `+refs/heads/${b}:refs/remotes/origin/${b}`));
    git('cat-file', '-e', `${head}^{commit}`);
    const fork = git('merge-base', head, `origin/${from}`);
    const n = Number(git('rev-list', '--count', fork, `^origin/${base}`, `^origin/${def}`));
    return n > 0 ? `carries ${n} commit(s) of ${from} that ${base} lacks, which would join its diff there: rebase it onto ${base} first` : null;
  } catch (e) {
    return `could not be checked for ${from}'s commits against ${base} (${String(e.stderr || e.message).trim().split('\n').pop()})`;
  }
}

// Moves open PR `n` from base `from` to `base`, pinned to head `head`: refused before any change where
// GitHub reads it closed, at another head or on another base, or where its head carries `from`'s own
// commits that `base` lacks (carriedFrom); put back on `from`, and refused, where
// its head moved while it was changed. A pass tries a refused move again every pass, so there the pass's kept
// read is checked first, and GitHub only once that one would let it move. -> nothing; throws why it was not moved.
function retargetPr(n, head, from, base) {
  const repo = ghRepo();
  const FIELDS = 'state,headRefOid,baseRefName';
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const view = () => JSON.parse(gh(['pr', 'view', String(n), '--repo', repo, '--json', FIELDS]));
  const short = (sha) => String(sha ?? '?').slice(0, 9);
  // Whether the PR as `read` gives it is on `base` already; throws where it may not be moved there.
  const there = (read) => {
    let before;
    try { before = read(); } catch (e) { throw new Error(`PR #${n} could not be read (${String(e.stderr || e.message).trim().split('\n').pop()}), so its base was not changed. Nothing was moved`); }
    if (before.state !== 'OPEN') throw new Error(`PR #${n} is ${String(before.state).toLowerCase()} on GitHub, so its base was not changed. Nothing was moved`);
    if (before.headRefOid !== head) throw new Error(`PR #${n}'s head is ${short(before.headRefOid)} on GitHub, not ${short(head)} as recorded, so its base was not changed. Nothing was moved`);
    if (before.baseRefName === base) return true;
    if (before.baseRefName !== from) throw new Error(`PR #${n} targets ${before.baseRefName}, not ${from}, so its base was not changed. Nothing was moved`);
    const carried = carriedFrom(head, from, base);
    if (carried) throw new Error(`PR #${n}'s head ${short(head)} ${carried}, so its base was not changed. Nothing was moved`);
    return false;
  };
  if (asPass) there(() => asPass.view(n, FIELDS));
  if (there(view)) return;
  try { gh(['pr', 'edit', String(n), '--repo', repo, '--base', base]); } catch (e) { throw new Error(`gh pr edit could not move PR #${n} onto ${base} (${String(e.stderr || e.message).trim().split('\n').pop()}). Nothing was moved`); }
  let after = null;
  try { after = view(); } catch { /* below */ }
  if (after?.headRefOid === head && after.baseRefName === base) return;
  try { gh(['pr', 'edit', String(n), '--repo', repo, '--base', from]); } catch { /* named below */ }
  throw new Error(`PR #${n} ${after ? `moved to head ${short(after.headRefOid)} while its base was changed` : 'could not be read back after its base was changed'}, so it was put back on ${from}. Nothing was moved`);
}

// The answers `key` was given here, carried to the batch whose state directory is `to`: its briefing
// (that batch's pass keeps only the answer sections when it writes its own) and an answer file no
// worker has read yet. A briefing already there gains the answers it lacks.
function carryAnswers(key, to) {
  const brief = join(stateDir(), 'briefings', `${key}.md`);
  if (existsSync(brief)) {
    const there = join(to, 'briefings', `${key}.md`);
    mkdirSync(dirname(there), { recursive: true });
    if (!existsSync(there)) copyFileSync(brief, there);
    else {
      const answers = collectAnswers(readFileSync(brief, 'utf8'));
      if (answers && !readFileSync(there, 'utf8').includes(answers)) appendFileSync(there, `\n${answers}\n`);
    }
  }
  const file = join(stateDir(), 'answers', `${key}.txt`);
  const fileThere = join(to, 'answers', `${key}.txt`);
  if (existsSync(file) && !existsSync(fileThere)) {
    mkdirSync(dirname(fileThere), { recursive: true });
    copyFileSync(file, fileThere);
  }
}

// Why ticket `t`, held behind one that moves, cannot go with it, or null when it may: only one no worker
// has started, held by nothing but its blockers or its own triage, goes.
function staysBehind(t) {
  if (t.state === 'running') return 'it is running: stop its worker first';
  if (t.result?.pr != null) {
    const foreign = notDeskPr(t, verdictLogins());
    return foreign ? `its ${foreign}` : `it has PR #${t.result.pr}, so its work has started here`;
  }
  if (FINISHED.includes(t.state)) return `it is ${t.state}`;
  const person = personHeld(t);
  if (person) return `it is ${person}`;
  if (unfinishedPark(t) || (t.state === 'parked' && !holdsKept(t) && !triagePark(t))) return `it is parked: ${t.park?.question ?? '?'}`;
  return t.spawned_at || t.session_id ? 'a worker has already started it' : null;
}

// The blockers in no batch that `key` and the tickets held behind it wait on, whose code has landed on the
// base of the batch that `to` (or `--base`, its `branch`) names, as that batch's pass would read them
// (pass/parks.mjs outsideLanded): a move there leaves their hold behind. -> a Set of `<ticket> <blocker>`.
// Where the wait graph keeps some holds past that (§3b wait-graph-dead-roots on), they are left to that pass.
async function landedThere([key, to, branch]) {
  const out = new Set();
  const q = readQueue(QUEUE);
  const base = to === '--base' ? branch : otherRunning().find((b) => (b.name ?? 'standing') === (/^standing$/i.test(to) ? 'standing' : to))?.base;
  const { DEAD_ROOTS_ROW, deadRootsMode } = await import('./wait-graph.mjs');
  if (!base || !Object.hasOwn(q.tickets, key) || deadRootsMode(configValue(DEAD_ROOTS_ROW)) === 'on') return out;
  const { blockerTruth, readThrough } = await import('./intake.mjs');
  const { outsideLanded } = await import('./pass/parks.mjs');
  readThrough(asPass);
  const truths = new Map();
  for (const k of [key, ...chainBehind(q.tickets, key)]) {
    let rec = null;
    try { rec = readTriage(stateDir(), k); } catch { /* transfer refuses it */ }
    for (const b of Array.isArray(rec?.blockers) ? rec.blockers : []) {
      if (!blockersOf(q.tickets[k]).includes(b?.key) || Object.hasOwn(q.tickets, b.key)) continue;
      if (!truths.has(b.key)) truths.set(b.key, blockerTruth(b.key, base, baseOf({})));
      if (outsideLanded(b, truths.get(b.key))) out.add(`${k} ${b.key}`);
    }
  }
  return out;
}

// Move `key` from this queue `q` (whose lock is held) to the running batch `to` (`standing` for the
// standing batch), under that batch's queue lock too. It joins from this batch's triage record with its
// answers, held behind its blockers there, the unfinished tickets it collides with and the holds it had
// here, and its next worker is cut from that batch's base. `sibling` (plan-batch at §3b "Epic sibling
// sync" yes) lets a child of a running feature batch join another epic's batch, but only one holding an
// open Jira blocker of it: there it is held behind that blocker on the same base, rather than waiting
// for the blocker to reach this base through the default branch. `mainFirst` (plan-batch at §3b "Feature
// main first" on) lets a child of a running feature batch join the standing batch, so a change that
// restructures code lands on the default branch before its base builds on it. With `handOver`, that
// batch (one transfer --base started for it) is handed to the supervisor in the same write.
// With `retarget`, a ticket whose open PR desk opened goes too, PR and all: it stays done there, its
// worktree kept, which must hold nothing origin lacks, and its PR moved onto that batch's base pinned to
// its recorded head (retargetPr), as the last step before the queues are written. Its blockers in that
// batch then hold its merge (merge_order) and those in no batch hold it until Done and landed there
// (merge_after), as the merge holds of a built ticket do.
// A ticket held for capacity goes with that hold, so only its release starts it there too.
// With `chain`, the tickets held behind it, directly or through one another, go with it in the same write,
// in their order here and with every hold, merge order and collision between them; one that cannot go
// (staysBehind, or as for `key` itself) refuses the whole move. Without it, any held behind it refuses the
// move. `landed` (landedThere) names the blockers already on that base, whose holds stay behind.
function transfer(q, key, to, { sibling = false, mainFirst = false, handOver = false, retarget = false, chain = false, landed = new Set() } = {}) {
  const t = ticket(q, key);
  if (t.state === 'running') throw new Error(`${key} is running: stop its worker first. Nothing was moved`);
  const withPr = t.result?.pr != null && t.pr_status?.state !== 'CLOSED';
  if (withPr && !retarget) throw new Error(`${key} has PR #${t.result.pr} against this batch's base: close it first, or move it with --retarget, which moves the PR onto that batch's base too. Nothing was moved`);
  if (withPr) {
    const why = retargetRefusal(t, verdictLogins()) ?? worktreeUnsaved(key, t);
    if (why) throw new Error(`${key} not moved with its PR: ${why}. Nothing was moved`);
  }
  const behind = chainBehind(q.tickets, key);
  if (behind.length && !chain) {
    const direct = behind.filter((k) => [...blockersOf(q.tickets[k]), ...behindRelease(q.tickets[k])].includes(key));
    throw new Error(`${direct.join(', ')} ${direct.length === 1 ? 'is' : 'are'} held behind ${key} in this batch: release ${direct.length === 1 ? 'it' : 'them'} first, or move them together with --chain. Nothing was moved`);
  }
  for (const k of behind) {
    const why = staysBehind(q.tickets[k]);
    if (why) throw new Error(`${k}, held behind ${key}, cannot move with it: ${why}. Nothing was moved`);
  }
  // Every ticket that moves, in its order here.
  const moving = Object.keys(q.tickets).filter((k) => k === key || behind.includes(k));
  const name = /^standing$/i.test(to) ? null : to;
  if (name != null && (!SAFE_ID.test(name) || name.includes('..'))) throw new Error(`"${to}" is not a batch name. Nothing was moved`);
  const running = otherRunning();
  const dest = running.find((b) => b.name === name);
  if (!dest) {
    const here = listBatches(repoSlug()).some((b) => b.name === name && resolve(b.queue) === resolve(QUEUE));
    throw new Error(here ? `${key} is already in ${batchWord({ name })}. Nothing was moved`
      : `${name ? `batch ${name}` : 'the standing batch'} is not running: ${running.length ? `the batches running are ${running.map((b) => `${batchWord(b)} (on ${b.base})`).join(', ')}` : 'no other batch is running'}. Nothing was moved`);
  }
  const recFile = (k) => join(stateDir(), 'triage', `${k}.json`);
  const recs = new Map(moving.map((k) => {
    if (!existsSync(recFile(k))) throw new Error(`no triage record for ${k}: run triage.sh ${k} first. Nothing was moved`);
    return [k, readTriage(stateDir(), k)];
  }));
  const r = recs.get(key);
  // A criterion's owner in this batch's feature plan makes its spec pass on this base, and no other child
  // may. The queue's own owner table is the plan in force: the feature.json draft can name owners that
  // plan-batch never seeded (feature mode off, the spine parked at triage).
  if (mainFirst && ownsSpecsOf(q, t)) {
    throw new Error(`${key} owns the spec of ${ownedIds(q.owners, t.key).join(', ')} in this batch's feature plan, which only this base can make pass: name another owner first. Nothing was moved`);
  }
  // The epic of moving ticket `k` where its feature batch runs and is not the one it would join, or null.
  const epicHeld = (k) => { const e = recs.get(k).epic?.key; return e && e !== name && running.some((b) => b.name === e) ? e : null; };
  for (const k of moving) {
    if (epicHeld(k) && !sibling && !(mainFirst && name == null)) throw new Error(`${k} is a child of epic ${epicHeld(k)}, whose feature batch ${epicHeld(k)} is running: it joins that batch, never another. Nothing was moved`);
  }
  lock(`${dest.queue}.lock`);
  const tq = readQueue(dest.queue);
  if (finished(tq)) throw new Error(`${batchWord(dest)} finished meanwhile. Nothing was moved`);
  // Main first lands the ticket on the default branch, so a standing batch on a base of its own is no destination.
  if (mainFirst && baseOf(tq) !== baseOf({})) throw new Error(`${batchWord(dest)} runs on ${baseOf(tq)}, not ${baseOf({})}, so ${key} would not land on ${baseOf({})} first. Nothing was moved`);
  tq.tickets ??= {};
  for (const k of moving) if (Object.hasOwn(tq.tickets, k)) throw new Error(`${k} is already in ${batchWord(dest)} (${tq.tickets[k].state}). Nothing was moved`);
  if (sibling && !tq.epic) throw new Error(`${batchWord(dest)} names no epic, so it is no sibling epic's batch: move ${key} without --sibling. Nothing was moved`);
  if (sibling && !(Array.isArray(r.blockers) ? r.blockers : []).some((b) => b?.category !== 'done' && Object.hasOwn(tq.tickets, b.key))) {
    throw new Error(`${batchWord(dest)} holds no open Jira blocker of ${key}, so --sibling does not apply${epicHeld(key) ? `: ${key} is a child of epic ${epicHeld(key)}, whose feature batch ${epicHeld(key)} is running, and joins that batch` : ''}. Nothing was moved`);
  }
  // Admitted in memory first, so a refusal from any step leaves the worktrees and both queues as they were.
  const joined = new Map(moving.map((k) => [k, joinQueue(q, tq, k, recs.get(k), { dest, moving, landed })]));
  const lead = joined.get(key);
  if (withPr) {
    // joinQueue added its outside blockers (and that batch's spine and plan holds) to `holds`.
    const inBatch = lead.holds.filter((k) => !lead.outside.includes(k));
    const after = [...new Set([...lead.mergeAfter, ...lead.outside])];
    const admitted = tq.tickets[key];
    tq.tickets[key] = {
      ...t, collides_with: admitted.collides_with, ...(admitted.levers ? { levers: admitted.levers } : {}),
      held_by: null, held_outside: null, outside_read: null, unpromoted: null, open_blocker_pr: null, freed_from: null, base_move: null,
      merge_order: inBatch.join('|') || null, merge_after: after.join('|') || null,
      pr_status: { ...t.pr_status, base: dest.base },
    };
    lead.said = `its PR #${t.result.pr} moved from ${t.pr_status.base ?? baseOf(q)} onto ${dest.base}, pinned to head ${String(t.pr_status.head).slice(0, 9)}`
      + `${inBatch.length ? `; merges only after ${inBatch.join(', ')}` : ''}${after.length ? `; merges only once ${after.join(', ')} ${after.length === 1 ? 'is' : 'are'} Done and landed there` : ''}`;
  }
  // What the tickets that move share among themselves goes with them: the files they collide on and the
  // order that merges them in.
  for (const k of moving) {
    for (const f of ['collides_with', 'merge_order']) {
      const kept = String(q.tickets[k][f] ?? '').split('|').filter((o) => moving.includes(o));
      if (kept.length) tq.tickets[k][f] = [...new Set([...String(tq.tickets[k][f] ?? '').split('|').filter(Boolean), ...kept])].join('|');
    }
  }
  // A ticket left here merge-ordered behind one that moves (merge_order) no longer orders its merge on a
  // shared file, which this batch's base no longer shares. One whose Jira blocker it is still merges only
  // once that lands: Done in Jira and on the base (merge_after), as a blocker in no batch holds it at
  // plan-batch. Worked out before anything is written, so a triage record that cannot be read refuses the
  // move whole; takeOut makes the change.
  const ordered = new Map(moving.map((k) => [k, Object.values(q.tickets).filter((o) => {
    if (moving.includes(o.key) || !String(o.merge_order ?? '').split('|').includes(k)) return false;
    const rec = existsSync(recFile(o.key)) ? readTriage(stateDir(), o.key) : null;
    return (Array.isArray(rec?.blockers) ? rec.blockers : []).some((b) => b?.key === k && b.category !== 'done');
  }).map((o) => o.key)]));
  // A moved PR keeps its worktree and branch, which hold its work. Every other worktree is looked at before
  // any is removed.
  const fresh = moving.filter((k) => !(withPr && k === key));
  for (const k of fresh) dropStaleWorktree(k, baseOf(q), { look: true });
  const removed = new Map(fresh.map((k) => [k, dropStaleWorktree(k, baseOf(q))]));
  if (withPr) retargetPr(Number(t.result.pr), t.pr_status.head, t.pr_status.base ?? baseOf(q), dest.base);
  const from = listBatches(repoSlug()).find((b) => resolve(b.queue) === resolve(QUEUE)) ?? { name: q.batch };
  const at = new Date().toISOString();
  mkdirSync(join(dest.state, 'triage'), { recursive: true });
  const epicWaits = q.epic && !moving.includes(q.epic) && planPark(q.tickets[q.epic]);
  for (const k of moving) {
    const was = q.tickets[k];
    // Its triage record goes with it: admit and every pass read a ticket's record from their own batch.
    copyFileSync(recFile(k), join(dest.state, 'triage', `${k}.json`));
    carryAnswers(k, dest.state);
    // So does the record of its last session, whose processes that batch checks before a new writer starts.
    carryWriter(join(stateDir(), 'workers'), join(dest.state, 'workers'), k);
    // A pin to this computer is the person's (queue.mjs local), so it goes with the ticket.
    if (was.location === 'local') Object.assign(tq.tickets[k], { location: 'local', ...(was.pinned ? { pinned: was.pinned } : {}) });
    // What taking it out of this queue changes here (moved-out.mjs takeOut), kept with the move so that a
    // read which finds the move cut off makes the same change.
    const left = { ...(ordered.get(k).length ? { ordered: ordered.get(k) } : {}), ...(epicWaits ? { epic: q.epic, to: batchWord(dest), base: dest.base } : {}) };
    // `sibling` marks a child of another epic placed here on purpose (batches.mjs belongsElsewhere).
    // `main_first` marks a child of a feature batch sent here to land on the default branch first.
    // `admitted` is when each entry it moves on from was added, which its calls' usage lines name (levers-evaluate.mjs).
    tq.tickets[k].moved_from = { batch: from.name ?? null, base: baseOf(q), at, admitted: [...(was.moved_from?.admitted ?? []), was.added_at], ...(sibling ? { sibling: true } : {}), ...(mainFirst ? { main_first: true } : {}), ...(Object.keys(left).length ? { left } : {}) };
  }
  if (handOver) tq.supervised = true;
  // In both queues for an instant rather than in neither: after a crash between the writes, the next read
  // of this queue takes out what moved (moved-out.mjs).
  writeQueue(dest.queue, tq);
  for (const k of moving) takeOut(q, k, tq.tickets[k].moved_from);
  save(q);
  const words = (k) => {
    const { said, stays } = joined.get(k);
    const behindIt = ordered.get(k);
    return `${said}${stays.length ? ` (its hold on ${stays.join(', ')}, for this batch's files, spine or epic, stays here)` : ''}${behindIt.length ? `; ${behindIt.join(', ')} still ${behindIt.length === 1 ? 'merges' : 'merge'} only once ${k} is Done and landed` : ''}; ${withPr && k === key ? `its fix and review tries run on its branch, its PR now into ${dest.base}` : `its next worker starts on ${dest.base}`}${removed.get(k) ? `. Its worktree ${removed.get(k)}, cut from ${baseOf(q)} with no work of its own, was removed` : ''}`;
  };
  return `${key} moved from ${batchWord(from)} to ${batchWord(dest)}: ${words(key)}${behind.map((k) => `. ${k}, held behind it, moved with it: ${words(k)}`).join('')}`;
}

// Put `key`, moving from queue `q` with the other tickets of `moving`, into queue `tq` of batch `dest` in
// memory (admitInto), with the holds it has there -> { said, holds, outside, mergeAfter, stays }: admitInto's
// line, and its holds as below, `stays` those left behind. Throws where one cannot go.
function joinQueue(q, tq, key, r, { dest, moving, landed }) {
  const held = capacityHold(q.tickets[key]) ? q.tickets[key].park : null;
  // The blockers a hold until release kept are read as the holds they are.
  const t = held?.until_release ? { ...q.tickets[key], held_by: held.held_by ?? null, held_outside: held.held_outside ?? null } : q.tickets[key];
  // Ticket `k` where that batch holds it, or will once this move is made, else undefined.
  const at = (k) => (moving.includes(k) ? q : tq).tickets[k];
  // Its merge holds on the person's steps go with it; a blocker in that batch is held behind there instead,
  // unless it is parked there as the person's step (labelPark), which nothing builds: it merges after that.
  // A step parked on a Person-input label makes what its build reads, so it stays a hold, as does one
  // triage called needed to build (blockerHold), as intake and plan-batch hold it.
  // A merge gate triage set on another ticket's code (triageGate) is lifted by that batch's pass only once
  // Done and landed, so it stays a gate there too while it is not held behind: Done in Jira, not yet merged.
  const own = (k) => (Array.isArray(r.blockers) ? r.blockers : []).find((x) => x?.key === k);
  const builds = (k) => !!own(k) && blockerHold(own(k), r, personStepLabels(), personInputLabels())?.needs === 'build';
  const gate = (k) => !!own(k) && triageGate(own(k), r, personStepLabels(), personInputLabels());
  const stepThere = (k) => personStepPark(at(k)) && !personInputPark(at(k)) && !builds(k);
  const there = (Array.isArray(r.blockers) ? r.blockers : []).filter((b) => b.category !== 'done' && at(b.key)).map((b) => b.key);
  const holds = there.filter((k) => !stepThere(k));
  const mergeAfter = [...new Set([...String(t.merge_after ?? '').split('|').filter((p) => p && (!at(p) || stepThere(p) || (gate(p) && !holds.includes(p)))), ...there.filter(stepThere)])];
  // Its own merge order (merge_order) does not go: that batch's base shares none of this one's files. An
  // entry on a Jira blocker it leaves behind, one triage judged it needs only to merge after (plan-batch's
  // mergeBehind), still holds its merge until that lands: Done in Jira and on the base (merge_after), as at
  // start, where the same blocker sits in held_by and goes with it. One merged here, or Done in Jira, may
  // not be on that base yet, so it still goes: that batch's pass lifts it once it is. One it is also held
  // behind to start (held_by) is left to the walk below, which keeps that start hold.
  for (const p of String(t.merge_order ?? '').split('|')) {
    if (p && p !== key && !at(p) && own(p) && !blockersOf(t).includes(p) && !mergeAfter.includes(p)) mergeAfter.push(p);
  }
  // Its holds go with it. One on a ticket in that batch is held behind there until it merges. A blocker
  // parked there as the person's step is a merge_after step already (above), or holds nothing once Done;
  // a hold on such a step that is no blocker stays a hold, since pass.mjs lifts an unlinked merge_after
  // step at once. A blocker left in this batch, or one in no batch, is held outside it, lifted by that batch's pass once Done in
  // Jira and on its base (a key its triage record does not list as a blocker, Done or not, is lifted at
  // once, so only those go). A hold on this batch's own files or spine means nothing there and stays
  // behind, as does one on a ticket here already finished. Any other hold is the person's, a key no
  // longer in any batch included, and refuses the move. Only held_by holds: a release clears it and
  // leaves held_outside behind, so held_outside only says which of its keys were outside.
  const blocking = new Set((Array.isArray(r.blockers) ? r.blockers : []).map((b) => b.key));
  const local = new Set([...String(t.collides_with ?? '').split('|'), q.spine, q.batch, q.epic].filter(Boolean));
  const wasOutside = String(t.held_outside ?? '').split('|').filter(Boolean);
  const outside = [];
  const stays = [];
  const theirs = [];
  for (const p of blockersOf(t)) {
    if (!p || p === key || [holds, outside, stays, theirs, mergeAfter].some((l) => l.includes(p))) continue;
    if (at(p)) { if (!(stepThere(p) && blocking.has(p)) && !childDone(at(p))) holds.push(p); }
    else if (landed.has(`${key} ${p}`)) continue;
    else if (wasOutside.includes(p) || blocking.has(p)) outside.push(p);
    else if (q.tickets[p] && childDone(q.tickets[p])) continue;
    else (local.has(p) ? stays : theirs).push(p);
  }
  if (theirs.length) throw new Error(`${key} is held behind ${theirs.join(', ')}, which ${theirs.length === 1 ? 'is not a blocker' : 'are not blockers'} of it in Jira, so ${batchWord(dest)} could not keep the hold: release it first. Nothing was moved`);
  const said = admitInto(tq, key, r, { state: dest.state, by: t.admitted_by ?? null, holds, outside, mergeAfter, holdSpine: true, pin: t.levers ?? null, approved: t.approved_lane_c ?? null,
    release: held ? { holder: held.holder, why: held.held_for } : null });
  return { said, holds, outside, mergeAfter, stays };
}

const [, , cmd, ...args] = process.argv;

const WRITES = ['init', 'add', 'adopt', 'takeover', 'admit', 'hold', 'set', 'local', 'set-batch', 'tap-merge', 'approve-batch', 'park', 'clears-when', 'gate-yes', 'requeue', 'handback', 'step-done', 'follow-ran', 'approve', 'reject', 'front', 'move', 'order', 'drop', 'merged', 'transfer', 'finish', 'withdraw'];

try {
if (!Object.hasOwn(QUEUE_COMMANDS, cmd ?? '')) throw new Error(unknownQueueCommand(cmd));
asPass = await readAsPass();
// requeue --end-paused ends a paused worker's live process first (endPaused), outside the queue lock.
if (cmd === 'requeue' && args.includes('--end-paused') && args[0] && existsSync(QUEUE)) endPaused(args[0]);
if (cmd === 'requeue' && args[0] && existsSync(QUEUE)) {
  const t = readQueue(QUEUE).tickets?.[args[0]];
  if (t?.state === 'running') {
    exitedPark = { key: args[0], session: t.session_id ?? null, park: exitedOnPark(t) };
    unstarted = { key: args[0], session: t.session_id ?? null, never: !exitedPark.park && neverCameUp(t) };
  }
}
// handback's gh read and git fetch can outlast another writer's wait for the queue lock, so they run
// first. So do those of a requeue (and the commands that requeue) of a ticket with a recorded PR.
if (['handback', 'requeue', 'step-done', 'reject'].includes(cmd) && args[0] && existsSync(QUEUE)) {
  const t = readQueue(QUEUE).tickets?.[args[0]];
  if (t?.worktree && existsSync(t.worktree) && (cmd === 'handback' || ownPr(t) != null)) {
    // A requeue moves only to its recorded PR: one found by naming the ticket may be another's.
    const pr = openPrOf({ key: args[0], pr: ownPr(t), repo: hereRepo(), worktree: t.worktree, naming: cmd === 'handback', view: asPass?.view });
    prePr = { key: args[0], worktree: t.worktree, branch: t.branch, recordedPr: ownPr(t), pr, fetchError: fetchPrHead({ worktree: t.worktree, pr }) };
  }
  const done = cmd === 'handback' && t ? doneOnOpenPr(t) : null;
  if (done != null && onUnlessOff(configValue('gap-places'))) {
    const { prView } = await import('./needs-you-mirror.mjs');
    const { v } = hereRepo() ? prView(hereRepo(), done, 'headRefOid,baseRefName,reviews', { fresh: true }) : { v: null };
    const root = () => { try { return repoRoot(); } catch { return null; } };
    const dir = t.worktree && existsSync(t.worktree) ? t.worktree : root();
    preReview = { ...gapPlacesAt(t, v, { logins: verdictLogins(), carry: ticketCarryIn(dir, t, v), gates: gateRows(configValues, gateReviewers) }), pr: done };
  }
}
// finish's gh read, like handback's, runs before the lock.
const finishAt = cmd === 'finish' ? args.indexOf('--pr') : -1;
if (cmd === 'finish') {
  const at = finishAt;
  const n = at < 0 ? '' : String(args[at + 1] ?? '');
  if (!args[0] || args[0].startsWith('--') || !/^[1-9][0-9]*$/.test(n)) throw new Error('usage: queue.mjs finish <TICKET> --pr <PR number>');
  try {
    finishPr = JSON.parse(execFileSync('gh', ['pr', 'view', n, ...(hereRepo() ? ['--repo', hereRepo()] : []), '--json', 'number,state,isDraft,headRefName,baseRefName,isCrossRepository'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch (e) { finishPr = { error: String(e.stderr ?? e.message ?? e).trim().split('\n').pop() }; }
  finishPr.n = n;
}
// So do transfer --chain's reads of what has landed on the base it moves to.
const transferArgs = () => args.filter((a) => !['--sibling', '--main-first', '--retarget', '--chain'].includes(a));
const landed = cmd === 'transfer' && args.includes('--chain') && transferArgs()[1] && existsSync(QUEUE) ? await landedThere(transferArgs()) : undefined;
if (WRITES.includes(cmd) || (cmd === 'backfill-holds' && !args.includes('--dry-run'))) lock();
// init must be able to repair a corrupt queue, and rebuild reads its own batch's queue (under its lock),
// so a corrupt current one must not stop it rebuilding another batch.
const q = cmd === 'init' ? empty() : cmd === 'rebuild' ? null : load();

switch (cmd) {
  case 'init': {
    // Stage 0 is the last point before triage: an orchestrator that cannot ask or run its monitors
    // would triage, then stall at Stage 3. A standing batch (intake.mjs) has no orchestrator to stall.
    // --standing --if-batch <name|none>, for intake: replace only the batch intake found finished, still
    // named so with every ticket done (or no queue for `none`), checked under this lock, and hand the new
    // batch to the supervisor in the same write, so a session's own init is never replaced or handed over.
    const standing = args.includes('--standing');
    const ifAt = args.indexOf('--if-batch');
    const name = args.find((a, i) => !a.startsWith('--') && (ifAt < 0 || i !== ifAt + 1));
    if (standing) {
      if (ifAt < 0) throw new Error('init --standing wants --if-batch <the batch it replaces, or none>');
      let cur = null;
      try { cur = existsSync(QUEUE) ? readQueue(QUEUE) : null; } catch { cur = { batch: null, tickets: {} }; }
      const rows = ownRows(cur);
      const any = rows.length > 0 || Object.keys(archivedOf(cur)).length > 0;
      const same = cur ? String(cur.batch) === args[ifAt + 1] && any && rows.every((t) => t.state === 'done') && !cur.base : args[ifAt + 1] === 'none';
      if (!same) throw new Error(`init --standing: the queue is batch ${cur?.batch ?? 'none'} now, not the finished ${args[ifAt + 1]}: left as it is`);
    }
    const dm = standing ? {} : sessionDefaultMode();
    if (dm.mode === 'dontAsk') {
      throw new Error(`${DONTASK_WARNING}. Set in ${dm.file}; remove it (run /desk-setup, which backs the file up first), restart the session, then init again`);
    }
    const fresh = empty();
    fresh.batch = name ?? new Date().toISOString().slice(0, 16);
    if (standing) fresh.supervised = true;
    // A merged ticket whose follow-on steps the person has not run yet (needs-you lists them from the
    // queue) moves into the new batch, so replacing the old one never drops them from the list. Marked
    // carried_from, it is no ticket of this batch: a queue holding only those is one not yet planned.
    let prev = null;
    try { prev = existsSync(QUEUE) ? readQueue(QUEUE) : null; } catch { prev = null; }
    // So does one whose post-merge criteria the pass has not made those steps yet (postMergeUnmade), from
    // a batch with no base: a base's child is gated on the base's promotion, which the new batch lacks.
    fresh.tickets = Object.fromEntries(Object.entries(prev?.tickets ?? {}).filter(([, t]) => followOnPending(t) || (!prev.base && postMergeUnmade(t)))
      .map(([k, t]) => [k, { ...t, carried_from: t.carried_from ?? prev.batch ?? null }]));
    fresh.version = versionOf(prev);
    // The old batch's archive goes aside with it, so the new batch finds none of its tickets by key.
    const archive = archivePath(QUEUE);
    if (existsSync(archive)) renameSync(archive, `${archive}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    save(fresh);
    // Batch notes record what workers learnt about *this* configuration. Carrying them
    // across batches propagates claims that a config change has since made false.
    //
    // But the resource rules are NOT a per-batch finding, and blanking them here is how a batch
    // ends up with workers that never learnt about the Jest cap or the test lock — pass.mjs folds
    // this file into every briefing, so a wipe is silent and total, and an uncapped worker can
    // take the VM to 18GB through that gap. So: back up, reset, then re-seed the
    // canonical header from the skill, which is version-controlled and edited in one place.
    // And never truncate under a live second batch: its workers still read this file.
    try {
      const state = stateDir();
      mkdirSync(state, { recursive: true });
      const notes = join(state, 'batch-notes.md');
      const header = join(skillsDir(), 'desk-autopilot', 'references', 'batch-notes-header.md');
      const seed = existsSync(header) ? `\n${readFileSync(header, 'utf8').trimEnd()}\n` : '';
      if (!seed) console.error(`WARNING: batch-notes header not found at ${header} — workers will not inherit the memory rules`);
      const other = liveOrchestrator();
      if (existsSync(notes) && other) {
        const cur = readFileSync(notes, 'utf8');
        if (seed && !cur.includes('## MEMORY')) writeFileSync(notes, `${cur.trimEnd()}\n${seed}`);
        console.error(`NOTE: another orchestrator (${other}) is live — batch-notes.md kept, not reset`);
      } else {
        if (existsSync(notes) && readFileSync(notes, 'utf8').trim()) {
          const bak = `${notes}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
          copyFileSync(notes, bak);
          console.log(`batch notes backed up to ${bak}`);
        }
        writeFileSync(notes, `# Batch notes\n${seed}\n`);
      }
    } catch { /* notes are advisory; never fail init over them */ }
    console.log(`queue initialised at ${QUEUE}`);
    break;
  }

  case 'add': {
    const [key, type = 'Bug', lane = '?'] = args;
    if (!key) throw new Error('usage: queue.mjs add <TICKET> [type] [lane]');
    // The key names files (logs, parks, briefings, worker settings): never a path.
    if (!SAFE_ID.test(key) || key.includes('..')) throw new Error(`'${key}' is not usable as a ticket id (letters, digits, . _ - only; no ..)`);
    if (Object.hasOwn(q.tickets, key)) { console.log(`${key} already in the queue (${q.tickets[key].state}) — not re-adding`); break; }
    const elsewhere = belongsElsewhere(key);
    if (elsewhere) throw new Error(elsewhere.why);
    q.tickets[key] = {
      key, type, lane, state: 'queued',
      worktree: null, branch: null, database: null, port: null,
      session_id: null, pid: null, base_sha: null, stage: null,
      park: null, log: null, result: null,
      levers: admissionPin(key, sizeOf(stateDir(), key), recordedDeal(q, key)),
      added_at: new Date().toISOString(),
    };
    save(q);
    // A ticket triage has a record for is still only queued: admit applies the record in place, and a
    // pass does once it has waited a pass interval.
    const recorded = existsSync(join(stateDir(), 'triage', `${key}.json`));
    console.log(`added ${key}${recorded ? `, queued: its triage record is not applied until queue.mjs admit ${key}, which a pass runs once it has waited a pass interval` : ''}`);
    break;
  }

  // A PR opened in the batch with no ticket (a fix for a flaky test it kept hitting, say) taken in as a
  // done ticket on that PR, so the merge driver merges it with the batch's tickets (by its branch), and
  // the pass and desk-q list it while it waits. The key is checked as a merge driver --tickets entry is.
  // One adopted with its ticket (--filed, a tracker key or issue-<n>) gets the pass's fix and review tries
  // on its branch like any batch PR; one with none is the person's to fix (desk-env.mjs adoptedTicketless).
  // takeover: the same, for a PR by another author than §1 GitHub handle, which the merge driver would not
  // merge: its head commit goes to a new branch <its branch>-takeover, a draft PR by the handle opens from
  // it with the same title and body and a line naming the PR it takes over, and that PR is adopted. The
  // original's close is the person's to approve, so it goes on needs-you as an ask naming both PRs. A PR by
  // the handle is adopted as adopt does, with no new branch.
  case 'adopt':
  case 'takeover': {
    const filed = args.includes('--filed');
    const [key, prArg] = args.filter((a) => a !== '--filed');
    if (!key || !/^[1-9][0-9]*$/.test(String(prArg ?? ''))) throw new Error(`usage: queue.mjs ${cmd} <TICKET> <PR number> [--filed]`);
    const nothing = cmd === 'takeover' ? 'nothing taken over' : 'nothing adopted';
    const kind = ticketKind(key);
    if (!kind.ok) throw new Error(kind.error);
    // A key in the tracker's pattern is a real ticket, which the merge driver moves to Done when the PR
    // merges: only the ticket filed for this PR, said so with --filed. A made-up one would close another.
    if (kind.kind === 'tracker' && !filed) throw new Error(`${key} is a tracker key, and the merge driver moves that ticket to Done when PR #${prArg} merges: give the PR an id from §4 Other work id patterns, or, if ${key} is the ticket filed for this PR, say so with --filed`);
    if (Object.hasOwn(q.tickets, key)) throw new Error(`${key} is already in the queue (${q.tickets[key].state}): ${cmd} takes a key no ticket has`);
    const elsewhere = belongsElsewhere(key);
    if (elsewhere) throw new Error(elsewhere.why);
    const repo = ghRepo();
    let pr;
    try {
      pr = JSON.parse(execFileSync('gh', ['pr', 'view', prArg, '--repo', repo, '--json', `number,state,headRefName,baseRefName,title,author${cmd === 'takeover' ? ',body,headRefOid' : ''}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
    } catch (e) { throw new Error(`gh could not read PR #${prArg} on ${repo} (${String(e.stderr ?? e.message).trim().split('\n').pop()}): ${nothing}`); }
    // gh's state is OPEN, CLOSED or MERGED: only an open one is taken in.
    if (pr.state !== 'OPEN') throw new Error(`PR #${prArg} is ${String(pr.state).toLowerCase()}, not open: ${nothing}`);
    const base = baseOf(q);
    if (pr.baseRefName !== base) throw new Error(`PR #${prArg} is on ${pr.baseRefName}, not this batch's base ${base}: the merge driver would not merge it, so ${nothing}`);
    // The merge driver lists only PRs by §1 GitHub handle.
    let handle = null;
    try { handle = githubHandle(); } catch { /* unset: the driver refuses to start, so it is not checked here */ }
    const login = pr.author?.login ?? null;
    if (cmd === 'adopt' && handle && login && login.toLowerCase() !== handle.toLowerCase()) throw new Error(`PR #${prArg} is by ${login}, and the merge driver merges only PRs by ${handle}: nothing adopted. queue.mjs takeover ${key} ${prArg}${filed ? ' --filed' : ''} takes it over on a branch and draft PR of ${handle}'s`);
    // takeover of a PR by anyone but the handle (an author gh cannot name included): a new branch and PR.
    const theirs = cmd === 'takeover' && handle && String(login ?? '').toLowerCase() !== handle.toLowerCase();
    const branch = theirs ? `${pr.headRefName}-takeover` : pr.headRefName;
    const owner = Object.values(q.tickets).find((t) => t.branch === branch);
    // A red-base repair recorded done (closed on a green read, say) whose branch holds the fix PR gives
    // the branch up: the fix is this PR now, and the done entry has nothing left to merge.
    const takeOver = !theirs && owner && owner.state === 'done' && isBaseRedKey(owner.key, base);
    if (owner && !takeOver) throw new Error(`PR #${prArg}'s branch ${branch} is already ${owner.key}'s: ${nothing}`);
    let original = null;
    if (theirs) {
      if (!/^[0-9a-f]{40}$/.test(String(pr.headRefOid ?? ''))) throw new Error(`gh gave no head commit for PR #${prArg}: ${nothing}`);
      const ghOpts = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };
      const why = (e) => String(e.stderr ?? e.message).trim().split('\n').pop();
      // The branch is made on GitHub at the PR's head, so no local clone needs the commit.
      try { execFileSync('gh', ['api', '-X', 'POST', `repos/${repo}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${pr.headRefOid}`], ghOpts); } catch (e) { throw new Error(`gh could not make branch ${branch} at PR #${prArg}'s head ${pr.headRefOid.slice(0, 12)} on ${repo} (${why(e)}): ${nothing}`); }
      const body = `${String(pr.body ?? '').trimEnd()}${pr.body ? '\n\n' : ''}Takes over #${pr.number}${login ? ` (by ${login})` : ''}.`;
      let url;
      try { url = execFileSync('gh', ['pr', 'create', '--repo', repo, '--base', base, '--head', branch, '--draft', '--title', pr.title, '--body', body], ghOpts).trim(); } catch (e) {
        let left = `, and branch ${branch} is left on GitHub: delete it before trying again`;
        try { execFileSync('gh', ['api', '-X', 'DELETE', `repos/${repo}/git/refs/heads/${branch}`], ghOpts); left = `, and branch ${branch} was deleted again`; } catch { /* kept: said so */ }
        throw new Error(`gh could not open a draft PR from ${branch} on ${repo} (${why(e)})${left}: ${nothing}`);
      }
      const n = url.match(/\/pull\/([1-9][0-9]*)\s*$/)?.[1];
      if (!n) throw new Error(`gh opened a PR from ${branch} on ${repo} but gave no PR number (${url || 'no output'}): ${nothing}; adopt that PR with queue.mjs adopt ${key} <its number>${filed ? ' --filed' : ''}`);
      original = { number: pr.number, login };
      pr = { number: Number(n), headRefName: branch, title: pr.title };
    }
    if (takeOver) { owner.branch = null; owner.updated_at = new Date().toISOString(); }
    const now = new Date().toISOString();
    q.tickets[key] = {
      key, type: 'Task', lane: '?', state: 'done',
      worktree: null, branch: pr.headRefName, database: null, port: null,
      session_id: null, pid: null, base_sha: null, stage: null,
      park: null, log: null, result: { pr: String(pr.number), summary: `adopted: ${pr.title}` }, adopted: true,
      // Adopted with the ticket filed for it: the pass sends its PR fix and review tries, on its branch.
      ...(filed || ticketedKind(kind) ? { adopted_ticket: true } : {}),
      ...(original ? { took_over: String(original.number) } : {}),
      added_at: now, updated_at: now,
    };
    save(q);
    if (takeOver) console.log(`${owner.key} is a done red-base repair, so it gave up its branch ${pr.headRefName}`);
    if (original) {
      const by = original.login ? ` by ${original.login}` : '';
      const ask = addAsk(repoStateOf(stateDir()), `Close PR #${original.number}${by}: draft PR #${pr.number} (${pr.headRefName}) takes it over at the same head commit, adopted as ${key}. Close #${original.number} with a comment naming #${pr.number}`, Date.now(), {
        contract: {
          blocked: `PR #${original.number} stays open beside PR #${pr.number}, which takes it over`,
          why_you: `PR #${original.number} is${by || ' by another author'}, and closing someone else's PR is yours to approve`,
          recommendation: `gh pr close ${original.number} --repo ${repo} --comment "Taken over by #${pr.number}."`,
          if_silent: `#${original.number} stays open; the merge driver merges only #${pr.number}`,
        },
      });
      console.log(`${key} took over PR #${original.number}${by}: its head is on ${pr.headRefName}, and draft PR #${pr.number} opened from it with the same title and body`);
      console.log(`needs-you ask:${ask.id}: close PR #${original.number}, naming PR #${pr.number}; it is yours to approve`);
    }
    const tries = !adoptedTicketless(q.tickets[key]) ? `, and the pass sends it fix and review tries on ${pr.headRefName} as it does any batch PR` : `; with no ticket, no worker takes it, so what its review or checks find is yours to fix on the PR`;
    console.log(`${key} adopted PR #${pr.number} (${pr.headRefName} into ${base}): the merge driver merges it with the batch's tickets, and the pass and desk-q list it until it does${tries}`);
    break;
  }

  // Hold a ticket behind blockers (a dependency added mid-batch, or a collision chain), recorded so
  // pass.mjs keeps the batch alive and the merge driver releases it once every blocker has merged.
  // --for <reason> [--by <who>]: a capacity hold behind no blocker (queue-writer.mjs holdForCapacity),
  // which only `release` ends.
  case 'hold': {
    if (args.includes('--for') && (args.includes('--until') || args.includes('--reason'))) throw new Error(`hold --for (released by queue.mjs release) and hold --until (released by the pass) are two holds: give one. ${CAPACITY_USAGE}, or ${HOLD_UNTIL_USAGE}`);
    if (args.includes('--for')) {
      const flag = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
      const at = new Set(['--for', '--by'].flatMap((f) => (args.includes(f) ? [args.indexOf(f), args.indexOf(f) + 1] : [])));
      const [key, ...extra] = args.filter((_, i) => !at.has(i));
      if (!key || extra.length || (args.includes('--by') && !String(flag('--by') ?? '').trim())) throw new Error(CAPACITY_USAGE);
      const said = holdForCapacity(ticket(q, key), flag('--for'), flag('--by'));
      save(q);
      console.log(said);
      break;
    }
    if (args.includes('--until') || args.includes('--reason')) { holdUntil(q, args); break; }
    const [key, ...blockers] = args;
    const preds = blockers.flatMap((b) => b.split(/[,|]/)).filter(Boolean);
    if (!key || !preds.length) throw new Error(`usage: queue.mjs hold <TICKET> <BLOCKER> [<BLOCKER> ...], or ${HOLD_UNTIL_USAGE}, or ${CAPACITY_USAGE}`);
    const t = ticket(q, key);
    if (capacityHold(t)) throw new Error(`${key} is ${capacityText(t)}: release it before holding it behind a blocker. Nothing written`);
    if (untilHeld(t)) throw new Error(`${key} is ${untilWords(untilHeld(t))}: let it start (queue.mjs set ${key} state=triaged park=null held_until=null held_reason=null) before holding it behind a blocker`);
    // An archived blocker is found as done, and the merge driver releases a hold on it as on any merged one.
    for (const p of preds) { found(q, p); if (p === key) throw new Error(`${key} cannot be held behind itself`); }
    // One already waiting behind it, to start (held_by) or to merge (merge_order), would wait for it while it
    // waits for that one: neither would ever merge.
    const behind = heldBehindOf(q, key, { merges: true });
    const loops = preds.filter((p) => behind.has(p));
    if (loops.length) throw new Error(`${key} cannot be held behind ${loops.join(', ')}, which ${loops.length === 1 ? 'waits' : 'wait'} behind it to start or to merge: release ${loops.length === 1 ? 'it' : 'them'} from ${key} first (held_by, merge_order)`);
    // A triage park (lane, size, design, the person's step) keeps its park, its holds in held_by beside
    // it, so no release can send it to a worker. Any other park of its own would lose its question.
    const keeps = !isHeld(t) && triagePark(t);
    if (t.state === 'parked' && !isHeld(t) && !keeps) throw new Error(`${key} is parked for its own reason (${t.park?.question ?? '?'}): a hold would let a release send it to a worker`);
    if (['running', 'done', 'failed'].includes(t.state)) throw new Error(`${key} is ${t.state}: too late to hold it`);
    // A release sets state=triaged, so only a ticket that is triaged (or already held) may be held.
    if (t.state === 'queued') throw new Error(`${key} has not been triaged: triage it and \`queue.mjs admit\` it before holding it`);
    // A date hold waits behind its blockers: once they release it, the pass reads its label again.
    if (dateHeld(t)) t.held_label = null;
    const all = [...new Set([...blockersOf(t), ...preds])];
    t.held_by = all.join('|');
    // A hold named here is the person's, not a shared file's: a parked holder's file-claim release
    // (pass/parks.mjs decideClaimRelease) lifts only the overlap_held ones.
    if (t.overlap_held) t.overlap_held = String(t.overlap_held).split('|').filter((k) => k && !preds.includes(k)).join('|') || null;
    t.state = 'parked';
    if (!keeps) t.park = heldPark(all);
    t.updated_at = new Date().toISOString();
    save(q);
    console.log(keeps ? `${key} held behind ${all.join(', ')}, beside its own park (${t.park.question})` : `${key} held behind ${all.join(', ')}`);
    break;
  }

  // Ends a capacity hold (hold --for), back to the state it was held from.
  case 'release': {
    const [key, ...extra] = args;
    if (!key || extra.length) throw new Error('usage: queue.mjs release <TICKET>   (ends a hold --for, or a hold behind blockers that have all merged)');
    const t = ticket(q, key);
    const said = capacityHold(t) ? releaseCapacity(t, undefined, stillBehind(q)) : releaseMergedHold(q, t);
    save(q);
    console.log(said);
    break;
  }

  // Add one triaged ticket mid-batch, from its triage record, the way plan-batch seeds one: a blocker
  // the user asked to add, a split-off child. Never re-run plan-batch with AUTOPILOT_WRITE_QUEUE for
  // this: it resets every ticket's state.
  case 'admit': {
    // --by names who admitted it, where that is not the orchestrator: `intake` for standing intake.
    // --hold holds it behind blockers in this batch in the same write, so no pass sees it runnable first.
    // Sharing a file holds nothing here: pass.mjs's per-file budget decides at spawn time.
    // --hold-spine holds it behind this feature batch's spine until done, and its epic while that waits on its plan. --hold-outside holds
    // it behind blockers in no batch, which pass.mjs lifts once each is Done and on the batch's base.
    // --hold-merge records blockers in no batch that are the person's steps as merge_after: it is built
    // as any other ticket, and the merge driver holds its PR until pass.mjs reads each step Done.
    // --until-release holds it, blockers and all, until `release`: no pass, blocker or merge starts it.
    // --approved-lane-c takes the Decisions line that approves a lane C ticket, as intake.mjs read it.
    const [key] = args;
    const by = args.includes('--by') ? args[args.indexOf('--by') + 1] : null;
    if (!key || !SAFE_ID.test(key) || key.includes('..') || (args.includes('--by') && !SAFE_ID.test(by ?? ''))) throw new Error('usage: queue.mjs admit <TICKET> [--by <who>] [--hold <BLOCKER>[,<BLOCKER>...]] [--hold-outside <BLOCKER>[,<BLOCKER>...]] [--hold-merge <STEP>[,<STEP>...]] [--hold-spine] [--queued] [--until-release] [--approved-lane-c "<Decisions line>"]   (after triage.sh <TICKET>)');
    const approved = args.includes('--approved-lane-c') ? String(args[args.indexOf('--approved-lane-c') + 1] ?? '') : null;
    if (approved != null && !approvesLaneC(approved)) throw new Error(`admit --approved-lane-c wants the ticket's Decisions line that approves it (${APPROVAL_FORM}), not "${approved}"`);
    const listArg = (flag) => (args.includes(flag) ? String(args[args.indexOf(flag) + 1] ?? '').split(/[,|]/).filter(Boolean) : []);
    const holds = listArg('--hold');
    if (args.includes('--hold') && !holds.length) throw new Error('admit --hold wants the blockers, comma-separated');
    for (const p of holds) { found(q, p); if (p === key) throw new Error(`${key} cannot be held behind itself`); }
    const outside = listArg('--hold-outside');
    if (args.includes('--hold-outside') && !outside.length) throw new Error('admit --hold-outside wants the blockers, comma-separated');
    for (const p of outside) {
      if (!SAFE_ID.test(p) || p === key) throw new Error(`admit --hold-outside: ${p} is not a blocker of ${key}`);
      if (q.tickets[p]) throw new Error(`${p} is in this batch: hold ${key} behind it with --hold`);
    }
    const mergeAfter = listArg('--hold-merge');
    if (args.includes('--hold-merge') && !mergeAfter.length) throw new Error('admit --hold-merge wants the steps, comma-separated');
    for (const p of mergeAfter) {
      if (!SAFE_ID.test(p) || p === key || outside.includes(p) || holds.includes(p)) throw new Error(`admit --hold-merge: ${p} is not a step ${key} merges after`);
      // One in this batch is a step only once it is parked as the person's (labelPark): nothing builds it.
      // One parked on a Person-input label makes what the build reads: it holds the build instead.
      if (q.tickets[p] && (!personStepPark(q.tickets[p]) || personInputPark(q.tickets[p]))) throw new Error(`${p} is in this batch: hold ${key} behind it with --hold`);
    }
    let was = Object.hasOwn(q.tickets, key) ? q.tickets[key] : null;
    // One done by another ticket's PR, with no work of its own, starts over as a new entry, live or archived.
    const over = closedByOther(q.tickets[key]) != null ? q.tickets[key] : null;
    if (over) { delete q.tickets[key]; was = null; }
    if (was && was.state !== 'queued') throw new Error(`${key} is already in the queue (${was.state})`);
    // --queued: only an entry still queued, read under the lock, so one dropped since the caller read it stays dropped.
    if (!was && args.includes('--queued')) throw new Error(`${key} is no longer queued: nothing admitted`);
    const recPath = join(stateDir(), 'triage', `${key}.json`);
    if (!existsSync(recPath)) throw new Error(`no triage record for ${key}: run triage.sh ${key} first`);
    console.log(await admitRecorded(q, key, { was, over, by, holds, outside, mergeAfter, holdSpine: args.includes('--hold-spine'), release: args.includes('--until-release') ? { holder: by } : null, approved: approved && { by, at: new Date().toISOString(), line: approved } }));
    break;
  }

  // Run by hand, once, on a queue whose lane, size and design parks carry no held_by: each gains the
  // holds its blockers give it (missingHolds), beside a park left as it is. --dry-run prints them and
  // writes nothing. A park that already has held_by is never touched, so a rerun changes nothing.
  case 'backfill-holds': {
    const dry = args.includes('--dry-run');
    if (args.some((a) => a !== '--dry-run')) throw new Error('usage: queue.mjs backfill-holds [--dry-run]');
    // Loaded here alone: intake.mjs pulls in modules no other queue.mjs command needs.
    const { holdsFor } = await import('./intake.mjs');
    const found = missingHolds(q, holdsFor);
    const lines = [];
    for (const { key, holds, outside, cycles, failed, park } of found) {
      const skipped = `${cycles.length ? ` (not behind ${cycles.join(', ')}, which ${cycles.length === 1 ? 'waits' : 'wait'} behind it)` : ''}${failed.length ? ` (not behind ${failed.join(', ')}, which failed in the batch, so nothing would release the hold: requeue or drop ${failed.length === 1 ? 'it' : 'them'}, then hold ${key} with queue.mjs hold if it still needs ${failed.length === 1 ? 'it' : 'them'})` : ''}`;
      if (!holds.length) { lines.push(`${key}: no hold to add${skipped}`); continue; }
      const out = outside.length ? ` (${outside.join(', ')} outside the batch)` : '';
      lines.push(`${key}: ${dry ? 'would hold' : 'held'} behind ${holds.join(', ')}${out}, beside its own park (${park})${skipped}`);
      if (dry) continue;
      const t = q.tickets[key];
      t.held_by = holds.join('|');
      if (outside.length) t.held_outside = [...new Set([...String(t.held_outside ?? '').split('|').filter(Boolean), ...outside])].join('|');
      t.updated_at = new Date().toISOString();
    }
    // Every save is a new version, so a run that adds nothing writes nothing.
    if (!dry && found.some((f) => f.holds.length)) save(q);
    console.log(lines.length ? lines.join('\n') : `no lane, size or design park is missing a hold${dry ? '' : ': nothing changed'}`);
    if (dry && found.some((f) => f.holds.length)) console.log('dry run: nothing changed. Run it again without --dry-run to add these holds');
    break;
  }

  // Move one ticket from this batch to another running batch in the repo (one admitted to the wrong
  // base), holding both queue locks: out of this queue, and into that one from its triage record.
  // --base <branch>: into the batch running on that feature branch, or one started there for it alone
  // (batches.mjs batchOnBase) and handed to the supervisor as it takes the ticket, which only §3
  // autopilot-workers yes allows, as for admit --base; a batch started here is taken back if the move is
  // refused.
  // --retarget: a ticket with an open PR desk opened goes too, its PR moved onto that batch's base (transfer).
  // --chain: the unstarted tickets held behind it go with it, in the same write, or nothing moves (transfer).
  case 'transfer': {
    const [key, to, branch] = transferArgs();
    const chain = args.includes('--chain');
    const sibling = args.includes('--sibling');
    const mainFirst = args.includes('--main-first');
    const retarget = args.includes('--retarget');
    if (!key || !to || (to === '--base' && !branch)) throw new Error('usage: queue.mjs transfer <TICKET> <batch | standing | --base <branch>> [--sibling | --main-first | --chain] [--retarget]');
    if (chain && (sibling || mainFirst)) throw new Error('queue.mjs transfer: --chain goes with neither --sibling nor --main-first. Nothing was moved');
    if (mainFirst && (sibling || !/^standing$/i.test(to))) throw new Error('queue.mjs transfer: --main-first moves a ticket into the standing batch only, without --sibling. Nothing was moved');
    if (to !== '--base') { console.log(transfer(q, key, to, { sibling, mainFirst, retarget, chain, landed })); break; }
    ticket(q, key);
    // Starting one hands it to the supervisor with no plan approval, which needs what admit --base needs.
    const grant = permission('autopilot-workers');
    const b = batchOnBase(branch, { mayStart: grant === 'yes', cannot: `starting one without a plan approval needs config §3 ${permissionKey('autopilot-workers')} to be "yes" (it is "${grant}")` });
    if (b.why) throw new Error(`${key} not moved onto ${branch}: ${b.why}. Nothing was moved`);
    let said;
    try { said = transfer(q, key, b.name, { sibling, retarget, handOver: b.started, chain, landed }); } catch (e) { if (b.started) settleStarted(b); throw e; }
    if (b.started) clearStartMark(b);
    console.log(b.started ? `${said}; batch ${b.name} was ${b.adopted ? 'left unsupervised by a cut-off start, taken over' : `started on ${b.base} for it`} and handed to the supervisor` : said);
    break;
  }

  // The batches a ticket here could be moved into, as transfer judges them: JSON [{name, base}], the
  // standing batch's name null.
  case 'running': {
    console.log(JSON.stringify(otherRunning().map((b) => ({ name: b.name ?? null, base: b.base }))));
    break;
  }

  // --unless <field>=<value>: written only while the ticket's field, read under the lock, is not that
  // value. The pass's state=running write passes --unless state=done, so a try withdrawn (withdraw) after
  // the pass read it as waiting is never marked running, and no worker starts.
  // --if <path>=<value>: written only while the ticket's value at that dotted path, read under the lock,
  // is that value (an empty value: absent or null). needs-you's resume on a claimed park clears only the
  // claim it read (--if park.claim.session=<id> --if park.claim.at=<at>), so a session that claimed the
  // park since keeps its claim, and puts one back only on a park still unclaimed (--if park.claim=).
  // --merged: the caller has confirmed every blocker it clears merged (the merge driver's release reads
  // GitHub's merged PRs, which the queue can trail), so the warning about unmerged ones is not printed.
  case 'set': {
    const [key, ...rest] = args;
    const unless = [], only = [], pairs = [];
    let confirmed = false;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--unless') { unless.push(String(rest[++i] ?? '')); continue; }
      if (rest[i] === '--if') { only.push(String(rest[++i] ?? '')); continue; }
      if (rest[i] === '--merged') { confirmed = true; continue; }
      pairs.push(rest[i]);
    }
    const t = ticket(q, key);
    for (const u of unless) {
      const eq = u.indexOf('=');
      if (eq < 1) throw new Error(`set --unless wants <field>=<value>, not "${u}"`);
      const field = u.slice(0, eq), value = u.slice(eq + 1); // cut-ok: to an '=''s position
      if (String(t[field] ?? '') === value) throw new Error(`${key}'s ${field} is ${value} now, so it is not written (--unless ${u}): ${pairs.join(' ')}`);
    }
    for (const u of only) {
      const eq = u.indexOf('=');
      if (eq < 1) throw new Error(`set --if wants <path>=<value>, not "${u}"`);
      const path = u.slice(0, eq), value = u.slice(eq + 1); // cut-ok: to an '=''s position
      const now = path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), t);
      const shown = now != null && typeof now === 'object' ? JSON.stringify(now) : String(now ?? '');
      if (shown !== value) throw new Error(`${key}'s ${path} is ${shown || 'unset'} now, so it is not written (--if ${u}): ${pairs.join(' ')}`);
    }
    const held = unmergedBlockers(q, t, blockersOf(t));
    const freed = applySet(t, pairs);
    save(q);
    console.log(`${key}: ${pairs.join(' ')}${freed}`);
    // A release still goes ahead past blockers that have not merged; it names them.
    const open = confirmed ? [] : held.filter((p) => !blockersOf(t).includes(p));
    if (open.length) console.error(`warning: ${key} is no longer held behind ${open.join(', ')}, which ${open.length === 1 ? 'has' : 'have'} not merged yet`);
    break;
  }

  // `local <KEY> [--reason <why>]`: `set <KEY> location=local [pinned=<why>]`, which pins it to this
  // computer until `location=auto` (queue-writer.mjs LOCATIONS). `--reason login-trust:<login>` says
  // the pin stands only while that login has not trusted the checkout: the pass clears it once it has
  // (pass/shared.mjs trustPinned). A pin with no reason, or any other, is the person's to clear.
  case 'local': {
    const ri = args.indexOf('--reason');
    const reason = ri >= 0 ? args[ri + 1] : null;
    if (ri >= 0 && !reason) throw new Error('usage: queue.mjs local <TICKET> [--reason <why>]');
    const [key] = ri >= 0 ? args.filter((_, i) => i !== ri && i !== ri + 1) : args;
    if (!key) throw new Error('usage: queue.mjs local <TICKET> [--reason <why>]');
    applySet(ticket(q, key), ['location=local', ...(reason ? [`pinned=${reason}`] : [])]);
    save(q);
    console.log(`${key}: location=local${reason ? ` pinned=${reason}` : ''} (pinned to this computer; queue.mjs set ${key} location=auto clears it)`);
    break;
  }

  // --claimed-by <session id>: an interactive session works the ticket. Each pass releases it to a worker
  // once that session has been idle past config §3b "Release idle claims after (hours)" (claims.mjs).
  case 'park': {
    const at = args.indexOf('--claimed-by');
    const session = at < 0 ? null : args[at + 1];
    const [key, ...more] = at < 0 ? args : args.filter((_, i) => i !== at && i !== at + 1);
    if (at >= 0 && !SESSION_ID.test(session ?? '')) throw new Error('usage: queue.mjs park <TICKET> --claimed-by <session id> [<question>]');
    const { question, kind, lacks, act } = parkArgs(more);
    const rest = question ? [question] : [];
    // A session name, or a session from another computer, has no transcript to read idleness from.
    if (session && !transcriptOf(session)) throw new Error(`no transcript for session ${session} under ${projectsDirs().join(' or ')}: --claimed-by wants the session id of a session on this computer`);
    const t = ticket(q, key);
    const now = new Date().toISOString();
    if (!session && capacityHold(t)) throw new Error(`${key} is ${capacityText(t)}: a park would end that hold. Nothing written`);
    if (session && (isHeld(t) || spinePark(t))) throw new Error(`${key} is parked by the orchestrator (${t.park.question}): only its release or approval settles it, so it cannot be claimed`);
    // A park already there keeps its question, which the requeue guards read (a lane D design, a size,
    // a dependency cycle), so an idle release can never send it to a worker those guards would refuse.
    if (session && t.state === 'parked' && rest.length) throw new Error(`${key} is already parked (${t.park?.question ?? '?'}): claim it with no question, which keeps that one`);
    const kept = session && t.state === 'parked' && t.park ? t.park : null;
    t.state = 'parked';
    t.park = kept ? { ...kept, claim: { session, at: now } }
      : { ...newPark(question || (session ? claimQuestion(session) : ''), now, kind, lacks, act),...(session ? { claim: { session, at: now } } : {}) };
    save(q);
    console.log(session ? `${key} parked, claimed by session ${session}` : `${key} parked`);
    break;
  }

  // What clears a parked ticket's park (clears-when.mjs), so a pass can settle it without a model.
  case 'clears-when': {
    const [key, ...rest] = args;
    if (!key || !rest.length) throw new Error(`usage: queue.mjs clears-when <TICKET> <${CLEARS_WHEN_FORMS}>, or clears-when --check "<condition>"`);
    const t = ticket(q, key);
    if (t.state !== 'parked' || isHeld(t)) throw new Error(`${key} is not parked for its own reason (state ${t.state}), so it has no park to clear`);
    refuseLeft(t, key, 'given a condition to clear on');
    const p = parseClearsWhen(rest.join(' '), { here: hereRepo() });
    if (!p.ok) throw new Error(p.why);
    const circular = ownDraftWhy(p.cond, { ...t, key });
    if (circular) throw new Error(`${circular}. Nothing was recorded`);
    const w = withQuestion(p.cond, t.park?.question, { state: stateDir() });
    if (!w.ok) throw new Error(`${w.why}. Nothing was recorded`);
    t.park.clears_when = w.cond;
    t.updated_at = new Date().toISOString();
    save(q);
    console.log(`${key}: its park clears when ${describeCond(w.cond)}${personClears(w.cond, t.park?.question) ? ', which the person makes, so the park is still put to them' : ''}`);
    break;
  }

  // The person said yes to the live read or host action a park the ask gate asked on waits for: its
  // gate is released, so the pass's own loop runs that step with its usual checks (batch-state.mjs
  // waitingOnRead) and requeues the ticket with its output. A requeue would only park on the same step
  // again, asked again. Only for that park, and only once the person has answered since it parked; a
  // no is `clears-when <TICKET> none`, which leaves the park theirs.
  case 'gate-yes': {
    const [key] = args;
    if (!key) throw new Error('usage: queue.mjs gate-yes <TICKET>');
    const t = ticket(q, key);
    if (t.state !== 'parked' || isHeld(t)) throw new Error(`${key} is not parked for its own reason (state ${t.state}), so it has no gate to release`);
    refuseLeft(t, key, 'given a gate release');
    if (t.park?.claim?.session) throw new Error(`${key}'s park is claimed by session ${t.park.claim.session}: its session settles it`);
    const kind = t.park?.clears_when?.kind;
    if (!t.park?.gate?.asked) throw new Error(`${key}'s park is not one the ask gate asks on, so there is no gate to release`);
    if (!passRuns(kind)) throw new Error(`${key}'s park waits on ${kind ?? 'no recorded condition'}, not a live read or host action a pass runs: act on the answer as for any other park`);
    if (installPark(t)) throw new Error(`${key}'s park asks to add packages, which only the person's own yes to it allows (answer.mjs), so its gate stays asked`);
    const since = t.park.since;
    // decider.mjs answered(): the same test presort makes before it hands this park to a session.
    if (!since || !answered(stateDir(), { ticket: key, at: since })) throw new Error(`${key} has no answer from the person since its park${since ? ` (${since})` : ''}, so its gate stays asked`);
    const now = new Date().toISOString();
    t.park.gate = { ...t.park.gate, asked: false, yes_at: now };
    t.updated_at = now;
    save(q);
    console.log(`${key}: the person's yes releases its ask gate, so the next pass runs the ${kind === HOST_ACTION ? 'host action' : 'live read'} its park waits on and requeues it with the output`);
    break;
  }

  case 'requeue': {
    const [key] = args;
    if (!key || key.startsWith('--')) throw new Error('usage: queue.mjs requeue <TICKET> [--fresh] [--end-paused]');
    const line = requeue(q, key, { fresh: requeueFresh, movedOff: args.includes('--end-paused') });
    const m = q.tickets[key]?.login_moved;
    // A move's stage, WIP commit and handoff lead its line, which pass.mjs's move-login reports.
    const head = `${key} requeued: `;
    console.log(m && line.startsWith(head) ? `${head}${moveText(m)}; ${line.slice(head.length)}` : line);
    break;
  }

  case 'stop': {
    const [key, ...rest] = args;
    const opt = (f) => { const i = rest.indexOf(f); return i < 0 ? null : rest[i + 1] ?? ''; };
    const why = opt('--why'), session = opt('--session');
    const known = rest.every((a, i) => i % 2 === 1 || a === '--why' || a === '--session');
    if (!key || !known || rest.length % 2 || why === '' || session === '') throw new Error('usage: queue.mjs stop <TICKET> [--why "<why it was stopped>"] [--session <the session id it must still run>]');
    console.log(stop(key, why, session));
    break;
  }

  case 'handback': {
    const [key, ...rest] = args;
    const note = rest.join(' ').trim();
    if (!key || !note) throw new Error('usage: queue.mjs handback <TICKET> "<what the person did, or, for a done ticket on an open PR, what its fix try is to fix>"');
    console.log(handback(q, key, note));
    break;
  }

  case 'finish': {
    console.log(finish(q, args[0], finishPr.n, finishPr));
    break;
  }

  case 'withdraw': {
    const [key, ...rest] = args;
    const why = rest.join(' ').trim();
    if (!key || !why) throw new Error('usage: queue.mjs withdraw <TICKET> "<why: what settled it, and where>"');
    console.log(withdraw(q, key, why));
    break;
  }

  case 'step-done': {
    const [key] = args;
    if (!key) throw new Error('usage: queue.mjs step-done <TICKET>');
    console.log(stepDone(q, key));
    break;
  }

  // The follow-on steps the person settled, by running them or on the PR's own evidence (needs-you's done on a follow item), each by its text and gate
  // (`after`, none for the merge): each leaves follow_on, read here under the lock so a step written since
  // needs-you read it is kept, and with none left the item is recorded settled (follow_on_done=<at>).
  case 'follow-ran': {
    const [key, json, at] = args;
    let ran;
    try { ran = JSON.parse(json ?? ''); } catch { ran = null; }
    if (!key || !Array.isArray(ran) || !ran.length || ran.some((s) => typeof s?.step !== 'string') || !at) throw new Error('usage: queue.mjs follow-ran <TICKET> <JSON array of {step, after}> <ISO time>');
    const t = ticket(q, key);
    const { left, fields } = settleSteps(t.follow_on, ran, at);
    if (fields.length) applySet(t, fields);
    save(q);
    console.log(`${key}: ${ran.length} follow-on ${ran.length === 1 ? 'step' : 'steps'} recorded done${left.length ? `, ${left.length} kept` : ''}`);
    break;
  }

  // A finished feature spine whose specs passed pass.mjs's check, approved by the person: the spine is
  // done, its PR leaves draft (§3 pr-ready), and it merges under the batch's merge rules, after which
  // what is held behind it is released. answer.mjs never un-parks; this is the orchestrator's decision.
  // --relayed-from <session>: the approval came relayed from that session, not from the person (wait-graph relay).
  case 'approve': {
    const [key] = args;
    const ri = args.indexOf('--relayed-from');
    const relayedFrom = ri < 0 ? null : String(args[ri + 1] ?? '').trim();
    if (!key || key.startsWith('--') || relayedFrom === '') throw new Error('usage: queue.mjs approve <SPINE> [--relayed-from <session>]');
    const t = ticket(q, key);
    const sp = spinePark(t);
    if (sp === 'specs') throw new Error(`${key}'s specs failed the check (${(t.spine_check?.problems ?? []).join('; ')}): no approval. Send it back: queue.mjs reject ${key} "<what to fix>"`);
    if (sp !== 'approval' || t.spine_check?.ok !== true) throw new Error(`${key} is not a feature spine waiting for approval (state ${t.state}${t.park?.question ? `: ${t.park.question}` : ''})`);
    const pr = t.result?.pr;
    if (pr == null) throw new Error(`${key} records no PR to approve`);
    Object.assign(t, { state: 'done', park: null, approved: true, approved_at: new Date().toISOString(), approved_relayed_from: relayedFrom, updated_at: new Date().toISOString() });
    save(q);
    const held = Object.values(q.tickets).filter((x) => isHeld(x) && blockersOf(x).includes(key)).map((x) => x.key);
    const after = held.length ? `${held.join(', ')} ${held.length > 1 ? 'are' : 'is'} released once it merges` : 'nothing is held behind it';
    const repo = ghRepo();
    const lines = [`${key} approved: the spine is done`];
    let needsPerson = false;
    const undraft = readyPromotion(pr, repo, { what: `undrafted spine ${key}'s PR #${pr}`, ticket: key });
    if (undraft.ready) {
      wakeMergeDriver(stateDir());
      lines.push(`PR #${pr} is ready for review`);
    } else {
      needsPerson = true;
      lines.push(undraft.note);
    }
    const merger = spineMerger(q);
    if (merger.driver) {
      lines.push(`the merge driver merges PR #${pr} once it is green; ${after}`);
    } else {
      needsPerson = true;
      lines.push(`${merger.rows}: merge PR #${pr} yourself once it is green, ${pinnedMerge(pr, repo)}; ${after}`);
    }
    console.log(lines.join('\n'));
    if (needsPerson) process.exitCode = EXIT.SHOW_PERSON;
    break;
  }

  // The person rejects the spine's specs, or a spine whose specs failed the check is sent back: the note
  // goes into its briefing as a binding answer and the spine is requeued for a new worker. Nothing held
  // behind it is released.
  case 'reject': {
    const [key, ...rest] = args;
    const note = rest.join(' ').trim();
    if (!key || !note) throw new Error('usage: queue.mjs reject <SPINE> "<the note>"');
    const t = ticket(q, key);
    if (!spinePark(t)) throw new Error(`${key} is not a feature spine parked for approval (state ${t.state})`);
    const pr = t.result?.pr;
    // After the requeue, which may re-point the ticket to its PR's branch: the note names the one its worker is on.
    const msg = requeue(q, key);
    const text = `The person sent this spine's acceptance specs back: ${note}` +
      (pr != null ? `\nYour PR #${pr} on ${t.branch} stays open and in draft: fix the specs on that branch and push, rather than opening another PR.` : '');
    saveAnswer(stateDir(), key, text, new Date().toISOString());
    console.log(`${key} sent back with the note in its briefing; ${msg}`);
    break;
  }

  // --if-promotion-pr <n|none>: written only while the batch has a promotion record whose PR, read under
  // the lock, is <n> (`none`: no PR number). The merge driver's owner writes pass the PR it read, so one
  // landing after the promotion was reset or replaced never recreates a record the pass would not open over.
  case 'set-batch': {
    const ifAt = args.indexOf('--if-promotion-pr');
    if (ifAt >= 0) {
      const want = String(args[ifAt + 1] ?? '');
      const p = q.promotion;
      const now = p && typeof p === 'object' ? String(p.pr ?? 'none') : null;
      if (now !== want) throw new Error(`the batch's promotion is ${now == null ? 'not recorded' : `PR ${now}`} now, not ${want}, so it is not written (--if-promotion-pr ${want}): ${args.filter((_, i) => i !== ifAt && i !== ifAt + 1).join(' ')}`);
      args.splice(ifAt, 2);
    }
    const was = structuredClone(q.promotion);
    applySetBatch(q, args, setBase);
    save(q);
    wakePromoted(QUEUE, was, q.promotion);
    console.log(`batch: ${args.join(' ')}`);
    break;
  }

  // The merge driver, for a green PR the batch's tap approval does not cover at its head (standing.mjs):
  // kept in `merge_tap` until the person approves, so needs-you shows the batch's PRs as one item. A
  // PR whose head moved is kept at its new head; another target starts the list again.
  case 'tap-merge': {
    const [pr, sha, target] = args;
    if (!/^\d+$/.test(pr ?? '') || !/^[0-9a-f]{40}$/i.test(sha ?? '') || !target) throw new Error('usage: queue.mjs tap-merge <PR> <40-hex head sha> <target branch>');
    const was = q.merge_tap?.target === target ? q.merge_tap : null;
    if (was?.heads?.[pr] === sha) { console.log(`#${pr} already waits for the batch's tap at ${sha.slice(0, 9)}`); break; }
    q.merge_tap = { since: was?.since ?? new Date().toISOString(), batch: q.batch ?? null, target, heads: { ...(was?.heads ?? {}), [pr]: sha } };
    save(q);
    console.log(`#${pr} waits for the batch's tap at ${sha.slice(0, 9)} into ${target}`);
    break;
  }

  // The person's one tap (needs-you.mjs approve-batch): approved.merge pins the batch, the target and
  // each PR's head `merge_tap` holds, kept beside heads approved before for the same target. With
  // --shown, the approval is refused unless `merge_tap` still holds exactly what the item showed
  // (standing.mjs shownOf), so a PR added since is never approved unseen.
  case 'approve-batch': {
    const at = args.indexOf('--shown');
    const shown = at >= 0 ? args[at + 1] : null;
    if (!shown) throw new Error('usage: queue.mjs approve-batch --shown <target>:<pr>@<sha>,… (what the person was shown)');
    const tap = q.merge_tap;
    const waiting = tapDue(q);
    if (!tap?.target || !waiting.length) throw new Error('no PR of this batch is waiting for a tap to merge');
    const now = shownOf(tap.target, waiting);
    if (shown !== now) throw new Error(`the batch's PRs changed since they were shown (shown ${shown}, now ${now}): list them again and approve what is shown then`);
    const prev = q.approved?.merge && typeof q.approved.merge === 'object' && q.approved.merge.target === tap.target ? q.approved.merge.heads ?? {} : {};
    q.approved = { ...(q.approved ?? {}), merge: { batch: q.batch ?? null, target: tap.target, heads: { ...prev, ...Object.fromEntries(waiting.map((h) => [String(h.pr), h.sha])) }, at: new Date().toISOString(), by: 'tap' } };
    q.merge_tap = null;
    save(q);
    wakeMergeDriver();
    console.log(`approved to merge into ${tap.target}, each at the head shown: ${waiting.map((h) => `#${h.pr} at ${h.sha.slice(0, 9)}`).join(', ')}; a PR whose head moves after this is asked again`);
    break;
  }

  // pass.mjs spawns eligible tickets in `.tickets` key order, so a released chain head has to move
  // to the front or it waits behind every independent ticket. A ticket the user placed stays put. With
  // --placed (the user's own --front) it is placed from then on, so the pass's re-sort leaves it there.
  case 'front': {
    const key = args.find((a) => a !== '--placed');
    const t = ticket(q, key);
    const msg = toFront(q, key);
    // Placed by the user, it no longer carries the pass's note of moving it (pass.mjs placed_move).
    if (args.includes('--placed') && t.state !== 'running' && !FINISHED.includes(t.state)) { t.placed = true; delete t.placed_move; }
    save(q);
    const open = questionsOpen(t);
    console.log(`${key} ${msg}${open > 0 ? `; it still has ${open} question(s) open and will not spawn until they are answered: ${answerWith(t)}` : ''}`);
    break;
  }

  // The user's own order: put an unfinished ticket at a position among the unfinished tickets (1 is
  // spawned first), and mark it placed so a later front or requeue leaves it there.
  case 'move': {
    const [key, to] = args;
    if (!key || !to) throw new Error('usage: queue.mjs move <TICKET> <position|last>   (1 is spawned first)');
    const t = ticket(q, key);
    if (t.state === 'running') throw new Error(`${key} is running: its worker has started, so it has no place left in the spawn order`);
    if (FINISHED.includes(t.state)) throw new Error(`${key} is ${t.state}: only unfinished tickets have a place in the spawn order`);
    const order = unfinished(q);
    const n = to === 'last' ? order.length : /^\d+$/.test(to) ? Number(to) : NaN;
    if (!(n >= 1 && n <= order.length)) throw new Error(`position ${to} is out of range: give 1 to ${order.length} (the unfinished tickets), or last`);
    const rest = order.filter((k) => k !== key);
    reorder(q, [...rest.slice(0, n - 1), key, ...rest.slice(n - 1)]);
    t.placed = true;
    delete t.placed_move;
    // Moving an expedited ticket is the user's own call on it, so its place stands: it is no longer
    // expedited, and goes neither first nor into an extra slot (config §3b Expedite label).
    // Every other expedited ticket stays ahead of it.
    const wasExpedited = !!t.expedited;
    delete t.expedited;
    expeditedFirst(q);
    const at = unfinished(q).indexOf(key) + 1;
    t.updated_at = new Date().toISOString();
    save(q);
    console.log(`${key} moved to position ${at} of ${order.length} in the spawn order and marked placed: front and requeue leave it there${wasExpedited ? '; it is no longer expedited' : ''}${at !== n ? ` (not ${n}: the expedited tickets go first)` : ''}`);
    break;
  }

  // plan-batch's spawn order, laid over the slots these tickets already hold: an epic's children are
  // admitted before its plan seeds them, and add leaves a queued ticket where it is. Every other
  // ticket keeps its slot, and so does one running, finished or placed by the user (move). With
  // --placed (plan-batch --keep-order: the user named the order) each ticket laid is placed from then
  // on, so the pass's re-sort keeps the order named.
  case 'order': {
    const keys = layOrder(q, args.filter((a) => a !== '--placed'));
    if (args.includes('--placed')) for (const k of keys) { q.tickets[k].placed = true; delete q.tickets[k].placed_move; }
    save(q);
    console.log(`spawn order: ${keys.join(' ') || 'nothing to reorder'}`);
    break;
  }

  // The merge driver, once a ticket's PR has merged: the first merge time is kept on the ticket, the
  // repo's eta history gains its line, and its saved first estimate gains the merge time beside it
  // (desk-q-eta.mjs), after the queue lock is released. With --pr and --head, the PR that merged and its
  // branch: a ticket that records no PR of its own (one built outside its worker) and has no worker
  // running is recorded done on it, as a pass records one shipped outside its worker, where the branch is
  // the ticket's or names its key. A title is not enough: another ticket's PR often names this key in it.
  // The merge is kept on the ticket as `merge`: who recorded it (--by), the PR, the head commit it merged
  // at (--head-sha) and the base it merged onto (--base), and when, which the ticket ledger records as one
  // merged event (queue-ledger.mjs) and desk-q shows. A merge given no PR, from an older caller, is still
  // recorded, with its PR missing, which the pass reports (pass/report.mjs mergeGapLine).
  case 'merged': {
    const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : { i, v: args[i + 1] ?? '' }; };
    const got = Object.fromEntries(QUEUE_COMMANDS.merged.map((f) => [f, flag(f)]));
    const pr = got['--pr']?.v ?? null;
    const head = got['--head']?.v ?? null;
    const sha = got['--head-sha']?.v ?? null;
    const elsewhere = got['--elsewhere']?.v ?? null;
    const [key, time] = args.filter((_, i) => !Object.values(got).some((f) => f != null && (i === f.i || i === f.i + 1)));
    if (!key || (pr != null && !/^\d+$/.test(pr)) || [head, got['--base']?.v, got['--by']?.v, elsewhere].some((v) => v === '' || v?.startsWith('--'))
      || (sha != null && !isSha(sha))) {
      throw new Error('usage: queue.mjs merged <TICKET> [<ISO time>] [--pr <n> [--head <branch>] [--head-sha <sha>] [--base <branch>] [--elsewhere <owner/repo>]] [--by <who>]');
    }
    const t = ticket(q, key);
    const when = time ?? new Date().toISOString();
    if (Number.isNaN(Date.parse(when))) throw new Error(`merged: "${when}" is not a time`);
    const itsBranch = head != null && (head === t.branch || new RegExp(keyPattern(key)).test(head));
    if (pr != null && itsBranch && t.result?.pr == null && t.draft_pr == null && t.state !== 'running') {
      // shipped_pr keeps it live until a pass reads that PR's review (harvest.mjs postMergeUnmade). A kept
      // status naming another repo's PR of this number (needs-you's elsewhereDone, kept through a requeue
      // and a spawn) is not this PR's: it is dropped, as the pass's shippedElsewhere drops one, so it is
      // never marked merged in this PR's place and the pass reads this PR and its review afresh. With no
      // repo to judge by, any status with a url is dropped: a read costs less than a foreign one kept. The
      // repo is judged as the pass judges it (pass/pr-status.mjs repoOfPr).
      const here = hereRepo(), { url } = recordedPr(t, pr);
      const foreign = !!url && (!here || repoOfPr(url) !== repoOfPr(`https://github.com/${here}/pull/`));
      applySet(t, [...shippedSet(foreign ? { ...t, pr_status: null } : t, `PR #${pr} merged by the merge driver`, Number(pr), new Date(when).toISOString()).slice(2),
        ...(foreign ? ['pr_status=null'] : []), `shipped_pr=${pr}`]);
    }
    // Its own PR merged while the queue has it waiting for a worker again (a plan re-seeded over its done
    // record, say): it is done, or the merge driver reads it as gone round again since (batch-state.mjs
    // reworked) and holds what waits on it for ever, and the pass leaves it ready but never respawns it.
    // A PR a requeue kept as merged (merged_pr) is a rework sent on, and a fix try not finished is one
    // being sent: either keeps its state. A parked one is left as its worker left it, for the pass to send
    // back for its after-merge steps (DS-796).
    const revived = pr != null && ['queued', 'triaged'].includes(t.state) && !(t.fix && !t.fix.finished)
      && [t.result?.pr, t.draft_pr].some((n) => n != null && Number(n) === Number(pr))
      && !mergedPrs(t).some((x) => x.pr === Number(pr));
    if (revived) {
      const was = t.state;
      Object.assign(t, { state: 'done', park: null, handoff: null, handoff_stage: null, resume: null });
      if (Number(t.pr_status?.pr) === Number(pr)) Object.assign(t.pr_status, { state: 'MERGED', merged_at: t.pr_status.merged_at ?? new Date(when).toISOString() });
      console.log(`${key} was ${was} with its PR #${pr} merged: recorded done`);
    }
    const first = t.merged_at == null;
    t.merged_at ??= new Date(when).toISOString();
    // A merged PR no longer waits on anyone: its held-green record (merge-driver.sh held_green) goes.
    if (t.hold_green) t.hold_green = null;
    // A call naming no PR (the pass's own, finding the PR merged) never replaces a merge already recorded:
    // it would wipe who merged which PR at which head, as merged_at keeps the first merge time.
    if (pr != null || t.merge == null) {
      t.merge = { by: got['--by']?.v ?? null, pr: pr == null ? null : Number(pr), head_sha: sha, base: got['--base']?.v ?? null, at: new Date(when).toISOString() };
    }
    // A merge owes the ticket its tracker Done step (pass/tracker-done.mjs): its first, and any later one
    // naming a PR (the last PR on the key, merged after an earlier one), whoever made it. Where the merge
    // driver already moved the ticket (merge-driver.sh close_merged), the step reads it Done and does nothing.
    // The PR named is then what finished the ticket, not a fix a worker found there before it.
    if (first || pr != null) Object.assign(t, { tracker_done: 'due' }, t.already_fixed ? { already_fixed: null } : {});
    t.updated_at = new Date().toISOString();
    // One PR can finish several tickets: a ticket done by this PR (done_by, pass/parks.mjs doneByFields) takes
    // its merge time, as blockerThrough reads it, so what is held behind that ticket is released. It gets
    // merged_at alone, as doneByFields writes it: the PR's merge record stays its own ticket's. Only a merge in
    // this repo counts: needs-you records another repo's PR here by number (elsewhereDone), saying so with
    // --elsewhere, and a local done_by of the same number must not read that as merged. The caller says it,
    // rather than a url compared with the remote's spelling, which a rename leaves behind (pass.mjs hereRepo).
    // The ticket's own record says it too: where elsewhereDone's second write failed, the pass retries it
    // from the kept status with no --elsewhere, and the summary (batch-state.mjs shippedElsewhere) still
    // names that PR as another repo's.
    const foreignHere = pr != null && shippedElsewhereOf(t.result?.summary)?.pr === Number(pr);
    const doneBy = pr != null && elsewhere == null && !foreignHere
      ? Object.values(q.tickets).filter((o) => o !== t && o.done_by?.pr != null && Number(o.done_by.pr) === Number(pr)) : [];
    for (const o of doneBy) {
      if (o.merged_at != null) continue;
      o.merged_at = new Date(when).toISOString();
      if (o.hold_green) o.hold_green = null;
      o.updated_at = new Date().toISOString();
    }
    save(q);
    console.log(`${key} merged at ${t.merged_at}`);
    for (const o of doneBy) console.log(`${o.key} merged at ${o.merged_at}: done by PR #${pr}`);
    const through = [key, ...doneBy.map((o) => o.key)];
    const freed = heldBehind(q, through);
    wakeUnblocked(through, QUEUE);
    if (revived) {
      // What waits on it now: the merge driver releases each on its next loop (woken here), the pass where none runs.
      const ready = freed.filter((x) => !unmergedBlockers(q, x, blockersOf(x)).length && !x.held_outside).map((x) => x.key);
      if (freed.length) {
        wakeMergeDriver(stateDir());
        console.log(`held behind it: ${freed.map((x) => x.key).join(', ')}${ready.length ? `; every blocker of ${ready.join(', ')} has merged, so the merge driver releases ${ready.length === 1 ? 'it' : 'them'} on its next loop (or queue.mjs release <TICKET>)` : ''}`);
      }
    }
    if (pr == null && t.merge.pr == null) console.log(`${key}'s merge is recorded with its PR missing: no --pr was given`);
    console.log(describeHistory(recordMerge({ state: stateDir(), queue: q, key, mergedPrs: () => ghMergedPrs(ghRepo()) })));
    const est = recordEstimateMerge(stateDir(), key, t.merged_at);
    if (est) console.log(`first estimate kept with its merge: could run to ${est.could_run_to}, merged ${Date.parse(est.merged_at) < Date.parse(est.could_run_to) ? 'before' : 'after'} it`);
    break;
  }

  // The orchestrator, once it has scheduled its next pass: the last pass's heartbeat records when, so
  // desk-q counts the batch live through a wait longer than LIVE_MS. Same as pass.mjs --next.
  case 'next-pass': {
    const at = parseNext(args[0]);
    if (at == null) throw new Error('usage: queue.mjs next-pass <+seconds | ISO time>');
    const file = beatFile(stateDir(), QUEUE);
    if (!existsSync(file)) throw new Error('no pass has run on this queue yet: run pass.mjs --next instead');
    const hb = JSON.parse(readFileSync(file, 'utf8'));
    delete hb.tick;
    delete hb.tick_pass;
    // The session that records the next pass is the one whose /loop runs the batch (loop-tick.mjs).
    // The next pass recorded replaces a tick a pass run by hand carried (borrow.mjs loopTick).
    const loop = process.env.CLAUDE_CODE_SESSION_ID || hb.loop;
    writeFileSync(file, JSON.stringify({ ...hb, next: new Date(at).toISOString(), ...(loop ? { loop } : {}) }));
    console.log(`next pass ${new Date(at).toISOString()}`);
    if (markRearmed(stateDir(), Date.parse(hb.pass ?? hb.at))) console.log('the loop that lost its next tick is re-armed, and needs-you says so');
    break;
  }

  // A ticket recorded done with no worker (pass.mjs, done by another's PR): its worktree removed with its
  // local branch when nothing in it is missing from origin. It stays in the batch.
  case 'drop-worktree': {
    const key = args[0];
    const t = ticket(q, key);
    if (t.state === 'running') throw new Error(`${key} is running: its worktree is left`);
    const removed = dropWorktree(key, t);
    if (removed) console.log(`its worktree ${removed}, holding nothing origin lacks, was removed`);
    break;
  }

  case 'drop': {
    const key = args[0];
    const t = ticket(q, key);
    // A running ticket's worker is in its worktree, so that is left where it is.
    const running = t.state === 'running';
    // --if-unclaimed (reconcile's conditional drop): a session that claimed the ticket after reconcile read it
    // keeps its record, checked here under the lock. Both claims count while live: the queue's park claim
    // (not one whose changes are uncommitted and transcript gone) and needs-you's register claim.
    // Every other drop is the caller's decision and is not refused.
    if (args.includes('--if-unclaimed')) {
      const pc = t.park?.claim;
      let who = pc?.session && !pc.dirty_at ? pc.session : null;
      if (!who) {
        try {
          const c = claimOf(readRegister(stateDir()), key);
          if (c && claimLive(transcriptOf(c.session), c.at, claimHours().hours)) who = c.session;
        } catch { /* an unreadable register holds no claim */ }
      }
      if (who) throw new Error(`${key} is claimed by interactive session ${who}, which is working it: leave it to that session: nothing dropped`);
    }
    const removed = running ? null : dropWorktree(key, t);
    delete q.tickets[key];
    // The person's step never merges, so a hold behind it here would never release. Dropped, it is held
    // outside instead, which pass.mjs lifts once Jira has it Done (a step has no code to land).
    const outside = [];
    if (personStepPark(t)) for (const o of Object.values(q.tickets)) {
      // One held until its release keeps its blockers in that hold's park.
      const at = behindRelease(o).includes(key) ? o.park : blockersOf(o).includes(key) ? o : null;
      if (!at) continue;
      const was = String(at.held_outside ?? '').split('|').filter(Boolean);
      if (!was.includes(key)) at.held_outside = [...was, key].join('|');
      outside.push(o.key);
    }
    save(q);
    // Its stuck time ends at the drop: it has left the queue, so no pass names it again.
    const at = ledgerTarget(QUEUE);
    for (const l of closeTicket(repoStateOf(stateDir()), { batchState: stateDir(), key,
      ledger: ledgerOn() ? (e) => ledgerAppend(at.repoDir, [stuckEvent(e, at.batch)], { by: 'queue' }) : null })) console.error(l);
    console.log(`dropped ${key} from the batch${outside.length ? `; ${outside.join(', ')} ${outside.length === 1 ? 'is' : 'are'} held behind it outside the batch until it is Done in Jira` : ''}${removed ? `; its worktree ${removed}, holding nothing origin lacks, was removed` : running && t.worktree ? `; its worker was running, so its worktree ${t.worktree} was left` : ''}`);
    break;
  }

  case 'get': {
    const t = found(q, args[0]);
    console.log(JSON.stringify(t.state === 'running' && t.location !== 'cloud' ? { ...t, live: liveOf(t) } : t, wellFormed, 2));
    break;
  }

  // queue.mjs merge-after <TICKET>: its merge_after keys by what holds them (batches.mjs mergeAfterKinds),
  // tab-separated, each list comma-separated: the person's steps, then tickets in no batch to admit,
  // then the merge order (another ticket's code). The merge driver words its hold from it (DS-1221).
  case 'merge-after': {
    const t = found(q, args[0]);
    let rec = null, slug = null;
    try { rec = readTriage(stateDir(), t.key); } catch { /* no record: no key reads as a step from it */ }
    try { slug = repoSlug(); } catch { /* outside a repo: this batch alone */ }
    const m = mergeAfterKinds(t, { slug, queues: [q], rec, stepLabels: personStepLabels(), inputLabels: personInputLabels() });
    console.log([m.steps, m.admit, [...m.order, ...m.gate]].map((l) => l.join(', ')).join('\t'));
    break;
  }

  case 'list':
    console.log(JSON.stringify(q, wellFormed, 2));
    break;

  case 'render':
    console.log(render(q, { theirs: await parkTakers(q) }));
    break;

  // rebuild [<batch | standing>]: the batch's queue rebuilt from the ticket ledger, written to
  // queue.rebuilt.json beside its queue.json, and each ticket field where queue.json differs from it.
  // queue.json and the log are left as they are. Without a batch, this queue's.
  case 'rebuild': {
    const [name] = args;
    let file = QUEUE;
    if (name) {
      const want = /^standing$/i.test(name) ? null : name;
      const b = listBatches(repoSlug()).find((x) => x.name === want);
      if (!b) throw new Error(`no batch ${name} in this repo: its batches are ${listBatches(repoSlug()).map((x) => x.name ?? 'standing').join(', ')}`);
      file = b.queue;
    }
    const { rebuilt, diffs } = queueDifference(file, { waitMs: LOCK_WAIT_MS });
    const out = join(dirname(file), 'queue.rebuilt.json');
    writeFileSync(out, `${JSON.stringify(rebuilt, null, 2)}\n`);
    for (const d of diffs) console.log(`${d.path}: queue.json ${d.queue ?? '(absent)'}, rebuilt ${d.rebuilt ?? '(absent)'}`);
    console.log(`wrote ${out}: ${diffs.length} field(s) differ from ${file}`);
    break;
  }

  // The orchestrator's status monitor, run under Monitor: one plain command, so starting it never
  // prompts. Prints the table and the memory line once, then again only when a ticket's state or
  // question changes (with `--stages`, a stage step too); memory figures moving on their own print
  // nothing. Runs until killed, like `desk-env mem watch`.
  // At config §3b "Orchestrator status table" `quiet`, every print after the first is one line per
  // ticket that changed, not the whole table.
  case 'watch': {
    if (!existsSync(QUEUE)) throw new Error(`no queue at ${QUEUE}: start a batch (queue.mjs init) before watching it`);
    const i = args.indexOf('--interval');
    const intervalMs = (i >= 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : 90) * 1000;
    const mode = statusTableSetting();
    if (mode.bad) console.log(mode.bad);
    if (mode.value === 'quiet') console.log('status table quiet: after this table, one line per ticket that changed; queue.mjs render prints the whole table\n');
    // A queue that cannot be read (gone, or hand-mangled) is shown once as its error, rather than
    // ending the monitor: the next good read prints the table again (quiet: what changed since the
    // last good read).
    const read = () => { try { return { q: existsSync(QUEUE) ? readQueue(QUEUE) : empty() }; } catch (e) { return { err: `queue: ${e.message}` }; } };
    // A stage step alone wakes nobody: desk-q shows it. `--stages` compares stages too.
    const stages = args.includes('--stages');
    // Each running worker waiting on an unanswered question.
    let state = null;
    try { state = stateDir(); } catch { /* no state directory to read questions from */ }
    const asks = (q) => {
      const out = {};
      for (const t of state ? Object.values(q.tickets) : []) {
        const asked = t.state === 'running' && openQuestion(state, t.key);
        if (asked) out[t.key] = asked;
      }
      return out;
    };
    let last = null;
    let good = null;
    for (;;) {
      const { q: now, err } = read();
      const opts = err ? null : { stages, asks: asks(now), theirs: await parkTakers(now) };
      const table = err ?? render(now, opts);
      if (table !== last) {
        const changes = err || !good || mode.value !== 'quiet' ? null : tableChanges(good, tableRows(now, opts));
        const text = changes ? changes.join('\n') : err ?? render(now, { asks: opts.asks, theirs: opts.theirs });
        if (text) console.log(`${text}\n${memStatusLine()}\n`);
      }
      last = table;
      if (!err) good = tableRows(now, opts);
      await new Promise((res) => setTimeout(res, intervalMs));
    }
  }

  default:
    throw new Error(unknownQueueCommand(cmd));
}
} catch (e) {
  console.error(`queue: ${e.message}`);
  process.exit(e.exit ?? EXIT.SHOW_PERSON);
}

// Who but the person takes each ticket parked on a question, { KEY: name }, so the table counts it apart
// (needs-you.mjs itemOwner, loaded only for a queue with such a park). One whose owner cannot be read, or a
// queue in no repo, leaves its parks the person's.
async function parkTakers(q) {
  const keys = Object.values(q.tickets).filter((t) => t.state === 'parked' && !isHeld(t)).map((t) => t.key);
  if (!keys.length) return {};
  try {
    const { itemOwner } = await import('./needs-you.mjs');
    const r = { slug: repoSlug(), stateDir: stateDir(), q };
    return Object.fromEntries(keys.map((k) => [k, itemOwner(r, k)]).filter(([, who]) => who));
  } catch { return {}; }
}

// The status table, as one string.
function render(q, opts) {
  const { head, rows, parked, others } = tableRows(q, opts);
  if (!rows.length) return 'queue is empty';
  const out = [`${head}\n`, ...rows.map((r) => `  ${r.label.padEnd(8)} ${r.key.padEnd(9)} ${r.tail}`)];
  const counts = [...(parked ? [['you', parked]] : []), ...others].map(([who, n]) => `${n} ticket(s) waiting on ${who}.`);
  if (counts.length) out.push(`\n${counts.join('\n')}`);
  return out.join('\n');
}

// Config §3b "Orchestrator status table": `full` or `quiet`, unset meaning full. Anything else is
// said and read as full.
function statusTableSetting(raw = configValue('status-table')) {
  const v = String(raw ?? '').trim().toLowerCase();
  if (v === 'full' || v === 'quiet' || v === '') return { value: v || 'full', bad: null };
  return { value: 'full', bad: `config §3b "Orchestrator status table" is "${raw}" — want \`full\` or \`quiet\`; read as full` };
}

// What changed between two reads of the table, one line per ticket (key, then old → new), plus a
// line for the batch's own heading when that changed. Empty when nothing shown changed.
function tableChanges(before, after) {
  const line = (r) => `${r.label} ${r.tail}`.trim();
  const was = new Map(before.rows.map((r) => [r.key, r]));
  const now = new Map(after.rows.map((r) => [r.key, r]));
  const out = before.head === after.head ? [] : [`batch     ${before.head} → ${after.head}`];
  for (const r of after.rows) {
    const o = was.get(r.key);
    if (!o) out.push(`${r.key.padEnd(9)} added → ${line(r)}`);
    else if (line(o) !== line(r)) out.push(`${r.key.padEnd(9)} ${line(o)} → ${line(r)}`);
  }
  for (const o of before.rows) if (!now.has(o.key)) out.push(`${o.key.padEnd(9)} ${line(o)} → dropped`);
  return out;
}

// A done ticket is DONE only once its PR has merged, or it finished with no PR: one whose PR is still
// open is PR OPEN, and one whose PR was closed unmerged CLOSED. One whose draft's checks are re-run
// once, as their failed logs name no file it changes (checksRerun), is ON CHECKS until they finish.
function doneLabel(t) {
  if (t.result?.pr == null || t.merged_at) return 'DONE';
  const ps = prStatusOf(t)?.state ?? null;
  return ps === 'MERGED' ? 'DONE' : ps === 'CLOSED' ? 'CLOSED' : checksRerun(t) ? 'ON CHECKS' : 'PR OPEN';
}

// The table's parts: the batch heading, one row per ticket in shown order, how many wait on you, and how
// many on each other person ([[name, n]]). `stages: false` leaves a running ticket's stage out, so a stage
// step alone changes nothing; `asks` maps a running ticket to the question it is waiting on, shown on its
// row; `theirs` a parked one to who else takes it (parkTakers).
function tableRows(q, { stages = true, asks = {}, theirs = {} } = {}) {
  const rows = Object.values(q.tickets);
  const order = { parked: 0, running: 1, triaged: 2, queued: 3, failed: 4, done: 5 };
  // A ticket handed off between sessions (handoff pending, pass.mjs) is triaged until its next session
  // starts, which a preflight can take minutes over: it reads as a handoff beside the running rows,
  // not as a fresh ticket.
  const handingOff = (t) => t.state === 'triaged' && t.handoff === 'pending' && !isHeld(t) && !(questionsOpen(t) > 0);
  const rank = (t) => (handingOff(t) ? order.running : order[t.state] ?? 9);
  rows.sort((a, b) => rank(a) - rank(b));
  const head = `batch ${q.batch ?? '-'}   concurrency ${q.concurrency}${q.epic ? `   epic ${q.epic}` : ''}${q.base ? `   base ${q.base}` : ''}`;
  const out = [];
  for (const t of rows) {
    const parks = isHeld(t) ? waitingOnPark(q, t) : null;
    const day = dateHeld(t);
    const until = untilHeld(t);
    // A bare hold (bareHold) is released by the next pass, so it is held, not stuck.
    const bare = bareHold(t);
    const cap = capacityHold(t);
    const stuck = !day && !until && !bare && !cap && isHeld(t) && !parks && !waitingOnMerge(q, t);
    const label = stuck ? 'STUCK' : isHeld(t) ? 'HELD' : t.state === 'done' ? doneLabel(t) : handingOff(t) ? 'HANDOFF' : t.state.toUpperCase();
    const by = blockersOf(t);
    const byText = by.join(', ') || '?';
    const spines = by.filter((p) => spinePark(q.tickets[p]));
    const tail = day?.bad ? badLabelText(day.label)
      : day ? `until ${day.until} (label ${day.label})`
      : until ? untilWords(until)
      : bare ? bareHoldText(t.key)
      : cap ? capacityText(t)
      : stuck && stoppedHold(t) ? 'its worker was stopped (queue.mjs stop): it starts once you let it (needs-you: start)'
      : stuck ? `held behind ${byText}, which will not merge on its own (no PR, a closed PR, or not in the batch): decide what happens to it`
      : parks ? `waiting on the answer to ${parks.join(', ')} (failed or parked), then until ${byText} merge`
      : isHeld(t) && spines.length ? `waiting on approval of spine ${spines.join(', ')}, then until ${byText} merge`
      : isHeld(t) ? `until ${byText} merge${(t.open_questions ?? 0) > 0 ? ` · ${t.open_questions} question(s) open` : ''}`
      : t.state === 'parked' ? t.park?.question ?? ''
      : t.state === 'failed' ? failedWhy(t)
      : t.state === 'running' ? `${stages ? `stage ${t.stage ?? '?'}  ` : ''}port ${t.port ?? '-'}${t.model ? `  model ${t.model}` : ''}${t.draft_pr ? `  PR #${t.draft_pr}` : ''}${asks[t.key] ? `  asks: ${asks[t.key]}` : ''}`
      : t.state === 'done' && label === 'ON CHECKS' ? `PR #${t.result.pr} draft, waiting on checks: re-run once as their failed logs name no file it changes`
      : t.state === 'done' ? (t.result?.pr ? `PR #${t.result.pr}${t.merged_at ? ' merged' : ''}` : '')
      : t.state === 'triaged' && questionsOpen(t) > 0 ? `blocked: ${questionsOpen(t)} question(s) open, ${answerWith(t)}`
      : handingOff(t) ? `starting Stage ${t.handoff_stage ?? '?'}`
      : '';
    // A tier raised by a requeue shows until the ticket finishes, so the change is visible.
    const modelNote = t.model_note && ['triaged', 'running'].includes(t.state) ? `  (${t.model_note})` : '';
    const followNote = t.follow_on_unreadable ? `  ${unreadableFollowOn(t.follow_on_unreadable.raw)}` : '';
    // An expedited ticket (config §3b Expedite label) says so until it finishes.
    const expediteNote = t.expedited && !FINISHED.includes(t.state) ? '  expedited' : '';
    out.push({ key: t.key, label, tail: `${tail}${expediteNote}${modelNote}${followNote}` });
  }
  const waits = rows.filter((t) => t.state === 'parked' && !capacityHold(t) && !(isHeld(t) && (waitingOnMerge(q, t) || waitingOnPark(q, t))));
  const others = new Map();
  for (const t of waits) if (theirs[t.key]) others.set(theirs[t.key], (others.get(theirs[t.key]) ?? 0) + 1);
  return { head, rows: out, parked: waits.filter((t) => !theirs[t.key]).length, others: [...others] };
}
