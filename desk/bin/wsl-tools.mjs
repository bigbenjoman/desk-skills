// Windows tools desk runs through WSL interop, found where WSL puts them: on PATH, else under
// the drive the automount root mounts C: at, as a process's PATH can still name /mnt/c after
// /etc/wsl.conf's [automount] root has moved. Imports nothing of desk's, so desk-env.mjs can use it.
//   automountRoot(env) -> the root, ending in a slash: [automount] root in wsl.conf, else /mnt/
//   windowsPath(name, { env, has, exists }) -> name where PATH has it, else its file under <root>c/, else null
// DESK_WSL_CONF stands in for /etc/wsl.conf in tests.
// DESK_WINDOWS_GUARD (tests/run.sh sets it for every suite, DS-1497): a file. A tool found under the real
// automount root (DESK_WINDOWS_GUARD_ROOT, else /etc/wsl.conf's) is not returned, so nothing starts it,
// and its path is added to that file, which fails the suite. Both are read from process.env, whatever
// env a caller passes.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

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
