# Trial report: which desk activities a smaller or local model can take

DS-1836. Results of the trial set out in `plan.md`, run on 23 and 24 December 2026. It reports only:
nothing in desk switches model because of it.

## The answer

- **No open model passes on an activity that would save a subscription.** MiMo-V2.6-Flash passes on
  triage. GLM-5.3-Flash passes on refutation, which cannot move until desk has a check that catches a
  finding wrongly rejected.
- **A Mac Studio M5 Ultra would not pay for itself on these activities.** Triage is about 2% of a
  week's use, so no subscription could be dropped.
- **Sonnet passes on four of the five activities**, all but the CI-failure summary. That spends less of
  the same Claude allowance. It drops no subscription.
- **Codex models look strong on CI-failure summaries and admission checks, but this is not yet settled.**
  Only ChatGPT has scored them, and it is their own vendor.

## Still open

| Criterion | What is missing |
|---|---|
| AC2 | Kimi K3.1 Pro has not run. Earlier benches had used 342% of its weekly allowance when the trial began |
| AC3 | The Codex arms have no score from another vendor. `plan.md` had Claude score them. The person decided on 24 December to use no Claude judge and leave these results unconfirmed |

## Results

A model is a candidate where, against Opus, its usable answers and its matches with the record are each
no more than one lower, and its mean blind score is no more than 0.25 lower. These limits were set
before any run. ChatGPT did all the scoring, without seeing which model wrote an answer. 116 inputs went
to each of 13 models: 1,508 runs, of which 3 failed, all MiMo's.

Usable answers / matches with the record / blind score out of 5. **Bold** meets the rule.

| Activity (inputs) | Opus | Sonnet | Haiku | GLM-5.3-Flash | MiMo-V2.6-Flash |
|---|---|---|---|---|---|
| Refutation (24) | 24 / 17 / 3.83 | **24 / 17 / 4.04** | **24 / 16 / 3.58** | **24 / 16 / 3.67** | 24 / 15 / 4.04 |
| Triage lane (23) | 23 / 22 / 4.00 | **23 / 21 / 4.09** | 23 / 18 / 3.17 | 23 / 20 / 3.09 | **23 / 21 / 4.00** |
| Admission (21) | 21 / 16 / 4.24 | **21 / 16 / 4.05** | 21 / 15 / 3.57 | 20 / 12 / 3.14 | 17 / 13 / 3.95 |
| CI failure (24) | 23 / 19 / 4.17 | 23 / 14 / 4.25 | 23 / 10 / 3.08 | 23 / 9 / 2.71 | 22 / 9 / 2.65 |
| PR text (24) | 24 / none / 4.67 | **24 / none / 4.71** | 24 / none / 3.75 | 24 / none / 3.46 | 24 / none / 3.17 |

Haiku meets the refutation rule exactly at its limit, and rightly confirmed 10 findings to Opus's 13.

### Codex models

Their blind scores come from ChatGPT, so they are left out of the rule. The models below meet the rest of
it: usable answers, and matches where there is a record.

| Activity | Codex models that meet the unscored part | ChatGPT's own score, for information only |
|---|---|---|
| Refutation | 5.6 Terra (16), 6.1 Sol (18), 6.3 Astra (18) | 3.13, 4.33, 4.13 |
| Triage | 5.6 Luna (21), 5.6 Sol (21), 5.6 Terra (22), 6.2 Sol (21) | 3.39, 4.26, 3.83, 4.13 |
| Admission | all but 5.6 Luna: 5.6 Sol and 6.3 Astra match most (19) | 4.19 and 4.52 |
| CI failure | 5.6 Sol (20), 6.2 Astra (19), 6.2 Sol (18), 6.3 Astra (18) | 4.13, 4.75, 4.63, 4.75 |
| PR text | all eight, as nothing is recorded to match | 2.96 to 4.75 |

## For each activity

| Activity | Verdict | Gap to Opus |
|---|---|---|
| Refutation | Keep as is. Sonnet, Haiku and GLM-5.3-Flash meet the rule, but live desk re-reads no rejected finding | GLM: 1 match and 0.17 lower |
| Triage lane | Candidate: Sonnet, or MiMo-V2.6-Flash among the open models | Sonnet: 1 match lower, 0.09 higher. MiMo: 1 match lower, same score |
| Admission | Candidate: Sonnet | Same matches, 0.19 lower |
| CI failure | Keep as is until the Codex models have a score from another vendor | Sonnet: 5 matches lower |
| PR text | Candidate: Sonnet | 0.04 higher |

MiMo took a median of 101 seconds on a triage, against Opus's 15.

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
sessions and are not counted apart. The M4 Pro's use was not read.

**Which subscription could go: none.** The M5 Pro has four Claude Ultra plans, so dropping one means moving
about a quarter of its Claude use. Refutation mostly runs on Codex, which also does whole reviews, so that
plan stays too.

| | Saving a month | Payback |
|---|---|---|
| Studia work allowed on it | $0 | Never |
| Studia work kept off it | $0 | Never |
| For scale: if it did replace one $200 plan | $200 | About 4 years, before electricity |

The case for the machine would have to come from building tickets, which this trial left out.

## Limits

- With 21 to 24 inputs an activity, a gap of one or two answers can be chance.
- Opus matched the record on only 17 of 24 refutations and 16 of 21 admissions, so the record is not a
  perfect key.
- The hosted open models may run at higher precision than a build that fits in 256 GB.
- Each run used too little to move a subscription's meter, so the quota column of the raw results reads 0.
- For the trial, the person allowed GLM-5.3-Flash and MiMo-V2.6-Flash in this repo's config §3
  `opencode-go` on 23 December. No other config row, lever or default was changed for it.

## Sources

1. [MacStories, M5 Ultra Mac Studio review](https://www.macstories.net/stories/m5-ultra-mac-studio-review/): 256 GB, oMLX, GLM-5.3-Flash at mixed 4 and 8 bits
2. [Level1Techs, Mac Studio M5 Ultra 512 GB benchmark](https://forum.level1techs.com/t/mac-studio-m5-ultra-512-gb-local-ai-benchmark-native-mtp-35-to-79-64k-caching-4-client-serving-powermetrics-telemetry/261515): llama.cpp
3. [oMLX community benchmarks](https://omlx.ai/benchmarks/dk91gfoi), read through a search summary
4. [Notebookcheck, new Mac Studio](https://www.notebookcheck.net/Apple-releases-new-Mac-Studio-globally-with-256-GB-RAM-16-TB-storage-and-Apple-M5-Ultra.1378049.0.html)
