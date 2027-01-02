# Skill evals and benchmarks

> Part of the [desk-skills docs](README.md). Back to the [main README](../../README.md).

Tools for measuring whether a skill earns its place and how different models and settings do on real merged tickets, each with hard spend caps.

**`skill-eval.mjs`** runs a task set once with a skill loaded and once without it, so prose that
only restates what the model now does by default can be found. Each task is a prompt with pass/fail
checks on the final reply (`contains`, `absent` or `matches` a regex). Both arms run `claude -p`
with no setting sources, so no installed skill reaches either, in an empty directory of their own;
only the skill arm gets the skill's `SKILL.md`. The report lists each task's checks for both arms
side by side and ends with one verdict: **keep** (the skill arm passed more), **trim** (the same
number, with the transcripts linked to read) or **drop** (fewer). A run that fails or times out is
marked failed and counted neither way. It refuses to start without `--max-budget-usd`, each run's
spend ceiling. `--total-budget-usd` (default 5) caps the whole eval: a task starts only while both
its runs fit under what is left, and any task left unstarted is named in the report, which then
gives no verdict. `--model` is Opus (the default), Sonnet or Haiku; Fable, or a name of no known
family, is refused before any run. The report gives the model each run reported, and a run on another
family's model is failed. The figures are claude's reported cost, so on a claude.ai subscription they
are plan usage, not a charge:

```
node ~/.claude/desk/bin/skill-eval.mjs --skill <name|dir> --tasks <tasks.json> --max-budget-usd <usd> \
  [--total-budget-usd 5] [--skills-dir skills] [--out <dir>] [--timeout 600] [--model <model>]
```

`evals/desk-pr.json` is desk-pr's task set; its last report is `docs/evals/desk-pr/report.md`.

**`skill-eval.mjs --finders`** is the gate for a finder model change. It replays reviewed PRs at their
recorded heads through review seats, each on a model and effort you name, and scores each seat's
recall of the PRs' known P0 and P1 findings and its false positives after refutation, each with a 95%
interval, against the pass rule the eval file under `evals/finders/` records (`evals/finders/README.md`;
an eval file with no rule is refused). A known bug counts as found only by a finding near it that the
refuter confirms and calls the same bug. A seat is `<agent>=<model>[:<effort>]` (a Claude seat, or
`simplicity` on the installed desk-kiss, at high effort when none is named), `<agent>=<provider>/<model>[:<effort>]` (the same seat on an endpoint from
the bench's providers file) or `codex` (`desk-codex finder` at config §3b Codex review's finder row).
Each runs its Phase 3 prompt in a worktree at the PR's head with the review agents file. The report
lists each seat's effort, the model each Claude seat ran on, its result against the rule (none for a
seat with a run not finished), the finds no other seat made, and the misses slice apart; the same
`--seed` picks the same PRs in the same order. A run claude stops at `--max-budget-usd` is reported as not run. Claude seats and the refuter
run on Opus, Sonnet or Haiku, checked as above; an endpoint seat is held for now, so its runs are
reported as failed:

```
node ~/.claude/desk/bin/skill-eval.mjs --finders --eval evals/finders/<set>.json --repo <checkout> \
  --seat lena-code-reviewer=opus --seat lena-code-reviewer=sonnet --seat codex --max-budget-usd 2 \
  [--total-budget-usd 20] [--seed <s>] [--sample <n>] [--out <dir>] [--timeout 1200] [--refuter-model opus|codex]
```

With `--compare-reading`, each Claude seat runs twice on every PR, on the live prompt and on the same
prompt told to read less, and the report compares the two. With `--compare-models`, each seat runs on
Opus and on Sonnet, on PRs holding a bug it found itself on Opus in a past review, and the report says for
each whether Sonnet passed. It stops before any model runs where a seat has fewer than 20 such PRs, where
what a pair last cost is unknown and `--pair-usd` gives no estimate, or where the cap is too small for 20
pairs. `finder-set.mjs` builds an eval file from a repo's merged PRs and the review rounds desk kept for
them. All are in `evals/finders/README.md`.

**`bench.mjs`** runs named arms over frozen tasks taken from real merged tickets. Each run gets a
throwaway checkout of the task's repo at the commit the ticket started from: a repository of its
own with no remote and no later history, so the merged fix is not there to read and there is
nowhere to push. The merged PR's tests are kept outside it (a test file the PR changed is there in
its base version, as the ticket's worker found it) and copied in only after the run, then
run with that repo's §4 Unit tests under the test lock. The task is **accepted** if every one
passes and **rejected** if one fails. A run that errors, times out or is stopped is **failed**,
which counts as neither. Each test command gets an hour from when it holds the test lock; the wait
for the lock is not counted. Arms run on a worker's permission set for that repo with gh, Jira, the web
and pushes taken out. Any attempt to push, open a PR or reach Jira is recorded in that run's
result. Arm order is shuffled per task from `--seed`, and prompt caching stays at the CLI's
default. A result scored at the same base and arm settings is reused. A failed run is tried again, after
the runs that have no result yet, and stays failed where the bench stops before it. Each run keeps its diff, its
stream-json transcript, its test output and its tokens (uncached, cache write, cache read, output)
under the output folder. Its `result.json` also has `ran_at`: the model and effort read back from
the session's own init event. A value the log does not name is null, with the reason, and is never
filled in from the arm's settings:

