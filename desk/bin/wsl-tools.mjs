// Windows tools desk runs through WSL interop, found where WSL puts them: on PATH, else under
// the drive the automount root mounts C: at, as a process's PATH can still name /mnt/c after
// /etc/wsl.conf's [automount] root has moved. Imports nothing of desk's, so desk-env.mjs can use it.
//   automountRoot(env) -> the root, ending in a slash: [automount] root in wsl.conf, else /mnt/
//   windowsPath(name, { env, has, exists }) -> name where PATH has it, else its file under <root>c/, else null
// DESK_WSL_CONF stands in for /etc/wsl.conf in tests.
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const onPath = (cmd) => (process.env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, cmd)));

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
  'Docker Desktop.exe': 'Program Files/Docker/Docker/Docker Desktop.exe',
};
export function windowsPath(name, { env = process.env, has = onPath, exists = existsSync } = {}) {
  if (has(name)) return name;
  const file = WINDOWS_TOOLS[name] && `${automountRoot(env)}c/${WINDOWS_TOOLS[name]}`;
  return file && exists(file) ? file : null;
}
