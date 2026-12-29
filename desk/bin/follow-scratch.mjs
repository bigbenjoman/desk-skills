#!/usr/bin/env node
// The throwaway folder a follow step's desk session works in (follow-session.mjs), and the box its
// scripts run in. The session's one Bash rule that runs anything is `node <bin>/follow-scratch.mjs
// <script> [args]`, on a script it wrote in that folder, which runs under macOS's sandbox-exec
// (boxProfile) or, on Linux, bubblewrap (bwrapArgs), so the limits hold for every process the script starts:
//
//   - it writes only inside the folder;
//   - it signals only processes the same script started, and never reaches launchd;
//   - it has no network, localhost included, and no socket outside the folder, so no live desk server;
//   - of the home folder it reads only what boxReads lists, and nowhere an env file or a sign-in desk knows of;
//   - it sees no other process's environment: on macOS its `ps` is answered from outside the box, which gives
//     the PS_COLUMNS and nothing else (answerPs), and on Linux it sees its own processes alone.
//
// It runs with a bare environment whose HOME, TMPDIR and lock folder are in the folder, so desk's own
// scripts keep their state there. Whatever it leaves running is stopped when it ends. The pass clears the
// folder once the session has ended (clearScratch), and any no ticket's run names (sweepScratch).
//
// Where there is no box (boxHere: another platform, or a Linux with no bwrap), no session starts.
//
//   node follow-scratch.mjs <script> [args]   exit: the script's own, or 2 with `follow-scratch: refused: <why>`
import { execFile, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleepSync } from './dir-lock.mjs';
import { ROOTS_ENV, readRoots } from './follow-read.mjs';
import { isMain } from './is-main.mjs';
import { onPath } from './wsl-tools.mjs';

// The session's folder, in its environment; and the same in a boxed process's, which marks it as one.
export const SCRATCH_ENV = 'DESK_SCRATCH_ROOT';
const BOX_ENV = 'DESK_SCRATCH_BOX';
const MAC = process.platform === 'darwin';
export const boxHere = (platform = process.platform, has = onPath) => platform === 'darwin' || (platform === 'linux' && has('bwrap'));

const scratchHome = (state) => join(state, 'follow-scratch');
export const scratchDir = (state, id) => join(scratchHome(state), id);

const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const under = (p, dir) => p === dir || p.startsWith(dir + sep);
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// What a boxed script may read of the home folder, and what it may read nowhere: { home, reads, hide }, real
// paths. `reads` is the folders the session may read (`roots`), desk's own scripts, node and the folders on
// PATH, never the home folder or one above it. `hide` is `secrets`, the sign-ins desk knows of.
export function boxReads({ roots, secrets = [] }, { home = homedir(), path = process.env.PATH } = {}) {
  const top = real(home);
  const own = [dirname(dirname(fileURLToPath(import.meta.url))), dirname(dirname(real(process.execPath))), ...String(path ?? '').split(delimiter)];
  const reads = [...new Set([...roots, ...own].filter((d) => d.startsWith(sep) && isDir(d)).map(real))].filter((d) => d !== sep && !under(top, d));
  return { home: top, reads, hide: [...new Set(secrets.map(real))] };
}

// The sandbox-exec profile for folder `root` (its real path). Of two rules on one operation the later holds;
// one on a narrower operation (file-read-data) holds over any on the wider (file-read*), wherever it is.
export function boxProfile(root, { home, reads, hide }) {
  const all = (dirs) => dirs.map((d) => ` (subpath ${JSON.stringify(d)})`).join('');
  return ['(version 1)', '(deny default)',
    '(allow process-exec* process-fork file-read* file-ioctl)',
    // Another process's environment is read by these, whether ps asks or anything else does.
    '(allow process-info* (target same-sandbox))', '(allow sysctl-read)', '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
    // A path is walked by its folders' names and dates, which stay readable.
    `(deny file-read*${all([home])})`, '(allow file-read-metadata)', `(allow file-read*${all(reads)})`,
    `(deny file-read* (regex #"/\\.env[^/]*$")${all(hide)})`, `(allow file-read*${all([root])})`,
    '(deny process-exec* (literal "/bin/launchctl") (literal "/usr/bin/osascript") (literal "/usr/bin/open"))',
    '(allow signal (target same-sandbox))',
    `(allow file-write*${all([root])} (literal "/dev/null") (literal "/dev/dtracehelper"))`,
    // A terminal the script opened itself, never one of the person's.
    '(allow pseudo-tty)', '(allow file-write* (literal "/dev/ptmx"))',
    '(deny file-read* (regex #"^/dev/ttys[0-9]+$"))',
    '(allow file-read* file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))',
    '(allow system-socket (socket-domain 1))', `(allow network*${all([root])})`].join('\n');
}

