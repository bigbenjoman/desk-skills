// Using the Claude coding default fully until its 7-day window resets: usage pacing lifted, so new work
// starts on it up to its limit. What desk-q's Usage tab shows of it and does with its f key, and what the
// pass reads of it, kept in the machine profile's fallback-login-full-until (machine.mjs FULL_UNTIL_KEY).
import { loginKey } from './claude-logins.mjs';
import { machineValue } from './desk-env.mjs';
import {
  FULL_UNTIL_KEY,
  fullUntilOf,
} from './machine.mjs';
import { untilText as resetUntil } from './pass/shared.mjs';

// When login `login` stops being used to full, in ms, from the profile's value `raw`, or null: unset,
// off, another login's, or past, so it ends by itself.
export function fullUntil(raw, login, now = Date.now()) {
  const o = fullUntilOf(raw);
  return o && login && o.login === loginKey(login) && now < o.until ? o.until : null;
}
// When Claude login `login` stops being used to full, from this computer's machine profile, or null.
export const untilOf = (login, now = Date.now()) => fullUntil(machineValue(FULL_UNTIL_KEY), login, now);
// Usage pacing `pace` (usage-pace.mjs usagePace) on a login used to full until `until` (ms, or null):
// lifted, so new work stays on it up to its limit. A pacing row that does not read still holds.
export function pacedFor(pace, until) {
  if (!until || !pace || pace.bad) return pace;
  return { ...pace, hold: false, line: `${String(pace.line).replace(/: holding spawns$/, '')}, pacing lifted while it is used to full${resetUntil({ resetsAt: until / 1000 })}` };
}

// ---- desk-q's view of it ----

// A login used to full, as its row says it: "used to full until Thu 17 Dec 06:00".
export const untilText = (t) => `used to full until ${new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${new Date(t).toTimeString().slice(0, 5)}`;
// A repo's usage pacing `pace` as desk-q reads it: not paced while it follows the Claude default
// (`claude`, desk-q-model.mjs loginsNow's side) and the default is used to full, as its pass lifts it.
export const paceRepo = (pace, claude, slug) => (claude?.fullUntil && claude.follows(slug) ? pacedFor(pace, claude.fullUntil) : pace);
// What the default's home line says after "default": when it is used to full until, or nothing.
export const shareText = (s) => (s.fullUntil ? ` · ${untilText(s.fullUntil)}` : '');
// When a Claude login's 7-day window resets (ms), from its reading, or null with none still to come: the
// time f uses it to full until.
export const weekEnds = (x, now) => { const t = x.tool === 'claude' ? x.reading?.seven_day?.resetsAt * 1000 : NaN; return t > now ? t : null; };
// The line under a Claude login used to full, as [its until text, the rest], or null.
export const note = (x, now) => (x.fullUntil && x.fullUntil > now ? [untilText(x.fullUntil), ': new workers start on it up to its limit, past its usage pacing. f ends it now.'] : null);

// ---- desk-q's f key ----

// The key hint for Usage row `s` (its `sub`): f on the Claude coding default while it is used to full, to
// end it. Starting it is listed under ? help (desk-q-actions.mjs use-fully), as on a computer that never
// had a fallback login.
export const keyHint = (s) => (s?.tool === 'claude' && s.codes && s.fullUntil ? 'f end use to full · ' : '');
// What f does on Usage row `s`: the Claude coding default used to full until its 7-day window resets,
// so new work of the repos following it starts there up to its limit, past their usage pacing; f again
// ends it now. At the reset it ends by itself (fullUntil), so there is nothing to undo.
//   -> { msg } when it does nothing, else { value, said }: the machine profile's new value, and what the
//      footer says once it reads back
export function keyCall(s) {
  if (s.tool !== 'claude' || !s.codes) return { msg: `Only the Claude coding default can be used to full: it is the login usage pacing holds new work on. ${s.name} is not.` };
  if (s.fullUntil) return { value: 'off', said: `✓ ${s.name} is no longer used to full. Usage pacing holds new work on it again.` };
  if (!s.weekEnds) return { msg: `${s.name} has no reading of its 7-day window yet, so desk can't tell when it resets. Press f again once it shows one.` };
  return { value: `${loginKey(s.login)} ${new Date(s.weekEnds).toISOString()}`, said: `✓ ${s.name} is ${untilText(s.weekEnds)}. New workers start on it up to its limit; f ends it sooner.` };
}
// The desk-env command keyCall's `c` runs, keeping the profile's previous copy.
export const setArgs = (c) => ['machine', 'set', `${FULL_UNTIL_KEY}=${c.value}`];
// The footer once desk-env answered `r`: `c.said` where the written profile reads back the value, else why
// not (`notSaved(r)` for a refused write).
export function saved(c, r, notSaved) {
  if (r.code !== 0) return notSaved(r);
  return String(r.out ?? '').includes(`${FULL_UNTIL_KEY}: ${c.value} (`) ? c.said : `Not saved: the machine profile does not read back ${FULL_UNTIL_KEY} as ${c.value}.`;
}
