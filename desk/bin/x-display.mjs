// The X display a visible browser window needs, checked before github-signin.mjs opens one.
//   findDisplay({ env, background }) -> { ok: true, display, link } or { ok: false, why, fix }. Changes
//                       nothing. `link` ({ from, to }) is the symlink ensureDisplay would make, `display`
//                       the DISPLAY it would set. `background`: the caller is a pass, whose missing
//                       DISPLAY says nothing about the person's own terminal.
//   ensureDisplay({ env }) -> the same, having made the link and set env.DISPLAY.
//   noDisplay(error)    whether a browser launch failed for want of a display
//   displayLine(d)      one line naming what is missing and its fix
// Under WSL the display is WSLg's X0 socket, which Linux programs look for in /tmp/.X11-unix. WSLg links
// that to its own folder under the automount root, and the link is lost whenever /tmp is remade.
// In tests DESK_X11_DIR stands in for /tmp/.X11-unix and DESK_PROC_MOUNTS for /proc/mounts, beside
// DESK_PLATFORM for the platform, DESK_WSL (1 or 0) for whether this is WSL, and DESK_WSL_CONF.
import { lstatSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync } from 'node:fs';
import { release } from 'node:os';
import { join } from 'node:path';
import { automountRoot } from './wsl-tools.mjs';

// The kernel's answer, not the repo config's: the sign-in runs from any directory.
const isWsl = (env) => (env.DESK_WSL ? env.DESK_WSL === '1' : /microsoft/i.test(release()));
const x11Dir = (env) => env.DESK_X11_DIR || '/tmp/.X11-unix';
const isSocket = (f) => { try { return statSync(f).isSocket(); } catch { return false; } };
const isDir = (f) => { try { return statSync(f).isDirectory(); } catch { return false; } };
const names = (dir) => { try { return readdirSync(dir); } catch { return []; } };

// Where WSLg keeps its sockets: under wsl.conf's automount root, and wherever a wslg is mounted.
function wslgDirs(env) {
  let mounts = '';
  try { mounts = readFileSync(env.DESK_PROC_MOUNTS || '/proc/mounts', 'utf8'); } catch { /* wsl.conf's alone */ }
  const mounted = mounts.split('\n').map((l) => l.split(' ')[1] ?? '').filter((m) => m.endsWith('/wslg'));
  return [...new Set([`${automountRoot(env)}wslg`, ...mounted])].map((d) => join(d, '.X11-unix'));
}

function wslDisplay(env) {
  const dir = x11Dir(env);
  const local = /^(?:unix)?:(\d+)(?:\.\d+)?$/.exec(env.DISPLAY ?? '');
  if (env.DISPLAY && !local) return { ok: true };
  if (local && isSocket(join(dir, `X${local[1]}`))) return { ok: true };
  if (isSocket(join(dir, 'X0'))) return { ok: true, display: ':0' };
  const dirs = wslgDirs(env);
  const wslg = dirs.find((d) => isSocket(join(d, 'X0')));
  if (wslg) return { ok: true, display: ':0', link: isDir(dir) ? { from: join(wslg, 'X0'), to: join(dir, 'X0') } : { from: wslg, to: dir } };
  return { ok: false, why: `WSLg is not running (no X0 socket in ${dirs.join(' or ')})`,
    fix: 'run wsl --shutdown in Windows PowerShell, which stops everything running in WSL, then open WSL again; if WSLg still does not start, remove guiApplications=false from %UserProfile%\\.wslconfig and repeat' };
}

export function findDisplay({ env = process.env, background = false } = {}) {
  if ((env.DESK_PLATFORM || process.platform) !== 'linux') return { ok: true };
  if (isWsl(env)) return wslDisplay(env);
  if (env.DISPLAY || env.WAYLAND_DISPLAY) return { ok: true };
  const dir = x11Dir(env);
  if (background && names(dir).some((n) => /^X\d+$/.test(n) && isSocket(join(dir, n)))) return { ok: true };
  return { ok: false, why: 'DISPLAY is not set', fix: "open a terminal on a computer with a screen (not over SSH) and run the sign-in there" };
}

export function ensureDisplay({ env = process.env } = {}) {
  const d = findDisplay({ env });
  if (!d.ok) return d;
  if (d.link) {
    const { from, to } = d.link;
    try {
      // A link left pointing at a folder that has moved.
      if (lstatSync(to, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(to);
      symlinkSync(from, to);
    } catch (e) {
      if (!isSocket(join(x11Dir(env), 'X0'))) return { ok: false, why: `${to} could not be linked to WSLg's ${from} (${e.message})`, fix: `sudo ln -sfn ${from} ${to}` };
    }
  }
  if (d.display) env.DISPLAY = d.display;
  return d;
}

export const noDisplay = (e) => /XServer|X server|\$DISPLAY/.test(e?.message ?? '');
export const displayLine = (d) => `no X display for the browser window: ${d.why}. Fix: ${d.fix}`;
