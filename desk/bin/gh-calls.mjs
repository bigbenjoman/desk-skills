// The GitHub call log. A desk-started process (a supervisor tick, a pass, the merge driver, a worker)
// has gh-shim/ first on its PATH, so its every gh runs gh-shim/gh, which runs this: the real gh, by
// absolute path, with its arguments, output and exit code untouched, then one JSON line added to the
// machine's log, a file a local day, kept KEEP_DAYS:
//
//   ~/.desk-autopilot/machine/gh-calls/<YYYY-MM-DD>.jsonl      (DESK_GH_LOG_DIR overrides the folder)
//   { at, repo, caller, role, identity, token, cmd, api, exit, counted[, read][, status][, cost][, requests][, held][, refused][, bypass][, stderr][, confirm][, mirror][, cacheRemoved] }
//
// `api` is rest, graphql or none (a gh command that makes no API call), read from the command, not the
// wire. `counted` is false for a call GitHub answered 304, which its rate limit does not count, and for
// one making no API call; `status` is the HTTP status where gh printed it (`gh api -i`, which is how
// desk's conditional reads ask: base-red.mjs condGet); `cost` the query cost a `gh api -i` GraphQL answer
// reported, where the query asked for `rateLimit { cost }` (the mirror's do); `requests` how many API
// requests a call that can make several made, where more than one (manyRequests). `role` is DESK_GH_ROLE
// (background, worker or mirror), else interactive; `identity` names whose token gh used and `token` its
// kind, never the token (identityOf, tokenTypeOf). `stderr` is the first line gh printed there for a call
// GitHub refused for a rate limit, which also has gh-budget.mjs probeRefusal log which counter refused it
// (probe). `confirm` is true on a read DESK_GH_CONFIRM=1 marks as the one live read that confirms a write
// (gh-confirm.mjs), and `mirror` is DESK_GH_MIRROR (`degraded`: a read made live because the GitHub mirror
// is down, mirror/reads.mjs). A log
// that cannot be written is skipped in silence: the gh call's own result never depends on it.
//
// One call's arguments are not passed on as given: the body of a PR comment, an issue comment or a PR
// review a worker posts (DESK_GH_ROLE worker) goes out with WORKER_POST as its first line (workerPost),
// so a reader of the PR's conversation can tell a worker's own words from the person's, whose login the
// worker may post from.
//
// Before a call that reaches the API, the wrapper also deletes each entry of gh's own response cache
// that holds a rate-limit refusal (dropRateLimitAnswers), so gh asks GitHub again rather than serving
// the refusal after the bucket resets; `cacheRemoved` lists the paths it deleted for that call.
//
// Desk puts the wrapper on PATH whatever the machine profile says (ghCallPath). Its `gh-call-log`
// behaviour (off unless set on) decides only whether a call is logged, read after each call, so a
// process started while it was on stops logging once it is set off. The report is `desk-gh calls`
// (desk-gh.mjs).
//
// Beside each call the wrapper reads the machine's GitHub budget figure for the bucket it spends from,
// and keeps a `gh api -i` answer's rate-limit headers as a reading for it (gh-budget.mjs).
//
// Before a call, a read (isRead) by a worker or a background process (DESK_GH_ROLE) whose bucket the
// budget reads empty is not sent: it fails at once with exit 75 (gh-budget.mjs BUDGET_EXIT) and a line
// naming the reset, and is logged `held: budget`, not counted (gh-budget.mjs readHold). A write, a read
// marked DESK_GH_CONFIRM=1 (the merge driver's and a pass's one live read before a write), the mirror's
// and the person's own calls, and any call with no figure, go out as ever.
//
// A call GitHub refuses as rate limited (its stderr says "already exceeded", or a `gh api -i` answer is a
// 403 with none left) writes the refusal hold (gh-budget.mjs holdFromRefusal): from then until the
// refusal's reset, every read by that identity from a worker or a background process is held the same
// way, whichever bucket it spends from, since the counter that refuses is not always the one
// /rate_limit shows. Its stderr is read for it wherever the wrapper keeps stderr (wrap): a desk process's
// always, the person's own only where it is not a terminal.
//
// A background process's read that bypasses the GitHub mirror (gh-direct-reads.mjs) is logged
// `bypass: true` with the log on or off. With the machine profile's gh-direct-reads row `deny` it is not
// sent: it fails with the budget exit code, logged `held: direct-reads` with its caller.
import { spawn } from 'node:child_process';
import { accessSync, appendFileSync, closeSync, constants as fsConstants, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, realpathSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { constants as osConstants, homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { cutText } from './cut-text.mjs';
import { DIRECT_READS_KEY, directReadsMode, liveWhy } from './gh-direct-reads.mjs';
import { httpHeader, splitHttp } from './http-answer.mjs';
import { isClaudeProcess } from './leases.mjs';
import { passThrough } from './lock-orphans.mjs';
import { localDay } from './machine.mjs';
import { plural } from './page-words.mjs';
import { psRows } from './ps-rows.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SHIM_NAME = 'gh-shim';
export const SHIM_DIR = join(HERE, SHIM_NAME);
export const BEHAVIOUR = 'gh-call-log';
export const KEEP_DAYS = 14;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export const logDir = (env = process.env) => env.DESK_GH_LOG_DIR || join(env.HOME || homedir(), '.desk-autopilot', 'machine', 'gh-calls');

// PATH with this release's wrapper folder first when `on`, and with no wrapper folder (of any desk
// release) when off, as the real gh the wrapper runs gets it.
export function shimmedPath(path, on, dir = SHIM_DIR) {
  const rest = String(path ?? '').split(':').filter((p) => p && basename(p) !== SHIM_NAME);
  return (on ? [dir, ...rest] : rest).join(':');
}

// PATH for a process desk starts: the wrapper's folder first, with `gh-call-log` on or off, since the
// wrapper is also what drops gh's cached rate-limit answers.
export const ghCallPath = (path) => shimmedPath(path, true);

// gh's response cache, as go-gh's config.CacheDir finds it: $XDG_CACHE_HOME/gh, else ~/.cache/gh (gh
// reads no variable naming the folder itself). Each answer is one
// file named by its request's SHA-256, `<2 hex>/<2 hex>/<the rest>`, holding the HTTP response as gh
// read it; gh serves it while it is younger than the call's TTL, and stores any answer below 500, a refusal included.
export const ghCacheDir = (env = process.env) => join(env.XDG_CACHE_HOME || join(env.HOME || homedir(), '.cache'), 'gh');
const CACHE_ENTRY = /^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]+$/;
// When the last sweep began, in ms, kept in the cache folder so it goes with the entries it covers.
export const SWEPT_FILE = '.desk-rate-limit-sweep';
// An entry written this soon before the last sweep began is read again, for filesystems whose times are coarse.
const SWEEP_SLACK_MS = 5000;
const HEAD_BYTES = 8192;

export { httpHeader, splitHttp };
// What `gh api -i` printed. gh exits non-zero on a 304, so the status is read from here rather than
// from its exit code. -> { status, etag, body }.
export function parseHttp(out) {
  const { status, head, body } = splitHttp(out);
  return { status, etag: httpHeader(head, 'etag'), body };
}

// -> true when an HTTP response, as gh caches it, is GitHub refusing for a rate limit: a 429; a 403
// with no requests left, a Retry-After or a body naming a rate limit (the secondary limits); or a
// GraphQL 200 whose error is RATE_LIMITED.
export function rateLimitAnswer(text) {
  const { status, head, body } = splitHttp(text);
  if (status === 429) return true;
  if (status === 403) return /^x-ratelimit-remaining:[ \t]*0[ \t\r]*$/im.test(head) || /^retry-after:/im.test(head) || /rate limit/i.test(body);
  if (status === 200) return /"type"\s*:\s*"RATE_LIMITED"/.test(body);
  return false;
}

// Deletes each gh cache entry in `dir` that holds a rate-limit answer (rateLimitAnswer), reading only
// the entries written since the last sweep began (SWEPT_FILE): an earlier sweep deleted each older one
// or found it no refusal, and gh rewriting an entry moves its time on. -> the paths deleted. Never throws.
export function dropRateLimitAnswers(dir = ghCacheDir(), now = Date.now()) {
  const removed = [];
  let names;
  try { names = readdirSync(dir, { recursive: true }); } catch { return removed; }
  let since = 0;
  try { since = Number(readFileSync(join(dir, SWEPT_FILE), 'utf8')) - SWEEP_SLACK_MS || 0; } catch { /* sweep them all */ }
  const buf = Buffer.alloc(HEAD_BYTES);
  for (const name of names) {
    if (!CACHE_ENTRY.test(String(name))) continue;
    const file = join(dir, String(name));
    try {
      if (statSync(file).mtimeMs < since) continue;
      const fd = openSync(file, 'r');
      let n;
      try { n = readSync(fd, buf, 0, HEAD_BYTES, 0); } finally { closeSync(fd); }
      if (rateLimitAnswer(buf.toString('latin1', 0, n))) { unlinkSync(file); removed.push(file); }
    } catch { /* gone, or not ours to read or delete */ }
  }
  try { writeFileSync(join(dir, SWEPT_FILE), String(now)); } catch { /* the next sweep reads them all */ }
  return removed;
}

const executable = (f) => { try { accessSync(f, fsConstants.X_OK); return statSync(f).isFile(); } catch { return false; } };
// The real gh: DESK_REAL_GH where set, else the first executable gh on PATH outside any wrapper folder.
// -> its absolute path, or null.
export function realGh(env = process.env) {
  if (env.DESK_REAL_GH) return executable(env.DESK_REAL_GH) ? env.DESK_REAL_GH : null;
  for (const d of String(env.PATH ?? '').split(':')) {
    if (!d || basename(d) === SHIM_NAME || !d.startsWith('/')) continue;
    if (executable(join(d, 'gh'))) return join(d, 'gh');
  }
  return null;
}

// gh api's flags that take a value, so the endpoint is the first word that is not one of their values.
const API_VALUE_FLAGS = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '-q', '--jq',
  '-t', '--template', '-p', '--preview', '--cache', '--hostname', '--input']);
