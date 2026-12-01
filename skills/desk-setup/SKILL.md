---
name: desk-setup
description: >-
  Use when setting up the desk-* skills in a repository for the first time or after ./install.sh,
  or when changing what they may do in that repo — "set up desk here", "configure desk for this
  repo", "run desk setup", "grant/revoke a desk permission", "let autopilot merge", "stop it
  merging", "why does it keep asking me", "use my voicepa settings for this repo", or when another
  desk-* skill reports that this repo has no desk config, or a TODO or missing row.
argument-hint: "[permissions | plugins | from <owner__name> | list]"
---

# desk-setup

## Overview

Writes **this repo's** desk config by detecting and asking, so the other skills know who the user
is here, which Jira and people this repo uses, how it builds and merges, and **what they may do on
the user's behalf in this repo**, including unattended.

Every repo has its own config. Nothing in one repo's config applies to another:

```bash
desk-env where     # SLUG=owner__name  CONFIG=~/.config/desk/repos/<slug>/config.md  CREDS=<that folder>  EXISTS=yes|no
```

`CONFIG` is the file this skill writes. `CREDS` is the folder, beside it, for this repo's Jira email
and token. Outside a git repo `desk-env where` exits 3: stop and ask which repo to set up.

**Core principle: every permission is granted out loud, by the person it belongs to, in this
conversation, for this repo. Nothing is assumed, inherited, or inferred from a default or from
another repo.**

Each §3 row carries a **Recommended** value: a proven starting point. Undrafting, merging on green
and cleanup are recommended at `yes`, because the clean review at head and the required checks are
the gate and an unattended batch cannot ask; on a repo with no branch protection, merging stays at
`ask`. Setup offers it as the first option, and the user still answers every row. A row the user has not answered is a `no`.

## Never do these

- **Never write a permission the user did not choose in this conversation.** Recommended, or
  another repo's answer, is the first option of the *question*, never the answer.
- **Never fill a value you merely guessed.** Detected-then-confirmed is fine; guessed is not. A value read from the repo (a user its seed files create, its current settings), a template default that already applies while the row is unset, and a least-privilege `no` or `none` that matches what desk does now are not guesses: they are the Recommended option, and `drift-asks.mjs` sets them itself where an install finds the row missing.
- **Never change an existing config or settings file without a before/after**, and back up every
  `settings.json` / `settings.local.json` before touching it.
- **Never ask for, echo or write a token.** The user writes credentials to `CREDS` themselves; you
  only check the file exists and is `600`.
- **Never read a private source to decide whether you may read it.** Connector checks look for
  the tools; they never call one against content.
- **Never offer `yes` on a non-configurable row**, and never argue for a grant after a `no`.
- **Never write an allow rule to `~/.claude/settings.json`.** Allows are per repo, in the repo's
  `.claude/settings.local.json`; only the deny-only plan is user-level.

| Excuse | Reality |
|---|---|
| "They said yes to this in voicepa, so here too" | Different repo, different blast radius. Show it in the start-point table with what it unlocks here; they confirm or edit it. |
| "They took Recommended on the Jira rows, so the PR rows too" | Different capabilities, different answers. Ask each row. |
| "Forty rows is tedious; I'll offer accept-all" | The user asked to be asked. Four per round, as many rounds as it takes; only a start from another repo shows them as one table. |
| "They didn't answer that one; leave it as recommended" | Unanswered is `no`. Say which rows you left off. |
| "I detected their GitHub handle, I can detect their permissions" | Facts can be detected. Consent cannot. |
| "It's their own solo repo, the people rows don't matter" | Write `you`. The skills route questions by those rows. |

## Modes

