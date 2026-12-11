// @ts-check
// desk-q's model: everything desk-q does without a terminal. It reads the repo configs, each repo's
// queue.json, its orchestrator heartbeats and its triage records, and builds every view from them: the
// screens' lines (the *Parts functions, drawn by desk-q.mjs or printed as plain text), the same views as
// JSON (homeJson, repoJson, ticketJson, usageViewJson, costsJson) and the one-shot command line (run),
// whose only writes are queue.mjs moves and worker counts, a repo's supervisor, a needs-you item's
// answer (needs-you.mjs record) and the first ship estimate a live batch's forecast adds to
// <state>/eta.jsonl. It loads no terminal code, so a server can import it alone; desk-q.mjs, the
// full-screen view and the desk-q command, re-exports all of it.
import { ASK_BY_ENV } from './ask-ledger.mjs';
import { readAsks } from './asks.mjs';
import { START_TRIES_MAX } from './base-fix.mjs';
import {
  HOST_ACTION,
  Refusal,
  approveOf,
  badLabelText,
  bareHold,
  bareHoldText,
  batchConcurrency,
  blockerThrough,
  capacityHold,
  capacityText,
  checksRerun,
  dateHeld,
  describeCrash,
  epicBatch,
  epicHolders,
  epicHoldersText,
  failedWhy,
  handoffWaitText,
  holdsKept,
  isHeld,
  leftToPass,
  needsSession,
  openUnknowns,
  personStep,
  planFirst,
  planFirstClaim,
  planFirstDue,
  prStatusOf,
  promotionWords,
  readJsonOrRefuse,
  routedOpen,
  sessionClaim,
  slotHeldBy,
  spinePark,
  stoppedHold,
  triagePark,
  unpromotedHolds,
  untilHeld,
  untilWords,
  waitingOnRead,
} from './batch-state.mjs';
import {
  listBatches,
  mergeAfterKinds,
  orchestratorHolder,
  repoBatchKeys,
} from './batches.mjs';
import { BEHAVIOURS } from './behaviours.mjs';
import {
  CAP_HOLDS,
  LIVE_MS,
  borrowPlan,
  borrowSetting,
  flatShare,
  idlePass,
  lastBeat,
  liveBeat,
  loopFrom,
  machineCap,
  machineCeiling,
  memoryRoom,
  otherBatches,
  otherQueues,
  repoPriority,
  repoWeightRaw,
  repoWeights,
  stoppedAt,
  weighedGB,
} from './borrow.mjs';
import {
  askedKeys,
  freshRead,
  heldFile,
  holdReads,
  namedRead,
  newBuild,
  oneBuild,
  outOrNull,
  prefetch,
  readsLanded,
  releaseReads,
  remember,
  runOnce,
  settle,
} from './build-memo.mjs';
import {
  holdOn,
  switchOn,
} from './call-login.mjs';
import {
  ADMIT_FILE,
  admitText,
} from './candidates.mjs';
import {
  DEFAULT_CLEARS_WHEN_MAX_HOURS,
  DEFAULT_PLAN_FIRST_HOURS,
  PLAN_FIRST_ROW,
  clearsWhenMaxMs,
  planFirstWaitMs,
  transcriptOf,
} from './claims.mjs';
import {
  claudeLogins,
  inUse,
  loginKey,
  loginOf,
  probeLogins,
  readRegistry,
  readRegistryAsync,
  workLoginDirs,
  workerLoginDir,
} from './claude-logins.mjs';
import {
  describeCond,
  restating,
} from './clears-when.mjs';
import {
  capLine as cloudCapLine,
  cloudCapRows,
  readCap as readCloudCap,
} from './cloud-cap.mjs';
import {
  CLOUD_COST_UNKNOWN,
  CLOUD_COST_WHY,
  CLOUD_END_WATCH_MS,
  ranInCloud,
  readArchived,
  readEnded,
} from './cloud-worker.mjs';
import { codexReading } from './codex-login.mjs';
import { codexLogins } from './codex-usage.mjs';
import {
  actionsCharged,
  allUnread,
  awsByName,
  chargesByName,
  forCosts,
  fullMonth,
  isFull,
  prevMonth,
  readCache,
  readUseFile,
  startRefresh,
  unreadSources,
  useIsThisMonth,
  vercelLabel,
} from './cost-cache.mjs';
import {
  SUPPLIERS,
  billingUrl,
  readCosts,
} from './costs.mjs';
import { tookForPerson } from './decisions.mjs';
import {
  FALLBACK_AT_DEFAULT,
  availableGiB,
  baseFixKey,
  batchPaths,
  cloudSessions,
  concurrencyLimits,
  costsPath,
  deskConfigRoot,
  fallbackAt,
  ghRepoOfSlug,
  isNone,
  machineProfilePath,
  machineValue,
  machineWhy,
  mergeDriverHolder,
  mergeGrant,
  otherRepoEnv,
  parseLevers,
  personInputLabels,
  personStepLabels,
  portClashes,
  psRows,
  quietStateName,
  readSubs,
  releaseCommand,
  repoCheckouts,
  repoClassPerm,
  repoConfigValue,
  repoConfigValues,
  repoDirs,
  repoPermission,
  repoPermissionOrUnset,
  repoPortClaims,
  repoStateOf,
  repoSubscriptions,
  rereadChangedMachineProfile,
  shortName,
  shownNames,
  skillsDir,
  slugOf,
  spawnGate,
  subscriptionsPath,
} from './desk-env.mjs';
import {
  auditViews,
  baseFixLive,
  homeNeedsOf,
  logFresh,
  logWrittenAt,
  olderPasses,
  workerLive,
} from './desk-q-audit.mjs';
import {
  DAY,
  HOUR,
  MIN_HISTORY,
  MIN_HITS,
  RUNS,
  WINDOW_DAYS,
  calendarDays,
  calibration,
  dayAndTime,
  dayAt,
  epicsOf,
  forecast,
  hitRate,
  nextCheckin,
  readEstimates,
  readHistory,
  recentHistory,
  saveEstimates,
  sizeIn,
  when,
  wquantile,
} from './desk-q-eta.mjs';
import {
  readsKey,
  saveReads,
  savedReads,
  viewKey,
} from './desk-q-start.mjs';
import { badgeOf } from './desk-ui-settings.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { statusLines as findingsStatus } from './findings-log.mjs';
import {
  FIX_TRIES_MAX,
  PROGRESS_CEILING,
  RERUNS_MAX,
  RERUN_COOLDOWN_S,
  budgetOn,
  budgetTries,
  conflictSpent,
  conflictTriesMade,
  personCall,
  prInConflict,
  stuckWhy,
  treeConflicting,
  triesMade,
} from './fix-tries.mjs';
import {
  readRecord as gateReviewerRecord,
  waitingOnDown,
} from './gate-reviewer.mjs';
import {
  FAILED,
  PENDING_LIMIT_MS,
  SKIPPED_ON_DRAFT,
  evaluateGate,
  holdConfigGap,
  parseStateChecks,
  requiredPasses,
  since,
  skippedOnly,
} from './gate.mjs';
import {
  goFullWindow,
  goUsageBySubscription,
} from './go-usage.mjs';
import { requeueStage } from './handoff.mjs';
import {
  STAGE_TAIL,
  endedNormally,
  logStage,
  saidDone,
  tailText,
} from './harvest.mjs';
import { failingChecks } from './health.mjs';
import {
  agentVersion,
  lockVersion,
  oldCode,
  readInstalled,
} from './installed.mjs';
import {
  LeaseStoreError,
  RESET_COMMAND,
  SLOTS,
  forceReleaseCommand,
  kindMode,
  overdue,
  peek,
  readLog,
  trialOf,
} from './leases.mjs';
import { leverOnFor } from './lever-pin.mjs';
import {
  leversUrl,
  pageState,
  refresh as refreshLevers,
  whereOf,
} from './levers-refresh.mjs';
import {
  CODES_ON,
  GO,
  KIND_LABEL,
  REVIEWS_ON,
  claudeAccount,
  claudeJsonPath,
  codexAccount,
  codexAuthPath,
  defaultLogin,
  defaultOf,
  fallbackOf,
  goModelCommand,
  groupByAccount,
  loginAccount,
  loginLabelOf,
  migrateLogins,
  multiAccount,
  numbered,
  readSubscriptions,
  repoSubscription,
  signInParts,
  subscriptionRoles,
  toolDefault,
  untrustedRepos,
} from './logins.mjs';
import * as Logins from './logins.mjs';
import {
  HOME_PINNED_LINES_KEY,
  LEASE_KINDS,
  RULES,
  homePinnedLinesOn,
} from './machine.mjs';
import {
  macosWait,
  macosWaitText,
} from './maintenance.mjs';
import {
  latest as latestMerge,
  readLog as readMergeLog,
  shortSha,
} from './merge-log.mjs';
import * as MS from './merge-stages.mjs';
import { andList } from './needs-you-contract.mjs';
import {
  TEXT_ACTIONS,
  followCheckText,
  itemKey,
  leaseTrialCount,
  liveClaim,
  macosWaitCount,
  needsCount,
  parkClaim,
} from './needs-you.mjs';
import { withUnstarted } from './never-started.mjs';
import { isWsl } from './notify.mjs';
import {
  HUMAN_CAPABILITY,
  PARK_CAUSES,
} from './park-cause.mjs';
import { latestLine } from './pass-metrics.mjs';
import {
  heldHoldOf,
  heldText,
} from './pass/report.mjs';
import {
  FRESH_LOG_MS,
  SLOT_FRONT_MS,
  archiveRunsHere,
  cloudAble,
  cloudArchiveWait,
  cloudFixRoute,
  keysOf,
  placedFront,
  runningHere,
  runsInCloud,
  startsInCloud,
  toHandoff,
  unpushedIn,
} from './pass/shared.mjs';
import {
  PERSON_OFF,
  modeHolds,
  modeLine as personModeLine,
  personUseRows,
  storedCap,
} from './person-use.mjs';
import {
  mergedPr,
  readPostMerge,
} from './post-merge.mjs';
import { PRODUCTION_BROKEN } from './promotion.mjs';
import {
  FINISHED,
  blockersOf,
  repairWaitLine,
} from './queue-states.mjs';
import {
  attachArchive,
  everyTicket,
  mergedPrs,
  owesReopen,
} from './queue-store.mjs';
import {
  reviewWaitOf,
  reviewWaitText,
} from './review-wait.mjs';
import {
  backend,
  canSupervise,
  runBySetting,
  supervisorAgent,
  supervisorRun,
  supervisorState as readSupervisorState,
  turnOn,
} from './run-by.mjs';
import {
  holdOf as shadowHoldOf,
  shadowItems,
} from './shadow-review.mjs';
import {
  TARGETS,
  shipTimes,
} from './ship-times.mjs';
import {
  gainText,
  priorityWaitWords,
  resortable,
  unstarted,
} from './spawn-order.mjs';
import * as ST from './stuck-time.mjs';
import {
  holderText,
  queueLine,
} from './suite-wait.mjs';
import {
  PAGE_RESUMES,
  uploadPause,
  uploadQueueFile,
} from './upload-queue.mjs';
import { benchedModels } from './usage-files.mjs';
import {
  limitName,
  limitWord,
  usageLimit,
} from './usage-limit.mjs';
import {
  WINDOW_LABELS,
  fullWindow,
  pacingSetting,
  stateDirs,
  usagePace,
  windowUse,
} from './usage-pace.mjs';
import {
  PROBE_EVERY_MS,
  probe,
  probeDue,
  readLoginUsage,
  readUsage,
  usageDir,
} from './usage-probe.mjs';
import { queueGraph } from './wait-graph.mjs';
import {
  newRows,
  optIn,
  readSeen,
  withValues,
} from './whats-new.mjs';
import {
  changeLine as capChangeLine,
  readState as readCapState,
} from './worker-cap.mjs';
import { spawnStarts } from './worker-cost.mjs';
import {
  automountRoot,
  onPath,
  windowsPath,
} from './wsl-tools.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  statSync,
} from 'node:fs';
import {
  readdir,
  stat,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  join,
  resolve,
} from 'node:path';
import {
  fileURLToPath,
  pathToFileURL,
} from 'node:url';
// The stage reader desk-q's table shares with queue.mjs get, kept on desk-q's exports for its callers.
export { logStage, STAGE_TAIL };

export { LIVE_MS };
// Each state reads as a glyph and a word, so it holds without colour. The screen draws five, named
// by who moves the ticket next; the rest are reasons inside one of them: an untriaged ticket is
// waiting until the pass that follows it, and one held outside the batch or whose worker stopped needs the user.
// `finishing`: a running ticket whose worker said it finished, holding no worker until a pass records it.
// `checks`: a draft whose red checks name no file it changes, waiting on their one rerun (checksRerun).
// `held`: held back by the orchestrator to free capacity (queue.mjs hold --for), listed apart from Waiting.
// `queued`: in the queue but not admitted (no pass spawns it), until a pass has run since it was added.
// `unadmitted`: queued with a triage record past a pass since it was added, which nothing moves.
const GROUP_OF = { queued: 'waiting', unadmitted: 'needs', stuck: 'needs', failed: 'needs', finishing: 'waiting', checks: 'merging', held: 'waiting' };
const groupOf = (k) => GROUP_OF[k] ?? k;
const unadmittedKey = (k) => k === 'queued' || k === 'unadmitted';
// The commands that admit a ticket left queued in batch `r`: out of its own batch, then /desk-admit,
// which triages it afresh, routes it and holds it behind its blockers (admit skips none of them).
const admitCmds = (r, key) => [`node ~/.claude/desk/bin/queue.mjs${r.batch ? ` --batch ${r.batch}` : ''} drop ${key}`, `/desk-admit ${key}`];
// A reason key draws as its group: the same glyph, word and colour (STATE_SGR), unless it has a word of its own.
const byGroup = (m) => { for (const k of Object.keys(GROUP_OF)) m[k] ??= m[groupOf(k)]; return m; };
// Every label desk-q can draw, by state key; exported for the test that each one shown has key text.
const LABEL = byGroup({ running: '● running', ready: '○ ready', merging: '▸ merging', waiting: '· waiting', needs: '◆ needs you', done: '✓ done', putoff: '◇ put off', follow: '▹ check', fyi: '· fyi', finishing: '◑ finishing', checks: '▸ on checks', held: '◌ held' });
// The five shown states, in the order the Queue groups them.
const SHOWN = ['running', 'ready', 'merging', 'waiting', 'needs'];
const shownOf = (ks) => SHOWN.filter((g) => ks.some((k) => groupOf(k) === g));
// A state column: the longest label, "◆ needs you", and two spaces before the next column.
const STATE_W = 13;

// The first `n` code units of `s`, one fewer where the nth would split a surrogate pair (an emoji).
const sliceWhole = (s, n) => s.slice(0, n > 0 && /[\uD800-\uDBFF]/.test(s[n - 1] ?? '') ? n - 1 : n);
const pad = (s, n) => { s = String(s ?? ''); return s.length >= n ? sliceWhole(s, n).padEnd(n) : s + ' '.repeat(n - s.length); };
const rpad = (s, n) => { s = String(s ?? ''); return ' '.repeat(Math.max(0, n - s.length)) + s; };
const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? `${sliceWhole(s, n - 1)}…` : s; };
// A cell `n` columns wide: one too long is cut with …, a space before the next column.
const cutPad = (s, n) => pad(cut(s, n - 1), n);
// A TICKET or EPIC column fits the longest key shown plus a space, and is never narrower than 10.
const keyW = (keys) => Math.max(10, ...keys.map((k) => String(k).length + 1));
// A REPO column of every repo's views: a longer name is cut with an ellipsis, a space before the next column.
const REPO_W = 12;
const repoCell = (name) => cutPad(name, REPO_W);
const ago = (ms) => (ms == null ? 'never' : ms < 60000 ? 'just now' : `${since(ms)} ago`);
// A span as `since` writes it, with a zero second unit dropped: "2h 5m", "3h", "1d 1h".
const span = (ms) => since(ms).replace(/ 0[mh]$/, '');
function wrap(s, w) {
  const out = []; let line = '';
  for (const word of String(s ?? '').split(/\s+/).filter(Boolean)) {
    if (line && `${line} ${word}`.length > w) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

// A title's leading tag ("autopilot: ", "Your day 7/14: "): its length with the space after it, and
// an id that drops any "n/m" count, so "Your day 7/14" and "Your day 8/14" are one tag.
const tagOf = (s) => {
  const m = /^([^:]{1,28}):\s+/.exec(s ?? '');
  return m ? { len: m[0].length, id: m[1].replace(/\s*\d+\s*\/\s*\d+\s*$/, '').trim().toLowerCase() } : null;
};

// Titles for one list: a tag that starts at least half of them is dropped, because it tells those
// rows apart from nothing. A tag fewer share stays.
export function titler(titles) {
  const n = {};
  for (const s of titles) { const g = tagOf(s); if (g) n[g.id] = (n[g.id] ?? 0) + 1; }
  return (s) => { const g = tagOf(s); return g && n[g.id] >= 2 && n[g.id] * 2 >= titles.length ? s.slice(g.len) : s ?? ''; };
}

// ---- reading ---------------------------------------------------------------------------------

// The state, as a key LABEL draws. `stuck` is held by open Jira blockers outside the batch while the
// plan's question on them is open: nothing in the batch moves it, and once the user confirms it can
// start without them it moves as any other ticket does. A held ticket is waiting when it moves without
// the user and needs them when it does not (holdOf). A done ticket's unmerged PR is merging or needs
// the user (prNeed). A queued ticket is not admitted, which pass.mjs never spawns (unadmitted, ctx.unadmitted).
// `ctx` is the repo's holdContext;
// without one, nothing merges or lets a held ticket start by itself.
export const shownState = (q, t, ctx = NOBODY) => stateOf(q, t, ctx, new Set());
function stateOf(q, t, ctx, seen) {
  if (prRow(t)) return prNeed(q, t, ctx, null).k;
  if (t.state === 'running' && (ctx.finished?.(t.key) || ctx.gone?.(t))) return 'finishing';
  if (['running', 'done', 'failed'].includes(t.state)) return t.state;
  if (t.state === 'queued') return ctx.unadmitted?.(t) ? 'unadmitted' : 'queued';
  if (stalledHandoff(t, ctx)) return 'needs';
  if (outsideOf(t).length && (t.open_questions ?? 0) > 0) return 'stuck';
  if (isHeld(t)) return heldAsks(t) ? 'needs' : holdOf(q, t, ctx, seen).k;
  const ph = parkHold(q, t, ctx, seen);
  if (ph) return ph.k;
  if (worktreeBusy(t)) return 'needs';
  if (answeredPark(t, ctx) || readPark(t, ctx) || clearsPark(t, ctx) || routedOpen(t)) return 'waiting';
  // A park a live session claimed is that session's, in any lane; plan-first work that has not waited
  // unclaimed past its wait yet needs nobody either.
  // A park a batch session claimed (needs-you.mjs claim) is being handled by it.
  if (claimOf(t) || ctx.handledBy?.(t) || (planFirst(t) && !planFirstDue(t, ctx.planFirstMs ?? NOBODY.planFirstMs))) return 'waiting';
  if (t.state === 'parked' || (t.open_questions ?? 0) > 0) return 'needs';
  if (slotWait(t)) return 'waiting';
  if (ctx.priorityFor?.(t)) return 'waiting';
  return 'ready';
}

// A pending handoff the last pass found held by full slots, or by a collision with a running ticket's
// files, waits for it to free, and is not stalled.
const slotWait = (t) => handoffWaitText(t) != null;
const slotWaitText = handoffWaitText;
// Why no pass respawns a pending handoff, as { text, requeue }, or null when one will. Its worker
// printed AUTOPILOT_DONE (pass.mjs alreadyFinished), which a requeue clears; or it is linked in Jira as
// blocked by a ticket held behind it (pass/eligibility.mjs inCycle), which needs-you asks about.
function stalledHandoff(t, ctx) {
  if (t?.state !== 'triaged' || !toHandoff(t)) return null;
  const to = `handed off to Stage ${t.handoff_stage ?? '?'}`;
  if (ctx?.printedDone?.(t.key) === true) return { text: `stalled: its worker printed AUTOPILOT_DONE, then ${to}, and no pass respawns a ticket whose worker printed DONE`, requeue: true };
  const cycle = keysOf(t.cycle_link);
  if (cycle.length) return { text: `stalled: ${to}, but linked in Jira as blocked by ${listed(cycle)}, which ${cycle.length === 1 ? 'is' : 'are'} held behind it, so no pass respawns it: which comes first is asked in needs-you`, requeue: false };
  return null;
}

const NOBODY = { releases: false, merges: false, batchMerges: false, reruns: false, rerunsRun: false, live: false, stage: () => null, finished: () => false, printedDone: () => false, blockerCategory: () => undefined, stepOf: () => null, afterKinds: (t) => ({ order: [], gate: [], steps: String(t?.merge_after ?? '').split('|').filter(Boolean), admit: [] }), base: 'main', required: [], advisory: [], uploadPage: null, planFirstMs: DEFAULT_PLAN_FIRST_HOURS * 3600e3, clearsWhenMs: DEFAULT_CLEARS_WHEN_MAX_HOURS * 3600e3 };

// The one note a screen gives the machine's upload pause on GitHub's PR page (upload-queue.mjs
// uploadPause), however many of its PRs wait on it.
const uploadPauseText = ({ page, prs }) => `Screenshot uploads are paused for every repo: desk's uploader found GitHub's PR page changed (${String(page.why ?? '').replace(/\s+/g, ' ').trim()}, at ${page.at}). `
  + `${prs.length ? `${prs.length} PR${prs.length === 1 ? '' : 's'} wait${prs.length === 1 ? 's' : ''} in draft for ${prs.length === 1 ? 'its' : 'their'} screenshots` : 'No upload waits on it yet'}. `
  + `${PAGE_RESUMES}.`;
// A park the person answered through desk-needs-you whose requeue was left to the live session running
// the batch: it waits on that session, not on them, until the requeue clears the park. With passes
// stopped nothing will requeue it, so it needs them again.
const answeredPark = (t, ctx) => t?.state === 'parked' && !!t.park?.answered && ctx?.live === true;
// A park waiting on the §4 Live reads a pass runs on this computer: with passes stopped, nothing runs them.
const readPark = (t, ctx) => waitingOnRead(t) && ctx?.live === true;
// A park a pass settles once its clears-when holds (a PR merging, a ticket done): it waits on that,
// not on the person, until it has aged past §3b's limit (batch-state.mjs agedPark). A live read is
// readPark's.
const clearsPark = (t, ctx = NOBODY) => leftToPass(t, ctx?.clearsWhenMs ?? NOBODY.clearsWhenMs) && !waitingOnRead(t);
const clearsText = (t) => (restating(t.park.clears_when)
  ? `waiting on the decider to restate its clears-when "${t.park.clears_when.text}": it reaches you if the decider records none, or after an hour with no restate`
  : `waiting on ${describeCond(t.park.clears_when)}: a pass requeues it then`);
const answeredText = (q) => `answered: waiting for ${q?.batch ? `session ${q.batch}` : 'the batch session'} to requeue it`;
// A park routed to another person (pass/route-steps.mjs): who it waits on, and since when.
export const routedText = (h) => `waiting on ${h.to}${h.role ? ` (${String(h.role).replace(/-/g, ' ')})` : ''} since ${String(h.at ?? '?').slice(0, 16).replace('T', ' ')}Z, routed to them in Jira`;
// A triaged ticket the last pass would not spawn because its worktree is in use (pass.mjs busyWorktree,
// recorded as `worktree_busy`): uncommitted changes, unpushed commits or another process working in it.
// No pass clears that, so it needs the person until a pass finds the worktree clean and drops the record.
// One a Desk conversation holds (desk-ui-sessions.mjs heldFolders) starts its why with CONVERSATION_HOLD,
// and is released when that conversation ends.
export const CONVERSATION_HOLD = 'a conversation in Desk holds its worktree';
export const worktreeBusy = (t) => (t?.state === 'triaged' && t.worktree_busy?.why ? t.worktree_busy : null);
export const worktreeBusyText = (w) => (String(w.why).startsWith(CONVERSATION_HOLD)
  ? `${w.why} · its worker starts once that conversation ends`
  : `worktree in use: ${w.why} · commit, push or discard it`);
// The park a requeue cleared on a ticket its worktree then held back, before any worker started on it
// (queue.mjs keeps it as `prev_park`; a spawn sets `session_id`): why its last worker stopped.
export const busyPark = (t) => (worktreeBusy(t) && t.session_id == null && t.prev_park?.question ? t.prev_park : null);
export { keysOf };
// The open Jira blockers outside the batch the last pass recorded.
export const outsideOf = (t) => (Array.isArray(t?.outside_blockers) ? t.outside_blockers : []);
// A held ticket with a question of its own: it needs the user for that, whatever its blockers do.
export const heldAsks = (t) => isHeld(t) && (t.open_questions ?? 0) > 0;
const outsideText = (t) => {
  const o = outsideOf(t);
  return o.length === 1 ? `held by ${o[0].key}, outside this batch: start anyway?` : `held by ${o.length} Jira tickets outside: start anyway?`;
};
// A ticket whose worker gave up: why, then what moves it.
const stoppedText = (t) => `worker stopped: ${failedWhy(t)} · requeue it`;
const releaseCmd = (key) => releaseCommand(key, 'node ~/.claude/desk/bin/queue.mjs');

// How an open blocker `b` of ticket `key` holds it when the blocker is a step only the person takes,
// as `key`'s triage record read through listing object `at` (triageOf) last read it and repo `slug`'s label rows judge it (personStep:
// 'build' or 'merge'), else null. A Done blocker holds nothing as a step.
export function personStepOf(at, slug) {
  const labels = [personStepLabels(slug), personInputLabels(slug)];
  return (key, b) => {
    const rec = triageOf(at, key);
    const x = (rec?.blockers ?? []).find((y) => y?.key === b);
    return x && x.category !== 'done' ? personStep(x, rec, ...labels) : null;
  };
}

// Repo `slug`'s §3b Phase 0 levers, as parseLevers gives them; an unreadable row reads as every lever off.
const repoLevers = (slug) => { try { return parseLevers(repoConfigValues(slug, 'levers')); } catch { return { on: [], unknown: [] }; } };

// Who moves a batch on without the user: the merge driver, which alone releases a ticket whose blockers
// merged, running now or started by a supervisor running its passes. The supervisor starts it only
// where config §3, or the batch's approval, lets it merge (mergeGrant), so without that grant only a
// driver already running releases. `stage` is a running ticket's stage label.
function holdContext(r) {
  const driver = mergeDriverHolder(r.stateDir) != null;
  let granted = false;
  try { granted = mergeGrant(r.q, (id) => repoPermissionOrUnset(r.slug, id)).by != null; } catch { /* a grant that cannot be read is none */ }
  const releases = driver || (granted && r.live && (r.q?.supervised === true || r.q?.pass?.by === 'supervisor'));
  const stage = (key) => { const s = rowStage(r.stateDir, r.q.tickets[key], r.last); return s.label ?? s.stage; };
  // Whether running ticket `key`'s worker said it finished, so only the next pass's record is left.
  const finished = (key) => rowStage(r.stateDir, r.q.tickets[key], r.last).done === true;
  // Whether ticket `key`'s log holds a worker's AUTOPILOT_DONE, read as pass.mjs alreadyFinished reads
  // it before a respawn: the whole log, and no "9/9 done" stage standing in for the marker.
  const printedDone = (key) => { const p = join(r.stateDir, 'logs', `${key}.log`); return heldFile(['said done', p], () => { try { return saidDone(readFileSync(p, 'utf8')); } catch { return false; } }); };
  // The Jira status category ticket `key`'s triage record last read for its blocker `b`, or undefined.
  const blockerCategory = (key, b) => (triageOf(r, key)?.blockers ?? []).find((x) => x?.key === b)?.category;
  // Whether queued ticket `t` has a triage record and a pass has run since it was added (one with no
  // added_at is taken as older than any pass): nothing moves a queued ticket on from there.
  const unadmitted = (t) => triageOf(r, t.key) != null && r.last != null && !(Date.parse(t.added_at ?? '') >= r.last);
  // The base the pass sends a conflict's fix try against: the batch's own, else the repo's default.
  let base = typeof r.q?.base === 'string' ? r.q.base.trim() : '';
  if (!base) { try { base = String(repoConfigValue(r.slug, 'default-branch') ?? '').trim(); } catch { /* an unreadable row reads as main */ } }
  // What green means here, as the pass's fix tries read it (config §4 Required and Advisory checks).
  const list = (id) => { try { const v = repoConfigValues(r.slug, id); return v && !isNone(v) ? v : []; } catch { return []; } };
  // The merge driver reruns a red check only where §3 ci-rerun is yes, and a fix try waits for those reruns.
  let reruns = false;
  try { reruns = repoClassPerm(r.slug, 'ci-rerun') === 'yes'; } catch { /* a row that cannot be read is no */ }
  // The pass syncs a batch base behind the default branch only where §3 batch-base-push is yes (or
  // standing-base-push, where set).
  let basePush = 'no';
  try { basePush = repoClassPerm(r.slug, 'base-push'); } catch { /* a row that cannot be read is no */ }
  // An outside gate reviewer's open outage (gate-reviewer.mjs, the repo's record) and the §4 State checks
  // of kind external that read it: a PR red only on those waits on that reviewer, not on a rerun.
  const stateChecks = parseStateChecks(list('state-checks')).checks.filter((c) => c.kind === 'external');
  let outages = [];
  if (stateChecks.length && r.stateDir) { try { outages = gateReviewerRecord(repoStateOf(r.stateDir)).outages ?? []; } catch { /* none recorded */ } }
  // With passes stopped nothing merges, but a PR the grant covers merges by itself once they resume.
  // With passes running and no driver, a granted PR waits on whoever merges for the batch (the session
  // relaying its merge lines), not on the person. `mergeHolds`: §4 Merge holds names a path, and only the
  // driver records a PR's hold (merge_blocked), so with none running the words say a hold makes it theirs.
  // The session handling parked ticket `t` (needs-you.mjs parkClaim), or null.
  const handledBy = (t) => {
    if (t?.state !== 'parked' || !r.stateDir) return null;
    try { return parkClaim(r, t)?.session ?? null; } catch { return null; }
  };
  // `rerunsRun`: a fix try waits on reruns only from a merge driver the grant covers, running or started
  // by a supervisor, with §3 ci-rerun (pass.mjs fixReads, fix-tries.mjs fixCall): the screen reads it so.
  const merges = granted && (releases || !r.live);
  // The higher ticket the last pass held triaged ticket `t` behind by priority (its metrics line's
  // `priority`), while both are still unstarted, else null: the pass starts it once that one starts.
  const priorityFor = (t) => {
    const h = t?.state === 'triaged' && unstarted(t) ? r.passLine?.priority?.[t.key] : null;
    const o = typeof h === 'string' ? r.q?.tickets?.[h] : null;
    return o && unstarted(o) ? h : null;
  };
  // Ticket `t`'s merge_after keys by what holds them (batches.mjs mergeAfterKinds), as needs-you reads
  // them: the repo's batches are read once, on the first ticket with such a key.
  let keys;
  const afterKinds = (t) => mergeAfterKinds(t, { keys: (keys ??= repoBatchKeys(r.slug, [r.q])), rec: triageOf(r, t.key),
    stepLabels: personStepLabels(r.slug), inputLabels: personInputLabels(r.slug) });
  // What holds PR `pr` for the repo's shadow review (shadow-review.mjs holdOf), the file read once.
  let shadow;
  const shadowHold = (pr) => { try { return shadowHoldOf((shadow ??= r.slug ? shadowItems(r.slug) : {}), pr); } catch { return null; } };
  // The repo's own §3b Phase 0 levers, which an unpinned ticket's lever reads (fix-tries.mjs budgetOn).
  return { levers: repoLevers(r.slug), afterKinds, shadowHold, releases, merges, priorityFor, batchMerges: granted && r.live && !releases, mergeHolds: list('merge-holds').length > 0, reruns, rerunsRun: merges && reruns, basePush, live: r.live, stage, finished, gone: (t) => workerGone(t, r.sids, r.stateDir), printedDone, blockerCategory, stepOf: personStepOf(r, r.slug), base: base || 'main', required: list('required-checks'), advisory: list('advisory-checks'), uploadPage: uploadPause()?.page ?? null, stateChecks, outages, planFirstMs: planFirstWaitMs(r.slug), clearsWhenMs: clearsWhenMaxMs(r.slug), handledBy, unadmitted };
}

// What a held ticket waits on, as { k, text, act }: `waiting` when it moves without the user, `needs`
// when nothing moves until they act, which `text` names; `act` is the command to run, where one is,
// and `lift` the one blocker it names, where it names one, so letting the ticket start lifts that alone.
// Behind several blockers, the first that needs the user speaks for the ticket, and one that is their
// own step (`step`) or a blocker that finished with no PR (`finished`) only when no other needs them:
// needs-you lists each of those apart, once for every ticket behind it, so it must not hide another ask.
export function holdOf(q, t, ctx = NOBODY, seen = new Set()) {
  if (capacityHold(t)) return { k: 'held', text: capacityText(t) };
  const day = dateHeld(t);
  if (day?.bad) return { k: 'needs', text: `held: ${badLabelText(day.label)}`, act: releaseCmd(t.key) };
  if (day) return { k: 'waiting', text: `held until ${day.until}, by its label ${day.label}` };
  // Held on purpose until a condition the pass reads (queue.mjs hold --until): it waits on nobody, unless
  // its condition cannot be read.
  const until = untilHeld(t);
  if (until) return until.bad ? { k: 'needs', text: untilWords(until), act: releaseCmd(t.key) } : { k: 'waiting', text: untilWords(until) };
  // Neither the pass nor the merge driver lets a ticket start whose hold names no blocker.
  if (stoppedHold(t)) return { k: 'needs', text: 'its worker was stopped: let it start', act: releaseCmd(t.key) };
  // A bare hold the next pass releases (pass.mjs) waits on it while passes run.
  if (bareHold(t)) return ctx.live ? { k: 'waiting', text: `${bareHoldText(t.key)}, or the next pass releases it` } : { k: 'needs', text: bareHoldText(t.key), act: releaseCmd(t.key) };
  if (!blockersOf(t).length) return { k: 'needs', text: 'held behind no recorded blocker: let it start', act: releaseCmd(t.key) };
  const open = unmergedBlockers(q, t);
  if (!open.length) {
    // Through on what the last pass read: a PR it has not read yet waits for it.
    if (!blockersOf(t).every((p) => throughOnRecord(q, p))) return { k: 'waiting', text: 'behind PRs the next pass reads' };
    return ctx.releases ? { k: 'waiting', text: 'starts at the next pass' } : { k: 'needs', text: 'every blocker merged: let it start', act: releaseCmd(t.key) };
  }
  seen.add(t.key);
  const each = open.map((b) => blockerHold(q, t.key, b, ctx, seen));
  seen.delete(t.key);
  return each.find((e) => e.k === 'needs' && !e.step && !e.finished) ?? each.find((e) => e.k === 'needs' && !e.step) ?? each.find((e) => e.k === 'needs') ?? (each.length === 1 ? each[0] : { k: 'waiting', text: `behind ${each.map((e) => e.name).join(', ')}` });
}

// What a ticket parked at triage for its own reason (triagePark) waits on while its held_by still names
// an unmerged blocker that moves without the user, or that is only the person's own step (needs-you
// lists the step, with the park among those waiting on it), as holdOf reads it; else null. Its own
// question is asked once nothing holds it, or at once where the hold itself needs the user.
function parkHold(q, t, ctx = NOBODY, seen = new Set()) {
  if (!triagePark(t) || !unmergedBlockers(q, t).length) return null;
  const h = holdOf(q, t, ctx, seen);
  return h.k === 'waiting' || h.step != null ? h : null;
}
// What a held ticket, or a triage park held behind its blockers, waits on (holdOf), else null.
export const holdShown = (q, t, ctx = NOBODY) => (isHeld(t) ? holdOf(q, t, ctx) : parkHold(q, t, ctx));

// One unmerged blocker of the held ticket `key`, as holdOf reads it, plus `name`: its PR or its key.
// One in no batch that is the person's own step (ctx.stepOf) needs them, and is `step`: needs-you lists
// it once, as the step, with every ticket waiting on it.
function blockerHold(q, key, b, ctx, seen) {
  const bt = q.tickets?.[b];
  if (!bt && keysOf(q.tickets?.[key]?.held_outside).includes(b)) {
    if (ctx.stepOf?.(key, b)) return { k: 'needs', name: b, step: b, text: `waits to start on your step ${b}: take it and move it to Done in Jira` };
    // Its code merged into another branch, raised in needs-you to promote or start without it.
    const u = unpromotedHolds(q.tickets[key]).find(([k]) => k === b)?.[1];
    if (u) return { k: 'waiting', name: b, text: `behind ${b}, outside this batch: Done, its code on ${u.branch} with ${promotionWords(u)}, asked whether to promote it` };
    return { k: 'waiting', name: b, text: ctx.blockerCategory?.(key, b) === 'done' ?`behind ${b}, outside this batch: Done, waiting for its code to reach ${ctx.base}`
      : `behind ${b}, outside this batch, until it is Done and on ${ctx.base}` };
  }
  // One the pass raised as dropped (dropped_link) is asked as that triage item, never twice.
  if (!bt && keysOf(q.tickets?.[key]?.dropped_link).includes(b)) return { k: 'waiting', name: b, text: `behind ${b}, no longer in this batch: asked whether the link is still right` };
  if (!bt) return { k: 'needs', name: b, lift: b, text: `${b} is not in this queue: let it start`, act: releaseCmd(key) };
  const n = bt.result?.pr;
  if (bt.state === 'done') {
    if (n == null) return { k: 'needs', name: b, lift: b, finished: b, text: `${b} finished with no PR: let it start`, act: releaseCmd(key) };
    const ps = prStatusOf(bt), pr = `#${n}`;
    if (ps.state === 'CLOSED' && !owesReopen(bt)) return { k: 'needs', name: pr, lift: b, text: `${pr} was closed unmerged: let it start`, act: releaseCmd(key) };
    // Its first reason is enough: its page lists the checks. A PR that needs the user is their one
    // thing to do, on its own row, so the ticket behind it waits on it rather than counting twice.
    // `you` marks that wait: it ends only once the user has acted on the PR, so it has no date.
    const m = prNeed(q, bt, ctx, null);
    return m.k === 'needs' ? { k: 'waiting', name: pr, you: true, text: `behind ${pr}, which needs you` } : { k: 'waiting', name: pr, text: `behind ${pr}: ${m.segs[0][0]}` };
  }
  if (bt.state === 'running') return { k: 'waiting', name: b, text: `behind ${b} (running, stage ${ctx.stage(b) ?? '?'})` };
  if (seen.has(b) || holdsReach(q, b, key)) return { k: 'needs', name: b, lift: b, text: `${b} is held behind this one: let one of them start`, act: releaseCmd(key) };
  // A blocker's group is the same by whichever path the walk reaches it (a cycle through it is caught
  // above, before this line), so it is read once per walk: a dense held_by graph (each ticket naming
  // every one before it) has exponentially many paths.
  const memo = (seen.memo ??= new Map());
  if (!memo.has(b)) memo.set(b, groupOf(stateOf(q, bt, ctx, seen)));
  const bk = memo.get(b);
  return { k: 'waiting', name: b, text: bk === 'needs' ? `behind ${b}, which needs you` : `behind ${b}` };
}

// The tickets a held ticket waits on at the end of its chain: each unmerged blocker that is not itself
// held, followed through those that are, a triage park held behind its blockers among them (holdsKept).
// A held one nothing further holds (a stop or date hold, or every blocker merged) is a root itself.
// The walk is the wait graph's, over this queue alone (wait-graph.mjs queueGraph).
export const waitRoots = (q, t) => queueGraph(q).rootsFrom(q, unmergedBlockers(q, t), t.key);
// What a repo row's waiting tickets all wait on, where that is one ticket and nothing else of the row is
// ready or running: `all 23 wait on VPL-511 (PR #954, your merge)`. null otherwise, and while Waiting
// also holds needsCount's stepRows (`nc`, waitingCount), each behind an item Needs you lists, not a ticket.
export function waitCause(r, nc = countOf(r)) {
  if (r.error || !r.rows || count(r, 'ready') || nc?.stepRows?.length) return null;
  const waiting = [...r.rows, ...(r.prs ?? [])].filter((x) => groupOf(x.k) === 'waiting');
  if (!waiting.length) return null;
  const roots = new Map();
  for (const x of waiting) {
    const b = x.b ?? r;
    const each = holdsKept(x.t) ? waitRoots(b.q, x.t) : new Set();
    if (!each.size) return null;
    for (const key of each) roots.set(`${b.stateDir}\t${key}`, { b, key });
  }
  if (roots.size !== 1) return null;
  const [{ b, key }] = roots.values();
  if (r.rows.some((x) => groupOf(x.k) === 'running' && (x.t.key !== key || (x.b ?? r) !== b))) return null;
  const n = waiting.length;
  return `${n === 1 ? '1 waits' : `all ${n} wait`} on ${key}${rootWords(b, key)}`;
}
// What the one ticket a row waits on is doing, in brackets after its key.
function rootWords(b, key) {
  const bt = b.q?.tickets?.[key];
  if (!bt) return ' (outside this batch)';
  if (bt.state === 'running') return ` (running, stage ${b.ctx?.stage?.(key) ?? '?'})`;
  if (bt.state === 'done' && bt.result?.pr != null) {
    const m = prNeed(b.q, bt, b.ctx ?? NOBODY, null);
    // A held head that is not green is not yet the person's merge (DS-1503).
    const merge = ['green', 'running'].includes(m.why?.code) || (m.why?.code === 'hold' && m.why.checks?.state === 'green');
    const what = m.k !== 'needs' ? m.k : merge ? 'your merge' : 'needs you';
    return ` (PR #${bt.result.pr}, ${what})`;
  }
  return groupOf(shownState(b.q, bt, b.ctx ?? NOBODY)) === 'needs' ? ' (needs you)' : '';
}

// What a PR the pass recorded stuck is still stuck on, read against its checks as they are now:
// { why, checks, outside }: `checks` the recorded checks still red, `outside` those of them a person
// clears off GitHub ({ name, command }). A check named in the record that is no longer red is dropped,
// and once none is left it is null. A record that names no checks (a conflict, a review) holds as it
// was written while the PR is at the head it was written at; at another head it is gone, and the next
// pass says what holds the PR there.
export function stuckOf(t, ctx = NOBODY) {
  const s = t?.stuck;
  if (!s) return null;
  if (!Array.isArray(s.checks)) {
    const head = prStatusOf(t)?.head;
    return s.head && head && s.head !== head ? null : { why: s.why, checks: [], outside: [] };
  }
  const gate = evaluateGate(prStatusOf(t)?.checks ?? [], { required: ctx.required ?? [], advisory: ctx.advisory ?? [] });
  const red = new Set(gate.failing.map((f) => f.name));
  const left = s.checks.filter((c) => red.has(c.name));
  return left.length ? { why: stuckWhy({ lead: s.lead, checks: left }), checks: left, outside: left.filter((c) => c.command) } : null;
}

const segText = (segs) => segs.map((s) => s[0]).join('');
const checksFailed = (n) => `${n} check${n === 1 ? '' : 's'} failed`;
// Under the progress budget (fix-tries.mjs budgetSpent) a ticket's tries run to PROGRESS_CEILING; whether
// its last made progress is the pass's to judge, and a stuck record says so once it has. The lever is read
// from the ticket's pin, else its own repo's row (holdContext `levers`), never this process's repo.
const tryOf = (t, ctx) => (budgetOn(t, ctx.levers) ? `try ${budgetTries(t.fix_tries).length + 1} of ${PROGRESS_CEILING}` : `try ${triesMade(t.fix_tries) + 1} of ${FIX_TRIES_MAX}`);

// What a done ticket's unmerged PR needs, as { k, segs }: `merging` while it moves without the user
// (checks running, green where something merges it, a draft the pass is undrafting, a red check or a
// conflict the merge driver and the fix tries take on), `needs` when nothing moves until they act.
// `segs` is WHAT IT NEEDS after the PR number: the reason, then the command. With `now` null, an
// unfinished check's age is left out. A `needs` also carries `why`, the reason as a code with what it
// names, which needs-you words for the person (prWhy).
// A merge_blocked note the merge driver wrote for a §4 Merge hold, or null: { text (after the prefix),
// why, where, handler (the hold check it names, or null), off (why it was not run, or null), failed
// ({ sha, step }, or null), more (how many other holds with no check the PR touches, which the note
// counts after the first: ` (and <n> more merge hold(s))`) }.
export function parseHoldNote(note) {
  const m = /^merge hold:\s*(.*)$/s.exec(String(note ?? ''));
  if (!m) return null;
  const text = m[1];
  const r = /; check `([^`]+)` (?:not run: (.*)|failed at (\S+): (.*))$/s.exec(text);
  let head = r ? text.slice(0, r.index) : text;
  const extra = r ? null : / \(and (\d+) more merge hold\(s\)\)$/.exec(head);
  if (extra) head = head.slice(0, extra.index);
  const i = head.indexOf(' — ');
  return {
    text, why: (i < 0 ? head : head.slice(0, i)).trim(), where: i < 0 ? '' : head.slice(i + 3).trim(),
    handler: r?.[1] ?? null, off: r?.[2] ?? null,
    failed: r && r[3] ? { sha: r[3], step: r[4] } : null,
    more: extra ? Number(extra[1]) : 0,
  };
}

// What a green PR waits on where the grant covers it, passes run and no merge driver does (holdContext
// batchMerges): its merge driver, or the session relaying the batch's merge lines.
export const BATCH_MERGES = 'waits on whoever merges for the batch';
// Where §4 Merge holds is set, no driver has read the PR's files against it, so a hold may make it the person's.
export const HOLD_CAVEAT = ', or on you where a merge hold covers its files';
const batchMergesText = (ctx) => `${BATCH_MERGES}${ctx?.mergeHolds ? HOLD_CAVEAT : ''}`;
// What a PR under a merge hold says: desk never merges it.
export const PERSON_MERGES = 'only a person merges it';
// A held head's check state (DS-1503), from prNeed's own read of its checks (evaluateGate, as the fix
// tries read them), so the hold and the red route never disagree on what is red: { state, names, text }
// with state `green` (every required check passed), `failing` (names: the red checks), `running` (names:
// those still to finish) or `missing` (text: why it is not green, a required check that never reported).
export function heldChecks(gate) {
  const red = [...new Set(gate.failing.map((f) => f.name))];
  if (red.length) return { state: 'failing', names: red, text: null };
  if (gate.state === 'pass') return { state: 'green', names: [], text: null };
  if (gate.state === 'pending') return { state: 'running', names: [...new Set(gate.pending.map((f) => f.name ?? f))], text: null };
  return { state: 'missing', names: [], text: gate.reasons[0] ?? 'checks not green' };
}
// heldChecks' state in a few words: `green`, `failing: a, b`, `running` or `not green: <why>`.
export const heldCheckWords = (c) => (c.state === 'green' ? 'green' : c.state === 'failing' ? `failing: ${c.names.join(', ')}`
  : c.state === 'running' ? 'running' : `not green: ${c.text}`);
function prNeed(q, t, ctx = NOBODY, now = Date.now()) {
  const ps = prStatusOf(t);
  const needs = (why, ...segs) => ({ k: 'needs', why, segs }), merging = (...segs) => ({ k: 'merging', segs });
  if (ps.state === 'CLOSED' && owesReopen(t)) return merging(['closed to start its CI', WARN], [' · the next pass reopens it', null]);
  if (ps.state === 'CLOSED') return needs({ code: 'closed' }, ['closed unmerged: requeue or drop it', null]);
  // Held at this head by the repo's failing reviewer check (pass.mjs gate_hold): needs-you lists that
  // check once, naming every PR it holds, so the PR itself is not a second item.
  if (gateHeldAt(t)) return merging(['red only on its review gate', WARN], [' · held by the reviewer check, one item for the repo', null]);
  // Its review gaps routed to the person config §4 People gives their step (pass/route-steps.mjs): it
  // waits on them, not on the person, and needs-you lists it for information only.
  if (routedOpen(t)) return { k: 'waiting', segs: [[routedText(routedOpen(t)), null]] };
  // What no fix try can move: a check only a person clears, or one still red after both tries.
  const stuck = stuckOf(t, ctx);
  if (stuck) return needs({ code: 'stuck', stuck }, [stuck.why, null]);
  if (ps.isDraft === true) return draftNeed(q, t, needs, merging, now, ctx);
  // The merge driver records a PR into the default branch under §4 Merge holds (`merge hold: <why> —
  // <glob>, …`, then `; check `<id>` not run: …` or `… failed at <sha>: <why>` where the hold names
  // one) and leaves it for a person, so the item says the hold's step.
  // With both fix tries made the pass puts it to the person (fixCall), so it is theirs already.
  const triesLeft = budgetOn(t, ctx.levers) ? budgetTries(t.fix_tries).length < PROGRESS_CEILING : triesMade(t.fix_tries) < FIX_TRIES_MAX;
  // A hold stops only the merge (DS-1503): a held head red on a check a worker still repairs goes the way
  // a red PR with no hold goes (below), and is not put to the person as a merge step until it is green.
  // Otherwise the item names the head's check state (heldChecks), and offers the merge only while green.
  // Red as the fix tries read it (evaluateGate): a failed advisory check holds nothing and gets no worker.
  // A required check its workflow never runs on this base the pass records as ps.untriggered.
  const checks = ps.checks ?? [];
  const gate = evaluateGate(checks, { required: ctx.required ?? [], advisory: ctx.advisory ?? [], untriggered: ps.untriggered ?? {} });
  const red = [...new Set(gate.failing.map((f) => f.name))];
  const hold = parseHoldNote(t.merge_blocked);
  const held = hold && { ...hold, checks: heldChecks(gate) };
  if (held && !(held.checks.state === 'failing' && triesLeft)) {
    const tail = held.checks.state === 'green' ? null : [`, checks ${heldCheckWords(held.checks)}`, held.checks.state === 'running' ? WARN : FAIL];
    if (hold.failed) return needs({ code: 'hold', ...held }, [`merge hold check failed: ${hold.failed.step}`, WARN], ...(tail ? [tail] : []), [tail ? ' · settle it; merge it once its checks are green' : ' · settle it, then merge it', null]);
    if (holdConfigGap(hold)) return needs({ code: 'hold', ...held }, [`merge hold with no check desk runs: ${hold.why}`, WARN], ...(tail ? [tail] : []), [' · give the hold a check (/desk-update)', null]);
    return needs({ code: 'hold', ...held }, [`${PERSON_MERGES}: ${hold.why}`, WARN], ...(tail ? [tail] : []), [tail ? ' · take that step; merge it once its checks are green' : ' · take that step, then merge it', null]);
  }
  // It records a PR it has held for unresolved review threads on two loops, green or red, naming the
  // first: the pass sends that to a fix worker (feedbackFix) while a try is left.
  const fb = /^review feedback: (.+)$/.exec(String(t.merge_blocked ?? ''));
  if (fb && triesLeft) return merging([fb[1], WARN], [` · the next pass sends it to a worker, ${tryOf(t, ctx)}`, null]);
  if (fb) return needs({ code: 'feedback', text: fb[1] }, [fb[1], WARN], [' · resolve or answer it', null]);
  // One GitHub's review decision says needs an approving review, or with a red §4 State check of kind
  // approval, waits on a person's approval before the driver merges it.
  const approval = /^approval: (.+)$/.exec(String(t.merge_blocked ?? ''));
  if (approval) return needs({ code: 'approval', text: approval[1] }, [approval[1], WARN], [' · approve it', null]);
  // One GitHub has had no mergeability answer for at its head long past usual: its merge ref looks
  // wedged, and only a new commit (or a new PR) gives it a fresh one (merge-driver.sh unknown_age).
  const ref = /^merge ref: (.+)$/.exec(String(t.merge_blocked ?? ''));
  if (ref) return needs({ code: 'merge-ref', text: ref[1] }, [ref[1], WARN], [' · push a new commit', null]);
  if (prInConflict(ps)) {
    // A conflict has its own tries (fix-tries.mjs conflictTriesMade), whatever other kinds have used.
    const made = conflictTriesMade(t.fix_tries);
    if (made >= FIX_TRIES_MAX) return needs({ code: 'conflict', base: ctx.base }, [`still in conflict with ${ctx.base} after ${FIX_TRIES_MAX} fix tries`, FAIL]);
    return merging([`merge conflict with ${ctx.base}`, FAIL], [` · the next pass sends it to a worker, try ${made + 1} of ${FIX_TRIES_MAX}`, null]);
  }
  if (red.length) {
    // Red only on an outside reviewer's gate while that reviewer is down: nothing failed and nothing is
    // rerun, so it waits on the reviewer (one repo-level ask on needs-you), its rerun count untouched.
    const down = waitingOnDown(red, ctx.stateChecks, ctx.outages);
    if (down) return merging([`waiting on ${down.login} (down${down.since ? ` since ${todayOrDay(Date.parse(down.since), now)}` : ''})`, WARN]);
    // Only the merge driver reruns a red check, where the grant runs it and §3 ci-rerun lets it. Without
    // that (ctx.rerunsRun), the pass sends a fix try left at once (fix-tries.mjs fixCall), so the PR waits
    // on that worker, and it is the person's only once the tries are spent (issue-1747, 19:52). After
    // both tries the pass records it stuck once the reruns on the new head are spent (t.stuck, above),
    // and until then the driver may still merge it.
    if (!ctx.rerunsRun && triesLeft) return merging([checksFailed(red.length), FAIL], [` · a worker repairs it next, ${tryOf(t, ctx)}`, null]);
    if (!ctx.rerunsRun) return needs({ code: 'red', names: red }, [checksFailed(red.length), FAIL], [' · fix or re-run it', null]);
    const names = red.length > 2 ? `${red[0]} +${red.length - 1}` : red.join(', ');
    // The driver reruns no check more than RERUNS_MAX times at a head, so past that it is red, not flaky.
    if (rerunsTried(ps, red) >= RERUNS_MAX) return merging([`red after ${RERUNS_MAX} reruns: ${names}`, FAIL], [` · ${triesLeft ? 'a worker repairs it next' : 'no fix tries left'}`, null]);
    return merging([red.length > 2 ? `${checksFailed(red.length)}: ${names}` : `${names} failed`, FAIL], [` · ${rerunStep(ps, red, triesLeft, now)}`, null]);
  }
  // Not red and nothing running, yet not green: a required check that never reported or was skipped.
  // Nothing reruns or repairs that, so the merge driver never merges it. One the base's own workflow
  // now runs the pass reopens the PR for, once per base head (the batch's reopened_at). One only the
  // default branch's workflow runs waits on the base sync: the pass's where §3 batch-base-push or the
  // batch's approval lets it, the base-push item's where it was asked, else the person's.
  // The pass marks one it has just reopened (pr_status.reopened) until it next reads the PR.
  if (gate.state === 'absent' && ps.reopened === true) return merging(['reopened so CI runs', null], [' · checks starting', null]);
  const reopen = Object.keys(ps.reopen ?? {}), behind = Object.keys(ps.behind ?? {});
  if (gate.state === 'absent' && reopen.length && (owesReopen(t) || String(q?.reopened_at ?? '') !== String(ps.base_head ?? ''))) {
    return merging([`${ps.base ?? 'its base'} now runs ${reopen.join(', ')}`, WARN], [' · the next pass closes and reopens it so CI runs', null]);
  }
  if (gate.state === 'absent' && behind.length) {
    const base = ps.base ?? 'its base';
    if (ctx.basePush === 'yes' || q?.approved?.base_push === true) return merging([`${base} is behind the default branch`, WARN], [' · the next pass syncs it and reopens this PR so CI runs', null]);
    // A supervisor's pass asks once for the batch (the base-push item), from the pass after it reads this.
    const asks = ctx.basePush === 'ask' && (q?.supervised === true || q?.pass?.by === 'supervisor');
    if (q?.base_push_ask || asks) return merging([`${base} is behind the default branch`, WARN], [' · waits on the base-push item', null]);
    const text = `required check "${behind[0]}" ${ps.behind[behind[0]]}`;
    return needs({ code: 'behind', names: behind, base: ps.base ?? null, text }, [text, FAIL], [` · sync ${base}, then reopen it`, null]);
  }
  // One its workflow never runs on this base no re-run can bring: the fix is that workflow's trigger, a
  // change to the repo.
  if (gate.state === 'absent' && gate.untriggered.length) {
    const text = gate.reasons.find((r) => gate.untriggered.some((n) => r.startsWith(`required check "${n}" never runs`))) ?? gate.reasons[0];
    return needs({ code: 'trigger', names: gate.untriggered, base: ps.base ?? null, text }, [text, FAIL], [` · add ${ps.base ?? 'its base'} to that workflow's trigger`, null]);
  }
  if (checks.length && (gate.state === 'absent' || gate.state === 'fail')) return needs({ code: 'gate', text: gate.reasons[0] ?? null }, [gate.reasons[0] ?? 'checks not green', FAIL], [' · fix the check or §4 Required checks', null]);
  // Held by the merge driver on its merge_after keys: needs-you lists each person's step, and each ticket
  // in no batch to admit, once with every PR waiting on it, so the PR itself is not a second item. A key
  // a worker builds in one of the repo's batches is merge order, and a triage merge gate another ticket's
  // code (DS-1221): the pass lifts each once it is done.
  if (keysOf(t.merge_after).length) {
    const m = (ctx.afterKinds ?? NOBODY.afterKinds)(t);
    if (m.steps.length) return merging([`waits on your step ${m.steps.join(', ')}`, WARN], [' · merges once it is Done in Jira', null]);
    if (m.admit.length) return merging([`merges after ${m.admit.join(', ')}, in no batch`, WARN], [` · admit ${m.admit.length === 1 ? 'it' : 'them'}: nothing builds ${m.admit.length === 1 ? 'it' : 'them'}`, null]);
    const code = [...m.order, ...m.gate];
    if (code.length) return merging([`merges after ${code.join(', ')}`, WARN], [' · the merge order holds it until then', null]);
  }
  // Held by the merge driver for the batch's merge order (merge_order) until each named ticket's PR merges.
  const firsts = keysOf(t.merge_order);
  if (firsts.length) return merging([`merges after the PR of ${firsts.join(', ')}`, WARN], [' · the merge order holds it until then', null]);
  const advisory = checks.filter(checkFailed).length;
  const done = checks.filter((c) => c.status === 'completed').length;
  if (checks.length && done === checks.length) {
    // A skipped or neutral check did not pass, so the row counts each apart from the passes.
    const passed = checks.filter((c) => c.conclusion === 'success').length;
    const others = ['skipped', 'neutral'].map((k) => [checks.filter((c) => c.conclusion === k).length, k]).filter(([n]) => n).map(([n, k]) => `${n} ${k}`);
    const lead = advisory ? `${checksFailed(advisory)}, advisory only`
      : passed === checks.length ? (passed === 1 ? '1 check passed' : `all ${passed} checks passed`)
        : `${passed} check${passed === 1 ? '' : 's'} passed`;
    const all = [[lead, ...others].join(', '), advisory ? WARN : GOOD];
    // Held by the repo's shadow review (shadow-review.mjs heldBy): the merge driver waits on it, so the
    // row says what holds it and for how long rather than promising the next pass.
    const shadow = ctx.shadowHold?.(ps.pr ?? t.result?.pr);
    if (shadow) {
      const waited = Number.isFinite(Date.parse(shadow.since ?? '')) ? ` ${span(Math.max(0, (now ?? Date.now()) - Date.parse(shadow.since)))}` : '';
      return merging(all, [` · held${waited} for ${shadow.kind === 'review' ? 'shadow review' : 'a shadow-review P0/P1'}`, WARN]);
    }
    // Its files under §4 Merge holds (ownHolds): the driver leaves the merge to a person, which the row's
    // tail names (prSegs), so it promises no merge by itself.
    if (ownHolds(t).length && (ctx.merges || ctx.batchMerges)) return { ...merging(all, [' · waits for a person to merge it', null]), green: true };
    if (ctx.merges) return { ...merging(all, [' · merges at the next pass', null]), green: true };
    return ctx.batchMerges ? { ...merging(all, [` · ${batchMergesText(ctx)}`, null]), byBatch: true, green: true } : { ...needs({ code: 'green', checks: checks.length, advisory }, all, [' · merge it', null]), green: true };
  }
  const progress = checks.length ? [runningCheck(checks, now), [` · ${done} of ${checks.length} done`, null]] : [['no checks reported yet', GREY]];
  return ctx.merges || ctx.batchMerges ? merging(...progress) : needs({ code: 'running', done, checks: checks.length }, ...progress, [' · merge it once green', null]);
}

// Where the merge driver is with a red PR's reruns, from what the pass read of its files (pr_status
// reruns, per check at this head, and rerun_at, its last): the rerun it is on and when the next is due.
// It always names the rerun to come, so the count only moves when the driver reruns. With `now` null,
// a due time is left out.
const rerunsTried = (ps, red) => Math.max(0, ...red.map((n) => Number(ps.reruns?.[n]) || 0));
function rerunStep(ps, red, triesLeft, now) {
  const tried = rerunsTried(ps, red);
  const due = tried ? Date.parse(ps.rerun_at ?? '') + RERUN_COOLDOWN_S * 1000 : NaN;
  const step = `rerun ${tried + 1} of ${RERUNS_MAX} ${now != null && due > now ? `at ${clock(due)}` : 'next'}`;
  return triesLeft ? step : `${step}; no fix tries left`;
}

// The unfinished check that started first, as [text, colour]: running or queued, and how long; one
// queued NO_RUNNER_MS with no runner reads as waiting for one.
function runningCheck(checks, now) {
  const open = checks.filter((c) => c.status !== 'completed').sort((a, b) => (startedMs(a) ?? Infinity) - (startedMs(b) ?? Infinity));
  const c = open[0], s = startedMs(c), age = s == null || now == null ? '' : `, ${since(Math.max(0, now - s))}`;
  if (!c.runner && s != null && now != null && now - s >= NO_RUNNER_MS) return [`${runnerOf(c.name)}: no runner${age}`, WARN];
  return [`${c.name} ${c.runner ? 'running' : 'queued'}${age}`, null];
}

// The unfinished check pending longest, as { name, age }, once that is PENDING_LIMIT_MS or more; else null.
function pendingPast(checks, now) {
  const ages = (checks ?? []).filter((c) => c.status !== 'completed' && startedMs(c) != null).map((c) => ({ name: c.name, age: now - startedMs(c) }));
  const c = ages.sort((a, b) => b.age - a.age)[0];
  return c && c.age >= PENDING_LIMIT_MS ? c : null;
}

// A draft's undraft record that says it has a merge conflict with its base (undraft.mjs undraftCall).
export const conflictRecord = (u) => /merge conflict with its base/.test(String(u?.why ?? ''));
// Whether PR status ps shows its head free of conflict with its base: GitHub reads it MERGEABLE, or
// merge-tree (fix-tries.mjs confirmMergeable) found no conflict at that head; never where merge-tree
// found one there.
export function conflictGoneAt(ps) {
  if (!ps?.head || prInConflict(ps) || treeConflicting(ps, ps.head)) return false;
  return ps.mergeable === 'MERGEABLE' || (ps.tree_merge?.head === ps.head && ps.tree_merge.base_head === ps.base_head && Array.isArray(ps.tree_merge.files));
}
// A draft recorded in conflict whose conflict is gone: the person said done once GitHub read it
// mergeable (needs-you.mjs prDone, call `resolved`), or its head has moved off the one the conflict was
// recorded at and reads free of conflict.
export function draftConflictGone(t) {
  const u = t?.undraft, ps = prStatusOf(t);
  if (!conflictRecord(u)) return false;
  if (u.call === 'resolved') return u.sha && u.sha === ps?.head ? !prInConflict(ps) : conflictGoneAt(ps);
  return !!u.sha && !!ps?.head && u.sha !== ps.head && conflictGoneAt(ps);
}

// A draft PR: merging while the pass takes it out of draft (checks still running, or out of draft at
// its next pass), else what the person has to do first, as the pass recorded it (undraft.mjs).
function draftNeed(q, t, needs, merging, now = Date.now(), ctx = NOBODY) {
  const u = t.undraft;
  if (heldDraft(t)) return needs({ code: 'held' }, ['held by you in draft', null], [' · undraft it to release it', null]);
  // A check stuck pending: its job re-run, or its run cancelled so the next pass re-runs it.
  if (u?.call === 'cancel') return merging(['draft', null], [' · stuck check\'s run cancelled to re-run it, out of draft once green', null]);
  if (u?.call === 'rerun' && /so that job is re-run$/.test(u.why ?? '')) return merging(['draft', null], [' · stuck job re-run, out of draft once green', null]);
  if (u?.call === 'rerun' && /failed on a GitHub read error/.test(u.why ?? '')) return merging(['draft', null], [' · state check re-run once after a GitHub read error, out of draft once green', null]);
  if ((u?.call === 'rerun' || (u?.call === 'wait' && /^checks re-run/.test(u.why ?? ''))) && /ended by the runner/.test(u.why ?? '')) return merging(['draft', null], [' · checks the runner ended re-run once, out of draft once green', null]);
  // Checks whose failed logs name no file the PR changes are re-run once before any fix worker
  // (fix-tries.mjs classedRerun), after the rest of their run finishes: the ticket waits on them, not on a
  // worker, so it reads as on checks rather than merging.
  if (checksRerun(t)) {
    const when = u.call === 'rerun' ? '' : / in the rerun of /.test(u.why ?? '') ? ' (running now)' : ' after their run finishes';
    return { ...merging(['draft', null], [` · waiting on checks: re-run once${when} as their failed logs name no file this PR changes, out of draft once green`, null]), k: 'checks' };
  }
  if (u?.call === 'rerun' || (u?.call === 'wait' && /^checks re-run/.test(u.why ?? ''))) return merging(['draft', null], [' · cancelled checks re-run, out of draft once green', null]);
  if (u?.call === 'build' || (u?.call === 'wait' && /^its check build/.test(u.why ?? ''))) return merging(['draft', null], [' · check build running, out of draft once green', null]);
  if (u?.call === 'evidence' || (u?.call === 'wait' && /^its evidence workflow/.test(u.why ?? ''))) return merging(['draft', null], [' · screenshots being taken, out of draft once they are in', null]);
  // The pass uploads screenshots desk holds and never tried to put in (undraft.mjs cellCall `upload`),
  // or tries again one whose upload was busy, throttled or crashed (its `wait`, "<n> screenshot cell(s)
  // left: …"), unless GitHub's page change has paused every upload: the screen's note names that once.
  const retry = u?.call === 'wait' && /^\d+ screenshot cell\(s\) left/.test(u.why ?? '');
  if ((u?.call === 'upload' || retry) && ctx.uploadPage) return merging(['draft', null], [' · ', null], ['screenshot uploads paused', WARN], [': GitHub\'s PR page changed, see the note', null]);
  if (u?.call === 'upload') return merging(['draft', null], [' · screenshots being uploaded, out of draft once they are in', null]);
  if (u?.call === 'wait' && /^its base /.test(u.why ?? '')) return merging(['draft', null], [' · base being synced or the PR reopened so CI runs', null]);
  if (u?.call === 'rebuilt') return merging(['draft', null], [' · check built and re-run, out of draft once green', null]);
  // Its evidence run failed for the repo, and a fix ticket in the batch takes it on for every PR it failed.
  if (u?.call === 'evidence-fix') return merging(['draft', null], [` · evidence workflow broken, ${/; (\S+) fixes it/.exec(u.why ?? '')?.[1] ?? 'a fix ticket'} fixes it, then screenshots are taken again`, null]);
  // A check pending past the limit says how long, rather than reading as checks running.
  const old = u?.call === 'wait' && /^checks/.test(u.why ?? '') ? pendingPast(prStatusOf(t)?.checks, now) : null;
  if (old) return merging([`${old.name} pending ${since(old.age)}`, WARN], [' · stuck: the next pass re-runs it', null]);
  if (u?.call === 'wait') return merging(['draft', null], [` · ${/^checks/.test(u.why ?? '') ? 'checks running' : 'GitHub is still checking for conflicts'}, out of draft once green`, null]);
  if (u?.call === 'ready' || u?.call === 'failed') return merging(['draft', null], [' · out of draft at the next pass', null]);
  // `filled`: the person said done on its screenshots and GitHub showed no cell left (needs-you.mjs);
  // whether the pass then undrafts it is §3 pr-ready's, which the next pass reads.
  if (u?.call === 'filled') return merging(['draft', null], [' · screenshots in, the next pass takes it on', null]);
  if (t.key === q?.spine) return needs({ code: 'spine' }, ['draft', null], [' · feature spine: approve its specs', null]);
  // A pass from before skippedOnly recorded skipped checks as not green: its checks say otherwise.
  if (u?.call === 'person' && /^its checks are not green/.test(u.why ?? '') && skippedOnly(prStatusOf(t)?.checks)) return needs({ code: 'skipped' }, ['draft', null], [` · ${SKIPPED_ON_DRAFT}: undraft #${t.result.pr}`, null]);
  // A draft recorded in conflict (undraft.mjs undraftCall): gone once a try or the person resolved it,
  // its next step a review try at the new head, which the pass gives on its own; and while
  // §3 lets a conflict try go (call `conflict`) and one is left, the pass sends it to that worker.
  if (conflictRecord(u)) {
    if (draftConflictGone(t)) return merging(['draft', null], [' · conflict resolved at its new head, a review try is next', null]);
    const made = conflictTriesMade(t.fix_tries);
    if (u.call === 'conflict' && made < FIX_TRIES_MAX) return merging([`merge conflict with ${ctx.base ?? 'its base'}`, FAIL], [` · the next pass sends it to a worker, try ${made + 1} of ${FIX_TRIES_MAX}`, null]);
  }
  // Held as BASE RED at its head (fix-tries.mjs againstBase, kept as base_red) while its red checks are what
  // holds it (a conflict or any other step of the person's still is theirs): they fail as its
  // base does, so it waits on the base's repair, after which the pass updates it from the base, and is not
  // the person's. needs-you's one base red item names it where the base's red is theirs. Only while every
  // check failing now is one the hold names: beside one that is not, a red check is the PR's own, and the
  // draft is the person's as before rather than hidden until the base is repaired.
  const b = t.base_red;
  const red = failingNow(t);
  if (u?.call === 'checks' && b?.held && b.checks?.length && b.head && b.head === prStatusOf(t)?.head && red?.length && red.every((n) => b.checks.includes(n))) {
    return merging(['base red', WARN], [` · ${b.checks.join(', ')} red as ${ctx.base ?? 'its base'} is, held until it is repaired, then updated from it`, null]);
  }
  return needs({ code: 'draft', undraft: u ?? null }, ['draft', null], [` · ${draftWhy(u, !!q?.base_red && ctx.base)}`, null]);
}

// A draft's red checks now, by name: those its undraft call recorded as holding it (undraft.mjs `failing`,
// the gate's code-red checks and the red §4 State checks a person clears, kept by pass/undraft.mjs). Never
// its PR's raw status: a red Advisory or Known flaky check, an older failed run a newer one passed and a State
// check a review clears are not the person's. null for a record kept before `failing` was, which the next
// pass rewrites: until then, and while it is empty (red on no check a code fix makes green), the draft is the person's as before.
const failingNow = (t) => (Array.isArray(t.undraft?.failing) ? [...new Set(t.undraft.failing.map((f) => f.name))] : null);

// A draft's step (undraft.mjs undraftCall's action) as drawn while its base is red: a red check that §4
// Required checks does not name may be red only because the base is, so the step never offers letting it
// through under §4 Advisory checks. It says to fix it on the PR or wait for the repair, after which the
// pass updates the PR from the base. `redBase`: the red base's name, or falsy while it is not red, when
// the action is given back as it is.
const ADVISORY_STEP = /^list (.+) under §4 Advisory checks \(\/desk-setup\) to let (#\d+) through without (?:it|them), or fix (it|them) on #\d+: .*$/;
export function advisoryWhileBaseRed(action, redBase) {
  const m = redBase ? ADVISORY_STEP.exec(String(action ?? '')) : null;
  if (!m) return action;
  return `fix ${m[1]} on ${m[2]}, or wait: ${redBase} is red, so ${m[3] === 'it' ? 'it' : 'they'} may be red only because ${redBase} is; once ${redBase} is repaired, the pass updates ${m[2]} from it`;
}

// Why the pass left a PR in draft, short enough for a row, then what to do. `redBase` as
// advisoryWhileBaseRed takes it.
function draftWhy(u, redBase = null) {
  const why = String(u?.why ?? '');
  const dirty = /not clean \(([^)]*)\)/.exec(why);
  if (dirty) {
    const counts = dirty[1].split(/\s+/).filter(Boolean).map((p) => { const [k, v] = p.split('='); return /^p\d$/i.test(k) ? `${v} ${k.toUpperCase()}` : `${v} ${k}`; });
    return `review not clean: ${counts.join(', ')}`;
  }
  if (/Clean review verdict is not set/.test(why)) return 'review verdict unreadable: set §4 Clean review verdict';
  if (/clean and green/.test(why)) return 'clean and green: undraft it';
  if (!u) return 'undraft it once it is reviewed';
  return `${why.replace(/^its? /, '')}: ${advisoryWhileBaseRed(u.action, redBase) ?? 'settle it'}`;
}

// Whether following holds from `from` reaches `key`: a cycle, at any depth, that nothing releases.
// A triage park keeps its holds in held_by (heldBehindOf), so a cycle can run through one. Each pair is
// walked once per queue object, so once per listing, over the wait graph of that queue (queueGraph).
const reaches = new WeakMap();
function holdsReach(q, from, key) {
  let m = reaches.get(q);
  if (!m) reaches.set(q, (m = new Map()));
  const pair = `${from}\n${key}`;
  if (!m.has(pair)) m.set(pair, queueGraph(q).reaches(q, from, key));
  return m.get(pair);
}

export const landing = (t) => prStatusOf(t)?.state === 'OPEN';
// The open child PRs whose required checks only the default branch's copy of the workflow runs on the
// base (pr_status.behind), as `PR #n`: syncing the base starts their CI.
export const behindPrs = (q) => Object.values(q?.tickets ?? {}).filter((t) => landing(t) && Object.keys(t.pr_status.behind ?? {}).length).map((t) => `PR #${t.result.pr}`);
// How long an open PR's head and check results have gone unchanged, as the last pass read it
// (pr_status changed_at), once that is STALL_MS or more; else null. desk-q flags a Merging row that
// is, and the check-in digest lists it (stalledPrs). One waiting on the person's step (merge_after), on
// another ticket's PR to merge first (merge_order), on a fix ticket for its evidence workflow, or on the
// repo's reviewer check, is held, not stalled.
export const STALL_MS = 2 * 60 * 60 * 1000;
export const STALL_FOR = span(STALL_MS);
const stalledFor = (t, now) => {
  const ps = prStatusOf(t), at = Date.parse(ps?.changed_at ?? '');
  if (t.undraft?.call === 'evidence-fix' || gateHeldAt(t)) return null;
  return ps?.state === 'OPEN' && !keysOf(t.merge_after).length && !keysOf(t.merge_order).length && Number.isFinite(at) && now - at >= STALL_MS ? now - at : null;
};
// A PR the pass holds for the repo's failing reviewer check (gate_hold), at the head it read.
export const gateHeldAt = (t) => !!t?.gate_hold && prStatusOf(t)?.state === 'OPEN' && (t.gate_hold.head ?? null) === (prStatusOf(t)?.head ?? null);
// A done ticket whose PR the last pass read as open or closed unmerged. One merged, with no PR, or not
// read yet is done, as unmergedBlockers takes it.
const prRow = (t) => !t?.merged_at && ['OPEN', 'CLOSED'].includes(prStatusOf(t)?.state);
// A PR the user put back to draft, which the last pass recorded as their hold (`undraft` held):
// nothing undrafts or merges it until they undraft it.
export const heldDraft = (t) => {
  const ps = prStatusOf(t);
  return ps?.state === 'OPEN' && ps.isDraft === true && t.undraft?.call === 'held' && (t.undraft.pr == null || t.undraft.pr === ps.pr);
};
// The fix try a requeued ticket is on, until its worker finishes.
const fixOn = (t) => (t.fix && !t.fix.finished && t.state !== 'done' ? t.fix : null);

// A hold's blockers less those through (blockerThrough): done with a merge recorded, or with a PR
// that is merged. A PR the pass has not read yet is taken as merged or about to be; one it recorded
// open (landing) or closed still holds.
export const unmergedBlockers = (q, t) => blockersOf(t)
  .filter((p) => !blockerThrough(q.tickets?.[p]));
// Blocker `p` of `q` through on what the last pass read: a PR it has not read yet is not.
export const throughOnRecord = (q, p) => blockerThrough(q.tickets?.[p], () => prStatusOf(q.tickets?.[p])?.state ?? null);

// The tickets whose triage is running for a batch, or just finished with the admit to follow: triage.sh
// writes <state>/triage/<KEY>.log as it runs, and a ticket in no live queue row is not admitted yet. A log
// untouched for TRIAGE_LIVE_MS, or whose last session ended (endedNormally), is a triage that ended. Sorted keys, [] with none.
export const TRIAGE_LIVE_MS = 5 * 60 * 1000;
// Its last 64 KB holds the result line and the usage-limit event before it.
const TRIAGE_TAIL = 64 * 1024;
// Every triage log in `dir`: [{ key, at, end }], `at` its mtime, `end` null while it runs, else
// { limit, resetsAt } (usage-limit.mjs), limit true where Claude refused it at a limit it never resumed from.
function readTriageLogs(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => n.endsWith('.log')).map((n) => n.slice(0, -4)).flatMap((k) => {
    const file = join(dir, `${k}.log`);
    let st;
    try { st = statSync(file); } catch { return []; }
    let text = '';
    try { text = tailText(file, TRIAGE_TAIL, st.size); } catch { /* unread: taken as running */ }
    const l = /** @type {{ kind: string, resumed?: boolean, resetsAt?: number | null } | null} */ (usageLimit(text).last);
    const end = l?.kind === 'limit' && !l.resumed ? { limit: true, resetsAt: l.resetsAt } : endedNormally(text) ? { limit: false } : null;
    return [{ key: k, at: st.mtimeMs, end }];
  });
}
// Each triage log of a ticket not in the queue: { key, fresh, end }. The folder is read once a refresh
// while desk-q holds its reads (build-memo.mjs heldFile), for triagingKeys and triageWaits both.
function triageLogs(stateDir, q, now) {
  const dir = join(stateDir, 'triage');
  return heldFile(['triage logs', dir], () => readTriageLogs(dir))
    // Live tickets only: an archived one, found behind them (attachArchive), can be admitted again.
    .filter((x) => !(q?.tickets && Object.hasOwn(q.tickets, x.key)))
    .map((x) => ({ key: x.key, fresh: now - x.at < TRIAGE_LIVE_MS, end: x.end }));
}
export function triagingKeys(stateDir, q, now = Date.now()) {
  return triageLogs(stateDir, q, now).filter((x) => x.fresh && !x.end).map((x) => x.key).sort();
}
// The triages Claude refused at a usage limit that has not reset yet (one with no reset time while its
// log is fresh), not admitted since: [{ key, resetsAt }], sorted by key.
export function triageWaits(stateDir, q, now = Date.now()) {
  return triageLogs(stateDir, q, now).filter((x) => x.end?.limit && (x.end.resetsAt != null ? x.end.resetsAt * 1000 > now : x.fresh))
    .map((x) => ({ key: x.key, resetsAt: x.end.resetsAt })).sort((a, b) => a.key.localeCompare(b.key));
}
const someKeys = (ks) => `${ks.slice(0, 3).join(', ')}${ks.length > 3 ? ` +${ks.length - 3}` : ''}`;
// "triaging A-1, A-2" and "triage of A-3 waits for the usage limit (resets 14:00)", the first three
// keys of each and how many more, or '' with neither.
const triagingText = (r) => {
  const ks = r.triaging ?? [], ws = r.triageWaits ?? [];
  const resets = ws.map((w) => w.resetsAt).filter((s) => s != null);
  return [ks.length ? `triaging ${someKeys(ks)}` : '',
    ws.length ? `triage of ${someKeys(ws.map((w) => w.key))} wait${ws.length === 1 ? 's' : ''} for the usage limit${resets.length ? ` (resets ${resetsWhen(Math.min(...resets))})` : ''}` : '']
    .filter(Boolean).join(' · ');
};

function readTriageRecord(stateDir, key) {
  const p = join(stateDir, 'triage', `${key}.json`);
  if (!existsSync(p)) return null;
  try { return readJsonOrRefuse(p, `re-run triage.sh ${key}`); } catch { return { summary: '(triage record unreadable)' }; }
}
// Ticket `key`'s triage record in the state folder of `at`, a listing's repo object (`stateDir`), which
// reads each record once and drops them with the listing.
const triageRead = new WeakMap();
export function triageOf(at, key) {
  let m = triageRead.get(at);
  if (!m) triageRead.set(at, (m = new Map()));
  if (!m.has(key)) m.set(key, readTriageRecord(at.stateDir, key));
  return m.get(key);
}
// A ticket's lane: the queue's, which is what the pass runs it by, '?' included; its triage record's
// `tr` only where the queue holds none.
const laneOf = (t, tr) => t.lane || tr?.lane || '?';
// A ticket row's lane in the JSON views (repoJson's tickets, queuePageJson's rows): laneOf's, null where none is known.
const rowLane = (b, t) => { const l = laneOf(t, triageOf(b, t.key)); return l === '?' ? null : l; };

// A running ticket's stage: its worker's last marker, so it is never behind the worker, else the last
// pass's reading of the queue. `log` says which; `at` is when the worker said it, or the last pass.
function rowStage(stateDir, t, last) {
  const p = join(stateDir, 'logs', `${t.key}.log`);
  const s = t.state === 'running' ? heldFile(['log stage', p], () => logStage(p)) : null;
  return s ? { ...s, log: true } : { stage: t.stage ?? null, label: t.stage ?? null, at: last, log: false };
}

// The session registry (claude-logins.mjs readRegistry), read once a build, as desk-q audit reads it,
// and its live session ids, null when it cannot be read. While reads are held, the last one landed,
// unread until the first lands (build-memo.mjs heldRead).
const registryRead = namedRead('desk-q registry', readRegistry, () => readRegistryAsync(), Object.freeze({ ok: false, live: null, why: 'not read yet' }));
const sidSets = new WeakMap();
const liveSessions = () => {
  const g = registryRead();
  if (!Array.isArray(g?.live)) return null;
  if (!sidSets.has(g)) sidSets.set(g, new Set(g.live.map((a) => a.sessionId)));
  return sidSets.get(g);
};
// Whether running ticket `t`'s worker has gone before a pass records it, by the audit's own test
// (desk-q-audit.mjs workerLive). With the registry unread, a local ticket is never gone, nor is one
// whose log in `stateDir` is still being written (logFresh), which is read only once the registry
// says it has gone.
// `sids` is a read the caller made (liveSessions), so a screen built from a load never reads it again;
// a caller with none (groupsNow, stalledPrs) reads the registry here.
// The registry is read only for a ticket with a session to look up, so a build with none never runs claude.
const workerGone = (t, sids = liveSessions, stateDir = null) => t?.state === 'running'
  && workerLive(t, t.session_id ? sids() : null) === false && (runsInCloud(t) || !stateDir || !logFresh(stateDir, t.key));
// liveSessions, read at most once by whatever keeps it: a loaded batch, read as it loads. `read` is
// what it read, as modelWire carries it: the ids as a list, null where the registry was unreadable,
// undefined where nothing asked yet.
const sessionsOnce = () => {
  let s;
  const once = () => (s === undefined ? (s = liveSessions()) : s);
  once.read = () => (s === undefined ? undefined : s && [...s]);
  return once;
};
// A loaded batch's read carried by modelWire, given back as sessionsOnce gives it, so a listing read
// from desk-ui judges its workers by the server's one read. Unread there, it is read here, once.
const sessionsFrom = (read) => {
  if (read === undefined) return sessionsOnce();
  const s = read && new Set(read);
  const once = () => s;
  once.read = () => read;
  return once;
};

// Every set-up repo's standing batch, with its queue where it has one, each followed by the repo's
// named batches. A queue that will not parse is reported on its batch rather than stopping the rest.
// `id` names the row: the repo's slug for its standing batch, `<slug>:<name>` for a named one, which
// `word` (`<repo>:<name>`) is typed as and `name` shows as `<repo> · <name> (<base>)`. `repo` is the
// repo's own name, which the repo-wide commands (the supervisor) take.
// A slug's name without its owner, and each slug's name as desk-q shows it (desk-env.mjs).
export { shortName, shownNames } from './desk-env.mjs';

// With `word`, only the repo it names (resolveRepo) is loaded: every other batch is read only for its
// names and its running workers (lightBatch), so a slow batch elsewhere never holds up its listing.
export const loadRepos = (now = Date.now(), word = null) => oneBuild(() => loadAll(now, word));
function loadAll(now, word) {
  // A row set since the last load (person-use-floor, the caps) reads as set now.
  rereadChangedMachineProfile();
  const claims = repoPortClaims();
  const names = shownNames(claims.map((c) => c.slug));
  const listed = claims.flatMap((c, i) => {
    const name = names[i];
    const limits = concurrencyLimits(repoConfigValue(c.slug, 'concurrency'));
    return listBatches(c.slug).map((b) => ({ c, name, batch: b.name, limits }));
  });
  const light = word ? listed.map((x) => lightBatch(x.c, x.name, x.batch, x.limits)) : [];
  const slug = word && light.length ? resolveRepo(light, word).slug : null;
  const all = listed.filter((x) => !slug || x.c.slug === slug).map((x) => loadBatch(x.c, x.name, x.batch, x.limits, now));
  const others = light.filter((x) => x.slug !== slug);
  // Every batch carries the machine's load, so a repo's screen can say when the machine cap, not the
  // batch's own workers, is what holds its ready tickets back. `others` are the batches not loaded.
  const machine = { running: machineRunning([...all, ...others]), cap: machineCap(), others };
  // And its repo's cloud sessions, every batch's, as the pass counts them against §3b "Cloud sessions at
  // once", so a named batch's screen names that limit when a sibling batch fills it.
  const cloud = new Map();
  for (const r of all) if (!r.error) cloud.set(r.slug, (cloud.get(r.slug) ?? 0) + cloudRunning(r));
  for (const r of all) { r.machine = machine; r.repoCloud = cloud.get(r.slug) ?? 0; }
  return all;
}

// loadRepos's listing as JSON, which desk-ui serves (GET /api/model) and desk-q reads back with
// modelRepos into the same shape, so both print through the same views. A row names its ticket by key,
// and the hold context, whose readers are functions, is read again from the files it names.
export const MODEL_VERSION = 1;
// The oldest listing read again before it is shown, by desk-q's open screen and by desk-ui for desk-q:
// the ages and stalls it holds move with the clock, which no file stamp or watcher sees.
export const REREAD_MS = 30 * 1000;
const rowKeys = (rows) => (rows ?? []).map(({ t, ...x }) => ({ ...x, key: t.key }));
export function modelWire(repos, at) {
  return { v: MODEL_VERSION, at, machine: repos[0]?.machine ?? null,
    // A spread, not the queue itself: JSON would ask the archive behind its tickets for a toJSON.
    // `sids` is the batch's live session read (sessionsOnce), carried as the ids it read; left out unread.
    repos: repos.map(({ ctx, machine, rows, prs, q, sids, ...r }) => {
      const read = sids?.read?.();
      return { ...r, ...(read === undefined ? {} : { sids: read }), q: q && { ...q, tickets: { ...q.tickets } }, rows: rowKeys(rows), prs: rowKeys(prs) };
    }) };
}
// The listing a modelWire carries, or null for a version this code does not know or no repo.
export function modelRepos(wire) {
  if (wire?.v !== MODEL_VERSION || !Array.isArray(wire.repos) || !wire.repos.length) return null;
  const machine = wire.machine ?? { running: 0, cap: machineCap(), others: [] };
  return wire.repos.map((w) => {
    const r = { ...w, machine, sids: sessionsFrom(w.sids) };
    if (r.q) attachArchive(r.q, r.queuePath);
    const tie = (rows) => rows.map(({ key, ...x }) => ({ t: r.q.tickets[key], ...x }));
    r.ctx = r.q ? holdContext(r) : NOBODY;
    r.rows = tie(w.rows ?? []);
    r.prs = tie(w.prs ?? []);
    return r;
  });
}

// What loadRepos reads, as one string of modification times and sizes, so an open screen rereads only
// once it changes: the repos' configs, the upload queue, the machine profile, and each batch's queue folder and state
// folder with every entry in it. A folder's own time moves as an entry in it is added, removed or replaced. Logs (logs/, any
// *.log) and the read-only clones (ref/) are left out (quietStateName): workers write them all the time.
// The stamp's walk, written once: it yields each ['stat' | 'readdir', path] it needs and is sent the
// answer, or an Error, so stateStamp answers it synchronously and stateStampAsync without blocking.
function* stampOf(path, depth, out) {
  const st = yield ['stat', path];
  if (st instanceof Error) { out.push(`${path} -`); return; }
  out.push(`${path} ${st.mtimeMs} ${st.size}`);
  if (!depth || !st.isDirectory()) return;
  const names = yield ['readdir', path];
  for (const n of names instanceof Error ? [] : names.sort()) if (!quietStateName(n)) yield* stampOf(join(path, n), depth - 1, out);
}
function* stampWalk() {
  const out = [];
  const repos = join(deskConfigRoot(), 'repos');
  yield* stampOf(repos, 2, out);
  const slugs = yield ['readdir', repos];
  for (const slug of slugs instanceof Error ? [] : slugs.sort()) {
    for (const b of listBatches(slug)) { yield* stampOf(dirname(b.queue), 1, out); yield* stampOf(b.state, 1, out); }
  }
  yield* stampOf(uploadQueueFile(), 0, out);
  yield* stampOf(machineProfilePath(), 0, out);
  // The subscriptions file too: a default or a pin changed from another terminal shows at the next tick.
  yield* stampOf(subscriptionsPath(), 0, out);
  return out.join('\n');
}
const SYNC_FS = { stat: statSync, readdir: readdirSync };
const ASYNC_FS = { stat, readdir };
// Read from the disk itself, never a build's held index of files (build-memo.mjs freshRead): it is how
// an open screen learns that the index is stale.
const stateStamp = () => freshRead(stampNow);
function stampNow() {
  const walk = stampWalk();
  let step = walk.next();
  while (!step.done) {
    let answer;
    try { answer = SYNC_FS[step.value[0]](step.value[1]); } catch (e) { answer = e; }
    step = walk.next(answer);
  }
  return step.value;
}
// stateStamp's string, read without blocking: an open screen's tick takes it, so a key pressed
// meanwhile is answered at once.
async function stateStampAsync() {
  const walk = stampWalk();
  let step = walk.next();
  while (!step.done) {
    let answer;
    try { answer = await ASYNC_FS[step.value[0]](step.value[1]); } catch (e) { answer = e; }
    step = walk.next(answer);
  }
  return step.value;
}

// A batch's names, as loadBatch gives them: its repo's for the standing batch, else its own with its base.
function batchNames(c, repoName, batch, q) {
  if (!batch) return { name: repoName, repo: repoName, word: repoName, id: c.slug };
  const base = typeof q?.base === 'string' && q.base.trim() ? ` (${q.base.trim()})` : '';
  return { name: `${repoName} · ${batch}${base}`, repo: repoName, word: `${repoName}:${batch}`, id: `${c.slug}:${batch}` };
}

// A batch read only for its names, its running workers and its usage hold, shaped as machineRunning,
// runningOn and holdOut read a loaded one. An unreadable queue keeps its error, so it counts at its cap.
function lightBatch(c, repoName, batch, limits) {
  const { state: stateDir, queue: queuePath } = batchPaths(c.slug, batch);
  let q = null, error = null;
  if (existsSync(queuePath)) { try { q = readJsonOrRefuse(queuePath, 'restore it, or start a new batch there'); } catch (e) { error = describeCrash(e); } }
  // A worker that said it finished, or has gone, holds no slot (`finishing`), as a loaded batch counts it.
  const sids = sessionsOnce();
  const rows = Object.values(q?.tickets ?? {}).filter((t) => t?.state === 'running' && rowStage(stateDir, t, null).done !== true && !workerGone(t, sids, stateDir)).map((t) => ({ t, k: 'running' }));
  return { ...batchNames(c, repoName, batch, q), slug: c.slug, batch, stateDir, cap: limits.cap, error, rows, prs: [], baseFixLive: baseFixRunning(q, sids), q: q && { base: q.base, base_fix: q.base_fix, usage_hold: q.usage_hold } };
}

// The tickets done today (the local day): merged then, or with no PR to merge, finished then. Archived
// ones count too: the archive takes merged tickets off the live queue, so a count of live ones fell as
// work finished. A ticket stays counted until the day ends; one with no time recorded counts, as nothing
// says it finished another day.
export function doneToday(q, now = Date.now()) {
  return doneTodayEntries(q, now).length;
}

// The [key, ticket] pairs doneToday counts, so the Queue's Done rows (queuePageJson) list exactly the
// tickets its header's done figure counts.
export function doneTodayEntries(q, now = Date.now()) {
  const day = new Date(now).toDateString();
  const today = (t) => { const at = Date.parse(t.merged_at ?? t.updated_at ?? ''); return !Number.isFinite(at) || new Date(at).toDateString() === day; };
  return Object.entries(everyTicket(q)).filter(([, t]) => t?.state === 'done' && !prRow(t) && today(t));
}

function loadBatch(c, repoName, batch, limits, now) {
  const { state: stateDir, queue: queuePath } = batchPaths(c.slug, batch);
  const r = { name: repoName, repo: repoName, word: repoName, id: c.slug, slug: c.slug, batch, claim: c, stateDir, queuePath, cap: limits.cap, q: null, error: null, asks: batch == null ? readAsks(stateDir) : [] };
  if (existsSync(queuePath)) {
    // Archived tickets are found by key behind the live ones (queue-store.mjs attachArchive).
    try { r.q = attachArchive(readJsonOrRefuse(queuePath, 'restore it, or start a new batch there'), queuePath); } catch (e) { r.error = describeCrash(e); }
  }
  Object.assign(r, batchNames(c, repoName, batch, r.q));
  const beat = lastBeat(stateDir, queuePath);
  // The last pass, not the last beat: a supervisor's idle tick refreshes the beat and runs no pass.
  r.last = beat?.pass ?? null;
  r.next = beat?.next ?? null;
  r.live = liveBeat(beat, now);
  r.session = beat?.session ?? null;
  r.loop = beat?.loop ?? null;
  // The loop's tick a pass run by hand carried, still to come when it ran (borrow.mjs loopTick), and
  // the loop pass its interval runs from (loopFrom).
  r.tick = beat?.tick ?? null;
  r.from = beat ? loopFrom(beat) : null;
  r.stoppedAt = beat ? stoppedAt(beat) : null;
  r.sids = sessionsOnce();
  // The last pass's line (pass-metrics.mjs): its collisions, per-ticket holds, priority holds and the
  // cap it ran under. Read before the rows' states, which its priority holds move to waiting.
  r.passLine = latestLine(stateDir);
  r.passHolds = passHolds(r.passLine);
  r.ctx = r.q ? holdContext(r) : NOBODY;
  r.baseFixLive = baseFixRunning(r.q, r.sids);
  const rows = Object.values(r.q?.tickets ?? {});
  // A row's place is queue.mjs's: its position among the unfinished tickets, where a failed one
  // keeps its slot and has no place.
  let place = 0;
  r.rows = rows.filter((t) => t.state !== 'done').map((t) => ({ t, k: shownState(r.q, t, r.ctx), pos: t.state === 'failed' ? null : ++place, st: rowStage(stateDir, t, r.last) }));
  r.places = place;
  // A done ticket whose PR has not merged has no place and no date: only the Queue shows it.
  r.prs = rows.filter(prRow).map((t) => ({ t, k: shownState(r.q, t, r.ctx), pos: null, pr: true, st: rowStage(stateDir, t, r.last) }));
  r.done = doneToday(r.q, now);
  r.workers = r.q ? batchConcurrency(r.q, limits).n : null;
  r.triaging = triagingKeys(stateDir, r.q, now);
  r.triageWaits = triageWaits(stateDir, r.q, now);
  r.run = r.q ? whoRuns(r) : null;
  r.stall = r.q ? stallOf(r, now) : null;
  return r;
}

// The tickets the last pass held back on a shared file's budget, { key: { with, holds } }, running or
// handed off, from the collisions its line in passes.jsonl records (pass.mjs budgetHolds): a collision
// recorded on a ticket holds nothing until those tickets fill a file's places. None with no line to read.
// `rec` is the last whole line (pass-metrics.mjs latestLine), null with none.
function passHolds(rec) {
  return Object.fromEntries((rec?.collisions ?? []).filter((c) => c?.key && Array.isArray(c.with)).map((c) => [c.key, {
    with: c.with,
    // Each file at its budget with its places and the tickets filling them, where the pass recorded
    // them; a line from before that records none, and desk-q then names no file.
    holds: (Array.isArray(c.holds) ? c.holds : []).filter((h) => typeof h?.file === 'string' && Number.isInteger(h.k) && Array.isArray(h.with)),
  }]));
}

// Whether the batch is not yet finished: a ticket not done, or a PR not merged.
const unfinished = (r) => r.rows.length > 0 || r.prs.length > 0;

// Who runs the batch's passes: the supervisor once the batch was handed to it (the queue's
// `supervised`), else a session. A standing batch is always marked handed over, so in a repo whose
// "Batches run by" row is not `supervisor` a handed-over batch is the supervisor's only where the
// supervisor ran its last pass or is loaded now: it runs every handed-over queue whatever the row says
// (an epic's plan hands one over, `supervisor on` loads it). `set` is that row as written (unset reads
// `session`, so no ▲ hand-over shows for it), `unset` that it has none.
// `agent` is 'loaded' or 'off' for a handed-over batch not yet finished, read with one launchctl
// print (or systemctl call) per refresh, and `exit` the loaded agent's failed last run, when it cannot
// start. With no launchd, and no systemd user manager that answers, there is no supervisor, so every
// batch is a session's.
function whoRuns(r) {
  if (!canSupervise()) return { by: 'session', set: 'session', unset: false, agent: null, exit: null };
  let raw = null;
  try { raw = repoConfigValue(r.slug, 'batches-run-by'); } catch { /* a row that cannot be read is unset */ }
  const { value: set, unset } = runBySetting(raw);
  const handed = r.q.supervised === true;
  const a = handed && unfinished(r) ? supervisorAgent(r.slug) : null;
  const by = handed && (set === 'supervisor' || r.q.pass?.by === 'supervisor' || a?.loaded) ? 'supervisor' : 'session';
  const agent = by === 'supervisor' && a ? a : null;
  return { by, set, unset, agent: agent ? (agent.loaded ? 'loaded' : 'off') : null, exit: agent?.exit ?? null };
}

// ---- a batch that has stopped moving -------------------------------------------------------------
// What the pass record (pass.mjs recordPass) and the supervisor's own files say about a batch whose
// passes run but move nothing, or cannot run:
//   noProgress  how long nothing started, merged or was released, once that is NO_PROGRESS_MS or more
//               while the last pass held something it could have started (`held`, its reason, and
//               `hold`, the same as the pass's structured hold, or null from a pass that wrote none),
//               counted only while a ticket was ready, running or waiting; a requeue restarts that
//               ticket's clock
//   idle        { since }: the batch holds no unfinished ticket or PR, `since` its last progress or null
//   errors      { n, error } once ERROR_STREAK passes in a row have errored
//   sessionToo  a session ran a pass within LIVE_MS of a batch the loaded supervisor runs
//   cannotStart the loaded agent's failed last run, { code, why }, `why` its own log's last line
//   driver      { at, reason }: the merge driver the supervisor started stopped with a failure, or
//               could not start, and none runs now. a stopped one's `reason` is only a FAIL line, or null; with
//               `code` 143 it was stopped (a release install, a supervisor stop). None while
//               supervisor.json records the batch idle, unless the driver started after it went idle
//   oldCode     which of the loaded supervisor agent and its running merge driver run other desk code than
//               is installed, read now: a pass's own record can predate the install, or outlive the reload
const NO_PROGRESS_MS = HOUR;
const ERROR_STREAK = 2;
export const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };
// A file's last 4 KB as its non-blank lines, or none with no file.
const tailLines = (p) => { try { return tailText(p, 4096).split('\n').map((l) => l.trim()).filter(Boolean); } catch { return []; } };
export const timeOf = (s) => { const t = Date.parse(s ?? ''); return Number.isFinite(t) ? t : null; };
function stallOf(r, now) {
  const rec = r.q.pass && typeof r.q.pass === 'object' ? r.q.pass : {};
  const sup = r.run?.by === 'supervisor' ? readJson(join(r.stateDir, 'supervisor.json')) : null;
  const loaded = r.run?.agent === 'loaded';
  // The clock runs only while a ticket is ready, running or waiting: from the later of the last progress
  // and the earliest such ticket's admission or requeue, so time the queue sat empty, or a ticket sat
  // parked or failed, is not counted.
  const open = r.rows.filter((x) => MOVABLE_STATES.includes(x.k));
  const openSince = (t) => { const at = [timeOf(t.added_at), timeOf(t.requeued_at)].filter((v) => v != null); return at.length ? Math.max(...at) : Infinity; };
  const admitted = Math.min(...open.map((x) => openSince(x.t)));
  const progress = timeOf(rec.progress_at);
  const from = !open.length ? null : progress == null ? admitted : Number.isFinite(admitted) ? Math.max(progress, admitted) : progress;
  const quiet = r.live && rec.held && Number.isFinite(from) && now - from >= NO_PROGRESS_MS ? now - from : null;
  const session = timeOf(rec.session_at ?? (rec.by === 'session' ? rec.at : null));
  const errors = Number(rec.errors) >= ERROR_STREAK ? { n: Number(rec.errors), error: String(rec.error ?? 'no error recorded') } : null;
  const cannotStart = loaded && r.run.exit ? { ...r.run.exit, why: tailLines(join(r.stateDir, 'supervisor.agent.log')).at(-1) ?? r.run.exit.why } : null;
  const holder = mergeDriverHolder(r.stateDir);
  let driver = null;
  // An idle batch runs no driver, but the repo's one driver keeps its record here in the standing batch,
  // so one started for another batch since this one went idle still counts.
  const idle = sup?.idle && !(timeOf(sup.driver?.started) > (timeOf(sup.idle_at) ?? Infinity));
  if (sup && !idle && holder == null && unfinished(r)) {
    const d = sup.driver;
    let at = null;
    try { at = statSync(join(r.stateDir, 'merge-driver.log')).mtimeMs; } catch { /* no log */ }
    // A retry the supervisor started after a failure keeps its pid recorded once it dies too, so with
    // no driver running, failures alone say it stopped. The supervisor keeps the driver's last line as
    // its reason when it logged no FAIL line, which is then only what it was doing, so none is shown.
    if (d && (d.failures ?? 0) > 0) {
      const said = String(d.reason ?? '');
      const code = Number.isInteger(d.code) ? d.code : null;
      driver = { at, code, reason: /^FAIL/.test(said) ? said : null };
    }
    else {
      const last = tailLines(join(r.stateDir, 'supervisor.log')).filter((l) => l.includes('merge driver: ')).at(-1) ?? '';
      const m = /merge driver: could not start: (.*)/.exec(last);
      if (m) driver = { at: null, reason: m[1], start: true };
    }
  }
  const installed = readInstalled();
  const old = { supervisor: loaded && oldCode(agentVersion(r.slug), installed),
    driver: r.run?.by === 'supervisor' && typeof holder === 'number' && oldCode(lockVersion(r.stateDir), installed) };
  return { noProgress: quiet, idle: unfinished(r) ? null : { since: progress }, held: rec.held ?? null, hold: rec.hold && typeof rec.hold === 'object' ? rec.hold : null,
    errors, sessionToo: loaded && session != null && now - session < LIVE_MS, cannotStart, driver,
    oldCode: old.supervisor || old.driver ? old : null };
}
// The batch's hold on a usage limit, as the last pass recorded it (pass.mjs usage_hold), in one
// sentence, or null with none. It lifts by itself, so it says what lifts it sooner.
export function usageHoldOf(r) {
  const h = r.q?.usage_hold;
  if (!h || typeof h !== 'object') return null;
  const n = Array.isArray(h.paused) ? h.paused.length : 0;
  return `held on ${limitName(h.type)}${h.resets_at != null ? ` until ${resetsWhen(h.resets_at)}` : ''}: nothing new starts` +
    `${n ? `, and ${n} paused worker${n === 1 ? '' : 's'} wait${n === 1 ? 's' : ''}` : ''}. It carries on by itself once the limit lifts`;
}
// A session runs a batch the repo sets to the supervisor: its next batch hands over at Stage 4.
const handsOver = (r) => r.run?.by === 'session' && r.run.set === 'supervisor';
const supervisorOff = (r) => r.run?.agent === 'off';
// A batch a session runs whose loop stopped after its last pass found it idle (pass.mjs `idle_at`): the
// session ended the loop on purpose, so a ticket admitted since waits for it to restart, not on a fault.
export const idleStopped = (r) => !r.live && r.last != null && r.run?.by === 'session' && idlePass(r.q);
// A batch a session runs whose passes stopped with a ticket they could move: that session's /loop
// ended. needs-you lists the same batches as stalled ones.
export const sessionStalled = (r) => r.last != null && r.run?.by === 'session' && passesPaused(r) && !idleStopped(r);

// How many of the repo's tickets and unmerged PRs are in a shown state.
const count = (r, k) => [...r.rows, ...(r.prs ?? [])].filter((x) => groupOf(x.k) === k).length;
// A batch's base conflict fix holds a worker while it runs: the pass counts it against both caps. One
// whose session the registry, read, does not list has gone, as workerGone judges a ticket's; a batch
// records which as it loads (`baseFixLive`).
const baseFixRunning = (q, sids = liveSessions) => baseFixLive(q, q?.base_fix?.running ? sids() : null) !== false;
/** @type {(r: any) => number} */
const baseFixes = (r) => (r.batches ? r.batches.reduce((a, b) => a + baseFixes(b), 0) : (r.baseFixLive ?? Boolean(r.q?.base_fix?.running)) ? 1 : 0);
// A repo's or batch's running tickets in a cloud session: each holds no worker slot here, only one of
// §3b "Cloud sessions at once".
// §3b "Cloud sessions at once" as { n, bad }: its default where the repo has no config to read.
// §3b "Cloud sessions at once", or the cap the last pass moved it to where it adjusts from data
// (cloudCapOf, cloud-cap.mjs): the start wait and the forecast both count against it.
const cloudLimit = (r) => {
  let l;
  try { l = cloudSessions(repoConfigValue(r.slug, 'cloud-sessions')); } catch { l = cloudSessions(null); }
  return l.bad ? l : { ...l, n: cloudCapOf(r)?.n ?? l.n };
};
const cloudRunning = (r) => (r.rows ? [...r.rows, ...(r.prs ?? [])].filter((x) => groupOf(x.k) === 'running' && runsInCloud(x.t)).length : 0);
// The workers a repo or batch has running on this computer: its running tickets but those in a cloud
// session, and its base conflict fix.
const workersRunning = (r) => (r.rows ? count(r, 'running') - cloudRunning(r) : 0) + baseFixes(r);
// Its workers against its own number, "1 of 2", or above it, where the pass borrowed machine slots
// (borrow.mjs), the borrowing in words, "5 (2 own + 3 borrowed)" ("2+3" `compact`): "5 of 2" read as a
// broken limit.
export function workersText(r, compact = false) {
  const n = workersRunning(r), own = r.workers;
  if (!(n > own)) return compact ? `${n}/${own}` : `${n} of ${own}`;
  // A count of 0 is a pause, which borrowing never undoes: those are finishing, and none starts.
  if (!(own > 0)) return compact ? `${n}/0` : `${n} (paused at 0: none new starts)`;
  return compact ? `${own}+${n - own}` : `${n} (${own} own + ${n - own} borrowed)`;
}
// Every repo's workers together, as the pass counts them against the machine cap (borrow.mjs
// machineBudget): a batch whose queue cannot be read counts at its repo's cap, the most it could run.
// A scoped load's other batches (loadRepos `others`) count too.
const withOthers = (repos) => [...repos, ...(repos.find((r) => r.machine)?.machine.others ?? [])];
const workersOf = (r) => (r.error ? r.cap ?? 0 : workersRunning(r));
/** @type {(repos: any[]) => number} */
export const machineRunning = (repos) => withOthers(repos).reduce((a, r) => a + workersOf(r), 0);
// The same workers weighed against the machine profile's memory ceiling, each at its repo's config §3b
// "Worker memory weight (GB)" (borrow.mjs repoWeights). `weightOf` gives a repo's raw row by slug.
//   -> { used, ceiling, light, heavy } in GB (light and heavy the least and most a repo's worker weighs),
//      or null with no ceiling or no machine cap
/** @param {any[]} repos @param {{ cap?: number | null, ceiling?: number | null, weightOf?: (slug: string) => any }} [opts] */
export function machineMemory(repos, { cap, ceiling = machineCeiling(), weightOf = repoWeightRaw } = {}) {
  if (cap == null || ceiling == null) return null;
  const all = withOthers(repos);
  const gb = repoWeights(all.map((r) => r.slug), { ceiling, cap, raw: weightOf });
  const each = all.length ? Object.values(gb) : [flatShare(ceiling, cap)];
  return { used: weighedGB(all.map((r) => [r.slug, workersOf(r)]), (s) => gb[s]), ceiling, light: Math.min(...each), heavy: Math.max(...each) };
}
// A batch's merge driver while it holds its lock: how long it has held it (the lock's mtime, set as it
// writes its pid) and the last line of its log. Null once it has stopped, which stallOf's note covers.
function driverUp(b, now = Date.now()) {
  if (!b.stateDir || mergeDriverHolder(b.stateDir) == null) return null;
  let at = null;
  try { at = statSync(join(b.stateDir, 'merge-driver.lock.d')).mtimeMs; } catch { /* released since */ }
  return { b, up: at == null ? null : Math.max(0, now - at), last: tailLines(join(b.stateDir, 'merge-driver.log')).at(-1) ?? null };
}
// The merge drivers running in every repo here, each batch's state folder once.
const machineDrivers = (repos, now = Date.now()) => {
  const dirs = new Set(withOthers(repos).flatMap((r) => r.batches ?? [r]).map((b) => b.stateDir).filter(Boolean));
  return [...dirs].filter((d) => driverUp({ stateDir: d }, now)).length;
};
// The OpenCode Go or Codex subscription a worker's session runs on, as its record names it (a ticket's
// `login`, start-login.mjs goPick and codexPick; a base fix try's own record, pass.mjs spawnBaseFix):
// { tool, dir }, or null for a session on a Claude login. Such a session keeps the pass's own Claude
// login for everything else, so spawn-worker.sh records that login for it too.
const subOfRun = (rec) => (rec?.go?.key_file ? { tool: GO, dir: resolve(rec.go.key_file) }
  : rec?.codex?.folder ? { tool: 'codex', dir: resolve(rec.codex.folder) } : null);
// The workers running on one Claude login, by the login spawn-worker.sh recorded for each
// (claude-logins.mjs), a worker with no record on the default, or with `sub` ({ tool, dir }) on that
// OpenCode Go or Codex subscription, by its record (subOfRun). A worker on such a subscription is never a
// Claude login's. A batch whose queue cannot be read counts at its repo's cap against a Claude login.
// With `split`, { local, cloud }: a cloud session runs on the login too, but holds no worker here.
export function runningOn(repos, login, { split = false, sub = null } = {}) {
  let local = 0, cloud = 0;
  const mine = sub ? (k, rec) => { const s = subOfRun(rec); return s?.tool === sub.tool && s.dir === resolve(sub.dir); }
    : (k, rec, dir) => !subOfRun(rec) && workerLoginDir(dir, k) === login.configDir;
  for (const r of withOthers(repos)) {
    if (r.error) { if (!sub) local += r.cap ?? 0; continue; }
    for (const b of r.batches ?? [r]) {
      for (const x of (b.rows ?? []).filter((y) => groupOf(y.k) === 'running' && mine(y.t.key, y.t.login, b.stateDir))) if (runsInCloud(x.t)) cloud++; else local++;
      if (baseFixes(b) && mine(baseFixKey(b.q.base ?? 'base'), b.q?.base_fix, b.stateDir)) local++;
    }
  }
  return split ? { local, cloud } : local + cloud;
}
// This desk-q's login, its CLAUDE_CONFIG_DIR's, as a pass's is. Null when the subscriptions file cannot
// be read, which reads and probes as no login was named.
const ownLogin = () => { try { return loginOf(process.env.CLAUDE_CONFIG_DIR); } catch { return null; } };
// The logins in rotation or on standby besides desk-q's own. The default no file lists counts only
// beside a folder under the logins folder: alone, it is the fallback for one login kept elsewhere under
// CLAUDE_CONFIG_DIR. None when the subscriptions file cannot be read, so desk-q then treats its own
// login as the only one.
const otherLogins = (own) => {
  try {
    const folders = claudeLogins().some((l) => l.source === 'found');
    return probeLogins().filter((l) => l.dir !== own?.dir && (l.configDir || l.source === 'file' || folders));
  } catch { return []; }
};
// Whether the scheduled probe covers a login: the default and each a repo is pinned to (workLoginDirs).
// Every login, when the repos' rows cannot be read, so a bad config leaves no reading to go stale.
const probedBy = () => { try { const dirs = workLoginDirs(); return (l) => dirs.has(l.dir); } catch { return () => true; } };
// The login the usage line shows: the default, named by null, whichever login this desk-q started on
// while there are others. With none, its own: one login under CLAUDE_CONFIG_DIR still shows its probe's
// reading, and so does the one login a subscriptions file leaves in use.
const lineLogin = () => { const own = ownLogin(); return own?.configDir && otherLogins(own).length ? null : own; };
// The probes an open desk-q makes now. With one login, its probe while no worker anywhere keeps the
// reading fresh. With more, the default and each login a repo is pinned to, desk-q's own among them,
// while no worker runs on it, judged on that login's own probe reading. A subscription no repo runs on
// is never probed, desk-q's own included; with no rule, as one login no file names, desk-q's own is.
// With accounts pinned, ~/.claude is the person's own Claude Code and is never probed.
//   -> [{ login }]
// True when the subscriptions file pins Claude folders to accounts; false with none, or one unreadable.
const pinnedFile = () => { try { return multiAccount(readSubscriptions(subscriptionsPath())); } catch { return false; } };
const pinnedOwn = (own) => !!own && !own.configDir && pinnedFile();
/** @param {any[]} repos @param {{ now?: number }} [opts] */
export function probesDue(repos, { now } = {}) {
  const own = ownLogin();
  const others = otherLogins(own);
  const probed = probedBy();
  const probeOwn = !pinnedOwn(own) && (!own || own.rule == null || (inUse(own) && probed(own)));
  if (!own || !others.length) return probeOwn && probeDue({ running: machineRunning(repos), reading: readUsage({ login: own, now }), now }) ? [{ login: own }] : [];
  return [...(probeOwn ? [own] : []), ...others.filter(probed)].filter((login) => probeDue({ running: runningOn(repos, login), reading: readLoginUsage({ login, now }), now })).map((login) => ({ login }));
}
// Whether desk-ui's server probes `login` when its probesDue makes it due. The server starts with no
// CLAUDE_CONFIG_DIR, so a config folder reaches its probes only as one of otherLogins: in rotation or
// on standby, and probed. A folder with no rule (only a CLAUDE_CONFIG_DIR names it, or one found under
// the logins folder with no subscriptions file) never does, so the desk-q naming it probes it itself.
// The default is the server's own login, probed as a desk-q on it would.
/** @param {any} login */
export function serverProbesLogin(login) {
  if (!login?.configDir) return true;
  return inUse(login) && probedBy()(login);
}
// The repo's tickets and unmerged PRs in Needs you: what its count is, and what /desk-needs-you asks about.
export const needsRows = (r) => [...r.rows, ...(r.prs ?? [])].filter((x) => groupOf(x.k) === 'needs');
// Waiting's count, from needsCount's figures `nc`: the rows in a waiting state, and needsCount's
// stepRows, each held only behind an item Needs you lists (a person's step, a blocker with no PR, plan-
// first work). That item is what needs the person and is counted once, so the ticket behind it is drawn
// under Waiting (repoParts), and every count of Needs you equals its rows.
const waitingCount = (r, nc) => count(r, 'waiting') + (nc?.stepRows?.length ?? 0);
// The repo's needsCount where it has one to count (a readable batch, or a session's ask), else null.
const countOf = (r) => (r.error || (!r.q && !r.asks?.length) ? null : needsCount(r));
// Whether a ticket waits on the person (a needsCount row, or one held behind their step), and so has no
// date: an item that is no ticket (a step, a check, a sign-in) leaves no ticket undated.
export const ticketWaitsOnYou = (c) => (c?.rows?.length ?? 0) + (c?.stepRows?.length ?? 0) > 0;
// A check for a session nobody has taken on is something for the user too, though not counted as needing them.
const attention = (r) => { const c = countOf(r); return c ? c.shown + (c.follows?.length ?? 0) : 0; };
// A repo with no batch still has a row while a session's ask waits on the person (asks.mjs).
const hasBatch = (r) => r.q != null || r.error != null || r.asks?.length > 0;

// Live batches first, freshest first; then quiet ones with something for the user (a ticket, a
// supervisor to turn back on or that cannot start, a session's loop that stopped, an idle one with a
// ticket admitted since, failing passes, or an unfinished batch to hand over), most first.
export function shownRepos(repos, all) {
  const b = repos.filter(hasBatch);
  const live = b.filter((r) => r.live).sort((a, c) => c.last - a.last);
  const you = new Map(b.map((r) => [r, r.live ? 0 : attention(r)]));
  const quiet = b.filter((r) => !r.live && (all || r.error || you.get(r) > 0 || supervisorOff(r) || sessionStalled(r) || (idleStopped(r) && movable(r)) || r.stall?.cannotStart || r.stall?.errors || (handsOver(r) && unfinished(r))))
    .sort((a, c) => you.get(c) - you.get(a));
  return [...live, ...quiet];
}

// One repo's batches as one: named with the repo, its counts their sums, its last pass the latest of
// a batch with work left (of any batch when none has), so a finished batch's idle or stopped loop
// never hides one still working, its workers their total within the repo's cap. Each row keeps its
// batch as `b`, which acts on it. A repo whose only batch is its standing one is that batch. A batch
// whose queue cannot be read is left out of the sums and kept in `unreadable`; the row is unreadable
// only when every batch is.
export function repoRow(bs) {
  if (bs.length === 1 && !bs[0].batch) return bs[0];
  const ok = bs.filter((b) => !b.error), working = ok.filter(unfinished);
  const lead = (working.length ? working : ok.length ? ok : bs).reduce((a, b) => ((b.last ?? -Infinity) > (a.last ?? -Infinity) ? b : a));
  const tag = (b, xs) => xs.map((x) => ({ ...x, b }));
  // Idle only with every batch finished, since the latest of them.
  const sinces = ok.map((b) => b.stall?.idle?.since).filter((s) => s != null);
  const stall = lead.stall?.idle ? { ...lead.stall, idle: { since: sinces.length ? Math.max(...sinces) : null } } : lead.stall;
  return { ...lead, name: lead.repo, stall, word: lead.repo, id: lead.slug, batch: null, batches: ok,
    unreadable: ok.length ? bs.filter((b) => b.error) : [], error: ok.length ? null : lead.error,
    rows: ok.flatMap((b) => tag(b, b.rows)), prs: ok.flatMap((b) => tag(b, b.prs)), done: ok.reduce((a, b) => a + b.done, 0),
    triaging: [...new Set(ok.flatMap((b) => b.triaging ?? []))].sort(),
    triageWaits: ok.flatMap((b) => b.triageWaits ?? []).sort((a, b) => a.key.localeCompare(b.key)),
    workers: Math.min(lead.cap, ok.reduce((a, b) => a + (b.workers ?? 0), 0)) };
}
// A merged row's batch whose queue cannot be read, said where its tickets would have been.
const unreadableText = (b) => `${b.batch ? `Batch ${b.batch}` : 'The default batch'}'s queue is unreadable, so its tickets are not counted: ${b.error}`;
// Each repo in `list` once, in the order its first batch comes.
export const byRepo = (list) => [...new Set(list.map((r) => r.slug))].map((s) => repoRow(list.filter((r) => r.slug === s)));
// A repo's place shows every batch of it with a queue; a named batch's place shows that batch.
export function repoPlace(repos, id) {
  const r = repos.find((x) => x.id === id);
  if (!r || r.batch) return r;
  const bs = repos.filter((x) => x.slug === r.slug && hasBatch(x));
  return bs.length ? repoRow(bs) : r;
}

// ---- ship dates --------------------------------------------------------------------------------

const MINUTE = 60_000;
// The last forecast worked out for each batch and each repo's merged row, with what it was worked from.
const forecasts = new Map();

// The repo's forecast, or null with no batch. Worked out to the minute and kept per batch, so the
// screen's 2-second reread runs the simulation again only when the queue, the history or the minute
// changes, however many batches are set up.
// A batch that is not live (liveBeat: no pass for LIVE_MS, and no next pass recorded that is still to
// come) is `paused` while it still has a ticket autopilot could move: its dates assume passes that are
// not happening, so they are not shown and not saved. With none left it is `idle`: nothing is late,
// the rest is the user's. A live forecast saves each ticket's first estimate (eta.jsonl);
// one dated at the next check-in (c) is a what-if, and saves nothing.
export function forecastOf(r, { now = Date.now(), checkin = false } = {}) {
  if (!r.q) return null;
  const at = Math.floor(now / MINUTE) * MINUTE;
  // A named batch's own merges and the repo's: a feature batch is dated from the repo's history too.
  const home = repoStateOf(r.stateDir), own = readHistory(r.stateDir) ?? [];
  const keys = new Set(own.map((l) => l.key));
  const history = recentHistory(home === r.stateDir ? own : [...own, ...(readHistory(home) ?? []).filter((l) => !keys.has(l.key))], at);
  const list = (s) => String(s ?? '').split('|').filter(Boolean);
  const ep = epicsOf(r.q.tickets ?? {}, Object.fromEntries(Object.keys(r.q.tickets ?? {}).map((k) => [k, triageOf(r, k)])),
    { jira: /^jira\b/i.test(String(repoConfigValue(r.slug, 'tracker') ?? '').trim()) });
  // A ticket held behind a PR that needs the user waits on them, and one held behind a blocker in no
  // batch waits until a pass lifts it, so neither is run forward; nor is anything held behind them.
  const behindYou = (t) => isHeld(t) && unmergedBlockers(r.q, t).some((b) => blockerHold(r.q, t.key, b, r.ctx, new Set([t.key])).you);
  const heldOutside = (t) => isHeld(t) && keysOf(t.held_outside).some((b) => !r.q.tickets?.[b]);
  // `cloud`: it runs, or starts, in a cloud session; `now`: the next pass may start it, as nothing but a
  // slot holds it (startHold), so it goes before a ticket a file, a session or the last pass holds.
  const slotOnly = (t) => ['slot', 'cloud', undefined].includes(startHold(r, t)?.kind);
  // A ticket not admitted is not dated: no pass starts it until it is.
  const rows = r.rows.map(({ t, k, st }) => ({ key: t.key, k: unadmittedKey(k) || (k === 'waiting' && (heldOutside(t) || behindYou(t))) ? 'stuck' : k, size: sizeIn(triageOf(r, t.key)), stage: st.stage, held: blockersOf(t), collides: list(t.collides_with), epic: ep.of[t.key] ?? null,
    cloud: k === 'running' ? runsInCloud(t) : startsInCloud(t), now: (k === 'ready' && slotOnly(t)) || (k === 'waiting' && slotWait(t)),
    // A ready ticket with a free slot and nothing holding it starts at the next pass, as its row says.
    free: k === 'ready' && r.live && !startHold(r, t) }));
  // Nothing starts before the next pass; the cloud sessions this batch may take are §3b's less those
  // its repo's other batches hold.
  const start = r.live && r.next != null && r.next > at ? r.next : at;
  const c = cloudLimit(r);
  const cloudSlots = c.bad ? 0 : Math.max(0, c.n - Math.max(0, (r.repoCloud ?? 0) - cloudRunning(r)));
  // Each ticket's step: its last requeue, which starts a step its first estimate is judged by.
  const steps = Object.fromEntries(r.rows.filter((x) => x.t.requeued_at).map((x) => [x.t.key, x.t.requeued_at]));
  // An epic with nothing left to run has shipped, so it is not run forward.
  const open = Object.fromEntries(Object.values(ep.epics).filter((e) => e.queued || e.missing > 0).map((e) => [e.key, { missing: e.missing }]));
  // Each merged PR's undraft and merge (merge-stages.mjs), the outside reviewer's open outage, and the
  // saved estimates the forecast calibrates from and marks a passed first estimate by.
  let stages = [];
  try { stages = MS.forecastStages(repoStateOf(r.stateDir)); } catch { /* none read */ }
  const reviewers = new Set((r.ctx?.stateChecks ?? []).map((c) => c.login).filter(Boolean));
  const outageFrom = Math.min(...(r.ctx?.outages ?? []).filter((o) => o?.to == null && reviewers.has(o.login)).map((o) => Date.parse(o.from)).filter(Number.isFinite));
  let est = new Map();
  try { est = readEstimates(r.stateDir); } catch { /* none saved */ }
  const calib = calibration(est);
  // The first estimate of each ticket's current step, which overdue is judged by.
  const first = Object.fromEntries([...est.values()].filter((e) => !e.merged_at).map((e) => [e.key, Date.parse(e.steps?.[steps[e.key] ?? ''] ?? '')]).filter(([, v]) => Number.isFinite(v)));
  const id = JSON.stringify([r.id, at, checkin, r.live, r.workers, rows, open, ep.unread, history.map((l) => [l.key, l.size, l.hours]), stages, outageFrom, calib, first, start, cloudSlots, steps]);
  const slot = JSON.stringify([r.id, Boolean(r.batches), checkin]);
  const kept = forecasts.get(slot);
  if (kept?.id !== id) {
    const sizes = Object.fromEntries(rows.map((x) => [x.key, x.size]));
    const paused = passesPaused(r);
    const F = { ...forecast({ rows, workers: r.workers, history, now: at, checkin, epics: open, stages, outageFrom: Number.isFinite(outageFrom) ? outageFrom : null, calib, start, cloudSlots }), sizes, first,
      paused, idle: !r.live && !paused, epics: ep.epics, of: ep.of, noEpic: ep.noEpic, unread: ep.unread };
    // A state directory desk-q cannot write to costs the saved estimate, never the screen.
    if (!F.none && r.live && !checkin) try { saveEstimates(r.stateDir, F.T, at, steps); } catch { /* shown, not saved */ }
    forecasts.set(slot, { id, F });
    return F;
  }
  return kept.F;
}

const SOON = MINUTE;
// The shown states a pass can still move on: anything else waits on the user.
const MOVABLE_STATES = ['running', 'finishing', 'ready', 'queued', 'waiting'];
// Whether the batch has a ticket a pass could move.
export const movable = (r) => r.rows.some((x) => MOVABLE_STATES.includes(x.k));
// A batch whose passes stopped while it has a ticket autopilot could move: forecastOf's `paused`, and
// needs-you's stalled item for a batch a session runs.
export const passesPaused = (r) => !r.live && movable(r);
const undatable = (F) => !F || F.none || F.paused || F.idle;
const etaOf = (F, key) => (undatable(F) ? null : F.T[key]);
// With passes stopped there are no dates, but a running worker carries on, so its row says so.
const startsCell = (F, x, now) => {
  if (x.k === 'finishing') return 'started';
  if (F && !F.none && F.paused) return x.k === 'running' ? 'running' : '—';
  const e = etaOf(F, x.t.key);
  return !e ? '—' : e.start <= now + SOON ? (x.k === 'running' ? 'running' : 'now') : when(e.start, now);
};
// A ship date: one at or before now, for a ticket not merged yet, has been missed rather than met.
const shipWhen = (at, now) => (at <= now + SOON ? 'overdue' : when(at, now));
// An undated ticket held behind a blocker whose code waits on another branch's promotion shows that
// promotion PR's state (none, draft, open or red) in place of "no date".
const promoOf = (t) => unpromotedHolds(t)[0]?.[1] ?? null;
// A dated ticket whose saved first estimate has passed unmerged: its date is the forecast from now,
// marked overdue.
const pastFirst = (F, key, now) => !undatable(F) && !!F.T[key] && F.first?.[key] != null && F.first[key] <= now + SOON;
const OVERDUE = '▲';
const OVERDUE_KEY = 'overdue: its first estimate passed, re-forecast from now';
const overdueNote = (F, key, now) => (pastFirst(F, key, now) ? `overdue: first estimate ${dayAndTime(F.first[key])}, re-forecast from now` : '');
const shipDate = (F, key, now) => { const s = shipWhen(F.T[key].likely, now); return s !== 'overdue' && pastFirst(F, key, now) ? `${OVERDUE}${s}` : s; };
const shipsCell = (F, x, now) => (undatable(F) ? '—' : F.T[x.t.key] ? shipDate(F, x.t.key, now) : promoOf(x.t) ? `promo ${promoOf(x.t).state}` : 'no date');
const noHistory = (r, F) => `No ship estimate: ${r.name} has ${F.count} merged autopilot tickets in its history (the last ${WINDOW_DAYS} days), and estimates need ${MIN_HISTORY}.`;
// The same under a note's repo tag, which already names the repo.
const noHistoryText = (F) => `no ship estimate yet, with ${F.count} of the ${MIN_HISTORY} merged autopilot tickets an estimate needs (the last ${WINDOW_DAYS} days).`;
// A stopped batch has no dates: the forecast assumes passes keep running.
const stoppedNote = (r, now) => (r.last == null ? 'no pass yet, so no dates until passes start' : `passes stopped ${ago(now - r.last)}, so no dates until they resume`);
export { needsSession };
function idleNote(r) {
  const { shown: you, putOff, rows } = needsCount(r);
  const off = putOff ? `${putOff} put off with not-now` : '';
  if (!you) return `Nothing left for autopilot: ${off || 'every ticket is done'}.`;
  const session = rows.filter((x) => x.k === 'needs' && needsSession(x.t)).length;
  return `Nothing left for autopilot: ${you} ticket${you === 1 ? ' needs' : 's need'} you`
    + `${session ? ` (${session} need${session === 1 ? 's' : ''} an interactive session)` : ''}${off ? `, ${off}` : ''}.`;
}

// The forecast and hit-rate wording `desk-q ships` and the tabs' forecast line share.
const MERGED = ' merged tickets';
const CHECKIN_DATED = ' · tickets that need your answer dated at the next check-in';
const hitWords = (h) => ` shipped before their could-run-to time (last ${h.n} tickets)`;
const hours = (x) => `${Math.abs(x).toFixed(1)} h`;
// The median error of those estimates' ships times, signed, then the miss 80% of them stayed within.
const errWords = (h) => `median error ${h.signed < 0 ? '-' : '+'}${hours(h.signed)} ${h.signed < 0 ? 'early' : 'late'} · 80% within ${hours(h.p80)}`;
// The calibrated range's share of the merges it was fitted to.
const calibWords = (c) => `range holds ${c.holds}% of the last ${c.n} merges`;

// How often the repo's saved first estimates held, and by how far they missed, for a ships view's header.
function hitLine(r) {
  const h = hitRate(readEstimates(r.stateDir));
  return h.pct == null ? `No hit rate yet: ${h.n} merged ticket${h.n === 1 ? ' has' : 's have'} a saved first estimate, and a rate needs ${MIN_HITS}.`
    : `${h.pct}%${hitWords(h)} · ${errWords(h)}`;
}
// A ticket's typical slot time, plus the typical outside review and merge where the forecast splits them.
const typical = (F, key) => (wquantile(F.P[F.sizes[key]].v, 0.5) + (F.ext ? wquantile(F.ext, 0.5) : 0)).toFixed(1);
const listed = (keys) => keys.join(', ');

// The blockers in this queue that the forecast could not date.
const undatedBlockers = (r, F, t) => blockersOf(t).filter((b) => r.q.tickets[b] && r.rows.some((y) => y.t.key === b) && !etaOf(F, b));

// Why a ticket has no date, short enough for a row.
function undatedWhy(r, F, x) {
  if (unadmittedKey(x.k)) return 'not admitted: no pass starts it';
  // A ready ticket that starts in a cloud session, which needs no worker, or with workers at 0, names
  // what holds it as its Queue row does (startHold): the hold the last pass recorded on it, else for a
  // cloud one the cloud session or config row it waits for, and for a local one the worker count below.
  const cloud = startsInCloud(x.t);
  const hold = x.k === 'ready' && (cloud || r.workers === 0) ? startHold(r, x.t) : null;
  if (hold && (cloud || hold.kind !== 'config')) return hold.text;
  if (r.workers === 0 && !cloud) return 'workers set to 0: nothing starts';
  // Passes stopped: what each would be doing, without a date.
  if (F.paused && ['ready', 'waiting'].includes(x.k)) return detail(r, x);
  const sh = x.k === 'needs' && stalledHandoff(x.t, r.ctx);
  if (sh) return sh.text;
  if (x.k === 'needs') return isHeld(x.t) && !heldAsks(x.t) ? holdOf(r.q, x.t, r.ctx).text : `needs your answer · ~${typical(F, x.t.key)} h once answered`;
  if (x.k === 'stuck') return outsideText(x.t);
  if (x.k === 'failed') return stoppedText(x.t);
  const b = undatedBlockers(r, F, x.t);
  return b.length ? `after ${listed(b)}, which ${b.length > 1 ? 'have' : 'has'} no date` : '';
}

// When the repo's last dated ticket ships.
// A repo's batches together (DS-357 AC2): the latest of their dates, or "no date yet" if any batch
// with work left has none. A repo with one batch left says what that batch says ("no history" too).
/** @returns {string} */
// An idle batch with a ticket left (parked, held on the person, stopped) still has work: it waits on you.
const idleWord = (r) => (r.rows?.length ? 'waits on you' : 'nothing left');
function queueDone(r, now, checkin) {
  if (r.batches) {
    const left = r.batches.filter((b) => { const F = forecastOf(b, { now, checkin }); return F && !F.idle; });
    if (!left.length) return r.batches.some((b) => b.rows?.length) ? 'waits on you' : 'nothing left';
    if (left.length === 1) return queueDone(left[0], now, checkin);
    const Fs = left.map((b) => forecastOf(b, { now, checkin }));
    return Fs.every((F) => !F.none && !F.paused && F.clears) ? shipWhen(Math.max(...Fs.map((F) => F.clears)), now) : 'no date yet';
  }
  const F = forecastOf(r, { now, checkin });
  return !F ? '' : F.idle ? idleWord(r) : F.none ? 'no history' : F.paused ? 'passes stopped' : F.clears ? shipWhen(F.clears, now) : 'no date yet';
}

// `desk-q ships [<repo>]`: one line per unfinished ticket, the form Claude reads.
export function shipsScreen(repos, slug, { now = Date.now(), checkin = false } = {}) {
  const s = etaScope(repos, slug, { now, checkin });
  if (!s.list.length) return nothingToDate;
  const out = [];
  const table = (r, F) => {
    const kw = keyW(r.rows.map((x) => x.t.key));
    out.push(`  ${pad('TICKET', kw)}${pad('STATE', STATE_W)}${pad('STARTS', 13)}SHIPS`);
    for (const x of r.rows) {
      out.push(`  ${pad(x.t.key, kw)}${pad(LABEL[x.k], STATE_W)}${pad(startsCell(F, x, now), 13)}${pad(shipsCell(F, x, now), 14)}${etaOf(F, x.t.key) ? overdueNote(F, x.t.key, now) : undatedWhy(r, F, x)}`.trimEnd());
    }
    if (!r.rows.length) out.push('  No unfinished tickets.');
  };
  for (const { r, F, note, stopped } of s.per) {
    if (out.length) out.push('');
    // Passes stopped: no dates, but the rows still say what is running.
    if (stopped) {
      const [pass, ...more] = passLines(r, now);
      out.push(`${r.name} · ${pass}`, ...more);
      table(r, stopped);
      continue;
    }
    if (note) { out.push(note); continue; }
    out.push(forecastLine(r.name, now, F.count, r.workers, checkin, F.calib), passLines(r, now)[0], hitLine(r));
    table(r, F);
    out.push(`All done by: ${F.clears ? shipWhen(F.clears, now) : 'no ticket has a date yet'}${F.undated ? `, ${F.undated} with no date` : ''}.`);
    const epics = Object.values(F.epics);
    if (epics.length) {
      const ew = keyW(epics.map((e) => e.key));
      out.push('', `  ${pad('EPIC', ew)}${pad('TITLE', 32)}${pad('DONE', 7)}${pad('STARTS', 13)}SHIPS`);
      for (const e of epics) out.push(epicLine(r, F, e, now, checkin, ew));
      if (F.noEpic) out.push(`Other work: ${F.noEpic} ticket${F.noEpic === 1 ? '' : 's'} with no epic.`);
    }
    if (F.unread) out.push(unreadLine(F.unread));
  }
  return out.join('\n');
}

// Why an epic has no date: its undated children, by what holds them.
function epicWhy(r, F, e, checkin) {
  if (F.paused) return 'no date while passes are stopped';
  if (F.none) return `No date: ${r.name} has ${F.count} of the ${MIN_HISTORY} merged tickets dates need`;
  // Short: it is the last column of a row, cut at the window's edge.
  if (r.workers === 0) return 'No date: 0 workers';
  const undated = r.rows.filter((x) => F.of[x.t.key] === e.key && !F.T[x.t.key]);
  const c = (k) => undated.filter((x) => x.k === k).length;
  const nc = needsCount(r), needs = new Set([...nc.rows, ...nc.stepRows]);
  const asks = undated.filter((x) => groupOf(x.k) === 'needs').length;
  const you = undated.filter((x) => needs.has(x)).length, off = asks - you;
  const why = [...(you ? [`${you} need${you === 1 ? 's' : ''} you`] : []), ...(off ? [`${off} put off`] : [])];
  const rest = undated.length - asks;
  if (rest) why.push(`${rest} behind those`);
  return `No date: ${why.join(', ')}${c('needs') && !checkin ? ' · c: date them as if answered at the next check-in' : ''}`;
}

// One epic's line: key, title, children done of total, then STARTS and SHIPS, shipped, or why it has no date.
function epicLine(r, F, e, now, checkin, ew = 10) {
  const lead = `  ${pad(e.key, ew)}${pad(cut(e.summary, 30), 32)}${pad(`${e.done}/${e.total}`, 7)}`;
  if (!e.queued && !e.missing) return `${lead}${pad('—', 13)}shipped${e.shipped != null ? ` ${when(e.shipped, now)}` : ''}${e.missing == null ? ' · children not read' : ''}`;
  const d = F.E[e.key];
  if (!d) return `${lead}${pad('—', 13)}${epicWhy(r, F, e, checkin)}`;
  const running = r.rows.some((x) => F.of[x.t.key] === e.key && x.k === 'running');
  const starts = d.start == null ? '—' : d.start <= now + SOON ? (running ? 'running' : 'now') : when(d.start, now);
  return `${lead}${pad(starts, 13)}${pad(shipWhen(d.likely, now), 14)}${epicNote(e, d)}`.trimEnd();
}

// A dated epic's note: why it is provisional, else the child that sets its date.
const epicNote = (e, d) => (e.missing == null ? 'provisional: children not read' : e.missing ? `provisional: ${e.missing} not queued` : d.setBy ? `set by ${d.setBy}` : '');

// An epic's name as people say it: its summary up to the first colon or dash, else its key.
const epicShort = (e) => String(e?.summary ?? '').split(/:| — | - /)[0].trim() || e?.summary?.trim() || e?.key || '';
// The epics the forecast runs forward: a child unfinished, or one not queued yet.
// Tickets whose triage record predates epics (epicsOf `unread`): pass.mjs reads them from Jira.
const unreadLine = (n) => `Epics not read yet for ${n} ticket${n === 1 ? '' : 's'}: the next pass reads them from Jira.`;
const openEpics = (F) =>Object.values(F?.epics ?? {}).filter((e) => F.E && e.key in F.E);
// Provisional while some children are not queued, or the list of them could not be read.
const provisional = (e) => e.missing !== 0;
// "started" once a child is done or running.
const epicStarts = (r, F, e, d, now) => (e.done > 0 || r.rows.some((x) => F.of[x.t.key] === e.key && x.k === 'running') ? 'started'
  : d.start == null ? '—' : d.start <= now + SOON ? 'now' : when(d.start, now));
// Whether the epic still has an unfinished ticket in this repo's queue.
const epicIn = (r, F, key) => !!F?.epics?.[key] && r.rows.some((x) => F.of[x.t.key] === key);

// ---- Timeline and By day -----------------------------------------------------------------------

// What z cycles through on the Timeline, auto first.
export const ZOOMS = ['auto', 'hours', 'days', 'weeks'];
// A light terminal theme, from COLORFGBG's background: 7 and 9 to 15 are the light ANSI colours.
export const lightTheme = (v = process.env.COLORFGBG) => { const bg = Number(String(v ?? '').split(';').at(-1)); return bg === 7 || (bg >= 9 && bg <= 15); };
const LIGHT = lightTheme();
// A row's colour, as an SGR code, by its shown state; DIM and BOLD for the rails, group rows,
// headings, labels and secondary detail. Red is for failed checks only.
// Every label is a fixed grey rather than dim (SGR 2), whose shade each terminal picks: 256-colour
// 247 on a dark theme and 240 on a light one, each 4.5:1 or more on the window and the selected row.
const GREY = LIGHT ? '38;5;240' : '38;5;247';
const DIM = GREY, BOLD = '1', FAINT = '2';
// The six state colours. A dark theme draws One Dark's, in 24-bit where the terminal reports
// truecolor and the nearest 256-colour codes elsewhere; red and magenta are One Dark's brighter pair,
// so each is 4.5:1 or more on the window (#282C34) and the selected row. A light theme keeps the
// terminal's own 16.
const TRUECOLOR = ['truecolor', '24bit'].includes(process.env.COLORTERM);
const HUE = LIGHT ? { green: '32', cyan: '36', blue: '34', yellow: '33', magenta: '35', red: '31' }
  : TRUECOLOR ? { green: '38;2;152;195;121', cyan: '38;2;86;182;194', blue: '38;2;97;175;239', yellow: '38;2;229;192;123', magenta: '38;2;208;139;227', red: '38;2;240;124;132' }
    : { green: '38;5;108', cyan: '38;5;73', blue: '38;5;75', yellow: '38;5;180', magenta: '38;5;176', red: '38;5;210' };
// A Needs you row put off with not-now (PUT_OFF) is grey: it is not counted until its inputs change.
const STATE_SGR = byGroup({ running: HUE.green, merging: HUE.cyan, ready: HUE.blue, waiting: HUE.yellow, needs: HUE.magenta, putoff: GREY, follow: HUE.cyan, fyi: GREY });
// The Notices colours: a warning yellow, what needs the user magenta (bold for a count to act on).
// The band, when nothing can run, is bold and reversed on red.
const WARN = HUE.yellow, YOU = HUE.magenta, YOU_BOLD = `1;${HUE.magenta}`, BAND = `1;7;${HUE.red}`;
// A link's text, underlined in the terminal's own colour.
const UNDERLINE = '4';
// An amber note: its text, then its fix in bold where there is one.
function warnNote(tag, text, fix) { return { tag, sgr: WARN, text: [[text, null], ...(fix ? [[fix, BOLD]] : [])] }; }
// A PR number's cyan, and its checks: passed green, failed red.
const PR_SGR = STATE_SGR.merging, GOOD = HUE.green, FAIL = HUE.red;
// A line of coloured runs that is not a row: a heading, a ticket page's line, a legend.
const segLine = (segs) => segRow(null, segs, null);
const bold = (s) => segLine([[s, BOLD]]);
const dim = (s) => segLine([[s, DIM]]);
const dmy = (t) => dayAndTime(t).slice(0, -6);
export const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// The Timeline's scale, from how far away the last could-run-to time is: hours up to 2 days, days
// up to 21, weeks beyond; `zoom` other than auto overrides it. Ticks are labelled local times.
export function scaleFor(dur, now, zoom = 'auto') {
  const id = zoom !== 'auto' ? zoom : dur <= 2 * DAY ? 'hours' : dur <= 21 * DAY ? 'days' : 'weeks';
  const ticks = [];
  let span;
  if (id === 'hours') {
    span = Math.min(48, Math.max(12, Math.ceil(dur / HOUR / 6) * 6)) * HOUR;
    const h0 = Math.ceil((now - dayAt(now, 0)) / (6 * HOUR)) * 6;
    for (let h = h0, t; (t = dayAt(now, 0, h)) < now + span; h += 6) {
      ticks.push({ t, label: new Date(t).getHours() === 0 ? dmy(t).slice(0, 3) : dayAndTime(t).slice(-5) });
    }
  } else if (id === 'days') {
    const days = Math.min(28, Math.max(3, Math.ceil(dur / DAY) + 1));
    span = days * DAY;
    for (let i = 1, t; (t = dayAt(now, i)) < now + span; i++) ticks.push({ t, label: dmy(t).split(' ').slice(0, 2).join(' ') });
  } else {
    const weeks = Math.min(16, Math.max(3, Math.ceil(dur / 7 / DAY) + 1));
    span = weeks * 7 * DAY;
    const monday = (8 - new Date(now).getDay()) % 7 || 7;
    for (let i = monday, t; (t = dayAt(now, i)) < now + span; i += 7) ticks.push({ t, label: dmy(t).split(' ').slice(1).join(' ') });
  }
  return { id, span, ticks };
}

// One row drawn in coloured runs: `segs` is [text, SGR code or null] pairs, `line` their plain text.
// Trailing blanks are trimmed across runs, as a plain row's are.
const segRow = (id, segs, open) => {
  while (segs.length > 1 && !segs.at(-1)[0].trim()) segs.pop();
  const last = segs.at(-1);
  if (last) last[0] = last[0].trimEnd();
  return { id, segs, line: segs.map((s) => s[0]).join(''), open };
};

// The repos a ships view dates: one repo, or every repo with a batch. `per` holds each in order with
// its forecast, or a note saying why it has none; `items` is every unfinished ticket of the dated ones,
// and undated of the paused ones, or with `epic`, of that epic only. `head` is the Queue's header
// then the forecast line; a paused batch's reason and fix are one amber note each in `stopped`, the
// other reasons plain lines in `notes`. With `width`, each line is wrapped to it.
function etaScope(repos, slug, { now, checkin, epic = null, width = null, pinUsage = false }) {
  // A repo's views read every batch of it, as its Queue does; an epic's keeps to the batch it opened in.
  const place = !slug ? null : epic ? repos.find((r) => r.id === slug) : repoPlace(repos, slug);
  const list = !slug ? repos.filter(hasBatch) : place?.batches ? repos.filter((r) => r.slug === place.slug && hasBatch(r)) : place ? [place] : [];
  // `note` is the one-line form `desk-q ships` prints; `text` the same under a note's repo tag.
  const per = list.map((r) => {
    const say = (note, text) => ({ r, note: `${r.name} · ${note}`, text });
    if (r.error) return say(`queue unreadable: ${r.error}`, `queue unreadable: ${r.error}`);
    if (!r.q) return say('no autopilot batch yet, so nothing to date.', 'no autopilot batch yet, so nothing to date.');
    const F = forecastOf(r, { now, checkin });
    if (F.idle) return say(idleNote(r), idleNote(r).replace(/^Nothing left for autopilot: /, 'nothing left for autopilot, as '));
    return F.none ? say(noHistory(r, F), noHistoryText(F)) : F.paused ? { r, note: `${r.name} · ${stoppedNote(r, now)}.`, stopped: F } : { r, F };
  });
  const dated = per.filter((p) => p.F);
  // Each note in the overview's template: a grey "note", the repo, then the text, a named batch first.
  // A batch's full name carries its branch, too long for the tag column.
  const tagOf = (r) => r.repo ?? r.name;
  const lead = (r) => (r.batch ? `${batchName(r)}: ` : '');
  const w = Math.max(12, ...per.map((p) => tagOf(p.r).length + 2));
  const notes = noteLines(per.filter((p) => p.note && !p.stopped).map(({ r, text }) => ({ tag: tagOf(r), sgr: null,
    text: [[`${lead(r)}${text.charAt(0).toLowerCase()}${text.slice(1)}`, null]] })), w, width);
  const items = per.filter((p) => p.F || p.stopped).flatMap(({ r, F, stopped }) => {
    const G = F ?? stopped;
    return r.rows.filter((x) => !epic || G.of[x.t.key] === epic).map((x) => ({ r, F: G, x, e: etaOf(G, x.t.key) }));
  });
  // One repo's view adds its hit rate; every repo's leaves it to each repo's own. An epic's names it.
  const ep = epic ? dated[0]?.F.epics[epic] : null;
  const wrapped = (l) => [shortLine(l, width)];
  const head = [...tabHead(repos, place, now, solidBars(width), pinUsage), ...(dated.length ? forecastSegs(now, dated.reduce((a, d) => a + d.F.count, 0), checkin, ep, slug ? list : null, slug && dated.length === 1 ? dated[0].F.calib : null) : [])].flatMap(wrapped);
  const stopped = noteLines(per.filter((p) => p.stopped).map(({ r }) => warnNote(`▲ ${tagOf(r)}`, `${lead(r)}${stoppedNote(r, now)}. `, `${resumeLine(r)}.`)), w, width);
  return { list, per, notes, items, head, stopped, manyBatches: !!slug && list.length > 1 };
}

// A ships view's header: the Queue's, one repo's state counts and who runs it, or every repo's
// needs-you and machine lines.
function tabHead(repos, r, now, solid, pinUsage) {
  if (!r) return overviewHead(repos, shownRepos(repos, false), { now, solid, pinUsage, count: homeNeeds(repos, now) });
  return r.q ? [countsLine(r, now), passHead(r, now)[0], ...(pinUsage ? [] : usageLines(usageOf(repos, now, [r]), { now, solid }))] : [];
}

// A ships view's forecast lines, labels grey and figures bright: from when, over how many runs and
// merged tickets, then with one repo's batches, their hit rate on a line of its own.
function forecastSegs(now, count, checkin, ep, batches, calib = null) {
  const h = batches ? hitRate(new Map(batches.flatMap((b) => [...readEstimates(b.stateDir)]))) : null;
  return [segLine([['forecast  ', GREY], ['from ', GREY], [clock(now), null], [' · ', GREY], [RUNS.toLocaleString('en-GB'), BOLD], [' runs over ', GREY], [String(count), BOLD], [MERGED, GREY],
    ...(calib ? [[' · range holds ', GREY], [`${calib.holds}%`, BOLD], [` of the last ${calib.n} merges`, GREY]] : []),
    ...(ep ? [[` · ${ep.key}: `, GREY], [`${ep.done} of ${ep.total}`, BOLD], [' children done', GREY]] : []),
    ...(checkin ? [[CHECKIN_DATED, GREY]] : [])]),
  ...(!h ? [] : [segLine([['hit rate  ', GREY], ...(h.pct == null ? [['none yet', null], [`: ${h.n} of the ${MIN_HITS} saved estimates it needs`, GREY]]
    : [[`${h.pct}%`, BOLD], [hitWords(h), GREY], [' · median error ', GREY], [`${h.signed < 0 ? '-' : '+'}${hours(h.signed)}`, BOLD], [h.signed < 0 ? ' early' : ' late', GREY], [' · 80% within ', GREY], [hours(h.p80), BOLD]])])])];
}

// A ships view's key line: each entry a list of coloured runs, split by a grey bar. Narrower than the
// line, it breaks between entries, each further line indented under the first; `more` are grey lines
// under it.
function keyLine(entries, width, more = []) {
  const len = (segs) => segs.reduce((a, [s]) => a + s.length, 0);
  const out = [];
  for (const e of entries) {
    const line = out.at(-1);
    if (!line) out.push([['key ', GREY], ['  ', null], ...e]);
    else if (width == null || len(line) + 3 + len(e) <= width) line.push(BAR, ...e);
    else out.push([['      ', null], ...e]);
  }
  return [...out, ...more.map((s) => [['      ', null], [s, GREY]])].map(segLine);
}
// A reason key with a label of its own ("◑ finishing"), which a key names apart from its group's.
const ownLabel = (k) => LABEL[k] !== LABEL[groupOf(k)];
// The labels rows of these states show, as keys, in the order the Queue groups them: a group's own
// label where a row draws it, then each label of its own a row draws; one no row shows is left out.
function keyLabels(ks) {
  const on = new Set(ks);
  return [...shownOf(ks), ...[AFTER, FYI, PUT_OFF].filter((k) => on.has(k))].flatMap((g) => {
    const of = [...on].filter((k) => groupOf(k) === g);
    return [...(of.some((k) => !ownLabel(k)) ? [g] : []), ...of.filter(ownLabel)];
  });
}
// The Timeline's and Days' key: each label on screen in its colour.
const statesKey = (ks) => keyLabels(ks).flatMap((k, i) => [...(i ? [['  ', null]] : []), [LABEL[k], STATE_SGR[k] ?? null]]);
// A bar's could-run-to part, and its swatch: a dimmer shade of the bar's own colour on screen; with no
// colour to tell them apart, as in plain output and under NO_COLOR, ░.
const lateOf = (sgr) => (sgr == null || sgr === BOLD ? FAINT : `2;${sgr}`);
const solidBars = (width) => width != null && !process.env.NO_COLOR;

// `desk-q ships`' first line: the forecast line's runs, the repo's name and workers added.
const forecastLine = (name, now, count, workers, checkin, calib) => `${name} · forecast from ${dayAndTime(now)} · ${RUNS.toLocaleString('en-GB')} runs over ${count}${MERGED}`
  + ` · ${workers} workers${calib ? ` · ${calibWords(calib)}` : ''}${checkin ? CHECKIN_DATED : ''}`;

// A ticket row's key, in a TICKET column `kw` wide, and state, the state in its colour.
const ticketLead = (i, indent, kw) => [[`${indent}${pad(i.x.t.key, kw)}`, null], [pad(LABEL[i.x.k], STATE_W), STATE_SGR[i.x.k]]];
// With passes stopped, a running row has no STARTS column here to say so, so its stage stands in.
const why = (i) => capital(i.F.paused && i.x.k === 'running' ? `stage ${i.x.st.label ?? '?'} · dated again at the next pass` : undatedWhy(i.r, i.F, i.x)) || 'No date yet';
// An undated row's reason in the `cell` columns its dates would take, two of them the gap before the
// title. A longer one borrows up to half of the title's `tw` and is cut beyond that, so the row keeps
// to the width; the ticket screen has it in full. Returns the cell and the title's width left.
const whyCell = (s, cell, tw) => {
  const n = Math.min(Math.max(s.length + 2, cell), cell + Math.floor(tw / 2));
  return [cut(s, n - 2).padEnd(n), tw - (n - cell)];
};
// A ticket opened from an epic's views keeps the epic, so Esc and the breadcrumb lead back to it.
const openTicket = (i, epic = null) => ({ kind: 'ticket', slug: i.r.id, key: i.x.t.key, ...(epic ? { epic } : {}) });
const summaryOf = (i) => triageOf(i.r, i.x.t.key)?.summary ?? '';
// A ticket a cloud session works is marked so before its title on the dated views.
const cloudMark = (i) => (i.x.t.location === 'cloud' ? 'cloud · ' : '');
const nothingToDate = 'No repo here has an autopilot batch, so there is nothing to date.';

// The label columns before a Timeline bar, with TICKET at its narrowest, the STARTS and SHIPS after it
// (behind its end mark), and the gap before TITLE.
const TL_LEAD = 2 + 10 + STATE_W + 1, TL_TAIL = 2 + 13 + 12, TL_GAP = 2, TL_BAR = 64;
// By epic, the name and children-done columns before the bar, and the note after SHIPS.
const EP_NAME = 27, EP_LEAD = 2 + EP_NAME + 5 + 1, EP_NOTE = '  provisional'.length;

// One bar per ticket from STARTS to SHIPS, shaded on to its could-run-to time, sorted by ship time,
// each row ending in its title; every repo's view groups them under a row per repo. `width` null is the plain
// output. The bar and the title share what the row has left, the bar taking at most TL_BAR.
// One repo with an open epic is by feature instead: a bar per epic from its first child's start to its
// last child's ship, then the tickets in no epic under "Other work", each led by its title. `epic` keeps
// to that epic's tickets.
function timelineParts(repos, slug, { now = Date.now(), width = null, checkin = false, zoom = 'auto', epic = null, pinUsage = false } = {}) {
  const s = etaScope(repos, slug, { now, checkin, epic, width, pinUsage });
  if (!s.list.length) return { head: [nothingToDate], rows: [], foot: [] };
  if (!s.items.length && s.notes.length) return { head: [...s.head, ...(s.head.length ? [''] : []), ...s.notes], rows: [], foot: [] };
  const epics = slug && !epic && s.per.some((p) => p.F) ? epicRows(s, now, checkin) : [];
  const byEpic = epics.length > 0;
  const items = byEpic ? s.items.filter((i) => !i.F.of[i.x.t.key]) : s.items;
  const kw = keyW(items.map((i) => i.x.t.key));
  const lead = byEpic ? EP_LEAD : TL_LEAD + kw - 10;
  const spare = width == null ? null : width - lead - TL_TAIL - (byEpic ? EP_NOTE : TL_GAP);
  const cw = width == null ? TL_BAR : Math.max(12, Math.min(TL_BAR, byEpic ? spare : Math.ceil(spare / 2)));
  const tw = width == null ? 60 : Math.max(1, spare - cw);
  const tt = titler(items.map(summaryOf));
  const title = (i) => [`${' '.repeat(TL_GAP)}${cut(`${cloudMark(i)}${tt(summaryOf(i))}`, tw)}`, null];
  const dated = items.filter((i) => i.e).sort((a, b) => a.e.likely - b.e.likely);
  const undated = items.filter((i) => !i.e);
  const ends = [...dated.map((i) => i.e.late), ...epics.filter((x) => x.d).map((x) => x.d.late)];
  const sc = scaleFor((ends.length ? Math.max(...ends) : now + DAY) - now, now, zoom);
  const col = (t) => Math.floor(((t - now) / sc.span) * cw);
  const rails = new Set();
  if (sc.id === 'hours' || (sc.id === 'days' && sc.span <= 8 * DAY)) for (let c = nextCheckin(now); c != null && c < now + sc.span; c = nextCheckin(c)) rails.add(col(c));
  const lab = Array(cw).fill(' '), tick = Array(cw).fill('─');
  for (const { t, label } of sc.ticks) {
    const c = col(t);
    if (c < 5 || c >= cw) continue;
    tick[c] = '┬';
    if (c + label.length <= cw && lab.slice(Math.max(0, c - 1), c + label.length + 1).every((ch) => ch === ' ')) [...label].forEach((ch, j) => { lab[c + j] = ch; });
  }
  for (const c of rails) if (c >= 0 && c < cw) tick[c] = '▾';
  tick[0] = '├';
  [...'now'].forEach((ch, j) => { lab[j] = ch; });
  const ind = ' '.repeat(lead);
  const solid = solidBars(width);
  const head = [...s.head, '', `Scale: ${sc.id}${zoom === 'auto' ? ' (auto)' : ''}${width == null ? '' : ' · z to change'}`, ''];
  // Narrower than its narrowest row, a row and its heading are cut at a whole column (cutRuns).
  if (s.items.length) {
    head.push(segLine(cutRuns([[[`${ind}${lab.join('')}  `, null]], [[pad('STARTS', 13), BOLD]], ...(byEpic ? [[['SHIPS', BOLD]]] : [[[pad('SHIPS', 12 + TL_GAP), BOLD]], [['TITLE', BOLD]]])], width)),
      `${ind}${tick.join('')}`);
  }
  // Each run of bar glyphs is one segment, so it is coloured once and cut as a whole.
  const bar = (e, sgr) => {
    const a = Math.max(0, col(e.start)), b = Math.max(a, col(e.likely)), c = Math.max(b, col(e.late));
    const out = [];
    for (let j = 0; j < cw; j++) {
      const [ch, k] = j >= a && j <= b ? ['█', sgr] : j > b && j <= c ? (solid ? ['█', lateOf(sgr)] : ['░', sgr]) : [rails.has(j) ? '┆' : ' ', DIM];
      if (out.length && out.at(-1)[1] === k) out.at(-1)[0] += ch; else out.push([ch, k]);
    }
    out.push(c >= cw ? ['▸', sgr] : [' ', null]);
    return out;
  };
  const rows = [];
  if (byEpic) {
    for (const { r, F, e, d, opens = r.id } of epics) {
      const name = [[`  ${cutPad(epicShort(e), EP_NAME)}`, null], [rpad(`${e.done}/${e.total}`, 5), DIM], [' ', null]];
      const open = { kind: 'epic', slug: opens, epic: e.key };
      if (!d) { rows.push(segRow(`${r.id}${e.key}`, [...name, [width == null ? epicWhy(r, F, e, checkin) : cut(epicWhy(r, F, e, checkin), Math.max(1, width - EP_LEAD)), whyColour(F)]], open)); continue; }
      const sgr = provisional(e) ? STATE_SGR.waiting : BOLD;
      rows.push(segRow(`${r.id}${e.key}`, cutRuns([name, bar({ start: d.start ?? now, likely: d.likely, late: d.late }, sgr),
        [[` ${pad(epicStarts(r, F, e, d, now), 13)}`, null]], [[pad(shipWhen(d.likely, now), 12), null]], ...(provisional(e) ? [[['  provisional', sgr]]] : [])], width), open));
    }
    if (items.length) rows.push(segRow(`${s.per[0].r.id}other`, [['  Other work', BOLD], [` · ${items.length} ticket${items.length === 1 ? '' : 's'} with no epic`, DIM]], null));
  }
  // By epic, a ticket is led by its title and has no TITLE column.
  const tlead = (i) => (byEpic ? [[`    ${cutPad(tt(summaryOf(i)) || i.x.t.key, 17)}`, null], [pad(LABEL[i.x.k], STATE_W), STATE_SGR[i.x.k]]] : ticketLead(i, '  ', kw));
  const tail = (i) => (byEpic ? [] : [title(i)]);
  // One repo's batches are one list in ship order; every repo's view groups by batch.
  for (const r of slug ? [null] : [...new Set(s.items.map((i) => i.r))]) {
    const mine = (list) => list.filter((i) => !r || i.r === r);
    if (!slug) {
      const n = mine(s.items).length;
      rows.push(segRow(`repo ${r.id}`, [[`  ${r.name}`, BOLD], [` · ${n} ticket${n === 1 ? '' : 's'}`, DIM]], { kind: 'timeline', slug: r.id }));
    }
    for (const i of mine(dated)) {
      const sgr = STATE_SGR[i.x.k];
      rows.push(segRow(`${i.r.id}${i.x.t.key}`, cutRuns([...tlead(i).map((c) => [c]), [[' ', null], ...bar(i.e, sgr)], [[` ${pad(startsCell(i.F, i.x, now), 13)}`, null]],
        [[pad(shipsCell(i.F, i.x, now), 12), null]], ...tail(i).map((c) => [c])], width), openTicket(i, epic)));
    }
    // An undated row's reason takes the bar's and the dates' place, so its title lines up when it fits;
    // narrower than that, it keeps to the width.
    for (const i of mine(undated)) {
      const room = width == null ? Infinity : Math.max(12, width - lead - 2);
      const [cell, left] = byEpic ? [width == null ? why(i) : cut(why(i), width - 22 - STATE_W), 0] : whyCell(why(i), Math.min(cw + TL_TAIL + TL_GAP, room), tw);
      const title = byEpic ? [] : [[cut(`${cloudMark(i)}${tt(summaryOf(i))}`, left), null]];
      rows.push(segRow(`${i.r.id}${i.x.t.key}`, cutRuns([...tlead(i).map((c) => [c]), [[' ', null], [cell, STATE_SGR[i.x.k]]], ...title.map((c) => [c])], width), openTicket(i, epic)));
    }
  }
  const foot = [...(s.notes.length ? ['', ...s.notes] : []), ...(s.stopped.length ? ['', ...s.stopped] : [])];
  // One key line: each bar part's swatch in its colour, the check-in rails, then each shown state.
  const ks = items.map((i) => i.x.k);
  const shown = shownOf(ks);
  const late = (sgr) => (solid ? ['█', lateOf(sgr)] : ['░', sgr]);
  const rail = [['┆', DIM], [' check-ins 08:00 and 17:00', null]];
  const dates = 'within a week: day and time; beyond a week, the date';
  if (!s.items.length) foot.push('', 'Nothing unfinished here.');
  else if (byEpic) {
    foot.push('', ...keyLine([[['█', BOLD], [' first child starts to last child ships  ', null], late(BOLD), [' could run to', null]], [['n/m children done', null]],
      [['█', STATE_SGR.waiting], [' provisional epic', null]], rail, ...(shown.length ? [statesKey(ks)] : [])], width, [`enter on an epic shows its tickets · ${dates}`]));
  } else {
    const sgr = STATE_SGR[shown.find((k) => STATE_SGR[k]) ?? 'running'];
    const overdue = dated.some((i) => pastFirst(i.F, i.x.t.key, now)) ? [[[OVERDUE, null], [` ${OVERDUE_KEY}`, null]]] : [];
    const runTo = dated.some((i) => i.F.calib) ? ' could run to (fitted to past merges)' : ' could run to (1 run in 5 is later)';
    foot.push('', ...keyLine([[['█', sgr], [' starts to ships  ', null], late(sgr), [runTo, null]], rail, ...overdue, ...(shown.length ? [statesKey(ks)] : [])], width, [dates]));
  }
  return { head, rows, foot };
}

// An undated epic's reason: grey while passes are stopped, since nothing there needs the user.
const whyColour = (F) => (F.paused ? GREY : STATE_SGR.needs);

export const timelineScreen = (repos, slug, opts) => joined(timelineParts(repos, slug, opts));

// The day a ship time falls in: today, tomorrow, each day to 6 days out, then the week by its Monday.
export function shipDay(t, now) {
  const d = calendarDays(t, now);
  if (d <= 0) return `Today · ${dmy(t)}`;
  if (d === 1) return `Tomorrow · ${dmy(t)}`;
  if (d < 7) return dmy(t);
  return `Week of ${dmy(dayAt(t, -((new Date(t).getDay() + 6) % 7)))}`;
}

// Tickets grouped by the day they ship, undated ones last under "No date yet", each with its STARTS,
// SHIPS and title; an undated one says why in place of its dates.
function daysParts(repos, slug, { now = Date.now(), width = null, checkin = false, epic = null, pinUsage = false } = {}) {
  const s = etaScope(repos, slug, { now, checkin, epic, width, pinUsage });
  if (!s.list.length) return { head: [nothingToDate], rows: [], foot: [] };
  if (!s.items.length && s.notes.length) return { head: [...s.head, ...(s.head.length ? [''] : []), ...s.notes], rows: [], foot: [] };
  const all = !slug;
  const groups = new Map();
  const add = (g, i) => { if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); };
  for (const i of s.items.filter((y) => y.e).sort((a, b) => a.e.likely - b.e.likely)) add(shipDay(i.e.likely, now), i);
  for (const i of s.items.filter((y) => !y.e)) add('No date yet', i);
  const kw = keyW(s.items.map((i) => i.x.t.key));
  const lead = 4 + (all ? REPO_W : 0) + kw + STATE_W + 27;
  const tw = width == null ? 60 : Math.max(1, width - lead);
  const tt = titler(s.items.map(summaryOf));
  const head = [...s.head, ''];
  // Narrower than its narrowest row, a row and its heading are cut at a whole column (cutRuns), and an
  // undated row's reason keeps to the width.
  if (s.items.length) head.push(bold(cutLine([`    ${all ? pad('', REPO_W) : ''}${pad('TICKET', kw)}`, pad('STATE', STATE_W), pad('STARTS', 13), pad('SHIPS', 14), 'TITLE'], width)));
  const room = width == null ? Infinity : Math.max(12, width - (lead - 27) - 2);
  const rows = [];
  for (const [g, list] of groups) {
    rows.push(segRow(`day ${g}`, [[`  ${g}`, BOLD], [` · ${list.length} ticket${list.length === 1 ? '' : 's'}`, DIM]], null));
    for (const i of list) {
      const [cell, left] = i.e ? [null, tw] : whyCell(why(i), Math.min(27, room), tw);
      const dates = i.e ? [[[pad(startsCell(i.F, i.x, now), 13), null]], [[`${pad(shipsCell(i.F, i.x, now), 12)}  `, null]]] : [[[cell, STATE_SGR[i.x.k]]]];
      const title = cut(`${cloudMark(i)}${tt(summaryOf(i))}`, left);
      rows.push(segRow(`${i.r.id}${i.x.t.key}`, cutRuns([...ticketLead(i, `    ${all ? repoCell(i.r.repo ?? i.r.name) : ''}`, kw).map((c) => [c]), ...dates, [[title, null]]], width), openTicket(i, epic)));
    }
  }
  const foot = [...(s.notes.length ? ['', ...s.notes] : []), ...(s.stopped.length ? ['', ...s.stopped] : [])];
  const overdue = s.items.some((i) => i.e && pastFirst(i.F, i.x.t.key, now)) ? [[[OVERDUE, null], [` ${OVERDUE_KEY}`, null]]] : [];
  foot.push('', ...(s.items.length ? keyLine([statesKey(s.items.map((i) => i.x.k)), ...overdue, [['grouped by ship date: day by day for a week, then week by week', GREY]]], width) : ['Nothing unfinished here.']));
  return { head, rows, foot };
}

export const daysScreen = (repos, slug, opts) => joined(daysParts(repos, slug, opts));

// The Epics view: each open epic, soonest first, with a bar of its children done, queued and not
// queued yet, its SHIPS and the child that sets it. Enter opens the epic.
const EP_BAR = 16, EP_TITLE = 36, EP_TITLE_MIN = 12;
// When a batch last read epic `key`'s children: the newest of its triage records for them.
function epicReadAt(r, F, key) {
  let at = -Infinity;
  for (const k of Object.keys(r.q?.tickets ?? {})) {
    if (F.of[k] !== key && triageOf(r, k)?.epic?.key !== key) continue;
    try { at = Math.max(at, statSync(join(r.stateDir, 'triage', `${k}.json`)).mtimeMs); } catch { /* no record */ }
  }
  return at;
}
// One row per repo and epic. Where several of a repo's batches hold its children, the children are
// the latest read of its list plus every batch's own (with no list read, every batch's own), each
// counted by the furthest any batch has it: done, then queued, then not queued. The date is the
// latest, since an epic ships when its last child merges, or none, with the reason of a batch that
// has none. `undated` are the epics of batches that cannot date anything, and `counted` those a batch
// has nothing left to run on: each joins a row another batch lists, and adds none of its own.
// An epic those joins leave with nothing to run has no row.
const KID_RANK = { missing: 0, queued: 1, done: 2 };
function epicPerRepo(list, undated = [], counted = []) {
  const groups = new Map();
  const idOf = (x) => `${x.r.slug}\0${x.e.key}`;
  for (const x of list) groups.set(idOf(x), [...(groups.get(idOf(x)) ?? []), x]);
  for (const x of undated) groups.get(idOf(x))?.push(x);
  return [...groups.entries()].map(([id, g]) => {
    const all = [...g, ...counted.filter((x) => idOf(x) === id)];
    if (all.length === 1) return g[0];
    const read = all.filter((x) => x.e.missing != null);
    const fresh = (read.length ? read : all).map((x) => ({ x, at: epicReadAt(x.r, x.F, x.e.key) })).reduce((a, b) => (b.at > a.at ? b : a)).x;
    const kids = new Map(Object.entries(fresh.e.kids));
    for (const x of all) {
      for (const [k, s] of Object.entries(x.e.kids)) {
        if (s === 'missing' || (!kids.has(k) && !x.r.q.tickets[k])) continue;
        if (KID_RANK[s] > KID_RANK[kids.get(k) ?? 'missing']) kids.set(k, s);
      }
    }
    const n = (s) => [...kids.values()].filter((v) => v === s).length;
    const shipped = all.reduce((m, x) => (x.e.shipped != null && x.e.shipped > (m ?? -Infinity) ? x.e.shipped : m), null);
    const e = { ...fresh.e, total: kids.size, done: n('done'), queued: n('queued'), missing: fresh.e.missing == null ? null : n('missing'), shipped };
    const by = g.find((x) => !x.d) ?? g.reduce((a, b) => (b.d.likely > a.d.likely ? b : a));
    // The merged bar runs from the first batch's start to the last batch's could-run-to.
    const d = by.d && { ...by.d, start: Math.min(...g.map((x) => x.d.start ?? Infinity)), late: Math.max(...g.map((x) => x.d.late)) };
    // The batch setting the date may hold only children not queued there: the row opens one with a child left.
    const holder = by.e.queued ? by : g.find((x) => x.e.queued) ?? by;
    const from = d ? holder : by;
    return { r: from.r, F: from.F, e, d: d && !Number.isFinite(d.start) ? { ...d, start: null } : d, name: by.r.repo, opens: holder.r.id };
  }).filter(({ e }) => e.queued || e.missing > 0);
}
// A ships scope's open epics, one row each, soonest first. A paused batch's are listed undated, under
// its note. A batch with too little history, or nothing left for autopilot, lists none, but leaves
// undated an epic whose children it still holds: on one repo's view of several batches that opens a
// row of its own. Every other epic a batch knows lends its children.
function epicRows(s, now, checkin) {
  const undated = s.per.filter((p) => p.note && !p.stopped && p.r.q && !p.r.error).map(({ r }) => ({ r, F: forecastOf(r, { now, checkin }) }))
    .filter(({ F }) => F?.none || F?.idle).flatMap(({ r, F }) => Object.values(F.epics).filter((e) => e.queued).map((e) => ({ r, F, e, d: null })));
  const open = s.per.filter((p) => p.F || p.stopped).flatMap(({ r, F, stopped }) => openEpics(F ?? stopped).map((e) => ({ r, F: F ?? stopped, e, d: F ? F.E[e.key] : null })));
  const seen = new Set([...open, ...undated].map((x) => x.e));
  const counted = s.per.filter((p) => p.r.q && !p.r.error).flatMap(({ r }) => { const F = forecastOf(r, { now, checkin }); return Object.values(F.epics).filter((e) => !seen.has(e)).map((e) => ({ r, F, e, d: null })); });
  const [listed, joining] = s.manyBatches ? [[...open, ...undated], []] : [open, undated];
  return epicPerRepo(listed, joining, counted).sort((a, b) => (a.d?.likely ?? Infinity) - (b.d?.likely ?? Infinity));
}
function epicsParts(repos, slug, { now = Date.now(), checkin = false, width = null, pinUsage = false } = {}) {
  const s = etaScope(repos, slug, { now, checkin, width, pinUsage });
  if (!s.list.length) return { head: [nothingToDate], rows: [], foot: [] };
  const all = !slug;
  const list = epicRows(s, now, checkin);
  const head = [...s.head, ''];
  const ew = keyW(list.map(({ e }) => e.key));
  // TITLE gives way, down to EP_TITLE_MIN, only where the columns around it leave SHIPS no room at all.
  const fixedW = 2 + (all ? REPO_W : 0) + ew + EP_BAR + 7 + 2;
  const tw = width == null ? EP_TITLE : Math.max(EP_TITLE_MIN, Math.min(EP_TITLE, width - fixedW - 1));
  const heading = `  ${all ? pad('REPO', REPO_W) : ''}${pad('EPIC', ew)}${pad('TITLE', tw)}${pad('CHILDREN', EP_BAR + 7)}  SHIPS`;
  if (list.length) head.push(bold(width == null ? heading : cut(heading, width)));
  // The children bar is solid on screen, not-yet-queued children grey; with no colour, □ tells them apart.
  const notYet = solidBars(width) ? '■' : '□';
  const rows = list.map(({ r, F, e, d, name = r.repo ?? r.name, opens = r.id }) => {
    const done = Math.round((e.done / e.total) * EP_BAR);
    const queued = e.queued ? Math.min(EP_BAR - done, Math.max(1, Math.round((e.queued / e.total) * EP_BAR))) : 0;
    const date = d ? [[pad(shipWhen(d.likely, now), 14), null], [epicNote(e, d), provisional(e) ? STATE_SGR.waiting : DIM]] : [[epicWhy(r, F, e, checkin), whyColour(F)]];
    const n = `${e.done}/${e.total}`;
    const lead = [[`  ${all ? repoCell(name) : ''}${pad(e.key, ew)}${pad(cut(e.summary, tw - 2), tw)}`, null],
      ['■'.repeat(done), STATE_SGR.running], ['■'.repeat(queued), STATE_SGR.waiting], [notYet.repeat(EP_BAR - done - queued), DIM],
      [` ${' '.repeat(Math.max(0, 6 - n.length))}`, null], [String(e.done), BOLD], [`/${e.total}`, DIM], ['  ', null]];
    // The bar and its count keep their width: only SHIPS, or the reason there is no date, is cut at the edge,
    // unless the terminal is too narrow for the bar itself.
    const used = lead.reduce((a, [s]) => a + s.length, 0);
    const segs = width == null ? [...lead, ...date] : used < width ? [...lead, ...fitSegs(date, width - used, 0)] : fitSegs([...lead, ...date], width, 0);
    return segRow(`${r.id}${e.key}`, segs, { kind: 'epic', slug: opens, epic: e.key });
  });
  const foot = [...(s.notes.length ? ['', ...s.notes] : []), ...(s.stopped.length ? ['', ...s.stopped] : [])];
  // A record from before epics were recorded is not "no epic": until a pass reads it, say so instead.
  const unread = s.per.reduce((n, p) => n + ((p.F ?? p.stopped)?.unread ?? 0), 0);
  if (unread) foot.push('', unreadLine(unread));
  else if (s.per.some((p) => p.F || p.stopped) && !list.length) foot.push('', 'No queued ticket here belongs to an epic.');
  // Each swatch in the colour its bar uses.
  if (list.length) foot.push('', ...keyLine([[['■', STATE_SGR.running], [' done  ', null], ['■', STATE_SGR.waiting], [' in the queue  ', null], [notYet, DIM],
    [' not queued yet (date is provisional)', null]], [['an epic ships when its last child merges', GREY]]], width));
  return { head, rows, foot };
}

// ---- Costs -------------------------------------------------------------------------------------

export const NO_COST_SOURCES = 'No cost sources set up. /desk-setup costs adds them.';
export const NO_COST_READING = 'No cost reading yet. desk-q reads them in the background.';
export const NO_COST_READABLE = 'No cost source can be read, so there are no charges to show.';
const SUPPLIER_LABEL = { github: 'GitHub', vercel: 'Vercel', aws: 'AWS', neon: 'Neon' };
// Why a source could not be read, then what would fix it where desk knows, as sentences.
const sentence = (s) => (/[.!?]$/.test(s) ? capital(s) : `${capital(s)}.`);
const whyFix = (u, lead = '') => `${lead ? `${lead}${u.why}` : capital(u.why)}${/[.!?]$/.test(u.why) ? '' : '.'}${u.fix ? ` ${sentence(u.fix)}` : ''}`;
// With no figure, a ◌ note per source that could not be read, named by its account or team.
const unreadNotes = (unread) => unread.map((u) => ({ tag: `◌ ${SUPPLIER_LABEL[u.supplier]} ${u.label}`, sgr: GREY, text: [[whyFix(u), null]] }));
// Beside figures, one per name it bills, tagged as a figure not read today is, so the notes keep their
// column; on one name's screen (`supplier`), tagged by supplier. A name whose row already says why
// (`said(name, supplier)`, its can't-read tag) gets a note only where desk knows the fix.
/** @type {(unread: any[], opts?: { supplier?: boolean, said?: (name: any, supplier: any) => boolean }) => any[]} */
const unreadNameNotes = (unread, { supplier = false, said = () => false } = {}) => unread.flatMap((u) => (supplier ? [null] : u.names)
  .filter((name) => u.fix || !said(name, u.supplier)).map((name) => ({
    tag: `◌ ${name ?? SUPPLIER_LABEL[u.supplier]}`, sgr: GREY, text: [[whyFix(u, `Its ${name ? `${SUPPLIER_LABEL[u.supplier]} ` : ''}bill can't be read: `), null]] })));
// The tag column noteLines pads to (plus one), so the longest tag keeps a gap before its text.
const noteWidth = (notes) => Math.max(14, ...notes.map((n) => (n.tag ?? '').length + 1));
// The head when no figure can be shown: every source tried and unreadable, else a reading still to
// come; then a note per source that could not be read.
function noFigureHead(unread, costs, cache, width) {
  const notes = unreadNotes(unread);
  return [allUnread({ cache, costs }) ? NO_COST_READABLE : NO_COST_READING, ...(notes.length ? ['', ...noteLines(notes, noteWidth(notes), width)] : [])];
}
const usd = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
// "October, 1–26" while the month runs, "September" once it is read in full.
function monthText(p) {
  const month = new Date(Date.UTC(p.year, p.month - 1, 1)).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' });
  return isFull(p) ? month : `${month}, 1–${Number(p.to.slice(8))}`;
}

// A figure not read today: its supplier, the day of its last good reading and how many days back.
const daysAgo = (n) => `${n} day${n === 1 ? '' : 's'} ago`;
const dayMonth = (t) => dmy(t).split(' ').slice(1).join(' ');
function staleReads(x, now) {
  return (x.reads ?? []).filter((r) => r.at != null && calendarDays(r.at, now) < 0)
    .map((r) => ({ ...r, days: -calendarDays(r.at, now), failedToday: r.failedAt != null && r.failedAt > r.at && calendarDays(r.failedAt, now) === 0 }))
    .sort((a, b) => b.days - a.days);
}
// Every charged figure not read today, each with its name.
const staleFigures = (c, now) => c.names.filter((x) => x.total != null).flatMap((x) => staleReads(x, now).map((r) => ({ ...r, name: x.name })));
export { andList };

// This month's charges as Costs, Home and the Bills tab read them: null with no cost sources, else
// { fc, c } (c null when nothing could be read) and what a row's words need: each name's suppliers,
// the names with no repo, and the shared row's note.
function chargeModel({ costs, cache }) {
  if (!costs.exists || !costs.entries.length) return null;
  const fc = forCosts(cache, costs);
  const c = chargesByName({ cache: fc, names: [...new Set(costs.entries.map((e) => e.name))] });
  return {
    fc, c,
    suppliersOf: (name) => SUPPLIERS.filter((s) => costs.entries.some((e) => e.name === name && e.supplier === s)),
    repoless: new Set(costs.entries.filter((e) => !costs.entries.some((o) => o.name === e.name && o.repo)).map((e) => e.name)),
    sharedNote: c?.sharedParts.length ? c.sharedParts.map((p) => `${SUPPLIER_LABEL[p.supplier]} ${p.label} ${usd(p.total)}`).join(' · ') : null,
  };
}

// What a row's figure leaves out, one tag: a bill that can't be read, a figure not read today, use
// AWS credits covered, a name with no repo, CI minutes GitHub discounted in full, a Neon org on the
// free plan.
function costTag(x, { now, suppliersOf, repoless }) {
  if (x.cantRead?.text) return [`◌ ${x.cantRead.text}`, GREY];
  if (x.cantRead) return [`◌ can't read: billed to ${SUPPLIER_LABEL[x.cantRead.supplier]} account ${x.cantRead.account}`, GREY];
  const stale = staleReads(x, now)[0];
  if (stale) return [`◌ ${SUPPLIER_LABEL[stale.supplier]} last read ${dayMonth(stale.at)}, ${daysAgo(stale.days)}`, GREY];
  if (x.credits > 0) return [`▲ credits covered ${usd(x.credits)}`, WARN];
  if (repoless.has(x.name)) return [`${andList(suppliersOf(x.name).map((s) => SUPPLIER_LABEL[s]))} only, no repo in desk`, GREY];
  if (x.free) return ['public, so its CI is free', GREY];
  if (x.freePlan) return ['Neon on the free plan', GREY];
  return null;
}

// The bill `o` opens for a name: its largest supplier's, else the first it is billed by.
function billOf(x, { costs }) {
  const mine = costs.entries.filter((e) => e.name === x.name);
  const top = Object.entries(x.by ?? {}).sort((a, b) => b[1] - a[1])[0]?.[0] ?? SUPPLIERS.find((s) => mine.some((e) => e.supplier === s));
  return top ? billingUrl(top, { team: mine.find((e) => e.supplier === top)?.team }) : null;
}

// The total this month and each supplier's, most first: "$899.97 in October, 1–26 │ GitHub $620.52 · …".
const chargedSegs = (c) => [[usd(c.total), BOLD], [` in ${monthText(c.period)}`, GREY],
  ...c.suppliers.flatMap((s, i) => [i ? [' · ', GREY] : BAR, [`${SUPPLIER_LABEL[s.supplier]} `, GREY], [usd(s.total), BOLD]])];
// How many figures were not read today, and the oldest: "1 bill from 2 days ago"; null with none.
function staleBills(c, now) {
  const stale = staleFigures(c, now);
  if (!stale.length) return null;
  const most = Math.max(...stale.map((r) => r.days));
  return `${stale.length} bill${stale.length === 1 ? '' : 's'} from ${stale.every((r) => r.days === most) ? '' : 'up to '}${daysAgo(most)}`;
}
// The ▲ budget note once GitHub's Actions minutes this month reach the budget saved in setup.
// cache: as forCosts gives it.
function budgetNotes(costs, cache, period) {
  const budget = costs.budget?.actionsUsd;
  if (budget == null || !Number.isFinite(budget)) return [];
  const spent = actionsCharged({ cache, costs, period });
  if (spent == null || Math.round(spent * 100) < Math.round(budget * 100)) return [];
  return [warnNote('▲ budget', `GitHub Actions budget used up: ${usd(spent)} of ${usd(budget)}.`)];
}

// Home's notes on this month's costs: the Actions budget used up, and the use AWS credits are
// covering. The charges themselves are on Costs.
function homeCost({ costs = readCosts(costsPath()), cache = readCache() } = {}) {
  const m = chargeModel({ costs, cache });
  if (!m?.c) return { notes: [] };
  const { fc, c } = m;
  const covered = c.names.filter((x) => x.credits > 0).map((x) => x.name);
  return {
    notes: [...budgetNotes(costs, fc, c.period), ...(c.credits > 0 ? [warnNote('▲ credits',
      `AWS credits are covering ${usd(c.credits)} of use for ${andList(covered)}. It becomes a charge when they run out.`)] : [])],
  };
}

// Every name's charge this month, most first, then shared and the total, under a line with the total
// by supplier. A name the cost sources list with no figure reads –. A row ends in what its figure
// leaves out, the total in how many figures were not read today, and a note under them says each.
// With a `width`, a line too wide is cut at a whole field (fitRuns).
function costsParts(repos, { now = Date.now(), costs = readCosts(costsPath()), cache = readCache(), pinUsage = false, width = null, use: useRead = readUseFile(), subs = readSubscriptions(subscriptionsPath()) } = {}) {
  const foot = pinUsage ? [] : ['', ...usageLines(usageOf(repos, now, shownRepos(repos, false)), { now })];
  const use = useThisMonth(useRead, now);
  const subsBlock = [...subscriptionLines(repos, { use, subs, width }), ...cloudCostLines(repos, width), ...cloudEndedLines(repos, width, now)];
  const m = chargeModel({ costs, cache });
  if (!m) return { head: [NO_COST_SOURCES], rows: [], foot: [...useOnlyLines(repos, use, width), ...subsBlock, ...foot] };
  const { fc, c, suppliersOf, repoless } = m;
  const unread = unreadSources({ cache: fc, costs });
  if (!c) return { head: noFigureHead(unread, costs, fc, width), rows: [], foot: [...useOnlyLines(repos, use, width), ...subsBlock, ...foot] };
  const charged = segLine(fitRuns([['charged ', GREY], ...chargedSegs(c)], width));
  const slugOfName = (name) => costs.entries.find((e) => e.name === name && e.repo)?.repo ?? null;
  const covered = new Set(c.names.map((x) => slugOfName(x.name)).filter(Boolean));
  const useOnly = Object.keys(use?.repos ?? {}).filter((s) => !covered.has(s)).sort().map((s) => ({ name: repoName(repos, s), total: null, slug: s, useOnly: true }));
  // A charged name, a repo with only list-price use, or the shared row: `slug` and `useOnly` are on some.
  /** @type {any[]} */
  const lines = [...c.names.map((x) => ({ ...x, slug: slugOfName(x.name) })), ...useOnly, ...(c.shared == null ? [] : [{ name: 'shared', total: c.shared }])];
  const nw = Math.max(14, ...lines.map((x) => x.name.length + 1));
  const aw = Math.max(10, usd(c.total).length + 3);
  const uw = Math.max(LIST_HEAD.length + 2, ...Object.values(use?.repos ?? {}).map((u) => usd(u.claude + u.codex).length + 3));
  const useCell = (x) => (!use ? [] : [[rpad(x.slug && use.repos[x.slug] ? usd(use.repos[x.slug].claude + use.repos[x.slug].codex) : x.name === 'shared' ? '' : '–', uw), GREY]]);
  const sharedTag = m.sharedNote ? [m.sharedNote, GREY] : null;
  const rows = lines.map((x) => {
    const tag = x.name === 'shared' ? sharedTag : x.useOnly ? ['no cost sources', GREY] : costTag(x, { now, suppliersOf, repoless });
    const open = x.name === 'shared' || x.useOnly ? null : { kind: 'costs', ...costPlace(repos, costs, x.name) };
    const r = segRow(`cost ${x.name}`, fitRuns([[`  ${pad(x.name, nw)}`, null], x.total == null ? [rpad('–', aw), GREY] : [rpad(usd(x.total), aw), null], ...useCell(x), ...(tag ? [['  ', null], tag] : [])], width), open);
    return { ...r, bill: x.name === 'shared' || x.useOnly ? null : billOf(x, { costs }) };
  });
  const stale = staleFigures(c, now);
  const old = staleBills(c, now);
  const includes = old ? [['  ', null], [`includes ${old}`, GREY]] : [];
  const notes = [
    ...budgetNotes(costs, fc, c.period),
    ...(c.credits > 0 ? [warnNote('▲ credits', `AWS credits are covering ${usd(c.credits)} of use. It becomes a charge when they run out.`)] : []),
    ...stale.map((r) => ({ tag: `◌ ${r.name}`, sgr: GREY, text: [[r.failedToday
      ? `Its ${SUPPLIER_LABEL[r.supplier]} bill couldn't be read today, so this shows the ${dayMonth(r.at)} figure. desk-q tries again every hour.`
      : `Its ${SUPPLIER_LABEL[r.supplier]} bill hasn't been read yet today, so this shows the ${dayMonth(r.at)} figure.`, null]] })),
    ...unreadNameNotes(unread, { said: (name, s) => c.names.some((x) => x.name === name && x.cantRead?.supplier === s) }),
    ...useNotes(use),
  ];
  const useTotal = use ? [[rpad(usd(Object.values(use.repos).reduce((a, u) => a + u.claude + u.codex, 0)), uw), GREY]] : [];
  return { head: [charged, '', bold(`  ${pad('REPO', nw)}${rpad('CHARGED', aw)}${use ? rpad(LIST_HEAD, uw) : ''}`)], rows,
    foot: [segLine(fitRuns([[`  ${pad('total', nw)}`, GREY], [rpad(usd(c.total), aw), BOLD], ...useTotal, ...includes], width)), ...(notes.length ? ['', ...noteLines(notes, Math.max(nw, noteWidth(notes)), width)] : []), ...subsBlock, ...foot] };
}

// The desk app's Bills tab (screen-spec §11.2): the figures Costs above shows, from the same reading,
// as words. `header` is Costs' charged line, `rows` its table with each row's tag as `note` (`stale`
// where it is a figure not read today), and `stale` one sentence per supplier with figures not read
// today, oldest first: "hasn't answered" only where a reading failed since its last good one, with
// that failure's time, and "up to" where its figures' ages differ. `state` is `ok`, or `none` / `unread` with `text` saying why
// there is no figure.
export function billsJson({ now = Date.now(), costs = readCosts(costsPath()), cache = readCache() } = {}) {
  const m = chargeModel({ costs, cache });
  if (!m) return { state: 'none', text: NO_COST_SOURCES };
  const { fc, c, suppliersOf, repoless } = m;
  if (!c) return { state: 'unread', text: allUnread({ cache: fc, costs }) ? NO_COST_READABLE : NO_COST_READING };
  const month = monthText(c.period).replace('–', '-');
  const header = `Charged ${usd(c.total)} in ${month}${c.suppliers.map((s) => ` · ${SUPPLIER_LABEL[s.supplier]} ${usd(s.total)}`).join('')}`;
  const rows = c.names.map((x) => {
    const tag = costTag(x, { now, suppliersOf, repoless });
    return { name: x.name, total: x.total, note: tag?.[0] ?? null, stale: staleReads(x, now).length > 0 };
  });
  if (c.shared != null) rows.push({ name: 'shared', total: c.shared, note: m.sharedNote, stale: false });
  const reads = staleFigures(c, now);
  const stale = SUPPLIERS.map((s) => reads.filter((r) => r.supplier === s)).filter((rs) => rs.length).map((rs) => {
    const oldest = rs.reduce((a, r) => (r.days > a.days ? r : a));
    const { days } = oldest;
    const n = rs.length;
    const fails = rs.filter((r) => r.failedAt != null && r.failedAt > r.at).map((r) => r.failedAt);
    const label = SUPPLIER_LABEL[oldest.supplier];
    const since = fails.length ? `${label} hasn't answered since ${dayMonth(oldest.at)}` : `${label} was last read on ${dayMonth(oldest.at)}`;
    const age = `${rs.every((r) => r.days === days) ? '' : 'up to '}${days} day${days === 1 ? '' : 's'} old`;
    // `tried_at`: the last reading that failed, which the Bills tab's stale alert shows as its last try.
    return { supplier: oldest.supplier, figures: n, days, text: `${since}, so ${n} figure${n === 1 ? ' is' : 's are'} ${age}.`,
      tried_at: fails.length ? new Date(Math.max(...fails.map((v) => new Date(v).getTime()))).toISOString() : null };
  }).sort((a, b) => b.days - a.days);
  return { state: 'ok', header, total: c.total, period: c.period, month, suppliers: c.suppliers.map((s) => ({ supplier: s.supplier, label: SUPPLIER_LABEL[s.supplier], total: s.total })),
    rows, total_note: staleBills(c, now) ? `includes ${staleBills(c, now)}` : null, stale };
}

// ---- Claude and Codex subscriptions on Costs ---------------------------------------------------
export const FEE_NOT_SET = 'fee not set: /desk-setup costs';
const LIST_HEAD = 'LIST PRICE';
const TOOL_LABEL = { claude: 'Claude', codex: 'Codex' };
// The use reading (cost-cache.mjs use.json) when it is for the month `now` is in, else null.
const useThisMonth = (use, now) => (use?.repos && useIsThisMonth(use, now) ? use : null);
// What the list-price figures are, then what they leave out.
function useNotes(use) {
  if (!use) return [];
  const sum = (t) => Object.values(use.repos).reduce((a, u) => a + u[t], 0);
  const left = use.unpriced.claude + use.unpriced.codex;
  const other = use.other.claude + use.other.codex;
  return [{ tag: '◌ list price', sgr: GREY, text: [[`${LIST_HEAD} is what each repo's Claude and Codex use this month, worker and interactive, would cost at API list prices: Claude ${usd(sum('claude'))}, Codex ${usd(sum('codex'))}. It is list-price equivalent, not a bill: the subscription fees below are what is charged.`
    + `${other > 0 ? ` ${usd(other)} more was used outside any repo in desk.` : ''}${left ? ` ${left} request${left === 1 ? '' : 's'} on a model with no list price ${left === 1 ? 'is' : 'are'} left out.` : ''}`, null]] }];
}
// Each repo's list-price use, for a Costs screen with no charges to show.
function useOnlyLines(repos, use, width) {
  const slugs = Object.keys(use?.repos ?? {}).sort();
  if (!slugs.length) return [];
  const names = slugs.map((s) => repoName(repos, s));
  const nw = Math.max(14, ...names.map((n) => n.length + 1));
  const uw = Math.max(LIST_HEAD.length + 2, ...slugs.map((s) => usd(use.repos[s].claude + use.repos[s].codex).length + 3));
  const notes = useNotes(use);
  return ['', bold(`  ${pad('REPO', nw)}${rpad(LIST_HEAD, uw)}`),
    ...slugs.map((s, i) => segLine(fitRuns([[`  ${pad(names[i], nw)}`, null], [rpad(usd(use.repos[s].claude + use.repos[s].codex), uw), GREY]], width))),
    '', ...noteLines(notes, Math.max(nw, noteWidth(notes)), width)];
}
// Each queued ticket a cloud session works, or worked, in every batch shown: its cost is unknown
// (cloud-worker.mjs CLOUD_COST_WHY), so it is listed as such with its session URL rather than left out
// of what the list-price use counts. A ticket the queue has archived is no longer listed.
const cloudCosts = (repos) => (repos ?? []).flatMap((r) => Object.values(r.q?.tickets ?? {})
  .filter((t) => ranInCloud(t) && t.cloud?.started)
  .map((t) => ({ repo: r.repo ?? r.name, key: t.key, cost: null, why: CLOUD_COST_UNKNOWN, url: t.cloud.url ?? null })));
function cloudCostLines(repos, width) {
  const rows = cloudCosts(repos).map((x) => ({ name: `${x.repo} ${x.key}`, url: x.url ?? 'its session URL was not recorded' }));
  if (!rows.length) return [];
  const nw = Math.max(14, ...rows.map((x) => x.name.length + 1));
  const cw = CLOUD_COST_UNKNOWN.length + 2;
  const notes = [{ tag: '◌ cloud', sgr: GREY, text: [[CLOUD_COST_WHY, null]] }];
  return ['', bold(`  ${pad('CLOUD WORKER', nw)}${pad('COST', cw)}SESSION`),
    ...rows.map((x) => segLine(fitRuns([[`  ${pad(x.name, nw)}`, null], [pad(CLOUD_COST_UNKNOWN, cw), GREY], [x.url, null]], width))),
    '', ...noteLines(notes, Math.max(nw, noteWidth(notes)), width)];
}
// The cloud sessions the pass ended (cloud-worker.mjs readEnded) within CLOUD_END_WATCH_MS, once per
// repo, newest first: `ended`, `end failed`, or `pushed after` where its branch moved since, which two
// needs-you asks the person to archive, or `abandoned` for one given up on and watched while a new
// writer works its PR (pass.mjs lateCloudPush), which needs-you also asks about.
const CLOUD_END_STATES = ['ended', 'end failed', 'pushed after', 'abandoned'];
const cloudEnded = (repos, now = Date.now()) => {
  const seen = new Set();
  return (repos ?? []).filter((r) => !r.error && r.stateDir && !seen.has(r.slug) && seen.add(r.slug))
    .flatMap((r) => [...readEnded(r.stateDir).values()].filter((e) => now - (Date.parse(e.at) || 0) <= CLOUD_END_WATCH_MS)
      .map((e) => ({ repo: r.repo ?? r.name, key: e.key, url: e.url ?? null, at: e.at, via: e.via ?? null, state: e.error ? 'end failed' : e.pushed_at ? 'pushed after' : e.via === 'abandoned' ? 'abandoned' : 'ended' })))
    .sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
};
function cloudEndedLines(repos, width, now = Date.now()) {
  const rows = cloudEnded(repos, now).map((x) => ({ ...x, name: `${x.repo} ${x.key}`, when: String(x.at ?? '').slice(0, 16).replace('T', ' ') }));
  if (!rows.length) return [];
  const nw = Math.max(14, ...rows.map((x) => x.name.length + 1));
  const sw = Math.max(...CLOUD_END_STATES.map((s) => s.length)) + 2;
  const ww = 'YYYY-MM-DD HH:MM'.length + 2;
  return ['', bold(`  ${pad('CLOUD SESSION', nw)}${pad('STATE', sw)}${pad('ENDED (UTC)', ww)}SESSION`),
    ...rows.map((x) => segLine(fitRuns([[`  ${pad(x.name, nw)}`, null], [pad(x.state, sw), x.state === 'ended' ? GREY : WARN], [pad(x.when, ww), GREY], [x.url ?? 'its session URL was not recorded', null]], width)))];
}
// One monthly line per Claude and Codex login: its fee and plan as subscriptions.md records them, or
// that none is, then the repos it ran this month, which share the fee. Shown once any login has a fee
// or there is a use reading. A login set off still has its line: it may still be paid for.
function subscriptionLines(repos, { use, subs, width }) {
  const logins = subs?.logins ?? [];
  if (!logins.length || (!use && !logins.some((l) => l.fee))) return [];
  const label = (l) => `${l.tool} ${l.name}`;
  const nw = Math.max(14, ...logins.map((l) => label(l).length + 1));
  const fees = logins.filter((l) => l.fee?.usd != null);
  const total = fees.reduce((a, l) => a + l.fee.usd, 0);
  const aw = Math.max(10, usd(total).length + 3);
  const ranOn = (l) => (use?.logins ?? []).filter((u) => u.tool === l.tool && u.dir === l.dir).flatMap((u) => u.repos).map((s) => repoName(repos, s));
  const lines = logins.map((l) => {
    const ran = ranOn(l);
    const where = ran.length ? `${ran.length > 1 ? 'shared by ' : ''}${andList(ran)}` : use ? 'no repo this month' : null;
    const info = l.fee?.usd != null ? [l.fee.plan, where].filter(Boolean).join(' · ') : [FEE_NOT_SET, where].filter(Boolean).join(' · ');
    return segLine(fitRuns([[`  ${pad(label(l), nw)}`, null], l.fee?.usd != null ? [rpad(usd(l.fee.usd), aw), null] : [rpad('–', aw), GREY], ['  ', null], [info, GREY]], width));
  });
  return ['', bold(`  ${pad('SUBSCRIPTION', nw)}${rpad('A MONTH', aw)}`), ...lines,
    ...(fees.length ? [segLine(fitRuns([[`  ${pad('total', nw)}`, GREY], [rpad(usd(total), aw), BOLD], ['  ', null], [`${TOOL_LABEL.claude} and ${TOOL_LABEL.codex} fees, shared across the repos each runs`, GREY]], width))] : [])];
}

export const costsScreen = (repos, opts) => joined(costsParts(repos, opts));

// Where a name's charges open: its repo's place where desk has the repo, else a place of its own.
function costPlace(repos, costs, name) {
  const slug = costs.entries.find((e) => e.name === name && e.repo)?.repo;
  return repos.some((r) => r.id === slug) ? { name, slug } : { name, slug: null };
}
// The name a repo's costs are listed under, or null with none.
const costNameOf = (costs, slug) => costs.entries.find((e) => e.repo === slug)?.name ?? null;
// A cost name, else a repo by its name, for `desk-q costs <word>`.
function costWord(repos, word) {
  const costs = readCosts(costsPath());
  const name = costs.entries.find((e) => e.name.toLowerCase() === word.toLowerCase())?.name;
  if (name) return costPlace(repos, costs, name);
  const r = resolveRepo(repos, word);
  return { name: costNameOf(costs, r.slug), slug: r.id, label: r.repo };
}

export const noCostSourcesFor = (repo) => `No cost sources for ${repo}. /desk-setup costs adds them.`;
// What each supplier bills a name for, one phrase each.
const SUPPLIER_FOR = { github: 'CI minutes', vercel: 'hosting and builds', aws: 'hosting and CI runners', neon: 'Postgres' };
const SUPPLIER_W = 10, FOR_W = 24;

// What a supplier's figure leaves out: a bill that can't be read, a figure not read today, use AWS
// credits covered, CI minutes GitHub discounted in full, a Neon org on the free plan.
// The AWS screen leaves credits out (`credits` false): its notes say what they covered.
function supplierTag(x, s, now, { credits = true } = {}) {
  if (x.cantRead?.supplier === s) return [x.cantRead.text ? `◌ ${x.cantRead.text}` : `◌ can't read: billed to account ${x.cantRead.account}`, GREY];
  const stale = staleReads(x, now).find((r) => r.supplier === s);
  if (stale) return [`◌ last read ${dayMonth(stale.at)}, ${daysAgo(stale.days)}`, GREY];
  if (s === 'aws' && credits && x.credits > 0) return ['▲ on credits', WARN];
  if (s === 'github' && x.free) return ['public, so its CI is free', GREY];
  if (s === 'neon' && x.freePlan) return ['free plan', GREY];
  return null;
}

// One name's charge this month by supplier, most first, then the total, under the line with the
// name's total. A supplier the cost sources list with no figure reads –. `label` names the repo when
// it has no cost sources. Enter on a supplier opens its screen, from the place at `slug`.
function supplierParts(repos, name, { now = Date.now(), costs = readCosts(costsPath()), cache = readCache(), pinUsage = false, width = null, label = name, slug = null } = {}) {
  const foot = pinUsage ? [] : ['', ...usageLines(usageOf(repos, now, shownRepos(repos, false)), { now })];
  const mine = costs.entries.filter((e) => e.name === name);
  if (!mine.length) return { head: [noCostSourcesFor(label)], rows: [], foot };
  const fc = forCosts(cache, costs);
  const c = chargesByName({ cache: fc, names: [name] });
  const unread = unreadSources({ cache: fc, costs }).filter((u) => u.names.includes(name));
  if (!c) return { head: noFigureHead(unread, { ...costs, entries: mine }, fc, width), rows: [], foot };
  const x = c.names.find((n) => n.name === name);
  const money = (n) => (n == null ? '–' : usd(n));
  const aw = Math.max(11, money(x.total).length + 3);
  const list = SUPPLIERS.filter((s) => mine.some((e) => e.supplier === s)).map((s) => ({ s, total: x.by[s] ?? null }))
    .sort((a, b) => (b.total ?? -1) - (a.total ?? -1));
  const rows = list.map(({ s, total }) => {
    const tag = supplierTag(x, s, now);
    const r = segRow(`supplier ${SUPPLIER_LABEL[s]}`, [[`  ${pad(SUPPLIER_LABEL[s], SUPPLIER_W)}${pad(SUPPLIER_FOR[s], FOR_W)}`, null],
      [rpad(money(total), aw), total == null ? GREY : null], ...(tag ? [['  ', null], tag] : [])], { kind: 'supplier', slug, name, supplier: s });
    return { ...r, bill: billingUrl(s, { team: mine.find((e) => e.supplier === s)?.team }) };
  });
  const charged = segLine([['charged ', GREY], [money(x.total), BOLD], [` to ${name} in ${monthText(c.period)}`, GREY]]);
  // The budget note on a name GitHub bills; it is the account's budget, not the name's.
  const notes = [...(mine.some((e) => e.supplier === 'github') ? budgetNotes(costs, fc, c.period) : []),
    ...(x.credits > 0 ? [warnNote('▲ credits', `AWS credits covered ${usd(x.credits)}. Without them, ${name} would have been charged ${
      usd((Math.round((x.total ?? 0) * 100) + Math.round(x.credits * 100)) / 100)}.`)] : []), ...unreadNameNotes(unread, { supplier: true, said: (_, s) => x.cantRead?.supplier === s })];
  return { head: [charged, '', bold(`  ${pad('SUPPLIER', SUPPLIER_W)}${pad('FOR', FOR_W)}${rpad('CHARGED', aw)}`)], rows,
    foot: [segLine([[`  ${pad('total', SUPPLIER_W + FOR_W)}`, GREY], [rpad(money(x.total), aw), BOLD]]), ...(notes.length ? ['', ...noteLines(notes, 14, width)] : []), ...foot] };
}

export const supplierScreen = (repos, name, opts) => joined(supplierParts(repos, name, opts));

// A GitHub SKU's name on its supplier screen; one desk has no name for reads as GitHub's own.
const SKU_LABEL = { actions_linux: 'Linux runners', actions_macos: 'macOS runners', actions_windows: 'Windows runners' };
const usedText = (i) => `${i.quantity.toLocaleString('en-US', { maximumFractionDigits: 3 })} ${/^minutes?$/i.test(i.unit) ? 'min' : i.unit}`;
// What `o` opens on each supplier's screen.
const SUPPLIER_BILL = { github: 'GitHub billing', vercel: 'Vercel usage', aws: 'Cost Explorer' };

// GitHub's part of a name's charge: what each runner type used and was charged, most first, then the
// total; then this month against last, flagged amber once this month has passed last month's charge.
function githubParts(cache, name, period, total) {
  const mine = Object.values(cache?.github?.repos ?? {}).filter((e) => e?.name === name && typeof e.total === 'number');
  const by = new Map();
  for (const i of mine.flatMap((e) => e.items ?? [])) {
    const s = by.get(i.sku) ?? { sku: i.sku, unit: i.unit, quantity: 0, c: 0 };
    s.quantity += i.quantity;
    s.c += Math.round(i.charged * 100);
    by.set(i.sku, s);
  }
  const items = [...by.values()].sort((a, b) => b.c - a.c || a.sku.localeCompare(b.sku));
  // Last month's charge, only when every one of the name's repos has a figure for it.
  const lm = cache?.github?.lastMonth;
  const want = prevMonth(period);
  const last = lm?.period?.year === want.year && lm.period.month === want.month ? Object.values(lm.repos ?? {}).filter((e) => e?.name === name) : [];
  const lastC = last.length && last.every((e) => typeof e.total === 'number') ? last.reduce((a, e) => a + Math.round(e.total * 100), 0) : null;
  const thisC = Math.round(total * 100);
  // Both tables share their columns, so the charges line up.
  const ww = Math.max(17, ...items.map((i) => (SKU_LABEL[i.sku] ?? i.sku).length + 2));
  const uw = Math.max(14, ...items.map((i) => usedText(i).length + 2));
  const mw = ww + uw, aw = Math.max(13, usd(Math.max(thisC, lastC ?? 0) / 100).length + 3);
  const lines = [];
  if (items.length) {
    lines.push('', bold(`  ${pad('WHAT', ww)}${rpad('USED', uw)}${rpad('CHARGED', aw)}`),
      ...items.map((i) => `  ${pad(SKU_LABEL[i.sku] ?? i.sku, ww)}${rpad(usedText(i), uw)}${rpad(usd(i.c / 100), aw)}`),
      segLine([[`  ${pad('total', mw)}`, GREY], [rpad(usd(total), aw), BOLD]]));
  }
  const left = Number(fullMonth(period.year, period.month).to.slice(8)) - Number(period.to.slice(8));
  const lastName = lastC == null ? null : monthText(lm.period);
  const tag = lastC != null && thisC > lastC
    ? [`  ▲ ${lastC > 0 ? `${(thisC / lastC).toFixed(1)}× ${lastName}` : `over ${lastName}`}${left > 0 ? `, with ${left} day${left === 1 ? '' : 's'} to go` : ''}`, WARN] : null;
  lines.push('', bold(`  ${pad('MONTH', mw)}${rpad('CHARGED', aw)}`),
    ...(lastC == null ? [] : [`  ${pad(lastName, mw)}${rpad(usd(lastC / 100), aw)}`]),
    segLine([[`  ${pad(monthText(period), mw)}${rpad(usd(total), aw)}`, null], ...(tag ? [tag] : [])]));
  return lines;
}

// An AWS service's plain name and AWS's own short one, by Cost Explorer's service name. A service
// with none reads as Cost Explorer names it, with no AWS NAME.
const AWS_SERVICE = {
  'Amazon Relational Database Service': ['Database', 'RDS'],
  'Amazon Elastic Container Service': ['Containers', 'ECS'],
  AmazonCloudWatch: ['Logs and metrics', 'CloudWatch'],
  'Amazon Virtual Private Cloud': ['Network', 'VPC'],
  'AWS Step Functions': ['Workflows', 'Step Functions'],
  'Amazon Simple Storage Service': ['File storage', 'S3'],
  'Amazon EC2 Container Registry (ECR)': ['Container images', 'ECR'],
  'AWS Secrets Manager': ['Secrets', 'Secrets Manager'],
  'Amazon API Gateway': ['API', 'API Gateway'],
  'AWS Cost Explorer': ['Cost reports', 'Cost Explorer'],
  Tax: ['Tax', 'Tax'],
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "2027-03-31" -> "31 Mar 2027"; anything else as it is.
const ymdText = (s) => { const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(s ?? ''); return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : String(s ?? ''); };

// A name's AWS lines for `period`, its profiles' merged by service, largest use first and tax last.
const awsLinesOf = (cache, name, period) => [...(awsByName(cache?.aws, period)[name]?.lines ?? [])]
  .sort((a, b) => Number(!!a.tax) - Number(!!b.tax) || b.used - a.used || a.service.localeCompare(b.service));

// AWS's part of a name's charge: each service, largest first and tax last, then the total. On
// credits, what each used, what credits covered and what was charged, and notes on the credits and
// on the balance setup saved. lines: the cache's AWS lines for the name; mine: its AWS entries.
function awsParts(lines, mine) {
  const c = (n) => Math.round((n ?? 0) * 100);
  const sum = (k) => lines.reduce((a, l) => a + c(l[k]), 0);
  const credited = sum('credits') > 0;
  const named = lines.map((l) => ({ ...l, plain: AWS_SERVICE[l.service]?.[0] ?? l.service, own: AWS_SERVICE[l.service]?.[1] ?? '' }));
  const neg = (n) => (c(n) ? `−${usd(n)}` : usd(0));
  const ww = Math.max(20, ...named.map((l) => l.plain.length + 2)), nw = 18;
  const most = (k, f = usd) => Math.max(f(sum(k) / 100).length, ...lines.map((l) => f(l[k]).length));
  const uw = Math.max(9, most('used') + 3), kw = Math.max(11, most('credits', neg) + 3), aw = Math.max(11, most('charged') + 3);
  const lead = (l) => [[`  ${pad(l.plain, ww)}`, null], [pad(l.own, nw), GREY]];
  /** @type {any[]} */
  const out = [''];
  if (!credited) {
    out.push(bold(`  ${pad('SERVICE', ww)}${pad('AWS NAME', nw)}${rpad('CHARGED', aw)}`),
      ...named.map((l) => segLine([...lead(l), [rpad(usd(l.charged), aw), null]])),
      segLine([[`  ${pad('total', ww + nw)}`, GREY], [rpad(usd(sum('charged') / 100), aw), BOLD]]));
    return { lines: out, notes: [] };
  }
  out.push(bold(`  ${pad('SERVICE', ww)}${pad('AWS NAME', nw)}${rpad('USED', uw)}${rpad('CREDITS', kw)}${rpad('CHARGED', aw)}`),
    ...named.map((l) => segLine([...lead(l), [rpad(usd(l.used), uw), WARN], [rpad(neg(l.credits), kw), null], [rpad(usd(l.charged), aw), null]])),
    segLine([[`  ${pad('total', ww + nw)}`, GREY], [rpad(usd(sum('used') / 100), uw), WARN], [rpad(neg(sum('credits') / 100), kw), BOLD], [rpad(usd(sum('charged') / 100), aw), BOLD]]));
  const [used, credits] = [usd(sum('used') / 100), usd(sum('credits') / 100)];
  const notes = [warnNote('▲ credits', sum('credits') >= sum('used')
    ? `Credits cover all ${used} of this month's use so far. It becomes a charge when they run out.`
    : `Credits covered ${credits} of ${used} of this month's use so far. The rest was charged.`)];
  const saved = mine.filter((e) => e.credit?.usd != null);
  notes.push(...(saved.length ? saved.map((e) => ({ tag: '◌ balance', sgr: GREY, text: [[`Credit left was ${usd(e.credit.usd)} on ${ymdText(e.credit.entered)}, ending ${ymdText(e.credit.ends)}.`, null]] }))
    : [{ tag: '◌ balance', sgr: GREY, text: [["Credit left is unknown: AWS doesn't report it. Add the balance and end date in desk-setup.", null]] }]));
  return { lines: out, notes };
}

// A Vercel line's name on its supplier screen: as on the shared line, but seats are counted.
const vercelLine = (l) => (l.kind === 'seats' ? (Math.round(l.quantity ?? 0) > 1 ? `${Math.round(l.quantity)} extra seats` : 'Extra seat') : vercelLabel(l));
const VERCEL_BUILDS_NOTE = "Vercel's build CPU minutes. Other use is everything else a project ran.";

// Vercel's part of a name's charge: the lines charged to it, in the order its teams were read (the
// plan and seats of a team it alone uses, then each project), then the total. Only a project's line
// splits into builds and other use. Every sum is taken in whole cents.
function vercelParts(cache, name) {
  const lines = Object.values(cache?.vercel?.teams ?? {}).flatMap((t) => t?.lines ?? []).filter((l) => l.name === name);
  if (!lines.length) return [];
  const c = (n) => Math.round((n ?? 0) * 100);
  const rows = lines.map((l) => ({ label: vercelLine(l), build: l.kind === 'project' ? c(l.build) : null, other: l.kind === 'project' ? c(l.other) : null, charged: c(l.charged) }));
  const [build, other, charged] = ['build', 'other', 'charged'].map((k) => rows.reduce((a, r) => a + (r[k] ?? 0), 0));
  const lw = Math.max(16, ...rows.map((r) => r.label.length + 2));
  const bw = Math.max(8, usd(build / 100).length + 2), ow = Math.max(12, usd(other / 100).length + 3), cw = Math.max(12, usd(charged / 100).length + 3);
  const cell = (v, w) => rpad(v == null ? '' : usd(v / 100), w);
  return ['', bold(`  ${pad('LINE', lw)}${rpad('BUILDS', bw)}${rpad('OTHER USE', ow)}${rpad('CHARGED', cw)}`),
    ...rows.map((r) => `  ${pad(r.label, lw)}${cell(r.build, bw)}${cell(r.other, ow)}${cell(r.charged, cw)}`),
    segLine([[`  ${pad('total', lw)}`, GREY], [cell(build, bw), BOLD], [cell(other, ow), BOLD], [cell(charged, cw), BOLD]])];
}

// One supplier's part of a name's charge this month: the line with what it charged, then for GitHub
// and Vercel what it was charged for, and for AWS each service. `bill` is the page `o` opens.
export function supplierPageParts(repos, name, supplier, { now = Date.now(), costs = readCosts(costsPath()), cache: raw = readCache(), width = null } = {}) {
  const mine = costs.entries.filter((e) => e.name === name && e.supplier === supplier);
  const bill = billingUrl(supplier, { team: mine[0]?.team });
  // The cache as costs.md has it now, as on the repo screen, so both count the same profiles.
  const cache = forCosts(raw, costs);
  const c = chargesByName({ cache, names: [name] });
  const unread = unreadSources({ cache, costs }).filter((u) => u.supplier === supplier && u.names.includes(name));
  if (!c) return { head: noFigureHead(unread, { ...costs, entries: mine }, cache, width), rows: [], foot: [], bill };
  const x = c.names.find((n) => n.name === name);
  const total = x.by[supplier] ?? null;
  const where = supplier === 'vercel' ? [...new Set(mine.map((e) => e.team).filter(Boolean))].map((t) => `team ${t}`)
    : supplier === 'aws' ? mine.map((e) => `account ${e.key}`) : [];
  const tag = supplierTag(x, supplier, now, { credits: supplier !== 'aws' });
  const charged = segLine([['charged ', GREY], [total == null ? '–' : usd(total), BOLD], [` by ${SUPPLIER_LABEL[supplier]} to ${name} in ${monthText(c.period)}`, GREY],
    ...(where.length ? [[` · ${where.join(', ')}`, GREY]] : []), ...(tag ? [['  ', null], tag] : [])]);
  const awsLines = supplier === 'aws' && total != null ? awsLinesOf(cache, name, c.period) : [];
  const aws = awsLines.length ? awsParts(awsLines, mine) : null;
  const body = total == null ? [] : supplier === 'github' ? githubParts(cache, name, c.period, total) : supplier === 'vercel' ? vercelParts(cache, name) : aws?.lines ?? [];
  const notes = [...(supplier === 'github' ? budgetNotes(costs, cache, c.period)
    : supplier === 'vercel' && body.length ? [{ tag: 'builds', sgr: GREY, text: [[VERCEL_BUILDS_NOTE, null]] }] : aws?.notes ?? []),
  ...unreadNameNotes(unread, { supplier: true, said: (_, s) => x.cantRead?.supplier === s })];
  return { head: [charged, ...body], rows: [], foot: notes.length ? ['', ...noteLines(notes, 14, width)] : [], bill };
}

// The screens' header note on tickets that need the user's answer.
const parkedBadge = (checkin) => (checkin ? 'Tickets that need your answer dated at the next check-in · c to undo'
  : 'Tickets that need your answer have no date · c: date them as if answered at the next check-in');

// ---- screens ---------------------------------------------------------------------------------

// The memory one worker takes at its heaviest: the profile writes it into the cap's reason
// (machine.mjs propose), else the rule the profile is sized by.
function workerGB() {
  const m = /(\d+(?:\.\d+)?) GB per worker/.exec(machineWhy('autopilot-concurrency') ?? '');
  return m ? Number(m[1]) : RULES.workerHeavyGB;
}

// Each pass gates on its own repo's §3b "Spawn gate", so the machine's is the highest of them; a repo
// with no row counts as the default, and so does a machine with no repos.
const gateGiB = (repos) => (repos.length ? Math.max(...repos.map((r) => spawnGate(repoConfigValue(r.slug, 'spawn-gate')).start)) : spawnGate(null).start);

// LAST PASS: who runs the batch while passes run on time, "● supervisor · 4m ago" or "● session ·
// 4m ago" in green, amber when a session runs a batch the repo sets to the supervisor; red at once
// when the batch was handed to a supervisor that is not loaded; stopped, how long since the last
// pass, yellow under a day and red beyond. Live but not moving, in amber: a session running passes
// beside the supervisor, or passes that held everything for NO_PROGRESS_MS. A batch only the test lock
// holds is throttled, not stuck, so a row whose stalled batches are all throttled reads as live, as
// the grey note on it does (quietNotes). Live with nothing left in the batch, in grey: "● idle since 06:08".
const LAST_W = 26;
// ALL DONE BY fits "passes stopped".
const QD_W = 14;
/** @returns {[text: string, sgr: string]} */
function lastPass(r, now) {
  const age = r.last == null ? null : now - r.last;
  if (supervisorOff(r)) return [`✕ supervisor off${age == null ? '' : ` · ${since(age)}`}`, FAIL];
  if (r.live && r.stall?.sessionToo) return ['▲ supervisor + session', WARN];
  const quiet = (r.batches ?? [r]).filter((b) => b.live && b.stall?.noProgress != null && !throttleOf(b));
  // Held on a usage limit with a known reset, a batch waits for it: paused, not stuck.
  const resets = (b) => b.q?.usage_hold?.resets_at ?? null;
  const stuck = quiet.filter((b) => resets(b) == null);
  // Held only by the person using this computer, it says so rather than "no progress".
  if (r.live && stuck.length) return [`▲ ${stuck.every(personHoldOf) ? 'person-use' : 'no progress'} ${since(Math.max(...stuck.map((b) => b.stall.noProgress)))}`, WARN];
  if (r.live && quiet.length) return [`● paused until ${when(Math.max(...quiet.map(resets)) * 1000, now)}`, GREY];
  if (r.live && r.stall?.idle) return [`● idle${r.stall.idle.since == null ? '' : ` since ${calendarDays(r.stall.idle.since, now) === 0 ? clock(r.stall.idle.since) : when(r.stall.idle.since, now)}`}`, GREY];
  if (r.live) return [`${handsOver(r) ? '▲' : '●'} ${r.run?.by ?? 'session'} · ${ago(age)}`, handsOver(r) ? WARN : STATE_SGR.running];
  if (r.last == null) return ['■ never', WARN];
  if (idleStopped(r) && !loopLost(r, now)) return [`■ idle · ${since(age)}`, GREY];
  if (loopLost(r, now)) return [`■ loop stopped · ${since(age)}`, age >= DAY ? FAIL : WARN];
  return [`■ stopped · ${since(age)}`, age >= DAY ? FAIL : WARN];
}

const allowedBy = (r) => Math.min(r.workers, r.cap);
const liveAllowed = (repos) => repos.filter((r) => r.live && r.q).reduce((a, r) => a + allowedBy(r), 0);

// How many more workers this machine could start: the smaller of the machine cap less the running
// workers, and the free memory above the spawn gate at `perWorker` GB each.
export function headroom({ running, cap, avail, gate, perWorker }) {
  const byMemory = Math.max(0, Math.floor((avail - gate) / perWorker));
  return cap == null ? byMemory : Math.max(0, Math.min(cap - running, byMemory));
}
// headroom's `room` under the memory ceiling as well (machineMemory's `mem`): how many of the heaviest
// repo's workers fit in the GB the running workers' weights leave, else, where only a lighter repo's
// fit, how many of the lightest's, `light` true.   -> { room, light }
export function weightedRoom(room, mem) {
  if (!mem) return { room, light: false };
  const heavy = Math.min(room, memoryRoom(mem.ceiling, mem.used, mem.heavy));
  if (heavy > 0 || mem.light === mem.heavy) return { room: heavy, light: false };
  return { room: Math.min(room, memoryRoom(mem.ceiling, mem.used, mem.light)), light: true };
}

// Ready tickets that only a worker or machine slot holds (startHold): they start as running workers finish.
const unslotted = (r) => (r.batches ? r.batches.reduce((a, b) => a + unslotted(b), 0)
  : r.rows.filter((x) => x.k === 'ready' && startHold(r, x.t)?.kind === 'slot').length);
// Ready tickets nothing holds, with a slot free, while passes run: they start at the next pass.
const nextPassReady = (r) => (r.batches ? r.batches.reduce((a, b) => a + nextPassReady(b), 0)
  : r.live ? r.rows.filter((x) => x.k === 'ready' && !startHold(r, x.t)).length : 0);
// When those tickets start, from the batches holding them only: "next pass at 04:55", "next pass of
// each batch, from 04:55" where those batches' passes differ, or "next pass" with none recorded.
const nextPassAt = (r) => {
  const at = [...new Set((r.batches ?? [r]).filter((b) => nextPassReady(b) > 0 && b.next != null).map((b) => b.next))];
  if (!at.length) return 'next pass';
  return at.length === 1 ? `next pass at ${clock(at[0])}` : `next pass of each batch, from ${clock(Math.min(...at))}`;
};

// Each screen is built as head lines, selectable rows and foot lines. The plain output joins them;
// the interactive screen draws the rows with a selection and opens a row's `open` view on Enter.
// A head or foot line is a string, or a line of coloured runs (segLine) printed as its plain text.
const textOf = (l) => (typeof l === 'string' ? l : l.line);
const joined = (s) => [...s.head, ...s.rows, ...s.foot].map(textOf).join('\n');

// Header segments are split by a grey bar.
const BAR = [' │ ', GREY];
// "◆ 3 tickets need you", bold magenta, or grey when none do, then "· 6 checks for a session" where any
// follow items a session can do wait (needsCount's follows and checking), which never count as needing
// the user. A follow item that needs a person is in the count.
// -> a list of runs
const needsYou = (you, checks = 0) => [you ? [`◆ ${you} ticket${you === 1 ? ' needs' : 's need'} you`, YOU_BOLD] : ['◆ nothing needs you', GREY],
  ...(checks ? [[' · ', GREY], [`${checks} check${checks === 1 ? '' : 's'} for a session`, STATE_SGR[AFTER]]] : [])];
const checksOf = (c) => (c.follows?.length ?? 0) + (c.checking?.length ?? 0);

// The overview's first line: how many tickets need the user, then each repo's share, most first;
// labels grey, figures bright. The count is followed by how long the oldest question has waited,
// from when it parked, else from when it was added.
// When the oldest question in `ok` (needsCount's for each, `c`) started waiting, or null with none.
const oldestNeed = (ok, c) => {
  const waited = ok.flatMap((r) => c.get(r).rows.filter((x) => x.k === 'needs').map((x) => timeOf(x.t.park?.since ?? x.t.added_at))).filter((t) => t != null);
  return waited.length ? Math.min(...waited) : null;
};
function needsLine(list, now, count = needsCount) {
  const ok = list.filter((r) => !r.error);
  const c = new Map(ok.map((r) => [r, count(r)])), n = (r) => c.get(r).shown;
  const you = ok.reduce((a, r) => a + n(r), 0);
  const per = ok.filter((r) => n(r)).sort((a, x) => n(x) - n(a))
    .flatMap((r, i) => [...(i ? [[' · ', GREY]] : []), [`${r.name} `, GREY], [String(n(r)), BOLD]]);
  const first = oldestNeed(ok, c);
  const oldest = first != null ? [['  oldest ', GREY], [since(Math.max(0, now - first)), null]] : [];
  const checks = ok.reduce((a, r) => a + checksOf(c.get(r)), 0);
  return segLine([...needsYou(you, checks), ...(you ? [...oldest, BAR, ...per] : [])]);
}

// The overview's second line: workers running, the machine cap, the GB their weights hold of the memory
// ceiling (machineMemory's `mem`, where there is one), the room left, free memory.
function machineLine(running, cap, room, avail, drivers = 0, mem = null) {
  const w = weightedRoom(room, mem);
  const fits = w.light && w.room > 0 ? [w.room === 1 ? 'a light worker' : `${w.room} light workers`, BOLD] : [`${w.room} more`, BOLD];
  return segLine([[`● ${running} worker${running === 1 ? '' : 's'} running`, running ? STATE_SGR.running : GREY],
    ...(drivers ? [[' · ', GREY], [`▸ ${drivers} merge driver${drivers === 1 ? '' : 's'} running`, STATE_SGR.merging]] : []), BAR,
    ...(cap == null ? [['no machine cap (/desk-setup writes a machine profile)', GREY]] : [['machine cap ', GREY], [String(cap), BOLD]]),
    ...(mem ? [[' · ', GREY], [`${mem.used} of ${mem.ceiling} GB`, mem.used >= mem.ceiling ? WARN : BOLD]] : []),
    [' · ', GREY], ['room for ', GREY], fits, ...(w.light && w.room > 0 ? [[` (${mem.light} GB)`, GREY]] : []),
    BAR, [`${avail.toFixed(1)} GiB`, BOLD], [' free', GREY]]);
}

// The Levers line, under the machine line: the levers' headline, its figures, then a link to the page
// (levers-refresh.mjs pageState's `p`). `link: 'levers'` marks it for a click to find; `href`, the
// page's URL where the link's words only open the page, makes it an OSC 8 hyperlink: its http URL
// under `origin` while serveLevers serves it (in VS Code, which opens a file:// link as source), none
// while `origin` is null (to be served, not yet listening), else its file URL. A terminal opens the
// page as it stands, where v may rebuild an old page first.
const LEVERS_ARROW = ' ↗';
const agoShort = (ms) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`; };
// What stops the page updating, in words: build.json's failure, else a page built with a broken line.
const leversFault = (p) => p.failed?.where ?? (p.view?.line?.state === 'broken' ? whereOf(p.view.line.error, p.view.repos) : null);
// With `personHeld` (a shown repo's passes run but the person using this computer holds them), a stale
// page says nothing of the supervisor: the passes show it running, and the repo's note says what holds it.
/** @param {any} p @param {number} now @param {number | null} [width] @param {{ personHeld?: boolean, origin?: string | null }} [opts] */
function leversLine(p, now, width = null, { personHeld: held = false, origin } = {}) {
  const link = (text) => [BAR, [`${text}${LEVERS_ARROW}`, UNDERLINE]];
  const fig = (label, n) => [[label, GREY], [String(n), BOLD]];
  const fault = leversFault(p);
  let segs;
  if (fault) segs = [["● Levers couldn't update", HUE.red], BAR, [fault, GREY], ...link(p.page ? 'Open the last good page' : 'Try again')];
  else if (!p.page) segs = [['○ Levers page not built yet', GREY], ...link('Build and open')];
  else if (p.stale) segs = [[`● Levers page built ${agoShort(Math.max(0, now - p.builtAt))} ago`, WARN], ...(held ? [] : [BAR, ['the supervisor may be stopped', GREY]]), ...link('Rebuild and open')];
  else {
    const l = p.view.line;
    const needs = l.needs_you ? [[' · ', GREY], [`${l.needs_you} need${l.needs_you === 1 ? 's' : ''} you`, YOU_BOLD]] : [];
    if (l.state === 'today') {
      const byLever = new Map();
      for (const x of l.pinned ?? []) byLever.set(x.lever, [...(byLever.get(x.lever) ?? []), x.repo]);
      segs = [['○ Levers not running yet', GREY], BAR, ...fig('repos on auto ', `${l.on_auto} of ${l.repos}`),
        ...[...byLever].flatMap(([lever, repos]) => [[' · ', GREY], [`${lever} pinned in `, GREY], [repos.join(', '), BOLD]]), ...needs];
    } else if (l.state === 'early') {
      segs = [['○ Levers too early to say', GREY], BAR, ...fig('testing ', l.testing),
        ...(l.smaller_arm ? [[' · ', GREY], ...fig('smaller arm ', `${l.smaller_arm.n} of ${l.smaller_arm.min}`), [' tickets', GREY]] : []), ...needs];
    } else {
      const pct = l.cheaper_pct;
      const head = pct == null ? ['○ Levers no cost figure yet', GREY]
        : pct >= 0 ? [`▼ Levers ${pct.toFixed(1)}% cheaper per ticket`, STATE_SGR.running] : [`▲ Levers ${(-pct).toFixed(1)}% dearer per ticket`, WARN];
      segs = [head, BAR, ...fig('kept ', l.kept), [' · ', GREY], ...fig('testing ', l.testing), ...needs];
    }
    // The week's cloud sessions whose usage was never collected (levers-view.mjs cloudCapture).
    const cc = p.view.panels?.data_quality?.cloud_capture;
    if (cc?.sessions) segs.push([' · ', GREY], ...fig('cloud usage missing ', `${Math.round(100 * cc.missing / cc.sessions)}%`), [` of ${cc.sessions} this week`, GREY]);
    segs.push(...link('Open Levers'));
  }
  // Only "Open Levers" and "Open the last good page" promise no build.
  const opens = p.page && origin !== null && (fault || !p.stale);
  return { ...segLine(fitRuns(segs, width)), link: 'levers', ...(opens ? { href: origin ? leversUrl(origin) : pathToFileURL(p.page).href } : {}) };
}
// The Levers line as plain text, less its arrow.
/** @type {(p: any, now: number, opts?: { personHeld?: boolean }) => string} */
const leversText = (p, now, opts) => leversLine(p, now, null, opts).line.replace(new RegExp(`${LEVERS_ARROW}$`), '');

// What opening the page says, once any rebuild has ended: `p` as it is now, `before` the page's build
// time before the rebuild (undefined when none ran). Opens the page where there is one, at its http URL
// under `origin` while serveLevers serves it, else its file.
function openLeversPage(p, opener, before, origin = null) {
  const fault = leversFault(p);
  if (fault && !p.page) {
    const line = p.failed?.error?.line ?? p.view?.line?.error?.line;
    return `Couldn't build Levers: ${fault}. There's no earlier page to open. Fix that${line ? ' line' : ''}, then press v again.`;
  }
  if (!p.page) return "Levers isn't built yet: another build is still running. Press v again in a moment.";
  const at = origin ? leversUrl(origin) : p.page;
  try { opener(at); } catch (e) { return couldNotOpen(at, e); }
  if (fault) return `Couldn't update Levers: ${fault}. Opened the last good page, built ${hhmm(p.builtAt)}.`;
  return `Opened Levers in your browser. Built ${before !== undefined && p.builtAt !== before ? 'just now' : hhmm(p.builtAt)}.`;
}
// Whether opening the page rebuilds it first: none yet, old (pageState), or its last build failed.
const leversDue = (p) => !p.page || p.old || !!leversFault(p);

// The usage reading every header shows: the newest of both windows on the line's login (this computer's
// Claude default with a subscriptions file, else lineLogin), how many workers run in every repo here,
// and which of the `shown` repos weekly pace holds new workers in (usage-pace.mjs, each repo by its own
// §3b row, so a repo set to off is never held). A pass paces on its own login's worker logs and probe
// output, so the hold is judged on lineLogin's 7-day figure, whichever login the line names: the one
// shown when the pass runs on desk-q's login. Weekly pacing per login is not built yet. `logins` is
// loginsNow's.
const NO_READING = { five_hour: null, seven_day: null, at: null, none: [] };
/** @param {RowRef[]} repos @param {number} now @param {RowRef[]} [shown] */
export function usageOf(repos, now, shown = repos) {
  const logins = loginsNow(repos, now);
  const login = lineLogin();
  const own = heldFile(['usage reading', usageDir(), login?.configDir ?? null], () => readUsage({ dirs: stateDirs({ self: usageDir() }), login, now }));
  const reading = logins?.claude ? logins.claude.reading ?? NO_READING : own;
  const pace = (r) => usagePace({ setting: pacingSetting(repoConfigValue(r.slug, 'usage-pacing')), usage: own.seven_day, now });
  const heldBy = shown.filter((r) => r.q && !r.error && ((p) => p.hold && !p.bad)(pace(r))).map((r) => r.name);
  return { reading, running: machineRunning(repos), held: heldBy.length > 0, heldBy, logins };
}

// Each tool's default, once a subscriptions file exists; null with none, or one that cannot be read,
// and the usage line is then the one it always was. Work runs on the Claude default unless its repo is
// pinned, and every codex call on the Codex default (codex-login.mjs), so neither is chosen by room.
//   -> { claude: side | null, codex: side | null } | null, the Codex side only while the file lists a Codex login
// A side is { login, name, reading }. Claude's adds `n`, its subscriptions here; `pinned`, how many
// configured repos run elsewhere; `bySlug`, each configured repo's repoSubscription; `follows(slug)`,
// whether a repo runs on the default; and `limit`, the default's limit while it holds (limitOf).
// One draw asks twice, for the line and for Home, so the last answer is kept for its repos and time.
let lastLogins = null;
export function loginsNow(repos, now) {
  if (lastLogins?.repos === repos && lastLogins.now === now) return lastLogins.v;
  let subs;
  try { subs = readSubscriptions(subscriptionsPath()); } catch { subs = null; }
  const v = !subs?.exists ? null
    : { claude: claudeSide(repos, now, subs), codex: subs.logins.some((l) => l.tool === 'codex' && l.source === 'file') ? codexSide(now, subs) : null };
  lastLogins = { repos, now, v };
  return v;
}
// A row naming the default's own email runs on the default, so it is not pinned elsewhere.
// `fallbackAt` is switchShares' figures while Claude has a fallback login, carried on the default's
// line; `others` is othersOn's, a line each under it.
function claudeSide(repos, now, subs) {
  const uses = loginUses(subs);
  const { defaults: { claude: login }, fallback, bySlug } = uses;
  if (!login) return null;
  const reading = readUsage({ dirs: stateDirs({ self: usageDir() }), login, now });
  const on = (s) => onDefault(s, login);
  const follows = followsDefault(uses);
  return { login, name: loginLabel(login), reading, n: claudeLogins().length, pinned: [...bySlug.values()].filter((s) => !on(s)).length, bySlug,
    follows, fallbackAt: fallback ? switchShares(repos, follows) : [],
    limit: limitOf({ out: accountHoldOut(repos, login, now), reading }, now), others: othersOn(repos, now, login, uses) };
}
// The repo rows of loginUses' `uses` pinned to Claude login `l`.
const pinnedTo = (uses, l) => uses.pinned.filter((s) => s.login.dir === l.dir);
// The Claude logins other than the default `def` that home shows a line for: the configured fallback,
// only while a pass here has switched new work to it (its queue's login_fallback names it, the call
// fallback-login.mjs made, and the switch still stands: call-login.mjs switchOn), and, with the machine
// profile's home-pinned-login-lines on, each login a repo is pinned to. Off, a pinned login gets no
// line: the default's line counts those repos, and the Usage tab lists every login. Each is a side
// { login, name, reading, pinned, fallback }, `pinned` how many repos are pinned to it; the most first.
function othersOn(repos, now, def, uses) {
  const fb = uses.fallback;
  const switched = !!fb && fb.dir !== def.dir && withOthers(repos).some((r) => switchOn((r.batches ?? [r]).map((b) => b.q), fb, now));
  const pinned = homePinnedLinesOn(machineValue(HOME_PINNED_LINES_KEY)) ? uses.pinned.map((s) => s.login) : [];
  const logins = new Map([...pinned, ...(switched ? [fb] : [])].filter((l) => l.dir !== def.dir).map((l) => [l.dir, l]));
  const dirs = stateDirs({ self: usageDir() });
  return [...logins.values()].map((l) => ({ login: l, name: loginLabel(l), reading: readUsage({ dirs, login: l, now }), pinned: pinnedTo(uses, l).length, fallback: switched && l.dir === fb.dir }))
    .sort((a, b) => b.pinned - a.pinned || a.name.localeCompare(b.name));
}
// Config §3b "Switch to the fallback login at %" of the repos following the default (`follows`), each
// figure once, lowest first; [] with no such repo.
function switchShares(repos, follows) {
  const at = (slug) => { try { return fallbackAt(repoConfigValue(slug, 'fallback-at')).pct; } catch { return FALLBACK_AT_DEFAULT; } };
  return [...new Set([...new Set(repos.map((r) => r.slug))].filter(follows).map(at))].sort((a, b) => a - b);
}
const fallbackAtText = (ats) => `fallback at ${ats.join('/')}%`;
function codexSide(now, subs) {
  const login = toolDefault(subs, 'codex');
  return { login, name: loginLabel(login), reading: codexReading(login, now).claude };
}

// The usage line: a bar for the 5-hour and the 7-day window, each with its reset time; green under
// 60%, amber to 84% or for a 7-day window while weekly pace holds new workers, red from 85%. A window
// whose reset has passed reads 0% without a call. A window the subscription in use does not have is
// left out. With no worker running, a reading over
// PROBE_EVERY_MS old carries its time. On screen the bars are solid, the unused part in TRACK; in plain
// text and under NO_COLOR it is ·.
const USAGE_BAR = 10;
// The unused part of a bar, a graphic rather than text: 256-colour 239, or 250 on a light theme.
const TRACK = LIGHT ? '38;5;250' : '38;5;239';
export const PACE_NOTE = '▲ ahead of pace: no new workers until it slows';
// The note names the repos it holds: "▲ pranicuk ahead of pace: …".
const paceNote = (heldBy) => (heldBy?.length ? PACE_NOTE.replace('▲ ', `▲ ${heldBy.join(', ')} `) : PACE_NOTE);
const usageSgr = (pct, held) => (pct >= 85 ? FAIL : pct >= 60 || held ? WARN : GOOD);
// Today a time, the next 6 days "Tue 06:00", 7 days or more (a monthly window's) "23 Dec".
function resetText(t, now) {
  const days = calendarDays(t, now);
  if (days === 0) return clock(t);
  return days < 7 ? `${new Date(t).toLocaleDateString('en-GB', { weekday: 'short' })} ${clock(t)}` : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
// A window's bar and its use: the used part in `sgr`, the rest as the track, then the percentage.
function barRun(pct, sgr, solid) {
  const used = Math.min(USAGE_BAR, Math.round((pct * USAGE_BAR) / 100));
  return [['█'.repeat(used), sgr], [(solid ? '█' : '·').repeat(USAGE_BAR - used), solid ? TRACK : GREY], [` ${pct}%`, sgr]];
}
function windowSegs(k, w, now, held, solid) {
  const label = WINDOW_LABELS[k];
  if (!w) return [[`${label} no reading`, GREY]];
  const t = w.resetsAt * 1000, { reset, pct } = windowUse(w, now);
  return [[`${label} `, GREY], ...barRun(pct, usageSgr(pct, held && !reset), solid),
    [reset ? ` · reset ${clock(t)}` : ` ${resetText(t, now)}`, null]];
}
// A reading's bars, the 5-hour then the 7-day, leaving out a window its plan lacks; the 7-day one amber
// while `held`.
const barSegs = (r, held, now, solid) => [['five_hour', false], ['seven_day', held]].filter(([k]) => !r.none?.includes(k))
  .flatMap(([k, h], i) => [...(i ? [[' · ', GREY]] : []), ...windowSegs(k, r[k], now, h, solid)]);
// What ends a usage line: an old reading's time while no worker runs, then weekly pace's hold.
const tailSegs = (r, { running, held, heldBy }, now) => [
  ...(running === 0 && r?.at != null && now - r.at > PROBE_EVERY_MS ? [[`  as of ${clock(r.at)}`, GREY]] : []),
  ...(held ? [[`  ${paceNote(heldBy)}`, WARN]] : [])];
export function usageLine({ reading, running, held, heldBy }, { now, solid = false }) {
  if (reading.at == null) return segLine([['Claude usage  no reading yet', GREY]]);
  const segs = [['Claude usage  ', GREY], ...barSegs(reading, held, now, solid), ...tailSegs(reading, { running, held, heldBy }, now)];
  return segLine(segs.filter(([s]) => s));
}

// The usage lines: with no subscriptions file, the usage line alone. With one, a line per tool naming
// its default (loginsNow), its bars as the usage line's, then "│ default", the Claude line adding how
// many repos are pinned elsewhere. The Codex line has no "as of" or pace note: its reading changes only
// when Codex is used, which logs anew. The names take the longest one's width, so the two lines' bars
// line up. Weekly pace is judged on desk-q's own login (usageOf), which need not be the one named, so a
// hold is the note alone. Of the other Claude logins, only the fallback while it takes the default's new
// work, and with home-pinned-login-lines on a login a repo is pinned to (claudeSide's `others`), has a
// line, under the default's, saying why it is shown; the Usage tab (view 6) lists every login.
const repoCount = (n) => `${n} repo${n === 1 ? '' : 's'} pinned`;
function loginLine(tool, s, { now, solid = false, nameW = 0 }, { held = false, heldBy = [], running = null } = {}, why = null) {
  const r = s.reading;
  const segs = [[pad(tool, 8), GREY], [`${s.name.padEnd(nameW)}  `, null]];
  if (r?.at == null) segs.push(['no reading yet', GREY]);
  else segs.push(...barSegs(r, false, now, solid));
  segs.push([`  │ ${why ?? `default${s.pinned ? ` · ${repoCount(s.pinned)}` : ''}${s.fallbackAt?.length ? ` · ${fallbackAtText(s.fallbackAt)}` : ''}`}`, GREY]);
  segs.push(...tailSegs(r, { running, held, heldBy }, now));
  return segLine(segs.filter(([x]) => x));
}
// Why another Claude login has a line: the fallback, that new work runs on it, and how many repos are pinned to it.
const otherWhy = (s) => [...(s.fallback ? ['fallback'] : []), 'new work runs here', ...(s.pinned ? [repoCount(s.pinned)] : [])].join(' · ');
export function usageLines(u, opts) {
  const l = u.logins;
  const others = l?.claude?.others ?? [];
  const o = { ...opts, nameW: Math.max(0, ...[l?.claude, l?.codex, ...others].map((s) => s?.name.length ?? 0)) };
  return [l?.claude ? loginLine('Claude', l.claude, o, u) : usageLine(u, opts),
    ...others.map((s) => loginLine('', s, o, { running: u.running }, otherWhy(s))),
    ...(l?.codex ? [loginLine('Codex', l.codex, o)] : [])];
}

// The Claude default at its limit `l` ({ type, at }, from limitOf): which limit, until when, and that its
// workers start again then: the name bold, its time in the text colour, the rest grey.
const defaultLimitSegs = (name, l, now) => [[name, BOLD], [`, the default, is at its ${limitWord(l.type) ? `${limitWord(l.type)} ` : ''}limit`, GREY],
  ...(l.at != null ? [[' until ', GREY], [resetText(l.at * 1000, now), null], ['. Its workers start again then.', GREY]] : [['. Its workers start again once it lifts.', GREY]])];
// Home's note while the Claude default is at its limit, which holds every repo not pinned elsewhere:
// the same words, in the text colour as every note's are, then the key that switches subscription.
const defaultOutNote = (s, now) => ({ tag: '▲ usage', sgr: WARN, text: [...defaultLimitSegs(s.name, s.limit, now).map(([t]) => [t, null]), [' Press 6 to switch subscription and lift it sooner.', BOLD]] });

// ---- Usage -------------------------------------------------------------------------------------
// View 6: every subscription on this computer in one table, numbered as `desk-env subscription list`
// numbers them: each Claude and Codex login and each OpenCode Go subscription, with its plan, its model,
// its coding and reviews role, its 5-hour, 7-day and monthly use and the workers on it. A Claude login's
// plan and email are what its .claude.json records; a Codex login's are its auth.json id_token's, never
// the plan its session log names, and with no email its name is its label. Sign-in is
// the account check's (`desk-env logins check`), which the screen runs in the background: `checked` maps
// `<tool> <folder>` to each login it lists, and a found folder it leaves out is signed out. Until a check
// has run, every login reads as signed in.
// Every column is left-aligned. Under its full width (125 columns) MODEL narrows first, then
// SUBSCRIPTION; a row still too wide is cut with … as it is drawn, so none wraps.
const U_NO = 3, U_NAME = 25, U_PLAN = 14, U_MODEL = 15, U_ROLE = 10, U_5H = 12, U_7D = 15, U_MONTH = 12, U_WORKERS = 7;
const U_NAME_MIN = 14, U_MODEL_MIN = 9;
const U_WINDOWS = U_5H + U_7D + U_MONTH + U_WORKERS;
// SUBSCRIPTION's and MODEL's widths at `width` columns (null: in full).   -> { name, model }
function usageCols(width) {
  const full = 2 + U_NO + U_NAME + U_PLAN + U_MODEL + 2 * U_ROLE + U_WINDOWS;
  const over = width == null ? 0 : Math.max(0, full - width);
  const model = U_MODEL - Math.min(over, U_MODEL - U_MODEL_MIN);
  return { model, name: U_NAME - Math.min(over - (U_MODEL - model), U_NAME - U_NAME_MIN) };
}
// A reading's long window: the monthly one where it carries that in place of the seven-day one.
const longWindow = (r) => (r?.monthly != null && r?.seven_day == null ? 'monthly' : 'seven_day');
// A WORKERS cell split as the repo header splits it: the workers here, then "· ☁ n" for the cloud
// sessions on it, where any run.
const workersCell = (w) => (w == null ? ['—', GREY] : !w.cloud ? [String(w.local), w.local ? null : GREY] : [`${w.local} · ☁ ${w.cloud}`, null]);
// A login's account: a Claude login's .claude.json (the default's ~/.claude.json is large) or a Codex
// login's auth.json id_token payload, each read again only when the file changes.
const accounts = new Map();
function accountOf(l) {
  if (l.tool === GO) return { email: l.account ?? null, plan: l.plan ?? null };
  const codex = l.tool === 'codex';
  const path = codex ? codexAuthPath(l) : claudeJsonPath(l);
  let m = null;
  try { m = statSync(path).mtimeMs; } catch { /* no file: nothing recorded */ }
  const had = accounts.get(path);
  if (had && had.m === m) return had.a;
  const a = m == null ? { email: null, plan: null } : codex ? codexAccount(l) : claudeAccount(l);
  accounts.set(path, { m, a });
  return a;
}
// What the view calls a login: a Claude login's pinned account, else the email its folder records, else
// a Codex login's label where it was given one, else its name.
const loginLabel = (l) => (l.tool === GO ? l.account ?? l.name : (l.tool === 'claude' ? l.account : null) ?? accountOf(l).email ?? (l.tool === 'codex' ? loginLabelOf(l) : null) ?? l.name);
// What a repo's subscription row is called: the login it names, else the email it names; null with no row.
const subLabel = (s) => (s ? (s.login ? loginLabel(s.login) : s.email) : null);
const checkKey =(tool, configDir) => `${tool} ${configDir ?? defaultLogin(tool).dir}`;

// What each login is used for: each tool's default, as `logins list` shows it, and every configured
// repo's subscription (desk-env repoSubscriptions), a repo whose row names an email being pinned to the
// login signed in to it. -> { defaults: { claude, codex }: login, fallback: Claude's fallback login or null, pinned: [{ slug, login }],
// following: [slug], bySlug: Map(slug -> its repoSubscription) }, `following` the repos on the Claude
// default; no pins and an empty `bySlug` when the rows cannot be read.
function loginUses(subs = readSubscriptions(subscriptionsPath())) {
  const moved = migrateLogins(subs.logins);
  let subsOf = [];
  try { subsOf = repoSubscriptions({ repoSubscription }, subs); } catch { /* no repo rows: nothing pinned */ }
  return { defaults: { claude: defaultOf(moved, 'claude'), codex: defaultOf(moved, 'codex') }, fallback: fallbackOf(moved),
    pinned: subsOf.filter((s) => s.source === 'row' && s.login), following: subsOf.filter((s) => s.source === 'default').map((s) => s.slug),
    bySlug: new Map(subsOf.map((s) => [s.slug, s])) };
}
// Whether repo subscription `s` runs on Claude default `login`: a `default` row, or one naming its email.
const onDefault = (s, login) => s.source === 'default' || (!!login && s.login?.dir === login.dir);
// loginUses' `uses` -> (slug) => whether that repo's work runs on the Claude default, a repo with no row too.
export const followsDefault = ({ defaults: { claude }, bySlug }) => (slug) => !bySlug.has(slug) || onDefault(bySlug.get(slug), claude);
// A batch here holding its work on login `l` at a usage limit (call-login.mjs holdOn, the hold the pass
// and the decider wait on) as a limit `out`: { at, type }, `at` null with no reset time; null with none.
// A hold naming no login is on the pass's own, which desk-q shares.
const holdOut = (repos, l, now) => ((h) => (h ? { at: h.resets_at ?? null, type: h.type } : null))(
  holdOn(withOthers(repos).flatMap((r) => (r.batches ?? [r]).map((b) => b.q)), l, loginOf(process.env.CLAUDE_CONFIG_DIR), now));
// A configured repo's name as desk-q shows it: its queue's name, else its slug's repo part.
const repoName = (repos, slug) => repos.find((r) => r.slug === slug)?.name ?? shortName(String(slug));

// A login row's account (logins.mjs loginAccount, from accountOf's cached read).
const rowAccount = (x) => loginAccount(x.login, accountOf(x.login).email);
// Claude rows' holds reported under their account: two logins signed in to one account share its
// limits, so a hold on either is the account's, and a row with no hold of its own takes the first
// among its account's logins. `unshown` are rows of logins the view has none for, whose holds still
// count for their account.  -> `rows`, `out` filled
function holdsByAccount(rows, unshown = []) {
  for (const g of groupByAccount([...rows, ...unshown], rowAccount)) {
    const held = g.items.find((x) => x.out);
    if (held) for (const x of g.items) x.out ??= held.out;
  }
  return rows;
}
// ~/.claude as an unshown row for holdsByAccount, where Claude logins `listed` leave it out (claudeLogins
// does with accounts pinned): a hold the pass records with no login_dir is on the login it runs on, by
// default ~/.claude, and holds each worker login signed in to that account.  -> [{ login, out }]
const unlistedDefault = (repos, listed, now) => {
  const d = defaultLogin('claude');
  return listed.some((l) => l.dir === d.dir) ? [] : [{ login: d, out: holdOut(repos, d, now) }];
};
// Claude login `l`'s hold as holdsByAccount reads it: its own, else one on a login on its account.
const accountHoldOut = (repos, l, now) => {
  const others = claudeLogins().filter((o) => o.dir !== l.dir);
  return holdsByAccount([l, ...others].map((o) => ({ login: o, out: holdOut(repos, o, now) })), unlistedDefault(repos, [l, ...others], now))[0].out;
};

// Each tool's logins as the view's rows: { tool, login, plan, reading, out, workers, check, use }. `out` is
// { at, type } while the login is at its limit (a batch here holds on it, or its Codex reading is at
// one); `workers` is null for Codex, whose calls desk does not count per login; `check` is the account
// check's entry, null with none; `use` is { def, pinned: [repo name] }, `def` the tool's default login.
// A Claude row's `multi` is true while the file pins accounts: a found folder the check left out is then
// not set up, never just signed out. `keep` names the folders desk-q's add flow is waiting on a sign-in
// for, listed though they hold none yet (logins.mjs notALogin).
function usageTable(repos, now, checked = null, keep = []) {
  const dirs = stateDirs({ self: usageDir() });
  const multi = pinnedFile();
  const missing = (l) => (l.source !== 'found' ? null : multi && l.tool === 'claude' ? { state: 'not set up', why: 'signed out' } : { state: 'signed out' });
  const checkOf = (l) => (!checked ? null : checked.get(checkKey(l.tool, l.configDir)) ?? missing(l));
  let uses = { defaults: { claude: null, codex: null }, fallback: null, pinned: [], following: [], bySlug: new Map() };
  try { uses = loginUses(); } catch { /* an unreadable file: every login unused */ }
  const useOf = (l) => ({ def: uses.defaults[l.tool] ?? null, isDefault: uses.defaults[l.tool]?.dir === l.dir, isFallback: l.tool === 'claude' && uses.fallback?.dir === l.dir,
    pinned: l.tool === 'claude' ? pinnedTo(uses, l).map((s) => repoName(repos, s.slug)) : [] });
  // With accounts pinned every account has a row, its folder there or not: a pinned account whose folder
  // is gone shows as not signed in, whatever the account check says or before it answers, with the command
  // that signs it in (and makes the folder).
  const listed = claudeLogins(process.env, { keep });
  const gone = multi ? readSubscriptions(subscriptionsPath()).logins.filter((l) => l.tool === 'claude' && l.account && !listed.some((o) => o.dir === l.dir)) : [];
  const claude = [...listed, ...gone].map((l) => ({ tool: 'claude', login: l, plan: accountOf(l).plan, reading: readUsage({ dirs, login: l, now }), out: holdOut(repos, l, now),
    workers: runningOn(repos, l, { split: true }), check: gone.includes(l) ? { state: 'signed out' } : checkOf(l), use: useOf(l), multi, limit: null }));
  const codex = codexLogins({ keep }).map((l) => codexReading(l, now)).map((x) => ({ tool: 'codex', login: x.login, plan: accountOf(x.login).plan, reading: x.claude,
    out: x.until != null ? { at: x.until, type: x.reading.five_hour?.limited ? 'five_hour' : 'seven_day' } : null,
    workers: null, check: checkOf(x.login), use: useOf(x.login) }));
  // One login of a tool is its default, whatever the file says.
  for (const list of [claude, codex]) if (list.length === 1) list[0].use = { ...list[0].use, def: list[0].login, isDefault: true };
  holdsByAccount(claude, unlistedDefault(repos, claude.map((x) => x.login), now));
  for (const x of claude) x.limit = limitOf(x, now);
  const follows = followsDefault(uses);
  const fallbackAt = uses.fallback ? switchShares(repos, follows) : [];
  // A switch at the share skips a fallback with a first-run prompt still to answer in a following repo's
  // checkout, as the pass does (pass.mjs fallbackUsable).
  let fallbackUntrusted = false;
  if (fallbackAt[0] < 100) try { fallbackUntrusted = untrustedRepos(uses.fallback, repoCheckouts().filter((r) => follows(r.slug))).length > 0; } catch { /* unreadable: as trusted */ }
  const all = numberRows(repos, claude, codex, now);
  let roles = [];
  try { const s = listedSubs(); if (s) roles = subscriptionRoles(s, [...new Set(repos.map((r) => r.slug).filter(Boolean))]).repos; } catch { /* unreadable pins: none */ }
  return { claude, codex, all, fallbackAt, fallbackUntrusted, following: uses.following.map((slug) => repoName(repos, slug)), repos: repoUses(repos, uses.bySlug, roles, all) };
}

// The subscriptions as `desk-env subscription list` reads them, the bench's OpenCode Go key included, or
// null when the file cannot be read.
function listedSubs() {
  try { return readSubs(Logins); } catch { return null; }
}
// Whether the file still gives row `sub` (loginRow's) its number, so a write by that number reaches it.
export function stillNumbered(sub) {
  const subs = listedSubs();
  return !!subs && numbered(subs).some((s) => s.n === sub.n && s.tool === sub.tool && s.dir === sub.login.dir);
}
// The number the file gives the `tool` login in folder `dir`, or null where it does not list it.
export function numberOf(tool, dir) {
  const subs = listedSubs();
  return (subs && numbered(subs).find((s) => s.tool === tool && s.dir === dir)?.n) ?? null;
}
// The number the next subscription added gets, or null when the file cannot be read.
export function nextNumber() {
  const subs = listedSubs();
  return subs ? numbered(subs).length + 1 : null;
}
// Why `name` can't name a new OpenCode Go subscription, or null: logins.mjs goNameWhy, as a sentence.
export function goNameRefusal(name) {
  const why = Logins.goNameWhy(listedSubs() ?? {}, name);
  return why ? `${why[0].toUpperCase()}${why.slice(1)}. Choose another name.` : null;
}
// The newest key check of each OpenCode Go subscription, by its key file (go-usage.mjs checkGoKey), which
// desk-q fills as it checks: an accepted key's check carries OpenCode's own windows, which its row shows.
export const goChecks = new Map();
// Each OpenCode Go subscription's key checked again with `check` (go-usage.mjs checkGoKey), one at a time,
// into goChecks: a check that failed keeps the last answer OpenCode gave, rather than blanking the row.
//   -> Map(key file -> this round's check)
export async function checkGoKeys(subs, check) {
  const now = new Map();
  for (const s of subs) {
    const c = await Promise.resolve().then(() => check(s)).catch((e) => ({ state: 'error', why: describeCrash(e) }));
    now.set(s.dir, c);
    if (c.state !== 'error' || !goChecks.has(s.dir)) goChecks.set(s.dir, c);
  }
  return now;
}
// Every row of the one table, in `desk-env subscription list`'s order: each Claude and Codex row given its
// number `n` (null for a found folder the file does not list, which goes last), each OpenCode Go
// subscription as a row of its own with its reading (go-usage.mjs), and each row's `pins`, the repos
// whose coding or reviews a Repos table row pins to it. A Claude row's coding pins are its `use.pinned`,
// which read each repo's Subscription row as well. Each row's `codes` and `reviews` say whether it is that
// role's default as logins.mjs roleDefault decides (an OpenCode Go row marked default codes ahead of the
// Claude default); a row the file does not number is one only while no numbered row is.   -> rows, by number
function numberRows(repos, claude, codex, now) {
  const subs = listedSubs();
  const list = subs ? numbered(subs) : [];
  let roles = { repos: [], rows: null };
  try { if (subs) roles = subscriptionRoles(subs, [...new Set(repos.map((r) => r.slug).filter(Boolean))]); } catch { /* unreadable pins: none */ }
  const pinnedTo = (n, role) => (n == null ? [] : roles.repos.filter((r) => r[role].pinned && r[role].sub?.n === n).map((r) => repoName(repos, r.slug)));
  let readings = [];
  const goSubs = list.filter((s) => s.tool === GO);
  const checks = Object.fromEntries(goSubs.filter((s) => goChecks.has(s.dir)).map((s) => [s.name, goChecks.get(s.dir)]));
  if (goSubs.length) try { readings = goUsageBySubscription({ subs: goSubs, checks, now }); } catch { /* an unreadable ledger: no data */ }
  const readingOf = (s) => readings.find((g) => g.login.dir === s.dir)?.reading ?? null;
  // Its plan is its row's, else the plan table's that its reading names (go-usage.mjs goReading).
  const go = goSubs.map((s) => ({ tool: GO, login: s, plan: s.plan ?? readingOf(s)?.plan ?? null, model: s.model ?? null, reading: readingOf(s),
    out: null, workers: runningOn(repos, s, { split: true, sub: { tool: GO, dir: s.dir } }), check: null, use: { def: null, isDefault: false, isFallback: false, pinned: [] } }));
  for (const x of go) x.limit = goLimit(x, now);
  const nOf = (x) => list.find((s) => s.tool === x.tool && s.dir === x.login.dir)?.n ?? null;
  const toolOf = { coding: 'claude', reviews: 'codex' };
  const isDef = (x, role) => (roles.rows && x.n != null ? roles.rows.find((r) => r.n === x.n)?.[role] === 'default'
    : x.tool === toolOf[role] && !!x.use?.isDefault && !roles.rows?.some((r) => r[role] === 'default'));
  const all = [...claude, ...codex, ...go].map((x) => {
    x.n = nOf(x);
    x.pins = { coding: x.tool === 'claude' ? x.use?.pinned ?? [] : pinnedTo(x.n, 'coding'), reviews: pinnedTo(x.n, 'reviews') };
    return x;
  });
  for (const x of all) { x.codes = isDef(x, 'coding'); x.reviews = isDef(x, 'reviews'); }
  return all.sort((a, b) => (a.n ?? 1e9) - (b.n ?? 1e9));
}

// A Claude subscription's limit while it holds: a batch's usage hold on it, else a window its newest
// reading has full before that window resets, the one lifting last where both are.
//   -> { type, at } (`at` epoch seconds, or null with no reset time) | null
function limitOf(x, now) {
  if (x.out) return x.out;
  const f = fullWindow(x.reading, now);
  return f ? { type: f.type, at: f.resetsAt } : null;
}
// While a repo's new work runs on the fallback (fallback-login.mjs), the pass keeps the default's limit in
// the queue's login_fallback rather than usage_hold. One still holding, a limit and not pacing, its reset
// not passed, is the default login's limit as { at, type }, as the pass reads it until a probe finds it
// lifted; null for any other login, or with none. A switch at the share (`share`, fallback-login.mjs
// fallbackCall), its window past the switch but short of its limit, is no limit either: the default
// still has room. Only a record naming the current fallback counts: one
// left for a login that is no longer the fallback (an idle batch's, which no pass has rewritten) holds
// nothing.
function fallbackOut(repos, l, now) {
  let uses = null;
  try { uses = loginUses(); } catch { return null; }
  const def = uses.defaults.claude;
  const fb = uses.fallback;
  if (!def || !fb || def.dir !== l.dir) return null;
  for (const q of withOthers(repos).flatMap((r) => (r.batches ?? [r]).map((b) => b.q))) {
    const f = liveSwitch(q?.login_fallback, fb.name, now);
    if (f?.type && f.type !== 'pace' && !f.share) return { at: f.resets_at ?? null, type: f.type };
  }
  return null;
}
// A queue's login_fallback while it is a switch to fallback login `name` whose limit has not lifted, or null.
const liveSwitch = (f, name, now) => (f?.login && f.login === name && (f.resets_at == null || now < f.resets_at * 1000) ? f : null);
// The switch to fallback login `name` that new local work of a repo's batches starts on, as a batch's
// last pass recorded it (pass.mjs FALLBACK, the queue's login_fallback: set only once it moved there,
// cleared once the default has room or the fallback cannot take the work), while the limit it was for has
// not lifted: that record ({ login, type, resets_at, … }), or null. Each batch's record is matched to
// `name` before one is taken, so a sibling batch's record for a retired fallback hides no current switch.
// Cloud sessions never move (pass.mjs repoLogin).
function onFallback(repos, slug, now, name) {
  for (const r of withOthers(repos).filter((x) => x.slug === slug)) {
    for (const b of r.batches ?? [r]) {
      const f = liveSwitch(b.q?.login_fallback, name, now);
      if (f) return f;
    }
  }
  return null;
}
// One Claude login's limit as the Usage screen reads it (limitOf), with the default's limit a fallback
// switch keeps (fallbackOut): -> { type, at } | null.
export const loginLimit = (repos, login, now = Date.now()) =>
  limitOf({ out: holdOut(repos, login, now) ?? fallbackOut(repos, login, now), reading: readUsage({ dirs: stateDirs({ self: usageDir() }), login, now }) }, now);
// An OpenCode Go subscription's limit, the window the start gate holds it on (go-usage.mjs goFullWindow).
//   -> { type, at } (`at` epoch seconds) | null
function goLimit(x, now) {
  const k = goFullWindow(x.reading, now);
  return k ? { type: k, at: x.reading[k].resetsAt } : null;
}

// Each subscription at its limit that repos run on, earliest reset first (the default first on a tie):
//   -> [{ x, limit, repos }], `repos` the repo-table rows whose subscription is that login, the most
//   tickets ready first.
// `fb`: the fallback repos following the default start on instead; null when `repos` leaves them out.
function waitingFor(t, repos, fb = fallbackFree(t)) {
  // A repo following the Claude default runs on the fallback while the default is full, unless that is
  // full too. A repo on an OpenCode Go subscription has no fallback.
  const on = (x) => repos.filter((r) => (r.sub?.login ?? r.sub?.go)?.dir === x.login.dir && !(fb && x.tool === 'claude' && r.sub.source === 'default'))
    .sort((a, b) => b.ready - a.ready || a.name.localeCompare(b.name));
  return [...t.claude, ...t.all.filter((x) => x.tool === GO)].filter((x) => x.limit).map((x) => ({ x, limit: x.limit, repos: on(x) }))
    .filter((w) => w.repos.length)
    .sort((a, b) => (a.limit.at ?? Infinity) - (b.limit.at ?? Infinity) || (b.x.codes ? 1 : 0) - (a.x.codes ? 1 : 0));
}
// The notes under the repo table while repos wait for a subscription at its limit: a red ■ line for each
// subscription, naming its repos, their ready tickets and when they start, then that nothing switches.
function waitingLines(waiting, now, w) {
  if (!waiting.length) return [];
  const note = ({ x, limit, repos }) => {
    const ready = repos.reduce((a, r) => a + r.ready, 0);
    const names = repos.flatMap((r, i) => [...(i ? [[i === repos.length - 1 ? ' and ' : ', ', GREY]] : []), [r.name, BOLD]]);
    const segs = [...names, [` wait${repos.length === 1 ? 's' : ''} for ${loginLabel(x.login)}: `, GREY], [`${ready} ticket${ready === 1 ? '' : 's'} ready`, BOLD],
      [limit.at != null ? `, starting at ${resetText(limit.at * 1000, now)}.` : ', starting once its limit lifts.', GREY]];
    return wrapSegs(segs, Math.max(20, w - 2)).map((l, i) => segLine([i ? ['  ', null] : ['■ ', FAIL], ...l]));
  };
  return [...waiting.flatMap(note), ...leadLines('  ', [['Repos pinned elsewhere keep running. Nothing moves to another subscription on its own.', GREY]], w)];
}

// Every repo desk knows here, once each, by name: { slug, name, sub, workers, ready }. `sub` is its
// repoSubscription (null when its row cannot be read); workers and ready tickets add up its batches.
// `coding` and `reviews` are what each role resolves to for the repo, `{ pinned, n }` (n the subscription's
// number, null with none), from `roles` (subscriptionRoles' repos); `same` when one subscription does both.
// A pin no subscription here has by number (an email no login is signed in to) carries `label`, what it
// names. A coding pin still in the repo's config row, not yet moved to the Repos table, is read from there.
const repoUses = (repos, bySlug, roles = [], all = []) => byRepo(repos).map((r) => {
  const at = roles.find((x) => x.slug === r.slug);
  const sub = bySlug.get(r.slug) ?? null;
  const role = (k) => {
    if (!at) return null;
    const c = at[k];
    if (c.pinned) return { pinned: true, n: c.sub?.n ?? null, label: c.sub ? null : c.pin?.email ?? c.pin?.name ?? null };
    if (k === 'coding' && sub && sub.source !== 'default') {
      const dir = sub.login?.dir ?? sub.go?.dir ?? sub.codex?.dir;
      const s = dir ? all.find((x) => x.login?.dir === dir) : null;
      return { pinned: true, n: s?.n ?? null, label: s ? null : sub.email ?? null };
    }
    return { pinned: false, n: c.sub?.n ?? null, label: null };
  };
  const coding = role('coding'), reviews = role('reviews');
  return { slug: r.slug, name: r.repo, sub, coding, reviews, same: coding?.n != null && coding.n === reviews?.n,
    workers: workersRunning(r), cloud: cloudRunning(r), ready: count(r, 'ready') };
}).sort((a, b) => a.name.localeCompare(b.name));

// Coloured runs cut and padded to `w` columns, on the right when `right`.
function fitCell(segs, w, right = false) {
  const out = [];
  let room = w;
  for (const [s, k] of segs) { if (room <= 0) break; const t = sliceWhole(String(s), room); out.push([t, k]); room -= t.length; }
  const gap = [' '.repeat(Math.max(0, room)), null];
  return right ? [gap, ...out] : [...out, gap];
}
// The windows a row has: every OpenCode Go window; a Claude or Codex reading's 5-hour and 7-day ones (a
// monthly one in place of the 7-day where the reading carries that), less any its plan lacks.
function hasWindow(x, k) {
  const r = x.reading;
  if (x.tool === GO) return true;
  if (r?.none?.includes(k)) return false;
  if (k === 'monthly') return r?.monthly != null;
  return k !== 'seven_day' || longWindow(r) === 'seven_day';
}
// A window's use, a whole percentage, and its reset (epoch ms, or null), or null with no reading of it.
// A window whose reset has passed reads 0% without a reset; a Claude or Codex window a reading leaves out
// reads 0% too, as it always has.
function windowRead(x, k, now) {
  const r = x.reading;
  if (r?.at == null) return null;
  const w = r[k];
  if (x.tool === GO) {
    if (!w) return null;
    const passed = w.resetsAt != null && w.resetsAt * 1000 <= now;
    // OpenCode's status for the window, where its usage response gave one other than ok, is said before its use.
    return { pct: passed ? 0 : Math.round(w.used), at: passed || w.resetsAt == null ? null : w.resetsAt * 1000,
      status: !passed && w.status && w.status !== 'ok' ? w.status : null, limited: !passed && !!w.limited };
  }
  return claudeRead(w, now);
}
const claudeRead = (w, now) => {
  const { reset, pct } = windowUse(w ?? { utilization: 0, resetsAt: 0 }, now);
  return { pct, at: reset || !w ? null : w.resetsAt * 1000 };
};
// A window's use then its reset, "41% Mon 06:00", the use green and amber at 100%; grey for a login set off.
function useCells(u, off, now) {
  return [...(u.status ? [[`${u.status} `, off ? GREY : WARN]] : []), [`${u.pct}%`, off ? GREY : u.pct >= 100 || u.limited ? WARN : GOOD], ...(u.at == null ? [] : [[` ${resetText(u.at, now)}`, off ? GREY : null]])];
}
// A window's cell: n/a for a window the subscription lacks, no data with no reading of it.
function windowCell(x, k, now) {
  if (!hasWindow(x, k)) return [['n/a', GREY]];
  const u = windowRead(x, k, now);
  return u ? useCells(u, x.login.rule === 'off', now) : [['no data', GREY]];
}
// Every other window a Claude reading keeps (a model's, the overage one, one desk has no name for): a
// line each under its row, from the SUBSCRIPTION column, so a narrow terminal still shows it.
function otherLines(x, now) {
  if (x.reading?.at == null || x.refused || unusable(x)) return [];
  return Object.entries(x.reading.others ?? {}).map(([k, w]) => segLine([[' '.repeat(2 + U_NO), null], [`${k} `, GREY], ...useCells(claudeRead(w, now), x.login.rule === 'off', now)]));
}
// Each numbered subscription's usage as desk-ui's subscription routes serve it, by the number `desk-env
// subscription list` gives it: each window it has as { pct, resets_at (epoch ms or null), status }, null
// with no reading of it, and the windows it lacks in `none`; `why` where its reading cannot be read; the
// workers running on it ({ local, cloud }, null where desk does not count them, as for a Codex login); and
// its limit while one holds ({ type, at }, epoch ms), the default's that a fallback switch keeps too
// (fallbackOut). `plan_label` and `model_label` are the PLAN and MODEL cells' words. `checked` is the
// account check's Map by checkKey: `unusable` is then { label, why } for a login desk won't use, else null.
//   -> [{ n, plan_label, model_label, unusable, reading, workers, limit }]
export function subscriptionUsageJson(repos, { now = Date.now(), checked = null } = {}) {
  return usageTable(repos, now, checked).all.filter((x) => x.n != null).map((x) => {
    const reading = { none: [], why: x.reading?.why ?? null };
    for (const k of ['five_hour', 'seven_day', 'monthly']) {
      if (!hasWindow(x, k)) { reading.none.push(k); reading[k] = null; continue; }
      const u = windowRead(x, k, now);
      reading[k] = u ? { pct: u.pct, resets_at: u.at, status: u.status ?? null } : null;
    }
    const kept = x.tool === 'codex' ? x.out : x.tool === 'claude' ? fallbackOut(repos, x.login, now) : null;
    // With accounts pinned, a row desk won't use names no tier: its folder's may be another account's.
    const plan = planText(unusable(x) && x.multi ? { ...x, plan: null } : x);
    return { n: x.n, plan_label: plan, model_label: modelRun(x)[0], unusable: unusableJson(x), reading, workers: x.workers ?? null, limit: limitJson(x.limit ?? kept) };
  });
}
// `unusable` as the app reads it: the badge's words and what is wrong with the login, or null.
function unusableJson(x) {
  if (!unusable(x)) return null;
  const { state, why, liveEmail } = x.check;
  if (state === 'signed out' || String(why ?? '').startsWith('signed out')) return { label: 'Signed out', why: 'is signed out' };
  return state === 'wrong account' ? { label: 'Wrong account', why: `is signed in to ${liveEmail}` } : { label: 'Not set up', why: 'is not set up' };
}
// Whether a row is a role's default, as numberRows set it. Claude's fallback is neither.
const codesAll = (x) => !!x.codes;
const reviewsAll = (x) => !!x.reviews;
// A CODING or REVIEWS cell: ◉ all on the role's default, ● n repos where repos pin the role to it, else ○.
function roleCell(all, pins) {
  if (all) return ['◉ all', GOOD];
  return pins.length ? [`● ${pins.length} repo${pins.length === 1 ? '' : 's'}`, null] : ['○', GREY];
}
// PLAN: the plan alone, "Claude Ultra", "Codex", "Go Plus" or "Go"; a Codex login's never names its tier.
function planText(x) {
  if (x.tool === GO) return !x.plan ? 'Go' : /^go\b/i.test(x.plan) ? x.plan : `Go ${x.plan}`;
  if (x.tool === 'codex') return KIND_LABEL.codex;
  return !x.plan ? KIND_LABEL.claude : /^claude\b/i.test(x.plan) ? x.plan : `${KIND_LABEL.claude} ${x.plan}`;
}
// A model as the MODEL column names it, without OpenCode Go's prefix.
export const goShort = (model) => model.replace(`${GO}/`, '');
// MODEL: the model an OpenCode Go subscription codes with, by OpenCode's own id; n/a for any other.
const modelRun = (x) => (x.tool !== GO ? ['n/a', GREY] : x.model ? [goShort(x.model), null] : ['not set', GREY]);
// What messages and the headline call a subscription: its number, plan and account, as
// "#6 Go Plus (ben@example.com)"; `parts` gives the first two and the account apart.
const subAccount = (x) => (x.tool === GO ? x.login.account ?? x.login.name : loginLabel(x.login));
const subParts = (x) => [`${x.n != null ? `#${x.n} ` : ''}${planText(x)}`, subAccount(x)];
const subName = (x) => { const [a, b] = subParts(x); return `${a} (${b})`; };
// A WORKERS cell: blank with none running.
const subWorkers = (w) => (w == null || (!w.local && !w.cloud) ? ['', null] : workersCell(w));
// The login a second folder on one account repeats (the check's `sameAs`), or null: a not set up folder
// for another reason is not one.
const sameAccountAs = (check) => (check?.state === 'not set up' ? check.sameAs ?? null : null);
// A login desk won't use has one cell across its windows and WORKERS, saying why: signed out, on another
// account (which it names), or not set up.
function unusable(x) {
  const s = x.check?.state;
  if (s === 'signed out') return '◆ signed out: desk won\'t use it';
  if (s === 'wrong account') return `◆ on ${x.check.liveEmail}: desk won't use it`;
  return s === 'not set up' ? '◆ not set up: desk won\'t use it' : null;
}
// The command that makes a row desk won't use usable again, signing its folder in, or null.
const fixCommand = (x) => (x?.login && unusable(x) ? signInParts(x.login).shell : null);
// A row's name: with accounts pinned a not set up folder has no account, so its folder's name.
const rowLabel = (x) => (x.multi && x.check?.state === 'not set up' ? x.login.name : loginLabel(x.login));
// A row's id: a Claude or Codex login's by its account check key, an OpenCode Go subscription's by its key file.
const rowId = (x) => (x.tool === GO ? `sub ${GO} ${x.login.dir}` : `login ${checkKey(x.tool, x.login.configDir)}`);
// A subscription's row. `cols` is usageCols' widths. `sub` is what c and r need: its number, name, whether
// it is each role's default, the workers on it (null where desk does not count them), and why desk won't
// use it, if it won't.
export function loginRow(x, now, cols = usageCols(null)) {
  const no = unusable(x);
  // With accounts pinned, a row desk won't use shows no plan: its folder's may be another account's.
  const plan = no && x.multi ? null : planText(x);
  // Why c or r just could not use it (`refused`, desk-q's) takes the place of its windows, as `no` does.
  const why = x.refused ? `◆ ${x.refused}` : no;
  const windows = why ? fitCell([[why, YOU]], U_WINDOWS)
    : [...fitCell(windowCell(x, 'five_hour', now), U_5H), ...fitCell(windowCell(x, 'seven_day', now), U_7D), ...fitCell(windowCell(x, 'monthly', now), U_MONTH),
      ...fitCell([subWorkers(x.workers)], U_WORKERS)];
  const [m, mk] = modelRun(x);
  const segs = [['  ', null], ...fitCell([[x.n == null ? '' : String(x.n), null]], U_NO), ...fitCell([[cut(rowLabel(x), cols.name - 1), null]], cols.name),
    ...fitCell([[cut(plan ?? '—', U_PLAN - 1), plan ? null : GREY]], U_PLAN), ...fitCell([[cut(m, cols.model - 1), mk]], cols.model),
    ...fitCell([roleCell(codesAll(x), x.pins?.coding ?? x.use?.pinned ?? [])], U_ROLE), ...fitCell([roleCell(reviewsAll(x), x.pins?.reviews ?? [])], U_ROLE), ...windows];
  const sub = { n: x.n ?? null, tool: x.tool, login: x.login, name: subName(x), codes: codesAll(x), reviews: reviewsAll(x),
    running: x.workers ? x.workers.local + (x.workers.cloud ?? 0) : null, no, model: x.model ?? null };
  return { id: rowId(x), segs: segs.filter(([s]) => s), line: segText(segs), login: x.login, check: x.check, use: x.use, fix: x.tool === GO ? null : fixCommand(x), sub };
}
const usageHead = (cols) => bold(`  ${pad('#', U_NO)}${pad('SUBSCRIPTION', cols.name)}${pad('PLAN', U_PLAN)}${pad('MODEL', cols.model)}${pad('CODING', U_ROLE)}${pad('REVIEWS', U_ROLE)}`
  + `${pad('5 HOUR', U_5H)}${pad('7 DAY', U_7D)}${pad('MONTH', U_MONTH)}WORKERS`);

// The repo table under the subscriptions: each repo, the subscription it runs on, whether its row pins
// it (an email that is no subscription here still pins it) or it follows the default, and its running
// workers and ready tickets, a zero grey. A repo whose row cannot be read shows a grey dash. A repo
// waiting for its subscription's limit to lift (`waits`) has that subscription in red.
const R_REPO = 16, R_ROLE = 29, R_WORKERS = 9, R_READY = 8;
const repoUseHead = () => bold(`  ${pad('REPO', R_REPO)}${pad('CODES ON', R_ROLE)}${pad('REVIEWED BY', R_ROLE)}${rpad('WORKERS', R_WORKERS)}${rpad('READY', R_READY)}`);
// A role's cell, "default · #6 Go Plus ▾" or "pinned · #4 Codex ▾", the ▾ a ▴ while its menu is open; a
// dash where the file gives the role no subscription. The subscription is red while its repo waits for it.
function roleUse(r, all, open, waits) {
  const s = r ? all.find((x) => x.n != null && x.n === r.n) : null;
  const name = s ? `#${s.n} ${planText(s)}` : r?.label;
  if (!name) return [['—', GREY]];
  const lead = r.pinned ? 'pinned' : 'default';
  return [[`${lead} · `, r.pinned ? HUE.blue : GREY], [cut(name, R_ROLE - lead.length - 6), waits ? FAIL : null], open ? [' ▴', HUE.blue] : [' ▾', GREY]];
}
function repoUseRow(x, all = [], open = null, waits = false) {
  const n = (v) => [String(v), v ? null : GREY];
  const segs = [['  ', null], ...fitCell([[cut(x.name, R_REPO - 1), null]], R_REPO), ...fitCell(roleUse(x.coding, all, open === 'coding', waits), R_ROLE),
    ...fitCell(roleUse(x.reviews, all, open === 'reviews', false), R_ROLE), ...fitCell([workersCell({ local: x.workers, cloud: x.cloud ?? 0 })], R_WORKERS, true),
    ...fitCell([n(x.ready)], R_READY, true), ...(x.same ? [['  same reviewer', WARN]] : [])];
  return { id: `repo ${x.slug}`, segs: segs.filter(([t]) => t), line: segText(segs), repo: x };
}

// A repo's role menu (`role`, coding or reviews): "This computer's default: …", then "Pin to #n <plan>" for
// each subscription that is signed in, on and able to do the role, each with its usage, then "Add a
// subscription…". ✓ marks the repo's choice now (`mark`), and `at` the option ↑↓ is on, null until
// moved, ↑↓ moving from the ✓ one. `pin` is the choice before the pick, the value u writes back
// ('default', a number, or null where no number names it).
//   -> { slug, name, role, options, mark, at, now, pin }
function repoMenu(x, role, all, at, now, pick = null) {
  const cur = x[role];
  const def = all.find((s) => (role === 'coding' ? s.codes : s.reviews));
  // desk-env's own rule for who may take the role (logins.mjs takeRefusal), with the account check this screen
  // already holds: a login it has not answered for yet is not offered, nor one it found signed out.
  const takes = (s) => s.n != null && !Logins.takeRefusal({ ...s.login, tool: s.tool, n: s.n, model: s.model }, role,
    { check: () => (s.tool === GO ? { state: 'signed in' } : s.check ? { state: unusable(s) ? 'signed out' : 'signed in' } : { state: 'error', why: 'not checked yet' }) });
  const ok = all.filter(takes);
  const options = [{ value: 'default', label: `This computer's default: ${def ? `#${def.n} ${planText(def)}` : 'none'}`, current: !!cur && !cur.pinned },
    ...ok.map((s) => ({ value: String(s.n), n: s.n, sub: s, label: `Pin to #${s.n} ${planText(s)}`, current: !!cur?.pinned && cur.n === s.n, usage: usageText(s, now) })),
    { add: true, value: 'add', label: 'Add a subscription…' }];
  const mark = options.findIndex((o) => o.current);
  const was = cur?.n == null ? null : all.find((s) => s.n === cur.n) ?? null;
  // The pin u writes back: none where no number names it, or desk-env would refuse it now.
  const pin = !cur ? null : !cur.pinned ? 'default' : cur.n == null || !(was && takes(was)) ? null : String(cur.n);
  // The highlighted option is kept by its value, so a check that drops an option above it moves nothing.
  const found = pick == null ? -1 : options.findIndex((o) => o.value === pick);
  const to = pick == null ? at : found < 0 ? null : found;
  return { slug: x.slug, name: x.name, role, options, mark, at: to == null ? null : Math.max(0, Math.min(options.length - 1, to)), now, pin,
    was: was ? `#${was.n} ${planText(was)}` : cur?.label ?? null, wasSub: pin && pin !== 'default' && was ? was : null, def: def ? `#${def.n} ${planText(def)}` : null,
    why: cur?.n == null ? 'has no number here' : 'cannot be chosen now' };
}
// A subscription's usage as a menu says it, "5h 12% · 7d 40%": the windows it has a reading of, two at most.
export function usageText(x, now) {
  const parts = ['five_hour', 'seven_day', 'monthly'].filter((k) => hasWindow(x, k)).map((k) => [WINDOW_LABELS[k], windowRead(x, k, now)]).filter(([, u]) => u).slice(0, 2);
  return parts.length ? parts.map(([l, u]) => `${l} ${u.pct}%`).join(' · ') : 'no data';
}
// The digits that pick a dropdown's options: one key each, so 1 to 9 at most.
const pickKeys = (d) => (d.options.length > 1 ? `1-${Math.min(9, d.options.length)}` : '1');
// An option box's pieces, shared by the repo dropdown and the model menu: a blue edge `w` wide after
// `lead`, a row between blue bars, and an option's hues, on the highlight when it is the one ↑↓ is on.
const boxEdge = (lead, w, l, r) => ({ segs: [lead, [`${l}${'─'.repeat(w)}${r}`, HUE.blue]], line: `${lead[0]}${l}${'─'.repeat(w)}${r}` });
const boxRow = (lead, inner) => { const segs = [lead, ['│', HUE.blue], ...inner, ['│', HUE.blue]]; return { segs: segs.filter(([s]) => s), line: segText(segs) }; };
const optHue = (on) => (base) => (!on ? base : base === BOLD ? OPT_BOLD : base === GREY ? OPT_GREY : base === GOOD ? OPT_GOOD : OPT_ON);
const optFill = (on) => ([s, c]) => [s, c ?? (on ? OPT_ON : null)];
// A role menu's lines, boxed in blue under the CODES ON column, and the line of keys under the box.
const DROP_IN = 2 + R_REPO, DROP_W = 68;
export function dropdownRows(d) {
  const lead = [' '.repeat(DROP_IN), null];
  const edge = (l, r) => boxEdge(lead, DROP_W, l, r);
  const head = boxRow(lead, fitCell([[` ${d.role === 'coding' ? 'CODES ON' : 'REVIEWED BY'} for ${d.name}`, GREY]], DROP_W));
  const option = (o, i) => {
    const on = i === d.at;
    const k = optHue(on);
    const name = [[cut(o.label, 42), k(o.add ? GREY : on ? BOLD : null)], ...(o.current ? [[' ✓', on ? OPT_GOOD : GOOD]] : [])];
    const inner = [[' ', k(null)], ...fitCell([[on ? '›' : String(i + 1), k(on ? BOLD : GREY)]], 2), ...fitCell(name, 45), ...fitCell([[o.usage ?? '', k(GREY)]], DROP_W - 49), [' ', k(null)]].map(optFill(on));
    return { ...boxRow(lead, inner), opt: i };
  };
  const keys = [lead, [' ✓', GOOD], [' now · ', GREY], [pickKeys(d), BOLD], [' or ', GREY], ['↑↓ enter', BOLD], [' choose · ', GREY], ['esc', BOLD], [' close', GREY]];
  return [edge('┌', '┐'), head, ...d.options.map(option), edge('└', '┘'), { segs: keys, line: segText(keys) }];
}
// The bench run "Bench a model…" shows, on `model` or a placeholder: the frozen task set's Claude baseline
// beside an endpoint arm on the model, then the report whose results line marks it benched.
export const benchCommand = (model = `${GO}/<model>`) => 'node ~/.claude/desk/bin/bench.mjs --tasks ~/.config/desk/bench/ds-535/tasks.json'
  + ` --arm opus --arm go=${model} --max-budget-usd <usd>, then node ~/.claude/desk/bin/bench-report.mjs --tasks ~/.config/desk/bench/ds-535/tasks.json`;
// A Go subscription's model menu (m), from desk-q's `menu`: { n, name, model, at, models, error },
// `models` null while OpenCode's list is read. Its options are each model OpenCode offers the account,
// benched or not, ✓ on the one it codes with, then Bench a model…. A list that could not be read lists
// the current model alone. `at` is the option ↑↓ is on, the ✓ one until moved.
//   -> { n, name, model, sub, options: [{ model, label, benched, current } | { bench, label }], at, loading, error }
export function modelMenu(menu) {
  const listed = menu.error ? (menu.model ? [{ model: menu.model, benched: benchedModels(usageDir()).has(menu.model.toLowerCase()), current: true }] : []) : menu.models ?? [];
  const options = menu.models == null && !menu.error ? []
    : [...listed.map((o) => ({ model: o.model, label: goShort(o.model), benched: !!o.benched, current: o.model === menu.model })), { bench: true, label: 'Bench a model…' }];
  const mark = Math.max(0, options.findIndex((o) => o.current));
  return { n: menu.n, name: menu.name, model: menu.model, sub: menu.sub, options, loading: menu.models == null && !menu.error, error: !!menu.error,
    at: options.length ? Math.max(0, Math.min(options.length - 1, menu.at ?? mark)) : 0 };
}
// The model menu's lines, boxed in blue under the Go row's MODEL column: its heading, a line per option
// (benched green, not benched grey, ✓ on the current), and a line saying the list is being read or could
// not be.
const MENU_W = 74;
export function modelMenuRows(m, cols = usageCols(null)) {
  const lead = [' '.repeat(2 + U_NO + cols.name + U_PLAN), null];
  const edge = (l, r) => boxEdge(lead, MENU_W, l, r);
  const boxed = (inner) => boxRow(lead, fitCell(inner, MENU_W));
  const head = (my) => boxed([[` ${my}`, GREY]]);
  const option = (o, i) => {
    const on = i === m.at;
    const k = optHue(on);
    const status = o.bench ? [['', null]] : o.benched ? [['benched', k(GOOD)]] : [["not benched: desk won't run it on tickets", k(GREY)]];
    const inner = [[' ', k(null)], [on ? '› ' : '  ', k(on ? BOLD : null)], ...fitCell([[cut(o.label, 26), k(o.bench || !o.benched ? GREY : on ? BOLD : null)]], 27), ...fitCell(status, 42),
      [o.current ? '✓' : ' ', k(GOOD)], [' ', k(null)]].map(optFill(on));
    return { ...boxed(inner), mopt: i };
  };
  const note = m.loading ? [head('Reading the models OpenCode offers…')] : m.error ? [head('Could not read OpenCode\'s model list, so only this one is listed.')] : [];
  return [edge('┌', '┐'), head(`${m.name.replace(/ \([^()]*\)$/, '')} codes with`), ...m.options.map(option), ...note, edge('└', '┘')];
}
// The grey line under the repo table, saying how to change a repo's subscription.
const repoHint = () => segLine([['  Select a repo and press ', GREY], ['c', BOLD], [' or ', GREY], ['enter', BOLD], [' to change what it codes on, ', GREY], ['r', BOLD], [' for its reviewer, or click either.', GREY]]);

// The line under the tabs: the coding default at its limit, the repos that wait for it, their ready
// tickets and when they start (board 6); else an account whose sign-in was switched to another, which
// desk can't use; else which subscription codes and which reviews. Short of its limit, a default past the
// switch to the fallback (t.fallbackAt, the lowest figure) says which login new work starts on.
// Claude's fallback login's row while it has room and desk can use it, else null: past the switch share
// itself, it takes no new work, as the pass decides (fallback-login.mjs fallbackPast).
const switchAt = (t) => t.fallbackAt?.[0] ?? FALLBACK_AT_DEFAULT;
const pastSwitch = (t, x, now) => (switchAt(t) < 100 ? fullWindow(x.reading, now, switchAt(t)) : null);
const fallbackFree = (t, now = Date.now()) => t.claude.find((x) => x.use?.isFallback && !x.limit && !unusable(x) && !pastSwitch(t, x, now)) ?? null;
// A subscription named as the headline names it: its number and plan bold, then its account.
const subRuns = (x) => { const [a, b] = subParts(x); return [[a, BOLD], [` (${b})`, null]]; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
function usageHeadline(t, now) {
  const def = t.all.find(codesAll);
  const l = def?.limit;
  // Only the Claude default falls back.
  const fb = def?.tool === 'claude' ? fallbackFree(t, now) : null;
  if (l && fb) return segLine([...subRuns(def), [` has used its ${limitWord(l.type)} allowance. New work of the repos following it starts on `, null], ...subRuns(fb), [', the fallback, until it has room.', null]]);
  if (l) {
    const w = waitingFor(t, t.repos).find((x) => x.x === def);
    const ready = w ? w.repos.reduce((a, r) => a + r.ready, 0) : 0;
    const at = l.at != null ? resetText(l.at * 1000, now) : null;
    const tail = w ? `${plural(w.repos.length, 'repo')} wait${w.repos.length === 1 ? 's' : ''} ${at ? `until ${at}` : 'until its limit lifts'}, with ${plural(ready, 'ticket')} ready.`
      : `No repo waits for it. It resets ${at ? `at ${at}` : 'once its limit lifts'}.`;
    return segLine([['▲ ', WARN], ...subRuns(def), [` has used its ${limitWord(l.type)} allowance. ${tail}`, null]]);
  }
  const past = def?.tool === 'claude' && t.claude.some((x) => x.use?.isFallback) ? pastSwitch(t, def, now) : null;
  if (past) {
    const at = [...subRuns(def), [`, the coding default, is at ${past.pct}% of its ${limitWord(past.type)} limit, past the switch to the fallback at ${switchAt(t)}%. `, null]];
    return segLine(fb && !t.fallbackUntrusted ? [...at, ['New work of the repos following it starts on ', null], ...subRuns(fb), [', the fallback, until it resets.', null]]
      : [...at, ['New work stays on it, as the fallback has no room to take it.', null]]);
  }
  const wrong = t.claude.find((x) => x.check?.state === 'wrong account');
  if (wrong) return segLine([[loginLabel(wrong.login), BOLD], ["'s sign-in was switched to another account, so desk has stopped using it.", GREY]]);
  const rev = t.all.find(reviewsAll);
  if (!def && !rev) return segLine([['No subscription codes or reviews yet. Press ', null], ['a', BOLD], [' to add one.', null]]);
  return segLine([...(def ? [['Coding uses ', null], ...subRuns(def), ['. ', null]] : []), ...(rev ? [['Reviews use ', null], ...subRuns(rev), ['. ', null]] : []),
    ['Press ', null], ['c', BOLD], [' or ', null], ['r', BOLD], [' on a row to change either.', null]]);
}

// A login being added: { tool, login, label, first, taken }, its folder not signed in yet. It is one row,
// unused and waiting, until the account check finds its folder signed in. On a computer with no pins, a
// Claude add first signs the current account in to a folder of its own: `first` is { email, next }, the
// account and the new account's folder after it. `taken` is the pinned account the folder was signed in
// to instead of a new one.
const isAdding = (adding, x) => adding && x.login.tool === adding.tool && [adding.login.dir, adding.first?.next.dir].includes(x.login.dir);
// What desk-q calls a login being added: a Codex one by the label typed for it, a Claude one as the new
// account, never by its folder's name, which reads as an account in the column of emails.
const addingName = (a) => a.label ?? 'the new account';
// The row of a subscription being added, or of one whose kind and name are still being chosen
// (`picking`, { kind, name }): unused, its windows saying what it waits for. An OpenCode Go key
// OpenCode refused says so there.
function addingRow(a, cols, picking = null) {
  const claude = a?.tool === 'claude', go = a?.tool === GO;
  const name = !a ? picking.name || 'new subscription' : claude ? a.first?.email ?? 'new account' : a.label ?? a.login.name;
  const wait = !a ? null : go ? (a.key === 'refused' ? ['◆ key refused: desk won\'t use it', YOU] : ['waiting for its key: steps below', GREY])
    : [claude ? 'waiting for you to sign in…' : 'waiting for you to sign in: steps below', GREY];
  const segs = [['  ', null], ...fitCell([['', null]], U_NO), ...fitCell([[cut(name, cols.name - 1), null]], cols.name), ...fitCell([['—', GREY]], U_PLAN),
    ...fitCell([[a && !go ? 'n/a' : '—', GREY]], cols.model), ...fitCell([['○', GREY]], U_ROLE), ...fitCell([['○', GREY]], U_ROLE),
    ...(wait ? fitCell([wait], U_WINDOWS) : [])];
  return { id: 'adding', segs: segs.filter(([s]) => s), line: segText(segs) };
}
// The kinds a adds, by the digit that picks each.
export const ADD_KINDS = Object.freeze(['claude', 'codex', GO]);
// "Which kind?" with the chosen kind bracketed, then the name as it is typed (`editing`, a cursor after it).
function kindLines(kind, name, editing) {
  const opts = ADD_KINDS.flatMap((k, i) => {
    const on = k === kind, t = `${i + 1} ${KIND_LABEL[k]}`;
    return [[on ? '[' : ' ', on ? BOLD : GREY], [t, on ? BOLD : null], [on ? ']' : ' ', on ? BOLD : GREY], [' ', null]];
  });
  return [segLine([['  Which kind?  ', null], ...opts]),
    segLine([['  Name it       ', null], [`${name}${editing ? '_' : ''}`, BOLD], ['  shown until desk reads its account\'s email', GREY]])];
}
// While the kind and name are chosen: the fields, then what each kind does next.
function pickPanel(p, w) {
  const next = !p.kind ? 'Press 1, 2 or 3 to choose its kind. Claude signs in from a terminal and names itself by its email; Codex and OpenCode Go take a name first.'
    : `Type a name for it, then press enter. ${p.kind === GO ? 'desk then says where to save its key.' : 'desk then shows the command that signs it in.'}`;
  return [...kindLines(p.kind, p.name, true), '', ...leadLines('  ', [[next, GREY]], w)];
}
// A wall-clock time with its seconds, as "Last checked" says it.
const clockSecs = (t) => new Date(t).toTimeString().slice(0, 8);
// How to give the OpenCode Go subscription being added its key, and what the last key check found.
function goAddPanel(a, w) {
  const path = a.login.folder;
  const roles = [...(CODES_ON.includes(GO) ? [[' To code with it, give it a benched model ', null], [goModelCommand(a.n), BOLD], [', then press ', null], ['c', BOLD], [' on it.', null]] : []),
    ...(REVIEWS_ON.includes(GO) ? [[' Press ', null], ['r', BOLD], [' on it to review with it.', null]] : [])];
  const found = a.checkedAt == null ? null
    : a.key === 'refused' ? `OpenCode refused the key (${a.keyWhy?.replace(/^OpenCode answered /, '') ?? 'not valid'}). Save a new one in the file.`
      : a.key === 'missing' ? (a.exists ? a.keyWhy : 'no file yet.')
        : a.key === 'error' ? `${a.keyWhy}. desk tries again.` : 'OpenCode accepted the key.';
  return [
    ...kindLines(GO, a.label, false),
    '',
    bold(`  Add ${a.n != null ? `#${a.n} ` : ''}${KIND_LABEL[GO]} (${a.label})`),
    '',
    ...stepLines('1', [['Copy an API key from ', null], ['opencode.ai/console/go', HUE.cyan], [', signed in to the account you want to add.', null]], w),
    ...stepLines('2', [['Save it on its own in this file (press ', null], ['y', BOLD], [' to copy the path):', null]], w),
    { ...segLine([['        ', null], [path, HUE.cyan]]), whole: true },
    ...leadLines('     ', [["Only desk's proxy reads it. desk never shows the key, and workers can't open the file.", GREY]], w),
    ...stepLines('3', [[`Come back here. Within 10 seconds desk checks the key with OpenCode and adds ${a.label}, unused.`, null], ...roles], w),
    '',
    ...leadLines('  ', [['Claude and Codex sign in from a terminal instead: press 1 or 2 and desk shows the command to paste.', GREY]], w),
    ...leadLines('  ', [[`Checking for the key every 10 seconds.${found ? ` Last checked ${clockSecs(a.checkedAt)}: ${found}` : ''}`, GREY]], w),
  ];
}
// Lines of coloured runs wrapped to `w`, the first after `lead` and the rest under it.
const leadLines = (lead, segs, w) => wrapSegs(segs, Math.max(20, w - lead.length)).map((l, i) => segLine([[i ? ' '.repeat(lead.length) : lead, null], ...l]));
// A numbered step, its runs wrapped under the text after the number.
const stepLines = (n, segs, w) => leadLines('     ', segs, w).map((l, i) => (i ? l : segLine([['  ', null], [n, BOLD], ['  ', null], ...l.segs.slice(1)])));
// How to sign the Claude account being added in, in place of the key and notes while desk-q waits.
function addAccountPanel(a, w) {
  const { shell, then } = signInParts(a.login);
  const steps = a.first
    ? [...stepLines('1', [['In another terminal, run ', null], [shell, HUE.cyan], [', then type ', null], [then, HUE.cyan], [` and sign in to ${a.first.email}.`, null]], w),
      ...stepLines('2', [['Then desk asks for the account you want to add, in a folder of its own.', null]], w)]
    : [{ ...segLine([['  ', null], ['1', BOLD], ['  In another terminal, run ', null], [shell, HUE.cyan]]), whole: true },
      ...stepLines('2', [['Type ', null], [then, HUE.cyan], [' and sign in to the account you want to add.', null]], w)];
  return [
    bold('  ADD A CLAUDE ACCOUNT'),
    '',
    ...steps,
    '',
    ...leadLines('  ', [["Desk adds the account, unused, as soon as it sees you're signed in. An account that's already listed isn't added twice: desk asks you to sign in to a different one.", GREY]], w),
    ...(a.taken ? ['', ...leadLines('  ', [[`That's ${a.taken}, which desk already has. Sign this folder in to a different account, or press esc.`, null]], w)] : []),
  ];
}
// How to sign the Codex login being added in.
function addPanel(a, w) {
  const { shell } = signInParts(a.login);
  return [
    bold('  Add another Codex account'),
    ...leadLines('  ', [["Workers are shared across your accounts, so a batch keeps running when one reaches its limit. desk never sees your password: you sign in with Codex's own login, in a folder of its own.", GREY]], w),
    '',
    ...stepLines('1', [['Open a new terminal tab and paste this (press ', null], ['y', BOLD], [' to copy it):', null]], w),
    { ...segLine([['       ', null], [shell, HUE.cyan]]), whole: true },
    ...stepLines('2', [['Sign in with an account not listed above.', null]], w),
    ...stepLines('3', [[`Come back here. Within a minute, ${a.label} shows its email and plan, or stays ${a.label} where its sign-in names no email.`, null], [' It starts unused: press ', null], ['r', BOLD], [' on it to use it for reviews.', null]], w),
  ];
}

// -> { head, rows, foot, following, defaults }: the line under the tabs; the subscriptions' table, a
// heading row and a row per subscription; then with one login per tool an offer to add one, with accounts
// pinned the account lines, a note per login desk won't use and for logins with no reading, and when they
// were read. While a login is being added (`adding`), its row waits, unused, and the foot says how to sign
// it in. `following` names the repos on the Claude default; `defaults` is each role's default row's `sub`
// (loginRow), null with none. `selected` is the selected row's id. `refused` ({ id, text }) is why c or
// r could not use a row, which that row shows.
function usageParts(repos, { now = Date.now(), width = null, checked = null, adding = null, picking = null, drop = null, menu = null, refused = null, selected = null } = {}) {
  const u = usageTable(repos, now, checked, adding ? [adding.login.dir, adding.first?.next.dir].filter(Boolean) : []);
  const t = { ...u, claude: u.claude.filter((x) => !isAdding(adding, x)), codex: u.codex.filter((x) => !isAdding(adding, x)), all: u.all.filter((x) => !isAdding(adding, x)) };
  const w = width ?? 104;
  const cols = usageCols(width);
  const subs = t.all.map((x) => (refused && rowId(x) === refused.id ? { ...x, refused: refused.text } : x));
  const subRows = subs.map((x) => loginRow(x, now, cols));
  // A Go row whose model menu is open has it under its row.
  const goAt = !adding && !picking && menu ? subRows.findIndex((r) => r.sub.tool === GO && r.sub.n === menu.n) : -1;
  const m = goAt >= 0 ? modelMenu(menu) : null;
  const waitingRow = adding || picking ? [addingRow(adding, cols, picking)] : [];
  const subTable = subRows.length || waitingRow.length ? [usageHead(cols), ...subRows.flatMap((r, i) => [r, ...otherLines(subs[i], now), ...(i === goAt ? modelMenuRows(m, cols) : [])]), ...waitingRow] : [];
  const defaults = { coding: subRows.find((r) => r.sub.codes)?.sub ?? null, reviews: subRows.find((r) => r.sub.reviews)?.sub ?? null };
  // The repos sit under the subscriptions they run on, so ↓ from the last subscription selects the first
  // repo. A repo whose dropdown is open has it under its row, in place of the hint under the table.
  // While repos wait for a subscription at its limit, the notes saying so take the hint's place.
  const busy = adding || picking;
  const x = !busy && drop ? u.repos.find((r) => r.slug === drop.slug) : null;
  const d = x ? repoMenu(x, drop.role ?? 'coding', t.all, drop.at, now, drop.pick) : null;
  const waiting = busy ? [] : waitingFor(t, u.repos);
  const waits = new Set(waiting.flatMap((wt) => wt.repos));
  const row = (r) => repoUseRow(r, t.all, r === x ? d.role : null, waits.has(r));
  const under = waiting.length ? [{ line: '' }, ...waitingLines(waiting, now, w)] : d || busy ? [] : [repoHint()];
  const repoRows = u.repos.length
    ? [repoUseHead(), ...u.repos.flatMap((r) => (r === x ? [row(r), ...dropdownRows(d)] : [row(r)])), ...under] : [];
  const rows = [subTable, repoRows].filter((b) => b.length).flatMap((b, i) => [...(i ? [{ line: '' }] : []), ...b]);
  const following = u.following;
  const choosing = picking || adding?.tool === GO;
  const head = choosing ? ['Adding a subscription. It starts unused for both coding and reviews.', '']
    : [...leadLines('', usageHeadline(t, now).segs, w), ''];
  const panel = picking ? pickPanel(picking, w) : adding?.tool === GO ? goAddPanel(adding, w) : adding?.tool === 'claude' ? addAccountPanel(adding, w) : adding ? addPanel(adding, w) : null;
  if (panel) return { head, rows, foot: ['', ...panel], following, defaults };
  const all = t.all;
  const key = t.claude.length <= 1 && t.codex.length <= 1
    ? leadLines('  ', [['If you have another Claude or Codex subscription, add it to code or review on it, or pin repos to it. Nothing moves to another subscription on its own. Press ', null], ['a', BOLD], [' to add a login.', null]], w)
    : [];
  const notes = all.map(fixNote).filter(Boolean);
  const unread = t.claude.filter((x) => inUse(x.login) && !unusable(x) && x.reading?.at == null);
  if (unread.length) {
    const probed = probedBy();
    const when = unread.some((x) => probed(x.login)) ? 'Logins with no reading yet are read in the next 5 minutes. ' : '';
    const unpinned = unread.some((x) => !probed(x.login)) ? 'A login no repo is pinned to is read only once one is, or a worker runs on it. ' : '';
    notes.push({ tag: 'no reading', sgr: GREY, text: [[`${when}${unpinned}`.trim(), null]] });
  }
  const read = all.map((x) => x.reading?.at).filter((a) => a != null);
  const readLine = dim(read.length ? `  Read at ${resetText(Math.max(...read), now)} from worker logs.` : '  No login has a reading yet.');
  const tagW = Math.max(14, ...notes.map((n) => n.tag.length + 1));
  const blocks = [key, accountLines(t, rows, selected, w), notes.length ? noteLines(notes, tagW, w) : [], [readLine]].filter((b) => b.length);
  return { head, rows, foot: blocks.flatMap((b) => ['', ...b]), following, drop: d, menu: m, defaults };
}

// ---- What's new ------------------------------------------------------------------------------
// The behaviour settings shipped since the view was last opened (whats-new.mjs), as a table of SETTING,
// WHAT IT DOES, SHIPPED and HERE: a machine setting's value on this computer, a repo setting's in each
// configured repo, each with where it comes from. `list` is withValues' rows, `since` the
// day the view was opened before, null the first time. With no `width` (plain text), WHAT IT DOES and
// HERE are never cut. With `all` (withValues' rows for every setting), the tab's form: every setting is
// listed below what is new, each repo whose config sets a repo setting on a row of its own under it.
// SETTING is never cut: it is what a person types after `whats-new on`, so it is as wide as the longest.
const W_NAME = 22, W_SHIPPED = 12, W_HERE = 4, W_WHAT = 14;
const hereText = (r) => r.here ?? r.value;
const repoHere = (x) => `${x.value} (repo config)`;
const repoWhat = (x) => `└ in ${x.repo}`;
const nameW = (list) => Math.max(W_NAME, ...list.map((r) => r.name.length + 2));
const hereW = (list, width) => {
  const want = Math.max(W_HERE, ...list.map((r) => hereText(r).length), ...list.flatMap((r) => (r.repos ?? []).map((x) => repoHere(x).length)));
  return width == null ? want : Math.max(W_HERE, Math.min(want, width - 2 - nameW(list) - W_SHIPPED - W_WHAT));
};
const whatW = (list, width) => (width == null ? Math.max(W_WHAT, ...list.map((r) => r.what.length + 2), ...list.flatMap((r) => (r.repos ?? []).map((x) => repoWhat(x).length + 2)))
  : Math.max(W_WHAT, width - 2 - nameW(list) - W_SHIPPED - hereW(list, width)));
const hereSgr = (v) => (v === 'on' ? GOOD : v === 'mixed' ? null : GREY);
// How to turn one on, here and in one repo: each listed repo setting with its row in a repo's config.
function whatsNewHow(list) {
  const rows = list.filter((r) => r.configRow);
  const w = Math.max(0, ...rows.map((r) => r.name.length)) + 2;
  return ['', dim('  o (or desk-q whats-new on <setting>) turns a setting on for this computer, in its machine profile.'),
    ...(rows.length ? [dim('  A repo setting set in a repo\'s desk config keeps that value there. To set one in one repo, edit its row'),
      dim('  in that repo\'s config (desk-env where prints the path):'), ...rows.map((r) => dim(`    ${pad(r.name, w)}${r.configRow}`))] : [])];
}
// The tab's foot: what o switches on each kind of row, and the same from a shell.
function whatsNewKeys(w) {
  const k = (s) => [s, BOLD];
  const c = (s) => [s, HUE.cyan];
  return ['', ...leadLines('  ', [k('o'), [' switches the selected setting on or off. On a setting\'s own row it sets this computer\'s machine profile, which every repo whose config leaves the setting unset reads; on a repo\'s row under it, it sets that repo\'s config. Either way the file\'s previous copy is kept as .bak.', null]], w),
    ...leadLines('  ', [['From a shell: ', null], c('desk-env machine set <setting>=on|off'), [', or for one repo ', null], c('desk-env repo set <repo> <setting>=on|off'), ['.', null]], w),
    dim('  desk-env diff lists every setting whose value here differs from its default.')];
}
export function whatsNewParts(list, { width = null, since = null, all = null } = {}) {
  const foot = ['', dim('  desk-env diff lists every setting whose value here differs from its default.')];
  const fresh = all && since ? list : [];
  if (!list.length && !all?.length) return { head: [dim(since ? `Nothing new since you last looked, on ${since}.` : 'desk has no behaviour settings yet.'), ''], rows: [], foot };
  const shown = all ? [...fresh, ...all] : list;
  const ww = whatW(shown, width);
  const nw = nameW(shown);
  const hw = hereW(shown, width);
  const row = (r, id = `setting ${r.name}`) => {
    const segs = [['  ', null], ...fitCell([[r.name, null]], nw), ...fitCell([[cut(r.what, ww - 1), null]], ww),
      ...fitCell([[r.shipped, GREY]], W_SHIPPED), ...fitCell([[cut(hereText(r), hw), hereSgr(r.value)]], hw)];
    return { id, segs: segs.filter(([s]) => s), line: segText(segs), setting: r };
  };
  const repoRow = (r, x) => {
    const segs = [['  ', null], ...fitCell([['', null]], nw), ...fitCell([[cut(repoWhat(x), ww - 1), GREY]], ww),
      ...fitCell([['', null]], W_SHIPPED), ...fitCell([[cut(repoHere(x), hw), hereSgr(x.value)]], hw)];
    return { id: `setting ${r.name} in ${x.slug}`, segs: segs.filter(([s]) => s), line: segText(segs), setting: r, repo: x };
  };
  const tableHead = bold(`  ${pad('SETTING', nw)}${pad('WHAT IT DOES', ww)}${pad('SHIPPED', W_SHIPPED)}HERE`);
  if (!all) {
    const head = [segLine([[since ? `Behaviour settings shipped since you last looked, on ${since}.` : 'Every behaviour setting desk has, and its value here.', null]]), ''];
    foot.push(...whatsNewHow(list));
    return { head, rows: [tableHead, ...list.map((r) => row(r))], foot };
  }
  const every = 'Every behaviour setting desk has, and its value here.';
  const news = !since ? null : fresh.length ? `Behaviour settings shipped since you last looked, on ${since}.` : `Nothing new since you last looked, on ${since}.`;
  const rows = [
    ...(fresh.length ? [tableHead, ...fresh.map((r) => row(r, `new ${r.name}`)), { line: '' }] : []),
    ...(news ? [segLine([[every, null]]), { line: '' }] : []),
    tableHead, ...all.flatMap((r) => [row(r), ...(r.repos ?? []).map((x) => repoRow(r, x))]),
  ];
  return { head: [segLine([[news ?? every, null]]), ''], rows, foot: whatsNewKeys(width ?? 104) };
}

// `desk-q whats-new`: the view's table under a What's new heading, as /desk-update shows it, leaving
// the view's own record alone. `desk-q whats-new on <setting>` turns one on. -> { code, text }
export function whatsNewCommand(args) {
  const words = args.filter((a) => a !== '--plain');
  if (!words.length) {
    const s = readSeen();
    const p = whatsNewParts(withValues(newRows(s)), { since: s.opened });
    return { code: 0, text: ["What's new", '', ...[...p.head, ...p.rows, ...p.foot].map(textOf)].join('\n').replace(/\n+$/, '') };
  }
  if (words[0] === 'on' && words.length === 2) {
    const r = optIn(words[1]);
    return { code: r.ok ? 0 : 1, text: r.said };
  }
  return { code: 2, text: 'usage: desk-q whats-new [--plain] | desk-q whats-new on <setting>' };
}

// With accounts pinned, the lines under the key: that desk's sign-ins are its own, the selected
// Claude row's folder, and ~/.claude's account when no row is pinned to it, which a adds: removed, and
// when, where the file's Removed table names ~/.claude.
function accountLines(t, rows, selected, w) {
  if (!t.claude.some((x) => x.multi)) return [];
  const x = rows.find((r) => r.id != null && r.id === selected) ?? rows.find((r) => r.id != null);
  const own = accountOf(defaultLogin('claude')).email?.toLowerCase() ?? null;
  const unpinned = own && !t.claude.some((c) => c.login.account === own) ? own : null;
  let gone = null;
  try { gone = readSubscriptions(subscriptionsPath()).removed.find((r) => r.tool === 'claude' && r.dir === defaultLogin('claude').dir) ?? null; } catch { /* unreadable: said as not added */ }
  const said = !gone ? `${unpinned} isn't one of desk's accounts yet. Press `
    : `${unpinned} was removed from desk's accounts ${gone.at ? `on ${ymdText(gone.at)}` : '(the date was not recorded)'}, when accounts were pinned. Press `;
  return [...leadLines('  ', [['Desk keeps its own sign-ins, so switching account in your own Claude Code changes nothing here.', GREY]], w),
    ...(x?.login?.tool === 'claude' && x.login.account ? leadLines('  ', [[`${x.login.account} signs in for desk through ${x.login.folder}.`, GREY]], w) : []),
    ...(unpinned ? leadLines('  ', [[said, GREY], ['a', BOLD], [gone ? ' to add it again.' : ' to add it.', GREY]], w) : [])];
}

// The note for a row desk won't use: what is wrong and the command that puts it right, which y copies.
// Without accounts pinned, a signed-out login's note is the one it always was.
function fixNote(x) {
  const s = x.check?.state;
  if (!unusable(x)) return null;
  const p = signInParts(x.login);
  const cmd = [p.shell, HUE.cyan];
  const login = p.then ? [p.then, HUE.cyan] : null;
  const press = [['Press ', null], ['y', BOLD], [' to copy the command', null]];
  if (s === 'signed out' && !x.multi) {
    return { tag: '◆ sign in', sgr: YOU, text: [[`${loginLabel(x.login)} is signed out. Sign it back in, in another terminal: `, null], cmd,
      ...(login ? [[', then ', null], login] : [])] };
  }
  const email = loginLabel(x.login);
  const then = (to) => (login ? [[', then type ', null], login, [` and sign in to ${to}. `, null]] : [[`, and sign in to ${to}. `, null]]);
  if (s === 'signed out') {
    return { tag: '◆ sign in', sgr: YOU, text: [[`${email} isn't signed in for desk yet. In another terminal, run `, null], cmd, ...then(email), ...press, ['.', null]] };
  }
  if (s === 'wrong account') {
    return { tag: '◆ wrong account', sgr: YOU, text: [[`Desk's sign-in for ${email} is now on ${x.check.liveEmail}, so desk counts that account once and has stopped using this one. To switch it back, run `, null],
      cmd, [' in another terminal', null], ...then(email), ...press, ['.', null]] };
  }
  const name = x.login.name;
  const first = x.check.sameAs && x.check.account ? `${name} is pinned to the same account as ${x.check.sameAs}.` : `${name} isn't one of desk's accounts.`;
  return { tag: '◆ not set up', sgr: YOU, text: [[`${first} To add it, run `, null], cmd, [' in another terminal', null],
    ...(login ? [[', type ', null], login, [', and', null]] : [[' and', null]]), [' sign in to an account desk doesn\'t have. ', null], ...press, [', or ', null], ['x', BOLD], [' to remove it.', null]] };
}

// The red bands, one for each reason no pass can run: a batch handed to a supervisor that is not
// loaded, a session's loop that stopped, a loaded supervisor that cannot start, or passes that keep failing.
// A session's loop stopped on an idle batch is a grey line instead: nothing is wrong. Each band ends
// with what to run.
const band = (text) => segLine([[` ✕ ${text}`, BAND]]);
const errorsFix = (r) => (r.run?.by === 'supervisor' ? `Check it: desk-q ${r.repo} supervisor` : `Run /desk-autopilot in ${r.name} to see it.`);
const bandsOf = (r) => [
  ...(supervisorOff(r) ? [band(`${r.name}: the supervisor is off, so no passes run. Run: desk-q ${r.repo} supervisor on`)] : []),
  ...(sessionStalled(r) ? [band(`${r.name}: ${r.session ? `the loop in session ${r.session}` : "the session's loop"} has stopped, so no passes run. ${resumeLine(r, '')}`)] : []),
  ...(r.stall?.cannotStart ? [band(`${r.name}: the supervisor cannot start, so no passes run: ${String(r.stall.cannotStart.why ?? 'it logged nothing').replace(/\.$/, '')}. Check it: desk-q ${r.repo} supervisor`)] : []),
  ...(r.stall?.errors ? [band(`${r.name}: the last ${r.stall.errors.n} passes errored: ${r.stall.errors.error.replace(/\.$/, '')}. ${errorsFix(r)}`)] : []),
  ...(idleStopped(r) ? [segLine([[` · ${r.name}: idle, loop stopped.${movable(r) ? ` Tickets admitted since wait for its next pass: ${resumeOf(r, '')}.` : handsOver(r) ? ` The supervisor takes it over at its next tick, or run: ${handOverCmd(r)}` : ' Nothing to do: the next /desk-autopilot run here starts it again.'}`, GREY]])] : []),
];

// A pass's hold reason with the order of its listed batches and its "(this pass)" mark left out, so
// two batches of a repo held for the same reason read the same.
const holdKey = (held) => String(held).replace(/ \(this pass\)/g, '').split(/[,;:—] /).sort().join('\n');
const batchName = (r) => (r.batch ? `batch ${r.batch}` : 'the default batch');
// A path or a command with the home directory as ~.
const tildeOf = (s) => { const h = process.env.HOME || homedir(); return String(s).replaceAll(`${h}/`, '~/'); };

// What a pass's structured hold means for a person, after "nothing started or merged for <time>": what
// is happening, then, where it clears by itself (`grey`), "Nothing to do: <when it clears>", else the
// fix to run. A hold of no cause known here, or none (a pass from before holds were recorded), points at
// the batch's own screen. A fix names the batch it acts on, since the Queue view shows every repo's and
// the pass's own action command acts on whichever batch the shell it runs in is. `g` is the note's
// batches, one repo's held for the same reason, and a fix to run names each of them.
//   -> { what, grey, then }
const NOTHING = 'Nothing to do: new workers start as running ones finish.';
function holdCopy(h, g, now = Date.now()) {
  const r = g[0], each = (f) => g.map(f).join(', then ');
  const gb = (v) => (Number.isFinite(v) ? `${Math.round(v * 10) / 10} GB` : null);
  switch (h?.cause) {
    // The person is using this computer (person-use.mjs): it lifts once they step away, or at once with
    // the row off, so it is grey with that command in it.
    case 'person': {
      const n = h.numbers ?? {}, at = timeOf(n.since);
      const held = at == null ? '' : ` since ${clock(at)} (${since(Math.max(0, now - at))})`;
      return { what: `you're using this computer${held}, so its local cap is ${n.cap ?? n.floor ?? 1} and ${(n.busy ?? n.used) > n.used ? 'the local workers on it' : 'this batch\'s local workers'} fill it.`, grey: true,
        then: `Workers start once you step away. To start them now, run: ${PERSON_OFF}` };
    }
    case 'machine': return { what: 'every worker this computer allows is running.', grey: true, then: NOTHING };
    case 'repo-cap': return { what: 'this repo is running as many workers as its cap allows.', grey: true, then: NOTHING };
    case 'memory': {
      const free = gb(h.numbers?.availGB), need = gb(h.numbers?.minAvailGB);
      return { what: `the computer is low on memory${free && need ? ` (${free} free, ${need} needed to start a worker)` : ''}.`, grey: true, then: 'Nothing to do: workers start once memory frees up.' };
    }
    case 'harm': return { what: 'the computer is under strain.', grey: true, then: 'Nothing to do: workers start once it eases.' };
    case 'maintenance': return { what: 'the maintenance window is on.', grey: true, then: 'Nothing to do: workers start when it ends.' };
    case 'collision': return { what: 'the ready tickets change the same files as running ones.', grey: true, then: 'Nothing to do: they start as those merge.' };
    // Named by batch, since the base is one batch's: which one stalled, and why.
    case 'base': {
      const whose = `${andList(g.map(batchName))}'s base`;
      if (/preview-build slot/.test(h.detail ?? '')) return { what: `${whose} sync is waiting for the preview-build slot.`, grey: true, then: `Nothing to do: it syncs once the slot frees, and claims the next free one after ${SLOT_FRONT_MS / 60000} minutes.` };
      return r.q?.base_fix?.running
        ? { what: `${whose} needs fixing before new work can start from it.`, grey: true, then: 'Nothing to do: a worker is fixing it.' }
        : { what: `${whose} cannot take the latest changes, so no new work starts from it.`, grey: false, then: 'Run /desk-needs-you in a Claude session.' };
    }
    case 'concurrency': return { what: g.length > 1 ? `the worker count of ${andList(g.map(batchName))} is 0.` : "the batch's worker count is 0.", grey: false, then: `Run: ${each((b) => `desk-q ${b.word} workers 1`)}` };
    case 'usage': return { what: 'a usage limit is reached.', grey: false, then: 'Press 6 to switch subscription.' };
    case 'budget': return { what: g.length > 1 ? `${andList(g.map(batchName))} have spent their budgets.` : 'the batch has spent its budget.', grey: false,
      then: `Run /desk-autopilot in ${r.repo} to raise ${g.length > 1 ? 'them' : `${batchName(r)}'s budget`}.` };
    case 'health': return { what: 'a health check is failing.', grey: false, then: 'Run /desk-needs-you in a Claude session.' };
    case 'config': return /"ask"$/.test(h.detail ?? '')
      ? { what: 'a config row asks for your approval before passes run.', grey: false, then: `Run /desk-autopilot in ${r.repo} to approve them.` }
      : { what: 'a config row stops new work.', grey: false, then: `Run /desk-setup in ${r.repo}.` };
    default: return { what: '', grey: false, then: `See why: ${g.map((b) => `desk-q ${b.word}`).join(' or ')}` };
  }
}

// The raw detail a hold note keeps for the d key, one item a line, paths with the home directory as ~:
// the pass's own words for it split at each clause (each test lock queue's figures, for a stall on
// it), then, unless `holders` is false, each run holding the test lock, and the command its action
// runs. `s` is a batch's stall, its pass's `held` words and structured `hold`.   -> [text]
const clauses = (said) => String(said ?? '').split(/; (?:and )?/).map((x) => x.trim()).filter(Boolean);
function holdDetail(s, { holders = true } = {}) {
  const h = structured(s?.hold) ? s.hold : null, n = h?.numbers;
  const out = h?.cause === 'test-lock' && n?.stall && Array.isArray(n.queues)
    ? [...n.queues.flatMap((q) => clauses(queueLine({ ...q, holders: [] }))), ...(h.tickets?.length ? [`held into Stage 4: ${h.tickets.join(', ')}`] : []),
      ...(Number.isFinite(n.room) ? [`this pass had room for ${n.room}`] : [])]
    : clauses(s?.held);
  if (holders) out.push(...holderItems(h));
  if (h?.action?.cmd) out.push(`${h.action.text}: ${h.action.cmd}`);
  return [...new Set(out.map(tildeOf))];
}
const holderItems = (h) => (h?.holders ?? []).map((x) => `${x.repo ? `${String(x.repo).split('/').pop()}: ` : ''}${holderText(x, { cut: null, age: span })}${Number.isFinite(x.expectedS) ? `, usually ${span(x.expectedS * 1000)}` : ''}`).map(tildeOf);

// The test lock is the one hold every repo's passes share: a batch's pass held by it, as its record's
// structured hold says, or null.
const throttleOf = (r) => ((h) => (h?.cause === 'test-lock' && h.scope === 'machine' ? h : null))(r.stall?.hold);
// A batch's last pass held by the person using this computer (pass/report.mjs holdOf), and a repo whose
// live passes one of its batches' are.
const personHoldOf = (b) => b.stall?.hold?.cause === 'person';
const personHeld = (r) => !r.error && !!r.live && (r.batches ?? [r]).some((b) => b.live && personHoldOf(b));
// The test-lock note's mark, which each WAIT cell it explains carries too.
const THROTTLE_MARK = '⧗';
// A hold note's hide key: its cause and scope, so holders and queue counts moving on keep it hidden.
const holdHide = (h) => `hold ${h.cause} ${h.scope}`;
const structured = (h) => !!(h?.cause && h.scope);

// Each "nothing started or merged" note, keyed by the batch it shows under: one per repo and hold
// reason, timed from the repo's latest progress, its text the first batch's. Where a repo's batches
// are held for different reasons, each note names its batches. A batch the test lock holds is in none
// of those: every such batch, whatever its repo, is one grey note, `shared`, and `marked` holds the
// slugs of the repos it names. Each note says what holdCopy says of its hold.
//   -> { notes: Map(batch -> { text, grey, fix, hide }), shared, marked }
function quietNotes(shown, now = Date.now()) {
  const groups = new Map(), throttled = [];
  for (const r of shown) {
    if (r.stall?.noProgress == null || usageHoldOf(r)) continue;
    if (throttleOf(r)) { throttled.push(r); continue; }
    const k = `${r.slug}\n${holdKey(r.stall.held)}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const reasons = (slug) => [...groups.values()].filter((g) => g[0].slug === slug).length;
  const notes = new Map([...groups.values()].map((g) => {
    const named = reasons(g[0].slug) > 1 ? `${andList(g.map(batchName))}: ` : '';
    const h = g[0].stall.hold;
    // The hide key is the cause and scope, never whether the text names its batches: a sibling batch
    // stalling for another reason adds those, and must not show a hidden note again. A hold on a batch
    // (its base) is that batch's, so its key names the batches it holds whatever the text says.
    const hide = !structured(h) ? null : h.scope === 'batch' ? `${andList(g.map(batchName))} ${holdHide(h)}` : holdHide(h);
    const c = holdCopy(structured(h) ? h : null, g, now);
    const quiet = `${named}nothing started or merged for ${since(Math.min(...g.map((r) => r.stall.noProgress)))}`;
    const text = `${quiet}${c.what ? `: ${c.what}` : '.'} ${c.grey ? c.then : ''}`.trimEnd();
    return [g[0], { text: c.grey ? text : `${text} `, grey: c.grey, fix: c.grey ? null : c.then, hide, detail: [...new Set(g.flatMap((r) => holdDetail(r.stall)))] }];
  }));
  return { notes, shared: throttled.length ? throttleNote(throttled) : null, marked: new Set(throttled.map((r) => r.slug)) };
}

// A run holding a test slot past OVERRUN times its usual time is called out in the test-lock note.
const OVERRUN = 2;
// One amber line for each holder (suite-wait.mjs holderOf) in `queues` that has held its slot more than
// OVERRUN times its usual time: who, how long against that time, and how to stop it, which for a
// ticket's run is stopping its worker, and never names a pid.
function overrunLines(queues) {
  const seen = new Set(), out = [];
  for (const q of queues) {
    for (const h of q.holders ?? []) {
      if (!(Number.isFinite(h?.heldS) && Number.isFinite(h.expectedS) && h.expectedS > 0 && h.heldS > OVERRUN * h.expectedS)) continue;
      if (seen.has(h.pid)) continue;
      seen.add(h.pid);
      const run = slotRun(q.lock ?? 'test', h.where), repo = h.repo ? String(h.repo).split('/').pop() : null;
      out.push([[`${capital(run.name)} has had a slot for ${span(h.heldS * 1000)}; it usually takes ${span(h.expectedS * 1000)}. `, WARN],
        ...(run.ticket ? [["If it is stuck, stop its worker: ", WARN], [`node ~/.claude/desk/bin/queue.mjs stop ${run.ticket}`, BOLD], [repo ? `, in ${repo}.` : '.', WARN]]
          : [['If it is stuck, stop it in the terminal that started it.', WARN]])]);
    }
  }
  return out;
}

// The one note for every batch the test lock holds: each lock queue the passes were held on (the test
// lock or the light one, as each pass named them; a repo's suite weight picks which), at its latest
// reading, then the tickets it keeps waiting, that nothing needs doing, and an amber line for each run
// holding a slot far past its usual time.
function throttleNote(rs) {
  const latest = rs.reduce((a, r) => ((r.last ?? -Infinity) > (a.last ?? -Infinity) ? r : a));
  const s = (x) => (x === 1 ? '' : 's');
  const byLock = new Map();
  for (const r of [...rs].sort((a, b) => (a.last ?? -Infinity) - (b.last ?? -Infinity))) {
    const n = r.stall.hold.numbers ?? {};
    if (!n.stall) continue;
    for (const q of Array.isArray(n.queues) && n.queues.length ? n.queues : [{ lock: 'test', waiting: n.waiting, slots: n.slots }]) {
      if (Number.isFinite(q?.waiting) && Number.isFinite(q.slots)) byLock.set(q.lock ?? 'test', q);
    }
  }
  const qs = [...byLock.values()];
  const queue = qs.length
    ? `${andList(qs.map((q) => `${q.waiting} run${s(q.waiting)} waiting for ${q.slots} ${q.lock ?? 'test'} slot${s(q.slots)}`))}, shared by all repos.`
    : 'Each pass starts only so many test runs, shared by all repos.';
  const tickets = [...new Set(rs.flatMap((r) => r.stall.hold.tickets ?? []))];
  const over = overrunLines(qs);
  // Its detail: each repo's pass's figures, named by repo, then the runs holding the lock at the latest reading.
  const detail = [...new Set([...rs.flatMap((r) => holdDetail(r.stall, { holders: false }).map((x) => `${r.repo}: ${x}`)), ...holderItems(latest.stall.hold)])];
  return { tag: `${THROTTLE_MARK} tests queued`, sgr: GREY, hide: `${holdHide(latest.stall.hold)}${over.length ? ' overrun' : ''}`, detail,
    text: [[queue, null]],
    more: [...(tickets.length ? [[[`${andList(tickets)} start${tickets.length === 1 ? 's' : ''} when a slot frees.`, null]]] : []),
      [['Nothing to do: workers start as tests finish.', null]], ...over] };
}

// Each old desk code note, keyed by the batch it shows under. The supervisor agent runs per repo, so
// each kind (supervisor, merge driver) is one note on the first batch of a repo that has it, and where
// several repos have it, one note naming them all, on the first one's batch.
/** @type {[kind: string, one: string, many: (repos: string) => string, fix: string | null][]} */
const OLD_CODE = [
  ['supervisor', 'the supervisor runs old desk code. ', (repos) => `the supervisors of ${repos} run old desk code. `, 'Run ./install.sh in desk-skills.'],
  // The supervisor restarts its driver on the installed code by itself, so the driver's note is grey.
  ['driver', 'the merge driver runs old desk code. Nothing to do: it moves to the installed code when it next waits between loops.',
    (repos) => `the merge drivers of ${repos} run old desk code. Nothing to do: each moves to the installed code when it next waits between loops.`, null],
];
const greyNote = (tag, text) => ({ tag: `· ${tag}`, sgr: GREY, text: [[text, null]] });
// The note desk-q shows while desk is installed at another release than the one it started on:
// its code, and so its figures and rules, stay that release's until it starts again. `installed` is the
// installed commit, shortened when it is a sha; `plain`, for text that has no r key.  -> note lines
const STALE_TAG = '▲ desk';
export function staleReleaseLines(installed, { width = null, plain = false } = {}) {
  const c = String(installed);
  const text = `desk updated to ${/^[0-9a-f]{40}$/.test(c) ? c.slice(0, 7) : c} since this desk-q started: `;
  return noteLines([warnNote(STALE_TAG, text, plain ? 'run desk-q again' : 'press R to restart')], STALE_TAG.length, width);
}
// The note every screen shows while desk has waited on macOS behind main past MACOS_WAIT_NOTICE_MS
// (maintenance.mjs macosWait): how long, the reason and the shard. -> note lines, none while it has not
// or release.json cannot be read
/** @param {{ width?: number | null, now?: number, wait?: any }} [opts] */
export function macosWaitLines({ width = null, now = Date.now(), wait } = {}) {
  let w = wait;
  if (w === undefined) { try { w = macosWait({ at: now }); } catch { w = null; } }
  return w ? noteLines([warnNote(STALE_TAG, `${macosWaitText(w, now)}. `, 'needs-you has it')], STALE_TAG.length, width) : [];
}
function oldCodeNotes(shown) {
  const at = new Map();
  for (const [kind, one, many, fix] of OLD_CODE) {
    const first = new Map();
    for (const r of shown) if (r.stall?.oldCode?.[kind] && !first.has(r.slug)) first.set(r.slug, r);
    const rs = [...first.values()];
    if (!rs.length) continue;
    const make = fix ? (tag, text) => warnNote(`▲ ${tag}`, text, fix) : greyNote;
    const note = rs.length === 1 ? make(rs[0].repo, one) : make('desk code', many(andList(rs.map((r) => r.repo))));
    at.set(rs[0], [...(at.get(rs[0]) ?? []), note]);
  }
  return at;
}

// The amber notes for a batch that runs but does not move, each with its fix where there is one.
// `quiet` is quietNotes's, whose `notes` say which batch carries its repo's no-progress note, and `old`
// oldCodeNotes's, which batch carries the old desk code notes, and `drivers` which batch carries its
// repo's stopped merge driver note: the driver is the repo's, so it is one note. With `allOut`, Home's note on the
// Claude default's limit stands for the batch's hold on it. A merge driver stopped with no reason is
// grey for DRIVER_WAIT_MS, while the supervisor's next round can start it again, then amber with its log.
const BASE_FIX_WAIT_PASSES = 3;
// The structured holds that stop every start in a batch, a base fix's included, as holdCopy words them.
const SPAWN_HOLDS = new Set(['memory', 'harm', 'maintenance', 'concurrency', 'usage', 'budget', 'health', 'config']);
const DRIVER_WAIT_MS = 5 * 60e3;
const RESTARTS = 'Nothing to do: the supervisor starts it again once a PR is ready to merge.';
const logCmd = (r, file) => `tail -n 40 ${tildeOf(join(r.stateDir, file))}`;
const TRY_STATE = { starting: 'is starting', waiting: 'waits for a worker slot', running: 'is resolving it' };
// A base sync a fix try holds (pass/batch-base.mjs base_sync_failing `f`), in one sentence; `when` is
// the time it began, as the caller writes times.
export function baseFailingText(f, when = null) {
  return `${f.base} has not synced with ${f.source ?? 'the default branch'}${when ? ` since ${when}` : ''}: ` +
    `${f.what ?? 'conflict fix'} try ${f.try ?? '?'} of ${f.of ?? '?'} ${TRY_STATE[f.state] ?? 'has it'}. Nothing to do: the base syncs once the try pushes.`;
}
// A red base's repair that has waited past the pass interval to start, in red: the merge driver merges
// nothing into the base until it lands (queue-states.mjs repairWaitLine).
export function repairWaitNotes(r, now = Date.now()) {
  const line = repairWaitLine(r.q?.base_red, now);
  return line ? [{ tag: `▲ ${r.repo}`, sgr: FAIL, text: [[`${r.batch != null ? `${batchName(r)}: ` : ''}${line}`, null]] }] : [];
}

function stallNotes(r, quiet, old, drivers, allOut = false, now = Date.now()) {
  const s = r.stall, tag = `▲ ${r.repo}`;
  if (!s) return [];
  const note = (text, fix) => warnNote(tag, text, fix);
  const logNote = (text, file) => ({ ...note(text), more: [[['Its log says why:', null]]], cmd: logCmd(r, file) });
  const out = [];
  const u = allOut ? null : usageHoldOf(r);
  if (u) out.push(note(`${u}. `, 'Press 6 to switch subscription and lift it sooner.'));
  const q = quiet.notes.get(r);
  if (q) out.push({ ...(q.grey ? greyNote(r.repo, q.text) : note(q.text, q.fix)), ...(q.hide ? { hide: q.hide } : {}), detail: q.detail });
  // A base conflict fix that has waited BASE_FIX_WAIT_PASSES passes in a row to start (base-fix.mjs
  // notStarted), with no fix worker running, and why the last pass did not start it, in plain words.
  const bs = r.q?.base_fix?.start;
  if (bs && (bs.passes ?? 0) >= BASE_FIX_WAIT_PASSES && !r.q.base_fix.running) {
    const what = `${r.batch != null ? `${batchName(r)}: ` : ''}${r.q.base ?? 'the base'}'s ${bs.check ? 'failing check' : 'conflict'} fix has waited to start${bs.since ? ` since ${clock(bs.since)}` : ''}`;
    const why = String(bs.why ?? '');
    // A hold on every start in the batch keeps the fix waiting too, and says why as its own note does.
    // A pass with no ticket to start records no structured hold, so the fix's own reason, where it is
    // such a hold's words, is read as that hold.
    const spawnHold = (x) => (structured(x) && SPAWN_HOLDS.has(x.cause) ? x : null);
    const h = ((x) => (x ? holdCopy(x, [r], now) : null))(spawnHold(s.hold) ?? (/^memory( harm)?:/.test(why) ? null : spawnHold(heldHoldOf(why))));
    // Below START_TRIES_MAX failed starts the pass tries again by itself; from it, the fix is the person's.
    if ((bs.failed ?? 0) >= START_TRIES_MAX) out.push(note(`${what}: its worker failed to start. `, 'Run /desk-needs-you in a Claude session.'));
    else if (/^no Claude login/.test(why)) out.push(note(`${what}: no signed-in Claude login may start it. `, 'Press 6 to switch subscription.'));
    else if (h) out.push(h.grey ? greyNote(r.repo, `${what}: ${h.what} ${h.then}`) : note(`${what}: ${h.what} `, h.then));
    else if (/^memory( harm)?:/.test(why)) out.push(greyNote(r.repo, `${what}: the computer is low on memory. Nothing to do: it starts once memory frees up.`));
    else if ((bs.failed ?? 0) > 0) out.push(greyNote(r.repo, `${what}: its worker has failed to start. Nothing to do: the next pass tries again.`));
    // The repo's §3b cap, shared by its batches (borrow.mjs repoBudget, whose line opens with the count):
    // say so, not that "every worker" is busy. The no-lock hold (pass/eligibility.mjs) is not the cap.
    else if (/^repo workers: \d/.test(why)) out.push(greyNote(r.repo, `${what}: this repo's worker cap was full or kept for its other batches at the last pass. Nothing to do: it starts once a slot is free.`));
    else out.push(greyNote(r.repo, `${what}: every worker it may use is busy. Nothing to do: it starts once one is free.`));
    // Its detail is the pass's own words for why it waited.
    out.at(-1).detail = clauses(why).map(tildeOf);
  } else if (r.q?.base_sync_failing?.base && !r.q.base_sync_stuck) {
    // A base sync a fix try holds, from the pass that first met it: nobody's yet, so grey.
    const f = r.q.base_sync_failing;
    out.push({ ...greyNote(r.repo, `${r.batch != null ? `${batchName(r)}: ` : ''}${baseFailingText(f, f.since ? clock(f.since) : null)}`), detail: [tildeOf(String(f.why ?? ''))] });
  }
  if (s.sessionToo) out.push(note('a session is also running this supervised batch. Close the session, or run: ', `desk-q ${r.repo} supervisor off`));
  if (s.driver && drivers.get(r.slug) === r) {
    const d = s.driver, at = d.at == null ? '' : ` at ${clock(d.at)}`;
    if (d.code === 143) out.push(greyNote(r.repo, `the merge driver was stopped${at} and has not started again yet. ${RESTARTS}`));
    else if (d.reason == null) {
      out.push(d.at != null && now - d.at < DRIVER_WAIT_MS ? greyNote(r.repo, `the merge driver stopped${at} without saying why. ${RESTARTS}`)
        : logNote(`the merge driver stopped${at} without saying why, and has not started again.`, 'merge-driver.log'));
    } else {
      const what = d.start ? 'the merge driver could not start' : `the merge driver stopped${at}`;
      const reason = d.reason.replace(/^FAIL:\s*/, '').replace(/\.$/, '');
      if (/signed out/i.test(reason)) out.push(note(`${what}: ${reason}. `, 'Run gh auth login.'));
      else out.push(logNote(`${what}: ${reason}.`, d.start ? 'supervisor.log' : 'merge-driver.log'));
    }
  }
  out.push(...(old.get(r) ?? []));
  return out;
}

// The overview's notes, one per line under a grey "note": a glyph and what it names in its colour,
// then the text. A note's `more` are further lines of text, each starting a line of its own, and its
// `cmd` a command to copy, last, bold, on a line of its own that is never wrapped.
// With `width`, a note's text wraps between words, each further line indented under its first. A note
// with no tag starts its text where the tag would.
// Where the tags leave the text under 12 columns, or under its longest word, each tag takes a line of
// its own, its text under it.
// With `details` false, a note with a `detail` (its raw items: the pass's own words, holders, commands)
// ends with DETAILS_HINT at the right edge; with it true, each item is a line of its own under the
// note, wrapped between words. With it null, as off the terminal, neither shows.
const DETAILS_HINT = 'd details';
function noteLines(notes, w, width = null, { details = null } = {}) {
  const lead = 4 + 2 + w + 1;
  // Shown detail items count too, each word with the 2 columns their wrap keeps back.
  const words = notes.flatMap((n) => [n.text, ...(n.more ?? [])]).flat().flatMap(([s]) => s.split(' ')).map((x) => x.length);
  const items = details ? notes.flatMap((n) => n.detail ?? []).flatMap((s) => s.split(' ')).map((x) => x.length + 2) : [];
  const under = width != null && width - lead < Math.max(12, ...words, ...items);
  const ind = under ? 6 : lead;
  const wrap = (segs, by = 0) => (width == null ? [segs] : wrapSegs(segs, Math.max(12, width - ind - by)));
  return notes.flatMap((n, i) => {
    const head = [[i ? '    ' : 'note', GREY], ['  ', null]];
    const tag = n.tag == null ? head : [...head, [under ? n.tag : pad(n.tag, w + 1), n.sgr]];
    const own = under && n.tag != null;
    const out = [
      ...(own ? [segLine(tag)] : []),
      ...[n.text, ...(n.more ?? [])].flatMap((segs) => wrap(segs)).map((text, j) => segLine(j || own ? [[' '.repeat(ind), null], ...text] : [...tag, ...text])),
      ...(n.cmd ? [{ ...segLine([[' '.repeat(ind), null], [n.cmd, BOLD]]), whole: true }] : []),
    ];
    if (details == null || !n.detail?.length) return out;
    // The hint goes at the end of the note's last line where it fits beside it, never on a command
    // to copy, else on a line of its own.
    const last = out.at(-1), room = width == null ? 2 : width - last.line.length - DETAILS_HINT.length;
    if (!last.whole && room >= 2) out[out.length - 1] = segLine([...last.segs, [' '.repeat(room), null], [DETAILS_HINT, DIM]]);
    else out.push(segLine([[' '.repeat(Math.max(ind, (width ?? 0) - DETAILS_HINT.length)), null], [DETAILS_HINT, DIM]]));
    if (details) out.push(...n.detail.flatMap((item) => wrap([[item, GREY]], 2).map((segs, j) => segLine([[' '.repeat(ind + (j ? 2 : 0)), null], ...segs]))));
    return out;
  });
}

// Coloured runs broken between words into lines of at most `w` columns, each word keeping its run's
// colour. A word longer than a whole line is broken where the line ends, so no character is cut off.
export function wrapSegs(segs, w) {
  const out = [[]];
  let len = 0;
  const put = (s, k) => {
    const line = out.at(-1);
    if (line.length && line.at(-1)[1] === k) line.at(-1)[0] += s; else line.push([s, k]);
    len += s.length;
  };
  for (const [s, k] of segs) {
    for (let word of s.split(/(?<= )/)) {
      if (len && len + word.trimEnd().length > w) { out.push([]); len = 0; }
      if (!len && !word.trim()) continue;
      while (word.trimEnd().length > w - len) { const n = w - len; put(word.slice(0, n), k); word = word.slice(n); out.push([]); len = 0; }
      if (word) put(word, k);
    }
  }
  return out;
}

// ---- Home's hidden warnings ----------------------------------------------------------------------
// The ▲ notes hidden on Home with h, one file per computer: { hidden: { <noteKey>: <ISO time hidden> } }.
// A note is known by its tag and its wording with each clock time (and its weekday), duration and amount
// in it masked, so those moving on keep it hidden while new wording shows it again. Any other number, a
// batch, a port, a ticket or a PR, is wording: a note naming another one is another warning. Each shows
// again HIDE_MS after it was hidden, so a fault that lasts cannot stay out of sight. A note made from a
// pass's structured hold carries its own `hide`, its cause and scope, and is known by its tag and that
// alone, so its holders and queue counts moving on keep it hidden too; such a note can be hidden
// whatever its tag.
export const HIDE_MS = DAY;
export const hiddenWarningsFile = () => join(process.env.HOME || homedir(), '.desk-autopilot', 'machine', 'hidden-warnings.json');
const isWarning = (n) => n.hide != null || (typeof n.tag === 'string' && n.tag.startsWith('▲'));
const FIGURE = /\$\d[\d,]*(?:\.\d+)?|(?:\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) )?\b\d{1,2}:\d{2}\b|\b\d+(?:\.\d+)?\s?(?:%|(?:ms|mins?|GiB|GB|MB|KB|[smhdwk])\b)/g;
export function noteKey(n) {
  if (n.hide != null) return `${n.tag} ${n.hide}`;
  const words = [n.text, ...(n.more ?? [])].flatMap((segs) => segs.map(([s]) => s)).join('') + (n.cmd ?? '');
  return `${n.tag} ${words.replace(FIGURE, '#').replace(/#(?:\s+#)+/g, '#').replace(/\s+/g, ' ').trim()}`;
}
// The notes still hidden at `now`, each key to when it was hidden.   -> Map
export function readHidden(now = Date.now(), file = hiddenWarningsFile()) {
  const h = readJson(file)?.hidden;
  if (!h || typeof h !== 'object') return new Map();
  return new Map(Object.entries(h).map(([k, at]) => /** @type {[string, number]} */ ([k, Date.parse(String(at))])).filter(([, at]) => Number.isFinite(at) && now - at < HIDE_MS));
}
export const writeHidden = (hidden, file = hiddenWarningsFile()) =>
  writeJsonAtomic(file, { hidden: Object.fromEntries([...hidden].map(([k, at]) => [k, new Date(at).toISOString()])) });
// Home's notes less those `hidden` holds, one grey line counting them where the first was.
export function withoutHidden(notes, hidden) {
  const off = hidden ? notes.filter((n) => isWarning(n) && hidden.has(noteKey(n))) : [];
  if (!off.length) return notes;
  const out = notes.filter((n) => !off.includes(n));
  out.splice(notes.indexOf(off[0]), 0, { tag: null, sgr: GREY, text: [[`${off.length} warning${off.length === 1 ? '' : 's'} hidden until tomorrow · H to show`, GREY]] });
  return out;
}

// The note for a session-run batch the repo sets to the supervisor: running, the session that runs
// it, that the supervisor takes it over once that session runs no pass for two intervals
// (supervisor.mjs takeOver), and the command that hands it over now; stopped, how to resume it, which
// hands it over.
const handOverCmd = (r) => `node ~/.claude/desk/bin/queue.mjs${r.batch ? ` --batch ${r.batch}` : ''} set-batch supervised=true`;
function handOverNote(r) {
  const who = r.loop ?? r.session;
  if (r.live) {
    return { ...greyNote(r.repo, `set to the supervisor, but ${who ? `session ${who}` : 'a session'} runs this batch. The supervisor takes it over once that session runs no pass for two intervals. To hand it over now, run in ${r.name}:`), cmd: handOverCmd(r) };
  }
  return warnNote(`▲ ${r.repo}`, `${r.last == null ? 'no pass yet' : 'passes stopped'}. To resume: run /desk-autopilot in ${r.repo}; it hands the batch to the supervisor.`);
}

const needsYouSkill = () => existsSync(join(skillsDir(), 'desk-needs-you', 'SKILL.md'));
// Home's NEEDS YOU count for a repo row: needsCount's, plus the lease trial's question and the wait on
// macOS, which are the machine's and counted once, in the row /desk-needs-you lists each under, live or
// put off as it lists it. Each row is counted once per call of this, so the header, the table, the key
// line and the JSON drawn from one call agree. -> (r) -> needsCount's figures
function homeNeeds(repos, now) {
  const machine = [leaseTrialCount(repos, now), macosWaitCount(repos, now)].filter(Boolean);
  const seen = new Map();
  return (r) => {
    if (!seen.has(r.slug)) {
      seen.set(r.slug, machine.filter((m) => m.slug === r.slug).reduce((c, m) => ({ ...c, shown: c.shown + m.shown, putOff: c.putOff + m.putOff }), needsCount(r)));
    }
    return seen.get(r.slug);
  };
}

// Every repo's header: a band for each batch no pass can run, what needs the user in each repo, the
// machine, then usage.
function overviewHead(repos, list, { now = Date.now(), solid = false, avail = availableGiB(), cap = machineCap(), gate = gateGiB(repos), perWorker = workerGB(), pinUsage = false, levers = null, count = needsCount } = {}) {
  const running = machineRunning(repos);
  const each = byRepo(list);
  return [...list.flatMap(bandsOf), needsLine(each, now, count), machineLine(running, cap, headroom({ running, cap, avail, gate, perWorker }), avail, machineDrivers(repos, now), machineMemory(repos, { cap })), ...(levers ? [levers] : []),
    ...(pinUsage ? [] : usageLines(usageOf(repos, now, each), { now, solid }))];
}

// Home's RUNS ON column, shown with more than one Claude subscription here: a repo's subscription email,
// or a dash when its row cannot be read.   -> ((slug) -> text) | null
const R_RUNS_HOME = 9;
function runsOnOf(claude) {
  if (!claude || claude.n <= 1) return null;
  return (slug) => subLabel(claude.bySlug.get(slug)) ?? '—';
}

// Home's table, widest first. With a `width` it sheds what it can until a row fits: the "ready with
// no free slot" count moves into the notes, LAST PASS and ALL DONE BY narrow to their longest cells,
// then DONE goes, then MERGING, whose counts move into the notes, then RUNS ON (`runsW` wide, or none),
// then WORKERS reads "8/12 cap 12". A row still too wide is cut at a whole cell (cutCells).
// DONE counts merged tickets only. NEEDS YOU is needsCount's, the count /desk-needs-you lists, with any
// put off after it, and widens to fit.
/** @type {[head: string, group: string, width: number][]} */
const NUM_COLS = [['RUN', 'running', 4], ['READY', 'ready', 7], ['MERGING', 'merging', 9], ['WAIT', 'waiting', 6], ['NEEDS YOU', 'needs', 11], ['DONE', 'done', 6]];
const needsCell = ({ shown, putOff }) => `${shown}${putOff ? ` (+${putOff} put off)` : ''}`;
function homeLayout(list, w, width, now, checkin, needs, runsW = null) {
  const ok = list.filter((r) => !r.error);
  const needsW = Math.max(11, ...ok.map((r) => needsCell(needs.get(r)).length + 2));
  const numCols = NUM_COLS.map((c) => /** @type {typeof c} */ (c[1] === 'needs' ? [c[0], c[1], needsW] : c));
  const workers = (r, slot, compact) => (compact ? `  ${r.workers == null ? '—' : workersText(r, true)} ${capText(r, true)}`
    : `  ${r.workers == null ? '—' : workersText(r)} · ${capText(r)}${slot && unslotted(r) > 0 ? ` · ${unslotted(r)} ready with no free slot` : ''}${slot && triagingText(r) ? ` · ${triagingText(r)}` : ''}`);
  const lastFit = Math.max(24, ...ok.map((r) => lastPass(r, now)[0].length + 2)), qdFit = Math.max(12, ...ok.map((r) => queueDone(r, now, checkin).length));
  const wide = { lastW: LAST_W, qdW: QD_W, drop: [], runsW }, fit = { lastW: lastFit, qdW: qdFit, slot: false, runsW };
  /** @type {{ lastW: number, qdW: number, drop: string[], runsW: any, slot: boolean, compact?: boolean }[]} */
  const steps = [{ ...wide, slot: true }, { ...wide, slot: false }, { ...fit, drop: [] }, { ...fit, drop: ['DONE'] }, { ...fit, drop: ['DONE', 'MERGING'] },
    ...(runsW ? [{ ...fit, drop: ['DONE', 'MERGING'], runsW: null }] : [])];
  steps.push({ ...steps.at(-1), compact: true });
  const span = (l) => 2 + w + (l.runsW ?? 0) + l.lastW + numCols.filter(([h]) => !l.drop.includes(h)).reduce((a, c) => a + c[2], 0) + 2 + l.qdW;
  const fits = (l) => span(l) + Math.max(9, ...ok.map((r) => workers(r, l.slot, l.compact).length)) <= width;
  const l = width == null ? steps[0] : steps.find(fits) ?? steps.at(-1);
  return { ...l, cols: numCols.filter(([h]) => !l.drop.includes(h)), workers: (r) => workers(r, l.slot, l.compact) };
}

// Cells cut to `width` at the last whole cell that leaves room for " …", so no cell shows in part.
function cutCells(cells, width) {
  if (width == null || cells.reduce((a, [s]) => a + s.length, 0) <= width) return cells;
  const out = [];
  let len = 0;
  for (const [s, k] of cells) {
    if (len + s.trimEnd().length + 2 > width) break;
    out.push([s, k]);
    len += s.length;
  }
  if (out.length) out.at(-1)[0] = out.at(-1)[0].trimEnd();
  return [...out, [' …', null]];
}
const cutLine = (cells, width) => cutCells(cells.map((s) => [s, null]), width).map(([s]) => s).join('');
// A row's cells, each a list of coloured runs, cut to `width` as cutCells cuts, so no cell shows in
// part; the runs, flat.
function cutRuns(cells, width) {
  const out = cutCells(cells.map((c) => [c.map(([s]) => s).join(''), c]), width);
  if (out.at(-1)?.[0] !== ' …') return cells.flat();
  const kept = out.slice(0, -1).flatMap(([, c]) => c.map(([s, k]) => [s, k]));
  if (kept.length) kept.at(-1)[0] = kept.at(-1)[0].trimEnd();
  return [...kept, [' …', null]];
}
// A line's coloured runs cut to `width` at a whole field. A field starts at a run that opens with a
// blank (a gap, or a " │ " or " · " separator), so a label and its figure ("kept " and "3") go
// together and no separator is left before the " …".
function fitRuns(segs, width) {
  const fields = [];
  for (const [s, k] of segs) { if (!fields.length || /^\s/.test(s)) fields.push([]); fields.at(-1).push([s, k]); }
  return cutRuns(fields, width);
}

// A ticket whose own PR has been in conflict or failing checks for RED_PR_WAIT_MS while its fix try waits
// to start, or to carry on where its worker stopped and it waits for one again, timed from when the pass
// gave it that try: home names each one and its wait, so a PR that only needs finishing is not seen only
// in the spawn order. -> [{ key, pr, red, ms, waits: 'to start' | 'to carry on' }], longest first
export const RED_PR_WAIT_MS = 2 * 3_600_000;
export function redPrWaits(r, now = Date.now()) {
  const out = [];
  for (const x of r.rows ?? []) {
    const t = x.t, f = t.fix;
    if (!f || f.finished || f.pr == null || ['running', 'done', 'failed', 'parked'].includes(t.state)) continue;
    const s = Number(t.pr_status?.pr) === Number(f.pr) ? t.pr_status : null;
    const red = s ? (prInConflict(s) ? 'in conflict' : (s.checks ?? []).some(checkFailed) ? 'failing checks' : null)
      : f.kind === 'conflict' ? 'in conflict' : f.kind === 'checks' ? 'failing checks' : null;
    const ms = now - Date.parse(f.at ?? '');
    if (red && ms >= RED_PR_WAIT_MS) out.push({ key: t.key, pr: f.pr, red, ms, waits: f.started ? 'to carry on' : 'to start' });
  }
  return out.sort((a, b) => b.ms - a.ms);
}

/** @param {any[]} repos @param {{ all?: boolean, now?: number, avail?: number, cap?: number | null, gate?: number, perWorker?: number, interactive?: boolean, checkin?: boolean, width?: number | null, badge?: string, pinUsage?: boolean, costs?: any, cache?: any, hidden?: Map<string, number> | null, details?: boolean | null, count?: (r: any) => ReturnType<typeof needsCount>, broken?: string[] | null, leversAt?: string | null }} [opts] */
function overviewParts(repos, { all = false, now = Date.now(), avail = availableGiB(), cap = machineCap(), gate = gateGiB(repos), perWorker = workerGB(), interactive = false, checkin = false, width = null, badge = '', pinUsage = false, costs, cache, hidden = null, details = null, count: needOf = homeNeeds(repos, now), broken = null, leversAt } = {}) {
  // One row per repo, adding up its batches on screen.
  const shown = shownRepos(repos, all), list = byRepo(shown);
  const cost = homeCost({ costs, cache });
  const none = repos.filter((r) => !repos.some((x) => x.slug === r.slug && hasBatch(x)));
  // REPO fits the names with a row; with a width, only those on screen.
  const w = Math.max(14, ...(width == null ? repos : [...list, ...(all ? none : [])]).map((r) => r.repo.length + 2));
  const needs = new Map(list.filter((r) => !r.error).map((r) => [r, needOf(r)]));
  const claude = loginsNow(repos, now)?.claude;
  const runsOn = runsOnOf(claude);
  const lay = homeLayout(list, w, width, now, checkin, needs, runsOn && Math.max(R_RUNS_HOME, ...[...list, ...(all ? none : [])].map((r) => runsOn(r.slug).length + 2)));
  // RUNS ON's cell, empty while the column is not shown.
  const runs = (r) => (!lay.runsW ? ['', null] : ((t) => [pad(t, lay.runsW), t === '—' ? GREY : null])(runsOn(r.slug)));
  const head = [
    ...overviewHead(repos, shown, { now, solid: interactive && !process.env.NO_COLOR, avail, cap, gate, perWorker, pinUsage, levers: leversLine(pageState({ now }), now, width, { personHeld: shown.some(personHeld), origin: leversAt }), count: needOf }),
    '',
    bold(cutLine([`  ${pad('REPO', w)}`, lay.runsW ? pad('RUNS ON', lay.runsW) : '', pad('LAST PASS', lay.lastW), ...lay.cols.map(([h, , cw]) => rpad(h, cw)), `  ${pad('ALL DONE BY', lay.qdW)}`, '  WORKERS'], width)),
  ];
  const rows = [], foot = [];
  const row = (r, line) => rows.push({ id: r.id, line, open: { kind: 'repo', slug: r.id } });
  const readable = shown.filter((r) => !r.error), quiet = quietNotes(readable, now), old = oldCodeNotes(readable);
  // The test-lock note's mark shows only while the note does: hidden with h, nothing would explain it.
  const marks = quiet.shared && !hidden?.has(noteKey(quiet.shared));
  for (const r of list) {
    if (r.error) { row(r, `  ${pad(r.name, w)}${runs(r)[0]}queue unreadable: ${r.error}`); continue; }
    const [last, lastSgr] = lastPass(r, now);
    // Each state count in its state's colour, a zero dim; DONE in the text colour. While the test-lock
    // note shows, WAIT's last column is its mark on each row it names, so every count still lines up.
    const n = ([, k, cw]) => {
      if (k === 'needs') { const y = needs.get(r); return [[rpad(needsCell(y), cw), y.shown ? STATE_SGR.needs : DIM]]; }
      const c = k === 'done' ? r.done : k === 'waiting' ? waitingCount(r, needs.get(r)) : count(r, k), sgr = c ? (k === 'done' ? null : STATE_SGR[k]) : DIM;
      if (k !== 'waiting' || !marks) return [[rpad(c, cw), sgr]];
      return [[rpad(c, cw - 1), sgr], quiet.marked.has(r.slug) ? [THROTTLE_MARK, quiet.shared.sgr] : [' ', null]];
    };
    const qd = queueDone(r, now, checkin);
    rows.push(segRow(r.id, cutCells([[`  ${pad(r.name, w)}`, null], runs(r), [pad(last, lay.lastW), lastSgr], ...lay.cols.flatMap(n),
      ['  ', null], [pad(qd, lay.qdW), ['passes stopped', 'no history'].includes(qd) ? DIM : null], [lay.workers(r), null]], width), { kind: 'repo', slug: r.id }));
  }
  if (all) for (const r of none) row(r, cutLine([`  ${pad(r.name, w)}`, runs(r)[0], pad('no batch', lay.lastW + lay.cols.reduce((a, c) => a + c[2], 0) + 2 + lay.qdW), `  cap ${r.cap}`], width));
  if (!list.length && !(all && none.length)) foot.push('  No batch is live, and no quiet batch needs you.');
  if (!all && none.length) {
    const more = `${none.length} more set up with no batch: ${none.map((r) => r.name).join(', ')}. ${interactive ? 'Press a to list them.' : 'desk-q --all lists them.'}`;
    foot.push('', ...(width == null ? [[[more, DIM]]] : wrapSegs([[more, DIM]], Math.max(12, width - 2))).map((segs) => segLine([['  ', null], ...segs])));
  }
  const drivers = new Map();
  for (const r of readable) if (r.stall?.driver && !drivers.has(r.slug)) drivers.set(r.slug, r);
  const out = claude?.limit ? claude : null;
  const leases = leaseNotes(repos, now);
  const notes = [...(out ? [defaultOutNote(out, now)] : []), ...leases.warn, ...list.flatMap((r) => (r.unreadable ?? []).map((b) => warnNote(`▲ ${r.name}`, unreadableText(b)))),
    ...(quiet.shared ? [quiet.shared] : []), ...readable.flatMap((r) => repairWaitNotes(r, now)), ...readable.flatMap((r) => stallNotes(r, quiet, old, drivers, !!out && out.follows(r.slug), now)), ...shown.filter((r) => !r.error && handsOver(r) && (r.live || unfinished(r))).map(handOverNote)];
  // GitHub's page change pauses every repo's uploads, so it is one note for the machine, not one per PR.
  const pause = uploadPause();
  if (pause) notes.unshift(warnNote('▲ uploads', uploadPauseText(pause)));
  // Each outside program a key runs that cannot run here (keysBroken), in red and first.
  notes.unshift(...(broken ?? []).map((text) => ({ tag: '✕ keys', sgr: FAIL, text: [[text, FAIL]] })));
  const seen = new Set();
  // Ports are claimed per repo, so each repo is checked once, as its standing batch.
  const standing = repos.filter((r) => !r.batch);
  for (const r of standing) {
    for (const c of portClashes(r.claim, standing.map((x) => x.claim))) {
      const o = standing.find((x) => x.slug === c.slug);
      const pair = [r.name, o.name].sort();
      if (seen.has(pair.join())) continue;
      seen.add(pair.join());
      notes.push(warnNote('▲ ports', `${pair.join(' + ')} both use ports ${Math.max(r.claim.port, c.port)}–${Math.min(r.claim.last, c.last)}. Two batches there at once can get the same worker port.`));
    }
  }
  notes.push(...cost.notes);
  // What a narrow table left out: merging counts, in cyan, then ready tickets with no free slot.
  const ok = list.filter((r) => !r.error);
  // A row whose WAIT is all behind one ticket says which.
  for (const r of ok) { const c = waitCause(r, needs.get(r)); if (c) notes.push({ tag: `· ${r.name}`, sgr: STATE_SGR.waiting, text: [[`${c}.`, null]] }); }
  for (const r of ok) {
    for (const w of redPrWaits(r, now)) notes.push({ tag: `· ${r.name}`, sgr: STATE_SGR.waiting, text: [[`${w.key}'s PR #${w.pr} has been ${w.red} for ${span(w.ms)}, its fix try waiting ${w.waits}.`, null]] });
  }
  if (lay.drop.includes('MERGING')) {
    for (const r of ok.filter((x) => count(x, 'merging'))) {
      const m = count(r, 'merging');
      notes.push({ tag: `▸ ${r.name}`, sgr: STATE_SGR.merging, text: [[`${m} PR${m === 1 ? '' : 's'} merging. Its screen lists ${m === 1 ? 'it' : 'them'}.`, null]] });
    }
  }
  if (!lay.slot) for (const r of ok.filter((x) => triagingText(x))) notes.push({ tag: `  ${r.name}`, sgr: GREY, text: [[`${capital(triagingText(r))}: the batch admits ${r.triaging.length + (r.triageWaits?.length ?? 0) === 1 ? 'it' : 'them'} once triage finishes.`, null]] });
  if (!lay.slot) for (const r of ok.filter((x) => unslotted(x) > 0)) notes.push({ tag: `  ${r.name}`, sgr: GREY, text: [[`${unslotted(r)} ready with no free slot: ${unslotted(r) === 1 ? 'it starts' : 'they start'} as its running workers finish.`, null]] });
  // The ready tickets a free slot starts name that wait, whatever the table's width.
  for (const r of ok.filter((x) => nextPassReady(x) > 0)) notes.push({ tag: `  ${r.name}`, sgr: GREY, text: [[`${nextPassReady(r)} ready with a free slot: ${nextPassReady(r) === 1 ? 'it starts' : 'they start'} at the ${nextPassAt(r)}.`, null]] });
  notes.push(...leases.trial);
  const you = [...needs.values()].reduce((a, y) => a + y.shown, 0);
  if (you && needsYouSkill()) notes.push({ tag: '◆ needs you', sgr: YOU, text: [['/desk-needs-you', BOLD], [`, in a Claude session, asks you about ${you === 1 ? 'the 1 ticket' : `all ${you}`}.`, null]] });
  const unset = new Set(repos.filter((r) => r.run?.unset).map((r) => r.slug)).size;
  if (unset) {
    notes.push({ tag: '  setup', sgr: GREY, text: [[`${unset} repo${unset === 1 ? ' has' : 's have'} no "Batches run by" setting, so /desk-autopilot hands ${unset === 1 ? 'its batches' : 'their batches'} to the supervisor. `, GREY],
      ['/desk-setup', BOLD], [' sets it.', GREY]] });
  }
  if (badge) notes.push({ tag: '  dates', sgr: GREY, text: [[badge, null]] });
  // `warnings` keys every ▲ note, hidden or not, for h to hide.
  const warnings = notes.filter(isWarning).map(noteKey);
  const kept = withoutHidden(notes, hidden);
  if (kept.length) foot.push('', ...noteLines(kept, w, width, { details }));
  return { head, rows, foot, warnings, detailed: kept.some((n) => n.detail?.length) };
}

// Leases reach the Queue view only as notes: a ▲ note for each lease whose holder stopped checking in
// (alive, past its expiry; never a slot's, which nothing renews), with the command that frees it, tagged with the holder's repo; a ▲ note
// when the store or log cannot be read; and, for each kind on trial (shadow) that let a clash through
// in the last 24 hours, one grey note naming the latest. Healthy leases show nothing: desk-env lease
// list is the full table. It only reads: lapsing and freeing a lease stay with desk-env lease.
// -> { warn, trial }, the ▲ notes and the grey ones.
const LEASE_ENV = { psRows, machineValue };
function leaseNotes(repos, now) {
  const warn = [], trial = [];
  const broken = (e, reset) => warn.push(e instanceof LeaseStoreError
    ? { tag: '▲ leases', sgr: WARN, text: [[`${capital(printable(e.message))}.`, null]], ...(reset ? { more: [[['Move it aside and start an empty one:', null]]], cmd: RESET_COMMAND } : {}) }
    : warnNote('▲ leases', `The leases could not be read: ${printable(String(e?.message ?? e))}.`));
  try {
    for (const l of heldFile(['lease store'], () => peek({ env: LEASE_ENV, now: () => now })).filter((x) => overdue(x, now))) warn.push(stuckNote(l, repos, now));
  } catch (e) { broken(e, true); }
  let log;
  try { log = heldFile(['lease log'], () => readLog()); } catch (e) { broken(e, false); return { warn, trial }; }
  const t = trialOf(log);
  for (const k of LEASE_KINDS) {
    let mode;
    try { ({ mode } = kindMode(k, LEASE_ENV)); } catch { mode = null; }
    const today = mode === 'shadow' ? log.clashes.filter((e) => e.kind === k && now - Date.parse(e.at) < 86_400_000 && Date.parse(e.at) <= now) : [];
    if (!today.length) continue;
    const e = today.at(-1);
    const held = (e.holders ?? []).map((h) => leaseHolder(h.kind ?? e.kind, h.label).name);
    const who = held.length ? `${held[0]}${held.length > 1 ? ` and ${held.length - 1} other${held.length > 2 ? 's' : ''}` : ''}` : 'another holder';
    trial.push({ tag: '  leases', sgr: GREY, text: [[`${today.length} clash${today.length === 1 ? '' : 'es'} today: ${leaseHolder(e.kind, e.label).name} was given ${leaseThing(e.kind, e.key, e.units)} while ${who} held it, at ${clock(Date.parse(e.at))}.`, null]],
      more: [[[`Leases are on trial, so it went through.${t ? ` The trial ${t.ends > now ? 'ends' : 'ended'} ${dmy(t.ends)}.` : ''}`, null]]] });
  }
  const heavy = heaviestRuns(log.peaks, now);
  if (heavy) trial.push({ tag: '  memory', sgr: GREY, text: [[heavy, null]] });
  return { warn, trial };
}

// The three locked runs of the last 24 hours that took the guest's memory highest (readLog's peaks),
// as one sentence, then the latest test run whose Jest workers went over its test cap, or null with none.
export function heaviestRuns(peaks, now) {
  const today = (peaks ?? []).filter((e) => now - Date.parse(e.at) < 86_400_000 && Date.parse(e.at) <= now);
  const top = [...today].sort((a, b) => b.peak_rss_gb - a.peak_rss_gb).slice(0, 3);
  if (!top.length) return null;
  const who = (e) => e.ticket ?? (e.worktree ? basename(e.worktree) : 'a session');
  const over = today.filter((e) => e.jest_cap && e.jest_workers > e.jest_cap);
  const last = over.at(-1);
  const more = over.length > 1 ? ` (${over.length} runs today)` : '';
  const capNote = last ? ` ${who(last)}'s test run at ${clock(Date.parse(last.at))} ran ${last.jest_workers} Jest workers against a cap of ${last.jest_cap}${more}.` : '';
  return `Heaviest locked runs today: ${top.map((e) => `${who(e)} ${SLOT_RUN[e.step] ?? e.step} ${e.peak_rss_gb} GB at ${clock(Date.parse(e.at))}`).join(', ')}.${capNote}`;
}

// A stuck lease's note: who holds what, since when it stopped checking in, and the command that frees it.
function stuckNote(l, repos, now) {
  const h = leaseHolder(l.kind, l.label);
  const repo = h.repo ? repos.find((r) => r.slug.toLowerCase() === slugOf(h.repo))?.name ?? h.repo.split('/').pop() : null;
  const who = h.worker ? `${h.name}'s worker` : capital(h.name);
  const what = l.kind === 'port' ? 'the port' : 'it';
  return { tag: `▲ ${repo ?? 'leases'}`, sgr: WARN,
    text: [[`${who} holds ${leaseThing(l.kind, l.key, l.units)} but stopped checking in ${span(now - Date.parse(l.expires))} ago.`, null]],
    more: [[[`If it is stuck, free ${what}:`, null]]], cmd: forceReleaseCommand(l.id) };
}

// Who a lease's label names, as a person reads it: a worker's ticket (`worker`), the session holding
// a batch's port range, what a slot's run is and where, a preview build's PR, else the label itself.
// `repo` is the owner/name the label names, where it names one.
const SLOT_RUN = { test: 'test run', tsc: 'typecheck', lint: 'lint run', browser: 'browser run', light: 'light run' };
// A run holding a `lock` slot from directory `where` (a path, or `pid <n>` where none was read), as a
// person reads it: a ticket's by its worktree's name, else the run in the folder it works in, never the
// path. -> { name, ticket }, `ticket` null where the folder is no ticket's.
function slotRun(lock, where) {
  const run = SLOT_RUN[lock] ?? `${lock} run`;
  const dir = /^pid \d+$/.test(where ?? '') ? null : String(where ?? '').split('/').filter(Boolean).pop();
  if (!dir) return { name: `a ${run}`, ticket: null };
  const ticket = /^[A-Z][A-Z0-9]*-\d+$/.test(dir) ? dir : null;
  return { name: ticket ? `${ticket}'s ${run}` : `the ${run} in ${dir}`, ticket };
}
function leaseHolder(kind, label) {
  const s = printable(String(label ?? ''));
  const port = kind === 'port' && /^(\S+\/\S+) (\S+) (\S+)$/.exec(s);
  if (port) return port[3] === 'range' ? { name: `the session running ${port[2] === 'standing' ? 'the default batch' : `batch ${port[2]}`}`, repo: port[1] } : { name: port[3], worker: true, repo: port[1] };
  const slot = kind === 'slot' && /^([\w-]+) (\S+): /.exec(s);
  if (slot) return { name: slotRun(slot[1], slot[2]).name };
  const pr = kind === 'preview-build' && /^(\S+\/\S+?)(#\d+|@\S+)$/.exec(s);
  if (pr) return { name: pr[2].startsWith('#') ? `PR ${pr[2]}` : `branch ${pr[2].slice(1)}`, repo: pr[1] };
  return { name: s || 'an unlabelled holder' };
}
// What a lease holds, as a person reads it.
function leaseThing(kind, key, units = 1) {
  const k = printable(String(key ?? '?'));
  if (kind === 'port') return `port ${k}`;
  if (kind === 'slot') return SLOTS[k] === 'heavy' ? 'a heavy slot' : `the ${SLOTS[k] ?? k} slot`;
  if (kind === 'preview-build') return `the preview-build slot for ${k}`;
  if (kind === 'merge') return `the merge lock for ${k}`;
  return `${units} GiB of memory for ${k}`;
}

// The port lease a ticket's worker holds in this repo, or null: none, or a store that cannot be read
// (the Queue view carries that warning).
function portLeaseOf(r, key, now) {
  let held;
  try { held = peek({ env: LEASE_ENV, now: () => now }); } catch { return null; }
  const repo = r.slug.toLowerCase();
  return held.filter((l) => {
    const h = l.kind === 'port' && leaseHolder('port', l.label);
    return h?.worker && h.name === key && slugOf(h.repo) === repo;
  }).sort((a, b) => Date.parse(b.acquired) - Date.parse(a.acquired))[0] ?? null;
}

export const overview = (repos, opts) => joined(overviewParts(repos, opts));

const clock = (t) => new Date(t).toTimeString().slice(0, 5);
// A time, epoch ms, as a row says it: the clock today, else the day and the clock. `now` null is now.
const todayOrDay = (t, now) => (new Date(t).toDateString() === new Date(now ?? Date.now()).toDateString() ? clock(t) : dayAndTime(t));
// A usage limit's reset, epoch seconds.
const resetsWhen = (s) => todayOrDay(s * 1000);
// The interactive screen's `clock` is its time source, so the breadcrumb's time is read through this.
const hhmm = clock;

// When the batch's passes run, for a header: the next one while live, else that they have stopped,
// what that means for its workers, and how to start them again.
function passLines(r, now) {
  if (r.live) {
    const next = r.next == null ? '' : r.next > now ? ` · next pass ${clock(r.next)}` : ` · next pass due ${clock(r.next)}`;
    return [`orchestrator live, last pass ${ago(now - r.last)}${next}`];
  }
  return [r.last == null ? 'no pass yet' : `passes stopped ${ago(now - r.last)} (last pass ${clock(r.last)}${r.next != null ? `, next was due ${clock(r.next)}` : ''})`, ...stoppedLines(r, now)];
}

// A batch a session runs whose next pass is overdue while it has a ticket a pass could move: the loop
// in that session stopped, whether or not its last pass found the batch idle.
const loopLost = (r, now = Date.now()) => !r.live && r.run?.by === 'session' && r.next != null && r.next < now && movable(r);
// What stopped passes mean for the batch's workers, and how to start them again; a lost loop names the
// session it ran in.
function stoppedLines(r, now = Date.now()) {
  const who = r.loop ?? r.session;
  const lost = loopLost(r, now) ? [`The next pass was due at ${clock(r.next)} and has not run: the loop${who ? ` in session ${who}` : ''} stopped${who ? ', so restart that session' : ''}.`] : [];
  return [...lost, 'Running workers carry on, but nothing new starts and stages are not updated.', `To resume: ${resumeOf(r)}.`];
}
// `at` is when a session hands the batch over; the Queue view's notes leave it out ('').
export const resumeOf = (r, at = ' at Stage 4') => (supervisorOff(r) ? `desk-q ${r.repo} supervisor on`
  : r.run?.by === 'supervisor' ? `check the supervisor with node ~/.claude/desk/bin/supervisor.mjs status, in ${r.name}`
    : `run /desk-autopilot in ${r.name}${handsOver(r) ? `; it hands the batch to the supervisor${at}` : ''}`);
// The same, as a sentence of its own: a bare command follows "Run:".
const resumeLine = (r, at) => (supervisorOff(r) ? `Run: ${resumeOf(r, at)}` : capital(resumeOf(r, at)));

// The supervisor log's last line, or null with no log: its last 4 KB is read.
const supervisorLogLine = (r) => tailLines(join(r.stateDir, 'supervisor.log')).at(-1) ?? null;

// The cap new workers start up to now, where it is under the batch's §3b cap: { n, why }, else null.
// While passes run, the last pass's hold on every spawn (low memory, a memory harm signal, the machine's
// or the repo's shared budget) starts nothing more, so the cap is the workers running; the person using
// this computer drops it to the floor that pass recorded (person-use.mjs).
const harmWords = (detail) => /\(([A-Z-]+): (.*)\)$/.exec(String(detail ?? ''))?.[2] ?? String(detail ?? '').replace(/^memory harm: /, '');
// The pass's own wording (heldText) for each but a harm signal, whose detail the pass logs raw.
const capWhy = (h) => (h.cause === 'harm' ? `memory: ${harmWords(h.detail)}` : heldText(h));
// The cap the last pass recorded it ran under (pass-metrics.mjs effectiveCap: the machine's cap or its
// memory reservations) counts too, where that pass ran under this config's cap. The lowest wins.
export function capNow(r) {
  if (r.cap == null || !r.live) return null;
  const lows = [];
  const h = r.stall?.hold;
  if (h && CAP_HOLDS.has(h.cause)) lows.push({ n: Math.min(r.cap, workersRunning(r)), why: capWhy(h) });
  const pc = r.passLine?.cap;
  if (Number.isInteger(pc?.effective) && pc.config === r.cap) lows.push({ n: pc.effective, why: pc.why ?? 'the last pass' });
  const p = personMode(r);
  if (p) {
    const n = personCap(p);
    // The ready local tickets the batch's own cap would start now that this one holds back.
    const ready = (r.batches ?? [r]).reduce((a, b) => a + (b.rows ?? []).filter((x) => x.k === 'ready' && !startsInCloud(x.t)).length, 0);
    const held = Math.min(ready, Math.max(0, r.cap - Math.max(n, workersRunning(r))));
    lows.push({ n, why: `you're using this computer${held ? `, ${held} ready wait on it` : ''}; ${PERSON_FLOOR_SET} sets the least` });
  }
  const low = lows.filter((c) => c.n < r.cap).sort((a, b) => a.n - b.n)[0];
  return low ?? null;
}
// The local cap the pass applies to a stored person-use mode, with person-use-floor read now (storedCap).
const personCap = (p) => storedCap(p, (k) => machineValue(k));
const PERSON_FLOOR_SET = 'desk-env machine set person-use-floor=<n>';
// "cap 7", or "cap 2 (set 7; memory reservations)" while capNow lowers it; `short` leaves out the reason.
const capText = (r, short = false) => { const c = capNow(r); return c ? `cap ${c.n} (set ${r.cap}${short ? '' : `; ${c.why}`})` : `cap ${r.cap}`; };
// The person is using this computer (person-use.mjs), as the last pass of any of the repo's batches
// recorded it, or null. Only where this machine's profile has `person-use` on: a batch whose pass has
// not run since the row went off still holds its old record. A lifted mode (past person-use-max-h)
// holds no cap.
const personMode = (r) => (personUseRows((k) => machineValue(k)).on ? (r.batches ?? [r]).map((b) => b.q?.person_use).find((x) => modeHolds(x).floor) ?? null : null);
// "7", or "2 (set 7; memory: vmmem 17.0G over 15G)" while capNow lowers it: both caps lead, so a
// narrow screen shortens the reason, and its closing bracket stays.
const capSegs = (r) => { const c = capNow(r); return c ? [[String(c.n), WARN], [` (set ${r.cap}; `, GREY], [c.why, GREY], [')', GREY]] : [[String(r.cap), BOLD]]; };

// A repo screen's second header line: who runs the batch (or that passes stopped, or the supervisor is
// off), the last pass, the workers against the batch's count and cap, and the batch, which a repo of
// several batches leaves out. With passes stopped or the supervisor off, what that means and how to
// resume follow, and a loaded supervisor's last log line says why it is not passing.
function passHead(r, now) {
  const [cell, sgr] = lastPass(r, now);
  const on = r.live && !supervisorOff(r);
  const next = r.next == null ? [] : on ? [[r.next > now ? ' · next pass ' : ' · next pass due ', GREY], [clock(r.next), null]] : [[', next was due ', GREY], [clock(r.next), null]];
  const last = r.last == null ? [['no pass yet', GREY]] : [['last pass ', GREY], [on ? ago(now - r.last) : clock(r.last), null], ...next];
  const line = segLine([[on ? cell.split(' · ')[0] : cell, sgr], ['  ', null], ...last, BAR,
    ['workers ', GREY], [workersText(r), BOLD], [' · cap ', GREY], ...capSegs(r),
    ...(r.machine?.cap == null ? [] : [[' · machine ', GREY], [`${r.machine.running} of ${r.machine.cap}`, r.machine.running >= r.machine.cap ? WARN : BOLD]]),
    ...(triagingText(r) ? [[' · ', GREY], [triagingText(r), null]] : []),
    ...(r.batches?.length > 1 ? [] : [[BAR[0], GREY, DROP], [`batch ${r.q.batch ?? '-'}`, GREY, DROP]])]);
  if (on) return [line];
  const log = r.run?.agent === 'loaded' ? supervisorLogLine(r) : null;
  return [line, ...(supervisorOff(r) ? ['The supervisor is off, so no passes run.'] : []), ...stoppedLines(r, now), ...(log ? [`Supervisor's last log line: ${log}`] : [])];
}

// A header line of segments kept to one line of `width`: wider, the runs marked DROP go first, then its
// runs longer than SHORT_FROM (a reason, a logged line, never a label or a figure) are cut with … in
// turn, longest first, each down to SHORT_MIN; still wider, it is cut at the width.
const SHORT_MIN = 12, SHORT_FROM = 24;
const DROP = Symbol('drop');
export function shortLine(line, width) {
  if (width == null || line.line.length <= width) return line;
  const kept = line.segs.filter((s) => s[2] !== DROP);
  if (kept.length < line.segs.length && segLine(kept).line.length <= width) return segLine(kept.map(([s, k]) => [s, k]));
  const segs = kept.map(([s, k]) => [s, k]);
  let over = segText(segs).length - width;
  for (const i of segs.map((_, j) => j).sort((a, b) => segs[b][0].length - segs[a][0].length)) {
    if (over <= 0 || segs[i][0].length <= SHORT_FROM) break;
    const s = segs[i][0], keep = Math.max(SHORT_MIN, s.length - over);
    if (keep >= s.length) break;
    segs[i][0] = cut(s, keep);
    over -= s.length - keep;
  }
  const l = segLine(segs);
  return l.line.length <= width ? l : segLine(fitSegs(l.segs, width, 0));
}

// A repo screen's first header line: what needs the user, each state's count in its colour, then
// the merged tickets left off the list, then each merge driver running: its age and the last line it logged.
const DRIVER_LAST_W = 100;
function countsLine(r, now = Date.now()) {
  const nc = needsCount(r);
  const segs = needsYou(nc.shown, checksOf(nc));
  // Running tickets in a cloud session are told apart from the local ones: they take no local slot.
  const cloud = cloudRunning(r);
  // A capacity hold is counted apart from Waiting, as the Queue lists it.
  const held = [...r.rows, ...(r.prs ?? [])].filter((x) => x.k === 'held').length;
  const n = (k) => (k === 'waiting' ? waitingCount(r, nc) - held : count(r, k));
  const text = (k) => (k === 'running' && cloud ? `${LABEL[k][0]} ${n(k) - cloud} local · ☁ ${cloud} cloud` : `${LABEL[k][0]} ${n(k)} ${k}`);
  for (const k of SHOWN.filter((g) => g !== 'needs')) if (n(k)) segs.push(['  ', null], [text(k), STATE_SGR[k]]);
  if (held) segs.push(['  ', null], [`${LABEL.held[0]} ${held} held`, STATE_SGR.held]);
  const drivers = (r.batches ?? [r]).map((b) => driverUp(b, now)).filter(Boolean).flatMap(({ b, up, last }) => [BAR,
    [`▸ ${r.batches && b.batch ? `${b.batch} ` : ''}merge driver up`, STATE_SGR.merging], ...(up == null ? [] : [[` ${since(up)}`, BOLD]]),
    [' · last: ', GREY], [last == null ? 'nothing logged yet' : cut(last, DRIVER_LAST_W), null]]);
  // ", not shown" goes first on a narrow screen (shortLine), so the drivers keep their room.
  return segLine([...segs, BAR, [`✓ ${r.done} done today`, null], [', not shown', GREY, DROP], ...drivers]);
}

// What holds a ready ticket back from the next free worker, or null: the tickets the last pass held it
// behind on a shared file's budget (passHolds, named with each file and its places), running or handed off and waiting for their next
// session, whose hold outlasts a free worker, its batch's worker slots, or the machine cap, which every
// repo's workers share. A holder this batch has since moved on from holds nothing; one from another
// batch stays named until the next pass. A ticket placed at the front of the queue that has not started
// holds a pending handoff only while it is still above it and still one atFront counts (budgetHolds `front`).
const stillHolds = (o) => !o || o.state === 'running' || (o.state === 'triaged' && toHandoff(o));
const frontHolds = (r, k, o, held) => {
  const h = r.q?.tickets?.[held];
  if (!placedFront(o) || !h || !toHandoff(h)) return false;
  const order = Object.keys(r.q.tickets);
  return order.indexOf(k) < order.indexOf(held);
};
// A recorded holder is a key, or "key in batch x" for another batch's ticket.
const holderHolds = (r, w, held) => {
  const k = String(w).split(' in ')[0];
  const o = r.q?.tickets?.[k];
  return stillHolds(o) || frontHolds(r, k, o, held);
};
// "waits for F-1 (collides on src/f.ts, 1 of 1 place taken; …)": each file the pass held the ticket on
// whose places the holders that still hold fill, as budgetHolds counts them, with those holders. A file
// one of them has since left has a free place, so it holds nothing. A pass line that recorded no files
// says only that the ticket shares them, while any of its holders still holds.
// The holders that still hold ticket `key` back, each as recorded, with the files they fill (null for a
// pass line that recorded none).
function holding(r, key) {
  const rec = r.passHolds?.[key];
  if (rec?.holds?.length) {
    const files = rec.holds.map((h) => ({ ...h, with: h.with.filter((w) => holderHolds(r, w, key)) })).filter((h) => h.with.length >= h.k);
    return { who: [...new Set(files.flatMap((h) => h.with))], files };
  }
  return { who: (rec?.with ?? []).filter((w) => holderHolds(r, w, key)), files: null };
}
// The tickets that still hold ticket `t` back on a shared file's budget, by key: another batch's holder
// is recorded as "key in batch x", whose key alone names its ticket.
const holdersOf = (r, t) => [...new Set(holding(r, t.key).who.map((w) => String(w).split(' in ')[0]))];
function heldWords(r, key) {
  const { who, files } = holding(r, key);
  if (!who.length) return null;
  if (!files) return `waits for ${who.join(', ')} (shared files)`;
  return `waits for ${who.join(', ')} (collides on ${files.map((h) => `${h.file}, ${h.with.length} of ${h.k} place${h.k === 1 ? '' : 's'} taken`).join('; ')})`;
}
// The spawn hold the last pass recorded on ticket `key` (its metrics line's held_by: memory, lock, usage
// or other), as startHold's { kind, text }, or null for none of those. The views name these from the
// line, not from what they read now, so each shows the hold the pass decided (desk-q audit ready-hold).
// The pass's hold on every spawn gives the words where it is the cause recorded: memory or memory harm
// for memory, any hold but a slot or memory one for other.
const PASS_HOLD_WORDS = { memory: 'waits for memory', lock: 'waits for the borrow lock', usage: 'waits for the usage limit', other: 'waits for a hold on every spawn' };
function passSpawnHold(r, key) {
  const why = r.passLine?.held_by?.[key];
  if (!Object.hasOwn(PASS_HOLD_WORDS, why)) return null;
  const h = r.stall?.hold;
  const every = h && (why === 'memory' ? ['memory', 'harm'].includes(h.cause) : why === 'other' && !CAP_HOLDS.has(h.cause) && heldText(h));
  return { kind: why === 'memory' ? 'memory' : 'pass', text: every ? `held with every spawn by ${capWhy(h)}` : `${PASS_HOLD_WORDS[why]} (the last pass held it there)` };
}
// As { kind, text }: `slot` a worker or machine slot alone holds it, `cloud` a cloud session, `files` a
// collision, `archive` a cloud session the person has to archive first, `config` a row or count of 0,
// `memory` or `pass` a spawn hold the last pass recorded on it (passSpawnHold).
export function startHold(r, t) {
  // A fix try that writes to a cloud PR's branch waits, whatever slot is free, until the person archives
  // that PR's session (spawn-loop's archiveWait). One the pass held on shared files too names those
  // first, as the pass records it (held_by `collision`: its file-budget step comes before that wait),
  // with the archive after them.
  const session = archiveSession(r, t);
  const held = heldWords(r, t.key);
  if (session && held) return { kind: 'files', text: `${held}, then for you to archive cloud session ${session} (needs-you)` };
  if (session) return { kind: 'archive', text: `waits for you to archive cloud session ${session} (needs-you)` };
  // A ticket that starts in a cloud session waits on shared files, which the pass holds a cloud start
  // behind too (spawn-loop's file-budget step), then only on §3b "Cloud sessions at once", never on a
  // worker or machine slot, counted over every batch of its repo (loadRepos repoCloud). A resume or
  // handoff of one runs here, so it waits as a local ticket does. The pass records a spawn hold on it as
  // on a local one (passSpawnHold).
  if (startsInCloud(t)) {
    if (held) return { kind: 'files', text: held };
    const spawn = passSpawnHold(r, t.key);
    if (spawn) return spawn;
    const limit = cloudLimit(r);
    if (limit.bad) return { kind: 'config', text: `waits for config §3b "Cloud sessions at once" to read as a whole number` };
    const busy = Math.max(r.repoCloud ?? 0, cloudRunning(r));
    return busy >= limit.n ? { kind: 'cloud', text: `waits for a cloud session (${busy} of ${limit.n} busy)` } : null;
  }
  if (held) return { kind: 'files', text: held };
  // The spawn hold the last pass recorded on this ticket holds it whatever slot is free. It and a
  // collision are named before a worker count of 0, as the pass records them under that count too.
  const spawn = passSpawnHold(r, t.key);
  if (spawn) return spawn;
  if (r.workers === 0) return { kind: 'config', text: 'workers set to 0' };
  // The last pass's hold on every spawn (capNow) on a slot holds it whatever slot is free. The pass
  // records that as slots, so a memory hold on every spawn is named only from its held_by, above.
  const h = r.live ? r.stall?.hold : null;
  if (h && ['machine', 'repo-cap'].includes(h.cause)) return { kind: 'slot', text: `held with every spawn by ${capWhy(h)}` };
  // The free slots go in queue order to the ready local tickets ahead of it that nothing else holds.
  const ahead = localAhead(r, t);
  // Those ahead are named only where they, not the running workers, fill the slots.
  const more = (busy, of) => (ahead && busy < of ? `, ${ahead} ahead` : '');
  const busy = workersRunning(r), { n: slots, yielded } = slotPlan(r);
  // A batch of higher Batch priority taking the free machine slots first is named, not a full batch.
  if (busy + ahead >= slots && yielded > 0) return { kind: 'slot', text: `waits for a machine slot (a batch of higher Batch priority takes the free ones first${more(busy, slots)})` };
  if (busy + ahead >= slots) return { kind: 'slot', text: `waits for a worker (${busy} of ${slots} busy${more(busy, slots)})` };
  // Every repo's workers count against the machine cap, so a batch with free slots can still wait. A
  // batch with no passes waits for those first, which readyWhy says.
  const m = r.machine;
  if (r.live && m?.cap != null && m.running + ahead >= m.cap) return { kind: 'slot', text: `waits for a machine slot (${m.running} of ${m.cap} busy${more(m.running, m.cap)})` };
  return null;
}
// The cloud session ticket `t` waits on the person archiving, or null, as the pass's archiveWaitOf: a
// fix try the pass sends to its live session (cloudFixRoute 'send') waits on no archive. The effort
// lever is read as the pass's leverFor reads it: the ticket's pin, else its repo's row; an unreadable
// pin or row reads as off. An unreadable archive list reads as none archived. Its worktree is read as
// the pass reads it (unpushedIn), so a conflict-only try the pass sends to its live session on a PR
// built here is not shown waiting on that session's archive. Held, it reads as git could not say until
// the read lands.
const worktreeHolds = (t) => unpushedIn(t.worktree, { exists: existsSync, git: (args) => {
  const out = outOrNull(runOnce('git', ['-C', t.worktree, ...args]));
  return out == null ? { ok: false, out: '' } : { ok: true, out };
} });
export function archiveSession(r, t, now = Date.now()) {
  let effort = false;
  try { effort = leverOnFor('effort', t, repoLevers(r.slug)); } catch { /* an unreadable pin reads as off */ }
  const route = cloudFixRoute(t, { effort, unpushed: () => worktreeHolds(t) });
  if (route === 'send') return null;
  let archived = new Set();
  try { archived = r.stateDir ? readArchived(r.stateDir) : archived; } catch { /* none read as archived */ }
  const session = cloudArchiveWait(t, archived);
  // Past the pass's bound it waits on a local slot instead (pass/shared.mjs archiveRunsHere, DS-1296),
  // the person-use mode read as the pass reads it (personMode).
  return session && archiveRunsHere(t, /** @type {{ now: number, cloudFix: any, personUse: boolean }} */ ({ now, cloudFix: route, personUse: !!personMode(r) })) ? null : session;
}
// The worker slots a batch's ready tickets start in: its own number, or with §3b "Borrow idle workers"
// on, as many more as the pass's own plan would borrow (borrow.mjs borrowPlan, after the other live
// batches' first claims on the machine's free slots), and never above the cap the last pass ran under
// (capNow). The other batches are read once a build, as the pass reads them (otherBatches), and while
// reads are held once until the next reread.
const borrows = (r) => { try { return borrowSetting(repoConfigValue(r.slug, 'borrow-idle')).on; } catch { return false; } };
const othersOf = (r) => {
  const key = ['desk-q borrow others', r.slug, r.batch ?? null];
  return heldFile(key, () => remember(key, () => {
    const self = r.queuePath ?? batchPaths(r.slug, r.batch ?? null).queue;
    try { return otherBatches({ self, queues: withUnstarted(otherQueues({ self }), liveSessions) }); } catch (e) { return [{ slug: r.slug, error: e.message }]; }
  }));
};
// With borrowing off too, a live batch of higher Batch priority below its own number with ready tickets
// takes the free machine slots first, as the pass's plan yields them (`yielded`).
//   -> { n, yielded }
export const slotPlan = (r) => {
  const on = borrows(r) && r.cap != null;
  const machine = machineCap();
  const busy = workersRunning(r);
  const plan = borrowPlan({ on, share: r.workers, cap: r.cap, running: busy, wanted: Infinity, others: machine == null && !on ? [] : othersOf(r), machine, priority: repoPriority(r.slug), slug: r.slug });
  const yielded = ('yielded' in plan ? plan.yielded : 0) ?? 0;
  const n = yielded > 0 ? busy + plan.slots : on ? Math.max(r.workers, busy + plan.slots) : r.workers;
  return { n: Math.min(n, capNow(r)?.n ?? Infinity), yielded };
};
const localAhead = (r, t) => {
  const rows = r.rows ?? [], at = rows.findIndex((x) => x.t === t || x.t.key === t.key);
  return rows.slice(0, Math.max(0, at)).filter((x) => x.k === 'ready' && !startsInCloud(x.t) && !heldWords(r, x.t.key) && !passSpawnHold(r, x.t.key) && !archiveSession(r, x.t)).length;
};
const startWait = (r, t) => startHold(r, t)?.text ?? null;
// Why a ready ticket has not started: startWait, or the pass that will start it.
const nextPassWords = (r) => (r.live ? 'starts at the next pass' : 'starts when passes resume');
const readyWhy = (r, t) => startWait(r, t) ?? nextPassWords(r);

const FINISHING_TEXT = 'worker finished, next pass records it';

// A cloud ticket whose session opened its PR marked unfinished (pass.mjs cloudUnfinished): "cloud
// session idle since Nov 26 23:40, PR #31 unfinished", from its last push, or null for any other ticket.
export function cloudIdleText(t) {
  const u = t?.stage === 'cloud' ? t.cloud?.unfinished : null;
  if (!u?.pr) return null;
  const at = Date.parse(u.pushed_at ?? '');
  const since = Number.isFinite(at) ? `${new Date(at).toDateString().slice(4, 10)} ${clock(at)}` : 'its PR opened';
  return `cloud session idle since ${since}, PR #${u.pr} unfinished`;
}

// A running ticket's stage: "stage 4/9 verify since 06:38" from its worker's log; with no marker
// there, the last pass's reading, which the worker may be further on from. A worker started on the
// fallback login (fallback-login.mjs) says which, and a cloud session the account it started under.
function runningStage(r, x) {
  const { st } = x;
  const p = x.t?.usage_paused;
  const cl = x.t?.stage === 'cloud' ? x.t.cloud?.login : null;
  const on = x.t?.login?.fallback ? ` · on fallback ${x.t.login.email ?? x.t.login.name}` : cl ? ` · on ${cl.email ?? `login ${cl.name}`}` : '';
  if (p) return `paused on ${limitName(p.type)}${p.resets_at != null ? ` until ${resetsWhen(p.resets_at)}` : ''}, then resumes by itself${on}`;
  const idle = cloudIdleText(x.t);
  if (idle) return `${idle}${on}`;
  if (st.log) return `stage ${st.label}${st.at == null ? '' : ` since ${clock(st.at)}`}${on}`;
  return `stage ${st.label ?? '?'} ${r.last == null ? 'as of an unknown pass' : `as of ${clock(r.last)}`}${on}`;
}

// An open PR's checks, as the last pass read them (pr_status). A check queued this long with
// no runner reads as stalled for want of one.
const NO_RUNNER_MS = 10 * MINUTE;
const checkFailed = (c) => c.status === 'completed' && FAILED.has(c.conclusion);
const startedMs = (c) => Date.parse(c.started ?? '') || null;
// "tests (macos-latest)" waits for a macOS runner; a check with no runner label is named itself.
/** @type {[RegExp, string][]} */
const OS_NAMES = [[/macos/i, 'macOS'], [/windows/i, 'Windows'], [/ubuntu|linux/i, 'Linux']];
const runnerOf = (name) => {
  const m = /\(([^)]*)\)\s*$/.exec(name);
  return (m && OS_NAMES.find(([re]) => re.test(m[1]))?.[1]) ?? name;
};
// An unmerged PR's WHAT IT NEEDS: its number, then prNeed's reason and command. With passes stopped
// its checks are as old as the last pass, so it says when they were read, and is grey.
// A change pushed after the PR opened that §4 Merge holds covers (new-holds.mjs) is said after it either way.
export const NOW_NEEDS = 'now needs your merge';
// "now needs your merge: <files>" while the ticket has new holds (new-holds.mjs), else null.
export const nowNeedsText = (t) => (t?.new_holds?.length ? `${NOW_NEEDS}: ${t.new_holds.join(', ')}` : null);
// The files of its PR the pass's first read found under §4 Merge holds (new-holds.mjs hold_read.files),
// read on drafts too: the merge driver never merges that PR, so a person must, though no merge_blocked
// note says so until the driver tries. [] for none, or a read of another PR.
export const ownHolds = (t) => (t?.hold_read && t.hold_read.pr === t.result?.pr && Array.isArray(t.hold_read.files) ? t.hold_read.files : []);
// Held own files, where no merge_blocked hold note (prNeed) already says the merge is the person's.
const personMerge = (t) => (ownHolds(t).length && !parseHoldNote(t.merge_blocked) ? `${PERSON_MERGES}: ${ownHolds(t).join(', ')}` : null);
const holdText = (t) => [nowNeedsText(t), personMerge(t)].filter(Boolean).join(' · ') || null;
const heldSegs = (t) => { const held = holdText(t); return held ? [[` · ${held}`, YOU]] : []; };
function prSegs(r, t, now) {
  const lead = [[`#${t.result.pr}`, PR_SGR], [' · ', null]];
  const held = holdText(t);
  // That only a person merges it leads, so a narrow cell still says it; a later change's new holds follow.
  const own = personMerge(t), later = nowNeedsText(t);
  const front = own ? [[own, YOU], [' · ', null]] : [];
  const tail = later ? [[` · ${later}`, YOU]] : [];
  if (r.live) {
    // A Merging PR with no change for STALL_MS keeps its first reason and says so, which a 52-column
    // row has room for; the rest is moving nothing.
    const m = prNeed(r.q, t, r.ctx, now), stall = groupOf(m.k) === 'merging' ? stalledFor(t, now) : null;
    return [...lead, ...front, ...(stall != null ? [m.segs[0], [` · no change for ${span(stall)}`, null]] : m.segs), ...tail];
  }
  return [...lead, [`as of ${clock(Date.parse(prStatusOf(t).at))}: ${segText(prNeed(r.q, t, r.ctx, null).segs)}${held ? ` · ${held}` : ''}`, GREY]];
}

// A ticket on a fix try: its PR, what is wrong with it, and that a worker repairs it, running or next.
// One not running that startWait holds back says what it waits for first, and one nothing holds the
// pass that starts it (`next`, "at the next pass"). One whose worker said it finished (`done`) waits
// only for the next pass to record that.
function fixSegs(f, running, wait = null, { done = false, next = 'at the next pass' } = {}) {
  const what = f.kind === 'conflict' && f.check ? `merged-tree check failing on ${f.base}` : f.kind === 'conflict' ? `merge conflict with ${f.base}` : f.checks ? checksFailed(f.checks.length + (f.not_mine?.length ?? 0)) : f.what;
  if (done) return [[`#${f.pr}`, PR_SGR], [' · ', null], [what, WARN], [` · try ${f.try} of ${f.of} done, next pass records it`, null]];
  const who = running ? 'a worker' : wait ? `${wait}, then a worker` : `a worker ${next}`;
  if (personCall(f)) return [[`#${f.pr}`, PR_SGR], [' · ', null], [what, WARN], [` · ${who} carries out your call`, null]];
  if (f.kind === 'capture') return [[`#${f.pr}`, PR_SGR], [' · ', null], [`${f.files?.length ?? 0} screenshot(s) never taken`, WARN], [` · ${who} takes them`, null]];
  return [[`#${f.pr}`, PR_SGR], [' · ', null], [what, FAIL], [` · ${who} repairs it, try ${f.try} of ${f.of}`, null]];
}

const prOf = (r, key) => (landing(r.q.tickets?.[key]) ? `#${r.q.tickets[key].result.pr}` : null);
export const prUrl = (r, t) => { const ps = prStatusOf(t); return ps.url ?? `https://github.com/${r.slug.replace('__', '/')}/pull/${ps.pr}`; };
// A finished check's run time: "7m 35s".
const took = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : since(ms); };

// A landing PR's checks, one line each, then when they were read and how to open the PR: `g` on the
// screen, the URL in plain output.
function checkLines(r, t, now, plain) {
  const ps = prStatusOf(t);
  const lead = ' '.repeat(14);
  const lines = (ps.checks ?? []).map((c) => {
    const s = startedMs(c), e = Date.parse(c.completed ?? '') || null, age = s == null ? '' : ` ${since(Math.max(0, now - s))}`;
    const [glyph, gk, what, wk] = checkFailed(c) ? ['✕', FAIL, 'failed', FAIL]
      : c.status === 'completed' ? (c.conclusion === 'success' ? ['✓', GOOD, `passed${s && e ? ` in ${took(e - s)}` : ''}`, DIM] : ['·', DIM, c.conclusion ?? 'done', DIM])
        : c.runner ? ['●', null, `running${age}`, null]
          : s != null && now - s >= NO_RUNNER_MS ? ['◌', WARN, `queued${age}, no runner yet`, WARN] : ['◌', null, `queued${age}`, null];
    return segRow(null, [[`${lead}${pad(glyph, 3)}`, gk], [cutPad(c.name, 26), null], [what, wk]], null);
  });
  if (!lines.length) lines.push(segLine([[`${lead}no checks reported yet`, DIM]]));
  const read = `${lead}checked by the last pass, ${ago(now - Date.parse(ps.at))} · `;
  lines.push(segLine(plain ? [[`${read}${prUrl(r, t)}`, DIM]] : [[read, DIM], ['g', BOLD], [` open #${ps.pr} on GitHub`, null]]));
  return lines;
}

// The PR `g` opens on a ticket's page: its own while landing, else the selected blocker's, else its
// first landing blocker's.
export function prToOpen(r, key, sel = null) {
  const t = r.q?.tickets?.[key];
  if (!t) return null;
  const held = unmergedBlockers(r.q, t);
  const k = [key, ...(held.includes(sel) ? [sel] : []), ...held].find((b) => landing(r.q.tickets[b]));
  return k ? { pr: r.q.tickets[k].result.pr, url: prUrl(r, r.q.tickets[k]) } : null;
}

// A ticket whose review waits on its repo's reviews subscription (review-wait.mjs), led by its PR as a
// fix try's row is: the subscription, its reset (or that it is signed out), and that desk reviews it on
// no other.
export function reviewWaitSegs(w, pr) {
  const text = reviewWaitText(w, { clock: (iso) => clock(Date.parse(iso)) });
  return pr ? [[`#${pr}`, PR_SGR], [' · ', null], [text, WARN]] : [[text, WARN]];
}

// WHAT IT NEEDS in coloured runs. A held ticket says what it waits on (holdOf).
function needSegs(r, x, now = Date.now()) {
  const { t, k } = x;
  if (x.pr) return prSegs(r, t, now);
  if (k === 'stuck') return [[outsideText(t), null]];
  // One with a question of its own needs the user for that, whatever it is held behind.
  if (heldAsks(t)) return [[`${t.open_questions} triage question(s) open: answer them`, null]];
  const h = holdShown(r.q, t, r.ctx);
  if (h) return h.text.split(/(#\d+)/).filter(Boolean).map((s) => [s, /^#\d+$/.test(s) ? PR_SGR : null]);
  const wb = worktreeBusy(t);
  if (wb) return [[`${busyPark(t) ? `${busyPark(t).question} · ` : ''}${worktreeBusyText(wb)}`, null]];
  // A parked fix try waits on its park, which the lines below name, not on a worker.
  const f = t.state === 'parked' ? null : fixOn(t);
  if (f && groupOf(k) !== 'needs') return [...fixSegs(f, k === 'running', ['running', 'finishing'].includes(k) ? null : startWait(r, t), { done: k === 'finishing', next: r.live ? 'at the next pass' : 'once passes resume' }), ...heldSegs(t)];
  if (k === 'running') return [[runningStage(r, x), null]];
  if (k === 'finishing') return [[FINISHING_TEXT, null]];
  if (answeredPark(t, r.ctx)) return [[answeredText(r.q), null]];
  const rw = t.state === 'parked' ? reviewWaitOf(t.park) : null;
  if (rw) return reviewWaitSegs(rw, t.fix?.pr ?? t.result?.pr ?? null);
  if (clearsPark(t, r.ctx)) return [[clearsText(t), null]];
  if (routedOpen(t)) return [[routedText(routedOpen(t)), null]];
  if (k === 'waiting' && slotWait(t)) return [[slotWaitText(t), null]];
  if (k === 'waiting' && r.ctx?.priorityFor?.(t)) return [[priorityWaitWords(r.ctx.priorityFor(t)), null]];
  if (k === 'ready') return [[readyWhy(r, t), null]];
  if (claimOf(t)) return [[`being worked in session ${claimOf(t).session}`, null]];
  const by = k === 'waiting' && r.ctx?.handledBy?.(t);
  if (by) return [[`being handled by ${by}`, null]];
  if (k === 'waiting' && planFirst(t)) return [[`plan-first work, waiting for a session to claim it (/desk-ticket ${t.key})`, null]];
  const sh = k === 'needs' && stalledHandoff(t, r.ctx);
  if (sh) return [[sh.requeue ? `${sh.text}: requeue it` : sh.text, null]];
  if (k === 'needs') return [[t.state === 'parked' ? (t.park?.question ?? 'parked') : `${t.open_questions} triage question(s) open: answer them`, null]];
  if (k === 'failed') return [[stoppedText(t), null]];
  if (k === 'queued') return [['not admitted yet: no pass starts it until it is', null]];
  if (k === 'unadmitted') return [['not admitted, so no pass starts it: drop it, then /desk-admit it', null]];
  return [['', null]];
}
// Why the pass's re-sort moved an unstarted row ahead (pass.mjs resort_why), or null.
const resortedWhy = (x) => (!x.pr && resortable(x.t) && !x.t.placed_move && x.t.resort_why) || null;
// How the pass moved a row the person had placed (pass.mjs placed_move: { from, to, gain_min }), as
// "1→4, 45m sooner", or null. The row stays placed at its new place; the person placing it again clears
// placed_move (queue.mjs move and front --placed).
const placedMoved = (x) => {
  const m = !x.pr && unstarted(x.t) ? x.t.placed_move : null;
  return m && typeof m === 'object' ? `${m.from}→${m.to}, ${gainText(m.gain_min)} sooner` : null;
};
// A sweep with no PR yet (pass.mjs sweep, spawn-order.mjs isSweep): it holds no other ticket, and waits
// for its files to be quiet before it starts.
const sweepRow = (x) => !x.pr && !!x.t.sweep;
// An unfinished expedited ticket (config §3b Expedite label, queue-writer.mjs toExpedited): first in the
// spawn order, and it may take one slot above the batch's own number.
const expeditedRow = (x) => !!x.t.expedited && !FINISHED.includes(x.t.state);
const detail = (r, x) => needSegs(r, x).map((s) => s[0]).join('');
export { detail as needText };
// Why an unmerged PR needs the person, as prNeed's `why` ({ code, … }), or null when it does not.
export const prWhy = (r, t) => (prRow(t) ? prNeed(r.q, t, r.ctx, null).why ?? null : null);
// The green PRs a batch leaves to whoever merges for it (prNeed's byBatch), as { key, pr, text }, `text`
// what desk-q's Merging row says after the PR number: needs-you shows each as moving without the person.
export const batchMerging = (r) => Object.entries(r.q?.tickets ?? {}).filter(([, t]) => t?.result?.pr != null && prRow(t))
  .map(([key, t]) => ({ key, pr: t.result.pr, m: prNeed(r.q, t, r.ctx ?? NOBODY, null) })).filter((x) => x.m.byBatch)
  .map(({ key, pr, m }) => ({ key, pr, text: segText(m.segs) }));
// An interactive session's claim on a parked ticket (queue.mjs park --claimed-by), in any lane.
const claimOf = sessionClaim;

// How long a row in Merging or Needs you has been in that group, as the pass stamped it (`group`), or
// null: for any other group, or when the stamp is of another group because no pass has run since.
function inGroup(x, now) {
  const g = groupOf(x.k), at = Date.parse(x.t.group?.at ?? '');
  return ['merging', 'needs'].includes(g) && x.t.group?.g === g && Number.isFinite(at) ? Math.max(0, now - at) : null;
}
// The age WAITING shows: a Merging PR's from its head commit (pr_status head_at), which a driver restart
// or a migration does not reset and a new head does; else how long the row has been in its group. A
// head its worker pushed while the row was in Running (`group.from`, since `from_at`) was pushed under
// review: the age counts from when it entered Merging instead.
function ageOf(x, now) {
  const g = x.t.group, head = groupOf(x.k) === 'merging' ? Date.parse(prStatusOf(x.t)?.head_at ?? '') : NaN;
  const reviewed = g?.g === 'merging' && g.from === 'running' && head >= Date.parse(g.from_at ?? '');
  const at = reviewed ? Math.max(head, Date.parse(g.at ?? '') || head) : head;
  return Number.isFinite(at) ? Math.max(0, now - at) : inGroup(x, now);
}
// A Merging row's age is amber from STALL_MS and red from AGE_RED_MS, so ten days stuck never reads as two hours.
export const AGE_RED_MS = 3 * 24 * 60 * 60 * 1000;

// Each unfinished ticket's and unmerged PR's group, as a running pass reads the batch, for it to stamp
// when a row entered its group (`group` on the ticket): the age WAITING shows, and the digest's stalled PRs.
// `priority` is the running pass's own priority holds ({ KEY: higher key }), whose metrics line is not
// written yet; without it, the last pass's line gives them. Either moves a row to waiting (holdContext priorityFor).
export function groupsNow({ slug, stateDir, queuePath, q, now = Date.now(), priority = null }) {
  const r = { slug, stateDir, queuePath, q, live: true, last: now, passLine: priority ? { priority } : latestLine(stateDir) };
  const ctx = holdContext(r);
  return Object.fromEntries(Object.entries(q?.tickets ?? {}).filter(([, t]) => t.state !== 'done' || prRow(t)).map(([key, t]) => [key, groupOf(shownState(q, t, ctx))]));
}

// One repo's PRs the last pass put in Merging (`group`) whose head and check results have gone
// unchanged for STALL_MS, longest first, for the check-in digest: {ticket, pr, url, for, check}, where
// `check` is the reason their row leads with. The pass put them in Merging, so something merges and
// reruns them, and they are worded as Merging words them.
export function stalledPrs({ slug, stateDir, queuePath, q, now = Date.now() }) {
  const r = { slug, stateDir, queuePath, q, live: true, last: now };
  const ctx = { ...holdContext(r), merges: true, reruns: true, rerunsRun: true };
  return Object.entries(q?.tickets ?? {}).filter(([, t]) => prRow(t) && t.group?.g === 'merging')
    .map(([key, t]) => ({ key, t, ms: stalledFor(t, now) })).filter((x) => x.ms != null)
    .sort((a, b) => b.ms - a.ms)
    .map(({ key, t, ms }) => ({ ticket: key, pr: t.result.pr, url: prStatusOf(t).url ?? null, for: span(ms), check: prNeed(q, t, ctx, null).segs[0][0] }));
}

// One repo's unmerged PRs a change pushed after they opened put under §4 Merge holds (new-holds.mjs),
// for the check-in digest: {ticket, pr, url, text}, by ticket.
export const newHoldPrs = (q) => Object.entries(q?.tickets ?? {}).filter(([, t]) => prRow(t) && prStatusOf(t).state === 'OPEN' && t.result?.pr != null && nowNeedsText(t))
  .map(([key, t]) => ({ ticket: key, pr: t.result.pr, url: prStatusOf(t).url ?? null, text: nowNeedsText(t) }))
  .sort((a, b) => a.ticket.localeCompare(b.ticket));

// A waiting ticket whose every blocker left is landing starts after their PRs merge.
function afterPrs(r, x) {
  const open = x.k === 'waiting' ? unmergedBlockers(r.q, x.t) : [];
  return open.length && open.every((b) => prOf(r, b)) ? `after ${open.map((b) => prOf(r, b)).join(', ')}` : null;
}
// STARTS and SHIPS for row `x` of batch `b` under its forecast `F`: a ticket with a PR open has started
// and has no ship date of its own. `max` cuts an "after #…" start to the column, where there is one.
const startsText = (b, F, x, now, max = null) => {
  const a = afterPrs(b, x);
  return x.pr ? 'started' : a ? (max ? cut(a, max) : a) : startsCell(F, x, now);
};
const shipsText = (F, x, now) => (x.pr ? '—' : shipsCell(F, x, now));

// Coloured runs cut to `max` columns as `cut` would.
function cutSegs(segs, max) {
  if (segs.reduce((a, [s]) => a + s.length, 0) <= max) return segs;
  const out = [];
  let room = max - 1;
  for (const [s, k] of segs) { if (room <= 0) break; out.push([sliceWhole(s, room), k]); room -= s.length; }
  return [...out, ['…', null]];
}
// Coloured runs cut to `max` columns, then padded to `w`.
function fitSegs(segs, max, w) {
  const out = cutSegs(segs, max);
  return [...out, [' '.repeat(Math.max(0, w - out.reduce((a, [s]) => a + s.length, 0))), null]];
}

// WHAT IT NEEDS takes NEED_W while the title keeps TITLE_MIN; narrower than that, the title is cut
// first, then the reason, down to NEED_MIN ("waits for a worker (12 of 12 busy)").
const NEED_W = 52, NEED_MIN = 36, TITLE_MIN = 12;
// STARTS and SHIPS at their widest, and the `#` column with the indent and gap around it.
const STARTS_W = 13, SHIPS_W = 14, POS_W = 2 + 4 + 2;
// A key of up to KEY_KEEP characters ("issue-1484", "DS-10461") is never cut: only a longer one (a
// base-repair key) gives way, down to the width the others need (keyW).
const KEY_KEEP = 11;
// A column fitted to its heading and its longest cell, with the gap after it.
const fitW = (head, cells, max) => Math.min(max, Math.max(head.length, ...cells.map((s) => String(s ?? '').length)) + 2);
// WAITING, between STATE and WHAT IT NEEDS, holds how long a row has sat in Merging, Needs you or Put
// off, so STARTS holds only a start. It fits the longest such time shown, and is left out when none is.
const WAIT_HEAD = 'WAITING';
const waitW = (spans) => (spans.some(Boolean) ? fitW(WAIT_HEAD, spans, Infinity) : 0);
// A date in its short form, how a tight Queue keeps STARTS rather than dropping it: a same-day time
// without its "today" ("today 21:30" is "21:30", "▲today 21:30" is "▲21:30"), and a date without its
// year ("4 Jan 2027" is "4 Jan").
const TODAY_AT = new RegExp(`^(${OVERDUE}?)today `), YEAR_ON = /^(\S*\d{1,2} [A-Z][a-z]{2}) \d{4}$/;
const shortWhen = (s) => String(s ?? '').replace(TODAY_AT, '$1').replace(YEAR_ON, '$1');
// The repo Queue's widths: TICKET (`kw`), WAITING (`ww`), WHAT IT NEEDS (`nw`), STARTS (`sw`), SHIPS
// (`hw`) and TITLE (`tw`), 0 for a column left out, and `short` where dates take their short form
// (shortWhen). `starts` and `ships` are the cells those columns show. Narrower than every column at its
// widest, it gives way in turn: WHAT IT NEEDS narrows to NEED_MIN, STARTS and SHIPS to their longest
// cells, then a key too long for the room left is cut with … (never under the width a key of KEY_KEEP or fewer shown needs), then TITLE goes, then
// WAITING, then dates take their short form, then STARTS narrows to its heading, a longer cell cut
// with …, then STARTS goes, then SHIPS. Narrower still, the row is cut at a whole column (cutRuns),
// so WHAT IT NEEDS goes last.
function queueWidths(width, keys, spans, { starts, ships }) {
  const full = keyW(keys), wait = waitW(spans);
  if (width == null) return { kw: full, ww: wait, nw: NEED_W, sw: STARTS_W, hw: SHIPS_W, tw: 60, short: false };
  const sFit = (short) => fitW('STARTS', short ? starts.map(shortWhen) : starts, STARTS_W);
  // SHIPS ends a row with no TITLE, so it then takes no gap after it.
  const hFit = (short, title) => fitW('SHIPS', short ? ships.map(shortWhen) : ships, SHIPS_W) - (title ? 0 : 2);
  // The narrowest TICKET a cut key may take: never under what the keys of up to KEY_KEEP characters need.
  const keep = keyW(keys.filter((k) => String(k).length <= KEY_KEEP));
  // STARTS in the room a row with short dates and the narrowest TICKET leaves it, never under its heading.
  const sRoom = Math.max('STARTS'.length + 2, Math.min(sFit(true), width - (POS_W + keep + STATE_W + NEED_MIN + hFit(true))));
  // Each layout: whether the key may be cut, WAITING, STARTS and SHIPS (0 leaves one out), whether TITLE shows, and `short`.
  const L = (cutKey, ww, sw, hw, title, short = false) => ({ cutKey, ww, sw, hw, title, short });
  const steps = [L(false, wait, STARTS_W, SHIPS_W, true), L(false, wait, sFit(), hFit(false, true), true), L(true, wait, sFit(), hFit(false, true), true),
    L(true, wait, sFit(), hFit(), false), L(true, 0, sFit(), hFit(), false), L(true, 0, sFit(true), hFit(true), false, true),
    L(true, 0, sRoom, hFit(true), false, true), L(true, 0, 0, hFit(true), false, true), L(true, 0, 0, 0, false, true)];
  // The row's width less TICKET, with WHAT IT NEEDS at NEED_MIN and TITLE at TITLE_MIN.
  const rest = (s) => POS_W + STATE_W + s.ww + NEED_MIN + s.sw + s.hw + (s.title ? TITLE_MIN : 0);
  const keyOf = (s) => (s.cutKey ? Math.max(keep, Math.min(full, width - rest(s))) : full);
  const s = steps.find((x) => rest(x) + keyOf(x) <= width) ?? steps.at(-1);
  const kw = keyOf(s), fixed = rest(s) - NEED_MIN + kw;
  const nw = Math.max(NEED_MIN, Math.min(NEED_W, width - fixed));
  return { kw, ww: s.ww, nw, sw: s.sw, hw: s.hw, tw: s.title ? Math.max(1, width - fixed + TITLE_MIN - nw) : 0, short: s.short };
}
// The cells after WHAT IT NEEDS, each left out where its width is 0. A start too long for STARTS is cut with ….
const tailCells = ({ sw, hw, tw, short }, start, ship, title) => {
  const at = short ? shortWhen : String;
  return [...(sw ? [[[cutPad(at(start), sw), null]]] : []), ...(hw ? [[[pad(at(ship), hw), null]]] : []), ...(tw ? [[[cut(title, tw), null]]] : [])];
};
// Narrower than its narrowest row, a Queue row and its heading are cut at a whole column (cutRuns).
const queueHead = ({ kw, ww, nw, sw, hw, tw }, width = null) => bold(cutLine([`  ${rpad('#', 4)}  ${pad('TICKET', kw)}`, pad('STATE', STATE_W), ww ? pad(WAIT_HEAD, ww) : '', pad('WHAT IT NEEDS', nw),
  ...(sw ? [pad('STARTS', sw)] : []), ...(hw ? [tw ? pad('SHIPS', hw) : 'SHIPS'] : []), ...(tw ? ['TITLE'] : [])], width));
// A repo's Queue in groups, each in queue order: what autopilot is moving first, then what needs the user.
// A Needs you row put off with not-now goes under Put off, last and grey: needsCount leaves it out of
// every count, so Needs you lists exactly what the counts and /desk-needs-you do.
const PUT_OFF = 'putoff';
// A follow item a session can do (needs-you.mjs forSession) goes under For a session, after Needs you:
// counted apart, never as needing the user. One that needs a person is a Needs you row. One a session
// claimed (needs-you.mjs claim) is under For a session too, and says so in WHAT IT NEEDS.
const AFTER = 'follow';
// An item listed for information only (needs-you.mjs forInfo) goes under For your information, counted nowhere.
const FYI = 'fyi';
// TITLE for a Needs you item that is not a ticket row, by its kind; any other kind shows as itself.
const ITEM_TITLE = { follow: 'check after merge', ask: 'a session asked you' };
// A Queue row for a counted item that is not a ticket row, in group `k`. A follow item's need leads
// with where its ticket is, which the TICKET column already names, so WHAT IT NEEDS starts at its
// first check. In a repo of several batches, TITLE names the item's batch; a step is the repo's, so
// it names none. TICKET is the ticket the item is about (itemKey), the key a drop of a put-off item takes.
// How long an item has waited, for WAITING, or ''.
const itemWait = (item, now) => (item.since != null ? span(Math.max(0, now - item.since)) : '');
// An item's WHAT IT NEEDS (`need`) and TITLE (`what`), for desk-q's row and the app's alike.
const itemTexts = (r, { r: b, item }) => {
  const checks = followCheckText(item);
  return { need: item.claim ? `checking (${item.claim.session ?? item.claim.person}) · ${checks}` : checks,
    what: `${ITEM_TITLE[item.kind] ?? item.kind ?? ''}${(r.batches?.length ?? 0) > 1 && item.kind !== 'step' ? ` · ${b?.batch ?? 'standing batch'}` : ''}` };
};
const itemRowOf = (r, k, { now, kw, ww, nw, sw, hw, tw, width = null }) => ({ r: b, t, item }) => {
  const { need: shown, what } = itemTexts(r, { r: b, item });
  // Selectable, so n resolves it (enter too, under Needs you): `item` is its needs-you key and `word` the batch it is listed under.
  const row = segRow(`item ${t.key}`, cutRuns([
    [[`  ${rpad('-', 4)}  ${cutPad(itemKey(t, item), kw)}`, null]], [[pad(LABEL[k], STATE_W), STATE_SGR[k]]],
    ...(ww ? [[[pad(itemWait(item, now), ww), null]]] : []),
    fitSegs([[shown, k === PUT_OFF ? GREY : null]], nw - 2, nw),
    ...tailCells({ sw, hw, tw, short: false }, '—', '—', what),
  ], width), null);
  return { ...row, item: t.key, word: b?.word ?? r.word, ...(k === 'needs' ? { needs: true } : {}) };
};
// A capacity hold (held) is a row of Waiting's, listed in a group of its own after it.
const GROUPS = [['Running', 'running'], ['Ready', 'ready'], ['Merging', 'merging'], ['Waiting', 'waiting'], ['Held by the orchestrator', 'held'], ['Needs you', 'needs'], ['For a session', AFTER], ['For your information', FYI], ['Put off', PUT_OFF]];
const queueGroup = (k) => (k === 'held' ? k : groupOf(k));
// needsCount's rows are those not put off: the rest of Needs you is Put off, but for its stepRows, each
// held only behind an item Needs you lists, drawn under Waiting behind it (waitingCount). `gk` is the
// state key a row draws as: 'waiting' for a stepRow, PUT_OFF for a put-off Needs you row.
function needsGroups(r) {
  const nc = needsCount(r), asked = new Set(nc.rows), behind = new Set(nc.stepRows);
  return { nc, gk: (x) => (groupOf(x.k) !== 'needs' || asked.has(x) ? x.k : behind.has(x) ? 'waiting' : PUT_OFF) };
}

// `width` is the terminal's: titles take what the row has left, rather than a fixed 60. `epic` keeps
// to that epic's tickets, each keeping its place in the whole queue. A group's heading is a row with
// no id, which the selection steps over. `title` leads with the place and time, as the interactive
// screen's breadcrumb does.
// The repo's merge time by stage (merge-stages.mjs), one line once a merged PR has its stages read.
// A line of runs, so a screen narrower than it cuts it with … rather than wrapping it.
function stagesHead(r) {
  if (!r.stateDir) return [];
  const line = MS.stagesLine(MS.summary(MS.readStages(repoStateOf(r.stateDir))));
  return line ? [segLine([[line, null]])] : [];
}
// The children holding each epic batch's epic PR, and why (batch-state.mjs epicHolders): one line per
// batch whose epic PR waits on any.
export function epicHoldHead(r) {
  return (r.batches ?? [r]).flatMap((b) => {
    const hs = epicBatch(b.q) ? epicHolders(b.q) : [];
    return hs.length ? [`${b.batch ? `batch ${b.batch}: ` : ''}epic PR held by ${epicHoldersText(hs)}`] : [];
  });
}
// The repo's time parked by cause this week (stuck-time.mjs), one line once a ticket has sat stuck in it.
function stuckHead(r, now) {
  if (!r.stateDir) return [];
  let live = null;
  try { live = ST.liveOf(listBatches(r.slug)); } catch { /* every batch read as live */ }
  const line = ST.stuckLine(ST.weekSummary(repoStateOf(r.stateDir), { now, live }));
  // A run per cause after the lead, so a narrow screen shortens the lead and the longest of them, never
  // drops the last.
  if (!line) return [];
  const [lead, top = ''] = line.split('; top: ');
  return [segLine([[`${lead}; top: `, GREY], ...top.split(' · ').flatMap((p, i) => [...(i ? [[' · ', GREY]] : []), [p, null]])])];
}
// `desk-q parks [<repo>]`: each repo's parks in the last `days` by cause (stuck-time.mjs parksByCause),
// a table of cause, parks and hours stuck, and under human capability what its parks lacked. A repo
// is its standing batch's row; `slug` keeps to that repo.
export const PARKS_DAYS = 7;
export function parksScreen(repos, slug, { now = Date.now(), days = PARKS_DAYS } = {}) {
  const shown = repos.filter((r) => !r.batch && (slug == null || r.slug === slug));
  const out = [`Parks by cause · last ${days} day${days === 1 ? '' : 's'}`];
  const CW = Math.max(24, ...PARK_CAUSES.map((c) => c.length + 2));
  for (const r of shown) {
    out.push('');
    if (!r.stateDir) { out.push(`${r.name} · no autopilot state yet`); continue; }
    let live = null;
    try { live = ST.liveOf(listBatches(r.slug)); } catch { /* every batch read as live */ }
    const s = ST.parksByCause(repoStateOf(r.stateDir), { now, days, live });
    if (!s.parks) { out.push(`${r.name} · no parks in the last ${days} day${days === 1 ? '' : 's'}`); continue; }
    out.push(`${r.name} · ${s.parks} park${s.parks === 1 ? '' : 's'} · ${ST.fmtHours(s.hours)} stuck`);
    out.push(`  ${pad('CAUSE', CW)}${rpad('PARKS', 6)}${rpad('STUCK', 8)}`);
    for (const c of s.causes) {
      out.push(`  ${pad(c.cause, CW)}${rpad(c.parks, 6)}${rpad(ST.fmtHours(c.hours), 8)}`);
      if (c.cause === HUMAN_CAPABILITY && s.lacks.length) {
        out.push(`    lacked: ${s.lacks.map((l) => `${l.lacks ?? 'not named'} ×${l.parks}`).join(' · ')}`);
      }
    }
  }
  return out.join('\n');
}

// The batch's last desk findings filing run and what it filed or commented on (desk-findings.mjs), once
// it has findings or a run.
const findingsHead = (dir, now) => (dir ? findingsStatus(dir, now) : []);
// The pass's last admission for a free slot (candidates.mjs admitRun), one line once it has run.
export function admitHead(r, now) {
  if (!r.stateDir) return [];
  const run = readJson(join(repoStateOf(r.stateDir), ADMIT_FILE));
  const at = Date.parse(run?.at);
  return Number.isFinite(at) ? [`free-slot admit ${ago(now - at)}: ${admitText(run).join(' · ')}`] : [];
}
// What desk took for the person in the last day (decisions.mjs tookForPerson), across the repo's
// batches: a heading, then one line per call with the option it took. Nothing when it took none.
export const TOOK_MS = 24 * 60 * 60 * 1000;
export function tookHead(r, now) {
  const dirs = [...new Set((r.batches ?? [r]).map((b) => b.stateDir).filter(Boolean))];
  const calls = dirs.flatMap((d) => tookForPerson(d, now - TOOK_MS)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!calls.length) return [];
  const one = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
  return [`Desk took for you (last 24 h) · ${calls.length}`,
    ...calls.map((d) => `  ${d.ticket}${d.pr ? ` · ${String(d.pr).replace(/^.*\/pull\//, 'PR #')}` : ''} · took "${one(d.chose)}" · ${one(d.question)}`)];
}
function repoParts(r, { now = Date.now(), width = null, checkin = false, epic = null, title = false, usage = null, pinUsage = false } = {}) {
  const none = { rows: [], foot: [] };
  if (r.error) return { head: [`${r.name} · queue unreadable: ${r.error}`], ...none };
  if (!r.q) {
    const setUp = `${r.name} · set up, no autopilot batch yet · cap ${r.cap} · ports ${r.claim.port}–${r.claim.last}`;
    // A session's asks need the person with no batch yet: each is a row, as in a batch's Queue.
    const nc = needsCount(r);
    /** @type {[name: string, k: string, xs: any[]][]} */
    const both = [['Needs you', 'needs', nc.items], ['Put off', PUT_OFF, nc.offItems]];
    const groups = both.filter(([, , xs]) => xs.length);
    if (!groups.length) return { head: [setUp, '', 'Nothing to show until a batch starts. Run /desk-autopilot in that repo to start one.'], ...none };
    const all = groups.flatMap(([, , xs]) => xs);
    const w = queueWidths(width, all.map(({ t, item }) => itemKey(t, item)), all.map(({ item }) => itemWait(item, now)), { starts: ['—'], ships: ['—'] });
    const rows = groups.flatMap(([name, k, xs]) => [segRow(null, [[`  ${name}`, k === PUT_OFF ? GREY : BOLD], [` · ${xs.length}`, GREY]], null), ...xs.map(itemRowOf(r, k, { now, ...w, width }))]);
    return { head: [...(title ? [`desk-q › ${r.name} · ${clock(now)}`] : []), setUp, '', queueHead(w, width)],
      rows, foot: ['', ...stateKey(groups.map(([, k]) => k), width)] };
  }
  // A repo of several batches dates and words each row by its own batch, `x.b`.
  const Fs = new Map((r.batches ?? [r]).map((b) => [b, forecastOf(b, { now, checkin })]));
  const F = Fs.get(r) ?? null;
  const of = (x) => x.b ?? r, Fof = (x) => Fs.get(of(x));
  const ep = epic ? F.epics[epic] : null;
  const head = [
    ...(title ? [`desk-q › ${r.name} · ${clock(now)}`] : []),
    ...(ep ? [`${ep.key} · ${ep.summary} · ${ep.done} of ${ep.total} children done`] : []),
    countsLine(r, now),
    ...personHead(r),
    ...capHead(),
    ...cloudCapHead(r),
    ...passHead(r, now),
    ...stagesHead(r),
    ...epicHoldHead(r),
    ...stuckHead(r, now),
    ...findingsHead(r.stateDir, now),
    ...admitHead(r, now),
    ...tookHead(r, now),
    ...(r.unreadable ?? []).map(unreadableText),
    ...((p) => (p ? [uploadPauseText(p)] : []))(uploadPause()),
    ...(pinUsage ? [] : usageLines(usage ?? usageOf([r], now), { now, solid: solidBars(width) })),
  ];
  // No header line wraps. A sentence (a stopped loop, how to resume, a supervisor's log line, an upload
  // pause, an unreadable queue) is cut at the width with …, how to resume on a line of its own so it
  // stays whole at any width it fits; drawn with no width, each is whole. A line of runs
  // (the counts, who runs the batch, the merge time by stage, the time parked) has its longest parts
  // shortened with … (shortLine).
  const fit = head.flatMap((s) => (width == null ? [s] : typeof s === 'string' ? [cut(s, width)] : [shortLine(s, width)]));
  const rows0 = [...r.rows, ...r.prs];
  const list = epic ? rows0.filter((x) => F.of[x.t.key] === epic) : rows0;
  const summary = (x) => summaryOf({ r: of(x), x });
  const tt = titler(list.map(summary));
  const { nc, gk } = needsGroups(r);
  // Every counted item that is not a ticket row (a step, a follow-on check, an ask, a sign-in, …) is a
  // Needs you row too, so the count above never names more than the table shows.
  // A put-off item goes under Put off, grey, as a put-off ticket row does.
  const items = epic ? [] : nc.items, offItems = epic ? [] : nc.offItems;
  const after = epic ? [] : [...nc.follows, ...nc.checking];
  const fyi = epic ? [] : nc.fyi ?? [];
  // A row in Merging or Needs you says in WAITING how long it has been there (ageOf), a Merging PR's
  // amber or red by that age.
  const wait = (x) => { const g = ageOf(x, now); return g == null ? '' : span(g); };
  const its = [...items, ...after, ...fyi, ...offItems];
  const starts = (x) => startsText(of(x), Fof(x), x, now, 12);
  const ships = (x) => shipsText(Fof(x), x, now);
  const dash = its.length ? ['—'] : [];
  const w = queueWidths(width, [...list.map((x) => x.t.key), ...its.map(({ t, item }) => itemKey(t, item))], [...list.map(wait), ...its.map(({ item }) => itemWait(item, now))],
    { starts: [...list.map(starts), ...dash], ships: [...list.map(ships), ...dash] });
  const { kw, ww, nw } = w;
  fit.push('', queueHead(w, width));
  const waitSgr = (x) => {
    const g = of(x).live && groupOf(x.k) === 'merging' ? ageOf(x, now) : null;
    return g == null || g < STALL_MS ? null : g >= AGE_RED_MS ? FAIL : WARN;
  };
  // A ticket row under Needs you is marked `needs`, so enter resolves it as n does.
  const row = (x) => ({ ...ticketRow(x), ...(groupOf(gk(x)) === 'needs' ? { needs: true } : {}) });
  const ticketRow = (x) => segRow(x.t.key, cutRuns([
    [[`  ${rpad(x.pos == null ? '-' : `${placedMoved(x) ? '~' : x.t.placed ? '*' : resortedWhy(x) ? '^' : ''}${x.pos}`, 4)}  ${cutPad(x.t.key, kw)}`, null]], [[pad(LABEL[gk(x)], STATE_W), STATE_SGR[gk(x)]]],
    ...(ww ? [[[pad(wait(x), ww), waitSgr(x)]]] : []),
    // A PR's detail runs to one space before STARTS, so "#164 · tests (macos-latest): no runner, 14m ·
    // 1 of 2 done" keeps as much as it can. A put-off row's is grey.
    // A sweep says so first, where a long reason cannot cut it, and so does an expedited ticket.
    fitSegs((expeditedRow(x) ? [['expedited · ', null]] : []).concat(sweepRow(x) ? [['sweep · ', GREY]] : []).concat(gk(x) === PUT_OFF ? needSegs(of(x), x, now).map(([t]) => [t, GREY]) : needSegs(of(x), x, now))
      .concat(placedMoved(x) ? [[` · moved ${placedMoved(x)}`, GREY]] : resortedWhy(x) ? [[` · moved up: ${resortedWhy(x)}`, GREY]] : []), nw - (x.pr ? 1 : 2), nw),
    ...tailCells(w, starts(x), ships(x), tt(summary(x))),
  ], width), { kind: 'ticket', slug: of(x).id, key: x.t.key, ...(epic ? { epic } : {}) });
  const itemRow = (k) => itemRowOf(r, k, { now, ...w, width });
  const extraOf = { needs: items, [AFTER]: after, [FYI]: fyi, [PUT_OFF]: offItems };
  const rows = GROUPS.flatMap(([name, k]) => {
    const g = list.filter((x) => queueGroup(gk(x)) === k);
    const extra = extraOf[k] ?? [];
    const n = g.length + extra.length;
    return n ? [segRow(null, [[`  ${name}`, k === PUT_OFF ? GREY : BOLD], [` · ${n}`, GREY]], null), ...g.map(row), ...extra.map(itemRow(k))] : [];
  });
  const shownKs = [...list.map(gk), ...items.map(() => 'needs'), ...after.map(() => AFTER), ...fyi.map(() => FYI), ...offItems.map(() => PUT_OFF)];
  const personMerges = list.some((x) => groupOf(gk(x)) === 'merging' && x.pr && personMerge(x.t));
  const foot = !shownKs.length ? ['  No unfinished tickets.'] : ['', ...stateKey(shownKs, width, { personMerges })];
  if (list.some((x) => x.t.placed)) foot.push('', '* placed by you: letting it start or a requeue leaves it where it is');
  if (list.some(expeditedRow)) foot.push('', 'expedited: carries the expedite label, so it starts first and may take one slot above the batch\'s own number (§3b Expedite label)');
  if (list.some(sweepRow)) foot.push('', 'sweep: a change across many files; it holds no other ticket and starts once its files are quiet (§3b Sweep: files in scope)');
  if (list.some(resortedWhy)) foot.push('', '^ moved up by the pass\'s re-sort, so the whole queue finishes soonest');
  if (list.some(placedMoved)) foot.push('', '~ placed by you, then moved by the pass from the place you gave it to this one, so the whole queue finishes that much sooner (§3b Queue order: placed tickets is move-and-say)');
  return { head: fit, rows, foot };
}

// What each shown state means, for the key line under a Queue.
const MEANS = { running: 'holds a worker', ready: 'a pass starts it once a slot is free and nothing holds it', merging: 'merges by itself once green', waiting: 'moves by itself',
  held: 'held by the orchestrator to free capacity, never yours: its release starts it',
  needs: 'nothing moves until you act', [AFTER]: 'a check after merge a session can run or read: a session claims it, or say done once it has run',
  [FYI]: 'housekeeping desk counts nowhere: done or gone clears it', [PUT_OFF]: 'you put it off with not-now; back in Needs you once it changes',
  finishing: 'worker done, the next pass records it', checks: 'red checks re-run once, then it merges or gets a fix try' };
// The key line: each label on screen (keyLabels) in its colour, its meaning grey. Narrower than the
// line, it breaks between labels, each further line indented under the first.
// With `personMerges`, a shown Merging row is one only a person merges (ownHolds), so the key no longer
// promises that every one merges by itself.
const MERGING_HELD = `merges by itself once green, unless it says ${PERSON_MERGES}`;
export function stateKey(ks, width, { personMerges = false } = {}) {
  return keyLine(keyLabels(ks).map((k) => [[LABEL[k], STATE_SGR[k]], [`: ${k === 'merging' && personMerges ? MERGING_HELD : MEANS[k]}`, GREY]]), width);
}

// The person using this computer (personMode): the local cap it dropped to, and cloud first while
// cloud-able tickets wait to start.
const personHead = (r) => {
  const p = personMode(r);
  const cloud = (r.batches ?? [r]).some((b) => (b.rows ?? []).some((x) => x.k === 'ready' && startsInCloud(x.t)));
  return p ? [`${personModeLine(personCap(p), { cloud })}${p.since ? ` · since ${p.since.slice(11, 16)}` : ''}`] : [];
};

// The worker cap's last change from measured data (worker-cap.mjs), with its figures and when it was
// made: only where this machine's profile has `worker-cap-adjust` on.
const capHead = () => {
  if (String(machineValue('worker-cap-adjust') ?? '').trim() !== 'on') return [];
  const c = readCapState(machineProfilePath())?.last;
  return c ? [`${capChangeLine(c)} · ${String(c.at).slice(0, 16).replace('T', ' ')}`] : [];
};
// Cloud cap: adjust from data (cloud-cap.mjs): the repo's one cap, as the last pass of any of its
// batches recorded it in the repo's state folder, and its last change. Only where this machine's
// profile has cloud-cap-adjust on.
const cloudCapOf = (r) => {
  const rows = cloudCapRows((k) => machineValue(k));
  if (!rows.on || !r.stateDir) return null;
  const c = readCloudCap(repoStateOf(r.stateDir));
  return c ? { rec: c, rows, n: c.n } : null;
};
const cloudCapHead = (r) => { const c = cloudCapOf(r); return c ? [cloudCapLine(c.rec, c.rows)] : []; };

export const repoScreen = (r, opts) => joined(repoParts(r, { ...opts, title: true }));

const logPath =(r, key) => join(r.stateDir, 'logs', `${key}.log`);

// The ticket page's label column.
const FIELD_W = 10;
// The blockers a ticket page lists before a shows them all, and the lines Why lane and the file list
// take before y and f show them in full.
const BLOCKERS_SHOWN = 6, FOLD_LINES = 2;
// The rail the page's first lines sit on, in the ticket's state colour.
const RAIL = '▌ ';
// A Jira status category, as Jira names it.
export const JIRA_CATEGORY = { new: 'To Do', indeterminate: 'In Progress', done: 'Done' };
const answerCmd = (key) => `node ~/.claude/desk/bin/answer.mjs ${key} "…"`;

// With passes stopped nothing new starts and no held ticket starts, so only resuming them moves it. A
// stuck ticket waits on tickets outside the batch, and a queued one on being admitted, which resuming
// does not move.
const stoppedBy = (r, k, t, h) => !r.live && k !== 'stuck' && (k === 'ready' || h?.k === 'waiting' || clearsPark(t, r.ctx) || slotWait(t) || Boolean(r.ctx?.priorityFor?.(t)));

// What a ticket page leads with: whether it moves without the user and, if not, what would. `lead`
// introduces `cmds`, the commands that move it, each drawn alone on its own line so it copies whole.
function moveOf(r, row, k, t, h, now) {
  const q = t.park?.question;
  // A held ticket with a question of its own is moved by its answer, not by its blockers.
  const asks = heldAsks(t);
  if (asks) h = null;
  if (!row) return { text: k === 'done' ? 'Done: nothing left to move.' : `${capital(k)}.` };
  const f = fixOn(t);
  if (k === 'running') return { text: `Moves without you: a worker is on it, ${f ? `${segText(fixSegs(f, true))}, ` : ''}${runningStage(r, row)}.` };
  if (k === 'finishing') return { text: `Moves without you: ${f ? segText(fixSegs(f, false, null, { done: true })) : FINISHING_TEXT}.` };
  if (heldDraft(t)) {
    return { text: `Needs you. Held by you: you put its PR #${t.result.pr} back to draft, so no pass undrafts it and nothing merges it.`,
      lead: 'Undraft it to release it, and it merges once it is green:', cmds: [`gh pr ready ${t.result.pr} --repo ${r.slug.replace('__', '/')}`] };
  }
  if (row.pr) {
    const m = segText(prSegs(r, t, now).slice(2));
    // One only a person merges (ownHolds) moves without them only up to its merge.
    const lead = groupOf(k) === 'needs' ? 'Needs you' : personMerge(t) ? 'Moves without you until its merge, which is yours' : 'Moves without you';
    return { text: m ? `${lead}: PR #${t.result.pr}, ${m}.` : `PR #${t.result.pr}.` };
  }
  if (k === 'stuck') {
    const n = outsideOf(t).length;
    return { text: `Will not start on its own. ${n} Jira ticket${n === 1 ? '' : 's'} outside this batch must be done first, and nothing in this batch moves it.`,
      lead: `If it can start without them, say so, in ${r.name}:`, cmds: [answerCmd(t.key)] };
  }
  const wb = worktreeBusy(t);
  if (wb && String(wb.why).startsWith(CONVERSATION_HOLD)) return { text: `${busyPark(t) ? `Its last worker parked: ${busyPark(t).question}. ` : ''}${capital(wb.why)}, so no worker starts on it. End that conversation, and the next pass starts it.` };
  if (wb) return { text: `Needs you. ${busyPark(t) ? `Its last worker parked: ${busyPark(t).question}. ` : ''}No worker starts on it: ${wb.why}. Commit, push or discard that (or end the session working in it), and the next pass that finds it clean starts it.` };
  const sh = k === 'needs' && stalledHandoff(t, r.ctx);
  if (sh && !sh.requeue) return { text: `Needs you. ${capital(sh.text)}.` };
  if (sh) return { text: `Needs you. ${capital(sh.text)}.`, lead: `Requeue it, in ${r.name}, and it starts again at Stage ${requeueStage(t)?.stage ?? '?'}:`, cmds: [`node ~/.claude/desk/bin/queue.mjs requeue ${t.key}`] };
  // A fix worker that parked or gave up leaves its try open: the park, below, says what it waits on.
  if (f && groupOf(k) !== 'needs' && t.state !== 'parked') {
    if (!r.live) return { text: `Will not move until passes resume: ${segText(fixSegs(f, false, null, { next: 'once passes resume' }))}.`, lead: `${capital(resumeOf(r))}.` };
    return { text: `Moves without you: ${segText(fixSegs(f, false, startWait(r, t)))}.` };
  }
  const higher = r.ctx?.priorityFor?.(t);
  if (stoppedBy(r, k, t, h)) {
    const why = h ? h.text : clearsPark(t, r.ctx) ? clearsText(t) : slotWait(t) ? slotWaitText(t) : higher ? priorityWaitWords(higher) : '';
    const text = `Will not move until passes resume${why ? `: ${why}` : ''}.`;
    return supervisorOff(r) ? { text, lead: 'Run:', cmds: [resumeOf(r)] } : { text, lead: `${capital(resumeOf(r))}.` };
  }
  if (h) {
    if (h.k === 'waiting') return { text: `Moves without you: ${h.text}.` };
    if (h.k === 'held') return { text: `Not yours: ${capital(h.text)}.` };
    return { text: `Needs you. ${capital(h.text)}.`, ...(h.act ? { lead: `Run, in ${r.name}:`, cmds: h.act.split(/, then /) } : {}) };
  }
  if (answeredPark(t, r.ctx)) return { text: `Moves without you: ${answeredText(r.q)}, and a worker picks it up from there.` };
  if (readPark(t, r.ctx)) {
    const c = t.park.clears_when;
    const what = c.kind === HOST_ACTION ? `desk's host action ${c.handler}` : `its live read ${(c.reads ?? []).join(', ')}`;
    return { text: `Moves without you: a pass runs ${what} on this computer, then requeues it with what it printed.` };
  }
  if (clearsPark(t, r.ctx)) return { text: `Moves without you: ${capital(clearsText(t))}.` };
  if (routedOpen(t)) return { text: `Not yours: ${capital(routedText(routedOpen(t)))}, with the ask "${q}". Once they answer on the ticket, a pass records the answer, assigns it back to you and resumes it.` };
  if (slotWait(t)) return { text: `Moves without you: ${slotWaitText(t)}. Its Stage ${t.handoff_stage ?? '?'} session starts once ${slotHeldBy(t) ? 'one frees' : 'that ticket stops running'}.` };
  if (higher) return { text: `Moves without you: ${priorityWaitWords(higher)} (config §3b "Queue order: priority"). A pass starts it once ${higher} has started or left the queue.` };
  if (planFirstClaim(t)) {
    return { text: `Being worked in session ${planFirstClaim(t).session}, which claimed it. It is plan-first work, so no worker takes it. Once that session has been idle past config §3b "Release idle claims after (hours)", a pass drops the claim and it waits for a session again.` };
  }
  if (claimOf(t)) {
    if (needsSession(t)) return { text: `Being worked in session ${claimOf(t).session}, which claimed it. It is lane ${t.lane}, so no worker takes it. Once that session has been idle past config §3b "Release idle claims after (hours)", a pass drops the claim and it needs you again${q ? `: ${q}` : '.'}` };
    return { text: `Being worked in session ${claimOf(t).session}, which claimed it. Once that session has been idle past config §3b "Release idle claims after (hours)", with nothing uncommitted in its worktree, a pass sends it back to the workers.` };
  }
  const by = k === 'waiting' && r.ctx?.handledBy?.(t);
  if (by) return { text: `Being handled by session ${by}, which claimed its question to answer it${q ? ` (${q})` : ''}. Once that session has been idle past config §3b "Release idle claims after (hours)", it needs you again.` };
  if (k === 'waiting' && planFirst(t)) {
    const h = (r.ctx?.planFirstMs ?? NOBODY.planFirstMs) / 3600e3;
    return { text: `Waits for a session: it is plan-first work, which only an interactive session takes on. Unclaimed for more than ${h}h since it parked (config §3b "${PLAN_FIRST_ROW}"), it reaches needs-you.`,
      lead: `To take it on now, in ${r.name}:`, cmds: [`/desk-ticket ${t.key}`] };
  }
  if (k === 'needs') {
    if (needsSession(t)) return { text: q ? `Needs your answer: ${q}` : 'Needs you: it is lane C or D.', lead: `Only an interactive session takes it on. Open one in ${r.name}:`, cmds: [`/desk-ticket ${t.key}`] };
    const n = t.open_questions ?? 0;
    const at = t.state === 'parked' ? requeueStage(t)?.stage : null;
    return { text: q && t.state === 'parked' && !asks ? `Needs your answer: ${q}` : `Needs you: triage left ${n} question${n === 1 ? '' : 's'} open.`,
      lead: `Answer, in ${r.name}, and the orchestrator decides whether to requeue it${at ? ` (a requeue resumes it at Stage ${at})` : ''}:`, cmds: [answerCmd(t.key)] };
  }
  if (k === 'failed') return { text: `Needs you: its worker stopped: ${failedWhy(t)}`, lead: `Requeue it, in ${r.name}, or drop it:`, cmds: [`node ~/.claude/desk/bin/queue.mjs requeue ${t.key}`] };
  if (k === 'queued') return { text: 'Not admitted yet: it is in the queue, but no pass starts it until it is admitted. Once it has a triage record and is still not admitted after a pass, it needs you.' };
  if (k === 'unadmitted') {
    return { text: 'Needs you. Not admitted: it has a triage record, but its queue entry has stayed queued since before the last pass, and no pass starts a queued ticket.',
      lead: `Take it out of the queue, then admit it again, which triages it afresh and holds it behind its blockers, in ${r.name}:`, cmds: admitCmds(r, t.key) };
  }
  // With workers at 0, a hold the pass recorded on it is named beside that count (startHold).
  const hold = r.workers === 0 ? startHold(r, t) : null;
  if (r.workers === 0) return { text: `Will not start: workers are set to 0${hold && hold.kind !== 'config' ? `, and ${hold.text}` : ''}. Raise them with +.` };
  return { text: `Moves without you: it ${readyWhy(r, t)}.` };
}

// One blocker in the batch, as a row: its glyph and key in its state's colour, then, where it needs
// the user, what to do with the action bold, else its state and its title or its PR's checks. A row
// longer than `max` columns is cut with …, so a long reason never wraps; with no `max`, it is whole.
function blockerRow(r, key, b, kw, now, max = null) {
  const fit = (segs) => (max == null ? segs : cutSegs(segs, max));
  const bt = r.q.tickets[b];
  if (!bt) return segRow(null, fit([[`  ◆ ${pad(b, kw)}  `, YOU_BOLD], ['not in this queue: ', null], ['let it start', BOLD]]), null);
  const bk = shownState(r.q, bt, r.ctx);
  const bh = blockerHold(r.q, key, b, r.ctx, new Set([key]));
  const open = { kind: 'ticket', slug: r.id, key: b };
  // A PR that needs the user is theirs to move, so it reads as its action, as a blocker that needs them does.
  const m = bh.you ? prNeed(r.q, bt, r.ctx, null) : null;
  const text = bh.k === 'needs' ? bh.text : m ? `${bh.name}: ${m.segs[0][0]}${m.segs.length > 1 ? m.segs.at(-1)[0] : ''}` : null;
  if (text) {
    const at = text.lastIndexOf(': ');
    return segRow(b, fit([[`  ◆ ${pad(b, kw)}  `, YOU_BOLD], [text.slice(0, at + 2), null], [text.slice(at + 2), BOLD]]), open);
  }
  const what = prRow(bt) ? prSegs(r, bt, now) : [[cut(triageOf(r, b)?.summary ?? '', 70), null]];
  return segRow(b, fit([[`  ${LABEL[bk][0]} ${pad(b, kw)}  `, STATE_SGR[bk] ?? null], [pad(LABEL[bk].slice(2), STATE_W - 2), STATE_SGR[bk] ?? null], ...what]), open);
}

// Flags from triage and the last pass that bear on whether to let the ticket run.
function warningsOf(t, tr, lane) {
  const out = [];
  if (tr.facts_error) out.push(`Triage could not read its Jira links (${tr.facts_error}), so blockers outside the batch may be missing.`);
  for (const l of tr.lint ?? []) if (l?.severity === 'blocking') out.push(`Triage's ticket check: ${l.message}`);
  const c = tr.lane_challenge;
  if (c?.verdict && c.verdict !== 'CONFIRM') out.push(`Triage's lane check did not confirm lane ${lane} (${String(c.verdict).toLowerCase()}): ${c.reason ?? 'no reason recorded'}`);
  if ((t.open_questions ?? 0) > 0) for (const u of openUnknowns(tr.unknowns, t)) out.push(`Open from triage: ${u}`);
  const extra = Array.isArray(t.out_of_scope) ? t.out_of_scope : [];
  if (extra.length) out.push(`Its branch changes ${extra.length} file${extra.length === 1 ? '' : 's'} outside its triaged scope: ${extra.join(', ')}.`);
  if (t.spec_check?.ok === false) out.push(`The last pass found its acceptance specs not done: ${(t.spec_check.problems ?? []).join('; ') || 'no detail recorded'}.`);
  if (t.spawn_failed) out.push('Its last worker did not start, so no worker ran.');
  return out;
}

// The ticket page's Starts and Ships. A ticket the forecast cannot date says what it waits for, and
// Ships reads "no date", with the reason where it is not the hold the page leads with.
function timingFields(r, F, x, h, now) {
  const { t, k } = x;
  const e = F && !undatable(F) ? F.T[t.key] : null;
  if (e) {
    const size = F.sizes[t.key];
    const { v, own, n, from, scaled } = F.P[size];
    // Not its size's own, the line says how many of this size it holds, and which sizes it borrowed, or that triage gave none.
    const of = own ? '' : size === 'unknown' ? ' (triage recorded no size)'
      : from.length ? ` (${n} of size ${size}; sizes ${from.join(', ')} ${scaled ? `scaled to ${size}` : 'as they are, no ratio between sizes read yet'})` : ` (${n} of size ${size}${n ? ', too few to use alone' : ''})`;
    const q = (p) => wquantile(v, p).toFixed(1);
    const took = F.ext ? `typical ${q(0.5)} h spawn to undraft, then ${wquantile(F.ext, 0.5).toFixed(1)} h undraft to merge`
      : `typical ${q(0.5)} h spawn to merge, 4 in 5 within ${q(0.8)} h`;
    const range = F.calib ? `${F.calib.holds}% of the last ${F.calib.n} merged inside their range` : '1 run in 5 is later';
    return [
      ['Starts', [[k === 'finishing' ? 'started' : e.start <= now + SOON ? (k === 'running' ? 'running now' : 'now') : when(e.start, now), null]]],
      ['Ships', [[shipDate(F, t.key, now), BOLD], ...(pastFirst(F, t.key, now) ? [[`  ${overdueNote(F, t.key, now)}`, STATE_SGR.needs]] : []),
        ...(shipWhen(e.late, now) === 'overdue' ? [] : [[`  could run to ${when(e.late, now)} (${range})`, DIM]])]],
      ['Based on', [[`${v.length} merged ${own ? `size ${size} ` : ''}tickets in ${r.name}${of} · ${took} · recent merges count most`, DIM]]],
    ];
  }
  const open = h ? unmergedBlockers(r.q, t).map((b) => blockerHold(r.q, t.key, b, r.ctx, new Set([t.key]))) : [];
  const prs = open.map((b) => b.name).filter((n) => /^#\d+$/.test(n));
  const starts = k === 'running' ? 'running now' : unadmittedKey(k) ? 'not until it is admitted' : k === 'stuck' ? 'not until its outside blockers are done'
    // Once its PRs merge, a pass lets the ticket start only where something moves holds (holdOf).
    : h && (h.k === 'needs' || open.some((b) => b.you)) ? (open.length && prs.length === open.length
      ? (r.ctx.releases ? `at the next pass after ${listed(prs)} ${prs.length > 1 ? 'merge' : 'merges'}` : `once ${listed(prs)} ${prs.length > 1 ? 'merge' : 'merges'} and you let it start`)
      : 'not until you act')
      : h ? (open.length ? `after ${listed(open.map((b) => b.name))} ${open.length > 1 ? 'merge' : 'merges'}`
        : r.ctx.releases ? 'at the next pass' : 'once the next pass reads its PRs merged and you let it start')
        : k === 'needs' ? 'once you answer it' : k === 'failed' ? 'once it is requeued' : r.workers === 0 ? 'not until workers are raised'
          : F?.paused ? 'when passes resume' : '—';
  const b = F && !undatable(F) ? undatedBlockers(r, F, t) : [];
  const why = !F ? null : F.idle ? idleNote(r) : F.none ? noHistory(r, F) : F.paused ? `${capital(stoppedNote(r, now))}.`
    : h || unadmittedKey(k) || ['stuck', 'running', 'failed'].includes(k) ? null : r.workers === 0 ? 'Workers are set to 0, so nothing starts.'
      : k === 'needs' ? 'Press c to date it as if answered at the next check-in.' : b.length ? `Until ${listed(b)} ${b.length > 1 ? 'have dates' : 'has a date'}.` : null;
  const u = promoOf(t);
  if (u) return [['Starts', [[starts, null]]], ['Ships', [[`not until ${u.branch} is promoted`, null], [`  ${capital(promotionWords(u))}.`, DIM]]]];
  return [['Starts', [[starts, null]]], ['Ships', [['no date', null], ...(why ? [[`  ${why}`, DIM]] : [])]]];
}

// "#<pr> merged by <who> at <short head>", as the ticket's record and the merge log both word it.
const mergedLine = (pr, by, head) => `#${pr} merged by ${by} at ${shortSha(head)}`;

// The merge of the ticket's PR as the ticket records it itself (queue.mjs merged), which names the base
// too: { text, warn }, or null where it records none for this PR, or not who, the head and the base.
function recordedMerge(t) {
  const pr = t.result?.pr;
  const m = t.merge;
  if (pr == null || !m?.by || !m.head_sha || !m.base || Number(m.pr) !== Number(pr)) return null;
  return { text: `${mergedLine(pr, m.by, { sha: m.head_sha })} onto ${m.base}`, warn: false };
}

// The ticket's PR as the merge log has it: merged, or auto-merge armed, by whom at which head. A merged
// PR the log has no entry for was merged outside desk, unless it merged before the log's first entry.
// An open PR with no entry has nothing to say. { text, warn }, or null.
function mergeOf(r, t, events) {
  const pr = t.result?.pr;
  if (pr == null) return null;
  // The PR's own repo where its status names one (a ticket done on a PR in another repo), else this one.
  const ps = prStatusOf(t);
  const repo = prRepoOf(r, ps);
  const e = latestMerge(events, { repo, pr });
  if (e?.event === 'merged') return { text: mergedLine(pr, e.by, e), warn: false };
  if (e) return { text: `#${pr} auto-merge armed by ${e.by} at ${shortSha(e)}`, warn: false };
  // The PR's own status decides whether it merged: merged_at stays from an earlier PR once a ticket is
  // requeued for more work, so it is read only where no status was recorded for any PR of the ticket.
  const mergedAt = ps ? (ps.state === 'MERGED' ? ps.merged_at ?? t.merged_at ?? '' : null) : t.pr_status == null ? t.merged_at ?? null : null;
  if (mergedAt == null) return null;
  const began = timeOf(events[0]?.at);
  if (began == null || (timeOf(mergedAt) ?? Infinity) < began) return { text: `#${pr} merged before desk kept a merge log, so who merged it is not recorded`, warn: false };
  return { text: `#${pr} merged outside desk: the merge log has no entry for it`, warn: true };
}

// `jiraUrl` adds the Jira line the interactive screen opens with o. `open` is the interactive screen's
// set of what a, y and f unfold ('a' blockers, 'y' why lane, 'f' files); null, as in plain output,
// shows all of it. `can` says which of them has more to show.
function ticketParts(r, key, { width = null, jiraUrl = null, now = Date.now(), checkin = false, open = null } = {}) {
  const t = r.q.tickets[key];
  const k = shownState(r.q, t, r.ctx);
  const row = r.rows.find((x) => x.t.key === key) ?? r.prs.find((x) => x.t.key === key);
  const tr = triageOf(r, key) ?? {};
  const pos = r.rows.find((x) => x.t.key === key)?.pos;
  const lane = laneOf(t, tr);
  const ww = width == null ? 96 : Math.max(20, Math.min(96, width - 2));
  const shows = (id) => open == null || open.has(id);
  const can = { a: false, y: false, f: false };
  const h = holdShown(r.q, t, r.ctx);
  // The key bold, the state in its colour, the facts after it grey; then the title, then on the rail
  // whether it moves without the user, any command alone on its own line.
  const head = [
    segLine([[key, BOLD], ['  ', null], [LABEL[k], STATE_SGR[k] ?? null], BAR,
      [[t.type ?? tr.type, `size ${tr.size ?? '?'}`, `lane ${lane}`, pos != null ? `position ${pos} of ${r.places}${t.placed ? ' (placed by you)' : ''}` : null].filter(Boolean).join(' · '), DIM]]),
    ...(tr.summary ? wrap(tr.summary, ww).map(bold) : ['(no triage record: title unknown)']),
    '',
  ];
  const mv = moveOf(r, row, k, t, h, now);
  const rail = (s) => wrap(s, ww - RAIL.length).map((l) => segLine([[RAIL, STATE_SGR[k] ?? null], [l, null]]));
  head.push(...rail(mv.text), ...(mv.lead ? rail(mv.lead) : []));
  if (mv.cmds) head.push('', ...mv.cmds.map((c) => ({ ...segLine([[c, BOLD]]), whole: true })));
  head.push('');
  const rows = [], out = [];
  // Blockers, by who has to act: merged ones counted green, then each still open in the batch, then
  // each open in Jira outside it, grey with its status.
  // A blocker it was admitted behind in no batch (held_outside) is in held_by too: it is listed once,
  // outside, with its Jira status, or as Done and not yet on the base.
  const away = keysOf(t.held_outside).filter((b) => !r.q.tickets[b]);
  const held = blockersOf(t).filter((b) => !away.includes(b));
  const jiraCat = (b) => r.ctx.blockerCategory(t.key, b);
  const outside = [...outsideOf(t), ...away.filter((b) => !outsideOf(t).some((o) => o.key === b))
    .map((b) => ({ key: b, category: jiraCat(b) === 'done' ? `Done, not yet on ${r.ctx.base}` : jiraCat(b) ?? 'outside this batch' }))];
  if (held.length || outside.length) {
    const unmerged = unmergedBlockers(r.q, t).filter((b) => !away.includes(b));
    const merged = held.filter((b) => !unmerged.includes(b));
    const kw = Math.max(8, ...[...held, ...outside.map((o) => o.key)].map((s) => s.length));
    const total = held.length + outside.length;
    head.push(segLine([['Blockers', BOLD], [`  ${total}${!outside.length ? ', all in this batch' : !held.length ? ', all outside it' : ` · ${held.length} in this batch, ${outside.length} open outside it`}`, DIM]]));
    const fits = Math.max(0, BLOCKERS_SHOWN - unmerged.length);
    can.a = merged.length > 0 || outside.length > fits;
    if (merged.length) {
      head.push(segLine([[`  ✓ ${merged.length}`, GOOD], [` ${outside.length ? 'in this batch ' : ''}merged`, null], ...(open && !shows('a') ? [['  · a shows them', DIM]] : [])]));
      if (shows('a')) for (const b of merged) rows.push(segRow(b, [[`  ✓ ${pad(b, kw)}  `, GOOD], [cut(triageOf(r, b)?.summary ?? '', 70), null]], { kind: 'ticket', slug: r.id, key: b }));
    }
    for (const b of unmerged) {
      rows.push(blockerRow(r, key, b, kw, now, width == null ? null : Math.max(20, width - 2)));
      const bt = r.q.tickets[b];
      if (bt && landing(bt)) rows.push(...checkLines(r, bt, now, width == null));
    }
    const room = shows('a') ? outside.length : fits;
    for (const o of outside.slice(0, room)) out.push(segLine([[`  ◌ ${pad(o.key, kw)}  ${JIRA_CATEGORY[o.category] ?? o.category}`, GREY]]));
    if (outside.length > room) out.push(segLine([[`    … ${outside.length - room} more outside this batch`, GREY], ['  · a shows all', DIM]]));
    out.push('');
  }
  if (row?.pr && prStatusOf(t)) out.push(bold(`Checks on #${t.result.pr}:`), ...checkLines(r, t, now, width == null), '');
  const warnings = warningsOf(t, tr, lane);
  if (warnings.length) {
    out.push(bold('Warnings'));
    for (const w of warnings) wrap(w, ww - 4).forEach((l, i) => out.push(segLine([[i ? '    ' : '  ▲ ', WARN], [l, null]])));
    out.push('');
  }
  // The tickets waiting on this one, each with its state, so acting here shows what it unblocks.
  const holds = r.rows.filter((x) => x.t.key !== key && blockersOf(x.t).includes(key));
  // A ticket holding many wraps between them onto lines under the first, each within the page's width.
  if (holds.length) {
    const lead = 'Holding up  ';
    const each = holds.map((x, i) => [[`${LABEL[x.k][0]} ${x.t.key}`, STATE_SGR[x.k] ?? null], [` (${LABEL[x.k].slice(2)})`, DIM],
      i < holds.length - 1 ? [',', null] : [` ${holds.length === 1 ? 'waits' : 'wait'} on this ticket`, null]]);
    let line = [['Holding up', DIM], ['  ', null]], len = lead.length, bare = true;
    for (const g of each) {
      const glen = g.reduce((a, [s]) => a + s.length, 0);
      if (!bare && len + 1 + glen > ww) { out.push(segLine(line)); line = [[pad('', lead.length), null]]; len = lead.length; bare = true; }
      const segs = cutSegs([...(bare ? [] : [[' ', null]]), ...g], ww - len);
      line.push(...segs); len += segs.reduce((a, [s]) => a + s.length, 0); bare = false;
    }
    out.push(segLine(line), '');
  }
  // Each field's label grey in a column of its own. One too long for the line wraps under its value,
  // in its first run's colour; a branch or a path is kept whole.
  const field = (label, segs, whole = false) => {
    const text = segs.map((s) => s[0]).join('');
    if (whole || FIELD_W + text.length <= ww) return out.push(segLine([[pad(label, FIELD_W), DIM], ...segs]));
    wrap(text, ww - FIELD_W).forEach((l, i) => out.push(segLine([[pad(i ? '' : label, FIELD_W), DIM], [l, i ? DIM : segs[0][1]]])));
  };
  // The port its worker leases, after Based on: when held, or, stuck, that it stopped checking in and
  // the command that frees it.
  const port = portLeaseOf(r, key, now);
  const portField = () => {
    if (!port) return;
    const at = Date.parse(port.acquired), expires = Date.parse(port.expires);
    if (!overdue(port, now)) return field('Port', [[printable(String(port.key)), null], [` · its dev server, held since ${todayOrDay(at, now)}`, DIM]]);
    field('Port', [[`${printable(String(port.key))} · stopped checking in ${span(now - expires)} ago`, WARN]]);
    out.push({ ...segLine([[pad('', FIELD_W), null], [forceReleaseCommand(port.id), BOLD]]), whole: true });
  };
  if (row && !row.pr) { for (const [label, segs] of timingFields(r, forecastOf(r, { now, checkin }), row, h, now)) field(label, segs); portField(); out.push(''); }
  else if (port) { portField(); out.push(''); }
  // The PR's fix try and what no fix try can move, as the last pass recorded them on the ticket.
  const stuck = t.stuck && !t.merged_at ? stuckOf(t, r.ctx) : null;
  if (personCall(t.fix)) field('Your call', [[t.fix.what, null]]);
  else if (t.fix) field('Fix try', [[`${t.fix.try} of ${t.fix.of} · ${t.fix.what}`, null]]);
  if (stuck) field('For you', [[stuck.why, WARN]]);
  if (t.fix || stuck) out.push('');
  // Why lane and the file list fold to FOLD_LINES, from `short` (lines that leave room for the note
  // on the last one shown), and that last line says how much more there is and how to unfold it.
  const folded = (id, lines, short, more) => {
    if (lines.length <= FOLD_LINES) return lines.map((l) => dim(l));
    can[id] = true;
    if (shows(id)) return lines.map((l) => dim(l));
    const shown = short.slice(0, FOLD_LINES).map((l) => dim(l));
    shown[FOLD_LINES - 1] = segLine([[short[FOLD_LINES - 1], DIM], [`  … ${more(short.length - FOLD_LINES)} · ${id} shows all`, DIM]]);
    return shown;
  };
  if (tr.lane_reason) out.push(bold(`Why lane ${lane}`), ...folded('y', wrap(tr.lane_reason, ww), wrap(tr.lane_reason, ww - 28), (n) => `${n} more line${n === 1 ? '' : 's'}`), '');
  const files = (tr.files_in_scope ?? []).map((f) => `  ${f}`);
  if (files.length) out.push(segLine([['Files in scope', BOLD], [` · ${files.length}`, DIM]]), ...folded('f', files, files, (n) => `${n} more`), '');
  // The tickets it never runs with, wrapped to the screen, each further line indented past the label.
  if (t.collides_with) {
    const label = 'Never runs with ';
    wrap(String(t.collides_with).split('|').join(', '), ww - label.length)
      .forEach((l, i) => out.push(segLine([[i ? pad('', label.length) : label, i ? null : BOLD], [l, DIM]])));
  }
  if (t.result?.pr != null) {
    // A log that cannot be read says so on this line, never takes the ticket page down with it.
    let merge;
    try { merge = recordedMerge(t) ?? mergeOf(r, t, readMergeLog()); } catch (e) { merge = { text: `the merge log could not be read (${e.code ?? e.message})`, warn: true }; }
    if (merge) field('Merge', [[merge.text, merge.warn ? WARN : null]]);
  }
  // When the merged PR reached staging and production, each with the deployment that shows it, as the
  // post-merge watch recorded them (ship-times.mjs). A link is kept whole, on its own line.
  if (mergedPr(t) != null) {
    try {
      const ships = shipTimes(readPostMerge(r.stateDir), key, mergedPr(t));
      ['staging', 'prod'].filter((target) => ships[`${target}_at`]).forEach((target, i) => {
        field(i ? '' : 'Shipped', [[`${pad(TARGETS[target], 12)}${todayOrDay(Date.parse(ships[`${target}_at`]), now)}`, null]]);
        out.push({ ...segLine([[pad('', FIELD_W), null], [printable(ships[`${target}_url`]), DIM]]), whole: true });
      });
    } catch (e) { field('Shipped', [[`the post-merge record could not be read (${e.code ?? e.message})`, WARN]]); }
  }
  // Where it started and why (the pass's placeAtStart), or, for a cloud-able ticket not yet started,
  // that it is placed when it starts.
  if (t.start_place?.where) field('Place', [[t.start_place.where === 'cloud' ? 'cloud' : 'this computer', null], [` · ${t.start_place.why}`, DIM]]);
  else if (cloudAble(t) && t.state !== 'running') field('Place', [['cloud-able', null], [' · placed when it starts: the cloud while it has room', DIM]]);
  const branch = t.branch ?? tr.branch;
  if (branch) field('Branch', [[branch, DIM]], true);
  field('Open', width == null ? [['log ', null], [logPath(r, key), DIM]]
    : [['l', BOLD], [' log', null], ...(jiraUrl ? [['  ·  ', null], ['o', BOLD], [' Jira  ', null], [jiraUrl.replace(/^https?:\/\//, ''), DIM]] : [])], true);
  while (out.at(-1) === '') out.pop();
  return { head, rows, foot: out, can };
}

export const ticketScreen = (r, key, opts) => joined(ticketParts(r, key, opts));

// ---- the command -------------------------------------------------------------------------------

export class Usage extends Error {}

// Exact name first, then a unique prefix of the short name; owner/name and the slug match too. A
// repo's name is its standing batch; a named batch is `<repo>:<name>`, its `word`.
export function resolveRepo(repos, word) {
  const w = word.toLowerCase();
  const exact = repos.filter((r) => [r.name, r.word, r.id, ...(r.batch ? [] : [r.slug, r.slug.replace('__', '/')])].some((n) => n?.toLowerCase() === w));
  if (exact.length === 1) return exact[0];
  const hits = repos.filter((r) => r.name.toLowerCase().startsWith(w));
  if (hits.length === 1) return hits[0];
  // A prefix of one repo's name is that repo, its standing batch.
  const only = hits.filter((r) => !r.batch);
  if (only.length === 1 && hits.every((r) => r.slug === only[0].slug)) return only[0];
  if (hits.length) throw new Usage(`"${word}" matches ${hits.map((r) => r.word).join(' and ')}. Type more of the name.`);
  throw new Usage(`No repo "${word}". Set up here: ${repos.map((r) => r.word).join(', ')}.`);
}

const MOVES = ['up', 'down', 'top', 'bottom', 'move'];
const SHIPS = ['ships', 'when'];
const VERBS = ['show', ...MOVES, 'workers', 'supervisor', 'claim', 'set', 'ships', 'days'];
const isWrite = (v) => v.kind === 'move' || v.kind === 'workers';
// The changes to this computer, a repo or a follow check that print what they did, read back.
const LOCAL_KINDS = ['claim', 'machine-set', 'row-set'];
// A command that prints a line rather than opening a view.
const isCommand = (v) => isWrite(v) || ['supervisor', 'levers', 'parks', 'resolve', ...LOCAL_KINDS].includes(v.kind);
// Words as values: a run of words from one starting with " to one ending with it is one value, quotes off.
export function quotedWords(words) {
  const out = [];
  let open = null;
  for (const w of words) {
    if (open != null) { open.push(w); if (w.endsWith('"')) { out.push(open.join(' ').slice(1, -1)); open = null; } }
    else if (w.startsWith('"') && !(w.length > 1 && w.endsWith('"'))) open = [w];
    else out.push(w.length > 1 && w.startsWith('"') && w.endsWith('"') ? w.slice(1, -1) : w);
  }
  return open ? [...out, open.join(' ').replace(/^"/, '')] : out;
}
// `--days=<n>`'s whole number of days, PARKS_DAYS without it.
function daysFlag(words) {
  const f = words.find((a) => a.startsWith('--days='));
  if (f == null) return PARKS_DAYS;
  const n = /^--days=(\d+)$/.exec(f)?.[1];
  if (!n || Number(n) < 1) throw new Usage(`${f} is not a number of days: give --days=<n>, n from 1.`);
  return Number(n);
}
// The view a ships or days word names.
const etaView = (word, slug) => ({ kind: word.toLowerCase() === 'days' ? 'days' : 'timeline', slug });

// What the words name: a view, or a move or workers change. The one-shot command line and the
// screen's ":" prompt read the same words.
function target(repos, words) {
  const [repoWord, verb, keyWord, ...extra] = words.filter((a) => !a.startsWith('--'));
  if (!repoWord) return { kind: 'overview', all: words.includes('--all') };
  if (repoWord.toLowerCase() === 'costs') {
    if (keyWord) throw new Usage(`Unknown command "${words.filter((a) => !a.startsWith('--')).join(' ')}". Try desk-q costs [<repo>].`);
    return verb ? { kind: 'costs', ...costWord(repos, verb) } : { kind: 'costs' };
  }
  if (repoWord.toLowerCase() === 'levers') {
    if (verb) throw new Usage(`Unknown command "${words.filter((a) => !a.startsWith('--')).join(' ')}". Try desk-q levers [--plain].`);
    return { kind: 'levers' };
  }
  if (repoWord.toLowerCase() === 'parks') {
    if (keyWord) throw new Usage(`Unknown command "${words.filter((a) => !a.startsWith('--')).join(' ')}". Try desk-q parks [<repo>] [--days=<n>].`);
    return { kind: 'parks', slug: verb ? resolveRepo(repos, verb).slug : null, days: daysFlag(words) };
  }
  // `resolve <repo> <id> <option> [<text>]`: a needs-you item answered as /desk-needs-you records it.
  if (repoWord.toLowerCase() === 'resolve') {
    const [, , , pick, ...more] = words.filter((a) => !a.startsWith('--'));
    if (!pick) throw new Usage('Which item, and which option? desk-q resolve <repo> <id> <option> ["<text>"]: the id as the Queue shows it, the option by its number or name.');
    const r = resolveRepo(repos, verb);
    return { kind: 'resolve', slug: r.id, word: r.word, key: keyWord, pick, text: more.join(' ').replace(/^"([\s\S]*)"$/, '$1') };
  }
  // `machine set <key>=<value>…`: values in this computer's machine profile, through desk-env machine set.
  if (repoWord.toLowerCase() === 'machine') {
    const pairs = words.filter((a) => !a.startsWith('--')).slice(2);
    if (verb?.toLowerCase() !== 'set' || !pairs.length || pairs.some((p) => !/^[^=\s]+=/.test(p))) {
      throw new Usage('Which value? desk-q machine set <key>=<value>, such as release-channel=early or memory-ceiling=12.');
    }
    return { kind: 'machine-set', pairs };
  }
  // `ships [<repo>]` and `days [<repo>]` read before a repo name, and `<repo> ships` after one.
  if ([...SHIPS, 'days'].includes(repoWord.toLowerCase())) {
    if (keyWord) throw new Usage(`Unknown command "${words.filter((a) => !a.startsWith('--')).join(' ')}". Try desk-q ${repoWord.toLowerCase()} [<repo>].`);
    return etaView(repoWord, verb ? resolveRepo(repos, verb).id : null);
  }
  const r = resolveRepo(repos, repoWord);
  if (!verb) return { kind: 'repo', slug: r.id };
  const unknown = () => new Usage(`Unknown command "${[verb, keyWord, ...extra].filter(Boolean).join(' ')}". Verbs: ${VERBS.join(', ')}.`);
  if ([...SHIPS, 'days'].includes(verb)) { if (keyWord) throw unknown(); return etaView(verb, r.id); }
  if (!VERBS.includes(verb)) throw unknown();
  // The supervisor is the repo's, not its batch's, so a repo with no batch has one too.
  if (verb === 'supervisor') {
    if (extra.length || (keyWord != null && !['on', 'off', 'install'].includes(keyWord.toLowerCase()))) throw new Usage(`On, off, install or its status? desk-q ${r.repo} supervisor [on|off|install].`);
    return { kind: 'supervisor', slug: r.slug, op: keyWord?.toLowerCase() ?? 'status' };
  }
  // A config row is the repo's, so a repo with no batch has them too.
  if (verb === 'set') {
    const values = quotedWords(words.filter((a) => !a.startsWith('--')).slice(3));
    if (!keyWord || !values.length) throw new Usage(`Which row, and what value? desk-q ${r.repo} set <row> <value>: the row as desk-env ids names it, a value with spaces in double quotes, a list row's items one after another.`);
    return { kind: 'row-set', slug: r.slug, row: keyWord, values };
  }
  if (r.error) throw new Usage(`${r.name}: queue unreadable: ${r.error}`);
  if (!r.q) throw new Usage(`${r.name} has no batch yet.`);
  if (verb === 'claim') {
    if (!keyWord || extra.length !== 1) throw new Usage(`Which check, and for whom? desk-q ${r.word} claim <item> <session id or person>.`);
    return { kind: 'claim', slug: r.id, word: r.word, item: keyWord, who: extra[0] };
  }
  if (verb === 'workers') {
    if (keyWord == null) throw new Usage(`How many? desk-q ${r.word} workers <n>.`);
    if (extra.length) throw unknown();
    return { kind: 'workers', slug: r.id, n: keyWord };
  }
  if (!keyWord) throw new Usage(`Which ticket? desk-q ${r.word} ${verb} <KEY>${verb === 'move' ? ' <n>' : ''}.`);
  const key = [keyWord, keyWord.toUpperCase()].find((k) => r.q.tickets?.[k]);
  if (!key) throw new Usage(`${keyWord} isn't in ${r.name}'s queue.`);
  if (verb === 'move') {
    if (extra.length !== 1) throw new Usage(`Which position? desk-q ${r.word} move ${key} <n>.`);
    return { kind: 'move', slug: r.id, key, verb, to: extra[0] };
  }
  if (extra.length) throw unknown();
  return verb === 'show' ? { kind: 'ticket', slug: r.id, key } : { kind: 'move', slug: r.id, key, verb };
}

// ---- changes -----------------------------------------------------------------------------------

export const QUEUE_MJS = join(dirname(fileURLToPath(import.meta.url)), 'queue.mjs');
// The environment a child acts on batch `r` in, from `at` (checkoutOf's, or this process's).
export const queueEnv = (r, at = { env: process.env }) => ({ ...at.env, DESK_QUEUE: r.queuePath, DESK_AUTOPILOT_STATE: r.stateDir });

// Every change is a queue.mjs command, which takes the queue's lock. Its queue and state directory
// are the named repo's, passed explicitly: left to itself, queue.mjs picks the repo it is run in.
// A command that reads the repo's config or GitHub repo also needs `at`, its checkout (checkoutOf).
// { ok, code, out, err, why }: its stdout and stderr, and on a non-zero exit why it failed.
export function queueRun(r, args, at = { env: process.env }) {
  try {
    const out = execFileSync(process.execPath, [QUEUE_MJS, ...args], { cwd: at.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: queueEnv(r, at) });
    return { ok: true, code: 0, out, err: '', why: '' };
  } catch (e) {
    const err = String(e.stderr ?? '').trim().replace(/^queue: /, '');
    return { ok: false, code: e.status ?? null, out: String(e.stdout ?? ''), err, why: err || describeCrash(e) };
  }
}
function queueCmd(r, args) {
  const q = queueRun(r, args);
  if (!q.ok) throw new Usage(q.why);
}

// Positions are queue.mjs's (loadRepos), so a place here is the place passed on.
function moveTicket(r, key, verb, to) {
  const x = r.rows.find((y) => y.t.key === key);
  if (!x) throw new Usage(`${key} is done: only unfinished tickets have a place in the spawn order.`);
  const i = x.pos, last = r.places;
  if (x.k === 'running') throw new Usage(`${key} is running, so its position no longer matters. Nothing moved.`);
  if (x.k === 'failed') throw new Usage(`${key}'s worker stopped, so it has no place in the spawn order until it is requeued. Nothing moved.`);
  let n;
  if (verb === 'move') {
    if (!/^\d+$/.test(to) || Number(to) < 1 || Number(to) > last) throw new Usage(`Position ${to} is out of range: give 1 to ${last}. Nothing moved.`);
    n = Number(to);
  } else n = { up: i - 1, down: i + 1, top: 1, bottom: last }[verb];
  if (n < 1 || n > last || n === i) throw new Usage(`${key} is already at position ${i}. Nothing moved.`);
  queueCmd(r, ['move', key, String(n)]);
  const why = answeredPark(x.t, r.ctx) ? ` It is ${answeredText(r.q)}, then starts from here.`
    : clearsPark(x.t, r.ctx) ? ` It is ${clearsText(x.t)}, and starts from here.`
    : x.k === 'waiting' ? ` It still waits on ${unmergedBlockers(r.q, x.t).join(', ') || 'its blockers'}, then starts from here.`
    : x.k === 'stuck' ? ` It is still held outside this batch: moving it does not start it.`
      : x.k === 'needs' ? ' It still needs you first.' : unadmittedKey(x.k) ? ' It is not admitted yet: moving it does not start it.' : '';
  return `${key} → position ${n} of ${last}, placed by you.${why}`;
}

// Above the repo's cap is refused, with what raising the cap would take; above the machine's total
// goes ahead with a warning, since the memory gate still holds back spawns.
function setWorkers(repos, r, word) {
  const n = /^\d+$/.test(word) ? Number(word) : NaN;
  if (!Number.isInteger(n)) throw new Usage(`Workers must be a whole number from 0 to ${r.cap}. Nothing changed.`);
  const total = liveAllowed(repos.filter((x) => x !== r)) + n;
  const cap = machineCap();
  if (n > r.cap) {
    const block = { slug: r.slug, port: r.claim.port, last: r.claim.port + n };
    const standing = repos.filter((x) => !x.batch);
    const clash = portClashes(block, standing.map((x) => x.claim)).map((c) => `${standing.find((x) => x.slug === c.slug).name} (${c.port}–${c.last})`);
    throw new Usage(`${r.repo}'s cap is ${r.cap}, so ${n} workers is refused: nothing changed. `
      + `A cap of ${n} is an edit to §3b "Autopilot worker concurrency" in ${join(deskConfigRoot(), 'repos', r.slug, 'config.md')}. `
      + `It would hold ports ${block.port} to ${block.last}, ${clash.length ? `overlapping ${clash.join(' and ')}` : 'clear of every other repo'}, `
      + `and live batches would then allow ${total} against this machine's ${cap ?? '? (no machine profile)'}.`);
  }
  const was = r.workers;
  queueCmd(r, ['set-batch', `concurrency=${n}`, 'concurrency_by=user']);
  return `${r.name}: workers ${was} → ${n} (cap ${r.cap}), set by you. The next pass uses it.`
    + (n === 0 ? ' No new workers start, and running ones finish.' : '')
    + (cap != null && total > cap ? ` Live batches now allow ${total}, over this machine's ${cap}: allowed, and the memory gate holds new workers below ${gateGiB(repos)} GiB free.` : '');
}

// One confirmation line, or a Usage refusal that says what to do instead.
function apply(repos, v) {
  const r = repos.find((x) => x.id === v.slug);
  if (v.kind === 'supervisor') return v.op === 'install' ? supervisorInstall(r) : supervisor(r, v.op);
  if (v.kind === 'claim') return claimItem(r, v);
  if (v.kind === 'machine-set') return machineSet(v.pairs);
  if (v.kind === 'row-set') return rowSet(r, v);
  return v.kind === 'workers' ? setWorkers(repos, r, v.n) : moveTicket(r, v.key, v.verb, v.to);
}

// ---- resolving a needs-you item ----------------------------------------------------------------
// desk-q answers a needs-you item with the commands /desk-needs-you runs: needs-you.mjs list --json
// for the item's options and needs-you.mjs record for the one chosen, so the answer is recorded,
// requeued and logged exactly as the skill's is, by the person.

export const NEEDS_YOU_MJS = join(dirname(fileURLToPath(import.meta.url)), 'needs-you.mjs');
// The actions recorded with the person's text, as record takes them (TEXT_ACTIONS).
export const verbOf = (action) => action.split(' ')[0];
export const takesText = (action) => Object.hasOwn(TEXT_ACTIONS, verbOf(action));
export const needsText = (action) => TEXT_ACTIONS[verbOf(action)] === 'needs';
// An open question (a park, triage questions, an epic's drafted plan) is answered in free text: as a
// resume where the item offers one, so its ticket is requeued with the answer, else as an answer.
const QUESTION_KINDS = ['parked', 'triage', 'plan'];
export function freeTextAction(item) {
  const names = item.actions.map((a) => a.action);
  return QUESTION_KINDS.includes(item.kind) ? names.find((a) => a === 'resume') ?? names.find((a) => a === 'answer') ?? null : null;
}
// A needs-you.mjs child's environment: an answer from desk-q is the person's, never a default's take.
export const needsYouEnv = (env = process.env) => { const e = { ...env }; delete e[ASK_BY_ENV]; return e; };
// The item list --json names `key` by, preferring one in batch `word`, or null. Its own key wins over
// an item only naming it as its ticket (a proposal:<KEY> beside the ticket's park).
export function itemFor(list, key, word = null) {
  const items = list?.items ?? [];
  const own = items.filter((i) => i.key === key);
  const hits = own.length ? own : items.filter((i) => i.ticket === key);
  return hits.find((i) => i.batch === word) ?? hits[0] ?? null;
}
// The action `pick` names on `item`: its number as listed, its whole name, or a name only one action starts with.
export function optionFor(item, pick) {
  const acts = item.actions.map((a) => a.action);
  if (/^\d+$/.test(pick)) return acts[Number(pick) - 1] ?? null;
  if (acts.includes(pick)) return pick;
  const named = acts.filter((a) => verbOf(a) === pick);
  return named.length === 1 ? named[0] : null;
}
// needs-you.mjs record's arguments: an override names its decision id before the choice.
export function recordArgs(word, key, action, text = '') {
  const [verb, ...id] = action.split(' ');
  return ['record', word, key, verb, ...id, ...(text.trim() ? [text.trim()] : [])];
}
// The item's options as one line, numbered as list prints them, the recommended one marked.
export const optionsText = (item) => item.actions.map((a, i) => `${i + 1} ${a.action}${a.recommended ? ' (recommended)' : ''}`).join(' · ');
// What a needs-you.mjs run printed, for the screen's message. A MESSAGE line is for the live session
// running that batch, which desk-q cannot reach, so it says who to send it to.
export function recordSaid({ code, out, err }) {
  const lines = String(out ?? '').split('\n').filter((l) => l.trim())
    .map((l) => l.replace(/^MESSAGE ([^:]+): /, 'A live session runs that batch, so it was answered but not requeued. Send session $1 this: '));
  const e = String(err ?? '').trim();
  if (!lines.length && !e) return code === 0 ? 'Recorded.' : `needs-you.mjs exited ${code} and said nothing.`;
  return [...lines, ...(e ? [e] : [])].join('\n');
}
// What resolving `key` in `word` with option `pick` and `text` records, from list --json's `list`:
// { args } for needs-you.mjs, or { item, action, needsText: true } when the action records text not
// given yet. An item the list does not name (put off with not-now, or settled since) goes to record
// by the action's name, which takes it or says why not, as it does for the skill.
export function resolvePlan(list, { word, key, pick, text = '' }) {
  const item = itemFor(list, key, word);
  if (!item) {
    if (/^\d+$/.test(pick)) throw new Usage(`${key} is not on ${word}'s needs-you list now, so it has no numbered options. Name the action instead, such as drop.`);
    return { args: recordArgs(word, key, pick, text) };
  }
  const action = optionFor(item, pick);
  if (!action) throw new Usage(`${pick} is not one of ${key}'s options: ${optionsText(item)}.`);
  if (needsText(action) && !text.trim()) return { item, action, needsText: true };
  return { item, action, args: recordArgs(item.batch, item.key, action, text) };
}
// A desk command run to its end in `at` ({ cwd, env }): { code, out, err }.
export function nodeSync(script, args, at = { env: process.env }) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, ...args], { cwd: at.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: at.env }), err: '' };
  } catch (e) { return { code: e.status ?? 1, out: String(e.stdout ?? ''), err: String(e.stderr ?? e.message) }; }
}
// needs-you.mjs run to its end: { code, out, err }.
export const needsYouSync = (args) => nodeSync(NEEDS_YOU_MJS, args, { env: needsYouEnv() });
// The needs-you list --json for `word`, unsettled so it reads no GitHub, or a Usage saying why not.
export function needsList(word, res) {
  try { return JSON.parse(res.out); } catch { throw new Usage(`Could not read ${word}'s needs-you list: ${recordSaid(res)}`); }
}
// `desk-q resolve …` typed in the shell: what record printed, or a Usage with its refusal.
function resolveCommand(v, run = needsYouSync) {
  const p = resolvePlan(needsList(v.word, run(['list', '--json', '--no-settle', v.word])), v);
  if (p.needsText) throw new Usage(`${p.action} records your text: desk-q resolve ${v.word} ${v.key} ${v.pick} "<text>".`);
  const res = run(p.args);
  if (res.code !== 0) throw new Usage(recordSaid(res));
  return recordSaid(res);
}

// ---- the supervisor ----------------------------------------------------------------------------

export const NEEDS_LAUNCHD = 'The supervisor needs macOS launchd or Linux systemd, so it cannot run on this computer. Nothing changed.';
export const NEEDS_SYSTEMD = 'The supervisor needs systemctl --user to answer, and it does not here (on WSL, set systemd=true under [boot] in /etc/wsl.conf), so it cannot run on this computer. Nothing changed.';
// Why no supervisor can run on this computer, or null where one can.
export const noSupervisor = () => (!backend() ? NEEDS_LAUNCHD : canSupervise() ? null : NEEDS_SYSTEMD);

// The named repo's own checkout, { cwd, env }, so a child run there acts as that repo (its slug,
// config and GitHub repo) and not as the one this process runs in. `doing` ends the refusal.
export function checkoutOf(r, doing) {
  const root = repoDirs(r.slug).root;
  if (!root || /^TODO$/i.test(root)) throw new Usage(`${r.name}'s config has no §2 Primary repo root, so desk-q cannot find the repo to ${doing} in. Nothing changed.`);
  if (!existsSync(root)) throw new Usage(`${r.name}'s §2 Primary repo root, ${root}, does not exist here. Nothing changed.`);
  return { cwd: root, env: { ...otherRepoEnv(), DESK_REPO_DIR: root, DESK_REPO_ROOT: root } };
}

// supervisor.mjs, run in the named repo's own checkout, so its slug, state and queue are that repo's.
function supervisorRunner(r) {
  const at = checkoutOf(r, 'run its supervisor');
  return (sub, args) => supervisorRun(sub, args, { cwd: at.cwd, env: queueEnv(r, at) });
}

function supervisorState(r, run = supervisorRunner(r)) {
  const s = readSupervisorState(run);
  if (!s.state) throw new Usage(`${r.name}: could not read the supervisor's status: ${s.err}`);
  return s;
}

// `on` and `off` say what changed in one line; a refusal or a failure says nothing changed.
function supervisor(r, op) {
  const no = noSupervisor();
  if (no) {
    if (op === 'status') return `${r.name}: no supervisor. ${no.replace(' Nothing changed.', '')}`;
    throw new Usage(no);
  }
  const run = supervisorRunner(r);
  const was = supervisorState(r, run);
  if (op === 'status') {
    const state = { loaded: `on: installed and loaded, a pass every ${was.every}s`,
      installed: `installed but not loaded, so no passes run. Turn it on: desk-q ${r.name} supervisor on`,
      none: `off: not installed. Turn it on: desk-q ${r.name} supervisor on` }[was.state];
    return `${r.name}: the supervisor is ${state}.\n${was.last ? `Last log line: ${was.last}` : 'No supervisor log yet.'}`;
  }
  if (op === 'on') {
    if (was.state === 'loaded') return `${r.name}: the supervisor is already on, a pass every ${was.every}s. Nothing changed.`;
    const s = turnOn(was, run);
    if (s.code !== 0) {
      throw new Usage(`${r.name}: the supervisor could not be turned on: ${s.err}. It is ${was.state === 'none' ? 'still off' : 'still installed but not loaded'}.`);
    }
    const every = /every (\d+)s/.exec(s.out.join(' '))?.[1];
    return `${r.name}: supervisor on. It runs a pass ${every ? `every ${every}s ` : ''}and at login, for a batch handed over at Stage 4.`;
  }
  if (was.state === 'none') return `${r.name}: the supervisor is already off. Nothing changed.`;
  const s = run('uninstall');
  if (s.code !== 0) throw new Usage(`${r.name}: the supervisor could not be turned off: ${s.err}. It is still ${was.state === 'loaded' ? 'on' : 'installed'}.`);
  return `${r.name}: supervisor off. No further passes run, and running workers carry on to their end (so does a merge driver it started).`;
}

// ---- a repo's and this computer's own changes ---------------------------------------------------
const BIN = dirname(fileURLToPath(import.meta.url));
export const RUN_BY_MJS = join(BIN, 'run-by.mjs');
export const DESK_ENV_CLI = join(BIN, 'desk-env-cli.mjs');
const saidBy = (res) => [String(res.out ?? '').trim(), String(res.err ?? '').trim()].filter(Boolean).join('\n');

// `<repo> supervisor install`: run-by.mjs ensure in the repo's own checkout, which installs and loads its
// supervisor where it is not (and rewrites a loaded agent whose PATH names a release folder), then this
// computer's GitHub mirror. A failure is a Usage with the error and the command to retry.
export function supervisorInstall(r, run = nodeSync) {
  const at = checkoutOf(r, 'install its supervisor');
  const again = `desk-q ${r.repo} supervisor install`;
  const res = run(RUN_BY_MJS, ['ensure'], { cwd: at.cwd, env: queueEnv(r, at) });
  let o = null;
  try { o = JSON.parse(String(res.out ?? '').trim().split('\n').at(-1)); } catch { /* said below */ }
  if (!o) throw new Usage(`${r.name}: the supervisor install said nothing readable${saidBy({ err: res.err }) ? `: ${saidBy({ err: res.err })}` : ''}. Retry: ${again}`);
  if (!o.ok) throw new Usage(`${r.name}: the supervisor could not be installed: ${o.error}. Retry: ${o.retry ?? again}`);
  const m = o.mirror;
  const mirror = !m ? '' : m.ok ? ` This computer's GitHub mirror is ${m.installed ? 'installed now' : 'already installed'}.`
    : ` This computer's GitHub mirror could not be installed: ${m.error}.`;
  // ensure still answers ok where it could not rewrite a loaded agent whose PATH names a release folder,
  // with the error beside it: the reload may have left the agent unloaded, so it is a failure here.
  if (o.error) throw new Usage(`${r.name}: the supervisor is installed, but ${o.error}.${mirror} Retry: ${o.retry ?? again}`);
  const did = o.installed ? 'supervisor installed and loaded'
    : o.rewritten ? "the supervisor was already installed, and its agent was rewritten and reloaded with its PATH through desk's own bin folder"
      : 'the supervisor was already installed and loaded, so nothing changed there';
  return `${r.name}: ${did}.${mirror}${m && !m.ok ? ` Retry: ${again}` : ''}`;
}

// `<repo> claim <item> <who>`: needs-you.mjs claim, for the session `who` names where a session of that id
// has a transcript here, else for a person of that name, then the claim read back from the register.
export function claimItem(r, v, run = needsYouSync, hasSession = (s) => !!transcriptOf(s)) {
  const res = run(['claim', v.word, v.item, hasSession(v.who) ? '--by' : '--for', v.who]);
  if (res.code !== 0) throw new Usage(recordSaid(res));
  const key = [v.item, `follow:${v.item}`].find((k) => liveClaim(r, k));
  const c = key ? liveClaim(r, key) : null;
  return `${recordSaid(res)}\n${c ? `Read back: ${key} is checking (${c.session ?? c.person}), claimed at ${hhmm(Date.parse(c.at))}.` : `Read back: no live claim on ${v.item} found in ${r.name}'s register.`}`;
}

// `machine set <key>=<value>…`: desk-env machine set, which checks every value first, keeps the profile's
// previous copy and prints each value read back from the file.
export function machineSet(pairs, run = nodeSync) {
  const res = run(DESK_ENV_CLI, ['machine', 'set', ...pairs]);
  if (res.code !== 0) throw new Usage(saidBy(res) || `desk-env machine set exited ${res.code}. Nothing written.`);
  return saidBy(res);
}

// `<repo> set <row> <value>…`: desk-env row set in the repo's own checkout, which checks the value against
// the row's form, keeps the config's previous copy and prints the value read back from the file.
export function rowSet(r, v, run = nodeSync) {
  const res = run(DESK_ENV_CLI, ['row', 'set', v.row, ...v.values], checkoutOf(r, 'change its config'));
  const said = saidBy(res).replace(/^desk-env row set: /, '');
  if (res.code !== 0) throw new Usage(`${r.name}: ${said || `desk-env row set exited ${res.code}. Nothing written.`}${/takes one value, not/.test(said) ? `${said.endsWith('.') ? '' : '.'} Put a value with spaces in double quotes.` : ''}`);
  return `${r.name}: ${said}`;
}

function checkFlags(argv) {
  const unknown = argv.filter((a) => a.startsWith('--') && !['--plain', '--all', '--help', '--json'].includes(a) && !a.startsWith('--days='));
  if (unknown.length) throw new Usage(`Unknown option ${unknown.join(' ')}. Options: --plain, --all, --json, --days=<n> (parks).`);
}

function loadOrRefuse(now, word = null) {
  const repos = loadRepos(now, word);
  if (!repos.length) throw new Usage('No repo is set up for desk on this machine. Run /desk-setup in a repo first.');
  return repos;
}

// `desk-q levers`: opens the page as v does, rebuilding it first when it is due, `say` printing that it
// is updating. --plain prints the Levers line, less its arrow, and the page's path.
function leversCommand(argv, { now, opener, rebuild, say }) {
  const p = pageState({ now });
  if (argv.includes('--plain')) return `${leversText(p, now)}\n${p.file}`;
  if (!leversDue(p)) return openLeversPage(p, opener);
  say('Updating Levers…');
  rebuild();
  return openLeversPage(pageState({ now: Date.now() }), opener, p.builtAt);
}

// The repo `desk-q <repo> …` loads alone (loadRepos), else null for every repo. Costs, ships, days and
// levers read every repo, and so does a workers change, which is weighed against every live batch's
// workers and every repo's ports. Of the --json views, whose first word is the view, only repo and
// ticket name a repo, in their second word.
function scopeWord(argv) {
  const [first, verb] = argv.filter((a) => !a.startsWith('--'));
  if (argv.includes('--json')) return ['repo', 'ticket'].includes(first?.toLowerCase()) && verb ? verb : null;
  if (first?.toLowerCase() === 'resolve') return verb ?? null;
  return first && !['costs', ...SHIPS, 'days', 'levers', 'parks', 'machine'].includes(first.toLowerCase()) && verb !== 'workers' ? first : null;
}

// One build: each git, launchctl and ps question it asks runs once (build-memo.mjs).
export const run = (argv, opts) => oneBuild(() => runView(argv, opts));

// Whether the words name a view that writes nothing, so it may be built again once its reads land:
// home, a repo, a ticket, the Timeline, By day, and --json's home, repo, ticket and usage.
export function settles(argv) {
  if (argv.includes('--help')) return false;
  const [first, verb, key] = argv.filter((a) => !a.startsWith('--')).map((w) => w.toLowerCase());
  if (argv.includes('--json')) return ['home', 'repo', 'ticket', 'usage'].includes(first);
  if (!first) return true;
  if (['costs', 'levers', 'parks', 'resolve'].includes(first)) return false;
  if ([...SHIPS, 'days'].includes(first)) return true;
  return !verb || (verb === 'show' && key != null) || [...SHIPS, 'days'].includes(verb);
}

// run()'s output with no process started while it builds: the commands the view's last build asked
// (desk-q-start.mjs) start at once, and the view is built once they land, again for any it asks that
// had not (build-memo.mjs settle). Only for a view that settles.
export async function settledRun(argv, opts) {
  const key = readsKey(viewKey(argv), opts?.repos != null);
  holdReads();
  try {
    prefetch(savedReads(key));
    await readsLanded();
    const out = await settle(() => run(argv, opts));
    saveReads(key, askedKeys());
    return out;
  } finally { releaseReads(); }
}

// The cost cache's check, as the open screen runs it: Costs, plain or --json, starts a reading when a
// supplier is due, so a person who never opens the screen still gets one. Never waits, never fails.
export const costCheck = (costWith, now) => { try { costWith({ now }); } catch { /* the next run tries again */ } };

// `repos`: the listing already read (desk-ui's, modelRepos), in place of reading the files.
function runView(argv, { now = Date.now(), opener = systemOpener, rebuild = () => refreshLevers(), say = (s) => console.log(s), repos: given = null, costWith = startRefresh, needsYou = needsYouSync } = {}) {
  if (argv.includes('--help')) return 'usage: desk-q [--plain] [--all] | desk-q [--plain] <repo> [show <KEY>] | desk-q ships|days [<repo>] | desk-q costs [<repo>]\n'
    + '       desk-q <repo> up|down|top|bottom <KEY> | desk-q <repo> move <KEY> <n> | desk-q <repo> workers <n>\n'
    + '       desk-q resolve <repo> <id> <option> ["<text>"]\n'
    + '       desk-q <repo> supervisor [on|off|install] | desk-q levers [--plain] | desk-q rollback <commit> | desk-q rollback --unpin\n'
    + '       desk-q <repo> claim <item> <session id or person> | desk-q <repo> set <row> <value>... | desk-q machine set <key>=<value>...\n'
    + '       desk-q parks [<repo>] [--days=<n>]\n'
    + '       desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>]\n'
    + '       desk-q audit [<repo>] | desk-q whats-new [--plain] | desk-q whats-new on <setting>\n'
    + '       desk-q --profile home | <repo> | <repo> show <KEY> | ships|days [<repo>] | --json home|repo|ticket|usage ...\n'
    + 'On the screen, ? lists every action and its key.';
  checkFlags(argv);
  const word = scopeWord(argv);
  const repos = given ?? loadOrRefuse(now, word);
  if (argv.includes('--json')) return jsonCommand(repos, argv, now, costWith);
  const v = target(repos, argv);
  if (v.kind === 'levers') return leversCommand(argv, { now, opener, rebuild, say });
  if (v.kind === 'supervisor' || LOCAL_KINDS.includes(v.kind)) return apply(repos, v);
  if (v.kind === 'parks') return parksScreen(repos, v.slug, { now, days: v.days });
  if (v.kind === 'resolve') return resolveCommand(v, needsYou);
  if (v.kind === 'overview') return overview(repos, { all: v.all, now });
  // Piped, the Timeline is drawn as plain text; --plain asks for the one-line-per-ticket list instead.
  if (v.kind === 'timeline') return argv.includes('--plain') ? shipsScreen(repos, v.slug, { now }) : timelineScreen(repos, v.slug, { now });
  if (v.kind === 'days') return daysScreen(repos, v.slug, { now });
  if (v.kind === 'costs') {
    costCheck(costWith, now);
    return v.name !== undefined ? supplierScreen(repos, v.name, { now, label: v.label ?? v.name }) : costsScreen(repos, { now });
  }
  if (isWrite(v)) {
    const said = apply(repos, v);
    // The change read back in a build of its own, so nothing the first build remembered is shown.
    return newBuild(() => {
      const after = loadOrRefuse(now, word);
      return `${said}\n\n${repoScreen(after.find((x) => x.id === v.slug), { now, usage: usageOf(after, now, after.filter((x) => x.id === v.slug)) })}`;
    });
  }
  const r = v.kind === 'repo' ? repoPlace(repos, v.slug) : repos.find((x) => x.id === v.slug);
  return v.kind === 'repo' ? repoScreen(r, { now, usage: usageOf(repos, now, [r]) }) : ticketScreen(r, v.key, { now });
}

// ---- --json: the same views as data ------------------------------------------------------------
// Each view's figures, read by the same functions its screen draws them with, beside the screen's
// plain lines (`lines`). Every input carries its age, as levers-view.mjs's view.json does.
// The typedefs below are the views' JSON as desk-ui reads it; CI's type check holds the code to them.

/** @typedef {{ as_of: string | null, age_s: number | null }} InputAge */
/** @typedef {InputAge & { batch: string }} QueueAge */
/** @typedef {{ kind: string, [k: string]: unknown }} RowOpen */
/** @typedef {{ head: string[], rows: { id: string | null, line: string, open: RowOpen | null }[], foot: string[] }} PlainLines */
/**
 * Every view's envelope: the format version, the view's name, when it was built, each input's age and
 * the screen's plain lines.
 * @template {string} V
 * @template I
 * @typedef {{ v: number, view: V, generated_at: string, inputs: I, lines: PlainLines }} JsonEnvelope
 */
/** @typedef {{ utilization: number, resetsAt: number }} UsageWindow */
/** @typedef {{ five_hour: UsageWindow | null, seven_day: UsageWindow | null, at: number | null, none: string[] }} UsageReading */
/** @typedef {{ reading: UsageReading, running: number, held: boolean, held_by: string[], pct: { five_hour: number | null, seven_day: number | null } | null }} UsageFigures */
/** @typedef {{ id: string, slug: string, name: string }} RepoIdentity */
/**
 * A repo row (repoRow) as homeJson and repoFigures read it: only the fields their JSON copies, so a
 * field computed from the wrong one, or from one not listed here, fails the check.
 * @typedef {RepoIdentity & { error: string | null, live: boolean, last: number | null, done: number,
 *   workers: number | null, cap: number, batch?: string | null, word?: string, batches?: Batch[] }} Batch
 */
/**
 * Any loaded batch or repo row, as usageOf reads it: its name typed, the rest open.
 * @typedef {{ slug: string, name: string, [k: string]: any }} RowRef
 */
/**
 * @typedef {RepoIdentity & { error: null, live: boolean, last_pass_at: string | null, last_pass: string,
 *   running: number, ready: number, merging: number, waiting: number, needs_you: number, put_off: number, for_session: number, done: number,
 *   workers: { running: number, allowed: number | null, cap: number, cap_now: number, cap_why: string | null, ready_no_slot: number, ready_no_place: number },
 *   all_done_by: string, wait_cause: string | null,
 *   batches: { id: string, name: string, running: number, needs_you: number }[], production_broken: string[],
 *   jira_browse: string | null, supervisor_off: boolean, run_by: string | null, no_slot_holders: { key: string, ready: number, state: string | null }[] }} RepoFigures
 */
/** @typedef {RepoIdentity & { error: string }} RepoFault */
/**
 * @typedef {{ state: string, text: string, fault: string | null, page: string | null, built: InputAge,
 *   figures: Record<string, unknown> | null }} LeversFigures
 */
/**
 * @typedef {JsonEnvelope<'home', { queues: QueueAge[], usage: InputAge, levers: InputAge, memory: InputAge }> & {
 *   needs_you: { count: number, put_off: number, for_session: number, oldest_at: string | null },
 *   machine: { running: number, cap: number | null, room: number, avail_gib: number },
 *   health: { failing: string[] },
 *   levers: LeversFigures, usage: UsageFigures, repos: (RepoFigures | RepoFault)[], no_batch: string[] }} HomeView
 */
/**
 * @typedef {{ key: string, group: string | null, state: string | null, pos: number | null, placed: boolean,
 *   lane: string | null, pr: number | null, pr_url: string | null, line: string }} RepoTicket
 */
/**
 * @typedef {JsonEnvelope<'repo', { queues: QueueAge[], usage: InputAge }> & {
 *   repo: RepoFigures | (RepoIdentity & { error: string | null }), tickets: RepoTicket[], usage: UsageFigures }} RepoView
 */
/**
 * @typedef {JsonEnvelope<'ticket', { queues: QueueAge[] }> & { ticket: { key: string, repo: string, state: string | null,
 *   group: string | null, pos: number | null, lane: string | null, stage: number | string | null, pr: number | null } }} TicketView
 */
/**
 * @typedef {{ tool: string, label: string | null, name: string | null, off: boolean, plan: string | null, default: boolean, fallback: boolean,
 *   pinned: string[], workers: number | null, reading: UsageReading | null, read: InputAge, limit: { type: string, at: number | null } | null }} UsageLogin
 */
/**
 * @typedef {JsonEnvelope<'usage', { usage: (InputAge & { login: string | null })[] }> & {
 *   logins: UsageLogin[], following: string[] }} UsageView
 */
/**
 * @typedef {{ name: string, total: number | null, by: Record<string, number>, credits: number,
 *   cantRead: { account?: string, supplier?: string, text?: string } | null, free: boolean, freePlan: boolean,
 *   reads: { supplier: string, at: string | number | null, failedAt: string | number | null }[] }} CostName
 */
/**
 * The month the charges are for (cost-cache.mjs fullMonth): `from` and `to` are YYYY-MM-DD.
 * @typedef {{ year: number, month: number, from: string, to: string }} CostPeriod
 */
/**
 * @typedef {{ period: CostPeriod, total: number, suppliers: { supplier: string, total: number }[], names: CostName[],
 *   shared: number | null, credits: number }} CostCharges
 */
/**
 * @typedef {JsonEnvelope<'costs', { costs: (InputAge & { supplier: string })[] }> & {
 *   name: string | null, charges: CostCharges | { period: CostPeriod, name: CostName | null } | null,
 *   listPrice?: { period: any, repos: Record<string, { claude: number, codex: number }>, other: { claude: number, codex: number },
 *     unpriced: { claude: number, codex: number } } | null,
 *   fees?: { tool: string, name: string, plan: string | null, usd: number | null }[] }} CostsView
 * `listPrice` and `fees` are on the all-names view only: each repo's Claude and Codex use this month at
 * list prices (cost-cache.mjs use.json), and each login's subscription fee as subscriptions.md records it.
 */

export const JSON_VERSION = 1;
const JSON_VIEWS = ['home', 'repo', 'ticket', 'usage', 'costs'];
const msOf = (t) => (typeof t === 'number' ? (Number.isFinite(t) ? t : null) : t == null ? null : ((n) => (Number.isNaN(n) ? null : n))(Date.parse(t)));
const isoOf = (t) => ((ms) => (ms == null ? null : new Date(ms).toISOString()))(msOf(t));
// When an input was read, and how many seconds old that is now.
/** @type {(t: number | string | null | undefined, now: number) => InputAge} */
export const inputAge = (t, now) => ((ms) => ({ as_of: isoOf(ms), age_s: ms == null ? null : Math.max(0, Math.round((now - ms) / 1000)) }))(msOf(t));
export const mtimeOf = (f) => { try { return statSync(f).mtimeMs; } catch { return null; } };
/** @type {(s: any) => PlainLines} */
const plainParts = (s) => ({ head: s.head.map(textOf), rows: s.rows.map((x) => ({ id: x.id ?? null, line: textOf(x), open: x.open ?? null })), foot: s.foot.map(textOf) });
/**
 * @template {string} V
 * @template I
 * @template B
 * @param {V} view
 * @param {number} now
 * @param {I} inputs
 * @param {B} body
 * @param {any} parts
 * @returns {JsonEnvelope<V, I> & B}
 */
const envelope = (view, now, inputs, body, parts) => ({ v: JSON_VERSION, view, generated_at: new Date(now).toISOString(), inputs, ...body, lines: plainParts(parts) });
// Each batch's queue, by its file's last write.
/** @type {(list: any[], now: number) => QueueAge[]} */
const queueAges = (list, now) => list.flatMap((r) => r.batches ?? [r]).filter((b) => b.queuePath).map((b) => ({ batch: b.word ?? b.name, ...inputAge(mtimeOf(b.queuePath), now) }));

// A repo row's figures, each the home table's column of the same name.
/** @param {Batch} r @param {ReturnType<typeof needsCount>} needs @param {number} now @param {boolean} checkin @returns {RepoFigures | RepoFault} */
function repoFigures(r, needs, now, checkin) {
  const id = { id: r.id, slug: r.slug, name: r.name };
  if (r.error) return { ...id, error: r.error };
  return { ...id, error: null, live: !!r.live, last_pass_at: isoOf(r.last), last_pass: lastPass(r, now)[0],
    running: count(r, 'running'), ready: count(r, 'ready'), merging: count(r, 'merging'), waiting: waitingCount(r, needs),
    needs_you: needs.shown, put_off: needs.putOff, for_session: checksOf(needs), done: r.done,
    workers: { running: workersRunning(r), allowed: r.workers, cap: r.cap, cap_now: capNow(r)?.n ?? r.cap, cap_why: capNow(r)?.why ?? null, ready_no_slot: Math.max(0, unslotted(r)),
      ready_no_place: placeless(r) },
    all_done_by: queueDone(r, now, checkin), wait_cause: waitCause(r, needs) ?? null,
    batches: (r.batches ?? []).filter((b) => b.batch).map((b) => ({ id: b.id, name: b.word, running: count(b, 'running'), needs_you: needsCount(b).shown })),
    production_broken: needs.rows.filter((x) => PRODUCTION_BROKEN.test(x.t.park?.question ?? '')).map((x) => x.t.key),
    jira_browse: jiraBrowseOf(r.slug),
    supervisor_off: supervisorOff(r), run_by: /** @type {any} */ (r).run?.by ?? null, no_slot_holders: slotHolders(r) };
}
// The ready tickets the app's "ready, no free slot" callout counts (workers.ready_no_place): those a
// worker or machine slot holds (unslotted) and those a shared file's budget holds, whose holders
// slotHolders names in its hover card. workers.ready_no_slot, which scripts read, and desk-q's own
// "ready with no free slot" stay unslotted's, slot holds alone.
/** @param {any} r a repo row (Batch) or one of its loaded batches, whose `rows` Batch does not type @returns {number} */
const placeless = (r) => (r.batches ? r.batches.reduce((a, b) => a + placeless(b), 0)
  : (r.rows ?? []).filter((x) => x.k === 'ready' && ['slot', 'files'].includes(startHold(r, x.t)?.kind ?? '')).length);
// The tickets holding ready ones back on a shared file's budget (holdersOf), over every batch of the
// repo: each holder's key, how many ready tickets it holds, most first, and its state key in the repo's
// Queue (running, a handoff's waiting, …), null for a holder no batch of the repo lists (another batch's).
/** @param {Batch} r @returns {{ key: string, ready: number, state: string | null }[]} */
function slotHolders(r) {
  const held = new Map(), state = new Map();
  for (const b of /** @type {any[]} */ (r.batches ?? [r])) {
    for (const x of [...(b.rows ?? []), ...(b.prs ?? [])]) state.set(x.t.key, x.k);
    for (const x of b.rows ?? []) if (x.k === 'ready') for (const k of holdersOf(b, x.t)) held.set(k, (held.get(k) ?? 0) + 1);
  }
  return [...held].map(([key, ready]) => ({ key, ready, state: state.get(key) ?? null })).sort((a, c) => c.ready - a.ready || a.key.localeCompare(c.key));
}
// Where a repo's ticket pages live on its §4 Jira site, `https://<site>/browse/`, the key to append;
// null where it has no site.
export function jiraBrowseOf(slug) {
  const s = String(repoConfigValue(slug, 'jira-site') ?? '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return s && !isNone(s) ? `https://${s}/browse/` : null;
}

// The Levers line's figures: `state` is the line's (`fault`, `unbuilt`, `stale`, else the view's own),
// `figures` the view.json line it reads, `text` the line as home shows it (`opts` as leversLine's).
/** @returns {LeversFigures} */
export function leversJson(p, now, opts) {
  const fault = leversFault(p);
  const state = fault ? 'fault' : !p.page ? 'unbuilt' : p.stale ? 'stale' : p.view.line.state;
  return { state, text: leversText(p, now, opts), fault: fault ?? null,
    page: p.page ? p.file : null, built: inputAge(p.builtAt, now), figures: p.view?.line ?? null };
}

// The health watchdog's checks failing in any shown batch, by id, as each batch's last health run
// recorded them.
/** @type {(list: any[]) => { failing: string[] }} */
function healthJson(list) {
  const failing = new Set(list.flatMap((r) => r.batches ?? [r]).filter((b) => b.stateDir).flatMap((b) => failingChecks(b.stateDir)));
  return { failing: [...failing].sort() };
}

// `pct`: each window's use at `now`, null for one the reading has none of, and null with no reading.
/** @type {(u: ReturnType<typeof usageOf>, now: number) => UsageFigures} */
const usageJson = (u, now) => {
  const r = u.reading;
  const pct = r?.at == null ? null : { five_hour: null, seven_day: null };
  for (const k of pct ? Object.keys(pct) : []) if (r[k] && !r.none?.includes(k)) pct[k] = windowUse(r[k], now).pct;
  return { reading: r, running: u.running, held: u.held, held_by: u.heldBy, pct };
};

/**
 * @param {Batch[]} repos
 * @param {{ all?: boolean, now?: number, avail?: number, cap?: number | null, gate?: number, perWorker?: number, checkin?: boolean }} [opts]
 * @returns {HomeView}
 */
export function homeJson(repos, { all = false, now = Date.now(), avail = availableGiB(), cap = machineCap(), gate = gateGiB(repos), perWorker = workerGB(), checkin = false } = {}) {
  const shown = shownRepos(repos, all), list = /** @type {Batch[]} */ (byRepo(shown));
  const ok = list.filter((r) => !r.error);
  const count = homeNeeds(repos, now);
  /** @type {Map<Batch, ReturnType<typeof needsCount>>} */
  const needs = new Map(ok.map((r) => /** @type {[Batch, ReturnType<typeof needsCount>]} */ ([r, count(r)])));
  const running = machineRunning(repos);
  const levers = pageState({ now });
  const usage = usageOf(repos, now, list);
  const none = repos.filter((r) => !repos.some((x) => x.slug === r.slug && hasBatch(x)));
  const parts = overviewParts(repos, { all, now, avail, cap, gate, perWorker, checkin, count });
  return envelope('home', now, { queues: queueAges(list, now), usage: inputAge(usage.reading?.at, now), levers: inputAge(levers.builtAt, now), memory: inputAge(now, now) }, {
    needs_you: { count: ok.reduce((a, r) => a + needs.get(r).shown, 0), put_off: ok.reduce((a, r) => a + needs.get(r).putOff, 0), for_session: ok.reduce((a, r) => a + checksOf(needs.get(r)), 0), oldest_at: isoOf(oldestNeed(ok, needs)) },
    machine: (() => {
      const mem = machineMemory(repos, { cap });
      const w = weightedRoom(headroom({ running, cap, avail, gate, perWorker }), mem);
      return { running, cap: cap ?? null, room: w.room, avail_gib: avail, ...(mem ? { gb_used: mem.used, gb_ceiling: mem.ceiling, room_light: w.light } : {}) };
    })(),
    health: healthJson(ok),
    levers: leversJson(levers, now, { personHeld: shown.some(personHeld) }),
    usage: usageJson(usage, now),
    repos: list.map((r) => repoFigures(r, needs.get(r), now, checkin)),
    no_batch: none.map((r) => r.name),
  }, parts);
}

// One repo's or batch's Queue: its home figures, and each ticket row under the group the screen shows it in.
/** @returns {RepoView} */
export function repoJson(repos, r, { now = Date.now(), checkin = false } = {}) {
  const usage = usageOf(repos, now, [r]);
  const parts = repoParts(r, { now, usage, title: true });
  const groupKey = new Map(GROUPS.map(([name, k]) => [name, k]));
  const all = [...(r.rows ?? []), ...(r.prs ?? [])];
  const tickets = [];
  let group = null;
  for (const row of parts.rows) {
    if (row.open?.kind !== 'ticket') { group = groupKey.get(String(row.segs?.[0]?.[0] ?? '').trim()) ?? group; continue; }
    const x = all.find((y) => y.t.key === row.id);
    const pr = x ? prLinkOf(r, x.t) : null;
    tickets.push({ key: row.id, group, state: x?.k ?? null, pos: x?.pos ?? null, placed: !!x?.t.placed, lane: x ? rowLane(x.b ?? r, x.t) : null, pr: pr?.number ?? null, pr_url: pr?.url ?? null, line: row.line });
  }
  const repo = r.error || !r.q ? { id: r.id, slug: r.slug, name: r.name, error: r.error ?? null } : repoFigures(r, needsCount(r), now, checkin);
  return envelope('repo', now, { queues: queueAges([r], now), usage: inputAge(usage.reading?.at, now) }, { repo, tickets, usage: usageJson(usage, now) }, parts);
}

// What the desk app's Queue reads (desk-ui GET /api/repos/<id>): the repo's or batch's home figures, who
// runs its passes, and every row desk-q's Queue draws, under the group the app shows it in (desk-q's
// state keys): ticket rows in queue order, then each counted item that is not a ticket row (a step, an
// ask, a sign-in, …; `kind` says which) as desk-q adds them, so a count never names more than the rows
// show: needs, follow (For a session), fyi (For your information, counted nowhere), putoff (put off with not-now, which no count includes), the
// rest, and done (what the header's done figure counts: done today, archived ones included), newest merge first. `need` is desk-q's WHAT IT NEEDS and `starts` / `ships` its STARTS
// and SHIPS; `holders` are the tickets a ready one waits for on a shared file's budget, and `behind` its
// unmerged blockers. A repo with no batch yet has only its items, and figures only while a session's ask
// gives it a home row.
export function queuePageJson(r, { now = Date.now(), checkin = false } = {}) {
  // `unreadable`: each batch of a merged row whose queue cannot be read, said as desk-q's Queue head says it.
  const id = { v: JSON_VERSION, generated_at: new Date(now).toISOString(), id: r.id, slug: r.slug, name: r.name, repo: r.repo ?? r.name, jira_browse: jiraBrowseOf(r.slug),
    unreadable: (r.unreadable ?? []).map(unreadableText) };
  if (r.error) return { ...id, error: r.error, figures: null, passes: null, rows: [] };
  const { nc, gk } = needsGroups(r);
  // A row put off reads as put off, and a step-held one as waiting, as desk-q labels them (LABEL[gk(x)]).
  const item = (k) => (it) => {
    const { need, what } = itemTexts(r, it);
    return { key: itemKey(it.t, it.item), kind: it.item.kind ?? 'item', group: k, state: k === AFTER || k === FYI || k === PUT_OFF ? k : 'needs', pos: null, need,
      holders: [], behind: [], starts: '—', ships: '—', title: what || null, lane: null, size: null };
  };
  // An item for information only (needs-you.mjs forInfo) is in fyi, For your information, as desk-q draws it.
  const items = [...nc.items.map(item('needs')), ...[...nc.follows, ...nc.checking].map(item(AFTER)), ...(nc.fyi ?? []).map(item(FYI)), ...nc.offItems.map(item(PUT_OFF))];
  // A repo with no batch but a session's ask has home's row for it (hasBatch), so its header counts what its rows show.
  // A merged row's lead may have no queue while another of its batches has one, so every batch is asked.
  if (!(r.batches ?? [r]).some((b) => b.q)) return { ...id, error: null, figures: r.asks?.length ? repoFigures(r, nc, now, checkin) : null, passes: null, rows: items };
  const bs = r.batches ?? [r];
  const Fs = new Map(bs.map((b) => [b, forecastOf(b, { now, checkin })]));
  const of = (x) => x.b ?? r;
  const row = (x) => {
    const b = of(x), F = Fs.get(b), t = x.t, tr = triageOf(b, t.key) ?? {};
    return { key: t.key, group: groupOf(gk(x)), state: gk(x), pos: x.pos ?? null, need: segText(needSegs(b, x, now)),
      holders: x.k === 'ready' ? holdersOf(b, t) : [], behind: unmergedBlockers(b.q, t),
      starts: startsText(b, F, x, now), ships: shipsText(F, x, now), title: summaryOf({ r: b, x }) || null,
      lane: rowLane(b, t), size: tr.size ?? null, batch: b.batch ?? null };
  };
  // The tickets the header's done figure counts (doneToday): done today, archived ones included.
  const done = bs.flatMap((b) => (b.q ? doneTodayEntries(b.q, now) : []).map(([key, t]) => {
    const tr = triageOf(b, key) ?? {};
    return [String(isoOrNull(t.merged_at) ?? ''), { key, group: 'done', state: 'done', pos: null, need: '', holders: [], behind: [],
      starts: '—', ships: '—', title: tr.summary ?? null, lane: rowLane(b, t), size: tr.size ?? null }];
  })).sort(([a], [c]) => c.localeCompare(a)).map(([, x]) => x);
  return { ...id, error: null, figures: repoFigures(r, nc, now, checkin),
    passes: { live: !!r.live, last: isoOrNull(r.last), next: isoOrNull(r.next), run_by: r.run?.by ?? null, supervisor_off: supervisorOff(r) },
    rows: [...[...r.rows, ...r.prs].map(row), ...items, ...done] };
}

/** @returns {TicketView} */
export function ticketJson(r, key, { now = Date.now() } = {}) {
  const x = [...(r.rows ?? []), ...(r.prs ?? [])].find((y) => y.t.key === key);
  const t = x?.t ?? r.q?.tickets?.[key] ?? null;
  const ticket = { key, repo: r.name, state: x?.k ?? t?.state ?? null, group: x ? groupOf(x.k) : null, pos: x?.pos ?? null, lane: t?.lane ?? null, stage: t?.stage ?? null, pr: t ? prNumberOf(t) : null };
  return envelope('ticket', now, { queues: queueAges([r], now) }, { ticket }, ticketParts(r, key, { now }));
}

// The last start in a worker's log (worker-cost.mjs spawnStarts): the model and effort its session started on, or null.
function spawnOf(file) {
  try { return spawnStarts(readFileSync(file, 'utf8')).at(-1) ?? null; } catch { return null; }
}
// The repo a ticket's PR is in: the one its status names (a ticket done on a PR in another repo), else
// the repo's §0 GitHub repo, else its slug's.
const prRepoOf = (r, ps) => String(ps?.url ?? '').match(/github\.com\/([^/]+\/[^/]+)\/pull\//)?.[1] ?? ghRepoOf(r);
// Batch `r`'s repo on GitHub, where its own issues are: its §0 GitHub repo, else its slug's.
export const ghRepoOf = (r) => ghRepoOfSlug(r.slug);
// Ticket `t`'s PR number, or null. A ticket on a fix try is running again on the PR it opened, which the
// last pass recorded only while it was done.
const prNumberOf = (t) => t.result?.pr ?? t.fix?.pr ?? null;
// Ticket `t`'s PR as the desk app links it, { number, url, ps: its pr_status (prStatusOf) or null }, or null
// with none.
function prLinkOf(r, t) {
  const number = prNumberOf(t);
  if (number == null) return null;
  const ps = prStatusOf(t);
  return { number, ps, url: ps ? prUrl(r, t) : `https://github.com/${prRepoOf(r, ps)}/pull/${number}` };
}

// The PR & CI tab's verdict on ticket `key`'s PR as GitHub has it now, `ps` shaped as the pass records
// pr_status (pass.mjs readPrStatus), read as prNeed reads the last pass's copy: { tone, text }.
export function prVerdictJson(r, key, ps, { now = Date.now() } = {}) {
  const t0 = r.q.tickets[key], ctx = r.ctx ?? NOBODY;
  if (ps.state === 'MERGED') {
    const at = Date.parse(ps.merged_at ?? t0.merged_at ?? '');
    return { tone: 'done', text: `Merged${Number.isFinite(at) ? ` ${clock(at)}` : ''}${t0.merge?.by ? ` by ${t0.merge.by}` : ''}.` };
  }
  const red = [...new Set(evaluateGate(ps.checks ?? [], { required: ctx.required ?? [], advisory: ctx.advisory ?? [] }).failing.map((c) => c.name))];
  const f = fixOn(t0);
  if (red.length && f && t0.state === 'running') return { tone: 'warn', text: `Blocked: ${andList(red)} ${red.length === 1 ? 'is' : 'are'} red. Fix try ${f.try} of ${f.of} is running.` };
  // prNeed reads the status the last pass recorded on a done ticket, so it is handed this read as that.
  const pr = prNumberOf(t0);
  const need = prNeed(r.q, { ...t0, state: 'done', result: { ...t0.result, pr }, pr_status: { ...ps, pr } }, ctx, now);
  if (!need.green) {
    const tone = need.k === 'needs' ? 'person' : need.segs.some(([, c]) => c === FAIL || c === WARN) ? 'warn' : 'info';
    return { tone, text: sentence(segText(need.segs).replaceAll(' · ', ', ')) };
  }
  const req = ctx.required ?? [];
  const n = (ps.checks ?? []).filter((c) => (!req.length || req.includes(c.name)) && requiredPasses(c)).length;
  const which = `${n === 1 ? 'the 1' : `all ${n}`} ${req.length ? 'required ' : ''}check${n === 1 ? '' : 's'} green`;
  if (['REVIEW_REQUIRED', 'CHANGES_REQUESTED'].includes(ps.reviewDecision)) return { tone: 'warn', text: `Waiting for review: ${which}, and it needs an approving review.` };
  const when = need.k === 'needs' ? ' It waits for you to merge it.' : need.byBatch ? ` It ${batchMergesText(ctx)}.`
    : r.live && r.next != null ? ` The merge driver merges it at the next pass (${clock(r.next)}).` : ' The merge driver merges it once passes resume.';
  return { tone: 'ok', text: `Ready to merge: ${which}${ps.reviewDecision === 'APPROVED' ? ' and approved' : ''}.${when}` };
}
// The email a repo's new workers start on (its §3 Subscription row, `default` the computer's), or null.
export function subscriptionEmail(slug) {
  try { return repoSubscription(readSubscriptions(subscriptionsPath()), { value: repoConfigValue(slug, 'subscription'), source: 'row' }).email ?? null; } catch { return null; }
}
export const isoOrNull = (t) => (t == null ? null : isoOf(t));
// When ticket `t`'s PR #`pr` merged, or null. merged_at keeps a first PR's merge once a ticket is requeued,
// so it is not read for a later PR. The PR's own status (`ps`, prStatusOf) gives GitHub's time once a pass
// has read it merged; before that, the merge driver's record (queue.mjs merged) of that PR, whose time can be
// the driver's clock. merged_at alone is read only where no merge record and no kept merged PR
// (merged_pr, mergedPrs) names another PR.
function mergedAtOf(t, pr, ps) {
  if (ps?.state === 'MERGED' && ps.merged_at) return ps.merged_at;
  if (pr != null && t.merge?.pr != null && Number(t.merge.pr) === Number(pr)) return t.merge.at ?? t.merged_at ?? null;
  const kept = mergedPrs(t).map((x) => x.pr);
  const own = t.merge?.pr == null && (!kept.length || kept.includes(Number(pr)));
  if (ps) return ps.state === 'MERGED' && own ? t.merged_at ?? null : null;
  return t.pr_status == null && own ? t.merged_at ?? null : null;
}

// What the desk app's ticket page reads (desk-ui GET /api/repos/<slug>/tickets/<KEY>): the facts its
// state line, Overview, PR & CI and Jira tabs are drawn from, each as the queue and the last pass hold it.
// null where batch `r` has no ticket `key`.
export function ticketPageJson(r, key, { now = Date.now(), checkin = false } = {}) {
  const t = r.q?.tickets?.[key];
  if (!t) return null;
  const x = r.rows.find((y) => y.t.key === key) ?? r.prs.find((y) => y.t.key === key) ?? null;
  const k = x?.k ?? shownState(r.q, t, r.ctx);
  const tr = triageOf(r, key) ?? {};
  const h = holdShown(r.q, t, r.ctx);
  const link = prLinkOf(r, t);
  const prN = link?.number ?? null;
  const ps = link?.ps ?? null;
  const stageOf = (row) => (row?.st?.label ? { label: row.st.label, at: isoOrNull(row.st.at) } : null);
  const rowOf = (b) => r.rows.find((y) => y.t.key === b) ?? r.prs.find((y) => y.t.key === b) ?? null;
  const behind = unmergedBlockers(r.q, t).map((b) => ({ key: b, state: r.q.tickets[b] ? shownState(r.q, r.q.tickets[b], r.ctx) : null, stage: stageOf(rowOf(b))?.label ?? r.q.tickets[b]?.stage ?? null }));
  const f = fixOn(t);
  const stuck = t.stuck && !t.merged_at ? stuckOf(t, r.ctx) : null;
  const port = portLeaseOf(r, key, now);
  const spawn = spawnOf(logPath(r, key));
  const gh = prRepoOf(r, ps);
  const field = ([label, segs]) => ({ label, text: segText(segs.slice(0, 1)), note: segText(segs.slice(1)).trim() || null });
  return {
    key, repo: r.repo ?? r.name, gh_repo: gh, jira_browse: jiraBrowseOf(r.slug),
    state: k, group: groupOf(k), type: t.type ?? tr.type ?? null, size: tr.size ?? null, lane: laneOf(t, tr),
    pos: x?.pos ?? null, places: r.places ?? null, title: tr.summary ?? null,
    stage: k === 'running' ? stageOf(x) : null,
    question: t.state === 'parked' ? t.park?.question ?? null : null, open_questions: t.open_questions ?? 0,
    approve: approveOf(t), routed: routedOpen(t) ? routedText(routedOpen(t)) : null,
    hold: h ? { text: h.text } : null, stopped: stoppedBy(r, k, t, heldAsks(t) ? null : h), behind, wait: k === 'ready' ? startWait(r, t) : null,
    collides: keysOf(t.collides_with),
    fix: f ? { try: f.try ?? null, of: f.of ?? null } : null,
    stuck: stuck ? { why: stuck.why } : null,
    failed_why: k === 'failed' ? failedWhy(t) : null,
    merged_at: isoOrNull(mergedAtOf(t, prN, ps)), merged_by: t.merge?.by ?? null,
    pr: link ? { number: prN, url: link.url, state: ps?.state ?? null, draft: ps?.isDraft === true,
      head: ps?.head ?? null, at: isoOrNull(ps?.at), need: ps && prRow(t) ? segText(prNeed(r.q, t, r.ctx, now).segs) : null, hold: parseHoldNote(t.merge_blocked)?.why ?? null } : null,
    passes: { live: !!r.live, last: isoOrNull(r.last), next: isoOrNull(r.next), merges: !!r.ctx?.merges, workers: r.workers ?? null },
    schedule: x && !x.pr ? timingFields(r, forecastOf(r, { now, checkin }), x, h, now).map(field) : [],
    lane_reason: tr.lane_reason ?? null, files: tr.files_in_scope ?? [],
    blocks: r.rows.filter((y) => y.t.key !== key && blockersOf(y.t).includes(key)).map((y) => y.t.key),
    worker: { branch: t.branch ?? tr.branch ?? null, worktree: t.worktree ?? null, port: port ? String(port.key) : t.port ?? null,
      subscription: subscriptionEmail(r.slug), model: spawn?.model ?? null, effort: spawn?.effort ?? null, session_id: t.session_id ?? null, log: logPath(r, key) },
  };
}

// Every Claude and Codex login on this computer, as the Usage view lists them.
/** @returns {UsageView} */
export function usageViewJson(repos, { now = Date.now() } = {}) {
  const u = usageTable(repos, now);
  const login = (x) => ({ tool: x.tool, label: loginLabel(x.login), name: x.login?.name ?? null, off: x.login?.rule === 'off',
    plan: x.plan ?? null, default: !!x.use?.isDefault, fallback: !!x.use?.isFallback, pinned: x.use?.pinned ?? [],
    workers: x.workers == null ? null : x.workers.local + x.workers.cloud, reading: x.reading ?? null, read: inputAge(x.reading?.at, now), limit: x.limit ?? null });
  return envelope('usage', now, { usage: [...u.claude, ...u.codex].map((x) => ({ login: loginLabel(x.login), ...inputAge(x.reading?.at, now) })) },
    { logins: [...u.claude, ...u.codex].map(login), following: u.following }, usageParts(repos, { now }));
}

// The subscriptions desk-ui's Usage & costs screen draws, as figures and no clock text: each
// Claude and Codex subscription with its rule, the repos pinned to it and both windows; each repo with the
// account it runs on and whether a subscription here is signed in to it (`off`: the login set off that
// is, where only one set off is); each subscription at its limit with the repos waiting for it. Every
// time is epoch ms. A window is { pct, resets_at } (pct 0 once it has reset), null with no reading of it.
// Nothing here names a standby, a rotation or the most room: the only switch desk makes is new work of
// the repos following the default starting on Claude's fallback while the default is at its limit.
const secMs = (s) => (s == null ? null : s * 1000);
const limitJson = (l) => (l ? { type: l.type ?? null, at: secMs(l.at) } : null);
const windowJson = (w, now) => (w ? ((u) => ({ pct: u.pct, resets_at: w.resetsAt * 1000 }))(windowUse(w, now)) : null);
const readingJson = (r, now) => (r?.at == null ? null : { five_hour: windowJson(r.five_hour, now), seven_day: windowJson(r.seven_day, now), at: r.at, none: r.none ?? [] });
// One repo of usageTable's `repos` as the screen reads it. `known`: it has a login to start work on (a
// repo on the default while the default is off has none, logins.mjs repoSubscription). `unread`: its
// Subscription row could not be read (`sub` null: the rows failed), so nothing is known about where it
// runs, and the screen draws a dash, as desk-q's Usage table does, never an account named null.
export const repoSubJson = (r) => ({ slug: r.slug, name: r.name, email: subLabel(r.sub), source: r.sub?.source ?? null, known: !!r.sub?.login, unread: !r.sub,
  on: r.sub?.login?.name ?? null, off: r.sub?.off ? loginLabel(r.sub.off) : null, workers: r.workers, ready: r.ready });
export function subscriptionsJson(repos, { now = Date.now() } = {}) {
  const u = usageTable(repos, now);
  const email = (x) => accountOf(x.login).email ?? x.login.account ?? null;
  const use = (x) => ({ default: !!x.use?.isDefault, off: x.login.rule === 'off', fallback: !!x.use?.isFallback, pinned: x.use?.pinned ?? [] });
  const sub = (x) => ({ name: x.login.name, email: email(x), label: loginLabel(x.login), plan: x.plan ?? null, folder: x.login.folder ?? null, badge: badgeOf(use(x)),
    is_default: use(x).default, is_fallback: use(x).fallback, off: use(x).off, pinned: use(x).pinned, workers: x.workers ?? null, reading: readingJson(x.reading, now),
    limit: limitJson(x.limit ?? (x.tool === 'codex' ? x.out : null)) });
  const def = u.claude.find((x) => x.use?.isDefault && x.login.rule !== 'off') ?? null;
  const fb = u.claude.find((x) => x.use?.isFallback) ?? null;
  // The repos following the default whose last pass started new local work on the fallback (onFallback):
  // what the pass did, never what it might do, so a fallback it could not use is never shown as taking work.
  const switches = new Map(fb ? u.repos.filter((r) => r.sub?.source === 'default').map((r) => /** @type {[string, ReturnType<typeof onFallback>]} */ ([r.slug, onFallback(repos, r.slug, now, fb.login.name)])).filter(([, f]) => f) : []);
  const moved = new Set(switches.keys());
  // While work is on the fallback, a limit the pass keeps in login_fallback alone (usage_hold cleared by
  // the switch) is the default's limit here too (loginLimit), so the screen reads the limit the pass
  // honours. A record left for a login that is no longer the fallback is none.
  if (def && moved.size) def.limit ??= fallbackOut(repos, def.login, now);
  // Why the pass moved: the default at a limit; else a window past the switch share but short of its
  // limit ('share', a `share` record); else only past its usage pacing headroom (a 'pace' record,
  // fallback-login.mjs defaultFull). With 'share' or 'pace' the default has room left and no limit holds.
  const sw = [...switches.values()];
  const why = !moved.size ? null : def?.limit || sw.some((f) => f.type !== 'pace' && !f.share) ? 'limit' : sw.some((f) => f.share) ? 'share' : 'pace';
  // A repo whose new work moved waits on the fallback, should that reach its own limit, never the default.
  const runsOn = u.repos.map((r) => (moved.has(r.slug) ? { ...r, sub: { ...r.sub, login: fb.login } } : r));
  const entry = (w, back = null) => ({ email: email(w.x) ?? loginLabel(w.x.login), name: w.x.login.name, type: w.limit.type, at: secMs(w.limit.at),
    repos: w.repos.map((r) => ({ name: r.name, ready: r.ready })), back: back != null, via: back });
  // A moved repo waiting on the fallback's limit starts again at whichever limit lifts first: the
  // fallback's, or the default's, when the pass sends new work back to the default (pass.mjs FALLBACK).
  // Where the default's lifts first those repos wait on it, `back`, `via` the fallback that is full too.
  // A repo whose pass would find the default past its usage pacing headroom when that limit lifts
  // (fallback-login.mjs defaultFull, on the repo's own pacing row, judged at the lift as the pass judges
  // it, so a 7-day reading that resets then holds nothing) keeps new work on the fallback, so it waits on
  // the fallback.
  // The default's limit lifts for a moved repo only once its own pass finds it with room (pass.mjs
  // FALLBACK): every limit that pass holds the default on has lifted (its batches' own usage hold on the
  // default and its own switch record, never another repo's, with the default's limit here as a floor),
  // and then the default's reading has no window still full (fallback-login.mjs defaultFull). So a repo's
  // lift is the latest of those limits, or the reset of a window the reading has full past it.
  const lifts = (l) => l.at ?? Infinity;
  const ownHold = (slug) => holdOn(withOthers(repos).filter((x) => x.slug === slug).flatMap((x) => (x.batches ?? [x]).map((b) => b.q)),
    def.login, loginOf(process.env.CLAUDE_CONFIG_DIR), now);
  const liftOf = (r) => {
    const f = switches.get(r.slug);
    const h = ownHold(r.slug);
    const held = [def.limit, ...(f?.type && f.type !== 'pace' ? [{ type: f.type, at: f.resets_at ?? null }] : []),
      ...(h ? [{ type: h.type ?? def.limit.type, at: h.resets_at ?? null }] : [])];
    const last = held.reduce((a, b) => (lifts(b) > lifts(a) ? b : a));
    const w = last.at == null ? null : fullWindow(def.reading, last.at * 1000);
    return w ? { type: w.type, at: w.resetsAt } : last;
  };
  const paced = (r, l) => ((p) => p.hold && !p.bad)(usagePace({ setting: pacingSetting(repoConfigValue(r.slug, 'usage-pacing')), usage: def.reading?.seven_day ?? null, now: l.at * 1000 }));
  const waiting = waitingFor(u, runsOn, null).flatMap((w) => {
    const back = w.x === fb && def?.limit ? w.repos.filter((r) => moved.has(r.slug)).map((r) => ({ r, l: liftOf(r) }))
      .filter(({ r, l }) => lifts(l) < lifts(w.limit) && !paced(r, l)) : [];
    if (!back.length) return [entry(w)];
    const stay = w.repos.filter((r) => !back.some((b) => b.r === r));
    // Repos going back at the same limit's lift wait together.
    const groups = [...back.reduce((m, b) => m.set(`${b.l.type} ${b.l.at}`, [...(m.get(`${b.l.type} ${b.l.at}`) ?? []), b]), new Map()).values()];
    return [...(stay.length ? [entry({ ...w, repos: stay })] : []),
      ...groups.map((g) => entry({ x: def, limit: g[0].l, repos: g.map(({ r }) => r) }, email(fb) ?? loginLabel(fb.login)))];
  }).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  return {
    claude: u.claude.map(sub),
    codex: u.codex.map(sub),
    default_email: def ? email(def) ?? loginLabel(def.login) : null,
    // Claude's fallback, `active` while any repo's new local work starts on it, and `why` it moved there.
    fallback: fb ? { name: fb.login.name, email: email(fb) ?? loginLabel(fb.login), active: moved.size > 0, why } : null,
    repos: u.repos.map((r) => ({ ...repoSubJson(r), on_fallback: moved.has(r.slug) })),
    waiting,
    probe_every_ms: PROBE_EVERY_MS,
  };
}

// This month's charges by name, or one name's by supplier, from the cost cache.
/** @returns {CostsView} */
export function costsJson(repos, v, { now = Date.now(), costs = readCosts(costsPath()), cache = readCache() } = {}) {
  const c = costs.exists && costs.entries.length ? chargesByName({ cache: forCosts(cache, costs), names: [...new Set(costs.entries.map((e) => e.name))] }) : null;
  const inputs = { costs: SUPPLIERS.filter((s) => cache?.[s]).map((s) => ({ supplier: s, ...inputAge(cache[s].at, now) })) };
  const parts = v.name !== undefined ? supplierParts(repos, v.name, { now, costs, cache, label: v.label ?? v.name }) : costsParts(repos, { now, costs, cache });
  const charges = !c ? null : v.name !== undefined ? { period: c.period, name: c.names.find((x) => x.name === v.name) ?? null }
    : { period: c.period, total: c.total, suppliers: c.suppliers, names: c.names, shared: c.shared, credits: c.credits };
  const use = v.name !== undefined ? null : useThisMonth(readUseFile(), now);
  const fees = v.name !== undefined ? null : readSubscriptions(subscriptionsPath()).logins.map((l) => ({ tool: l.tool, name: l.name, plan: l.fee?.plan ?? null, usd: l.fee?.usd ?? null }));
  return envelope('costs', now, inputs, { name: v.name ?? null, charges, ...(v.name !== undefined ? {} : { listPrice: use && { period: use.period, repos: use.repos, other: use.other, unpriced: use.unpriced }, fees, cloud: cloudCosts(repos), cloudEnded: cloudEnded(repos, now) }) }, parts);
}

const JSON_USAGE = 'Which view? desk-q --json home [--all] | repo <repo> | ticket <repo> <KEY> | usage | costs [<repo>].';
function jsonCommand(repos, argv, now, costWith = startRefresh) {
  const [view, ...rest] = argv.filter((a) => !a.startsWith('--'));
  const k = view?.toLowerCase();
  if (!JSON_VIEWS.includes(k)) throw new Usage(JSON_USAGE);
  const arity = { home: [0, 0], repo: [1, 1], ticket: [2, 2], usage: [0, 0], costs: [0, 1] }[k];
  if (rest.length < arity[0] || rest.length > arity[1]) throw new Usage(JSON_USAGE);
  let out;
  if (k === 'home') out = homeJson(repos, { all: argv.includes('--all'), now });
  else if (k === 'repo') out = repoJson(repos, repoPlace(repos, resolveRepo(repos, rest[0]).id), { now });
  else if (k === 'ticket') {
    const t = target(repos, [rest[0], 'show', rest[1]]);
    if (t.kind !== 'ticket') throw new Usage(JSON_USAGE);
    out = ticketJson(repos.find((x) => x.id === t.slug), t.key, { now });
  }
  else if (k === 'usage') out = usageViewJson(repos, { now });
  else {
    const v = target(repos, ['costs', ...rest]);
    costCheck(costWith, now);
    out = costsJson(repos, v, { now });
  }
  return JSON.stringify(out, null, 2);
}

// The views every place but a ticket has, in the order Tab and the number keys take them. An epic
// has every one but Epics, Costs and Usage, and a name whose repo isn't set up here has only Costs.
// Usage is this computer's, the same on every place that has it.
export const VIEWS = [['queue', 'Queue'], ['timeline', 'Timeline'], ['days', 'By day'], ['epics', 'Epics'], ['costs', 'Costs'], ['usage', 'Usage'], ['whatsnew', "What's new"]];

// ---- desk-q audit ------------------------------------------------------------------------------
// What desk-q-audit.mjs's checks read for one place (a repo, or one of its batches): every view it
// has rendered at `width` as plain lines, each view's JSON (a throw is a render break), and the figures
// the screens draw from. Each view renders as the interactive screen builds it (its usage lines pinned
// below, home's head as a terminal draws it), and the lines the screen adds around a view, its
// breadcrumb, tab line, parked note and pinned usage lines, are checked for width too. `liveSids` is
// the registry's session ids, null when it cannot be read. `ownBatch` holds only the batch whose id is
// the place's against its pass's line, as a pass auditing itself does.
export const AUDIT_WIDTH = 175;
export function auditInput(repos, place, { now = Date.now(), width = AUDIT_WIDTH, liveSids = null, homeChecks = true, ownBatch = false, keys = [] } = {}) {
  const renders = [], lines = [];
  const fail = (view, e) => { renders.push({ view, error: String(e?.message ?? e).split('\n')[0] }); return null; };
  const add = (view, ls) => { for (const l of ls) if (l != null) lines.push({ view, text: textOf(l) }); };
  const text = (view, fn) => {
    try {
      const p = fn();
      add(view, [...p.head, ...p.rows, ...p.foot]);
      return p;
    } catch (e) { return fail(view, e); }
  };
  const json = (view, fn) => { try { return JSON.parse(JSON.stringify(fn())); } catch (e) { return fail(`${view} JSON`, e); } };
  // The screen's own lines: the breadcrumb, the tab line with the parked note where it fits beside the
  // tabs (else on a line of its own), and the usage lines pinned above the keys.
  const tabs = VIEWS.map(([, label], i) => `${i + 1} ${label}`).join('  ');
  const chrome = (view, crumb, shown, fn) => {
    try {
      const note = shown.some((r) => !r.error && ticketWaitsOnYou(needsCount(r))) ? parkedBadge(false) : '';
      const own = note && tabs.length + 4 + note.length > width;
      add(view, [`${crumb} · ${clock(now)}`, own || !note ? tabs : `${tabs}    ${note}`, own ? note : null, ...fn()]);
    } catch (e) { fail(`${view} screen`, e); }
  };
  const homeShown = shownRepos(repos, false);
  const home = text('home', () => overviewParts(repos, { now, width, interactive: true, pinUsage: true }));
  chrome('home', 'desk-q', homeShown, () => usageLines(usageOf(repos, now, homeShown), { now }));
  const queue = text('queue', () => repoParts(place, { now, width, pinUsage: true }));
  const own = place.q && !place.error ? [place] : [];
  chrome('queue', `desk-q › ${place.name}`, [place], () => (own.length ? usageLines(usageOf(repos, now, own), { now }) : []));
  /** @type {Array<[string, (repos: any, id: any, opts: any) => any]>} */
  const placeViews = [['timeline', timelineParts], ['days', daysParts], ['epics', epicsParts]];
  for (const [view, parts] of placeViews) text(view, () => parts(repos, place.id, { now, width, pinUsage: true }));
  text('costs', () => costsParts(repos, { now, width, pinUsage: true }));
  text('usage', () => usageParts(repos, { now, width }));
  text('whatsnew', () => { const s = readSeen(); return whatsNewParts(withValues(newRows(s)), { width, since: s.opened, all: withValues(BEHAVIOURS) }); });
  json('home', () => homeJson(repos, { now }));
  const repoJ = json('repo', () => repoJson(repos, place, { now }));
  json('usage', () => usageViewJson(repos, { now }));
  json('costs', () => costsJson(repos, {}, { now }));
  const batches = place.batches ?? [place];
  const of = (x) => x.b ?? place;
  const all = [...(place.rows ?? []), ...(place.prs ?? [])];
  // Each queued ticket's own screen, as text and as JSON, from its batch.
  for (const x of all) {
    text(`ticket ${x.t.key}`, () => ticketParts(of(x), x.t.key, { now, width }));
    json(`ticket ${x.t.key}`, () => ticketJson(of(x), x.t.key, { now }));
  }
  // The counts line is the Queue's first head line, wrapped at its bars; home's row of this place
  // carries its cap as the Queue's head does.
  const queueHead = queue ? queue.head.map(textOf) : [];
  const homeRow = home?.rows.find((x) => x.id === place.id);
  return {
    repo: place.word, width, renders, lines, liveSids,
    queueRows: queue ? queue.rows.map(textOf) : null,
    repoJson: repoJ,
    workers: place.q ? { local: workersRunning(place), cloud: cloudRunning(place) } : null,
    // Each audited batch's local workers shown running, the count its header gives, beside its own last
    // pass's `running` (pass/shared.mjs runningHere at the pass's end): every batch of a repo's place,
    // named ones included. A pass audits only its own batch (`ownBatch`, desk-q audit --own-batch), so a
    // sibling batch's line, perhaps from a pass still spawning, is not held against it. A row that went
    // finishing since the pass began (its log written then, or within FRESH_LOG_MS before, when the pass
    // still left it running) was counted by that pass, so it counts here too, as does a local worker
    // queue.mjs stop parked after the pass wrote its line (`at` plus its `duration_ms`).
    // Workers start only under the batch's orchestrator.lock (a pass, or queue.mjs stop): while another
    // process than the pass running this audit holds it, the live count may be ahead of or behind the
    // last pass's, so that figure is older than the one shown (`older`), and is not held against it.
    passRunning: batches.filter((b) => b.q && (!ownBatch || b.id === place.id)).map((b) => {
      const from = Date.parse(b.passLine?.at ?? '') - FRESH_LOG_MS;
      const wrote = Date.parse(b.passLine?.at ?? '') + (Number(b.passLine?.duration_ms) || 0);
      // A worker that said it finished without the DONE the pass harvests on (a final "9/9 done") stays
      // running for the pass, and counted, while the screens show it finishing.
      const raced = (x) => x.k === 'finishing' && (x.st?.done === true || (logWrittenAt(b.stateDir, x.t.key) ?? -Infinity) >= from);
      // A cloud session queue.mjs stopCloud abandoned (`cloud.abandoned_at`, the stop's own time) held no
      // local worker, whatever runsInCloud reads of it once abandoned.
      const stoppedSince = (x) => x.t.state === 'parked' && x.t.park?.kind === 'stopped' && !runsInCloud(x.t)
        && x.t.cloud?.abandoned_at !== x.t.park.since && Date.parse(x.t.park.since) >= wrote;
      const holder = b.stateDir ? orchestratorHolder(b.stateDir) : null;
      const older = holder != null && holder !== process.ppid && holder !== process.pid;
      return { name: b.name, pass: b.passLine?.running ?? null, older,
        shown: all.filter((x) => of(x) === b && ((runningHere(x.t) && (groupOf(x.k) === 'running' || raced(x))) || stoppedSince(x))).length };
    }),
    // `finished`: the running tickets whose worker said it finished, which the screens show finishing
    // (holdContext `finished`) and count no worker for.
    batches: batches.filter((b) => b.q).map((b) => ({ tickets: Object.values(b.q.tickets ?? {}), base_fix: b.q.base_fix ?? null,
      fresh: new Set(Object.values(b.q.tickets ?? {}).filter((t) => runningHere(t) && logFresh(b.stateDir, t.key)).map((t) => t.key)),
      finished: new Set(Object.values(b.q.tickets ?? {}).filter((t) => t?.state === 'running' && rowStage(b.stateDir, t, null).done === true).map((t) => t.key)) })),
    ready: all.filter((x) => groupOf(x.k) === 'ready').map((x) => ({ key: x.t.key, wait: startWait(of(x), x.t), heldBy: of(x).passLine?.held_by ?? null })),
    finishing: all.filter((x) => x.k === 'finishing').map((x) => ({ key: x.t.key, fix: x.t.fix ?? null })),
    // Each PR in conflict with no conflict try left and none in flight, by the pass's own test
    // (fix-tries.mjs conflictSpent: both tries made, the repair cap reached, or a try already made at
    // its head): its group, the files its last conflict try named, and what shows it, its Queue row
    // (whose need column is cut short) and its own screen.
    spent: all.filter((x) => x.t.result?.pr && prInConflict(prStatusOf(x.t)) && conflictSpent(x.t.fix_tries, prStatusOf(x.t)?.head ?? null) && !(x.t.fix && !x.t.fix.finished))
      .map((x) => ({ key: x.t.key, pr: x.t.result.pr, group: groupOf(x.k),
        files: (x.t.fix_tries ?? []).filter((f) => f?.kind === 'conflict' && f.files?.length).at(-1)?.files ?? [],
        row: [...(queue ? queue.rows.map(textOf).filter((l) => l.includes(`#${x.t.result.pr} `)) : []),
          ...lines.filter((l) => l.view === `ticket ${x.t.key}`).map((l) => l.text)].join('\n') })),
    countsLine: place.q ? (queueHead[0] ?? null) : null,
    capLines: place.q ? [
      { view: 'queue', line: queueHead.find((l) => l.includes(' · cap ')) ?? queueHead.join(' / ') },
      ...(homeRow ? [{ view: 'home', line: textOf(homeRow) }] : []),
    ] : [],
    passCap: place.passLine?.cap ?? null, configCap: place.cap,
    // Home is every repo's, so one audit of several places checks it once.
    homeNeeds: home && homeChecks ? homeNeedsOf({ head: home.head.map(textOf), rows: home.rows.map(textOf), foot: home.foot.map(textOf) }) : null,
    // The machine's, so checked with home's checks: each outside program a key runs that cannot run (keysBroken).
    tools: homeChecks ? keys : [],
  };
}

// `desk-q audit [<repo>]`: each break on its own line, "<invariant>: <text>", and exit 1 on any; one
// clean line and exit 0 with none. With no repo, every place with a batch. An unread registry is said
// either way, on a line of its own after the breaks, which names no invariant (parseBreaks skips it).
// With --own-batch (a pass auditing itself), only the named batch's header is held against its pass's
// line; otherwise every batch of each place is held against its own.
export function auditCommand(argv, now) {
  const word = argv.filter((a) => !a.startsWith('--'))[1] ?? null;
  const ownBatch = argv.includes('--own-batch');
  const repos = loadOrRefuse(now, word);
  const places = word ? [repoPlace(repos, resolveRepo(repos, word).id)] : byRepo(repos.filter(hasBatch));
  // The same read the screens counted their running workers by (workerGone).
  const reg = registryRead();
  const liveSids = liveSessions();
  const keys = keysBroken();
  const out = [], notes = [];
  for (const [i, place] of places.entries()) {
    const input = auditInput(repos, place, { now, liveSids, homeChecks: i === 0, ownBatch, keys });
    const breaks = auditViews(input);
    out.push(...breaks.map((b) => `${b.invariant}: ${places.length > 1 ? `${place.word}: ` : ''}${b.text}`));
    notes.push(...olderPasses(input.passRunning));
  }
  const why = [...(liveSids ? [] : [`workers not checked: ${reg.why ?? 'the session registry did not read'}`]), ...notes].join('; ') || null;
  if (out.length) return { code: 1, text: [...out, ...(why ? [`desk-q audit: ${why}`] : [])].join('\n') };
  return { code: 0, text: `desk-q audit: ${places.map((p) => p.word).join(', ') || 'no batch'} clean${why ? ` (${why})` : ''}` };
}

// ---- shared with the interactive screen (desk-q.mjs) -------------------------------------------

// A page that did not open: `shown` is the path or URL to give the person, a Windows path under WSL.
export class OpenFailed extends Refusal {
  constructor(why, shown) { super(why); this.shown = shown; }
}
export const couldNotOpen = (target, e) => `Could not open ${e?.shown ?? target}: ${describeCrash(e)}`;
const isUrl = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
// cmd.exe reads & | < > ^ ( ) in an argument interop passes unquoted, as it does one with no space in it.
const cmdArg = (s) => (/\s/.test(s) ? s : s.replace(/[&|<>^()]/g, '^$&'));

// How to open `target` (a URL or a local file) here: { tries: [[cmd, args, cwd]], shown, none }, each
// try run in turn until one exits 0; `none` says why there is nothing to try. Under WSL it opens in the
// Windows default browser: wslview where installed, else cmd.exe's start, found under the automount
// root when PATH lacks it, given the file's Windows path.
/** @param {string} target @param {any} [deps] @returns {{ tries: [cmd: string, args: string[], cwd?: string][], shown: string, none?: string | null }} */
export function openPlan(target, { env = process.env, plat = env.DESK_PLATFORM || process.platform, wsl = plat === 'linux' && isWsl(env), has = onPath,
  winTool = (name) => windowsPath(name, { env, has }), winPathOf = (f) => String(spawnSync('wslpath', ['-w', f], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '').trim() || null } = {}) {
  if (plat === 'darwin') return { tries: [['open', [target]]], shown: target };
  if (plat === 'win32') return { tries: [['cmd.exe', ['/c', 'start', '', target]]], shown: target };
  if (!wsl) return has('xdg-open') ? { tries: [['xdg-open', [target]]], shown: target } : { tries: [], shown: target, none: 'xdg-open is not on PATH, and nothing else here opens it' };
  const shown = isUrl(target) ? target : winPathOf(target) ?? target;
  const cmd = winTool('cmd.exe'), root = `${automountRoot(env)}c/`;
  /** @type {any[]} */
  const tries = [...(has('wslview') ? [['wslview', [target]]] : []), ...(cmd ? [[cmd, ['/c', 'start', '', cmdArg(shown)], existsSync(root) ? root : undefined]] : [])];
  return { tries, shown, none: tries.length ? null : `neither wslview nor cmd.exe is on PATH or under ${root}` };
}

// Opens a URL or file in the system's browser or file viewer. Throws OpenFailed when nothing could start
// it or what did exited non-zero. One still running after OPEN_WAIT_MS has opened it: xdg-open with no
// desktop to hand it to runs the browser itself and waits for it to close.
const OPEN_WAIT_MS = 5_000;
/** @param {string} target @param {any} [deps] */
export function systemOpener(target, { run = spawnSync, ...deps } = {}) {
  const { tries, shown, none } = openPlan(target, deps);
  if (!tries.length) throw new OpenFailed(none, shown);
  const failed = [];
  for (const [cmd, args, cwd] of tries) {
    const r = run(cmd, args, { stdio: 'ignore', timeout: OPEN_WAIT_MS, ...(cwd ? { cwd } : {}) });
    if (r.error?.code === 'ETIMEDOUT' || (!r.error && r.status === 0)) return;
    failed.push(`${basename(cmd)} ${r.error ? r.error.code ?? r.error.message : r.status == null ? `stopped by ${r.signal}` : `exited ${r.status}`}`);
  }
  throw new OpenFailed(failed.join('; '), shown);
}

// The clipboard commands to try here, in turn: pbcopy on macOS; else clip.exe under WSL (on PATH or
// under the automount root), then wl-copy and xclip. `none` says why none of them is here to run.
/** @param {any} [deps] @returns {{ tries: [cmd: string, args: string[]][], none: string | null }} */
export function copyPlan({ env = process.env, plat = env.DESK_PLATFORM || process.platform, wsl = plat === 'linux' && isWsl(env), has = onPath,
  winTool = (name) => windowsPath(name, { env, has }) } = {}) {
  if (plat === 'darwin') return { tries: [['pbcopy', []]], none: null };
  const clip = wsl ? winTool('clip.exe') : null;
  /** @type {any[]} */
  const tries = [...(clip ? [[clip, []]] : []), ['wl-copy', []], ['xclip', ['-selection', 'clipboard']]];
  const none = clip || has('wl-copy') || has('xclip') ? null
    : `neither wl-copy nor xclip is on PATH${wsl ? `, nor clip.exe on PATH or under ${automountRoot(env)}c/` : ''}`;
  return { tries, none };
}

// Text onto the clipboard by copyPlan's commands, else the terminal's own clipboard through an OSC 52
// sequence written to `out` when it is a terminal. Throws a Refusal when none can.
/** @param {string} text @param {any} [out] @param {any} [deps] */
export function systemCopier(text, out = null, { run = execFileSync, ...deps } = {}) {
  const { tries } = copyPlan(deps);
  for (const [bin, args] of tries) { try { run(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }); return; } catch { /* the next */ } }
  if (out?.isTTY) { out.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`); return; }
  throw new Refusal(`no clipboard command (${tries.map(([b]) => basename(b)).join(', ')}) worked`);
}

// Why the page opener v, o and g run cannot run here, or null when it can.
export const openerBroken = (deps = {}) => openPlan('https://example.invalid/', deps).none ?? null;
// Why no clipboard command y runs can run here, or null when one can: y then copies only through the
// terminal (OSC 52), which may not pass it on.
export const copierBroken = (deps = {}) => copyPlan(deps).none;
// What each outside program desk-q's keys run cannot do here, a line per program that cannot run, for
// Home's red lines and the audit. The terminal title is an escape sequence, not a program.
export function keysBroken(deps = {}) {
  const opener = openerBroken(deps), copier = copierBroken(deps);
  return [...(opener ? [`v, o and g open nothing here: the page opener cannot run (${opener}).`] : []),
    ...(copier ? [`y may copy nothing here: no clipboard command can run (${copier}), so it relies on the terminal taking OSC 52.`] : [])];
}

// Log text can carry a worker's own escape codes; only printable text reaches the screen.
export const printable = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\t/g, '  ').replace(/[\x00-\x1f\x7f]/g, '');

// The selected row's background: on a dark theme 256-colour 236, a tint dark enough that grey 247 and
// every state colour keep 4.5:1 on it; on a light theme 254, on which grey 240 keeps it.
export const SELECT_BG = LIGHT ? '48;5;254' : '48;5;236';
// The chosen option in a dropdown, on the selection's tint: plain, bold and grey.
export const OPT_ON = SELECT_BG, OPT_BOLD = `1;${SELECT_BG}`, OPT_GREY = `${GREY};${SELECT_BG}`, OPT_GOOD = `${GOOD};${SELECT_BG}`;

// Drops the logins read loginsNow keeps for this build, after a change to them.
export const forgetLogins = () => { lastLogins = null; };

// What the screen draws with, beside what is exported where it is defined.
export { LABEL, cut, cutSegs, wrap, stateStamp, stateStampAsync, countOf, epicShort, epicIn, GREY, DIM, BOLD, FAINT, STATE_SGR, YOU_BOLD, BAND, UNDERLINE, segLine, dim,
  timelineParts, daysParts, epicsParts, SUPPLIER_LABEL, SUPPLIER_BILL, costsParts, costNameOf, supplierParts, parkedBadge,
  openLeversPage, leversDue, U_NAME, accountOf, holdsByAccount, loginLabel, checkKey, sameAccountAs, unusable, pickKeys, DROP_IN, DROP_W, R_ROLE, addingName,
  usageParts, otherLines, overviewParts, hhmm, repoParts, logPath, ticketParts, isWrite, isCommand, LOCAL_KINDS, target, apply, supervisorState,
  checkFlags, loadOrRefuse, scopeWord };
