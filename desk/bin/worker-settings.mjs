#!/usr/bin/env node
// Generate the --settings file for a headless worker or a triage pass.
//
//   worker-settings.mjs worker --ticket <TICKET> --wt <worktree> --out <file>
//                              [--branch <branch>] [--database <name|none|shared>] [--dry]
//   worker-settings.mjs triage --ticket <TICKET> --out <file>
//
// Prints one `CONFIG_DENIED: <§3 key> (<setting>)` line per capability the user's config §3 does not
// grant, so the spawner can tell the worker what it must park on instead of attempting; one
// `CONFIG_GRANT: <command>` line per one-off grant the person approved in an answer (batch-state.mjs),
// allowed exactly once; one `CONFIG_WARN: <text>` line per configured command that could not be allow-listed;
// one `CONFIG_READ_REPO: <owner/name> at <path>` line per clone the worker may read; and, in worker
// mode, one `TOOLCHAIN_PROBE: <command>` line per toolchain binary: the harmless `<bin> --version`
// (behind §4 Command prefix) the preflight runs to prove each allow rule actually executes.
//
// THE MODEL: an explicit allow-list. The worker runs under `dontAsk`, which refuses anything no allow
// rule matches, so safety comes from what is ALLOWED, and the deny list is a second line for the forms
// that matter most. Nothing is allowed wholesale that can run another program or change git's or gh's
// own configuration:
//   - git: named read and local-write subcommands only (status, diff, log, show, add, commit, restore,
//     checkout/switch, rebase, merge, fetch, clean, rm, mv, ...). `git push` exists only as exact rules for the
//     ticket's own branch (--branch). The reads and local writes are also allowed as
//     `git -C <this worktree> <subcommand>`, by the path given or its real path.
//     `git config`, `git -c`, `git -C` anywhere else, aliases (any unknown subcommand), `git stash`,
//     `rebase --exec` and `--upload-pack` are refused.
//   - gh: named read subcommands, plus `pr create --draft`, `pr edit` (and pr-body.mjs swap and
//     write, its redirect-free form), `pr comment`, `pr review`,
//     `pr update-branch`, `run rerun` each only where its §3 row is `yes`, and `workflow run` only as
//     the exact §4 Worker workflows commands on the ticket's own branch, or through dispatch.mjs,
//     which holds an entry's `-f key=~<regex>` inputs to their regex. `gh api` (any method) and
//     `gh alias` are denied: a GET cannot be told from a write by prefix. `desk-gh read` is the
//     read-only `gh api`: it parses its arguments and refuses a mutation or a non-GET method itself.
//     `review-post.mjs` posts the self-review as §4 Review account under §3 pr-self-review-comment, and
//     a `GH_CONFIG_DIR=` or gh token variable anywhere in a command is denied.
//   - the toolchain: the exact §4 command items (and their `<pm> run <script>` twins), behind §4
//     Command prefix where there is one; never the package manager, the prefix binary, node or python
//     by name. Each item also runs as `with-lock.sh <lock> [--cwd <dir>] -- <cmd>` (`nolock` for a
//     row with no lock); an item with a directory runs only that way.
//   - database migrate and seed only where setup-worktree provisioned a per-ticket database.
//
// WHAT PREFIX RULES CANNOT STOP, said plainly: a worker edits code and then runs the repo's own test,
// build and dev commands, and git runs the repo's own hooks; all of that executes code the worker
// wrote. The allow-list stops the ordinary command forms (pushing elsewhere, merging, rewriting git
// or gh config, reaching another worktree, a production database URL) and leaves the rest to the
// worker contract, the preflight, and the orchestrator reviewing every PR before it merges. Also:
// the allowed local git subcommands (fetch, checkout, switch) can move a local branch that no
// worktree has checked out (git refuses for any branch that is); nothing local reaches the remote
// except the exact pushes of the ticket's own branch. And a rule matches the command string, so
// output redirection inside an allowed command is the harness's to police, not this list's.
//
// Hard-won details, each of which failed silently once:
//   - A worker's fs access is scoped to its cwd, and `.claude/` is write-protected, so the skills
//     tree and its own state dir both need explicit grants (additionalDirectories, for reading).
//   - Neither permission mode is sufficient alone. `acceptEdits` auto-approves edits but denies Bash;
//     `dontAsk` allows allow-listed Bash but denies edits. So grant BOTH explicitly: Edit/Write
//     scoped to the worktree, plus the Bash allow-list. Deny still wins over allow.
//   - File rules are Edit(...) only. Claude Code matches every file-writing tool against Edit rules
//     and IGNORES Write(...) rules (it says so at startup), so a Write deny protects nothing.
//   - Absolute paths in Edit rules need a DOUBLE leading slash: Edit(//abs/...) is honoured,
//     Edit(/abs/...) is SILENTLY IGNORED, in both directions.
//   - Workers are launched with --setting-sources "" (spawn-worker.sh, triage.sh), so the user's own
//     settings, which may allow Bash(*), never widen this list. That also drops the user-level
//     attribution hook, so it is re-registered here. The named review agents alone come back, as
//     spawn-worker.sh's --agents file (worker-agents.mjs), which adds no permission or hook.
//   - A malformed --settings file is silently IGNORED in --print mode, handing the worker full
//     permissions while looking locked down. So this validates before writing.
//   - A denial reported by a worker may be the FILESYSTEM sandbox, not the rule list: /tmp (locks)
//     and /proc (meminfo) sit outside the worktree and need additionalDirectories.
//   - Bash rules match the command string as written. A binary allowed by name AND by absolute
//     path must be DENIED by both too, or `/usr/bin/git push` walks past a `git push` deny. So every
//     rule for a binary, allow or deny, is built by `bash()` below; never write one by hand.
import { baseRefspec } from './base-fix.mjs';
import {
  grantPush,
  ticketDbs,
} from './batch-state.mjs';
import { mergeFixRows } from './config-schema.mjs';
import * as E from './desk-env.mjs';
import {
  envFileRels,
  wrappersFile,
} from './desk-lines.mjs';
import {
  hasRegex,
  parseWorkflowItem,
} from './dispatch.mjs';
import { ENV_FILE_NAMES } from './env-secrets.mjs';
import { parseEvidenceRow } from './evidence.mjs';
import { parseRecipe } from './preview-db.mjs';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { platform } from 'node:os';
import {
  dirname,
  join,
  resolve,
} from 'node:path';

const [mode, ...rest] = process.argv.slice(2);
const opt = {};
for (let i = 0; i < rest.length; i++) {
  const k = rest[i];
  if (k === '--dry') opt.dry = true;
  else if (k.startsWith('--')) opt[k.slice(2)] = rest[++i];
}
if (!['worker', 'triage'].includes(mode) || !opt.ticket || !opt.out || (mode === 'worker' && !opt.wt)) {
  console.error('usage: worker-settings.mjs worker --ticket <TICKET> --wt <worktree> --out <file> [--branch <b>] [--database <db|none|shared>] [--dry]\n       worker-settings.mjs triage --ticket <TICKET> --out <file>');
  process.exit(2);
}
if (!E.SAFE_ID.test(opt.ticket) || opt.ticket.includes('..')) { console.error(`FAIL: ticket '${opt.ticket}' is not a safe id`); process.exit(2); }

const which = (bin) => {
  try { return execFileSync('sh', ['-c', 'command -v "$1"', '_', bin], { encoding: 'utf8' }).trim(); }
  catch { return ''; }
};
const abs = (p) => `/${p}`; // absolute path p -> //p, the only form the Edit/Write matcher honours
const tilde = (p) => (p.startsWith(`${E.HOME}/`) ? `~${p.slice(E.HOME.length)}` : null);
const formsCache = new Map();
// Every spelling a binary can be invoked by: bare name, the absolute path `command -v` resolves, and
// that path with ~ for $HOME.
const forms = (bin) => {
  if (!formsCache.has(bin)) {
    const out = [bin];
    const path = which(bin);
    if (path && path.startsWith('/')) out.push(path);
    const t = path && tilde(path);
    if (t) out.push(t);
    formsCache.set(bin, [...new Set(out)]);
  }
  return formsCache.get(bin);
};
// Three rule shapes, and mixing them fails silently (verified with `claude -p`):
//   - a pattern with no `*` is a PREFIX and gets `:*`:        Bash(git status:*)
//   - a pattern with a `*` is a GLOB and is written verbatim:  Bash(git * --upload-pack*)
//   - an EXACT rule has neither and matches only that string: Bash(git push origin fix/ABC-1)
// A rule with a `*` in the middle that also ends in `:*` never matches anything. `*` can match empty,
// so the spaces around it are part of the pattern. Never glob a short flag as `*-f*`: it matches
// branch names like `fix/ABC-1-foo`.
const rule = (f, pat) => (pat.includes('*') ? `Bash(${f}${pat})` : `Bash(${f}${pat}:*)`);
const bash = (bin, ...subs) => (subs.length ? subs : ['']).flatMap((sub) => forms(bin).map((f) => rule(f, sub)));
const exact = (bin, tail) => forms(bin).map((f) => `Bash(${f}${tail})`);
// A short flag anywhere in the arguments after `lead`, without matching it inside another word.
const shortFlag = (lead, flag) => [`${lead} ${flag}*`, `${lead} * ${flag}`, `${lead} * ${flag} *`];

// ---- this repo's config ----------------------------------------------------------------------
// A config row desk-env.mjs does not know yet (it throws on an unknown id) reads as unset.
const cfg = (id) => { try { return E.configValue(id); } catch { return null; } };
// A row desk-env refuses (`none` beside other items) fails here too: `none` is never a command.
const cfgList = (id) => {
  try { const v = E.configValues(id); return v && !E.isNone(v) ? v : []; }
  catch (e) {
    if (e instanceof E.DeskConfigError) { console.error(`FAIL: ${e.message}`); process.exit(1); }
    return [];
  }
};
const isNone = (v) => v != null && /^none\b/i.test(String(v).trim());
const BIN_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
// Words never probed with `--version` (not toolchain binaries).
const NOT_A_TOOL = new Set(['cd', 'source', '.', 'env', 'exec', 'time', 'nohup']);
// Porting check: `bun` below is one entry in a generic list of package managers §4 may name as
// forbidden, not a default toolchain. Nothing is allowed from this list; it only feeds deny rules.
const KNOWN_PMS = ['npm', 'npx', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'deno', 'uv', 'uvx', 'pip', 'pip3', 'pipx', 'poetry', 'pdm', 'hatch', 'cargo', 'go', 'gradle', 'mvn', 'bundle', 'composer', 'mix'];

