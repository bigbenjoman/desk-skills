# desk-review Phase 6: report

Read when the review reaches Phase 6. The config, the bar, the entry points, every seat's prompt,
the round rules and the verdict are in `../SKILL.md`, already loaded; a "below" or "above" this file
does not hold points there or to another phase's file.

## Phase 6: report

Always printed, whether or not it is also posted.

```
branch fix/abc-123-rounding → main · round 1 · 14 files · MEDIUM tier · 2 finders + Bea + simplicity + codex cold
bar: default@installed · domain: energy-trader · cross-vendor: codex refuted 2 Claude findings, Claude refuted 1 codex finding

P0 (1)
 apps/api/routes/invoices.py:67        invoice total rounded per line, then summed

P1 (1)
 packages/core/src/money.ts:12         second currency formatter
                                       — packages/core/src/format.ts:8 is the original

P2 (2)
 apps/web/src/components/Pager.tsx:1   no consumer outside its own story
 apps/api/services/tz.py:31            timezone helper rewritten; traces to no AC on ABC-123 (scope, body only)

REQUIREMENT GAPS (3, 1 unverified)  ABC-123
 AC3: "export includes VAT" — no VAT column in the CSV writer
 PERSON'S CALL · AC4: "the job finishes within a minute" — takes 90s on the largest tenant; accept it on the PR or amend AC4. Recommended: amend AC4 to 2 minutes
 AC1: "the cache is keyed per tenant" — UNVERIFIED CODE CLAIM, terminal only, not posted

UNPROVEN PREMISES (1)
 apps/api/jobs/sync.py:12              assumes the vendor retries a 5xx webhook; not run, docs silent

→ posting to #742
```

`UNPROVEN PREMISES` are posted in the review body and counted in no field of the verdict.

A shadow seat's findings (Phase 2) are in the results file alone: never in the report, the posted
body or the per-finding detail. The header's `· shadow: <roles>` is all the report says of them.

The last line says what is about to happen: `→ posting to #<n>`, `→ not posting (--no-comment)`,
`→ not posting: no PR for this branch`, or `→ not posting: §3 <key> is no`.

A sweep reports per PR under one header, and the buckets are **computed by partitioning the queue,
never written by hand**. Findings + clean + errored + merge-skipped equals the queued count; a PR
whose finders errored is `ERRORED`, never `CLEAN`:

```
account: <me> · 23 open non-draft · 1 reviewed at head → 22 queued
tiers: 5 high · 6 medium · 11 low → 31 finders → 21 candidates → 16 confirmed across 5 PRs, 5 rejected
P0 (3)  #460 apps/api/routes/family.py:88  under-13 link skips consent
P1 (4)  #434 packages/core/src/money.ts:14  second rounding rule  [also: coderabbitai]
P2 (9)  #441 (3) · #452 (2) · #460 (2) · #467 (2)
REQ GAPS (2, 1 unverified)  #460 ABC-512 AC2 · #412 ABC-640 AC3 (unverified)
CLEAN (13)    #429 #440 #464 …
SKIPPED (2)   #430 — reviewed at 6ff8e39 · #418 — only base merges since 4c1a80d
ERRORED (0)
```

Then per-finding detail: evidence, suggested fix, and a collapsed `<details>` holding the finder's
reasoning and the refuter's proof. If nothing survives, lead with **"No P0, P1 or P2 findings"**
and one line on what was checked.

## Each finding's check

The results file gives each counted finding a test, a command or a text assertion can prove fixed a
`check`, so a later fix try settles it by running that check, not by a model reading it again:
`{"test": "<command running the test that fails while it stands>"}`, `{"command": "<command that
exits 0 once it is fixed>"}`, or `{"file": "<repo path>", "absent": "<text the faulty code holds>"}`
(or `"present"`: text a fix must add). Each is one line, run from the worktree root. Where no check
can settle it, `"semantic": true`; one with neither is read as semantic. A finding a review try
settled by its saved check (`fix-tries.mjs --verify`, below the review try's briefing) and still
failing is `"checked": true`, `CONFIRMED` with its `check` and no `refuted_by`. `verdict.mjs` puts
them on its last line, the checks line, which the autopilot pass saves on the fix try.

## The first review after a conflict

A PR that had reviewed clean and then met a merge conflict does not owe a second full round of small
fixes. The first review after an autopilot conflict fix try is still round 1: the whole branch, every
routed reviewer, no `since`. Where confirmed P2s are all it leaves outstanding, mark each
`"carried": true` with no `follow_up`, and put the section `verdict.mjs --carried <results>` prints in
the PR body. Run `verdict.mjs` from the ticket's checkout: it reads desk's own records, never the
results file, for the recorded conflict try and a clean, complete verdict at the head that try started
from, and refuses the carry, saying why, where they do not show both. Then the usual round 1 rule
applies: each P2 is fixed, or split to a filed ticket. So it does with config §3b "Carry P2s after a
conflict" (`desk-env get conflict-carry`) `off`, and beside a P0, a P1, a requirement gap, an unrefuted
finding or a reviewer that did not finish. A P0 or P1 it finds has the loop's three rounds. A conflict
resolved in a worker's own rebase, with no fix try recorded, gets no exception.

## The round's findings line

**When a round ends, print its findings line.** A round ends once its fixes are committed, or at once
with none to make. A round that stops instead (a park, or a round-3 P0 or P1 left for the person or a
fix try) prints its line before it stops, with what it has fixed so far. Mark each finding you fixed
`"fixed": true` in that round's results file, then:

```bash
node ~/.agents/skills/desk-review/bin/verdict.mjs --findings <results> --reviewer <self|pr>
```

`self` for desk-ticket's Stage 4b, `pr` for a review of an open PR (desk-review-response's fix loop
included). It prints one `AUTOPILOT_FINDINGS: {…}` line: the round, the reviewer, the head, the
counts the verdict attests, how many were fixed, whether it was a targeted round carried past a base
move, who refuted, the review's id (the results file's `<run>`), and the round's fingerprint where Phase 2 wrote one. Copy it into your reply verbatim, at the start of a line and never in a code
fence: an autopilot pass harvests it into the ticket's findings file, and records a round whose
verdict it saw with no line as missing. Never write the line by hand. A verdict the pass carries to a
rebased head without a round is recorded by the pass itself, `carried` true.