// -> { endpoint, query, include } for `gh api <rest>`.
function apiParts(rest) {
  let endpoint = null, query = null, include = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '-i' || a === '--include') { include = true; continue; }
    if (a.startsWith('-') && a !== '-') {
      const eq = a.startsWith('--') ? a.indexOf('=') : -1;
      const flag = eq > 0 ? a.slice(0, eq) : a; // cut-ok: to an '=''s position
      if (!API_VALUE_FLAGS.has(flag) || eq > 0) {
        if (eq > 0 && /^(-f|--raw-field|-F|--field)$/.test(flag) && a.slice(eq + 1).startsWith('query=')) query = a.slice(eq + 7);
        continue;
      }
      const v = rest[++i];
      if (/^(-f|--raw-field|-F|--field)$/.test(flag) && String(v ?? '').startsWith('query=')) query = v.slice(6);
      continue;
    }
    endpoint ??= a;
  }
  return { endpoint, query, include };
}

// A query parameter whose value is a credential, by its name or by the value's own token form.
const SECRET_PARAM = /(?:^|[_-])(?:token|secret|password|passwd|key|sig|signature|auth|authorization|credentials?|code)$/i;
const SECRET_VALUE = /^(?:gh[pousr]_|github_pat_)/;
const REDACTED = '<redacted>';
const decoded = (s) => { try { return decodeURIComponent(s); } catch { return s; } };
// An api path with the value of every credential parameter in its query string replaced by REDACTED.
function redactQuery(path) {
  const q = path.indexOf('?');
  if (q < 0) return path;
  const params = path.slice(q + 1).split('&').map((p) => {
    const eq = p.indexOf('=');
    if (eq < 0) return p;
    const name = p.slice(0, eq); // cut-ok: to an '=''s position
    return SECRET_PARAM.test(decoded(name)) || SECRET_VALUE.test(decoded(p.slice(eq + 1))) ? `${name}=${REDACTED}` : p;
  });
  return `${path.slice(0, q)}?${params.join('&')}`; // cut-ok: to a '?''s position
}

// The words naming the gh command, `pr view` or `api <path>` (its query string kept, credentials
// redacted, so a log line tells reads of one endpoint with different filters apart).
export function commandOf(args) {
  if (args[0] === 'api') {
    const { endpoint } = apiParts(args.slice(1));
    return `api ${redactQuery(String(endpoint ?? ''))}`.trim();
  }
  const words = [];
  for (let i = 0; i < args.length && words.length < 2; i++) {
    if (args[i] === '-R' || args[i] === '--repo') { i++; continue; }
    if (!args[i].startsWith('-')) words.push(args[i]);
  }
  return words.length ? words.join(' ') : String(args[0] ?? '');
}

// Which API a gh command spends: gh's porcelain for pull requests, issues, repos, projects and
// discussions is GraphQL; `gh api` is GraphQL for `graphql` and REST otherwise; local commands make
// no call. Everything else is REST. A guess from the command, so a mixed command counts once, as its
// main API.
const GRAPHQL_CMDS = new Set(['pr', 'issue', 'repo', 'project', 'discussion', 'status']);
const LOCAL_CMDS = new Set(['config', 'alias', 'completion', 'help', 'version', 'browse', 'extension', '--version', '--help', '-h']);
export function apiOf(args) {
  const [cmd, sub] = commandOf(args).split(' ');
  if (cmd === 'api') return sub === 'graphql' ? 'graphql' : 'rest';
  if (!cmd || LOCAL_CMDS.has(cmd)) return 'none';
  if (cmd === 'auth') return sub === 'status' ? 'rest' : 'none';
  if (cmd === 'label') return sub === 'list' || sub === 'clone' ? 'graphql' : 'rest';
  return GRAPHQL_CMDS.has(cmd) ? 'graphql' : 'rest';
}

// The rate-limit bucket a call spends from, as the budget (gh-budget.mjs) files it: graphql, search for
// `gh api search/...`, else core; null for a call that makes none.
export function bucketOf(args) {
  const api = apiOf(args);
  if (api === 'none') return null;
  if (api === 'graphql') return 'graphql';
  return args[0] === 'api' && /^\/?search\//.test(String(apiParts(args.slice(1)).endpoint ?? '')) ? 'search' : 'core';
}

// The gh porcelain commands that only read, by command and subcommand (`*` any subcommand). Anything not
// named here counts as a write, so the budget never holds it. `auth status` reads the token's user from
// the API (apiOf: rest): a pass's health check sends it every pass, so a refusal hold holds it too
// (DS-1394), and health.mjs reads the held exit as the limit used up, never a sign-out.
const READS = {
  auth: ['status'], pr: ['view', 'list', 'status', 'checks', 'diff'], issue: ['view', 'list', 'status'], run: ['view', 'list', 'watch', 'download'],
  workflow: ['view', 'list'], release: ['view', 'list', 'download'], repo: ['view', 'list'], search: ['*'], status: ['*'],
  label: ['list'], cache: ['list'], ruleset: ['view', 'list', 'check'], gist: ['view', 'list'], secret: ['list'], variable: ['list', 'get'],
};
// Whether a gh call only reads, so an empty bucket may hold it (gh-budget.mjs readHold): a read-only
// porcelain command (READS), or a `gh api` call `refusal` passes. A call it cannot tell is not a read.
export function isRead(args) {
  if (args[0] === 'api') return refusal(args.slice(1)) == null;
  const [cmd, sub] = commandOf(args).split(' ');
  return !!READS[cmd] && (READS[cmd].includes('*') || READS[cmd].includes(sub));
}