const prefixRaw = cfg('command-prefix');
const PREFIX = prefixRaw && !isNone(prefixRaw) ? prefixRaw.trim() : '';
const pmItems = cfgList('package-manager');
const pmRaw = pmItems.join(' ');
const PM = pmItems.length ? (/^[^\s,;(]+/.exec(pmItems[0].trim())?.[0] ?? '') : '';
// "pnpm (npm, npx forbidden)" / `pnpm` `npm is forbidden`: every known package manager named after
// the primary one, in a value that says forbidden/blocked/never/not allowed, is denied.
const FORBIDDEN = pmRaw && /forbid|block|never|not allowed|banned|disallow/i.test(pmRaw)
  ? KNOWN_PMS.filter((b) => b !== PM && new RegExp(`(^|[^A-Za-z0-9_-])${b}([^A-Za-z0-9_-]|$)`).test(pmRaw.slice(PM.length)))
  : [];

// Which database the worktree was given (setup-worktree.sh's `database=` line). Migrate and seed
// write to a database, so they are allowed only against a per-ticket one.
// With an app per database it lists each app's, joined by commas.
const DATABASES = ticketDbs(opt.database ?? 'none');
const HAS_TICKET_DB = DATABASES.length > 0;
const PG_CONTAINER = /^postgres container\s+(\S+)$/i.exec((cfg('local-db') ?? '').trim())?.[1] ?? null;

// The §4 command rows a worker may run; the lock each takes when wrapped by with-lock.sh is E.lockFor.
// desk-pr runs each PR-description check with the body file appended, so its prefix rule fits as is.
// §4 Codegen (e.g. `pnpm prisma generate`) takes no lock: it is short and writes only the worktree.
// Each §4 Pre-push checks item is allowed on its own too, beside the pre-push script that runs them all
// (the lock it takes is settled below, once twins() can say which commands are the same).
const TOOL_IDS = [...E.WORKER_COMMAND_IDS, 'pre-push-checks'].filter((id) => HAS_TICKET_DB || !['db-migrate-cmd', 'seed-cmd'].includes(id));
const warns = [];
const items = [];
for (const id of TOOL_IDS) {
  for (const raw of cfgList(id)) {
    const { dir, cmd } = E.parseCommandItem(raw);
    const why = E.commandItemProblem(cmd);
    if (why) { warns.push(`§4 ${E.CONFIG_ROWS[id].row} item "${raw}" ${why}`); continue; }
    const bin = cmd.split(/\s+/)[0];
    items.push({ id, dir, cmd, bin });
  }
}
// `<pm> run <script>` and `<pm> <script>` are the same command for pnpm, yarn and bun (and for npm's
// lifecycle scripts), so allow the twin of each configured form.
const PM_BUILTINS = new Set(['install', 'i', 'add', 'remove', 'rm', 'exec', 'dlx', 'x', 'run', 'create', 'init', 'publish', 'link', 'unlink', 'update', 'up', 'upgrade', 'config', 'set', 'env', 'store', 'patch', 'pack']);
function twins(cmd) {
  const w = cmd.split(/\s+/);
  if (w[0] !== PM || w.length < 2) return [cmd];
  const npmLife = new Set(['test', 'start', 'stop', 'restart']);
  if (w[1] === 'run' && w[2] && !w[2].startsWith('-')) {
    if (PM !== 'npm' || npmLife.has(w[2])) return [cmd, [w[0], ...w.slice(2)].join(' ')];
  } else if (!w[1].startsWith('-') && !PM_BUILTINS.has(w[1]) && (PM !== 'npm' || npmLife.has(w[1])) && ['pnpm', 'yarn', 'bun', 'npm'].includes(PM)) {
    return [cmd, [w[0], 'run', ...w.slice(1)].join(' ')];
  }
  return [cmd];
}
// A pre-push item that is another row's item (a Typecheck or Unit tests item, say), by any twin and
// however its directory is spelled, is left to that row; one that extends a locked row's item with
// arguments, or that a locked row's item extends (its prefix rule would match that item), takes that
// row's lock. Where such rows take different locks, no one lock is right for every command its
// prefix rule matches, so the item is left to those rows too. Either way a locked command never
// gains a `nolock` form, or another lock's. Of the rest, an item whose command names `typecheck` (a
// filtered typecheck is as heavy as the full one) takes `tsc`, and the others `nolock`, as
// pre-push.sh's lock_for runs them.
const normDir = (d) => d.replace(/^(\.\/)+/, '').replace(/\/+$/, '') || '.';
for (let i = items.length - 1; i >= 0; i--) {
  const p = items[i];
  if (p.id !== 'pre-push-checks') continue;
  const forms = twins(p.cmd);
  const rows = items.filter((x) => x.id !== 'pre-push-checks' && normDir(x.dir) === normDir(p.dir));
  if (rows.some((x) => twins(x.cmd).some((c) => forms.includes(c)))) { items.splice(i, 1); continue; }
  const near = rows.filter((x) => E.lockFor(x.id) !== 'nolock' && twins(x.cmd).some((c) => forms.some((f) => f.startsWith(`${c} `) || c.startsWith(`${f} `))));
  const locks = new Set(near.map((x) => E.lockFor(x.id)));
  // Near a lock-only row's item (§4 Lint, §4 Storybook), its bare prefix rule would run that row bare.
  p.lockOnly = near.some((x) => E.LOCK_ONLY.has(x.id));
  if (locks.size > 1) items.splice(i, 1);
  else if (locks.size) p.lock = [...locks][0];
  else if (p.cmd.includes('typecheck')) p.lock = 'tsc';
}
const withPrefix = (c) => [c, ...(PREFIX ? [`${PREFIX} ${c}`] : [])];

const STATE = E.stateDir();
const BIN = E.binDir();
const BIN_FORMS = [BIN, ...(tilde(BIN) ? [tilde(BIN)] : [])];
const VERDICT = `${E.skillsDir()}/desk-review/bin/verdict.mjs`;
const RANGE = `${E.skillsDir()}/desk-review/bin/review-range.mjs`;
const T = opt.ticket;
const allow = [];
const deny = [];
const dirs = new Set([STATE, E.skillsDir()]);
const denied = [];
const granted = [];

// Read-only commands, each with the forms that would make it write or execute denied. Deliberately
// absent: sed and awk (both can execute: GNU sed `e`, awk `system()`), cp and mv (they write anywhere,
// past the Write rules), sort and uniq (`--compress-program`, output files), xargs, tee.
const READS = ['rg', 'grep', 'find', 'ls', 'cat', 'head', 'tail', 'wc', 'diff', 'jq', 'pwd', 'basename', 'dirname', 'realpath', 'stat', 'du', 'file', 'tr', 'cut'];
// A worker's (not triage's): echo, printf and true write only to stdout; a redirect after one is a
// file write, which the harness polices.
const STDOUT = ['echo', 'printf', 'true'];
const READ_DENY = [
  ...bash('rg', ' *--pre*'),
  ...bash('find', ' *-exec*', ' *-execdir*', ' *-ok *', ' *-okdir*', ' *-delete*', ' *-fprint*', ' *-fls*'),
];
// This repo's credentials directory (the Jira token): the token is denied to the Read tool by name,
// and every read command is denied an argument naming the directory, absolute or from $HOME.
const CREDS = E.credsDir();
// A path as a command may spell it: absolute, and under $HOME also from `~`, `$HOME`, `${HOME}` and `"$HOME"`.
const homeForms = (p) => [p, ...(tilde(p) ? [tilde(p), ...['$HOME', '${HOME}', '"$HOME"'].map((h) => `${h}${p.slice(E.HOME.length)}`)] : [])];
const credForms = !CREDS ? [] : homeForms(CREDS);
const CREDS_DENY = !CREDS ? [] : [`Read(${abs(CREDS)}/*token*)`, ...READS.flatMap((b) => bash(b, ...credForms.map((c) => ` *${c}*`)))];
// The user's cloud and tool credential files, which an SDK reads when no profile or path is set: denied
// to the Read tool, and to every read command by an argument naming one, as the env files are.
const CLOUD_FILES = ['.aws', '.config/gcloud', '.azure', '.kube', '.docker/config.json', '.netrc', '.config/gh/hosts.yml'];
const CLOUD_DENY = [
  ...CLOUD_FILES.flatMap((f) => [`Read(${abs(join(E.HOME, f))})`, `Read(${abs(join(E.HOME, f))}/**)`]),
  ...READS.flatMap((b) => bash(b, ...CLOUD_FILES.map((f) => ` */${f}*`))),
];
// The product's env files, where its keys live in the main checkout: the dotenv names that hold them
// and each §4 Env files path, denied to the Read tool (and so to Grep and Glob) in the main checkout,
// in the given worktrees and anywhere, and to every read command by an argument naming one. A
// worktree's copy holds no key already (copy-env.sh). A Bash read outside the directories a worker is
// granted, the main checkout included, is refused by Claude Code itself, a recursive one too.
// `.env.example` and the like stay readable to the Read tool: they hold no values.
const ENV_FILES = envFileRels(cfgList('env-files'));
const envDeny = (dirs) => [
  ...ENV_FILE_NAMES.flatMap((n) => [`Read(${abs(`/**/${n}`)})`, ...dirs.flatMap((d) => [`Read(${abs(`${d}/${n}`)})`, `Read(${abs(`${d}/**/${n}`)})`])]),
  ...ENV_FILES.flatMap((rel) => dirs.map((d) => `Read(${abs(`${d}/${rel}`)})`)),
  ...READS.flatMap((b) => bash(b, ' */.env*', ' .env*', ' * .env*', ' *".env*', " *'.env*", ' *=.env*',
    ...[...new Set(ENV_FILES.map((p) => p.split('/').pop()))].filter((n) => !n.startsWith('.env')).map((n) => ` *${n}*`))),
];
const MAIN_ROOT = (() => { try { return E.repoRoot(); } catch { return null; } })();

// git subcommands that read, or write only inside this worktree. Anything else, including an alias,
// matches no allow rule and is refused. `branch` is a writer with listing modes: `--show-current` and
// `--list` refuse a delete, rename or copy beside them, but `-r -d origin/x` deletes, so `-a` and `-r`
// are exact rules and anything wider goes through `for-each-ref`.
const GIT_READ = [' status', ' diff', ' log', ' show', ' rev-parse', ' rev-list', ' merge-base', ' merge-tree', ' ls-files',
  ' ls-tree', ' for-each-ref', ' grep', ' blame', ' describe', ' cat-file', ' branch --show-current', ' branch --list',
  ' worktree list', ' remote -v', ' remote get-url', ' check-ignore', ' range-diff'];
const GIT_READ_EXACT = [' branch -a', ' branch -r'];
// `rm` and `mv` touch only tracked paths of this worktree: git refuses a path outside the repository,
// and `-C`, `--git-dir` and `--work-tree` are denied below. `reset` moves only this worktree's branch
// and index (`--soft`, `--mixed`, paths); `--hard` and `--merge`, which discard work, are denied below.
const GIT_LOCAL = [' add', ' commit', ' restore', ' checkout', ' switch', ' merge', ' fetch', ' clean', ' rm', ' mv', ' reset'];
// `rebase` takes bundled short flags (`-qx cmd` runs cmd), so it is allowed only in these exact forms,
// and onto the base only while the branch could be pushed afterwards (REBASE, below).
const GIT_REBASE = [' rebase --continue', ' rebase --abort', ' rebase --skip', ` rebase origin/${E.defaultBranch()}`];
// The ways a permitted git subcommand could reach outside it: another repo or config, an external
// program, an output file anywhere.
const GIT_DENY = [
  ' config', ' -c*', ' -C*', ' --git-dir*', ' --work-tree*', ' --exec-path*', ' --namespace*', ' --config-env*',
  ' stash', ' worktree add', ' worktree remove', ' worktree move', ' submodule', ' filter-branch', ' update-ref',
  ' * --upload-pack*', ' * --receive-pack*', ' *--exec=*', ' rebase *--exec*', ...shortFlag(' rebase', '-x'),
  ' *--output*', ' grep *--open-files-in-pager*', ...shortFlag(' grep', '-O'),
  // `git diff --no-index` prints any two files, an env file included; `--no-i` is its shortest prefix.
  // A path that climbs out of the tree (`git diff ../x .env`) implies it. `git blame --contents <file>`
  // prints any file too (`--con` is its shortest prefix).
  ' *--no-i*', ' diff *../*', ' blame *--con*',
  // git takes any unique prefix of a long option, so `--har` is `--hard` and `--me` is `--merge`.
  ' reset *--h*', ' reset *--me*',
];
const GH_READ = [' pr view', ' pr list', ' pr checks', ' pr diff', ' run view', ' run list', ' issue view', ' repo view'];
// Never a worker's, whatever config §3 says: the orchestrator merges and undrafts. `gh api` and
// `gh alias` in every form, because neither can be scoped by prefix.
const GH_DENY = [' api', ' alias', ' extension', ' ext', ' pr merge', ' pr ready', ' pr close', ' pr reopen', ' pr checkout',
  ' secret', ' variable', ' workflow', ' release', ' repo edit', ' repo delete', ' repo create', ' repo fork', ' auth',
  ' pr review *--approve*', ' pr review *--request-changes*', ...shortFlag(' pr review', '-a'), ...shortFlag(' pr review', '-r'),
  ' pr create *--draft=*'];
// Every desk-jira subcommand that only reads. `api` takes one path and always sends GET; desk-jira's
// render check after a write runs it. `lint` reads the ticket (or a local draft) and writes nothing.
// `view` is `get` under the name workers keep reaching for; `help`, `--help` and `-h` print usage.
const JIRA_READ = [' get', ' view', ' search', ' comments', ' whoami', ' fields', ' children', ' transitions', ' where', ' meta', ' md2wiki', ' api', ' lint',
  ' help', ' --help', ' -h'];
// `transitions` is the read desk-jira requires before any `transition`. The write is denied as
// `transition` plus a space, and bare, which cannot match `transitions` however the harness bounds a prefix.
const JIRA_TRANSITION_DENY = [...bash('desk-jira', ' transition *'), ...exact('desk-jira', ' transition')];
// Issue links are Bea's, filed interactively after the user approves an epic: never a worker's or a
// triage pass's to make or remove, whatever config §3 jira-edit says.
const JIRA_NEVER = [' link', ' unlink'];

if (mode === 'triage') {
  // Read-only by construction: no Edit, Write only to this ticket's triage records.
  // A triage pass runs in the main checkout, beside the real env files, where a recursive search
  // (`grep -rn KEY .`), a glob (`cat .e*`) or a list file (`file -f .e*`) names no env file for a
  // deny rule to match, and the working-directory check allows it. So it gets no shell read command
  // and no desk-jira command that reads a local file (`md2wiki`, `lint`): it reads files with the
  // Read, Grep and Glob tools, which the env-file Read rules cover, and with git, which reads only
  // tracked files: `--no-index` (and `git diff` given a path outside the tree, which implies it),
  // `--untracked`, `--no-exclude-standard`, blame's revision and contents files, and input redirects
  // are denied.
  allow.push(
    ...bash('git', ...GIT_READ), ...GIT_READ_EXACT.flatMap((t) => exact('git', t)),
    ...bash('desk-jira', ...JIRA_READ),
    ...bash('gh', ' pr list', ' pr view', ' issue view'),
    `Edit(${abs(STATE)}/triage/${T}.json)`, `Edit(${abs(STATE)}/triage/${T}.challenge.json)`,
  );
  deny.push(
    ...READ_DENY, ...CREDS_DENY, ...CLOUD_DENY, ...envDeny([MAIN_ROOT].filter(Boolean)),
    ...READS.flatMap((b) => bash(b)),
    // git takes any unique prefix of a long option: `--u` is `--untracked`, `--no-e` `--no-exclude-standard`.
    ...bash('git', ...GIT_DENY, ...GIT_LOCAL, ' rebase', ' push', ' worktree', ' grep *--u*', ' grep *--no-e*',
      ' diff /*', ' diff * /*', ' diff ~/*', ' diff * ~/*', ' blame *-S*', ' blame *--ignore-rev*'),
    // Input read from a file (`git cat-file --batch-check < .env` echoes each line): no redirect at all.
    'Bash(*<*)',
    ...bash('gh', ...GH_DENY, ' pr create', ' pr edit', ' pr comment', ' pr review', ' issue comment', ' run rerun'),
    ...bash('desk-jira', ' edit', ' comment', ' create', ' attach', ' labels', ' md2wiki', ' lint', ...JIRA_NEVER), ...JIRA_TRANSITION_DENY,
    ...[...new Set([PM, ...FORBIDDEN])].filter(Boolean).flatMap((b) => bash(b)),
  );
} else {
  const WT = opt.wt.replace(/\/+$/, '');
  const DEFAULT = E.defaultBranch();
  const BRANCH = (opt.branch ?? '').trim();
  const BATCH_BASE = (() => { try { return E.batchBase(); } catch { return null; } })();
  const baseFix = !!BATCH_BASE && T === E.baseFixKey(BATCH_BASE) && BRANCH === BATCH_BASE;
  const branchOk = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(BRANCH) && !BRANCH.includes('..') && !BRANCH.endsWith('.lock') && BRANCH !== DEFAULT;
  const REPO = (() => { try { return E.ghRepo(); } catch { return null; } })();
  // origin's copy of this ticket's branch as the worktree last fetched it, or null while it is unpushed.
  const REMOTE_SHA = (() => {
    if (!branchOk) return null;
    try { return execFileSync('git', ['-C', WT, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${BRANCH}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; }
    catch { return null; }
  })();
  // The person's one-off grant on this ticket (answer.mjs, batch-state.mjs grantFor): one exact force-push of this
  // branch over the SHA they approved, while origin still holds that SHA.
  const ticketGrant = (() => { try { return JSON.parse(readFileSync(E.queueFile(), 'utf8')).tickets?.[T]?.grant ?? null; } catch { return null; } })();
  const ONE_PUSH = baseFix ? null : grantPush(ticketGrant, { branch: BRANCH, remote: REMOTE_SHA });
  // A rebased branch that is already on origin can only go back by force-push, so it is rebased only
  // where §3 allows that; otherwise it takes `git merge origin/<base>`. A one-off grant adds no rebase:
  // the branch it pushes was rebased before its park.
  const leaseOk = E.permission('git-push') === 'yes' && E.permission('git-force-with-lease') === 'yes';
  const REBASE = !REMOTE_SHA || leaseOk ? GIT_REBASE : GIT_REBASE.filter((s) => !s.startsWith(' rebase origin/'));
  // §3 worker-workflow-dispatch: only the §4 Worker workflows entries, each on this ticket's own
  // branch, never the default branch or the batch base. A literal-only entry is its exact
  // `gh workflow run` command, which takes no further argument, so a worker cannot add
  // `-f environment=production` or name another workflow. Every entry, a `-f key=~<regex>` one
  // included, also runs through dispatch.mjs with the branch fixed by the rule: it checks the workflow
  // and each input against the row itself, as no allow rule can hold a value to a regex.
  const DISPATCH = E.permission('worker-workflow-dispatch');
  const dispatchRef = branchOk && !baseFix && BRANCH !== BATCH_BASE;
  const DISPATCH_RULES = [];
  const DISPATCH_SCRIPT_RULES = [];
  if (DISPATCH === 'yes') {
    for (const raw of cfgList('worker-workflows')) {
      const item = parseWorkflowItem(raw);
      if (item.error) { warns.push(`§4 Worker workflows item "${raw}" ${item.error} — not allow-listed`); continue; }
      if (!dispatchRef) continue;
      if (!DISPATCH_SCRIPT_RULES.length) DISPATCH_SCRIPT_RULES.push(...BIN_FORMS.map((b) => `Bash(node ${b}/dispatch.mjs ${BRANCH} *)`));
      if (hasRegex(item)) continue;
      const inputs = item.inputs.map((i) => ` -f ${i.key}=${i.literal}`).join('');
      for (const r of ['', ...(REPO ? [` --repo ${REPO}`] : [])]) DISPATCH_RULES.push(...exact('gh', ` workflow run ${item.workflow}${r} --ref ${BRANCH}${inputs}`));
    }
  }
  // §4 Evidence workflow, under the same row, for this ticket's own PR from the moment it opens, so
  // before the queue records it too: through evidence.mjs dispatch, with this ticket's branch fixed by
  // the rule. That checks the PR number is digits and the PR is the branch's own open one, then starts
  // the run as the pass does (pass.mjs startEvidence), on the config row's default branch. A
  // `gh workflow run … -f pr=*` rule cannot hold the value to digits, as the shell expands an unquoted
  // `*` against files the worker writes, so `gh workflow` itself gives the evidence workflow nothing.
  const EVIDENCE_RULES = [];
  const evidence = DISPATCH === 'yes' && dispatchRef ? parseEvidenceRow(cfgList('evidence-workflow')) : null;
  if (evidence?.errors) warns.push(`§4 Evidence workflow ${evidence.errors.join('; ')} — not allow-listed`);
  else if (evidence) EVIDENCE_RULES.push(...BIN_FORMS.map((b) => `Bash(node ${b}/evidence.mjs dispatch ${BRANCH} *)`));
  // This worktree as given and as its real path (a symlinked --wt, or macOS's /tmp and /var).
  const WTS = [...new Set([WT, (() => { try { return realpathSync(WT); } catch { return WT; } })()])];
  const OWN_CS = WTS.map((w) => ` -C ${w}`);
  // `git -C <this worktree>` is allowed for the reads and local writes, so the blanket `-C*` deny
  // gives way to every other deny repeated after `-C <this worktree>`. Any other `-C` (another
  // worktree, a relative or `..` path) matches no allow rule, since each needs this worktree's path
  // then a space; other worktrees are denied by name below as well.
  const GIT_DENY_WT = [...GIT_DENY.filter((s) => s !== ' -C*').flatMap((s) => [s, ...OWN_CS.map((c) => `${c}${s}`)]), ...OWN_CS.map((c) => `${c} push`)];
  // An installed package binary, run from the worktree by relative or absolute path: named tools that
  // take no lock and write no database, never a wildcard, which would let a suite, a typecheck or a
  // migration skip with-lock.sh or the per-ticket database by any spelling of its path. A `..` is denied.
  const NODE_BIN_DIRS = ['./node_modules/.bin/', 'node_modules/.bin/', `${WT}/node_modules/.bin/`];
  const NODE_BIN = NODE_BIN_DIRS.flatMap(withPrefix);
  const NODE_BIN_TOOLS = ['prettier', 'tsx', 'prisma generate', 'prisma format', 'prisma validate'];
  // A lint tool may be type-aware, as heavy as a typecheck, so it runs only under the tsc lock (below).
  const NODE_BIN_LINT = E.LINT_BINS;

  // ---- files ---------------------------------------------------------------------------------
  // The worktree, and in the state dir only this ticket's park file, handoff briefing, resume file,
  // screenshots and review results (reviews/<KEY>/, kept so a later accepted re-verdict can re-run them). The resume file lives in the state dir because the harness write-protects the
  // worktree's `.claude/`, where desk-ticket keeps it interactively. Not answers/ (a worker must not
  // answer itself), not workers/ (its own settings), not the queue or the locks.
  allow.push(
    `Edit(${abs(WT)}/**)`, `Edit(${abs(WT)}/**)`,
    `Edit(${abs(STATE)}/parks/${T}.json)`, `Edit(${abs(STATE)}/parks/${T}.*)`,
    `Edit(${abs(STATE)}/handoffs/${T}.json)`,
    `Edit(${abs(STATE)}/resume/${T}.json)`,
    `Edit(${abs(STATE)}/images/${T}/**)`, `Edit(${abs(STATE)}/images/${T}/**)`,
    `Edit(${abs(STATE)}/reviews/${T}/**)`,
  );
  // Inside the worktree, the harness's own settings (which it may reload) and git's pointer file.
  deny.push(
    `Edit(${abs(WT)}/.claude/settings.json)`, `Edit(${abs(WT)}/.claude/settings.json)`,
    `Edit(${abs(WT)}/.claude/settings.local.json)`, `Edit(${abs(WT)}/.claude/settings.local.json)`,
    `Edit(${abs(WT)}/.git)`, `Edit(${abs(WT)}/.git)`, `Edit(${abs(WT)}/.git/**)`,
  );

  // ---- reads, desk-env, git, gh, desk-jira -----------------------------------------------------
  allow.push(
    ...[...READS, ...STDOUT].flatMap((b) => bash(b)),
    'Bash(mkdir:*)', 'Bash(ps:*)', 'Bash(pgrep:*)',
    ...bash('git', ...GIT_READ, ...GIT_LOCAL), ...[...GIT_READ_EXACT, ...REBASE].flatMap((t) => exact('git', t)),
    // The same reads and local writes aimed at this worktree by path: `-C <worktree>` is where the
    // command runs anyway.
    ...OWN_CS.flatMap((c) => [...bash('git', ...[...GIT_READ, ...GIT_LOCAL].map((s) => `${c}${s}`)), ...GIT_READ_EXACT.flatMap((t) => exact('git', `${c}${t}`))]),
    ...bash('gh', ...GH_READ),
    ...bash('desk-jira', ...JIRA_READ),
    // desk-env is read-only (where, get, list, perm, mem, heavy, port-in-use): the shim on PATH, its
    // installed path, and the command line behind it (desk-env-cli.mjs).
    'Bash(desk-env:*)', `Bash(${E.HOME}/.local/bin/desk-env:*)`, 'Bash(~/.local/bin/desk-env:*)',
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/desk-env-cli.mjs:*)`, `Bash(node ${b}/desk-env-cli.mjs:*)`]),
    // desk-gh read: `gh api` that refuses a mutation, a non-GET method and any flag it does not know.
    'Bash(desk-gh read:*)', `Bash(${E.HOME}/.local/bin/desk-gh read:*)`, 'Bash(~/.local/bin/desk-gh read:*)',
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/desk-gh.mjs read:*)`, `Bash(node ${b}/desk-gh.mjs read:*)`]),
    // desk-design copies the orchestrator's Claude Design snapshot into this checkout's Design
    // canvases directory, so the worker commits it on its branch, and `copies` names where each linked
    // claude.ai artifact's copy is. Not `write`, which takes any folder.
    ...BIN_FORMS.flatMap((b) => [' save', ' status', ' check', ' copies'].flatMap((s) => [`Bash(${b}/desk-design.mjs${s}:*)`, `Bash(node ${b}/desk-design.mjs${s}:*)`])),
    // A review try's saved finding checks (fix-tries.mjs --verify), settled in this worktree before any
    // model review: it reads each text assertion's file and runs no command, listing each test or command
    // check for the worker to run in a form these rules allow.
    ...BIN_FORMS.map((b) => `Bash(node ${b}/fix-tries.mjs --verify:*)`),
    // Its own handoff briefing, written as JSON from flags, for this ticket only. Run bare, since
    // `node *..*` below refuses a criterion or a git range holding `..`.
    ...BIN_FORMS.map((b) => `Bash(${b}/handoff.mjs write ${T} *)`),
    // desk-wait: one blocking call on its own background run. It reads the process table, takes only a
    // task output file or a pid of this session, and stops nothing but that run's with-lock.sh, and
    // only while it still waits for its slot.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/desk-wait.mjs:*)`, `Bash(node ${b}/desk-wait.mjs:*)`]),
    // Whether its AUTOPILOT_PARK_CLEARS_WHEN line reads as a form a pass checks: reads and writes nothing.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/clears-when.mjs --check:*)`, `Bash(node ${b}/clears-when.mjs --check:*)`]),
    // Whether its AUTOPILOT_DONE line's follow_on= is the JSON array the pass reads: reads and writes nothing.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/harvest.mjs --check-done:*)`, `Bash(node ${b}/harvest.mjs --check-done:*)`]),
    // desk-pr's closing-keyword check on a PR body file: reads it and writes nothing.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/closing-keywords.mjs:*)`, `Bash(node ${b}/closing-keywords.mjs:*)`]),
    // desk-pr's design-files check before each push: reads git (a fetch, a diff) and writes nothing.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/gate.mjs design-files --local:*)`, `Bash(node ${b}/gate.mjs design-files --local:*)`]),
    // desk-review's learned bar (phase 3): review-misses.mjs only prints its path and lines, whatever the arguments.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/review-misses.mjs:*)`, `Bash(node ${b}/review-misses.mjs:*)`]),
    // What a review round is about to read, fingerprinted (phase 2): it reads git, the PR and the ticket, and
    // writes only a desk-review-results-<run>.fingerprint.json.
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/review-fingerprint.mjs:*)`, `Bash(node ${b}/review-fingerprint.mjs:*)`]),
    // `render` and `compare` open Chromium on the saved boards (and a built Storybook), so only
    // under the browser lock.
    ...BIN_FORMS.flatMap((b) => BIN_FORMS.flatMap((d) => [' render', ' compare'].map((s) => `Bash(${b}/with-lock.sh browser node ${d}/desk-design.mjs${s}:*)`))),
    // stitch-boards shoots each board's captures as one image in Chromium: also under the lock.
    ...BIN_FORMS.flatMap((b) => BIN_FORMS.map((d) => `Bash(${b}/with-lock.sh browser node ${d}/stitch-boards.mjs:*)`)),
    // A script run by the worktree's installed tsx (the contract's `node <wt>/node_modules/tsx/…`).
    // This runs code, like the test command does; `..` is denied so it cannot leave tsx's directory.
    ...withPrefix(`node ${WT}/node_modules/tsx/`).map((c) => `Bash(${c}*)`),
    ...NODE_BIN.flatMap((c) => NODE_BIN_TOOLS.map((t) => rule(`${c}${t}`, ''))),
    // desk-review's verdict lines, computed from the run's results file rather than written by hand,
    // and the range a later round reads, which only reads git.
    ...[VERDICT, RANGE].flatMap((p) => [p, ...(tilde(p) ? [tilde(p)] : [])]).map((p) => `Bash(node ${p}:*)`),
  );
  deny.push(
    ...READ_DENY,
    ...bash('git', ...GIT_DENY_WT),
    // `gh workflow` gives way only to the §4 Worker workflows dispatches above; enable and disable stay denied.
    ...bash('gh', ...GH_DENY.filter((d) => d !== ' workflow' || !DISPATCH_RULES.length)),
    ...(DISPATCH_RULES.length ? bash('gh', ' workflow enable', ' workflow disable') : []),
    'Bash(node *..*)', ...NODE_BIN.map((c) => `Bash(${c}*..*)`), 'Bash(pkill:*)', 'Bash(killall:*)', 'Bash(merge-driver.sh:*)',
    // The desk-env subcommands that write: the machine profile, the cost sources, the login rules and
    // the lever freeze are the user's to confirm. desk-env itself refuses them in a worker too, for the forms these miss.
    ...E.WORKER_DENIED_WRITES.flatMap((w) => [
      `Bash(desk-env ${w}:*)`, `Bash(${E.HOME}/.local/bin/desk-env ${w}:*)`, `Bash(~/.local/bin/desk-env ${w}:*)`,
      ...BIN_FORMS.flatMap((b) => [`Bash(${b}/desk-env-cli.mjs ${w}:*)`, `Bash(node ${b}/desk-env-cli.mjs ${w}:*)`]),
    ]),
    ...BIN_FORMS.flatMap((b) => [`Bash(${b}/merge-driver.sh:*)`, `Bash(bash ${b}/merge-driver.sh:*)`, `Bash(${b}/pass.mjs:*)`, `Bash(node ${b}/pass.mjs:*)`,
      `Bash(${b}/answer.mjs:*)`, `Bash(node ${b}/answer.mjs:*)`, `Bash(${b}/queue.mjs:*)`, `Bash(node ${b}/queue.mjs:*)`,
      `Bash(${b}/decisions.mjs:*)`, `Bash(node ${b}/decisions.mjs:*)`, `Bash(${b}/not-now.mjs:*)`, `Bash(node ${b}/not-now.mjs:*)`]),
    ...bash('docker', ' compose down', ' compose rm', ' compose run', ' rm', ' run', ' system', ' volume'),
    ...bash('docker-compose', ' down', ' rm', ' run'),
    // Nothing under the browser lock leaves the worktree, whatever §3 worker-screenshots says.
    ...BIN_FORMS.map((b) => `Bash(${b}/with-lock.sh browser *..*)`),
  );

  // ---- the toolchain: exact configured commands only ------------------------------------------
  // Every spelling with-lock.sh accepts for the item's directory: relative or under this worktree's
  // absolute path, the `--` optional, and at the root no --cwd at all.
  // The worktree is spelt as given or as its real path (WTS).
  const lockHeads = (lock, dir) => {
    const cwds = dir === '.' ? ['.', ...WTS] : [dir, ...WTS.map((w) => `${w}/${dir}`)];
    return BIN_FORMS.flatMap((b) => [
      ...(dir === '.' ? [`${b}/with-lock.sh ${lock}`, `${b}/with-lock.sh ${lock} --`] : []),
      ...cwds.flatMap((d) => [`${b}/with-lock.sh ${lock} --cwd ${d} --`, `${b}/with-lock.sh ${lock} --cwd ${d}`]),
    ]);
  };
  const lockForms = (lock, dir, cmd) => withPrefix(cmd).flatMap((c) => lockHeads(lock, dir).map((h) => `${h} ${c}`));
  const probeBins = new Set();
  // §4 Install takes no arguments of the worker's unless §3 worker-dependency-install is `yes`:
  // `npm install <pkg>` is a new dependency, so the configured command is allowed exactly. Wrapped
  // in with-lock.sh it is always exact, since the dependency denies below match only the bare forms.
  const depsOk = E.permission('worker-dependency-install') === 'yes';
  for (const it of items) {
    const form = (wrapped) => (c) => (it.id === 'install-cmd' && (wrapped || !depsOk) ? `Bash(${c})` : rule(c, ''));
    for (const cmd of twins(it.cmd)) {
      if (it.dir === '.' && !E.LOCK_ONLY.has(it.id) && !it.lockOnly) allow.push(...withPrefix(cmd).map(form(false)));
      // Every item also runs through with-lock.sh: under its lock where it has one, else `nolock`,
      // which only changes directory. A directory item, or a lock-only row's (§4 Storybook, §4 Lint),
      // has no bare form (the worker cannot `cd`).
      allow.push(...lockForms(it.lock ?? E.lockFor(it.id), it.dir, cmd).map(form(true)));
    }
    if (BIN_NAME.test(it.bin) && !NOT_A_TOOL.has(it.bin)) probeBins.add(it.bin);
  }
  // §4 Timezone tests: each item only under the test lock, with exactly its own zone (`--tz <zone>`),
  // since a `TZ=<zone>` prefix is never allowed and a bare item cannot set it.
  for (const raw of cfgList('tz-test-cmd')) {
    const why = E.tzItemProblem(raw);
    if (why) { warns.push(`§4 ${E.CONFIG_ROWS['tz-test-cmd'].row} item "${raw}" ${why}`); continue; }
    const tz = E.parseTzItem(raw);
    for (const cmd of twins(tz.cmd)) allow.push(...lockForms(`test --tz ${tz.zone}`, tz.dir, cmd).map((c) => rule(c, '')));
  }
  // desk-env test-scope prints `.<TAB>desk-env workspace-test <dir>` for a touched workspace no §4 item
  // covers, which the worker runs under the test lock like any suite line. workspace-test re-reads the
  // workspaces when it runs, so one rule covers a workspace the worker adds after spawn.
  allow.push(...lockForms('test', '.', 'desk-env workspace-test').map((c) => rule(c, '')));
  // The test lock's probe (`with-lock.sh test true`: wait for a slot, run nothing), exactly, in every
  // spelling: a wildcard command after `with-lock.sh test` would run any program past the denies.
  allow.push(...lockForms('test', '.', 'true').map((c) => `Bash(${c})`));
  // A lint binary runs at the root and in each directory a §4 item names, so a worker lints one file
  // from its workspace package. A form a configured item holding `..` extends is left to that item's
  // own rule: its `..` deny would refuse the item, and its prefix allow without the deny takes any `..`.
  const lintDirs = [...new Set(['.', ...items.map((it) => normDir(it.dir))])];
  const configured = items.flatMap((it) => twins(it.cmd).flatMap((cmd) => lockForms(it.lock ?? E.lockFor(it.id), it.dir, cmd)));
  const allLint = lintDirs.flatMap((dir) => NODE_BIN_DIRS.flatMap((d) => NODE_BIN_LINT.flatMap((t) => lockForms('tsc', dir, `${d}${t}`))));
  const extends_ = (k, c) => k.startsWith(c) && k.slice(c.length).includes('..');
  const lintBins = allLint.filter((c) => !configured.some((k) => extends_(k, c)));
  allow.push(...lintBins.map((c) => rule(c, '')));
  // Such an item still takes no further `..` of the worker's.
  deny.push(...lintBins.map((c) => `Bash(${c}*..*)`), ...configured.filter((k) => allLint.some((c) => extends_(k, c))).map((k) => `Bash(${k}*..*)`));
  if (PM && BIN_NAME.test(PM)) {
    probeBins.add(PM);
    allow.push(...withPrefix(`${PM} install`).map((c) => `Bash(${c})`)); // exactly, no arguments
  }
  for (const f of FORBIDDEN) probeBins.delete(f);
  // `<bin> --version`, exactly, is the preflight's proof that each toolchain binary executes.
  for (const b of probeBins) allow.push(...withPrefix(`${b} --version`).map((c) => `Bash(${c})`));
  // desk-pr's run of the committed pre-push script on HEAD, exactly: the checks it runs are §4 rows.
  // The Stage 4 contract runs it under the tsc lock, which the script's own locked items then share.
  const prePush = 'bash scripts/desk/pre-push.sh --head';
  if (cfgList('pre-push-checks').length) allow.push(`Bash(${prePush})`, ...lockForms('tsc', '.', prePush).map((c) => `Bash(${c})`));

  // §4 Worker measuring commands: each item exactly as written, no arguments of the worker's, so a
  // different script stays refused. A `*` would turn the rule into a glob, so that item is skipped.
  const measured = [];
  for (const raw of cfgList('worker-measure-cmds')) {
    const { dir, cmd } = E.parseCommandItem(raw);
    const why = E.commandItemProblem(cmd) ?? (cmd.includes('*') ? 'holds a *, which a permission rule reads as a wildcard' : null);
    if (why) { warns.push(`§4 Worker measuring commands item "${raw}" ${why}`); continue; }
    measured.push(cmd);
    if (dir === '.') allow.push(...withPrefix(cmd).map((c) => `Bash(${c})`));
    allow.push(...lockForms('nolock', dir, cmd).map((c) => `Bash(${c})`));
  }

  // §4 Worker read-only repos: each clone readable, never writable. A base conflict fix is granted
  // none by name, as it is no ticket's worker and the pass refreshes the clones only for those; in a
  // standing batch its state directory grant still covers them. The pass keeps the clones
  // (read-repos.mjs); a worker making or moving its own stays refused by name.
  // A gh write takes its repo by flag or by URL, whatever directory it runs in. Each glob bounds the
  // name on both sides by a character no owner/name holds, so `acme/web` is not `acme/web-admin` or
  // `bigacme/web`. `R` is -R's end, bundled (`-cR`) or attached (`-Racme/web`). A space counts only
  // after a flag, so a title naming the repo mid-sentence still runs. A rule is case-sensitive and gh
  // is not, so this stops a slip, not a worker set on it: the contract and the reviewed PR hold the rest.
  const ghNamesRepo = (name) => {
    const ends = ['', ' *', '/*', '"*', "'*", '?*', '#*'];
    return [
      ...['--repo ', 'R ', 'R', '=', '"', "'"].flatMap((h) => ends.map((e) => `*${h}${name}${e}`)),
      // Only a URL takes `.git`: gh refuses it on a bare owner/name.
      ...['/', ':'].flatMap((h) => [...ends, ...ends.map((e) => `.git${e}`)].map((e) => `*${h}${name}${e}`)),
    ];
  };
  const readRepoLines = [];
  for (const { repo, path } of baseFix ? [] : E.readRepos()) {
    if (!path) { warns.push(`§4 Worker read-only repos item "${repo}" is not owner/name — nothing to read`); continue; }
    dirs.add(path);
    deny.push(`Edit(${abs(path)}/**)`);
    // Listing this repo itself must not cost its workers their own PRs.
    if (REPO && repo.toLowerCase() === REPO.toLowerCase()) warns.push(`§4 Worker read-only repos item "${repo}" is this repo — its workers' gh writes stay allowed`);
    else {
      deny.push(...bash('gh', ...[' pr create', ' pr edit', ' pr comment', ' pr review', ' pr update-branch', ' run rerun'].flatMap((w) => ghNamesRepo(repo).map((n) => `${w} ${n}`))));
      // pr-body.mjs runs `gh pr edit` itself, where the rule above cannot see it.
      deny.push(...BIN_FORMS.flatMap((b) => ghNamesRepo(repo).map((n) => `Bash(node ${b}/pr-body.mjs ${n})`)));
    }
    readRepoLines.push(`CONFIG_READ_REPO: ${repo} at ${path}`);
  }
  // git takes a subcommand after `remote -v`, and `remote -v add` would give a clone a remote to push to.
  if (readRepoLines.length) deny.push(...bash('git', ...[' clone', ' remote -v *add*', ' remote -v *set-url*', ' remote -v *rename*'].flatMap((s) => [s, ...OWN_CS.map((c) => `${c}${s}`)])));
  opt.readRepoLines = readRepoLines;

  // Design snapshots live once, in the repo's own state folder: a named batch's worker may read them
  // there and edit none of them. Nothing else at the repo level is granted.
  const designs = join(E.repoStateOf(STATE), 'designs');
  if (E.repoStateOf(STATE) !== STATE && existsSync(designs)) {
    dirs.add(designs);
    deny.push(`Edit(${abs(designs)}/**)`);
    opt.readRepoLines.push(`CONFIG_READ_DESIGNS: ${designs}`);
  }

  // A package manager's one-off runner fetches and executes an arbitrary package. Denied in every
  // form this repo's config does not itself use (deny beats allow, so a used form is left to the
  // allow-list, which permits only the exact configured command).
  const RUNNERS = { npm: [' exec', ' x'], pnpm: [' exec', ' dlx'], yarn: [' dlx', ' exec'], bun: [' x'], uv: [' tool run', ' tool install'] };
  const usesRunner = (pm, sub) => [...items.map((i) => i.cmd), ...measured].some((cmd) => new RegExp(`^${pm}(\\s+\\S+)*?${sub.replace(' ', '\\s+')}(\\s|$)`).test(cmd));
  for (const [pm, subs] of Object.entries(RUNNERS)) {
    for (const sub of subs) {
      if (usesRunner(pm, sub)) continue;
      // The mid-command glob only for a word no script name is likely to be (`exec`, `dlx`, `tool run`).
      deny.push(...bash(pm, sub, ...(sub.length > 3 ? [` *${sub} *`] : [])), ...(PREFIX ? [rule(`${PREFIX} ${pm}`, sub)] : []));
    }
  }
  for (const rb of ['npx', 'pnpx', 'bunx', 'uvx']) deny.push(...bash(rb), ...(PREFIX ? [rule(`${PREFIX} ${rb}`, '')] : []));
  // Package managers config §4 names as forbidden in this repo, by name and by path.
  deny.push(...FORBIDDEN.flatMap((b) => bash(b)));

  // ---- database ---------------------------------------------------------------------------------
  if (HAS_TICKET_DB && PG_CONTAINER) {
    allow.push(...DATABASES.flatMap((db) => [`docker exec ${PG_CONTAINER} psql -d ${db}`, `docker exec ${PG_CONTAINER} psql -U postgres -d ${db}`,
      `docker exec -i ${PG_CONTAINER} psql -d ${db}`, `docker exec -i ${PG_CONTAINER} psql -U postgres -d ${db}`]).map((c) => `Bash(${c}:*)`),
    'Bash(docker ps:*)');
  }

  // ---- config §3 -> allow, or a deny plus a CONFIG_DENIED line -----------------------------------
  // A headless worker cannot ask, so anything short of `yes` is denied and the worker parks with
  // the exact payload. Enforcement is the rule, not the wording. A row the config lacks reads as
  // `no` but is named `unset`: it was never asked, and /desk-update asks it.
  const setting = (id) => (E.permissionMissing(id) ? 'unset' : E.permission(id));
  // A blind audit (levers-audit.mjs) reviews a merged PR and posts nothing, as a shadow review
  // (shadow-review.mjs) does a cloud PR: no tracker or PR write is granted to either, whatever §3 says.
  const AUDIT = E.ticketKind(T).kind === 'audit';
  const AUDIT_NEVER = new Set(['pr-open', 'pr-edit', 'pr-self-review-comment', 'pr-reply', 'pr-update-branch', 'ci-rerun', 'jira-comment', 'jira-transition', 'jira-create', 'jira-edit']);
  // A row a standing class decides (standing.mjs) is read through the class: its standing row where set.
  const CLASS_OF = { 'ci-rerun': 'ci-rerun' };
  const grant = (id, rules, denyRules = rules) => {
    const audited = AUDIT && AUDIT_NEVER.has(id);
    const cls = CLASS_OF[id];
    const p = audited ? 'never' : cls ? E.classPerm(cls) : E.permission(id);
    if (p === 'yes') allow.push(...rules);
    else { deny.push(...denyRules); denied.push(`${cls ? E.classKey(cls) : E.permissionKey(id)} (${audited ? 'an audit posts nothing' : cls ? `"${E.standingAnswer(cls).answer}"` : setting(id)})`); }
    return p === 'yes';
  };

  // git push: only this ticket's branch, only as exact commands, never the default branch. The one
  // exception is the batch base's conflict fix worker (base-fix.mjs), whose branch is the base: one
  // exact push of it, under the grant every base sync needs (§3 batch-base-push). Its worktree is on a
  // detached HEAD (base-sync.mjs ensureBaseWorktree), so the push names HEAD, the refspec its task gives.
  const FORCE = [...[' push *--force', ' push *--force *', ' push *--force-if-includes*', ' push *--mirror*', ' push *--all*', ' push *--delete*',
    ' push +*', ' push * +*'], ...shortFlag(' push', '-f'), ...shortFlag(' push', '-d')];
  // push-retry.mjs runs the same push, so it is allowed exactly where that push is. A dry run's
  // `git push` deny cannot reach a push the helper makes, so a dry run gets no helper at all.
  const retried = (tail) => (opt.dry ? [] : BIN_FORMS.flatMap((b) => ['', ' --more'].map((more) => `Bash(node ${b}/push-retry.mjs${more}${tail})`)));
  if (baseFix) {
    const push = E.basePushGrant();
    if (push.ok) allow.push(...exact('git', ` push origin ${baseRefspec(BRANCH)}`), ...retried(` origin ${baseRefspec(BRANCH)}`));
    else { deny.push(...bash('git', ' push')); denied.push(`${push.key} (${push.perm})`); }
  } else if (!branchOk) {
    deny.push(...bash('git', ' push'));
    denied.push(`${E.permissionKey('git-push')} (no usable branch for this ticket${BRANCH ? `: '${BRANCH}'` : ''})`);
  } else {
    const pushes = [` push -u origin ${BRANCH}`, ` push --set-upstream origin ${BRANCH}`, ` push origin ${BRANCH}`];
    if (grant('git-push', pushes.flatMap((p) => [...exact('git', p), ...retried(p.slice(' push'.length))]), bash('git', ' push'))) {
      const lease = E.permission('git-force-with-lease');
      if (lease === 'yes') allow.push(...exact('git', ` push --force-with-lease origin ${BRANCH}`), ...exact('git', ` push --force-with-lease -u origin ${BRANCH}`), ...retried(` --force-with-lease origin ${BRANCH}`));
      else if (ONE_PUSH) {
        // The person's one-off grant: only the push naming its lease. The bare lease forms stay denied.
        allow.push(...exact('git', ONE_PUSH), ...retried(ONE_PUSH.slice(' push'.length)));
        FORCE.push(' push *--force-with-lease', ' push *--force-with-lease *');
        granted.push(`git${ONE_PUSH}`);
      } else { FORCE.push(' push *--force-with-lease*'); denied.push(`${E.permissionKey('git-force-with-lease')} (${setting('git-force-with-lease')})`); }
    }
  }
  deny.push(...bash('git', ...FORCE));

  const draftForms = [' pr create --draft', ...(REPO ? [` pr create --repo ${REPO} --draft`] : [])];
  grant('pr-open', bash('gh', ...draftForms), bash('gh', ' pr create'));
  // pr-body.mjs edits the body from the live copy with no shell redirection (desk-pr opening.md).
  const prBody = BIN_FORMS.flatMap((b) => [`Bash(node ${b}/pr-body.mjs swap *)`, `Bash(node ${b}/pr-body.mjs write *)`]);
  grant('pr-edit', [...bash('gh', ' pr edit'), ...prBody]);
  // The self-review post is a COMMENTED review; --approve / --request-changes stay denied above.
  // review-post.mjs posts as §4 Review account, setting GH_CONFIG_DIR itself; it refuses a verdict flag.
  const reviewPost = BIN_FORMS.flatMap((b) => [`Bash(${b}/review-post.mjs:*)`, `Bash(node ${b}/review-post.mjs:*)`]);
  const selfReview = grant('pr-self-review-comment', [...bash('gh', ' pr review', ' pr comment'), ...reviewPost], [...bash('gh', ' pr review'), ...reviewPost]);
  // gh's login is the handle's or review-post.mjs's choice, never one the worker names.
  deny.push(...['GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'].map((v) => `Bash(*${v}=*)`));
  // Replies go in as PR comments: resolving a thread needs `gh api graphql`, which no worker has.
  if (!grant('pr-reply', bash('gh', ' pr comment'), []) && !selfReview) deny.push(...bash('gh', ' pr comment', ' issue comment'));
  // Where a base merge has fixes to run (config-schema.mjs mergeFixRows: §4 Format, or §4 Codegen for a
  // check mapped to codegen), gh pr update-branch is denied whatever §3 says: it merges on GitHub with no
  // fix run before it (DS-1503 AC2). The worker merges the base itself, runs them and commits their fixes
  // (worker-contract-stage-3-commands.md), so this is no CONFIG_DENIED line: nothing to park on.
  if (mergeFixRows((id) => E.configValues(id)).length) deny.push(...bash('gh', ' pr update-branch'));
  else grant('pr-update-branch', bash('gh', ' pr update-branch'));
  grant('ci-rerun', bash('gh', ' run rerun'));
  if (DISPATCH !== 'yes') denied.push(`${E.permissionKey('worker-workflow-dispatch')} (${setting('worker-workflow-dispatch')})`);
  else if (!DISPATCH_SCRIPT_RULES.length && !EVIDENCE_RULES.length) warns.push(`§3 worker-workflow-dispatch is yes, but ${dispatchRef ? '§4 Worker workflows names no usable workflow' : 'this ticket has no branch of its own to run one on'} — no workflow is allowed`);
  allow.push(...DISPATCH_RULES, ...DISPATCH_SCRIPT_RULES, ...EVIDENCE_RULES);
  // §3 worker-preview-db: §4 Preview database's recipe for this ticket's own PR, through preview-db.mjs up
  // with this ticket's branch fixed by the rule; it checks the PR is the branch's own open one and adds
  // a migration. The error-page check reads and moves only this ticket's screenshots. A repo with no
  // recipe has nothing to deny, so its workers are not told of the row.
  const recipe = parseRecipe(cfgList('preview-db'));
  if (recipe?.errors) warns.push(`§4 Preview database ${recipe.errors.join('; ')} — not allow-listed`);
  else if (recipe && !baseFix && dispatchRef) {
    grant('worker-preview-db', BIN_FORMS.map((b) => `Bash(node ${b}/preview-db.mjs up ${BRANCH} *)`), []);
  }
  allow.push(...BIN_FORMS.flatMap((b) => ['', '/'].map((s) => `Bash(node ${b}/preview-db.mjs check ${STATE}/images/${T}${s})`)));
  deny.push(...bash('gh', ' issue comment', ' issue edit', ' issue close', ' issue create'));
  grant('jira-comment', bash('desk-jira', ' comment'));
  grant('jira-transition', bash('desk-jira', ' transition'), JIRA_TRANSITION_DENY);
  grant('jira-create', bash('desk-jira', ' create', ' create-batch'));
  grant('jira-edit', bash('desk-jira', ' edit', ' labels'));
  deny.push(...bash('desk-jira', ...JIRA_NEVER));
  if (AUDIT || !(E.permission('jira-create') === 'yes' && E.permission('jira-edit') === 'yes')) deny.push(...bash('desk-jira', ' attach'));
  else allow.push(...bash('desk-jira', ' attach'));

  // Cross-vendor refutation, read-only only. Without an allow rule `dontAsk` refuses the binary and
  // every review silently becomes same-vendor, so it exists only where the user agreed to send diffs
  // to Codex. A worker reaches codex only through desk-codex or codex-exec.mjs review, which own its
  // process group and end it at the timeout: never `codex exec` itself, which nothing ends. A sandbox
  // other than read-only, or a config override, is denied.
  const codexPerm = E.permission('codex-review');
  if (codexPerm === 'yes') {
    allow.push(...exact('codex', ' --version'));
    deny.push(...bash('codex', ' exec'));
    deny.push(...bash('codex', ' *danger*', ' *--full-auto*', ' *--yolo*', ' *--config*', ' * -c *', ' *--sandbox=*', ' * -s *', ' *workspace-write*'));
    // desk-codex picks the Codex login: a worker never points codex at one of its own choosing.
    deny.push('Bash(*CODEX_HOME=*)');
    // With the codex lever on, desk-codex passes the model, effort and output file itself, so a
    // direct call may not.
    if (E.leverOn('codex')) {
      allow.push('Bash(desk-codex:*)', `Bash(${E.HOME}/.local/bin/desk-codex:*)`, 'Bash(~/.local/bin/desk-codex:*)',
        ...BIN_FORMS.flatMap((b) => [`Bash(${b}/desk-codex.mjs:*)`, `Bash(node ${b}/desk-codex.mjs:*)`]));
      deny.push(...bash('codex', ' * -m*', ' *--model*', ' * -p*', ' *--profile*', ' * -o*', ' *--output-last-message*', ' * -c*'));
    } else {
      // With it off, a review's finder and refuter run through codex-exec's review form, which sets
      // every codex argument itself and ends the call at its timeout.
      allow.push(...BIN_FORMS.flatMap((b) => [`Bash(${b}/codex-exec.mjs review:*)`, `Bash(node ${b}/codex-exec.mjs review:*)`]));
    }
  } else { deny.push(...bash('codex')); denied.push(`${E.permissionKey('codex-review')} (${setting('codex-review')})`); }

  // A new or synced dependency: the package manager's add and sync forms, with arguments. Never
  // global, never another directory or project, never a `..` path. Bare `<pm> install` is allowed
  // above whatever this row says, so it is never denied here.
  const DEP_SUBS = { npm: [' install', ' i', ' add'], pnpm: [' add', ' install', ' i'], yarn: [' add', ' install'], bun: [' add', ' install', ' i'],
    uv: [' add', ' sync'], poetry: [' add', ' install'], pdm: [' add', ' install', ' sync'], cargo: [' add'], bundle: [' add', ' install'], composer: [' require', ' install'] };
  const depSubs = DEP_SUBS[PM] ?? [];
  // Never called with no patterns: bash() would then return the package manager wholesale.
  const pmRules = (pats) => (pats.length ? [...bash(PM, ...pats), ...(PREFIX ? pats.map((s) => rule(`${PREFIX} ${PM}`, s)) : [])] : []);
  // Refused, only the forms that add a package are denied outright: bare `install` and a sync form
  // §4 Install itself uses (`uv sync --frozen`) stay with the exact rules above.
  const depBare = new Set([' install', ' i', ...depSubs.filter((s) => items.some((i) => i.id === 'install-cmd' && (i.cmd === `${PM}${s}` || i.cmd.startsWith(`${PM}${s} `))))]);
  // Each manager's own way of pointing at another project, beside the common ones.
  const DEP_ELSEWHERE = { composer: [' *--working-dir*', '-d'], pdm: ['-p'], bundle: [' *--gemfile*'] };
  const elsewhere = (s) => (DEP_ELSEWHERE[PM] ?? []).flatMap((f) => (f.startsWith(' ') ? [`${s}${f}`] : shortFlag(s, f)));
  if (grant('worker-dependency-install', pmRules(depSubs.map((s) => `${s} *`)), pmRules(depSubs.filter((s) => !depBare.has(s)).map((s) => `${s} *`)))) {
    deny.push(...pmRules(depSubs.flatMap((s) => [`${s} *..*`, `${s} *--global*`, `${s} *--location*`, `${s} *--prefix*`, `${s} *--dir*`, `${s} *--cwd*`,
      `${s} *--directory*`, `${s} *--project*`, `${s} *--manifest-path*`, ...shortFlag(s, '-g'), ...shortFlag(s, '-C'), ...elsewhere(s)])));
    if (!depSubs.length) warns.push(`§3 worker-dependency-install is yes, but §4 Package manager "${PM || 'none'}" has no known add or sync command — nothing allowed`);
  }

  // Screenshot and image scripts, only under the browser lock and only from this worktree: a script at
  // its root or under node_modules (Playwright), a Storybook or Playwright binary, or a Python script.
  // Any script there that captures a screenshot or generates an image file runs by these same rules.
  // Each in every spelling with-lock.sh takes at the worktree root: bare, after `--`, or after
  // `--cwd .` or `--cwd <this worktree>` with or without the `--` (DS-1755). No other --cwd, so `./`
  // is always this worktree's root.
  const SHOT_TOOLS = ['playwright', 'storybook', 'test-storybook', 'storycap'];
  const PYTHONS = ['python', 'python3', 'uv run python', 'uv run python3', '.venv/bin/python', `${WT}/.venv/bin/python`];
  const shots = lockHeads('browser', '.').flatMap((h) => [
    ...withPrefix(`node ${WT}/`).map((c) => `Bash(${h} ${c}*)`),
    ...withPrefix('node ./').map((c) => `Bash(${h} ${c}*)`),
    ...NODE_BIN.flatMap((n) => SHOT_TOOLS.map((t) => rule(`${h} ${n}${t}`, ''))),
    ...PYTHONS.flatMap(withPrefix).flatMap((py) => [`Bash(${h} ${py} ${WT}/*)`, `Bash(${h} ${py} ./*)`]),
  ]);
  grant('worker-screenshots', shots, []);
  // Nothing under the browser lock names a secret, whatever the row says: the credentials folder, the
  // §4 Staging bypass token's file or an env file, as the read commands are refused them. A capture
  // reaches a protected preview through preview-bypass.mjs, which reads the token inside the script.
  const bypass = (() => { const v = cfg('staging-bypass'); return v && !E.isNone(v) ? E.expandHome(v) : null; })();
  const secretArgs = [...credForms, ...(bypass ? homeForms(bypass) : []), '.env',
    ...new Set(ENV_FILES.map((p) => p.split('/').pop()))];
  deny.push(...BIN_FORMS.flatMap((b) => secretArgs.map((s) => `Bash(${b}/with-lock.sh browser *${s}*)`)));

  // Reading the public web: searching, and fetching any URL on any host by GET (no domain limit).
  grant('worker-web-read', ['WebSearch', 'WebFetch']);
  // A claude.ai artifact is read from its copy in the repo or the snapshot (desk-design copies), never the link.
  deny.push('WebFetch(domain:claude.ai)');

  // Starting a §4 Local services entry, detached, by its compose service name (each item read by the
  // schema's service-port type, `<service> [:<port>]`). Compose names a project after its directory, so from a worktree a bare `up` would start a
  // second stack: the one form allowed reads the main checkout's compose file, the shared project,
  // and never recreates a running container or starts its dependencies. Stopping or removing one
  // stays denied above: another session may be using it.
  let ROOT = null;
  try { ROOT = E.repoRoot(); } catch { /* §2 Primary repo root unset */ }
  const { files: stack, byEnv: stackByEnv } = E.composeStack(ROOT);
  const composeFile = stack ? stack.join(' -f ') : null;
  const { services, errors: serviceErrors } = E.localServiceNames(cfgList('local-services'));
  if (E.permission('worker-local-services') === 'yes') for (const error of serviceErrors) warns.push(`§4 Local services item ${error} — not allow-listed`);
  const ups = !composeFile ? [] : services.flatMap((s) => [...exact('docker', ` compose -f ${composeFile} up -d --no-recreate --no-deps ${s}`),
    ...exact('docker-compose', ` -f ${composeFile} up -d --no-recreate --no-deps ${s}`)]);
  if (grant('worker-local-services', ups, [...bash('docker', ' compose up', ' compose -f'), ...bash('docker-compose', ' up', ' -f')])) {
    if (!services.length) warns.push('§3 worker-local-services is yes, but §4 Local services names no service — nothing to start');
    else if (stackByEnv) warns.push(`§3 worker-local-services is yes, but the main checkout's .env picks its compose files with COMPOSE_FILE — nothing to start`);
    else if (!composeFile) warns.push(`§3 worker-local-services is yes, but the main checkout (${ROOT ?? '§2 Primary repo root unset'}) has no compose file — nothing to start`);
  }

  // Figma: reads only, and only where the user granted reading linked Figma files.
  const figmaRead = ['get_design_context', 'get_screenshot', 'get_metadata', 'get_variable_defs',
    'get_code_connect_map', 'get_context_for_code_connect', 'search_design_system', 'get_libraries',
    'get_figjam', 'get_motion_context', 'download_assets', 'read_skill_uri', 'get_figma_skill'];
  const figmaWrite = ['use_figma', 'create_new_file', 'upload_assets', 'add_code_connect_map',
    'send_code_connect_mappings', 'weave_run_tool', 'weave_upload_asset'];
  const figmaPerm = E.permission('read-figma');
  if (figmaPerm === 'yes') allow.push(...figmaRead.map((t) => `mcp__claude_ai_Figma__${t}`));
  else denied.push(`${E.permissionKey('read-figma')} (${setting('read-figma')})`);
  deny.push(...figmaWrite.map((t) => `mcp__claude_ai_Figma__${t}`));

  if (opt.dry) {
    deny.push(
      ...bash('git', ' push'),
      ...bash('gh', ' pr create', ' pr edit', ' pr review', ' pr comment', ' issue comment', ' pr update-branch', ' run rerun', ' workflow'),
      ...BIN_FORMS.map((b) => `Bash(node ${b}/evidence.mjs dispatch:*)`),
      ...BIN_FORMS.map((b) => `Bash(node ${b}/pr-body.mjs:*)`),
      ...BIN_FORMS.map((b) => `Bash(node ${b}/dispatch.mjs:*)`),
      ...BIN_FORMS.map((b) => `Bash(node ${b}/preview-db.mjs up:*)`),
      ...bash('desk-jira', ' edit', ' comment', ' create', ' create-batch', ' attach', ' labels', ...JIRA_NEVER), ...JIRA_TRANSITION_DENY,
    );
  }

  // An allow-list does NOT imply deny-everything-else for files: deny every OTHER working tree by name.
  let list = '';
  try { list = execFileSync('git', ['-C', WT, 'worktree', 'list', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); } catch { /* no git yet */ }
  for (const line of list.split('\n')) {
    const other = /^worktree (.+)$/.exec(line)?.[1];
    if (other && !WTS.includes(other)) deny.push(`Edit(${abs(other)}/**)`, `Edit(${abs(other)}/**)`, ...bash('git', ` -C ${other} *`, ` -C ${other}/*`));
  }

  // This repo's desk config.md, by itself and only through the Read tool. The credentials beside it
  // stay unreadable: the directory is never granted, and CREDS_DENY covers the spellings it lists.
  const configPath = E.configPathOrNull();
  if (configPath && existsSync(configPath)) allow.push(`Read(${abs(configPath)})`);
  deny.push(...CREDS_DENY, ...CLOUD_DENY, ...envDeny([...new Set([MAIN_ROOT, ...WTS].filter(Boolean))]));
  // The user's subagent definitions, which workers list and read when a skill names an agent.
  const agents = join(E.HOME, '.claude', 'agents');
  if (existsSync(agents)) dirs.add(agents);
  // The installed desk templates (install.sh copies them beside bin), which a ticket may tell a worker to commit.
  // It links through the current release, so whichever release an install makes current is readable too.
  const templates = join(E.deskHome(), 'templates');
  if (existsSync(templates)) dirs.add(templates);
  try { if (realpathSync(templates) !== templates) allow.push(`Read(${abs(join(realpathSync(E.deskHome()), 'releases'))}/*/templates/**)`); } catch { /* not installed */ }

  // The repo memory the user's own sessions write: the default login's, whatever login the worker runs on.
  // With the memory lever on, the worker's auto-memory is off (it gets a digest of the index in its
  // brief instead) and the memory folder is neither granted nor writable.
  const mem = E.memoryDir();
  if (E.leverOn('memory')) {
    opt.autoMemoryOff = true;
    deny.push(`Edit(${abs(mem)}/**)`);
  } else if (existsSync(mem)) dirs.add(mem);
  const lock = E.lockDir();
  dirs.add(lock);
  try { const real = realpathSync(lock); if (real !== lock) dirs.add(real); } catch { /* created on first lock */ }
  if (platform() === 'linux') dirs.add('/proc');
  // lever-part: wrappers start
  // With the wrappers lever on, what `desk-env lines` and the hints hook need to know about this
  // worker, written beside its settings: what it may read, and how it runs one test file.
  if (E.leverOn('wrappers')) {
    opt.wrappers = {
      worktree: WTS, dirs: [...WTS, ...dirs], creds: CREDS || null,
      envFiles: [...new Set([MAIN_ROOT, ...WTS].filter(Boolean))].flatMap((d) => ENV_FILES.map((rel) => join(d, rel))), lock: `${BIN_FORMS[BIN_FORMS.length - 1]}/with-lock.sh`,
      tests: items.filter((i) => i.id === 'test-cmd').map((i) => ({ dir: i.dir, cmd: `${PREFIX ? `${PREFIX} ` : ''}${i.cmd}` })),
    };
  }
  // lever-part: wrappers end
  opt.probes =[...probeBins].map((b) => `${PREFIX ? `${PREFIX} ` : ''}${b} --version`);
}

const settings = { permissions: { allow: [...new Set(allow)], deny: [...new Set(deny)], additionalDirectories: [...dirs] } };
if (opt.autoMemoryOff) settings.autoMemoryEnabled = false;
// Claude Code's bundled skills are the only ones in a worker's skill listing (--setting-sources ""
// drops the user's), and that listing is resent every turn: 13 skills, ~6,200 characters, measured
// 2026-09-30. Hide the ones no worker uses, but keep any the §4 Local review command names (e.g.
// `/code-review`), which the worker runs at Stage 4b. A bundled skill added later is listed until named here.
const BUNDLED_UNUSED = ['dataviz', 'update-config', 'keybindings-help', 'code-review', 'simplify', 'fewer-permission-prompts',
  'loop', 'schedule', 'claude-api', 'workflow-authoring', 'run', 'init', 'security-review'];
const reviewSkills = new Set(cfgList('local-review').map((v) => /^\/([A-Za-z0-9:_-]+)/.exec(String(v).trim())?.[1]).filter(Boolean));
settings.skillOverrides = Object.fromEntries(BUNDLED_UNUSED.filter((n) => !reviewSkills.has(n)).map((n) => [n, 'user-invocable-only']));
// The attribution hook normally lives in the user's settings, which workers do not load.
const HOOK = join(E.HOME, '.claude', 'hooks', 'deny-ai-attribution.py');
if (existsSync(HOOK)) {
  settings.hooks = { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `python3 "${HOOK}"`, timeout: 10 }] }] };
}
// Where §5 AI attribution is forbidden, /desk-setup turns Claude Code's trailer instruction off in the
// repo's .claude/settings.local.json, which --setting-sources "" drops too. Without this a worker is
// told to add the trailer and the hook above blocks its commit. Read as the hook reads it.
if (mode === 'worker' && E.attributionForbidden(cfg('ai-attribution'))) {
  settings.attribution = { commit: '', pr: '', sessionUrl: false };
}
// Blocks a worker's first attempt to end its turn with a background task running (claude -p kills
// it). It acts only under DESK_AUTOPILOT_WORKER=1, so triage sessions are untouched.
const STOP_HOOK = join(E.HOME, '.claude', 'hooks', 'desk-worker-stop.py');
if (existsSync(STOP_HOOK)) {
  settings.hooks = { ...settings.hooks, Stop: [{ hooks: [{ type: 'command', command: `python3 "${STOP_HOOK}"`, timeout: 30 }] }] };
}
// Refuses a worker's Read of a file and range it already read with the content unchanged: records
// each Read after it runs, checks before the next, and forgets them all on compaction.
const REREAD_HOOK = join(E.HOME, '.claude', 'hooks', 'desk-worker-reread.py');
if (existsSync(REREAD_HOOK)) {
  const h = (matcher) => ({ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: `python3 "${REREAD_HOOK}"`, timeout: 10 }] });
  const hooks = settings.hooks || {};
  settings.hooks = { ...hooks, PreToolUse: [...(hooks.PreToolUse || []), h('Read')], PostToolUse: [...(hooks.PostToolUse || []), h('Read')], PreCompact: [h()] };
}
// Hands a worker off to a fresh session partway through a stage once its context passes the handoff
// threshold (the handoff-threshold lever's value, else config §2's rows). It acts only in a worker
// (DESK_AUTOPILOT_WORKER=1 with DESK_HANDOFF_FILE, which spawn-worker.sh exports), and is registered
// only while the ticket has the lever, so with Phase 0 levers unset a worker hands off at stage ends.
const HANDOFF_HOOK = join(E.HOME, '.claude', 'hooks', 'desk-handoff.py');
if (mode === 'worker' && (E.leverOn('handoff-threshold') || E.leverValue('handoff-threshold') != null) && existsSync(HANDOFF_HOOK)) {
  const h = () => ({ hooks: [{ type: 'command', command: `python3 "${HANDOFF_HOOK}"`, timeout: 30 }] });
  const hooks = settings.hooks || {};
  settings.hooks = { ...hooks, PostToolUse: [...(hooks.PostToolUse || []), h()], Stop: [...(hooks.Stop || []), h()], SessionStart: [...(hooks.SessionStart || []), h()] };
}
// lever-part: wrappers start
// With the wrappers lever on, a command the allow-list refuses anyway is refused naming the single
// command that does the same (desk-env lines, the one test file through §4 Unit tests, no `cd`).
// It only ever denies, so it grants nothing; with the lever off it is not registered.
const HINTS_HOOK = join(E.HOME, '.claude', 'hooks', 'desk-worker-hints.py');
const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
if (opt.wrappers && existsSync(HINTS_HOOK)) {
  const hooks = settings.hooks || {};
  settings.hooks = { ...hooks, PreToolUse: [...(hooks.PreToolUse || []), { matcher: 'Bash', hooks: [{ type: 'command', command: `python3 "${HINTS_HOOK}" ${sq(resolve(opt.out))} ${sq(resolve(wrappersFile(opt.out)))}`, timeout: 10 }] }] };
}
// lever-part: wrappers end
// lever-part: meter start
// With the meter lever on, the same hook file reports after every tool call what the worker's session
// has used so far (turns, context, cost, time). On its own lever, whether or not wrappers is on.
const METER_HOOK = join(E.HOME, '.claude', 'hooks', 'desk-worker-hints.py');
if (mode === 'worker' && E.leverOn('meter') && existsSync(METER_HOOK)) {
  const hooks = settings.hooks || {};
  settings.hooks = { ...hooks, PostToolUse: [...(hooks.PostToolUse || []), { hooks: [{ type: 'command', command: `python3 "${METER_HOOK}" --meter "${join(E.binDir(), 'meter-cost.mjs')}"`, timeout: 10 }] }] };
}
// lever-part: meter end

