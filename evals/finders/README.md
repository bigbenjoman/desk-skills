# Finder eval files

`skill-eval.mjs --finders` (desk/bin/finder-eval.mjs) replays reviewed PRs at their recorded heads
through review seats and scores each seat against a pass rule written here before the run. One JSON
file per replay set:

```json
{
  "pass_rule": { "min_recall": 0.8, "max_false_positive_share": 0.2 },
  "seed": "optional default seed",
  "house_asks": "optional: §4 What review here consistently asks for, carried after the bar",
  "learned_checks": "optional: review-bar.learned.md's text, carried after the house asks",
  "prs": [
    { "id": "pr-2381", "pr": 2381, "title": "fix(handoff): …", "description": "the PR's author-written body", "base": "<sha>", "head": "<sha>",
      "known": [{ "id": "k1", "severity": "P1", "file": "desk/bin/handoff.mjs", "line": 42, "title": "…" }] },
    { "id": "pr-2375", "pr": 2375, "base": "<sha>", "head": "<sha>", "known": [] },
    { "id": "pr-2290", "pr": 2290, "base": "<sha>", "head": "<sha>", "slice": "misses",
      "known": [{ "id": "m1", "severity": "P1", "file": "desk/bin/x.mjs", "line": 7, "title": "…" }] }
  ]
}
```

- **`pass_rule`** is required: an eval file without one is refused before any run. `min_recall` is the
  least share of known P0 and P1 findings a seat must find; `max_false_positive_share` the most share
  of PRs on which a seat may raise a P0 or P1 that is neither known nor rejected by the refuter. Either
  or both, each from 0 to 1, compared on the point estimate (the report gives the 95% interval too).
  The thresholds are the eval owner's call, written before the run.
- **`known`** lists the PR's confirmed P0 and P1 findings at `head`; an empty list is a clean PR. The
  main set is every PR with a known finding and as many clean PRs, or all of them
  when there are fewer, drawn by the seed. The report names the PRs left out. Each needs a `title`
  saying what the bug is: a P0 or P1 in the same file within 10 lines finds it only where the refuter
  confirms that finding and says it is the same bug as the title.
- **`"slice": "misses"`** marks a PR whose review called it clean and whose finding the outside
  reviewer later confirmed (the PRs `review-misses.mjs` records in `<state>/review-misses.jsonl`). They
  are scored apart from the main set and the pass rule does not judge them.
- `title` and `description` are the seat prompt's intent paragraph, as a review gives it.
- `base` and `head` must be commits in the `--repo` checkout the eval runs against.

## Building a set

`finder-set.mjs` writes one from a repo's merged PRs and the reviews desk posted on them, and from
`review-misses.jsonl` for the misses slice. Run it in the checkout the eval will use:

```
node ~/.claude/desk/bin/finder-set.mjs --out evals/finders/<set>.json [--prs 200]
```

A PR is flagged where a review confirmed every P0 and P1 it counts, each at a line its reviewed commit
holds. A finding's `title` is what the review says of it. As many PRs whose reviews found none are taken
as clean. A PR whose commits are not in the checkout, or whose findings cannot be placed or are not
described, is left out and named in the output and in the file's `left_out`. `known` is what desk
confirmed at the time, not every bug there was. The pass rule written is the example above.

`desk-skills.json` is this repo's set, from its 200 newest merged PRs on 2026-12-28: 24 with a known P0
or P1 and 24 clean. The repo had no `review-misses.jsonl`, so its misses slice is empty.

## Comparing how much a finder reads

`--compare-reading` runs each Claude seat twice on every PR: the live prompt, and the same prompt with
one paragraph more, telling it to read the diff and the changed files and to open another file only to
prove or disprove a specific claim. The report adds a section per seat: known P0s and P1s found, refuted
and new confirmed findings, cache writes and cost for each version, and for each known finding the
shorter version missed, whether that version read its file. A pair with either run unfinished is left
out and counted, and under 20 finished pairs the section says there are too few to judge. It claims no
saving, and no live review reads the shorter prompt.

`--sample 10` draws 10 flagged and 10 clean PRs, exactly 20 pairs a seat, so one unfinished pair leaves
too few; take a few more.

```
node ~/.claude/desk/bin/skill-eval.mjs --finders --compare-reading --eval evals/finders/desk-skills.json \
  --repo <checkout> --seat lena-code-reviewer=opus --seat nadia-security-auditor=opus --sample 12 \
  --max-budget-usd <usd> --total-budget-usd <usd>
```

## Comparing Opus and Sonnet

`--compare-models` runs each seat, named on `opus`, on Opus and on Sonnet on every PR, with the same
brief, instructions, effort and refuter. The report adds a section per reviewer: its effort, the version
of its instructions, the model versions that ran, finished pairs, known P0s and P1s confirmed, new
confirmed findings, rejected findings and cost for each model, and every known bug Opus confirmed and
Sonnet missed. A reviewer passes where Opus confirmed a known bug in 20 finished pairs or more and Sonnet
missed none of those bugs. Each is judged alone. A pair with either run unfinished, by a failure, the
spend cap or a finding its refuter left unanswered, is left out and counted.

```
node ~/.claude/desk/bin/skill-eval.mjs --finders --compare-models --eval evals/finders/desk-skills.json \
  --repo <checkout> --seat simplicity=opus --seat mira-playwright-expert=opus --refuter-model codex \
  --max-budget-usd <usd> --total-budget-usd <usd>
```

`--refuter-model codex` has Codex refute every P0 and P1 finding of both models, one finding a call, as it
does in most live rounds. A result counts only in rounds whose refuter is the replay's: leave the flag out
and Claude refutes, and the result then moves no reviewer in a round Codex refutes. Codex must answer a
probe before the run starts. Its calls use the Codex login's allowance, outside both spend caps, and the
report gives their cost as `not metered`.

The tests reviewer is `mira-playwright-expert`. The `simplicity` seat runs on the installed desk-kiss
SKILL.md, and its version is `desk-kiss` and the first 12 characters of that file's SHA-256. In a live
review it is a general-purpose agent that can also read the ticket; here it has the PR's title and
description.

To let live reviews use the result, record it and then approve it (Ben's call), in that order:

```
node ~/.claude/desk/bin/levers.mjs replay <repo> <out>/results.json
node ~/.claude/desk/bin/levers.mjs approve <repo> finder-model sonnet-light
```

Each reviewer that passed can then run on Sonnet in tickets the `finder-model` lever draws
`sonnet-light` for, while its instructions, effort and refuter are still the replay's. Replay at the
effort live reviews start at (`--seat simplicity=opus:medium`, say; `desk-env effort 4b` prints it).

A set's known bugs are the ones any seat found, not only these two reviewers. `desk-skills.json` has 24
PRs with one, so a reviewer is judged only if on Opus it finds the known bug in 20 of those 24. One that
rarely finds a P0 or P1 will read as too few to judge until the set holds more of the bugs it does find.
