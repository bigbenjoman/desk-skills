#!/usr/bin/env node
// @ts-check
// Shared resolver for the desk/bin scripts: one place that turns "who am I, where is the repo,
// what am I allowed to do" into values, so no script hardcodes a person or a machine.
//
// Config is PER REPO: ~/.config/desk/repos/<slug>/config.md, where <slug> is `owner__name` of the
// origin remote of the repo the process runs in (DESK_REPO_DIR, else the cwd). Every worktree of a
// repo shares the remote, so they share one config. DESK_CONFIG overrides the lookup outright.
//
// Resolution order for every value: environment variable -> this repo's config -> default.
// Anything identity-shaped (GitHub handle, Jira name, repo root) has NO default and fails loudly:
// a guessed handle sends work to the wrong place silently.
//
// Also the portable OS helpers the scripts share (memory, uuid, ports), so Linux, WSL and macOS
// differ in exactly one file.
//
// Every desk command that loads this module, and every shell script that sources desk-env.sh, takes
// `--batch <name>` to act on that named batch, as DESK_BATCH=<name> does (takeBatchArg).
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
//                                             than two arms' value from the pin (DESK_LEVER_VALUES), off
//                                             with none. A row unlike the last one the
//                                             repo's lever log recorded is logged as a row_change. With
//                                             `auto` in the row, a last `levers: …` line gives each managed
//                                             lever's state in this repo (lever-changes.mjs summaryLine)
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
//                                             state and its last run (vmmem-reclaim.mjs)
//   node desk-env.mjs test-scope [--base <ref>]   what a worker tests before pushing: scope=related|full|none,
//                                             reason=, changed=, workspace= per uncovered workspace, then
//                                             DIR<TAB>CMD<TAB>FILES per suite to run (a workspace-test line per
//                                             uncovered one), then UNCOVERED<TAB>DIR<TAB>WHY per touched workspace
//                                             nothing runs
//   node desk-env.mjs workspace-test <dir>    run workspace package <dir>'s package.json test script there,
//                                             capped for Vitest or Jest; PASS|FAIL line
//   node desk-env.mjs baseline typecheck|lint  run §4 Typecheck or Lint here; with §4 Baseline checks on and a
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
//                                             what to add to it (NOCAP), a §4 Pre-merge steps item
//                                             keyed to a job of several steps (JOBKEY), a §2 handoff row a fresh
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
//                                             ADDED, and a §3 row's perm read back
//   node desk-env.mjs machine detect         print this computer's hardware, and what changed since the profile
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
//   node desk-env.mjs diff                    each behaviour setting whose value here differs from its default,
//                                             and the channel when early, as `<setting>  <value>  (default
//                                             <default>; from <repo config|machine config|early channel>)`
//   node desk-env.mjs machine wslconfig [set]  on WSL, the Windows .wslconfig's path (WSLCONFIG=) and its
//                                             autoMemoryReclaim (AUTO_MEMORY_RECLAIM=, unset where none);
//                                             set writes autoMemoryReclaim=dropCache under [experimental],
//                                             which applies after the next WSL restart. Exit 3 off WSL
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
//                                             its one-time command (`untrusted` in --json)
//   node desk-env.mjs logins set <claude|codex> <name> <unused|fallback|off>
//                                             set one login unused or off, or Claude's one fallback (new work
//                                             of the repos following the default starts there while the
//                                             default is full), keeping the previous file as .bak; the older
//                                             rules (in rotation, standby) are refused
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
//   node desk-env.mjs subscription [--json]   print the Claude subscription this repo's work runs on as
//                                             SUBSCRIPTION=, LOGIN=, FOLDER=, CONFIG_DIR= and SOURCE=:
//                                             DESK_SUBSCRIPTION, then its coding pin (`row`: subscriptions.md's
//                                             Repos table, or before that table exists config §3b
//                                             Subscription), then this computer's default; exit 4 naming an
//                                             email no login here is signed in to
//   node desk-env.mjs subscription list [--json]
//                                             every Claude, Codex and OpenCode Go subscription numbered from 1
//                                             in the file's order, with its kind, account, plan, model and
//                                             coding and reviews role, then each repo's coding and reviews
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
//   node desk-env.mjs subscription add opencode-go <name>
//                                             add an OpenCode Go subscription last, printing the key file it
//                                             reads, ~/.config/desk/opencode-logins/<name>.key
//   node desk-env.mjs subscription remove <n>
//                                             remove subscription n, leaving its folder or key file, which is
//                                             not read again; refused while it holds a role
//   node desk-env.mjs subscription models <n> [--json]
//                                             the models OpenCode offers Go subscription n, each benched or not
//   node desk-env.mjs subscription model <n> <model>
//                                             set the model Go subscription n codes with: a benched one only
import { readFileSync, readdirSync, existsSync, realpathSync, writeFileSync, mkdirSync, copyFileSync, renameSync, statSync, utimesSync, unlinkSync, statfsSync, openSync, readSync, closeSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
// Not from harvest.mjs: its CLI awaits desk-env at top level, so that import would never settle.
import { toolResults } from './log-tool-calls.mjs';
import { writeJsonAtomic } from './dir-lock.mjs';
import { dollars, readSources, repoName as spendRepoName, sourcesFile, spendRow } from './desk-spend.mjs';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { platform, totalmem, freemem, release } from 'node:os';
import { basename, dirname, join } from 'node:path';
import net from 'node:net';
import * as M from './machine.mjs';
import * as B from './behaviours.mjs';
import * as RC from './vmmem-reclaim.mjs';
import { remember, runOnce, outOrNull } from './build-memo.mjs';
import { parsePs, psRows as readPs, runPs } from './ps-rows.mjs';
import * as TS from './test-scope.mjs';
import { jobKeyedPremerge } from './workflow-yaml.mjs';
import { bound as boundRun, unbounded as unboundedRun } from './run-bounds.mjs';
import { capReach, reachText } from './jest-cap-reach.mjs';
import { KNOWN_UNTRACKED, treeStatus } from './untracked.mjs';
import { quantile } from './quantile.mjs';
import { ticketIssue, withCloses } from './closing-keywords.mjs';
import { answerOf as standingAnswerOf, permOf as standingPermOf, CLASSES as STANDING_CLASSES } from './standing.mjs';
import {
  PERMISSION_KEYS, CONFIG_ROWS, MACHINE_FALLBACK, ROWS, norm, DeskConfigError, isNone, mixesNone, parseCommandItem, parseServicePort, SERVICE_PORT_FORM,
  permValues, permValue, permMatch, permRefused, requiredFieldsIn, requiredFieldsByType, parseBudget, EXTRA_MODELS, parseWorkerModels, parseWorkerLocation, parseCloudEnv, LEVERS, LEVERS_AUTO, MODEL_BASELINE, legacyModelValue, ALIAS, leverRow, leverWords, parseLevers,
  EFFORTS, RESUME_STAGES, EFFORT_STARTS, parseWorkerEffort, CODEX_ROLES, CODEX_EFFORTS, CODEX_DEFAULTS, parseCodexReview, parseCodexRiskyPaths, notRepoGlobs, spawnGateOf,
  fileBudget as fileBudgetOf, gitAuthorOf, reviewAccountOf, gateReviewersOf, checkRow, DECLARED_ROWS, readsAsList, forcedRows,
  signinPermissionsOf, testSigninOf, sentryRuleOf,
} from './config-schema.mjs';

import { HOME, benchGoKeyFile, benchedModels, expandHome } from './usage-files.mjs';

export { HOME, expandHome };
// The bench's OpenCode Go key file (usage-files.mjs), or null.
export { benchGoKeyFile };
// Which files in a screenshot directory upload-images.mjs uploads, and so which mean it has images.
export const SCREENSHOT_FILE = /\.(png|jpe?g)$/i;

// ---- which repo, which config --------------------------------------------------------------
export const deskConfigRoot = () => expandHome(process.env.DESK_CONFIG_ROOT ?? join(HOME, '.config', 'desk'));

const git = (dir, ...args) => outOrNull(runOnce('git', ['-C', dir, ...args])) ?? '';

// `owner/name` from any git remote URL: https://host/owner/name(.git)(/), git@host:owner/name.git,
// ssh://git@host:443/owner/name.git, and ssh host aliases such as git@github-work:owner/name.git.
// The host is deliberately ignored: an alias hides it, and the last two path segments are the repo.
// Returns null for anything that does not end in owner/name.
export function ownerRepoFromUrl(url) {
  const u = String(url ?? '').trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const m = /(?:^[a-z][a-z0-9+.-]*:\/\/[^/]+\/|^[^@\s/]+@[^:\s/]+:|^[^:\s/]+:(?!\/))(?:.*\/)?([^/\s:]+)\/([^/\s:]+)$/i.exec(u);
  return m ? `${m[1]}/${m[2]}` : null;
}

// GitHub owner and repo names are case-insensitive, so the slug is lower-case: two clones spelled
// differently must find one config, on a case-sensitive filesystem as well as on macOS.
export const slugOf = (ownerRepo) => ownerRepo.toLowerCase().replace('/', '__');

// The repo this process works in. Slug is `owner__name` of the origin remote. A repo with no usable
// origin falls back to `local__<main checkout dir name>-<hash of its path>`, so two unrelated remote-less
// repos with the same folder name never share a config. DESK_REPO_OVERRIDE (`owner/name`) forces a
// repo for tests; it is deliberately not a name any desk script exports, so it cannot leak into a
// child process and silently switch repos.
let repoCache = null;
export function currentRepo() {
  if (repoCache) return repoCache;
  const dir = expandHome(process.env.DESK_REPO_DIR ?? process.cwd());
  const ownerRepo = process.env.DESK_REPO_OVERRIDE || ownerRepoFromUrl(git(dir, 'remote', 'get-url', 'origin'));
  let slug = null;
  if (ownerRepo) slug = slugOf(ownerRepo);
  else {
    const common = git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir');
    if (common) {
      const root = dirname(common);
      slug = `local__${basename(root).toLowerCase()}-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`;
    }
  }
  repoCache = { dir, ownerRepo, slug };
  return repoCache;
}

// An environment for a child run in another repo's checkout: every override that would pin it to
// this repo (its dir, config, Jira or git directory) removed, so the checkout decides.
export const otherRepoEnv = (env = process.env) => Object.fromEntries(Object.entries(env)
  .filter(([k]) => !/^(DESK_REPO|DESK_CONFIG(_FILE)?$|JIRA_|GIT_DIR$|GIT_WORK_TREE$|GIT_CONFIG_(COUNT$|KEY_|VALUE_))/.test(k)));

export const repoConfigDir = (slug = currentRepo().slug) => (slug ? join(deskConfigRoot(), 'repos', slug) : null);
export const credsDir = () => repoConfigDir();

// A config file's headings and tables, without its prose: what a skill reads at its start. `sections`
// names the ones wanted ('3', '3b', '5', and 'rules' for the rules for the agent reading the file);
// empty is every section. Never 3c, the rule ledger, which grows with each rule setup grants, is kept
// in harness-rules.json too, and only /desk-setup reads, from the file itself.
// An unnumbered section is printed whole, prose and all, when no section is named, and the rules
// section when `rules` is: its prose is what it says.
export function configRows(text, sections = []) {
  const want = sections.map((x) => String(x).replace(/^§/, '').toLowerCase());
  let keep = false, whole = false, fence = false;
  const out = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.trimEnd();
    if (/^##\s/.test(line)) {
      fence = false;
      const id = /^##\s+(\d+[a-z]?)[.)]?\s/i.exec(line)?.[1]?.toLowerCase() ?? null;
      whole = id == null && (!want.length || (want.includes('rules') && /^##\s+rules\b/i.test(line)));
      keep = id == null ? whole : id !== '3c' && (!want.length || want.includes(id));
      if (keep) { if (out.length) out.push(''); out.push(line); }
      continue;
    }
    if (whole) { if (line.trim() !== '---') out.push(line); continue; }
    if (/^```/.test(line.trim())) { fence = !fence; continue; }
    if (fence) continue;
    if (/^#\s/.test(line) && !want.length) { out.push(line); continue; }
    if (!keep) continue;
    if (/^###\s/.test(line)) out.push('', line);
    else if (line.trim().startsWith('|')) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function configPathOrNull() {
  if (process.env.DESK_CONFIG) return expandHome(process.env.DESK_CONFIG);
  const d = repoConfigDir();
  return d ? join(d, 'config.md') : null;
}
const configPathHint = () =>
  configPathOrNull() ?? '(no repo: run inside the repo, or set DESK_REPO_DIR or DESK_CONFIG)';

// ---- the one map from what a script means to where the config says it ------------------------
// Scripts never name a config row directly. They name a logical id, and the schema
// (config-schema.mjs) is the only place that knows which row that is, so a row renamed by
// /desk-setup is a one-line edit there. PERMISSION_KEYS and CONFIG_ROWS are derived from it.
//
// §3 rows are matched by their stable Key column. §1, §2 and §3b have no key column, so their rows
// are matched by display name. Either way the match is EXACT (case, backticks and spacing aside):
// a near-miss must read as unset, never borrow a neighbouring row's value.
export { PERMISSION_KEYS, CONFIG_ROWS };
// The row grammars live in the schema as its types; each is re-exported here under its own name.
export {
  DeskConfigError, isNone, parseCommandItem, parseServicePort, permValues, parseBudget, EXTRA_MODELS, parseWorkerModels,
  parseWorkerLocation, LEVERS, LEVERS_AUTO, MODEL_BASELINE, leverRow, parseLevers, EFFORTS, RESUME_STAGES, EFFORT_STARTS, parseWorkerEffort, CODEX_ROLES, CODEX_EFFORTS,
  CODEX_DEFAULTS, parseCodexReview, parseCodexRiskyPaths, notRepoGlobs,
};

// No config file resolves (outside a repo, or setup never ran): nothing was read, so nothing may be
// read as a value. The CLI exits 3 on it, as for any lookup it cannot resolve.
export class NoRepoConfigError extends DeskConfigError {}

// ---- config parsing ------------------------------------------------------------------------
// The config is markdown written by /desk-setup and editable by hand: sections are `## <n>.`
// headings, rows are table rows, and the value is the first backtick span in the value column.
// The value column comes from the header ("Your setting", else "Value", else "Setting", else the
// second column) because §2's Notes and §3's Recommended columns also carry backticks, and taking
// the wrong one would read the suggestion as the user's answer. The row id is the "Key" column
// where the table has one, otherwise the first column.
// `<section>/<heading>` of every table id, as tableLines normalises a `###` heading.
const TABLE_IDS = new Set(Object.values(CONFIG_ROWS).filter((r) => r.table).map((r) => `${r.section}/${norm(r.row)}`));

const { splitRow } = M;

// This repo's config, through parseConfigFile's cache, so an edit by hand or by another process
// is read on the next call. A desk-env command run from the shell pins the first parse it reads for
// the rest of the run (pinConfig), so every row one command prints comes from one version of the
// file; only a write of the config in that run drops the pin.
let pinned = false, snapshot = null;
function parseConfig() {
  if (snapshot) return snapshot;
  const parsed = withConfigFileRows(parseConfigFile(configPathOrNull()));
  if (pinned) snapshot = parsed;
  return parsed;
}
const pinConfig = () => { pinned = true; };

// DESK_CONFIG_FILE: a JSON object of config row ids to values (a string, or an array for a list row),
// read before this repo's config, for a session with no ~/.config/desk (a cloud session). Only this
// repo's config reads it, and only for value rows (get, list): a §3 permission is not taken from it.
// A row the file lacks, or holds as null, blank or TODO, reads from the config as before; unset, the
// variable changes nothing. A file that is set but unreadable, or not such an object, fails loudly.
//   -> Map(id -> [item]) or null
const configFileCache = new Map();
function configFileRows() {
  const path = process.env.DESK_CONFIG_FILE ? expandHome(process.env.DESK_CONFIG_FILE) : null;
  if (!path) return null;
  let st, obj;
  try { st = statSync(path, { bigint: true }); } catch (e) { throw new DeskConfigError(`desk: DESK_CONFIG_FILE names ${path}, which cannot be read (${e.code ?? e.message}). Fix or unset it.`); }
  const stamp = fileStamp(st);
  const hit = configFileCache.get(path);
  if (hit?.stamp === stamp) return hit.rows;
  try { obj = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { throw new DeskConfigError(`desk: DESK_CONFIG_FILE ${path} is not JSON (${e.message}). Fix or unset it.`); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new DeskConfigError(`desk: DESK_CONFIG_FILE ${path} is not a JSON object of row ids to values. Fix or unset it.`);
  const rows = new Map();
  for (const [id, v] of Object.entries(obj)) {
    const items = [].concat(v ?? []).filter((x) => x != null && typeof x !== 'object').map((x) => String(x).trim()).filter((x) => !unset(x));
    if (items.length) rows.set(id, items);
  }
  configFileCache.set(path, { stamp, rows });
  return rows;
}
// This repo's parse with the file's rows beside it as `fileRows`; the shared parse itself is not changed.
function withConfigFileRows(parsed) {
  const rows = configFileRows();
  return rows ? { ...parsed, fileRows: rows } : parsed;
}

// Every table row of a config file's text, in order: the line it is on, its section, its table's
// header (normalised) and the header's line, its cells and its label. `declared` marks a row of a
// Key, Field or Role table: the rule ledger (§3c) and the review asks (§4) hold the user's own rows,
// so they are not declared rows. `heads` holds every `##` and `###` heading: its line, level, and a key
// that matches the same heading in another copy (a `##` by its section number, an unnumbered one by
// its title, a `###` by its section and title). parseConfigFile reads values from it; addTemplateRow
// places rows by it.
function tableLines(text) {
  const out = { sections: [], rows: [], heads: [] };
  let section = null, sub = null, header = null, table = null, hsec = null;
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim();
    const g = /^##\s+(.+)$/.exec(line);
    if (g) {
      const n = /^(\d+[a-z]?)[.)]?\s/i.exec(g[1])?.[1]?.toLowerCase();
      hsec = n ?? `#${norm(g[1])}`;
      out.heads.push({ i, level: 2, key: hsec });
      if (n) { section = n; sub = null; header = null; out.sections.push(section); return; }
    }
    const s = /^###\s+(.+)$/.exec(line);
    if (s) { sub = norm(s[1]); out.heads.push({ i, level: 3, key: `${hsec}/${sub}` }); }
    if (!section || !line.startsWith('|')) { header = null; return; }
    const cells = splitRow(line);
    if (cells.every((c) => /^:?-{2,}:?$/.test(c) || c === '')) return; // separator row
    if (!header) { header = cells.map(norm); table = i; return; }
    const label = (cells[0] ?? '').replace(/`/g, '').trim();
    out.rows.push({ i, section, sub, table, header, cells, label, declared: !!label && ['key', 'field', 'role'].includes(header[0]) });
  });
  return out;
}
// What a config file's text declares, for the schema's coverage check: its declared rows, and the
// `###` headings of its tables of the person's own rows (the §3c ledger has none).
export function declaredRows(text) {
  const { rows } = tableLines(String(text));
  const tables = new Map(rows.filter((r) => !r.declared && r.sub).map((r) => [`${r.section}/${r.sub}`, { section: r.section, heading: r.sub }]));
  return { rows: rows.filter((r) => r.declared).map(({ section, label }) => ({ section, label })), tables: [...tables.values()] };
}
const settingCol = (header) => ['your setting', 'value', 'setting'].map((n) => header.indexOf(n)).find((i) => i >= 0) ?? 1;
// Every row of a config file's text with its items, for comparing two copies of a config:
// [{ section, label, items }]. A declared row's items are its value cell's as the parse reads them (a
// trailing note left out); a row of a table of the person's own rows (the §3c ledger, the §4 review
// asks) is labelled by its `###` heading and first cell, and its items are its other cells. In a table
// with a List column (the §3c ledger, which holds one rule under each list it is in: harness-rules.py)
// a row is its first cell and its list, `<label> [<list>]`, so dropping one list's row leaves the
// other's label as it was. Labels are unique per section: a repeat beyond that is `<label> #<n>`.
export const configRowValues = (text) => {
  const seen = new Map();
  return tableLines(String(text)).rows.filter((r) => r.label).map((r) => {
    const list = r.declared ? -1 : r.header.indexOf('list');
    const own = list > 0 ? `${r.label} [${(r.cells[list] ?? '').replace(/`/g, '').trim()}]` : r.label;
    const base = r.declared || !r.sub ? own : `${r.sub}: ${own}`;
    const n = (seen.get(`${r.section}\0${base}`) ?? 0) + 1;
    seen.set(`${r.section}\0${base}`, n);
    const label = n === 1 ? base : `${base} #${n}`;
    return r.declared
      ? { section: r.section, label, items: cellItems(r.cells[settingCol(r.header)] ?? '') }
      : { section: r.section, label, items: r.cells.slice(1).map((c) => c.trim()) };
  });
};

// A config file's parse, by path, kept while its inode, size and modification time are unchanged:
// desk-q reads many rows of every repo's config on each refresh. A missing file is not kept. Past
// PARSED_MAX files the oldest goes, one at a time: clearing the lot each time it filled made a scan of
// more repos than that reread and reparsed every config, every time.
const parsedFiles = new Map();
const PARSED_MAX = 1024;
const fileStamp = (st) => `${st.ino}:${st.size}:${st.mtimeNs}`;

// Any config file, not only this repo's: `ports` reads every repo's to keep dev ports apart.
// The result is shared between callers: read it, never change it.
export function parseConfigFile(path) {
  let st = null;
  if (path) try { st = statSync(path, { bigint: true }); } catch { /* missing: parsed below as absent */ }
  if (!st) { parsedFiles.delete(path); return parseConfigText(path, null); }
  const stamp = fileStamp(st);
  const hit = parsedFiles.get(path);
  if (hit?.stamp === stamp) return hit.parsed;
  const parsed = parseConfigText(path, readFileSync(path, 'utf8'));
  parsedFiles.delete(path);
  if (parsedFiles.size >= PARSED_MAX) parsedFiles.delete(parsedFiles.keys().next().value);
  parsedFiles.set(path, { stamp, parsed });
  return parsed;
}

function parseConfigText(path, text) {
  // `rows`: every declared row, in order, for `drift`.
  // `tables`: the cells of every row of a table id's `###` table (TABLE_IDS), by section and heading.
  const parsed = { path, exists: text != null, sections: {}, rows: [], tables: {} };
  if (!parsed.exists) return parsed;
  const table = tableLines(text);
  for (const section of table.sections) parsed.sections[section] ??= { byKey: {}, byName: {} };
  for (const { section, sub, header, cells, label, declared } of table.rows) {
    if (TABLE_IDS.has(`${section}/${sub}`)) { (parsed.tables[`${section}/${sub}`] ??= []).push(cells); continue; }
    const keyCol = header.indexOf('key');
    const items = cellItems(cells[settingCol(header)] ?? '');
    const s = parsed.sections[section];
    if (declared) parsed.rows.push({ section, byKey: header[0] === 'key', id: norm(label), label });
    // `value` is the first item (what every single-valued row means); `items` is every backtick span.
    const entry = { value: items[0], items };
    if (keyCol >= 0) { const k = norm(cells[keyCol] ?? ''); if (k) s.byKey[k] = entry; }
    else { const n = norm(cells[0] ?? ''); if (n) s.byName[n] = entry; }
  }
  return parsed;
}

// A value cell's items: every backtick span, except those in a trailing parenthesised note
// (`` `ABC` (not `parent`) `` is one item, ABC). With no spans, the whole cell is the one item.
export function cellItems(raw) {
  // The template's notes show list values as `` `A` `B` `` (a code span holding backticks);
  // copied into a value, the doubled backticks are display only. The note goes before they do, since
  // a note may hold longer runs they are part of. A cell has one trailing note, so a parenthesis before
  // it is value text (`` `A` (CI: `B`) (note) `` is A and B): only where none trailed the cell is one
  // looked for again after, a note inside that display form.
  const undoubled = (s) => s.replace(/``\s?/g, '').replace(/\s?``/g, '').trim();
  const whole = raw.trim();
  const noted = stripTrailingNote(whole);
  const cell = noted === whole ? stripTrailingNote(undoubled(whole)) : undoubled(noted);
  const spans = [...cell.matchAll(/`([^`]*)`/g)].map((m) => m[1].trim());
  return spans.length ? spans : [undoubled(raw)];
}

// The cell less a trailing `(…)` note, found by walking back from the closing paren to its match.
// Parens inside code spans are value text (a regex like `(-FIX)?`), so they are skipped. A
// cell that is only a note, or whose last paren never opens, is returned whole.
function stripTrailingNote(cell) {
  if (!cell.endsWith(')')) return cell;
  const inSpan = codeSpanMask(cell);
  let depth = 0;
  for (let i = cell.length - 1; i >= 0; i--) {
    if (inSpan[i]) continue;
    const c = cell[i];
    if (c === ')') depth++;
    else if (c === '(' && --depth === 0) return cell.slice(0, i).trim() ? cell.slice(0, i) : cell;
  }
  return cell;
}

// A code span as CommonMark reads one: a run of N backticks opens a span that closes at the next run of
// exactly N on its line, so ```` ```x ```` is one span; a run never closed is text. evidence.mjs reads
// a PR body's spans by it too.
export const CODE_SPAN = /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g;

// Which characters sit inside a code span.
function codeSpanMask(s) {
  const mask = new Array(s.length).fill(false);
  for (const m of s.matchAll(CODE_SPAN)) mask.fill(true, m.index, m.index + m[0].length);
  return mask;
}

const unset = (v) => v == null || v === '' || /^todo\b/i.test(v);

// `rows` is CONFIG_ROWS for every reader but `get --json`, which passes DECLARED_ROWS to read unread rows.
function rowFor(id, rows = CONFIG_ROWS) {
  const r = rows[id];
  if (!r) throw new Error(`desk-env: unknown config id "${id}" (known: ${Object.keys(rows).join(', ')})`);
  return r;
}

// `<slug>` in a value (the template's own path examples) means this repo's slug. Not in §5 Branch
// names, where it is the ticket's own short slug.
const NO_SLUG_EXPANSION = new Set(['branch-names']);
const expandSlug = (v) => (typeof v === 'string' && v.includes('<slug>') && currentRepo().slug
  ? v.replaceAll('<slug>', currentRepo().slug) : v);

// ---- the machine profile -------------------------------------------------------------------
// One per computer, beside the repo configs. §3b rows that are about the computer rather than the
// repo fall back to it when the repo leaves them TODO or absent; a set repo row wins, and with no
// profile they read as unset exactly as before. The memory ceiling is the exception: the profile's
// is a hard limit across every repo, so a repo row may set it lower, never higher (machineLimited).
export const machineProfilePath = () => expandHome(process.env.DESK_MACHINE ?? join(deskConfigRoot(), 'machine.md'));
let machineCache;
export function machineProfile() {
  if (machineCache === undefined) machineCache = M.readProfile(machineProfilePath());
  return machineCache;
}
// The profile is read again on its next use, as a long-running reader needs after writing it.
export const forgetMachineProfile = () => { machineCache = undefined; };
// A profile value by key (hardware or sizing), or null.
// A profile value, or null. A machine row of the behaviour registry unset in the profile reads as
// behaviours.mjs resolves it (on for a new behaviour on an early machine), so every reader honours the
// release channel.
export function machineValue(key) {
  const v = profileSet(key);
  if (v != null) return v;
  const row = B.behaviourOf(key);
  return row?.where === 'machine' ? earlyValue(row) : null;
}
// The profile's own value, with no release channel. Unset is null.
function profileSet(key) {
  const v = M.profileValue(machineProfile(), key);
  return unset(v) ? null : v;
}
export const machineWhy = (key) => machineProfile()?.sizing[key]?.why || null;
// Config §3b "Switch to the fallback login at %", falling back to the machine profile's
// fallback-login-pct: the share of the default's 5-hour or 7-day window at which new work of a repo
// following the default starts on the fallback login. Unset is 100, the window full; anything but a
// whole number from 1 to 100 reads as 100 and is named.
//   -> { pct, bad: <why> | null }
export const FALLBACK_AT_DEFAULT = 100;
export function fallbackAt(raw = configValue('fallback-at')) {
  const v = String(raw ?? '').trim().replace(/%$/, '');
  if (v === '') return { pct: FALLBACK_AT_DEFAULT, bad: null };
  const n = Number(v);
  if (/^\d+$/.test(v) && n >= 1 && n <= 100) return { pct: n, bad: null };
  return { pct: FALLBACK_AT_DEFAULT, bad: `config §3b "${CONFIG_ROWS['fallback-at'].row}" is "${raw}": want a whole percentage from 1 to 100, so it reads as 100` };
}
// How many runs may hold the test lock at once: DESK_TEST_LOCK_SLOTS when set, else the profile's
// test-lock-slots; anything but a whole number from 1 is 1. with-lock.sh is this rule's shell twin.
export function testLockSlots() {
  const v = String(process.env.DESK_TEST_LOCK_SLOTS || machineValue('test-lock-slots') || '').trim();
  return /^\d+$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
}
// How many runs may hold the light lock at once: §3b "Light lock slots" of the repo whose run asks,
// else the profile's light-lock-slots, else 1; anything but a whole number from 1 is 1. Above 1 only
// while available memory is at or over the spawn gate's start (a gate at 0 is off).
export function lightLockSlots({ avail = availableGiB } = {}) {
  // The row's machine fallback is the profile's light-lock-slots (config-schema.mjs).
  let v = null;
  try { v = configValue('light-lock-slots'); } catch { v = machineValue('light-lock-slots'); /* outside a repo */ }
  v = String(v ?? '').trim();
  const n = /^\d+$/.test(v) && Number(v) >= 1 ? Number(v) : 1;
  if (n === 1) return 1;
  let start = 0;
  try { start = spawnGate().start; } catch { start = spawnGate(null).start; }
  return start > 0 && !(avail() >= start) ? 1 : n;
}

// ---- cost sources --------------------------------------------------------------------------
// One per computer, beside the machine profile: which GitHub repo, Vercel team and AWS profile bill
// each name, across every repo. Read it with costs.mjs's readCosts(costsPath()); a missing file
// reads as no cost sources. costs.mjs is imported only by the `costs` command, so the scripts that
// copy this file on its own need nothing new.
export const costsPath = () => expandHome(process.env.DESK_COSTS ?? join(deskConfigRoot(), 'costs.md'));
// The Claude and Codex logins desk may use, one file per computer beside costs.md: read and change
// it with logins.mjs, which only the `logins` and `subscription` commands import. A missing file is the
// default logins.
export const subscriptionsPath = () => expandHome(process.env.DESK_SUBSCRIPTIONS ?? join(deskConfigRoot(), 'subscriptions.md'));
// Every configured repo: its config file and §0 GitHub repo (the slug's, where the row is unset).
export function configuredRepos(root = deskConfigRoot()) {
  let slugs = [];
  try { slugs = readdirSync(join(root, 'repos')).sort(); } catch { return []; }
  return slugs.map((slug) => ({ slug, config: join(root, 'repos', slug, 'config.md') }))
    .filter((r) => existsSync(r.config))
    .map((r) => ({ ...r, ghRepo: repoConfigValue(r.slug, 'gh-repo', root) ?? r.slug.replace('__', '/') }));
}

// Where a ticket's Jira Repository field (ticket-facts.mjs `repository`) sends it, matched against each
// configured repo's GitHub repo by its name, or whole where the field is `owner/name`, case aside, and
// failing that against each repo's §0 Other names: null when the field is empty or names this repo;
// {repository, slug, ghRepo, root, otherName} for one other configured repo (root its §2 Primary repo
// root, or null; otherName true where one of its Other names matched); {repository, unknown: true,
// slugs} where no configured repo has that name, or several do. A GitHub repo's own name wins over
// another repo's Other names.
export function repoPlacement(repository, root = deskConfigRoot()) {
  const want = String(repository ?? '').trim().toLowerCase();
  if (!want) return null;
  const names = (g) => {
    const s = String(g ?? '').trim().toLowerCase();
    return !!s && (want.includes('/') ? s === want : s.split('/').pop() === want);
  };
  const self = currentRepo();
  let own = null;
  try { own = configValue('gh-repo'); } catch { /* no config here: the remote decides */ }
  const repos = configuredRepos(root);
  if (names(self.ownerRepo) || names(own) || repos.some((r) => r.slug === self.slug && names(r.ghRepo))) return null;
  // A hit naming this repo is no configured one, so it may carry no ghRepo or config.
  /** @type {{ slug: string, ghRepo?: string, config?: string }[]} */
  let hits = repos.filter((r) => r.slug !== self.slug && names(r.ghRepo));
  let otherName = false;
  if (!hits.length) {
    const selfHit = [...labelsRow('other-names'), ...(self.slug ? labelsRow('other-names', self.slug, root) : [])].some(names);
    hits = repos.filter((r) => r.slug !== self.slug && labelsRow('other-names', r.slug, root).some(names));
    if (selfHit && !hits.length) return null;
    if (selfHit) hits = [{ slug: self.slug ?? own ?? 'this repo' }, ...hits];
    otherName = true;
  }
  if (hits.length !== 1) return { repository, unknown: true, slugs: hits.map((r) => r.slug) };
  return { repository, slug: hits[0].slug, ghRepo: hits[0].ghRepo, root: repoDirs(hits[0].slug, root).root, otherName };
}

// Where a triage record puts a ticket's code when that is wholly another repo, or null to build it
// here: repoPlacement's answer for that repo, with `why`. Every files_in_scope entry prefixed
// `<repo>: ` with the same name that is not this repo's sends it there, and so does a scope call
// whose choice says to run it in exactly one other configured repo and names this one only as where
// it is taken from. Entries in this repo and another build here. Prefixes naming no configured repo
// give {unknown: true, names, why}.
// A files_in_scope entry's place: { name, p } where its `<repo>: ` prefix names a repo other than this
// one (p: repoPlacement's answer), else { path } in this repo, with a prefix naming this repo taken off.
// A prefix that is a path's, with a slash or a file extension, and no configured repo's is kept.
export function scopeEntry(f, root = deskConfigRoot()) {
  const m = String(f).match(/^\s*([A-Za-z0-9][\w.-]*(?:\/[\w.-]+)?):\s+(?=\S)/);
  const p = m ? repoPlacement(m[1], root) : null;
  if (p && !(p.unknown && /\/|\.\w{1,5}$/.test(m[1]))) return { name: m[1], p };
  return { path: m && !p ? String(f).slice(m[0].length) : String(f) };
}

export function triagePlacement(rec, root = deskConfigRoot()) {
  if (!rec || typeof rec !== 'object') return null;
  // Each entry's repo: null for this one (scopeEntry).
  const repoOf = (f) => { const e = scopeEntry(f, root); return e.p ? e : null; };
  const files = (Array.isArray(rec.files_in_scope) ? rec.files_in_scope : []).map(String).filter((f) => f.trim());
  const away = files.map(repoOf).filter(Boolean);
  if (away.length && away.length < files.length) return null;
  if (away.length) {
    const names = [...new Set(away.map((a) => a.name))];
    const unknown = [...new Map(away.filter((a) => a.p.unknown).map((a) => [a.name, a.p.slugs])).entries()];
    const slugs = new Set(away.filter((a) => !a.p.unknown).map((a) => a.p.slug));
    if (!unknown.length && slugs.size === 1) return { ...away[0].p, why: `its files in scope are all in ${away[0].p.ghRepo}` };
    const isWhat = ([n, s]) => `${n} is ${s.length ? `the name of ${s.length} repos configured on this computer (${s.join(', ')})` : 'no repo configured on this computer'}`;
    return { unknown: true, names, why: unknown.length
      ? `its files in scope are all in ${names.join(', ')}, and ${unknown.map(isWhat).join('; ')}`
      : `its files in scope are all in other repos, split across ${names.join(', ')}` };
  }
  const calls = (Array.isArray(rec.decided) ? rec.decided : []).filter((d) => d?.category === 'scope' && typeof d.chose === 'string' && /\b(run|runs|running|batch)\b/i.test(d.chose));
  if (!calls.length) return null;
  const self = currentRepo();
  let own = null;
  try { own = configValue('gh-repo'); } catch { /* no config here: the remote decides */ }
  const repos = configuredRepos(root);
  const namesOf = (slug, gh) => [slug?.split('__').slice(1).join('__'), gh, String(gh ?? '').split('/').pop()].filter(Boolean);
  const selfNames = [...namesOf(self.slug, self.ownerRepo), ...(own ? namesOf(null, own) : [])];
  const named = (text, names) => names.some((n) => new RegExp(`(?<![\\w.-])${escapeRe(n)}(?![\\w-])`, 'i').test(text));
  for (const d of calls) {
    const fromSelf = new RegExp(`\\bfrom\\s+(?:this\\s+|the\\s+)?(?:${selfNames.map(escapeRe).join('|')})(?![\\w-])`, 'gi');
    if (selfNames.length && named(d.chose.replace(fromSelf, ''), selfNames)) continue;
    const hits = repos.filter((r) => r.slug !== self.slug && !selfNames.some((n) => n.toLowerCase() === r.ghRepo.toLowerCase()) && named(d.chose, namesOf(r.slug, r.ghRepo)));
    if (hits.length !== 1) continue;
    const p = repoPlacement(hits[0].ghRepo, root);
    if (p && !p.unknown) return { ...p, why: `triage decided to run it in ${p.ghRepo} ("${d.chose.trim()}")` };
  }
  return null;
}

// Admits `key` into the other configured repo `p` (repoPlacement's answer) by intake.mjs admit, run in
// that repo's checkout with nothing of this repo's in its environment: {ok, line} or {ok: false, why, cmd},
// with `busy` true when that repo's intake was running, so nothing there refused it.
export function admitInRepo(p, key, { by }) {
  const intake = join(runBin(), 'intake.mjs');
  // This repo's copy is dropped once the admit is made, so it does not refuse it (batches.mjs belongsElsewhere).
  const from = currentRepo().slug ?? '';
  const cmd = `cd ${p.root ?? `<${p.ghRepo}'s checkout>`} && DESK_ADMIT_FROM=${from} node ${join(binDir(), 'intake.mjs')} admit ${key} --by ${by}`;
  if (!p.root || !existsSync(p.root)) return { ok: false, why: `${p.ghRepo}'s checkout (its config §2 Primary repo root) is ${p.root ? `not at ${p.root}` : 'unset'}`, cmd };
  const env = otherRepoEnv();
  for (const k of [...PER_REPO_ENV, 'DESK_AUTOPILOT_STATE', 'AUTOPILOT_WRITE_QUEUE']) delete env[k];
  Object.assign(env, { DESK_REPO_DIR: p.root, DESK_REPO_ROOT: p.root, DESK_ADMIT_FROM: from });
  const x = spawnSync(process.execPath, [intake, 'admit', key, '--by', by, '--json', '--assign', 'no'], { cwd: p.root, env, encoding: 'utf8', maxBuffer: 64 << 20 });
  let out = null;
  try { out = JSON.parse(String(x.stdout ?? '').trim().split('\n').pop()); } catch { /* no report: the exit and stderr say why */ }
  const mine = (out?.lines ?? []).filter((l) => l.includes(key));
  if (x.status === 0 && out?.admitted?.includes(key)) return { ok: true, line: mine.find((l) => /^admitted /.test(l)) ?? `admitted ${key}` };
  // An epic is admitted there as its own feature batch, listed under `epics`, not `admitted`.
  if (x.status === 0 && out?.epics?.includes(key)) return { ok: true, line: `started epic ${key}'s feature batch` };
  // Already in one of that repo's batches (its own intake, or a person, admitted it there first).
  const there = mine.find((l) => l.startsWith(`${key} is already in batch `));
  if (x.status === 0 && there) return { ok: true, line: there };
  const why = out?.error ?? mine.at(-1) ?? (x.error?.message || String(x.stderr ?? '').trim().split('\n').pop() || `intake.mjs exited ${x.status}`);
  // That repo's intake was busy (its lock held past the wait): nothing was refused, so it is tried again.
  if (out?.ran === false && !out.error) return { ok: false, busy: true, why: (out.lines ?? []).at(-1) ?? `${p.ghRepo}'s intake is busy`, cmd };
  return { ok: false, why, cmd };
}

// The per-computer files' write: the previous copy kept beside it as <path>.bak, or with `dated` (a
// migration's write) as <path>.bak-<time>, which no later write overwrites.
function writeWithBackup(path, text, { dated = false } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const had = existsSync(path);
  const bak = dated ? `${path}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}` : `${path}.bak`;
  if (had) copyFileSync(path, bak);
  writeFileSync(path, text);
  return `wrote ${path}${had ? ` (previous copy: ${bak})` : ''}`;
}

// Exact lookup by logical id. Unset (missing row, blank, TODO) is null. The first item only: use
// configValues for rows that hold a list (Required checks, Env files, several commands).
export function configValue(id) {
  const parsed = parseConfig();
  return id === 'suite-weight' ? suiteWeightFrom(parsed).value : configValueIn(parsed, id);
}

// §1 Jira account id, or null where it is unset, `none` or a TODO.
export function personOf(raw = configValue('jira-account-id')) {
  const v = String(raw ?? '').trim().replace(/^`|`$/g, '');
  return v && !isNone(v) && !/^todo\b/i.test(v) ? v : null;
}

// The main checkout a config's repo settings live in: its §2 Primary repo root, else (with `cwd`,
// for the cwd's own repo) the cwd's checkout, else null.
const configRepoRoot = (parsed, { cwd = true } = {}) => {
  const row = configValueIn(parsed, 'repo-root');
  if (row) return expandHome(row);
  return cwd ? git(currentRepo().dir, 'rev-parse', '--show-toplevel') || null : null;
};

// The main checkout config file `config` names in §2 Primary repo root, or null.
export const configFileRoot = (config) => configRepoRoot(parseConfigFile(config), { cwd: false });

// §4 Suite weight describes the repo's suites, so the repo's committed settings carry it, as
// env.DESK_SUITE_WEIGHT in <root>/.claude/settings.json. -> { value, file } or null when unset.
export function committedSuiteWeight(root) {
  if (!root) return null;
  const file = join(root, '.claude', 'settings.json');
  let v;
  try { v = JSON.parse(readFileSync(file, 'utf8'))?.env?.DESK_SUITE_WEIGHT; }
  catch { return null; } // missing or unreadable: no committed value
  return typeof v === 'string' && v.trim() ? { value: v.trim().toLowerCase(), file } : null;
}

// The committed value wins over the config's row; with neither, `heavy`.
// -> { value, committed: {value, file} | null, row: the config's value | null }
export function suiteWeightIn(parsed, root) {
  const committed = committedSuiteWeight(root);
  const row = repoValueIn(parsed, 'suite-weight')?.trim().toLowerCase() ?? null;
  return { value: committed?.value ?? row ?? 'heavy', committed, row };
}
// suiteWeightIn's value with where it came from, as configValueFrom gives it.
function suiteWeightFrom(parsed) {
  const { value, committed, row } = suiteWeightIn(parsed, configRepoRoot(parsed));
  return { value, source: committed || row != null ? 'repo' : 'default', fromRow: !committed && row != null };
}

function configValueIn(parsed, id) {
  return configValueFrom(parsed, id).value;
}
// configValueIn's value with where it came from: -> { value, source, fromRow }. source is 'repo',
// 'machine' (the profile's fallback, or its cap on memory-ceiling), 'early' (a new behaviour on an
// early machine, behaviours.mjs) or 'unset'; fromRow is whether value
// is the repo row's own first item, so a reader that checks the row's items checks the value.
function configValueFrom(parsed, id, rows = CONFIG_ROWS) {
  const own = repoValueIn(parsed, id, rows);
  if (own != null) {
    const capped = id === 'memory-ceiling' ? machineLimited(own) : null;
    return capped?.limited ? { value: capped.value, source: 'machine', fromRow: false } : { value: own, source: 'repo', fromRow: true };
  }
  const row = B.behaviourOf(id);
  // A repo row of the behaviour registry unset here reads the machine profile's row of the same name.
  const value = MACHINE_FALLBACK[id] ? machineValue(MACHINE_FALLBACK[id]) : row?.where === 'repo' ? profileSet(id) : null;
  const early = value == null && row?.where === 'repo' ? earlyValue(row) : null;
  if (early != null) return { value: early, source: 'early', fromRow: false };
  return { value, source: value != null ? 'machine' : 'unset', fromRow: false };
}

// ---- the release channel and behaviour settings (behaviours.mjs) ----------------------------
// This machine's release channel, from its profile: -> { channel, bad } (behaviours.mjs channelOf).
export const releaseChannel = () => B.channelOf(profileSet(B.CHANNEL_KEY));
// What a registry row unset where it lives reads as from the release channel, or null where it reads
// as its default (the unset row's own reading).
function earlyValue(row) {
  const r = B.resolveBehaviour(row, { channel: releaseChannel().channel });
  return r.source === 'early channel' ? r.value : null;
}
// A registry row's value as set, and where: -> { set, from }. A machine row is set in the machine
// profile; a repo row in the repo config, else in the machine profile's row of the same name. A repo
// row reads the profile alone with no repo config.
const behaviourSet = (row) => {
  const own = row.where === 'repo' ? repoValueIn(parseConfig(), row.name) : null;
  return own != null ? { set: own, from: 'repo' } : { set: profileSet(row.name), from: 'machine' };
};
const registryRow = (name) => {
  const row = B.behaviourOf(name);
  if (!row) throw new Error(`desk-env: "${name}" is not a behaviour setting (known: ${B.BEHAVIOURS.map((r) => r.name).join(', ')})`);
  return row;
};
// A behaviour's value on this machine and repo, and where it came from: -> { name, value, default,
// source }, source as behaviours.mjs resolveBehaviour names it.
export function behaviourValue(name) {
  const row = registryRow(name);
  return { name, default: row.default, ...B.resolveBehaviour(row, { ...behaviourSet(row), channel: releaseChannel().channel }) };
}
// A behaviour's value from this machine alone, whatever repo the cwd is: its machine profile row, else
// the release channel, else its default. A repo whose config sets a repo row reads that value instead.
export function machineBehaviour(name) {
  const row = registryRow(name);
  return { name, default: row.default, ...B.resolveBehaviour(row, { set: profileSet(name), from: 'machine', channel: releaseChannel().channel }) };
}
// `desk-env diff`'s rows: the channel, then every registry behaviour, each { name, value, default, source }.
export function behaviourValues() {
  const raw = profileSet(B.CHANNEL_KEY);
  const { channel } = releaseChannel();
  return [{ name: B.CHANNEL_KEY, value: channel, default: B.DEFAULT_CHANNEL, source: raw == null ? 'default' : 'machine config' },
    ...B.BEHAVIOURS.map((r) => behaviourValue(r.name))];
}
// The repo's own row, with no machine fallback. Unset is null.
function repoValueIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const file = parsed.fileRows?.get(id);
  if (file) return table ? file.join('\n') : NO_SLUG_EXPANSION.has(id) ? file[0] : expandSlug(file[0]);
  if (table) return tableItemsIn(parsed, id)?.join('\n') ?? null;
  const e = parsed.sections[section]?.byName[norm(row)];
  if (unset(e?.value)) return null;
  return NO_SLUG_EXPANSION.has(id) ? e.value : expandSlug(e.value);
}

// The rows the config file holds that still need an answer: declared by the schema, and with no value
// of their own (blank or `TODO`), none from the machine profile and no schema default. A row that
// falls back to the machine profile is answered only by a profile that sets it, whatever its default.
//   -> [{ id, section, label }]
export function unsetRows(parsed = parseConfig()) {
  return ROWS.filter((e) => {
    if (e.kind === 'table') return false;
    const s = parsed.sections[e.section];
    const entry = e.kind === 'perm' ? s?.byKey[norm(e.label)] : s?.byName[norm(e.label)];
    if (!entry || !unset(entry.value)) return false;
    return e.machine ? machineValue(e.machine) == null : !('default' in e);
  }).map(({ id, section, label }) => ({ id, section, label }));
}

// A repo memory ceiling above the machine profile's reads as the machine's.
//   -> { value, repo: GB | null, machine: GB | null, limited }
const gbOf = (v) => { const n = Number(/\d+(\.\d+)?/.exec(String(v ?? ''))?.[0]); return n > 0 ? n : null; };
function machineLimited(own) {
  const repo = gbOf(own);
  const machine = gbOf(machineValue('memory-ceiling-gb'));
  const limited = repo != null && machine != null && repo > machine;
  return { value: limited ? String(machine) : own, repo, machine, limited };
}

// This repo's memory ceiling, and the report line naming whose figure it is. DESK_MEM_CEILING_GB
// overrides; then this repo's row, at most the machine profile's; then the profile's; then 16.
//   -> { gb, line }
export function memoryCeiling() {
  const env = gbOf(process.env.DESK_MEM_CEILING_GB);
  const { repo, machine, limited } = machineLimited(repoValueIn(parseConfig(), 'memory-ceiling'));
  const row = `config §3b "${CONFIG_ROWS['memory-ceiling'].row}"`;
  if (env != null) return { gb: env, line: `memory ceiling ${env}G (DESK_MEM_CEILING_GB)` };
  if (limited) return { gb: machine, line: `memory ceiling ${machine}G, the machine profile's limit (this repo's ${row} says ${repo}G, and a repo may not raise the machine's)` };
  if (repo != null) return { gb: repo, line: `memory ceiling ${repo}G (${row}${machine != null ? `, within the machine's ${machine}G` : ''})` };
  if (machine != null) return { gb: machine, line: `memory ceiling ${machine}G, the machine profile's limit` };
  return { gb: 16, line: `memory ceiling 16G (the default: no ${row} and no machine profile)` };
}

// Every item of a row, one per backtick span, in order. Items are never split on commas: a check
// can be called `Lint, Type Check & Build`. Unset is null; `none` is ['none'] (callers test isNone).
export function configValues(id) {
  return configValuesIn(parseConfig(), id);
}

// A list row's items, lowercased: [] when the row is unset or `none`, and with no config. Read from
// this repo's config, or from repo `slug`'s (under `root`) where one is given.
function labelsRow(id, slug = null, root = deskConfigRoot()) {
  try { return [].concat((slug == null ? configValues(id) : repoConfigValues(slug, id, root)) ?? []).filter((v) => v && !isNone(v)).map((v) => String(v).trim().toLowerCase()); }
  catch { return []; }
}
// §4 Person-step labels: the labels marking a ticket as a step only the person takes, which holds the
// merge of a ticket it blocks (batch-state.mjs labelPark, personStep).
export function personStepLabels(slug = null) { return labelsRow('person-step-labels', slug); }
// §4 Person-input labels: a step only the person takes that produces something the build reads (a
// fixture, a recorded response, a key), which holds the build of a ticket it blocks.
export function personInputLabels(slug = null) { return labelsRow('person-input-labels', slug); }
// §4 Refactor labels: the labels marking a ticket as a refactor, which plan-batch sends from a batch on
// a base to the standing batch under §3b "Feature main first". Unset is `refactor`; `none` is none.
export function refactorLabels() {
  let raw = null;
  try { raw = configValues('refactor-labels'); } catch { /* an unreadable config: the default */ }
  return raw == null ? ['refactor'] : labelsRow('refactor-labels');
}
// §4 Ticketless PR label: the label the repo's PR-title gate takes in place of a ticket key (a waiver,
// e.g. `no-jira`), as written. null when the row is unset or `none`.
// This repo's, or repo `slug`'s.
export function ticketlessLabel(slug = null) {
  try {
    const v = slug == null ? configValue('ticketless-label') : repoConfigValue(slug, 'ticketless-label');
    return v && !isNone(v) ? String(v).trim() : null;
  } catch { return null; }
}
// What a PR desk opens for `key` carries at creation where its title holds no ticket key (ticketKind
// reads `key` as anything but a tracker key: a red-base repair, a slug, a work id): §4 Ticketless PR
// label, under §3 pr-edit. -> null (a ticketed key, or no label set) | { label } | { label: null, why }.
export function ticketlessLabelFor(key) {
  return ticketKind(key).kind === 'tracker' ? null : ticketlessWaiver();
}
// §4 Ticketless PR label under §3 pr-edit, for a PR known to carry no key: this repo's, or repo `slug`'s.
// -> null (row unset or none) | { label } | { label: null, why }.
export function ticketlessWaiver(slug = null) {
  const label = ticketlessLabel(slug);
  if (!label) return null;
  let perm = 'no';
  try { perm = slug == null ? permission('pr-edit') : repoPermission(slug, 'pr-edit'); } catch { /* unreadable is no */ }
  return perm === 'yes' ? { label } : { label: null, why: `config §3 ${permissionKey('pr-edit')} is "${perm}", so it opened without §4 Ticketless PR label ${label}` };
}
// `gh pr create` (`create`, its arguments) with `waiver`'s label added (ticketlessWaiver). `run(args)`
// runs gh -> { ok, out }; `opened()` reads the open PR from the same head -> { ok, out }. A create that
// fails is read for a PR it opened before its label step failed; one refused over the label itself is
// tried once without it, so a misnamed row never keeps a PR from opening. Any other failure stands.
// -> { made: run's answer for the create that stands, note: a line to report, or null }.
export function createLabelled(run, create, waiver, opened) {
  if (!waiver?.label) return { made: run(create), note: waiver?.why ?? null };
  const made = run([...create, '--label', waiver.label]);
  if (made.ok) return { made, note: null };
  const last = String(made.out ?? '').trim().split('\n').pop();
  const was = opened();
  if (was.ok && /\/pull\/\d+/.test(was.out)) return { made: { ...was, ok: true }, note: `gh pr create with §4 Ticketless PR label ${waiver.label} failed (${last}), but the PR is open: check it carries the label` };
  if (!/label/i.test(made.out ?? '')) return { made, note: null };
  const plain = run(create);
  return { made: plain, note: plain.ok ? `gh pr create refused §4 Ticketless PR label ${waiver.label} (${last}), so it opened without it: check the row names a label the repo has` : null };
}
// A ticketless PR's title in the repo's conventional form: where §5 PR title is conventional commits
// (`type(scope): …`), a subject that is not one takes `<type>: ` before it. This repo's §5, or repo `slug`'s.
const CONVENTIONAL = /^[a-z]+(\([a-z0-9./_-]+\))?!?: \S/;
export function ticketlessTitle(subject, { type = 'fix', slug = null } = {}) {
  let row = null;
  try { row = slug == null ? configValue('pr-title') : repoConfigValue(slug, 'pr-title'); } catch { /* unset */ }
  const s = String(subject ?? '').trim();
  return /type\(|conventional/i.test(row ?? '') && !CONVENTIONAL.test(s) ? `${type}: ${s}` : s;
}
// §4 Priority proposal labels: patterns for a label proposing a new priority, which a person promotes or
// rejects (priority-proposal.mjs), as written: a pattern is not lowercased, so its groups stay as given.
export function proposalLabelPatterns(slug = null) {
  try { return [].concat((slug == null ? configValues('proposal-labels') : repoConfigValues(slug, 'proposal-labels')) ?? []).filter((v) => v && !isNone(v)).map((v) => String(v).trim()); }
  catch { return []; }
}

// §4 Required fields for an issue type, or for every type with none named: {need: [field id, in rule order],
// malformed: [item that is not `<Type>[, <Type>…]: <field>[, <field>…]`]}. No config reads as no rules. The
// one reader of this row's grammar.
export function requiredFields(type) {
  return requiredFieldsIn(requiredFieldRules(), type);
}
function requiredFieldRules() {
  try { return [].concat(configValues('jira-required-fields') ?? []).filter((r) => r && !isNone(r)); } catch { return []; /* no config: no rules */ }
}

// A table id's rows as `<first cell>: <second cell>`, or the first cell alone when the second is
// blank, a dash or a placeholder. A first cell that is TODO or the "Not mined" placeholder setup
// writes is no row; with no rows left the table is unset (null).
const tableCell = (c) => { const v = (c ?? '').trim(); const m = /^`([^`]*)`$/.exec(v); return (m ? m[1] : v).trim(); };
const placeholder = (v) => unset(v) || /^not mined\b/i.test(v) || /^[-—–]$/.test(v);
function tableItemsIn(parsed, id) {
  const { section, row } = rowFor(id);
  const items = (parsed.tables?.[`${section}/${norm(row)}`] ?? [])
    .map((cells) => [tableCell(cells[0]), tableCell(cells[1])])
    .filter(([a]) => !placeholder(a))
    .map(([a, d]) => (placeholder(d) ? a : `${a}: ${d}`));
  return items.length ? items : null;
}

// A row's set items as the file has them, before configValuesIn refuses any: -> [item] or null.
function rowSpansIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const file = parsed.fileRows?.get(id);
  if (file) return table || NO_SLUG_EXPANSION.has(id) ? file : file.map(expandSlug);
  if (table) return tableItemsIn(parsed, id);
  const e = parsed.sections[section]?.byName[norm(row)];
  return !e || unset(e.value) ? null : e.items.filter((x) => !unset(x)).map(expandSlug);
}
function configValuesIn(parsed, id, rows = CONFIG_ROWS) {
  const { section, row, table } = rowFor(id, rows);
  const items = rowSpansIn(parsed, id, rows);
  if (table || !items) return items;
  // `none` beside other items is a note written in backticks: every span is an item, so the note
  // would be read as a command or check. Refuse rather than guess which one was meant.
  if (mixesNone(items)) {
    throw new DeskConfigError(
      `desk: config §${section} "${row}" mixes \`none\` with other items (${items.join(' | ')}) in ${parsed.path || configPathHint()}. ` +
        '`none` must stand alone: move the note out of backticks, e.g. `none` (the note in plain text). Refusing to guess.',
    );
  }
  return items;
}
// The preview-build slot (leases.mjs preview-build, one pool per §4 Vercel team, sized by the machine's
// preview-build-slots row, default 1): a push that starts a preview build takes it first, so builds on
// a shared builder never run at once and kill each other. It has no owner, since the build runs on
// Vercel after the pusher exits, and lapses after PREVIEW_TTL_S unless released. It is labelled by
// previewLabel, and taking it again under the same label renews that unit (leases.mjs sameHolder), so
// all of one PR's builds hold one unit. Null where §4 Vercel names no team (unset, TODO or none).
export const PREVIEW_TTL_S = 1200;
// How long `desk-env preview-slot` waits by default for the build in flight.
export const PREVIEW_WAIT_S = 600;
// A preview-build unit's label: `<owner/repo>#<PR>` once the PR exists, `<owner/repo>@<branch>` before.
export const previewLabel = (repo, { pr = null, branch = '' } = {}) => (pr != null && pr !== '' ? `${repo}#${pr}` : `${repo}@${branch}`);
export function previewTeam() {
  let v;
  try { v = configValues('vercel'); } catch { return null; }
  const team = [].concat(v ?? [])[0];
  return !team || isNone(v) || /^TODO\b/.test(String(team)) ? null : String(team).trim();
}
export function previewSlotArgs(label, wait) {
  const team = previewTeam();
  return team && ['acquire', 'preview-build', team, '--ttl', String(PREVIEW_TTL_S), '--wait', String(wait), '--no-owner', '--label', label];
}

// §4 Command prefix, '' with the row unset or `none`.
export function commandPrefix() {
  const pre = configValue('command-prefix');
  return pre && !isNone(pre) ? pre.trim() : '';
}

// key=value pairs, as the §4 Clean review verdict row writes them.
export function pairs(text) {
  return Object.fromEntries([...String(text ?? '').matchAll(/([a-z0-9_]+)=(\S+)/gi)].map((m) => [m[1], m[2]]));
}

// Whether a §4 Local review command item posts a desk-review verdict marker: /desk-review does, and a
// review skill the repo ships does where its SKILL.md names the marker.
export function postsVerdict(item, root) {
  const name = /^\/([\w-]+)(?=\s|$)/.exec(String(item ?? '').trim())?.[1];
  if (!name) return false;
  if (name === 'desk-review') return true;
  return ['.agents', '.claude'].some((d) => {
    try { return readFileSync(join(root, d, 'skills', name, 'SKILL.md'), 'utf8').includes('desk-review:verdict'); } catch { return false; }
  });
}

// The review to run and post, under §4 Local review command (`rows`, its items) and §4 Clean review
// verdict (`clean`): { run, clash }. A verdict row in counts form reads only a desk-review verdict
// marker, so with no item that posts one `run` is /desk-review and `clash` says the rows contradict
// each other. `run` is `none` with no review, and null with the row unset.
export function reviewPlan(rows, clean, root) {
  const items = [].concat(rows ?? []);
  if (!items.length) return { run: null, clash: null };
  if (isNone(items) || !Object.keys(pairs(clean)).length) return { run: items[0], clash: null };
  const posting = items.find((x) => postsVerdict(x, root));
  if (posting) return { run: posting, clash: null };
  return {
    run: '/desk-review',
    clash: `config §4 Local review command (${items.map((x) => `\`${x}\``).join(' ')}) and §4 Clean review verdict (\`${clean}\`) contradict each other: that verdict reads only a desk-review verdict marker, and that command posts none, so workers run /desk-review in its place. Run /desk-setup to set §4 Local review command to /desk-review`,
  };
}

// The lock a §4 command row's items take under with-lock.sh; every other row runs `nolock`.
export const LOCK_OF = { 'test-cmd': 'test', 'related-test-cmd': 'test', 'integration-cmd': 'test', 'typecheck-cmd': 'tsc', 'lint-cmd': 'tsc', 'e2e-cmd': 'browser', 'storybook-cmd': 'browser' };
// Rows a worker runs only under their lock, never bare. A type-aware lint is as heavy as a typecheck.
export const LOCK_ONLY = new Set(['storybook-cmd', 'lint-cmd']);
export const lockFor = (id) => LOCK_OF[id] ?? 'nolock';
// The linters a worker runs as a node_modules binary, only under `with-lock.sh tsc`: worker-settings.mjs
// allows them there, and slot-lease.mjs gives each run a `lint` slot.
export const LINT_BINS = Object.freeze(['eslint', 'biome', 'oxlint', 'stylelint']);

// The §4 command rows a worker may run (migrate and seed only against a per-ticket database). Its
// settings allow each item as the exact configured command, so an item must be one plain command.
export const WORKER_COMMAND_IDS = ['install-cmd', 'dev-cmd', 'typecheck-cmd', 'lint-cmd', 'test-cmd', 'related-test-cmd', 'integration-cmd', 'e2e-cmd', 'storybook-cmd', 'build-cmd', 'codegen-cmd', 'agents-sync',
  'merged-tree-check-cmd', 'pr-description-checks', 'db-migrate-cmd', 'seed-cmd'];
// Never allowed even as the exact configured command: a prefix rule for `rm -rf build` also matches
// `rm -rf build /`, and a shell, fetcher or privilege tool is an allow-everything. git, gh and docker
// have their own rules.
export const NO_EXACT = new Set(['rm', 'sudo', 'doas', 'curl', 'wget', 'eval', 'exec', 'xargs', 'env', 'git', 'gh', 'docker',
  'cd', 'source', '.', 'sh', 'bash', 'zsh', 'dash', 'fish', 'nohup', 'time', 'timeout', 'npx', 'pnpx', 'bunx', 'uvx']);
// The one shell form a toolchain item may take: `bash|sh <repo-relative .sh path>`, no flags. It runs a
// file in the worktree, the same exposure as `pnpm test`; a flag or command string (`bash -c`) never matches.
export const SHELL_SCRIPT = /^(bash|sh) (?![-/])(?!(.*\/)?\.\.(\/|$))[A-Za-z0-9._/-]+\.sh$/;
// Why a command item's command (parseCommandItem's cmd) can never be allow-listed, or null when it can.
export function commandItemProblem(cmd) {
  if (/&&|\|\||[;|<>`]|\$\(/.test(cmd) || /^\s*\w+=/.test(cmd)) return 'is a compound or env-prefixed shell command — not allow-listed; write it as `<dir>: <command>`, or put it in a script run as `bash <path>.sh`';
  const bin = cmd.split(/\s+/)[0];
  if (NO_EXACT.has(bin) && !SHELL_SCRIPT.test(cmd)) return `starts with ${bin}, which is never allow-listed`;
  return null;
}

// env -> config -> fallback. Identity-shaped values have no fallback and fail loudly.
/** @param {{ env?: string, id?: string, fallback?: any, identity?: boolean }} opts */
export function resolve({ env, id, fallback, identity = false }) {
  const fromEnv = env ? process.env[env] : undefined;
  if (!unset(fromEnv)) return expandHome(fromEnv);
  const fromCfg = id ? configValue(id) : null;
  if (fromCfg != null) return expandHome(fromCfg);
  if (!identity && fallback !== undefined) return typeof fallback === 'function' ? fallback() : fallback;
  const where = parseConfig().exists ? configPathHint() : `${configPathHint()} (missing)`;
  const r = id ? CONFIG_ROWS[id] : null;
  throw new DeskConfigError(
    `desk: ${r ? `"${r.row}"` : env} is not set. Set ${env ? `$${env} or ` : ''}` +
      `${r ? `config §${r.section} "${r.row}"` : 'it'} in ${where} — run /desk-setup. Refusing to guess.`,
  );
}

// §3 is an allowlist, matched by exact key: a missing row, a blank, a TODO or anything unrecognised
// is a `no`. An id this file does not know is a bug in the caller, so it throws. With no config at
// all it throws NoRepoConfigError: an unread grant is not a refusal.
export function permission(id) {
  const parsed = parseConfig();
  if (!parsed.exists) {
    throw new NoRepoConfigError(`desk: no repo config found at ${configPathHint()}, so permission "${id}" cannot be read. Run inside the repo, or /desk-setup.`);
  }
  return permissionIn(parsed, id);
}
// Another repo's §3 row, by slug, read as permission() reads this repo's: no config is a `no`.
export const repoPermission = (slug, id, root = deskConfigRoot()) => permissionIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);
// Another repo's §3 row as permissionOrUnset reads this repo's: null unset, and with no config.
export const repoPermissionOrUnset = (slug, id, root = deskConfigRoot()) => permissionOrUnset(id, parseConfigFile(join(root, 'repos', slug, 'config.md')));
// Whether a §3 row is absent from a config that exists: never asked, so it reads as `no`, and
// /desk-update asks it (drift names it MISSING). A blank or TODO row is present: /desk-setup's to set.
const rowMissing = (parsed, id) => parsed.exists && !parsed.sections?.['3']?.byKey[norm(PERMISSION_KEYS[id] ?? id)];
export const permissionMissing = (id) => rowMissing(parseConfig(), id);
// Another repo's, by slug; false with no config.
export const repoPermissionUnset = (slug, id, root = deskConfigRoot()) => rowMissing(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);
// Whether <base> already holds all <head> has: merging head into base changes base's tree in nothing.
// A squash or rebase merge leaves no ancestry, so this is the test that it landed. `git` is
// (...args) -> {ok, out}.
export function baseHolds(git, base, head) {
  const baseTree = git('rev-parse', `${base}^{tree}`);
  const tree = git('merge-tree', '--write-tree', base, head);
  return baseTree.ok && tree.ok && tree.out.split('\n')[0] === baseTree.out;
}
function permissionIn(parsed, id) {
  const key = PERMISSION_KEYS[id];
  if (!key) throw new Error(`desk-env: unknown permission id "${id}" (known: ${Object.keys(PERMISSION_KEYS).join(', ')})`);
  const v = parsed.sections?.['3']?.byKey[norm(key)]?.value;
  if (unset(v)) return 'no';
  return permValue(key, v);
}
// Tri-state for guard rows, where "unset" must mean the strict default rather than `no`:
// returns yes|ask|no|never|stop, or null when the row is missing, blank or TODO. A value it cannot
// read is a `no`, as in permission(): a typo must never borrow the unset default.
export function permissionOrUnset(id, parsed) {
  const key = PERMISSION_KEYS[id];
  if (!key) throw new Error(`desk-env: unknown permission id "${id}" (known: ${Object.keys(PERMISSION_KEYS).join(', ')})`);
  const v = (parsed ?? parseConfig()).sections?.['3']?.byKey[norm(key)]?.value;
  if (unset(v)) return null;
  return permValue(key, v);
}
export const permissionKey = (id) => PERMISSION_KEYS[id];

// The merge driver holding <state>/merge-driver.lock.d: its pid while that process lives (one another
// user owns counts), 'starting' for a lock made under a minute ago that has no pid yet, else null.
// A PR out of draft ends the batch's merge driver's idle pause: it reads <state>/merge-driver/wake's
// time between sleeps. A write that fails costs at most the driver's longest pause.
export function wakeMergeDriver(state = stateDir()) {
  try { mkdirSync(join(state, 'merge-driver'), { recursive: true }); writeFileSync(join(state, 'merge-driver', 'wake'), `${Date.now()}\n`); } catch { /* see above */ }
}
// `lock` is the lock's path under the state folder: a batch's own, or REPO_DRIVER_LOCK, which the repo's
// one driver (merge-driver.sh --all-batches) holds under the standing batch's state, or the one batch's
// a tick names.
export const REPO_DRIVER_LOCK = join('merge-driver', 'repo.lock.d');
export function mergeDriverHolder(state, lock = 'merge-driver.lock.d') {
  const d = join(state, lock);
  if (!existsSync(d)) return null;
  const pid = Number((() => { try { return readFileSync(join(d, 'pid'), 'utf8').trim(); } catch { return ''; } })());
  if (pid) { try { process.kill(pid, 0); return pid; } catch (e) { return e.code === 'EPERM' ? pid : null; } }
  try { return Date.now() - statSync(d).mtimeMs < 60_000 ? 'starting' : null; } catch { return null; }
}
// The command that releases a held ticket by hand, as the merge driver releases one whose blockers
// merged. `queue` is how the caller names queue.mjs.
export const releaseCommand = (key, queue = 'queue.mjs') => `${queue} set ${key} state=triaged park=null held_by=null, then ${queue} front ${key}`;

// A standing class's answer (standing.mjs answerOf): its config §3 standing-<class> row, else the rows
// it read before. `parsed` is a config read (parseConfig): another repo's for desk-q.
//   -> { answer: yes|tap|ask|no, by: row|legacy|default, why }
export function standingAnswer(cls, parsed = parseConfig()) {
  const raw = (id) => parsed.sections?.['3']?.byKey[norm(PERMISSION_KEYS[id])]?.value;
  return standingAnswerOf(cls, { orUnset: (id) => permissionOrUnset(id, parsed), refused: (id) => !unset(raw(id)) && !!permRefused(PERMISSION_KEYS[id], raw(id)) });
}
// The class's answer as a reader of its older §3 row takes it: yes, ask or no (tap reads as ask).
export const classPerm = (cls, parsed) => standingPermOf(standingAnswer(cls, parsed));
// The §3 key that decides the class, for a message naming it: its standing row where set, else the
// row it read before (the first, for merge).
export const classKey = (cls, parsed) => {
  const c = STANDING_CLASSES[cls];
  return permissionKey(standingAnswer(cls, parsed).by === 'row' || !c.legacy ? c.row : c.legacy[0]);
};
// Another repo's, by slug.
export const repoClassPerm = (slug, cls, root = deskConfigRoot()) => classPerm(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));
export const repoClassKey = (slug, cls, root = deskConfigRoot()) => classKey(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));
export const repoStandingAnswer = (slug, cls, root = deskConfigRoot()) => standingAnswer(cls, parseConfigFile(join(root, 'repos', slug, 'config.md')));

// Whether a batch's green PRs merge without the person: the merge class's standing answer.
//   yes  `config`: config §3 standing-merge is yes, or, unset, autopilot-merge and pr-merge-green are both yes
//   tap  `batch`: the merge driver runs, and merges a PR only at the head and into the target the batch's
//        tap approved (standing.mjs approvalCovers); one it does not cover is put to the person as one
//        item for the batch. Unset, both rows `yes` or `ask` with merging approved at Stage 3 reads so:
//        that approval named no head, so the first ready PRs are asked once with their heads shown.
//   ask, no  null: the person merges.
// The approval lasts one batch: queue.mjs init starts the next without it. `why` names the rows, and how
// the batch answered. `orUnset` reads a row as permissionOrUnset does: another repo's for desk-q.
//   -> { by: 'config' | 'batch' | null, why }
export function mergeGrant(q = readQueueOrNull(), orUnset = (id) => permissionOrUnset(id)) {
  const a = standingAnswerOf('merge', { orUnset });
  const pinned = ' (each PR at the head and into the target the batch\'s tap approved)';
  if (a.answer === 'yes') return { by: 'config', why: a.why };
  if (a.answer === 'tap') return { by: 'batch', why: `${a.why}${pinned}` };
  if (a.answer === 'no' || a.by === 'row') return { by: null, why: a.why };
  const asked = a.why;
  const m = q?.approved?.merge;
  if (m === true || (m && typeof m === 'object')) return { by: 'batch', why: `${asked}, and merging was approved for this batch${pinned}` };
  return { by: null, why: `${asked}${m === false ? ', and merging was declined for this batch at Stage 3' : ' with no batch approval'}` };
}

// The value a row's reader here falls back to when the row is unset: its schema entry's default.
const rowDefault = (id) => ROWS.find((e) => e.id === id).default;

// The §3b spend guards, each read by parseBudget (config-schema.mjs).
export const workerBudget = () => parseBudget(resolve({ env: 'AUTOPILOT_BUDGET_USD', id: 'worker-budget', fallback: rowDefault('worker-budget') }), 'the per-worker budget');
export const BATCH_BUDGET_LABEL = 'the batch budget';
export const batchBudgetRaw = () => resolve({ env: 'AUTOPILOT_BATCH_BUDGET_USD', id: 'batch-budget', fallback: rowDefault('batch-budget') });
export const batchBudget = () => parseBudget(batchBudgetRaw(), BATCH_BUDGET_LABEL);

// §3b Worker models, Worker location and Phase 0 levers, each read by its grammar in config-schema.mjs.
export const workerModels = () => parseWorkerModels(resolve({ id: 'worker-models', fallback: rowDefault('worker-models') }));
export const workerLocation = () => parseWorkerLocation(resolve({ id: 'worker-location', fallback: rowDefault('worker-location') }));
// §3b "Cloud environment" (config-schema.mjs parseCloudEnv): null where unset or `none`.
export const cloudEnvironment = () => parseCloudEnv(resolve({ id: 'cloud-env', fallback: rowDefault('cloud-env') }));
// §3b "Cloud sessions at once": how many of a batch's tickets may run in a cloud session together, apart
// from its local worker slots. A value that is not a whole number starts none, rather than lifting the limit.
//   -> { n, bad }   bad says why n is 0 for an unreadable row, else null
export function cloudSessions(raw = configValue('cloud-sessions')) {
  const s = String(raw ?? '').trim();
  if (!s || /^todo$/i.test(s)) return { n: Number(rowDefault('cloud-sessions')), bad: null };
  if (/^\d+$/.test(s)) return { n: Number(s), bad: null };
  return { n: 0, bad: `config §3b "${CONFIG_ROWS['cloud-sessions'].row}" is "${s}": want a whole number, so no cloud session starts until it is fixed` };
}
// The levers row's items, or null with no row or no config.
const leverItems = () => {
  try { return configValues('levers'); } catch (e) { if (e instanceof NoRepoConfigError) return null; throw e; }
};
// A worker reads its ticket's pin (lever-pin.mjs), which spawn-worker.sh exports as DESK_LEVERS
// (`none` for an empty set), not the row; with DESK_LEVERS unset the row stands.
export function levers(env = process.env) {
  return parseLevers(env.DESK_LEVERS != null ? [env.DESK_LEVERS] : leverItems());
}
export const leverOn = (name, l = levers()) => l.on.includes(name);
// The arm a lever with more than two arms runs on for this worker: its value in DESK_LEVER_VALUES
// (`<lever>=<value>`, space-separated), which spawn-worker.sh exports from the ticket's pin; null
// where it carries none for `name`.
export function leverValue(name, env = process.env) {
  for (const w of String(env.DESK_LEVER_VALUES ?? '').split(/\s+/)) {
    const i = w.indexOf('=');
    if (i > 0 && w.slice(0, i) === name && w.length > i + 1) return w.slice(i + 1);
  }
  return null;
}
// The model a model lever (lever-registry.mjs `model`) drew for this worker: its value in
// DESK_LEVER_VALUES, or null on its baseline (`config`, the §3b model stands) or with none.
export function leverModel(name, env = process.env) {
  const v = leverValue(name, env);
  return v && v !== MODEL_BASELINE ? v : null;
}
// lever-part: model finder start
// The model desk-review's Claude finder seats run on (`desk-env model finder`): the alias the
// finder-model lever drew for this ticket, else §3b Worker models' `finder=`, null when unset. The row
// is parsed either way, so a malformed one is refused on every arm. A drawn value that is no Agent
// tool alias is not passed on. A pin from when the lever had two arms has it on with no value: the
// model its on arm meant.
export function finderModel(env = process.env) {
  const { finder = null } = workerModels();
  const drew = leverModel('finder-model', env)
    ?? (leverValue('finder-model', env) == null && leverOn('finder-model', levers(env)) ? legacyModelValue('finder-model', 'on') : null);
  return drew && ALIAS.test(drew) ? drew : finder;
}
// lever-part: model finder end

// Where each lever's state comes from: `pinned` (named in the row, or in this ticket's pin), `auto`
// (the row reads `auto` and does not name it) or `off`. `from` is `pin` inside a pinned worker, else
// `row`; `row` is the row as written, null when unset.
//   -> { from, row, states: { <lever>: 'pinned' | 'auto' | 'off' }, unknown, invalid }
export function leverStates(env = process.env) {
  const pin = env.DESK_LEVERS != null;
  const items = pin ? [env.DESK_LEVERS] : leverItems();
  const r = leverRow(items);
  return { from: pin ? 'pin' : 'row', row: items?.length ? items.join(' ') : null, states: statesOfRow(r, { auto: !pin }), unknown: r.unknown, invalid: r.invalid };
}
// Each lever's state from a parsed levers row (`leverRow`): `auto: false` reads a pin, where `auto`
// never applies. `rowStates` is the same for any repo's row items, as the evaluation reads them.
const statesOfRow = (r, { auto = true } = {}) =>
  Object.fromEntries(LEVERS.map((n) => [n, r.on.includes(n) ? 'pinned' : auto && r.auto && !r.invalid ? 'auto' : 'off']));
export const rowStates = (items) => statesOfRow(leverRow(items));
// A slug's name without its owner: the part after the first `__`, or the slug with none.
export const shortName = (slug) => slug.split('__').slice(1).join('__') || slug;
// A configured repo's directories from its own config: §2 Repo root, and §2 Worktrees directory, else
// `<repo root>-worktrees` beside the root. Each is trimmed, home-expanded and without a trailing slash,
// and null where unset or `none`.
export function repoDirs(slug, root = deskConfigRoot()) {
  const dir = (id) => {
    const v = repoConfigValue(slug, id, root);
    return v && !isNone(v) ? String(expandHome(String(v).trim())).replace(/\/+$/, '') || null : null;
  };
  const repo = dir('repo-root');
  return { root: repo, worktrees: dir('worktrees-dir') ?? (repo ? `${repo}-worktrees` : null) };
}
// Each slug's name as desk-q shows it: the part after the owner, or owner/name where two repos share it.
export function shownNames(slugs) {
  const short = slugs.map(shortName);
  return slugs.map((s, i) => (short.filter((n) => n === short[i]).length > 1 ? s.replace('__', '/') : short[i]));
}
// The calendar day of `ms` in time zone `tz`, as YYYY-MM-DD: the levers' evaluation and view key days by it.
// One formatter per zone, since making one costs far more than formatting with it.
const dayFormats = new Map();
export const localDay = (ms, tz) => {
  const key = tz ?? '';
  if (!dayFormats.has(key)) dayFormats.set(key, new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }));
  return dayFormats.get(key).format(new Date(ms));
};

// The machine-wide freeze: while ~/.desk-autopilot/levers.freeze exists, every trial in every repo is
// stopped. `leversFrozen` is { at, reason } from the file, or null with no file; a file it cannot parse
// is still a freeze, dated by its mtime.
export const freezeFile = () => join(HOME, '.desk-autopilot', 'levers.freeze');
export function leversFrozen(file = freezeFile()) {
  let body;
  try { body = readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  try { const j = JSON.parse(body); if (j && typeof j === 'object' && j.at) return { at: j.at, reason: j.reason ?? null }; } catch { /* dated below */ }
  return { at: statSync(file).mtime.toISOString(), reason: null };
}

// lever-part: effort start
// §3b Worker effort is read by parseWorkerEffort (config-schema.mjs), only with the effort lever on.
export const DEFAULT_EFFORT = 'medium';
export const NO_EFFORT = 'default';
// The effort a session starting at `start` is launched at: NO_EFFORT (no --effort) with the lever off.
export const workerEffort = (start) => (leverOn('effort') ? parseWorkerEffort(configValues('worker-effort'))[start] ?? DEFAULT_EFFORT : NO_EFFORT);
// lever-part: effort end

// §3b Codex review, read by parseCodexReview (config-schema.mjs): every role with the codex lever on,
// and only its timeout with it off (codex-exec.mjs review).
export function codexReview() {
  try { return parseCodexReview(configValues('codex-models')); } catch (e) { if (e instanceof NoRepoConfigError) return parseCodexReview(null); throw e; }
}
// §3b Codex risky paths, read by parseCodexRiskyPaths (config-schema.mjs) with the codex lever on.
export function codexRiskyPaths() {
  try { return parseCodexRiskyPaths(configValues('codex-risky-paths')); } catch (e) { if (e instanceof NoRepoConfigError) return []; throw e; }
}

// Which tier a ticket's worker runs on, from its triage: a lane A or E ticket sized XS or S is
// `standard`; lane B, size M and an unsized ticket are `high`.
/** @param {{ lane?: string | null, size?: string | null }} [triage] */
export function modelTier({ lane, size } = {}) {
  return ['A', 'E'].includes(String(lane ?? '').toUpperCase()) && ['XS', 'S'].includes(String(size ?? '').toUpperCase())
    ? 'standard' : 'high';
}

// ---- identity and paths --------------------------------------------------------------------
export const githubHandle = () => resolve({ env: 'DESK_GITHUB_HANDLE', id: 'github-handle', identity: true });
// Jira shows the assignee by display name, so the ownership test needs that exact string.
export const jiraName = () => {
  try { return resolve({ env: 'DESK_JIRA_NAME', id: 'jira-display-name', identity: true }); }
  catch { return resolve({ env: 'DESK_JIRA_NAME', id: 'name', identity: true }); }
};
// §1 Git author name / email as { name, email }, or null when the row is unset or `none`. It takes
// `Name <email>` or two spans, `Name` / `email`. Anything else throws: an author desk guessed is worse
// than git's own default, and the row is the one place a worker's commit author comes from.
export function gitAuthor() {
  const items = configValues('git-author');
  const author = gitAuthorOf(items);
  if (author === undefined) {
    const r = CONFIG_ROWS['git-author'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${items.join(' | ')}) is not \`Name <email>\` or \`Name\` / \`email\` in ${configPathHint()}. Refusing to guess.`);
  }
  return author;
}
// §5 AI attribution read as hooks/deny-ai-attribution.py reads it: true where the value is `forbidden`.
export const attributionForbidden = (value) => /^`?forbidden/i.test(String(value ?? '').trim());
// §4 Review account, the login desk posts its review verdicts from and that login's gh config
// directory: { login, dir }, or null where the row is unset, a TODO or `none` (verdicts post from the
// §1 GitHub handle). A value in another shape throws rather than posting from a guessed account.
export function reviewAccount() {
  const v = String(configValue('review-account') ?? '').trim();
  const acct = reviewAccountIn(v);
  if (acct === undefined) {
    const r = CONFIG_ROWS['review-account'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${v}) is not \`<login>: <gh config directory>\` or \`none\` in ${configPathHint()}. Refusing to guess.`);
  }
  return acct;
}
// §4 Sentry with the §3b rows that go with it. Sentry is on only where the org, projects, environment
// and token file are all set and not `none`, and the token file is a non-empty regular file of yours
// that nobody else can read. Each reason it is off is in problems, which never hold the token.
//   -> { on, org, projects, environment, tokenFile, rule: { query, events, users } | null, perDay, labels, problems }
function sentryConfig() {
  const problems = [];
  const row = (id) => { const r = CONFIG_ROWS[id]; return `§${r.section} "${r.row}"`; };
  const one = (id) => {
    const v = configValue(id);
    if (v == null || isNone(v)) { problems.push(`${row(id)} is ${v == null ? 'unset' : 'none'}`); return null; }
    return v;
  };
  const org = one('sentry-org');
  const environment = one('sentry-environment');
  const listed = configValues('sentry-projects');
  const projects = listed == null || isNone(listed) ? [] : listed;
  if (!projects.length) problems.push(`${row('sentry-projects')} is ${listed == null ? 'unset' : 'none'}`);
  const raw = one('sentry-token-file');
  const tokenFile = raw ? expandHome(raw) : null;
  if (tokenFile) {
    let st = null;
    try { st = statSync(tokenFile); } catch { problems.push(`the Sentry token file ${tokenFile} is missing`); }
    if (st && !st.isFile()) problems.push(`the Sentry token file ${tokenFile} is not a file`);
    else if (st && typeof process.getuid === 'function' && st.uid !== process.getuid()) problems.push(`the Sentry token file ${tokenFile} is not yours`);
    else if (st && st.mode & 0o077) problems.push(`the Sentry token file ${tokenFile} is readable by others (mode ${(st.mode & 0o777).toString(8)}): chmod 600 ${tokenFile}`);
    else if (st && st.size === 0) problems.push(`the Sentry token file ${tokenFile} is empty`);
  }
  const ruleRaw = configValue('sentry-anomaly-rule');
  const rule = ruleRaw == null || isNone(ruleRaw) ? null : sentryRuleOf(ruleRaw);
  const perDayRaw = configValue('investigations-per-day');
  const perDayRow = perDayRaw == null ? null : checkRow(ROW_ENTRY.get('investigations-per-day'), [String(perDayRaw)]);
  const perDay = perDayRow && !perDayRow.errors.length ? perDayRow.value : 0;
  const labels = configValues('investigator-labels');
  return { on: !problems.length, org, projects, environment, tokenFile, rule, perDay,
    labels: labels == null || isNone(labels) ? [] : labels, problems };
}
// A curl config that sends the Sentry token as a bearer header, for `curl -K -` to read on stdin, so the
// token is never on an argv. Throws where Sentry is off.
function sentryCurlConfig(s = sentryConfig()) {
  if (!s.on) throw new DeskConfigError(`desk: Sentry is off: ${s.problems.join('; ')}`);
  const tok = readFileSync(s.tokenFile, 'utf8').trim();
  if (!tok || /\s/.test(tok)) throw new DeskConfigError(`desk: the Sentry token file ${s.tokenFile} does not hold one token`);
  return `header = "Authorization: Bearer ${tok.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"\n`;
}
// A §4 Review account value as { login, dir }, null where it is unset, a TODO or `none`, and
// undefined where it is malformed.
function reviewAccountIn(value) {
  const acct = reviewAccountOf(value);
  return acct ? { login: acct.login, dir: expandHome(acct.dir) } : acct;
}
// The logins whose review verdicts are desk's own, comma-separated as loginIn reads them: the §1
// GitHub handle, and the §4 Review account's login where it is set (a malformed row adds none: the
// review-post command refuses it). null with no handle.
export function verdictLogins() {
  let handle = null, acct = null;
  try { handle = githubHandle(); } catch { return null; }
  try { acct = reviewAccount(); } catch { /* malformed: the handle alone */ }
  return loginsOf(handle, acct);
}
// §4 Gate reviewers, the logins whose verdicts a §4 State check of kind verdict counts, one span
// each: null where the row is unset, a TODO, `none` or `any` (the gate counts any account). A span that
// is not a GitHub login throws rather than comparing against a guess.
export function gateReviewers() {
  return gateReviewersIn(configValues('gate-reviewers'));
}
// The same, from the row's spans, read by gateReviewersOf (config-schema.mjs).
export function gateReviewersIn(items) {
  const { logins, bad } = gateReviewersOf(items);
  if (bad.length) {
    const r = CONFIG_ROWS['gate-reviewers'];
    throw new DeskConfigError(`desk: config §${r.section} "${r.row}" (${items.join(' | ')}) is not one GitHub login per span, \`any\` or \`none\` in ${configPathHint()}. Refusing to guess.`);
  }
  return logins;
}
// Another repo's §4 Gate reviewers, by slug, as gateReviewers reads this repo's.
export function repoGateReviewers(slug, root = deskConfigRoot()) {
  return gateReviewersIn(configValuesIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), 'gate-reviewers'));
}
// Another repo's, by slug, as verdictLogins reads this repo's: $DESK_GITHUB_HANDLE, else its §1 row.
export function repoVerdictLogins(slug, root = deskConfigRoot()) {
  const parsed = parseConfigFile(join(root, 'repos', slug, 'config.md'));
  const env = process.env.DESK_GITHUB_HANDLE;
  const handle = unset(env) ? configValueIn(parsed, 'github-handle') : env;
  return loginsOf(handle == null ? null : expandHome(handle), reviewAccountIn(configValueIn(parsed, 'review-account')));
}
const loginsOf = (handle, acct) => (!handle ? null
  : acct && acct.login.toLowerCase() !== handle.toLowerCase() ? `${handle},${acct.login}` : handle);
