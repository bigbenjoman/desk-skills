# Orchestrator recovery — parks, answers, requeues, resumes

Read this before answering a park, re-running a ticket, resuming a dead worker, or diagnosing a
batch that has gone quiet. Every rule here is a place where the scripts' obvious reading was wrong.

`<state>` is this repo's batch state, `~/.desk-autopilot/<slug>/` (`desk-env paths` prints it as
`DESK_STATE`). `<TICKET>` is a queue key: a tracker key, an §4 Other work id patterns id, or with §4
Tracker `none` (or from before it changed) the `issue-<n>` or slug key the batch gave it. Every non-tracker key has its ticket
text in `<state>/tickets/<TICKET>.md`, written by you before triage; a requeue reuses it.

## The ledger is GitHub and the tracker, never the log

`pass.mjs` greps each worker log in full every pass and has no notion of which `AUTOPILOT_*` markers
it has already actioned. So:

- A queue `done` and a worker's `AUTOPILOT_DONE: pr=<n>` mean **a PR exists**: not that the review
  posted, not that it merged. Re-derive with
  `gh pr view <n> --json state,mergedAt,isDraft,headRefOid` every time. The pass's `done:` line
  leads with the review verdict it read from the PR at its head (round, SHA and counts), or says
  the head has none, before what the worker said.
- A spent `AUTOPILOT_PARK` in the log can re-park a ticket you just un-parked, and a spent
  `AUTOPILOT_DONE` makes `pass.mjs` refuse to respawn it (it says so under `STALLED`). Un-park
  with `queue.mjs requeue`, which moves the log aside, never with a bare `queue.mjs set`.
- A PR recorded as done "without a marker" may be one whose worker died before posting its review.

## A park means the worker is already gone

A worker cannot block under `dontAsk` (every wait primitive, `timeout … until`, `sleep`, `Monitor`,
`inotifywait`, is refused) so it writes its park file, prints `AUTOPILOT_PARK` and exits within a turn or
two. Treat every park as "worker gone now". Any answer that needs the user arrives after it left,
so a worker parked holding an approved Jira comment exits and nothing receives the answer.

So, when a park needs the user: get the answer, **verify the real state** (`gh pr view`, and
`desk-jira get` where §4 Tracker is `jira`), and either finish the parked step yourself or requeue
the ticket. **`answer.mjs` records; it never un-parks.** It appends the answer to
`<state>/briefings/<TICKET>.md` (so a requeued worker reads it), writes the mailbox only when a
worker is live and waiting, and lowers the open-question count. A `parked` ticket stays `parked`
until you decide: `pass.mjs` spawns only `state=triaged`, and un-parking a lane C or D ticket by
reflex would run it unattended, which is exactly what its park prevents.

How to resume, by what was parked:

| Parked on | Resume by |
|---|---|
| a Stage 3 unknown (state still `triaged`, open questions above 0) | answer every question; the count reaching 0 makes it eligible at the next pass. One a linked design frame answers, read through this session's design connector and write into the ticket's Design section first (`desk-admit` §2) |
| triage lane C, or lane D parked on its design (only in Figma, or a canvas with no copy) | **never requeued for a headless worker** (a lane D whose canvas is then published or snapshotted is triaged and planned again, and runs): it goes to an interactive `desk-ticket` session. Only if the user rules the lane itself wrong: `queue.mjs set <TICKET> lane=<A, B or E>`, answer its triage unknowns with `answer.mjs`, then `queue.mjs requeue <TICKET>` |
| a fix try the pass queued (the ticket `triaged`, its `fix` set) for something you then settled outside a worker (a gap you closed by dispatching the workflow, say) | take the try back before it spawns: `queue.mjs withdraw <TICKET> "<why>"`, naming what settled it. The ticket goes back to done on its PR, and the try counts against none of its tries. A withdrawn review try also holds its head: no review try is drafted there again until you push, post a clean review of it, or send it back with `/desk-needs-you` fix. Refused once its worker is running: `queue.mjs stop <TICKET>` instead |
| a worker's `AUTOPILOT_PARK` on a single remaining step (a Jira comment, the PR, the review post) | finish that step yourself from the exact text the park holds (its `approve`, in `queue.mjs get <TICKET>`; else the worker's printed payload), then record it done on its PR: `queue.mjs finish <TICKET> --pr <n>`, never a hand-written `queue.mjs set` (refused unless the PR is open or merged, on the ticket's branch, into the batch's base, and for a running, held or claimed ticket, a spine or plan park, and a feature spine or a child owning criteria, changing nothing) |
| a worker's `AUTOPILOT_PARK` whose only blocker is a red check §4 Check builds names (`desk-env list check-builds`): someone to run its build | not the person's. The pass records one done at harvest when its draft PR is red on such checks alone, and its undraft step runs the build. One still parked on lane A, B, D or E: requeue it, as its worker finishes DONE on that check (worker contract Stage 5 file) |
| a worker's `AUTOPILOT_PARK` that needs more agent work | requeue it: `queue.mjs requeue <TICKET>` (below) |
| any park whose worker read an answer | clear `<state>/answers/<TICKET>.txt` yourself: workers cannot delete it, and a stale one answers the next park instantly. A requeue moves it aside for you |
| a failed worktree setup | fix the cause the setup log names, then requeue; the failed worktree was already removed |
| a park whose clears-when did not read (`kept for the decider to restate` under `clears-when:`) | restate it once, as the decider does in a batch the supervisor runs: where it names one fact a script can read, `queue.mjs clears-when <TICKET> "<a form>"`, keeping its meaning and adding nothing; where it names nothing a script can read, `queue.mjs clears-when <TICKET> none`, and it is the person's. One left unrestated for an hour a pass records `none` |
| a park whose recorded `clears_when` now holds | nothing: the next pass settles it by these rules (its own PR merged with no other of its PRs open recorded done, whatever its question says, lane C, or a lane D parked at triage on its design, left for a person, one with no work of its own that waited on another branch's PR recorded done by that PR unless the PR names other tickets and not this one, a fix try parked before its worker started dropped and its PR read again for the try it needs now, otherwise requeued) and says so under `clears-when:` |
| a worker's park naming only §4 Live reads entries (`desk-env list live-reads`) and the not-reached tail | nothing: the pass runs each on the host from its own clean checkout of the default branch (`<state>/live-read-checkout`, fetched before each run; never the ticket's worktree), saves up to 1 MiB of its output to `<state>/fixtures/<ticket>/<name>.json` and requeues it; one that exits non-zero, prints more, or finds that checkout unable to reach the default branch comes back as a park with the reason, which is the person's |
| a worker's push or draft PR refused, with its `AUTOPILOT_PR_BODY_BEGIN:`/`END:` body in the log | nothing, where §3 `git-push` and `pr-open` are `yes`: the next pass pushes the branch as it stands (never a force-push), opens the draft from that body and records the ticket done on it, naming what else the park listed. A dirty worktree, an existing PR or a refused push leaves it parked, said once under `recovered:` |
| a branch that adds nothing to `<default>`, where a merged PR names the ticket | nothing: the next pass records it done on that PR, removes its worktree and local branch, and deletes it on origin only where §3 `branch-delete` is `yes`. A dirty worktree leaves it parked |
| a take call parked with `AUTOPILOT_PARK_RECOMMENDS` | nothing: the next pass answers it with the recommended option, requeues it and logs the decision (*Ask or take*); the same park again after that answer is the person's |
| a ticket an interactive session works | park it with the session's id, never in free text: `queue.mjs park <TICKET> --claimed-by <session id>` (the `<id>.jsonl` under `~/.claude/projects`). While the claim stands, in any lane, desk-q shows it as worked in that session and needs-you does not list it. Once that transcript has been still past §3b "Release idle claims after (hours)" (unset 12, `0` never) and the ticket's worktree is clean, a pass requeues it with its branch kept and pushes one notification; with uncommitted changes it stays claimed, and its park names the files once. A ticket already parked keeps its park's question under the claim, so a lane C, a lane D parked on its design, or a size or dependency-cycle park is never released to a worker: a lane C or D park loses only the claim once idle, and needs the person again; a claim whose transcript is gone is dropped and its park kept; a lane C parked at triage (plan-first work) loses only the claim once idle, and waits for a session again, reaching needs-you, all of a batch's as one item, once unclaimed past §3b "Plan-first wait before needs-you (hours)" (unset 4); a held ticket or a spine cannot be claimed |

