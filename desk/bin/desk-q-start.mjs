// What desk-q keeps between starts so it shows something at once: the last frame each opening view
// drew (for the next start in a terminal of the same size to draw before anything is read), and the
// commands each view's last build asked (for the next build to start them all at once).
// Kept light: desk-q-launch.mjs reads it before desk-q's own modules load.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';

// Entering and leaving desk-q's screen. Mouse reporting in SGR form (1000 + 1006), so a click on the
// breadcrumb, a tab or a row arrives as ESC [ < button ; column ; row M. The terminal's title is pushed
// on entry (22;0t) and popped on leaving (23;0t), so leaving gives back the title it had; a terminal
// without a title stack ignores both, and keeps desk-q's last title.
const ESC = '\x1b[';
export const ENTER_SCREEN = `${ESC}?1049h${ESC}?25l${ESC}?1000h${ESC}?1006h${ESC}22;0t`;
export const LEAVE_SCREEN = `${ESC}23;0t${ESC}?1006l${ESC}?1000l${ESC}?25h${ESC}?1049l`;

// Leaves the screen and gives the terminal back its line editing.
export function leaveScreen(input = process.stdin, output = process.stdout) {
  output.write(LEAVE_SCREEN);
  try { if (input.isTTY) input.setRawMode(false); } catch { /* a terminal already gone */ }
}

// Enters the screen and draws `text` before desk-q's own modules load. Until handed over, Ctrl-C, a
// closed terminal or a kill leaves the screen and exits, and keys typed meanwhile are kept for the
// screen to read. Returns the hand-over, after which the screen's own keys and signals are in charge.
export function enterEarly(text, input = process.stdin, output = process.stdout) {
  const typed = [];
  const quit = (code) => { leaveScreen(input, output); process.exit(code); };
  const onData = (b) => { if (b.includes(3)) quit(130); else typed.push(b); };
  const signals = [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]].map(([s, code]) => [s, () => quit(code)]);
  output.write(ENTER_SCREEN + text);
  try { input.setRawMode(true); } catch { /* Ctrl-C then arrives as SIGINT, handled below */ }
  input.on('data', onData);
  for (const [s, f] of signals) process.on(s, f);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    input.removeListener('data', onData);
    input.pause();
    for (const [s, f] of signals) process.removeListener(s, f);
    for (const b of typed.reverse()) input.unshift(b);
  };
}

export const startFile = () => join(process.env.HOME || homedir(), '.desk-autopilot', 'machine', 'desk-q-start.json');
// The most views each list keeps, and the most commands kept for one view.
const VIEWS_KEPT = 12, READS_KEPT = 400;

const readStart = (file = startFile()) => {
  try { const s = JSON.parse(readFileSync(file, 'utf8')); return s && typeof s === 'object' ? s : {}; } catch { return {}; }
};
// `list` of the start file with `entry` set under `key`, the most recently set first, VIEWS_KEPT at most.
function keep(list, key, entry, file) {
  const s = readStart(file);
  const was = s[list] && typeof s[list] === 'object' ? s[list] : {};
  const next = Object.fromEntries([[key, entry], ...Object.entries(was).filter(([k]) => k !== key)].slice(0, VIEWS_KEPT)); // cut-ok: a list
  try { writeJsonAtomic(file, { ...s, [list]: next }); } catch { /* the next start reads afresh */ }
}

// The view the words open, as a key: the words without flags but --all, `home` with none.
export const viewKey = (argv) => argv.filter((a) => !a.startsWith('--') || a === '--all').join(' ') || 'home';

// The frame view `key` last drew, fitted to a terminal `cols` wide and `rows` tall (fitFrame) where it
// was drawn in another size, or null where it has drawn none.
export function savedFrame(key, cols, rows, file = startFile()) {
  const f = readStart(file).frames?.[key];
  if (!f || typeof f.text !== 'string') return null;
  return f.cols === cols && f.rows === rows ? f.text : fitFrame(f.text, cols, rows);
}

// A frame drawn in another size, its first `rows` lines each cut to `cols` characters, escape codes
// kept whole, every line cleared to its end.
const ESCAPE = /\x1b(?:\[[0-9;?]*[A-Za-z]|\]8;;[^\x07]*\x07)/y;
export function fitFrame(text, cols, rows) {
  const cutLine = (l) => {
    let out = '', n = 0;
    for (let i = 0; i < l.length;) {
      ESCAPE.lastIndex = i;
      const m = ESCAPE.exec(l);
      if (m) { if (m[0] !== '\x1b[K') out += m[0]; i += m[0].length; continue; }
      const ch = String.fromCodePoint(l.codePointAt(i));
      if (n < cols) { out += ch; n += 1; }
      i += ch.length;
    }
    return `${out}\x1b[K`;
  };
  const body = text.replace(/^\x1b\[H/, '').replace(/\x1b\[J$/, '');
  return `\x1b[H${body.split('\r\n').slice(0, Math.max(1, rows)).map(cutLine).join('\r\n')}\x1b[J`;
}

// What a start with no saved frame draws at once: the view's breadcrumb and that it is reading.
// READING is also what an open screen started on one repo draws of a place outside it, until it has
// read every repo (desk-q.mjs readingScreen).
export const READING = 'Reading the queues…';
export const readingFrame = (key) => `\x1b[H\x1b[1m${['desk-q', ...(key === 'home' ? [] : [key])].join(' › ').replace(/[^\x20-\x7e›]/g, '')}\x1b[22m\x1b[K\r\n\x1b[K\r\n${READING}\x1b[K\x1b[J`;
export const saveFrame = (key, cols, rows, text, file = startFile()) => keep('frames', key, { cols, rows, text, at: new Date().toISOString() }, file);

// The key view `key`'s commands are kept under. Built from desk-ui's listing (`served`) a view asks far
// fewer than built from the files, so each source keeps its own and neither starts the other's.
export const readsKey = (key, served) => (served ? `${key} from desk-ui` : key);
// The commands view `key`'s last build asked, as build-memo.mjs's runOnce keys.
export const savedReads = (key, file = startFile()) => ((r) => (Array.isArray(r) ? r : []))(readStart(file).reads?.[key]);
export function saveReads(key, keys, file = startFile()) {
  const list = keys.slice(0, READS_KEPT); // cut-ok: a list
  if (JSON.stringify(list) !== JSON.stringify(savedReads(key, file))) keep('reads', key, list, file);
}
