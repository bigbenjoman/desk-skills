// The usage reading behind a hold on a usage limit, for the pass's decision record (pass-decisions.mjs).
// The pass attaches it as it sets the hold, so the record's figures are the ones the hold stood on, not
// what a worker logged since. Report only: nothing here decides a hold or a login.
//
// A hold is { type, resetsAt (epoch seconds or null), login: { name }, vendor? ('claude' unless named) },
// and a reading usage-pace.mjs newestReading's, which a Codex or OpenCode Go one is given in the shape of.
import { WINDOWS, fullWindow } from '../usage-pace.mjs';

const FIVE_HOURS_MS = 5 * 60 * 60 * 1000;

// `hold` with its login's reading and when it was attached (`seen`, ms). One it already carries stands.
// `stored` is the queue's usage_hold an earlier pass wrote ({ type, resets_at, reading: storedReading's }).
// While the same limit holds the same login until a known reset, only that reset lifts it (worker-model.mjs
// limitLifted), so the reading it was set on stands with its own age, whatever has been read since. Any
// other hold takes what `read(login)` reads now, else the login's kept reading.
export function withReading(hold, read, stored = null, now = Date.now()) {
  const seen = hold.seen ?? now;
  if (hold.reading?.at != null) return { ...hold, seen };
  const kept = stored?.reading?.at != null && stored.reading.login === hold.login?.name ? stored.reading : null;
  if (kept && hold.resetsAt != null && stored.resets_at === hold.resetsAt && stored.type === hold.type) return { ...hold, reading: kept, seen };
  let reading = null;
  try { reading = read(hold.login); } catch { /* no reading: the hold stands without one */ }
  return { ...hold, reading: reading?.at != null ? reading : kept, seen };
}

// The hold's reading as the queue's usage_hold keeps it for the next pass, or null with none.
export const storedReading = (hold) => (hold?.reading?.at != null ? { ...hold.reading, login: hold.login?.name ?? null } : null);

// The window a hold is on: the one its type names, else (a type not known) the one resetting when the hold
// does, the one the reading has full, the 7-day one where the reset is further off than 5 hours, or the
// fullest of those read, an OpenCode Go subscription's monthly one included. Null with nothing to tell by.
const windowIn = (reading, key) => reading?.[key] ?? reading?.others?.[key] ?? null;
function heldWindow({ type, resetsAt = null }, reading, now) {
  const named = /^(five_hour|seven_day|monthly)(?:_|$)/.exec(type ?? '')?.[1];
  if (named) return named;
  const read = [...WINDOWS, 'monthly'].filter((k) => windowIn(reading, k));
  return read.find((k) => resetsAt != null && windowIn(reading, k).resetsAt === resetsAt)
    ?? fullWindow(reading, now)?.type
    ?? (resetsAt != null && resetsAt * 1000 - now > FIVE_HOURS_MS ? 'seven_day' : null)
    ?? read.sort((a, b) => windowIn(reading, b).utilization - windowIn(reading, a).utilization)[0] ?? null;
}

// What the record says of a hold. A limit that is not the whole window's own (a model's, the overage one)
// is named in `limit`, and its figures are that limit's or none, never the whole window's.
//   -> { login, vendor, window, limit?, pct, resets_at (ISO), reading_age_s } | null; pct and the age are
//   null where no reading was found.
export function holdUsage(hold) {
  if (!hold) return null;
  const { type = null, reading = null, seen = Date.now() } = hold;
  const window = heldWindow(hold, reading, seen);
  const own = type != null && type !== 'unknown' && type !== window ? type : null;
  const key = own ?? window;
  const w = windowIn(reading, key);
  const at = w ? reading.older?.[key] ?? reading.at : null;
  const resetsAt = hold.resetsAt ?? w?.resetsAt ?? null;
  return {
    login: hold.login?.name ?? null, vendor: hold.vendor ?? 'claude', window, ...(own ? { limit: own } : {}),
    pct: w ? Math.round(w.utilization * 100) : null,
    resets_at: resetsAt == null ? null : new Date(resetsAt * 1000).toISOString(),
    reading_age_s: at == null ? null : Math.max(0, Math.floor((seen - at) / 1000)),
  };
}
