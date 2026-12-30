# desk-ticket Stage 7: PR

Read at the start of Stage 7, and no other stage's file with it. The config, the gates, "Ask or
take", the resume file and the red flags every stage shares are in `../SKILL.md`, already loaded;
a "below" here that this file does not hold points there. A fix while shepherding goes back
through Stage 4b: read its file again then.

| # | Stage | What happens |
|---|---|---|
| 7 | PR | **Invoke the `desk-pr` skill and follow it. Do not write the body from memory.** It owns the hygiene block, the permitted sections, the Testing-bullet standard, the before/after image table and the preview-build lease taken before opening and before every push. Ends with `gh pr create --repo <repo> --draft --base <default> --body-file` (that flag order; see `desk-pr`), then the image upload. **Then post the Stage 4b report to the new PR**, then, where config §3 permits, **undraft it, arm auto-merge and shepherd it until it merges**. See "Merging" below. |

**A ticket that is not a tracker key** (`desk-env ticket-kind <TICKET>` is not `tracker`, such as a
red-base repair `base-red-*`) adds `--label <label>` to that `gh pr create` where `desk-env
ticketless-label <TICKET>` prints one: §4 Ticketless PR label (`desk-env get ticketless-label`), so a
PR-title gate passes with no key. `desk-pr`'s *opening* has the rule; never park to ask about it.

## The DIFF REVIEW block (gate 3)

```
DIFF REVIEW — <recorded | awaiting approval>
files changed : <n>   (<list>)
commits ahead : <output of git log --oneline origin/<default>..HEAD>
artefacts     : <git status --porcelain, or "clean">
```

**Before any push, `git log --oneline origin/<default>..HEAD` must contain only your own commits for
this ticket.** If it contains anything else, do not push: report the stray SHAs and offer to
move your commits onto a clean branch off `origin/<default>`. This has happened: another session's
work went up attached to an unrelated ticket.

## Posting the self-review

With §4 Local review command (`desk-env review-cmd`) `none` there is no report to post: nothing is posted, and the PR's
Testing section says the branch had no local review (the Stage 4b skip).

**Posting the self-review (Stage 7).** Local reviews are posted to the PR so the code reviewer
(config §4 People) can merge faster. So, where config §3 `pr-self-review-comment` allows, the Stage 4b
report goes onto the PR as one `COMMENTED` review, immediately after `gh pr create --draft`:

```bash
node ~/.claude/desk/bin/review-post.mjs <n> --repo <repo> --body-file <report>
```

It posts from §4 Review account (`desk-env get review-account`, the login a repo's review gate may
count alone), setting its gh config directory itself, or with plain `gh` as §1 GitHub handle where
that row is `none` (`gh auth status` shows the active account). Never a `GH_TOKEN=…` prefix: no
harness rule matches a `VAR=value` form, and autopilot workers are refused it outright.

Where the review command defines markers, use them exactly. Open the body with its **local-review
marker**: that is what lets a later sweep tell a real review from the empty `COMMENTED` artefact
GitHub records every time you reply to an inline comment. The **second line is its verdict marker**
(the head SHA it reviewed and its counts), which a required check may read at the PR's current head.
**A later "fixed in `<sha>`" reply carries the command's reply marker instead, and no verdict**: it
posts at the new head, so giving it the review marker claims that head was reviewed when it was not.
**Never `--approve` or `--request-changes`.** A clean run posts too: absence of a review must mean
*not reviewed*, not *reviewed and clean*.

Stage 4b still runs **before** the PR exists, so this is a post of the report you already have: one
review pass per ticket, not two. The SHA and any `(same-vendor)` tag carry into the posted body
unchanged. If the head moved between 4b and the push (you fixed a finding, or rebased), re-run at
the pushed head rather than posting a report about a different commit. Never re-point an existing
marker's SHA at a new head.

