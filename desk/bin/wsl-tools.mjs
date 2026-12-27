// Windows tools desk runs through WSL interop, found where WSL puts them: on PATH, else under
// the drive the automount root mounts C: at, as a process's PATH can still name /mnt/c after
// /etc/wsl.conf's [automount] root has moved. Imports nothing of desk's but usage-files.mjs (which
// imports nothing of desk's), so desk-env.mjs can use it.
//   automountRoot(env) -> the root, ending in a slash: [automount] root in wsl.conf, else /mnt/
//   windowsPath(name, { env, has, exists }) -> name where PATH has it, else its file under <root>c/, else null
// DESK_WSL_CONF stands in for /etc/wsl.conf in tests.
// DESK_WINDOWS_GUARD (tests/run.sh sets it for every suite, DS-1497): a file. A tool found under the real
// automount root (DESK_WINDOWS_GUARD_ROOT, else /etc/wsl.conf's) is not returned, so nothing starts it,
// and its path is added to that file, which fails the suite. Both are read from process.env, whatever
// env a caller passes.
//   launchWindowsProgram(file, args, { caller, reason }) -> { started, why }: the one way desk starts a
//                          Windows program (DS-1520). See launchRefusal for who may.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOME, expandHome } from './usage-files.mjs';

const onPathFile = (cmd) => (process.env.PATH ?? '').split(delimiter).map((d) => d && join(d, cmd)).find((f) => f && existsSync(f)) ?? null;
export const onPath = (cmd) => onPathFile(cmd) !== null;

export function automountRoot(env = process.env) {
  let text = '';
  try { text = readFileSync(env.DESK_WSL_CONF || '/etc/wsl.conf', 'utf8'); } catch { /* no wsl.conf: the default */ }
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/[#;].*$/, '').trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head) { section = head[1].trim().toLowerCase(); continue; }
    const kv = /^root\s*=\s*"?([^"]*)"?$/i.exec(line);
    if (section === 'automount' && kv && kv[1].trim()) return kv[1].trim().replace(/\/*$/, '/');
  }
  return '/mnt/';
}
// Where Windows keeps each tool desk runs through interop, under its C: drive.
export const WINDOWS_TOOLS = {
  'clip.exe': 'Windows/System32/clip.exe',
  'cmd.exe': 'Windows/System32/cmd.exe',
  'powershell.exe': 'Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
  'wsl.exe': 'Windows/System32/wsl.exe',
  'tasklist.exe': 'Windows/System32/tasklist.exe',
  'Docker Desktop.exe': 'Program Files/Docker/Docker/Docker Desktop.exe',
};
// Whether the test guard stops `file`: under the real automount root while DESK_WINDOWS_GUARD is set.
function guarded(file) {
  const log = process.env.DESK_WINDOWS_GUARD;
  if (!log || !file) return false;
  if (!file.startsWith(process.env.DESK_WINDOWS_GUARD_ROOT || automountRoot({}))) return false;
  try { appendFileSync(log, `${file}\n`); } catch { /* the guard's file gone: still not started */ }
  return true;
}
export function windowsPath(name, { env = process.env, has = onPath, exists = existsSync } = {}) {
  if (has(name)) return has === onPath && guarded(onPathFile(name)) ? null : name;
  const file = WINDOWS_TOOLS[name] && `${automountRoot(env)}c/${WINDOWS_TOOLS[name]}`;
  return file && exists(file) && !guarded(file) ? file : null;
}

