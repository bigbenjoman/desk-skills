# Autopilot worker contract: Stage 3, the command forms

Part of the autopilot worker contract, read before you run anything but `desk-env`, `desk-jira`, a
reading tool or a `git` read, at any stage (the core says so), and by a session that starts after
Stage 3. It binds exactly as the core does.

## 6. Command forms that are silently denied

Permission rules match the string you write, not the file it resolves to. Prefer the plain form:

Your settings are an **allow-list**: anything not named here is refused.

- `desk-jira …`, `desk-env …`: plain names; no `VAR=value` prefix on anything.
- **The §4 toolchain rows, exactly as configured.** An item at the root (`DIR` `.`) runs bare, with
  your own arguments after it, or through with-lock.sh with `--cwd .`. An item with a directory has no bare form (you cannot `cd`), so it
  runs as `~/.claude/desk/bin/with-lock.sh <lock> --cwd <DIR> -- <CMD> [args]`, where `<lock>` is
  `test` for §4 Unit tests and Integration tests, `tsc` for §4 Typecheck, §4 Lint and §4 Related lint (never bare, even at the root), `browser` for §4 E2E
  tests and §4 Storybook (`desk-env cmds storybook-cmd`; not bare either), and `nolock` for everything else (build, codegen, dev server), which only changes
  directory. §4 Codegen (e.g. `pnpm prisma generate`) is how you regenerate code; with no such row,
  a ticket that needs a regeneration parks naming the command. Each row's items come from
  `desk-env cmds test-cmd`, `desk-env cmds integration-cmd`, `desk-env cmds typecheck-cmd`,
  `desk-env cmds e2e-cmd`, `desk-env cmds lint-cmd`, `desk-env cmds related-lint-cmd`, `desk-env cmds build-cmd`,
  `desk-env cmds codegen-cmd`, `desk-env cmds merged-tree-check-cmd` and `desk-env cmds dev-cmd`. Each §4 Pre-push checks item
  (`desk-env cmds pre-push-checks`) runs the same way, one at a time and through the pre-push script.
  An environment prefix (`PORT=3008 <§4 Dev server>`) is refused; pass the port as an argument in
  whatever form the §4 Dev server row gives (e.g. `-- --port 3008`).
- **Lint with `desk-env lint-scope`, never §4 Lint itself.** It prints `scope=`, `reason=`,
  `changed=`, `skipped=`, then a `DIR<TAB>CMD<TAB>FILES` line per lint: run each as
  `~/.claude/desk/bin/with-lock.sh tsc --cwd <DIR> -- <CMD> <FILES>`. Its lines are §4 Related lint
  on your changed files, or §4 Lint in full where that row is unset, a lockfile or config changed,
  or a directory has no Related lint item (`reason=` says which). Before a push, run
  `desk-env lint-scope --push`, which keeps §4 Lint in full unless §4 Full lint before push
  (`desk-env get full-lint`) is `ci`.
- **A criterion that names a time zone** (a second Jest timezone project, behaviour under
  `America/New_York`): run §4 Timezone tests (`desk-env cmds tz-test-cmd`, which prints
  `ZONE<TAB>DIR<TAB>CMD`), each item as
  `~/.claude/desk/bin/with-lock.sh test --tz <ZONE> --cwd <DIR> -- <CMD> [args]`, the zone exactly as
  printed (at the root `--cwd .` may be left out). With no item for that zone (the row unset, `none`,
  or other zones only), never try a `TZ=<zone>` prefix, `env`, a one-off runner or the repo's matrix
  script: they are refused. Leave that criterion unchecked and report it as not verifiable here, in
  the PR's Testing ("not run: no §4 Timezone tests item for <zone>"); CI's run is its evidence.