```
node ~/.claude/desk/bin/bench.mjs --tasks <tasks.json> --arm <name>[=<model>[:<effort>]] [--arm …] \
  --max-budget-usd <usd> [--total-budget-usd 5] [--out <dir>] [--timeout 1800] [--seed <n>] \
  [--plans <file>] [--providers <file>]
```

Keep the task set outside this repo, under `~/.config/desk/bench/`, which `desk-disk` and
`desk-cleanup` never remove. The frozen desk-skills set (the DS-535 PRs) is kept at
`~/.config/desk/bench/ds-535/`, as `tasks.json` with its hidden tests beside it. Its paths are
relative to the file:

```json
{"tasks": [{"id": "ds-123", "repo": "owner/name", "base": "<full SHA>", "prompt": "<ticket text>",
  "hidden_tests": {"dir": "hidden/ds-123", "files": ["tests/test_x.mjs"]}}]}
```

`hidden_tests.run` (default: every file) names the files handed to the test command; the rest,
such as fixtures, are only copied in.

A Claude arm's model must be `opus`, `sonnet` or `haiku`, or a version of one. The bench runs the
newest model of that family whichever version the arm names, and `ran_at` records the one that ran. An
arm on Fable, or on a Claude model of no such family, is stopped before its account is read. A session
whose log names a model of another family, or no model, is a failed run and is never scored.

The bench spends at most a set share of each weekly allowance and always leaves a reserve for your own
work. Before each run it reads the weekly use of the account the run will spend: for Claude, a usage
probe on that login; for an arm on a GPT or Codex model, the signed-in Codex login's session logs.
It stops before the run, naming the account, when the bench has used its cap of points in this
weekly window, when less than the reserve is left, or when the reading is missing, older than 30
minutes or cannot be parsed. A missing reading is never read as zero. The whole rise in weekly use
during a run's session, other work on that account included, is that run's `quota.points` in its
`result.json`; the reading is taken again once the session ends, before the hidden tests are scored,
so a long wait for the test lock is not counted, and is kept per computer in `<usage dir>/bench-quota.jsonl`, with every window
of each reading by its key in `windows_before` and `windows_after`. The points are printed at
every stop and in the report. Run it again once the window resets and it picks up at the first task
and arm not yet scored. The cap and reserve are per computer, set as the machine profile's Sizing rows
`bench-cap-points` and `bench-reserve-percent` (unset: 10 points and 25%), which `/desk-setup` asks
for once per computer and stores with `desk-env machine set`, which starts a profile holding only them where there is none. A value that is not a number refuses to
start.

An arm on OpenCode Go (model `opencode-go/<model>`) has no meter to read: each Go response
reports `usage.opencode.allowance`, the dollars that request counted against the model's monthly
limit (in a stream, on the `message_delta` event that carries the final usage; an `opencode` beside
`usage` is still read as a fallback). So the guard adds up the allowance the bench's own runs on that model recorded over rolling
windows of 5 hours, 7 days and 30 days. It measures each window against the model's monthly limit in
the plan table (below; `--plans <file>`, default `<out>/plans.json`), read from the longest `usd`
window on the row serving the model. The 5-hour window is 20% of that limit, the week 50% and the
month 100%, and the cap and reserve apply to each window. A run's `quota.points` is its share of the
weekly window, and `quota.windows` holds its share of each window. Every stop line and report row
for Go says it counts the bench's own use only, since use of the plan outside the bench is invisible
to it. A response that carries no allowance does not stop the bench: the run counts what its other
responses carried, and its ledger line says how many carried none (`missing`). Where none carried one,
or the run ended on an upstream error (the proxy records each error response by its status; an error
the client retried past counts nothing), the run is
read from Go's usage meter instead: the rise in its monthly `percent` across the run, read as the run
starts and ends, times the model's monthly limit, never less than what its responses did report. That
line says `method: "meter"`. The bench stops before the next run on that model, naming the model and
the reason, when the meter cannot be read either (the stop names the meter's error and the `settle`
command below), when a response's allowance is not a finite non-negative number or has a shape it does
not know, or when no plan table row gives the model a monthly limit. A run whose allowance was never recorded
holds that model's runs until the run is 30 days old, or until it is settled with
`node bench-quota.mjs settle <run id, or a unique part of it> <usd> [why]`, which appends the run's
line with those dollars as its allowance and the reason given. State what the run counted, from the
OpenCode console, or an upper bound: the monthly `percent` from Go's usage meter
(`GET https://opencode.ai/inference/go/v1/usage`) times the model's monthly limit, read before the
paid period the run ran in resets (the meter's `monthly.resetsAt`), so it counts all use of the plan
that period, the run's included; after that reset the meter no longer holds the run, so use the
console's figure or the model's whole monthly limit. A run whose bench is still running is refused,
and a run that never finished still counts from its start. Never delete the run's line by hand.

An arm on a Vercel Token Pass model (`vercel-token-pass/<model>`) is guarded by the credit Vercel
reports, read with the arm's key (its providers file entry's `key_file`) before each run: the run
starts only with at least $5 of credit left (`CREDIT_RESERVE_USD` in `token-pass-usage.mjs`), and the start
line says the dollars left (`quota: Vercel Token Pass: $40.00 left of $150.00, resets 2027-01-17`).
Under the reserve, the bench stops naming the amount left and the reset date; where the credit cannot
be read, or Vercel answers that it cannot read the balance now, it stops saying so. The credit is
read again after each run, and the ledger line keeps both readings and the dollars it fell by
(`usd`). The credit is the team's, so it counts all use of the Token Pass, not the bench's alone.