// Starting a Windows program (DS-1520). On WSL a program such as Docker Desktop.exe started while it is
// already running brings its window forward over whatever the person is doing, so only desk's own pass
// or supervisor, run from the installed release, may start one: this module's own file must be in
// <DESK_HOME>/releases/<name>/bin, that release must be the one <DESK_HOME>/current names, and the
// process's script (process.argv[1]) must be pass.mjs or supervisor.mjs beside it. A test, a worker
// session or a worktree's code runs desk from somewhere else, so it is refused whatever its environment;
// a worker session (DESK_AUTOPILOT_WORKER=1, spawn-worker.sh) is refused even running the installed pass.
// Every launch and every refusal is a line in <DESK_HOME>/windows-launches.jsonl (launchLog), naming
// the program, the caller and the reason, so a launch can always be traced to who made it.
const SELF = fileURLToPath(import.meta.url);
export const LAUNCHERS = ['pass.mjs', 'supervisor.mjs'];
// desk's home, <DESK_HOME> (desk-env.mjs re-exports it).
export const deskHome = () => expandHome(process.env.DESK_HOME ?? join(HOME, '.claude', 'desk'));
// The release folder a real bin path belongs to (<DESK_HOME>/releases/<name>/bin), or null outside one
// (desk-env.mjs re-exports it).
export function releaseDirOf(bin, home = deskHome()) {
  let releases;
  try { releases = join(realpathSync(home), 'releases'); } catch { return null; }
  return dirname(dirname(bin)) === releases && basename(bin) === 'bin' ? dirname(bin) : null;
}
const real = (p) => { try { return realpathSync(p); } catch { return null; } };
export const launchLog = (home = deskHome()) => join(home, 'windows-launches.jsonl');
// Why this process may not start a Windows program, or null when it may. `self` (this module's file)
// and `script` stand in for the real ones in tests.
export function launchRefusal({ home = deskHome(), self = SELF, script = process.argv[1], env = process.env } = {}) { // main-ok: which script asks, not whether this one was run
  // spawn-worker.sh marks every worker session: one running the installed pass is still a worker.
  if (env.DESK_AUTOPILOT_WORKER === '1') return 'this process runs in an autopilot worker session (DESK_AUTOPILOT_WORKER=1): only desk\'s own pass or supervisor starts Windows programs';
  const bin = dirname(real(self) ?? self);
  const release = releaseDirOf(bin, home);
  if (!release) {
    return `desk's code here (${bin}) is not an installed release (${join(home, 'releases')}/<name>/bin): only desk's own pass or supervisor, run from the installed release, starts Windows programs`;
  }
  if (real(join(home, 'current')) !== release) {
    return `desk's code here (${bin}) is not the current release (${join(home, 'current')}): only the installed release starts Windows programs`;
  }
  const own = script ? real(script) ?? script : '';
  if (dirname(own) !== bin || !LAUNCHERS.includes(basename(own))) {
    return `this process (${script || 'no script'}) is not desk's pass or supervisor (${LAUNCHERS.join(' or ')} in ${bin}): only they start Windows programs`;
  }
  return null;
}
// Starts `file` with `args`, detached and hidden, where launchRefusal allows it, and records the try.
// `caller` names the desk code asking, `reason` why. -> { started, why }: why is the refusal or the
// spawn's error, null once started.
export function launchWindowsProgram(file, args = [], { caller, reason, home = deskHome(), self = SELF, script = process.argv[1], spawnFn = spawn } = {}) { // main-ok: as launchRefusal
  let why = launchRefusal({ home, self, script });
  let started = false;
  if (!why) {
    try {
      const child = spawnFn(file, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.on?.('error', () => { /* the caller's own checks say it did not come up */ });
      child.unref?.();
      started = true;
    } catch (e) { why = `starting ${file} failed: ${e.message}`; }
  }
  const line = { at: new Date().toISOString(), program: file, args, caller: caller ?? null, script: script ?? null, pid: process.pid, ppid: process.ppid, cwd: process.cwd(), reason: reason ?? null, started, ...(why ? { why } : {}) };
  try {
    mkdirSync(home, { recursive: true });
    appendFileSync(launchLog(home), `${JSON.stringify(line)}\n`);
  } catch { /* the machine log is unwritable: the launch or refusal still stands */ }
  return { started, why };
}
