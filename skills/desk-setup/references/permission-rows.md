# Permission rows — questions, trade-offs, harness rules

One question per row, four per `AskUserQuestion` call, in these rounds. Skip the Jira rounds (write
`no`) when §4 Tracker is `none`. The first option is the Recommended value (a proven starting point), labelled `(Recommended)`. "Unlocks"
and "Exposes" go into that option's description; the alternatives get their own one-line trade-off.
**Where a row's rule reaches further than the row's wording (marked _Reach_), say so in the
question.** The answer then covers what the rule really allows.

## The rule column

What `/desk-setup` §4 hands to `bin/harness-rules.py`. Rules are written only when **every** row
in the rule's owner set is `yes`; revoking any owner removes the rule.

- Plain rules go to `permissions.allow`. `ask:` rules go to `permissions.ask` and only force a
  prompt; `unguard:` removes an `ask:` guard setup added earlier (put back on revoke).
- `—` means no rule can be scoped to the row's wording, so it keeps prompting. **When in doubt, no
  allow rule: a prompt is safer than an over-grant.**
- `<merge>` is this repo's §4 Merge method as a flag (`--squash`, `--merge` or `--rebase`); setup
  substitutes it before writing, so the rule matches exactly what the skills run here.
- Allow rules go to **this repo's** `<Primary repo root>/.claude/settings.local.json`, so a grant
  in one repo never reaches another. The deny-only plan goes to `~/.claude/settings.json`.