| Invocation | Does |
|---|---|
| `/desk-setup` | where → start point → detect → interview → connectors → harness rules → write → summary |
| `/desk-setup permissions` | reads this repo's config, then straight to the interview |
| `/desk-setup plugins` | reads this repo's config, then only §4b (which plugins this repo needs); changes nothing else. `/desk-update` offers it too |
| `/desk-setup costs` | only where each repo is billed: which GitHub repos, Vercel teams and projects, AWS profiles and Neon orgs and projects bill which name, the Actions budget and any credit balance, in `~/.config/desk/costs.md` for the whole computer, and each Claude and Codex subscription's plan and monthly fee in `subscriptions.md`; changes nothing else. Read `references/mode-costs.md` |
| `/desk-setup from <owner__name>` | as `/desk-setup`, starting from that repo's §1, §3 and §3b answers |
| `/desk-setup list` | lists every configured repo (`ls ~/.config/desk/repos/*/config.md`) with its tracker, Jira project and how many §3 rows are `yes`; changes nothing |
| config already exists | re-run: current values are the starting point; ask what to change |

## 0. Which repo, and where to start from

1. Run `desk-env where` and say which repo this is (`GH_REPO`) and where its config will live.
2. If `EXISTS=yes`, this is a re-run: see *Re-running and revoking*.
3. Otherwise list the other configured repos. If there are any, ask one question: start from one of
   them, or from scratch. **Recommended: the configured repo that shares the most with this one**
   (same GitHub owner, then same Jira site); its description says which rows will be pre-filled.
   Starting from another repo pre-fills **§1** (identity, confirmed row by row, because the email
   and Jira account can differ per client), and **§3 / §3b as one table to confirm or edit** (step 2's
   *Starting from another repo*), never written unshown. §0, §2, §4 and §5 are always detected fresh for this repo.
4. If that repo uses the same Jira site, offer to copy its `jira-email` and `atlassian-token` into
   this repo's `CREDS` (`cp -p`, then `chmod 600` on both). Say that the token is then shared by both repos
   and that revoking it in Atlassian breaks both.

## Steps

Steps 1 to 5 are in `references/`, beside this file. **At each step, read the file the table names
for it**, and only that one; the sections it names moved there word for word.

| Step | Sections | Read |
|---|---|---|
| 1. Detecting this repo, then confirming each config section with the user: the scan, the rows it proposes, and what to fix before the interview | *1. Detect, then confirm* | `references/step-1-detect.md` |
| 1, this computer: the machine profile, the bench's cap and reserve, how the §3b rows fall back to it, this computer's subscriptions, and which one runs this repo | *This computer*, *Subscriptions on this computer*, *This repo's subscription* | `references/step-1-this-computer.md` |
| 1, once §4 Pre-push checks is confirmed and is not `none`: committing the hook and setting `core.hooksPath` | *The pre-push hook* | `references/step-1-pre-push-hook.md` |
| 1, once §4 Local review command is `/desk-review`: committing the CI gate | *The desk gate workflow* | `references/step-1-desk-gate.md` |
| 1, at Worker location `cloud` | *Cloud environment* | `references/step-1-cloud-env.md` |
| 2. The permission interview: how to ask the §3 rows, the autopilot warning, the consistency checks and what is not on offer | *2. The permission interview* | `references/step-2-interview.md` |
| 3. The connector checklist | *3. Connector checklist* | `references/step-3-connectors.md` |
| 4. Harness permissions: the deny-only plan, the allow plan, auto-mode entries, and `$H` and `REPO_RULES` for a revoke | *4. Harness permissions* | `references/step-4-harness.md` |
| 4b. Which plugins this repo needs, and `/desk-setup plugins` | *4b. Plugins this repo needs* | `references/step-4b-plugins.md` |
| 5. Writing the config, then showing every row | *5. Write it, then show every row* | `references/step-5-write.md` |

The §3b rounds, which step 1 proposes a default for and step 2 asks last, stay in this file
(*§3b: the autonomy rows*), as do *Re-running and revoking* and the red flags. A "§1" to "§5" or
"§4b" that names a step of setup (as in "§4 step 1") means that step's file; one that names a config
row means the config. An "above" or "below" a file does not hold is in the step the table names for
it.

