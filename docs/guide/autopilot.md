# Autopilot

> Part of the [desk-skills docs](README.md). Back to the [main README](../../README.md).

How a batch runs unattended: the six stages, the worker sandbox, the supervisor that drives batches with no Claude session open, and the preflight that proves the sandbox on your computer.

## How a batch runs

```
/desk-autopilot ABC-1005 ABC-1008 ABC-763
```

1. **Triage** reads each ticket (read-only) and flags anything it can't do alone.
2. **Plan** orders the batch so tickets touching the same files don't collide.
3. **Ask once**: every open question for the batch, in one go.
4. **Run**: one headless worker per ticket, each in its own worktree and port, limited to the
   permissions you granted in this repo. A worker gets its own database where the repo has a local
   one; otherwise its database variables are blanked, so no worker can reach a shared or production
   database.
5. **Merge**: if you allowed merging in this repo, each PR is merged with the repo's merge method
   once it is green at its head, pinned to that commit, one at a time. PRs into the default branch
   that touch a merge hold are always left for you. The recommended settings leave merging to you, so green PRs are
   reported instead.
6. **Park**: anything that needs a person waits, and you get a notification.

**An epic** runs as its open children (`/desk-autopilot ABC-900`). Jira "is blocked by" links are
honoured: a blocked ticket waits until its blocker's PR merges. Tickets sized L or XL are parked to
be split. When the last child merges, the epic's own criteria are checked; the epic's status is
left to you. Bea writes epics in this shape ("Hello Bea, this is an epic"), with an adversarial
readiness review before you approve them.

Run `/desk-autopilot` again to check progress, answer a parked question or resume. Batch state is
kept per repo, so two repos can run batches at once. Workers keep going if you close the session.

Workers are sandboxed: they start **without your own Claude Code settings** (`--setting-sources
""`), so a broad allow rule of yours never reaches them. A worker can push only its own branch, and
cannot merge, undraft, run git config or aliases, use `gh api`, or write outside its worktree.

## The preflight

**Before the first autopilot batch in a repo**, prove the worker sandbox on this machine. It starts
one short real `claude -p` with the generated worker settings and checks that the worker can edit
its own worktree and run every configured toolchain, and cannot touch the main checkout, stash, use
git aliases or write outside its worktree:

```bash
AUTOPILOT_PREFLIGHT=1 ~/.claude/desk/bin/spawn-worker.sh <TICKET> <worktree> preflight
```

With the `preflight` lever on (config §3b Phase 0 levers), a ticket whose last preflight passed on
the same inputs skips it; delete `<state dir>/workers/<TICKET>.preflight.json` to force one. A ticket
drawn on the lever's `haiku` value runs the write, deny, codex and agent checks on Haiku, and `READ`,
the `TOOLn` checks and `JIRA` on its own model and login, where Haiku over-blocks them; where Haiku
refuses or answers no check, every check runs again on its own model and the ticket records
`preflight_fallback=haiku`.
A preflight session that ran no check (no reply, or no tool turn), or that read BLOCKED only on
checks that should be OK, is run once more at default effort; a boundary failure is never retried.
The preflight session also reads one file, and where `desk-worker-reread.py` is installed it fails
with "worker hooks did not load in the preflight", naming the CLI version, when that Read left no
record from the hook: the worker's `--settings` hooks did not run. A call the CLI could not sign in
for fails on its own `SIGNIN` line, quoting the CLI, rather than as a failed check.

With the `ledger` lever on (config §3b Phase 0 levers), every queue write also appends what it
changed to the repo's ticket ledger, `~/.claude/desk/repos/<slug>/ledger/events.jsonl`, naming its
writer: a typed event for a ticket's change of state and a `legacy_set` for its other fields. A
batch the ledger has not seen starts with one `seeded` event per ticket. queue.json is still written
first and read by everything; a missed append is reported by the writer and never fails the write.
Each pass then compares queue.json with the queue rebuilt from the log: its report names each ticket
field that differs and counts the pass's missed appends, and its line in `passes.jsonl` records both
counts (`ledger_diffs`, `ledger_missed`). `queue.mjs rebuild [<batch | standing>]` writes the rebuilt
queue to `queue.rebuilt.json` beside queue.json and prints each field that differs.