**Counts never change at the same commit without a new run.** Never post a second verdict at a
SHA that already has one with different counts, and never edit the counts of one already posted.
A gate reads the last verdict at head, so a re-post that relabels findings is indistinguishable
from editing the result until it passes: a re-post that zeroes the deferred count with no code
change can clear a known P0. If a count is wrong, re-run the review at that head and post that run.
The one exception is a requirement gap the person accepted after the verdict posted (desk-review's
`phase-5-requirements.md`, *A gap the person accepted*): that round's results, with only the
accepted gaps moved out of `gaps`, re-posted at the same SHA. A relist try the autopilot pass sends
(desk-review's `phase-7-post.md`, *A review desk cannot read*) posts its round again too, as its
briefing says.

## Merging

**Merging (Stage 7).** A draft cannot merge, so a PR left drafted is a merge silently deferred. If
config §3 `pr-ready` and `pr-auto-merge` are both `yes` (auto-merge merges on green by itself, so it
also needs `pr-merge-green`), and §4 Repo merge settings (`desk-env get repo-merge-settings`) allow auto-merge, right after the
Stage 4b post (the method is §4 Merge method, `desk-env get merge-method`):

```bash
gh pr ready <n> && node ~/.claude/desk/bin/gate.mjs may-arm <n> && gh pr merge <n> --auto --<§4 Merge method> --match-head-commit <headRefOid>
```

**Never arm auto-merge while §4 Merge extra checks (`desk-env list merge-extra-checks`) names a
check.** GitHub's auto-merge waits only for the checks branch protection requires, so it merges past
an extra check still queued. `gate.mjs may-arm` in the command above refuses then (exit 3, naming the
check), after the undraft: never arm by another command. Say which extra check the merge waits
for, and leave the merge to the merge driver; with no driver running, merge it yourself (the pinned
command below) only once `node ~/.claude/desk/bin/gate.mjs pr <n> --repo <repo>` prints `.gate.state` `pass`, and quote its
`.gate.reasons` while it does not. Its `autoMergeHold` field says the same: when it is not null, never
arm.

**Never arm auto-merge on a batch's promotion or epic PR while its children are not all through.**
GitHub would merge the half-finished epic into the default branch once its required checks pass.
`gate.mjs may-arm <n>` refuses then too (exit 3, naming the open children), reading the batch's queue;
leave that PR to the merge driver and the batch, which disarms any auto-merge armed on it.

**Every merge is claimed and recorded** in the machine-wide merge log, so the merge driver and
another session never race one PR and who merged it is on record. Before merging or arming:
`node ~/.claude/desk/bin/merge-log.mjs claim <n> <head> --by "session <your session name>"`. When
it refuses (exit 11), do not merge or arm it, and report the line it printed. Where another desk
path already merged, armed or claimed the PR, that line names who did it and at which head; any
other refusal (a usage error, an unreadable repo) is not another merger, so do not say it is. After: `merge-log.mjs record <n> <head> --by
"session <your session name>" --event merged` (`armed` for auto-merge, `disarmed` when you turn it off, `failed` when gh refuses).
`merge-log.mjs show --pr <n>` says who did.

**Every merge and every arming is one hold of the merge lease**, the one the merge driver takes for
the repo and base, with the ticket ledger checked inside it, so a session never merges or arms a PR
another desk path already merged or armed. `desk-env lease mode merge` says how:

- **`off`**: merge or arm as before, with no lease and no ledger check. Run the `take` below
  all the same: in every mode it refuses (exit 3) a PR whose branch a run's claim still holds.
- **`shadow` or `on`**: before the claim, take the lease and the ledger check:

  ```bash
  node ~/.claude/desk/bin/merge-lease.mjs take <n> <headRefOid> --repo <repo> --base <the PR's base> --head <the PR's branch> --by "session <your session name>" --owner claude
  ```

  Give this call the Bash tool's longest timeout (600000 ms): on, it can wait four minutes for the
  lease, and a call the tool cuts off at its two-minute default never prints its line or its exit.
  It prints one JSON line, `{ lease, owner, mode, unreadable, lines }`: relay each of `lines`. On,
  while another holder has the lease it waits, and says on stderr who holds it: say you are waiting
  on that holder (the merge driver, where the label names `merge-driver`). In shadow it never waits:
  it takes the lease, and the lease log records a would-refuse naming you and the holder.
  - **Exit 0**: claim, merge or arm, record, then release the lease with
    `node ~/.claude/desk/bin/leases.mjs release <lease> --pid <owner>` (a null `lease`: nothing to
    release). A merge releases it after the `merged` record. Arming releases it once the arming call
    returns and `armed` is recorded: the hold makes the ledger check and the arming one decision, and
    does not serialise the merge GitHub makes later. Release it on every other path out of the hold
    too: a refused claim, a merge or arming gh refuses (after its `failed` record), or a stop for any
    other reason. A lease left held blocks every merge into that base until it lapses.
  - **Exit 3**: the ledger records the PR merged or armed for auto-merge by another desk path at this
    head, or a run's claim still holds its branch. Do not merge or arm it; report the line, which names that path.
  - **Exit 4**: the lease store (or the ledger, or the claims) cannot be read. Do not merge or arm; report that
    merges wait for the lease store, and that a person moves it aside with
    `desk-env lease reset --reason <why>`. Where the line names the claims instead, that command does
    nothing for them: report the file it names, which a person puts right. Where it says this process's
    clock disagrees with the computer's, the store is sound: report the clock, and reset nothing.
  - **Exit 75**: it gave up waiting. Do not merge; report who held the lease, and try again later.

Where the repo does not allow auto-merge, undrafting is the same and the merge is yours to make on
green under `pr-merge-green`, always pinned: `node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge &&
gh pr merge <n> --<§4 Merge method> --match-head-commit <the head SHA whose checks you read>`. The first
half refuses (exit 3) while the PR's clean review ran with no Codex seat in a repo Codex reviews, as
`may-arm <n>` does before arming: run `desk-review` on that head again and post it, and merge once Codex
has read it. Green is what `gate.mjs pr <n>` says, not
the required checks alone: it holds the merge while a §4 Merge extra check is unreported, queued,
running or skipped on that head, and names the check in `gate.reasons`. **A PR that touches a glob in §4 Merge
holds (`desk-env list merge-holds`) is never merged or armed by you**, whatever §3 grants: report it ready with the hold's reason
(the manual step the repo needs first) and let the user merge it with the pinned command above, not GitHub's button, which
merges a clean review that ran with no Codex seat: `may-arm` refuses it, and where it does, say so in the report. Then **shepherd it until it merges** rather than handing back at
"armed": the same rules the autopilot's merge driver follows, for one PR. If either row is `ask`,
ask; otherwise stop at the draft and report the link. Once it merges, and it was the last open PR on
the key, move the ticket to §4 Done state (`desk-env get done-state`) via `desk-jira` under §3 `jira-close-own-merged` (a
non-tracker ticket: nothing to move). **Then tell the batch**, whether the PR merged or the ticket
went to Done some other way: an autopilot batch may still hold the ticket parked, and would keep it
parked for good.

```bash
node ~/.claude/desk/bin/closeout.mjs <TICKET> --pr <n>          # or --how done, with no PR
```

It leaves a note for that batch's orchestrator, whose next pass records the ticket done, and prints
one line saying so. A ticket in no batch writes nothing and prints nothing, so say nothing about
queues. The orchestrator's own merge flow already records its merges (`queue.mjs merged`), so this
is for interactive sessions only.

**Once the ticket is in §4 Done state, close the GitHub issues it was filed for** (Jira only):

```bash
node ~/.claude/desk/bin/linked-issues.mjs <TICKET>
```

Each GitHub issue in this repo that the ticket's web links name is closed, with a comment naming
every ticket linking it and their merged PRs, once all of those tickets are done (§3
`gh-close-linked-issue`; short of `yes` it names the issue as ready to close instead). An issue
another ticket still holds open stays open. Relay each line it prints. A ticket with no such link
prints nothing. The merge driver runs this itself after its own move to Done.

**For an `issue-<n>` ticket (§4 Tracker, `desk-env get tracker`, `none`, or one from before it changed: `desk-env ticket-kind
<TICKET>` says `issue`), once the PR has merged, make sure its issue closed**:

```bash
node ~/.claude/desk/bin/issue-close.mjs issue-<n> --pr <pr>
```

The PR's `Closes #<n>` closes the issue at merge into the default branch. Where it did not (another
base, a squash that dropped the keyword), this closes it with a "Merged in #<pr>" comment (§3
`gh-issue-close`; short of `yes` it names the issue as ready to close instead). A follow step left
for later does not hold it open: it stays on needs-you. Relay the line it prints. The merge driver
runs this itself after its own merges.

