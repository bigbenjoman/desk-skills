# Building check-out items

How step 3 turns the joined sources into items, ranks them and sizes each one. The aim: every
important thing done in the window gets equal treatment, whichever ticket it sat under or whether it
had one at all.

## One item per outcome, not per ticket

Join the sources by ticket key and PR number first, as step 3 says: a session, a PR, a Jira move and
a Slack thread about the same work are one piece of evidence. Then build items by **outcome**: what
changed for someone, or what is now true that wasn't.

- **Split an umbrella.** When one ticket, or one repo with no tracker, gathers more than three PRs or
  issues and they do different things, give each outcome its own item. Group them by the PR or
  issue scope (`fix(queue)`, `feat(cloud)`), their labels, the theme of their titles and what the
  sessions behind them say they were for. Five PRs on three themes under one ticket are three
  items, not one.
- **Each item names its ticket where there is one**: `SV-3625 (#1596, #1577)`. Several items can name
  the same ticket. With no tracker, PR numbers alone.
- **Don't split for the sake of it.** PRs that all serve one outcome (a fix and its follow-up, a
  change split for review) stay one item. A ticket with one or two PRs is one item.
- **A status move the Jira collector marks `(you)` is the person's own**: their account made it, by
  hand or through a script or batch on their token. Report it as their move, even where a comment
  or session says someone else would make it, and never put it under **Check before posting**. Only
  a `then status: …, by <name>` line is someone else's.

## Work with no ticket

Work no ticket names is an item in its own right when a source shows it changed something. Never
drop it, or fold it into housekeeping, for lacking a key:

- a setting or config row changed (read from its source first, as step 3 says);
- an environment, account or integration set up;
- a root cause found, even with no code change yet `(investigated, no code change)`;
- a batch of issues filed on one theme: "Filed 14 issues on cloud starts";
- a milestone reached in a plan.

A session alone, with nothing in any other source and no finding, is still not an item (step 3).

**A session that produced something is substantive work, merged PR or not.** Where the Claude
collector's block for a session has an `outputs:` line (an artifact link it published, tickets it
created, PRs it opened), report it as an item with what it produced: "Published the findings as an
artifact and filed 6 follow-up tickets (ABC-41 to ABC-46)". Never fold it into ticket housekeeping
or Claude Code housekeeping for having no merged PR: the tickets it created are its output, not a
roll-up line.

## Rank by the change, not the ticket

Every item that changed something goes in, biggest first. Rank by the impact the sources show, not
by which ticket it belongs to or how many PRs it took:

1. Security, production or launch-blocking.
2. Unblocked others or a pipeline.
3. Shipped or merged.
4. User- or team-facing.
5. Fixed a recurring failure.
6. A milestone in a plan.

An item ranks by the highest signal it has, so anything security, production or launch-blocking
comes before whatever else is merged that day, after only the day's biggest session work (below); items with the same highest signal rank by how many signals
they have, then by the size of their work (below), then keep the order the sources gave them. Read
each signal from its source, never from a session's narration:

- **Shipped or merged** is a PR whose state is `MERGED` (its re-read in step 3, or the collector's
  `merged`), or a ticket whose status its workflow treats as done (`Done`, `Closed`, `Released`:
  the names vary by project, so read the status). A PR `CLOSED` without merging (the collector's
  `closed unmerged`) is not shipped: it is reported only as a dead end or with what replaced it. An
  `OPEN` PR, draft or not, is `(in review)` or `WIP`, not shipped.
- **Still running**: work from a session the Claude collector marks `still running (last activity
  HH:MM)` (§3b `checkout-still-running` minutes: its transcript was written to that recently) is
  `WIP` or in progress, never done or finished, unless GitHub or Jira show it so. Its latest
  replies, printed in full, are its state now.
- **Security, production or launch-blocking** needs a source that says so: a priority or label
  (`security`, `P0`, `P1`, `blocker`), a production deploy or incident, or a launch ticket it blocks.
- **Unblocked others** needs a named person, team or pipeline that was waiting on it.

**The day's biggest session work leads.** An item's size is read from the Claude collector's lines
for the sessions behind it: `work:` (its own tool calls, and the subagents and workflow agents it
ran) and `outputs:` (artifact links, tickets created, PRs opened). The item with the most work, then
the most outputs, comes first among the substantive work, ahead of the signal order above, unless a
larger merged change outranks it: a merged item whose own work is bigger (its sessions' `work:`, or
more PRs where no session shows). Every other item follows it in the signal order above, a security,
production or launch-blocking one included. A session's work size is the sum of its `work:` line: tool calls, plus subagents, plus workflow
agents. The collector orders sessions by size only within a scope (this repo, then side repos, then
others), so compare those sums across every scope, never the order the sessions are printed in.

