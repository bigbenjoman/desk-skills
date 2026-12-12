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
      "known": [{ "id": "m1", "severity": "P1", "file": "desk/bin/x.mjs", "line": 7 }] }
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
  when there are fewer, drawn by the seed. The report names the PRs left out.
- **`"slice": "misses"`** marks a PR whose review called it clean and whose finding the outside
  reviewer later confirmed (the PRs `review-misses.mjs` records in `<state>/review-misses.jsonl`). They
  are scored apart from the main set and the pass rule does not judge them.
- `title` and `description` are the seat prompt's intent paragraph, as a review gives it.
- `base` and `head` must be commits in the `--repo` checkout the eval runs against.
