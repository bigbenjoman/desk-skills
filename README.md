<div align="center">

<img src="docs/brand/desk-skills-icon-128.png" alt="desk-skills icon: a monitor on a desk with a prompt on screen" width="96" height="96">

# desk-skills

**From ticket to merged PR, on its own, inside the rules you set for each repo.**

[![tests](https://github.com/bigbenjoman/desk-skills/actions/workflows/tests.yml/badge.svg)](https://github.com/bigbenjoman/desk-skills/actions/workflows/tests.yml)
![platforms](https://img.shields.io/badge/runs%20on-macOS%20%C2%B7%20Linux%20%C2%B7%20WSL-1E2A4A)
![Claude Code](https://img.shields.io/badge/built%20for-Claude%20Code-FF8A3D)

</div>

desk-skills is a set of Claude Code skills for people who work tickets in git repos. They triage a
ticket, build it, review it and fix what the review finds, open the PR with screenshots, and, where
you allow it, merge it once it is green and move the ticket on. Hand it one ticket or a whole epic.
It runs on macOS, Linux and WSL, and needs Claude Code, `git`, `gh`, `node`, `python3`, `jq` and
`curl`.

```mermaid
flowchart LR
    T([Ticket]) --> S{{"/desk-ticket<br/>or /desk-autopilot"}}
    S --> R[Review<br/>desk-review]
    R --> P[PR<br/>body, screenshots]
    P --> M[Merge<br/>green at that commit]
    M --> C([Ticket closed])
    S -. needs a person .-> N[[/desk-needs-you]]
```

[Quick start](#quick-start) ·
[How it works](#how-it-works) ·
[Autopilot](#autopilot) ·
[desk-q](#desk-q) ·
[desk-ci](#desk-ci) ·
[The config file](#the-config-file) ·
[The skills](#the-skills) ·
[Commands](#commands-on-your-path) ·
[Docs](docs/guide/README.md)

## Quick start

You need [Claude Code](https://claude.com/claude-code) (its installer:
`curl -fsSL https://claude.ai/install.sh | bash`), `git`, `gh`, Node 24 or newer, `python3`, `jq` and
`curl`. On macOS: run `xcode-select --install` (for `git` and `python3`), install
[Homebrew](https://brew.sh), then `brew install gh node jq`. [Codex](https://github.com/openai/codex)
is optional, for cross-vendor review.

```bash
gh auth login -h github.com -s repo,workflow   # desk needs these scopes
gh repo clone bigbenjoman/desk-skills ~/desk-skills
cd ~/desk-skills && ./install.sh     # once per computer; asks before it touches your settings
```

The install takes a few minutes. Without asking, it writes desk's skills and scripts (commands go in
`~/.local/bin`), downloads Playwright and Chromium (a few hundred MB), and on macOS loads two launchd
jobs (the desk app's server on `127.0.0.1:4823`, and its terminal daemon) and builds and opens
`~/Applications/Desk.app`. It asks before changing `~/.claude/settings.json`, registering hooks or
installing plugins.

1. **Restart Claude Code** so it loads the skills, plugins and the hooks you accepted.
2. **`cd` into a repo and run `/desk-setup`.** It works out what it can from the repo and GitHub, you
   confirm it, then it asks each permission for that repo, one question at a time.
3. **Do step 2 in each repo you want desk in.** From the second repo on, setup can start from an
   earlier repo's answers, and you confirm each one.
4. **Before a repo's first autopilot batch**, run the [preflight](docs/guide/autopilot.md#the-preflight)
   once. It proves the worker sandbox on your computer.

Then:

```text
/desk-ticket ABC-123                    one ticket, from triage to merged PR
/desk-autopilot ABC-1 ABC-2 ABC-3       a batch, one worker per ticket
/desk-autopilot ABC-900                 an epic: its open children, on its own feature branch
/desk-needs-you                         answer everything waiting on you, in every repo
```

No Jira? A "ticket" can also be a GitHub issue (`#42` or its URL), a work id you list in setup, or a
plain sentence: `/desk-ticket "the export button is greyed out for admins"`.

`./install.sh --check` names any missing tool and changes nothing; it exits 1 when a required one is
missing. To update, run `/desk-update`, or
`cd ~/desk-skills && git switch main && git pull --ff-only && ./install.sh` and restart Claude Code.
Repo configs are kept. More in [Install and update](docs/guide/install.md).

## Why desk

Coding agents can write a fix. Getting it **merged** takes more steps: a self-review, a PR body, CI,
review comments, a branch that fell behind, then the ticket left in the wrong column. desk runs all of
them in a fixed order, and it stops to ask only when a person really has to decide.

- **Whole tickets, not just diffs.** One command reads the ticket and takes it all the way: triage,
  build, self-review, screenshots, PR, CI, merge, ticket transition.
- **Batches that run while you are away.** `/desk-autopilot` gives each ticket its own headless worker,
  worktree and port (and its own database where the repo has a local one), and orders the batch so
  tickets don't collide.
- **Reviews that try to prove themselves wrong.** `/desk-review` sends specialist finders over the diff,
  has the other vendor (Claude or Codex) try to refute each finding, and checks the change against its
  ticket in both directions. Only P0 to P2 findings make the report.
- **Each repo has its own rules.** Every repo has its own tracker, people, commands, required checks,
  conventions and permissions. desk's config for each repo lives outside the repo, never in git.
- **Permissions you answer once.** Every capability (push, open a PR, merge, comment on Jira, read
  Slack…) is `yes`, `ask` or `no`, per repo. Anything at `ask` is asked each time; `no` is never done.
- **"Green" means green.** Every required check passed on the exact commit, nothing else failed, and
  the merge is pinned to that commit. A skipped check doesn't count.
- **One place to answer.** Anything that needs you, from every repo, lands in `/desk-needs-you`: four
  questions at a time, each with a recommendation.

## How it works

`/desk-ticket` runs the same pipeline on every ticket. It sends the work down the smallest lane that
can solve it, and always finishes with the same tail.

```mermaid
flowchart TB
    T([Ticket]) --> TR[Triage<br/>read ticket, size, lane]
    TR --> B[Build<br/>branch, worktree when needed]
    B --> SR[Self-review<br/>desk-review, up to 3 rounds]
    SR --> PR[Open PR<br/>body, screenshots]
    PR --> CI{Green at<br/>this commit?}
    CI -- no --> FX[Fix and push] --> CI
    CI -- yes --> M[Merge<br/>pinned to that commit]
    M --> J([Ticket moved on])
    TR -. product or design call .-> NY[[Needs you]]
    SR -. fix outgrows the ticket .-> NY
```

Anything with consequences, such as a product or design call or a fix that grows beyond the
ticket, stops and asks instead of guessing. Merging happens only where you allowed it in that repo.
The recommended setup leaves merging to you, and reports PRs that are ready instead.

### Reviews that argue with themselves

```mermaid
flowchart LR
    D[Diff] --> F1[Lena<br/>code review]
    D --> F2[Nadia, Theo, Mira,<br/>Jim, Suki<br/>by path]
    D --> F3[desk-kiss<br/>should this be smaller?]
    D --> F4[Codex<br/>reads the diff cold]
    D --> BEA[Bea checks the diff<br/>against the ticket, both ways]
    F1 & F2 & F3 & F4 --> R[Cross-vendor refutation<br/>each finding argued<br/>by the other vendor]
    R --> V[Verdict<br/>P0, P1, P2 only]
    BEA --> V
    V --> G[desk-gate check<br/>can require it]
```

Specialist finders run read-only, routed by the paths the diff touches, while Codex reads the diff
cold and Bea checks it against the ticket. A finding has to survive a refutation from the other
vendor before it is reported as confirmed; one no refuter could answer is reported as unrefuted. Where the repo allows it, the verdict is posted as one `COMMENTED`
review with a machine-readable line that a required check (`desk-gate.yml`) can read. desk-review
never approves or blocks a PR itself. To use it where desk is not installed, see
[desk-review as a plugin](docs/guide/review-plugin.md).

<details>
<summary><b>See a real desk-review verdict and desk-pr body</b> (from <a href="https://github.com/bigbenjoman/desk-skills/pull/1433">PR #1433</a> in this repo)</summary>
<br>

<img src="docs/images/desk-review-verdict.png" alt="A desk-review comment: round 2 found no P0, P1 or P2 findings; round 1's two P0s and a requirement gap were fixed; three Codex findings were rejected after refutation" width="760">

<img src="docs/images/desk-pr-body.png" alt="A PR body written by desk-pr with a summary, a Closes line, a Changes list and Testing bullets" width="760">

</details>

## Autopilot

**What it does.** Runs a batch of tickets, or an epic's open children, with one headless worker per
ticket, each in its own worktree and port, and merges each PR as it goes green where you allowed it.

**Start it.** `/desk-autopilot ABC-1005 ABC-1008 ABC-763`, or `/desk-autopilot ABC-900` for an epic.
Run it again to check progress, answer a parked question or resume.

**Needs.** A repo set up with `/desk-setup`, the [preflight](docs/guide/autopilot.md#the-preflight)
passed once, and `git`, `gh`, `node`, `python3`. For batches with no session open, a supervisor under
launchd (macOS) or a systemd user timer (Linux; turn on lingering to keep it going after logout; on
WSL, keep a terminal open).

**§3 permissions it reads.** `git-push` and `pr-open` for each worker, `pr-merge-green` and
`autopilot-merge` to merge, `worker-screenshots`, `worker-local-services` and
`worker-dependency-install` for what a worker may run, plus `pr-images`, `pr-ready`,
`jira-close-own-merged`, `jira-close`, `merge-hold-routine` and `machine-reboot` for the steps around them. A
permission that is not `yes` parks the ticket with the exact payload instead of acting; a merge you
approved once for the whole batch at the ask-once stage also counts.

| Stage | What happens |
|---|---|
| 1. **Triage** | Reads each ticket, read-only, and flags anything it can't do on its own. |
| 2. **Plan** | Orders the batch so tickets that touch the same files don't collide. |
| 3. **Ask once** | Every open question for the whole batch, in one go. Then you can walk away. |
| 4. **Run** | One headless worker per ticket, with only the permissions you granted in this repo. Each gets its own database where the repo has a local one; otherwise its database variables are blanked. |
| 5. **Merge** | Where you allowed it, each PR merges one at a time, once it is green at its head. PRs that touch a merge-hold path are left for you, unless the hold names a routine and `merge-hold-routine` is `yes`. |
| 6. **Park** | Anything that needs a person waits, and you get one desktop notification. |

```mermaid
flowchart TB
    S[Supervisor<br/>launchd or systemd, every 3 min] --> P[Pass]
    P --> W1[Worker ABC-1005<br/>worktree, port, DB]
    P --> W2[Worker ABC-1008<br/>worktree, port, DB]
    P --> W3[Worker ABC-763<br/>worktree, port, DB]
    W1 & W2 & W3 --> PRs[Draft PRs]
    PRs --> MD[Merge driver<br/>green at head, one at a time]
    P -. parked .-> N[[desk-needs-you<br/>+ one notification]]
```

Epics run as feature batches: Jira "is blocked by" links are honoured, L and XL tickets are parked to
be split, and the epic's own criteria are checked when the last child merges. Batch state is kept per
repo, so two repos can run batches side by side. Tickets that need nothing local can run in
[cloud workers](docs/guide/cloud-workers.md) instead. Full detail: [docs/guide/autopilot.md](docs/guide/autopilot.md).

## desk-q

<img src="docs/images/desk-q-overview.png" alt="desk-q home screen: three repos with batches, tickets running, ready, merging and needing you, worker capacity, and Claude and Codex usage bars" width="900">

**What it does.** A full-screen terminal view of every autopilot queue on the computer: what is
running, parked, when each ticket should ship, and what it costs. It reads the queues from their files
and changes nothing unless you ask it to (reorder a ticket, change the worker count).

**Start it.** `desk-q`, or `desk-q <repo> top ABC-763`, `desk-q <repo> workers 4`, `desk-q --plain`,
`desk-q --json home`.

**Needs.** `./install.sh` run once, and `~/.local/bin` on your `PATH`. **§3 permissions it reads:**
none. Its own changes (reorder, worker count, supervisor) are your explicit commands.

Tabs: Queue, Timeline, By day, Epics, Costs, Usage, What's new. Full detail:
[docs/guide/desk-q.md](docs/guide/desk-q.md).

## desk-ci

**What it does.** Decides which CI jobs can safely run self-hosted, lints workflows so no self-hosted
job gets a secret, measures CI cost and red rate, and hardens branch protection.

**Start it.** `/desk-ci classify`, `/desk-ci ci-lint`, `/desk-ci measure`, `/desk-ci protection snapshot`.

**Needs.** A repo with GitHub Actions workflows, and `gh` signed in with `repo,workflow` scopes.

**§3 permissions it reads.** `ci-protection`, for every write to branch protection or the default
workflow token. Each is shown first as a plan and applies only by that plan's id. `classify`, `ci-lint`
and `measure` only read.

Full detail: [docs/guide/skills.md](docs/guide/skills.md#this-machine-and-this-repo).

## The config file

**What it does.** Holds, for each repo, its tracker, people, commands, required checks, conventions
and the `yes`/`ask`/`no` answer for each permission. It lives in
`~/.config/desk/repos/<owner>__<name>/`, never in git.

**Start it.** `/desk-setup` in the repo. Later, `/desk-setup permissions` changes the permissions,
`desk-env where` shows which file applies, and `desk-env get <row>` reads one row.

**Needs.** `gh` signed in. For Jira, an API token file you write yourself: setup never asks you to
paste it.

**§3 permissions it reads.** All of them: §3 is the permission section, and a row that is missing
counts as `no`. `/desk-setup` writes the file and reads none of them for itself.

Full detail: [docs/guide/configuration.md](docs/guide/configuration.md). Every row and its rules:
[`desk-config.md`](desk-config.md).

## The skills

**21 skills.** You start the ones with a command. The ones marked *auto* load themselves when you
say what you want ("open the PR", "move it to review", "reply to the review"). Every one reads this
repo's config first and does only what its permissions allow.

### Do the work

| Skill | What it does | Start it with |
|---|---|---|
| `desk-ticket` | One ticket, from triage to merged PR. It can also do one step on its own: "just push it", "give me the PR body". | `/desk-ticket ABC-123` |
| `desk-autopilot` | A batch of tickets, or an epic's children, with one detached worker each, merged as each goes green. | `/desk-autopilot ABC-1 ABC-2` |
| `desk-admit` | Adds tickets to a running batch after the intake checks, and says why when it turns one away. | `/desk-admit ABC-7 --front` |
| `desk-design` | Saves a ticket's Claude Design canvas into the repo, renders every board, and compares the built UI with it. | `/desk-design ABC-123` |
| `desk-pr` | Opens or updates the PR: diff hygiene, the body in this repo's sections, screenshots, stacked PRs. | *auto* |
| `desk-jira` | Every tracker write (create, edit, comment, link, transition), each gated by its own permission. | *auto* |
| `desk-dev` | Runs the app locally, and against a copy of staging data where the work needs real records. | *auto* |

### Review

| Skill | What it does | Start it with |
|---|---|---|
| `desk-review` | Reviews a branch, a PR or every open PR at this repo's bar, with read-only finders, Codex refutation and a ticket check both ways. | `/desk-review`, `/desk-review 460` |
| `desk-kiss` | Should this change be smaller? Finds scope creep and abstractions with one consumer, then offers each fix. | `/desk-kiss 460` |
| `desk-review-response` | Works a reviewer's comments: assess, agree, fix, self-review, reply, resolve. | *auto* |

### Keep things moving

| Skill | What it does | Start it with |
|---|---|---|
| `desk-needs-you` | Everything waiting on you, in every repo, four at a time with a recommendation each. | `/desk-needs-you` |
| `desk-unblock-map` | Why nothing is running: what holds a repo's blocked tickets and the steps that clear them, with its map opened in the browser. | `/desk-unblock-map` |
| `desk-clearance` | Takes your reviewed PRs the rest of the way: comments, threads, branch updates, CI, merge, ticket. | `/desk-clearance` |
| `desk-groom` | Checks every open ticket and epic for duplicates, work already merged and stale links, and proposes each fix. It writes nothing. | `/desk-groom` |
| `desk-cleanup` | Merged worktrees, stale branches, ticket statuses that drifted from GitHub, leaked dev servers. | `/desk-cleanup` |
| `desk-checkout` | Drafts your end-of-day update from calendar, notes, Jira, GitHub, Slack and your sessions. It never sends. | `/desk-checkout` |

### This computer and this repo

| Skill | What it does | Start it with |
|---|---|---|
| `desk-setup` | Detects the repo's tracker, checks and conventions, asks what desk may do here, and writes the config. | `/desk-setup` |
| `desk-update` | Brings every skill and plugin up to date, showing the diff before each upgrade. | `/desk-update` |
| `desk-ci` | Decides which CI jobs can run self-hosted, lints workflows, measures CI cost and red rate. | `/desk-ci measure` |
| `desk-resume` | Carries on from a context handoff after `/clear`. | `/desk-resume` |
| `desk-reboot` | Gets the computer ready to restart: sessions save a handoff, unsaved worktrees are listed. It never reboots. | `/desk-reboot` |
| `desk-disk` | When the disk runs low: measures each known offender and frees space one approved fix at a time. | `/desk-disk` |

Every command form, flag and permission: [docs/guide/skills.md](docs/guide/skills.md). The eleven
named subagents (Ada, Bea, Jim, Karen, Lena, Mira, Muriel, Nadia, Otto, Suki, Theo) are described
there too: call one by first name, "Hello Bea", "ask Nadia". `install.sh` also installs third-party
skills, pinned in [`vendor/sources.json`](vendor/sources.json).

## Commands on your path

`install.sh` puts `desk-env`, `desk-jira`, `desk-gh`, `desk-codex`, `desk-q`, `levers`,
`levers-view` and `skills-upstream` in `~/.local/bin`. Each is explained in
[docs/guide/commands.md](docs/guide/commands.md). The two you use most:

```bash
desk-env where                  # which repo config applies here
desk-jira get ABC-123           # a ticket, in full
desk-jira comments ABC-123      # its comments
desk-jira transitions ABC-123   # the moves it can make
```

## Safe by default

| Rail | What it means |
|---|---|
| **Per-repo permissions** | Every configurable capability is `yes`, `ask` or `no`, answered by you in `/desk-setup`. Anything unanswered is `no`. Allow rules go only in that repo's git-ignored `.claude/settings.local.json`. |
| **Sandboxed workers** | Autopilot workers start without your own Claude Code settings. A worker can push only its own branch, and cannot merge, undraft, run `git config` or aliases, use `gh api`, or write outside its worktree. |
| **No shared databases** | A worker gets its own local database, or has its database variables blanked. |
| **Merge holds** | Paths you name, such as infra or migrations, are left for a person to merge. |
| **Config outside your repo** | Allow rules go only in `.claude/settings.local.json`, and only when git ignores it. The one committed settings change is the cloud self-review PR you open yourself (`cloud-env.mjs review --pr`). |
| **Secrets stay out of chat** | You write the Jira token to a file yourself. Setup never asks you to paste it. |
| **Rollbacks** | Each install is its own release. `./install.sh --rollback` goes back to the previous one. |

## Built with itself

desk-skills is developed by its own autopilot: tickets worked through desk, reviewed by `desk-review`
and merged once green. Measured on 1 December 2026: the latest merged PR at that date is #2066, and
`tests/` holds 359 test files (counted with `ls tests | grep -c "^test_"`), run in throwaway homes and
repos, sharded across Linux CI and checked under macOS's bash 3.2.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| A skill says there is no config for this repo | Run `/desk-setup` here. `desk-env where` shows the slug it looked up |
| A skill stops on a `TODO` | That row was never answered; re-run `/desk-setup` in the repo |
| `desk-jira` says authentication failed | The token in the repo's folder is wrong or expired; see [Jira login](docs/guide/configuration.md#jira-login-per-repo) |
| The autopilot preflight fails `ESCAPE` | The worker was not isolated from your own settings: reinstall (`./install.sh`) and re-run the preflight |
| Claude Code keeps asking before commands | Expected for anything you did not grant as `yes`; grant it per repo with `/desk-setup permissions` |
| A green PR is never merged by autopilot | A merge hold, outstanding review, missing clean review verdict, `pr-merge-green`/`autopilot-merge` not `yes`, or no batch-level merge approval at the ask-once stage. See [autopilot](docs/guide/autopilot.md) |

## Documentation

| | |
|---|---|
| [Skills reference](docs/guide/skills.md) | Every skill, command form and permission, plus subagents and third-party skills |
| [Autopilot](docs/guide/autopilot.md) | Batches, the worker sandbox, the preflight, the supervisor |
| [desk-q](docs/guide/desk-q.md) | Every tab and command |
| [Cloud workers](docs/guide/cloud-workers.md) | Running tickets in Claude Code cloud sessions |
| [Configuring a repo](docs/guide/configuration.md) | `/desk-setup`, the config file, Jira logins, changing things |
| [Install and update](docs/guide/install.md) | What `install.sh` does, hooks, updating, the skill index |
| [Commands on your path](docs/guide/commands.md) | `desk-env`, `desk-jira`, `desk-gh`, `desk-codex`, `levers` and the rest |
| [Shipping changes](docs/guide/shipping-changes.md) | How desk improves itself, opt-in behaviour, release channels |
| [desk-review as a plugin](docs/guide/review-plugin.md) | Using review where desk is not installed |
| [Skill evals and benchmarks](docs/guide/benchmarks.md) | Proving a skill earns its place |
| [Developing desk-skills](docs/guide/development.md) | Tests, CI, and how the pass is built |

desk-skills began as studia-skills 2.3, with every company-specific fact moved into the per-repo
config. [`docs/porting-contract.md`](docs/porting-contract.md) records each mapping.
