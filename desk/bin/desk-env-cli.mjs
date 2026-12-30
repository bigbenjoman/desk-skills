#!/usr/bin/env node
// desk-env's command line: what desk-env.sh, with-lock.sh, the installer's shim and the desk scripts run
// as `node desk-env-cli.mjs <command>`. desk-env.mjs is the module they import, and runs nothing when it
// loads but its --batch check (takeBatchArg), which runs before this does. Its usage messages still
// name it `desk-env.mjs`, as below.
//
// CLI (used by desk-env.sh, so there is one markdown parser, not two):
//   node desk-env.mjs where                   print SLUG=, GH_REPO=, CONFIG=, CREDS=, EXISTS= for the cwd's repo
//   node desk-env.mjs show [<section>...]     print the config's rules for the agent, then its headings and
//                                             table rows, no other prose
//                                             (configRows): the named sections (e.g. rules 3 5), else every
//                                             one; never §3c, the rule ledger only /desk-setup reads (exit 2
//                                             when named, as for an unknown section); exit 3 with no config
//   node desk-env.mjs show --rows <id>...     print only the named rows, one `§<n> <label> (<id>) = <value>`
//                                             line each, `UNSET` where unset (showRows); exit 2 for an
//                                             unknown id, 3 with no config
//   node desk-env.mjs get <config id>         print the value (CONFIG_ROWS; first item), exit 3 if unset;
//                                             default-branch honours a batch base (DESK_DEFAULT_BRANCH);
//                                             review-asks prints every ask, one per line
//   node desk-env.mjs get --json [--where] [--section <n>] [<id>...]
//                                             print the named rows (config or permission ids), or every row
//                                             of a section, as one JSON object (readRow): exit 4 after
//                                             printing where a row has a type error, 2 for an unknown id or
//                                             section (§3c included), 3 with no repo config. --where adds
//                                             what `where` prints, and with no config still prints that,
//                                             with no rows, before exiting 3
//   node desk-env.mjs batch-base              print the queue's batch base branch, exit 3 if none is set
//   node desk-env.mjs levers [<lever>]        what is on and where each lever's state comes from (pinned,
//                                             auto or off), the freeze, unknown names; exit 1 on an invalid
//                                             row; with <lever>, on or off, or a lever with more
//                                             than two arms' value from the pin (DESK_LEVER_VALUES), its
//                                             row_value where it is on with none, off otherwise. A row unlike the last one the
//                                             repo's lever log recorded is logged as a row_change. With
//                                             `auto` in the row, a last `levers: …` line gives each managed
//                                             lever's state in this repo (lever-changes.mjs summaryLine),
//                                             and a lever no `trial:` names reads `eligible, not drawing`
//   node desk-env.mjs levers freeze|thaw [reason]  set or clear the machine-wide freeze
//                                             (~/.desk-autopilot/levers.freeze), logged in every repo's log
//   node desk-env.mjs lines <file> <A>[,<B>]  with the wrappers lever on, print what `sed -n A,Bp <file>`
//                                             prints, refusing a file a worker may not read; exit 3 lever off
//   node desk-env.mjs list <config id>        print every item of a list row, one per line, exit 3 if unset
//   node desk-env.mjs cmds <config id>        print each command item as DIR<TAB>CMD (nothing for `none`)
//   node desk-env.mjs required-fields <type>  print §4 Required fields for an issue type as JSON (requiredFields)
//   node desk-env.mjs branch-check <name>     exit 1, saying why, if the name is no usable ticket branch
//   node desk-env.mjs perm-or-unset <id>      as perm, but exit 3 (no output) when the row is unset
//   node desk-env.mjs ticket-kind <id>        print tracker|work-id|base|base-red|audit|issue|slug, exit 2 if the id is not accepted
//   node desk-env.mjs ticketless-label <id>   print the §4 Ticketless PR label a PR for <id> opens with, nothing for a
//                                             ticketed id or row `none`; with §3 pr-edit short of yes, why on stderr, exit 3
//   node desk-env.mjs tracker-change <from> <to>  print what changing §4 Tracker does to the tickets in flight
//                                             (trackerChangeLines), nothing when it changes none of them
//   node desk-env.mjs perm <permission id>    print yes|ask|no|never|stop, or merged for branch-delete (PERMISSION_KEYS; unset -> no),
//                                             exit 3 if no repo config is found
//   node desk-env.mjs key <permission id>     print the §3 key it maps to
//   node desk-env.mjs merge-grant             print config|batch|none, a tab, and why (mergeGrant); exit 1
//                                             when nothing may merge this batch's green PRs
//   node desk-env.mjs model finder|text [--row] print §3b Worker models' finder or text model, `none` if
//                                             unset (no override), exit 4 if the row is malformed; finder
//                                             prints the alias the finder-model lever drew, where it drew
//                                             one; `--row` prints the row's value whatever the lever
//   node desk-env.mjs effort <start>          print the effort a worker session starting there runs at
//                                             (`default` with the lever off), exit 4 if §3b Worker
//                                             effort is malformed
//   node desk-env.mjs seats --round <n> --panel <role,…> --key <sha> [--open <role,…>] [--lines <n> --files <n>]
//                                             print desk-review's seats for the round under the
//                                             rereview-seats lever (rereview-seats.mjs): its arm, the
//                                             seats to run, those in shadow, those skipped, and on a
//                                             comparison round the smaller panel; exit 2 on bad args
//   node desk-env.mjs light-seats --ticket <KEY> --round <n> --panel <role,…> --key <sha> --refuter <vendor>
//                                             print which of desk-review's simplicity and tests reviewers
//                                             the round runs on Sonnet, or on both models, under the
//                                             finder-model lever's sonnet-light value, and why any does
//                                             not (light-reviewers.mjs); exit 2 on bad args
//   node desk-env.mjs budget worker|batch     print USD or none; exit 4 if malformed
//   node desk-env.mjs config                  print what every get (but default-branch), list, perm,
//                                             perm-or-unset and budget prints, as shell assignments for
//                                             desk-env.sh's desk_load_config
//   node desk-env.mjs ids                     print every id, the row it maps to, and its value
//   node desk-env.mjs paths [--machine]       print KEY=value lines for the shell (--machine: only the ones
//                                             no repo is needed for, DESK_SKILLS_DIR among them). Outside
//                                             a configured repo: the machine ones, `# KEY unset` for the
//                                             rest, and exit 4
//   node desk-env.mjs take-batch [args...]    print, for desk_take_batch to eval, `export DESK_BATCH=` when
//                                             the args named one, then DESK_ARGS=( the args without it )
//   node desk-env.mjs identity                print GITHUB_HANDLE= and JIRA_NAME= (fails if unset)
//   node desk-env.mjs git-author              print §1 Git author name / email as NAME<TAB>EMAIL (gitAuthor);
//                                             exit 3 if unset or `none`, 4 if it is neither form
//   node desk-env.mjs sentry                  §4 Sentry as SENTRY=on|off and its rows (sentryConfig), each reason
//                                             it is off on stderr, exit 3 when off
//   node desk-env.mjs sentry api [--approved] <path>
//                                             GET https://sentry.io/api/0/<path> with curl, the token handed to it
//                                             as a config on its stdin (curl -K -), so it is on no argv and never
//                                             printed; exit 4 short of §3 sentry-read (`ask`: --approved, never
//                                             in an autopilot worker), else curl's own exit
//   node desk-env.mjs mem <avail|used|rss|status>   status: on WSL a second line, the page-cache reclaim's
//                                             state and its last run (vmmem-reclaim.mjs): NOT RUNNING, with
//                                             why, when it is on but its heartbeat says it has stalled
//   node desk-env.mjs test-scope [--base <ref>]   what a worker tests before pushing: scope=related|full|full-ci|none,
//                                             (full-ci: most suites, left to CI, the suite line naming the few to
//                                             run here), reason=, changed=, workspace= per uncovered workspace,
//                                             turbo= per suite that is a turbo run and takes no --maxWorkers, then
//                                             DIR<TAB>CMD<TAB>FILES per suite to run (a workspace-test line per
//                                             uncovered one), then UNKNOWN<TAB>CMD<TAB>WHY per suite whose filter
//                                             could not be read, then UNCOVERED<TAB>DIR<TAB>WHY per touched
//                                             workspace nothing runs
//   node desk-env.mjs lint-scope [--push] [--base <ref>]   what a worker lints: scope=related|full|none, reason=,
//                                             changed=, skipped=, then DIR<TAB>CMD<TAB>FILES per lint to run under
//                                             the tsc lock, and UNKNOWN as test-scope's; --push, the pre-push check, runs §4 Lint in full unless
//                                             §4 Full lint before push is ci
//   node desk-env.mjs workspace-test <dir>    run workspace package <dir>'s package.json test script there,
//                                             capped for Vitest or Jest; PASS|FAIL line
//   node desk-env.mjs baseline typecheck|lint [--push]  run §4 Typecheck or Lint here (lint as lint-scope [--push] picks it); with §4 Baseline checks on and a
//                                             recorded batch base, fail only on errors the base does not have
//   node desk-env.mjs mem watch [--interval s] [--window s]   runs until killed; prints SUSTAINED-HIGH
//                                             when avail stays under the band for the window (default 300s)
//                                             with nothing heavy running, and HEAVY-UNKNOWN while ps cannot be read
//                                             (harmStep) SWAP-GROWING, OOM-KILL, WORKER-OOM, TMPFS-HIGH, TMPFS-INODES
//                                             and VMMEM-HIGH on the harm signals, and OOM-UNKNOWN once when dmesg
//                                             cannot be read; each harm line goes to $DESK_STATE/mem-harm.json,
//                                             which the pass reads to hold spawns. A worker's exit 137 within 5m
//                                             of a queue.mjs stop of it ($DESK_STATE/worker-stops.json) is not
//                                             harm unless memory was under pressure then. On WSL with the
//                                             machine profile's vmmem-reclaim on, it drops the page cache when
//                                             vmmem is its gap over RSS, at most once per its interval, and
//                                             prints VMMEM-RECLAIM with vmmem before and after
//   node desk-env.mjs uuid
//   node desk-env.mjs port-in-use <port>      exit 0 if something is listening
//   node desk-env.mjs ports [--cap <n>]       every repo config's dev port and worker block (REPO), each
//                                             one this repo's block meets (CLASH), and a free port (PROPOSE);
//                                             --cap sizes this repo's block instead of its concurrency row
//   node desk-env.mjs default-mode            print DEFAULT_MODE= and SOURCE= for the cwd's repo; exit 1 (with
//                                             the warning on stderr) when it is dontAsk
//   node desk-env.mjs unset [--json]          the config's rows that still need an answer (unsetRows), one
//                                             `§<section><TAB><label>` line each; --json: {config, rows:
//                                             [{id, section, label}]}. Exit 3 with no config
//   node desk-env.mjs drift [--all] [--rows]  rows the template has that the config lacks (MISSING), set rows
//                                             whose value does not fit the schema's type (INVALID), `ask` rows
//                                             an unattended batch parks on (STALLS), a §3 grant at yes or ask whose
//                                             GitHub setting is off, read with gh (GRANT: pr-auto-merge and
//                                             auto-merge), §4 command items no worker
//                                             may run or, with worker-local-services yes, a Local services
//                                             item with no service name (UNLISTED), an app directory other command rows
//                                             name with no Dev server item (NODEV), a §4 Unit tests or Typecheck
//                                             item starting Jest with no worker cap or turbo run with no
//                                             --concurrency, with its bounded form (UNBOUND), a §4 Unit tests item
//                                             whose JEST_WORKER_CAP fallback turbo's strict env mode or a Jest
//                                             config that does not read it keeps from Jest, with the file and
//                                             what to add to it (NOCAP), a §4 Lint item running ESLint over a
//                                             whole package while §4 Related lint is unset, with the Related
//                                             lint item to set (FULLLINT), a §4 Pre-merge steps item
//                                             keyed to a job of several steps (JOBKEY), a command a required
//                                             check runs that needs no secret or service and that no §4 Lint,
//                                             Typecheck, Unit tests or Pre-push checks item runs (CICHECK),
//                                             the checks the latest PRs ran that neither GitHub's rules
//                                             require nor §4 Advisory checks names, read with gh
//                                             (NOTREQUIRED; unread, nothing is said), a
//                                             label a workflow or the repo instructions name in place of a
//                                             ticket key while §4 Ticketless PR label is none (WAIVER), a
//                                             §2 handoff row a fresh
//                                             worker session's measured start-up use already reaches (STARTUP),
//                                             a dontAsk settings file (DONTASK);
//                                             "no drift" and exit 0, else exit 1. --all: every repo. --rows: then
//                                             every §3 row with the asks its setting brings (ASKS), which is
//                                             not drift and leaves the exit code as it was
//   node desk-env.mjs drift --app <dir>       every §4 row that app needs to run for screenshots and lacks,
//                                             with the value to add: Dev server (NODEV) and the .env* files
//                                             its primary-checkout directory holds (NOENV), and a Test sign-in
//                                             user for an app it runs (NOSIGNIN); and, read from Clerk, each
//                                             §4 Test sign-in permissions name that user lacks (NOPERM), or
//                                             why it could not be read (PERMREAD); exit 1 if any
//   node desk-env.mjs add-row <section> <§3 key | "row name"> <value> [<value>…] [--note "<text>"]
//                                             add one row drift names MISSING, from the template, with that
//                                             value (a list row: one span per value), and the row's
//                                             template subsection or section where the config lacks it; prints
//                                             ADDED, and a §3 row's perm read back (a §3 row
//                                             with its own cell parser, as opencode-go: its
//                                             `show --rows` line, every span its parser takes)
//   node desk-env.mjs row set <id | §3 key | "row name"> <value> [<value>…]
//                                             change one row's value (a list row: one span per value), or add
//                                             it from the template where the config lacks it, keeping the
//                                             previous file as config.md.bak; a value the row's form refuses
//                                             exits 4 naming the form, and nothing is written. Prints SET
//                                             with the value read back from the file, or UNCHANGED
//   node desk-env.mjs machine detect        print this computer's hardware, and what changed since the profile
//   node desk-env.mjs machine propose         print the sizes the rules propose, with the arithmetic
//   node desk-env.mjs machine write [--drop-override <key>]...
//                                             write ~/.config/desk/machine.md (only after the user confirms),
//                                             keeping each override unless dropped, and naming the ones kept
//   node desk-env.mjs machine set <key>=<value>... [--reason "<text>"]
//                                             set the bench's bench-cap-points, bench-reserve-percent and
//                                             bench-run-limit-<provider> in the profile (only after the
//                                             user answers), or a proposed size as an override (its Why
//                                             "override: <reason>"); <size>= clears an override back to
//                                             the proposal. A bad value exits 1 naming it, and nothing
//                                             is written
//   node desk-env.mjs machine calibrate [--minutes <n>] [--every <s>] [--margin <percent>]
//                                             read what processes other than desk's hold every 10 s
//                                             for 5 min with no keyboard or mouse input (input seen
//                                             starts it again, said), and set person-baseline-gb and
//                                             person-baseline-cpu to the median plus 10% (at least
//                                             0.5 GB and 0.25 cores), dated. Where no idle time can
//                                             be read it says so, writes nothing and exits 3
//   node desk-env.mjs machine get|why <key>   print a profile value or its reason, exit 3 if there is none; an
//                                             unset new behaviour reads as on on an early machine (machineValue)
//   node desk-env.mjs machine set release-channel=<stable|early>
//                                             this machine's release channel: on early, each new behaviour of
//                                             the registry (behaviours.mjs) unset where it lives reads as on
//   node desk-env.mjs machine set <repo behaviour>=<on|off>
//                                             a repo row of the registry on this machine: every repo whose
//                                             config leaves that row unset reads this value
//   node desk-env.mjs repo set <repo> <repo behaviour>=<on|off>
//                                             that row in one repo's config (its slug, or its name alone),
//                                             the previous copy kept as config.md.bak; exit 4 when refused
//   node desk-env.mjs diff                    each behaviour setting whose value here differs from its default,
//                                             and the channel when early, as `<setting>  <value>  (default
//                                             <default>; from <repo config|machine config|early channel>)`
//   node desk-env.mjs machine wslconfig [set]  on WSL, the Windows .wslconfig's path (WSLCONFIG=) and its
//                                             autoMemoryReclaim (AUTO_MEMORY_RECLAIM=, unset where none);
//                                             set writes autoMemoryReclaim=dropCache under [experimental],
//                                             which applies after the next WSL restart. Exit 3 off WSL
//   node desk-env.mjs hold <HH:MM | ISO time | +30m> | hold off | hold status
//                                             hold every new local worker on this computer until that
//                                             time, lift the hold, or say it (spawn-hold.mjs); a hold
//                                             with no end time is refused, exit 2
//   node desk-env.mjs costs detect            print the GitHub repos, Vercel teams and projects and AWS
//                                             profiles this computer can see
//   node desk-env.mjs costs propose [edits]   print which name each source would be saved under, merged
//                                             with ~/.config/desk/costs.md; writes nothing
//   node desk-env.mjs costs write [edits]     write ~/.config/desk/costs.md (only after the user confirms);
//                                             edits: --name <supplier>:<key>=<name>, --drop <supplier>:<key>,
//                                             --actions-budget <usd>, --credit <profile>=<usd>@<YYYY-MM-DD>
//   node desk-env.mjs costs show [--json]     print the saved cost sources; a missing file is "no cost sources"
//   node desk-env.mjs logins list [--json]    print the Claude and Codex logins in ~/.config/desk/subscriptions.md,
//                                             each with its folder and default or unused; a missing file is
//                                             ~/.claude and ~/.codex. A file in the older rules (in rotation,
//                                             standby, off) is rewritten once as each tool's default and unused,
//                                             printing each row's before and after and keeping a dated backup
//   node desk-env.mjs logins default <claude|codex> <name|account>
//                                             make one login its tool's default and its old default unused,
//                                             keeping the previous file as .bak
//   node desk-env.mjs logins check [--json]   as list, with each login's sign-in, account and plan, the signed-in
//                                             folders under ~/.claude-logins and ~/.codex-logins it does not list,
//                                             and the usable ones (logins.mjs); then, per Claude login not off,
//                                             the configured repos' checkouts it has not trusted, each with
//                                             its one-time command (`untrusted` in --json); --folder <name>
//                                             lists that unlisted folder whatever its check found. list and check
//                                             each end with a line per folder there left out as no login
//                                             (`skipped` in --json): no sign-in, or a .lock, .tmp or .bak name
//   node desk-env.mjs logins set <claude|codex> <name> <unused|off>
//                                             set one login unused or off, keeping the previous file as .bak;
//                                             the older rules (in rotation, standby) and fallback (a second
//                                             Claude login) are refused
//   node desk-env.mjs logins remove <claude|codex> <name>
//                                             remove one login from the rules, leaving its folder and sign-in;
//                                             a folder under the logins folder is not found again; refused
//                                             while a repo's Subscription row runs on it
//   node desk-env.mjs logins fee <claude|codex> <name> <usd|none> [<plan>]
//                                             record one login's plan and monthly fee in the Fees table,
//                                             or clear it with none, keeping the previous file as .bak
//   node desk-env.mjs preview-slot [--wait <s>] <label>
//                                             take the preview-build slot for §4 Vercel's team before a push
//                                             that starts a preview build, waiting up to <s> (default 600)
//                                             for the one in flight; nothing to take with no team (exit 0)
//   node desk-env.mjs promises [--json] [--findings] | promises --watch [--as-of <ISO time>]
//                                             each flow desk promises happens on its own (promises.mjs FLOWS),
//                                             its last evidence and whether it is inside its window;
//                                             --findings logs a finding for each broken flow no open
//                                             ticket covers (refused in a worker)
//   node desk-env.mjs subscription [--json]   print the Claude subscription this repo's work runs on as
//                                             SUBSCRIPTION=, LOGIN=, FOLDER=, CONFIG_DIR= and SOURCE=:
//                                             DESK_SUBSCRIPTION, then its coding pin (`row`: subscriptions.md's
//                                             Repos table, or before that table exists config §3b
//                                             Subscription), then this computer's default; exit 4 naming an
//                                             email no login here is signed in to
//   node desk-env.mjs subscription list [--json]
//                                             every Claude, Codex and endpoint subscription numbered from 1
//                                             in the file's order, with its kind, account, plan, model and
//                                             coding and reviews role (a Token Pass one with its credit as
//                                             Vercel reports it now), then each repo's coding and reviews
//                                             subscription (same_reviewer when one), ignoring DESK_SUBSCRIPTION.
//                                             Each read moves a repo's §3b Subscription pin into the Repos
//                                             table while it lists no row for that repo; its row then decides
//   node desk-env.mjs subscription set <repo> <coding|reviews> <n|default>
//                                             pin a repo's coding or reviews to subscription n, or back to the
//                                             default; refused for a kind desk cannot do that work on yet, or
//                                             a subscription off or signed out
//   node desk-env.mjs subscription set <slug> <default|email>
//                                             pin that repo's coding to the Claude login signed in to email,
//                                             naming the previous value, then each first-run prompt its login
//                                             has not answered for the repo's checkout, with its command
//   node desk-env.mjs subscription default <coding|reviews> <n>
//                                             make subscription n the coding (a Claude one) or reviews (a Codex
//                                             one) default; the previous default loses the role
//   node desk-env.mjs subscription fallback [<go,codex|codex,go|go|codex|none|on|off>]
//                                             while the Claude coding default is at its usage limit, move new
//                                             coding work to these vendors in turn, one subscription each
//                                             (OpenCode Go's first, Codex's default), then wait; on and off
//                                             keep the order; with no value, print it. A repeated vendor,
//                                             claude or another word is refused
//   node desk-env.mjs subscription add <opencode-go|vercel-token-pass> <name> [<key file>]
//                                             add an endpoint subscription last, printing the key file it
//                                             reads: the one given, else <keys folder>/<name>.key
//                                             (~/.config/desk/opencode-logins/<name>.key for Go). A Token
//                                             Pass key is added only once Vercel takes it as Token
//                                             Pass-scoped with a pass active, printing its credit
//   node desk-env.mjs subscription remove <n>
//                                             remove subscription n, leaving its folder or key file, which is
//                                             not read again; refused while it holds a role
//   node desk-env.mjs subscription models <n> [--json]
//                                             the models OpenCode offers Go subscription n, or Token Pass's
//                                             featured models for a Token Pass one, each benched or not
//   node desk-env.mjs subscription model <n> <model>
//                                             set the model subscription n codes with: on Go a benched one
//                                             only; on Token Pass one of its featured models
//   node desk-env.mjs subscription plan <n> <plan>
//                                             record Go subscription n's plan, which sets its monthly limit:
//                                             one the newest bench report's plan table names
//   node desk-env.mjs subscription account <n> <email>
//                                             record an API key subscription's account, which its provider does not give
import * as B from './behaviours.mjs';
import { DESK_ENV_COMMANDS, SUBCOMMANDS } from './desk-env-cli-commands.mjs';
import { asker, pick } from './subcommands.mjs';
import {
  CONFIG_ROWS,
  DeskConfigError,
  EFFORT_STARTS,
  EXTRA_MODELS,
  LEVERS,
  PERMISSION_KEYS,
  ROWS,
  TZ_ITEM_REFUSED,
  isNone,
  norm,
  ownCellPerm,
  parseCommandItem,
  parseTzItem,
} from './config-schema.mjs';
import {
  DONTASK_WARNING,
  GetJsonUsage,
  IDENTITY,
  MACHINE_PATHS,
  NoRepoConfigError,
  PATHS,
  PREVIEW_WAIT_S,
  WORKER_DENIED_WRITES,
  addTemplateRow,
  appGapLines,
  appPermissionGaps,
  appSetupGaps,
  askLines,
  askRows,
  availableGiB,
  batchBase,
  batchBudget,
  behaviourValues,
  binDir,
  branchProblem,
  checkIds,
  checkSections,
  commandPrefix,
  concurrencyLimits,
  configDrift,
  configPathHint,
  configPathOrNull,
  configRepoRoot,
  configRows,
  configValue,
  configValues,
  configuredRepos,
  costsPath,
  credsDir,
  currentRepo,
  defaultBranch,
  deskConfigRoot,
  driftLines,
  driftValues,
  finderModel,
  forcedIn,
  forcedLine,
  getJson,
  ghRepoSettings,
  git,
  gitAuthor,
  githubGrantDrift,
  harmRecord,
  harmSample,
  harmStep,
  harmThresholds,
  heavyProcesses,
  leverOn,
  leverStates,
  leverValue,
  levers,
  leversFrozen,
  lightLockSlots,
  lockDir,
  lockFor,
  logEveryRepo,
  logRowChange,
  machineProfile,
  machineProfilePath,
  machineValue,
  rereadChangedMachineProfile,
  setVendorFallback,
  vendorFallback,
  machineWhy,
  memStatusLine,
  mergeGrant,
  migratedSubs,
  parseConfig,
  parseConfigFile,
  permission,
  permissionOrUnset,
  pinConfig,
  pinnedRepos,
  portClashes,
  portInUse,
  positiveInt,
  previewSlotArgs,
  proposePort,
  psRows,
  readHarmRecord,
  readStops,
  readSubs,
  reclaimLogFile,
  reclaimSettings,
  releaseChannel,
  repoBudgetDrift,
  repoCheckouts,
  repoNamed,
  repoPortClaims,
  repoRoot,
  repoSlug,
  repoSubscriptions,
  requiredFields,
  reviewRows,
  rowItems,
  rowValue,
  rssGiB,
  runBin,
  sentryConfig,
  sentryCurlConfig,
  sessionDefaultMode,
  setConfigRow,
  setFreeze,
  setRepoBehaviour,
  setRepoSubscription,
  shellQuote,
  showRows,
  stateDir,
  subscriptionsPath,
  sustainedBandGiB,
  sustainedStep,
  takenBatchArg,
  testLockSlots,
  thisRepoSubscription,
  ticketKind,
  ticketlessLabelFor,
  trackerChangeLines,
  unsetRows,
  untrustedByLogin,
  untrustedLines,
  usedGiB,
  uuid,
  verdictLogins,
  vmmemNow,
  whereJson,
  workerBudget,
  workerEffort,
  workerLocalShare,
  workerLogTail,
  workerModels,
  worktreesDir,
  writeHarmRecord,
  writeWithBackup,
  wslOrNot,
  wslconfigPath,
} from './desk-env.mjs';
import { VERCEL_TOKEN_PASS, endpointRow, isEndpointKind } from './endpoint-subscriptions.mjs';
import * as LS from './lint-scope.mjs';
import * as M from './machine.mjs';
import { withReach } from './row-filter.mjs';
import { startsTurbo } from './run-bounds.mjs';
import * as TS from './test-scope.mjs';
import { treeStatus } from './untracked.mjs';
import { benchedModels } from './usage-files.mjs';
import * as RC from './vmmem-reclaim.mjs';
import { jobKeyedPremerge } from './workflow-yaml.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