**A reference file you cannot read stops setup.** If the file a step names is missing or empty, stop
and name it by its full path; never work the step from memory or an earlier copy of this skill.
`/desk-update` reinstalls it.

## §3b: the autonomy rows

Step 1 proposes the memory ceiling's default, and step 2 asks the §3b rows once its §3 rounds are
done. Both are here, read by every run that reaches them:

- **Memory ceiling** default: the machine profile's, else WSL `16`; otherwise physical RAM minus ~8.
  The profile's figure (`desk-env machine get memory-ceiling-gb`) is a hard limit across every repo:
  a row set above it reads as the machine's anyway. So when the row already holds a figure above the
  machine's, propose the machine's figure in its place and say why: "the machine profile limits
  every repo to <machine> GB (memory less 8 for the OS), and a repo
  row may be lower but never higher". A figure at or below the machine's stays as it is.
- **Worker memory weight**: propose the repo's measured peak per worker where a per-repo source
  holds one. memlog is machine-wide, so never read it as a repo's. With none, propose `none` (the
  flat share, 5 GB on a 15 GB, 3-worker machine), say so, and ask to confirm.

**Then §3b**: every row the config template's §3b table holds
(`~/.agents/skills/desk-setup/references/desk-config.template.md`), in the template's order, four
rows to an `AskUserQuestion` call, as many calls as it takes. Read the rows from the template, never
from a list here. The Recommended option is the template's Recommended value unless a rule here
names another. A value this repo's config already holds for a row, `off` and `none` included, is the
first option, as it stands; the memory ceiling above is the one exception. Starting from another repo,
these rows are in step 2's start-point table instead. The Subscription row is
never in these calls: step 1 asks it once per repo (*This repo's subscription*). The preferred
dev-server port is the one row asked out of order: it is left out of these calls and asked after
them, once the autopilot worker concurrency answer is in (*The dev-server port is read, not
recalled*, below). For resume a killed
worker, Recommended is `2`: a pass resumes a worker a reboot or crash killed, in its own session, up
to that many times; `0` marks it failed instead. For the
orchestrator status table, offer `full` (Recommended: the orchestrator session shows the whole
status table on every spawn and stage step) and `quiet` (for anyone who keeps
desk-q open beside a batch run in the session: the status watch prints one line per ticket that
changed and the orchestrator answers a spawn or stage step in a line or less, so the session spends
fewer tokens; parks, questions, PRs, merges and failures are still reported, and the Stage 8 report
and any status you ask for carry the full table), and record the answer. For batches run by, run
`node ~/.claude/desk/bin/run-by.mjs offer` first. On macOS, or Linux where `systemctl --user`
answers (`ask: true`), offer `supervisor` (Recommended: once Stage 3 has asked, the supervisor runs
the batch from launchd or a systemd timer, the session ends, and you follow it in desk-q, opening a
session only when it needs you) and `session` (the batch runs in the interactive session through
`/loop`). Elsewhere (`ask: false`) don't ask: record
`session` and say its `line` in one sentence. Once the config is written with `supervisor`, run
`node ~/.claude/desk/bin/run-by.mjs ensure` in the repo, which installs and loads the supervisor, and
report its result; on exit 11 give its `error` and `retry` command, and leave the row at
`supervisor` (Stage 4 tries the install again). For
check-in times, Recommended is `08:00, 17:00`: questions and logged decisions from every repo arrive
together then, as one page and one push. For worker models, say that the row can also name a
`finder=<alias>` for self-review finders and a `text=<model>` for the Stage 7 PR and Jira session,
and that both are unset by default, so finders and that session run on the worker's model: another
model is set only after the eval harness (`desk/bin/skill-eval.mjs`) has run a review task
set on each model and the findings held. Never set either on the user's behalf. For worker effort,
Recommended is `none`: say that the row is read only with the `effort` lever on, when each session
runs at the effort named for how it starts and at `medium` where none is named, that every ticket
then runs locally, since a cloud session cannot be given an effort, and that the way in
is every start at `medium`, then one start lowered at a time against the Phase 0 baseline (at worker
location `cloud`, against that all-`medium` stretch, since the first step moves tickets here). For worker location,
Recommended is `local`; say that `cloud` runs each ticket that needs nothing on this computer in a
Claude Code cloud session, whose tokens and cost are not reported, so its cost cannot be compared
with local. At `cloud`, run the trust check (`references/step-1-this-computer.md`, *Cloud trust*) and *Cloud environment*.
With §4 Sentry org `none`, write `none` for the Sentry anomaly rule and investigator labels and `0`
for investigations per day, unasked, and say so. Otherwise ask them as the template has them; for the
anomaly rule, offer the template's example (`is:unresolved level:error; events >= 20; users >= 3`)
beside `none`, and say an issue must reach both counts before an investigator starts.

**Phase 0 levers are not asked.** A new config gets `none` (every lever off). On a re-run keep what
the row holds, never turning a lever on or off for the user, and run `desk-env levers`: say its `on:`
line, and any `unknown:` line it prints in one sentence naming each value, which is read as off.
Codex review is not asked either: a new config gets its Recommended value, and a re-run keeps it.

**The dev-server port is read, not recalled.** Run `desk-env ports --cap <the cap half of the
autopilot worker concurrency answer>` (not the test worker cap): it reads every config under `~/.config/desk/repos/` and prints each repo's port and worker block
(`REPO`: the port and one port per worker above it, up to its concurrency cap; a repo whose port row is
unset holds 3000, the default it runs on), every block this
repo's port meets (`CLASH`), and the lowest free port whose own block meets none (`PROPOSE`).
Recommend the `PROPOSE` port, or keep this repo's current port when there is no `CLASH`. **A `CLASH`
line is said plainly in the question** ("3400 is also gygg-platform's port") and the current port is
not offered as the Recommended option; changing the other repo's config is the user's call, not this
run's. Then confirm **§4 People** (one round) and the staging bypass token
location: a path only, never the token.

## Re-running and revoking

- **Read this repo's config first**; show current values as the starting point.
- **Then run `desk-env drift --rows` and show its report before asking anything.** It names each
  row the template has that the file lacks (`MISSING`, with its section), each `ask` row an
  unattended batch can only park on while `autopilot-workers` is `yes` (`STALLS`), a §3 grant
  GitHub's setting makes inert (`GRANT`: `pr-auto-merge` with auto-merge off), and a settings file
  that starts sessions in `dontAsk` (`DONTASK`). Exit 0 prints `no drift`. `--rows` then lists each
  §3 row's asks (`ASKS`), not drift. It changes nothing: the report is what the user decides from.
- **An `UNLISTED` line from `desk-env drift` is blocking.** It names a §4 command item a worker's
  allow-list cannot hold (a `$(…)`, a pipe, `&&`, an env prefix, a bare shell), so every worker is
  refused it. Propose one plain command in its place, usually the logic moved into a repo script run
  as `bash <path>.sh`, and do not finish setup until the row has none. On §4 Local services it names
  an item with no compose service name first: write the name first (`search :8108`), not a script.
- Ask what they want to change instead of re-interviewing. The `MISSING` rows are asked; a
  `STALLS`, `GRANT` or `DONTASK` line is offered as a change, never made without an answer;
  nothing else is asked unless the user names it.
- **A `MISSING` §4 Sentry row** is asked as a new setup asks it: follow the *Sentry* paragraph of
  `references/step-1-detect.md` (the scan for the org and projects, the token file the user writes,
  then `desk-env sentry`). Unless the org is then `none`, also ask `sentry-read` and
  `investigator-run` from round 9c of `references/permission-rows.md`, and the three §3b Sentry rows
  as a new setup asks them, whatever they hold: an update fills those five in as `no`, `none` and `0`
  before you run, so `drift` does not name them as `MISSING`.
- Each `desk-env drift` line below is offered whether or not the user asked to change the row.
- An `UNBOUND` line names a §4 Unit tests or Typecheck item with no worker cap (Jest) or no
  `--concurrency` (`turbo run`), so one locked run can take the machine. Offer the bounded
  form it prints.
- A `NODEV` line is offered as a §4 Dev server item for that directory, as
  step 1's *Dev server* proposes it. Each app a
  §4 Dev server item names with no §4 Test sign-in item (`desk-env drift --app <dir>` prints
  `NOSIGNIN`) is asked for one, as step 1's *Test sign-in* proposes it.
- An `INVALID` line names a row whose value does not fit the form desk reads it
  in, with the item and the form expected. Offer a value in that form.
- A `CONFLICT` line names a row set against the value another row settles it
  to (a Jira permission at `yes` with §4 Tracker `none`, say); `desk-env forced` lists every such
  rule this config triggers. Offer the settled value.
- A `JOBKEY` line names a §4 Pre-merge steps item keyed to a CI job that runs
  several steps. Offer the item it proposes, keyed to the step instead.
- **A changed §4 Tracker**: run `desk-env tracker-change <old> <new>` before writing the row, as
  step 1's *Tracker* says.
- Re-detect §4 GitHub and CI on every re-run (protection and required checks change) and show any
  difference as a before/after.
- Run §4 step 1 (the deny-only plan) on every re-run; it is a no-op when nothing is missing.
- Run the handoff directory's write check (§1) on every re-run. A directory it refuses (on macOS,
  typically `~/Downloads/`) is flagged with the error and asked again, `~/desk-handoff/` first on
  macOS, whether or not the user asked to change it.
