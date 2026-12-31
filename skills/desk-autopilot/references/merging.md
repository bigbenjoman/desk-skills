# desk-autopilot: merging each PR on green

Part of desk-autopilot, read at Stage 4 in the session before starting the merge driver, and at
Stage 7. It binds exactly as the core `SKILL.md` does. Where it says "above" or "below" of something
this file does not hold, or cites a section in *italics* it does not hold, that is in the core or in
the file the core's reference table names.

## Merge each PR the moment it goes green

**An open PR is not a finished ticket, and holding several open is what makes a batch expensive.**
Every merge moves `<default>`, and every PR still open has to absorb that move: a conflict to
resolve, a new head SHA, and, where a required check matches the review verdict against the *exact*
head, a whole fresh review and CI run. The cost is quadratic in how many you hold: the last of a
batch carried to all-open-before-any-merged pays a conflict resolution and a re-review for each PR
ahead of it, none of which exist had each merged when it first went green.

**A PR you open in the batch has a ticket.** A PR opened with none (a fix for a flaky test the
batch keeps hitting, say) has no owner. A pass records it as the queue's `ticketless_prs`, and
needs-you lists it. Where its body carries desk's fence (`desk-pr` writes it), the merge driver puts it
through the same gate as a ticket's PR once it is out of draft: green, a clean review at its head,
no review feedback outstanding, outside §4 Merge holds, pinned to its head. Stricter in three ways: no
§4 Known flaky checks waiver, no merge with no §4 Local review command to read a verdict from, and
only under §3's own grant, never a batch's Stage 3 approval. No ticket means no fix or review worker,
so a red check, a conflict or a missing review waits for a person. Into §0 Default branch it merges
only where §4 Main deploys production is `no`: at `yes`, or unset, the driver holds it and its
needs-you item says a person merges it. The supervisor's driver sweeps the standing batch even with
no ticket on its queue, so these still merge while it is empty; a named batch with no tickets is
skipped. A PR without the fence, under the same handle, is adopted the same way (DS-1460): the same
gate, the same grant. One the driver merges by itself is no needs-you item, only a line under "Moves
without you"; it is an item only where the merge is the person's (no §3 grant, or production). The PRs
desk opens for its own housekeeping (`desk-design-migrate/<base>`, and the `desk-templates-<date>` branch
`/desk-update` cuts) are one `housekeeping` item across every repo. Approving it pins each PR at the head
shown (`housekeeping.mjs`); the driver then takes it out of draft and merges it once green at that head,
the approval standing in for the clean review and §3's grant. The approval
carries over a clean update from the base; any other new head is asked again. A red one stays listed with
its check. Production and §4 Merge holds still leave the merge to a person, and the item says so of each such
PR from the first pass that reads it. A desk PR into a
base no live batch owns (a feature base whose batch is archived or has no tickets) is the
supervisor's merge driver's: each sweep runs a light loop for every such base of the handle's open
PRs, §0 Default branch and production aside, under the standing batch's state, while no one batch is
named and §3's own grant stands (a Stage 3 approval does not cover it). No queue records those PRs,
so it reads each one as the pass's ticketless step does: one a ticket in any batch owns is left to
that batch, and any other goes through the same gate, desk's fence or not. The supervisor starts the driver for those bases after a reboot too. Better still,
adopt it as you open it,
`queue.mjs adopt <KEY> <PR>`: it is taken in as done on that PR, by its branch, so the driver merges
it with the rest and the pass and desk-q show it. Its key is an id from §4 Other work id patterns
(with no tracker, `issue-<n>` or a slug). Never make one up in the tracker's pattern: the driver
moves that ticket to Done when the PR merges, so a tracker key goes in only as the ticket filed for
this PR, with `--filed`. The PR must be yours (§1 GitHub handle) and open into the batch's base.
A PR by another author is taken over instead, `queue.mjs takeover <KEY> <PR>`: its head commit goes
to a new branch `<its branch>-takeover`, a draft PR of yours opens from it with the same title and
body and a line naming the PR it takes over, and that PR is adopted. Closing the original is the
person's to approve, so needs-you asks them, naming both PRs.
Adopted with its ticket (`--filed`, a tracker key or `issue-<n>`), it gets the pass's fix and review
tries on its own branch for review findings, red checks and conflicts, within the same caps as any
batch PR. Adopted with none, no worker takes it: a draft, a finding or a red check is settled on the
PR itself, and the pass says so, naming what it found.

**Another author's PR is not in the merge driver's lists.** Those read only your own (§1 GitHub handle), and an epic PR someone else opened is left to them, not merged. The one exception is a Dependabot PR that §4 Dependabot merge admits, below, which needs-you leaves out of the others it lists.
Where config §3 `read-others` is `yes`, needs-you shows the others that are approved and clean or in
conflict as one `others-prs` item a repo, each with its age, for information only: in no count and never pushed.

**A Dependabot PR has no ticket either, and merges only by §4 Dependabot merge.** At `patch` the
merge driver merges an open Dependabot PR into the base when its title's one "from X to Y" is a patch
bump; at `minor`, a patch or minor bump; at `none`, or unset, none (but see the 7-day rule below). A major bump, a grouped update, a
pre-release or a title with no plain versions is never merged (under 0.x each part counts one level
up, as a caret range reads it). The rest is the gate of a desk PR no ticket owns: out of draft, green, a
clean review at its head (a person runs it: no review worker takes one), outside §4 Merge holds,
under §3's own grant, and the title read again at the gate, so one Dependabot retitles to a major
bump stops there. Only the standing batch's driver lists them, after the batch's own PRs. Into §0
Default branch where §4 Main deploys production is not `no`, it raises one needs-you ask per PR,
merge or leave, never applied by default: on merge the driver merges it once the rest of the gate
passes, on leave it holds it for a person, and the ask goes once the PR is closed, or the row goes back
to `none`. As with a desk PR no ticket owns, the standing batch's driver lists them even while its
queue is empty.

One left open for over 7 days is not left to that row alone. With §3b "Auto-unblock" and "Unblock:
untended Dependabot PRs" both `on` (`desk-env get auto-unblock`, `unblock-dependabot`; at `shadow`,
or unset, the driver's log names each and tries none), the driver tries a patch or minor one whatever
§4 Dependabot merge says, through the same gate and the same merge or leave. As no worker reviews one,
the check-in's `Only you can do` list asks for its review once only that holds it, and asks about every major bump, grouped
update or unreadable title, which desk never merges.

