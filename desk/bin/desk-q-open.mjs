// @ts-check
// Opening a page or file and copying text from desk-q: the commands each platform has for it, and
// what cannot run here. desk-q-model.mjs re-exports all of it.
import {
  Refusal,
  describeCrash,
} from './batch-state.mjs';
import {
  run,
  target,
  why,
} from './desk-q-model.mjs';
import { isWsl } from './notify.mjs';
import {
  automountRoot,
  onPath,
  windowsPath,
} from './wsl-tools.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';

// A page that did not open: `shown` is the path or URL to give the person, a Windows path under WSL.
export class OpenFailed extends Refusal {
  constructor(why, shown) { super(why); this.shown = shown; }
}
export const couldNotOpen = (target, e) => `Could not open ${e?.shown ?? target}: ${describeCrash(e)}`;
const isUrl = (s) => /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
// cmd.exe reads & | < > ^ ( ) in an argument interop passes unquoted, as it does one with no space in it.
const cmdArg = (s) => (/\s/.test(s) ? s : s.replace(/[&|<>^()]/g, '^$&'));

// How to open `target` (a URL or a local file) here: { tries: [[cmd, args, cwd]], shown, none }, each
// try run in turn until one exits 0; `none` says why there is nothing to try. Under WSL it opens in the
// Windows default browser: wslview where installed, else cmd.exe's start, found under the automount
// root when PATH lacks it, given the file's Windows path.
/** @param {string} target @param {any} [deps] @returns {{ tries: [cmd: string, args: string[], cwd?: string][], shown: string, none?: string | null }} */
export function openPlan(target, { env = process.env, plat = env.DESK_PLATFORM || process.platform, wsl = plat === 'linux' && isWsl(env), has = onPath,
  winTool = (name) => windowsPath(name, { env, has }), winPathOf = (f) => String(spawnSync('wslpath', ['-w', f], { encoding: 'utf8', timeout: 10_000 }).stdout ?? '').trim() || null } = {}) {
  if (plat === 'darwin') return { tries: [['open', [target]]], shown: target };
  if (plat === 'win32') return { tries: [['cmd.exe', ['/c', 'start', '', target]]], shown: target };
  if (!wsl) return has('xdg-open') ? { tries: [['xdg-open', [target]]], shown: target } : { tries: [], shown: target, none: 'xdg-open is not on PATH, and nothing else here opens it' };
  const shown = isUrl(target) ? target : winPathOf(target) ?? target;
  const cmd = winTool('cmd.exe'), root = `${automountRoot(env)}c/`;
  /** @type {any[]} */
  const tries = [...(has('wslview') ? [['wslview', [target]]] : []), ...(cmd ? [[cmd, ['/c', 'start', '', cmdArg(shown)], existsSync(root) ? root : undefined]] : [])];
  return { tries, shown, none: tries.length ? null : `neither wslview nor cmd.exe is on PATH or under ${root}` };
}

// Opens a URL or file in the system's browser or file viewer. Throws OpenFailed when nothing could start
// it or what did exited non-zero. One still running after OPEN_WAIT_MS has opened it: xdg-open with no
// desktop to hand it to runs the browser itself and waits for it to close.
const OPEN_WAIT_MS = 5_000;
/** @param {string} target @param {any} [deps] */
export function systemOpener(target, { run = spawnSync, ...deps } = {}) {
  const { tries, shown, none } = openPlan(target, deps);
  if (!tries.length) throw new OpenFailed(none, shown);
  const failed = [];
  for (const [cmd, args, cwd] of tries) {
    const r = run(cmd, args, { stdio: 'ignore', timeout: OPEN_WAIT_MS, ...(cwd ? { cwd } : {}) });
    if (r.error?.code === 'ETIMEDOUT' || (!r.error && r.status === 0)) return;
    failed.push(`${basename(cmd)} ${r.error ? r.error.code ?? r.error.message : r.status == null ? `stopped by ${r.signal}` : `exited ${r.status}`}`);
  }
  throw new OpenFailed(failed.join('; '), shown);
}

// The clipboard commands to try here, in turn: pbcopy on macOS; else clip.exe under WSL (on PATH or
// under the automount root), then wl-copy and xclip. `none` says why none of them is here to run.
/** @param {any} [deps] @returns {{ tries: [cmd: string, args: string[]][], none: string | null }} */
export function copyPlan({ env = process.env, plat = env.DESK_PLATFORM || process.platform, wsl = plat === 'linux' && isWsl(env), has = onPath,
  winTool = (name) => windowsPath(name, { env, has }) } = {}) {
  if (plat === 'darwin') return { tries: [['pbcopy', []]], none: null };
  const clip = wsl ? winTool('clip.exe') : null;
  /** @type {any[]} */
  const tries = [...(clip ? [[clip, []]] : []), ['wl-copy', []], ['xclip', ['-selection', 'clipboard']]];
  const none = clip || has('wl-copy') || has('xclip') ? null
    : `neither wl-copy nor xclip is on PATH${wsl ? `, nor clip.exe on PATH or under ${automountRoot(env)}c/` : ''}`;
  return { tries, none };
}

// Text onto the clipboard by copyPlan's commands, else the terminal's own clipboard through an OSC 52
// sequence written to `out` when it is a terminal. Throws a Refusal when none can.
/** @param {string} text @param {any} [out] @param {any} [deps] */
export function systemCopier(text, out = null, { run = execFileSync, ...deps } = {}) {
  const { tries } = copyPlan(deps);
  for (const [bin, args] of tries) { try { run(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'] }); return; } catch { /* the next */ } }
  if (out?.isTTY) { out.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`); return; }
  throw new Refusal(`no clipboard command (${tries.map(([b]) => basename(b)).join(', ')}) worked`);
}

// Why the page opener v, o and g run cannot run here, or null when it can.
export const openerBroken = (deps = {}) => openPlan('https://example.invalid/', deps).none ?? null;
// Why no clipboard command y runs can run here, or null when one can: y then copies only through the
// terminal (OSC 52), which may not pass it on.
export const copierBroken = (deps = {}) => copyPlan(deps).none;
// What each outside program desk-q's keys run cannot do here, a line per program that cannot run, for
// Home's red lines and the audit. The terminal title is an escape sequence, not a program.
export function keysBroken(deps = {}) {
  const opener = openerBroken(deps), copier = copierBroken(deps);
  return [...(opener ? [`v, o and g open nothing here: the page opener cannot run (${opener}).`] : []),
    ...(copier ? [`y may copy nothing here: no clipboard command can run (${copier}), so it relies on the terminal taking OSC 52.`] : [])];
}
