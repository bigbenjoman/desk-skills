# desk-autopilot: feature mode

Part of desk-autopilot, read only for an epic batch, when `plan-batch` prints `FEATURE MODE — on` or
puts `feature_plan` in `needs_person`; a batch with no epic never needs it. It binds exactly as the
core `SKILL.md` does. Where it says "above" or "below" of something this file does not hold, or cites
a section in *italics* it does not hold, that is in the core or in the file the core's reference
table names.

### Feature mode

A feature-mode batch is the epic's own batch, so every command below passes `--batch <EPIC>`
(*An epic as a batch*).

Children of one epic that share a schema or contract build it in parallel and collide, and nothing
tests the epic's criteria until the last one merges. So an epic gets feature mode when **all** of
these hold: the batch has a base (*A batch that targets a feature branch*), config §4 Acceptance
specs names the spec directory and a command taking `{ids}`, and the epic has numbered criteria
(its DoD ids, else its AC ids, which `expand-parent.mjs` records in `expansion.json`). `plan-batch`
prints `FEATURE MODE — on` or `— off: <why>` for every epic batch; an ordinary batch says nothing.

**Stage 2: draft it.** On, with no plan yet, `plan-batch` puts a `feature_plan` entry on the epic in
`needs_person`. Draft two things into `<state>/feature.json`, then re-run `plan-batch`:

```json
{"epic": "ABC-900", "spine": null,
 "draft": "<the spine ticket, as it would be filed: one strict expected-fail spec per criterion id, titled with the id, plus the shared contracts the children need>",
 "owners": {"DoD1": "ABC-901", "DoD2": "ABC-903"},
 "contributors": {"DoD2": ["ABC-902"]},
 "untestable": {"DoD3": {"why": "about Jira state, not code"}}}
```

- **The spine** is a dedicated ticket, drafted in desk-jira's ticket template; nothing is filed yet.
  Its first line is the summary, then `Name: value` header lines, then the body. An epic admitted with
  no session files from the headers and keeps them out of the description: `Type:` (a Story when left
  out), `Blocks:` (a link from the spine to each key, under §3 `jira-edit`), and a line for each §4
  Required fields field and the §4 Size field, by its id or Jira name. Any other `Name: text` line stays
  in the body. A field with no value is asked for in the plan, and no start files the spine until an edit
  gives it.
- **One owner per criterion**: the child whose PR makes that criterion's spec pass. Where several
  children contribute, the owner is the one that completes it, and the rest go under `contributors`:
  `plan-batch` holds the owner behind each of them.
- **A criterion that cannot be written as a test** (for example "all children Done") goes under
  `untestable` with why. `plan-batch` asks whether to leave it to the close-out check; on a yes,
  set its `close_out` to `true`.

The plan prints the draft and one row per criterion id with its owner; a criterion with no owner, an
owner or contributor the batch does not build, an id the epic does not have, or owners and
contributors that hold each other in a cycle, is a question on the epic. Put the draft, the table and those questions to the person at Stage 3.

**Stage 3: approved.** File the spine under the epic through `desk-jira`'s gate (`create … parent=<EPIC>`),
triage it (fetch as at Stage 1, `triage.sh <SPINE> --batch <EPIC>`), set `"spine": "<SPINE>"` in `feature.json`,
and seed the queue with the spine named among the children:
`AUTOPILOT_WRITE_QUEUE=1 plan-batch.mjs <SPINE> <children…> --batch <EPIC>`. The spine is seeded first and runnable,
and every other child is held behind it (`held by orchestrator: blocked by <SPINE> (feature spine)`),
so nothing else spawns until its PR merges. Pass the printed `--deps` to the merge driver as usual.

- `plan-batch` **refuses to seed** while feature mode is on and the spine is not filed and planned,
  or the owner table still has questions: seeded early, the children would start with nothing held.
- **A spine that triage parks** (lane C or D, or size L or XL) stops feature mode for the batch:
  the plan says so, and the children are planned as an ordinary epic batch. Report it; the person
  decides whether to work the spine interactively first.

**When the spine finishes: the person approves its specs.** Seeding records the spine and the
criterion ids it owes a spec for on the queue (`spine`, `spine_ids`: every criterion not left to the
close-out check). When the spine's worker is done, `pass.mjs` reads the specs its branch changed
under the §4 Acceptance specs directory and checks one spec per id, titled with the id, each strict
expected-fail (`test.fail`, `it.fails`, `test.failing`, `@pytest.mark.xfail(strict=True)`). The
spine is never left done: it parks, and its PR stays draft.

