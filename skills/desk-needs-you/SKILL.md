---
name: desk-needs-you
description: >-
  Asks the user about every item desk-q shows as "◆ needs you", across every repo on this computer
  (or one repo when named), a few at a time with a recommendation each, and records every answer
  through the existing commands. Use when the user types "/desk-needs-you", or says "what needs me",
  "clear what needs me", "answer the parked tickets", "desk-q says something needs me". Not for
  working a ticket (that is desk-ticket) or running a batch (that is desk-autopilot).
argument-hint: "[<repo>]"
---

# desk-needs-you

One script gives every item and records every answer. **Read nothing else**: no queue, worker log,
briefing or digest page, and not `desk-autopilot`.

## 1. Collect

```bash
node ~/.claude/desk/bin/needs-you.mjs list
node ~/.claude/desk/bin/needs-you.mjs list <repo>
```

Use the second for a named repo. With mirror reads on, PR and run facts come from the GitHub mirror
and the last line, `GitHub facts …`, says what time each is as of: show it. When the person asks for
live facts, add `--live` to `list`, which reads them from GitHub instead. `list` first settles what finished outside desk (a
merged PR, a pushed worktree), a line each: show them. Show `Nothing needs you…`, `Lifts by
itself: …` notes and the items under `For your information:` as printed, unasked; if
nothing else follows, stop.

Otherwise it prints:

- `@ <repo>: …` lines, one per repo with items, saying who runs that repo's batch, if anyone.
- One line per item, already in the order to ask (`PRODUCTION BROKEN` first, then most held
  behind it, then oldest):

```
<repo> <TICKET> <kind> <waited> | <what is needed> | 1. <action> (recommended: <why>) | 2. <action> | …
```

`<repo>` is `<repo>:<batch>` for an item in a named batch (an epic's feature batch): pass it to
`record` as printed.

Indented lines under an item (`  <TICKET>: <need>`) share its root: ask once, naming each
step; `record` each. `(it does not say …)` names what an ask lacks: supply it.

`<kind>` is `parked` (lane A, B or E), `session` (lane C or D), `plan-first` (a batch's lane C
work no session claimed, past §3b "Plan-first wait before needs-you (hours)", as one item), `spine` (feature specs), `plan` (an
epic admitted with `/desk-admit` or by intake: its drafted plan, in the file the need names, waits
for start, discard or an edit, and its children wait behind it. At its next tick the supervisor
starts the feature batch on start, applies an edit and starts it, or on discard removes the batch
and frees the children. An edit it cannot apply cleanly
comes back as a new `plan` item naming why), `triage`
(open triage questions), `held` (a hold only you can let start, or `admit` a blocker in no batch, or `promote` its other branch, or move it `onto` that branch), `stopped` (a worker gave up), `pr`
(an unmerged PR only the user's step on GitHub moves; one closed unmerged recommends `drop`),
`worktree` (no worker spawns into its worktree until it is clean), `base-push` (approve the sync) or `follow` (try it first: `references/follow.md`); `config`, `templates`: run `/desk-update`. A `pr` item stuck on a step
outside GitHub has none: its need names the step, and it leaves once its check is green. A need starting `queued for` is a browser read: do it here.

## 2. Ask, four at a time

Call `AskUserQuestion` with **at most four questions**, taking items in list order. For each one:

- **header**: the ticket key.
- **question**: `<repo> <TICKET>: <what is needed>`, in one line, as worded: add no lane letter,
  config key, stage or AC number.
- **options**: the recommendation first, labelled `(Recommended)` with its reason as the
  description, then the rest, `not-now` last, unrecommended. None: label none; say what settles it. At most four; "Other" is always added.
- For `resume`, `answer` and `reject`, the answer text is recorded. Where the question
  offers choices ("A or B?"), make each one an option (`Resume: A (Recommended)`). Otherwise
  the user types it in "Other". A `parked` item has no `answer`: a typed answer to it is a
  resume, so it never stays parked once answered. A `session` item has none either: offer
  only the actions its line lists. A `pr` item whose review left gaps offers `answer`: the user's call on each gap, which
  `record` posts on the PR and sends to a worker on it. An open PR's `resume` sends a worker an unposted instruction.
- `override <id>` takes the user's choice as its text.
- A `move` takes the batch's name (`standing` for the standing batch). Moving a ticket to another
  batch is a `move`, never a `resume`.

Record each round before asking the next.

## 3. Record each answer

```bash
node ~/.claude/desk/bin/needs-you.mjs record <repo> <TICKET> <action> "<text>"
node ~/.claude/desk/bin/needs-you.mjs record <repo> <TICKET> override <id> "<choice>"
```

Leave `"<text>"` off for every action but `answer`, `resume`, `reject`, `override`, `move`, `reply`, `accept` and
`promote`. Each prints what it records.

- **`MESSAGE <name>: <text>`** on the next line: a live session runs that batch, so the ticket was
  answered but not requeued. `SendMessage` that text to the session named `<name>`. If unreachable,
  run `ListAgents` once and send to that batch's row; else ask the user to relay it.
- **`drop`**: out of its batch, its clean worktree removed (`queue.mjs drop`).
- **`open`** (lane C or D) and **`admit`**: record nothing; show the line naming the
  `/desk-ticket` or `/desk-admit`.
- **`not-now`**: hidden a week (`"30d"`, `"2w"`: that long) or until its question,
  blocker or PR head changes or it gains an action. One holding a ticket stays listed: ask the
  user for an owner, `not-now "<owner>"` (`"30d <owner>"`).
- **`waiting`**: as `not-now`, until the PR gets an approval or its head moves.
- **A refusal** (exit 11): show the line; offer to answer differently or skip it.

Never run `queue.mjs`, `answer.mjs` or `digest.mjs` yourself, or edit a queue: `record` does.

## 4. Until nothing is left

Then run `list` again (same repo, if named) and ask only tickets not yet asked this run, until
none are left.

## 5. End

Print the `record` lines, in order. Then run:

```bash
node ~/.claude/desk/bin/needs-you.mjs left
node ~/.claude/desk/bin/needs-you.mjs left <repo>
```

Print its output last: the count still left, and how to resume each stopped repo.
