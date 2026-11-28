// Who shows the supervisor's notifications, and which ones show at all (screen-spec §9.2; desktop
// architecture §8). One sender at a time: while Desk.app runs it writes a heartbeat to
// ~/.desk-autopilot/ui/notifier.json, and a notification goes to ui/notify-outbox.jsonl for it to show
// natively; with no fresh heartbeat (Desk quit or crashed), or Settings · Notifications set to "Always
// the supervisor", the supervisor shows it itself (notify.mjs). Either way the caller records the key in
// its notified register, so nothing is sent twice.
// Settings · Notifications lives in Desk's own preferences file (Electron's userData folder), which this
// only reads: a missing or unreadable file, or a value it does not know, reads as the default.
//   held(prefs, { kind, slug }, now) -> why it is not shown ('turned off', 'quiet hours', 'muted'), or null
//   send({ title, body, key, route }, { show, ... }) -> { via: 'desk' | notify.mjs's via, error }
// DESK_APP_PREFS and DESK_NOTIFIER_DIR stand in for the two locations in tests.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { platform } from './run-by.mjs';

// The Tell me when list: production is always on; the rest can be turned off.
export const KINDS = ['production', 'digest', 'health', 'refused', 'driver', 'needs'];
export const DEFAULT_NOTIFY = { off: ['needs'], quiet: null, muted: [], sender: 'desk' };
// A heartbeat older than this is Desk gone: it writes one every 30 s.
export const NOTIFIER_STALE_MS = 60 * 1000;

const home = () => process.env.HOME || homedir();
export const notifierDir = () => process.env.DESK_NOTIFIER_DIR || join(home(), '.desk-autopilot', 'ui');
// Electron's userData folder for an app named Desk.
export function appPrefsFile(plat = platform()) {
  if (process.env.DESK_APP_PREFS) return process.env.DESK_APP_PREFS;
  return plat === 'darwin' ? join(home(), 'Library', 'Application Support', 'Desk', 'preferences.json')
    : join(process.env.XDG_CONFIG_HOME || join(home(), '.config'), 'Desk', 'preferences.json');
}

// The kind a push key is, for the Tell me when list; null for one the list does not name (a refused
// config row, main's failed release, an ask the question-handling lever pushes), which only quiet hours
// and a mute hold back.
export function kindOf(key) {
  const k = String(key ?? '');
  if (k.startsWith('urgent:')) return 'production';
  if (k.startsWith('digest:')) return 'digest';
  if (k.startsWith('health:')) return 'health';
  if (k.startsWith('the pass refused or failed')) return 'refused';
  if (k === 'merge-driver') return 'driver';
  return null;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLUG = /^[A-Za-z0-9._-]+__[A-Za-z0-9._-]+$/;
// Settings · Notifications as saved -> the same with only what is known kept, defaults for the rest.
export function normalizeNotify(raw) {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const off = Array.isArray(r.off) ? [...new Set(r.off.filter((k) => KINDS.includes(k) && k !== 'production'))] : DEFAULT_NOTIFY.off;
  const q = r.quiet;
  const quiet = q && HHMM.test(q.from) && HHMM.test(q.to) && q.from !== q.to ? { from: q.from, to: q.to } : null;
  const muted = Array.isArray(r.muted) ? [...new Set(r.muted.filter((s) => typeof s === 'string' && SLUG.test(s)))].slice(0, 200) : [];
  const sender = r.sender === 'supervisor' ? 'supervisor' : 'desk';
  return { off, quiet, muted, sender };
}
export function readNotifyPrefs(file = appPrefsFile()) {
  try { return normalizeNotify(JSON.parse(readFileSync(file, 'utf8'))?.notifications); } catch { return normalizeNotify(null); }
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3));
// Whether local time `now` is inside quiet hours (from inclusive, to exclusive; across midnight when from > to).
export function inQuiet(quiet, now = new Date()) {
  if (!quiet) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const from = minutes(quiet.from), to = minutes(quiet.to);
  return from < to ? m >= from && m < to : m >= from || m < to;
}

// Why a notification of `kind` from repo `slug` is not shown now, or null when it is. Production breaks
// always show.
export function held(prefs, { kind, slug }, now = new Date()) {
  if (kind === 'production') return null;
  if (kind && prefs.off.includes(kind)) return 'turned off';
  if (slug && prefs.muted.includes(slug)) return 'muted';
  if (inQuiet(prefs.quiet, now)) return 'quiet hours';
  return null;
}

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};
// Whether Desk.app is the notifier now: its heartbeat is under NOTIFIER_STALE_MS old, it has not quit,
// and the process that wrote it is still running.
export function notifierFresh(dir = notifierDir(), now = Date.now(), isAlive = alive) {
  let b;
  try { b = JSON.parse(readFileSync(join(dir, 'notifier.json'), 'utf8')); } catch { return false; }
  const at = Date.parse(b?.at);
  return !b?.quit && Number.isSafeInteger(b?.pid) && b.pid > 0 && now - at >= 0 && now - at < NOTIFIER_STALE_MS && isAlive(b.pid);
}

// Where Desk opens when the notification is clicked: the Inbox on the push's ticket where it names one.
export function routeOf(slug, push) {
  const ticket = push?.ticket ?? (/^urgent:[^:]+:(.+)$/.exec(String(push?.key ?? ''))?.[1]);
  return ticket && slug ? `/inbox/${encodeURIComponent(slug)}/${encodeURIComponent(ticket)}` : '/inbox';
}

// One notification, by whichever sender is on now. `show` is notify.mjs's notify.
export function send({ title, body, key = null, route = '/inbox' }, { show, prefs = readNotifyPrefs(), dir = notifierDir(), now = Date.now(), isAlive = alive } = {}) {
  if (prefs.sender !== 'supervisor' && notifierFresh(dir, now, isAlive)) {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, 'notify-outbox.jsonl'), `${JSON.stringify({ key, title, body, route, at: new Date(now).toISOString() })}\n`);
      return { via: 'desk', error: null };
    } catch { /* Desk's folder can't be written: the supervisor shows it */ }
  }
  return show(title, body);
}
