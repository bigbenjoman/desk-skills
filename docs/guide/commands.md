# Commands on your PATH

`install.sh` puts these in `~/.local/bin`. Add that directory to your `PATH` if it is not already there; a
normal `./install.sh` run warns when it is missing.

| Command | What it does |
|---|---|
| `desk-env` | Finds the config for the repo you are in: `desk-env where` names the slug and file, `desk-env get <row>` reads one row, `desk-env diff` lists settings that differ from their defaults, `desk-env promises` says whether each flow desk promises runs on its own still does on this computer |
| `desk-jira` | Every tracker read and write the skills make: `get`, `search`, `comment`, `transition`, `create`, `edit`. `desk-jira --help` lists them all; each write is gated by its own §3 permission |
| `desk-gh` | A read-only `gh api` call: `desk-gh read <path>` |
| `desk-codex` | The codex calls a review makes: `desk-codex probe`, `finder` or `refuter` |
| `desk-q` | The live view of every autopilot queue: see [desk-q](desk-q.md) |
| `levers` | Decides or undoes a lever by hand: `levers decide <repo> <lever> off\|trial\|<value>` (`trial --share 50%` starts a quality-risk lever's trial at that step of its ramp), `levers undo <repo> <lever>`, and `levers clear <repo> worker-model <arm>` lets an arm stopped for harm draw again; `levers replay <repo> <results.json>` records a reviewer replay, and `levers approve <repo> finder-model sonnet-light` your approval of it; `levers route <repo> repairs --cap-usd <n>` lets the model router choose the model of a repo's review repairs once its pilot report passes, and `levers route <repo> off` puts the previous rules back |
| `levers-view` | Rebuilds the Levers data: `levers-view build` |
| `skills-upstream` | Checks and upgrades the pinned third-party skills in `vendor/sources.json` |