With the `ledger-record` lever on as well (it does nothing without `ledger`, and a pass says so),
the log is written first. A write the log refuses as an illegal transition, such as starting a done
ticket running without a requeue, fails naming the ticket's state and the event, and changes
neither file. queue.json records the log position it holds (`ledger_seq`), so a pass that finds
queue.json missing, unreadable or behind the log rebuilds it from the log before reading it, and its
report says so. Fields still written as `legacy_set` events are kept and counted (`ledger_legacy` in
`passes.jsonl`). Turn it on only once the shadow difference has stayed at zero; turning it off goes
straight back to writing queue.json first.

## The supervisor

**`supervisor.mjs`** runs autopilot passes from launchd on macOS, or from a systemd user timer on
Linux (WSL needs `systemd=true` under `[boot]` in `/etc/wsl.conf`), with no Claude session in the loop.
Install it once per repo, from inside the repo. Its agent runs a pass at login and every 3 minutes for a
batch the orchestrator handed over at Stage 4, and appends each report to `<state>/supervisor.log`. On
Linux, ticks stop at logout unless lingering is on (`loginctl enable-linger`); install says when it is
off. On WSL, ticks run only while WSL is up, and lingering does not keep it up: WSL stops once every
terminal closes. Keep a terminal open, or add a Windows Task Scheduler entry at logon that runs
`wsl.exe --exec sleep infinity` (with `-d <distro>` if the supervisor's distro is not your default),
with "Stop the task if it runs longer than 3 days" turned off; install says this on WSL. It keeps the batch's merge driver running, sends one desktop notification for each new set of items
that need you (osascript on macOS; on Linux notify-send, else a Windows toast under WSL, else only the
log), and stops once the batch is idle. It passes on only the approvals the batch recorded at Stage 3.
Each tick does this for every batch the repo holds, one after another: the standing batch, then each
named batch, each on its own base, with its own log and merge driver. Batches with a ticket ready to start
and a worker slot free go ahead of that order. A batch where nothing can start, no worker runs and nothing has
changed since its last pass is skipped, its log saying so, for up to 30 minutes.
A pass has 20 minutes. It starts up to four workers at once, and starts no more once the time left would
not cover one more start and its later steps, going by how long each took in the last ten passes; the
report says how many tickets wait for the next pass. A pass still going at 20 minutes is killed, and
all it started ends with it but the jobs it detached, such as workers and check builds: its line
in `passes.jsonl` has `killed`, how long each step took and the step it was in, and the batch passes again
before the tick goes on. A named batch whose last promotion
PR is merged, or whose promotion PR is closed, with no ticket running and no ticket PR open, is archived under
`batches/.done/` instead; a ticket PR still open then goes to the check-in digest for you to merge or
close. A ticket left in it, an unfinished follow-on step, a Done move still owed or a preview database
still to delete holds the archive until it is settled. A merge driver still running for such a batch has nothing left to merge, so the tick stops it
(one mid-merge finishes that merge first) and a later tick archives the batch; a batch that has work again first (a ticket running or
waiting to run, a ticket PR open) loses that stop, and the repo's driver covers it again.
A batch with ticket PRs still to merge always has a live merge driver: a tick starts the repo's driver whenever none runs,
whether or not a pass asked for it, desk-q's row for such a PR says when no driver is running, and `desk-env promises` reports the batch by name once it has waited 15 minutes on none. `batch.mjs start <EPIC> <branch>` starts an epic's feature batch (one per repo at a time), and
`batch.mjs discard <EPIC>` removes one no ticket has started in. An epic's start that fails discards
its batch with `--keep-triage`, which keeps the children's triage records, so admitting the epic again
on the same branch within six hours triages only the children with none; a child whose triage fails is
tried once more after 60 seconds first. `batch.mjs discard <EPIC>` on a slot holding only those records
removes them, and `move-batch.mjs` clears them from the slot it moves into.
`./install.sh` puts desk's scripts and templates in a release folder of their own,
`~/.claude/desk/releases/<commit>/` (`<commit>-<time>` from a dirty checkout), and makes it live in one
step by pointing `~/.claude/desk/current` at it; `~/.claude/desk/bin` and `templates` link through
`current`, so a pass started before an install finishes on the release it started with. The newest
three releases are kept, and `./install.sh --rollback` makes the one before the current one current.
The release watch (`release-watch.mjs`) stands behind each release the auto-release installs. Once a
release has 10 tickets started on it finished in any one repo, or 72 hours have passed since it went
in (whichever comes first), it compares that release's tickets with the previous release's. A ticket is the sample of the
release its worker first started on, so one begun on the release before and finished on this one is
neither's (the baseline takes only tickets that ran on the release before alone), and only its fix
tries, parks and reverts from the release's install on count. A fix try the person started (a needs-you
answer, a resume with an instruction, a review sent back) is counted apart, not as the release's. It
looks at fix tries per ticket, parked hours per ticket, post-merge reverts, and parks in an error class
the previous release never parked in, each repo against its own tickets on the previous release.
The trips are the lever registry's: a post-merge revert trips at once. Fix tries and parked hours
trip past their guardrail margin, and a new error class trips too, but each of those three only in a
repo with 10 tickets on both releases; a repo with fewer is not judged.
The check runs at most once an hour, in the background, so no pass waits for it to read the worker logs.
It keeps what it read of each ticket and reads a log again only once it changes, writes what it found to
`~/.desk-autopilot/maintenance/release-check.log`, and is stopped after an hour; the next one carries on.
A trip pins the previous release (install.sh keeps the release before
each one not yet judged, past the newest three) and opens one revert PR for every merge between the two releases. It also raises one
needs-you item naming the merges, the metric, the tickets each side was weighed on and `desk-q rollback --unpin`,
pushed once unless §3b Push notification when a batch needs you is `no`. The pin holds the auto-release and the
maintenance window's update of what the rollback covers (the tripped release, the releases after it
and main as it was then) until main carries the revert, or until the PR is closed unmerged; a main
merged past that which passes the auto-release's check is installed, which lifts the pin, and is
watched as any other release. The push goes out once, from the desk-skills repo's supervisor.
`desk-q rollback <commit>` (7 or more hex digits) does the same on demand for the release installed
at `<commit>`, and `desk-q rollback --unpin` lifts a pin.
Each repo's queue and the other state under `~/.claude/desk` never move. It records the commit it installed in `~/.claude/desk/installed.json`, rewrites and
reloads each loaded supervisor agent with the current node, and restarts each merge driver waiting
between loops on the new code with the same tickets (one mid-loop is left, and named). Each tick
keeps `code` in `<state>/supervisor.json`, saying whether the agent or the running merge driver
started at an older version and when that tick ran (`at`, rewritten even while a batch rests
unchanged; while a pass or a batch move holds the batch's lock, only the file's time moves), and restarts a handed-over batch's driver on old code the same way once
it waits between loops.

