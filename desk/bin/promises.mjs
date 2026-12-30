// The flows desk promises happen on their own (a timer, a pass step, a graduation, an alert, a reclaim,
// an install), each with the evidence it leaves when it runs and the window that evidence must appear
// in, and the one checker that reads them. `desk-env promises` prints the report; `desk-env promises
// --watch`, run by the supervisor's tick, checks them hourly and raises and clears what stopped (watchTick).
//
// A row's `source` names the doc that promises it and a short phrase quoted from the promising line,
// `<doc> "<phrase>"` (the doc a path from the repo root), never a line number: an edit above the line
// leaves the citation good: tests/test_promises.mjs finds each phrase wherever its line has moved to.
//
// A row's evidence is one of these kinds, read by evidenceTime and no per-row code:
//   file      the newest modification time of `path` (a `*` in any part matches any name; `path` may
//             be a list of such paths)
//   log       the time of the last line in `path` (read whole, after its rotated `<path>.1`) matching `pattern`: the time its named group `at`
//             captured, else its `at`/`ts`/`time` field when the line is JSON, else a timestamp it
//             starts with (`== <time>`, `[<time>]`), else that of the nearest such line above it (a
//             supervisor report's header), else the file's mtime
//   workflow  the newest run of the workflow file `workflow` in `repo`, with `conclusion`, on `branch`
//             and from `event` where each is given, however many newer runs ended otherwise. With a
//             `conclusion`, none inside the window is read again without GitHub's filter before it counts
//   live      what holds right now, read by the context's `live[check]()`: { gaps: [{ name, why, since }] },
//             each a place the promise is not kept, `since` when it stopped being kept (ms, or null when
//             unknown). No gap is ok; a gap older than the window, or of unknown age, is broken, its row
//             naming each (liveRow). `words` say what is promised.
// `<state>` in a path is this repo's autopilot state folder, `<desk>` desk's home (~/.claude/desk),
// `<autopilot>` the machine's autopilot folder (~/.desk-autopilot), `<checkout>` this repo's main
// checkout, `<worktrees>` its §2 Worktrees directory, `<home>` the user's home folder, `<queue>` the
// folder holding this repo's standing queue.json (its ledger beside it, each named batch's queue under batches/). A `repo` is `owner/name`,
// `<gh-repo>` (this repo, the default) or `<home-repo>` (desk's home repo, the origin of the checkout
// desk installs from).
//
// `when` names what must hold for the flow to be owed on this machine (an unmet one reports the row
// n/a, with why): `platform` (darwin|linux), `wsl` (true), `rows` ([[config id, value]...]),
// `machine` ([machine profile key, value]), `perm` (a §3 key that must be yes), `lever` (a lever that
// must be on), `last` ([[path,
// field, value]...]: a field of a JSON file, or of a JSON-lines file's last line, dotted for a nested
// one, so a flow that runs only with work is owed only while there is some); a value `!<v>` means
// set and not <v>, and in `last` `null` means unset. `ticket` names the open ticket already covering
// a flow known to be broken: the report prints it instead of adding a finding. A ticket the tracker
// reads done (`ctx.ticketDone`) covers nothing: the flow broke again, and its row says so (`ticket_done`).
//
// A flow that runs only when something calls for it (an archive once a batch is ready, an upload once
// a worker captured screenshots) names that call as `trigger`, a `file` or `log` evidence of its own.
// With no trigger found the flow is n/a; its evidence must then appear at or after the trigger's last
// time, and only once the trigger is older than the window is its absence broken. A `log` trigger whose
// named group `pr` captures a PR number is a call for a try on that PR: one whose PR has merged or
// closed since is settled, not owed, and so is one its `settled` pattern (naming the same PR) logs after
// it, a try the pass ended with no worker or a check build that failed, and, where a group `head` captures
// the head the call was made at, one whose PR has moved to another. A `log` trigger with `repeats` is logged on every pass the flow is
// due (a pass with a free slot), so it is owed from its first call after the last evidence, not its
// last, and never from a call older than the evidence log's first line read. With a `settled` pattern
// too (`settledWords` saying it), a line matching it ends the calls before it in that log, and calls no
// pass has repeated within the window are over. A `log` trigger naming
// its PR with `green` calls for a merge: an open PR GitHub reads as a draft, blocked (a required check
// or review not passed, a review gate waiting on its approval among them), in conflict, or behind its base
// where §3 pr-update-branch is not yes (the driver then leaves it for a person), or red on a check that
// holds a merge (an approval gate named as such), is not green, and one the driver has paused merges for
// waits on the driver's hold, so its call reads n/a naming it, never a flow that stopped (mergeWaits).
// A `log` trigger naming its PR with `draft` calls for an undraft: a PR out of draft is settled, and a red
// one is owed none until its checks pass (undraftWaits).
// A `file` trigger with `crossed` reads the handoff hook's state of each session (hooks/desk-handoff.py):
// a session of this repo that passed its handoff threshold calls for the file the hook named for it,
// and is owed from the first such call since the last handoff written that its own file does not answer
// (crossings). `file` evidence with `written` leaves out the placeholder that only reserves a handoff's name.
// A `file` trigger with `uploaded` is a screenshot: one whose sha256 the tags file beside its
// folder (upload-batches.mjs) records with an uploaded URL, or as skipped by a finished upload, is
// delivered, and calls for nothing; so is any shot of a ticket a queue records images_uploaded for,
// which the pass has settled, and any whose ticket no open PR names.
//
// A flow with `spawns` needs a worker started for it, and its trigger's named group `key` captures the
// ticket each call is for. Where its calls name no PR, a call its `settled` pattern (naming the same
// ticket, `settledWords` saying it) logs after it owes no worker, and the newest call per ticket is
// the one owed. Its broken row reads n/a naming the hold, not stopped, only where a hold set
// on purpose kept every call still owed from starting, each in the batch whose log holds it (spawnHeld,
// `ctx.spawnHeld`): the call's ticket is held in that batch's queue, or that batch's last pass was held
// by a usage limit or the maintenance window, or by a machine worker cap set by hand
// that names the call's ticket among those it refused a local slot (hand-cap.mjs handCapRefused), or
// by no usable worker login, set so on purpose (a login set off, a subscription waiting at its usage
// limit), that names the call's ticket among those it refused a new session (loginHeldOn; a login
// signed out or failing its checks is no such hold, and the row reads as it did). Each such hold is
// said once, naming the flows it excuses (heldNotices), not once per row or per hourly check. A
// call that cap does not name (one sent to its live cloud session, one waiting for a cloud session, one
// another batch owes) leaves the row broken. A call is held too where the passes its log holds from the
// call on held its ticket (a timed spawn hold, a worker cap, the memory budget, a usage limit, no login)
// and were free to start it for no longer than the window (promise-holds.mjs passesHeld): broken only
// once the passes were free to start it longer than that and did not.
//
// An evidence's or trigger's `words` say it plainly in a broken row's why, and so in its finding; the
// finding's evidence list keeps the paths and pattern.
//
// A broken row records why the flow was due (`due`: the trigger's call, else the `when` conditions it
// is owed under, else that it is owed on every machine); the hourly watch raises nothing without one.
import { isHeld } from './batch-state.mjs';
import {
  driverOwed,
  listBatches,
} from './batches.mjs';
import {
  BATCHES_DIR,
  REPO_DRIVER_LOCK,
  SCREENSHOT_FILE,
  slugOf,
} from './desk-env.mjs';
import { PERM as FILING_ROW, jiraFor } from './desk-findings.mjs';
import {
  lock,
  tryLock,
  unlock,
  writeJsonAtomic,
} from './dir-lock.mjs';
import { dragFiles } from './evidence.mjs';
import {
  addFindings,
  findingEntry,
  readRuns,
  refLabel,
} from './findings-log.mjs';
import {
  evaluateGate,
  normaliseRollup,
  parseStateChecks,
  stateFailing,
} from './gate.mjs';
import { handCapRefused } from './hand-cap.mjs';
import { tailText } from './harvest.mjs';
import { sameHead } from './merge-log.mjs';
import { settleMoved } from './moved-out.mjs';
import { driverPause, driverSaid } from './pass/driver-said.mjs';
import { STALL_MS } from './pass/merge-stall.mjs';
import {
  EVERY_SPAWN,
  passesHeld,
} from './promise-holds.mjs';
import {
  attachArchive,
  everyTicket,
  readQueueAt,
} from './queue-store.mjs';
import { archiveGaps, arenaGaps } from './models-owner.mjs';
import { prNames } from './recoveries.mjs';
import { approvalCause } from './step-owner.mjs';
import {
  fileSha,
  linkedShas,
  readTags,
  skippedShas,
  tagsPath,
} from './upload-batches.mjs';
import { readUploadQueue } from './upload-queue.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  dirname,
  join,
} from 'node:path';

const MIN = 60 * 1000, HOUR = 60 * MIN, DAY = 24 * HOUR;

const KINDS = ['file', 'log', 'workflow', 'live'];
const WHEN_KEYS = ['platform', 'wsl', 'rows', 'machine', 'perm', 'lever', 'last'];
const TRIGGER_KINDS = ['file', 'log'];

const RUN_BY_SUPERVISOR = ['batches-run-by', 'supervisor'];
const SUPERVISED = { rows: [RUN_BY_SUPERVISOR] };
// A batch a pass reported idle runs no pass until its queue changes (supervisor.mjs), so no pass is owed.
const NOT_IDLE = ['<state>/supervisor.json', 'idle', null];
const PASSING = { ...SUPERVISED, last: [NOT_IDLE] };
const SUPERVISOR_LOG = '<state>/supervisor.log';
// Every batch's pass log: the standing batch's, and each named batch's under batches/.
const BATCH_LOGS = [SUPERVISOR_LOG, '<state>/batches/*/supervisor.log'];
// Every repo's pass logs on this machine: a step that runs in whichever repo's pass comes first.
const MACHINE_LOGS = ['<autopilot>/*/supervisor.log', '<autopilot>/*/batches/*/supervisor.log'];
// What the release watch's background check found (maintenance.mjs releaseCheckLog).
const RELEASE_CHECK_LOG = '<autopilot>/maintenance/release-check.log';
// An install: install.sh's record step writes this before it restarts what runs.
const INSTALLED = { kind: 'file', path: '<desk>/installed.json' };
// A session's loop record, the standing batch's and each named batch's (loop-tick.mjs TICK_FILE).
const LOOP_TICKS = ['<state>/loop-tick.json', '<state>/batches/*/loop-tick.json'];
// The findings log and its runs log, the standing batch's and each named batch's (findings-log.mjs).
const FINDINGS_LOGS = ['<state>/findings.jsonl', '<state>/batches/*/findings.jsonl'];
const FINDINGS_RUNS = ['<state>/findings-runs.jsonl', '<state>/batches/*/findings-runs.jsonl'];
// The hook writes at the root of the checkout its session runs in: the main one, or a worktree of it.
const HANDOFFS = ['<checkout>/.handoffs/*.md', '<checkout>/.claude/worktrees/*/.handoffs/*.md', '<worktrees>/*/.handoffs/*.md'];
// The uploader's line for images it placed in a PR, bounded so a dry run or a wait (busy profile,
// throttle, upload queue) is not read as an upload: pr-images and upload-retry both read it.
const IMAGES_PLACED = 'images → #\\d+(?=$| \\||, \\d+ cell)';
// A fix try's label, any escalation included (fix-tries.mjs tryLabel): the fix-try row's evidence and
// settled patterns both read it.
const FIX_TRY_LABEL = '(extra fix try|fix try \\d+ of \\d+( \\([^)]*\\))?)';

