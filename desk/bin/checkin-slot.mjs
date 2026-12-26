// Config §3b "Check-in times" and the slot they make at a moment, kept apart from the digest
// (digest.mjs re-exports each) so a reader that only needs the slot, such as the repo-stall check,
// does not load the digest and everything it reads.
//   checkinTimes(raw) -> { ok, times } | { ok: false, why }
//   repoCheckinTimes(slug) -> one repo's times, or the default
//   latestSlot(times, now) -> { id: 'YYYY-MM-DDTHH:MM', at: Date }, local time, or null
import { CHECKIN_TIME, checkinTimesOf } from './config-schema.mjs';
import * as E from './desk-env.mjs';
import { localDay } from './machine.mjs';

export const DEFAULT_TIMES = ['08:00', '17:00'];

// The §3b row as sorted HH:MM strings: {ok, times} or {ok: false, why}. Unset is the default.
export function checkinTimes(raw) {
  if (raw == null || raw === '' || /^todo\b/i.test(raw)) return { ok: true, times: DEFAULT_TIMES };
  const parts = checkinTimesOf(String(raw));
  const bad = parts.filter((p) => !CHECKIN_TIME.test(p));
  if (!parts.length || bad.length) {
    return { ok: false, why: `config §3b "Check-in times" is "${raw}": want local HH:MM times, e.g. \`08:00, 17:00\`` };
  }
  return { ok: true, times: [...new Set(parts)].sort() };
}
// One repo's §3b Check-in times, or the default where its row is unset, unread or malformed.
export function repoCheckinTimes(slug) {
  let raw = null;
  try { raw = [].concat(E.repoConfigValues(slug, 'checkin-times') ?? []).join(' ') || null; } catch { /* unread: the default times */ }
  const c = checkinTimes(raw);
  return c.ok ? c.times : DEFAULT_TIMES;
}

// The latest check-in slot at or before `now`, as {id: 'YYYY-MM-DDTHH:MM', at: Date}, local time.
export function latestSlot(times, now = new Date()) {
  for (let back = 0; back < 2; back++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
    for (const t of [...times].reverse()) {
      const [h, m] = t.split(':').map(Number);
      const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m);
      if (at <= now) return { id: `${localDay(at)}T${t}`, at };
    }
  }
  return null;
}
