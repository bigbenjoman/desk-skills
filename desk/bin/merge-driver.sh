#!/usr/bin/env bash
# Serial merge driver for an autopilot batch. Start it at Stage 4, before the first worker finishes:
#   nohup ~/.claude/desk/bin/merge-driver.sh --tickets "ABC-1 ABC-2 ABC-3" --deps "ABC-3:ABC-1,ABC-2" \
#     --log &          # appends to ~/.desk-autopilot/<slug>/merge-driver.log
# Run it from inside the repo (or with DESK_REPO_DIR set): the repo decides which config applies.
#
# --tickets  the batch's ids (whitespace- or comma-separated), each one `desk-env ticket-kind` accepts:
#            a §4 Ticket key pattern key, a §4 Other work id patterns id, or with §4 Tracker `none`
#            `issue-<n>` or a lower-case kebab slug. Case-sensitive as written. These are the starting
#            set: every loop also takes in each ticket in the queue (`queue.mjs admit`, a requeue), so a
#            ticket that joins the batch mid-run is merged with no restart. Only the standing batch's
#            loop in an --all-batches sweep may pass it empty, for an empty standing queue.
# --deps     space-separated succ:pred[,pred] — succ is released (state=triaged, moved to the front of
#            the spawn order) once EVERY pred's PR has merged. Chain only real file collisions.
# --log      append stdout and stderr to <state>/merge-driver.log (no value: the file is fixed).
# --batch    the named batch whose queue and state it drives, as DESK_BATCH=<name> does.
# --all-batches  in place of --tickets and --deps: one driver for every handed-over batch of the repo,
#            as the supervisor runs it (merge-driver-repo.sh). Each sweep reads the author's open PRs
#            once and runs one loop of this driver per batch, onto that batch's base.
# --base     only inside such a sweep, in place of --tickets and --deps: the light loop for a base no
#            live batch owns, under the standing batch's state and §3's grant. It reads the author's open
#            PRs into that base with their bodies: each no ticket owns and carrying desk's body fence
#            (pass/ticketless-prs.mjs) or not, out of draft, goes through the gate as a desk PR no ticket owns
#            does (DS-1460). Its own records, the base-red one too, are kept
#            under <state>/merge-driver/bases/<base, its slashes as ~>, apart from the standing batch's.
#
# Which PRs are the batch's: open, authored by config §1's GitHub handle, based on §0 Default branch
# (never a promotion PR such as main -> production), and whose head branch is the branch recorded in
# the queue for that ticket (setup-worktree.sh made it). Only where no branch is recorded does the
# driver fall back to the id in the title or branch, bounded so `BUG-119` never matches `BUG-119-5`
# or `BUG-1190` while `fix/BUG-119-login` does. An epic batch not in feature mode has one more: its
# epic PR, the base into §0 Default branch, recorded as the queue's promotion (epic_pr). Out of draft
# it is gated and merged as a child is, unless its children carried §4 Merge holds into the base.
# And the desk PRs no ticket owns, as the pass records them on the queue (`ticketless_prs`,
# pass/ticketless-prs.mjs): one carrying desk's body fence, open and out of draft, goes through the same
# gate with no ticket, so nothing is noted on a ticket and no fix or review worker is sent; once merged,
# the next pass drops its record. One with no fence (`fence: false`) is adopted the same way (DS-1460):
# green and clean-reviewed at its head, it merges under §3's own grant. Into §0 Default branch it merges only where §4 Main deploys production is `no`, read
# afresh at the merge: at `yes`, or unset, it is held, and one needs-you item asks the person to merge it.
# One desk opened for its own housekeeping (housekeeping.mjs: a design-folder move, or desk's scripts brought up
# to date) that the person approved in needs-you is taken out of draft and goes through the same gate at the
# head approved, or one only clean updates from its base brought it to, where that approval stands in for the
# clean review and for §3's own grant.
# And, in the standing batch's loop only, the open Dependabot PRs into its base, where §4 Dependabot merge
# admits their bump (dependabot.mjs: `patch`, or `minor` for patch and minor; a major bump, a grouped
# update or a title with no plain "from X to Y" never), or §3b "Unblock: untended Dependabot PRs" is on
# and a patch or minor one has been open for over 7 days. Each goes through the gate as a desk PR no ticket
# owns does, the row and its title's bump read again at the merge. Into §0 Default branch where §4 Main
# deploys production is not `no`, it is held and one needs-you ask offers the person merge or leave: on
# merge, the driver merges it once the rest of the gate passes; the ask goes once the PR is closed.
#
# Per loop, every ready (non-draft) batch PR is considered in turn, and the first that is mergeable
# is merged; one merge per loop, because a merge moves the default branch under every other PR. A
# PR that cannot merge is skipped with its reason logged and never blocks the others:
#   - adds or changes a design file          on any base: a file under §2 Design canvases directory the
#                                            diff adds, changes, or renames or copies in (gate.mjs
#                                            designFiles; canvases live on refs/desk/designs). Each file
#                                            and its folder's fix (`desk-design publish` then `git rm -r
#                                            --cached <folder>`, or only the git rm for an unpacked design) is named in the
#                                            log and as merge_blocked (`design files: …`), and an armed
#                                            auto-merge is disarmed. A diff that only deletes them, or
#                                            changes only folders §0 Default branch still tracks
#                                            (legacy), merges
#   - touches a §4 Merge holds path         held for a person, with the hold's reason, when its base
#                                            is §0 Default branch; into any other base it merges, and
#                                            the hold falls on that base's own PR. A hold whose reason
#                                            is a code-owner approval is met, and holds nothing, where
#                                            the base's CODEOWNERS gives every held file to §1's handle
#                                            alone (gate.mjs codeOwnerHolds); any other owner is named.
#                                            Where every hold it
#                                            touches names a hold check desk ships (`<why>; desk
#                                            checks: <handler id>`, host-actions.mjs) and §3
#                                            merge-hold-routine is yes, it goes through the rest of
#                                            the gate, then the driver runs each check once at the
#                                            head, with no shell and no checkout, and merges pinned to
#                                            that head only if all pass and the head has not moved. A
#                                            check that fails is recorded (`merge hold: …; check
#                                            `<id>` failed at <sha>: <why>`) and never run again at
#                                            that head. Held for a person and green, the ticket records
#                                            the head (hold_green), and the pass pushes once for it
#   - review feedback outstanding            a CHANGES_REQUESTED decision or an unresolved thread,
#                                            unless §3 merge-feedback-first is explicitly `no`
#                                            (unset, ask and yes are all the strict default). A
#                                            thread an earlier desk-review of the author's opened is
#                                            resolved once the latest desk-review verdict is clean
#                                            (§4 Clean review verdict) at the head (review-threads.mjs);
#                                            anyone else's stays. Held so on two loops, green or red
#                                            (a red one is not rerun), it is recorded as merge_blocked
#                                            (`review feedback: …`, naming the first thread); pass.mjs
#                                            sends the feedback to a fix worker (fix-tries.mjs
#                                            feedbackFix), and to the person once no try is left
#   - no clean review at its head            where §4 Local review command is set, green is not enough:
#                                            the latest desk-review verdict must be clean at the head
#                                            (§4 Clean review verdict; review-threads.mjs verdict), or
#                                            carried to it by clean base merges and empty commits alone (undraft.mjs
#                                            verdictCarries), or with the review-reuse lever on by a
#                                            rebase or base merge that moved none of the files its review
#                                            rests on (restsOnCarries). A carried P2 does not hold it. Held, it is
#                                            logged, and the pass sends it to a review worker
#                                            (fix-tries.mjs verdictTry), or to the person
#   - DIRTY                                  a conflict needs resolving and a fresh review: pass.mjs
#                                            sends it to a fix worker (fix-tries.mjs)
#   - BEHIND                                 updated with `gh pr update-branch` where §3 pr-update-branch
#                                            is yes (once per head), else parked for a person. It is
#                                            updated only when it is the loop's next in order: the first
#                                            PR the loop reaches, BEHIND, running checks or past every hold before
#                                            its merge, that is not red, wants no approving review, has no
#                                            merge_after or merge_order hold and is under the day's cap;
#                                            the rest wait their turn. One that has held the turn at one
#                                            head for MERGE_DRIVER_HEAD_TURN_SECS without merging is passed
#                                            over (turn_passed). A red one is updated where it is
#                                            red only where the base was (as below); red only on checks
#                                            the written waiver covers, it takes its turn; else rerun.
#                                            Every update-branch, on this path or any below, counts toward
#                                            MERGE_DRIVER_UPDATE_MAX per PR per UTC day, past which it is
#                                            logged and not run, but once that day for a PR
#                                            first in order with no ready PR ahead of it
#                                            (cap_lift). Where a base merge has fixes to run (§4
#                                            Format, or §4 Codegen for a check mapped to codegen), no
#                                            update-branch runs for a PR a ticket owns: the ticket's
#                                            `base_sync` asks the pass for a sync try, whose worker merges,
#                                            runs those fixes and commits them before it pushes, and each
#                                            ask counts toward that cap (update_branch, DS-1503). A PR no
#                                            ticket owns has no worker, so it is still updated (format_route).
#                                            Until it lands, an update asked for is
#                                            logged HELD (behind). One that gives no new head in
#                                            MERGE_DRIVER_UPDATE_STALE_MIN minutes (45) is asked once more; when that
#                                            one gives none either, the head is HELD for a person (stale_update).
#                                            At that cap, one GitHub refused or that never landed is HELD with
#                                            the cause and what is needed next (capped_hold)
#   - its checks are stale                  green, but the base changed a §4 Stale-check paths glob since
#                                            the PR's merge base, which GitHub reports as no BEHIND where the
#                                            base need not be up to date: updated as BEHIND is, so it merges
#                                            once green at the new head (checks_current); with the row unset
#                                            or `none` it merges as it stands
#   - the base moved since its checks ran    green, but the base gained commits after the merge commit its
#                                            checks ran on (base-sync.mjs prRecheck: those made after its
#                                            head commit, less MERGE_DRIVER_RECHECK_SLACK_SECS, default 300),
#                                            changing any file: updated as a stale PR is (recheck_current),
#                                            the next in order only, as BEHIND is, so two PRs green alone
#                                            never land untried together. Under §4
#                                            Re-check on a newer base: unset or `any` by default, `none` to
#                                            merge as it stands, or a scope command whose empty suite list
#                                            for that base change merges it without. Where the base's
#                                            protection does not require an up-to-date branch, a base
#                                            change touching none of the PR's own files merges it behind,
#                                            and only one it overlaps updates it (recheck_current);
#                                            unreadable counts as required. Each update of a
#                                            branch from the base is recorded on its ticket as `recheck`,
#                                            merge-stages.mjs's re-check stage
#   - UNKNOWN past the limit                 no mergeability answer (a wedged merge ref): updated once with
#                                            `gh pr update-branch` where §3 pr-update-branch is yes, then
#                                            noted for the person (unknown_age)
#   - fails §4 Merged-tree check             last before the merge, its head merged into the base's head
#                                            in a throwaway checkout must pass the check (base-sync.mjs
#                                            prTreeCheck), once per head and base commit. GitHub reports
#                                            no conflict for two PRs that each add the next migration, nor
#                                            BEHIND where the base need not be up to date. A failure is
#                                            recorded on the ticket as tree_check and logged with the
#                                            command; pass.mjs sends it to a fix worker as it does DIRTY.
#                                            The epic PR's is noted on the queue's promotion, which the
#                                            pass reports to the person, and cleared once it passes
#                                            With the row unset or `none` it merges, saying none is set
#   - an approving review required           GitHub's review decision is REVIEW_REQUIRED: recorded as
#                                            merge_blocked (`approval: …`) for the person, red or
#                                            green; a red one is still rerun and repaired
#   - a red approval state check             a §4 State check of kind approval is red: recorded as
#                                            merge_blocked (`approval: …`) for the person, and not
#                                            rerun, so no cooldown is scheduled for it; one whose run
#                                            started before the head's newest approval is rerun
#                                            once per head instead (approval-rerun-<n>-<sha>)
#   - not green                             "green" is desk-config.md's one definition, evaluated by
#                                            gate.mjs (shared with desk-clearance); a head must stay
#                                            green across two loops before it merges, so a check that
#                                            passes before the rest of CI has even queued cannot land it.
#                                            A check no §4 row names that has sat queued, never started,
#                                            on a self-hosted runner for 20 minutes is logged "<check>
#                                            queued on an offline runner since <time>" and still holds
#                                            the PR, but not the red base's repair, whose required checks
#                                            are green; each loop keeps those runners, with the runs
#                                            queued on them, in <state>/offline-runners.json, one
#                                            needs-you item per runner (gate.mjs offlineQueued)
#   - waits on the person's step            its ticket's merge_after names blockers in no batch that are
#                                            steps only the person takes: held, green or not, until
#                                            pass.mjs reads each Done in Jira and lifts it
#   - merges after another ticket's PR       its ticket's merge_order names tickets in the batch it shares
#                                            files with (or that triage judged it needs only to merge
#                                            after): held, green or not, until pass.mjs reads each one's
#                                            PR merged and lifts it
#   - waits on the person's instruction      its ticket's fix is the person's instruction (needs-you
#                                            resume) or a migration rename try, and
#                                            pass.mjs has not closed it: held before any
#                                            other step, with nothing rerun or updated, and read again
#                                            just before the merge
#   - shares a file with a repaired PR       a PR whose conflict repair finished (fix-tries.mjs), or that a
#                                            push took out of DIRTY (a hand repair), goes first:
#                                            a ready PR changing a file it changes is held, naming it, until
#                                            it merges, goes red or parks, or 60 minutes after its repair.
#                                            Repaired PRs are not held behind each other
#   - refused by `gh pr merge`               backed off for 10 minutes, then retried
#   - its base is red                        the newest completed run of a §4 Required check on the base
#                                            failed (base-red.mjs, read once per loop down its newest
#                                            commits, each commit's completed runs kept for 30 minutes,
#                                            5 while one failed, so a rerun that passed shows,
#                                            and every other read sent with the ETag of its last
#                                            answer, so an unchanged one is a 304 the limit does
#                                            not count; both in <state>/merge-driver/base-runs.json, as each PR's file
#                                            list at its head is in pr-files.json): no PR merges into it but its repair ticket's
#                                            (base-red-<base>-<spell start>), and the loop logs the hold naming the
#                                            check. The record it keeps in <state>/base-red.json is the
#                                            pass's to report and repair; it goes once the check passes
#                                            there. A base GitHub could not be asked about (an API
#                                            error or limit, or base-red.mjs failing) takes no merge,
#                                            logged as "base unreadable on <base>", until a later loop
#                                            reads it. One whose reads all answered with no completed
#                                            run merges as before, logging that its state is unknown,
#                                            unless it was red: then the red read stands, and so does
#                                            the hold, until a completed run reads green.
#                                            A §4 Required check with no run at all on those commits
#                                            (one that runs only on PRs, such as a review gate) is
#                                            left out, so the base reads by the checks that run there.
#                                            A feature base is read by §4 Base checks where that
#                                            row names any; one with no run of them on its tip 30
#                                            minutes on merges as before, logging that it has no CI
#   - a self-hosted runner is missing        the pass's health check (health.mjs runner) recorded a job
#                                            a §4 Required check needs queued 15 minutes with no
#                                            online runner for it in the repo's runner.json: nothing
#                                            merges, logged as "merges paused: …", until a later check
#                                            finds one online
# The one red that merges is a written waiver: every failing check is named in §4 Known flaky checks,
# none is a §4 Required check (merging past one is a bypass, and §3 merge-bypass is never), the PR's
# files touch none of the paths the row gives for it, each is still red after two reruns the driver
# had accepted at this head (the last given its cooldown to report), and the rest of the gate passes. It is logged `WAIVED <check>`, confirmed across two
# loops like a green head, and once merged a ticket naming the check, the PR, the head SHA and the
# failing run is filed with `desk-jira create` where §3 jira-create is yes (otherwise the log names
# its body file). A row that does not parse stops the driver at start.
# The merge is pinned with `--match-head-commit <the sha the gate evaluated>`. Once it lands, the
# merge log's `merged` line (merge-log.mjs) names the PR, that head, the ticket and this driver; a
# refused merge writes `failed`, never `merged`. Then `queue.mjs merged <TICKET>` records merged_at on the ticket and its line in <state>/eta-history.jsonl,
# and puts the merge time beside the ticket's first ship estimate in <state>/eta.jsonl. Where §4 Tracker
# is jira and §3 jira-close-own-merged is yes, a ticket with no other PR still open on its key, by
# anyone, is then moved to §4 Done state and read back. A PR merged into a batch base, or any merge
# where §4 Done when is production, is marked done_when=due instead (with production, moved to §4
# Review state), and the pass makes the Done move once it reaches the default branch or production.
# A PR adopted with its ticket (queue.mjs adopt or takeover) whose ticket is left To Do or in §4
# In-progress state is then moved to §4 Review state under §3 jira-transition, as a worker's Stage 8
# moves its own, and read back; where that row is not yes the move goes on needs-you (adopted-move.mjs).
# Unless the merge lease kind is off, the claim, the merge and those records happen inside one merge
# lease hold for the repo and the PR's base (merge-lease.mjs), released once the ticket's merge is
# recorded: with the ledger lever on, the ticket ledger is read first and a merge or armed auto-merge
# it records at this head stops the merge (in shadow, the lease log records a would-refuse). With the
# kind on, a merge call that does not return within its bound releases the lease and is noted as
# unconfirmed.
# A ticket that is Done then has the GitHub issues its web links name closed by linked-issues.mjs, each
# once every ticket linking it is done, under §3 gh-close-linked-issue. With §4 Tracker none, a merged
# `issue-<n>` ticket's issue is closed by issue-close.mjs where its PR's `Closes #<n>` did not close it
# (another base, a squash that dropped it), with a "Merged in #<pr>" comment, under §3 gh-issue-close;
# a follow step left for later does not hold it open.
# Where §3 ci-rerun is yes, a red PR whose runs have all completed gets `gh run rerun --failed` on
# the runs behind its failing non-advisory checks, at most twice per check per head, 12 minutes apart.
# A check still red after both goes back to a fix worker: pass.mjs reads reruns-<n>-<sha> and
# cooldown-<n> in <state>/merge-driver for that, so their names and contents are shared with it.
# With config §3b "Skip a second rerun that would repeat" on, one that failed the same way in both its first
# run and its rerun goes back after that one, listed in rerun-skips-<n>-<sha> (second-rerun.mjs).
# One red only at CI steps the repo says a rerun cannot change goes back at once, with no rerun (fixed_red).
# A red §4 State check reads the PR's state, not its code, so it is never rerun: each is logged with
# the error its run gave. One of kind `approval` is recorded as merge_blocked (`approval: …`) for the
# person, unless its run started before an APPROVED review of the head or a clean verdict at it,
# whichever is newer: that run read the PR before the approval, so its job is rerun once per head.
# One of kind `verdict` the pass sends to a review worker (fix-tries.mjs verdictTry).
# It never undrafts a child PR, and never arms auto-merge (the platform's idea of green is not this one); an
# armed auto-merge on a held PR, or one with feedback outstanding, is disarmed, and so is any armed
# auto-merge while §4 Merge extra checks names a check (gate.mjs autoMergeHold). So is one armed on the
# batch's epic PR while it is held for its children (a child not through, or holds they carried in), and,
# under §3b "Promotion owner" shadow or on (off reads nothing), one on a feature batch's promotion PR while a
# child has not merged into the base: GitHub would merge either once its required checks pass, landing a
# half-finished epic. Both read batch-state.mjs promotionReadiness, as `gate.mjs may-arm <n>` does, at most once
# every 5 minutes, and say in one line why and which children are open. The one PR it may undraft
# is a feature batch's promotion PR, which it owns: once green with the base gate passed at its head,
# under §3b "Promotion owner" on and §3 pr-ready (promotion-owner.mjs). Every loop, at most once every
# 5 minutes, it records the batch's open promotion or epic PR's owner and next step on the queue's
# promotion, and syncs a feature base that lags past half of §3b "Promotion lag cap (hours)". Under
# §3b "Promotion merge" yes it merges that promotion PR once out of draft and green, on the merge path
# every merge takes (promotion_pr), pinned to its head: on the row alone into the default branch where
# §4 Main deploys production is no, else only at the head and target the person approved
# (promotion-owner.mjs approve, covers). Under the row yes the epic PR takes the same grant.
#
# Refuses to start unless the merge class's standing answer lets it (desk-env mergeGrant, standing.mjs):
# config §3 standing-merge `yes` or `tap`, or, unset, autopilot-merge AND pr-merge-green both `yes`, or
# each `yes` or `ask` and the user approved merging this batch at Stage 3 (`queue.mjs set-batch
# approved.merge=true`); or while another merge driver is running. It reads that again before every merge
# and stops once it no longer holds (a new batch carries no approval). Short of `yes`, a PR merges only
# at the head and into the target the batch's tap approved (`queue.mjs approve-batch`, recorded as
# approved.merge { batch, target, heads }); one it does not cover is held and kept in the queue's
# merge_tap (`queue.mjs tap-merge`), which needs-you shows as one item for the batch, so a head that
# moved after the tap is asked again. A merge made under the batch's approval is noted in
# <state>/batch-notes.md, and one under standing-merge `yes` in <state>/taken.jsonl (Taken for you).
# Where nothing grants it, the orchestrator reports green PRs and the user merges.
#
# Environment, for tests and for checking by hand:
#   MERGE_DRIVER_RELEASE_ONLY=1  one release pass, then exit 0
#   MERGE_DRIVER_ONE_LOOP=1      one full loop (join, release, at most one merge), then exit instead of
#                                sleeping: 0, or 1 when the PR list could not be read
#   MERGE_DRIVER_SWEEP=<pid>, MERGE_DRIVER_LOOP=<n>, MERGE_DRIVER_OPEN_PRS=<file>
#                                set by --all-batches for each batch's loop: the lock it runs under is
#                                that pid's, n numbers the sweep, and the open PRs are read from the file.
#                                Its one loop exits 10 after a merge and 11 with ready PRs left.
#                                MERGE_DRIVER_STANDING_LOOP is set when the sweep runs the standing
#                                batch's loop (offline_record)
#   MERGE_DRIVER_DUE=<file>      set by --all-batches too: a loop that merges nothing and leaves a PR
#                                confirming appends the epoch its hold ends, so the sweep waits only that long
#   MERGE_DRIVER_LIST_LIMIT=<n>  with --all-batches, the most open PRs its one list reads (default 1000);
#                                a list that long has each batch list its own that sweep
#   MERGE_DRIVER_LIST_RETRY_SECS=<n>, MERGE_DRIVER_LIST_RETRY_MAX_SECS=<n>
#                                an open-PR list that failed (not for the rate limit) is tried again
#                                after the first, doubled for each failure in a row up to the second
#                                (defaults 120 and 600) (list_wait)
#   MERGE_DRIVER_GREEN_SECS=<n>  how long a head must stay green before it merges (default 60)
#   MERGE_DRIVER_LEASE_WAIT_SECS=<n>, MERGE_DRIVER_MERGE_SECS=<n>
#                                with the merge lease kind not off, how long it waits for the merge
#                                lease (default twice its TTL, the merge bound plus 60), and with it
#                                on, the bound on one merge call inside it (default 120)
#   MERGE_DRIVER_IDLE_SECS=<n>, MERGE_DRIVER_IDLE_MAX_SECS=<n>, MERGE_DRIVER_WAKE_SECS=<n>
#                                the pause after a loop with no ready PR: the first, doubled on
#                                each such loop in a row up to the most (defaults 60 and 600), and how
#                                often within it the driver looks for a worker's exit or an undraft by the
#                                pass, either of which ends it (a sweep's at most once every 2 minutes)
#                                (default 60); each a whole number of
#                                seconds above 0. After a merge it waits 30s, and with ready PRs still
#                                waiting, or until the soonest confirmation hold ends
#   MERGE_DRIVER_BUSY_SECS=<n>, MERGE_DRIVER_BUSY_MAX_SECS=<n>
#                                the pause with ready PRs waiting: the first (default 120), doubled on
#                                each loop in a row in which no ready PR's state changed, up to the most
#                                (default 600), ending early as the idle pause does
#                                With the machine profile's github-mirror-reads row on and the mirror's
#                                heartbeat under 10 minutes old, the idle pause has no timer: it waits until
#                                the GitHub mirror records a change to the repo's PRs (or a wake), unless
#                                the base reads red or has no CI, and the busy pause ends on such a change
#                                too; each write (merge, branch update, rerun, auto-merge off) is told to
#                                the mirror, and every one but the merge, which gh-confirm.mjs merge reads
#                                live already, first has its own live read
#   MERGE_DRIVER_VERDICT_SECS=<n>  how long a PR's gate verdict may be reused while its head, checks and
#                                merge state are unchanged (default 1800; 0 reads it afresh every loop)
#   MERGE_DRIVER_SEEN=<file>     set by --all-batches: each PR a loop read, with its state, is added there
#   MERGE_DRIVER_UNKNOWN_SECS=<n>  how long a ready PR may have no mergeability answer before its one
#                                branch update, and again after it before the queue asks the person
#                                (default DESK_UNKNOWN_SECS, which the pass's undraft reads too, else 1800)
#   MERGE_DRIVER_UPDATE_MAX=<n>  the most `gh pr update-branch` calls for one PR in a UTC day, on every
#                                path that updates a branch (default 3), plus one for a PR first in
#                                order with no ready PR ahead of it
#   MERGE_DRIVER_HEAD_TURN_SECS=<n>  how long one PR may hold the next-in-order turn at one head without
#                                merging before it is passed over, HELD as blocking, until it gets a new
#                                head or no other PR takes the turn (default 1800)
#
# Exit codes: 2 bad arguments · 1 not permitted, missing tool or config row, another driver running, or
# gh signed out (a PR list it refuses for that is logged and stops the driver, never read as empty).
# Once its arguments are accepted, the last line it writes is always `merge driver exited <code>`.
set -uo pipefail

usage(){ echo "usage: merge-driver.sh --tickets \"<TICKET> <TICKET>\" [--deps \"<succ>:<pred>[,<pred>]\"] [--log] [--batch <name>] | --all-batches [--log] | --base <branch> [--log] (inside --all-batches only)" >&2; exit 2; }

# shellcheck source=desk-env.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/desk-env.sh"
# shellcheck source=merge-driver-lib.sh
. "$DESK_ENV_DIR/merge-driver-lib.sh"

# ---- arguments: validated before anything else runs ---------------------------------------------
desk_take_batch "$@" || exit 2
set -- ${DESK_ARGS[@]+"${DESK_ARGS[@]}"}
TICKETS=""; DEPS=""; LOG=""; ALL=""; BASE_ONLY=""; OFFLINE_PARTIAL=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --tickets) [ "$#" -ge 2 ] || usage; TICKETS="$2"; shift 2 ;;
    --deps)    [ "$#" -ge 2 ] || usage; DEPS="$2"; shift 2 ;;
    --log)     LOG=1; shift ;;
    --all-batches) ALL=1; shift ;;
    --base)    [ "$#" -ge 2 ] && [ -n "$2" ] || usage; BASE_ONLY="$2"; shift 2 ;;
    *) usage ;;
  esac
done
if [ -n "$BASE_ONLY" ]; then
  [ -z "$TICKETS$DEPS$ALL" ] && [ -z "${DESK_BATCH:-}" ] || usage
  [ -n "${MERGE_DRIVER_SWEEP:-}" ] || { echo "FAIL: --base runs only as a loop of an --all-batches driver" >&2; exit 2; }
  git check-ref-format --branch "$BASE_ONLY" >/dev/null 2>&1 || { echo "FAIL: --base '$BASE_ONLY' is not a branch name" >&2; exit 2; }
fi
if [ -n "$ALL" ]; then
  [ -z "$TICKETS$DEPS" ] || usage
  # shellcheck source=merge-driver-repo.sh
  . "$DESK_ENV_DIR/merge-driver-repo.sh"
  exit 1
fi

is_key(){ node "$DESK_ENV_CLI" ticket-kind "$1" >/dev/null 2>&1; }
key_error(){ node "$DESK_ENV_CLI" ticket-kind "$1" 2>&1 >/dev/null | sed 's/^desk: //'; }

# Every id is checked on its own. A stray separator must never build an empty alternative that
# matches every open PR by the author.
set -f
KEY_LIST=()
for t in $(printf '%s' "$TICKETS" | tr ',\n\t' '   '); do
  is_key "$t" || { echo "FAIL: --tickets entry: $(key_error "$t")" >&2; exit 2; }
  KEY_LIST+=("$t")
done
# The loops with no ticket are a base's light loop (--base), and the standing batch's in a sweep
# (merge-driver-repo.sh covers an empty standing queue): it still merges the PRs a loop takes in beside
# its tickets, such as the desk PRs no ticket owns, and every loop takes in tickets that join the queue later.
if [ "${#KEY_LIST[@]}" -eq 0 ] && [ -z "$BASE_ONLY" ] && { [ -z "${MERGE_DRIVER_SWEEP:-}" ] || [ -n "${DESK_BATCH:-}" ]; }; then
  echo "FAIL: --tickets is required and must name at least one ticket" >&2; exit 2
fi
DEP_LIST=()
for pair in $(printf '%s' "$DEPS" | tr '\n\t' '  '); do
  succ=${pair%%:*}; preds=${pair#*:}
  ok=1
  case "$pair" in *:*:*|:*|*:|*,,*|*:,*|*,) ok=0 ;; *:*) ;; *) ok=0 ;; esac
  if [ "$ok" = 1 ]; then
    is_key "$succ" || ok=0
    for pred in $(printf '%s' "$preds" | tr ',' ' '); do is_key "$pred" || ok=0; done
  fi
  [ "$ok" = 1 ] || { echo "FAIL: --deps entry '$pair' is malformed (want <succ>:<pred>[,<pred>], each an accepted ticket id)" >&2; exit 2; }
  DEP_LIST+=("$pair")
done
set +f

# --log appends everything from here on to <state>/merge-driver.log, so the driver is started without
# a shell redirect (one outside the working directory prompts every time, whatever the allow rules
# say). The file is fixed, never an argument: the allow rule that starts the driver must not also let
# it append to any path. The paths are read in a subshell, because the batch base is applied first below.
if [ -n "$LOG" ]; then
  if ! LOG_STATE="$(desk_load_paths && printf '%s' "$DESK_STATE")" || [ -z "$LOG_STATE" ] || ! mkdir -p "$LOG_STATE"; then
    echo "FAIL: --log: could not resolve the batch state directory" >&2; exit 1
  fi
