// Claude's fallback login (logins.mjs fallbackOf): new work of a repo following the default starts there
// while the default is full, and on the default again once it has room. Only new sessions move: a
// worker paused at the default's limit is requeued as a fresh session on the fallback (pass/advance.mjs
// decideUsageLimit), never switched mid-session. The pass reads the default each time; these decide on
// what it read, and run nothing.
import { loginKey } from './claude-logins.mjs';
import {
  liveEmail,
  loginUnusable,
} from './logins.mjs';
import { fullUntilOf } from './machine.mjs';
import { untilText } from './pass/shared.mjs';
import { limitName } from './usage-limit.mjs';
import { fullWindow } from './usage-pace.mjs';

// When login `login` stops being used to full, in ms, from the machine profile's fallback-login-full-until
// (`raw`, machine.mjs FULL_UNTIL_KEY), or null: unset, off, another login's, or past, so it ends by itself.
export function fullUntil(raw, login, now = Date.now()) {
  const o = fullUntilOf(raw);
  return o && login && o.login === loginKey(login) && now < o.until ? o.until : null;
}
// The switch share `at` (desk-env.mjs fallbackAt's answer) for default login `def`: 100 while it is used to
// full (fullUntil), over the repo's own row and the machine figure, `fullUntil` saying until when.
export function switchAtFor(at, def, raw, now = Date.now()) {
  const until = fullUntil(raw, def, now);
  return until ? { ...at, pct: 100, fullUntil: until } : { ...at, fullUntil: null };
}
// Usage pacing `pace` (usage-pace.mjs usagePace) on the default while switchAtFor's `at` has it used to
// full: lifted, so new work stays on it up to its limit. A pacing row that does not read still holds.
export function pacedFor(pace, at) {
  if (!at?.fullUntil || !pace || pace.bad) return pace;
  return { ...pace, hold: false, line: `${String(pace.line).replace(/: holding spawns$/, '')}, pacing lifted while it is used to full${untilText({ resetsAt: at.fullUntil / 1000 })}` };
}
// Whether switch record `r` (the queue's login_fallback) was made at a limit, so it holds the default until
// that limit resets. One made at the switch share, or written before records said which, is judged afresh.
export const limitSwitch = (r) => r?.share === false;

// Whether the default login is full. Snapshot:
//   hold     a usage limit still holding the default ({ type, resetsAt }): a refused preflight or a paused
//            worker's (the queue's usage_hold), or the limit the last switch was for; null with none or
//            once it has lifted
//   reading  the default's newest reading (usage-pace.mjs newestReading), or null
//   pace     usage-pace.mjs usagePace on that reading, or null
//   at       config §3b "Switch to the fallback login at %" (usage-pace.mjs fallbackAt): a window at this
//            share of its limit or more counts as full until it resets; 100 is the window full
//   now      the time, in ms
//   -> { full, why, limit: { type, resetsAt } | null, share }; `type` is a window, 'unknown', or 'pace';
//      `share` is true when a window past `at` but short of its limit made it full, so it still has room
export function defaultFull({ hold = null, reading = null, pace = null, at = 100, now = Date.now() } = {}) {
  if (hold) return { full: true, why: `at ${limitName(hold.type)}${untilText(hold)}`, limit: { type: hold.type ?? 'unknown', resetsAt: hold.resetsAt ?? null } };
  const w = fullWindow(reading, now, at);
  if (w) return { full: true, why: `${shareText(w, at)}${untilText(w)}`, limit: { type: w.type, resetsAt: w.resetsAt }, share: !atLimit(w, at) };
  if (pace?.hold && !pace.bad) return { full: true, why: `past the usage pacing headroom (${String(pace.line).replace(/^usage: /, '')})`, limit: { type: 'pace', resetsAt: null } };
  return { full: false, why: null, limit: null };
}
// A window fullWindow found at `at`: at its limit, else its share against the switch.
const atLimit = (w, at) => at >= 100 || w.pct >= 100;
const shareText = (w, at, past = 'the switch to the fallback') => (atLimit(w, at) ? `at ${limitName(w.type)}` : `at ${w.pct}% of ${limitName(w.type)}, past ${past} at ${at}%`);

