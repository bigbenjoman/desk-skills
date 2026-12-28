#!/usr/bin/env node
// The throwaway folder a follow step's desk session works in (follow-session.mjs), and the box its
// scripts run in. The session's one Bash rule that runs anything is `node <bin>/follow-scratch.mjs
// <script> [args]`, on a script it wrote in that folder, which runs under macOS's sandbox-exec
// (boxProfile), so the limits hold for every process the script starts:
//
//   - it writes only inside the folder;
//   - it signals only processes the same script started, and never reaches launchd;
//   - it has no network, localhost included, and no socket outside the folder, so no live desk server;
//   - it reads any file but those that hold a sign-in (PRIVATE).
//
// It runs with a bare environment whose HOME, TMPDIR and lock folder are in the folder, so desk's own
// scripts keep their state there. Whatever it leaves running is stopped when it ends. The pass clears the
// folder once the session has ended (clearScratch), and any no ticket's run names (sweepScratch).
//
// There is no box on another platform (boxHere), and no session starts there.
//
//   node follow-scratch.mjs <script> [args]   exit: the script's own, or 2 with `follow-scratch: refused: <why>`
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { sleepSync } from './dir-lock.mjs';
import { isMain } from './is-main.mjs';

// The session's folder, in its environment; and the same in a boxed process's, which marks it as one.
export const SCRATCH_ENV = 'DESK_SCRATCH_ROOT';
const BOX_ENV = 'DESK_SCRATCH_BOX';
export const boxHere = (platform = process.platform) => platform === 'darwin';

const scratchHome = (state) => join(state, 'follow-scratch');
export const scratchDir = (state, id) => join(scratchHome(state), id);

// Files and folders under the home folder that hold a sign-in, which no boxed script may read.
const PRIVATE = ['.config/desk', '.config/gh', '.ssh', '.aws', '.gnupg', '.netrc', '.npmrc', '.docker', '.kube', '.codex', '.claude.json', '.claude/.credentials.json',
  '.claude-logins', '.cache/ms-playwright-mcp', 'Library/Keychains', 'Library/Cookies'];
const real = (p) => { try { return realpathSync(p); } catch { return p; } };
export const privatePaths = (home = homedir()) => PRIVATE.map((p) => real(join(home, p)));

// The sandbox-exec profile for folder `root` (its real path), reading none of `deny`. ps runs outside it:
// it is setuid, which a sandbox refuses, desk's scripts use it to see what runs, and it changes nothing.
export function boxProfile(root, deny = []) {
  const q = JSON.stringify;
  return ['(version 1)', '(deny default)',
    '(allow process-exec* process-fork process-info* sysctl-read file-read* file-ioctl)',
    ...deny.map((d) => `(deny file-read* (subpath ${q(d)}))`),
    '(allow process-exec* (literal "/bin/ps") (with no-sandbox))',
    '(deny process-exec* (literal "/bin/launchctl") (literal "/usr/bin/osascript") (literal "/usr/bin/open"))',
    '(allow signal (target same-sandbox))',
    `(allow file-write* (subpath ${q(root)}) (literal "/dev/null") (literal "/dev/dtracehelper"))`,
    // A terminal the script opened itself, never one of the person's.
    '(allow pseudo-tty)', '(allow file-write* (literal "/dev/ptmx"))',
    '(allow file-write* (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.logger"))',
    '(allow system-socket (socket-domain 1))', `(allow network* (subpath ${q(root)}))`].join('\n');
}
// What a boxed command runs with.
export const boxEnv = (root, path = process.env.PATH) => ({ PATH: path ?? '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8', HOME: join(root, 'home'), TMPDIR: join(root, 'tmp'),
  DESK_LOCK_DIR: join(root, 'tmp'), [BOX_ENV]: root });
const boxArgs = (root, command) => ['-p', boxProfile(root, privatePaths()), ...command];

// Makes run `id`'s folder under `state`, with a home folder and the repo's config file (`config`) copied
// into it, never the credentials beside that. -> its real path
export function makeScratch({ state, id, slug, config = null }) {
  const dir = scratchDir(state, id), repo = join(dir, 'home', '.config', 'desk', 'repos', slug);
  mkdirSync(repo, { recursive: true });
  mkdirSync(join(dir, 'tmp'), { recursive: true });
  if (config && existsSync(config)) copyFileSync(config, join(repo, 'config.md'));
  return realpathSync(dir);
}

// Why the box does not hold here for folder `root`, from a probe run in it, or null: it must let a write in
// the folder through, and refuse one beside it and a signal to this process.
const PROBE = '(: > "$1") 2>/dev/null && echo wrote; (: > "$2") 2>/dev/null && echo escaped; kill -0 "$3" 2>/dev/null && echo signalled; exit 0';
export function boxFault(root, { run = (args) => spawnSync('sandbox-exec', args, { cwd: root, env: boxEnv(root), encoding: 'utf8', timeout: 30_000 }) } = {}) {
  const inside = join(root, 'tmp', 'probe'), beside = `${root}.probe`;
  const r = run(boxArgs(root, ['/bin/sh', '-c', PROBE, 'probe', inside, beside, String(process.pid)]));
  const said = String(r.stdout ?? '').split('\n');
  for (const f of [inside, beside]) rmSync(f, { force: true });
  if (r.error || r.status !== 0) return `sandbox-exec would not run (${r.error?.code ?? (String(r.stderr ?? '').trim().split('\n').pop() || `exit ${r.status}`)})`;
  if (said.includes('escaped')) return 'its sandbox let a write outside the scratch folder through';
  if (said.includes('signalled')) return 'its sandbox let a signal to a process outside it through';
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
  let root, file;
  try { root = realpathSync(process.env[SCRATCH_ENV]); } catch { refuse(`${process.env[SCRATCH_ENV]} is not there`); }
  try { file = realpathSync(script); } catch { refuse(`${script} is not there`); }
  if (!file.startsWith(root + sep)) refuse(`${script} is outside ${root}`);
  const child = spawn('sandbox-exec', boxArgs(root, ['/bin/bash', file, ...args]), { cwd: root, env: boxEnv(root), detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
  const end = (code) => {
    // Its group first: macOS hides the environment of its own programs (a sleep, a bash) from ps.
    signal(-child.pid, 'SIGKILL');
    const { left } = stopScratch(root);
    if (left.length) process.stderr.write(`follow-scratch: still running: ${left.join(', ')}\n`);
    process.exit(code);
  };
  child.on('error', (e) => refuse(`sandbox-exec would not start (${e.message})`));
  child.on('exit', (code, sig) => end(code ?? (sig ? 1 : 0)));
  for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => end(124));
}
