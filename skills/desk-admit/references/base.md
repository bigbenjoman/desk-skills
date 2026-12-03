# desk-admit: one ticket onto a feature branch (`--base`)

Read from step 1 of `../SKILL.md` when the user asks for one ticket's PR to target a feature branch
("target feat/X", "put it on the epic branch"), not the default branch.

```bash
node ~/.claude/desk/bin/intake.mjs admit <TICKET> --by <who> --base <branch>
```

- One ticket only, and never its epic or siblings. `--base` takes no `--into` or `--session`.
- The branch must be on origin. The ticket joins the batch running on `<branch>`, or one started there
  for it alone (`started batch <name> on <branch> for <TICKET> alone`), handed to the supervisor once
  the ticket is in. Starting one needs config §3 `autopilot-workers` `yes`, as any standing start does.
  A batch started for a ticket that is then refused is removed again, and the branch is left as it was.
- A batch another run is still starting on `<branch>` is not joined (`is being started by another run
  (pid N)`): admit again once that run ends. One a cut-off run left there unsupervised is never
  discarded: the next intake hands it to the supervisor if it holds a ticket and removes it if it
  holds none, a `transfer --base` takes it over, and `<branch>` is left as it was every time.
- Its PR targets `<branch>`. A blocker whose code is already on `<branch>` does not hold it
  (`not held behind <B>, whose code is already on <branch>`).
- A ticket already in a batch is refused, naming the move: `queue.mjs transfer <TICKET> --base
  <branch>`, or `onto` on its unpromoted item in `/desk-needs-you`.
