# Admitting on hold (`--until-release`)

Use it when the user wants tickets in the queue now and started later: "queue these but don't start
them", "admit the graph on hold".

```bash
node ~/.claude/desk/bin/intake.mjs admit <TICKET>... --by <who> --until-release
```

Every check is the same (ownership, design, lint, size, lane, blockers), and each ticket is admitted
held behind its blockers **and** until its own release. No pass, merge, finished blocker or restart ends
that second hold. Only this does, one ticket at a time, and only when the user says to start it:

```bash
node ~/.claude/desk/bin/queue.mjs release <TICKET>
```

A released ticket whose blockers have all merged can start on the next pass. One with a blocker still
to merge goes back behind it and starts once that merges.

- **`admit next: <B>...`**: run it for those with `--until-release` too. The user approved queueing
  them, not starting them.
- **An epic is refused**: admitting one starts its feature batch and drafts its plan. Admit its
  children with `--until-release`.
- **`is already in batch <B> (<state>), and is not held until a release`**: the ticket was there
  before, its record is unchanged, and it may start. Tell the user, and hold it with the command the
  line names only if they want it held.
- **The person's own step** (a §4 Person-step label) is parked as that step, with no second hold: no
  worker takes it.

`desk-q` and `/desk-needs-you` list a held ticket apart, as held until released, never as the user's
to answer.