**This section applies as written where config §3 `autopilot-merge` and `pr-merge-green` are both
`yes`, or where the user approved merging this batch at Stage 3 (the queue's `approved.merge` is
`true`; the §3 table under *Read the config first*).** Where neither holds, do everything below except the merge itself:
undraft (if `pr-ready` allows), keep the checks green, and put each green PR in front of the user the
moment it flips (the pass lists it as `READY TO MERGE`), with the merge command on that line, which
refuses while Codex has still to read its head: the cost of holding PRs open is the same, so say so rather than letting them queue.

**"Green" is the config's one definition** (desk-config "Green"), the same in the driver, in
`desk-clearance`, in `desk-ticket` and here: on the **exact head commit** being merged, every §4
Required checks entry completed with success (**a skipped one passes**, as branch protection counts it); no other check failed, errored,
timed out or is still queued or running, unless §4 Advisory checks names it; and at least one check
completed with success. With Required checks `none`, the second and third clauses still apply. The
merge is pinned to that commit, `gh pr merge <n> --<§4 Merge method> --match-head-commit <sha>`, so a
push after the checks cannot be merged unchecked. With §4 Branch protection `none`, GitHub will
accept a merge with red checks, so the rule is enforced only by you and the driver.

**The merge driver also waits for every §4 Merge extra checks entry** to complete with success on
that same head: not reported, running or skipped holds the merge; failed is red, and never waived as
flaky.

**Every merge is claimed and recorded** in the machine-wide merge log, so the merge driver and
another session never race one PR and who merged it is on record. Before merging or arming, run the
`merge-lease.mjs take` of `desk-ticket` Stage 7, in every lease mode: a non-zero exit stops the merge, as when
a run's claim still holds the PR's branch. Then:
`node ~/.claude/desk/bin/merge-log.mjs claim <n> <head> --by "session <your session name>"`. When
it refuses (exit 11), do not merge or arm it, and report the line it printed. Where another desk
path already merged, armed or claimed the PR, that line names who did it and at which head; any
other refusal (a usage error, an unreadable repo) is not another merger, so do not say it is. After: `merge-log.mjs record <n> <head> --by
"session <your session name>" --event merged` (`armed` for auto-merge, `disarmed` when you turn it off, `failed` when gh refuses).
`merge-log.mjs show --pr <n>` says who did. A PR merged with no line, such as one merged in GitHub's
own UI, gets one from `stop-review.mjs backfill [--dry-run]`: a `merged` line dated when GitHub merged
it, `--by hand` where GitHub's merged_by is §1 GitHub handle, `other` for anyone else, `why`
`backfill`. A PR with any line in the log already (a claim, an arming or a failure included) gets
none, so a PR is never given a second line.

