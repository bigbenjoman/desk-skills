#!/usr/bin/env node
// The one definition of "green" (desk-config.md, Rules: "Green means one thing everywhere"), and the
// merge-hold test, shared by merge-driver.sh and desk-clearance's clearance-state.mjs so the two can
// never disagree about whether a PR may merge.
//
// Green, on the exact head commit being merged:
//   1. every §4 Required check completed with success, or skipped as branch protection counts it
//      (neutral or absent does not count);
//   2. no other check failed, errored, timed out, was cancelled, or is still queued or running,
//      unless §4 Advisory checks names it or its workflow (isAdvisory); and no workflow run for that
//      commit is still in flight, but one a newer completed run of its workflow for the same event
//      superseded (supersededRun),
//      or a newer passing run of another trigger event left with no job to report (staleCrossEvent);
//   3. at least one check completed with success.
// The merge is then pinned to that commit with `--match-head-commit <sha>`. Every desk merge path (the
// merge driver and a session through `gate.mjs pr`, desk-clearance through evaluateGate) also waits for
// each §4 Merge extra checks check to complete with success on that commit, and none arms GitHub's
// auto-merge while that row names a check (autoMergeHold): auto-merge waits only for required checks.
//
// Library:
//   evaluateGate(checks, { required, advisory, runs, untriggered, extra, offline, jobsOf, readyAt, onReady }) -> { state, reasons, failing, pending, succeeded, untriggered, offline, repairState }
//   draftSkipped(check, readyAt)  a required check skipped in a run from before the PR was marked ready
//   readReadyAt(repo, n)     when PR n was last marked ready (ISO), or null; throws when unread
//   runsOnReady(check, workflows)  whether marking a PR ready starts a run reporting that check
//   draftSkips(names, workflows)  those of the named checks whose jobs the workflows skip on a draft PR
//     checks: normalised { name, status: 'queued'|'in_progress'|'completed', conclusion, runId }
//     state:  'pass' | 'fail' | 'pending' | 'absent'
//   autoMergeHold({ required, extra }) -> why auto-merge is never armed, naming the §4 Merge extra checks
//     branch protection does not require, or null when there are none
//     offline: offlineQueued's checks, still pending but named "<check>" queued on an offline runner
//     since <time>; repairState: the state with them (and their runs) left out, which a red-base
//     repair merges on (merge-driver.sh)
//   offlineQueued(checks, { required, advisory, extra, jobOf, now }) -> [{ name, runId, jobId, labels, since }]
//     the checks no §4 row names that have sat queued, never started, on a self-hosted runner for
//     OFFLINE_RUNNER_MS; jobOf(jobId) -> the Actions job ({ status, labels, created_at }) or null
//   offlineRecord(seen, { at }) the runners those checks wait on, one per label set with the runs
//     queued on it, as the driver keeps them in <state>/offline-runners.json (OFFLINE_FILE) for
//     needs-you's one item per runner (base-red.mjs liveOffline reads it back)
//   untriggeredChecks(required, base, workflows, { branch }) -> { <check>: <why> } the required checks
//     no workflow runs on a PR into base from branch (its trigger filters), for evaluateGate's `untriggered`
//   staleTriggers(untriggered, base, { branch, atBase, atDefault, defaultBranch }) -> { untriggered, behind, reopen }
//     that map split by whether the base's or the default branch's copy of the workflows runs each check
//   baseUntriggered(required, base, { branches, atBase, atDefault, defaultBranch }) -> { <check>: <why> }
//     at a batch's admission, the required checks no copy runs on PRs into base from those branches
//   admissionRefusal(base, { required, branches, defaultBranch, repo, run, cache }) -> why or null
//     that check against the workflows on GitHub, worded as a refused epic admission or batch start
//   readWorkflows({ repo, ref, run, cache }) -> [{ file, text }] the repo's .github/workflows at ref,
//     read once per commit where `cache` (workflowsCache(E.cacheDir)) is given
//   refCommit(repo, ref) -> sha or null   a branch's tip on origin, by git ls-remote
//   normaliseRollup(nodes)   statusCheckRollup / GraphQL context nodes -> checks
//   parseHolds(items)        §4 Merge holds items `<glob>[#<key>]: <why>[; desk checks: <handler id>]`
//                            -> [{ glob, path, key, why, handler, refused }]
//   holdNeedsPerson(why)     true where a hold's reason names a step only a person takes (an ask
//                            class, an approval, a change to the checks, or `person only`)
//   holdKind(hold)           'check' (it names a hold check desk ships), 'refused' (its check part is
//                            command text or an id desk does not ship), 'person', or 'agent' (a check
//                            with no handler)
//   agentLast(holds)         the holds with every 'agent' one after the rest, the row's order otherwise
//   readPrChanges({ repo, n, base, head, run, git, sleep }) -> the PR's changes [{ status, path, from }]
//                            from gh, retried after each FILES_RETRY_MS wait, else from git's diff since the
//                            merge base; throws when neither reads
//   changedFiles(changes)    -> those changes as paths, both sides of a rename
//   localChanges({ base, git }) -> the same for HEAD against its merge base with origin/<base>
//   designFiles(changes, dir) -> the files under dir the changes add or change (a delete-only diff gives none)
//   designCheck(changes, dir, { tracked, published }) -> { files, legacy, fixes }: those files outside the
//                            folders the default branch tracks (refused), the tracked folders changed
//                            (legacy, passed), and per refused folder its fix (`git rm -r --cached
//                            <folder>` for a published design unpacked there, else `desk-design publish
//                            <folder>` then that git rm); `published` a Set or a function read lazily
//   trackedDesignFolders({ dir, ref, git }) / readTrackedDesignFolders({ repo, dir, branch, run, git })
//                            -> the paths directly under dir a ref (origin's branch, by gh then git) tracks
//   publishedDesignNames({ git }) -> the design names on refs/desk/designs
//   designRefusal(files, dir, fixes) / designLegacyNote(legacy) -> the refusal and the legacy line
//   matchHolds(files, holds, contents) -> [{ glob, why, handler, files }]
//   personHolds(held, routinePerm) -> those holds that leave the merge to a person (§3 merge-hold-routine)
//   readKeyedFiles({ repo, base, head, files, holds, run }) -> contents, for the `#<key>` holds
//   codeOwnerHolds(held, { repo, base, merger, run }) -> { held, satisfied }: a code-owner hold whose
//     every held file the base's CODEOWNERS gives to `merger` alone is satisfied
//   parseFlaky(items)        §4 Known flaky checks items `<check>: <glob> [<glob>…]` or `<check>: <file> > <test>`
//                            -> { flaky: [{ name, paths, test? }], errors }
//   flakyWaiver(checks, { required, advisory, runs, extra, flaky, files, notes, jobsOf }) -> null | { applies, reason, checks, hits, lines, tests }
//   failureNotes(notes)      a job's failure annotations, exit-code lines aside -> [{ path, title, message }]
//   notesIn(checks)          (failing check) -> the error_notes the pass kept on its runs, or undefined
//   parseStateChecks(items)  §4 State checks items `<check>[: verdict|approval]` -> { checks: [{ name, kind }], errors }
//   stateFailing(failing, stateChecks[, lineOf]) -> the failing checks that are state checks, each with its
//                            kind (an approval one whose error line is staleVerdict's or countedIn's takes verdict)
//   failureLines(notes)      a job's annotations -> every error its run gave, in order
//   jobAnnotations(repo, jobId) -> a job's annotations read from GitHub; undefined when they cannot be read
//   failureMessages(repo, jobId) -> failureLines read from GitHub; undefined when they cannot be read
//   runnerFault(notes, job)  a red job the runner killed or lost rather than its code -> why, or null
//   failureMessage(repo, jobId) -> the first of them; undefined when they cannot be read
//   approvalFiles(line)      an error line asking for an approval for protected files -> { files, more }, or null
//   staleVerdict(line)       an error line saying the review verdict is missing, stale or in a form it cannot read
//   uncleanVerdict(line)     an error line saying the review verdict there is not clean, counting nothing countedIn reads
//   countedIn(line)          the findings and gaps an error line counts as open -> { findings, gaps, p0?, p1?, p2? }, or null
//   reviewFrom(line)         the account an error line says a review is missing from, or null
//   skippedOnly(checks)      every check finished, at least one was skipped, and the rest passed
//   isBot(author)            a PR author, reviewer or commenter ({ login, __typename? }) that is a bot
//   isHuman(author, self)    one that is neither a bot nor `self` (a login or a list of them)
//   loginIn(login, logins)   whether a login is one of a login, a comma-separated list or an array
//   PENDING_LIMIT_MS         how long a check may stay pending before it is taken as stuck
//   OFFLINE_RUNNER_MS        how long a check may sit queued on a self-hosted runner before its runner is offline
//   since(ms)                a span as "4m", "3h 24m" or "3d 4h" (desk-q's ages, the pass's stuck-check log)
//
// CLI (merge-driver.sh):
//   node gate.mjs pr <number> [--repo owner/name] [--merger <login>] [--files-cache <file>]
//     (the PR's file list kept in <file> by head SHA, prFilesAt)   one JSON object: title, sha, base,
//     head, mergeState, reviewDecision, gate (as above, plus failedRuns: run ids of failing non-advisory
//     checks that are not §4 State checks, failedJobs: [{ runId, jobId, name }] for the one in a run that
//     also holds a failing state check, rerun by job instead, and stateFailing: the failing state checks,
//     each { name, kind, listed?, runId, jobId, startedAt, why, rerunWith? } with why the first error its
//     run annotated, or null),
//     holds (each { glob, why, handler, approval: holdWantsApproval, files, count }), holdsMet (the code-owner holds `merger` alone
//     owns, so not holding it),
//     defaultBranch (§0), holdsApply (the PR's base is that branch, so its holds hold it),
//     autoMergeHold (autoMergeHold's why, or null: a session arms no auto-merge and the driver disarms one),
//     waiver (flakyWaiver's verdict, with the failing run ids of the checks it would waive),
//     read (`mirror` where the PR was the GitHub mirror's copy, mirror/reads.mjs, else `live`; with mirror
//     reads on, a copy too old to decide on exits 1 as unread, and a fresh one is asked of the mirror),
//     designDir, designFiles (the driver merges none on any base), designLegacy (the folders §0 Default
//     branch still tracks that the PR changes, which do not hold it), designFixes and designRefusal (the
//     refusal naming each file and each folder's fix, or null);
//     or, when §4 Merge holds or a design directory are set and neither gh nor git gives the files (or,
//     for design files, the folders the default branch tracks),
//     only { number, sha, base, autoMerge, holdsApply, designUnchecked, autoMergeHold, unevaluated: why }
//   node gate.mjs may-arm [<number> [--merge] [--repo owner/name]]   exit 0 where a session may arm GitHub's auto-merge, or 3 with
//     autoMergeHold's why on stderr: desk-ticket Stage 7's arming command runs it before `gh pr merge
//     --auto`. Given PR <number>, it also refuses (3, the why on stderr) where that PR is a batch's open
//     promotion or epic PR, in DESK_QUEUE's batch or any live batch of the repo (desk-env repoQueueFiles), that batch-state.mjs promotionReadiness
//     does not call ready: the merge driver disarms the same PR on the same answer; and (3 too) where its
//     clean review ran with no Codex seat in a repo Codex reviews (seatHold). --merge asks that alone, for a
//     session's own merge, which none of the rest is about. 1 where the PR's reviews, or whether Codex reviews
//     the repo, cannot be read, and where --repo names a repo this checkout is not
//   node gate.mjs design-files <number> [--repo owner/name] | design-files --local [--base <branch>]
//     the PR's (or HEAD's, against origin/<base>, §0 Default branch by default) files under §2 Design
//     canvases directory it adds or changes outside the folders §0 Default branch tracks: each printed,
//     with the fix for each folder on stderr, and exit 3; none (or the row `none`) exit 0, naming on
//     stderr each legacy folder (one the default branch still tracks) the diff changes
//   node gate.mjs held <number> [--repo owner/name] [--merger <login>] [--files-cache <file>] [--any-base]
//     one JSON object { head, base, holds: [{ glob, why, files }] }: the holds the PR's files fall under
//     that leave its merge to a person, read as `pr` reads them; none on a PR into any base but §0 Default
//     branch without --any-base, for a PR no ticket owns, whose holds apply on every base
//   node gate.mjs holds <file-with-paths>          print each matching hold as `<glob>\t<why>\t<n files>`
//     (with no diff to read, a `#<key>` hold on a listed file holds)
//   node gate.mjs hold-kind [<item>…]             print `<kind>\t<item>` (holdKind) for each item given,
//     else for each §4 Merge holds item
//   node gate.mjs flaky                            print each known flaky check as `<check>\t<globs>`, and
//     `\t<test>` after an item naming one test;
//     exit 1 naming the row when it does not parse
//   node gate.mjs state                            print each §4 State check as `<check>\t<kind>`;
//     exit 1 naming the row when it does not parse
//   node gate.mjs why <job id> [--repo owner/name] print the first failure the job annotated, as `pr`
//     gives a state check's why (nothing when it has none); exit 1 when its annotations cannot be read
//   node gate.mjs decide <gate> [--dry] | undo <gate>   a phase gate, decided or its admit undone
//     (phase-gate.mjs, which holds that logic)
//   node gate.mjs offline-record <state dir> <seen file> [--keep] [--replace-base <branch>] [--keep-base <branch>]… [--keep-batch] [--drop <pr>]  write
//     <state>/offline-runners.json from the driver's loop: <seen file> holds one gate.offline entry per
//     line, each with its `pr` (and the light loop's `base`); none removes the record. --keep, for a loop
//     that read only some PRs: its entries are added to the record's runs, which stay, but those of the
//     --replace-base branch, which a light loop that read every PR into it replaces. --keep-base with
//     --keep, a light loop's: only the runs of the bases named stay, and the batch loop's (no base) only
//     with --keep-batch, so a base or batch no loop runs any more is not kept fresh by another's. --keep-base,
//     without --keep: a batch loop's full read, which keeps only the runs of each light loop's base it names. --drop: a PR that merged, whose runs go
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { parseWorkflow, branchEvents, checkNameOf, checkIsJob, textOf, tokens } from './desk-ci.mjs';
import { ASK_TERMS } from './decisions.mjs';
import { cutText } from './cut-text.mjs';
import { openCache } from './read-cache.mjs';
import { sleepSync } from './dir-lock.mjs';
import { execGit, originIs, lsRemoteTip } from './remote-git.mjs';
import { gateListsOf, parseFlaky,parseStateChecks, STATE_KINDS, DEFAULT_STATE_CHECKS, parseHolds, CHECK_MARK, NO_REASON, designDirOf } from './config-schema.mjs';
import { REGISTRY, holdCheckIds } from './host-actions.mjs';
import { ghTime } from './gh-time.mjs';
import { lowered, selfHosted } from './offline-runners.mjs';

