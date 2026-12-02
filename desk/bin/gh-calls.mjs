// The GitHub call log. A desk-started process (a supervisor tick, a pass, the merge driver, a worker)
// has gh-shim/ first on its PATH, so its every gh runs gh-shim/gh, which runs this: the real gh, by
// absolute path, with its arguments, output and exit code untouched, then one JSON line added to the
// machine's log, a file a local day, kept KEEP_DAYS:
//
//   ~/.desk-autopilot/machine/gh-calls/<YYYY-MM-DD>.jsonl      (DESK_GH_LOG_DIR overrides the folder)
//   { at, repo, caller, cmd, api, exit, counted[, status] }
//
// `api` is rest, graphql or none (a gh command that makes no API call), read from the command, not the
// wire. `counted` is false for a call GitHub answered 304, which its rate limit does not count, and for
// one making no API call; `status` is the HTTP status where gh printed it (`gh api -i`). A log that
// cannot be written is skipped in silence: the gh call's own result never depends on it.
//
// The machine profile's `gh-call-log` behaviour (on unless set off) decides whether desk puts the
// wrapper on PATH at all (shimmedPath). The report is `desk-gh calls` (desk-gh.mjs).
import { spawn, spawnSync } from 'node:child_process';
import { accessSync, appendFileSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SHIM_NAME = 'gh-shim';
export const SHIM_DIR = join(HERE, SHIM_NAME);
export const BEHAVIOUR = 'gh-call-log';
export const KEEP_DAYS = 14;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export const logDir = (env = process.env) => env.DESK_GH_LOG_DIR || join(env.HOME || homedir(), '.desk-autopilot', 'machine', 'gh-calls');

// PATH with the wrapper's folder first when `on`, and with no wrapper folder (of any desk release)
// when off, so a process started under an earlier setting follows this one.
export function shimmedPath(path, on, dir = SHIM_DIR) {
  const rest = String(path ?? '').split(':').filter((p) => p && basename(p) !== SHIM_NAME);
  return (on ? [dir, ...rest] : rest).join(':');
}

// PATH for a process desk starts, from the machine's `gh-call-log` behaviour as `behaviour(name)` reads
// it (desk-env.mjs machineBehaviour). A profile that cannot be read leaves PATH as it is.
export function ghCallPath(path, behaviour) {
  try { return shimmedPath(path, behaviour(BEHAVIOUR).value === 'on'); } catch { return path; }
}

const executable = (f) => { try { accessSync(f, constants.X_OK); return statSync(f).isFile(); } catch { return false; } };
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
      const flag = eq > 0 ? a.slice(0, eq) : a;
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

// The words naming the gh command, `pr view` or `api <path>` (its query string dropped).
export function commandOf(args) {
  if (args[0] === 'api') {
    const { endpoint } = apiParts(args.slice(1));
    return `api ${String(endpoint ?? '').replace(/\?.*$/, '')}`.trim();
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

const repoFromUrl = (u) => /github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/.exec(String(u ?? '').trim())?.[1] ?? null;
// The owner/name a call is about: its --repo, its api path or GraphQL repository, GH_REPO, else the
// origin of the git checkout it ran in. '' when none says.
export function repoOf(args, env = process.env, cwd = process.cwd(), gitRemote = originOf) {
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
function originOf(cwd) {
  const r = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd, encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? repoFromUrl(r.stdout) : null;
}

// What runs a command without being the caller: shells, interpreters and launchers.
const LAUNCHERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'env', 'node', 'python', 'python3', 'timeout', 'gtimeout',
  'setsid', 'nohup', 'xargs', 'sudo', 'exec', 'login', 'flock', 'caffeinate', 'with-lock.sh']);
const SCRIPT = /\.(mjs|cjs|js|sh|py)$/;
// The caller named by one process's command line: the script it runs (`node pass.mjs`, `bash
// merge-driver.sh`) or the program itself (`claude`), or null for a shell or launcher running
// something else (`zsh -c …`, `node -e …`), which defers to its parent.
export function callerIn(cmdline) {
  const words = String(cmdline ?? '').trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (i > 0 && (w.startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(w))) continue;
    const name = basename(w).replace(/^-/, '');
    if (/\/claude-code\//.test(w)) return 'claude';
    if (SCRIPT.test(name) && !LAUNCHERS.has(name)) return name;
    if (LAUNCHERS.has(name)) continue;
    return i === 0 ? name : null;
  }
  return null;
}
// The calling script: DESK_GH_CALLER where set, else the nearest ancestor of this wrapper that names
// one (callerIn). `ps` reads the process table: (pids, columns) -> ps's stdout for those pids, or all.
export function callerOf(env = process.env, ppid = process.ppid, ps = runPs) {
  if (env.DESK_GH_CALLER) return env.DESK_GH_CALLER;
  try {
    const parents = new Map();
    for (const l of String(ps(null, 'pid=,ppid=')).split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)/.exec(l);
      if (m) parents.set(Number(m[1]), Number(m[2]));
    }
    const chain = [];
    for (let p = ppid; p > 1 && chain.length < 8 && !chain.includes(p); p = parents.get(p)) chain.push(p);
    if (!chain.length) return 'unknown';
    const lines = new Map();
    for (const l of String(ps(chain, 'pid=,args=')).split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(l);
      if (m) lines.set(Number(m[1]), m[2]);
    }
    for (const p of chain) {
      const c = callerIn(lines.get(p));
      if (c) return c;
    }
  } catch { /* unknown below */ }
  return 'unknown';
}
function runPs(pids, columns) {
  const r = spawnSync('ps', ['-ww', ...(pids ? ['-p', pids.join(',')] : ['-ax']), '-o', columns], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.stdout ?? '';
}

const pad = (n) => String(n).padStart(2, '0');
export const dayOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
// A log record for one call.
export function record({ args, exit, status = null, at = new Date(), env = process.env, cwd = process.cwd(), caller = null, gitRemote = originOf }) {
  const api = apiOf(args);
  const rec = { at: at.toISOString(), repo: repoOf(args, env, cwd, gitRemote), caller: caller ?? callerOf(env), cmd: commandOf(args), api, exit };
  if (status != null) rec.status = status;
  rec.counted = api !== 'none' && status !== 304;
  return rec;
}
// Adds `rec` to its day's file; the first line of a day removes files older than KEEP_DAYS. Never throws.
export function appendRecord(rec, dir = logDir(), now = new Date()) {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${dayOf(now)}.jsonl`);
    const fresh = !existsSync(file);
    appendFileSync(file, `${JSON.stringify(rec)}\n`);
    if (fresh) prune(dir, now);
    return true;
  } catch { return false; }
}
function prune(dir, now) {
  const cut = dayOf(new Date(now.getTime() - KEEP_DAYS * 86400000));
  for (const f of readdirSync(dir)) {
    const m = DAY_FILE.exec(f);
    if (m && m[1] < cut) try { unlinkSync(join(dir, f)); } catch { /* the next day tries again */ }
  }
}

// The HTTP status at the head of what `gh api -i` printed, or null.
export const statusIn = (head) => Number(/^HTTP\/[\d.]+ (\d{3})/.exec(String(head ?? ''))?.[1]) || null;

// Runs the real gh with `args` as gh-shim/gh's process, then logs it. -> resolves when gh is done; the
// exit code is set on process.exitCode, and a gh ended by a signal ends this process with it.
export function wrap(args, env = process.env) {
  const gh = realGh(env);
  if (!gh) {
    const where = env.DESK_REAL_GH ? `DESK_REAL_GH (${env.DESK_REAL_GH}) is not an executable file` : 'no executable gh is on PATH outside the wrapper\'s folder';
    process.stderr.write(`desk gh wrapper (${join(SHIM_DIR, 'gh')}): the real gh was not found: ${where}. Install the GitHub CLI, or set DESK_REAL_GH to its path.\n`);
    process.exitCode = 127;
    return Promise.resolve();
  }
  const include = args[0] === 'api' && apiParts(args.slice(1)).include;
  return new Promise((done) => {
    const child = spawn(gh, args, { stdio: ['inherit', include ? 'pipe' : 'inherit', 'inherit'], env: { ...env, PATH: shimmedPath(env.PATH, false) } });
    const forward = (sig) => { try { child.kill(sig); } catch { /* already gone */ } };
    const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];
    for (const s of SIGNALS) process.on(s, forward);
    let head = '';
    if (include) {
      process.stdout.on('error', () => {});
      child.stdout.on('data', (c) => { if (head.length < 512) head += c.toString('latin1'); });
      child.stdout.pipe(process.stdout);
    }
    let over = false;
    const finish = () => { over = true; for (const s of SIGNALS) process.off(s, forward); };
    child.on('error', (e) => {
      if (over) return;
      finish();
      process.stderr.write(`desk gh wrapper: could not run ${gh}: ${e.message}\n`);
      process.exitCode = 127;
      done();
    });
    child.on('close', (code, signal) => {
      if (over) return;
      finish();
      try { appendRecord(record({ args, exit: code ?? `signal ${signal}`, status: include ? statusIn(head) : null, env })); } catch { /* the call stands */ }
      if (signal) { process.kill(process.pid, signal); return; }
      process.exitCode = code ?? 1;
      done();
    });
  });
}

// ---- the report --------------------------------------------------------------------------------------

// Every record in `dir` with `from` <= at < `to`, reading the day files those times fall on.
export function readCalls(dir, from, to) {
  const days = new Set();
  for (let t = from.getTime() - 86400000; t <= to.getTime() + 86400000; t += 86400000) days.add(dayOf(new Date(t)));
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

// -> the window a report covers: the clock hour `hour` names (YYYY-MM-DDTHH, local time), else the 60
// minutes up to `now`. Throws on an hour it cannot read.
export function windowOf(hour, now = new Date()) {
  if (hour == null) return { from: new Date(now.getTime() - 3600000), to: now };
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(String(hour));
  if (!m) throw new Error(`--hour "${hour}": want YYYY-MM-DDTHH, local time`);
  const from = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]));
  return { from, to: new Date(from.getTime() + 3600000) };
}

const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// The report's lines: the top `top` callers by count for REST and for GraphQL, each with how many of its
// calls GitHub answered 304 and so did not count.
export function reportLines(records, { from, to, top = 10, dir = '' } = {}) {
  const lines = [`GitHub calls from ${dayOf(from)} ${hm(from)} to ${dayOf(to) === dayOf(from) ? '' : `${dayOf(to)} `}${hm(to)} (local time)${dir ? `, from ${dir}` : ''}`];
  for (const [api, label] of [['rest', 'REST'], ['graphql', 'GraphQL']]) {
    const rows = records.filter((r) => r.api === api);
    const free = rows.filter((r) => r.counted === false).length;
    lines.push('', `${label}: ${rows.length} call${rows.length === 1 ? '' : 's'}${free ? `, ${free} answered 304 and not counted` : ''}`);
    if (!rows.length) continue;
    const by = new Map();
    for (const r of rows) {
      const c = by.get(r.caller ?? 'unknown') ?? { n: 0, free: 0 };
      c.n++; if (r.counted === false) c.free++;
      by.set(r.caller ?? 'unknown', c);
    }
    const ranked = [...by].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])).slice(0, top);
    const w = String(ranked[0][1].n).length;
    for (const [caller, c] of ranked) lines.push(`  ${String(c.n).padStart(w)}  ${caller}${c.free ? `  (${c.free} not counted)` : ''}`);
    if (by.size > top) lines.push(`  … and ${by.size - top} more caller${by.size - top === 1 ? '' : 's'}`);
  }
  const none = records.filter((r) => r.api === 'none').length;
  if (none) lines.push('', `No API call: ${none} (gh commands that only run locally)`);
  return lines;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain && process.argv[2] === 'wrap') await wrap(process.argv.slice(3));