**Merge holds.** A PR into §0 Default branch whose diff touches any glob in §4 Merge holds (for a
`<glob>#<key>` hold, changes that key of the file) is merged by a person, never by
the driver or by you, whatever §3 grants: the repo needs a manual step first (the hold says which).
The driver skips it and logs `HELD`; you put it under `WAITING ON YOU` with the hold's reason, the
PR link, its head SHA and the merge command `desk-pr`'s `references/opening.md` gives for a held PR, and it stays there until the user says they have merged it. The one hold
that is met with no person is one whose reason is a code-owner approval (it matches `code owner` in
any spelling) where the base's CODEOWNERS gives every held file to §1's handle alone: nobody else's
approval exists to give, so GitHub's own review decision and the gate decide that merge. Any other
owner keeps it held, and the hold's reason names them. A PR into any
other base (a feature batch's) deploys nothing, so it merges as any other; the hold falls on that
base's own PR into the default branch. The driver records it on the child's ticket as it merges, and
each pass names it under `WAITING ON YOU` against the promotion PR until that PR merges.

The other exception is a hold that names a hold check desk ships (`<glob>: <why>; desk checks:
<handler id>`) where §3 `merge-hold-routine` is `yes`: the driver takes the PR through the rest of the
gate, then runs each check once at the head (a handler in desk's own code, no shell, never the PR's
code), and merges pinned to that head only if every one passes and the head has not moved. A check
that fails is recorded with why, and is not run again until a new head; put that under `WAITING ON
YOU`. You never run a check yourself: it is the driver's. An item carrying command text (`; desk runs:
<command>`) is refused when config is read and holds for a person. A PR held for the person that goes
green pushes them once for that head, urgently where it is a base-red repair.

**Known flaky checks: the one written waiver.** A PR whose only red checks are named in §4 Known
flaky checks (`` `<check>: <glob> [<glob>…]` ``, or `` `<check>: <test file> > <test name>` `` for one
test in a check that runs others) is merged by the driver, pinned to its head, once
each of them is still red after the driver's two reruns at that head, the PR's files touch none of
the globs the row gives for that check, and nothing else in the gate is red or pending. It logs
`WAIVED <check>` (with the listed test it waived, for a per-test item), and once merged files a
ticket naming the check, any such test, the PR, the head SHA and the failing run (`desk-jira create`, under §3 `jira-create`). Where it cannot file one (§3 not `yes`,
Tracker `none`, or `create` refused), its log names the body file under `<state>/merge-driver/`:
put that under `WAITING ON YOU`. It never waives:

- a check the PR's diff could have broken (it touches one of the row's globs): logged as the waiver
  not applying, and red as ever;
- a §4 Required check, whatever the row says: branch protection enforces it, and merging past it
  would be a bypass (§3 `merge-bypass` is `never`). The driver records it as `merge_blocked` and you
  report the PR;
- a check the row does not name: it stays red;
- a check the row names only by its tests that failed in any other: each of its failure annotations
  (exit-code lines aside) must have a listed test's file as its path and a title that is that test's
  name, or ends with it after ` > ` or ` › `. One with no such annotation, whose annotations could not be read, or with ten or more (as
  many as GitHub keeps for a step, so the list may be cut short) is never waived, and the test's file counts as its path, so a PR changing it is not waived.

A draft red only on checks the driver would waive gets no fix worker: it leaves draft as a green one
does, and the driver reruns and waives them as above.

A row that does not parse stops the driver at start, naming the row; fix it with `/desk-setup`.
Unset waives nothing.

**State checks are never rerun.** A check §4 State checks names (`` `<check>[: verdict|approval]` ``;
unset, desk-gate.yml's `desk-review verdict` and `protected-path approval`) reads the PR's reviews,
approvals or title, so a rerun reads the same state and fails the same way. The driver logs each red
one with the error its run gave and reruns only the rest, so a PR red on nothing else gets no rerun
and no cooldown. A red `approval` check is recorded as `merge_blocked` `approval: … needs approval
from a human reviewer`, which desk-q and needs-you put to the person, unless its run started before
the head's newest APPROVED review or clean verdict (from any account): that run read the PR before the
approval, so its job is rerun once per head, and only a second red goes to the person. One whose error
line says no verdict or review is at the head, or counts that review's outstanding findings or open
requirement gaps, failed its verdict step, so it is read as a `verdict`
check; a `verdict` check is rerun the same way once per head for a newer clean verdict. A red `verdict` check with no
unclean review at the head (a review missing, for an older head, or in a form the gate rejects) goes
to a review worker that reviews the head and posts it, two review tries at each head outside the fix
tries below; the person gets it once a head has had both, named as a review that did not post. A
bare one (a title check, or a CI gate red because one of these is) red with no `verdict` or
`approval` check beside it is put to the person as stuck. Where a red state check
shares a workflow run with one red check to rerun, the driver reruns that check's job, not the run
(with more, the run, and its log says the state check is rerun with it). A row that does not parse
stops the driver at start.

**A red no rerun can change is never rerun.** A repo lists such CI steps by name under
`no-rerun-steps` in its `.github/desk-ci.yml` (`desk-ci`, *A repo's AWS runners*): checks of the PR
against its base, which a rerun repeats on the same merge commit. Where every red check of a ready PR
failed only at a listed step, or waits on such a job with `needs` and so only reports it, the driver
starts no rerun and no cooldown, and records `no_rerun` (`head`, `checks`) on the ticket
(`no-rerun.mjs`). The next pass sends its fix try with the error lines the job gave, and never counts
the check toward an outage. The list is read from the PR's base branch at origin. Any other red
beside them, a cancelled job, a step the runner killed, a read that failed or a repo that lists
nothing is rerun as below. An epic or promotion PR is too.

**A second rerun that would repeat the first can be skipped.** Every rerun GitHub accepts is recorded
once it has finished: its PR, head, check, attempt, result and error lines, in
`<state>/merge-driver/rerun-attempts.jsonl`. Before a second rerun, `second-rerun.mjs` compares every
finished attempt of each check it would cover. Where each failed with the same error lines every time,
the rule says skip. It says rerun where any has different or unreadable lines, was cancelled, timed out
or was ended by its runner, or is in §4 Known flaky checks. Config §3b "Skip a
second rerun that would repeat" decides what follows: `report`, the default, reruns as before and
records the result beside the rule's answer; `on` starts none, logs why, and the next pass treats the PR
as one red after both reruns; `off` weighs nothing. A skip is never counted as a rerun.
`node ~/.claude/desk/bin/second-rerun.mjs report`, in the repo, prints the skips, the wrong ones (a check
it covered went green when rerun at that head) and those with no readable result.

**Fix tries: what the driver cannot merge goes back to a worker, twice.** Each pass reads every
ready batch PR (`pass.mjs`, `fix-tries.mjs`). One still red after the driver's two reruns at its
head, and not waived above, or one GitHub reports in conflict with its base, has its ticket
requeued for a fix worker on the same branch and PR. That worker's briefing names each failing
check with its run URL, or the conflict with the files git lists, and the worker gets the fix as its
task (`AUTOPILOT_TASK`). The try is kept on the ticket as `fix` (`try`, `of`, `what`, `head`) and
appended to `fix_tries`, and a head gets one try at most. A conflict counts only conflict tries, so
tries spent on a check or a review still leave it two, and not one that left the PR mergeable until
a later merge to the base (each try records the base tip and merge base it was made at), up to five
repairs of any outcome per PR, after which the item names the files. After a repair the merge driver
holds a ready PR changing the same file behind the repaired one until it merges, goes red or parks,
or 60 minutes after the repair. A push that takes a PR the driver read as `DIRTY` out of conflict is
a repair too, a person's included, timed from when the driver saw it. After two tries, or a try whose worker
left the head where it was, the PR is not requeued again: the ticket records `stuck`
(`still red after 2 fix tries: <check>`, or the conflict) and it goes under `WAITING ON YOU`. A red
check whose job annotates an error line, or whose failed log names one, first gets one more worker
with those lines in its brief, once per PR and outside the two tries (`extra` in `fix_tries`), and
the stuck reason quotes the line. A check
§4 Checks workers can't fix names is never a worker's. A PR red only on such a check is stuck with
`<check> · <what fixes it>`. A PR red on one beside a fixable check is requeued for the fixable one,
and its briefing says the other is not the worker's to fix. A check red on two or more open PRs
(draft or ready) whose runs have completed, all with the same error line once ids and numbers are
taken out, and a line that names no file, reads as its deploy or preview platform failing, not their
code (a platform's own status with no Actions run counts by its description), unless another open PR
passes it. A PR into a branch other than §0 Default branch (a feature base, a feature batch's own
included), or into the batch's base while it is recorded red, is left out of that count: it waits on
its base's repair, not on a platform. The pass holds it
batch-wide, kept in the batch's state folder from pass to pass and recorded once on the batch's
queue as `platform_outage`: one `OUTAGE` line under `WAITING ON YOU` names the check and
the error line, and each PR red only on it is held with no fix try or stuck answer. The pass re-runs
it on one PR whose run has completed, the driver's 12-minute rerun gap after the hold begins, doubling
after each re-run that stays red up to 30 minutes. Once one run has been re-run §3b "Outage re-runs per run"
times at its PR's head (unset: 3; a re-run GitHub refused does not count) and stayed red, it re-runs the check no more until that head moves,
and its `OUTAGE` line names the check and the run for you. Where the `ci-rerun` class is not `yes` it
re-runs nothing: the line names the §3 row that says so, and needs-you lists the held PRs as one
`outage-hold` item on that row rather than one each. Still held 2 hours after it began, it is
escalated to you once, with a `PLATFORM OUTAGE` line saying how long it has lasted. Once any open PR
passes it, the hold and the record clear and the other PRs' runs are re-run. A re-run it cannot make yet (the PR's run still going, or the
preview build taken) is kept as owed, made by a later pass even after the PR that passed has merged,
and the PR gets no fix try until it is made. A check an outage holds never goes into a PR's stuck
answer. A check with no Actions run is never re-run: once the platform is
back, redeploy there or push to the PRs. A check red on the base too stays base red. A PR also red on
another kind of check keeps that check's route. desk-q shows each ticket's try and
what it is fixing. Usage pacing never holds a fix try: while 7-day usage is ahead of pace, new
tickets wait and fix tries still start, within the batch's worker count.

A PR held as base red is read against the base again on every pass, at the head its hold read. Once a
held check passes on the base, the pass releases it and it goes to a fix try at that head: it waits for
no rerun, and its branch is not updated from the base, which stays for a check red at the merge base
that was never held. desk-needs-you lists the base red item only for checks that do not pass on the
base now, and `done` on it reads the base again and says why the item stays.

Before any of these, on every pass, each open child is compared with its base: a migration the base
has renumbered since the child left it, that the child's own changed files still name by the old
filename, sends the child to a worker with the old and new names (`migration-renames.mjs`, kind
`renames` in `fix_tries`). That try is outside the two tries, once per rename, and a child naming
none of the renamed files is left alone. A PR in conflict goes to its conflict tries first. The merge
driver leaves that PR alone, red or green, until the pass closes the try, as it does for the person's
instruction.

Out of draft, a check §4 Check builds names gets its build from the pass as a draft's does (below),
where §3 `ci-rerun` is `yes`, once nothing a worker fixes is red or no try is left: a fix try beside
it tells its worker to leave it red, and a stuck reason never lists it as the person's. A build that
failed at a head behind its base goes to a sync try, one of the two tries; one that failed otherwise,
or with no try left, goes to the person with the build's last line, and desk-needs-you recommends a
worker on the PR for it. A re-run GitHub refused, or a build that could not start, is the person's,
with that step, and a check still red after its build and re-run is a red check like any other.
Without `ci-rerun`, it is a person's, with its command. A check that is, or failed at a step
that is, a §4 Pre-merge steps item is a person's, with that step. A stuck reason names
each check a worker could not fix with the step its run failed at (`Lint (failed step: Run eslint)`),
and `stuck` keeps the checks by name: desk-q and desk-needs-you drop any that has since gone green on
the PR, and stop showing the PR as stuck once none is left. A needs-you item whose blocker is a step
outside GitHub recommends nothing: it names the step.

Review feedback goes to a fix worker the same way, under the same two tries. A ready PR whose latest
desk-review at its head is not clean, with a P0 or a P1 (or a gap, under §3 `autopilot-judgement`
`yes`), gets a review fix, as a draft does. Where `merge-feedback-first` is not `no`, one with a
review thread left unresolved (one no clean verdict settles) or changes requested gets a feedback
fix: its briefing quotes each thread, and the worker validates each with `desk-review-response`,
fixes what is right, answers every thread with `gh pr comment`, pushes, and posts a fresh
desk-review on the new head. Once that worker has finished and pushed past the try's head, the pass
replies on each thread the try quoted and resolves it, so the next pass reads only what is still
open. A worker that cannot fix a thread parks naming it and what blocks it. Out of tries, the PR is
`stuck` with `review feedback still open after 2 fix tries: <each thread>`.

Every PR, whatever its title, merges on a clean review with no person's approval: desk-review, fix,
desk-review, merge. Where §4 Local review command is set, the driver merges a green PR only with a
clean verdict (§4 Clean review verdict) at its head, or one carried to it by clean merges of the base
alone. It reads the verdict itself, since green holds one only where CI runs a §4 State check reading
it. A P0, a P1 or an uncarried P2 blocks; a carried P2 does not. With no verdict or a stale one, it does
not merge, and the pass sends it to a review worker out of draft (`fix-tries.mjs` `verdictTry`), and
to the person once no try is left. A review at the head that is not clean goes to a fix worker where
it lists a P0, a P1, a P2 or, under §3 `autopilot-judgement`, a gap (`reviewFix`; P2s once nothing worse
is left, and a later round may carry one), and otherwise to the person. One whose verdict counts a finding
or gap it lists nowhere desk can read goes first to one review worker per head, draft or ready, which
posts the same review again with each one listed (`relistFix`). A gap the review tags `PERSON'S
CALL` earns no fix try and goes to the person, after any try the rest of the review earns: on a draft
or a ready PR, the needs-you item offers `answer`, and a worker on the PR carries out their call.
Under §3 `autopilot-judgement` `yes`, tagged gaps that are all the review leaves open and each end
`Recommended: <option>`, none of them reading as an ask category (`decisions.mjs` `ASK_TERMS`), go to
a review fix try instead: its worker carries out each recommendation
and logs it as a decision. One gap with no recommendation, in an ask category, or whose recommendation
needs a route §3 denies workers (a workflow dispatch with `worker-workflow-dispatch` not `yes`), sends
them all to the person, and so does a recommended gap still open after its try. A gap of that last kind
goes to the person tagged or not, its item naming the action and the row, so the person, or a session
allowed it, does it.

An empty commit carries a verdict as a clean merge of the base does: one with a single parent and that
parent's tree adds nothing to the PR's own diff, so a head reached from the reviewed commit by those
alone needs no fresh review. A draft's unclean verdict whose only open items are gaps is the exception: a
gap fix try settles its gaps with an empty commit, so that head goes to a review try, not another gap
fix try (`undraft.mjs` `undraftCall`).

With the `review-reuse` lever on (config §3b Phase 0 levers), the carry rests on what the review read
instead: after a rebase or any merge of the base, a verdict holds at the new head only while the PR's
own diff is unchanged and the base changed none of the files its `rests-on` line names, no dependency
manifest or lockfile and no repo configuration (`undraft.mjs` `restsOnCarries`). The undraft comment
and the driver's log name the base range checked, and say the head itself was not reviewed. Otherwise
the head is reviewed again, as with no verdict. A repo running desk-gate's `desk-review verdict` check
gets no saving from a carry, as with the carry above: that check reads only a verdict posted on the
head, so a head it holds red is reviewed again. That limit is kept on purpose: the gate is what a
writer's review attests at the exact head, and a carry the orchestrator decides is not an attestation
it can check, so `review-gate.mjs` still never reads one.

When such a carry fails over a clean review, the review try is narrowed where it can be
(`undraft.mjs` `targetedReview`). That applies when the PR's own diff is unchanged and the base changed
some files the review rests on but no lockfile, manifest or configuration file (`restsOnAlways`). The
try's brief then names those files and the PR's changed files that name one, and desk-review's
targeted round (its `targeted.md` reference) reads only them. Its review records what it re-reviewed and
what it carried from the earlier one, at which heads, and is read like any review at the head: a P0 or
P1 goes to a fix worker. Any other failed carry, or the lever off, gets the whole review.

The driver does not wait on GitHub's review decision: desk opens PRs from the person's own account,
and GitHub never lets an author approve their own PR. A person's approval holds a PR in two cases only.
One is a PR whose GitHub review decision is `REVIEW_REQUIRED`, because branch protection wants an
approving review. The other is a red §4 State check of kind `approval`. Either is recorded as
`merge_blocked` `approval: …`, red or green, and desk-q and needs-you ask the person. No rerun or fix
worker gives it the approval, though a red one is still rerun and repaired. The request is cleared
once that no longer holds the PR. A §4 Merge holds path still waits for a person whatever its review says.

Before a red check's approval goes to the person, a worker tries what a change on the branch can
clear (`fix-tries.mjs` `gateTry`, and `draftGateTry` for a draft, which stays one), read from the error lines the check's job gave. Protected files the
line names go to a protected-files try: its worker drops each change the ticket's criteria do not need,
or changes nothing and says which criterion needs it. One goes per head, only for a file no earlier one
judged, two at most per PR, outside the fix tries. A file still in the diff after its try is the
person's to approve. A line saying the gate reads no verdict at the head (none, a stale one, an old
format) gets a review try there first, under the review tries. A file count or a title alone is the
person's.

An `approval` check on a ready PR whose error line counts findings or gaps (`1 outstanding finding(s) at
<sha> (P0=0 P1=0 P2=1)`, `2 open requirement gap(s)`) waits on no approval (`counted-gate.mjs`). The
review at the head it counts, whichever account posted it (one of §4 Gate reviewers' where that row
names any), goes to one review fix with its P2s beside its P0s and P1s, and its gaps go the way a
desk-review's do. Where desk's own verdict at the head is clean and the check reads another account's
review alone, no try is sent: the PR is stuck saying whose review is missing. A gap in another account's
review that recommends acceptance is stuck too, naming that account, as an acceptance on the PR is
recorded on desk's own review alone. On any red review gate, however its line words it, the latest
verdict at the head from the accounts it reads (any account where neither its line nor §4 Gate
reviewers names one) decides: a clean one from another account starts no try, and a finding, a deferral
alone or a gap, in desk's own or another's, gets a try, on a draft as on a ready PR (`draftVerdictCall`).
With several such gates red, an open verdict on any one starts it while another waits on its reviewer or
the person, and its brief quotes every open verdict they read, P2s included. So does the extra try the
person sends with `fix`, which is refused while that review cannot be read from GitHub. Gaps alone,
without §3 `autopilot-judgement`, are the person's whoever posted them. A red check beside the gate that
only a person clears does not hold the try back: they are told of it, and the worker leaves it red. On the epic or promotion PR, which no fix worker takes, the driver
records `review gate: at <sha> …` in the check's own words. A line desk does not
recognise leaves the check the kind §4 gives it. A `merge_blocked` note naming a commit that is not
the PR's head is left out by desk-q and needs-you until the driver looks again.

A PR in conflict goes to a fix worker only where §3 `pr-conflict-unreviewed` (no one but the user's
handle, and no bot, has reviewed or commented on it) or `pr-conflict-reviewed` (someone has) is
`yes`, the rows a batch base's conflict reads too (`feature-branch.md`). Otherwise it goes under
`WAITING ON YOU` as `CONFLICT`, to resolve on its branch.

When the pass takes a PR out of draft, it comments on it: why it left draft, quoting the clean
verdict it read on that head.

**Start the merge driver at Stage 4, before the first worker finishes, unless the batch is handed
to the supervisor (it starts one itself): do not merge off your own turn cadence.** Merging tied to when a monitor happens to wake you is how a PR sits green and
unmerged: nothing undrafts, merges or retriggers it until the orchestrator's next turn.

The driver **refuses to start while §4 Merge holds is unset** (write `none` when nothing is held),
as it does for §4 Required checks and Merge method.

```bash
nohup ~/.claude/desk/bin/merge-driver.sh --tickets "ABC-1 ABC-2 ABC-3" --deps "ABC-3:ABC-1" \
  --log &
```

`--log` has the driver append its own output to `<state>/merge-driver.log`, so the command carries
no `>>` redirect: a redirect outside the working directory prompts every time, whatever the allow
rules say. **Where the batch is handed to the supervisor, do not start one**: it starts one driver for
all of the repo's handed-over batches (`--all-batches`, each batch merged onto its own base, the
author's open PRs read once per sweep) and starts it again after a reboot (*The supervisor*).

Each merge it makes is a `merged` line in the merge log naming the PR, the head it merged at, the
ticket and the driver as the merger; a refused merge is a `failed` line, never `merged`.
`node ~/.claude/desk/bin/merge-log.mjs show --pr <n> --latest` prints a PR's latest outcome as one
JSON line (merged, else armed and not since disarmed, nor failed by its armer: who, at which head,
when), and prints nothing when the log has none. A ticket's page in desk-q shows the same as its
Merge line, and flags a merged PR the log has no entry for as merged outside desk.

It loops every ~2 minutes over the batch's **ready** (non-draft) PRs by config §1's handle, **one at
a time**: skips a PR with outstanding review feedback where `merge-feedback-first` is `yes` (first
resolving each thread an earlier desk-review by that handle opened, once the latest desk-review
verdict reads as §4 Clean review verdict at the head; anyone else's thread stays), skips
a PR under a §4 Merge holds glob (logging `HELD` and the reason), disarming any auto-merge armed on
either, merges with §4 Merge method and `--match-head-commit <sha>` when the head is green, updates
a `BEHIND` PR with `gh pr update-branch` where §3 `pr-update-branch` is `yes` (only when it is
next in order: the first PR the loop reaches, BEHIND, running checks or past every hold before its merge,
that is not red, wants no approving review, has no merge_after or merge_order hold, is under the
day's cap and has a clean review at its head where one is wanted, unless a required check never reported there; a red one is updated where it is red only where the base was, takes its turn where it is
red only on checks the written waiver covers, and is otherwise rerun), updates a green PR the
same way where the base changed a §4 Stale-check paths glob since its merge base (GitHub reports no
`BEHIND` where the base need not be up to date; the person updates it where §3 does not grant it, and
it merges once green at the new head), runs `gh pr update-branch` at most `MERGE_DRIVER_UPDATE_MAX`
(default 3) times per PR per UTC day across every path that updates a branch (once more that day for
a PR first in order with no ready PR ahead of it, whose races are over: logged as the cap lifted; an
update asked for is logged `HELD` until its new head comes, asked once more after
`MERGE_DRIVER_UPDATE_STALE_MIN` minutes (default 45) without one, then `HELD` for a person, whichever
PR has the turn; one GitHub refuses is asked again until the cap; at the cap, one refused or never
landed is `HELD` with the cause and what a person does next; a
capped PR whose checks run, or that is green, keeps its turn, so no PR after it merges past it; one that
holds the turn at one head for `MERGE_DRIVER_HEAD_TURN_SECS` (default 1800) without merging is logged
`HELD as blocking` and passed over until it gets a new head or no other PR takes the turn), skips a `DIRTY` PR,
holds a green one that fails §4 Merged-tree check once merged into the base's head (run last before
the merge, in a throwaway checkout; recorded on the ticket as `tree_check`, which the pass sends to a
conflict fix worker under the same §3 conflict rows as a `DIRTY` PR, not to the person; an epic PR's
is noted on the queue's promotion (`merged-tree check: …`), which the pass reports to the person,
and cleared once it passes; a check
that timed out holds the merge for that loop only; with the row unset or `none` the log says none is
configured and it merges), and, where `ci-rerun` is `yes`, retriggers `gh run rerun <id> --failed` only once that run has
reached `completed`. It **never arms auto-merge** (the platform's idea of green is not the
config's) and never undrafts. It disarms an auto-merge armed on the batch's epic PR while that PR is
held for its children (a child not through, or holds they carried into the base), whatever §3b
"Promotion owner" says, and on a feature batch's promotion PR while a child has not merged into the
base, under "Promotion owner" `shadow` or `on` (`off` reads nothing): GitHub would merge either once
its required checks pass. `gate.mjs may-arm <n>` refuses to arm either on the same answer. Why a ticket's PR is not merging is recorded on the ticket as
`merge_blocked=` (a hold, behind without `pr-update-branch`, a PR held for unresolved threads on
two loops, green or red, naming the first, or one waiting on an approval), which `queue.mjs
render` shows and desk-q and needs-you list as needing the person, apart from held threads with a
fix try still left, which desk-q shows as merging. In `queue.mjs render` a done ticket reads
`DONE` only once its PR has merged (or it finished with no PR): `PR OPEN` while its PR is open,
`CLOSED` once it was closed unmerged. It
matches a ticket's PR by the recorded branch and base (above). `--tickets` is the starting set:
every loop also takes in each ticket in the queue, so a ticket admitted or requeued mid-batch is
merged with no restart. `--tickets` takes whitespace- or comma-separated keys and refuses (exit 2) anything that is not a key for this repo (§4 Ticket
key pattern, §4 Other work id patterns, or the Tracker-`none` forms), and `--deps` anything not
`<key>:<key>[,<key>…]`. Only one driver runs at a time (`<state>/merge-driver.lock.d`); a second
exits 1 naming the holder's pid. Two things it must get right or it makes the problem worse: **never
retrigger a run that is not `completed`** (per-PR `cancel-in-progress` kills the run in flight, and a
loop that re-reads too soon after a rerun sees the stale `completed` and fires again, starving the PR
forever) and **no preview build starts without its team's preview-build lease** (see below).

- **Merge on green as defined, not on the checks you like.** A red check is advisory only when §4
  Advisory checks names it, and waivable only by the driver under §4 Known flaky checks (above),
  never by you. Read checks with
  `gh pr checks <n> --json name,state,bucket` against the head SHA you will pin, or `awk -F'\t'` on
  the plain output: it is tab-separated and a name column that carries an emoji makes splitting on
  whitespace silently yield the wrong word instead of the verdict, and nothing ever merges.
- **Never bypass them.** `--admin` is not yours to use (`merge-bypass` is `never`).
- **A review gate can fail on a PR's first CI run when the review posts late.** Where a required
  check reads the posted review verdict: opening the PR triggers CI seconds before the worker posts
  its review. If the gate polls for the verdict briefly, a review posted inside that window passes
  the same run. Posting starts no run of its own: CI typically runs only on open, reopen and push.
  Otherwise confirm the verdict's SHA equals `headRefOid` and re-run the whole failed set once the
  run is `completed`. The driver merges on its next loop once the gate clears.
- **A PR that has gone `DIRTY` merges nothing.** Resolve it, then expect the re-review: that is the
  cost this stage exists to avoid paying seven more times. A conflict in a generated file (one whose
  header says it is generated) is resolved by taking `<default>`'s version and re-running only that
  generator.
- **A clean review that ran with no Codex seat is no clean review** where §3 `codex-review` is `yes` and the
  reviews subscription is a Codex one (`desk/bin/codex-seat.mjs`): its PR neither leaves draft nor merges. The
  pass sends the head for review again, twice at most and only while a Codex model can run there, then puts it
  to the person. A shadow review whose Codex seat read that head counts. A batch's epic PR, in draft or out of it, is held and reviewed
  again the same way, and `gate.mjs may-arm <n>` (`--merge` before a merge) refuses a session's own, and the
  person's, whose merge command desk prints behind it. It refuses too where it cannot read whether Codex reviews the
  repo, and with `--repo` naming a repo whose checkout it is not run in. A PR only a person merges is held the same
  way: desk-q, needs-you and the pass say its review has no Codex seat, or give that command, in place of asking for the merge.
- **Undraft only once the PR is done and reviewed with no findings**, and only where config §3
  `pr-ready` is `yes`, or is `ask` and the user approved undrafting for this batch at Stage 3 (the
  queue's `approved.undraft` is `true`), then do whatever is needed to merge it immediately. Under
  that batch approval, undraft without asking again, and add one line to `batch-notes.md` with the
  Edit tool each time: `- [<TICKET>] undrafted #<n> at <head sha>: §3 pr-ready is ask, batch approval
  given at Stage 3`. Declined, or never asked: report the PR as ready to undraft. Done and reviewed means the review verdict on the PR's **current**
  `headRefOid` reads as §4 Clean review verdict with nothing deferred and no requirement gaps, the
  screenshots are uploaded (or the body says nothing renders differently), and `mergeStateStatus` is
  not `DIRTY`. Where §4 Clean review verdict is plain text (`no findings`) rather than counts, a
  desk-review verdict marker reads clean only with every count it writes at 0, and a review with no
  marker only when it is the latest at the head, opens a line with that text as its outcome, states
  that nothing is deferred or carried, and names no deferred, carried or counted item; an unset row
  leaves every draft to the person. A review gate may pass with gaps open, so a gap count above 0 is a question for the
  user, not a merge: keep it draft, since the driver merges any ready PR that goes green. With §4
  Local review command `none`, there is no verdict: "reviewed" is then the user's call, so report the
  PR rather than undrafting it. A clean verdict on a conflicted head is spent the moment the conflict
  is resolved. Workers are denied `gh pr ready`, so every pass checks these facts for each done
  ticket's draft PR (`undraft.mjs`, whoever runs the pass, the supervisor included), with its checks
  green too (a red §4 State check other than `desk-review verdict` does not hold it: its reviewer
  reads only ready PRs, and the driver holds the ready PR until it is green), then runs `gh pr ready` and writes that `batch-notes.md` line itself. One whose checks
  are still running, or not yet listed at a new head by a workflow that skips drafts (for up to 30
  minutes, read live), or whose mergeability GitHub has not worked out yet, waits for a later pass. A wedged
  merge ref leaves a PR with no mergeability answer for good, so a draft or ready PR with none for 30 minutes
  (`DESK_UNKNOWN_SECS`) has its branch updated once with `gh pr update-branch` where §3
  `pr-update-branch` is `yes`, and with still no answer 30 minutes after that, or with no update
  permitted, it is the person's, named with how long and what was tried. The pass's deadline sweep also
  keeps each wait on the ticket as `waits`, with its start, its deadline and when it was escalated, once:
  an open PR with no mergeability answer is escalated when the undraft step or the merge driver makes it
  the person's (a draft's `DRAFT` line, or a ready PR's `merge ref:` note, said under WAITING ON YOU as
  `NO MERGE ANSWER`), or with neither acting on it, twice that limit after the pass first saw it; a handoff
  whose next session has not started 15 minutes after it, with no memory, usage, lock, base or maintenance
  hold open, is requeued once from its handoff stage (config §3b "Requeue an unstarted handoff", off unless
  set `on`), said in the report as `handoff not started … requeued` and listed in the check-in digest
  under `Checked instead of asking`, and its next 15 minutes run from the requeue. A requeue the queue
  refuses is tried again next pass. Missing that deadline too, it is under WAITING ON YOU as `HANDOFF NOT STARTED`, not requeued
  again; with the row `off`, the first miss is, with the requeue to run. A hold open past the deadline
  makes no requeue and no line until it lifts. While no slot is free to it (the batch's own all held and none to borrow, or
  the machine's or the repo's worker cap, or the machine's memory reservations, full), a pending handoff is instead listed under `waiting,
  nothing for you to do` as `waiting for a slot (held by <keys>)`, naming the cap where it is the limit,
  as desk-q shows it, and its 15 minutes start at the first pass that finds a slot free. One a running
  ticket's files hold back is listed there as `held by collision on <file> with <key>`, its 15 minutes
  starting once the file frees; until its session starts, its files hold back new tickets as a running
  ticket's do, though not other handoffs, which start in queue order. That list also
  carries what waits only for the next pass (the test-lock queue's `held for the next pass`, a memory
  share that no longer fits, a last round's upload still running), and nothing on it notifies. Each line stays listed while its wait is open, as one item to the decider, and
  a new escalation is recorded only once that wait ends and a new one starts. Any other draft it may not undraft is under WAITING ON
  YOU as `DRAFT`, with the reason and what to do. Either way it is recorded on the
  ticket as `undraft`; a feature spine is left to `queue.mjs approve`. **A draft the person put back
  to draft is theirs to hold**: one the pass undrafted before, or whose PR events hold a
  `convert_to_draft`, is recorded as `undraft` `held`. The pass then never undrafts it, re-runs or
  builds its checks, or sends it to a review or fix worker, and it is under WAITING ON YOU as `HELD` (desk-q and `/desk-needs-you` show it as needing the person). Their
  own `gh pr ready` releases it, or a hold they record until another PR merges (order-and-holds.md), and the driver merges it once green. The driver merges a ready PR,
  pinned, the moment it is green with a clean review at its head (never a PR under a §4 Merge holds glob). Under a §4 State check of kind `external`, that check passing at the head is the review there: the outside reviewer's, so the driver wants no desk verdict at that head as well, and the pass sends no review worker for one. A PR waiting on that reviewer is a line of the pass's report. Where the reviewer has posted no review across the repo for over four times its usual wait (at least an hour) while ready PRs wait on it, the pass puts one repo-level ask to the person in place of those lines, `gate reviewer down: …`, naming §4 Infra and security owner where it is set and holding a message to send as it is, what it blocks, and that the PRs wait for the reviewer if the person is silent; the ask goes on the reviewer's next review (`gate-reviewer.mjs`). It is raised only in working hours, Monday to Friday local time from the first §3b Check-in time to the last: outside them the pass line says the reviewer reads as down and when it will ask. An ask the person takes off the list is not raised again for the same quiet spell (the same "no review since" time). Each pass brings its text up to date under the same id, so a not-now on it holds for the whole outage; an outage after the reviewer has reviewed again is a fresh ask. A reviewer new to that record is read from GitHub first (its latest review, its recent waits, and when each PR began waiting), so an outage already under way reads as down at once, from when it began. Before the ask is raised or refreshed, its latest review across the repo is read again: one within its threshold, on PRs desk does not track, means it is only behind on desk's PRs, not down. Each down spell is kept as an outage, which the merge-time medians leave out: once a ticket's PR has merged, a pass reads its timeline from GitHub and splits its time into desk review rounds, undraft, the outside reviewer's wait and re-reviews, and last green to merge (`merge-stages.mjs`), shown as median and p75 on desk-q's repo screen and in the levers report. The same pass reads each merged PR's reviews for the findings that reviewer posted at a head desk had already called clean, after that verdict, classifies each by kind and logs it in the repo's `review-misses.jsonl` (a PR whose findings the model cannot classify is tried again hourly, and given up after three such tries; a GitHub read that fails is not one, nor a pass whose login could make no model call); a kind missed on two PRs or more becomes a checklist line, citing them, in the repo's `review-bar.learned.md`, which desk-review reads after the bar and only ever adds to (`review-misses.mjs`). The levers report shows that reviewer's re-reviews per PR and undraft-to-approval time before and after the first learned line. Do not arm auto-merge.
  Undrafting earlier pings the reviewer before the evidence is in.
- **A draft whose every red check was cancelled or timed out is re-run by the pass**, where §3
  `ci-rerun` is `yes`: those runs never tested the code. It keeps the driver's cap of two reruns per
  check per head and its 12-minute gap, in the same `reruns-<n>-<sha>` and `cooldown-<n>` files.
  Red again with a failure, or still red after both reruns, it goes on as any red draft does.
- **A draft with a stale review or a red check goes to a worker before it reaches you.** A verdict
  for an older head still holds at the current one when every commit since is a clean merge of the
  base, and the ticket records it as carried from that commit. Otherwise a draft with no verdict
  readable at its head goes to a review worker, two review tries at each head and never one of the
  fix tries (`fix-tries.mjs` `reviewTry`). At §3b "Review tries: only on a change" `on`, the
  second of them, on a draft or a ready PR, waits until something changes after the first ended: a
  commit, a new review or a check changing state (`roundUnchanged`); `report`, the default, sends it
  and logs `would_skip_round` to `review-rounds.jsonl`. A draft with a red required check goes to a fix worker with
  each check's name and run, within the same two tries as a ready PR's fixes (`draftChecksFix`).
  A red §4 State check is never that worker's: its brief names it as one to leave red, and beside
  only checks a person runs it is stuck, naming each and the step it failed at. A fix worker that
  pushed nothing posts no review, since the head it would review is unchanged.
  desk-gate's own verdict check reads only the head, so a draft red on it alone goes to a review
  worker. Such a draft is under WAITING ON YOU only once those tries are
  spent, or when its red check is one §4 Checks workers can't fix names. With the `failure-class`
  lever on and §3 `ci-rerun` `yes`, a draft whose checks a worker would take all have error lines
  classed runner or resource is re-run once first; red again, its fix try says one rerun was tried.
  With the lever on or off, so is one whose runs failed only while setting up the runner (a dependency
  or browser install, a checkout, a cache restore), before any test ran, or one whose job says every
  test passed and only CPU budgets failed (`only CPU budgets failed: <suite> …`). A ready PR's is the driver's
  rerun, which the pass names, or the pass's own where no driver runs.
  With the lever on or off, so is one whose checks' failed logs name no file the PR changes (a flaky
  test elsewhere, or a job that crashed with no failed test): every path in the failed log is read,
  not only its first error lines, and matched against the PR's added, renamed and edited files by
  repo path and by file name; a path the failure names in a changed file's own folder counts too. That rerun
  takes every job of each run, so a job reading other jobs' results (a test-report gate) reads the
  new ones.
- **A draft red only on checks §4 Check builds names gets their build from the pass**, where §3
  `ci-rerun` is `yes` (`check-build.mjs`): the row's command runs once per head on the host, from the
  pass's clean checkout of origin's default branch (`<state>/live-read-checkout`, the one Live reads
  run from), never the ticket's worktree, so no script or file the worker wrote runs. It receives the
  PR's tree as `DESK_CHECK_TREE`, a clean checkout of the head the pass owns
  (`<state>/check-trees/<n>`, reset to the head before each build and removed once the PR merges or
  closes), with the head's SHA as `DESK_CHECK_HEAD`; a command that ignores them builds the default
  branch. The command must install and write nothing in the default-branch checkout: a file left
  there, an ignored one included, makes it dirty for every later check build and live read. Where
  either checkout cannot be made (a failed fetch, a dirty checkout), nothing runs and the draft goes
  to the person with the reason. It runs detached so a pass that ends leaves it running,
  with its output and exit code under `<state>/check-builds/`. It starts on the first pass that sees the
  check red, whatever else is still running. Once it succeeds, the pass re-runs those checks with
  `--failed`, after any check still running in their own run finishes (GitHub re-runs no run in progress). A command that fails at a head behind its base goes to a sync try (`fix-tries.mjs`
  `syncFix`, one of the fix tries): its worker merges the base, fixes what the merge breaks in a commit
  of its own and pushes, and the pass builds the new head. A command that fails at a head up to date
  with its base, or a check still red after the re-run, goes to the person with the command, its exit
  code and its last lines; it is not run again at that head. A worker never runs it,
  and never parks on it: a worker whose park asks only for that build (every clause names the check or
  its command, or lists the steps it did not reach), while its open draft is red on those checks alone, is recorded done at harvest
  (`undraft.mjs` `buildPark`), so this step builds it. A park that asks anything else stays a park.
  A PR out of draft gets the same build from its fix tries (`fix-tries.mjs` `fixCall`, which asks
  `undraft.mjs` `buildCall` about those checks alone), once no check a worker fixes is red or no
  fix try is left. A command that finds its image already there and builds nothing still exits 0, so
  the checks are re-run all the same. Where `ci-rerun` is not `yes`, nothing is built or re-run, and a
  draft red only on those checks goes to the person with the command, saying it was not built for
  that reason (`undraft.mjs` `unbuiltCall`).
- **A conflicted draft goes to a fix worker, not to `DRAFT`**, where §3 `pr-conflict-unreviewed`
  (no one but the user's handle has reviewed or commented) or `pr-conflict-reviewed` (someone has)
  is `yes`: it merges `<default>` in, reviews its new head and posts that review, within two tries of
  its own, one per head (`fix-tries.mjs` `conflictFix`): tries of another kind leave a conflict its own. A new head it leaves with no review of its
  own is a stale review, so it goes to a review worker as above. Such a draft reaches WAITING ON YOU
  only once its tries are spent, as `STUCK` with what the last try reported.
- **Every preview build takes a unit of its Vercel team's preview-build lease first, where PRs
  deploy previews (§4 Vercel set).** A shared preview builder can OOM concurrent builds against each
  other: seven triggered together have given one `Ready` and six `Error` (exit 137), and **two** PRs
  opening a minute apart have killed *both* builds. The lease is keyed on the team (the first item
  `desk-env list vercel` prints), not the project, so it spans every repo, batch and session on this
  computer whose builds share that builder, and a PR takes one unit for every preview it triggers (a
  monorepo PR's app, docs and catalogue count once). Its size is the machine profile's
  `preview-build-slots` row (default 1), and its mode the `preview-build` entry of `lease-kinds`
  (`desk-env lease mode preview-build`): `off` takes nothing, `shadow` takes it without waiting and
  logs a would-refuse, `on` waits. A worker or session takes it (`desk-env preview-slot`) before
  opening its PR and before every push to it (`desk-pr` §4 *Before opening the PR, and before every
  push to it*; a worker's `push-retry.mjs` takes it for each push). The merge
  driver takes it before rerunning a red check whose name says it is a preview (Vercel, Netlify or
  preview), and before updating a BEHIND PR's branch, labelled `<repo>#<n>`; while every unit is held
  it reruns or updates nothing and logs that the PR waits on the preview build, then tries again next
  loop. The pass does the same before each push it makes to a worker's branch, and leaves the push for
  a later pass while every unit is held. So does a batch base sync's push of the base, the merge
  push and the push recreating a base missing on origin, labelled `<repo>#<n>` for the base's open promotion PR or `<repo>@<base>`
  without one: the pass's sync
  leaves it for a later pass, and the base gate's sync waits for the unit. A unit has no owner: the build outlives what
  started it, so the unit lives until it is released or its 1200 seconds pass (`desk-env lease list`).
  Serialise any retrigger you start by hand the same way. Where this applies, it, not review or CI,
  caps how fast a batch can merge, and it is what a red preview-deploy check almost always means.
  Where config §3 `read-vercel` allows, read the build log before treating it as broken code:
  `vercel inspect --logs <url> --scope <team slug from §4 Vercel>`, looking for exit 137 or "Out of
  Memory".
- **A merge into a batch base, and the empty commit that opens a promotion PR, take the base's unit
  too**, labelled as the base sync's is (`<repo>#<promotion PR>` once that PR is open, else
  `<repo>@<base>`), so the base's builds share one unit: each is a push to the base, so a preview
  build of it. A refused merge leaves a build in flight's unit as it was. While every
  unit is held the merge driver leaves the green PR unmerged that loop and logs that the merge waits
  for the preview-build slot, and the pass pushes no commit, records nothing on the promotion PR and
  opens it on a later pass. A merge into §0 Default branch takes none: its build is production, which
  the lease does not cover.

**Act, do not watch.** The failure this stage exists to prevent is a green PR sitting unmerged while
the orchestrator reports on it. If a PR can be merged, merge it before writing the next status
table; if a build is red and nothing is in flight, retrigger it. When asked why a batch is slow,
answer with the specific thing being waited on and what is already in flight against it.