// What `get`, `list`, `perm`, `perm-or-unset` and `budget` print for one id, or null where they exit
// 3. The CLI cases print it and `config` snapshots it, so desk-env.sh's readers answer as they do.
const line = (v) => (v == null ? null : `${v}\n`);
const READS = {
  get: (id) => line(rowValue(id).value),
  list: (id) => {
    const r = rowItems(id);
    if (r.refused) throw r.refused;
    return r.items?.map(line).join('') ?? null;
  },
  perm: (id) => line(permission(id)),
  'perm-or-unset': (id) => line(permissionOrUnset(id)),
  budget: (which) => {
    const b = which === 'batch' ? batchBudget() : which === 'worker' ? workerBudget() : null;
    if (!b) throw new Error('usage: desk-env.mjs budget worker|batch');
    return line(b.off ? 'none' : b.usd);
  },
};
const printRead = (cmd, id) => {
  const out = READS[cmd](id);
  if (out == null) process.exit(3);
  process.stdout.write(out);
};

const deskEnvUsage = () => `usage: desk-env.mjs ${DESK_ENV_COMMANDS.join('|')}`;

// A §4 command row's items as { dir, cmd }, none where the row is `none` or unset.
const commandItems = (id) => { const v = configValues(id); return v && !isNone(v) ? v.map(parseCommandItem) : []; };
// The branch's changes against its merge base with --base <ref> (origin/<default> by default):
// committed, staged, unstaged and untracked, as test-scope.mjs parseNameStatus reads them.
function branchChanges(name) {
  const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
  if (!top) throw new Error(`desk-env ${name}: not inside a git work tree`);
  const i = args.indexOf('--base');
  const ref = i >= 0 && args[i + 1] ? args[i + 1] : `origin/${defaultBranch()}`;
  const mergeBase = git(top, 'merge-base', 'HEAD', ref);
  if (!mergeBase) throw new Error(`desk-env ${name}: no merge base between HEAD and ${ref}`);
  const tracked = TS.changesIn(top, mergeBase);
  if (!tracked) throw new Error(`desk-env ${name}: git could not list the changes since ${mergeBase}`);
  const untracked = git(top, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean);
  return { top, ref, changes: [...tracked, ...untracked.map((path) => ({ status: 'A', path }))] };
}
// What this branch lints (lint-scope.mjs lintRuns), in its pre-push form (forPush) with --push, and
// `unknown`, its UNKNOWN lines (test-scope.mjs unknownCoverage).
function branchLint(name, lintItems) {
  const { top, changes } = branchChanges(name);
  const pkgs = TS.workspacePackages(top);
  const relatedItems = withReach(commandItems('related-lint-cmd'), pkgs, top);
  const fullItems = withReach(lintItems, pkgs, top);
  const related = LS.lintRuns(changes, { relatedItems, fullItems });
  const d = args.includes('--push') ? LS.forPush(related, { fullLint: configValue('full-lint'), fullItems }) : related;
  return { ...d, unknown: TS.unknownCoverage(d.runs, d.scope === 'full' ? fullItems : [...relatedItems, ...fullItems], d.touched) };
}
const skippedLine = (d) => `skipped=${d.skipped.length}${d.skipped.length ? ` (covered by no Lint item, or a kind its linter does not read: ${d.skipped.join(' ')})` : ''}`;