- **`spine awaiting approval`**: the check passed. `WAITING ON YOU` carries `SPINE APPROVAL`, the
  children held behind it show as `WAITING ON APPROVAL` (never `STUCK`), the batch is not idle, and
  the pass exits 11. Put the specs to the person: do they mean what the criteria say? **Review them
  first**, because a page of specs hides the one that tests the wrong thing:
  1. `node ~/.claude/desk/bin/spine-review.mjs brief <SPINE> --batch <EPIC>` prints the reviewer's prompt: every
     spec titled with a criterion id, its criterion and its file.
  2. Run Mira (`mira-playwright-expert`) with your own Agent call, read-only, on that prompt. It
     reports, per spec, a criterion clause the spec does not assert, two specs that contradict, a spec
     coupled to an internal module path, and an expected failure that would come from something other
     than the assertion (an import error, a typo). It changes no spec. Save its final text to
     `<state>/spine-review-<SPINE>.txt` and check `git -C <its worktree> status --porcelain` is clean. <!-- prose-ok: you save this file; no code builds its path -->
  3. `node ~/.claude/desk/bin/spine-review.mjs questions <SPINE> <the file saved in step 2> --batch <EPIC>`
     prints one question per spec, each with its criterion, its file and the findings for it. A
     reviewer that failed or returned nothing (leave the file off) makes every question say its spec
     was not reviewed; never present those as clean. Findings naming no reviewed spec come back as
     `unmatched`: show them too.
  4. Ask them as `AskUserQuestion` carousels (*Asking*), one question per spec, its `question`
     text verbatim, options approve or send back. Every spec approved: approve the spine. Any sent
     back: reject it with every spec's note in one.
  - Approved: `queue.mjs approve <SPINE> --batch <EPIC>`. The spine is done, its PR leaves draft (§3 `pr-ready`;
    otherwise it tells you to undraft it), and it merges under the batch's merge rules: the merge
    driver where §3 `autopilot-merge` and `pr-merge-green` are `yes` or the batch approved merging at
    Stage 3, else each pass says
    `SPINE APPROVED — merge PR #<n>` until the person merges it. Once it merges, the children are
    released as any hold is, and spawn on a later pass. The driver releases nothing behind a spine
    that was never approved, even if its PR merged, while the spine is still parked for approval. A
    spine the person merged themselves, which the queue records done with its merge, releases what it
    holds as an approved one does: the driver never merges an unapproved spine, so that merge was theirs.
  - Rejected: `queue.mjs reject <SPINE> "<their note>" --batch <EPIC>`. The note goes into the spine's briefing as
    a binding answer, and the spine is requeued for a new worker on the same branch and PR. Nothing
    is released.
- **`spine specs incomplete: <problems>`**: an id with no spec, or a spec not marked strict
  expected-fail, each named. `approve` refuses it; send it back with what to fix,
  `queue.mjs reject <SPINE> "<note>" --batch <EPIC>`. Its children wait on it, as above.

**Each child makes the specs it owns pass, and leaves the others alone.** Seeding records the owner
table on the queue too (`owners`, `{<id>: <KEY>}`). A child that owns criteria gets a section in its
briefing, `Acceptance specs you own`, naming each owned spec (its title and file on the base) and
telling it to remove its expected-fail marker and make it pass, changing no other. When its worker
is done, `pass.mjs` checks the branch and, only once the markers are clean, runs the §4 Acceptance
specs command once for each id the child owns, and for no other, in its worktree under the test lock
(the base gate runs them all). A clean check leaves the child done, as for any ticket. Otherwise it parks
`acceptance specs not done: <problems>`, its PR stays draft, and the check is on the ticket as
`spec_check`. The problems it names:

- an owned id with no spec titled with it, or an owned spec still marked expected-fail (strict or
  not) or skipped;
- an owned spec failing when run (the spec, the command and the tail of its output);
- a spec another child owns that the branch added, removed or changed, with that spec's owner.

**Only the batch's own specs count.** Epics share the acceptance directory, and their criterion ids
repeat (every epic has a `DoD5`). So a child's specs, its briefing and the base gate's are the files
under the directory that the batch base changed against §0 Default branch, plus any the child's
branch changed. An earlier epic's spec titled with the same id is never held against a child and is
never run. Each run takes only its id's files, which replace the spec directory where the §4
command names it, or `{files}` where the command has that. A command naming neither runs as
configured. Where the base changed nothing under the directory, every spec there counts, as before.

Send it back with what to fix: `answer.mjs <KEY> "<note>" --batch <EPIC>`, then `queue.mjs requeue <KEY> --batch <EPIC>`. A child
that owns nothing runs as any batch ticket does.

`answer.mjs` still never un-parks: approving is the orchestrator's decision, made on the person's
word.

