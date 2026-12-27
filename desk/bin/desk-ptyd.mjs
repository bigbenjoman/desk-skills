#!/usr/bin/env node
// desk-ptyd: the pty daemon that hosts Desk's terminals, kept alive by launchd (com.desk-skills.ptyd)
// apart from the desk-ui server, so a terminal outlives a restart of that server. It runs only claude
// with a desk skill, or claude --resume of a session it knows; anything else is refused and nothing runs.
//   node desk-ptyd.mjs serve                 run the daemon (what launchd runs). Exits 4 when node-pty
//                                            is not installed, 3 when another daemon answers the socket
//   node desk-ptyd.mjs install --src <desk/ptyd>   install node-pty into ~/.claude/desk/ptyd (npm ci on
//                                            the committed lockfile) when it changed, then load the launchd
//                                            job; a job already running with the same plist keeps running,
//                                            and with it every terminal. A build that fails, or cannot start
//                                            a program, keeps the previous one, names its log and exits 1;
//                                            with none that can, terminals stay unavailable and the job is
//                                            not loaded. An installed copy that cannot is repaired
//   node desk-ptyd.mjs uninstall             unload the launchd job and remove its plist and ~/.claude/desk/ptyd
//
// The socket, ~/.desk-autopilot/ui/ptyd/ptyd.sock, is chmod 600 in a chmod 700 folder: only this user
// can connect. Each line either way is one JSON object. A request is { re, op, ... } and its answer
// { re, ok: true, ... } or { re, ok: false, error: { code, message } }:
//   ping                                     { version }
//   open { argv, cwd, env?, cols?, rows? }   { id, sessionId, pid }: argv is ['claude', '/desk-<skill> <args>']
//                                            or ['claude', '--resume', <session id>]; cwd a configured
//                                            repo's checkout or one of its worktrees; env only
//                                            CLAUDE_CONFIG_DIR, DESK_REPO_DIR and DESK_REPO_ROOT
//   list                                     { items: [{ id, sessionId, argv, cwd, pid, state, code, startedAt }] }
//   attach { id }                            { scrollback (base64: the last 256 KB of output), state, code },
//                                            then { ev: 'data', id, data } and { ev: 'exit', id, code, signal }
//   detach { id }  write { id, data }  resize { id, cols, rows }  kill { id }
// A connection closing detaches it and nothing else: its terminals keep running.
import { createServer, connect } from 'node:net';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, sep } from 'node:path';
import { testHome } from './endpoint-subscriptions.mjs';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { AGENTS, runningVersion } from './installed.mjs';
import { isDir, loginEnv, tilde } from './logins.mjs';
import { loadAgent, platform, unloadAgent } from './run-by.mjs';
import { npmInstall, readStamp, rebuild, stage, swapIn } from './desk-app.mjs';

export const LABEL = 'com.desk-skills.ptyd';
export const RING = 256 * 1024;
const MAX_LIVE = 8;
const KEEP_EXITED = 16;
const MAX_LINE = 1 << 20;
const MAX_WRITE = 64 * 1024;
const KILL_GRACE_MS = 5000;
const SKILL_PROMPT = /^\/(desk-[a-z][a-z0-9-]{0,40})((?: [A-Za-z0-9][A-Za-z0-9._-]{0,99}){0,4})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TERM_ID = /^[a-f0-9]{16}$/;
const ENV_KEYS = new Set(['CLAUDE_CONFIG_DIR', 'DESK_REPO_DIR', 'DESK_REPO_ROOT']);

const uiDir = () => join(E.HOME, '.desk-autopilot', 'ui');
export const socketDir = () => join(uiDir(), 'ptyd');
// DESK_PTYD_TEST_SOCKET moves the socket, read only under a test HOME (a scratch path can pass the
// 104 bytes a socket path may hold).
export const socketPath = () => (testHome() && process.env.DESK_PTYD_TEST_SOCKET) || join(socketDir(), 'ptyd.sock');
export const ptydDir = () => join(E.deskHome(), 'ptyd');
const sessionsFile = () => join(dirname(socketPath()), 'sessions.json');
const plistFile = () => join(AGENTS, `${LABEL}.plist`);
const logFile = () => join(uiDir(), 'ptyd.log');
export const buildLog = () => join(uiDir(), 'ptyd-build.log');
const version = () => { try { return runningVersion() ?? 'unknown'; } catch { return 'unknown'; } };

// ---- what may run ----------------------------------------------------------------------------

