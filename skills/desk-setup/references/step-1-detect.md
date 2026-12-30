# desk-setup step 1: detect, then confirm

Read at the start of step 1, after *0. Which repo, and where to start from*. The step table in
`../SKILL.md` names this file for it. The Memory ceiling row's default is in the core's *§3b:
the autonomy rows*, already loaded; *This computer*, *The pre-push hook* and *The desk gate
workflow*, which finish this step, each have their own file the table names.

## 1. Detect, then confirm

Run these from the repo root, then show one table (field · value · where it came from) per config
section and have the user correct it, one round per section. Say before you start that the codex
check makes one real request and the Jira checks make read-only API calls.

```bash
# §0 this repo
gh repo view --json nameWithOwner,defaultBranchRef,description
# §1 you
gh api user --jq .login
mine=(); for a in "$(gh api user --jq .login 2>/dev/null)" "$(git config user.email)"; do [ -n "$a" ] && mine+=(--author="$a"); done
[ ${#mine[@]} -gt 0 ] && git log --all --since=1.year "${mine[@]}" --format='%an <%ae>%x09%ce' \
  | grep -v $'\tnoreply@github.com$' | cut -f1 | sort | uniq -c | sort -rn | head -3   # your own commits' author, not GitHub's merges
git config user.name; git config user.email
# §2 paths
git rev-parse --path-format=absolute --git-common-dir     # parent = primary repo root
git worktree list --porcelain | awk '/^worktree /{print $2}'   # infer the worktrees dir
uname -s; grep -qi microsoft /proc/version 2>/dev/null && echo WSL
# §4 GitHub and CI
gh api repos/{owner}/{repo} --jq '{squash:.allow_squash_merge,merge:.allow_merge_commit,rebase:.allow_rebase_merge,auto:.allow_auto_merge,del:.delete_branch_on_merge}'
# Required checks come from TWO places; read both. A repo protected only by a ruleset answers 404
# to the first call and is NOT unprotected.
gh api repos/{owner}/{repo}/branches/<default>/protection 2>&1          # classic protection; 404 "not protected" is an answer
gh api repos/{owner}/{repo}/rules/branches/<default> \
  --jq '.[] | {type, ruleset_id, parameters}' 2>&1                      # every ruleset rule that applies to the default branch
gh api repos/{owner}/{repo}/rulesets --jq '.[] | {name, enforcement}' 2>/dev/null   # ruleset names, for the summary
gh pr list --state merged --limit 20 --json number,title,headRefName,body,mergeCommit
gh api repos/{owner}/{repo}/commits/<mergeCommit oid> --jq '.parents | length'   # per PR: 1 = squash or rebase, 2 = merge commit
for n in <the last 15 merged PR numbers>; do gh pr checks "$n" --json name,state; done   # names that run, and which fail
gh auth status -h github.com 2>&1 | sed -n 's/.*Token scopes: //p'        # needs repo + workflow
# §4 toolchain: find, not an ls glob (zsh aborts a whole `ls` on one unmatched glob), and one level
# of apps/, packages/, services/ and the like, where a monorepo keeps its Python and JS projects
find . -maxdepth 3 \( -name node_modules -o -name .git -o -name .venv \) -prune -o -type f \( \
  -name package.json -o -name pnpm-lock.yaml -o -name yarn.lock -o -name package-lock.json -o -name 'bun.lock*' \
  -o -name mise.toml -o -name .tool-versions -o -name .nvmrc -o -name turbo.json \
  -o -name pyproject.toml -o -name uv.lock -o -name poetry.lock -o -name 'requirements*.txt' -o -name alembic.ini \
  -o -name Makefile -o -name 'docker-compose*.yml' -o -name 'compose*.yml' -o -name vercel.json \) -print | sort
jq -r '.packageManager // empty, (.scripts // {} | to_entries[] | "\(.key)\t\(.value)")' package.json
find . -maxdepth 1 \( -name .claude -o -name .agents -o -iname claude.md -o -iname agents.md \) -print
node ~/.claude/desk/bin/lfs.mjs in-use .; git lfs version   # the .gitattributes declaring Git LFS, and is git-lfs installed?
# §4 pre-push and PR-description checks: what CI runs, and any hook already in charge of pushes
grep -rnE 'run:|pull_request\.(body|title)|PR_BODY' .github/workflows 2>/dev/null
git config --get core.hooksPath
find . -maxdepth 2 \( -name .husky -o -name 'lefthook*.yml' -o -name .pre-commit-config.yaml \) -print
find "$(git rev-parse --git-common-dir)/hooks" -type f ! -name '*.sample' -print   # hooks a hooksPath would switch off
find .githooks scripts/desk .github/workflows/desk-gate.yml -maxdepth 1 -type f -print 2>/dev/null   # templates already committed?
# §4 environments: names only, never values
find . -maxdepth 3 -name node_modules -prune -o -name '.env*' -type f -print | sort
node ~/.claude/desk/bin/cloud-env.mjs names $(find . -maxdepth 3 -name node_modules -prune -o -name '.env*' -type f -print) 2>/dev/null | grep -E '^[A-Z0-9_]*(DATABASE|DB|POSTGRES|PG)[A-Z0-9_]*$'   # variable names only
# §4 other work ids and merge holds
git branch -r --sort=-committerdate --format='%(refname:short)' | grep -v '/desk-usage/' | head -50
find . -maxdepth 2 -type d \( -name .belmont -o -name .planning -o -name .plans \) -print   # planning tools that mint their own ids
grep -niE 'before merg|merge.*only after|do not merge|must (run|build).*(merg|deploy)' CLAUDE.md AGENTS.md claude.md agents.md 2>/dev/null
find .github .githooks scripts/desk -maxdepth 0 -print 2>/dev/null                   # CI and hook holds
jq -r 'keys[] | select(. == "scripts" or . == "jest" or . == "eslintConfig")' package.json 2>/dev/null   # package.json#<key> holds
find . -maxdepth 3 -name node_modules -prune -o -type f -name 'vite.config.*' \
  -exec grep -lE '^[[:space:]]*test[[:space:]]*:' {} +                              # Vitest configured inside vite.config
grep -lE '^\[tool\.(ruff|pytest|mypy)' pyproject.toml 2>/dev/null                   # lint or test config in pyproject.toml
find . -maxdepth 3 \( -name node_modules -o -name .git -o -name .venv \) -prune -o -type f \( -name CODEOWNERS \
  -o -iname '*ruleset*.json' -o -iname '*protection*.json' -o -name settings.yml -o -name 'tsconfig*.json' \
  -o -name 'eslint.config.*' -o -name '.eslintrc*' -o -name 'biome.json*' -o -name '.oxlintrc*' -o -name 'ruff.toml' \
  -o -name 'vitest.config.*' -o -name 'vitest.workspace.*' -o -name 'jest.config.*' -o -name 'playwright.config.*' \
  -o -name 'pytest.ini' -o -name 'tox.ini' -o -name 'setup.cfg' -o -name '.flake8' -o -name 'mypy.ini' \) -print | sort   # check-config holds
# §4 tracker (only if the user says this repo uses Jira)
desk-jira where
desk-jira whoami                                        # display name, email, account id
desk-jira api 'api/3/project/search?maxResults=50' | jq -r '.values[] | "\(.key)\t\(.name)"'
desk-jira api 'api/3/project/<KEY>/statuses' | jq -r '[.[].statuses[].name] | unique | join(", ")'
desk-jira fields priority                               # a custom priority field, if any
desk-jira fields size                                   # a Size field (XS-XL); none: tell the user it is a manual
                                                        # per-project UI step (desk-jira Epics), record it in §4 Other fields if found
                                                        # and in §4 Size field (desk-jira refuses an XL outside an Epic)
desk-jira meta                                          # per type, what Jira requires: propose §4 Required fields from it
                                                        # and the user's answer; the top priority values go in §4
                                                        # Priorities only you set only if the user says so
# §4 people
gh api repos/{owner}/{repo}/collaborators --jq '.[].login' 2>/dev/null
cat .github/CODEOWNERS CODEOWNERS 2>/dev/null | head -20
# §5 conventions
git log -n 40 --format='%s%n%b' | grep -ciE 'co-authored-by: *claude|generated with \[?claude code'   # attribution already in use?
git branch -r --sort=-committerdate | grep -v '/desk-usage/' | head -30
# §2 and §5 design: where canvases live, the widths the code already uses, the design system's files
git ls-files | grep -iE '(^|/)(docs/)?design/' | head -20                          # canvases already committed?
git check-ignore -v --no-index docs/design/.desk-check                              # .gitignore covers it? (the proposed dir)
git grep -nE 'MOBILE_BREAKPOINT|use-?mobile|viewport[^;]*width|width.?[[:space:]]*:[[:space:]]*[0-9]{3,4}[[:space:]]*[,}]|setViewportSize|--breakpoint-|screens[[:space:]]*:|@media[^{]*(min|max)-width' \
  -- ':!*.lock' ':!*-lock.*' ':!*.min.*' | head -60                                 # use-mobile hooks, e2e viewports, Tailwind screens
git ls-files | grep -iE '(^|/)(tokens?([.-][a-z]+)*\.(css|scss|json|ts|js)|theme\.(css|scss|json|ts|js)|tailwind\.config\.[cm]?[jt]s|design\.md)$'
git grep -lE '^@theme' -- '*.css'                                                   # Tailwind v4 tokens in CSS
# everything else
(codex exec --sandbox read-only --disable hooks "Reply with exactly: CODEX_OK")
claude plugin list --json | jq -r '.[] | "\(.id) enabled=\(.enabled)"'
jq '.hooks.PreToolUse' ~/.claude/settings.json | grep -c deny-ai-attribution
desk-env default-mode                                   # exit 1: defaultMode is dontAsk, SOURCE= names the file
bash ~/.agents/skills/desk-setup/bin/user-skill-copies.sh <repo root>      # user-level skills shadowing this repo's
desk-env machine detect                                 # this computer's hardware (below, "This computer")
```

