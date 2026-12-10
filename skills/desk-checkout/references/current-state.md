# Each ticket and deploy as it stands now

Read when writing an item's "Where it stands now" (SKILL.md step 3). The collectors ran earlier,
and what the user last did is how they left the work, not how it stands.

## Each ticket, with every PR naming its key

**Read each ticket again as you write its bullet, with every PR naming its key.** What the user
commented or did on a ticket is how they left it, not how it stands now: a teammate may have fixed
it since. For every ticket the post mentions, read its current status in its tracker (§4 Tracker
`jira`: `desk-jira get <KEY>` for that ticket's repo, run as
`DESK_REPO_DIR=<its main checkout> desk-jira get <KEY>` (the checkout is that repo's §2 Primary repo
root, `repo-root`), since desk-jira takes its site and project from the repo it runs in and ignores
`DESK_SLUG`; `none`: `gh issue view <n> --repo <owner/name> --json state,closedAt`) and every PR naming it,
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