const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// The session ids a resume may name: the terminals this daemon opened and desk-ui's conversations.
export function knownSessions() {
  const ids = new Set();
  for (const f of [sessionsFile(), join(uiDir(), 'sessions.json')]) {
    try {
      const j = JSON.parse(readFileSync(f, 'utf8'));
      for (const e of Array.isArray(j?.items) ? j.items : []) if (typeof e?.sessionId === 'string' && UUID.test(e.sessionId)) ids.add(e.sessionId);
    } catch { /* none yet */ }
  }
  return ids;
}
// The configured repo whose checkout `dir` is, or whose worktrees folder holds it. -> { slug, dir } with
// `dir` resolved, or null.
export function repoOfDir(dir) {
  const r = real(dir);
  if (!r) return null;
  for (const { slug } of E.configuredRepos()) {
    const d = E.repoDirs(slug);
    const root = d.root && real(d.root), trees = d.worktrees && real(d.worktrees);
    if ((root && r === root) || (trees && r.startsWith(`${trees}${sep}`))) return { slug, dir: r };
  }
  return null;
}
// The folders a terminal may run in: each configured repo's checkout, or a folder in its worktrees one.
function allowedCwd(dir) {
  const at = repoOfDir(dir);
  return at && isDir(at.dir) ? at.dir : null;
}
const skillInstalled = (name) => [join(E.HOME, '.claude', 'skills', name, 'SKILL.md'), join(E.HOME, '.agents', 'skills', name, 'SKILL.md')].some((f) => existsSync(f));

// An open request checked: -> { args, sessionId, cwd, env } or { refuse: [code, message] }. args are
// claude's own, all built here; the request's argv only chooses between the two shapes.
export function checkOpen(req, known = knownSessions()) {
  const no = (code, message) => ({ refuse: [code, message] });
  const { argv, cwd, env = {} } = req ?? {};
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === 'string') || argv[0] !== 'claude') return no('argv', 'Only claude runs here.');
  let args, sessionId;
  if (argv.length === 2) {
    const m = SKILL_PROMPT.exec(argv[1]);
    if (!m) return no('argv', 'claude runs here only with a desk skill and its plain arguments, or --resume of a known session.');
    if (!skillInstalled(m[1])) return no('skill', `${m[1]} is not an installed desk skill.`);
    sessionId = randomUUID();
    args = ['--session-id', sessionId, argv[1]];
  } else if (argv.length === 3 && argv[1] === '--resume') {
    if (!UUID.test(argv[2]) || !known.has(argv[2])) return no('session', 'That is not a session desk knows.');
    sessionId = argv[2];
    args = ['--resume', sessionId];
  } else return no('argv', 'claude runs here only with a desk skill and its plain arguments, or --resume of a known session.');
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return no('cwd', 'cwd is an absolute path.');
  const at = allowedCwd(cwd);
  if (!at) return no('cwd', 'cwd is not a configured repo\'s checkout or one of its worktrees.');
  if (!env || typeof env !== 'object' || Array.isArray(env)) return no('env', 'env is an object.');
  const extra = {};
  for (const [k, v] of Object.entries(env)) {
    if (!ENV_KEYS.has(k)) return no('env', `${k} is not set through the daemon.`);
    if (typeof v !== 'string' || !isAbsolute(v) || !isDir(v)) return no('env', `${k} is an existing folder.`);
    extra[k] = v;
  }
  return { args, sessionId, cwd: at, env: extra };
}

// The environment a terminal runs with: the daemon's own, without an API key or another login's
// folder, so it is billed to the login the request names, or the default one.
export function terminalEnv(extra, env = process.env) {
  const rest = loginEnv({ tool: 'claude', configDir: null }, E.otherRepoEnv(env));
  return { ...rest, TERM: 'xterm-256color', COLORTERM: 'truecolor', ...extra };
}
// claude as the daemon's PATH finds it, never a path a request names.
function which(name, path = process.env.PATH ?? '') {
  for (const d of path.split(delimiter).filter(Boolean)) {
    const f = join(d, name);
    try { if (statSync(f).isFile()) return f; } catch { /* not here */ }
  }
  return null;
}
// A terminal's columns and rows, each [fewest, most, default]; desk-ui's /resize refuses a size outside them.
export const SIZE = { cols: [10, 500, 120], rows: [5, 300, 32] };
const size = (n, [lo, hi, d]) => (Number.isInteger(n) && n >= lo && n <= hi ? n : d);

// ---- the daemon ------------------------------------------------------------------------------

// node-pty from ~/.claude/desk/ptyd, or null when install.sh could not install it.
export function loadPty(dir = ptydDir()) {
  try { return createRequire(join(dir, 'package.json'))('node-pty'); } catch { return null; }
}

