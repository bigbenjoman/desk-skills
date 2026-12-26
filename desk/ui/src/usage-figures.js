// What the Usage & costs screen, its banners and its sidebar badge read from the snapshot's
// `subscriptions` (desk-q-model subscriptionsJson): every figure, and every time said the screen's way.
import { useEffect, useState } from 'react';
import { clock, dayTime } from './system.jsx';
import { capital } from './words.js';

const WEEK_MS = 7 * 24 * 3600 * 1000;

// "#6 Go Plus": what the Subscriptions tab's messages call a subscription row (GET /api/subscriptions).
export const tagOf = (s) => `#${s.n} ${s.plan_label ?? s.kind}`;
// A row's running workers, local and cloud.
export const running = (w) => (w ? (w.local ?? 0) + (w.cloud ?? 0) : 0);

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// A window's reset as a limit cell shows it: a time today, a weekday within the week, else the date.
export function resetOf(at, now) {
  const d = new Date(at);
  const days = Math.floor((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86400000);
  if (days <= 0) return dayTime(at).split(' ')[1];
  return days < 7 ? dayTime(at) : `${String(d.getDate()).padStart(2, '0')} ${MON[d.getMonth()]}`;
}
// A Token Pass credit's reset day, "17 Jan": the UTC day Vercel's resets_at names, as desk-env says it.
export function creditDay(iso) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : `${String(d.getUTCDate()).padStart(2, '0')} ${MON[d.getUTCMonth()]}`;
}

// ---- the numbered rows of GET /api/subscriptions -------------------------------------------------------
// Each window an allowance has, and the words for it: in a table, and beside a figure.
export const WINDOWS = [['five_hour', '5 hours', '5h'], ['seven_day', '7 days', '7d'], ['monthly', 'Month', 'month']];
export const HARNESS = { claude: 'Claude Code', codex: 'Codex', 'opencode-go': 'OpenCode Go', 'vercel-token-pass': 'Vercel Token Pass' };
// A row's windows, each { k, label, short, w }, `w` null where it has one nobody has read. One it lacks is not there.
export const windowsOf = (s) => WINDOWS.filter(([k]) => s.reading && !s.reading.none?.includes(k)).map(([k, label, short]) => ({ k, label, short, w: s.reading[k] ?? null }));
const readOf = (s) => windowsOf(s).filter((x) => x.w);

// The credit in dollars under which desk starts nothing on Token Pass (desk/bin/token-pass-usage.mjs, which the
// window cannot import; usage.test.jsx holds this to it).
export const CREDIT_RESERVE_USD = 5;
// A Token Pass row's allowance: the credit left on its team's Token Pass, as Vercel reports it (desk-env's `credit`),
// in place of its Month window. One Vercel could not read, or whose key it would not take, is unknown, never $0.
//   -> { left: "$145.16 left" or null where unknown, state: unknown | held | tight | room, day: "17 Jan" or null, at, why }, or null for a row with none
export function creditOf(s) {
  const c = s.credit;
  if (!c) return null;
  const n = typeof c.remaining_usd === 'number' ? c.remaining_usd : null;
  const state = n === null ? 'unknown' : n < CREDIT_RESERVE_USD ? 'held' : c.granted_usd > 0 && level(100 - (n / c.granted_usd) * 100, false).word === 'Tight' ? 'tight' : 'room';
  return { left: n === null ? null : `$${n.toFixed(2)} left`, state, day: c.resets_at ? creditDay(c.resets_at) : null, at: Date.parse(c.resets_at ?? ''), why: c.why ?? null };
}
const hasReading = (s) => readOf(s).length > 0 || creditOf(s)?.left != null;

// The rows grouped by the allowance they draw on (`pool`, the first number on an account), each group
// { s, all }: `s` is the row whose reading stands for it, one desk can use before one off or signed out, and of
// those one at a limit first, then one with a reading.
export function byPool(rows) {
  const groups = new Map();
  for (const s of rows) groups.set(s.pool ?? s.n, [...(groups.get(s.pool ?? s.n) ?? []), s]);
  const best = (xs) => xs.find((x) => x.limit) ?? xs.find(hasReading) ?? xs[0];
  return [...groups.values()].map((all) => ({ s: best(all.filter((x) => !x.unusable && x.rule !== 'off')) ?? best(all), all }));
}

// What is left of a row's allowance, in a word: a state desk knows, never a guess at one it has not read.
export function allowanceOf(s) {
  if (s.restricted) return { word: 'Restricted', tone: 'neutral' };
  if (s.unusable) return { word: s.unusable.label, tone: 'fail' };
  if (s.rule === 'off') return { word: 'Off', tone: 'neutral' };
  const credit = creditOf(s);
  if (s.limit || credit?.state === 'held') return { word: 'Exhausted', tone: 'warn' };
  if (credit && credit.state !== 'unknown') return credit.state === 'tight' ? { word: 'Tight', tone: 'warn' } : { word: 'Included', tone: 'good' };
  const read = readOf(s);
  if (!read.length) return { word: 'Not read', tone: 'warn' };
  return read.some(({ w }) => level(w.pct, false).word === 'Tight') ? { word: 'Tight', tone: 'warn' } : { word: 'Included', tone: 'good' };
}