export const repoRoot = () => resolve({ env: 'DESK_REPO_ROOT', id: 'repo-root', identity: true }).replace(/\/+$/, '');
// reviewPlan on this repo's rows.
export const reviewRows = () => reviewPlan(configValues('local-review'), configValue('clean-verdict'), repoRoot());
export const worktreesDir = () => resolve({
  env: 'DESK_WORKTREES_DIR', id: 'worktrees-dir',
  fallback: () => { const r = repoRoot(); return join(dirname(r), `${basename(r)}-worktrees`); },
}).replace(/\/+$/, '');
// One per machine, beside which github-signin.mjs saves the GitHub login that the uploader and Claude's
// Playwright MCP share (install.sh registers the MCP on it). A repo's §2 row overrides it for that repo's
// uploads only: the MCP is user-level and keeps the machine one.
export const DEFAULT_BROWSER_PROFILE = expandHome(rowDefault('browser-profile'));
export const browserProfile = () => resolve({ env: 'DESK_BROWSER_PROFILE', id: 'browser-profile', fallback: DEFAULT_BROWSER_PROFILE });
// The origin remote wins over the config row: the row is what setup saw, the remote is what is true now.
export const ghRepo = () => currentRepo().ownerRepo ?? resolve({ env: 'DESK_GH_REPO', id: 'gh-repo', identity: true });
export const repoSlug = () => {
  const s = currentRepo().slug;
  if (!s) throw new DeskConfigError(`desk: not inside a git repo, so there is no repo config to read. ${configPathHint()}`);
  return s;
};
// A named batch (DESK_BATCH) is one batch's queue: its base is this process's default branch, as the
// standing batch's is once an autopilot entry point has applied it. An exported DESK_DEFAULT_BRANCH
// still wins.
export const defaultBranch = () => defaultBranchFrom().value;
// defaultBranch's value with where it came from, as configValueFrom gives it ('environment' for a
// batch base or DESK_DEFAULT_BRANCH, 'default' for the schema's).
function defaultBranchFrom() {
  const env = process.env.DESK_DEFAULT_BRANCH;
  if (!unset(env)) return { value: expandHome(env), source: 'environment', fromRow: false };
  const base = batchName() ? batchBase() : null;
  if (base != null) return { value: base, source: 'environment', fromRow: false };
  const own = configValueFrom(parseConfig(), 'default-branch');
  if (own.value != null) return { ...own, value: expandHome(own.value) };
  return { value: resolve({ id: 'default-branch', fallback: rowDefault('default-branch') }), source: 'default', fromRow: false };
}
export const deskHome = () => expandHome(process.env.DESK_HOME ?? join(HOME, '.claude', 'desk'));
// desk's own source checkout, as install.sh records it, or null.
export function sourceCheckout() {
  if (process.env.DESK_SOURCE_CHECKOUT) return expandHome(process.env.DESK_SOURCE_CHECKOUT);
  try { return readFileSync(join(deskHome(), 'source-checkout'), 'utf8').trim() || null; } catch { return null; }
}
export const binDir = () => join(deskHome(), 'bin');
// The bin a running script starts desk's other scripts from: the release folder it was loaded from
// (node loads a script by its real path), so an install mid-run never mixes two releases. Paths shown
// to a person or written into settings stay binDir(), which follows the current release.
export function runBin() {
  const here = dirname(fileURLToPath(import.meta.url));
  return releaseDirOf(here) ? here : binDir();
}
// The merge-driver.sh a long-lived process (a supervisor tick) starts a new driver from: the installed
// release's (<DESK_HOME>/current/bin, by its real path), so a tick loaded from an older release starts
// drivers on the code now installed. A script outside a release folder, or a `current` with no driver,
// starts the one beside it in `here`.
const MERGE_DRIVER = 'merge-driver.sh';
export function installedDriver(here, home = deskHome()) {
  const own = join(here, MERGE_DRIVER);
  if (!releaseDirOf(here, home)) return own;
  try {
    const script = join(realpathSync(join(home, 'current', 'bin')), MERGE_DRIVER);
    return existsSync(script) ? script : own;
  } catch { return own; }
}
// The release folder a real bin path belongs to (<DESK_HOME>/releases/<name>/bin), or null outside one.
export function releaseDirOf(bin, home = deskHome()) {
  let releases;
  try { releases = join(realpathSync(home), 'releases'); } catch { return null; }
  return dirname(dirname(bin)) === releases && basename(bin) === 'bin' ? dirname(bin) : null;
}
// Batch state is per repo, so autopilot can run in two repos at once without sharing a queue. A repo
// holds its standing batch at these paths and each named batch (DESK_BATCH, an epic key) nested under
// them in `batches/<name>/`, so a reader that takes each top-level state folder for a repo slug never
// meets a batch. An explicit DESK_QUEUE or DESK_AUTOPILOT_STATE wins over both.
export const BATCHES_DIR = 'batches';
// The repo's own state folder for a state folder that may be a named batch's (<repo state>/batches/<name>).
export const repoStateOf = (state) => state.replace(new RegExp(`[/\\\\]${BATCHES_DIR}[/\\\\][^/\\\\]+[/\\\\]?$`), '');
// DESK_BATCH, or null for the standing batch. It names a directory, so a value that is not a safe id
// is refused before any path is built from it.
export function batchName() {
  const b = process.env.DESK_BATCH;
  if (b == null || b === '') return null;
  if (!SAFE_ID.test(b) || b.includes('..')) {
    throw new DeskConfigError(`desk: DESK_BATCH "${b}" is not a batch name (letters, digits, . _ - only; no ..). Unset it for the standing batch.`);
  }
  return b;
}
// Where a batch's queue and state live by default, without the environment's overrides.
export function batchPaths(slug, batch = null) {
  const tail = batch ? [BATCHES_DIR, batch] : [];
  return { queue: join(deskHome(), 'repos', slug, ...tail, 'queue.json'), state: join(HOME, '.desk-autopilot', slug, ...tail) };
}
export const stateDir = () => expandHome(process.env.DESK_AUTOPILOT_STATE ?? batchPaths(repoSlug(), batchName()).state);
export const queueFile = () => expandHome(process.env.DESK_QUEUE ?? batchPaths(repoSlug(), batchName()).queue);
// The repo's exits folder, whichever batch this is: a worker's exit file renamed in here wakes the
// supervisor's next tick (spawn-worker.sh writes it, supervisor.mjs watches and empties it).
export const exitsDir = () => join(repoStateOf(stateDir()), 'exits');
// The repo's cache folder on disk, whichever batch this is: a worker's Node compile cache, Jest cache
// and test runs' temporary output go here rather than to a tmpfs /tmp (spawn-worker.sh, with-lock.sh).
export const cacheDir = () => join(repoStateOf(stateDir()), 'cache');
// The clones of §4 Worker read-only repos belong to the repo, not to a batch: they sit under the
// standing batch's folder whichever batch this is, and DESK_AUTOPILOT_STATE, which names one batch, never moves them.
export const readRepoDir = () => join(batchPaths(repoSlug()).state, 'ref');
// §4 Worker read-only repos as [{ repo, path }]; `path` is null for an item that is not `owner/name`.
export function readRepos() {
  const items = configValues('worker-read-repos');
  if (!items || isNone(items)) return [];
  return items.map((repo) => ({ repo, path: /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) && !repo.includes('..') ? join(readRepoDir(), slugOf(repo)) : null }));
}