fi
# A log past LOG_ROTATE_BYTES moves to <log>.1 and the redirect re-opens a new one, with the older
# copies shifted up and only LOG_ROTATE_KEEP kept, as the supervisor does for its own log. Checked
# once this driver holds the lock and between loops: only the main shell may re-open its redirect, and
# a start that loses the lock must not move the running driver's log out from under it.
LOG_ROTATE_BYTES="${DESK_LOG_ROTATE_BYTES:-10485760}"
LOG_ROTATE_KEEP=3
# rotate_log succeeds only when it moved the log aside.
rotate_log(){
  local f="$LOG_STATE/merge-driver.log" size i
  # No log yet is nothing to rotate (and `< "$f"` would print a shell error before its 2>/dev/null applies).
  [ -f "$f" ] || return 1
  size=$(wc -c < "$f" | tr -d ' ')
  [ "${size:-0}" -gt "$LOG_ROTATE_BYTES" ] || return 1
  rm -f "$f.$LOG_ROTATE_KEEP"
  for (( i = LOG_ROTATE_KEEP - 1; i >= 1; i-- )); do if [ -f "$f.$i" ]; then mv -f "$f.$i" "$f.$((i + 1))"; fi; done
  mv -f "$f" "$f.1"
}
# reopen_log: rotates the log if it is due, and re-opens the redirect when it rotated or when this
# driver's output no longer goes to merge-driver.log (something else moved it).
reopen_log(){
  [ -n "$LOG" ] || return 0
  if rotate_log || ! [ /dev/fd/1 -ef "$LOG_STATE/merge-driver.log" ]; then exec >>"$LOG_STATE/merge-driver.log" 2>&1; fi
}
if [ -n "$LOG" ]; then exec >>"$LOG_STATE/merge-driver.log" 2>&1; fi
# The last line is always the exit code, so the supervisor can tell a driver that failed from one it
# never saw stop. The lock is removed only once this driver holds it, never another driver's.
LOCK_HELD=""
on_exit(){
  rc=$?; [ -n "${SLEEP_PID:-}" ] && kill "$SLEEP_PID" 2>/dev/null; [ -n "$LOCK_HELD" ] && rm -rf "$LOCKD"
  # A batch's loop in a sweep (merge-driver-repo.sh) keeps what it said for the next sweep, and the
  # sweep's driver writes the exit line.
  [ -n "${MERGE_DRIVER_SWEEP:-}" ] && return
  [ -n "${SAID:-}" ] && rm -rf "$SAID"; echo "$(date -u +%H:%M:%SZ) merge driver exited $rc"
}
trap on_exit EXIT

# Who lets this driver merge: config §3 (`config`), or the batch's Stage 3 approval (`batch`). It is
# read again before every merge, so a new batch that was not approved stops a driver still running.
TAB="$(printf '\t')"
if ! GRANT="$(node "$DESK_ENV_CLI" merge-grant 2>&1)"; then
  echo "FAIL: ${GRANT#*"$TAB"} — the driver merges nothing." >&2
  echo "      Report green PRs to the user instead, ask once at Stage 3 for the batch, or run /desk-setup to grant it." >&2
  exit 1
fi
GRANT_BY="${GRANT%%"$TAB"*}"
desk_load_config

# How this repo merges, and what "green" means here — both from config §4, never assumed.
MERGE_METHOD="$(desk_cfg merge-method 2>/dev/null | tr 'A-Z' 'a-z' | awk '{print $1}' || true)"
case "$MERGE_METHOD" in
  squash|merge|rebase) ;;
  *) echo "FAIL: config §4 Merge method is '${MERGE_METHOD:-unset}' — want squash, merge or rebase. Run /desk-setup." >&2; exit 1 ;;
esac
if ! REQUIRED="$(desk_list required-checks 2>/dev/null)"; then
  echo "FAIL: config §4 Required checks is not set — run /desk-setup (\`none\` when nothing is required; every non-advisory check must still pass)." >&2; exit 1
fi
desk_list merge-holds >/dev/null 2>&1 \
  || { echo "FAIL: config §4 Merge holds is not set — run /desk-setup (\`none\` if no path needs a person to merge it). Refusing to guess." >&2; exit 1; }
# config §3 standing-ci-rerun where set, else ci-rerun (standing.mjs).
RERUN_PERM="$(node "$DESK_ENV_DIR/standing.mjs" perm ci-rerun 2>/dev/null || echo no)"
UPDATE_PERM="$(desk_perm pr-update-branch)"
# A base merge has fixes to run (config-schema.mjs mergeFixRows): §4 Format names a command, or §4 Codegen
# does and §4 "Checks a format or codegen run fixes" maps a check to codegen. Then the base is never
# brought into a ticket's branch with gh pr update-branch, which merges on GitHub with no fix run first
# (DS-1503 AC2). update_branch hands it to the pass's sync try instead, whose worker merges, runs those
# fixes and commits them before it pushes. Only a ticket's branch has that worker: format_route says
# which PRs take this route. The answer is mergeFixRows' own, so the driver and the pass never disagree.
FORMAT_SET=""
if node --input-type=module - "$DESK_ENV_DIR/desk-env.mjs" "$DESK_ENV_DIR/config-schema.mjs" 2>/dev/null <<'NODE'
import { pathToFileURL } from 'node:url';
const [envMod, schemaMod] = process.argv.slice(2);
const { configValues } = await import(pathToFileURL(envMod).href);
const { mergeFixRows } = await import(pathToFileURL(schemaMod).href);
process.exit(mergeFixRows((id) => configValues(id)).length ? 0 : 1);
NODE
then FORMAT_SET=1; fi
# Unset, ask and no all leave a hold's check unrun: only `yes` lets the driver run it unattended.
ROUTINE_PERM="$(desk_perm merge-hold-routine)"
# Strict unless explicitly relaxed: unset, ask and yes all mean feedback is worked before merging.
FEEDBACK_RAW="$(desk_perm_or_unset merge-feedback-first 2>/dev/null || echo unset)"
if [ "$FEEDBACK_RAW" = no ]; then FEEDBACK_STRICT=""; else FEEDBACK_STRICT=1; fi

desk_apply_batch_base || exit 1
desk_load_paths || exit 1
desk_load_identity || exit 1
# §4 Known flaky checks: what may be waived, and how a waiver's ticket is filed. Unset waives nothing.
if ! FLAKY="$(node "$DESK_RUN_BIN/gate.mjs" flaky 2>&1)"; then
  echo "FAIL: $(printf '%s' "$FLAKY" | sed 's/^gate: //') — the driver waives nothing until it does." >&2; exit 1
fi
# §4 State checks: the checks a rerun cannot turn green, since they read the PR's state, not its code.
if ! STATE_CHECKS="$(node "$DESK_RUN_BIN/gate.mjs" state 2>&1)"; then
  echo "FAIL: $(printf '%s' "$STATE_CHECKS" | sed 's/^gate: //') — the driver cannot tell which red checks a rerun could fix until it does." >&2; exit 1
fi
TRACKER="$(desk_cfg tracker 2>/dev/null | tr 'A-Z' 'a-z' || true)"
JIRA_CREATE_PERM="$(desk_perm jira-create)"
CLOSE_PERM="$(desk_perm jira-close-own-merged)"
DONE_STATE="$(desk_cfg done-state 2>/dev/null || true)"
REVIEW_STATE="$(desk_cfg review-state 2>/dev/null || true)"
TRANSITION_PERM="$(desk_perm jira-transition)"
# §4 Done when (done-when.mjs): merge, or production, where a pass makes the Done move once it ships.
DONE_WHEN="$(node "$DESK_RUN_BIN/done-when.mjs" mode 2>/dev/null || echo merge)"
SIZE_FIELD="$(desk_cfg jira-size-field 2>/dev/null || true)"
# §4 Clean review verdict: the verdict at a head that settles the desk-review threads opened before it.
# Read here, before the cd below, so it comes from the snapshot taken in this directory.
CLEAN_ROW="$(desk_cfg clean-verdict 2>/dev/null || true)"
# §4 Local review command: set, a green PR merges only on that review's clean verdict at its head.
REVIEW_HOLD=""
case "$(desk_cfg local-review 2>/dev/null | tr 'A-Z' 'a-z' | awk '{print $1}')" in
  ''|todo|none) ;;
  *) REVIEW_HOLD=1 ;;
esac
command -v jq >/dev/null 2>&1 || { echo "FAIL: jq is required" >&2; exit 1; }
command -v gh >/dev/null 2>&1 || { echo "FAIL: gh is required" >&2; exit 1; }

# ---- one driver at a time --------------------------------------------------------------------
# Two drivers would each merge and rerun the same PRs, and double reruns cancel each other.
mkdir -p "$DESK_STATE"
LOCKD="$DESK_STATE/merge-driver.lock.d"
# A batch's loop in a sweep runs under the lock the sweep's driver holds or points for it.
if [ -n "${MERGE_DRIVER_SWEEP:-}" ]; then
  [ "$(cat "$LOCKD/pid" 2>/dev/null)" = "$MERGE_DRIVER_SWEEP" ] \
    || { echo "FAIL: --all-batches driver $MERGE_DRIVER_SWEEP does not hold $LOCKD" >&2; exit 1; }
fi
if [ -z "${MERGE_DRIVER_SWEEP:-}" ]; then
  lock_take "$LOCKD" || { echo "FAIL: another merge driver is running (pid $LOCK_HOLDER, lock $LOCKD). Stop it first; if it is dead, remove the lock." >&2; exit 1; }
  LOCK_HELD=1
fi
reopen_log
# The desk version this driver runs (its release's, not the installed one), so the supervisor can tell
# it started before the last install.
if [ -n "$LOCK_HELD" ]; then node "$DESK_RUN_BIN/installed.mjs" running > "$LOCKD/version" 2>/dev/null || true; fi
trap 'exit 130' INT
# TERM is a request to stop: a driver between loops stops at once (pause), and one mid-loop finishes
# the PR it is on first (stop_if_asked), so a stop never leaves a merge half-recorded.
STOP=""; SLEEP_PID=""
trap 'STOP=143' TERM
stop_if_asked(){ if [ -n "$STOP" ]; then exit "$STOP"; fi; }

cd "$DESK_REPO_ROOT" || exit 1
# A line about one PR ("#<n> …", "epic PR #<n> …"), or the loop's draft and no-ready lines, is written
# only when the last loop that logged about it said something else: each key keeps the lines of the
# loop that last logged it in $SAID/<key>, under that loop's number, and the loop before's in .prev.
# Files rather than variables, since log also runs in subshells.
LOOP=0; SAID=""; LIST_RUN=0
log(){
  local msg="$*" key=""
  case "$msg" in
    *$'\n'*) ;;
    '#'[0-9]*' '*) key="${msg%% *}"; key="${key#\#}" ;;
    'epic PR #'[0-9]*' '*) key="${msg#epic PR \#}"; key="${key%% *}" ;;
    'draft (still reviewing): '*|'no ready batch PRs'*|'HOLDING on red '*|'base state unknown on '*|'base unreadable on '*|'merges paused: '*) key=loop ;;
  esac
  case "$key" in loop) ;; *[!0-9]*) key="" ;; esac
  if [ -n "$key" ] && [ -n "$SAID" ] && said "$key" "$msg"; then return 0; fi
  echo "$(date -u +%H:%M:%SZ) $msg"
}
# said <key> <line>: records the line for this loop; succeeds when this or the key's last logged loop
# already said it.
said(){
  local f="$SAID/$1" at="" hit=1
  if [ -f "$f" ]; then IFS= read -r at < "$f" || true; fi
  if [ "$at" != "$LOOP" ]; then
    if [ -f "$f" ]; then mv -f "$f" "$f.prev"; fi
    printf '%s\n' "$LOOP" > "$f"
  fi
  if grep -Fxqs -- "$2" "$f" || grep -Fxqs -- "$2" "$f.prev"; then hit=0; fi
  printf '%s\n' "$2" >> "$f"
  return "$hit"
}
Q="$DESK_RUN_BIN/queue.mjs"
GATE="$DESK_RUN_BIN/gate.mjs"
THREADS="$DESK_RUN_BIN/review-threads.mjs"
DEPENDABOT="$DESK_RUN_BIN/dependabot.mjs"
node "$THREADS" query >/dev/null || { log "FAIL: review-threads.mjs could not be read"; exit 1; }
# Each loop's PR reads go through the GitHub mirror with mirror reads on (merge-driver-lib.sh mirror_look).
MIRROR_READS="$DESK_RUN_BIN/mirror/reads.mjs"; MIRROR_MODE=off
# shellcheck disable=SC2034  # read by the mirror waits in merge-driver-lib.sh
MIRROR_CLI="$DESK_RUN_BIN/mirror/mirror.mjs"
REPO="$DESK_GH_REPO"
# This driver's name in the merge log (merge-log.mjs): its state directory under ~/.desk-autopilot, the
# repo's slug or a named batch's, as one driver runs per state directory (its lock, below).
MERGER="merge-driver ${DESK_STATE#"$HOME/.desk-autopilot/"}"
AUTHOR="$DESK_GITHUB_HANDLE"
# The logins whose review verdicts are desk's own: the handle, and the §4 Review account it posts from.
VERDICT_BY="$(node "$DESK_ENV_CLI" verdict-logins 2>/dev/null || printf '%s' "$AUTHOR")"
BASE_BRANCH="$DESK_DEFAULT_BRANCH"
SD="$DESK_STATE/merge-driver"
# Where base-red.mjs keeps its record of the base: the light loop's is its own base's, never the one the
# standing batch's pass reports and repairs. Its name in the merge log carries its base too, since
# base-red.mjs lastMerges tells one base's merges from another's only by that name: the standing batch's
# red base never blames a merge into a base no live batch owns.
RED_STATE="$DESK_STATE"
if [ -n "$BASE_ONLY" ]; then BASE_BRANCH="$BASE_ONLY"; SD="$SD/bases/$(printf '%s' "$BASE_ONLY" | tr '/' '~')"; RED_STATE="$SD"; MERGER="$MERGER base=$BASE_ONLY"; fi
# While that record says the base is red, an idle pause keeps its timer (merge-driver-lib.sh base_held).
# shellcheck disable=SC2034  # read by the idle pause in merge-driver-lib.sh
BASE_DIRS=("$RED_STATE")
mkdir -p "$SD"
# The repo's shadow trial of cloud verdicts (shadow-review.mjs): each PR in it is held from the moment its
# local review is queued until it is logged, and one with a missed P0/P1 until a later head's is clean.
SHADOW="$DESK_RUN_BIN/shadow-review.mjs"
SHADOW_FILE="$(node "$SHADOW" file 2>/dev/null || true)"
# What this run has logged per PR starts empty, so each start says every PR's state once. Only the
# lock holder gets here, so a killed run's record is no one's. A sweep's batch loops share one record
# per sweep driver, numbered by its sweep, so a line said on the last sweep is not said again.
SWEEP_FIRST=""
if [ -n "${MERGE_DRIVER_SWEEP:-}" ]; then
  SAID="$SD/said.$MERGE_DRIVER_SWEEP"; LOOP=$(( ${MERGE_DRIVER_LOOP:-1} - 1 ))
  if [ ! -d "$SAID" ]; then rm -rf "$SD"/said.*; mkdir -p "$SAID"; SWEEP_FIRST=1; fi
else
  rm -rf "$SD"/said.*; SAID="$SD/said.$$"; mkdir -p "$SAID"
fi
GREEN_HOLD_SECS="${MERGE_DRIVER_GREEN_SECS:-60}"

