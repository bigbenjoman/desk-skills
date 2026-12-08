# desk-config

Settings for the `desk-*` skills **in one repository**, version 1.0. Every repo you use desk in has
its own copy, so Jira, email, people, commands, conventions and permissions can all differ between
repos. The skills themselves are the same everywhere.

**Install location: `~/.config/desk/repos/<slug>/config.md`**, where `<slug>` is the repo's GitHub
`owner__name` from `git remote get-url origin` (e.g. `bigbenjoman__voicepa`). The skills find it from
whatever directory they run in, so every worktree of a repo shares one config. It never lives inside
the repo, so nothing here reaches git. `DESK_CONFIG=/path/to/config.md` overrides the lookup.
`desk-env where` prints the slug, the config path and the credentials folder for the current
directory.

Credentials sit beside it and are only ever referenced by path:
`~/.config/desk/repos/<slug>/jira-email` and `atlassian-token` (both chmod 600), and anything §4 names.

**You do not fill this in by hand.** Run `/desk-setup` inside the repo: it detects what it can, has
you confirm it, and asks every permission. It can start from another repo's answers so a second repo
is quick. Re-run it to change or revoke anything; `/desk-setup permissions` jumps straight to the
permissions. Editing this file directly also works.

---

## Rules for the agent reading this file

1. **Read this repo's config at the start of any `desk-*` skill**, before acting. Resolve it with
   `desk-env where`; never assume another repo's values apply here.
2. **No config for this repo means stop.** Say which slug was looked up and offer `/desk-setup`.
3. **A `TODO` is not a gap to fill with a guess. Stop and ask**, and offer `/desk-setup`.
4. **§3 is an allowlist.** Only `yes` is standing permission. `ask` means ask before *each* use.
   `no` means do not. `never` and `stop` are not configurable. **A `TODO` is a `no`.**
5. **The Recommended column is not this user's answer.** It is the suggested starting point, offered
   as the first option in setup. Never act on it.
6. **`yes` removes the wait, never the record.** Print what was done as it happens: the exact Jira
   text marked `posted`, the PR link, the merge commit.
7. **A row a skill needs but this file lacks is a `no`** (or, outside §3, unset). Name the missing
   row and offer `/desk-setup`, which adds rows from the current template and asks only those.
   `/desk-update` asks each missing §3 row too, once, and writes the answer (`desk-env add-row`).
8. **`none` is an answer.** A §4 row set to `none` means this repo does not have that thing (no
   Jira, no staging, no designer). Skip the step that needs it and say so; do not improvise one.
9. **A specific instruction beats a standing grant** for that one thing.
10. **Never edit §3 or §3b outside `/desk-setup`** (or `/desk-update` adding a row this file lacks,
    with the answer the user gave it), and never widen a permission because a task would be easier
    with it.
11. **An autopilot worker never has more than its user.** A worker may do a thing only if the
    matching §3 row is `yes`; `ask` becomes a park, never a guess.

Skills cite rows as `§3 <key>`, e.g. `§3 pr-merge-green`, and other rows by section and name, e.g.
`§4 Ticket key pattern`. Keys and row names are stable; the wording beside them can change.

**How a value is written.** The value is what sits in backticks. A row that holds a list (checks,
env files, commands, projects) takes **one backtick span per item**, e.g.
`` `Lint, Type Check & Build` `Verify script sign-off` ``: items are never split on commas, so a
name may contain one. A `|` inside backticks is part of the value. A note for people goes in one
trailing parenthesis after the value, e.g. `` `ABC` (not `parent`) ``: the scripts ignore it,
backticks inside it included, and ignore any other words outside backticks too. `none` stands
alone: a row with `none` beside any other item is refused, since that other item is a note
written in backticks. A **command** item
may name the directory it runs in, relative to the repo root, as `` `apps/api: uv run pytest` ``; never write `cd dir && …`, which
breaks the test lock and the worker allow-list.

**"Green" means one thing everywhere** (merge driver, clearance, ticket, autopilot): on the exact
head commit being merged, every §4 Required check completed with success (a skipped one passes, as branch protection counts it);
no other check failed, errored, timed out or is still queued or running, unless §4 Advisory checks
names it; and at least one check completed with success. The merge is then pinned to that commit
(`--match-head-commit`), so a push after the check cannot be merged unchecked. Every merge path (the
merge driver, a session, clearance) also waits for each §4 Merge extra checks check, which must have
completed with success on that head (a skipped one does not pass there), and none arms GitHub's
auto-merge while that row names a check, since auto-merge waits only for required ones. The one exception
is the merge driver's written waiver for §4 Known flaky checks: a non-required check that row names,
still red after two reruns, on a PR that touches none of its paths, is set aside, logged and
ticketed. Nothing else waives a check, and nothing ever merges past a required one.

---

## 0. This repo

