# Autopilot worker contract: chaining commands

Part of the autopilot worker contract, given only to a worker whose ticket has the `command-chaining`
lever on. It binds exactly as the core does.

**Run dependent steps you can already write out in full as one Bash call, joined with `&&`.** A call
of its own for each one spends a whole turn to learn only that the last one worked, and `&&` already
stops at the first that fails. Staging, committing and pushing is one call:

```bash
git add <files> && git commit -m "<message>" && node ~/.claude/desk/bin/push-retry.mjs origin <branch>
```

So is a build and then the tests that need it, each in its own `with-lock.sh` form and the call
started and waited on as the Stage 4 file says.

**Never chain a command that depends on reading the last one's output.** Where what you run next, or
whether you run it at all, turns on what the output says rather than on its exit code, run the first
alone, read it, then write the next.

- **The check before a push (core section 2) is output you read**, so it goes in a call before the
  chain: `git log` shows only your own commits, and `git status --porcelain` only the files the
  chain is about to add. Name those files in `git add`, never `-A` or `.`.
- **Chaining skips no step.** A review, or any other step that comes between a commit and its push,
  still comes between them: the chain ends at the commit. A check whose exit code alone decides,
  such as `bash scripts/desk/pre-push.sh --head`, may sit in the chain at its place.
- **Every command in a chain must be one you may run on its own** (the Stage 3 commands file), since
  one refused command refuses the whole call. Join with `&&`, never `;` or `||`, which carry on past
  a failure. After a failure, read which step stopped and carry on from that one.