# The id -> (branch, PRs, regex) map, rebuilt each loop because the queue learns branches as tickets spawn.
# A recorded branch is matched exactly, as is, in an open list, any PR number the ticket records
# (result.pr, cloud.pr, draft_pr); in an open list an id none of whose recorded PRs is open falls back to
# its family's first key in a PR's head or title (prs), and in a merged list one with no branch to the
# bounded regex.
ticket_map(){   # ticket_map <key>...
  node --input-type=module - "$DESK_RUN_BIN/batch-state.mjs" "$DESK_QUEUE" "$@" <<'NODE'
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const [mod, qf, ...keys] = process.argv.slice(2);
const { keyPattern, keyFamily, recordedPrs } = await import(pathToFileURL(mod).href);
let q = {};
try { q = JSON.parse(readFileSync(qf, 'utf8')).tickets || {}; } catch { /* no queue: regex only */ }
console.log(JSON.stringify(keys.map((k) => ({ key: k, branch: (q[k] && q[k].branch) || '', prs: recordedPrs(q[k]), re: keyPattern(k), fam: keyFamily(k) }))));
NODE
}
# prs <state> [<key>...] -> lines `<number>\t<isDraft>\t<key>\t<base>` for the batch's PRs (or those
# keys') based on the default branch, or on any base with PRS_BASE set empty. PRS_ANY set lists every
# author's PRs and matches the key's regex even where a branch is recorded: every PR on the key, not
# only the batch's. A list gh could not give returns 1, or 4 when gh is signed out (gh's own exit code
# for it, or a 401), or 3 when the GitHub mirror's copy is unread this loop, with the error in $GH_ERR:
# it runs in a $( ), so it cannot log.
GH_ERR="$SD/gh-pr-list.err"
# The most PRs one lane listing reads. It lists every author's, so it reads more than the author's own:
# an open list as long as this may have left the author's out, so it is a list gh could not give
# (by_author). A merged list is the newest this many.
PR_LIST_LIMIT=1000
prs(){
  local st="$1"; shift
  local base="${PRS_BASE-$BASE_BRANCH}" any="${PRS_ANY:-}" author="$AUTHOR"
  [ -n "$any" ] && author=""
  local map raw rc; if [ "$#" -gt 0 ]; then map="$(ticket_map "$@")"; else map="$(ticket_map ${KEY_LIST[@]+"${KEY_LIST[@]}"})"; fi || return 1
  # In a sweep, the author's open PRs on every base were read once for all the repo's batches.
  if [ "$st" = open ] && [ -n "$author" ] && [ -n "${MERGE_DRIVER_OPEN_PRS:-}" ]; then raw="$(cat "$MERGE_DRIVER_OPEN_PRS" 2>"$GH_ERR")"; rc=$?
  elif [ "$st" = open ]; then
    # Every author's, filtered to the author here (open_prs), with only theirs read for their checks.
    # The GitHub mirror's with mirror reads on (open_prs), which returns 3 where its copy is unread this loop.
    raw="$(open_prs "$REPO" "$base" "$author" "$PR_LIST_LIMIT" number,title,headRefName,baseRefName,isDraft,author ${PRS_RAW:+states})"; rc=$?
    [ "$rc" -eq 3 ] && return 3
  else
    # Every author's, filtered to the author here: --author is a GitHub search (by_author). Marked in the
    # call log as read with the mirror down, as an open list is (open_prs).
    raw="$(if [ "${MIRROR_MODE:-off}" = degraded ]; then export DESK_GH_MIRROR=degraded; fi
        gh pr list --repo "$REPO" --state "$st" ${base:+--base "$base"} --limit "$PR_LIST_LIMIT" \
        --json "number,title,headRefName,baseRefName,isDraft,author" 2>"$GH_ERR")"; rc=$?
    if [ "$rc" -eq 0 ]; then
      raw="$(printf '%s' "$raw" | by_author "$author" 0 2>"$GH_ERR")" || rc=1
    fi
  fi
  if [ "$rc" -ne 0 ]; then
    signed_out "$rc" "$GH_ERR" && return 4
    [ "$rc" -eq 75 ] && return 75
    return 1
  fi
  # PRS_RAW: where the list is kept, with each PR's head and checks, for pr_state.
  [ -z "${PRS_RAW:-}" ] || printf '%s' "$raw" > "$PRS_RAW"
  # An open PR that names a key none of whose recorded PRs is open is the key's whatever branch it
  # records, as a cloud session's PR need not be on the branch the queue holds, where the first key of its
  # family in its head, else in its title, is that key: a PR on fix/T-9, or titled "fix(T-9): follows
  # T-1", is never T-1's. A ticket whose recorded PR is open keeps that one. A PR on a recorded branch, or
  # one an open list finds recorded on a ticket, is that ticket's before any key its title merely names; a
  # merged list matches no recorded number, which may be an earlier round's.
  printf '%s' "$raw" \
    | jq -r --argjson m "$map" --arg base "$base" --arg any "$any" --arg open "$([ "$st" = open ] && echo 1)" '
        def first_of($fam; $s): [$s | match($fam; "g") | .string] | .[0];
        [.[] | .number] as $listed
        | .[] | select($base == "" or .baseRefName == $base) | . as $p
        | [ $m[] | select((.branch != "" and $p.headRefName == .branch) or ($open != "" and ((.prs // []) | index($p.number)))) | .key ] as $own
        | [ $m[] | .re as $re | .key as $key
            | select(if .branch == "" or $any != "" then (($p.title + " " + $p.headRefName) | test($re))
                     elif $open != "" and ([(.prs // [])[] | select(. as $n | $listed | index($n))] | length) == 0 and (.fam // "") != ""
                       then ((first_of(.fam; $p.headRefName) // first_of(.fam; $p.title) // "") | sub("^#"; "issue-")) == $key
                     else false end) | .key ] as $named
        | ($own + $named) as $k
        | select(($k | length) > 0)
        | "\($p.number)\t\($p.isDraft)\t\($k[0])\t\($p.baseRefName)"' 2>/dev/null | sort -n
}

# ---- an unchanged PR reuses its last gate verdict ------------------------------------------------
# A PR's state as this loop's open-PR list read it (pr_state): its head, merge state, review decision,
# whether auto-merge is armed, title, base, every check's run and state, the config the gate reads, and
# with mirror reads on the GitHub mirror's fingerprint of it (head, checks, reviews and review threads,
# mirror/store.mjs fingerprint), so a new review or thread reply is a change too. Its gate verdict (gate.mjs pr) is kept in $SD/verdict-<n>.json with the state it was read at, and a later loop at the same state
# reuses it with no gate reads: nothing the verdict rests on has changed. Never reused: a verdict older
# than MERGE_DRIVER_VERDICT_SECS (default 1800; 0 reads afresh every loop), one at a state with a check
# queued (a queued check turns offline with time alone), one whose head is confirming (its merge reads
# afresh), one read while gh's run list could not be read, or one the lists could not give a state for.
# The batch's PRs, a light loop's, the Dependabot ones and the epic PR each have their list kept here.
LIST_RAW="$SD/open-prs.loop.json"; LIST_DEPENDABOT="$SD/open-prs.dependabot.json"; LIST_EPIC="$SD/open-prs.epic.json"
VERDICT_SECS="${MERGE_DRIVER_VERDICT_SECS:-1800}"
case "$VERDICT_SECS" in ''|*[!0-9]*) echo "FAIL: MERGE_DRIVER_VERDICT_SECS is '$VERDICT_SECS' — want a whole number of seconds" >&2; exit 2 ;; esac
# Read through desk_where, desk-env.sh's one decoder of `desk-env where`, in a subshell, so nothing it
# exports reaches this script.
CONFIG_FILE="$(DESK_CONFIG_PATH=""; desk_where >/dev/null 2>&1; printf '%s' "$DESK_CONFIG_PATH")"
# The config the gate reads: the repo's file, and DESK_CONFIG_FILE's rows where it is set (its ~/
# expanded, as desk-env reads it), and the gate that read the verdict (its path, which names the install's
# release, and its contents), so a verdict an earlier gate read, without a field a newer one gives (as
# autoMergeHold), is read afresh. `unread` where any could not be read, and no verdict is reused on it.
config_tag(){
  local cf="${DESK_CONFIG_FILE:-}" tag
  cf="${cf/#\~/$HOME}"
  tag=$( { { [ ! -f "$CONFIG_FILE" ] || cksum < "$CONFIG_FILE"; } && { [ -z "$cf" ] || cksum < "$cf"; } \
    && printf '%s ' "$GATE" && cksum < "$GATE"; } 2>/dev/null ) || tag=""
  echo "${tag:-unread}"
}
config_kept(){ [ "$CONFIG_TAG" != unread ] && [ "$(config_tag)" = "$CONFIG_TAG" ]; } # whether it is as this loop began
# pr_state <n> -> one JSON line, nothing where no list holds a head and checks for #n.
pr_state(){
  local f lists=()
  for f in "$LIST_RAW" "$LIST_DEPENDABOT" "$LIST_EPIC"; do [ ! -s "$f" ] || lists+=("$f"); done
  [ "${#lists[@]}" -gt 0 ] || return 0
  jq -cs --argjson n "$1" --arg cfg "$CONFIG_TAG" "$PR_STATE_JQ"' add | [.[] | select(.number == $n and (.headRefOid // "") != "" and (.statusCheckRollup | type) == "array")][0] // empty
    | pr_state + { cfg: (if .unread then "unread" else $cfg end), fp: (.fingerprint // null) }' \
    "${lists[@]}" 2>/dev/null
}
# reused_verdict <n> <state> -> the kept verdict and the minute it was read, tab-separated, where it may stand.
reused_verdict(){
  local f="$SD/verdict-$1.json"
  [ "$VERDICT_SECS" -gt 0 ] && [ -n "$2" ] && [ -f "$f" ] || return 1
  jq -er --argjson s "$2" --argjson now "$(date +%s)" --argjson max "$VERDICT_SECS" \
    'select(.state == $s and ($s.queued | not) and $s.cfg != "unread" and ($now - .at) < $max and .g.sha == $s.sha)
     | "\(.g | tojson)\t\(.at | strftime("%H:%MZ"))"' "$f" 2>/dev/null
}
# keep_verdict <n> <state> <gate json>: kept only where it was read at the head the list gave, and every
# read it rests on answered (gate.mjs gives a run list it could not read as an unreadable run).
keep_verdict(){
  local f="$SD/verdict-$1.json"
  [ -n "$2" ] || { rm -f "$f"; return 0; }
  jq -cn --argjson s "$2" --argjson g "$3" --argjson at "$(date +%s)" \
    'if $g.sha == $s.sha and ($g.unevaluated | not) and (($g.gate.reasons // []) | any(test("\\(unreadable\\)")) | not)
     then {state: $s, at: $at, g: $g} else empty end' \
    > "$f.tmp" 2>/dev/null && [ -s "$f.tmp" ] && mv -f "$f.tmp" "$f" || rm -f "$f" "$f.tmp"
}
# gate_kept <n> -> #n's gate verdict where nothing it leads to is a merge of #n (a carried-holds epic PR
# a person merges, a repaired PR another waits behind): its kept one at the state this loop read
# (reused_verdict), else read afresh and kept. Non-zero where the gate could not be read.
gate_kept(){
  local st kept g
  st=$(pr_state "$1")
  if kept=$(reused_verdict "$1" "$st"); then
    log "#$1 verdict reused at $(printf '%s' "$st" | jq -r '.sha[:9]'), read at ${kept#*"$TAB"}: its head, checks and merge state are unchanged — no gate reads" >&2
    printf '%s' "${kept%%"$TAB"*}"; return 0
  fi
  g=$(node "$GATE" pr "$1" --repo "$REPO" --merger "$AUTHOR" --files-cache "$SD/pr-files.json" 2>/dev/null) || return 1
  keep_verdict "$1" "$st" "$g"
  printf '%s' "$g"
}
# Each PR this loop read, with its state (or, with none from the list, what its gate read gave), for
# the busy pause (busy_pause): a sweep's loops all add to the sweep's own file.
SEEN="${MERGE_DRIVER_SEEN:-$SD/loop-seen}"
seen(){ printf '%s\t%s\n' "$1" "$2" >> "$SEEN"; }

# The PR's review decision and unresolved threads, as review-threads.mjs reads them (one JSON line):
# those a clean desk-review verdict at the head settles are in `resolve`, the rest in `left`. Nothing
# when GitHub could not be read. An empty reviewDecision is not an approval. <key> is the PR's ticket: on
# a cloud ticket's own PR the login that opened it counts with VERDICT_BY, as in head_verdict. The read is
# also compared with the mirror's copy while a mirror runs (mirror/shadow.mjs, reader threads), where
# it came from GitHub rather than the disk cache (THREADS_LIVE): a kept read may predate the mirror's.
feedback(){ # feedback <n> [<key>]
  threads_load "$1"
  local repo=""; [ -z "$THREADS_LIVE" ] || repo="$REPO"
  threads_raw "$1" | node "$THREADS" read --handle "$VERDICT_BY" --clean "$CLEAN_ROW" --pr "$1" ${repo:+--repo "$repo"} ${2:+--ticket "$2"} 2>/dev/null
}
# Whether a clean review stands at the head, as review-threads.mjs readVerdict says (one JSON line).
# Nothing when GitHub could not be read. <key> is the PR's ticket, whose pin gives the review-reuse lever,
# and on a cloud ticket's own PR the login that opened it counts with VERDICT_BY.
head_verdict(){ # head_verdict <n> [<base>] [<key>]
  threads_raw "$1" | node "$THREADS" verdict --handle "$VERDICT_BY" --clean "$CLEAN_ROW" --base "${2:-$BASE_BRANCH}" --pr "$1" ${3:+--ticket "$3"} 2>/dev/null
}
# The PR's THREADS_QUERY payload is sent to GitHub once per PR per loop: try_pr clears it, threads_load
# reads it (in the shell itself, not in $( ), or what it read is lost), and feedback, stale_approval and
# head_verdict take it from threads_raw. A failed read is kept as failed, so the PR's later reads that
# loop say they could not read it rather than send the query again. With MIRROR_MODE on, the payload is
# the GitHub mirror's copy (mirror/reads.mjs threads), and nothing is sent: one too old to decide on is
# unread this loop. Otherwise, across loops and with the pass, the payload is kept on disk while the PR's
# head and updatedAt in this loop's lists (pr_fingerprint) are unchanged (review-threads.mjs fetch,
# cachedThreads); a PR no list holds is read from GitHub, under DESK_GH_MIRROR=degraded unless mirror
# reads are off. fetch exits 3 on an answer from the cache, so THREADS_LIVE is set only for a read GitHub
# answered, which feedback compares with the mirror in shadow.
THREADS_PR=""; THREADS_RAW=""; THREADS_OK=""; THREADS_LIVE=""
threads_load(){ # threads_load <n>
  [ "$THREADS_PR" = "$1" ] && return 0
  THREADS_PR="$1"; THREADS_OK=""; THREADS_LIVE=""
  local trc=2
  if [ "$MIRROR_MODE" = on ]; then
    THREADS_RAW=$(node "$MIRROR_READS" threads "$REPO" "$1" 2>/dev/null); trc=$?
    [ "$trc" -eq 0 ] && THREADS_OK=1
  fi
  [ "$trc" -eq 2 ] || return 0
  local fp head="" updated="" rc=0
  fp=$(pr_fingerprint "$1")
  [ -z "$fp" ] || { head="${fp%%"$TAB"*}"; updated="${fp#*"$TAB"}"; }
  # Read live (or from the disk cache): marked degraded where the mirror is down or said to read live.
  if [ "$MIRROR_MODE" = off ]; then
    THREADS_RAW=$(node "$THREADS" fetch --repo "$REPO" --pr "$1" --cache-dir "${DESK_CACHE_DIR:-}" --head "$head" --updated "$updated" --cached-exit 3 2>/dev/null) || rc=$?
  else
    THREADS_RAW=$(DESK_GH_MIRROR=degraded node "$THREADS" fetch --repo "$REPO" --pr "$1" --cache-dir "${DESK_CACHE_DIR:-}" --head "$head" --updated "$updated" --cached-exit 3 2>/dev/null) || rc=$?
  fi
  case "$rc" in 0) THREADS_OK=1; THREADS_LIVE=1 ;; 3) THREADS_OK=1 ;; esac
  return 0
}
# pr_fingerprint <n> -> "<head>\t<updatedAt>" as this loop's lists read #n, nothing where none holds both.
pr_fingerprint(){
  local f lists=()
  for f in "$LIST_RAW" "$LIST_DEPENDABOT" "$LIST_EPIC"; do [ ! -s "$f" ] || lists+=("$f"); done
  [ "${#lists[@]}" -gt 0 ] || return 0
  jq -rs --argjson n "$1" 'add | [.[] | select(.number == $n and (.headRefOid // "") != "" and (.updatedAt // "") != "")][0] // empty
    | "\(.headRefOid)\t\(.updatedAt)"' "${lists[@]}" 2>/dev/null
}
# threads_raw <n>: the payload threads_load read for <n>, failing where that read failed. One not loaded
# for <n> is read here, though in $( ) that read is not kept.
threads_raw(){
  threads_load "$1"
  [ -n "$THREADS_OK" ] || return 1
  printf '%s' "$THREADS_RAW"
}
# Prints true once GitHub has resolved the thread. <n>, the thread's PR, has its kept threads dropped
# after the resolve, so a read the pass kept meanwhile goes too: a resolve need not move the PR's
# updatedAt (review-threads.mjs dropThreads).
resolve_thread(){ # resolve_thread <thread id> <n>
  local ok rc=0
  ok=$(gh api graphql -f id="$1" -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' \
    --jq '.data.resolveReviewThread.thread.isResolved' 2>/dev/null) || rc=$?
  node "$THREADS" drop --repo "$REPO" --pr "$2" --cache-dir "${DESK_CACHE_DIR:-}" 2>/dev/null || true
  printf '%s' "$ok"
  return "$rc"
}
# The epic PR's key is the epic's, which is no ticket: its note goes on the queue's promotion.
EPIC_KEY=""
# A desk PR no ticket owns is tried with no key: it has no ticket to note on, and needs-you already lists it.
TICKETLESS=""
# A Dependabot PR is one of those too, set beside it.
DEPENDABOT_PR=""
queue_note(){ # queue_note <key> <note|null> [<true|false: every hold the note counts wants only an approval> <sha it was read at>], kept as merge_blocked_approval and merge_blocked_head
  [ -n "$1" ] || return 0
  if [ -n "$EPIC_KEY" ] && [ "$1" = "$EPIC_KEY" ]; then node "$Q" set-batch "promotion.merge_blocked=$2" >/dev/null 2>&1 || true
  else node "$Q" set "$1" "merge_blocked=$2" "merge_blocked_approval=${3:-null}" "merge_blocked_head=${4:-null}" >/dev/null 2>&1 || true; fi
}
# A PR held for unresolved threads on two loops in a row, green or not, is recorded naming the first
# thread: the hold is why it is not merging (a red one is not rerun either), so desk-q and needs-you say
# so rather than its checks. Cleared once it is not held for them.
feedback_stall(){ # feedback_stall <n> <key> <gate state> <count> <thread>
  local f="$SD/feedback-$1" c s=s on="a PR not yet green"
  case "$3" in pass) on="a green PR" ;; fail) on="a red PR" ;; esac
  c=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$c" > "$f"
  [ "$4" -eq 1 ] && s=""
  [ "$c" -ge 2 ] && queue_note "$2" "review feedback: $4 unresolved thread$s on $on, first $5"
}
# The merge_blocked note recorded for the ticket, or the epic, `key` names.
blocked_note(){ # blocked_note <key>
  [ -n "$1" ] || return 0
  local at='.tickets[$k].merge_blocked'
  [ -n "$EPIC_KEY" ] && [ "$1" = "$EPIC_KEY" ] && at='.promotion.merge_blocked'
  jq -r --arg k "$1" "$at // \"\"" "$DESK_QUEUE" 2>/dev/null
}
# Clears that note when it is the one this reason wrote.
blocked_clear(){ # blocked_clear <key> <reason prefix>
  [ -n "$1" ] || return 0
  case "$(blocked_note "$1")" in
    "$2"*) queue_note "$1" null ;;
  esac
}
feedback_clear(){ rm -f "$SD/feedback-$1"; blocked_clear "$2" "review feedback:"; }
# An `approval:` note asks a person to approve a PR where GitHub requires a review or a §4 State check of
# kind approval is red; it is cleared once that no longer holds the PR. So is the batch PR's `review gate:`
# note, in the words of a gate that counts findings or gaps.
approval_clear(){ blocked_clear "$1" "approval:"; blocked_clear "$1" "review gate:"; }

# Clears the `red on required check` note (waivable) once none of the checks it names is red at the head.
red_clear(){ # red_clear <key> <gate json>
  local name note
  note=$(blocked_note "$1")
  case "$note" in "red on required check "*) ;; *) return 0 ;; esac
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    case "$note" in *"\"$name\""*) return 0 ;; esac
  done <<EOF_RED
$(printf '%s' "$2" | jq -r '.gate.failing[]?.name')
EOF_RED
  queue_note "$1" null
}

# Tickets join the batch after the driver starts, so each loop adds every queue ticket not yet in
# KEY_LIST, checked as a --tickets entry is. A refused id is logged once and never retried.
REFUSED_KEYS=" "
join_queue_tickets(){
  local k keys known=" ${KEY_LIST[*]:-} "
  keys=$(node --input-type=module - "$DESK_RUN_BIN/moved-out.mjs" "$DESK_QUEUE" <<'NODE'
import { pathToFileURL } from 'node:url';
const { readSettled } = await import(pathToFileURL(process.argv[2]).href);
try { for (const k of Object.keys(readSettled(process.argv[3]).tickets || {})) console.log(k); }
catch { /* no queue yet: nothing to join */ }
NODE
) || return 0
  set -f
  for k in $keys; do
    case "$known$REFUSED_KEYS" in *" $k "*) continue ;; esac
    if is_key "$k"; then KEY_LIST+=("$k"); known="$known$k "; log "$k joined the batch in the queue — its PR is merged with the rest"
    else REFUSED_KEYS="$REFUSED_KEYS$k "; log "queue ticket $k is not merged by this driver: $(key_error "$k")"; fi
  done
  set +f
}

# Release a held ticket once EVERY predecessor has merged. Its predecessors are the union of all its
# --deps entries (a successor named twice, e.g. a collision chain and a Jira chain, waits for both) and
# the queue's held_by (so a blocker added mid-batch counts without a restart). Only a ticket still
# parked on a hold (batch-state.mjs isHeld) is ever released.
release_chain(){
  local plan succ preds got n pred all
  plan=$(node --input-type=module - "$DESK_RUN_BIN/batch-state.mjs" "$DESK_RUN_BIN/queue-states.mjs" "$DESK_RUN_BIN/moved-out.mjs" "$DESK_QUEUE" ${DEP_LIST[@]+"${DEP_LIST[@]}"} <<'NODE'
import { pathToFileURL } from 'node:url';
const [mod, states, moved, qf, ...pairs] = process.argv.slice(2);
const { stoppedHold, capacityHold, isHeld } = await import(pathToFileURL(mod).href);
const { blockersOf } = await import(pathToFileURL(states).href);
const { readSettled } = await import(pathToFileURL(moved).href);
let q = {}; let spine = null;
try { const all = readSettled(qf); q = all.tickets || {}; spine = all.feature === true ? all.spine : null; } catch { /* no queue: nothing is held */ }
const held = (t) => !!t && isHeld(t);
const m = {};
const add = (s, ps) => { m[s] ??= new Set(); for (const p of ps) if (p) m[s].add(p); };
// A --deps predecessor the ticket was freed from by hand (freed_from, needs-you link items) no longer holds
// it: --deps outlive a restart, so without this a ticket freed from a dropped blocker would never release.
const freed = (s) => new Set(String(q[s]?.freed_from ?? '').split('|').filter(Boolean));
for (const pair of pairs) { const i = pair.indexOf(':'); const s = pair.slice(0, i); const f = freed(s); add(s, pair.slice(i + 1).split(',').filter((p) => !f.has(p))); }
for (const [k, t] of Object.entries(q)) if (held(t)) add(k, blockersOf(t));
// Only an approval from the person releases what a feature spine holds: a spine PR merged without it does not.
// The driver never merges a spine before approve undrafts it, so one the queue records done with its merge
// (merged_at) was merged by the person themselves: that is theirs to call, and it releases as approved.
// pass.mjs reads the same spine as through (blockerThrough), so the two never disagree on its release.
// No apostrophes in this heredoc: bash 3.2 matches quotes inside a heredoc within a command substitution.
const unapproved = (p) => p === spine && q[p]?.approved !== true && !(q[p]?.state === 'done' && q[p]?.merged_at);
// A blocker in no batch (held_outside) waits on Jira as well as a merge: pass.mjs lifts it, not this.
// So does a ticket held on its blocked-until label (held_label with no held_by, batch-state.mjs dateHeld),
// or on a condition (held_until, queue.mjs hold --until).
const onDate = (t) => (!!t.held_label || !!t.held_until) && !blockersOf(t).length;
// A ticket queue.mjs stop held starts only when the person lets it, and one held for capacity only on
// queue.mjs release, even where --deps still names it as a successor whose predecessors have merged.
for (const [s, ps] of Object.entries(m)) if (held(q[s]) && !stoppedHold(q[s]) && !capacityHold(q[s]) && !q[s].held_outside && !onDate(q[s]) && ps.size && ![...ps].some(unapproved)) console.log(`${s} ${[...ps].join(',')}`);
NODE
) || return 0
  [ -n "$plan" ] || return 0
  # A predecessor whose queue entry records a merge (merged_at, set by pass.mjs from that PR itself, or
  # by this driver) has merged, whatever GitHub lists: `prs` sees only the newest 100 merged PRs, so a
  # blocker whose PR is older than that (a long-lived draft, rebased and merged today) was never found
  # and held its successors forever. Lines in the shape `prs` prints; the PR is "?" when none is recorded.
  # merged_at keeps only a ticket's first merge, so a live ticket requeued after it (batch-state.mjs
  # reworked) is not merged on it, nor on a listed older PR naming its key: only its current PR merging
  # releases what waits on it (HOLD lines, the PR or "?").
  local merged known listed holds h
  known=$(node --input-type=module - "$DESK_QUEUE" "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)" <<'NODE'
import { readFileSync } from 'node:fs';
const { attachArchive, everyTicket, mergedPrs } = await import(`${process.argv[3]}/queue-store.mjs`);
const { reworked, awaitingWorker } = await import(`${process.argv[3]}/batch-state.mjs`);
const q = { tickets: {} };
try { q.tickets = JSON.parse(readFileSync(process.argv[2], 'utf8')).tickets || {}; } catch { /* no queue: nothing recorded */ }
const live = q.tickets;
// Its current PR: none yet while it waits for a worker, else the one it records, or its draft, unless
// that is a PR it kept as merged (a requeue keeps it, and only a spawn clears the result).
const current = (t) => {
  const n = awaitingWorker(t) ? null : t.result?.pr ?? t.draft_pr ?? null;
  return n == null || mergedPrs(t).some((x) => x.pr === Number(n)) ? '?' : n;
};
// Done tickets whose PR merged move to the archive beside the queue (queue-store.mjs), live ones first.
for (const [k, t] of Object.entries(everyTicket(attachArchive(q, process.argv[2])))) {
  if (t && Object.hasOwn(live, k) && reworked(t)) console.log(`HOLD\t${current(t)}\t${k}`);
  else if (t && t.merged_at) console.log(`${t.pr_status?.pr ?? t.result?.pr ?? '?'}\tfalse\t${k}\tqueue`);
}
NODE
) || known=""
  holds=$(printf '%s\n' "$known" | awk -F'\t' '$1 == "HOLD"')
  known=$(printf '%s\n' "$known" | awk -F'\t' '$1 != "HOLD" && NF')
  # One merged-PR listing for every predecessor at once, not one per predecessor per loop. A listing gh
  # could not give still releases what the queue already knows merged.
  # Each predecessor key is its own argument: ticket keys hold no spaces or glob characters.
  # shellcheck disable=SC2046
  listed=$(prs merged $(printf '%s\n' "$plan" | awk '{ print $2 }' | tr ',' '\n' | sort -u) </dev/null) || listed=""
  merged="$known${known:+$'\n'}$listed"
  [ -n "$merged" ] || return 0
  while read -r succ preds; do
    [ -n "$succ" ] || continue
    all=1; got=""
    for pred in ${preds//,/ }; do
      h=$(printf '%s\n' "$holds" | awk -F'\t' -v k="$pred" '$3 == k { print $2; exit }')
      if [ -n "$h" ]; then n=$(printf '%s\n' "$listed" | awk -F'\t' -v k="$pred" -v c="$h" '$3 == k && $1 == c { print $1; exit }')
      else n=$(printf '%s\n' "$merged" | awk -F'\t' -v k="$pred" '$3 == k { print $1; exit }'); fi
      [ -z "$n" ] && { all=0; break; }; got="$got $pred#$n"
    done
    if [ "$all" = 1 ]; then
      node "$Q" set "$succ" --merged state=triaged park=null held_by=null freed_from=null >/dev/null </dev/null \
        && placed=$(node "$Q" front "$succ" </dev/null) && log "merged:$got -> RELEASED $placed"
    fi
  done <<EOF_PLAN
$plan
EOF_PLAN
}

backed_off(){ local f="$SD/backoff-$1"; [ -f "$f" ] && [ "$(date +%s)" -lt "$(cat "$f" 2>/dev/null || echo 0)" ]; }
back_off(){ echo $(( $(date +%s) + ${2:-600} )) > "$SD/backoff-$1"; }
# The merge lease for the repo and base (merge-lease.mjs), held around one ledger check, merge and
# record. lease_take <n> <sha> <base> <head branch> -> 0 to merge, with MLEASE the lease to release (empty: none
# taken) and MLEASE_ENFORCED set where the kind is on, which bounds the merge call. A store that cannot
# be read in shadow is said once until it reads again. MERGE_SECS is that bound, a whole number of
# seconds (120 where unset or not one), and the lease's TTL is it plus a minute for the claim before
# the merge and the records after it, so the lease outlasts the hold it covers.
MLEASE=""; MLEASE_ENFORCED=""
MERGE_SECS="${MERGE_DRIVER_MERGE_SECS:-120}"
case "$MERGE_SECS" in ''|*[!0-9]*) MERGE_SECS=120 ;; *) MERGE_SECS=$((10#$MERGE_SECS)); [ "$MERGE_SECS" -gt 0 ] || MERGE_SECS=120 ;; esac
lease_take(){
  local res rc skip="" l
  MLEASE=""; MLEASE_ENFORCED=""
  res=$(node "$DESK_RUN_BIN/merge-lease.mjs" take "$1" "$2" --repo "$REPO" --base "$3" ${4:+--head "$4"} --by "$MERGER" --pid "$$" --ttl "$((MERGE_SECS + 60))" ${MERGE_DRIVER_LEASE_WAIT_SECS:+--wait "$MERGE_DRIVER_LEASE_WAIT_SECS"} </dev/null); rc=$?
  if ! printf '%s' "$res" | jq -e 'type == "object"' >/dev/null 2>&1; then log "#$1 NOT merged: the merge lease could not be taken (merge-lease.mjs exit $rc) — retrying next loop"; return 1; fi
  [ "$(printf '%s' "$res" | jq -r .mode)" = on ] && MLEASE_ENFORCED=1
  MLEASE=$(printf '%s' "$res" | jq -r '.lease // empty')
  if [ "$(printf '%s' "$res" | jq -r .unreadable)" != true ]; then rm -f "$SD/lease-unreadable"
  elif [ "$rc" -eq 0 ]; then if [ -e "$SD/lease-unreadable" ]; then skip=1; else touch "$SD/lease-unreadable"; fi; fi
  while IFS= read -r l; do [ -n "$l" ] && log "#$1 $l"; done < <(printf '%s' "$res" | jq -r --arg skip "$skip" '.lines[] | select($skip == "" or (startswith("leases were unreadable") | not))')
  [ "$rc" -eq 3 ] && back_off "$1"
  [ "$rc" -eq 0 ]
}
# A merge into a batch base is a push to it, so it starts the base's preview build: base_unit <n> <base>
# takes the base's preview-build unit first (preview-slot.mjs, labelled as the base sync's is: by the PR
# GitHub has open from the base, which preview-slot.mjs looks up only where a unit is taken, else
# <repo>@<base>) -> 0 to merge, with PSLOT the unit taken, 1 to wait for a later loop. A lease the
# broker cannot give is logged and the merge goes ahead without one, as rerun.sh preview_unit does.
# unit_done <kept> renews the unit for the build the merge started (kept=1), else gives it back:
# nothing merged, no build.
PSLOT=""
base_unit(){
  local rc
  PSLOT=$(node "$DESK_RUN_BIN/preview-slot.mjs" take "$REPO" "$2" </dev/null 2>/dev/null); rc=$?
  case "$rc" in
    0) return 0 ;;
    3) log "#$1 the merge into $2 waits for the preview-build slot ($(printf '%s' "$PSLOT" | jq -r '.wait // "refused" | sub("^waits on the preview build for "; "")' 2>/dev/null)) — not merging it this loop"; PSLOT=""; return 1 ;;
    *) log "#$1 could not take a preview-build lease for $2 (preview-slot.mjs exit $rc) — merging without it"; PSLOT=""; return 0 ;;
  esac
}
unit_done(){
  [ -n "$PSLOT" ] || return 0
  if [ "$1" = 1 ]; then node "$DESK_RUN_BIN/preview-slot.mjs" keep "$PSLOT" "$REPO" </dev/null >/dev/null 2>&1
  else node "$DESK_RUN_BIN/preview-slot.mjs" free "$PSLOT" </dev/null >/dev/null 2>&1; fi
  PSLOT=""
}
lease_free(){ # lease_free <n>
  [ -n "$MLEASE" ] || return 0
  node "$DESK_RUN_BIN/leases.mjs" release "$MLEASE" --pid "$$" </dev/null >/dev/null 2>&1 || log "#$1 merge lease $MLEASE not released — it lapses at its TTL"
  MLEASE=""
}
# Whether the batch's tap approved PR <n> at <sha> into <target> (standing.mjs covers). Where it did not,
# the PR is kept in the queue's merge_tap at that head (queue.mjs tap-merge), which needs-you shows as one
# approve-batch item for the batch, and the PR is held this loop.
tap_covered(){ # tap_covered <n> <sha> <target> <label>
  local why
  why=$(node "$DESK_RUN_BIN/standing.mjs" covers "$1" "$2" "$3" 2>&1) && return 0
  if node "$Q" tap-merge "$1" "$2" "$3" >/dev/null 2>&1; then
    log "#$1 $4 at ${2:0:9}, HELD for your one tap on this batch's merges: $why (needs-you approve-batch)"
  else
    log "#$1 $4 at ${2:0:9}, HELD: $why, and it could not be put to you on the queue — trying again next loop"
  fi
  return 1
}
# Turn off a PR's armed auto-merge (disarm <n> <its gate JSON>), and say so in the merge log, which
# releases the hold an `armed` record keeps on it (merge-log.mjs): otherwise nothing would merge it.
# 1 when GitHub refused to turn it off, so it is still armed: logged here for every caller, and each
# loop that holds the PR tries again. A gate JSON read from the GitHub mirror's copy is confirmed by one
# live read first (write_confirm), unless it says its read was live (`read` live, or `live` true, as an
# epic or promotion PR's own read is): one GitHub shows with no auto-merge armed is left alone, with
# DISARM_SKIPPED set, and one that read cannot reach waits, as a refusal does. Each turn-off made is told
# to the mirror (mirror_note).
DISARM_SKIPPED=""
disarm(){
  DISARM_SKIPPED=""
  [ "$(printf '%s' "$2" | jq -r .autoMerge)" = true ] || return 0
  if [ "$(printf '%s' "$2" | jq -r 'if .live == true or .read == "live" then "live" else "" end' 2>/dev/null)" != live ]; then
    local crc=0; write_confirm "$1" disarm "" || crc=$?
    if [ "$crc" -eq 1 ]; then DISARM_SKIPPED=1; return 0; fi
    [ "$crc" -eq 0 ] || return 1
  fi
  gh pr merge "$1" --repo "$REPO" --disable-auto >/dev/null 2>&1 || { log "#$1 auto-merge is still armed: GitHub refused to turn it off — trying again next loop"; return 1; }
  mirror_note "$1"
  local s; s=$(printf '%s' "$2" | jq -r '.sha // empty')
  [ -n "$s" ] && node "$DESK_RUN_BIN/merge-log.mjs" record "$1" "$s" --by "$MERGER" --event disarmed --repo "$REPO" >/dev/null 2>&1
  return 0
}

# update_branch <n> <why> -> 0 updated, 1 refused (gh's output in UPDATE_OUT), 2 waiting for the
# PR's preview-build unit, 3 at the day's cap. The update is a new head, so a new preview build: it takes
# that unit first (rerun.sh). Every call, on any path, counts toward UPDATE_MAX per PR per UTC day
# (`update-count-<n>`: the day and the count), so a PR whose base keeps moving is not updated every loop.
UPDATE_MAX="${MERGE_DRIVER_UPDATE_MAX:-3}"
# update_capped <n> -> 0 when #n is at the day's cap. Sets UPDATE_DAY and UPDATE_COUNT (today's count),
# and CAP_WHY for the log.
update_capped(){
  local f="$SD/update-count-$1" day=""
  UPDATE_DAY=$(date -u +%Y-%m-%d); UPDATE_COUNT=0
  if [ -f "$f" ]; then read -r day UPDATE_COUNT < "$f" || true; fi
  [ "$day" = "$UPDATE_DAY" ] || UPDATE_COUNT=0
  CAP_WHY="gh pr update-branch already ran ${UPDATE_COUNT:-0} times for it today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=$UPDATE_MAX"
  # Where a ticket's base merge has fixes to run, sync tries and gh updates (NO_SYNC) share the one count.
  [ -n "$FORMAT_SET" ] && [ -z "$TICKETLESS$EPIC_KEY" ] && CAP_WHY="a sync try or gh pr update-branch was already asked for it ${UPDATE_COUNT:-0} times today (UTC), the cap MERGE_DRIVER_UPDATE_MAX=$UPDATE_MAX"
  [ "${UPDATE_COUNT:-0}" -ge "$UPDATE_MAX" ]
}
# cap_lift <n> -> 0 when #n, at the day's cap (update_capped has run), may be updated once more today:
# the caller has settled that it is first in order with no ready PR ahead of it, so its earlier updates'
# races are over, and today's one lift (`update-lift-<n>`: the day) is unused. Else CAP_WHY says so.
cap_lift(){
  local day=""
  if [ -f "$SD/update-lift-$1" ]; then read -r day < "$SD/update-lift-$1" || true; fi
  [ "$day" != "$UPDATE_DAY" ] && return 0
  CAP_WHY="$CAP_WHY, and its one update past the cap today was used"
  return 1
}
# lift_used <n> <why>: records today's lift for #n and logs it.
lift_used(){
  printf '%s\n' "$UPDATE_DAY" > "$SD/update-lift-$1"
  log "#$1 $2: $CAP_WHY, but it is first in order with no ready PR ahead of it — the cap is lifted for one more update today"
}
# format_route -> 0 where the base comes into the PR being tried through a worker's sync try: §4 Format
# names a command and a ticket owns the PR, so the pass has a worker to send (fix-tries.mjs fixCall reads
# the ticket's `base_sync`). A PR no ticket owns (ticketless, Dependabot, an epic or promotion PR, as
# try_pr set them) has no worker and no ticket to record the ask on, and AC2 is about a ticket's branch:
# its branch is still updated with gh pr update-branch, as it was before DS-1503.
format_route(){ [ -n "$FORMAT_SET" ] && [ -z "$TICKETLESS$EPIC_KEY$NO_SYNC" ]; }
# stale_update <n> <sha> <key> <what>: drops #n's `updated-` marker at <sha> when no update will follow it,
# or once it is UPDATE_STALE minutes old, so the PR is updated again rather than holding the turn for good.
# An ask of the format route (`format-sync-`) is dropped with it, and the update goes through gh
# (NO_SYNC), once §4 Format is none or no sync try at that head is queued or running: none on the ticket
# (`fix`), and its `base_sync` ask is gone or that old. A sync try still running keeps its ask. One queued
# and not yet started (`queued`) is never stale: asking again changes nothing, so behind logs the hold
# (sync_unstarted) instead.
# A gh update is asked again once at a head (`update-reask-`); a stale re-ask holds it (`update-held-`).
UPDATE_STALE="${MERGE_DRIVER_UPDATE_STALE_MIN:-45}"; NO_SYNC=""
stale_update(){
  local f="$SD/updated-$1-$2" old="" why held=none
  [ -f "$f" ] || return 0
  [ -n "$(find "$f" -mmin "+$UPDATE_STALE" 2>/dev/null)" ] && old=1
  if [ -f "$SD/format-sync-$1-$2" ]; then
    [ -n "$3" ] && [ -f "$DESK_QUEUE" ] && held=$(jq -r --arg k "$3" --arg h "$2" '.tickets[$k] | if .fix.kind == "sync" and .fix.head == $h and (.fix.finished | not) and (.state == "triaged" or .state == "running") then (if .state == "triaged" then "queued" else "try" end) elif .base_sync.head == $h then "ask" else "none" end' "$DESK_QUEUE" 2>/dev/null || echo none)
    if [ -z "$FORMAT_SET" ]; then why="§4 Format is now none"
    elif [ "$held" = queued ] || { [ -z "$old" ] && [ "$held" != none ]; }; then return 0
    elif [ "$held" = try ]; then why="its sync try has not moved the head ${UPDATE_STALE} minutes after the ask"
    elif [ -n "$old" ]; then why="no sync try at its head is queued or running, ${UPDATE_STALE} minutes after the ask"
    else why="no sync try at its head is queued or running (its ticket's ask is gone)"; fi
    [ -n "$FORMAT_SET" ] && [ "$held" = try ] || { rm -f "$SD/format-sync-$1-$2"; NO_SYNC=1; }
  elif [ -n "$old" ] && [ -f "$SD/update-reask-$1-$2" ]; then
    rm -f "$f"; touch "$SD/update-held-$1-$2"
    log "#$1 $4; the update asked again at ${2:0:9} is stale too (no new head ${UPDATE_STALE} minutes after it) — not asked a third time"
    return 0
  elif [ -n "$old" ]; then why="no new head ${UPDATE_STALE} minutes after it"; touch "$SD/update-reask-$1-$2"
  else return 0; fi
  rm -f "$f"
  log "#$1 $4; the update requested at ${2:0:9} is stale ($why) — dropped, and updating again"
}
# update_asked <n> <sha> -> 0 when a gh update was asked for at <sha> and has given no new head, held or not. Such a
# PR goes on to behind even out of turn (passed over, say), which names the update, asks once more or holds it.
update_asked(){
  [ ! -f "$SD/format-sync-$1-$2" ] || return 1
  [ -f "$SD/updated-$1-$2" ] || [ -f "$SD/update-reask-$1-$2" ] || [ -f "$SD/update-held-$1-$2" ]
}
# capped_hold <n> <sha> <what> -> 0, logging the hold, when the last gh update asked for at <sha> was refused
# (`update-refused-`: GitHub's error) or gave no new head (`update-reask-`, with none in flight) and #n is at the
# day's cap, so none is asked again now. Its lift, while unused, is asked for only once #n is next in order.
# Both files are a gh update's alone, on the format route too (stale_update sends one there once a sync try is
# lost); a sync try asked at <sha> since (`format-sync-`) keeps its own wait.
capped_hold(){
  local f="$SD/update-refused-$1-$2" said fix="updates the branch" again="after 00:00 UTC"
  if format_route && [ -f "$SD/format-sync-$1-$2" ]; then return 1; fi
  if [ -f "$f" ]; then said="GitHub refused the update of its branch at ${2:0:9}: $(cat "$f")"; fix="clears what GitHub refused or updates the branch"
  elif [ -f "$SD/update-reask-$1-$2" ] && [ ! -f "$SD/updated-$1-$2" ] && [ ! -f "$SD/update-held-$1-$2" ]; then
    said="the update of its branch asked for at ${2:0:9} never landed (no new head $UPDATE_STALE minutes after it)"
  else return 1; fi
  update_capped "$1" || return 1
  if cap_lift "$1"; then
    [ "$NEXT_PR" != "$1" ] || return 1
    again="once it is next in order, or after 00:00 UTC"
  fi
  log "#$1 $3; $said — HELD: $CAP_WHY, so a person $fix, else it is asked again $again"
}
#   update_branch <n> <why> [<sha> <key>] -> 4 on the format route (format_route): no update here; with
# <sha> and <key> the ticket's `base_sync` ({ head, at, why }) asks the pass for a sync try at that head
# (fix-tries.mjs fixCall), once per head; sync_turns adds its `next` as the loop ends. Each ask counts
# toward the day's cap as an update does, and none is made at the cap (3) but once a day for the next in
# order (cap_lift); one already made at that head
# is logged as waited for. UPDATE_OUT says why, for a caller that logs a refusal.
update_branch(){
  local lift=""
  if format_route; then
    UPDATE_OUT="a base merge has fixes to run (§4 Format, or §4 Codegen for a check mapped to codegen), so a worker merges $BASE_BRANCH in and runs them (the pass's sync try) rather than gh pr update-branch"
    [ -n "${3:-}" ] && [ -n "${4:-}" ] || return 4
    if [ -f "$SD/format-sync-$1-$3" ]; then log "#$1 $2; its sync try was already asked of the pass at ${3:0:9} — waiting for it"; return 4; fi
    if update_capped "$1"; then
      if [ "$NEXT_PR" = "$1" ] && cap_lift "$1"; then lift=1
      else log "#$1 $2, but $CAP_WHY — no sync try asked again until tomorrow"; return 3; fi
    fi
    if node "$Q" set "$4" "base_sync=$(jq -nc --arg h "$3" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg w "$2" '{head: $h, at: $at, why: $w}')" >/dev/null 2>&1; then
      touch "$SD/format-sync-$1-$3"; printf '%s %s\n' "$UPDATE_DAY" "$(( ${UPDATE_COUNT:-0} + 1 ))" > "$SD/update-count-$1"
      [ -z "$lift" ] || lift_used "$1" "$2"
      log "#$1 $2 -> sync try asked of the pass at ${3:0:9}: $UPDATE_OUT"
    else log "#$1 $2, but its sync try could not be recorded on $4 — tried again next loop"; fi
    return 4
  fi
  if update_capped "$1"; then
    if [ "$NEXT_PR" = "$1" ] && cap_lift "$1"; then lift=1
    else log "#$1 $2, but $CAP_WHY — not updated again until tomorrow"; return 3; fi
  fi
  # Decided on the mirror's copy, the update waits for a later loop unless one live read still shows the
  # PR open at <sha> (write_confirm, which logs why not); none counts toward the cap.
  write_confirm "$1" update "${3:-}" || return 2
  preview_unit "$1" "$2" "updating the branch" || return 2
  printf '%s %s\n' "$UPDATE_DAY" "$(( ${UPDATE_COUNT:-0} + 1 ))" > "$SD/update-count-$1"
  [ -z "$lift" ] || lift_used "$1" "$2"
  if ! UPDATE_OUT=$(gh pr update-branch "$1" --repo "$REPO" 2>&1); then
    [ -z "${3:-}" ] || printf '%s\n' "$UPDATE_OUT" | tail -1 > "$SD/update-refused-$1-$3"
    return 1
  fi
  [ -z "${3:-}" ] || rm -f "$SD/update-refused-$1-$3"
  mirror_note "$1"
}

# queue_holds <key> -> QSTEPS and QFIRSTS set to its ticket's merge_after and merge_order (comma-separated,
# empty when none); 1 when the queue is there but cannot be read. Its merge_after keys are split as
# needs-you and the pass read them (queue.mjs merge-after, DS-1221): QSTEPS the person's steps, QADMIT
# tickets in no batch nothing builds, QORDER another ticket's code. Each holds the merge alike.
queue_holds(){
  local m a
  QSTEPS=""; QFIRSTS=""; QADMIT=""; QORDER=""
  [ -f "$DESK_QUEUE" ] || return 0
  m=$(jq -r --arg k "$1" '[.tickets[$k].merge_after, .tickets[$k].merge_order] | map((. // "") | split("|") | map(select(. != "")) | join(", ")) | join("\t")' "$DESK_QUEUE" 2>/dev/null) || return 1
  QSTEPS=${m%%$'\t'*}; QFIRSTS=${m#*$'\t'}
  # Words only: a split that cannot be read leaves every key the person's step, as before.
  [ -n "$QSTEPS" ] || return 0
  a=$(node "$Q" merge-after "$1" 2>/dev/null </dev/null) || return 0
  case "$a" in *$'\t'*$'\t'*) ;; *) return 0 ;; esac
  QSTEPS=${a%%$'\t'*}; a=${a#*$'\t'}; QADMIT=${a%%$'\t'*}; QORDER=${a#*$'\t'}
}

