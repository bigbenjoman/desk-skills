#!/usr/bin/env node
// What desk-q counts as needing the person, across every repo on this computer, one line per item,
// and the one command that records each answer. The desk-needs-you skill reads `list`, asks, and
// records through `record`; it reads no queue, log, briefing or digest page itself.
//
//   needs-you.mjs list [<repo>]                       one line per batch with items, then one per item
//       <repo> is a repo's name (all its batches) or <repo>:<name> (one named batch), as each item
//       line starts. Before listing it reads GitHub, Jira and git again: a parked or session item whose
//       own PR merged, with its ticket done (or in no tracker), is recorded done, and a worktree held for
//       changes since committed and pushed is released, each with a line saying so. A draft whose
//       review left requirement gaps quotes each gap from that review on GitHub, and a PR under a
//       person's merge hold reads its files and checks there, to say once the hold's step is done.
//       --no-settle skips that settling, so it writes nothing; --json prints the list as data
//       (listItems): each item's question, actions, `cause` and how many held tickets wait behind it,
//       its PR, the exact text its park waits for approval of, and its `contract` (needs-you-contract.mjs
//       contractOf). Items of one batch sharing a cause are listed as one line naming each (`dependants`,
//       in the JSON on the first; the rest name it as `root`)
//       --mirror reads GitHub only from its mirror, running no gh; --item <KEY> lists only the items
//       keyed KEY. The desk app's Inbox lists with them (needs-you-only.mjs), and with --asks, which adds
//       `asks` to the JSON: the same items as groups one answer covers (ask-groups.mjs inboxAsks), or null
//       where they could not be read
//   needs-you.mjs record <repo> <TICKET> <action> ["<text>"] [--by decider]
//       Each record run from the command line that succeeds appends {at, batch, key, action, line} to
//       ~/.desk-autopilot/needs-you-records.jsonl (chmod 600, one older copy kept past 512 KB), so the
//       desk app can say an item it shows was answered elsewhere (needs-you-records.mjs).
//       --by decider: the supervisor's decider recording, on a PR's review gaps, the review's own
//       recommendation it took for the person under config §3 autopilot-judgement (decider.mjs
//       takeGaps): the PR comment, the ask ledger and the fix name it as desk's take, and it is kept
//       out of the ticket's Decisions, which hold only the person's rulings
//       resume "<answer>"   answer it (digest.mjs answer), then requeue it, or mark it answered and
//                           name the session to ask. On a lane C or D session item whose step the
//                           person has done, "<what was done>": handed back to a worker that starts at
//                           self-review, with it in its briefing (queue.mjs handback), or, parked before
//                           anything was built, requeued to start from the beginning. On a PR open on
//                           GitHub, "<instruction>": kept for its next worker and requeued for a worker
//                           on the PR, whoever runs the batch; a merged or closed PR is refused, saying so.
//                           On a park whose step only a person or another account takes, its PR is read
//                           first: one with no commit, review or passing check since the park, or one
//                           that cannot be read, is refused, saying what GitHub shows, and nothing requeued
//       answer "<answer>"  answer it only (digest.mjs answer): triage questions, and an epic's drafted
//                           plan (start, discard, or an edit), recorded on the epic for the supervisor to
//                           act on (epic-plan.mjs actOnPlan). On a draft PR whose
//                           review left gaps, the call on them: posted on the PR, kept for its next
//                           worker, and requeued for a worker on the PR
//       start               let a held ticket start where nothing else will (desk-q's "let it start" command);
//                           where its hold names one blocker, that blocker alone is lifted
//       requeue             send a ticket whose worker stopped, or whose PR was closed unmerged, back to
//                           a worker (queue.mjs requeue)
//       fix                 send a PR whose review findings outlasted desk's fix tries back to a worker
//                           on the PR, for one more try at the findings its stuck reason quotes
//       drop                take a parked, session or stopped-session ticket, or one whose PR was closed
//                           unmerged, out of the batch and remove its worktree (queue.mjs drop), refused
//                           naming the worktree and what it holds while that has unpushed work; Jira is
//                           left as it is. Recommended first where the park says it has no worker work.
//                           Taken on any ticket row put off with not-now; a put-off item that is no
//                           ticket row (an ask, a step, a follow-on check, a batch-wide hold) is recorded
//                           dismissed in the not-now register instead, by its own key or the ticket key
//                           desk-q shows for it, so it leaves Put off until what it keys to changes
//       move "<batch>"      a parked or stopped ticket out of its batch and into another running batch of
//                           the repo (queue.mjs transfer), its next worker on that batch's base; a batch
//                           not running is refused, naming those that are
//       approve | reject "<note>"   a feature spine's specs (queue.mjs approve or reject); approve on a
//                           batch's `base-push` item records approved.base_push on its queue; on its
//                           `approve-batch` item, the merge class's one tap (standing.mjs), approved.merge
//                           pinned to the target and each PR's head the item shows (queue.mjs
//                           approve-batch), refused if they changed since; on the `housekeeping` item, each of
//                           desk's own housekeeping PRs it shows at its head, in every repo (housekeeping.mjs); approve "<login> [<test summary>]" on an
//                           interrupted Codex build lets a new session there carry on (needs-you-checkpoint.mjs); approve
//                           on a `gap:` item queues its proposed §3 row for the next /desk-setup
//                           (config-gaps.mjs), and its done arms its tickets to requeue once the row is yes
//       override <id> "<choice>"    a decision its worker took (digest.mjs override)
//       not-now ["<owner>"] put it off (the not-now register), asked again once its inputs change. On an
//                           item held tickets wait behind, "<owner>" names who owns it, and one without is
//                           refused naming how many it holds
//       waiting ["<owner>"] a PR held only by a person's approval: put off the same way, with the PR's head
//                           and who approved it as its inputs, so it is back once it gets one or its head moves
//       open                a lane C or D park, or one on a step no worker is allowed (aws, curl, gh
//                           api, …) or on a step the person approved that no worker can run: names
//                           the desk-ticket session to open; records nothing
//       admit               a ticket held by open tickets outside its batch that no batch holds: names
//                           the /desk-admit to run for them; records nothing
//       done                the person did the step themselves. On a PR it reads the PR from GitHub:
//                           merged is recorded and leaves the list; unmerged is said, and noted on the
//                           item until its head moves. On a session item, the ticket finished outside
//                           desk: its PR merged, or no PR, records it done; an unmerged PR is refused.
//                           On a step the person approved that no worker can run, that step is done:
//                           the ticket goes back to a worker with it in its briefing (queue.mjs step-done).
//                           On a stopped ticket, or one held outside its batch, whose own PR merged in
//                           another configured repo (that repo's queue, else a merged PR on GitHub whose
//                           branch names it), recommended first: recorded done here with that PR, merged
//   needs-you.mjs move <repo> <TICKET> <batch>        record's move alone: the one action the decider is
//                                                     allowed, so its allow rule names no other
//   needs-you.mjs left [<repo>]                       how many items desk-q still counts, and where passes stopped
//   needs-you.mjs queued [<repo>]                     the items queued for an interactive session (browser
//                                                     reads, design snapshots) no session has taken; nothing
//                                                     with none. What a session ending lists (desk-handoff.py)
//   needs-you.mjs ask <repo> "<what to do>" --blocked "<what waits on it>" --why "<why only you can do it>"
//                     --recommendation "<what you recommend>" --if-silent "<what desk does meanwhile>" [--reversible]
//                     [--until <TICKET|#PR>[,<TICKET|#PR>...]]
//                     [--options <a>|<b>[|...] [--recommend <a>] [--apply-by <HH:MM|ISO>] [--never-default "<why>"]]
//                                                     an action a session hands the person, as an item
//                                                     `ask:<n>` of the repo's until they say done (asks.mjs),
//                                                     its need saying what is blocked, why the person, the
//                                                     recommendation and what desk does if they are silent
//                                                     (needs-you-contract.mjs): one missing any is refused,
//                                                     naming each. --recommend stands for --recommendation
//                                                     on a choice, and --reversible for --if-silent ("build
//                                                     now without it, and wire it in when you answer");
//                                                     with --until, a wait on those tickets and PRs (#<n>, of
//                                                     this repo), which a pass drops once they are all
//                                                     merged (a ticket: or done). With --options,
//                                                     a choice: each option (one word) is an action, the
//                                                     recommended one first, and a pass applies it by itself
//                                                     at --apply-by, else the next §3b check-in, unless it
//                                                     must never default (ask-defaults.mjs)
//   needs-you.mjs ask-status <repo> <id>              whether ask <id> is open, or which option was chosen, by whom and when
//   needs-you.mjs false-alarm <repo> <id>             the person marks key alert <id>, already answered, a false alarm (key-alerts.mjs)
//   needs-you.mjs claim [<repo>] <item> --by <session>
//                                                     a session takes a follow item (`follow:<KEY>…`, a check
//                                                     after merge) on: desk-q shows it as checking (<session>)
//                                                     and leaves it out of the person's count until it is
//                                                     done, or the session is idle past §3b Release idle
//                                                     claims after (hours) (the not-now register keeps it).
//                                                     A parked ticket's key takes its question on: desk-q
//                                                     shows it under Waiting as being handled by <session>
//                                                     until it is answered or parks again
//   needs-you.mjs claim [<repo>] <item> --for <person>
//                                                     a follow item claimed for a person, not a session:
//                                                     shown as checking (<person>) until it is done, or for
//                                                     §3b Release idle claims after (hours) from the claim
//                                                     Either way a check's claim lapses after 7 days: it is
//                                                     the person's again, saying the claim lapsed unrun
//   needs-you.mjs claimed [<repo>] [--by <session>]   every claimed check, oldest claim first, with its repo,
//                                                     whole text, who claimed it, when and how long ago
//
// Two items are the repo's rather than a ticket's, and are named in place of one: `unset:<key>`, every
// ticket parked naming a §3 row the repo's config does not set (done requeues them once it is set), and
// `templates`, the repo's committed copies of desk's templates the supervisor found behind (done
// checks them again). `reviewer` is the repo's too: its failing reviewer health check, naming every PR
// the pass holds on it (done records nothing; the next pass checks again). `browser-signin:<id>` is the
// machine's: a browser profile's GitHub login failing, which every repo's screenshot uploads with it wait on
// (done records nothing; the next pass checks again). `codex-stop:<login>` is the machine's: a Codex login
// blocked after a call reported another model, naming the command that clears it, or held after slow starts
// (done records nothing; it goes once the login is clear). `codex-stop:policy` is the repo's: desk's own policy refused its reviews' Codex call, and `codex-stop:model`, its reviews run a model in place of one the login does not serve. `triage-route:repo` is the repo's: its coding subscription cannot run triage. `admission-pairs:repo` is the repo's: Codex answers none of its paired admission checks. `route-hold:<id>` is the repo's: a subscription no worker can start on, naming each ticket that waits for it. `upload-page` is the machine's too: the upload queue
// paused because the uploader found no comment composer on GitHub's PR page, a desk fault every repo's
// screenshot uploads wait on (done records nothing; an upload after desk is installed again clears it).
// `upload-fault` is the repo's: its last pass could not run the upload queue, add a job to it or read its
// results, naming why and the PRs waiting (done records nothing; the first pass with no such fault clears it).
// `lease-trial` is the machine's too: the lease trial has run its days with a kind still in shadow, and
// on-clean, on-all or keep sets the profile's lease-kinds row and restarts the trial for what stays in shadow. `step:<KEY>` is the repo's too: a step only the person takes, which every ticket
// it names, in any of the repo's batches, waits on to merge (done records nothing; the pass reads the step from Jira).
// `promotion:<n>` is a feature batch's: its promotion PR #<n>, still red once its check tries are spent,
// naming the children's PRs held on them, listed above the follow items waiting on it (done records nothing; the next pass reads its checks again).
// `epic-review:<n>` is an epic batch's: its draft epic PR #<n>, out of review tries with no clean review,
// naming the tickets held behind its epic key, or that it holds none (done records nothing; the next pass
// reads its review and comments again, and it goes once the person's comment accepts its gaps).
// `promotion-owner:<n>` is a batch's: its promotion or epic PR #<n>, whose owner has not moved its next step
// for a day (promotion-owner.mjs), naming both (done records nothing; the driver records the state moving).
// `promotion-approve:<n>@<head>` is a batch's: its green promotion PR #<n>, which the merge driver merges only
// on the person's approval of that head and target (promotion-owner.mjs approve; done records nothing). `new-model:<id>` and `scores-due` are the machine's, for information only (needs-you-models.mjs; done or gone clears one).
// `ask:<n>` is the repo's too: an action a session handed the person (done takes it off the list).
// `nopr:<KEY>` is a batch's: its ticket <KEY>, done with no PR, naming every ticket held behind it
// (start lifts the hold on <KEY> alone from each, so a ticket also held behind another stays held).
// `proposal:<KEY>` is a ticket's: a pending proposal on its priority that triage found (priority-proposal.mjs),
// which holds no work; promote ["<value>"] or reject writes the answer to the ticket (desk-jira) and keeps it.
// `base-red:<branch>` is a batch's: its base red on checks that hold its PRs' fix tries, naming the
// PRs held and the last merges desk made, leaving out a check that has passed on the base since (done reads
// the base again and says why the item stays; each hold clears once its check passes there).
// `repair-wait:<branch>` is a batch's: its red base's repair has waited past the pass interval to start,
// naming why (done records nothing; it goes once the repair starts or the base reads green).
// `base-no-ci:<branch>` is a batch's: its feature base has had no run of a §4 Base check on its head for 30
// minutes (done records nothing; the driver's next read of a head with a run clears it).
// `offline-runner:<labels>` is the repo's: a self-hosted runner, by its labels, has started none of the
// jobs queued on it, naming the PRs' runs waiting on it, drafts' included, and whether it pauses every
// merge (needs-you-runners.mjs; done records nothing: it goes once no record names the runner).
// `base-sync` is a batch's: its base sync failed (could not push, fetch or recreate the base) while that
// holds every spawn, so every ticket ready to spawn is frozen; listed first, naming the failure and, for a
// refused push, the command that pushes it (done records nothing; the next pass clears it once the base is current).
// `stalled` (`stalled:<batch>` for a named batch) is a batch's: a session runs it and its passes stopped
// with work left (done records nothing; the next pass clears it).
// `others-prs` is the repo's too, listed here only (desk-q does not count it): the open PRs by anyone but
// §1 GitHub handle that are approved and clean or in conflict, each with its age, read from GitHub on
// each listing where §3 read-others is yes, for information only (done records nothing; desk takes no action on them). `remind:<person>:<id>` is the repo's too, `<id>` standing for the requests it names: what one colleague has not answered in §3b "Remind a colleague after (working days)" (needs-you-waiting.mjs).
// Items are what desk-q's home screen counts as "◆ needs you", and its follow items it counts apart as
// checks after merge, in order: a PRODUCTION BROKEN park
// first, then most held tickets waiting behind it (each item says how many), then the longest waiting,
// less any put off with not-now whose inputs are unchanged and, where its entry recorded the actions it
// offered, that offers none it did not offer then; one put off is listed anyway while three or more
// held tickets wait behind it. Exits 0, or 11
// (show the person) on anything it refuses.
import {
  VIA_NEEDS_YOU,
  acceptNeed,
  acceptOnly,
  evidenceIn,
  gapParts,
} from './accept-gaps.mjs';
import {
  OPTION,
  applyByOf,
  deadlineText,
  neverDefault,
  nextCheckin,
} from './ask-defaults.mjs';
import {
  askAnswered,
  ledgerOnIn,
} from './ask-ledger.mjs';
import {
  PR_UNTIL,
  addAsk,
  answerAsk,
  answerOf,
  readAsks,
  removeAsk,
} from './asks.mjs';
import {
  START_TRIES_MAX,
  heldOnBase,
  promotionHolds,
} from './base-fix.mjs';
import { driverHolds } from './base-reads.mjs';
import {
  MERGES_SHOWN,
  liveBaseRed,
  liveNoCi,
} from './base-red.mjs';
import {
  EXIT,
  approveOf,
  behindRelease,
  browserRead,
  capacityText,
  designParkUrls,
  dropAdvice,
  gitHeld,
  gitHold,
  heldBehindOf,
  heldInRepo,
  holdsKept,
  isHeld,
  mergedTailPr,
  mergedTailSteps,
  moveOffer,
  moveTarget,
  neverStep,
  openQuestion,
  ownPr,
  passRuns,
  personOnlyStep,
  planFirst,
  planFirstPutOff,
  planFirstWaits,
  planPark,
  prStatusOf,
  promotionPr,
  promotionState,
  readQueue,
  readQueueSeen,
  routedOpen,
  sessionPark,
  settlesByScript,
  shippedElsewhere,
  shippedSet,
  spinePark,
  targetsText,
  triagePark as parkedAtTriage,
  unfinishedPark,
  unpromotedHolds,
} from './batch-state.mjs';
import {
  batchHolding,
  copiesElsewhere,
  copyWhere,
  finishedOnRecord,
  listBatches,
  mergeAfterKinds,
  otherRunningBatches,
  queuedCopies,
  repoBatchKeys,
} from './batches.mjs';
import { dueTick } from './borrow.mjs';
import { saveAnswer } from './briefing.mjs';
import {
  SESSION_ID,
  claimHoursOf,
  transcriptOf,
} from './claims.mjs';
import { describeCond } from './clears-when.mjs';
import {
  openPrOf,
  openPrRefusal,
} from './closeout.mjs';
import {
  cloudArchiveAsks,
  finishedCloud,
  keptOff,
  readArchived,
  readEnded,
  readKept,
  readPending,
  recordArchived,
  recordKept,
} from './cloud-worker.mjs';
import {
  GAP,
  ROW_KEYS,
  gapRow,
  namesRow,
  proposedRow,
  queueRow,
  queuedPath,
  queuedRows,
} from './config-gaps.mjs';
import { clipText as cut } from './cut-text.mjs';
import { settledCriteria } from './decisions-change.mjs';
import {
  admitted as dependabotAdmitted,
  isDependabot,
  untendedMode,
} from './dependabot.mjs';
import { workflowCallers } from './desk-ci.mjs';
import {
  PERMISSION_KEYS,
  SAFE_ID,
  createLabelled,
  deskHome,
  expandHome,
  fullMatch,
  isNone,
  machineValue,
  parseLevers,
  personInputLabels,
  personStepLabels,
  psRows,
  releaseCommand,
  repoClassKey,
  repoClassPerm,
  repoConfigValue,
  repoConfigValues,
  repoDirs,
  repoPermission,
  repoPermissionUnset,
  repoPortClaims,
  repoStateOf,
  ticketlessTitle,
  ticketlessWaiver,
  userOnlyPriorities,
} from './desk-env.mjs';
import * as QC from './desk-q-conflict.mjs';
import { dayAndTime } from './desk-q-eta.mjs';
import { seatOwed } from './desk-q-merge-holds.mjs';
import {
  BATCH_MERGES,
  HOLD_CAVEAT,
  JIRA_CATEGORY,
  advisoryWhileBaseRed,
  andList,
  batchMerging,
  behindPrs,
  busyPark,
  capital,
  checkoutOf,
  gateHeldAt,
  ghRepoOf,
  heldAsks,
  heldDraft,
  holdOf,
  holdShown,
  inputAge,
  keysOf,
  loadRepos,
  mtimeOf,
  needText,
  needsRows,
  needsSession,
  outsideOf,
  personStepOf,
  prWhy,
  queueRun,
  resolveRepo,
  resumeOf,
  sessionStalled,
  shownRepos,
  shownState,
  stuckOf,
  throughOnRecord,
  timeOf,
  triageOf,
  unmergedBlockers,
  usageHoldOf,
  worktreeBusy,
  worktreeBusyText,
} from './desk-q-model.mjs';
import * as OW from './desk-q-owner.mjs';
import {
  PRODUCTION_BROKEN,
  answer,
  openQuestions,
  override,
  readDecisions,
  repoCheckinTimes,
} from './digest.mjs';
import {
  BODY_REASON,
  draftWaits,
  tapDue,
} from './draft-hold.mjs';
import {
  dragCells,
  evidenceRecord,
  missingShots,
  parseEvidenceRow,
  ticketShots,
} from './evidence.mjs';
import { fixClass } from './failure-class.mjs';
import {
  approvalOnly,
  feedbackAnswer,
  feedbackItem,
} from './feedback-options.mjs';
import {
  ANSWERED_ITEM,
  DIAGNOSED,
  acceptsAll,
  conflictTriesMade,
  draftHasGaps,
  gapsFix,
  instructionFix,
  lastTrySaid,
  notQueued,
  personGapLines,
  personGapsIn,
  personReviewFix,
  prInConflict,
  reviewFix,
  reviewGaps as reviewGapLines,
  reviewGapsHeld,
  stuckFindings,
  treeConflicting,
} from './fix-tries.mjs';
import {
  followGit,
  saveFollowGit,
} from './follow-git.mjs';
import {
  readFault,
  readNote,
} from './follow-reads.mjs';
import { sessionsOn } from './follow-session.mjs';
import {
  DESKS,
  FOLLOW_BROKEN_RETRY_MS,
  broken,
  checkOf,
  followDelayMs,
  followDue,
  followDueAt,
  followKind,
  followRunning,
  followWho,
  needsLive,
  settled,
  stepWaited,
} from './follow-steps.mjs';
import * as FW from './follow-waits.mjs';
import {
  FAILED,
  evaluateGate,
  ghTime,
  globToRegExp,
  holdConfigGap,
  holdNeedsPerson,
  latestPerCheck,
  mergeCommand,
  normaliseRollup,
  pinnedMerge,
  promotionStatus,
} from './gate.mjs';
import { requeueStage } from './handoff.mjs';
import {
  followOnPending,
  postMergeOwed,
  staleUpload,
} from './harvest.mjs';
import { reviewerRecord } from './health.mjs';
import * as IA from './install-answer.mjs';
import { isMain } from './is-main.mjs';
import * as KA from './key-alerts.mjs';
import {
  TRIAL_DAYS,
  heldLog,
  kindMode,
  restartTrial,
  trialOf,
} from './leases.mjs';
import {
  MAX_BYTES,
  NAMED_MAX_BYTES,
  readsRow,
  saveNamedFixtures,
} from './live-read.mjs';
import { claudeAccount } from './logins.mjs';
import {
  lostAt,
  readRearm,
} from './loop-tick.mjs';
import { LEASE_KINDS } from './machine.mjs';
import {
  MACOS_WORKFLOW,
  macosWait,
  macosWaitHeld,
  macosWaitText,
} from './maintenance.mjs';
import * as CP from './needs-you-checkpoint.mjs';
import {
  CONTRACT_KEYS,
  byRoot,
  checkItem,
  contractOf,
  missingText,
} from './needs-you-contract.mjs';
import {
  rootOf,
  savedOnBase,
  uncopied,
} from './needs-you-copies.mjs';
import * as DR from './needs-you-draft.mjs';
import {
  CLAIM_MAX_DAYS,
  claimAfter,
  claimedChecks,
  claimedJson,
  claimedText,
  dropHold,
  forSession,
  heldByText,
  heldPast,
  holdingOf,
  liveClaim,
  parkClaim,
  parkHolder,
  pushClaim,
  sessionText,
  stoppedFlow,
  withLapsed,
} from './needs-you-holds.mjs';
import * as NL from './needs-you-logins.mjs';
import * as NM from './needs-you-mirror.mjs';
import * as MI from './needs-you-models.mjs';
import {
  movingLine,
  putOffLine,
} from './needs-you-moving.mjs';
import * as NO from './needs-you-only.mjs';
import * as OH from './needs-you-outage.mjs';
import {
  EPIC_REVIEW,
  PROMOTION,
  PROMOTION_OWNER,
  epicReviewItems,
  holdsLine,
  outAt,
  ownerItems,
  promotionItems,
  viaBase,
} from './needs-you-promotion.mjs';
import * as NYOff from './needs-you-put-off.mjs';
import {
  READS,
  baseOf,
  defaultOf,
} from './needs-you-reads.mjs';
import { logRecordRun } from './needs-you-records.mjs';
import {
  OFFLINE_RUNNER,
  offlineRunnerItems,
} from './needs-you-runners.mjs';
import {
  approvalLines,
  finite,
  followCheckText,
  itemPr,
  itemTicket,
  one,
  plainWords,
  queueDid,
  readable,
  repoBatches,
  since,
  standingDir,
} from './needs-you-shared.mjs';
import * as TL from './needs-you-ticketless.mjs';
import {
  UNBLOCK_STOP,
  stopItems,
  stopOf,
  stopWords,
} from './needs-you-unblock.mjs';
import {
  FAULT,
  PAGE,
  faultItems,
  pageItems,
} from './needs-you-uploads.mjs';
import * as WT from './needs-you-waiting.mjs';
import {
  DEFAULT_DAYS,
  NOT_NOW,
  addClaim,
  addPutOff,
  changedLine,
  changes,
  clearClaim,
  inputsHash,
  lookup,
  notNowPath,
  putOffEntry,
  putOffFor,
  questionKey,
  readRegister,
} from './not-now.mjs';
import {
  GRANT_WORDS,
  parkWords,
  plainTerms,
} from './park-words.mjs';
import {
  MERGE_STALL,
  mergeStallItems,
} from './pass/merge-stall.mjs';
import * as PUN from './pass/pr-unread.mjs';
import { promotionTitle } from './pass/promotion-pr.mjs';
import * as RF from './pass/repair-flaky.mjs';
import * as SP from './pass/stuck-prs.mjs';
import { personUseRows } from './person-use.mjs';
import { landedPr } from './post-merge.mjs';
import { evidenceHold } from './preview-db.mjs';
import { prodGateOf } from './promotion-owner.mjs';
import {
  STANDING_ROW,
  clearRefused,
  goPromote,
  promotedAlready,
  promotionRef,
  readPromotionState,
  standingOn,
  standingText,
} from './promotion.mjs';
import {
  HOLDS_BACK,
  holdingWords,
  ownerOf,
  stillWords,
  unownedRefusal,
} from './put-off-owner.mjs';
import {
  blockersOf,
  repairWaitLine,
} from './queue-states.mjs';
import { readArchiveSeen } from './queue-store.mjs';
import { earlierAnswerLine } from './recorded-answers.mjs';
import { stallOf } from './repo-stall.mjs';
import {
  check as templatesCheck,
  readRecord as templatesRecord,
} from './repo-templates.mjs';
import { dropThreads } from './review-threads.mjs';
import {
  roleLabel,
  routeRecommendation,
  routedWaiting,
} from './route-step.mjs';
import { shownOf } from './standing.mjs';
import * as SO from './step-owner.mjs';
import {
  RUNNER_FIX,
  UPLOAD_CRASHED,
  cellPlan,
  parseVerdict,
  reviewStep,
} from './undraft.mjs';
import { utc } from './utc.mjs';
import {
  DEAD_ROOTS_ROW,
  breakOf,
  buildGraph,
  deadRootsMode,
  deadWords,
  loadBatches,
  onDisk,
} from './wait-graph.mjs';
import { localWorkflows } from './workflow-yaml.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
} from 'node:fs';
import {
  join,
  resolve,
} from 'node:path';
import { fileURLToPath } from 'node:url';

// The decisions a parked item offers to override, newest first.
const DECISIONS_SHOWN = 3;

// A park triage made (size, a dependency cycle): queue.mjs requeue refuses it, so it needs a person.
const triagePark = (t) => /^(size |dependency cycle:)/.test(String(t.park?.question ?? ''));
// A park in lane C, or a canvas-less lane D, is offered to an interactive desk-ticket session. A stopped
// worker's park is the one it wrote to its park file: it exited with no marker, so the queue holds none.
const parkText = (r, t) => String(t.park?.question ?? openQuestion(r.stateDir, t.key) ?? '');
// A park's need as the person reads it: plain words, without the steps its worker did not reach, which
// stay in the raw park.question the classifiers read and in the worker log (park-words.mjs).
const parkNeed = (q) => one(parkWords(q));
// Each action's reason is plain words too: no lane letters, grant ids or queue verbs.
const SESSION_WHY = "it needs a plan or design agreed with a person first, which a worker can't do";
// An item queued for the next interactive session (its `queued`), never pushed: a browser read a worker
// parked, or the artifacts item's design snapshots.
const QUEUED_READ = 'browser-read';
const QUEUED_WORDS = `${SO.NEXT_SESSION}a browser read no worker can do`;
// Why a session park is one: a step no worker is ever allowed, or its lane.
const sessionWhy = (q) => { const s = neverStep(q); return s ? `a worker can't ${s === '.claude/ write' ? 'write under .claude/' : `run ${s} commands`}, so it needs a person` : SESSION_WHY; };
// Once the person has done a lane C or D park's step, resume hands it back to a worker that starts at
// self-review (queue.mjs handback), or, parked before anything was built, to one that starts from the
// beginning. Offered only where that worker has somewhere to start, the worktree and branch the queue
// records, and never on a step no worker is allowed: a worker parked mid-build there, and self-review
// would skip the rest of its build.
const handBack = (r, t) => (t.worktree && t.branch && !neverStep(parkText(r, t))
  ? [['resume', null, 'once its step is done, resume "<what you did>" hands it back to a worker that starts at self-review, or from the beginning if nothing was built yet']] : []);
// Every parked or session item can be dropped out of its batch (queue.mjs drop, which removes its clean
// worktree). Where its park recommends it (dropAdvice), drop comes first as the recommendation and the
// item's own first action keeps its reason as a note; otherwise drop is offered just before not-now.
const DROP_NOTE = 'drop takes it out of the batch and removes its worktree, refused while that holds unpushed work; Jira is left as it is';
function withDrop(r, t, actions) {
  const advice = dropAdvice(parkText(r, t));
  if (advice) {
    const [[name, why, note], ...rest] = actions;
    return [['drop', advice], [name, null, note ?? why], ...rest];
  }
  const at = actions.findIndex(([a]) => a === 'not-now');
  return at < 0 ? [...actions, ['drop', null, DROP_NOTE]] : [...actions.slice(0, at), ['drop', null, DROP_NOTE], ...actions.slice(at)];
}
const PERSON_RESUME_NOTE = 'once the step is done, resume "<what you did>" reads its PR on GitHub and sends it back to a worker only if a commit, review or passing check landed since the park';
// What changed on a PR (`v`, read with commits, reviews and statusCheckRollup) since its ticket parked
// (park.since): a commit, a review, or a check finished since that is not failing (a red one gone green).
// Read from GitHub's own times, since no PR state is recorded when a ticket parks. -> { changed, shows },
// `shows` saying what GitHub still shows when nothing did. With no park time nothing can be compared, so
// it reads as changed and resumes as before.
export function prSincePark(t, v) {
  const since = Date.parse(t?.park?.since ?? '');
  if (Number.isNaN(since)) return { changed: true };
  const after = (at) => Date.parse(at ?? '') > since;
  const checks = latestPerCheck(normaliseRollup(v.statusCheckRollup));
  const moved = (v.commits ?? []).some((c) => after(c?.committedDate))
    || (v.reviews ?? []).some((x) => after(x?.submittedAt))
    || checks.some((c) => after(c.completedAt ?? c.startedAt) && c.conclusion && !FAILED.has(c.conclusion));
  if (moved) return { changed: true };
  const red = [...new Set(checks.filter((c) => FAILED.has(c.conclusion)).map((c) => c.name))].sort();
  const failing = red.length ? `${red.length === 1 ? 'a failing check' : `${red.length} failing checks`}, ${andList(red.map((c) => `"${c}"`))}` : 'no failing check';
  return { changed: false, shows: `head ${String(v.headRefOid ?? '?').slice(0, 7)}, no commit, review or passing check since it parked, and ${failing}` };
}
// A session item the person finished themselves, outside desk: done records it, once its PR has merged.
const SESSION_DONE = ['done', null, 'if you finished the ticket yourself, done reads its PR and records it done once the PR has merged, or where it has none'];
// A step the person approved that its park says no worker can run (park.session_step, answer.mjs):
// they run it in a session, and done sends the ticket back to a worker with it recorded done.
const STEP_WHY = "a worker can't run the approved step, so it needs a person: run it in an interactive session";
const STEP_DONE = ['done', null, 'once you have run the step, done sends the ticket back to a worker with it recorded as done'];
const STEP_ANSWER = ['answer', null, 'if you did not mean to approve running it, answer again: an answer approving no step makes it an ordinary park you can resume'];
const digestList = (r) => [{ slug: r.slug, batch: r.batch ?? null, state: r.stateDir, queue: r.queuePath }];
// The requirement gaps a draft's review lists (fix-tries.mjs reviewGaps). null when the review, or a
// gap under its gaps heading, cannot be read.
function draftGapsOf(r, t, reads) {
  const review = DR.draftReviewOf(r, t, reads);
  const gaps = review ? reviewGapLines(review.body) : [];
  // A measurement asks for its command's number, and one the ticket file's Decisions settle is not asked again.
  const settled = () => { try { return settledCriteria(readFileSync(join(r.stateDir, 'tickets', `${t.key}.md`), 'utf8')); } catch { return []; } };
  return gaps.length ? personGapLines(gaps, { settled }).map((g) => SO.measureGap(r.slug, g)) : null;
}
// The evidence a PR's body already holds for each gap only the person accepts (accept-gaps.mjs
// acceptNeed): the body's lines naming the gap's criterion label, keyed by label (`AC2`), at most
// three each. {} without reads, or when the body cannot be read.
function prEvidence(r, t, reads, gaps) {
  if (!reads || !gaps.some((g) => gapParts(g).ac) || t?.result?.pr == null) return {};
  const body = String(reads.pr(r, t.result.pr, ',body').v?.body ?? '');
  return Object.fromEntries(Object.entries(evidenceIn(body, gaps)).map(([ac, lines]) => [ac, lines.map(one)]));
}
// `by` 'decider': a review's own recommendation the decider took for the person (record answer --by decider).
// Its first line ends VIA_NEEDS_YOU either way, which marks the comment as one desk wrote (undraft.mjs redraftAsk).
export const prComment = (text, by = null) => `${by === 'decider'
  ? `Desk's take on this PR's review gaps, not the person's call: the review's own recommendation, taken by the decider under config §3 autopilot-judgement and ${VIA_NEEDS_YOU}`
  : `The person's call on this PR's review gaps, ${VIA_NEEDS_YOU}`}:\n\n${text.split('\n').map((l) => `> ${l}`).join('\n')}\n\nA worker on this branch carries it out.`;
// Every open PR takes an instruction for a worker on it, whatever else the item offers.
const SEND_BACK = ['resume', null, 'resume "<instruction>" keeps it for the next worker and sends the ticket back to a worker on the PR'];
// Why a PR in this state takes no instruction, or null for an open one.
const prShut = (pr, state) => (state === 'MERGED' ? `PR #${pr} is merged, so no worker can carry out an instruction on it, and nothing was recorded.`
  : state === 'CLOSED' ? `PR #${pr} was closed without merging, so no worker can carry out an instruction on it, and nothing was recorded. Drop the ticket, or requeue it for a worker that opens a new PR.` : null);
// Ticket t's PR item in batch r is a merge conflict (desk-q's prWhy: a draft recorded in conflict, one out of
// conflict tries, or one stuck on its conflict), and v, GitHub's read of the PR now, shows it free of
// one: the queue writes that record it (`sets`), the head it was read at, and what comes next; else null.
function conflictFree(r, t, v) {
  const ps = t.pr_status ?? {}, w = prWhy(r, t) ?? {};
  const draft = (w.code === 'draft' || (w.code === 'conflict' && ps.isDraft === true)) && QC.conflictRecord(t.undraft);
  const stuck = w.code === 'stuck' && !w.stuck.checks.length && /conflict/.test(String(w.stuck.why ?? ''));
  if (!draft && !stuck && w.code !== 'conflict') return null;
  if (v.state !== 'OPEN' || v.mergeable !== 'MERGEABLE' || v.mergeStateStatus === 'DIRTY') return null;
  const head = v.headRefOid ?? ps.head ?? null;
  if (treeConflicting(ps, head)) return null;
  const at = head ? String(head).slice(0, 12) : '';
  const sets = ['pr_status.mergeable=MERGEABLE', ...(v.mergeStateStatus ? [`pr_status.mergeState=${v.mergeStateStatus}`] : []), ...(head ? [`pr_status.head=${head}`] : []), ...(stuck ? ['stuck=null'] : [])];
  if (draft) sets.push(`undraft=${JSON.stringify({ ...t.undraft, call: 'resolved', why: `its merge conflict with its base is resolved${at ? ` at ${at}` : ''}`, action: null, sha: head })}`);
  return { sets, at, next: draft ? 'the next pass gives it a review try at its new head' : 'the next pass takes it on from there' };
}
// What GitHub shows of a PR that has not merged.
const prShows = (v) => (v.state === 'CLOSED' ? 'closed without merging' : `unmerged${v.isDraft === true ? ', still a draft' : ''}`);

// ---- Work finished outside desk. The pass looks for it only on tickets it could spawn, so a parked
// ticket whose PR merged, or a worktree pushed since the pass held it, stays listed until list reads
// it again here. A read that fails is null, and the item stays as it was.
// What it reads, from GitHub and the checkout: needs-you-reads.mjs READS, re-exported for the suites.
export { READS };
export { admissionPairItem, codexFallbackItem, codexRefusedItem, codexStopItem, codexStopItems, loginOwnerItem, loginOwnerItems, routeHoldItem, triageRouteItem, trustItem, trustItems } from './needs-you-logins.mjs';
export const OTHERS_PRS_MAX = 200;
export const mergedRead = new Map();
// The ticket's own PR merged in a configured repo other than r's, where it was built: that repo's
// queue record of it first (a PR it records merged), then GitHub (READS.merged) where `reads` is given.
// Only a tracker key both repos share is the same ticket there: an issue-<n> or ticket-file slug names
// a different ticket in each repo. A ticket requeued after a merge here counts only a later merge, as
// the pass's shippedElsewhere does. -> { slug, repo, pr, mergedAt }, or null.
function mergedElsewhere(r, t, reads) {
  const key = t.key;
  if (!trackerTicket(r, key)) return null;
  const own = Date.parse(t.merged_at);
  const later = (e) => (Number.isNaN(own) || Date.parse(e.mergedAt) > own ? e : null);
  let others;
  try { others = repoPortClaims().map((c) => c.slug).filter((s) => s !== r.slug && trackerTicket({ slug: s }, key)); } catch { return null; }
  for (const slug of others) {
    let batches;
    try { batches = listBatches(slug); } catch { continue; }
    for (const b of batches) {
      let o;
      try { o = existsSync(b.queue) ? readQueueSeen(b.queue).tickets?.[key] : null; } catch { continue; }
      const s = prStatusOf(o);
      const hit = o?.result?.pr != null && (o.merged_at || s?.state === 'MERGED') && later({ slug, repo: ghRepoOf({ slug }), pr: Number(o.result.pr), mergedAt: o.merged_at ?? s?.merged_at ?? null });
      if (hit) return hit;
    }
  }
  for (const slug of reads?.merged ? others : []) {
    const hit = reads.merged(slug, key);
    if (hit && later(hit)) return { slug, repo: ghRepoOf({ slug }), ...hit };
  }
  return null;
}
// An action unrecommended, its recommendation (or its own note) said as its note.
const asNote = ([name, why, note]) => (note ?? why ? [name, null, note ?? why] : [name]);
// An item's actions once its PR is found merged in another repo: done first, and every other action
// kept, its recommendation said as a note.
const shippedFirst = (actions, e) => (!e ? actions : [
  ['done', `its PR #${e.pr} merged in ${e.repo}: done records it done here from that PR, and the tickets held behind it can start`],
  ...actions.map(asNote)]);
// Whether a key is a ticket in the repo's tracker, by its §4 Ticket key pattern.
function trackerTicket(r, key) {
  const pattern = repoConfigValue(r.slug, 'ticket-pattern');
  return !!pattern && !isNone(pattern) && fullMatch(pattern, key);
}
const ticketWords = (key, status) => (status === 'done' ? `${key} is done in Jira` : status ? `${key} is not done in Jira yet` : `${key}'s Jira status could not be read`);
const mergedWords = (pr, v) => (pr == null ? 'it has no PR' : `PR #${pr} merged${v?.mergedAt ? ` at ${utc(v.mergedAt)}` : ''}`);
const recordShipped = (r, t, how, pr, v) => queueCmd(r, shippedSet(t, how, pr, v?.mergedAt ?? null));
// A park waiting on issue links only the person makes holds them in its clears_when alone: the pass
// records it done once each reads on Jira, so it is never closed here.
const linksPending = (t) => (t.park?.clears_when?.kind === 'links-made' ? describeCond(t.park.clears_when) : null);
// A parked or session item that shipped: its own PR merged, and its ticket done or in no tracker. -> how, or null.
function shippedOf(r, t, reads) {
  const pr = ownPr(t);
  if (pr == null || linksPending(t)) return null;
  const { v } = reads.pr(r, pr);
  if (v?.state !== 'MERGED') return null;
  if (!trackerTicket(r, t.key)) return { how: mergedWords(pr, v), pr, v };
  return reads.ticket(r, t.key) === 'done' ? { how: `${mergedWords(pr, v)}, and ${ticketWords(t.key, 'done')}`, pr, v } : null;
}
// A parked item whose own PR merged and whose ticket reads not done in Jira: back to a worker for its
// after-merge steps alone (batch-state mergedTailSteps). -> { pr, v }, or null.
function tailOf(r, t, reads) {
  const pr = mergedTailPr(t);
  if (pr == null || linksPending(t) || !trackerTicket(r, t.key)) return null;
  const { v } = reads.pr(r, pr);
  if (v?.state !== 'MERGED') return null;
  const status = reads.ticket(r, t.key);
  return status && status !== 'done' ? { pr, v } : null;
}
function requeueTail(r, t, { pr, v }) {
  const how = `${mergedWords(pr, v)}, and ${ticketWords(t.key, 'indeterminate')}`;
  const steps = mergedTailSteps(t, pr, v?.mergedAt ?? null);
  if (steps.before) queueCmd(r, steps.before);
  const rq = queueCmd(r, ['requeue', t.key]);
  if (!rq.ok) {
    queueCmd(r, steps.refused);
    return `${how}, but the requeue for its after-merge steps was refused, so it stays on your list: ${rq.out}`;
  }
  const m = queueCmd(r, steps.after);
  return m.ok ? `${how}, so it is back with a worker for its after-merge steps only, and off your list.`
    : `${how}; it is requeued, but its briefing could not be told only the after-merge steps are left: ${m.out}`;
}
// A worktree held for uncommitted changes or unpushed commits (batch-state gitHold): true once it has
// neither, else false, or null where it cannot be read. One held because another process works in it
// is the pass's to read.
function worktreeClean(r, t, reads) {
  const held = gitHeld(worktreeBusy(t)?.why);
  if (!held) return null;
  const dir = expandHome(repoConfigValue(r.slug, 'worktrees-dir') ?? '');
  const wt = [t.worktree, held.wt, dir && !isNone(dir) ? join(dir, t.key) : null].find((p) => p && existsSync(p));
  if (!wt) return null;
  const why = gitHold(wt, (args) => reads.git(wt, args));
  return why === undefined ? null : why === null;
}

// What list settles before it lists, in the batches `word` names: a parked or session item that shipped
// is recorded done, and a worktree hold found clean is dropped. -> one line for each.
export function refresh({ word = null, now = Date.now(), repos = loadRepos(now, word), reads = READS } = {}) {
  const lines = [];
  const scope = scopeOf(repos, word).scope.filter((x) => !x.error && x.q);
  // A follow step gated on the default branch or production is judged from the repo root's remote refs
  // and its PR's merge commit (gateHeld), which no pass keeps fresh once the batch is idle: origin is
  // fetched once per repo root, and a PR whose merge was recorded with no merge commit (done here, a
  // hand-ship) is read for it. So is a promotion PR that took a child with a production step to the
  // default branch with no merge commit recorded (the merge driver's read failed, or a record from before
  // the pass kept one): a rebase merge leaves gateHeld nothing else to find it by.
  const fetched = new Set();
  for (const r of scope) {
    const promos = new Set();
    for (const t of followsOf(r).filter(gatedFollow)) {
      const root = gitRootOf(r);
      if (root && !fetched.has(root)) { fetched.add(root); reads.fetch?.(root); }
      if (!reads.pr) continue;
      const p = (t.promoted_at || viaBase(r.q, t)) && t.follow_on.some((s) => gateOf(s) === 'production') ? promotionPr(r.q, t) : null;
      if (p && !SHA40.test(String(p.merge_commit ?? '')) && /^\d+$/.test(String(p.pr)) && !promos.has(p.pr)) {
        promos.add(p.pr);
        const oid = reads.pr(r, p.pr, ',mergeCommit').v?.mergeCommit?.oid;
        if (SHA40.test(String(oid ?? ''))) queueCmd(r, ['set-batch', `promotion_commits.${p.pr}=${oid}`]);
      }
      if (t.pr_status?.merge_commit || t.result?.pr == null) continue;
      const oid = reads.pr(r, t.result.pr, ',mergeCommit').v?.mergeCommit?.oid;
      if (SHA40.test(String(oid ?? ''))) queueCmd(r, ['set', t.key, `pr_status.merge_commit=${oid}`]);
    }
  }
  for (const r of scope) {
    for (const x of needsRows(r)) {
      const t = x.t;
      if (worktreeBusy(t)) {
        if (worktreeClean(r, t, reads) !== true) continue;
        const m = queueCmd(r, ['set', t.key, 'worktree_busy=null']);
        lines.push(`${r.word} ${t.key}: ${m.ok ? 'its worktree is clean and its branch matches origin, so it is off your list; the next pass can start it.' : `its worktree is clean, but dropping its hold was refused: ${m.out}`}`);
        continue;
      }
      if (t.state !== 'parked' || !['parked', 'session'].includes(itemOf(r, x).kind)) continue;
      const shipped = shippedOf(r, t, reads);
      const tail = !shipped && itemOf(r, x).kind === 'parked' && !needsSession(t) && !t.park?.claim?.session ?tailOf(r, t, reads) : null;
      if (tail) { lines.push(`${r.word} ${t.key}: ${requeueTail(r, t, tail)}`); continue; }
      if (!shipped) continue;
      const { how } = shipped;
      const m = recordShipped(r, t, how, shipped.pr, shipped.v);
      lines.push(`${r.word} ${t.key}: ${m.ok ? `${how}, so it is recorded done and off your list.` : `${how}, but recording it done was refused: ${m.out}`}`);
    }
  }
  return lines;
}

// ---- A PR item in the person's words: what is wrong, then what to do and what happens once they have.
// No commit SHA, fix try or review-verdict wording: those are the pass's, for its log. Recorded text
// quoted in one is kept whole, and a URL in it untouched, so the session can ask it as it stands
// (needs-you-shared.mjs plainWords).

// Once the person's step is done: desk merges it where it may, whoever merges for the batch does where
// the grant covers it with no merge driver running, else merging is theirs too.
const thenMerge = (r, t) => (r.ctx?.merges ? 'desk then merges it once its checks are green'
  : r.ctx?.batchMerges ? `it then ${BATCH_MERGES} (its merge driver, or the session relaying its merge lines)${r.ctx.mergeHolds ? HOLD_CAVEAT : ''} once its checks are green`
    : seatOwed(t) ? `then ${seatedMerge(r, t, false)}` : `then merge it once its checks are green, ${unreadMerge(r, t)}`);
// How the person merges ticket t's PR at a head no pass has read, so with no record of whether Codex has: by the
// command that reads that when it is run.
const unreadMerge = (r, t) => pinnedMerge(t.result.pr, ghRepoOf(r));
// The person's merge of ticket t's PR while its clean review has no Codex seat (seatOwed): by the one command that
// refuses until Codex has read that head, never GitHub's own button, which checks nothing of it.
function seatedMerge(r, t, green = true) {
  const review = r.ctx?.merges || r.ctx?.batchMerges ? 'desk has it reviewed again' : 'run desk-review on it again, with one';
  return `merge it once ${green ? '' : 'its checks are green and '}Codex has read its head (its clean review ran with no Codex seat: ${review}), by running \`${mergeCommand(t.result.pr, ghRepoOf(r))}\` in ${ghRepoOf(r)}'s checkout, which refuses until then`;
}
const REPAIRED = "desk's own repairs did not fix";
// Done on an open PR: the person's own step on GitHub, read there and then (record's prDone).
const UNCHANGED = ': unchanged, it stays on your list, noting what GitHub showed';
const PR_DONE = 'if you settled it on GitHub yourself, done reads the PR there and then: merged, it is off your list; otherwise it stays, noting what GitHub showed';

// An open PR held or stuck on review feedback its fix tries left (feedback-options.mjs): its findings in plain words, the person to hand it to,
// and the options that settle it; null for any other PR, or clean approvals alone. `reads` lets a body recorded by its label alone be quoted.
function feedbackOf(r, t, stuck, reads) {
  const w = prWhy(r, t) ?? {};
  return feedbackItem(t, { why: one(stuck?.why ?? ''), note: w.code === 'feedback' ? one(w.text) : null, repaired: REPAIRED, then: thenMerge(r, t),
    me: repoConfigValue(r.slug, 'github-handle'), codeReviewer: SO.peopleRow(r.slug, 'code-reviewer'),
    reviews: reads ? () => { try { return reads.pr(r, t.result.pr, ',reviews')?.v?.reviews ?? null; } catch { return null; } } : null });
}
// A draft fix-tries.mjs captureTry left stuck: the screenshots still not taken, then what its worker said.
const CAPTURE = /^(\d+) screenshot\(s\) still not taken after a capture try: (.+?)(?:; the capture try said: ([^]*))?$/;
// Whether a draft's item is about its screenshots: what `done` on it reads is the body's cells.
const shotsItem = (r, t) => {
  const w = prWhy(r, t) ?? {};
  return w.code === 'stuck' ? CAPTURE.test(String(w.stuck?.why ?? '')) : w.code === 'draft' && /screenshot|^its evidence workflow/.test(String(w.undraft?.why ?? ''));
};
// What desk does about each cell left in a body, for the person who said done on it: the pass's own
// cell call (undraft.mjs cellPlan), read with what the pass reads.
function cellWords(r, t, pr, v, repo) {
  const row = repoConfigValue(r.slug, 'evidence-workflow');
  const view = (id) => NM.runView(repo, pr, id, () => { try { return JSON.parse(execFileSync('gh', ['run', 'view', String(id), '--repo', repo, '--json', 'status,conclusion'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; } });
  const plan = cellPlan(t, { number: pr, head: v.headRefOid ?? null, body: v.body }, {
    // A PR with a preview database never takes an evidence run (pass/undraft.mjs, preview-db.mjs evidenceHold).
    evidence: row && !evidenceHold(r.stateDir, pr) ? parseEvidenceRow([row]) : null,
    evidenceRun: (head) => evidenceRecord(join(r.stateDir, 'evidence-runs'), pr, head, view),
    missingShots: (body) => missingShots(body, ticketShots(t, r.stateDir)),
  });
  return plan.map((c) => `${c.file}: ${c.doing}`).join('; ');
}
// Those screens and the worker's reason, whole: the item's note, which listText prints after the need.
const captureNote = (s) => {
  const m = CAPTURE.exec(String(s?.why ?? ''));
  return m ? `(Not taken: ${m[2]}.${m[3] ? ` The capture try said: ${one(m[3])}` : ''})` : '';
};
// A review stuck reason's tries by kind (fix-tries.mjs triesByKind), as `after desk's 3 repairs (1
// conflict fix, 1 re-review, 1 review fix)`; null for a reason that names none.
const REPAIR_KIND = { conflict: ['conflict fix', 'conflict fixes'], rereview: ['re-review', 're-reviews'], review: ['review fix', 'review fixes'], checks: ['red-check fix', 'red-check fixes'] };
function repairsMade(why) {
  const m = /^review not clean after (\d+) fix tr(?:y|ies) \(([^)]*)\)/.exec(why);
  if (!m) return null;
  const kinds = m[2].split(', ').map((p) => { const [c, k] = p.split(' '); const w = REPAIR_KIND[k] ?? ['repair', 'repairs']; return `${c} ${w[c === '1' ? 0 : 1]}`; });
  return `after desk's ${m[1]} ${m[1] === '1' ? 'repair' : 'repairs'} (${kinds.join(', ')})`;
}

// A PR in conflict: no repair failed where no conflict try ran, and a failed one says what its worker
// reported (the stuck reason's `the last try said`, else the finished try's DONE line).
function conflictPlain(r, t, n, base, why = '') {
  const made = conflictTriesMade(t?.fix_tries);
  const done = /; the last try said: (.+)$/.exec(why)?.[1] ?? lastTrySaid(t);
  const said = done ? one(/\bsaid=(.+)$/.exec(done)?.[1] ?? done) : '';
  const how = made ? `${REPAIRED} it${said ? `: its last repair said "${said}"` : ''}` : 'no repair by desk has tried it yet';
  // The files it conflicts on now, else those a reason at the repair cap names.
  const files = QC.conflictShown(t)?.join(', ') || /^still in conflict with .+? repairs, the most one PR gets: ([^;]+)/.exec(why)?.[1];
  return `${n} is in conflict with ${base ?? 'its base'}${files ? ` in ${files}` : ''}, and ${how}. Resolve the conflict on its branch; ${thenMerge(r, t)}.`;
}

function stuckPlain(r, n, s, t, reads = null) {
  const checks = s?.checks ?? [];
  if (checks.length) {
    const label = (c) => `"${c.name}"${c.step ? ` (failed at "${c.step}")` : c.unread ? ' (desk could not read which step failed)' : ''}`;
    // A check desk builds (§4 Check builds) whose build failed: a worker fixes the build on its branch.
    const built = checks.filter((c) => c.build);
    const mine = checks.filter((c) => !c.command && !c.build), theirs = checks.filter((c) => c.command);
    const buildSaid = (c) => `"${c.name}"'s check build \`${c.build}\` failed${c.error ? `, and its last line says: "${one(c.error)}"` : ''}`;
    const parts = [...built.map(buildSaid), ...(mine.length ? [`${andList(mine.map(label))} ${mine.length === 1 ? 'is' : 'are'} failing, and ${REPAIRED} ${mine.length === 1 ? 'it' : 'them'}`] : []),
      ...theirs.map((c) => `${label(c)} needs a step outside GitHub: ${c.command}`)];
    const fix = [...built, ...mine];
    const todo = fix.length ? `${built.length ? 'Send it back to a worker on the PR with what to fix, or fix' : 'Fix'} ${fix.length === 1 ? 'it' : 'them'} on its branch${theirs.length ? ', and do that step' : ''}` : `Do ${theirs.length === 1 ? 'that step' : 'those steps'}`;
    const said = s?.said ?? mine.filter((c) => c.error).map((c) => ` "${c.name}" says: "${one(c.error)}".`).join(''); // `said`: a stopped repeat's words (fix-tries.mjs stuckLeft)
    return `${n}: ${parts.join('; ')}.${said} ${todo}; ${thenMerge(r, t)}.`;
  }
  const why = String(s?.why ?? '');
  const shots = CAPTURE.exec(why);
  if (shots) {
    const k = Number(shots[1]);
    return `${n} is a draft, and desk's capture try could not take ${k === 1 ? 'one of its screenshots' : `${k} of its screenshots`}, so nothing desk has can fill ${k === 1 ? 'its cell' : 'their cells'}. Edit the PR body so no cell is left; the next pass then takes it out of draft.`;
  }
  const tagged = personGapsIn(why).map((g) => SO.measureGap(r.slug, g));
  const accepts = tagged.filter(acceptOnly);
  const personGaps = tagged.filter((g) => !acceptOnly(g)).map(one).join('; ');
  const toAccept = accepts.length && t?.result?.pr ? `${accepts.length === 1 ? 'a requirement gap' : 'requirement gaps'} only you can accept: ${acceptNeed(t.result.pr, ghRepoOf(r), accepts.map(one), prEvidence(r, t, reads, accepts))}` : '';
  const settleYours = personGaps ? `requirement gaps only you can settle: ${personGaps}. Say how to settle them; a worker on the PR carries out your call.` : '';
  const yours = [settleYours, toAccept && (settleYours ? `It also left ${toAccept}` : toAccept)].filter(Boolean).join(' ');
  // Out of review tries, it says which tickets it holds in any batch of its repo, or that it holds none.
  const holds = t?.key && r.q ? ` ${holdsLine(heldInRepo(r.q, t.key), t.key)}` : '';
  const unreadable = DR.unreadableStuck(r, t, reads, n, why, yours);
  if (unreadable) return `${unreadable}${holds}`;
  if (yours && !/^review not clean/.test(why)) return `${n}'s code review left ${yours}${holds}`;
  // Before the conflict test: a review reason names the conflict tries it was made after.
  if (/^review not clean/.test(why)) {
    const left = stuckFindings(why);
    const named = left.length ? `: ${left.map((f) => `${f.sev} ${one(f.text)}`).join('; ')}` : '';
    // After the diagnosis try (DS-1133) it says so, never the head it ran at.
    const diagnosed = DIAGNOSED.test(why) ? ' and its diagnosis try' : '';
    return `${n}'s code review still has findings ${repairsMade(why) ?? REPAIRED}${diagnosed}${named}. ${left.length ? 'Send it back to a worker for one more try, or fix' : 'Fix'} them on its branch and post a fresh review; ${thenMerge(r, t)}.${yours ? ` It also left ${yours}` : ''}${holds}`;
  }
  const fb = /^review feedback still open[^:]*: (.+)$/.exec(why);
  if (fb) return approvalOnly(t, why) ? `${n}'s review approved its latest commit with nothing left to fix, yet a check still holds it. Re-run a check that ran before that approval; ${thenMerge(r, t)}.` : `${n} still has review feedback open ${REPAIRED}: ${one(fb[1])}. Answer and resolve it, or fix it on its branch; ${thenMerge(r, t)}.`;
  // Before the conflict test too: this reason ends with what the last review try's worker said.
  if (/^no review verdict/.test(why)) {
    const said = /; the last try said: (.+)$/.exec(why)?.[1];
    const k = /after (\d+) review tr(?:y|ies) at it/.exec(why)?.[1];
    const ran = k ? `: desk's review ran on it ${k === '1' ? 'once' : k === '2' ? 'twice' : `${k} times`} and posted none it can read${said ? `, and the last one said "${plainWords(said)}"` : ''}` : '';
    // The verdict step the check failed at, as gateTry quotes it.
    const step = /: its ("[^"]+") check says: (.+?)(?:; the last try said: .+)?$/.exec(why);
    const failed = step ? ` Its ${step[1]} check failed its verdict step: "${one(step[2])}".` : '';
    return `${n} has no code review desk can read for its latest commit${ran}.${failed} Post one (run /desk-review on it); the next pass then takes it on.${holds}`;
  }
  if (/conflict/.test(why)) return conflictPlain(r, t, n, r.ctx?.base, why);
  const red = /^still red[^:]*:\s*(.+)$/.exec(why);
  if (red) return `${n} has failing checks ${REPAIRED}: ${plainWords(red[1])}. Fix them on its branch; ${thenMerge(r, t)}.`;
  return `${n} is stuck where desk can not move it${why ? ` (${plainWords(why)})` : ''}. Settle it on GitHub; the next pass then picks it up.`;
}

// `gapLines`: the gaps its review lists (draftGapsOf), quoted after their count; null when they could
// not be read, which the need says.
function draftPlain(r, n, u, gapLines = null, t = null, reads = null) {
  const why = String(u?.why ?? '');
  const dirty = /not clean \(([^)]*)\)/.exec(why);
  if (dirty) {
    const kv = dirty[1].split(/\s+/).filter(Boolean).map((p) => p.split('=')).filter(([, v]) => Number(v) > 0);
    const found = kv.filter(([k]) => /^p\d$/i.test(k)).map(([k, v]) => `${v} ${k.toUpperCase()}`);
    const gaps = Number(kv.find(([k]) => k === 'gaps')?.[1] ?? 0);
    const what = andList([...(found.length ? [`${andList(found)} finding${found.length === 1 && found[0].startsWith('1 ') ? '' : 's'}`] : []), ...(gaps ? [`${gaps} requirement gap${gaps === 1 ? '' : 's'}`] : [])]);
    const settle = `Say how to settle ${gaps === 1 && !found.length ? 'it' : 'them'}; a worker on the PR carries out your call.`;
    // Gaps only the person's own comment accepts are given the ready comment, not a call to say.
    const accepts = t?.result?.pr ? (gapLines ?? []).filter(acceptOnly) : [];
    const review = found.length || gaps ? DR.draftReviewOf(r, t, reads) : null;
    const unreadable = DR.unreadableDraft(r, t, reads, review, `${n} is a draft, and its code review left ${what}`, (gapLines ?? []).map((g) => one(g).replace(/[.;]$/, '')));
    if (unreadable.desk || (unreadable.need && gaps && !accepts.length)) return unreadable.need;
    if (gaps && accepts.length) {
      const rest = gapLines.filter((g) => !accepts.includes(g)).map((g) => one(g).replace(/[.;]$/, ''));
      const toAccept = `${accepts.length === 1 ? 'The gap' : 'Gaps'} only you can accept: ${acceptNeed(t.result.pr, ghRepoOf(r), accepts.map(one), prEvidence(r, t, reads, accepts))}`;
      return `${unreadable.need ?? `${n} is a draft, and its code review left ${what}${rest.length ? `: ${rest.join('; ')}. ${settle}` : '.'}`} ${toAccept}`;
    }
    // Gaps all answered already in the ticket's Decisions ask nothing: a worker posts the verdict again.
    const answered = gapLines?.length && gapLines.every((g) => g.endsWith(ANSWERED_ITEM));
    if (gaps && gapLines?.length) return `${n} is a draft, and its code review left ${what}: ${gapLines.map((g) => one(g).replace(/[.;]$/, '')).join('; ')}.${answered ? '' : ` ${settle}`}`;
    if (gaps) return `${n} is a draft, and its code review left ${what}. ${review ? `The review lists nothing desk can read for ${gaps === 1 ? 'the gap' : 'the gaps'}` : `The review could not be fetched from GitHub to quote ${gaps === 1 ? 'the gap' : 'the gaps'}, so desk sends no worker for ${gaps === 1 ? 'it' : 'them'}`}: read ${gaps === 1 ? 'it' : 'them'} on the PR. ${settle}`;
    // With no stuck record, the findings say why, as the pass reads them (fix-tries.mjs reviewFix): with a
    // try left they go to a fix worker, else they are stuck (stuckPlain). Whether the review is posted again
    // is settled above (`relist` false); one still unread then gets no diagnosis try, so it is the person's.
    const it = found.length === 1 && found[0].startsWith('1 ') ? 'it' : 'them';
    const rf = review ? reviewFix(t, { pr: t.result.pr, head: t.undraft?.sha ?? parseVerdict(review.body)?.sha ?? null, verdict: Object.fromEntries(kv), body: review.body, comments: unreadable.comments ?? null }, { relist: false }) : null;
    if (unreadable.need && (rf?.call !== 'requeue' || rf.fix.kind === 'diagnosis')) return unreadable.need;
    if (rf?.call === 'stuck') return stuckPlain(r, n, { why: rf.why }, t, reads);
    if (rf?.call === 'requeue') {
      const named = rf.fix.findings?.length ? `which it lists with a file:line: ${rf.fix.findings.map((f) => `${f.sev} ${one(f.text)}`).join('; ')}` : 'which it does not list with a file:line';
      const left = rf.fix.of ? `${rf.fix.of - rf.fix.try + 1} of its ${rf.fix.of} repairs` : 'a repair';
      return `${n} is a draft, and its code review found ${what}, ${named}. Desk still has ${left} left for ${it}, so nothing is needed from you yet; the next pass sends ${it} to a worker on its branch, and the review of its new head says whether ${it === 'it' ? 'it is' : 'they are'} gone.`;
    }
    const p01 = found.some((f) => /P[01]$/.test(f));
    const unsent = review && kv.some(([k]) => k === 'deferred') && !p01 ? `which it marks deferred, so desk sends no worker to ${it}`
      : review ? `which it does not list with a file:line a worker can fix, so desk sends no worker to ${it}`
        : `but the review could not be fetched from GitHub to see where it lists ${it}, so desk sends no worker to ${it}: read ${it} on the PR`;
    if (what) return `${n} is a draft, and its code review found ${what}, ${unsent}. Fix ${it} on its branch and post a fresh review; the next pass then takes it out of draft.`;
  }
  // A check the runner ended (undraft.mjs rerunCall): no change on its branch clears it.
  const ended = u?.call === 'person' && /^its (.+?) check was ended by the runner([^:]*): (.+?)(?:; config §3 ci-rerun is "([^"]*)", so desk is not granted a rerun)?$/.exec(why);
  if (ended) {
    const lead = `${n} is a draft, and its ${ended[1]} check was ended by the runner, not by its code: ${one(ended[3])}`;
    if (ended[4] != null) return `${lead}. Desk is not granted reruns (config §3 ci-rerun is "${ended[4]}"), so re-run it yourself, and if it fails the same way, ${RUNNER_FIX}; the next pass then picks it up.`;
    if (/refused/.test(ended[2])) return `${lead}. GitHub refused desk's reruns of it, so re-run it yourself, and if it fails the same way, ${RUNNER_FIX}; the next pass then picks it up.`;
    return `${lead}, after desk re-ran it once. Nothing on its branch fixes that: ${RUNNER_FIX}, then re-run it; the next pass then picks it up.`;
  }
  if (/Clean review verdict is not set/.test(why)) return `${n} is a draft, and desk can not read its code review because §4 Clean review verdict is not set. Set it with /desk-setup; the next pass then reads the review.`;
  if (/clean and green/.test(why)) return `${n} is a draft with a clean review and green checks. Undraft it; ${thenMerge(r, t)}.`;
  if (!u) return `${n} is a draft with no review recorded. Review it, then undraft it; ${thenMerge(r, t)}.`;
  return `${n} is a draft: ${plainWords(why.replace(/^its? /, ''))}. ${capital(plainWords(whileBaseRed(r, u.action) ?? 'settle it'))}; the next pass then picks it up.`;
}

// A draft's step as drawn now: while its base is red (the batch's recorded base_red, or the merge
// driver's live record), desk-q-model.mjs advisoryWhileBaseRed.
const whileBaseRed = (r, action) => advisoryWhileBaseRed(action, (r.q?.base_red || (r.stateDir && liveBaseRed(r.stateDir))) ? baseOf(r) : null);

// A PR into the default branch under a §4 Merge hold (desk-q parseHoldNote): the hold's step comes
// first, so the need names it, or the check desk ran and why it failed. It says the head's check state
// (desk-q heldChecks, w.checks), and offers the merge only while every required check is green (DS-1503).
// `seated` (seatedMerge) is the merge where its review still owes a Codex read (w.seat); `pinned` (unreadMerge) the
// one while its checks are not green, as the head that turns green can be a new one, and the one once its step reads
// done on GitHub, at a head that can be newer than the one the pass read.
function holdPlain(n, w, done = null, seated = () => '', pinned = '') {
  const files = w.where ? ` (${one(w.where)})` : '';
  const ck = w.checks ?? null, green = !ck || ck.state === 'green';
  const state = ck ? ` ${heldCheckSentence(ck)}` : '';
  const merge = w.seat ? `then ${seated(green)}` : green ? 'then merge it on GitHub' : `then merge it once its checks are green, ${pinned}`;
  if (w.failed) {
    return `${n} touches files under a merge hold${files}, and desk ran its check, \`${w.handler}\`, at ${w.failed.sha}: it failed: "${one(w.failed.step)}".${state} Settle that and take the hold's step yourself, ${merge}; the ticket is then done.`;
  }
  const step = `${n} touches files under a merge hold${files}, and its step comes before the merge: ${one(w.why)}.${state}`;
  // Only a check held back by the §3 row is one the row can hand to desk; one held by a hold with no
  // check stays the person's even with the row on.
  if (w.handler && /^§3 /.test(w.off ?? '')) return `${step} desk can run its check, \`${w.handler}\`, but ${w.off}. Take that step yourself, ${merge} (or set that row to yes with /desk-setup, and desk runs the check and merges); the ticket is then done.`;
  if (w.handler) return `${step} desk can run its check, \`${w.handler}\`, but ${w.off ?? 'it was not run'}. Take that step yourself, ${merge}; the ticket is then done.`;
  // With no check, a step an agent can check is a gap in the config, not the person's to take, once
  // desk ships a hold check to name; until then it is the person's step like any other.
  if (holdConfigGap(w)) return `${n} is under a merge hold whose step an agent can check, but the hold names no check desk runs: "${one(w.why)}"${files}.${state} Give this hold one: /desk-update proposes it (\`; desk checks: <handler id>\` on its §4 Merge holds item, naming a hold check desk ships, with §3 merge-hold-routine yes); desk then runs it and merges.`;
  // Otherwise the hold's reason is the step the person takes before merging, unless it reads done.
  if (done && green) return `${n} is under a merge hold, so desk never merges it itself: "${one(w.why)}"${files}. Its step is done: the PR changes ${andList(done.map((f) => `\`${f}\``))}, and its checks are green. Only the merge is left: ${w.seat ? seated(true) : `merge it, ${pinned}`}; the ticket is then done.`;
  return `${n} is under a merge hold, so desk never merges it itself: "${one(w.why)}"${files}.${state} Do what it asks first, ${merge}; the ticket is then done.`;
}
// A held head's check state as a sentence: green, failing with the checks' names, running, or not green.
function heldCheckSentence(ck) {
  if (ck.state === 'green') return 'Its checks are green.';
  if (ck.state === 'running') return 'Its checks are still running.';
  if (ck.state === 'failing') {
    const it = ck.names.length === 1 ? 'it' : 'them';
    return `Its checks are failing: ${andList(ck.names.map((c) => `"${c}"`))}, and desk's own repairs did not fix ${it}, so fix ${it} first.`;
  }
  return `Its checks are not green: ${plainWords(ck.text)}.`;
}

// The files a hold's reason names: a backticked path, a path with a slash, or a file name with one of
// these extensions. A script is a step to run, not a file the step changes, so it is left out.
const HOLD_FILE = /`([^`\s]+)`|(?<![\w/.:-])((?:[\w.-]+\/)+[\w.*-]+|[\w.-]+\.(?:md|json|ya?ml|txt|toml|csv))(?![\w/-])/gi;
const SCRIPT = /\.(?:sh|py|[cm]?[jt]s|rb)$/i;
const holdFiles = (why) => [...new Set([...String(why ?? '').matchAll(HOLD_FILE)].map((m) => (m[1] ?? m[2]).replace(/[.,;:]+$/, ''))
  .filter((p) => /[/.]/.test(p) && !SCRIPT.test(p)))];
// The path a hold note's `where` names first (merge-driver.sh: `<glob>, <n> file(s), e.g. <file>`),
// without the `#<key>` of a keyed hold (gate.mjs parseHolds: `<glob>#<key>` guards one key of that file).
const holdGlob = (where) => /^(.+?), \d+ file\(s\)/.exec(String(where ?? ''))?.[1]?.replace(/#.*$/, '') || null;
// A person's merge hold whose step reads done on GitHub: the PR changes every file its reason names
// (a sign-off or approval file), and its checks at its head are green. -> those files, or null when the
// reason names none, one is unchanged, a check is not green, the PR touches another hold with no
// hold check (the note counts it as `more`), or the PR cannot be read. A name that is a glob, or a path the
// hold itself guards, is not a sign-off file: the PR changes it only because it is under the hold, so it
// says nothing of the step.
function holdStepDone(r, t, w, reads) {
  const glob = holdGlob(w.where), guarded = glob ? globToRegExp(glob) : null;
  const named = holdFiles(w.why).filter((p) => !p.includes('*') && !(guarded && (p === glob || guarded.test(p))));
  if (!named.length || w.handler || w.failed || w.more || !holdNeedsPerson(w.why)) return null;
  const { v } = reads.pr(r, t.result.pr, ',files,statusCheckRollup');
  if (v?.state !== 'OPEN') return null;
  const changed = (v.files ?? []).map((f) => String(f?.path ?? ''));
  if (!named.every((p) => changed.includes(p))) return null;
  const checks = latestPerCheck(normaliseRollup(v.statusCheckRollup));
  return evaluateGate(checks, { required: r.ctx?.required ?? [], advisory: r.ctx?.advisory ?? [] }).state === 'pass' ? named : null;
}

// An unmerged PR's need, from the reason desk-q has it need the person (prWhy).
// `reads` (READS) lets a merge hold's need read whether its step is done; without it none is read.
function prPlain(r, t, gapLines = null, reads = null) {
  const n = `PR #${t.result.pr}`;
  const w = prWhy(r, t) ?? {};
  const ask = SO.approvalAsk(t, w), own = SO.ownPr(r.slug, t);
  const needsIt = ask && `needs ${SO.approverOf(r.slug, t)}: ${ask.cause.why}.${ask.cause.then}`;
  if (ask && !ask.left.length) return `${n} ${needsIt} No code change clears it, only an approving review on GitHub at its latest commit; ${thenMerge(r, t)}.`;
  // Beside other red checks, those are worded as ever, and the approval is said after them.
  const also = ask ? ` It also ${needsIt}` : '';
  switch (w.code) {
    case 'closed': return `${n} was closed without merging, so nothing will merge it. Drop the ticket, or requeue it; a requeued ticket gets a worker that opens a new PR.`;
    case 'stuck': return `${stuckPlain(r, n, ask ? { ...w.stuck, checks: w.stuck.checks.filter((c) => !ask.names.has(c.name)) } : w.stuck, t, reads)}${also}`;
    case 'spine': return `${n} is the feature spine, still a draft. Approve its acceptance specs; desk then takes it out of draft.`;
    case 'skipped': return `${n} is a draft, and CI does not run on drafts, so its checks were skipped. Undraft it so they run; ${thenMerge(r, t)}.`;
    // Held on a verdict off its head: read again, as a later review may be at the head (needs-you-draft.mjs).
    case 'draft': return DR.offHeadNeed(n, DR.offHeadNow(r, t, w.undraft, reads), () => capital(plainWords(whileBaseRed(r, w.undraft?.action) ?? 'review it at its head'))) ?? draftPlain(r, n, w.undraft, gapLines, t, reads);
    case 'hold': return holdPlain(n, w, reads && holdStepDone(r, t, w, reads), (green) => seatedMerge(r, t, green), unreadMerge(r, t));
    case 'feedback': return `${n} is held for review: ${one(w.text)}. Resolve or answer it; desk then merges it.`;
    case 'approval': return `${n} waits on ${own ? SO.approverOf(r.slug, t) : "a person's approval"}: ${SO.approvalReason(plainWords(w.text))}. ${own ? 'Only their approving review on GitHub clears it' : 'Review and approve it on GitHub'}; desk then merges it.`;
    case 'merge-ref': return `${n} looks stuck on GitHub: ${plainWords(w.text).replace(/: push a new commit .*$/, '')}. Push a new commit to its branch (an empty one will do) for a fresh merge ref, or open a new PR from it; desk then merges it once it is green.`;
    // A note the merge driver holds it under (desk-q-merge-holds.mjs blockedNote), whose own words may ask it already.
    case 'blocked': return `The merge driver holds ${n}: ${plainWords(w.text)}. ${capital(w.step)}; ${thenMerge(r, t)}.`;
    case 'conflict': return conflictPlain(r, t, n, w.base, w.text);
    case 'red': {
      const red = ask ? ask.left : w.names;
      return `${n} has ${red.length === 1 ? 'a failing check' : `${red.length} failing checks`}, ${andList(red.map((c) => `"${c}"`))}, and nothing here re-runs or repairs ${red.length === 1 ? 'it' : 'them'}. Fix or re-run ${red.length === 1 ? 'it' : 'them'}; ${thenMerge(r, t)}.${also}`;
    }
    case 'trigger': return `${n} is not green: ${one(w.text)}. Re-running cannot help, as no run exists: add ${w.base ?? 'its base'} (or a pattern such as feat/**) to the pull_request branches of the workflow that runs ${andList(w.names.map((c) => `"${c}"`))}, a change to the repo; its next push then runs the check, and ${thenMerge(r, t)}.`;
    case 'behind': return `${n} is not green: ${one(w.text)}. Nothing here may sync ${w.base ?? 'its base'}: merge the default branch into it, then close and reopen ${n} so its checks run; ${thenMerge(r, t)}.`;
    case 'gate': return `${n} is not green: ${plainWords(w.text ?? 'a required check did not pass')}. Fix that check, or §4 Required checks if it should not be required; ${thenMerge(r, t)}.`;
    case 'green': return `${n} has ${w.checks === 1 ? 'its check' : `all ${w.checks} checks`} green${w.advisory ? ` (${w.advisory} advisory failed, which holds nothing)` : ''}, and desk may not merge in this repo. Merge it on GitHub; the ticket is then done.`;
    case 'seat': return `${n} has its checks green, and desk may not merge in this repo. ${capital(seatedMerge(r, t))}; the ticket is then done.`;
    case 'running': return `${n}${w.checks ? `'s checks are still running (${w.done} of ${w.checks} done)` : ' has no checks reported yet'}, and desk may not merge in this repo. ${w.seat ? capital(seatedMerge(r, t, false)) : `Merge it once its checks are green, ${unreadMerge(r, t)}`}; the ticket is then done.`;
    default: return `${n} is waiting on a person. Settle it on GitHub; the next pass then picks it up.`;
  }
}

// What GitHub showed the last time the person said done on a PR, while its head is the one it showed.
// It is the item's `note`, which listText prints whole after the need.
function doneNote(t) {
  const d = t.done_check;
  if (!d || (d.head ?? null) !== (t.pr_status?.head ?? null)) return '';
  const shown = d.cells ? `with ${d.cells} screenshot cell(s) left` : d.state === 'CLOSED' ? 'closed without merging' : `unmerged${d.draft ? ', still a draft' : ''}`;
  return `(You said done at ${utc(d.at)}, and GitHub still showed it ${shown}.)`;
}

// The batches `word` names: a repo's name is all of its batches, `<repo>:<name>` one named batch.
export function batchesNamed(repos, word) {
  const r = resolveRepo(repos, word);
  return { named: r, scope: r.batch ? [r] : repos.filter((x) => x.slug === r.slug) };
}

// Who moves the repo's batch on once an answer is recorded: its supervisor, a live session (named by
// its batch, as the orchestrator is), or nothing while passes are stopped.
export function runner(r) {
  if (!r.live) return { by: 'stopped', resume: resumeOf(r) };
  return r.run?.by === 'supervisor' ? { by: 'supervisor' } : { by: 'session', name: r.q?.batch ?? null };
}

// The other batches of r's repo a parked or stopped ticket can be moved into, read here on every refresh
// and judged finished from the queues alone; queue.mjs transfer asks GitHub when the move is made.
// -> [{ name, base, word }], the standing batch's name null.
const MOVABLE = ['parked', 'stopped'];
export function moveTargets(r) {
  try {
    checkoutOf(r, 'list its batches');
    return otherRunningBatches(r.slug, r.queuePath, () => defaultOf(r), finishedOnRecord).map(moveTarget);
  } catch { return []; /* no checkout to move it in: nothing to offer */ }
}
const moveAction = (r) => { const ts = moveTargets(r); return ts.length ? [['move', null, moveOffer(ts)]] : []; };

// The open blockers outside its batch the last pass recorded for a ticket (pass.mjs outside_blockers),
// each with its Jira status category and the batch of this repo holding it: `standing`, a named
// batch, or null for none. A key two batches hold reads as held, so it is never offered to admit.
function outsideHolds(r, t) {
  return outsideOf(t).map((b) => {
    let at;
    try { at = batchHolding(b.key, r.slug); } catch { at = { name: 'more than one batch' }; }
    return { key: b.key, category: b.category ?? 'new', batch: at ? (at.name ?? 'standing') : null, ...('assignee' in b ? { assignee: b.assignee } : {}) };
  });
}
// Why the person would not queue blocker `o` (one outsideHolds returns), or null when it is theirs to:
// in To Do, in this repo's §4 Jira project (`project`), and unassigned or assigned to them (`owner`, §1
// Jira display name, as plan-batch tests it). An assignee never read is no one's to assume.
export function notAdmittable(o, { project, owner }) {
  const why = [];
  if (o.assignee === undefined) why.push('its assignee could not be read');
  else if (o.assignee !== null && o.assignee !== owner) why.push(`it is assigned to ${o.assignee}`);
  const p = String(o.key).replace(/-\d+$/, '');
  if (p !== project) why.push(project ? `it is in Jira project ${p}, not ${project}` : `this repo's config names no Jira project to match ${p} against`);
  if (o.category !== 'new') why.push(`it is ${(JIRA_CATEGORY[o.category] ?? o.category).toLowerCase()}`);
  return why.length ? `${o.key}: ${why.join(', and ')}` : null;
}
const admitRules = (r) => ({ project: repoConfigValue(r.slug, 'jira-project'), owner: repoConfigValue(r.slug, 'jira-display-name') ?? repoConfigValue(r.slug, 'name') });
const batchWords = (o) => (o.batch ? `in batch ${o.batch}` : 'in no batch');
const holdWords = (o) => `${o.key} (${(JIRA_CATEGORY[o.category] ?? o.category).toLowerCase()}, ${batchWords(o)})`;
// A blocker's state as a put-off input: done (in the batch, or Done in Jira), none (in neither the batch
// nor the recorded outside blockers), else open. A blocker moving between in-flight stages (triaged,
// running, parked, a Jira status short of Done) is not a change, or every pass would bring it back. A
// `+yours` mark (blockerStates) is kept. Reads both this form and the one entries recorded before it: a
// batch stage, or `<category>@<batch>`.
const settledOf = (s) => {
  const str = String(s), yours = str.endsWith('+yours') ? '+yours' : '';
  const v = str.slice(0, str.length - yours.length).split('@')[0]; // cut-ok: less a suffix
  return `${v === 'done' || v === 'none' ? v : 'open'}${yours}`;
};
const blockerList = (pairs) => pairs.map(([b, s]) => [b, settledOf(s)]).sort(([a], [b]) => a.localeCompare(b)).map(([b, s]) => `${b}:${s}`).join(',');
// Every blocker a ticket names, in its batch or outside it, with its settled state: a put-off item's
// input, so a blocker added, removed or done brings it back. One in no batch that is the person's to
// queue (notAdmittable) is marked `+yours`, so a blocker put off as someone else's comes back once it is
// unassigned or theirs.
function blockerStates(r, t) {
  const holds = outsideHolds(r, t), rules = holds.some((o) => !o.batch) ? admitRules(r) : null;
  const yours = (o) => (!o.batch && !notAdmittable(o, rules) ? '+yours' : '');
  const out = new Map(holds.map((o) => [o.key, `${o.category}${yours(o)}`]));
  return blockerList([...new Set([...blockersOf(t), ...out.keys()])].map((b) => [b, r.q.tickets?.[b]?.state ?? out.get(b) ?? 'none']));
}
// An outside hold put off as its need without the Jira status of each blocker, which moves in flight.
const LEGACY_HOLD = /\((?:[^,()]+), (in batch [^()]*|in no batch)\)/g;
// An item's action names, once each: what a put-off entry records, so one it gains brings it back.
const verbsOf = (item) => [...new Set(item.actions.map(([a]) => a.split(' ')[0]))];

// A batch held on a usage limit is one row, named by this in place of a ticket: its paused workers
// and held tickets are none of them stopped, so none is an item of its own. It lifts by itself, so
// collect shows it as a note (`usage`), never an item; done hides it until a new hold starts.
const USAGE_ITEM = 'usage-limit';
const usageRow = (r) => (usageHoldOf(r) ? { t: { key: USAGE_ITEM }, usage: true } : null);
// A supervised batch whose base is behind while §3 batch-base-push is `ask` (pass.mjs base_push_ask)
// is one item, named by this, until its approval is on the queue: the supervisor passes
// `approved.base_push` to every later pass of the batch.
const BASE_PUSH_ITEM = 'base-push';
const basePushRow = (r) => (r.q?.base_push_ask && r.q.approved?.base_push !== true ? { t: { key: BASE_PUSH_ITEM }, basePush: true } : null);
// A batch whose repo is pinned to a subscription set off (pass.mjs subscription_off) is one item, named
// by this: no new work of the repo starts until the person moves the pin or sets the subscription unused.
const SUB_OFF_ITEM = 'subscription-off';
const subOffRow = (r) => (r.q?.subscription_off?.email ? { t: { key: SUB_OFF_ITEM }, subOff: true } : null);
// A batch whose base sync failed while that holds every spawn (pass/batch-base.mjs base_sync_stuck) is
// one item, named by this: every ticket ready to spawn waits on it, so it is listed first.
const BASE_SYNC_ITEM = 'base-sync';
const baseSyncRow = (r) => (r.q?.base_sync_stuck?.base ? { t: { key: BASE_SYNC_ITEM }, baseSync: true } : null);
// A batch whose base conflict fix worker could not be started in START_TRIES_MAX tries (base-fix.mjs
// notStarted, base_fix.start) is one item, named by this: the conflict is the person's to resolve.
const BASE_FIX_START_ITEM = 'base-fix-start';
const baseFixStartRow = (r) => ((r.q?.base_fix?.start?.failed ?? 0) >= START_TRIES_MAX ? { t: { key: BASE_FIX_START_ITEM }, baseFixStart: true } : null);
// A batch whose green PRs wait for the person's one tap to merge (the merge driver's merge_tap, under
// the merge class's tap: standing.mjs) is one item, named by this, with one action: approve, which
// pins each PR's head as the item shows it and the target (queue.mjs approve-batch). Its key carries a
// digest of what it shows, so an answer naming the key read before a head moved or a PR joined finds
// no item, and nothing is approved unseen.
const APPROVE_BATCH_ITEM = 'approve-batch';
const tapPin = (q) => { const w = tapDue(q); return w.length ? shownOf(q.merge_tap.target, w) : null; };
const approveBatchRow = (r) => {
  const shown = tapPin(r.q);
  return shown ? { t: { key: `${APPROVE_BATCH_ITEM}:${createHash('sha256').update(shown).digest('hex').slice(0, 8)}` }, approveBatch: true, shown } : null;
};
const batchRows = (r) => [baseSyncRow(r), baseFixStartRow(r), usageRow(r), basePushRow(r), approveBatchRow(r), subOffRow(r)].filter(Boolean);
// The base-sync, base-fix-start, base-push and subscription-off items desk-q counts, one per batch of a
// repo row (each keyed in its batch, `b`): unlike a usage hold none lifts by itself, so each needs the person.
const countedBatchRows = (r) => (r.batches ?? [r]).flatMap((b) => [baseSyncRow(b), baseFixStartRow(b), basePushRow(b), approveBatchRow(b), subOffRow(b)].filter(Boolean).map((x) => ({ ...x, b })));

// ---- repo-level items: one for the repo, not one per ticket ------------------------------------
// A §3 row the repo's config does not set reads as `no`, so every ticket whose worker needed it parks
// on it. The row is answered once (/desk-update asks each row the config lacks), so the tickets parked
// naming it are one item, `unset:<key>`, and its done requeues them all.
const UNSET = 'unset:';
function unsetRowOf(r, t, unsetIn) {
  const q = String(t.park?.question ?? '');
  return ROW_KEYS.find((k) => namesRow(q, k) && unsetIn(r.slug, k)) ?? null;
}
function unsetItem(g) {
  const keys = g.parked.map((p) => p.t.key);
  const n = keys.length;
  return { kind: 'config', repoLevel: true, parked: g.parked,
    need: `${n === 1 ? 'A ticket' : `${n} tickets`} (${andList(keys)}) parked because ${g.r.repo}'s desk config does not say whether workers may ${GRANT_WORDS[g.key] ?? 'take the step they need'}, so they can't. Answer it once with /desk-update in ${rootOf(g.r)}, then say done and ${n === 1 ? 'it goes' : 'each goes'} back to a worker`,
    actions: [['done', `once you have answered it, done sends ${n === 1 ? 'the ticket' : `all ${n} tickets`} parked on it back to a worker`], ['not-now']] };
}
// Parks refused on the same §3 row, one the config has but not at `yes` (config-gaps.mjs), are one item,
// `gap:<row>`, once two or more share it: one alone stays its own park, whose answer can approve its one
// write. Approve queues the proposed row for the next interactive /desk-setup permissions; done arms each
// park to clear once the row reads `yes`, so the next pass requeues them.
const GAP_MIN = 2;
// The row a park groups under, or null: a live outage, or a park on design links, is listed on its own,
// and done must find the same parks the list grouped.
const gapOf = (question, setting) => {
  const q = question ?? '';
  return PRODUCTION_BROKEN.test(q) || designParkUrls(q)?.length ? null : gapRow(q, setting);
};
function gapItem(g) {
  const keys = g.parked.map((p) => p.t.key);
  const n = keys.length;
  const proposed = proposedRow(g.row);
  let queued = false;
  try { queued = queuedRows(g.r.slug).some((x) => x.row === g.row); } catch { /* unreadable: approve queues it again */ }
  return { kind: 'config', gap: true, repoLevel: true, parked: g.parked, row: g.row, proposed,
    need: `${n} tickets (${andList(keys)}) parked on the same refused step: ${g.r.repo}'s desk config has §3 ${g.row} at "${g.setting}", so workers may not ${GRANT_WORDS[g.row] ?? 'take the step they need'}. Proposed row: ${proposed}. ${queued ? `It is queued for your next /desk-setup permissions in ${rootOf(g.r)}` : `Approve queues it for your next /desk-setup permissions in ${rootOf(g.r)}, which asks it first`}; once the row says yes, say done and the next pass sends all ${n} back to a worker`,
    actions: [...(queued ? [] : [['approve', 'queues the proposed row for your next interactive /desk-setup permissions; desk does not write your config itself']]),
      ['done', null, `once §3 ${g.row} says yes, done arms each park and the next pass reads your config again and sends all ${n} tickets back to a worker; while it does not, done arms nothing and they stay parked`], ['not-now']] };
}
function gapAnswer(i, verb, now, say) {
  const keys = i.parked.map((p) => p.t.key);
  if (verb === 'approve') {
    try { queueRow(i.r.slug, { row: i.row, line: i.proposed, tickets: keys, at: new Date(now).toISOString() }); } catch (e) { return say(false, `queueing it was refused (${one(e.message)}), so nothing was recorded.`); }
    return say(true, `queued ${i.proposed} for your next interactive /desk-setup permissions in ${rootOf(i.r)} (${queuedPath(i.r.slug)}); your config is unchanged until you run it. Once it is set, say done and the next pass sends ${andList(keys)} back to a worker.`);
  }
  const v = repoPermission(i.r.slug, i.row);
  if (v !== 'yes') return say(false, `§3 ${i.row} is still "${v}" in ${i.r.repo}'s config, so nothing was armed. Set it with /desk-setup permissions in ${rootOf(i.r)} first${i.actions.some(([a]) => a === 'approve') ? ' (approve queues the proposed row for it)' : ''}.`);
  const armed = [], refused = [];
  for (const p of i.parked) {
    const q = queueCmd(p.r, ['clears-when', p.t.key, `row ${i.row} yes`]);
    if (q.ok) armed.push(p.t.key); else refused.push(`${p.t.key} (${q.out})`);
  }
  return say(!refused.length, [...(armed.length ? [`§3 ${i.row} says yes: the next pass reads it again and requeues ${andList(armed)}`] : []),
    ...(refused.length ? [`arming the requeue was refused for ${andList(refused)}`] : [])].join('; ') + '.');
}
// A ticket admitted headless whose claude.ai artifact (a design, a spec page) no session has read parks
// on it (batch-state designPark): only a session that can answer the platform's prompt to read one made
// outside the organisation can. One session reads them all, so every such ticket of the repo is one
// item, `artifacts`, naming each artifact and its tickets; its done requeues each ticket whose
// artifacts all have a copy now. One on someone else's ticket is its assignee's, listed on its own.
const ARTIFACTS = 'artifacts';
// Its put-off is keyed on this wording, copies included, so a copy landing brings it back: every
// collect that keys or shows it reads the copies (list, record's not-now, the session-end queued list).
function artifactsItem(g) {
  // A ticket whose artifacts all have a copy now (saved, published or snapshotted since it parked) is
  // not listed as unread: done sends it back to a worker.
  const unread = g.parked.filter((p) => (p.unread ?? p.urls).length);
  const copied = g.parked.filter((p) => !(p.unread ?? p.urls).length).map((p) => p.t.key);
  const keys = unread.map((p) => p.t.key);
  const n = keys.length;
  if (!n) {
    const m = copied.length;
    return { kind: ARTIFACTS, repoLevel: true, parked: g.parked, queued: QUEUED_READ,
      need: `${m === 1 ? 'A ticket' : `${m} tickets`} (${andList(copied)}) parked on a claude.ai artifact that now has a copy (saved, published or snapshotted): say done and ${m === 1 ? 'it goes' : 'each goes'} back to a worker`,
      actions: [['done', 'done checks each ticket\'s artifacts again and sends each one whose artifacts all have a copy back to a worker; one still lacking a copy stays parked'], ['not-now']] };
  }
  const urls = [...new Set(unread.flatMap((p) => p.unread ?? p.urls))];
  const each = urls.map((u) => `${u} (${andList(unread.filter((p) => (p.unread ?? p.urls).includes(u)).map((p) => p.t.key))})`);
  const also = copied.length ? `. ${andList(copied)} ${copied.length === 1 ? 'has' : 'have'} a copy of each artifact now, and done sends ${copied.length === 1 ? 'it' : 'them'} back too` : '';
  return { kind: ARTIFACTS, repoLevel: true, parked: g.parked, queued: QUEUED_READ,
    need: `${n === 1 ? 'A ticket' : `${n} tickets`} (${andList(keys)}) ${n === 1 ? 'links' : 'link'} ${urls.length === 1 ? 'a claude.ai artifact' : `${urls.length} claude.ai artifacts`} no session has read, so no worker can: ${each.join('; ')}. Read ${urls.length === 1 ? 'it' : 'them all'} in one interactive session in ${rootOf(g.r)} with /desk-admit ${keys.join(' ')}, which saves each (you answer once whether Claude may read one made outside your organisation), then say done and ${n === 1 ? 'it goes' : 'each goes'} back to a worker${also}`,
    actions: [['done', `once ${urls.length === 1 ? 'it is' : 'they are'} saved, done sends each ticket whose artifacts all have a copy back to a worker`], ['not-now']] };
}
// Done on the artifacts item: each ticket whose every artifact has a copy, a snapshot or one saved on
// its base, is requeued in its own batch (or named for the live session that runs it); the rest stay,
// naming what is still unread.
function artifactsDone(i, say) {
  const ready = [], unread = [];
  for (const p of i.parked) {
    const missing = uncopied(p.r, p.urls, savedOnBase(p.r));
    if (missing.length) unread.push(`${p.t.key} (${missing.join(', ')})`); else ready.push(p);
  }
  const { refused, parts, first } = requeueParked(ready);
  if (unread.length) parts.push(`still no copy of ${andList(unread)}, so ${unread.length === 1 ? 'it stays' : 'they stay'} parked: run /desk-admit for ${unread.length === 1 ? 'it' : 'them'} in a session`);
  return say(!refused.length && !unread.length, `${parts.join('; ')}.`,
    first ? { to: first[0], text: `${andList(first[1])} parked on a claude.ai artifact that now has a copy: requeue ${themOf(first[1])} (node ~/.claude/desk/bin/queue.mjs requeue <TICKET>).` } : null);
}
// Sends each parked ticket back to a worker: requeued in its own batch, or named for the live session
// that runs it. `parts` is the answer's line, a clause each; `first` the first session to message.
const themOf = (ks) => (ks.length === 1 ? 'it' : 'them');
function requeueParked(parked) {
  const requeued = [], refused = [], bySession = new Map();
  for (const p of parked) {
    const w = runner(p.r);
    if (w.by === 'session') { const s = w.name ?? '(no batch name recorded)'; bySession.set(s, [...(bySession.get(s) ?? []), p.t.key]); continue; }
    const q = queueCmd(p.r, ['requeue', p.t.key]);
    if (q.ok) requeued.push(p.t.key); else refused.push(`${p.t.key} (${q.out})`);
  }
  const parts = [...(requeued.length ? [`requeued ${andList(requeued)}; the next pass can spawn ${themOf(requeued)}`] : []),
    ...(refused.length ? [`the requeue was refused for ${andList(refused)}`] : []),
    ...[...bySession].map(([s, ks]) => `a live session (${s}) runs ${andList(ks)}: message it to requeue ${themOf(ks)}`)];
  const [first] = bySession;
  return { refused, parts, first };
}
// A committed copy of a desk template (the pre-push hook, the desk gate) the template has moved on
// from, as the supervisor's last template check found it (repo-templates.mjs): one item for the repo.
const TEMPLATES = 'templates';
function templatesItem(r, rec) {
  const behind = (rec?.files ?? []).filter((f) => f.status === 'BEHIND');
  if (!behind.length) return null;
  const paths = behind.map((f) => f.path);
  return { kind: 'templates', repoLevel: true,
    need: `${r.repo}'s committed ${andList(paths)} ${paths.length === 1 ? 'is' : 'are'} behind desk's template, which changed since ${paths.length === 1 ? 'its copy was' : 'the copies were'} made. Run /desk-update in ${rootOf(r)}: it shows what changed and opens one PR, off ${String(rec.ref ?? 'the default branch').replace(/^origin\//, '')}, that applies the template's changes and keeps this repo's own edits. Merge it, ${pinnedMerge('<n>', ghRepoOf(r))}, then say done`,
    actions: [['done', 'once that PR has merged, done checks the copies again and the item leaves the list'], ['not-now']],
    since: finite(Math.min(...behind.map((f) => timeOf(f.since) ?? timeOf(rec.at) ?? Infinity))) };
}
const standingOf = (repos, r) => repos.find((x) => x.slug === r.slug && x.batch == null) ?? r;

// ---- the person's steps: one item for each, not one per ticket waiting on it ---------------------
// A blocker in no batch that is a step only the person takes holds the merge of every ticket admitted
// behind it (merge_after), or, held in full (held_outside, read as the person's step by desk-q's
// personStepOf), its build. The step is one item, `step:<KEY>`, for the repo however many of its
// batches have a ticket waiting on it, naming every ticket waiting to start and every PR and ticket
// waiting to merge in each; the pass lifts the hold once Jira has the step Done, so done records
// nothing. `batches` are one repo's; each item is shown in `r`, the standing batch where it is one of
// them, else the first by name with a ticket waiting, and is put off in `dir`, always the standing
// batch's state folder, so desk-q's count over any of the repo's batches and this list read one register.
const STEP = 'step:';
// The steps in no batch of `q` that hold held ticket `t`'s build, or a triage park's, by `stepOf`
// (personStepOf). Only those still in its held_by: a person's release leaves held_outside behind (queue.mjs).
const startSteps = (q, t, stepOf) => (holdsKept(t) ? keysOf(t.held_outside).filter((k) => blockersOf(t).includes(k) && !q?.tickets?.[k] && stepOf?.(t.key, k)) : []);
// A needs row whose hold needs nothing but such a step: the step's item lists it, so it is not one of its own.
const stepHeld = (b, x) => !heldAsks(x.t) && holdShown(b.q, x.t, b.ctx)?.step != null;
// Every ticket in any of the repo's batches waiting on the step, read from the queues on disk, so a
// step is put off under the same inputs whichever of the repo's batches a caller passed. `at(dir)` is
// the listing's object for state folder `dir`, which triageOf reads each record through once.
const waitingOn = (slug, key, at) => listBatches(slug)
  .flatMap((b) => {
    let q;
    try { q = readQueueSeen(b.queue); } catch { return []; /* no queue there */ }
    const stepOf = personStepOf(at(b.state), slug);
    return Object.values(q.tickets ?? {}).filter((t) => keysOf(t.merge_after).includes(key) || startSteps(q, t, stepOf).includes(key));
  })
  .filter((t) => !t.merged_at && t.state !== 'failed').map((t) => t.key).sort();
function stepItems(batches) {
  const waits = new Map();
  const add = (k, w) => waits.set(k, [...(waits.get(k) ?? []), w]);
  // Each merge_after key by what holds it (batches.mjs mergeAfterKinds): one a worker builds in one of
  // the repo's batches orders the merge, and a triage merge gate is another ticket's code, so neither is
  // an item; the person's step is one, and a ticket in no batch nothing builds is one offered as admit.
  let keys;
  const kinds = (b, t) => mergeAfterKinds(t, { keys: (keys ??= repoBatchKeys(batches[0]?.slug, batches.map((x) => x.q))),
    rec: triageOf(b, t.key), stepLabels: personStepLabels(b.slug), inputLabels: personInputLabels(b.slug) });
  for (const b of batches) {
    for (const t of Object.values(b.q?.tickets ?? {})) {
      if (t.merged_at || t.state === 'failed') continue;
      const starts = startSteps(b.q, t, b.ctx?.stepOf);
      for (const k of starts) add(k, { b, t, start: true });
      if (!keysOf(t.merge_after).length) continue;
      const m = kinds(b, t);
      for (const k of m.steps) if (!starts.includes(k)) add(k, { b, t, step: true });
      for (const k of m.admit) if (!starts.includes(k)) add(k, { b, t, step: false });
    }
  }
  const standing = batches.find((b) => b.batch == null);
  // A batch this listing loaded reads its triage records through its own object, and one it did not
  // through one made here once, so every step item shares the reads.
  const byDir = new Map(batches.map((b) => [b.stateDir, b]));
  const at = (dir) => byDir.get(dir) ?? byDir.set(dir, { stateDir: dir }).get(dir);
  return [...waits].map(([key, ws]) => {
    const r = standing ?? ws.map((w) => w.b).sort((a, c) => String(a.batch).localeCompare(String(c.batch)))[0];
    return { r, dir: standingDir(r), in: new Set(ws.map((w) => w.b)), t: { key: `${STEP}${key}` }, item: { ...stepItem(key, ws), waiting: waitingOn(r.slug, key, at) },
      // Ranked by every ticket waiting on it; its line names the waiting ones, so it adds the count only
      // where more are held behind them.
      behind: heldBehindAll(ws.map(({ b, t }) => [b, t.key]), true), said: heldBehindAll(ws.map(({ b, t }) => [b, t.key])) > 0 };
  });
}
function stepItem(key, ws) {
  const summary = ws.map(({ b, t }) => (triageOf(b, t.key)?.blockers ?? []).find((x) => x?.key === key)?.summary).find(Boolean);
  const what = ({ t }) => (t.state === 'done' && t.result?.pr != null ? `PR #${t.result.pr} (${t.key})` : `${t.key} (${t.state === 'running' ? 'being built' : t.state === 'done' ? 'no PR' : 'not built yet'})`);
  const starts = ws.filter((w) => w.start).map(({ t }) => t.key), mw = ws.filter((w) => !w.start);
  const n = mw.length, merges = mw.filter(({ b }) => b.ctx?.merges || b.ctx?.batchMerges).length;
  const pinned = `, each ${pinnedMerge('<n>', ghRepoOf(ws[0].b))}`;
  const merger = merges === n ? 'desk merges them in order' : `${merges ? 'desk merges those in batches it merges, and you merge the rest' : 'you merge them'}${pinned}`;
  // `m` tickets wait to `verb` on it; after the first clause, one is "one", not "one ticket".
  const waits = (m, verb, first) => `${m === 1 ? (first ? 'one ticket waits' : 'one waits') : `${m} tickets wait`} to ${verb} on it`;
  const said = [starts.length && `${waits(starts.length, 'start', true)}: ${andList(starts)}`,
    n && `${waits(n, 'merge', !starts.length)}: ${andList(mw.map(what))}`].filter(Boolean).join(', and ');
  const after = [starts.length && `${andList(starts)} can start`, n && merger].filter(Boolean).join(', and ');
  // A key no wait reads as the person's step is a ticket in no batch, which nothing builds: admit it.
  const o = SO.stepOwner(ws[0].b.slug, ws.map((w) => [w.b, w.t]), key, triageOf), theirs = !!o?.name;
  if (!ws.some((w) => w.start || w.step)) {
    const root = rootOf(ws[0].b);
    return SO.handItem({ kind: 'step', step: key, admit: true,
      need: `${key}${summary ? ` ("${one(summary)}")` : ''} is in no batch, so ${theirs ? 'desk does not build it' : 'nothing builds it'}, and ${said}. ${theirs ? `Once ${o.name} has it Done in Jira,` : `Admit it with /desk-admit ${key} in ${root}; once it is built and Done,`} the next pass lifts the hold, and ${merger}`,
      actions: [['admit', `nothing is recorded: run /desk-admit ${key} in ${root}, which queues it for a worker`], ['not-now']],
      since: finite(Math.min(...ws.map(({ t }) => timeOf(t.added_at) ?? Infinity))) }, o);
  }
  return SO.handItem({ kind: 'step', step: key,
    need: `${key}${summary ? ` ("${one(summary)}")` : ''} is a step only ${theirs ? o.name : 'you'} can take, and ${said}. ${theirs ? `Once they do it and move ${key} to Done in Jira,` : `Do it and move ${key} to Done in Jira;`} the next pass that reads it lifts the hold, and ${after}`,
    actions: [['done', `once ${key} is Done in Jira, the next pass that reads it lifts the hold`], ['not-now']],
    since: finite(Math.min(...ws.map(({ t }) => timeOf(t.added_at) ?? Infinity))) }, o);
}

// ---- a blocker that finished with no PR: one item for it, not one per ticket held behind it -------
// A done ticket of the batch with no PR and no merge recorded lands nothing, so the tickets held behind
// it wait until the person lets them start without it. Each such blocker is one item, `nopr:<KEY>`,
// naming every held ticket whose hold still names it; start lifts that blocker alone from each, so one
// held behind another blocker too stays held behind that one, and one held behind it alone is released
// as start releases any hold.
const NOPR = 'nopr:';
// A needs row whose hold is spoken for by such a blocker (holdOf's `finished`): its item lists the row.
const noPrHeld = (b, x) => !heldAsks(x.t) && holdShown(b.q, x.t, b.ctx)?.finished != null;
// The held tickets of `q` behind each blocker that finished with no PR, by blocker.
function noPrWaits(q) {
  const by = new Map();
  for (const t of Object.values(q?.tickets ?? {})) {
    if (!isHeld(t)) continue;
    for (const k of unmergedBlockers(q, t)) {
      const bt = q.tickets?.[k];
      if (bt?.state === 'done' && bt.result?.pr == null) by.set(k, [...(by.get(k) ?? []), t]);
    }
  }
  return by;
}
function noPrItems(r) {
  return [...noPrWaits(r.q)].map(([b, ts]) => ({ r, t: { key: `${NOPR}${b}` }, item: noPrItem(r, b, ts),
    behind: heldBehindAll(ts.map((t) => [r, t.key]), true), said: heldBehindAll(ts.map((t) => [r, t.key])) > 0 }));
}
function noPrItem(r, b, ts) {
  const waiting = ts.map((t) => t.key).sort();
  const summary = ts.map((t) => (triageOf(r, t.key)?.blockers ?? []).find((x) => x?.key === b)?.summary).find(Boolean);
  const single = ts.length === 1;
  const free = ts.filter((t) => freeFrom(t, b, r.q).release).map((t) => t.key).sort(), kept = ts.filter((t) => !freeFrom(t, b, r.q).release);
  const after = [free.length && `${andList(free)} can start`, ...kept.map((t) => freedWords(t, b, r.q))].filter(Boolean).join(', and ');
  return { kind: 'held', ticket: b, finished: b, waiting,
    need: `${b}${summary ? ` ("${one(summary)}")` : ''} finished with no PR, so nothing of it lands, and ${single ? 'one ticket is' : `${ts.length} tickets are`} held behind it: ${andList(waiting)}. Start lifts the hold on ${b} alone, and ${after}`,
    actions: [['start', `lifts the hold on ${b} from ${single ? waiting[0] : `all ${ts.length}`} and keeps every other hold`], ['not-now']],
    since: finite(Math.min(...ts.map((t) => timeOf(t.park?.since ?? t.added_at) ?? Infinity))) };
}
// Start: `b` lifted from every ticket still held behind it, each as freeCommand frees one.
function startNoPr(i, say) {
  const b = i.finished, q = i.r.q;
  const ts = i.waiting.map((k) => q?.tickets?.[k]).filter((x) => x && blockersOf(x).includes(b));
  if (!ts.length) return say(false, `no ticket is held behind ${b} any more, so nothing was changed.`);
  const done = [], words = [];
  for (const x of ts) {
    const m = liftOne(i.r, x, b);
    if (!m.ok) return say(false, `${done.length ? `hold on ${b} lifted from ${andList(done)}, but ` : ''}lifting it from ${x.key} was refused: ${m.out}`);
    done.push(x.key); words.push(m.words);
  }
  return say(true, `hold on ${b} lifted from ${andList(done)}: ${words.join('; ')}.`);
}

// ---- plan-first work no session has claimed ---------------------------------------------------------
// A lane C ticket parked at triage reaches the person only once it has waited unclaimed past config §3b
// "Plan-first wait before needs-you (hours)" (desk-q's shownState). Those of one batch, one or more, are
// one item, `plan-first`, naming the count and recommending the first be started in the batch's session,
// which claims it. Not-now puts it off until the tickets it names change, unless HOLDS_BACK or more held
// tickets wait behind them, as for any park (judged): then it is still listed, saying so. One assigned to
// someone else is no part of it: it is listed as any other park of theirs is, for information.
const PLAN_FIRST = 'plan-first';
const planFirstHeld = (r, x) => !x.pr && planFirst(x.t) && !theirTicket(r, x.t);
function planFirstItems(r) {
  const ts = needsRows(r).filter((x) => planFirstHeld(r, x)).map((x) => x.t);
  if (!ts.length) return [];
  const keys = ts.map((t) => t.key), first = keys[0];
  const w = runner(r);
  const where = w.by === 'session' ? `the batch's session${w.name ? ` (${w.name})` : ''}` : `an interactive session in ${repoConfigValue(r.slug, 'repo-root') ?? r.name}`;
  const hours = (r.ctx?.planFirstMs ?? 0) / 3600e3;
  return [{ r, t: { key: PLAN_FIRST }, dir: r.stateDir, behind: heldBehindAll(keys.map((k) => [r, k])), item: { kind: PLAN_FIRST, planFirst: keys, ticket: first,
    need: `${planFirstWaits(keys)}: ${andList(keys)}. No session has claimed ${keys.length === 1 ? 'it' : 'them'} for more than ${hours}h`,
    actions: [['open', `start /desk-ticket ${first} in ${where}; it claims ${first}${keys.length > 1 ? ', and the others wait for that session or another' : ''}`], ['not-now']],
    since: finite(Math.min(...ts.map((t) => timeOf(t.park?.since) ?? Infinity))) } }];
}

// ---- follow-on steps: what a ticket left for after its PR merges (pass.mjs follow_on) -------------
// Once the PR has merged, its steps are one item, `follow:<KEY>`, each with the §3 row it names and
// that row's value. A step that only reads CI, desk's logs or desk's state is a follow-step checker's
// (follow-steps.mjs), which the pass starts: it is held off the list while one runs or is still to,
// gone once one passed it, and listed with what it found once one failed it. So is one marked as needing a
// desk session (follow-session.mjs), where one may run here, and one naming a live read config has for it
// (follow-reads.mjs), listed too once 14 days have not shown what it waits for. Every other step is the
// person's. Done records them settled (follow_on_done) and the item leaves the list.
const FOLLOW = 'follow:';
export { outAt };
// Whether a step's gate (after: merge, main or production) holds once outAt does: { held, note }, `note`
// saying why a gate was taken as held without being checked. A production gate read as held adds
// `on: 'production'`, and `at` where a commit of production's own took it in: that commit's date. A gate is git reachability in the repo
// root, from its remote refs as the last fetch left them: list's refresh and the pass fetch origin while
// a gated step waits. The commit judged is the one that put the PR's code on the default branch: its merge commit
// (pr_status.merge_commit), or for a batch child that a squash or rebase promotion left off it, the
// merge commit of the promotion PR that took it there (batch-state promotionPr, merge_commit), else the default
// branch's commit found by that PR's number. A batch
// child's main gate is its promotion's merge, which outAt has already seen. A commit not read yet (no
// merge commit recorded, or one not fetched) waits, as list's refresh and the pass fetch and record it;
// only what no fetch brings (a ref the repo root does not have, a promotion desk has no record of) lists
// the step saying it was not checked.
const gitRootOf = (r) => repoDirs(r.slug).root;
// The workflow files in the repo's checkout (workflow-yaml.mjs localWorkflows); [] where it has none.
export const repoWorkflows = (r) => { try { return localWorkflows(gitRootOf(r)); } catch { return []; } };
const SHA40 = /^[0-9a-f]{40}$/;
// `reads` is collect's (READS); its git reads the refs, READS.git where it has none.
function gateHeld(r, t, s, reads = null) {
  const after = s.after ?? 'merge';
  if (after === 'merge') return { held: true, note: null };
  const root = gitRootOf(r);
  if (!root) return { held: true, note: 'its gate could not be checked: config §2 "Primary repo root" is unset' };
  const read = reads?.git ?? READS.git, git = (args) => read(root, args);
  // What git answers that cannot change is kept (follow-git.mjs), from desk's own reader only.
  const { commit, within } = followGit(r.stateDir, git, { keep: read === READS.git });
  const pr = `PR #${t.result?.pr ?? '?'}`;
  const unread = (ref) => ({ held: true, note: `${ref} could not be read in ${root}, so whether it has ${pr}'s merge was not checked` });
  const wait = { held: false, note: null };
  const def = defaultOf(r);
  const main = commit(`origin/${def}`);
  if (!main) return unread(`origin/${def}`);
  const promoted = !!t.promoted_at || viaBase(r.q, t);
  const own = t.pr_status?.merge_commit ? commit(t.pr_status.merge_commit) : null;
  let landed = own && within(own, main) ? own : null;
  if (after === 'main') return promoted || landed ? { held: true, note: null } : wait;
  const ref = promotionRef(repoConfigValue(r.slug, 'promotion-ref'));
  if (ref.why) return promoted || landed ? { held: true, note: `production could not be checked: ${ref.why}` } : wait;
  if (!landed && promoted) {
    // A squash or rebase promotion: the promotion PR's merge commit as the pass, the merge driver or list's
    // refresh recorded it (promotionPr), which a rebase merge needs, as it writes no subject naming the PR.
    // Until one is recorded, the default branch's commit by its number in the subject GitHub writes for a
    // merge or squash ("Merge pull request #N from …", or "<title> (#N)"). Neither found yet waits, as an
    // unread merge commit does: list's refresh reads the promotion PR for it.
    const p = promotionPr(r.q, t);
    if (!p) return { held: true, note: `production could not be checked: desk keeps no record of the promotion PR that took ${pr} to the default branch` };
    if (SHA40.test(String(p.merge_commit ?? ''))) landed = commit(p.merge_commit);
    else {
      const n = String(p.pr);
      const hit = String(git(['log', '--first-parent', '-n', '2000', '--format=%H%x09%s', main]) ?? '').split('\n')
        .find((l) => { const sub = l.split('\t')[1] ?? ''; return landedPr(sub) === Number(n); });
      landed = hit ? hit.split('\t')[0] : null;
    }
  }
  if (!landed) return wait;
  const prod = commit(ref.ref);
  if (!prod) return unread(`production (\`${ref.ref}\`)`);
  if (!within(landed, prod)) return wait;
  // Production has had it since the oldest commit on its first-parent line that holds `landed`. Where that
  // is `landed` itself, production was fast-forwarded to it, and git keeps no date for that: none is given.
  const lines = (x) => String(x ?? '').split('\n').filter(Boolean);
  const line = new Set(lines(git(['rev-list', '--first-parent', '-n', '2000', prod])));
  const entry = line.has(landed) ? null : lines(git(['rev-list', '--ancestry-path', `${landed}..${prod}`])).reverse().find((c) => line.has(c));
  const at = entry ? Date.parse(git(['log', '-1', '--format=%cI', entry]) ?? '') : NaN;
  return { held: true, note: null, on: 'production', ...(Number.isFinite(at) ? { at } : {}) };
}
// The gate of step `s` of ticket `t` in queue `q` of repo `slug`, for the pass's follow-step
// checker (pass/follow-steps.mjs), which runs a step only once needs-you would list it.
export const followGate = (slug, q, t, s) => gateHeld({ slug, q }, t, s);
// A ticket's steps split by their gates: `ready` listed now (each with its note, `checked` where it is a
// checker's to run, and `failed`, the checker's record, where one failed it), `waiting` not yet, and `later`
// ({ s, due, on }) one its delay (follow-steps.mjs followDelayMs) or condition (follow-waits.mjs) holds back. A step
// a checker passed is none, nor a runnable one not yet passed or failed while its checker or its report runs
// (followRunning) or, until it has waited too long for one (stepWaited), is still to.
function followSplit(r, t, now = Date.now(), reads = null) {
  const ready = [], waiting = [], later = [];
  const labels = personStepLabels(r.slug);
  const out = timeOf(outAt(r.q, t)) ?? now;
  const running = followRunning(t, now);
  const sessions = t.follow_on.some((s) => s.session) && sessionsOn(repoPermission(r.slug, 'autopilot-workers'));
  const row = readsRow(r.slug, t.follow_on);
  for (const s of t.follow_on) {
    // An upload step for a PR the ticket has since moved off never falls due (harvest.mjs staleUpload).
    if (staleUpload(s, t.result?.pr)) continue;
    const c = checkOf(t, s);
    if (c?.result === 'pass') continue;
    // A source found broken is listed at once, waiting on its fix, whether or not a checker runs it again.
    const found = settled(c) || broken(c), hold = found ? null : FW.followHold(t, s, out, now), due = followDue(s, out, now);
    if (!found && (!due || hold?.waiting)) { later.push({ s, due: due ? null : followDueAt(s, out), on: hold?.on }); continue; }
    const kind = followKind(s, labels, { sessions, reads: row });
    const g = gateHeld(r, t, s, reads);
    if (!g.held) { waiting.push(s); continue; }
    const waited = stepWaited(t, s, out, now, kind, g, r.live);
    // A step a checker ran stays its own, whatever the labels read now.
    const checked = found || (!hold && DESKS.includes(kind));
    const runnable = checked && !found;
    if (runnable && (running || !waited)) continue;
    const open = kind === 'read' && c?.result === 'pending' ? readNote(c) : `no ${kind === 'session' ? 'desk session' : 'follow-step checker'} has passed or failed it yet`;
    const note = [g.note, hold?.note, !found && readFault(s, row), runnable && open].filter(Boolean).join('; ') || null;
    ready.push({ s, note, on: g.on, at: g.at, checked, fix: FW.fixOf(t, s), ...(found ? { failed: c } : {}) });
  }
  return { ready, waiting, later };
}
const waitingSteps = (b, now, reads) => followsOf(b).flatMap((t) => (({ waiting, later }) => [...later, ...waiting.map((s) => ({ s, on: `${GATE_WORDS[s.after]} its merge` }))].map((x) => FW.waitingRow(b.word, t, x)))(followSplit(b, t, now, reads))); // batch b's held-back steps
// A merged PR whose kept status names criteria its review left for after the merge, which the pass has
// not made follow-on steps yet (pass.mjs post_merge_read), is held off the list until it has: its item
// would gain them after the person saw it, and done would take them as run unseen.
const followsOf = (r) => Object.values(r.q?.tickets ?? {}).filter((t) => followOnPending(t) && outAt(r.q, t) && !postMergeOwed(t));
const GATES = ['merge', 'main', 'production'];
const gateOf = (s) => s?.after ?? 'merge';
const gatedFollow = (t) => t.follow_on.some((s) => gateOf(s) !== 'merge');
// A ticket's ready steps are one item per gate: `follow:<KEY>` for the merge's, `follow:<KEY>:<gate>` for
// the others. Steps sharing a gate open together, so done records only the steps its item showed, and a
// gate that opens after the list was read is a new item rather than one taken as run unseen. A checker's
// step is an item of its own, `…:checked:<id>` (stepId), listed as soon as it failed or went unrun: its
// result comes in on its own time, and would otherwise join an item the person was already shown. So, for
// the same reason, is a person's step that waits a set time after the merge or on a condition, `…:later:<id>`.
const stepId = (s) => createHash('sha1').update(String(s.step)).digest('hex').slice(0, 6);
// And so is one needing credentials §4 says the person lacks, `…:access:<id>`, as it is another person's.
function followItems(r, reads = null, register = readRegister(r.stateDir)) {
  const items = followsOf(r).flatMap((t) => {
    const ownItem = (x) => (x.checked ? 'checked' : followDelayMs(x.s) > 0 || FW.waitCond(t, x.s) ? 'later' : SO.needsAccess(r.slug, x.s.step, x.s) ? 'access' : null);
    const { ready, waiting } = followSplit(r, t, Date.now(), reads);
    const groups = GATES.flatMap((g) => {
      const here = ready.filter((x) => gateOf(x.s) === g);
      return [{ g, ready: here.filter((x) => !ownItem(x)) }, ...here.filter(ownItem).map((x) => ({ g, id: `${ownItem(x)}:${stepId(x.s)}`, ready: [x] }))];
    }).filter((x) => x.ready.length);
    return groups.map(({ g, id, ready: shown }, i) => ownedFollow(t, shown, withLapsed({
      r, t: { key: `${FOLLOW}${t.key}${g === 'merge' ? '' : `:${g}`}${id ? `:${id}` : ''}` },
      item: followItem(r, t, { gate: g, ready: shown, waiting: i === 0 ? waiting : [] }),
    }, register)));
  });
  saveFollowGit();
  return items;
}
// Follow item `f` of ticket t handed to whoever takes its steps; one a session can do is no assignee's (forSession).
const ownedFollow = (t, ready, f) => ({ ...f, item: SO.handItem(f.item, SO.ownerOfStep(f.r.slug, { key: t.key, assignee: forSession(f.item) ? null : triageOf(f.r, t.key)?.assignee, text: ready.map((x) => x.s.step).join('\n'), opts: ready.length === 1 ? ready[0].s : {} })) });
const GATE_WORDS = { main: 'the default branch has', production: 'production runs' };
// These live in needs-you-holds.mjs and needs-you-shared.mjs, and are still exported from here for their callers.
export { followCheckText, forSession, heldPast, holdingOf, liveClaim, parkClaim, pushClaim };
// The batch's listed follow items (neither put off nor dropped), each with `item.claim` where a session
// has a live claim on it: desk-q's and the check-in digest's "Checks after merge". Those put off go in
// `off`, where one is given.   -> [{ r, t, item }]
export function followChecks(r, register = readRegister(r.stateDir), now = Date.now(), off = null) {
  if (!r?.q) return [];
  return followItems(r, null, register).flatMap((f) => {
    const st = lookupItem(register, putOffKey(f.r, f.t, f.item)).status;
    if (st === 'put_off') off?.push(f);
    if (st === 'put_off' || st === 'dismissed') return [];
    const claim = liveClaim(f.r, f.t.key, register, now);
    return [claim ? { ...f, item: { ...f.item, claim } } : f];
  });
}
// A step whose evidence source a checker found broken (follow-steps.mjs broken): not unchecked, but
// waiting on that source's fix, so the item names the broken step, what it printed, and the open issue
// tracking it, or drafts one to file where none does. A checker runs it again every
// FOLLOW_BROKEN_RETRY_MS, and it passes, leaving the list, once the source works.
const brokenWords = (r, c) => {
  const src = one(c.source), what = one(c.found).replace(/\.$/, '');
  const fix = c.issue ? `It waits on #${c.issue}, which tracks that`
    : `No open issue tracks that: file one, "${src} produces nothing to judge on ${defaultOf(r)}", quoting "${what}" and the run (${one(c.evidence)}), and it waits on that`;
  return ` A follow-step checker found its evidence source broken, so it could not be checked: ${src} ran and produced nothing to judge (${what}; evidence: ${one(c.evidence)}). ${fix}; a follow-step checker runs it again every ${FOLLOW_BROKEN_RETRY_MS / 3600000} hours, and it leaves this list once the source works.`;
};
// "<KEY> is on <where> since <date>.", then any gate left unchecked, then one "Check: <step>." per step,
// a step's §3 row and its value named only where it has one.
function followItem(r, t, { gate, ready, waiting }) {
  const rowSaid = (row) => {
    if (!row) return '';
    let v;
    try { v = repoPermission(r.slug, row); } catch { v = 'unread'; }
    return ` (§3 ${row} is "${v}")`;
  };
  // A step's own closing period gives way to the line's; any other last character (a command's `.`) is kept.
  const stop = (x) => `${x}${x.endsWith('.') ? '' : '.'}`;
  // A step made from a review's criterion names the criterion and the PR that left it.
  const criterion = (s) => {
    const pr = s.pr ?? t.result?.pr;
    return s.gap ? `${one(s.gap)}${pr != null ? ` of PR #${pr}` : ''}: ` : '';
  };
  const checks = ready.map(({ s, failed, fix }) => {
    const said = `${criterion(s)}${reviewStep(one(s.step)).trim().replace(/([^\s.])\.$/, '$1')}${rowSaid(s.row)}`;
    const by = failed?.session ? 'A desk session' : 'A follow-step checker';
    const ran = !failed ? '' : broken(failed) ? brokenWords(r, failed)
      : needsLive(failed) ? ` ${by} read it and changed nothing: checking it would touch ${one(failed.touches).replace(/\.$/, '')} (${one(failed.found).replace(/\.$/, '')}).`
      : failed.result === 'unchecked' ? ` ${by} could not check it, twice: ${one(failed.found).replace(/\.$/, '')} (tried: ${one(failed.tried ?? '').replace(/\.$/, '')}; evidence: ${one(failed.evidence)}).`
      : ` ${by} ran it and it failed: ${one(failed.found).replace(/\.$/, '')} (evidence: ${one(failed.evidence)}).`;
    return ` Check: ${stop(said)}${ran}${FW.fixWords(fix)}`;
  }).join('');
  const notes = [...new Set(ready.map((x) => x.note).filter(Boolean))].map((x) => ` ${capital(x)}.`).join('');
  const n = ready.length;
  const m = waiting.length;
  const later = m ? ` ${m === 1 ? 'Another step waits' : `${m} more steps wait`} until ${andList([...new Set(waiting.map((s) => GATE_WORDS[s.after]))])} its merge, and ${m === 1 ? 'is' : 'are'} listed then.` : '';
  // Production is named only where its ref was read; unchecked, its steps were judged by the default branch.
  const onProd = gate === 'production' && ready.every((x) => x.on === 'production');
  const at = onProd ? Math.min(...ready.map((x) => x.at ?? Infinity)) : timeOf(outAt(r.q, t));
  const day = Number.isFinite(at) ? ` since ${new Date(at).toISOString().slice(0, 10)}` : '';
  const where = onProd ? 'production' : defaultOf(r);
  const who = ready.some((x) => needsLive(x.failed)) ? 'person' : followWho(ready.map((x) => x.s), personStepLabels(r.slug));
  return { kind: 'follow', ticket: t.key, steps: ready.map((x) => x.s), who,
    need: `${t.key} is on ${where}${day}.${notes}${checks}${later} Then say done.`,
    actions: [['done', `once ${n === 1 ? 'it has' : 'each has'} run, or ${t.result?.pr != null ? `PR #${t.result.pr}'s` : "the PR's"} own checks already cover ${n === 1 ? 'it' : 'them'}; done takes ${t.follow_on.length > n ? 'these steps' : 'the item'} off ${who === 'agent' ? 'the list' : 'your list'}`], ['not-now']],
    since: timeOf(outAt(r.q, t)) };
}

// ---- a green promotion PR waiting on the person's approval (promotion-owner.mjs prodGateOf) ----------
// Under §3b "Promotion merge" yes, a batch's green promotion or epic PR the driver may not merge on the
// row alone (it goes elsewhere than the default branch, or §4 Main deploys production is not no) is one
// `pr` item, `promotion-approve:<n>@<head>`, from the moment the driver records the step. Its key names
// the head, so a push asks again rather than standing on an answer to an older commit. `approve <n>
// <head> <target>` records the head and target shown, and refuses once the PR has moved from them; done
// records nothing: the item goes once the driver merges it.
const PROMOTION_APPROVE = 'promotion-approve:';
function prodGateItems(r) {
  const g = prodGateOf(r.q);
  if (!g || promotionItems(r).length) return [];
  const base = r.q.base ?? 'the base', head = String(g.head ?? ''), target = g.target ?? defaultOf(r);
  const prod = String(repoConfigValue(r.slug, 'main-deploys-prod') ?? '').trim().toLowerCase().split(/\s+/)[0];
  const why = target !== defaultOf(r) ? `it goes into ${target}, not ${defaultOf(r)}` : `merging it into ${target} deploys production (§4 Main deploys production is ${prod || 'unset'})`;
  const was = g.voided ? `Your approval at ${String(g.voided.head).slice(0, 12)} into ${g.voided.target} is void: its head or target has moved since. ` : '';
  const cmd = `node ~/.claude/desk/bin/promotion-owner.mjs approve ${g.pr} ${head} ${target}${r.batch != null ? ` --batch ${r.batch}` : ''}`;
  return [{ r, t: { key: `${PROMOTION_APPROVE}${g.pr}@${head}` }, behind: 0,
    item: { kind: 'pr', promotionApprove: g.pr, head, target,
      need: `${was}promotion PR #${g.pr} (${base} into ${target}) is green at ${head.slice(0, 12)}, but ${why}, so the merge driver merges it only on your approval of that commit and target. Review it, then approve it by running \`${cmd}\` in ${repoDirs(r.slug).root ?? `${r.slug}'s checkout`}, or merge it yourself there (${mergeCommand(g.pr, ghRepoOf(r), { head, method: 'merge' })})`,
      actions: [['done', 'once it is merged, or approved and the merge driver merges it, this item goes; done records nothing'], ['not-now']],
      since: timeOf(g.since) } }];
}

// ---- the standing production promotion (promotion.mjs standingPromotion) ---------------------------
// With config §4 "Promotion: standing item" on, the standing batch lists one `promote:<slug>:<sha>@<target>`
// item while its pass found the default branch ahead of the Promotion ref and green: go records the person's
// go for the SHA and target the item shows and runs §4 Promotion command for exactly that SHA, here and now.
// The key names both, so a go on an item a later pass has moved on to another SHA or target finds nothing. A promotion
// refused (the SHA left the default branch or went red, or the command failed) is one
// `promote:<slug>:refused` item saying why, in place of the standing item for that SHA, until done.
const PROMOTE = 'promote:';
function standingPromotionItems(r) {
  if (r.batch != null || !r.stateDir || !standingOn(repoConfigValue(r.slug, STANDING_ROW))) return [];
  const s = readPromotionState(r.stateDir), st = s.standing, def = defaultOf(r), out = [];
  if (s.refused?.sha) {
    out.push({ r, t: { key: `${PROMOTE}${r.slug}:refused` }, item: { kind: 'promotion-refused', repoLevel: true, refused: s.refused,
      need: `promoting ${s.refused.sha.slice(0, 12)} to ${s.refused.target} was refused, so nothing was promoted: ${s.refused.why}. Say done once read; the standing item lists again while ${def} is ahead of it and green, for a new go`,
      actions: [['done', 'clears it, so the standing item can ask a go again for what is green then'], ['not-now']],
      since: timeOf(s.refused.at) } });
  }
  if (st?.sha && !promotedAlready(s, st) && s.refused?.sha !== st.sha) {
    out.push({ r, t: { key: `${PROMOTE}${r.slug}:${st.sha}@${st.target}` }, item: { kind: 'promote', repoLevel: true, standing: st,
      need: `${standingText(st, def)}. ${def} is green at that commit, and only that commit is promoted`,
      putOffNeed: `Promote ${st.sha} to ${st.target}`,
      actions: [['go', `records your go for ${st.sha.slice(0, 12)} to ${st.target} and runs §4 Promotion command for exactly that commit, in this session`], ['not-now']],
      since: timeOf(st.oldest_at) ?? timeOf(st.at) } });
  }
  return out;
}

// go on the standing item: recorded and promoted (promotion.mjs goPromote), as the item showed it.
function standingGo(i, say) {
  const st = i.standing, r = i.r;
  const inputs = { slug: r.slug, root: repoDirs(r.slug).root, ghRepo: ghRepoOf(r), def: defaultOf(r), ref: repoConfigValue(r.slug, 'promotion-ref') };
  if (!inputs.root) return say(false, 'nothing recorded: config §2 "Primary repo root" is unset, so there is nowhere to run §4 Promotion command.');
  const by = repoConfigValue(r.slug, 'name') || process.env.USER || 'person';
  const g = goPromote({ inputs, state: r.stateDir, sha: st.sha, target: st.target, cmd: repoConfigValue(r.slug, 'promotion-cmd'), by });
  return say(g.ok, g.line);
}

// ---- the base red under a batch's PRs (fix-tries.mjs againstBase, kept on each ticket as base_red) ---
// A check red on the base holds every PR it fails on without a fix try (BASE RED). One the batch's promotion
// PR has in hand (base-fix.mjs promotionHolds) is its check try's, or named in its own item, unless that try
// cannot start; no worker repairs any other. While any open PR holds on one, one item says so: the checks, the PRs held and the last merges
// desk made, which may be what turned it red. `baseState` (READS.baseState) reads each held check on the
// base as the item is listed, and one that passes there is left out, so no item says a green base is red;
// null, or a check it cannot read, goes by the record. done records nothing: it reads the base again and
// says why the item stays, and the pass releases each hold once its check passes there.
// A check the merge driver holds the base on (base-red.mjs) is the batch's, reported by the pass once and
// repaired by its own ticket, so it is not one of the person's items; a PR held on another check still is.
const BASE_RED = 'base-red:';
function baseRedItems(r, baseState = null) {
  // A PR's check the driver holds the base on, by its own name or as a called job (`base tests / tests`).
  const driver = driverHolds((r.stateDir ? liveBaseRed(r.stateDir)?.checks ?? [] : []).map((c) => c.name), () => workflowCallers(repoWorkflows(r)));
  const cannot = r.q?.promotion?.repair?.held, inHand = cannot ? [] : promotionHolds(r.q);
  const tickets = Object.values(r.q?.tickets ?? {});
  // `live` is each held ticket's checks still red on its PR (heldOnBase), the only ones the item names.
  const liveOf = (t) => heldOnBase(t).filter((name) => !driver(name) && !inHand.includes(name));
  let read = null;
  const states = new Map();
  // Whether `name` is still not passing on the base for held ticket `t`, noting what the base shows.
  const unpassed = (t, name) => {
    if (baseState) read ??= baseState(r, baseOf(r));
    const state = read?.(t.base_red.head, name) ?? null;
    if (state === 'pass') return false;
    if (states.get(name) !== 'fail') states.set(name, state);
    return true;
  };
  const recorded = tickets.map((t) => ({ t, live: liveOf(t) })).filter((x) => x.live.length);
  const held = recorded.map(({ t, live }) => ({ t, live: live.filter((name) => unpassed(t, name)) })).filter((x) => x.live.length);
  if (!held.length) return [];
  const base = r.q.base ?? 'the default branch';
  const checksOf = (xs) => [...new Set(xs.flatMap((x) => x.live))].sort();
  const checks = checksOf(held);
  const prOf = (t) => (t.result?.pr != null ? `#${t.result.pr} (${t.key})` : t.key);
  const merges = tickets.filter((t) => t.merged_at).sort((a, b) => Date.parse(b.merged_at) - Date.parse(a.merged_at)).slice(0, MERGES_SHOWN) // cut-ok: a list
    .map((t) => `${prOf(t)} on ${dayAndTime(t.merged_at)}`);
  const last = merges.length ? `. The last merges desk made: ${andList(merges)}` : '';
  const needOf = (xs) => `${base} is red on ${andList(checksOf(xs).map((c) => `"${c}"`))}, so ${andList(xs.map((x) => prOf(x.t)))} ${xs.length === 1 ? 'holds' : 'hold'} with no fix try and ${cannot ? `the worker due to repair ${base} cannot start, since ${cannot}` : `no worker repairs ${base}`}${last}. Fix it on ${base}, or revert the merge that turned it red, then say done`;
  // A put-off is keyed on what the record holds (putOffNeed), so the list, which reads the base, and
  // desk-q's count, which does not, find the same one.
  return [{ r, t: { key: `${BASE_RED}${r.q.base ?? 'default'}` }, behind: held.length,
    item: { kind: 'base-red', repoLevel: true, checks, need: needOf(held), putOffNeed: needOf(recorded),
      stays: checks.map((c) => (states.get(c) === 'fail' ? `"${c}" still fails on its latest run on ${base}` : `no passing run of "${c}" on ${base} could be read`)),
      actions: [['done', 'reads the base again now and says why this item stays; it goes once each check passes there'], ['not-now']],
      since: timeOf(held.map((x) => x.t.base_red.since).filter(Boolean).sort()[0]) } }];
}

// done on a base red item reads the base again now: the item goes where every check it names passes
// there, else the line says why it stays.
function baseRedDone(i, reads, say) {
  const base = i.r.q.base ?? 'the default branch', [still] = baseRedItems(i.r, reads.baseState ?? null);
  if (!still) return say(true, `${base} was read again and every check it named passes there, so it is off your list; the next pass releases the holds, and desk-q counts it until then.`);
  return say(false, `${base} was read again and the item stays: ${andList(still.item.stays)}. A hold clears once its check passes there; done records nothing.`);
}

// ---- a feature base with no CI on its head (base-red.mjs noCi, kept in base-no-ci.json) ------------
// The merge driver reads a feature base by §4 Base checks; one whose tip has had no run of them for 30
// minutes is one item for the batch, in place of a base state that reads unknown for ever. done records
// nothing: the driver's next read of a tip with a run clears the record, and the item goes with it.
const BASE_NO_CI = 'base-no-ci:';
function baseNoCiItems(r) {
  const rec = r.stateDir && r.q?.base ? liveNoCi(r.stateDir, { branch: r.q.base }) : null;
  if (!rec) return [];
  const checks = Array.isArray(rec.checks) ? rec.checks : [];
  return [{ r, t: { key: `${BASE_NO_CI}${rec.branch}` }, behind: 0,
    item: { kind: 'base-no-ci', repoLevel: true, checks,
      need: `${rec.branch} has no CI on its head ${String(rec.sha ?? '?').slice(0, 12)}: no run of ${andList(checks.map((c) => `"${c}"`))} since ${dayAndTime(rec.since)}, so the merge driver cannot tell whether it is red. Check the workflow that runs on pushes to ${rec.branch} (§4 Base checks names its check), then say done`,
      actions: [['done', 'the next read of the base clears this once its head has a run'], ['not-now']],
      since: timeOf(rec.since) } }];
}

// ---- a red base's repair that has not started (pass/base-gate.mjs, the batch's base_red.repair_wait) --
// The merge driver merges nothing into a red base until its repair lands, so a repair that has waited past
// the pass interval to start is one item for the batch, in red, naming why the last pass did not start
// it. done records nothing: the item goes once the repair starts or the base reads green.
const REPAIR_WAIT = 'repair-wait:';
function repairWaitItems(r) {
  const red = r.q?.base_red, line = repairWaitLine(red);
  if (!line) return [];
  return [{ r, t: { key: `${REPAIR_WAIT}${red.branch}` }, behind: 0,
    item: { kind: 'repair-wait', repoLevel: true, holdsAll: true,
      need: `${line} Every ready PR waits on it. Clear what holds it, or fix ${red.branch} by hand, then say done`,
      actions: [['done', 'the next pass reads the repair again, and this item goes once it starts or the base reads green'], ['not-now']],
      since: timeOf(red.repair_wait.since) } }];
}

// ---- one ticket queued in two repos (batches.mjs queuedCopies) -----------------------------------
// A ticket is queued in one repo at most, so a copy here beside one in another configured repo's batch
// is one item on this copy, keyed by its ticket. The copy held behind blockers its own batch lacks and
// the other copy's batch has is the extra one: its item recommends drop, and the other copy lists none.
// Where neither copy is held so, or both are, each lists the other, drop offered but not recommended.
const awayHolds = (q, t, there) => (holdsKept(t) ? blockersOf(t).filter((k) => !q?.tickets?.[k] && there?.tickets?.[k]) : []);
function duplicateOf(r, t, copies = queuedCopies()) {
  if (!r.q || t.state === 'done' || t.merged_at) return null;
  const o = copiesElsewhere(t.key, r.slug, copies)[0];
  if (!o) return null;
  const mine = awayHolds(r.q, t, o.q), theirs = awayHolds(o.q, o.t, r.q);
  if (theirs.length && !mine.length) return null;
  return { o, mine: theirs.length ? [] : mine };
}
function duplicateItems(r) {
  const copies = queuedCopies();
  return Object.values(r.q?.tickets ?? {}).flatMap((t) => {
    const d = duplicateOf(r, t, copies);
    return d ? [{ r, t, item: duplicateItem(t, d) }] : [];
  });
}
// The duplicate row of ticket `key` in r, as record takes it: null where its copy is the only one.
function duplicateRow(r, key) {
  const t = r.q?.tickets?.[key], d = t && duplicateOf(r, t);
  return d ? { t, dup: duplicateItem(t, d) } : null;
}
function duplicateItem(t, { o, mine }) {
  const there = `${copyWhere(o)} (${o.t.state})`;
  const is = mine.length === 1 ? 'is' : 'are';
  const need = mine.length
    ? `${t.key} is queued here and in ${there}, and a ticket is queued in one repo at most. This copy is the extra one: it is held behind ${andList(mine)}, which ${is} in that batch and not this one, so nothing here releases it. Drop it; the copy in ${o.ghRepo} goes on as it is`
    : `${t.key} is queued here and in ${there}, and a ticket is queued in one repo at most. Neither copy waits only on the other's batch, so which repo it belongs to is your call: drop the copy in the repo it does not belong to, and the other goes on as it is`;
  const drop = mine.length
    ? ['drop', `${andList(mine)} ${is} queued beside the copy in ${o.ghRepo}, so this copy is the extra one; drop takes it out of this batch and leaves that one as it is`]
    : ['drop', null, `takes this copy out of this batch; the copy in ${o.ghRepo} stays`];
  return { kind: 'duplicate', ticket: t.key, need, actions: [drop, ['not-now']], since: timeOf(t.added_at) };
}

// ---- links that no hold settles (pass.mjs wont_do_link, dropped_link, cycle_link, open_blocker_pr) ---
// A blocker Done under a resolution that ships nothing (Won't Do, Duplicate), in no batch or in this one
// with its PR unmerged, never lands, a blocker dropped from the batch is released by nothing, and two
// tickets linked as blocking each other cannot both wait: whatever waits on one waits for ever. Each such
// link is one triage item, `link:<KEY>:<BLOCKER>`, asking whether it is still right; the ticket's own
// item (a hold, a park) stays as it is. The pass clears the marker once the link no longer stands, and
// the item leaves the list. A ticket done and waiting to merge on no step waits on nothing, and the pass
// reads it no more, so it has none. A blocker outside the batch Done in Jira with a PR naming it still
// open (pass.mjs open_blocker_pr) holds its ticket until that PR merges: one item names the PR.
const LINK = 'link:';
const LINK_KINDS = [['wont_do_link', 'wontDo'], ['dropped_link', 'dropped'], ['cycle_link', 'cycle'], ['open_blocker_pr', 'openPr']];
// The blockers ticket `t` records under link field `field`: open_blocker_pr is {BLOCKER: [PR numbers]}.
const linkKeys = (t, field) => (field === 'open_blocker_pr' ? Object.keys(t[field] ?? {}).filter((b) => blockersOf(t).includes(b)) : keysOf(t[field]));
// The open PRs naming `t`'s blocker `b`, less any the person holds in draft until another PR merges (draft-hold.mjs).
function openPrs(r, t, b) {
  const held = repoBatches(r).flatMap((x) => Object.values(x.q?.tickets ?? {})).filter(draftWaits).map((x) => Number(prStatusOf(x).pr));
  return (t.open_blocker_pr?.[b] ?? []).filter((n) => !held.includes(Number(n)));
}
function linkItems(r) {
  const copies = queuedCopies();
  return Object.values(r.q?.tickets ?? {}).filter((t) => !t.merged_at && !(t.state === 'done' && !keysOf(t.merge_after).length))
    .flatMap((t) => {
      // A hold on a ticket the other repo's copy has beside it is the duplicate's item (duplicateItems).
      const dup = duplicateOf(r, t, copies);
      const seen = new Set();
      return LINK_KINDS.flatMap(([field, kind]) => linkKeys(t, field).filter((b) => !seen.has(b) && seen.add(b) && !(kind === 'dropped' && dup?.o.q.tickets?.[b]) && !(kind === 'openPr' && !openPrs(r, t, b).length))
        .map((b) => ({ r, t: { key: `${LINK}${t.key}:${b}` }, item: linkItem(r, t, b, kind), behind: linkBehind(r, t, b, kind) })));
    });
}
// How many tickets wait on the link from `t` to `b` (collect ranks by it): `t` where its hold or its merge
// names `b`, with every ticket held behind it. A cycle's other side waits behind `t` whatever `t` waits on;
// a ticket held on another blocker waits on that one, not on this link.
function linkBehind(r, t, b, kind) {
  const waits = (holdsKept(t) && blockersOf(t).includes(b)) || keysOf(t.merge_after).includes(b);
  return waits || kind === 'cycle' ? heldBehindAll([[r, t.key]], waits) : 0;
}
// The command that frees ticket `x` from its hold on `b` alone: its other holds, and a park at triage
// (lane, size, design, the person's step), stay, as a release would send that park to a worker. The
// merge driver also waits on its --deps, which outlive a restart, so freed_from names `b` for it to skip.
// A value holding `|` is quoted, or a shell would read it as a pipe.
const shellArg = (s) => (/^[\w.,:=@+-]+$/.test(s) ? s : `'${s}'`);
// Ticket `x` freed from `b` alone: the holds left (`rest`), those of them still open (`open`: with its
// queue `q`, less any through on what the last pass read, so a PR it has not read yet still holds),
// whether nothing then holds it (`release`), and its freed_from with `b` added (`freed`).
const freeFrom = (x, b, q = null) => {
  const rest = blockersOf(x).filter((k) => k !== b);
  const open = q ? rest.filter((k) => !throughOnRecord(q, k)) : rest;
  return { rest, open, release: !open.length && !parkedAtTriage(x), freed: [...new Set([...keysOf(x.freed_from), b])].join('|') };
};
const freeCommand = (x, b) => (freeFrom(x, b).release ? releaseCommand(x.key) : `queue.mjs ${freeSteps(x, b)[0].map(shellArg).join(' ')}`);
// releaseCommand as queue.mjs argument lists: [set args, front args].
const releaseSteps = (key) => releaseCommand(key, '').split(/, then /).map((s) => s.trim().split(/\s+/));
// freeCommand as queue.mjs argument lists, run in order; `also` adds fields to the set.
function freeSteps(x, b, q = null, also = []) {
  const { rest, release, freed } = freeFrom(x, b, q);
  if (!release) return [['set', x.key, `held_by=${rest.join('|') || 'null'}`, `freed_from=${freed}`, ...also]];
  const [set, front] = releaseSteps(x.key);
  return [[...set, ...(also.length ? [`freed_from=${freed}`] : []), ...also], front];
}
// What freeing ticket `x` from `b` alone leaves it waiting on, in words.
const freedWords = (x, b, q = null) => {
  const { open, release } = freeFrom(x, b, q);
  return release ? `${x.key} is queued at the front, so the next pass can start it` : open.length ? `${x.key} stays held behind ${andList(open)}` : `${x.key} keeps its own park`;
};
// Ticket `x` of batch `r` freed from `b` alone: { ok, out } of the first refused step, else { ok, words }.
function liftOne(r, x, b, also = []) {
  for (const s of freeSteps(x, b, r.q, also)) { const m = queueCmd(r, s); if (!m.ok) return m; }
  return { ok: true, words: freedWords(x, b, r.q) };
}
function linkItem(r, t, b, kind = 'wontDo') {
  const rec = (triageOf(r, t.key)?.blockers ?? []).find((x) => x?.key === b);
  const about = `${b}${rec?.summary ? ` ("${one(rec.summary)}")` : ''}`;
  const fixed = 'If not, remove it in Jira; the next pass that reads it lifts any hold and clears this';
  // `queued`: settling it may take a command on the person's own queue, beside the link.
  let need, queued = kind !== 'wontDo';
  if (kind === 'openPr') {
    const open = openPrs(r, t, b), prs = open.map((n) => `PR #${n}`);
    const base = baseOf(r);
    need = `${t.key} is held behind ${about}, which is Done in Jira, but ${andList(prs)} naming it ${prs.length === 1 ? 'is' : 'are'} still open, so its code is not on ${base} and ${t.key} does not start. Merge ${prs.length === 1 ? 'it, pinned to its head' : 'them, each pinned to its head'} (${open.map((n) => mergeCommand(n, ghRepoOf(r))).join('; ')}), or close ${prs.length === 1 ? 'it' : 'them'} if ${b} shipped without ${prs.length === 1 ? 'it' : 'them'}, or reopen ${b} in Jira if work remains`;
    // The PR is b's, so it is b's assignee who merges or closes it.
    return SO.handItem({ kind: 'triage', ticket: t.key, blocker: b, openPr: prs.join(', '), need,
      actions: [['done', `once ${andList(prs)} ${prs.length === 1 ? 'merges or closes' : 'merge or close'}, the next pass that reads ${b} lifts the hold and clears this item`], ['not-now']],
      since: timeOf(t.added_at) }, SO.blockerOwner(r.slug, [[r, t]], b, triageOf));
  }
  if (kind === 'dropped') {
    need = `${t.key} is held behind ${about}, which is no longer in this batch, so nothing releases it. Is the link still right? If not, release ${t.key} from it (${freeCommand(t, b)}); if ${t.key} still needs that work, admit ${b} again (/desk-admit ${b}), and this clears`;
  } else if (kind === 'cycle') {
    // b waits behind t.key, to start (held_by) or to merge (merge_order), directly or through tickets that
    // wait behind t.key themselves. Each of b's own waits on t.key or on one of those is undone before t.key
    // is held behind b, or each waits for the other and queue.mjs hold refuses it.
    const bt = r.q?.tickets?.[b] ?? { key: b };
    const behind = heldBehindOf(r.q, t.key, { merges: true });
    const onIt = (k) => k === t.key || behind.has(k);
    const order = keysOf(bt.merge_order);
    const cut = order.filter(onIt);
    const held = blockersOf(bt).filter(onIt);
    // A hold until its release keeps b's blockers in its park: they are taken out there, and the hold stays.
    const laid = behindRelease(bt);
    const parked = laid.filter(onIt);
    if (!held.length && !cut.length && !parked.length) held.push(t.key);
    // One command frees b from every hold in `held`: freeCommand on the last, with the others dropped first
    // and named in freed_from, so the merge driver's --deps do not hold b behind them still.
    const last = held.at(-1);
    const before = held.filter((k) => k !== last);
    const freeAll = freeCommand({ ...bt, held_by: blockersOf(bt).filter((k) => !before.includes(k)).join('|') || null,
      freed_from: [...new Set([...keysOf(bt.freed_from), ...before])].join('|') || null }, last);
    const undo = [...(held.length ? [`release ${b}${held.length === 1 && last === t.key ? '' : ` from ${andList(held)}`} (${freeAll})`] : []),
      ...(parked.length ? [`take ${andList(parked)} out of ${b}'s hold, which stays until its release (queue.mjs set ${b} ${shellArg(`park.held_by=${laid.filter((k) => !parked.includes(k)).join('|') || 'null'}`)} ${shellArg(`freed_from=${[...new Set([...keysOf(bt.freed_from), ...parked])].join('|')}`)})`] : []),
      ...(cut.length ? [`take ${andList(cut)} out of ${b}'s merge order (queue.mjs set ${b} ${shellArg(`merge_order=${order.filter((k) => !cut.includes(k)).join('|') || 'null'}`)})`] : [])];
    need = `${t.key} and ${about} are linked in Jira as blocking each other, so neither can wait for the other: ${b} is held behind ${t.key}, and ${t.key} does not start until this is settled. Which comes first? If ${t.key}, remove its "is blocked by ${b}" link in Jira; the next pass that reads its blockers clears this. If ${b}, removing ${b}'s link leaves its hold, so ${undo.join(', then ')}, then hold ${t.key} behind it (queue.mjs hold ${t.key} ${b}), and this clears`;
  } else {
    const closed = rec?.resolution ? `closed as ${rec.resolution}` : 'closed';
    const inBatch = !!r.q?.tickets?.[b];
    const where = inBatch ? 'is in this batch with its PR unmerged' : 'is in no batch';
    const held = blockersOf(t).includes(b);
    // A hold on a ticket in this batch outlives its link, so removing the link alone leaves it held.
    const waits = !held ? 'still links it as a blocker' : inBatch ? 'is held behind it, and nothing releases it' : 'is held behind it, and stays held until the link goes';
    queued = held && inBatch;
    const settle = queued ? `If not, remove it in Jira, then release ${t.key} from it (${freeCommand(t, b)}), as its hold outlives the link; the next pass that reads it clears this` : fixed;
    need = `${t.key} is blocked by ${about}, which ${where} and was ${closed} without landing, so ${t.key} ${waits}. Is the link still right? ${settle}. If ${t.key} still needs that work, link the ticket that does it instead`;
  }
  const item = { kind: 'triage', ticket: t.key, blocker: b, need,
    actions: [['done', kind === 'dropped' ? `once ${t.key} is released or ${b} is back in the batch, the next pass clears this item` : `once the link is fixed in Jira, the next pass that reads ${t.key}'s blockers clears this item`], ['not-now']],
    since: timeOf(t.added_at) };
  // The link is on t, so it is t's assignee who removes it. An item that may also take a queue command stays
  // the person's, as nobody else runs one, and says whose the link is.
  const o = kind === 'dropped' ? null : SO.ownerOfStep(r.slug, { key: t.key, assignee: triageOf(r, t.key)?.assignee });
  return !queued ? SO.handItem(item, o) : o ? { ...item, note: `Removing ${t.key}'s link in Jira is ${o.name}'s step, not yours: ${o.why}. The queue commands here are yours.` } : item;
}
// Who but the person takes the item keyed `key` of batch `r` ({ slug, stateDir, q }), by name, or null, from the
// item's own handing: a ticket's, a step's, or one of a kind ownedItems makes. Any other key is the person's. `register` is the claims a check is read by.
export function itemOwner(r, key, register = undefined) {
  const named = (i) => (i && forInfo(i) ? i.owner ?? 'someone else' : null);
  try {
    const t = r.q?.tickets?.[key], w = t && prWhy(r, t);
    if (t) return OW.personsOwn(r, t) ? null : named(w ?SO.handed(r, t, { need: '', actions: [] }, { w, assignee: triageOf(r, key)?.assignee }) : handedPark(r, t));
    if (key.startsWith(STEP)) return stepTaker(r, key.slice(STEP.length));
    const item = ownedItems(r, key, register).find((x) => x.t.key === key)?.item;
    // A stuck PR waiting on nothing but its approval has no item of its own: its ticket's says whose it is.
    return !item && key.startsWith(STUCK) ? itemOwner(r, key.slice(STUCK.length)) : named(item);
  } catch { return null; }
}
const STUCK = `${SP.STUCK_PR}:`;
// Batch `r`'s items of the kind `key` is, where needs-you can hand that kind to someone else (a ticket's own and a step apart).
const ownedItems = (r, key, register) => [[FOLLOW, (b) => followItems(b, null, register)], [LINK, linkItems], [PROMOTION_OWNER, ownerItems], [STUCK, (b) => stuckItems([b])], [`${MERGE_STALL}:`, (b) => mergeStalls([b])], [`${UNBLOCK_STOP}:`, (b) => unblockStops([b], () => new Set())],
  [ASK, (b) => askItems(repoBatches(b).map((x) => ({ ...x, asks: x.batch == null ? readAsks(x.stateDir) : [] })))]].find(([kind]) => key.startsWith(kind))?.[1](r) ?? [];
// Who but the person takes step `key`, by name, or null, from the tickets of any of the repo's batches that wait on it.
const stepTaker = (r, key) => SO.stepOwner(r.slug, repoBatches(r).flatMap((b) => Object.values(b.q?.tickets ?? {})
  .filter((t) => !t.merged_at && t.state !== 'failed' && [...keysOf(t.merge_after), ...keysOf(t.held_outside)].includes(key)).map((t) => [b, t])), key, triageOf)?.name ?? null;

// ---- a blocker Done with its code on another branch (pass.mjs unpromoted) -------------------------
// A ticket held behind a blocker outside its batch that has been Done a day or more, with its PR merged
// into another branch that no PR has promoted, waits for ever unless that branch is promoted. Each such
// hold is one item, `unpromoted:<KEY>:<BLOCKER>`, naming the branch and its promotion PR's state: promote
// opens that PR (or names the open one) and leaves the ticket held until it merges; onto moves the
// ticket onto that branch, where the blocker's code is, into the batch running there or one started
// there for it alone (queue.mjs transfer --base), whose pass lifts the hold; start lifts the
// hold on that blocker alone. Once promote has named a PR, the item is listed again only if that PR
// conflicts with its base, goes red or is no longer open: only a draft or open one (gate.mjs
// promotionStatus) answers it. While the blocker also has a PR still open (open_blocker_pr), that PR's
// item is the one asked, and this waits.
const UNPROMOTED = 'unpromoted:';
const promoteAnswered = (u) => u.promote != null && u.promote === u.pr && ['open', 'draft'].includes(u.state);
function unpromotedItems(r) {
  return Object.values(r.q?.tickets ?? {}).flatMap((t) => unpromotedHolds(t).filter(([b, u]) => !promoteAnswered(u) && !t.open_blocker_pr?.[b])
    .map(([b, u]) => ({ r, t: { key: `${UNPROMOTED}${t.key}:${b}` }, item: unpromotedItem(r, t, b, u), behind: heldBehindAll([[r, t.key]], true) })));
}
function unpromotedItem(r, t, b, u) {
  const def = defaultOf(r);
  const rec = (triageOf(r, t.key)?.blockers ?? []).find((x) => x?.key === b);
  const about = `${b}${rec?.summary ? ` ("${one(rec.summary)}")` : ''}`;
  const promote = u.pr == null
    ? `opens a PR from ${u.branch} into ${def}, ready for review; ${t.key} stays held until it merges`
    : `names promotion PR #${u.pr}, which is ${promotionState(u)}; ${t.key} stays held until it merges`;
  const where = u.pr == null ? `No PR promotes ${u.branch} into ${def}, so nothing lands it`
    : `Promotion PR #${u.pr}, ${u.branch} into ${def}, is ${promotionState(u)}, and ${t.key} waits until it merges`;
  return { kind: 'held', ticket: t.key, waitsOn: b, unpromoted: u,
    need: `${t.key} is held behind ${about}, Done since ${u.since.slice(0, 10)}, whose code merged into ${u.branch}, not ${def}. ${where}. Promote ${u.branch}, move ${t.key} onto ${u.branch}, or start ${t.key} without ${b}`,
    actions: [['promote', promote], ['onto', null, `moves ${t.key} onto ${u.branch}, where ${b} merged, into the batch running there or one started there for it alone; its PR then targets ${u.branch}, and that batch's next pass lifts the hold`],
      ['start', null, `lifts ${t.key}'s hold on ${b} alone and queues it, without ${b}'s code`], ['not-now']],
    since: timeOf(u.since) };
}
// Promote: the open PR from the branch into the default branch, read now, else one opened ready for
// review; recorded as the PR asked for, so the item leaves the list while that PR is open and not red.
function promoteBase(i, say) {
  const u = i.unpromoted, def = defaultOf(i.r), repo = ghRepoOf(i.r);
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let open;
  try { open = NM.openPrs(repo, 'number,isDraft,mergeable,mergeStateStatus,statusCheckRollup', ['--head', u.branch, '--base', def], { head: u.branch, base: def, fresh: true }); }
  catch (e) { return say(false, `could not read ${u.branch}'s promotion PR from GitHub (${one(e.stderr || e.message)}), so nothing was opened.`); }
  let n = Array.isArray(open) ? open[0]?.number : null, { state, failing } = promotionStatus(open?.[0]), how, labelNote = '';
  if (n == null) {
    const key = /[A-Z][A-Z0-9]+-\d+/.exec(u.branch)?.[0] ?? null;
    const body = `Promotes ${u.branch} into ${def}: ${i.waitsOn} merged into ${u.branch}, and ${i.ticket} is held until its code reaches ${def}.`;
    // A branch with no key carries §4 Ticketless PR label (desk-env ticketlessWaiver), as a repair's PR does.
    const waiver = key ? null : ticketlessWaiver(i.r.slug);
    const run = (a) => { try { return { ok: true, out: gh(a) }; } catch (e) { return { ok: false, out: String(e.stderr || e.message) }; } };
    const { made, note } = createLabelled(run, ['pr', 'create', '--repo', repo, '--base', def, '--head', u.branch, '--title', key ? promotionTitle(key, u.branch, def) : ticketlessTitle(`promote ${u.branch} to ${def}`, { type: 'feat', slug: i.r.slug }), '--body', body],
      waiver, () => run(['pr', 'list', '--repo', repo, '--head', u.branch, '--base', def, '--state', 'open', '--json', 'url', '--jq', '.[0].url']));
    if (!made.ok) return say(false, `gh pr create failed (${one(made.out)}), so nothing was opened.`);
    const out = made.out;
    if (note) labelNote = `; ${note}`;
    n = Number(/\/pull\/(\d+)/.exec(out)?.[1]);
    if (!n) return say(false, `gh pr create printed no PR link (${one(out) || 'no output'}), so nothing was recorded.`);
    how = `opened promotion PR #${n} (${u.branch} into ${def}), ready for review${labelNote}`;
  } else how = `promotion PR #${n} (${u.branch} into ${def}) is already open${state === 'draft' ? ', as a draft' : ['conflicting', 'red'].includes(state) ? `, and ${promotionState({ state, failing })}` : ''}`;
  const at = `unpromoted.${i.waitsOn}`;
  const m = queueCmd(i.r, ['set', i.ticket, `${at}.pr=${n}`, `${at}.state=${state}`, `${at}.failing=${failing ? JSON.stringify(failing) : 'null'}`, `${at}.promote=${n}`]);
  if (!m.ok) return say(false, `${how}, but recording it was refused: ${m.out}`);
  // A PR that cannot merge as it stands does not answer the promote: the item stays until it can.
  const stays = ['conflicting', 'red'].includes(state) ? `this item stays until it ${state === 'red' ? 'is green' : `merges cleanly into ${def}`}` : 'this item comes back if it conflicts, goes red or closes';
  return say(true, `${how}; ${i.ticket} stays held behind ${i.waitsOn} until it merges, and ${stays}.`);
}
// Onto: the ticket moved onto the branch its blocker merged into, as move moves one (queue.mjs transfer),
// into the batch running there or one started there for it alone and handed to the supervisor.
function ontoBase(i, say) {
  const q = queueCmd(i.r, ['transfer', i.ticket, '--base', i.unpromoted.branch]);
  return q.ok ? say(true, `${q.out} (queue.mjs transfer --base); that batch's next pass lifts the hold on ${i.waitsOn} once it reads it on ${i.unpromoted.branch}.`) : say(false, `onto refused: ${q.out}`);
}
// Start: the ticket's hold on that blocker lifted, as a link item frees one (freeCommand), and its record
// of the blocker dropped; queued at the front where nothing else holds it.
function startWithout(i, say) {
  const x = i.r.q?.tickets?.[i.ticket];
  if (!x) return say(false, `${i.ticket} is no longer in the batch, so nothing was changed.`);
  const b = i.waitsOn;
  const rec = { ...(x.unpromoted ?? {}) };
  delete rec[b];
  // Its outside hold and its record of `b` go too, or the pass would read it held outside again.
  const m = liftOne(i.r, x, b, [`held_outside=${keysOf(x.held_outside).filter((k) => k !== b).join('|') || 'null'}`,
    `unpromoted=${Object.keys(rec).length ? JSON.stringify(rec) : 'null'}`]);
  return m.ok ? say(true, `hold on ${b} lifted; ${m.words}.`) : say(false, `refused: ${m.out}`);
}

// ---- the repo's reviewer check (health.mjs): one item, naming every PR it holds ------------------
// While a batch's last health run told its reviewer check failing (the account desk posts verdicts
// from is not one §4 Gate reviewers counts, or cannot be read), the PRs the pass holds for it
// (gate_hold) are named in this one item's note rather than listed one by one. It is shown and put off
// in the standing batch, else the first by name; done records nothing: the next pass's health check
// reads the account again and lifts every hold once it passes.
const REVIEWER = 'reviewer';
function reviewerItems(batches) {
  // The newest run across the repo's batches decides: a stopped batch's older failure is not shown.
  const h = batches.map((b) => reviewerRecord(b.stateDir, b.slug)).filter(Boolean)
    .sort((a, c) => String(c.at).localeCompare(String(a.at)))[0]?.item;
  if (!h) return [];
  const held = batches.flatMap((b) => Object.values(b.q?.tickets ?? {}).filter(gateHeldAt));
  const r = batches.find((b) => b.batch == null) ?? [...batches].sort((a, c) => String(a.batch).localeCompare(String(c.batch)))[0];
  const prs = held.map((t) => `PR #${t.result?.pr ?? prStatusOf(t)?.pr ?? '?'} (${t.key})`);
  const need = h.signin
    ? `the account desk posts ${r.repo}'s review verdicts from cannot be read (${one(h.why)}). Fix: ${h.fix}`
    : `${r.repo}'s review gate does not count desk's verdicts: ${one(h.why)}. Fix: ${h.fix}`;
  return [{ r, dir: standingDir(r), t: { key: REVIEWER }, item: { kind: REVIEWER, repoLevel: true, held: held.map((t) => t.key),
    need: `${need}. Until it passes, no PR red only on that gate gets a review or fix try; build workers still start`,
    note: prs.length ? `Held on it: ${andList(prs)}.` : 'No PR is held on it yet.',
    actions: [['done', 'once it is fixed, the next pass checks the account again and lifts the hold on every PR it names'], ['not-now']],
    since: finite(Math.min(...held.map((t) => timeOf(t.gate_hold.at) ?? Infinity))) } }];
}

// ---- desk waiting on macOS behind main (maintenance.mjs macosWait): one item for the machine -------
// While the auto-release has installed nothing for MACOS_WAIT_NOTICE_MS because the macOS lane passed no
// newer commit, every repo runs old desk code, so it is one item naming the reason and the shard. It is
// listed and counted as the lease trial's is (machineHome), and put off in desk's home. done records
// nothing: the release that installs a newer commit drops it.
const MACOS_WAIT = 'macos-wait';
function macosWaitItems(repos, named, now) {
  let w = null;
  try { w = macosWait(); } catch { return []; }
  const r = w && machineHome(repos, now);
  if (!r || (named && named.slug !== r.slug)) return [];
  return [{ r, dir: deskHome(), t: { key: MACOS_WAIT }, item: { kind: MACOS_WAIT, repoLevel: true,
    need: `${macosWaitText(w)}, so merged fixes do not run on this machine. ${w.fault ? 'Fix what stops that shard' : 'Find why the lane has not passed'}, then run it again (gh workflow run ${MACOS_WORKFLOW} --ref main), and say done`,
    putOffNeed: macosWaitHeld(w), doneSays: 'noted: this item goes once the macOS lane passes a newer commit and the next release installs it; done records nothing.',
    actions: [['done', 'the next release that installs a newer commit drops this item; until then it stays'], ['not-now']],
    since: timeOf(w.since) } }];
}
// The wait's item as this list counts it (machineCount). -> { slug, shown, putOff }, or null
export const macosWaitCount = (repos, now = Date.now()) => machineCount(macosWaitItems(repos, null, now)[0]);

// ---- the end of the lease trial (leases.mjs trialOf): one item for the machine --------------------
// Once a trial has run TRIAL_DAYS and a kind is still in shadow, the person decides which kinds turn
// on, with each kind's clashes over the trial. It is listed under the first batch desk-q's home screen
// shows, else the first readable batch at all (leaseTrialHome), whose row desk-q counts it in. Each answer sets the machine profile's
// lease-kinds row and restarts the trial for the kinds left in shadow, so it asks again after another
// TRIAL_DAYS while any is; there is no not-now, since keep is that.
const LEASE_TRIAL = 'lease-trial';
const LEASE_ENV = { machineValue, psRows };
// The trial's facts once it has ended with a kind still in shadow, else null (no log, a log or
// profile that cannot be read, the trial still running, or no kind in shadow), from the log as heldLog reads it.
export function leaseTrialAsk(now = Date.now()) {
  let log, modes;
  try { log = heldLog(); modes = Object.fromEntries(LEASE_KINDS.map((k) => [k, kindMode(k, LEASE_ENV).mode])); } catch { return null; }
  const trial = trialOf(log);
  const shadow = LEASE_KINDS.filter((k) => modes[k] === 'shadow');
  if (!trial || now < trial.ends || !shadow.length) return null;
  const caught = Object.fromEntries(shadow.map((k) => [k, log.clashes.filter((e) => e.kind === k && Date.parse(e.at) >= trial.start && Date.parse(e.at) <= now)]));
  return { trial, modes, shadow, caught };
}
// The repo the trial's item is listed and counted under: the first readable batch the home screen
// shows, in its order, else the first readable batch of any repo, so a quiet machine is still asked.
// desk-q and this list both take it from every loaded repo. -> its slug, or null.
export const leaseTrialHome = (repos) => (shownRepos(repos, false).find(readable) ?? shownRepos(repos, true).find(readable) ?? repos.find(readable))?.slug ?? null;
// Every repo's batches: `repos`, or a full load where that is a list for one repo, which loads only that
// repo (loadRepos' `others`).
const everyRepo = (repos, now) => (repos.some((b) => b.machine?.others?.length) ? loadRepos(now) : repos);
// A machine item's row in `repos`, under its home slug (leaseTrialHome), which is the machine's, so it is
// taken from every repo, and a load that lacks the home repo has no row for it. -> the row, or null.
function machineHome(repos, now) {
  const slug = leaseTrialHome(everyRepo(repos, now));
  return (slug && machineRow(repos, slug)) ?? null;
}
// Where a login's item (needs-you-logins.mjs) is listed when no batch in scope is of a repo it is about
// (`mine`): such a repo's batch, though the home screen leaves it out, else, where none has one, the
// machine's home. A list for one repo (`named`) lists it only where that is its repo, so the repo a list
// of every repo names it by lists it too. -> the row, or null.
function loginHome(repos, named, mine, now) {
  const own = everyRepo(repos, now).find((b) => readable(b) && mine(b));
  const r = own ? machineRow(repos, own.slug) : machineHome(repos, now);
  return r && (!named || named.slug === r.slug) ? r : null;
}
// The lease-kinds row with `on` kinds set on and every other kind as it is now.
const leaseRow = (modes, on) => LEASE_KINDS.map((k) => `${k}=${on.includes(k) ? 'on' : modes[k]}`).join(',');
// Each answer: the kinds it turns on. -> { <action>: kinds }.
function trialChoices(a) {
  const clean = a.shadow.filter((k) => !a.caught[k].length);
  return { 'on-clean': clean, 'on-all': a.shadow, keep: [] };
}
function leaseTrialItems(repos, named, now) {
  const a = leaseTrialAsk(now);
  if (!a) return [];
  const r = machineHome(repos, now);
  if (!r || (named && named.slug !== r.slug)) return [];
  const dm = (t) => dayAndTime(t).split(' ').slice(1, 3);
  const [d1, m1] = dm(a.trial.start), [d2, m2] = dm(a.trial.ends);
  const span = m1 === m2 ? `${d1} to ${d2} ${m2}` : `${d1} ${m1} to ${d2} ${m2}`;
  const n = (k) => a.caught[k].length;
  const days = (k) => andList([...new Set(a.caught[k].map((e) => dayAndTime(Date.parse(e.at)).split(' ').slice(0, 2).join(' ')))]);
  // The clash listing reaches back to the trial's start, however long the question has waited.
  const back7 = Math.max(TRIAL_DAYS, Math.ceil((now - a.trial.start) / 86_400_000));
  const listing = `desk-env lease list --clashes${back7 > TRIAL_DAYS ? ` --days ${back7}` : ''}`;
  const counts = a.shadow.map((k) => `${k} ${n(k)}${n(k) ? ` (${days(k)}; ${listing} shows them)` : ''}`).join(', ');
  const { 'on-clean': clean } = trialChoices(a);
  const dirty = a.shadow.filter((k) => n(k));
  const total = dirty.reduce((x, k) => x + n(k), 0);
  const all = a.shadow.length;
  const caughtWords = `${andList(dirty)} would have refused ${total} request${total === 1 ? '' : 's'} this week instead of letting ${total === 1 ? 'it' : 'them'} through`;
  const onAll = `turn all ${all} on`;
  const keep = ['keep', null, `keep all ${all} on trial for ${TRIAL_DAYS} more days: changes nothing. Pick this if this week was quieter than usual`];
  const actions = !dirty.length
    ? [['on-all', `${onAll}: nothing they would refuse happened all week, so turning them on blocks nothing that works today`], keep]
    : !clean.length
      ? [['keep', `keep all ${all} on trial for ${TRIAL_DAYS} more days: every kind caught a clash, so turning one on would turn away work that runs today`], ['on-all', null, `${onAll}: ${caughtWords}`]]
      : [['on-clean', `turn on the ${clean.length} with no clashes: nothing they would refuse happened all week, so turning them on blocks nothing that works today. ${andList(dirty)} ${dirty.length === 1 ? 'stays' : 'stay'} on trial while ${dirty.length === 1 ? 'its' : 'their'} ${total} clash${total === 1 ? ' is' : 'es are'} looked at`],
        ['on-all', null, `${onAll}: ${caughtWords}`], keep];
  // The command is for after a turn-on: the recommended one, or turning them all on where keep is recommended.
  const kept = actions[0][0] === 'keep';
  const first = kept ? a.shadow : trialChoices(a)[actions[0][0]];
  const back = leaseRow(a.modes, first).replace(`${first[0]}=on`, `${first[0]}=shadow`);
  return [{ r, dir: deskHome(), t: { key: LEASE_TRIAL }, item: { kind: LEASE_TRIAL, repoLevel: true,
    need: `Leases finished their ${TRIAL_DAYS}-day trial (${span}). Turn them on, so a second session is turned away from a port, test slot, build or merge someone else holds, instead of let through?`,
    note: `Clashes caught: ${counts}. ${kept ? 'If you turn them on, any kind goes back' : 'Any kind goes back'} to trial with one command: desk-env machine set lease-kinds=${back}`,
    actions, since: a.trial.ends } }];
}
// A machine item's row under its home slug: the repo's own row, else its first readable batch.
const machineRow = (repos, slug) => repos.find((b) => b.slug === slug && b.batch == null && readable(b)) ?? repos.find((b) => b.slug === slug && readable(b));
// A machine item as this list counts it: the repo it is listed under, `shown` 1 while it is listed
// and `putOff` 1 while it is put off, both 0 once dropped. -> { slug, shown, putOff }, or null with no item.
function machineCount(s) {
  if (!s) return null;
  const st = lookupItem(readRegister(s.dir), putOffKey(s.r, s.t, s.item)).status;
  return { slug: s.r.slug, shown: st === 'put_off' || st === 'dismissed' ? 0 : 1, putOff: st === 'put_off' ? 1 : 0 };
}
export const leaseTrialCount = (repos, now = Date.now()) => machineCount(leaseTrialItems(repos, null, now)[0]);
const ownerUnsetItems = (repos, named, now) => NL.loginOwnerItems(() => machineHome(repos, now), deskHome(), now).filter((s) => !named || named.slug === s.r.slug);
export const loginOwnerCount = (repos, now = Date.now()) => machineCount(ownerUnsetItems(repos, null, now)[0]);
// Records an answer to the trial's item: lease-kinds set in the machine profile, then the trial restarted.
function leaseTrialAnswer(verb, now, say) {
  const a = leaseTrialAsk(now);
  if (!a) return say(false, 'the lease trial is not waiting on an answer now, so nothing was recorded.');
  const on = trialChoices(a)[verb];
  const row = leaseRow(a.modes, on);
  if (on.length) {
    const set = spawnSync(process.execPath, [fileURLToPath(new URL('./desk-env-cli.mjs', import.meta.url)), 'machine', 'set', `lease-kinds=${row}`, '--reason', `the lease trial's day-${TRIAL_DAYS} answer: ${verb}`], { encoding: 'utf8' });
    if (set.status !== 0) return say(false, `lease-kinds was not set (${one(set.stderr || set.stdout)}), so nothing was recorded.`);
  }
  try { restartTrial(`answered ${verb}`); } catch (e) { return say(false, `${on.length ? `lease-kinds is now ${row}, but ` : ''}the trial could not be restarted (${one(e.message)}).`); }
  const left = a.shadow.filter((k) => !on.includes(k));
  return say(true, `${on.length ? `lease-kinds is now ${row}` : 'lease-kinds is unchanged'}; ${left.length ? `${andList(left)} ${left.length === 1 ? 'stays' : 'stay'} on trial for ${TRIAL_DAYS} more days` : 'no kind is on trial now'}.${on.length ? ` To put one back on trial: desk-env machine set lease-kinds=${row.replace(`${on[0]}=on`, `${on[0]}=shadow`)}` : ''}`);
}

// ---- what a session handed the person (asks.mjs): one item an ask, on the repo's standing batch ----
const ASK = 'ask:';
const ASK_USAGE = 'needs-you.mjs ask <repo> "<what to do>" --blocked "<what waits on it>" --why "<why only you can do it>" --recommendation "<what you recommend>" --if-silent "<what desk does meanwhile>" [--reversible] [--until <TICKET|#PR>[,<TICKET|#PR>...]] [--options <a>|<b> [--recommend <a>] [--apply-by <HH:MM|ISO>] [--never-default "<why>"]]';
// Whether ask `a` of repo row `r` is for the merge of a draft the person holds until another PR merges: not listed
// while it waits. Its ticket is read from every batch of the repo, as a quiet one may not be among those listed.
const askWaits = (r, a) => !!a.hold && repoBatches(r).some((b) => draftWaits(b.q?.tickets?.[a.on]));
const askItems = (batches, now = Date.now()) => batches.filter((b) => b.batch == null && !b.error).flatMap((r) => (r.asks ?? []).filter((a) => !askWaits(r, a)).map((a) => ({ r, dir: r.stateDir, t: { key: `${ASK}${a.id}` },
  // A desk bug desk-q audit found (pass.mjs) stays an ask, with its kind and broken invariant. One for a step
  // on a ticket (`on`) is that ticket's owner's, and one saying a flow stopped a session's.
  item: stoppedFlow(r, a, SO.handAsk(r.slug, a, { kind: 'ask', repoLevel: true, id: a.id, ...(a.until ? { until: a.until } : {}), ...(a.on ? { on: a.on } : {}), ...(a.settles ? { settles: a.settles } : {}), ...(a.kind ? { ask_kind: a.kind } : {}),
    ...(a.invariant ? { invariant: a.invariant } : {}), ...Object.fromEntries(CONTRACT_KEYS.filter((k) => a[k]).map((k) => [k, a[k]])), ...askShape(a), since: timeOf(a.at) }, batches, triageOf), now) })));
// Repo row `r`'s items a session may claim: its checks after merge and its stopped flows.
const sessionItems = (r, reads, register) => [...followItems(r, reads, register), ...askItems([r]).filter((s) => forSession(s.item))];
// An ask's need and actions: a plain ask is done once done; a choice offers each option, the recommended
// one first, saying when it applies by itself (ask-defaults.mjs deadlineText). An ask recorded with its
// contract says each part of it after its text, so it is answered in one read.
function askShape(a, now = new Date()) {
  const told = a.blocked ? ` Blocked: ${a.blocked}. Why you: ${a.why_you}. Recommended: ${a.recommendation}. If you are silent: ${a.if_silent}.` : '';
  // answer records the person's words for the session that asked, which reads them (ask-status); done is
  // a step outside desk, which desk has no way to check, so it says so rather than implying a check.
  const ANSWER = ['answer', null, 'answer "<text>" records your answer for the session that asked, which reads it (needs-you.mjs ask-status), and it is off your list'];
  const DONE_WORD = 'desk has no check for this step: done takes it off your list on your word, and nothing reads it again, so a step not done is not caught';
  if (!(a.options?.length >= 2)) return { need: `${a.text}${told}`, actions: [ANSWER, ['done', null, DONE_WORD], ['not-now']] };
  const when = deadlineText(a, now);
  const ordered = a.recommended ? [a.recommended, ...a.options.filter((o) => o !== a.recommended)] : a.options;
  const next = (o) => a.settles === 'standing' ? OH.OPTION_SAYS[o] : `picking it records "${o}" as your choice, which the session that asked reads and acts on, and it is off your list`;
  return { need: `${when ? `${a.text} (${when})` : a.text}${told}`, choice: true,
    // No answer here: free text would read to the session that asked as a choice nobody made (asks.mjs answerAsk refuses it too).
    actions: [...ordered.map((o) => (o === a.recommended ? [o, `${when ?? 'the session that asked recommends it'}: ${next(o)}`] : a.settles === 'standing' ? [o, null, next(o)] : [o])), ...(a.settles === 'standing' ? [] : [['done', null, `it is settled some other way: no option is recorded, and ${DONE_WORD}`]]), ['not-now']] };
}

// ---- a pending priority proposal on a ticket (priority-proposal.mjs): one item a ticket --------------
// A ticket whose triage record carries `priority_proposal` (ticket-facts.mjs: a label §4 Priority proposal labels matches, or a
// description line asking a person to promote it or reject it) is one item, `proposal:<KEY>`, until the person answers it. It holds
// no work: the ticket is built either way. promote sets §4 Priority to the value proposed (or the one the answer names), reject leaves
// it; both take the label off and comment on the ticket (proposalAnswer), and the answer is kept on the queue ticket
// (priority_proposal_answer), so the item goes. A P0 or P1 ticket's PR stuck in conflict or red is pass/stuck-prs.mjs stuckPrItems'.
const PROPOSAL = 'proposal:';
const proposalItems = (batches) => batches.filter((b) => !b.error && b.q).flatMap((r) => Object.values(r.q.tickets ?? {}).flatMap((t) => {
  if (t.merged_at || t.state === 'failed' || t.priority_proposal_answer) return [];
  const p = triageOf(r, t.key)?.priority_proposal;
  if (!p || typeof p !== 'object') return [];
  const asked = `${p.label ? `the label ${p.label}` : 'its description'}${p.line ? ` ("${cut(one(p.line), 160)}")` : ''}`;
  const off = p.label ? ' and takes the label off' : '';
  return [{ r, dir: r.stateDir, t: { key: `${PROPOSAL}${t.key}` }, item: { kind: 'proposal', proposal: true, ticket: t.key, to: p.to ?? null, label: p.label ?? null,
    need: `${t.key} carries a pending proposal to make its priority ${p.to ?? 'higher'}, from ${asked}, which a person promotes or rejects. It is built either way: promote sets its priority${p.to ? ` to ${p.to}` : ' to the value you name'}${off}, and reject leaves the priority as it is${off}; both comment on ${t.key}`,
    actions: [p.to ? ['promote', `desk admitted ${t.key} to build now, so its priority is the one proposed`] : ['promote', null, 'name the value: promote "P1"'],
      ['reject', null, 'the priority stays as it is'], ['not-now']],
    since: timeOf(t.added_at) } }];
}));

// The answer to proposal item `i`, written to its ticket through desk-jira in the repo's own checkout
// (`reads.jira`): §4 Priority set to the value (promote only, with --approved when it is one of §4
// Priorities only you set, as the person's answer is that approval), the label taken off (desk-jira
// labels remove), and a comment;
// then kept on the queue ticket. A write that fails stops there, saying what was written before it.
function proposalAnswer(i, verb, text, reads, now, say) {
  const to = verb === 'promote' ? (one(text).replace(/^["']|["']$/g, '') || i.to || '').toUpperCase() : null;
  if (verb === 'promote' && !to) return say(false, 'promote needs the value to set, as promote "P1", since the proposal names none.');
  const pr = [].concat(repoConfigValues(i.r.slug, 'jira-priority') ?? []).map(String);
  const field = pr.find((v) => /^customfield_\d+$/.test(v.trim()))?.trim() ?? 'priority';
  const top = userOnlyPriorities(i.r.slug);
  const done = [];
  const run = (what, args) => {
    try { reads.jira(i.r, args); done.push(what); return null; }
    catch (e) { return say(false, `${what} failed (${one(e.stderr || e.message)})${done.length ? `, after ${andList(done)}` : ', so nothing was written'}; it stays on your list.`); }
  };
  let no = to ? run(`setting ${field} to ${to}`, ['edit', i.ticket, `${field}=${to}`,
    ...(top.includes(to.toLowerCase()) ? ['--approved', `promoted to ${to} through desk-needs-you, answering the pending priority proposal`] : [])]) : null;
  if (no) return no;
  // A raise to the top of §4 Priority says what it holds, as desk-jira edit prints it (raise-holds.mjs).
  const holds = to ? reads.raiseHolds?.(i.r, i.ticket, to) ?? null : null;
  if (holds) {
    const said = say;
    say = (ok, line) => said(ok, `${line} ${holds}`);
  }
  if (i.label) {
    // Jira's own remove, which touches that label alone: a label added meanwhile is kept.
    no = run(`taking ${i.label} off`, ['labels', i.ticket, 'remove', i.label]);
    if (no) return no;
  }
  const body = `Priority proposal ${verb === 'promote' ? `promoted: ${field} set to ${to}` : 'rejected: the priority stays as it was'}${i.label ? `, and the label ${i.label} taken off` : ''}. Answered by the person through desk-needs-you.`;
  no = run('the comment', ['comment', i.ticket, body]);
  if (no) return no;
  const q = queueCmd(i.r, ['set', i.ticket, `priority_proposal_answer=${JSON.stringify({ answer: verb, to, at: new Date(now).toISOString() })}`]);
  return q.ok ? say(true, `${andList(done)} on ${i.ticket}, so it is off your list.`) : say(false, `${andList(done)} on ${i.ticket}, but keeping the answer was refused (${q.out}): it may be listed again.`);
}

// ---- a red main assigned to the person (tests/ci_main_red.mjs): one item an issue -------------------
// CI's alarm keeps one issue labelled ci-main-red open, assigned to the repo's owner, while a lane on
// main is red, cancelled or stale. It is read (from the GitHub mirror with its reads on, else through gh)
// only when items are listed (`read`, READS.ciRed),
// never for desk-q's count, and listed on the repo's standing batch. done records nothing: the alarm
// closes the issue once every lane is green and fresh, and the item goes with it.
const CI_RED = 'ci-red:';
// One record a slug in scope, its standing batch's where it has one: where its repo-level items live.
const repoRecords = (repos, scope) => [...new Set(scope.filter((b) => !b.error).map((b) => b.slug))]
  .map((slug) => repos.find((b) => b.slug === slug && b.batch == null && !b.error) ?? scope.find((b) => b.slug === slug && !b.error));
const ciRedItems = (repos, scope, read) => repoRecords(repos, scope).flatMap((r) => {
  return (read(r) ?? []).map((i) => ({ r, dir: r.stateDir, t: { key: `${CI_RED}${i.number}` }, item: { kind: 'ci-red', repoLevel: true,
    need: `main is red in ${ghRepoOf(r)}: issue #${i.number} (${one(i.title)}, ${i.url}) says which CI lane on main failed, was cancelled or went stale. Fix it on main, or rerun a lane that only flaked`,
    actions: [['done', 'the alarm closes the issue once every lane on main is green and fresh, and this item goes with it; done records nothing'], ['not-now']],
    since: timeOf(i.createdAt) } }));
});

// desk's own housekeeping PRs in every repo (needs-you-ticketless.mjs), as one item, and as this list counts it.
// The count reads no release, which costs a git call and is only in the item's words.
const UNREAD = () => ({ release: null, here: null });
const housekeeping = (repos, named, now, more = {}) => TL.housekeepingItems(repos, named, { every: () => everyRepo(repos, now), shown: (l) => shownRepos(l, false), row: machineRow, ...more });
export const housekeepingCount = (repos, now = Date.now()) => machineCount(housekeeping(repos, null, now, { release: UNREAD })[0]);
// The batch desk-q's home adds to `shown` for that item to be seen under: null where a repo in `shown` has
// one of its PRs already, or it is put off.
export function housekeepingHome(repos, shown) {
  const [s] = TL.housekeepingItems(repos, null, { every: () => repos, shown: () => shown, row: machineRow, release: UNREAD });
  return s && machineCount(s).shown && !shown.some((b) => b.slug === s.r.slug) ? s.r : null;
}

// ---- other authors' PRs that are ready or stuck: one item a repo, to be seen only -------------------
// An open PR not by §1 GitHub handle that is approved and clean, or in conflict (DIRTY), on any base.
// Read through gh only when items are listed (`read`, READS.othersPrs), never for desk-q's count, and
// only where §3 read-others is yes and the handle is set. desk takes no action on any of them. done
// records nothing: each listing reads GitHub again.
const OTHERS_PRS = 'others-prs';
const readyOrStuck = (p) => (p.mergeStateStatus === 'DIRTY' ? 'in conflict with its base'
  : p.reviewDecision === 'APPROVED' && p.mergeStateStatus === 'CLEAN' ? 'approved and clean' : null);
const openFor = (ms) => (ms >= 48 * 3600e3 ? `${Math.floor(ms / 86400e3)} days` : ms >= 2 * 3600e3 ? `${Math.floor(ms / 3600e3)} hours` : `${Math.max(0, Math.floor(ms / 60e3))} min`);
function othersListed(r, read, now) {
  let handle = '';
  try {
    if (repoPermission(r.slug, 'read-others') !== 'yes') return [];
    handle = String(repoConfigValue(r.slug, 'github-handle') ?? '').trim().replace(/^@/, '').toLowerCase();
  } catch { return []; /* an unreadable config grants no read */ }
  if (!handle) return [];
  // The merge driver tries a Dependabot PR only into its own base and only where §4 Dependabot merge admits
  // its bump level, or the untended rule does, so only such a PR is not left untouched; any other is listed.
  let row = '';
  let base = '';
  let mode = 'off';
  try { row = repoConfigValue(r.slug, 'dependabot-merge'); mode = untendedMode((id) => repoConfigValue(r.slug, id)); base = baseOf(r); } catch { /* unread: listed as before */ }
  const dependabot = (p) => isDependabot(p.author.login) && base !== '' && p.baseRefName === base && dependabotAdmitted({ row, mode, ...p }, now) === 'yes';
  const prs = read(r) ?? [];
  const listed = prs.filter((p) => p.author?.login && p.author.login.toLowerCase() !== handle && !dependabot(p) && readyOrStuck(p))
    .sort((a, b) => a.number - b.number)
    .map((p) => {
      const at = timeOf(p.createdAt);
      return { pr: p.number, state: readyOrStuck(p), text: `#${p.number} by ${p.author.login}, ${readyOrStuck(p)}, ${Number.isFinite(at) ? `open ${openFor(now - at)}` : 'age unread'}` };
    });
  const cut = prs.length >= OTHERS_PRS_MAX;
  return listed.length || cut ? [{ listed, cut }] : [];
}
// With no `since`, it ranks after every item that waits on the person.
const othersPrItems = (repos, scope, read, now) => repoRecords(repos, scope).flatMap((r) => {
  return othersListed(r, read, now).map(({ listed, cut }) => ({ r, dir: r.stateDir, t: { key: OTHERS_PRS }, item: { kind: OTHERS_PRS, repoLevel: true, fyi: true,
    need: `other people's PRs in ${ghRepoOf(r)} that are ready or stuck, for you to see (desk does not merge, push to or rebase them): ${listed.length ? listed.map((p) => p.text).join('; ') : 'none among those read'}${cut ? `; only ${OTHERS_PRS_MAX} open PRs were read, so there may be more` : ''}`,
    // Ages are left out, so a not-now holds until a PR joins, leaves or changes state.
    putOffNeed: listed.length ? listed.map((p) => `#${p.pr} ${p.state}`).join('; ') : 'none read',
    if_silent: 'desk leaves them as they are',
    actions: [['done', null, 'a PR leaves this list once it is merged, closed or neither approved and clean nor in conflict; done records nothing'], ['not-now']],
    since: null } }));
});

// ---- finished cloud sessions to archive (cloud-worker.mjs cloudArchiveAsks): one item a batch -------
// The pass ends a done ticket's session itself, so a batch's item names only the finished sessions
// cloudArchiveAsks says the person must archive, each with its URL and why; the standing batch's also
// lists those an archived named batch handed it. Its key, `cloud-archive:<id>`
// (`cloud-archive:<batch>:<id>` for a named batch), carries a hash of the sessions it names, so a done
// answers only the list that was shown: once another session joins it, the old key is no longer listed
// and its done is refused. Done records every session it named as archived (cloud-worker.mjs recordArchived).
// Not-now and drop mark sessions, not the item (cloud-worker.mjs recordKept), since the key changes as
// sessions join or leave: not-now marks each session it named, and `drop <session>` marks one that
// still answers, taking it off while the rest stay. A marked session is left out of the item while it
// is listed for the same reason (keptOff). Gone records them archived as done does, for a session that
// no longer shows anywhere. Archiving is housekeeping, so every such item is listed for information
// (fyi), never counted and never pushed.
const CLOUD_ARCHIVE = 'cloud-archive';
// A register entry for an archive item, whose sessions are kept off the list by their own marks, not by it.
export const keptBySession = (entry) => String(entry?.ticket ?? '').startsWith(`${CLOUD_ARCHIVE}:`);
// An item listed for information only: in no count, and never pushed.
export const forInfo = (i) => !!i.fyi;
// The account archive ask `d` ran on: the email its session started on, else the one its login's folder
// records, else its login's name; null where no login was recorded.
function cloudAccountOf(d) {
  const l = d.login;
  if (!l || typeof l !== 'object') return null;
  if (l.email) return l.email;
  if ('config_dir' in l) { const e = claudeAccount({ configDir: l.config_dir }).email; if (e) return e; }
  return l.name ? `login ${l.name}` : null;
}
function cloudItems(batches) {
  return batches.filter((b) => !b.error && b.q).flatMap((r) => {
    let archive = {};
    try { archive = readArchiveSeen(r.queuePath).tickets; } catch { /* an unreadable archive lists none of its tickets */ }
    const kept = readKept(r.stateDir);
    const done = cloudArchiveAsks(finishedCloud(r.q.tickets, archive, readArchived(r.stateDir), r.batch == null ? readPending(r.stateDir) : []), readEnded(r.stateDir))
      .filter((d) => !keptOff(kept, d));
    if (!done.length) return [];
    const sessions = done.map((d) => d.session);
    const id = createHash('sha256').update(sessions.join('\n')).digest('hex').slice(0, 8);
    const list = done.map((d) => `${d.name ?? d.key} ${d.url} on ${cloudAccountOf(d) ?? 'an account desk did not record'}${d.why ? ` (${d.why})` : ''}`).join('; ');
    return [{ r, dir: r.stateDir, t: { key: `${CLOUD_ARCHIVE}:${r.batch == null ? '' : `${r.batch}:`}${id}` }, item: { kind: CLOUD_ARCHIVE, repoLevel: true, sessions, asks: done, fyi: true,
      need: `${done.length === 1 ? '1 cloud session has' : `${done.length} cloud sessions have`} finished in ${r.name ?? r.slug} and ${done.length === 1 ? 'is' : 'are'} still open: archive ${done.length === 1 ? 'it' : 'these'} in claude.ai/code: ${list}`,
      actions: [['done', null, 'archiving is a step in claude.ai/code, whose archive desk cannot read, so it checks nothing: done records them archived on your word and they are not listed again, and one left open stays open there, unlisted'], ['gone', null, `already gone: ${done.length === 1 ? 'it no longer shows' : 'they no longer show'} in claude.ai/code, so gone records ${done.length === 1 ? 'it' : 'them'} archived as done does`],
        ['drop', null, 'drop <session> (its id, URL or name) takes one session that still answers off this item and keeps it off, however it is regrouped, until it is listed for a new reason; the rest stay'],
        ['not-now', null, 'not-now keeps each session it names off this list, however it is regrouped, until one is listed for a new reason']],
      since: timeOf(done[done.length - 1].at) } }];
  });
}
// ---- parks routed to another person (pass/route-steps.mjs): one entry a ticket ----------------------
// A park routed to the person config §4 People gives its step to waits on them, not on the person, so list
// has it in `waiting`, naming who and since when, and desk-q for information (forInfo): counted and pushed nowhere.
// done records nothing: the item goes once they answer on the ticket and a pass brings the ticket back.
// A ticket in no batch the pass routed (route-step.mjs routeIdle) is listed the same way, from the standing
// batch's register.
const ROUTED = 'routed:';
const routedItems = (batches) => batches.filter((b) => !b.error && b.q).flatMap((r) => [
  ...Object.values(r.q.tickets ?? {}).filter((t) => routedOpen(t) && !draftWaits(t)).map((t) => ({ key: t.key, h: routedOpen(t) })),
  ...(r.batch == null ? routedWaiting(r.stateDir).filter((x) => !r.q.tickets?.[x.key]).map((x) => ({ key: x.key, h: x })) : []),
].map(({ key, h }) => {
  const role = h.role ? roleLabel(h.role) : 'another person', tried = stopWords(stopOf(r.q.tickets?.[key]));
  return { r, dir: r.stateDir, t: { key: `${ROUTED}${key}` }, item: { kind: 'routed', repoLevel: true, ticket: key, fyi: true, waitingOn: [h.to], requests: WT.routedRequests(r, key, h),
    need: `${key} waits on ${h.to} (${role}) since ${Number.isNaN(Date.parse(h.at)) ? 'an unrecorded time' : utc(h.at)}: desk routed it to them in Jira with the ask "${one(h.ask)}". It comes back to you, with their answer recorded, once they answer on the ticket${tried ? `. ${tried}` : ''}`,
    actions: [['done', 'once they have answered, the next pass brings it back; done records nothing'], ['not-now']],
    since: timeOf(h.at) } };
}));
// The reminders due on what waits on others in `batches`, by the record alone. `asked` is their reviewWaiting.
const remindersOf = (batches, asked = WT.reviewWaiting(batches), now = Date.now()) => WT.reminderItems([...asked.entries(), ...TL.ticketlessItems(TL.ticketlessNow(batches)),...routedItems(batches)], now);
// Where a park's step is another person's but desk did not route it: who could take it (park.could_do,
// at §3 jira-route other than yes or ask, or a name Jira did not resolve), or the route it recommends at
// `ask` (park.route), with the command that makes it. '' for neither.
// A ticket done on an open PR keeps the same for its review gaps on gap_step, for that PR only.
function routeNote(t) {
  const g = t.state === 'done' && t.gap_step && t.result?.pr != null && Number(t.gap_step.pr) === Number(t.result.pr) ? t.gap_step : null;
  const at = t.state === 'done' ? g : t.park;
  const c = at?.could_do;
  if (c?.to) return `${c.to} (${roleLabel(c.role)}) could take this step${c.why ? `, but desk could not route it: ${one(c.why)}` : `; desk did not route it, since config §3 jira-route is not yes`}.`;
  const p = at?.route;
  if (p?.to) return routeRecommendation(t.key, `${p.to} (${roleLabel(p.role)})`, p.body);
  return '';
}

// Every ask in cloud-archive item `i` that `which` names: by its session id or URL (one session), else
// by its name or ticket key, which two sessions of one ticket can share. [] where none does.
const cloudAsksOf = (i, which) => {
  const w = String(which ?? '').trim();
  if (!w) return [];
  const asks = i.asks ?? [];
  const exact = asks.filter((d) => d.session === w || d.url === w || String(d.url ?? '').split(/[?#]/)[0].endsWith(`/${w}`));
  return exact.length ? exact : asks.filter((d) => (d.name != null && d.name === w) || d.key === w);
};

// ---- a session-run batch whose passes stopped (desk-q sessionStalled): one item a batch -------------
// A batch an interactive session runs (§3b Batches run by `session`) has no supervisor to start its
// passes again, so when that session stalls (a turn that ended short of its next step, a request that
// hung) nothing moves there. Once such a batch has run a pass and desk-q reads it paused (no pass for
// LIVE_MS, its next pass due more than PASS_GRACE_MS ago, and a ticket autopilot could move), it is
// one item, `stalled` for the standing batch and `stalled:<batch>` for a named one, listed and put
// off in that batch alone, so every scope that lists it lists the same item. Its need names its last
// pass and what the session did about it (rearmOf), so not-now holds until a later stall or a re-arm;
// done records nothing: the next pass drops it.
const STALLED = 'stalled';
// What the session running the batch did about its lost tick: hooks/desk-handoff.py tells it to re-arm the loop on its first
// turn once the loop reads lost, which is never later than this item shows, and queue.mjs next-pass logs the re-arm (loop-tick.mjs).
function rearmOf(b) {
  const rec = readRearm(b.stateDir, b.last);
  if (rec?.why) return `the session could not re-arm it: ${one(rec.why)}`;
  if (rec?.rearmed_at) return `the session re-armed it at ${utc(rec.rearmed_at)}, but no pass has run since`;
  if (rec?.told_at) return `the session could not re-arm it yet: it was told to at ${utc(rec.told_at)} and has not recorded a next pass since`;
  return `the session could not re-arm it: it has taken no turn since ${utc(lostAt(b))}, when it was due to`;
}
const stalledItems = (batches, now = Date.now()) => batches
  .filter((b) => !b.error && b.q && sessionStalled(b))
  .map((b) => ({ r: b, dir: b.stateDir, t: { key: b.batch == null ? STALLED : `${STALLED}:${b.batch}` }, item: { kind: STALLED, repoLevel: true,
    need: `passes stopped in ${b.name}, a batch a session runs, so nothing new starts or merges there: its last pass ran at ${utc(b.last)}${dueTick(b) != null ? `, and the next was due at ${utc(dueTick(b))}` : ''}. The loop lost its next tick, and ${rearmOf(b)}: resume the session, or ${resumeOf(b)}`,
    note: `Passes stopped ${since(now - b.last)} ago.${b.rows.some((x) => x.k === 'running') ? ' Running workers carry on.' : ''}`,
    actions: [['done', 'once a pass runs again this item leaves the list; done records nothing'], ['not-now']],
    since: b.last } }));

// ---- a batch stopped with nobody told (repo-stall.mjs): one item a cause -----------------------------
// A health check holding every spawn for 10 minutes, a supervisor-run batch not ticked for 15 though its
// timer is loaded, one its supervisor ticks and is kept from running a pass for 15 (a refused config row,
// a held lock, a pass that fails), passes that started nothing for an hour with tickets ready that
// did not only wait their turn for a worker slot, or the repo's tick lock held past three intervals while its standing batch goes
// unticked: one item, `repo-stalled`
// (`repo-stalled:<batch>` for a named batch), naming the cause, what desk tried and the one step that
// fixes it. The supervisor of any repo pushes the same item (supervisor.mjs stalledRepos). Listed from
// every repo the listing reads, so one repo's listing names another's; a health hold is the repo's, so
// its batches list it once. done records nothing: the item goes once the cause clears.
const REPO_STALLED = 'repo-stalled';
function repoStalledItems(batches, now = Date.now()) {
  const seen = new Set();
  return batches.filter((b) => !b.error && b.q).flatMap((b) => {
    let st;
    try { st = stallOf({ slug: b.slug, batch: b.batch, state: b.stateDir, queue: b.queuePath, q: b.q, loaded: b.run?.agent === 'loaded', now }); } catch { return []; }
    if (!st || seen.has(st.key)) return [];
    seen.add(st.key);
    const health = st.cause === 'health';
    return [{ r: b, dir: health ? standingDir(b) : b.stateDir, t: { key: health || b.batch == null ? REPO_STALLED : `${REPO_STALLED}:${b.batch}` }, item: { kind: REPO_STALLED, repoLevel: true,
      need: st.need, recommendation: st.fix,
      if_silent: health ? 'every new spawn stays held, and each pass checks again' : 'nothing new starts or merges there',
      putOffNeed: `${st.key}`,
      note: `Stopped ${since(now - st.since)} ago.`,
      actions: [['done', 'once it is fixed this item leaves the list; done records nothing'], ['not-now']],
      since: st.since } }];
  });
}

// ---- the person-use mode held past person-use-max-h (person-use.mjs): one item a repo -------------
// The pass lifts a mode that has held the local cap at the floor for longer than person-use-max-h, so
// the repo is not stalled unseen; this item says so, the hours from the mode's `since`, and the two
// ways out. It is listed from the repo's lifted record that went on first, only while this machine's
// profile has person-use on; done records nothing: the pass drops the record once the mode goes off.
// not-now holds for the episode, not the hours, which change every few minutes, and is kept in the
// standing batch's state folder, so every scope and every batch's count read one register. The episode
// is the earliest `since` of every lifted batch of the repo, read from the queues on disk (as waitingOn
// does), so a named batch's scope and the repo's build one key whichever batches they were passed.
const PERSON_HOLD = 'person-use-hold';
const liftedSince = (q) => (q?.person_use?.on && q.person_use.lifted && q.person_use.since && !Number.isNaN(Date.parse(q.person_use.since)) ? q.person_use.since : null);
function episodeOf(slug, live) {
  const onDisk = (() => {
    try {
      return listBatches(slug).map((b) => { try { return liftedSince(readQueueSeen(b.queue)); } catch { return null; /* no queue there */ } });
    } catch { return []; /* no batches to list */ }
  })();
  return [...onDisk, ...live.map((b) => liftedSince(b.q))].filter(Boolean)
    .sort((a, c) => Date.parse(a) - Date.parse(c))[0];
}
function personHoldItems(batches, now = Date.now()) {
  let on;
  try { on = personUseRows((k) => machineValue(k)).on; } catch { return []; }
  if (!on) return [];
  const live = batches.filter((b) => !b.error && b.q?.person_use?.on && b.q.person_use.lifted);
  return [...new Set(live.map((b) => b.slug))].map((slug) => {
    const r = live.filter((b) => b.slug === slug)
      .sort((a, c) => Date.parse(a.q.person_use.since) - Date.parse(c.q.person_use.since) || String(a.batch ?? '').localeCompare(String(c.batch ?? '')))[0];
    const p = r.q.person_use;
    const h = Math.round(((now - Date.parse(p.since)) / 3_600_000) * 10) / 10;
    return { r, dir: standingDir(r), t: { key: PERSON_HOLD }, item: { kind: PERSON_HOLD, repoLevel: true,
      need: `"you're using this computer" held ${r.repo ?? slug}'s local cap at ${Math.max(p.floor ?? 1, Number.isInteger(p.fit) ? p.fit : 0)} for ${h} h, past person-use-max-h ${p.max_h ?? 2}, so desk has put the cap back: ${one(p.why ?? 'the mode stayed on')}. Where memory and CPU decide and this computer is this busy with nobody at it, raise its baseline (desk-env machine set person-baseline-gb=<GB> person-baseline-cpu=<cores>), or turn the mode off (desk-env machine set person-use=off)`,
      putOffNeed: `"you're using this computer" on since ${episodeOf(slug, live.filter((b) => b.slug === slug)) ?? p.since}, past person-use-max-h`,
      note: 'The floor comes back once the mode has gone off and on again.',
      actions: [['done', 'once the baseline is raised or the mode is off, the next pass reads it again and drops this item; done records nothing'], ['not-now']],
      since: Date.parse(p.since) } };
  });
}

// ---- a dead root of the wait graph (wait-graph.mjs), under §3b wait-graph-dead-roots at on ---------------
// A root that will not clear by itself (post-launch, or its question put off) holding tickets is one item,
// `dead-root:<ROOT>`, however many batches wait on it: listed in the first batch in `inScope` holding a
// ticket behind it, and naming the break its dead rule recommends, with the command that frees each ticket
// there held on it directly. The graph is built over `batches` and every other batch of every configured
// repo on disk, so the list, the count and a recorded answer, each loading its own scope, find the same
// roots. done records nothing: the item goes once nothing waits on the root or it is no longer dead.
// not-now holds while the root stays dead the same way, kept in the standing batch's folder, so every
// scope of the repo and its count read one register.
const DEAD_ROOT = 'dead-root:';
function deadRootItems(batches, inScope = batches) {
  const on = new Map();
  const isOn = (slug) => { if (!on.has(slug)) on.set(slug, deadRootsMode(repoConfigValue(slug, DEAD_ROOTS_ROW)) === 'on'); return on.get(slug); };
  const shown = new Map(inScope.filter((b) => !b.error && b.q && isOn(b.slug)).map((b) => [b.stateDir, b]));
  if (!shown.size) return [];
  let graph;
  try {
    const live = batches.filter((b) => !b.error && b.q);
    const have = new Set(live.map((b) => resolve(b.stateDir)));
    let rest = [];
    try { rest = loadBatches().batches.filter((b) => !have.has(resolve(b.stateDir))); } catch { /* no other repo read: the scope's own batches */ }
    graph = buildGraph([...live.map((b) => onDisk(b.slug, b.batch ?? null, b.stateDir, b.q)), ...rest]);
  } catch { return []; }
  return graph.roots.filter((root) => root.dead).flatMap((root) => {
    const held = [...root.behind].map((id) => graph.nodes.get(id));
    const first = held.find((n) => shown.has(n.stateDir));
    if (!first) return [];
    const r = shown.get(first.stateDir);
    const rec = (triageOf(r, first.key)?.blockers ?? []).find((x) => x?.key === root.key);
    const about = `${root.key}${rec?.summary ? ` ("${one(rec.summary)}")` : ''}`;
    const keys = held.map((n) => n.key);
    const b = breakOf(root);
    const direct = held.filter((n) => n.stateDir === r.stateDir && n.waits.includes(root.id)).map((n) => n.t);
    const cmds = b.verb === 'release' && direct.length ? ` (${direct.map((t) => freeCommand(t, root.key)).join('; ')})` : '';
    const since = Math.min(...held.map((n) => timeOf(n.t?.park?.since ?? n.t?.added_at) ?? Infinity));
    return [{ r, dir: standingDir(r), behind: held.length, t: { key: `${DEAD_ROOT}${root.key}` }, item: { kind: 'dead-root', repoLevel: true, deadRoot: root.key,
      need: `${about} will not clear by itself: it is ${deadWords(root)}, and ${andList(keys)} wait${keys.length === 1 ? 's' : ''} behind it. Recommended break: ${b.text}${cmds}`,
      putOffNeed: `${root.key} ${deadWords(root)}`,
      blocked: `${andList(keys)}, behind ${root.key}`, recommendation: b.text,
      actions: [['done', 'once nothing waits on it, or it is no longer post-launch or put off, the next read drops this item; done records nothing'], ['not-now']],
      since: Number.isFinite(since) ? since : null } }];
  });
}

// One item's kind, its one-line need and its actions, the recommended one first with its reason.
// `reads` (READS) lets a draft's need quote the gaps its review lists; without it none is read.
// `finds` (READS) lets a stopped or outside-held ticket's merged PR in another repo be looked for on
// GitHub; without it only those repos' queues are read. A step that is another person's is theirs, for
// information (step-owner.mjs handed), but for a park collect groups under one of the person's config rows.
export function itemOf(r, x, reads = null, finds = reads) {
  const t = x.t, own = itemFor(r, x, reads, finds), item = x.pr ? QC.withConflictFiles(t, own, r.ctx?.base) : own;
  if (!SO.HANDED_KINDS.includes(item.kind) || OW.personsOwn(r, t)) return item;
  return SO.handed(r, t, item, { w: x.pr ? prWhy(r, t) : null, assignee: triageOf(r, t.key)?.assignee, text: x.pr ? '' : parkText(r, t), mine: () => item.kind === 'parked' && ownRowPark(r, t) });
}
// The stuck PRs' items (pass/stuck-prs.mjs), each handed as its ticket's own item is, but for a held ticket,
// which is the person's to let go. One held by nothing but the approval of the person's own PR is not listed
// again: the PR's item says who gives it. Nor is one an outage holds (needs-you-outage.mjs), whose item names it.
const stuckItems = (batches, now) => SP.stuckPrItems(batches, triageOf, now).flatMap((x) => {
  const { r } = x, t = r.q.tickets[x.item.ticket], tried = stopWords(stopOf(t)), s = tried ? { ...x, item: { ...x.item, need: `${x.item.need}. ${tried}` } } : x, w = prInConflict(prStatusOf(t)) ? null : prWhy(r, t);
  if (holdsKept(t)) return [s];
  if (SO.ownApproval(r.slug, t, w) || OH.outageHolds(r, t)) return [];
  return [{ ...s, item: SO.handed(r, t, s.item, { w, assignee: triageOf(r, t.key)?.assignee, mine: () => t.state === 'parked' && ownRowPark(r, t) }) }];
});
// The stalled PRs' items (pass/merge-stall.mjs), and those the unblock pass stopped trying (needs-you-unblock.mjs), each
// handed the same way; a stalled one no ticket has is kept on a ticket waiting behind it, so it stays the person's.
const handStall = (s) => {
  const { r } = s, t = r.q.tickets[s.item.ticket];
  return (s.item.kind === MERGE_STALL && t.merge_stall.ticketless) || holdsKept(t) ? s : { ...s, item: SO.handed(r, t, s.item, { w: prWhy(r, t), assignee: triageOf(r, t.key)?.assignee }) };
};
export const mergeStalls = (batches) => mergeStallItems(batches).map(handStall);
const listedKeys = (r) => new Set([...needsRows(r).map((x) => x.t.key), ...stuckItems([r]).map((s) => s.item.ticket)]);
const unblockStops = (batches, listed = listedKeys) => stopItems(batches, listed).map(handStall);
const ownRowPark = (r, t) => !!(unsetRowOf(r, t, repoPermissionUnset) || gapOf(t.park?.question, (k) => repoPermission(r.slug, k)));
// Whether the park, or the open question, of ticket t in `r` ({ slug, stateDir }) is another person's step.
const handedPark = (r, t) => (OW.personsOwn(r, t) ? {} : SO.handed(r, t, { need: '', actions: [], queued: browserRead(parkText(r, t)) }, { assignee: triageOf(r, t.key)?.assignee, text: parkText(r, t), mine: () => !needsSession(t) && !sessionPark(parkText(r, t)) && ownRowPark(r, t) }));
export const theirTicket = (r, t) => forInfo(handedPark(r, t));
// Who takes the step of row x, where it is another person's, and its need, for desk-q-owner.mjs, or null.
export const handedTo = (r, x) => { const i = itemOf(r, x); return forInfo(i) ? { who: i.owner ?? 'someone else', need: i.need } : null; };
function itemFor(r, x, reads, finds) {
  const t = x.t;
  if (x.dup) return x.dup;
  if (x.usage) return { kind: 'usage', need: usageHoldOf(r), actions: [['done', 'it lifts by itself; switch subscription to lift it sooner, then say done'], ['not-now']] };
  if (x.subOff) {
    const s = r.q.subscription_off;
    return { kind: 'subscription-off', need: `${r.slug} is pinned to ${s.email}, which is off${s.login ? ` (claude ${s.login})` : ''}, so no new work starts for it: move it to another subscription (desk-env subscription set ${r.slug} <default|email>)${s.login ? `, or set ${s.login} unused (desk-env logins set claude ${s.login} unused)` : ''}`,
      actions: [['pin', null, `pin "<default|email>" runs desk-env subscription set ${r.slug} for you and shows what it now reads; the next pass then starts its work and drops this item`],
        ...(s.login ? [['unused', null, `runs desk-env logins set claude ${s.login} unused for you and shows what it said; the next pass then reads the pin again`]] : []),
        ['done', null, 'if you moved it yourself, the next pass reads the subscription again: not off, it starts the work and drops this item; still off, the item stays'], ['not-now']] };
  }
  if (x.baseSync) {
    const b = r.q.base_sync_stuck;
    const n = b.frozen ?? 0;
    // A conflict no fix try is left for that holds no spawn (pass/batch-base.mjs `holds` false) freezes nothing yet.
    const frozen = b.holds === false ? `${b.base} does not take ${b.source ?? 'the default branch'}, and spawning carries on from it as it stands: ${b.why}`
      : `${n === 1 ? '1 ticket ready to spawn is' : `${n} tickets ready to spawn are`} frozen until ${b.base} takes ${b.source ?? 'the default branch'}: ${b.why}`;
    return { kind: 'base-sync', holdsAll: b.holds !== false,
      need: b.cmd ? `the base sync of ${b.base} could not push, so ${frozen}. Run it by hand to see the hook's full output and push it: ${b.cmd}`
        : `the base sync of ${b.base} failed, so ${frozen}. It clears once a pass syncs ${b.base}: fix what stopped it (a base missing on origin is restored or recreated there)`,
      actions: [['done', `once the base is ${b.cmd ? 'pushed' : 'fixed'}, the next pass finds it current, spawns again and drops this item`], ['not-now']] };
  }
  if (x.baseFixStart) {
    const s = r.q.base_fix.start;
    const base = r.q.base ?? 'the batch base';
    const files = s.files?.length ? s.files.join(', ') : 'files not listed';
    const stays = s.check ? `merging ${defaultOf(r)} into ${base} still fails §4 Merged-tree check (${s.check})` : `${base} stays in conflict with ${defaultOf(r)} (${files})`;
    const fixIt = s.check ? 'Merge it by hand in the base worktree, fix what the check fails' : 'Resolve the conflict by hand in the base worktree';
    return { kind: 'base-fix-start', need: `the ${s.check ? 'merged-tree' : 'conflict'} fix worker for ${base} in ${r.name ?? r.slug} could not be started in ${s.failed} tries, so ${stays}. The last try: ${s.why}. ${fixIt} and push ${base}`,
      actions: [['done', `once ${base} is pushed, the next pass finds it current and drops this item`], ['not-now']] };
  }
  if (x.approveBatch) {
    const tap = r.q.merge_tap;
    const heads = tapDue(r.q);
    const n = heads.length;
    const listed = andList(heads.map((h) => `#${h.pr} at ${h.sha.slice(0, 9)}`));
    // `x.shown` is what the row's key pins (approveBatchRow), not a fresh read of the queue.
    return { kind: 'approve-batch', shown: x.shown ?? shownOf(tap.target, heads),
      need: `${n === 1 ? '1 PR' : `${n} PRs`} of ${r.name ?? r.slug} ${n === 1 ? 'is' : 'are'} green and ready to merge into ${tap.target}, and the merge driver merges ${n === 1 ? 'it' : 'them'} only on your tap: ${listed}`,
      actions: [['approve', `merges ${n === 1 ? 'it' : 'each'} into ${tap.target} at the head shown, and only there: a PR whose head moves after this is asked again`]] };
  }
  if (x.basePush) {
    const a = r.q.base_push_ask;
    const base = a.base ?? 'the batch base', source = a.source ?? 'the default branch';
    const ci = behindPrs(r.q);
    if (a.recreate) {
      return { kind: 'base-push', need: `${base} is missing on origin (merged into ${source}, then deleted), and config §3 batch-base-push is "ask", so no pass recreates it: approve it once for this batch`,
        actions: [['approve', `it is only code: the next pass pushes ${source}'s head back as ${base}, and every later sync in this batch runs without asking`], ['not-now']] };
    }
    const starts = ci.length ? ` Syncing ${base} starts CI on its child ${ci.length === 1 ? 'PR' : 'PRs'} ${andList(ci)}, whose required checks only ${source}'s workflow runs on ${base}; the pass then reopens ${ci.length === 1 ? 'it' : 'them'}.` : '';
    return { kind: 'base-push', need: `${base} is behind ${source}, and config §3 batch-base-push is "ask", so no pass merges ${source} into it: approve it once for this batch${starts ? `.${starts}` : ''}`,
      actions: [['approve', `it is only code: the next pass merges ${source} into ${base} and pushes it, and every later sync in this batch runs without asking`], ['not-now']] };
  }
  if (heldDraft(t) && prWhy(r, t)?.code !== 'conflict') return { ...DR.heldItem(t,r.slug.replace('__', '/')), note: doneNote(t) };
  // An unmerged PR: only the person's step on GitHub moves it. A draft whose review left gaps also
  // takes their call on them, which a worker on the PR carries out.
  if (x.pr) {
    const stuck = stuckOf(t, r.ctx);
    const gapLines = reads && draftHasGaps(t) ? draftGapsOf(r, t, reads) : null;
    const need = prPlain(r, t, gapLines, reads), note = [stopWords(stopOf(t)), captureNote(stuck), doneNote(t), routeNote(t)].filter(Boolean).join(' ');
    // Closed unmerged: nothing merges it, so the ticket leaves the batch, or goes back for a new PR.
    if (t.pr_status?.state === 'CLOSED') return { kind: 'pr', need, note, actions: [['drop', 'its PR was closed without merging, so nothing will merge it; drop takes the ticket out of the batch and removes its clean worktree'], ['requeue'], ['not-now']] };
    const openPr = (...actions) => ({ kind: 'pr', need, note, actions: [...actions, SEND_BACK, ['not-now']] });
    // Findings left beside the gaps are still a worker's to fix, so fix stays on offer. Gaps that only
    // the person's own comment accepts take no answer desk would post: the need gives the ready comment,
    // and the pass reads it from the PR once it is there.
    const tagged = draftHasGaps(t) ? gapLines ?? [] : personGapsIn(stuck?.why);
    if (reviewGapsHeld(t, stuck) && acceptsAll(tagged, stuck?.why)) {
      // Only the person's own comment settles it, so no action is recommended.
      return { kind: 'pr', need, note, actions: [...(stuck && personReviewFix(t, { why: stuck.why }) ? [['fix', null, 'its findings are in the code: fix sends it to a worker on the PR for one more try, and leaves the gaps for your comment']] : []), SEND_BACK,
        ['not-now', null, 'post the ready comment from your own GitHub account: not-now keeps it off this list, and the next pass reads your comment and sends the PR to a worker that records the acceptance']] };
    }
    if (reviewGapsHeld(t, stuck)) return openPr(['answer', 'say how to settle its review gaps; it is posted on the PR and a worker on the PR carries it out'], ...(stuck && personReviewFix(t, { why: stuck.why }) ? [['fix', 'its findings are in the code: fix sends it to a worker on the PR for one more try, and leaves the gaps for your answer']] : []), ['done', null, PR_DONE]);
    // Held by nothing but a person's approval: hand asks the code reviewer for it (approvalFor, what it is for); once asked, wait for it.
    const why = prWhy(r, t) ?? {}, ask = SO.approvalAsk(t, why), askFor = ask && !ask.left.length ? ask.cause.why : SO.ownApproval(r.slug, t, why);
    if (askFor) return { ...openPr(['waiting', 'once the approval is asked for, waiting keeps it off this list until it gets one or its head moves'], ...SO.handOptions(r.slug, t), ['done', null, PR_DONE]), approval: true, approvalFor: askFor };
    // Review feedback the fix tries left open: what it says, and the options that settle it.
    const fb = feedbackOf(r, t, stuck, reads);
    if (fb) return { kind: 'pr', need: fb.need, note, feedback: fb.findings, ...(fb.all ? { feedbackAll: true } : {}), actions: [...fb.actions, SEND_BACK, ['done', null, PR_DONE], ['not-now']] };
    // A check build desk ran that failed is the branch's to fix, so a worker on the PR is recommended.
    if (stuck?.checks.some((c) => c.build)) {
      return { kind: 'pr', need, note, why_you: 'its fix tries ended stuck on the failed build, so only your resume, saying what to change, sends it back to a worker',
        actions: [[SEND_BACK[0], 'desk built it and the build failed, which a change on its branch fixes: resume "<instruction>" sends it to a worker on the PR with what to fix', SEND_BACK[2]], ['done', null, PR_DONE], ['not-now']] };
    }
    // A step off GitHub (a staging migration, a build desk does not run) has no recommendation: its need
    // names the step, and the item leaves the list once every check it is still stuck on is green.
    const outside = stuck?.outside ?? [];
    if (outside.length) {
      const checks = `${stuck.checks.map((c) => `"${c.name}"`).join(', ')} ${stuck.checks.length === 1 ? 'is' : 'are'} green`;
      return openPr(['done', null, `the step is outside GitHub (${outside.map((c) => c.command).join('; ')}), so only a person can run it. Afterwards desk reads the checks on each pass: once ${checks}, the item drops off; while any is still red it stays on your list naming it. done reads the PR on GitHub there and then${UNCHANGED}`]);
    }
    // Review findings in the code are a worker's to fix, so one more try goes to a worker on the PR.
    if (stuck && personReviewFix(t, { why: stuck.why })) {
      return openPr(['fix', "its findings are in the code, which a worker can fix: fix sends it to a worker on the PR for one more try, and the review of its new head says whether they are gone"], ['done', null, PR_DONE]);
    }
    // A failing log that names its cause is code a person or a worker can fix, so no step only they can do.
    // So resume, with what to change, is recommended; done only reads what someone else fixed.
    if (stuck?.checks.some((c) => c.error)) {
      return { kind: 'pr', need, note, actions: [[SEND_BACK[0], "desk's workers could not clear what its log names, which a change on its branch fixes: resume \"<instruction>\" sends it to a worker on the PR with what to change, and the checks of its new head say whether it is fixed", SEND_BACK[2]],
        ['done', null, `if you fixed it yourself, done reads the PR on GitHub there and then${UNCHANGED}`], ['not-now']] };
    }
    // Desk's own upload crashed on every try: the saved output says why, and the files are still there.
    // Nothing desk runs fixes its own crash, so no option is recommended.
    if (UPLOAD_CRASHED.test(String(t.undraft?.why ?? ''))) return openPr(['done', null, "desk's upload crashed on every try it gets, and its saved output says why. Once you have put the screenshots in, done reads the PR's body on GitHub there and then: no screenshot cell left, it moves on; any left, it stays on your list naming them"]);
    // A hold with no check whose step an agent can check waits on a config change, not on the person's step.
    const w = prWhy(r, t);
    if (w?.code === 'hold' && holdConfigGap(w)) return openPr(['done', `the hold needs a check in the config; say done once it has one, and the PR is checked on GitHub there and then${UNCHANGED}`]);
    // A draft whose verdict at its head is not clean goes to a worker on the PR, never to another review.
    const fixAt = w?.code === 'draft' ? DR.offHeadResume(DR.offHeadNow(r, t, w.undraft, reads)) : null;
    if (fixAt) return { kind: 'pr', need, note, actions: [[...fixAt, SEND_BACK[2]], ['done', null, PR_DONE], ['not-now']] };
    return openPr(['done', `only a person can do this step; say done once it is done, and the PR is checked on GitHub there and then${UNCHANGED}`]);
  }
  // A worktree the pass will not spawn into (desk-q worktreeBusy): only the person, or the session in
  // it, makes it clean, and the pass drops the record once it is.
  const wb = worktreeBusy(t);
  // Requeued off a park and held here: the park says why its worker stopped, and the ticket is queued
  // already, so a resume only records what the next worker should know.
  // A reworded need is put off by its raw text (putOffKey), so a change of wording brings back nothing.
  if (busyPark(t)) return { kind: 'worktree', need: parkNeed(busyPark(t).question), rawNeed: one(busyPark(t).question), note: `${capital(worktreeBusyText(wb))}.`, actions: [['resume', 'say what you did about it; a worker finishes it, with your note in its briefing, once a pass finds its worktree clean'], ['not-now']] };
  if (wb) return { kind: 'worktree', need: worktreeBusyText(wb), actions: [['done', 'commit, push or discard its changes (or end the session working in it), then say done; the next pass that finds it clean starts it, and while it is not clean it stays on your list'], ['not-now']] };
  // A stopped or outside-held ticket whose PR merged in another repo, where it was built, is done.
  const elsewhere = x.k === 'failed' || x.k === 'stuck' ? mergedElsewhere(r, t, finds) : null;
  const shipped = (item) => (elsewhere ? { ...item, elsewhere, actions: shippedFirst(item.actions, elsewhere) } : item);
  if (x.k === 'failed' && sessionPark(parkText(r, t))) return shipped({ kind: 'stopped', need: `worker stopped: ${parkNeed(parkText(r, t))}`, rawNeed: `worker stopped: ${one(parkText(r, t))}`, actions: withDrop(r, t, [['open', sessionWhy(parkText(r, t))], ['not-now']]) });
  if (x.k === 'failed') {
    // A park file saying it has no worker work recommends drop over a requeue that would only park it again.
    const actions = [['requeue', 'its worker gave up; requeue sends it back for a new worker to start again'], ['not-now']];
    // With no reason of its own recorded, its need is its park in plain words, not the raw question.
    const said = String(t.failed?.why ?? '').trim() ? '' : parkNeed(parkText(r, t));
    return shipped({ kind: 'stopped', need: said ? `worker stopped: ${said}` : needText(r, x), rawNeed: said ? `worker stopped: ${one(parkText(r, t))}` : needText(r, x), actions: [...(dropAdvice(parkText(r, t)) ? withDrop(r, t, actions) : actions), ...moveAction(r)] });
  }
  // Held by open tickets outside the batch, its question on them open. Admitting comes first when every
  // blocker no batch holds is the person's to queue (notAdmittable); when one is its owner's or under way,
  // nothing is recommended and not-now says why. Answering says whether this one can start without them.
  if (x.k === 'stuck') {
    const outside = outsideHolds(r, t), freeHolds = outside.filter((o) => !o.batch), free = freeHolds.map((o) => o.key);
    const single = free.length === 1;
    const admitWhy = `${andList(free)} ${single ? 'is' : 'are'} in no batch, so nothing works ${single ? 'it' : 'them'}: admitting queues ${single ? 'it' : 'them'} for a worker`;
    const rules = free.length ? admitRules(r) : null;
    const notYours = freeHolds.map((o) => notAdmittable(o, rules)).filter(Boolean);
    const answerWhy = 'say whether it can start without the tickets outside; the next pass can then start it';
    const need = `held by ${andList(outside.map(holdWords))}, outside this batch`;
    // Put off without each blocker's Jira status, which moves in flight.
    const putOffNeed = `held by ${andList(outside.map((o) => `${o.key} (${batchWords(o)})`))}, outside this batch`;
    if (notYours.length) {
      return shipped({ kind: 'held', need, putOffNeed, outside: outside.map((o) => o.key), actions: [['admit', null, admitWhy], ['answer', null, answerWhy],
        ['not-now', null, `${notYours.join('; ')}. So ${notYours.length === 1 ? 'it is' : 'they are'} not yours to queue here; not-now puts this off until a blocker moves`]] });
    }
    const admit = free.length ? [['admit', admitWhy]] : [];
    return shipped({ kind: 'held', need, putOffNeed, outside: outside.map((o) => o.key),
      actions: [...admit, admit.length ? ['answer', null, answerWhy] : ['answer', answerWhy], ['not-now']] });
  }
  // A held ticket with a question of its own is asked that question, below.
  if (isHeld(t) && !heldAsks(t)) {
    const h = holdOf(r.q, t, r.ctx);
    // Where its hold names one blocker, start lifts that one alone and the ticket waits on any other.
    const f = h.lift ? freeFrom(t, h.lift, r.q) : null;
    const why = f && !f.release ? `lifts its hold on ${h.lift} alone; ${f.open.length ? `it stays held behind ${andList(f.open)}` : 'it keeps its own park'}` : 'nothing else lets it start, and once you do the next pass can start it';
    return h.act
      ? { kind: 'held', need: h.text, ...(h.lift ? { lifts: h.lift } : {}), actions: [['start', why], ['not-now']] }
      : { kind: 'held', need: h.text, actions: [['done', 'only you can do this step; once you have, done notes it and the next pass reads the hold again: it starts once your step shows, and stays on your list until then'], ['not-now']] };
  }
  if (t.state === 'parked' && !isHeld(t)) {
    const need = parkNeed(t.park?.question) || 'parked, with no question recorded';
    // What its worktree holds that origin does not, as the last pass read it.
    // A gated write's exact text (park.approve) is printed whole under the question by listText; the
    // note points the session there, since it asks from this one line.
    const approval = approveOf(t) ?'Its exact text awaiting approval follows this line: show it verbatim before you ask.' : '';
    // park.stale explains a condition the pass recorded none; once a new one is recorded it no longer applies.
    const stale = t.park?.stale && t.park.clears_when?.kind === 'none' ? `${capital(t.park.stale)}.` : '';
    // The person's answer to the same ticket, cause and subject that the pass did not apply, and why.
    const earlier = r.stateDir ? earlierAnswerLine(r.stateDir, t) : null;
    const noteWith = (extra = '') => [stale, t.park?.unpushed ? `${capital(t.park.unpushed)}.` : '', routeNote(t), earlier, extra, approval].filter(Boolean).join(' ') || undefined;
    const note = noteWith();
    // A worker's park names where the resume after it starts (handoff.mjs requeueStage).
    const at = requeueStage(t)?.stage;
    const resumeNote = noteWith(at ? `A requeue resumes it at Stage ${at}.` : '');
    if (CP.interruptedPark(t)) return CP.checkpointItem(r, t, { need, note, more: [['drop', null, DROP_NOTE], ['not-now'], ...moveAction(r)] });
    if (planPark(t)) return { kind: 'plan', need, note, actions: [['answer', 'say start, discard, or the edit to make; the supervisor acts on it at its next tick: an edit is applied and the batch starts, and one it cannot apply comes back here naming why'], ['not-now']] };
    const sp = spinePark(t);
    if (sp === 'approval') return { kind: 'spine', need, note, actions: [['approve', 'its acceptance specs passed the spec check: approve records the spine done on its PR, and the tickets held behind it are released once that PR merges'], ['reject'], ['not-now']] };
    if (sp === 'specs') return { kind: 'spine', need, note, actions: [['reject', 'its acceptance specs failed the spec check, so it goes back with what to fix'], ['not-now']] };
    if (unfinishedPark(t)) return { kind: 'session', need, note, actions: [['drop', `takes it out of this batch; then /desk-admit ${t.key} triages it afresh, and admits it only once that triage finishes`], ['not-now']] };
    if (t.park?.session_step) return { kind: 'session', need: `you approved a step no worker can run: ${one(t.park.session_step.step)}`, note, actions: withDrop(r, t, [['open', STEP_WHY], STEP_DONE, STEP_ANSWER, ['not-now']]) };
    // A session park that is a browser read or design snapshot (a lane D canvas not yet saved) is queued
    // as well, since the digest and pushes skip it.
    const queued = browserRead(parkText(r, t)) ? { queued: QUEUED_READ, need: `${QUEUED_WORDS}: ${need}` } : {};
    if (sessionPark(parkText(r, t))) return { kind: 'session', need, note, ...queued, actions: withDrop(r, t, [['open', sessionWhy(parkText(r, t))], ...handBack(r, t), SESSION_DONE, ['not-now']]) };
    if (needsSession(t)) return { kind: 'session', need, note, ...queued, actions: withDrop(r, t, [['open', SESSION_WHY], ...handBack(r, t), SESSION_DONE, ['not-now']]) };
    if (triagePark(t)) return { kind: 'session', need, note, actions: withDrop(r, t, [['open', "it needs splitting or its ticket links fixing, which a worker can't do, so it needs a person"], SESSION_DONE, ['not-now']]) };
    // A browser read waits here for the next interactive session to take, and is never pushed (digest
    // openQuestions, question-arms duePushes); a design snapshot's is grouped as the artifacts item (collect).
    if (browserRead(parkText(r, t))) return { kind: 'parked', queued: QUEUED_READ, need: `${QUEUED_WORDS}: ${need}`, note,
      actions: [...withDrop(r, t, [['resume', 'do the browser read in this session, then resume with what it showed, and a worker finishes it'], ['not-now']]), ...moveAction(r)] };
    const { taken, overrides } = readDecisions(r.stateDir);
    const overridden = new Set(overrides.map((o) => o.override_of));
    const offer = taken.filter((d) => d.ticket === t.key && !d.lever && !overridden.has(d.id)).slice(-DECISIONS_SHOWN).reverse()
      .map((d) => [`override ${d.id}`, null, `took "${cut(one(d.chose), 40)}" on "${cut(one(d.question), 60)}"`]);
    // A step only the person or another account takes: nothing a worker does moves it, so no action is
    // the recommendation, and resume reads its PR on GitHub before it requeues (record).
    const step = personOnlyStep(parkText(r, t));
    if (step) return { kind: 'parked', personOnly: step, need: `a step only a person or another account takes: ${plainTerms(step)}${one(parkText(r, t)) === step ? '' : ` (${need})`}`, note: resumeNote,
      actions: [['resume', null, PERSON_RESUME_NOTE], ['drop', null, DROP_NOTE], ['not-now'], ...moveAction(r), ...offer] };
    // No bare answer: it would leave the ticket parked, and desk-q still counting it.
    return { kind: 'parked', need, note: resumeNote, actions: [...withDrop(r, t, [['resume', IA.installWhy(t) ?? 'a worker finishes it once it has your answer'], ['not-now']]), ...moveAction(r), ...offer] };
  }
  // Queued since before the last pass: no pass starts it and no answer admits it (desk-q-model admitCmds).
  if (x.k === 'unadmitted') {
    return { kind: 'unadmitted', need: 'not admitted: its queue entry has stayed queued past a pass, and no pass starts a queued ticket',
      why_you: 'admitting a ticket is yours: no pass admits one, so only you drop it and admit it again with /desk-admit',
      actions: [['drop', `takes it out of this batch; then /desk-admit ${t.key} triages it afresh and admits it behind its blockers`], ['not-now']] };
  }
  const stalled = OW.stalledItem(r, t); if (stalled) return stalled; // else its questions, as the digest page words them, so a put-off entry keys to the same text
  // `r.register`: a caller's own read-only register; unset, it is read there with writes on.
  const need = one(openQuestions({ ...digestList(r)[0], triage: (k) => triageOf(r, k) }, {}, r.register, r.q).find((q) => q.ticket === t.key && q.kind === 'triage')?.text) || `${t.open_questions} triage question(s) open`;
  return { kind: 'triage', need, actions: [['answer', 'answering clears its questions, so the next pass can start it'], ['not-now']] };
}

// The question and inputs an item is put off under. A park is keyed as answer.mjs records it, to its
// question and park inputs; anything else to its ticket and kind, since several tickets share a need's
// words, with its need, PR head and the settled states of any blockers it names as inputs, so a moved
// head or a blocker added, removed or done brings it back. A PR's need is left out: it carries the age
// of its running checks. An outside hold's need is keyed without its blockers' Jira statuses.
// `legacy` reads an entry's inputs as recorded before blockers were settled, so an older entry stays
// put off while what it keys to is unchanged.
// Each is keyed (not-now.mjs) by the row's key as its ticket, a cause, and a subject: a park's cause is
// `park` and its subject its question; anything else's cause is the word after its key in its question.
const PARK_KINDS = ['parked', 'session', 'spine', 'plan'];
const KEPT_ASKS = ['reviewer', 'drift', 'tmpfs', 'standing'];
const offAs = (t, cause, inputs, rest = {}) => ({ ticket: t.key, cause, subject: '', question: `${t.key} ${cause}`, inputs, ...rest });
function putOffKey(r, t, item) {
  if (PARK_KINDS.includes(item.kind)) return { ticket: t.key, cause: 'park', subject: t.park?.question ?? '', question: t.park?.question ?? '', inputs: t.park?.inputs ?? {} };
  // A step: what waits on it in every batch of the repo, not its need, which names only those passed.
  if (item.kind === 'step') return offAs(t, 'step', { ticket: t.key, waiting: item.waiting.join(', ') });
  if (item.kind === 'follow') return offAs(t, 'follow-on', { ticket: item.ticket, steps: item.rawNeed ?? item.need });
  // A usage hold is the same hold while its limit and reset stand: a new one brings it back.
  if (item.kind === 'usage') return offAs(t, 'usage', { ticket: t.key, limit: String(r.q?.usage_hold?.type ?? ''), resets: String(r.q?.usage_hold?.resets_at ?? '') });
  // A ticket newly held behind it brings it back.
  if (item.finished) return offAs(t, 'finished', { blocker: item.finished, waiting: item.waiting.join(', ') });
  if (item.planFirst) return planFirstPutOff(item.planFirst);
  // A blocker's open PR: another PR opened brings it back.
  if (item.blocker) return offAs(t, 'link', { ticket: item.ticket, blocker: item.blocker, ...(item.openPr ? { prs: item.openPr } : {}) });
  // A promotion PR opened, or one that changes state, brings it back.
  if (item.unpromoted) return offAs(t, 'unpromoted', { ticket: item.ticket, blocker: item.waitsOn, branch: item.unpromoted.branch, pr: String(item.unpromoted.pr ?? 'none'), state: item.unpromoted.state });
  if (item.promotion != null) return offAs(t, 'red', { 'pr-head': item.head, checks: item.checks.join(', ') });
  // A push, or a ticket newly held behind it, brings it back.
  if (item.epicReview != null) return offAs(t, 'review-spent', { 'pr-head': item.head, holds: item.holds.join(', ') });
  if (item.promotionOwner != null) return offAs(t, 'stale', { 'pr-head': item.head, owner: item.owner, next: item.next });
  // A push or a new target brings it back (its key names the head, too).
  if (item.promotionApprove != null) return offAs(t, 'approve', { 'pr-head': item.head, target: String(item.target ?? '') });
  if (item.kind === WT.REMIND) { const { of, inputs, legacy } = WT.remindPutOff(item); return offAs({ key: of }, WT.REMIND, inputs, { legacy }); }
  // An ask desk keeps up to date itself is the same ask while its id stands: new wording brings nothing back.
  if (item.kind === 'ask' && KEPT_ASKS.includes(item.settles)) return offAs(t, 'ask', { ticket: t.key }, { legacy: ({ need, ...was }) => was });
  const inputs = { ticket: t.key };
  if (item.kind === 'pr') inputs['pr-head'] = t.pr_status?.head ?? '';
  else inputs.need = item.putOffNeed ?? item.rawNeed ?? item.need;
  if (item.approval) inputs.approvals = (t.pr_status?.approvals ?? []).join(', ') || 'none';
  if (item.answered) inputs.answered = item.answered;
  // A worktree item led by its park's reason holds the worktree's state in its note: a new hold brings it back.
  if (item.kind === 'worktree' && item.note) inputs.hold = item.note;
  const blockers = blockerStates(r, t);
  if (blockers || item.kind === 'held') inputs.blockers = blockers;
  const legacy = (was) => {
    const out = { ...was };
    if (typeof out.blockers === 'string') out.blockers = blockerList(out.blockers.split(',').filter(Boolean).map((p) => { const i = p.lastIndexOf(':'); return [p.slice(0, i), p.slice(i + 1)]; }));
    // A ticketless PR's was keyed on its whole need.
    if (item.kind === 'ticketless' && out.need === item.need) out.need = item.putOffNeed;
    if (item.putOffNeed && typeof out.need === 'string') out.need = out.need.replace(LEGACY_HOLD, '($1)');
    return out;
  };
  return offAs(t, item.kind, inputs, { legacy });
}
// The ticket an item is about, as desk-q's TICKET column shows it: `item.ticket` where it has one, else
// its key past a follow:, link:, unpromoted: or step: prefix.
export const itemKey = (t, item) => item.ticket ?? (/^(follow|link|unpromoted|step):/.test(t.key) ? t.key.replace(/^[a-z]+:/, '').split(':')[0] : t.key);
// lookup, with an entry recorded in an older form read through the key's `legacy`.
function lookupItem(register, key) {
  const l = lookup(register, key);
  if (l.status !== 'changed' || l.expired || !key.legacy) return l;
  const was = key.legacy(l.entry.inputs ?? {});
  return inputsHash(was) === inputsHash(key.inputs) ? { status: l.entry.dismissed ? 'dismissed' : 'put_off', entry: l.entry } : { ...l, line: changedLine(l.entry, changes(was, key.inputs)) };
}

// The put-off entry in `register` of ticket or PR row `x` of batch `r`, keyed as its item is whatever its
// kind, while it is put off with the inputs it has now, else null. It asks GitHub nothing and writes
// nothing, its item being built from `register` too: the wait graph reads who owns each row's put-off through it (wait-graph.mjs offOf).
export function rowPutOff(r, x, register) {
  const l = lookupItem(register, putOffKey(r, x.t, itemOf(r.register ? r : { ...r, register }, x)));
  return l.status === 'put_off' ? l.entry : null;
}

// A needs row as an item, and what the not-now register says of it: the one rule desk-q's count and
// this list both go by. An item put off with unchanged inputs is asked again once it offers an action
// it did not offer then. An entry from before entries recorded actions is asked again once, and
// records them. Every way of putting an item off records them since (stampActions), so one written
// since without them is an item no batch listed when it was put off: it stays put off on its inputs.
const ACTIONS_SINCE = Date.parse('2026-11-01T15:00:00Z');
const recordedBefore = (e) => !(Date.parse(e.at) >= ACTIONS_SINCE);
// How many held tickets of r's batch wait behind `key`: held by it, or by a ticket held behind it.
export const heldBehind = (r, key) => heldBehindOf(r.q, key).size;
// How many held tickets wait behind a repo-level item, over the [batch, ticket] pairs it stands for:
// each one's held tickets, once each per batch, plus the pairs themselves where `self` (a step's
// waiting tickets wait on it; an unset row's parked tickets are the item, not behind it).
function heldBehindAll(pairs, self = false) {
  const all = new Set();
  for (const [b, key] of pairs) {
    if (self) all.add(`${b.stateDir}\t${key}`);
    for (const k of heldBehindOf(b.q, key)) all.add(`${b.stateDir}\t${k}`);
  }
  return all.size;
}
const behindWords = (n) => (n === 1 ? '1 ticket waits behind this' : `${n} tickets wait behind this`);
const stillListed = (r, key) => stillWords(heldBehind(r, key));
function judged(r, x, register, reads = null) {
  const item = itemOf(r, x, reads);
  const l = lookupItem(register, putOffKey(r, x.t, item));
  // A listed item says how many held tickets wait behind it, and ranks by that (collect). One out of
  // review tries names them already, in every batch of its repo (stuckPlain), so it only ranks, by those.
  const holds = heldInRepo(r.q, x.t.key);
  const named = holds.length > 0 && String(item.need ?? '').includes(holdsLine(holds, x.t.key));
  const behind = named ? holds.length : heldBehind(r, x.t.key);
  const counted = behind > 0 ? { ...item, need: named ? item.need : `${item.need} (${behindWords(behind)})`, behind } : item;
  if (l.status !== 'put_off') return { item: counted, l };
  const shown = behind >= HOLDS_BACK ? { ...item, need: `${item.need} (${holdingWords(behind)})`, behind } : item;
  const was = Array.isArray(l.entry.actions) ? l.entry.actions : null, now = verbsOf(item);
  if (was ? now.every((a) => was.includes(a)) : !recordedBefore(l.entry)) return shown === item ? { item, l } : { item: shown, l: { status: 'holding', entry: l.entry } };
  return { item: shown === item ? counted : shown, l: { status: 'changed', entry: l.entry, line: changedLine(l.entry, [`actions ${was ? was.join(', ') : '(not recorded)'} → ${now.join(', ')}`]) } };
}

// Records on a ticket's put-off entry the actions its item offers now, so one it gains later brings it
// back (judged). answer.mjs and not-now.mjs add call it once they have put a question off, as this
// file's not-now does: neither knows an item's actions. The batch is the one whose state directory is
// `stateDir`. Returns the actions recorded, or null where that batch lists no item for the ticket or
// the item is keyed to another question than the one put off: an older entry of the item's own is
// never stamped, or the actions it gained since would hide it again.
export function stampActions({ stateDir, ticket, question, now = Date.now(), repos = loadRepos(now) }) {
  const r = repos.find((b) => b.q && resolve(b.stateDir) === resolve(stateDir));
  const x = r && needsRows(r).find((y) => y.t.key === ticket);
  const item = x && itemOf(r, x, null, READS);
  return item && questionKey(putOffKey(r, x.t, item).question) === questionKey(question) ? stampItem(r, x, item) : null;
}
// `by`, where given, is who owns the put-off, written over the entry's own.
function stampItem(r, x, item, by = null) {
  const l = lookupItem(readRegister(r.stateDir), putOffKey(r, x.t, item));
  if (l.status !== 'put_off') return null;
  const actions = verbsOf(item);
  if (l.entry.actions?.join() !== actions.join() || (by && l.entry.by !== by)) addPutOff({ ...l.entry, actions, ...(by ? { by } : {}) }, r.stateDir);
  return actions;
}

// desk-q's NEEDS YOU count for a batch, or for a repo row of several (each row keyed in its own batch,
// `b`): the rows that need the person (`rows`), plus its person's-step items (stepItems), as
// `shown`, less `putOff`, those put off with unchanged inputs. A row held only by a person's step
// is in `stepRows`, not `rows`, while a step holding it is not put off: it needs the person, but is
// counted once, through its step item. A reader that draws "not in rows" as put off draws
// `stepRows` apart (desk-q under Waiting, behind the item), so a held row is drawn put off only while
// no item holding it is listed (each put off or dismissed).
// `items` are the counted items that are not ticket rows (steps, follow-ons, asks, sign-ins, …), each
// { r, t, item }, so a reader can draw a row for every one it counts; `offItems` those put off.
// Items a session can take (forSession) are not in `shown` or `items`: `follows` lists those nobody has
// taken on and `checking` those a session has claimed (followChecks, stoppedFlow), desk-q's "For a session".
// Items for information only (forInfo) are in neither either: `fyi` lists them, and `fyiRows` holds the
// ticket rows whose step is another person's (step-owner.mjs), each with its item.
export function needsCount(r) {
  const registers = new Map();
  const register = (b) => { if (!registers.has(b.stateDir)) registers.set(b.stateDir, readRegister(b.stateDir)); return registers.get(b.stateDir); };
  const rows = [], held = [], own = (r.batches ?? [r]).filter((x) => x.q), asked = WT.reviewWaiting(own);
  let putOff = 0;
  const items = [], offItems = [], offRows = [], fyi = [], fyiRows = new Map();
  // An item that is no ticket row, by its register entry: put off, dropped (neither listed nor
  // counted), or listed in `into`, `listed` saying so. `dir` is the state folder it is put off in.
  const place = (s, dir, listed = () => {}, into = items) => {
    const st = lookupItem(register({ stateDir: dir }), putOffKey(s.r, s.t, s.item)).status;
    if (st === 'dismissed') return;
    if (st === 'put_off') { putOff++; offItems.push(s); } else { into.push(s); listed(); }
  };
  // A batch's base-sync, base-push and subscription-off items are no ticket's row, so they are items.
  for (const x of countedBatchRows(r)) {
    const { item, l } = judged(x.b, x, register(x.b));
    if (l.status === 'dismissed') continue;
    if (l.status === 'put_off') { putOff++; offItems.push({ r: x.b, t: x.t, item }); } else items.push({ r: x.b, t: x.t, item });
  }
  for (const x of needsRows(r)) {
    const b = x.b ?? r;
    if (stepHeld(b, x) || noPrHeld(b, x) || planFirstHeld(b, x)) { held.push(x); continue; }
    const j = judged(b, x, register(b));
    if (asked.takes(b, x, j.item)) fyiRows.set(x, j.item); else if (j.l.status === 'put_off') { putOff++; offRows.push({ r: b, t: x.t, item: j.item, l: j.l }); } else if (forInfo(j.item)) fyiRows.set(x, j.item); else rows.push(x);
  }
  const live = new Set(), liveNoPr = new Set();
  for (const s of stepItems((r.batches ?? [r]).filter((x) => x.q))) place(s, s.dir, () => live.add(s.item.step), forInfo(s.item) ? fyi : items);
  for (const s of (r.batches ?? [r]).filter((x) => x.q).flatMap(noPrItems)) place(s, s.r.stateDir, () => liveNoPr.add(`${s.r.stateDir}\t${s.item.finished}`));
  // A plan-first item put off or dropped is still listed while HOLDS_BACK or more wait behind it.
  const livePlanFirst = new Set();
  for (const s of (r.batches ?? [r]).filter((x) => x.q).flatMap(planFirstItems)) {
    const st = lookupItem(register(s.r), putOffKey(s.r, s.t, s.item)).status;
    const holding = s.behind >= HOLDS_BACK;
    if (st === 'dismissed' && !holding) continue;
    if (st === 'put_off' && !holding) { putOff++; offItems.push(s); } else { items.push(s); livePlanFirst.add(s.r.stateDir); }
  }
  // A row held by a step or a blocker with no PR is drawn as needing the person while that item is listed.
  const stepRows = held.filter((x) => {
    const b = x.b ?? r;
    return startSteps(b.q, x.t, b.ctx?.stepOf).some((k) => live.has(k)) || unmergedBlockers(b.q, x.t).some((k) => liveNoPr.has(`${b.stateDir}\t${k}`))
      || (planFirstHeld(b, x) && livePlanFirst.has(b.stateDir));
  });
  // A follow item a session can do (forSession) is counted apart from what needs the person: `follows`
  // those nobody has taken on, `checking` those a session has a live claim on (item.claim), neither in
  // `shown`. One that needs a person is in `items`, unless a session has claimed it.
  const follows = [], checking = [];
  for (const b of (r.batches ?? [r]).filter((x) => x.q)) {
    const off = [];
    for (const f of followChecks(b, register(b), Date.now(), off)) (f.item.claim ? checking : forInfo(f.item) ? fyi : forSession(f.item) ? follows : items).push(f);
    putOff += off.length;
    offItems.push(...off);
  }
  for (const f of (r.batches ?? [r]).filter((x) => x.q).flatMap((b) => [...linkItems(b), ...unpromotedItems(b), ...promotionItems(b), ...epicReviewItems(b), ...ownerItems(b), ...prodGateItems(b), ...standingPromotionItems(b), ...baseRedItems(b), ...repairWaitItems(b), ...baseNoCiItems(b), ...duplicateItems(b)])) place(f, f.r.stateDir, undefined, forInfo(f.item) ? fyi : items);
  for (const s of [...reviewerItems(own), ...faultItems(own), ...OH.outageHoldItems(own), ...offlineRunnerItems(own)]) place(s, s.dir);
  for (const s of [...NL.signinItems(own), ...NL.trustItems(own), ...NL.codexStopItems(own), ...NL.codexRefusedItems(own), ...NL.triageRouteItems(own), ...NL.admissionPairItems(own), ...NL.routeHoldItems(own), ...pageItems(own, { home: true })]) place(s, s.dir);
  // A PR no ticket owns waiting on its requested reviewer is theirs, not the person's: not counted.
  // An item for information only (forInfo) is listed in `fyi`, in no count; put off or dropped, it stays so.
  for (const s of [...askItems(r.batches ?? [r]), ...stalledItems(own), ...mergeStalls(own), ...unblockStops(own), ...repoStalledItems(own), ...personHoldItems(own), ...deadRootItems(own), ...TL.ticketlessItems(TL.ticketlessNow(own)), ...cloudItems(own), ...routedItems(own), ...proposalItems(own), ...stuckItems(own), ...PUN.unreadPrItems(own, ghRepoOf), ...remindersOf(own, asked)]) {
    if (!s.item.waitingOn || forInfo(s.item)) place(s, s.dir, undefined, forInfo(s.item) ? fyi : !forSession(s.item) ? items : s.item.claim ? checking : follows);
  }
  return { shown: rows.length + items.length, putOff, rows, stepRows, items, offItems, offRows, follows, checking, fyi, fyiRows };
}

// Every put-off needsCount counts for batch `r` but its plan-first item, which the digest reads from
// the queue itself (digest.mjs putOffQuestions), as the digest lists them: { key, kind, need, at, by,
// held }, `key` as desk-q's TICKET column shows it, `at` and `by` from its not-now entry, and `held`
// the held tickets waiting behind it. Ticket rows (`offRows`) come with every kind, a parked one
// included, marked `row`: the digest drops a row whose ticket its own put-off questions already list.
export function putOffItems(r) {
  const { offItems, offRows } = needsCount(r);
  const its = (item, l, held, key) => ({ key, kind: item.kind, need: one(item.need ?? ''), at: l.entry?.at ?? null, by: l.entry?.by ?? null, held });
  return [
    ...offItems.filter((s) => !s.item.planFirst && !PARK_KINDS.includes(s.item.kind)).map((s) => its(s.item,
      lookupItem(readRegister(s.dir ?? s.r.stateDir), putOffKey(s.r, s.t, s.item)), s.item.behind ?? s.behind ?? (s.r.q ? heldBehind(s.r, s.t.key) : 0), itemKey(s.t, s.item))),
    ...offRows.map((x) => ({ ...its(x.item, x.l, heldBehind(x.r, x.t.key), x.t.key), row: true })),
  ];
}
// Each batch's putOffItems, keyed by its resolved state folder, over every batch desk-q loads; a load
// that fails lists none.
export function putOffItemsByState(now = Date.now()) {
  const out = new Map();
  let repos;
  try { repos = loadRepos(now); } catch { return out; }
  for (const r of repos.filter((x) => !x.error && x.q)) {
    try { out.set(resolve(r.stateDir), putOffItems(r)); } catch { /* a batch that cannot be read lists none */ }
  }
  return out;
}

// The batches `word` names, else every batch desk-q's home screen shows.
const scopeOf = (repos, word) => (word ? batchesNamed(repos, word) : { named: null, scope: shownRepos(repos, false) });

// Every item desk-q counts as needing the person, in the batches `word` names (all when null), less
// those put off with unchanged inputs (`putOff` counts, `offList` lists). One whose inputs changed says what did.
// A usage-limit hold is a note (`usage`) in neither count; a base-push or subscription-off item is in both.
// `reads` (READS) is how a draft whose review left gaps quotes them from GitHub; null reads none.
// `ciRed` (READS.ciRed) reads the red-main issues assigned to the person; null reads none.
// `baseState` (READS.baseState) reads a base red item's checks on the base; null goes by the record.
// `othersPrs` (READS.othersPrs) reads the open PRs for the other-authors item; null reads none.
// `copies` (READS.copies) reads the design copies on a batch's base; null takes every artifact as unread.
// `waits` (READS) reads the PRs that wait on a review; null goes by the record.
// `only` keeps only the items keyed so, and `rows` judges only that ticket's row (needs-you-only.mjs onlyArgs).
export function collect({ word = null, now = Date.now(), repos = loadRepos(now, word), reads = READS, ciRed = reads?.ciRed ?? null, baseState = reads?.baseState ?? null, othersPrs = reads?.othersPrs ?? null, copies = reads?.copies ?? null, waits = reads, only = null, rows = null } = {}) {
  const { named, scope } = scopeOf(repos, word);
  // A batch held on a usage limit lifts by itself: shown as a note, never an item (USAGE_ITEM).
  const items = [], off = [], offList = [], usage = [];
  let putOff = 0;
  const seen = new Map();
  const unsetIn = (slug, k) => { const id = `${slug}\t${k}`; if (!seen.has(id)) seen.set(id, repoPermissionUnset(slug, k)); return seen.get(id); };
  const groups = new Map();
  // Tickets parked on a §3 row set but not at `yes`, by repo and refused-command signature (gapItem).
  const settings = new Map();
  const settingIn = (slug, k) => { const id = `${slug}\t${k}`; if (!settings.has(id)) settings.set(id, repoPermission(slug, k)); return settings.get(id); };
  const gaps = new Map();
  const ticketItem = (r, t, item, l, since) => {
    if (l.status === 'changed') item.need = `${item.need} (${l.line})`;
    items.push({ r, t, ...item, since, broken: PRODUCTION_BROKEN.test(t.park?.question ?? '') });
  };
  // Tickets parked on a claude.ai artifact no session has read, by repo: one item each (artifactsItem).
  const unread = new Map();
  // Each batch's readable copies (savedOnBase), by repo slug and base.
  const copiesIn = new Map();
  // The repo-level and step items, put off under their own key as any other item is.
  // `dir` is where it is put off, its batch's state folder unless the item names another.
  // `behind` held tickets wait behind it: it says so and ranks by that, as a ticket's item does (judged).
  // `say` false ranks it without the words. `holds`: put off, it is still listed while HOLDS_BACK or more
  // wait behind it, as a ticket's item is. One put off is kept in `off`, unlisted, for a drop to find;
  // one dropped is neither listed nor counted.
  const repoItem = (r, t, item, since, dir = r.stateDir, behind = 0, say = true, holds = false) => {
    const key = putOffKey(r, t, item);
    const l = lookupItem(readRegister(dir), key);
    const holding = (l.status === 'put_off' || l.status === 'dismissed') && holds && behind >= HOLDS_BACK;
    if (l.status === 'dismissed' && !holding) return;
    if (l.status === 'put_off' && !holding) { putOff++; off.push({ r, t, ...item, putOffKey: key, putOffDir: dir, since }); offList.push({ r, t, ...item, entry: l.entry, putOffDir: dir }); return; }
    if (l.status === 'changed') item.need = `${item.need} (${l.line})`;
    if (behind > 0 && say) item.need = `${item.need} (${(holding ? holdingWords : behindWords)(behind)})`;
    items.push({ r, t, ...item, putOffKey: key, putOffDir: dir, since, broken: false, ...(behind > 0 ? { behind } : {}) });
  };
  // A list of one item's key reads GitHub for the PRs of that key alone, and has the others as the last pass did. A
  // reminder's key names its requests, so any PR may be one of them.
  const readsOf = (key) => (only == null || key === only || WT.isRemind(only) ? waits : null);
  const inScope = scope.filter((x) => !x.error && x.q), theirRepos = repos.filter((x) => !x.error && x.q && inScope.some((y) => y.slug === x.slug)), asked = WT.reviewWaiting(theirRepos, readsOf);
  for (const r of inScope) {
    const register = readRegister(r.stateDir);
    for (const x of [...batchRows(r), ...needsRows(r)].map((y) => asked.row(r, y)).filter(Boolean)) {
      if ((rows && x.t.key !== rows) || stepHeld(r, x) || noPrHeld(r, x) || planFirstHeld(r, x)) continue;
      if (x.usage) {
        const l = lookupItem(register, putOffKey(r, x.t, itemOf(r, x)));
        if (!['put_off', 'dismissed'].includes(l.status)) usage.push({ r, text: usageHoldOf(r) });
        continue;
      }
      const { item, l } = judged(r, x, register, reads);
      if (asked.takes(r, x, item) || l.status === 'dismissed') continue;
      // A put-off batch-wide hold is no ticket row, so a drop finds it in `off` as a repo-level item.
      if (l.status === 'put_off') { putOff++; offList.push({ r, t: x.t, ...item, entry: l.entry }); if (!r.q.tickets?.[x.t.key]) off.push({ r, t: x.t, ...item, putOffKey: putOffKey(r, x.t, item), putOffDir: r.stateDir }); continue; }
      const since = x.baseSync ? timeOf(r.q.base_sync_stuck.since) : x.baseFixStart ? timeOf(r.q.base_fix.start.since) : x.basePush ? timeOf(r.q.base_push_ask.since) : x.approveBatch ? timeOf(r.q.merge_tap.since) : x.subOff ? timeOf(r.q.subscription_off.since) : timeOf(x.t.park?.since ?? (x.pr ? x.t.undraft?.at : null) ?? x.t.added_at);
      const row = item.kind === 'parked' ? unsetRowOf(r, x.t, unsetIn) : null;
      if (row) {
        const id = `${r.slug}\t${row}`;
        if (!groups.has(id)) groups.set(id, { r: standingOf(repos, r), key: row, parked: [] });
        groups.get(id).parked.push({ r, t: x.t, since });
        continue;
      }
      const urls = item.kind === 'parked' && !item.personOnly && !forInfo(item) ? designParkUrls(x.t.park?.question) : null;
      if (urls?.length) {
        if (!unread.has(r.slug)) unread.set(r.slug, { r: standingOf(repos, r), parked: [] });
        // Read once per repo in a listing: a design published since the park is a copy.
        // Keyed by base too: each batch reads what is saved on its own base. Through the read it is
        // given (`copies`), so a collect without it starts no git and takes every URL as unread.
        const at = `${r.slug}\0${baseOf(r)}`;
        if (!copiesIn.has(at)) copiesIn.set(at, copies ? copies(r) : null);
        const saved = copiesIn.get(at);
        unread.get(r.slug).parked.push({ r, t: x.t, since, urls, unread: saved ? uncopied(r, urls, saved) : urls });
        continue;
      }
      const gap = item.kind === 'parked' ? gapOf(x.t.park?.question, (k) => settingIn(r.slug, k)) : null;
      if (gap) {
        const id = `${r.slug}\t${gap}`;
        if (!gaps.has(id)) gaps.set(id, { r: standingOf(repos, r), row: gap, setting: settingIn(r.slug, gap), parked: [] });
        gaps.get(id).parked.push({ r, t: x.t, since, item, l });
        continue;
      }
      ticketItem(r, x.t, item, l, since);
    }
  }
  // A step once for its repo, over every readable batch of it, listed where a batch in scope waits on it.
  for (const slug of new Set(inScope.map((x) => x.slug))) {
    const dirs = new Set(inScope.filter((x) => x.slug === slug).map((x) => resolve(x.stateDir)));
    for (const s of stepItems(repos.filter((x) => x.slug === slug && !x.error && x.q))) {
      if ([...s.in].some((b) => dirs.has(resolve(b.stateDir)))) repoItem(s.r, s.t, s.item, s.item.since, s.dir, s.behind, s.said);
    }
  }
  // An item a session has a live claim on (claim), a check or a stopped flow, is that session's: in
  // `checking`, not listed, until it is done or the claim lapses. Put off or dropped, it stays so.
  const checking = [];
  const claimable = (f, claim) => {
    const key = claim && putOffKey(f.r, f.t, f.item);
    if (claim && !['put_off', 'dismissed'].includes(lookupItem(readRegister(f.r.stateDir), key).status)) checking.push({ r: f.r, t: f.t, ...f.item, claim, holding: holdingOf(f.r.q, f.t.key), putOffKey: key, putOffDir: f.r.stateDir, since: f.item.since, broken: false });
    else repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind ?? 0);
  };
  for (const f of inScope.flatMap((b) => [...followItems(b, only && !only.startsWith(FOLLOW) ? null : reads), ...linkItems(b), ...unpromotedItems(b), ...duplicateItems(b)])) claimable(f, f.item.kind === 'follow' ? liveClaim(f.r, f.t.key, readRegister(f.r.stateDir), now) : null);
  for (const f of inScope.flatMap(noPrItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, f.said);
  for (const f of inScope.flatMap(planFirstItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, true, true);
  for (const f of inScope.flatMap((b) => baseRedItems(b, baseState))) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  for (const f of inScope.flatMap(repairWaitItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  for (const f of inScope.flatMap(baseNoCiItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  // Its need names the follow items waiting on it, so it ranks by them without saying the count.
  for (const f of inScope.flatMap(promotionItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  // Its need names the tickets it holds in every batch of its repo.
  for (const f of inScope.flatMap(epicReviewItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  for (const f of inScope.flatMap(ownerItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  for (const f of inScope.flatMap(prodGateItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir, f.behind, false);
  for (const f of inScope.flatMap(standingPromotionItems)) repoItem(f.r, f.t, f.item, f.item.since, f.r.stateDir);
  for (const slug of new Set(inScope.map((x) => x.slug))) {
    const all = repos.filter((x) => x.slug === slug && !x.error && x.q);
    for (const s of [...reviewerItems(all), ...faultItems(all), ...OH.outageHoldItems(all), ...offlineRunnerItems(all)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir, s.behind ?? 0, false);
  }
  for (const s of stalledItems(inScope, now)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of [...mergeStalls(inScope), ...unblockStops(inScope)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of repoStalledItems(inScope, now)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of personHoldItems(inScope, now)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of deadRootItems(repos, inScope)) repoItem(s.r, s.t, s.item, s.item.since, s.dir, s.behind);
  const loginRow = (mine) => loginHome(repos, named, mine, now);
  for (const s of [...NL.signinItems(inScope, loginRow), ...NL.trustItems(inScope, loginRow), ...NL.codexStopItems(inScope, loginRow), ...NL.codexRefusedItems(inScope), ...NL.triageRouteItems(inScope), ...NL.admissionPairItems(inScope), ...NL.routeHoldItems(inScope), ...ownerUnsetItems(repos, named, now)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of pageItems(inScope)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of leaseTrialItems(repos, named, now)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of [...macosWaitItems(repos, named, now), ...MI.modelsItems(loginRow, now)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const s of askItems(scope, now)) claimable(s, s.item.claim);
  for (const s of [...proposalItems(inScope), ...stuckItems(inScope, now), ...PUN.unreadPrItems(inScope, ghRepoOf)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  // What waits on a colleague, a review asked of them or a step routed to them, is listed in `waiting`, never as the person's item. A routed step put off stays so.
  const waiting = asked.entries().filter((i) => inScope.includes(i.r)), adopted = TL.ticketlessNow(inScope, readsOf), unowned = TL.ticketlessItems(adopted), routed = routedItems(inScope), rest = theirRepos.filter((x) => !inScope.includes(x));
  // Its key names the PRs it lists, so an answer naming it reads their reviewers as the list did.
  const house = housekeeping(repos, named, now, { readsOf: () => (only == null || only.startsWith(TL.HOUSEKEEPING) ? waits : null) });
  for (const s of [...unowned, ...house, ...routed]) {
    const key = putOffKey(s.r, s.t, s.item), off = s.item.kind === 'routed' && ['put_off', 'dismissed'].includes(lookupItem(readRegister(s.dir), key).status);
    if (s.item.waitingOn && !off) waiting.push({ r: s.r, t: s.t, ...s.item, putOffKey: key, putOffDir: s.dir, broken: false });
    else repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  }
  for (const s of [...cloudItems(inScope), ...WT.reminderItems([...asked.entries(), ...unowned, ...routed, ...TL.ticketlessItems(TL.ticketlessNow(rest, readsOf)),...routedItems(rest)], now)]) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  // Unscoped, every configured repo: a quiet repo, which the home screen does not show, is where a lane goes stale.
  if (ciRed) for (const s of ciRedItems(repos, word ? scope : repos, ciRed)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  if (othersPrs) for (const s of othersPrItems(repos, word ? scope : repos, othersPrs, now)) repoItem(s.r, s.t, s.item, s.item.since, s.dir);
  for (const g of groups.values()) repoItem(g.r, { key: `${UNSET}${g.key}` }, unsetItem(g), finite(Math.min(...g.parked.map((p) => p.since ?? Infinity))), g.r.stateDir, heldBehindAll(g.parked.map((p) => [p.r, p.t.key])));
  for (const g of gaps.values()) {
    if (g.parked.length >= GAP_MIN) repoItem(g.r, { key: `${GAP}${g.row}` }, gapItem(g), finite(Math.min(...g.parked.map((p) => p.since ?? Infinity))), g.r.stateDir, heldBehindAll(g.parked.map((p) => [p.r, p.t.key])));
    else for (const { r, t, item, l, since } of g.parked) ticketItem(r, t, item, l, since);
  }
  for (const g of unread.values()) repoItem(g.r, { key: ARTIFACTS }, artifactsItem(g), finite(Math.min(...g.parked.map((p) => p.since ?? Infinity))), g.r.stateDir, heldBehindAll(g.parked.map((p) => [p.r, p.t.key])));
  const slugs = new Set((word ? scope : repos).map((x) => x.slug));
  for (const slug of slugs) {
    const r = repos.find((x) => x.slug === slug && x.batch == null);
    // An open PR that brings the copies up to date is in the housekeeping item, so it is not asked for again.
    const item = r && !r.error && !TL.templatesPrOpen(repos.filter((x) => x.slug === slug)) ? templatesItem(r, templatesRecord(slug)) : null;
    if (item) repoItem(r, { key: TEMPLATES }, item, item.since);
  }
  const flakyItems = items.filter((i) => i.t.flaky).map((i) => ({ r: i.r, key: i.t.key }));
  if (only) for (const l of [items, offList, checking, waiting]) l.splice(0, l.length, ...l.filter((i) => i.t.key === only));
  // An ask's contract is what it said, and `missing` names each field it left out, none for a session's,
  // as the four are the person's to read; any other item's is derived.
  for (const i of items) {
    i.actions = notNowLast(i.actions);
    if (i.t.flaky) i.note = RF.flakyNote(i.t, i.note);
    i.cause = causeOf(i);
    i.contract = contractOf(i);
    if (i.kind === 'ask') i.contract.missing = forSession(i) ? [] : checkItem(i).missing ?? [];
  }
  // Heads of one batch with tickets waiting behind them go in build order (its queue's), as a fork's do.
  const built = (x) => Object.keys(x.r?.q?.tickets ?? {}).indexOf(x.t.key);
  const heads = (a, b) => (a.r === b.r && (a.behind ?? 0) > 0 && built(a) >= 0 && built(b) >= 0 ? built(a) - built(b) : 0);
  items.sort((a, b) => (b.broken - a.broken) || (!!b.holdsAll - !!a.holdsAll) || ((b.behind ?? 0) - (a.behind ?? 0)) || heads(a, b) || ((a.since ?? Infinity) - (b.since ?? Infinity)) || a.t.key.localeCompare(b.t.key));
  // Green PRs whoever merges for the batch takes (desk-q batchMerging): shown, never the person's items. So is a
  // repair kept for a flaky check whose row does not need the person.
  const moving = RF.flakyMoving([...inScope.flatMap((r) => batchMerging(r).map((m) => ({ r, ...m }))), ...TL.adoptedTicketless(adopted)],
    inScope, [...items, ...inScope.flatMap((r) => needsRows(r).map((x) => ({ r, t: x.t })))]);
  // Any other repair kept for a flaky check, which no item or `moving` row says is flaky.
  const flaky = RF.flakyKept(inScope, [...moving, ...flakyItems]);
  // Tickets the orchestrator holds back for capacity (queue.mjs hold --for): shown, never the person's items.
  const held = inScope.flatMap((r) => r.rows.filter((x) => x.k === 'held').map((x) => ({ r, key: x.t.key, text: capacityText(x.t) })));
  // Tickets with a check after merge that failed, waiting on the ticket that fixes it: shown, never the person's items.
  const fixing = only ? [] : inScope.flatMap((r) => followsOf(r).map((t) => ({ r, key: t.key, on: FW.fixesAwaited(t, timeOf(outAt(r.q, t)) ?? now, now) })).filter((f) => f.on.length));
  // Parked tickets a session has claimed: never the person's items, but listed with the resume their
  // item would offer, so the session that finishes one hands it back rather than leaving it parked.
  const claimed = inScope.flatMap((r) => r.rows.filter((x) => x.k === 'waiting').flatMap((x) => {
    const h = parkHolder(r, x.t, now);
    if (!h) return [];
    let resume = null;
    try { resume = itemOf(r, x).actions.find(([a]) => a === 'resume') ?? null; } catch { /* no item: no resume offered */ }
    return [{ r, t: x.t, session: h.session, need: one(String(x.t.park?.question ?? '')), resume }];
  }));
  return { repos, scope, items, named, putOff, off, offList, moving, flaky, checking, waiting, held, fixing, usage, claimed, only };
}

// An item's actions with not-now last and never recommended: a reason an item gives it is kept as its
// note, and nothing is recommended in its place.
export const notNowLast = (actions = []) => [...actions.filter(([a]) => a !== 'not-now'),
  ...actions.filter(([a]) => a === 'not-now').map(asNote)];

const actionText = ([name, why, note], i) => `${i + 1}. ${name}${why ? ` (recommended: ${why})` : note ? ` (${note})` : ''}`;
const runLine = (r) => {
  const w = runner(r);
  return `@ ${r.name}: ${w.by === 'supervisor' ? 'run by the supervisor; an answer wakes it, and its next pass picks the answer up'
    : w.by === 'session' ? `run by a live session${w.name ? ` (${w.name})` : ''}; resumes go to it by message`
      : `passes stopped; answers wait until they resume. To resume: ${w.resume}`}`;
};

// Items of one batch sharing a cause (causeOf) are one listed item naming them all (byRoot); each
// member's own need follows on a line of its own, as each may want its own step (a review at its own
// head, say), and record takes each ticket's answer.
const dependantsText = (keys) => `(one root holds ${keys.length} items, ${andList(keys)}: each one's own step is below, and record takes each one's answer)`;
const noteOf = (i) => `${i.note ? ` ${i.note}` : ''}${i.contract?.missing?.length ? ` (${missingText(i.contract.missing)})` : ''}`;

const fyiText = (c) => `For your information: ${c.length} item${c.length === 1 ? '' : 's'} desk counts as nothing for you to do; done or gone clears one.`;
// A check session `me` claimed that something waits on (holdingOf) comes first in its own list (heldByText).
// A list of one item (`only`) gives a claimed check whole, as `claimed` does, whoever claimed it.
export function listText(c, now = Date.now(), me = process.env.CLAUDE_CODE_SESSION_ID || null) {
  const first = c.only ? claimedChecks(c, sessionItems, now) : me ? (c.checking ?? []).filter((i) => i.holding && i.claim.session === me) : [];
  if (first.length) c = { ...c, checking: c.only ? [] : c.checking.filter((i) => !first.includes(i)) };
  const top = first.flatMap((i) => (c.only ? claimedText(i, now) : heldByText(i, now)));
  const body = listBody(c, now);
  return top.length ? [...top, body].join('\n') : body;
}
function listBody(c, now) {
  const fyi = c.items.filter(forInfo);
  const mine = c.items.filter((i) => !forSession(i) && !forInfo(i)), theirs = c.items.filter((i) => forSession(i) && !forInfo(i));
  const nothing = `Nothing needs you${c.named ? ` in ${c.named.name}` : ''}.${putOffLine(c)}${movingLine(c, now)}`;
  if (!mine.length && !theirs.length && !fyi.length) return nothing;
  // A repo-level item is the person's own step, so who runs the batch says nothing about it.
  const lines = mine.length ? [...new Set(mine.filter((i) => !i.repoLevel).map((i) => i.r))].map(runLine) : [nothing];
  const repos = [...new Set(mine.map((i) => i.r))];
  const shown = byRoot(mine);
  const itemLines = (i) => {
    const waited = i.since == null ? '' : ` ${since(now - i.since)}`;
    // The need is never cut: the session asks from this line, so a recommendation or URL in it must
    // survive. A done note follows it whole: what GitHub showed when the person last said done. An ask
    // recorded without its whole contract says what it leaves out.
    lines.push(`${i.r.word} ${i.t.key} ${i.kind}${waited} | ${i.need}${noteOf(i)} | ${i.actions.map(actionText).join(' | ')}`);
    if (i.dependants) lines.push(`  ${dependantsText(i.dependants)}`, ...i.members.slice(1).map((m) => `  ${m.t.key}: ${m.need}${noteOf(m)}`));
    // A write its park waits for the person to approve: the exact text, verbatim, under the question.
    for (const m of i.members ?? [i]) {
      const a = approveOf(m.t);
      if (a) lines.push(...approvalLines(m.t.key, a));
    }
  };
  shown.forEach(itemLines);
  const n = new Set(repos.map((r) => r.slug)).size;
  if (mine.length) lines.push(`${shown.length} item${shown.length === 1 ? '' : 's'} in ${n} repo${n === 1 ? '' : 's'}.${putOffLine(c)}${movingLine(c, now)}`);
  if (theirs.length) {
    lines.push(sessionText(theirs));
    byRoot(theirs).forEach(itemLines);
  }
  if (fyi.length) {
    lines.push(fyiText(fyi));
    fyi.forEach(itemLines);
  }
  return lines.join('\n');
}

// What an item waits on, as a key items with the same cause share, so one answer can settle them all:
// the approval, check or gate holding a PR, the tickets outside the batch holding a ticket, the step
// only the person takes, or a subscription that is off. Null where the item is its own,
// as a failing check or a skipped draft is: each PR's is cleared on its own branch.
const PR_CAUSES = { trigger: (w) => [w.base ?? '', ...[...w.names].sort()].join('|'), gate: (w) => one(w.text),
  behind: (w) => w.base ?? '', green: () => '', running: () => '', hold: (w) => one(w.why ?? w.text) };
export function causeOf(i) {
  const at = (...parts) => [i.r.slug, ...parts].join(':');
  if (i.kind === 'subscription-off') return at('subscription-off', i.r.q?.subscription_off?.email ?? '');
  if (i.kind === 'parked' && i.personOnly) return at('person-step', one(i.personOnly));
  if (i.outside?.length) return at('outside', [...i.outside].sort().join('|'));
  if (i.kind !== 'pr') return null;
  const w = prWhy(i.r, i.t) ?? {};
  const ask = SO.approvalAsk(i.t, w);
  if (ask && !ask.left.length) return at('approval', ask.cause.why);
  // One whose merge waits on a Codex read is no part of a round of merges.
  return PR_CAUSES[w.code] && !w.seat ? at(`pr-${w.code}`, PR_CAUSES[w.code](w)) : null;
}

// One item as data: what listText prints for it, with its key, its cause and how many held tickets wait
// behind it. `id` is stable while the item is the same item: its batch, key and kind. `pr` is the
// ticket's PR, and `approve` the write its park waits for the person to approve, its body verbatim.
// A key record answers through recordRepoItem: an item of the repo's own, not a queue ticket's.
function repoItem(ticket) {
  return ticket.startsWith(UNSET) || ticket.startsWith(GAP) || ticket.startsWith(STEP) || ticket.startsWith(FOLLOW) || ticket.startsWith(LINK) || ticket.startsWith(UNPROMOTED) || ticket.startsWith(NOPR) || ticket === PLAN_FIRST || ticket.startsWith(PROMOTION) || ticket.startsWith(EPIC_REVIEW) || ticket.startsWith(PROMOTION_OWNER) || ticket.startsWith(PROMOTION_APPROVE) || ticket.startsWith(PROMOTE) || ticket.startsWith(BASE_RED) || ticket.startsWith(BASE_NO_CI) || ticket.startsWith(OFFLINE_RUNNER) || ticket === TEMPLATES || ticket === ARTIFACTS || ticket === REVIEWER || ticket === OH.OUTAGE_HOLD || ticket === STALLED || ticket.startsWith(`${STALLED}:`) || ticket === REPO_STALLED || ticket.startsWith(`${REPO_STALLED}:`) || ticket.startsWith(`${MERGE_STALL}:`) || ticket.startsWith(`${UNBLOCK_STOP}:`) || ticket === PERSON_HOLD || ticket.startsWith(DEAD_ROOT) || ticket === PAGE || ticket === FAULT || ticket === LEASE_TRIAL || ticket === MACOS_WAIT || MI.isModelsKey(ticket) || ticket === NL.OWNER_UNSET ||ticket.startsWith(`${NL.SIGNIN}:`) || ticket.startsWith(`${NL.TRUST}:`) || ticket.startsWith(`${NL.CODEX_STOP}:`) || ticket.startsWith(`${NL.TRIAGE_ROUTE}:`) || ticket.startsWith(`${NL.ADMISSION_PAIRS}:`) || ticket.startsWith(`${NL.ROUTE_HOLD}:`) ||ticket.startsWith(ASK) || ticket.startsWith(CI_RED) || ticket === OTHERS_PRS || ticket.startsWith(TL.TICKETLESS) || ticket.startsWith(TL.HOUSEKEEPING) || ticket.startsWith(`${CLOUD_ARCHIVE}:`) || ticket.startsWith(ROUTED) || WT.isRemind(ticket) || ticket.startsWith(PROPOSAL) || ticket.startsWith(STUCK) || ticket.startsWith(`${PUN.PR_UNREAD}:`);
}
// Whether record refuses `action` on item `i` without text: a queue ticket's by TEXT_ACTIONS; a repo
// item's only for an ask's answer (never a choice, whose options are named by the session that asked)
// and a proposal's promote where the proposal names no value.
export const needsText = (i, action) => {
  const verb = action.split(' ')[0];
  if (!repoItem(i.t.key)) return TEXT_ACTIONS[verb] === 'needs';
  if (i.kind === 'ask') return verb === 'answer' && !i.choice;
  return !!i.proposal && verb === 'promote' && !i.to;
};
// A usage hold's reset, as an ISO time (the queue keeps it in seconds), or null where the pass did not learn it.
const usageResetIso = (r) => {
  const s = r.q?.usage_hold?.resets_at;
  return s != null && Number.isFinite(Number(s)) ? new Date(Number(s) * 1000).toISOString() : null;
};
export const itemId = (i) => `${i.r.word}:${i.t.key}:${i.kind}`;
function itemJson(i, now) {
  const ticket = itemTicket(i);
  return { id: itemId(i), cause: i.cause ?? null, kind: i.kind, repo: i.r.repo, batch: i.r.word, key: i.t.key, ticket,
    ...(({ as_of, age_s }) => ({ since: as_of, waited_s: age_s }))(inputAge(i.since, now)),
    question: i.need, note: i.note || null, behind: i.behind ?? 0, production_broken: !!i.broken, repo_level: !!i.repoLevel,
    pr: itemPr(i) || null,
    approve: approveOf(i.t),
    ...(i.kind === 'follow' || forSession(i) ? { who: i.who } : {}), ...(forSession(i) ? { for_session: true } : {}), ...(forInfo(i) ? { fyi: true, ...(i.theirs ? { theirs: true } : {}), ...(i.owner ? { owner: i.owner } : {}) } : {}),
    actions: i.actions.map((a) => actionJson(i, a)),
    contract: i.contract ?? null };
}
// One action `[action, why, note]` of item `i`, as `list --json` gives it.
const actionJson = (i, [action, why, note]) => ({ action, recommended: why != null, why: why ?? null, note: note ?? null, needs_text: needsText(i, action) });

// The list as data, what `list --json` prints. With `settle` it first settles what has shipped, as list
// does (refresh), and `settled` holds the lines that says; without it, it writes nothing. `count` is
// the items that need the person; `for_session` the items a session can take (forSession), which
// `items` lists too, each `for_session`; `fyi` those listed for information only (forInfo), each `fyi`.
// `only`, an item key, lists only the items keyed so (collect's `only`). `put_off_items`: those put off; `waiting_steps`: follow steps not due yet, in no count.
// `asksOf(items, { now })`, where given, is what `asks` holds (--asks).
export function listItems({ word = null, settle = false, now = Date.now(), repos = null, reads = READS, only = null, asksOf = null } = {}) {
  NM.forgetFacts();
  const settled = settle ? refresh({ word, now, ...(repos ? { repos } : {}), reads }) : [];
  const c = collect({ word, now, repos: settle || !repos ? loadRepos(now, word) : repos, reads, ...(only ? NO.onlyArgs(only, reads, repoItem(only), READ_OWNERS) : {}) });
  const batches = [...new Set(c.scope.filter((x) => !x.error && x.q))];
  // Every item stays, so each keeps its id and actions; a root's first names its dependants, the rest it.
  const roots = new Map();
  for (const h of byRoot(c.items.filter((i) => !forInfo(i)))) for (const m of h.members ?? []) roots.set(m, h);
  const json = (i) => {
    const j = itemJson(i, now), h = roots.get(i);
    if (!h) return j;
    return i === h.members[0] ? { ...j, dependants: h.dependants } : { ...j, root: itemJson(h.members[0], now).id };
  };
  return { v: 1, generated_at: new Date(now).toISOString(), settled: settle, settled_lines: settled,
    inputs: { queues: batches.map((b) => ({ batch: b.word, ...inputAge(mtimeOf(b.queuePath), now) })) },
    scope: c.named ? c.named.name : null, count: c.items.filter((i) => !forSession(i) && !forInfo(i)).length, for_session: c.items.filter((i) => forSession(i) && !forInfo(i)).length, fyi: c.items.filter(forInfo).length, put_off: c.putOff, items: c.items.map(json), put_off_items: c.offList.map(NYOff.offJson),
    moving: c.moving.map(({ r, key, pr, text }) => ({ batch: r.word, key, pr, text })),
    flaky: c.flaky.map(({ r, key, pr, text }) => ({ batch: r.word, key, pr, text })),
    waiting: c.waiting.map(WT.waitingJson), waiting_steps: batches.flatMap((b) => waitingSteps(b, now, reads)),
    held: c.held.map(({ r, key, text }) => ({ batch: r.word, key, text })),
    checking: claimedChecks(c, sessionItems, now).map(claimedJson),
    claimed: (c.claimed ?? []).map((i) => ({ batch: i.r.word, key: i.t.key, session: i.session, question: i.need,
      actions: i.resume ? [actionJson(i, [i.resume[0], null, i.resume[2]])] : [] })),
    usage: (c.usage ?? []).map(({ r, text }) => ({ batch: r.word, key: USAGE_ITEM, text, resets_at: usageResetIso(r) })), github_facts: NM.facts(), ...(asksOf ? { asks: asksOf(WT.answerable(c), { now }) } : {}) };
}

// A queue.mjs command run from the named repo's checkout, so the permissions and GitHub repo it reads
// are that repo's, not those of the repo this session is in: { ok, out }.
function queueCmd(r, args) {
  let at;
  try { at = checkoutOf(r, 'record it'); } catch (e) { return { ok: false, out: e.message }; }
  const q = queueRun(r, args, at);
  if (queueDid(q)) return { ok: true, out: one(q.out) };
  return { ok: false, out: one(q.why) };
}

// A ticket a pass moved on since it was listed: an answer or resume with text is kept in its briefing
// for its next worker, while it can still spawn one (not merged, and not done without a PR). Anything
// else records nothing. Only the briefing is written, never through answer.mjs: its mailbox would
// answer a running worker's next park before it is asked, and its queue writes would take back a
// grant the requeue was made for.
function movedOn(r, ticket, verb, text, now) {
  const t = r.q?.tickets?.[ticket];
  const spent = !t || !!t.merged_at || prStatusOf(t)?.state === 'MERGED' || (t.state === 'done' && t.result?.pr == null);
  if (spent || !['answer', 'resume'].includes(verb) || !text.trim()) return { ok: false, line: `${r.name} ${ticket}: desk-q does not count it as needing you, so nothing was recorded.` };
  try { saveAnswer(r.stateDir, ticket, text.trim(), new Date(now).toISOString()); }
  catch (e) { return { ok: false, line: `${r.name} ${ticket}: no longer waiting on an answer, and yours was not saved: ${one(e.message)}` }; }
  return { ok: true, line: `${r.name} ${ticket}: no longer waiting on an answer; yours is saved in its briefing for its next worker.${namedFixturesText(r, ticket, text)}` };
}

// An answer or resume on a park a pass settles by its clears-when (settlesByScript), which desk-q lists
// as moving without the person, so it has no row here. Its check often measures what the answered
// worker is about to do (a sign-off it writes, a check its push turns green), so leaving it parked
// until the check holds would never run that worker: it is recorded through answer.mjs and requeued,
// as a resume on a parked row is, and a live session running the batch is asked to requeue it. A pass
// that finds an answer saved since the park requeues it too (pass/parks.mjs), if this requeue fails.
function answerClearsPark(r, t, text, now) {
  const ticket = t.key;
  const w = runner(r);
  const tail = w.by === 'stopped' ? ` Passes are stopped in ${r.name}: nothing acts on it until they resume.` : '';
  const copied = namedFixturesText(r, ticket, text);
  const cond = describeCond(t.park.clears_when);
  const say = (ok, line, message = null) => {
    const asked = ok ? askAnswered(r.queuePath, { key: ticket, since: t.park.since, by: 'person', session: process.env.CLAUDE_CODE_SESSION_ID ?? null, at: now }, { on: ledgerOnIn(r.slug), by: 'needs-you' }).map((l) => ` ${l}`).join('') : '';
    return { ok, line: `${r.name} ${ticket}: ${line}${ok ? tail : ''}${copied}${asked}`, message };
  };
  const a = answer({ slug: r.slug, ticket, text, list: digestList(r), via: 'needs-you', now: new Date(now) });
  if (!a.ok) return say(false, `${a.why}; it stays parked on ${cond}.`);
  return requeueAnswered(r, ticket, w, say, now, cond);
}

// The person's answer on the packages `ticket` asks for, taken back by a "not now" (answer.mjs
// takeBackInstall), which asks them again and puts that off. `text` is what they said; `verbText`, for the
// not-now verb, is its own text: how long to put it off, and who owns it.
function takeBackInstall(r, ticket, verbText, text, now) {
  const say = (ok, line) => ({ ok, line: `${r.name} ${ticket}: ${line}`, message: null });
  const off = verbText == null ? null : putOffFor(verbText);
  const words = !off ? text : off.days === DEFAULT_DAYS ? 'not now' : `not now ${off.days}d`;
  const a = answer({ slug: r.slug, ticket, text: words, list: digestList(r), via: 'needs-you', now: new Date(now) });
  if (!a.ok) return say(false, a.why);
  const owner = off ? ownerOf(off.rest) : null;
  if (owner) {
    // Asked again, it has a row now, whose put-off is the named owner's.
    const b = loadRepos(now, r.word).find((y) => y.q && y.queuePath === r.queuePath);
    const x = b && needsRows(b).find((y) => y.t.key === ticket);
    if (x) stampItem(b, x, itemOf(b, x, null, READS), owner);
  }
  return say(true, 'your earlier answer on the packages it asks for is withdrawn, and the question is put off (not-now register): nothing is installed until you say yes again.');
}

// A parked ticket's answer, recorded through answer.mjs, sent on to a worker: requeued, unless it
// approved a step no worker can run (park.session_step, which answer.mjs sets, so read again) or a live
// session runs the batch, which is asked to requeue it. `cond` describes the clears-when of a park a
// pass settles (answerClearsPark), null for any other: a pass requeues one of those it finds answered
// (pass.mjs answeredPark), so only there does a refused requeue get tried again.
function requeueAnswered(r, ticket, w, say, now, cond = null) {
  const t = readQueue(r.queuePath).tickets?.[ticket], park = t?.park, installs = IA.installSaidText(t);
  const step = park?.session_step;
  if (installs) return say(true, installs);
  // An asked park on a live read or host action a pass runs: a requeued worker would only park on it
  // again. The yes releases the gate instead (queue.mjs gate-yes), so the pass runs it and requeues it.
  if (!step && park?.gate?.asked && passRuns(park.clears_when?.kind)) {
    const g = queueCmd(r, ['gate-yes', ticket]);
    return g.ok
      ? say(true, 'answer recorded and its ask gate released: the next pass runs the step its park waits on and requeues it with the output.')
      : say(false, `answer recorded, but releasing its ask gate was refused: ${g.out}`);
  }
  if (step) return say(true, `answer recorded; not requeued, because no worker can run the step you approved (${one(step.step)}): run it in an interactive session, then say done and it goes back to a worker with the step recorded done.`);
  if (w.by === 'session') {
    // Marked answered, so desk-q shows it waiting on that session rather than needing the person.
    const m = queueCmd(r, ['set', ticket, `park.answered=${new Date(now).toISOString()}`]);
    if (!m.ok) return say(false, `answer recorded, but marking it answered was refused: ${m.out}`);
    return say(true, `answer recorded; not requeued, because a live session runs ${r.name}: message it to requeue ${ticket}${cond ? `, which ${cond} no longer holds` : ''}.`,
      { to: w.name, text: `${ticket} was answered through desk-needs-you: requeue it (node ~/.claude/desk/bin/queue.mjs requeue ${ticket})${cond ? `; its park on ${cond} does not wait once answered` : ''}.` });
  }
  const q = queueCmd(r, ['requeue', ticket]);
  if (!q.ok) return say(false, cond ? `answer recorded, but the requeue was refused (${q.out}): the next pass tries the requeue again, as it was answered since it parked.` : `answer recorded, but the requeue was refused: ${q.out}`);
  return say(true, cond ? `answer recorded and requeued, though it was parked on ${cond}: the answer settles it, so the next pass can spawn it with your answer in its briefing.` : 'answer recorded and requeued; the next pass can spawn it.');
}

// What saveNamedFixtures did with the paths an answer names, as sentences led by a space; '' when it
// names none outside the state folders.
function namedFixturesText(r, ticket, text) {
  let f;
  try { f = saveNamedFixtures({ state: r.stateDir, key: ticket, text }); } catch (e) { return ` Copying the files your answer names failed (${one(e.message)}), so its next worker may not be able to read them.`; }
  const mb = (n) => `${Math.ceil(n / 1048576)} MB`;
  return [
    ...f.copied.map((c) => `Copied ${c.path} into ${f.dir}/ for its next worker: ${c.names.join(', ')}.`),
    ...(f.replaced.length ? [`That replaced the copies already there of ${f.replaced.join(', ')}.`] : []),
    ...(f.over.length ? [`Over the ${mb(MAX_BYTES)} a worktree copy takes, so its worker cannot read: ${f.over.join(', ')}.`] : []),
    ...f.notFound.map((p) => `${p} was not found, so nothing was copied from it.`),
    ...f.tooLarge.map((x) => `${x.path} is too large to copy (${mb(x.bytes)}, over ${mb(NAMED_MAX_BYTES)}), so nothing was copied from it.`),
    ...f.refused.map((x) => `${x.path} was not copied: ${x.why}.`),
  ].map((s) => ` ${s}`).join('');
}

// The actions that answer a park's ask; a not-now puts it off, and a move or drop answers nothing.
const ASK_ANSWERS = ['answer', 'resume', 'approve', 'reject', 'done', 'requeue'];
// The actions record takes the person's text for: `needs` refuses one without it; promote's may name the
// value, and a not-now's or waiting's who owns the put-off (put-off-owner.mjs).
const FEEDBACK_VERBS = ['fix', 'reply', 'accept', 'hand'];
export const TEXT_ACTIONS = { answer: 'needs', resume: 'needs', reject: 'needs', override: 'needs', move: 'needs', pin: 'needs', reply: 'needs', accept: 'may', promote: 'may', 'not-now': 'may', waiting: 'may' };

// Records one answer: { ok, line, message } where `message` is what a live session must be sent.
// `by` 'decider' marks an answer the decider took for the person (record answer --by decider): its PR comment,
// ask-ledger entry and fix, or the ask it answers, say so, and answer.mjs keeps it out of the ticket's Decisions.
export function record({ word, ticket, action, text = '', by = null, now = Date.now(), repos = loadRepos(now, word), reads = READS }) {
  if (repoItem(ticket)) return recordRepoItem({ word, ticket, action, text, by, now, repos, reads });
  // A ticket is in one batch at most, so the batch named that holds it is the one its answer goes to.
  const { named, scope } = batchesNamed(repos, word);
  const r = scope.find((b) => b.q?.tickets?.[ticket]) ?? named;
  const [verb, id] = action.split(/\s+/);
  // A resume on a PR the queue already has shut says why, not that the verb or the item is unknown.
  const queued = r.q?.tickets?.[ticket], status = prStatusOf(queued);
  const shut = verb === 'resume' && status ? prShut(status.pr, queued.merged_at ? 'MERGED' : status.state) : null;
  if (shut) return { ok: false, line: `${r.name} ${ticket}: ${shut}` };
  const row = !r.q ? null : [...batchRows(r), ...needsRows(r)].find((y) => y.t.key === ticket);
  // A park a session claimed has no row here (desk-q shows it waiting on that session), but a resume on
  // it is the same as on one unclaimed: its own row is taken, and its claim dropped before the resume acts.
  const holder = verb === 'resume' && r.q ? parkHolder(r, queued, now) : null;
  const own = row ?? (holder ? r.rows.find((y) => y.t.key === ticket) ?? null : null);
  // A copy queued in another repo too is its duplicate item, which a drop answers whatever its own row
  // offers, and a not-now puts off beside its own row's item.
  const dup = r.q ? duplicateRow(r, ticket) : null;
  const x = !own || verb === 'drop' ? dup ?? own : own;
  // A drop or done the ticket's own row does not take may name a put-off item by the ticket key desk-q shows.
  const offDrop = () => (verb === 'drop' ? dropPutOff(collect({ word, now, repos, reads: null }), ticket, now)
    : verb === 'done' ? donePutOff(collect({ word, now, repos, reads: null }), ticket, { word, now, repos, reads }) : null);
  // A "not now" on packages the person has already answered for, by any verb, takes that answer back
  // before a pass acts on it. While passes run such a park is the pass's, with no row here.
  if (IA.installSaid(queued) && (verb === 'not-now' || (['answer', 'resume'].includes(verb) && NOT_NOW.test(text)))) {
    return takeBackInstall(r, ticket, verb === 'not-now' ? text : null, text, now);
  }
  if (!x && ['answer', 'resume'].includes(verb) && settlesByScript(queued) && text.trim()) {
    // A not-now answers nothing, and a park a pass settles has no ask to put off: it stays on its check.
    if (NOT_NOW.test(text)) return { ok: false, line: `${r.name} ${ticket}: it stays parked on ${describeCond(queued.park.clears_when)}, which a pass checks without you, so there is nothing to put off and nothing was recorded.` };
    return answerClearsPark(r, queued, text, now);
  }
  if (!x) return offDrop() ?? movedOn(r, ticket, verb, text, now);
  // A feedback option reads its review body from GitHub as the listing did, so the same options are offered.
  const item = itemOf(r, x, FEEDBACK_VERBS.includes(verb) ? reads : null, reads);
  // move is taken on any parked or stopped item, listed or not, so one naming no running batch is
  // refused naming those that are.
  // A put-off ticket row can always be dropped (queue.mjs drop says if it cannot), so one whose premise
  // was decided otherwise leaves Put off.
  const putOffRow = ['drop', 'done'].includes(verb) && !!r.q.tickets?.[x.t.key] && judged(r, x, readRegister(r.stateDir), reads).l.status === 'put_off';
  const allowed = [...item.actions.map(([a]) => a.split(' ')[0]), ...(MOVABLE.includes(item.kind) ? ['move'] : []), ...(putOffRow ? ['drop'] : [])];
  // A put-off ticket row takes no done: done means a step was taken, and drop dismisses the rest.
  if (verb === 'done' && putOffRow) return { ok: false, line: `${r.name} ${ticket}: ${putOffDoneRefusal(item.kind, allowed)}` };
  // An instruction on a PR item is a resume: answer is taken only where its review left gaps, so a
  // refused answer names the command that hands the instruction to a worker on the PR.
  const toResume = verb === 'answer' && item.kind === 'pr' && allowed.includes('resume')
    ? ` To hand it an instruction, use resume "<instruction>": needs-you.mjs record ${word} ${ticket} resume "<instruction>"` : '';
  if (!allowed.includes(verb)) return offDrop() ?? { ok: false, line: `${r.name} ${ticket}: ${verb} is not an action for a ${item.kind} item (${[...new Set(allowed)].join(', ')}).${toResume}` };
  const w = runner(r);
  const tail = w.by === 'stopped' ? ` Passes are stopped in ${r.name}: nothing acts on it until they resume.` : '';
  let copiedNote = '';
  // A claim dropped for this resume: kept dropped, and said, once it is taken; put back once refused.
  let dropped = null;
  const claimEnd = (ok) => (dropped ? claimAfter(r, ticket, dropped, ok, now, queueCmd) : '');
  // An action recorded on a park answers its ask (ask-ledger.mjs), by the person, in this session where
  // one is named: answer.mjs records it too where the action goes through it, and the ledger keeps the first.
  const asked = (ok) => (ok && ASK_ANSWERS.includes(verb) && x.t.state === 'parked' && x.t.park?.since && !isHeld(x.t)
    ? askAnswered(r.queuePath, { key: ticket, since: x.t.park.since, by: by === 'decider' ? 'decider' : 'person', session: process.env.CLAUDE_CODE_SESSION_ID ?? null, at: now }, { on: ledgerOnIn(r.slug), by: 'needs-you' }).map((l) => ` ${l}`).join('')
    : '');
  const say = (ok, line, message = null) => ({ ok, line: `${r.name} ${ticket}: ${line}${ok ? tail : ''}${copiedNote}${claimEnd(ok)}${asked(ok)}`, message });
  if (TEXT_ACTIONS[verb] === 'needs' && !text.trim()) return say(false, verb === 'move' ? 'move needs the batch to move it to.' : `${verb} needs the text to record.`);
  const ans =(decision = false) => answer({ slug: r.slug, ticket, text, decision, by, list: digestList(r), via: 'needs-you', now: new Date(now) });
  // A not-now or waiting on an item tickets wait behind names who owns it, as its text. An answer or
  // resume of "not now" puts a park off too, with no owner, so it is refused the same way, but only
  // where answer.mjs would put one off: a parked, unheld ticket with a question. A PR's answer or
  // resume, a session's resume (its handback), and a worktree, triage or held item's answer put nothing
  // off. A session item's answer goes to answer.mjs as any park's does, so it is checked.
  const viaAnswer = ['answer', 'resume'].includes(verb) && !(item.kind === 'session' && verb === 'resume') && item.kind !== 'pr'
    && x.t.state === 'parked' && !!x.t.park?.question && !isHeld(x.t);
  const notNowAnswer = viaAnswer && NOT_NOW.test(text);
  // A not-now's text may open with how long to put it off ("30d"), before its owner.
  const offFor = putOffFor(verb === 'not-now' ? text : '');
  const owner = notNowAnswer ? null : ownerOf(verb === 'not-now' ? offFor.rest : text);
  const unowned = ['not-now', 'waiting'].includes(verb) || notNowAnswer
    ? unownedRefusal(heldBehind(r, ticket), owner, verb === 'waiting' ? 'waiting' : 'not-now')
    : null;
  if (unowned) return say(false, unowned);
  // A file the answer names is copied where the ticket's next worker reads it, before any requeue, and
  // only once the answer is taken: a refused one copies nothing.
  if (['answer', 'resume'].includes(verb)) copiedNote = namedFixturesText(r, ticket, text);
  const putOff = () => addPutOff(putOffEntry({ ticket, ...putOffKey(r, x.t, item), by: owner, at: new Date(now).toISOString(), days: offFor.days, actions: verbsOf(item) }), r.stateDir);
  // A fix for the ticket's next worker, then the requeue that spawns it: written first so the spawn
  // reads it, and taken back if the requeue is refused. null once the queue reads both back, else why not.
  // The fix records its class first (failure-class.mjs); the person sent it, so a class that waits
  // does not hold it.
  const sendFix = (fix) => {
    const classed = (({ class: c, class_rule }) => ({ class: c, class_rule }))(fixClass(fix, x.t));
    const f = queueCmd(r, ['set', ticket, `fix=${JSON.stringify({ ...fix, ...classed, at: new Date(now).toISOString() })}`]);
    if (!f.ok) return `its fix was refused: ${f.out}`;
    const q = queueCmd(r, ['requeue', ticket]);
    if (!q.ok) return `the requeue was refused: ${q.out}${queueCmd(r, ['set', ticket, 'fix=null']).ok ? '' : '; its try could not be taken back either, so a pass closes it once it is five minutes old'}`;
    try { return notQueued(readQueue(r.queuePath).tickets?.[ticket], fix); } catch { return notQueued(null, fix); }
  };
  // The person's call on a PR's review gaps: posted on the PR, kept in the briefing and as the fix
  // its next worker starts on, then requeued. Requeued whoever runs the batch: the next pass closes a
  // fix on a ticket still done, so one left for a session to requeue would be lost. It is their ruling
  // on the gaps, so a criterion it names goes into the ticket file's Decisions (answer.mjs --decision).
  const gapsAnswer = () => {
    const pr = x.t.result.pr;
    try { execFileSync('gh', ['pr', 'comment', String(pr), '--repo', ghRepoOf(r), '--body', prComment(text, by)], { stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { return say(false, `not posted on PR #${pr} (${one(e.stderr || e.message)}), so nothing was recorded.`); }
    const a = ans(true);
    if (!a.ok) return say(false, `posted on PR #${pr}, but not recorded: ${a.why}`);
    const no = sendFix(gapsFix({ pr, head: x.t.pr_status?.head, ready: x.t.pr_status?.isDraft === false, answer: text, by, places: DR.gapPlacesOf(r, x.t, readPr(pr, ',baseRefName,reviews').v) }));
    if (no) return say(false, `posted on PR #${pr} and in its briefing, but ${no}`);
    return say(true, `posted on PR #${pr}, kept for its next worker and requeued; the next pass sends it to a worker on the PR.`);
  };
  const readPr = (pr, more = '') => ({ ...reads.pr(r, pr, more, { fresh: true }), repo: ghRepoOf(r) });
  // The PR with what the person's extra try is built from, read once.
  let tryRead;
  const readForTry = () => (tryRead ??= readPr(x.t.result.pr, ',baseRefName,reviews,comments'));
  // The person's instruction on an open PR: kept in the briefing and as the fix its next worker starts
  // on, then requeued whoever runs the batch, as a gaps answer is. Read from GitHub first: a worker
  // sent to a PR merged or closed since the last pass has nothing to push to.
  const prResume = () => {
    const pr = x.t.result.pr;
    const { v, err } = readPr(pr, ',baseRefName,reviews');
    if (!v?.state) return say(false, `could not read PR #${pr}'s state from GitHub${err ? ` (${err})` : ''}, so nothing was recorded and it stays on your list.`);
    const gone = prShut(pr, v.state);
    if (gone) return say(false, gone);
    const a = ans();
    if (!a.ok) return say(false, a.why);
    const no = sendFix(instructionFix(x.t, { pr, head: v.headRefOid ?? x.t.pr_status?.head, ready: v.isDraft === false, answer: text, places: DR.gapPlacesOf(r, x.t, v) }));
    if (no) return say(false, `kept in its briefing, but ${no}`);
    return say(true, `kept for its next worker and requeued; the next pass sends it to a worker on PR #${pr}.`);
  };
  // Done on a PR: read it from GitHub now. Merged is recorded (the next pass records the merge in full,
  // as it does any merge) and leaves the list; anything else is said, and noted on the item.
  const prDone = () => {
    const pr = x.t.result.pr;
    const { v, err, repo } = readPr(pr, ',body,mergeable,mergeStateStatus');
    if (!v?.state) return say(false, `could not read PR #${pr}'s state from GitHub${err ? ` (${err})` : ''}, so it is not marked done and stays on your list.`);
    if (v.state === 'MERGED') {
      const at = ghTime(v.mergedAt) ?? new Date(now).toISOString();
      const m = queueCmd(r, ['set', ticket, 'pr_status.state=MERGED', `pr_status.merged_at=${at}`]);
      if (!m.ok) return say(false, `GitHub shows PR #${pr} merged, but recording it was refused: ${m.out}`);
      return say(true, `GitHub shows PR #${pr} merged, so it is off your list.`);
    }
    // A PR held in draft asked only for undrafting: out of draft is that step done.
    if (heldDraft(x.t) && v.state === 'OPEN' && v.isDraft === false) {
      const m = queueCmd(r, ['set', ticket, 'pr_status.isDraft=false']);
      if (!m.ok) return say(false, `GitHub shows PR #${pr} out of draft, but recording it was refused: ${m.out}`);
      return say(true, `GitHub shows PR #${pr} out of draft, so it is released; the next pass takes it on from there.`);
    }
    // A conflict item asked only for the conflict to be gone: GitHub reading the PR mergeable is that step
    // done, merged or not. Not where merge-tree found a conflict at that very head, which
    // GitHub can go on calling MERGEABLE (fix-tries.mjs confirmMergeable).
    const free = conflictFree(r, x.t, v);
    if (free) {
      const m = queueCmd(r, ['set', ticket, ...free.sets]);
      if (!m.ok) return say(false, `GitHub reads PR #${pr} mergeable, but recording it was refused: ${m.out}`);
      return say(true, `GitHub reads PR #${pr} mergeable${free.at ? ` at ${free.at}` : ''}, so its conflict is gone and it is off your list; ${free.next}.`);
    }
    // A draft's screenshot item asked only for its cells: taking it out of draft is desk's own step.
    const shots = v.state === 'OPEN' && v.isDraft === true && shotsItem(r, x.t);
    const cells = shots ? dragCells(v.body) : 0;
    if (shots && !cells) {
      const rec = { call: 'filled', why: 'no screenshot cell is left in its body', action: null, sha: v.headRefOid ?? null, carried_from: null, pr, at: new Date(now).toISOString() };
      const m = queueCmd(r, ['set', ticket, 'stuck=null', `undraft=${JSON.stringify(rec)}`]);
      if (!m.ok) return say(false, `GitHub shows no screenshot cell left in PR #${pr}'s body, but recording it was refused: ${m.out}`);
      // The pass undrafts it itself only as undraftCall's undraft-class gate allows; otherwise it comes back as the person's undraft.
      const perm = repoClassPerm(r.slug, 'undraft');
      const next = perm === 'yes' || (perm === 'ask' && r.q?.approved?.undraft === true) ? 'the next pass takes it out of draft'
        : `config §3 ${repoClassKey(r.slug, 'undraft')} is "${perm}", so #${pr} waits for a person to undraft it`;
      return say(true, `GitHub shows no screenshot cell left in PR #${pr}'s body, so it is off your list; ${next}.`);
    }
    const check = { at: new Date(now).toISOString(), state: v.state, draft: v.isDraft === true, head: v.headRefOid ?? null, ...(cells ? { cells } : {}) };
    const shows = prShows(v);
    const m = queueCmd(r, ['set', ticket, `done_check=${JSON.stringify(check)}`]);
    if (cells) {
      const still = `GitHub still shows ${cells} screenshot cell(s) in PR #${pr}'s body`;
      return say(false, m.ok ? `${still}, so it stays on your list: ${cellWords(r, x.t, pr, v, repo)}.` : `${still}; noting it on the item was refused: ${m.out}`);
    }
    if (!m.ok) return say(false, `GitHub still shows PR #${pr} ${shows}; noting it on the item was refused: ${m.out}`);
    const moved = check.head && x.t.pr_status?.head && check.head !== x.t.pr_status.head;
    return say(false, `GitHub still shows PR #${pr} ${shows}${moved ? ', though it has new commits the next pass reads' : ''}, so it stays on your list with that note.`);
  };
  // Done on a session item: the person finished the ticket outside desk. Its PR and ticket are read now;
  // a merged PR, or none, is recorded done as list records one that shipped, and anything else is refused.
  // Its PR is the one it recorded, else the one the last pass read (pr_status) unless that is the PR
  // merged before a requeue or one GitHub shows closed unmerged (an earlier round's), else an open PR on
  // GitHub naming its key: "no PR" is never assumed.
  const sessionDone = () => {
    const links = linksPending(x.t);
    if (links) return say(false, `it waits on ${links}, so it is not recorded done and stays on your list: the next pass records it done once each is on Jira.`);
    const status = x.t.pr_status;
    const earlier = x.t.merged_at != null && (status?.state === 'MERGED' || Number(status?.pr) === Number(x.t.result?.pr));
    const own = ownPr(x.t);
    let pr = own ?? (status?.pr != null && !earlier ? Number(status.pr) : null);
    let read = pr == null ? null : readPr(pr);
    if (own == null && read?.v?.state === 'CLOSED') { pr = null; read = null; }
    if (pr == null && reads.open) {
      const found = reads.open(r, ticket);
      if (found.err) return say(false, `could not look on GitHub for an open PR naming ${ticket} (${found.err}), so it is not recorded done and stays on your list.`);
      pr = found.pr;
    }
    const { v, err } = read ?? (pr == null ? { v: null, err: '' } : readPr(pr));
    if (pr != null && !v?.state) return say(false, `could not read PR #${pr}'s state from GitHub${err ? ` (${err})` : ''}, so it is not recorded done and stays on your list.`);
    if (pr != null && v.state !== 'MERGED') return say(false, `GitHub shows PR #${pr} ${prShows(v)}, so it is not recorded done and stays on your list. Say done once it has merged.`);
    const how = `you said done; ${mergedWords(pr, v)}${trackerTicket(r, ticket) ? `; ${ticketWords(ticket, reads.ticket(r, ticket))}` : ''}`;
    const m = recordShipped(r, x.t, how, pr, v);
    return m.ok ? say(true, `recorded done (${how}), so it is off your list.`) : say(false, `recording it done was refused: ${m.out}`);
  };
  // Done on a ticket whose PR merged in another repo: recorded done here with that PR, read as merged
  // (pr_status and merged_at), so no pass reads its number as one of this repo's PRs and the tickets
  // held behind it are released as behind any merge. One with a PR of this repo still open (closeout.mjs
  // openPrOf, read now) is refused, naming that PR, as every other done record is.
  const elsewhereDone = ({ repo, pr, mergedAt }) => {
    const open = openPrOf(x.t, { how: 'done', read: (n) => readPr(n).v?.state, here: `https://github.com/${ghRepoOf(r)}`.toLowerCase() });
    if (open) return say(false, `${openPrRefusal(ticket, open)}, and it stays on your list.`);
    const at = new Date(ghTime(mergedAt) ?? now).toISOString();
    const how = `you said done; ${shippedElsewhere(pr, repo)}${mergedAt ? ` at ${utc(at)}` : ''}`;
    const status = { pr, state: 'MERGED', merged_at: at, url: `https://github.com/${repo}/pull/${pr}` };
    const m = queueCmd(r, [...shippedSet(x.t, how, pr, at), `pr_status=${JSON.stringify(status)}`]);
    if (!m.ok) return say(false, `recording it done was refused: ${m.out}`);
    // Recorded as needs-you's, on that PR: its head and base are the other repo's, so they are left out, and
    // --elsewhere keeps a ticket here done by this repo's PR of the same number from reading it as merged.
    const g = queueCmd(r, ['merged', ticket, at, '--pr', String(pr), '--elsewhere', repo || 'unknown', '--by', 'needs-you']);
    if (!g.ok) return say(true, `recorded done (${how}), so it is off your list; its merge time was not recorded (${g.out}), which the next pass records.`);
    return say(true, `recorded done (${how}), so it is off your list and the tickets held behind it can start.`);
  };
  // Review feedback settled as the person picked (feedback-options.mjs feedbackAnswer): hand with no
  // login named hands it to the person the item names. Handed on, it waits on them under their name.
  const feedbackDo = () => feedbackAnswer(verb, verb === 'hand' ? (text.trim() || id || item.actions.find(([a]) => a.startsWith('hand '))?.[0].slice(5) || '') : text, item, {
    r, t: x.t, repo: ghRepoOf(r), reads, readPr, say, send: sendFix, places: () => DR.gapPlacesOf(r, x.t, readForTry().v), quoted: (fix) => DR.quoteOpenVerdicts(r, x.t, fix, readForTry),
    // On the person's own PR the request is kept as the pass keeps its own, so the reviewer's answer to it brings the item back.
    waitOn: (login) => {
      const at = new Date(now).toISOString(), m = SO.ownPr(r.slug, x.t) ? queueCmd(r, ['set', ticket, `approval_asked=${JSON.stringify(SO.handedAsk(x.t, login, at))}`]) : { ok: true };
      addPutOff(putOffEntry({ ticket, ...putOffKey(r, x.t, { ...item, answered: m.ok ? null : item.answered }), by: `@${login}`, at, actions: verbsOf(item) }), r.stateDir);
      return `${notNowPath(r.stateDir)}${m.ok ? '' : `; that they were asked could not be recorded (${m.out}), so their answer may not bring it back`}`;
    },
    dropCache: () => dropThreads(join(repoStateOf(r.stateDir), 'cache'), ghRepoOf(r), x.t.result.pr) });
  // answer.mjs and the handback leave a park claimed in the queue to its session, so that claim goes first:
  // only the claim read above, checked under the queue lock, so one taken since is never cleared (dropHold).
  const refused = holder ? dropHold(r, ticket, holder, queueCmd) : null;
  if (refused) return say(false, `claimed by session ${holder.session}, and dropping its claim was refused (${refused}), so nothing was recorded.`);
  dropped = holder;
  switch (verb) {
    case 'answer': {
      if (item.kind === 'pr') return gapsAnswer();
      const a = ans();
      return a.ok ? say(true, 'answer recorded (digest.mjs answer).') : say(false, a.why);
    }
    case 'resume': {
      // A session item's step done by the person: handed back to a worker at self-review whoever runs
      // the batch, as a fix is, since nothing about it is a session's to decide. One parked before
      // anything was built starts over instead (queue.mjs handback).
      if (item.kind === 'session') {
        const h = queueCmd(r, ['handback', ticket, text]);
        if (!h.ok) return say(false, `not handed back: ${h.out}`);
        return say(true, / requeued from the start\b/.test(h.out)
          ? 'nothing was built yet, so it was sent back to a worker that starts from the beginning, with your answer in its briefing; the next pass can spawn it.'
          : 'handed back to a worker that starts at self-review, with your note in its briefing; the next pass can spawn it.');
      }
      if (item.kind === 'pr') return prResume();
      // A step only the person or another account takes shows on its PR once taken: read GitHub first,
      // and requeue only once a commit, review or passing check landed since the park.
      const pr = item.personOnly ? ownPr(x.t) : null;
      if (pr != null) {
        const { v, err } = readPr(pr, ',commits,reviews,statusCheckRollup');
        if (!v?.state) return say(false, `could not read PR #${pr} from GitHub${err ? ` (${err})` : ''}, so nothing was recorded or requeued, and it stays on your list.`);
        const gone = prShut(pr, v.state);
        if (gone) return say(false, gone);
        const s = prSincePark(x.t, v);
        if (!s.changed) return say(false, `GitHub shows PR #${pr} unchanged since the park (${s.shows}), so nothing was recorded or requeued: a worker would park again. Resume once the step shows on the PR.`);
      }
      const a = ans();
      if (!a.ok) return say(false, a.why);
      if (item.kind === 'worktree') return say(true, 'recorded for its next worker; the next pass that finds the worktree clean starts it.');
      return requeueAnswered(r, ticket, w, say, now);
    }
    case 'requeue': {
      if (w.by === 'session') {
        const why = item.kind === 'pr' ? `'s PR #${x.t.result.pr} was closed unmerged` : "'s worker stopped";
        return say(true, `not requeued, because a live session runs ${r.name}: message it to requeue ${ticket}.`,
          { to: w.name, text: `${ticket}${why} and the person asked through desk-needs-you to requeue it (node ~/.claude/desk/bin/queue.mjs requeue ${ticket}).` });
      }
      const q = queueCmd(r, ['requeue', ticket]);
      return q.ok ? say(true, 'requeued; the next pass can spawn it.') : say(false, `requeue refused: ${q.out}`);
    }
    case 'start': {
      if (item.lifts) {
        const m = liftOne(r, x.t, item.lifts);
        return m.ok ? say(true, `hold on ${item.lifts} lifted; ${m.words}.`) : say(false, `refused: ${m.out}`);
      }
      for (const s of releaseSteps(ticket)) { const q = queueCmd(r, s); if (!q.ok) return say(false, `refused: ${q.out}`); }
      return say(true, 'hold lifted; the next pass can start it.');
    }
    // queue.mjs's own lines: they name any undraft or merge left for the person to do.
    case 'approve': {
      if (CP.interruptedPark(x.t)) return (({ ok, line }) => say(ok, line))(CP.approveCheckpoint(r, x.t, { ...CP.approvalArgs(id, text), by, now, queue: (args) => queueCmd(r, args) }));
      // Pinned to what this item shows: refused if the batch's PRs changed since it was read.
      if (item.kind === 'approve-batch') {
        const q = queueCmd(r, ['approve-batch', '--shown', item.shown]);
        return q.ok ? say(true, q.out) : say(false, `approval refused: ${q.out}`);
      }
      if (item.kind === 'base-push') {
        const q = queueCmd(r, ['set-batch', 'approved.base_push=true']);
        return q.ok ? say(true, 'base sync approved for the batch (approved.base_push on its queue): the next pass merges the base up to date, and every later sync runs without asking.') : say(false, `approval refused: ${q.out}`);
      }
      const q = queueCmd(r, ['approve', ticket]);
      return q.ok ? say(true, `spine approved: ${q.out}`) : say(false, q.out);
    }
    case 'reject': { const q = queueCmd(r, ['reject', ticket, text]); return q.ok ? say(true, 'spine sent back with your note.') : say(false, q.out); }
    case 'override': {
      if (!id) return say(false, 'override needs the decision id.');
      const o = override({ slug: r.slug, id, choice: text, list: digestList(r), now: new Date(now) });
      return o.ok ? say(true, `decision ${id} overridden to "${text}" (digest.mjs override).`) : say(false, o.why);
    }
    case 'not-now': {
      // A park is put off by answer.mjs, keyed to its inputs, and its entry then records the actions it
      // offers; anything else here, as putOffKey keys it.
      if (dup && x !== dup) addPutOff(putOffEntry({ ticket, ...putOffKey(r, dup.t, dup.dup), by: owner, at: new Date(now).toISOString(), days: offFor.days, actions: verbsOf(dup.dup) }), r.stateDir);
      const still = stillListed(r, ticket);
      if (PARK_KINDS.includes(item.kind)) {
        const a = answer({ slug: r.slug, ticket, text: offFor.days === DEFAULT_DAYS ? 'not now' : `not now ${offFor.days}d`, list: digestList(r), via: 'needs-you', now: new Date(now) });
        if (!a.ok) return say(false, a.why);
        stampItem(r, x, item, owner);
        return say(true, `put off (not-now register).${still}`);
      }
      putOff();
      return say(true, `put off (${notNowPath(r.stateDir)}).${still}`);
    }
    case 'waiting': {
      putOff();
      return say(true, `waiting on its approval (${notNowPath(r.stateDir)}): not listed again until it gets one or its head moves.${stillListed(r, ticket)}`);
    }
    // Into another running batch of the repo, by its name, `<repo>:<name>`, or `standing`. Made here
    // whoever runs either batch: the move holds both queue locks, and the next pass there spawns it.
    case 'move': {
      const said = one(text);
      const to = said.startsWith(`${r.repo}:`) ? said.slice(r.repo.length + 1) : said;
      const ts = moveTargets(r);
      const dest = ts.find((b) => b.word === to || (!b.name && to === r.repo));
      if (!dest) return say(false, `${to} is not a batch running in ${r.repo} beside this one, so nothing was moved. ${ts.length ? `The batches running are ${targetsText(ts)}.` : 'No other batch is running there.'}`);
      const q = queueCmd(r, ['transfer', ticket, dest.word]);
      return q.ok ? say(true, `${q.out} (queue.mjs transfer); the next pass there can spawn it.`) : say(false, `move refused: ${q.out}`);
    }
    // One more review fix try, as the pass sends one. Requeued whoever runs the batch, as a gaps answer is.
    case 'fix': {
      const pr = x.t.result.pr;
      if (item.feedback) return feedbackDo();
      const fix = personReviewFix(x.t, { pr, head: x.t.pr_status?.head, why: stuckOf(x.t, r.ctx)?.why, places: DR.gapPlacesOf(r, x.t, readForTry().v) });
      if (!fix) return say(false, `PR #${pr}'s stuck reason quotes no review finding, so nothing was sent.`);
      const quoted = DR.quoteOpenVerdicts(r, x.t, fix, readForTry);
      if (quoted.error) return say(false, `PR #${pr}: ${quoted.error}.`);
      const no = sendFix(quoted.fix);
      if (no) return say(false, no);
      return say(true, `sent back to a worker on PR #${pr} for one more try at its findings; the review of its new head says whether they are gone.`);
    }
    case 'reply': case 'accept': case 'hand': return feedbackDo();
    // A repo pinned to a subscription that is off: desk-env makes the change, and its own line reads it back.
    case 'pin': case 'unused': {
      const s = r.q.subscription_off ?? {};
      if (verb === 'unused' && !s.login) return say(false, 'the subscription names no login to set unused, so nothing changed.');
      const args = verb === 'pin' ? ['subscription', 'set', r.slug, one(text)] : ['logins', 'set', 'claude', s.login, 'unused'];
      const c = spawnSync(process.execPath, [fileURLToPath(new URL('./desk-env-cli.mjs', import.meta.url)), ...args], { encoding: 'utf8' });
      if (c.status !== 0) return say(false, `desk-env ${args.join(' ')} was refused (${one(c.stderr || c.stdout) || `exit ${c.status}`}), so nothing changed and it stays on your list.`);
      return say(true, `desk-env ${args.join(' ')}: ${one(c.stdout) || 'done'}. The next pass reads the subscription again, starts the work once it is not off, and drops this item.`);
    }
    // A PR the person put back to draft: undrafted on GitHub, then read back there.
    case 'undraft': {
      const pr = x.t.result.pr;
      const g = reads.gh(['pr', 'ready', String(pr), '--repo', ghRepoOf(r)]);
      if (!g.ok) return say(false, `GitHub refused to undraft PR #${pr} (${g.out}), so it stays a draft and on your list.`);
      return prDone();
    }
    // The same PR held until the one its body names merges, by the command its item shows.
    case 'hold': { const h = queueCmd(r, ['hold', ticket, '--until', `${x.t.undraft.first} merged`, '--reason', BODY_REASON]); return h.ok ? say(true, h.out) : say(false, `hold refused: ${h.out}`); }
    // Nothing spawns from a drop, so it is made here whoever runs the batch.
    case 'drop': { const q = queueCmd(r, ['drop', ticket]); return q.ok ? say(true, `${q.out} (queue.mjs drop); Jira is left as it is.`) : say(false, `drop refused: ${q.out}`); }
    case 'open': {
      const root = repoConfigValue(r.slug, 'repo-root');
      return say(true, `not requeued (${x.t.park?.session_step ? 'a step you approved that no worker can run' : neverStep(parkText(r, x.t)) ? 'a step no worker is allowed' : 'it needs a plan or design agreed with a person first'}). Open an interactive session${root ? ` in ${root}` : ` in ${r.name}`} and run /desk-ticket ${ticket}.`);
    }
    // Admission runs its own checks on each blocker, so it is the person's /desk-admit, not made here.
    case 'admit': {
      const free = outsideHolds(r, x.t).filter((o) => !o.batch).map((o) => o.key);
      const root = repoConfigValue(r.slug, 'repo-root');
      return say(true, `nothing recorded. Run /desk-admit ${free.join(' ')} in ${root ?? r.name}; ${ticket} stays held until ${free.length === 1 ? 'it is' : 'they are'} Done, or you answer that it can start without ${free.length === 1 ? 'it' : 'them'}.`);
    }
    case 'done': {
      // Done on a batch-wide hold put off with not-now (no ticket of the queue: a put-off ticket row
      // was refused done above) is answered as the listed hold's is, and then it is dismissed as a
      // drop dismisses one, so it leaves Put off.
      const j = judged(r, x, readRegister(r.stateDir)), key = putOffKey(r, x.t, j.item);
      const out = rowDone();
      if (!out.ok || j.l.status !== 'put_off') return out;
      return { ...out, line: `${out.line} It leaves Put off (${dismissPutOff({ r, t: x.t, putOffKey: key, putOffDir: r.stateDir }, now)}).` };
    }
    default: return say(false, `unknown action ${verb}.`);
  }
  // Done on the row as it is listed: { ok, line, message }.
  function rowDone() {
    if (item.elsewhere) return elsewhereDone(item.elsewhere);
    if (x.t.park?.session_step) {
      const d = queueCmd(r, ['step-done', ticket]);
      return d.ok ? say(true, 'the step is recorded done and the ticket requeued, with it in its briefing; the next pass can spawn it.') : say(false, `not sent back: ${d.out}`);
    }
    if (x.pr || heldDraft(x.t)) return prDone();
    if (item.kind === 'session') return sessionDone();
    if (item.kind === 'usage') {
      const k = putOffKey(r, x.t, item);
      dismissPutOff({ r, t: x.t, putOffKey: k, putOffDir: r.stateDir }, now);
      return say(true, NYOff.usagePutOffNote(r.q?.usage_hold?.type));
    }
    if (item.kind === 'base-sync') return say(true, 'noted: the next pass reads the base again, and spawns once it is current.');
    if (item.kind === 'base-fix-start') return say(true, 'noted: the next pass syncs the base again, and drops this item once it is current.');
    if (item.kind === 'subscription-off') return say(true, 'noted: the next pass reads the repo\'s subscription again, and starts its work once that is not off.');
    if (item.kind === 'worktree') return say(true, 'noted: the next pass that finds the worktree clean drops the record and starts it.');
    return say(true, 'noted: the next pass reads it again and moves it on once your step shows.');
  }
}

// The put-off items in collect's `off` that `ticket` names: by their own key, else by the ticket key
// desk-q shows for them (itemKey). An answer is refused naming each own key where more than one shows so.
function putOffHits(c, ticket) {
  const own = c.off.filter((y) => y.t.key === ticket);
  return own.length ? own : c.off.filter((y) => itemKey(y.t, y) === ticket);
}
const manyPutOff = (c, ticket, hits, what, how) => ({ ok: false, line: `${c.named?.name ?? hits[0].r.repo} ${ticket}: ${hits.length} put-off items show as ${ticket}, so nothing was ${what}. ${how} one by its own key: ${hits.map((y) => y.t.key).join(', ')}.`, message: null });
// Why done is refused on a put-off item with no done action (a duplicate, a finished ticket with no
// PR, plan-first, unpromoted, a proposal, a base-sync approve, a ticket row): the actions it takes,
// and that drop closes it.
function putOffDoneRefusal(kind, verbs) {
  const take = [...new Set(verbs)].filter((v) => !['done', 'not-now', 'drop'].includes(v));
  return `done is not an action for a put-off ${kind} item, so nothing was recorded. ${take.length ? `It takes ${andList(take)}, and drop closes it` : 'Drop closes it'}.`;
}
// Records put-off item `off` dismissed in its register: it leaves Put off until what it keys to changes. -> the register's path
function dismissPutOff(off, now) {
  const dir = off.putOffDir ?? off.r.stateDir;
  const { legacy, ...key } = off.putOffKey;
  addPutOff({ ...putOffEntry({ ticket: off.t.key, ...key, at: new Date(now).toISOString() }), dismissed: true }, dir);
  return notNowPath(dir);
}
// A put-off item that is no ticket row has no batch to drop it from, so a drop records it dismissed:
// it leaves Put off and is not listed again until what it keys to changes. null where none is put
// off under the key.
function dropPutOff(c, ticket, now) {
  const hits = putOffHits(c, ticket);
  if (!hits.length) return null;
  if (hits.length > 1) return manyPutOff(c, ticket, hits, 'dropped', 'Drop');
  const [off] = hits;
  return { ok: true, line: `${off.r.repo} ${off.t.key}: dropped (${dismissPutOff(off, now)}), so it leaves Put off and is not listed again until it changes.`, message: null };
}
// Done on a put-off item named by the ticket key desk-q shows for it: answered by its own key, as
// recordRepoItem answers it. null where none is put off under the key.
function donePutOff(c, ticket, { word, now, repos, reads }) {
  const hits = putOffHits(c, ticket);
  if (!hits.length) return null;
  if (hits.length > 1) return manyPutOff(c, ticket, hits, 'recorded', 'Say done on');
  return recordRepoItem({ word, ticket: hits[0].t.key, action: 'done', now, repos, reads });
}

// Which item keys each of collect's repo-level reads is read for (needs-you-only.mjs keyReads, onlyArgs).
const READ_OWNERS = { ciRed: (k) => k.startsWith(CI_RED), othersPrs: (k) => k === OTHERS_PRS, copies: (k) => k === ARTIFACTS, baseState: (k) => k.startsWith(BASE_RED) };

// A repo-level or step item's answer. Done on an unset row requeues every ticket parked on it once the
// row is set, each in its own batch (or names the live session to message); done on behind templates
// checks the copies again now; done on a step records nothing, since the pass reads the step from Jira.
function recordRepoItem({ word, ticket, action, text = '', by = null, now, repos, reads = READS }) {
  // Each item is found as list words it, so a not-now is keyed on the same need; a base red item's done
  // reads the base itself (baseRedDone), so it is found by the record.
  const c = collect({ word, now, repos, reads: null, waits: WT.isRemind(ticket) || ticket.startsWith(TL.HOUSEKEEPING) ? reads ?? READS : null, ...NO.keyReads(ticket, reads ?? READS, READ_OWNERS),
    ...(action.startsWith('done') ? { baseState: null } : {}) });
  let i = c.items.find((y) => (y.repoLevel || y.proposal || y.kind === 'step' || y.kind === 'follow' || y.blocker || y.unpromoted || y.finished || y.planFirst || y.promotion != null || y.epicReview != null || y.promotionOwner != null || y.promotionApprove != null) && y.t.key === ticket)
    ?? [...c.checking, ...c.waiting.filter((y) => y.kind === 'routed')].find((y) => y.t.key === ticket);
  // A row set since the list was shown no longer groups its parks there; done still finds them. One
  // put off is dropped as it stands, before that.
  if (!i && ticket.startsWith(UNSET) && c.named && !(action.split(/\s+/)[0] === 'drop' && c.off.some((y) => y.t.key === ticket))) {
    const key = ticket.slice(UNSET.length);
    const parked = repos.filter((b) => b.slug === c.named.slug && !b.error && b.q)
      .flatMap((b) => needsRows(b).filter((x) => x.t.state === 'parked' && namesRow(String(x.t.park?.question ?? ''), key)).map((x) => ({ r: b, t: x.t })));
    if (parked.length) {
      const g = { r: standingOf(repos, c.named), key, parked };
      // With its held count, as the list counts it, so a not-now on it put off already needs its owner.
      i = { r: g.r, t: { key: ticket }, ...unsetItem(g), behind: heldBehindAll(parked.map((p) => [p.r, p.t.key])) };
      i.putOffKey = putOffKey(i.r, i.t, i);
    }
  }
  // So does a gap item's: once its row reads yes its parks no longer group, and done arms them then. A
  // park is read as it was grouped, its own row not yet yes, and only one waiting on the person
  // (clears-when none) is taken: one already armed keeps its condition. One the person put off or
  // dropped with not-now is left out, as the list leaves it out before grouping (judged).
  if (!i && ticket.startsWith(GAP) && c.named && action.split(/\s+/)[0] === 'done') {
    const row = ticket.slice(GAP.length);
    const r = standingOf(repos, c.named);
    const asGrouped = (k) => (k === row ? 'no' : repoPermission(r.slug, k));
    const listed = (b, register, x) => !['put_off', 'dismissed'].includes(judged(b, x, register).l.status);
    const parked = repos.filter((b) => b.slug === c.named.slug && !b.error && b.q)
      .flatMap((b) => {
        const register = readRegister(b.stateDir);
        return needsRows(b).filter((x) => x.t.state === 'parked' && (x.t.park?.clears_when?.kind ?? 'none') === 'none' && gapOf(x.t.park?.question, asGrouped) === row && listed(b, register, x)).map((x) => ({ r: b, t: x.t }));
      });
    if (parked.length >= GAP_MIN) {
      i = { r, t: { key: ticket }, ...gapItem({ r, row, setting: repoPermission(r.slug, row), parked }) };
      i.putOffKey = putOffKey(i.r, i.t, i);
    }
  }
  const [verb] = action.split(/\s+/);
  // A drop names one session, so it still finds that session's archive item once the key has moved
  // (another session joined or left the list since it was shown): the batch's item as it stands now.
  if (!i && verb === 'drop' && ticket.startsWith(`${CLOUD_ARCHIVE}:`)) {
    const scope = ticket.slice(0, ticket.lastIndexOf(':') + 1);
    i = c.items.find((y) => y.kind === CLOUD_ARCHIVE && y.t.key.slice(0, y.t.key.lastIndexOf(':') + 1) === scope && cloudAsksOf(y, text).length) ?? null;
  }
  const dropped = !i && verb === 'drop' ? dropPutOff(c, ticket, now) : null;
  if (dropped) return dropped;
  // Done on a put-off item is answered as the listed item's done is, and then it leaves Put off: a
  // done that records nothing (a noted item) would otherwise leave it there.
  const off = !i && verb === 'done' ? c.off.find((y) => y.t.key === ticket) : null;
  if (off) {
    if (!off.actions.some(([a]) => a === 'done')) return { ok: false, line: `${off.r.repo} ${ticket}: ${putOffDoneRefusal(off.kind, off.actions.map(([a]) => a.split(' ')[0]))}` };
    const out = answerRepoItem(off, { ticket, verb, text, now, reads });
    return out.ok ? { ...out, line: `${out.line} It leaves Put off (${dismissPutOff(off, now)}).` } : out;
  }
  if (!i) return { ok: false, line: `${c.named?.name ?? word} ${ticket}: desk-q does not count it as needing you, so nothing was recorded.` };
  return answerRepoItem(i, { ticket, verb, text, by, now, reads });
}

// Answers repo-level or step item `i` with `verb`, as recordRepoItem found it: { ok, line, message }.
function answerRepoItem(i, { ticket, verb, text, by = null, now, reads }) {
  const say = (ok, line, message = null) => ({ ok, line: `${i.r.repo} ${ticket}: ${line}`, message });
  if (!i.actions.some(([a]) => a === verb)) return say(false, `${verb} is not an action for a ${i.kind} item (${i.actions.map(([a]) => a).join(', ')}).`);
  const offFor = putOffFor(verb === 'not-now' ? text : '');
  const owner = ownerOf(verb === 'not-now' ? offFor.rest : text);
  const unowned = verb === 'not-now' ? unownedRefusal(i.behind ?? 0, owner) : null;
  if (unowned) return say(false, unowned);
  if (i.kind === CLOUD_ARCHIVE && verb === 'drop') {
    const named = cloudAsksOf(i, text);
    if (named.length > 1) return say(false, `"${one(text)}" names ${named.length} sessions it lists (${named.map((x) => `${x.session} ${x.url}`).join('; ')}); drop one by its id or URL, so nothing was recorded.`);
    const [d] = named;
    if (!d) return say(false, `drop names one session it lists, by its id, URL or name (${(i.asks ?? []).map((x) => x.session).join(', ')}); ${String(text ?? '').trim() ? `"${one(text)}" is none of them` : 'none was named'}, so nothing was recorded.`);
    try { recordKept(i.r.stateDir, [{ session: d.session, mark: 'live', why: d.why }], now); } catch (e) { return say(false, `recording it was refused (${one(e.message)}), so it stays on your list.`); }
    const left = i.asks.length - 1;
    return say(true, `dropped ${d.name ?? d.key} (${d.session}) as still live: it is not listed again unless it is listed for a new reason. ${left ? `${left === 1 ? '1 session stays' : `${left} sessions stay`} on the item, under a new key.` : 'No session is left, so the item goes.'}`);
  }
  // Not-now on an archive item marks each session it names, so a regrouped item does not bring them back.
  if (verb === 'not-now' && i.kind === CLOUD_ARCHIVE) {
    try { recordKept(i.r.stateDir, (i.asks ?? []).map((d) => ({ session: d.session, mark: 'not-now', why: d.why })), now); } catch (e) { return say(false, `recording it was refused (${one(e.message)}), so it stays on your list.`); }
  }
  if (verb === 'not-now') {
    addPutOff(putOffEntry({ ticket, ...i.putOffKey, by: owner, at: new Date(now).toISOString(), days: offFor.days, ...(i.kind === 'step' ? { actions: verbsOf(i) } : {}) }), i.putOffDir ?? i.r.stateDir);
    return say(true, `put off (${notNowPath(i.putOffDir ?? i.r.stateDir)}).${i.planFirst ? stillWords(i.behind ?? 0) : ''}`);
  }
  // Done on a follow item records the steps it lists as settled (run, or closed on the PR's own evidence), each by its text and gate, under the queue
  // lock, so the ticket's other steps (another gate's, or one written since this read) are kept.
  if (i.kind === 'follow') {
    const m = queueCmd(i.r, ['follow-ran', i.ticket, JSON.stringify(i.steps), new Date(now).toISOString()]);
    if (!m.ok) return say(false, `recording it was refused: ${m.out}`);
    // A session's claim on it ends with it.
    try { clearClaim(i.t.key, i.r.stateDir, new Date(now).toISOString()); } catch { /* an unreadable register holds no claim to clear */ }
    return say(true, 'recorded done, so it is off your list.');
  }
  if (i.proposal) return proposalAnswer(i, verb, text, reads ?? READS, now, say);
  if (i.unpromoted) return verb === 'promote' ? promoteBase(i, say) : verb === 'onto' ? ontoBase(i, say) : startWithout(i, say);
  if (i.finished) return startNoPr(i, say);
  if (i.planFirst) return say(true, `nothing recorded. Open the batch's session, or an interactive one in ${rootOf(i.r)}, and run /desk-ticket ${i.ticket}: it claims ${i.ticket}${i.planFirst.length > 1 ? `, and ${andList(i.planFirst.slice(1))} wait for a session to take ${i.planFirst.length === 2 ? 'it' : 'them'} on` : ''}.`);
  if (i.promotion != null) return say(true, `noted: the next pass reads promotion PR #${i.promotion}'s checks again, and this item goes once they pass.`);
  if (i.epicReview != null) return say(true, `noted: the next pass reads epic PR #${i.epicReview}'s review and comments again, and this item goes once a clean review stands at its head or your comment accepts its gaps.`);
  if (i.promotionOwner != null) return say(true, `noted: the merge driver reads promotion PR #${i.promotionOwner} again, and this item goes once its state moves.`);
  if (i.promotionApprove != null) return say(true, `nothing recorded: done is not an approval. The merge driver reads promotion PR #${i.promotionApprove} again, and this item goes once it is merged; to have desk merge it, run promotion-owner.mjs approve ${i.promotionApprove} ${i.head} ${i.target} as the item says.`);
  if (i.kind === 'promote') return standingGo(i, say);
  if (i.kind === 'promotion-refused') {
    try { clearRefused(i.r.stateDir); } catch (e) { return say(false, `it could not be cleared (${one(e.message)}), so it stays on your list.`); }
    return say(true, 'cleared, so it is off your list; the standing item lists again for a new go while the default branch is ahead and green.');
  }
  if (i.blocker) return say(true, `noted: the next pass that reads ${i.ticket}'s blockers clears this once ${i.blocker} is no longer linked, and lifts any hold on it.`);
  if (i.kind === REVIEWER) return say(true, 'noted: the next pass checks the account again, and lifts the hold on every PR it names once the check passes.');
  if (i.kind === 'ask' && verb === 'answer') {
    if (i.choice) return say(false, 'a choice is answered by naming one of its options, so nothing was recorded.');
    const said = String(text ?? '').trim();
    if (!said) return say(false, 'answer needs the text to record, so nothing was recorded.');
    let a;
    try { a = answerAsk(i.r.stateDir, i.id, { chose: said, by: by ?? 'person', at: now }); } catch (e) { return say(false, `the answer could not be recorded (${one(e.message)}).`); }
    return a ? say(true, 'recorded as your answer; the session that asked reads it (needs-you.mjs ask-status), and it is off your list.') : say(false, 'it is no longer open: it was answered or applied already.');
  }
  if (i.kind === 'ask' && i.choice && verb !== 'done') {
    let a, wrote = null;
    try { if (i.settles === 'standing') wrote = OH.answerNarrowed({ slug: i.r.slug, state: i.r.stateDir, id: i.id, chose: verb, by, now }); a = answerAsk(i.r.stateDir, i.id, { chose: verb, by: by ?? 'person', at: now }); } catch (e) { return say(false, `the choice could not be recorded (${one(e.message)}).`); }
    return a && wrote ? say(true, `${verb}: ${wrote}, so it is off your list.`) : a ? say(true, `${verb}, recorded as your choice; the session that asked reads it (needs-you.mjs ask-status), and it is off your list.${KA.keepAnswer(i.r, a)}`) : say(false, 'it is no longer open: it was answered or applied already.');
  }
  if (i.kind === 'ask') {
    try { removeAsk(i.r.stateDir, i.id); } catch (e) { return say(false, `it could not be taken off the list (${one(e.message)}).`); }
    return say(true, 'done, so it is off your list.');
  }
  if (i.kind === STALLED) return say(true, 'noted: this item goes once a pass runs again; done records nothing.');
  if (i.kind === REPO_STALLED) return say(true, 'noted: this item goes once what stopped the batch clears; done records nothing.');
  if (i.kind === PERSON_HOLD) return say(true, 'noted: the next pass reads the mode again, and this item goes once it is off; done records nothing.');
  if (i.kind === 'dead-root') return say(true, `noted: this item goes once nothing waits on ${i.deadRoot}, or it is no longer post-launch or put off; done records nothing.`);
  if (i.kind === 'base-red') return baseRedDone(i, reads ?? READS, say);
  if (i.kind === 'offline-runner') return say(true, 'noted: desk reads the runs again on each pass and merge driver loop, and this item goes once none waits on that runner; done records nothing.');
  if (i.kind === 'repair-wait') return say(true, 'noted: the next pass reads the repair again, and this item goes once it starts or the base reads green; done records nothing.');
  if (i.kind === 'base-no-ci') return say(true, 'noted: the merge driver reads the base again each loop, and this item goes once its head has a run; done records nothing.');
  if (i.kind === 'ci-red') return say(true, 'noted: this item goes once the alarm closes the issue, when every CI lane on main is green and fresh; done records nothing.');
  if (i.kind === OTHERS_PRS) return say(true, 'noted: the list is read from GitHub each time, and a PR leaves it once it is merged, closed or neither approved and clean nor in conflict; done records nothing.');
  if (i.kind === CLOUD_ARCHIVE) {
    try { recordArchived(i.r.stateDir, i.sessions); } catch (e) { return say(false, `recording it was refused (${one(e.message)}), so it stays on your list.`); }
    return say(true, `recorded ${i.sessions.length === 1 ? 'the session' : `all ${i.sessions.length} sessions`} ${verb === 'gone' ? 'already gone' : 'archived'}, so it is off your list.`);
  }
  if (i.kind === 'ticketless') return say(true, `noted: the next pass that finds PR #${i.pr} merged or closed drops this item; done records nothing.`);
  if (i.kind === 'housekeeping') return TL.housekeepingAnswer(i, verb, say);
  if (i.doneSays) return say(true, i.doneSays);
  if (i.kind === 'routed') return say(true, `noted: the next pass that reads their answer on ${i.ticket} brings it back to you and drops this item; done records nothing.`);
  if (i.kind === WT.REMIND) return WT.remind(i, { reads: reads ?? READS, say, now });
  if (i.kind === LEASE_TRIAL) return leaseTrialAnswer(verb, now, say);
  if (i.kind === PAGE) return say(true, 'noted: once desk is installed again, the next upload checks the page; once it finds the composer this item goes and the upload queue resumes.');
  if (i.kind === FAULT) return say(true, 'noted: the next pass tries the uploads again, and this item goes once the upload queue works; done records nothing.');
  if (MI.isModelsKey(ticket)) return MI.modelsDone(i, (x) => dismissPutOff(x, now), say);
  if (i.kind === 'step' && verb === 'admit') return say(true, `nothing recorded. Run /desk-admit ${i.step} in ${rootOf(i.r)}; what waits on it stays held until it is Done.`);
  if (i.kind === 'step') return say(true, `noted: the next pass that reads ${i.step} from Jira lifts the hold on what waits for it once it is Done${i.r.ctx?.merges ? ', and desk then merges them' : ''}.`);
  if (i.kind === ARTIFACTS) return artifactsDone(i, say);
  if (i.gap) return gapAnswer(i, verb, now, say);
  if (i.kind === TEMPLATES) {
    let rec;
    try { rec = templatesCheck({ slug: i.r.slug, force: true, now }).record; } catch (e) { return say(false, `could not check the copies again (${one(e.message)}), so it stays on your list.`); }
    const still = rec.files.filter((f) => f.status === 'BEHIND').map((f) => f.path);
    return still.length
      ? say(false, `${andList(still)} ${still.length === 1 ? 'is' : 'are'} still behind on ${rec.ref}, so it stays on your list. First merge the PR /desk-update opened, ${pinnedMerge('<n>', ghRepoOf(i.r))}.`)
      : say(true, `no copy is behind on ${rec.ref} now, so it is off your list.`);
  }
  const key = ticket.slice(UNSET.length);
  if (repoPermissionUnset(i.r.slug, key)) return say(false, `§3 ${key} is still not set in ${i.r.repo}'s config, so nothing was requeued. Answer it with /desk-update in ${rootOf(i.r)} first.`);
  const { refused, parts, first } = requeueParked(i.parked);
  return say(!refused.length, `§3 ${key} is set now: ${parts.join('; ')}.`,
    first ? { to: first[0], text: `${andList(first[1])} parked on §3 ${key}, which is now set: requeue ${themOf(first[1])} (node ~/.claude/desk/bin/queue.mjs requeue <TICKET>).` } : null);
}

// What is left: desk-q's NEEDS YOU count in scope (needsCount's rule), then a line for each unfinished batch there whose passes are
// stopped, needing the person or not: one just answered no longer does, and still waits on a pass.
export function leftText({ word = null, now = Date.now(), repos = loadRepos(now, word) } = {}) {
  const c = scopeOf(repos, word);
  const where = c.named ? ` in ${c.named.name}` : '';
  const counted = c.scope.filter((x) => !x.error && (x.q || x.asks?.length));
  const counts = counted.map(needsCount);
  // Each batch counts its repo's person-use hold, and the reminders due on its own requests; collect lists the hold
  // once a repo, and one reminder a person over every batch of it, so they are counted so.
  const once = (l) => l.filter((s) => [PERSON_HOLD, WT.REMIND].includes(s.item.kind)).length;
  let n = counts.reduce((a, y) => a + y.shown - once(y.items), 0);
  let putOff = counts.reduce((a, y) => a + y.putOff - once(y.offItems), 0);
  const theirs = repos.filter((x) => !x.error && x.q && counted.some((y) => y.slug === x.slug));
  for (const s of [...personHoldItems(counted.flatMap((x) => (x.batches ?? [x]).filter((b) => b.q)), now), ...remindersOf(theirs, undefined, now)]) {
    const st = lookupItem(readRegister(s.dir), putOffKey(s.r, s.t, s.item)).status;
    if (st === 'put_off') putOff++; else if (st !== 'dismissed') n++;
  }
  const lines = [`desk-q counts ${n} item${n === 1 ? '' : 's'} needing you${where}.${putOffLine({ putOff })}`];
  for (const r of (c.named ? c.scope : repos).filter((x) => !x.error && x.q && !x.live && (x.rows.length || x.prs.length))) {
    lines.push(`Passes are stopped in ${r.name}, so nothing acts on its answers yet. To resume: ${resumeOf(r)}.`);
  }
  return lines.join('\n');
}

// The items queued for an interactive session (an item's `queued`) that no session has taken, as a
// session ending leaves them (hooks/desk-handoff.py, on SessionEnd): a heading line and one line each, or
// '' with none. One handed to its ticket's assignee is not the person's to take. A park a session claimed is
// that session's, so collect lists it nowhere, and one put off with not-now waits for its inputs to change.
export function queuedText({ word = null, now = Date.now(), repos = loadRepos(now, word) } = {}) {
  // The copies are read, so a design published or saved since its park is worded as copied, as list words it.
  const left = collect({ word, now, repos, reads: null, ciRed: null, copies: READS.copies }).items.filter((i) => i.queued && !forInfo(i));
  if (!left.length) return '';
  const n = left.length;
  return [`desk: ${n === 1 ? '1 item' : `${n} items`} queued for an interactive session ${n === 1 ? 'was' : 'were'} not taken in this one, so ${n === 1 ? 'it waits' : 'they wait'} for the next; /desk-needs-you lists ${n === 1 ? 'it' : 'them'}:`,
    ...left.map((i) => `- ${i.r.word} ${i.t.key}: ${i.need}`)].join('\n');
}

// Records an action a session hands the person on the repo `word` names: { ok, line }.
// `until`: the tickets and PRs (#<n>) it waits on (--until), so a pass drops it once they are all merged
// (a ticket: or done).
// `blocked`, `why`, `recommendation` and `ifSilent` are its contract (needs-you-contract.mjs), each one
// required, the recommendation given by --recommend on a choice; `reversible` gives a missing if-silent
// line as BUILD_WITHOUT.
export function ask({ word, text, until = [], options = [], recommend = null, applyBy = null, neverDefault: never = null, blocked = null, why = null, recommendation = null, ifSilent = null, reversible = false, now = Date.now(), repos = loadRepos(now, word) }) {
  const what = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!what) return { ok: false, line: `say what the person is to do: ${ASK_USAGE}` };
  if (until.some((k) => !SAFE_ID.test(k) && !PR_UNTIL.test(k))) return { ok: false, line: `--until wants ticket keys or PRs (#<n>), comma-separated, not "${until.join(',')}"` };
  const checked = checkItem({ blocked, why_you: why, recommendation: recommendation ?? recommend, if_silent: ifSilent, reversible });
  if (!checked.ok) return { ok: false, line: `${checked.line}, so nothing was recorded: ${ASK_USAGE}` };
  const r = standingOf(repos, batchesNamed(repos, word).named);
  let choice = null;
  if (options.length || recommend || applyBy || never) {
    if (options.length < 2 || options.some((o) => !OPTION.test(o)) || new Set(options).size < options.length) return { ok: false, line: `--options wants two or more different one-word options, |-separated, not "${options.join('|')}"` };
    if (options.some((o) => ['done', 'not-now'].includes(o))) return { ok: false, line: '--options cannot be done or not-now: those are every ask\'s own' };
    if (recommend != null && !options.includes(recommend)) return { ok: false, line: `--recommend wants one of the options (${options.join(', ')}), not "${recommend}"` };
    const by = applyBy == null ? null : applyByOf(applyBy, new Date(now));
    if (applyBy != null && !by) return { ok: false, line: `--apply-by wants a local HH:MM or an ISO time, not "${applyBy}"` };
    const nd = recommend ? neverDefault(what, recommend, never) : null;
    const at = !recommend || nd ? null : by ?? nextCheckin(repoCheckinTimes(r.slug), new Date(now));
    choice = { options, recommended: recommend, apply_by: at ? at.toISOString() : null, never_default: nd };
  }
  const { id, added, until: kept, ask: a } = addAsk(r.stateDir, what, now, { until, choice, contract: { ...checked.contract, ...(reversible ? { reversible: true } : {}) } });
  const when = choice ? deadlineText(a, new Date(now)) : null;
  return { ok: true, line: `${r.repo} ${ASK}${id}: ${added ? 'recorded' : 'already recorded'}; /desk-needs-you and desk-q list it until you ${choice ? `choose (${options.join(', ')})` : 'say done'}${kept.length ? `, or a pass finds ${kept.join(', ')} merged or done` : ''}${when ? `; it ${when}` : ''}.` };
}

// A session takes a follow item or a stopped flow's ask on (claim <item> --by <session>): desk-q shows it as checking (<session>)
// and leaves it out of the person's count until done, or until the session is idle past §3b "Release
// idle claims after (hours)" (liveClaim). `item` is its key (follow:<KEY>…) or the ticket it is about,
// where that names one item. A parked ticket's key claims its question: desk-q shows it under Waiting
// as being handled by <session> (parkClaim).   -> { ok, line }
// With `person` in place of `session` (claim --for), a follow item is claimed for a person rather than a
// session: listed as checking (<person>) until done or the claim lapses (liveClaim).
export function claim({ word = null, item, session = null, person = null, now = Date.now(), repos = loadRepos(now, word) }) {
  if (person != null) {
    if (!SESSION_ID.test(String(person))) return { ok: false, line: `--for wants a person's name as one word (letters, digits, - and _), not "${person}"` };
  } else if (!SESSION_ID.test(String(session ?? ''))) return { ok: false, line: `--by wants a session id (letters, digits, - and _), not "${session ?? ''}"` };
  const c = collect({ word, now, repos, reads: null, ciRed: null });
  const follows = [...c.items, ...c.checking].filter((y) => y.kind === 'follow' || forSession(y));
  const exact = follows.filter((y) => y.t.key === item || y.t.key === `${FOLLOW}${item}`);
  // A parked ticket's item, listed as needing the person or already handled by a session.
  const parked = c.scope.filter((x) => !x.error && x.q).flatMap((r) => [...r.rows, ...(r.prs ?? [])]
    .filter((x) => x.t.key === item && x.t.state === 'parked' && (needsRows(r).includes(x) || parkClaim(x.b ?? r, x.t, readRegister((x.b ?? r).stateDir), now)))
    .map((x) => ({ r: x.b ?? r, q: r.q, ctx: r.ctx, t: x.t, ticket: x.t.key, parked: true })));
  const hits = exact.length ? exact : parked.length ? parked : follows.filter((y) => y.ticket === item);
  const where = c.named ? ` in ${c.named.name}` : '';
  if (!hits.length) return { ok: false, line: `no check after merge or parked ticket${where} is listed as ${item}, so nothing was claimed: claim takes the key of a follow item, a stopped flow or a parked ticket (needs-you.mjs list shows them).` };
  if (hits.length > 1) return { ok: false, line: `${item} names ${hits.length} items${where} (${hits.map((y) => `${y.t.key}${c.named ? '' : ` in ${y.r.name}`}`).join(', ')}): claim one by its key${c.named ? '' : ' and repo'}.` };
  const [i] = hits;
  if (person != null) {
    if (i.parked) return { ok: false, line: `${i.r.repo} ${i.t.key} is a parked ticket, which a session takes on (--by <session>), not a person, so nothing was claimed.` };
    addClaim({ item: i.t.key, person, ticket: i.ticket, at: new Date(now).toISOString() }, i.r.stateDir);
    const { hours } = claimHoursOf(i.r.slug);
    return { ok: true, line: `${i.r.repo} ${i.t.key}: claimed for ${person}. desk-q shows it as checking (${person}) and leaves it out of your count until it is done${hours > 0 ? `, or for ${hours} hours (§3b Release idle claims after)` : ''}, and for ${CLAIM_MAX_DAYS} days at most.` };
  }
  // A park the orchestrator holds, or that waits on the person's approval, is settled only by its
  // release or approval (as queue.mjs park --claimed-by refuses); one that needs the person for a reason
  // a claim does not settle (a stalled handoff, a busy worktree) would stay in Needs you.
  if (i.parked && (isHeld(i.t) || spinePark(i.t) || shownState(i.q, i.t, { ...i.ctx, handledBy: () => session }) !== 'waiting')) {
    return { ok: false, line: `${i.r.repo} ${i.t.key} needs ${handedTo(i.r, { t: i.t, k: 'needs' })?.who ?? 'you'} for a reason a claim does not settle (${isHeld(i.t) || spinePark(i.t) ? 'only its release or approval settles it' : 'it would stay listed as it is'}), so nothing was claimed.` };
  }
  if (!transcriptOf(session)) return { ok: false, line: `no transcript for session ${session} on this computer, so nothing was claimed: --by wants the id of a session here.` };
  addClaim({ item: i.t.key, session, ticket: i.ticket, at: new Date(now).toISOString() }, i.r.stateDir);
  const { hours } = claimHoursOf(i.r.slug);
  const until = hours > 0 ? `, or session ${session} has been idle past §3b Release idle claims after (${hours} hours)` : '';
  if (i.parked) return { ok: true, line: `${i.r.repo} ${i.t.key}: claimed by session ${session}. desk-q shows it under Waiting as being handled by ${session} and leaves it out of your count until it is answered${until}.` };
  return { ok: true, line: `${i.r.repo} ${i.t.key}: claimed by session ${session}. desk-q shows it as checking (${session}) and leaves it out of your count until it is done${until}, and for ${CLAIM_MAX_DAYS} days at most.` };
}

// Every claimed check (claimedChecks) as lines, each whole (claimedText), and only `by`'s where given.
export function claimedList({ word = null, by = null, now = Date.now(), repos = loadRepos(now, word) } = {}) {
  const { named, scope } = scopeOf(repos, word);
  const all = claimedChecks({ named, scope, repos }, sessionItems, now).filter((i) => !by || [i.claim.session, i.claim.person].includes(by));
  return all.length ? all.map((i) => claimedText(i, now)).join('\n') : `No check after merge is claimed${by ? ` by ${by}` : ''}${named ? ` in ${named.name}` : ''}.`;
}

// Whether ask `id` of the repo is open, or which option was chosen, by whom, and when.
export function askStatus({ word, id, now = Date.now(), repos = loadRepos(now, word) }) {
  const r = standingOf(repos, batchesNamed(repos, word).named);
  const open = readAsks(r.stateDir).find((a) => a.id === id);
  if (open) return { ok: true, line: `${r.repo} ${ASK}${id}: open${open.recommended ? `; it ${deadlineText(open, new Date(now)) ?? 'waits for an answer'}` : ''}` };
  const a = answerOf(r.stateDir, id);
  if (!a) return { ok: true, line: `${r.repo} ${ASK}${id}: not open, and no choice is recorded (done, or never asked)` };
  // A default the person overrode from the check-in digest (digest.mjs override) stands as their choice.
  const o = a.by === 'default' ? readDecisions(r.stateDir).overrides.filter((x) => x.ticket === `${ASK}${id}`).at(-1) : null;
  if (o) return { ok: true, line: `${r.repo} ${ASK}${id}: ${o.chose}, chosen by the person at ${o.at}, overriding ${a.chose}, which desk applied by default at ${a.answered_at}` };
  return { ok: true, line: `${r.repo} ${ASK}${id}: ${a.chose}, chosen ${a.by === 'default' ? 'by default, nobody having chosen,' : a.by === 'decider' ? 'by desk\'s decider' : 'by the person'} at ${a.answered_at}` };
}

// What each subcommand runs, given its arguments and the run's own: `lines` to print, `end` a result to
// stop on, `usage` that result for arguments it does not take, `at` its reads, `asksOf`, and list's flags
// as NO.listFlags read them. -> undefined, or the result it stops on
export const SUBCOMMANDS = {
  list(rest, { lines, usage, at, asksOf, only, words, how }) {
    if (words.length > 1 || words.some((a) => a.startsWith('--'))) return usage();
    const { word, settle } = how;
    if (rest.includes('--json')) lines.push(JSON.stringify(listItems({ ...how, asksOf }), null, 2));
    else lines.push([...(settle ? refresh({ word, ...at }) : []), listText(collect({ ...how, ...(only ? NO.onlyArgs(only, how.reads ?? READS, repoItem(only), READ_OWNERS) : {}) })), NM.factsLine()].filter(Boolean).join('\n'));
  },
  left(rest, { lines, usage }) { if (rest.length > 1) return usage(); lines.push(leftText({ word: rest[0] ?? null })); },
  queued(rest, { lines, usage }) {
    if (rest.length > 1) return usage();
    const q = queuedText({ word: rest[0] ?? null });
    if (q) lines.push(q);
  },
  record(rest, { lines, end, usage, at }) {
    if (rest.length < 3) return usage();
    // --by decider: the decider recording a review gap's recommendation it took for the person.
    const byAt = rest.indexOf('--by');
    const by = byAt >= 0 ? rest.splice(byAt, 2)[1] ?? '' : null;
    if (by != null && by !== 'decider') return end(EXIT.SHOW_PERSON, `--by takes decider, not '${by}'\n`);
    const [word, ticket, verb, ...more] = rest;
    // An override names its decision id before the choice.
    const [action, text] = verb === 'override' ? [`override ${more[0] ?? ''}`, more.slice(1).join(' ')] : [verb, more.join(' ')];
    const res = record({ word, ticket, action, text, by, ...at });
    lines.push(res.line);
    if (res.message) lines.push(`MESSAGE ${res.message.to ?? '(no batch name recorded)'}: ${res.message.text}`);
    if (!res.ok) return end(EXIT.SHOW_PERSON);
  },
  move(rest, { lines, end, usage, at }) {
    if (rest.length !== 3) return usage();
    const [word, ticket, to] = rest;
    const res = record({ word, ticket, action: 'move', text: to, ...at });
    lines.push(res.line);
    if (!res.ok) return end(EXIT.SHOW_PERSON);
  },
  ask(rest, { lines, end, usage }) {
    const f = rest.length >= 2 ? NO.askFlags(rest.slice(2)) : null;
    if (!f) return usage();
    const res = ask({ word: rest[0], text: rest[1], ...f });
    lines.push(res.line);
    if (!res.ok) return end(EXIT.SHOW_PERSON);
  },
  'ask-status'(rest, { lines, usage }) {
    if (rest.length !== 2 || !/^(ask:)?\d+$/.test(rest[1])) return usage();
    lines.push(askStatus({ word: rest[0], id: Number(rest[1].replace(/^ask:/, '')) }).line);
  },
  'false-alarm'(rest, { lines, end, usage }) { if (rest.length !== 2 || !/^(ask:)?\d+$/.test(rest[1])) return usage();
    const repos = loadRepos(Date.now(), rest[0]), res = KA.falseAlarm(standingOf(repos, batchesNamed(repos, rest[0]).named), Number(rest[1].replace(/^ask:/, '')));
    lines.push(res.line); if (!res.ok) return end(EXIT.SHOW_PERSON);
  },
  claim(rest, { lines, end, usage }) {
    if (rest.length < 3 || rest.length > 4 || !['--by', '--for'].includes(rest.at(-2))) return usage();
    const [word, item] = rest.length === 4 ? rest : [null, rest[0]];
    const who = rest.at(-1);
    const res = claim({ word, item, ...(rest.at(-2) === '--for' ? { person: who } : { session: who }) });
    lines.push(res.line);
    if (!res.ok) return end(EXIT.SHOW_PERSON);
  },
  claimed(rest, { lines, usage }) { const args = NO.claimedArgs(rest); if (!args) return usage(); lines.push(claimedList(args)); },
};

// One run of the command line, in this process: { code, out, err }, which the entry below prints and exits
// with. `reads` is what list's refresh and collect, and record, read through (READS where none is given).
export function run(argv, { reads, asksOf = null } = {}) {
  const [cmd, ...rest] = argv;
  const lines = [];
  const end = (code, err = '') => ({ code, out: lines.map((l) => `${l}\n`).join(''), err });
  const at = reads === undefined ? {} : { reads };
  try {
    NM.setLive(rest.includes('--live')); // the person asking for live facts: every read goes to GitHub
    const { mirror, only, words, how, error } = NO.listFlags(cmd, rest, at.reads, READS);
    NM.setMirror(mirror);
    if (error) return end(EXIT.SHOW_PERSON, error);
    const usage = () => end(EXIT.SHOW_PERSON, `usage: needs-you.mjs list [--json] [--no-settle] [--live | --mirror] [--item <KEY>] [<repo>] | record <repo> <TICKET> <action> ["<text>"] [--by decider] | move <repo> <TICKET> <batch> | left [<repo>] | queued [<repo>] | ${ASK_USAGE.replace('needs-you.mjs ', '')} | ask-status <repo> <id> | false-alarm <repo> <id> | claim [<repo>] <item> --by <session> | --for <person> | claimed [<repo>] [--by <session>]\n`);
    const stop = (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest, { lines, end, usage, at, asksOf, only, words, how });
    if (stop) return stop;
  } catch (e) { return end(EXIT.SHOW_PERSON, `${e.message}\n`); }
  return end(0);
}

// The records log's reader, which desk-ui reads through this module.
export { readRecords } from './needs-you-records.mjs';

if (isMain(import.meta.url, process.argv[1])) {
  const argv = process.argv.slice(2);
  const main = (opts) => {
    const { code, out, err } = run(argv, opts);
    logRecordRun(argv, code, out);
    // Through console, which drops a write to a closed pipe rather than throwing EPIPE and exiting 1.
    if (out) console.log(out.replace(/\n$/, ''));
    if (err) console.error(err.replace(/\n$/, ''));
    process.exitCode = code;
  };
  NO.withAsks(argv, main);
}