An arm on any other `<provider>/<model>` has no
meter and no ledger, so it is refused unless the machine profile gives that provider a run limit,
the most runs a week the bench may start on it: `desk-env machine set bench-run-limit-<provider>=<runs>`.
Every arm on a `<provider>/<model>`, Go and Token Pass included, also needs a runner that sends its runs to that provider, and a Go one that records
each response's allowance. An `--arm` from the command line has one only as an endpoint arm (below);
otherwise it would run on claude, so the bench refuses it.

An endpoint arm runs Claude Code itself against the provider's Anthropic-compatible endpoint, so the
task, brief, sandbox and scoring are the Claude arms' and only the model differs:
`--arm go-kimi=opencode-go/kimi-k3.1-pro`. The provider needs an entry in the providers file
(`--providers <file>`, default `bench-providers.json` in the desk usage dir, beside
`bench-quota.jsonl`):

```json
{"providers": {"opencode-go": {"base_url": "https://opencode.ai/inference/go/anthropic",
  "key_file": "~/.config/desk/opencode-go.key", "session_header": "x-opencode-session"}}}
```

`headers` (name to value) are sent with every request, and `session_header` with one new id per run.
Before any run, the bench refuses an arm whose entry is missing, whose base URL is unset or
Anthropic's, or whose key file is missing, empty or open to group or others (fix: `chmod 600`).
Claude runs on that endpoint with the model after the slash, behind a local forwarding proxy
(`endpoint-proxy.mjs`) that alone reads the key: claude, and every command the model runs, hold only a
token made for that run, which the proxy swaps for the key on each request it sends on, and the arm's
settings deny the key file and its folder to every tool, by absolute path and by `~` and `$HOME`. Its environment holds no Claude credential and its `CLAUDE_CONFIG_DIR` is a
fresh empty folder, checked again just before it starts, so the run cannot bill a Claude login. Its
tokens come from the session's own log. Its USD figure is claude's pricing at Anthropic's rates, so it
is kept as `claude_priced_usd`, its `cost` is null, and it spends none of `--total-budget-usd`. On
OpenCode Go, the proxy also records each response's `usage.opencode.allowance` for the guard.

**Calibrating quota weights.** `quota-calib.mjs` measures how much of one Claude login's weekly
allowance a token of each type costs on each model, so a cheaper model's saving can be counted in
quota rather than dollars:

```
node quota-calib.mjs run --login <name> --arm <name>=<model> [--arm …] [--rounds <n>] [--calls <n>] [--gap-s <s>] [--drift <points>]
node quota-calib.mjs fit <run file>
```

Each round runs three chunks per arm, each of `--calls` (default 4) `claude -p` calls on the login:
`output` (about 20k tokens written), `input` (about 90k tokens of fresh input) and `cached` (the same
90k tokens again, read from the cache). Each chunk is a run under the bench guard above: a fresh probe
before and after it, its line in `bench-quota.jsonl`, and a stop before any chunk that would pass the
cap or go under the reserve (it expects the most an earlier chunk of that arm and kind took, else of
that arm, and never less than one point), or whose reading is missing or past the 30-minute freshness
window. The stop names the guard: `cap`, `reserve`, `freshness` or `reading`, and fits the chunks so
far only once the idle-drift check below passes. The weekly reading moves in whole steps,
so set the cap for the run: every chunk should move the reading, or the fit has only rounding to go
on.

It refuses a login anything else is using, naming each: a ticket running on it in any batch (a worker
here or a cloud session), a base fix, or a live session in that login's agent registry. Between
chunks it waits `--gap-s` (default 60) seconds, and the reading before the next chunk, and one more
after the last, is the idle-drift check: a rise of more than `--drift` points (default 0) while none
of its chunks ran aborts the run with no weights written. So does a failed chunk or a weekly reset
mid-run. Only a person starts it: it refuses inside an autopilot worker, a pass the supervisor started,
or a cloud or scheduled Claude session.

Each chunk's tokens by model and type, and the readings around it, go to
`<usage dir>/quota-calib/<run>.jsonl`. The fit is least squares on the rise since the run's first
reading, with a constant per chunk for the probes' own use, and the weights (weekly percent per
million tokens) go to `<usage dir>/quota-weights.json` under the login's name, with `fitted_at`, each
weight's standard error, and `loose`: the weights whose 95% interval is wider than 5% of them, usually
fresh input, which claude mostly caches. A type no chunk used is `null`. A fit that cannot tell two
weights apart, or that puts one below zero, writes nothing.

**`bench-build.mjs`** writes that task set from merged PRs. For each one it records the base and
merge commits and the ticket its title or branch names. It keeps the ticket's key, size, summary and
description as they read when the PR's first commit was authored: later edits are undone from the
Jira changelog, and comments are never read. A ticket created after that commit is dropped, since
all of its text came after the work. The size is the Size field's, else a first description line
`Size: M`. The PR's added or changed test files at the merge go to `<set dir>/<task id>/hidden/`,
where the task id is `<owner>__<name>-<n>`. A task is kept only if those tests fail at the base and pass at the
merge, run as `bench.mjs` scores them. A PR with no test changes is skipped. The rest are dropped
with the reason: tests that pass at the base, fail at the merge, or cannot run. The file counts the
tasks per repo and per size, and lists the dropped PRs. A PR already in the set, kept or dropped, is
left alone unless `--rewrite` is given, so a frozen set stays frozen:

```
node ~/.claude/desk/bin/bench-build.mjs --set <tasks.json> --pr <owner/name>#<n> [--pr …] [--rewrite] [--timeout 3600]
node ~/.claude/desk/bin/bench-build.mjs --set <tasks.json> --target <n> --repo <owner/name> [--pr …] [--rewrite] [--timeout 3600]
```

With `--target`, it adds the repo's merged PRs, newest first, until that many tasks pass their own hidden
tests, or says it ran out of PRs and exits 1. A task already in the set is run again at its merge first,
and one that fails now stays in the set but is not counted. A PR that GitHub, Jira or git could not be
read for is left for the next build, and five of those in a row end this one. A PR whose ticket Jira does
not have is dropped.

Each task's prompt is the ticket, then how the work is tested: the test commands a run may use, with a
line saying any other form is refused, and every text, pattern and field name the hidden tests compare
that the ticket does not give. Those are read from the checks the PR added or changed, with no model, and
from the constants, functions and tables of the same file that those checks use. The list can hold a name
that is only the test's own. Whatever else a changed check holds, a sentence, a word or a field, is listed
apart, as something either compared or only an input to a test. A PR whose checks cannot be read gets no list, and the build says so. A
command for one directory goes through `with-lock.sh`, except on a Codex arm, which cannot reach that
script and is told the plain command and the directory.

Every bench that builds tasks gives the test commands: a hand-written task, which records none, gets
those of its repo's config. A task frozen before prompts said how the work is tested is refused, with the
command that freezes it again.

```json
{"tasks": [{"id": "names-the-ticket", "prompt": "…", "checks": [{"name": "title has the key", "matches": "DS-[0-9]+"}]}]}
```

**`bench-calibrate.mjs`** makes a task set that can tell a good model from a weak one. A set Opus mostly
fails ranks nobody, so `run` has Opus try every task three times at medium effort and keeps the ones it
passed at least twice. They are saved as `calibrated/v<n>.json` beside the task set, with each task left
out and why. A try that failed (timed out or errored) is not a pass. A saved version is never rewritten:
a calibration that comes out different saves the next one. Where the budget or the weekly cap stops it
before every try has run, nothing is saved. The same command, without `--fresh`, goes on from where it
stopped: the tries that never ran first, then the failed ones again. A failed try there is no budget left
to repeat stays failed:

```
node ~/.claude/desk/bin/bench-calibrate.mjs run --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--timeout 1800] [--seed <n>] [--fresh]
node ~/.claude/desk/bin/bench-calibrate.mjs compare --tasks <set dir>/calibrated/v<n>.json --arm <name>=<model>[:<effort>] [--arm …] \
  --max-budget-usd <usd> [--total-budget-usd 5] [--timeout 1800] [--seed <n>] [--plans <file>] [--providers <file>] [--fresh]
```

Before any model runs, `run` tests each task's merged fix against its own hidden tests on this computer. A
task whose fix fails is left out with the failing check named, and with fewer than 20 left it stops and
says how many more are needed. It also stops before the next try once 20 tasks can no longer be kept, and
says how many were kept, how many were lost and what the calibration has spent. A set frozen before
prompts said how the work is tested is refused, with the command that freezes it again.

`compare` runs Opus beside each model you name, once per task, all on that one version. Opus runs afresh:
the calibration runs chose the tasks, so they would flatter it. An arm that names no effort runs at
medium. One on a GPT or Codex model runs through Codex, as in `bench-arm3.mjs`. With fewer than 20 tasks
in the set it runs nothing, and the report says the bench cannot judge; it says so too when fewer than
20 tasks were scored on every arm. A set whose tasks or hidden tests have changed since it was saved is
refused.

Each calibration and comparison has a folder of its own under `calibrated/`: a changed task or hidden
test, or an arm on another model or effort, starts a new one, and so does `--fresh`. Neither adds a line
to `bench-results.jsonl`, so no model goes live on a comparison alone.

**`bench-blind.mjs`** turns a bench run into blind scoring sheets. `export` reads the output
folder's `run.json` and writes, under `<out>/blind`, one Markdown sheet per task in `sheets/`: the
ticket text, the rubric (`desk/bin/bench-rubric.md`, or `--rubric <file>`) and every arm's diff
under a letter drawn at random per task, with an arm that made no diff, or whose run failed, shown
as "no change produced". Names of models, arms and efforts in a diff (a co-author trailer, a comment, a branch
name) become `[redacted]`. It also writes `scores.csv`, a `task,letter,score` template with the
scores blank, and `key.json`, which maps each letter to its arm and is named by no sheet.

`judge` fills in the scores. ChatGPT is the judge of every arm not on Codex, never Claude: a Claude judge favours
Claude's work (on the ds-535 bench, opus judges put the Claude arms above Kimi and a ChatGPT judge
on the same sheets put them below). Each sheet goes alone, copied into an empty folder, to its own
`codex exec --sandbox read-only` session, which never sees `key.json`, and its reply fills that
sheet's rows of `scores.csv`. A reply that is not one `task,letter,score` line per letter is asked
again once, then that sheet's rows are left blank and named; the judge never makes up or copies a
score. Before any sheet it runs `codex --version` and one test call, and exits 3 naming what is
missing, with nothing written, when codex is not installed or not signed in. It writes
`judge.json`, so the report names the judge and its codex version. Do not score sheets with a
Claude subagent.