export const FLOWS = Object.freeze([
  { id: 'supervisor-tick', what: 'the supervisor ticks every 3 minutes', source: 'docs/guide/autopilot.md "runs a pass at login and every 3 minutes"',
    window: '15m', evidence: { kind: 'file', path: '<state>/orchestrators/*.json' }, when: SUPERVISED },
  { id: 'supervisor-pass', what: 'each tick runs a pass and appends its report to supervisor.log', source: 'docs/guide/autopilot.md "appends each report to `<state>/supervisor.log`"',
    window: '1h', evidence: { kind: 'log', path: SUPERVISOR_LOG, pattern: '^== \\S+Z pass: exit' }, when: PASSING },
  { id: 'pass-metrics', what: 'each pass appends its line to passes.jsonl', source: 'docs/guide/autopilot.md "its line in `passes.jsonl` records both"',
    window: '1h', evidence: { kind: 'file', path: '<state>/passes.jsonl' }, when: PASSING },
  { id: 'merge-driver', what: 'the supervisor keeps the batch\'s merge driver running', source: 'docs/guide/autopilot.md "It keeps the batch\'s merge driver running"',
    window: '2d', evidence: { kind: 'file', path: '<state>/merge-driver.log' },
    when: { ...SUPERVISED, perm: 'autopilot-merge', last: [['<state>/supervisor.json', 'driver.pid', '!null']] } },
  // The row above is owed only while a driver is recorded running, so it misses one that died or was
  // stopped for an archive: this one reads each batch. Only PRs the repo's driver is meant to merge count
  // (driverOwed), and the window leaves the tick that restarts a driver time to do so.
  { id: 'merge-driver-live', what: 'a batch with ticket PRs still to merge has a live merge driver', source: 'docs/guide/autopilot.md "A batch with ticket PRs still to merge always has a live merge driver: a tick starts the repo\'s driver whenever none runs"',
    window: '15m', evidence: { kind: 'live', check: 'unownedBatches', words: 'a live merge driver for each batch with ticket PRs still to merge' }, when: SUPERVISED },
  // One push names a key machine-wide (supervisor.mjs sentElsewhere), so its sent line is in whichever repo's log sent it first.
  { id: 'notification', what: 'a desktop notification goes out for each new set of items that need you', source: 'docs/guide/autopilot.md "sends one desktop notification for each new set of items"',
    window: '1d', evidence: { kind: 'log', path: MACHINE_LOGS, pattern: '^notification: sent' }, when: SUPERVISED, ticket: 'DS-1462' },
  { id: 'health-check', what: 'each pass runs the health check and says what holds spawns', source: 'skills/desk-autopilot/SKILL.md "a pass\'s `health:`, `usage:` or `maintenance:` line that holds spawns"',
    window: '1h', evidence: { kind: 'log', path: SUPERVISOR_LOG, pattern: '^health: ' }, when: PASSING },
  { id: 'free-slot', what: 'each pass fills a free slot from the candidates', source: 'docs/guide/shipping-changes.md "filling free slots"',
    window: '1h', evidence: { kind: 'log', path: SUPERVISOR_LOG, pattern: '^free slot: ' },
    trigger: { kind: 'log', path: '<state>/passes.jsonl', pattern: '"free_slot":true', repeats: true },
    when: { rows: [RUN_BY_SUPERVISOR, ['slot-candidates', 'on']], last: [NOT_IDLE] } },
  { id: 'findings-filing', what: 'desk files its own findings, at most once a day', source: 'docs/guide/shipping-changes.md "filing its own findings"',
    // A run is due only while a finding waits (findings-log.mjs due), so it is owed from the first finding
    // since the last run; an admit retry also writes the runs log, so only a run's own line is evidence.
    window: '2d', evidence: { kind: 'log', path: FINDINGS_RUNS, pattern: '"kind":"run"', words: 'a filing run recorded in findings-runs.jsonl' },
    trigger: { kind: 'log', path: FINDINGS_LOGS, pattern: '^\\{"id":"', repeats: true, words: 'a finding recorded in findings.jsonl' }, when: { perm: 'desk-file-findings' } },
  { id: 'checkin-digest', what: 'the check-in digest is built at each check-in time', source: 'skills/desk-autopilot/references/check-in-digest.md "Questions and taken calls reach the person at the config §3b"',
    window: '1d', evidence: { kind: 'file', path: '<autopilot>/digest/*.md' } },
  { id: 'release-check', what: 'each tick compares main with the installed release', source: 'docs/guide/development.md "The auto-release installs only a commit the macOS"',
    window: '1h', evidence: { kind: 'file', path: '<autopilot>/maintenance/release.json' }, when: SUPERVISED },
  { id: 'auto-release', what: 'the auto-release installs each commit the macOS lane has passed', source: 'docs/guide/development.md "The auto-release installs only a commit the macOS"',
    window: '2d', evidence: { kind: 'file', path: '<desk>/installed.json' }, ticket: 'DS-1429' },
  { id: 'release-watch', what: 'the release watch judges each release the auto-release installs', source: 'docs/guide/autopilot.md "stands behind each release the auto-release installs"',
    window: '2d', evidence: { kind: 'file', path: '<autopilot>/maintenance/release-watch.json' }, ticket: 'DS-1429' },
  { id: 'maintenance-window', what: 'the maintenance window opens each week and updates desk', source: 'skills/desk-autopilot/references/check-in-digest.md "first pass at or after it opens the window"',
    window: '8d', evidence: { kind: 'log', path: '<autopilot>/maintenance/maintenance.log', pattern: 'window .*(opened|missed)' }, when: { rows: [['maintenance-window', '!none']] } },
  { id: 'graduation', what: 'a new setting on for 7 days on an early computer graduates', source: 'docs/guide/shipping-changes.md "**Proven settings graduate.**"',
    window: '8d', evidence: { kind: 'file', path: '<desk>/behaviour-on.json' }, when: { machine: ['release-channel', 'early'] }, ticket: 'DS-1463' },
  { id: 'models-routes', what: 'on a computer with Models data, the subscriptions\' model lists are read and the routes built once a day', source: 'docs/guide/configuration.md "supervisor asks each tool for its own model list"',
    window: '2d', evidence: { kind: 'file', path: '<desk>/models-routes-daily.json' }, trigger: { kind: 'file', path: '<autopilot>/usage/models/v1/*/current.json' }, when: SUPERVISED, ticket: 'DS-1979' },
  { id: 'models-arena', what: 'on a computer with Models data, Arena\'s coding scores are read once a day', source: 'docs/guide/configuration.md "The daily run then reads Arena\'s coding scores from its public dataset"',
    window: '2d', evidence: { kind: 'live', check: 'arenaGaps', words: 'a read of them once a day' }, when: SUPERVISED, ticket: 'DS-2042' },
  { id: 'models-archive', what: 'on a computer with Models data, Common Crawl\'s archive is looked in for coding scores once a week', source: 'docs/guide/configuration.md "Once a week the supervisor looks for coding scores in Common Crawl\'s public archive"',
    window: '8d', evidence: { kind: 'live', check: 'archiveGaps', words: 'a look in it once a week' }, when: SUPERVISED, ticket: 'DS-1982' },
  // The hook runs only at an interactive session's start (a worker's has no hooks), and touches its stamp
  // there once the stamp is a day old: a weekend with no session leaves it ~3d old with nothing broken.
  // 5d allows a four-day break and still catches an unregistered hook within the working week.
  { id: 'update-check', what: 'the first session each day says when desk-skills has new commits', source: 'docs/guide/install.md "**`desk-update-check.sh`** (at session start"',
    window: '5d', evidence: { kind: 'file', path: '<desk>/update-check.last' } },
  { id: 'vmmem-reclaim', what: 'the WSL page-cache reclaim runs when vmmem is 3 GiB over RSS, at most every 5 minutes', source: 'skills/desk-autopilot/references/concurrency-and-memory.md "whenever vmmem is 3 GiB or more over RSS"',
    window: '1d', evidence: { kind: 'file', path: '<autopilot>/vmmem-reclaim.jsonl' }, when: { wsl: true, machine: ['vmmem-reclaim', 'on'] }, ticket: 'DS-1432' },
  { id: 'macos-lane', what: 'every 6 hours main\'s head runs every suite on macOS', source: 'docs/guide/development.md "Every 6 hours main\'s head runs every suite on"',
    window: '12h', evidence: { kind: 'workflow', workflow: 'nightly-macos.yml', repo: '<home-repo>', conclusion: 'success' }, ticket: 'DS-1429' },
  { id: 'ci-main-red', what: 'a red or stale main keeps a ci-main-red issue open, checked daily', source: 'docs/guide/development.md "an issue labelled `ci-main-red` stays open"',
    window: '2d', evidence: { kind: 'workflow', workflow: 'ci-main-red.yml', repo: '<home-repo>' } },
  { id: 'aws-fallback-watch', what: 'the AWS fallback watchdog runs every 10 minutes', source: 'docs/guide/skills.md "the watchdog sets that repo\'s `DESK_AWS_FALLBACK` variable to `on`, opens an issue"',
    window: '1h', evidence: { kind: 'workflow', workflow: 'aws-fallback-watch.yml', repo: 'Sophos-Education/studia-ops' } },
  { id: 'ci-overflow', what: 'CI overflow sends queued jobs to AWS, checked every 10 minutes', source: 'docs/guide/skills.md "`.github/workflows/ci-overflow.yml` sends its"',
    window: '1h', evidence: { kind: 'workflow', workflow: 'ci-overflow.yml', repo: '<home-repo>' } },
  { id: 'desk-q-audit', what: 'each pass audits what desk-q shows against the queue', source: 'docs/guide/shipping-changes.md "auditing desk-q every"',
    window: '1h', evidence: { kind: 'log', path: SUPERVISOR_LOG, pattern: '^desk-q audit: (?!did not run)' }, when: PASSING },
  { id: 'ledger-compare', what: 'each pass compares queue.json with the queue rebuilt from the ledger', source: 'docs/guide/autopilot.md "Each pass then compares queue.json with the queue rebuilt from the log"',
    window: '1h', evidence: { kind: 'log', path: '<state>/passes.jsonl', pattern: '"ledger_diffs":\\d' }, when: { ...PASSING, lever: 'ledger' } },
  { id: 'batch-archive', what: 'a tick archives a named batch that is finished', source: 'docs/guide/autopilot.md "with no ticket running and no ticket PR open, is archived under"',
    window: '1d', evidence: { kind: 'log', path: SUPERVISOR_LOG, pattern: '^== \\S+Z batch \\S+ archived: ' },
    trigger: { kind: 'file', path: '<state>/batches/*/archive-ready.json' }, when: SUPERVISED },
  { id: 'supervisor-code', what: 'each tick keeps code in supervisor.json, saying what runs on older code', source: 'docs/guide/autopilot.md "keeps `code` in `<state>/supervisor.json`"',
    window: '15m', evidence: { kind: 'log', path: '<state>/supervisor.json', pattern: '"code":' }, when: SUPERVISED },
  // The view a map was drawn from, which only a good build writes: a failed one redraws the page alone. Unchanged
  // inputs are built again after 10 minutes, so a quiet machine leaves it too.
  { id: 'unblock-map', what: 'each tick rebuilds the unblock maps when something has changed, and at least every 10 minutes', source: 'docs/guide/desk-q.md "tick rebuilds the maps when something has changed"',
    window: '1h', evidence: { kind: 'file', path: '<autopilot>/unblock/pages/*.json', words: 'a newly built unblock map' }, when: SUPERVISED },
  // Called for by a sync that is due and waits on something the pass clears itself (pass/batch-base.mjs), until a later
  // line hands it on: a conflict is its fix try's or the person's, one deferred to its interval is not due, and the base
  // gate syncs the base itself. The line that only says how far a waiting base lags leaves it waiting.
  { id: 'base-sync', what: 'a pass merges the default branch into a batch base that is behind and pushes it', source: 'skills/desk-autopilot/SKILL.md "merges §0 Default branch into a batch base that is behind and pushes it"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^base sync: (merged \\d+ commit|\\S+ already has everything|.* recreated at )' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^base sync: (held until|waits for the preview-build slot) ', repeats: true, words: 'a pass logged a batch base\'s sync as due and waiting',
      settled: '^\\s*base sync: (?!held until |waits for the preview-build slot |.* and not synced this pass)', settledWords: 'the sync ran, went to a fix try, the base gate or the person, or was put off, or no pass has said it waits within the window' }, when: { ...SUPERVISED, perm: 'batch-base-push' } },
  { id: 'run-requeue', what: 'the first pass after a worker\'s workflow run finishes requeues it', source: 'skills/desk-autopilot/SKILL.md "the first pass after the run finishes requeues it"',
    window: '2h', evidence: { kind: 'log', path: BATCH_LOGS, pattern: 'Actions run \\d+ completed.*: requeued' },
    // A park on a lane only a session takes stays with the person, its run finished or not (pass/parks.mjs settleClear).
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: 'Actions run \\d+ completed(?![^|]*: left parked for a person)' }, when: { ...SUPERVISED, perm: 'worker-workflow-dispatch' } },
  { id: 'pr-images', what: 'the pass uploads the screenshots a worker captured into its PR', source: 'skills/desk-autopilot/SKILL.md "| `pr-images` | `pass.mjs` uploads automatically"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: IMAGES_PLACED },
    trigger: { kind: 'file', path: '<state>/images/*/*', uploaded: true }, when: { ...SUPERVISED, perm: 'pr-images' } },
  { id: 'pr-ready', what: 'the pass undrafts a PR once the checks in Stage 7 hold', source: 'skills/desk-autopilot/SKILL.md "`pass.mjs` undrafts once the checks in Stage 7 hold"',
    window: '3d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^undrafted: PR #' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^undraft: PR #(?<pr>\\d+) .*stays draft for now: checks still running', draft: true }, when: { ...SUPERVISED, perm: 'pr-ready' } },
  { id: 'merge-on-green', what: 'the merge driver merges an undrafted PR once it is green', source: 'skills/desk-autopilot/SKILL.md "the merge driver merges on green, pinned to the head"',
    window: '2d', evidence: { kind: 'log', path: '<state>/merge-driver.log', pattern: '#\\d+ \\S+ merged at (?<at>\\S+Z)' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^undrafted: PR #(?<pr>\\d+)', green: true }, when: { ...SUPERVISED, perm: 'autopilot-merge' } },
  { id: 'handoff-file', what: 'the handoff hook writes .handoffs/<date>.md once a session\'s context passes its threshold', source: 'docs/guide/install.md "write `.handoffs/<date>.md` once its context passes"',
    window: '14d', evidence: { kind: 'file', path: HANDOFFS, written: true, words: 'handoff file written' },
    trigger: { kind: 'file', path: '<desk>/handoff/*.json', crossed: true, words: 'a session here passed its handoff threshold' } },
  // supervisor.mjs install --reload rewrites the agent's unit or plist, after the record step wrote installed.json.
  { id: 'install-reload', what: 'an install rewrites and reloads each loaded supervisor agent on the current node', source: 'docs/guide/autopilot.md "reloads each loaded supervisor agent with the current node"',
    window: '1h', evidence: { kind: 'file', path: ['<home>/.config/systemd/user/com.desk-skills.supervisor.*.service', '<home>/Library/LaunchAgents/com.desk-skills.supervisor.*.plist'] },
    trigger: INSTALLED, when: SUPERVISED },
  // A driver install.sh left mid-loop, or one an install could not restart, is the tick's to move.
  { id: 'driver-old-code', what: 'a merge driver still on old code after an install is restarted on the new code once it waits between loops', source: 'docs/guide/autopilot.md "restarts a handed-over batch\'s driver on old code"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^merge driver for .+: restarted on the new code' },
    trigger: INSTALLED, when: { ...SUPERVISED, last: [['<state>/supervisor.json', 'code.driver.old_code', 'true']] } },
  // merge-driver.log lines carry only a time of day, so both read as the log's last write: this catches
  // a driver that met red PRs and never weighed a rerun, the way rerun.sh logs each weighing.
  { id: 'ci-rerun', what: 'the merge driver reruns a red PR\'s completed runs', source: 'skills/desk-autopilot/SKILL.md "the merge driver reruns completed red runs"',
    window: '1d', evidence: { kind: 'log', path: '<state>/merge-driver.log',
      pattern: '#\\d+ (red \\+ completed -> rerun|red, cooling down|red, but \\d+ check\\(s\\) still running|".+" still red after \\d+ reruns|red with nothing a rerun could fix|rerun of .* refused|red at \\S+ on .*(no rerun|rerun as usual)|at \\S+ (waits on an approval|reran its state check))' },
    trigger: { kind: 'log', path: '<state>/merge-driver.log', pattern: '#\\d+ red at \\S+: ' },
    when: { ...SUPERVISED, perm: 'ci-rerun', last: [['<state>/supervisor.json', 'driver.pid', '!null']] } },
  { id: 'epic-close-out', what: 'once an epic\'s last child merges, the epic\'s own criteria are checked', source: 'docs/guide/autopilot.md "When the last child merges, the epic\'s own criteria are checked"',
    window: '1h', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^close-out: ' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^BASE GATE: passed on .*, the last\\)' }, when: SUPERVISED },
  { id: 'handoff-spawn', what: 'after a worker hands off, the next pass starts a fresh worker at the same stage', source: 'docs/guide/install.md "starts a fresh worker at the same stage"',
    window: '2h', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^spawned: (.* )?\\S+ (fresh session from Stage \\S+ \\(handed off|in a cloud session on )' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '(?:^advanced: | \\| )(?<key>\\S+) handed off [^|]*: queued for a fresh session from Stage',
      // pass/stuck-prs.mjs adoptOwnPr: a ticket recorded done on its own PR is the PR's fix tries' or the merge's, not a session's.
      settled: '^PR status: (?<key>\\S+)\'s own PR #\\d+ is [^|]*: recorded it done on #\\d+', settledWords: 'the pass recorded its ticket done on its own PR, for the PR\'s fix tries or the merge to take' },
    when: SUPERVISED, spawns: true },
  // Told: the hook asked the session to re-arm its lost loop. Then the re-arm, or the session's why it could not.
  { id: 'loop-rearm', what: 'a session told its /loop is lost re-arms it, and the re-arm is logged for needs-you', source: 'docs/guide/install.md "it tells the session\'s next turn to re-arm the loop"',
    window: '2h', evidence: { kind: 'log', path: LOOP_TICKS, pattern: '"rearmed_at":"(?<at>[^"]+)"|"why":"' },
    trigger: { kind: 'log', path: LOOP_TICKS, pattern: '"told_at":"(?<at>[^"]+)"' } },
  // The record job fails the run when it cannot record, so a green main push run is one whose job recorded.
  { id: 'ci-record', what: 'each push to main runs the record job, which opens or comments the ci-slow and ci-flaky issues', source: 'docs/guide/development.md "its `record` job opens or comments one issue labelled `ci-slow`"',
    window: '2d', evidence: { kind: 'workflow', workflow: 'tests.yml', repo: '<home-repo>', branch: 'main', event: 'push', conclusion: 'success' } },
  // Called for by the pass that starts a check, not by an install: one of a release already judged is owed none.
  { id: 'release-watch-check', what: 'the release watch\'s check a pass starts runs in the background, at most once an hour', source: 'docs/guide/autopilot.md "The check runs at most once an hour, in the background, so no pass waits for it"',
    window: '1h', evidence: { kind: 'log', path: RELEASE_CHECK_LOG, pattern: '^== \\S+Z release check$', words: 'check\'s first line in release-check.log' },
    trigger: { kind: 'log', path: MACHINE_LOGS, pattern: '^release watch: checking the releases .* in the background \\(.*\\), started (?<at>\\S+Z)', repeats: true, words: 'a pass started the check' } },
  { id: 'release-trip', what: 'a release watch trip pins the previous release, opens a revert PR and raises a needs-you item', source: 'docs/guide/autopilot.md "A trip pins the previous release"',
    window: '1h', evidence: { kind: 'log', path: RELEASE_CHECK_LOG, pattern: '^release watch: raised a needs-you item: ' },
    trigger: { kind: 'log', path: RELEASE_CHECK_LOG, pattern: '^release watch: desk \\S+ -> \\S+ tripped' } },
  // Started: the build's line names its pid. Then the checks' re-run. A failed build settles only its own PR's
  // call (`settled`), never evidence, so it cannot hide another PR's build that stopped.
  { id: 'check-build', what: 'a PR red only on §4 Check builds checks gets the command run once at its head, then the checks re-run', source: 'skills/desk-autopilot/SKILL.md "red only on these gets the command run once at its head, then the checks re-run"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '(stays draft|is out of draft): .*\\(run\\(s\\) \\d|its check build `[^`]*` could not start' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: 'PR #(?<pr>\\d+) \\(\\S+\\) (stays draft|is out of draft): (.* red at (?<head>[0-9a-f]{7,40}),)?.*\\(started from the pass\'s clean checkout .*; pid \\d+\\)',
      // A build that failed or stopped, or whose re-run was refused, as a draft's step, a ready PR's stuck line
      // (fix-tries.mjs builtStuck, which words a refused re-run only as its command), the line beside a stuck
      // reason that does not name it (`failedBuild`), or a sync try, requeued or not, says it. The text before
      // it may quote another check's error, whatever that holds, but never another PR.
      settled: 'PR #(?<pr>\\d+)(( stays draft| \\(\\S+\\) is out of draft)?:| —| (draft|ready PR) behind) ((?! PR #\\d).)*?(its check build (`[^`]*` (exited -?\\d|stopped before it finished)|failed|(`[^`]*` )?ran at \\S+ but the re-run of )|with its check build failing | · re-run "[^|]*" on #\\d)',
      settledWords: 'each build it was called for failed, stopped or had its checks\' re-run refused, or its PR merged, closed or moved to another head' },
    when: { ...SUPERVISED, rows: [RUN_BY_SUPERVISOR, ['check-builds', '!none']] } },
  { id: 'live-read', what: 'a park naming only §4 Live reads gets them run once per head, the output saved as fixtures and the ticket requeued', source: 'skills/desk-autopilot/SKILL.md "a park naming only these gets them run once per head"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: 'live read .*( ran from the pass\'s clean checkout .*: requeued|did not run|exited -?\\d|stopped before it finished|printed \\d+ bytes|has no record|is no longer in config)' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: 'live read .* started from the pass\'s clean checkout' },
    when: { ...SUPERVISED, rows: [RUN_BY_SUPERVISOR, ['live-reads', '!none']] } },
  // The pass sees changes requested on a green ready PR; the driver holds it (disarming any auto-merge
  // first) or resolves the desk-review threads a clean verdict settles. merge-driver.log lines carry no date.
  { id: 'merge-feedback-first', what: 'the merge driver holds a PR with review feedback, disarming its auto-merge, and resolves the desk-review threads a clean verdict settles', source: 'skills/desk-autopilot/SKILL.md "| `merge-feedback-first` | the driver skips a PR with `CHANGES_REQUESTED`"',
    window: '1h', evidence: { kind: 'log', path: '<state>/merge-driver.log', pattern: '#\\d+ (has outstanding review feedback|resolved desk-review thread|could not resolve desk-review thread)' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: ': CHANGES REQUESTED — PR #\\d+ is out of draft and green' },
    when: { ...SUPERVISED, perm: 'merge-feedback-first', last: [['<state>/supervisor.json', 'driver.pid', '!null']] } },
  // "recorded" goes out unindented; "not recorded" is a wait, printed indented under "waiting, ...".
  { id: 'baseline-checks', what: 'a batch with a base records the base\'s Typecheck and Lint errors before it spawns', source: 'skills/desk-autopilot/SKILL.md "a batch with a base records the base\'s Typecheck and Lint errors before it spawns"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^\\s*baseline: (recorded|not recorded) ' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^base sync: (merged \\d+ commit|.* recreated at )' },
    when: { ...SUPERVISED, rows: [RUN_BY_SUPERVISOR, ['baseline-checks', 'on']], perm: 'batch-base-push' } },
  { id: 'worker-resume', what: 'a worker a reboot or crash killed is resumed in its own session', source: 'skills/desk-autopilot/SKILL.md "how often a worker a reboot or crash killed is resumed in its own session"',
    window: '1d', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^spawned: .*\\S+ resumed (after it was killed|after its stop for a planned reboot)' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '(?<key>\\S+) (killed before it finished \\(.*?\\): queued to resume|stopped for a planned reboot .*?: queued to resume)' },
    when: { ...SUPERVISED, rows: [RUN_BY_SUPERVISOR, ['resume-killed', '!0']] }, spawns: true },
  { id: 'capture-try', what: 'a _drag_ cell left in a PR body goes to a capture worker, once per PR', source: 'skills/desk-autopilot/SKILL.md "to a capture worker on the PR\'s branch (`captureTry`, once per PR"',
    window: '2h', evidence: { kind: 'log', path: BATCH_LOGS, pattern: '^spawned: .*\\(capture try on PR #\\d+[),]|(^spawned: | \\| )\\S+: capture try on PR #\\d+ sent to its cloud session ' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: 'capture try: (?<key>\\S+) (requeued|sent) for PR #(?<pr>\\d+) — ' }, when: SUPERVISED, spawns: true },
  // The crash line that promises a retry is not itself the retry: a later upload line for a PR is.
  { id: 'upload-retry', what: 'a crashed image upload is retried once by a later pass', source: 'skills/desk-autopilot/SKILL.md "a later pass retries it once from the same directory"',
    window: '2h', evidence: { kind: 'log', path: BATCH_LOGS, pattern: `${IMAGES_PLACED}|image upload to PR #\\d+ (placed no image|crashed (?![^|]*the next pass tries it again))` },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: 'image upload to PR #\\d+ crashed [^|]*the next pass tries it again' },
    when: { ...SUPERVISED, perm: 'pr-images' } },
  // Logged first, then queue.json: a log newer than every queue is one a pass has not yet rebuilt from.
  { id: 'ledger-restore', what: 'a pass that finds queue.json missing, unreadable or behind the log rebuilds it from the log', source: 'docs/guide/autopilot.md "queue.json missing, unreadable or behind the log rebuilds it from the log"',
    window: '1h', evidence: { kind: 'file', path: ['<queue>/queue.json', '<queue>/batches/*/queue.json'] },
    trigger: { kind: 'file', path: '<queue>/ledger/events.jsonl' }, when: { ...PASSING, lever: 'ledger-record' } },
  // The driver moves a ticket it merged (close_merged), or leaves it with why, or holds the move for the
  // pass (hold_done), which then makes it (pass/tracker-done.mjs). A failure to move is not the flow:
  // the driver's lines are anchored at the start log() writes, so "NOT merged: … is already claimed" and
  // hold_done's "not moved to X (…), and the hold could not be recorded" are not read as one.
  { id: 'tracker-done', what: 'a ticket whose last open PR merged is moved to §4 Done state, by the merge driver or else by the pass', source: 'skills/desk-autopilot/SKILL.md "merge driver moves a ticket whose last open PR it merged, the pass the rest"',
    window: '1d', evidence: { kind: 'log', path: ['<state>/merge-driver.log', ...BATCH_LOGS],
      pattern: '^(\\S+ )?#\\d+ \\S+ (moved to .+ \\(read back; §3 jira-close-own-merged\\)|already [^:(]+$|left as it is: |not moved to [^(]*: [^(]*, so it is Done once )|PR #\\d+ merged( → tracker: moved it from |, already |, left in |, its Done move left to the Done when step)' },
    trigger: { kind: 'log', path: '<state>/merge-driver.log', pattern: '#\\d+ \\S+ merged at (?<at>\\S+Z)' },
    when: { ...SUPERVISED, rows: [RUN_BY_SUPERVISOR, ['tracker', 'jira']], perm: 'jira-close-own-merged' } },
  // A live driver releases a held ticket on its next loop (release_chain); with none, the pass does.
  { id: 'blocker-release', what: 'a ticket held behind its blocker is let go once the blocker\'s PR merges', source: 'docs/guide/autopilot.md "a blocked ticket waits until its blocker\'s PR merges"',
    window: '1h', evidence: { kind: 'log', path: ['<state>/merge-driver.log', ...BATCH_LOGS], pattern: 'merged:.* -> RELEASED |^released: \\S+, every blocker merged' },
    trigger: { kind: 'log', path: BATCH_LOGS, pattern: '^release due: \\S+ \\(every blocker merged' }, when: SUPERVISED },
  // Sent: the pass's line naming the try, its label carrying any escalation (fix-tries.mjs tryLabel). Then
  // its spawn, locally or in a new cloud session, or its send to the ticket's live session (sendCloudFix).
  { id: 'fix-try', what: 'the pass sends a red PR back to a fix worker', source: 'skills/desk-autopilot/SKILL.md "checks the pass never sends back to a fix worker"',
    window: '2h', evidence: { kind: 'log', path: BATCH_LOGS, words: 'fix worker spawned for it, or sent to its cloud session, in the pass log',
      pattern: `^spawned: .*\\(${FIX_TRY_LABEL} on PR #\\d+[),]|(^spawned: | \\| )\\S+: ${FIX_TRY_LABEL} on PR #\\d+ sent to its cloud session ` },
    trigger: { kind: 'log', path: BATCH_LOGS, words: 'the pass requeued or sent a fix try for a red PR',
      pattern: 'fix try \\d+ of \\d+( \\([^)]*\\))?: (?<key>\\S+) (requeued|sent) for PR #(?<pr>\\d+) — ',
      // pass.mjs fixTryStale: a queued try whose PR merged, closed or moved past its head ends with no worker.
      settled: `its ${FIX_TRY_LABEL} on PR #(?<pr>\\d+) was not (spawned|spawned again|resumed), [^|]*: the try is finished(?![^|]*\\(dry run)` }, when: SUPERVISED, spawns: true },
]);