- **Green is the config's one definition** (desk-config "Green", the same in `desk-autopilot`,
  `desk-clearance` and the merge driver): on the exact head commit being merged, every §4 Required
  checks entry (`desk-env list required-checks`) completed with success (a skipped one passes, as branch protection counts it); no other check failed, errored, timed out
  or is still queued or running, unless §4 Advisory checks (`desk-env list advisory-checks`) names it; and at least one check
  completed with success. Then merge pinned to that commit with `--match-head-commit`. With §4
  Branch protection (`desk-env get branch-protection`) `none`, nothing on GitHub stops a red merge, so the check is entirely yours.
  Read check state with `gh pr checks <n> --json name,state,bucket`, or `awk -F'\t'` on the plain
  output: it is tab-separated, and a check name carrying an emoji breaks whitespace splitting.
- **Wait for checks with `node ~/.claude/desk/bin/pr-watch.mjs checks <n>`** in the background, never
  a loop over `gh pr checks`. With mirror reads on it waits on the GitHub mirror and sends no GitHub
  call, reporting within seconds of the mirror seeing the checks finish; with the mirror down it polls
  every 60 seconds and says `mirror-degraded`. GitHub runs no checks on a PR that conflicts with its base, so such a
  loop never settles. The watch ends on that too, with a line `PR #<n> conflicts with <base>`: that
  is `DIRTY`, below, with three additions. Update onto the base the line names, which for a stacked
  PR is not `<default>`, by merge or rebase as §5 Repo instructions say. Re-run Stage 4's checks as
  well as Stage 4b. A conflict you cannot resolve without a call that is not yours stops: say why.