# next_in_order <n> <key> <gate json> -> 0 when #n is this loop's next in order: the first PR try_pr reaches,
# past its earlier holds, that is not red, wants no approving review, has no merge_after or merge_order
# hold, is not at the day's update cap where the caller would update it (`update` as the 6th argument) and
# has a clean review at its head (unreviewed; `reviewed` as the 5th argument where the caller has read it
# or updates it unreviewed). The first such PR claims it
# (NEXT_PR, its ticket NEXT_KEY) for the loop; NOT_NEXT says why another is not. A PR that is not BEHIND
# claims it only while a check of its is running or once past every hold before its merge. From try_pr's
# first claim on, each return without a merge gives it back (next_release) or says in a `turn:` comment
# why not; test_merge_driver_reruns.sh checks that.
NEXT_PR=""
next_in_order(){
  NOT_NEXT=""
  if [ -n "$NEXT_PR" ]; then [ "$NEXT_PR" = "$1" ] && return 0; NOT_NEXT="#$NEXT_PR is first"; return 1; fi
  # <waived> (4th): red only on checks the written waiver covers, which counts as not red.
  [ -z "${4:-}" ] && [ "$(printf '%s' "$3" | jq -r .gate.state)" = fail ] && { NOT_NEXT="it is red"; return 1; }
  [ "$(printf '%s' "$3" | jq -r .reviewDecision)" = REVIEW_REQUIRED ] && { NOT_NEXT="it needs an approving review"; return 1; }
  queue_holds "$2" || { NOT_NEXT="the queue could not be read for its merge holds"; return 1; }
  if [ -n "$QSTEPS" ]; then NOT_NEXT="it waits on step $QSTEPS, not yet Done in Jira"; return 1; fi
  if [ -n "$QADMIT" ]; then NOT_NEXT="it waits on $QADMIT, in no batch, which nothing builds until it is admitted"; return 1; fi
  if [ -n "$QORDER" ]; then NOT_NEXT="it merges after $QORDER (merge order: another ticket's code)"; return 1; fi
  if [ -n "$QFIRSTS" ]; then NOT_NEXT="it merges after the PR of $QFIRSTS"; return 1; fi
  # At the cap only a PR about to be updated gives up its turn, and only once today's lift is used (cap_lift).
  [ "${6:-}" = update ] && update_capped "$1" && ! cap_lift "$1" && { NOT_NEXT="$CAP_WHY"; return 1; }
  sync_dead "$1" "$2" "$(printf '%s' "$3" | jq -r '.sha // empty')" && { NOT_NEXT="the sync try asked at its head will not move it (its ticket is stuck there, parked or failed), so it waits for a person"; return 1; }
  [ "${5:-}" != reviewed ] && unreviewed "$1" "$2" "$3" && return 1
  turn_passed "$1" "$(printf '%s' "$3" | jq -r '.sha // empty')" && { NOT_NEXT="$TURN_WHY"; return 1; }
  NEXT_PR="$1"; NEXT_KEY="$2"
}
# turn_passed <n> <sha> -> 0 when #n has held the next-in-order turn at <sha> for HEAD_TURN_SECS without
# merging, so the turn goes to the next ready PR, with TURN_WHY saying why. `turn-<n>` keeps the head and
# when it first claimed the turn there, and `passed` once it is passed over; a new head starts it again, and
# turn_settle drops it once #n no longer holds the turn, or nothing else took it.
HEAD_TURN_SECS="${MERGE_DRIVER_HEAD_TURN_SECS:-1800}"
case "$HEAD_TURN_SECS" in ''|*[!0-9]*) HEAD_TURN_SECS=1800 ;; esac
turn_passed(){
  local f="$SD/turn-$1" head="" since="" passed="" now
  [ -n "$2" ] || return 1
  if [ -f "$f" ]; then read -r head since passed < "$f" || true; fi
  now=$(date +%s)
  case "$since" in ''|*[!0-9]*) head="" ;; esac
  if [ "$head" != "$2" ]; then printf '%s %s\n' "$2" "$now" > "$f"; return 1; fi
  [ -n "$passed" ] || [ $((now - since)) -ge "$HEAD_TURN_SECS" ] || return 1
  [ -n "$passed" ] || printf '%s %s passed\n' "$2" "$since" > "$f"
  TURN_WHY="it has been first in order at ${2:0:9} since $(date -u -d "@$since" +%H:%MZ 2>/dev/null || date -u -r "$since" +%H:%MZ) without merging or a new head, past MERGE_DRIVER_HEAD_TURN_SECS=$HEAD_TURN_SECS, so it is passed over until it gets one"
  log "#$1 HELD as blocking: $TURN_WHY — the next ready PR takes its turn"
}
# turn_settle, as a loop ends: a PR that no longer holds the turn drops its `turn-` record, but one passed over
# keeps it while another PR holds the turn. With none holding it, each passed over gets it back afresh.
turn_settle(){
  local f n passed
  for f in "$SD"/turn-*; do
    [ -f "$f" ] || continue
    n=${f##*/turn-}; passed=""
    read -r _ _ passed < "$f" || true
    [ "$n" = "$NEXT_PR" ] && [ "$n" != "${1:-}" ] && continue
    [ -n "$passed" ] && [ -n "$NEXT_PR" ] && [ "$n" != "${1:-}" ] && continue
    rm -f "$f"
  done
}
# unreviewed <n> <key> <gate json> -> 0 when the merge waits on a clean review at #n's head, with NOT_NEXT
# saying why: such a PR cannot merge this loop, so it takes no turn. An outside reviewer's check that
# passed is the review, and one still running has not said yet, so neither counts as unreviewed. Nor does
# one of desk's housekeeping PRs the person approved at this head (HK).
unreviewed(){
  [ -n "$REVIEW_HOLD" ] && [ -z "$HK" ] || return 1
  [ "$(printf '%s' "$3" | jq -r '.externalReview != null or .externalRunning == true')" = true ] && return 1
  local v
  threads_load "$1"
  v=$(head_verdict "$1" "$(printf '%s' "$3" | jq -r .base)" "$2")
  if [ -z "$v" ]; then NOT_NEXT="its review verdict could not be read"; return 0; fi
  [ "$(printf '%s' "$v" | jq -r --arg sha "$(printf '%s' "$3" | jq -r .sha)" '.clean == true and .head == $sha')" = true ] && return 1
  NOT_NEXT="it has no clean review at its head: $(printf '%s' "$v" | jq -r '.why // "the head moved as it was read"')"
}
# sync_dead <n> <key> <sha> -> 0 when the sync try the driver asked at <sha> (format-sync-) will bring no
# new head: its ticket is stuck at that head (formatSyncFix: a try made there did not move it), parked or
# failed. Its ask stays an update in flight (behind), so without this it would hold the turn for good.
sync_dead(){
  [ -n "$2" ] && [ -n "$3" ] && [ -f "$SD/format-sync-$1-$3" ] && [ -f "$DESK_QUEUE" ] || return 1
  jq -e --arg k "$2" --arg h "$3" '.tickets[$k] | (.stuck.head == $h) or .state == "parked" or .state == "failed"' "$DESK_QUEUE" >/dev/null 2>&1
}
# sync_unstarted <n> <sha> <key> -> 0 when the sync try the driver asked at <sha> is queued on <key>
# (triaged, its `fix` that try) and has not started, with SYNC_WAIT saying how long since the ask
# (`base_sync.at`) and anything of the ticket's that keeps it from starting. The pass, not the driver,
# starts it, so the PR is held for it from the first loop: logged as a hold, which pass/merge-stall.mjs
# reads, rather than as a wait it stops excusing once the ask is STALL_MS old.
sync_unstarted(){
  SYNC_WAIT=""
  [ -n "$3" ] && [ -f "$SD/format-sync-$1-$2" ] && [ -f "$DESK_QUEUE" ] || return 1
  SYNC_WAIT=$(jq -r --arg k "$3" --arg h "$2" --argjson now "$(date +%s)" '.tickets[$k]
    | select(.state == "triaged" and .fix.kind == "sync" and .fix.head == $h and (.fix.finished | not) and .base_sync.head == $h)
    | ((($now - (.base_sync.at | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601)) / 60) | floor) as $m
    | "\($m) minutes"
      + (if (.open_questions // 0) > 0 then ", and it waits on \(.open_questions) open question(s)" else "" end)
      + ((.cycle_link // "" | tostring | split("|") | map(select(. != "")) | join(", ")) as $c
         | if $c != "" then ", and it is in a blocker cycle with \($c)" else "" end)' "$DESK_QUEUE" 2>/dev/null)
  [ -n "$SYNC_WAIT" ]
}
next_release(){ [ "$NEXT_PR" = "$1" ] && NEXT_PR=""; return 0; }

# recheck_mark <key> <sha>: its ticket records the update of its branch from the base as `recheck`
# ({ first, at, head, count }: the first update's time, the latest's, the head it updated, and how many),
# which merge-stages.mjs reads as the time spent re-checking against a newer base.
recheck_mark(){
  [ -n "$1" ] && [ -f "$DESK_QUEUE" ] || return 0
  [ -n "$EPIC_KEY" ] && [ "$1" = "$EPIC_KEY" ] && return 0
  local now v; now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  v=$(jq -c --arg k "$1" --arg at "$now" --arg head "$2" \
    '.tickets[$k].recheck // {} | { first: (.first // $at), at: $at, head: $head, count: ((.count // 0) + 1) }' "$DESK_QUEUE" 2>/dev/null) || return 0
  node "$Q" set "$1" "recheck=$v" >/dev/null 2>&1 || log "its re-check could not be recorded on $1"
}

# sync_turns: once a loop has settled which PR is next in order, each ticket's `base_sync.next` says whether
# it is that PR's, whose try the pass starts first (spawn-order.mjs syncTryNext): an ask made before its PR
# came next is marked, and one whose PR lost the turn, or gave it back with no other taking it, is unmarked.
# A base's light loop (--base) changes none: the queue is the standing batch's, whose PRs merge into
# another base.
sync_turns(){
  local k next
  [ -z "$BASE_ONLY" ] && [ -f "$DESK_QUEUE" ] || return 0
  while IFS="$TAB" read -r k next; do
    [ -n "$k" ] || continue
    node "$Q" set "$k" "base_sync.next=$next" >/dev/null 2>&1 </dev/null || log "could not record on $k whether its sync try is the next in order's"
  done <<EOF_TURNS
$(jq -r --arg k "${NEXT_PR:+$NEXT_KEY}" '.tickets | to_entries[] | select(.value.base_sync) | (.key == $k) as $next | select((.value.base_sync.next == true) != $next) | "\(.key)\t\($next)"' "$DESK_QUEUE" 2>/dev/null)
EOF_TURNS
}

# behind <n> <sha> <key> [<why> <what> <note>] -> 0 once it updated the branch: once per head where §3
# pr-update-branch is yes, else parked for a person with queue note <note>. <why> is update_branch's
# reason and <what> the log's word for the state; both default to BEHIND, as GitHub reports it. A gh update
# asked for and not landed is logged HELD, which pass/merge-stall.mjs reads as a hold; a sync try's wait is not,
# as that check excuses it by the ticket's `base_sync`.
behind(){
  local rc=0 at next="it is asked once more" why="${4:-BEHIND}" what="${5:-BEHIND}" note="${6:-behind $BASE_BRANCH; §3 pr-update-branch is $UPDATE_PERM}"
  if [ "$UPDATE_PERM" = yes ]; then
    stale_update "$1" "$2" "$3" "$what"
    if [ -f "$SD/update-held-$1-$2" ]; then
      log "#$1 $what; gh pr update-branch was asked twice at ${2:0:9} and GitHub gave no new head either time — HELD: the update never landed, so a person updates its branch"; return 1
    fi
    if [ -f "$SD/updated-$1-$2" ]; then
      if sync_unstarted "$1" "$2" "$3"; then log "#$1 $what; its sync try asked at ${2:0:9} is queued on $3 and has not started in $SYNC_WAIT — HELD for the pass to start it"; return 1; fi
      if [ -f "$SD/format-sync-$1-$2" ]; then log "#$1 $what; update already requested at ${2:0:9} — waiting for it"; return 1; fi
      at=$(date -u -r "$SD/updated-$1-$2" +%H:%MZ 2>/dev/null) || at=""
      [ -f "$SD/update-reask-$1-$2" ] && next="a person updates its branch"
      log "#$1 $what; update already requested at ${2:0:9}${at:+ ($at)} — HELD for it to land; with no new head $UPDATE_STALE minutes after the request, $next"; return 1
    fi
    if capped_hold "$1" "$2" "$what"; then NO_SYNC=""; return 1; fi
    # 4: on the format route the pass's sync try merges it, and update_branch has logged the ask or
    # the wait for it; 2 and 3 (the preview build, the day's cap) are logged there too. An ask made at
    # this head is an update in flight, as gh's is: it keeps its next-in-order turn (try_pr reads
    # `updated-`), so one PR at a time is synced and each merge does not make every other one stale.
    update_branch "$1" "$why" "$2" "$3" || rc=$?
    NO_SYNC=""
    if [ "$rc" = 0 ]; then touch "$SD/updated-$1-$2"; recheck_mark "$3" "$2"; log "#$1 $what -> gh pr update-branch (new head and fresh checks follow) — HELD for them"; return 0
    elif [ "$rc" = 4 ] && [ -f "$SD/format-sync-$1-$2" ]; then touch "$SD/updated-$1-$2"; recheck_mark "$3" "$2"
    elif [ "$rc" = 1 ]; then
      capped_hold "$1" "$2" "$what" || log "#$1 $what and update-branch refused: $(printf '%s' "$UPDATE_OUT" | tail -1) — backed off, and asked again after it"
      back_off "$1"
    fi
  else
    log "#$1 $what and §3 pr-update-branch is $UPDATE_PERM — parked for a person to update"
    queue_note "$3" "$note"
  fi
  return 1
}

# Reruns per check per head (RERUNS_MAX, RERUN_COOLDOWN, reruns_at, rerun), shared with pass.mjs.
# shellcheck source=rerun.sh
. "$DESK_ENV_DIR/rerun.sh"

# stale_approval <n> <sha> <gate json> -> STALE set to the red approval or verdict state checks rerun
# this loop, one per line. A run that started before the head's newest approval (an APPROVED review of
# the head, or a clean verdict at it from any account; for a check §4 lists as verdict, the clean verdict
# only) read the PR before it: its job is rerun once per head, where §3 ci-rerun is yes. Red again after
# that, the check takes its route as any other.
STALE=""
stale_approval(){
  local reds ap at by vat vby listed when who name rid jid started newer ok f="$SD/approval-rerun-$1-$2"
  STALE=""
  reds=$(printf '%s' "$3" | jq -r '.gate.stateFailing[]? | select((.kind == "approval" or .kind == "verdict") and .startedAt != null) | "\(.name)\t\(.runId // "")\t\(.jobId // "")\t\(.startedAt)\t\(.listed // .kind)"')
  [ -n "$reds" ] || return 0
  threads_load "$1"
  ap=$(threads_raw "$1" | node "$THREADS" approved --clean "$CLEAN_ROW" 2>/dev/null) \
    || { log "#$1 could not read its approvals, so its red state check is not weighed for a rerun"; return 0; }
  [ "$(printf '%s' "$ap" | jq -r .head)" = "$2" ] || return 0
  at=$(printf '%s' "$ap" | jq -r '.at // empty'); by=$(printf '%s' "$ap" | jq -r '.by // empty')
  vat=$(printf '%s' "$ap" | jq -r '.verdict.at // empty'); vby=$(printf '%s' "$ap" | jq -r '.verdict.by // empty')
  [ -n "$at" ] || return 0
  while IFS="$TAB" read -r name rid jid started listed; do
    [ -n "$name" ] || continue
    if [ "$listed" = verdict ]; then when="$vat"; who="$vby"; else when="$at"; who="$by"; fi
    [ -n "$when" ] || continue
    newer=$(jq -nr --arg a "$when" --arg s "$started" 'def t: sub("\\.[0-9]+"; "") | fromdateiso8601; ($a | t) > ($s | t)' 2>/dev/null)
    [ "$newer" = true ] || continue
    if grep -qxF "$name" "$f" 2>/dev/null; then
      log "#$1 \"$name\" was rerun once at ${2:0:9} for the review its run started before, and is red again — not rerunning it a second time"; continue
    fi
    [ "$RERUN_PERM" = yes ] || { log "#$1 \"$name\" ran before $who at ${2:0:9}, but §3 ci-rerun is $RERUN_PERM, so it is not rerun"; continue; }
    log "#$1 \"$name\" failed in a run started $started, before $who at ${2:0:9} ($when): rerunning it once at this head"
    write_confirm "$1" rerun "$2" "$name" || continue
    printf '%s\n' "$name" >> "$f"
    ok=""
    if [ -n "$jid" ]; then gh run rerun --job "$jid" --repo "$REPO" >/dev/null 2>&1 && ok=1
    elif [ -n "$rid" ]; then gh run rerun "$rid" --repo "$REPO" --failed >/dev/null 2>&1 && ok=1; fi
    if [ -n "$ok" ]; then
      mirror_note "$1"
      STALE="$STALE$name"$'\n'
      node "$DESK_RUN_BIN/standing.mjs" taken ci-rerun "reran \"$name\" on #$1 at ${2:0:9}" --pr "$1" >/dev/null 2>&1 || true
    else log "#$1 rerun of \"$name\" refused"; fi
  done <<EOF_STALE
$reds
EOF_STALE
}

# waivable <n> <sha> <gate json> <key> -> 0 when the red head may merge on the written waiver (header),
# with WAIVED set to its check names, quoted and comma-joined, then any listed tests it waives in
# brackets. Otherwise says why and returns 1.
# Only reruns GitHub accepted count, and the last must have had its cooldown to report.
WAIVED=""
waivable(){
  local w reason checks name cnt short last
  WAIVED=""
  w=$(printf '%s' "$3" | jq -c '.waiver // empty'); [ -n "$w" ] || return 1
  reason=$(printf '%s' "$w" | jq -r '.reason // ""')
  checks=$(printf '%s' "$w" | jq -r '.checks[]')
  short=$(printf '%s' "$w" | jq -r '[.checks[] | "\"\(.)\""] | join(", ")')
  case "$reason" in
    unlisted) return 1 ;;   # a red check nobody has written a waiver for: red, as ever
    required)
      log "#$1 $short is in §4 Known flaky checks but is a §4 Required check: branch protection enforces it, so it is never waived (a bypass is never used) — report it"
      queue_note "$4" "red on required check $short, listed as flaky: never waived, so nothing merges it until it passes"
      return 1 ;;
    paths) log "#$1 the waiver for $short does not apply: the diff touches $(printf '%s' "$w" | jq -r '[.hits[] | "\(.files[0]) (\(.glob), for \"\(.check)\")"] | join("; ")')"; return 1 ;;
    files) log "#$1 the waiver for $short does not apply: the PR's file list could not be read"; return 1 ;;
    annotations) log "#$1 the waiver for $short does not apply: its failure annotations could not be read in full, so nothing says which test failed"; return 1 ;;
    tests) log "#$1 the waiver for $short does not apply: it failed in a test §4 Known flaky checks does not list$(printf '%s' "$w" | jq -r 'if (.lines // []) | length > 0 then " (" + ((.lines // [])[:2] | join("; ")) + ")" else ", or its failures name no test" end')"; return 1 ;;
    gate) log "#$1 the waiver for $short does not apply: $(printf '%s' "$w" | jq -r '(.reasons // [])[:2] | join("; ")')"; return 1 ;;
    "") ;;
    *) return 1 ;;
  esac
  [ "$RERUN_PERM" = yes ] || { log "#$1 $short is a known flaky check, but it is waived only after the driver's two reruns and §3 ci-rerun is $RERUN_PERM — report it"; return 1; }
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    cnt=$(reruns_at "$1" "$2" "$name" ok)
    if [ "${cnt:-0}" -lt "$RERUNS_MAX" ]; then log "#$1 \"$name\" is a known flaky check: waived only once still red after $RERUNS_MAX accepted reruns at ${2:0:9} (${cnt:-0} so far)"; return 1; fi
  done <<EOF_WAIVE
$checks
EOF_WAIVE
  last=$(cat "$SD/cooldown-$1" 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - last )) -lt "$RERUN_COOLDOWN" ]; then log "#$1 $short is a known flaky check: waiting out the last rerun's cooldown before reading it as still red"; return 1; fi
  # A check listed by its tests names the tests it is waived for, so the log and the ticket say which.
  WAIVED="$short$(printf '%s' "$w" | jq -r '(.tests // []) | if length > 0 then " (test" + (if length > 1 then "s " else " " end) + (map("\"\(.file) > \(.title)\"") | join(", ")) + ")" else "" end')"
}

# flaky_ticket <n> <sha> <gate json> <key> <waived checks>: once a waived PR has merged, the ticket that
# gets the flake fixed. Filed once per PR and head; the body stays in <state>/merge-driver for whoever
# files it by hand.
flaky_ticket(){
  local body="$SD/flaky-$1-$2.md" summary="Flaky check $5 waived to merge PR #$1" out size=() sizeline="" by_hand
  [ -f "$SD/flaky-filed-$1-$2" ] && return 0
  # Jira refuses a summary over 255 characters, which a long test name or several reach; the body names them all.
  summary=$(jq -rn --arg s "$summary" '$s | if length > 255 then .[0:252] + "..." else . end')
  # The command to file it by hand, quoted so it pastes as written: the summary holds quotes and a `>`.
  by_hand="desk-jira create Bug $(printf '%q' "$summary") $(printf '%q' "$body")"
  # desk-jira's lint wants a size: the §4 Size field where there is one, else the body's first line.
  if [ -n "$SIZE_FIELD" ] && [ "$SIZE_FIELD" != none ]; then size=("$SIZE_FIELD=S"); else sizeline="Size: S"; fi
  printf '%s' "$3" | jq -r --arg repo "$REPO" --arg n "$1" --arg sha "$2" --arg key "$4" --arg size "$sizeline" '
    def run: "https://github.com/\($repo)/actions/runs/\(.)";
    (if $size != "" then $size, "" else empty end),
    "## Outcome",
    "The merge driver merged [PR #\($n)](https://github.com/\($repo)/pull/\($n)) (\($key)) at head `\($sha)` past a red check named in config §4 Known flaky checks. It was still red after two reruns and the PR touched none of the paths the row gives for it. This ticket is the cost of that waiver: make the check pass reliably, so nothing is merged past it again.",
    "",
    "- Check: \(.waiver.checks | map("`\(.)`") | join(", "))",
    ((.waiver.tests // [])[] | "- Test: `\(.file) > \(.title)` in `\(.check)`"),
    "- PR: https://github.com/\($repo)/pull/\($n)",
    "- Head SHA: `\($sha)`",
    "- Failing run: \(if (.waiver.runs | length) > 0 then (.waiver.runs | map(run) | join(", ")) else "(no run id reported)" end)",
    "",
    "## Acceptance criteria",
    "1. AC1: Given the check named above, when it runs on a change that does not touch the paths its §4 Known flaky checks row gives, then it passes on the first run.",
    "",
    "## Verification",
    "- The failing run above, read for the cause before any fix.",
    "",
    "## Design",
    "No UI.",
    "",
    "## Out of scope",
    "- Changing the code PR #\($n) merged."' > "$body" || { log "#$1 waiver ticket body could not be written"; return 1; }
  if [ "$TRACKER" != jira ]; then
    log "#$1 WAIVED: no tracker (§4 Tracker is ${TRACKER:-unset}), so no ticket filed — the flake's details are in $body"; touch "$SD/flaky-filed-$1-$2"; return 0
  fi
  if [ "$JIRA_CREATE_PERM" != yes ]; then
    log "#$1 WAIVED: ticket not filed, config §3 jira-create is $JIRA_CREATE_PERM — ask, then: $by_hand"; touch "$SD/flaky-filed-$1-$2"; return 0
  fi
  if out=$(desk-jira create Bug "$summary" "$body" ${size[@]+"${size[@]}"} 2>&1); then
    touch "$SD/flaky-filed-$1-$2"; log "#$1 WAIVED: filed $(printf '%s' "$out" | grep -m1 '^created' | sed 's/^created //')"
  else
    log "#$1 WAIVED: the ticket was not filed ($(printf '%s' "$out" | tail -1)) — file it by hand: $by_hand"
    touch "$SD/flaky-filed-$1-$2"
  fi
}

# close_merged <n> <key> [<onto default: yes|no>]: once #n has merged, its ticket goes to §4 Done state
# where §3 jira-close-own-merged is yes and no other PR on the key is still open, by anyone, on any base;
# read back after. #n itself never counts, so a listing that still shows it open cannot hold the ticket
# back. A PR merged into a batch base, or any merge with §4 Done when at production, is held instead
# (hold_done), and the pass makes the Done move (pass/done-when.mjs). A failure is logged and never
# undoes the merge.
close_merged(){
  local n="$1" key="$2" onto="${3:-yes}" open st out
  if [ "$(node "$DESK_ENV_CLI" ticket-kind "$key" 2>/dev/null)" = issue ]; then close_ticket_issue "$n" "$key"; return 0; fi
  [ "$TRACKER" = jira ] && [ "$(node "$DESK_ENV_CLI" ticket-kind "$key" 2>/dev/null)" = tracker ] || return 0
  if [ "$CLOSE_PERM" != yes ]; then log "#$n $key left as it is: config §3 jira-close-own-merged is $CLOSE_PERM"; return 0; fi
  case "$DONE_STATE" in ''|TODO*|none) log "#$n $key not moved: config §4 Done state is not set — run /desk-setup"; return 0 ;; esac
  if ! open=$(PRS_BASE='' PRS_ANY=1 prs open "$key"); then
    log "#$n $key not moved to $DONE_STATE: open PRs could not be listed ($(gh_err_line "$GH_ERR"))"; return 0
  fi
  open=$(printf '%s\n' "$open" | awk -F'\t' -v n="$n" '$1 != "" && $1 != n { printf "%s#%s", s, $1; s = " " }')
  if [ -n "$open" ]; then log "#$n $key left as it is: $open still open on the key"; return 0; fi
  st=$(desk-jira get "$key" --json 2>/dev/null | jq -r '.fields.status.name // empty')
  if [ "$st" = "$DONE_STATE" ]; then log "#$n $key already $DONE_STATE"; close_issues "$n" "$key"; return 0; fi
  if [ "$onto" != yes ] || [ "$DONE_WHEN" = production ]; then hold_done "$n" "$key" "$onto" "$st"; return 0; fi
  if ! out=$(jira_move "$key" "$DONE_STATE" 2>&1); then
    log "#$n $key not moved to $DONE_STATE: $(printf '%s' "$out" | head -1) — move it by hand"; return 0
  fi
  st=$(desk-jira get "$key" --json 2>/dev/null | jq -r '.fields.status.name // empty')
  if [ "$st" = "$DONE_STATE" ]; then log "#$n $key moved to $DONE_STATE (read back; §3 jira-close-own-merged)"; close_issues "$n" "$key"
  else log "#$n $key transition sent but it reads ${st:-unreadable}, not $DONE_STATE — check it by hand"; fi
}
# hold_done <n> <key> <onto default> <status>: the ticket is marked done_when=due on the queue for the
# pass, and with §4 Done when at production moved to §4 Review state under §3 jira-transition; read back.
hold_done(){
  local n="$1" key="$2" why out st
  if [ "$3" != yes ]; then why="it merged into $BASE_BRANCH, so it is Done once the promotion PR takes it to the default branch"
  else why="config §4 Done when is production, so it is Done once a deployment record shows it live on production"; fi
  if node "$Q" set "$key" done_when=due >/dev/null 2>&1; then log "#$n $key not moved to $DONE_STATE: $why"
  else log "#$n $key not moved to $DONE_STATE ($why), and the hold could not be recorded on the queue — move it by hand once it ships"; fi
  [ "$DONE_WHEN" = production ] || return 0
  case "$REVIEW_STATE" in ''|TODO*|none) return 0 ;; esac
  [ "$4" = "$REVIEW_STATE" ] && return 0
  if [ "$TRANSITION_PERM" != yes ]; then log "#$n $key left in ${4:-its state}: config §3 jira-transition is $TRANSITION_PERM, so it is not moved to $REVIEW_STATE"; return 0; fi
  if ! out=$(jira_move "$key" "$REVIEW_STATE" 2>&1); then
    log "#$n $key not moved to $REVIEW_STATE: $(printf '%s' "$out" | head -1)"; return 0
  fi
  st=$(desk-jira get "$key" --json 2>/dev/null | jq -r '.fields.status.name // empty')
  if [ "$st" = "$REVIEW_STATE" ]; then log "#$n $key moved to $REVIEW_STATE (read back; §4 Done when is production)"
  else log "#$n $key transition sent but it reads ${st:-unreadable}, not $REVIEW_STATE — check it by hand"; fi
}
# holds_done <key> <onto default>: whether close_merged would hold the ticket's Done move (hold_done)
# rather than make it, judged before the merge is recorded so the hold goes on the queue first and no
# pass archives the merged ticket in between. close_merged's own checks still run after.
holds_done(){
  { [ "$2" != yes ] || [ "$DONE_WHEN" = production ]; } && [ "$TRACKER" = jira ] && [ "$CLOSE_PERM" = yes ] \
    && [ "$(node "$DESK_ENV_CLI" ticket-kind "$1" 2>/dev/null)" = tracker ] \
    && case "$DONE_STATE" in ''|TODO*|none) false ;; *) true ;; esac
}
# jira_move <key> <state>: moves <key> by the transition that leads to <state>, as desk-jira transitions
# lists them, else by <state> as a transition's name: the pass's pick (adopted-move.mjs --move-to).
jira_move(){
  node "$DESK_RUN_BIN/adopted-move.mjs" "$1" --move-to "$2"
}
# adopted_move <n> <key>: an adopted PR's ticket (queue.mjs adopt or takeover, with its ticket) never had
# a worker's Stage 8 move it to §4 Review state, so once #n has merged it is moved there from To Do or
# §4 In-progress state under §3 jira-transition, and read back; otherwise the move goes on needs-you
# (adopted-move.mjs). After close_merged, so a ticket it moved to §4 Done state is left. Any other PR
# prints nothing. A failure is logged and never undoes the merge.
adopted_move(){
  local line
  [ "$TRACKER" = jira ] || return 0
  while IFS= read -r line; do
    [ -n "$line" ] && log "#$1 $2 $line"
  done < <(node "$DESK_RUN_BIN/adopted-move.mjs" "$2" --pr "$1" --state "$DESK_STATE" 2>&1)
}
# close_ticket_issue <n> <issue-key>: with §4 Tracker none, the issue the merged ticket works from is
# closed where #n's closing keyword did not close it (issue-close.mjs, §3 gh-issue-close); its line is logged.
close_ticket_issue(){
  local line
  while IFS= read -r line; do
    [ -n "$line" ] && log "#$1 $2 $line"
  done < <(node "$DESK_RUN_BIN/issue-close.mjs" "$2" --pr "$1" --repo "$REPO" 2>&1)
}
# close_issues <n> <key>: once the ticket is Done, each GitHub issue in this repo its web links name is
# closed when every ticket linking it is done (linked-issues.mjs, §3 gh-close-linked-issue); each line
# it prints is logged.
close_issues(){
  local line
  while IFS= read -r line; do
    [ -n "$line" ] && log "#$1 $2 $line"
  done < <(node "$DESK_RUN_BIN/linked-issues.mjs" "$2" --repo "$REPO" 2>&1)
}