**The promotion PR opens as the batch starts.** On its first pass, a feature-mode batch opens a
draft PR from the base to §0 Default branch, titled with the epic key, and records it on the queue as
`promotion`. GitHub opens no PR between branches with nothing between them, so a base with no
commits beyond the default branch first gets one empty commit, pushed under §3 `batch-base-push`;
opening the PR is §3 `pr-open`. It is tried once: a refused push, the rows, or a failed
`gh pr create` opens nothing, the report names why under `WAITING ON YOU`, and the batch carries on.
Opened by hand later, record it with `queue.mjs set-batch promotion.pr=<n> --batch <EPIC>` so the gate can mark
it ready. **Once the person merges it while children are still to merge into the base**, the next
pass opens the next one the same way, titled with its slice (`(slice 2)`), records it as `promotion`
with `slice`, `since` (the merge time the next slice counts from) and `merged` (the earlier promotion
PRs), and writes the ledger comment afresh on it. A batch whose every child had merged into the base
before that promotion merged opens no further one.

**The promotion PR carries the batch's ledger.** One comment on it, which only the autopilot writes,
holds a table with one row per child (key, state, PR link, and the model its worker ran on) between
`<!-- desk-autopilot:ledger -->` and `<!-- desk-autopilot:ledger-end -->`, so the feature can be
followed from GitHub. `pass.mjs` finds that comment by its opening marker (one you wrote, not a
reply quoting it), creates it once if it is missing and edits it in place whenever a row changes, a
child merging into the base included, under §3 `pr-edit`. It records what it wrote as
`promotion.ledger` so an unchanged ledger is not written again. The PR body is never read or
written for the ledger, so nothing the person writes there is overwritten; edits to the ledger
comment itself are. Comments that cannot be read or written (or the row not granted) are reported
as `ledger not updated`, the batch carries on, and the next pass tries again.

**The base gate checks the base before the promotion PR leaves draft, a slice at a time.** A
feature-mode batch promotes in steps rather than once at the end, so each promotion PR carries 5–10
children. `pass.mjs` starts the gate on a **slice**:

- when §3b "Promotion slice size (children)" (unset is 8; 5 to 10) of children have merged into the
  base since the last promotion PR merged and since the last gate, whatever the other children are
  doing (queued, running, open, parked or failed);
- when a child labelled `milestone` in the tracker merges (ticket-facts records its labels), whatever
  the count;
- when every child has merged: the last slice, which the epic close-out follows.

The report names the slice (`slice 2: 8 of 23 children`). A parked or failed child does not stop a
slice: the report lists it as `not in this slice`, and it still stops the last slice and the
close-out. Until a slice is due, the report says how many more children it waits for. Otherwise, at
the end of the batch:

- A child parked or failed: the last slice does not run. `WAITING ON YOU` carries `BASE GATE: not run`
  with each such child, and a promotion PR no slice has passed stays draft.
- A child that finished with no PR, or whose PR was closed without merging: the gate does not run,
  and `WAITING ON YOU` names it to requeue or drop.
- A child's PR still open: the gate waits for it (under `WAITING ON YOU` when no merge driver is
  running), and the batch is not idle.
