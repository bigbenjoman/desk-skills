---
name: desk-unblock-map
description: >-
  Says why nothing is running in a repo: prints what holds its blocked tickets and the steps that
  clear them, in order, and opens the repo's unblock map in the browser. Use when the user types
  "/desk-unblock-map", or asks "why is nothing running", "what is blocking the queue", "what should I
  clear first". It only reads. Not for answering what waits on the user (that is desk-needs-you).
argument-hint: "[<repo>]"
---

# desk-unblock-map

One script builds the map where there is none, opens it and prints the path. **Read nothing else**: no
queue, worker log or wait graph.

```bash
node ~/.claude/desk/bin/unblock-open.mjs [<repo>]
```

`<repo>` is the repo the user named, as desk-q shows it. Leave it off for the repo this session is in.

Show its output as printed, every line and in its order:

- What it did first: `No unblock map yet, building it first…` or `Updating the unblock map…` where it
  built one, then whether the page opened. A build can take up to a minute.
- The headline: how many tickets are blocked, how many roots hold them, and the first to clear.
- The path, a numbered line per step: what to do, who does it (`desk`, `desk, after your yes`, or a
  person: the user by name, or `you`), what it frees, and the steps that come before it.
- `Not explained: …`: tickets no root holds, which is usually a desk bug.

If the output says the update failed, the path is from the last good map: say so. If it exits non-zero,
show its error and stop. Exit 2 is a repo that is not set up here, or a name that fits none or several.

Act on no step. Where any is the user's own or waits for their yes, offer `/desk-needs-you <repo>`.