- **A review gate can fail on a fresh PR's first run when the review posts late.** Where a required
  check reads the posted verdict: CI typically runs only on open, reopen and push, so posting a review
  starts nothing. If the gate polls for the verdict briefly after the run starts, a review posted
  inside that window passes the same run. If the post missed it, wait for the whole run to reach
  `completed`, confirm the verdict's SHA is the head, then rerun it.
- **Red check: read why before acting.** Retrigger only a run that has reached `completed`, found by
  head SHA (`gh run rerun <id> --failed`, under §3 `ci-rerun`). Rerunning one in flight cancels it,
  and a fast loop starves the PR forever.
- **A red preview-deploy check is often the host's builder running out of memory** (exit 137), not
  the code. Where §4 Vercel (`desk-env list vercel`) is set and §3 `read-vercel` allows,
  `vercel inspect --logs <url> --scope <team slug from §4 Vercel>` first. Opening the PR, every push
  to it and a preview check's rerun each take the team's preview-build lease first: `desk-pr` §4
  *Before opening the PR, and before every push to it* (off: open and push as before; shadow: take
  it without waiting; on: wait for a unit, saying you wait on the preview build).
- **Disarm before any push to an armed PR**: `gh pr merge <n> --disable-auto`, recorded as `disarmed`.
  GitHub keeps auto-merge on across a push, so it can merge a head with no review yet, or one whose
  review ran with no Codex seat. Once the new head's review is posted, arm it again with the command
  under *Merging*, whose `may-arm` reads that review.
- **`DIRTY` merges nothing.** Merge `origin/<default>`, typecheck, then re-run Stage 4b at the new
  head and post it: a gate that matches the verdict against the exact head SHA reads nothing older.
- **A PR in conflict is never "nothing to push".** Before you finish Stage 7, resumed or not, read
  `gh pr view <n> --json mergeable,mergeStateStatus`. `CONFLICTING` or `DIRTY`: merge
  `origin/<default>` in, resolve, run the targeted suites, push, then finish. A conflict you cannot
  resolve is a park naming it and the files, never a DONE. A desk pass parks a Stage 7 DONE on a
  conflicting PR and sends it to a conflict fix try.
- **Human review feedback lands while armed** and §3 `merge-feedback-first` is `yes`:
  `gh pr merge <n> --disable-auto`, work it via `desk-review-response`, then re-arm.
- **Never `--admin`.** Any code change while shepherding gets the same diff record and self-review.

## Red flags at this stage — stop

- About to open a PR without having run Stage 4b (or stated its skip, where the command is `none`)
- About to post a verdict at a commit that already has one, with different counts
- Posting a review whose header does not state which agents actually ran, what refuted the
  findings, or that drops the SHA
- About to merge without `--match-head-commit`, or a PR under a §4 Merge holds glob
- About to finish with "nothing to push" while the PR reads `CONFLICTING`

## Rationalizations at this stage

| Excuse | Reality |
|--------|---------|
| "The deferred count was wrong, I'll re-post it corrected" | Changed counts need a new run. A re-post can clear a known P0 with no code change. |
| "No branch protection here, so a red check doesn't matter" | Protection `none` moves the rule from GitHub to you. Never merge red. |
| "It's green, the hold is just a formality" | A §4 Merge holds entry is a manual step the repo needs before merging. Report it; the user merges. |

## Common mistakes at this stage

| Mistake | Consequence |
|---|---|
| Writing the PR body from memory instead of invoking `desk-pr` | The PR can ship with no before/after table and a section the convention forbids. The sibling skills own their stages: `desk-pr` for Stage 7, `desk-jira` for Stage 8, `desk-review-response` for review replies. Recalling the gist of one is not following it: working 72 review comments "in its spirit" dropped the assess-first table and the reply voice. |
| Leaving a PR in draft once review is clean | A draft cannot merge; the merge is silently deferred |
