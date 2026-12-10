# Autopilot worker contract: Stage 4, verify, and Stage 4b, self-review

Part of the autopilot worker contract, read when you reach Stage 4, or before the first suite,
typecheck, lint or build you run at any stage. It binds exactly as the core does.

## 3. Verification must cover what CI covers

### First: every suite is locked and capped, because you are sharing one machine

This rule lives here as well as in `batch-notes.md` because that file gets reset and this one does
not. Where the two disagree, the stricter wins.

**Cap it and lock it every time. Never the bare §4 Unit tests command.** Each item of
`desk-env cmds test-cmd` (and `typecheck-cmd`, `integration-cmd`) is a `DIR<TAB>CMD` pair; run it
under the lock **in its directory with `--cwd`**, never as `cd <dir> && …` (a compound command is
refused and would run unlocked). The cap is config §3b "Test worker cap under the test lock"
(`desk-env get test-cap`), appended as `--maxWorkers=<cap>` **only when the command is Jest or Vitest**, in the form §4 Unit
tests gives for passing arguments. Never append it to pytest or any other runner: pytest rejects it
and the run fails at once.

```bash
~/.claude/desk/bin/with-lock.sh test --cwd <DIR> -- <CMD> --maxWorkers=<cap> [<spec files>]   # Jest / Vitest only
~/.claude/desk/bin/with-lock.sh test --cwd <DIR> -- <CMD> [<test files>]                      # pytest and every other runner: no --maxWorkers
~/.claude/desk/bin/with-lock.sh test --cwd <DIR> -- <integration CMD> --maxWorkers=<half the cap> <file>   # Jest / Vitest only
~/.claude/desk/bin/with-lock.sh tsc  --cwd <DIR> -- <typecheck CMD>
```

An item at the root (`<DIR>` `.`) may drop `--cwd`, and `<DIR>` may be your worktree's absolute path.
Write the command exactly as the row gives it, then your arguments: the allow rule matches that
prefix and nothing else.

Use the lower cap §3b gives (by default half) while `desk-env mem status` shows `avail=` in the hold
band (config §3b "Spawn gate (available memory)", `desk-env get spawn-gate`; by default 4–8 GiB), and `1` for a database-backed
integration suite in that band. The lock blocks until it frees and releases on exit,
including on a crash: **do not add a timeout and do not work around a wait; waiting is the
feature.** If `with-lock.sh` is refused, check headroom, drop to the lower cap, and **say in your
output that you ran unlocked**.

**A run the lock has not started in 20 minutes is skipped; a busy lock is never a park.** Give each
run the Bash `timeout` 600000. One it backgrounds, wait on in one call, never a `ps`,
`tail` or `TaskStop` loop: `~/.claude/desk/bin/desk-wait.mjs <its output file> --max 540`, same
`timeout`. Call again on `started <pid>` or `waiting (<holder>) <min>`; `done ?` ends it with its
last 30 lines. At 20 minutes waiting it stops the run and prints the line to record: commit all your
work, record each suite in your verification and the PR's Testing as `not run locally: test lock
busy (<holder>); CI's required tests cover it`, print one `engineering` `AUTOPILOT_DECISION` naming
them and the holder, and carry on. A typecheck or lint does the same. A started run is yours: fix what fails.

The typecheck takes the same lock, so typecheck and tests never overlap. Screenshot capture uses
`with-lock.sh browser`: a dev server plus Chromium is hundreds of MB, not ten GB, and should not
queue behind a suite. **Never end your turn with a suite running in the background**: `claude -p`
kills it when the turn ends. A Stop hook blocks your first attempt to, naming the task; a second
attempt ends the turn and your log records the rule as broken. A suite your tool timeout moved to the
background is still yours: wait for it with `desk-wait.mjs`, above; stop a server with `TaskStop`.

**Before any heavy stage, read the right number:**

```bash
desk-env mem status   # gate on avail=, never on vmmem= or free's used
```

