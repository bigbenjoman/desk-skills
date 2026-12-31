# desk-autopilot: stalls and spend

Part of desk-autopilot, read at Stage 4 in the session before the first pass, and whenever a pass
reports a stall, a budget or model hold, or a handoff. It binds exactly as the core `SKILL.md` does.
Where it says "above" or "below" of something this file does not hold, or cites a section in
*italics* it does not hold, that is in the core or in the file the core's reference table names.

## Stalls and spend

**A session's loop never loses its next tick.** When a pass returns, schedule the next one and record
it (`queue.mjs next-pass`) before acting on what it printed, whatever its exit, a crash included: a
long pass, a PR opened or a failed spawn handled after it must not end the turn without one. The
handoff hook holds you to it: a turn that ends with no next pass recorded is blocked once, and once
no pass has run for twice the loop's interval your next turn is told to re-arm the loop now; recording
the next pass logs the re-arm for needs-you. If you cannot re-arm it, say why with
`loop-tick.mjs could-not "<why>"`. A pass run by hand in another session, with no `--next`, leaves the
loop with the session that recorded its next pass.

**The loop paces itself.** Take the next pass's delay from `loop-tick.mjs pace`, its `seconds`: 60
after a tick that saw the batch change, doubling while nothing changes, never over 270, under the
5-minute prompt cache. Schedule the next tick at it and record it with `queue.mjs next-pass
+<seconds>`. Between passes, read what changed with `desk-q delta <repo>`, which prints one line per
change and nothing when nothing changed, rather than rendering the queue. A session for a batch the
supervisor runs arms no monitor at all (*Handing a batch to the supervisor*).