- Check the credential files' modes on every re-run: `ls -l <CREDS>/jira-email
  <CREDS>/atlassian-token`. Either one not `-rw-------` (600; a trailing `@`, `+` or `.` is an
  attribute marker, not part of the mode): name the file and its mode, say you
  are fixing it, then `chmod 600` it and show `ls -l` again. A missing file is the *Jira
  credentials* step above, not this one.
- **Before/after for every changed row**; never reset one quietly.
- Revoking is as easy as granting: set the row, run
  `python3 $H "${REPO_RULES[@]}" remove <row> [<row>...]` (backs up, removes every rule the row
  owns in this repo, restores a guard it had removed), refresh §3c, confirm. It also updates every
  worktree copy (`git worktree list`) that matched the file before the revoke, backing each up
  first; a `differs` line names a copy that did not match and still carries the rule, and a
  `FAILED` line (exit 1) one it could not read or write, so pass each one on for the user to fix
  there. Do not argue for the capability it costs.
- A row newly `yes` on a re-run: `add` a plan with just its rules (and any `unguard:`).
- A changed `pr-merge-green`, `gh-issue-*`, `read-*` or `jira-comment` row, or §4 Merge method, also
  changes the `orchestrator-sweep` rules every other configured repo holds for this one: offer to
  `add` a plan of `{"add":[]}` with each other repo's `REPO_RULES`, which rewrites them from the
  configs and drops what no longer holds.

## Red flags — stop

- About to write a `yes` the user did not choose in this conversation, or copy one from another repo
  without showing it in the table they confirmed
- Offering an accept-all instead of one question per row, outside the start-point table, which
  shows every row and its value
- Filling a field from detection without showing it
- Asking the user to paste a token into the conversation
- Calling a connector tool to "check" it
- Writing an `allow` rule to `~/.claude/settings.json`, or to a `settings.local.json` git tracks
- Writing an allow for an `ask` or `no` row, or offering allows before the deny-only plan is in place
- Touching a settings file without a backup, or without recording the rules in §3c
- Explaining why they should grant something after they declined it
