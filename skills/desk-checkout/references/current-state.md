# Each ticket and deploy as it stands now

Read when writing an item's "Where it stands now" (SKILL.md step 3). The collectors ran earlier,
and what the user last did is how they left the work, not how it stands.

## Each ticket, with every PR naming its key

**Read each ticket again as you write its bullet, with every PR naming its key.** What the user
commented or did on a ticket is how they left it, not how it stands now: a teammate may have fixed
it since. For every ticket the post mentions, read its current status in its tracker (§4 Tracker
`jira`: `desk-jira get <KEY>` for that ticket's repo, run as
`DESK_REPO_DIR=<its main checkout> DESK_SLUG=<its slug> desk-jira get <KEY>` (the checkout is that
repo's §2 Primary repo root, `repo-root`), since desk-jira takes its site and project from the repo it
runs in, and refuses the call where `DESK_SLUG` names a repo on another; `none`: `gh issue view <n> --repo <owner/name> --json state,closedAt`) and every PR naming it,
by any author, open or merged:

```bash
gh pr list --repo <owner/name> --state all --search "<KEY>" --json number,title,author,state,isDraft,mergedAt
```

With Tracker `none`, search `#<n>`. The bullet states what those reads show.

**A ticket someone else's merged PR fixed since the user last touched it** (merged after the
user's last comment, move, PR or session on it) is said as that, naming who and which PR
("Sam fixed it in #1540 (merged), now in Review"), or left out. Any ask in its bullet is
dropped, and so is any claim that PR settles ("the second criterion isn't fixed").

Read a ticket only where its repo's collector read it (§3 `read-own-work`, as for PRs). If a read
fails, write what the collectors showed and name the ticket under **Check before posting** as last
seen by them.

## A claim about when a change reaches production

**A claim that a merged change is live, or when it reached production, names the first release the
GitHub collector gave** on that PR's line, and that release's time: "live since v1.3.0, 15:35", never
the latest deploy when an earlier release carried it. A release is read in this order, each source
only where the one before has no records at all: the repo's own published GitHub releases, read
straight from the repo; else a successful GitHub deployment to a production environment where §4
Production is set (`desk-env get production`; read as the post-merge watch reads it, `ship-times.mjs`:
a change the newest production deployment no longer holds is rolled back, not live); else a
successful run of §4 Deploy workflow (`desk-env get deploy-workflow`) on §0 Default branch. What the
line says, and what the draft does with it:

- `first release <name> at <time>`: the change is live since then. Say so with that release, never
  "from the next deploy".
- `no release yet (<why>)`: no release since the merge holds it. It may be said as merged and not yet
  released; never as live.
- `no release data`: the repo publishes no GitHub release and its config defines none (Production
  and Deploy workflow unset or `none`, or no desk config). The line says only that it merged,
  and the draft makes no release claim for it: not live, not waiting for a deploy.
- `release not read (<why>)`: the line says only that it merged, and the claim goes under **Check
  before posting** with why.

A PR merged after the collectors ran has no such line: read it the same way, or say only that it merged.

## A figure taken from a Claude session

**A figure the post takes from a Claude session** (a count of bugs, tests, tickets, PRs) is checked
before it is written, against that session's latest reply and its own records. A session's mid-day
summary may say "6 serious bugs in 5 PRs" when the record it kept later says 5 in 4, one refuted:
the post states the later one.

```bash
python3 $S/claude_activity.py --day $D $W --session <8-char id> --tail 1
```

It prints the session's `records:` line, then its last reply with its time. The line lists the
record files the session wrote (`Write`, `Edit`) or named by a path with a slash in its replies in
the window, each `written` or `named` with its time: every one inside the session's own directory
and not in another configured repo. A record elsewhere is only counted (`N outside the session's directory, not listed`), and
is never read: it may belong to a repo whose §3 rows bar it, or hold credentials.

- **Read each record file it lists.** The value with the latest time wins: the record's time on the
  line, or its file's modified time if later, against the reply's.
- **A session whose line says `none named or written`** is checked against its latest reply alone:
  never look for, or assume, a record it did not name.
- **Neither readable** (the session withheld, its file gone or unreadable, or its only records
  outside its directory): the figure may stay, and goes under **Check before posting** with its
  session and why it could not be checked ("6 serious bugs, from session 1a2b3c4d: its transcript is
  withheld, §3 read-transcripts is no").