// The file naming the login a worker runs on (claude-logins.mjs reads it).
export const loginFile = (state, key) => join(state, 'workers', `${key}.login.json`);

// Move a ticket's last round aside so the next worker starts clean: its log (a kept AUTOPILOT_DONE
// blocks the respawn, and a kept PR line sends screenshots to the old PR), its park record (an old
// question reads as the new worker's) and, with `answers`, its mailbox (a stale answer satisfies the
// next park instantly). All take one suffix, the first `.round<n>` free for every one of them, so a
// round's files stay together. The log is gzipped as it moves (`.round<n>.gz`, its time kept, since a
// batch's cost and spawn history read a round's time); one that fails to compress stays as it was,
// and every reader of round logs takes both. An empty log is left in place. The worker's login file
// is copied to the same suffix, as the next round's start overwrites it and a round's usage readings
// stay its login's. Returns the files moved.
export function rotateRound(key, { answers = false } = {}) {
  const state = stateDir();
  const files = [join(state, 'logs', `${key}.log`), join(state, 'parks', `${key}.json`)];
  if (answers) files.push(join(state, 'answers', `${key}.txt`));
  const present = files.filter((f) => existsSync(f) && (!f.endsWith('.log') || statSync(f).size > 0));
  if (!present.length) return [];
  let n = 1;
  while (files.some((f) => existsSync(`${f}.round${n}`) || existsSync(`${f}.round${n}.gz`))) n += 1;
  const login = loginFile(state, key);
  if (existsSync(login)) copyFileSync(login, `${login}.round${n}`);
  return present.map((f) => {
    const to = `${f}.round${n}`;
    renameSync(f, to);
    return f.endsWith('.log') ? gzipRound(to) : to;
  });
}