// `pty` is node-pty (or a stand-in with its spawn); `socket` the path listened on.
export function makeDaemon({ pty, socket = socketPath(), log = (l) => console.error(l), claude = () => which('claude') } = {}) {
  const terms = new Map(); // id -> terminal
  let own = [];
  try { const j = JSON.parse(readFileSync(sessionsFile(), 'utf8')); own = Array.isArray(j?.items) ? j.items.filter((e) => UUID.test(e?.sessionId)) : []; } catch { /* none yet */ }
  function remember(e) {
    own = [...own.filter((x) => x.sessionId !== e.sessionId), { sessionId: e.sessionId, cwd: e.cwd, at: new Date().toISOString() }].slice(-200);
    try {
      const tmp = `${sessionsFile()}.tmp-${process.pid}`;
      writeFileSync(tmp, `${JSON.stringify({ v: 1, items: own })}\n`, { mode: 0o600 });
      renameSync(tmp, sessionsFile());
    } catch (err) { log(`desk-ptyd: sessions: ${err.message}`); }
  }
  const shown = (t) => ({ id: t.id, sessionId: t.sessionId, argv: ['claude', ...t.args], cwd: t.cwd, pid: t.pid, state: t.state,
    code: t.code, startedAt: new Date(t.startedAt).toISOString() });

  function push(t, chunk) {
    const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    t.ring.push(b);
    t.bytes += b.length;
    while (t.bytes > RING) {
      const over = t.bytes - RING;
      if (t.ring[0].length <= over) t.bytes -= t.ring.shift().length;
      else { t.ring[0] = t.ring[0].subarray(over); t.bytes -= over; }
    }
    const ev = { ev: 'data', id: t.id, data: b.toString('base64') };
    for (const c of t.subs) c.say(ev);
  }
  function prune() {
    const ended = [...terms.values()].filter((t) => t.state === 'exited').sort((a, b) => b.startedAt - a.startedAt);
    for (const t of ended.slice(KEEP_EXITED)) terms.delete(t.id);
  }

  function open(req) {
    if ([...terms.values()].filter((t) => t.state === 'running').length >= MAX_LIVE) return { ok: false, error: { code: 'limit', message: `${MAX_LIVE} terminals are running, the most Desk runs at once.` } };
    const c = checkOpen(req);
    if (c.refuse) return { ok: false, error: { code: c.refuse[0], message: c.refuse[1] } };
    const bin = claude();
    if (!bin) return { ok: false, error: { code: 'claude', message: 'claude is not on the daemon\'s PATH.' } };
    let p;
    try {
      p = pty.spawn(bin, c.args, { name: 'xterm-256color', cols: size(req.cols, SIZE.cols), rows: size(req.rows, SIZE.rows), cwd: c.cwd, env: terminalEnv(c.env) });
    } catch (err) { log(`desk-ptyd: spawn: ${err.message}`); return { ok: false, error: { code: 'spawn', message: 'claude did not start; see the daemon log.' } }; }
    const t = { id: randomBytes(8).toString('hex'), sessionId: c.sessionId, args: c.args, cwd: c.cwd, pid: p.pid, p, state: 'running',
      code: null, signal: null, startedAt: Date.now(), ring: [], bytes: 0, subs: new Set() };
    terms.set(t.id, t);
    remember(t);
    p.onData((d) => push(t, d));
    p.onExit(({ exitCode, signal }) => {
      t.state = 'exited'; t.code = exitCode ?? null; t.signal = signal || null;
      for (const s of t.subs) s.say({ ev: 'exit', id: t.id, code: t.code, signal: t.signal });
      prune();
    });
    log(`${new Date().toISOString()} open ${t.id} pid ${t.pid}: claude ${c.args.join(' ')} in ${c.cwd}`);
    return { ok: true, id: t.id, sessionId: t.sessionId, pid: t.pid };
  }

  function answer(conn, m) {
    const t = typeof m.id === 'string' && TERM_ID.test(m.id) ? terms.get(m.id) : undefined;
    const none = { ok: false, error: { code: 'not_found', message: 'No such terminal.' } };
    switch (m.op) {
      case 'ping': return { ok: true, version: version() };
      case 'open': return open(m);
      case 'list': return { ok: true, items: [...terms.values()].map(shown) };
      case 'attach':
        if (!t) return none;
        t.subs.add(conn); conn.terms.add(t);
        return { ok: true, scrollback: Buffer.concat(t.ring).toString('base64'), state: t.state, code: t.code };
      case 'detach':
        if (!t) return none;
        t.subs.delete(conn); conn.terms.delete(t);
        return { ok: true };
      case 'write': {
        if (!t) return none;
        if (t.state !== 'running') return { ok: false, error: { code: 'exited', message: 'That terminal has exited.' } };
        const b = typeof m.data === 'string' ? Buffer.from(m.data, 'base64') : null;
        if (!b || b.length > MAX_WRITE) return { ok: false, error: { code: 'data', message: `data is base64 of at most ${MAX_WRITE} bytes.` } };
        t.p.write(b.toString('utf8'));
        return { ok: true };
      }
      case 'resize':
        if (!t) return none;
        if (t.state === 'running') t.p.resize(size(m.cols, SIZE.cols), size(m.rows, SIZE.rows));
        return { ok: true };
      case 'kill':
        if (!t) return none;
        if (t.state === 'running') {
          try { t.p.kill('SIGHUP'); } catch { /* gone */ }
          setTimeout(() => { if (t.state === 'running') try { t.p.kill('SIGKILL'); } catch { /* gone */ } }, KILL_GRACE_MS).unref();
        } else terms.delete(t.id);
        return { ok: true };
      default: return { ok: false, error: { code: 'op', message: 'No such request.' } };
    }
  }

  const socks = new Set();
  const server = createServer((sock) => {
    socks.add(sock);
    sock.on('close', () => socks.delete(sock));
    const conn = { terms: new Set(), say: (o) => { if (!sock.destroyed) sock.write(`${JSON.stringify(o)}\n`); } };
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (d) => {
      buf += d;
      if (buf.length > MAX_LINE && buf.indexOf('\n') < 0) { sock.destroy(); return; }
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m;
        try { m = JSON.parse(line); } catch { conn.say({ ok: false, error: { code: 'json', message: 'One JSON object a line.' } }); continue; }
        if (!m || typeof m !== 'object') continue;
        let out;
        try { out = answer(conn, m); } catch (err) { log(`desk-ptyd: ${err.message}`); out = { ok: false, error: { code: 'internal', message: 'Something went wrong.' } }; }
        conn.say({ re: m.re ?? null, ...out });
      }
    });
    const gone = () => { for (const t of conn.terms) t.subs.delete(conn); conn.terms.clear(); };
    sock.on('close', gone);
    sock.on('error', gone);
  });

  // Only this user may reach the socket: its folder is 700 and the socket is 600 from its first moment.
  function listen() {
    return new Promise((resolve, reject) => {
      const dir = dirname(socket);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const st = lstatSync(dir);
      if (!st.isDirectory() || st.uid !== process.getuid()) { reject(new Error(`${dir} is not a folder of this user's`)); return; }
      chmodSync(dir, 0o700);
      try { if (lstatSync(socket).isSocket()) unlinkSync(socket); } catch { /* none */ }
      const mask = process.umask(0o177);
      server.once('error', (e) => { process.umask(mask); reject(e); });
      server.listen(socket, () => { process.umask(mask); chmodSync(socket, 0o600); resolve(); });
    });
  }
  function stop() {
    for (const t of terms.values()) if (t.state === 'running') try { t.p.kill('SIGHUP'); } catch { /* gone */ }
    // A connected desk-ui server would hold close() open for ever: its connections end here.
    const closed = new Promise((r) => server.close(() => r()));
    for (const s of socks) s.destroy();
    return closed;
  }
  return { listen, stop, server, terms };
}

