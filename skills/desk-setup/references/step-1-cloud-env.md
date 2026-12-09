# desk-setup step 1: the cloud environment

Read when §3b Worker location is `cloud` (with or without a `local=<n>%` share), or the person's answer is switching it to `cloud`. The step
table in `../SKILL.md` names this file for it. `$CE` is `node ~/.claude/desk/bin/cloud-env.mjs`, run
in the repo.

### Cloud environment

Worker location `cloud` needs a working Claude Code cloud environment for this repo, and claude.ai
has no API to create or edit one. So this step writes what the person pastes, then checks what they
made. **The row is written as `cloud` only once the cloud smoke exits 0.** Until then it stays at what it
held (`local` for a new config), and you say so.

1. **The setup script.** Run `$CE script --write`. It writes `$CREDS/cloud-setup.sh` (this repo's config
   folder, from `desk-env where`) and prints it. It finds the checkout by search, installs
   the toolchain pins directly (not through mise), runs the lockfile's install, the ORM client
   generate step, Playwright's browsers, and points Docker at `mirror.gcr.io` before pulling the
   compose images, each only where the repo has its marker. A `.tool-versions` pin for any tool
   but node, bun and python gets a step saying it is not installed: name each one, so the person
   adds its install above the block. Show the script, then say:
   - paste it into the environment's **Setup script** field, in claude.ai/code's environment
     settings, on the account this repo's Subscription row names (`desk-env subscription`);
   - one environment may serve several desk repos: where it already holds another repo's block, add
     this one after it, guards and all; replace only the block between this repo's own guard lines on
     a re-run. Each other repo's block is in its own `<config folder>/cloud-setup.sh`.
   The script ends with the `desk plugin desk@desk-skills` block, the same for every repo: it clones
   bigbenjoman/desk-skills (public) and builds the desk plugin at `/opt/desk-skills-marketplace`, the
   path a cloud session can fetch it from. An environment that serves several desk repos holds that
   block once. After it comes the `desk usage hook <installer>` block: it installs a user-level Stop
   hook and this computer's public usage key (the private half stays in `cloud-usage-key.json` beside
   the repo configs), so each desk cloud session pushes its usage, encrypted, to `refs/desk-usage/`,
   and the pass collects it into the usage ledger and deletes the ref. It is the same for every repo
   you run from this computer, and is held once; another person sharing the environment adds their own.
1a. **Each login's default environment.** `claude --cloud` starts in the environment `/remote-env`
   saved for the login it runs under; with none it runs in the Anthropic-hosted Default environment,
   which has no setup script. The claude.ai/code environment selector does not set it, and
   `--environment` refuses a hosted `env_` id. Run `$CE default-env`: it prints one line per login desk
   starts this repo's cloud sessions on, the repo's Subscription login and, where the repo's
   Subscription follows the default, the machine's fallback login, each with its own
   `CLAUDE_CONFIG_DIR`. For each `MISSING` line, have the person run the
   command it names in their own terminal, type `/remote-env` and pick the environment holding the
   script, then run `$CE default-env` again until every line reads `OK`.
1b. **Cloud self-review.** Run `$CE review`. It reads the default branch's committed
   `.claude/settings.json`. `ON`: cloud sessions review their own PRs; go on. `OFF`: say its line and
   its `NEED` line as they read (cloud PRs in this repo will each need a local review try). With an
   `OPEN <url>` line, an earlier offer's PR is still open: name it, say self-review starts once it
   merges, and ask nothing. Otherwise one
   `AskUserQuestion`: "Open a PR to <repo> that enables desk@desk-skills?", options *Open the PR
   (Recommended)* and *Leave it off*, the `SETTINGS` file (the `extraKnownMarketplaces` source at
   `/opt/desk-skills-marketplace` and the `enabledPlugins` entry, the rest of the file kept) as the
   first option's description. On yes, run `$CE review --pr`: it commits the file on
   `desk/enable-cloud-self-review`, cut from origin's default branch in a worktree of its own, pushes
   that branch and opens a draft PR, and prints `PR <url>`. Never commit it on, or push, the default
   branch. Self-review starts once that PR merges.
2. **Network and variables.** Run `$CE hosts`. Name each `HOST` line's host and the variables that
   point at it: on Limited network access, the person adds those hosts (the Clerk API host among
   them) or the dev server and tests cannot reach them. Then name every `VARS` name as one the
   environment needs set, by name only (with §3b Cloud environment providing `db`, it holds §4
   Database URL variable's names too). Never read out or write a value. A `SET` line, printed where
   §3b Cloud environment names an environment, is the one variable desk gives a value: the person
   sets it as printed, as each cloud prompt's first step checks it. `hosts` reads the row from the
   written config, so before step 5 writes a new or changed row it prints no `SET` line, or the old
   name: step 5 runs `hosts` again after the write for that line. Then say the `NOTE` line
   plainly: every variable in the one shared environment reaches every desk repo's sessions in it,
   so a secret set for this repo is readable by the others' sessions too.
3. **The first start.** Run `$CE first-start`. It starts `claude --cloud` under this repo's
   Subscription login, so a first-run prompt (allowing environment variables) is answered now, not
   by a background start that nothing answers. Where it prints a command to run instead, ask the
   person to run it in their own terminal and answer what it asks, then go on.
4. **The smoke.** Run `node ~/.claude/desk/bin/cloud-smoke.mjs` in the repo once the person says the environment is
   saved. It starts a smoke session under the same login that checks the environment, toolchain,
   services, migrate and seed, the dev server, one unit test and one signed-in browser test, as this
   config's §4 rows name them, and reads its results from a scratch branch it then deletes. Show
   every line it prints. Exit 0: write Worker location `cloud`, or `cloud local=<n>%` where the person
   wants a share of the cloud-able tickets (n from 1 to 99) kept on this computer, so the levers that
   need local workers can trial on them (ask: all in the cloud, or a share here, and how much).
   Otherwise: keep the row, name each
   `FAIL` line with what to change (the setup script, network hosts, a variable), and offer to run
   the smoke again once it is changed. A `FAIL environment` saying no `desk setup:` line appeared
   means the session ran without the script: go back to 1a.
   The smoke session always starts with `--permission-mode auto`, and its `permission-mode` line
   says which mode it ran in; it passes or fails nothing. `ok` means cloud sessions start in Auto
   while §3b "Cloud sessions start in Auto" is `on`, its default. A `NOTE` naming another mode means
   `claude --cloud` ignores the flag: say so, and that the only way into Auto is then the mode
   dropdown on each session's claude.ai/code page.
   The smoke also probes the session, and none of this passes or fails it either. `--model <model>`
   and `--effort <level>` are passed to `claude --cloud`; a flag it refuses is named in a `NOTE` with
   the CLI's message and the session starts without it. The `PROBE` lines name the session's
   variables (names only), whether `~/.claude` exists and its settings files, and the usage window
   keys it reports. The session pushes one commit to a `refs/desk-usage/` ref, and the smoke says
   whether that started any workflow run or deployment, then deletes the ref; one it cannot delete
   is named with the command to delete it. Every run's result is kept as JSON at the `result` path
   it prints.
