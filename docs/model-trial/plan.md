# Trial plan: which desk activities a smaller or local model can take

DS-1836. Written 2026-12-23, before any trial run. The trial only reports: it switches no activity to
another model. The one config row it needed changed, §3 `opencode-go`, is the person's. It was put back after
the trial, and the report's limits say so.

The trial ran on 23 and 24 December, and `report.md` holds its results. The judging and the last section
below were brought in line afterwards with what was done. The activities, arms and thresholds are as they
were set before the first run.

## Where the activity list comes from

The list is quoted from the routing review's cross-host reconciliation,
`desk-routing-review_cross-host-reconciliation_m4-pro-and-m5-pro_claude-code_fable-5-2_2026-12-21.md`,
section "Roadmap addition from Ben: local and smaller models":

> The likely first candidates are the ones with a cheap, mechanical check on the output: triage, lint
> and admission checks, log and CI-failure summarising, review refutation of a single finding, and
> commit or PR text. Building and fix tries come last, because rework rounds are already the largest
> consumer and a weaker builder adds rounds.

That document is not in the repo. It names the full activity matrix as appendix F of a separate report,
which was not available when this plan was written. The other activities below were read from the
scripts on `main` that start a model session, so a row that is only in appendix F could be missing here.

## In the trial

An activity is in the trial only where something catches a bad result before it costs a round.

| Activity | What desk does with it | Check a script makes | What catches a wrong answer that passes the script |
|---|---|---|---|
| Refutation of one review finding | A `CONFIRMED` finding goes to the author, a `REJECTED` one is dropped | Exactly one verdict in the reply | A stronger model's refutation of the same finding, recorded for every input |
| Triage: the lane | Decides how a ticket is worked | Valid JSON, a real lane, and every file it names exists at that commit | A stronger model's review; live, the worker commits the lane itself after reading the code |
| Admission checks: scope and prior art | Flags a ticket that does not match the code, or repeats earlier work | The checker's own reply schema (`triage-checker.mjs`), with evidence for a pass or fail | A stronger model's review; live, the triage session reads the verdict and its evidence |
| CI-failure summary | Tells a fix try what broke | `diagnose.mjs`: names a suite that failed and quotes one of its FAIL lines word for word | The same check, live. In the trial a wrong suite counts as a usable answer that does not match the record. The cause given is scored blind |
| PR text | The description a reviewer reads | Every heading of the PR template is there | A stronger model's review: the blind score |

For refutation, that last check exists only in the trial. Live, nothing re-reads a finding wrongly
`REJECTED`, so moving refutation would need one added.

Three activities the document names have nothing separate to try. Lint is a script and calls no model.
Desk summarises no logs but a failed CI run's. A commit message is written by the worker that made the
change, in the same session, so it moves only if building does.

## Out of the trial: no check catches a bad result

| Activity | Why |
|---|---|
| The decider, settling a parked item | What it settles is acted on at once. Nothing reviews it |
| Follow-step checks after a merge | A step it passes is settled and leaves the person's list |
| Ruling on a disputed finding | A wrong `uphold` sends a fix try to work on it. Nothing re-reads the ruling |
| Classifying what review missed | A wrong kind adds a line to the learned review bar, which never comes off |
| Sentry investigation | Its account of the cause has nothing to be compared with |
| Drafting an epic's plan | The only check is the person reading it |
| Challenging a lane C or D | It is itself the check on triage. A wrong downgrade starts work nobody agreed |
| Diagnosing why review findings persist | A CI diagnosis is held to the log's FAIL lines. This one has no such text to be held to |
| Judging whether a PR meets its ticket | A criterion it wrongly calls met is not read again |

## Out of this trial, though a check exists

| Activity | Its check | Why not now |
|---|---|---|
| Building a ticket, and fix tries | Hidden tests, CI, review | The routing review puts them last. `bench.mjs` already measures them |
| Finding review issues | `skill-eval.mjs --finders`, against known findings | It has its own gate and pass rule (`evals/finders/README.md`) |

## The inputs

`evals/model-trial/inputs.json` fixes 24 past desk-skills inputs for each activity. This repo is public,
so the file holds references and no ticket text:

| Activity | An input is | The recorded answer |
|---|---|---|
| Refutation | A finding's text and the commit it was raised at | 13 confirmed, 11 rejected, each by the other vendor's model at the time |
| Triage | A ticket key and when it was triaged | The lane: 18 A, 2 B, 4 C |
| Admission | A ticket key, the question and when it was asked | 16 fail, 8 pass, over 12 scope and 12 prior-art questions |
| CI failure | A failed `tests` run on `main` | The suites that run listed as failed |
| PR text | A merged PR's base and merge commit | None: only the blind score compares arms |

`model-trial.mjs build` turns them into the text each arm is sent. Ticket text comes from the triage log
on the Mac that did the triage, so **build on the M5 Pro**. It leaves out any ticket that names another
repo, refuses an activity with fewer than 20 inputs, and refuses to change a set once built.

Limits to read the results with:

- A recorded answer is what desk settled on, not proof. The blind score is there for a better answer
  that disagrees with it.
- Triage has no lane D input and is mostly lane A, so always answering A matches 18 of 24. Read its
  score on the other six on their own.
- CI runs drop out of GitHub's log retention in time. Build before then.
- A Codex arm's sandbox stops writes, not reads, so it could read outside its checkout.

## The arms

| Arm | Model | Runs on |
|---|---|---|
| `opus` | Opus, medium effort: the reference the gap is measured from | Claude |
| `sonnet`, `haiku` | Sonnet at medium effort, Haiku | Claude |
| `codex-…` | One per model the Codex login lists, medium effort | Codex |
| `kimi` | Kimi K3.1 Pro | OpenCode Go Plus |
| `glm-flash` | GLM-5.3-Flash | OpenCode Go Plus |
| `mimo-flash` | MiMo-V2.6-Flash | OpenCode Go Plus |