export const FAILED = new Set(['failure', 'error', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale']);
// A preview deploy's check, by its name, matched case-insensitively: rerun.sh takes a preview-build unit
// before rerunning one, and the pass frees the unit once they finish (pass/pr-status.mjs). Written to
// read the same as a POSIX extended regex (grep -iE) and a JavaScript RegExp.
export const PREVIEW_CHECK = '(^|[^a-zA-Z0-9])(vercel|netlify|preview)([^a-zA-Z0-9]|$)';
// How long a check may stay queued or running before it is taken as stuck: GitHub Actions' default
// job timeout-minutes (360), past which a job that is still running has lost its runner.
export const PENDING_LIMIT_MS = 6 * 60 * 60 * 1000;
// How long a check may sit queued, never started, on a self-hosted runner before that runner is taken
// as offline: a runner that is up takes a queued job within minutes, and a red base's repair
// has 60 minutes before its deadline.
export const OFFLINE_RUNNER_MS = 20 * 60 * 1000;
export const OFFLINE_FILE = 'offline-runners.json';
// A time as "2026-12-01 01:10Z", the minute in UTC.
export const utcMinute = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? String(t) : `${d.toISOString().slice(0, 16).replace('T', ' ')}Z`; };
// A span as "4m", "3h 24m" or "3d 4h", from since.mjs, re-exported for this module's readers.
export { since } from './since.mjs';
// A required check passes as branch protection passes it: success, or a job its workflow skipped by
// `if:`. A head whose every check was skipped still fails clause 3 (no success).
const REQUIRED_PASS = new Set(['success', 'skipped']);
// Whether a normalised check (normaliseCheck) passes a required check: completed, success or skipped.
export const requiredPasses = (c) => c?.status === 'completed' && REQUIRED_PASS.has(c.conclusion);
const lc = (s) => String(s ?? '').toLowerCase();

// The services that comment on PRs under a login of their own. A personal-token bot goes here too,
// for desk-clearance and the pass alike.
export const BOT_LOGINS = new Set(['github-actions', 'vercel', 'chromatic', 'codecov', 'dependabot', 'renovate']);
export const isBot = (a) => !a?.login || a.__typename === 'Bot' || /\[bot\]$/.test(a.login) || BOT_LOGINS.has(lc(a.login));
// Whether `login` is one of `logins`: one login, a comma-separated list of them, or an array, in any case.
export const loginIn = (login, logins) => !!lc(login)
  && (Array.isArray(logins) ? logins : String(logins ?? '').split(',')).some((l) => lc(l).trim() === lc(login));
// Whether PR `p` ({ author, headRefName }, as gh prints them) is desk's work on `branch`: opened by one of
// desk's `logins`, wherever its branch, since a cloud session names its own; or on `branch`, unless a
// person other than them opened it. gh gives an app's PR `author.is_bot`, where GraphQL gives `__typename`.
export const deskOpened = (p, branch, logins) => loginIn(p.author?.login, logins)
  || (!!branch && p.headRefName === branch && (!logins || isBot({ login: p.author?.login, __typename: p.author?.is_bot === true ? 'Bot' : undefined })));
// A person other than `self` (a login or a list of them, as loginIn takes; with none, every person counts).
export const isHuman = (a, self) => !isBot(a) && !loginIn(a.login, self);

// One check or status context, whatever API it came from, to { name, status, conclusion, runId }.
//   CheckRun (GraphQL / gh --json statusCheckRollup): name, status, conclusion, detailsUrl
//   StatusContext: context, state (SUCCESS FAILURE ERROR PENDING EXPECTED)
//   gh pr checks --json: name, state, bucket (pass fail pending skipping cancel)
export function normaliseCheck(c) {
  const name = c.name || c.context || '';
  const runId = /\/actions\/runs\/(\d+)/.exec(c.detailsUrl || c.link || c.targetUrl || '')?.[1] ?? null;
  if (c.bucket) {
    const b = lc(c.bucket);
    if (b === 'pending') return { name, status: 'in_progress', conclusion: null, runId };
    const conclusion = { pass: 'success', fail: 'failure', skipping: 'skipped', cancel: 'cancelled' }[b] ?? b;
    return { name, status: 'completed', conclusion, runId };
  }
  if (c.context !== undefined && c.state !== undefined && !c.status) {
    const s = lc(c.state);
    if (s === 'pending' || s === 'expected') return { name, status: 'in_progress', conclusion: null, runId };
    return { name, status: 'completed', conclusion: s, runId };
  }
  const status = lc(c.status);
  if (status && status !== 'completed') return { name, status: status === 'queued' ? 'queued' : 'in_progress', conclusion: null, runId };
  return { name, status: 'completed', conclusion: lc(c.conclusion) || null, runId };
}
export const normaliseRollup = (nodes) => (nodes || []).filter((n) => n && (n.name || n.context)).map((n) => ({
  ...normaliseCheck(n), workflow: n.workflowName ?? null, startedAt: n.startedAt ?? null, completedAt: n.completedAt ?? null,
  jobId: /\/job\/(\d+)/.exec(n.detailsUrl ?? '')?.[1] ?? null,
  // A status context's own words (a deploy service's "Deployment has failed"): its only error line.
  ...(n.description ? { description: String(n.description) } : {}),
}));

// The latest run of each check. GitHub's merge box may still show a re-run attempt of an older run as
// the check's state; desk judges by the run created last.
// statusCheckRollup keeps EVERY check run on the head commit, so a check that failed and then passed
// in a later workflow run (a PR closed and reopened, a new pull_request event) appears twice. Counting
// the old failure kept a green PR red, and listed the superseded run for a rerun, which replays the
// old event payload and fails again. Grouped by workflow and name; the run created last wins, by its
// run id, which GitHub gives in creation order: a re-run attempt of an older run replays that run's
// event and finishes later, but never outranks a run created after it. Within one run the latest
// attempt wins: the newest start, a check not yet started (queued) newer than any that has. Checks
// with no run id (status contexts, external apps) are kept as they are: GitHub already reports only
// the latest state of a status context.
export function latestPerCheck(checks) {
  const keep = [];
  const best = new Map();
  const when = (c) => (c.status === 'queued' && !c.startedAt ? Infinity : Date.parse(c.startedAt ?? '') || 0);
  const newer = (a, b) => Number(a.runId) !== Number(b.runId) ? Number(a.runId) > Number(b.runId) : when(a) > when(b);
  for (const c of checks) {
    if (!c.runId) { keep.push(c); continue; }
    const k = `${c.workflow ?? ''}\u0000${c.name}`;
    const cur = best.get(k);
    if (!cur || newer(c, cur)) best.set(k, c);
  }
  return [...keep, ...best.values()];
}

// gh writes a time GitHub has not set as the zero time, 0001-01-01 (gh-time.mjs, shared with mirror/shadow.mjs).
export { ghTime };
// A PR's statusCheckRollup as its pr_status keeps the checks (pass.mjs readPrStatus): the latest run of each.
export const statusChecks = (rollup) => latestPerCheck(normaliseRollup(rollup)).map((c) => ({ name: c.name, workflow: c.workflow ?? null, status: c.status, conclusion: c.conclusion,
  started: ghTime(c.startedAt), completed: ghTime(c.completedAt), runner: c.status !== 'queued', runId: c.runId ?? null, jobId: c.jobId ?? null,
  ...(c.runId == null && c.description ? { description: cutText(c.description, 300) } : {}) }));
// The checks failed on their latest run, each as `<workflow> / <name>`, from normaliseRollup's checks:
// what `gate.mjs pr` reports as `checksFailed`, and what the merge's confirming read (gh-confirm.mjs)
// counts as already failed when the verdict was reached. failedLatest gives those checks themselves, which
// the confirming read before a rerun (gh-confirm.mjs beforeWrite) also matches by their bare name.
export const failedLatest = (checks) => latestPerCheck(checks).filter((c) => c.status === 'completed' && FAILED.has(c.conclusion));
export const failedChecks = (checks) => failedLatest(checks).map((c) => (c.workflow ? `${c.workflow} / ${c.name}` : c.name));
// The `required` checks every latest run of which passed, by name: what `gate.mjs pr` reports as
// `checksPassed`, and what the merge's confirming read finds queued or running again.
export const requiredPassed = (checks, required) => required.filter((n) => { const runs = latestPerCheck(checks).filter((c) => c.name === n); return runs.length > 0 && runs.every(requiredPasses); });

// Whether workflow run `r` (as readRuns lists it) is superseded: a run of the same workflow at the same
// commit, for the same event, created after it (a higher run id, which GitHub gives in creation order) has
// completed. Only the same event: a newer run of another trigger (a review or label event whose jobs are
// all skipped) completes at once while the PR's own run is still to come, and its skipped checks already
// stand in for that run's in latestPerCheck, so this run is then all that holds the PR. Such a
// run still listed as queued or in progress holds nothing: its checks give way to the newer run's in
// latestPerCheck, and GitHub can leave an old run listed so for good (an Actions outage's queued runs,
// which it then refuses to cancel as completed). A run with no id is never superseded. A newer run of
// another event passes it over only as staleCrossEvent allows.
export function supersededRun(r, runs) {
  const id = Number(r?.databaseId);
  if (!Number.isFinite(id)) return false;
  const wf = r.workflowName || r.name;
  return (runs ?? []).some((o) => (o.workflowName || o.name) === wf && (o.event ?? null) === (r.event ?? null)
    && Number(o.databaseId) > id && lc(o.status) === 'completed');
}

// Whether workflow run `r` (as readRuns lists it), still queued or in progress, is a stale run another
// trigger event's run has passed over: a run of the same workflow at the same commit, for
// another event, created after it (a higher run id, which GitHub gives in creation order), completed
// with success, and `r` has no job left to report. desk's gate workflow runs on both pull_request and
// pull_request_review, so a review's passing run can sit beside the PR's own run that GitHub left
// listed as queued or in progress. jobsOf(runId): that run's latest jobs, as GitHub's run jobs endpoint
// lists them, or null when they cannot be read. A job can still report unless it is completed (queued,
// in_progress, waiting, requested, pending all can); a run that lists no job has none left to report.
// Held when: the jobs cannot be read, or not all; `r` is in any other status (waiting,
// requested, pending: a run held for approval or a concurrency group starts later); the newer run
// skipped or failed; the newer run is of the same event (supersededRun's); or either run has no event or id.
const STALE_RUN = new Set(['queued', 'in_progress']);
export function staleCrossEvent(r, runs, jobsOf = () => null) {
  const id = Number(r?.databaseId);
  if (!Number.isFinite(id) || !STALE_RUN.has(lc(r.status)) || !r.event) return false;
  const wf = r.workflowName || r.name;
  const passed = (runs ?? []).some((o) => (o.workflowName || o.name) === wf && o.event && o.event !== r.event
    && Number(o.databaseId) > id && lc(o.status) === 'completed' && lc(o.conclusion) === 'success');
  if (!passed) return false;
  let jobs;
  try { jobs = jobsOf(r.databaseId); } catch { return false; }
  return Array.isArray(jobs) && jobs.every((j) => lc(j?.status) === 'completed');
}

// An open promotion PR as `gh pr list --json isDraft,mergeable,mergeStateStatus,statusCheckRollup` gives
// it, as its unpromoted record holds it: { state, failing? }. `state` is conflicting (it cannot merge into
// its base), red (the latest run of a check failed), draft or open, in that order, so a draft that conflicts
// or fails a check is not read as waiting for review; `failing` names the failed checks. Only draft and
// open count as a promote answered (needs-you).
export function promotionStatus(p) {
  const failing = [...new Set(latestPerCheck(normaliseRollup(p?.statusCheckRollup)).filter((c) => FAILED.has(c.conclusion)).map((c) => c.name))];
  const conflicting = p?.mergeable === 'CONFLICTING' || p?.mergeStateStatus === 'DIRTY';
  const state = conflicting ? 'conflicting' : failing.length ? 'red' : p?.isDraft ? 'draft' : 'open';
  return { state, ...(failing.length ? { failing } : {}) };
}

// Every check finished, at least one was skipped and the rest passed: on a draft, that is CI that
// does not run there (a workflow that skips drafts), not a check to fix. Undrafting it runs them.
export function skippedOnly(allChecks) {
  const checks = latestPerCheck(allChecks ?? []);
  return checks.some((c) => c.conclusion === 'skipped') && checks.every(requiredPasses);
}
export const SKIPPED_ON_DRAFT = 'CI does not run on a draft, so its checks were skipped';
// What a draft marked ready over checks skipped on it is recorded with (undraft.mjs undraftCall).
export const READY_STARTS_CI = `${SKIPPED_ON_DRAFT}; the merge waits on the runs marking it ready starts`;

// ---- Workflow triggers -------------------------------------------------------------------------
// A required check that never reported may be one its workflow never runs on the PR's base: a workflow
// filtered to `pull_request: branches: [main]` reports nothing on a PR into a feature base, so no
// re-run can help. The workflow is read with desk-ci.mjs's scanner (branchEvents). Anything it cannot
// read counts as running everywhere, so the gate never blames a trigger it did not read.

// GitHub's branch filter patterns: `*` stops at `/`, `**` does not, `+` and `?` repeat the character
// before them, and a later `!pattern` takes back what earlier ones matched. A pattern that does not
// compile counts as matching.
const branchRe = (p) => new RegExp(`^${p.replace(/[.^${}()|\\]/g, '\\$&').replace(/\*\*|\*/g, (m) => (m === '**' ? '.*' : '[^/]*'))}$`);
export function branchMatches(patterns, branch) {
  let hit = false;
  for (const p of patterns ?? []) {
    const neg = p.startsWith('!');
    let re;
    try { re = branchRe(neg ? p.slice(1) : p); } catch { return true; }
    if (re.test(branch)) hit = !neg;
  }
  return hit;
}
const filterHits = (e, ref) => (e.branches ? branchMatches(e.branches, ref) : e.ignore ? !branchMatches(e.ignore, ref) : true);
const filterText = (e) => (e.branches ? `only into ${e.branches.join(', ')}` : `except into ${e.ignore.join(', ')}`);
// Whether a workflow may report on a PR into `base` from `branch`. pull_request_target takes its
// trigger from the base branch's copy, not the head's read here, and a push to the PR's branch reports
// on its head too (with no branch to test, any filtered push counts).
const mayRun = (t, base, branch) => !t || t.called || t.events.some((e) => e.unread || e.event === 'pull_request_target'
  || (e.event === 'pull_request' && filterHits(e, base))
  || (e.event === 'push' && (branch == null ? true : filterHits(e, branch))));

// The required checks no workflow runs on a PR into `base`, as { <check>: <why> }. workflows: [{ file,
// text }] at the PR's head; branch: its head branch, for push triggers. A check is a workflow's when
// one of its jobs reports under that name (desk-ci.mjs checkIsJob). One that no readable workflow
// reports (an app's, a status context) is left out, since nothing here says it will not run, and so is
// every check when a workflow does not read.
const readCopy = (workflows) => (workflows ?? []).map((w) => { const wf = parseWorkflow(String(w.text ?? '')); return { file: w.file, on: branchEvents(wf.on), names: wf.jobs.map(checkNameOf) }; });
const ownersOf = (read, n) => read.filter((w) => w.names.some((name) => checkIsJob(n, name)));
export function untriggeredChecks(required, base, workflows, { branch = null } = {}) {
  let read;
  try { read = readCopy(workflows); } catch { return {}; }
  const out = {};
  for (const n of required ?? []) {
    const own = ownersOf(read, n);
    if (!own.length || own.some((w) => mayRun(w.on, base, branch))) continue;
    const how = own.map((w) => {
      const prs = w.on.events.filter((e) => e.event === 'pull_request');
      return `${w.file} ${prs.length ? `runs on pull requests ${prs.map(filterText).join(', or ')}` : 'has no pull_request trigger'}`;
    });
    out[n] = `never runs on PRs into ${base} (workflow trigger: ${how.join('; ')})`;
  }
  return out;
}

// Whether marking a PR ready starts a run that reports check c (a normalised check): a workflow
// reporting it whose pull_request trigger names ready_for_review in its types (GitHub's default types
// do not). With no workflow read, or one that does not read, it counts as starting one, and so does an
// Actions check (one naming its run) no workflow read reports, since its file is the one left unread;
// an app's check, with no run, as not.
export function runsOnReady(c, workflows) {
  let read;
  try { read = readCopy(workflows); } catch { return true; }
  if (!read.length) return true;
  const own = ownersOf(read, c.name);
  if (!own.length) return !!c.runId;
  return own.some((w) => !w.on || w.on.events.some((e) => e.unread
    || ((e.event === 'pull_request' || e.event === 'pull_request_target') && (e.types ?? []).includes('ready_for_review'))));
}

// The checks of `names` that the workflows skip on a draft PR: every job reporting one has an `if:` that
// wants the PR out of draft, or needs a job that has (GitHub skips a job whose need was skipped, unless
// its `if:` calls a status function). None for a check no workflow read reports, or where one does not read.
const NOT_DRAFT = /!\s*\(?\s*github\.event\.pull_request\.draft\b|\bgithub\.event\.pull_request\.draft\s*(?:!=\s*true|==\s*false)\b/;
const RUNS_PAST_SKIP = /\b(?:always|cancelled|failure)\s*\(/;
export function draftSkips(names, workflows) {
  let read;
  try { read = (workflows ?? []).map((w) => parseWorkflow(String(w.text ?? '')).jobs); } catch { return []; }
  const skips = (job, jobs, seen = new Set()) => {
    if (seen.has(job.id)) return false;
    seen.add(job.id);
    const cond = textOf(job.keys.if);
    if (NOT_DRAFT.test(cond)) return true;
    return !RUNS_PAST_SKIP.test(cond) && tokens(textOf(job.keys.needs)).some((id) => jobs.some((j) => j.id === id && skips(j, jobs, seen)));
  };
  return (names ?? []).filter((n) => {
    const own = read.flatMap((jobs) => jobs.filter((job) => checkIsJob(n, checkNameOf(job))).map((job) => skips(job, jobs)));
    return own.length > 0 && own.every(Boolean);
  });
}

// A pull_request run takes its workflow from the merge of head into base, so a check the head's copy
// never runs on the base may still run once the base has the trigger. Of untriggeredChecks's map, at
// the head: `reopen` the checks the base's own copy runs (no pull_request event came since the base
// gained the trigger, so closing and reopening the PR starts them), `behind` those only the default
// branch's copy runs (the base is behind it, so syncing the base and then reopening starts them), and
// `untriggered` the rest, a change to the workflow. A copy that does not read counts as running nothing.
export function staleTriggers(untriggered, base, { branch = null, atBase = [], atDefault = [], defaultBranch = 'main' } = {}) {
  const copy = (wfs) => { try { return readCopy(wfs); } catch { return []; } };
  const b = copy(atBase), d = base === defaultBranch ? [] : copy(atDefault);
  const runs = (read, n) => { const own = ownersOf(read, n); return own.length > 0 && own.some((w) => mayRun(w.on, base, branch)); };
  const out = { untriggered: {}, behind: {}, reopen: {} };
  for (const [n, why] of Object.entries(untriggered ?? {})) {
    if (runs(b, n)) out.reopen[n] = `has not reported, though ${base}'s copy of its workflow now runs it: no pull_request event has come since, so closing and reopening the PR starts it`;
    else if (runs(d, n)) out.behind[n] = `has not reported because ${base} is behind ${defaultBranch}, whose copy of its workflow runs it on PRs into ${base}: syncing ${base} with ${defaultBranch} and reopening the PR starts it`;
    else out.untriggered[n] = why;
  }
  return out;
}

// Before a batch on `base` starts: the required checks neither the base's nor the default branch's
// copy of the workflows runs on a PR into base from any of `branches`, as { <check>: <why> }. A child's
// head is cut from the base, so the base's copy stands in for it; one only the default branch's copy
// runs is left to the base sync. A check either copy reads no workflow for is left out: an unread
// workflow counts as running, so a failed read never refuses a batch.
export function baseUntriggered(required, base, { branches = [], atBase = [], atDefault = [], defaultBranch = 'main' } = {}) {
  let d = null;
  if (base !== defaultBranch) { try { d = readCopy(atDefault); } catch { return {}; } }
  const out = {};
  for (const branch of branches.length ? branches : [null]) {
    const atHead = untriggeredChecks(required, base, atBase, { branch });
    for (const [n, why] of Object.entries(staleTriggers(atHead, base, { branch, atBase, atDefault, defaultBranch }).untriggered)) {
      if (!d || ownersOf(d, n).length) out[n] = why;
    }
  }
  return out;
}

// Why no child PR into `base` could ever go green, or null: baseUntriggered over the workflows the base
// and the default branch hold on GitHub, as the line a refused admission or batch start prints. Both
// epic paths ask it before any worker starts: batch.mjs start (no child branch yet) and startEpic once
// its children are triaged. run and cache: as readWorkflows takes them.
export function admissionRefusal(base, { required = [], branches = [], defaultBranch = 'main', repo, run = gh, cache = null } = {}) {
  if (!required.length || !repo) return null;
  const at = (ref) => readWorkflows({ repo, ref, run, cache });
  const never = baseUntriggered(required, base, { branches: [...new Set(branches)], atBase: at(base), atDefault: base === defaultBranch ? [] : at(defaultBranch), defaultBranch });
  const names = Object.keys(never);
  if (!names.length) return null;
  return `${names.length === 1 ? 'a required check does' : 'required checks do'} not run on PRs into ${base}, so no child PR could go green: ${names.map((n) => `"${n}" ${never[n]}`).join('; ')}. Add ${base} (or a pattern such as feat/**) to the pull_request branches of ${names.length === 1 ? 'that workflow' : 'those workflows'}, then admit the epic again`;
}

// A commit's workflow files never change, so readWorkflows keeps them this long: long only so that the
// cache file does not grow for ever.
const WORKFLOWS_TTL_MS =30 * 24 * 60 * 60 * 1000;
const COMMIT = /^[0-9a-f]{40}$/i;
// The cache readWorkflows keeps in the directory dir() names (desk-env cacheDir), or one that keeps
// nothing when it names none or throws.
export function workflowsCache(dir) {
  let d = null;
  try { d = dir(); } catch { /* no state dir: nothing kept */ }
  return openCache(d ? join(d, 'workflows.json') : null);
}

// The commit `ref` names: itself when it is a full SHA, else the tip of that branch on origin, read with
// git ls-remote rather than a GitHub API call, and only where this checkout's origin is `repo`. Null
// when it cannot be read. url and git: originIs's and lsRemoteTip's, for tests.
export function refCommit(repo, ref, { url, git } = {}) {
  if (COMMIT.test(String(ref))) return String(ref).toLowerCase();
  return originIs(repo, url) ? lsRemoteTip(ref, git)?.sha.toLowerCase() ?? null : null;
}

// The repo's workflow files at ref, as untriggeredChecks reads them. run(ghArgs) returns gh's stdout
// and throws on failure; a file that cannot be read is left out, and so are all of them when the
// directory cannot be listed.
// cache (workflowsCache): ref is resolved to its commit (refCommit), and the commit's file list is kept
// as `workflows:<repo>@<sha>` and each file's text under its blob SHA, so a second read at that commit
// makes no GitHub call, and one at a new commit reads only the files that changed. A ref that cannot be
// resolved is read as it is, and nothing is kept; so is a read that left any file out. An entry that does
// not read as one is read again and written afresh. commit(ref): refCommit's answer, for tests.
export function readWorkflows({ repo, ref, run, cache = null, commit = (r) => refCommit(repo, r) }) {
  const sha = cache ? commit(ref) : null;
  const r = String(repo).toLowerCase();
  const listKey = sha && `workflows:${r}@${sha}`;
  const blobKey = (blob) => `workflow-blob:${r}@${blob}`;
  const text = (blob) => { const t = blob ? cache.get(blobKey(blob)) : undefined; return typeof t === 'string' ? t : null; };
  const kept = listKey ? cache.get(listKey) : undefined;
  if (Array.isArray(kept) && kept.every((f) => typeof f?.file === 'string' && COMMIT.test(f.blob ?? '') && text(f.blob) != null)) {
    return kept.map((f) => ({ file: f.file, text: text(f.blob) }));
  }
  const at = `?ref=${encodeURIComponent(sha ?? ref)}`;
  let listed;
  try {
    listed = String(run(['api', `repos/${repo}/contents/.github/workflows${at}`, '--jq', '.[] | select(.type == "file") | "\\(.sha) \\(.path)"']))
      .split('\n').map((l) => { const m = /^([0-9a-f]{40}) (.+)$/i.exec(l); return m ? { blob: m[1].toLowerCase(), file: m[2] } : { blob: null, file: l }; })
      .filter((f) => /\.ya?ml$/.test(f.file));
  } catch { return []; }
  const out = [];
  let whole = true;
  for (const { blob, file } of listed) {
    const had = listKey ? text(blob) : null;
    if (had != null) { out.push({ file, text: had }); continue; }
    try {
      const t = String(run(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${file.split('/').map(encodeURIComponent).join('/')}${at}`]));
      out.push({ file, text: t });
      if (listKey && COMMIT.test(blob)) cache.set(blobKey(blob), t, { ttl: WORKFLOWS_TTL_MS });
    } catch { whole = false; /* unread: its checks count as running */ }
  }
  if (listKey) {
    if (whole && listed.every((f) => COMMIT.test(f.blob))) cache.set(listKey, listed, { ttl: WORKFLOWS_TTL_MS });
    cache.save();
  }
  return out;
}

// untriggered: untriggeredChecks's map. A required check that has not reported and is in it gets that
// reason instead, and is listed in the result's `untriggered`.
// extra: §4 Merge extra checks, which branch protection does not require: each must have reported on
// the head and its latest run completed with success. Not reported, running or skipped (a draft's run)
// is pending, since a ready PR's run is still to come; a failed one is red.
// offline: offlineQueued's checks. Each still holds the PR, pending, under its own reason; nothing runs
// it, so it is not in `running`, nor is its workflow run pending on its own. repairState is the state
// with them left out, the one a red base's repair merges on.
// jobsOf: staleCrossEvent's, for the runs still in flight; by default none is read and each holds.
// An advisory entry names a check or a run, or its workflow: listing a workflow covers every check
// it reports. `c` is a normalised check (`workflow`) or a run (`workflowName`); `adv` a Set.
export const isAdvisory = (c, adv) => {
  const wf = c.workflow ?? c.workflowName;
  return adv.has(c.name) || (!!wf && adv.has(wf));
};
// waived: check names the gate's own repairs leave out (an offline runner's checks, a flake waiver's),
// matched by the check's name alone, never as a workflow: a check named like its workflow (`tests`) waives
// only itself, not every check that workflow reports. A run they name is left out as before.
// readyAt: when a PR out of draft was last marked ready (ISO), null, or READY_UNREAD where that could not
// be read. A required check skipped in a run that started before it is a draft's run (CI that skips
// drafts), not a pass for the ready PR: it is pending, waiting for the run marking it ready starts. One
// skipped after it (a path filter) passes, and so does one whose workflow marking it ready does not run
// (onReady(check) false, runsOnReady), since no run would ever come. Unread, every skip waits.
const READY_UNREAD = 'unreadable';
export const draftSkipped = (c, readyAt) => {
  const ready = readyAt === READY_UNREAD ? Infinity : Date.parse(readyAt ?? ''), at = Date.parse(c?.startedAt ?? c?.completedAt ?? '');
  return c?.status === 'completed' && c.conclusion === 'skipped' && !Number.isNaN(ready) && Number.isFinite(at) && at < ready;
};
const readyWhen = (readyAt) => (readyAt === READY_UNREAD ? 'when could not be read (unreadable)' : utcMinute(readyAt));
export function evaluateGate(allChecks, { required = [], advisory = [], runs = [], untriggered = {}, extra = [], offline = [], waived = [], jobsOf = () => null, readyAt = null, onReady = () => true } = {}) {
  const checks = latestPerCheck(allChecks);
  const adv = new Set(advisory);
  const wv = new Set(waived);
  const off = new Map((offline ?? []).filter((o) => !required.includes(o.name) && !extra.includes(o.name) && !adv.has(o.name)).map((o) => [o.name, o]));
  const offRuns = new Set([...off.values()].map((o) => String(o.runId ?? '')).filter(Boolean));
  const reasons = [];
  const failing = [];
  const pending = [];
  // Each pending entry's run, where the check names one: a build's re-run waits only on its own run's.
  const running = [];
  let succeeded = 0;
  for (const c of checks) {
    if (c.status === 'completed' && c.conclusion === 'success') succeeded++;
  }
  // 1. Required: each present, each instance completed with success or skipped.
  let absent = false;
  const never = [];
  for (const n of required) {
    const hits = checks.filter((c) => c.name === n);
    if (!hits.length) {
      absent = true;
      const why = Object.hasOwn(untriggered ?? {}, n) ? untriggered[n] : null;
      if (why) never.push(n);
      reasons.push(`required check "${n}" ${why ?? 'has not reported'}`);
      continue;
    }
    for (const h of hits) {
      if (h.status !== 'completed') { pending.push(n); running.push({ name: n, runId: h.runId ?? null }); reasons.push(`required check "${n}" is ${h.status}`); }
      else if (draftSkipped(h, readyAt) && onReady(h)) { pending.push(n); reasons.push(`required check "${n}" was skipped in a run from before it was marked ready (${readyWhen(readyAt)}), waiting for the run marking it ready starts`); }
      else if (!requiredPasses(h)) {
        if (FAILED.has(h.conclusion)) failing.push({ name: n, conclusion: h.conclusion, runId: h.runId });
        reasons.push(`required check "${n}" is ${h.conclusion ?? 'unknown'}`);
      }
    }
  }
  // 1b. Merge extra checks: each present, completed with success (skipped does not pass).
  const ext = extraOnly(required, extra);
  for (const n of ext) {
    const hits = checks.filter((c) => c.name === n);
    if (!hits.length) { pending.push(n); reasons.push(`merge extra check "${n}" has not reported`); continue; }
    for (const h of hits) {
      if (h.status !== 'completed') { pending.push(n); running.push({ name: n, runId: h.runId ?? null }); reasons.push(`merge extra check "${n}" is ${h.status}`); }
      else if (FAILED.has(h.conclusion)) { failing.push({ name: n, conclusion: h.conclusion, runId: h.runId }); reasons.push(`merge extra check "${n}" is ${h.conclusion}`); }
      else if (h.conclusion !== 'success') { pending.push(n); reasons.push(`merge extra check "${n}" is ${h.conclusion ?? 'unknown'} on this head, waiting for its run`); }
    }
  }
  // 2. Everything else: no failure and nothing in flight, unless advisory.
  const req = new Set(required);
  for (const c of checks) {
    if (req.has(c.name) || ext.has(c.name) || wv.has(c.name) || isAdvisory(c, adv)) continue;
    if (c.status !== 'completed' && off.has(c.name)) { pending.push(c.name); reasons.push(`"${c.name}" queued on an offline runner since ${utcMinute(off.get(c.name).since)}`); }
    else if (c.status !== 'completed') { pending.push(c.name); running.push({ name: c.name, runId: c.runId ?? null }); reasons.push(`"${c.name}" is ${c.status}`); }
    else if (FAILED.has(c.conclusion)) { failing.push({ name: c.name, conclusion: c.conclusion, runId: c.runId }); reasons.push(`"${c.name}" ${c.conclusion}`); }
  }
  for (const r of runs) {
    if (offRuns.has(String(r.databaseId ?? ''))) continue;
    if (lc(r.status) !== 'completed' && !supersededRun(r, runs) && !isAdvisory(r, adv) && !wv.has(r.name) && !wv.has(r.workflowName) && !staleCrossEvent(r, runs, jobsOf)) {
      pending.push(`run ${r.name || r.workflowName || r.databaseId}`);
      running.push({ name: `run ${r.name || r.workflowName || r.databaseId}`, runId: r.databaseId ?? null });
      reasons.push(`workflow run "${r.name || r.workflowName || r.databaseId}" is ${lc(r.status)}`);
    }
  }
  // 3. At least one success.
  if (!succeeded) reasons.push('no check has completed with success');

  // absent: a required check never reported and nothing is still running that could report it (or no
  // check at all). A completed neutral required check, or a head whose every check was skipped, is
  // `fail`: waiting will not turn it green.
  const state = failing.length ? 'fail'
    : pending.length ? 'pending'
    : absent || !checks.length ? 'absent'
    : reasons.length ? 'fail'
    : 'pass';
  const repairState = off.size
    ? evaluateGate(allChecks, { required, advisory, waived: [...waived, ...off.keys()], runs: runs.filter((r) => !offRuns.has(String(r.databaseId ?? ''))), untriggered, extra, jobsOf, readyAt, onReady }).state
    : state;
  return { state, reasons, failing, pending, running, succeeded, untriggered: never, offline: [...off.values()], repairState };
}

// Why no desk path arms GitHub's auto-merge on a PR, or null. Auto-merge merges once the checks branch
// protection requires have passed, so a §4 Merge extra check it does not require would be merged past
// while still queued: with one named, the PR is undrafted and left to the merge driver, which merges it
// once evaluateGate passes it.
export function autoMergeHold({ required = [], extra = [] } = {}) {
  const ext = [...extraOnly(required, extra)];
  if (!ext.length) return null;
  return `§4 Merge extra checks names ${ext.map((n) => `"${n}"`).join(', ')}, which GitHub's auto-merge does not wait for: the merge waits for ${ext.length === 1 ? 'that check' : 'those checks'} to pass on the head`;
}
// The §4 Merge extra checks branch protection does not require: the ones evaluateGate holds a merge for
// and auto-merge would merge past.
const extraOnly = (required, extra) => new Set((extra ?? []).filter((n) => !(required ?? []).includes(n)));

// The checks no §4 row names (required, advisory, merge extra) whose latest run is queued, never
// started, on a self-hosted runner (offline-runners.mjs selfHosted), since OFFLINE_RUNNER_MS or longer:
// their runner is offline.
// jobOf(jobId): the Actions job as `gh api repos/<repo>/actions/jobs/<id>` gives it, or null when it
// cannot be read, which leaves the check as it was.
// How long the gate keeps an Actions job it read by id: the driver runs the gate on every PR each loop,
// and a queued job's runner is not read again sooner.
export const JOB_TTL_MS = 5 * 60 * 1000;
// The cache cachedJob keeps in the directory dir() names (desk-env cacheDir), or one that keeps nothing.
export function jobsCache(dir, { now = Date.now() } = {}) {
  let d = null;
  try { d = dir(); } catch { /* no state dir: nothing kept */ }
  return openCache(d ? join(d, 'gate-jobs.json') : null, { now, ttl: JOB_TTL_MS });
}
// The Actions job `id` of `repo`, as `gh api repos/<repo>/actions/jobs/<id>` gives it, from `cache` while
// read under JOB_TTL_MS ago, as the fields offlineQueued and offline-runners.mjs runnerWait read; null
// unread, which is not kept.
export function cachedJob(cache, repo, id, run = gh) {
  const key = `job:${repo}:${id}`, kept = cache.get(key);
  if (kept !== undefined) return kept;
  let j = null;
  try { j = JSON.parse(run(['api', `repos/${repo}/actions/jobs/${id}`])); } catch { return null; }
  if (!j || typeof j !== 'object') return null;
  const v = { status: j.status ?? null, labels: j.labels ?? null, created_at: j.created_at ?? null, runner_name: j.runner_name || null };
  cache.set(key, v);
  return v;
}
export function offlineQueued(allChecks, { required = [], advisory = [], extra = [], jobOf = () => null, now = Date.now() } = {}) {
  const named = new Set([...required, ...advisory, ...extra]);
  const out = [];
  const adv = new Set(advisory);
  for (const c of latestPerCheck(allChecks)) {
    if (named.has(c.name) || isAdvisory(c, adv) || c.status !== 'queued' || !c.jobId) continue;
    const j = jobOf(c.jobId);
    if (!j || lc(j.status) !== 'queued' || !selfHosted(lowered(j.labels))) continue;
    const at = Date.parse(j.created_at ?? '');
    if (!Number.isFinite(at) || now - at < OFFLINE_RUNNER_MS) continue;
    out.push({ name: c.name, runId: c.runId ?? null, jobId: String(c.jobId), labels: j.labels.map(String), since: new Date(at).toISOString() });
  }
  return out;
}

// The driver's loop's offline checks (gate.offline, each with its `pr`) as one entry per runner, keyed
// by its label set, with the runs queued on it, the earliest first; null for none.
export function offlineRecord(seen, { at = new Date().toISOString() } = {}) {
  const by = new Map();
  for (const o of seen ?? []) {
    if (!o || !Array.isArray(o.labels) || !o.labels.length) continue;
    const labels = o.labels.join(', ');
    if (!by.has(labels)) by.set(labels, { labels, runs: [] });
    const r = by.get(labels);
    if (!r.runs.some((x) => x.pr === o.pr && x.check === o.name)) r.runs.push({ pr: o.pr ?? null, check: o.name, runId: o.runId ?? null, since: o.since, ...(o.base ? { base: o.base } : {}) });
  }
  const runners = [...by.values()].map((r) => {
    r.runs.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
    return { ...r, since: r.runs[0].since };
  });
  return runners.length ? { at, runners } : null;
}

// The §4 Merge holds grammar (parseHolds, CHECK_MARK, NO_REASON) is the config schema's
// (config-schema.mjs).
export { parseHolds, CHECK_MARK, NO_REASON };

// A hold's step is a person's when its reason names one of the ask categories (decisions.mjs
// ASK_TERMS: money, legal, production data and credentials, customer copy, a fact only the person
// holds), a shared environment or its data, copy and its wording, a confirmation, an approval, sign-off
// or someone's review, a deploy or publish, or a change to what checks a merge (`changes …`, as
// desk-setup words those holds). `person only` (or any `person`) in the reason forces it, and so does
// the reason desk writes itself (NO_REASON).
// Anything else is a check an agent can run, which a hold check (`; desk checks: <handler id>`) clears.
const PERSON_STEP = new RegExp([
  String.raw`\bpersons?\b`, String.raw`\bpeople\b`, String.raw`\bhuman\b`, String.raw`\bmanual(ly)?\b`, String.raw`\bby hand\b`,
  String.raw`sign[- ]?off`, String.raw`\bsigns? off\b`, String.raw`approv`, String.raw`code[- ]?owner`,
  String.raw`\bconfirm`, String.raw`\bask(s|ed)?\b`, String.raw`\bcheck(s|ed)? with\b`, String.raw`\breview(ed)? by\b`, String.raw`\bdesign review\b`,
  String.raw`\bcopy\b`, String.raw`\bwording\b`, String.raw`\bclients?\b`, String.raw`\bpartners?\b`,
  String.raw`\blive\b`, String.raw`\bstaging\b`, String.raw`\bcustomers?\b`,
  String.raw`\bdeploy`, String.raw`\brelease`, String.raw`\bpublish`, String.raw`\bpush(es|ed)?\b`,
  String.raw`migrat`, String.raw`\bdatabases?\b`, String.raw`\bschema\b`,
  String.raw`\biam\b`, String.raw`\boauth\b`, String.raw`\bregister`,
  String.raw`^changes\b`,
  ...ASK_TERMS.map(([, re]) => re.source),
].join('|'), 'i');
export const holdNeedsPerson = (why) => {
  const s = String(why ?? '').trim();
  return s.startsWith(NO_REASON) || PERSON_STEP.test(s);
};
export const holdKind = (h) => (h.handler ? 'check' : h.refused ? 'refused' : holdNeedsPerson(h.why) ? 'person' : 'agent');
// A held PR's hold (desk-q parseHoldNote) that waits on a config change rather than the person's step:
// it names no check, an agent could check its step, and desk ships a hold check the item could name.
// While `registry` ships none, the step is the person's like any other's.
export const holdConfigGap = (h, registry = REGISTRY) => !!h && !h.handler && !h.failed && !holdNeedsPerson(h.why) && holdCheckIds(registry).length > 0;
// The merge driver's note names the first hold with no check, so a person's step goes before an
// agent's check: the person is never told a check alone would merge a PR their step still holds.
// Otherwise the row's order is kept.
export const agentLast = (holds) => [...holds].sort((a, b) => (holdKind(a) === 'agent') - (holdKind(b) === 'agent'));

// The PR's files for matchHolds, from `gh api pulls/<n>/files`: both sides of a rename, so a file
// moved out of a held path is still held.
export const PR_FILES_JQ = '.[] | .filename, (.previous_filename // empty)';
// The files PR n changes at `head`, from `cache` (read-cache.mjs openCache) when it holds them for that
// head, else from `read()` (which throws when it cannot read), kept for the next caller. A new head is
// a new key, so it is read afresh. `kind` keeps a second list for the same head apart (prChangesAt).
export function prFilesAt({ cache, repo, n, head, read, kind = '' }) {
  const key = `${String(repo).toLowerCase()}#${n}@${head}${kind ? `:${kind}` : ''}`;
  const kept = head ? cache.get(key) : undefined;
  if (Array.isArray(kept)) return kept;
  const files = read();
  if (head) { cache.set(key, files); cache.save(); }
  return files;
}

// The waits before each gh retry of a PR's file list: three reads in all, then git.
export const FILES_RETRY_MS = [2000, 8000];
// The files a list of changes touches, both sides of a rename or copy, as PR_FILES_JQ reads them.
export const changedFiles = (changes) => changes.flatMap((c) => [c.path, c.from]).filter(Boolean);

// ---- design files: nothing new lands under §2 Design canvases directory ----------------------
// Canvases live on refs/desk/designs, not on a branch, so a diff that adds or changes a file under the
// directory is refused, by desk-pr before each push and by the merge driver. Deleting them passes.
// The directory is config-schema.mjs designDirOf, as desk-design reads it.

// A PR's changes from `gh api pulls/<n>/files`, one JSON `[status, file, previous file]` per line, so a
// name holding a tab, newline or backslash comes through as it is.
export const PR_CHANGES_JQ = '.[] | [.status, .filename, (.previous_filename // "")] | @json';
// Those lines as [{ status, path, from }], status as GitHub gives it (added, modified, removed, renamed…).
export function jsonChanges(out) {
  return String(out ?? '').split('\n').filter(Boolean).map((l) => {
    const [status, path, from] = JSON.parse(l);
    return { status, path, from: from || null };
  }).filter((c) => c.path);
}
const GIT_STATUS = { A: 'added', M: 'modified', D: 'removed', R: 'renamed', C: 'copied', T: 'changed', U: 'changed' };
// `git diff --name-status -z` output as the same [{ status, path, from }].
export function nameStatusChanges(out) {
  const parts = String(out ?? '').split('\0').filter(Boolean), changes = [];
  for (let i = 0; i < parts.length; i++) {
    const status = GIT_STATUS[parts[i][0]] ?? 'changed';
    if (status === 'renamed' || status === 'copied') { changes.push({ status, path: parts[i + 2], from: parts[i + 1] }); i += 2; }
    else changes.push({ status, path: parts[++i], from: null });
  }
  return changes.filter((c) => c.path);
}
// The files under `dir` a diff adds or changes, sorted: a file renamed or copied into it counts, one
// removed from it (or renamed out of it) does not. None where dir is null.
export function designFiles(changes, dir) {
  if (!dir) return [];
  const under = (p) => p === dir || String(p).startsWith(`${dir}/`);
  return [...new Set(changes.filter((c) => c.status !== 'removed' && c.status !== 'unchanged' && under(c.path)).map((c) => c.path))].sort();
}
// PR n's changes: gh's list, read again after each FILES_RETRY_MS wait when it fails, then the local
// repo's diff from the merge base with origin/<base> to the head, both fetched first: a stale
// origin/<base> would put files the base has since changed on the PR. Throws when neither can be read.
// run: gh; git: git in the repo the driver runs in, a fetch bounded by remote-git.mjs.
export function readPrChanges({ repo, n, base, head, run = gh, git = gitRun, sleep = sleepSync }) {
  for (let i = 0; ; i++) {
    try { return jsonChanges(run(['api', '--paginate', `repos/${repo}/pulls/${n}/files?per_page=100`, '--jq', PR_CHANGES_JQ])); }
    catch (e) { if (i >= FILES_RETRY_MS.length) { if (!head || !base) throw e; break; } }
    sleep(FILES_RETRY_MS[i]);
  }
  git(['fetch', '-q', 'origin', base, `pull/${n}/head`]);
  const since = git(['merge-base', `origin/${base}`, head]).trim();
  return nameStatusChanges(git(['diff', '--name-status', '-M', '-z', since, head]));
}
// The checkout's changes from its merge base with origin/<base> to HEAD: what a push would put on the
// PR. The fetch is best-effort; a stale origin/<base> only adds files, never hides one.
export function localChanges({ base, git = gitRun }) {
  try { git(['fetch', '-q', 'origin', base]); } catch { /* offline: compare with the last fetch */ }
  const since = git(['merge-base', `origin/${base}`, 'HEAD']).trim();
  return nameStatusChanges(git(['diff', '--name-status', '-M', '-z', since, 'HEAD']));
}
// The folder under dir a path sits in, `<dir>/<first name under it>` (a file directly under dir is its own).
export const designFolder = (path, dir) => `${dir}/${String(path).slice(dir.length + 1).split('/')[0]}`;
// The paths directly under dir that `ref` tracks: a folder there is legacy, one migrate left on the
// default branch (visibility unreadable, push refused, render check failed), and stays editable.
// git ls-tree from the repo's root; throws when ref cannot be read.
export function trackedDesignFolders({ dir, ref, git = gitRun }) {
  return new Set(git(['ls-tree', '-z', '--full-tree', '--name-only', ref, '--', `${dir}/`]).split('\0').filter(Boolean));
}
// The same for origin's `branch`, read for PR n by the merge driver: gh's contents of dir at that branch
// (a 404 is a dir it does not track), else git after a best-effort fetch. Throws when neither reads.
export function readTrackedDesignFolders({ repo, dir, branch, run = gh, git = gitRun }) {
  try {
    const path = dir.split('/').map(encodeURIComponent).join('/');
    return new Set(run(['api', `repos/${repo}/contents/${path}?ref=${encodeURIComponent(branch)}`, '--jq', 'if type == "array" then .[].path else empty end'])
      .split('\n').filter(Boolean));
  } catch (e) {
    if (/HTTP 404/.test(String(e?.stderr ?? '') + String(e?.message ?? ''))) return new Set();
  }
  try { git(['fetch', '-q', 'origin', branch]); } catch { /* offline: the last fetch */ }
  return trackedDesignFolders({ dir, ref: `origin/${branch}`, git });
}
// The design names origin publishes on refs/desk/designs/<name>, else the local refs: a folder named for
// one was unpacked from it. Empty when neither reads, so the fix named is publish.
export function publishedDesignNames({ git = gitRun } = {}) {
  const prefix = 'refs/desk/designs/';
  const names = (out) => new Set(String(out).split('\n').map((l) => l.split('\t').pop().trim())
    .filter((r) => r.startsWith(prefix)).map((r) => r.slice(prefix.length)).filter(Boolean));
  try { return names(git(['ls-remote', 'origin', `${prefix}*`])); } catch { /* offline */ }
  try { return names(git(['for-each-ref', '--format=%(refname)', prefix])); } catch { return new Set(); }
}
// A diff's design files sorted three ways: `files` refused, those in folders the default branch does not
// track; `legacy`, the tracked folders it changes, which pass; `fixes`, one per refused folder: `git rm -r
// --cached <folder>` where the folder is a published design unpacked into the tree, else `desk-design
// publish <folder>` and then that `git rm` for a design committed on the branch (a worker runs only the
// `git rm`: admission publishes the design). migrate reads only the default branch and batch bases, so
// it never clears a ticket branch. `published` may be a function, called only when a file is refused.
export function designCheck(changes, dir, { tracked = new Set(), published = new Set() } = {}) {
  const all = designFiles(changes, dir);
  const legacy = [...new Set(all.map((f) => designFolder(f, dir)).filter((d) => tracked.has(d)))].sort();
  const files = all.filter((f) => !legacy.includes(designFolder(f, dir)));
  const names = files.length && typeof published === 'function' ? published() : published;
  const fixes = [...new Set(files.map((f) => designFolder(f, dir)))].sort().map((folder) => (names.has(folder.slice(dir.length + 1))
    ? { folder, kind: 'unpacked', fix: `git rm -r --cached ${shq(folder)}` }
    : { folder, kind: 'committed', fix: `desk-design publish ${shq(folder)}, then git rm -r --cached ${shq(folder)}` }));
  return { files, legacy, fixes };
}
const shq = (s) => (/^[\w./@%+=:,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
// The refusal, naming each file and each folder's fix.
export function designRefusal(files, dir, fixes = []) {
  const fix = [
    ...fixes.filter((f) => f.kind === 'committed').map((f) => `for ${f.folder}/, committed on the branch, run \`desk-design publish ${shq(f.folder)}\` then \`git rm -r --cached ${shq(f.folder)}\` (a worker runs only the git rm: admission publishes the design)`),
    ...fixes.filter((f) => f.kind === 'unpacked').map((f) => `for ${f.folder}/, an unpacked design, run \`${f.fix}\``),
  ];
  return `adds or changes ${files.length} file(s) under ${dir}/, where design canvases are not committed (they live on refs/desk/designs): ${files.join(', ')}`
    + (fix.length ? `. Fix: ${fix.join('; ')}` : '');
}
// The legacy folders a diff changes, named when the gate passes them.
export const designLegacyNote = (legacy) =>
  `changes ${legacy.length} legacy design folder(s) the default branch still tracks, which stay editable: ${legacy.map((d) => `${d}/`).join(', ')}`;

// gitignore-flavoured globs: `**` crosses directories, `*` and `?` do not, a trailing `/` means the
// whole directory, and a pattern with no `/` matches that name at any depth.
export function globToRegExp(glob) {
  let g = glob.trim().replace(/^\.\//, '');
  if (g.endsWith('/')) g += '**';
  const anyDepth = !g.includes('/');
  const re = globSource(g);
  return new RegExp(anyDepth ? `(^|/)${re}$` : `^${re}$`);
}
function globSource(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      i++;
      if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return re;
}
// A `#<key>` hold compares the key's value at the merge base and the head. A missing file reads as
// an absent key; a file that does not parse counts as changed.
const valueAt = (text, key) => (text == null ? undefined : key.split('.').reduce((v, k) => v?.[k], JSON.parse(text)));
export function keyChanged(before, after, key) {
  try { return JSON.stringify(valueAt(before, key)) !== JSON.stringify(valueAt(after, key)); } catch { return true; }
}

// contents: Map file -> { before, after } from readKeyedFiles. A keyed hold on a file it lacks holds
// the PR rather than guess.
export function matchHolds(files, holds, contents) {
  return holds.map((h) => {
    const re = globToRegExp(h.path ?? h.glob);
    let unread = false;
    const hit = files.filter((f) => {
      if (!re.test(f)) return false;
      if (!h.key) return true;
      const c = contents?.get(f);
      if (!c) { unread = true; return true; }
      return keyChanged(c.before, c.after, h.key);
    });
    return { ...h, why: unread ? `${h.why} (${h.key} could not be compared, so held)` : h.why, files: hit };
  }).filter((h) => h.files.length);
}

// matchHolds' holds that leave the merge to a person: all but one whose check the merge driver runs
// itself, which it does only where §3 merge-hold-routine is yes.
export const personHolds = (held, routinePerm) => held.filter((h) => !(h.handler && routinePerm === 'yes'));

// A hold whose reason is a code-owner approval stands for the approval GitHub asks of the paths' code
// owners, which it reads from the base branch's CODEOWNERS, the first of these that exists.
export const CODEOWNERS_PATHS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
export const isCodeOwnerHold = (h) => /code.?owner/i.test(String(h?.why ?? ''));
// Whether a merge hold's reason is an approval of the PR itself, not a sign-off elsewhere: a code owner's, in
// any spelling, or one of these. A reason is read up to its first " — ", where a merge note cuts it.
const HOLD_APPROVAL = /\breviewers?\b.{0,40}\bapprov|\bapproving review\b|\bapproval (?:on|of) (?:the|this|its) PR\b/i;
export function holdWantsApproval(reason) {
  const why = String(reason ?? '').replace(/\s+/g, ' ').split(' — ')[0];
  return isCodeOwnerHold({ why }) || HOLD_APPROVAL.test(why);
}

// One CODEOWNERS pattern: a leading or inner `/` anchors it to the root, a trailing `/` owns only what
// is under that directory, and a pattern whose last segment has no `*` also owns everything under a
// directory of that name.
export function codeownersRegExp(pattern) {
  let p = pattern.trim();
  const dir = p.endsWith('/');
  p = p.replace(/\/+$/, '');
  const anchored = p.includes('/');
  p = p.replace(/^\//, '');
  const tail = dir ? '/.*' : /\*[^/]*$/.test(p) ? '' : '(?:/.*)?';
  return new RegExp(`${anchored ? '^' : '(?:^|/)'}${globSource(p)}${tail}$`);
}
// CODEOWNERS text -> [{ re, owners }] in file order. A pattern with no owners leaves its paths unowned.
export function parseCodeowners(text) {
  const rules = [];
  for (const raw of String(text ?? '').split('\n')) {
    const [pattern, ...owners] = raw.replace(/(^|\s)#.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (pattern) rules.push({ re: codeownersRegExp(pattern), owners });
  }
  return rules;
}
// The owners of a file: the last matching pattern wins, as on GitHub. [] when none owns it.
export const codeOwnersOf = (rules, file) => rules.findLast((r) => r.re.test(file))?.owners ?? [];

// matchHolds' holds, split by whether a code-owner hold is already met: every owner of every file it
// holds is `merger`, the account desk merges with. Nobody else's approval exists to give (an author
// cannot approve their own PR), so GitHub's own review decision and merge state decide that merge.
// Any other owner keeps it held, named in its reason; so does a file no pattern owns, or a CODEOWNERS
// that cannot be read. run(ghArgs) as readKeyedFiles. -> { held, satisfied }
export async function codeOwnerHolds(held, { repo, base, merger, run }) {
  if (!merger || !held.some(isCodeOwnerHold)) return { held, satisfied: [] };
  let text = null;
  let unread = false;
  for (const p of CODEOWNERS_PATHS) {
    try { text = String(await run(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${p}?ref=${encodeURIComponent(base)}`])); break; }
    catch (e) { if (!/HTTP 404/.test(String(e?.stderr ?? e?.message ?? e))) { unread = true; break; } }
  }
  const rules = parseCodeowners(text);
  const me = `@${lc(merger).replace(/^@/, '')}`;
  const out = { held: [], satisfied: [] };
  for (const h of held) {
    if (!isCodeOwnerHold(h)) { out.held.push(h); continue; }
    if (text == null) { out.held.push({ ...h, why: `${h.why} (${unread ? 'CODEOWNERS could not be read' : `no CODEOWNERS on ${base}`}, so held)` }); continue; }
    const others = new Set();
    let unowned = null;
    for (const f of h.files) {
      const owners = codeOwnersOf(rules, f);
      if (!owners.length) unowned ??= f;
      for (const o of owners) if (lc(o) !== me) others.add(o);
    }
    if (others.size) out.held.push({ ...h, why: `${h.why} (code-owner approval from ${[...others].join(', ')})` });
    else if (unowned) out.held.push({ ...h, why: `${h.why} (CODEOWNERS names no owner for ${unowned}, so held)` });
    else out.satisfied.push({ ...h, why: `${h.why} (every code owner is ${me}, the merging account)` });
  }
  return out;
}

// The holds a batch's children carried into its base, and whether its promotion or epic PR is ready
// (promotionHolds, promotionReadiness), are batch-state.mjs's: this module imports nothing that reaches
// it, as clears-when.mjs, which batch-state.mjs imports, imports this one while it runs.

// The §4 Known flaky checks and §4 State checks grammars are the config schema's (config-schema.mjs).
export { parseFlaky, parseStateChecks, STATE_KINDS, DEFAULT_STATE_CHECKS };
// The §4 State check of kind external that passed at the head ({ name, login }), or null: every one of
// its runs there completed with success. It reads that outside reviewer's review at the head, so its
// pass is the head's review, and nothing waits on desk's own verdict there.
export function externalPassed(checks, stateChecks) {
  const latest = latestPerCheck(checks ?? []);
  for (const sc of stateChecks ?? []) {
    if (sc.kind !== 'external') continue;
    const hits = latest.filter((c) => c.name === sc.name);
    if (hits.length && hits.every((c) => c.status === 'completed' && c.conclusion === 'success')) return { name: sc.name, login: sc.login };
  }
  return null;
}
// Whether a §4 State check of kind external is reported at the head and has not finished.
export function externalRunning(checks, stateChecks) {
  const names = new Set((stateChecks ?? []).filter((x) => x.kind === 'external').map((x) => x.name));
  return latestPerCheck(checks ?? []).some((c) => names.has(c.name) && c.status !== 'completed');
}
// Whether the gate is absent on a required check that only a new head starts: not a §4 State check,
// which the PR's state starts, nor one no workflow runs on this base (gate.untriggered).
export function unreported(gate, checks, { required = [], stateChecks = [] } = {}) {
  if (gate.state !== 'absent') return false;
  const not = new Set([...latestPerCheck(checks ?? []).map((c) => c.name), ...(gate.untriggered ?? []), ...(stateChecks ?? []).map((x) => x.name)]);
  return required.some((n) => !not.has(n));
}
// The gate's failing checks that are state checks, each with its kind. lineOf(f) is the run's error
// line, where it was read: one listed as approval whose line says no verdict it accepts is at the head,
// or counts the findings or gaps of the one there (countedIn), failed its verdict step, so it takes kind
// verdict, with `listed` the kind §4 gives it and `counted` where its line counts.
export const stateFailing = (failing, stateChecks, lineOf = () => null) => (failing ?? []).flatMap((f) => {
  const s = (stateChecks ?? []).find((x) => x.name === f.name);
  if (!s) return [];
  const line = s.kind === 'approval' ? lineOf(f) : null;
  const counted = !!countedIn(line);
  return [counted || staleVerdict(line) ? { ...f, kind: 'verdict', listed: s.kind, ...(counted ? { counted } : {}) } : { ...f, kind: s.kind, ...(s.login ? { login: s.login } : {}) }];
});

// Whether a red head may merge past its failures because each is a §4 Known flaky check. null when
// there is nothing to waive (not red, or no row). Otherwise `applies` is true only when every failing
// check is listed, none is required (branch protection enforces those, and merging past one is a
// bypass: §3 merge-bypass is never), a check listed only by its tests failed only in those (below),
// the PR's files touch none of their globs, and the gate passes with them set aside. `reason` says
// which test failed: unlisted, required, annotations (unreadable, or as many as GitHub keeps), tests (with `lines`, the failures
// no listed test names, each led by its test's title where the annotation gives one), files (unreadable),
// paths (with `hits`), or gate (something else keeps it red or pending). A waiver that applies carries
// `tests`, the listed tests ({ check, file, title }) whose failures it waives. The driver's two reruns come first. notes(f) is a failing check's failureNotes, or
// undefined when they could not be read. Each failure annotation of a check listed only by its tests
// must name one of them: its path the test's file, its title ending in the test's name (namesTest). A
// check with none is never waived, since nothing says which test failed.
export function flakyWaiver(checks, { required = [], advisory = [], runs = [], extra = [], flaky = [], files = null, notes = () => undefined, jobsOf = () => null, readyAt = null, onReady = () => true } = {}) {
  const gate = evaluateGate(checks, { required, advisory, runs, extra, jobsOf, readyAt, onReady });
  if (gate.state !== 'fail' || !gate.failing.length || !flaky.length) return null;
  const globs = new Map();
  for (const f of flaky) globs.set(f.name, [...(globs.get(f.name) ?? []), ...f.paths]);
  const names = [...new Set(gate.failing.map((f) => f.name))];
  const no = (reason, extra = {}) => ({ applies: false, reason, checks: names, ...extra });
  const unlisted = names.filter((n) => !globs.has(n));
  if (unlisted.length) return no('unlisted', { checks: unlisted });
  const req = names.filter((n) => required.includes(n) || extra.includes(n));
  if (req.length) return no('required', { checks: req });
  const waivedTests = [];
  for (const n of names.filter((x) => !flaky.some((f) => f.name === x && !f.test))) {
    const tests = flaky.filter((f) => f.name === n).map((f) => f.test);
    const read = gate.failing.filter((f) => f.name === n).map((f) => notes(f));
    // GitHub keeps only the first ANNOTATION_CAP error annotations a step makes, so a list that long may
    // have dropped the failure of a test it does not list.
    if (read.some((x) => !Array.isArray(x) || x.length >= ANNOTATION_CAP)) return no('annotations', { checks: [n] });
    const fails = read.flat();
    const stray = fails.filter((a) => !tests.some((t) => namesTest(a, t)));
    if (!fails.length || stray.length) return no('tests', { checks: [n], lines: stray.map((a) => (a.title ? `${String(a.title).trim()}: ${a.message}` : a.message)).slice(0, 3) }); // cut-ok: a list
    for (const t of tests) if (fails.some((a) => namesTest(a, t))) waivedTests.push({ check: n, file: t.file, title: t.title });
  }
  if (!files) return no('files');
  const hits = [];
  for (const n of names) {
    for (const glob of globs.get(n)) {
      const re = globToRegExp(glob);
      const hit = files.filter((f) => re.test(f));
      if (hit.length) hits.push({ check: n, glob, files: hit.slice(0, 5) }); // cut-ok: a list
    }
  }
  if (hits.length) return no('paths', { hits });
  const rest = evaluateGate(checks, { required, advisory, waived: names, runs, extra, jobsOf, readyAt, onReady });
  if (rest.state !== 'pass') return no('gate', { reasons: rest.reasons });
  return { applies: true, reason: null, checks: names, tests: waivedTests };
}

export const ANNOTATION_CAP = 10;
const repoPath = (p) => String(p ?? '').replace(/^(\.\/)+/, '');
// An annotation names the test by its title: the test's name whole, or at the end after the file or a
// describe path (` > ` or ` › `). A longer sibling (`… twice`) or a message quoting the name is not it.
const namesTest = (a, t) => {
  const title = String(a.title ?? '').trim();
  return repoPath(a.path) === repoPath(t.file) && (title === t.title || title.endsWith(` > ${t.title}`) || title.endsWith(` › ${t.title}`));
};
// The error_notes the pass kept on a failing check's runs (withErrors), for flakyWaiver's notes; undefined
// where any run of it has none, so its annotations were not read.
export const notesIn = (checks) => (f) => {
  const runs = latestPerCheck(checks ?? []).filter((c) => c.name === f.name && (!f.runId || String(c.runId) === String(f.runId)) && FAILED.has(lc(c.conclusion)));
  return runs.length && runs.every((c) => Array.isArray(c.error_notes)) ? runs.flatMap((c) => c.error_notes) : undefined;
};

// The files a `#<key>` hold has to look inside, read at the PR's merge base and at its head. A file
// absent on one side (added or deleted) reads as null; one that cannot be read is left out, so
// matchHolds holds it. run(ghArgs) returns gh's stdout, or a promise of it, and throws on failure.
export async function readKeyedFiles({ repo, base, head, files, holds, run }) {
  const out = new Map();
  const want = files.filter((f) => holds.some((h) => h.key && globToRegExp(h.path).test(f)));
  if (!want.length) return out;
  let mergeBase;
  try { mergeBase = String(await run(['api', `repos/${repo}/compare/${base}...${head}`, '--jq', '.merge_base_commit.sha'])).trim(); }
  catch { return out; }
  if (!/^[0-9a-f]{40}$/.test(mergeBase)) return out;
  const read = async (path, ref) => {
    try { return String(await run(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`])); }
    catch (e) { if (/HTTP 404/.test(String(e?.stderr ?? e?.message ?? e))) return null; throw e; }
  };
  await Promise.all(want.map(async (f) => {
    try { out.set(f, { before: await read(f, mergeBase), after: await read(f, head) }); } catch { /* unread: held */ }
  }));
  return out;
}

// ---- CLI -------------------------------------------------------------------------------------
async function loadConfigLists() {
  const E = await import('./desk-env.mjs');
  const extra = E.configValues('merge-extra-checks');
  return { E, ...gateListsOf({ required: E.configValues('required-checks'), advisory: E.configValues('advisory-checks') }), extra: extra && !E.isNone(extra) ? extra : [], holds: parseHolds(E.configValues('merge-holds')) };
}
// §0 Default branch, `main` where it is unset.
function defaultOf(E) {
  const v = String(E.configValue('default-branch') ?? '').trim();
  return v && !/^(todo|none)\b/i.test(v) ? v : 'main';
}
// §3 merge-hold-routine, `no` with no config: the driver then runs no hold check (personHolds).
export function routinePerm(E) {
  try { return E.permission('merge-hold-routine'); } catch { return 'no'; }
}
// A command's `--name <value>` option, or null.
const optOf = (args, name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] || null : null; };
// The §4 Merge holds a PR's files fall under, as `pr` and `held` read them: codeOwnerHolds' { held,
// satisfied } with the PR's `files` and `changes` (prChangesAt). Files neither gh nor git can give are
// null, with no hold: the caller leaves the PR unevaluated. A code-owner hold is met only on the merge into
// the default branch, against its CODEOWNERS: into a batch base every hold is carried, for that base's own
// PR to be judged.
async function prHolds({ repo, n, pr, holds, defaultBranch, cache, merger }) {
  let files, changes;
  try {
    ({ files, changes } = prChangesAt({ cache, repo, n, pr }));
  } catch {
    return { files: null, changes: null, held: [], satisfied: [] };
  }
  const contents = await readKeyedFiles({ repo, base: pr.baseRefName, head: pr.headRefOid, files, holds, run: gh });
  const owned = await codeOwnerHolds(matchHolds(files, holds, contents), { repo, base: pr.baseRefName, merger: pr.baseRefName === defaultBranch ? merger : null, run: gh });
  return { files, changes, ...owned };
}
// PR n's changes at its head (readPrChanges), read once and kept in `cache` under their own key, with
// the file list prFilesAt's other readers take kept under the plain one.
function prChangesAt({ cache, repo, n, pr }) {
  const c = openCache(cache), head = pr.headRefOid;
  const changes = prFilesAt({ cache: c, repo, n, head, kind: 'changes', read: () => readPrChanges({ repo, n, base: pr.baseRefName, head }) });
  return { changes, files: prFilesAt({ cache: c, repo, n, head, read: () => changedFiles(changes) }) };
}
// §4 Known flaky checks, refused whole when any item does not parse: unset or `none` waives nothing.
export function loadFlaky(E) {
  const { flaky, errors } = parseFlaky(E.configValues('flaky-checks'));
  if (errors.length) throw new Error(`config §4 Known flaky checks does not parse: ${errors.join(', ')} (want \`<check>: <glob> [<glob>…]\` or \`<check>: <test file> > <test name>\`, one span per item, or \`none\`). Run /desk-setup`);
  return flaky;
}
// §4 State checks, refused whole when any item does not parse.
function loadStateChecks(E) {
  const { checks, errors } = parseStateChecks(E.configValues('state-checks'));
  if (errors.length) throw new Error(`config §4 State checks does not parse: ${errors.join(', ')} (want \`<check>\` or \`<check>: ${STATE_KINDS.join('|')}\`, one span per check, or \`none\`). Run /desk-setup`);
  return checks;
}
// The first failure a check run's annotations give (a workflow's ::error:: line), or null. The line
// GitHub adds for the step's exit code says nothing of why, and can come first. Kept long: a review
// gate's line names its files first and asks for the approval after them, and needs-you reads all of it.
const EXIT_LINE = /^Process completed with exit code \d+\.?$/;
// Each failure with the file and title its annotation gives, for a §4 Known flaky checks test item.
export const failureNotes = (notes) => (Array.isArray(notes) ? notes : []).filter((x) => x?.annotation_level === 'failure' && x.message && !EXIT_LINE.test(String(x.message).trim()))
  .map((x) => ({ path: x.path ?? null, title: x.title ?? null, message: cutText(String(x.message).split('\n')[0].trim(), 2000) }));
export function failureLines(notes) {
  return failureNotes(notes).map((x) => x.message);
}
// A job's annotations as GitHub gives them, or undefined when they could not be read. run(args): gh's output.
export function jobAnnotations(repo, jobId, run = gh) {
  if (!jobId) return [];
  try { return JSON.parse(run(['api', `repos/${repo}/check-runs/${jobId}/annotations?per_page=100`])); }
  catch { return undefined; }
}
// failureLines for a job, or undefined when its annotations could not be read.
export function failureMessages(repo, jobId) {
  const notes = jobAnnotations(repo, jobId);
  return notes === undefined ? undefined : failureLines(notes);
}
// A step of `gh run view --json jobs` that failed, as fix-tries.mjs failedSteps and runnerFault read it.
const STEP_FAILED = new Set(['failure', 'timed_out']);
export const stepFailed = (s) => STEP_FAILED.has(String(s?.conclusion ?? '').toLowerCase());
// Why the runner ended a failed job rather than its code: exit 137 (the kill an out-of-memory runner
// sends), exit 143 or a runner shutdown signal, or a runner lost (it lost contact, or the job left steps
// unfinished with none failed and no error line). Null otherwise, and null when the annotations could not
// be read. notes: the job's annotations; job: its entry in `gh run view --json jobs`, or null.
const RUNNER_LINES = [
  [/^Process completed with exit code 137\.?$/, 'exit code 137: the runner ran out of memory and killed it'],
  [/^Process completed with exit code 143\.?$/, 'exit code 143: the runner was stopped mid-job'],
  [/The runner has received a shutdown signal/i, 'the runner received a shutdown signal mid-job'],
  [/lost communication with the server/i, 'the runner lost communication with GitHub mid-job'],
];
export function runnerFault(notes, job) {
  if (!Array.isArray(notes)) return null;
  const lines = notes.filter((x) => x?.annotation_level === 'failure' && x.message).map((x) => String(x.message).trim());
  for (const [re, why] of RUNNER_LINES) if (lines.some((l) => re.test(l))) return why;
  const steps = Array.isArray(job?.steps) ? job.steps : [];
  const open = steps.some((s) => String(s?.status ?? '').toLowerCase() !== 'completed' || !s?.conclusion);
  if (steps.length && open && !steps.some(stepFailed) && !failureLines(notes).length) return 'the runner was lost: steps were left unfinished with no error line';
  return null;
}
export function failureMessage(repo, jobId) {
  if (!jobId) return null;
  const lines = failureMessages(repo, jobId);
  return lines === undefined ? undefined : lines[0] ?? null;
}
// The protected files an error line asks an approval for, in the wording of desk's review-gate.mjs
// (`It touches `a`, `b` and 3 more with …`) or a repo's own gate (`2 protected file(s): `a`, `b``):
// { files, more }, more being those it counts and does not name. null where it asks for none.
export function approvalFiles(line) {
  const s = String(line ?? '');
  if (!/approv/i.test(s)) return null;
  const listed = /(\d+) protected file\(s\):(.*)$/.exec(s), touches = /^It touches (.+?) with /.exec(s);
  if (!listed && !touches) return null;
  const files = [...String(listed?.[2] ?? touches[1]).matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const more = listed ? Number(listed[1]) - files.length : Number(/ and (\d+) more$/.exec(touches[1])?.[1] ?? 0);
  return { files, more: Math.max(0, more) };
}
// An error line saying the gate reads no review verdict it accepts at the head: none posted (`No
// PullBot review at <sha> yet`, or `… review from <account> at <sha> yet`, too), one for an older commit, or one in a form it does not parse (an
// old marker format). A verdict that is there and not clean is not one: that is a fix worker's. Nor is
// a line asking an approval.
export const staleVerdict = (line) => {
  const s = String(line ?? '');
  if (/\bnot clean\b|approv/i.test(s)) return false;
  const verdict = /\bverdict\b/i.test(s)
    && /\bno\b[^.]*\bverdict\b|\bnot (?:at )?the head\b|\bstale\b|\bold(?:-|\s+)format\b|\bolder (?:head|commit)\b|\boutdated\b|\blegacy\b|\b(?:cannot|could not|can't|does not|doesn't) (?:be )?(?:parse|read)|\bunparse|\bunrecogni[sz]/i.test(s);
  return verdict || /\bno (?:[\w.-]+ ){0,2}review (?:from \S+ )?(?:at|for|on) |\breview\b[^.]*\bnot (?:at |for )?the head\b/i.test(s);
};
// An error line saying the review verdict at the head is there and not clean, in no count countedIn reads
// (`The desk-review verdict at <sha> is not clean: p2=1.`). Never one asking an approval.
export const uncleanVerdict = (line) => /\b(?:verdict|review)\b.*\bnot clean\b/i.test(String(line ?? '')) && !/approv/i.test(line);
// What an error line counts as left open by the review at the head (`1 outstanding finding(s) at <sha>
// (P0=0 P1=0 P2=1).`, `2 open requirement gap(s)`): { findings, gaps, p0?, p1?, p2? }, the severities where
// it gives them. null where it counts none, or asks an approval, which is a person's whatever it counts.
export function countedIn(line) {
  const s = String(line ?? '');
  if (/approv/i.test(s)) return null;
  const n = (what) => Number(new RegExp(`\\b(\\d+) (?:outstanding|open) ${what}(?:\\(s\\)|s)?(?![\\w-])`, 'i').exec(s)?.[1] ?? 0);
  const findings = n('(?:review )?finding'), gaps = n('(?:requirement )?gap');
  if (!findings && !gaps) return null;
  return { findings, gaps, ...(findings ? Object.fromEntries([...s.matchAll(/\b(P[0-2])\s*=\s*(\d+)/gi)].map(([, k, v]) => [k.toLowerCase(), Number(v)])) : {}) };
}
// The account whose review an error line says is missing (`No PullBot review from agent-pullbot at <sha>
// yet`), or null where it names none.
export const reviewFrom = (line) => /\breview from @?([\w-]+(?:\[bot\])?) (?:at|for|on) /i.exec(String(line ?? ''))?.[1] ?? null;
export const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
const gitRun = (args) => execGit('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
// The workflow runs on a commit, in the shape evaluateGate reads. Throws when gh cannot list them.
export const readRuns = (repo, sha) =>
  JSON.parse(gh(['run', 'list', '--repo', repo, '--commit', sha, '--limit', '100', '--json', 'databaseId,name,workflowName,event,status,conclusion']));
// When PR n was last marked ready for review (ISO), from its timeline; null for one opened ready. Throws
// when it cannot be read, or the answer holds no timeline.
export const readyAtOf = (payload) => {
  const nodes = payload?.data?.repository?.pullRequest?.timelineItems?.nodes;
  if (!Array.isArray(nodes)) throw new Error('no timeline in the answer');
  return nodes.at(-1)?.createdAt ?? null;
};
export const readReadyAt = (repo, n) => {
  const [owner, name] = String(repo).split('/');
  return readyAtOf(JSON.parse(gh(['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${n}`, '-f',
    'query=query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){timelineItems(itemTypes:[READY_FOR_REVIEW_EVENT],last:1){nodes{... on ReadyForReviewEvent{createdAt}}}}}}'])));
};
// A run's latest jobs ([{ status, ... }]), for staleCrossEvent: null when GitHub counts more than the
// one page read. Throws when gh cannot read them.
export const readRunJobs = (repo, id) => {
  const r = JSON.parse(gh(['api', `repos/${repo}/actions/runs/${id}/jobs?filter=latest&per_page=100`]));
  return Array.isArray(r?.jobs) && Number(r.total_count) <= r.jobs.length ? r.jobs : null;
};
// Why PR n may not merge for want of a Codex seat, or null: its latest desk review, whichever of its commits it
// is posted at, is clean and ran with none (undraft.mjs unseatedWhy). Read live; throws when gh cannot give it, or
// whether Codex reviews the repo cannot be read.
async function seatHold(E, n, repo) {
  // Imported here, not at the top: both reach modules that import this one.
  const { codexReviews, reviewerUnread } = await import('./codex-seat.mjs');
  try { if (!codexReviews()) return null; } catch (e) { throw new Error(`PR #${n} is held: ${reviewerUnread(e)}`); }
  const { unseatedWhy } = await import('./undraft.mjs');
  const { verdictHandle } = await import('./pass/shared.mjs');
  const { readSettled } = await import('./moved-out.mjs');
  const { confirmPr } = await import('./gh-confirm.mjs');
  const pr = confirmPr(repo, n, { reviews: true });
  if (!pr?.head) throw new Error(`PR #${n}'s reviews could not be read from GitHub`);
  // A cloud ticket's PR may have its review under its session's login, as the merge driver reads it. A queue
  // that cannot be read holds no ticket of it.
  const tickets = E.repoQueueFiles({ archived: false }).flatMap((f) => { try { return Object.values(readSettled(f).tickets ?? {}); } catch { return []; } });
  const logins = verdictHandle(tickets.find((t) => Number(t.cloud?.pr) === Number(n)), n, E.verdictLogins(), pr.reviews);
  return unseatedWhy(pr.reviews, logins, pr.head, E.configValue('clean-verdict'));
}
// The repo may-arm reads: this checkout's, whose config and queues say what holds the PR. Throws where --repo
// names another, as those would be another repo's.
function ownRepo(E, asked) {
  const here = [E.ghRepo, () => E.configValue('gh-repo')].flatMap((read) => { try { return read() ?? []; } catch { return []; } });
  if (asked && !here.some((r) => E.sameRepo(r, asked))) throw new Error(`this folder is ${here[0] ? `${here[0]}'s` : 'in no repo desk knows'}, not ${asked}'s, so what holds its PR cannot be read here: run it in ${asked}'s checkout`);
  return asked ?? here[0];
}
// The merge of PR n desk prints for a person or a session to run: pinned to its head, and refused first by
// seatHold (may-arm --merge) while its clean review ran with no Codex seat, and in any other repo's checkout.
export const mergeCommand = (n, repo, { head = '<sha>', method = null } = {}) =>
  `node ~/.claude/desk/bin/gate.mjs may-arm ${n} --merge --repo ${repo} && gh pr merge ${n} --repo ${repo}${method ? ` --${method}` : ''} --match-head-commit ${head}`;
// The same command as the words that end an ask to merge PR n: `merge it, <these>`.
export const pinnedMerge = (n, repo, how) => `pinned to its head (${mergeCommand(n, repo, how)})`;
// PR n's `gh pr view --json <fields>`: the GitHub mirror's copy with mirror reads on (mirror/reads.mjs
// prRead), its `read` 'mirror'; else a live read, its `read` 'live', compared in shadow (with
// `shadowExtra`'s fields asked as well while the shadow is active). A copy too old to decide on throws,
// naming the refresh asked: the PR is unread this loop. So does a copy that is GitHub saying it has no
// such PR, as a live read would, with no live read. With the mirror down, the gate's every gh call
// runs under DESK_GH_MIRROR=degraded, so the call log names them. `kept` (pass/pr-changes.mjs keptIn, or
// null) answers a live read of an unchanged PR from what a pass keeps; that is not compared in shadow.
async function prView(repo, n, fields, { shadowExtra = '', kept = null } = {}) {
  const RD = await import('./mirror/reads.mjs').catch(() => null);
  const m = RD ? RD.prRead(repo, n) : { source: 'live', mode: 'off' };
  if (m.source === 'unread') throw new Error(`PR #${n} is unread this loop: ${m.why}; a fresh copy was asked of the GitHub mirror`);
  if (m.source === 'gone') throw new Error(`PR #${n} is not on GitHub in ${repo}: ${m.why}`);
  if (m.source === 'mirror') return { ...Object.fromEntries(fields.split(',').map((k) => [k, m.view[k]])), read: 'mirror', fingerprint: m.fingerprint };
  if (m.mode === 'degraded') Object.assign(process.env, RD.DEGRADED_ENV);
  const SH = await import('./mirror/shadow.mjs').catch(() => null);
  const shadowing = !kept && !!SH?.shadowActive();
  const args = ['pr', 'view', n, '--repo', repo, '--json', `${fields}${shadowing ? shadowExtra : ''}`];
  const pr = JSON.parse(kept ? kept.through(args, gh, { proven: true }) : gh(args));
  if (shadowing) SH.shadowRead({ repo, n, reader: 'gate', view: pr, normalise: normaliseRollup, latest: latestPerCheck, passes: requiredPasses });
  return { ...pr, read: 'live' };
}

// Phase gates: `decide <gate> [--dry]`, `undo <gate>`. phase-gate.mjs runs as its own process: it
// imports this file (through gate-report.mjs), so importing it from here never settles.
function phaseGate(cmd, rest) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./phase-gate.mjs', import.meta.url)), cmd, ...rest], { stdio: 'inherit' });
  if (r.error) throw r.error;
  process.exitCode = r.status ?? 1;
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
    async pr(rest) {
      const n = rest[0];
      if (!/^\d+$/.test(n ?? '')) throw new Error('usage: gate.mjs pr <number> [--repo owner/name]');
      const { E, required, advisory, extra, holds } = await loadConfigLists();
      const ri = rest.indexOf('--repo');
      const repo = ri >= 0 ? rest[ri + 1] : E.ghRepo();
      // With mirror reads on (mirror/reads.mjs), the PR is the mirror's copy; one too old to decide on
      // is unread this loop, and a refresh is asked. Otherwise it is read live and, with the mirror in
      // shadow (mirror/shadow.mjs), compared with the mirror's copy and logged, the gate still deciding on
      // the live read alone. While a mirror runs that read also asks for the head's commits and the
      // reviews, whose times say whether the mirror's age explains a mismatch.
      const pr = await prView(repo, n, 'number,title,headRefOid,headRefName,baseRefName,isDraft,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup', { shadowExtra: ',commits,latestReviews' });
      const checks = normaliseRollup(pr.statusCheckRollup);
      let runs = [];
      try { runs = readRuns(repo, pr.headRefOid); }
      catch { runs = [{ name: 'gh run list (unreadable)', status: 'unknown' }]; }
      // A hold is for the merge that deploys: one into the repo's default branch (§0, never a batch
      // base). A PR into any other base merges past it, and the hold falls on that base's own PR.
      const defaultBranch = defaultOf(E);
      const jobs = jobsCache(E.cacheDir);
      const offline = offlineQueued(checks, { required, advisory, extra, jobOf: (id) => cachedJob(jobs, repo, id) });
      jobs.save();
      // Each run's jobs read once, for every gate evaluation below; unreadable reads as null (holds).
      const jobsRead = new Map();
      const jobsOf = (id) => {
        if (!jobsRead.has(id)) { try { jobsRead.set(id, readRunJobs(repo, id)); } catch { jobsRead.set(id, null); } }
        return jobsRead.get(id);
      };
      // Read only where a required check was skipped on a PR out of draft, the one case it changes.
      // An unread ready time holds every such skip (unreadable), so the verdict is not kept.
      const skippedReq = latestPerCheck(checks).some((c) => required.includes(c.name) && c.conclusion === 'skipped');
      let readyAt = null, onReady = () => true;
      if (!pr.isDraft && skippedReq) {
        try { readyAt = readReadyAt(repo, pr.number); } catch { readyAt = READY_UNREAD; }
        const wfs = readWorkflows({ repo, ref: pr.headRefOid, run: gh, cache: workflowsCache(E.cacheDir) });
        onReady = (c) => runsOnReady(c, wfs);
      }
      let gate = evaluateGate(checks, { required, advisory, runs, extra, offline, jobsOf, readyAt, onReady });
      // A required check that never reported may be one its workflow never runs on this base, or one a
      // base behind the default branch has not yet been given the trigger for.
      if (gate.state === 'absent') {
        const branch = pr.headRefName ?? null;
        const cache = workflowsCache(E.cacheDir);
        const at = (ref) => readWorkflows({ repo, ref, run: gh, cache });
        const atHead = untriggeredChecks(required, pr.baseRefName, at(pr.headRefOid), { branch });
        if (Object.keys(atHead).length) {
          const s = staleTriggers(atHead, pr.baseRefName, { branch, defaultBranch,
            atBase: at(pr.baseRefName), atDefault: at(defaultBranch) });
          gate = evaluateGate(checks, { required, advisory, runs, extra, offline, jobsOf, readyAt, onReady, untriggered: { ...s.untriggered, ...s.behind, ...s.reopen } });
        }
      }
      // A failing §4 State check is never rerun: it reads the PR's state, which a rerun reads again.
      // Each carries the error its run gave, for the driver's log.
      const stateChecks = loadStateChecks(E);
      const runOf = (f) => checks.filter((x) => x.name === f.name && (!f.runId || x.runId === f.runId));
      const jobOf = (f) => runOf(f).map((x) => x.jobId).filter(Boolean).pop() ?? null;
      const whys = new Map();
      const whyOf = (f) => {
        const job = jobOf(f);
        if (!whys.has(job)) { const m = failureMessage(repo, job); whys.set(job, m == null ? null : cutText(m, 300)); }
        return whys.get(job);
      };
      const state = stateFailing(gate.failing, stateChecks, whyOf).map((f) => ({ ...f, jobId: jobOf(f), startedAt: runOf(f).map((x) => x.startedAt).filter(Boolean).pop() ?? null,
        why: whyOf(f) }));
      const toRerun = gate.failing.filter((f) => !state.some((s) => s.name === f.name));
      // A run holding a red state check as well as one red check to rerun: `--failed` would rerun the state
      // check too, so that check's job is rerun alone. With more than one (a job rerun puts the run in
      // progress, which refuses the next) or a job id it cannot read, the whole run is rerun and the state
      // check is marked as rerun with it (rerunWith), so the log says so.
      const failedJobs = [];
      for (const r of new Set(state.map((s) => s.runId).filter((r) => r && toRerun.some((f) => f.runId === r)))) {
        const js = toRerun.filter((f) => f.runId === r).map((f) => ({ runId: String(r), jobId: jobOf(f), name: f.name }));
        if (js.length === 1 && js[0].jobId) failedJobs.push(...js);
        else for (const s of state) if (s.runId === r) s.rerunWith = String(r);
      }
      const byJob = new Set(failedJobs.map((j) => j.runId));
      // Run ids of failing, non-advisory checks that are not state checks, for a bounded rerun. From the
      // check itself, else the failed completed runs for this commit.
      const ids = new Set(toRerun.map((f) => f.runId).filter((r) => r && !byJob.has(String(r))));
      if (toRerun.some((f) => !f.runId)) {
        // Only the latest run of each workflow: rerunning a superseded one replays its old payload.
        const latest = new Map();
        for (const r of runs) { const k = r.workflowName || r.name; if (!latest.has(k) || Number(r.databaseId) > Number(latest.get(k).databaseId)) latest.set(k, r); }
        for (const r of latest.values()) if (lc(r.status) === 'completed' && FAILED.has(lc(r.conclusion)) && !isAdvisory(r, new Set(advisory))) ids.add(String(r.databaseId));
        // A run whose only failures are state checks stays out.
        for (const s of state) if (s.runId && !toRerun.some((f) => f.runId === s.runId)) ids.delete(String(s.runId));
        for (const r of byJob) ids.delete(r);
      }
      const owned = await prHolds({ repo, n, pr, holds, defaultBranch, cache: optOf(rest, '--files-cache'), merger: optOf(rest, '--merger') });
      // Design files hold the merge on any base: no branch desk merges takes one.
      const designDir = designDirOf(E.configValues('design-dir'), process.env.DESK_DESIGN_DIR);
      // A folder the default branch still tracks is legacy and passes; that list is read only when the
      // diff touches the directory at all.
      let design = !designDir ? { files: [], legacy: [], fixes: [] } : null, trackedUnread = false;
      if (designDir && owned.changes != null) {
        let tracked = new Set();
        if (designFiles(owned.changes, designDir).length) {
          try { tracked = readTrackedDesignFolders({ repo, dir: designDir, branch: defaultBranch }); } catch { trackedUnread = true; }
        }
        if (!trackedUnread) design = designCheck(owned.changes, designDir, { tracked, published: () => publishedDesignNames() });
      }
      // Never merged on an unknown file list, and never held for a person over one: the driver disarms
      // its auto-merge (on any base where design files went unchecked), logs it not evaluated and reads
      // it again next loop.
      if ((owned.files == null && holds.length) || design == null) {
        const unchecked = [owned.files == null && holds.length ? '§4 Merge holds' : null, design == null ? `design files under ${designDir}/` : null].filter(Boolean).join(' and ');
        const why = owned.files == null || owned.changes == null ? `PR #${n}'s files could not be read from gh or git`
          : `the design folders ${defaultBranch} tracks under ${designDir}/ could not be read from gh or git`;
        console.log(JSON.stringify({ number: pr.number, sha: pr.headRefOid, base: pr.baseRefName, autoMerge: !!pr.autoMergeRequest,
          holdsApply: pr.baseRefName === defaultBranch, designUnchecked: design == null, autoMergeHold: autoMergeHold({ required, extra }),
          unevaluated: `${why}, so ${unchecked} were not checked` }));
      } else {
        const filesOk = owned.files != null;
        const files = owned.files ?? [];
        const held = agentLast(owned.held);
        const notes = (f) => { const a = jobAnnotations(repo, jobOf(f)); return a === undefined ? undefined : failureNotes(a); };
        const waiver = flakyWaiver(checks, { required, advisory, runs, extra, flaky: loadFlaky(E), files: filesOk ? files : null, notes, jobsOf, readyAt, onReady });
        // The failing runs of the checks it would waive, for the ticket filed after the merge.
        if (waiver) waiver.runs = [...new Set(gate.failing.filter((f) => waiver.checks.includes(f.name)).map((f) => f.runId).filter(Boolean))];
        if (waiver && !waiver.runs.length) waiver.runs = [...ids];
        console.log(JSON.stringify({
          number: pr.number, title: pr.title ?? '', sha: pr.headRefOid, head: pr.headRefName, base: pr.baseRefName, isDraft: pr.isDraft,
          mergeState: pr.mergeStateStatus, reviewDecision: pr.reviewDecision || 'NONE', autoMerge: !!pr.autoMergeRequest,
          gate: { ...gate, failedRuns: [...ids], failedJobs, stateFailing: state },
          externalReview: externalPassed(checks, stateChecks),
          externalRunning: externalRunning(checks, stateChecks),
          unreported: unreported(gate, checks, { required, stateChecks }),
          holds: held.map((h) => ({ glob: h.glob, why: h.why, handler: h.handler ?? null, approval: holdWantsApproval(h.why), files: h.files.slice(0, 5), count: h.files.length })), // cut-ok: a list
          holdsMet: owned.satisfied.map(({ glob, why }) => ({ glob, why })),
          defaultBranch, holdsApply: pr.baseRefName === defaultBranch,
          autoMergeHold: autoMergeHold({ required, extra }),
          waiver, files: filesOk ? files : null, read: pr.read, checksFailed: failedChecks(checks), checksPassed: requiredPassed(checks, required),
          designDir, designFiles: design.files, designLegacy: design.legacy, designFixes: design.fixes,
          designRefusal: design.files.length ? designRefusal(design.files, designDir, design.fixes) : null,
        }));
      }
    },
    async 'may-arm'(rest) {
      // The check a session's arming command runs first: it refuses while §4 Merge extra checks names a
      // check, and, given the PR, while it is a batch's promotion or epic PR whose children are not all
      // through (promotionReadiness): GitHub would merge a half-finished epic once its required checks pass.
      // Both it and, with --merge, a session's own merge are refused while the PR's clean review ran with no
      // Codex seat, as the merge driver holds it.
      const [n, ...flags] = rest, merge = flags[0] === '--merge', named = flags.slice(merge ? 1 : 0), asked = optOf(named, '--repo');
      if ((n != null && !/^\d+$/.test(n)) || (named.length && !(named.length === 2 && named[0] === '--repo' && asked))) throw new Error('usage: gate.mjs may-arm [<number> [--merge] [--repo owner/name]]');
      const { E, required, extra } = await loadConfigLists();
      const unseated = n == null ? null : await seatHold(E, n, ownRepo(E, asked));
      if (unseated) { console.error(`gate.mjs may-arm: not ${merge ? 'merging' : 'arming auto-merge'}: ${unseated}; run desk-review on that head again, with a Codex seat, and post it first`); process.exit(3); }
      if (merge) return;
      const why = autoMergeHold({ required, extra });
      if (why) { console.error(`gate.mjs may-arm: not arming auto-merge: ${why}; undraft only and leave the merge to the merge driver, or merge once gate.mjs pr reads pass`); process.exit(3); }
      if (n != null) {
        // The batch this session runs in (DESK_QUEUE), and every live batch of the repo (archived ones hold no open PR).
        const files = E.repoQueueFiles({ archived: false });
        // Imported here, not at the top: batch-state.mjs reaches clears-when.mjs, which imports this module.
        const held = (await import('./batch-state.mjs')).promotionArmHold(n, files);
        if (held) { console.error(`gate.mjs may-arm: not arming auto-merge: ${held}; leave it to the merge driver and the batch, which merge it once every child is through`); process.exit(3); }
      }
    },
    async held(rest) {
      const n = rest[0];
      if (!/^\d+$/.test(n ?? '')) throw new Error('usage: gate.mjs held <number> [--repo owner/name] [--merger <login>] [--files-cache <file>] [--any-base]');
      const { E, holds } = await loadConfigLists();
      const repo = optOf(rest, '--repo') ?? E.ghRepo();
      // From the reads of the pass that started it (pass/pr-changes.mjs keptByPass), which asks again every pass while
      // the PR's files cannot be read; run any other way, from the mirror or in shadow, as gate.mjs pr's is.
      // Never by child-reads.mjs, which reaches this module.
      const kept = process.env.DESK_PASS_READS ? (await import('./pass/pr-changes.mjs')).keptByPass(repo) : null;
      const pr = await prView(repo, n, 'headRefOid,baseRefName', { kept });
      const defaultBranch = defaultOf(E);
      let held = [];
      if ((pr.baseRefName === defaultBranch || rest.includes('--any-base')) && holds.length) {
        const owned = await prHolds({ repo, n, pr, holds, defaultBranch, cache: optOf(rest, '--files-cache'), merger: optOf(rest, '--merger') });
        // Unread files are no read: the pass tries this head again rather than record it holding nothing.
        if (owned.files == null) throw new Error(`PR #${n}'s files could not be read`);
        held = personHolds(owned.held, routinePerm(E));
      }
      console.log(JSON.stringify({ head: pr.headRefOid, base: pr.baseRefName, holds: held.map(({ glob, why, files }) => ({ glob, why, files })) }));
    },
    async holds(rest) {
      const { holds } = await loadConfigLists();
      const files = readFileSync(rest[0] ?? '/dev/stdin', 'utf8').split('\n').filter(Boolean);
      for (const h of matchHolds(files, holds)) console.log(`${h.glob}\t${h.why}\t${h.files.length}`);
    },
    async 'hold-kind'(rest) {
      let items = rest;
      if (!items.length) { const v = (await import('./desk-env.mjs')).configValues('merge-holds'); items = v ?? []; }
      for (const item of items) for (const h of parseHolds([item])) console.log(`${holdKind(h)}\t${item}`);
    },
    async flaky() {
      for (const f of loadFlaky(await import('./desk-env.mjs'))) console.log(`${f.name}\t${f.paths.join(' ')}${f.test ? `\t${f.test.title}` : ''}`);
    },
    async state() {
      for (const s of loadStateChecks(await import('./desk-env.mjs'))) console.log(`${s.name}\t${s.kind ?? ''}`);
    },
    async why(rest) {
      const job = rest[0];
      if (!/^\d+$/.test(job ?? '')) throw new Error('usage: gate.mjs why <job id> [--repo owner/name]');
      const repo = optOf(rest, '--repo') ?? (await import('./desk-env.mjs')).ghRepo();
      const why = failureMessage(repo, job);
      if (why === undefined) throw new Error(`job ${job}'s annotations could not be read`);
      if (why) console.log(cutText(why, 300));
    },
    async 'design-files'(rest) {
      const usage = 'usage: gate.mjs design-files <number> [--repo owner/name] | gate.mjs design-files --local [--base <branch>]';
      const E = await import('./desk-env.mjs');
      const dir = designDirOf(E.configValues('design-dir'), process.env.DESK_DESIGN_DIR);
      let changes = [], what, tracked = () => new Set();
      const defaultBranch = defaultOf(E);
      if (rest[0] === '--local') {
        const base = optOf(rest, '--base') ?? defaultBranch;
        // A branch name, never an option git would take from it.
        if (!base || base.startsWith('-')) throw new Error(`${usage}: --base ${base} is not a branch name`);
        what = `HEAD against origin/${base}`;
        if (dir) changes = localChanges({ base });
        tracked = () => {
          if (base !== defaultBranch) { try { gitRun(['fetch', '-q', 'origin', defaultBranch]); } catch { /* offline: the last fetch */ } }
          return trackedDesignFolders({ dir, ref: `origin/${defaultBranch}` });
        };
      } else {
        const n = rest[0];
        if (!/^\d+$/.test(n ?? '')) throw new Error(usage);
        const repo = optOf(rest, '--repo') ?? E.ghRepo();
        what = `PR #${n}`;
        if (dir) {
          const pr = JSON.parse(gh(['pr', 'view', n, '--repo', repo, '--json', 'headRefOid,baseRefName']));
          changes = readPrChanges({ repo, n, base: pr.baseRefName, head: pr.headRefOid });
        }
        tracked = () => readTrackedDesignFolders({ repo, dir, branch: defaultBranch });
      }
      // Folders the default branch tracks are legacy and pass, named; the rest are refused with their fix.
      let check = { files: designFiles(changes, dir), legacy: [], fixes: [] };
      if (check.files.length) {
        let t;
        try { t = tracked(); } catch (e) { throw new Error(`the design folders ${defaultBranch} tracks under ${dir}/ could not be read, so ${what} was not checked: ${(e.stderr || e.message || String(e)).toString().trim()}`); }
        check = designCheck(changes, dir, { tracked: t, published: () => publishedDesignNames() });
      }
      if (check.legacy.length) console.error(`gate: ${what} ${designLegacyNote(check.legacy)}`);
      if (check.files.length) {
        for (const f of check.files) console.log(f);
        console.error(`gate: refused: ${what} ${designRefusal(check.files, dir, check.fixes)}`);
        process.exit(3);
      }
    },
    'offline-record'(rest) {
      const [state, file] = rest;
      if (!state || !file) throw new Error('usage: gate.mjs offline-record <state dir> <seen file> [--keep]');
      let seen = [];
      try { seen = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { seen = []; }
      const keep = rest.includes('--keep');
      const keepBases = rest.flatMap((a, i) => (a === '--keep-base' && rest[i + 1] ? [rest[i + 1]] : []));
      if (keep || keepBases.length) {
        let was = null;
        try { was = JSON.parse(readFileSync(join(state, OFFLINE_FILE), 'utf8')); } catch { /* none kept */ }
        const replaced = optOf(rest, '--replace-base');
        const keepBatch = rest.includes('--keep-batch');
        const kept = (u) => (u.base ? keepBases.includes(u.base) : keepBatch);
        for (const r of Array.isArray(was?.runners) ? was.runners : []) {
          for (const u of r.runs ?? []) {
            if (keep ? (replaced && u.base === replaced) || (keepBases.length && !kept(u)) : !keepBases.includes(u.base)) continue;
            seen.push({ name: u.check, pr: u.pr, runId: u.runId, since: u.since, labels: String(r.labels).split(', '), ...(u.base ? { base: u.base } : {}) });
          }
        }
      }
      const drop = optOf(rest, '--drop');
      const rec = offlineRecord(drop ? seen.filter((o) => String(o.pr) !== drop) : seen);
      if (rec) { mkdirSync(state, { recursive: true }); writeFileSync(join(state, OFFLINE_FILE), `${JSON.stringify(rec)}\n`); }
      else rmSync(join(state, OFFLINE_FILE), { force: true });
    },
    decide: (rest) => phaseGate('decide', rest),
    undo: (rest) => phaseGate('undo', rest),
};

async function main([cmd, ...rest]) {
  try {
    if (Object.hasOwn(SUBCOMMANDS, cmd)) await SUBCOMMANDS[cmd](rest);
    else {
      console.error('usage: gate.mjs pr <number> [--repo owner/name] | gate.mjs may-arm [<number> [--merge] [--repo owner/name]] | gate.mjs held <number> | gate.mjs holds <file> | gate.mjs hold-kind [<item>…] | gate.mjs flaky | gate.mjs state | gate.mjs why <job id> | gate.mjs design-files <number>|--local [--base <branch>] | gate.mjs offline-record <state dir> <seen file> | gate.mjs decide <gate> [--dry] | gate.mjs undo <gate>');
      process.exit(2);
    }
  } catch (e) {
    console.error(`gate: ${cutText((e.stderr || e.message || String(e)).toString().trim(), 400)}`);
    process.exit(1);
  }
}
// Not awaited: a module a subcommand imports may import this one (undraft.mjs, for may-arm), which must have
// finished evaluating.
if (isMain(import.meta.url, process.argv[1])) main(process.argv.slice(2));
