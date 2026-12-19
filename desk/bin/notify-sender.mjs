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
import { alive, tryLock, unlock, writeTextAtomic } from './dir-lock.mjs';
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

// The kind a push key is, for the Tell me when list; null for one the list does not name (main's failed
// release, an ask the question-handling lever pushes), which only quiet hours and a mute hold back. A
// refused config row (supervisor.mjs CONFIG_KEY) runs no pass until it is fixed, so it is a pass refused. Production is a production-broken park (digest.mjs urgentParks) and the ask to
// promote its merged fix (promotion.mjs, `promotion:<slug>:<sha>:urgent`).
export function kindOf(key) {
  const k = String(key ?? '');
  if (k.startsWith('urgent:') || (k.startsWith('promotion:') && k.endsWith(':urgent'))) return 'production';
  if (k.startsWith('needs:')) return 'needs';
  if (k.startsWith('digest:')) return 'digest';
  if (k.startsWith('health:')) return 'health';
  if (k.startsWith('the pass refused or failed') || k.startsWith('config-invalid:')) return 'refused';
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
  const muted = Array.isArray(r.muted) ? [...new Set(r.muted.filter((s) => typeof s === 'string' && SLUG.test(s)))].slice(0, 200) : []; // cut-ok: a list
  const sender = r.sender === 'supervisor' ? 'supervisor' : 'desk';
  return { off, quiet, muted, sender };
}
export function readNotifyPrefs(file = appPrefsFile()) {
  try { return normalizeNotify(JSON.parse(readFileSync(file, 'utf8'))?.notifications); } catch { return normalizeNotify(null); }
}

const minutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)); // cut-ok: a time
// Whether local time `now` is inside quiet hours (from inclusive, to exclusive; across midnight when from > to).
export function inQuiet(quiet, now = new Date()) {
  if (!quiet) return false;
  const m = now.getHours() * 60 + now.getMinutes();
  const from = minutes(quiet.from), to = minutes(quiet.to);
  return from < to ? m >= from && m < to : m >= from || m < to;
}

// Why a notification of `kind` from repo `slug` is not shown now, or null when it is. Production breaks
// always show. A mute holds back only what is one repo's: the check-in digest counts every repo's, so
// the repo that happened to build it does not decide.
export function held(prefs, { kind, slug }, now = new Date()) {
  if (kind === 'production') return null;
  if (kind && prefs.off.includes(kind)) return 'turned off';
  if (slug && kind !== 'digest' && prefs.muted.includes(slug)) return 'muted';
  if (inQuiet(prefs.quiet, now)) return 'quiet hours';
  return null;
}

// The push keys Settings · Notifications held back, kept in a batch's supervisor state `s` as `held`:
// told, so never sent later, but not shown, so an ask among them is never recorded as presented
// (markPushed), on this tick or a later one, and the digest still carries it. A held key stays while it
// is still outstanding (in `s.notified`), however many others are held, and goes once it is not.
export function holdKeys(s, keys) {
  const next = [...new Set([...(s.held ?? []).filter((k) => (s.notified ?? []).includes(k)), ...keys])];
  if (next.length || s.held) s.held = next;
}
export const shownOnly = (s, asks) => asks.filter((p) => !(s.held ?? []).includes(p.key));

// Whether Desk.app is the notifier now: its heartbeat is under NOTIFIER_STALE_MS old, it has not quit,
// and the process that wrote it is still running.
export function notifierFresh(dir = notifierDir(), now = Date.now(), isAlive = alive) {
  let b;
  try { b = JSON.parse(readFileSync(join(dir, 'notifier.json'), 'utf8')); } catch { return false; }
  const at = Date.parse(b?.at);
  return !b?.quit && Number.isSafeInteger(b?.pid) && b.pid > 0 && now - at >= 0 && now - at < NOTIFIER_STALE_MS && isAlive(b.pid);
}

// Where Desk opens when the notification is clicked: the Inbox on the push's ticket where it names one,
// as /inbox/<repo>/<key>/<kind> (desktop-architecture.md's `notify` event). The kind is `parked`, as
// every ticket a push names is parked or waiting; the Inbox opens another item of that ticket when none
// is of that kind.
export function routeOf(slug, push) {
  const ticket = push?.ticket ?? (/^urgent:[^:]+:(.+)$/.exec(String(push?.key ?? ''))?.[1]);
  return ticket && slug ? `/inbox/${encodeURIComponent(slug)}/${encodeURIComponent(ticket)}/parked` : '/inbox';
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

// What Desk never showed. The supervisor records a key as told once it is in the outbox, so a Desk that
// quit or crashed before its next read (it reads every 2 s) would lose it. Once the heartbeat is stale,
// the supervisor shows every whole line past both Desk's `read` and its own outbox-taken.json `end`, in
// one notification, and records the new end, which Desk also starts from, so neither shows it twice.
// -> null with nothing to show, else { count, said, error }; an error leaves `end` for the next tick.
export const TAKEN_FILE = 'outbox-taken.json';
const offset = (file, field) => {
  try { const n = JSON.parse(readFileSync(file, 'utf8'))?.[field]; return Number.isSafeInteger(n) && n >= 0 ? n : 0; } catch { return 0; }
};
// `now` is a clock, read again under the lock, so a heartbeat Desk wrote after the first check is judged
// against the time it is read, not the time before it.
export function flushUnread({ show, dir = notifierDir(), now = Date.now, isAlive = alive } = {}) {
  if (notifierFresh(dir, now(), isAlive)) return null;
  let buf;
  try { buf = readFileSync(join(dir, 'notify-outbox.jsonl')); } catch { return null; }
  const lock = join(dir, 'outbox-taken.lock');
  if (tryLock(lock) !== true) return null; // another repo's supervisor is taking it now
  try {
    // Desk beats before it reads and reads only while this lock is held by no live process
    // (desk/shell/app.mjs drain), so a Desk starting now is either seen here or waits for the lock:
    // never both showing one line.
    const at = now();
    if (notifierFresh(dir, at, isAlive)) return null;
    buf = readFileSync(join(dir, 'notify-outbox.jsonl'));
    const within = (n) => (n <= buf.length ? n : 0); // a shorter outbox was started again
    const from = Math.max(within(offset(join(dir, 'notifier.json'), 'read')), within(offset(join(dir, TAKEN_FILE), 'end')));
    const last = buf.lastIndexOf(0x0a);
    if (last < from) return null;
    const entries = buf.subarray(from, last).toString('utf8').split('\n').flatMap((l) => {
      try { const e = JSON.parse(l); return e && typeof e === 'object' && typeof e.title === 'string' ? [e] : []; } catch { return []; }
    });
    const n = entries.length ? show(entries[0].title, entries.map((e) => e.body).filter(Boolean).join(' · ')) : { via: null, error: null };
    if (n.via && n.error) return { count: entries.length, said: null, error: n.error };
    // One no notifier here could show is not taken either, so the next tick tries again, as the
    // supervisor's own pushes are (supervisor.mjs notify, `unshown`).
    if (entries.length && !n.via) return { count: entries.length, said: `none shown, no notifier here could show one (${n.error}); the next tick tries again`, error: null };
    writeTextAtomic(join(dir, TAKEN_FILE), `${JSON.stringify({ end: last + 1, at: new Date(at).toISOString() })}\n`);
    return entries.length ? { count: entries.length, said: 'sent', error: null } : null;
  } finally { unlock(lock); }
}