To stop one running worker without failing its ticket, run `queue.mjs stop <TICKET>`. It ends the
worker's processes, commits what its worktree holds on its branch and holds the ticket behind no
blocker, so no pass starts it until the person lets it (needs-you `start`). It waits for a running
pass and holds the pass lock while it works, so a pass started meanwhile refuses. It exits 11 for a ticket
with no running worker and 2 for a key the queue does not hold. Stopping every worker is `/desk-reboot`.

`SendMessage` to a live worker works and is worth trying first: check `ListAgents` rather than
assuming. A parked worker never messages you: it writes its park file and ends its turn, and the
pass reads the park.

Sessions see and message only those on their own login. A worker on another login than yours (the
repo's §3b Subscription, or a borrowed login) cannot be messaged, so `SendMessage` it only on your
own; any worker's park reaches you at your next pass. A park on a write it may not make keeps the exact text
as the park's `approve` (`{kind, target, body}`), which needs-you shows whole: relay that, verbatim.

## Answering a live worker

The `<state>/answers/<TICKET>.txt` mailbox is read only by a worker that is **parked on a
question**. A running worker never polls it, and the stale file then makes that worker's next park
return "answered" instantly. For a running worker: `SendMessage` it, then delete the answer file.
Workers can read the mailbox but never delete it (their only writable state files are their park
record and images), so **clearing it after it has been read is always yours**.

A contract or rule change does not reach a live worker either: it read the contract at spawn.
Message each running worker as well as editing the file. The stage sections
(`worker-contract-stage-*.md`) are the exception in part: a worker reads each one when it reaches
that stage, so an edit reaches a worker still before that stage, and never one already past it.

## Requeueing a ticket

A requeue is several fields and files, not one, and each missing one fails silently, so it is one
command:

```bash
node ~/.claude/desk/bin/queue.mjs requeue <TICKET>
```

It moves `<state>/logs/<TICKET>.log`, `<state>/parks/<TICKET>.json` and
`<state>/answers/<TICKET>.txt` aside to one next free `.round<n>`, the log gzipped as
`.round<n>.gz`, which `harvest.mjs` reads as it is (a kept `AUTOPILOT_DONE` makes
`alreadyFinished()` refuse the respawn, a kept park file shows the last round's question as "needs
you", and a kept mailbox answers the next park instantly), sets `state=triaged open_questions=0
park=null session_id=null pid=null idle_passes=0 log_bytes=0`, and moves the ticket to the front of
the spawn order (`.tickets` key order). It refuses a running ticket, unless its worker has
exited (its session is not in the agent registry, and no pass is running) and its log, after its
last spawn, ends on a park and asks for no issue link: that park, with the worker's decisions and
notes, is recorded and kept as `prev_park`. It refuses a held one (release it
instead), one never triaged, one with triage questions still open (answer them instead), one
parked at triage for its size or a dependency cycle, one whose last triage did not finish (drop it,
then `/desk-admit` it), and any lane but A, B or E, because `pass.mjs`
spawns whatever is triaged without reading the lane.

Where config §3b "Worker models" names two models, a ticket whose `standard` worker failed or was
stopped as stalled is raised to `model_tier=high`, and the requeue line and the status table say so.
A requeue after a park with a question, or after a failed preflight or spawn, keeps the model.

`pass.mjs` resets `log_bytes`/`idle_passes` at spawn, because a rotated log makes the byte count go
backwards and the stall killer then shoots each fresh worker. A climbing `idle_passes` across
respawns is the tell. It also clears `result`, `images_uploaded` and `images_reported`, and moves
any log or park record still in place to the next free `.round<n>`, so the new round's screenshots
go to the new round's PR rather than the last one's, and no earlier question reads as the new
worker's.

Screenshots a worker saved in its briefed directory (`<state>/images/<TICKET>/`) without printing
`AUTOPILOT_IMAGES:` are still uploaded where §3 `pr-images` is `yes`: a finished round with no marker
uploads that directory while the PR body still has a `_drag <file>_` cell naming one of its files,
and a draft whose cells all have files there, with no upload tried (`images_uploaded` unset or
`none`), is uploaded by the undraft step (`undraft.mjs` `cellCall` `upload`). A ticket parked after
its worker opened its PR is uploaded the same way, from that directory, by a later pass's crashed
uploads step (`desk/bin/pass/crashed-uploads.mjs`), while the PR body still has a cell naming one of its
files and no upload is recorded. After a `true` or
`partial` upload it is not: those assets already exist on GitHub, and the uploader sends the whole
directory, so the cells left are the person's. To put them in by hand:
`node ~/.claude/desk/bin/upload-images.mjs <pr> <state>/images/<TICKET>`. Once no open PR names the
ticket and no queue holds it queued, triaged or running (its PRs merged or closed, or it left every
queue; a parked or failed ticket with no PR yet keeps them), the pass removes that directory with its tags file and upload log, and logs one line naming the ticket and why.

Remove the old worktree first (`git worktree remove --force`, under §3 `worktree-remove`) if the
follow-up needs a fresh branch off current `<default>` (§0 Default branch); otherwise
`setup-worktree.sh` reuses it on the same recorded branch. Keep the queue's `branch` as it is: the
merge driver finds the ticket's PR by that exact head branch, so a requeue that changes it strands
any PR already open.

**Then check the briefing survived.** `pass.mjs` rebuilds `<state>/briefings/<TICKET>.md` at spawn
and keeps only its `## Answer from the user` blocks. Instructions given while nothing was running
have been lost on every requeue it was checked on. The instant the ticket flips to running:

```bash
grep -c '<distinctive phrase from your newest instruction>' <state>/briefings/<TICKET>.md
```

Zero means resend it by `SendMessage` to the new worker right after the `spawned:` line, then grep
the worker's log for the phrase to confirm it landed. When only mechanical steps remain, finish them
yourself and give the worker only the part that needs an agent.

## A worker killed by a reboot or a crash

`pass.mjs` resumes it by itself. A running worker whose session is gone, whose log ends without a
result event, and that printed no marker was killed mid-run, whether or not its PR is open. A worker
that exited at a usage limit is paused and resumed the same way once the limit lifts, PR or not. The
pass queues it to resume (`resume=pending`, state `triaged`, its `session_id`, branch and worktree
kept) and the spawn resumes it ahead of new tickets, through `spawn-worker.sh` with `AUTOPILOT_RESUME`
on its own session, so inside the worker sandbox. The report says `resumed after it was killed (<n> of <limit>)` and
whether the computer restarted. Config §3b "Resume a killed worker (times)" caps it per ticket (unset
is 2); past it the ticket parks naming the limit and the session, and at `0` it is marked failed
instead. A session that ended normally, and a worker the pass stopped as wedged, are never resumed.
Past the limit, a killed worker whose PR is open is recorded done on it, as a worker that ended normally
with no marker is. A fix try queued to resume its own session is never held as WORKTREE IN USE for
the uncommitted changes or unpushed commits it left: they are its own.
The count is the queue's `resumes`; a requeue starts a fresh session and clears a pending resume.

A worker asked to stop for a planned reboot ends with `AUTOPILOT_REBOOT`, not a park
(`resume=reboot`). The spawn holds it, listed as `waiting for the reboot`, until the computer's boot
time is after its stop, or until config §3b "Maintenance drain limit (minutes)" (unset is 60) has
passed since the stop with no restart. It then resumes its own session, uncounted, and the report
names the restart or says no reboot was seen. Like any resume, it is never held as WORKTREE IN USE
for its own unpushed commits.

A resume always runs on the login the worker started on (the row's `login`), because its session lives
in that login's folder. If that login has been signed out the ticket parks naming the login and its
sign-in command, and no session starts. Set off or removed since, it is held, not parked: it keeps its
resume, and needs-you names the login (config §3b "Hold a refused route"; it parks where that is not `on`). A
handoff, a fix try and a round resumed at a later stage stay on the Claude or endpoint subscription the
row records as well, whatever the repo codes on now, and wait, naming it, while it cannot take them. A
start from Stage 0, and a later session of a ticket Codex built, takes the repo's subscription.

**A worker on the person's instruction is never recorded done on an open PR alone.** Ended with no
marker, or killed past the limit, it parks with the fix left open, so the merge driver keeps holding
the PR. A requeue sends the same instruction to a new worker.

## Resuming a dead worker's half-finished worktree

For a worker the pass did not resume (failed, wedged, or over the limit), setting `AUTOPILOT_RESUME`
on `pass.mjs` does not work: a fresh spawn always mints a new session id, so `--resume` points at a
session that does not exist. Hand-launching
`spawn-worker.sh` with the old id breaks "pass.mjs is the only spawner". Instead:

1. Pause the pass loop.
2. Requeue it as above (`queue.mjs requeue <TICKET>`, which rotates its log).
3. Run one pass with an `AUTOPILOT_TASK` describing the worktree as it stands (the commits, the
   uncommitted files) and saying to finish from there, not redo.
4. Resume the loop.

`claude -r <session-id>` finds a session from any directory, even when its original cwd was deleted:
useful for reading an orchestrator's or worker's transcript, or resuming the orchestrator itself.
Add `--fork-session` to leave the original untouched, and check its stale view against GitHub first.

A killed worker may still have pushed: check `git log origin/<branch>` and the PR head before
re-running a ticket from scratch.

## Stalls that do not look like stalls

- **A hung `codex exec` keeps the log growing, for ten minutes.** It emits a `tool_progress`
  heartbeat every 30s, so the log grows while it hangs. The harness caps a foreground Bash call at
  600s: past that it moves the call to the background ("did not complete within its 600s timeout and
  was moved to the background") and the heartbeats stop, and a backgrounded call still running ten
  minutes later is stopped. So the log then goes quiet and the pass's quiet and wedged counts take
  over (an older harness heartbeated one call for 8h29m). Where a harness keeps heartbeating, the
  pass does: a worker whose log grew only by `tool_progress` for one call whose
  `elapsed_time_seconds` is past 30 minutes is stopped and parked as wedged, naming the call, and
  only that worker's session and process groups are signalled. Before then, by hand, check the newest
  `tool_progress` `elapsed_time_seconds` in the log tail; a single
  tool call past a few minutes is a hang. Kill **that worker's** codex by the PID you resolved
  (`ps -o etimes= -p <pid>`), never `pkill -f codex`: other sessions run codex concurrently.
- **A running ticket's queue fields are as of the last pass.** Its `stage` moves only when a pass
  reads the worker's log, so a live worker can show `0/9` for its whole run. Before calling a spawn
  dead, read `live` in `queue.mjs get <TICKET>`: the stage the worker last said since this spawn
  (`stage`, `said_at`) and when its log last grew (`heartbeat_at`). A recent heartbeat is a live
  worker; `log: null` is one that never started.
- **A worker at a usage limit is paused, not dead.** Any limit counts: the 5-hour one, the weekly
  one, or one Claude Code names some other way. A headless worker ends its session at the limit.
  `pass.mjs` reads the limit from the worker's log (`usage-limit.mjs`), keeps the ticket running,
  reports `paused on the usage limit: <TICKET> on <limit> until <reset>`, and never stops it as
  wedged or marks it failed. A ticket whose Token Pass credit is used up is the exception: once its
  worker has exited it goes back to waiting, takes no slot, and resumes when the credit is back. While a limit holds, the batch holds every spawn and resume. A limit
  with a known reset time lifts at that time, and no probe is made of its login before then, by a
  pass or by desk-q: when a paused worker moves to another login, the pass notes the limit it left
  beside that login's probe stamp (`probe.<login>.until`), since no worker paused there holds its probe. For one
  that names no reset, each pass makes one probe call (`usage-probe.mjs`), or, when another pass or
  desk-q started one on that login under a minute ago, waits for that one's answer instead. A login
  marked signed out (a probe refused with HTTP 401 or 403, or a sign-in check finding it signed out)
  is not probed until a sign-in check finds it signed in again. Once the reset passes, or a probe of
  a limit with no reset succeeds, the paused worker is resumed in its own
  session on its own model, and held tickets spawn as normal: never requeue one by hand. A worker
  whose session is still live and quiet half an hour after its reset falls back to the stall check.
  An `unrecognised usage-limit event` line means the log held a rate-limit event that was neither
  traffic under the limit nor a rejection: it was not read as a pause, so that ticket stays under the
  stall check.
- **A preflight refused at the usage limit fails nothing.** `spawn-worker.sh` prints
  `[preflight] usage-limit` when its call gets HTTP 429. The pass leaves that ticket as it was, spawns
  and preflights nothing more that pass, and records the hold on the queue (`usage_hold`), which
  desk-q shows as one note and desk-needs-you as one item. Retrying by hand only burns calls.
- **A limit holds the repo's own work until its subscription's reset, and nothing moves.** Each repo
  runs on one subscription (`desk-env subscription`: `DESK_SUBSCRIPTION`, else config §3b
  Subscription, else this computer's default), and every new session starts there. When that
  subscription is at its limit, the repo's spawns and preflights wait for its reset (or, for a limit
  naming no reset, a probe call that succeeds), and a paused worker resumes its own session on the login it started on: no work is
  carried to another subscription, however much room another has. Repos and batches on other
  subscriptions carry on as normal, and a worker that started on another login before the repo's
  subscription changed waits only for that login's own limit, without holding the batch. To move a
  repo's new work elsewhere, the person changes its subscription or the default (`desk-env
  subscription set`, desk-q view 6's `d`), and the next worker starts there.
- **Desk never moves work to a second Claude login.** A Claude row an older desk stored as `fallback`
  reads as unused, and the next write of subscriptions.md (`desk-env logins list` or `migrate`, or
  desk-q view 6 opening) stores it as `unused`. The pass says once a batch, under ADVANCED, `login:
  <name> is no longer a fallback`, and clears a switch an older pass recorded on the queue
  (`login_fallback`). A worker paused at a limit on any login other than the repo's, that one
  included, is never moved to another Claude login (DS-1838: it would circumvent the usage limit under
  Anthropic's terms): it waits for its own login's reset and resumes its own session there. Only a
  worker paused on the repo's own login goes to OpenCode Go or another endpoint provider, through the
  fallback order below. The
  `paused-login-move` machine row is ignored.
- **A person can change the Claude default at any time**, the current one at a usage limit included:
  `desk-env logins default claude <name>`, `desk-env subscription default coding <n>`, a repo's
  coding pin, and desk-q's and the Desk app's same writes. New work starts on the new login; a worker
  already paused stays on its own, as above. Never change it yourself because a login is at its limit.
- **At a real Claude limit, new coding work can move to another vendor.** With `desk-env subscription
  fallback` on, a repo coding on the Claude default walks its order (`desk/bin/pass/limit-chain.mjs`) while a
  limit holds its login: the first vendor usable (OpenCode Go's first row not off, with a model the
  repo's §3 `opencode-go` row names and its own limit clear; Codex's default login, signed in and not at its limit) takes new coding work, each
  vendor passed over named with why. Resumes, handoffs, fix and Fable tries, reviews and cloud sessions
  wait for Claude; a worker paused on Claude is requeued onto OpenCode Go from its transcript
  (`writeMoveHandoff`), never onto Codex. Every vendor full holds the batch until the first reset.
  Usage pacing never starts it, and a pinned repo is unchanged, but for one pinned to Token Pass.
  With that pin's credit read as used up or under the start minimum, its new coding work starts on the
  first vendor in the order usable, on that vendor's configured subscription and model, until the credit
  is back; everything else it has, and a credit that cannot be read, waits. The worker policy
  (`desk/bin/worker-policy.mjs`) allows that start only on the pass's record of it (`pinned`), with the
  pin, the setting, the order and the subscription read again. The pass says each switch and each
  return under ADVANCED (`fallback: ...`) and records the state in `fallback-state.json`, with the
  login the limit is on. Once the default is another login, that record and a `usage_hold` naming the
  old one hold nothing: the next pass writes the record lifted and clears the hold.
- **A review or checks can go on while a limit holds coding.** With config §3b "Independent activity
  during a hold" at `on` (unset is `off`), a pass starts a Codex review of the committed head of a
  ticket waiting at Stage 4b, or the §4 Pre-push checks on it, one at a time and never by a coding
  worker (`independent-activity.mjs`). It says so as `independent activity: started …`, or why none
  was. The answer reaches that ticket's Stage 4b session only at the same commit; a head that moved,
  or a claim that passed to another run, drops it. One refused before it started (no room in its pool,
  or no machine worker cap set) waits 30 minutes, and what else is due starts meanwhile. Resumes and fix tries still wait. Each run logs one
  line in `independent/runs.log` in the state directory.
- **A queue from before subscriptions is cleaned up on its first pass.** A record a pass from before
  left, of a login set aside at its limit or of a ticket waiting to move to another login, is
  cleared, and that ticket resumes its own session on its own login, as a paused worker does.
- **The pass's own model calls run on the repo's subscription too.** The decider, triage and its
  lane challenge, epic planning's headless calls, and the finders' and follow-steps' calls start on the
  login the repo's new workers start on (`call-login.mjs`): its subscription, never on another login
  with more room. At that login's limit no decider starts and its items wait for the next one, while
  triage and epic planning still run on it; a triage stopped at a limit names the login it ran on. A
  subscription no
  login here is signed in to runs none of them: triage fails naming it, and none falls back to
  another login.
- **A worker never reaches the orchestrator.** It runs with no setting sources, often on another
  login, whose agent registry the orchestrator is not in. So a park is only its park file and its
  `AUTOPILOT_PARK` line, read at the next pass; a gated write's exact text is the park file's
  `approve`.
- **A permission denial may be the filesystem, not the rule list.** Workers can only reach their
  worktree plus `additionalDirectories`. The lock directory (`DESK_LOCK_DIR`, default `/tmp`) and
  `/proc` (Linux meminfo) needed adding there; a `Bash(flock:*)` rule never could have fixed it.
  Check whether the path is reachable before widening a command rule, and after changing any
  spawn-path script, spawn one worker and read its briefing before trusting a batch to it.
- **A script refusing a key** (the merge driver's `--tickets`, `plan-batch`, `triage.sh`) is a
  mismatch between the argument and §4 Ticket key pattern, §4 Other work id patterns or the
  Tracker-`none` key forms, or a non-tracker key with no `<state>/tickets/<TICKET>.md`. Read the
  refusal, check the row and the file, and fix the argument or offer `/desk-setup`; never edit the
  pattern or the script mid-batch to get past it.
- **A PR the merge driver never touches** is usually on a branch other than the ticket's recorded
  `branch`, or based on something other than `<default>`. Check `gh pr view <n> --json
  headRefName,baseRefName` against `queue.mjs render`; a PR under a §4 Merge holds glob is skipped by
  design and is the user's to merge, with the command its needs-you item gives.

## Waiting on a process

Never `pgrep -f '<pattern>'` in a wait loop: the harness wraps each Bash call in a `bash -c` whose
command line carries the pattern literally, brackets and all, so the loop matches itself forever
(for example `while pgrep -f "[n]ode .*pass.mjs"`). Match on argv[0] instead, bounded:

```bash
for i in $(seq 1 60); do ps -eo args | awk '$1=="node" && $2 ~ /pass\.mjs$/ {f=1} END{exit !f}' || break; sleep 10; done
```

`desk-env heavy` lists suites, typechecks and dev servers the same way, excluding claude workers
whose briefings mention those words.

## Never patch a shared script mid-batch

A bad guard in the spawn path does not throw; it silently stops spawning, which looks identical to
"waiting on a worker". Change `pass.mjs`, `spawn-worker.sh` or the contract between batches.