How to turn what you find into rows:

- **Tracker.** Ask once: does this repo use Jira? If not, write `none` in every Jira row, `none` in
  §1 Jira email / display name / account id, and skip the Jira rounds of the interview. When this
  changes a Tracker the config already had, run `desk-env tracker-change <old> <new>` and tell the
  user every line it prints: how many tickets in flight came in under the old row, and that they
  keep working (an `issue-<n>` ticket's PR still closes its issue). It prints nothing when no ticket
  is affected.
- **Git LFS.** Where a `.gitattributes` the scan lists declares `filter=lfs` and `git lfs version`
  fails, tell the user this repo keeps files in Git LFS and git-lfs is not installed, and how to
  install it, as their own action: `brew install git-lfs` on macOS, `sudo apt install git-lfs` on
  Linux or WSL, then `git lfs install` once. Say that a worker's worktree holds pointer files and
  pulls the real ones only when its ticket renders, needs a database or needs local services, so a
  ticket that needs them fails worktree setup until it is installed. With git-lfs installed, or no
  `filter=lfs`, say nothing.
- **Jira credentials.** If `desk-jira where` shows no email or token, tell the user to write them
  (`CREDS` from `desk-env where`), as their own action, and wait:

  ```
  ! mkdir -p <CREDS> && chmod 700 <CREDS>
  ! printf %s 'you@example.com' > <CREDS>/jira-email && chmod 600 <CREDS>/jira-email
  ! printf %s '<api token>' > <CREDS>/atlassian-token && chmod 600 <CREDS>/atlassian-token
  ```

  Tokens: https://id.atlassian.com/manage-profile/security/api-tokens. The **Jira site** is asked
  (or taken from the start-point repo) before `whoami` can run: `desk-jira` reads it from the
  config, so write §4 Jira site first, then re-run `desk-jira where`.
- **Sentry.** Ask once: does this repo report its production errors to Sentry? If not, write `none`
  in the four §4 Sentry rows, write `no` for `sentry-read` and `investigator-run`, and skip round 9c
  of the interview. If it does, run this scan, which reads the org, project and environment the
  repo's own Sentry config names, never a DSN or token:

  ```bash
  git ls-files | grep -iE '(^|/)(\.sentryclirc|sentry\.properties|sentry\.[a-z]+\.config\.[cm]?[jt]s|instrumentation[a-z-]*\.[jt]s|next\.config\.[cm]?[jt]s)$'
  git grep -nE '(^|[^a-z_])(defaults\.)?(org|project|environment)[[:space:]]*[:=]|withSentryConfig|SENTRY_(ORG|PROJECT|ENVIRONMENT)' \
    -- '*.sentryclirc' '*sentry.properties' '*sentry.*.config.*' '*instrumentation*' 'next.config.*' '.github/workflows/*' \
    | grep -viE 'dsn|token|auth' | head -20
  ```

  Propose each row from it and name the file it came from:
  **Sentry org** and **Sentry projects** from a `.sentryclirc` or `sentry.properties` (`org`,
  `project`, `defaults.org`, `defaults.project`), the `org` and `project` passed to
  `withSentryConfig`, or a workflow's `SENTRY_ORG` / `SENTRY_PROJECT` (one backtick span per
  project); **Sentry environment** from the `environment` the Sentry init passes for production,
  else `production`. Ask for any the scan did not find; never guess a slug. **Sentry token file** is
  `<CREDS>/sentry-token`. The token is the user's to write, as the Jira token is: tell them to create
  a token with the `event:read` scope alone (a personal token, Sentry: User settings → Personal
  Tokens), then write it **in their own terminal, never as a `!` line here**: a `!` command and its
  output join this conversation and its transcript, token included. Give them this, which reads the
  token at a hidden prompt and creates the file at mode 600, and wait:

  ```
  (umask 077; mkdir -p <CREDS>; IFS= read -rs t; rm -f <CREDS>/sentry-token; printf %s "$t" > <CREDS>/sentry-token)
  ```

  Once the config is written (step 5), run `desk-env sentry` and show its `SENTRY=` line. Each line
  it prints on stderr is a reason Sentry is off (the file missing, empty, not theirs, or readable by
  others); say it, have the user fix it (`chmod 600` for a mode), and run it again. Never read, print
  or copy the token yourself.

  The three §3b Sentry rows: with §4 Sentry org `none`, write `none` for the Sentry anomaly rule and
  investigator labels and `0` for investigations per day, unasked, and say so. Otherwise ask them as
  the template has them; for the anomaly rule, offer the template's example
  (`is:unresolved level:error; events >= 20; users >= 3`) beside `none`, and say an issue must reach
  both counts before an investigator starts.

  On a re-run, a `MISSING` §4 Sentry row is asked as a new setup asks it, by this paragraph. Unless
  the org is then `none`, also ask `sentry-read` and `investigator-run` (round 9c of
  `permission-rows.md`) and the three §3b Sentry rows, whatever they hold: an update fills those five
  in as `no`, `none` and `0` before you run, so `drift` does not name them as `MISSING`.