// gh api's flags that cannot write, and whether each takes a value.
const FLAGS = {
  '-X': true, '--method': true, '-f': true, '--raw-field': true, '-F': true, '--field': true,
  '-H': true, '--header': true, '-q': true, '--jq': true, '-t': true, '--template': true,
  '-p': true, '--preview': true, '--cache': true, '--hostname': true,
  '-i': false, '--include': false, '--paginate': false, '--slurp': false, '--silent': false,
};
const FIELD = new Set(['-f', '--raw-field', '-F', '--field']);

// A GraphQL write is only ever spelled with the keyword `mutation` or `subscription`, so a query that
// holds either word anywhere is refused, inside a string or a comment too. No lexing: a scanner that
// ends a comment or a string where GitHub's parser does not would let a write through.
// -> the keyword, or null.
export function writeKeyword(query) {
  return /(?<![_A-Za-z])(mutation|subscription)(?![_0-9A-Za-z])/.exec(String(query))?.[1] ?? null;
}

// -> null when `gh api <args>` only reads, else why not (desk-gh.mjs read refuses it with that reason).
export function refusal(args) {
  let endpoint = null;
  let method = null;
  const fields = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-') || a === '-') {
      if (endpoint != null) return `a second endpoint "${a}"`;
      endpoint = a;
      continue;
    }
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    const flag = eq > 0 ? a.slice(0, eq) : a; // cut-ok: to an '=''s position
    if (!(flag in FLAGS)) return `${flag} is not a read-only gh api flag`;
    if (!FLAGS[flag]) { if (eq > 0) return `${flag} takes no value`; continue; }
    const value = eq > 0 ? a.slice(eq + 1) : args[++i];
    if (value == null) return `${flag} needs a value`;
    if (flag === '-X' || flag === '--method') method = value.toUpperCase();
    else if (flag === '-H' || flag === '--header') { if (/^\s*x-http-method-override\s*:/i.test(value)) return 'a method-override header'; }
    else if (FIELD.has(flag)) {
      const k = value.indexOf('=');
      if (k < 1) return `${flag} "${value}" is not key=value`;
      if ((flag === '-F' || flag === '--field') && value.slice(k + 1).startsWith('@')) return `${flag} reads a file`;
      fields.push([value.slice(0, k), value.slice(k + 1)]);
    }
  }
  if (!endpoint) return 'no endpoint';
  if (method && method !== 'GET') return `method ${method}`;
  if (/graphql/i.test(endpoint)) {
    if (endpoint !== 'graphql') return `endpoint "${endpoint}": write it as graphql`;
    if (method) return 'a method for graphql';
    const query = fields.filter(([k]) => k === 'query');
    if (query.length !== 1) return 'graphql needs exactly one query field';
    const write = writeKeyword(query[0][1]);
    return write ? `the word "${write}" (a GraphQL write)` : null;
  }
  if (fields.length && method !== 'GET') return 'fields without -X GET (gh would POST them)';
  return null;
}

// The owner/name a call is about: its --repo, its api path or GraphQL repository, GH_REPO, else
// `gitRemote(cwd)`, the repo the process works in (wrap passes desk-env.mjs currentRepo). '' when none says.
export function repoOf(args, env = process.env, cwd = process.cwd(), gitRemote = () => null) {
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-R' || args[i] === '--repo') && args[i + 1]) return args[i + 1];
    if (args[i].startsWith('--repo=')) return args[i].slice(7);
  }
  if (args[0] === 'api') {
    const { endpoint, query } = apiParts(args.slice(1));
    const path = /^\/?repos\/([^/?]+\/[^/?]+)/.exec(String(endpoint ?? ''));
    if (path) return path[1];
    const q = /repository\s*\(\s*owner\s*:\s*"([^"]+)"\s*,\s*name\s*:\s*"([^"]+)"/.exec(String(query ?? ''));
    if (q) return `${q[1]}/${q[2]}`;
  }
  if (env.GH_REPO) return env.GH_REPO;
  return gitRemote(cwd) ?? '';
}

// What runs a command without being the caller: shells, interpreters and launchers.
const LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'env', 'node', 'python', 'python3', 'timeout', 'gtimeout',
  'setsid', 'nohup', 'xargs', 'sudo', 'exec', 'login', 'flock', 'caffeinate', 'with-lock.sh']);
const SCRIPT = /\.(mjs|cjs|js|sh|py)$/;
// The caller named by one process's command line: the script a launcher runs (`node pass.mjs`, `bash
// merge-driver.sh`), or the program itself (`claude`), or null for a shell running a command string or
// a login shell (lock-orphans.mjs passThrough: `zsh -c source <snapshot>.sh && eval gh …`, how a tool
// call runs gh) or a launcher running no script (`node -e …`), which defers to its parent. ps joins argv with spaces, so a script is
// found as the first word ending in a script's name: a folder holding a space splits its path, not its
// name.
export function callerIn(cmdline) {
  const line = String(cmdline ?? '').trim();
  if (!line) return null;
  if (isClaudeProcess(line)) return 'claude';
  if (passThrough(line)) return null;
  const words = line.split(/\s+/);
  const first = basename(words[0]).replace(/^-/, '');
  if (!LAUNCHERS.has(first)) return first;
  for (const w of words.slice(1)) {
    const name = basename(w);
    if (SCRIPT.test(name) && !LAUNCHERS.has(name)) return name;
  }
  return null;
}
// The calling script: the nearest ancestor of this wrapper that names one (callerIn), from one read of
// the process table (`rows`: ps-rows.mjs psRows for pid, ppid and args).
export function callerOf(ppid = process.ppid, rows = () => psRows('pid=,ppid=,args=')) {
  try {
    const by = new Map(rows().map((r) => [r.pid, r]));
    const seen = new Set();
    for (let p = ppid; p > 1 && seen.size < 8 && !seen.has(p) && by.has(p); p = by.get(p).ppid) {
      seen.add(p);
      const c = callerIn(by.get(p).args);
      if (c) return c;
    }
  } catch { /* unknown below */ }
  return 'unknown';
}

// Whose token gh uses, never the token: DESK_GH_IDENTITY where set (the mirror names its App
// installation so); a token in GH_TOKEN or GITHUB_TOKEN, which gh takes before its own login, as
// `app installation` for an installation token (ghs_), else `token in <VAR> <fingerprint>`, the first
// 8 hex of its SHA-256, so two accounts' tokens count apart; else gh's own login for
// github.com, read from its hosts.yml (GH_CONFIG_DIR, else $XDG_CONFIG_HOME/gh, else ~/.config/gh), as
// `login <user>`; else unknown. Never an API call.
export function identityOf(env = process.env) {
  if (env.DESK_GH_IDENTITY) return env.DESK_GH_IDENTITY;
  for (const v of ['GH_TOKEN', 'GITHUB_TOKEN']) {
    if (env[v]) return env[v].startsWith('ghs_') ? 'app installation' : `token in ${v} ${createHash('sha256').update(env[v]).digest('hex').slice(0, 8)}`;
  }
  const user = ghLogin(env).user;
  return user ? `login ${user}` : 'unknown';
}
// gh's own login for github.com, from its hosts.yml: { user, token }, `token` only where gh keeps it there
// in plain text rather than in the keyring; {} for none.
function ghLogin(env) {
  const dir = env.GH_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'gh');
  try {
    const block = /^github\.com:[ \t]*\n((?:[ \t]+.*\n?|\s*\n)*)/m.exec(readFileSync(join(dir, 'hosts.yml'), 'utf8'))?.[1] ?? '';
    const user = /^([ \t]+)user:[ \t]*["']?([^"'\s]+)/m.exec(block);
    if (!user) return {};
    // The active account's token sits beside its `user:`, at the same indent; each account under `users:` deeper.
    return { user: user[2], token: new RegExp(`^${user[1]}oauth_token:[ \\t]*["']?([^"'\\s]+)`, 'm').exec(block)?.[1] ?? null };
  } catch { return {}; }
}