function gzipRound(path) {
  const gz = `${path}.gz`;
  try {
    const { atime, mtime } = statSync(path);
    writeFileSync(`${gz}.tmp`, gzipSync(readFileSync(path)));
    utimesSync(`${gz}.tmp`, atime, mtime);
    renameSync(`${gz}.tmp`, gz);
    unlinkSync(path);
    return gz;
  } catch {
    try { unlinkSync(`${gz}.tmp`); } catch { /* never written */ }
    return path;
  }
}

// A batch may target a branch other than §0 Default branch: a feature branch that ships as one merge.
// It is the queue's top-level `base` (`queue.mjs set-batch base=<branch>`), and it reaches the code
// as DESK_DEFAULT_BRANCH, which defaultBranch() already reads first. Only the autopilot's own entry
// points (pass.mjs, triage.sh, merge-driver.sh) call applyBatchBase(), and every child they start
// (setup-worktree, spawn-worker, worker-settings, the worker itself) inherits the variable. An
// interactive session never reads the queue, so a batch's base can never redirect its PRs.
export const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
// A batch merges into its base, and pass.mjs pushes to it, so a production branch is refused on every
// read, not only when set-batch writes it: production only ever takes promotion PRs.
export const PRODUCTION_BRANCH = /^(production|prod|release)$/i;
// The queue as it stands, or null when there is none or it does not parse.
export function readQueueOrNull() {
  try { return JSON.parse(readFileSync(queueFile(), 'utf8')); } catch { return null; }
}
export function batchBase() {
  const q = readQueueOrNull();
  if (!q) return null;
  const b = typeof q?.base === 'string' ? q.base.trim() : '';
  if (!b) return null;
  if (!BRANCH_NAME.test(b) || b.includes('..') || b.endsWith('.lock')) {
    throw new DeskConfigError(`desk: queue base "${b}" is not a valid branch name. Fix it with queue.mjs set-batch base=<branch> (or base= to clear).`);
  }
  if (PRODUCTION_BRANCH.test(b)) {
    throw new DeskConfigError(`desk: queue base "${b}" is a production branch, and a batch never merges into one. Fix it with queue.mjs set-batch base=<branch> (or base= to clear).`);
  }
  return b;
}
// Exports the batch's base for this process and its children. A DESK_DEFAULT_BRANCH already set to
// something else is a contradiction, not a preference: refuse rather than pick one.
export function applyBatchBase() {
  const b = batchBase();
  if (!b) return null;
  const env = process.env.DESK_DEFAULT_BRANCH;
  if (!unset(env) && env !== b) {
    throw new DeskConfigError(`desk: DESK_DEFAULT_BRANCH=${env} contradicts the batch base ${b} in ${queueFile()}. Unset one; refusing to guess.`);
  }
  process.env.DESK_DEFAULT_BRANCH = b;
  return b;
}
// The id a batch base's conflict fix worker runs under: its base worktree's directory name
// (base-sync.mjs baseWorktreePath), so its log, settings and ticket file sit beside the tickets'.
export const baseFixKey = (base) => `base-${String(base).replace(/[^A-Za-z0-9._-]/g, '-')}`;
// The id of the ticket that repairs a red base (base-red.mjs): the branch the batch merges into, and,
// given `since`, the red spell it repairs (when that spell was first read, to the second, UTC), so each
// spell's repair is a ticket of its own and an earlier one's row, steps and worktree are left as they are.
// A branch name too long to fit beside the spell within a ticket id's 100 characters (SAFE_ID) is cut,
// with a hash of the whole name kept so two long branches sharing a start still get two keys.
// `n` above 1 is a later repair of the same spell, started when an earlier one stalled, suffixed `-<n>`.
export const baseRedKey = (branch, since = null, n = 1) => {
  const slug = String(branch).replace(/[^A-Za-z0-9._-]/g, '-');
  const t = Date.parse(since ?? '');
  if (!Number.isFinite(t)) return `base-red-${slug}`;
  const spell = new Date(t).toISOString().replace(/\D/g, '').slice(0, 14);
  const rep = n > 1 ? `-${n}` : '';
  const k = `base-red-${slug}-${spell}${rep}`;
  if (k.length <= 100) return k;
  const h = createHash('sha1').update(String(branch)).digest('hex').slice(0, 8);
  return `base-red-${slug.slice(0, 100 - 'base-red-'.length - h.length - spell.length - rep.length - 2)}-${h}-${spell}${rep}`;
};
// Whether `k` is a repair key baseRedKey gives for `branch`, any spell's, any repeat's.
export const isBaseRedKey = (k, branch) => {
  if (k === baseRedKey(branch)) return true;
  const m = /-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:-([1-9]\d{0,2}))?$/.exec(k);
  const n = Number(m?.[7] ?? 1);
  return !!m && (m[7] == null || n > 1) && k === baseRedKey(branch, `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`, n);
};
// Whether a sync of the batch base may push it: §3 batch-base-push, unset meaning `ask`, which is one
// approval per batch passed to every pass (and every base conflict fix worker) as
// AUTOPILOT_BASE_PUSH_APPROVED=1. The pass, the base gate and the worker's settings all read it here.
// Config §3 standing-base-push, where set, decides instead (standing.mjs): its tap is that same one
// approval, asked as the batch's base-push item.
export function basePushGrant() {
  const a = standingAnswer('base-push');
  const perm = standingPermOf(a);
  const key = permissionKey(a.by === 'row' ? 'standing-base-push' : 'batch-base-push');
  return { perm, key, ok: perm === 'yes' || (perm === 'ask' && !!process.env.AUTOPILOT_BASE_PUSH_APPROVED), standing: a };
}
export const skillsDir = () => expandHome(process.env.DESK_SKILLS_DIR ?? join(HOME, '.agents', 'skills'));
export const lockDir = () => expandHome(process.env.DESK_LOCK_DIR ?? '/tmp');
// Claude Code keys a project's memory dir by the absolute cwd with every non-alphanumeric char as `-`.
export const memoryDir = (root = repoRoot()) => join(HOME, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), 'memory');
export const pgContainer = () => resolve({ env: 'DESK_PG_CONTAINER', fallback: () => `${basename(repoRoot())}-postgres-1` });

export function isWSL() {
  const cfg = configValue('wsl');
  if (cfg) return /^yes/i.test(cfg);
  return platform() === 'linux' && /microsoft/i.test(release());
}

const DEFAULT_DEV_PORT = Number(rowDefault('dev-port'));
const positiveInt = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
export function devPort() {
  return positiveInt(resolve({ env: 'DESK_DEV_PORT', id: 'dev-port', fallback: String(DEFAULT_DEV_PORT) })) ?? DEFAULT_DEV_PORT;
}

// Worker ports start one above the user's dev port and skip anything taken. One definition, used
// by pass.mjs (the real path) and spawn-worker.sh's standalone fallback alike.
export function workerPortFloor() {
  return positiveInt(process.env.AUTOPILOT_PORT_FLOOR ?? devPort() + 1) ?? devPort() + 1;
}

// `<default> / <cap>` from §3b, default 2 / 3.
export function concurrencyLimits(row = configValue('concurrency')) {
  const nums = (row ?? '').match(/\d+/g)?.map(Number) ?? [];
  const def = nums[0] ?? 2;
  return { def, cap: nums[1] ?? Math.max(def, 3) };
}

// ---- dev ports across repos ----------------------------------------------------------------
// A repo holds its §3b dev port and the worker ports above it: workers start one above the dev
// port (workerPortFloor), so a repo at P with a worker cap of N holds P..P+N. /desk-setup proposes
// a port whose block meets no other repo's, and flags this repo's when it already does. A config
// that leaves the port unset runs on devPort()'s default, so it claims that.
export function repoPortClaims(root = deskConfigRoot()) {
  return configuredRepos(root).map(({ slug, config }) => {
    const parsed = parseConfigFile(config);
    const port = positiveInt(configValueIn(parsed, 'dev-port')) ?? DEFAULT_DEV_PORT;
    return { slug, port, last: port + concurrencyLimits(configValueIn(parsed, 'concurrency')).cap };
  });
}

// A row from another repo's config, by slug: desk-q reads every repo's cap. Unset is null.
export const repoConfigValue = (slug, id, root = deskConfigRoot()) =>
  configValueIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);
// Every item of another repo's row, as configValues reads this repo's. Unset is null.
export const repoConfigValues = (slug, id, root = deskConfigRoot()) =>
  configValuesIn(parseConfigFile(join(root, 'repos', slug, 'config.md')), id);

const blocksMeet = (a, b) => a.port <= b.last && b.port <= a.last;
export const portClashes = (self, claims) => claims.filter((c) => c.slug !== self.slug && blocksMeet(self, c));

// The lowest port from `from`, in steps of `step`, whose block of `cap` workers meets no claim.
export function proposePort(cap, claims, { from = 3000, step = 100 } = {}) {
  for (let port = from; port + cap <= 65535; port += step) {
    if (!claims.some((c) => blocksMeet({ port, last: port + cap }, c))) return port;
  }
  return null;
}

// §3b "Spawn gate (available memory)", read by spawnGateOf (config-schema.mjs): { start, hold, dropTo }.
// AUTOPILOT_MIN_AVAIL_GB overrides start (0 = off). `row` is this repo's by default; desk-q passes
// another repo's (repoConfigValue).
export function spawnGate(row = configValue('spawn-gate')) {
  const gate = spawnGateOf(row);
  const env = process.env.AUTOPILOT_MIN_AVAIL_GB;
  return { ...gate, start: env != null && env !== '' && Number.isFinite(Number(env)) ? Number(env) : gate.start };
}

// §3b "Per-file collision budget", read by its grammar in config-schema.mjs, from this repo's row by
// default. configValues refuses a cell mixing `none` with other spans: more than one span all the same.
const fileBudgetSpans = () => { try { return configValues('file-budget'); } catch { return [null, null]; } };
export function fileBudget(row = fileBudgetSpans()) { return fileBudgetOf(row); }

// ---- ticket ids ------------------------------------------------------------------------------
// A ticket id names files and directories, so it is checked for shape before anything else, then
// against this repo's config. Case-sensitive as written: `ABC-1` and `abc-1` are different ids.
//   tracker   matches §4 Ticket key pattern in full           -> text from the tracker
//   work-id   matches one §4 Other work id patterns item      -> text from $DESK_STATE/tickets/<id>.md
//   issue     `issue-<n>` with §4 Tracker none                 -> GitHub issue n
//   slug      lower-case kebab with §4 Tracker none           -> text from $DESK_STATE/tickets/<id>.md
// With a tracker, an `issue-<n>` or a slug that one of this repo's batches holds (live or archived)
// keeps its kind, and so does an `issue-<n>` whose GitHub issue is open: work started before §4
// Tracker changed finishes as it started (trackerChangeLines says so when it changes).
// -> { ok: true, kind } | { ok: false, error }
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// `--batch <name>` (or `--batch=<name>`) on any desk command names its batch as DESK_BATCH does, for a
// caller whose exports do not outlive one shell call. It leaves argv before the command reads its own
// arguments (up to a bare `--`, past which arguments belong to another command), and is set in the
// environment so every child the command starts follows it. Two different names, from either source,
// are refused rather than one picked.
export function takeBatchArg(argv = process.argv, env = process.env) {
  const named = [];
  for (let i = 1; i < argv.length;) {
    if (argv[i] === '--') break;
    const m = /^--batch(?:=(.*))?$/.exec(argv[i]);
    if (!m) { i += 1; continue; }
    const v = m[1] ?? argv[i + 1];
    if (v == null || v === '' || v.startsWith('-')) throw new DeskConfigError('desk: --batch wants a batch name (--batch <name>).');
    named.push(v);
    argv.splice(i, m[1] == null ? 2 : 1);
  }
  if (!named.length) return null;
  const other = named.find((v) => v !== named[0]);
  if (other) throw new DeskConfigError(`desk: --batch "${named[0]}" and --batch "${other}" name different batches. Give one.`);
  if (env.DESK_BATCH && env.DESK_BATCH !== named[0]) {
    throw new DeskConfigError(`desk: DESK_BATCH "${env.DESK_BATCH}" and --batch "${named[0]}" name different batches. Unset DESK_BATCH or drop --batch.`);
  }
  env.DESK_BATCH = named[0];
  return named[0];
}
// Every desk script loads this module first, so a bad --batch or DESK_BATCH stops it before it touches a file.
let batchArg = null;
try { batchArg = takeBatchArg(); batchName(); } catch (e) { console.error(e.message); process.exit(4); }
export const fullMatch = (pattern, s) => { try { return new RegExp(`^(?:${pattern})$`).test(s); } catch { return false; } };

// A slug ticket key: lower-case kebab words.
const SLUG_KEY = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// A ticket desk files in Jira at `size` (create's lint asks every ticket for one): the §4 Size field's
// create argument, or, where there is none, a `Size:` line atop the body. -> {body, args}
// `field`: the Size field as another repo's config gives it (desk-findings.mjs files in desk's home repo).
export function jiraSized(body, size = 'S', field = undefined) {
  if (field === undefined) {
    field = '';
    try { field = String(configValue('jira-size-field') ?? '').trim(); } catch { /* unread: no field */ }
  }
  field = String(field ?? '').trim();
  return field && !isNone(field) ? { body, args: [`${field}=${size}`] } : { body: `Size: ${size}\n\n${body}`, args: [] };
}
// §4 Size field's custom field id, or null where it is unset or unread.
export function jiraSizeFieldId() {
  try { return /customfield_\d+/.exec(String(configValue('jira-size-field') ?? ''))?.[0] ?? null; } catch { return null; }
}
// The key `desk-jira create` printed (`created <KEY>`), or null.
export const createdJiraKey = (out) => /^created ([A-Z][A-Z0-9_]*-\d+)/m.exec(String(out ?? ''))?.[1] ?? null;

// This repo's batch queue files: an explicit DESK_QUEUE, the standing queue and each named batch's,
// and with `archived` each queue's archive and the archived batches' (`batches/.done/<name>/`) too.
export function repoQueueFiles({ archived = true } = {}) {
  const queues = [process.env.DESK_QUEUE ? expandHome(process.env.DESK_QUEUE) : null];
  let root = null;
  try { root = dirname(batchPaths(repoSlug()).queue); } catch { /* outside a repo: only DESK_QUEUE */ }
  const named = (dir) => { try { return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== '.done').map((d) => join(dir, d.name, 'queue.json')); } catch { return []; } };
  if (root) queues.push(join(root, 'queue.json'), ...named(join(root, BATCHES_DIR)), ...(archived ? named(join(root, BATCHES_DIR, '.done')) : []));
  const files = [...new Set(queues.filter(Boolean))];
  return archived ? files.flatMap((f) => [f, f.replace(/\.json$/, '.archive.json')]) : files;
}
// The tickets queue (or archive) file `file` holds, read again only once it changes; {} when it cannot be read.
const queueSeen = new Map();
function queueTickets(file) {
  let st;
  try { st = statSync(file); } catch { return {}; }
  const stamp = `${st.mtimeMs}:${st.size}`;
  if (queueSeen.get(file)?.stamp !== stamp) {
    let tickets = {};
    try { const q = JSON.parse(readFileSync(file, 'utf8')); if (q?.tickets && typeof q.tickets === 'object') tickets = q.tickets; } catch { /* unreadable: holds none */ }
    queueSeen.set(file, { stamp, tickets });
  }
  return queueSeen.get(file).tickets;
}
// Whether one of this repo's batches holds `key`, live or archived.
export const inRepoBatch = (key) => repoQueueFiles().some((f) => Object.hasOwn(queueTickets(f), key));
// Whether GitHub issue `n` of §0 GitHub repo is open: asked once a process, and false where gh cannot say.
const issueStates = new Map();
function issueOpen(n) {
  if (!issueStates.has(n)) {
    let repo = null;
    try { repo = ghRepo(); } catch { /* no repo: no issue to read */ }
    const r = repo ? spawnSync('gh', ['issue', 'view', String(n), '--repo', repo, '--json', 'state', '--jq', '.state'], { encoding: 'utf8', timeout: 15_000 }) : null;
    issueStates.set(n, r?.status === 0 && r.stdout.trim() === 'OPEN');
  }
  return issueStates.get(n);
}
// The tickets in flight in this repo's live batches (not done, or done with a PR that has not merged),
// by the shape of their key: {issue: [..], slug: [..], tracker: [..], other: [..]}.
export function inflightByShape() {
  const pattern = configValue('ticket-pattern');
  const out = { issue: [], slug: [], tracker: [], other: [] };
  const seen = new Set();
  for (const f of repoQueueFiles({ archived: false })) {
    for (const [key, t] of Object.entries(queueTickets(f))) {
      if (seen.has(key) || 'carried_from' in (t ?? {})) continue;
      if (t?.state === 'done' && (t.result?.pr == null || t.merged_at)) continue;
      seen.add(key);
      const shape = ticketIssue(key) != null ? 'issue' : pattern && !isNone(pattern) && fullMatch(pattern, key) ? 'tracker' : SLUG_KEY.test(key) ? 'slug' : 'other';
      out[shape].push(key);
    }
  }
  return out;
}
// What /desk-setup says when §4 Tracker changes from `from` to `to`: the tickets in flight that were
// admitted under the old row, and whether they keep working. [] when none are.
export function trackerChangeLines(from, to, inflight = inflightByShape()) {
  const was = String(from ?? '').trim().toLowerCase(), now = String(to ?? '').trim().toLowerCase();
  if (!now || was === now) return [];
  const n = (xs) => `${xs.length} ticket${xs.length === 1 ? '' : 's'}`;
  const lines = [];
  const old = [...inflight.issue, ...inflight.slug];
  if (!/^none\b/.test(now) && old.length) {
    lines.push(`${n(old)} in flight came in while §4 Tracker was ${was || 'unset'} (${old.join(', ')}): they keep working as they are, an issue ticket's PR still says Closes #<n> and its issue closes on merge. Tickets admitted from now on come from ${now}.`);
  }
  if (/^none\b/.test(now) && inflight.tracker.length) {
    lines.push(`${n(inflight.tracker)} in flight ${inflight.tracker.length === 1 ? 'is a' : 'are'} ${was || 'tracker'} key${inflight.tracker.length === 1 ? '' : 's'} (${inflight.tracker.join(', ')}): they keep working only while §4 Ticket key pattern still matches them, so leave it set until they finish.`);
  }
  return lines;
}

export function ticketKind(key) {
  const k = String(key ?? '');
  if (!SAFE_ID.test(k) || k.includes('..')) return { ok: false, error: `'${k}' is not usable as a ticket id (letters, digits, . _ - only; no ..)` };
  const tracker = (configValue('tracker') ?? '').trim().toLowerCase();
  const pattern = configValue('ticket-pattern');
  if (pattern && !isNone(pattern) && fullMatch(pattern, k)) return { ok: true, kind: 'tracker' };
  const others = configValues('work-id-patterns');
  if (others && !isNone(others) && others.some((p) => fullMatch(p, k))) return { ok: true, kind: 'work-id' };
  // This batch's base, worked by its conflict fix worker. A queue that cannot be read has no base.
  if (k.startsWith('base-')) {
    let b = null;
    try { b = batchBase(); } catch { /* no usable base */ }
    if (b && k === baseFixKey(b)) return { ok: true, kind: 'base' };
    // The repair of a red base the batch merges into: its batch base, or the default branch as the merge
    // driver reads it (defaultBranch, so an exported DESK_DEFAULT_BRANCH counts).
    let d = null;
    try { d = defaultBranch(); } catch { /* no usable base */ }
    if ([b, d].some((x) => x && isBaseRedKey(k, x))) return { ok: true, kind: 'base-red' };
  }
  // A merged ticket's blind audit (levers-audit.mjs), worked under `audit.<its key>`, and a cloud PR's
  // shadow review (shadow-review.mjs) under `shadow.<its key>`: both review and post nothing.
  const reviewOnly = ['audit.', 'shadow.'].find((p) => k.startsWith(p));
  if (reviewOnly) {
    const inner = ticketKind(k.slice(reviewOnly.length));
    if (inner.ok && !['audit', 'base', 'base-red'].includes(inner.kind)) return { ok: true, kind: 'audit' };
  }
  const isSlug = SLUG_KEY.test(k);
  if (/^none\b/.test(tracker)) {
    if (ticketIssue(k) != null) return { ok: true, kind: 'issue' };
    if (isSlug) return { ok: true, kind: 'slug' };
  } else if (tracker && (ticketIssue(k) != null || isSlug)) {
    // A ticket admitted while §4 Tracker was none keeps its kind once the row changes, so it finishes
    // where it started; so does an issue still open in this repo.
    if (inRepoBatch(k)) return { ok: true, kind: ticketIssue(k) != null ? 'issue' : 'slug' };
    if (ticketIssue(k) != null && issueOpen(ticketIssue(k))) return { ok: true, kind: 'issue' };
  }
  const want = [
    pattern && !isNone(pattern) ? `§4 Ticket key pattern (${pattern})` : null,
    others && !isNone(others) ? `a §4 Other work id patterns item (${others.join(' | ')})` : null,
    /^none\b/.test(tracker) ? 'issue-<n> or a lower-case kebab slug (§4 Tracker none)' : null,
    tracker && !/^none\b/.test(tracker) ? `issue-<n> or a slug already in one of this repo's batches, or issue-<n> whose GitHub issue is open (from before §4 Tracker was ${tracker})` : null,
  ].filter(Boolean);
  if (!tracker) want.push('(§4 Tracker is unset — run /desk-setup)');
  return { ok: false, error: `'${k}' is not ${want.join(', or ') || 'a ticket id this config accepts'}` };
}

// A PR taken in by queue.mjs adopt with no ticket of its own: no worker takes it. One adopted with
// --filed (`adopted_ticket`), or under a tracker key or issue-<n> (a ticket, whether or not it was
// adopted before adopt recorded --filed), takes fix and review tries on its PR's branch.
export const ticketedKind = (k) => !!k?.ok && ['tracker', 'issue'].includes(k.kind);
export function adoptedTicketless(t) {
  if (!t?.adopted || t.adopted_ticket) return false;
  return !ticketedKind(ticketKind(t.key));
}

// A ticket's PR body as desk opens it: an issue ticket's (whatever §4 Tracker says now) ends
// `Closes #<n>` so GitHub closes its issue at merge; any other ticket's is left as written.
export const ticketPrBody = (body, key) => (ticketKind(key).kind === 'issue' ? withCloses(body, key) : body);

// ---- branch names ----------------------------------------------------------------------------
// A ticket's branch is pushed by name, so a convention placeholder left in it (`<slug>`), a space,
// or anything `git check-ref-format --branch` refuses makes it unusable (git itself accepts < and >).
// -> why it is unusable, or null
export function branchProblem(name) {
  const b = String(name ?? '');
  if (!b) return 'it is empty';
  if (/[<>]/.test(b)) return 'it still holds a <placeholder>';
  if (/\s/.test(b)) return 'it holds a space';
  try { execFileSync('git', ['check-ref-format', '--branch', b], { stdio: 'ignore' }); } catch { return '`git check-ref-format --branch` refuses it'; }
  return null;
}
// A usable branch for a ticket from its key and summary: the prefix an unusable branch already had,
// else the one its issue type takes.
const BRANCH_PREFIX = { bug: 'fix', chore: 'chore' };
export function branchFor({ key, type, summary, from }) {
  const prefix = /^([a-z]+)\//.exec(String(from ?? ''))?.[1] ?? BRANCH_PREFIX[String(type ?? '').toLowerCase()] ?? 'feat';
  const words = String(summary ?? '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).slice(0, 6);
  return [`${prefix}/${key}`, ...words].join('-');
}

// ---- memory --------------------------------------------------------------------------------
// Two numbers answer two different questions; see the autopilot skill's memory section.
//   avail: is there room to START something?  Linux MemAvailable; macOS free+inactive+purgeable+speculative.
//   used:  how big has the VM / machine footprint grown?  Linux MemTotal-MemFree (counts page cache,
//          which WSL's VmmemWSL also counts); macOS total minus free pages.
const GiB = 1024 ** 3;
function linuxMeminfo() {
  try {
    const m = M.parseMeminfo(readFileSync('/proc/meminfo', 'utf8'));
    return m.MemTotal ? m : null;
  } catch { return null; }
}
function macVmStat() {
  try {
    const out = outOrNull(runOnce('vm_stat'));
    if (out == null) return null;
    const pageSize = Number(/page size of (\d+) bytes/.exec(out)?.[1] ?? 4096);
    const pages = (label) => Number(new RegExp(`${label}:\\s+(\\d+)`).exec(out)?.[1] ?? 0) * pageSize;
    return {
      free: pages('Pages free'), inactive: pages('Pages inactive'),
      speculative: pages('Pages speculative'), purgeable: pages('Pages purgeable'),
    };
  } catch { return null; }
}
export function availableGiB() {
  const stub = Number(process.env.DESK_MEM_AVAIL_GB);
  if (process.env.DESK_MEM_AVAIL_GB && stub >= 0) return stub; // tests
  const m = linuxMeminfo();
  if (m?.MemAvailable) return m.MemAvailable / GiB;
  const v = platform() === 'darwin' ? macVmStat() : null;
  if (v) return (v.free + v.inactive + v.speculative + v.purgeable) / GiB;
  return freemem() / GiB; // last resort; under-reports, which only ever delays a spawn
}
export function usedGiB() {
  const m = linuxMeminfo();
  if (m) return (m.MemTotal - m.MemFree) / GiB;
  const v = platform() === 'darwin' ? macVmStat() : null;
  if (v) return (totalmem() - v.free) / GiB;
  return (totalmem() - freemem()) / GiB;
}
export function rssGiB() {
  try { return psRows('rss=').reduce((s, r) => s + (r.rss || 0), 0) * 1024 / GiB; } catch { return NaN; }
}

// Every process, read whole from one `ps` (ps-rows.mjs psRows), memoised within a build run.
// Throws when ps cannot be read. `env` adds to ps's environment (e.g. TZ and LC_ALL for lstart).
export { parsePs };
export function psRows(columns, env = {}) {
  return readPs(columns, env, (c, e) => remember(['ps', c, e], () => runPs(c, e)));
}
// The `mem status` line, which `queue.mjs watch` prints under its table too.
export function memStatusLine() {
  return `vmmem=${usedGiB().toFixed(1)}G avail=${availableGiB().toFixed(1)}G rss=${rssGiB().toFixed(1)}G`;
}

export const memCeilingGiB = () => memoryCeiling().gb;

// The WSL page-cache reclaim (vmmem-reclaim.mjs): its machine profile rows, the machine-wide log of its
// runs, and what it reads, vmmem against the grant (MemTotal) and Linux RSS, NaN where unread.
export const reclaimSettings = () => RC.reclaimSettings(machineValue);
export const reclaimLogFile = () => RC.reclaimLogPath(HOME);
// The VM's footprint against its .wslconfig grant (MemTotal), from a /proc/meminfo reading: the one
// figure VMMEM-HIGH is judged on, by the watch (harmSample) and the pass's release (vmmemNow) alike.
const vmmemOf = (m) => ({ usedGiB: m ? (m.MemTotal - m.MemFree) / GiB : NaN, grantGiB: m ? m.MemTotal / GiB : NaN });
export const vmmemNow = () => ({ ...vmmemOf(linuxMeminfo()), rssGiB: rssGiB() });
// The Windows user's .wslconfig as a path inside WSL: DESK_WSLCONFIG where set (tests), else
// %USERPROFILE% read through cmd.exe and turned into a WSL path; null where either cannot be read.
export function wslconfigPath() {
  if (process.env.DESK_WSLCONFIG) return expandHome(process.env.DESK_WSLCONFIG);
  const win = outOrNull(spawnSync('cmd.exe', ['/c', 'echo %USERPROFILE%'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, cwd: '/' }))?.replace(/\r/g, '');
  if (!win || win.includes('%')) return null;
  const dir = outOrNull(spawnSync('wslpath', ['-u', win], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }));
  return dir ? join(dir, '.wslconfig') : null;
}
export function wslOrNot() { try { return isWSL(); } catch { return false; /* no config here: not known to be WSL */ } }