```
node ~/.claude/desk/bin/supervisor.mjs install [--interval <s>]   write and load the agent (default: the interval it last ran at, else 180s)
node ~/.claude/desk/bin/supervisor.mjs status                     the agent, then each batch and its log's tail
node ~/.claude/desk/bin/supervisor.mjs uninstall                  remove it, keeping its interval for the next install; no further passes for the repo
```

desk-q does the same for any repo set up here, from anywhere: `desk-q <repo> supervisor on|off`, bare
`desk-q <repo> supervisor` for its status and last log line, and `s` on a repo's row in the full
screen (turning it off asks first; running workers finish).

Who runs a repo's batches is config §3b "Batches run by": `supervisor`, the default `/desk-setup`
offers on macOS (it installs the agent, and Stage 4 hands each batch over and ends the session), or
`session` (the batch runs in the interactive session through `/loop`). Unset, Stage 4 hands the
batch to the supervisor where one can run, and runs it in the session elsewhere, saying why.
`run-by.mjs stage4` makes Stage 4's call, installing a supervisor that is missing or unloaded. A
session loop paces itself with `loop-tick.mjs pace` (60 seconds after a change, doubling while
nothing changes, at most 270), and `desk-q delta <repo>` prints only what changed since its last call.
desk-q reads the same row: a repo at `session` is shown as run by its session, with a red band naming
that session once its loop stops with work left, and desk-q offers `supervisor on` only on a computer
where a supervisor can run (launchd, or a systemd user manager that answers).

## Promised flows