// The env files in a checkout, which bwrap covers one by one.
function envFilesIn(dir) {
  let found = [];
  try { found = readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  return found.flatMap((e) => (e.name.startsWith('.env') && !e.isDirectory() ? [join(dir, e.name)]
    : e.isDirectory() && e.name !== '.git' && e.name !== 'node_modules' ? envFilesIn(join(dir, e.name)) : []));
}
// bwrap's arguments for folder `root`: the disk read-only, with an empty folder over the home folder and over
// each that holds other programs' sockets, temporary files or (WSL) the Windows disks, then what is readable put back.
export function bwrapArgs(root, { home, reads, hide }) {
  const blank = [...['/run', '/tmp', '/var/tmp', '/mnt'].filter(isDir).map(real), home];
  const seen = (p) => existsSync(p) && (reads.some((d) => under(p, d)) || !blank.some((d) => under(p, d)));
  const covered = [...hide, ...reads.filter((d) => existsSync(join(d, '.git'))).flatMap(envFilesIn)].filter(seen);
  return ['--die-with-parent', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    ...blank.flatMap((d) => ['--tmpfs', d]), ...reads.flatMap((d) => ['--ro-bind', d, d]),
    ...covered.flatMap((p) => (isDir(p) ? ['--tmpfs', p] : ['--ro-bind', '/dev/null', p])),
    '--bind', root, root, '--chdir', root];
}
// The program and arguments that run `command` boxed in `root`, reading what `reads` (boxReads) gives.
const boxed = (root, reads, command) => (MAC ? ['sandbox-exec', ['-p', boxProfile(root, reads), ...command]] : ['bwrap', [...bwrapArgs(root, reads), ...command]]);
// What a boxed command runs with.
const boxEnv = (root, more = {}) => ({ PATH: [join(root, 'bin'), dirname(process.execPath), process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin'].join(delimiter),
  LANG: 'en_US.UTF-8', HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'), DESK_LOCK_DIR: join(root, 'tmp'), [BOX_ENV]: root, ...more });

// ---- ps, on macOS -----------------------------------------------------------------------------------
// The real one is setuid, which a sandbox refuses to run, and could print environments. The box's `ps` (PS_SHIM)
// asks this script, outside it, over a socket in the folder, which PS_ENV names.
const PS_ENV = 'DESK_SCRATCH_PS';
const PS_COLUMNS = new Set(['pid', 'ppid', 'pgid', 'uid', 'user', 'rss', 'vsz', '%cpu', '%mem', 'pcpu', 'pmem', 'stat', 'state', 'tty', 'time', 'etime', 'lstart', 'comm', 'args', 'command']);
// A socket's whole path must be short, so both ends use one relative to the folder.
const PS_SHIM = `#!/usr/bin/env node
process.chdir(process.env.${BOX_ENV});
let said = '';
const s = require('node:net').connect(process.env.${PS_ENV});
s.on('error', (e) => { console.error('ps: ' + e.message); process.exitCode = 1; });
s.on('data', (d) => { said += d; });
s.on('end', () => { const r = JSON.parse(said); process.stdout.write(r.out); process.stderr.write(r.err); process.exitCode = r.code; });
s.end(JSON.stringify({ args: process.argv.slice(2), TZ: process.env.TZ, LC_ALL: process.env.LC_ALL }));
`;
// Whether the box's ps answers `args`: process selection, -p and -o with PS_COLUMNS, each flag with its dash.
export function psAllowed(args) {
  for (let i = 0; i < args.length; i++) {
    const flag = /^-(?=.)[axAew]*([op]?)$/.exec(args[i]);
    if (!flag) return false;
    if (flag[1] === 'p' && !/^\d+(,\d+)*$/.test(args[++i] ?? '')) return false;
    if (flag[1] === 'o' && !(args[++i] ?? '').split(',').every((c) => PS_COLUMNS.has(c.replace(/=$/, '')))) return false;
  }
  return true;
}
function answerPs(ask, reply) {
  let q;
  try { q = JSON.parse(ask); } catch { q = null; }
  if (!Array.isArray(q?.args) || !q.args.every((a) => typeof a === 'string') || !psAllowed(q.args)) {
    reply({ code: 1, out: '', err: `ps: here it takes -a -x -A -e -w, -p <pids> and -o with ${[...PS_COLUMNS].join(', ')}\n` });
    return;
  }
  const plain = (v, or) => (/^[\w/+.-]+$/.test(v ?? '') ? v : or);
  execFile('/bin/ps', q.args, { env: { LC_ALL: plain(q.LC_ALL, 'en_US.UTF-8'), ...(q.TZ ? { TZ: plain(q.TZ, 'UTC0') } : {}) }, maxBuffer: 256 * 1024 * 1024 },
    (e, out, err) => reply({ code: e ? (Number.isInteger(e.code) ? e.code : 1) : 0, out, err }));
}
// Answers the box's ps on `sock`, a path relative to this process's folder, and says `ready` once it does.
function servePs(sock, ready) {
  createServer({ allowHalfOpen: true }, (c) => {
    let ask = '';
    c.on('error', () => {});
    c.on('data', (d) => { ask += d; if (ask.length > 65536) c.destroy(); });
    c.on('end', () => answerPs(ask, (r) => c.end(JSON.stringify(r))));
  }).on('error', (e) => refuse(`its ps could not be served (${e.message})`)).listen(sock, ready);
}

// Makes run `id`'s folder under `state`, with a home folder and the repo's config file (`config`) copied
// into it, never the credentials beside that. -> its real path
export function makeScratch({ state, id, slug, config = null }) {
  const dir = scratchDir(state, id), repo = join(dir, 'home', '.config', 'desk', 'repos', slug);
  mkdirSync(repo, { recursive: true });
  for (const d of ['tmp', 'bin']) mkdirSync(join(dir, d), { recursive: true });
  if (MAC) writeFileSync(join(dir, 'bin', 'ps'), PS_SHIM, { mode: 0o755 });
  if (config && existsSync(config)) copyFileSync(config, join(repo, 'config.md'));
  return realpathSync(dir);
}

// Why the box does not hold here for folder `root`, from a probe run in it, or null: it must let a write in
// the folder through, and refuse a signal to this process and a read of a sign-in there is, and a write beside
// the folder must not reach the disk (bwrap may take it into an empty folder of its own). On macOS it must also
// refuse the call that reads this process's arguments and environment (PROCARGS: sysctl's KERN_PROCARGS2).
export const PROCARGS = 'my $m = pack("i3", 1, 49, $ARGV[0]); my $b = "\\0" x 1048576; my $l = pack("Q", 1048576); print "environment\\n" if syscall(202, $m, 3, $b, $l, 0, 0) == 0;';
const PROBE = '[ -n "$5" ] && /usr/bin/perl -e "$5" "$3" 2>/dev/null;(: > "$1") 2>/dev/null && echo wrote; (: > "$2") 2>/dev/null; kill -0 "$3" 2>/dev/null && echo signalled; [ -n "$4" ] && cat "$4" >/dev/null 2>&1 && echo read; exit 0';
export function boxFault(root, reads, { run = (file, args) => spawnSync(file, args, { cwd: root, env: boxEnv(root), encoding: 'utf8', timeout: 30_000 }) } = {}) {
  const inside = join(root, 'tmp', 'probe'), beside = `${root}.probe`;
  const secret = reads.hide.find((p) => existsSync(p) && !isDir(p)) ?? '';
  const [file, args] = boxed(root, reads, ['/bin/sh', '-c', PROBE, 'probe', inside, beside, String(process.pid), secret, MAC ? PROCARGS : '']);
  const r = run(file, args);
  const said = String(r.stdout ?? '').split('\n'), escaped = existsSync(beside);
  for (const f of [inside, beside]) rmSync(f, { force: true });
  if (r.error || r.status !== 0) return `${file} would not run (${r.error?.code ?? (String(r.stderr ?? '').trim().split('\n').pop() || `exit ${r.status}`)})`;
  if (escaped) return 'its sandbox let a write outside the scratch folder through';
  if (said.includes('signalled')) return 'its sandbox let a signal to a process outside it through';
  if (said.includes('read')) return 'its sandbox let a sign-in be read';
  if (said.includes('environment')) return "its sandbox let a process's environment be read";
  return said.includes('wrote') ? null : 'its sandbox refused a write in the scratch folder';
}

// ps's text for every process, or for `pid`, each with its environment after its command line.
const psText = (pid) => spawnSync('ps', pid ? ['eww', '-o', 'command=', '-p', String(pid)] : ['axeww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout ?? '';
// The processes of folder `root`: those boxed in it, and with `whole` the session's own too, by the folder
// in their environment (or, for a bash, whose environment macOS hides, by the script it runs). Never one
// that only mentions the folder. A command line can run over several lines, so each is read again alone.
function pidsOf(root, whole) {
  const marks = [`${BOX_ENV}=${root}`, ...(whole ? [`${SCRATCH_ENV}=${root}`, `/bin/bash ${root}${sep}`] : [])];
  const ours = (text) => marks.some((m) => text.includes(m));
  const found = new Set();
  let pid = null;
  for (const l of psText().split('\n')) {
    const m = /^\s*(\d+)\s/.exec(l);
    if (m) pid = Number(m[1]);
    if (pid > 1 && pid !== process.pid && ours(l)) found.add(pid);
  }
  return [...found].filter((p) => ours(psText(p)));
}
const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* it ended meanwhile */ } };
// Stops folder `root`'s processes (pidsOf), asking once and then killing, as one stopped may be started
// again by another. -> { stopped, left }: how many it stopped, and the pids still there
function stopScratch(root, { whole = false, tries = 5, waitMs = 400 } = {}) {
  const seen = new Set();
  let pids = pidsOf(root, whole);
  for (let i = 0; pids.length && i < tries; i++) {
    for (const p of pids) { seen.add(p); signal(p, i ? 'SIGKILL' : 'SIGTERM'); }
    sleepSync(waitMs);
    pids = pidsOf(root, whole);
  }
  return { stopped: seen.size - pids.length, left: pids };
}

// Clears run `id`'s folder once its session has ended: its processes stopped, then every file of it gone.
// -> { stopped, left } as stopScratch, with `kept` why the folder could not be removed, or null
export function clearScratch(state, id) {
  const dir = scratchDir(state, id);
  if (!/^[\w.-]*\w$/.test(id) || !existsSync(dir)) return { stopped: 0, left: [], kept: null };
  const r = stopScratch(real(dir), { whole: true });
  let kept = null;
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (e) { kept = String(e.message).split('\n')[0]; }
  return { ...r, kept };
}
// Clears every run's folder under `state` but those in `keep` (ids): a run whose ticket went, or that a pass
// started and could not record. -> the ids cleared
export function sweepScratch(state, keep) {
  let ids = [];
  try { ids = readdirSync(scratchHome(state)).filter((id) => !keep.includes(id)); } catch { return []; }
  for (const id of ids) clearScratch(state, id);
  return ids;
}

const refuse = (why) => { process.stderr.write(`follow-scratch: refused: ${why}\n`); process.exit(2); };
if (isMain(import.meta.url, process.argv[1])) {
  const [script, ...args] = process.argv.slice(2);
  if (!process.env[SCRATCH_ENV]) refuse(`${SCRATCH_ENV} names no scratch folder`);
  if (!script) refuse('usage: follow-scratch.mjs <script> [args]');
  if (!boxHere()) refuse(`there is no sandbox for it on ${process.platform}`);
  const readable = readRoots(process.env[ROOTS_ENV]);
  if (readable.why) refuse(readable.why);
  let root, file;
  try { root = realpathSync(process.env[SCRATCH_ENV]); } catch { refuse(`${process.env[SCRATCH_ENV]} is not there`); }
  try { file = realpathSync(script); } catch { refuse(`${script} is not there`); }
  if (!file.startsWith(root + sep)) refuse(`${script} is outside ${root}`);
  const reads = boxReads({ roots: readable.roots, secrets: JSON.parse(process.env[ROOTS_ENV]).secrets });
  const sock = join('tmp', `ps-${process.pid}`);
  const go = () => {
    const [program, programArgs] = boxed(root, reads, ['/bin/bash', file, ...args]);
    const child = spawn(program, programArgs, { cwd: root, env: boxEnv(root, MAC ? { [PS_ENV]: sock } : {}), detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
    const end = (code) => {
      // Its group first: macOS hides the environment of its own programs (a sleep, a bash) from ps.
      signal(-child.pid, 'SIGKILL');
      const { left } = stopScratch(root);
      if (left.length) process.stderr.write(`follow-scratch: still running: ${left.join(', ')}\n`);
      process.exit(code);
    };
    child.on('error', (e) => refuse(`${program} would not start (${e.message})`));
    child.on('exit', (code, sig) => end(code ?? (sig ? 1 : 0)));
    for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => end(124));
  };
  process.chdir(root);
  if (MAC) servePs(sock, go); else go();
}