// The kind of token a call spent, named by the token's own prefix and never the token, so the report
// can count GraphQL points by token type: a token in GH_TOKEN or GITHUB_TOKEN by its prefix; gh's own
// login by the prefix of its token where hosts.yml holds it, else, kept in the keyring, `keyring OAuth
// (gho_)`, the token `gh auth login` gets; the mirror's App installation (DESK_GH_IDENTITY) as one.
const TOKEN_KINDS = [['github_pat_', 'fine-grained PAT (github_pat_)'], ['ghp_', 'classic PAT (ghp_)'], ['gho_', 'OAuth (gho_)'],
  ['ghs_', 'App installation (ghs_)'], ['ghu_', 'App user token (ghu_)']];
const kindOf = (token) => TOKEN_KINDS.find(([p]) => token.startsWith(p))?.[1] ?? 'token of no known kind';
export function tokenTypeOf(env = process.env) {
  if (env.DESK_GH_IDENTITY) return /^app installation\b/.test(env.DESK_GH_IDENTITY) ? kindOf('ghs_') : 'unknown';
  for (const v of ['GH_TOKEN', 'GITHUB_TOKEN']) if (env[v]) return kindOf(env[v]);
  const { user, token } = ghLogin(env);
  if (!user) return 'unknown';
  return token ? `gh login, ${kindOf(token)}` : 'keyring OAuth (gho_)';
}
// A log line's token type: its `token`, else, for a line from before that field, what its identity says.
export function tokenOfRecord(r) {
  if (r?.token) return r.token;
  const id = String(r?.identity ?? '');
  if (/^app installation\b/.test(id)) return kindOf('ghs_');
  if (id.startsWith('login ')) return 'gh login (token type not logged)';
  if (id.startsWith('token in ')) return 'token in the environment (type not logged)';
  return 'unknown';
}

