# Trial report: which desk activities a smaller or local model can take

DS-1836. Results of the trial set out in `plan.md`, run on 23 and 24 December 2026. It reports only:
nothing in desk switches model because of it.

## The answer

- **Kimi K3.1 Pro passes on refutation, admission checks and PR text.** It runs on the OpenCode Go Plus plan
  desk already has. It is too large for a 256 GB Mac.
- **Of the two open models that fit in 256 GB, MiMo-V2.6-Flash passes on triage and GLM-5.3-Flash on
  refutation.** Refutation cannot move to any model until desk has a check that catches a finding wrongly
  rejected.
- **A Mac Studio M5 Ultra would not pay for itself on these activities.** Triage is about 2% of a week's use on
  the M5 Pro, so none of that Mac's subscriptions could be dropped. The answer covers the M5 Pro only.
- **Sonnet passes on refutation, triage and PR text.** That spends less of the same Claude allowance. It drops
  no subscription.
- **Codex models look strong on CI-failure summaries and admission checks, but this is unconfirmed.** Only
  ChatGPT has scored them, and it is their own vendor.

## Not done, and accepted

| Criterion | What is missing |
|---|---|
| AC3 | The Codex arms have no score from another vendor. `plan.md` had Claude score them. The person decided on 24 December to use no Claude judge, and accepted that these results stay unconfirmed |
| AC5 | Whether a subscription on the M4 Pro could go. On 25 December the person accepted an answer for the M5 Pro only |

## Results

A model is a candidate where, against Opus, its usable answers and its matches with the record are each
no more than one lower, and its mean blind score is no more than 0.25 lower. These limits were set
before any run. ChatGPT did all the scoring, without seeing which model wrote an answer. The same 116 inputs
went to each of 14 models: 1,624 runs, of which 3 failed, all MiMo's. `results.md` in the trial's output
folder, which is not in this repo, gives each model's rounds to clean, findings rightly confirmed and median
seconds.

| Runs on | The versions that ran |
|---|---|
| Claude | `claude-opus-5-6` (the reference), `claude-sonnet-5-6`, `claude-haiku-5-5` |
| Codex | `gpt-5.6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6.2-astra`, `gpt-6.2-sol`, `gpt-6.3-astra` |
| OpenCode Go Plus | `kimi-k3.1-pro`, `glm-5.3-flash`, `mimo-v2.6-flash` |

The ticket asked for Sonnet 5.5. Desk runs the newest of each Claude family, so Sonnet 5.6 ran instead.

Usable answers / matches with the record / blind score out of 5. **Bold** meets the rule.

| Activity (inputs) | Opus | Sonnet | Haiku | Kimi K3.1 Pro | GLM-5.3-Flash | MiMo-V2.6-Flash |
|---|---|---|---|---|---|---|
| Refutation (24) | 24 / 17 / 3.75 | **24 / 17 / 3.92** | **24 / 16 / 3.50** | **24 / 16 / 4.21** | **24 / 16 / 3.63** | 24 / 15 / 4.04 |
| Triage lane (23) | 23 / 22 / 4.26 | **23 / 21 / 4.22** | 23 / 18 / 3.30 | 23 / 19 / 3.91 | 23 / 20 / 3.09 | **23 / 21 / 4.09** |
| Admission (21) | 21 / 16 / 4.29 | 21 / 16 / 3.86 | 21 / 15 / 3.57 | **21 / 16 / 4.14** | 20 / 12 / 3.29 | 17 / 13 / 3.89 |
| CI failure (24) | 23 / 19 / 4.21 | 23 / 14 / 4.29 | 23 / 10 / 3.17 | 24 / 16 / 4.38 | 23 / 9 / 2.50 | 22 / 9 / 2.57 |
| PR text (24) | 24 / none / 4.67 | **24 / none / 4.67** | 24 / none / 3.71 | **24 / none / 4.54** | 24 / none / 3.17 | 24 / none / 3.04 |

On CI failures, a usable answer includes one that named the wrong suite. It counts against the matches.

