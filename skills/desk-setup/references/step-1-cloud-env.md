# desk-setup step 1: the cloud environment

Read when §3b Worker location is `cloud` (with or without a `local=<n>%` share), or the person's answer is switching it to `cloud`. The step
table in `../SKILL.md` names this file for it. `$CE` is `node ~/.claude/desk/bin/cloud-env.mjs`, run
in the repo.

### Cloud environment

Worker location `cloud` needs a working Claude Code cloud environment of this repo's own, and claude.ai
has no API to create or edit one. So this step writes what the person pastes, then checks what they
made. **The row is written as `cloud` only once the cloud smoke exits 0.** Until then it stays at what it
held (`local` for a new config), and you say so.

**One environment per repo, never shared.** Every variable set in an environment reaches every session
started in it, so an environment that served two desk repos let each repo's sessions read the other's
secrets. desk starts each session only in the environment whose id §3b Cloud environment names, so this repo's environment holds this repo's script and variables alone. A plan refuses
where two repos at `cloud` name the same id, and with no id every ticket stays local.

1. **The setup script.** Run `$CE script --write`. It writes `$CREDS/cloud-setup.sh` (this repo's config
   folder, from `desk-env where`) and prints it. It finds the checkout by search, installs
   the toolchain pins directly (not through mise), runs the lockfile's install, the ORM client
   generate step, Playwright's browsers, and points Docker at `mirror.gcr.io` before pulling the
   compose images, each only where the repo has its marker. A `.tool-versions` pin for any tool
   but node, bun and python gets a step saying it is not installed: name each one, so the person
   adds its install above the block. Show the script, then say:
   - create a new environment for this repo alone in claude.ai/code's environment settings, on the
     account this repo's Subscription row names (`desk-env subscription`), and paste it whole into
     its **Setup script** field. Never add it to an environment another desk repo uses: an older
     environment holding several repos' blocks keeps serving those repos, and this repo gets its own.
     On a re-run, replace each block between this script's own guard lines with its new copy, and
     keep any other person's `desk usage hook <installer>` block (below) as it is.
   The script ends with the `desk plugin desk@desk-skills` block, the same for every repo: it clones
   bigbenjoman/desk-skills (public) and builds the desk plugin at `/opt/desk-skills-marketplace`, the
   path a cloud session can fetch it from. After it comes the `desk usage hook <installer>` block: it
   installs a user-level Stop hook and this computer's public usage key (the private half stays in
   `cloud-usage-key.json` beside the repo configs), so each desk cloud session pushes its usage,
   encrypted, to a branch under `desk-usage/`, and the pass collects it into the usage ledger and
   deletes the branch. Another person who also starts this repo's sessions adds their own block to its environment,
   after this one, and a re-run by either of you leaves the other's block in place.
1a. **The environment's id.** §3b Cloud environment records it as `<name> (<env_… id>): <provides>`,
   or `(<id>, <id>)` where several logins each hold a copy. Claude Code refuses an `env_…` id on
   `--environment`, so a start works only where it is the login's saved default. Have the person run, in their own terminal, the
   command `$CE default-env` names for the repo's Subscription login, type `/remote-env` and pick this
   repo's new environment; `$CE default-env` then prints `OK … cloud sessions start in environment
   <id>`. That `env_…` id goes in the row at step 5. Say that before they archive this environment
   they must pick its replacement with `/remote-env` and change the row, or its sessions start in
   another environment and stop there. A self-hosted environment's `ccpool_…` id goes in the row as it
   is, with no default to save. Check `claude --help` lists `--environment`:
   where it does not, say the installed Claude Code is too old to name an environment, so every
   ticket stays local until it is updated.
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
   plainly: set only this repo's variables in its environment, since every variable there reaches
   every session started in it.
3. **The first start.** Run `$CE first-start`. It starts `claude --cloud` under this repo's
   Subscription login, in the environment the row names once it holds an id, and in Auto mode as
   every desk cloud session starts (unless §3b "Cloud sessions start in Auto" is `off`), so a
   first-run prompt (allowing environment variables) is answered now, not by a background start that
   nothing answers. Where it prints a command to run instead, ask the person to run it in their own
   terminal and answer what it asks, then go on. Where it says this Claude Code will not start a
   cloud session in Auto mode, ask the person to update Claude Code, then run it again.
4. **The smoke.** Run `node ~/.claude/desk/bin/cloud-smoke.mjs` in the repo once the person says the environment is
   saved. It starts a smoke session under the same login, in the environment the row names, that checks the environment, toolchain,
   services, migrate and seed, the dev server, one unit test and one signed-in browser test, as this
   config's §4 rows name them, and reads its results from a scratch branch it then deletes. Show
   every line it prints. Exit 0: write Worker location `cloud`, or `cloud local=<n>%` where the person
   wants a share of the cloud-able tickets (n from 1 to 99) kept on this computer, so the levers that
   need local workers can trial on them (ask: all in the cloud, or a share here, and how much).
   Otherwise: keep the row, name each
   `FAIL` line with what to change (the setup script, network hosts, a variable), and offer to run
   the smoke again once it is changed. A `FAIL environment` saying no `desk setup:` line appeared
   means the session ran without the script: check the row's id is this repo's environment (1a).
   The smoke session always starts with `--permission-mode auto`, and its `permission-mode` line
   says which mode it ran in; it passes or fails nothing. `ok` means cloud sessions start in Auto
   while §3b "Cloud sessions start in Auto" is `on`, its default. A `NOTE` naming another mode means
   `claude --cloud` ignores the flag: say so, and that the only way into Auto is then the mode
   dropdown on each session's claude.ai/code page. A smoke whose start the CLI refuses
   `--permission-mode auto` on fails, naming the flag, and no session starts without it: ask the
   person to update Claude Code, then run the smoke again.
   The smoke also probes the session, and none of this passes or fails it either. `--model <model>`
   and `--effort <level>` are passed to `claude --cloud`; a flag it refuses is named in a `NOTE` with
   the CLI's message and the session starts without it. The `PROBE` lines name the session's
   variables (names only), whether `~/.claude` exists and its settings files, and the usage window
   keys it reports. The session pushes one commit to a `desk-usage/` branch, and the smoke says
   whether that started any workflow run or deployment, then deletes the branch; one it cannot delete
   is named with the command to delete it. Every run's result is kept as JSON at the `result` path
   it prints.