A run with an arm on Codex needs a second judge, since ChatGPT would be scoring its own vendor's
work. `judge --judge claude` sends the same sheets, each alone in an empty folder, to a read-only
`claude -p` session with no settings but rules that keep it from reading the export folder, and so
`key.json`. Its scores go to `scores-claude.csv` beside `judge-claude.json`, and `scores.csv` is
left as it is. Claude's scores count only for the arms on Codex.

`join` then attaches the scores to the arms through the key and writes `joined.json`. A sheet with
a missing, out-of-range or unknown score is listed and none of its scores count. Where
`scores-claude.csv` is there, a letter whose arm ran on Codex takes Claude's score and every other
letter takes ChatGPT's, so no arm is scored by its own vendor; each score names its judge, and the
report names each arm's judge under its score. Without it, a Codex arm's scores are ChatGPT's, and
`joined.json` and the report list them as scored by their own vendor:

```
node ~/.claude/desk/bin/bench-blind.mjs export --tasks <tasks.json> [--out <dir>] [--dest <dir>] [--rubric <file>]
node ~/.claude/desk/bin/bench-blind.mjs judge --tasks <tasks.json> [--out <dir>] [--dest <dir>] [--judge chatgpt|claude]
node ~/.claude/desk/bin/bench-blind.mjs join --tasks <tasks.json> [--out <dir>] [--dest <dir>]
```

**`bench-report.mjs`** writes one report per bench run to `<out>/report.md`, with each arm beside the
Phase 0 baseline. For each arm it shows the tasks accepted out of the tasks run, the mean blind score
from `joined.json` with the judge `judge.json` names under it, and the runs that failed, which count in no other figure. Per accepted task, it
gives the median uncached input, cache-write, cache-read and output tokens, and the median quota
points per account. Over every scored run, accepted or rejected, it gives the median cache-write
tokens and the median input-equivalent tokens: each kind of token at its list price for the arm's
model, as uncached input (cache writes at the 5-minute rate), or "not priced" for a model desk has no
prices for. The baseline column comes from `phase0-report.mjs`'s output saved as
`<out>/phase0-baseline.txt` (or `--baseline <file>`). It holds the baseline's tokens per accepted
ticket, its 7-day quota points divided by the tickets it accepted, and its fix tries per accepted
ticket, and it names the baseline's last day. With no baseline, the column reads "no baseline" and
the report gives the command that produces one. Until the scores are joined, the score reads "not
scored". A run the cap or budget never started is listed as not run. When the arms did not run the
same tasks, the report puts no two arms side by side: each arm gets its own table beside the
baseline.

Each arm also shows £ per accepted task and accepted tasks per 5-hour window, priced from the plan
table at `<out>/plans.json` (or `--plans <file>`), which you write by hand from each provider's own
page. Each plan row gives its provider, plan, monthly price and currency, the date and URL the price
was read from, its windows (`{ name, hours, size, unit }`), and the arms or models it serves; a
served entry may carry its own windows where the plan's allowance is per model. The table's `rates`
list gives each other currency's rate to GBP and the date it was read. Accepted tasks per 5-hour
window is that window's size over the arm's median use per accepted task. £ per accepted task is the
monthly price in £ over the accepted tasks a month of windows allows at that use, the tightest
window binding. The bench records use only in `weekly points`, so a window in any other unit reads
"not measured". An arm with no plan, or a price with no rate, reads "not priced" and the report
names why; a price read over 31 days ago is flagged stale. The report states figures and gives no
verdict:

```
node ~/.claude/desk/bin/phase0-report.mjs --days 7 > <out>/phase0-baseline.txt
node ~/.claude/desk/bin/bench-report.mjs --tasks <tasks.json> [--out <dir>] [--blind <dir>] [--baseline <file>] [--plans <file>] [--baseline-arm <arm>]
```

Each report written, except one on a calibrated set, also appends one line to `bench-results.jsonl` in
the desk usage dir, beside `bench-quota.jsonl`. The line names the report and its plan table, and holds each arm's tasks run,
accepted, rejected and failed, pass rate, £ per accepted task and blind score. The pass rate is
accepted of every run accepted, rejected or failed, so a run that timed out counts against it. An
OpenCode Go arm's £ per accepted task measures each `usd` window on its plan row by the dollars each
accepted run counted against the allowance, so the model's monthly limit binds where it is the
tightest. Its baseline arm is the arm on Claude that `--baseline-arm` names; without it, the report's
one arm on Claude, or of several the one named `opus`, else the first in arm order. An arm stopped
before any run has no model and is not counted as one. The line records the baseline arm and why,
and with no arm on Claude it has none and says so. A worker model
lever's value that names an endpoint model (`<provider>/<model>`) is drawn on live tickets only once
its newest line passes; the worker-model lever's first is `opencode-go/kimi-k3.1-pro`. A line passes
when the model ran the same tasks as the baseline arm, its £ per accepted task is no more than the
baseline arm's and its pass rate is no lower. A figure missing on either side is not a pass. Until then no ticket draws the value, and the levers page lists it as waiting on the bench.
Once it has passed, it is drawn only while its allowance guard has room: on OpenCode Go, the guard
is the bench's own allowance ledger against the plan table's monthly limit, under the same cap and
reserve. A ticket that would draw it while that window is spent runs on the baseline instead, and
its assign record says why. The levers page's bench panel shows the newest reports, each model with
its £ per accepted task, pass rate and blind score.