Haiku meets the refutation rule exactly at its limit, and rightly confirmed 10 findings to Opus's 13.

### The answers were scored twice

Kimi ran after the other 13 models had been scored. So that every score came from the same sheets, ChatGPT then scored
all 14 models again on new ones. The table holds that second scoring. No model's mean moved by more than 0.3.
**One result changed: Sonnet met the admission rule the first time (4.05 to Opus's 4.24) and not the second
(3.86 to 4.29).** So it is not put forward there, and any result close to the 0.25 limit is weak evidence.

### Codex models

Their blind scores come from ChatGPT, so they are left out of the rule. The models below meet the rest of
it: usable answers, and matches where there is a record.

| Activity | Codex models that meet the unscored part | ChatGPT's own score, for information only |
|---|---|---|
| Refutation | 5.6 Terra (16), 6.1 Sol (18), 6.3 Astra (18) | 3.04, 4.17, 4.04 |
| Triage | 5.6 Luna (21), 5.6 Sol (21), 5.6 Terra (22), 6.2 Sol (21) | 3.43, 4.22, 3.70, 4.30 |
| Admission | all but 5.6 Luna: 5.6 Sol and 6.3 Astra match most (19) | 4.14 and 4.52 |
| CI failure | 5.6 Sol (20), 6.2 Astra (19), 6.2 Sol (18), 6.3 Astra (18) | 4.17, 4.79, 4.67, 4.71 |
| PR text | all eight, as nothing is recorded to match | 3.13 to 4.75 |

## For each activity

| Activity | Verdict | Gap to Opus |
|---|---|---|
| Refutation | Keep as is. Sonnet, Haiku, Kimi and GLM-5.3-Flash meet the rule, but live desk re-reads no rejected finding | Kimi: 1 match lower, 0.46 higher. GLM: 1 match and 0.13 lower |
| Triage lane | Candidate: Sonnet, or MiMo-V2.6-Flash among the open models | Sonnet: 1 match and 0.04 lower. MiMo: 1 match and 0.17 lower |
| Admission | Candidate: Kimi K3.1 Pro | Same matches, 0.14 lower |
| CI failure | Keep as is until the Codex models have a score from another vendor | Kimi: 3 matches lower. Sonnet: 5 lower |
| PR text | Candidate: Sonnet, or Kimi K3.1 Pro | Sonnet: the same. Kimi: 0.13 lower |

MiMo took a median of 101 seconds on a triage, against Opus's 15. Kimi took 57 on an admission check, against
18, and 16 on PR text, against 9.

## Estimate: an M5 Ultra with 256 GB

**An estimate from other people's published measurements. Desk has not used an M5 Ultra.**

| | GLM-5.3-Flash | MiMo-V2.6-Flash |
|---|---|---|
| Reading a prompt | 1,016 to 1,217 tokens a second, by length [1] | No published figure found |
| Writing | About 41 tokens a second [1] | About the same (estimate: 15B active parameters to GLM's 18B) |
| Sessions at once | 1 or 2 (estimate) | 1 or 2 (estimate) |
| One triage | About 1 minute (estimate: 22,700 new tokens read, 1,460 written) | About 2 minutes (estimate: 22,500 read, 3,900 written) |

How the sessions figure was reached:

- On a 256 GB M5 Ultra, a different and faster model gave 66 tokens a second in total for one request and
  82 for three [1]. Extra sessions mostly share the same speed.
- On that machine GLM ran out of memory when a 128,000-token prompt was repeated [1].
- A 512 GB M5 Ultra served four GLM sessions at 78 tokens a second in total, with a 278 GiB build that
  does not fit in 256 GB [2].

**The check on a 64 GB Mac.** Measured on desk's M5 Pro with 64 GB on 24 December, with
Qwen3-Coder-30B-A3B at 4 bits and `mlx-lm` 0.32.2. One run at each length, 300 tokens written:

| Prompt | Reading | Writing | Peak memory |
|---|---|---|---|
| 4,008 tokens | 1,049 tokens a second | 70 tokens a second | 18.3 GB |
| 16,008 tokens | 1,495 tokens a second | 51 tokens a second | 19.4 GB |

The Mac was busy with desk's workers (load average about 38), so these are low estimates. A published run on
the same kind of Mac gave 1,781 reading and 54 writing at 16,000 tokens [3]. This model is much smaller than
the two in the trial, so it checks the published figures, not whether those two would fit.

## Cost and payback

**Price.** About $9,500 (about £7,500 at the bench's rate of 0.79) for an M5 Ultra with 256 GB: $5,499 with
96 GB, plus $4,000 for the memory [4]. With the larger 80-core GPU it is about $10,800. I found no UK price,
and could not confirm that the 256 GB option can be ordered today.

**What could move.** Over the seven days to 24 December, at API prices, sessions the usage ledger
records as triage were 1.7% of the use on the M5 Pro. The follow-up checks and parked-item decisions, which
are out of the trial, were 1.1%. Ticket workers were the other 97%. PR text and CI summaries are written inside worker
sessions and are not counted apart.

**What Kimi would cost.** Its 116 answers used 12% of the Go Plus plan's month (OpenCode's own meter, 3% to
15%). So it could take some of this work, not all of it, on the one plan.

**Which subscription could go on the M5 Pro: none.**

- Claude: it has four Ultra plans, so dropping one means moving about a quarter of its Claude use.
- Codex: refutation mostly runs on it, but it also does whole reviews, so that plan stays.
- OpenCode Go Plus: if the candidates moved, it would be used more. Kimi, the candidate for admission checks
  and PR text, is too large for the machine and runs only there.

**On the M4 Pro** there are two Claude Ultra plans, one Codex Pro and one Go Plus. The Go Plus plan read 0%
used on every snapshot from 17 to 21 December. The rest of that Mac's use was not measured. This is a limit of
the report, not a saving: it does not say that any of those plans could go.

| | Saving a month, M5 Pro | Payback |
|---|---|---|
| Studia work allowed on it | $0 | Never |
| Studia work kept off it | $0 | Never |
| For scale: if it did replace one $200 plan | $200 | About 4 years, before electricity |
| For scale: if it did replace one $40 Go Plus plan | $40 | About 20 years, before electricity |

The two Studia rows are the same because all the triage on that Mac, whichever repo it was for, is too
little to free a plan. This report does not split the 1.7% by repo.

The case for the machine would have to come from building tickets, which this trial left out.

## Limits

- With 21 to 24 inputs an activity, a gap of one or two answers can be chance.
- Opus matched the record on only 17 of 24 refutations and 16 of 21 admissions, so the record is not a
  perfect key.
- The hosted open models may run at higher precision than a build that fits in 256 GB.
- Each run used too little to move a subscription's meter, so the quota column of the raw results reads 0.
- For the trial, the person allowed GLM-5.3-Flash and MiMo-V2.6-Flash in this repo's config §3
  `opencode-go` on 23 December. Both were removed on 25 December, so the row names only Kimi K3.1 Pro, as it
  did before the trial. On 24 December the person let Kimi run past the bench's own limit, once, through a
  separate plan table, as OpenCode's meter showed 3% used. No other config row, lever or default was changed for it.

## Sources

1. [MacStories, M5 Ultra Mac Studio review](https://www.macstories.net/stories/m5-ultra-mac-studio-review/): 256 GB, oMLX, GLM-5.3-Flash at mixed 4 and 8 bits
2. [Level1Techs, Mac Studio M5 Ultra 512 GB benchmark](https://forum.level1techs.com/t/mac-studio-m5-ultra-512-gb-local-ai-benchmark-native-mtp-35-to-79-64k-caching-4-client-serving-powermetrics-telemetry/261515): llama.cpp
3. [oMLX community benchmarks](https://omlx.ai/benchmarks/dk91gfoi), read through a search summary
4. [Notebookcheck, new Mac Studio](https://www.notebookcheck.net/Apple-releases-new-Mac-Studio-globally-with-256-GB-RAM-16-TB-storage-and-Apple-M5-Ultra.1378049.0.html)