const [cmd, ...args] = process.argv.slice(2);
if (process.env.DESK_AUTOPILOT_WORKER === '1' && WORKER_DENIED_WRITES.includes(`${cmd} ${args[0]}`)) {
  console.error(`desk-env ${cmd} ${args[0]}: refused in an autopilot worker; this change is the user's to confirm.`);
  process.exit(4);
}
if (!DESK_ENV_COMMANDS.includes(cmd)) { console.error(deskEnvUsage()); process.exit(2); }
// The words after cmd that desk-env-cli-commands.mjs lists as a subcommand: '' where the one there is not
// listed, which leaves it an argument. `is` tells a branch whether it is the one asked for.
const sub = pick(SUBCOMMANDS, [cmd, ...args]).name.slice(cmd.length + 1);
const is = asker(sub, { print: args[0] === '--subcommands', under: cmd });
pinConfig();
try {
  switch (cmd) {
    case 'where': {
      const w = whereJson();
      const q = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;
      console.log(`SLUG=${q(w.slug)}`);
      console.log(`GH_REPO=${q(w.gh_repo)}`);
      console.log(`CONFIG=${q(w.config)}`);
      console.log(`CREDS=${q(w.creds)}`);
      console.log(`EXISTS=${w.exists ? 'yes' : 'no'}`);
      if (!w.slug) process.exit(3);
      break;
    }
    case 'show': {
      const p = configPathOrNull();
      const ids = args[0] === '--rows' ? args.slice(1) : null;
      let want;
      try {
        if (ids?.length === 0) throw new GetJsonUsage('usage: desk-env.mjs show --rows <id>...');
        if (ids) checkIds('desk-env show --rows', ids);
        else want = checkSections('desk-env show', args, ['rules']);
      } catch (e) { if (!(e instanceof GetJsonUsage)) throw e; console.error(e.message); process.exit(2); }
      if (!p || !existsSync(p)) { console.error('desk-env show: no config for this repo (run /desk-setup)'); process.exit(3); }
      console.log(ids ? showRows(ids) : configRows(readFileSync(p, 'utf8'), want));
      break;
    }
    case 'list':
      printRead(cmd, args[0]);
      break;
    case 'cmds': {
      const v = configValues(args[0]);
      if (v == null) process.exit(3);
      if (isNone(v)) break;
      // §4 Timezone tests prints ZONE<TAB>DIR<TAB>CMD, and names an item it cannot read on stderr.
      if (args[0] === 'tz-test-cmd') {
        for (const x of v) {
          const c = parseTzItem(x);
          if (c) console.log(`${c.zone}\t${c.dir}\t${c.cmd}`);
          else { console.error(`desk-env cmds: §4 Timezone tests item "${x}" ${TZ_ITEM_REFUSED}`); process.exitCode = 4; }
        }
        break;
      }
      for (const x of v) { const c = parseCommandItem(x); console.log(`${c.dir}\t${c.cmd}`); }
      break;
    }
    case 'required-fields': {
      console.log(JSON.stringify(requiredFields(args[0] ?? '')));
      break;
    }
    case 'get': {
      if (!args.includes('--json')) { printRead(cmd, args[0]); break; }
      let out;
      try { out = getJson(args); } catch (e) { if (!(e instanceof GetJsonUsage)) throw e; console.error(e.message); process.exit(2); }
      const { noConfig, ...shown } = out;
      console.log(JSON.stringify(shown, null, 2));
      // exitCode, not exit: a pipe on macOS is written asynchronously, and exit would cut the JSON short.
      if (noConfig) process.exitCode = 3;
      else if (Object.values(out.rows).some((r) => r.errors.length)) process.exitCode = 4;
      break;
    }
    case 'review-cmd': {
      const { run } = reviewRows();
      if (run == null) process.exit(3);
      console.log(run);
      break;
    }
    case 'verdict-logins': {
      // The logins a verdict is read as desk's own from, comma-separated (merge-driver.sh's --handle).
      const l = verdictLogins();
      if (!l) process.exit(3);
      console.log(l);
      break;
    }
    case 'levers': {
      // `levers freeze [reason]` and `levers thaw [reason]` set and clear the machine-wide freeze;
      // `levers <name>` prints on or off; bare, what is on, where each lever's state comes from, the
      // freeze, and every name desk does not know. An invalid row is said either way, and exits 1
      // only bare, so a script asking about one lever still reads `off`.
      // lever-log.mjs imports desk-env.mjs, so it is loaded without `await`: awaiting it here would
      // leave each module waiting for the other to finish, and node would exit with nothing written.
      const leverLog = (fn) => import('./lever-log.mjs').then(fn, (e) => { console.error(`desk-env levers: the lever log: ${e.message}`); process.exitCode = 1; });
      if (is('freeze') || is('thaw')) {
        const event = setFreeze(sub, args.slice(1).join(' ').trim());
        if (event) leverLog((LL) => { process.exitCode = logEveryRepo(LL.append, event); });
        break;
      }
      const s = leverStates();
      if (s.from === 'row') leverLog((LL) => logRowChange(s.row, LL));
      const l = levers();
      const known = `known: ${LEVERS.join(', ')}`;
      const row = `config §3b "${CONFIG_ROWS.levers.row}"`;
      if (s.invalid) {
        console.error(`desk-env: ${row} is invalid: ${s.invalid}`);
        if (!args[0]) process.exitCode = 1;
      }
      if (args[0]) {
        // A lever with more than two arms prints the value this ticket's pin gave it, else off, as
        // desk's own reads take it (lever-pin.mjs leverValueFor): the row names no value. One with a
        // row_value that is on with no value (the row names it, or a pin from when it had two arms
        // has it on) prints that, and one with row_set on with no value prints on. The registry imports
        // desk-env.mjs, so it is loaded without await.
        const value = leverValue(args[0]);
        if (value) { console.log(value); break; }
        import('./lever-registry.mjs').then(({ REGISTRY, isValued }) => {
          const reg = REGISTRY[args[0]];
          const on = leverOn(args[0], l);
          console.log(!isValued(reg) || (on && reg.row_set) ? (on ? 'on' : 'off') : on && reg.row_value ? reg.row_value : 'off');
          if (!LEVERS.includes(args[0])) console.error(`desk-env: "${args[0]}" is not a lever desk knows (${known}); read as off`);
        }, (e) => { console.error(`desk-env levers: the lever registry: ${e.message}`); process.exitCode = 1; });
        break;
      }
      // A row naming a trial's arms prints the lever with the arms it draws; one naming arms the lever
      // does not have is refused, and the lever reads as off. The registry imports desk-env.mjs, so it
      // is loaded without await, and the rest is printed once it has loaded.
      import('./lever-registry.mjs').then(async ({ REGISTRY, trialArms, drawWords, stateWord, preconditions, repoValues }) => {
        const checked = trialArms(s, REGISTRY);
        // With `auto`, each lever's state in this repo is read from its lever log.
        let managed = null;
        let managedError = null;
        let byLever = {};
        if (Object.values(checked.states).includes('auto')) {
          const { leverStatesIn } = await import('./levers-auto.mjs');
          try {
            const slug = repoSlug();
            managed = { slug, events: (await import('./lever-log.mjs')).read(slug).events };
          } catch (e) { managedError = e; }
          byLever = leverStatesIn(managed?.events ?? [], REGISTRY);
        }
        const draws = (n) => drawWords(REGISTRY[n], { state: checked.states[n] === 'auto' ? byLever[n]?.state : null, trial: checked.trial, arms: checked.arms[n] });
        for (const m of Object.values(checked.refused)) console.error(`desk-env: ${row}: ${m}`);
        console.log(`on: ${l.on.join(' ') || 'none'}`);
        console.log(`from: ${s.from === 'pin' ? 'this ticket\'s pin (DESK_LEVERS)' : `${row}, \`${s.row ?? 'none'}\``}`);
        for (const n of LEVERS) console.log([`${n}: ${stateWord(REGISTRY[n], checked.states[n], byLever[n]?.value)}`, draws(n)].filter(Boolean).join(', '));
        if (process.env.DESK_LEVER_VALUES) console.log(`values: ${process.env.DESK_LEVER_VALUES} (this ticket's pin, DESK_LEVER_VALUES)`);
        const f = leversFrozen();
        if (f) console.log(`frozen: every trial in every repo is stopped, since ${f.at}${f.reason ? ` (${f.reason})` : ''}; desk-env levers thaw ends it`);
        if (l.unknown.length) console.log(`unknown: ${l.unknown.join(' ')} (${row} names levers desk does not know; each is read as off; ${known})`);
        // At a Worker location with a local share, the levers needing local workers are eligible for the
        // tickets that run here alone (lever-registry.mjs preconditions).
        let share = 0;
        try { share = workerLocalShare(); } catch { /* a row that does not parse is said where it is read */ }
        if (share) {
          const values = repoValues();
          const only = Object.keys(REGISTRY).filter((n) => preconditions(n, values).notes.length);
          if (only.length) console.log(`eligible, local share only: ${only.join(' ')} (config §3b "Worker location" keeps ${share}% of cloud-able tickets on this computer; only those, and the tickets placement keeps here, draw them)`);
        }
        // With `auto`, one line of each managed lever's state in this repo.
        if (managed) {
          const { summaryLine } = await import('./lever-changes.mjs');
          const line = summaryLine({ ...managed, states: checked.states, trial: checked.trial, arms: checked.arms });
          if (line) console.log(line);
        } else if (managedError) { console.error(`desk-env levers: the summary line: ${managedError.message}`); process.exitCode = 1; }
      }).catch((e) => { console.error(`desk-env levers: the lever registry: ${e.message}`); process.exitCode = 1; });
      break;
    }
    case 'lines': {
      // The wrappers lever's one wrapper: `sed -n A,Bp <file>` as one command, refused whatever a
      // worker's reading tools are refused (desk-lines.mjs).
      if (!leverOn('wrappers')) {
        console.error(`desk-env lines: refused: the wrappers lever is off (config §3b "${CONFIG_ROWS.levers.row}"). Read the range with the Read tool's offset and limit`);
        process.exit(3);
      }
      const L = await import('./desk-lines.mjs');
      const range = L.parseRange(args[1]);
      if (!args[0] || !range || args.length > 2) { console.error('usage: desk-env lines <file> <A>[,<B>|,$]   (prints what sed -n A,Bp <file> prints)'); process.exit(2); }
      let reads;
      try { reads = L.workerReads(); } catch (e) { console.error(`desk-env lines: refused: ${e.message}`); process.exit(1); }
      let creds = reads?.creds ?? null;
      try { creds ??= credsDir(); } catch { /* no repo config: no credentials directory to keep out of */ }
      const why = L.readRefusal(args[0], { creds, dirs: reads?.dirs ?? null, envFiles: reads?.envFiles ?? [] });
      if (why) { console.error(`desk-env lines: refused: ${why}`); process.exit(1); }
      let text;
      try { text = readFileSync(args[0], 'latin1'); }
      catch (e) { console.error(`desk-env lines: ${args[0]}: ${e.code === 'ENOENT' ? 'No such file or directory' : e.code === 'EISDIR' ? 'Is a directory' : e.message}`); process.exit(1); }
      process.stdout.write(L.sliceLines(text, range), 'latin1');
      break;
    }
    case 'batch-base': {
      const b = batchBase();
      if (!b) process.exit(3);
      console.log(b);
      break;
    }
    case 'ticket-kind': {
      const r = ticketKind(args[0]);
      if (!r.ok) { console.error(`desk: ${r.error}`); process.exit(2); }
      console.log(r.kind);
      break;
    }
    case 'ticketless-label': {
      if (!args[0]) { console.error('usage: desk-env ticketless-label <TICKET>'); process.exit(2); }
      const w = ticketlessLabelFor(args[0]);
      if (w?.label) console.log(w.label);
      else if (w?.why) { console.error(`desk: ${w.why}`); process.exit(3); }
      break;
    }
    case 'tracker-change': {
      if (!args[1]) { console.error('usage: desk-env tracker-change <from> <to>'); process.exit(2); }
      for (const line of trackerChangeLines(args[0], args[1])) console.log(line);
      break;
    }
    case 'branch-check': {
      const why = branchProblem(args[0]);
      if (why) { console.error(`desk: branch '${args[0] ?? ''}' is not usable: ${why}`); process.exit(1); }
      break;
    }
    case 'perm-or-unset':
    case 'perm':
      printRead(cmd, args[0]);
      break;
    case 'config': {
      // Every value desk-env.sh's readers (desk_cfg, desk_list, desk_perm, desk_perm_or_unset,
      // desk_budget) give, as assignments for desk_load_config to eval: `=` and what get, list, perm,
      // perm-or-unset or budget prints, or `!` for one that exits 3. A read that fails is assigned
      // empty, so the shell asks node for it alone and gets that read's own error, and a value from
      // an earlier snapshot is not kept. default-branch is left out: it follows the queue's batch
      // base, which can change mid-run.
      const out = [];
      const put = (kind, cmd, id) => {
        if (!/^[a-z0-9-]+$/.test(id)) return;
        let v;
        try { v = READS[cmd](id); v = v == null ? '!' : `=${v}`; } catch { v = ''; }
        out.push(`_DESK_${kind}_${id.replaceAll('-', '_')}=${shellQuote(v)}`);
      };
      for (const id of Object.keys(CONFIG_ROWS)) {
        if (id !== 'default-branch') put('G', 'get', id);
        put('L', 'list', id);
      }
      for (const id of Object.keys(PERMISSION_KEYS)) {
        put('P', 'perm', id);
        put('U', 'perm-or-unset', id);
      }
      put('B', 'budget', 'worker');
      put('B', 'budget', 'batch');
      console.log(out.join('\n'));
      break;
    }
    case 'merge-grant': {
      const g = mergeGrant();
      console.log(`${g.by ?? 'none'}\t${g.why}`);
      if (!g.by) process.exit(1);
      break;
    }
    case 'key':
      if (!PERMISSION_KEYS[args[0]]) throw new Error(`desk-env: unknown permission id "${args[0]}"`);
      console.log(PERMISSION_KEYS[args[0]]);
      break;
    // lever-part: model finder start
    case 'model': {
      // §3b Worker models' finder or text model; `none` when it is unset (no override). Exits 0
      // either way, so a worker reads the answer without a compound `; echo $?`. The finder model
      // is the alias the finder-model lever drew for the ticket (finderModel); `--row` reads
      // the row alone, for desk-review's simplicity seat, which the lever does not move.
      const row = args[1] === '--row';
      if (!EXTRA_MODELS.includes(args[0]) || (args[1] != null && !row)) throw new Error(`usage: desk-env.mjs model ${EXTRA_MODELS.join('|')} [--row]`);
      console.log((args[0] === 'finder' && !row ? finderModel() : workerModels()[args[0]]) || 'none');
      break;
    }
    // lever-part: model finder end
    // lever-part: effort start
    case 'effort':
      // What spawn-worker.sh launches a session at; a malformed §3b Worker effort row exits 4.
      if (!args[0]) throw new Error(`usage: desk-env.mjs effort ${EFFORT_STARTS.join('|')}`);
      console.log(workerEffort(args[0]));
      break;
    // lever-part: effort end
    case 'budget':
      printRead(cmd, args[0]);
      break;
    case 'ids':
      for (const [id, key] of Object.entries(PERMISSION_KEYS)) console.log(`perm ${id} -> §3 ${key} = ${permission(id)}`);
      for (const [id, r] of Object.entries(CONFIG_ROWS)) {
        // A row `list` refuses is not set, whatever its first item reads as through `get`.
        let refused = null;
        try { configValues(id); } catch (e) { if (!(e instanceof DeskConfigError)) throw e; refused = e.message; }
        console.log(`get  ${id} -> §${r.section} "${r.row}" = ${refused ? `(not readable: ${refused})` : configValue(id)?.replaceAll('\n', ' · ') ?? '(unset)'}`);
      }
      break;
    case 'paths': {
      // --machine: only the entries no repo is needed for, so a caller outside a configured repo
      // can still find desk's own directories.
      // Outside a configured repo, the bare form prints the machine paths too, and each per-repo one
      // as an unset comment rather than a fallback guessed without a repo, then still exits 4.
      const keys = args[0] === '--machine' ? MACHINE_PATHS : Object.keys(PATHS);
      let noRepo = null;
      if (keys.some((k) => !MACHINE_PATHS.includes(k))) {
        try { repoRoot(); } catch (e) { if (!(e instanceof DeskConfigError)) throw e; noRepo = e; }
      }
      const lines = keys.map((k) => [k, noRepo && !MACHINE_PATHS.includes(k) ? null : PATHS[k]()]);
      for (const [k, v] of lines) console.log(v == null ? `# ${k} unset: no repo config` : `${k}=${shellQuote(v)}`);
      if (noRepo) {
        console.error(`desk-env paths: no repo config found, so only the machine paths are set. ${noRepo.message}`);
        process.exit(4);
      }
      break;
    }
    case 'take-batch': {
      // Loading desk-env.mjs already took --batch out of argv and checked it, so the shell has one parser.
      const batchArg = takenBatchArg();
      if (batchArg) console.log(`export DESK_BATCH=${shellQuote(batchArg)}`);
      console.log(`DESK_ARGS=(${args.map((a) => shellQuote(a)).join(' ')})`);
      break;
    }
    case 'identity':
      for (const [k, f] of Object.entries(IDENTITY)) console.log(`${k}=${shellQuote(f())}`);
      break;
    case 'git-author': {
      const a = gitAuthor();
      if (!a) process.exit(3);
      console.log(`${a.name}\t${a.email}`);
      break;
    }
    case 'sentry': {
      // `sentry` says what it read and exits 3 where Sentry is off; `sentry api <path>` runs curl on one
      // Sentry API path, handing it the token on stdin, so only curl's output is printed.
      const approved = args.includes('--approved');
      const rest = args.filter((a) => a !== '--approved');
      const word = 'api', isApi = (is(word) || rest[0] === word) && rest.length === 2 && /^(?![/-])(?!.*\.\.)(?!.*:\/\/)\S+$/.test(rest[1]);
      if (rest.length ? !isApi : approved) { console.error('usage: desk-env.mjs sentry [api [--approved] <path under /api/0/>]'); process.exit(2); }
      const s = sentryConfig();
      for (const p of s.problems) console.error(`desk-env sentry: ${p}`);
      if (!isApi) {
        const q = (v) => shellQuote(v ?? '');
        console.log(`SENTRY=${s.on ? 'on' : 'off'}`);
        console.log(`ORG=${q(s.org)}`);
        console.log(`PROJECTS=${q(s.projects.join(' '))}`);
        console.log(`ENVIRONMENT=${q(s.environment)}`);
        console.log(`TOKEN_FILE=${q(s.tokenFile)}`);
        console.log(`RULE=${q(s.rule?.query)}`);
        console.log(`MIN_EVENTS=${s.rule?.events ?? ''}`);
        console.log(`MIN_USERS=${s.rule?.users ?? ''}`);
        console.log(`PER_DAY=${s.perDay}`);
        console.log(`LABELS=${q(s.labels.join(' '))}`);
        if (!s.on) process.exit(3);
        break;
      }
      if (!s.on) process.exit(3);
      const grant = permission('sentry-read');
      const worker = process.env.DESK_AUTOPILOT_WORKER === '1';
      if (!(grant === 'yes' || (grant === 'ask' && approved && !worker))) {
        const why = grant !== 'ask' ? '' : worker ? ' and this is an autopilot worker' : ': pass --approved once the user has said yes to this read';
        console.error(`desk-env sentry api: refused: §3 sentry-read is ${grant}${why}`);
        process.exit(4);
      }
      const r = spawnSync('curl', ['-sS', '--fail-with-body', '-K', '-', `https://sentry.io/api/0/${rest[1]}`],
        { input: sentryCurlConfig(s), stdio: ['pipe', 'inherit', 'inherit'] });
      if (r.error) { console.error(`desk-env sentry api: could not run curl: ${/** @type {NodeJS.ErrnoException} */ (r.error).code ?? r.error.message}`); process.exit(1); }
      process.exit(r.status ?? 1);
      break;
    }
    case 'mem': {
      if (is('avail')) console.log(availableGiB().toFixed(1));
      else if (is('used')) console.log(usedGiB().toFixed(1));
      else if (is('rss')) console.log(rssGiB().toFixed(1));
      else if (is('watch')) {
        // Runs until killed (a Monitor); prints only when the condition has held for the window.
        const opt = (name, dflt) => { const i = args.indexOf(name); return i > 0 && Number(args[i + 1]) > 0 ? Number(args[i + 1]) : dflt; };
        const cfg = { band: sustainedBandGiB(), windowMs: opt('--window', 300) * 1000 };
        const intervalMs = opt('--interval', 30) * 1000;
        let state = null;
        let harm = null;
        let unread = null;
        // The worker logs and the harm record are this batch's; with no state folder neither is kept.
        let stateFolder = null;
        try { stateFolder = stateDir(); } catch { /* not in a desk repo */ }
        const thresholds = harmThresholds();
        // The WSL reclaim runs from here when its machine profile row is on, before the harm sample
        // reads vmmem, so a run it makes is in that reading.
        const reclaim = wslOrNot() ? reclaimSettings() : { on: false };
        let logsSeen = null;
        // A restarted watch keeps what the last one recorded, so its recent signals still hold.
        let record = stateFolder ? readHarmRecord(stateFolder) : null;
        let recordUnwritten = null;
        // macOS swap is read through leases.mjs's sampler, imported here since it imports desk-env.
        const { sampleLoad } = await import('./leases.mjs');
        for (;;) {
          // A sample whose processes cannot be read is skipped, said once until ps reads again.
          let heavy = null;
          try { heavy = heavyProcesses().length; unread = null; } catch (e) {
            if (unread !== e.message) console.log(`HEAVY-UNKNOWN: ${e.message}`);
            unread = e.message;
          }
          const avail = availableGiB();
          const r = heavy === null ? { state } : sustainedStep(state, { now: Date.now(), avail, heavy }, cfg);
          state = r.state;
          if (r.line) console.log(r.line);
          // --window is the avail watch's; the harm signals keep their own ten-minute window.
          const tail = stateFolder ? workerLogTail(join(stateFolder, 'logs'), logsSeen) : { seen: null, chunks: [] };
          logsSeen = tail.seen;
          const now = Date.now();
          // A worker queue.mjs stop ended leaves exit 137 that is no OOM; the avail band is the pressure line.
          const stops = stateFolder ? readStops(stateFolder) : null;
          const reclaimed = RC.reclaimTick({ now, settings: reclaim, read: vmmemNow, file: reclaimLogFile(), by: 'watch', everyMs: intervalMs });
          if (reclaimed) console.log(reclaimed);
          const h = harmStep(harm, { now, ...harmSample({ load: sampleLoad }), workers: tail.chunks, availGiB: avail, stops }, { ...thresholds, lowAvailGiB: cfg.band });
          harm = h.state;
          for (const l of h.lines) console.log(l);
          if (stateFolder && (h.lines.length || h.standing.length)) {
            record = harmRecord(record, { now, lines: h.lines, standing: h.standing });
            try { writeHarmRecord(stateFolder, record); recordUnwritten = null; } catch (e) {
              if (recordUnwritten !== e.message) console.log(`HARM-UNRECORDED: ${e.message}: the pass cannot see these signals, so hold spawns by hand`);
              recordUnwritten = e.message;
            }
          }
          await new Promise((res) => setTimeout(res, intervalMs));
        }
      }
      // `status`, and so is `mem` alone or with a word it does not know.
      else if (is('status') || !sub) {
        console.log(memStatusLine());
        if (wslOrNot()) console.log(RC.reclaimStatusLine(reclaimSettings(), RC.lastReclaim(reclaimLogFile()), Date.now(), RC.readBeat(reclaimLogFile())));
      }
      break;
    }
    case 'heavy':
      for (const p of heavyProcesses()) console.log(`${p.pid} ${p.args}`);
      break;
    case 'test-scope': {
      // What a worker tests before it pushes: the branch's changes against the merge base with
      // origin/<default> (committed, staged, unstaged and untracked), decided by test-scope.mjs.
      const { top, ref, changes } = branchChanges('test-scope');
      const pkgs = TS.workspacePackages(top);
      const relatedItems = withReach(commandItems('related-test-cmd'), pkgs, top);
      const suites = { relatedItems, fullItems: withReach(commandItems('test-cmd'), pkgs, top) };
      let d = TS.decide(changes, { shared: TS.sharedPackages(pkgs), related: relatedItems.length > 0 });
      // With §4 Large related runs `ci`, the one Related tests command, where it plans its own runs, says
      // whether the change reaches most suites. A plan that fails leaves the decision as it was. The plan
      // reads origin/<default>, so a --base other than that asks for none.
      const [own] = relatedItems;
      if (d.scope !== 'none' && ref === `origin/${defaultBranch()}` && String(configValue('related-large-runs') ?? '').toLowerCase() === 'ci'
        && relatedItems.length === 1 && suites.fullItems.length === 1 && own.dir === suites.fullItems[0].dir
        && TS.plansItself(own.cmd, (p) => { try { return readFileSync(join(top, own.dir, p), 'utf8'); } catch { return null; } })) {
        const prefix = commandPrefix();
        const r = spawnSync('sh', ['-c', `${prefix ? `${prefix} ` : ''}${own.cmd} --plan`], { cwd: join(top, own.dir), encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'ignore'] });
        d = TS.leaveToCi(d, r.status === 0 ? TS.parsePlan(r.stdout) : null);
      }
      // A touched workspace no item covers runs its own test script, or is named UNCOVERED.
      const loose = TS.uncoveredWorkspaces(d, pkgs, suites);
      const label = (w) => `${w.dir}${w.name ? ` (${w.name})` : ''}`;
      console.log(`scope=${d.scope}`);
      console.log(`reason=${d.reason}`);
      console.log(`changed=${d.files.length}`);
      for (const w of loose.filter((x) => x.test)) console.log(`workspace=${label(w)} has a changed file no §4 Related or Unit tests item covers, so its suite line runs its package.json test script (${w.test}) there; workspace-test caps it, so add no --maxWorkers`);
      const ran = TS.runs(d, suites);
      for (const r of ran.filter((x) => startsTurbo(x.cmd, join(top, x.dir)))) console.log(`turbo=${r.dir === '.' ? '' : `${r.dir}: `}${r.cmd} is a turbo run, which takes no worker cap flag: add no --maxWorkers, as with-lock.sh passes the cap to its tasks where it can`);
      for (const r of ran) console.log(`${r.dir}\t${r.cmd}\t${r.files.join(' ')}`);
      for (const w of loose.filter((x) => x.test)) console.log(`.\tdesk-env workspace-test ${w.dir}\t`);
      for (const l of TS.unknownCoverage(ran, d.scope === 'full' ? suites.fullItems : [...relatedItems, ...suites.fullItems], d.touched)) console.log(l);
      for (const w of loose.filter((x) => !x.test)) console.log(`UNCOVERED\t${label(w)}\thas a changed file no §4 Related or Unit tests item covers and no package.json test script: nothing ran for it, so the PR's Testing names it untested and never says its tests passed`);
      break;
    }
    case 'lint-scope': {
      // What a worker lints (lint-scope.mjs lintRuns): §4 Related lint on its changed files, or §4 Lint in
      // full. --push is the pre-push check, which keeps §4 Lint in full unless §4 Full lint before push
      // is `ci`, so CI's lint is the full one.
      const d = branchLint('lint-scope', commandItems('lint-cmd'));
      console.log(`scope=${d.scope}`);
      console.log(`reason=${d.reason}`);
      console.log(`changed=${d.files.length}`);
      console.log(skippedLine(d));
      for (const r of d.runs) console.log(`${r.dir}\t${r.cmd}\t${r.files.join(' ')}`);
      for (const l of d.unknown) console.log(l);
      break;
    }
    case 'workspace-test': {
      // One workspace package's own package.json test script, in its directory, capped where it is
      // Vitest or Jest; test-scope prints it as a suite line, so the worker runs it under the test lock.
      // The package is read from the worktree now, so a workspace the branch added runs too, and
      // nothing but a workspace package's test script runs here.
      const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
      if (!top) throw new Error('desk-env workspace-test: not inside a git work tree');
      if (args.length !== 1) { console.error('usage: desk-env.mjs workspace-test <workspace dir>'); process.exit(2); }
      const want = args[0].replace(/^(\.\/)+/, '').replace(/\/+$/, '');
      const w = TS.workspacePackages(top).find((p) => p.dir === want);
      if (!w) { console.error(`desk-env workspace-test: ${args[0]} is not a workspace package of ${top}`); process.exit(2); }
      if (!w.test) { console.error(`desk-env workspace-test: ${w.dir} has no package.json test script`); process.exit(2); }
      const pmItems = configValues('package-manager');
      const cmd = TS.workspaceTestCmd(TS.packageManager(top, pmItems && !isNone(pmItems) ? pmItems[0] : null), w.test, configValue('test-cap'));
      const prefix = commandPrefix();
      const [bin, ...argv] = prefix ? ['sh', '-c', `${prefix} ${cmd}`] : cmd.split(' ');
      const r = spawnSync(bin, argv, { cwd: join(top, w.dir), stdio: 'inherit' });
      const code = r.status ?? 1;
      console.log(`${code === 0 ? 'PASS' : 'FAIL'} ${w.dir}: ${cmd} (exit ${code})`);
      process.exitCode = code === 0 ? 0 : 1;
      break;
    }
    case 'baseline': {
      // A worker's §4 Typecheck or Lint, compared with the batch base's recorded errors where config
      // §4 Baseline checks is on (baseline.mjs); otherwise its own exit decides, saying why.
      const B = await import('./baseline.mjs');
      const name = args[0];
      if (!B.CHECKS[name]) { console.error('usage: desk-env.mjs baseline typecheck|lint [--push]'); process.exit(2); }
      const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
      if (!top) throw new Error('desk-env baseline: not inside a git work tree');
      const row = B.CHECKS[name];
      const v = configValues(row);
      const list = commandItems(row);
      if (!list.length) { console.log(`config §4 ${CONFIG_ROWS[row].row} is ${v ? 'none' : 'unset'}: nothing to run`); break; }
      const branch = defaultBranch();
      const a = B.activeBaseline({ setting: configValue('baseline-checks'), base: branch !== configValue('default-branch') ? branch : null, stateDir: stateDir() });
      if (a.on) {
        console.log(`baseline: ${a.b.base} at ${a.b.sha.slice(0, 12)}, recorded ${a.b.at}`);
        const at = git(top, 'merge-base', 'HEAD', `origin/${a.b.base}`);
        if (at && at !== a.b.sha) console.log(`note: this branch is on ${at.slice(0, 12)}, not the recorded ${a.b.sha.slice(0, 12)}: an error the base fixed or added since reads differently until you rebase`);
      } else console.log(`baseline: off (${a.why}): no comparison, so every error fails`);
      const prefix = commandPrefix();
      // Lint runs what `desk-env lint-scope` picks: §4 Related lint on the changed files where it can.
      let plan = list.map(({ dir, cmd }) => ({ dir, cmd, run: cmd, label: cmd, of: null }));
      if (name === 'lint') {
        const d = branchLint('baseline', list);
        console.log(`lint scope=${d.scope}: ${d.reason}`);
        if (d.skipped.length) console.log(skippedLine(d));
        for (const l of d.unknown) console.log(l);
        plan = B.lintPlan(d, list);
      }
      let pass = true;
      for (const item of plan) {
        const { dir } = item;
        const run = B.runItem({ bin: runBin(), root: top, dir, cmd: item.run, lock: lockFor(item.of ? 'related-lint-cmd' : row), prefix });
        if (!a.on) {
          if (run.out.trim()) console.log(run.out.trimEnd());
          console.log(`${run.code === 0 ? 'PASS' : 'FAIL'} ${dir === '.' ? '' : `${dir}: `}${item.label} (exit ${run.code})`);
          pass &&= run.code === 0;
          continue;
        }
        const entry = B.entryFor(a.b.checks?.[name], item);
        const r = B.compareRun({ entry, run, root: top, dir, cmd: item.label });
        for (const l of r.lines) console.log(l);
        pass &&= r.pass;
      }
      process.exitCode = pass ? 0 : 1;
      break;
    }
    case 'uuid':
      console.log(uuid());
      break;
    case 'default-mode': {
      const { mode, file } = sessionDefaultMode();
      console.log(`DEFAULT_MODE=${mode ?? 'unset'}`);
      console.log(`SOURCE=${file ?? 'none'}`);
      if (mode === 'dontAsk') { console.error(`WARNING: ${DONTASK_WARNING} (${file})`); process.exit(1); }
      break;
    }
    case 'unset': {
      const parsed = parseConfig();
      if (!parsed.exists) { console.error(`desk: no repo config found at ${configPathHint()}. Run inside the repo, or /desk-setup.`); process.exit(3); }
      const rows = unsetRows(parsed);
      if (args.includes('--json')) console.log(JSON.stringify({ config: parsed.path, rows }));
      else for (const r of rows) console.log(`§${r.section}\t${r.label}`);
      break;
    }
    case 'drift': {
      const ai = args.indexOf('--app');
      if (ai >= 0) {
        // One app's setup gaps, for the one screenshot park that names them all.
        const dir = args[ai + 1];
        if (!dir || dir.startsWith('-') || args.includes('--all')) { console.error('usage: desk-env.mjs drift --app <app dir>'); process.exit(2); }
        const config = configPathOrNull();
        if (!config || !existsSync(config)) throw new DeskConfigError(`desk-env drift: no config at ${configPathHint()}: run /desk-setup`);
        const parsed = parseConfigFile(config);
        const root = configRepoRoot(parsed) || process.cwd();
        const gaps = [...appSetupGaps(parsed, root, dir), ...await appPermissionGaps(parsed, root, dir)];
        for (const l of appGapLines(gaps, dir)) console.log(l);
        process.exitCode = gaps.length ? 1 : 0;
        break;
      }
      // One repo's config (the cwd's), or with --all every config under ~/.config/desk/repos/.
      const repos = args.includes('--all') ? configuredRepos() : [{ slug: null, config: configPathOrNull() }];
      if (!repos.length) { console.log(`no repo configs under ${join(deskConfigRoot(), 'repos')}`); break; }
      let drift = false;
      for (const { slug, config } of repos) {
        if (!config || !existsSync(config)) throw new DeskConfigError(`desk-env drift: no config at ${configPathHint()}: run /desk-setup`);
        const parsed = parseConfigFile(config);
        const root = configRepoRoot(parsed, { cwd: !slug });
        const premerge = driftValues(parsed, 'pre-merge-steps');
        const jobKeyed = root && premerge && !isNone(premerge) ? jobKeyedPremerge(premerge, root) : [];
        const { uncoveredCommands, ciCheckLine } = await import('./ci-commands.mjs');
        const ciChecks = root ? uncoveredCommands(parsed, root).map(ciCheckLine) : [];
        const { unsetWaiver, waiverLine } = await import('./waiver-label.mjs');
        const waivers = root ? unsetWaiver(parsed, root) : [];
        const { notRequired, notRequiredLine } = await import('./required-rules.mjs');
        const optional = notRequired(parsed);
        const lines = driftLines({ ...configDrift({ config, root }), grants: githubGrantDrift(parsed, ghRepoSettings), budgets: await repoBudgetDrift(parsed), jobKeyed, ciChecks, optional: optional ? notRequiredLine(optional) : null, waiver: waivers.length ? waiverLine(waivers) : null });
        if (lines[0] !== 'no drift') drift = true;
        // --rows: every §3 row with the asks it brings, which is not drift and leaves the exit code.
        if (args.includes('--rows')) lines.push(...askLines(askRows(parsed)));
        if (slug) console.log(`== ${slug}`);
        for (const l of lines) console.log(slug ? `  ${l}` : l);
      }
      process.exitCode = drift ? 1 : 0;
      break;
    }
    case 'forced': {
      // The rows this repo's settled rows force, with the value and why: what /desk-setup writes unasked.
      const config = configPathOrNull();
      if (!config || !existsSync(config)) { console.error(`desk: no repo config found at ${configPathHint()}. Run inside the repo, or /desk-setup.`); process.exit(3); }
      const forced = forcedIn(parseConfigFile(config));
      if (args.includes('--json')) console.log(JSON.stringify(forced, null, 2));
      else console.log(forced.length ? forced.map(forcedLine).join('\n') : 'no forced rows');
      break;
    }
    case 'add-row': {
      const i = args.indexOf('--note');
      const note = i >= 0 ? args[i + 1] ?? '' : '';
      const pos = i >= 0 ? [...args.slice(0, i), ...args.slice(i + 2)] : args;
      if (pos.length < 3) throw new Error('usage: desk-env.mjs add-row <section> <§3 key | "row name"> <value> [<value>…] [--note "<text>"]');
      const r = addTemplateRow({ config: configPathOrNull(), section: pos[0], row: pos[1], value: pos.slice(2), note });
      console.log(`ADDED §${r.section} ${r.label}: ${r.line}`);
      // A row with its own cell parser is read back as `show --rows` reads it, every span, not as a perm.
      if (r.section === '3' && ownCellPerm(ROWS.find((e) => e.kind === 'perm' && e.id === norm(r.label)))) console.log(showRows([norm(r.label)]));
      else if (r.section === '3' && PERMISSION_KEYS[norm(r.label)]) console.log(`perm ${norm(r.label)} = ${permission(norm(r.label))}`);
      break;
    }
    case 'row': {
      if (!is('set') || args.length < 3) throw new Error('usage: desk-env.mjs row set <id | §3 key | "row name"> <value> [<value>…]');
      const r = setConfigRow({ config: configPathOrNull(), row: args[1], value: args.slice(2) });
      const spans = (xs) => (xs ? xs.map((x) => `\`${x}\``).join(' ') : '(no row)');
      if (r.unchanged) { console.log(`UNCHANGED §${r.section} ${r.label}: already ${spans(r.now)}. Nothing written.`); break; }
      console.log(`SET §${r.section} ${r.label}: ${spans(r.was)} -> ${spans(r.now)} (previous copy: ${r.backup})`);
      break;
    }
    case 'port-in-use':
      process.exit((await portInUse(Number(args[0]))) ? 0 : 1);
      break;
    case 'ports': {
      // --cap: the worker cap /desk-setup has just been told, before it is written to the config.
      const slug = currentRepo().slug;
      const i = args.indexOf('--cap');
      const cap = (i >= 0 ? positiveInt(args[i + 1]) : null) ?? concurrencyLimits().cap;
      const others = repoPortClaims().filter((c) => c.slug !== slug);
      const port = positiveInt(configValue('dev-port'));
      const self = port ? { slug, port, last: port + cap } : null;
      for (const c of [...others, ...(self ? [self] : [])]) {
        console.log(`REPO\t${c.slug}\t${c.port}\tworkers ${c.port + 1}-${c.last}${c === self ? '\t(this repo)' : ''}`);
      }
      for (const c of self ? portClashes(self, others) : []) {
        console.log(`CLASH\t${c.slug}\t${c.port}\tworkers ${c.port + 1}-${c.last}`);
      }
      console.log(`PROPOSE\t${proposePort(cap, others) ?? 'none'}`);
      break;
    }
    case 'diff': {
      if (args.length) { console.error('usage: desk-env.mjs diff'); process.exit(2); }
      const { channel, bad } = releaseChannel();
      if (bad) console.error(`warning: ${bad} (desk-env machine set ${B.CHANNEL_KEY}=${B.CHANNELS.join('|')})`);
      const lines = B.diffLines(behaviourValues());
      console.log(lines.length ? lines.join('\n') : `every behaviour setting is at its default (${B.CHANNEL_KEY} ${channel})`);
      break;
    }
    case 'machine': {
      const [, ...rest] = args;
      const [key] = rest;
      const path = machineProfilePath();
      if (is('get') || is('why')) {
        const k = String(key ?? '').toLowerCase();
        // A row desk no longer reads has no value, whatever the profile holds: `why` says why.
        const gone = M.removedLine(k);
        if (gone && sub === 'why') { console.log(gone); break; }
        if (gone) { console.error(gone); process.exit(3); }
        const v = sub === 'get' ? machineValue(k) : machineWhy(k);
        if (v == null) process.exit(3);
        console.log(v);
        break;
      }
      const setWsl = is('wslconfig set');
      if (is('wslconfig') || setWsl) {
        // WSL's own page-cache reclaim in the Windows-side .wslconfig: read, or with `set`, set to dropCache.
        if (!wslOrNot()) { console.error('not WSL: .wslconfig is read only on WSL'); process.exit(3); }
        const file = wslconfigPath();
        if (!file) { console.error('the Windows user folder could not be found (cmd.exe /c echo %USERPROFILE%, then wslpath), so .wslconfig is not known'); process.exit(3); }
        const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
        if (setWsl) {
          if (/^dropcache$/i.test(RC.wslconfigReclaim(text) ?? '')) { console.log(`${file} already sets autoMemoryReclaim=dropCache`); break; }
          console.log(writeWithBackup(file, RC.withDropCache(text)));
          console.log('autoMemoryReclaim=dropCache applies after the next WSL restart (wsl.exe --shutdown from Windows, which ends every WSL process)');
          break;
        }
        if (key != null) { console.error('usage: desk-env.mjs machine wslconfig [set]'); process.exit(2); }
        console.log(`WSLCONFIG=${shellQuote(file)}`);
        console.log(`AUTO_MEMORY_RECLAIM=${RC.wslconfigReclaim(text) ?? 'unset'}`);
        break;
      }
      if (is('calibrate')) {
        // Measures person-baseline-gb and person-baseline-cpu on this computer with nobody at it.
        const P = await import('./person-use.mjs');
        const opts = { minutes: P.CALIBRATE.minutes, everyS: P.CALIBRATE.everyS, marginPct: P.CALIBRATE.marginPct };
        const flags = { '--minutes': 'minutes', '--every': 'everyS', '--margin': 'marginPct' };
        for (let j = 0; j < rest.length; j += 2) {
          const k = flags[rest[j]];
          const n = Number(rest[j + 1]);
          if (!k || !(n > 0) || (k === 'marginPct' && n >= 100)) {
            console.error('usage: desk-env.mjs machine calibrate [--minutes <n>] [--every <seconds>] [--margin <percent under 100>]');
            process.exit(2);
          }
          opts[k] = n;
        }
        const wsl = wslOrNot();
        const marks = [binDir, runBin, worktreesDir].map((f) => { try { return f(); } catch { return null; } }).filter(Boolean);
        const held = () => { const procs = P.readProcs(); return procs ? P.othersHold(procs, { marks, self: process.pid }) : null; };
        const r = await P.sampleBaseline({
          idle: () => P.readIdle(process.env, { wsl })?.s ?? null, held, say: (l) => console.log(l),
          sleep: (ms) => new Promise((res) => setTimeout(res, ms)), minutes: opts.minutes, everyS: opts.everyS,
        });
        if (!r.ok) { console.error(`nothing written: ${r.why}`); process.exit(3); }
        const b = P.baselineOf(r.readings, { marginPct: opts.marginPct });
        const day = M.localDay();
        const over = `${b.n} readings over ${opts.minutes} min with no input`;
        const rows = [
          { key: 'person-baseline-gb', value: String(b.gb), why: `calibrated ${day}: median ${b.medianGb} GB of ${over}, plus ${b.marginGb} GB margin` },
          { key: 'person-baseline-cpu', value: String(b.cpu), why: `calibrated ${day}: median ${b.medianCpu} cores of ${over}, plus ${b.marginCpu} cores margin` },
        ];
        for (const row of rows) {
          const bad = M.benchSettingError(row.key, row.value);
          if (bad) { console.error(`nothing written: ${bad}`); process.exit(1); }
        }
        console.log(M.withProfileLock(path, () => writeWithBackup(path, M.setSizingRows(existsSync(path) ? readFileSync(path, 'utf8') : M.BENCH_ONLY_PROFILE, rows))));
        const stored = M.readProfile(path)?.sizing ?? {};
        for (const row of rows) console.log(`  ${row.key}: ${stored[row.key]?.value} (${stored[row.key]?.why})`);
        if (!P.personUseRows((k) => machineValue(k)).on) console.log('person-use is off, so nothing reads these rows until it is on: desk-env machine set person-use=on');
        break;
      }
      const profile = sub ? machineProfile() : null;
      if (is('set')) {
        // Every pair is checked before anything is written, so one bad value stores nothing. A
        // proposed size is stored as an override; `<size>=` clears one back to the proposal.
        const rows = [];
        const ri = rest.indexOf('--reason');
        const reason = ri >= 0 ? rest[ri + 1] : '';
        if (ri >= 0 && !String(reason ?? '').trim()) { console.error('nothing written: --reason needs the reason as its next argument'); process.exit(1); }
        const pairs = ri >= 0 ? rest.filter((_, j) => j !== ri && j !== ri + 1) : rest;
        for (const pair of pairs) {
          const i = pair.indexOf('=');
          const k = (i > 0 ? pair.slice(0, i) : pair).trim().toLowerCase();
          const v = i > 0 ? pair.slice(i + 1).trim() : '';
          if (i > 0 && k === B.CHANNEL_KEY) {
            const bad = B.channelProblem(v);
            if (bad) { console.error(`nothing written: ${bad}`); process.exit(1); }
            rows.push({ key: k, value: v.toLowerCase(), why: 'release channel: early turns on each new behaviour unset where it lives; stable keeps its default (desk-env diff)' });
            continue;
          }
          if (i > 0 && B.behaviourOf(k)?.where === 'repo') {
            if (!B.ON_OFF.includes(v)) { console.error(`nothing written: \`${k}\` is "${v}": want on or off`); process.exit(1); }
            rows.push({ key: k, value: v, why: 'this computer\'s value for every repo whose config leaves it unset (desk-env diff)' });
            continue;
          }
          if (i > 0 && M.isSizingKey(k)) {
            if (v === '') {
              if (!M.isOverride(profile?.sizing?.[k])) { console.error(`nothing written: \`${k}\` holds no override to clear`); process.exit(1); }
              // Back to what the rules propose for the hardware the profile records; with none
              // recorded there is no proposal, so the row goes.
              const recorded = M.sizesProposed(profile) ? Object.fromEntries(Object.entries(profile.hardware).map(([hk, h]) => [hk, h.value])) : null;
              const back = recorded ? M.propose(recorded).find((s) => s.key === k) : null;
              rows.push(back ?? { key: k, value: null });
              continue;
            }
            const bad = M.sizingSettingError(k, v);
            if (bad) { console.error(`nothing written: ${bad}`); process.exit(1); }
            rows.push({ key: k, value: v, why: M.overrideWhy(reason) });
            continue;
          }
          // A row desk no longer reads is only ever taken out: `<key>=`.
          if (i > 0 && M.removedLine(k)) {
            if (v !== '') { console.error(`nothing written: ${M.removedLine(k)}`); process.exit(1); }
            rows.push({ key: k, value: null });
            continue;
          }
          // `load-limit-per-core=` and `host-reserve-gb=` take the row off again: no number means no limit.
          if (i > 0 && [M.LOAD_LIMIT_KEY, M.HOST_RESERVE_KEY].includes(k) && v === '') { rows.push({ key: k, value: null }); continue; }
          const bad = i > 0 ? M.benchSettingError(k, v) : `"${pair}" is not <key>=<value>`;
          if (bad) { console.error(`nothing written: ${bad}${i > 0 && !M.benchWhy(k) ? `, or a size: ${M.SIZING_KEYS.join(', ')}` : ''}`); process.exit(1); }
          rows.push({ key: k, value: v, why: M.benchWhy(k) });
        }
        if (!rows.length) { console.error('usage: desk-env.mjs machine set <key>=<value>...'); process.exit(2); }
        // Without a profile, one is started holding only these rows: no hardware, so the next detect
        // still offers the whole proposal.
        console.log(M.withProfileLock(path, () => writeWithBackup(path, M.setSizingRows(existsSync(path) ? readFileSync(path, 'utf8') : M.BENCH_ONLY_PROFILE, rows))));
        // Read back from the written file, so what prints is what the readers will get.
        const stored = M.readProfile(path)?.sizing ?? {};
        for (const r of rows) console.log(stored[r.key] ? `  ${r.key}: ${stored[r.key].value} (${stored[r.key].why})` : `  ${r.key}: removed`);
        break;
      }
      const hw = sub ? M.gather() : null;
      const proposal = hw && M.propose(hw);
      if (is('detect')) {
        for (const k of M.HARDWARE_KEYS) console.log(`${k.padEnd(18)} ${hw[k]}`);
        if (!profile) { console.log(`\nno profile at ${path}: desk-env machine propose shows the sizes it would write`); break; }
        let olderWaiters = [];
        try { olderWaiters = (await import('./leases.mjs')).olderWaiters({ dir: lockDir(), psRows }); } catch { /* unread: none named */ }
        const problems = M.profileProblems(profile, { olderWaiters });
        if (problems.length) console.log(`\nrows in ${path} it cannot read (desk-env machine set <key>=<value> rewrites one):`);
        for (const p of problems) console.log(`  ${p}`);
        const gone = M.removedRows(profile);
        if (gone.length) console.log(`\nrows in ${path} desk no longer reads:`);
        for (const g of gone) console.log(`  ${g}`);
        // Listed before the no-sizes stop: `machine set` can start a profile holding only an override.
        const ovr = M.sizingOverrides(profile, proposal);
        if (ovr.length) console.log('\noverrides kept (a re-write keeps them; desk-env machine write --drop-override <key> drops one):');
        for (const o of ovr) console.log(`  ${o.key}: ${o.value} (the rules propose ${o.proposed}) ${o.why}`);
        if (!M.sizesProposed(profile)) { console.log(`\nno sizes proposed in ${path} yet: desk-env machine propose shows the sizes it would write`); break; }
        const hwc = M.hardwareChanges(profile, hw);
        const szc = M.sizingChanges(profile, proposal);
        if (!hwc.length && !szc.length) { console.log(`\nunchanged since ${path}`); break; }
        if (hwc.length) console.log(`\nhardware changed since ${path}:`);
        for (const c of hwc) console.log(`  ${c.key}: ${c.was} -> ${c.now}`);
        if (szc.length) console.log('\nthe rules would now propose:');
        for (const c of szc) console.log(`  ${c.key}: ${c.was} -> ${c.now}`);
        console.log('\nre-propose the sizes: desk-env machine propose, then desk-env machine write once confirmed');
        break;
      }
      if (is('propose')) {
        for (const s of proposal) {
          const was = profile?.sizing[s.key]?.value;
          const ovr = M.isOverride(profile?.sizing[s.key]) ? ', an override that write keeps' : '';
          console.log(`${s.key.padEnd(27)} ${s.value.padEnd(8)} ${s.why}${was != null && (was !== s.value || ovr) ? `  (profile: ${was}${ovr})` : ''}`);
        }
        // Warned on what a write would keep: the proposal with the profile's overrides in it.
        for (const w of M.sizingWarnings(M.rewrittenSizing(profile, proposal), hw)) console.log(`\nwarning: ${w}`);
        break;
      }
      // write: overwrites; /desk-setup runs it only after the user confirms the proposal. Overrides
      // and the rows the proposal does not make (the bench settings) are kept; --drop-override <key>
      // replaces one override with the proposal.
      if (!is('write')) {
        console.error('usage: desk-env.mjs machine detect|propose|write|set <key>=<value>...|calibrate|get <key>|why <key>|wslconfig [set]');
        process.exit(2);
      }
      const drop = [];
      for (let j = 0; j < rest.length; j++) {
        if (rest[j] !== '--drop-override') { console.error(`usage: desk-env.mjs machine write [--drop-override <key>]...: "${rest[j]}" is not one`); process.exit(2); }
        const k = String(rest[++j] ?? '').trim().toLowerCase();
        if (!M.isOverride(profile?.sizing?.[k]) || !M.isSizingKey(k)) { console.error(`nothing written: \`${k}\` is not an override in ${path}`); process.exit(1); }
        drop.push(k);
      }
      // Re-read under the lock, so a row another writer set since this run read the profile is kept.
      console.log(M.withProfileLock(path, () => writeWithBackup(path, M.renderProfile(hw, M.rewrittenSizing(M.readProfile(path), proposal, drop), new Date().toISOString().slice(0, 10)))));
      for (const k of drop) console.log(`dropped override ${k}: now ${proposal.find((s) => s.key === k).value}, as proposed`);
      for (const o of M.sizingOverrides(profile, proposal).filter((x) => !drop.includes(x.key))) {
        console.log(`kept override ${o.key}: ${o.value} (the rules propose ${o.proposed}); desk-env machine write --drop-override ${o.key} drops it`);
      }
      break;
    }
    case 'repo': {
      const [, slug, pair, ...more] = args;
      const i = String(pair ?? '').indexOf('=');
      if (!is('set') || !slug || i <= 0 || more.length) { console.error('usage: desk-env.mjs repo set <repo> <setting>=on|off'); process.exit(2); }
      console.log(setRepoBehaviour(slug, pair.slice(0, i).trim().toLowerCase(), pair.slice(i + 1).trim()));
      break;
    }
    case 'costs': {
      const [, ...rest] = args;
      const C = await import('./costs.mjs');
      const path = costsPath();
      const saved = C.readCosts(path);
      if (is('show')) {
        if (!saved.exists) { console.log(`no cost sources (no file at ${path}): /desk-setup costs records them`); break; }
        if (rest.includes('--json')) { console.log(JSON.stringify({ names: C.costsByName(saved), budget: saved.budget, logins: saved.logins }, null, 2)); break; }
        for (const l of C.proposalLines(saved)) console.log(l);
        break;
      }
      const detect = is('detect');
      const edits = C.parseEdits(detect || !sub ? [] : rest);
      const found = sub ? await C.detect({ repos: configuredRepos() }) : null;
      if (detect) {
        console.log(`github (gh signed in as ${found.login ?? 'nobody: gh auth login'}):`);
        for (const r of found.repos) console.log(`  ${r.ghRepo}  (repo ${r.slug})`);
        console.log(`vercel (${found.vercel.auth}):${found.vercel.error ? ` ${found.vercel.error}` : ''}`);
        for (const t of found.vercel.teams) console.log(`  ${t.slug}  ${t.id}  plan ${t.plan}  projects: ${t.projects.join(', ') || 'none'}`);
        console.log(`aws (${found.aws.path}):${found.aws.error ? ` ${found.aws.error}` : ''}`);
        for (const p of found.aws.profiles) console.log(`  ${p}`);
        break;
      }
      const proposal = found && C.propose({ found, saved, edits, today: new Date().toISOString().slice(0, 10) });
      if (is('propose')) {
        for (const w of [found.vercel.error && `vercel: ${found.vercel.error}`, found.aws.error && `aws: ${found.aws.error}`].filter(Boolean)) console.log(`warning: ${w}`);
        for (const l of C.proposalLines(proposal)) console.log(l);
        console.log(`\nnothing written: desk-env costs write with the same options saves this to ${path}`);
        break;
      }
      if (!is('write')) {
        console.error('usage: desk-env.mjs costs detect|propose|write|show [--name <supplier>:<key>=<name>] [--drop <supplier>:<key>] [--actions-budget <usd>] [--credit <profile>=<usd>@<YYYY-MM-DD>]');
        process.exit(2);
      }
      // write: overwrites; /desk-setup costs runs it only after the user confirms the proposal.
      console.log(writeWithBackup(path, C.renderCosts(proposal)));
      break;
    }
    case 'logins': {
      const [, ...rest] = args;
      const L = await import('./logins.mjs');
      const path = subscriptionsPath();
      let subs = L.readSubscriptions(path);
      const json = rest.includes('--json');
      // The folders under ~/.claude-logins and ~/.codex-logins left out as not logins, each named with why;
      // never `folder`, the one check --folder lists.
      const skipped = (folder = null) => L.TOOLS.flatMap((t) => L.skippedFolders(t, subs.logins, subs.removed)).filter((s) => s.name !== folder);
      const sayNotLogins = (folder = null) => { const s = skipped(folder); if (s.length) console.log(['', ...s.map(L.skippedLine)].join('\n')); };
      if (is('list')) {
        // A file still in the older rules is written once as one default per tool and the rest unused.
        const was = subs;
        subs = L.migrateSubscriptions(was);
        if (L.needsMigration(was) && !was.errors.length && process.env.DESK_AUTOPILOT_WORKER !== '1') {
          const text = L.renderSubscriptions(subs.logins.filter((l) => l.source === 'file'), subs.removed, L.restOf(subs));
          const wrote = writeWithBackup(path, text, { dated: true });
          console.error(`${path}: now records one default per tool and every other login as unused; ${wrote}`);
          for (const l of L.migrationLines(was, text)) console.error(l);
        }
        if (json) console.log(JSON.stringify({ file: path, exists: subs.exists, errors: subs.errors, logins: subs.logins.map(L.loginJson), skipped: skipped() }, null, 2));
        else {
          for (const l of L.listLines(subs, path)) console.log(l);
          sayNotLogins();
        }
        break;
      }
      if (is('check')) {
        const flag = rest.indexOf('--folder');
        const folder = flag >= 0 ? rest[flag + 1] : null;
        if (flag >= 0 && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(folder ?? '')) {
          console.error('desk-env logins check: --folder takes the name of a folder under a logins folder, e.g. login-3');
          process.exit(2);
        }
        const r = L.checkLogins(subs, { keep: folder ? L.TOOLS.map((t) => join(L.loginsFolder(t), folder)) : [] });
        // Each Claude login desk may start work on, and the configured repos' checkouts it has a
        // first-run prompt still to answer for.
        const checkouts = repoCheckouts();
        const trust = r.logins.filter((l) => l.tool === 'claude' && l.rule !== 'off').map((l) => ({ login: l, repos: L.untrustedRepos(l, checkouts) }));
        if (json) {
          console.log(JSON.stringify({ file: path, exists: r.exists, errors: r.errors, logins: r.logins.map(L.loginJson), usable: r.usable.map((l) => `${l.tool}:${l.name}`),
            interactive: { account: r.interactive.email, unknown: r.interactive.unknown }, shared: r.shared,
            untrusted: Object.fromEntries(trust.map((x) => [x.login.name, x.repos.map((u) => u.slug)])), skipped: skipped(folder) }, null, 2));
          break;
        }
        for (const l of L.checkLines(r, path)) console.log(l);
        sayNotLogins(folder);
        if (checkouts.length) {
          console.log('');
          for (const { login, repos: u } of trust) {
            console.log(u.length ? `claude ${login.name} has not trusted ${u.map((x) => x.slug).join(', ')}; run once in a terminal:` : `claude ${login.name} trusts every configured repo`);
            for (const x of u) console.log(`  ${x.slug}: ${x.fix}`);
          }
        }
        break;
      }
      // The repos pinned to login `l`: it is neither removed nor turned off.
      const repos = (l) => pinnedRepos(L, subs, l);
      if (is('set') && rest.length >= 3) {
        const [tool, name, ...rule] = rest;
        const r = L.setRule(subs, { tool, name, rule: rule.join(' '), check: () => L.checkLogins(subs), repos });
        console.log(writeWithBackup(path, r.text));
        console.log(`${tool} ${name}: ${r.login.rule === 'off' ? 'off' : 'unused'}`);
        break;
      }
      if (is('default') && rest.length === 2) {
        const [tool, who] = rest;
        // The Claude default at a usage limit stays the default until it resets.
        const { loginLimit } = await import('./usage-probe.mjs');
        const r = L.setDefault(subs, { tool, who, limitOf: (login) => loginLimit({ login }) });
        console.log(writeWithBackup(path, r.text));
        console.log(`${tool} ${r.login.name}: default${r.was ? `; ${r.was.name}: unused` : ''}`);
        break;
      }
      if (is('remove') && rest.length === 2) {
        const [tool, name] = rest;
        const r = L.removeLogin(subs, { tool, name, check: () => L.checkLogins(subs), repos });
        console.log(writeWithBackup(path, r.text));
        console.log(`${tool} ${name}: removed; ${r.login.folder} and its sign-in are left as they are`);
        break;
      }
      if (is('pin') && rest.length === 2 && rest[0] === 'claude') {
        const r = L.pinLogin(subs, { tool: 'claude', name: rest[1], check: () => L.checkLogins(subs) });
        console.log(writeWithBackup(path, r.text, { dated: r.migrated }));
        if (r.migrated) for (const l of L.migrationLines(subs, r.text)) console.log(l);
        console.log(`claude ${r.login.name}: pinned to ${r.login.account}, ${L.ruleWord(r.login)}`);
        break;
      }
      if (is('fee') && rest.length >= 3) {
        const [tool, name, fee, ...plan] = rest;
        const r = L.setFee(subs, { tool, name, fee, plan: plan.join(' ') });
        console.log(writeWithBackup(path, r.text));
        console.log(`${tool} ${name}: ${r.login.fee ? `${r.login.fee.plan}, $${r.login.fee.usd.toFixed(2)} a month` : 'fee not set'}`);
        break;
      }
      if (is('migrate') && rest.length === 0) {
        // A file still storing a Claude `fallback` row is written as one default per tool and the rest
        // unused, as list does.
        if (!L.needsPinMigration(subs) && L.retiredFallbacks(subs).length && !subs.errors.length) {
          const text = L.renderSubscriptions(L.migrateSubscriptions(subs).logins.filter((l) => l.source === 'file'), subs.removed, L.restOf(subs));
          console.log(writeWithBackup(path, text, { dated: true }));
          for (const l of L.migrationLines(subs, text)) console.log(l);
          break;
        }
        if (!L.needsPinMigration(subs)) { console.log('nothing to migrate'); break; }
        const r = L.migratePins(subs, () => L.checkLogins(subs));
        if (r.text === null) { console.log('nothing to migrate'); break; }
        console.log(writeWithBackup(path, r.text, { dated: true }));
        for (const l of L.migrationLines(subs, r.text)) console.log(l);
        if (r.hint) console.log(`add ${r.hint} with a in view 6`);
        break;
      }
      console.error(`usage: desk-env.mjs logins list|check [--json] | default <claude|codex> <name|account> | set <claude|codex> <name> <${Object.keys(L.SET_WORDS).join('|')}> | remove <claude|codex> <name> | fee <claude|codex> <name> <usd|none> [<plan>] | pin claude <name> | migrate`);
      process.exit(2);
      break;
    }
    case 'subscription': {
      const [, ...rest] = args;
      const L = await import('./logins.mjs');
      const path = subscriptionsPath();
      const subs = L.readSubscriptions(path);
      const json = args.includes('--json');
      const shown = (r) => ({ email: r.email, source: r.source, login: r.login?.name ?? null, folder: r.login?.folder ?? null, configDir: r.login?.configDir ?? null });
      // A refusal from logins.mjs, named as this command's, exit 4.
      const said = (fn) => { try { return fn(); } catch (e) { throw e instanceof DeskConfigError ? e : new DeskConfigError(`desk-env subscription ${sub}: ${e.message.replace(/^logins: /, '')}`); } };
      const roleWord = (v) => { if (!L.ROLES.includes(v)) throw new DeskConfigError(`desk-env subscription ${sub}: the role is coding or reviews, not "${v}"`); return v; };
      const nothing = (why) => new DeskConfigError(`desk-env subscription ${sub}: ${why}; nothing changed`);
      if (is('list') && rest.every((a) => a === '--json')) {
        const now = migratedSubs(L, readSubs(L, path), path);
        const roles = L.subscriptionRoles(now, configuredRepos().map((r) => r.slug));
        const O = await import('./login-owners.mjs');
        const pool = O.ownerRule();
        // Each Token Pass subscription's credit, as Vercel reports it now.
        const TP = await import('./token-pass-usage.mjs');
        const credits = Object.fromEntries(await Promise.all(roles.rows.filter((s) => s.tool === VERCEL_TOKEN_PASS.kind).map(async (s) => [s.n, await TP.checkTokenPassKey(s)])));
        if (json) {
          const withCredit = (s) => ({ ...L.subscriptionJson(s), ...(credits[s.n] ? { credit: TP.creditJson(credits[s.n]) } : {}) });
          console.log(JSON.stringify({ file: path, exists: now.exists, errors: now.errors, subscriptions: roles.rows.map(withCredit),
            repos: roles.repos.map((r) => ({ slug: r.slug, coding: r.coding.sub?.n ?? null, coding_pinned: r.coding.pinned, reviews: r.reviews.sub?.n ?? null, reviews_pinned: r.reviews.pinned, same_reviewer: r.same })),
            owners: pool && !pool.problem ? { owner: pool.owner, pooled: pool.owners, until: pool.until, ended: pool.ended, permitted: pool.permitted, unowned: O.unowned(now).map((s) => s.n) } : null }, null, 2));
        } else for (const l of L.subscriptionLines(now, roles, path, { owners: [O.ruleLine(pool), O.unownedLine(pool, pool ? O.unowned(now) : [])].filter(Boolean),
          notes: Object.fromEntries(Object.entries(credits).map(([n, c]) => [n, TP.checkText(c)])) })) console.log(l);
        break;
      }
      // Whose a Claude account is, recorded on its account so every folder signed in to it shares it.
      if (is('owner') && rest.length === 2) {
        const read = readSubs(L, path);
        const target = said(() => L.subscriptionAt(read, rest[0]));
        const r = (() => { try { return L.setOwner(read, target, rest[1]); } catch (e) { throw nothing(e.message); } })();
        console.log(writeWithBackup(path, r.text));
        const owner = L.ownerOfAccount(L.readSubscriptions(path), r.account);
        console.log(`${L.subLabel(target)}: ${r.account} is ${owner ? `owned by ${owner}` : 'owned by no one'}${r.was && r.was !== owner ? ` (was ${r.was})` : ''}`);
        break;
      }
      if (is('set') && rest.length === 2) {
        const r = await setRepoSubscription(rest[0], rest[1]);
        console.log(`${r.slug}: Subscription ${r.now} (was ${r.was})`);
        // The switch stands; what its login has still to answer for the repo's checkout is said.
        for (const l of untrustedLines(untrustedByLogin(L, L.readSubscriptions(path), { only: r.slug }))) console.log(l);
        break;
      }
      if (is('set') && rest.length === 3) {
        const slug = repoNamed(rest[0], sub);
        const role = roleWord(rest[1]);
        const read = readSubs(L, path);
        const target = rest[2] === 'default' ? null : said(() => L.subscriptionAt(read, rest[2]));
        const why = target && L.takeRefusal(target, role);
        if (why) throw nothing(why);
        const now = migratedSubs(L, read, path);
        const { loginLimit } = await import('./usage-probe.mjs');
        const r = said(() => L.setRepoPin(now, { slug, role, pin: target && L.pinOf(target), limitOf: (login) => loginLimit({ login }) }));
        console.log(writeWithBackup(path, r.text));
        console.log(`${slug}: ${role} ${target ? `pinned to ${L.subLabel(target)}` : 'follows the default'}${r.was ? ` (was ${L.pinWord(r.was)})` : ''}`);
        if (role === 'coding') for (const l of untrustedLines(untrustedByLogin(L, L.readSubscriptions(path), { only: slug }))) console.log(l);
        break;
      }
      if (is('default') && rest.length === 2) {
        const role = roleWord(rest[0]);
        const read = readSubs(L, path);
        const target = said(() => L.subscriptionAt(read, rest[1]));
        const why = L.takeRefusal(target, role);
        if (why) throw nothing(why);
        // The Claude default at a usage limit stays the default until it resets.
        const { loginLimit } = await import('./usage-probe.mjs');
        const r = said(() => (role === 'coding' ? L.setCodingDefault(read, target, { limitOf: (login) => loginLimit({ login }) }) : L.setReviewsDefault(read, target)));
        console.log(writeWithBackup(path, r.text));
        const was = r.was && L.numbered(read).find((s) => s.tool === r.was.tool && s.dir === r.was.dir);
        console.log(`${role}: ${L.subLabel(target)} is the default${was ? `; ${L.subLabel(was)} no longer is` : ''}`);
        break;
      }
      if (is('add') && (rest.length === 2 || rest.length === 3)) {
        const kinds = L.KINDS.filter((k) => !L.TOOLS.includes(k));
        if (!kinds.includes(rest[0])) throw new DeskConfigError(`desk-env subscription add: a Claude or Codex subscription is added by signing a folder in (desk-q view 6, a); this adds ${kinds.join(' or ')} <name> [<key file>]`);
        const file = rest[2] ? resolve(rest[2]) : null;
        const read = readSubs(L, path);
        // A Token Pass key is added only once Vercel takes it as a Token Pass-scoped key with a pass active.
        let check = null;
        if (rest[0] === VERCEL_TOKEN_PASS.kind) {
          const why = L.goNameWhy(read, rest[1], rest[0], file);
          if (why) throw nothing(why);
          const dir = file ?? L.keyPath(rest[0], rest[1]);
          const TP = await import('./token-pass-usage.mjs');
          check = await TP.checkTokenPassKey({ dir, folder: L.tilde(dir) }, { scope: true });
          if (check.state !== 'accepted') throw nothing(check.why);
          check = TP.checkText(check);
        }
        const r = said(() => L.addGo(read, rest[1], rest[0], file));
        console.log(writeWithBackup(path, r.text));
        const s = L.numbered(L.readSubscriptions(path)).find((x) => x.tool === rest[0] && x.name === rest[1]);
        if (check) console.log(`${L.subLabel(s)}: added, reading its key from ${L.tilde(s.dir)}; ${check}`);
        else if (file) console.log(`${L.subLabel(s)}: added, reading its key from ${L.tilde(s.dir)}, which should be open to you only (chmod 600); desk never shows it.`);
        else console.log(`${L.subLabel(s)}: added. Put its API key in ${L.tilde(s.dir)}, open to you only (chmod 600); desk never shows it.`);
        break;
      }
      if (is('remove') && rest.length === 1) {
        const read = readSubs(L, path);
        const target = said(() => L.subscriptionAt(read, rest[0]));
        if (!L.TOOLS.includes(target.tool)) {
          const text = said(() => L.removeGo(read, target, L.subscriptionRoles(read, configuredRepos().map((r) => r.slug))));
          console.log(writeWithBackup(path, text));
          console.log(`${L.subLabel(target)}: removed; ${existsSync(target.dir) ? `its key file ${target.folder} is kept, and is not read again` : `it had no key file at ${target.folder}`}`);
          break;
        }
        const r = said(() => L.removeLogin(read, { tool: target.tool, name: target.name, check: () => L.checkLogins(read), repos: (l) => pinnedRepos(L, read, l) }));
        console.log(writeWithBackup(path, r.text));
        console.log(`${L.subLabel(target)}: removed; ${r.login.folder} and its sign-in are left as they are`);
        break;
      }
      if ((is('models') && rest.filter((a) => a !== '--json').length === 1) || (is('model') && rest.length === 2)) {
        const read = readSubs(L, path);
        const target = said(() => L.subscriptionAt(read, rest[0]));
        const fixed = endpointRow(target.tool)?.models;
        if (!fixed && target.tool !== L.GO) throw nothing(`only an OpenCode Go subscription takes a model (or a ${VERCEL_TOKEN_PASS.label} one), and ${L.subLabel(target)} is a ${L.KIND_LABEL[target.tool]} subscription`);
        const benched = benchedModels();
        if (sub === 'model') {
          let model;
          if (fixed) {
            // A kind with a fixed list (Token Pass's featured models) codes with one of those, benched or not.
            const ids = fixed.map((m) => `${target.tool}/${m}`);
            const asked = rest[1].toLowerCase().startsWith(`${target.tool}/`) ? rest[1] : `${target.tool}/${rest[1]}`;
            model = ids.find((m) => m.toLowerCase() === asked.toLowerCase());
            if (!model) throw nothing(`${asked} is not one of ${L.subLabel(target)}'s models: choose one of ${ids.join(', ')}`);
          } else {
            model = rest[1].includes('/') ? rest[1] : `${L.GO}/${rest[1]}`;
            if (!L.isGoModel(model)) throw nothing(`${model} is not an OpenCode Go model, and ${L.subLabel(target)} sends its key to OpenCode Go alone: choose one of desk-env subscription models ${rest[0]}`);
            if (!benched.has(model.toLowerCase())) throw nothing(`${model} has not been benched, and desk codes only on a benched model: bench it first (/desk-bench)`);
          }
          console.log(writeWithBackup(path, said(() => L.setGoModel(read, target, model))));
          console.log(`${L.subLabel(target)}: codes with ${model}`);
          break;
        }
        let ids;
        if (fixed) ids = fixed.map((m) => `${target.tool}/${m}`);
        else try { ids = (await L.readGoList()).map((m) => m.model); } catch (e) { throw new DeskConfigError(`desk-env subscription models: ${e.message}`); }
        const rows = ids.map((model) => ({ model, benched: benched.has(model.toLowerCase()), current: model === target.model }));
        if (json) console.log(JSON.stringify({ subscription: target.n, models: rows }, null, 2));
        else for (const r of rows) console.log(`${r.model}  ${r.benched ? 'benched' : 'not benched'}${r.current ? `  (${L.subLabel(target)} codes with it)` : ''}`);
        break;
      }
      // No provider gives an API key's email, nor OpenCode a Go key's plan, so the person records them on its row.
      if ((is('plan') || is('account')) && rest.length === 2) {
        const read = readSubs(L, path);
        const target = said(() => L.subscriptionAt(read, rest[0]));
        if (sub === 'account' ? !isEndpointKind(target.tool) : target.tool !== L.GO) throw nothing(`only ${sub === 'account' ? 'an API key' : 'an OpenCode Go'} subscription takes its ${sub} by hand, and ${L.subLabel(target)} is a ${L.KIND_LABEL[target.tool]} subscription, whose ${sub} desk reads from its sign-in`);
        if (sub === 'account') {
          const text = (() => { try { return L.setGoAccount(read, target, rest[1]); } catch (e) { throw nothing(e.message); } })();
          console.log(writeWithBackup(path, text));
          console.log(`${L.subLabel(target)}: account ${rest[1].trim().toLowerCase()}`);
          break;
        }
        const { newestPlans } = await import('./go-usage.mjs');
        const { goPlans } = await import('./bench-quota.mjs');
        const plans = newestPlans();
        if (!plans.ok) throw nothing(`desk knows no OpenCode Go plan yet: ${plans.why}`);
        const known = goPlans(plans).map((p) => p.plan);
        const text = (() => { try { return L.setGoPlan(read, target, rest[1], known); } catch (e) { throw nothing(e.message); } })();
        console.log(writeWithBackup(path, text));
        console.log(`${L.subLabel(target)}: plan ${L.numbered(L.readSubscriptions(path)).find((s) => s.tool === L.GO && s.dir === target.dir)?.plan ?? rest[1]}`);
        break;
      }
      if (is('fallback') && rest.length <= 1) {
        // Where new coding work goes while the Claude coding default is at its usage limit: the vendors
        // of the order in turn, one subscription each, or nowhere (off). Two machine rows, so turning it
        // off keeps the order.
        const name = (v) => L.KIND_LABEL[M.vendorKind(v)] ?? v;
        const read = readSubs(L, path);
        const said = (f) => {
          const where = f.order.map((v) => { const s = L.fallbackSubscription(read, v); return s ? `#${s.n} ${name(v)}` : `${name(v)} (none on this computer, so skipped)`; });
          if (!f.on) return `fallback: off; when Claude is full, its repos wait for the reset${f.order.length ? ` (order kept: ${f.order.join(',')})` : ''}`;
          if (!where.length) return 'fallback: on, but no vendor is listed, so when Claude is full its repos wait for the reset';
          return `fallback: when Claude is full, new coding work goes to ${where.join(', then ')}, then waits`;
        };
        // When the pass acts on it: at a real Claude usage limit, for repos that code on the Claude default.
        const pending = 'the pass acts on it at a real Claude usage limit, for repos that code on the Claude default: new coding work only, and paused workers to an endpoint provider only, never Codex';
        if (!rest.length) {
          const f = vendorFallback();
          if (f.problem) console.log(`${f.problem}; it reads as ${f.order.join(',')}`);
          console.log(said(f));
          console.log(pending);
          break;
        }
        const v = rest[0].trim().toLowerCase();
        const { refused } = setVendorFallback(v === 'on' || v === 'off' ? { on: v === 'on' } : { order: v, on: true });
        if (refused) throw new DeskConfigError(refused);
        console.log(said(vendorFallback()));
        console.log(pending);
        break;
      }
      if (!args.length || (args[0] === '--json' && !rest.length)) {
        const r = thisRepoSubscription(L, subs);
        if (r.go) {
          // No login: its workers run claude on OpenCode's endpoint with this key file and model.
          const s = { email: r.email, source: r.source, kind: L.GO, name: r.go.name, keyFile: r.go.folder, model: r.go.model ?? null };
          if (json) console.log(JSON.stringify(s, null, 2));
          else for (const [k, v] of [['SUBSCRIPTION', s.email], ['KIND', s.kind], ['NAME', s.name], ['KEY_FILE', s.keyFile], ['MODEL', s.model], ['SOURCE', s.source]]) console.log(`${k}=${shellQuote(v ?? '')}`);
          break;
        }
        if (r.codex) {
          // No Claude login: its workers run codex exec on this Codex login's folder.
          const s = { email: r.email, source: r.source, kind: 'codex', name: r.codex.name, folder: r.codex.folder };
          if (json) console.log(JSON.stringify(s, null, 2));
          else for (const [k, v] of [['SUBSCRIPTION', s.email], ['KIND', s.kind], ['NAME', s.name], ['FOLDER', s.folder], ['SOURCE', s.source]]) console.log(`${k}=${shellQuote(v ?? '')}`);
          break;
        }
        if (!r.login) {
          throw new DeskConfigError(`desk-env subscription: ${r.from} names ${r.email ?? r.pin}, which is not one of this computer's subscriptions, so this repo has none (it never falls back to the default): sign that account in and add it in desk-q view 6 (Usage), or change ${r.fix}`);
        }
        const s = shown(r);
        if (json) console.log(JSON.stringify(s, null, 2));
        else for (const [k, v] of [['SUBSCRIPTION', s.email], ['LOGIN', s.login], ['FOLDER', s.folder], ['CONFIG_DIR', s.configDir], ['SOURCE', s.source]]) console.log(`${k}=${shellQuote(v ?? '')}`);
        break;
      }
      if (is('cloud-trust') && !rest.length) {
        // The first-run prompts a cloud start of this repo would wait on, under each login
        // that may start its cloud sessions (its Subscription's), from each
        // login's .claude.json, read only. Each is printed with the command that answers it from the
        // checkout. Exit 1 while any is unanswered.
        const r = thisRepoSubscription(L, subs);
        const checkout = repoRoot();
        let open = 0;
        for (const login of [r.login].filter(Boolean)) {
          const g = L.firstRunGaps(login, checkout);
          if (g.unread) console.log(`${login.name}: ${g.file} could not be read (${g.unread}), so its answers are unknown`);
          else if (!g.gaps.length) console.log(`${login.name}: ${L.tilde(checkout)} is trusted, nothing to answer`);
          else { open += 1; const f = L.firstRunFix(g.gaps, login, checkout); console.log(`${login.name}: a cloud start would wait on ${f.names}. Run this once in a terminal: ${f.fix}`); }
        }
        if (!r.login) console.log(`no login: ${r.from} names ${r.email}, which is not one of this computer's subscriptions`);
        process.exitCode = open || !r.login ? 1 : 0;
        break;
      }
      console.error('usage: desk-env.mjs subscription [--json] | list [--json] | set <repo> <coding|reviews> <n|default> | set <slug> <default|email> | default <coding|reviews> <n> | add <opencode-go|vercel-token-pass> <name> [<key file>] | remove <n> | models <n> [--json] | model <n> <model> | owner <n> <work|personal|-> | fallback [<go,codex|none|on|off>] | cloud-trust');
      process.exit(2);
      break;
    }
    case 'lease':
      process.exit((await import('./leases.mjs')).leaseCli(args, { env: { machineValue, testLockSlots, lightLockSlots, psRows, lockDir } }));
    case 'preview-slot': {
      // preview-slot [--wait <seconds>] <label>: take the preview-build slot before a push, waiting
      // for the build in flight (default PREVIEW_WAIT_S). Exit 0 taken or nothing to take, 3 refused, 75
      // gave up waiting, as `lease acquire`.
      const i = args.indexOf('--wait');
      const wait = i < 0 ? PREVIEW_WAIT_S : Number(args[i + 1]);
      if (!Number.isInteger(wait) || wait < 0) { console.error('usage: desk-env preview-slot [--wait <seconds>] <label>'); process.exit(2); }
      const label = args.filter((_, k) => i < 0 || (k !== i && k !== i + 1)).join(' ').trim() || 'a push';
      const lease = previewSlotArgs(label, wait);
      if (!lease) { console.log('no preview slot to take: §4 Vercel names no team'); process.exit(0); }
      process.exit((await import('./leases.mjs')).leaseCli(lease, { env: { machineValue, testLockSlots, lightLockSlots, psRows } }));
    }
    case 'hold': {
      const r = (await import('./spawn-hold.mjs')).holdCli(args, { is });
      (r.code === 0 ? console.log : console.error)(r.out);
      process.exit(r.code);
    }
    case 'tree-status': {
      // tree-status [--run <run>]: this tree's changes, as `git status --porcelain --untracked-files=all`
      // prints them, without KNOWN_UNTRACKED (and that review run's scratch files). Exit 0 and nothing
      // printed is a clean tree; 1 lists the changes; 3 is not a git work tree.
      const i = args.indexOf('--run');
      const run = i < 0 ? null : args[i + 1];
      if ((i >= 0 && !run) || args.length !== (i < 0 ? 0 : 2)) { console.error('usage: desk-env tree-status [--run <run>]'); process.exit(2); }
      const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', maxBuffer: 64 << 20 });
      if (r.status !== 0) { console.error(`desk-env tree-status: ${(r.stderr || 'git status failed').trim()}`); process.exit(3); }
      const changes = treeStatus(r.stdout, { run });
      if (changes.length) { console.log(changes.join('\n')); process.exit(1); }
      break;
    }
    case 'promises': {
      // promises [--json] [--findings]: each flow desk promises happens on its own, its last evidence
      // and whether that is inside its window (promises.mjs). --findings adds a finding to this repo's
      // findings log for each broken flow no open ticket covers. --watch is the supervisor's hourly
      // check (promises.mjs watchTick): it prints what it raised and cleared, nothing when not yet due.
      // Its --as-of is the time its round of passes started, at which each flow's age is taken.
      const asOf = args[0] === '--watch' && args.length === 3 && args[1] === '--as-of' ? Date.parse(args[2]) : undefined;
      if (Number.isNaN(asOf) || (asOf == null && (args.some((a) => !['--json', '--findings', '--watch'].includes(a)) || (args.includes('--watch') && args.length > 1)))) {
        console.error('usage: desk-env promises [--json] [--findings] | promises --watch [--as-of <ISO time>]'); process.exit(2);
      }
      if ((args.includes('--findings') || args.includes('--watch')) && process.env.DESK_AUTOPILOT_WORKER === '1') {
        console.error(`desk-env promises ${args[0]}: refused in an autopilot worker; print a DESK_FINDING line for each instead.`);
        process.exit(4);
      }
      const P = await import('./promises.mjs');
      if (args.includes('--watch')) {
        const E = await import('./desk-env.mjs');
        const w = await P.watchTick(stateDir(), await P.liveWatchDeps(E, stateDir()), { asOf });
        if (w.lines.length) console.log(w.lines.join('\n'));
        break;
      }
      const rows = P.check(P.FLOWS, P.liveContext(await import('./desk-env.mjs')));
      const added = args.includes('--findings') ? (await import('./findings-log.mjs')).addFindings(P.findingsFor(rows, P.FLOWS), stateDir()) : [];
      if (args.includes('--json')) { console.log(JSON.stringify({ flows: rows, findings: added.map((f) => f.id) }, null, 2)); break; }
      for (const l of P.reportLines(rows)) console.log(l);
      if (args.includes('--findings')) console.log(`${added.length} finding(s) added to ${stateDir()}/findings.jsonl`);
      break;
    }
    case 'light-seats': {
      // Which of the simplicity and tests reviewers this round runs on Sonnet, under the finder-model
      // lever's sonnet-light value (light-reviewers.mjs).
      const options = Object.fromEntries(['ticket', 'round', 'panel', 'key', 'refuter'].map((k) => [k, { type: 'string' }]));
      let opt = {};
      try { opt = parseArgs({ args, options }).values; } catch { /* the usage below */ }
      const panel = opt.panel?.match(/[^\s,]+/g);
      if (!panel || !/^[1-9]\d*$/.test(opt.round) || !Object.keys(options).every((k) => opt[k])) {
        console.error('usage: desk-env light-seats --ticket <KEY> --round <n> --panel <role,…> --key <reviewed sha> --refuter <vendor>');
        process.exit(2);
      }
      const { lightSeats } = await import('./light-reviewers.mjs');
      console.log((await lightSeats({ ...opt, panel })).join('\n'));
      break;
    }
    // lever-part: seats start
    case 'seats': {
      // desk-review's seats for this round under the rereview-seats lever (rereview-seats.mjs), the
      // ticket's arm read from its pin: config (the whole panel) where it carries none.
      const usage = 'usage: desk-env seats --round <n> --panel <role,…> --key <reviewed sha> [--open <role,…>] [--lines <n> --files <n>]';
      const opt = {};
      for (let i = 0; i < args.length; i += 2) {
        const k = /^--(round|panel|key|open|lines|files)$/.exec(args[i])?.[1];
        if (!k || args[i + 1] == null || k in opt) { console.error(usage); process.exit(2); }
        opt[k] = args[i + 1];
      }
      const n = (k) => (opt[k] == null ? null : /^\d+$/.test(opt[k]) ? Number(opt[k]) : NaN);
      const roles = (k) => String(opt[k] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const round = n('round');
      if (!(round >= 1) || !opt.key || !roles('panel').length || [n('lines'), n('files')].some(Number.isNaN)) { console.error(usage); process.exit(2); }
      const { seatsLines } = await import('./rereview-seats.mjs');
      console.log(seatsLines({ arm: leverValue('rereview-seats') ?? 'config', key: `${opt.key}:${round}`, round, panel: roles('panel'),
        open: roles('open'), lines: n('lines'), files: n('files') }).join('\n'));
      break;
    }
    // lever-part: seats end
    default:
      console.error(deskEnvUsage());
      process.exit(2);
  }
} catch (e) {
  console.error(e.message);
  process.exit(e instanceof NoRepoConfigError ? 3 : e instanceof DeskConfigError ? 4 : 1);
}