// The cost GitHub reported for a GraphQL query that asked for `rateLimit { cost … }`, from what
// `gh api -i` printed (the wrapper keeps the head and the start of the body, where a query that asks for
// it first has it), or null where it is not there.
export function graphqlCost(out) {
  const { body } = splitHttp(out);
  const m = /"rateLimit"\s*:\s*\{[^{}]*?"cost"\s*:\s*(\d+)/.exec(body);
  return m ? Number(m[1]) : null;
}

// The first line of a gh call's stderr where it says GitHub refused the call for a rate limit ("API rate
// limit already exceeded", a secondary rate limit, a GraphQL RATE_LIMITED error), else null.
const REFUSED = /\bAPI rate limit (?:already )?exceeded\b|\bsecondary rate limit\b|\bRATE_LIMITED\b/i;
const LINE_MAX = 300;
export function refusedLine(stderr) {
  const s = String(stderr ?? '');
  if (!REFUSED.test(s)) return null;
  return cutText((s.split('\n').find((l) => l.trim()) ?? '').trim(), LINE_MAX);
}

// The calls that can make more than one request: a `gh api --paginate`, one a page, and `gh run view`,
// which reads the run, its jobs and their logs. For these the wrapper has gh print each request it makes
// (GH_DEBUG), counts them and keeps those lines off the caller's stderr (debugFilter).
export const manyRequests = (args) => (args[0] === 'api' ? args.includes('--paginate') : commandOf(args) === 'run view');
// Of those, the one gh asks a question for on a terminal: a `gh run view` naming no run or job id.
export const promptsOnTerminal = (args) => args[0] !== 'api' && !args.some((a) => /^\d+$/.test(a));
// The lines GH_DEBUG adds to stderr without its HTTP detail ("* Request at|to|took …"), and the echo of
// each git command gh runs ("[git remote -v]"), and of them the requests to the API: a run's log is
// fetched from a storage URL the API redirects to, which costs nothing.
const DEBUG_LINE = /^(?:\* Request (?:at|to|took)\b|[<>] |\[git(?:\.exe)?(?: .*)?\]\r?$)/;
const API_REQUEST = /^\* Request to https?:\/\/(?:api\.[^/\s]+|[^/\s]+\/api\/(?:v3|graphql))/;
// A stderr line filter for a call run with GH_DEBUG: push(text) -> the text to pass on, end() -> what is
// left, requests() -> the API requests named. `strip` false passes debug lines on too (the caller set
// GH_DEBUG itself).
export function debugFilter({ strip = true } = {}) {
  let partial = '', n = 0;
  const line = (l) => {
    if (!DEBUG_LINE.test(l)) return true;
    if (API_REQUEST.test(l)) n++;
    return !strip;
  };
  return {
    push(text) {
      const lines = (partial + text).split('\n');
      partial = lines.pop();
      return lines.filter(line).map((l) => `${l}\n`).join('');
    },
    end() { const l = partial; partial = ''; return l && line(l) ? l : ''; },
    requests: () => n,
  };
}

// A log record for one call. `cost`: a GraphQL query's reported cost (graphqlCost), where it had one.
// `held` is 'budget' for a read the wrapper did not send (readHold), which GitHub never saw; `refused`
// marks a call GitHub refused as rate limited (gh-budget.mjs refusedBy), and `read` whether it only read
// (isRead), so a replay of the log (budget-replay.mjs calls) can tell what a hold would have held;
// `stderr` the first line of gh's stderr for a call GitHub refused for a rate limit (refusedLine).
// `requests`: the API requests a call made, where the wrapper counted them (manyRequests) and it was
// more than one.
export function record({ args, exit, status = null, cost = null, cacheRemoved = [], held = null, refused = false, stderr = null, requests = null, bypass = false, at = new Date(), env = process.env, cwd = process.cwd(), caller = null, gitRemote = () => null }) {
  const api = apiOf(args);
  const rec = { at: at.toISOString(), repo: repoOf(args, env, cwd, gitRemote), caller: caller ?? callerOf(),
    role: env.DESK_GH_ROLE || 'interactive', identity: identityOf(env), token: tokenTypeOf(env), cmd: commandOf(args), api, exit };
  if (status != null) rec.status = status;
  if (api === 'graphql' && cost != null) rec.cost = cost;
  if (held) rec.held = held;
  if (refused) rec.refused = true;
  if (bypass) rec.bypass = true;
  if (stderr) rec.stderr = stderr;
  if (env.DESK_GH_CONFIRM === '1') rec.confirm = true;
  if (env.DESK_GH_MIRROR) rec.mirror = String(env.DESK_GH_MIRROR);
  if (api !== 'none') rec.read = isRead(args) && env.DESK_GH_CONFIRM !== '1';
  rec.counted = api !== 'none' && status !== 304 && !held;
  if (rec.counted && requests > 1) rec.requests = requests;
  if (cacheRemoved.length) rec.cacheRemoved = cacheRemoved;
  return rec;
}
// Adds `rec` to its day's file; the first line of a day removes files older than KEEP_DAYS. Never throws.
export function appendRecord(rec, dir = logDir(), now = new Date()) {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${localDay(now)}.jsonl`);
    const fresh = !existsSync(file);
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
    if (fresh) prune(dir, now);
    return true;
  } catch { return false; }
}
function prune(dir, now) {
  const cut = localDay(new Date(now.getTime() - KEEP_DAYS * 86400000));
  for (const f of readdirSync(dir)) {
    const m = DAY_FILE.exec(f);
    if (m && m[1] < cut) try { unlinkSync(join(dir, f)); } catch { /* the next day tries again */ }
  }
}

// Adds one call's line, unless the machine profile turns the log off (one it cannot read leaves it
// on). desk-env.mjs, for that and for the repo a call names nowhere, loads only now, after gh has run.
// `force` logs it with the log off too: a background read outside the mirror (gh-direct-reads.mjs),
// sent or refused, is always logged, as the call-log report is how a machine is checked before its
// gh-direct-reads row goes to deny.
async function logCall(args, { exit, head, cacheRemoved = [], held = null, refused = false, stderr = null, requests = null, caller = null, bypass = false, force = false, env }) {
  const E = await import('./desk-env.mjs');
  let on = true;
  try { on = E.machineBehaviour(BEHAVIOUR).value === 'on'; } catch { /* left on */ }
  if (!on && !force) return;
  const status = head == null ? null : parseHttp(head).status;
  const cost = head == null ? null : graphqlCost(head);
  const gitRemote = () => { try { return E.currentRepo().ownerRepo; } catch { return null; } };
  appendRecord(record({ args, exit, status, cost, cacheRemoved, held, refused, stderr, requests, caller, bypass, env, gitRemote }));
}
// Whether a call is a background read outside the GitHub mirror (gh-direct-reads.mjs): a read (isRead)
// that reaches the API, by a process in the background role, that liveWhy does not keep live.
export function bypassesMirror({ role, args, env = {} }) {
  return role === 'background' && apiOf(args) !== 'none' && isRead(args) && liveWhy(args, commandOf(args), env) == null;
}
// For a background read outside the mirror (bypassesMirror): { mode, key, code }, `mode` the machine
// profile's gh-direct-reads row (log or deny) and `code` the budget exit code; null for any other call.
// Never throws: a row it cannot read is log.
async function directRead(args, env) {
  try {
    if (!bypassesMirror({ role: env.DESK_GH_ROLE, args, env })) return null;
    let raw = null;
    try { raw = (await import('./desk-env.mjs')).machineValue(DIRECT_READS_KEY); } catch { /* log */ }
    return { mode: directReadsMode(raw), key: DIRECT_READS_KEY, code: (await import('./gh-budget.mjs')).BUDGET_EXIT };
  } catch { return null; }
}

// A call GitHub refused for a rate limit (`line`, refusedLine) has gh-budget.mjs probeRefusal read which
// counter refused it, into budget.log, at most once a minute per token, with the log on or off.
// Never throws.
async function probe(args, line, caller, env) {
  try {
    const [B, S] = await Promise.all([import('./gh-budget.mjs'), import('./mirror/store.mjs')]);
    const clean = { ...env, PATH: shimmedPath(env.PATH, false) };
    await B.probeRefusal(identityOf(env), { refused: { cmd: commandOf(args), bucket: bucketOf(args), caller, stderr: line }, gh: realGh(env), env: clean, root: S.mirrorRoot(env) });
  } catch { /* the call stands */ }
}

// Whether the machine's budget holds this call (gh-budget.mjs readHold): a read (isRead) by a worker or
// a background process, unless DESK_GH_CONFIRM=1 marks it the one read that confirms a write, or it is
// `gh api rate_limit`, which GitHub does not count and answers on an empty bucket. Read from the budget
// file as it stands, never refreshed, so it adds no wait. -> { resource, until, reset, B } or null.
// Never throws: a budget it cannot read holds nothing.
// Whether a hold may hold a call at all (heldFor; budget-replay.mjs holdsCall replays a log by it): a read
// (isRead) by a worker or a background process, not marked `confirm` (DESK_GH_CONFIRM=1), and not
// `gh api rate_limit`. `read` is whether it reads where that is known already (a call log's `read`, as a
// logged `api graphql` has lost the query isRead needs), else isRead's.
export function holdsRead({ role, args, confirm = false, read = isRead(args) }) {
  return (role === 'worker' || role === 'background') && !confirm && read && commandOf(args) !== 'api rate_limit';
}
async function heldFor(args, env) {
  const role = env.DESK_GH_ROLE;
  if (!holdsRead({ role, args, confirm: env.DESK_GH_CONFIRM === '1' })) return null;
  try {
    const [B, S] = await Promise.all([import('./gh-budget.mjs'), import('./mirror/store.mjs')]);
    const root = S.mirrorRoot(env), identity = identityOf(env);
    // The hold a refusal wrote (gh-budget.mjs refusalHold) holds every read by its identity, whichever bucket.
    const refused = B.refusalHold({ holds: B.readHolds(root), identity, now: Date.now() });
    if (refused) return { resource: refused.resource ?? bucketOf(args), until: refused.until, reset: refused.until / 1000, refused: true, B };
    const hold = B.readHold({ budget: B.readBudget(root), identity, resource: bucketOf(args), role });
    return hold && { ...hold, B };
  } catch { return null; }
}
// Writes the refusal hold (gh-budget.mjs holdFromRefusal) for a call GitHub refused for its rate limit, as
// its stderr or its `gh api -i` head shows (refusedBy). -> whether it was a refusal. Never throws.
// DESK_GH_REFUSAL_RESET (epoch seconds) is a test's fixed reset for a refusal that carried none, with no
// jitter, so a suite's hold ends at the same time on every run (the same-tree replay compares it).
async function refusalAnswer(args, { stderr, head, env }) {
  try {
    const B = await import('./gh-budget.mjs');
    const split = head ? splitHttp(head) : null;
    const refused = B.refusedBy({ stderr, head: split?.head ?? null, body: split?.body ?? '' });
    if (!refused) return false;
    const S = await import('./mirror/store.mjs');
    const fixed = refused.reset == null && /^\d+$/.test(env.DESK_GH_REFUSAL_RESET ?? '') ? Number(env.DESK_GH_REFUSAL_RESET) : null;
    B.holdFromRefusal(identityOf(env), { ...refused, reset: fixed ?? refused.reset, resource: refused.resource ?? bucketOf(args) },
      { root: S.mirrorRoot(env), ...(fixed != null && { jitter: 0 }), why: `a ${env.DESK_GH_ROLE || 'interactive'} \`gh ${commandOf(args)}\` was refused as rate limited` });
    return true;
  } catch { return false; }
}
const hhmmss = (ms) => { const d = new Date(ms), p = (n) => String(n).padStart(2, '0'); return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; };