// When a row is worth looking at again: its limit's reset, else the first of its windows to reset.
export function nextCheck(s, now) {
  if (s.restricted) return 'Not shown';
  if (s.unusable) return 'Sign it in again';
  if (s.rule === 'off') return 'Turn it on to use it';
  if (s.limit) return s.limit.at != null ? `Resets ${resetOf(s.limit.at, now)}` : 'Once its limit lifts';
  const credit = creditOf(s);
  if (credit?.day && credit.at > now) return `Resets ${credit.day}`;
  const at = readOf(s).map(({ w }) => w.resets_at).filter((t) => t != null && t > now);
  if (at.length) return `Resets ${resetOf(Math.min(...at), now)}`;
  return hasReading(s) ? 'At its next reading' : 'Check before use';
}

// What desk does about window `k` of a row, `w` its reading or null.
export function decisionOf(s, { k, w }, now) {
  if (s.unusable) return `Not used: ${s.unusable.label.toLowerCase()}`;
  if (s.rule === 'off') return 'Not used: off';
  if (s.limit?.type === k) return s.limit.at != null ? `Hold until ${resetOf(s.limit.at, now)}` : 'Hold until its limit lifts';
  if (s.limit) return `Hold: ${windowWord(s.limit.type) ?? 'usage'} limit reached`;
  const credit = k === 'monthly' ? creditOf(s) : null;
  if (credit) {
    return { unknown: 'Hold until it can be read', held: credit.day ? `Hold until ${credit.day}` : 'Hold until it resets', tight: 'Tight', room: 'Room left' }[credit.state];
  }
  if (!w) return 'Check before use';
  const pace = k === 'seven_day' ? paceOf(w, now) : null;
  if (pace) return `At this pace, full ${dayTime(pace.at)}`;
  return level(w.pct, false).word === 'Tight' ? 'Tight' : 'Room left';
}

// The clock the screen and the banners draw with, moved on every 30 s.
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

// A limit's window as the screen names it, "7-day"; null for a limit no window is named for (a hold
// whose type is `unknown`), which the copy then calls the usage limit.
const WINDOW_WORD = { five_hour: '5-hour', seven_day: '7-day', monthly: 'monthly' };
export const windowWord = (type) => WINDOW_WORD[type] ?? (/^(?:five_hour|seven_day)_([a-z]+)$/.test(type ?? '') ? `${capital(type.split('_').at(-1))} ${type.startsWith('five_hour') ? '5-hour' : 'weekly'}` : null);

// The Claude subscription repos run on when nothing pins them, or null (an off default is none).
export const defaultSub = (subs) => subs?.claude?.find((s) => s.is_default && !s.off) ?? null;

// A 7-day window's projection at its use so far, linear from the window's start:
//   -> { at, hours } when it fills before it resets (`hours` before the reset), else null.
export function paceOf(w, now) {
  if (!w || !(w.pct > 0) || w.pct >= 100) return null;
  const start = w.resets_at - WEEK_MS;
  if (now <= start || now >= w.resets_at) return null;
  const at = start + (now - start) / (w.pct / 100);
  if (at >= w.resets_at) return null;
  return { at, hours: Math.round((w.resets_at - at) / 3600000) };
}

// A window's word, beside its colour and never instead of it (screen-spec §11.1).
export function level(pct, limited) {
  // Only a limit says Limit reached: a reading rounds 99.6% up to 100 with nothing holding yet.
  if (limited) return { word: 'Limit reached', tone: 'fail' };
  if (pct >= 90) return { word: 'Tight', tone: 'fail' };
  if (pct >= 70) return { word: 'Watch', tone: 'needs' };
  return { word: 'Fine', tone: 'done' };
}

// The probe stamp: "Checked 10:05 · next 10:10", or stale once the reading is over two intervals old.
export function probeStamp(subs, now) {
  // The default's reading, else (with the default off) the first Claude subscription read.
  const at = defaultSub(subs)?.reading?.at ?? subs?.claude?.find((s) => s.reading?.at != null)?.reading.at;
  const every = subs?.probe_every_ms ?? 5 * 60000;
  if (at == null) return { stale: true, text: '◌ No probe reading yet' };
  if (now - at > 2 * every) return { stale: true, text: `◌ Probe stale: last read ${clock(at)}` };
  return { stale: false, text: `Checked ${clock(at)} · next ${clock(at + every)}` };
}

// The sidebar's Usage & costs figure: the fullest window of any Claude subscription a repo runs on and
// of the Codex default every review runs on, amber from 85%. -> { pct, hot } | null
export function usageBadge(subs) {
  const inUse = [...(subs?.claude ?? []).filter((s) => !s.off && (s.is_default || s.pinned?.length)), ...(subs?.codex ?? []).filter((s) => s.is_default && !s.off)];
  const pcts = inUse.flatMap((s) => [s.reading?.seven_day?.pct, s.reading?.five_hour?.pct]).filter((p) => Number.isFinite(p));
  if (!pcts.length) return null;
  const pct = Math.max(...pcts);
  return { pct, hot: pct >= 85 };
}

// The pace banner's step: shown again once the window passes the next 5% after a dismissal.
export const step = (pct) => Math.floor(pct / 5) * 5;