Tests prove a code path works, not that it runs on a live computer. The flow registry,
`FLOWS` in `desk/bin/promises.mjs`, lists each flow these pages and the skills promise happens on
its own: the supervisor's tick and pass, the merge driver keeping running, rerunning red runs and
merging on green, the code record in supervisor.json and a tick moving an old-code driver onto the
new code, notifications, the check-in digest, the release check, auto-release and an install
reloading the supervisor agents, the release watch and its rollback on a trip, the unblock maps, the maintenance
window, graduation, the update notice, the handoff file, a fresh worker after a worker's handoff, a
lost `/loop` re-armed, a killed worker resumed, findings filing, the desk-q audit, the ledger compare
and its restore of queue.json, the base sync and the baseline checks, an epic's close-out, a finished
batch's archive, the requeue after a worker's workflow run, check builds, live reads, image uploads
and their retry, capture tries, undrafting, the merge driver holding a PR for review feedback, the
WSL reclaim and desk-skills' scheduled workflows and main's record job.
Each row cites the doc that promises it with a phrase quoted from the promising line, never a line
number, so an edit above it leaves the citation good; a pull request changing a cited doc runs the
registry's suite. Each row also names the evidence it leaves (a file, a log line or a workflow run) and how often that evidence must
appear. A flow that runs only when something calls for it (an archive once a batch is ready, an
upload once a worker captured screenshots, findings filing once a finding is recorded, in the
standing batch's state folder or a named batch's) also names that call, and is owed only once it has
happened; a fix or capture try whose PR merged or closed before it started is not owed, nor a fix
try the pass ended with no worker because its PR moved past the head the try was made for, nor a check
build the pass logged as failed, whose checks' re-run was refused, or whose PR merged, closed or moved to
another head. `desk-env promises` prints, for this
computer and repo, each flow's last evidence and whether it is inside its window: `working`,
`BROKEN`, or `n/a` where the flow is not owed here (a WSL-only flow on macOS, a supervisor flow in a
repo whose batches a session runs, a pass while the batch is idle, a free slot no pass had, an upload of screenshots already uploaded or of a ticket whose upload the pass already settled, a handoff whose ticket the pass then recorded done on its own PR, a handoff file where no session here has passed its handoff threshold since the last one was written, a finished workflow run whose park is left for a person, an undraft or merge of a PR red on a check that is not advisory (one waiting on a person's approval is named so) or a merge while the merge driver holds every merge, or a flow that needs a spawn while a hold set on purpose kept each ticket it was called for from starting: the ticket held in its batch, a usage limit or the maintenance window, or a machine worker cap set by hand that refused it a slot on this computer; or where the passes since its call held it, by a timed spawn hold, a worker cap, the memory budget, a usage limit or no login, and were free to start it for no longer than the flow's window). A broken flow with an open ticket names it, and one whose ticket Jira reads done is uncovered again; `desk-env promises
--findings` adds a finding for each of the others. The supervisor checks them once an hour on its
own: each flow that stops gets one item on `/desk-needs-you`, listed for a session to look into and never counted as yours, saying why the flow was due, and, where no open ticket covers it, one
serious desk finding (the item says so where config §3 `desk-file-findings` is not `yes`, as nothing then files it) naming the flow, its promise, the evidence missing, whether desk's home repo or another repo raised it, and the PR and time of each call left unanswered.
The ticket filed for it names the repo that raised it (as a hash where it is filed on GitHub), and
intake admits it only in that repo. Neither the item nor the finding is added again while it stays
broken, a batch going idle included. A flow of the whole computer or of desk's home
repo (the check-in digest, the scheduled workflows) is raised once, by whichever repo's check sees it
first. Once its evidence is back, the next hourly check clears the item and comments
the time it recovered on the issue or ticket the finding was filed as. A new promise in these pages needs its row,
unless what calls for it leaves no evidence the registry can tell apart: the supervisor acting on
the answer to an epic's plan has none, since that answer is saved like any other in the batch's
briefings, so it has no row. CI holds every pull request to the registry by those quoted phrases
(`tests/promises_guard.mjs`): one that adds a promise to these pages or a skill's SKILL.md fails
until a row's phrase is in it, and one that removes a promise fails until its row goes too.