const BUDGET = join(HERE, 'gh-budget.mjs');
// The machine's budget figure for the bucket a call spends from (gh-budget.mjs ensure), read beside the
// call rather than before it: a missing one is logged, and one past its minute is refreshed, while a
// mirror daemon runs, by a detached `gh-budget.mjs refresh` this process does not wait for. Nothing is
// refused or held here. -> a promise that never rejects.
function budgetCheck(args, env) {
  const resource = bucketOf(args);
  if (!resource) return Promise.resolve(null);
  return (async () => {
    const [B, S] = await Promise.all([import('./gh-budget.mjs'), import('./mirror/store.mjs')]);
    const clean = { ...env, PATH: shimmedPath(env.PATH, false) };
    // A refresh that cannot start (an `error` event, or a spawn that throws) is let go: with no listener
    // its error would end this process, and the gh call it rode along with, as an uncaught exception.
    const background = (res) => {
      try {
        const c = spawn(process.execPath, [BUDGET, 'refresh', res], { env: clean, stdio: 'ignore', detached: true });
        c.on('error', () => {});
        c.unref();
      } catch { /* the figure stays stale until the next call */ }
    };
    return B.ensure({ identity: identityOf(env), resource, root: S.mirrorRoot(env), env: clean, gh: realGh(env), background });
  })().catch(() => null);
}
// Keeps a `gh api -i` answer's rate-limit headers as a reading for the machine's budget, a refused
// one logged with its headers and request id. Never throws.
async function budgetAnswer(args, text, env) {
  try {
    const [B, S] = await Promise.all([import('./gh-budget.mjs'), import('./mirror/store.mjs')]);
    const { status, head, body } = splitHttp(text);
    const got = B.readingOf(head, { status, body, resource: bucketOf(args), source: 'wrapper' });
    if (got) B.record(identityOf(env), { answers: [got], root: S.mirrorRoot(env) });
  } catch { /* the call stands */ }
}
// ---- a worker's posts --------------------------------------------------------------------------------
// A worker (DESK_GH_ROLE worker: every headless session spawn-worker.sh starts) writes its PR comments
// and review bodies in its own words, often from the login the person posts from too, so nothing in one
// says a worker wrote it. A reader that takes the person's words off the PR (undraft.mjs redraftAsk, for
// why a PR was put back to draft) would then take a worker's reply for theirs. So the wrapper marks each:
// the body of a worker's `gh pr comment`, `gh issue comment` or `gh pr review` is sent with WORKER_POST
// as its first line, which GitHub does not show. A body already opening with a desk marker, or with a
// local review's own (`reports`, review-gate.mjs LOCAL_MARKERS: a review report is read by its first
// line), and an empty one are sent as given.
const WORKER_POST = '<!-- desk-worker -->';
const POST_CMDS = new Set(['pr comment', 'issue comment', 'pr review']);
const marked = (body, reports) => (!body.trim() || /^\s*<!--\s*desk/.test(body) || reports.includes(body.trimStart().split('\n', 1)[0].trim()) ? body : `${WORKER_POST}\n${body}`);
// Those commands' flags that take a value, long and short: the body, the file holding it, or neither.
const POST_LONG = { '--body': 'body', '--body-file': 'file', '--repo': null };
const POST_SHORT = { b: 'body', F: 'file', R: null };
// Each body `args` names: [{ kind: 'body' | 'file', value, put(out, v) }], `put` writing a new value where
// the old one stood, in the form the flag was written (`--body x`, `--body=x`, `-b x`, `-bx`, `-b=x`, and
// a short flag closing a group, `-cb x`).
function postBodies(args) {
  const found = [];
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    const a = args[i];
    let flag, kind, rest = null;
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      flag = eq > 0 ? a.slice(0, eq) : a; // cut-ok: to an '=''s position
      if (!Object.hasOwn(POST_LONG, flag)) continue;
      kind = POST_LONG[flag];
      if (eq > 0) { flag += '='; rest = a.slice(eq + 1); }
    } else if (/^-[A-Za-z]/.test(a)) {
      const k = [...a].findIndex((c, j) => j > 0 && Object.hasOwn(POST_SHORT, c));
      if (k < 0) continue;
      kind = POST_SHORT[a[k]];
      flag = a.slice(0, k + 1);
      if (a.length > k + 1) { if (a[k + 1] === '=') flag += '='; rest = a.slice(flag.length); }
    } else continue;
    const at = rest == null ? ++i : i;
    const value = rest ?? args[at];
    if (kind && value != null) found.push({ kind, value, put: (out, v) => { out[at] = rest == null ? v : `${flag}${v}`; } });
  }
  return found;
}
// What a worker's post is sent as: { args, done } (`done` removes the copies made), or null for any
// other call, which is sent as given. A body file is never changed: its marked text goes in a file of the
// wrapper's own, as does a body read from stdin (`--body-file -`), which gh could not read a second time.
// A file that cannot be read is left for gh to refuse. Rejects where a body cannot be marked (its copy
// cannot be written), and the caller then sends nothing: an unmarked post would read as the person's.
async function workerPost(args, env) {
  if (env.DESK_GH_ROLE !== 'worker' || !POST_CMDS.has(commandOf(args))) return null;
  const { LOCAL_MARKERS } = await import('../templates/scripts/desk/review-gate.mjs');
  const out = [...args];
  let dir = null;
  postBodies(args).forEach((b, n) => {
    if (b.kind === 'body') { b.put(out, marked(b.value, LOCAL_MARKERS)); return; }
    let text;
    try { text = readFileSync(b.value === '-' ? 0 : b.value, 'utf8'); } catch { return; }
    const sent = marked(text, LOCAL_MARKERS);
    if (b.value !== '-' && sent === text) return;
    dir ??= mkdtempSync(join(tmpdir(), 'desk-gh-post-'));
    const copy = join(dir, `body-${n}.md`);
    writeFileSync(copy, sent);
    b.put(out, copy);
  });
  return { args: out, done: () => { if (dir) try { rmSync(dir, { recursive: true, force: true }); } catch { /* a stray copy in the temp folder */ } } };
}
// Since when this machine's passes have started workers whose posts are marked: the ISO time of the
// first pass to run with this wrapper (`create`, which a pass that is no dry run sets, as it puts the
// wrapper on its workers' PATH), kept in the machine's folder beside the call log; null with none kept.
// A worker started before then posted unmarked, and may still, so a reader of unmarked posts takes none
// it cannot place after it (undraft.mjs redraftAsk).
export function workerPostsMarkedSince({ create = false, env = process.env, now = new Date() } = {}) {
  const file = join(dirname(logDir(env)), 'worker-posts-marked-since');
  try {
    const at = readFileSync(file, 'utf8').trim();
    if (Number.isFinite(Date.parse(at))) return at;
  } catch { /* none kept yet */ }
  if (!create) return null;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${now.toISOString()}\n`);
    return now.toISOString();
  } catch { return null; }
}

// What of a `gh api -i` answer the wrapper keeps: its head and the start of its body.
const HEAD_MAX = 64 * 1024;
// What of gh's stderr the wrapper keeps, to find a rate-limit refusal in (refusedLine, refusalAnswer).
const ERR_MAX = 16 * 1024;

// Runs the real gh with `args` as gh-shim/gh's process, once gh's cached rate-limit answers are gone
// for a call that reaches the API (dropRateLimitAnswers), then logs it (logCall). -> resolves when gh is
// done, with process.exitCode gh's exit code, or for a gh ended by a signal the shell's 128 + its
// number, the signal raised on this process too where Node would not ignore it. A read the machine's
// budget holds (heldFor) is not sent: it fails at once with gh-budget.mjs BUDGET_EXIT, saying until when,
// and is logged as held.
export async function wrap(args, env = process.env) {
  const gh = realGh(env);
  if (!gh) {
    const where = env.DESK_REAL_GH ? `DESK_REAL_GH (${env.DESK_REAL_GH}) is not an executable file` : 'no executable gh is on PATH outside the wrapper\'s folder';
    process.stderr.write(`desk gh wrapper (${join(SHIM_DIR, 'gh')}): the real gh was not found: ${where}. Install the GitHub CLI, or set DESK_REAL_GH to its path.\n`);
    process.exitCode = 127;
    return;
  }
  const hold = await heldFor(args, env);
  if (hold) {
    const code = hold.B.BUDGET_EXIT;
    const why = hold.refused
      ? `GitHub refused a call by ${identityOf(env)} as rate limited, so its reads are held until ${new Date(hold.until).toISOString()}`
      : `the GitHub ${hold.resource} budget for ${identityOf(env)} is empty until it resets at ${new Date(hold.reset * 1000).toISOString()}`
        + `${hold.until > hold.reset * 1000 ? `, and this process reads again from ${new Date(hold.until).toISOString()}` : ''}`;
    process.stderr.write(`desk gh wrapper: this ${env.DESK_GH_ROLE} read was not sent: ${why} (${hhmmss(hold.until)} local time). `
      + `It ends at once with exit ${code}, the budget exit code, rather than wait: the read is unread, not refused. Writes are still sent.\n`);
    try { await logCall(args, { exit: code, head: null, held: 'budget', env }); } catch { /* the hold stands */ }
    process.exitCode = code;
    return;
  }
  const direct = await directRead(args, env);
  if (direct?.mode === 'deny') {
    const caller = callerOf();
    process.stderr.write(`desk gh wrapper: this background read was not sent: \`gh ${commandOf(args)}\` from ${caller} bypasses the GitHub mirror, and this computer's ${direct.key} row is deny. `
      + `It ends at once with exit ${direct.code}, the budget exit code: read it from the mirror (mirror/reads.mjs), or mark the one live read before a write DESK_GH_CONFIRM=1. Writes are still sent.\n`);
    try { await logCall(args, { exit: direct.code, head: null, held: 'direct-reads', bypass: true, caller, env, force: true }); } catch { /* the refusal stands */ }
    process.exitCode = direct.code;
    return;
  }
  let post = null;
  try { post = await workerPost(args, env); } catch (e) {
    process.stderr.write(`desk gh wrapper: this worker's post was not sent: its body could not be marked as a worker's (${e.message}). Nothing was posted: post it again.\n`);
    process.exitCode = 1;
    return;
  }
  const include = args[0] === 'api' && apiParts(args.slice(1)).include;
  const cacheRemoved = apiOf(args) === 'none' ? [] : dropRateLimitAnswers(ghCacheDir(env));
  // gh's stderr is passed on through a pipe, so a rate-limit refusal it prints can be read (refusedLine,
  // and refusalAnswer's hold), unless it goes to a terminal: gh draws its prompts and progress there,
  // which a pipe would change. A desk process (DESK_GH_ROLE set) has no prompts to draw, so its stderr
  // is read even from a terminal: its refusal must still hold its reads.
  // A call that can make several requests is counted through gh's own request lines, so its stderr is
  // piped on a terminal too, unless gh would prompt there.
  const many = apiOf(args) !== 'none' && manyRequests(args) && !(process.stderr.isTTY && promptsOnTerminal(args));
  const keepErr = apiOf(args) !== 'none' && (!!env.DESK_GH_ROLE || !process.stderr.isTTY || many);
  const count = many ? debugFilter({ strip: !env.GH_DEBUG }) : null;
  return new Promise((done) => {
    const child = spawn(gh, post?.args ?? args, { stdio: ['inherit', include ? 'pipe' : 'inherit', keepErr ? 'pipe' : 'inherit'],
      env: { ...env, PATH: shimmedPath(env.PATH, false), ...(count && !env.GH_DEBUG ? { GH_DEBUG: '1' } : {}) } });
    let err = '';
    const pass = (c) => { if (!c.length) return; if (err.length < ERR_MAX) err += c.toString('utf8'); process.stderr.write(c); };
    const text = new StringDecoder('utf8');
    if (keepErr) {
      process.stderr.on('error', () => { /* a reader that closed early: gh's own write fails as it would have */ });
      child.stderr.on('data', (c) => pass(count ? count.push(text.write(c)) : c));
    }
    const budget = budgetCheck(args, env);
    const forward = (sig) => { try { child.kill(sig); } catch { /* already gone */ } };
    const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const s of SIGNALS) process.on(s, forward);
    let head = '', broken = false;
    if (include) {
      // A reader that closes early ends gh as the closed pipe would have, rather than leaving it
      // blocked on a pipe nobody drains, and the wrapper exits as a write to it would (141), even
      // where gh had already finished.
      process.stdout.on('error', () => { broken = true; child.stdout.unpipe(process.stdout); child.stdout.resume(); forward('SIGPIPE'); });
      child.stdout.on('data', (c) => { if (head.length < HEAD_MAX) head += c.toString('latin1'); });
      child.stdout.pipe(process.stdout);
    }
    let over = false;
    const finish = () => { over = true; for (const s of SIGNALS) process.off(s, forward); post?.done(); };
    child.on('error', (e) => {
      if (over) return;
      finish();
      process.stderr.write(`desk gh wrapper: could not run ${gh}: ${e.message}\n`);
      process.exitCode = 127;
      done();
    });
    child.on('close', async (code, signal) => {
      if (over) return;
      finish();
      if (count) { pass(count.push(text.end())); pass(count.end()); }
      // A refusal holds the identity's worker and background reads from now (gh-budget.mjs holdFromRefusal).
      const refused = code !== 0 || include ? await refusalAnswer(args, { stderr: err, head: include ? head : null, env }) : false;
      const line = refusedLine(err);
      const caller = line ? callerOf() : null;
      const requests = count ? count.requests() : null;
      try { await logCall(args, { exit: code ?? `signal ${signal}`, head: include ? head : null, cacheRemoved, refused, stderr: line, requests, caller, env, bypass: !!direct, force: !!direct }); } catch { /* the call stands */ }
      if (include && head) await budgetAnswer(args, head, env);
      if (line) await probe(args, line, caller, env);
      await budget;
      if (signal) {
        process.exitCode = 128 + (osConstants.signals[signal] ?? 0);
        if (signal !== 'SIGPIPE') try { process.kill(process.pid, signal); } catch { /* the exit code says it */ }
      } else process.exitCode = broken ? 128 + osConstants.signals.SIGPIPE : code ?? 1;
      done();
    });
  });
}

