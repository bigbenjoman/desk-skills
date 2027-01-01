# Configuring a repo

> Part of the [desk-skills docs](README.md). Back to the [main README](../../README.md).

Each repo gets its own config: tracker, people, commands, checks, conventions and permissions. This page covers `/desk-setup`, the config file, and changing things later.

## Setting up a repo

Run `/desk-setup` from inside the repo (any worktree of it works). Have ready:

- **A Jira API token**, if the repo uses Jira (<https://id.atlassian.com/manage-profile/security/api-tokens>).
  You write it to a file yourself when setup asks (the exact commands are below); setup never asks
  you to paste it into the chat.
- **Who reviews and owns what** in this repo, if it isn't just you.

What setup does, in order:

| Step | What happens | Your part |
|---|---|---|
| 0. Which repo | Says which repo it is configuring and where the config will live. Offers to start from another configured repo's answers. | Pick a starting repo, or start fresh |
| 1. Detect | Reads the repo and GitHub: default branch, required checks (branch protection **and** rulesets), merge method, lockfiles and scripts (Python under `apps/*` too), env files (names only), recent branch and PR-title conventions, Jira project and workflow states, checks that fail on most PRs. | Correct anything wrong, one table per section |
| 2. Permissions | One question per capability, four at a time, each with a recommended answer and what it unlocks and exposes. | Answer every row; anything unanswered is `no` |
| 3. Connectors | Checks that the tools a granted row needs are present (Atlassian, Slack, Figma, Vercel, Playwright). Never calls them. | Connect any that are missing |
| 4. Harness rules | Adds the always-on deny rules to `~/.claude/settings.json`, then offers allow rules for your `yes` rows, written **only** to this repo's `.claude/settings.local.json` (refused unless git ignores it). | Approve the plan |
| 4b. Plugins | Works out from the repo's own files which installed plugins it does not need, and switches those off for this repo only. | Confirm the list |
| 5. Write | Writes the config and prints every row back. | Check the summary |

Re-running `/desk-setup` in a configured repo changes only what you ask to change. Its other forms
are listed under [This machine and this repo](skills.md#this-machine-and-this-repo).

## Jira login, per repo

Each repo's Jira login lives beside its config, so two repos can use two Atlassian sites or two
accounts. Setup prints these with the real folder filled in; you run them yourself:

```bash
d="$(desk-jira where --dir)"; mkdir -p "$d" && chmod 700 "$d"
printf %s you@example.com > "$d/jira-email" && chmod 600 "$d/jira-email"
printf %s '<api token>' > "$d/atlassian-token" && chmod 600 "$d/atlassian-token"
desk-jira where && desk-jira whoami      # shows the site, project and login it resolved
```

A repo with no Jira sets §4 Tracker to `none`; the ticket skills then work from a GitHub issue or a
plain description, and every Jira step is skipped.

## The config file

```
~/.config/desk/repos/
  bigbenjoman__voicepa/
    config.md            everything desk knows about this repo, and what it may do here
    jira-email           your Atlassian login for this repo's Jira site (chmod 600)
    atlassian-token      an API token for it (chmod 600)
    harness-rules.json   the Claude Code permission rules setup added for this repo
  bigbenjoman__forewatt/
    ...
```

- **One folder per repo**, named from `git remote get-url origin` (`owner__name`, lower-case). Every
  worktree of a repo finds the same config. `desk-env where` shows which one applies where you are.
- **Nothing lives in the repo**, so nothing reaches git. The only file desk writes inside a repo is
  `.claude/settings.local.json` (your allow rules), and only when git ignores it.
- **A skill run in a repo with no config stops** and offers `/desk-setup`.

What each section holds (template and full rules: [`desk-config.md`](../../desk-config.md)):

| Section | Holds |
|---|---|
| §0 This repo | GitHub repo, default branch, a one-line description |
| §1 Who you are | name, GitHub handle, Jira email and account, git author, all per repo |
| §2 Paths | main checkout, worktrees, handoff and backup folders |
| §3 Permissions | the allowlist: every capability `yes`, `ask` or `no`, answered by you |
| §3b Cost and autonomy | budgets, concurrency, memory gates, dev-server port |
| §4 Tracker, tools and team | Jira (or `none`), work id patterns, required and advisory checks, merge holds, merge method, local review command, review bar, review domain experts, clean review verdict, toolchain commands, databases, staging, Vercel, Slack, check-out destination, people by role |
| §5 Conventions | branch and PR title format, PR body, AI attribution, ticket format, the repo's own instruction files |

## How values are written

Setup writes these for you; this is what to know when you read or edit the file by hand.

| Rule | Example |
|---|---|
| The value is what is in backticks; words outside them are notes | `` | Merge method | `squash` (all 20 recent PRs) | `` |
| A list has **one backtick span per item**, never comma-separated, so a name may contain a comma | `` | Required checks | `Lint, Type Check & Build` `Verify script sign-off` | `` |
| A command may name the folder it runs in, relative to the repo root. Never write `cd dir && …` | `` | Unit tests | `pnpm turbo run test` `backend: uv run pytest` | `` |
| `none` means the repo does not have that thing; the step is skipped and said so | `` | Staging | `none` | `` |
| `TODO` means not answered yet; a skill stops and asks rather than guess. In §3 it means `no` | `` | Designer | `TODO` | `` |
| §3 permissions are `yes` (standing), `ask` (ask each time) or `no` | `` | `pr-merge-green` | … | `ask` | `` |
| A merge hold is `<glob>: <why>`, or `<glob>#<key>: <why>` to hold a JSON file only when that key changes; a PR into the default branch touching it is left for you to merge, unless the hold names a hold check desk ships (`<why>; desk checks: <handler id>`) and §3 `merge-hold-routine` is `yes`, when the merge driver runs it and merges; an item carrying command text (`; desk runs: <command>`) is refused and stays held for you | `` | Merge holds | `backend/**: build and push the Lambda images first` | `` |

"Green" means one thing everywhere: every required check succeeded on the exact commit (skipped
does not count), nothing else failed or is still running unless it is listed as advisory, and at
least one check succeeded. Merges are pinned to that commit.

## How the same rows differ between repos

The point of per-repo config, with examples of what setup found in real repos:

| Row | A pnpm monorepo on Vercel with Neon | A Python-first repo | A repo with no branch protection |
|---|---|---|---|
| §4 Tracker / Ticket key pattern | `jira` / `VPL-[0-9]+` | `jira` / `FW-[0-9]+` (keys in PR titles only) | `none` / `none` |
| §4 Other work id patterns | `P[0-9]+-M[0-9]+(-FIX)?-[0-9]+` | `none` (keyless branches are slugs) | `none` |
| §4 Required checks | `Verify script sign-off` `Lint, Type Check & Build` | `web-test` | `none` |
| §4 Advisory checks | `none` | `none` | `Lint code` `Run e2e tests` (red on every PR) |
| §4 Merge holds | `backend/**: build and push the Lambda images first` | `none` | `none` |
| §4 Dependabot merge | `patch` (Main deploys production `yes`: each one waits on your tap) | `none` | `minor` |
| §4 Unit tests | `pnpm turbo run test` | `apps/api: uv run pytest` `pnpm turbo run test` | `apps/api: uv run pytest` |
| §4 Local database | `none` (hosted Neon: workers get no database) | `none` (`apps/api/.env` points at production: blanked for workers) | `postgres container supastarter-postgres` |
| §5 AI attribution | `allowed` (commits carry Co-Authored-By) | `allowed` | `allowed` |

A repo whose history must stay free of AI attribution sets §5 AI attribution to `forbidden`; the
hook then refuses Claude trailers in that repo only, and autopilot workers there are not told to add one.

## Checking a repo's setup

```bash
desk-env where                   # which repo and config apply here; EXISTS=yes once set up
desk-env show [rules 3 5]        # the config's rules for the agent, headings and tables (never §3c)
desk-env show --rows name tracker   # only the named rows, one line each, UNSET where unset
desk-env get required-checks     # read any row by its id (desk-env ids lists them all)
desk-env list required-checks    # every item of a list row, one per line
desk-jira where                  # the Jira site, project and login this repo resolves to
```

## A second Claude login

desk runs every repo's work on this computer's default Claude login, unless a repo is pinned to
another. To add a login from the command line:

1. `CLAUDE_CONFIG_DIR=~/.claude-logins/<name> claude`, then `/login` with the other account, and quit.
2. `desk-env logins check` lists it with its account and plan once it is signed in.
3. `desk-env logins default claude <name>` makes it the default for every repo here, or
   `desk-env subscription set <repo> coding <n>` pins one repo to it, `<n>` being its number in
   `desk-env subscription list`. For a repo whose workers run in the cloud, the switch prints the one-time command
   a login that has not yet trusted the repo's checkout needs; until it is run, that repo's cloud
   tickets run on this computer. `desk-env logins check` lists, per login, the repos it has not trusted.

desk-q does the same in view 6: press `a` to add a login, then choose the default there.

## Subscriptions, numbered, with a coding and a reviews role

`desk-env subscription list` numbers every Claude, Codex and OpenCode Go subscription from 1, in the
order of `~/.config/desk/subscriptions.md`; a new one is numbered after the last, so no number moves.
One subscription is the coding default (the Claude default, or an OpenCode Go subscription made the
coding default) and one the reviews default (the Codex default, or a Claude or OpenCode Go
subscription made the reviews default), and a repo can be pinned to another for either role:

```bash
desk-env subscription default coding 3          # a Claude or OpenCode Go subscription; the previous default loses it
desk-env subscription default reviews 5         # any subscription; a Claude login stays the coding default if it was
desk-env subscription set studia-web coding 1   # pin one repo; `default` removes the pin
desk-env subscription add opencode-go work-kimi # prints the key file it reads
desk-env subscription models 6                  # the models OpenCode offers, benched or not
desk-env subscription model 6 opencode-go/kimi-k3.1-pro   # a benched model only
desk-env subscription plan 6 "Go Plus"          # a plan the newest bench report's plan table names; sets its allowance
desk-env subscription account 6 you@example.com # OpenCode gives a Go key no email or plan, so you record them
desk-env subscription remove 8                  # its folder or key file is kept, and not read again
desk-env subscription owner 2 work              # whose a Claude account is, work or personal (- for none)
desk-env subscription add vercel-token-pass studia ~/.config/desk/vercel-token-pass.key   # checked with Vercel first
desk-env subscription models 9                  # Token Pass's featured models
desk-env subscription model 9 zai/glm-5.3       # one of them
```

A Claude subscription's owner is its account's, so every folder signed in to one account shows the
same owner. The machine profile's `login-owners` row says which owners this computer's repos may draw
on, and until when: `desk-env machine set login-owners='owner=work owners=work,personal until=2027-01-04'`
pools both owners until that day, and from it permits only this computer's own (`owner=`). A
subscription with no owner is never permitted, and while the row is set needs-you names each one.
`desk-env subscription list` and desk-q's Usage show each owner beside its account, and desk-q says
when the pooling has ended. desk shows the rule only: it never picks a login by it.

A Vercel AI Gateway Token Pass subscription is a Token Pass-scoped AI Gateway key (make one with
`vercel ai-gateway api-keys create --token-pass`). `add` takes it only once Vercel does: a key Vercel
answers 401 is refused as not valid, a team with no active Token Pass is refused, and so is a standard
AI Gateway key, found by one one-token request for a model Token Pass does not serve, which a scoped
key is refused at no cost. `subscription list` shows each one's credit as Vercel's credits read gives
it now, dollars left of the grant and the reset day, or `credit unknown` while Vercel cannot read the
balance (never `$0`), and the daily quota snapshot records the same. Its models are Token Pass's
featured ones, benched or not. Vercel gives its key no email either: with a `shared-accounts` entry
another computer owns, record its account (`desk-env subscription account 9 you@example.com`), as desk
starts nothing on an account it cannot tell from that one. A worker starts on it only for a model the repo's config §3
`vercel-token-pass` row names (`<model> <region> zero-retention`); with the row `no` or unset, no repo
content is sent to it. With the credit used up or under $5, new tickets of a repo pinned to it wait for
the reset day, or, with `desk-env subscription fallback` on, start on the first provider in that order
that can take them, on its configured subscription and model, until the credit is back. Codex is passed
over where config §3 `codex-review` is not `yes`. A ticket that started on OpenCode Go finishes there,
its handoffs, fix tries and resumes included; one that started on Codex runs its later sessions on Token
Pass, once that has credit. No other pin moves.

Until desk can code on Codex, that choice is refused, as is a subscription that is off or signed out,
and an OpenCode Go subscription with no model or no key.

A review runs on the repo's reviews subscription, and only there. On a Claude login its finder and
refuter calls are `claude -p` with read-only tools (Read, Grep, Glob) under that login's folder, at
`opus` and the efforts config §3b Codex review gives each role; on an OpenCode Go subscription they are
`claude -p` on OpenCode's endpoint with that subscription's model and its own key, its spend on that
subscription's ledger. A reviewer that cannot start (off, signed out, at its limit, a key OpenCode refuses,
no model, a Fable model) makes the review wait: desk reviews the PR on no other subscription, Codex included. A
call that reports another model than the one asked for, or none, counts as failed. The verdict
records the reviewer's vendor, so a Claude reviewer's verdict reads `same-vendor`.

Where a Codex login drops the model config §3b Codex review names, the review's Codex calls run on another
the login serves: the row's Recommended model, else one of the same family, else the other role's, else the
catalog's first. The verdict names the swap, and needs-you lists it once so you can set the row. Where none
can stand in, or Codex did not read the diff for any other reason, a clean review does not merge its PR
while §3 `codex-review` is `yes` and the reviews subscription is a Codex one: the pass sends the head for
review again once a Codex model can run, at most twice, and then it is yours.
`AUTOPILOT_ALLOW_NO_CODEX=1` accepts such reviews.

The next worker a pass starts for a repo runs on its coding subscription: a Claude login, or, on an
OpenCode Go subscription, claude on OpenCode's endpoint with that subscription's model and its own key
file, behind the proxy that alone reads the key. The model needs a bench result, not a pass of the
levers acceptance gate. When the default or a pin changes, a ticket already under way stays on the Claude
or OpenCode Go subscription it started on: its running worker, a resume, a handoff and a fix try. If that
subscription has since been removed, set off or disallowed for the repo, the ticket's next session does not
start, and the reason names it. In a repo pinned to Token Pass, only a ticket that started on another
API-key subscription stays there; any other's next new session takes the pin. A start a pass planned just before the change stays queued, and the next
pass makes it on the new default. While an OpenCode Go subscription is at one of its own
limits, the repo's new work waits for its reset; while its key is refused or missing, nothing new
starts and the pass says why. Neither moves the work to another subscription, and no cloud session
runs on OpenCode Go, so that repo's cloud-eligible tickets run on this computer.

The desk app's Models screen lists the scored models these subscriptions offer. Once a day the
supervisor asks each tool for its own model list, which spends no model turn, and matches it to the
imported scores by exact name (`models-routes.mjs`). `node ~/.claude/desk/bin/models-routes.mjs build`
does it now, and names each listed model with no match and each list it could not read. A model whose
list has not been read for two days stops counting as one you can run. None of this changes which model
or subscription a worker uses.

The same daily run reads Artificial Analysis's free list of models: each one's creator, release date,
general scores, list prices and speeds. It needs two things from you:

- **A key**, on one line of `~/.config/desk/artificial-analysis-key`, readable by you only
  (`chmod 600 ~/.config/desk/artificial-analysis-key`). Desk sends it only to Artificial Analysis and never
  prints it.
- **The terms you use the list under**, in
  `~/.desk-autopilot/usage/models/v1/<owner>/sources.json`:

  ```json
  { "v": 1, "sources": [{ "id": "artificial-analysis", "url": "https://artificialanalysis.ai/api/v2/language/models/free", "licence": "<its terms>", "attribution": "<its credit>", "rights_until": null }] }
  ```

Without either, nothing is sent, and the supervisor's log says what is missing. To read it now, run
`node ~/.claude/desk/bin/models-catalogue.mjs refresh artificial-analysis --owner <owner>`. A read that
fails leaves the last good copy in force. `/desk-needs-you` lists each model that is new to the list
under `For your information`, and says there when the coding scores were read 7 days ago or more, since
the free list does not carry those.

The daily run then reads Arena's coding scores from its public dataset on Hugging Face
(`models-arena.mjs`), which needs no key. The Models screen's 8 local agents view shows each score, with
the range it is within, beside the coding index. They are for information: no rank and no verdict goes by
them. A score is given only to a model whose name matches exactly, leaving out the effort Arena puts after
it, and the supervisor's log lists every name that matched none. An open model only Artificial Analysis's
list holds is listed in that view too. Desk uses the scores under the dataset's own licence, CC BY 4.0. An
entry of your own for `arena-coding` in `sources.json` replaces that, and one with an empty `licence` stops
the read; its `url` is the one `models-arena.mjs` gives. To read them now, run
`node ~/.claude/desk/bin/models-catalogue.mjs refresh arena-coding --owner <owner>`.

Once a week the supervisor looks for coding scores in Common Crawl's public archive, in its newest copy
of Artificial Analysis's page (`models-archive.mjs`). It asks Common Crawl only, never Artificial
Analysis, and spends no model turn. A copy is weeks old: its scores are dated by the day it was archived
and stay out of the ranking while later ones are in force. It needs the usage terms and attribution
recorded with the scores you imported. `node ~/.claude/desk/bin/models-archive.mjs take` looks now, and
names each model it left out and what to add to take it.

The free list does not give what a general task costs or how long it takes. Save a reading of those by hand,
in the format the top of `models-scores.mjs` gives, and run
`node ~/.claude/desk/bin/models-scores.mjs refresh-general <reading.json> --date <YYYY-MM-DD> --owner <owner>`.
The coding scores and the ranking never go by it, and the Models screen does not show it yet.

A repo's pins live in the file's Repos table:
`subscription list` (or `set`) moves a repo's config §3b Subscription pin there while the table has no
row for it, a repo set up later included, and from then on that row alone decides it.

## Changing things

- **A permission:** `/desk-setup permissions` in the repo. Revoking also removes the allow rules
  setup added there, and leaves any rules you wrote yourself.
- **Any other value:** re-run `/desk-setup` and say what to change, or edit the config file
  directly (`desk-env where` prints its path) following [How values are written](#how-values-are-written).
- **Every configured repo:** `/desk-setup list`.
- **Behaviour:** change it in this repo rather than in your installed copy; `install.sh` backs up
  local edits before replacing them. [`docs/porting-contract.md`](../porting-contract.md) has the
  rules that keep the skills generic, and [`docs/review-2026-09-27.md`](../review-2026-09-27.md)
  the adversarial review they were hardened against.
