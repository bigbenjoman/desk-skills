// What a subscription's allowance is worth now, for the shadow model router (model-router.mjs): a share
// of the API price of the same tokens, 0 while the allowance would otherwise expire unused and rising to
// 1, the full API price, as the plan runs low. The caller who knows the tokens multiplies their API bill
// (costs.mjs costBill) by it. It is recorded beside a recommendation and changes nothing that runs.
//
// Each window's use is carried forward at its rate so far to the window's reset. That projected use
// prices at 0 until it is within `band` of the window's reserve line, then rises evenly to 1 at the line
// and stays there: closing a plan is the hard checks' job, not the price's. The dearer window prices the
// plan. The weekly window's line moves up to `late_reserve` in its last `late_hours`.
//
// The rule is adapted from `decide` in Auto Model Router's auto_router/quota.py (MIT; no code copied):
// https://github.com/fstandhartinger/auto-model-router/blob/80a09591e4da97c5ee141c976d10b4afbefe36aa/auto_router/quota.py
import { GO_WINDOWS } from './bench-quota.mjs';
import { only } from './model-router-classify.mjs';
import { WEEK_MS, WINDOWS } from './usage-pace.mjs';

const HOUR_MS = 60 * 60 * 1000;
const LENGTH_MS = { five_hour: 5 * HOUR_MS, seven_day: WEEK_MS, monthly: GO_WINDOWS.at(-1).hours * HOUR_MS };

// The settings, `allowance` in model-router.json's router block. The reserve lines and the band are
// shares of a window's limit. A reading older than `max_reading_age_hours` prices nothing, and a rate is
// worked out over at least `min_elapsed_hours`, so a window just begun is not priced off its first minutes.
export const ALLOWANCE_DEFAULTS = Object.freeze({
  reserve: 0.65, band: 0.15, late_reserve: 0.85, late_hours: 36, max_reading_age_hours: 4, min_elapsed_hours: 1,
});
// The settings with every one not given at its default, or null where they are not sound.
export function allowanceSettings(given = {}) {
  if (!only(given, Object.keys(ALLOWANCE_DEFAULTS))) return null;
  const s = { ...ALLOWANCE_DEFAULTS, ...given };
  if (!Object.values(s).every((v) => Number.isFinite(v) && v > 0)) return null;
  return s.band <= s.reserve && s.reserve <= s.late_reserve && s.late_reserve <= 1 ? s : null;
}

const round4 = (n) => Math.round(n * 1e4) / 1e4;
// A price nobody can work out, with its reason: never 0.
export const unknownPrice = (why, asOf = null) => ({ share: null, window: null, why, as_of: asOf, windows: {} });

// A Codex reading (codex-usage.mjs readCodexUsage) in the shape allowancePrice takes. That reading holds a
// window past its reset as null and outside `none`; it is `{ reset: true }` here. One Codex says is at its
// limit is used up, whatever its figure.
export function codexAllowance(r) {
  if (r?.at == null) return null;
  const of = (k) => (r[k] ? { utilization: r[k].limited ? 1 : r[k].used / 100, resetsAt: r[k].resetsAt } : r.none.includes(k) ? null : { reset: true });
  return { ...Object.fromEntries(WINDOWS.map((k) => [k, of(k)])), at: r.at, none: r.none };
}

// An endpoint subscription's row of the daily quota snapshot (quota-snapshot.mjs) in the same shape, its monthly
// window among the others. One the row lists with no figure or no reset is null, one it does not list is in `none`.
export function recordedAllowance(row) {
  if (!row?.read_at) return null;
  const of = (w) => (w.used == null || !w.resets_at ? null : { utilization: w.used / 100, resetsAt: Date.parse(w.resets_at) / 1000 });
  return { ...Object.fromEntries(Object.entries(row.windows).map(([k, w]) => [k, of(w)])), at: Date.parse(row.read_at), none: WINDOWS.filter((k) => !row.windows[k]) };
}

// One window's price at `now`, from its use as read at `at`.
function windowPrice(k, w, { at, now, s }) {
  const resetsAt = w.resetsAt * 1000;
  // Reset since the reading: the new window counts as unused, and when it resets is not known.
  if (w.reset || resetsAt <= now) return { used: 0, projected: 0, reserve: s.reserve, share: 0, resets_at: null };
  const left = Math.min(LENGTH_MS[k], resetsAt - at);
  const elapsed = Math.max(s.min_elapsed_hours * HOUR_MS, LENGTH_MS[k] - left);
  const projected = w.utilization + (w.utilization / elapsed) * left;
  const reserve = k === 'seven_day' && resetsAt - now <= s.late_hours * HOUR_MS ? s.late_reserve : s.reserve;
  const share = Math.min(1, Math.max(0, 1 - (reserve - projected) / s.band));
  return { used: round4(w.utilization), projected: round4(projected), reserve, share: round4(share), resets_at: new Date(resetsAt).toISOString() };
}

// A plan's allowance priced from its login's newest reading, in a Claude reading's shape (usage-pace.mjs
// newestReading), with `monthly` where the plan has one. A window in `none` is one the plan does not
// have; any other window with no figure leaves the price unknown, since it could be the dearer one. A Claude reading's `at` is when its log was
// last written, so a figure from a long session's start can be older than it says.
//   -> { share: 0 to 1, or null with `why`, window: the window that sets it, why, as_of,
//        windows: { <window>: { used, projected, reserve, share, resets_at: ISO, or null where it has reset
//        since the reading } } }
//   why: no_reading | reading_undated | reading_too_old | window_unread
export function allowancePrice(reading, now, settings = ALLOWANCE_DEFAULTS) {
  const held = [...WINDOWS, ...(reading?.monthly === undefined ? [] : ['monthly'])].filter((k) => !reading?.none?.includes(k));
  if (!held.some((k) => reading?.[k])) return unknownPrice('no_reading');
  if (!Number.isFinite(reading.at)) return unknownPrice('reading_undated');
  const asOf = new Date(reading.at).toISOString();
  if (now - reading.at > settings.max_reading_age_hours * HOUR_MS) return unknownPrice('reading_too_old', asOf);
  const windows = Object.fromEntries(held.filter((k) => reading[k]).map((k) => [k, windowPrice(k, reading[k], { at: reading.at, now, s: settings })]));
  if (held.some((k) => !reading[k])) return { ...unknownPrice('window_unread', asOf), windows };
  // At one price, the window nearer its line is named.
  const over = (k) => windows[k].projected - windows[k].reserve;
  const window = held.reduce((a, b) => (windows[b].share - windows[a].share || over(b) - over(a)) > 0 ? b : a);
  return { share: windows[window].share, window, why: null, as_of: asOf, windows };
}