# A §4 Merge holds check is run once per PR head, recorded in <state>/merge-driver/hold-check-<n>-<sha>.*:
# .ok once every check passed, .failed (`<id>\t<hold>\t<why>`) once one did not; what each printed is in
# hold-check-<n>-<sha>-<id>/output. A failed head is never run again; a new head runs it afresh.
check_failed_note(){ # check_failed_note <key> <failed record> <sha>
  local id hold why
  IFS="$TAB" read -r id hold why < "$2" || return 0
  queue_note "$1" "merge hold: $hold; check \`$id\` failed at ${3:0:9}: ${why:-it gave no reason}"
}
# check_off_note <key> <checks> <why not run>: the first check hold's step and id, and every other check
# the PR's holds name, so none of them is left out of the person's item.
check_off_note(){
  local first more
  first=$(printf '%s\n' "$2" | head -1)
  more=$(printf '%s\n' "$2" | tail -n +2 | cut -f1 | awk 'NF { printf "%s`%s`", s, $0; s = ", " }')
  queue_note "$1" "merge hold: $(printf '%s' "$first" | cut -f2); check \`$(printf '%s' "$first" | cut -f1)\` not run: $3${more:+ (it also names $more)}"
}
# merge_unclaim <n> <sha> <key> <why>: closes this driver's merge-log claim on PR <n> at <sha> with a
# `failed` event, for a merge it gave up before `gh pr merge`.
merge_unclaim(){
  node "$DESK_RUN_BIN/merge-log.mjs" record "$1" "$2" --by "$MERGER" --event failed ${3:+--ticket "$3"} --why "not merged: $4" --repo "$REPO" >/dev/null 2>&1 \
    || log "#$1 its claim was not closed in the merge log"
}
# run_checks <n> <sha> <key> <checks> -> 0 once each check has passed at <sha>. <checks> is lines `<handler id>\t<hold>`. Each is desk's own handler (host-actions.mjs
# hold-check), run with no shell from a fresh folder the driver owns, given the repo, the PR and the head.
run_checks(){
  local n="$1" sha="$2" key="$3" rec="$SD/hold-check-$1-$2" id hold why
  if [ ! -f "$rec.ok" ]; then
    while IFS="$TAB" read -r id hold; do
      [ -n "$id" ] || continue
      log "#$n running the §4 Merge holds check $id at ${sha:0:9} (§3 merge-hold-routine)"
      if ! why=$(node "$DESK_RUN_BIN/host-actions.mjs" hold-check "$id" --repo "$REPO" --pr "$n" --head "$sha" --dir "$rec-$id" </dev/null 2>&1); then
        why=$(printf '%s\n' "$why" | grep -v '^[[:space:]]*$' | tail -1 | cut -c1-300)
        printf '%s\t%s\t%s\n' "$id" "$hold" "$why" > "$rec.failed"
        log "#$n its §4 Merge holds check $id FAILED at ${sha:0:9}: ${why:-it gave no reason}; not merging, and not run again at this head (output: $rec-$id/output)"
        check_failed_note "$key" "$rec.failed" "$sha"
        return 1
      fi
      log "#$n check $id passed at ${sha:0:9}"
    done <<EOF_CHECKS
$4
EOF_CHECKS
    touch "$rec.ok"
  fi
  # The check read this commit: a head that moved meanwhile is a different change, which the merge's one
  # confirming read (gh-confirm.mjs, after this) refuses, and the merge is pinned to this commit.
}
# held_green <key> <n> <sha> <gate state> [<hold>]: a PR held for a person records its head once it is
# green there (hold_green), for the pass's one push per head. A check rerunning or red at that same head
# keeps the record marked `green: false`, so the pass sends nothing for it while the key it was pushed
# under stays sent, and green again there pushes nothing new; another head, or a PR no longer held for
# a person (`none`), clears it. A ticket's goes
# on the ticket, the epic PR's on the queue's promotion, and a PR no ticket owns, which has no note,
# under ticketless_hold_green by number with its hold (`merge hold: <first hold>`); a Dependabot PR's
# the same way under dependabot_hold_green, which dependabot_prs empties of PRs no longer open.
held_green(){
  local was off rec field="" map sel
  if [ -n "$EPIC_KEY" ] && [ "$1" = "$EPIC_KEY" ]; then field=promotion.hold_green; sel='.promotion.hold_green'
  elif [ -n "$TICKETLESS" ]; then
    map=ticketless_hold_green; [ -n "$DEPENDABOT_PR" ] && map=dependabot_hold_green
    field="$map.$2"; sel='(.[$m] // {})[$n]'
  elif [ -n "$1" ]; then sel='.tickets[$k].hold_green'
  else return 0; fi
  was=$(jq -r --arg k "$1" --arg m "${map:-}" --arg n "$2" "($sel).head // \"\"" "$DESK_QUEUE" 2>/dev/null)
  off=$(jq -r --arg k "$1" --arg m "${map:-}" --arg n "$2" "($sel).green == false" "$DESK_QUEUE" 2>/dev/null)
  if [ "$4" = pass ] && [ -n "$was" ] && [ "$was" = "$3" ]; then
    [ "$off" = true ] && held_green_set "$1" "$field" .green=true
  elif [ "$4" = pass ]; then
    [ -n "$3" ] || return 0
    rec=$(jq -nc --argjson n "$2" --arg h "$3" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg hold "${5:-}" '{pr: $n, head: $h, at: $at} + (if $hold == "" then {} else {hold: $hold} end)')
    held_green_set "$1" "$field" "=$rec"
  elif [ -n "$was" ] && { [ "$4" = none ] || [ "$was" != "$3" ]; }; then
    held_green_set "$1" "$field" =null
  elif [ -n "$was" ] && [ "$off" != true ]; then
    held_green_set "$1" "$field" .green=false
  fi
}
# held_green_set <key> <field> <suffix>: writes hold_green<suffix> on the ticket, or <field><suffix>.
held_green_set(){
  if [ -n "$2" ]; then node "$Q" set-batch "$2$3" >/dev/null 2>&1 || true
  else node "$Q" set "$1" "hold_green$3" >/dev/null 2>&1 || true; fi
}

# The person's instruction on a ready PR (needs-you resume, fix-tries.mjs instructionFix) leaves it open
# for a worker to change: until pass.mjs closes that fix, its head is not yet what the person asked for,
# and a worker that parked or failed has not done it. A migration rename try (renamesFix) is the same: a
# green child still names the old file until it is done. A queue that cannot be read holds it too.
instruction_held(){ # instruction_held <n> <key> <gate json> -> 0 when the merge waits on that worker
  local open
  [ -f "$DESK_QUEUE" ] || return 1
  if ! open=$(jq -r --arg k "$2" '(.tickets[$k].fix // {}) | if .finished then "" else (.kind // "") end' "$DESK_QUEUE" 2>/dev/null); then
    log "#$1 could not read the queue for the person's instruction — not merging it this loop"
  elif [ "$open" = instruction ]; then
    log "#$1 HELD: a worker has still to carry out the person's instruction on it — not merging until that fix is finished"
  elif [ "$open" = renames ]; then
    log "#$1 HELD: a worker has still to update the migrations it names — not merging until that fix is finished"
  else
    return 1
  fi
  disarm "$1" "$3"
  rm -f "$SD/green-$1" "$SD/held-$1"
}

# An epic batch not in feature mode lands its base through one epic PR into §0 Default branch, which
# pass.mjs opens once every child has merged and records as the queue's promotion. Out of draft it is
# merged as a child is, under the epic's key. Holds its children carried into the base leave it to a
# person, as pass.mjs says. Whether its children are through is batch-state.mjs promotionReadiness, the answer
# promotion-owner.mjs and `gate.mjs may-arm` read too. -> `<n>\t<epic key>\tepic` for one to try, or nothing.
epic_pr(){
  local line n key carried open why st view armed
  line=$(node --input-type=module - "$DESK_RUN_BIN/batch-state.mjs" "$DESK_RUN_BIN/moved-out.mjs" "$DESK_QUEUE" <<'NODE'
import { pathToFileURL } from 'node:url';
const [bs, moved, qf] = process.argv.slice(2);
const { promotionReadiness, unreadyWhy } = await import(pathToFileURL(bs).href);
const { readSettled } = await import(pathToFileURL(moved).href);
let q = {};
try { q = readSettled(qf); } catch { process.exit(0); }
const r = promotionReadiness(q);
if (r?.kind !== 'epic') process.exit(0);
console.log([r.pr, q.epic, r.carried.length ? 'held' : '-', r.open.join(', ') || '-', r.ready ? '-' : `epic PR, ${unreadyWhy(r)}`].join('\t'));
NODE
) || return 0
  [ -n "$line" ] || return 0
  IFS="$TAB" read -r n key carried open why <<EOF_EPIC
$line
EOF_EPIC
  # It runs in a $( ): what it logs goes to stderr, so only the PR's line is read.
  # A child still in the batch and not through (batch-state.mjs holdThrough: its current work merged,
  # so not one requeued since its first merge) would land on §0 Default branch half done, so the PR
  # waits for it, and an auto-merge armed on it is turned off (epic_armed).
  if [ "$open" != - ]; then
    log "epic PR #$n HELD: child(ren) $open not yet closed out (merged into $BASE_BRANCH, or dropped from the batch)" >&2
    epic_armed "$n" "$why"
    return 0
  fi
  # Read with its state, so an unchanged epic PR reuses its verdict (pr_state): from the mirror with its
  # fingerprint where reads are on (gh_pr_view). The pass records an epic PR that was already open,
  # whoever wrote it: only the handle's own is merged.
  view=$(gh_pr_view "$n" "number,state,isDraft,title,baseRefName,author,$PR_STATE_FIELDS" 2>/dev/null) || view=""
  [ -z "$view" ] || printf '%s' "$view" | jq -c '[.]' > "$LIST_EPIC" 2>/dev/null || true
  # One held for the holds its children carried is never GitHub's to merge, so an auto-merge armed on it is
  # turned off every loop, on a live read whatever the mirror holds (epic_armed says why), and before an
  # unread copy ends this PR's loop. Where that live read fails, on the copy.
  if [ "$carried" = held ]; then
    armed="$view"
    if [ "$MIRROR_MODE" = on ]; then
      armed=$(gh pr view "$n" --repo "$REPO" --json state,headRefOid,autoMergeRequest 2>/dev/null </dev/null) || armed=""
      # The mirror's copy, marked so, is no live read: disarm reads the PR live before acting on it.
      [ -n "$armed" ] || armed=$(printf '%s' "$view" | jq -c '. + { mirrored: true }' 2>/dev/null)
    fi
    [ -z "$armed" ] || epic_armed "$n" "$why" "$armed"
  fi
  st=$(printf '%s' "$view" | jq -r --arg me "$AUTHOR" '"\(.state) \(.isDraft) \(if ((.author.login // "") | ascii_downcase) == ($me | ascii_downcase) then "own" else "other" end)"' 2>/dev/null)
  [ -n "$st" ] || { log "epic PR #$n could not be read — not merging it this loop" >&2; return 0; }
  if [ "$carried" = held ]; then
    log "epic PR #$n HELD: its children carried §4 Merge holds into $BASE_BRANCH, so a person merges it" >&2
    # Held for the person all the same, so green at a head it gets their one push for that head, but only
    # once it is out of draft: a draft is not yet theirs to merge. Its record is left as it is in draft, so
    # a head already pushed is not pushed again when it leaves draft once more. A closed one gets none.
    EPIC_KEY="$key"; TICKETLESS=""
    case "$st" in
      "OPEN false "*)
        # Only a person merges it, so an unchanged one reuses its kept verdict (gate_kept).
        g=$(gate_kept "$n") || return 0
        held_green "$key" "$n" "$(printf '%s' "$g" | jq -r '.sha // empty')" "$(printf '%s' "$g" | jq -r '.gate.state // empty')" "merge hold: its children carried §4 Merge holds into $BASE_BRANCH" ;;
      "OPEN true "*) ;;
      *) held_green "$key" "$n" "" "${st%% *}" ;;
    esac
    return 0
  fi
  case "$st" in
    "OPEN false own") printf '%s\t%s\tepic\n' "$n" "$key" ;;
    "OPEN true own") log "epic PR #$n draft (still reviewing)" >&2 ;;
    "OPEN "*" other") log "epic PR #$n is not by $AUTHOR — left to its author, not merged" >&2 ;;
  esac
}

# An epic PR held for its children (open, or holds they carried) is not GitHub's to merge either: an
# auto-merge armed on it, by a session or by hand, would land the half-finished epic once its required
# checks pass, so it is disarmed (disarm), with the one line saying why and which children are open.
# Whatever §3b "Promotion owner" says: the epic PR is this driver's to merge, as a child is, and it
# disarms an armed auto-merge on every PR it holds. Read at most once every PROMOTION_OWNER_SECS while
# held (it costs a gh call), unless epic_pr read it this loop, and read again next loop when GitHub
# refused the disarm. Its own read is live whatever MIRROR_MODE says: it decides a write (the disarm),
# and an auto-merge armed since the mirror's copy would stand until the next read, a whole
# PROMOTION_OWNER_SECS later, and could land the half-finished epic. The read epic_pr passes in, for
# an epic held for its children's carried holds, is made every loop, live for the same reason; where that
# read failed, the mirror's copy it passes instead is marked `mirrored`, and disarm reads live first. It runs
# inside epic_pr's $( ), so it logs to stderr.
epic_armed(){ # epic_armed <n> <why> [<the PR as gh pr view read it>]
  local stamp="$SD/epic-armed-$1-at" now v="${3:-}" g
  if [ -z "$v" ]; then
    now=$(date +%s)
    [ "$now" -ge $(( $(cat "$stamp" 2>/dev/null || echo 0) + PROMOTION_OWNER_SECS )) ] || return 0
    echo "$now" > "$stamp"
    v=$(gh pr view "$1" --repo "$REPO" --json state,headRefOid,autoMergeRequest 2>/dev/null </dev/null) || return 0
  fi
  g=$(printf '%s' "$v" | jq -c 'select(.state == "OPEN" and .autoMergeRequest != null) | { autoMerge: true, sha: .headRefOid, live: (.mirrored != true) }' 2>/dev/null)
  [ -n "$g" ] || return 0
  if disarm "$1" "$g" </dev/null >&2; then log "#$1 auto-merge disarmed: $2" >&2; else rm -f "$stamp"; fi
}

# The batch's open promotion or epic PR gets one owner record and next step on the queue's promotion,
# and a feature batch's promotion PR, which this driver owns, has its steps taken: its base synced once
# it lags past half of §3b "Promotion lag cap (hours)", and it is taken out of draft once green with the
# base gate passed at its head, and merged under §3b "Promotion merge" (promotion-owner.mjs, under §3b
# "Promotion owner"). While its children
# are not all merged into the base (batch-state.mjs promotionReadiness), an auto-merge armed on it is turned
# off: under "Promotion owner" shadow or on, promotion-owner.mjs hands it back as a `disarm` line, which
# this driver's disarm takes (logged and recorded as every disarm is); the sync and undraft wait for on.
# Looked at once every PROMOTION_OWNER_SECS at most, since it reads the PR and fetches.
PROMOTION_OWNER_SECS="${MERGE_DRIVER_PROMOTION_SECS:-300}"
promotion_owner(){
  local stamp="$SD/promotion-owner-at" now line n sha why
  now=$(date +%s)
  [ "$now" -ge $(( $(cat "$stamp" 2>/dev/null || echo 0) + PROMOTION_OWNER_SECS )) ] || return 0
  echo "$now" > "$stamp"
  while IFS= read -r line; do
    case "$line" in
      '') ;;
      "disarm$TAB"*)
        IFS="$TAB" read -r _ n sha why <<EOF_DISARM
$line
EOF_DISARM
        # One GitHub refused is logged by disarm, and tried again at the next look.
        # promotion-owner.mjs read it live (always, while a feature's children are not all in), so no
        # second read comes before the disarm.
        disarm "$n" "$(jq -cn --arg s "$sha" '{ autoMerge: true, sha: $s, live: true }')" </dev/null && log "#$n auto-merge disarmed: $why" ;;
      *) log "$line" ;;
    esac
  done <<EOF_OWNER
$(DESK_QUEUE="$DESK_QUEUE" DESK_STATE="$DESK_STATE" DESK_GH_REPO="$REPO" DESK_REPO_ROOT="$DESK_REPO_ROOT" node "$DESK_RUN_BIN/promotion-owner.mjs" drive 2>&1)
EOF_OWNER
}

# A feature batch's promotion PR whose owner record, under §3b Promotion owner on, says the driver merges
# it (§3b Promotion merge, promotion-owner.mjs) -> `<n>\t<key>\tpromotion` to try, on the merge path
# every merge takes. try_pr reads the grant again (promotion_covered) before it merges.
promotion_pr(){
  jq -r 'select(.feature == true and .promotion.pr != null and (.promotion.merged_at // null) == null
    and .promotion.owner.pr == .promotion.pr and .promotion.owner.mode == "on" and (.promotion.owner.merge // null) != null)
    | "\(.promotion.pr)\t\(.epic // "promotion")\tpromotion"' "$DESK_QUEUE" 2>/dev/null || true
}

# promotion_covered <n> <sha> <target> <kind> -> 0 when the batch's promotion or epic PR may merge at
# <sha> into <target> now (promotion-owner.mjs covers: §3b Promotion merge and its approval, read afresh).
promotion_covered(){
  local why
  why=$(DESK_QUEUE="$DESK_QUEUE" node "$DESK_RUN_BIN/promotion-owner.mjs" covers "$4" "$1" "$2" "$3" 2>&1) && { PROMO_GRANT="$why"; return 0; }
  log "#$1 $4 PR at ${2:0:9}, HELD: ${why:-its grant could not be read}"
  return 1
}

# The desk PRs no ticket owns that the pass recorded on the queue (pass/ticketless-prs.mjs), read against
# the open PRs into the base: each one out of draft, fenced or not (DS-1460), -> `<n>\t-\tticketless` to
# try. One no longer open into the base is the next pass's to drop. It runs
# in a $( ): what it logs goes to stderr, as epic_pr's does.
ticketless_prs(){
  local rec raw
  rec=$(jq -r '(.ticketless_prs // [])[] | select(.pr != null) | .pr' "$DESK_QUEUE" 2>/dev/null) || return 0
  [ -n "$rec" ] || return 0
  if [ -n "${MERGE_DRIVER_OPEN_PRS:-}" ]; then raw=$(cat "$MERGE_DRIVER_OPEN_PRS" 2>/dev/null) || return 0
  else
    raw=$(open_prs "$REPO" "$BASE_BRANCH" "$AUTHOR" "$PR_LIST_LIMIT" number,isDraft,baseRefName,author) || return 0
  fi
  try_unowned "$rec" "$raw" "no ticket owns"
}

# The person's approval of desk's own housekeeping PRs (housekeeping.mjs), kept for the repo beside the exits
# folder. housekeeping <n> <sha> <target> sets HK to its words where it covers #n at <sha> into <target>, or
# carries there over clean updates from <target>, and HK_MOVED to why where #n was approved at another head or
# target, or the approvals could not be read; both are empty for a PR never approved.
HK_FILE="$(dirname "$DESK_EXITS_DIR")/housekeeping.json"; HK=""; HK_MOVED=""
housekeeping(){
  local out rc=0
  HK=""; HK_MOVED=""
  [ -f "$HK_FILE" ] || return 0
  out=$(node "$DESK_RUN_BIN/housekeeping.mjs" covers "$1" "$2" "$3" 2>&1 </dev/null) || rc=$?
  case "$rc" in 0) HK="$out" ;; 1) ;; *) HK_MOVED="${out:-the approvals of housekeeping PRs could not be read}" ;; esac
}
# housekeeping_ready <n> -> 0 where draft #n was approved: it is taken out of draft at the head approved, and
# stays a draft, logged with why, at another head or while a check is red there. 1 where it was not approved.
housekeeping_ready(){
  local g red out
  [ -f "$HK_FILE" ] && jq -e --arg n "$1" '.approved[$n] != null' "$HK_FILE" >/dev/null 2>&1 || return 1
  g=$(gate_kept "$1") || { log "#$1 draft, approved as desk's own housekeeping, could not be evaluated — looked at again next loop"; return 0; }
  housekeeping "$1" "$(printf '%s' "$g" | jq -r '.sha // empty')" "$(printf '%s' "$g" | jq -r '.base // empty')"
  red=$(printf '%s' "$g" | jq -r '[.gate.failing[]? | "\"\(.name)\" \(.conclusion)"] | join(", ")')
  if [ -z "$HK" ]; then log "#$1 draft, HELD: ${HK_MOVED:-it is not approved} — needs-you asks for it again"
  elif [ -n "$red" ]; then log "#$1 draft, $HK, HELD red on $red — left in draft until it is green there"
  elif out=$(gh pr ready "$1" --repo "$REPO" 2>&1); then mirror_note "$1"; touch "$SD/wake"; log "#$1 out of draft: desk's own housekeeping, $HK by the person — tried on the next loop"
  else log "#$1 draft, $HK, but GitHub refused to take it out of draft: $(printf '%s' "$out" | tail -1) — tried again next loop"; fi
}

# try_unowned <PR numbers, one a line> <open PRs json> <what, for a draft>: each PR still open into the
# base and out of draft, with desk's fence or without it, -> `<n>\t-\tticketless` to try. A draft that is one
# of desk's own housekeeping PRs the person approved is taken out of draft (housekeeping_ready) for the next loop.
try_unowned(){
  local n st
  while IFS="$TAB" read -r n; do
    [ -n "$n" ] || continue
    st=$(printf '%s' "$2" | jq -r --argjson n "$n" --arg b "$BASE_BRANCH" \
      'first(.[] | select(.number == $n and .baseRefName == $b) | .isDraft | tostring) // ""' 2>/dev/null)
    [ -n "$st" ] || continue
    # One with no desk fence is adopted all the same (DS-1460): the gate below merges it only green and
    # clean-reviewed at its head, under §3's own grant, as it does a fenced one.
    if [ "$st" = true ]; then housekeeping_ready "$n" >&2 || log "#$n draft (still reviewing), a desk PR $3" >&2
    else printf '%s\t-\tticketless\n' "$n"; fi
  done <<EOF_UNOWNED
$1
EOF_UNOWNED
}

# The light loop's PRs (--base): the author's open PRs into the base, read with their bodies, as no queue
# records them, judged as the pass's ticketless step judges them (pass/ticketless-prs.mjs): one any
# ticket in the repo's batches owns, or from a batch's base or §0 Default branch, is never the light
# loop's. Runs in a $( ) too.
base_prs(){
  local raw rec
  # Every author's PRs into the base, filtered to the author here: --author is a GitHub search (open_prs).
  raw=$(open_prs "$REPO" "$BASE_BRANCH" "$AUTHOR" "$PR_LIST_LIMIT" number,title,headRefName,baseRefName,isDraft,body,createdAt,author states) || { log "could not list the PRs into $BASE_BRANCH" >&2; echo 1 > "$SD/light-unread"; return 0; }
  printf '%s' "$raw" > "$SD/open-prs.json" || { echo 1 > "$SD/light-unread"; return 0; }
  # With each PR's head and checks, so an unchanged one reuses its verdict (pr_state).
  printf '%s' "$raw" > "$LIST_RAW" 2>/dev/null || true
  rec=$(node --input-type=module - "$DESK_RUN_BIN" "$SD/open-prs.json" "$AUTHOR" "$BASE_BRANCH" "$DESK_DEFAULT_BRANCH" \
      "${MERGE_DRIVER_STANDING_LOOP:-}" "$DESK_QUEUE" <<'NODE'
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [bin, file, handle, base, home, standingLoop, standingQueue] = process.argv.slice(2);
const at = (f) => import(pathToFileURL(join(bin, f)).href);
const { ticketlessPrs, repoOwners } = await at('pass/ticketless-prs.mjs');
const { listBatches } = await at('batches.mjs');
const { readQueue } = await at('batch-state.mjs');
const { tickets, heads, unread } = repoOwners(listBatches().filter((b) => existsSync(b.queue)), readQueue, { tickets: [], heads: [home] });
// A queue that cannot be read hides which PRs its tickets own, so nothing here is judged unowned.
if (unread.length) { console.error(`the queue ${unread.join(', ')} cannot be read, so which PRs its tickets own is unknown`); process.exit(3); }
const prs = JSON.parse(readFileSync(file, 'utf8') || '[]');
// An empty standing batch on this base runs its own loop this sweep too (merge-driver-repo.sh), which tries
// the PRs its queue records as unowned: those are left to it, so no PR is tried twice in one sweep.
let theirs = new Set();
if (standingLoop) {
  const q = readQueue(standingQueue);
  if ((typeof q.base === 'string' && q.base.trim() ? q.base.trim() : home) === base) {
    theirs = new Set((q.ticketless_prs ?? []).filter((p) => p?.pr != null).map((p) => String(p.pr)));
  }
}
for (const p of ticketlessPrs({ prs, tickets, heads, handle, base })) if (!theirs.has(String(p.pr))) console.log(String(p.pr));
NODE
) || { log "could not judge the PRs into $BASE_BRANCH" >&2; echo 1 > "$SD/light-unread"; return 0; }
  try_unowned "$rec" "$raw" "into $BASE_BRANCH, which no live batch owns"
}

# prod_gate <n> <sha> -> 0 when the desk PR no ticket owns is held from §0 Default branch because merging
# deploys production: §4 Main deploys production, read afresh, is anything but `no`. The person's one item
# is the PR's own ticketless item in needs-you, which says so from the same row and goes with the PR.
prod_row(){ node "$DESK_ENV_CLI" get main-deploys-prod 2>/dev/null | tr 'A-Z' 'a-z' | awk '{print $1}'; }
prod_gate(){
  local row
  row=$(prod_row)
  [ "$row" = no ] && return 1
  log "#$1 green and clean-reviewed at ${2:0:9}, HELD: merging it into $BASE_BRANCH deploys production (§4 Main deploys production is ${row:-unset}) — needs-you lists it for a person to merge"
  return 0
}

# §4 Dependabot merge, read afresh: `patch` or `minor`, anything else (unset included) `none`.
dependabot_row(){
  local row
  row=$(node "$DESK_ENV_CLI" get dependabot-merge 2>/dev/null | tr 'A-Z' 'a-z' | awk '{print $1}')
  case "$row" in patch|minor) printf '%s' "$row" ;; *) printf none ;; esac
}

# §3b "Unblock: untended Dependabot PRs" under "Auto-unblock", read afresh: off, shadow or on. At `on` a
# patch or minor bump open for over 7 days is tried whatever §4 Dependabot merge says.
UNTENDED_NAME='§3b "Unblock: untended Dependabot PRs"'
dependabot_untended(){
  local mode
  mode=$(node "$DEPENDABOT" untended 2>/dev/null)
  case "$mode" in shadow|on) printf '%s' "$mode" ;; *) printf off ;; esac
}

# The open Dependabot PRs into the base that §4 Dependabot merge or the untended rule admits, out of draft ->
# `<n>\t-\tdependabot` to try. Only the standing batch's loop lists them, so a sweep tries each once. One
# neither admits is logged only. The ask of a PR no longer open, or no longer admitted, is dropped. It runs in a $( ):
# what it logs goes to stderr.
dependabot_prs(){
  local row late raw lines n level ok draft
  [ -z "${DESK_BATCH:-}" ] || return 0
  row=$(dependabot_row); late=$(dependabot_untended)
  # At none, with the rule not on, no Dependabot PR is tried, so no ask the driver raised still stands.
  if [ "$row" = none ] && [ "$late" != on ]; then dependabot_drop_asks "  "; [ "$late" = shadow ] || return 0; fi
  # Every author's PRs into the base, filtered to Dependabot's here: --author is a GitHub search
  # (open_prs). gh names a GitHub App's PR author app/<its slug>.
  raw=$(open_prs "$REPO" "$BASE_BRANCH" app/dependabot "$PR_LIST_LIMIT" number,title,isDraft,baseRefName,author,createdAt states) || return 0
  # With each PR's state, so an unchanged one reuses its verdict (pr_state).
  printf '%s' "$raw" > "$LIST_DEPENDABOT" 2>/dev/null || true
  lines=$(printf '%s' "$raw" | node "$DEPENDABOT" list "$row" "$late" 2>/dev/null) || return 0
  dependabot_drop_asks " $(printf '%s\n' "$lines" | awk -F'\t' '$3 == "yes" { print $1 }' | paste -sd' ' -) "
  while IFS="$TAB" read -r n level ok draft; do
    [ -n "$n" ] || continue
    if [ "$ok" != yes ]; then
      if [ "$level" = major ]; then log "#$n a Dependabot major bump, or a title with no single plain \"from X to Y\": desk never merges it" >&2
      elif [ "$ok" = shadow ]; then log "#$n a Dependabot $level bump open for over 7 days: $UNTENDED_NAME is at shadow, so desk would try it and does not" >&2
      else log "#$n a Dependabot $level bump: §4 Dependabot merge is $row, so desk does not merge it" >&2; fi
    elif [ "$draft" = true ]; then rm -f "$SD/unreviewed-$n"; log "#$n draft, a Dependabot $level bump" >&2
    else printf '%s\t-\tdependabot\n' "$n"; fi
  done <<EOF_DEPENDABOT
$lines
EOF_DEPENDABOT
}

# dependabot_drop_asks " <tried n> ... " -> drops the ask of every PR not in the list, and its file, its
# wait for a review (dependabot_unreviewed), and the held-green record (held_green) of every PR not in it,
# so a merged or closed one is never pushed.
dependabot_drop_asks(){
  local f n
  for f in "$SD"/unreviewed-*; do
    case "$1" in *" ${f##*-} "*) ;; *) rm -f "$f" ;; esac
  done
  for f in "$SD"/dependabot-ask-*; do
    [ -f "$f" ] || continue
    n="${f##*-}"
    case "$1" in *" $n "*) continue ;; esac
    node "$DEPENDABOT" drop "$DESK_STATE" "$(cut -f1 "$f")" >/dev/null 2>&1 && rm -f "$f"
  done
  for n in $(jq -r '(.dependabot_hold_green // {}) | to_entries[] | select(.value != null) | .key' "$DESK_QUEUE" 2>/dev/null); do
    case "$1" in *" $n "*) continue ;; esac
    node "$Q" set-batch "dependabot_hold_green.$n=null" >/dev/null 2>&1 || true
  done
}

# dependabot_unreviewed <n>: `unreviewed-<n>` holds the head of a Dependabot PR whose last try found it
# green and held for want of a clean review there (UNREVIEWED), with ` by-hand` after it where no review
# can be read, so a person merges it; it is gone after any other try. The check-in's list asks the person
# from it (ask-groups.mjs dependabotBumps). One they chose leave on at this title is theirs already.
UNREVIEWED=""
dependabot_unreviewed(){
  local was="" seen=""
  [ ! -f "$SD/dependabot-ask-$1" ] || IFS="$TAB" read -r _ was seen < "$SD/dependabot-ask-$1" || true
  if [ "$seen" = leave ] && [ "$was" = "$(jq -r --argjson n "$1" '.[] | select(.number == $n) | .title' "$LIST_DEPENDABOT" 2>/dev/null)" ]; then UNREVIEWED=""; fi
  if [ -n "$UNREVIEWED" ]; then printf '%s\n' "$UNREVIEWED" > "$SD/unreviewed-$1"; else rm -f "$SD/unreviewed-$1"; fi
}

