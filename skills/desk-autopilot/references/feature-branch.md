# desk-autopilot: a batch that targets a feature branch

Part of desk-autopilot, read at Stage 0 when the batch targets a feature branch (`set-batch base=`,
or the queue shows a `base`). It binds exactly as the core `SKILL.md` does. Where it says "above" or
"below" of something this file does not hold, or cites a section in *italics* it does not hold, that
is in the core or in the file the core's reference table names.

## A batch that targets a feature branch

Some work ships as one merge from a long-lived branch (a release with no feature flag), so its PRs
must base on that branch, not on §0 Default branch. Set it once per batch, **after `init` and before
triage**:

```bash
node ~/.claude/desk/bin/queue.mjs set-batch base=feat/<branch>   # base= clears it; init clears it too
```

An epic's batch is the exception: `batch.mjs start` sets its base when it makes the batch, and the
standing batch's queue is not touched (*An epic as a batch*).

- It refuses a branch that is not on origin, and any production branch. Push the branch first.
- `pass.mjs`, `triage.sh` and `merge-driver.sh` export it as `DESK_DEFAULT_BRANCH`. Worktrees then
  branch from it, workers rebase onto it and open their PRs against it (their system prompt names
  it), and the merge driver merges only PRs based on it.
- Interactive sessions in the same repo never read the queue, so they keep §0 Default branch.
- `queue.mjs render` (an epic's batch: `queue.mjs render --batch <EPIC>`) shows `base <branch>`.
  Say it in the Stage 2 report.

**Check before the first spawn that CI runs on PRs into that branch.** A workflow filtered to
`branches: [<default>]` reports nothing on such a PR, so every required check reads "has not
reported" and nothing ever merges.

**`pass.mjs` keeps the base current; do not merge into it by hand.** Every pass makes sure the base
has its own worktree, `<§2 Worktrees directory>/base-<branch>` (a plain `git worktree add`, no
database or env files), on a detached HEAD at origin's base, so the primary checkout or another
worktree having the branch checked out is left as it is and blocks nothing. Before a pass that will
spawn, a pass that opens the promotion or epic PR (the next slice's too, once the last has merged),
while a child PR's required check waits on the base or the epic PR is open, and while a conflict fix
is recorded or a sync that did not land waits to be tried again, it merges §0 Default
branch into the base there as a merge commit (never a rebase, so running workers' bases stay valid)
and pushes it, and the report says how many commits came in. A base that is only behind §0 Default
branch syncs at most every 4 hours (`AUTOPILOT_BASE_SYNC_HOURS` overrides the number; 0 syncs it on
every pass), or at once once it is more commits behind than it may lag (below); until then the
report's base line says the sync is deferred and when it next syncs. A sync that is due waits while the
batch's own promotion or epic PR is open, merges cleanly into §0 Default branch and has its checks
queued, running or passed at its head, since the push would cancel that run: the report says until when,
which is 60 minutes after that head was pushed. Tickets still start from the base as it stands, up to the
lag it may have (below). A conflict, checks that were all skipped (a draft's), a failed or cancelled §4 Required check, a merge that failed §4 Merged-tree check at that head, or a branch protection that
needs the PR up to date syncs it as before. The base gate syncs the base itself before it checks it. A park recorded as `base contains <§0 Default branch>` is checked after that
sync, so the pass that syncs the base requeues it (and lifts any not-now on it); one whose sync could
not run stays parked, its line under `clears-when:` saying why. A push refused as non-fast-forward (the merge
driver just merged into the base) is fetched, merged again and retried once. A base missing on
origin whose last known head is already in §0 Default branch (a promotion PR from it merged, and
delete-branch-on-merge removed it) is pushed back at §0 Default branch's head, and the report says
so; one whose last known head is not in §0 Default branch is never recreated, and holds every spawn
with that head named. A missing base holds spawns in any mode until it is back. Pushing is config §3
`batch-base-push`: unset or `ask` is one approval per batch, so ask it at Stage 3 and run passes with
`AUTOPILOT_BASE_PUSH_APPROVED=1`. A sync that cannot run pushes nothing and goes under `WAITING ON
YOU` with its reason: a conflict (its files listed; resolve it in the base worktree and push with
`git push origin HEAD:refs/heads/<branch>`), a refused push, the row, or a base worktree that could
not be made (its path holds something else). In feature mode that pass spawns nothing. Otherwise
spawning carries on from the base as it stands while it is at most 20 commits behind §0 Default branch
(`AUTOPILOT_BASE_BEHIND_MAX` overrides the number), and past that the pass spawns nothing, saying how
far behind the base is; tickets already running carry on, and spawns resume once a sync lands. A
lag the pass cannot count (a base ref never fetched) holds nothing and is reported as not read. A
sync left to a conflict fix try holds the same way. Feature mode here is the decision `plan-batch`
recorded on the queue when it seeded (`feature`), not whatever `feature.json` names.

**Under §3b "Feature main first"** (unset is `off`), in any mode,
a base still more than those 20 commits behind after the pass's sync step (the base gate ran, or the
sync waits for the preview-build slot) starts no new ticket until it syncs, at `on`; and each file
the base's sync conflicted on at two base heads within 14 days (`conflicts.jsonl`, `desk/bin/conflict-record.mjs`
`repeatBaseConflicts`) is one `WAITING ON YOU` item naming it and recommending that the batch's change
to it land on §0 Default branch first. At `shadow` the item is said and the hold is only reported.
`plan-batch`'s side of the row is in `order-and-holds.md`.

**A conflict goes to a conflict fix worker before it comes to you** (`base-fix.mjs`), where §3
`pr-conflict-unreviewed` is `yes`: the base is merged work no reviewer has read as one change. The
pass starts a task worker in the base worktree, under the id `base-<branch>` with its ticket file in
`$DESK_STATE/tickets/`, and it merges §0 Default branch in (a merge, never a rebase or a force push),
resolves the files git lists, verifies the merged tree and pushes the base under the same
`batch-base-push` grant. It takes a worker slot, within the batch's worker count and the machine
budget, and every batch counts it and its port as a running worker's. A session still live after its
worker parked or finished is stopped, as is one quiet for six passes (wedged); either ends the try.
One that reaches a usage limit is never stopped or failed for it: it is paused, and resumed in its
own session as the same try once the limit lifts (its reset passes, or, for a limit naming no reset,
a probe call succeeds; a known reset is never probed before it), as a
ticket's worker is. It is never switched to another login mid-session. Once its session has ended at
the limit on a login new work has moved off (the repo's subscription changed), the try ends spending none, and
a new try starts on the login new work starts on: an epic PR review or promotion check try at the same
head, which the ended try does not count as tried. A preflight the limit refuses spends no try and holds the batch. It
wants its slot under the repo's shared §3b cap even with no ticket to spawn. A try that is due and does
not start (no room, a held lock, no login, or a spawn that failed or was refused) spends no try either:
it is kept as `base_fix.start`, the next pass tries again, and `desk-q` notes a fix that has waited 3
passes, and why. After 3 failed or refused spawns the conflict is yours, as a `/desk-needs-you` item
naming the batch, the files and the last reason. The maintenance
window drains it, and stops it at its limit, as any worker, and it resumes as the same try once the
window is done; either resume waits while anything holds spawns. While it runs the pass leaves the base worktree
alone (no sync, no baseline, no base gate) and, in feature mode, still spawns nothing else. The next
pass that syncs the base clean says so and clears the tries, kept on the queue as `base_fix`. A base
gets two tries, one per head of the base, as a PR in conflict does: after two, or a try that left
the base where it was, or with the row not `yes` or no `batch-base-push` grant (a worker that could
not push would only park), the conflict goes under `WAITING ON YOU`, naming
its files and what the last try did (parked, finished, or no marker); resolve it in the base
worktree and push.

Where §4 Merged-tree check is set, the sync runs it after a clean merge and before the push. A failure
is handled as a conflict is: nothing is pushed and a base fix worker gets the check's output, briefed
to move the base's own changes (two migrations with one revision number, say) after the default
branch's. When its tries are spent, `WAITING ON YOU` quotes that output and says nothing was pushed.
A conflict fix worker runs the same check on its merged tree before it pushes, since the next sync
finds nothing to merge and never reaches it.

**Baseline checks (config §4 "Baseline checks" `on`).** Once the sync is done, and only when the
base has moved since the last record, the pass runs §4 Install, Typecheck and Lint in the base
worktree and records their errors in `<state>/baseline.json`. The report says
`baseline: recorded <base> at <sha>: typecheck <n> error(s) · lint <n> error(s)`, or names a check
whose output it could not read (workers run that one in full). Where §4 Related lint is set and the
last record is of the same base, it lints only the files changed since and merges them into that
record; a lockfile or lint config change, or a record it cannot read, lints in full. The lint first
reserves memory as a worker does (`concurrency-and-memory.md`). With no room within 30 seconds the
report says `baseline: deferred`, naming who holds the memory, workers run the full checks, and a
later pass records it. Each worker's briefing then carries a
`Baseline checks` section telling it to check with `desk-env baseline typecheck|lint`, which fails
only on errors its branch adds. A base that cannot be recorded (a dirty base worktree, a failed
install) goes under `WAITING ON YOU` and leaves no baseline, so workers run the full checks. CI and
the pre-push hook do not read the baseline.