- A slice due: the pass starts `base-gate.mjs` in the background (it can
  outlast one pass) and reports `BASE GATE: started`. The batch is not idle while it runs, and while it
  runs in the base worktree the pass leaves that worktree alone (no sync, no baseline): new children
  branch from origin's base as it stands. In the
  base worktree the gate merges §0 Default branch in, runs §4 Install, the §4 Acceptance specs
  command once for each criterion id (the spine's, and any other a spec there is titled with), and
  §4 Typecheck, Lint and Unit tests (Jest and
  Vitest capped at §3b's test cap), each under its lock. Where §4 Related lint is set, the lint is that
  command on the files the batch changed, or Lint in full when one of them is a lockfile or lint
  config. It waits for memory beside the workers first (`concurrency-and-memory.md`), the log naming
  who holds it. Its result is the queue's `gate`, and its
  output is `<state>/logs/base-gate.log`.
- **Passed** (every spec and check passed, no spec under the acceptance directory is still
  marked expected-fail or skipped, and none of the promotion PR's own §4 Required checks is red, its
  review gates, the §4 State checks and desk-review verdict, set aside while it is a draft, since
  they pass only once it leaves draft): the promotion PR is marked ready (§3 `pr-ready`; otherwise
  `WAITING ON YOU` says to undraft it) and the report gives its link. Merging it is the person's,
  by the command the report gives with it, which refuses while Codex has still to read its head.
  Only the last slice's pass offers the `close-out:` line. Once a child no gate has covered merges
  into the base, the pass puts the PR back in draft (`gh pr ready --undo`), whoever undrafted it,
  until the next slice's gate passes, so a ready PR never holds an untested child. A refused undo is
  under `WAITING ON YOU` and tried again each pass.
- **Failed**: each failure is under `WAITING ON YOU` and the PR stays draft (put back, as above, if
  it had left draft), while children keep
  spawning and merging into the base. The fix goes onto the base; the gate runs again on the first
  pass after the base moves (or at once after `queue.mjs set-batch gate=null --batch <EPIC>`). A gate that failed
  only because merging §0 Default branch in conflicted is not yours: the pass hands the conflict to
  the base's conflict fix worker (`feature-branch.md`), the gate waits while it runs, and the conflict
  reaches `WAITING ON YOU` only once that worker may not take it or its tries are spent.

**A red promotion PR gets check tries before it comes to you.** Once the promotion PR is out of draft,
or every child is through, a check that fails on it (§4 State checks aside: no change on the base
clears those) sends a check try to the base worktree, as a child PR's red check sends a fix try. It is
a task worker under `base-<branch>`, recorded on `base_fix` as a try of kind `checks`, and it fixes
what fails on the base and pushes it. A draft still waiting on children gets one only for a check that
also holds a child's PR as red on the base, and that no `base-red-*` repair ticket has; its other red
checks may be red only for the work still to come. It gets two tries per promotion PR, one per head. What a try commits and
does not push is kept on a ref and dropped from the worktree, so the next sync is not refused. While a
try, or that repair ticket, is running or due, and until its checks have run again at the head it pushed (six hours at most), the queue holds
`promotion.repair`, and `/desk-needs-you` lists neither the base nor a child's PR held only on those
checks. A try that cannot start for what only you clear is listed, with why. After two tries, or a try that left the head where it was, or at once where §3
`standing-base-push` (or `batch-base-push` while that row is unset) does not
let a worker push the base, the PR is recorded as `promotion.red`. It goes under `WAITING ON YOU`, and
`/desk-needs-you` lists it as a `promotion:<n>` item, naming the failing checks, what the last try
did and the children's PRs held on them, ranked above the follow items that wait on it. The next pass that finds it green, merged or
closed clears it (it stands while its checks run again, six hours at most), and while it is red or being repaired the batch is not idle. Once the checks pass on
the base, the pass updates each held child from it.

**Every open promotion PR has one recorded owner and next step.** Each merge driver loop writes
`promotion.owner` on the queue (`promotion-owner.mjs`): the owner, the next step and since when the
owner, step or head last changed. A feature batch's promotion PR is the driver's own. It syncs the
base once the base has gone more than half of §3b Promotion lag cap (hours) without the default
branch's head, under the base-sync lock the pass and base gate also take, and as the base's repair
caller (`DESK_EXIT_KEY` `base-<base>`) for any test lock the sync takes. It leaves a sync that
conflicts to the base's conflict-fix worker, which merges and never force-pushes, and keeps that as
the next step while the base still lags. And it takes the PR out of draft once the PR is green and the
base gate passed at its head (§3 `pr-ready`), reading its checks and undrafting it as the base gate
does. While a child has not merged into the base, it turns off an auto-merge armed on the PR (one line
in its log says why and names the children), since GitHub would merge it once its required checks pass;
once every child is through, it leaves one alone. An epic PR is the pass's, and the driver only records
it (as its merger, it disarms an auto-merge armed on one held for its children, whatever the mode). If a step that is the owner's to take
does not move for 24 hours, `/desk-needs-you` lists it as one `promotion-owner:<n>` item naming the
owner and the step, unless the PR already has a `promotion:<n>` item. The driver clears the record
once the PR merges or closes. §3b Promotion owner sets the mode: `off` clears any record and does
nothing else; `shadow` (the default) records the owner and logs each step it would take, but takes
none and raises no item, apart from the auto-merge disarm, which it takes as `on` does; `on` takes the steps.

**A green promotion PR merges without a hand merge only where §3b Promotion merge is `yes`.** Unset or
`no`, a person merges it, as before. At `yes`, under Promotion owner `on`, the driver merges it once it
is out of draft and green, on the merge path every merge takes (desk's green, §4 Merge holds, the
merged-tree check, the merge grant and lease), always with `gh pr merge --merge --match-head-commit
<head>`, its target read again just before. A promotion whose children carried §4 Merge holds into the
base stays the person's. Into the default branch with §4 Main deploys production `no`, the row is the
grant. Anywhere else, it merges only on the person's approval: `node
~/.claude/desk/bin/promotion-owner.mjs approve <pr> <head> <target> --batch <EPIC>`, as the needs-you
item gives it, records them as the batch's `promotion_approval` only while the
PR is still at that head and target, and the driver merges only while both still match. An approval at
another head or target is void, so it can never merge a commit the person did not see.
`/desk-needs-you` lists one `promotion-approve:<n>@<head>` item from the moment the step waits on the
person, naming a void approval where there was one, and its key moves with the head, so a push asks
again. Under the row `yes`, an epic batch's epic PR takes the same grant before it merges.