# dependabot_tap <n> <sha> <title> <level> -> 0 once the person chose merge on the PR's one ask. Raises the
# ask the first time; logs why it holds otherwise. Called only where merging deploys production.
# `dependabot-ask-<n>` holds `<ask id>\t<title it named>\t<merge | leave, once seen>`: an answer covers
# that update only, so a PR Dependabot has moved to another version drops its ask and asks again. The
# choice is kept there because asks.json keeps only its last answers, so an old one ages out of it.
dependabot_tap(){
  local n="$1" f="$SD/dependabot-ask-$1" id="" was="" seen="" out st prod
  [ -f "$f" ] && IFS="$TAB" read -r id was seen < "$f"
  if [ -n "$id" ] && [ "$was" != "$3" ]; then
    node "$DEPENDABOT" drop "$DESK_STATE" "$id" >/dev/null 2>&1
    log "#$n retitled since ask:$id named \"$was\" — that answer does not cover this update, asking again"
    id=""; seen=""
  fi
  prod=$(prod_row)
  out=$(node "$DEPENDABOT" tap "$DESK_STATE" "$n" "$3" "$4" "$BASE_BRANCH" "${prod:-unset}" ${id:+"$id"} 2>&1) \
    || { log "#$n could not raise or read its needs-you ask ($(printf '%s' "$out" | tail -1)) — not merging it this loop"; return 1; }
  id="${out%%"$TAB"*}"; st="${out#*"$TAB"}"
  case "$st" in merge|leave) seen="$st" ;; closed) [ -n "$seen" ] && st="$seen" ;; esac
  printf '%s\t%s\t%s\n' "$id" "$3" "$seen" > "$f"
  case "$st" in
    merge) log "#$n the person chose merge on ask:$id"; return 0 ;;
    leave) log "#$n green and clean-reviewed at ${2:0:9}, HELD: the person chose leave on ask:$id — a person merges or closes it" ;;
    closed) log "#$n green and clean-reviewed at ${2:0:9}, HELD: ask:$id was closed with no choice — a person merges or closes it" ;;
    *) log "#$n green and clean-reviewed at ${2:0:9}, HELD: merging it into $BASE_BRANCH deploys production (§4 Main deploys production is ${prod:-unset}) — waiting on the person's merge or leave on ask:$id" ;;
  esac
  return 1
}

# A repair nothing recorded, a person's push above all, is seen here: a head that moved on a PR the
# driver last read DIRTY, and now reads free of it. `repaired-<n>` holds when it was seen and the
# conflicted head. A PR GitHub has not worked out yet (UNKNOWN) keeps its mark for the next loop.
note_repairs(){
  local raw n sha ms was
  if [ -n "${MERGE_DRIVER_OPEN_PRS:-}" ]; then
    raw=$(jq -c --arg b "$BASE_BRANCH" '[.[] | select(.baseRefName == $b)]' "$MERGE_DRIVER_OPEN_PRS" 2>/dev/null) || return 0
  else
    raw=$(open_prs "$REPO" "$BASE_BRANCH" "$AUTHOR" "$PR_LIST_LIMIT" number,baseRefName,author,headRefOid,mergeStateStatus) || return 0
  fi
  while IFS="$TAB" read -r n sha ms; do
    [ -n "$n" ] || continue
    case "$ms" in
      DIRTY) printf '%s\n' "$sha" > "$SD/dirty-$n" ;;
      UNKNOWN|null|"") ;;
      *)
        [ -f "$SD/dirty-$n" ] || continue
        was=$(cat "$SD/dirty-$n"); rm -f "$SD/dirty-$n"
        [ "$was" = "$sha" ] || printf '%s\t%s\n' "$(date +%s)" "$was" > "$SD/repaired-$n"
        ;;
    esac
  done <<EOF_NOTE
$(printf '%s' "$raw" | jq -r '.[] | "\(.number)\t\(.headRefOid)\t\(.mergeStateStatus)"' 2>/dev/null)
EOF_NOTE
}

# Open PRs with a finished conflict repair, as lines `<n>\t<key>\t<repair epoch>\t<repaired head>\t<parked>`,
# set each loop: the later of the last finished try, ignoring one still running, and a repair note_repairs
# saw. Only a PR whose head moved past the repaired one was repaired. A queue unread lists none.
REPAIR_HOLD_SECS=3600
REPAIRS=""
repaired_prs(){ # repaired_prs <open PR numbers, space-separated>
  node - "$DESK_QUEUE" "$1" "$SD" <<'NODE'
const fs = require('fs');
const [qf, open, sd] = process.argv.slice(2);
const isOpen = new Set(open.split(' ').filter(Boolean));
let q = {};
try { q = JSON.parse(fs.readFileSync(qf, 'utf8')).tickets || {}; } catch { process.exit(0); }
for (const [k, t] of Object.entries(q)) {
  const pr = t.result?.pr;
  if (pr == null || t.merged_at || !isOpen.has(String(pr))) continue;
  const last = (t.fix_tries ?? []).filter((x) => x.kind === 'conflict' && !x.extra && x.finished).at(-1);
  const at = last ? Math.floor(Date.parse(last.finished) / 1000) : NaN;
  let seen = null;
  try {
    const [when, head] = fs.readFileSync(`${sd}/repaired-${pr}`, 'utf8').trim().split('\t');
    if (Number(when) && head) seen = { at: Number(when), head };
  } catch { /* no repair seen */ }
  if (Number.isNaN(at) && !seen) continue;
  const repair = seen && !(at >= seen.at) ? seen : { at, head: last.head };
  // A stuck record of the head that was in conflict is the conflict this repair settled, until the pass clears it.
  const stuck = t.stuck && !(seen && t.stuck.head === seen.head);
  console.log([pr, k, repair.at, repair.head, t.state === 'parked' || t.state === 'failed' || stuck ? 'parked' : '-'].join('\t'));
}
NODE
}

# repair_held <n> <gate json> -> 0 when the merge waits for a repaired PR changing a file <n> changes.
# A repaired PR waits for none, and an unread file list holds nothing.
repair_held(){
  local n="$1" g="$2" mine r rkey fin rhead parked rg ours theirs why
  [ -n "$REPAIRS" ] || return 1
  printf '%s\n' "$REPAIRS" | awk -F'\t' -v n="$n" '$1 == n { f = 1 } END { exit !f }' && return 1
  mine=$(printf '%s' "$g" | jq -c '.files // empty'); [ -n "$mine" ] || return 1
  while IFS="$TAB" read -r r rkey fin rhead parked; do
    [ -n "$r" ] || continue
    # Read only for its head, files and state, never to merge it: an unchanged one reuses its kept verdict.
    rg=$(gate_kept "$r") || continue
    [ "$(printf '%s' "$rg" | jq -r .sha)" != "$rhead" ] || continue
    theirs=$(printf '%s' "$rg" | jq -c '.files // []')
    ours=$(jq -rn --argjson a "$mine" --argjson b "$theirs" '[$a[] | select(. as $f | $b | index($f))] | .[:3] | join(", ")')
    [ -n "$ours" ] || continue
    why=""
    if [ $(( $(date +%s) - fin )) -gt "$REPAIR_HOLD_SECS" ]; then why="60 minutes since its repair"
    elif [ "$parked" = parked ]; then why="it is parked or stuck"
    elif [ "$(printf '%s' "$rg" | jq -r .gate.state)" = fail ]; then why="it is red"
    fi
    if [ -n "$why" ]; then log "#$n hold behind repaired #$r ($rkey) ended: $why — merging in its usual order"; continue; fi
    disarm "$n" "$g"
    log "#$n HELD: it changes $ours, as repaired #$r ($rkey) does, and that repair merges first — until it merges, goes red or parks, or 60 minutes after the repair"
    return 0
  done <<EOF_REPAIRS
$REPAIRS
EOF_REPAIRS
  return 1
}

# tree_checked <n> <sha> <key> <base> -> 0 when #n merged into <base>'s head passes §4 Merged-tree check,
# or none is set. A ticket's failure is recorded on it as tree_check, which the pass sends to a fix worker
# as it does a conflict; a later pass of the check clears it. The epic PR's is noted on the queue's
# promotion, which the pass reports to the person: a base behind <base> is synced and checked by the
# pass first, but one already holding <base>'s head fails on its own tree, which no sync rechecks.
# A check that could not run holds the merge.
tree_checked(){
  local r res line
  r=$(node --input-type=module - "$DESK_RUN_BIN/base-sync.mjs" "$DESK_REPO_ROOT" "$SD" "$4" "$1" "$2" <<'NODE'
import { pathToFileURL } from 'node:url';
const [mod, repo, cache, base, pr, head] = process.argv.slice(2);
const { prTreeCheck } = await import(pathToFileURL(mod).href);
console.log(JSON.stringify(prTreeCheck({ repo, cache, dir: `${cache}/tree-${pr}-checkout`, base, pr, head })));
NODE
) || r='{"result":"error","why":"the check could not be started"}'
  res=$(printf '%s' "$r" | jq -r '.result // "error"' 2>/dev/null)
  case "$res" in
    none) log "#$1 no §4 Merged-tree check is configured — merging without one"; return 0 ;;
    pass)
      log "#$1 merged into $4 at $(printf '%s' "$r" | jq -r '.base_sha[:9]'), it passes §4 Merged-tree check"
      if [ -n "$EPIC_KEY" ]; then blocked_clear "$3" "merged-tree check:"
      elif [ -n "$3" ] && [ "$(jq -r --arg k "$3" '.tickets[$k].tree_check // empty | .head' "$DESK_QUEUE" 2>/dev/null)" ]; then node "$Q" set "$3" tree_check=null >/dev/null 2>&1; fi
      return 0 ;;
    fail)
      line="merged into $4 at $(printf '%s' "$r" | jq -r '.base_sha[:9]'), it fails the merged-tree check \`$(printf '%s' "$r" | jq -r .check.command)\`: $(printf '%s' "$r" | jq -r '.check.output | split("\n") | last')"
      if [ -n "$EPIC_KEY" ]; then
        log "#$1 HELD: $line — not merging; noted on the batch's promotion"
        queue_note "$3" "merged-tree check: $line"
        return 1
      fi
      if [ -z "$3" ]; then log "#$1 HELD: $line — not merging; no ticket owns it, so a person fixes it"; return 1; fi
      log "#$1 HELD: $line — not merging; the pass sends it to a fix worker"
      node "$Q" set "$3" "tree_check=$(printf '%s' "$r" | jq -c --arg head "$2" --arg base "$4" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
        '{ head: $head, base: $base, base_sha, command: .check.command, output: .check.output, at: $at }')" >/dev/null 2>&1 \
        || log "#$1 its failed merged-tree check could not be recorded on $3"
      return 1 ;;
    *) log "#$1 §4 Merged-tree check could not run: $(printf '%s' "$r" | jq -r '.why // "no result"' 2>/dev/null) — not merging it this loop"; return 1 ;;
  esac
}

# checks_current <n> <sha> <key> -> 0 when no §4 Stale-check path changed on the base since #n branched
# from it (or none is set), so its checks ran against them. Otherwise the branch is updated once per head
# where §3 pr-update-branch is yes, and its new head merges once green; else the person updates it. A
# base that could not be read holds the merge. The epic PR's base is synced by the pass, so it is not asked.
checks_current(){
  [ -n "$EPIC_KEY" ] && return 0
  local r res files mb
  r=$(node --input-type=module - "$DESK_RUN_BIN/base-sync.mjs" "$DESK_REPO_ROOT" "$BASE_BRANCH" "$1" "$2" <<'NODE'
import { pathToFileURL } from 'node:url';
const [mod, repo, base, pr, head] = process.argv.slice(2);
const { prStalePaths } = await import(pathToFileURL(mod).href);
console.log(JSON.stringify(prStalePaths({ repo, base, pr, head })));
NODE
) || r='{"result":"error","why":"the read could not be started"}'
  res=$(printf '%s' "$r" | jq -r '.result // "error"' 2>/dev/null)
  case "$res" in
    none|current) recheck_current "$1" "$2" "$3"; return ;;
    stale) ;;
    *) log "#$1 could not tell whether §4 Stale-check paths changed on $BASE_BRANCH: $(printf '%s' "$r" | jq -r '.why // "no result"' 2>/dev/null) — not merging it this loop"; return 1 ;;
  esac
  files=$(printf '%s' "$r" | jq -r '.files | if length > 3 then (.[:3] | join(", ")) + " and \(length - 3) more" else join(", ") end')
  mb=$(printf '%s' "$r" | jq -r '.merge_base[:9]')
  # The green mark stays: it is keyed by head, so the updated head confirms afresh on its own.
  behind "$1" "$2" "$3" "stale checks" "green at ${2:0:9}, but its checks are stale ($BASE_BRANCH changed $files since it branched at $mb)" \
    "stale checks: $BASE_BRANCH changed $files since #$1 branched at $mb; §3 pr-update-branch is $UPDATE_PERM, so a person updates its branch" \
    && blocked_clear "$3" "stale checks:"
  return 1
}

# BASE_UPTODATE: yes where $BASE_BRANCH's protection (a ruleset's strict_required_status_checks_policy, or
# classic protection's strict) requires an up-to-date branch, no where it does not, unknown where it
# cannot be read (drift-asks.mjs liveUpToDate); empty until recheck_current first needs it in a loop.
BASE_UPTODATE=""

# recheck_current <n> <sha> <key> -> 0 when the base gained nothing since #n's checks ran on their merge
# commit, or §4 Re-check on a newer base exempts what it gained (base-sync.mjs prRecheck), or the row is
# `none`. Otherwise it is updated as a stale PR is, so two PRs green alone are never merged untried
# together: the first to merge makes the next one's checks stale, and it merges once green at the head
# the update gives it. A base that could not be read holds the merge.
# Where the base's protection does not require an up-to-date branch (BASE_UPTODATE no), a base change
# touching none of #n's own files merges it behind, as GitHub allows, rather than sending it round sync
# tries a base moving faster than its CI never lets it finish; one its files overlap gets one
# more, whatever the scope command says. Required, or unreadable, it is updated as before. The protection is read only once the base is
# found to have moved, and once per loop.
recheck_current(){
  local r res files since up
  r=$(node --input-type=module - "$DESK_RUN_BIN/base-sync.mjs" "$DESK_RUN_BIN/drift-asks.mjs" "$DESK_REPO_ROOT" "$BASE_BRANCH" "$1" "$2" "$SD" "$REPO" "$BASE_UPTODATE" <<'NODE'
import { pathToFileURL } from 'node:url';
const [mod, drift, repo, base, pr, head, cache, ghRepo, known] = process.argv.slice(2);
const { prRecheck, RECHECK_SLACK_SECS } = await import(pathToFileURL(mod).href);
const slack = Number(process.env.MERGE_DRIVER_RECHECK_SLACK_SECS || RECHECK_SLACK_SECS);
let up = known || null;
const { liveUpToDate } = up ? {} : await import(pathToFileURL(drift).href);
const behind = () => {
  if (!up) { const v = liveUpToDate(ghRepo, undefined, base); up = v === true ? 'yes' : v === false ? 'no' : 'unknown'; }
  return up === 'no';
};
const r = prRecheck({ repo, cache, dir: `${cache}/recheck-${pr}-checkout`, base, pr, head, slack, behind });
console.log(JSON.stringify({ ...r, ...(up ? { up_to_date: up } : {}) }));
NODE
) || r='{"result":"error","why":"the read could not be started"}'
  up=$(printf '%s' "$r" | jq -r '.up_to_date // empty' 2>/dev/null); [ -n "$up" ] && BASE_UPTODATE="$up"
  res=$(printf '%s' "$r" | jq -r '.result // "error"' 2>/dev/null)
  files=$(printf '%s' "$r" | jq -r '(.files // []) | if length > 3 then (.[:3] | join(", ")) + " and \(length - 3) more" else join(", ") end' 2>/dev/null)
  since=$(printf '%s' "$r" | jq -r '(.since // "")[:9]' 2>/dev/null)
  case "$res" in
    none|current) blocked_clear "$3" "stale checks:"; return 0 ;;
    exempt)
      log "#$1 $BASE_BRANCH changed $files since its checks ran at $since, which no suite of its reads (§4 Re-check on a newer base) — no re-check"
      blocked_clear "$3" "stale checks:"; return 0 ;;
    behind)
      log "#$1 green at ${2:0:9}; $BASE_BRANCH changed $files since its checks ran at $since, none of them a file it changes, and $BASE_BRANCH need not be up to date to merge — merging it behind, no sync try"
      blocked_clear "$3" "stale checks:"; return 0 ;;
    stale) ;;
    *) log "#$1 could not tell whether $BASE_BRANCH moved since its checks ran: $(printf '%s' "$r" | jq -r '.why // "no result"' 2>/dev/null) — not merging it this loop"; return 1 ;;
  esac
  local why; why=$(printf '%s' "$r" | jq -r '(if (.overlap // []) | length > 0 then "; it changes \(.overlap | if length > 3 then (.[:3] | join(", ")) + " and \(length - 3) more" else join(", ") end) too, so it is not merged behind" else "" end) + (if .scope_why then "; the scope command could not exempt it: \(.scope_why)" else "" end)' 2>/dev/null)
  # Only the next in order is updated, as a BEHIND PR is: each merge would make every other one stale again.
  # One already asked for is followed up whoever has the turn (update_asked).
  local wait=""; [ "$UPDATE_PERM" = yes ] && [ "$NEXT_PR" != "$1" ] && wait=1
  [ -n "$wait" ] && capped_hold "$1" "$2" "green at ${2:0:9}, but $BASE_BRANCH changed $files since its checks ran at $since" && return 1
  if [ -z "$wait" ] || update_asked "$1" "$2"; then
    behind "$1" "$2" "$3" "re-check" "green at ${2:0:9}, but $BASE_BRANCH changed $files since its checks ran at $since$why" \
      "stale checks: $BASE_BRANCH changed $files since #$1's checks ran at $since; §3 pr-update-branch is $UPDATE_PERM, so a person updates its branch" \
      && { blocked_clear "$3" "stale checks:"; return 1; }
  fi
  [ -z "$wait" ] || log "#$1 green at ${2:0:9}, but $BASE_BRANCH changed $files since its checks ran at $since, and it is not next in order (${NOT_NEXT:-#$NEXT_PR is first}) — HELD, not updated this loop"
  return 1
}

# A ready PR GitHub has no mergeability answer for (UNKNOWN) is aged from the loop that first saw it at
# that head (`unknown-<n>`: the head and that time). A merge ref can wedge: no answer for hours, and no
# run started for the head. Past UNKNOWN_LIMIT_SECS its branch is updated from its base once where §3
# pr-update-branch is yes (`unknown-repair-<n>`: when the spell began, and `updated` or `refused`), and
# past the limit again at the new head the queue asks the person for a new commit, which gives it a
# fresh merge ref. Any answer starts it again and clears the note; so does another head with no repair.
UNKNOWN_LIMIT_SECS="${MERGE_DRIVER_UNKNOWN_SECS:-${DESK_UNKNOWN_SECS:-1800}}"
unknown_age(){ # unknown_age <n> <sha> <key> <merge state>
  local f="$SD/unknown-$1" r="$SD/unknown-repair-$1" was="" at="" first="" tried="" now age total how rc=0
  if [ "$4" != UNKNOWN ]; then
    if [ -f "$f" ] || [ -f "$r" ]; then rm -f "$f" "$r"; blocked_clear "$3" "merge ref:"; fi
    return 0
  fi
  # A stamp no loop has written yet (or one cleared since) is no age: read only one that is there, since the
  # shell reports a missing file for `< "$f"` before any 2>/dev/null on the command takes effect.
  if [ -f "$f" ]; then read -r was at < "$f" || true; fi
  if [ -f "$r" ]; then read -r first tried < "$r" || true; fi
  now=$(date +%s)
  if [ "$was" != "$2" ] || [ -z "$at" ]; then
    printf '%s %s\n' "$2" "$now" > "$f"
    [ -n "$tried" ] || blocked_clear "$3" "merge ref:"
    return 0
  fi
  age=$(( now - at )); total=$(( now - ${first:-$at} ))
  [ "$age" -ge "$UNKNOWN_LIMIT_SECS" ] || return 0
  if [ -z "$tried" ] && [ "$UPDATE_PERM" = yes ]; then
    update_branch "$1" "with no mergeability answer for $(( total / 60 )) minutes" "$2" || rc=$?
    # Waiting on the preview build, or at the day's cap: tried again on a later loop. On the format route
    # (4) no update is made here, and a worker's merge is no repair for a merge ref: refused, so the person's.
    { [ "$rc" = 2 ] || [ "$rc" = 3 ]; } && return 0
    if [ "$rc" = 0 ]; then
      printf '%s updated\n' "$at" > "$r"; printf '%s %s\n' "$2" "$now" > "$f"
      log "#$1 at ${2:0:9} has had no mergeability answer from GitHub for $(( total / 60 )) minutes — its merge ref looks wedged; gh pr update-branch once for a fresh merge ref"
      return 0
    fi
    printf '%s refused\n' "$at" > "$r"; tried=refused
    log "#$1 at ${2:0:9} has had no mergeability answer from GitHub for $(( total / 60 )) minutes, and gh pr update-branch was refused: $(printf '%s' "$UPDATE_OUT" | tail -1)"
  fi
  case "$tried" in
    updated) how="; desk already updated its branch from its base once, and GitHub still has no answer" ;;
    refused) how="; desk's one repair, updating its branch from its base, was refused" ;;
    *) how="; no repair was permitted, as §3 pr-update-branch is $UPDATE_PERM" ;;
  esac
  log "#$1 at ${2:0:9} has had no mergeability answer from GitHub for $(( total / 60 )) minutes — its merge ref looks wedged$how; it waits for a new commit"
  queue_note "$3" "merge ref: GitHub has not worked out whether #$1 conflicts with its base at ${2:0:9} for $(( total / 60 )) minutes, and starts no run for that head$how: push a new commit (an empty one will do) for a fresh merge ref, or open a new PR from its branch"
}

# A §4 Merge hold stops only the merge. A held PR that is red still has its checks rerun as a ready one's
# are (rerun.sh: RERUNS_MAX per check per head, apart, under §3 ci-rerun, never a state check), so one
# an intermittent failure turned red reaches the person green, and a red in its own code spends the
# reruns the pass's fix tries wait on (fix-tries.mjs fixCall) and gets its fix try.
held_rerun(){ # held_rerun <n> <sha> <gate json> <gate state> <key>
  [ "$4" = fail ] || return 0
  log "#$1 red at ${2:0:9} under its merge hold: $(printf '%s' "$3" | jq -r '.gate.reasons[:3] | join("; ")')"
  stale_base "$1" "$2" "$3" "$5" || fixed_red "$1" "$2" "$3" "$5" || rerun "$1" "$2" "$3"
}

# A red PR whose red checks include one red on the base where it branched and green on the base since
# is red on the base it was built on: a rerun replays its old merge commit and fails the same way.
# Where §3 pr-update-branch is yes, its branch is updated from the base instead, decided as the pass's
# fix tries decide it (stale-base.mjs: fix-tries.mjs staleCall), and recorded on its ticket as
# `base_refresh` ({ head, at, ok, checks }), which both read: once per head, an update that went
# through holds the PR at that head while its new head comes, and a refused one goes the usual way,
# reruns included. -> 0 when the PR waits on an update (made now or earlier at this head, or waiting
# on the preview build), so no rerun; 1 to go on.
stale_base(){ # stale_base <n> <sha> <gate json> <key>
  [ "$UPDATE_PERM" = yes ] && [ -n "$4" ] && [ -z "$EPIC_KEY" ] || return 1
  [ "$(printf '%s' "$3" | jq -r '.gate.pending | length')" = 0 ] || return 1
  local said rc=0 list at
  said=$(red_runs "$3" | node "$DESK_RUN_BIN/stale-base.mjs" "$REPO" "$BASE_BRANCH" "$4" "$2" 2>/dev/null) || rc=$?
  if [ "$rc" = 3 ]; then log "#$1 at ${2:0:9}: $said"; return 0; fi
  [ "$rc" = 0 ] && [ -n "$said" ] || return 1
  list=$(printf '%s\n' "$said" | paste -sd ',' - | sed 's/,/, /g')
  update_branch "$1" "red only where $BASE_BRANCH was" "$2" "$4" || rc=$?
  # Waiting on the preview build, or (4, the format route) on the pass's sync try at this head: no rerun.
  { [ "$rc" = 2 ] || [ "$rc" = 4 ]; } && return 0
  # At the day's cap: no update to record, so it is rerun as usual.
  [ "$rc" = 3 ] && return 1
  at=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  node "$Q" set "$4" "base_refresh=$(jq -nc --arg h "$2" --arg at "$at" --argjson ok "$([ "$rc" = 0 ] && echo true || echo false)" --arg n "$said" --arg out "$(printf '%s' "${UPDATE_OUT:-}" | tail -1)" \
    '{head: $h, at: $at, ok: $ok, checks: ($n | split("\n") | map(select(length > 0)))} + (if $ok then {} else {out: $out} end)')" >/dev/null 2>&1 || true
  if [ "$rc" = 0 ]; then
    log "#$1 red at ${2:0:9} on $list, red on $BASE_BRANCH too and green there since -> gh pr update-branch (a run on the green base follows), no rerun"
    return 0
  fi
  log "#$1 red at ${2:0:9} on $list, red only where $BASE_BRANCH was, but update-branch was refused: $(printf '%s' "${UPDATE_OUT:-}" | tail -1) — rerun as usual"
  return 1
}

# A red PR whose every red check failed at a CI step the repo lists as one a rerun cannot change
# (`no-rerun-steps` in the base's .github/desk-ci.yml), or only reports such a job (no-rerun.mjs), is
# never rerun: recorded on its ticket as `no_rerun` ({ head, checks }), which fix-tries.mjs fixCall reads
# to send its fix try with no rerun waited on. Cleared once that no longer holds at the head. An epic or
# promotion PR has no ticket to send, so it is rerun as before. -> 0 when it is not to be rerun; 1 to go on.
fixed_red(){ # fixed_red <n> <sha> <gate json> <key>
  [ -z "$EPIC_KEY" ] || return 1
  [ "$(printf '%s' "$3" | jq -r '.gate.pending | length')" = 0 ] || return 1
  local said="" was="" now
  said=$(red_runs "$3" | node "$DESK_RUN_BIN/no-rerun.mjs" "$REPO" "$BASE_BRANCH" "$2" 2>/dev/null) || said=""
  [ -z "$4" ] || was=$(jq -c --arg k "$4" '.tickets[$k].no_rerun // empty' "$DESK_QUEUE" 2>/dev/null)
  if [ -z "$said" ]; then
    [ -z "$was" ] || node "$Q" set "$4" no_rerun=null >/dev/null 2>&1 || true
    return 1
  fi
  now=$(jq -nc --arg h "$2" --arg s "$said" '{head: $h, checks: ($s | split("\n") | map(split("\t")[0]))}')
  [ -z "$4" ] || [ "$was" = "$now" ] || node "$Q" set "$4" "no_rerun=$now" >/dev/null 2>&1 || true
  log "#$1 red at ${2:0:9} on what a rerun cannot change: $(printf '%s' "$said" | jq -Rrs 'split("\n") | map(select(length > 0) | split("\t") | "\"\(.[0])\" \(.[1])") | join(", ")') — not rerunning; $(if [ -n "$4" ]; then echo "the next pass sends it to a fix worker, or reports it stuck"; else echo "no ticket owns it, so a person fixes it"; fi)"
  return 0
}