// Heavy processes (suites, typecheck, dev servers) counted by argv[0]/argv[1], never `pgrep -f`:
// a claude worker carries its briefing in argv (which mentions jest, vitest and tsc), and the
// harness's own `bash -c` wrapper carries the pattern literally, so a -f match counts both.
// Throws when ps cannot be read: an empty list would say nothing heavy is running.
export function heavyProcesses() {
  return heavyFromPs(psRows('pid=,args='), process.pid);
}
// `playwright` only as a whole name: `playwright test` is a suite, an idle `playwright-mcp` server is not.
// `procs` is psRows('pid=,args=') rows.
export function heavyFromPs(procs, selfPid) {
  const rows = [];
  for (const { pid, args } of procs) {
    if (!Number.isInteger(pid) || pid === selfPid) continue;
    const [a0 = '', a1 = '', a2 = ''] = args.split(/\s+/);
    const exe = basename(a0);
    if (['claude', 'bash', 'sh', 'zsh', 'grep', 'ps', 'awk'].includes(exe)) continue;
    // argv[2] only for `python -m <module>`, so a Python suite or server counts the same as a JS one.
    const hay = `${exe} ${basename(a1)}${/^python/.test(exe) && a1 === '-m' ? ` ${a2}` : ''}`;
    if (/jest|vitest|tsc|next-server|next dev|\bplaywright\b(?!-)|storybook|pytest|uvicorn|gunicorn/.test(hay)) rows.push({ pid, args: args.slice(0, 160) });
  }
  return rows;
}

// The sustained-high watch: `avail` under the lowest band of §3b "Spawn gate (available memory)",
// held for the window with nothing heavy running. Never vmmem, which counts page cache (macOS sits
// over any ceiling while tens of GiB are free). The band is 2 GiB (the ladder's reclaim row) unless
// the row names a lower one; the `drop to <n>` worker count is not a band.
export function sustainedBandGiB(row = configValue('spawn-gate') ?? '') {
  const bands = String(row).replace(/drop(?:\s+to)?\s*\d+/gi, '').replace(/\d+\s*(?=below)/gi, '')
    .match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return Math.min(2, ...bands);
}
// One sample in, the next state out, plus the line to print (once per episode). state: { since, fired }.
export function sustainedStep(state, { now, avail, heavy }, { band, windowMs }) {
  if (!(avail < band) || heavy > 0) return { state: { since: null, fired: false }, line: null };
  const since = state?.since ?? now;
  if (state?.fired || now - since < windowMs) return { state: { since, fired: !!state?.fired }, line: null };
  const mins = Math.round((now - since) / 60000);
  return { state: { since, fired: true }, line: `SUSTAINED-HIGH: avail=${avail.toFixed(1)}G below ${band}G for ${mins}m with nothing heavy running` };
}

// The window the harm signals are judged over, and the one the pass holds spawns for after one.
export const HARM_WINDOW_MS = 600_000;

// §3b "Swap growth that holds spawns (GB)", "tmpfs /tmp size that holds spawns (GB)" and "WSL VM
// share of its grant that holds spawns (%)": each parsed as its row's type, and a value that does not
// parse, or is not above zero, keeps its default.
export function harmThresholds(read = configValue) {
  const num = (id) => {
    const raw = read(id);
    const r = raw == null ? null : checkRow(ROW_ENTRY.get(id), [String(raw)]);
    return r && !r.errors.length && r.value > 0 ? r.value : Number(rowDefault(id));
  };
  return { swapGrowGiB: num('harm-swap-growth'), tmpfsGiB: num('harm-tmpfs'), vmmemShare: num('harm-vmmem') / 100 };
}

// The harm signals the watch also reads, which preceded real damage where the host's free memory did
// not: swap use growing by `swapGrowGiB` or more within `windowMs`, a kernel OOM kill newer than the
// watch's first reading (`oom` is each kill as oomKills reads it, { key, proc }, or its bare key;
// null when the kernel log cannot be read, undefined off Linux, where none is watched), a worker's log
// gaining a sign one of its commands ran out of memory (`workers`: [{ key, text }], the text each
// log gained since the last sample), a tmpfs /tmp holding `tmpfsGiB` or more (its contents are
// pushed to swap, which looks like a leak), a tmpfs /tmp with `inodeShare` or more of its fixed count
// of inodes used (`tmpInodes`: { used, total }): once every one is used, no file can be made there,
// and every shell on the machine, Claude Code's included, stops; and on WSL the VM's footprint at
// `vmmemShare` or more of its .wslconfig grant (`vmmem`: { usedGiB, grantGiB }), past which it can
// only swap. Each line is said once, and again only after the signal has cleared. `standing` names
// the signals still past their threshold, said or not.
// A worker's exit 137 is not harm when `stops` (readStops) records queue.mjs stop ending that worker
// within STOP_EXPLAINS_MS, since its SIGKILL leaves the same exit, unless memory was under pressure at
// the time: a fresh kernel OOM kill, swap growing, or `availGiB` under `lowAvailGiB`. A heap OOM always
// is. Where the sample can tell, each OOM line ends naming its evidence: the kernel's OOM line, or
// the memory available at the time.
//   sample { now, swapGiB, oom, workers, tmpGiB, tmpInodes, vmmem, availGiB, stops }  ->  { state, lines, standing }
export function harmStep(state, { now, swapGiB, oom, workers, tmpGiB, tmpInodes, vmmem, availGiB = null, stops = null }, { swapGrowGiB = 2, windowMs = HARM_WINDOW_MS, tmpfsGiB = 2, inodeShare = 0.8, vmmemShare = 0.9, lowAvailGiB = 2 } = {}) {
  const st = { swap: [], oomKeys: null, swapFired: false, tmpFired: false, inodesFired: false, vmmemFired: false, oomUnread: false, ...state };
  const lines = [];
  // The kernel OOM kills new on this sample.
  let fresh = [];
  // Past its threshold on this sample, whatever the latch that keeps a line from repeating says.
  const standing = [];
  if (swapGiB != null) {
    const swap = [...st.swap.filter((x) => now - x.at <= windowMs), { at: now, gib: swapGiB }];
    const low = Math.min(...swap.map((x) => x.gib));
    const grew = swapGiB - low;
    if (grew >= swapGrowGiB) standing.push('SWAP-GROWING');
    if (grew >= swapGrowGiB && !st.swapFired) lines.push(`SWAP-GROWING: swap used went from ${low.toFixed(1)}G to ${swapGiB.toFixed(1)}G, up ${grew.toFixed(1)}G in ${Math.round(windowMs / 60000)}m: hold new spawns`);
    st.swapFired = grew >= swapGrowGiB ? true : grew < swapGrowGiB / 2 ? false : st.swapFired;
    st.swap = swap;
  }
  if (oom === undefined) { /* not watched on this platform */ } else if (oom === null) {
    if (!st.oomUnread) lines.push('OOM-UNKNOWN: the kernel log cannot be read (dmesg), so OOM kills are not watched');
    st.oomUnread = true;
  } else {
    st.oomUnread = false;
    // A kill is new when its line was not in the last reading: the ring buffer dropping old kill
    // lines, even while a new kill writes them out, hides nothing. Each line is keyed by its
    // timestamp, or its whole text in a log with none (printk.time off).
    const kills = oom.map((k) => (k != null && typeof k === 'object' ? { key: String(k.key), proc: k.proc ?? null, line: k.line ?? null } : { key: String(k), proc: null, line: null }));
    if (st.oomKeys != null) {
      const was = new Set(st.oomKeys);
      fresh = kills.filter((k) => !was.has(k.key));
      const procs = fresh.map((k) => k.proc).filter(Boolean);
      const dmesg = fresh.find((k) => k.line)?.line;
      if (fresh.length) lines.push(`OOM-KILL: the kernel killed ${fresh.length} process(es) for memory${procs.length ? ` (${procs.join(', ')})` : ''}: drop to the ladder's lowest count${dmesg ? ` (dmesg: ${clip(dmesg)})` : ''}`);
    }
    st.oomKeys = kills.map((k) => k.key);
  }
  const lowAvail = Number.isFinite(availGiB) && availGiB < lowAvailGiB;
  const pressure = fresh.length > 0 || standing.includes('SWAP-GROWING') || lowAvail;
  const dmesg = fresh.find((k) => k.line)?.line;
  const evidence = dmesg ? ` (dmesg: ${clip(dmesg)})` : Number.isFinite(availGiB) ? ` (${availGiB.toFixed(1)}G available at the time${lowAvail ? `, under ${lowAvailGiB}G` : ''})` : '';
  for (const { key, text } of workers ?? []) {
    const stop = stops?.[key];
    const stopped = Number.isFinite(stop?.at) && stop.at <= now + 60_000 && now - stop.at <= STOP_EXPLAINS_MS;
    for (const sig of workerMemSignals(text)) {
      if (sig === KILLED_137 && stopped && !pressure) continue;
      lines.push(`WORKER-OOM: ${key}'s log shows ${sig}: drop to the ladder's lowest count${evidence}`);
    }
  }
  if (tmpGiB != null) {
    if (tmpGiB >= tmpfsGiB) standing.push('TMPFS-HIGH');
    if (tmpGiB >= tmpfsGiB && !st.tmpFired) lines.push(`TMPFS-HIGH: /tmp (tmpfs) holds ${tmpGiB.toFixed(1)}G, which memory pressure pushes to swap, not a leak: see what holds it (du -sh /tmp/*)`);
    st.tmpFired = tmpGiB >= tmpfsGiB ? true : tmpGiB < tmpfsGiB / 2 ? false : st.tmpFired;
  }
  if (tmpInodes?.total > 0) {
    const share = tmpInodes.used / tmpInodes.total;
    if (share >= inodeShare) standing.push('TMPFS-INODES');
    if (share >= inodeShare && !st.inodesFired) {
      lines.push(`TMPFS-INODES: /tmp (tmpfs) has used ${Math.round(share * 100)}% of its inodes (${tmpInodes.used.toLocaleString('en-US')} of ${tmpInodes.total.toLocaleString('en-US')}); once all are used no shell on this computer can start: see what holds them (du --inodes -s /tmp/* | sort -n | tail)`);
    }
    st.inodesFired = share >= inodeShare ? true : share < inodeShare * 0.75 ? false : st.inodesFired;
  }
  if (vmmem?.grantGiB > 0) {
    const share = vmmem.usedGiB / vmmem.grantGiB;
    if (share >= vmmemShare) standing.push('VMMEM-HIGH');
    if (share >= vmmemShare && !st.vmmemFired) {
      lines.push(`VMMEM-HIGH: the WSL VM holds ${vmmem.usedGiB.toFixed(1)}G of its ${vmmem.grantGiB.toFixed(1)}G .wslconfig grant (${Math.round(share * 100)}%), past which it can only swap: hold new spawns`);
    }
    st.vmmemFired = share >= vmmemShare ? true : share < vmmemShare - 0.05 ? false : st.vmmemFired;
  }
  return { state: st, lines, standing };
}

// The signs in a worker log's text that one of its commands ran out of memory: Node's fatal heap
// error opening a line of a failed tool call's output, or a failed call the Bash tool reports as
// killed by SIGKILL (exit 137, what the OOM killer sends). Only failed tool results are read, decoded,
// so a file read, a grep or the worker's own prose that quotes either is not one.
const KILLED_137 = 'a command killed with exit 137 (SIGKILL)';
export function workerMemSignals(text) {
  const failed = toolResults(text).filter((r) => r.failed).map((r) => r.text);
  return [
    ...(failed.some((t) => /^FATAL ERROR:.*JavaScript heap out of memory/m.test(t)) ? ['JavaScript heap out of memory'] : []),
    ...(failed.some((t) => /^Exit code 137\b/.test(t)) ? [KILLED_137] : []),
  ];
}
// A kernel line quoted as evidence, cut to a length a hold line can carry.
const clip = (s, n = 200) => { const t = String(s).trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

// The worker stops queue.mjs stop records, $DESK_STATE/worker-stops.json: { <key>: { at, pids } }, `at`
// the time (ms) it began ending the worker and `pids` every process of the worker it signalled. Each
// ticket keeps its latest stop; one older than a day is dropped. The memory watch reads it so the exit
// 137 the stop's SIGKILL leaves in the worker's log is not taken for an OOM kill.
export const STOPS_FILE = 'worker-stops.json';
// How long after a stop an exit 137 in that worker's log is put down to it: well past the watch's
// default 30s sample, and the stop's own grace and kill waits.
export const STOP_EXPLAINS_MS = 300_000;
export function readStops(state) {
  try { const rec = JSON.parse(readFileSync(join(state, STOPS_FILE), 'utf8')); return rec && typeof rec === 'object' && !Array.isArray(rec) ? rec : {}; } catch { return {}; }
}
export function recordStop(state, { key, at, pids }, now = Date.now()) {
  const rec = Object.fromEntries(Object.entries(readStops(state)).filter(([, s]) => Number.isFinite(s?.at) && now - s.at <= 86_400_000));
  rec[key] = { at, pids: [...pids] };
  writeJsonAtomic(join(state, STOPS_FILE), rec);
  return rec;
}

// What each worker log in `dir` gained since `seen` ({ <file>: bytes read }), in whole lines, as
// { seen, chunks: [{ key, text }] } with the key the log's ticket. The first reading (seen null)
// takes every log as read so far, so only what is written after the watch starts counts; a log that
// shrank was rewritten and is read from its start.
const LOG_TAIL_MAX = 16 * 1024 * 1024;
export function workerLogTail(dir, seen) {
  const next = {};
  const chunks = [];
  let names = [];
  try { names = readdirSync(dir).filter((f) => f.endsWith('.log')); } catch { return { seen: seen ?? {}, chunks }; }
  for (const f of names) {
    let fd = null;
    try {
      const size = statSync(join(dir, f)).size;
      let from = seen == null ? size : (seen[f] ?? 0);
      if (size < from) from = 0;
      next[f] = from;
      if (size === from) continue;
      const buf = Buffer.alloc(Math.min(size - from, LOG_TAIL_MAX));
      fd = openSync(join(dir, f), 'r');
      const n = readSync(fd, buf, 0, buf.length, from);
      const end = buf.lastIndexOf(0x0a, n - 1) + 1 || (n === LOG_TAIL_MAX ? n : 0);
      if (!end) continue;
      next[f] = from + end;
      chunks.push({ key: f.slice(0, -'.log'.length), text: buf.toString('utf8', 0, end) });
    } catch { /* gone between the listing and the read */ } finally { if (fd != null) closeSync(fd); }
  }
  return { seen: next, chunks };
}

// The harm record the watch keeps for the pass, $DESK_STATE/mem-harm.json: { <SIGNAL>: { at, line } },
// `at` the last time the signal was said or still stood (ms). OOM-UNKNOWN is not harm and is left out.
export const HARM_FILE = 'mem-harm.json';
export function harmRecord(prev, { now, lines, standing }) {
  const rec = { ...(prev ?? {}) };
  for (const line of lines) {
    const signal = /^([A-Z-]+):/.exec(line)?.[1];
    if (signal && signal !== 'OOM-UNKNOWN') rec[signal] = { at: now, line };
  }
  for (const s of standing) if (rec[s]) rec[s] = { ...rec[s], at: now };
  return rec;
}
export const writeHarmRecord = (state, rec) => writeJsonAtomic(join(state, HARM_FILE), rec);
export function readHarmRecord(state) {
  try { const rec = JSON.parse(readFileSync(join(state, HARM_FILE), 'utf8')); return rec && typeof rec === 'object' ? rec : null; } catch { return null; }
}
// The signals said or standing within `windowMs` of `now`, newest first: [{ signal, at, line }].
// A record that is missing or does not read holds nothing.
export function harmHold(state, now = Date.now(), windowMs = HARM_WINDOW_MS) {
  return Object.entries(readHarmRecord(state) ?? {}).filter(([, r]) => Number.isFinite(r?.at) && now - r.at <= windowMs && r.at <= now + 60_000)
    .map(([signal, r]) => ({ signal, at: r.at, line: String(r.line ?? signal) })).sort((a, b) => b.at - a.at);
}

// The OOM kills in a kernel log, each keyed by its timestamp in seconds since boot, or by its whole
// line where it has none: one `Out of memory: Killed process` line per kill, global or a cgroup's
// (`Memory cgroup out of memory: …`); the `oom-kill:` summary beside a global one is not counted.
// `proc` names the killed process, `<name> (pid <pid>)`, or null where the line does not; `line` is the
// kernel's line itself, the evidence a hold names.
export const oomKills = (dmesg) => String(dmesg).split('\n').filter((l) => /out of memory: Killed process/i.test(l))
  .map((l) => {
    const m = /^\[\s*(\d+(?:\.\d+)?)\]/.exec(l);
    const p = /Killed process (\d+) \(([^)]*)\)/i.exec(l);
    return { key: m ? Number(m[1]) : l.trim(), proc: p ? `${p[2]} (pid ${p[1]})` : null, line: l.trim() };
  });

// What harmStep reads on this computer: swap from /proc/meminfo, OOM-killer lines from dmesg, /tmp
// when it is a tmpfs, and on WSL the VM's footprint against MemTotal, which is its .wslconfig grant.
// Each is null where it cannot be read; off Linux none is read (oom undefined).
export function harmSample() {
  // Off Linux there is no swap figure, kernel log or tmpfs to read: nothing is watched, and nothing said.
  if (platform() !== 'linux') return { swapGiB: null, oom: undefined, tmpGiB: null, tmpInodes: null, vmmem: null };
  const m = linuxMeminfo();
  const swapGiB = m?.SwapTotal != null && m?.SwapFree != null ? (m.SwapTotal - m.SwapFree) / GiB : null;
  const vmmem = m && wslOrNot() ? vmmemOf(m) : null;
  let oom = null;
  try {
    const out = execFileSync('dmesg', [], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000, maxBuffer: 64 * 1024 * 1024 });
    oom = oomKills(out);
  } catch { /* dmesg_restrict, or no dmesg */ }
  const { gib: tmpGiB, inodes: tmpInodes } = tmpfsUsage();
  return { swapGiB, oom, tmpGiB, tmpInodes, vmmem };
}

// What a tmpfs /tmp holds: { gib, inodes: { used, total } }, each null where /tmp is no tmpfs or
// cannot be read.
export function tmpfsUsage() {
  try {
    const tmpfs = readFileSync('/proc/mounts', 'utf8').split('\n').some((l) => { const f = l.split(' '); return f[1] === '/tmp' && f[2] === 'tmpfs'; });
    if (tmpfs) {
      const st = statfsSync('/tmp');
      return { gib: ((st.blocks - st.bfree) * st.bsize) / GiB, inodes: { used: st.files - st.ffree, total: st.files } };
    }
  } catch { /* not Linux */ }
  return { gib: null, inodes: null };
}

// ---- misc ----------------------------------------------------------------------------------
export const uuid = () => randomUUID();