// ---- the report --------------------------------------------------------------------------------------

// Every record in `dir` with `from` <= at < `to`, reading the day files those times fall on. The days
// step by calendar date, not by 24 hours, so a 23-hour clock-change day is not stepped over.
export function readCalls(dir, from, to) {
  const days = new Set();
  const d = new Date(from.getTime() - 86400000);
  d.setHours(12, 0, 0, 0);
  for (const end = to.getTime() + 86400000; d.getTime() <= end; d.setDate(d.getDate() + 1)) days.add(localDay(d));
  const out = [];
  for (const day of [...days].sort()) {
    let text;
    try { text = readFileSync(join(dir, `${day}.jsonl`), 'utf8'); } catch { continue; }
    for (const l of text.split('\n')) {
      if (!l.trim()) continue;
      let r;
      try { r = JSON.parse(l); } catch { continue; }
      const at = Date.parse(r?.at);
      if (at >= from.getTime() && at < to.getTime()) out.push(r);
    }
  }
  return out;
}

// -> the window a report covers: `hours` clock hours from the one `hour` names (YYYY-MM-DDTHH, local
// time), else the `hours` × 60 minutes up to `now`. Throws on an hour it cannot read.
export function windowOf(hour, now = new Date(), hours = 1) {
  if (hour == null) return { from: new Date(now.getTime() - hours * 3600000), to: now };
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(String(hour));
  if (!m) throw new Error(`--hour "${hour}": want YYYY-MM-DDTHH, local time`);
  const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]));
  return { from, to: new Date(from.getTime() + hours * 3600000) };
}