- **How list rows are written.** Every row that holds a list (checks, env files, commands,
  database variables, patterns, holds, staging and Vercel apps) gets **one backtick span per item**:
  `` `Lint, Type Check & Build` `Verify script sign-off` ``. The scripts never split on commas, so a
  check name may contain one. A command that runs in a subdirectory is written
  `` `apps/api: uv run pytest` ``, **never** `cd apps/api && uv run pytest`: the directory form is
  what the test lock and the worker allow-list understand. Show the user the row in this form when
  you confirm it, and read it back with `desk-env list <id>` / `desk-env cmds <id>` after writing.
- **A row's note never contains a backtick span.** Every span in a value cell outside a trailing
  `(…)` note is read as an item, so a note written `` `none` — `./install.sh` installs to your
  machine `` makes `./install.sh` a second item. Write the note in plain text, in parentheses
  after the value: `` `none` (install.sh installs to your machine) ``. `none` stands alone:
  `desk-env list` and `desk-env cmds` refuse a row with `none` beside any other item, and so do
  worktree setup and worker settings.
- **Ticket key pattern.** Propose `<PROJECT>-[0-9]+` from the Jira project; check it against recent
  branch names and PR titles and say how many matched (a repo can put keys in titles but never in
  branches; say which).
- **Other work id patterns.** From the same branch and PR-title history, and from any planning
  directory found (`.belmont/` and the like), look for ids that are not tracker keys: planning-tool
  task ids (`P1-M14-FIX-1`), bug numbers (`BUG-119-5`). Propose a regex per family, one span each,
  with the count of branches or titles each matched and two examples; the user confirms or writes
  `none`. Such ids are then accepted as tickets whose text comes from a ticket file, never Jira.
- **Other names.** Ask whether the code of another repo now lives in this one (a repo moved into a
  monorepo, or a renamed repo whose old name tickets still carry), and offer each such name for §0
  Other names, one span each, or `none`. A ticket whose Jira Repository, or files-in-scope prefix, is
  one of them is then planned and built here rather than asked about as no repo on this computer.
- **Workflow states.** From the project's statuses, propose In-progress, Review and Done states; the
  user confirms. `none` for Review is fine.
- **Required fields.** Propose them from `desk-jira meta`, then ask which fields the team expects on
  a new ticket that Jira does not require (a house rule, often enforced by a bot after creation), and
  add those to the row too: desk reads the row, not Jira, for the tickets it creates and drafts.
  Then ask what each one is on a follow-up nobody set it for, for §4 Field defaults: a value (a
  source such as Tech Debt) or `from parent` (a repository the parent ticket names).
- **Branch protection and Required checks.** Merge what classic protection and the rulesets
  (`rules/branches/<default>`: `required_status_checks` rules, `pull_request` rules for approvals,
  `required_linear_history`) say; name which source each check came from. A repo that answers 404
  to classic protection but has a ruleset **is protected**; say so. Only when both are empty is it
  unprotected. **Unprotected is not an error**: write §4 Branch protection `none` and §4 Required
  checks `none` (green then still needs every non-advisory check to pass) and say that in this repo
  nothing stops a merge except the skills themselves.
- **Advisory checks.** From the last 15 merged PRs' checks, propose as Advisory any check that
  failed on most of them (it merged red, so it is not gating in practice), with the failure count,
  e.g. "`Run e2e tests` failed on 14 of 15". Never propose a required check. The user confirms each;
  `none` is the default. Everything not listed must pass for "green".
- **Known flaky checks.** Propose nothing; ask. Each item is a whole check with the paths whose change
  can break it for real (`` `<check>: <glob> [<glob>…]` ``), or one test inside a check that also runs
  real tests (`` `<check>: <test file> > <test name>` ``, the name as its failure annotation's title
  ends with it). Say that a check named only by its tests is waived only when each of its
  failure annotations names a listed test, so it needs a reporter that annotates each failing test;
  a failure in any other test still holds the PR. `none` is the default.