A ticket that drew an endpoint value runs its worker the way the bench runs an endpoint arm
(`worker-endpoint.mjs`): Claude Code on the provider's endpoint with the model after the slash, behind
`endpoint-proxy.mjs`, which alone reads the key. Its environment holds no Claude credential, and its
`CLAUDE_CONFIG_DIR` is a folder of its own session's, `<state>/endpoint/<ticket>/<session>`. It is
fresh and empty when the session first starts, and a resume runs in the same folder, which then
holds only that session. Its settings deny the key file and its folder to every tool. Each start's
spend is a line in `bench-quota.jsonl`, written as the proxy records each response's allowance, so
the allowance guard counts live workers beside the bench's own runs; a worker still running counts in
each window from when its spend was last read. The spawn record names the endpoint. The draw checks
the key file (it must exist and be `chmod 600`) beside the bench row and the allowance, and a ticket it
refuses runs on the baseline with the assign record's `fallbacks` saying why. At each start the pass
checks all three again: where any refuses a fresh start, it runs on the baseline, and the spawn line
and the start's record (`model_fallback_why`) say why; a resume waits for the next pass instead, since
its session can only resume on its own model. `worker-endpoint.mjs` checks the allowance once more
just before claude starts.

**`bench-replay.mjs`** asks whether the spawn preflight and the decider need Opus. It samples
calls Opus answered in the last `--days` from every batch of this repo (or each `--state`): a
preflight's record under `<state>/preflight/`, which `spawn-worker.sh` writes on every spawn, and a
decider session's prompt and reply under `<state>/decider/`. A call whose files cannot be read, a
preflight from before they were recorded, and an answer that cannot be read line by line are left
out and counted. Each call is answered twice more. The no-model side is a script that answers from
the call's recorded inputs whatever needs no model and marks the rest "needs a model". The model
side (`--model`, Haiku by default, at low effort) is sent the same prompt: a preflight in a
throwaway checkout with the recorded settings and tools, a decider with no tools. Each model replay
goes through the bench's quota guard first. `<out>/replay-report.md` gives, per call type, each
side's share of answers that match Opus's, tokens per call and quota points, and lists every
mismatch:

```
node ~/.claude/desk/bin/bench-replay.mjs --out <dir> [--state <dir>]… [--days 7] [--sample 20] [--model haiku] \
  [--max-budget-usd 0.5] [--total-budget-usd 5] [--seed <s>] [--no-haiku]
```

With `--reuse-opportunity` it asks something else: how often the tool result a worker had just read
already gave its next step, so that step needed no model turn. It reads the worker logs (subagents'
turns included), prints a table and stops: it runs no tool, calls no model and writes no file. A turn
is eligible when it made one tool call that only reads, every call of the turn before it is known to
have succeeded with nothing on stderr, and one of those results gives the exact command, or another
tool's whole input as JSON. A call that writes, uses the network or runs a program desk does not know
to only read is not eligible. Nor is any turn after a shell command: Claude Code logs a command's stderr
as part of its output, so no log shows that it wrote nothing there. Those turns have rows of their own.
The last row is an upper bound: the results hold every argument value, whatever chose the call, after a
shell command or not. Each row gives its turns and cost, and their share of all turns and cost. Cost is
at API list prices, with each turn's output estimated, since a log records output only per run:

```
node ~/.claude/desk/bin/bench-replay.mjs --reuse-opportunity [--state <dir>]… [--days 7]
```

**`bench-arm1.mjs`** runs arm 1: each task twice, as `filed` (the ticket text alone) and as `packet`
(the ticket text with its task packet after it), both on opus at medium effort, with nothing else
different. A task's packet is `<set dir>/packets/<task id>.md`, written from the ticket and the base
commit only, never from the merged PR. It names the entry points and consumers, the conventions to
reuse, the criteria the worker can check itself and the commands that check them. No arm may read
the packets folder. A task with no packet is skipped on both sides. A packet that quotes a line of the
task's merged diff or hidden tests is refused. Lines under 20 characters, or with no letter or digit,
do not count. Both kinds of task are named when the run starts and listed under "Left out" in
the report. The report then puts `filed` beside `packet`:

```
node ~/.claude/desk/bin/bench-arm1.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--out <dir>] [--timeout 1800] [--seed <n>]
```

**`bench-arm-pack.mjs`** asks whether a start-4b stage pack saves quota: the first `--limit` tasks
(default 10) run as the baseline and as `pack-4b`, both on one model (`--model`, default `opus`) at medium effort, the second with the
start-4b pack appended to its system prompt, so it is in context from turn 0. The pack is the skill
files a worker starting at Stage 4b reads, taken from the installed skills (`--skills`) and joined
with every paragraph an earlier file already holds dropped. Each pack run keeps it as `system.md`,
and its run key hashes it, so a changed skill file is a new run. The baseline arm keeps the name an
earlier run gave it (`--baseline-arm`, default `opus`), so its stored results are reused rather than
paid for again. The model is part of a run's key, so give `--model` the model the stored runs named:
the DS-535 baseline ran as `claude-opus-5-5`, which `opus` does not reuse. A new run under that name
is still on the newest Opus, so compare each side's `ran_at` before trusting the pair. No arm may read the skills folder. `bench-report.mjs` then puts the two side by side:

```
node ~/.claude/desk/bin/bench-arm-pack.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--out <dir>] [--timeout 1800] [--seed <n>] [--limit 10] [--baseline-arm opus] [--model opus] [--skills <dir>]
```

