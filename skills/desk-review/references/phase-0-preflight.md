# desk-review Phase 0: preflight

Read when the review reaches Phase 0. The config, the bar, the entry points, every seat's prompt,
the round rules and the verdict are in `../SKILL.md`, already loaded; a "below" or "above" this file
does not hold points there or to another phase's file. Paths such as `references/gotchas.md` are
from the skill's directory.

## Phase 0: preflight

Four checks, **before any agent is dispatched**.

**0. A clean tree** (branch target only). `desk-env tree-status` must print nothing. The finders
read committed diffs, so an uncommitted fix is never reviewed, and the round-end check below cannot
tell it from a finder's stray edit. Anything listed: stop with "commit first, then re-run". Never
stash or discard it for the author.

It prints `git status --porcelain --untracked-files=all` without the files desk skills leave
untracked in a worktree, which are not changes and are never committed:
<!-- facts: known-untracked -->desk-ticket's resume file `.claude/desk-ticket-<TICKET>.json`<!-- /facts -->.
Run it rather than filtering git status by hand: desk-env holds that list.

**1. Which GitHub account** (interactive; a worker skips this, since `gh auth` is denied to it and
its `gh` is already the user's). `gh auth status --active` and read the account line. It must be §1
GitHub handle. If it is not, stop and tell the user to switch it themselves
(`! gh auth switch --user <me>`). Never run `gh auth switch` for them: it changes their global
state, and a review posted under the wrong account is public. Never use a `GH_TOKEN=… gh` prefix:
workers deny it, and it is the pattern that posts to the wrong PR when a placeholder is empty.

**2. Whether codex may and can answer.** §3 `codex-review`:

- `yes`: probe it. `ask`: ask before this run sends anything to codex (the whole run is one use:
  one diff, its cold read and its refutations), then probe on a yes. `no`: skip the probe; the run
  is same-vendor (below).
- The probe, as **one plain command**, bounded by your tool timeout (~120s), never by
  `timeout` (absent on stock macOS) and never grown a pipe, `if` or `$(…)` (a worker's `dontAsk`
  refuses a compound command before the shell runs, printing nothing). It is the call the finder and
  refuter make, with every flag they pass, so it passes only where theirs start.
  `<desk bin>` is the desk scripts folder, resolved before you run it: `desk/bin` under the plugin root
  (SKILL.md's *Plugin root* line) when it reads as a path, else `desk/bin` under `~/.claude`, written out:

  ```bash
  node <desk bin>/codex-exec.mjs review 'Reply with exactly: CODEX_OK'
  ```

  Exit 0 with `CODEX_OK` is usable. `codex login status` proves nothing: it reports logged in on a
  seat that is out of usage. Non-zero names the cause (a usage reset date, `at capacity`), and 78 is a
  configuration fault (below). **No output at all** in a worker means the harness denied a mis-shaped
  call.

- **With the `codex` lever on** (`desk-env levers codex` prints `on`), every codex call in this
  review goes through `desk-codex`, never `codex exec`, and the probe is `desk-codex probe`. It
  answers `CODEX_OK` from a passing probe or codex call under an hour old without running a new
  one, and probes again after any failure. `desk-codex settings [--cd <the PR's worktree>] --base
  origin/<base>` (Phase 1's `<base>` and worktree, so run it once Phase 1 has them) prints the model
  and effort each role runs at (config §3b Codex review, `desk-env get codex-models`), and, where §3b
  Codex risky paths (`desk-env list codex-risky-paths`) names globs, `risky=<the file that chose the
  finder's effort>` or `risky=no`: record them in the results file's `codex` (the core's
  *The verdict*), `risky` as `"risky": "<that file>"` or `"risky": "no"`. With more than one Codex login, the probe runs on the repo's
  reviews subscription (its reviewer pin, else this computer's reviews default) and every later call in
  this review keeps the one the probe ran on, even if the default changes meanwhile (on a PR, run
  `desk-codex probe --cd <the PR's worktree>` once Phase 1 has made it, so its calls keep their own; within
  the hour it starts no new call); each names its
  login on stderr (`desk-codex: on Codex login <name>`). Where its calls printed that line, add `"login": "<name>"` to the results file's
  `codex`, or every name the run's calls printed, comma-separated (`"default, login-2"`). Each call also prints
  `desk-codex: on subscription <label>` (`#4 Codex Pro`): add `"subscription": "<label>"` to `codex`,
  so the verdict names the subscription that reviewed it: where a codex seat ran it is required, and
  verdict.mjs refuses the file without it. Exit 75 means no Codex login can take the call (the
  Codex login is off, a Codex pin names none, or its kind cannot review yet): codex is unusable for this run (below).
- **A Claude login or an OpenCode Go subscription can be the reviews subscription**, with the `codex`
  lever on or off. Every probe, finder and refuter call then runs there (`claude -p`, read-only tools), never on Codex, and each
  call also prints `vendor <claude|opencode-go>`, after `desk-codex: ` or, with the lever off, `codex-exec: `
  (`desk-codex settings` adds ` vendor=<v>`). With the lever off, the results file's `codex` holds only
  `subscription`, the label its calls printed after `on subscription `. Record
  that vendor for the `codex` seat and as `refuted_by` for its refutations: the run reads
  `same-vendor` under the core's rule, which is what it is, and needs no **proceed**. A call that
  cannot start there (off, with no model, or its pin naming none, included), or whose model is Fable or one desk cannot fix, exits 76, as below. A finished call prints
  `model confirmed: <the models claude reported>`, which goes nowhere in the results file
  (`codex.ran` is for calls on Codex); one that ran another model exits 77, as a Codex call does.
- **Exit 76 means the review waits**: the repo's reviews subscription is at its limit, signed out
  or held after slow starts, and desk reviews the PR on no other subscription, same-vendor included. Do not fall back: stop the
  review and post nothing. Interactively, tell the user what it printed and when to run it again. A
  worker parks with, as its question, exactly the text the call printed after `park question: `
  (`review waits for subscription #4 Codex Pro: …`), and with `AUTOPILOT_PARK_CLEARS_WHEN: after <the
  time on its "waits until" line>` where it printed one. The pass reads that question as a review
  waiting on its subscription: the pass report and the ticket's row in desk-q name the subscription and
  its reset, and the pass requeues it then; with no time (signed out) the row asks the person to sign
  it in.
- **A `model fallback:` line is a configuration fault the run survived**, printed after `desk-codex: ` or,
  with the lever off, `codex-exec: `: config §3b Codex
  review names a model the Codex login's catalog does not list (checked before any call: `… is not in
  this Codex login's catalog …, which offers <its models>`), or one the subscription will not serve
  (codex answered model not found, not accessible, not supported with that account, or not in its catalog: `… is not servable on …`).
  The call runs at another model the login serves: the row's Recommended model, else one of the same
  family, else the other role's, else the catalog's first. The run is still
  cross-vendor. **Record the swap in the results file, as the line's end words it**:
  `"codex": {"fallback": {"<configured>": "<ran>"}}`, one entry for each configured model, beside any other
  `codex` keys, so the verdict names it. With the lever on, also record the models `desk-codex settings`
  prints (the fallback; it adds
  ` unservable=<role>:<model>` while the row names a refused one). Tell the user to fix the row
  (a worker names it in `AUTOPILOT_DONE`); needs-you lists it once for the repo.
- **A clean verdict with no Codex seat merges nothing** in a repo whose §3 `codex-review` is `yes` and whose
  reviews subscription is a Codex one: the pass keeps the PR in draft, or the merge driver holds it, and
  sends its head for review again once a Codex model can run. So post a same-vendor review as this phase
  says, and never word its heading by hand: that line is what the hold reads.
- **Exit 78 is a configuration fault with no fallback left**: every model the catalog lists was
  refused, or the catalog is unreadable and the login's own default was refused. Each refused one
  prints `desk-codex: config fault: … <role> model <model> is not servable on …`. With the lever on or
  off it is also this computer's codex lacking a flag desk passes: `config fault: this host's codex-cli
  <version> does not accept <flag>, …; upgrade it with: <command>`. No codex call ran, so no seat died
  and `partial` does not count one: leave the codex seat out of the results file.
  Codex is unusable for this run (below), and the review never drops to same-vendor unsaid: record the
  fault line, from `config fault:`, as the results file's `"codex": {"fault": "<line>"}` (beside the
  `codex` keys SKILL.md's results file lists), so the verdict says why it ran same-vendor, and tell the
  user to fix the row, or to run the upgrade the line names. A worker does not park on it as on exit 76: it falls back to the same-vendor
  refuter, records `codex.fault` the same way, and names the fault in `AUTOPILOT_DONE`.
- **Desk's own policy can refuse a codex call**, with the lever on or off, at the probe or at a finder's or
  refuter's call: it exits 78 and prints `config fault: <policy file> refused the Codex call: <why>;
  arguments: <the call's>`. Codex never started, so do not re-run it, and leave the codex seat out of the
  results file where its cold read was the call refused. Record the line, from `config fault:`, as
  `codex.fault` as above and carry on same-vendor: the verdict then names the policy and the arguments.
  It is desk's fault, never a finding on the PR, and desk lists it once for the repo in needs-you.
  A call whose login desk blocks during it, or with the lever off had already blocked or holds, exits 127
  and prints `codex did not start: codex-holds.mjs refused the Codex call: …`: record that line the same
  way, from `codex-holds.mjs`.
  needs-you lists it once, as that login's.
- Off, everything here and in Phases 3 and 4 runs exactly as written.

**If codex is unusable, or §3 says `no`, stop and ask** (a worker does not ask; it falls back and
says so in `AUTOPILOT_DONE`):

> Codex is unavailable (`<the error>`, or "§3 codex-review is no"), so refutation would fall back to
> `ada-devils-advocate`, Claude checking Claude. A model shares its own vendor's blind spots, so
> more false positives would reach you marked CONFIRMED.
>
> 1. Fix it with `! codex login` (Recommended: refutation stays cross-vendor, so fewer false
>    positives reach you marked CONFIRMED).
> 2. Say **proceed** to run same-vendor.

On proceed, every finding is tagged `(same-vendor)`, the header says so, there is no codex cold
finder, and the verdict line carries `vendor=same-vendor`. A reader cannot tell from the word
`CONFIRMED` which kind of check produced it, which is why the choice is the user's.

**3. Whether the named agents resolve.** Each role below is a desk subagent installed user-level
(`~/.claude/agents/<name>.md`), or the plugin's `desk:<name>` in a plugin install
(`references/plugin.md`); a repo may override one in `.claude/agents/`. If a role's file is
missing in both places, and §4 Project subagents sync (`desk-env cmds agents-sync`) is set, run it once. Anything still missing
falls back to `general-purpose`, and the header says so:
`agents: general-purpose fallback for <roles>`. A fleet that silently became one model checking
itself must never read as a full run.

An autopilot worker gets these agents through `--agents` (spawn-worker.sh builds the file from the
installed agent files, and its preflight refuses to spawn when one is missing), so in a worker they
resolve like anywhere else. Its worktree may have no `.claude/agents/` directory at all, and with
`--setting-sources ""` no user-level one either: that is expected, not a missing role. A role
offered to you as an agent type resolves, whichever of the three places it came from, and the
review runs exactly as it does with the files on disk. Record each seat's `agent` in the results file as the type you actually
launched: `verdict.mjs` writes the fallback line into the heading for every named seat that ran as
`general-purpose`.