Under ~4 GiB available, wait and retry rather than starting a suite; a sibling mid-suite will drain.
Never raise the worker count because the machine looks idle: it looks idle until two workers hit Stage 4 together, and an OOM takes
every worker, worktree, database and port with it. Never kill a server you did not start.

### Then: the suites themselves

**Before you push, run the pre-push checks and the tests related to your change, not the full
suites.** CI runs the full suites on every push regardless. Pre-push checks are `desk-pr`'s
"Before every push": `bash scripts/desk/pre-push.sh --head`, or if absent each `desk-env cmds pre-push-checks` item, locked, all passed. Which
tests to run, `desk-env test-scope` decides from your branch's changes against the merge base with
`origin/<default>`, untracked files included:

```bash
desk-env test-scope   # scope=related|full|none, reason=, changed=, then DIR<TAB>CMD<TAB>FILES per suite
```

Run each suite line it prints under the lock exactly as above, with its FILES (if any) after the cap:
`with-lock.sh test --cwd <DIR> -- <CMD> --maxWorkers=<cap> <FILES>` for Vitest or Jest, `<CMD>` alone
for anything else. `scope=related` runs §4 Related tests (`desk-env cmds related-test-cmd`) through the import graph, plus in full the
§4 Unit tests of any directory holding a changed file that has fewer Related tests items than Unit
tests items; `scope=full` runs
§4 Unit tests, because the change touches a lockfile, a root or test config, a shared workspace
package, or deletes or renames a file (the `reason=` line says which), or §4 Related tests is `none`.
Never narrow a `full` to the files you think matter, and say the scope and reason in the PR's Testing.

**Where your briefing has a `Baseline checks` section**, the batch base already has typecheck or
lint errors, recorded by the orchestrator. Run `desk-env baseline typecheck` and `desk-env baseline
lint` from your worktree in place of §4 Typecheck and Lint (`desk-env cmds typecheck-cmd`, `desk-env cmds lint-cmd`): each runs the same items under the same
locks and fails only on errors your branch adds, in any file, naming each (`FAIL`, then
`file:line  rule  message`). Errors are counted per file, rule and message, so a second copy of a
recorded error is new. A `FULL` line means the output could not be read and that check ran in full:
say so in the PR's Testing. Never fix a recorded error your ticket does not need, and never edit a
file outside your ticket to clear one. With no such section, check as above.

`desk-ticket` Stage 4's typecheck + lint + unit tests is **not necessarily** the whole gate. Read
§4 Required checks (and Advisory checks; `desk-env list required-checks`, `desk-env list advisory-checks`) for what CI runs; where it runs suites that the local
commands do not (an integration suite, a separate test project, structural or registry tests), those
are yours to run too, capped and locked:

- **Structural tests a new or changed entry point trips.** Many repos keep a test that every new
  endpoint, route, procedure or migration must be registered with (a policy classification, an
  allow-list, a permissions map). §5 Repo instructions and §4 What review here consistently asks for
  (`desk-env get review-asks`) usually name them. Adding or changing one of those entry points means running that test, and
  choosing its bucket from the guidance the repo gives beside it; anything touching money, outbound
  communication, or another account's sensitive data takes the stricter bucket, not the permissive
  one.
- **Changing an EXISTING symbol (its behaviour, its name, or its location)** → the one test above is
  not enough. Anything in a suite the local commands skip that calls it breaks, and a local
  typecheck/lint/unit run will not tell you, because those callers live outside the project those
  commands cover. Before pushing: `git grep -l '<symbol>'` across those suites' directories and run
  every file it names, capped. A precondition added to an existing entry point can pass everything
  locally and still break pre-existing journeys whose fixtures predate the guard. A rename is the
  same trap by a different route.
- When such a spec fails, the fixture usually predates your change. **Update the fixture so the test
  still exercises its own subject. Never weaken an assertion, skip a test, or relax your change to
  get green**: if a test genuinely asserts behaviour your change made obsolete, park and say which
  test and why.