# held_wait <n> <sha>: PR <n>, green at <sha> on an earlier loop, is held from merging on this one. try_pr
# marks it as it reads the gate afresh, and takes the mark off only where the PR confirms or goes on to
# merge, so whatever else stops it (a person's step, review feedback, a conflict, BEHIND, a merge hold, red
# or pending checks, a repaired PR first, stale checks, the merged-tree check) leaves it marked, or drops
# its green record and the mark with it, as it must confirm again. Each is looked at again every loop, on
# the verdict kept at that head, which is read afresh before it merges.
# held_waits <n> <sha>: whether it is so marked.
held_wait(){ printf '%s\n' "$2" > "$SD/held-$1"; }
held_waits(){ [ -n "$2" ] && grep -Fxqs -- "$2" "$SD/held-$1"; }
# confirm_due <n> <epoch>: PR <n> is confirming until <epoch>; the loop keeps the soonest, so its pause
# ends when that hold does.
CONFIRM_DUE=""; CONFIRM_PR=""
confirm_due(){ if [ -z "$CONFIRM_DUE" ] || [ "$2" -lt "$CONFIRM_DUE" ]; then CONFIRM_DUE="$2"; CONFIRM_PR="$1"; fi; }
try_pr(){ # try_pr <n> <key> [epic|ticketless|dependabot] -> 0 when it merged
  local n="$1" key="$2" g pst psha reused kept sha ms conf crc state holds met carried="" bare nbare bare_more hold_checks="" fb decision unresolved held settled tid text green_at out waived label grant steps="" firsts="" review_required awaiting counted="" verdict carried_from carried_range want="$BASE_BRANCH" view="" mat="" head="" pbase="" bump="" bump_by="" title="" created="" fresh="" owner="a desk PR no ticket owns"
  # A feature's promotion PR merges the base into §0 Default branch as the epic PR does, under its key.
  EPIC_KEY=""; PROMO_KIND=""; PROMO_GRANT=""
  case "${3:-}" in epic|promotion) EPIC_KEY="$key"; PROMO_KIND="$3" ;; esac
  # A Dependabot PR has no ticket either: it takes the gate of a desk PR no ticket owns, with its bump checked too.
  DEPENDABOT_PR=""; if [ "${3:-}" = dependabot ]; then DEPENDABOT_PR=1; owner="a Dependabot PR"; fi
  TICKETLESS=""; if [ "${3:-}" = ticketless ] || [ -n "$DEPENDABOT_PR" ]; then TICKETLESS=1; key=""; fi
  THREADS_PR=""; UNREVIEWED=""
  # A PR whose checks this loop did not read leaves the light loop's offline record kept, not replaced.
  backed_off "$n" && { OFFLINE_PARTIAL=1; log "#$n backed off after a refused merge — retrying later"; return 1; }
  pst=$(pr_state "$n"); g=""; reused=""
  psha=$(printf '%s' "$pst" | jq -r '.sha // empty' 2>/dev/null)
  # A head confirming (green, waived or a red base's repair) is read afresh, whatever its kept verdict
  # says: the merge it may lead to rests on a read of its own. Not one green and held at that head
  # (held_waits): its verdict stands while nothing changes, up to VERDICT_SECS, and is read afresh before
  # it merges.
  green_at=$(awk -v s="$psha" 's != "" && $1 == s { print $2 }' "$SD/green-$n" 2>/dev/null)
  if { [ -z "$green_at" ] || held_waits "$n" "$psha"; } \
      && kept=$(reused_verdict "$n" "$pst"); then
    g="${kept%%"$TAB"*}"; reused=1
    log "#$n verdict reused at ${psha:0:9}, read at ${kept#*"$TAB"}: its head, checks and merge state are unchanged — no gate reads"
  fi
  if [ -z "$g" ]; then
    g=$(node "$GATE" pr "$n" --repo "$REPO" --merger "$AUTHOR" --files-cache "$SD/pr-files.json" 2>&1) || { OFFLINE_PARTIAL=1; seen "$n" unread; log "#$n could not be evaluated: $(printf '%s' "$g" | tail -1)"; return 1; }
    keep_verdict "$n" "$pst" "$g"
    # Green at this head already, it is marked held from here (held_wait): a return below that holds it
    # leaves the mark, and one on its way to the merge takes it off, so a hold since lifted leaves none.
    if [ -n "$green_at" ]; then held_wait "$n" "$psha"; else rm -f "$SD/held-$n"; fi
  fi
  seen "$n" "${pst:-$(printf '%s' "$g" | jq -c '[.sha, .mergeState, .reviewDecision, .gate.state, .gate.reasons, .unevaluated]' 2>/dev/null)}"
  # GitHub's auto-merge waits only for required checks, so one armed while §4 Merge extra checks names a
  # check would merge past it still queued: it is turned off, and this driver merges the PR once it passes.
  out=$(printf '%s' "$g" | jq -r '.autoMergeHold // empty')
  if [ -n "$out" ] && [ "$(printf '%s' "$g" | jq -r .autoMerge)" = true ]; then
    if disarm "$n" "$g"; then [ -n "$DISARM_SKIPPED" ] || log "#$n auto-merge disarmed: $out"
    else OFFLINE_PARTIAL=1; log "#$n not merged while still armed: $out"; return 1; fi
  fi
  # Files neither gh nor git could give: no merge and no person's hold, and an armed auto-merge is
  # disarmed where its holds apply, or on any base where design files went unchecked, as a hold would have it.
  out=$(printf '%s' "$g" | jq -r '.unevaluated // empty')
  if [ -n "$out" ]; then
    OFFLINE_PARTIAL=1
    [ "$(printf '%s' "$g" | jq -r '.holdsApply or .designUnchecked == true')" = true ] && disarm "$n" "$g"
    log "#$n could not be evaluated: $out"
    return 1
  fi
  sha=$(printf '%s' "$g" | jq -r .sha); ms=$(printf '%s' "$g" | jq -r .mergeState); state=$(printf '%s' "$g" | jq -r .gate.state)
  # A rerun that went green is recorded before any hold below returns: a held PR's merge is a person's.
  [ "$state" != pass ] || record_reruns "$n"
  # Checks queued on an offline self-hosted runner, for the loop's record of those runners (offline_record).
  # The light loop's carry its base, so its next full read replaces them (offline_record).
  printf '%s' "$g" | jq -c --argjson n "$n" --arg b "$BASE_ONLY" '.gate.offline[]? | . + {pr: $n} + (if $b == "" then {} else {base: $b} end)' >> "$SD/offline-seen" 2>/dev/null
  # The epic PR merges the batch base into §0 Default branch.
  [ -n "$EPIC_KEY" ] && want=$(printf '%s' "$g" | jq -r .defaultBranch)
  [ "$(printf '%s' "$g" | jq -r .base)" = "$want" ] || { log "#$n is not based on $want — not the batch's to merge"; return 1; }
  # One of desk's own housekeeping PRs merges at the head the person approved, their approval standing in for a
  # clean review there; moved from it by more than clean updates, it waits to be asked again, whatever else would merge it.
  HK=""; HK_MOVED=""
  if [ -n "$TICKETLESS" ] && [ -z "$DEPENDABOT_PR" ]; then housekeeping "$n" "$sha" "$want"; fi
  if [ -n "$HK_MOVED" ]; then
    disarm "$n" "$g"; rm -f "$SD/green-$n" "$SD/held-$n"
    log "#$n desk's own housekeeping at ${sha:0:9}, HELD: $HK_MOVED — needs-you asks for it again"
    return 1
  fi
  # A diff adding or changing a file under §2 Design canvases directory merges on no base: canvases
  # live on refs/desk/designs. Deleting them passes.
  # A folder §0 Default branch still tracks is legacy and stays editable: it holds nothing.
  out=$(printf '%s' "$g" | jq -r '(.designFiles // []) | join(", ")')
  if [ -n "$out" ]; then
    disarm "$n" "$g"
    out=$(printf '%s' "$g" | jq -r '.designRefusal // ("adds or changes design files under " + .designDir + "/, which live on refs/desk/designs: " + ((.designFiles // []) | join(", ")))')
    log "#$n HELD: $out — not merging"
    queue_note "$key" "design files: $out"
    return 1
  fi
  blocked_clear "$key" "design files:"
  # A red check's note and a behind one end with what they say. UNKNOWN is no answer yet, so it ends neither.
  red_clear "$key" "$g"
  case "$ms" in BEHIND|UNKNOWN) ;; *) blocked_clear "$key" "behind " ;; esac
  out=$(printf '%s' "$g" | jq -r '(.designLegacy // []) | map(. + "/") | join(", ")')
  [ -n "$out" ] && log "#$n changes legacy design folder(s) $(printf '%s' "$g" | jq -r .defaultBranch) still tracks, which do not hold it: $out"
  # Its title at this head gives the bump: Dependabot retitles a PR it moves to a newer version.
  if [ -n "$DEPENDABOT_PR" ]; then
    title=$(printf '%s' "$g" | jq -r '.title // ""'); bump_by="§4 Dependabot merge"
    if ! bump=$(node "$DEPENDABOT" admits "$(dependabot_row)" "$title" 2>/dev/null); then
      created=$(jq -r --argjson n "$n" '.[] | select(.number == $n) | .createdAt // empty' "$LIST_DEPENDABOT" 2>/dev/null)
      node "$DEPENDABOT" admits none "$title" "$(dependabot_untended)" "$created" >/dev/null 2>&1 \
        || { log "#$n a Dependabot ${bump:-major} bump at ${sha:0:9}: §4 Dependabot merge does not admit it — not merging it"; return 1; }
      bump_by="$UNTENDED_NAME, as it was open for over 7 days"
    fi
  fi
  # First, so nothing updates or reruns a branch a worker is on, and an armed auto-merge is disarmed red or green.
  instruction_held "$n" "$key" "$g" && return 1
  unknown_age "$n" "$sha" "$key" "$ms"
  # A red base's repair, its required checks green, is not held by a check the base does not require
  # that sits queued on an offline self-hosted runner (gate.mjs offlineQueued); any other PR still is,
  # under that reason, unless §4 Advisory checks names the check. Before the holds, so a repair held
  # for a person records itself green for their push.
  if [ "$state" = pending ] && [ -n "${fixkey:-}" ] && [ "$(printf '%s' "$g" | jq -r '.gate.repairState // empty')" = pass ]; then
    case " $fixkey " in *" $key "*)
      log "#$n is the red base's repair and its required checks are green at ${sha:0:9}; not held by $(printf '%s' "$g" | jq -r '[.gate.reasons[] | select(test("queued on an offline runner"))] | join("; ")')"
      state=pass ;;
    esac
  fi

  holds=$(printf '%s' "$g" | jq -r '.holds[] | "\(.why) — \(.glob), \(.count) file(s), e.g. \(.files[0] // "?")"')
  met=$(printf '%s' "$g" | jq -r '(.holdsMet // [])[] | "\(.why) — \(.glob)"' | paste -sd ';' -)
  [ -n "$met" ] && log "#$n §4 Merge holds met with no person: $met"
  [ -n "$holds" ] || { blocked_clear "$key" "merge hold:"; held_green "$key" "$n" "$sha" none; }
  # A PR no ticket owns has no ticket to carry a hold to the base's own PR, so its holds apply on any base.
  if [ -n "$holds" ] && [ -z "$TICKETLESS" ] && [ "$(printf '%s' "$g" | jq -r .holdsApply)" = false ]; then
    carried=$(printf '%s' "$holds" | paste -sd ';' -)
    log "#$n touches §4 Merge holds ($carried), but its base $BASE_BRANCH is not $(printf '%s' "$g" | jq -r .defaultBranch), so merging it deploys nothing; once it merges, the hold is the pass's to report on $BASE_BRANCH's own PR"
  elif [ -n "$holds" ]; then
    disarm "$n" "$g"
    # A hold that names no check is the person's step; one that does is run below, before the merge,
    # where §3 merge-hold-routine is yes. Each check once, in the row's order.
    bare=$(printf '%s' "$g" | jq -r '.holds[] | select((.handler // "") == "") | "\(.why) — \(.glob), \(.count) file(s), e.g. \(.files[0] // "?")"')
    hold_checks=$(printf '%s' "$g" | jq -r 'reduce (.holds[] | select((.handler // "") != "")) as $h ([]; if any(.[]; .handler == $h.handler) then . else . + [$h] end)
      | .[] | "\(.handler)\t\(.why) — \(.glob), \(.count) file(s), e.g. \(.files[0] // "?")"')
    if [ -n "$bare" ]; then
      log "#$n HELD by §4 Merge holds — a person merges it, after its step: $(printf '%s' "$holds" | paste -sd ';' -)"
      held_green "$key" "$n" "$sha" "$state" "merge hold: $(printf '%s' "$holds" | head -1)"
      # A check hold's step comes first in the note, so the person is never sent past it to the merge.
      if [ -n "$hold_checks" ]; then check_off_note "$key" "$hold_checks" "it also touches a hold no check clears: $(printf '%s' "$bare" | head -1)"
      else
        # The note quotes the first hold; any others it touches are counted, so no reader takes the
        # first one's step for the PR's last (needs-you never says only the merge is left). Recorded with it:
        # whether each of them wants only an approval, so the step is the reviewer's (step-owner.mjs approvalHold),
        # and the head, unless the config changed in this loop: the pass may have read the holds under the newer one.
        nbare=$(printf '%s\n' "$bare" | grep -c .)
        bare_more=""
        if [ "$nbare" -gt 1 ]; then bare_more=" (and $((nbare - 1)) more merge hold(s))"; fi
        queue_note "$key" "merge hold: $(printf '%s' "$bare" | head -1)$bare_more" "$(printf '%s' "$g" | jq '[.holds[].approval == true] | all')" "$(config_kept && echo "$sha")"
      fi
      held_rerun "$n" "$sha" "$g" "$state" "$key"
      return 1
    fi
    if [ "$ROUTINE_PERM" != yes ]; then
      log "#$n HELD by §4 Merge holds — its check is not run, §3 merge-hold-routine is $ROUTINE_PERM: $(printf '%s' "$holds" | paste -sd ';' -)"
      held_green "$key" "$n" "$sha" "$state" "merge hold: $(printf '%s' "$holds" | head -1)"
      check_off_note "$key" "$hold_checks" "§3 merge-hold-routine is $ROUTINE_PERM"
      held_rerun "$n" "$sha" "$g" "$state" "$key"
      return 1
    fi
    if [ -f "$SD/hold-check-$n-$sha.failed" ]; then
      log "#$n HELD by §4 Merge holds — its check already failed at ${sha:0:9}; a person settles it (a new head runs it again)"
      held_green "$key" "$n" "$sha" "$state" "merge hold: $(printf '%s' "$holds" | head -1)"
      check_failed_note "$key" "$SD/hold-check-$n-$sha.failed" "$sha"
      held_rerun "$n" "$sha" "$g" "$state" "$key"
      return 1
    fi
    blocked_clear "$key" "merge hold:"
    held_green "$key" "$n" "$sha" none
    log "#$n touches §4 Merge holds whose check desk runs before merging (§3 merge-hold-routine): $(printf '%s' "$holds" | paste -sd ';' -)"
  fi

  if [ -n "$FEEDBACK_STRICT" ]; then
    threads_load "$n"
    fb=$(feedback "$n" "$key")
    if [ -z "$fb" ]; then log "#$n could not read review state — not merging it this loop"; return 1; fi
    decision=$(printf '%s' "$fb" | jq -r .decision)
    held=$(printf '%s' "$fb" | jq -r '.left[].text')
    settled=$(printf '%s' "$fb" | jq -r '.resolve[] | "\(.id)\t\(.text)"')
    # The desk-review threads a clean verdict at the head settles are resolved; one GitHub refuses still holds.
    while IFS="$TAB" read -r tid text; do
      [ -n "$tid" ] || continue
      if [ "$(resolve_thread "$tid" "$n")" = true ]; then
        log "#$n resolved desk-review thread $text: the clean desk-review verdict at $(printf '%s' "$fb" | jq -r '.verdict[:9]') settles it"
      else
        log "#$n could not resolve desk-review thread $text"; held="$held${held:+$'\n'}$text"
      fi
    done <<EOF_RESOLVE
$settled
EOF_RESOLVE
    unresolved=$(printf '%s' "$held" | grep -c .)
    if [ "$decision" = "CHANGES_REQUESTED" ] || [ "$unresolved" -gt 0 ]; then
      disarm "$n" "$g"
      log "#$n has outstanding review feedback ($decision, $unresolved unresolved) — work it first; not merging (§3 merge-feedback-first: $FEEDBACK_RAW)"
      approval_clear "$key"
      if [ "$unresolved" -gt 0 ]; then feedback_stall "$n" "$key" "$state" "$unresolved" "$(printf '%s\n' "$held" | head -1)"
      else feedback_clear "$n" "$key"; fi
      return 1
    fi
    feedback_clear "$n" "$key"
  fi

  case "$ms" in
    DIRTY) approval_clear "$key"
      if [ -n "$TICKETLESS" ]; then log "#$n DIRTY — no ticket owns it, so a person resolves the conflict"
      else log "#$n DIRTY — the pass sends it to a fix worker for the conflict, or reports it stuck"; fi
      return 1 ;;
    BEHIND)
      approval_clear "$key"
      # It is not updated before its review, so a Dependabot PR's is asked for here, whoever's turn it is.
      if [ -n "$DEPENDABOT_PR" ] && [ "$state" = pass ] && unreviewed "$n" "$key" "$g"; then
        case "$NOT_NEXT" in "it has no clean review"*) UNREVIEWED="$sha" ;; esac
      fi
      # Only the next in order is brought up to date: updating every PR behind a moving base restarts
      # their checks each time it moves, for PRs that cannot merge yet anyway. A red one is updated where its
      # red is the base's (stale_base); red only on checks the written waiver covers, it takes its turn as a
      # green one does, since it may merge only once current; otherwise it is rerun so its fix tries come.
      # Without §3 pr-update-branch nothing is updated, so there is no turn to wait: each is parked for the person.
      [ "$UPDATE_PERM" = yes ] || { behind "$n" "$sha" "$key"; return 1; }
      waived=""
      if [ "$state" = fail ]; then
        stale_base "$n" "$sha" "$g" "$key" && return 1
        # A PR no ticket owns merges only with every check green: no waiver for a known flake.
        [ -z "$TICKETLESS" ] && waivable "$n" "$sha" "$g" "$key" && waived=1
        if [ -z "$waived" ]; then
          log "#$n BEHIND at ${sha:0:9}, but not next in order (it is red) — not updated this loop"
          fixed_red "$n" "$sha" "$g" "$key" || rerun "$n" "$sha" "$g"; return 1
        fi
      fi
      # A required check only a new head starts (gate.mjs unreported) comes before any review, so a PR missing
      # one is updated unreviewed, and gives the turn back once asked.
      fresh=""; [ "$(printf '%s' "$g" | jq -r .unreported)" = true ] && fresh=reviewed
      if ! next_in_order "$n" "$key" "$g" "$waived" "$fresh" update; then
        capped_hold "$n" "$sha" BEHIND && return 1 # turn: it never took one
        # turn: it never took one, but an update already asked for is followed up (update_asked)
        update_asked "$n" "$sha" && behind "$n" "$sha" "$key" && return 1
        log "#$n BEHIND at ${sha:0:9}, but not next in order ($NOT_NEXT) — not updated this loop"
        return 1 # turn: it never took one
      fi
      behind "$n" "$sha" "$key"; if [ -n "$fresh" ] || backed_off "$n"; then next_release "$n"; fi
      # turn: kept while its update is in flight or waits to be made, so one PR at a time is updated
      return 1 ;;
  esac

  # Branch protection wants an approving review the PR has not had, which no rerun or fix worker gives
  # it: the queue asks the person, red or green. A red one is still rerun, so its fix tries still come.
  review_required=""
  if [ "$(printf '%s' "$g" | jq -r .reviewDecision)" = REVIEW_REQUIRED ]; then
    review_required=1
    disarm "$n" "$g"
    rm -f "$SD/green-$n" "$SD/held-$n"
    log "#$n at ${sha:0:9} needs an approving review (review decision REVIEW_REQUIRED) — not merging until a person approves it"
    queue_note "$key" "approval: an approving review is required at ${sha:0:9}: a person approves it before desk merges it"
  fi

  waived=""
  case "$state" in
    pass) ;;
    fail)
      log "#$n red at ${sha:0:9}: $(printf '%s' "$g" | jq -r '.gate.reasons[:3] | join("; ")')"
      # A red §4 State check of kind approval reads a person's approval at the head: only a person
      # clears it, so the queue asks them, and rerun leaves it alone. One whose error line says no verdict
      # is at the head, or counts that verdict's findings or gaps, took kind verdict (gate.mjs
      # stateFailing): the pass sends the first to a review try and the second to a fix worker.
      # One whose run started before the head's newest approval is rerun once instead (stale_approval).
      STALE=""; [ -n "$review_required" ] || stale_approval "$n" "$sha" "$g"
      awaiting=$(printf '%s' "$g" | jq -r --arg s "$STALE" '[.gate.stateFailing[]? | select(.kind == "approval" and (.name as $x | $s | split("\n") | index($x) | not)) | "\"\(.name)\""] | join(", ")')
      if [ -n "$awaiting" ] && [ -z "$review_required" ]; then
        log "#$n at ${sha:0:9} waits on an approval: $awaiting — a person approves it; no rerun"
        queue_note "$key" "approval: $awaiting needs approval from a human reviewer at ${sha:0:9}: a person approves it before desk merges it"
      fi
      # No fix worker takes the batch's own PR (the pass sends one to a ticket's), so what its gate counts is noted there.
      counted=""
      if [ -n "$EPIC_KEY" ] && [ -z "$review_required$awaiting$STALE" ]; then
        counted=$(printf '%s' "$g" | jq -r '[.gate.stateFailing[]? | select(.counted) | "\"\(.name)\" says: \(.why)"] | join("; ")')
        [ -z "$counted" ] || queue_note "$key" "review gate: at ${sha:0:9} $counted"
      fi
      if [ -n "$STALE" ]; then
        [ -n "$awaiting" ] || approval_clear "$key"
        log "#$n at ${sha:0:9} reran its state check for a review it had not seen — read again once it finishes"; next_release "$n"; return 1
      fi
      # A waiver only lets a head merge, which one awaiting an approval may not, and its note would replace the approval's.
      if [ -z "$review_required" ] && [ -z "$awaiting" ] && [ -z "$TICKETLESS" ] && waivable "$n" "$sha" "$g" "$key"; then waived="$WAIVED"
      else [ -n "$review_required$awaiting$counted" ] || approval_clear "$key"; stale_base "$n" "$sha" "$g" "$key" || fixed_red "$n" "$sha" "$g" "$key" || rerun "$n" "$sha" "$g"; next_release "$n"; return 1; fi ;;
    *) [ -n "$review_required" ] || approval_clear "$key"; log "#$n not green yet ($state): $(printf '%s' "$g" | jq -r '.gate.reasons[:2] | join("; ")')"
       # A PR whose checks are running may be the loop's next in order, which holds back the BEHIND PRs after it.
       # Pending with nothing running (a merge extra check missing or skipped) waits on no run, so it holds nothing.
       [ "$state" = pending ] && [ "$(printf '%s' "$g" | jq -r '.gate.running // [] | length')" -gt 0 ] && { next_in_order "$n" "$key" "$g" || true; }
       # turn: kept while its checks run, so no PR after it is updated past it
       return 1 ;;
  esac
  [ -n "$review_required" ] && { next_release "$n"; return 1; }
  # A waived head is held like a green one: the same head, still only red on its known flakes, a loop later.
  label="green"; [ -n "$waived" ] && label="green but for WAIVED $waived"

  # Two holds on the merge, not the build, which pass.mjs lifts: the person's steps in no batch
  # (merge_after), each once Jira has it Done, and the batch's merge order (merge_order), each once that
  # ticket's PR has merged. A queue that is there but cannot be read holds it too.
  if ! queue_holds "$key"; then
    log "#$n could not read the queue for its merge holds — not merging it this loop"; next_release "$n"; return 1
  fi
  steps=$QSTEPS; firsts=$QFIRSTS
  if [ -n "$steps$QADMIT$QORDER$firsts" ]; then
    disarm "$n" "$g"
    rm -f "$SD/green-$n" "$SD/held-$n"
    if [ -n "$steps" ]; then log "#$n $label at ${sha:0:9}, HELD until step $steps is Done in Jira — the pass lifts the hold then"
    elif [ -n "$QADMIT" ]; then log "#$n $label at ${sha:0:9}, HELD until $QADMIT is Done: in no batch, so nothing builds it until it is admitted — the pass lifts the hold then"
    elif [ -n "$QORDER" ]; then log "#$n $label at ${sha:0:9}, HELD until $QORDER is done (merge order: another ticket's code) — the pass lifts the hold then"
    else log "#$n $label at ${sha:0:9}, HELD until the PR of $firsts merges (merge order) — the pass lifts the hold then"; fi
    next_release "$n"; return 1
  fi

  approval_clear "$key"

  # The shadow trial's hold, before any verdict is read and before an outside review's pass stands in
  # for one: a clean cloud verdict, or an external §4 State check, does not lift it.
  if [ -n "$SHADOW_FILE" ] && [ -f "$SHADOW_FILE" ]; then
    src=0; shadow_why=$(node "$SHADOW" held "$n" 2>/dev/null) || src=$?
    if [ "$src" -ne 1 ]; then
      disarm "$n" "$g"
      rm -f "$SD/green-$n" "$SD/held-$n"
      if [ "$src" -eq 0 ]; then log "#$n $label at ${sha:0:9}, HELD by the shadow trial of cloud verdicts: $shadow_why — the pass lifts it"
      else log "#$n could not read the shadow trial's holds (${shadow_why:-shadow-review.mjs failed}) — not merging it this loop"; fi
      next_release "$n"; return 1
    fi
  fi

  # A clean review at the head stands in for a person's approval, for every PR whatever its title. Green
  # alone does not show one: only a repo whose CI runs a §4 State check reading the verdict has it in green.
  # A §4 State check of kind external that passed at the head read that outside reviewer's review
  # there: that review is the head's, so desk's own verdict is not wanted as well.
  external_ok=$(printf '%s' "$g" | jq -r '.externalReview // empty | "\(.name) (\(.login))"')
  if [ -n "$HK" ]; then
    log "#$n $label at ${sha:0:9}: desk's own housekeeping, $HK by the person, which stands in for a clean review at that head"
  elif [ -n "$REVIEW_HOLD" ] && [ -n "$external_ok" ]; then
    log "#$n its review at ${sha:0:9} is the outside reviewer's: $external_ok passed there, so no desk verdict is needed at that head"
  elif [ -n "$TICKETLESS" ] && [ -z "$REVIEW_HOLD" ] && [ -z "$external_ok" ]; then
    # No worker reviews a PR no ticket owns, so with no review to read at its head it is a person's to merge.
    disarm "$n" "$g"
    rm -f "$SD/green-$n" "$SD/held-$n"; UNREVIEWED="$sha by-hand"
    log "#$n $label at ${sha:0:9}, HELD: no review can be read at its head (§4 Local review command is unset or none) and no ticket owns it, so a person reviews and merges it"
    next_release "$n"; return 1
  elif [ -n "$REVIEW_HOLD" ]; then
    threads_load "$n"
    verdict=$(head_verdict "$n" "$want" "$key")
    if [ -z "$verdict" ]; then log "#$n could not read its review verdict — not merging it this loop"; next_release "$n"; return 1; fi
    if [ "$(printf '%s' "$verdict" | jq -r --arg sha "$sha" '.clean == true and .head == $sha')" != true ]; then
      disarm "$n" "$g"
      rm -f "$SD/green-$n" "$SD/held-$n"; UNREVIEWED="$sha"
      log "#$n $label at ${sha:0:9}, HELD with no clean review at its head: $(printf '%s' "$verdict" | jq -r '.why // "the head moved as it was read"') — $(if [ -n "$TICKETLESS" ]; then echo "no ticket owns it, so it waits for a clean review a person runs"; else echo "the pass sends it to a review worker, or to needs-you"; fi)"
      next_release "$n"; return 1
    fi
    carried_from=$(printf '%s' "$verdict" | jq -r '.carried // empty')
    carried_range=$(printf '%s' "$verdict" | jq -r '.range // empty')
    if [ -n "$carried_from" ] && [ -n "$carried_range" ]; then
      log "#$n its clean review at ${carried_from:0:9} is carried to ${sha:0:9}, not reviewed there: its own diff is unchanged, and $want's range $carried_range changed none of the files it rests on"
      # The PR says so once per head; the pass records one it said on leaving draft.
      if [ ! -e "$SD/carried-$n-$sha" ]; then
        if gh pr comment "$n" --repo "$REPO" --body "$(printf '%s' "$verdict" | jq -r .said)" >/dev/null 2>&1; then
          touch "$SD/carried-$n-$sha"
        else
          log "#$n could not say on the PR that its review is carried — not merging it this loop"; next_release "$n"; return 1
        fi
      fi
    elif [ -n "$carried_from" ]; then
      log "#$n its clean review at ${carried_from:0:9} holds at ${sha:0:9}: only clean merges of $want and empty commits came since"
    fi
  fi

  # Past every hold that waits on someone else: it is the loop's next in order unless an earlier PR is.
  # A waived head takes its turn as a green one does.
  next_in_order "$n" "$key" "$g" "$waived" reviewed || true

  # Green now. It must still be green at the same head on a later loop before it merges.
  green_at=$(awk -v s="$sha" '$1 == s { print $2 }' "$SD/green-$n" 2>/dev/null)
  if [ -z "$green_at" ]; then
    rm -f "$SD/held-$n"
    green_at=$(date +%s); echo "$sha $green_at" > "$SD/green-$n"; confirm_due "$n" $((green_at + GREEN_HOLD_SECS))
    # turn: kept while it confirms, as it merges once that hold ends
    log "#$n $label at ${sha:0:9} — confirming on the next loop before merging"; return 1
  fi
  # turn: kept while it confirms, as above
  if [ $(( $(date +%s) - green_at )) -lt "$GREEN_HOLD_SECS" ]; then rm -f "$SD/held-$n"; confirm_due "$n" $((green_at + GREEN_HOLD_SECS)); log "#$n $label at ${sha:0:9} — confirming"; return 1; fi

  # Held from merging here, it gives the next-in-order slot back, unless it waits on an update to its
  # branch made at this head (stale checks). Each of these holds is looked at again every loop, the PR
  # still marked held (held_wait), so its verdict is reused at this head until something changes.
  if [ -z "$EPIC_KEY" ] && repair_held "$n" "$g"; then next_release "$n"; return 1; fi
  checks_current "$n" "$sha" "$key" || { [ -e "$SD/updated-$n-$sha" ] || next_release "$n"; return 1; }
  # The epic PR too: §0 Default branch may have gained a migration since the base's last sync.
  if ! tree_checked "$n" "$sha" "$key" "$want"; then next_release "$n"; return 1; fi
  # The promotion or epic PR under §3b Promotion merge: on its row, or the person's approval of this head
  # and target, read afresh (promotion-owner.mjs covers).
  if [ -n "$PROMO_KIND" ] && ! promotion_covered "$n" "$sha" "$want" "$PROMO_KIND"; then disarm "$n" "$g"; next_release "$n"; return 1; fi
  # Last of the gate, so the person is asked only about a PR that would merge otherwise.
  # A Dependabot PR's is its tap, after the grant below, so the person is never offered a merge desk may not make.
  if [ -z "$DEPENDABOT_PR" ] && [ -n "$TICKETLESS" ] && [ "$want" = "$(printf '%s' "$g" | jq -r '.defaultBranch // empty')" ] && prod_gate "$n" "$sha"; then disarm "$n" "$g"; next_release "$n"; return 1; fi

  if ! grant=$(node "$DESK_ENV_CLI" merge-grant 2>&1); then
    log "FAIL: ${grant#*"$TAB"} — not merging #$n; stopping"; exit 1
  fi
  # The batch's Stage 3 approval was asked for its own PRs; a PR no ticket owns merges only under §3's own
  # grant, or the person's approval of it as desk's own housekeeping, which is their tap at this head too.
  if [ -n "$TICKETLESS" ] && [ -z "$HK" ] && [ "${grant%%"$TAB"*}" != config ]; then
    disarm "$n" "$g"
    log "#$n $label at ${sha:0:9}, HELD: no ticket owns it, and desk may merge it only by the batch's Stage 3 approval (${grant#*"$TAB"}), which covers the batch's own PRs — a person merges it"
    next_release "$n"; return 1
  fi
  # Under the batch's tap (standing.mjs), only at the head and into the target the person approved: any
  # other waits in the queue's merge_tap, which needs-you shows as one item for the batch.
  if [ "${grant%%"$TAB"*}" = batch ] && [ -z "$HK" ] && ! tap_covered "$n" "$sha" "$want" "$label"; then disarm "$n" "$g"; next_release "$n"; return 1; fi
  if [ -n "$DEPENDABOT_PR" ] && [ "$want" = "$(printf '%s' "$g" | jq -r '.defaultBranch // empty')" ] && [ "$(prod_row)" != no ] \
    && ! dependabot_tap "$n" "$sha" "$(printf '%s' "$g" | jq -r '.title // ""')" "$bump"; then
    disarm "$n" "$g"; next_release "$n"; return 1
  fi
  # Nothing holds it now, but the verdict was one reused while something did: the merge rests on a read
  # of its own, made on the next loop.
  if [ -n "$reused" ] && held_waits "$n" "$sha"; then
    rm -f "$SD/held-$n"; confirm_due "$n" "$(date +%s)"
    log "#$n $label at ${sha:0:9}: nothing holds it now, and its verdict was reused while it was held — read afresh before merging"
    next_release "$n"; return 1
  fi
  rm -f "$SD/held-$n"
  # Last before the merge, so a check never runs for a PR that would not merge after it. The row is
  # read again here, as the grant is, so revoking it stops a driver that is already running.
  if [ -n "$hold_checks" ]; then
    ROUTINE_PERM="$(desk_perm_fresh merge-hold-routine)"
    if [ "$ROUTINE_PERM" != yes ]; then
      log "#$n HELD by §4 Merge holds — its check is not run, §3 merge-hold-routine is now $ROUTINE_PERM"
      held_green "$key" "$n" "$sha" "$state" "merge hold: $(printf '%s' "$holds" | head -1)"
      check_off_note "$key" "$hold_checks" "§3 merge-hold-routine is $ROUTINE_PERM"; rm -f "$SD/green-$n"; next_release "$n"; return 1
    fi
    if ! run_checks "$n" "$sha" "$key" "$hold_checks"; then
      [ -f "$SD/hold-check-$n-$sha.failed" ] && held_green "$key" "$n" "$sha" "$state" "merge hold: $(printf '%s' "$holds" | head -1)"
      rm -f "$SD/green-$n"; next_release "$n"; return 1
    fi
  fi
  # Read again here: the reads above and a check can take minutes, and the person may answer in them.
  instruction_held "$n" "$key" "$g" && { next_release "$n"; return 1; }
  # A batch base's preview build; a merge into §0 Default branch starts its production build, which
  # the preview-build lease does not cover, and the epic PR merges there.
  PSLOT=""
  if [ -z "$EPIC_KEY" ] && [ "$want" != "$(printf '%s' "$g" | jq -r '.defaultBranch // empty')" ]; then
    # turn: kept, as the preview-build slot it waits for is one every merge into this base waits for
    base_unit "$n" "$want" || return 1
  fi
  local mmethod="$MERGE_METHOD"
  if [ -n "$PROMO_KIND" ]; then
    # A promotion PR carries its base's history, so it lands as a merge commit, never squashed.
    [ "$PROMO_KIND" = promotion ] && mmethod=merge
    [ -n "$PROMO_GRANT" ] && [ "$PROMO_GRANT" != "as before" ] && log "#$n $PROMO_KIND PR at ${sha:0:9} into $want: merging $PROMO_GRANT"
  fi
  if [ -n "$waived" ]; then log "#$n WAIVED $waived at ${sha:0:9}: §4 Known flaky checks, still red after 2 reruns, no listed path touched — merging (pinned to that commit)"
  else log "#$n gate GREEN at ${sha:0:9} — merging (pinned to that commit)"; fi
  # The ledger check, the merge and its record happen inside one merge lease hold for this base.
  blocked_clear "$key" "merge unconfirmed:"
  # A busy merge lease is one every merge into this base waits for, so the turn is kept; a ledger
  # refusal, which backs this PR alone off (lease_take), gives it back.
  lease_take "$n" "$sha" "$want" "$(printf '%s' "$g" | jq -r '.head // empty')" || { unit_done 0; backed_off "$n" && next_release "$n"; return 1; }
  # With the kind on, the merge call is bounded (desk_timeout: 124, or 137 where it outlived the TERM),
  # so the hold is too; in shadow it runs as before.
  local mcall=() mrc msecs="$MERGE_SECS"
  [ -n "$MLEASE_ENFORCED" ] && mcall=(desk_timeout "$msecs")
  # Claimed in the machine-wide merge log first (merge-log.mjs), so a session merging the same PR, or
  # one that already did, stops this merge instead of racing it, and who merged it is recorded.
  if ! claimed=$(node "$DESK_RUN_BIN/merge-log.mjs" claim "$n" "$sha" --by "$MERGER" --repo "$REPO" 2>&1); then
    lease_free "$n"; unit_done 0
    log "#$n NOT merged: ${claimed#merge-log: } — backing off 10m"; back_off "$n"; next_release "$n"; return 1
  fi
  # The merge's one confirming read (gh-confirm.mjs), which the gh wrapper sends whatever the budget and
  # the call log marks `confirm`. Already merged on GitHub since the gate read it: someone else merged it,
  # so the merge log names them as GitHub does (`github <login>`, `unknown` where it names none) at the
  # head GitHub merged, and nothing is merged here. Open at another head than the gate read, or at it but
  # a draft, closed, its review decision changed, a check failed, or a required one the gate judged passed
  # queued or running again, since the state this loop read (pr_state): not merged on that verdict. GitHub
  # pins a merge to its head, never to its target, so the read also checks the PR still targets the branch
  # its gate read (--base): one retargeted since is not merged into. Unread: a verdict that rests on the
  # mirror's copy (the gate's `read`, or mirror reads on), or a promotion or epic PR whose target went
  # unread, is never merged on alone, so it waits; otherwise it merges as before, pinned to the head the
  # gate read.
  # A merge it gives up here closes its claim (a `failed` event), so the claim neither holds off another
  # merger nor credits this driver with a merge someone else makes meanwhile.
  # The checks already failed are the ones the gate judged (its checksFailed), not the loop's list, which
  # may hold only the first page of a PR's checks. A PR none of the loop's lists holds (a feature batch's
  # promotion PR, read from the queue) is compared with the review decision its gate read. The verdict
  # goes in on stdin, as it can outgrow an argument (a PR's whole file list); no state built, no merge.
  local cst
  cst=$(printf '%s' "$g" | jq -c --arg p "$pst" '(if $p == "" then {review: (.reviewDecision // "")} else ($p | fromjson) end)
    + (if (.checksFailed | type) == "array" then {failed: .checksFailed} else {} end) + {passed: (.checksPassed // [])}' 2>/dev/null)
  if [ -z "$cst" ]; then
    lease_free "$n"; unit_done 0; merge_unclaim "$n" "$sha" "$key" "the state to confirm the merge against could not be built"
    log "#$n at ${sha:0:9}: the state its confirming read compares with could not be built — not merging it this loop"; next_release "$n"; return 1
  fi
  conf=$(${mcall[@]+"${mcall[@]}"} node "$DESK_RUN_BIN/gh-confirm.mjs" merge "$n" "$sha" ${cst:+--state "$cst"} --base "$want" ${key:+--ticket "$key"} --repo "$REPO" 2>/dev/null); crc=$?
  case "$crc" in
    0) ;;
    5) lease_free "$n"; unit_done 0; rm -f "$SD/green-$n"
       log "#$n ${conf#*"$TAB"} — not merged by this driver"; next_release "$n"; return 1 ;;
    3) lease_free "$n"; unit_done 0; rm -f "$SD/green-$n" "$SD/verdict-$n.json"; merge_unclaim "$n" "$sha" "$key" "${conf#*"$TAB"}"
       if [ "${conf%%"$TAB"*}" = moved ]; then log "#$n is open at ${conf#*"$TAB"} on GitHub, not ${sha:0:9}, the head its gate read — not merging; gated again next loop"
       else log "#$n at ${sha:0:9}: GitHub's live read says ${conf#*"$TAB"} since the copy its gate read — not merging; gated again next loop"; fi
       next_release "$n"; return 1 ;;
    *) if [ -n "$PROMO_KIND" ]; then
         lease_free "$n"; unit_done 0; merge_unclaim "$n" "$sha" "$key" "the live read before the merge failed"
         log "#$n could not be read live before its merge (${conf#*"$TAB"}), so its target $want is unconfirmed — not merging this $PROMO_KIND PR this loop"; next_release "$n"; return 1
       elif [ "$MIRROR_MODE" = on ] || [ "$(printf '%s' "$g" | jq -r '.read // empty' 2>/dev/null)" = mirror ]; then
         lease_free "$n"; unit_done 0; merge_unclaim "$n" "$sha" "$key" "the live read before the merge failed"
         log "#$n could not be read live before its merge (${conf#*"$TAB"}), and its verdict rests on the GitHub mirror's copy — not merging it this loop"; next_release "$n"; return 1
       fi ;;
  esac
  out=$(${mcall[@]+"${mcall[@]}"} gh pr merge "$n" --repo "$REPO" "--$mmethod" --match-head-commit "$sha" 2>&1); mrc=$?
  if [ -n "$MLEASE_ENFORCED" ] && { [ "$mrc" -eq 124 ] || [ "$mrc" -eq 137 ]; }; then
    # Its claim stays in the merge log, so no other merger takes the PR before GitHub is read again. It
    # may have merged, so a base's preview unit is kept for the build that would start.
    lease_free "$n"; unit_done 1
    log "#$n merge UNCONFIRMED: gh pr merge did not return in ${msecs}s at ${sha:0:9} — the merge lease is released; the next pass reads from GitHub whether it merged"
    queue_note "$key" "merge unconfirmed: gh pr merge did not return in ${msecs}s at ${sha:0:9}; the next pass reads from GitHub whether it merged"
    back_off "$n"; next_release "$n"; return 1
  fi
  if [ "$mrc" -eq 0 ]; then
    # merge-log.mjs reads the login GitHub names as the merger onto the line (`unknown` where it names none).
    node "$DESK_RUN_BIN/merge-log.mjs" record "$n" "$sha" --by "$MERGER" --event merged ${key:+--ticket "$key"} --repo "$REPO" >/dev/null 2>&1 || log "#$n merge not written to the merge log"
    log "#$n MERGED (${key:-$owner})"; rm -f "$SD/green-$n" "$SD/held-$n"; unit_done 1
    mirror_note "$n"
    # A hold it merged past goes with the ticket to the base's own PR into the default branch (pass.mjs).
    if [ -n "$carried" ]; then
      if node "$Q" set "$key" "promotion_hold=$carried" >/dev/null 2>&1; then log "#$n §4 Merge holds recorded for $BASE_BRANCH's own PR: $carried"
      else log "#$n §4 Merge holds NOT recorded for $BASE_BRANCH's own PR — a person merges that PR only after: $carried"; fi
    fi
    # A merge only the batch's approval allowed is noted, as an undraft under it is.
    if [ "${grant%%"$TAB"*}" = batch ]; then
      [ -f "$DESK_STATE/batch-notes.md" ] || printf '# Batch notes\n\n' > "$DESK_STATE/batch-notes.md"
      printf -- '- [%s] merged #%s at %s: %s\n' "${key:-no ticket}" "$n" "$sha" "${grant#*"$TAB"}" >> "$DESK_STATE/batch-notes.md"
    fi
    # Under config §3 standing-merge yes, listed under Taken for you (standing.mjs).
    node "$DESK_RUN_BIN/standing.mjs" taken merge "merged #$n at ${sha:0:9} into $want" ${key:+--ticket "$key"} --pr "$n" >/dev/null 2>&1 || true
    # The merge time on the ticket, and its line in the eta history (the epic PR's on the queue's
    # promotion, which releases what waits on the epic). A failure here never undoes the merge.
    # A child merged into a batch base is not on the default branch until its promotion PR merges.
    local onto; onto=$(printf '%s' "$g" | jq -r 'if .base == .defaultBranch then "yes" else "no" end')
    if [ -n "$EPIC_KEY" ]; then
      # Its merge commit gates its children's production steps (needs-you.mjs gateHeld), whatever the merge method.
      view=$(gh pr view "$n" --repo "$REPO" --json mergedAt,mergeCommit 2>/dev/null)
      moid=$(printf '%s' "$view" | jq -r '.mergeCommit.oid // empty' 2>/dev/null)
      case "$moid" in *[!0-9a-f]*|'') moid= ;; esac
      [ "${#moid}" -eq 40 ] || moid=
      # GitHub's merge time, never this clock's: a stamp later than the merge would count a child merged
      # into the base in between as carried by it (batch-state promotionPr). Unread, nothing is recorded.
      mat=$(printf '%s' "$view" | jq -r '.mergedAt // empty' 2>/dev/null)
      case "$mat" in 0001-*) mat= ;; [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*) ;; *) mat= ;; esac
      # Only onto this PR's record: the pass may already have replaced it with the next slice's PR.
      if [ -n "$mat" ] && node "$Q" set-batch --if-promotion-pr "$n" "promotion.merged_at=$mat" ${moid:+"promotion.merge_commit=$moid"} >/dev/null 2>&1; then log "#$n epic PR merged: recorded on the queue"
      else log "#$n epic PR merge not recorded on the queue — the next pass reads it from GitHub"; fi
    elif [ -n "$DEPENDABOT_PR" ]; then
      log "#$n no ticket to record the merge on: a Dependabot $bump bump, merged under $bump_by"
    elif [ -n "$BASE_ONLY" ]; then
      log "#$n no ticket or batch to record the merge on: the merge log holds it"
    elif [ -n "$TICKETLESS" ]; then
      log "#$n no ticket to record the merge on: the next pass finds it merged and drops its ticketless_prs record"
    else
      # GitHub's merge time rather than this clock's, and the PR with its branch: a ticket built outside
      # its worker records no PR of its own, and this merge is its PR where the branch names its key
      # (queue.mjs merged). gh writes an unset time as 0001-01-01. The merge is recorded as this driver's,
      # at the head it was pinned to, onto the base GitHub shows (this driver's base where unread).
      IFS="$TAB" read -r mat head pbase < <(gh pr view "$n" --repo "$REPO" --json mergedAt,headRefName,baseRefName -q '"\(.mergedAt)\t\(.headRefName)\t\(.baseRefName)"' 2>/dev/null)
      case "$mat" in 0001-*) mat= ;; [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*) ;; *) mat= ;; esac
      holds_done "$key" "$onto" && node "$Q" set "$key" done_when=due >/dev/null 2>&1
      if rec=$(node "$Q" merged "$key" ${mat:+"$mat"} --pr "$n" ${head:+--head "$head"} --head-sha "$sha" --base "${pbase:-$BASE_BRANCH}" --by "$MERGER" 2>&1); then log "#$n $(printf '%s' "$rec" | paste -sd ';' -)"
      else log "#$n merge time not recorded: $(printf '%s' "$rec" | tail -1)"; fi
    fi
    lease_free "$n"
    [ -n "$waived" ] && flaky_ticket "$n" "$sha" "$g" "${key:-no ticket}" "$waived"
    # The epic is never transitioned: its close-out is the orchestrator's. A PR no ticket owns has none.
    [ -n "$EPIC_KEY$TICKETLESS" ] || { close_merged "$n" "$key" "$onto"; adopted_move "$n" "$key"; }
    return 0
  fi
  node "$DESK_RUN_BIN/merge-log.mjs" record "$n" "$sha" --by "$MERGER" --event failed ${key:+--ticket "$key"} --why "$(printf '%s' "$out" | tail -1)" --repo "$REPO" >/dev/null 2>&1
  lease_free "$n"; unit_done 0
  if grep -qiE 'not up to date|behind|out of date|update the branch' <<< "$out"; then behind "$n" "$sha" "$key"
  else log "#$n merge refused: $(printf '%s' "$out" | tail -1) — backing off 10m, the rest carry on"; back_off "$n"; fi
  backed_off "$n" && next_release "$n"
  # turn: kept only for an update behind() asked for, as on the BEHIND branch
  return 1
}

