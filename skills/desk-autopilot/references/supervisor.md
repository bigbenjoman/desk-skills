# desk-autopilot: the supervisor

Part of desk-autopilot, read at Stage 4 when `run-by.mjs stage4` says `supervisor`, and in a session
opened from a supervisor's handoff. It binds exactly as the core `SKILL.md` does. Where it says
"above" or "below" of something this file does not hold, or cites a section in *italics* it does not
hold, that is in the core or in the file the core's reference table names.

### The supervisor

`supervisor.mjs` runs passes from launchd on macOS, or a systemd user timer on Linux, with no model in
the loop, so a batch keeps moving while no session is open and after a reboot. `install` (run inside the
repo, once per repo) writes the agent `com.desk-skills.supervisor.<slug>` (on Linux, that name's
`.service`, `.timer` and `.path` in `~/.config/systemd/user`, enabled with `systemctl --user`): a tick at login
and every 3 minutes (`--interval <s>` to change it), and within seconds of a worker exiting: the exit
file a worker leaves in the repo's state folder wakes a tick, which deletes the exit files its passes
saw. Exits landing while it runs get one more round, at least 20 seconds after the last, so a burst of
exits runs at most two passes, and a pass an exit woke counts no quiet pass toward stopping a worker. A pass
that recorded a fix, sync or re-review try no worker has started wakes its own batch the same way, for at
most three rounds in a row (§3b "Fix try: wake its batch", on unless set to `off`). On Linux, ticks stop at logout unless lingering is
on (`loginctl enable-linger`), and install says when it is off. On WSL, ticks run only while WSL is up,
and lingering does not keep it up: WSL stops once every terminal closes. Keep a terminal open, or add a
Windows Task Scheduler entry at logon that runs `wsl.exe --exec sleep infinity` (with `-d <distro>` if
the supervisor's distro is not your default), with "Stop the task if it runs longer than 3 days" turned
off; install says this on WSL. `uninstall` removes it, and no further passes run for that repo. `status` shows the agent, the
batch and the log's tail. Each tick, for a batch handed over at Stage 4:

- skips while a pass holds `<state>/orchestrator.lock`, or the previous tick's pass still runs, and
  logs the skip;
- first reads every declared config row through `desk-env get --json`. A fatal error (a value the
  row's reader refuses today, such as `none` beside another item) runs no pass and spawns no worker
  that tick, logs the row, and pushes one notification naming the row, the item and the form
  expected, not repeated while the row stays as it is (a row fixed and then broken again is pushed
  again). Such a tick still stops a decider past its time and watches the merge driver, as an idle
  tick does. An error that is not fatal never blocks
  (`desk-env drift` reports it). `DESK_CONFIG_PREFLIGHT=off` turns the check off: in a tick's
  environment, or set when `install` runs, which carries it into the installed agent; the log then
  says the check is off;
- runs `pass.mjs --json`, passing on only the approvals recorded with the batch (`approved.workers`
  as `AUTOPILOT_USER_APPROVED=1`, `approved.base_push` as `AUTOPILOT_BASE_PUSH_APPROVED=1`). It never
  grants one it was not given, so a batch whose `ask` was never answered spawns nothing and the pass
  says why;
- where the base is behind and §3 `batch-base-push` is `ask` with no `approved.base_push`, the pass
  records `base_push_ask` on the queue rather than listing it as waiting, so no decider takes it:
  `/desk-needs-you` asks it once as the batch's `base-push` item, and its `approve` sets
  `approved.base_push`;
- where a base sync fails (its push refused, the base not fetched or not recreated) while that holds
  every spawn, or meets a conflict no fix try is left for whether or not it holds any (then marked
  `holds: false`), the pass records `base_sync_stuck` on the queue:
  `/desk-needs-you` lists it first as the batch's `base-sync` item, naming the frozen tickets, the
  failure (a conflict's files among it) and, for a refused push, the command that pushes the base, and
  the next pass that finds the base current clears it;
- where a base conflict goes to a fix try, the pass records `base_sync_failing` on the queue from the
  first pass that meets it: desk-q and the check-in digest show the base as not syncing, with the try
  that has it. A try whose push lands on the base starts the next conflict's tries afresh, and tries
  spent on one head of the default branch leave one more once it moves;
- appends the report to `<state>/supervisor.log`;
- sends one desktop notification, titled with the repo, for the pass's `push` entries the last
  notification did not carry (the check-in digest, a production-broken park), or for a pass that
  refused or failed. This replaces Stage 6b while the supervisor runs;
- starts the merge driver while tickets are still to merge and no driver holds the repo's lock (`repo.lock.d`
  in the standing batch's `merge-driver` state folder), where §3 `autopilot-merge` and `pr-merge-green` are both `yes` or the
  batch's `approved.merge` is `true`. Declined, it starts none, and each green PR the pass lists as
  `READY TO MERGE` goes to the next check-in digest. One driver runs for all of the repo's batches
  (`merge-driver.sh --all-batches`, its log the standing batch's `merge-driver.log`): each sweep it
  lists the author's open PRs once, then runs one loop for each handed-over batch with a merge grant,
  onto that batch's own base, logging to that batch's own `merge-driver.log`. A red base holds only
  its own batch. It points the lock of each batch it merges for at itself, so the batch reads as having a driver, and
  leaves a batch whose lock a driver of its own holds;
- when a pass needs the person, starts the decider (`decider.mjs`): one fresh headless session per
  repo at a time, at low effort, given only that pass's report and `references/orchestrator-recovery.md`.
  It settles what those rules let you do without asking (a requeue of a lane A, B, D or E worker's park that
  needs more agent work, and where §3 `autopilot-judgement` is `yes`, taking the recommended option of
  a park on a take call: answered, requeued and logged as the decider's) and hands the rest to the check-in digest, which lists it (`<state>/handed.json`).
  A lane C park, a lane D parked at triage on its design, and anything needing a §3 row that is not `yes` go to the digest without a
  session; an item handed on and not answered since starts none, and an answer to one (`answer.mjs`,
  the digest's included) runs a pass again even in an idle batch. An item is its ticket, class and
  subject (the PR it names, else its specific terms; an outage line, the check it holds), so a wait
  reworded stays one item. A wait line the pass stops listing stays on the digest for 2 hours, and
  listed again in that time it simply goes on; one whose ticket is done, that was answered, or in an
  idle batch leaves at once, as does a park. One that comes back within 24 hours of leaving,
  unanswered, goes back on the digest without being handed on again, its repeat count one more
  (`<state>/handed-gone.json`). A decider still running after 15
  minutes is stopped and its items handed on as `decider timed out`. What each session cost, settled
  and handed on goes in the next report in `<state>/supervisor.log` and in the batch notes;
- where a ticket's pin sets the `question-handling` lever (`question-arms.mjs`), pushes a park it
  hands to the digest at once: every one on `one-at-a-time`, a blocking one on `mixed` (another
  ticket is held behind it, or nothing else is running). Each tick, under the batch's lock, pushes
  every such park still handed on and unanswered that no push and no check-in digest has presented,
  so one is sent once, idle ticks included. Nothing settled by the decider is pushed, and nothing
  between 22:00 and 08:00: a park handed on then is pushed once they end, unless a digest lists it
  first. With the lever off, or on `batched`, nothing is pushed but as above;
- at an idle check-in with no worker running in any of the repo's batches, pushes the one item
  needing you that frees the most (`unblock-pass.mjs`): of the repo's items that have waited 2 hours
  or more (a failed ticket counted from its failure), the one holding the most tickets, a stuck base
  sync holding them all, ties in needs-you's order. Each wait is pushed once, recorded for the repo in
  `<repo state>/unblock-pushed.json`, so a pass in between never sends it again, and a new park on
  the same ticket is a new wait. §3b "Unblock pass" set to `off` stops it;
- after its passes, under §3b "Unblock pass" at `report` or `on`, runs the unblock pass
  (the same script): where no worker has run for §3b "Unblock pass: idle passes" and a ticket is
  blocked, or one root has held enough tickets for long enough (the two rows after it) whatever else
  runs, it logs a `would do` line for each root of the unblock map in the standing batch's
  `supervisor.log`, and keeps it in `<repo state>/unblock-ledger.jsonl`, once for the same root, action
  and question. While a queue of the repo's cannot be read it names that queue instead. At `on` it also
  makes desk's own repairs on every tick, at most 3 (`unblock-acts.mjs`): a stopped merge driver
  started again (the first of the 3, by this tick, straight after the step; a driver the supervisor
  starts without the step's asking is recorded and counted too, and waits for the next tick where this
  one has made 3 repairs), a failing check's §4 Health fixes run, placeholder values put back in a waiting ticket's env file, the put-off register's duplicate lines
  merged, a worktree that §4 Generated files alone freeze freed (their diff is saved under
  `<repo state>/unblock-diffs/` first, and one other changed file leaves it all to the person), one
  PR opened to remove the design folders the default branch tracks where a design ref has a different
  copy (cleared once that branch no longer tracks them), a Jira description's field copies and repeated
  design lines removed with a comment (`unblock-fields.mjs`), one ticket filed for each generated file
  or version counter two open PRs both change (`unblock-counters.mjs`), and, while a slot is free and
  its candidates were refused (`unblock-backlog.mjs`), one refused for missing criteria admitted with
  the criteria triage drafts written in, and those with a question on a reserved topic put on needs-you
  as one item. Each has a ledger line with its result, and one that cleared is on the map as already cleared
  for 7 days. After them, within the same 3, it sends review and fix tries (`unblock-tries.mjs`), at most
  §3b "Unblock pass: tries a day" in a UTC day and none where that row is unset: one fresh review of a PR
  out of review tries that 3 or more tickets wait behind, and a merge of the base into a red PR behind it.
  Each is queued for the next pass to start in a worker slot. It stops on a PR after 2 tries that change
  nothing it frees, and Needs you then says what was tried. At `report` it only says them;
- after its batches, rebuilds each repo's unblock map (`unblock-refresh.mjs`) where an input has
  changed or the last build is 10 minutes old, for the page `w` opens in desk-q;
- once a pass reports the batch idle, runs nothing more for it until the queue changes (a new batch,
  or a ticket admitted or requeued into this one), a park is answered, or, with anything parked,
  failed or held behind a blocker in no batch, `DESK_IDLE_RECHECK_MS` (30 minutes) passes, or
  `DESK_RUN_RECHECK_MS` (2 minutes) while a park waits on an Actions run, a PR's checks or a lock slot,
  or a park's timer or a failed ticket's retry falls due. A pass asks
  GitHub whether a held ticket's outside blockers landed at most once in that interval, busy batch or
  idle;
- once a pass found nothing that could start, with no worker running, and changed nothing, skips the
  batch until something a pass reads changes (its queue, its tickets' PRs and its epic or promotion PR,
  comments on them included, a blocker in another batch, a named batch's base at origin, the
  config, the installed desk), a held
  ticket's date or condition comes, a time its queue names (a park's timer, an upload's throttle) or
  a failed ticket's retry falls due, or 30 minutes pass. A pass that left work to the next one (a read
  that failed, a try waiting for a worker, a live read, check build or shadow review still out, a
  rerun in its cooldown) is never followed by a skip. Its log says `skipped as unchanged`. What ends
  an idle batch's rest ends this one's too.

On macOS, while any of the repo's batches has a running worker, a handed-over batch is not yet at
rest (idle, or skipped as unchanged), a pass is about to run, or the merge driver runs, each tick holds idle system sleep off with a timed `caffeinate -i` (the
display may still sleep), renewed before it lapses and recorded in `<repo state>/keep-awake.json`. A
tick that finds none of those stops it; a supervisor that stops lets it lapse by itself. Linux is
unchanged.

A batch not handed over gets no pass, so the supervisor never runs one before Stage 3 has asked; the
log says so once per batch.
Handing over does not hand over the person's side: answers (Stage 5), relaying a gate (Stage 6c),
recovery the decider handed on, and the close-out are still yours, read from `<state>/supervisor.log` and `queue.mjs render`
rather than a loop. A pass you run by hand while the supervisor's holds the lock refuses; run it again.

#### Handing a batch to the supervisor

Config §3b "Batches run by" says who runs a batch once Stage 3 has asked. `run-by.mjs stage4` reads
it: `session` runs the batch in this session through `/loop`, whether or not a supervisor is
installed. `supervisor`, or an unset row (said once as a `note`), hands the batch over, first
installing the supervisor without asking when `supervisor.mjs status` does not exit 0; an install
that fails exits 11 and runs the batch in the session, and the report gives its `error` and `retry`
command. On a computer with neither launchd nor a systemd user manager that answers (`systemctl
--user`), the row reads as `session`, and the `note` says why the supervisor cannot run.

Once the batch is handed over, the session does not stay open to watch it:

1. Write a handoff to the main checkout's `.handoffs/` (`<§2 Primary repo root>/.handoffs/<yyyy-mm-dd>.md`,
   `-2`, `-3` and on for a name already taken, as the handoff hook names them). It names the batch
   and its tickets, the approvals recorded with it, where its log is (`<state>/supervisor.log`, and
   `supervisor.mjs status` for the tail), and how to come back: a fresh session in the repo (a
   `/clear` there reads the latest handoff) asked to pick the batch up, or desk-q to follow it.
2. End the turn. Schedule no wakeup and start no `/loop`, no monitor and no merge driver: the
   supervisor runs the passes, starts the driver and brings both back after a reboot.

For an epic's batch the handoff also says that every command for it takes `--batch <EPIC>`.

A session opened from that handoff shows the batch from `supervisor.mjs status` and `queue.mjs
render` (`queue.mjs render --batch <EPIC>` for an epic's batch), then deals only with what waits on the person: parks, answers (Stage 5), gates to relay
(Stage 6c), the items the decider handed on (`<state>/handed.json`) and the close-out. It runs no
pass of its own, and starts no loop or driver, while the batch stays handed over. It arms no
monitor either: no status watch, no PR watch and no memory watch (*Commands*), each a wake-up that
costs a model turn while the supervisor already runs the batch. It
says once that the supervisor is running the batch, and when asked what moved, runs `desk-q delta
<repo>`, which prints only what changed since its last call.

**Standing intake** keeps the supervisor fed between sessions. Where config §3b "Intake query" names
a Jira query and §3 `autopilot-workers` is `yes`, each tick runs `intake.mjs` first, which searches
at most every 15 minutes. Each new ticket the query finds is triaged once (`triage.sh`, three a
run, the rest the next) and admitted (`queue.mjs admit <KEY> --by intake`) with no Stage 3 plan
approval. The ticket is held behind any open blocker in the batch, and behind any blocker in no
batch until it is Done in Jira and its PR has merged to the batch's base (the pass lifts that hold);
one blocked by a ticket in another live batch joins that batch. The tick's report in
`<state>/supervisor.log` says `admitted <KEY> by intake`. With no batch, or one whose tickets are
all done with no PR open, it starts one (`standing-<time>`), already handed over. A batch with a
failed ticket, or on a base, is left alone. The search reads one page of
100, and a full page is reported every time. A lane C or D ticket goes to the check-in digest instead,
as does a blocking lint finding, open triage questions, size L or XL, or a blocker that failed in
the batch: each is listed with the reason, never asked. Once the ticket is fixed,
`intake.mjs forget <KEY>` lets the next intake try it again. A batch still being planned in a
session, an empty one just made by `queue.mjs init` included, gets nothing until it is handed over. With the row unset or `none`, no intake runs. The
register is `<state>/intake.json`. Feature-mode epics are never taken in this way: they keep their
spine and owner-table approval.

**The Sentry watcher** runs next, where §3 `sentry-read` is `yes` and the §4 Sentry rows and §3b
Sentry anomaly rule are set: at most every 5 minutes, `sentry-watch.mjs` lists the issues in §4
Sentry projects and environment matching the rule's query and records each once, by Sentry id, in
`<state>/sentry.json`. One under the rule's events or users is checked again each poll for 24 hours.
For one at or over both, the watcher itself starts `investigator.mjs` (its log in
`<state>/investigators/`), one at a time per repo: while one runs, the next waits for a later tick.
Short of §3 `investigator-run` `yes`, at §3b Investigations per day, or with no investigator
installed, it goes to the check-in digest with its Sentry link instead;
`sentry-watch.mjs clear <issue id>` takes it off. A failed Sentry call records nothing, the tick's
report says why, and the next tick polls again. With the investigator on and §3b Expedite label unset
or `none`, each poll's report says the Bugs it files will not be expedited.

**The investigator** reads the issue and its latest event from Sentry. Where an open ticket in §4
Jira project already names the issue's short id, it files nothing and adds the latest event count to
that ticket as a comment. Otherwise a fresh, low-effort headless session reads an export of origin's
default branch at one commit, with Read, Grep and Glob alone. It is given what the event says with
personal data taken out (no request, user, breadcrumbs or local variables), and answers `bug` or
`none`. For a bug, the investigator lints and creates one Bug in desk-jira's template Bug layout. The
Bug carries §3b Investigator labels and Expedite label, a size, and the §4 Priority asked for. Where
that is one of §4 Priorities only you set (or, with that row unset, one of the top two §4 Priority
names), it gets the highest one left, and its case goes to the digest. Then the investigator pushes it (`intake.mjs push`). For `none`, it files nothing, and its
reason goes to the digest with the Sentry link. It writes only
`<state>/investigators/<issue id>.result.json`. Each tick, whatever §3 `sentry-read` says now, the
watcher records that result on the issue in `sentry.json` (`result`, `ticket`, `reason`). It adds
the session's cost to `<state>/investigator.jsonl` and the batch notes, as the decider's is
recorded. A session still running after 10 minutes is stopped by the investigator, which files
nothing and records `timed out`. An investigator still running after 20 minutes is stopped by the
tick, its process group with it (killed outright on the next tick if it lingers, after which its pid
is forgotten), and recorded `timed out`. An investigation that started no work (no cause, a failure, a
time-out, or a Bug filed and not admitted) also sends one notification naming the Sentry issue, any
ticket and why, on the tick that settles it. No Jira write starts after 12 minutes, which leaves the
create and the push their whole time before 20, so a stopped one has pushed nothing.

**By hand**, `/desk-admit <TICKET>...` makes the same checks now on the tickets the person names and
admits each that passes into the supervisor's batch (`intake.mjs admit`), with no query needed;
what fails a check comes back to the person with why, not to the digest.

**Rules before the model.** config §3b "Triage rules first" runs the checks that need no model
before triage's model reads the ticket (`triage-rules.mjs`, run by `triage.sh`). At `on`, an
admission settles a ticket with no model call where its Jira Repository field names another repo set
up for desk (admitted there, as plan-batch does), names a repo not set up (refused, saying so), it was
filed for a promise finding another repo raised (refused, naming that repo; intake refuses it at
`shadow` and `off` too, after the model), it has a blocking lint finding
(refused with the line), or a Blocks link names a ticket in no batch that has not landed (intake
holds it, register outcome `held`, and settles it again each run until the blocker lands; by hand it
is refused, to admit again then). Size L or XL, or a pending priority proposal,
sets lane C in code with no lane challenge, and a required field §4 Field defaults fills is written
first (`desk-jira fill-defaults`, under §3 `jira-edit`). Facts that could not be read settle nothing.
A session's own triage and an epic's children always get the model's record. At `shadow`, the
default, the verdict is only recorded beside the model's (the record's `rules`). Every admission logs
`triage: <KEY> made N model call(s)`.

**Semantic checks, optional.** config §4 "Triage semantic checker" is `off` by default. Set it to
`on` (existing command-valued settings also enable it). If the deterministic rules have left a ticket
to triage, both checks, its initial pass and the lane challenge use the coding subscription: a
Codex login on its approved fixed model, or a Claude login on config §3b Worker models' `high`. Their answers are recorded as `semantic` and included in the
initial prompt as advice. A missing route, failed call or malformed reply leaves the ticket held and
its previous triage evidence available for a verified retry; plan-batch lists it under HELD FOR TRIAGE.

**Codex for the semantic checks, by hand.** `levers.mjs decide <repo> admission-model paired` also asks
Codex both questions, on the repo's reviews subscription, and records each pair of answers; the coding
subscription's is still the one used. In the repo, `admission-model.mjs status` lists what `codex` still
needs and each difference to read. Read one with `show <pair>`, put it to a model that gave neither
answer, and record what it finds with `rule <pair> --judge <model> --verdict <pass|fail|unsure> --why
"<reason>"`. A blocker met later that Codex passed, beside the other model or alone, is ruled `fail` the
same way, on the pair `show <ticket>` prints. At `codex`, Codex's
answer is used, and the coding subscription is asked only where Codex gives none, the record saying why.
Where that evidence stops standing (another finder model, a changed prompt, a miss ruled later), it runs
as `paired` until it does again. `status` also counts the paired checks Codex gave no verdict on, with the
latest reason. After five in a row needs-you lists one item for the repo, `admission-pairs:repo`, with that
reason. The next check Codex answers drops it, and so does setting the lever back to `config`.

**A route that cannot run triage** (an OpenCode Go pin, a login signed out or set off, a model desk
cannot verify, or a login the API refuses at the call) tries no other login and counts against no ticket. Needs-you lists one item for the
repo, `triage-route:repo`, naming the route and the step to take, and intake says both in one line,
however many tickets wait: a repo with no batch yet has no item, so that line is all there is. The next
triage that runs drops the item.

**A route no worker can start on** (a model the policy refuses, a key its provider refuses, a Codex
setting desk cannot verify) is held once for the repo, not once a ticket (config §3b "Hold a refused
route"). Its tickets stay ready to run, needs-you lists one item, `route-hold:<id>`, naming the reason and
each ticket with its batch, and a pass checks the route every 10 minutes. Put the subscription right and
leave the tickets alone: the first check that passes lets them start. Never requeue them one by one, or
move them to another login.

On Claude, triage runs only the reads it needs. A hook, `triage-tool-check.mjs`, decides every tool call:
one plain git read at a time, from a short list of subcommands and options, on revisions that are plain names
of commits, and the Read tool on the files git tracks, the triage records, the design snapshots and the routing
rules, never an env file. An `@path` in ticket text stays text: the CLI attaches no file for it. The hook is checked
before each call, and triage holds where it does not work. The refusals `worker-settings.mjs` writes for triage
stand behind it.

The `triage-model` lever puts the call that writes the record, and no other, on a cheaper model on a Claude
route: `levers decide <repo> triage-model sonnet`. One ticket in five, picked by its key, is triaged on the usual
model too. The usual model's whole record stands where the lanes differ or Sonnet gives no valid one, and
the record's `lane_model` says which model wrote it and why. A fourth difference in the first 20
comparisons stops it: triage runs on the usual model, with one item in the Inbox, until the lever is set again.

On Codex, every one of those calls runs under a Codex permission profile (`triage-profile.mjs`) that denies the
home folder, desk's state, the credentials and the checkout's env files, and opens only the checkout,
the triage records, the design snapshots and the desk skills. On macOS git cannot run below a denied
folder, so each folder above the checkout is closed entry by entry instead: the names in it can be listed,
and a file made there while a call runs can be read. The profile is probed before each call, and triage
holds where a read of the checkout fails, naming which, where Codex does not enforce it or where a Codex
config sets `sandbox_mode`, which switches it off.

#### Raising a ticket from an event: push

A producer that raises a ticket from an event (the Sentry investigator, or any other) admits it with
`node ~/.claude/desk/bin/intake.mjs push <KEY> [--json]`, run from inside the repo. Push needs no
intake query and does not wait out the 15 minutes. It takes intake's lock, waiting while a standing
intake holds it, so the two never triage one ticket twice. Then it reads intake's register and runs
the same batch gate, triage and checks. A ticket it admits is recorded as `by: push`, and a
supervisor tick starts at once, whose report lists it. Before pushing, the producer must have
created the ticket in §4 Jira project (its key matches §4 Ticket key pattern) and made it lint-clean
(`desk-jira lint`). §3 `autopilot-workers` must be `yes`. The exit code says what happened:

| Exit | Meaning |
|---|---|
| 0 | Admitted, its batch named, or admitted in the repo its Repository field names. Or already in the queue, the register or another batch, or done in Jira: nothing changed (`--json` adds `"unadmitted": true` where the register had handed it to the digest or kept it for a batch not handed over) |
| 10 | Not admitted yet, and pushing again later may admit it: its triage failed, a standing batch could not be started, another intake held the lock for 30 minutes, or a rule held it until a blocker lands |
| 11 | Not admitted until the person acts, with the reason printed: a key that does not match the pattern (refused before any Jira call), §3 `autopilot-workers` not `yes`, a batch not handed over or on a base, an epic, a ticket routed to another batch, or one handed to the digest (lane C or D, a blocking lint finding, open questions, size L or XL, or a third failed triage in a row) |