const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
// The report's lines: the top `top` callers by count for REST and for GraphQL, each with how many of its
// calls GitHub answered 304 and so did not count, and the query cost its calls reported (the mirror's
// snapshot among them); then the API calls by role and by token identity (a line from before those
// fields reads as unknown). A read the budget held was never sent, so it is not a call: each API's line
// says how many were held, apart from its calls. Then how often the mirror read each repo
// (cadenceLines), and last GraphQL points by hour (pointsLines).
export function reportLines(records, { from, to, top = 10, dir = '' } = {}) {
  const lines = [`GitHub calls from ${localDay(from)} ${hm(from)} to ${localDay(to) === localDay(from) ? '' : `${localDay(to)} `}${hm(to)} (local time)${dir ? `, from ${dir}` : ''}`];
  const held = records.filter((r) => r.held);
  records = records.filter((r) => !r.held);
  for (const [api, label] of [['rest', 'REST'], ['graphql', 'GraphQL']]) {
    const rows = records.filter((r) => r.api === api);
    const free = rows.filter((r) => r.counted === false).length;
    const kept = held.filter((r) => r.api === api && r.held === 'budget').length;
    // A call the wrapper counted several requests for (`requests`) counts each.
    const sent = rows.filter((r) => r.counted !== false), reqs = sent.reduce((s, r) => s + (r.requests > 1 ? r.requests : 1), 0);
    lines.push('', `${label}: ${rows.length} call${rows.length === 1 ? '' : 's'}${reqs > sent.length ? ` (${reqs} requests)` : ''}${free ? `, ${free} answered 304 and not counted` : ''}${kept ? `; ${kept} more read${kept === 1 ? '' : 's'} held for an empty budget and not sent` : ''}`);
    if (!rows.length) continue;
    const by = new Map();
    for (const r of rows) {
      const c = by.get(r.caller ?? 'unknown') ?? { n: 0, free: 0, cost: 0, costed: 0 };
      c.n++; if (r.counted === false) c.free++;
      if (Number.isFinite(r.cost)) { c.cost += r.cost; c.costed++; }
      by.set(r.caller ?? 'unknown', c);
    }
    const ranked = [...by].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, top); // cut-ok: a list
    const w = String(ranked[0][1].n).length;
    // A GraphQL caller whose queries reported their cost: the points those calls cost, in all.
    const costWords = (c) => (c.costed ? `query cost ${c.cost} over ${c.costed} call${c.costed === 1 ? '' : 's'}` : '');
    for (const [caller, c] of ranked) {
      const notes = [c.free ? `${c.free} not counted` : '', costWords(c)].filter(Boolean);
      lines.push(`  ${String(c.n).padStart(w)}  ${caller}${notes.length ? `  (${notes.join('; ')})` : ''}`);
    }
    if (by.size > top) lines.push(`  … and ${by.size - top} more caller${by.size - top === 1 ? '' : 's'}`);
  }
  const api = records.filter((r) => r.api === 'rest' || r.api === 'graphql');
  for (const [field, label] of [['role', 'By role'], ['identity', 'By token identity']]) {
    if (!api.length) break;
    const by = new Map();
    for (const r of api) {
      const k = r[field] || 'unknown';
      const c = by.get(k) ?? { rest: 0, graphql: 0 };
      c[r.api]++;
      by.set(k, c);
    }
    const ranked = [...by].sort((a, b) => (b[1].rest + b[1].graphql) - (a[1].rest + a[1].graphql) || a[0].localeCompare(b[0]));
    const w = String(ranked[0][1].rest + ranked[0][1].graphql).length;
    lines.push('', `${label}:`);
    for (const [k, c] of ranked) lines.push(`  ${String(c.rest + c.graphql).padStart(w)}  ${k}  (${c.rest} REST, ${c.graphql} GraphQL)`);
  }
  const none = records.filter((r) => r.api === 'none').length;
  if (none) lines.push('', `No API call: ${none} (gh commands that only run locally)`);
  return [...lines, ...bypassLines([...records, ...held], top), ...cadenceLines(records), ...pointsLines(records, top)];
}
// Background reads outside the GitHub mirror (gh-direct-reads.mjs; `bypass` on the line), sent and
// refused, by caller and command, busiest first; a window with none says so, the check a machine's
// gh-direct-reads row is set to deny on.
function bypassLines(records, top) {
  const rows = records.filter((r) => r.bypass);
  const refused = rows.filter((r) => r.held === 'direct-reads').length;
  if (!rows.length) return ['', 'Background reads outside the mirror: none'];
  const by = new Map();
  for (const r of rows) { const k = `${r.caller ?? 'unknown'}  gh ${r.cmd}`; by.set(k, (by.get(k) ?? 0) + 1); }
  const ranked = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const w = String(ranked[0][1]).length;
  return ['', `Background reads outside the mirror: ${rows.length}${refused ? `, ${refused} refused (gh-direct-reads deny)` : ''}`,
    ...ranked.slice(0, top).map(([k, n]) => `  ${String(n).padStart(w)}  ${k}`), // cut-ok: a list
    ...(ranked.length > top ? [`  … and ${ranked.length - top} more`] : [])];
}

const pointsOf = (r) => (Number.isFinite(r.cost) ? r.cost : 1);
// Calls of one repo by the mirror closer together than this are one read: a snapshot's pages, the
// changed PRs it then reads, and their review threads.
export const MIRROR_READ_GAP_MS = 30 * 1000;
// How often the mirror read each repo: per repo its GraphQL calls with the mirror role, as reads
// (MIRROR_READ_GAP_MS), the median gap between reads and the points they cost (pointsOf), busiest first.
function cadenceLines(records) {
  const by = new Map();
  for (const r of records) {
    if (r.role !== 'mirror' || r.api !== 'graphql' || r.counted === false || r.held) continue;
    const c = by.get(r.repo || 'unknown') ?? { at: [], points: 0 };
    c.at.push(Date.parse(r.at)); c.points += pointsOf(r);
    by.set(r.repo || 'unknown', c);
  }
  if (!by.size) return [];
  const rows = [...by].map(([repo, c]) => {
    const at = c.at.sort((a, b) => a - b);
    const reads = at.filter((t, i) => i === 0 || t - at[i - 1] > MIRROR_READ_GAP_MS);
    const gaps = reads.slice(1).map((t, i) => t - reads[i]).sort((a, b) => a - b);
    const median = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
    return { repo, reads: reads.length, median, points: c.points };
  }).sort((a, b) => b.points - a.points || a.repo.localeCompare(b.repo));
  const lines = ['', 'Mirror reads by repo (GraphQL calls by the mirror within 30s of each other are one read):'];
  for (const r of rows) {
    const every = r.median == null ? '' : `, about every ${r.median < 90000 ? `${Math.round(r.median / 1000)}s` : `${Math.round(r.median / 60000)} min`}`;
    lines.push(`  ${r.repo}  ${plural(r.reads, 'read')}${every}, ${plural(r.points, 'point')}`);
  }
  return lines;
}

// GraphQL points for each clock hour of the records (local time), by token type (tokenOfRecord), by
// caller and by repo, the top `top` of each. A call whose record carries the cost its query reported
// (`cost`, graphqlCost) counts that; any other is taken as one point, an estimate, as most queries cost one.
function pointsLines(records, top) {
  const gql = records.filter((r) => r.api === 'graphql' && r.counted !== false && !r.held);
  if (!gql.length) return [];
  const hours = new Map();
  const bump = (m, k, p) => m.set(k, (m.get(k) ?? 0) + p);
  for (const r of gql) {
    const d = new Date(r.at);
    d.setMinutes(0, 0, 0);
    const p = pointsOf(r);
    const h = hours.get(d.getTime()) ?? { n: 0, token: new Map(), caller: new Map(), repo: new Map() };
    h.n += p; bump(h.token, tokenOfRecord(r), p); bump(h.caller, r.caller ?? 'unknown', p); bump(h.repo, r.repo || 'no repo', p);
    hours.set(d.getTime(), h);
  }
  const ranked = (m) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const topOf = (m) => { const all = ranked(m); return `${all.slice(0, top).map(([k, c]) => `${c} ${k}`).join(', ')}${all.length > top ? `, and ${all.length - top} more` : ''}`; };
  const lines = ['', 'GraphQL points by hour (an estimate: a query\'s reported cost where its record has one, else one point for each GraphQL call counted):'];
  for (const [ms, h] of [...hours].sort((a, b) => a[0] - b[0])) {
    const d = new Date(ms);
    lines.push(`  ${localDay(d)} ${hm(d)}  ${plural(h.n, 'point')}`);
    lines.push(`    by token type: ${ranked(h.token).map(([k, c]) => `${c} ${k}`).join(', ')}`);
    lines.push(`    by caller: ${topOf(h.caller)}`);
    lines.push(`    by repo: ${topOf(h.repo)}`);
  }
  return lines;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { wrap };
if (isMain && Object.hasOwn(SUBCOMMANDS, process.argv[2])) await SUBCOMMANDS[process.argv[2]](process.argv.slice(3));