**Sonnet and Haiku versions.** Since DS-1856, desk's Claude calls name a family and the CLI runs its
newest model. The ticket asks for Haiku 5.5 and Sonnet 5.5. If the newest Sonnet is a later one, that is
what runs, and the results name it.

**The two that fit in 256 GB.** Sizes are from model pages and guides found by web search on 2026-12-23,
not measured here:

- GLM-5.3-Flash: 320B parameters, 18B active. A 4-bit MLX build is
  [about 178 GB](https://huggingface.co/pipenetwork/GLM-5.3-Flash-MLX-4bit).
- MiMo-V2.6-Flash: about 309B parameters, 15B active. A 4-bit build is reported at
  [about 167 GB](https://codersera.com/blog/xiaomi-mimo-v2-6-flash-distill-9b-guide-2026/).

MiniMax M3.1 Flash was passed over: its 4-bit build
[needs about 249 GB](https://openclawdc.com/blog/can-i-run-minimax-m3-1-flash-locally/), which leaves no
room for context. The hosted models may run at higher precision than these builds, so a pass here still
needs a check on the 4-bit weights.

## Scoring

- Blind: `bench-blind.mjs` shows each answer under a random letter with model names removed.
- By another vendor, except for the Codex arms: ChatGPT scored every arm. This plan first had Claude score
  the Codex arms. On 24 December the person decided to use no Claude judge, so the only scores the Codex
  arms have come from their own vendor. The report marks those results as unconfirmed and leaves them out of the rule.
- Recorded for each run: rounds to clean (sessions until the activity's script check passes, at most 3),
  whether the answer matches the record, findings rightly confirmed, and wall-clock seconds.

**Reading the result.** An activity becomes a candidate for a model only where, against `opus`, its
usable answers and matches with the record are each no more than one input lower, and its mean blind
score is no more than 0.25 lower. With 24 inputs a smaller gap cannot be told from chance. These
thresholds were set before any run.

## Running it

Run from this ticket's checkout on the M5 Pro. The three Go models need a row each in
`plans.json` in the output folder, with their monthly limit from the OpenCode console, and
`opencode-go` needs its entry in the bench providers file (`docs/guide/benchmarks.md`).

**The Go arms send ticket text to OpenCode Go.** `run` refuses to start until this repo's config §3
`opencode-go` names all three models, which is the person's call. Without it, run the other arms by
naming them with `--arm`; AC2 then stays open.

Run it from a plain terminal, not inside a Claude Code session: a session's own model settings can
make desk's launch guard hold every Codex call.

```
node desk/bin/model-trial.mjs build --out ~/.config/desk/bench/ds-1836
node desk/bin/model-trial.mjs run --out ~/.config/desk/bench/ds-1836 --max-budget-usd 2 --total-budget-usd 120 --timeout 900 --seed ds-1836
```

`run` stops at the bench's cap (10 points of each weekly allowance unless this computer sets another) or
its reserve. Give the same command again after the reset and it carries on. Then, for each activity
(`refutation`, `triage`, `admission`, `ci-failure`, `pr-text`):

```
node desk/bin/bench-blind.mjs export --tasks ~/.config/desk/bench/ds-1836/<activity>/tasks.json --out ~/.config/desk/bench/ds-1836/<activity>
node desk/bin/bench-blind.mjs judge --tasks ~/.config/desk/bench/ds-1836/<activity>/tasks.json --out ~/.config/desk/bench/ds-1836/<activity>
node desk/bin/bench-blind.mjs join --tasks ~/.config/desk/bench/ds-1836/<activity>/tasks.json --out ~/.config/desk/bench/ds-1836/<activity>
```

`judge --judge claude` is the second judge the trial did not use. It would give the Codex arms a score from
another vendor.

And last:

```
node desk/bin/model-trial.mjs report --out ~/.config/desk/bench/ds-1836
```

### Expected use

Each arm makes 120 runs, more where a reply needs a second round. The basis is 36 recorded Opus sessions
in the triage logs of 15 to 17 December: a median of about $0.31 at API prices, 50 seconds, 31k tokens
written to cache, 220k read from it and 5k output. The other four activities are assumed to cost no more
than triage does, which has not been measured.

| Allowance | Expected | Basis |
|---|---|---|
| Claude, 3 arms | At most about $110 at API prices, plan use and not a charge | 360 runs at $0.31, Sonnet and Haiku counted at Opus's cost |
| Codex, each model | About 16 points of a week | Codex's meter rose 4 points over 30 recorded review calls on 10 and 11 December. Those include whole-branch reviews, so this is probably high |
| Go Plus, each model | About 4M tokens fresh, 26M from cache, 0.6M output, against that model's own monthly limit | The same token counts |
| Judging | 120 sheets for ChatGPT | One session a sheet. Not estimated in points: no recorded basis |

At the default cap of 10 points, each Codex model needs about a week and a half of windows, so the whole
trial spans several weeks unless the cap is raised for it. To start smaller, add
`--activity refutation`: 24 runs an arm.

## What was done after the plan

All of it is in `report.md`:

- 14 models ran on 116 inputs. The set built with 23 triage and 21 admission inputs instead of 24, still over
  the minimum of 20.
- ChatGPT scored the first 13 models blind, then all 14 again on new sheets once Kimi had run.
- The M5 Ultra 256 GB estimate, with its sources, and the check on a 64 GB Mac with a model that fits.
- Keep or candidate for each activity, the gap, which subscription could go, and the payback with and
  without Studia work.
- What changed in desk's config for the trial.

One thing is not done, by the person's decision: a score from another vendor for the Codex arms.