- **State checks.** Search the workflows for checks that read the PR's state rather than its code:
  one that reads a desk-review (or other review) verdict from the PR's reviews, one that requires an
  approval, one that checks the title, and a gate job that only aggregates others (`needs:` on them).
  Propose each as `` `<check>: verdict` ``, `` `<check>: approval` `` or a bare `` `<check>` ``, named
  exactly as GitHub shows it; desk-gate.yml's `desk-review verdict: verdict` and `protected-path
  approval: approval` are the default when the user writes nothing. Say that the merge driver never
  reruns one: a red verdict check goes to a review worker, a red approval check to the user.
- **Ticketless PR label.** Look for the label a PR-title check takes in place of a ticket key: in
  the repo's `CLAUDE.md` (or §5 Repo instructions) and in the workflow that checks the title (a skip
  on `contains(github.event.pull_request.labels.*.name, 'no-jira')`, or an error such as "No Jira key
  found. Add one, or apply the 'no-jira' label"). Propose it with where it was found; with nothing
  found, or with Tracker `none`, write `none`. Say that a PR desk opens with no ticket key, such as a
  red-base repair, carries it from creation under §3 `pr-edit`. While the row is `none` and one of
  those files names such a label, `desk-env drift` prints it as `WAIVER`: on a re-run, propose that
  label as the row's value.
- **Gate reviewers.** Where a verdict check counts only some accounts' reviews, read the logins from
  its workflow: an env list on the verdict job, such as `PULLBOT_REVIEWERS: "agent-pullbot"`, or a
  list the job's script compares the reviewer's login with. Propose them for §4 Gate reviewers, one
  span each (`` `agent-pullbot` ``); a gate that filters on `author_association`, or one with no login
  list, is `any`. Say that each pass compares that list with the login desk posts verdicts from (§4
  Review account, else the default `gh` login) and, on a mismatch, reports one item for the repo and
  sends no review or fix try to a PR red only on that check until it is fixed.
- **Checks workers can't fix.** Search the repo instructions and the workflows for checks that fail
  until a person does something outside the code: an image built by hand, a credential, a service
  only they can reach ("run `ensure-flows-image.sh` if the Flows check says the image is missing"). <!-- prose-ok: an example of a repo's own script -->
  Propose each as `` `<check>: <what fixes it>` ``, the check named exactly as GitHub shows it; the
  user confirms each, and `none` is the default. Say that autopilot never sends a PR red only on one
  of these back to a worker: it is put to the user as stuck, with what fixes it.
- **Check builds.** Where what fixes such a check is a command run on this computer (a script that
  builds and pushes an image, "build it from the branch with: `./scripts/ensure-flows-image.sh`"), <!-- prose-ok: an example of a repo's own script -->
  propose it for §4 Check builds as well as the row above, as `` `<check>: <command>` ``, the check
  named exactly as GitHub shows it and the command as the instructions give it, run from the repo
  root. Never leave it as prose only. The user confirms each; `none` is the default. Say that the
  autopilot pass runs the command once per head on this computer, from a clean checkout of the
  default branch the pass owns (never the ticket's worktree, so a worker's change to the script does
  not run), for a draft whose only red checks it names, then re-runs them; that the command receives
  the PR's tree as `DESK_CHECK_TREE` (a clean checkout of the head, whose SHA is `DESK_CHECK_HEAD`)
  and must build from that, or it builds the default branch; that it must install and write nothing
  in the default-branch checkout it runs from, which a file left there (an ignored one included)
  makes every later check build and live read refuse until it is clean; and that it needs whatever that command
  needs in the supervisor's environment (a Docker context, cloud credentials).
- **Live reads.** Detect nothing: ask the user for each read-only call to a live API whose response
  a worker needs but cannot fetch for want of a secret (a staging model list behind an SSM key),
  and record each as `` `<name>: <command>` ``, the command printing the response on stdout. `none`
  is the default. Say that the pass runs one once per head on this computer, for a worker that
  parks naming it, from a clean checkout of the default branch it keeps under the state directory,
  fetched before each run (never the ticket's worktree or the user's own checkout), exactly as
  written with nothing from the park added; that it saves up to 1 MiB of its output where the
  requeued worker reads it as an untrusted response; that the command must install and write
  nothing in that checkout; and that nothing that writes to a live system belongs here. For each,
  ask whether the call costs money (a POST to a model API, say). A paid one needs both caps, a £
  per call and a £ per day, recorded as `` `<name> [£0.10/call, £2/day]: <command>` ``: ask for
  both, and write no paid entry without them (the config check refuses a bracket missing either).
  Say that a worker parks with its estimate beside the name (`gateway-chat (est £0.03)`), that the
  pass runs the call only within both caps and logs each one to the repo's spend log, and that a
  park with no estimate, or over either cap, comes to the user naming the estimate or the day's
  spend. Ask too for each log or bucket the user reads after a merge (a nightly job's log, a bucket's
  file list), as a script in the repo that only reads: a merged ticket's follow step may name such an
  entry, and the pass then runs it once a day, for up to 14 days, and has a checker judge what it
  printed. Say that adding the entry is the permission: no run asks again, and a paid entry is never
  run for a follow step.
- **Pre-merge steps.** Search the repo instructions and the workflows for a step a person must take
  before a PR can go green, that a check or a step in one tests ("apply the migration to staging
  before merging": a schema check run against the real staging database). Propose each for §4
  Pre-merge steps as `` `<check or step>: <the step>` ``, named exactly as the run shows it; the user
  confirms each, and `none` is the default. Say that autopilot never sends a PR red on one of these
  to a fix worker: it is put to the user as stuck, naming the step.
- **Person-step labels.** Ask which labels the team puts on a ticket that is the user's own step (a
  production deploy, an account set up), e.g. `ben-step`, and record each as one span in §4
  Person-step labels; with none named, or with Tracker `none`, write `none`. Say that autopilot admits a ticket
  carrying one parked as the user's step, so no worker spawns on it, and builds a ticket it blocks
  now, merging it only once the step is Done.
- **Person-input labels.** Ask which labels the team puts on a ticket that is the user's own step
  whose output a build reads (a fixture, a recorded response, a key), suggesting `ben-input`, and
  record each as one span in §4 Person-input labels; with none named, or with Tracker `none`, write
  `none`. Say that autopilot parks a ticket carrying one as the user's step, as a Person-step label
  does, but holds the build of a ticket it blocks until the step is Done; a ticket labelled both is
  an input.
- **Append-only paths.** Ask which files tickets only add to, such as a locale file each ticket adds
  its strings to, suggesting `none`, and record each glob as one span in §4 Append-only paths (e.g.
  `` `messages/*.json` ``); with none named, write `none`. Say that autopilot does not count two
  tickets sharing only such files as a collision, so they run side by side, and that any other
  shared file still collides.
- **Stale-check paths.** Re-detect Branch protection first: a config written before branch
  protection's "must be up to date" (`strict`) was turned off still says so. Only where the branch
  need not be up to date, propose the files whose change on the base leaves a PR's checks stale: the
  lockfiles present (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `uv.lock`) and a schema
  the build generates code from (`prisma/schema.prisma`), one glob per span. The user confirms each;
  `none` is the default, and the row is `none` where the branch must be up to date. Say that before
  merging a green PR the merge driver diffs its merge base against the base, and where a listed path
  changed it updates the branch under §3 `pr-update-branch` (else asks the user to) and merges once
  green at the new head, so each such update costs one more CI run on that PR.
- **Main deploys production.** Ask whether a merge into §0 Default branch deploys production (a
  Vercel or other host's production branch, a deploy workflow on push to it), proposing `yes` where
  §4 Production names the default branch as what it deploys from, else `no`, and write the answer to
  §4 Main deploys production. Say that the merge driver merges a green, clean-reviewed desk PR no
  ticket owns into the default branch only at `no`; at `yes`, or unset, it raises one needs-you item
  for each such PR and leaves the merge to the user.
- **Dependabot merge.** Where `.github/dependabot.yml` exists, ask which Dependabot PRs the merge
  driver may merge once green and clean-reviewed at their head, outside §4 Merge holds: `patch`,
  `minor` (patch and minor), or `none`, the default; write the answer to §4 Dependabot merge. With no
  Dependabot config, write `none` without asking. Say that the bump is read from the PR's title, so a
  major bump or a grouped update is never merged, and that where §4 Main deploys production is not
  `no` each such PR still waits on the user's one merge-or-leave tap in needs-you.
- **Evidence workflow.** Look in the workflows for one that takes a PR's screenshots and writes them
  into its body (a `workflow_dispatch` with a `pr` input that replaces `_drag <file>_` cells, e.g.
  `pr-evidence.yml`). Where there is one, propose it for §4 Evidence workflow as `` `<file>.yml` ``;
  `none` is the default. Say that the autopilot pass starts it once per head for a draft whose body
  still has `_drag` cells and an `evidence` block, so those screenshots are never put to the user
  while it can take them.
- **Preview database.** Where the repo has migrations and its previews read a shared staging
  database (a Neon or other branching database host, a preview env file or a Vercel project whose
  Preview database variable is staging's), ask how the user gives a migration PR a database of its
  own, and write it as §4 Preview database, one `` `<step>: <command>` `` span per step (`create`,
  `migrate`, `seed`, `override`, `rebuild`, `delete`) with `{branch}`, `{db}` and `{pr}` for the PR's
  branch, its database branch and its number. Propose commands only from what the repo already
  has (its scripts, its database host's CLI); never invent a project id, a variable name or a
  connection string, which are the user's. `none` is the default, and a migration PR's evidence is
  taken as before. Set, it goes with §3 `worker-preview-db`.
- **Merge holds.** Search the repo instructions for steps a person must do before merging certain
  changes ("before merging backend changes run `./scripts/build-lambda-images-local.sh`"). Propose <!-- prose-ok: an example of a repo's own script -->
  each as `` `<glob>: <why>` ``, e.g. `` `backend/**: build and push Lambda images first` ``; the
  user confirms or writes `none`. **The row must be set**: `none` is a fine answer, but while it is
  unset the merge driver refuses to start and clearance parks every PR. Say that clearance never merges a held PR, and
  autopilot merges one only when `merge-hold-routine` is `yes` and the hold's check passed at that head;
  otherwise they report it with the reason and a person merges.

  **Only a step a person must take stays a person's hold.** Sort each proposed item with the same
  classifier needs-you reads:

  ```bash
  node ~/.claude/desk/bin/gate.mjs hold-kind '<glob>: <why>'   # prints <kind>\t<item>
  ```

  - **`person`**: its reason names one of the five ask classes (money or billing, legal or
    compliance, production or staging and their data, credentials, cost-bearing customer copy, a fact
    only the user holds), an approval or sign-off, a deploy, publish or migration, or a change to the
    checks. Propose it as it is, with no check. The classifier reads words, so a step that is
    plainly a read or check an agent can run, in none of the ask classes, can print `person` on an
    incidental word ("read the dry-run comment listing the pages it would publish"): treat that one as
    `agent` below. Once it names a hold check desk ships, `hold-kind` prints `check` whatever its wording.
  - **`agent`**: a read or check an agent can run ("skim the Confluence Sync dry-run comment before
    merging a PR that touches an e2e spec"). Where a hold check desk ships performs it
    (`desk/bin/host-actions.mjs`, a handler marked `hold`), propose the item as
    `` `<glob>: <why>; desk checks: <handler id>` `` with §3 `merge-hold-routine` `yes`. Where none
    does, say so: the user keeps it as their hold or leaves it out. Never write command text into the
    item (`; desk runs: <command>`): desk refuses it when config is read, and `hold-kind` prints
    `refused`.
  - **`check`**: it already names a hold check desk ships; propose it as it is.
  - **`refused`**: it carries command text or names an id desk does not ship. Propose the rewrite
    above where a shipped hold check performs the step; otherwise drop the `; desk …` part and keep it
    as the user's hold.

  The user can force a hold to be a person's whatever its wording: `person only` anywhere in the
  reason makes `hold-kind` print `person`. The classifier reads words, so where an item `hold-kind`
  prints as `agent` is in one of the ask classes all the same (a fact only the user holds, copy
  whose length costs money), or the user says the step is theirs, add `; person only` to its reason
  and propose it with no check: never name a check for it, and never leave it out.

  **Then propose the holds on how CI checks things**, so a PR that changes the checks is never
  merged without a person. These are defaults the user confirms or declines one by one; a
  declined one is simply left out of the row. Propose each that the scans found, with its reason:

  | Found | Propose |
  |---|---|
  | `.github/` | `` `.github/**: changes CI workflows or repo settings, which decide what a merge is checked against` `` |
  | `.githooks/` | `` `.githooks/**: changes the committed git hooks that check a push` `` |
  | `scripts/desk/` | `` `scripts/desk/**: changes the checks the pre-push hook and the desk gate run` `` |
  | a committed `CODEOWNERS`, ruleset or protection file outside `.github/` | `` `<its path>: changes who must review, or what protects the branch` `` |
  | `package.json` with a `scripts` section | `` `package.json#scripts: changes the commands CI runs` `` |
  | `tsconfig*.json` | `` `tsconfig*.json: changes what the typecheck checks` `` |
  | a lint config (`eslint.config.*`, `.eslintrc*`, `biome.json*`, `.oxlintrc*`, `ruff.toml`, `.flake8`, `mypy.ini`) | `` `<its name or glob>: changes what lint checks` `` |
  | a test config (`vitest.config.*`, `jest.config.*`, `playwright.config.*`, `pytest.ini`, `tox.ini`) | `` `<its name or glob>: changes what the tests run` `` |
  | a `jest` or `eslintConfig` key in `package.json` | `` `package.json#jest: changes what the tests run` `` / `` `package.json#eslintConfig: changes what lint checks` `` |
  | a `test:` block in `vite.config.*` | `` `vite.config.*: changes what the tests run (and the build)` `` |
  | lint or test config in `setup.cfg`, or `[tool.ruff]`, `[tool.pytest…]` or `[tool.mypy]` in `pyproject.toml` | `` `<that file>: changes what lint or the tests check` ``, saying that every edit to the file is then held |

  `package.json#scripts` holds a PR only when it changes the `scripts` key, so a version-only bump of
  `package.json` and its lockfile still merges on its own (any `<file>#<key>` holds a JSON file only
  when that key changes; dotted for a nested key). A lockfile is **not** held by default: ask once
  whether dependency updates should wait for a person too, and only on `yes` add
  `` `<the lockfile>: dependency changes are merged by a person` ``. The key form reads JSON only,
  so a TOML or INI file holding check config is held whole: for `pyproject.toml` that includes every
  dependency bump, which the user weighs before confirming.

  **A hold on a code-owner approval is proposed only where someone other than desk owns the path.**
  The merge driver reads any reason naming a code owner (`code owner`, `codeowner`, `CODEOWNERS`, in
  any spelling) as that approval, and treats it as met when every owner of every held file is the
  desk account: the §1 GitHub handle (`gh api user --jq .login` above), the account the merge driver
  merges with. So before proposing one, read the whole CODEOWNERS (the first of `.github/CODEOWNERS`,
  `CODEOWNERS` and `docs/CODEOWNERS`; the last matching pattern owns a file) and compare each path's
  owners with that account. A team counts as someone else.

  - **Only the desk account owns the path:** do not propose a hold whose reason is a code-owner
    approval. Nobody else can give it (an author cannot approve their own PR), so it would hold
    nothing. If the user asks to hold the path anyway, ask what policy the path stands for ("pricing
    changes are signed off by finance") and write that policy as the reason,
    `` `<glob>: <the policy>` ``, with no mention of code owners or CODEOWNERS: a reason that names
    one is read as the approval and met, and the PR merges unheld.
  - **Someone else owns the path:** a code-owner approval hold naming that owner may be proposed,
    e.g. `` `billing/**: code-owner approval from @acme/finance` ``. The merge driver holds it,
    naming the owners other than the desk account.
- **Merge method.** From the repo's allowed methods (`allow_squash_merge`, `allow_merge_commit`,
  `allow_rebase_merge`) and the merged-PR history: a merge commit with **two parents** is `merge`;
  one parent is `squash` (or `rebase`, when only rebase is allowed). Propose the method the last 20
  merged PRs mostly used, provided the repo still allows it; say the split, e.g. "18 merge commits,
  2 squash".
- **Toolchain.** From the lockfile and `packageManager` (`pnpm-lock.yaml` → pnpm; `mise.toml` or
  `.tool-versions` → Command prefix `mise exec --`, else `none`), and the `scripts` in
  `package.json` / `turbo.json` / `pyproject.toml` / `Makefile` for the command rows. A Python
  project in any directory other than the root (a `pyproject.toml`, `uv.lock` or
  `requirements*.txt` there: `apps/api/`, but also `backend/`, `services/` or `api/` at the top
  level) gets its own command items in its directory, e.g. `` `backend: uv run pytest` ``, and its
  `alembic.ini` a §4 Database migrate candidate. **It also gets its own §4 Install item**, beside
  the JS one, or a worker's worktree has no virtualenv and every backend ticket parks: with a
  committed `uv.lock` (`git ls-files <dir>/uv.lock`, not just on disk) propose
  `` `<dir>: uv sync --frozen` ``. With no committed `uv.lock`, ask how dependencies are installed
  there rather than proposing a command: a plain `uv sync` writes a new lockfile into every
  worktree, and `git status` is then never clean. Propose, then
  confirm; a guessed test command that does not exist wastes a worker's whole run.
- **Dev server.** One item per app a ticket can change a screen in, not only the main one: for
  every directory another command row names (Lint, Typecheck, Unit tests, Build, …) whose
  `package.json` has a `dev` script, propose `` `<dir>: <its dev command>` `` through the package
  manager as its scripts run it, with the port flag in the row's note, e.g.
  `` `apps/portal/apps/web: bun run dev` `` (the app takes `-p <port>`). A worker is refused any
  dev command the row does not hold, so a ticket in a missing app gets no local screenshots and
  parks. A root item that filters to the app (`--filter <its package name or path>`) already serves
  it, and the root itself is never a missing app. `desk-env drift` names each such directory `NODEV` after the row is written; propose its
  item on every run, a re-run's included, and the user confirms or declines each.
- **Related tests.** For each Unit tests item, the same runner in its related form, in the same
  directory: Vitest `vitest related --run --passWithNoTests`, Jest `jest --findRelatedTests
  --passWithNoTests` (through the package manager as the Unit tests item runs it, e.g.
  `` `pnpm vitest related --run --passWithNoTests` ``; the flag makes a change no test imports pass).
  Workers append the changed files to a Vitest or Jest item. For pytest, propose an affected-set
  command only where the repo already has the plugin (`pytest-testmon` in its dependencies:
  `` `apps/api: uv run pytest --testmon` ``); otherwise leave that suite out, and a change under it
  runs that suite in full. A turbo or nx script that fans out over packages has no related form:
  propose each package's runner in its directory, or `none`. `none` keeps workers on the full
  suites, and changes nothing else.
- **Related lint.** For each Lint item that runs ESLint over a whole package (`eslint .`, or a lint
  script that does), the linter alone with the same flags, in the same directory, through the package
  manager's binary runner, e.g. `` `packages/web: bunx eslint --max-warnings=0 --no-warn-ignored` ``
  for a `` `packages/web: bun run lint` `` whose script is `eslint . --max-warnings=0`. With
  `--max-warnings` and a flat config (an `eslint.config.*` in the item's directory or above it), add
  `--no-warn-ignored`: a changed file the config ignores warns, and the warning fails the run. An
  `.eslintrc` run rejects that flag, so leave it out there. Workers append the
  changed files their linter reads, and a lockfile or config change still runs Lint in full. Call
  ESLint, not the script: a script that also runs stylelint would hand it the same files.
  `desk-env drift` prints the item as `FULLLINT`. `none` keeps workers on the full Lint.
- **Full lint before push.** `ci` where a §4 Required checks entry runs the lint and Related lint is
  set, so a worker's pre-push check lints its changed files and CI the rest; otherwise `local`.
- **Timezone tests.** Where the tests run under more than one time zone (a Jest config with a
  project per `TZ`, a package script that sets `TZ=`, or a timezone matrix script), one item per zone
  as `<IANA zone>: [<dir>: ]<command>`, the command one that does not set `TZ` itself (the runner,
  not a package script that fixes the zone), e.g. `` `UTC: pnpm jest` `America/New_York: pnpm jest` ``.
  Otherwise `none`.
- **Suite weight.** `heavy` unless every item that runs under the test lock is light on memory:
  each Unit tests, Related tests and Integration tests item (all three move to the light lock).
  Light is shell tests, small node or Python scripts, a headless browser driven one page at a time.
  A Jest or Vitest suite of any size, a database-backed integration suite, or anything that has
  needed the Test worker cap, is `heavy`. Propose `light` only with a
  reason the user confirms. `light` moves the repo's suites off the test lock the heavy suites and
  typechecks share, onto a box-wide light lock of their own. Where the repo's committed
  `.claude/settings.json` sets `env.DESK_SUITE_WEIGHT`, that value wins on every machine: propose
  the row as it says, and `desk-env drift` names a row that disagrees.
- **Codegen.** Always ask. The commands that regenerate code a fresh worktree or a schema change
  needs, one span each in the Build form: a `generate` script, `prisma generate` where there is a
  `schema.prisma`, an OpenAPI or GraphQL codegen step. Workers may run exactly these and nothing
  wider, with no lock. `none` is a fine answer, and changes nothing.
- **Generated files.** Propose the tracked files a command writes: what §4 Codegen, a docs or client
  generator or a test run rewrites, and files whose header says they are generated, as the narrowest
  globs that cover them (`` `docs/reference/**` ``). Say that with §3b "Unblock pass" `on` desk
  discards uncommitted changes to them, their diff saved first, where they alone freeze a worktree, so
  a file anyone edits by hand never goes in. `none` is the default, and discards nothing.
- **Storybook.** Propose it where a package has a `.storybook/` folder: the static build (`storybook
  build`, often a `build-storybook` script), never `storybook dev`, in its directory and through the
  package manager as its scripts run it, e.g. `` `apps/web: pnpm build-storybook` ``. Workers run
  exactly this under the browser lock, then compare each saved canvas board with its story. `none`
  where there is no Storybook.
- **Baseline checks.** Propose `off`. `on` is for a repo whose batch bases carry typecheck or lint
  errors workers should not have to clear: an autopilot batch with a base records them before it
  spawns and workers fail only on errors they add. It reads tsc, ESLint's default format and mypy;
  say that any other Typecheck or Lint output runs in full, as does output a task runner prefixes
  (turbo, `pnpm -r`), so propose one item per package there, and that CI still runs the full checks.
- **Acceptance specs.** Always ask. Two spans: the directory an epic's acceptance specs go in, then
  the command that runs some of them, with `{ids}` where the criterion ids go, in the Unit tests
  form, e.g. `` `tests/acceptance/` `pnpm vitest run tests/acceptance -t "{ids}"` `` or
  `` `tests/acceptance/` `uv run pytest tests/acceptance -k "{ids}"` ``. Propose the repo's own
  runner filtered by test name, and say the specs are titled with their criterion id. Set, an epic
  run on a batch base goes through autopilot feature mode; `none` is a fine answer, and keeps every
  epic an ordinary batch.
- **Pre-push checks.** From the steps the CI workflows run on a pull request, take the fast,
  local ones (code generation, format, lint, typecheck) and map each onto the repo's own command
  (a `package.json` script, a Makefile target), one span each in the Unit tests form, generate steps
  first: `` `pnpm prisma generate` `pnpm biome ci` `pnpm turbo type-check` ``. Leave out anything
  that needs a database, a browser, secrets or a deploy, and any suite too slow to sit in front of a
  push: the aim is about 90 s on this computer. Say which CI step each item came from and which
  steps you left out and why. Write an item exactly as the Typecheck or Unit tests row writes it when
  it is the same command, so it takes the test lock. `none` is a fine answer.
- **Merged-tree check.** Only for a rule two branches can each pass and their clean merge can break.
  **A repo with a migrations folder** (`alembic.ini`, a `migrations/` or `versions/` directory,
  numbered migration files) **gets a migration-heads check proposed** whenever the row is empty: a
  command that fails on more than one migration head or a repeated revision number, e.g.
  `` `apps/api: uv run python scripts/check_migration_heads.py` `` (the repo's own script if it has
  one; otherwise say it is a script to add in its own PR). Give the reason with it: two PRs that each
  add the next revision are each green and merge cleanly, so without this check the merge driver
  lands both and the default branch is left with two heads. It must run in a plain checkout with no
  database, env files or install, so propose only a command that does. With no migrations, `none`
  is a fine answer.
- **PR-description checks.** A workflow step that reads `github.event.pull_request.body` (or a
  `PR_BODY`-style variable set from it) and runs a script is the candidate: propose that script's
  command, e.g. `` `node scripts/check-pr-body.mjs` ``. desk-pr runs it with the draft body's file <!-- prose-ok: an example of a repo's own script -->
  path appended, so **read the script** and say whether it accepts a file path. One that reads only
  the event or an environment variable cannot run before the PR exists: propose `none` and say that
  adding a file-path argument is a change to the repo, for its own PR. No such step: `none`.
- **Env files.** The `.env*` files the primary checkout has that a fresh worktree lacks
  (`git -C <root> ls-files --others --ignored --exclude-standard | grep -E '(^|/)\.env'`). Names
  only; never read them.
- **Env placeholder prefixes.** Propose the default, `` `dummy` `placeholder` `test_` ``: a key-named
  variable whose value starts with one is kept in a worktree's copy. Add another only where the user
  names it or a tracked `.env.example` shows it (`` `changeme` ``). `none` keeps no placeholder.
- **Test sign-in.** Always ask, once per app a §4 Dev server item names, the second app of a
  monorepo included: propose one item per app in the Dev server form, `` `<dir>: <email>` `` (bare
  for the root), e.g. `` `apps/portal/apps/web: <email>` ``, and say what the user must hold: an
  existing user in that app's development auth instance (never production, never a new one) who
  already holds the grant its signed-in pages need, so a worker can sign in as them for screenshots.
  The email is a fact only the user has: never guess one, and never take a password. A user the
  repo's seed files create is read, not guessed: offer it as the Recommended option. `none` is a
  fine answer where no app has a page behind sign-in, and `` `<dir>: none` `` for an app other than the
  root that has none while another does. `desk-env drift --app <dir>` names an app with
  a Dev server item and no item here `NOSIGNIN`; propose its item on every run, a re-run's
  included.
- **Test sign-in permissions.** For each app with a Test sign-in item, ask which permissions its
  signed-in pages need that user to hold in its Clerk `public_metadata.services`, as
  `` `<dir>: <PERM>, <PERM>` ``; the names are the user's to give, never guessed from the code.
  `none` (the default) skips the check. `desk-env drift --app <dir>` reads the user with the app's
  development key and names each one it lacks `NOPERM`.
- **Database URL variable.** **Every** variable name in those env files (and `.env.example`) that
  holds a database URL or name, e.g. `` `DATABASE_URL` `DATABASE_URL_UNPOOLED` `GYGG_DB_NAME` ``,
  one span each, from the name scan above; never read a value. Missing one matters: a worker's
  worktree has each listed variable repointed at its own database or blanked, and an unlisted one
  keeps whatever the copied env file says. **Unset blocks worker setup** (`setup-worktree.sh`
  refuses to make a worker worktree nobody has named the database variables for); write `none` only
  when the repo has no database at all.
- **Local database.** Exactly one of two forms, because the scripts parse it: `` `postgres container
  <name>` `` (a running Postgres container per-ticket databases can be created in), or `none` (a
  hosted database, or none at all). Anything else is not automated: workers then get no per-ticket
  database. **If it is `none` but the env
  files hold a database URL, warn plainly**: that URL is shared (often staging or production), and
  autopilot workers will get every §4 Database URL variable **blanked**, so they cannot run
  database-backed tests or migrations at all.
- **Health fixes.** For each machine health check this repo can fail on that one plain command
  fixes, a span `` `<check id>: <command>` ``: with a `postgres container <name>` Local database,
  propose `` `database: docker start <name>` `` (or the engine's own start, `` `database: orb start` ``
  under OrbStack); otherwise `none`. A pass runs it once per failure, unattended, so write it
  through `desk-env row set health-fixes …`, which refuses a check id desk does not have, a check
  named twice and any command that raises privileges (`sudo`, `doas`, `su`, `pkexec`). Never offer
  a sudo form, or a way around that refusal: say the check is left to the person instead.
- **Local review command.** Offer what the repo ships first (a review skill in `.agents/skills` or
  `.claude/skills`), then `/desk-review`, then `/code-review`, then `none`. With `/desk-review`,
  propose §4 Clean review verdict `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0`.
- **A counts-form Clean review verdict beside a command that posts no verdict marker.** Compare the
  two rows whenever you reach either. A §4 Clean review verdict of `key=value` counts reads only a
  `desk-review:verdict` marker, which `/desk-review` posts and `/code-review` does not; a review skill
  the repo ships posts one only where its `SKILL.md` names that marker. Beside any other command, say
  that the pair can never read clean, and offer `/desk-review` for §4 Local review command as the
  recommended fix, or a plain-text §4 Clean review verdict that the command states. Do not write the
  pair as it stands without saying so: a worker would run `/desk-review` in the command's place, and
  the pass logs the contradiction once.
- **Review bar.** `default` unless the repo has its own bar file (search `review-bar`, `REVIEW.md`,
  a review section in `CLAUDE.md`); then its path. Offer to copy desk-review's
  `references/review-bar.md` into the repo as a starting point only if the user asks.
- **Review domain experts.** List the repo's own skills (`.claude/skills`, `.agents/skills`) whose
  description is domain knowledge rather than tooling (pricing, trading, property, regulation), and
  propose a `` `<glob>: <skill>` `` for each, the glob being the code that domain lives in (find it
  with `git ls-files | grep -i <domain word>`). The user confirms each; `none` is a fine answer.
  **A repo with UI** (the design scan found components or tokens) also gets the UI default, the
  globs narrowed to where its frontend code lives: `ui-designer` on component and style files
  (`` `**/*.{tsx,jsx,vue,svelte,css}: ui-designer` ``), `ux-designer` on component files, and
  `ux-copywriter` on its copy files: its message catalogues (`git ls-files | grep -iE
  'messages|locales|i18n'`, e.g. `` `messages/**: ux-copywriter` ``), or the component globs where
  copy lives inline. Each is declinable like any other rule.
- **People.** For a solo repo propose `you` in every role and say so. For a team repo, propose from
  collaborators and CODEOWNERS; the user names the roles. Name every code reviewer with their GitHub
  handle: a PR the user opened needs the approval of one who is not the user.
- **Environments you cannot reach (§4).** Unless Staging and Production are both `none`, ask which of
  the two the user holds no credentials for (`staging`, `production`, or `none`) and, for each one
  named, who has them: the Staging owner or Production owner row of §4 People, where `none` leaves it
  to the Infra and security owner. needs-you then lists a step that needs them as that person's.
- **Git author (§1).** Propose the most common identity on the user's own commits across every
  branch, from the detect block: it leaves out commits GitHub committed (squash and web merges, whose
  author is the `id+login@users.noreply.github.com` address GitHub stamps), which fill a squash-merge
  repo's default branch. When `git config user.email` differs from the proposal, show it beside it.
  With neither a GitHub login nor a `git config user.email`, it prints nothing: ask for the identity.
- **AI attribution.** Propose `allowed` if recent commits already carry a Claude trailer (the repo's
  own instructions then decide the wording), otherwise ask. If the user picks `forbidden`, offer to
  also write `{"attribution": {"commit": "", "pr": "", "sessionUrl": false}}` into the repo's
  `.claude/settings.local.json` (backed up first), so Claude Code does not add it in the first place;
  the hook is the backstop. Where §3b Worker location is `cloud`, say this too: a Claude Code cloud
  session reads the repo's checked-in `.claude/settings.json`, not `settings.local.json` and not this
  computer's settings, and no hook here sees its commits. So the same `attribution` setting (empty
  `commit` and `pr` strings) in the checked-in `.claude/settings.json` is what stops a cloud session
  adding it. Without it, the pass finds it on the PR and removes it itself (rewriting the commits and
  editing the body and comments) where §3 `git-force-with-lease` and `pr-edit` are `yes`, and parks
  the ticket where either is not, or the removal fails. That file is shared with
  everyone who works on the repo, so setting it is the repo owner's call, not desk's: name it, and do
  not write it.
- **Whose commits count for AI attribution.** The count in the detect block takes every author's
  commit messages line by line, so on a squash-merge repo it counts teammates' trailers, often many
  times over. "Recent commits" in the item above are the user's own: count those commits, by the
  user's §1 Git author email(s) (one `--author` each) across every branch, and the same for everyone,
  each as commits whose message carries a trailer, not lines:

  ```bash
  ai='co-authored-by: *claude|generated with \[?claude code'
  git log --all -n 200 --author='<email>' --format='%B%x00' | tr -d '\n' | tr '\0' '\n' | grep -ciE "$ai"   # yours
  git log --all -n 200 --format='%B%x00' | tr -d '\n' | tr '\0' '\n' | grep -ciE "$ai"                      # everyone's
  ```

  Propose `allowed` only when the user's own commits carry one. When only other authors' do, say so,
  with both counts, and ask, recommending nothing from them: what teammates do is not what this repo
  allows.
- **Repo instructions.** List `CLAUDE.md` / `AGENTS.md` / similar that exist; they win over §5.
- **Ticket format.** While the row is `TODO`, propose `default`: desk-jira's
  `references/ticket-template.md`, the layouts every desk path that files a ticket uses. Show its
  section list per type (Story and Task, Bug, Epic, Subtask) and write `default` once the user
  confirms. If the project's recent tickets share a different layout the team relies on, show both.
  Write the repo's own sections per type only if the user picks them. A row already set is left as
  it is.
- **Handoff directory** on WSL must be Windows-visible (`/mnt/c/Users/<name>/Downloads/`). On macOS
  propose `~/desk-handoff/`, never `~/Downloads/`, `~/Desktop/` or `~/Documents/`: macOS folder
  privacy refuses Claude Code those (EPERM), so every skill that writes there fails. Elsewhere
  `~/Downloads/`. Whatever the answer, check the agent can create a file there before writing the
  row: `mkdir -p <dir> && touch <dir>/.desk-write-check && rm <dir>/.desk-write-check`. A refusal is
  said with its error and the row is asked again; never save a directory the check refused.
  `/mnt/c` is WSL's default mount. When `/etc/wsl.conf` sets `[automount] root`, the drive is under
  that root instead (`root = /win/` gives `/win/c/Users/<name>/Downloads/`), and `/mnt/c` is empty.
- **Handoff at context %.** Propose `45`. When the session's context passes that share of its
  window, the `desk-handoff.py` hook (registered by `install.sh`) has it finish its step and write
  `.handoffs/<yyyy-mm-dd>[-n].md`, and the session after `/clear` or a compaction picks that up on
  its own. A whole number from `1` to `99`, or `0` to turn it off for this repo.
- **Handoff at context % on a 1M window.** Propose `45`, the same as the row above. A whole number
  from `1` to `99`, `0` to turn it off on 1M windows only, or empty to take the row above's value. Later, `node
  ~/.claude/desk/bin/handoff-report.mjs` measures the thresholds sessions ran under and names the
  cheapest within guardrails for either row.
- **Design canvases directory.** Propose `docs/design/`, or the directory the repo already commits
  canvases in when the design scan found one. It is relative to the repo root; a shared artifact
  link alone is not an answer, because only the account that made it can edit it. Canvases are
  published on `refs/desk/designs`, never committed to a branch: desk's PR gate and the merge driver
  refuse a PR that adds or changes a file there (`gate.mjs design-files`), naming the fix, outside
  any folder the default branch still tracks (a legacy folder stays editable). **Where the repo's
  `.gitignore` does not cover the directory**, propose adding it: `git check-ignore -v --no-index
  <dir>/.desk-check` prints nothing, or names a source other than a `.gitignore` in the repo (a
  `.git/info/exclude` or a global excludes file covers only this clone). Show the line, `/<dir>/`
  (e.g. `/docs/design/`), and write nothing until the user confirms; on a yes, commit it the way the
  pre-push hook is committed (a new branch named per §5 Branch names, pushed and opened through
  `desk-pr` under §3 `git-push` and `pr-open`). Skipped where the row is `none`.
- **Breakpoints.** Start from `390` `768` `1024` `1280` `1440` and merge in every width the design
  scan found in the repo's own code (a use-mobile hook's constant, an e2e or screenshot viewport,
  Tailwind `screens` or `--breakpoint-*`, a width that recurs in `@media` queries), deduplicated and
  ascending, one span each. Name the `file:line` each width not in the default came from. `none` for
  a repo with no UI.
- **Themes.** Propose each theme the design scan found the UI switching between (a `dark:` variant
  in use, a `prefers-color-scheme` query, a `data-theme` or `.dark` class the code toggles), one
  span each, e.g. `light` `dark`, and name the `file:line` it came from. `none` for a repo with one
  look or no UI.
- **Design system.** Propose each file the design scan found that defines tokens (a `tokens.css`,
  theme files, the Tailwind config, a CSS file with an `@theme` block, a `DESIGN.md`), one span each,
  repo-relative. `none` for a repo with no UI. **A repo with UI but nothing to put in this row
  except token values** (no `DESIGN.md`): offer to draft one from the tokens found, as a proposal
  to review. Every value in it is copied from a token file with that file named beside it (colours,
  type scale, spacing, radii, shadows, and the Breakpoints above); a value the files do not hold is
  left out, never invented. Show the draft in full and write nothing until the user confirms; on a
  yes, commit it the way the pre-push hook is committed (a new branch named per §5 Branch names,
  pushed and opened through `desk-pr` under §3 `git-push` and `pr-open`) and add `DESIGN.md` to the
  row. On a no, the row keeps the token files, or `none`.
- **codex**: only the exit code and a `CODEX_OK` in the output count.
- **What review asks for** (optional): offer to mine the last 30 review comments on merged PRs
  (`gh api repos/{owner}/{repo}/pulls/comments?per_page=100`) into §4's table. Say it reads
  colleagues' review text; skip on a `no`.

Fix what detection finds before the interview, each as the user's own action:

| Finding | Tell them |
|---|---|
| `gh` lacks `workflow` | `! gh auth refresh -h github.com -s workflow` |
| codex fails | `! codex login` |
| plugins missing or hook unregistered | re-run `./install.sh` from the desk-skills checkout, then restart |
| `.claude/agents` has no links and §4 Project subagents sync is set | offer to run that command in the repo |
| a user-level skill shadows one the repo ships | show the script's output and ask them to decide; never delete or refresh it for them |
| `desk-env default-mode` exits 1 | say exactly "defaultMode is dontAsk: the orchestrator cannot ask questions or run monitors", name the `SOURCE` file, and offer to remove it: `python3 ~/.agents/skills/desk-setup/bin/harness-rules.py --settings <SOURCE> unset-default-mode` (backs the file up first). If `SOURCE` is a git-tracked `.claude/settings.json`, the removal is a commit for the user to make instead. Either way, it takes effect in a new session |