// Probe by connecting, which works the same on Linux and macOS and needs no ss/lsof.
export function portInUse(port, timeoutMs = 400) {
  const probe = (host) => new Promise((res) => {
    const s = net.connect({ port, host });
    const done = (v) => { s.destroy(); res(v); };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then((r) => r.some(Boolean));
}

// ---- the session's permission mode ---------------------------------------------------------
// A `permissions.defaultMode` of `dontAsk` refuses AskUserQuestion and Monitor, which an
// orchestrator (and /desk-setup's interview) cannot work without. Workers are unaffected: they run
// with `--setting-sources ""` and their own settings file. The files are read in Claude Code's
// precedence order, highest first, so the first one that sets it is the mode a session starts in.
export const DONTASK_WARNING = 'defaultMode is dontAsk: the orchestrator cannot ask questions or run monitors';

export function defaultModeIn(root, home = HOME) {
  const files = [
    ...(root ? [join(root, '.claude', 'settings.local.json'), join(root, '.claude', 'settings.json')] : []),
    join(home, '.claude', 'settings.json'),
  ];
  for (const file of files) {
    let mode;
    try { mode = JSON.parse(readFileSync(file, 'utf8'))?.permissions?.defaultMode; }
    catch { continue; } // missing or unreadable: Claude Code skips it too
    if (typeof mode === 'string' && mode) return { mode, file };
  }
  return { mode: null, file: null };
}

export const sessionDefaultMode = () => defaultModeIn(git(currentRepo().dir, 'rev-parse', '--show-toplevel') || null);

// ---- config drift --------------------------------------------------------------------------
// What a repo's config has fallen behind on: rows the template has that the file lacks, rows set to
// `ask` that a batch with nobody watching can only park on, and a settings file that starts sessions
// in dontAsk. /desk-setup shows it on a re-run; `desk-env drift --all` checks every repo.
// The checkout's own template wins, so a run from the checkout reads the template it ships with.
export function templatePath() {
  if (process.env.DESK_CONFIG_TEMPLATE) return expandHome(process.env.DESK_CONFIG_TEMPLATE);
  const sibling = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'desk-config.md');
  return existsSync(sibling) ? sibling : join(skillsDir(), 'desk-setup', 'references', 'desk-config.template.md');
}

// `ask` on these rows is a park in an unattended batch: there is nobody to ask.
export const STALLING_ROWS = Object.freeze({
  'git-push': 'every worker parks before it pushes',
  'pr-open': 'every worker parks before it opens its PR',
  'pr-self-review-comment': 'every worker parks before it posts its review',
  'pr-ready': 'worker PRs stay drafts, so nothing merges without you',
  'pr-merge-green': 'green PRs wait for you to merge them',
  'autopilot-merge': 'the merge driver does not merge green PRs, so they wait for you',
});
// Unprotected, nothing on GitHub stops a red merge, so these stay recommended at `ask` (desk-setup §2).
const MERGE_ROWS = new Set(['pr-merge-green', 'autopilot-merge']);

// §3 grants that do anything only where a GitHub repository setting is on: the setting's field in
// GET repos/<owner>/<name>, and its name in GitHub's settings.
export const GITHUB_GRANTS = Object.freeze({
  'pr-auto-merge': { field: 'allow_auto_merge', setting: 'auto-merge' },
});
// Each GITHUB_GRANTS row at yes or ask while GitHub has its setting off: -> [{ key, value, setting, field, repo }].
// `read(repo)` returns GET repos/<repo>, or null where it cannot be read (no gh, no access), which
// reads as unknown, not off. It is called only for a row at yes or ask, and once.
export function githubGrantDrift(parsed, read) {
  const s3 = parsed.sections?.['3']?.byKey ?? {};
  let repo = null;
  try { repo = configValueIn(parsed, 'gh-repo'); } catch { /* unset or unreadable */ }
  if (unset(repo) || isNone(repo)) return [];
  const out = [];
  let settings;
  for (const [key, { field, setting }] of Object.entries(GITHUB_GRANTS)) {
    const v = s3[norm(key)]?.value;
    const value = unset(v) ? 'no' : permValue(key, v);
    if (value !== 'yes' && value !== 'ask') continue;
    if (settings === undefined) { try { settings = read(repo) ?? null; } catch { settings = null; } }
    if (settings?.[field] === false) out.push({ key, value, setting, field, repo });
  }
  return out;
}
// GET repos/<repo> through gh, or null where gh cannot read it.
export function ghRepoSettings(repo) {
  try { return JSON.parse(execFileSync('gh', ['api', `repos/${repo}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 })); } catch { return null; }
}

// ---- a gateway test key's provider-side budget ------------------------------------------------
// The second line behind desk's spend ledger: the AI Gateway's own per-key budget. A repo whose spend
// source (spend-check.mjs sources.json) names a gateway key is checked: drift warns where the key has
// no active budget, or one that would allow more than the repo's monthly budget in a calendar month.
// The most refreshes of each period one calendar month can hold: a 31-day month starting on a Sunday
// touches six weeks (from Monday 00:00 UTC), and a budget that never resets is spent once.
export const BUDGET_PERIODS_PER_MONTH = Object.freeze({ daily: 31, weekly: 6, monthly: 1, none: 1 });
export const GATEWAY_BUDGETS = 'https://api.vercel.com/ai-gateway/budgets/list';
const BUDGET_PAGES = 20;

// The budgets in one page of GET /ai-gateway/budgets/list, checked field by field: -> { budgets:
// [{ scopeType, scopeId, limitAmount (dollars), refreshPeriod, active, archived }], nextCursor }. Throws
// naming what was unexpected rather than reading a malformed budget as none.
export function parseBudgetList(body) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.budgets)) throw new Error('unexpected gateway budget list: no budgets');
  const budgets = body.budgets.map((b) => {
    const limit = typeof b?.limitAmount === 'string' && /^\d+(\.\d+)?$/.test(b.limitAmount) ? Number(b.limitAmount) : b?.limitAmount;
    if (typeof b?.scopeType !== 'string' || typeof b?.scopeId !== 'string') throw new Error('unexpected gateway budget list: a budget without its scope');
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) throw new Error('unexpected gateway budget list: a budget without a limitAmount');
    if (!Object.hasOwn(BUDGET_PERIODS_PER_MONTH, b.refreshPeriod)) throw new Error(`unexpected gateway budget list: refreshPeriod ${JSON.stringify(b.refreshPeriod)}`);
    if (typeof b.active !== 'boolean' || typeof b.archived !== 'boolean') throw new Error('unexpected gateway budget list: a budget without active and archived');
    return { scopeType: b.scopeType, scopeId: b.scopeId, limitAmount: limit, refreshPeriod: b.refreshPeriod, active: b.active, archived: b.archived };
  });
  return { budgets, nextCursor: typeof body.nextCursor === 'string' && body.nextCursor ? body.nextCursor : null };
}

// The api-key budgets of gateway source `source` ({ teamId, tokenSecret }), read with a Vercel access
// token resolved from AWS Secrets Manager (`tokenSecret`, its id) as the check runs: no file holds it,
// and no error names it. -> budgets; throws with the reason.
/**
 * @param {{ teamId?: string, tokenSecret?: string }} source
 * @param {{ fetch?: typeof globalThis.fetch, resolveSecret?: (id: string) => { value?: string, error?: string } }} [opts]
 */
export async function listGatewayBudgets(source, { fetch = globalThis.fetch, resolveSecret } = {}) {
  if (!source?.tokenSecret) throw new Error('its gateway source names no tokenSecret (the Secrets Manager id of a Vercel access token)');
  const resolve = resolveSecret ?? (await import('./host-actions.mjs')).awsSecret;
  const got = resolve(String(source.tokenSecret));
  if (!got?.value) throw new Error(`the Vercel token ${source.tokenSecret} could not be resolved: ${got?.error ?? 'no value'}`);
  const out = [];
  let cursor = null;
  for (let page = 0; page < BUDGET_PAGES; page++) {
    const q = new URLSearchParams({ scopeType: 'api-key', includeDefaultCovered: 'true', limit: '200', ...(source.teamId ? { teamId: String(source.teamId) } : {}), ...(cursor ? { cursor } : {}) });
    let res;
    try { res = await fetch(`${GATEWAY_BUDGETS}?${q}`, { headers: { Authorization: `Bearer ${got.value}` }, signal: AbortSignal.timeout(30_000) }); } catch (e) {
      throw new Error(`the gateway budget list could not be fetched: ${e?.cause?.code ?? e?.name ?? 'error'}`);
    }
    if (!res.ok) throw new Error(`the gateway budget list answered HTTP ${res.status}`);
    let body;
    try { body = await res.json(); } catch { throw new Error('unexpected gateway budget list: not JSON'); }
    const p = parseBudgetList(body);
    out.push(...p.budgets);
    if (!p.nextCursor) return out;
    cursor = p.nextCursor;
  }
  throw new Error(`the gateway budget list ran past ${BUDGET_PAGES} pages`);
}

// The doctor's budget findings for `repo` (as the spend rows name it) with gateway source `source`
// ({ apiKeyId, … }), against `monthlyCents`, its monthly budget: [] when its key's budget allows no more
// than that in a month, else [{ repo, kind: 'none' | 'over' | 'unread', … }]. `list(source)` returns the
// key budgets (listGatewayBudgets, or a test's stub). No source, no finding.
export async function gatewayBudgetDrift({ repo, source, monthlyCents, list = listGatewayBudgets }) {
  if (!source) return [];
  if (!source.apiKeyId) return [{ repo, kind: 'unread', why: 'its gateway source names no apiKeyId' }];
  let budgets;
  try { budgets = await list(source); } catch (e) { return [{ repo, kind: 'unread', key: source.apiKeyId, why: e.message }]; }
  const id = String(source.apiKeyId).replace(/^api_key_id_/, '');
  const mine = budgets.filter((b) => b.scopeType === 'api-key' && b.scopeId === id && b.active && !b.archived);
  if (!mine.length) return [{ repo, kind: 'none', key: source.apiKeyId, monthlyCents }];
  // Several budgets on one key: the tightest one stops spend first.
  const allow = mine.map((b) => ({ ...b, monthCents: Math.round(b.limitAmount * 100) * BUDGET_PERIODS_PER_MONTH[b.refreshPeriod] }))
    .sort((a, b) => a.monthCents - b.monthCents)[0];
  return allow.monthCents > monthlyCents ? [{ repo, kind: 'over', key: source.apiKeyId, monthlyCents, budget: allow }] : [];
}
export function budgetLine(b) {
  if (b.kind === 'unread') return `BUDGET   ${b.repo}'s gateway test key${b.key ? ` ${b.key}` : ''} has an unverified provider-side budget: ${b.why}`;
  if (b.kind === 'none') return `BUDGET   ${b.repo}'s gateway test key ${b.key} has no provider-side budget, so only desk's ledger stops its spend: set one that allows at most ${dollars(b.monthlyCents)} a month`;
  const { limitAmount, refreshPeriod, monthCents } = b.budget;
  return `BUDGET   ${b.repo}'s gateway test key ${b.key} has a ${refreshPeriod} budget of ${dollars(Math.round(limitAmount * 100))}, which allows up to ${dollars(monthCents)} in a month, over its monthly budget of ${dollars(b.monthlyCents)}: lower it`;
}
// The budget findings of the repo `parsed` configures, from the spend sources on this computer.
export async function repoBudgetDrift(parsed) {
  let repo = null;
  try { repo = configValueIn(parsed, 'gh-repo'); } catch { /* unset or unreadable */ }
  if (unset(repo) || isNone(repo)) return [];
  const name = spendRepoName(repo);
  let sources;
  try { sources = readSources(sourcesFile()); } catch (e) { return [{ repo: name, kind: 'unread', why: `${sourcesFile()} could not be read: ${e.message}` }]; }
  return gatewayBudgetDrift({ repo: name, source: sources[name]?.gateway, monthlyCents: spendRow(name).monthly });
}

// The asks a §3 row's setting brings, as `drift --rows` lists them: yes, no and never ask nothing;
// ask asks on each use, which with autopilot-workers yes stalls the worker that reached it; stop
// writes the case up and waits on each use; branch-delete's merged deletes merged branches unasked.
export function askVolume(value, workers) {
  if (value === 'ask') return `one ask per use${workers ? ', each one stalling a worker until you answer' : ''}`;
  if (value === 'stop') return 'one stop per use: desk writes it up and waits for you';
  if (value === 'yes') return 'no asks: done without asking';
  if (value === 'merged') return 'no asks: done without asking, for merged branches only';
  return value === 'unset' ? 'no asks: reads as no, so never done' : 'no asks: never done';
}
// Each §3 row the config has, in file order, with its expected asks: -> [{ key, value, volume }]. A
// blank or TODO row is `unset`; a row whose value is not a permission (Worker permission mode) is left out.
export function askRows(parsed) {
  const s3 = parsed.sections?.['3']?.byKey ?? {};
  const workers = /^yes\b/i.test(String(s3['autopilot-workers']?.value ?? '').trim());
  const out = [];
  for (const [key, { value: v }] of Object.entries(s3)) {
    const value = unset(v) ? 'unset' : permMatch(key, v);
    if (value) out.push({ key, value, volume: askVolume(value, workers) });
  }
  return out;
}
export const askLines = (rows) => rows.map((r) => `ASKS     §3 ${r.key} ${r.value}: ${r.volume}`);

// -> { missing: [{section, label}], stalls: [{key, reason}], unlisted, invalid, conflicts, noDev, weight, dontAsk: file | null }
// A row's items for drift's own checks, or null where configValuesIn refuses the row (`none` beside
// other items): invalidRows names that row INVALID, so drift reports it and goes on to the next repo.
function driftValues(parsed, id) {
  try { return configValuesIn(parsed, id); } catch (e) { if (e instanceof DeskConfigError) return null; throw e; }
}

// A worker session's start-up use, per window: the median share of the window its context held at the
// handoff hook's first check (the `start` its state in `stateDir` stamps), over the last
// STARTUP_SESSIONS sessions run in the repo's primary root or under its worktrees directory.
const STARTUP_SESSIONS = 10;
export function startupShares(stateDir, root, worktrees) {
  let files = [];
  try { files = readdirSync(stateDir).filter((f) => f.endsWith('.json')); } catch { return []; }
  const by = new Map();
  for (const f of files) {
    let s = null;
    try { s = JSON.parse(readFileSync(join(stateDir, f), 'utf8'))?.start; } catch { continue; }
    const used = Number(s?.used);
    const window = Number(s?.window);
    const at = String(s?.root ?? '');
    if (!(used > 0 && window > 0) || !(at === root || (worktrees && at.startsWith(`${worktrees}/`)))) continue;
    if (!by.has(window)) by.set(window, []);
    by.get(window).push({ share: (100 * used) / window, at: Number(s.at) || 0 });
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([window, list]) => {
    const last = list.sort((a, b) => b.at - a.at).slice(0, STARTUP_SESSIONS).map((x) => x.share);
    return { window, n: last.length, median: quantile(last, 0.5) };
  });
}

// §2 handoff rows a fresh session's measured start-up use already reaches, read as the hook reads
// them (45 unset; the 1M row unset is the first row's value; 0 is off): -> [{ row, pct, window, share, n }].
export function startupDrift(parsed, root, stateDir = join(deskHome(), 'handoff')) {
  if (!root) return [];
  const row = (id, fallback) => {
    let v = '';
    try { v = String(configValueIn(parsed, id) ?? '').trim().replace(/%$/, ''); } catch { /* unreadable: the default */ }
    const n = Number(v);
    return v !== '' && n >= 0 && n < 100 ? n : fallback;
  };
  const pct = row('handoff-pct', 45);
  const pct1m = row('handoff-pct-1m', pct);
  let worktrees = null;
  try { worktrees = expandHome(configValueIn(parsed, 'worktrees-dir') ?? '').replace(/\/+$/, '') || null; } catch { /* unset */ }
  worktrees ??= `${root}-worktrees`;
  return startupShares(stateDir, root, worktrees).flatMap(({ window, n, median }) => {
    const p = window >= 1_000_000 ? pct1m : pct;
    return p > 0 && median >= p ? [{ row: window >= 1_000_000 ? 'Handoff at context % on a 1M window' : 'Handoff at context %', pct: p, window, share: median, n }] : [];
  });
}

// What a §3 standing row (standing.mjs) the config lacks keeps desk doing: its class's answer from the
// rows it reads while unset, the older rows or, for a production class, `ask`. -> { value, restates, why },
// null for any other row. `restates` where writing `value` changes nothing desk does: every answer but
// merge's `ask`, which while unset still merges a batch approved at Stage 3 and at the row merges none
// (mergeGrant), so `tap`, which merges what the batch's one item approves, is the nearest and is the
// person's to take.
export function standingKeep(id, parsed) {
  const cls = Object.keys(STANDING_CLASSES).find((c) => STANDING_CLASSES[c].row === id);
  if (!cls) return null;
  const a = standingAnswer(cls, parsed);
  if (cls === 'merge' && a.answer === 'ask') return { value: 'tap', restates: false,
    why: `${a.why}, so desk merges a batch's green PRs only once you approve the batch at Stage 3; tap keeps that as one item per batch, pinned to the heads it shows` };
  return { value: a.answer, restates: true, why: a.why };
}

// A MISSING standing row's line: the value that keeps what desk does now first, the template's after it.
const keepText = (k) => `; recommended ${k.value}, which keeps what desk does now (${k.why})${k.template && k.template !== k.value ? `; the template's ${k.template} is the alternative` : ''}`;

export function configDrift({ config, template = templatePath(), root = null, home = HOME }) {
  if (!existsSync(template)) throw new DeskConfigError(`desk-env drift: no template at ${template}: run ./install.sh, or set DESK_CONFIG_TEMPLATE`);
  const parsed = parseConfigFile(config);
  const have = new Set(parsed.rows.map((r) => `${r.section}\t${r.id}`));
  const tRows = tableRows(readFileSync(template, 'utf8'));
  const missing = parseConfigFile(template).rows.filter((r) => !have.has(`${r.section}\t${r.id}`))
    .map(({ section, byKey, label, id }) => {
      const keep = section === '3' ? standingKeep(id, parsed) : null;
      if (!keep) return { section, label: byKey ? label : `"${label}"` };
      const t = tRows.find((r) => r.section === '3' && r.id === id);
      const cell = (name) => (t?.cells[t.header.indexOf(name)] ?? '').trim();
      return { section, label, keep: { ...keep, template: cellItems(cell('recommended'))[0] ?? null,
        what: cell('capability').replace(/\s*\([^()]*\)\s*$/, '').replace(/`/g, '') } };
    });
  const perm = (key) => parsed.sections['3']?.byKey[key]?.value?.trim().toLowerCase() ?? '';
  const stalls = [];
  if (/^yes\b/.test(perm('autopilot-workers'))) {
    const unprotected = isNone(configValueIn(parsed, 'branch-protection') ?? '');
    for (const [key, reason] of Object.entries(STALLING_ROWS)) {
      if (unprotected && MERGE_ROWS.has(key)) continue;
      if (/^ask\b/.test(perm(key))) stalls.push({ key, reason });
    }
  }
  const { mode, file } = defaultModeIn(root, home);
  // Command items a worker's settings cannot allow: every worker is refused them.
  const unlisted = [];
  for (const id of [...WORKER_COMMAND_IDS, 'worker-measure-cmds']) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const why = commandItemProblem(parseCommandItem(item).cmd);
      if (why) unlisted.push({ row: CONFIG_ROWS[id].row, item, why });
    }
  }
  // With §3 worker-local-services yes, a §4 Local services item the service-port type cannot read, which
  // worker-settings therefore does not allow-list.
  const services = driftValues(parsed, 'local-services');
  if (/^yes\b/.test(perm('worker-local-services')) && services && !isNone(services)) {
    for (const item of services) {
      if (parseServicePort(item).error) unlisted.push({ row: CONFIG_ROWS['local-services'].row, item, why: `is not ${SERVICE_PORT_FORM}` });
    }
  }
  // §4 Suite weight set in both places and disagreeing: the committed value wins, so the row is stale.
  const w = suiteWeightIn(parsed, root);
  const weight = w.committed && w.row != null && w.row !== w.committed.value ? { row: w.row, committed: w.committed.value, file: w.committed.file } : null;
  return { missing, stalls, unlisted, invalid: invalidRows(parsed), conflicts: forcedConflicts(parsed), noDev: root ? devServerGaps(parsed, root) : [], unbound: unboundRuns(parsed, root), weight,
    startup: startupDrift(parsed, root), dontAsk: mode === 'dontAsk' ? file : null, noCap: root ? noCapRuns(parsed, root) : [] };
}

// §4 Unit tests items whose run takes the JEST_WORKER_CAP fallback (run-bounds.mjs bound's `env`)
// where the variable cannot reach Jest (jest-cap-reach.mjs capReach): -> [{ row, item, why, drop }],
// one per file to change.
export function noCapRuns(parsed, root) {
  const values = driftValues(parsed, 'test-cmd');
  if (!values || isNone(values)) return [];
  const out = [];
  for (const item of values) {
    const { dir, cmd } = parseCommandItem(item);
    const ws = cmd.trim().split(/\s+/).filter(Boolean);
    const cwd = join(root, dir);
    const r = boundRun(ws, { jest: 4, turbo: 1 }, { cwd });
    if (!r.env) continue;
    for (const drop of capReach(r.words, { cwd, root })) out.push({ row: CONFIG_ROWS['test-cmd'].row, item, why: r.why, drop });
  }
  return out;
}

// §4 Unit tests and Typecheck items that start Jest with no worker cap or `turbo run` with no
// --concurrency (run-bounds.mjs unbounded), each with its bounded form at the test cap and the
// profile's turbo-concurrency: -> [{ row, item, why, bounded }].
export function unboundRuns(parsed, root) {
  const n = (v) => (/^\d+$/.test(String(v ?? '').trim()) && Number(v) >= 1 ? Number(v) : null);
  let jest = null;
  try { jest = n(configValueIn(parsed, 'test-cap')); } catch { /* unset */ }
  const limits = { jest: jest ?? undefined, turbo: n(machineValue('turbo-concurrency')) ?? undefined };
  const out = [];
  for (const id of ['test-cmd', 'typecheck-cmd']) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const { dir, cmd } = parseCommandItem(item);
      const u = unboundedRun(cmd, { root, dir, limits });
      if (u) out.push({ row: CONFIG_ROWS[id].row, item, why: u.why, bounded: `${dir === '.' ? '' : `${dir}: `}${u.bounded}` });
    }
  }
  return out;
}

// The rows another row settles (the schema's forced rules), as the config file has the settling rows:
// -> forcedRows' list. A settling row drift names INVALID settles nothing here.
export const forcedIn = (parsed) => forcedRows((id) => driftValues(parsed, id));
// Each set row that contradicts the value a forced rule settles it to: -> [{ ...forced row, set }].
export function forcedConflicts(parsed) {
  return forcedIn(parsed).flatMap((f) => {
    const set = PERMISSION_KEYS[f.id] ? permissionOrUnset(f.id, parsed) : repoValueIn(parsed, f.id, DECLARED_ROWS);
    return set == null || set.toLowerCase() === f.value ? [] : [{ ...f, set }];
  });
}
const conflictLine = (c) => `CONFLICT §${c.section} ${c.label} is ${c.set}, but §${c.by.section} ${c.by.label} is ${c.by.value}, which settles it ${c.value}: ${c.reason}`;
// A `desk-env forced` line: the row, the value it is settled to, and why.
export const forcedLine = (f) => `FORCED   §${f.section} ${f.label} ${f.value}: §${f.by.section} ${f.by.label} is ${f.by.value}, so ${f.reason}`;

// Every set row of the config file whose items do not fit the type the schema declares for it, as the
// file has it (no machine fallback or override): -> [{ section, label, item, error, fatal }].
export function invalidRows(parsed) {
  const out = [];
  for (const e of ROWS) {
    let items;
    if (e.kind === 'perm') {
      const raw = parsed.sections['3']?.byKey[norm(e.label)]?.value;
      items = unset(raw) ? null : [raw];
    } else if (e.kind === 'table') {
      items = tableItemsIn(parsed, e.id);
    } else {
      const row = parsed.sections[e.section]?.byName[norm(e.label)];
      items = !row || unset(row.value) ? null : row.items.filter((x) => !unset(x));
    }
    if (!items?.length) continue;
    for (const { item, error, fatal } of checkRow(e, items).errors) out.push({ section: e.section, label: e.label, item, error, fatal });
  }
  return out;
}

// An INVALID line: the row, then the reader's own words where they already name the row, else the item.
export const invalidLine = ({ section, label, item, error }) => {
  const own = error.replace(/^desk(-env)?: /, '');
  const head = `config §${section} "${label}" `;
  if (own.startsWith(head)) return `INVALID  §${section} ${label} ${own.slice(head.length)}`;
  return `INVALID  §${section} ${label}${item != null && !own.includes(item) ? ` item "${item}"` : ''}: ${own}`;
};

// App directories the other §4 command rows name, whose package.json has a `dev` script, that §4 Dev
// server has no item for: a worker on a ticket there is refused that app's dev server. A Dev server
// item's own directory serves it, and so does a `--filter`/`-F` naming its package or path. The root
// is never a gap: its `dev` script runs the workspace, not a second app.
// -> [{ dir, rows: [row name] }]. None while the Dev server row is unset or `none`.
export function devServerGaps(parsed, root) {
  const dev = driftValues(parsed, 'dev-cmd');
  if (!dev || isNone(dev)) return [];
  const served = devServed(dev);
  const pkg = (dir) => readPackage(root, dir);
  const named = new Map();
  for (const id of WORKER_COMMAND_IDS.filter((x) => x !== 'dev-cmd')) {
    const values = driftValues(parsed, id);
    if (!values || isNone(values)) continue;
    for (const item of values) {
      const { dir } = parseCommandItem(item);
      if (dir === '.' || served.has(dir)) continue;
      if (!named.has(dir)) named.set(dir, []);
      if (!named.get(dir).includes(CONFIG_ROWS[id].row)) named.get(dir).push(CONFIG_ROWS[id].row);
    }
  }
  return [...named]
    .map(([dir, rows]) => ({ dir, rows, p: pkg(dir) }))
    .filter(({ p }) => p?.scripts?.dev && !served.has(p.name))
    .map(({ dir, rows }) => ({ dir, rows }));
}

// The directories and package names §4 Dev server items serve: each item's own directory, and any
// `--filter`/`-F` it passes.
function devServed(items) {
  const served = new Set();
  for (const item of items) {
    const { dir, cmd } = parseCommandItem(item);
    served.add(dir);
    for (const m of cmd.matchAll(/(?:--filter[=\s]|-F\s)\s*['"]?([^\s'"]+)/g)) served.add(m[1].replace(/^\.\//, '').replace(/\/+$/, ''));
  }
  return served;
}
const readPackage = (root, dir) => { try { return JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')); } catch { return null; } };

// Every §4 row one app needs before a worker can run it for screenshots, that the config lacks for
// it, each with the value to add: a Dev server item where its package.json has a dev script, and the
// `.env*` files its directory holds in the primary checkout (`root`) where Env files names none under
// it, and a Test sign-in item. A row unset is drift's MISSING, and `none` is a decision: neither is a
// gap here, except the Test sign-in row unset.
// -> [{ row, dir, value: [item], have?: [file] }]
// An app directory as config items name it (`./apps/web/` -> `apps/web`, the root `.`), and whether a
// §4 Env files item sits under it: both appSetupGaps and appPermissionGaps read an app's env files.
const appDirOf = (dir) => String(dir).replace(/^(\.\/)+/, '').replace(/\/+$/, '') || '.';
const envFileUnder = (app, f) => (app === '.' ? !f.includes('/') : f.startsWith(`${app}/`));

export function appSetupGaps(parsed, root, dir) {
  const app = appDirOf(dir);
  const gaps = [];
  const dev = configValuesIn(parsed, 'dev-cmd');
  const p = readPackage(root, app);
  if (dev && !isNone(dev) && p?.scripts?.dev && !devServed(dev).has(app) && !devServed(dev).has(p.name)) {
    const pm = configValuesIn(parsed, 'package-manager');
    gaps.push({ row: 'Dev server', dir: app, value: [`${app === '.' ? '' : `${app}: `}${TS.packageManager(root, pm && !isNone(pm) ? pm[0] : null)} run dev`] });
  }
  const env = configValuesIn(parsed, 'env-files');
  if (env && !isNone(env) && !env.some((f) => envFileUnder(app, f))) {
    let have = [];
    try { have = readdirSync(join(root, app), { withFileTypes: true }).filter((e) => e.isFile() && /^\.env/.test(e.name) && !/\.(example|sample|template|dist)$/.test(e.name)).map((e) => e.name).sort(); } catch { /* no such directory */ }
    if (have.length) gaps.push({ row: 'Env files', dir: app, value: have.map((f) => (app === '.' ? f : `${app}/${f}`)), have });
  }
  // An app with a Dev server item, or one just proposed, needs a user to sign in as. Unlike the rows
  // above, an unset Test sign-in row is a gap here: only the person can name the user.
  const runs = gaps.some((g) => g.row === 'Dev server') || (dev && !isNone(dev) && (devServed(dev).has(app) || (p?.name && devServed(dev).has(p.name))));
  const signin = configValuesIn(parsed, 'test-signin');
  if (runs && !(signin && isNone(signin)) && !(signin ?? []).some((x) => parseCommandItem(x).dir === app)) {
    gaps.push({ row: 'Test sign-in', dir: app, value: [`${app === '.' ? '' : `${app}: `}${SIGNIN_PLACEHOLDER}`] });
  }
  return gaps;
}
const SIGNIN_PLACEHOLDER = '<email of an existing development user who holds the app\'s grant>';

// Clerk on a development instance, shared by drift's permission check and desk-pr's sign-in capture
// recipe (screenshot-surfaces.md), which imports these so both read an env file the same way.
// clerkSecretKeyIn: the CLERK_SECRET_KEY an env file's text sets (`export`, quotes and a trailing
// comment allowed), or null where it sets none. isClerkDevKey: a development key, `sk_test_` and key
// characters only, so no control character reaches a request header or an error message.
// clerkUsersByEmail: Clerk's users with that email; a refusal throws with its `status`.
export const clerkSecretKeyIn = (text) => /^[ \t]*(?:export[ \t]+)?CLERK_SECRET_KEY[ \t]*=[ \t]*["']?([^"'\s#]*)/m.exec(text)?.[1] ?? null;
export const isClerkDevKey = (key) => /^sk_test_[A-Za-z0-9_-]+$/.test(key ?? '');
export async function clerkUsersByEmail(key, email, { fetch = globalThis.fetch } = {}) {
  const r = await fetch(`https://api.clerk.com/v1/users?email_address=${encodeURIComponent(email)}`, {
    headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw Object.assign(new Error(`Clerk answered ${r.status}`), { status: r.status });
  return r.json();
}

// The §4 Test sign-in permissions one app names that its §4 Test sign-in user lacks in Clerk, read
// with the CLERK_SECRET_KEY of the app's first §4 Env files item in the primary checkout (`root`) that
// holds one, a development key (`sk_test_`) only. An app naming no permissions, or with no Test sign-in
// item, is no finding and makes no Clerk call. `fetch` is the one Clerk is called through.
// -> [{ row: 'Test sign-in permissions', dir, email, need, lacks: [perm] } | { …, unread: why }]
export async function appPermissionGaps(parsed, root, dir, { fetch = globalThis.fetch } = {}) {
  const app = appDirOf(dir);
  const named = configValuesIn(parsed, 'test-signin-permissions');
  if (!named || isNone(named)) return [];
  const need = [...new Set(named.map(signinPermissionsOf).filter((x) => x && appDirOf(x.dir) === app).flatMap((x) => x.perms))];
  const signin = configValuesIn(parsed, 'test-signin');
  const email = !need.length || !signin || isNone(signin) ? null : signin.map(testSigninOf).find((x) => x && appDirOf(x.dir) === app)?.email;
  if (!email) return [];
  const gap = (more) => [{ row: 'Test sign-in permissions', dir: app, email, need, ...more }];
  const env = configValuesIn(parsed, 'env-files');
  let envFile = null, key = null;
  for (const f of env && !isNone(env) ? env.filter((f) => envFileUnder(app, f)) : []) {
    let text = '';
    try { text = readFileSync(join(root, f), 'utf8'); } catch { continue; }
    key = clerkSecretKeyIn(text);
    if (key != null) { envFile = f; break; }
  }
  if (!envFile) return gap({ unread: `no §4 Env files item under ${app} holds a CLERK_SECRET_KEY in the primary checkout` });
  if (!isClerkDevKey(key)) return gap({ unread: `${envFile}'s CLERK_SECRET_KEY is not a development instance's (sk_test_), so desk read nothing` });
  let users;
  try { users = await clerkUsersByEmail(key, email, { fetch }); } catch (e) {
    return gap({ unread: e?.status ? e.message : `Clerk could not be reached: ${String(e?.message ?? e).split('\n')[0]}` });
  }
  if (!Array.isArray(users) || !users.length) return gap({ unread: 'Clerk has no user with that email' });
  // `services` absent holds nothing; a list of names, or an object of flags, holds the names set. Any
  // other shape is one desk cannot read, so it is PERMREAD, never a false "lacks".
  const services = users[0]?.public_metadata?.services;
  const isFlags = services != null && typeof services === 'object' && !Array.isArray(services);
  if (services != null && !(Array.isArray(services) && services.every((s) => typeof s === 'string')) && !isFlags) {
    return gap({ unread: 'its public_metadata.services is neither a list of names nor an object of flags' });
  }
  const held = new Set(services == null ? [] : isFlags ? Object.keys(services).filter((k) => services[k]) : services);
  const lacks = need.filter((p) => !held.has(p));
  return lacks.length ? gap({ lacks }) : [];
}

export function appGapLines(gaps, dir) {
  const spans = (xs) => xs.map((x) => `\`${x}\``).join(' ');
  const lines = gaps.map((g) => (g.row === 'Dev server'
    ? `NODEV    §4 Dev server has no item for ${g.dir}, whose package.json has a dev script: add ${spans(g.value)}`
    : g.row === 'Env files'
      ? `NOENV    §4 Env files has no item under ${g.dir}, whose primary checkout holds ${g.have.join(', ')}: add ${spans(g.value)}`
      : g.row === 'Test sign-in permissions'
        ? (g.lacks
          ? `NOPERM   §4 Test sign-in user ${g.email} for ${g.dir} lacks ${g.lacks.join(', ')} in its Clerk public_metadata.services, which §4 Test sign-in permissions names: a worker signed in as it cannot see the pages that need ${g.lacks.length > 1 ? 'them' : 'it'}`
          : `PERMREAD §4 Test sign-in user ${g.email} for ${g.dir}: could not read its Clerk permissions (${g.unread}), so whether it holds ${g.need.join(', ')} is unknown`)
        : `NOSIGNIN §4 Test sign-in has no item for ${g.dir}, which a worker runs for screenshots: add ${spans(g.value)}, never a password (\`none\` where no app needs signing in to)`));
  return lines.length ? lines : [`no setup gaps for ${dir}`];
}

// A §4 Pre-merge steps item named after a job of several steps (workflow-yaml.mjs jobKeyedPremerge): the
// step it is for, in its place, where one step fits it, else the job's named steps to choose from.
const jobKeyedLine = (j) => {
  const quoted = (xs) => xs.map((s) => `"${s}"`).join(', ');
  const fix = j.fits.length === 1 ? `name the step instead: "${j.fits[0]}: ${j.command}"`
    : (j.fits.length ? j.fits : j.named).length ? `name the step it is for instead, one of ${quoted(j.fits.length ? j.fits : j.named)}` : 'name the step it is for instead';
  return `JOBKEY   §4 Pre-merge steps item "${j.name}" names a job of ${j.steps} steps, so desk guesses from its words which failed step is yours: ${fix}`;
};

const startupLine = (s) => `STARTUP  §2 ${s.row} is ${s.pct}, but a fresh session's start-up already uses ${s.share.toFixed(0)}% of its ${s.window.toLocaleString('en-US')}-token window ` +
  `(the median of its last ${s.n} session${s.n === 1 ? '' : 's'}), so its sessions hand off as soon as they start: set it above ${Math.ceil(s.share)}`;

export function driftLines({ missing, stalls, grants = [], budgets = [], unlisted = [], invalid = [], conflicts = [], noDev = [], unbound = [], noCap = [], weight = null, jobKeyed = [], startup = [], dontAsk }) {
  const lines = [
    ...missing.map((m) => `MISSING  §${m.section} ${m.label}: the template has this row, the config does not${m.keep ? keepText(m.keep) : ''}`),
    ...invalid.map(invalidLine),
    ...conflicts.map(conflictLine),
    ...stalls.map((s) => `STALLS   §3 ${s.key} is ask with autopilot-workers yes: ${s.reason}`),
    ...grants.map((g) => `GRANT    §3 ${g.key} is ${g.value}, but ${g.setting} is off in ${g.repo}'s GitHub settings (${g.field} false), so the grant does nothing: set the row to no, or turn ${g.setting} on in GitHub`),
    ...budgets.map(budgetLine),
    ...unlisted.map((u) => `UNLISTED §4 ${u.row} item "${u.item}" ${u.why}: every worker is refused it`),
    ...unbound.map((u) => `UNBOUND  §4 ${u.row} item "${u.item}" ${u.why}, so one locked run can take the whole machine: set it to \`${u.bounded}\``),
    ...noCap.map((n) => `NOCAP    §4 ${n.row} item "${n.item}" sets JEST_WORKER_CAP, the test cap, as ${n.why}, but it will not reach Jest: ${reachText([n.drop])}`),
    ...noDev.map((g) => `NODEV    §4 Dev server has no item for ${g.dir}, which §4 ${g.rows.join(', ')} name${g.rows.length > 1 ? '' : 's'} and whose package.json has a dev script: a worker on a ticket there cannot run its dev server`),
    ...(weight ? [`WEIGHT   §4 Suite weight is ${weight.row} in the config but ${weight.committed} in the repo's committed settings (env.DESK_SUITE_WEIGHT in ${weight.file}), which win: set the row to ${weight.committed} or remove it`] : []),
    ...jobKeyed.map(jobKeyedLine),
    ...startup.map(startupLine),
    ...(dontAsk ? [`DONTASK  ${dontAsk}: ${DONTASK_WARNING}`] : []),
  ];
  return lines.length ? lines : ['no drift'];
}

// ---- a missing row, added from the template ------------------------------------------------
// The declared rows of a file, each with its id.
const tableRows = (text) => tableLines(text).rows.filter((r) => r.declared).map((r) => ({ ...r, id: norm(r.label) }));
// A row's cells as a table line: a `|` outside backticks is escaped, as splitRow reads it back.
function joinRow(cells) {
  const esc = (c) => { let tick = false; return [...c].map((ch) => { if (ch === '`') tick = !tick; return ch === '|' && !tick ? '\\|' : ch; }).join(''); };
  return `| ${cells.map(esc).join(' | ')} |`;
}
// A template row as a table line with `cell` in its setting column.
const withSetting = (t, cell) => { const cells = t.cells.slice(); cells[settingCol(t.header)] = cell; return joinRow(cells); };
// The template's §<section> <row> as a table line with `value` set, or null where the template has no such row.
export function templateRowLine({ section, row, value, template = templatePath() }) {
  const sec = String(section).replace(/^§/, '').toLowerCase();
  const id = norm(String(row));
  const t = tableRows(readFileSync(template, 'utf8')).find((r) => r.section === sec && r.id === id);
  return t ? withSetting(t, `\`${value}\``) : null;
}

// Where the config lacks row `t`'s whole `##` section: the template's section heading, the `###`
// heading over t's table where it has one, and the table's header with `line` as its one row, before the
// config's first section the template has after it, else at the end. Null where the config has the
// section (templateSubsection's case).  -> { at, block } | null
function templateSection(tText, t, line, text) {
  const tHeads = tableLines(tText).heads, cHeads = tableLines(text).heads;
  if (cHeads.some((h) => h.level === 2 && h.key === t.section)) return null;
  const sh = tHeads.find((h) => h.level === 2 && h.key === t.section);
  if (!sh) return null;
  const tLines = tText.split('\n');
  const sub = tHeads.filter((h) => h.i > sh.i && h.i < t.table).at(-1);
  const block = [tLines[sh.i].trim(), '', ...(sub?.level === 3 ? [tLines[sub.i].trim(), ''] : []), tLines[t.table], tLines[t.table + 1], line, ''];
  const after = new Set(tHeads.filter((h) => h.level === 2 && h.i > sh.i).map((h) => h.key));
  const next = cHeads.find((h) => h.level === 2 && after.has(h.key));
  return { at: next ? next.i : text.split('\n').length, block };
}

// Where the config has no row of template row `t`'s table (whose rows are `peers`): the template's
// `###` subsection holding it, from its heading to the line before the next heading, with `line` in t's
// place and the table's other rows left out, and the config line it goes before: the first heading
// after it in the template that the config has, else the end of its section. Null where the table has
// no `###` heading of its own or the config already has that heading.  -> { at, block } | null
function templateSubsection(tText, t, peers, line, text) {
  const tHeads = tableLines(tText).heads;
  const cHeads = tableLines(text).heads;
  const start = tHeads.filter((h) => h.i < t.table).at(-1);
  if (!start || start.level !== 3 || cHeads.some((h) => h.key === start.key)) return null;
  const tLines = tText.split('\n');
  const end = tHeads.find((h) => h.i > start.i)?.i ?? tLines.length;
  const drop = new Set(peers.map((r) => r.i));
  const block = tLines.slice(start.i, end).flatMap((l, j) => (start.i + j === t.i ? [line] : drop.has(start.i + j) ? [] : [l]));
  const next = tHeads.filter((h) => h.i > start.i).map((h) => cHeads.find((c) => c.key === h.key)).find(Boolean);
  if (next) return { at: next.i, block };
  const sec = cHeads.findIndex((h) => h.level === 2 && h.key === start.key.split('/')[0]);
  if (sec < 0) return null;
  return { at: cHeads.slice(sec + 1).find((h) => h.level === 2)?.i ?? text.split('\n').length, block };
}

// Adds §<section> <row> (a §3 key, else the row's name) to the config as the template has it, with
// `value` in its setting column (an array is one span per item, for a list row) and `note` after it,
// placed after the nearest row above it in the
// template's table that the config has (else before the nearest below). Where the config has no row
// of that table, the template's subsection for it comes too (templateSubsection), and the section's
// `##` heading where the config lacks the section (templateSection). Only a row `drift`
// names as MISSING: one the config has is refused, never overwritten. -> { section, label, line }
export function addTemplateRow({ config, section, row, value, note = '', template = templatePath() }) {
  const sec = String(section).replace(/^§/, '').toLowerCase();
  const id = norm(String(row).replace(/^"(.*)"$/, '$1'));
  const vs = [].concat(value ?? '').map((x) => String(x ?? '').trim());
  if (!vs.length || vs.some((x) => !x || x.includes('`') || /\n/.test(x))) throw new DeskConfigError('desk-env add-row: each value must be one line with no backticks');
  const v = vs[0];
  if (!existsSync(template)) throw new DeskConfigError(`desk-env add-row: no template at ${template}: run ./install.sh, or set DESK_CONFIG_TEMPLATE`);
  if (!config || !existsSync(config)) throw new DeskConfigError(`desk-env add-row: no config at ${config ?? configPathHint()}: run /desk-setup`);
  const tText = readFileSync(template, 'utf8');
  const tRows = tableRows(tText);
  const t = tRows.find((r) => r.section === sec && r.id === id);
  if (!t) throw new DeskConfigError(`desk-env add-row: the template has no §${sec} row "${row}"`);
  const text = readFileSync(config, 'utf8');
  const cRows = tableRows(text);
  const at = (r) => cRows.find((c) => c.section === r.section && c.id === r.id);
  if (at(t)) throw new DeskConfigError(`desk-env add-row: the config already has §${sec} ${t.label}; change it with /desk-setup`);
  const entry = ROWS.find((r) => r.section === sec && norm(r.label) === t.id);
  if (vs.length > 1 && (sec === '3' || !entry || !readsAsList(entry))) throw new DeskConfigError(`desk-env add-row: §${sec} ${t.label} takes one value, not ${vs.length}`);
  // A §3 row whose Recommended value is a permission takes a permission: a typo would read as `no`.
  if (sec === '3' && t.header[0] === 'key') {
    const rec = cellItems(t.cells[t.header.indexOf('recommended')] ?? '')[0] ?? '';
    const takes = permValues(t.label);
    if (takes.includes(rec.split(/[\s(]/)[0].toLowerCase()) && !takes.includes(v.split(/[\s(]/)[0])) throw new DeskConfigError(`desk-env add-row: §3 ${t.label} takes ${takes.slice(0, -1).join(', ')} or ${takes.at(-1)}, not "${v}"`);
  }
  const line = withSetting(t, `${vs.map((x) => `\`${x}\``).join(' ')}${note.trim() ? ` (${note.trim().replace(/\n/g, ' ')})` : ''}`);
  const peers = tRows.filter((r) => r.table === t.table);
  const k = peers.indexOf(t);
  const above = peers.slice(0, k).reverse().map(at).find(Boolean);
  const below = above ? null : peers.slice(k + 1).map(at).find(Boolean);
  const sub = above || below ? null : templateSection(tText, t, line, text) ?? templateSubsection(tText, t, peers, line, text);
  if (!above && !below && !sub) throw new DeskConfigError(`desk-env add-row: the config has no row of the template's table for §${sec} ${t.label} to sit beside: run /desk-setup`);
  const lines = text.split('\n');
  if (sub) lines.splice(sub.at, 0, ...sub.block);
  else lines.splice(above ? above.i + 1 : below.i, 0, line);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return { section: sec, label: t.label, line };
}

// Turns `lever` on in repo `slug`'s §3b Phase 0 levers row: its name added as one more backtick span,
// a lone `none` replaced, the row's note kept; the row added from the template where the config has
// none. A lever the row already names changes nothing.  -> { slug, was: [item], now: [item], changed }
export function addRepoLever(slug, lever, root = deskConfigRoot()) {
  const config = join(root, 'repos', String(slug), 'config.md');
  if (!/^[\w.-]+$/.test(String(slug)) || !existsSync(config)) throw new DeskConfigError(`desk-env add-lever: no repo config for "${slug}" under ${join(root, 'repos')}`);
  if (!LEVERS.includes(lever)) throw new DeskConfigError(`desk-env add-lever: ${lever} is not a lever desk knows`);
  const row = CONFIG_ROWS.levers.row;
  const text = readFileSync(config, 'utf8');
  const r = tableRows(text).find((x) => x.section === '3b' && x.id === norm(row));
  if (!r) {
    addTemplateRow({ config, section: '3b', row, value: lever });
    return { slug, was: [], now: [lever], changed: true };
  }
  const col = settingCol(r.header);
  const cell = r.cells[col] ?? '';
  const was = cellItems(cell);
  if (leverRow(was).on.includes(lever)) return { slug, was, now: was, changed: false };
  const now = [...was.filter((x) => !leverWords([x]).every((w) => isNone(w))), lever];
  const note = cell.trim().slice(stripTrailingNote(cell.trim()).length).trim();
  const cells = r.cells.slice();
  cells[col] = `${now.map((x) => `\`${x}\``).join(' ')}${note ? ` ${note}` : ''}`;
  const lines = text.split('\n');
  lines[r.i] = joinRow(cells);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return { slug, was, now, changed: true };
}

// Sets a declared row's value in place, keeping its note. false when the config has no such row.
function setRowValue(config, section, row, value) {
  const text = readFileSync(config, 'utf8');
  const r = tableRows(text).find((x) => x.section === section && x.id === norm(row));
  if (!r) return false;
  const cells = r.cells.slice();
  const col = settingCol(r.header);
  const cell = cells[col] ?? '';
  cells[col] = /`[^`]*`/.test(cell) ? cell.replace(/`[^`]*`/, () => `\`${value}\``) : `\`${value}\``;
  const lines = text.split('\n');
  lines[r.i] = joinRow(cells);
  const tmp = `${config}.tmp-${process.pid}`;
  writeFileSync(tmp, lines.join('\n'));
  renameSync(tmp, config);
  snapshot = null;
  return true;
}

// ---- the repo's subscription ---------------------------------------------------------------
// Config §3b Subscription: `default` or the email of one of this computer's Claude subscriptions.
// logins.mjs resolves it (repoSubscription); `L` is that module, imported only when a caller needs it.
// Every configured repo's subscription from its own row and this computer's default. DESK_SUBSCRIPTION
// is one caller's override, so it is not read here.   -> [{ slug, email, login, source }]
// Once subscriptions.md has a Repos table (subs.pinsMigrated) a repo's coding pin is read there alone
// and its row is not read; `source` stays `row`, the repo's own pin, wherever it is kept.
// Callers may pass only part of logins.mjs as `L` (needs-you passes repoSubscription), so the pin is
// read here.
// A repo the Repos table does not list yet (one set up since the table was made) is still read from its
// row, until the next subscription list or set moves that row's pin into the table.
const tableRow = (subs, slug) => (subs.pinsMigrated ? (subs.repos ?? []).find((r) => r.slug === slug) ?? null : null);
const codingPinOf = (L, subs, slug, root) => {
  const r = tableRow(subs, slug);
  return r ? { pin: r.coding, source: 'row' } : { value: repoConfigValue(slug, 'subscription', root), source: 'row' };
};
export function repoSubscriptions(L, subs, root = deskConfigRoot()) {
  return configuredRepos(root).map(({ slug }) => ({ slug, ...L.repoSubscription(subs, codingPinOf(L, subs, slug, root)) }));
}
// This repo's subscription: DESK_SUBSCRIPTION, one caller's override, else its own pin. `from` names
// where an email no login here is signed in to came from, and `fix` what to change.
//   -> { email, login, source, from, fix }
export function thisRepoSubscription(L, subs, env = process.env) {
  const value = env.DESK_SUBSCRIPTION?.trim();
  const row = tableRow(subs, pinSlug());
  const own = row ? { pin: row.coding, source: 'row' } : { value: configValue('subscription'), source: 'row' };
  const r = L.repoSubscription(subs, value ? { value, source: 'DESK_SUBSCRIPTION' } : own);
  const from = value ? 'DESK_SUBSCRIPTION' : row ? `this repo's coding pin in ${subscriptionsPath()}` : `this repo's config §3b "${CONFIG_ROWS.subscription.row}" row`;
  return { ...r, from, fix: value ? 'DESK_SUBSCRIPTION' : 'the row' };
}

// The slug this repo's pins are kept under: its config's folder under the config root (DESK_CONFIG
// included), else the checkout's; null with neither.
function pinSlug() {
  const p = configPathOrNull();
  if (p && dirname(dirname(p)) === join(deskConfigRoot(), 'repos')) return basename(dirname(p));
  return currentRepo().slug ?? null;
}
// subscriptions.md as the subscription commands read it: with the bench's Go key as a subscription.
// `L` is logins.mjs, which this module imports only when a command needs it.
export const readSubs =(L, path = subscriptionsPath()) => L.withBenchGo(L.readSubscriptions(path), benchGoKeyFile());
// The file once each configured repo's §3b Subscription pin naming an account has moved into its Repos
// table, which then alone decides that repo: the first read makes the table, and a later one adds a repo
// set up since. Never by a worker, and not where there is no file and no row pins anything.
//   -> subs, re-read when written
function migratedSubs(L, subs, path = subscriptionsPath(), root = deskConfigRoot()) {
  if (subs.errors.length || process.env.DESK_AUTOPILOT_WORKER === '1') return subs;
  const r = L.migrateRepoPins(subs, configuredRepos(root).map(({ slug }) => ({ slug, value: repoConfigValue(slug, 'subscription', root) })));
  if (!r.pins.length && (subs.pinsMigrated || !subs.exists)) return subs;
  const saved = writeWithBackup(path, r.text, { dated: !subs.pinsMigrated });
  console.error(subs.pinsMigrated ? `${path}: ${saved}` : `${path}: each repo's coding and reviews pins now live in its Repos table, which alone decides them; ${saved}`);
  for (const p of r.pins) console.error(`${p.slug}: coding pinned to ${L.pinWord(p.coding)}, from its config's Subscription row`);
  return readSubs(L, path);
}
// The repos pinned to login `l`: for coding, by their pin (their Subscription row before the Repos
// table); for reviews, by the Repos table.   -> [slug]
function pinnedRepos(L, subs, l) {
  const coding = l.tool === 'claude' ? repoSubscriptions(L, subs).filter((s) => s.source === 'row' && s.login?.dir === l.dir).map((s) => s.slug) : [];
  const reviews = (subs.repos ?? []).filter((r) => { const t = L.pinTarget(subs, r.reviews); return t?.tool === l.tool && t.dir === l.dir; }).map((r) => r.slug);
  return [...new Set([...coding, ...reviews])].sort();
}
// A configured repo by its slug, or by its name alone (studia-web for acme__studia-web) where one has it.
function repoNamed(name, cmd, root = deskConfigRoot()) {
  const slugs = configuredRepos(root).map((r) => r.slug);
  const hit = slugs.includes(name) ? [name] : slugs.filter((s) => s.split('__').pop() === name);
  if (hit.length === 1) return hit[0];
  throw new DeskConfigError(`desk-env subscription ${cmd}: ${hit.length ? `${name} is ${hit.join(' and ')}: give the slug` : `no repo config for "${name}" under ${join(root, 'repos')}`}`);
}

// Pins another repo's coding to `default`, or to an email one of this computer's Claude logins is
// signed in to: the listed login by name, else the email (stored lowercase), in subscriptions.md's Repos
// table. An unknown email or repo, or an email whose login is set off, is refused with nothing changed.
//   -> { slug, was, now }
export async function setRepoSubscription(slug, value, root = deskConfigRoot()) {
  const L = await import('./logins.mjs');
  const config = join(root, 'repos', String(slug), 'config.md');
  if (!/^[\w.-]+$/.test(String(slug)) || !existsSync(config)) throw new DeskConfigError(`desk-env subscription set: no repo config for "${slug}" under ${join(root, 'repos')}`);
  const now = String(value ?? '').trim().toLowerCase();
  if (!now || now.includes('`') || /\s/.test(now)) throw new DeskConfigError('desk-env subscription set: the value is `default` or an account email');
  const path = subscriptionsPath();
  const read = readSubs(L, path);
  const off = now !== 'default' && L.offSubscriptionLogin(read, now);
  if (off) throw new DeskConfigError(`desk-env subscription set: ${now} is off (claude ${off.name}), so desk starts no new work on it: set it unused first (desk-env logins set claude ${off.name} unused); ${slug}'s pin is unchanged`);
  const login = now === 'default' ? null : L.subscriptionLogin(read, now);
  if (now !== 'default' && !login) {
    throw new DeskConfigError(`desk-env subscription set: ${now} is not one of this computer's subscriptions: sign it in and add it in desk-q view 6 (Usage) first; ${slug}'s pin is unchanged`);
  }
  const subs = migratedSubs(L, read, path, root);
  const prev = L.repoPin(subs, slug, 'coding');
  const was = prev ? L.repoSubscription(subs, { pin: prev, source: 'row' }).email ?? L.pinWord(prev) : 'default';
  const pin = login ? L.emailPin(subs, now, login) : null;
  writeWithBackup(path, L.setRepoPin(subs, { slug, role: 'coding', pin }).text);
  return { slug, was, now };
}

// Every configured repo's checkout, its §2 Primary repo root, where its config names one.
//   -> [{ slug, checkout }]
export const repoCheckouts = (root = deskConfigRoot()) => configuredRepos(root)
  .flatMap(({ slug }) => { const checkout = repoDirs(slug, root).root; return checkout ? [{ slug, checkout }] : []; });
// The checkouts each Claude login has a first-run prompt still to answer for, among the repos whose
// cloud sessions start on it (by its Subscription row or the default; not the fallback, where an
// untrusted checkout only runs the cloud-eligible tickets on this computer, pass.mjs cloudGap). Only a repo whose §3b Worker location is `cloud`, with a checkout, starts any;
// one whose row does not parse is left out. Read from each login's .claude.json, never by starting a
// session. `only` keeps one repo.
//   -> [{ login, repos: [{ slug, checkout, gaps, names, fix, why }] }], one entry a login with any
export function untrustedByLogin(L, subs, { root = deskConfigRoot(), only = null } = {}) {
  const checkouts = new Map(repoCheckouts(root).map((r) => [r.slug, r]));
  const cloud = (slug) => { try { return parseWorkerLocation(repoConfigValue(slug, 'worker-location', root) ?? 'local') === 'cloud'; } catch { return false; } };
  const on = new Map();
  for (const s of repoSubscriptions(L, subs, root)) {
    const at = checkouts.get(s.slug);
    if (!at || !s.login || (only && s.slug !== only) || !cloud(s.slug)) continue;
    if (!on.has(s.login.dir)) on.set(s.login.dir, { login: s.login, repos: [] });
    on.get(s.login.dir).repos.push(at);
  }
  return [...on.values()].map(({ login, repos }) => ({ login, repos: L.untrustedRepos(login, repos) })).filter((x) => x.repos.length);
}
// What `subscription set` prints for untrustedByLogin's entries `u`.
const untrustedLines = (u) => u.flatMap(({ repos }) => repos.map((r) =>
  `${r.slug}: ${r.why}, so until it does that repo's cloud-eligible tickets run on this computer and /desk-needs-you lists it. Run this once in a terminal: ${r.fix}`));

// What `paths` and `identity` print, in that order. Most of it belongs to one repo; a child started
// for another repo must not inherit that part, so PER_REPO_ENV names it (with DESK_BATCH, an input).
const PATHS = {
  DESK_REPO_ROOT: repoRoot, DESK_WORKTREES_DIR: worktreesDir, DESK_HOME: deskHome, DESK_SLUG: repoSlug, DESK_REPO_CONFIG_DIR: repoConfigDir, DESK_DEFAULT_BRANCH: defaultBranch,
  DESK_BIN: binDir, DESK_RUN_BIN: runBin, DESK_STATE: stateDir, DESK_QUEUE: queueFile, DESK_EXITS_DIR: exitsDir, DESK_CACHE_DIR: cacheDir, DESK_SKILLS_DIR: skillsDir,
  DESK_LOCK_DIR: lockDir, DESK_MEMORY_DIR: memoryDir, DESK_GH_REPO: ghRepo,
  DESK_PG_CONTAINER: pgContainer, DESK_DEV_PORT: devPort, DESK_WORKER_PORT_FLOOR: workerPortFloor, DESK_IS_WSL: () => (isWSL() ? 'yes' : 'no'),
};
const IDENTITY = { DESK_GITHUB_HANDLE: githubHandle, DESK_JIRA_NAME: jiraName };
export const MACHINE_PATHS = ['DESK_HOME', 'DESK_BIN', 'DESK_RUN_BIN', 'DESK_SKILLS_DIR', 'DESK_LOCK_DIR', 'DESK_IS_WSL'];
export const PATH_VARS = Object.keys(PATHS);
// The subcommands that write the machine profile, the cost sources, the login rules, the subscription
// or the lever freeze: the user's to
// confirm, so a worker is refused them here as well as by its deny rules. The deny rules match on the
// command's start, and `--batch <name>` may come before the subcommand, so they cannot hold alone.
export const WORKER_DENIED_WRITES = ['machine write', 'machine set', 'machine calibrate', 'machine wslconfig', 'costs write', 'logins set', 'logins default', 'logins remove', 'subscription set', 'subscription default', 'subscription add', 'subscription remove', 'subscription model', 'levers freeze', 'levers thaw'];
export const PER_REPO_ENV = ['DESK_BATCH', ...Object.keys(PATHS).filter((k) => !MACHINE_PATHS.includes(k)), ...Object.keys(IDENTITY)];
const shellQuote = (v) => `'${String(v).replace(/'/g, `'\\''`)}'`;

// `desk-env levers freeze|thaw`: sets or clears the freeze file and says so. Returns the lever log
// event every repo's log gets, or null when the freeze was already that way and nothing changed.
function setFreeze(action, reason, file = freezeFile(), now = new Date()) {
  const was = leversFrozen(file);
  if (action === 'freeze') {
    if (was) { console.log(`levers: already frozen since ${was.at}; nothing changed`); return null; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ at: now.toISOString(), reason: reason || null })}\n`);
    console.log(`levers: frozen: every trial in every repo is stopped until desk-env levers thaw (${file})`);
  } else {
    if (!was) { console.log('levers: not frozen; nothing changed'); return null; }
    unlinkSync(file);
    console.log('levers: thawed: trials resume');
  }
  return { kind: action, actor: 'ben', reason_code: action, reason: reason || `${action === 'freeze' ? 'frozen' : 'thawed'} by hand with desk-env levers ${action}`, at: now.toISOString() };
}

// Appends `event` to the lever log of every repo with a desk config; returns 1 when any could not be
// written, naming each.
function logEveryRepo(append, event, repos = configuredRepos()) {
  let failed = 0;
  for (const { slug } of repos) {
    try { append(slug, event); } catch (e) { failed++; console.error(`desk-env levers: ${slug}'s lever log: ${e.message}`); }
  }
  console.log(`levers: ${event.kind} logged in ${repos.length - failed} of ${repos.length} repo lever logs`);
  return failed ? 1 : 0;
}

// Appends a row_change event to this repo's lever log when its levers row reads differently from the
// last row the log recorded, or the log has recorded none. The log is read and written under its lock,
// so callers reading one edit at once record it once. A worker records nothing: the row is the user's,
// and a worker's `desk-env` is read-only. A log it cannot write is said, not fatal.
function logRowChange(row, LL) {
  if (process.env.DESK_AUTOPILOT_WORKER === '1') return;
  const p = configPathOrNull();
  if (!p || !existsSync(p)) return;
  const key = (r) => leverWords([r ?? 'none']).sort().join(' ');
  try {
    const slug = repoSlug();
    LL.appendWith(slug, () => {
      const last = LL.read(slug, { kinds: ['row_change'] }).events.at(-1);
      if (last && key(last.after) === key(row)) return null;
      const after = row ?? 'none';
      return { kind: 'row_change', actor: 'ben', reason_code: 'row_change', reason: `config §3b "${CONFIG_ROWS.levers.row}" now reads \`${after}\``, before: last?.after ?? null, after };
    });
  } catch (e) {
    console.error(`desk-env levers: could not record the row change in the lever log: ${e.message}`);
  }
}

// ---- the row reader ----------------------------------------------------------------------------
// One row as `get --json` reports it; `get` prints its value and `list` its items, so the three agree.
//   { id, section, label, kind, type,
//     set      whether the environment, the repo config or the machine profile gave the value
//     source   'environment' | 'repo' | 'machine', or where nothing did, 'early' for a new behaviour's
//              early-channel value (behaviours.mjs; not set), 'default' for a row whose
//              reader still answers (default-branch, suite-weight) and 'unset' for one that does not
//     value    what `get` prints (`perm` for a permission), null where it exits 3
//     items    what `list` prints, null where it exits 3 or refuses the row; null for a permission
//     parsed   the value as the row's type reads it, null where value is null or errors is not empty
//     default  the schema's default, never substituted into value; null where it has none
//     errors   [{ item, error, fatal }]: each item that does not fit the type, and list's refusal (fatal) }
/** @typedef {{ item: string | null, error: string, fatal: boolean }} RowError */
/**
 * @typedef {{ section: string, label: string, kind: string, type: string, set: boolean,
 *   source: 'environment' | 'repo' | 'machine' | 'early' | 'default' | 'unset', value: string | null, items: string[] | null,
 *   parsed: unknown, default: unknown, errors: RowError[] }} ConfigRowJson
 */
/** @typedef {ConfigRowJson & { id: string }} ConfigRowRead */
const ROW_ENTRY = new Map(ROWS.map((e) => [e.id, e]));
const rowHead = (e) => ({ id: e.id, section: e.section, label: e.label, kind: e.kind, type: e.type });
/** @returns {ConfigRowRead} */
function readRow(id) {
  return PERMISSION_KEYS[id] ? permRow(id) : valueRow(id);
}
/** @returns {ConfigRowRead} */
function permRow(id) {
  const parsed = parseConfig();
  const e = ROW_ENTRY.get(id);
  const raw = parsed.sections?.['3']?.byKey[norm(e.label)]?.value;
  const set = !unset(raw);
  const { value, errors } = set ? checkRow(e, [raw]) : { value: null, errors: [] };
  return { ...rowHead(e), set, source: set ? 'repo' : 'unset', value: permissionIn(parsed, id), items: null,
    parsed: value, default: null, errors };
}
// What `get` prints for a config id, with where it came from: -> { value, source, fromRow }.
// default-branch honours a batch's base (inherited as DESK_DEFAULT_BRANCH), so a worker that asks for
// <default> gets the branch its batch targets, not the config row.
function rowValue(id, rows = CONFIG_ROWS) {
  const r = id === 'default-branch' ? defaultBranchFrom() : id === 'suite-weight' ? suiteWeightFrom(parseConfig()) : configValueFrom(parseConfig(), id, rows);
  return { ...r, value: expandHome(r.value) ?? null };
}
// A declared row's value, read as `get --json` reads it, so an unread row (§4 People's) reads too; null unset.
export const declaredValue = (id) => rowValue(id, DECLARED_ROWS).value ?? null;
// What `get` prints for a config id, with where it came from: -> { value, source } (rowValue's).
export const configValueSource = (id) => { const { value, source } = rowValue(id); return { value, source }; };
// What `list` prints for a config id: -> { items, refused }, refused the DeskConfigError list throws.
function rowItems(id, rows = CONFIG_ROWS) {
  try { return { items: configValuesIn(parseConfig(), id, rows)?.map(expandHome) ?? null, refused: null }; }
  catch (e) { if (!(e instanceof DeskConfigError)) throw e; return { items: null, refused: e }; }
}
// A declared row other than a permission. Its type is checked on the row's items where the value is
// the row's own, and on the value itself where something else gave it (a cap, an override, a fallback).
/** @returns {ConfigRowRead} */
function valueRow(id) {
  const e = ROW_ENTRY.get(id);
  const { value, source, fromRow } = rowValue(id, DECLARED_ROWS);
  const { items, refused } = rowItems(id, DECLARED_ROWS);
  // `list` refuses `none` beside other items on every row, but only some rows are read that way
  // (readsAsList): most value rows' readers take the first item. So the row's spans are checked as its
  // own reader reads them, and the refusal is fatal only where checkRow says that reader refuses it (a
  // cell type whose reader catches it, such as the collision budget, does not).
  const read = fromRow ? (refused ? rowSpansIn(parseConfig(), id, DECLARED_ROWS)?.map(expandHome) : items) : value == null ? null : [value];
  const checked = read ? checkRow(e, read) : { value: null, errors: [] };
  const errors = !refused ? checked.errors
    : readsAsList(e) ? checked.errors.map((x) => ({ ...x, error: refused.message }))
      : [{ item: null, error: refused.message, fatal: false }, ...checked.errors];
  return { ...rowHead(e), set: !['default', 'unset', 'early'].includes(source), source: /** @type {ConfigRowJson['source']} */ (source), value, items,
    parsed: errors.length ? null : checked.value, default: e.default ?? null, errors };
}

// `get --json`: the rows of the named ids and sections, in that order, each once. A bad request
// throws a GetJsonUsage (exit 2) before any row is read; no config throws NoRepoConfigError (exit 3).
// With --where it also gives what `where` prints, as `where: { slug, gh_repo, config, creds, exists }`,
// and with no config it returns that with no rows (`noConfig` set, exit 3) rather than throwing, so a
// caller learns the repo and its rows in one run. A DESK_CONFIG_FILE stands in for a missing config:
// its rows are read and `config` is null. Asked for jira-required-fields as well, it adds
// `required_fields`, what `required-fields` prints for every type the rules name (requiredFieldsByType).
/** @typedef {{ slug: string, gh_repo: string, config: string, creds: string, exists: boolean }} WhereJson */
/**
 * What `desk-env get --json` prints.
 * @typedef {{ where?: WhereJson, config: string | null, rows: Record<string, ConfigRowJson>,
 *   required_fields?: { need: Record<string, string[]>, malformed: string[] } }} GetJson
 */
class GetJsonUsage extends Error {}
export const SECTIONS = Object.freeze([...new Set(ROWS.map((e) => e.section))]);
/** @returns {WhereJson} */
function whereJson() {
  const r = currentRepo(); const p = configPathOrNull();
  return { slug: r.slug ?? '', gh_repo: r.ownerRepo ?? '', config: p ?? '', creds: repoConfigDir() ?? '', exists: !!(p && existsSync(p)) };
}
// The section names a reader was asked for, as SECTIONS spells them ('§3B' is '3b'). A GetJsonUsage
// for §3c, the harness rule ledger only /desk-setup reads, or for a name outside SECTIONS and `extra`.
function checkSections(cmd, names, extra = []) {
  const want = names.map((s) => String(s ?? '').replace(/^§/, '').toLowerCase());
  if (want.includes('3c')) throw new GetJsonUsage(`${cmd}: §3c, the harness rule ledger, is read by /desk-setup alone`);
  const bad = want.filter((s) => !extra.includes(s) && !SECTIONS.includes(s));
  if (bad.length) throw new GetJsonUsage(`${cmd}: unknown section ${bad.map((s) => `"${s}"`).join(', ')} (known: ${[...extra, ...SECTIONS].join(', ')})`);
  return want;
}
// A GetJsonUsage naming each id the schema does not declare.
function checkIds(cmd, ids) {
  const unknown = ids.filter((id) => !ROW_ENTRY.has(id));
  if (unknown.length) throw new GetJsonUsage(`${cmd}: unknown config id ${unknown.map((id) => `"${id}"`).join(', ')} (the schema does not declare it)`);
}
/** @returns {GetJson & { noConfig?: boolean }} */
function getJson(args) {
  const ids = [], named = [];
  let where = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json') continue;
    if (args[i] === '--where') { where = true; continue; }
    if (args[i] === '--section') { named.push(args[++i]); continue; }
    ids.push(args[i]);
  }
  if (!ids.length && !named.length) throw new GetJsonUsage('usage: desk-env.mjs get --json [--where] [--section <n>] [<id>...]');
  const sections = checkSections('desk-env get --json', named);
  checkIds('desk-env get --json', ids);
  const parsed = parseConfig();
  // With no repo config, DESK_CONFIG_FILE's rows (a cloud session) still answer, as get and list do;
  // a row it lacks reads as unset, and a §3 permission, never taken from it, as `no`.
  if (!parsed.exists && !parsed.fileRows) {
    if (where) return { where: whereJson(), config: null, rows: {}, noConfig: true };
    throw new NoRepoConfigError(`desk: no repo config found at ${configPathHint()}, so no row can be read. Run inside the repo, or /desk-setup.`);
  }
  const want = [...new Set([...ids, ...ROWS.filter((e) => sections.includes(e.section)).map((e) => e.id)])];
  const rows = Object.fromEntries(want.map((id) => { const { id: _, ...r } = readRow(id); return [id, r]; }));
  return { ...(where ? { where: whereJson() } : {}), config: parsed.exists ? parsed.path : null, rows,
    ...(where && want.includes('jira-required-fields') ? { required_fields: requiredFieldsByType(requiredFieldRules()) } : {}) };
}

// `show --rows <id>...`: the named rows as `get --json` reads them, one line each, for a skill that
// uses a handful of rows rather than whole sections: `§<section> <label> (<id>) = <value>`, a list's
// items joined by ` · `, and so are a value row's when its cell holds more than one (a People row
// naming two people), since its value is the first alone. An unset row says `UNSET`, with what its
// reader takes instead where it takes something, so the skill can name it. The CLI has checked the
// ids (checkIds) before the config.
function showRows(ids) {
  return Object.entries(getJson(ids).rows).map(([id, r]) => {
    const many = r.items?.length > 1 || (r.kind === 'list' && r.items?.length);
    const shown = many ? r.items.join(' · ') : r.value;
    const value = r.set ? shown : `UNSET${shown == null ? '' : ` (reads as ${shown})`}`;
    const errors = r.errors.map((e) => ` [${e.error}]`).join('');
    return `§${r.section} ${r.label} (${id}) = ${value}${errors}`;
  }).join('\n');
}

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

// The files desk skills leave untracked in a worktree, and the scratch a desk-review run leaves, live in
// untracked.mjs; tree-status leaves them out of git status.
export { KNOWN_UNTRACKED, treeStatus };

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- CLI -----------------------------------------------------------------------------------
// The subcommands the CLI handles: any other is refused with this usage. tests/test_desk_env_commands.mjs
// holds the switch below equal to it.
export const DESK_ENV_COMMANDS = Object.freeze(['where', 'list', 'cmds', 'required-fields', 'get', 'review-cmd', 'verdict-logins',
  'levers', 'lines', 'batch-base', 'ticket-kind', 'ticketless-label', 'tracker-change', 'branch-check', 'perm-or-unset', 'perm', 'config', 'merge-grant', 'key', 'model',
  'effort', 'budget', 'ids', 'paths', 'take-batch', 'identity', 'git-author', 'sentry', 'mem', 'heavy', 'test-scope', 'workspace-test',
  'baseline', 'uuid', 'default-mode', 'unset', 'show', 'drift', 'forced', 'add-row', 'port-in-use', 'ports', 'machine', 'diff', 'costs', 'logins', 'subscription', 'lease', 'preview-slot', 'tree-status']);
const deskEnvUsage = () => `usage: desk-env.mjs ${DESK_ENV_COMMANDS.join('|')}`;

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  if (process.env.DESK_AUTOPILOT_WORKER === '1' && WORKER_DENIED_WRITES.includes(`${cmd} ${args[0]}`)) {
    console.error(`desk-env ${cmd} ${args[0]}: refused in an autopilot worker; this change is the user's to confirm.`);
    process.exit(4);
  }
  if (!DESK_ENV_COMMANDS.includes(cmd)) { console.error(deskEnvUsage()); process.exit(2); }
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
        // lever-log.mjs imports this module, so it is loaded without `await`: awaiting it here would
        // leave each module waiting for the other to finish, and node would exit with nothing written.
        const leverLog = (fn) => import('./lever-log.mjs').then(fn, (e) => { console.error(`desk-env levers: the lever log: ${e.message}`); process.exitCode = 1; });
        if (args[0] === 'freeze' || args[0] === 'thaw') {
          const event = setFreeze(args[0], args.slice(1).join(' ').trim());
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
          // desk's own reads take it (lever-pin.mjs leverValueFor): the row names no value. The registry
          // imports this module, so it is loaded without await.
          const value = leverValue(args[0]);
          if (value) { console.log(value); break; }
          import('./lever-registry.mjs').then(({ REGISTRY, isValued }) => {
            const reg = REGISTRY[args[0]];
            console.log(!isValued(reg) && leverOn(args[0], l) ? 'on' : 'off');
            if (!LEVERS.includes(args[0])) console.error(`desk-env: "${args[0]}" is not a lever desk knows (${known}); read as off`);
          }, (e) => { console.error(`desk-env levers: the lever registry: ${e.message}`); process.exitCode = 1; });
          break;
        }
        console.log(`on: ${l.on.join(' ') || 'none'}`);
        console.log(`from: ${s.from === 'pin' ? 'this ticket\'s pin (DESK_LEVERS)' : `${row}, \`${s.row ?? 'none'}\``}`);
        for (const n of LEVERS) console.log(`${n}: ${s.states[n]}`);
        if (process.env.DESK_LEVER_VALUES) console.log(`values: ${process.env.DESK_LEVER_VALUES} (this ticket's pin, DESK_LEVER_VALUES)`);
        const f = leversFrozen();
        if (f) console.log(`frozen: every trial in every repo is stopped, since ${f.at}${f.reason ? ` (${f.reason})` : ''}; desk-env levers thaw ends it`);
        if (l.unknown.length) console.log(`unknown: ${l.unknown.join(' ')} (${row} names levers desk does not know; each is read as off; ${known})`);
        // With `auto`, one line of each managed lever's state in this repo, from its lever log.
        if (Object.values(s.states).includes('auto')) {
          Promise.all([import('./lever-log.mjs'), import('./lever-changes.mjs')]).then(([LL, LC]) => {
            const slug = repoSlug();
            const line = LC.summaryLine({ slug, states: s.states, events: LL.read(slug).events });
            if (line) console.log(line);
          }).catch((e) => { console.error(`desk-env levers: the summary line: ${e.message}`); process.exitCode = 1; });
        }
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
        // Loading this module already took --batch out of argv and checked it, so the shell has one parser.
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
        const isApi = rest[0] === 'api' && rest.length === 2 && /^(?![/-])(?!.*\.\.)(?!.*:\/\/)\S+$/.test(rest[1]);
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
        const what = args[0] ?? 'status';
        if (what === 'avail') console.log(availableGiB().toFixed(1));
        else if (what === 'used') console.log(usedGiB().toFixed(1));
        else if (what === 'rss') console.log(rssGiB().toFixed(1));
        else if (what === 'watch') {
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
            if (reclaim.on) {
              const rc = RC.reclaimStep({ now, settings: reclaim, read: vmmemNow, file: reclaimLogFile() });
              if (rc.line) console.log(rc.line);
            }
            const h = harmStep(harm, { now, ...harmSample(), workers: tail.chunks, availGiB: avail, stops }, { ...thresholds, lowAvailGiB: cfg.band });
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
        else {
          console.log(memStatusLine());
          if (wslOrNot()) console.log(RC.reclaimStatusLine(reclaimSettings(), RC.lastReclaim(reclaimLogFile())));
        }
        break;
      }
      case 'heavy':
        for (const p of heavyProcesses()) console.log(`${p.pid} ${p.args}`);
        break;
      case 'test-scope': {
        // What a worker tests before it pushes: the branch's changes against the merge base with
        // origin/<default> (committed, staged, unstaged and untracked), decided by test-scope.mjs.
        const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
        if (!top) throw new Error('desk-env test-scope: not inside a git work tree');
        const i = args.indexOf('--base');
        const ref = i >= 0 && args[i + 1] ? args[i + 1] : `origin/${defaultBranch()}`;
        const mergeBase = git(top, 'merge-base', 'HEAD', ref);
        if (!mergeBase) throw new Error(`desk-env test-scope: no merge base between HEAD and ${ref}`);
        const changes = TS.parseNameStatus([git(top, 'diff', '--name-status', '-M', mergeBase),
          ...git(top, 'ls-files', '--others', '--exclude-standard').split('\n').filter(Boolean).map((p) => `?? ${p}`)].join('\n'));
        const items = (id) => { const v = configValues(id); return v && !isNone(v) ? v.map(parseCommandItem) : []; };
        const relatedItems = items('related-test-cmd');
        const pkgs = TS.workspacePackages(top);
        const d = TS.decide(changes, { shared: TS.sharedPackages(pkgs), related: relatedItems.length > 0 });
        const suites = { relatedItems, fullItems: items('test-cmd') };
        // A touched workspace no item covers runs its own test script, or is named UNCOVERED.
        const loose = TS.uncoveredWorkspaces(d, pkgs, suites);
        const label = (w) => `${w.dir}${w.name ? ` (${w.name})` : ''}`;
        console.log(`scope=${d.scope}`);
        console.log(`reason=${d.reason}`);
        console.log(`changed=${d.files.length}`);
        for (const w of loose.filter((x) => x.test)) console.log(`workspace=${label(w)} has a changed file no §4 Related or Unit tests item covers, so its suite line runs its package.json test script (${w.test}) there; workspace-test caps it, so add no --maxWorkers`);
        for (const r of TS.runs(d, suites)) console.log(`${r.dir}\t${r.cmd}\t${r.files.join(' ')}`);
        for (const w of loose.filter((x) => x.test)) console.log(`.\tdesk-env workspace-test ${w.dir}\t`);
        for (const w of loose.filter((x) => !x.test)) console.log(`UNCOVERED\t${label(w)}\thas a changed file no §4 Related or Unit tests item covers and no package.json test script: nothing ran for it, so the PR's Testing names it untested and never says its tests passed`);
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
        // §4 Baseline checks is on (baseline.mjs); otherwise the full check, saying why.
        const B = await import('./baseline.mjs');
        const name = args[0];
        if (!B.CHECKS[name]) { console.error('usage: desk-env.mjs baseline typecheck|lint'); process.exit(2); }
        const top = git(process.cwd(), 'rev-parse', '--show-toplevel');
        if (!top) throw new Error('desk-env baseline: not inside a git work tree');
        const row = B.CHECKS[name];
        const v = configValues(row);
        const list = v && !isNone(v) ? v.map(parseCommandItem) : [];
        if (!list.length) { console.log(`config §4 ${CONFIG_ROWS[row].row} is ${v ? 'none' : 'unset'}: nothing to run`); break; }
        const branch = defaultBranch();
        const a = B.activeBaseline({ setting: configValue('baseline-checks'), base: branch !== configValue('default-branch') ? branch : null, stateDir: stateDir() });
        if (a.on) {
          console.log(`baseline: ${a.b.base} at ${a.b.sha.slice(0, 12)}, recorded ${a.b.at}`);
          const at = git(top, 'merge-base', 'HEAD', `origin/${a.b.base}`);
          if (at && at !== a.b.sha) console.log(`note: this branch is on ${at.slice(0, 12)}, not the recorded ${a.b.sha.slice(0, 12)}: an error the base fixed or added since reads differently until you rebase`);
        } else console.log(`baseline: off (${a.why}): the full check`);
        const prefix = commandPrefix();
        let pass = true;
        for (const { dir, cmd } of list) {
          const run = B.runItem({ bin: runBin(), root: top, dir, cmd, lock: lockFor(row), prefix });
          if (!a.on) {
            if (run.out.trim()) console.log(run.out.trimEnd());
            console.log(`${run.code === 0 ? 'PASS' : 'FAIL'} ${dir === '.' ? '' : `${dir}: `}${cmd} (exit ${run.code})`);
            pass &&= run.code === 0;
            continue;
          }
          const entry = a.b.checks?.[name]?.find((e) => e.dir === dir && e.cmd === cmd);
          const r = B.compareRun({ entry, run, root: top, dir, cmd });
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
          const lines = driftLines({ ...configDrift({ config, root }), grants: githubGrantDrift(parsed, ghRepoSettings), budgets: await repoBudgetDrift(parsed), jobKeyed });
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
        if (r.section === '3' && PERMISSION_KEYS[norm(r.label)]) console.log(`perm ${norm(r.label)} = ${permission(norm(r.label))}`);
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
        const [sub, ...rest] = args;
        const [key] = rest;
        const path = machineProfilePath();
        if (sub === 'get' || sub === 'why') {
          const k = String(key ?? '').toLowerCase();
          const v = sub === 'get' ? machineValue(k) : machineWhy(k);
          if (v == null) process.exit(3);
          console.log(v);
          break;
        }
        if (sub === 'wslconfig') {
          // WSL's own page-cache reclaim in the Windows-side .wslconfig: read, or with `set`, set to dropCache.
          if (!wslOrNot()) { console.error('not WSL: .wslconfig is read only on WSL'); process.exit(3); }
          const file = wslconfigPath();
          if (!file) { console.error('the Windows user folder could not be found (cmd.exe /c echo %USERPROFILE%, then wslpath), so .wslconfig is not known'); process.exit(3); }
          const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
          if (key === 'set') {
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
        if (sub === 'calibrate') {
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
          const text = existsSync(path) ? readFileSync(path, 'utf8') : M.BENCH_ONLY_PROFILE;
          console.log(writeWithBackup(path, M.setSizingRows(text, rows)));
          const stored = M.readProfile(path)?.sizing ?? {};
          for (const row of rows) console.log(`  ${row.key}: ${stored[row.key]?.value} (${stored[row.key]?.why})`);
          if (!P.personUseRows((k) => machineValue(k)).on) console.log('person-use is off, so nothing reads these rows until it is on: desk-env machine set person-use=on');
          break;
        }
        if (!['detect', 'propose', 'write', 'set'].includes(sub)) {
          console.error('usage: desk-env.mjs machine detect|propose|write|set <key>=<value>...|calibrate|get <key>|why <key>|wslconfig [set]');
          process.exit(2);
        }
        const profile = machineProfile();
        if (sub === 'set') {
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
            const bad = i > 0 ? M.benchSettingError(k, v) : `"${pair}" is not <key>=<value>`;
            if (bad) { console.error(`nothing written: ${bad}${i > 0 && !M.benchWhy(k) ? `, or a size: ${M.SIZING_KEYS.join(', ')}` : ''}`); process.exit(1); }
            rows.push({ key: k, value: v, why: M.benchWhy(k) });
          }
          if (!rows.length) { console.error('usage: desk-env.mjs machine set <key>=<value>...'); process.exit(2); }
          // Without a profile, one is started holding only these rows: no hardware, so the next detect
          // still offers the whole proposal.
          const text = existsSync(path) ? readFileSync(path, 'utf8') : M.BENCH_ONLY_PROFILE;
          console.log(writeWithBackup(path, M.setSizingRows(text, rows)));
          // Read back from the written file, so what prints is what the readers will get.
          const stored = M.readProfile(path)?.sizing ?? {};
          for (const r of rows) console.log(stored[r.key] ? `  ${r.key}: ${stored[r.key].value} (${stored[r.key].why})` : `  ${r.key}: removed`);
          break;
        }
        const hw = M.gather();
        const proposal = M.propose(hw);
        if (sub === 'detect') {
          for (const k of M.HARDWARE_KEYS) console.log(`${k.padEnd(18)} ${hw[k]}`);
          if (!profile) { console.log(`\nno profile at ${path}: desk-env machine propose shows the sizes it would write`); break; }
          let olderWaiters = [];
          try { olderWaiters = (await import('./leases.mjs')).olderWaiters({ dir: lockDir(), psRows }); } catch { /* unread: none named */ }
          const problems = M.profileProblems(profile, { olderWaiters });
          if (problems.length) console.log(`\nrows in ${path} it cannot read (desk-env machine set <key>=<value> rewrites one):`);
          for (const p of problems) console.log(`  ${p}`);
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
        if (sub === 'propose') {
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
        const drop = [];
        for (let j = 0; j < rest.length; j++) {
          if (rest[j] !== '--drop-override') { console.error(`usage: desk-env.mjs machine write [--drop-override <key>]...: "${rest[j]}" is not one`); process.exit(2); }
          const k = String(rest[++j] ?? '').trim().toLowerCase();
          if (!M.isOverride(profile?.sizing?.[k]) || !M.isSizingKey(k)) { console.error(`nothing written: \`${k}\` is not an override in ${path}`); process.exit(1); }
          drop.push(k);
        }
        console.log(writeWithBackup(path, M.renderProfile(hw, M.rewrittenSizing(profile, proposal, drop), new Date().toISOString().slice(0, 10))));
        for (const k of drop) console.log(`dropped override ${k}: now ${proposal.find((s) => s.key === k).value}, as proposed`);
        for (const o of M.sizingOverrides(profile, proposal).filter((x) => !drop.includes(x.key))) {
          console.log(`kept override ${o.key}: ${o.value} (the rules propose ${o.proposed}); desk-env machine write --drop-override ${o.key} drops it`);
        }
        break;
      }
      case 'costs': {
        const [sub, ...rest] = args;
        const C = await import('./costs.mjs');
        const path = costsPath();
        const saved = C.readCosts(path);
        if (sub === 'show') {
          if (!saved.exists) { console.log(`no cost sources (no file at ${path}): /desk-setup costs records them`); break; }
          if (rest.includes('--json')) { console.log(JSON.stringify({ names: C.costsByName(saved), budget: saved.budget, logins: saved.logins }, null, 2)); break; }
          for (const l of C.proposalLines(saved)) console.log(l);
          break;
        }
        if (!['detect', 'propose', 'write'].includes(sub)) {
          console.error('usage: desk-env.mjs costs detect|propose|write|show [--name <supplier>:<key>=<name>] [--drop <supplier>:<key>] [--actions-budget <usd>] [--credit <profile>=<usd>@<YYYY-MM-DD>]');
          process.exit(2);
        }
        const edits = C.parseEdits(sub === 'detect' ? [] : rest);
        const found = await C.detect({ repos: configuredRepos() });
        if (sub === 'detect') {
          console.log(`github (gh signed in as ${found.login ?? 'nobody: gh auth login'}):`);
          for (const r of found.repos) console.log(`  ${r.ghRepo}  (repo ${r.slug})`);
          console.log(`vercel (${found.vercel.auth}):${found.vercel.error ? ` ${found.vercel.error}` : ''}`);
          for (const t of found.vercel.teams) console.log(`  ${t.slug}  ${t.id}  plan ${t.plan}  projects: ${t.projects.join(', ') || 'none'}`);
          console.log(`aws (${found.aws.path}):${found.aws.error ? ` ${found.aws.error}` : ''}`);
          for (const p of found.aws.profiles) console.log(`  ${p}`);
          break;
        }
        const proposal = C.propose({ found, saved, edits, today: new Date().toISOString().slice(0, 10) });
        if (sub === 'propose') {
          for (const w of [found.vercel.error && `vercel: ${found.vercel.error}`, found.aws.error && `aws: ${found.aws.error}`].filter(Boolean)) console.log(`warning: ${w}`);
          for (const l of C.proposalLines(proposal)) console.log(l);
          console.log(`\nnothing written: desk-env costs write with the same options saves this to ${path}`);
          break;
        }
        // write: overwrites; /desk-setup costs runs it only after the user confirms the proposal.
        console.log(writeWithBackup(path, C.renderCosts(proposal)));
        break;
      }
      case 'logins': {
        const [sub, ...rest] = args;
        const L = await import('./logins.mjs');
        const path = subscriptionsPath();
        let subs = L.readSubscriptions(path);
        const json = rest.includes('--json');
        if (sub === 'list') {
          // A file still in the older rules is written once as one default per tool and the rest unused.
          const was = subs;
          subs = L.migrateSubscriptions(was);
          if (L.needsMigration(was) && !was.errors.length && process.env.DESK_AUTOPILOT_WORKER !== '1') {
            const text = L.renderSubscriptions(subs.logins.filter((l) => l.source === 'file'), subs.removed, L.restOf(subs));
            const wrote = writeWithBackup(path, text, { dated: true });
            console.error(`${path}: now records one default per tool and every other login as unused; ${wrote}`);
            for (const l of L.migrationLines(was, text)) console.error(l);
          }
          if (json) console.log(JSON.stringify({ file: path, exists: subs.exists, errors: subs.errors, logins: subs.logins.map(L.loginJson) }, null, 2));
          else for (const l of L.listLines(subs, path)) console.log(l);
          break;
        }
        if (sub === 'check') {
          const r = L.checkLogins(subs);
          // Each Claude login desk may start work on, and the configured repos' checkouts it has a
          // first-run prompt still to answer for.
          const checkouts = repoCheckouts();
          const trust = r.logins.filter((l) => l.tool === 'claude' && l.rule !== 'off').map((l) => ({ login: l, repos: L.untrustedRepos(l, checkouts) }));
          if (json) {
            console.log(JSON.stringify({ file: path, exists: r.exists, errors: r.errors, logins: r.logins.map(L.loginJson), usable: r.usable.map((l) => `${l.tool}:${l.name}`),
              untrusted: Object.fromEntries(trust.map((x) => [x.login.name, x.repos.map((u) => u.slug)])) }, null, 2));
            break;
          }
          // Outside a configured repo the row cannot be read, and the machine profile's figure stands.
          let at;
          try { at = fallbackAt(); } catch { at = fallbackAt(machineValue('fallback-login-pct')); }
          for (const l of L.checkLines(r, path, { fallbackAt: at.pct })) console.log(l);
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
        if (sub === 'set' && rest.length >= 3) {
          const [tool, name, ...rule] = rest;
          const r = L.setRule(subs, { tool, name, rule: rule.join(' '), check: () => L.checkLogins(subs), repos });
          console.log(writeWithBackup(path, r.text));
          console.log(`${tool} ${name}: ${r.login.rule === 'off' ? 'off' : r.login.stored === 'fallback' ? 'fallback: new work of the repos following the default starts here while the default is full' : 'unused'}`);
          break;
        }
        if (sub === 'default' && rest.length === 2) {
          const [tool, who] = rest;
          const r = L.setDefault(subs, { tool, who });
          console.log(writeWithBackup(path, r.text));
          console.log(`${tool} ${r.login.name}: default${r.was ? `; ${r.was.name}: unused` : ''}`);
          break;
        }
        if (sub === 'remove' && rest.length === 2) {
          const [tool, name] = rest;
          const r = L.removeLogin(subs, { tool, name, check: () => L.checkLogins(subs), repos });
          console.log(writeWithBackup(path, r.text));
          console.log(`${tool} ${name}: removed; ${r.login.folder} and its sign-in are left as they are`);
          break;
        }
        if (sub === 'pin' && rest.length === 2 && rest[0] === 'claude') {
          const r = L.pinLogin(subs, { tool: 'claude', name: rest[1], check: () => L.checkLogins(subs) });
          console.log(writeWithBackup(path, r.text, { dated: r.migrated }));
          if (r.migrated) for (const l of L.migrationLines(subs, r.text)) console.log(l);
          console.log(`claude ${r.login.name}: pinned to ${r.login.account}, ${L.ruleWord(r.login)}`);
          break;
        }
        if (sub === 'fee' && rest.length >= 3) {
          const [tool, name, fee, ...plan] = rest;
          const r = L.setFee(subs, { tool, name, fee, plan: plan.join(' ') });
          console.log(writeWithBackup(path, r.text));
          console.log(`${tool} ${name}: ${r.login.fee ? `${r.login.fee.plan}, $${r.login.fee.usd.toFixed(2)} a month` : 'fee not set'}`);
          break;
        }
        if (sub === 'migrate' && rest.length === 0) {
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
        const [sub, ...rest] = args;
        const L = await import('./logins.mjs');
        const path = subscriptionsPath();
        const subs = L.readSubscriptions(path);
        const json = args.includes('--json');
        const shown = (r) => ({ email: r.email, source: r.source, login: r.login?.name ?? null, folder: r.login?.folder ?? null, configDir: r.login?.configDir ?? null });
        // A refusal from logins.mjs, named as this command's, exit 4.
        const said = (fn) => { try { return fn(); } catch (e) { throw e instanceof DeskConfigError ? e : new DeskConfigError(`desk-env subscription ${sub}: ${e.message.replace(/^logins: /, '')}`); } };
        const roleWord = (v) => { if (!L.ROLES.includes(v)) throw new DeskConfigError(`desk-env subscription ${sub}: the role is coding or reviews, not "${v}"`); return v; };
        const nothing = (why) => new DeskConfigError(`desk-env subscription ${sub}: ${why}; nothing changed`);
        if (sub === 'list' && rest.every((a) => a === '--json')) {
          const now = migratedSubs(L, readSubs(L, path), path);
          const roles = L.subscriptionRoles(now, configuredRepos().map((r) => r.slug));
          if (json) {
            console.log(JSON.stringify({ file: path, exists: now.exists, errors: now.errors, subscriptions: roles.rows.map(L.subscriptionJson),
              repos: roles.repos.map((r) => ({ slug: r.slug, coding: r.coding.sub?.n ?? null, coding_pinned: r.coding.pinned, reviews: r.reviews.sub?.n ?? null, reviews_pinned: r.reviews.pinned, same_reviewer: r.same })) }, null, 2));
          } else for (const l of L.subscriptionLines(now, roles, path)) console.log(l);
          break;
        }
        if (sub === 'set' && rest.length === 2) {
          const r = await setRepoSubscription(rest[0], rest[1]);
          console.log(`${r.slug}: Subscription ${r.now} (was ${r.was})`);
          // The switch stands; what its login has still to answer for the repo's checkout is said.
          for (const l of untrustedLines(untrustedByLogin(L, L.readSubscriptions(path), { only: r.slug }))) console.log(l);
          break;
        }
        if (sub === 'set' && rest.length === 3) {
          const slug = repoNamed(rest[0], sub);
          const role = roleWord(rest[1]);
          const read = readSubs(L, path);
          const target = rest[2] === 'default' ? null : said(() => L.subscriptionAt(read, rest[2]));
          const why = target && L.takeRefusal(target, role);
          if (why) throw nothing(why);
          const now = migratedSubs(L, read, path);
          const r = said(() => L.setRepoPin(now, { slug, role, pin: target && L.pinOf(target) }));
          console.log(writeWithBackup(path, r.text));
          console.log(`${slug}: ${role} ${target ? `pinned to ${L.subLabel(target)}` : 'follows the default'}${r.was ? ` (was ${L.pinWord(r.was)})` : ''}`);
          if (role === 'coding') for (const l of untrustedLines(untrustedByLogin(L, L.readSubscriptions(path), { only: slug }))) console.log(l);
          break;
        }
        if (sub === 'default' && rest.length === 2) {
          const role = roleWord(rest[0]);
          const read = readSubs(L, path);
          const target = said(() => L.subscriptionAt(read, rest[1]));
          const why = L.takeRefusal(target, role);
          if (why) throw nothing(why);
          const r = said(() => (role === 'coding' ? L.setCodingDefault(read, target) : L.setReviewsDefault(read, target)));
          console.log(writeWithBackup(path, r.text));
          const was = r.was && L.numbered(read).find((s) => s.tool === r.was.tool && s.dir === r.was.dir);
          console.log(`${role}: ${L.subLabel(target)} is the default${was ? `; ${L.subLabel(was)} no longer is` : ''}`);
          break;
        }
        if (sub === 'add' && rest.length === 2) {
          if (rest[0] !== L.GO) throw new DeskConfigError(`desk-env subscription add: a Claude or Codex subscription is added by signing a folder in (desk-q view 6, a); this adds ${L.GO} <name>`);
          const read = readSubs(L, path);
          const r = said(() => L.addGo(read, rest[1]));
          console.log(writeWithBackup(path, r.text));
          const s = L.numbered(L.readSubscriptions(path)).find((x) => x.tool === L.GO && x.name === rest[1]);
          console.log(`${L.subLabel(s)}: added. Put its API key in ${L.tilde(s.dir)}, open to you only (chmod 600); desk never shows it.`);
          break;
        }
        if (sub === 'remove' && rest.length === 1) {
          const read = readSubs(L, path);
          const target = said(() => L.subscriptionAt(read, rest[0]));
          if (target.tool === L.GO) {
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
        if ((sub === 'models' && rest.filter((a) => a !== '--json').length === 1) || (sub === 'model' && rest.length === 2)) {
          const read = readSubs(L, path);
          const target = said(() => L.subscriptionAt(read, rest[0]));
          if (target.tool !== L.GO) throw nothing(`only an OpenCode Go subscription takes a model, and ${L.subLabel(target)} is a ${L.KIND_LABEL[target.tool]} subscription`);
          const benched = benchedModels();
          if (sub === 'model') {
            const model = rest[1].includes('/') ? rest[1] : `${L.GO}/${rest[1]}`;
            if (!L.isGoModel(model)) throw nothing(`${model} is not an OpenCode Go model, and ${L.subLabel(target)} sends its key to OpenCode Go alone: choose one of desk-env subscription models ${rest[0]}`);
            if (!benched.has(model.toLowerCase())) throw nothing(`${model} has not been benched, and desk codes only on a benched model: bench it first (/desk-bench)`);
            console.log(writeWithBackup(path, said(() => L.setGoModel(read, target, model))));
            console.log(`${L.subLabel(target)}: codes with ${model}`);
            break;
          }
          const url = process.env.DESK_OPENCODE_MODELS_URL || L.GO_MODELS_URL;
          let ids;
          try {
            const body = url.startsWith('file:') ? JSON.parse(readFileSync(fileURLToPath(url), 'utf8'))
              : await (async () => { const res = await fetch(url, { signal: AbortSignal.timeout(20000) }); if (!res.ok) throw new Error(`it answered HTTP ${res.status}`); return res.json(); })();
            ids = L.goModelIds(body);
          } catch (e) { throw new DeskConfigError(`desk-env subscription models: OpenCode's model list at ${url} could not be read: ${e.message}`); }
          const rows = ids.map((model) => ({ model, benched: benched.has(model.toLowerCase()), current: model === target.model }));
          if (json) console.log(JSON.stringify({ subscription: target.n, models: rows }, null, 2));
          else for (const r of rows) console.log(`${r.model}  ${r.benched ? 'benched' : 'not benched'}${r.current ? `  (${L.subLabel(target)} codes with it)` : ''}`);
          break;
        }
        if (sub === undefined || (sub === '--json' && !rest.length)) {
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
        if (sub === 'cloud-trust' && !rest.length) {
          // The first-run prompts a cloud start of this repo would wait on, under each login
          // that may start its cloud sessions (its Subscription's, and a default's fallback), from each
          // login's .claude.json, read only. Each is printed with the command that answers it from the
          // checkout. Exit 1 while any is unanswered.
          const r = thisRepoSubscription(L, subs);
          const checkout = repoRoot();
          let open = 0;
          for (const login of [r.login, r.fallback].filter(Boolean)) {
            const g = L.firstRunGaps(login, checkout);
            if (g.unread) console.log(`${login.name}: ${g.file} could not be read (${g.unread}), so its answers are unknown`);
            else if (!g.gaps.length) console.log(`${login.name}: ${L.tilde(checkout)} is trusted, nothing to answer`);
            else { open += 1; const f = L.firstRunFix(g.gaps, login, checkout); console.log(`${login.name}: a cloud start would wait on ${f.names}. Run this once in a terminal: ${f.fix}`); }
          }
          if (!r.login) console.log(`no login: ${r.from} names ${r.email}, which is not one of this computer's subscriptions`);
          process.exitCode = open || !r.login ? 1 : 0;
          break;
        }
        console.error('usage: desk-env.mjs subscription [--json] | list [--json] | set <repo> <coding|reviews> <n|default> | set <slug> <default|email> | default <coding|reviews> <n> | add opencode-go <name> | remove <n> | models <n> [--json] | model <n> <model> | cloud-trust');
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
      default:
        console.error(deskEnvUsage());
        process.exit(2);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(e instanceof NoRepoConfigError ? 3 : e instanceof DeskConfigError ? 4 : 1);
  }
}
