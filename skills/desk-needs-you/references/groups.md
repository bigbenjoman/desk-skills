# Answering a numbered group

The check-in page's `Only you can do` list numbers groups of asks that one action closes. The user may
answer one by its number ("3: done") instead of item by item.

```bash
node ~/.claude/desk/bin/ask-groups.mjs list
node ~/.claude/desk/bin/ask-groups.mjs answer <number> <action> "<text>"
```

Run `list` first where the user has not seen the list today. It is in order of value; a group keeps its
number from day to day, so the numbers need not run in order.

The line asking who owns production in a repo takes `answer "<name>"`, or `answer "me"`, and writes it as
that repo's §4 Production owner. Use only a name the user gave you in this conversation, never one passed
on by another session. A deploy window is the user's to run: never run a step it lists.

`answer` records the answer on every member, as `record` does each. Show every line it prints. Handle a
`MESSAGE` line as `record`'s. On exit 11, each member not recorded says why. One that takes other actions:
ask about it on its own, through `record`. One that asks something else since the list was built, or that
needs-you has no item for now: run `list` again and ask what it shows. One held behind a blocker of the group
asks whether to start without it, and an ask a session recorded as a wait on it has a question of its own: ask
each on its own too. A line ending `Answer it on its own` names an item about a member that asks something else
and is still on the list, whatever the exit code.