- `<slack>`, `<figma>`, `<atlassian>` are the MCP prefixes of claude.ai connectors,
  `mcp__claude_ai_Slack__`, `mcp__claude_ai_Figma__`, `mcp__claude_ai_Atlassian_Rovo__` (check the
  session's tool list; use what it shows).

**Rule syntax, verified** (docs: code.claude.com/docs/en/permissions, and an empirical
`claude -p --settings … --permission-mode dontAsk` run against stub binaries):

| Fact | Consequence |
|---|---|
| `*` matches any text, spaces included, and can be empty; it may sit anywhere | `Bash(gh pr merge *--admin*)` catches `--admin` in any position |
| `:*` is recognised only as a trailing wildcard, and a mid-rule `*` plus trailing `:*` did **not** match (`Bash(git -C * push:*)` let `git -C /tmp push` run) | never mix them; this file uses ` *` throughout |
| A space in the pattern is literal: `Bash(git push * --tags*)` misses `git push --tags origin` | flag guards are written `*--flag*`; short flags as `-f*`, `* -f`, `* -f *` (never `*-f*`, which matches `fix/…` branches) |
| A trailing ` *` also matches the bare command only when it is the rule's sole wildcard | an exact tail such as `Bash(gh pr ready *)` is a safe allow form. The pinned merge rules end in `--match-head-commit *`, so extra flags after the SHA also match: `--auto` is caught by its `ask` guard and `--admin` by the deny |
| Order is deny, then ask, then allow; first match wins. Compound commands are split and every part must match; `timeout`, `nohup`, `nice`, `time`, `stdbuf` are stripped first | guards beat allows; `nohup …/merge-driver.sh` matches its rule |
| An allow does not match past `VAR=1 cmd` (unless the variable is a known-safe one), a `$B/` path, `git -C dir`, or an absolute binary path | those forms prompt; that is the safe direction |
| git takes bundled short flags (`-qf`) and any unique prefix of a long option (`--force-w`, `--delet`, `--mirro`, `--upl`) | no exact-string guard fences a broad git allow, so git gets no allow that a flag can turn dangerous; a guard is written as the shortest unambiguous prefix (`*--u*`) |

## Always written — the deny-only plan

`references/baseline-deny.json`, applied by `harness-rules.py baseline`: by `install.sh` when the
user accepts its settings edits, otherwise by §4 before any allow is offered. Whatever the answers
and whatever the connector detection says: it only takes capability away. The file is the list;
this table is the summary.

| Owner | Denies |
|---|---|
| `slack-send` | the Slack connector's send and write tools (`slack_send_message`, `slack_schedule_message`, canvas, list, reaction, conversation and file-upload tools) under `mcp__claude_ai_Slack__`, plus any other Slack prefix passed as `--slack-prefix` |
| `merge-bypass` | `gh pr merge *--admin*`; **best-effort** `git push` with `--force`, `-f`, a `+refspec`, `--mirror`, `--delete` or `-d`. git's abbreviations (`-qf`, `--forc`, `--delet`) and `git -C dir push` get past them: they catch a slip, not a workaround |
| `others-prs`, `product-calls`, `legal-content` | — (the skills refuse; no rule can tell whose PR or what content) |

`slack_send_message_draft` is never denied; it is `slack-draft`'s allow. `--force-with-lease` is
not denied: `git-force-with-lease` can be `yes`, and it prompts.

## Always written with a repo's plan — orchestrator tools

`harness-rules.py add` adds these to every plan it writes to a repo's `.claude/settings.local.json`,
whatever the rows say: they are what an orchestrator or interactive desk session uses to wait on a
batch, read a Claude Design canvas, drive the Chrome extension, keep its memory, and read and write
the desk folders it works in all day (routine operations get no
permission prompts). _Reach_: the Chrome tools act in your signed-in browser; the session reads every
repo's desk config and batch state. Owner `orchestrator-tools`, not a §3 row, so `remove
orchestrator-tools` revokes them (until the next `add`), and any of them you added yourself is
reported `kept` and left in place. Workers never get them.

| Owner | Allows |
|---|---|
| `orchestrator-tools` | `Monitor` `mcp__claude-in-chrome__*` `ArtifactComments` `ArtifactData` `Bash(node ~/.claude/desk/bin/desk-design.mjs check *)` `… status *` `… save *` `… import *` `… propose *` (`/desk-design`: these write only the state folder, the design directory and a `docs/design-*` worktree, and never push; `write` and `compare --out` take any path and `render` and `compare` launch a browser, so those three keep prompting) `Edit(~/.claude/projects/<repo root, each non-alphanumeric character as ->/memory/**)` (the repo's session memory directory, `desk-env paths`'s `DESK_MEMORY_DIR`) |
| `orchestrator-tools` | `additionalDirectories`: `~/.desk-autopilot` and `~/.claude/desk` (written as absolute paths). Allows `Read(~/.desk-autopilot/**)` `Read(~/.claude/desk/**)` `Edit(~/.desk-autopilot/**)` (batch state, design snapshots) and `Read(~/.config/desk/repos/*/config.md)` `Read(~/.config/desk/machine.md)`. Ask `Edit(~/.config/desk/**)` and `Edit(~/.claude/desk/**)`: a config change can widen what workers may do, and the install is what they run, so both stay your call. `~/.config/desk` is not an additional directory and gets no wider Read: the credentials kept beside each config (the Jira token, a staging bypass secret under any name) keep prompting |

## Written with a repo's plan once desk has more than one repo — the orchestrator sweep

An orchestrator session runs in one repo but sweeps every configured repo: it merges green PRs in
another repo with that repo's merge method, reinstalls desk, and records answers. That repo's own
rules carry only this repo's merge flag, so `harness-rules.py add` also writes these, read from each
`~/.config/desk/repos/*/config.md` through `desk-env get --json` (§0 GitHub repo, §3, §4 Merge
method) whenever there are two or more; a config it cannot read is named `unread` and its repo gets
none. Owner `orchestrator-sweep`, not a §3 row: `remove orchestrator-sweep` revokes them (until the
next `add`), and each `add` reads the configs again, so a rule whose repo row is no longer `yes` is
dropped (printed `DROPPED`). A repo's rule is written only while **that repo's** rows are `yes`.
_Reach_: a `*` can still hold a flag such as `--auto` or a URL selector, which the asks below catch.
`--auto` is caught by asks naming the swept repo, not by `*--auto*` alone, which this repo's
`pr-auto-merge` removes. Workers never get them.

| Owner | Allows |
|---|---|
| `orchestrator-sweep` | Desk's own commands: `Bash(node ~/.claude/desk/bin/needs-you.mjs list *)` `… left *` `… record *` `… ask *` `… ask-status *` `Bash(node ~/.claude/desk/bin/intake.mjs run *)` `… admit *` `… forget *`. The reinstall `/desk-update` §1 runs, on the checkout `~/.claude/desk/source-checkout` names, written out as an absolute path `<D>` (none when that file names no plain absolute path): `Bash(git -C <D> branch --show-current)` `Bash(git -C <D> status --short)` `Bash(git -C <D> fetch -q)` `Bash(git -C <D> log --oneline HEAD..origin/main)` `Bash(git -C <D> pull --ff-only)` `Bash(<D>/install.sh)` `Bash(<D>/install.sh </dev/null)`; never another git command there, nor `install.sh --any-branch` |
| `orchestrator-sweep` | Per configured repo `<owner/name>`, while its own rows are `yes`: `pr-merge-green`: `Bash(gh pr merge * --repo <owner/name> <its merge> --match-head-commit *)`; `gh-issue-create`: `Bash(gh issue create --repo <owner/name> *)`; `gh-issue-comment`: `Bash(gh issue comment * --repo <owner/name> *)`; `read-own-work` + `read-others`: `Bash(DESK_REPO_OVERRIDE=<owner/name> desk-jira get *)` `… search *` `… comments *`; `jira-comment`: `Bash(DESK_REPO_OVERRIDE=<owner/name> desk-jira comment *)`; always: `Bash(DESK_REPO_OVERRIDE=<owner/name> node ~/.claude/desk/bin/intake.mjs run *)` `… admit *` `… forget *` (intake reads the repo's rows itself). Run them in exactly these forms. Asks with them: `pr-merge-green`'s pin guards on `gh pr merge` (`*--auto*`, the quote, comment, redirect, expansion and `--match-head-commit=*` asks), for each repo whose own `pr-auto-merge` is not `yes`, `ask: Bash(gh pr merge *--auto*--repo <owner/name>*)` and `ask: Bash(gh pr merge *--repo <owner/name>*--auto*)` (no plan unguards these, so `--auto` keeps prompting there whatever this repo's `pr-auto-merge` says); on each of `gh pr merge`, `gh issue create` and `gh issue comment`, `*--repo*--repo*` and `* -R*` (a second repo); and on `gh pr merge` and `gh issue comment`, `*://*`, since gh takes a PR or issue URL over `--repo` (`gh issue create` takes no selector). These catch the common ways to reach another repo, not every shell construct. An ask stays while any owner is granted, so revoking this row leaves the guards the repo's own merge rules need |

## Auto-mode entries — per repo, in the user settings

`harness-rules.py automode` (desk-setup §4 step 5) writes these to `autoMode.allow` in
`~/.claude/settings.json`, the only place Claude Code reads `autoMode` besides managed settings.
Each starts `In <owner/name> only:`, is recorded in this repo's ledger, and goes when its owner is
revoked. The script owns the wording; none covers a deploy, and `permissions` (the
`gh workflow run production-deploy*` ask included) is never touched. A new `allow` array starts with
`"$defaults"`, so the built-in rules stay.

| Owner | Entry |
|---|---|
| `pr-merge-green` | merging a PR whose required checks are green: the merge driver, or `gh pr ready <n>` followed by `gh pr merge <n> <merge> --match-head-commit <sha>`. Unpinned, `--admin` and other repos are named as not covered |
| `db-migrate` (not a §3 row: present while §4 Database migrate is set) | running migrations with §4 Database migrate against a local or per-ticket database. Shared, staging and production databases, and any production deploy, are named as not covered |
| `accept-review-gaps` | posting, as the user's GitHub handle, a `gh pr comment` on a PR in this repo that accepts a desk-review requirement gap the review recommends accepting, naming its criterion and quoting only evidence already on the PR. Approving a PR, accepting any other gap, and comments on other repos' PRs are named as not covered |

`scope_environment` prefixes an `autoMode.environment` entry the user confirms describes only this
repo with `In <owner/name> only:`, so one repo's environment stops applying everywhere.

## Which rows a script reads

Besides the harness rules below, some rows are read by a script at run time, so changing one takes
effect on the next run without a re-install. Measured against the scripts; when the user asks what
a row changes, say which of these applies.

| Script | Rows it reads |
|---|---|
| `worker-settings.mjs` (a worker's own settings) | `git-push`, `git-force-with-lease`, `pr-open`, `pr-edit`, `pr-self-review-comment` (`gh pr review` and `gh pr comment`; `--approve` and `--request-changes` stay denied), `pr-reply` (`gh pr comment` only; never `gh api`), `pr-update-branch`, `ci-rerun`, `jira-comment`, `jira-transition`, `jira-create`, `jira-edit`, `codex-review`, `read-figma`, `worker-dependency-install`, `worker-screenshots`, `worker-local-services`, `worker-web-read`, `worker-workflow-dispatch` (with §4 Worker workflows and §4 Evidence workflow), `worker-preview-db` (with §4 Preview database): anything short of `yes`, unset included, is denied to the worker |
| `setup-worktree.sh` | `db-per-ticket` (a per-ticket database, or every §4 Database URL variable blanked) |
| `merge-driver.sh` | `autopilot-merge`, `pr-merge-green`, `pr-update-branch`, `ci-rerun`, `merge-feedback-first`, `merge-hold-routine` (it never arms auto-merge, so `pr-auto-merge` does not reach it); through `linked-issues.mjs`, `gh-close-linked-issue`; through `issue-close.mjs`, `gh-issue-close` |
| `linked-issues.mjs` | `gh-close-linked-issue` (unset reads as `no`: the issue is named as ready to close) |
| `issue-close.mjs` | `gh-issue-close` (unset reads as `no`: the issue is named as ready to close) |
| `merged-branch.mjs` | `branch-delete` (`merged` or `yes` deletes a merged ticket's branches that hold nothing the base lacks; `ask` names each with its command; unset reads as `no`) |
| `design-refs.mjs` (the pass's daily sweep, and `desk-cleanup`'s `cleanup --apply`) | `branch-delete` (a design ref whose tickets all finished over 14 days ago is deleted on origin by the pass only at `yes`, and by desk-cleanup's approved plan at `yes` or `ask`, which at `ask` lists a batch's designs too; otherwise it is left and said) |
| `pass.mjs` | `autopilot-workers`, `pr-images`, `ci-rerun` (a draft's cancelled or timed-out runs), `batch-base-push` (unset is `ask`), `accept-review-gaps` (unset settles only the gaps that name nothing only you have, and logs each), `pr-close-superseded` (unset is `no`), `jira-create` (short of `yes`, a check after a merge that desk ran and found failing is listed for the person, with no Bug filed for it); through `maintenance.mjs`, `machine-reboot` (unset is `ask`); through `desk-findings.mjs`, `desk-file-findings` |
| `desk-findings.mjs` (from the pass and the supervisor's idle tick) | `desk-file-findings` (unset reads as `no`: findings are logged, nothing is filed) |
| `triage.sh` | `autopilot-workers` (`yes` or `ask`: triage is read-only and foreground) |
| `spawn-worker.sh` | `autopilot-workers`, `codex-review` |
| `worker-endpoint.mjs` (a worker or a review on OpenCode Go), `bench.mjs` (an OpenCode Go arm, by each task's repo) | `opencode-go` (a model the row does not name is refused before anything is sent; unset or `no` refuses every one); `vercel-token-pass` for a worker on Token Pass, the same way |
| `upload-images.mjs` | `pr-images` |
| `desk-ci.mjs protection` | `ci-protection` (unset is `ask`; `no` refuses every `--apply`) |
| `desk-env sentry api` | `sentry-read` (`yes`, or `ask` with `--approved` outside an autopilot worker; unset reads as `no`) |
| `sentry-watch.mjs` (each supervisor tick) | `sentry-read` (short of `yes`, no poll), `investigator-run` (short of `yes`, a matching issue goes to the digest instead) |
| `investigator.mjs` (started by the watcher) | `jira-create` (short of `yes`, its drafted Bug goes to the digest unfiled), `jira-comment` (short of `yes`, an existing ticket's event count goes to the digest instead), `autopilot-workers` (through `intake.mjs push`) |
| `desk-jira create`, `create-batch` | `jira-assign-self` (a new ticket with no assignee given is assigned to you) |
| `clearance-state.mjs` | `pr-merge-green`, `merge-feedback-first` |
| `/desk-checkout`'s collectors (`github_activity.py`, `jira_activity.py`, `claude_activity.py`, `worklog_activity.py`) | `read-own-work`, `read-transcripts`, per repo; `read-others` for `github_activity.py`'s count of everyone's merged PRs (`ask` needs `--include-others <slug>`, not `--include`) |

Every other row is read by no script. It decides harness rules (most `read-*` rows, `git-commit`,
`slack-draft`) or is enforced by the skills' own written rules (`autopilot-worker-mode`,
`autopilot-judgement`, `autopilot-reclaim`, `skills-edit`, `vercel-env`, and the `never`/`stop`
rows).

## Round 1 — your work, read

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `read-own-work` | yes | every skill: tickets, PRs, reviews, CI state | nothing beyond your own output. _Reach_: the rules read any PR or ticket, so they need `read-others` too | ask | owners `read-own-work` + `read-others`: `Bash(gh pr view *)` `Bash(gh pr list *)` `Bash(gh pr checks *)` `Bash(gh pr diff *)` `Bash(gh run list *)` `Bash(gh run view *)` `Bash(desk-jira whoami)` `Bash(desk-jira get *)` `Bash(desk-jira search *)` `Bash(desk-jira comments *)` `Bash(desk-jira transitions *)` `Bash(desk-jira fields *)` `Bash(desk-jira children *)` |
| `read-local-git` | yes | cleanup, autopilot collision checks, stray-commit guard | other sessions' worktrees are read (not written) | ask | `Bash(git status *)` `Bash(git log *)` `Bash(git diff *)` `Bash(git show *)` `Bash(git fetch *)` `Bash(git worktree list *)` `Bash(git merge-tree *)` `Bash(git rev-parse *)` · `ask: Bash(git log *--output*)` `ask: Bash(git diff *--output*)` `ask: Bash(git show *--output*)` (they write files; git rejects `--outp`, ambiguous with `--output-indicator-*`) · `ask: Bash(git fetch *--u*)` `ask: Bash(git fetch *--upload*)` (`--upload-pack`, or any prefix down to `--upl`, runs a command; `*--u*` also prompts `--unshallow`) |
| `read-others` | yes | ownership checks, sibling PRs a ticket depends on | colleagues' PR and ticket text enters the session | no (weakens the ownership guard; the read rules are then not written) | co-owner of `read-own-work`'s rules |
| `read-slack-public` | yes | a reviewer's ruling or a convention announced in a channel | channel messages, including other people's words | ask · no | `<slack>slack_search_public` only. `slack_read_channel` and `slack_read_thread` also open private channels and DMs, so they keep prompting |

## Round 2 — tools, read

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `read-figma` | yes | design context and screenshots for UI tickets | design files linked from tickets | ask · no | `<figma>get_design_context` `<figma>get_screenshot` `<figma>get_metadata` `<figma>get_variable_defs` |
| `read-vercel` | yes | preview build state, why a deploy failed, runtime logs | build and runtime logs, which can include request data | ask · no | `Bash(vercel inspect *)` `Bash(vercel logs *)` `Bash(vercel list *)` `mcp__plugin_vercel_vercel__list_deployments` `mcp__plugin_vercel_vercel__get_deployment` `mcp__plugin_vercel_vercel__get_deployment_build_logs` `mcp__plugin_vercel_vercel__get_runtime_logs` |
| `read-confluence` | ask | background from team pages | whatever the page holds | yes · no | `<atlassian>getConfluencePage` `<atlassian>searchConfluenceUsingCql` |
| `codex-review` | yes | cross-vendor refutation: a second model tries to break each finding | diff excerpts go to OpenAI under your codex seat | ask · no (refutation is then same-vendor, and says so) | `Bash(codex exec --sandbox read-only *)` `Bash(desk-codex:*)` (the codex lever's one command; it passes its own fixed flags) · `ask:` `Bash(codex exec *--dangerously*)` `Bash(codex exec *--full-auto*)` `Bash(codex exec *--approve*)` `Bash(codex exec *danger-full-access*)` `Bash(codex exec *workspace-write*)` `Bash(codex exec *--config*)` `Bash(codex exec * -c*)` `Bash(codex exec *--enable*)` `Bash(codex exec *--disable*)` `Bash(codex exec *--profile*)` `Bash(codex exec * -p*)` `Bash(codex exec *--output*)` `Bash(codex exec * -o*)` (attached forms such as `-cfoo=1` and `-p=x` included; codex does not abbreviate long options) |
| `opencode-go` | no | OpenCode Go workers, reviews and bench arms, on the models named: one span each as `<model> <region> zero-retention`, the region `eu` or `us`, e.g. `kimi-k3.1-pro eu zero-retention` | repo content goes to OpenCode Go, to the named models only; desk does not check the provider's retention terms, so the region and the mark are your word for them | the models to name (a span in another region, or without `zero-retention`, is refused) | — (read by `worker-endpoint.mjs` and `bench.mjs` at each start) |
| `vercel-token-pass` | no | workers on a Vercel Token Pass subscription, on the models named: one span each as `<model> <region> zero-retention`, the model as the gateway names it, e.g. `zai/glm-5.3 us zero-retention` | repo content goes to Vercel AI Gateway's Token Pass, to the named models only; its page states zero data retention, in the US and EU, served by Wafer, which desk does not check | the models to name (a span in another region, or without `zero-retention`, is refused) | — (read by `worker-endpoint.mjs` at each start) |

## Round 3 — Jira, routine

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `jira-assign-self` | yes | starting a ticket without a round-trip; `desk-jira create` assigns a new ticket to you, and `/desk-admit` and plan-batch's seed assign an unassigned ticket they take to you (`desk-jira assign`, read back) | board shows you on it | ask | — (`desk-jira create` assigns only you, and refuses another assignee without `--route`, which `jira-create`'s rule keeps prompting. No `edit` rule: `desk-jira edit` can set any assignee) |
| `jira-comment` | yes | the root-cause + PR-link comment posts as it happens; exact text printed `posted` | text is public to the team under your name; editable. _Reach_: the rule posts on **any** ticket on the Jira site, other people's included; only the skill's `jira-others` check keeps it to yours | ask (every comment prompts) | `Bash(desk-jira comment *)` |
| `jira-create` | yes | follow-ups a review finds get filed immediately; an epic's children filed in one command | a new ticket under your name | ask | `Bash(desk-jira create *)` `Bash(desk-jira create-batch *)` · `ask: Bash(desk-jira create *--route*)` `ask: Bash(desk-jira create *reporter*)` `ask: Bash(desk-jira create-batch *--route*)` (routing a ticket to someone else is `jira-route`, and prompts. `create *` does not match `create-batch`, which takes its own rules; its routing and reporter rows sit in the file, so `create-batch` refuses them without `--route` on the command). No `assignee` ask: `desk-jira create` assigns only you without `--route`, and `harness-rules.py` drops the one an earlier setup recorded. No `attach` rule: it reaches any ticket |
| `jira-edit` | yes | narrowing a description to what shipped, the §4 Priority field, labels, an epic's Blocks links | overwrites fields others read | ask | — (`desk-jira edit`, `labels` and `link` reach any ticket and any field, assignee included; `link` is never a worker's) |

## Round 4 — Jira, board state

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `jira-transition` | yes | §4 In-progress state on start, §4 Review state when the PR is up | board state the team filters on | ask | — (`desk-jira transition` reaches any ticket and any state, Done included) |
| `jira-close-own-merged` | yes | the ticket goes to §4 Done state the moment your own last PR on the key merges, with its one-line comment | a Done others act on, on evidence: a merged PR you authored and no PR on the key still open | ask · no | — |
| `jira-close` | yes | duplicate, not-a-bug and already-fixed closes without a wait, the pass's own included: a ticket its worker finished with no PR, once what already fixed it is on the default branch | a judgement others act on; already-fixed needs every acceptance criterion checked | ask | — |
| `jira-route` | ask | — | a ticket lands on a colleague in your name | yes · no | — |

## Round 5 — git

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `git-commit` | yes | commits in the ticket's own branch | local only | ask | `Bash(git add *)` `Bash(git commit *)` |
| `git-push` | yes | the skills push your ticket branch without asking you first; the DIFF REVIEW block is a record; a stray commit still hard-stops | your branch on GitHub, CI runs. Claude Code still prompts on every push unless you run a mode that does not prompt: no allow rule is written, because git's flag abbreviations (`-qf`, `--force-w`, `--delet`) mean no pattern can fence every dangerous spelling. The deny-only plan catches plain force, delete and mirror pushes as a best-effort backstop | ask | — |
| `git-force-with-lease` | yes | rewriting your own pushed branch | overwrites remote history; fails if someone else pushed. Prompts either way | ask · no | — |
| `pr-open` | yes | draft PR opened as soon as the branch is ready | a PR in the team's list | ask | `Bash(gh pr create *)` |

## Round 6 — PR content

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `pr-edit` | yes | body and title kept current, image table filled | text reviewers read. _Reach_: `gh pr edit` also adds reviewers and reaches any PR, so its rule needs `pr-request-review` too | ask | owners `pr-edit` + `pr-request-review`: `Bash(gh pr edit *)` · `ask: Bash(gh pr edit *--base*)` |
| `pr-images` | yes | before/after images uploaded without a pause | drives a browser signed in to GitHub as you; never submits a comment | ask (every run) · no (placeholders) | `Bash(node ~/.claude/desk/bin/upload-images.mjs *)` |
| `pr-review-others` | ask | `/desk-review` on a colleague's PR, or a sweep of the queue, posts where the author reads it | a `COMMENTED` review under your name on someone else's PR. Never approves or requests changes. Workers never review others' PRs; **known gap**: a worker's `pr-self-review-comment` grant allows `gh pr review` on any PR number, so that is the skill's rule, not the harness's | yes · no (report only) | — (`gh pr review` can approve, so it is never allow-listed; each post prompts) |
| `pr-self-review-comment` | yes | the clean §4 Local review command sweep posted where the reviewer reads it | a comment under your name. _Reach_: any PR. The review itself goes up with `gh pr review --comment` or, from `/desk-review`, `gh api …/reviews` with event `COMMENT`; neither is allow-listed (both can approve), so each post still prompts in an interactive session | ask | `Bash(gh pr comment *)` (never `gh pr review`, which can approve) |
| `pr-reply` | yes | clearance works, replies to and resolves review threads | replies under your name; resolving hides a thread. **Autopilot workers never get `gh api`, even at `yes`**: a worker replies only with `gh pr comment`, and resolving threads stays with you or the orchestrator | ask | — (`gh api graphql` cannot be scoped; `Bash(gh api *)` would also allow merges and deletions) |

## Round 7 — PR to merge

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `pr-request-review` | yes | hand-back to the reviewer; infra/security owner added without asking; the pass asks §4 Code reviewer to approve a PR you opened | pings a colleague | ask | co-owner of `pr-edit`'s rule |
| `pr-ready` | yes | undraft once the local review at head reads §4 Clean review verdict and the PR is not DIRTY | the PR enters review queues and the merge driver's view. _Reach_: any PR | ask | `Bash(gh pr ready *)` |
| `pr-auto-merge` | ask | GitHub merges the moment the gate clears | merges without a final look | yes · no | owners `pr-auto-merge` + `pr-merge-green`: `Bash(gh pr merge * --auto <merge> --match-head-commit *)` `Bash(gh pr merge * <merge> --auto --match-head-commit *)` · `unguard: Bash(gh pr merge *--auto*)`. Only the pinned form is allowed: an unpinned merge still prompts, and `harness-rules.py` drops the unpinned rules an earlier setup recorded |
| `pr-merge-green` | yes (`ask` where §4 Branch protection is `none`, and the question says this repo is unprotected) | merge (§4 Merge method) once §4 Required checks are green, no approval wait (a standing CHANGES_REQUESTED still stops it) | code reaches the default branch, and deploys wherever the repo deploys from it, with no human approval unless §4 Branch protection requires one: the agent's own verdict can be the last check. _Reach_: any PR the `*` names, `--repo` included; `--admin` is always denied | ask · no (you merge; skills report ready at APPROVED + green) | `Bash(gh pr merge * <merge> --match-head-commit *)` · `ask: Bash(gh pr merge *--auto*)` (removed when `pr-auto-merge` is yes) · `ask: Bash(gh pr merge *"*)` `ask: Bash(gh pr merge *'*)` `ask: Bash(gh pr merge *#*)` `ask: Bash(gh pr merge *<*)` `ask: Bash(gh pr merge *>(*)` `ask: Bash(gh pr merge *$*)` ``ask: Bash(gh pr merge *`*)`` `ask: Bash(gh pr merge *--match-head-commit=*)` (a `*` can absorb pin text the shell never passes to gh: a quoted value under any flag spelling, bundled short flags included, a comment, a heredoc, an expansion or an output process substitution; and a later `=` or empty pin overrides the real one. A SHA pin needs none of these characters. These guards catch mistakes and the common ways of smuggling a pin, not every shell construct someone could craft: a pattern rule cannot parse shell). Only the pinned form is allowed: an unpinned merge still prompts, and `harness-rules.py` drops the unpinned rules an earlier setup recorded |

## Round 8 — shepherding

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `pr-update-branch` | yes | behind-main PRs refreshed server-side before merge | a new CI run. _Reach_: any PR | ask | `Bash(gh pr update-branch *)` |
| `pr-close-superseded` | ask (needs-you lists each superseded PR with its close command, and it stays open) | under §3b "Settle: close superseded PRs", the pass closes an open desk PR of a ticket another PR for the same ticket has since merged for, and under §3b "Settle: adopt the containing PR" one whose every commit another open desk PR for the same ticket holds, with a comment saying how to reopen it | a PR closed unmerged under your name while you are away. Only a PR into the batch's base carrying desk's body fence, opened by desk's account before the superseding PR merged (or held whole by the adopted one, itself desk's), with no worker or fix try on it; each close is logged with `gh pr reopen` to undo it | yes · no (logged; nothing is closed or listed) | — (the script reads the row and runs `gh pr close` itself) |
| `pr-conflict-unreviewed` | yes | DIRTY PRs, and PRs the merge driver holds for failing §4 Merged-tree check, fixed and re-reviewed without a round-trip | a resolution nobody else has read yet | ask | — |
| `pr-conflict-reviewed` | ask | — | a silent resolution can revert a reviewer's merged work | yes | — |
| `ci-rerun` | yes | a cancelled run or known flake retried, completed runs only | CI minutes; a rerun on a live run cancels it. _Reach_: any run; the skill checks it completed | ask | `Bash(gh run rerun *)` |
| `gh-close-linked-issue` | yes | a GitHub issue a ticket's web link names closes, with a comment naming its tickets and their merged PRs, once every ticket linking it is done; `no` when §4 Tracker is `none` | a closed issue and a comment under your name. _Reach_: issues in this repo only, and only one every linking ticket has finished | ask · no (closeout names the issue as ready to close) | — (`linked-issues.mjs` reads the row and runs `gh issue close` itself) |
| `gh-issue-close` | yes | the GitHub issue a ticket works from (§4 Tracker `none`) closes once its PR has merged, with a "Merged in #<pr>" comment, where the PR's `Closes #<n>` did not close it (a merge into a base other than the default branch, a squash that dropped the keyword); a follow step left for after the merge does not hold it open | a closed issue and a comment under your name. _Reach_: the one issue the merged ticket works from, in this repo | ask · no (the merge step names the issue as ready to close) | — (`issue-close.mjs` reads the row and runs `gh issue close` itself) |
| `gh-issue-create` | ask | a follow-up issue filed once, without a question each time, where GitHub issues are the tracker (§4 Tracker `none`) | a new issue under your name, its text printed as it goes. _Reach_: the rule opens an issue in **any** repo your gh login can reach; only the skills' written rules keep it to this one | yes · no (the session hands you the text to file) | `Bash(gh issue create *)` |
| `gh-issue-comment` | ask | a comment on an issue in this repo (a follow-up's progress, a duplicate pointer) without a question each time | a comment under your name, its text printed as it goes. _Reach_: the rule comments on **any** issue in any repo your gh login can reach, the one a ticket works from included; only the skills' written rules keep it to this repo and off that issue, which its PR closes | yes · no (the session hands you the text to post) | `Bash(gh issue comment *)` |
| `gh-issue-edit` | ask | `/desk-admit` writes the sections triage drafted (acceptance criteria noted as drafted by desk, `No UI.`, Out of scope, Verification) into an issue's body and admits it, rather than refusing it for you to rewrite | an issue body changed under your name, the sections printed as they go. _Reach_: the rule edits **any** issue in any repo your gh login can reach; only the skills' written rules keep it to this repo and to the issue being admitted | yes · no (the session hands you the sections to paste) | `Bash(gh issue edit *)` |
| `ci-protection` | ask | `/desk-ci protection` restores a snapshot, pins required checks to GitHub Actions and makes the default workflow token read-only; each change is printed in full first and applies only by its plan id | a wrong protection write can block every merge or let one through unchecked; a snapshot taken first restores it | yes · no (the plans still print; nothing applies) | — (the script reads the row; `node desk-ci.mjs` keeps prompting) |

## Round 9 — autopilot (say the plain explanation first)

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `autopilot-workers` | yes | a named batch worked in parallel while you are away | headless agents acting as you with nobody watching, within your grants | no | `Bash(node ~/.claude/desk/bin/pass.mjs *)` `Bash(node ~/.claude/desk/bin/plan-batch.mjs *)` `Bash(node ~/.claude/desk/bin/expand-parent.mjs *)` `Bash(node ~/.claude/desk/bin/queue.mjs *)` `Bash(node ~/.claude/desk/bin/pr-watch.mjs *)` `Bash(node ~/.claude/desk/bin/answer.mjs *)` `Bash(node ~/.claude/desk/bin/decisions.mjs *)` `Bash(node ~/.claude/desk/bin/closeout.mjs *)` `Bash(node ~/.claude/desk/bin/harvest.mjs *)` `Bash(node ~/.claude/desk/bin/desk-env-cli.mjs *)` `Bash(desk-env *)` `Bash(~/.claude/desk/bin/triage.sh *)`. The skills invoke the scripts in exactly these forms (never through a `$B/` variable, which no rule matches). Never `with-lock.sh` (it runs whatever command it is given) and never the scripts `pass.mjs` runs itself |
| `autopilot-worker-mode` | dontAsk + generated allow-list | writes scoped to the worker's own worktree, every other worktree denied, a preflight proves it | anything on the allow-list runs without a prompt | none | — (workers get their own settings file) |
| `autopilot-merge` | yes (only with `pr-merge-green` yes; `ask` where §4 Branch protection is `none`, and the question says this repo is unprotected) | serial merge driver: each PR merges when green, in the merge order (at §3b Overlap holds `start`, the next colliding ticket then starts) | PRs merge while you are away | ask (asked once per batch at Stage 3, recorded as the queue's `approved.merge`) · no (PRs wait for you) | owners `autopilot-workers` + `autopilot-merge`: `Bash(~/.claude/desk/bin/merge-driver.sh *)` |
| `merge-hold-routine` | no (a held PR is put to you naming the hold's step and its check) | the merge driver runs the hold check a §4 Merge holds item names (`; desk checks: <handler id>`, a handler desk ships) once at a held PR's head, then merges it pinned to that head; a check that fails is put to you with why | a handler in desk's own code runs unattended with no shell, given only the repo, PR and head, and its pass merges the PR with no person looking | yes | — (the script reads the row; skip it while no §4 Merge holds item names a check) |
| `batch-base-push` | ask | a batch on a base branch starts each worker on a current tree: before a pass spawns, the default branch is merged into the base and pushed. A feature-mode batch whose base has no commits beyond the default branch also pushes one empty commit there, so its draft promotion PR can open, and its base gate merges the default branch in once more before it checks the base | pushes to a shared branch while you are away; a merge commit or an empty commit only, never a rebase or a force | yes · no (the base is not synced; a feature-mode batch then spawns nothing, and opens no promotion PR on a base with nothing beyond the default branch) | — (the script reads the row; `ask` is one approval per batch, passed as `AUTOPILOT_BASE_PUSH_APPROVED=1`) |
| `autopilot-judgement` | yes | every call outside the ask categories (money, legal, production data or credentials, customer copy where length means cost, facts only you hold) taken on its recommendation and logged, instead of parking the batch | a call you might have made differently; you can overrule | no (park and ask) | — |
| `accept-review-gaps` | ask (needs-you gives you the ready comment, to post yourself) | a PR whose review leaves only gaps it recommends accepting is not held for your comment: the pass posts the acceptance as your §1 GitHub handle (`gh pr comment`), naming each gap's criterion and quoting only what the review and the PR body already say, then requeues the ticket for a worker that records it | a comment in your name that accepts a gap you have not read, while you are away. Once per gap: if a later review still lists the gap, it comes to you. Only this repo's PRs, and only gaps the review tagged as your call with an accepting recommendation | yes · no (the same as `ask`: the pass reads anything set but `yes` as no; unset, it posts only for a gap naming no ask category, access or product call, logs the call and adds it to the ticket's Decisions) | — (the script reads the row. Writes the auto-mode entry below at `yes`) |
| `machine-reboot` | ask ("ready to reboot" goes in the next check-in; nothing restarts) | the §3b Maintenance window restarts the computer once it has drained, updated desk-skills and the reboot check found no blocker; the supervisor brings passes back at login and stopped workers resume | the computer restarts while you are away: an interactive session mid-command is cut off, though its transcript resumes; uncommitted work stays on disk | yes · no | — (the script reads the row; unset is `ask`; skip it while §3b Maintenance window is `none`. Before asking, run `node ~/.claude/desk/bin/reboot-check.mjs --filevault`; where it prints `filevault: on` or `filevault: unknown`, say in one line: "FileVault is on, so an unattended restart would wait at the unlock screen: at `yes` the window will not restart itself, it puts \"ready to reboot\" in the check-in and waits for you") |
| `desk-file-findings` | ask (needs-you gives you the command to file them) | the defects in desk that workers, passes and batch sessions meet reach desk's home repo without a session to carry them: once a day, the findings log is grouped by cause in one headless model call, each group is matched against the home repo's issues, and a match gets a comment while anything else is filed as a new issue in desk-skills' format | issues and comments in desk's home repo (the origin of the checkout desk installs from), under your `gh` login, while you are away. The home repo is public: what is posted is only the model's rewrite of each finding in desk's own terms, scrubbed of this repo's name, its ticket keys, secrets, emails, absolute paths and outside links, plus the evidence that names desk's own files; a worker's own words are never posted. `desk-findings.mjs file --dry-run` prints what a run would post. One run a day at most | yes · no (findings are still logged; nothing is filed) | — (the script reads the row and runs `gh issue create` and `gh issue comment` itself) |

## Round 9a — standing answers (`standing.mjs`; unset, each class reads the rows it read before)

Say first: each row is one routine action class; `yes` takes it and lists it under "Taken for you" in
the check-in digest, `tap` raises one item with one action when it is due, `ask` leaves each one to
you, `no` never takes it. Set, a row alone decides its class, so offer the value its older rows give
today (named beside it) as well as the recommendation.

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `standing-merge` | ask (today: `autopilot-merge` and `pr-merge-green`) | at `yes` the merge driver merges each green PR; at `tap` it merges a batch's green PRs on one tap in needs-you, each only at the head and into the target the item showed, and asks again for one whose head moved | PRs merge while you are away (`yes`), or on a tap you gave for exactly what you saw (`tap`) | yes · tap · no | — (the merge driver reads the row) |
| `standing-undraft` | ask (today: `pr-ready`) | a clean draft leaves draft without you | a PR out of draft, so reviewers and the merge driver see it | yes · no | — (the pass reads the row) |
| `standing-base-push` | ask (today: `batch-base-push`) | a batch base kept current with the default branch | pushes to a shared branch while you are away; `tap` is the batch's one base-push item | yes · tap · no | — (the pass reads the row) |
| `standing-ci-rerun` | ask (today: `ci-rerun`) | a cancelled or flaky CI run is rerun without you | CI minutes; at most two reruns per check per head | yes · no | — (the merge driver and the pass read the row) |
| `standing-upload` | ask (today: `pr-images`) | a PR's screenshots uploaded through the signed-in browser | the shared browser profile drives GitHub as you | yes · no | — (`upload-images.mjs` reads the row) |
| `standing-prod-deploy` | ask (unset is ask; `yes` is refused) | a production deploy you approve runs holding the prod lease, one at a time per repo (`merge-lease.mjs prod`) | a live environment changes, only on your approval | no | — (`merge-lease.mjs prod` reads the row) |
| `standing-prod-migration` | ask (unset is ask; `yes` is refused) | a production migration you approve runs holding the prod lease, one at a time per repo | a production database changes, only on your approval | no | — (`merge-lease.mjs prod` reads the row) |

## Round 9b — what an autopilot worker may run (skip when `autopilot-workers` is `no`)

These write no harness rule: `worker-settings.mjs` reads them when each worker spawns, and anything
short of `yes`, unset included, is refused to the worker, which parks naming the row (at `ask`,
`worker-dependency-install` parks naming the packages instead).

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `worker-dependency-install` | ask | a ticket that needs a new package, or a lockfile sync (`uv sync`), finishes instead of parking | the package's install scripts run on your machine with nobody watching, and the lockfile change ships in the PR. Never global, another directory or project, or a `..` path; `remove` and the one-off runners (`npx`, `dlx`) stay refused. At `ask` the worker adds nothing: you are asked about each set of packages, and on your yes the next pass adds them to its branch with package scripts off (npm, pnpm, yarn, bun and uv only) | yes · no | — (the script reads the row) |
| `worker-screenshots` | ask | before/after evidence for UI tickets, and any image a ticket asks for, without a park: Playwright, Storybook, or a Node or Python script that captures a screenshot or generates an image, from the worker's own worktree, under the browser lock | a script the worker wrote runs on your machine: a headless browser against your local servers, or any Node or Python code in its worktree. Unset or not `yes` refuses every capture and image script, Playwright included, so a UI repo wants `yes` | yes · no (UI tickets, and tickets that need a generated image, park at Stage 5) | — (the script reads the row) |
| `worker-local-services` | ask | a worker starts a §4 Local services entry it needs, by the name each item starts with, in the main checkout's compose project (`docker compose -f <main checkout>/compose.yaml [-f <its override>] up -d --no-recreate --no-deps <service>`; nothing where its `.env` sets `COMPOSE_FILE`) | a shared container started while you are away. Stopping, removing or recreating one stays refused, since another session may be using it, and so does starting it from a worktree, which would make a second stack (skip, writing `no`, when §4 Local services is `none`) | yes · no | — (the script reads the row) |
| `worker-web-read` | ask | a ticket that needs a public fact (a published figure, a page, a site's robots.txt or terms) is looked up by its worker instead of parking for you, and the decider requeues such a park rather than handing it on | the worker sends search queries and fetches any URL on any host while you are away, so whatever it puts in a query or a URL (code, ticket text) leaves your machine, and a page it reads can try to steer it into doing that. Fetches are GETs with no domain limit, and a GET to some endpoints does more than read | yes · no | — (the script reads the row) |
| `worker-workflow-dispatch` | ask | a ticket whose verification needs a manual CI run (an e2e suite against staging) starts it on its own branch instead of parking for you, then parks until the run finishes and is requeued with its conclusion (`run <id> completed`) | the workflow's jobs run with the repo's secrets, against whatever environment its inputs name, while you are away. Only the exact §4 Worker workflows entries, each with its inputs fixed (or, for a `-f key=~<regex>` input, held to values its regex matches whole) and `--ref` the worker's own branch: no other workflow or input, never the default branch or a batch base, and `gh workflow enable` or `disable` stays refused. The run uses the workflow file as it stands on that branch, which the worker can edit and push, so the fixed inputs bound the command, not the file: list only a workflow whose secrets and environments a pushed branch may already reach. At `yes` the worker may also start the §4 Evidence workflow for its own PR, exactly as the pass does (`--ref <default branch> -f pr=<n>`), through `evidence.mjs dispatch`, which runs it only for its branch's own open PR, so it runs the default branch's file, which no worker can change (skip, writing `no`, when the repo has no `workflow_dispatch` workflow a worker needs; ask for §4 Worker workflows at `yes`) | yes · no | — (the script reads the row) |
| `worker-preview-db` | ask | a PR that adds a migration gets its evidence before merge without a park: its worker runs §4 Preview database (`preview-db.mjs up <its branch> <n>`), making a database branch named after the PR branch, applying the PR's migrations and seed, setting the override for that preview branch only and rebuilding that preview; the pass deletes both once the PR merges or closes, and logs what it removed | the recipe's commands run on your machine with your database host's and hosting provider's logins while you are away, and its `migrate` and `seed` run the PR's own code from the worker's worktree. Only for the worker's own open PR, only when it adds a file under a migrations directory, and only the recipe's commands, which name nothing but `{branch}`, `{db}` and `{pr}`: never a shared, staging or production database or variable (skip, writing `no`, when §4 Preview database is `none`; ask for that row at `yes`) | yes · no | — (the script reads the row) |

## Round 9c — Sentry (skip, writing `no`, when §4 Sentry org is `none`)

These write no harness rule. `desk-env sentry api` reads `sentry-read` before it hands the token to
curl; the investigator reads `investigator-run`.

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `sentry-read` | ask | Sentry issues and their events in §4 Sentry projects, read with the §4 Sentry token file (`event:read` scope only) through `desk-env sentry api <path>`, which runs curl with the token on its stdin, so the token is never on an argv or in its output | production error events, which can hold request data and user identifiers, enter the session | yes (an autopilot worker reads Sentry only at `yes`) · no | — |
| `investigator-run` | ask | a Sentry issue matching §3b Sentry anomaly rule starts a headless investigator session, at most §3b Investigations per day, which reads the issue and may create a ticket carrying §3b Investigator labels | a headless session acting as you on production data with nobody watching, and tickets filed as you; needs `sentry-read` | yes · no | — |

## Round 10 — shared state

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `autopilot-reclaim` | yes | a batch survives memory pressure | an orphaned server or `tsc` is killed (never a worker mid-commit, never another session's) | no (batch drops concurrency only) | — |
| `db-per-ticket` | yes | isolated seeds, migrations and screenshots | disk, invisible to other sessions | ask | — |
| `db-clone-staging` | yes | real staging data locally (skip when §4 Local database or Staging is `none`) | reads live staging under load; the copy holds real personal data | ask · no | — |
| `staging-write` | ask + backup + independent review | data fixes on staging | data others depend on | no | — |

## Round 11 — local

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `local-reindex` | ask | a shared local index or cache (§4 Local services) reflects your change | it is shared: every session's copy is rebuilt (skip when §4 Local services is `none`) | no | — |
| `tests-shared-db` | no | database-backed tests without a per-ticket DB | test setup that truncates or deletes wipes another session's data | ask | — |
| `worktree-remove` | yes | disk back (~4GB per worktree) | untracked files, local state | ask | — |
| `branch-delete` | merged | a merged ticket's local branch, and any backup branch it made, deleted with no question once its PR merged and the base holds all it has (`merged-branch.mjs`) | nothing the base lacks; each tip SHA is printed so `git branch <name> <sha>` restores it. At `yes`, `git branch -D` on any branch, discarding commits `-d` refused to | yes · ask · no | `Bash(node ~/.claude/desk/bin/merged-branch.mjs *)`, written at `merged` as at `yes` (the script reads the row and deletes only what it clears) |

## Round 12 — other

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `server-stop` | ask | ports and memory back | a server another session may still be using | yes · no | — |
| `skills-edit` | ask | fixing a skill mid-task | a change that steers every future session | yes · no | — |
| `vercel-env` | ask | env changes without waiting on the owner | a production auth boundary; tell the owner either way | no | — |
| `slack-draft` | yes | a drafted message sitting in your Slack composer | nothing is sent. _Reach_: a draft in any channel or DM | ask · no | `<slack>slack_send_message_draft` |

## Round 13 — guards

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `merge-feedback-first` | yes | no reviewer comment is merged past unanswered | a green PR waits while its feedback is worked | no (the gate alone decides; feedback is still worked and reported) | — |
| `jira-others` | no | reconcile sweeps could act on others' tickets | narrating or closing someone else's work as you | ask | — |

## Round 14 — your day, read (`/desk-checkout`)

| Key | Recommended | Unlocks | Exposes | Other options | Rules |
|---|---|---|---|---|---|
| `read-transcripts` | yes | the story behind the day's work: what you chased, what got found, work that never became a PR | your prompts and Claude's replies from every session that day, including sessions in other repos (the check-out lists those rather than posting them) | ask · no | — (the collector runs from a `$S/` path, which no allow rule matches) |
| `read-calendar` | yes | the meeting lines, and the decisions from meeting notes in your Gmail (e.g. Gemini's) | event titles and attendees; the notes carry everything said in the meeting, HR and personal matters included (the check-out leaves those out). _Reach_: the rule lists events on any calendar shared with you, colleagues' included, not only your primary | ask · no | `mcp__claude_ai_Google_Calendar__list_events`. Gmail keeps prompting: `search_threads` and `get_thread` open the whole mailbox |
| `read-slack-own` | ask | asks and agreements you made in DMs, which often carry the day's decisions | the other side of each DM too. _Reach_: the search can match anyone's messages in your DMs and private channels | yes · no | — (`slack_search_public_and_private` reaches past your own messages) |
| `ask-peer-sessions` | ask | work you directed in another live Claude session that left no PR, ticket or commit (settings changed, measurements, decisions): the check-out sends each session ListAgents returns one read-only question and checks each answer against what it cites | a message to each of your live sessions, which interrupts it once and makes it read its own work for you. _Reach_: every session ListAgents returns, in any repo; an answer about another repo or a side project is left out of the post. Unanswered reads as no | yes · no | — (`SendMessage` takes any text, so it is asked, never allowed by rule) |