if [ -n "$BASE_ONLY" ]; then
  [ -z "$SWEEP_FIRST" ] || log "merge driver up: repo=$REPO base=$BASE_BRANCH author=$AUTHOR light loop: no live batch owns this base, so the author's PRs no ticket owns into it merge under the standing batch's grant (merge-by=$GRANT_BY)"
elif [ -z "${MERGE_DRIVER_SWEEP:-}" ] || [ -n "$SWEEP_FIRST" ]; then log "merge driver up: repo=$REPO base=$BASE_BRANCH author=$AUTHOR tickets=[${KEY_LIST[*]:-}] deps=[${DEP_LIST[*]:-none}] method=$MERGE_METHOD merge-by=$GRANT_BY required=[$(printf '%s' "$REQUIRED" | paste -sd ',' -)] ci-rerun=$RERUN_PERM update-branch=$UPDATE_PERM feedback-first=$FEEDBACK_RAW flaky=[$(printf '%s' "$FLAKY" | cut -f1 | paste -sd ',' -)] state=[$(printf '%s' "$STATE_CHECKS" | cut -f1 | paste -sd ',' -)]"; fi
# One release pass and out: for tests, and for checking by hand what would be released now.
if [ -n "${MERGE_DRIVER_RELEASE_ONLY:-}" ]; then release_chain </dev/null; exit 0; fi
# pause <secs> [<one-loop exit code>]: the wait between loops (merge-driver-lib.sh pause_for), or the
# end of a one-loop run. In a sweep, the loop's exit says what it did: SWEEP_RC is 10 after a merge, 11 with ready PRs left.
SWEEP_RC=0
outcome(){ if [ -n "${MERGE_DRIVER_SWEEP:-}" ]; then SWEEP_RC="$1"; fi; }
# The self-hosted runners this loop's PRs wait on, kept in <state>/offline-runners.json for needs-you's
# one item per runner (gate.mjs offline-record); a loop that read every ready PR and found none removes
# it. offline_record --keep, for a loop that read only some, adds what it found to what is kept. The
# light loop (--base) reads only its base's PRs, so it always keeps: the record is the batch driver's too.
# Where it read every PR into its base, it replaces that base's runs, so a recovered check leaves the record;
# where its list of them, or a PR's checks, could not be read (base_prs, try_pr), it keeps them.
# A batch loop's full read reads none of the light loops' PRs, so the runs of each base the sweep gave a
# light loop (light-bases) stay. A light loop keeps only the runs of a loop this sweep still runs: each
# light base's, and the standing batch's own (no base) while the sweep runs its loop
# (MERGE_DRIVER_STANDING_LOOP), so a base whose last PR closed, or a batch gone idle, is not kept fresh.
offline_record(){
  local b bases=() lb="$DESK_STATE/merge-driver/light-bases"
  # The sweep's file, beside the standing batch's state, never a light loop's own base directory ($SD).
  # It is written with no final newline, so the last base is read too.
  if [ -s "$lb" ]; then
    while IFS= read -r b || [ -n "$b" ]; do [ -z "$b" ] || bases+=(--keep-base "$b"); done < "$lb"
  fi
  if [ -n "$BASE_ONLY" ]; then
    if [ "${1:-}" != "--keep" ]; then
      if [ -n "$OFFLINE_PARTIAL" ] || [ -s "$SD/light-unread" ]; then set -- --keep "$@"
      else set -- --keep --replace-base "$BASE_ONLY" "$@"; fi
    fi
    [ -z "${MERGE_DRIVER_STANDING_LOOP:-}" ] || set -- "$@" --keep-batch
    set -- "$@" ${bases[@]+"${bases[@]}"}
  elif [ "${1:-}" != "--keep" ]; then set -- "$@" ${bases[@]+"${bases[@]}"}; fi
  node "$GATE" offline-record "$DESK_STATE" "$SD/offline-seen" "$@" >/dev/null 2>&1 || true
}
pause(){
  if [ -n "${MERGE_DRIVER_ONE_LOOP:-}" ]; then exit "${2:-$SWEEP_RC}"; fi
  pause_for "$1"
}
# held_pause: the wait after a loop that held every PR on its base (unreadable, or red with no repair
# ready). What it held on goes in as one seen line, so the busy pause backs off while that stands; in a
# sweep the pause is the sweep's.
held_pause(){
  seen "base:$BASE_BRANCH" "$(printf '%s' "$base_state" | jq -c '[.state, (.repairs // [.repair_key]), .why]' 2>/dev/null || echo unread) $rkeys"
  if [ -n "${MERGE_DRIVER_ONE_LOOP:-}" ]; then pause 120
  else busy_pause "$SEEN" "$LOOP_MARK" "${DESK_EXITS_DIR:-$SD/no-exits}" "$SD/wake"; fi
}
# untried <why> <ready lines>: each ready PR this loop does not try (a red, unreadable or paused base, or
# a merge that ended the loop first) is held for <why>, in a line of its own. Said like any PR's line, it
# reaches the log once and the PR's record every loop, so the pass reads a held PR, not one left out
# (pass/merge-stall.mjs).
untried(){
  local n _rest
  while IFS="$TAB" read -r n _rest; do
    [ -n "$n" ] && log "#$n not merging it this loop: $1"
  done <<EOF_UNTRIED
$2
EOF_UNTRIED
  return 0
}
# After a loop with no ready PR the wait backs off (merge-driver-lib.sh idle_pause), and ends early once
# a worker exits or the pass takes a PR out of draft ($SD/wake), so a long pause never holds back a new PR.
# With mirror reads on it has no timer while the base is not red: it waits for the GitHub mirror to record a
# change.
idle_settings
busy_settings
LOOP_MARK="$SD/loop-began"
# A driver of its own starts its busy pause from the first; a sweep's loop adds to the sweep's record.
[ -n "${MERGE_DRIVER_SEEN:-}" ] || rm -f "$SEEN.last"
while true; do
  stop_if_asked
  LOOP=$((LOOP + 1))
  touch "$LOOP_MARK"
  reopen_log
  # The repository's git stop (base-quarantine.mjs): nothing is merged, synced or fetched while it is set.
  GIT_STOP=$(node "$DESK_RUN_BIN/base-quarantine.mjs" show </dev/null 2>/dev/null || true)
  if [ -n "$GIT_STOP" ]; then log "held: $GIT_STOP"; pause 120; continue; fi
  : > "$SD/offline-seen"; : > "$SD/light-unread"; OFFLINE_PARTIAL=""
  [ -n "${MERGE_DRIVER_SEEN:-}" ] || : > "$SEEN"
  # The light loop (--base) has no tickets, chain or epic PR: only the desk PRs into its base.
  if [ -z "$BASE_ONLY" ]; then join_queue_tickets; release_chain; fi

  # The light loop's list, with each PR's state, is kept by base_prs below.
  rm -f "$LIST_RAW" "$LIST_DEPENDABOT" "$LIST_EPIC" "$GH_ERR.states"; CONFIG_TAG=$(config_tag); mirror_look "$REPO"
  if [ -n "$BASE_ONLY" ]; then list=""; rc=0; else list=$(PRS_RAW="$LIST_RAW" prs open); rc=$?; fi
  if [ "$rc" -eq 3 ]; then
    log "the open PRs are unread this loop: $(gh_err_line "$GH_ERR") — a fresh copy comes with the mirror's next cycle"
    # An epic PR held for a person or its children is still disarmed; nothing it gives is tried. So is a
    # feature's promotion PR armed while its children are unmerged: its owner reads the queue and GitHub
    # live, never this list, and a list the mirror leaves unread can stay so while GitHub merges.
    epic_pr </dev/null >/dev/null
    promotion_owner </dev/null
    pause 60 1; continue
  fi
  # Signed out, every later loop fails the same way, so the driver stops and says so: the supervisor
  # reads this line as the reason, rather than a driver that runs and never merges.
  if [ "$rc" -eq 4 ]; then log "FAIL: gh is signed out ($(gh_err_line "$GH_ERR")) — nothing can merge until \`gh auth login\`; stopping"; exit 1; fi
  # A list held or refused for the GitHub budget waits until the hold ends (budget_wait), not 120s.
  if [ "$rc" -ne 0 ] && budget_wait; then continue; fi
  # A failed list is tried again after a wait that grows with each failure in a row (list_wait), so a list
  # GitHub keeps timing out is not asked for every 2 minutes; one refused for the rate limit waits 120s.
  if [ "$rc" -ne 0 ]; then
    LIST_RUN=$((LIST_RUN + 1)); wait_s=$(list_wait "$LIST_RUN")
    if grep -qiE 'rate limit' "$GH_ERR" 2>/dev/null; then wait_s=120; fi
    log "could not list PRs (gh: $(gh_err_line "$GH_ERR")); $LIST_RUN in a row, tried again in ${wait_s}s"
    pause "$wait_s" 1; continue
  fi
  LIST_RUN=0
  [ ! -s "$GH_ERR.states" ] || log "could not read the checks of every listed PR (gh: $(gh_err_line "$GH_ERR.states")); each one unread is gated afresh"
  note_repairs </dev/null
  drafts=$(printf '%s\n' "$list" | awk -F'\t' '$2 == "true" { printf "#%s ", $1 }'); [ -n "$drafts" ] && log "draft (still reviewing): $drafts"
  ready=$(printf '%s\n' "$list" | awk -F'\t' '$2 == "false" { print $1 "\t" $3 "\t-" }')
  epic=""; [ -n "$BASE_ONLY" ] || epic=$(epic_pr </dev/null)
  [ -n "$epic" ] && ready="${ready:+$ready$'\n'}$epic"
  promotion_owner </dev/null
  promo=""; [ -n "$BASE_ONLY" ] || promo=$(promotion_pr </dev/null)
  [ -n "$promo" ] && ready="${ready:+$ready$'\n'}$promo"
  # A desk PR no ticket owns is tried after the batch's own, and never twice where a ticket's key matched it.
  if [ -n "$BASE_ONLY" ]; then ticketless=$(base_prs </dev/null)
  else ticketless=$(ticketless_prs </dev/null | awk -F'\t' -v have=" $(printf '%s\n' "$list" | cut -f1 | paste -sd' ' -) " 'index(have, " " $1 " ") == 0'); fi
  [ -n "$ticketless" ] && ready="${ready:+$ready$'\n'}$ticketless"
  # Dependabot's PRs last: routine bumps never hold back the batch's own. The light loop takes only desk PRs.
  dependabot=""; [ -n "$BASE_ONLY" ] || dependabot=$(dependabot_prs </dev/null)
  [ -n "$dependabot" ] && ready="${ready:+$ready$'\n'}$dependabot"

  # The base is read every loop, PRs ready or not, so the record the pass reports from is current: a
  # red base takes no merge but its repair ticket's PR, which may be none this loop. A base GitHub could
  # not be asked about (an API error or limit) takes no merge until a later loop reads it; one whose
  # reads all answered but with no completed run of a required check merges as before, unless it was
  # red: base-red.mjs then answers red from its record (keptRed) until a completed run reads green.
  fixkey=""; unread=""
  # Each ready PR's ticket key, so a red base also lets in an earlier spell's repair still open (the pass
  # admits no second one while it is).
  rkeys=$(printf '%s\n' "$ready" | cut -f2 | paste -sd, -)
  if base_state=$(node "$DESK_RUN_BIN/base-red.mjs" check --branch "$BASE_BRANCH" --repo "$REPO" --state "$RED_STATE" --by "$MERGER" --cache "$SD/base-runs.json" --keys "$rkeys" 2>/dev/null </dev/null); then
    case "$(printf '%s' "$base_state" | jq -r '.state // empty' 2>/dev/null)" in
      red)
        log "$(printf '%s' "$base_state" | jq -r .line)"
        fixkey=$(printf '%s' "$base_state" | jq -r '(.repairs // [.repair_key]) | join(" ")') ;;
      green|none) ;;
      unknown) log "base state unknown on $BASE_BRANCH ($(printf '%s' "$base_state" | jq -r '.why // "unread"' 2>/dev/null)) — merging as before" ;;
      no_ci) log "base has no CI on $BASE_BRANCH ($(printf '%s' "$base_state" | jq -r '.why // "no run on its tip"' 2>/dev/null)) — merging as before; needs-you lists it" ;;
      *)
        unread=$(printf '%s' "$base_state" | jq -r '.why // empty' 2>/dev/null)
        log "base unreadable on $BASE_BRANCH (${unread:-base-red.mjs gave no state}) — holding merges until it can be read"
        unread=1 ;;
    esac
  else
    unread=1
    log "base unreadable on $BASE_BRANCH (base-red.mjs could not read it) — holding merges until it can be read"
  fi

  if [ -z "$ready" ]; then
    # A driver started on the wrong base lists nothing and would say only that, forever: name the batch
    # PRs open on any other base, so the mismatch shows in the log.
    elsewhere=""; [ -n "$BASE_ONLY" ] || elsewhere=$(PRS_BASE='' prs open </dev/null | awk -F'\t' -v b="$BASE_BRANCH" '$4 != b { printf "%s#%s (%s) on %s", s, $1, $3, $4; s = ", " }')
    if [ -n "$elsewhere" ]; then log "no ready batch PRs on $BASE_BRANCH, the only base this driver watches; batch PRs open on another base: $elsewhere"
    else log "no ready batch PRs"; fi
    offline_record
    [ -n "${MERGE_DRIVER_SEEN:-}" ] || busy_reset "$SEEN"
    idle_pause "$LOOP_MARK" loop "${DESK_EXITS_DIR:-$SD/no-exits}" "$SD/wake"; continue
  fi
  idle_reset; outcome 11

  # A missing self-hosted runner a §4 Required check needs, as any batch's health check recorded it in the
  # repo's runner.json (run-lists.mjs runnerFile), pauses every merge here (one no required check needs,
  # which that record marks `pauses: false` where it fails, holds only the PRs with a check queued on it, in try_pr) until a later check finds one online, or its last good read is
  # 30 minutes old (RUNNER_HOLD_MS).
  # The repo's state folder is the exits folder's parent (desk-env exitsDir, built on repoStateOf), so
  # this reads the file health.mjs writes whatever the state folder's path holds. desk_load_paths always
  # sets DESK_EXITS_DIR. A pause here reads no PR, so it keeps the offline-runner record as it stands.
  # It comes before a held base's pause, which backs off: every batch reads the same runner.json, so
  # while a runner is missing no batch's held base stretches the sweep's pause past 120s.
  runner_out=$(jq -r 'select(.ok == false and .pauses != false and (now - ((.checked // "") | sub("\\.[0-9]+Z$"; "Z") | fromdateiso8601? // 0)) < 1800) | .why // "a self-hosted runner is missing"' "$(dirname "$DESK_EXITS_DIR")/runner.json" 2>/dev/null)
  if [ -n "$runner_out" ]; then log "merges paused: $runner_out (health check; they resume once a runner is online)"; untried "merges are paused: $runner_out" "$ready"; offline_record --keep; pause 120; continue; fi
  # A loop that reads no PR (the base unreadable, or red with no repair ready) keeps the offline-runner
  # record live as it stands too, so its needs-you item does not lapse while those PRs go unread. It
  # waits as a busy loop does, backing off while the base's state and the tickets it holds are unchanged.
  if [ -n "$unread" ]; then untried "$BASE_BRANCH is unreadable, so every merge waits until it can be read" "$ready"; offline_record --keep; held_pause; continue; fi
  if [ -n "$fixkey" ]; then
    untried "$BASE_BRANCH is red, and only its repair merges until it is green" \
      "$(printf '%s\n' "$ready" | awk -F'\t' -v ks="$fixkey" 'BEGIN { n = split(ks, a, " "); for (i = 1; i <= n; i++) ok[a[i]] = 1 } !($2 in ok)')"
    ready=$(printf '%s\n' "$ready" | awk -F'\t' -v ks="$fixkey" 'BEGIN { n = split(ks, a, " "); for (i = 1; i <= n; i++) ok[a[i]] = 1 } $2 in ok')
    if [ -z "$ready" ]; then offline_record --keep; held_pause; continue; fi
  fi

  REPAIRS=$(repaired_prs "$(printf '%s\n' "$list" | cut -f1 | paste -sd ' ' -)" </dev/null)
  merged=""; CONFIRM_DUE=""; CONFIRM_PR=""; NEXT_PR=""; BASE_UPTODATE=""
  while IFS="$(printf '\t')" read -r n key kind; do
    [ -n "$n" ] || continue
    # stdin from /dev/null: nothing inside may eat the list this loop is reading.
    if try_pr "$n" "$key" "$kind" </dev/null; then merged=1; [ -n "$BASE_ONLY" ] || release_chain </dev/null; break; fi
    [ "$kind" != dependabot ] || dependabot_unreviewed "$n"
    stop_if_asked
  done <<EOF_READY
$ready
EOF_READY
  # The PRs after a merge wait for the next loop, which reads them at the new base.
  [ -z "$merged" ] || untried "#$n merged first; it is read again on the next loop" "$(printf '%s\n' "$ready" | awk -F'\t' -v m="$n" 'after; $1 == m { after = 1 }')"
  sync_turns; turn_settle "${merged:+$n}"
  # A merge ends the loop before the PRs after it are read, and a red base reads its repair alone, so
  # either adds what it read to the record rather than replacing it.
  if [ -n "$merged" ]; then offline_record --keep --drop "$n"
  elif [ -n "$fixkey" ]; then offline_record --keep
  else offline_record; fi
  # A merge or a green head confirming is a change: the busy pause starts from the first after it.
  if [ -z "${MERGE_DRIVER_ONE_LOOP:-}" ] && [ -n "$merged$CONFIRM_DUE" ]; then busy_reset "$SEEN"; fi
  if [ -n "$merged" ]; then outcome 10; pause 30
  elif [ -n "$CONFIRM_DUE" ]; then
    # A PR left confirming is looked at again as its hold ends, not after the full idle pause. In a
    # sweep the pause is the repo driver's, so the hold's end goes to it in MERGE_DRIVER_DUE.
    [ -z "${MERGE_DRIVER_DUE:-}" ] || echo "$CONFIRM_DUE" >> "$MERGE_DRIVER_DUE"
    left=$(hold_left "$CONFIRM_DUE")
    log "looking again in ${left}s, as #$CONFIRM_PR's confirmation hold ends"; pause "$left"
  # Every PR waiting: 120s, backing off while none changes (merge-driver-lib.sh busy_pause). A sweep's
  # loop leaves the pause to the sweep, which reads what each loop added to MERGE_DRIVER_SEEN.
  elif [ -n "${MERGE_DRIVER_ONE_LOOP:-}" ]; then pause 120
  else busy_pause "$SEEN" "$LOOP_MARK" "${DESK_EXITS_DIR:-$SD/no-exits}" "$SD/wake"; fi
done