| Field | Value |
|---|---|
| GitHub repo | `TODO` (`owner/name`, from the origin remote) |
| Slug | `TODO` (`owner__name`; the folder this file lives in) |
| Default branch | `TODO` (e.g. `main`) |
| One-line description | `TODO` (what the product is; used to brief subagents) |
| Other names | `TODO` (other repo names this repo's code answers to, one span each, e.g. a repo since moved into this monorepo; or `none`. A ticket whose Jira Repository, or files-in-scope prefix, is one of them runs here) |

## 1. Who you are in this repo

Per repo, because the email, Jira account and even the GitHub handle can differ between clients.

| Field | Value |
|---|---|
| Name | `TODO` |
| Short form colleagues use | `TODO` |
| GitHub handle | `TODO` (ownership test for `--author`, reviews, cleanup) |
| Jira email | `TODO` (`none` if §4 Tracker is `none`) |
| Jira display name | `TODO` (exactly as Jira shows it; the autopilot ownership test) |
| Jira account id | `TODO` (from `desk-jira whoami`) |
| Git author name / email | `TODO` (`Name <email>`; must match what your commits in this repo already use; autopilot workers commit as it) |
| Pronouns (optional) | `TODO` (unset means they/them) |

## 2. Paths on your machine

| Field | Value | Notes |
|---|---|---|
| Primary repo root | `TODO` | the main checkout, e.g. `~/voicepa` |
| Worktrees directory | `TODO` | e.g. `~/voicepa-worktrees`; autopilot creates `<dir>/<TICKET>` |
| Handoff directory | `TODO` | files you open yourself (screenshots, exports); skills create `<dir>/<TICKET>/`. On WSL it must be Windows-visible; on macOS not `~/Downloads/`, which folder privacy refuses (`~/desk-handoff/`) |
| Backups directory | `~/desk-backups/<slug>/` | dumps before any write to shared data |
| Design canvases directory | `docs/design/` | relative to the repo root, and committed: where design canvases and artifacts are saved so autopilot workers and the design agents read the same files. Never only a shared artifact link, which only the account that made it can edit |
| Running on WSL? | `TODO` | `yes` / `no` |
| Signed-in browser profile | `~/.cache/ms-playwright-mcp/desk-profile` | optional: unset means that machine-level default. `github-signin.mjs` saves the GitHub login beside it (`<profile>.github-session.json`), which PR image upload and Claude's Playwright MCP load; set it only to give this repo's uploads another login (the MCP keeps the machine one); exclusive while an upload runs |
| Handoff at context % | `45` | when the session's context passes this share of its window, it finishes its step and writes `.handoffs/<yyyy-mm-dd>[-n].md` in the repo root, which the session after `/clear` or a compaction reads on its own; `0` disables. Read by install.sh's `desk-handoff.py` hook |
| Handoff at context % on a 1M window | `45` | the same, for a session with a 1,000,000-token window; `0` disables it on 1M windows only. Unset (empty) means the row above's value |
| Autopilot state | `~/.desk-autopilot/<slug>/`, `~/.claude/desk/` | fixed; listed so you know where batch state lives |

## 3. Permissions — the allowlist

**Nothing here is inherited from another repo or another person.** Answer each row in
`/desk-setup` (which may offer another repo's answers as the starting point; you still confirm).

`yes` standing permission · `ask` ask before each use · `no` do not · `never` / `stop` not configurable.

### Reading

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `read-own-work` | Your Jira issues, GitHub PRs, reviews and comments | `yes` | `TODO` |
| `read-local-git` | Local git across every worktree | `yes` | `TODO` |
| `read-others` | Other people's PRs and tickets, read-only | `yes` | `TODO` |
| `read-slack-public` | Public Slack channels you are in | `yes` | `TODO` |
| `read-figma` | Figma files linked from tickets (read-only tools) | `yes` | `TODO` |
| `read-vercel` | Vercel deployments, build and runtime logs | `yes` | `TODO` |
| `read-confluence` | Confluence pages | `ask` | `TODO` |
| `read-transcripts` | Your Claude Code session history (`~/.claude/projects`), for the check-out | `yes` | `TODO` |
| `read-calendar` | Your Google Calendar events and meeting notes in your Gmail, for the check-out | `yes` | `TODO` |
| `read-slack-own` | Your own Slack messages in DMs and private channels, for the check-out | `ask` | `TODO` |
| `sentry-read` | Sentry issues and events in §4 Sentry projects, read with the §4 Sentry token file | `ask` | `TODO` |

Declining `read-others` weakens the ownership guards: cleanup and clearance must read a PR to
know it is *not* yours.
`sentry-read` is read by `desk-env sentry api <path>`, which hands the token to curl at `yes`, and
at `ask` only outside an autopilot worker with `--approved`, passed once you have said yes; unset or
anything else reads as `no`. With §4 Sentry org `none` it is `no`.

### Jira

Skip the whole round (write `no`) when §4 Tracker is `none`.

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `jira-assign-self` | Assign your ticket to yourself | `yes` | `TODO` |
| `jira-comment` | Post a comment on your own ticket | `yes` | `TODO` |
| `jira-create` | Create a ticket | `yes` | `TODO` |
| `jira-edit` | Edit your ticket's description or fields (priority field, labels), and issue links (`desk-jira link` and `unlink`, never a worker's) | `yes` | `TODO` |
| `jira-transition` | Move your ticket between working states (§4 In-progress state, Review state) | `yes` | `TODO` |
| `jira-close-own-merged` | Move your ticket to §4 Done state once your own last PR for it has merged | `yes` | `TODO` |
| `jira-close` | Close a ticket any other way (duplicate, not a bug, out of scope, already fixed) | `yes` | `TODO` |
| `jira-route` | Assign or route a ticket to another person | `ask` | `TODO` |
| `jira-others` | Comment on or transition someone else's ticket, or an unassigned one | `no` | `TODO` |

### Git and pull requests

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `git-commit` | Commit locally | `yes` | `TODO` |
| `git-push` | Push your own branch (no force) | `yes` | `TODO` |
| `git-force-with-lease` | Force-push your own branch with `--force-with-lease` | `yes` | `TODO` |
| `pr-open` | Open a draft PR | `yes` | `TODO` |
| `pr-edit` | Edit your PR's title or body | `yes` | `TODO` |
| `pr-images` | Drive a signed-in browser to upload PR screenshots | `yes` | `TODO` |
| `pr-self-review-comment` | Post the §4 Local review command's findings to your PR | `yes` | `TODO` |
| `pr-review-others` | Post a `/desk-review` review (`COMMENTED`, never approve or request changes) on someone else's PR | `ask` | `TODO` |
| `pr-reply` | Reply to and resolve review threads on your PR | `yes` | `TODO` |
| `pr-request-review` | Request review, hand a PR back to its reviewer, add the infra/security owner (§4) | `yes` | `TODO` |
| `pr-ready` | Undraft your PR once its self-review is clean at head | `yes` | `TODO` |
| `pr-auto-merge` | Arm auto-merge (`gh pr merge --auto`), where the repo allows it | `ask` | `TODO` |
| `pr-merge-green` | Merge a PR once §4 Required checks are green and its §4 Local review is clean at head (no approval wait, unless GitHub requires an approving review or a §4 State check of kind `approval` is red) | `yes` (`ask` where §4 Branch protection is `none`) | `TODO` |
| `merge-feedback-first` | Work outstanding review feedback before merging | `yes` | `TODO` |
| `pr-update-branch` | Update your PR branch from the default branch (`gh pr update-branch`) | `yes` | `TODO` |
| `pr-close-superseded` | Close your desk PR unmerged once another PR for the same ticket has merged, with a comment saying how to reopen it (under §3b "Settle: close superseded PRs") | `ask` | `TODO` |
| `pr-conflict-unreviewed` | Resolve a merge conflict on your PR before any human has reviewed it | `yes` | `TODO` |
| `pr-conflict-reviewed` | Resolve a merge conflict on your PR a reviewer has commented on | `ask` | `TODO` |
| `ci-rerun` | Re-run a completed CI run that was cancelled or hit a known flake | `yes` | `TODO` |
| `codex-review` | Send diffs to OpenAI Codex for cross-vendor refutation | `yes` | `TODO` |
| `ci-protection` | Change branch protection, rulesets or the default workflow token (`/desk-ci protection restore`, `pin`, `token`), after showing the exact change | `ask` | `TODO` |
| `gh-close-linked-issue` | Close a GitHub issue in this repo that your tickets' web links name, with a comment naming them and their PRs, once every ticket linking it is done | `yes` | `TODO` |
| `gh-issue-close` | Close the GitHub issue a ticket works from (§4 Tracker `none`) once its PR has merged and its `Closes #<n>` did not close it (a merge into another base, a squash that dropped the keyword), with a "Merged in #<pr>" comment | `yes` | `TODO` |
| `gh-issue-create` | Open a GitHub issue in this repo (a follow-up, or a ticket where §4 Tracker is `none`), its exact text printed as it goes | `ask` | `TODO` |
| `gh-issue-comment` | Comment on a GitHub issue in this repo, its exact text printed as it goes (never on the issue a ticket in progress works from: its PR closes that one) | `ask` | `TODO` |
| `gh-issue-edit` | Edit a GitHub issue's body in this repo, its exact text printed as it goes: `/desk-admit` writing the sections triage drafted (acceptance criteria, `No UI.`, Out of scope, Verification) into an issue it would otherwise refuse | `ask` | `TODO` |

`pr-auto-merge` merges on green by itself, so it needs `pr-merge-green` as well; setup asks again
if the two differ. `pr-merge-green` `no` means you merge: skills report a PR ready at `APPROVED` +
green. Undrafting and merging are recommended at `yes`: the gate is the clean local review at head
plus every §4 Required check green, and that is how batches run unattended. Where §4 Branch
protection is `none`, nothing on GitHub stops a red merge, so `pr-merge-green` and
`autopilot-merge` are recommended at `ask` there.

### Autopilot — unattended batches

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `autopilot-workers` | Run detached headless workers (`claude -p`) that work tickets while nobody watches | `yes` | `TODO` |
| `autopilot-worker-mode` | Worker permission mode | `dontAsk` + generated allow-list | `TODO` |
| `autopilot-merge` | Merge a worker's PR on green, serially, without you looking first | `yes` (`ask` where §4 Branch protection is `none`) | `TODO` |
| `merge-hold-routine` | Let the merge driver run the hold check a §4 Merge holds item names (`desk checks: <handler id>`, one desk ships) on this computer, then merge the PR pinned to its head | `no` | `TODO` |
| `batch-base-push` | Push to a batch's base branch: the merge of the default branch into it before a pass spawns | `ask` | `TODO` |
| `autopilot-judgement` | Take the recommendation on any call outside the ask categories (money, legal, production data or credentials, customer copy where length means cost, facts only you hold) and log it, instead of parking; ask-category calls and other people's rulings still stop | `yes` | `TODO` |
| `accept-review-gaps` | Accept a desk-review requirement gap whose recommendation is to accept it, by posting the acceptance on the PR as your §1 GitHub handle: it names each gap's criterion and cites only evidence already on the PR, and the ticket requeues by itself. Otherwise you are given the ready comment to post | `ask` | `TODO` |
| `autopilot-reclaim` | Under memory pressure, kill an orphaned dev server or stale typecheck (never a worker mid-commit, never another session's) | `yes` | `TODO` |
| `machine-reboot` | Restart this computer at the end of the §3b Maintenance window, once it has drained, updated desk-skills and the reboot check found no blocker | `ask` | `TODO` |
| `desk-file-findings` | Once a day, file the defects in desk that workers, passes and batch sessions logged as issues in desk's home repo, grouped by cause, commenting on an issue that already covers one instead of filing it again | `ask` | `TODO` |
| `worker-dependency-install` | Let a worker add a dependency or sync the lockfile with §4 Package manager (`pnpm add <pkg>`, `uv add <pkg>`, `uv sync`); never global, never another directory | `ask` | `TODO` |
| `worker-screenshots` | Let a worker run a Storybook, Playwright, Node or Python script from its worktree that captures a screenshot or generates an image, under the browser lock | `ask` | `TODO` |
| `worker-local-services` | Let a worker start a §4 Local services entry in the main checkout's compose project (`docker compose -f <main checkout>/compose.yaml up -d --no-recreate --no-deps <service>`); stopping, removing or recreating one stays refused | `ask` | `TODO` |
| `worker-web-read` | Let a worker search the web and read public pages (WebSearch, WebFetch), so a public figure or a site's terms is looked up rather than parked for you | `ask` | `TODO` |
| `worker-workflow-dispatch` | Let a worker start a §4 Worker workflows entry on its own branch (`gh workflow run <file>.yml --ref <its branch> -f …`), exactly as listed; never on the default branch or a batch base. Also the §4 Evidence workflow for its own PR, as the pass starts it (`gh workflow run <file>.yml --ref <default branch> -f pr=<n>`), through `evidence.mjs dispatch`, which runs it only for its branch's own open PR; `gh workflow enable` or `disable` stays refused | `ask` | `TODO` |
| `worker-preview-db` | Let a worker run §4 Preview database for its own open PR when that PR adds a migration (`preview-db.mjs up <its branch> <n>`): a database branch named after the PR branch, the PR's migrations and seed applied to it, an override for that preview branch only, and a rebuild of that preview; the pass deletes the database branch and the override once the PR merges or closes. Never a shared, staging or production database or value | `ask` | `TODO` |
| `investigator-run` | Start a headless investigator session for a Sentry issue that matches §3b Sentry anomaly rule, at most §3b Investigations per day; it reads the issue (needs `sentry-read`) and may create a ticket | `ask` | `TODO` |

`autopilot-worker-mode` values: `dontAsk + generated allow-list` (workers are launched with
`--setting-sources ""`, so your own Claude Code settings, including any broad `Bash(*)` allow, never
reach them; file access is Edit rules scoped to the
worker's own worktree, every other worktree denied, toolchain allow-listed) or `none` (no workers).
`autopilot-merge` can be `yes` only if `pr-merge-green` is.
`merge-hold-routine` unset, `ask` or `no` runs no hold check: a held PR is put to you naming the hold's
step and its check. At `yes`, once a held PR is otherwise ready to merge, the driver runs each check
once at its head and merges pinned to that head only if every one passes and the head has not moved.
A check is a handler in desk's own code (`desk/bin/host-actions.mjs`), run with no shell from a fresh
folder, given only the repo, the PR number and the head; it never runs the PR's code. One that fails
is put to you with why, and is not run again until a new head. A PR held for you that is green gets
you one notification for that head (an urgent one where it repairs a red base).
`batch-base-push` unset reads as `ask`: one approval per batch, asked at Stage 3 and passed to
`pass.mjs` as `AUTOPILOT_BASE_PUSH_APPROVED=1`.
`accept-review-gaps` is read by `pass.mjs`. At `yes`, a PR left on review gaps that only your
comment accepts gets that comment from the pass, posted as your §1 GitHub handle with `gh pr comment`.
It names each gap's criterion and quotes only what the review and the PR body already say. The ticket
then goes back to a worker on the PR, which records the acceptance. The pass posts once per gap, and
never for a gap your own comment on the PR names (one refusing it, say): if a later review still lists
the gap, or you have spoken to it, it is put to you. `ask` (the Recommended value), unset or anything
else reads as `no`, and you are given the ready comment to post yourself. `/desk-setup` writes the
matching auto-mode entry at `yes`.
`machine-reboot` is `yes`, `ask` or `no`, and unset reads as `ask`: at `ask` the maintenance window
puts "ready to reboot" in the next check-in rather than restarting, and at `no` it does neither. With
FileVault on, `yes` does as `ask` does: a restarted Mac waits at the unlock screen until you log in.
`desk-file-findings` is read by `desk-findings.mjs`, which the pass and the supervisor's idle tick
run. Workers print `DESK_FINDING:` lines and a batch session runs `desk-findings.mjs add`, into the
batch's `findings.jsonl`. At `yes`, at most once a day, one headless call on §3b Worker models' text
model groups the new findings by cause and judges each group against the matching issues in desk's
home repo (the origin of the checkout desk installs from): a match gets a comment, anything else a new
issue in desk-skills' format. Each is filed as your `gh` login, and desk-q shows the last run. The home
repo is public, so only the model's rewrite is posted, scrubbed of this repo's name, its ticket keys,
secrets, emails, absolute paths and outside links, with only the evidence that names desk's own files;
a worker's own words never are (a group repeating eight in a row is dropped). At `ask` the pass files
nothing, and needs-you gives you `desk-findings.mjs file --dry-run` to see what would be posted and
`desk-findings.mjs file --approved` to post exactly that, with no new model call. Unset or `no` files nothing; findings are still logged.
Where the home repo's §4 Tracker is jira, run in it or in a client repo, they go to its Jira project
instead, through `desk-jira` and the home repo's own config: each new ticket labelled `serious` (it
stopped or misrouted work) or `display` (it only misreported it), assigned to you where the home
repo's §3 `jira-assign-self` is `yes`, and admitted behind its standing queue through `/desk-admit`'s
checks. A refused admit is in the run's log with its reason, and desk-q's line says it.
`worker-dependency-install`, `worker-screenshots`, `worker-local-services`, `worker-web-read`,
`worker-workflow-dispatch` and `worker-preview-db` are read by `worker-settings.mjs` when a worker spawns: anything short of
`yes`, unset included, is refused to the worker, which parks naming the row. At `worker-web-read`
`yes` the supervisor's decider also requeues a park that asks only for a public fact, rather than
handing it to you. At `worker-workflow-dispatch` `yes` a worker that starts a run parks with
`AUTOPILOT_PARK_CLEARS_WHEN: run <id> completed`, and the first pass after the run finishes
requeues it with the run's conclusion.
`investigator-run` starts nothing short of `yes`, unset included, and nothing while `sentry-read`,
any §4 Sentry row, §3b Sentry anomaly rule or §3b Investigations per day is unset, `none` or `0`.
With §4 Sentry org `none` it is `no`.

### Standing answers

One row per routine action class desk takes: `yes` runs it and lists it under "Taken for you" in the
check-in digest; `tap` raises one item with one action when it is due, and your approval covers only
what that item showed; `ask` leaves each one to you; `no` never takes it.

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `standing-merge` | Merge a batch's green PRs (`yes`, `tap`, `ask` or `no`) | `ask` | `TODO` |
| `standing-undraft` | Undraft a PR once its self-review is clean at head (`yes`, `ask` or `no`) | `ask` | `TODO` |
| `standing-base-push` | Push a batch's base branch up to date (`yes`, `tap`, `ask` or `no`) | `ask` | `TODO` |
| `standing-ci-rerun` | Re-run a cancelled or flaky CI run (`yes`, `ask` or `no`) | `ask` | `TODO` |
| `standing-upload` | Upload a PR's screenshots through the signed-in browser (`yes`, `ask` or `no`) | `ask` | `TODO` |
| `standing-prod-deploy` | Deploy to production (`ask` or `no`; `yes` is refused) | `ask` | `TODO` |
| `standing-prod-migration` | Migrate a production database (`ask` or `no`; `yes` is refused) | `ask` | `TODO` |

Unset, a class reads the rows it read before: merge `autopilot-merge` and `pr-merge-green`, undraft
`pr-ready`, base push `batch-base-push`, CI rerun `ci-rerun`, upload `pr-images`; a production class
reads as `ask`. Set, the standing row alone decides its class. `standing-merge` at `tap` (or unset,
with merging approved for the batch at Stage 3) lets the merge driver run, but it merges a PR only at
the head and into the target branch your tap approved: a PR whose head moved since is not merged, and
one item asks again. A production action is never `yes`: at `ask` each run is one you approve, and it
runs holding the production lease (`merge-lease.mjs prod`), so two never run at once in a repo.

### Local and shared state

| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| `db-per-ticket` | Create a throwaway per-ticket local database (needs §4 Local database) | `yes` | `TODO` |
| `db-clone-staging` | Clone the staging database into a local container | `yes` | `TODO` |
| `staging-write` | Write to real staging | `ask` + backup + independent review | `TODO` (`ask` or `no` only) |
| `local-reindex` | Rebuild a shared local index or cache that every session uses (§4 Local services) | `ask` | `TODO` |
| `tests-shared-db` | Run database-backed tests against a database another session may be using | `no` | `TODO` |
| `worktree-remove` | Remove a worktree whose PR has merged | `yes` | `TODO` |
| `branch-delete` | Delete a local branch (`merged`: only a ticket's own or backup branch once its PR merged and the base holds all it has) | `merged` | `TODO` |
| `server-stop` | Stop a dev server you started for a finished ticket | `ask` | `TODO` |
| `skills-edit` | Edit your installed `desk-*` skill files | `ask` | `TODO` |
| `vercel-env` | Add or change a Vercel environment variable | `ask` | `TODO` |
| `slack-draft` | Save a Slack draft in your composer (never sent) | `yes` | `TODO` |

### Not configurable

| Key | Capability | Setting |
|---|---|---|
| `slack-send` | Send or schedule a Slack message as you | `never`: draft only, whatever the wording of the request |
| `merge-bypass` | Merge past required checks (`--admin`), or push with plain `--force` | `never` |
| `others-prs` | Push to, merge, undraft or close someone else's PR | `never` |
| `product-calls` | Invent product data, or decide a product, design or content question that is in an ask category or has no recommendation (one outside them is taken on its recommendation and logged) | `stop`: write the recommendation, label it pending the owner's sign-off (§4) |
| `legal-content` | Commit legal or compliance content changes | `stop`: findings first, as a ticket comment; implement after sign-off |

These are not oversights. Editing them to `yes` changes nothing; the skills refuse independently.

## 3b. Cost and autonomy

| Field | Recommended | Your setting |
|---|---|---|
| Subagents that may run without asking | no cap | `TODO` (a number, or `no cap`) |
| Preferred dev-server port | `3000` | `TODO` (autopilot workers start at this port + 1) |
| Autopilot worker concurrency | `2 / 3` (default / cap) | `TODO` |
| Memory ceiling for parallel work (GB) | WSL: `16` · otherwise physical RAM minus ~8 | `TODO` (`DESK_CLEARANCE_MEM_GB` overrides) |
| Worker memory weight (GB) | `none` | `TODO` (a whole number of GB, or `none`: what each of this repo's workers counts for against the machine profile's `memory-ceiling-gb`, which every repo's running workers share; a pass starts a worker only while the weights of the workers running in every repo leave room for its own, as well as the machine's worker cap. `/desk-setup` proposes it from this repo's measured peaks where it has them. Unset or `none` is the flat share, the ceiling over the machine's worker cap: 5 on a 15 GB, 3-worker machine) |
| Spawn gate (available memory) | start work > 8 GiB · hold 4–8 · drop to 1 below 4 | `TODO` |
| Swap growth that holds spawns (GB) | `2` | `TODO` (a number of GB: on Linux, `desk-env mem watch` says `SWAP-GROWING` when swap used grows by this much within 10 minutes, and the pass holds new workers for 10 minutes after. Unset is `2`) |
| tmpfs /tmp size that holds spawns (GB) | `2` | `TODO` (a number of GB: on Linux, with `/tmp` a tmpfs, the watch says `TMPFS-HIGH` when it holds this much, and the pass clears the regenerable caches in it, then holds new workers while it still holds this much, naming what is left in needs-you. Unset is `2`) |
| WSL VM share of its grant that holds spawns (%) | `90` | `TODO` (a whole number of percent, read only where §2 "Running on WSL?" is `yes`: the watch says `VMMEM-HIGH` when the VM holds this share of its `.wslconfig` grant, and the pass holds new workers while it does and for 10 minutes after. Unset is `90`) |
| Per-file collision budget | `3 over 1000 lines, else 2; serial: none` | `TODO` (how many running tickets may name one file before a ticket naming it waits: `<k> over <n> lines, else <k>`, by the file's length on the batch base, then `; serial: <glob>, ...` for files kept at 1, or a bare `1` for one at a time everywhere, all in one code span. Unset is the recommended value; a row that does not read is 1 for every file, and the pass report says so) |
| Overlap holds | `merge` | `TODO` (`merge` or `start`: what batch planning does with two admitted tickets that share a file, and with an in-batch Jira blocker triage judged `needs: merge`. At `merge` both start, and the later one carries a merge-order hold (`merge_order`) naming the earlier one: the merge driver does not merge it until the earlier PR has merged, and the next pass lifts the hold. At `start` the later one is held from starting until the earlier PR merges. A Jira blocker triage judged `needs: build`, or gave no verdict on, holds the start either way. Unset, or anything else, is `merge`) |
| Epic sibling sync | `no` | `TODO` (`yes` or `no`: what batch planning does with a ticket whose open Jira blocker is queued in another epic's live batch, which merges to that epic's base and reaches any other base only through the default branch. At `yes` the ticket joins that epic's batch, held behind the blocker on the same base, and the tickets in the plan it blocks go with it; one that cannot go (parked for its own reason, asked a question by the plan, a child of a batch in feature mode, blocked from two such batches, on a cycle, held behind or merging only after a ticket that stays here, or refused by the move itself) is held as at `no`, the plan saying why. At `no` it is held as any blocker outside the batch is, and the hold names this row. Unset, or anything else, is `no`) |
| Test worker cap under the test lock | `4`, `2` while the spawn gate says hold | `TODO` |
| Light lock slots | `2` | `TODO` (a whole number, read only where §4 Suite weight is `light`: how many of this repo's suites may hold the box-wide light lock at once, and 1 while available memory is under the Spawn gate's start. With the machine profile's `lock-admission` on, the light ceiling is the larger of this and its `light-lock-max`, and runs above this floor come only through a headroom admit. Unset is the machine profile's `light-lock-slots`, else `1`) |
| Autopilot per-worker budget (USD) | `25` (a runaway guard) | `TODO` (`none` turns it off) |
| Autopilot batch budget (USD) | `none` | `TODO` |
| Worker models | `default` | `TODO` (`default`, or `standard=<model> high=<model>`: lane A or E sized XS or S runs on standard, the rest on high; either may add `finder=<alias>` (a model alias: the Agent tool takes no full name) for self-review finders and `text=<model>` for the Stage 7 PR and Jira session, both unset by default, so both run on the worker's model until a run of the eval harness (`desk/bin/skill-eval.mjs`) on each model shows finding quality holds) |
| Worker effort | `none` | `TODO` (`none`, or `<start>=<effort>` pairs in one backtick span, e.g. `0=medium 4b=high task=low`. Read only with the `effort` lever on in Phase 0 levers: each worker session then runs at the effort named for how it starts, a stage (`0`, `3` to `9`, `4b`), `task` (a fix or review try) or `resume`, and a start not named runs at `medium`, passed explicitly. An effort is `low`, `medium`, `high`, `xhigh` or `max`; anything else refuses the spawn, naming it. A cloud session cannot be given an effort, so with the lever on every ticket runs locally, whatever Worker location says. Unset is `none`) |
| Worker location | `local` | `TODO` (`local`, or `cloud`: each ticket that needs nothing on this computer runs in a Claude Code cloud session, and the batch plan says where each runs and why) |
| Cloud sessions at once | `4` | `TODO` (a whole number, read only at Worker location `cloud`: how many of the batch's tickets may run in a cloud session at once. A cloud session takes none of this computer's worker slots, memory or locks, so it starts beside the local workers, not in their place; pacing, the usage limit and the maintenance window still hold it. `0` starts none. Unset is `4`) |
| Cloud for pushed handoffs and fix tries | `off` | `TODO` (`on` or `off`: at `on`, a handoff or a review, checks, feedback or conflict fix try of a ticket worked on this computer runs in a new cloud session from its pushed branch when no local slot is free and a cloud session is, the ticket may run in the cloud by its triage record and is not pinned here (location=auto), its worktree holds nothing origin lacks, and, for a handoff, it has no PR yet its last round did not park past the stage it handed off to, and the person has not spoken on it (no saved answer, no park it was requeued from, no park a pass cleared): its local briefing carries those as binding, and a cloud session would not get them. Anything unpushed keeps it local, and the placement line says which it chose and why. At `off` it waits for a local slot, as before. Unset, or anything but `on`, is `off`) |
| Cloud environment | `none` | `TODO` (`none`, or the claude.ai/code environment cloud sessions run in and what it provides, in one span: `` `<name>: <provides>` ``, each of `db` (the environment's PostgreSQL), `browser` (its Chrome, for Stage 5 screenshots) and `services:<name>,<name>` (§4 Local services it can start, by compose service name), e.g. `` `widgets: db browser services:redis` ``. Read only at Worker location `cloud`: a ticket that needs only what the row provides runs in the cloud, and its prompt says how to start them. `claude --cloud` cannot name a hosted environment, so sessions start in the one each login saved with `/remote-env` (the Default environment where it saved none): pick this one with `/remote-env` under the repo's Subscription login and the fallback login, and give the environment the variable `DESK_CLOUD_ENV=<name>`, which each session checks first. `/desk-setup` proposes the environment's setup script and variable names. Unset is `none`: a ticket that renders, needs a database or names a local service stays local) |
| Cloud sessions start in Auto | `on` | `TODO` (`on` or `off`, read only at Worker location `cloud`: at `on` each cloud session starts with `--permission-mode auto`, so it runs in Auto rather than Accept edits; at `off` it starts in the default mode. The cloud smoke reports the mode its session ran in: where it was not `auto`, `claude --cloud` ignored the flag, so pick Auto in the mode dropdown on claude.ai/code instead. Unset, or anything but `off`, is `on`) |
| Nudge an idle cloud session after (minutes) | `20` | `TODO` (a whole number of minutes, read only at Worker location `cloud`: a cloud session the orchestrator's session list shows idle, with nothing pushed to origin this long after its start, is sent one follow-up to carry on, or to push and open a draft PR naming what blocks it; still idle with nothing pushed this long after that, its ticket is parked for you as a stuck cloud start, with the session's link. A session the list shows running is left alone. Only a session-run pass reads the list (`pass.mjs --cloud-idle`): a supervisor's pass nudges none. `0` turns it off. Unset is `20`) |
| Batches run by | `supervisor` on macOS, or Linux with systemd · `session` elsewhere | `TODO` (`supervisor` or `session`: once Stage 3 has asked, at `supervisor` the orchestrator hands the batch to the supervisor, installing it if it is not installed and loaded, writes a handoff and ends the session; at `session` it runs passes through `/loop` in the session. The supervisor needs macOS launchd or a Linux systemd user manager. Unset is `session`) |
| Borrow idle workers | `off` | `TODO` (`on`, or `off`: at `on` a pass may start workers above the batch's own number, up to the cap, into machine slots other live batches are not using) |
| Batch priority | `normal` | `TODO` (`normal` or `high`: when this machine's free worker slots are fewer than its batches want within their own numbers, a `high` repo's batches take them first, and a `normal` batch starts the rest. Between equals each starts its own number as slots free. Unset is `normal`) |
| Requeue an unstarted handoff | `on` | `TODO` (`on` or `off`: at `on` a handoff whose next session has not started 15 minutes after it, with no slot, memory, usage, lock or collision hold open, is requeued once from its handoff stage, and a second miss is put to you as `HANDOFF NOT STARTED`. At `off` the first miss is put to you, with the requeue to run. Unset, or anything but `on`, is `off`) |
| Park an unanswered question after (minutes) | `15` | `TODO` |
| Resume a killed worker (times) | `2` | `TODO` (a whole number: how often a pass resumes a ticket's worker in its own session after a reboot or crash killed it; `0` marks it failed instead. Unset is `2`) |
| Outage re-runs per run | `3` | `TODO` (a whole number: how often a platform outage hold re-runs one run of its check at one PR head. Once one run has been re-run that many times and stayed red, the hold re-runs the check no more until that head moves, and puts the check and that run to you. A re-run GitHub refused does not count. Unset is `3`) |
| Free disk floor (GB) | `20` | `TODO` (a whole number: a pass holds new workers while the worktrees disk has less free than this, and says so; `none` turns it off. Unset is `20`) |
| Promotion slice size (children) | `8` | `TODO` (a whole number from 5 to 10: a feature-mode batch runs its base gate, and marks its promotion PR ready when it passes, each time this many children have merged into the base since the last promotion, or when a child labelled `milestone` merges, rather than once at the end. Unset is `8`) |
| Release idle claims after (hours) | `12` | `TODO` (a number of hours: a ticket an interactive session claimed (`queue.mjs park <KEY> --claimed-by <session id>`) goes back to the workers, its branch kept, once that session's transcript has been still this long and the ticket's worktree holds no uncommitted change; a lane C or D one loses only the claim and needs you again. Until then needs-you does not list it, in any lane. `0` never releases a claim. Unset is `12`) |
| Plan-first wait before needs-you (hours) | `4` | `TODO` (a number of hours: a plan-first ticket (lane C, parked at triage) that no interactive session has claimed reaches needs-you once it has been parked this long, all such tickets of a batch as one item; a claimed one shows in desk-q as being worked in its session, and goes back to waiting once that session has been idle past "Release idle claims after (hours)". `0` lists them at once. Unset is `4`) |
| Release a parked ticket's file claims after (hours) | `12` | `TODO` (a number of hours: a ticket parked this long stops holding back the tickets it shares files with, so one merge-ordered behind it, or held behind it to start at "Overlap holds" `start`, goes ahead without it, and the pass says so. A Jira blocker still holds, as does a start hold in a feature batch, and so does a park an interactive session has claimed. When the parked ticket resumes, the conflict fix covers what the others merged. `0` never releases them. Unset is `12`) |
| Show a park a pass checks after (hours) | `24` | `TODO` (a number of hours: a parked ticket whose clears-when a pass checks, on anything but a PR or a CI run (a file, a ticket, a commit, a branch, a variable), is listed as waiting on you, marked with how long it has been parked, once it has waited this long, whatever note it carries; a younger one stays with the pass. A file under the batch's `answers/` is yours at once, as only an answer writes there. `0` lists them at once. Unset is `24`) |
| Usage pacing headroom (points) | `5` | `TODO` (a number of percentage points, or `off`: a pass holds new workers while 7-day usage, read from the workers' logs in every repo, is more than this many points ahead of an even pace through the week, and says where usage stands each pass. Unset is `5`) |
| Subscription | `default` | `TODO` (`default`, or the email of one of this computer's Claude subscriptions: the account this repo's work runs on. `desk-env subscription` prints it, with `DESK_SUBSCRIPTION` overriding it for one run, and `desk-env subscription set <slug> <default\|email>` changes it; desk-q view 6 lists the subscriptions. An email that is not one of them resolves to none, never to the default. Once ~/.config/desk/subscriptions.md's Repos table lists this repo (`desk-env subscription list` or `set` moves this pin there, for a repo set up later too), that row decides and this one is not read. Unset is `default`) |
| Switch to the fallback login at % | `95` | `TODO` (a whole percentage from 1 to 100: new workers of a repo following the default start on Claude's fallback login once the default's 5-hour or 7-day window reaches this share, until that window resets or a probe reads it below, then on the default again, with no change to any row. Workers already running stay on their own login, and a fallback at or past this share itself takes no new work. `100` switches only at the limit. Left `TODO`, the machine profile's `fallback-login-pct` applies, else `100`) |
| Maintenance window | `none` | `TODO` (a day and a time, local or with `UTC`, e.g. `Mon 06:30 UTC` just after the weekly usage reset, or `none`: once a week every repo's pass on this computer starts no new worker and lets its workers finish, then one pulls and installs desk-skills, runs the reboot check, and restarts the computer as §3 `machine-reboot` allows; a window no pass reaches within 6 hours is missed that week. Set it in one repo, or the same in each. Unset is `none`) |
| Maintenance drain limit (minutes) | `60` | `TODO` (a whole number: how long the maintenance window waits for running workers before it stops them, each with its session kept so it resumes after the window. Unset is `60`) |
| Report every stage transition on long runs | `yes` | `TODO` |
| Orchestrator status table | `full` | `TODO` (`full` or `quiet`: at `quiet`, for a batch run in the session, the status watch prints one line per ticket that changed instead of the whole table, and the orchestrator answers a spawn or stage step in a line or less, for anyone following the batch in desk-q; a park, a question, a PR, a merge or a failure is still reported, and the Stage 8 report and a status you ask for still carry the full table. Unset is `full`) |
| Push notification when a batch needs you | `yes` | `TODO` |
| Check-in times | `08:00, 17:00` | `TODO` (local HH:MM times: questions and logged decisions from every repo reach you at each as one digest page and one push; only a park marked `PRODUCTION BROKEN` is pushed between them. Unset is `08:00, 17:00`) |
| Phase 0 levers | `none` | `TODO` (the Phase 0 changes, one name per backtick span: `codex`, `effort`, `failure-class`, `handoff-threshold`, `ledger`, `ledger-record`, `liveness-lock-aware`, `memory`, `preflight`, `progress-budget`, `review-reuse`, `wrappers`, `auto`, or `none`. A lever named is pinned on for every ticket, outside any trial. `auto` hands every lever not named to desk's trials: as each ticket is admitted, each low-risk lever on trial is drawn on for half of this repo's tickets, in blocks of tickets of one triage size (four, or the least multiple of four that each valued lever's value count divides), and the draw is recorded on the ticket's pin and in the repo's lever log (`desk/bin/levers-auto.mjs`). A valued lever has more than two arms, each a value: each ticket is drawn one of them, as often as the others in a block, and its pin names the value its workers and desk's reads run on; one is never named in this row, which names no value, and with the row at `auto`, `desk/bin/levers.mjs decide <repo> <lever> <value>` sets it by hand. `question-handling` is one, on trial in an `auto` repo that names `ledger` here, each ticket drawn one of its values; it is weighed only on the tickets that asked something, by ask dollars per asking ticket (an arm must be at least 10% cheaper than `batched` to adopt), and an arm interrupting more than 1.25 times as often as `batched` (each push counts one, and a digest's push is shared among the questions it listed) reverts it, the Levers page showing each arm's asks: `batched` (each question waits for the check-in digest, and a park's recommended call on a design, wording or other call desk may not take applies by default at the check-in after the digest listed it, logged so the digest can reverse it; never a product, money or people call), `one-at-a-time` (each question handed to you is pushed at once) or `mixed` (only a blocking one is, where another ticket waits behind it or nothing else is running); neither pushes between 22:00 and 08:00 (a question handed on then is pushed once they end, unless the digest lists it first), nor pushes a question the digest listed first, and a `PRODUCTION BROKEN:` park is pushed at any hour on every arm (`desk/bin/question-arms.mjs`). `handoff-threshold` is another, on trial in an `auto` repo with local workers: each ticket is drawn `config` (its workers hand off partway through a stage once their context passes config §2's Handoff at context % rows, one for a 200k window and one for 1M), `20`, `30` or `45` (that percentage on both windows), from Stage 3 on, to a fresh worker that starts the same stage from the handoff briefing (`hooks/desk-handoff.py`); it is weighed on dollars per ticket (a value must be at least 10% cheaper than `config` to adopt), the Levers page showing each value's dollars and handoffs per ticket. `worker-model` and `finder-model` are valued too, quality-risk levers with local workers: each ticket on trial is drawn `config` (the model §3b Worker models names) or a model, `sonnet` for `worker-model` (every start of the ticket) and `sonnet` or `haiku` for `finder-model` (desk-review's Claude finders); a drawn model the CLI cannot start on runs on the row's model instead, and the start records the one it drew. A lever kept after its trial stays off for one ticket in ten for its first four weeks; the quality-risk levers are not drawn yet. `liveness-lock-aware` is never trialled, only pinned: on, a worker whose only output is the harness's heartbeat and its own desk-wait and with-lock.sh calls, while its worktree runs a suite or waits on the test lock, has its progress clock paused and is not flagged NOT PROGRESSING; off, it is flagged as before, and the pass report says each time the lever would not have flagged it. `progress-budget` is never trialled, only pinned: on, a ticket's red checks and review findings get fix tries while each one makes progress (a strict drop in its P0/P1 findings, matched across heads by claim and the symbol they name, or in its failing checks), up to 6, in place of the fixed counts; a try with no progress is escalated by its kind, once per step (a conflict try by a rebuild of the change on a fresh branch from the base, a review-finding or red-check try by one try on the `fable` model at high effort whose brief carries a diagnose-only Codex run's root cause, and that Fable try, making none, by a clean rebuild from the ticket that keeps the tests and what earlier tries learned; the pass force-pushes each rebuild with lease to the same PR), and a stall with no step left, or the sixth try, sends it to you with what each try changed, naming each step; reviewer reruns, refunded tries and your own tries (review gaps only you can settle, an instruction) count toward none of it; off, the fixed counts apply as before (`desk/bin/fix-tries.mjs`). Once a day the first pass on this computer weighs each lever on trial in every `auto` repo and adopts, reverts or holds it there (`desk/bin/levers-evaluate.mjs`): cost and the lever's own measure pool every such repo's tickets, the guardrails are judged per repo, nothing adopts before 30 tickets per arm, a lever changes at most once a week, and a second revert freezes it in that repo with a needs-you item; each lever's daily row goes to the repo's `lever-evals.jsonl`, with the tickets it read in `levers-evidence/`. `none` alone is every lever off and no trials, this repo's kill switch; `none` beside another name is refused and read as `none`. A name desk does not know is said and read as off. `desk-env levers` prints what is on and whether each lever is `pinned`, `auto` or `off`, and records a change to this row in the repo's lever log. `desk-env levers freeze` stops every trial in every repo on this computer until `desk-env levers thaw`. A ticket's levers are fixed when it is admitted, so a change here reaches tickets admitted after it, and every worker for a ticket runs with its own set, as do desk's own reads for it (the pass, the merge driver and batch planning); a ticket with no pin reads this row. Each worker records the levers it started with, and `desk/bin/phase0-report.mjs` reads them, listing any start whose levers differ from its ticket's pin under "pin mismatch". Unset is `none`) |
| Codex review | `finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=600` | `TODO` (read only with the `codex` lever on in Phase 0 levers: `<role>=<model>:<effort>` for the codex `finder` and `refuter`, and `timeout=<seconds>` for every call, in one backtick span. `desk-codex` passes each role's model and effort to codex itself, so ~/.codex/config.toml's own are never used, and ends a call still running at the timeout, which the review records as a dead seat. An effort is `minimal`, `low`, `medium`, `high` or `xhigh`; anything else is refused, naming it. A role or the timeout left out keeps the value shown here. `risky=<effort>` added to the span is the finder's effort on a diff that touches a Codex risky paths glob (below), e.g. `finder=gpt-6.1-sol:low risky=medium` for a low read everywhere else; left out, it is the finder's own effort. Unset is `none`, the same) |
| Codex risky paths | `none` | `TODO` (read only with the `codex` lever on in Phase 0 levers: globs of the paths where a deeper codex read pays, one per backtick span, e.g. `` `src/billing/**` `` `` `prisma/migrations/` ``, or `none`. Globs match as Append-only paths' do: `**` crosses directories, a trailing `/` is the whole directory, a name with no `/` matches at any depth. When the reviewed diff touches one, the codex finder runs at the Codex review row's `risky` effort, and the review's results file records the file that chose it; otherwise it runs at the finder's own effort. An item with a space, an absolute path or a `..` is refused, naming it. Unset is `none`: every diff runs at the finder's effort) |
| Intake query | `none` | `TODO` (a Jira query, e.g. `project = ABC AND labels = autopilot AND statusCategory = "To Do"`, or `none`: every 15 minutes the supervisor triages the new tickets it finds and admits each one a worker can take straight into the running batch, starting one if none is live, with no plan approval; only where §3 `autopilot-workers` is `yes`. Lane C or D, a blocking lint finding, open questions, size L or XL, and a blocker outside the batch go to the check-in digest instead. Unset is `none`) |
| Expedite label | `none` | `TODO` (a tracker label, e.g. `expedite`, or `none`: a ticket carrying it when intake, `/desk-admit` or a push admits it is expedited. It goes first among the unfinished tickets in the spawn order, ahead of a ticket you placed, and behind only the tickets expedited before it; the pass's re-sort never moves it. With every slot of the batch's own number in use, the pass may start it in one extra slot, never above the §3b cap, and only where the memory gate, the usage pace and every other hold on spawning leave room; nothing running is stopped for it, and the report says whether it took the slot or which gate held it. desk-q and the status table mark it `expedited`. Moving it with `queue.mjs move` makes it an ordinary placed ticket again. Unset is `none`) |
| Sentry anomaly rule | `none` | `TODO` (a Sentry issue search query, then the least events and users a matching issue must have, in one span as `<query>; events >= <n>; users >= <n>`, e.g. `is:unresolved level:error; events >= 20; users >= 3`; or `none`. An issue in §4 Sentry projects and environment that matches the query and reaches both counts is an anomaly, which §3 `investigator-run` investigates. Unset is `none`) |
| Investigations per day | `3` | `TODO` (a whole number: the most investigator sessions §3 `investigator-run` starts in a day, across this repo's Sentry projects; `0` starts none. Unset is `0`) |
| Investigator labels | `sentry` | `TODO` (labels each ticket an investigator creates carries, one span each, e.g. `` `sentry` `autopilot` ``; or `none` for none beyond the ticket's own. Unset is `none`) |
| Triage concurrency | `1` | `TODO` (how many tickets `/desk-admit` triages at once, each admitted as soon as it and its blockers in the call are triaged; at `1`, triages run in the order given, and a ticket behind another in the call is admitted after the last triage; at most the machine profile's worker cap, and 1 while available memory is under the Spawn gate's start or usage pacing holds spawns. Unset, `TODO` or anything but a whole number is `1`, and so is `0`) |
| Propose candidates for a free slot | `off` | `TODO` (`on`, or `off`: at `on`, while the standing batch the supervisor runs has a slot free and nothing ready to take it, each pass lists what could be admitted, as `desk/bin/candidates.mjs` does: §4 Jira project's unassigned, unstarted Bugs and self-contained Tasks by §4 Priority, after the person's own (those assigned to §1 Jira account id, else the signed-in Jira user), which the pass names as ready to admit at `off` too, a ticket already on the default branch shown as such and not offered, one an open PR by anyone but §1 GitHub handle names left out naming the PR and its author, one only the person's own open PR names offered flagged with that PR and the `queue.mjs adopt <KEY> <n> --filed` that takes it in on it, and one missing its Acceptance criteria or Design section, or naming a file a PR merged in the last 7 days changed, flagged. Read at most every 30 minutes. It lists only: `/desk-admit` admits, or the pass under the next row. Only with §4 Tracker `jira`. Unset is `off`) |
| Admit candidates for a free slot | `off` | `TODO` (`on`, or `off`: at `on`, with the row above `on` too, a pass that lists candidates admits one itself, at most one a run and every 30 minutes at most, at normal position, through the same checks as `/desk-admit`. It takes the first candidate in the list's order with no flag, every blocker Done with its code on the batch's base, and no PR naming it merged into another branch; a candidate the admit then refuses (an open question, a lane that needs a person, a failed lint) is passed over for a day. One unassigned is assigned to you where §3 `jira-assign-self` is `yes`. desk-q's repo screen shows the last run: what it admitted, and each candidate refused with why. Unset is `off`) |
| Queue order: priority | `soft` | `TODO` (`strict`, `soft` or `off`: how the tracker's priority (§4 Priority, highest first; an unset or unlisted value ranks last) bounds the order the pass starts unstarted tickets in, which is otherwise for throughput. At `strict` a lower-priority ticket never starts while a higher one waits to start. At `soft` it starts first only where the higher one loses no time: a slot would otherwise sit idle, or the higher one is held anyway (the test lock, a busy worktree) and the lower one shares no file with it, or the higher one cannot start soon (an unmerged blocker, a park, an open question, a collision with a running ticket), or the hold has passed "Queue order: priority hold limit (hours)". At `off` priority is not read. A ticket that blocks a higher one is never held by it. With no tracker every ticket ranks the same. Unset, or anything else, is `off`) |
| Queue order: priority hold limit (hours) | `2` | `TODO` (a number of hours, read only at "Queue order: priority" `soft`: how long a lower-priority ticket may wait behind a higher one it shares a file with. Such a hold applies only while the higher one may start soon (no unmerged blocker, park, open question or collision with a running ticket), and the queue records when it began. Once a hold is older than this, the lower one may start, the pass says so naming the higher one and the hours held, and that higher one does not hold it again until it starts or the lower one is requeued. `0` never lapses. Unset, or anything else, is `2`) |
| Sweep: files in scope | `25` | `TODO` (a whole number of files: a ticket whose triage scope names more files than this, or that carries the label `sweep`, is a sweep, such as an import cleanup across the repo. A sweep holds no other ticket: it never holds one by priority, its files fill no place in "Per-file collision budget" while it runs (handed off between sessions, it keeps them, as any ticket does), and the re-sort counts no shared file for it. It starts only once no running ticket names any of its files, or once it has waited past "Sweep: wait limit (hours)". desk-q marks it. A ticket it blocks still lends it its priority. `0` turns sweeps off, the label too. Unset, or anything else, is `25`) |
| Sweep: wait limit (hours) | `6` | `TODO` (a number of hours, read only while "Sweep: files in scope" is not `0`: how long a sweep ready to start waits for its files to be quiet. The queue records when the wait began, and a pass that finds its files quiet but cannot start it (no free slot, say) keeps that time; once it is older than this, the sweep stops waiting for the tickets still on its files and starts at its next free slot, and the pass says so once, naming them and the hours waited. A sweep parked or behind a blocker does not count that time, and the stall sentinel's release does not cut the wait short. `0` never starts it early. Unset, or anything else, is `6`) |
| Check-out work logs | `none` | `TODO` (files or globs you keep as work logs or notes, one per backtick span, e.g. `~/notes/worklog.md` `~/notes/daily/*.md`, or `none`: desk-checkout's `worklog_activity.py` prints the entries in them that fall in the check-out's window, by their timestamped lines (`- HH:MM …`, ISO dates), else by the file's modified time. Read only where §3 `read-own-work` allows. Unset is `none`) |
| Queue order: placed tickets | `keep` | `TODO` (`keep`, or `move-and-say`: each pass re-sorts the unstarted tickets so the whole queue finishes soonest. At `keep` a ticket you placed (`/desk-admit --front`, `queue.mjs move`, a desk-q reorder, a plan kept in the order named) stays where you put it. At `move-and-say` the pass moves a placed ticket only when that brings the projected finish of the whole queue forward by more than "Queue order: move threshold", and says so: the check-in digest and desk-q name what moved, from where to where, and the time saved. A ticket it moves stays placed at its new place, so only another such move shifts it again. Unset is `keep`) |
| Queue order: move threshold | `30` | `TODO` (a whole number of minutes, read only at "Queue order: placed tickets" `move-and-say`: how much sooner the whole queue must finish before the pass moves a placed ticket. The finish is projected from each ticket's size, with this repo's recent merge times where it has enough of them, else a fixed time per size. Unset is `30`) |
| Revert first on a red post-merge lane | `shadow` | `TODO` (`off`, `shadow` or `on`: for a day after desk merges a PR into the default branch, a push run on its merge commit that fails, in a workflow that ran on none of the PR's own runs (a lane that runs only after merge), and that was green at the merge's first parent, has its failed jobs re-run once where §3 `ci-rerun` is `yes`. Still red, and not the runner's fault, the merge is one to revert, or to repair where a later commit touches a file it changed or its revert does not apply cleanly. At `shadow`, and for now at `on`, the pass only says so and logs one line per merge in `revert-first.jsonl` in the state directory; `off` reads nothing. Unset is `shadow`) |
| Stall sentinel | `shadow` | `TODO` (`off`, `shadow` or `on`: a batch with work ready on every pass for "Stall hours" and no spawn or merge in that time is stalled. The pass logs one diagnosis naming each held ticket's hold and the row behind it, and whether a hold on worker slots disagrees with the workers running. A soft hold (priority, the per-file collision budget, a slot reservation while slots are free) is relaxed once, for the highest ranked ticket it held; a hard one (full worker slots, memory, the usage limit, an unmerged blocker, the test lock, a red base, a question for you) never is. Where that release does not move the batch within two passes, or every hold is hard, you get one push naming the rule and the tickets held, and a line in the check-in digest; the same rule is not pushed again in that stall. At `shadow` the pass logs the release it would make and starts nothing; `off` reads nothing. Each step is logged in `stall-sentinel.jsonl` in the state directory. Unset is `shadow`) |
| Stall hours | `3` | `TODO` (a number of hours, read by "Stall sentinel": how long a batch may have work ready with no spawn or merge before it counts as stalled. Unset, or anything else, is `3`) |
| Triage rules first | `shadow` | `TODO` (`off`, `shadow` or `on`: the checks admission runs that need no model, run before triage's model reads the ticket. At `on`, an admission (standing intake, a push, `/desk-admit`) settles a ticket with no model call where its Jira Repository field names another repo set up for desk (admitted there), names a repo not set up (refused, saying so), it has a blocking lint finding (refused with the lint line), or a Blocks link names a ticket in no batch that has not landed (held until it lands; by hand, refused to admit again then); a size L or XL, or a pending priority proposal, sets lane C in code with no lane challenge; and a required field §4 Field defaults fills is written first, under §3 `jira-edit`. Unread facts settle nothing. At `shadow` the rules' verdict is recorded in the triage record beside the model's (`rules`) and changes nothing; `off` reads nothing. Every admission logs how many model calls it made. Unset is `shadow`) |
| Restart a hung worker | `shadow` | `TODO` (`off`, `shadow` or `on`: a running worker that has written nothing but waiting (heartbeats, wait calls), and made no stage change, commit or push, for twice its progress deadline, with no test run queued or running inside its deadline, reads as hung. At `on` the pass stops it, parks it as wedged and requeues it, so its next session resumes at the stage it hung at (from Stage 3 on; before it, at Stage 0), once per head commit, and never while its processes cannot be read or one survives the stop; hung again at the same head, it is not restarted twice and its NOT PROGRESSING line goes to you, naming the earlier restart, and the check-in digest lists each restart. At `shadow` the pass only says, once per hang, that it would restart it, and leaves it running; `off` reads nothing. Each step is logged in `stall-restart.jsonl` in the state directory, to read against the session's log before setting `on`. Unset is `shadow`) |
| Reconcile typed waits | `shadow` | `TODO` (`off`, `shadow` or `on`: each pass settles by code, with no model, the waits it can read: the five rules in the rows below, each of which runs at the lower of this row and its own. At `shadow` nothing changes and each settle it would make is logged once; at `on` it is made, logged in `reconcile.jsonl` in the state directory, and listed in the check-in digest under Taken for you with its rule. Unset is `off`) |
| Reconcile: Done and merged | `on` | `TODO` (`off`, `shadow` or `on`: a waiting ticket that is Done in Jira with its own PR merged and none of its PRs open is recorded done through closeout. Under "Reconcile typed waits"; unset is `on`) |
| Reconcile: your finished steps | `on` | `TODO` (`off`, `shadow` or `on`: a step of yours marked Done in Jira is dropped from the batch and what you put off about it with not-now is cleared. Under "Reconcile typed waits"; unset is `on`) |
| Reconcile: landed blockers | `on` | `TODO` (`off`, `shadow` or `on`: a held ticket whose every blocker has its code on the batch's base is released in that pass. Under "Reconcile typed waits"; unset is `on`) |
| Reconcile: prose waits on one ticket | `on` | `TODO` (`off`, `shadow` or `on`: a park whose clears-when no form reads, naming exactly one other ticket key, becomes `ticket <KEY> done`; one naming several is left as it is and logged once. Under "Reconcile typed waits"; unset is `on`) |
| Reconcile: retry failed tickets | `on` | `TODO` (`off`, `shadow` or `on`: a failed ticket is requeued 15 minutes after its first failure at one failure class and branch head, and an hour after its second, or sooner when its head moves, or the base moves under a red base; its third is put to you once. A failure waiting on a decision or a blocker is not retried. Under "Reconcile typed waits"; unset is `on`) |
| Decider: judgement items only | `shadow` | `TODO` (`off`, `shadow` or `on`: what a pass needs the person for is sorted by its cause before a decider session is started for it. One a code step settles once that step's conditions hold (an unreadable clears-when naming one other ticket, under "Reconcile: prose waits on one ticket" at `on`) is left to that step at `on`: the park itself, never a line about its ticket such as that step's settle refused. A held ticket never reaches the decider, as the pass's parked list leaves it out, and nor does a failure on its retry timer, as the pass lists it as waiting on nobody. One needing judgement (an acceptance-criteria change, a scope conflict, a product question, a failure still unexplained after its timed retries) goes to the decider, and so does one that is neither, logged as unclassified in `decider.jsonl` in the state directory. At `shadow` every item still goes to the decider, and each one it would have left to code is logged. `off` sorts nothing. The first check-in digest of each week counts per repo the code settles, the decider settles with a state change, the decider sessions with no state change and the repeat parks. Unset is `shadow`) |
| Settle: release landed holds | `shadow` | `TODO` (`off`, `shadow` or `on`: a held ticket whose every blocker has landed on the batch's base is released, and listed in the check-in digest under Taken for you with how to hold it again; a blocker not landed keeps the hold and is named once in `reconcile.jsonl`. A ticket released once and held again behind the same blockers is not released again. Set to `shadow` or `on`, it takes over from "Reconcile: landed blockers" and runs whatever "Reconcile typed waits" says. At `shadow` it logs each release it would make once; unset is `off`) |
| Settle: close superseded PRs | `shadow` | `TODO` (`off`, `shadow` or `on`: an open PR desk opened for a ticket, carrying desk's body fence, into the batch's base, opened before another PR for the same ticket merged, with no worker or fix try on it, is closed unmerged under §3 `pr-close-superseded` (at `ask` it is one needs-you item and stays open), with a comment saying how to reopen it. A precondition that fails is named once in `reconcile.jsonl`; a PR is closed at most once per head. At `shadow` it logs each close it would make once; unset is `off`) |
| Settle: mirror Blocked by lines | `shadow` | `TODO` (`off`, `shadow` or `on`: a line in a queued ticket's description reading exactly `Blocked by <KEY>` (one key, any case, an optional leading bullet) with no Blocks link to that key gets one, under §3 `jira-edit` (at `ask` it is one needs-you item with the command), and the link is recorded as desk's. A link desk recorded is removed once its line is gone; a link a person made is never touched. A key that does not exist or is in another project is named once in `reconcile.jsonl`; a link that would make a cycle is not made, and the cycle is one needs-you item until it is gone. Each ticket is read again at most every 15 minutes. At `shadow` it logs each link it would make once; unset is `off`) |
| Settle: format and codegen on a red base | `shadow` | `TODO` (`off`, `shadow` or `on`: a batch base whose every failing §4 Required check is named in §4 "Checks a format or codegen run fixes" has those commands (§4 Format, §4 Codegen) run once per red spell in its own worktree, with no key in their environment and no git hook, and what they change committed and pushed as a fast-forward, never forced, under §3 `batch-base-push`. It does not run while a base fix try or the base gate is running there, while the base's checks cannot be read now, or where the commands changed a git config key that runs a program or reaches a host, or a git hook (each is put back); it waits for the base's preview-build slot like any base push. A push git refuses is one item for you; a run that changes nothing or fails, a base still red after the push, or a red check no row maps goes to the repair ticket as before. At `shadow` it logs the run it would make once per red spell; unset is `off`) |
| Promotion owner | `shadow` | `TODO` (`off`, `shadow` or `on`: the merge driver records one owner and one next step for a batch's open promotion or epic PR, and since when, on the queue's promotion. A feature batch's promotion PR with no owner is the driver's: it syncs the base once it lags the default branch past half of "Promotion lag cap (hours)", leaves a sync that conflicts to the base conflict-fix worker, and takes the PR out of draft once it is green with the base gate passed at its head (§3 `pr-ready`). An epic PR is the pass's. A step the owner has not moved for 24 hours is one needs-you item naming the owner and the step. At `shadow` it records the owner and logs each step it would take, taking none and raising no item; `off` reads nothing. Unset is `shadow`) |
| Promotion lag cap (hours) | `24` | `TODO` (a number of hours: how long a feature batch's base may go without holding the default branch's head, measured from when the oldest default-branch commit it lacks landed. Past half of it, the merge driver syncs the base under "Promotion owner" `on`. Unset, or anything but a positive number, is `24`) |
| Ask gate | `shadow` | `TODO` (`off`, `shadow` or `on`: whether a worker's park is yours is read from what its step can do, not from words in its question. A park naming a capability only you exercise (`AUTOPILOT_PARK_CAPABILITY`: an ask category, a production migration, a deploy, an IAM role or third-party registration, a sign-off, a credential you hold), or a paid call (`AUTOPILOT_PARK_USD`) over the repo's per-call limit or past what is left of its monthly budget this month (both from the spend rows and ledger of `desk/bin/desk-spend.mjs`), is yours; a park with none of those fields is read from its words as before. At `shadow` the pass routes every park as before and logs one line per park in `ask-gate.jsonl` in the state directory, with today's result and what `on` would do (`desk/bin/ask-gate.mjs`). At `on` a park is yours for what it can do, not its words: one naming a §4 Host actions handler is asked as the handler's capability says (a paid call over the per-call limit or this month's budget, or of a class that always asks; a read or record never), and one naming an acceptance-criterion change (`ac-change`) or a capability above is asked; anything else is not asked for its words alone. A park it asks on is never requeued off its clears-when until you answer it, and a mode change never drops that ask. `on` is refused, and read as `shadow`, while any line logged below `on` where it would not have asked has no review: `node desk/bin/ask-gate.mjs unreviewed` lists them, `review <at> <ticket> yes` (or `no`) records your answer. At every value, `off` included, a production deploy, a production migration, a spend over a budget or a purchase is always asked; otherwise `off` reads nothing. Unset is `shadow`) |
| Phase gate advance | `on` | `TODO` (`off`, `dry` or `on`: each phase gate in `desk/bin/gates.json` is decided once every ticket it measures has merged and its window has passed since the last of those merges, from its metrics against its criteria. A pass adds the autopilot label to each ticket on its admit list and to the next gate ticket, so intake admits them; a ticket whose Verification starts with a Precondition line, or that the gate lists as waiting on a decision of yours not recorded as decided, is left out and named. A fail writes a short re-plan report and gives you one needs-you item, and labels nothing. At `dry` the verdict and the tickets it would label are recorded in `gates/<gate>.json` in the state directory, and nothing is written to Jira; `off` reads nothing. `gate.mjs undo <gate>` removes only the labels a gate added. Unset is `on`) |
| Shadow review of cloud PRs | `on` | `TODO` (`on`, or `off`: at `on` every cloud PR whose verdict the pass takes is also reviewed locally, at the same head, with desk-review and its codex cross-check, unless that cloud verdict is cross-vendor already. The merge driver holds the PR, and the pass lists it as held rather than READY TO MERGE, until that review is logged, and while it has a P0 or P1 the cloud review missed. A PR merged before then is still reviewed, and a P0 or P1 it finds is logged as a missed hold and filed once as a follow-up in the tracker, naming its file:line and linking the PR by its full URL, under §3 jira-create (gh-issue-create where §4 Tracker is `none`) at `yes`; at any other value it goes on needs-you once. `off` enrolls no new cloud PR. Unset is `on`) |

Worker concurrency, the memory ceiling and the test worker cap are about the computer more than the
repo. Left `TODO` or absent, each falls back to the machine profile, `~/.config/desk/machine.md`
(`desk-env machine get autopilot-concurrency`, `memory-ceiling-gb`, `test-cap`), which `/desk-setup`
sizes from the detected hardware; a value set here wins. With no profile they behave as unset.
The profile's memory ceiling and worker cap are hard limits across every repo: a memory ceiling set
here above the profile's reads as the profile's, and a pass starts no worker once the workers running
in every repo's queue reach the profile's cap (a queue that cannot be read counts at its repo's cap),
or once their memory weights leave no room under the profile's memory ceiling for one more of its own.

## 3c. Harness rules written by setup

`/desk-setup` adds Claude Code `permissions` allow rules for your `yes` rows to **this repo's**
`<Primary repo root>/.claude/settings.local.json` (it must be gitignored; setup checks, and copies it into worktrees you create yourself, but
**never** into an autopilot worker's worktree: workers get their own rules built from §3), so a grant in one repo never reaches another. The always-on
deny rules for the `never` rows live in `~/.claude/settings.json`, because they only take capability
away. Setup records only rules it added (never ones you had), every row owning each, and any guard it
removed. Revoking any owning row removes the rule. Machine copy:
`~/.config/desk/repos/<slug>/harness-rules.json`, kept by `harness-rules.py`.

| Rule | List | Owning rows | Added |
|---|---|---|---|
| — | — | none yet | — |

---

## 4. Tracker, tools and team

Detected by setup from the repo, GitHub and Jira, then confirmed. `none` means this repo has no
such thing.

### Tracker

| Field | Value |
|---|---|
| Tracker | `TODO` (`jira` or `none`; with `none`, tickets are plain descriptions and the Jira steps are skipped) |
| Jira site | `TODO` (e.g. `yourteam.atlassian.net`) |
| Jira cloudId | `TODO` (for the Atlassian connector fallback) |
| Jira project | `TODO` (key and name, e.g. `KAN` "Voice PA"; issue types) |
| Ticket key pattern | `TODO` (a regex for this tracker's keys, e.g. `KAN-[0-9]+`; `none` with Tracker `none`) |
| Other work id patterns | `TODO` (regexes for ids work is also named by that are NOT tracker keys, one span each, e.g. planning-tool ids `P[0-9]+-M[0-9]+(-FIX)?-[0-9]+` or `BUG-[0-9]+(-[0-9]+)*`; or `none`. Such an id is accepted as a ticket, and its text comes from a ticket file the skill writes, never from Jira) |
| Workflow | `TODO` (the states in order, e.g. `To Do → In Progress → In Review → Done`) |
| In-progress state | `TODO` (what `jira-transition` moves to when work starts) |
| Review state | `TODO` (what it moves to when the PR is open; `none` to skip) |
| Done state | `TODO` (what `jira-close-own-merged` moves to) |
| Done when | `merge` (`merge` or `production`. At `merge` a ticket goes to Done state as its PR merges onto the default branch. At `production` the merge moves it to Review state, and a pass moves it to Done state once a deployment record shows the merge live on production; that needs §4 Production set, and without it the row reads as `merge`. A batch child merged into its base is never Done before its promotion PR merges) |
| Priority | `TODO` (built-in priority, or a custom field id and its values) |
| Other fields | `TODO` (e.g. a Figma URL field id; `desk-jira fields <filter>` resolves the rest) |
| Required fields | `TODO` (the fields each issue type must carry, one span per rule as `` `<Type>[, <Type>…]: <field id>[, <field id>…]` ``, e.g. `` `Epic, Story, Task, Bug: customfield_10208, customfield_10207` ``; or `none`. `desk-jira create` refuses a ticket missing one, and `edit` refuses clearing one. Include a field the team requires that Jira does not, a house rule a bot enforces after creation: desk reads this row, not Jira's, for created and drafted tickets alike) |
| Field defaults | `TODO` (what `desk-jira create` fills a §4 Required fields field with when the call leaves it out, one span per field as `` `<field id> = <value>` `` (a value as `field=value` takes it, so an option by its name) or `` `<field id> = from parent` `` (copied off the ticket's parent), e.g. `` `customfield_10209 = Tech Debt` `customfield_10211 = from parent` ``; or `none`. A required field with no default is refused before any call) |
| Size field | `TODO` (the size field's id, e.g. `customfield_10208`, or `none`. `desk-jira` refuses an XL on every type but Epic: split the ticket instead) |
| Priorities only you set | `TODO` (the top values of the §4 Priority field, one span each, e.g. `` `P0` `P1` ``; or `none`. A headless autopilot worker can never set them; an interactive session sets them only with `desk-jira … --approved "<your decision>"`, which is posted to the ticket) |
| Labels | `TODO` (labels the skills may apply, or `any`) |
| Ticketless PR label | `none` (the label the repo's PR-title gate takes in place of a ticket key, e.g. `no-jira`; or `none`. A PR desk opens with no ticket key in its title, such as a red-base repair, carries it from `gh pr create`, under §3 `pr-edit`, and the pass adds it to one red on a title gate for want of a key that lacks it, once per head; with `none`, a title gate red on a missing key is named as that in the pass's report. `gh pr create` adds the label just after the PR opens, so the gate must also run on `labeled`, as one that offers a waiver label does) |
| Person-step labels | `none` (labels that mark a ticket as a step only you take, one span each, e.g. `` `ben-step` `operator-task` ``; or `none`. Autopilot admits a ticket carrying one parked as your step, so no worker spawns on it, and a ticket it blocks is built now and merged only once it is Done) |
| Person-input labels | `none` (labels that mark a ticket as a step only you take whose output the build reads (a fixture, a recorded response, a key), one span each, e.g. `` `ben-input` ``; or `none`. Autopilot admits a ticket carrying one parked as your step, as Person-step labels does, but a ticket it blocks waits to be built until it is Done. A ticket carrying both is an input) |
| Priority proposal labels | `none` (patterns for a label proposing a new priority that a person promotes or rejects, one span each, its first group the value proposed, e.g. `` `lp-proposed-(p[0-9])` ``; or `none`. Triage records a ticket carrying one, or a description line asking a person to promote it to a value or reject it, and desk-needs-you lists it as one item that holds no work; the answer sets the §4 Priority field, takes the label off and comments on the ticket) |
| `desk-jira` set up? | `TODO` (`yes` / `no`; reads the email and token in this repo's credentials folder) |

### GitHub and CI

| Field | Value |
|---|---|
| Branch protection | `TODO` (as detected: required approvals, whether a standing `CHANGES_REQUESTED` blocks, whether the branch must be up to date; `none` if unprotected) |
| Required checks | `TODO` (the check names that must succeed to merge, one span each, exactly as GitHub shows them; from branch protection AND rulesets. `none` only when nothing is required, and then "Green" still requires every non-advisory check to pass) |
| Advisory checks | `TODO` (checks that may fail without blocking a merge, one span each, e.g. a check that is red on the default branch too; or `none`. Every other check that runs must pass: see "Green" above) |
| Merge extra checks | `none` (checks branch protection does not require that every desk merge path still waits for, so no session arms auto-merge while one is named, one span each, exactly as GitHub shows them, e.g. `` `Playwright e2e` ``; or `none`. On a PR's head, each must have reported and completed with success, its latest run counting: one not yet reported, still running or skipped (a run from while the PR was a draft) holds the merge, and a failed one is red. Never waived as a Known flaky check. Emptying the row undoes the wait) |
| Base checks | `none` (the checks a feature base, any branch a batch merges into other than §0 Default branch, runs on each push, one span each, exactly as GitHub shows them, e.g. `` `base tests / tests` `` for a workflow run on push to `feat/**` that calls the required one. None of them may be a Required check, so it cannot stand in for one on a PR. The merge driver reads a feature base red or green by these in place of the Required checks, and a feature base with no run of any of them on its head 30 minutes after the driver first read that head is one item for you, that the base has no CI. `none` reads a feature base by the Required checks, as on the default branch) |
| Known flaky checks | `TODO` (checks the merge driver may waive when they are the only red, each as `` `<check>: <glob> [<glob>…]` ``, the globs being every path whose change can make that check fail for real, e.g. `` `Run e2e tests: e2e/** playwright.config.ts` ``; or one test inside a check that also runs real tests, as `` `<check>: <test file> > <test name>` ``, e.g. `` `Integration: tests/orders.test.ts > retries a timed-out order` ``, waived only when every failure annotation of that check names a listed test by its file and its title (the test's name, or ending ` > <test name>`; a check with none is never waived), its file being its path; or `none`. A check is waived only once it is still red after the driver's two reruns, when the PR touches none of its globs, and never when it is a Required check (that would be a bypass). Each waiver is logged `WAIVED <check>`, with the test for a per-test item, and files a ticket under §3 `jira-create`. Unset waives nothing; a row that does not parse stops the driver) |
| State checks | `TODO` (checks that read the PR's state, its reviews, approvals or title, rather than its code, so a rerun fails them the same way, each as `` `<check>` `` or `` `<check>: <kind>` ``, the check named exactly as GitHub shows it; kind `verdict` for one that reads the desk-review verdict at the head, `approval` for one that reads a person's approval at the head, and none for any other, such as a title check or a gate that fails because one of these did, e.g. `` `🌿 Local Adversarial Code Review: verdict` `` `` `🔐 Review gate: approval` `` `` `🏁 CI gate` ``; or `none`. The merge driver never reruns one, and logs each with the error its run gave: a red `verdict` check goes to a review worker that posts a fresh review at the head, a red `approval` check is put to you as needing an approval from a human reviewer (one whose run started before the head's newest approval or clean verdict is first rerun once at that head, and one whose error line says no review or verdict is at the head is read as a `verdict` check), and the rest, red with neither of those beside them, are put to you as stuck. Kind `external <login>`, e.g. `` `🔐 Review gate: external agent-pullbot` ``, is for a gate that reads the review of an outside reviewer posting from its own account, such as a review bot: desk posts no review for it, a red one waits until that account has reviewed the head, then its open threads and its review text go to a fix worker as review feedback, under the usual fix tries, and the PR waits for its next review; desk never reruns it, so its workflow must run again when that account reviews (on `pull_request_review`). Leave that account out of Gate reviewers, which names the accounts whose desk-review verdicts count. Unset is desk-gate.yml's `` `desk-review verdict: verdict` `` `` `protected-path approval: approval` ``; a row that does not parse stops the driver) |
| Checks workers can't fix | `TODO` (checks that go red for a reason no worker can fix, each as `` `<check>: <what fixes it>` ``, e.g. `` `Flows image missing: build it: ensure-flows-image.sh` ``; or `none`. A ready batch PR red after the driver's two reruns, or in conflict with its base, goes back to a fix worker at most twice; a PR red only on one of these is never sent, and is put to you as stuck with what fixes it. Unset means a worker may try every check; a row that does not parse stops fix tries) |
| Check builds | `TODO` (checks a build on this computer clears, each as `` `<check>: <command>` ``, the check named exactly as GitHub shows it, e.g. `` `Flows image: ./scripts/ensure-flows-image.sh` ``; or `none`. Where §3 `ci-rerun` is `yes` and a draft batch PR's only red checks are named here, the pass runs the command once per head on this computer, from its own clean checkout of the default branch (never the ticket's worktree, so the PR's own scripts do not run), with the PR's head as `DESK_CHECK_HEAD` (its SHA) and `DESK_CHECK_TREE` (a clean checkout of it) for the command to build from, then re-runs those checks with `--failed`. The command must leave the default-branch checkout as it found it, so it installs and writes nothing there (build in or from `DESK_CHECK_TREE`): a file left there, ignored ones included, sends every later check build and live read to you until that checkout is clean; a command that fails, or a check still red after it, is put to you with the command's output. Out of draft, a PR red on one gets the same build once nothing a fix worker clears is red or no fix try is left, and a failed build goes to a worker on the PR first (a refused re-run, or a build that could not start, is put to you with the step); with `ci-rerun` not `yes`, it is put to you as stuck, with the command, and so is a draft red only on ones named here, saying it was not built for that reason. Never run inside a worker. Unset runs nothing) |
| Checks a format or codegen run fixes | `none` (each as `` `<check>: format` `` or `` `<check>: codegen` ``, the check named exactly as GitHub shows it, e.g. `` `Format: format` `Codegen drift: codegen` ``; or `none`. A red batch base whose every failing required check, or every failed job of a summary check, is named here gets §4 Format or §4 Codegen run on it by the pass, under §3b "Settle: format and codegen on a red base") |
| Live reads | `TODO` (commands that fetch one real response from a live API whose call needs a secret a worker is refused, each as `` `<name>: <command>` ``, the name letters, digits, `.`, `_` and `-` only, the command printing the response on stdout, e.g. `` `gateway-models: ./scripts/fetch-gateway-models.sh staging` ``; or `none`. A worker that needs that response parks naming the entry and nothing else but the steps it did not reach; the pass then runs the command once per head on this computer, with this computer's credentials, from a clean checkout of the default branch it keeps under `<state>/live-read-checkout`, fetched and brought to origin's default branch before each run: never the ticket's worktree, and never your own checkout. The park gives only the entry's name: the command runs as written here, with no argument added. Up to 1 MiB of what it printed is saved, mode 0644, to `<state>/fixtures/<ticket>/<name>.json` and the ticket requeued, whose next worker reads it there as an untrusted API response. A command that exits non-zero (with its last error line), prints more than 1 MiB, or finds that checkout unable to reach the default branch (a failed fetch, a file something wrote into it) is put to you, and nothing is requeued. The command must leave that checkout as it found it, so it installs and writes nothing there. Read-only calls, or a paid call (a POST to a model API) written with both its £ caps after the name, as `` `<name> [£0.10/call, £2/day]: <command>` ``: a worker parks naming it with its estimate, as `gateway-chat (est £0.03)`, and the pass runs it only when that estimate is within the per-call cap and today's logged spend on the entry plus the estimate is within the daily cap, logging each call it starts to `<repo state>/live-read-spend.jsonl`; a park with no estimate, over either cap, or a bracket without both caps is put to you, naming the estimate or the spend so far. Nothing that writes to a live system. Never run inside a worker. Unset runs nothing) |
| Host actions | `none` (the host action handlers a worker may ask the pass to run for it, one handler id per span, each one desk ships in its own code (`desk/bin/host-actions.mjs`): `compare-pass`, `replay` and `cpu-profile`, which run the ticket's committed head under the test lock with no key, and `gateway-broker`, which makes one AI Gateway chat call with the repo's test key (Secrets Manager `desk/gateway-test-key/<repo>`) for a park naming `{"model", "max_tokens", "purpose", "cents", "input"}` (purpose `record`, `refresh` or `live`; `input` the path of a JSON file the worker committed, holding the request's `{"messages": [...]}`, text only), refuses it unless `cents` covers its worst case at the model's listed price, and returns the response as the ticket's fixture; or `none`. This row only switches a handler on: it never holds command text, and an id desk does not ship, or an item that is anything but an id, is refused when config is read. A worker asks with a park naming the handler and its parameters as one JSON object, as `host action <id> {"name": "value"}`, and nothing else but the steps it did not reach; the pass checks each parameter against the handler's schema, runs the handler on this computer with no shell, from a fresh folder it owns, with only the binaries the handler names and desk's installed code, saves up to 1 MiB of what it printed to `<state>/fixtures/<ticket>/host-<id>-<head>.json`, given to the worker only while its branch is still at that head, and requeues the ticket. A refused request runs nothing and is logged, with the capability the handler's definition gives, to `<repo state>/host-actions/host-actions.jsonl`, and the park is put to you. A handler that makes a paid call with the repo's test key is checked first against the ticket and Smoke tier, then reserves its cost in the spend ledger, and only then is given the key, in that one call's environment: a production key, or a payments key that is not a test key, is refused. Never run inside a worker. Unset runs nothing) |
| Smoke tier | `none` (the model ids a paid host action call may use when its ticket names no model, one per span, as the provider names them, e.g. `` `anthropic/claude-haiku-5-5` ``; or `none`, which allows none. A ticket names its model with a `Model: <id>` line in its own text (never a comment), and a call may then use that model or one in this row. With no model named, a call outside this row is refused and its max_tokens is capped at 1024; a call's purpose is `record` or `refresh` (a fixture) or `live`, any other is refused, and a `live` call is refused, with a hint to replay the fixture, unless one of the ticket's acceptance criteria is about live behaviour. Evals, model comparisons, content generation, purchases, voice and Meet calls, and a provider with no priced run always ask you, whatever the budgets say. Unset allows none) |
| Pre-merge steps | `TODO` (steps a person takes before a PR can go green, each as `` `<check or step>: <the step>` ``, the check or the step in its job named exactly as the run shows it, e.g. `` `Check portal schema mirror: apply the PR's migrations to staging first` ``; or `none`. Name the step where its job runs several: an item named after the job is yours only when a failed step shares a word with the step it describes (or the run's steps cannot be read). A PR whose red check failed at one of these is never sent to a fix worker, and is put to you as stuck with the step. Unset names none; a row that does not parse stops fix tries) |
| Evidence workflow | `TODO` (the repo's own workflow that takes a PR's screenshots and writes them into its body in place of the `_drag <file>_` cells, as `` `<file>.yml` ``, e.g. `` `pr-evidence.yml` ``; or `none`. It must take one input, `pr`, the PR number, and run from the default branch. Where a draft batch PR is otherwise ready, its body still has `_drag <file>_` cells and it carries a fenced ```` ```evidence ```` block, the pass runs `gh workflow run <file>.yml --ref <default branch> -f pr=<n>` once per head and reads the body again at its next pass; cells still left after the run are put to you with its link. Unset or `none` runs nothing, and the cells are yours) |
| Worker workflows | `TODO` (workflows a worker may start on its own branch where §3 `worker-workflow-dispatch` is `yes`, each as `` `<file>.yml [-f <key>=<value>…]` ``, e.g. `` `e2e-manual.yml -f environment=staging -f suite=all` ``; or `none`. A value is a fixed literal, or `~<regex>` for any value the regex matches whole (`` `-f suite=~@[a-z-]+` ``; no spaces in it). A literal-only entry becomes one exact `gh workflow run <file>.yml --ref <the worker's branch> -f …` rule; every entry also runs through `dispatch.mjs` on the worker's branch, which refuses any input not listed, a changed literal and a value its regex does not match, so a worker can add no input and name no other workflow. The run uses the workflow file on that branch, which the worker can edit, so list only a workflow whose secrets a pushed branch may already reach; a span in another shape is skipped with a warning. Unset or `none` allows none) |
| Worker read-only repos | `none` (other repos a worker may read, each as `` `owner/name` ``, e.g. `` `acme/web` ``. Before starting a local worker the pass keeps a shallow clone of each at its default branch's head, under `~/.desk-autopilot/<slug>/ref/`, cloned the way this repo's origin is; a repo it cannot refresh parks the ticket, and one you delist is deleted. A worker can read the clone, and cannot edit it or run `git clone`. List only source a worker may already read) |
| Worker measuring commands | `none` (commands a worker may run to measure a read-only repo, each exact, e.g. `` `python3 scripts/measure_exclusions.py` `` or `` `tools: python3 measure.py` ``. Each becomes one exact rule: a worker can add no argument and run no other script. A script in this repo runs as the worker's branch holds it, as a test does. A compound command, or a `*`, is skipped with a warning) |
| Merge holds | `TODO` (paths a PR may touch only with a person merging it, each as `` `<glob>: <why>` ``, e.g. `` `backend/**: build and push Lambda images first (./scripts/build-lambda-images-local.sh)` ``; `<glob>#<key>` holds a JSON file only when that key changes, e.g. `` `package.json#scripts: changes the commands CI runs` ``; or `none`. An item may name the hold check desk ships that clears it, as `` `<glob>: <why>; desk checks: <handler id>` ``: where §3 `merge-hold-routine` is `yes` the merge driver runs it, then merges. An item carrying command text (`; desk runs: <command>`), or naming an id that is no hold check desk ships, is refused when config is read, and its path stays held for a person; /desk-update proposes the rewrite. /desk-setup proposes holds on CI, hooks and check config, each declinable. Otherwise autopilot and clearance never merge such a PR themselves; they report it with the hold's step. A hold whose reason is a code-owner approval is met where the base's CODEOWNERS gives every held file to §1's handle alone) |
| Incidental paths | `TODO` (globs a worker may change outside its triaged scope without it being reported, one span each, e.g. `` `pnpm-lock.yaml` `` `` `docs/**` ``; or `none`. Unset reads as the repo's lockfiles. Test files (`**/*.test.*`, `**/*.spec.*`, `test/**`, `tests/**`) are always incidental. Each autopilot pass lists the rest per ticket, and an idle batch gives the total; nothing parks on it) |
| Append-only paths | `none` (globs of files tickets only add to, such as a locale file each ticket adds its strings to, one span each, e.g. `` `messages/*.json` ``; or `none`. Two tickets that share only such files are not a collision, so autopilot runs them side by side; any other shared file still collides. Two appends can still conflict at merge, which the conflict repair handles. Unset reads as `none`; a row that is not a list of path globs reads as `none` too, and each autopilot pass names it) |
| Stale-check paths | `TODO` (globs of base files whose change since a PR's branch point means its checks ran without it, one span each, e.g. `` `pnpm-lock.yaml` `` `` `prisma/schema.prisma` ``; or `none`. For a repo whose Branch protection need not be up to date, where GitHub never reports a PR as BEHIND: before merging a green PR the merge driver diffs its merge base against the base, and where a listed path changed it updates the branch under §3 `pr-update-branch` (otherwise a person updates it) and merges only once green at the new head. Unset or `none` merges a green PR as it stands) |
| Merge method | `TODO` (`squash`, `merge` or `rebase`; what the skills pass to `gh pr merge`) |
| Repo merge settings | `TODO` (auto-merge allowed? `delete_branch_on_merge`?) |
| `gh` token scopes | `TODO` (needs `repo` and `workflow`) |
| Codex answers a real call? | `TODO` (`codex exec`, never `codex login status`) |
| Local review command | `TODO` (run before opening a PR and posted with `pr-self-review-comment`: `/desk-review`, a review skill the repo ships, `/code-review`; `none` to skip) |
| Clean review verdict | `TODO` (how the local review says clean: for `/desk-review`, `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0`; or the words a review states, e.g. `no findings`, read as clean only as the outcome of the latest review at the PR's head, which also states nothing deferred or carried) |
| Review account | `none` (the GitHub login desk posts its review verdicts from, where the repo's review gate counts only that login, as `` `<login>: <gh config directory>` ``, e.g. `` `agent-pullbot: ~/.config/gh-agent-pullbot` ``; sign it in once with `GH_CONFIG_DIR=<dir> gh auth login`. It needs write access to the repo. Workers post through `review-post.mjs`, which sets that directory itself, and the pass and the merge driver read its verdicts as your own. `none` posts from §1 GitHub handle) |
| Gate reviewers | `any` (the GitHub logins whose review verdicts a §4 State check of kind `verdict` counts, one span each, e.g. `` `agent-pullbot` ``, as the gate workflow lists them, such as a `PULLBOT_REVIEWERS` env list; or `any` where it counts any account, as a gate that filters on `author_association` does. Where it names logins, each pass's health checks compare it with the login desk posts verdicts from (§4 Review account, else your default `gh` login): on a mismatch they report one item for the repo, and no PR red only on such a check gets a review or fix try until it clears. Build workers still start. `any` or `none` checks nothing) |
| Review bar | `TODO` (`default` for desk-review's built-in bar, or the repo path of this repo's own, e.g. `docs/review-bar.md`) |
| Review domain experts | `TODO` (skills a `/desk-review` finder loads for matching paths, one span each as `` `<glob>: <skill>` ``, e.g. `` `apps/api/pricing/**: energy-trader` ``; or `none`. A repo with UI starts from the UI default, with its own paths: `` `**/*.{tsx,jsx,vue,svelte,css}: ui-designer` `` `` `**/*.{tsx,jsx,vue,svelte}: ux-designer` `` and `` `<message files, e.g. messages/**>: ux-copywriter` ``) |
| Project subagents sync | `TODO` (command a fresh worktree needs to link `.claude/agents`, or `none`) |
| AWS fallback watch home | `bigbenjoman/desk-skills` (the repo, as `` `owner/name` ``, whose workflow `aws-fallback-watch.yml` runs the AWS fallback watchdog and holds its `DESK_AWS_WATCHED_REPOS` variable, e.g. `` `acme/ops` `` for a repo in the watched org that calls desk-skills' watch. `desk-ci.mjs aws-fallback status` reads the watched repos and the watchdog's last run there. Unset reads `bigbenjoman/desk-skills`) |

### Toolchain

| Field | Value |
|---|---|
| Package manager | `TODO` (e.g. `pnpm`; name any that are forbidden) |
| Command prefix | `TODO` (what agent shells put in front, e.g. `mise exec --`, or `none`) |
| Install | `TODO` (e.g. `pnpm install --frozen-lockfile`) |
| Dev server | `TODO` (one span per app, e.g. `` `pnpm --filter frontend dev` `portal: pnpm dev` ``; say whether each honours `PORT` or hard-codes a port, since workers are given ports from §3b's port + 1 upwards) |
| Typecheck | `TODO` |
| Lint | `TODO` |
| Baseline checks | `TODO` (`on` or `off`; unset reads as `off`. On, an autopilot batch with a base records the base's Typecheck and Lint errors in the base worktree before a pass spawns, and again whenever the base has moved, and its workers check with `desk-env baseline typecheck` and `desk-env baseline lint`, which fail only on errors their branch adds, in any file, counted per file, rule and message. It reads tsc, ESLint's default format and mypy; other output runs the full check, and so does output with a task runner's prefix (turbo, `pnpm -r`), so give such a repo one item per package. CI and the pre-push hook still run the full checks, so a base with existing errors stays red there. `off`, or a batch with no base, runs the full Typecheck and Lint checks) |
| Unit tests | `TODO` (one span per suite, e.g. `` `pnpm turbo run test` `apps/api: uv run pytest` ``; note how to run one file. `with-lock.sh test` gives a Jest the item starts the test cap as `--maxWorkers`, through a package script or turbo too; where it cannot follow the script to Jest it sets `JEST_WORKER_CAP` instead, so have the repo's Jest config read it: `maxWorkers: process.env.JEST_WORKER_CAP ?? '50%'`, and under turbo 2's strict env mode list it in the task's `passThroughEnv`; `desk-env drift` names either missing as NOCAP) |
| Related tests | `TODO` (what an autopilot worker runs instead of a full suite: one span per suite in the Unit tests form, each taking the changed files as arguments and running the tests that import them, e.g. `` `pnpm vitest related --run --passWithNoTests` `pnpm jest --findRelatedTests --passWithNoTests` `` (`--passWithNoTests`, so a change no test imports passes); a Vitest or Jest item gets the changed files under its directory appended, any other item, e.g. `` `apps/api: uv run pytest --testmon` ``, picks its own affected set and runs as written; `desk-env test-scope` decides: each changed file goes to the items in the directory that holds it most closely, and that directory's Unit tests run in full when it has fewer Related tests items than Unit tests items, so a suite with no related form is never skipped, and a lockfile, root or test config, shared workspace package, deletion or rename runs every suite in full; or `none`, so workers always run the full suites) |
| Suite weight | `heavy` (`heavy`, or `light` where every Unit tests, Related tests and Integration tests item uses little memory, such as shell tests or a headless browser rather than a large Jest or Vitest run or a database-backed integration suite, since all three move: `with-lock.sh test` then takes a box-wide light lock of its own, as many runs at once as §3b "Light lock slots" allows (where unset, the machine profile's `light-lock-slots`, else one), instead of the test lock the heavy suites and typechecks share, so a long light suite neither holds nor waits behind another repo's batch. Typechecks keep the test lock. Unset reads as `heavy`. The repo's committed `.claude/settings.json` can carry it as `env.DESK_SUITE_WEIGHT`, which wins over this row on every machine, and `desk-env drift` flags a row that disagrees) |
| Test run deadline (minutes) | `45` (a whole number of minutes: how long one test, typecheck or lint run under `with-lock.sh` may run before the autopilot pass logs a TEST OVERRUN line for it and marks it overrun for the restart check. Nothing is stopped by it. Unset reads as `45`; raise it for a repo whose full suite takes longer) |
| E2E tests | `TODO` (or `none`) |
| Storybook | `TODO` (the command that builds the repo's Storybook as static files, `storybook build` and never `storybook dev`, in the Unit tests form, e.g. `` `apps/web: pnpm build-storybook` ``; workers run it exactly as written, under the browser lock, then compare each canvas board with its story (`desk-design compare`); or `none`) |
| Integration tests | `TODO` (database-backed suite, and whether it needs its own database; or `none`) |
| Acceptance specs | `TODO` (where an epic's acceptance specs live and the command that runs some of them, two spans: the directory, then the command with `{ids}` where the criterion ids go, e.g. `` `tests/acceptance/` `pnpm vitest run tests/acceptance -t "{ids}"` ``; or `none`. Set, it turns on autopilot feature mode for an epic run on a batch base: a spine child lands one spec per epic criterion before the other children start. `none` keeps every epic an ordinary batch) |
| Build | `TODO` |
| Format | `TODO` (commands that rewrite the repo's files to its formatter's style, one span each in the Build form, e.g. `` `pnpm prettier --write .` ``; run with no key in their environment; or `none`) |
| Codegen | `TODO` (commands that regenerate checked-in or ignored code, one span each in the Build form, e.g. `` `pnpm prisma generate` ``; workers may run exactly these, with no lock; or `none`) |
| Pre-push checks | `TODO` (what the committed pre-push hook runs on the pushed commit before it leaves, in order with generate steps first, one span each in the form Unit tests takes, e.g. `` `pnpm prisma generate` `pnpm lint` `pnpm typecheck` ``; an item equal to a Typecheck or Unit tests item takes the box-wide test lock and is skipped, with a warning, if the lock stays busy past the machine profile's `pre-push-lock-timeout-s` (60 with no profile); or `none` to push unchecked) |
| Local gate attestation | `none` (for a repo whose CI skips a suite a `desk/local-gate` commit status says passed: one span per command, `<suite> = [<dir>: ]<command>`, in the form Unit tests takes, e.g. `` `web = pnpm --filter web test` `python = apps/data/scripts/test-like-ci.sh` ``; a suite named by several spans counts only when all of them passed. A worker's run of exactly that command under `with-lock.sh` (nothing added but `--maxWorkers=<n>`), exiting 0 with the worktree unchanged, is recorded against the worktree's tree, and `push-retry.mjs` posts the suites the pushed head's tree passed as a `desk/local-gate` status before the branch push, only where the head contains the PR base's tip (`local-gate.mjs`). A run with path arguments, a related run, or one the test lock skipped is never recorded. `none` posts nothing) |
| Merged-tree check | `TODO` (a quick check any merged tree must pass that git cannot see, such as exactly one migration head and no repeated revision, one span each in the form Unit tests takes, e.g. `` `apps/api: uv run python scripts/check_alembic_heads.py` ``; it runs in a plain checkout with no database, env files or install, and is stopped after 5 minutes. A batch base's sync runs it after merging and before pushing, and a failure pushes nothing and goes to a base fix worker; fix tries that merge a base run it too. The merge driver runs it on each PR merged into its base's head before merging it, and a failure holds the PR for a fix worker. `none` pushes every clean merge, and the driver merges without it) |
| PR-description checks | `TODO` (the script CI runs on a PR's description, so it can run before the PR is opened or edited, e.g. `node scripts/check-pr-body.mjs`; desk-pr runs each span with the draft body's file path appended, so the script must accept one; or `none`) |
| Env files | `TODO` (the `.env*` files a new worktree needs copied from the primary checkout, one span each, e.g. `` `frontend/.env.local` `portal/.env.local` ``; or `none`) |
| Test sign-in | `TODO` (one span per app a worker signs in to for screenshots, in the Dev server form: the email of an existing user in that app's development auth instance who already holds the app's grant, e.g. `` `dev-user@example.test` `apps/portal/apps/web: portal-dev@example.test` ``; never a password, and never a production user. `<app dir>: none` for an app that needs no sign-in. Read with `desk-env cmds test-signin`; `desk-env drift --app <dir>` names an app with a Dev server item and none here. `none` where no app needs signing in to) |
| Test sign-in permissions | `TODO` (one span per app whose signed-in pages need a permission, in the Dev server form: the names its Test sign-in user must hold in its Clerk `public_metadata.services`, comma-separated, e.g. `` `apps/portal/apps/web: HELP_ARTICLES, ADMIN` ``. `desk-env drift --app <dir>` reads that user from Clerk with the CLERK_SECRET_KEY of the app's first Env files item that holds one, a development key (`sk_test_`) only, and names each permission it lacks. `none` where no app's pages need one) |

### Environments and services

| Field | Value |
|---|---|
| Local database | `TODO` (a local Postgres that per-ticket databases can be created in, as `` `postgres container <name>` ``, e.g. `` `postgres container voicepa-postgres-1` ``; or `none` when the app uses a hosted database such as Neon. `none` means workers get no database at all) |
| Database URL variable | `TODO` (every env var that holds a database URL or name, one span each, e.g. `` `DATABASE_URL` `DATABASE_URL_UNPOOLED` ``; or `none`. In a worker's worktree each one is repointed at its own per-ticket database or, when none was provisioned, blanked, so no worker can reach a shared, staging or production database. Where apps need databases of their own, name each app's directory, e.g. `` `STUDIA_WEB_DATABASE_URL` `apps/portal: DATABASE_URL` ``: each directory, and the root for unscoped items, gets its own per-ticket database, and an env file takes the variables of every app directory holding it, the deepest winning a name two apps share) |
| Database migrate | `TODO` (command that brings a fresh database up to schema, e.g. `pnpm db:migrate`; or `none`. With app directories on Database URL variable, each item runs against the database of the deepest app directory holding its own, e.g. `` `apps/portal/packages/db: prisma migrate deploy` ``) |
| Seed | `TODO` (command that loads local data into a fresh database, or `none`. With app directories on Database URL variable, worktree setup runs each app's after its migrate, matched the same way) |
| Preview database | `TODO` (how a PR that adds a migration gets a database of its own for its preview, so its evidence is not taken against a staging database that lacks the migration: one span per step, `` `<step>: <command>` ``, the steps `create`, `migrate`, `seed` (optional), `override`, `rebuild` and `delete`, a step taking several spans run in order. A command names the PR's branch as `{branch}`, the database branch named after it as `{db}` and the PR number as `{pr}`; anything else in braces is refused, and a shell `${…}` is the shell's. E.g. `` `create: neonctl branches create --name {db} --parent staging` `migrate: ./scripts/preview-db.sh migrate {db}` `seed: ./scripts/preview-db.sh seed {db}` `override: ./scripts/preview-env.sh set {branch} {db}` `rebuild: ./scripts/preview-env.sh redeploy {branch}` `delete: ./scripts/preview-env.sh unset {branch}` `delete: neonctl branches delete {db}` ``. `migrate` and `seed` run in the worker's worktree, so the PR's own migrations apply; `override` sets the variable for that preview branch only, never every preview, staging or production; `rebuild` returns once the preview serves the new build; `delete` runs from the main checkout once the PR merges or closes, so make it safe to run when a step was never reached. A worker runs it where §3 `worker-preview-db` is `yes`. `none` takes a migration PR's evidence as before) |
| Local services | `TODO` (search, mail catcher, queues, with ports, one span each starting with its docker compose service name, e.g. `` `typesense :8108` `mailpit :8025` ``; or `none`. §3 `worker-local-services` lets a worker start exactly these services) |
| Staging | `TODO` (one span per app, `` `<app>: <url>` ``, and how access is protected; or `none`) |
| Staging bypass token location | `TODO` (a file only you read, e.g. `~/.config/desk/repos/<slug>/vercel-staging-bypass`: the path, never the token) |
| Production | `TODO` (URL and how it is deployed; skills deploy it only through §4 Promotion command, on your go. Unless `none`, the daily post-merge watch records when each ticket's merge reached it, from successful GitHub deployment records on an environment named `Production` or `prod…`, which Vercel's GitHub integration writes too; with Staging set, likewise on an environment whose name holds `staging`. A workflow run with no deployment record counts for nothing) |
| Main deploys production | `TODO` (`yes` when a merge into §0 Default branch deploys production, `no` when it does not. The merge driver merges a green, clean-reviewed desk PR no ticket owns into the default branch only at `no`; at `yes`, or with the row unset, it raises one needs-you item for that PR and leaves the merge to you) |
| Dependabot merge | `none` (which Dependabot PRs the merge driver merges once green and clean-reviewed at their head, outside §4 Merge holds: `patch`, `minor` (patch and minor), or `none`. The bump is read from the PR title's "from X to Y"; a major bump, a grouped update or a title with no plain versions is never merged. Into the default branch where §4 Main deploys production is not `no`, it raises one needs-you ask per PR, merge or leave, and merges on merge) |
| Promotion ref | `TODO` (the ref production was last deployed from, e.g. `origin/production` (an `origin/` branch must be named `production`, `prod` or `release`); or `none`. At the day's last check-in the digest asks once whether to promote what merged to the default branch since it, with a staging-check page of those PRs. A follow step that needs production is listed only once this ref reaches its merge commit. Unset or `none`: no promotion question, and the digest says why; such a step is listed once its merge is on the default branch, saying production was not checked) |
| Promotion command | `TODO` (the command that promotes one commit to production, e.g. `` `./scripts/promote.sh {sha} {target}` ``, or `git push origin {sha}:production`; or `none`. `{sha}` is the full SHA you said go to and `{target}` the Promotion ref; with no `{sha}` the SHA goes last, as an argument. It runs from the repo root, or the directory an item names (`` `deploy: ./promote.sh` ``), only after your go on the standing item, and only while that SHA is still on the default branch and green) |
| Promotion: standing item | `TODO` (`on` or `off`; unset reads as `off`. At `on`, needs-you keeps one standing item while the default branch is ahead of the Promotion ref and green: "Promote: N PRs, oldest X h, main <sha>". Your go records the repo, that SHA, the Promotion ref as its target, who and when, then runs Promotion command for exactly that SHA; a SHA no longer on the default branch or no longer green is refused, and one item says why. The day's last check-in then asks no promotion question) |
| Vercel | `TODO` (team slug, then one span per project, `` `<app>: <project id>` ``; or `none`) |
| Slack channels | `TODO` (channels relevant to this repo, or `none`) |
| Check-out destination | `TODO` (where `/desk-checkout` drafts go: a Slack channel, a file path, or `none`) |

### Sentry

Where this repo's production errors are reported, for the investigator (§3 `sentry-read`,
`investigator-run`). With any row here unset or `none`, nothing reads Sentry. `desk-env sentry` says
what it read and why Sentry is off.

| Field | Value |
|---|---|
| Sentry org | `TODO` (the organization slug, as in `https://<org>.sentry.io`, e.g. `acme`; or `none`: this repo has no Sentry) |
| Sentry projects | `TODO` (project slugs, one span each, e.g. `` `voicepa-web` `voicepa-api` ``; or `none`) |
| Sentry environment | `TODO` (the environment issues are read from, e.g. `production`; or `none`) |
| Sentry token file | `TODO` (a file only you can read holding a Sentry auth token with the `event:read` scope alone, e.g. `~/.config/desk/repos/<slug>/sentry-token`: the path, never the token. A file that is missing, empty or readable by anyone else leaves Sentry off, and `desk-env sentry` says which. The token reaches curl only on stdin: `desk-env sentry api <path>` runs curl and hands it the token as a config on its stdin) |

### People, by role

If you are one of these people, setup writes `you`. A solo repo is `you` in most rows.

| Role | Currently | Confirmed |
|---|---|---|
| Code reviewer | `TODO` (name and GitHub handle, or `none`) | `TODO` |
| Infra and security owner | `TODO` (who is told about infra PRs and added to security PRs; the paths that count as infra) | `TODO` |
| Product owner | `TODO` (who decides product and scope) | `TODO` |
| Designer | `TODO` (or `none`) | `TODO` |
| QA filers | `TODO` (whose repro steps are observed, not alleged; or `none`) | `TODO` |
| Deletes tickets | `TODO` | `TODO` |
| No longer on the team | `none` | — |

### What review here consistently asks for

The house bar for this repo. Setup can mine it from recent review history; edit freely.

| Ask | Detail |
|---|---|
| `TODO` | `TODO` |

## 5. Conventions

House style for this repo. Setup proposes values from recent merged PRs and branches; confirm them.

| Field | Value |
|---|---|
| Branch names | `TODO` (e.g. `<type>/<TICKET>-short-slug`: `fix/` bug, `feat/` feature, `chore/` other) |
| PR title | `TODO` (e.g. conventional commits `type(scope): <TICKET> description`; whether CI checks it) |
| AI attribution | `TODO` (`forbidden`: no `Co-Authored-By: Claude`, "Generated with Claude Code" or robot emoji in commits, PR bodies, Jira and replies, enforced by the hook in this repo only; or `allowed`) |
| PR body | `TODO` (sections, e.g. intro · `### Changes` · `### Testing` · optional `### Before / after`) |
| PR lifecycle | `TODO` (e.g. draft → local review until clean → post the sweep → undraft → merge on green) |
| Batches | serial to the merge: each PR merges as soon as it is green; a ticket sharing files starts once its predecessor merges |
| Ticket format | `TODO` (`default`: desk-jira's `references/ticket-template.md`, one layout each for Story and Task, Bug, Epic and Subtask; or the repo's own sections per issue type, which carry the template's substance under their headings) |
| Ticket comment | root cause in one sentence, fix in one sentence, PR link; skip it if a comment already carries the link |
| Code comments | `TODO` (e.g. default none; at most one short line) |
| User-facing copy you write | `TODO` (e.g. copy supplied by design or product ships verbatim) |
| Breakpoints | `TODO` (viewport widths in px every design is shown and captured at, one span each, ascending: the default `390` `768` `1024` `1280` `1440` merged with the widths the repo's own code uses; or `none` for a repo with no UI) |
| Themes | `TODO` (the themes every screen is captured in, one span each, e.g. `light` `dark`; or `none` for a repo with one look or no UI) |
| Design system | `TODO` (the files that define the design system, one span each, repo-relative: token files, theme files, the Tailwind config, a `DESIGN.md`, e.g. `` `src/styles/tokens.css` `tailwind.config.ts` `DESIGN.md` ``; or `none`) |
| Messages to colleagues | plain, direct, no filler: the fact, then the ask. Always a draft |
| Decisions put to you | one `AskUserQuestion` carousel, recommended option first and labelled, trade-off on each option |
| Vercel env vars | `TODO` (how to set them in this repo, or `none`) |
| Repo instructions | `TODO` (files the agent must also follow, e.g. `CLAUDE.md`, `AGENTS.md`; they win over this file on anything they cover) |