Spend follows config §3b. Where "Autopilot batch budget (USD)" is `none`, leave `budget_usd` unset so
`pass.mjs` never stops spawning, and do not surface a running total as a finding. Where a cap is set,
`pass.mjs` stops spawning at it and says so. The per-worker budget is a runaway guard, not a cap on
asked-for work. Precedence: batch: the queue's `budget_usd`, `AUTOPILOT_BATCH_BUDGET_USD`, config,
`none`; per worker: `AUTOPILOT_BUDGET_USD`, config, `25`. A malformed value holds spawns (batch,
under `STALLED`) or fails the preflight (per worker); fix the value, never strip it. A worker whose
session stops at the per-worker budget, often with its work done but not committed, is not failed: the
next pass queues it (`resume=budget`) and resumes it once in its own session with $5 more (that run's
`AUTOPILOT_BUDGET_USD` is 5: the cap counts only a resumed run's own spend), told to commit, push and
finish its stage. It waits like any spawn while the
batch budget is spent, and the report says so. A second stop in that session parks it, naming the
budget and whether its worktree holds uncommitted work.

An approved lane C ticket's worker (`intake.mjs admit --approved-lane-c`) has a budget of its own, $40
a session, in place of the per-worker one. On Codex, which has no cap of its own, `codex-worker.mjs`
prices the run as it goes and ends it there, parked with its changes left in the worktree.

**Every park, hold and stall is timed by its cause** (`stuck-time.mjs`). Each pass records in the
repo's `stuck-intervals.jsonl`, and in the ticket ledger where that lever is on, when a ticket was
parked (its park kind and failure class) or kept waiting by a hold (usage, by which: the login's own
limit, a limit on one model, pacing, or an escalation waiting on
it; memory harm by signal or low memory, the lock or the test lock queue, a collision, a red base, a
gate reviewer down), and when that ended. desk-q's repo screen and the levers report show the week's
hours per cause, the tickets affected and the top causes, each with the tracking issue
`node stuck-time.mjs link <cause> <issue>` set; parked hours per ticket is a lever guardrail. The
local Levers Trends page adds, for tickets shipped in the last 30 days, each one's hours held by those
usage causes, your minutes per park and per escape, and the Codex and OpenCode Go allowance per
shipped ticket (`hold-hours.mjs`). It also shows each shipped ticket's use of each account's 5-hour
and weekly limits at the quota calibration runner's weights, scaled by a calibration from the usage
ledger's readings, with headless and interactive use fitted apart. Beside that are the part of each
day's weekly rise that local use does not explain (the outside or cloud share) and a weekly trend
standardised to the whole record's mix of ticket sizes (`quota-per-ticket.mjs`). And it shows each
repo's hours a week with no worker running while a ticket was stuck (`idle-hours.mjs`), counted in
half-hour slots; a slot no pass ran in is left out, and a week with none counted shows no data. Only
the local Levers writers render it, so it is never in a page shared beyond this computer.

**Quota and cash are kept apart, per subscription** (`quota-snapshot.mjs`). Once a UTC day the
supervisor records each Claude, Codex and OpenCode Go subscription's use of each window, with the
reading's own time; a failed reading is recorded with its reason and no number.
`node ~/.claude/desk/bin/quota-snapshot.mjs report` prints each one's share of its 7-day limit used per
day for the last seven days, then its fee and overage per month. The cash comes only from
`~/.config/desk/billing.md`, filled in by hand (`/desk-setup costs`), and a month with no entry prints
`unknown`, whatever the Fees table says.

**Plan cost per verified task** (`usage-ledger.mjs plan-cost <YYYY-MM> [--rates <file.json>]`, which
only a person runs) splits each subscription's entered fee for a finished UTC month over the tasks accepted in it, as JSON. Retries,
failed tasks and the unused part of the allowance are in the figure; use beyond desk's own runs is shown
apart and charged to no task. What no reading shows as used or unused could be either, so the cost is a
low and a high figure (`estimated`), or one (`measured`) where nothing is unread. Tasks compare within one repo and one size. The overage, the quota in
points, the API-price value of the runs and the accepted tasks are separate fields. A figure that
cannot be known is `insufficient_evidence` with its reasons. Those are no accepted task, unlike
workloads added together, a run with no quota reading (a task whose reviews ran on a second plan has none for that plan), or a fee
not entered. Pounds need a rate in the
file's `fx`. Each subscription also carries a forecast of how many more attempts it has room for in the
next seven days, with the window that limits it, its assumptions and what is uncertain.

**Allowance per run, by stage and launch kind** (`allowance-runs.mjs`).
`node ~/.claude/desk/bin/allowance-runs.mjs [--days <n>]` reads the usage ledger's runs that ended in
the last 14 days (or n). For each run it takes the rise in its login's 5-hour and 7-day readings and
splits it evenly with the other Claude runs live on that account (a Codex or endpoint run spends
another subscription). It prints the points per run and per merged ticket (a ticket requeued since its
merge does not count as merged), by the stage each run started at and by launch kind (fresh, fix,
review, resume). Beside each window's figure it prints the list-price dollars of that figure's own
runs. Two kinds of run count as unknown, never as 0: a run
with no reading, and a run on an account the machine profile's `shared-accounts` row names
(`<account>[ until <YYYY-MM-DD>]`, comma-separated) before that date. A figure behind fewer than 20
runs prints as too few to estimate.

**The weekly score a token cut has to move** (`cohort-score.mjs`).
`node ~/.claude/desk/bin/cohort-score.mjs [--from <day>] [--to <day>]` takes each UTC week's admitted
tickets (Sunday to Saturday), per repo, and prints what they cost within 14 days of admission over the
unique merges to main they produced in that time, parked and failed tickets' spend included. Merge
yield, size mix, merges, guardrail rates, quota and cash print beside it. A week gets no figure until
its last 14 days have passed, when a day it needs fails the coverage check of `usage-ledger.mjs
reconcile --week`, or when the repo's ticket ledger lost a record since the week began or lacks an
admission or a merge of the week's that its queues hold. A ticket with a merge recorded with no PR has
its merges read from GitHub instead, each at GitHub's merge time; a week that may hold one gets no
figure while GitHub cannot be read or shows none of the ticket's PRs merged by then to match it. The
coverage check reads the session transcripts, which are kept for a limited time, so run the score soon
after a week matures.

**A batch with work ready and nothing moving gets a named diagnosis** (`stall-sentinel.mjs`, config
§3b "Stall sentinel" and "Stall hours"). Once every pass for "Stall hours" (unset: 3) has had ready
work and no spawn or merge, the pass logs one diagnosis in `stall-sentinel.jsonl`: each held ticket's
hold and the row behind it, and whether a hold on slots disagrees with the workers running. A soft hold
(priority, the per-file collision budget, a slot reservation while slots are free) is relaxed once,
for the highest ranked ticket it held: at `on` the next pass starts it past those holds where a slot
and its hard holds allow; at `shadow` (the default) the pass only logs the release it would make. A
hard hold (full slots, memory, the usage limit, a red base, an unmerged blocker, the test lock, its
worktree in use or its push waiting on the preview-build slots, a question for the person) is never
relaxed. Two passes after the release with still no spawn or merge,
or at once where every hold is hard, the person gets one push naming the rule and the tickets held,
and a line in the check-in digest; the same rule is not pushed again in that stall.

**A worker hung past twice its progress deadline is restarted once per head** (`desk/bin/pass/deadlines.mjs`,
config §3b "Restart a hung worker"). One that has written nothing but waiting, with no progress and
no test run inside its deadline, for twice its deadline is, at `on`, stopped, parked as wedged and
requeued from the stage it hung at (Stage 0 if it hung before Stage 3), with a line in the check-in
digest; at `shadow` (the default) the pass only says it would, once per hang. A worker it cannot stop
is neither parked nor requeued. Hung again at the same head, it is not restarted: its NOT PROGRESSING line goes
to the person, naming the restart. Each step is in `stall-restart.jsonl`: read a week of shadow lines
against their session logs before setting `on`.

**A worker that repeats the same failure is recorded, never stopped.** Once its session has run one
command that failed with the same error three times, the pass writes a shadow line to
`no-progress.jsonl` in the batch's state folder and leaves the worker alone. The report below compares
those sessions with unflagged ones of the same ticket size and start stage from a matched turn: the
share that reached a green head afterwards and the dollars spent. Read 14 days of it before proposing
that such a session be stopped, and only where flagged sessions recover clearly less often:

```bash
node ~/.claude/desk/bin/no-progress-report.mjs [--days 14]
```

**Waits code can settle are settled by code** (`pass.mjs`, config §3b "Reconcile typed
waits", unset `off`, and one row per rule). Straight after the clears-when checks, each pass records
done a waiting ticket that is Done in Jira with its own PR merged, drops a step of the person's marked
Done and clears its not-now, releases a hold whose blockers are all on the base, types an unreadable
clears-when naming one other ticket as `ticket <KEY> done` (one naming several is said once and left),
and retries a failed ticket on a timer or changed evidence, at most twice per ticket, failure class
and head, putting the third failure to the person. Each settle is in `reconcile.jsonl` and the digest's
Taken for you; at `shadow` the pass changes nothing and says each would-do once.

**The decider gets judgement items only** (`decider.mjs judgementSort`, config §3b "Decider: judgement
items only", unset `shadow`). Before a session starts, each item is sorted by its cause. One a code step
settles once that step's preconditions hold (an unreadable clears-when naming one other ticket, under
"Reconcile: prose waits on one ticket" at `on`, read through the step's own predicates in
`reconcile-modes.mjs`) is left to that step at `on`. Only the park itself is, never a line the pass
prints about its ticket, such as that step's settle refused. Two never reach the decider: a held
ticket, which the pass's parked list leaves out (`desk/bin/pass/report.mjs` `ownParks`), and a failure on the
retry rule's timer, which the pass lists as waiting on nobody. One in the judgement list
(an acceptance-criteria change, a scope conflict, a product question, a failure still unexplained after its
timed retries) goes to the session, and so does one in neither, logged as `unclassified` in
`decider.jsonl`. At `shadow` each item still goes, and each it would have left is logged as
`would-skip`. The session's settings are no wider for it.

**Every ask is recorded step by step where the ledger lever is on** (`ask-ledger.mjs`). An ask is a
park handed to the person or the decider, keyed `<KEY>:<park.since>`. The ticket ledger records it
raised, presented (by push, the check-in digest or the decider), answered (by the person, with the
session it came from where one is named, by the decider, or by default when a pass takes a recommended
option) with its latency from the park, and acted on by the next worker. Each step is written once, and a write that fails is a line in the report.
Each pass then measures what each step cost (`ask_tokens`), in tokens and list-price dollars: the
parked round from its park write to its end (a lower bound), the decider's session over the items it
listed or the person's session between its answers (approximate; an answer from a shell costs none),
and the next round to its first stage marker, cache reads and writes apart. A step that cannot be read
whole, a killed worker's, is marked incomplete, never 0.

**Worker main chains write to the 1-hour prompt cache; review seats write to the 5-minute one.**
`spawn-worker.sh` unsets `FORCE_PROMPT_CACHING_5M` for the worker and its preflight. Triage's two
passes (`triage.sh`) and the decider (`decider.mjs`) each set it to `1`. The usage probe leaves it out
(`usage-probe.mjs probeEnv`): its calls send the same prompt, often more than 5 minutes apart, and its
cache reads fell from 98.9% to 65.4% of its prompt on the 5-minute cache. Moving any of them costs more. A worker often goes more than 5 minutes between
requests (a test run, a CI wait, a review round). On the 5-minute cache it would write its whole prefix
again after each such gap, where the 1-hour cache writes it once and then reads it. A review seat ends
within minutes, so the 1-hour cache would charge its higher write price (Opus list: $8/M against $5/M,
`worker-cost.mjs MODEL_PRICES`) for writes nothing reads after five minutes. Both weigh the same
against the usage limits, so cost alone decides. This rests on the cache report
(`desk/bin/cache-report.mjs`), which splits each caller's cache writes into 1-hour and 5-minute ones
and prices them. Its before/after mode (`--before <from>..<to> --after <from>..<to>`) compares each
caller's write dollars per request and per session across a TTL change: read across DS-649, which
moved the review seats to the 5-minute cache, for DS-650's keep-or-revert check. That closed the
cache-TTL audit (DS-1439) with no change. `tests/test_spawn_worker_agents.mjs` holds the worker's
unset override, and `tests/test_desk_q_usage.mjs` the probe's. `tests/test_triage_claude.sh` and
`tests/test_decider.sh` hold the review seats' `1`.

**Review rounds that re-read identical inputs are counted, not skipped.** Each round's findings row holds
a versioned fingerprint of what it was about to read (`review-fingerprint.mjs`: the commit, the base and
its commit, where its range starts, the PR's state and description, the ticket's text, the seats and the
review instructions).
`node ~/.claude/desk/bin/duplicate-rounds.mjs [--days <n>]` (21 by default) prints, per repo, the count
and dollars of rounds whose fingerprint matches an earlier round on the same PR. A round with no
fingerprint is listed as unknown, never as unique, and fingerprints of two versions never match. It is
read-only, and nothing in a review reads a fingerprint.

**What a review costs one week against another** is `node ~/.claude/desk/bin/review-cost-report.mjs
[--week <last day>] [--against <last day>]` (the last seven full UTC days against the seven before):
dollars, cache writes and run counts per review, for the same repo, starting stage, model, login, effort
and PR size. It prices the Claude seats' recorded tokens only and says what that leaves out, how many runs
it could measure and how many PRs it could size. A group with under 20 measured runs in either week is
marked too few to compare. It is read-only, and its figures are the usage ledger's, so they go in no PR.

**What later rounds would have missed with fewer seats** is `node ~/.claude/desk/bin/rereview-seats-report.mjs
[--days <n>]`: from round 2 the whole panel still runs, and each round records which confirmed P0s and
P1s only the seats a smaller panel leaves out raised. It prints the complete rounds, the misses by seat
and those seats' tokens, and changes no review.

**What a later round would miss if it read only the fixes around a clean base merge** is
`node ~/.claude/desk/bin/review-range-replay.mjs [--days <n>]` (21 by default): each past round that read
the whole branch, with its fix spans beside that range and the confirmed P0s and P1s outside them, or why
it needs the whole branch. A round or finding whose records do not match exactly is counted apart. Finding
nothing outside the spans does not show the shorter range is safe. It is read-only, and live reviews
pick their range as before.

**Which second review repairs went back to the file the one before was sent for** is
`node ~/.claude/desk/bin/shared-cause-replay.mjs [--days <n>]` (21 by default): the past repairs whose
brief asks, under §3b "Shared cause in a second repair", for the cause the two share, those with missing
records, how often the next review found another P0 or P1 in that file, and what the repairs cost. It is
read-only and applies the brief's own rule.

**What the control plane costs a day** is `node desk/bin/control-plane-report.mjs` (the last 14 days, or
`--since <day> --until <day>`): dollars and calls per caller per day, each checked against that
caller's own records and marked `reconciled`, `not reconciled`, `pruned` or `unknown`. It also counts the
decider's repeat verdicts: calls given the same inputs as an earlier one, by the versioned fingerprint
each records, and whether the verdict was the same. Calls with no fingerprint count as `unknown`.

**Every paid test call takes a reservation first** (`desk-spend.mjs reserve <repo> <ticket> <cents>`,
then `settle <id> <cents>` with its actual cost). One lock on this computer's ledger
(`~/.desk-autopilot/spend/ledger.jsonl`) covers every check and the write, so no race or multi-call
command spends past a limit. A reservation is refused, naming the limit, past the repo's per-call limit,
its daily brake (a quarter of its budget), its monthly budget, or this computer's monthly ceiling (the
machine profile's `spend-ceiling-usd`; unset refuses all). A repo with no budget gets $0. A reservation
left unsettled for 30 minutes counts at its reserved size, and a call costing over 1.5 times its
reservation freezes its repo for the rest of the UTC day. Once a UTC day, from 12:00 UTC, the
supervisor's drift check (`spend-check.mjs run`) compares each repo's ledger total for yesterday (the
day before for Bedrock, which Cost Explorer reports late) with what its provider says its test key
spent (`<spend dir>/sources.json` names a `gateway` key file or a `bedrock` profile per repo): over
$0.50 apart freezes the repo for the rest of the day, and a reservation is refused for spend drift;
usage that cannot be read freezes nothing and the digest says the day is unverified. When a paid host
action is refused, the pass hands the park to the person with one ask naming the budget, and never
runs that action again at that head. The check-in digest shows each repo's month and day against its
budget and brake, and each drift check made in the last 24 hours with both figures. Desk never
raises a budget, and its own model usage is not counted here.

**Which model each worker runs on is config §3b "Worker models".** At `default` (also when the row
is absent) every worker runs on Opus. No worker runs on Fable: a row naming it is refused. At Opus's
own weekly limit, workers wait for its reset and the batch is held; none drops to a smaller model. A
worker a row puts on Sonnet moves up to Opus at Sonnet's limit, on the same login. At
`standard=<model> high=<model>`, `pass.mjs` picks a tier per ticket at spawn: a lane A or E ticket
sized XS or S runs on `standard`; lane B, size M and an unsized ticket run on `high`. The preflight
runs on the same model, so a value the CLI rejects fails that ticket's preflight with a `MODEL` line
naming it. The queue records `model_tier` and `model`, and the status table shows the model of each
running worker. `queue.mjs requeue` raises a `standard` ticket to `high` when its worker failed or was
stopped as stalled, and says so in the table; a requeue after a park with a question, or after a
failed preflight or spawn (no worker ran), keeps the model. A malformed row, an unknown key
included, holds spawns under `STALLED`.

Either form may add `finder=<alias>` (an Agent-tool model alias: the Agent tool takes no full model
name) and `text=<model>`, both unset by default. A worker launches
every self-review finder on the finder model (`desk-env model finder`; desk-review names it in its
header), and a Stage 7 session spawned from a handoff runs on the text model, which the queue's
`model` and the report's `spawned` line show. Unset, finders run on the worker's model and the
Stage 7 session on the ticket's tier. Every
preflight also asks each one set for one word on its own, so a value the CLI rejects fails the
preflight with a `FINDER` or `TEXT` line naming the row and the value, and no worker spawns. Neither
is set until the eval harness shows finding quality holds on the cheaper model. The `finder-model`
lever trials exactly that: a ticket drawn on for it carries one of its models (`sonnet` or `haiku`,
the registry entry's `values`), `desk-env model finder` prints that alias whatever `finder=` says,
and each model is weighed against `config`, the row's finders, with the blind audit as for any
quality-risk lever. Only the routed finders move: the simplicity finder reads
`desk-env model finder --row`. A repo whose `finder=` already names one of its models never draws it.
The preflight proves the drawn alias as its `FINDER` check; one the CLI cannot start on runs the
ticket's finders on the row's `finder=` instead, named by the queue's `finder_fallback` and the start's
`runs.jsonl` line, and the ticket is left out of the lever's evidence. A ticket pinned while the lever
had two arms (on, with no model) reads as `sonnet`, which its on arm meant then.

The same lever's `sonnet-light` value moves the simplicity and tests reviewers alone, to Sonnet
(`light-reviewers.mjs`). It is drawn only where the levers row names it
(`trial:finder-model=sonnet-light`), never by a bare `trial:finder-model` and never by hand, and it is
refused, with why on the ticket's assign event and on the Levers page, until each of these holds:

- a reviewer's replay on Opus and Sonnet passed, recorded with `levers.mjs replay <repo> <results.json>`
  (`evals/finders/README.md`);
- Ben approved it after that, with `levers.mjs approve <repo> finder-model sonnet-light`;
- no other trial that changes how a review runs is live in the repo (`codex`, `review-reuse`,
  `rereview-seats`).

Each review round then checks again (`desk-env light-seats`): a reviewer moves only while its
instructions, its effort and the round's refuter are the ones it was replayed with. A replay that Claude
refuted moves no reviewer in a round Codex refutes: replay with `--refuter-model codex` for those. One
round in five runs each on both models. A P0 or P1 only the Opus run confirms blocks the PR as any finding does, the pass reverts
the lever, and every later round, of tickets already on it too, runs on the usual models until Ben
approves again.

The `worker-model` lever trials the worker's own model the same way: a ticket drawn on for it runs
every start on its model (`sonnet`) in place of the standard and high models, its Stage 7 text model
and finder model left as the row sets them. A model the CLI cannot start on fails the preflight's
`MODEL` check, and the start runs on the row's model instead: the queue's `model_fallback` and the
start's `runs.jsonl` line name the model it drew. The ticket and its cost stay in the arm it drew, and
the start counts there as a fallback. A start is proven on its arm's model only by the model its own
session names in the worker log; one that names none is unproven. A Fable escalation and a Stage 7 start
on the text model count in no arm. With under 90% of an arm's starts
proven, the evaluation holds the lever, naming the arm and its share. A repo whose `standard=` already
names its model never draws it, nor does one with cloud workers. A model this computer has no key or
login for, or that the repo's Codex or OpenCode Go coding subscription would not start, is not drawn
either, and each assign event names it under `undrawn` with why.

The `text-model` lever trials the Stage 7 model: a ticket drawn on for it runs its Stage 7 start on its
model (`sonnet`) at `high` effort, in place of `text=` (or of the ticket's tier with none set), and
every other start as it would have. `trial:text-model` in the Phase 0 levers row enrols a repo. Since it
moves that one start, a ticket may carry it beside any other lever, `worker-model` included, whose
model never reaches that ticket's Stage 7 start. A model the CLI cannot start on falls back as
`worker-model`'s does, but the ticket is left out of the lever's evidence. It is weighed on the Stage 7 starts' dollars per ticket, and its redo guardrail
counts each later start that wrote the PR's title or body or a ticket comment again, and one more where
the person rewrote any of them by hand. A ticket whose
Stage 7 runs in the cloud draws no arm, its pin's `drew_none` saying why, and one whose Stage 7 ran on
another model than its arm's is weighed under neither.

The `meter` lever shows a worker its own spend: after each tool call it reads one line, `Meter: turn 12,
context 84,321 tokens, cost so far $1.23 (API-equivalent), elapsed 14m 05s`. The figures are the
session's, read from its transcript, its subagents' requests counted in the cost; a worker started fresh
after a handoff starts again from zero. A cost with any request that cannot be read or priced (an
endpoint model's) shows as `unknown`. Nothing tells the worker what to do with the line.
`trial:meter` in the Phase 0 levers row enrols a repo, and it is weighed on dollars per ticket.

**Each start attempt also leaves one launch evidence line** in `<state>/workers/<KEY>.launch.jsonl`
(`model-router-evidence.mjs`): its attempt id, session, triage revision, kind, the configured, drawn
and preflight-selected models, outcome, elapsed time, a fallback code and the model router's bounded
projection. Never ticket text or a path. `node ~/.claude/desk/bin/model-router-evidence.mjs <KEY>`
prints each attempt beside the model its worker's init event confirmed, `unknown` where there is none,
and starts from before the evidence existed as historical, their routes `unknown`.
`DESK_LAUNCH_EVIDENCE=off` turns recording off; a write it cannot make is skipped and never stops a start.
`usage-ledger.mjs outcomes <KEY>`, which only a person runs, joins each attempt once with its memory lease, the model its init event proved, its stages, time, tokens and dollars, its review seats and its result, and
gives each merged PR once at the head that merged. It reads this repo's records only and prints no
prompt, login or account. An attempt's `held` list says why it may not count as verified work: no init event
(`model_unverified`), a result that came after a later start (`stale_result`), a cost or result not
recorded. The ticket's cost is unknown while any part of it is. Terminal only: it holds ledger figures.
`node ~/.claude/desk/bin/model-router-observe.mjs` reads those
lines and records the model router's assessment and both recommendations beside each fresh local build,
once `model-router.json` has an `observe` block naming its activation and retention. Every other
start gets a skip, and so does every start while it is off, before its activation or past its window.
While it is on, the supervisor runs it for the repo once passes have ended (`model-router-observer-run.mjs`):
detached, one run at a time, each batch's part stopped after 10 minutes, and waited for by nothing.
`<repo state>/model-router-observer.json` keeps when a run last began and ended and the last error. Routing
in the desk app says so, with that error, where it has recorded nothing for a day while workers started.
Each run also reads the passes recorded since the last, those that started nothing included, and records
a route for every activity from intake to recovery (`desk/bin/model-router-activity.mjs`): software where
it needs no model, else the first route `model-router.json`'s `router.activities` approves for it that
passes every check, else a hold with each route's reasons and next check. It sends nothing for them and
changes no start.
`--audit [<KEY>]` joins each start with what was recorded, the effective route `unobserved` where no
init confirmed one.
Each recorded route also carries its plan's `allowance_price` (`desk/bin/allowance-price.mjs`): the share
of the API price its allowance is worth, 0 while it would otherwise expire unused and 1 from its reserve
line, with the window that sets it, or null with the reason where no recent reading gives one. An
endpoint plan's is read from the daily quota snapshot, so it is null once that is too old. The optional `allowance` block in `model-router.json`'s `router` sets the
reserve lines, the band and the oldest usable reading. No start or usage hold reads it, and of the
recommendations only the economic one below does.
Each observed start, and each ticket of a pass with a build ahead of it, also has an `economic` pick
(`desk/bin/model-router-rank.mjs`): every route in this computer's Models data that a plan covers and that
passes the hard checks, ranked by the cost of its allowance plus the value of its time, over its measured
chance of passing at the ticket's difficulty. The difficulty is Jev's where it is sure, else the triage
size. `figures` beside it holds each route's coding score (never used as the chance), price, time and
allowance, with their dates. It needs an `economics` block in `model-router.json`'s `router`, which only a
person sets: `value_of_time_gbp_per_hour`, `allowance_rate` (pounds charged for each pound of API price
drawn from a plan at its reserve line), `order` (the approved fixed order of route ids) and `data_handling`
by provider. With either amount unset, or any figure of a route that passed missing, the pick is the first
route in `order` that passed, or a hold, and `missing` says why; no value is guessed. A provider with no
`data_handling` has no eligible route. It changes no start.
`node ~/.claude/desk/bin/model-router-report.mjs [--plan <plan.json> --results <results.jsonl>] [--json]`
prints that join as evidence: Jev and control agreement, each recommendation against the drawn and,
separately, the effective route (one the start did not run is unobserved), counts by workload tier and
assessment status, and each ticket's historical merge apart from sandbox acceptance (a ticket still in
flight is unknown). With a frozen plan
and its paired results (the format is at the top of `desk/bin/model-router-report.mjs`) it adds case
counts by tier, cost per acceptance with its coverage, paired differences with a seeded bootstrap
interval, and a verdict: `inconclusive`, `no_go`, or `eligible_for_confirmation`, never a go.
`node ~/.claude/desk/bin/model-router-chance.mjs [--scores <scores.json>] [--json]` prints each route's
chance of passing first time, by issue type and size: the share of this repo's finished tickets whose first
attempt merged with no other attempt and no fix try that could change code. Attempts cut short by a usage limit, an outage or the machine are left out
and counted apart, and a ticket whose model neither an init event nor a Codex session's own log confirmed is left out. Under 20 finished tickets
in the last 90 days the chance is unknown; `model-router.json`'s optional `chance` block
(`{"min_tickets": 20, "window_days": 90}`) changes both. A public coding score, from this computer's Models
snapshot or the `--scores` file, is shown beside it and never used in it. No start reads any of this.
`desk/bin/model-router-trial.mjs` makes that plan and its results in one pilot folder, on this computer
and with no provider call: `prepare --spec <spec.json> --tasks <tasks.json> --out <dir>` freezes the
approved disagreements, thresholds, digests and exposure limits before any outcome; `run --out <dir>
--synthetic <endpoint.json>` is a fixture trial, each arm's attempts in throwaway workspaces with blind
sheets; and `report --out <dir>` writes both reports there, never to the live bench results ledger.
`desk/bin/model-router-trial.mjs freeze --out <dir> --opus <route id> --kimi <route id>` runs nothing: it
writes this repo's last 14 days of tickets to `replay.json`, redacted, and `model-router-report.mjs --replay
<replay.json>` compares routing policies on it: what ran, the two fixed routes, the control, Jev and economic picks,
and Auto Model Router, which is described with its version and licence and never run. For each issue type and
size it gives accepted heads per worker hour and per pound at API prices, the share accepted first time, and
their 95% intervals, with a simulated queue delay and idle minutes. A pick that did not run is estimated from
the tickets that did run on that route, and with under five of them the policy's figures there are withheld.
Its best verdict is `eligible_for_confirmation`, never a win, and no start reads it.
`model-router-report.mjs --forecast <forecast.json>` checks forecasts of a route's chance of passing, worker time,
tokens, cost and share of allowance against tickets that finished later, and against tickets of repos held out. It sets a
small predictor trained on this CPU beside each route's own past figures by issue type and size (the simple
estimates), on calibration error and on verified heads per worker hour. A feature not known before launch is
`rejected` as a leak, and a cohort under 20 tickets leaves training `deferred`. Drift, lost calibration or no measured gain
is `baseline_kept`, and its best verdict is `eligible_for_confirmation`. Under every verdict the simple estimates stay in
use and nothing is promoted. The file's format is at the top of `desk/bin/model-router-forecast.mjs`; nothing in
desk writes one yet, and no start reads the report.
`desk/bin/model-router-paid.mjs run --out <dir>` runs the same plan on the provider, started by hand
and only behind the person's `approval.json` beside the plan. That file binds the plan digest, the
desk revision, the routes, the fixed provider endpoints and prices, and each charged account's
declared hard cap, overage and isolation from live workers. Anything it does not cover is refused
with a typed refusal before any request. So is an attempt with no room left under the trial or
account limit, or one whose staged input no longer matches the grant. Every reservation, request,
usage figure, refusal and attempt goes to the trial's own `paid/ledger.jsonl`, and an unknown charge
keeps its reservation. The worker and scorer run only inside containment adapters that pass
denied-operation probes. None of desk's own adapters passes them yet, so on this computer a paid run
is refused as `containment_unverified`.
`desk/bin/model-router-pilot.mjs` is the gate of a live pilot, and is off until a person signs an approval of one.
A pilot is one frozen plan (one repo, one activity, one route, its matched tickets and commits, a spend limit
and its thresholds) and an approval of it signed by a person whose public key is on this computer; the
formats are at the top of the file. `simulate <TICKET> --activity <activity>` prints the one route that
fits, with why each other one does not, or a typed refusal, and writes nothing. `replay` settles the attempts
the pilot owns. An expired or revoked approval, a ticket that left its commit, or an attempt on another
model or over its limit stops every new start until a person signs a new approval. Too many failures end the
plan: only a new plan, approved in its turn, starts again. An attempt already running on the approved
model finishes, an unknown cost keeps its whole reservation, and all of its work stays held.
The pass starts a pilot of review repairs alone: a plan with `"activity": "repairs"`, on a Claude or Codex route that the
router policy's `activities.repairs` names, approved with the adapter `desk-worker`. That name contains nothing.
Signing it accepts that an attempt runs with desk's ordinary worker permissions, since a repair pushes to its pull
request. A named repair then starts on the plan's model and effort, given nine tenths of the plan's per-attempt
limit, and its matched control on the configured model, at the effort of the plan's `control_route`. With no
approval in force, a stop, or the limit reached, both start as usual, and the pass's line says why. An attempt's session is never resumed: one cut short ends there,
and its repair starts again. Its pull request goes through the same reviews, checks and merge gate as any other.
An approval names the desk commit it was signed for, so installing another release holds new attempts until a
person signs again. Routing shows the pairs finished, the pairs needed and what attempts have cost.
A plan that names a Codex route is refused (`claude_report_missing`) until a trial with Claude on both sides has a
finished report, whatever its verdict. The pass keeps each finished trial's report in the pilot's folder, as
`reports/<plan digest>.json`. A Codex attempt needs config §3 `codex-review` at `yes`, a Codex subscription that codes with
the plan's model, and the route at `medium` effort, the one a Codex worker runs at. It runs as a review fix-up: Codex
edits the worktree, and the pass checks, commits and pushes its patch. One whose session log names another model, or none
a minute after it starts, is stopped, and no new attempt starts until a person signs again. Its controls stay on Claude.
`report [--json]` sets the pilot beside its matched controls and changes nothing: accepted heads per worker
hour and per pound with every run and retry counted, rework, escaped defects, p95 lead time, utilisation and how
much of the evidence is there. Costs and times come from each ticket's worker logs, from its trial start on. How
each ticket went is recorded by the pass as it merges or closes, escaped defects from the outside reviewer's
findings where the repo has one. A line a person writes in `outcomes.jsonl`, in the pilot's folder, stands in place
of the pass's, which is how escapes are given where nothing records them. A safety stop (a revoked
approval included), a pilot ticket that failed its gate, a missed threshold, too small a sample, a reservation
not settled or anything not known makes the verdict `blocked`, with the way back from each. Its best verdict
is `ready_for_decision`: widening a pilot is a person's decision.

**Live routing lets the router choose the model of one repo's review repairs**, and is off until the person turns
it on. They run `levers route <repo> repairs --cap-usd <n>` themselves, in a terminal in that repo's checkout. It
is refused, saying why, unless the pilot report's verdict is `ready_for_decision`, and to any worker or Claude
session. The approval is `model-router-live/approval.json`, beside the pilot's folder: one repo and one kind of
work at a time. It approves only the two routes the pilot measured, the one that passed first. No lever turns it on.
A Codex route is passed over unless the report kept for that plan is of a trial of it and passes.
While it is on, a review repair starts on the first approved route that passes the router's checks and its own
preflight, and waits where none does (`its route is held: live routing …`). Two repairs are outside it: one
whose files may be sensitive starts as before, unless the router's settings let an approved route take it, and
one sent to its pull request's running cloud session starts no session at all, which the pass says.
A session that names another model is stopped, and that route is not chosen again under the approval. Every start
is one `start` line in `model-router-live/paid/ledger.jsonl`; a start it chose is no evidence for a lever. A session
cut short is not resumed: its repair starts again.
It turns itself off, and says so in the pass's report, once the plan's abort count of failed starts or of unknown
costs is reached, `<n>` dollars are spent (each preflight's cost included, whether or not its session started), or
the pilot it rests on is stopped for safety. `levers route <repo> off`
does the same by hand. From the next pass new repairs start on the configured model, and running workers finish.
`levers route <repo> status` says how it stands.

**The effort each worker session runs at is config §3b "Worker effort"** (`desk-env effort <start>`
prints it), read only with the `effort` lever on (config §3b "Phase 0 levers"). Off, no `--effort` is
passed. On, `spawn-worker.sh` passes the effort the row names for how the session starts: `0`, `3` to
`9` or `4b`, `task` for a fix or review try, `resume` for a resumed session, and `medium` for one the
row does not name. An unknown value anywhere in the row fails that ticket's preflight, naming it; fix
the row, then requeue the ticket. Lever on or off, each start's stage, model and effort go into the
ticket's log, and the batch report's worker table shows them per session, with `default` where
nothing was passed.

**With the `preflight` lever on (config §3b "Phase 0 levers"), a ticket does not pay for the same
preflight twice.** A pass is recorded in `$DESK_STATE/workers/<TICKET>.preflight.json` as a fingerprint
of the worker settings, the ticket's agents file, the tool list, the models, every start's effort,
the installed claude CLI version, the desk commit and the account. The ticket's worktree, key, branch
and per-ticket database are placeholders in it, and the rules denying the other worktrees are left
out, so two tickets in a repo with the same settings share a fingerprint. A spawn or resume with the fingerprint
of its ticket's last pass runs no preflight, makes no line in the ticket's log, and its spawn line
says it was skipped. So does a spawn with the fingerprint of another ticket's pass in the repo within
the last 24 hours, recorded in `$DESK_STATE/workers/preflight-passes.json`: its spawn line and run record <!-- prose-ok: written by preflight-fingerprint.mjs beside the per-ticket workers records, not a batch-state path -->
name it a cross-ticket skip and the ticket whose pass it took. Any change runs one, at low effort, and
so does a spawn after a failure or a usage limit, which leave the ticket no record of its own (another
ticket's pass can still stand for it), or with an input that cannot be read. Delete both records to force one. Off, every preflight runs as it did, with no `--effort`.

**The `preflight` lever has three values.** `config` runs every preflight as the lever off does;
`fingerprint` is the skip and low effort above, which a levers row naming `preflight` pins; `haiku`
is `fingerprint` with the write, deny, codex and agent checks on Haiku. `READ`, every `TOOLn` and
`JIRA` run in a second call on the worker's own model and login, because a live replay of recorded
preflights had Haiku answer BLOCKED on them where the worker's model answered OK. That call's `MODEL`
line still proves the worker can start. Its lines read `[preflight] checks on haiku, READ, TOOL and
JIRA on <model>`; where a Haiku check already failed, the second call is not made and the start stops.
A Haiku session that refuses or answers no check is no verdict: every check runs again, in one call,
on the worker's model, the preflight
says `[preflight] haiku-fallback: <why>`, and the ticket records `preflight_fallback=haiku`. A worker
on an endpoint model runs its checks on that model, never Haiku. An `auto` repo draws `haiku` only
once the lever has an evaluation on record in its `lever-evals.jsonl`; until then its tickets draw
`config` or `fingerprint`, and the Levers page says why on the lever.

**With the `effort` lever on, no ticket runs in a cloud session**, because nothing gives one an
effort. At config §3b Worker location `cloud`, the plan keeps every ticket local and its `runs:` line
says why, and a ticket already placed in the cloud parks at its start, as does one starting with a
malformed Worker effort row. With the lever off, a cloud session starts as before, and its report row
shows start `0`, model `default` and effort `default`, since it is passed neither. So at `cloud`,
turning the lever on is a change in itself, even with every start at `medium`: tickets that ran in
the cloud now run here. The Phase 0 baseline leaves cloud workers out, so it covers a different set
of tickets. There, compare each lowered start with that all-`medium` stretch instead.

**With the `command-chaining` lever on, a worker runs predictable dependent commands in one Bash
call.** `spawn-worker.sh` adds `worker-contract-chaining.md` to that ticket's system prompt: it has the
worker join steps such as `git add`, `git commit` and the push with `&&`, and keep apart any command
that depends on reading the last one's output. Off, no part of it is in the prompt. It is weighed on
dollars per ticket with no minimum set yet, so it can be tested but not adopted. `trial:command-chaining`
in the Phase 0 levers row enrols a repo.

**Where workers run is config §3b "Worker location"**: `local` (also when the row is absent),
`cloud`, or `cloud local=<n>%` (n from 1 to 99). Any other value refuses the plan, naming the row.
`cloud local=<n>%` is `cloud` that keeps a fixed share of the cloud-able tickets on this computer:
each is drawn into the share at admission by its key alone, so one dropped and admitted again lands
on the same side, and a ticket in the share is pinned here (`location=local`, `pinned: local-share`),
its `runs:` line saying "in the local share (config §3b Worker location)" and the `workers:` line how
many the share holds. A pinned share ticket's handoff or fix try waits for a local slot, never going
to the cloud under "Cloud for pushed handoffs and fix tries". A ticket placement keeps local for its
own reason is not counted in the share. A lever needing local workers (`effort`, `worker-model`,
`text-model`, `handoff-threshold`, `command-chaining`, `meter`) is eligible in such a repo, "local
share only": only the tickets that run here draw an arm of it, and each other ticket's assign event says it drew none because it "runs in the
cloud share". At plain `cloud` those levers stay ineligible. At `cloud`, the batch plan's `workers:`
and `budget:` lines say how many tickets can run in a cloud session and that a cloud session takes no
per-worker budget, and each admitted ticket's `runs:` line says where it can run. A session runs only
in the repo's own environment, the id config §3b "Cloud environment" names, passed as
`--environment` unless it is an `env_…` id the login saved as its default: with no id there, or a Claude Code whose `claude --help` lists no `--environment`,
every ticket stays local and says why, and a plan refuses where another repo at `cloud` names the same
id. A start whose `--environment` is refused is never made again without it: that ticket, and every
cloud-able one after it that pass, runs here, naming the refusal. A ticket stays local,
with the reason, when its triage record says it renders (the browser lock and a dev server), needs a
database, or names a §4 Local service in `needs_services`, unless config §3b "Cloud environment"
says its environment provides it (`db`, `browser`, `services:<names>`). It also stays local when the
record names in `needs_local` anything else only this computer has (stub binaries, a clone of another
repo), and when the record predates `needs_local`; with the row set, a `needs_local` from before
`needs_services` says to re-run `triage.sh --force` (an unchanged ticket is not triaged again
without it). Admission records only that a ticket can run in
the cloud (`cloud_ok: true` on the queue); the pass places it when it starts. Cloud first: a cloud-able
ticket goes to a cloud session while "Cloud sessions at once" has room. Local slots go first to
local-only tickets: a cloud-able one takes a local slot only with the cloud full, a local slot left free
for the whole last pass, and one free now beyond those the local-only tickets behind it want. The
ticket records where it started and why (`start_place`), which desk-q's ticket screen shows as Place.
**While you use this computer** (the keyboard or mouse has had input within `person-idle-min`
minutes, 5 unset), the local cap loses only the workers your measured use leaves no room for, for
local-only tickets, and cloud-able tickets go only to the cloud. Each pass reads what processes
other than desk's hold over the baseline rows: the cap is the workers still fitting at 3 GB each
under `memory-gb` less `person-baseline-gb`, and sharing the cores over `person-baseline-cpu` left
after your CPU use, counted against every local worker on the computer. It never goes under
`person-use-floor` (half the `autopilot-concurrency` cap, at least 1, unset); with no `memory-gb` or
`cpu-cores` row the floor alone holds. Change it with `desk-env machine set person-use-floor=<n>`;
desk-q's cap leaves it out, showing the one the last pass recorded. The cap and the floor are the computer's, counted against
every local worker on it where the machine profile sets a worker cap, so several batches' floors never
add up past it. Each batch still keeps one
local worker of its own (none with a floor of 0), counted against only that batch's own local
workers, so another repo's or batch's running workers never hold every slot. No running
worker is stopped. The floor holds no resume, handoff or base sync fix try: each still waits on
every other hold (the machine and repo caps, memory, the test lock), and counts against the floor
once it runs. Input idle for longer turns the
mode off at once, whatever memory and CPU read. The idle time comes from `ioreg` on macOS,
GetLastInputInfo through PowerShell on Windows and WSL, and `xprintidle` or logind on Linux. Only where
none of those gives a reading does the fallback decide, and the line says so: processes that are not
desk workers, their dev servers or test runs, or desk itself, holding more memory or CPU than the
machine profile's `person-baseline-gb` and `person-baseline-cpu` by `person-use-gb` or
`person-use-cpu`, with the cap coming back once that has stayed under the threshold for
`person-use-calm-min` minutes (10 unset). Unset, the baseline is 15% of `memory-gb` and 5% of
`cpu-cores`, and the threshold 10% of `memory-gb` and 25% of `cpu-cores`. The mode is off unless the
machine's own profile has `person-use=on` (`desk-env machine set person-use=on`): unset or `off`, and
with no machine profile, it never reads and says nothing. Set any of the rows with
`desk-env machine set`. desk-q and the pass say "you're using this computer: local cap 1" while it is on, with ", cloud
first" only while cloud-able tickets wait to start, and the pass adds how many of this batch's local
workers hold the floor. A batch the floor holds records it as its hold, so desk-q's note for the stall
names the mode, since when, and `desk-env machine set person-use=off`, and its LAST PASS reads
`person-use` rather than `no progress`.
With config §3b "Cloud environment" set, each cloud prompt first has the
session check `DESK_CLOUD_ENV` names that environment, stopping with "wrong cloud environment" if not
(a stall report on it names that as a cause), and says how to start the database (§4 Database migrate
and Seed after it), the services and the dev server. **Every cloud session runs the installed desk
release**: its brief, a fix try's included, first rebuilds the desk plugin from that commit, and the
session stops with "desk release not built" where it cannot. The pass records the commit as
`cloud.desk`, and a fix try sent to a session started on another release moves it to the installed one
first. With no full commit installed (an unversioned install), or one not on origin/main, no cloud
session starts and its tickets run here, and the pass says why. A session that renders pushes its screenshots to
`desk-shots/<branch>/<its start time>` and leaves
`_drag <file>_` cells in its PR. Before recording it done, the pass copies them into the ticket's
screenshot directory, where the undraft step uploads them as a local worker's, and deletes that ref
where §3 branch-delete allows. A ticket started in the cloud (`location: cloud` on the queue)
gets no worktree, preflight or local worker: the pass starts `claude --cloud` under `script` with a
prompt carrying the ticket's text, and the session pushes a branch and opens a draft PR. Every cloud
session (a ticket's, the smoke's and `/desk-setup`'s first start) starts with `--permission-mode
auto` unless §3b "Cloud sessions start in Auto" is `off` (the smoke always does), so nobody has to
click Allow for it in claude.ai: the login's own default mode does not reach a cloud session. The pass
records the ticket done once that PR shows (on its branch, or with the key in its title, opened since
the session started), on that PR's branch; the session cannot reach the tracker, so its Jira steps are
left for you. A PR the session marked unfinished (WIP in its title or body, "what is left", or "could
not finish", as the prompt's step 5 asks of a session that cannot finish) is not recorded done: the
ticket stays running at stage `cloud`, recorded as `cloud.unfinished`, the pass reads the PR again
each pass, and desk-q shows it as "cloud session idle since <time>, PR #n unfinished". Once CI on its
head has finished (or an hour passes with no checks), the pass sends the session one follow-up with the
check results; with no push an hour after that, a second; and an hour after the second, still with no
push, it is moved to this computer: pinned local and requeued, a local worker carrying on from the
PR's branch, and the pass names the session URL. A push starts the count over. **A pin to this
computer**: `queue.mjs set <KEY> location=local` (or `queue.mjs local <KEY>`) keeps a ticket off the
cloud whatever its `runs:` line said, until `location=auto` clears it. A pin made only because the
repo's login has not trusted the checkout says so: `queue.mjs local <KEY> --reason login-trust:<login>`
(`pinned=login-trust:<login>` on a `set`); once that login trusts it, the next pass clears every such
pin on a ticket that has not started and says so in one line. A pin with no reason or any other is
left for you to clear. `location=null` is refused, and so
is a pin on a ticket still running in a cloud session (`queue.mjs stop` it first, then pin and requeue). The session starts on the login a local worker for the repo would get, its §3b
Subscription row, and the spawn line and the desk-q row name its account.
A start the CLI refuses `--permission-mode auto` on (an older Claude Code, or Auto not available to
the account) is never retried without it: the ticket runs on this computer, as do the pass's other
cloud-eligible tickets, and the pass's line names the refused flag. A fix try on a cloud PR refused
that way is pinned here (`location=local`), and a local worker takes it from the PR's branch; a
handoff is pinned here too, its handoff stage kept, and a local worker starts it at that stage in its
worktree, never from Stage 0.
Any other start that fails parks with the CLI's error and is never run locally without asking; one that does
not answer within its timeout parks naming the login and the one-time `claude --cloud` to run on it
in a terminal, since a first start on a login asks a question nothing answers in the background.
Cloud starts have their own limit, §3b "Cloud sessions at once" (unset is 4): a cloud session takes
no local slot and is not counted in the repo or machine cap or the memory pool, so it starts beside the
local workers; pacing, the usage limit and maintenance still hold it.
**Cloud cap: adjust from data** (the machine profile's `cloud-cap-adjust`, off unless set to
`on <floor>-<ceiling>`, e.g. `desk-env machine set cloud-cap-adjust="on 2-8"`): the cap starts from
"Cloud sessions at once" and the pass raises it by one once all of these have held for
`cloud-cap-window-min` minutes (60 unset): the cap is full with cloud-able tickets waiting (a batch with
none waiting keeps the window where another batch's pass saw demand inside it), 7-day usage is at or
under an even pace to its reset, open cloud PRs (a PR closed unmerged is not open) are no more than the
cap or as many merged as opened in the window, no cloud session is erroring (a failed start, one
abandoned in the window) or stalling (sent the retry follow-up with no PR), and cloud PRs' review
findings are no worse than local ones: where the shadow trial of cloud verdicts has logged reviews,
desk's local review of a cloud PR's head finds no more P0+P1 a PR than the cloud review did; with none,
cloud tickets' latest review P0+P1 against local tickets' (3 finished tickets a side); with neither,
findings counts as holding and the line says "findings had no data". It lowers it by one when usage passes its pacing headroom, PRs
pile up, a session errors or stalls, or cloud findings read worse, at most once a window, and never goes
under the floor or over the ceiling. No usage reading holds a raise back and lowers nothing. The cap is
the repo's, as the count it limits is: every batch's pass reads and moves the one record in the repo's
state folder (`cloud-cap.json`) under its own lock, and the signals read every batch's tickets, archived ones included.
Each change is a report line ("cloud cap 4 → 5: …") and a line in the repo's `cloud-cap.jsonl`, and
desk-q shows "cloud cap 5 (adjusts from data, 2-8) · last 4 → 5 at 13:00".
Once its PR is read the session is over: any later work on that PR (a review try, a fix try of any
kind, a rework) goes to a local worker on the PR's branch at origin's tip, which pushes there.
The report's cost table shows a cloud worker's session URL and its wall time from session start to
PR, and its tokens as "unknown (cloud)" and its cost as "cost unknown (cloud)". Claude Code reports
no tokens or cost for a cloud session, and no OpenTelemetry collector is set up for one. desk-q's
Costs view (and `--json costs`) lists each queued cloud ticket the same way, with its session URL.
A ticket's per-ticket row (`phase0-report.mjs --per-ticket`) says where it ran (`location`) and holds
its tokens by kind (fresh input, output, cache reads, cache writes) with the model that ran most of
them; a cloud ticket's are null with the reason beside them, never 0, and the pass records the same
on each cloud session it ends. Where the remote refused a session's usage push, that reason names the
refusal, in the usage ledger too: the session posts it on its PR as a `desk:usage-refused` comment.
`desk-q cloud-vs-local [--days <n>]` compares the two per repo over
the tickets admitted in the window (7 days) that a session or worker ran for: tickets merged, tokens
per merged ticket, median hours from admission to merge, fix tries per ticket and park rate. A cloud
ticket leaves no worker log, so without the ticket ledger its park rate counts only the tickets
parked now, marked `(now only)`.
Its Timeline and By-day views date a cloud ticket with the local ones and put `cloud ·` before its
title. Nothing reads a cloud session's state back, so a session that stopped on "Claude Code hit an
error" looks the same as a quiet one: no PR and no push. Past its start plus the ticket's ETA, with
no push to its branch for half that ETA, the pass sends it one retry follow-up (`claude -p <msg>
--cloud <session>`, recorded as `cloud.retried_at`), which restarts an errored session. Past its start
plus the ETA plus half that again, with no push since that retry, it is reported **possibly stuck**
with its session URL; a retry that cannot be sent reports it at once. A push after the retry starts
it over. Its ETA is
its saved first estimate's span from start to ship (`eta.jsonl`), or with none the forecast's
typical slot time for its size; with no history either, it is not called stuck. To start a stuck one
again, `queue.mjs stop <KEY>` records its session abandoned (`cloud.abandoned_at`), puts it on the
finished-session list below and holds the ticket as a stopped worker; `queue.mjs requeue <KEY>` (or
needs-you's start) then gives it a new session. A requeue refuses a running cloud ticket until it is
stopped. A cloud spawn is held by weekly
usage pacing like a local one. Since a cloud session writes no usage reading here, a held pass
still makes its probe call while only cloud workers run.
The session is named `<repo>-ticket-<KEY>` (`--name`) and stays open in claude.ai/code once its PR
merges, since the CLI has no archive command. So once its PR merges (or the queue archives the
ticket) the pass ends it: it runs `claude archive <id>` where `claude --help` lists one, and otherwise
sends it no message, since a session with nothing left to do needs no stop and a message would run on
the login it started on, which new work may have moved off at its limit. Either way it records it as
ended in the repo's `cloud-archived.json` with its branch's head on origin then. A fix try for a live
session whose login is not the one new work starts on, and is at its limit, is not sent to it until
that login's reset: the try stays queued for its own session, never handed to a writer on another
Claude login. A try held only on that archive for more than 30 minutes (from the
later of the session's abandon and the try's queueing) runs on this computer once a local slot is free,
and the pass says so in one line; the session stays on needs-you's archive list, no longer as the
person's step. One that may go only to the cloud (cloud-able while you're using this computer) keeps
waiting. Each line for a message sent to a cloud session names its login. desk-q's Costs view lists the sessions ended in the last week, each `ended`, `end
failed`, `pushed after` or `abandoned`. A pass that sees the branch move past that head within the week records
the push. A session recorded abandoned while a fix try's new writer works its PR is watched the
same way from the head that writer started at, and a move that is not the writer's is recorded as
its push: one no writer of the PR since has made or claimed within 30 minutes (a local worker's
worktree made its commits, or a cloud session's PR comment opening `desk:pushed <sha> <id>` names it,
or it is the pass's own rewrite), or one a cloud session says refused its lease
(`desk:lease-refused <head> <id>`). `<id>` is the `w-` id desk gave that session when it told it to
claim its pushes: a line naming no id, or one posted by a session desk had already given up on or
ended, is no writer's. A merged ticket's session on that watch with no push is ended as any. The batch's desk-needs-you item lists only the sessions the person must archive by hand:
one whose end failed (it is not retried), one that pushed after it, and one recorded abandoned
(`queue.mjs stop`, a fix try's restart), which the pass leaves alone because a new session may be
working the same branch. A done one not yet ended waits for the next pass, which says why it could
not end it. Each session is named with the account (login email) it ran on, since claude.ai/code
shows a session only to that account. Its done records them so none is asked about twice, and so
does its gone, for sessions that no longer show anywhere. Archiving is housekeeping, so the item is
never counted as needing you and never pushed: it is listed under `For your information` (desk-q's
group of that name) until done or gone clears it. The item is regrouped every pass,
so its not-now marks each session it names rather than the item, and `needs-you.mjs record <repo>
cloud-archive:<id> drop <session>` (its id, URL or name) takes one session that still answers off it
while the rest stay; both marks are kept per session in `cloud-archived.json` (`kept`) and hold until
that session is listed for a new reason, such as a push after it. A clean end is kept 30 days, then
recorded as archived, so no pass ends that session again.

An idle session with nothing pushed is caught sooner (issue-1974). A session that ends its turn
waiting on a background command pauses, and nothing wakes it when the command ends, so the brief
tells it to run long commands in the foreground. The pass cannot read a session's state, so in a
session-run batch at Worker location `cloud`, run each pass as `pass.mjs --json --cloud-idle
<id>,<id>`, naming each of the batch's cloud sessions that `ListAgents` shows idle, by its session id
where it shows one, else by its name (`<repo>-ticket-<KEY>`). A name is not matched while an older
session of that ticket, given up on, waits on the archive list, since it shares the name. One named
idle with no PR and no branch on origin, §3b "Nudge an idle cloud session after (minutes)" (unset is
20) past its start, is sent one nudge: carry on, or push and open a draft PR naming the blocker
(`cloud.nudged_at`, and a pass line says so). Still idle with nothing pushed that long after the
nudge, its session is recorded abandoned and listed for archiving, as `queue.mjs stop` does, and its
ticket is parked as a **stuck cloud start** with its session link, which puts it on needs-you;
`queue.mjs requeue <KEY>` starts it again in a new session. A session not named idle is left alone,
and the supervisor's passes name none. While a session with no PR has its login at a usage limit (and
new work runs on another), it is neither nudged, retried, parked nor called stuck: it waits for that
reset (`cloud.held_until`), and each of those waits then runs in full from it. A kept reset holds until
it passes, unless a reading under six hours old shows that login under its limit.

**The person-use mode lets go after `person-use-max-h` hours** (2 unset). Once "you're using this
computer" has been on for longer than that, the local cap comes back anyway, so a repo is never held
back unseen: the mode stays on, counting from when it went on, and `/desk-needs-you` lists one item
for the repo naming the hours held, the reason, and the ways out (raise `person-baseline-gb` and
`person-baseline-cpu` where memory and CPU decide, or `desk-env machine set person-use=off`). The
floor returns once the mode has gone off and on again.

**`desk-env machine calibrate` measures the person-use baseline** rather than leaving it a formula of
memory size. It reads what processes other than desk's hold every 10 seconds for 5 minutes with no
keyboard or mouse input, starting again (and saying so) whenever input is seen, then sets
`person-baseline-gb` and `person-baseline-cpu` to the median plus 10% of it, at least 0.5 GB and 0.25
cores, with the date in each row's Why. `--minutes`, `--every` and `--margin` change those figures.
Where no idle time can be read it says so and writes nothing. While person-use is on and either row is
unset, the pass says once per batch that the baseline is a formula and names the command.

**A ticket admitted mid-batch is placed the same way.** `queue.mjs admit`, which every mid-batch
route admits through (intake, `/desk-admit`, an approved epic plan's children, a ticket handed over
from another repo), applies the same rules to its triage record and the batch's feature
roles, so at `cloud` one that needs nothing here gets `location: cloud`, and its admit line ends with
the same `runs:` words as the plan's.

A worker whose log has not grown for 6 passes is **stopped and parked**, freeing its slot, unless
its last marker is `AUTOPILOT_DONE`: a worker that finished and then hung is stopped and recorded
done with its PR, on the first pass that reads the marker. Nor is one whose worktree is running a
suite under the test lock, or waiting for it (a `with-lock.sh test|tsc` working there): the pass lists
it as quiet, "running its suite" or "waiting on the test lock", until it has been held that way for
30 minutes, and then stops and parks it as wedged, naming the ceiling. A worker at a usage limit (5-hour, weekly
or any other) is not stalled: the pass reports it as paused, holds the repo's spawns and resumes
until its subscription's reset (no running session moves to another subscription; other subscriptions' work
carries on, and with `desk-env subscription fallback` on, a repo following the Claude default starts
new coding work on the first usable vendor of that order meanwhile, requeuing each worker paused on the
default as a fresh OpenCode Go session, never a Codex one), and otherwise resumes it in its own session
on the login it started on once the limit lifts, at its reset, or, for a limit that names none, when a
probe call succeeds; a known reset is never probed before it (orchestrator-recovery.md). Log growth
alone can lie (a hung `codex exec` heartbeats into the log until the harness moves it to the
background at 600s), so on a batch that has gone
quiet, check the log tail's newest `tool_progress` `elapsed_time_seconds` too. So the pass also keeps
each running worker's last progress (a stage change, a commit on its worktree's HEAD or a push of its
branch) and, with none for 45 minutes (90 at Stage 5), lists it once under WAITING ON YOU as `NOT
PROGRESSING`, leaving it running; a suite wait under its ceiling pauses that clock, a usage hold
stops it until the hold lifts, and every new session starts it again. With config §3b "Progress clock
pauses for test runs" at `on`, the worker's own test run, queued or running inside its deadline, pauses
it too; at `shadow` each flag that pause would have spared is a line in `progress-run-aware.jsonl`. Recovery for both is
in `references/orchestrator-recovery.md`.

**Stages 4b and 7 run in a fresh session.** A worker ends its session after Stage 4 and after
Stage 6 with `AUTOPILOT_HANDOFF: 4b` (or `7`) and a handoff briefing in
`$DESK_STATE/handoffs/<TICKET>.json` (the Stage 4 contract file's "Handing off"). The next pass spawns a new
session for the same ticket, worktree and branch, ahead of new tickets, starting at that stage with
the handoff briefing in its first message in place of the sibling notes (`spawned: … fresh session
from Stage 4b (handed off)`). A worktree or branch that has gone, or a briefing that is missing or
lists no criteria, parks the ticket naming it and spawns nothing. A briefing that is not JSON, even
with its raw control characters escaped, is kept as `<file>.unreadable` and replaced by one that has
the session read its criteria from the ticket; the report names it. Each session's log is a round of its own, so the
batch report's row adds every session's tokens and cost. A requeue of a ticket whose handoff session
parked or failed starts again at the stage that handoff named (`queue.mjs set <TICKET>
handoff_stage=null` first starts it from Stage 0), unless the session parked at a later stage: that
park's stage is where it resumes, the handoff's stage only where that round cannot be resumed, and
the park's line in needs-you and desk-q names it. A handoff starts one session (`handoff_used` on the
ticket): it starts another only where a requeue recorded a retry of it (`handoff_retry`), and one
pending again without that parks. One that finished, and is sent back for rework, starts from Stage 0.

**A worker on the `handoff-threshold` lever also hands off partway through a stage on context**
(with §3b Phase 0 levers unset, workers hand off only at a stage's end). From Stage 3 on, once a worker's
context passes its threshold (the ticket's `handoff-threshold` value, else config §2's Handoff at
context % rows) and has grown 30,000 tokens since the session started, `hooks/desk-handoff.py` has
it commit, write a briefing with what is left of the stage, and print `AUTOPILOT_HANDOFF: <that
stage>`. The next pass starts a fresh session at that same stage (`handed off partway through Stage
5 on context (31% used; handoff-threshold 30)`). When two sessions in a row hand off partway through
the stage they started at with no new commit, the pass raises the ticket's threshold once, to the
one they ran on plus 25 points (at most 80), and says so on that line. The third such handoff in a
row at one stage parks the ticket instead, naming the stage. A session that added a commit of its own
since the last handoff starts that count again; a base fast-forward or merge is not its own. The sixth
mid-stage handoff in a row at one stage parks it whatever its sessions committed. `desk-env drift` names a §2 row that a
fresh worker's measured start-up use already reaches (`STARTUP`).

**A requeue after a park at Stage 3 or later resumes that round.** When a worker parks, the pass
records the stage it reached and its question on the ticket (`last_round`). The fresh spawn after a
requeue starts at that stage, with a summary of the round in its briefing: the stage, the park
question and the answers recorded since, and the branch and its commits (`spawned: … resumed at
Stage 4, where its last round parked`). A park before Stage 3, a worktree removed for a fresh branch,
and a stalled or failed worker start at Stage 0. So does a worktree on another branch, or
a resume file there that records another branch: the briefing says why, and the worker's first stage
line repeats it.

**A requeue after the ticket file's Decisions change restarts at Stage 3.** For a ticket with a PR and
a ticket file (`$DESK_STATE/tickets/<TICKET>.md`), the spawn compares its `## Decisions` entries with
the PR's last desk review (the latest verdict review the person's logins posted, else the PR's open
time). An entry dated after that review's day, or on it when the file was written since, restarts the
worker at Stage 3, whatever stage a handoff or last round names. The briefing lists the new entries,
and the worker checks the branch for each before building it (`spawned: … restarted at Stage 3: 1
Decisions entry dated after PR #<n>'s last review`). The spawn records the time as the queue's
`decisions_seen`, and later spawns compare with it where it is after the review, so the restarted
session's own handoff to 4b, and a requeue after a session that found every entry met and pushed
nothing, do not restart again. A round whose worktree or resume file is refused starts at Stage 0
with the entries instead. An unfinished fix try keeps its own task, and a PR gh cannot read is said in
the report and resumes as before. For a GitHub issue (`issue-<n>`), the spawn first refreshes the
ticket file from the issue when its updated time is after the last read, and a criterion or comment
change with the PR open is written in as such an entry (`refreshed from issue #<n>` on the spawn line).

## A defect in desk itself

**A defect in desk itself goes to the findings log, not only the report**: a pass that stalled or
misplaced a ticket, a check that misread, a gap in a script. Record each with
`node ~/.claude/desk/bin/desk-findings.mjs add [--ticket <TICKET>] '{"what": "…", "evidence": ["…"], "fix": "…"}'`;
workers print the same object as `DESK_FINDING:` (`worker-findings.md`). Under config §3
`desk-file-findings` a daily step files them as issues in desk's public home repo, posting only a
scrubbed rewrite in desk's own terms and the evidence that names desk's own files
(`desk-findings.mjs file --dry-run` shows what it would post), and desk-q shows its last run.