// '15m', '6h', '2d' as milliseconds; null for anything else.
export function parseSpan(s) {
  const m = /^(\d+)([mhd])$/.exec(String(s ?? '').trim());
  return m ? Number(m[1]) * { m: MIN, h: HOUR, d: DAY }[m[2]] : null;
}

// A milliseconds span in the largest whole unit that reads it: 90s -> 1m, 26h -> 1d.
export function spanWords(ms) {
  if (ms == null) return '-';
  if (ms < HOUR) return `${Math.max(0, Math.round(ms / MIN))}m`;
  if (ms < 2 * DAY) return `${Math.round(ms / HOUR)}h`;
  return `${Math.round(ms / DAY)}d`;
}

// A source citation's doc and quoted phrase -> { doc, phrase }, or null when it is not `<doc> "<phrase>"`.
export function sourceParts(source) {
  const m = /^(\S+\.md) "([^"]+)"$/.exec(String(source ?? ''));
  return m ? { doc: m[1], phrase: m[2] } : null;
}

// Why a row is malformed, one string each; [] for a good one. The registry's own check.
export function rowErrors(f) {
  const out = [], ev = f?.evidence ?? {};
  if (!/^[a-z0-9-]+$/.test(f?.id ?? '')) out.push(`id "${f?.id}" is not kebab-case`);
  for (const k of ['what', 'source']) if (!f?.[k]) out.push(`${f?.id}: no ${k}`);
  if (f?.source && !sourceParts(f.source)) out.push(`${f?.id}: source "${f.source}" is not <doc>.md "<quoted phrase>"`);
  if (parseSpan(f?.window) == null) out.push(`${f?.id}: window "${f?.window}" is not <n>m|h|d`);
  if (!KINDS.includes(ev.kind)) out.push(`${f?.id}: evidence kind "${ev.kind}" is not one of ${KINDS.join(', ')}`);
  const pathErrors = (e, what) => {
    const paths = [e.path].flat();
    if (['file', 'log'].includes(e.kind) && (!paths.length || paths.some((p) => typeof p !== 'string' || !p))) out.push(`${f?.id}: ${what} has no path`);
    if (e.kind === 'log') { try { new RegExp(e.pattern); } catch { out.push(`${f?.id}: ${what} pattern does not compile`); } if (!e.pattern) out.push(`${f?.id}: ${what} has no pattern`); }
  };
  pathErrors(ev, `${ev.kind} evidence`);
  if (f?.trigger != null) {
    if (!TRIGGER_KINDS.includes(f.trigger.kind)) out.push(`${f?.id}: trigger kind "${f.trigger.kind}" is not one of ${TRIGGER_KINDS.join(', ')}`);
    else pathErrors(f.trigger, 'trigger');
    if (f.trigger.repeats && f.trigger.kind !== 'log') out.push(`${f?.id}: only a log trigger repeats`);
    if (f.trigger.uploaded && f.trigger.kind !== 'file') out.push(`${f?.id}: only a file trigger is uploaded`);
    if (f.trigger.crossed && f.trigger.kind !== 'file') out.push(`${f?.id}: only a file trigger is crossed`);
    if (f.trigger.green && !perPr(f.trigger)) out.push(`${f?.id}: only a log trigger naming its PR waits for it to be green`);
    if (f.trigger.draft && !perPr(f.trigger)) out.push(`${f?.id}: only a log trigger naming its PR waits on its draft`);
    if (f.trigger.settled != null) {
      const by = perPr(f.trigger) ? '(?<pr>' : f.spawns ? '(?<key>' : null;
      if (by ? !String(f.trigger.settled).includes(by) : !f.trigger.repeats) out.push(`${f?.id}: only a log trigger that repeats, or one naming its PR, or a spawn's naming its ticket, is settled, the last two by a pattern naming the same`);
      else try { new RegExp(f.trigger.settled); } catch { out.push(`${f?.id}: trigger settled pattern does not compile`); }
    }
  }
  if (f?.spawns && !(f.trigger?.kind === 'log' && String(f.trigger.pattern).includes('(?<key>'))) out.push(`${f?.id}: a flow that spawns needs a log trigger naming each call's ticket, (?<key>...)`);
  if (f?.when?.lever != null && !/^[a-z0-9-]+$/.test(f.when.lever)) out.push(`${f?.id}: when lever "${f.when.lever}" is not a lever name`);
  if (ev.kind === 'workflow' && !ev.workflow) out.push(`${f?.id}: workflow evidence has no workflow file`);
  if (ev.kind === 'live' && (!ev.check || !ev.words)) out.push(`${f?.id}: live evidence needs a check and its words`);
  if (ev.kind === 'live' && f?.trigger != null) out.push(`${f?.id}: live evidence takes no trigger`);
  if (f?.ticket != null && !/^[A-Z][A-Z0-9]*-\d+$/.test(f.ticket)) out.push(`${f?.id}: ticket "${f.ticket}" is not a key`);
  for (const k of Object.keys(f?.when ?? {})) if (!WHEN_KEYS.includes(k)) out.push(`${f?.id}: when "${k}" is not one of ${WHEN_KEYS.join(', ')}`);
  for (const l of f?.when?.last ?? []) if (!Array.isArray(l) || l.length !== 3 || !l[0] || !l[1]) out.push(`${f?.id}: when last ${JSON.stringify(l)} is not [path, field, value]`);
  return out;
}