The line is between items, which changed something, and everything else: ticket housekeeping rolls
up into one line below it, and a batch's own sessions are never items (step 3). Every item above the
line gets the same treatment, whatever its source or ticket: its own lines, its problem, change and
state.

**Length follows the day.** A busy day has as many items as changed something; a quiet day is five
lines, and that's fine. Never pad a quiet day, and never cut a busy one to "the few things that
mattered".

## Detail where it helps

Each item carries:

- **the problem**, in user or team terms;
- **the change**, and **its state** (`(merged)`, `(in review)`, `WIP`, `waiting on @Name`);
- **a count, or the PR and issue numbers that matter**: "8 PRs merged (#1596, #1577, …)", "filed 14
  issues on cloud starts".

Never list every PR in a large group: give the count and the two or three numbers a reader would
open. Counts follow step 4: over the post's window, the user's own unless worded otherwise.

## The largest work gets a section

An item whose work reaches the **section share** of the window gets a short section instead of one
bullet. The Claude collector's `section share:` line, under its session blocks, gives the share (config
§3b Check-out section share, read with `desk-env get checkout-section-share`; unset is its default,
30%), this check-out's work in the window and the size an item needs. An item's size is the sum of the
`work:` lines of every session behind it: the sessions joined to it by ticket key, PR number or an
artifact they published (step 3). When that sum is at least the size the line gives, the item is
written as:

- a **lead line**: the problem, the change and its state, as any item's bullet;
- **Decisions**: what was decided, and why, in a sub-bullet each;
- **Measured**: what was measured, each figure with its sample size ("p90 of 20 CI runs", "3 of 40
  tickets"); a figure with no sample size in its source is left out, never given one;
- **Next**: what happens next, and who, with the person named.

A sub-bullet with nothing behind it in the sources is left out, never padded. Every other item, and
every item when the line says every item keeps one bullet (no item reaches the share, the share is
`0`, or the row could not be read, which goes under **Check before posting** with the line's reason),
keeps the one-bullet form. A section follows the same rules as any other item, the sensitivity rules
below included: a sensitive detail is cut from its sub-bullet (a spend figure is never a **Measured**
line), and work that is itself sensitive gets no section, as it gets no item.

## A sensitive detail drops the detail, not the item

Step 3 leaves out **work that is itself sensitive**: HR, pay, probation, investor terms, individual
performance, personal matters. That item is dropped and listed under **Left out**, one line each.

Anything else sensitive is a **detail** of work that can be told without it: a figure not for a
team channel (spend, cost, usage, salary), a credential, a customer's or anyone's personal data.
Report the item with the detail cut: the problem, what was found or changed, and its state, without
the figure, the key or the name. Never drop the item because a transcript, ticket or thread behind
it holds such a detail. **Left out** then names only the detail ("spend figures"), never the item,
which is in the post.

A day-long investigation whose transcript is full of spend figures is still an item:

```text
Model routing: worked out which tasks a cheaper model handles as well as the default, and filed the follow-ups to route them (investigated, no code change).
```

with `- **Left out**: spend figures.` under the post, not "the model-routing investigation".

## The biggest sessions are in, or said

Before handing over, take every session the Claude collector printed with a `work:` line for this
check-out or a side project, rank them together by work size (above), and look at the top third,
rounded up. Sessions marked **Other desk repo** or **NOT work for this check-out** are already listed
under the draft (step 3), so they are not counted here. Each one that no item in
the post draws on goes under **Check before posting**, naming the session (its project and first
prompt, or its 8-character id) and why it was left out: a batch's own session, housekeeping,
sensitive work (say only that), no change in any source, or another reason in a few words. The user
then pulls it in or lets it go.

## A fixture day

One umbrella ticket, SV-3625, with five PRs and one config change with no ticket:

| Source | What it shows |
|---|---|
| #1596 `fix(queue): drain stalled batches` | merged |
| #1577 `fix(queue): retry a lost claim` | merged |
| #1601 `feat(cloud): start workers in the cloud` | merged |
| #1603 `feat(cloud): cloud worker logs` | open, in review |
| #1610 `fix(review): retry a timed-out review` | merged |
| config, `test-cap` row | changed today from 2 to 4, read from `desk-env get test-cap` and its git log |

Four items, biggest first by their signals:

```text
Queue throughput: stalled batches never drained, so tickets sat queued for hours. SV-3625: 2 PRs merged (#1596, #1577), batches now drain and a lost claim retries.
Cloud workers: workers can now start in the cloud instead of on one laptop. SV-3625: #1601 (merged), logs in #1603 (in review).
Review reliability: a timed-out review failed the whole PR. SV-3625: #1610 (merged), it now retries once.
Test runs took too long on one job at a time. Raised the config's test-cap row from 2 to 4, in effect since today.
```

Not one SV-3625 bullet with five PR numbers, and the config change is its own line rather than
dropped for having no ticket.