// Whether a daemon answers on `socket`.
export const answers = (socket = socketPath()) => new Promise((resolve) => {
  const c = connect(socket);
  const done = (v) => { c.destroy(); resolve(v); };
  c.setTimeout(1000, () => done(false));
  c.once('connect', () => done(true));
  c.once('error', () => done(false));
});

async function serve() {
  const pty = loadPty();
  if (!pty) { console.error(`desk-ptyd: node-pty is not installed in ${tilde(ptydDir())}, so terminals are unavailable: run install.sh again.`); process.exit(4); }
  if (await answers()) { console.error(`desk-ptyd: another daemon answers on ${tilde(socketPath())}; not serving.`); process.exit(3); }
  const d = makeDaemon({ pty, log: (l) => console.log(l) });
  await d.listen();
  console.log(`${new Date().toISOString()} desk-ptyd ${version()} listening on ${tilde(socketPath())}`);
  const stop = () => { d.stop().then(() => process.exit(0)); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

// ---- install ---------------------------------------------------------------------------------

// What a build is made from: the package files, which pin node-pty, and the node it is built for.
export function sourceHash(src) {
  const h = createHash('sha256').update(`${process.version}\0${process.arch}\0`);
  for (const f of ['package.json', 'package-lock.json']) h.update(`${f}\0`).update(readFileSync(join(src, f))).update('\0');
  return h.digest('hex');
}
// node-pty starts every program through its spawn-helper, which its npm package ships without the
// execute bit: its own install script sets that, and npm may skip install scripts.
function allowHelper(dir) {
  for (const d of [['build', 'Release'], ['build', 'Debug'], ['prebuilds', `${process.platform}-${process.arch}`]]) {
    const f = join(dir, 'node_modules', 'node-pty', ...d, 'spawn-helper');
    if (existsSync(f)) chmodSync(f, 0o755);
  }
}
// Starts a real program through the node-pty in `dir`, in a node of its own, and reads its output.
// -> null when that works, else why not
const START_ECHO = `const fail = (why) => { console.error(why); process.exit(1); };
try {
  const p = require(process.argv[1]).spawn('/bin/echo', ['desk-ptyd-ok'], {}); // main-ok: a node -e script's first argument
  let out = '';
  p.onData((d) => { out += d; if (out.includes('desk-ptyd-ok')) process.exit(0); });
  p.onExit(({ exitCode }) => setTimeout(fail, 1000, '/bin/echo gave no output (exit ' + exitCode + ')'));
  setTimeout(fail, 10000, '/bin/echo gave no output in 10 seconds');
} catch (e) { fail(e.message); }`;
function whyNoStart(dir) {
  const r = spawnSync(process.execPath, ['-e', START_ECHO, join(dir, 'node_modules', 'node-pty')], { cwd: dir, encoding: 'utf8', timeout: 20000 });
  return r.status === 0 ? null : r.stderr?.trim() || r.error?.message || `node ended with ${r.signal ?? r.status}`;
}
// node-pty installed into a fresh folder with npm ci, proved by starting a program with it, then
// swapped in: until the swap the previous one stays. A failure says so and names the build log.
// -> whether it built
function build(src, hash, had) {
  const work = `${ptydDir()}.build`;
  return rebuild({ label: 'desk-ptyd', what: 'node-pty', src, log: buildLog(), work, had,
    kept: 'the previous install is still in use', none: 'so Desk\'s terminals are unavailable; the rest of Desk works' }, (log) => {
    stage(src, work);
    npmInstall(log, work);
    allowHelper(work);
    const why = whyNoStart(work);
    if (why) { appendFileSync(log, `\n${why}\n`); throw new Error(`node-pty can't start a program: ${why.split('\n')[0]}`); }
    writeFileSync(join(work, 'source-hash'), `${hash}\n`);
    swapIn(work, ptydDir(), `${ptydDir()}.old`);
  });
}

export function install(src) {
  if (platform() !== 'darwin') { console.log('desk-ptyd: skipped: Desk\'s terminals run under macOS launchd only'); return 0; }
  if (!src || !existsSync(join(src, 'package-lock.json'))) { console.error(`desk-ptyd: no ptyd source at ${src ?? '(none given)'}`); return 2; }
  const hash = sourceHash(src);
  // An installed copy that cannot start a program is repaired where it is; one that still cannot is
  // built again though its source has not changed.
  let had = !!loadPty(), repaired = false;
  if (had && whyNoStart(ptydDir())) {
    allowHelper(ptydDir());
    had = repaired = !whyNoStart(ptydDir());
  }
  const failed = (!had || readStamp(join(ptydDir(), 'source-hash')) !== hash) && !build(src, hash, had);
  if (failed && !had) return 1;
  const r = loadAgent(LABEL, plistFile(), { script: 'desk-ptyd.mjs', log: logFile() });
  if (r.error) { console.error(`desk-ptyd: ${r.error}`); return 1; }
  if (failed) return 1;
  console.log(`desk-ptyd: ${repaired ? 'repaired node-pty, which could not start a program; ' : ''}${r.changed ? `${LABEL} loaded (${tilde(socketPath())})` : `${LABEL} already running; its terminals keep running`}`);
  return 0;
}

export function uninstall() {
  const u = unloadAgent(LABEL, plistFile());
  if (!u.ok) { console.error(`desk-ptyd: ${u.error}`); return 1; }
  rmSync(ptydDir(), { recursive: true, force: true });
  console.log(u.removed ? `desk-ptyd: removed ${LABEL}; Desk's terminals no longer run` : `desk-ptyd: ${LABEL} was not installed`);
  return 0;
}

const usage = () => { console.error('usage: desk-ptyd.mjs serve | install --src <desk/ptyd> | uninstall'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  async serve(flag) { if (flag !== undefined) usage(); await serve(); },
  install(flag, src) { if (flag !== '--src' || !src) usage(); process.exit(install(src)); },
  uninstall(flag) { if (flag !== undefined) usage(); process.exit(uninstall()); },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