// A path template with its placeholders filled from `ctx.dirs` ({ state, desk, autopilot, checkout, worktrees, home, queue }).
// A placeholder with no folder known (no checkout) leaves the path naming nothing.
function expand(path, dirs) {
  if (Array.isArray(path)) return path.map((p) => expand(p, dirs));
  const fill = (s, key) => s.replace(`<${key}>`, dirs[key] ?? '\0');
  return ['state', 'desk', 'autopilot', 'checkout', 'worktrees', 'home', 'queue'].reduce(fill, path);
}

// The files a path names: itself, or with a `*` in any of its parts, each match of that part in its
// folder. A list of paths names the files of each.
function filesOf(path) {
  if (Array.isArray(path)) return path.flatMap(filesOf);
  if (path.includes('\0')) return [];
  if (!path.includes('*')) return existsSync(path) ? [path] : [];
  const parts = path.split('/');
  const at = parts.findIndex((p) => p.includes('*'));
  const dir = parts.slice(0, at).join('/') || '/', rest = parts.slice(at + 1).join('/');
  const re = new RegExp(`^${parts[at].split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  let names;
  try { names = readdirSync(dir).filter((n) => re.test(n) && !(n.startsWith('.') && !parts[at].startsWith('.'))); } catch { return []; }
  return names.flatMap((n) => (rest ? filesOf(join(dir, n, rest)) : [join(dir, n)]));
}

const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return null; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const newest = (xs) => xs.filter((x) => x != null).reduce((a, b) => (a == null || b > a ? b : a), null);

// How much of a log is read, from its end: all of it and the copy rotation last moved aside
// (`<log>.1`). A supervisor log rotates at 10MB, so a daily flow's line can sit megabytes from its
// end, or in the rotated copy. The bound is for a log that never rotates.
const LOG_READ_BYTES = 32 * 1024 * 1024;

// A line's own time: a JSON line's at/ts/time field, else a timestamp the line starts with (after
// `== ` or `[`); null with neither. A time quoted later in a line (`since <time>`) is not the line's.
export function lineTime(line) {
  // Only an object carries a field: anything else is not parsed, so a long log reads fast.
  if (/^\s*\{/.test(line)) {
    try {
      const o = JSON.parse(line);
      for (const k of ['at', 'ts', 'time', 'started', 'startedAt']) {
        const t = o?.[k] == null ? NaN : (typeof o[k] === 'number' ? o[k] : Date.parse(o[k]));
        if (Number.isFinite(t)) return t;
      }
    } catch { /* not JSON */ }
  }
  const m = /^(?:== |\[)?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)/.exec(line);
  const t = m ? Date.parse(m[1].replace(' ', 'T')) : NaN;
  return Number.isFinite(t) ? t : null;
}

// Log `p` as its lines, oldest first, the rotated copy's before its own, each { l, own, at }: own its
// lineTime, at that or the nearest timed line's above it (a supervisor report's header); null when
// unread. Read once per check: `ctx.logs` keeps each file's.
function logLines(p, ctx) {
  if (ctx.logs?.has(p)) return ctx.logs.get(p);
  let lines = null;
  try {
    const size = statSync(p).size;
    let text = tailText(p, LOG_READ_BYTES, size);
    const rest = LOG_READ_BYTES - Math.min(size, LOG_READ_BYTES);
    if (rest > 0) try { text = tailText(`${p}.1`, rest) + text; } catch { /* never rotated */ }
    let above = null;
    lines = text.split('\n').map((l) => { const own = lineTime(l); above = own ?? above; return { l, own, at: above }; });
  } catch { /* unread */ }
  ctx.logs?.set(p, lines);
  return lines;
}

// Each match of a log evidence's pattern (or of each of `patterns`, in one walk), in log order, as
// { p, m, at, k }: k is the index of the pattern matched, at the time the match's group `at` captured,
// else the line's own (lineTime), else the nearest timed line's above it, else its file's mtime.
function* logMatches(ev, ctx, patterns = [ev.pattern]) {
  const res = patterns.map((s) => new RegExp(s, 'g'));
  for (const p of filesOf(expand(ev.path, ctx.dirs))) {
    for (const { l, at } of logLines(p, ctx) ?? []) {
      for (const [k, re] of res.entries()) {
        for (const m of l.matchAll(re)) {
          const said = m.groups?.at ? Date.parse(m.groups.at) : NaN;
          yield { p, m, at: Number.isFinite(said) ? said : at ?? mtime(p), k };
        }
      }
    }
  }
}

// The time of the last match in each file, the newest of them.
function lastMatch(ev, ctx) {
  const last = new Map();
  for (const { p, at } of logMatches(ev, ctx)) last.set(p, at);
  return newest([...last.values()]);
}

// The time of the first call trigger `t` logged after `since` (ms, null for any), null with none.
function firstCall(t, ctx, since) {
  let first = null;
  for (const { at } of logMatches(t, ctx)) if (at != null && (since == null || at > since) && (first == null || at < first)) first = at;
  return first;
}

// The first call after `since` of the run repeating trigger `t` still logs at `now`: a `settled` line ends the run
// in its own log, and so does a silence longer than `gap` ms. Null with none.
function firstUnsettled(t, ctx, since, now, gap) {
  const runs = new Map();
  for (const { p, at, k } of logMatches(t, ctx, [t.pattern, t.settled])) {
    const run = runs.get(p);
    if (k === 1) runs.delete(p);
    else if (at != null && (since == null || at > since)) runs.set(p, { first: run && at - run.last <= gap ? run.first : at, last: at });
  }
  const live = [...runs.values()].filter((r) => now - r.last <= gap).map((r) => r.first);
  return live.length ? Math.min(...live) : null;
}

// Where the read of log evidence `ev` starts: the first timed line of each file's read, the latest of
// them, null with none. Nothing before it can show whether a call was answered.
function readSince(ev, ctx) {
  if (ev.kind !== 'log') return null;
  return newest(filesOf(expand(ev.path, ctx.dirs)).map((p) => logLines(p, ctx)?.find((x) => x.own != null)?.own ?? null));
}

// Whether screenshot `p` is uploaded, or left out by a finished upload: the tags file beside its folder
// links its sha256 or records it skipped (false when unread).
function uploaded(p) {
  try {
    const tags = readTags(tagsPath(dirname(p))), h = fileSha(p);
    return linkedShas(tags).has(h) || skippedShas(tags).has(h);
  } catch { return false; }
}

// The screenshots `ev` (an `uploaded` file trigger) still finds owed.
function owedShots(ev, ctx) {
  const settled = settledShots(ctx.dirs.queue);
  return filesOf(expand(ev.path, ctx.dirs)).filter((p) => SCREENSHOT_FILE.test(p) && isFile(p) && !settled.has(basename(dirname(p))) && !uploaded(p));
}

// The first words of the file the handoff hook reserves a handoff's name with (hooks/desk-handoff.py PLACEHOLDER).
const HANDOFF_PLACEHOLDER = '<!-- desk handoff placeholder';
const isWritten = (p) => { try { return !readFileSync(p, 'utf8').startsWith(HANDOFF_PLACEHOLDER); } catch { return false; } };

// Each session of this repo the handoff hook's state files (`ev`, a `crossed` file trigger) record past its
// threshold, oldest first, as { at, file, answered }: when the hook last asked it for its handoff (a
// compaction keeps the handoff as `kept`), the file it named, and whether that was written since. One no longer there
// is answered where a /clear took it (the hook then drops the state's `pid`) or its checkout has gone,
// which leaves nothing to tell by. A worker's state names no `.handoffs` file: it hands off by a briefing.
function crossings(ev, ctx) {
  const { checkout, worktrees } = ctx.dirs;
  const real = (p) => { try { return realpathSync(p); } catch { return p; } };
  const either = (p) => (p ? [p, real(p)] : []);
  const main = either(checkout), folders = [...either(worktrees), ...main.map((p) => join(p, '.claude', 'worktrees'))];
  return filesOf(expand(ev.path, ctx.dirs)).flatMap((p) => {
    let s;
    try { s = JSON.parse(readFileSync(p, 'utf8')); } catch { return []; }
    const file = s?.handoff ?? s?.kept, at = Number(s?.handoff ? s.fired_at : s?.kept_at) * 1000;
    if (typeof file !== 'string' || !(at > 0)) return [];
    const root = dirname(dirname(file));
    if (!main.includes(root) && !folders.includes(dirname(root))) return [];
    const answered = existsSync(file) ? isWritten(file) && (!s.handoff || mtime(file) >= at - 1000) : s.pid == null || !existsSync(root);
    return [{ at, file, answered }];
  }).sort((a, b) => a.at - b.at);
}

// The most open PRs read: every one a repo holds open at once.
const OPEN_PRS = 1000;

// The newest owed screenshot, as { at, owed } (at null when none is owed), or { error }. A ticket's
// screenshots are owed while an open PR names it (prNames: its branch or title), or while a queue holds
// it live and unfinished with no PR recorded (awaitsPr), so nothing can take them until one opens. A
// ticket whose recorded PR is no longer open, or that no queue holds live, owes nothing: its PR merged
// or closed. Nor does a done one with no PR. `owed` is each owed ticket, newest first, as
// { key, pr, body, at, shots }: its PR (null with none) and that PR's body (null where unread), its
// newest owed screenshot's time and those screenshots' file names. The body comes in the one list read,
// so saying why an upload is held back (owedWhy) costs no GitHub read of its own (tests/test_gh_reads.mjs).
function liveShot(ev, ctx) {
  const byKey = new Map();
  for (const p of owedShots(ev, ctx)) byKey.set(basename(dirname(p)), [...(byKey.get(basename(dirname(p))) ?? []), p]);
  if (!byKey.size) return { at: null, owed: [] };
  if (!ctx.ghRepo) return { error: 'no <gh-repo> to read its PRs in' };
  const prs = (ctx.gh ?? ghJson)(['pr', 'list', '--repo', ctx.ghRepo, '--state', 'open', '--limit', String(OPEN_PRS), '--json', 'number,title,headRefName,body']);
  if (!Array.isArray(prs)) return { error: `GitHub did not answer for the PRs in ${ctx.ghRepo}` };
  const noPr = new Set();
  for (const { key, t, live } of queueRecords(ctx.dirs?.queue)) if (live && awaitsPr(t)) noPr.add(key);
  let at = null;
  const owed = [];
  for (const [key, shots] of byKey) {
    const pr = prs.find(prNames(key));
    if (!pr && !noPr.has(key)) continue;
    const times = shots.map(mtime).filter((x) => x != null);
    if (!times.length) continue;
    owed.push({ key, pr: pr?.number ?? null, body: typeof pr?.body === 'string' ? pr.body : null, at: Math.max(...times), shots: shots.map((p) => basename(p)) });
    at = Math.max(at ?? -Infinity, ...times);
  }
  return { at, owed: owed.sort((a, b) => b.at - a.at) };
}

// Whether queue record `t` has no PR recorded (draft_pr or result.pr) and may still open one: any state
// but done. A done ticket with none never opens one: another ticket's PR shipped its work (done_by,
// pass/parks.mjs doneByFields, which clears both fields) or it finished with nothing to merge.
// Screenshots owed to it would be an ask nothing could ever answer. The pass's sweep draws the same
// line: it keeps the screenshots of an unfinished ticket with no PR and removes a done one's
// (pass/image-sweep.mjs).
const awaitsPr = (t) => (t?.draft_pr ?? t?.result?.pr) == null && t?.state !== 'done';

const readSettledAt = (file) => settleMoved(file, readQueueAt(file));

// Every ticket record in every queue in `queueDir` (standing or a batch's), archived copies included,
// as { key, t, live }: `live` where the queue holds it live rather than in its archive.
function* queueRecords(queueDir) {
  if (!queueDir) return;
  for (const file of filesOf([join(queueDir, 'queue.json'), join(queueDir, 'batches/*/queue.json')])) {
    const q = attachArchive(readSettledAt(file), file);
    for (const [key, t] of Object.entries(everyTicket(q))) yield { key, t, live: Object.hasOwn(q?.tickets ?? {}, key) };
  }
}

// Each queued ticket's record by key, a live copy winning over an archived one.
function queuedTickets(queueDir) {
  const recs = new Map();
  for (const { key, t, live } of queueRecords(queueDir)) if (live || !recs.has(key)) recs.set(key, t);
  return recs;
}

// Why owed ticket `o` (liveShot's) is not uploaded yet, in words for its needs-you item: what its queue
// record, the machine's upload queue and its PR's body say keeps the pass from uploading it.
function owedWhy(o, ctx, recs, jobs) {
  const t = recs.get(o.key);
  if (!t) return `no queue holds ${o.key}, so no pass uploads them`;
  if (o.pr == null) {
    const state = t.state === 'running' ? 'its worker is still running' : `it is ${t.state ?? 'in its queue'}`;
    return `${state} and no PR is open for it, so there is nowhere to upload them`;
  }
  if (jobs.some((j) => j?.key === o.key && (!ctx.ghRepo || !j.repo || j.repo === ctx.ghRepo))) return 'they wait in the machine\'s upload queue';
  const c = t.upload_crash;
  if (c) return `its upload to PR #${c.pr} crashed (${c.tries ?? 1} of its tries spent), its output kept in <state>/images/${o.key}.upload.log`;
  if (t.state === 'running') return 'its worker is still running';
  if (o.body != null && !dragFiles(o.body).some((f) => o.shots.includes(f))) {
    return `PR #${o.pr}'s body has no _drag <file>_ cell naming them, so the uploader has nowhere to place them`;
  }
  return `it is ${t.state ?? 'in its queue'}, and no upload of them is recorded`;
}

// The owed tickets' calls for a broken pr-images row: { key, pr, at, why } each.
function owedCalls(owed, ctx) {
  let jobs = [];
  try { jobs = (ctx.uploads ?? (() => readUploadQueue().jobs))() ?? []; } catch { /* unread: not named as waiting */ }
  const recs = queuedTickets(ctx.dirs.queue);
  return owed.map((o) => ({ key: o.key, pr: o.pr, at: o.at, why: owedWhy(o, ctx, recs, jobs) }));
}

// The tickets whose screenshots the pass has settled: a queue in `queueDir`, standing or a batch's,
// records their images_uploaded (true, partial or none). What their folder still holds unlinked (an
// identical before/after pair, a shot no cell names) is nothing the pass will upload. A live copy wins
// over its archived one, and a live copy with none set in any queue (a ticket admitted again, its new
// round's screenshots in the same folder) leaves it owed.
function settledShots(queueDir) {
  const settled = new Set(), unsettled = new Set();
  for (const { key, t, live } of queueRecords(queueDir)) {
    if (t?.images_uploaded) settled.add(key);
    else if (live) unsettled.add(key);
  }
  for (const key of unsettled) settled.delete(key);
  return settled;
}

// The newest call per PR (`by` 'pr') or per ticket (`by` 'key') that trigger `t` logged after `since`
// (ms, null for any), newest first, as { calls: [{ pr, at, p, key, head }], ended }: `p` the log holding the
// call, `key` the ticket it names and `head` the newest call's PR head. A call its `settled` line follows for the same PR or ticket (in
// the same log, else at a later time) is left out, and `ended` counts those.
function callsBy(t, ctx, since, by) {
  const calls = new Map();
  let ended = 0;
  for (const { p, m, at, k } of logMatches(t, ctx, [t.pattern, ...(t.settled ? [t.settled] : [])])) {
    const id = m.groups?.[by], c = calls.get(id);
    if (k === 1) {
      if (c && (c.p === p || at > c.at)) { calls.delete(id); ended += 1; }
    } else if (at != null && (since == null || at > since)) calls.set(id, { p, key: m.groups?.key, head: c?.at > at ? c.head : m.groups?.head, at: Math.max(at, c?.at ?? at) });
  }
  return { calls: [...calls].map(([id, c]) => ({ [by]: id, ...c })).sort((a, b) => b.at - a.at), ended };
}

// Whether a trigger's calls name the PR each is for, so a merge or close can settle one.
const perPr = (t) => t.kind === 'log' && t.pattern.includes('(?<pr>');
// Whether they name the head each was made at too, so a PR that moved on settles one.
const perHead = (t) => perPr(t) && t.pattern.includes('(?<head>');

// The newest call after `since` whose PR is still open, at the head the call names where it names one, whose try the pass did not end unrun, and which
// `held` does not excuse (spawnRefused: a hold's words for a call it kept from starting; mergeWaits: a
// PR not green yet, or merges held; undraftWaits: a red draft), as { at, open }: `open` each such call, newest first, as { pr, at }, and an older
// call GitHub did not answer for as { pr, at, unread: true }. Where `held` excuses every open one, the
// newest of them with those words, { at, held }. With none open, { at: null, ended } (`ended` the count
// the pass ended), or { error } when GitHub did not say before an open one was found. `held` gets the
// call and GitHub's read of its PR.
function openCall(t, ctx, since, held = () => null) {
  const { calls, ended } = callsBy(t, ctx, since, 'pr');
  if (calls.length && !ctx.ghRepo) return { error: 'no <gh-repo> to read its PRs in' };
  let excused = null;
  const open = [];
  for (const c of calls) {
    const pr = (ctx.gh ?? ghJson)(['pr', 'view', c.pr, '--repo', ctx.ghRepo, '--json', t.green ? 'state,isDraft,mergeStateStatus,headRefOid,statusCheckRollup' : t.draft ? 'state,isDraft,headRefOid,statusCheckRollup' : perHead(t) ? 'state,headRefOid' : 'state']);
    const state = pr?.state;
    if (!state && open.length) { open.push({ pr: c.pr, at: c.at, unread: true }); continue; }
    if (!state) return { error: `GitHub did not answer for PR #${c.pr} in ${ctx.ghRepo}` };
    if (state !== 'OPEN' || (t.draft && pr.isDraft === false)) continue;
    if (c.head && pr.headRefOid && !sameHead(pr.headRefOid, c.head)) continue;
    const why = held(c, pr);
    if (!why) open.push({ pr: c.pr, at: c.at });
    else excused ??= { at: c.at, held: why };
  }
  if (open.length) return { at: open[0].at, open };
  return excused ?? { at: null, ended };
}

// GitHub's merge states that keep an open PR from being green, so a merge is not owed while it reads one.
// BEHIND counts only where §3 pr-update-branch is not yes: with it the driver brings the base in (or
// merges where the base need not be up to date), so a PR left behind is its to move.
const NOT_GREEN = {
  BLOCKED: 'GitHub reads it blocked: a required check or review has not passed, such as a review gate waiting on its approval',
  DIRTY: 'it is in conflict with its base',
  BEHIND: 'it is behind its base and §3 pr-update-branch is not yes, so the merge driver leaves it for a person to update',
};

// The failed checks that hold open PR `pr` (gate.mjs evaluateGate, so an advisory one is none), in words,
// else null: those that ask a person's approval said so, by §4 State checks, or by the error line the
// queue keeps of the check where it was read at this head.
function redWords(c, pr, ctx) {
  const list = (id) => ctx.list?.(id) ?? [];
  const { failing } = evaluateGate(normaliseRollup(pr?.statusCheckRollup), { required: list('required-checks'), advisory: list('advisory-checks'), extra: list('merge-extra-checks') });
  if (!failing.length) return null;
  const kept = [...queuedTickets(ctx.dirs?.queue).values()].map((t) => t?.pr_status).find((s) => Number(s?.pr) === Number(c.pr) && s.head === pr.headRefOid);
  const lineOf = (f) => kept?.checks?.find((x) => x.name === f.name)?.error ?? null;
  const asks = new Set(stateFailing(failing, parseStateChecks(ctx.list?.('state-checks') ?? null).checks, lineOf).filter((f) => f.kind === 'approval').map((f) => f.name));
  for (const f of failing) if (approvalCause(lineOf(f))) asks.add(f.name);
  const named = (names) => names.map((n) => `"${n}"`).join(', ');
  const other = [...new Set(failing.map((f) => f.name))].filter((n) => !asks.has(n));
  return [...(asks.size ? [`${named([...asks])} waits on a person's approval`] : []), ...(other.length ? [`${named(other)} failed`] : [])].join(', and ');
}

// The words for why a merge of call `c`'s open PR `pr` is not owed yet, else null: it is not green, or the
// merge driver holds every merge (driverPause), read where the batch whose log holds the call keeps its
// driver's record, and in the repo's own.
function mergeWaits(c, pr, ctx, now) {
  if (pr?.isDraft) return `PR #${c.pr} is a draft again`;
  const red = redWords(c, pr, ctx);
  if (red) return `PR #${c.pr} is not green: ${red}`;
  const behindOwed = pr?.mergeStateStatus === 'BEHIND' && ctx.perm('pr-update-branch') === 'yes';
  const why = behindOwed ? null : NOT_GREEN[pr?.mergeStateStatus];
  if (why) return `PR #${c.pr} is not green: ${why}`;
  for (const dir of new Set([dirname(c.p), ctx.dirs.state])) {
    const pause = driverPause(c.pr, driverSaid(join(dir, 'merge-driver')), now, STALL_MS);
    if (pause) return `PR #${c.pr} waits on the merge driver: ${pause}`;
  }
  return null;
}

// The words for why an undraft of call `c`'s draft PR `pr` is not owed yet, else null: a check is red.
function undraftWaits(c, pr, ctx) {
  const red = redWords(c, pr, ctx);
  return red ? `PR #${c.pr} is red: ${red}` : null;
}

// A named batch's own log: its name is the first group.
const BATCH_LOG = new RegExp(`[/\\\\]${BATCHES_DIR}[/\\\\]([^/\\\\]+)[/\\\\][^/\\\\]+$`);

// The words for a hold set on purpose that keeps ticket `key`'s owed spawn from starting in batch queue
// `q`, else null: the ticket is held there (batch-state.mjs isHeld), or the batch's last pass was held by
// an EVERY_SPAWN hold, or by a machine worker cap set by hand that refused the ticket a local slot
// (hand-cap.mjs handCapRefused; `cap` as it takes), or by no usable worker login, set so on purpose, that
// refused the ticket a new session (loginHeldOn). The pass's report names each, and a later pass starts
// the spawn once it lifts.
export function spawnHeld(q, key, cap) {
  if (key == null) return null;
  const t = q?.tickets?.[key], hold = q?.pass?.hold;
  if (isHeld(t)) return `${key} is ${t.park?.question || 'held'}`;
  if (EVERY_SPAWN[hold?.cause]?.test(String(hold.detail ?? ''))) return String(hold.detail);
  return handCapRefused(hold, key, cap) ?? loginHeldOn(q?.pass?.login_held, key);
}

// The words for a pass's login hold set on purpose (its `login_held`, { why, tickets }: a login set off
// with desk-env logins set, or a subscription waiting at its usage limit; pass/start-login.mjs) where it
// refused ticket `key` a new session, else null. A login signed out, signed in to another account, failing
// its health check or missing its key or model records no such hold, so a flow it stops reads as today.
export function loginHeldOn(held, key) {
  if (!held?.why || !Array.isArray(held.tickets) || !held.tickets.includes(key)) return null;
  return `no worker login is usable, held on purpose: ${held.why}`;
}

// The words for the hold that kept call `c` ({ p, key }) from starting, else null: spawnHeld for the
// queue of the batch whose log `p` holds the call (its name under `batches/`, null for the standing
// batch's own log), read by `ctx.spawnHeld`.
function spawnRefused(ctx, c) {
  if (!c?.p || !c.key) return null;
  try { return ctx.spawnHeld?.(BATCH_LOG.exec(c.p)?.[1] ?? null, c.key) ?? null; } catch { return null; }
}

// Those words where `held` excused every call in `calls`, else null: one call no hold refused is a
// flow that stopped.
function everyCallRefused(calls, held) {
  let words = null;
  for (const c of calls) {
    words = held(c);
    if (!words) return null;
  }
  return words;
}

// The default GitHub reader: `gh` with its JSON output, null when it fails or times out.
// The buffer is raised past Node's 1 MiB default: the open-PR list carries each PR's body (liveShot),
// and a list cut off there would read as GitHub not answering, leaving the pr-images row unread.
// `spawn` is spawnSync's stand-in for a test that keeps to its own process.
export function ghJson(args, spawn = spawnSync) {
  const r = spawn('gh', args, { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 << 20 });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// When the flow's evidence last appeared, as { at } (ms, or null for never), or { error } when it
// could not be read at all (GitHub unreachable): a read that failed is not a flow that stopped.
// `reads` says what each of a workflow's two reads found, where the first found no run inside the window.
const RECENT_RUNS = 100;
function evidenceTime(f, ctx, now) {
  const ev = f.evidence, gh = ctx.gh ?? ghJson;
  const repo = (r) => (r == null || r === '<gh-repo>' ? ctx.ghRepo : r === '<home-repo>' ? ctx.homeRepo : r);
  if (ev.kind === 'workflow' && !repo(ev.repo)) return { error: `no ${ev.repo ?? '<gh-repo>'} to read: desk records no source checkout with an origin` };
  switch (ev.kind) {
    case 'file': {
      if (ev.crossed) return { at: crossings(ev, ctx).at(-1)?.at ?? null };
      return { at: newest((ev.uploaded ? owedShots(ev, ctx) : filesOf(expand(ev.path, ctx.dirs)).filter((p) => !ev.written || isWritten(p))).map(mtime)) };
    }
    case 'log': return { at: lastMatch(ev, ctx) };
    case 'live': {
      const read = ctx.live?.[ev.check];
      if (typeof read !== 'function') return { error: `no ${ev.check} check is read here` };
      const r = read();
      return r?.error ? { error: r.error } : { gaps: Array.isArray(r?.gaps) ? r.gaps : [] };
    }
    case 'workflow': {
      // GitHub filters by conclusion, so a stretch of failed, cancelled or queued runs cannot hide an older one that passed.
      const only = [...(ev.branch ? ['--branch', ev.branch] : []), ...(ev.event ? ['--event', ev.event] : [])];
      const list = (status, limit) => gh(['run', 'list', '--repo', repo(ev.repo), '--workflow', ev.workflow, ...only, ...status, '--limit', String(limit), '--json', 'createdAt,conclusion']);
      const newestOf = (runs) => newest(runs.filter((r) => !ev.conclusion || r.conclusion === ev.conclusion).map((r) => Date.parse(r.createdAt)));
      const found = (at, reads) => ({ at, ...(reads ? { reads } : {}), ...(at == null ? { searched: evidenceWords({ evidence: { ...ev, repo: repo(ev.repo) } }) } : {}) });
      const runs = list(ev.conclusion ? ['--status', ev.conclusion] : [], 1);
      if (!Array.isArray(runs)) return { error: `GitHub did not answer for ${ev.workflow} in ${repo(ev.repo)}` };
      const at = newestOf(runs);
      if (!ev.conclusion || (at != null && now - at <= parseSpan(f.window))) return found(at);
      // The filtered read can be out of date, so a flow is stopped only where the newest runs, read unfiltered, agree.
      const recent = list([], RECENT_RUNS);
      if (!Array.isArray(recent)) return { error: `GitHub did not answer the unfiltered read of ${ev.workflow} in ${repo(ev.repo)} that checks its --status ${ev.conclusion} read` };
      const again = newestOf(recent);
      const said = (ms) => (ms == null ? 'none' : new Date(ms).toISOString());
      return found(newest([at, again]), `newest ${ev.conclusion} run by the --status ${ev.conclusion} read: ${said(at)}; by the read of the newest ${RECENT_RUNS} runs without it: ${said(again)}`);
    }
    default: return { error: `unknown evidence kind ${ev.kind}` };
  }
}

// Whether a value meets a `when` value: equal to it, or for `!<v>`, set and not equal to <v>.
const meets = (got, want) => (want.startsWith('!') ? got != null && got !== want.slice(1) : got === want);
const wantWords = (want) => (want.startsWith('!') ? `not ${want.slice(1)}` : want);

// Each `when` condition of flow `f`, in order, as { met(ctx), is: the condition in words, not: why the flow
// is not owed while it is unmet, passing: a `last` field, which comes and goes with the work (an idle batch) }.
function conditions(f) {
  const w = f.when ?? {};
  const c = (met, is, not = `only where ${is}`, passing = false) => ({ met, is, not, passing });
  const lastMet = (path, field, want, ctx) => {
    const got = lastField(expand(path, ctx.dirs), field);
    return want === null ? got == null : want.startsWith('!') ? got != null && String(got) !== want.slice(1) : got != null && String(got) === want;
  };
  return [
    ...(w.platform ? [c((ctx) => ctx.platform === w.platform, `this machine is ${w.platform}`, `only on ${w.platform}`)] : []),
    ...(w.wsl ? [c((ctx) => !!ctx.wsl, 'this machine runs WSL', 'only on WSL')] : []),
    ...(w.rows ?? []).map(([id, want]) => c((ctx) => meets(ctx.row(id), want), `${id} is ${wantWords(want)}`)),
    ...(w.machine ? [c((ctx) => meets(ctx.machine(w.machine[0]), w.machine[1]), `the machine's ${w.machine[0]} is ${wantWords(w.machine[1])}`)] : []),
    ...(w.perm ? [c((ctx) => ctx.perm(w.perm) === 'yes', `§3 ${w.perm} is yes`)] : []),
    ...(w.lever ? [c((ctx) => !!ctx.lever?.(w.lever), `the ${w.lever} lever is on`, `only while the ${w.lever} lever is on`)] : []),
    ...(w.last ?? []).map(([path, field, want]) => {
      const is = `${basename(path)}'s ${field} is ${want === null ? 'unset' : wantWords(want)}`;
      return c((ctx) => lastMet(path, field, want, ctx), is, `only while ${is}`, true);
    }),
  ];
}

// Why the flow is not owed on this machine, or null when it is: { why, passing }, from its first unmet condition.
function notOwed(f, ctx) {
  const miss = conditions(f).find((k) => !k.met(ctx));
  return miss ? { why: miss.not, passing: miss.passing } : null;
}

// A field of a JSON file, or of a JSON-lines file's last line, by a dotted name; null when unset or unread.
function lastField(path, field) {
  let o;
  try {
    const text = path.endsWith('.jsonl') ? tailText(path, 64 * 1024).trimEnd().split('\n').at(-1) : readFileSync(path, 'utf8');
    o = JSON.parse(text);
  } catch { return null; }
  return field.split('.').reduce((v, k) => (v == null ? null : v[k] ?? null), o);
}

// One report row per flow: state ok (inside its window), late (evidence older than it), never (none
// found), n/a (not owed here) or unread (the evidence could not be read, or the row is malformed, so
// a bad pattern or window is named rather than thrown or read as a flow that stopped).
// A broken row's ticket is looked up (`ctx.ticketDone(key)`: true when done, null when unread); one done
// is moved to `ticket_done`, so the row is uncovered and owes a finding. An unread one stays covering.
// A broken row names the repo whose check read it (`raised_in`: its state folder, its GitHub repo and
// whether that is desk's home repo, null when either repo is unknown), since its `<state>` paths are that repo's.
export function check(flows, ctx, now = ctx.now ?? Date.now()) {
  const c = { ...ctx, logs: ctx.logs ?? new Map() };
  const raisedIn = { state: c.dirs?.state ?? null, repo: c.ghRepo ?? null, home: c.ghRepo && c.homeRepo ? c.ghRepo === c.homeRepo : null };
  return rowsOf(flows, c, now).map((r) => {
    if (!broken(r)) return r;
    const row = { ...r, raised_in: raisedIn };
    return r.ticket && c.ticketDone?.(r.ticket) === true ? { ...row, ticket: null, ticket_done: r.ticket } : row;
  });
}

function rowsOf(flows, ctx, now) {
  return flows.map((f) => {
    const base = { id: f.id, what: f.what, window: f.window, ticket: f.ticket ?? null, last: null, age: null };
    const bad = rowErrors(f);
    if (bad.length) return { ...base, state: 'unread', why: `malformed row: ${bad.join('; ')}` };
    const not = notOwed(f, ctx);
    if (not && !not.passing) return { ...base, state: 'n/a', why: not.why };
    const e = evidenceTime(f, ctx, now);
    const seen = { ...(e.at == null ? {} : { last: new Date(e.at).toISOString(), age: Math.max(0, now - e.at) }), ...(e.reads ? { reads: e.reads } : {}) };
    if (not) return { ...base, ...seen, state: 'n/a', why: not.why, passing: true };
    if (e.error) return { ...base, state: 'unread', why: e.error };
    if (f.evidence.kind === 'live') return liveRow(f, base, e.gaps, now);
    if (f.trigger) {
      // Owed only once called for, and then only evidence from that call on counts.
      let called = evidenceTime({ evidence: f.trigger }, ctx, now).at;
      if (called == null) return { ...base, state: 'n/a', why: `nothing has called for it here: no ${evidenceWords({ evidence: f.trigger })}` };
      if (e.at != null && e.at >= called) return { ...base, ...seen, state: 'ok', why: null };
      if (f.trigger.repeats) {
        // Owed from the first call since the evidence, and never from one before the evidence read starts.
        const from = Math.max(e.at ?? -Infinity, readSince(f.evidence, ctx) ?? -Infinity);
        const since = Number.isFinite(from) ? from : null;
        called = f.trigger.settled ? firstUnsettled(f.trigger, ctx, since, now, parseSpan(f.window)) : firstCall(f.trigger, ctx, since);
        if (called == null && f.trigger.settled) return { ...base, ...seen, state: 'n/a', why: `nothing calls for it now: ${f.trigger.settledWords}` };
        if (called == null) return { ...base, ...seen, state: 'n/a', why: `nothing has called for it since ${new Date(from).toISOString()}, where its evidence read starts` };
      }
      let unwritten = null;
      if (f.trigger.crossed) {
        unwritten = crossings(f.trigger, ctx).filter((c) => !c.answered && (e.at == null || c.at > e.at));
        if (!unwritten.length) return { ...base, ...seen, state: 'n/a', why: 'each session it was called for since wrote its handoff, or its checkout has gone' };
        called = unwritten[0].at;
      }
      const dueYet = (at) => { const within = Math.max(0, now - at); return within <= parseSpan(f.window) ? `called for ${spanWords(within)} ago, due within ${f.window}` : null; };
      // With a `settled` pattern naming PRs and no spawn to wait on, each PR's call has its own window: a newer
      // call inside it, settled or not, never hides another PR's past it.
      const eachPr = perPr(f.trigger) && !!f.trigger.settled && !f.spawns;
      const overdue = eachPr && callsBy(f.trigger, ctx, e.at, 'pr').calls.some((c) => !dueYet(c.at));
      const notYet = overdue ? null : dueYet(called);
      if (notYet) return { ...base, ...seen, state: 'ok', why: notYet };
      // A flow that needs a spawn, while a hold set on purpose kept every call still owed from starting,
      // is held (`hold`, the words for it): n/a naming the hold, never a stopped flow. So is a merge or an
      // undraft whose every open PR waits on something else (mergeWaits, undraftWaits).
      // `onPurpose` keeps the words spawnRefused gave: only those are a hold set on purpose. A pass that held
      // the ticket (passesHeld: a signed-out login, the memory budget, a slot) excuses the call, not as one.
      let hold = null, unanswered = null;
      const onPurpose = new Set();
      const refused = (c) => { const w = spawnRefused(ctx, c); if (w) onPurpose.add(w); return w; };
      const spawnWait = (c) => refused(c) ?? passesHeld(logLines(c.p, ctx), c, now, parseSpan(f.window), spanWords);
      if (perPr(f.trigger)) {
        const prWait = f.trigger.green ? mergeWaits : f.trigger.draft ? undraftWaits : null;
        const open = openCall(f.trigger, ctx, e.at, f.spawns ? spawnWait : prWait ? (c, pr) => prWait(c, pr, ctx, now) : undefined);
        if (open.error) return { ...base, ...seen, state: 'unread', why: open.error };
        if (open.at == null) {
          const why = open.ended ? f.trigger.settledWords ?? 'each try it was called for ended before it started: the pass ended it with no worker, or its PR merged or closed'
            : f.trigger.green ? 'each PR it was called for merged or closed since' : f.trigger.draft ? 'each PR it was called for merged, closed or left draft since'
            : perHead(f.trigger) ? 'each PR it was called for merged, closed or moved to another head since' : 'the PR of each try it was called for merged or closed before the try started';
          return { ...base, ...seen, state: 'n/a', why };
        }
        called = open.at;
        hold = open.held ?? null;
        unanswered = open.open ?? null;
        if (eachPr) {
          unanswered = unanswered.filter((c) => !dueYet(c.at));
          if (!unanswered.length) return { ...base, ...seen, state: 'ok', why: dueYet(called) };
          // One GitHub did not answer for may have merged, so on its own it is no stopped flow.
          if (unanswered.every((c) => c.unread)) return { ...base, ...seen, state: 'unread', why: `GitHub did not answer for ${unanswered.map((c) => `PR #${c.pr}`).join(', ')} in ${ctx.ghRepo}` };
          called = unanswered[0].at;
        }
      } else if (f.spawns) {
        const open = callsBy(f.trigger, ctx, e.at, 'key').calls;
        if (!open.length) return { ...base, ...seen, state: 'n/a', why: `each ticket it was called for since owes no worker: ${f.trigger.settledWords ?? 'its settled line followed the call'}` };
        called = open[0].at;
        const waiting = dueYet(called);
        if (waiting) return { ...base, ...seen, state: 'ok', why: waiting };
        hold = everyCallRefused(open, spawnWait);
      }
      let shotCalls = null;
      if (f.trigger.uploaded) {
        const live = liveShot(f.trigger, ctx);
        if (live.error) return { ...base, ...seen, state: 'unread', why: live.error };
        if (live.at == null) return { ...base, ...seen, state: 'n/a', why: 'no open PR names the ticket of any screenshot not yet uploaded (its PRs merged or closed, or it has none yet), so no PR is there to take it' };
        if (e.at != null && e.at >= live.at) return { ...base, ...seen, state: 'ok', why: null };
        const liveWait = dueYet(live.at);
        if (liveWait) return { ...base, ...seen, state: 'ok', why: liveWait };
        called = live.at;
        // Each ticket still owed past the window, named with its PR and what keeps its upload back.
        shotCalls = owedCalls(live.owed.filter((o) => !dueYet(o.at) && (e.at == null || o.at > e.at)), ctx);
      }
      const forPrs = unanswered ? ` for ${unanswered.map((c) => `PR #${c.pr}`).join(', ')}` : '';
      const why = `called for ${spanWords(Math.max(0, now - called))} ago${forPrs} (${plainWords({ evidence: f.trigger })}), and no ${plainWords(f)} since`;
      // A spawn held on purpose names its hold as `held` too, so the report says each hold once (heldNotices).
      if (hold) return { ...base, ...seen, state: 'n/a', why: `${hold}, so ${f.trigger.green ? 'no merge is owed yet' : f.trigger.draft ? 'no undraft is owed yet' : 'nothing has started for it'}: ${why}`, ...(f.spawns && onPurpose.has(hold) ? { held: hold } : {}) };
      const unwrittenCalls = unwritten?.filter((c) => !dueYet(c.at)).map((c) => ({ at: c.at, why: `${c.file} was not written` }));
      const calls = (shotCalls ?? unanswered ?? unwrittenCalls ?? [{ at: called }]).map((c) => ({ ...(c.key ? { key: c.key } : {}), ...(c.pr != null ? { pr: Number(c.pr) } : {}), at: new Date(c.at).toISOString(), ...(c.unread ? { unread: true } : {}), ...(c.why ? { why: c.why } : {}) }));
      const owedBy = shotCalls?.length ? `: ${shotCalls.map((c) => `${c.key}'s ${c.pr != null ? `for PR #${c.pr}` : 'with no PR'} (${c.why})`).join('; ')}` : '';
      return { ...base, ...seen, state: e.at == null ? 'never' : 'late', why, due: `${evidenceWords({ evidence: f.trigger })} called for it at ${new Date(called).toISOString()}${owedBy}`, calls };
    }
    if (e.at == null) return { ...base, ...seen, state: 'never', why: `no ${f.evidence.kind} evidence: ${e.searched ?? evidenceWords(f)}`, due: owedWords(f) };
    const late = seen.age > parseSpan(f.window);
    return { ...base, ...seen, state: late ? 'late' : 'ok', why: late ? `last ${spanWords(seen.age)} ago, window ${f.window}` : null, ...(late ? { due: owedWords(f) } : {}) };
  });
}

// A live row from the gaps its check read: ok with none, or only ones younger than the window; else
// broken, naming each gap past it (`gaps`), its `last` and `age` the oldest one's, `never` where no
// gap's start is known.
function liveRow(f, base, gaps, now) {
  const win = parseSpan(f.window);
  const past = gaps.filter((g) => !Number.isFinite(g.since) || now - g.since > win);
  if (!past.length) return { ...base, state: 'ok', why: gaps.length ? `${gaps.map((g) => g.why).join('; ')}, for under ${f.window}` : null };
  const starts = past.map((g) => g.since).filter(Number.isFinite);
  const at = starts.length === past.length ? Math.min(...starts) : null;
  return { ...base, ...(at == null ? {} : { last: new Date(at).toISOString(), age: Math.max(0, now - at) }), state: at == null ? 'never' : 'late',
    why: past.map((g) => `${g.why}${Number.isFinite(g.since) ? ` since ${new Date(g.since).toISOString()}` : ''}`).join('; '),
    due: `${past.map((g) => g.name).join(', ')}: ${f.evidence.words}`, gaps: past.map((g) => g.name) };
}

// The `when` conditions a flow with no trigger is owed under, met wherever check() reads it broken, in words.
const owedWords = (f) => conditions(f).map((k) => k.is).join(', ') || 'desk promises it on every machine';

const broken = (r) => r.state === 'late' || r.state === 'never';
// Broken and known to have been due: what the watch raises and a finding is added for.
const owing = (r) => broken(r) && !!r.due;

// Where the evidence is looked for, in words.
function evidenceWords(f) {
  const ev = f.evidence;
  if (ev.kind === 'workflow') return `a ${ev.conclusion ? `${ev.conclusion} ` : ''}${ev.event ? `${ev.event} ` : ''}run of ${ev.workflow}${ev.branch ? ` on ${ev.branch}` : ''}${ev.repo ? ` in ${ev.repo}` : ''}`;
  if (ev.kind === 'live') return ev.words;
  const paths = [ev.path].flat().join(' or ');
  if (ev.kind === 'file') return ev.uploaded ? `${paths} not yet uploaded` : ev.crossed ? `${paths} of a session here past its handoff threshold` : paths;
  return `${paths} /${ev.pattern}/`;
}

// The same in plain words, for a sentence a person reads (a finding's What happens): the evidence's own
// `words` where it has them, else its paths and pattern (evidenceWords), which the finding's evidence
// list always carries.
const plainWords = (f) => f.evidence.words ?? evidenceWords(f);

const STATE_WORDS = { ok: 'working', late: 'BROKEN', never: 'BROKEN', 'n/a': 'n/a', unread: 'unread' };

// The holds set on purpose that excuse flows needing a spawn (a row's `held`), each once with the flows
// it excuses, in the rows' order: [{ hold, flows: [ids] }].
export function heldNotices(rows) {
  const by = new Map();
  for (const r of rows) if (r.state === 'n/a' && r.held) by.set(r.held, [...(by.get(r.held) ?? []), r.id]);
  return [...by].map(([hold, flows]) => ({ hold, flows }));
}
const noticeLine = (n) => `held on purpose: ${n.hold}; this excuses ${n.flows.join(', ')}, which start once it lifts`;

// The report: one line per flow, its last evidence and whether it is inside its window, then a count. A
// flow a hold set on purpose excuses points at that hold's one notice, under the count, rather than
// repeating the hold's words.
export function reportLines(rows) {
  const w = Math.max(...rows.map((r) => r.id.length), 4);
  const out = [`${'flow'.padEnd(w)}  ${'last evidence'.padEnd(26)}  window  state`];
  for (const r of rows) {
    const last = r.last ? `${r.last.slice(0, 16).replace('T', ' ')}Z (${spanWords(r.age)} ago)` : r.state === 'n/a' || r.state === 'unread' ? '-' : 'never'; // cut-ok: a date
    const cover = broken(r) && r.ticket ? ` (open: ${r.ticket})` : broken(r) && r.ticket_done ? ` (${r.ticket_done} is done)` : '';
    const why = r.state === 'n/a' && r.held && r.why?.startsWith(r.held) ? `held on purpose (named once below)${r.why.slice(r.held.length)}` : r.why;
    out.push(`${r.id.padEnd(w)}  ${last.padEnd(26)}  ${String(r.window).padEnd(6)}  ${STATE_WORDS[r.state]}${cover}${why ? `: ${why}` : ''}${r.reads ? ` (${r.reads})` : ''}`);
  }
  const n = (s) => rows.filter((r) => (s === 'broken' ? broken(r) : r.state === s)).length;
  out.push(`${n('ok')} working, ${n('broken')} broken (${rows.filter((r) => broken(r) && r.ticket).length} with an open ticket), ${n('n/a')} not owed here, ${n('unread')} unread`);
  out.push(...heldNotices(rows).map(noticeLine));
  return out;
}

// The evidence lines saying where broken row `r` was read and which calls it left unanswered: a worker
// in another repo cannot read the raising repo's `<state>` logs, so the finding carries what they hold.
function raisedWords(r) {
  const out = [];
  const x = r.raised_in;
  const where = x?.home === true ? 'desk\'s home repo' : x?.home === false ? 'another repo than desk\'s home repo' : 'a repo not known to be desk\'s home repo or another';
  if (x) out.push(`raised in ${where}${x.repo ? `, ${x.repo}` : ''}${x.state ? `, whose <state> is ${x.state}` : ''}`);
  if (r.reads) out.push(r.reads);
  if (r.calls?.length) out.push(`calls left unanswered: ${r.calls.map((c) => `${c.key ? `${c.key} ` : ''}${c.pr != null ? `PR #${c.pr} at ${c.at}${c.unread ? ' (GitHub did not answer for it)' : ''}` : c.at}${c.why ? ` (${c.why})` : ''}`).join(', ')}`);
  return out;
}

// A finding for each broken flow no open ticket covers. Its id is stable while the flow stays broken
// at the same last evidence, so a report run again adds nothing new. `raised` (the hourly watch's) keys
// it by the check that raised it instead, so a flow that breaks again at the same last evidence, after
// it cleared, is a new finding and not one already filed. `raised_in` is the raising repo's slug, which the
// filed ticket names and triage checks (raised-in.mjs); absent when that repo is unknown.
export function findingsFor(rows, flows, at = new Date().toISOString(), { raised = null } = {}) {
  return rows.filter((r) => owing(r) && !r.ticket).map((r) => {
    const f = flows.find((x) => x.id === r.id);
    return findingEntry({
      id: `promise-${r.id}-${raised ? `raised-${raised}` : r.last ?? 'never'}`.replace(/[^A-Za-z0-9-]/g, ''),
      source: 'promises', at,
      finding: {
        what: `desk promises "${f.what}" (${f.source}), but ${f.trigger ? `it was ${r.why}` : f.evidence.kind === 'live' ? r.why : `its evidence ${r.state === 'never' ? 'was never found' : `last appeared ${spanWords(r.age)} ago, outside its ${f.window} window`}`}`,
        evidence: [`desk/bin/promises.mjs flow ${r.id}`, evidenceWords(f), f.source, ...raisedWords(r)],
        fix: `find why ${r.id} stopped running on this machine and restore it, or correct the promise in ${f.source}`,
        label: 'serious',
        ...(r.raised_in?.repo ? { raised_in: slugOf(r.raised_in.repo) } : {}),
      },
    });
  });
}

// ---- the hourly watch ----------------------------------------------------------------------------
// Once an hour the supervisor's tick runs `desk-env promises --watch` (watchTick) in the repo's standing
// state folder. Each flow newly broken there gets one needs-you item (an ask in asks.json) and, where no
// open ticket covers it, one serious desk finding naming the flow, its promise and the evidence missing
// (findingsFor, keyed by the check that raised it), which the filing step files. promises-watch.json keeps the flows open, so one still
// broken adds neither again. A flow whose evidence is back (ok with no evidence still owed), or that is no longer owed here (n/a) or
// no longer registered, has its item removed, and its finding is commented with the time it recovered on
// the issue or Jira ticket the filing step filed it as: at once where it is filed, else at a later check
// once it is, for RECOVERY_KEPT_MS. An unread row changes nothing, so a GitHub that does not answer
// neither raises nor clears a flow. Nor does an n/a from a passing condition (notOwed's `passing`, an
// idle batch) clear one, unless evidence came after the flow was raised.
//
// A flow whose evidence is one for the machine (machineWide) is kept open in one record for every repo,
// in the folder `machineDir` (~/.desk-autopilot/promises), so whichever repo's check sees it stop first
// raises it and no other does. Its entry names the raising repo's state folder (`dir`), where its item
// and finding are: evidence back, seen by any repo, clears it, but an n/a only by the repo that raised it,
// since config may owe the flow in one repo and not another.
//
// Each record is written before what it records is done, and again as each part is, so a check killed
// part way leaves the next one knowing what it raised: it finishes those, and raises none twice.
export const WATCH_EVERY_MS = HOUR;
export const RECOVERY_KEPT_MS = 14 * DAY;
// No recovery comment starts once a check has run this long: one can take a minute to give up, and the
// supervisor kills the check at 5 (PROMISE_CHECK_MS). Those left wait for the next check.
export const COMMENT_START_MS = 3 * MIN;
export const watchPath = (dir) => join(dir, 'promises-watch.json');

// Whether a flow's evidence, and what calls for it, is the machine's, desk's home repo's or a named
// repo's rather than this repo's, so every repo's check reads the same.
const MACHINE_PATH = /^<(desk|autopilot|home)>/;
const NAMED_REPO = /^[\w.-]+\/[\w.-]+$/;
export const machineWide = (f) => [f.evidence, f.trigger].filter(Boolean).every((e) => (e.kind === 'workflow' ? e.repo === '<home-repo>' || NAMED_REPO.test(e.repo ?? '')
  : [e.path].flat().every((p) => MACHINE_PATH.test(p))));

export function readWatch(dir) {
  let w = {};
  try { w = JSON.parse(readFileSync(watchPath(dir), 'utf8')) ?? {}; } catch { /* none yet, or torn: start empty */ }
  const list = (v) => (Array.isArray(v) ? v : []);
  return { checked_at: w.checked_at ?? null, open: w.open && typeof w.open === 'object' ? w.open : {}, recovered: list(w.recovered), unclear: list(w.unclear), held: list(w.held) };
}

// What is missing, in words: the trigger's why, none found, or the last evidence and the window.
function missingWords(r, f) {
  if (f.trigger) return `it was ${r.why}`;
  if (f.evidence.kind === 'live') return r.why;
  return r.state === 'never' ? `no ${evidenceWords(f)} was ever found` : `its evidence (${evidenceWords(f)}) last appeared ${r.last}, outside its ${f.window} window`;
}

// What becomes of the finding, by this repo's §3 row for filing (`filing`, its value): the filing step posts only at yes.
const filingWords = (filing) => (filing === 'yes' ? 'records it for filing' : `records it, but nothing files it by itself, as config §3 ${FILING_ROW} is "${filing}"`);
// The needs-you item for broken row `r` of flow `f`, `finding` the id of its desk finding (null where a ticket covers it).
export const watchAskText = (r, f, finding, filing = 'no') => `desk's promised flow ${r.id} has stopped on this machine: "${f.what}" (${f.source}). It was due because ${r.due}, but ${missingWords(r, f)}. `
  + `${r.ticket ? `${r.ticket} is open for it already.` : `${r.ticket_done ? `${r.ticket_done}, which covered it, is done, so it has broken again. ` : ''}Serious desk finding ${finding} ${filingWords(filing)}.`} This item clears by itself once an hourly check sees its evidence again.`;

// The comment on a recovered flow's filed finding: public, so the flow, the state and the times only.
export const recoveryComment = (x) => (x.state === 'ok'
  ? `desk's hourly promises check: flow ${x.flow} recovered at ${x.recovered_at}, when its evidence appeared again (seen by the check at ${x.at}). Its needs-you item is cleared.`
  : `desk's hourly promises check: flow ${x.flow} is no longer owed on this machine as of ${x.at} (${x.why}). Its needs-you item is cleared.`);

// One check's changes, decided from `rows` (check()) and the watch kept before (`prev`), at ISO `at`.
// `self`, in the machine's record, is the state folder of the repo checking; `asOf` the time ages were taken at,
// `filing(dir)` the §3 row for filing findings of the repo whose log, in state folder `dir`, gets the finding (watchAskText).
// -> {open, raise: [{flow, text, finding, again}], findings: [{flow, entry, dir}], clear: [{flow, ask, state, since, dir}], recovered: [..],
//     held: heldNotices(rows), told: those of them not already said by an earlier check (`prev.held`)}
// An open flow is { since, finding, ask }, with `dir` in the machine's record, and `unlogged` until its
// finding is in the findings log. A hold set on purpose raises no item or finding: it is said once.
export function watchPlan(rows, flows, prev, at, self = null, asOf = Date.parse(at), filing = undefined) {
  const open = { ...prev.open }, raise = [], clear = [], recovered = [], findings = [];
  const held = heldNotices(rows);
  const same = (a, b) => a.hold === b.hold && a.flows.join(' ') === b.flows.join(' ');
  const told = held.filter((n) => !(prev.held ?? []).some((p) => same(p, n)));
  for (const r of rows.filter(owing)) {
    const f = flows.find((x) => x.id === r.id);
    const was = open[r.id];
    // Raised while a ticket covered it, and that ticket is done now: its finding is added, and its item
    // retold, as one raised now would be.
    const uncovered = !!was && !was.finding && !r.ticket;
    // Open already, with its item added: nothing to do. Open with none (its add failed): add it now.
    if (was && was.ask != null && !uncovered) continue;
    const entry = !was || was.unlogged || uncovered ? findingsFor([r], flows, at, { raised: was?.since ?? at })[0] ?? null : null;
    const finding = was?.finding ?? entry?.id ?? null;
    if (entry && entry.id === finding) findings.push({ flow: r.id, entry, dir: was?.dir ?? self });
    raise.push({ flow: r.id, finding, text: watchAskText(r, f, finding, filing?.(was?.dir ?? self ?? undefined)), again: !!was, ...(uncovered && was.ask != null ? { retell: true } : {}) });
    open[r.id] = { ...(was ? { ...was, ...(uncovered && entry ? { finding, unlogged: true } : {}) }
      : { since: at, finding, ask: null, ...(entry ? { unlogged: true } : {}), ...(self ? { dir: self } : {}) }) };
  }
  // Settled: the evidence is back (ok with no why: check() gives a why to an ok that only waits inside
  // a new trigger's window, with no evidence since), or the flow is not owed here, or not registered.
  const settled = (id, was) => {
    const r = rows.find((x) => x.id === id);
    if (!r) return { state: 'n/a', why: 'it is no longer in the registry' };
    const ranSince = r.last != null && Date.parse(r.last) > Date.parse(was.since);
    // Read ok as of a time before another repo's check raised it, the evidence can be what that check found late.
    if (r.state === 'ok') return r.why == null && (ranSince || asOf >= Date.parse(was.since)) ? r : null;
    if (r.state !== 'n/a') return null;
    // Not owed for now only: the flow has recovered where it ran after it was raised, and else stays open.
    if (r.passing) return ranSince ? { ...r, state: 'ok', why: null } : null;
    return was.dir && was.dir !== self ? null : r;
  };
  for (const [id, was] of Object.entries(prev.open)) {
    const r = settled(id, was);
    if (!r) continue;
    const dir = was.dir ? { dir: was.dir } : {};
    clear.push({ flow: id, ask: was.ask ?? null, state: r.state, since: was.since, ...dir, ...(was.ask_dir ? { ask_dir: was.ask_dir } : {}), ...(r.state === 'n/a' && r.held ? { held: r.held } : {}) });
    delete open[id];
    if (was.finding) recovered.push({ flow: id, finding: was.finding, state: r.state, why: r.why ?? null, at, recovered_at: r.state === 'ok' ? r.last ?? at : at, ...dir });
  }
  return { open, raise, findings, clear, recovered, held, told };
}

// The hourly check in state folder `dir`, due once WATCH_EVERY_MS has passed since the last.
// `deps`: rows(asOf) (check()'s rows, ages taken at `asOf`), flows, addFindings(entries), ask(text) -> its id, unask(id),
// asked(flow, since) -> the id of the flow's item added since, or null, filedAs(findingId) -> the issue
// or ticket the filing step filed or commented it as, or null, comment(ref, body) -> {ok, err}, and
// filing() -> the repo's §3 row for filing findings, read as no where it is not given.
// With `machineDir`, the machine-wide flows are kept there (above), and addFindings, unask, asked, filedAs
// and filing are passed the state folder of the repo that raised the flow as their last argument.
// -> {ran, lines}. An item whose add failed is added by the next
// check, and one whose removal failed is removed by it (`unclear`).
// Two checks started together (two ticks a second apart) would both read the watch before either wrote
// it and raise each flow twice: the second finds the first holding the watch's lock and does not run.
export async function watchTick(dir, deps, { now = Date.now(), asOf = now } = {}) {
  const held = `${watchPath(dir)}.lock`;
  if (tryLock(held) !== true) return { ran: false, lines: [] };
  try { return await watchOnce(dir, deps, now, asOf); } finally { unlock(held); }
}

async function watchOnce(dir, deps, now, asOf) {
  const clock = deps.clock ?? Date.now, started = clock();
  const prev = readWatch(dir);
  if (prev.checked_at && now - Date.parse(prev.checked_at) < WATCH_EVERY_MS) return { ran: false, lines: [] };
  const wide = new Set(deps.machineDir ? deps.flows.filter(machineWide).map((f) => f.id) : []);
  const shared = wide.size ? `${watchPath(deps.machineDir)}.lock` : null;
  // With another repo's check holding the machine's record, this one leaves those flows to it.
  let mine = false;
  if (shared) try { lock(shared, { waitMs: 2000 }); mine = true; } catch { /* held past the wait */ }
  try {
    const run = { deps, now, asOf, at:new Date(now).toISOString(), lines: [], commentsOver: () => clock() - started >= COMMENT_START_MS };
    const rows = deps.rows(asOf);
    const part = (inWide) => ({ flows: deps.flows.filter((f) => wide.has(f.id) === inWide), rows: rows.filter((r) => wide.has(r.id) === inWide) });
    const open = { true: {}, false: {} };
    for (const [id, x] of Object.entries(prev.open)) open[wide.has(id)][id] = x;
    const scopes = [];
    if (mine) {
      // Machine-wide flows this repo's record held open, from before there was a machine's: moved into it,
      // and the item of one another repo has raised there removed.
      const m = readWatch(deps.machineDir);
      for (const [id, x] of Object.entries(open.true)) {
        const has = m.open[id];
        if (!has) m.open[id] = { ...x, dir };
        else if (x.ask != null && !(has.dir === dir && has.ask === x.ask)) m.unclear.push({ ask: x.ask, dir });
      }
      scopes.push(watchScope(run, { dir: deps.machineDir, prev: m, self: dir, ...part(true) }));
    }
    scopes.push(watchScope(run, { dir, prev: { ...prev, open: open.false }, keep: mine ? {} : open.true, ...part(false) }));
    for (const s of scopes) s.save();
    for (const s of scopes) s.settle();
    for (const s of scopes) await s.comment();
    return { ran: true, lines: run.lines };
  } finally { if (mine) unlock(shared); }
}

// One record's part of a check (`run`), kept in folder `dir`: its plan made, for save() to record before
// settle() adds and removes its items and comment() comments its recoveries, each recorded as it is done.
// `self` as watchPlan's; `keep`, open flows recorded as they are.
function watchScope({ deps, now, asOf, at, lines, commentsOver }, { dir, prev, flows, rows, self = null, keep = {} }) {
  const plan = watchPlan(rows, flows, prev, at, self, asOf, deps.filing);
  const item = (ask, d) => (self ? { ask, dir: d ?? self } : ask);
  for (const x of plan.clear) {
    // One raised by a check killed before it recorded its item's id is found by its flow.
    x.ask ??= deps.asked?.(x.flow, x.since, x.dir) ?? null;
    if (x.ask != null) x.item = item(x.ask, x.ask_dir ?? x.dir);
  }
  let unclear = [...prev.unclear, ...plan.clear.map((x) => x.item).filter((x) => x != null)];
  let recovered = [...prev.recovered, ...plan.recovered].map((x) => ({ ...x }));
  const save = () => writeJsonAtomic(watchPath(dir), { checked_at: at, open: { ...keep, ...plan.open }, recovered, unclear, held: plan.held });
  const unask = (x, flow) => {
    const id = x?.ask ?? x;
    try { deps.unask(id, x?.dir); } catch (e) { lines.push(`promises: ${flow}: needs-you item ${id} was not removed (${e.message}); the next check removes it`); return false; }
    unclear = unclear.filter((y) => y !== x);
    save();
    return true;
  };
  const settle = () => {
    for (const x of plan.findings) {
      deps.addFindings([x.entry], x.dir ?? undefined);
      delete plan.open[x.flow].unlogged;
      save();
    }
    // Each item to remove: those a removal left before, then those of the flows settled now. The old ones
    // go before any raise, which could otherwise take one over as its flow's kept item.
    for (const x of prev.unclear) unask(x, 'an earlier flow');
    for (const x of plan.raise) {
      const e = plan.open[x.flow];
      // An item retold takes its new text under its id within the flow's window, else is replaced by a new one.
      const told = x.retell ? item(e.ask, e.ask_dir ?? e.dir) : null;
      try {
        e.ask = x.again && !x.retell ? deps.asked?.(x.flow, e.since, e.dir) ?? null : null;
        // A raise of the flow within its window, from a check in another state folder too, updates the
        // item already there rather than adding a second (asks.mjs addAsk `settles: 'promise'`).
        if (e.ask == null) {
          e.ask = deps.ask(x.text, { flow: x.flow, window: parseSpan(flows.find((f) => f.id === x.flow)?.window) ?? WATCH_EVERY_MS, now });
          if (self && e.dir !== self) e.ask_dir = self;
        }
      } catch (err) { lines.push(`promises: ${x.flow}: the needs-you item was not added (${err.message}); the next check adds it`); }
      save();
      if (told != null && e.ask != null && (told?.ask ?? told) !== e.ask) { unclear.push(told); unask(told, x.flow); }
      if (e.ask != null) lines.push(`promises: ${x.flow} ${x.again ? 'still stopped' : 'stopped'}: needs-you item ${e.ask}${x.finding && (!x.again || x.retell) ? `, serious finding ${x.finding}` : ''}`);
    }
    // A flow cleared because a hold set on purpose now excuses it is said in that hold's notice, with the
    // items it cleared, not on a line of its own.
    const folded = new Map();
    for (const x of plan.clear) {
      const gone = x.item == null || unask(x.item, x.flow);
      if (x.held && plan.told.some((n) => n.hold === x.held && n.flows.includes(x.flow))) {
        if (gone && x.ask != null) folded.set(x.held, [...(folded.get(x.held) ?? []), x.ask]);
        continue;
      }
      lines.push(`promises: ${x.flow} ${x.state === 'ok' ? 'recovered' : 'no longer owed here'}${gone && x.ask != null ? `: needs-you item ${x.ask} cleared` : ''}`);
    }
    for (const n of plan.told) {
      const ids = folded.get(n.hold) ?? [];
      lines.push(`promises: ${noticeLine(n)}${ids.length ? `; needs-you item${ids.length > 1 ? 's' : ''} ${ids.join(', ')} cleared` : ''}`);
    }
  };
  // Each recovery waiting on its finding's issue: commented once it is filed, kept till then. One that
  // fails goes last, so several that hang never keep the others from their turn.
  const comment = async () => {
    for (const x of [...recovered]) {
      const drop = () => { recovered = recovered.filter((y) => y !== x); };
      const old = now - Date.parse(x.at) >= RECOVERY_KEPT_MS;
      if (x.posting) {
        drop(); save();
        lines.push(`promises: ${x.flow}: the check posting its recovery comment was stopped part way, so it may be there and is not posted again`);
        continue;
      }
      const ref = deps.filedAs(x.finding, x.dir);
      if (!ref) {
        if (!old) continue;
        drop(); save();
        lines.push(`promises: ${x.flow}: finding ${x.finding} was not filed within ${spanWords(RECOVERY_KEPT_MS)} of recovering, so its recovery is not commented`);
        continue;
      }
      if (commentsOver()) continue;
      x.posting = at;
      save();
      let r;
      try { r = await deps.comment(ref, recoveryComment(x)); } catch (e) { r = { ok: false, err: e.message }; }
      delete x.posting;
      drop();
      const label = refLabel(ref);
      if (r?.ok) lines.push(`promises: ${x.flow}: commented the recovery on ${label}`);
      else if (old) lines.push(`promises: ${x.flow}: the recovery comment on ${label} failed (${r?.err ?? 'no answer'}) and it recovered over ${spanWords(RECOVERY_KEPT_MS)} ago, so it is not tried again`);
      else { recovered.push(x); lines.push(`promises: ${x.flow}: the recovery comment on ${label} failed (${r?.err ?? 'no answer'}); the next check tries again`); }
      save();
    }
  };
  return { save, settle, comment };
}

// The issue or ticket a finding was filed as, or commented on, by the filing step's runs: {tracker,
// key} for Jira, {repo, number} for GitHub, or null while it waits.
export function filedAs(runs, findingId) {
  const r = runs.findLast((x) => (x.kind === 'filed' || x.kind === 'commented') && (x.ids ?? []).includes(findingId));
  if (!r) return null;
  if (r.tracker === 'jira' && r.key) return { tracker: 'jira', key: r.key };
  return r.repo && r.number != null ? { repo: r.repo, number: r.number } : null;
}

// watchTick's deps on this machine, for the state folder `dir` (desk-env's stateDir): the findings go
// in its log, the needs-you items in its repo's asks, and a recovery is commented on Jira through
// desk-jira under §3 jira-comment, or on the home repo's GitHub issue under §3 desk-file-findings yes,
// as the filing step posts.
export async function liveWatchDeps(E, dir) {
  const { addAsk, readAsks, removeAsk } = await import('./asks.mjs');
  const asks = E.repoStateOf(dir);
  // The §3 row for filing of this repo, or of the one whose state folder is `at`; one that cannot be read is no.
  const filing = (at = dir) => { try { return at === dir ? E.permission(FILING_ROW) : E.repoPermission(basename(E.repoStateOf(at)), FILING_ROW); } catch { return 'no'; } };
  return {
    flows: FLOWS,
    machineDir: join(homedir(), '.desk-autopilot', 'promises'),
    rows: (asOf) => check(FLOWS, liveContext(E), asOf),
    addFindings: (entries, at = dir) => addFindings(entries, at),
    ask: (text, { flow = null, window = 0, now = Date.now() } = {}) => addAsk(asks, text, now, { settles: 'promise', flow, window }).id,
    // Another repo's item is looked for first, so a folder that has gone is never made again.
    unask: (id, at = dir) => (at !== dir && !readAsks(E.repoStateOf(at)).some((a) => a.id === id) ? false : removeAsk(E.repoStateOf(at), id)),
    asked: (flow, since, at = dir) => readAsks(E.repoStateOf(at)).findLast((a) => a.settles === 'promise' && a.flow === flow && Date.parse(a.at) >= Date.parse(since))?.id ?? null,
    filedAs: (id, at = dir) => filedAs(readRuns(at), id),
    filing,
    comment: async (ref, body) => {
      const F = await import('./desk-findings.mjs');
      if (ref.tracker === 'jira') {
        const { jira } = await F.liveDeps();
        return jira ? jira.comment(ref.key, body) : { ok: false, err: 'desk files in no Jira project from here now' };
      }
      const perm = filing();
      if (perm !== 'yes') return { ok: false, err: `config §3 ${FILING_ROW} is ${perm}, not yes` };
      return F.ghRun(['issue', 'comment', String(ref.number), '--repo', ref.repo, '--body-file', '-'], body);
    },
  };
}

// The machine and repo the checker reads, built from desk-env: what desk-env promises passes check().
// The merge-driver-live row's check: each batch whose ticket PRs wait on the repo's merge driver as its
// queue records them (batches.mjs driverOwed) while no live driver owns it, as { gaps: [{ name, why,
// since }] }. A driver owns a batch while it holds the batch's lock, which the repo's driver points for
// each batch it covers; while the repo's own lock is held, its driver covers every such batch from its
// next sweep, so none is a gap. A batch its last pass found idle is owed none (batches.mjs foundIdle).
// `since`: when the supervisor last found the repo's driver stopped (supervisor.json driver.stopped_at),
// else the last write to its log, else null.
// `batches` [{ name, queue, state }], the standing batch first; `read(queue)`; `grant(q)` (mergeGrant);
// `holder(state, lock?)` (mergeDriverHolder).
export function unownedBatches({ batches, read, grant, holder }) {
  const standing = batches[0]?.state;
  if (!standing || holder(standing, REPO_DRIVER_LOCK) != null) return { gaps: [] };
  const stopped = Date.parse(lastField(join(standing, 'supervisor.json'), 'driver.stopped_at') ?? '');
  let logged = null;
  try { logged = statSync(join(standing, 'merge-driver.log')).mtimeMs; } catch { /* no driver has written one */ }
  const since = Number.isFinite(stopped) ? stopped : logged;
  const gaps = [];
  for (const b of batches) {
    let q;
    try { q = read(b.queue); } catch { continue; /* its own tick says the queue is unreadable */ }
    const prs = driverOwed(b, q, grant(q));
    const name = b.name ? `batch ${b.name}` : 'the standing batch';
    if (prs.length && holder(b.state) == null) gaps.push({ name, why: `${name} has ${prs.join(', ')} to merge and no live merge driver`, since });
  }
  return { gaps };
}

export function liveContext(E) {
  const home = homedir(), src = E.sourceCheckout();
  const origin = src ? spawnSync('git', ['-C', src, 'remote', 'get-url', 'origin'], { encoding: 'utf8' }) : null;
  // This repo's main checkout, whichever worktree desk-env runs in: the folder holding the common git dir.
  const common = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8' });
  const quiet = (fn, or) => { try { return fn(); } catch { return or; } };
  const homeRepo = origin?.status === 0 ? E.ownerRepoFromUrl(origin.stdout.trim()) : null;
  // A flow's ticket is desk's own, read in its home repo's Jira from desk's source checkout, as findings are filed.
  let jira;
  const done = new Map();
  const queueDir = quiet(() => dirname(E.batchPaths(E.repoSlug()).queue), null);
  return {
    dirs: { state: E.stateDir(), desk: E.deskHome(), autopilot: join(home, '.desk-autopilot'), checkout: common.status === 0 ? dirname(common.stdout.trim()) : null, home,
      worktrees: quiet(() => E.worktreesDir(), null), queue: queueDir },
    platform: process.platform, wsl: E.isWSL(), ghRepo: E.ghRepo(),
    homeRepo,
    ticketDone: (key) => {
      if (!done.has(key)) {
        jira ??= quiet(() => jiraFor(E, homeRepo, { dir: src }), null) ?? false;
        const r = jira ? quiet(() => jira.category(key), null) : null;
        done.set(key, r?.ok && r.out ? r.out === 'done' : null);
      }
      return done.get(key);
    },
    row: (id) => quiet(() => E.rowValue(id).value, null),
    list: (id) => quiet(() => E.configValues(id), null),
    machine: (k) => quiet(() => E.machineValue(k), null),
    perm: (k) => quiet(() => E.permission(k), 'no'),
    lever: (k) => quiet(() => E.leverOn(k), false),
    // The words for the hold set on purpose that keeps ticket `key`'s spawn from starting in batch `b`
    // (null: the standing batch), else null.
    spawnHeld: (b, key) => quiet(() => spawnHeld(readSettledAt(E.batchPaths(E.repoSlug(), b).queue), key), null),
    live: {
      unownedBatches: () => {
        try { return unownedBatches({ batches: listBatches(), read: readSettledAt, grant: (q) => E.mergeGrant(q), holder: E.mergeDriverHolder }); }
        catch (e) { return { error: `the batches could not be read: ${String(e?.message ?? e).split('\n')[0]}` }; }
      },
      archiveGaps: () => modelsGaps(archiveGaps),
      arenaGaps: () => modelsGaps(arenaGaps),
    },
  };
}
function modelsGaps(read) {
  try { return read(); } catch (e) { return { error: `the Models data could not be read: ${String(e?.message ?? e).split('\n')[0]}` }; }
}
