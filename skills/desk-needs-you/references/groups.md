# Answering a numbered group

The check-in page's `Only you can do` list numbers groups of asks that one action closes. The user may
answer one by its number ("3: done") instead of item by item.

```bash
node ~/.claude/desk/bin/ask-groups.mjs list
node ~/.claude/desk/bin/ask-groups.mjs answer <number> <action> "<text>"
```

Run `list` first where the user has not seen the list today. It is in order of value; a group keeps its
number from day to day, so the numbers need not run in order.

`answer` records the answer on every member, as `record` does each. Show every line it prints. Handle a
`MESSAGE` line as `record`'s. On exit 11, each member not recorded says why. One that takes other actions,
or that needs-you lists as one item with other tickets: ask about it on its own, through `record`. One that
asks something else since the list was built: run `list` again and ask that.