- **Your database variables.** Every §4 Database URL variable (`desk-env list db-url-var`) in your
  worktree's env files points at your own per-ticket database when one was made (your briefing names
  it), and is **blank** otherwise (§4 Local database, `desk-env get local-db`, `none`, or §3 `db-per-ticket` not `yes`). Blank is deliberate: it is
  what stands between you and a shared, staging or production database. Never fill it in, never
  copy a URL from another env file or the primary checkout, and never run §4 Database migrate
  (`desk-env cmds db-migrate-cmd`) without a per-ticket database (it is denied). With your own database, database-backed suites are
  safe to run against it; two integration runs in different worktrees still collide on their
  per-worker schemas, so check nobody else is in one first (the batch notes carry the command) and
  follow §3 `tests-shared-db`. With a blank database, a suite that needs one is a park naming the
  suite, not a skip.

**A CI or end-to-end run you ask for is the narrowest one that covers your change.** Whether you park
asking for a run or run one of the §4 Worker workflows commands your settings allow, the request
names the tag, spec or project to run (a workflow input such as `suite=billing`, a `--grep @billing`,
a spec file, a test project) and gives one line on why that covers the change: which tests exercise
the code you touched. Find them before you ask: `rg -l` the changed component, route or symbol across
the end-to-end directory, then read the tags on the specs it names. For a run you start, you cannot
add or change an input (a `~<regex>` one: its narrowest match), so narrowest means choosing among the §4 Worker workflows entries as
listed, and the line on why goes in the park on its run id (`desk-env list worker-workflows`).

- **Every test is the exception.** A request for everything (`all`, or no filter) states why nothing
  narrower covers the change, such as a shared layout or config every journey loads. "To be safe" is
  not a reason: a full hosted run can take over an hour, hang and cost money.
- **A tag the workflow does not offer is said, not widened.** Where the covering tests sit under a
  tag the workflow has no input for (yours are `@billing`, it offers `all` and `smoke`), never fall
  back to everything: say in the park that the workflow does not offer it, name the tag
  that would cover the change (`suite=billing`, or the specs by file), and leave the person to add the
  input or run those specs.

### Self-review — `desk-ticket` Stage 4b

Run the review `desk-env review-cmd` prints on your branch once the change is verified and **before you capture any
screenshot**. A confirmed finding means a code change, and every shot taken before it is of the old
build. With `none`, Stage 4b is a stated skip: say `review=SKIPPED (none configured)` in
`AUTOPILOT_DONE`, and nothing below about findings or posting applies.

Everything it needs is inside your worktree: where the command is a repo-local skill, the skill
itself, the rubric it reviews against, and the documentation the repo's knowledge check names for
each path.

**The review's agents, finders and codex follow the Stage 3 file**, its last section, "Stage 4b's
review tools" (`worker-contract-stage-3.md`): confirming the named agents are synced, dispatching
finders read-only, and when and how to call `codex`. Read that section before the first finder.

**There is no approval block here**: that gate belongs to a session with a human in it. Instead:

- **P0, P1 or P2 on round 1**: fix it, and say in `AUTOPILOT_DONE` what it was and what you did.
- **Then run it again.** Your fix is itself unreviewed code, so only a round that finds nothing
  has reviewed everything. Keep going until a round comes back reading as §4 Clean review verdict (`desk-env get clean-verdict`)
  (**no P0, no P1 and no P2**, where the review grades that way). Three rounds is the ceiling, and
  from round 2 a round reads **only the fix range**, the commits since the previous round's reviewed
  SHA (`since` in its results; `desk-review`'s fix-range rules). With no PR yet the review counts
  every run as round 1, so give it the round of your loop and, from round 2, the previous round's
  reviewed SHA. Say in `AUTOPILOT_DONE` how many rounds ran.
- **Once your PR is open (a fix try), push each fix before the round that reviews it**, through §4's
  rebase check and `push-retry.mjs` (Stage 5 file), so every round reviews the PR's head and its
  verdict can be posted there. A round over a local commit that never became the head leaves a
  verdict nothing can post. With no PR yet, commit each fix and push at Stage 7.
- **The fresh review after a conflict you resolved (§4, Stage 5 file) starts round 1 of a new
  loop**: run it as round 1 with no `since`, so it reads the whole branch, and count the three-round
  ceiling afresh from it. `verdict.mjs` takes it as round 1 at that head, whatever rounds the PR's
  earlier verdicts name, and those stay at their own heads. On an open PR, push the resolved head
  first, as for a fix. A clean rebase or base merge starts no new loop: the next round keeps its
  number and takes its `since` from `review-range.mjs` (`desk-review`'s fix-range rules).
- **Round 2, a P0 or P1**: fix it, then run round 3 on the fix range since round 2's reviewed SHA.
- **Round 3, a P0 or P1**: park, naming each finding and its `file:line`. No fourth round.
  **Where config §3 `autopilot-judgement` is `yes`, do not park: it goes to a fix try.** Carry on
  through Stage 7 as for a clean round, open the draft PR, and post the round-3 review on it as below,
  its verdict counting the P0s and P1s at your head and its body listing each with its `file:line`.
  That posted review is the hand-off: the pass sends the draft back to a fix worker (`fix-tries.mjs`
  `reviewFix`, as for any draft whose review finds a P0 or P1), and to the person, naming each
  finding, only once those tries are spent. End with
  `AUTOPILOT_DONE: pr=<n> jira=<status> review=round 3 left <counts> for a fix try`. Leave the PR in
  draft. These are findings handed on, not ones you have understood and left, so posting them is not
  posting a P0 left in place; a P0 you cannot fix still parks (below). Where §3
  `pr-self-review-comment` is not `yes` there is no posted review for the pass to read, so it parks
  as above.
- **Round 2 or 3, only P2s**: **carry them, do not park.** Mark each `"carried": true`, so the verdict
  reads clean on the blocking counts and records the number carried, and open the draft PR. Put the
  section `verdict.mjs --carried <results>` prints (`### Carried review findings`, `file:line` each)
  in the body. More than five, with §3 `jira-create` `yes` and a tracker: create one follow-up ticket
  listing them all via `desk-jira create`, and link it from the body instead of the list. Otherwise
  they stay in the body and nothing parks. Name the carried count in `AUTOPILOT_DONE`.
- **A P0 you cannot fix**: park, naming the finding and its `file:line`. Do not push a branch
  carrying a P0 you have understood and left.
- **Do not defer a P2.** A deferral keeps the verdict off clean, and a review gate that reads the
  deferred count fails on any non-zero value, so a deferred finding never merges.
  Carrying is not deferring: only a P2 is carried, from round 2 or when split, and it leaves the counts.
  Cost the fix before calling it out of scope: a "restructuring" is often ~30 lines. Fix it where it
  stands. **A fix that grows** (into a file, not its own spec, your diff does not touch)
  is a scope call: take it per `ask-or-take.md` where §3 `autopilot-judgement` is `yes`, else park
  naming it. A fix needing someone else's decision parks. Moving equivalent sites onto a helper this
  PR creates or fixes is not growth. Migrate them all, or list each one under *Not migrated* in the PR
  body. Growth means new behaviour, not new call sites.
- **Requirement gaps**: report in `AUTOPILOT_DONE` and the verdict's gap count, do not act (one a
  sibling ticket owns: `ask-or-take.md`). A gap keeps the PR in draft until the user decides.
- **Nothing found**: say so with the count of files reviewed. It goes in the PR's Testing bullet
  per `desk-pr`, carrying the SHA and any `(same-vendor)` tag.

**Before every push** (where `desk-env review-cmd` prints `/desk-review`, or a `scripts/desk/review-gate.mjs`):
run desk-review's `bin/verdict.mjs --check <report> <HEAD SHA>`. Exit 1: don't push; review the
head again; still rejected, park. Exit 2: park. A fix or resolved head pushed before its round, as
above, has no report yet: run `--check` on that round's report at the pushed head before you post
it instead.

**Post the report to your PR** where config §3 `pr-self-review-comment` is `yes` (otherwise park
with the report). After `gh pr create --draft`, submit it as one `COMMENTED` review. Where the review
command defines markers, its first line is exactly the command's local-review marker and its second
the verdict marker it emits (the full `headRefOid`, the counts, the vendor and the round count). A
later fix-up reply opens with the command's reply marker and carries no verdict. **Never post a
second verdict at a commit that already has one with different counts**, nor edit one: a gate
reads the last, so a wrong count needs a new run. After a fix (desk-review `phase-7-post.md`):

<!-- facts: push-nothing -->
If you pushed nothing, post no review: the head is unchanged, so a review of it would only repeat the last one. The one exception is a gap the person accepted: post that round's verdict again at the same head, from its results file, with only the accepted gaps moved from `gaps` into `accepted`, or park naming the file where there is none.
<!-- /facts -->

```bash
node ~/.claude/desk/bin/review-post.mjs <n> --repo <repo> --body-file <report>
```

**Post it with that command, never `gh pr review` or a `GH_TOKEN=…`/`GH_CONFIG_DIR=…` prefix.** It
posts as §4 Review account (`desk-env get review-account`), the login a repo's review gate may count
alone, and as §1 GitHub handle where that row is `none`. A `VAR=value` prefix is refused before it
runs, leaving a draft with **no** review while `AUTOPILOT_DONE` reports one. Its refusal (a missing
config directory, a malformed row) or a gh failure is a park naming its message.

The code reviewer (config §4 People) reads findings on the PR. A clean run posts too: absence of a
review has to mean *not reviewed*. **Never `--approve` or `--request-changes`**, and never post a P0
you have left in place. After posting, list the PR's reviews (`gh pr view <n> --json reviews`) and confirm exactly one verdict marker
exists at your head.

**The review comment is part of the terminal state.** A PR without it is unfinished: report
`pr=<n> review=NOT POSTED` in `AUTOPILOT_DONE` rather than a bare `pr=<n>`.

**If the local review command does not resolve**, your worktree predates it. Do §4's rebase check
now, and review afterwards. Either way, say in `AUTOPILOT_DONE` whether the review ran; silence reads
as reviewed.

### Handing off: Stages 4b and 7 start in a fresh session

Self-review and the PR stage each start in a new session, so neither pays to re-read the context
the build grew. Hand off at two points, and only at the end of a stage that passed (a stage that
parks just parks):

- **At the end of Stage 4**, before Stage 4b, unless your session started at Stage 4b or later.
- **At the end of Stage 6**, before Stage 7, unless your session started at Stage 7.

To hand off:

1. **Commit everything** and leave `git status --porcelain` clean: the next session starts from your
   branch in this worktree, not from anything you hold. Do not push.
2. **Write `$DESK_STATE/handoffs/<TICKET>.json` with this command**, never by hand. The
   orchestrator adds the branch and its commits:

   ```bash
   ~/.claude/desk/bin/handoff.mjs write <TICKET> --stage <4b|7> --lane '<lane>' --criterion '<each acceptance criterion, verbatim>' --verification '<each check you ran: command, scope and reason, result>' --review '<each self-review finding so far: severity, file:line, outcome and commit; round and SHA>' --evidence '<the absolute path of each screenshot or log captured>'
   ```

   One line, one flag per item, no `node` (it is refused with a `..`); no `--review` or `--evidence`
   when there is nothing yet.
3. **Update your resume file** (`$DESK_STATE/resume/<TICKET>.json`), then print `AUTOPILOT_HANDOFF: 4b` (or `7`) at the start of a line in
   your reply text, never in a code fence, and end your turn. Print no `AUTOPILOT_DONE`: the ticket
   is not done.

The orchestrator then spawns a new session for the same ticket, worktree and branch, with the
handoff in its briefing. **When your prompt says your session starts at a stage**, read that stage's
file and the Stage 3 commands file (every command form you may run, a dev server's included),
check `git status` and `git log` in your worktree, and carry on from there; an
`AUTOPILOT_IMAGES` an earlier session printed is kept. A task worker (`AUTOPILOT_TASK`) never hands
off.