// Why the fallback login has no room at the switch share `at`, from its newest reading, or null: a
// fallback at or past the share the default switches at would only switch back, and one at its own
// limit would only pause the work moved there, so with no login that has room the work waits for the
// default's reset.
export function fallbackPast({ reading = null, at = 100, now = Date.now() } = {}) {
  const w = fullWindow(reading, now, Math.min(at, 100));
  return w ? `is itself ${shareText(w, at, 'the switch')}${untilText(w)}` : null;
}

// Which login this pass's new sessions start on, and what the report says. Snapshot:
//   def       the default login, fallback the fallback login (or null)
//   full      defaultFull's answer
//   usable    null when the fallback can take work, else why not ("signed out")
//   record    the queue's login_fallback, the switch the last pass made, or null; `share` true when it was
//             made at the switch share, not at a limit, so a later pass judges the share afresh (limitSwitch)
//   at        switchAtFor's answer, or null, named when new work goes back after a switch at the share
//   now       the time, in ms
//   -> { on: 'default' | 'fallback', record: what login_fallback becomes (undefined: unchanged), line: the
//      report's line, or null, held: true when the fallback could not take the work }
export function fallbackCall({ def, fallback, full, usable = null, record = null, at = null, now = Date.now() }) {
  if (!fallback) return { on: 'default', record: record ? null : undefined, line: null };
  const name = (l) => (l.configDir ? l.name : 'default');
  if (full.full && !usable) {
    const kept = record && record.login === fallback.name;
    const rec = { since: kept ? record.since : new Date(now).toISOString(), login: fallback.name, why: full.why, type: full.limit?.type ?? null, resets_at: full.limit?.resetsAt ?? null, share: !!full.share };
    const line = kept ? null : `login: new workers start on fallback login ${name(fallback)}, as default login ${name(def)} is ${full.why}; workers already running stay on their own login`;
    return { on: 'fallback', record: rec, line };
  }
  if (full.full) return { on: 'default', record: record ? null : undefined, held: true, line: `login: default login ${name(def)} is ${full.why}, and fallback login ${name(fallback)} ${usable}, so new workers ${full.share ? 'stay on the default, which has room still' : 'wait for the default as before'}` };
  if (record) return { on: 'default', record: null, line: `login: new workers start on default login ${name(def)} again, as it has room${!limitSwitch(record) && at ? backWhy(at) : ''}; workers on fallback login ${record.login} finish there` };
  return { on: 'default', record: undefined, line: null };
}

const backWhy = (at) => ` under the switch to the fallback at ${at.pct}%${at.fullUntil ? ` while it is used to full${untilText({ resetsAt: at.fullUntil / 1000 })}` : ''}`;

// The one account rule, kept in logins.mjs so a review's login choice (codex-login.mjs) shares it.
export { liveEmail, loginUnusable };

// Why fallback login `fallback` cannot take new work, or null: the one rule the pass's workers and the
// pass's own model calls (call-login.mjs) both decide on. It runs nothing; what it needs is passed in,
// the costly parts as functions asked only when the answer turns on them. Snapshot:
//   check      checkLogin's answer for the fallback
//   defEmail   () -> the default's account, lower-cased, or null
//   full       defaultFull's answer, or null: where the default only reached the switch share
//              (`full.share`) and so still has room, a fallback with first-run prompts unanswered for
//              this checkout takes no work either, as its workers would stall on them
//   untrusted  () -> logins.mjs untrustedRepos' entry for the fallback and this checkout, or null
//   reading    () -> the fallback's newest reading, for fallbackPast at the switch share `at`
//   signIn     the command that signs the fallback in, named when it is signed out, or null
export function fallbackUnusable({ fallback, check, defEmail = () => null, full = null, untrusted = () => null, reading = () => null, at = 100, now = Date.now(), signIn = null }) {
  const no = loginUnusable(fallback, check);
  if (no?.kind === 'signed out') return `is signed out${signIn ? ` (sign it in, in another terminal: ${signIn})` : ''}`;
  if (no) return `is signed in to ${no.live} instead of ${fallback.account}`;
  const live = liveEmail(check);
  if (live && live === defEmail()) return `is signed in to ${live}, the default's own account, so it shares the default's limits`;
  const gap = full?.share ? untrusted() : null;
  if (gap) return `has not answered ${gap.names} for this checkout (run this once in a terminal: ${gap.fix})`;
  return fallbackPast({ reading: reading(), at, now });
}
