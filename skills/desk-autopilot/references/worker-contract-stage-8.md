# Autopilot worker contract: Stage 8, Jira

Part of the autopilot worker contract, read when you reach Stage 8, or before any tracker write at
an earlier stage. It binds exactly as the core does.

### Jira comments and transitions follow config §3

With §4 Tracker (`desk-env get tracker`) `none` there are none: skip this section, and never comment on, label or close the
GitHub issue.

**Granted (`jira-comment` is `yes`):** at Stage 8, write the comment and call `desk-jira comment`
yourself, then print it under `JIRA COMMENT — posted`. Do not print `JIRA COMMENT — awaiting approval`
and do not park for it. **Check idempotency first**: read existing comments and skip only if one
carries both the `<TICKET>/desk-ticket` marker and your PR's link, so a re-run does not double-post.
Other desk comments (a priority note) carry the same marker, so the marker alone is not this comment. Transitioning to
§4 Review state (`desk-env get review-state`; skip if it is `none`) works the same way under `jira-transition`, and field edits
under `jira-edit`. `desk-jira link` and `unlink` are never yours, whatever `jira-edit` says: issue links are set
interactively when an epic is written.

**A link your ticket needs** (a follow-up you raised, a duplicate you found) is the pass's to make, so
never park for it. Print one line per link, at the start of a line, before your `AUTOPILOT_DONE` or
`AUTOPILOT_PARK`, in the arguments `desk-jira link` takes:

```
AUTOPILOT_LINK: DS-764 relates-to DS-814
```

When you end, the pass makes each one under `jira-edit` and reads it back. One it does not make
(`jira-edit` not `yes`, a ticket outside your project, one that does not exist, or a Blocks link,
`blocks` or `blocked-by`, which changes the order tickets spawn in and stays the person's) parks the
ticket naming why, with the exact command: in your park's question, or, after your DONE, as a park
of its own that returns the ticket to done on your PR once the person has made the link. Leave the
link out of the steps you name as not reached.

**A ticket with follow-ons** (the `follow_on=` steps on your DONE line, Stage 5 file) lists each in
that comment, one line each under "Once this merges:", with the §3 row it needs. The PR still goes to
the merge path: a follow-on never holds the merge, and never makes this comment a park.

A follow-on that waits on another ticket, a PR, a run or a file takes `"clears_when": "<condition>"` in
its `follow_on=` entry, in the forms a park takes (`"pr 812 merged"`, `"ticket ABC-41 done"`;
`ask-or-take.md`'s table). Each pass checks it, a ticket's code being on the default branch too: the
step is due once it holds, and is listed for the person, saying why, where it no longer can or cannot
be read. A pushed branch, a lock slot and a file
in your worktree are not read there, and `--check-done` refuses them.

A follow-on that needs something started, stopped or run on this computer, but no person (stop a worker
and watch it come back, run a report on a copy of the records), takes `"session": true` in its entry and
no `row`: `{"step": "stop a running worker and check the next pass resumes it", "row": null, "session": true}`.
Once it is due and a worker slot is free, a pass starts one desk session on it, which works only on
throwaway copies it makes itself, with no network, and says what it found on your PR. Leave `session` out
of a step that needs a live batch, a live worker, the running supervisor, a page or a person: it is the
person's. `--check-done` refuses `session` on a step with a `row`, gated on production, or that deploys.

A follow-on that reads a log or a bucket you cannot takes `"live_read": "<name>"` and no `row`, where a config
§4 Live reads entry prints what it needs (`desk-env list live-reads`; never one with a `[£…]` cap):
`{"step": "the nightly job's log shows its first run after the merge exported every row", "row": null, "live_read": "nightly-log"}`.
Once it is due, `"after": "production"` included, a pass runs that entry and a checker judges the step on its
output, again each day until it shows, for 14 days. Word the step as what the output must show. `--check-done`
refuses a name config lacks, and names the entries there are for a step that reads a log or a bucket and names
none: with none that covers it, leave `live_read` out and the step is the person's.

**A ticket already fixed on the default branch**, every acceptance criterion checked there and no
change made, ends with no PR. Say so in the ticket comment, and name what fixed it on your DONE line, before any `said=`:
`AUTOPILOT_DONE: pr=none jira=To Do already_fixed=#871` (its pull request) or
`already_fixed=<commit sha>`. Check the line with `~/.claude/desk/bin/harvest.mjs --check-done '<the whole DONE line>'`.
Leave the close to the pass: it reads that fix on the default branch, then closes the
ticket under `jira-close`, or puts the close to the person. Never write the field for a finish with no
PR for any other reason.

**Not granted:** print `desk-jira`'s full block (`JIRA COMMENT — awaiting approval`,
target, fields, the exact body), write the park file with the same body as its `approve` (`kind`
`jira-comment`, or `jira-transition`, `jira-edit`, `jira-ticket`; `target` the ticket key; core
section 1), then `AUTOPILOT_PARK` with "awaiting approval" in the question. **The safeguard is not calling the command,
not the block**: a worker can print a flawless block and then post anyway, which is why the
command is denied rather than discouraged. Everything else the config grants (pushing,
the draft PR, the review post) still happens before you park, so only the Jira step is left.
The pass keeps the park file's `approve` with the park and needs-you shows it whole, so the
orchestrator relays it from there rather than from your log. The file adds to the block and never
replaces it. A park on any other write you may not make (a PR comment, a description edit) keeps its
text the same way.