**`skill-ride.mjs`** measures what such a pack would replace. For each start stage, over the worker
logs of the last `--days` (default 14), it prints the sessions, the bytes they read from skill files
and the mean remaining-turn fraction of those reads: a Read at turn i of n rides the n - 1 - i turns
after it, where a pack loaded at turn 0 rides them all. The byte-weighted mean is the share of the
read bytes that rides the rest of the session. A session is one spawn, from `spawn-worker.sh`'s
`desk_spawn` event to the next, and only the main thread's Reads count. It reads every batch's logs
(the standing batch, named and archived ones) unless `--logs` names the folders. `--files <stage>`
lists that stage's skill files instead:

```
node ~/.claude/desk/bin/skill-ride.mjs [--days 14] [--logs <dir>]… [--skills <dir>]… [--files <stage>]
```

**`test-output-replay.mjs`** measures how much of what a worker started at Stage 4b reads is test and
build output, and how much of it each of two treatments would cover. It reads saved worker logs and
runs nothing they name. `compact` is desk's own filter: it leaves out lines about passing tests and
keeps every other line word for word. `rtk` is [RTK](https://github.com/rtk-ai/rtk)'s `rtk pipe`,
used only where `rtk` is already on PATH; otherwise its columns read "unavailable", and the report
gives only the share of bytes held by commands its filters name. The table ranks the commands by the
bytes the model was shown, reads of a background run's output file included, with each treatment's
share and the estimated bytes after it. What a treatment does not cover is listed with why (a piped
command, output it does not recognise). The sample is fixed: the first run saves the newest
`--sessions` finished start-4b sessions to `--sample`, each with a hash of its log, and later runs read
only those, naming any whose log is gone or has changed:

```
node ~/.claude/desk/bin/test-output-replay.mjs --sample <file.json> [--sessions 20] [--logs <dir>]…
```

**`bench-test-output.mjs`** asks whether either treatment lowers cost or quota per accepted task. The
first `--limit` tasks (default 12) run as the baseline, `compact` and `rtk`, all on one model at medium
effort and scored by the same hidden tests. It spends under the bench's budgets, cap and reserve, and
stored baseline runs are reused as in `bench-arm-pack.mjs`. In a treated run, a hook in that run's own
settings sends each plain test or build command (one command of plain words and simple quotes, with no
variable, pipe or redirect) through `test-output.mjs`, which runs it once, keeps its whole output in a
log the model can read, and returns its exit status. A failed command's test names and output are kept
word for word; past 24,000 characters the lines naming a failure are kept before any other, one too
long to leave room for the others cut short, and the result names the log line the first missing one is
at. Output a filter cannot read is shown unchanged and recorded as a fallback. The rtk arm is stopped
before any run, saying why, where rtk is missing or has no filter for any command the tasks' repos
configure: it has none for `tests/run.sh`, so on the DS-535 set it does not run.

The printed report gives each arm's acceptance, failed attempts (earlier ones included), Claude quota
points and API-equivalent cost per accepted task over every attempt, input tokens, elapsed time,
retries (a command run again with no edit since), reads of the full log, fallbacks and unsupported
commands. A missing cost or quota reading is said, never counted as zero. It then holds each treatment
to a bar: at least 20% less median input over 12 paired tasks, no diagnostic line of a failed command
lost and no fewer tasks accepted. A line is lost when the model was not shown it word for word as a line
of its own, as often as it was printed: one past the 24,000 characters is, and so is one `rtk` rewrites.
Each treatment reads met, not met, or insufficient evidence (fewer than 12 pairs, nothing treated, no
failing command among them, a failed command in a format whose lost lines cannot be counted, or a pair
whose sessions did not both name the same model: a new run is on the newest model of its family, so a
baseline stored before a new version came out has to be run again). Nothing is adopted from it. The
tasks are whole implementation tasks, not Stage 4b sessions, so only the replay speaks for Stage 4b.
`report` prints it again without running anything:

```
node ~/.claude/desk/bin/bench-test-output.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--out <dir>] [--timeout 1800] [--seed <n>] [--limit 12] [--baseline-arm opus] [--model opus]
node ~/.claude/desk/bin/bench-test-output.mjs report --tasks <tasks.json> [--out <dir>] [--baseline-arm opus]
```

**`bench-arm2.mjs`** runs arm 2, a shadow Codex review seat against the current Opus finder seat, on
the frozen tasks with real defects put back. `seed` takes a CSV of review findings (`repo`, `pr`, `file`,
`line`, `acted_commit`, any other columns kept) and reverts, onto each task's merged tree, the hunk of
the acting commit at the finding's file and line. It records each seed in `<set dir>/seeds/<task id>/`
and lists each finding it could not revert cleanly with the reason. A run gives `current` and `codex`
each their own checkout holding the seeded change and the same brief, written from desk-review's
files. Neither is told about the seeds. The Codex seat runs through `codex-exec.mjs`, read-only, at the
finder effort in the repo's §3b Codex review and at this command's `--timeout`. A run that times out or
fails is marked failed and none of its findings are scored. A finding inside a seeded hunk is a hit. Any
other is listed in the report with an id, and counts only once you mark it `real` or `false-alarm`:

```
node ~/.claude/desk/bin/bench-arm2.mjs seed --tasks <tasks.json> --findings <findings.csv> [--seeds-dir <dir>] [--rewrite]
node ~/.claude/desk/bin/bench-arm2.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--seeds-dir <dir>] [--out <dir>] [--timeout 1800] [--seed <n>]
node ~/.claude/desk/bin/bench-arm2.mjs report --tasks <tasks.json> [--out <dir>]
node ~/.claude/desk/bin/bench-arm2.mjs mark --tasks <tasks.json> [--out <dir>] <id> real|false-alarm
```

**`bench-arm3.mjs`** runs arm 3: each task on four implementers, `codex-medium` and `codex-high`
(Codex Sol, `gpt-6.1-sol`, at medium and at high effort), `opus-medium` and `sonnet` (at the CLI's
default effort), each in its own checkout at the task's base. A Codex side runs through
`codex-exec.mjs`, the same call `desk-codex` makes: stdin closed, its final message saved as
`last-message.txt`, ended at `--timeout`, and the model and effort passed on the command line. Its
sandbox is `workspace-write` on the checkout, with no network and no writable `/tmp`, so it can write
only there. It runs on the Codex login whose weekly reading the quota guard takes before and after,
and spends none of the USD budget. Its tokens come from its own session log, kept as
`codex-session.jsonl`. Every tool call the sandbox refused is listed under `refusals` in its
`result.json`, and the run is still scored on its hidden tests. The report gives the Claude and Codex
allowances separate rows. A caller's Codex arm with `system` text gets it at the head of its prompt,
kept as `system.md` as a Claude arm's is. A stored result for any arm with `system` text whose folder
has no `system.md` ran without it: the bench marks it void and runs it again, and the report counts a
void run as not run.

Every Codex bench run, arm 2's seat included, and the blind judge run in a throwaway home under the
desk usage dir, so they load none of your skills or user-level instructions, as a Claude side loads
none. The quota guard's one-line usage probe, which scores nothing, runs in your own home. The
throwaway home links to everything in your own but `~/.agents`, `~/.claude` and `~/.codex`, and to
everything in the Codex login's folder but its `AGENTS.md`, `AGENTS.override.md`, `skills`, `plugins`, `memories` and
`hooks.json`, so the login and its config still work. It is removed when the run ends, and
`result.json` records it under `isolation`. A stored Codex result with no `isolation` is not
comparable: the report lists it as not run, it gets no blind sheet, any blind score it has counts
nowhere, and the next bench runs it again. Score that new run on sheets exported to a new `--dest`.

`--fable`, which asks for a fifth side on Claude Fable, is refused before anything runs: no desk
session may run on Fable.

```
node ~/.claude/desk/bin/bench-arm3.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--out <dir>] [--timeout 1800] [--seed <n>] [--fable]
```

**`model-trial.mjs`** runs the blind trial of smaller, Codex and open models on five desk activities:
refuting a review finding, picking a triage lane, the admission checks, summarising a CI failure and
writing PR text. The plan, the arms and how to read the result are in
[`docs/model-trial/plan.md`](../model-trial/plan.md). `build` calls no model: it turns the references in
`evals/model-trial/inputs.json` into `<out>/<activity>/tasks.json`, reading ticket text from this
computer's triage logs and CI logs from GitHub, and refuses to change a set once it is built. `run`
sends every input to every arm under the bench's quota guard and budgets. For refutation, triage and the
admission checks an arm reads a checkout of the input's own commit and can change nothing. For CI failures
and PR text it gets only the text it is sent. A reply the activity's check cannot read is asked again, up to three
sessions. With no `--arm`, it runs Opus, Sonnet, Haiku, three OpenCode Go models and each model the
Codex login lists. A Claude arm names a family and runs its newest model, which the result records.
Each activity's folder is one `bench-blind.mjs` reads, so score it with `export`, both judges and
`join`. `report` then writes `<out>/results.md`:

```
node ~/.claude/desk/bin/model-trial.mjs build --out <dir> [--inputs <file.json>] [--activity <name>]…
node ~/.claude/desk/bin/model-trial.mjs run --out <dir> --max-budget-usd <usd> [--total-budget-usd 5] [--activity <name>]… \
  [--arm <name>=<model>[:<effort>]]… [--timeout 1800] [--seed <n>] [--plans <file>] [--providers <file>]
node ~/.claude/desk/bin/model-trial.mjs report --out <dir> [--activity <name>]…
```

**`bench-pr-text.mjs`** runs arm 4: each task's PR description written three ways from the same
inputs (the ticket, the commit subjects, the changed files and the repo's PR template at the base).
`opus` (medium effort) and `haiku` also get the merged diff, and run with no tools in an empty folder
under the bench's quota guard and USD budget. `no-model` fills the template with no model call. A repo
with no PR template gets desk-pr's Summary, Changes and Testing sections. Each description goes through
the repo's §4 PR-description checks in a checkout at the base; a repo with none reads "no checks
configured", not a pass. A task with no merge commit is left out and named. Results go to
`bench-pr-text-out` beside the task set, apart from the code arms'. `bench-blind.mjs --out <that
folder>` makes the sheets, showing descriptions under random letters against
`desk/bin/bench-pr-text-rubric.md`. After `join`, `report` writes `<out>/report.md`, with each side's
check pass rate, mean blind score, tokens per description and quota points:

```
node ~/.claude/desk/bin/bench-pr-text.mjs --tasks <tasks.json> --max-budget-usd <usd> [--total-budget-usd 5] \
  [--out <dir>] [--timeout 1800] [--seed <n>]
node ~/.claude/desk/bin/bench-pr-text.mjs report --tasks <tasks.json> [--out <dir>] [--blind <dir>]
```