// Validate before writing: a silently-ignored settings file is full permissions.
const p = JSON.parse(JSON.stringify(settings)).permissions;
if (!p.deny.length) { console.error('FAIL: deny list is empty — refusing to write settings'); process.exit(1); }
if (mode === 'worker' && !opt.probes.length) {
  console.error('FAIL: no toolchain allow rule — config §4 Package manager and the Toolchain command rows are unset. Run /desk-setup; refusing to guess a toolchain.');
  process.exit(1);
}
if ([...p.allow, ...p.deny].some((a) => /^(Edit|Write)\(\/[^/]/.test(a))) { console.error('FAIL: single-slash absolute rule would be ignored'); process.exit(1); }
const deadGlob = [...p.allow, ...p.deny].filter((a) => /^Bash\(.*\*.*:\*\)$/.test(a));
if (deadGlob.length) { console.error(`FAIL: a mid-pattern * with a trailing :* never matches: ${deadGlob[0]}`); process.exit(1); }
// Nothing that runs arbitrary programs may be allowed by bare name.
const WHOLESALE = ['git', 'gh', 'node', 'python', 'python3', 'bash', 'sh', 'docker', 'flock', 'env', 'npx', PM, PREFIX.split(/\s+/)[0]].filter(Boolean);
const wholesale = p.allow.filter((a) => WHOLESALE.some((b) => forms(b).some((f) => a === `Bash(${f}:*)`)) || /with-lock\.sh:\*\)$/.test(a));
if (wholesale.length) { console.error(`FAIL: wholesale allow rule would bypass the deny list: ${wholesale[0]}`); process.exit(1); }

mkdirSync(dirname(opt.out), { recursive: true });
writeFileSync(opt.out, `${JSON.stringify(settings, null, 2)}\n`);
// lever-part: wrappers start
if (opt.wrappers) writeFileSync(wrappersFile(opt.out), `${JSON.stringify(opt.wrappers, null, 2)}\n`);
// lever-part: wrappers end
for (const d of denied) console.log(`CONFIG_DENIED: ${d}`);
for (const g of granted) console.log(`CONFIG_GRANT: ${g}`);
for (const w of warns) console.log(`CONFIG_WARN: ${w}`);
for (const l of opt.readRepoLines ?? []) console.log(l);
if (mode === 'worker') for (const pr of opt.probes) console.log(`TOOLCHAIN_PROBE: ${pr}`);