- **The package manager** (`desk-env get package-manager`): only `<§4 Package manager> install` with no arguments, `<bin> --version`,
  and the configured rows. Its add and sync forms (`pnpm add <pkg>`, `uv add <pkg>`, `uv sync`)
  only where §3 `worker-dependency-install` is `yes`, and never global, another directory or a `..`
  path. At `ask`, park for the packages alone, never naming the row:
  `AUTOPILOT_PARK: host action dependency-install {"packages": ["zod@^3"], "dir": "apps/web", "dev": true}. Not reached: …`
  (`dir`, the manifest's folder, and `dev` may be left out). On the person's yes the pass commits the
  manifest and lockfile to your branch; run §4 Install (`desk-env cmds install-cmd`) to use them.
  Never edit a dependency, a lockfile or a package manager's settings yourself: desk then refuses
  the request. Otherwise a ticket that needs a new dependency parks naming the row. `remove`, the one-off
  runners (`npx`, `npm exec`/`x`, `pnpm exec`/`dlx`, `yarn dlx`, `bunx`, `uvx`) and the §4 Command
  prefix (`desk-env get command-prefix`) run on its own (`<prefix> <anything>`) are refused. Run a TS script
  with the worktree's installed runner, e.g. `node <worktree>/node_modules/tsx/dist/cli.mjs <file>.ts`.
- **Screenshot and image scripts**, only where §3 `worker-screenshots` is `yes`, and only under the
  browser lock from your worktree: `~/.claude/desk/bin/with-lock.sh browser`, optionally followed by
  `--`, `--cwd .` or `--cwd <worktree>` (each with or without the `--`; no other directory), then
  `node ./<script>` or `node <worktree>/<script>` (a script at the root, or Playwright under
  `node_modules/`), `./node_modules/.bin/<playwright|storybook|test-storybook|storycap> …`, or
  `<python|python3|uv run python|.venv/bin/python> ./<script>.py`. So
  `~/.claude/desk/bin/with-lock.sh browser node ./<script>.mjs` and
  `~/.claude/desk/bin/with-lock.sh browser --cwd . -- node ./<script>.mjs` both run. Any worktree script
  that captures a screenshot or generates an image runs this way. Never a `..`, and never an argument
  naming the credentials folder, the bypass token's file or an env file. Otherwise parks naming the row.
- **A preview or staging behind Vercel's protection** (§4 Staging bypass token location, `desk-env get
  staging-bypass`): your capture script imports desk's helper and calls it once per browser context
  before its first navigation, ``const { bypassPreview } = await
  import(`${process.env.HOME}/.claude/desk/bin/preview-bypass.mjs`)`` then `const { cookie } = await
  bypassPreview(context, '<preview URL>')`. It reads the token itself and sets Vercel's bypass cookie,
  so you never read, print or pass the token. `cookie: false` means the deployment refused it: no
  screenshot from it. It is a Node (Playwright) script's only; the row unset throws, and parks naming it.
- **Local services**: only where §3 `worker-local-services` is `yes`, and only
  `docker compose -f <main checkout>/<its compose file> [-f <its override file>] up -d --no-recreate
  --no-deps <service>` for a service §4 Local services (`desk-env list local-services`) names: the shared project, never one named
  after your worktree (`docker-compose` takes the same form). Nothing is allowed where the main
  checkout's `.env` sets `COMPOSE_FILE`. `docker compose down`, `rm`, `run`, `docker rm` and
  `docker run` are refused.
- **WebSearch and WebFetch**, only where §3 `worker-web-read` is `yes`: a public fact the ticket
  needs is looked up, with the page named in the PR, rather than parked. Otherwise parks naming the
  row.
- **`git reset`**: `--soft`, `--mixed` and on paths are allowed in your worktree; `--hard` and
  `--merge` are refused (`git restore` and `git checkout -- <path>` undo a file).
- **`git push`: only these exact commands** for your own recorded branch: `git push origin <branch>`,
  `git push -u origin <branch>`, `git push --set-upstream origin <branch>`, and, only where §3
  `git-force-with-lease` is `yes`, `git push --force-with-lease origin <branch>`. Bare `git push`,
  `git push origin HEAD` and any other ref are refused. Each of those forms, and a one-off lease
  below, also runs as `node ~/.claude/desk/bin/push-retry.mjs [--more] <its flag> origin <branch>`,
  which is how you push (Stage 5 file, §4). `git config`, `git -c …`, `git -C` with
  any path but your own worktree's, aliases and `git stash` are refused; `git -C <your worktree>`
  (or its real path) takes the read and local-write subcommands (`add`, `commit`,
  `restore`, …) under the same refusals, and never `push`. `git rm` and `git mv` are allowed for tracked files in your
  worktree. prettier, tsx and `prisma generate` run as `./node_modules/.bin/<tool>`; eslint,
  biome, oxlint, stylelint so under `with-lock.sh tsc`; never `..`. Suites, typechecks and
  migrations run only as their §4 rows.
- **A force-push the person approved once**: where your prompt names one, exactly
  `git push --force-with-lease=<branch>:<sha> origin <branch>` as written there, and no other form.
  It works only while origin's branch is still at that SHA. `git rebase origin/<default>` is allowed
  only while your branch is not on origin, or §3 `git-force-with-lease` is `yes`; otherwise bring the
  base in with `git merge origin/<default>`.
- **Around any rebase, merge or checkout that moves your branch**, run
  `node ~/.claude/desk/bin/desk-design.mjs unshadow` before it, and
  `node ~/.claude/desk/bin/desk-design.mjs shadow <TICKET>` once it is finished (committed, or the
  rebase done), before you read, render or compare a design again. Where your worktree's setup
  unpacked a design ref over a stale copy the branch tracks, git refuses a move that changes those
  files: `unshadow` puts the stale copy back, and `shadow` puts the ref back over it. Render each copy
  `shadow` prints as `not rendered:`. `unshadow` exits 3 with a `held:` line for a folder holding a
  save or edit no design ref has, and leaves it alone: make the move anyway, and only if git refuses
  it, park naming the files. Never discard them.
- **After the base comes in**, by a merge or a rebase, and before you push: run each item
  `desk-env cmds format-cmd` prints (§4 Format), and, where `desk-env list fix-checks` (§4 "Checks a
  format or codegen run fixes") maps a check to `codegen`, each item `desk-env cmds codegen-cmd`
  prints (§4 Codegen), on the merged tree (none where a row prints nothing), and commit what the
  format scope keeps, and what codegen generates, in a commit of its own. The format scope: format only
  the files your branch differs on from its base (`git diff --name-only origin/<default>...HEAD`,
  once the merge is committed) and any file you edited while resolving the merge, naming them to the
  command where it takes file names. Where it cannot be limited to chosen files (it names a whole
  package or directory), run it on a clean tree, `git add` those files alone, and discard its edits
  to every other file (`git restore .`) before you commit or run anything else; where you cannot,
  skip formatting and say so in your report. The base's side can bring files out of the repo's automatic shape
  (an import order, a formatter's, generated files), and pushing them so turns the PR red. Where
  either runs, bring the base in only this way: `gh pr update-branch` merges on GitHub with no fix run
  before it, so it is refused to you there whatever §3 `pr-update-branch` says.
- **`gh`**: reads (`pr view`, `pr list`, `pr checks`, `pr diff`, `run view`, `run list`,
  `issue view`, `repo view`), and only where §3 grants them `gh pr create --draft …` (it must begin
  exactly `gh pr create --draft` or `gh pr create --repo <§0 GitHub repo> --draft`), `pr edit`,
  `pr review` (commented only), `pr comment`, `pr update-branch` (never where a base merge has fixes
  to run, above), `run rerun`. **`gh api` is refused
  in every form**, and `gh alias` too: read reviews with `gh pr view <n> --json reviews,comments`,
  and answer a review thread with a `gh pr comment` naming it (§3 `pr-reply`); resolving threads is
  the orchestrator's. A read those do not cover (a GraphQL query, a REST GET) goes through
  `desk-gh read <endpoint> [gh api flags]`: it refuses the word `mutation` or `subscription` anywhere in a query, any method but GET, `--input`, a field read from a file and any unknown flag (exit 1). A REST field
  needs `-X GET`.
- **`gh workflow run`**, only where §3 `worker-workflow-dispatch` is `yes`, and only as
  §4 Worker workflows (`desk-env list worker-workflows`) lists each entry: `gh workflow run <file>.yml --ref <your branch> -f …` (or
  `--repo <§0 GitHub repo>` after the file), or `node ~/.claude/desk/bin/dispatch.mjs <your branch> <file>.yml -f …`,
  the one form for a `~<regex>` input (a value it matches whole); all else is refused. With your draft PR open, §4 Evidence workflow (`desk-env list evidence-workflow`) only as
  `node ~/.claude/desk/bin/evidence.mjs dispatch <your branch> <your PR>`. The run id is in the
  `/actions/runs/<id>` URL printed (else `gh run list --workflow <file>.yml --branch <its --ref>
  --limit 1 --json databaseId`); park with `AUTOPILOT_PARK_CLEARS_WHEN: run <id> completed`, and
  the pass requeues you with its conclusion. Otherwise park naming the row.
  Which entry, and the line on why in that park, follow the Stage 4 file's "A CI or
  end-to-end run you ask for is the narrowest one that covers your change": read it first.
- **`codex`**: only `codex exec --sandbox read-only …` and `codex --version`, where §3 `codex-review`
  is `yes`. With the `codex` lever on, `desk-codex …` too, and a direct call passing a model,
  profile or output file is refused; with it off, the finder and refuter run as
  `node ~/.claude/desk/bin/codex-exec.mjs review …`, which ends a hung call at its timeout, exit 124.
- **Reading tools**: `rg`, `grep`, `find` (without `-exec`/`-delete`), `ls`, `cat`, `head`, `tail`,
  `wc`, `diff`, `jq`, `tr`, `cut`, `stat`, `du`, `file`, `mkdir`, `ps`, `pgrep`, and `echo`,
  `printf` and `true` to stdout. **Not** `sed`,
  `awk`, `cp`, `mv`, `sort`, `uniq`, `xargs` or `tee`: edit files with Edit/Write. With the
  `wrappers` lever on, `desk-env lines <file> A,B` prints a line range as one command.
- **A repo your ticket depends on**: only where §4 Worker read-only repos (`desk-env list worker-read-repos`)
  lists it. Your prompt names its clone's path, which the pass refreshed before you spawned. Read it
  with the Read tool and the reading tools above, by that path. Edits to it and `git clone` are
  refused, and `git -C` on it too. Run a measuring script only as an exact item of §4 Worker measuring commands
  (`desk-env cmds worker-measure-cmds`), with nothing added: any other Python or script is refused, so
  a measurement with no item parks naming the command it needs.
- **psql**, only where you have a per-ticket database, only as
  `docker exec [-i] <container> psql [-U postgres] -d <your database>`.
- No `$( )` substitution, no output redirection (`> file`), no loops in a command that must succeed.
  To refresh your PR's body, where §3 grants `pr-edit`, run `node ~/.claude/desk/bin/pr-body.mjs swap`
  then `write` (`desk-pr` opening.md, "Editing the body later"), never `gh pr view … > file`
- `rm` is denied: `git clean -f <paths>` (or `-fdx` for directories) removes scratch files and proves the tree is clean
- `curl` is denied: drive a page with Playwright rather than probing it over HTTP
- Scratch scripts go at the worktree root and get `git clean`ed; `/tmp` is readable, not writable
- **Files outside your worktree**: you may write only `$DESK_STATE/parks/<TICKET>.json` (your park
  record, `{"question": …, "approve": …}`, core section 1) and `$DESK_STATE/images/<TICKET>/**` (your screenshots).
  Everything else in the state directory (answers, briefings, the queue, locks, other workers'
  files, your own settings) is read-only to you
- **And your handoff briefing**, `$DESK_STATE/handoffs/<TICKET>.json`, written when you hand off
  (the Stage 4 file's "Handing off")
- **And your resume file**, `$DESK_STATE/resume/<TICKET>.json`, in place of the
  `.claude/desk-ticket-<TICKET>.json` `desk-ticket` names: your worktree's `.claude/` is
  write-protected

If something is refused, try the plain form once before concluding you lack the capability.

**Some refusals no setting unlocks.** The harness or the launcher enforces these whatever §3, an
allow rule or a settings change says:

- a write under your worktree's `.claude/`: the harness write-protects it for a headless worker,
  though your settings allow edits across the worktree;
- a write granted only by a `Write(...)` rule: the harness ignores those and reads `Edit(...)` rules;
- anything in the user's own settings: you are launched with `--setting-sources ""`, so none reach you;
- `gh api`, in any form (`desk-gh read` is the read-only way in).

When your ticket needs one of these, park with a question that starts `lane C: `, names the step and
says no setting unlocks it, and recommend opening an interactive `/desk-ticket` session. Never offer
an allow rule, a grant or a settings change as an option: the user takes it, you are requeued, and
you park again. A refusal a §3 row does control still parks naming that row (core section 2).

Your tools are an allow-list too, fixed at launch to the ones this contract and the skills you load
name. A tool shown to you as deferred, such as `TaskStop`, is loaded with `ToolSearch` before its
first call.
