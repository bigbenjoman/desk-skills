# Cloud workers

A ticket that needs nothing on your computer can run in a Claude Code cloud session instead of a
local worker. It doesn't use your memory or CPU, so more tickets run at once, and your computer is
only used for what has to be local (screenshots, a local dev server, the test lock). Cloud is
opt-in: Worker location is `local` until you set it to `cloud` in `/desk-setup`.

## Set it up

Once per repo, on the Claude login desk starts cloud sessions on: the repo's Subscription login. Desk
never starts one on a second Claude login, nor while that login is at its usage limit: the fallback
order (`desk-env subscription fallback`) moves new coding work to local OpenCode Go or Codex workers
only. `/desk-setup` walks through
each step; this is the order:

1. **Write the setup script.** In the repo, run `node ~/.claude/desk/bin/cloud-env.mjs script --write`.
   It writes `~/.config/desk/repos/<owner>__<name>/cloud-setup.sh`, which pins the toolchain,
   installs dependencies, generates ORM clients, installs Playwright and pulls the compose images.
   It ends with a block that builds the desk plugin, so cloud sessions can review their own PRs. Each
   session rebuilds that plugin from the desk release you have installed before it starts work, so a
   new release needs nothing pasted again.
2. **Create the repo's own environment on claude.ai/code.** Open the environment picker, choose *New
   environment*, paste the script into **Setup script**, set **Network access**, and add the
   **environment variables** the dev server and tests need. `cloud-env.mjs hosts` lists the hosts to
   allow and the variable names, never their values. Every variable in an environment is readable
   by every session in it, so each repo gets its own environment and never shares one.
3. **Record its id in config §3b "Cloud environment".** In a terminal run
   `CLAUDE_CONFIG_DIR=<the repo's Subscription login folder> claude`, then `/remote-env`, pick the
   environment, and `/exit`; `cloud-env.mjs default-env` then prints its `env_…` id. Write the row as
   `<name> (<id>): <provides>`; where several logins each hold a copy, list every id, separated by
   commas. Claude Code takes no `env_…` id on `--environment`, so desk leaves the flag off when the id
   is the login's saved default, and otherwise passes it and is refused, rather than run in another
   environment. A login has one default, so each repo with a hosted environment needs its own login. A
   `remote.defaultEnvironmentId` in the checkout's `.claude` settings, or in your organization's managed
   settings, outranks the login's, so set none there. **Before you archive an environment**, pick its
   replacement with `/remote-env` and put the new id in the row. If the saved environment has
   been archived, Claude Code starts the session in a different one. Desk cannot see that from here, and
   the session stops only once it has checked `DESK_CLOUD_ENV`. A self-hosted environment's `ccpool_…` id
   goes in the row the same way and is always passed on `--environment`. With no id, or a Claude Code whose `claude --help`
   lists no `--environment`, every ticket runs locally, and a plan refuses two repos at `cloud` that
   name the same id.
4. **Let cloud sessions review their own PRs.** `cloud-env.mjs review --pr` opens a PR adding the
   desk plugin to the repo's committed `.claude/settings.json`. It points at
   `/opt/desk-skills-marketplace`, which exists only in the cloud environment, so local sessions
   ignore it. Until it merges, each cloud PR needs a local review try.
5. **Smoke it.** `node ~/.claude/desk/bin/cloud-smoke.mjs` starts a real cloud session and checks
   the environment, toolchain, services, migrations and seed, the dev server, one unit test and one
   signed-in browser test. Set Worker location to `cloud` once it passes. Cloud sessions start in
   Auto (`--permission-mode auto`) unless §3b "Cloud sessions start in Auto" is `off`; the smoke's
   `permission-mode` line says whether its session ran in Auto. Where it did not, the CLI ignores the
   flag, and the mode dropdown on the session's claude.ai/code page is the only way to Auto.
