# desk-update: what this repo has fallen behind on

Read in §2, inside a configured repo (`desk-env where` printed `EXISTS=yes`). `/desk-setup` writes a
repo's config and commits desk's templates into it once. Nothing after that brings either up to date,
so a row or a template fix shipped later never reaches the repo: this file is how it does.

## Rows the config lacks

`desk-env drift` names each row the installed template has and this repo's config lacks as
`MISSING  §<section> <row>: …`. A missing §3 row reads as `no`, so every worker is refused what it
grants, and each ticket that needs it parks naming it (needs-you lists those parks as one
`unset:<key>` item for the repo).

- **Each `MISSING  §3 <key>` line is asked once, in this run**, after the §3 multi-select: one
  question per row, four per `AskUserQuestion` call, worded as `/desk-setup` words it
  (`desk-setup/references/permission-rows.md`, the row's own line): its Recommended value first,
  labelled `(Recommended)`, with the row's Unlocks and Exposes, and its _Reach_ where it has one. The
  other options are the row's Other options. Recommended is the first option, never the answer.
- **Write each answer as it comes**, then show the line it added and the read-back:

  ```bash
  desk-env add-row 3 <key> <answer> --note "set <YYYY-MM-DD> by you in /desk-update"
  ```

  It copies the template's row into the config's own table, beside the row above it in the
  template, with the answer as its setting (where the config has no row of that table, the
  template's whole subsection comes with it, its other rows left out); it prints `ADDED §3 <key>: <the line>` and
  `perm <key> = <answer>`. It refuses a row the config already has (that is `/desk-setup`'s to
  change) and a §3 answer that is not `yes`, `ask` or `no` where the row takes one.
- **A row the user skips is left out**, not written as `no`: it stays `MISSING`, so the next run asks
  it again. Say which rows were skipped.
- **A `yes` on a row whose Rules column is not `—`** also needs its harness rules: say so, and offer
  `/desk-setup permissions` for that row (setup's §4 `add`). Round 9b's worker rows have none: the
  worker's settings read the row when each worker spawns, so the answer takes effect on the next spawn.
- **No `MISSING  §3` line, no permission question.** A config with every template row asks none.
- `MISSING` rows in §2, §3b, §4 and §5 are detected facts, not grants: report them on one ROW line and
  offer `/desk-setup` (a re-run asks exactly those). `INVALID`, `CONFLICT`, `STALLS`, `GRANT`, `UNLISTED`, `UNBOUND`, `FULLLINT`, `NODEV`, `JOBKEY`, `NOTREQUIRED`, `WAIVER` and `DONTASK` lines are
  `/desk-setup`'s too: report them, change nothing. Report a `CICHECK` line with its command as the
  §4 Lint value, and offer `/desk-setup` to write it.

If any parked ticket names a row answered here, say that `/desk-needs-you` (its `unset:<key>` item,
`done`) requeues them.

Every install (`install.sh`, by hand or the pass's auto-release) settles each configured repo's
`MISSING` rows itself where it has a considered value (`drift-asks.mjs`): a §3 permission as `no`,
which the missing row already reads as; a row whose template default, of one value or several, already
applies (never one that falls back to the machine profile while absent, which stays absent); §4 Related
lint, Timezone tests and Format as `none`, its note saying how to turn each on; §3b Unblock pass
as `report`, since missing it still sends the message that nothing is running, which its default `off`
stops (an `off` an earlier install wrote with its own note is changed to `report` too, and one you set
is left alone). A row that missing does something its default, or a §3 `no`, does not stays absent, and
nothing says it was set: §0 Default branch, §3 `merge-feedback-first`, `ci-protection`,
`batch-base-push`, `accept-review-gaps` and `machine-reboot`, §3b Batches run by and Subscription, and
§4 Suite weight (`desk-env drift` still names each `MISSING`). It also settles §4 Test
sign-in as a user the repo's seed files create, where it runs one app; §4 Stale-check paths as
`none`, what desk did before the row existed, its note naming any lockfile or generated schema the
repo has where the branch need not be up to date, so listing them stays the person's. Each is written noted
`set by desk: <why>` and logged as a taken decision, so the check-in digest lists it with how to
change it. Only the rest go to the person, as one `config drift: …` ask for every repo, each row with
the repos that lack it, pointing at `/desk-setup`, which puts each as a choice. It is on the list of the
first repo it named. A pass takes a repo off it once that config has the row, and drops it once none is
left; a repo that cannot be read keeps its rows on it. An answer to it, or `done`, settles its rows in
every repo it names: a later install asks about one still missing only once the template's text for that
row changes, and says what changed. A `standing-` row an earlier release set to `no` that way over older
rows at `yes` is narrower than what the person allowed, so a pass puts every such row to them as one ask,
restore or keep (`narrowed-rows.mjs`); no row changes until they answer. Before a ticket
that renders spawns, the pass checks §4 Test sign-in the same way: with a seeded user it sets the
row and spawns; with none, the ticket parks at once (`NEEDS ROW — …`) rather than at its screenshots.

## Merge holds an agent can clear

A §4 Merge holds item whose step is a check an agent can run, written with no hold check, puts every PR
it holds to the user. Sort the row's items with the classifier needs-you reads:

```bash
node ~/.claude/desk/bin/gate.mjs hold-kind     # <kind>\t<item>, for each §4 Merge holds item
```

- **Each `refused` line is rewritten.** It carries command text (`; desk runs: <command>`), which desk
  no longer runs, or names an id that is no hold check desk ships; until it changes, its path is held
  for the user. Where a hold check desk ships performs the same check (`desk/bin/host-actions.mjs`, a
  handler marked `hold`), show the item as it would become, `` `<glob>: <why>; desk checks: <handler
  id>` ``, and offer `/desk-setup` to write it. Where none does, show it with the `; desk runs: …`
  part taken off, so it reads as the person's hold it now is, and say a hold check for it is a desk
  ticket to file.
- **Each `agent` line gets a hold check proposed** where desk ships one that performs its check: show
  the item as it would become, `` `<glob>: <why>; desk checks: <handler id>` ``, and offer
  `/desk-setup` to write it, with §3 `merge-hold-routine` `yes` where it is not. Where none does, say
  so, and offer to drop the hold or keep it as the user's.
- **`person` and `check` lines are left as they are**, except a `person` line whose step is plainly a
  read or check an agent can run, in none of the ask classes, that printed `person` on an incidental
  word ("the pages it would publish"): treat it as an `agent` line. A hold the user wants kept as
  theirs whatever its wording takes `person only` in its reason, which makes `hold-kind` print `person`.
- No `agent` line: say `merge holds: nothing to add`.

## Templates the repo committed

`repo-templates.mjs status` compares each file `/desk-setup` committed from `desk/templates/`
(`.githooks/pre-push`, `scripts/desk/pre-push.sh`, `scripts/desk/review-gate.mjs`,
`.github/workflows/desk-gate.yml`) as it stands on `origin/<default>` with the installed template.
Its base is the template version, in the desk-skills checkout's history, nearest the copy:

| Line | Means | Offer |
|---|---|---|
| `CURRENT` | the copy is the template | nothing |
| `BEHIND` | the template changed since the version the copy was made from | a PR (below) |
| `EDITED` | only this repo changed its copy (setup's own edit, such as the gate's `PROTECTED`, included), or the template changed only lines the repo changed too, so applying would change nothing | nothing: report it |
| `UNKNOWN` | it differs, and there is no desk-skills history to tell which | nothing: report it, and the diff on request |

For each `BEHIND` file, show what the template changed since the copy's base before offering it:

```bash
node ~/.claude/desk/bin/repo-templates.mjs diff <path>
```

Summarise it in a line on the TEMPLATE row. **Never copy a template over the repo's file**: a repo can
have changed its copy on purpose (an extra check, its own message), and a whole-file copy loses that.

On a yes, one PR for every chosen file, under §3 `git-push` and `pr-open`, on a branch named per §5
Branch names (`chore/desk-templates-<YYYY-MM-DD>` where it takes a `chore/` prefix), cut from
`origin/<default>` in a worktree of its own, never in the checked-out branch:

```bash
R="$(desk-env get repo-root)"; W="$(desk-env get worktrees-dir)/desk-templates-$(date +%F)"
git -C "$R" fetch -q origin
git -C "$R" worktree add -q -b chore/desk-templates-$(date +%F) "$W" "origin/$(desk-env get default-branch)"   # exists: say so, stop
node ~/.claude/desk/bin/repo-templates.mjs apply --root "$W" <path>...
git -C "$W" add <path>... && git -C "$W" commit -m "<§5 PR title>: bring <paths> up to desk's template"
```

`apply` writes each file three-way: the template's changes since the copy's base go in, and the
repo's own edits stay. It prints `APPLIED <path>`, or `KEPT <path>` followed by each hunk where the
template and this repo changed the same lines; there the repo's lines were kept. **Every `KEPT` hunk
goes in the PR body, verbatim in a fenced block**, under a line saying the template's version of it
was not applied, so a person decides it. The body also says, per file, what the template changed
(the `diff` summary) and that this repo's own edits were kept. Push the branch, open the PR
(`desk-pr`), and report its URL. Open it with `--label <label>`, the label
`desk-env ticketless-label desk-templates-$(date +%F)` prints (§4 Ticketless PR label): it prints
nothing where the row is `none`, and exits 3 saying why where §3 `pr-edit` is not `yes`, so open it
without one and say so. Keep the branch name as above, as needs-you knows the PR by it: while it is
open it is in the one item for desk's own housekeeping PRs, where approving merges it once green, and
the repo's `templates` item is not listed. These paths usually sit under a merge hold, and then the
item says a person merges it. On no, nothing is written.

A `BEHIND` file is also what the supervisor records each hour (`repo-templates.mjs check`), which
needs-you shows as one `templates` item for the repo until a PR for it is open.
