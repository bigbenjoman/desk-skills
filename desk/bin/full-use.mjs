// Using the Claude coding default fully until its 7-day window resets: what desk-q's Usage tab shows of it
// and does with its f key, and what the pass reads of it. The rules are fallback-login.mjs's (fullUntil,
// switchAtFor, pacedFor, limitSwitch), kept in the machine profile's fallback-login-full-until
// (machine.mjs FULL_UNTIL_KEY); this module builds on them for desk-q.mjs, desk-q-model.mjs and pass.mjs.
import { loginKey } from './claude-logins.mjs';
import {
  FALLBACK_AT_DEFAULT,
  fallbackAt,
  machineValue,
  repoConfigValue,
} from './desk-env.mjs';
import {
  fullUntil,
  limitSwitch,
  pacedFor,
  switchAtFor,
} from './fallback-login.mjs';
import { FULL_UNTIL_KEY } from './machine.mjs';

export { limitSwitch, pacedFor };

// When Claude login `login` stops being used to full, from this computer's machine profile, or null.
export const untilOf = (login, now = Date.now()) => fullUntil(machineValue(FULL_UNTIL_KEY), login, now);
// The switch share `at` (desk-env.mjs fallbackAt's answer) for default login `def`, as switchAtFor makes
// it from this computer's machine profile: 100 while the default is used to full.
export const switchAt = (at, def, now = Date.now()) => switchAtFor(at, def, machineValue(FULL_UNTIL_KEY), now);
// Why a fallback past its own usage pacing headroom (`p`, usagePace's answer) takes no new work, or null.
export const pastPacing = (p) => (p.hold && !p.bad ? `is past its usage pacing headroom (${String(p.line).replace(/^usage: /, '')})` : null);

// ---- desk-q's view of it ----

// A login used to full, as its row says it: "used to full until Thu 17 Dec 06:00".
export const untilText = (t) => `used to full until ${new Date(t).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${new Date(t).toTimeString().slice(0, 5)}`;
// A repo's usage pacing `pace` as desk-q reads it: not paced while it follows the Claude default
// (`claude`, desk-q-model.mjs loginsNow's side) and the default is used to full, as its pass lifts it.
export const paceRepo = (pace, claude, slug) => (claude?.fullUntil && claude.follows(slug) ? pacedFor(pace, { fullUntil: claude.fullUntil }) : pace);
// Config §3b "Switch to the fallback login at %" of the repos following the default (`follows`), each
// figure once, lowest first; [] with no such repo.
export function switchShares(repos, follows) {
  const at = (slug) => { try { return fallbackAt(repoConfigValue(slug, 'fallback-at')).pct; } catch { return FALLBACK_AT_DEFAULT; } };
  return [...new Set([...new Set(repos.map((r) => r.slug))].filter(follows).map(at))].sort((a, b) => a - b);
}
// The switch shares the Usage tab shows, with fallback login `fallback` (or none) and its Claude rows
// `claude`: 100 while the default is used to full, over every repo's own (pass.mjs SWITCH_AT).
export function tableShares(repos, follows, fallback, claude) {
  if (!fallback) return [];
  return claude.find((x) => x.use.isDefault)?.fullUntil ? [100] : switchShares(repos, follows);
}
// What the default's home line says after "default": when it is used to full until, or else the switch
// shares (`s.fallbackAt`), or nothing.
export const shareText = (s) => (s.fullUntil ? ` · ${untilText(s.fullUntil)}` : s.fallbackAt?.length ? ` · fallback at ${s.fallbackAt.join('/')}%` : '');
// A Usage row's own fields for Claude login row `x` with fallback login `fallback`: when it stops being
// used to full, and whether new work switches away from it to another login.
export const rowFull = (x, fallback, now) => ({ fullUntil: untilOf(x.login, now), switches: !!fallback && fallback.dir !== x.login.dir });
// When a Claude login's 7-day window resets (ms), from its reading, or null with none still to come: the
// time f uses it to full until.
export const weekEnds = (x, now) => { const t = x.tool === 'claude' ? x.reading?.seven_day?.resetsAt * 1000 : NaN; return t > now ? t : null; };
// The line under a Claude login used to full, as [its until text, the rest], or null.
export const note = (x, now) => (x.fullUntil && x.fullUntil > now ? [untilText(x.fullUntil), ': new workers start on it up to its limit, not the switch share. f ends it now.'] : null);

// ---- desk-q's f key ----

// The key hint for Usage row `s` (its `sub`): f where there is a fallback to stay off, or one to end.
export const keyHint = (s) => (s?.tool === 'claude' && s.codes && (s.switches || s.fullUntil) ? `f ${s.fullUntil ? 'end use to full' : 'use fully until reset'} · ` : '');
// What f does on Usage row `s`: the Claude coding default used to full until its 7-day window resets,
// so new work of the repos following it starts there up to its limit, over every switch share; f again
// ends it now. At the reset it ends by itself (fallback-login.mjs fullUntil), so there is nothing to undo.
//   -> { msg } when it does nothing, else { value, said }: the machine profile's new value, and what the
//      footer says once it reads back
export function keyCall(s) {
  if (s.tool !== 'claude' || !s.codes) return { msg: `Only the Claude coding default can be used to full: it is the login new work switches away from. ${s.name} is not.` };
  if (!s.switches && !s.fullUntil) return { msg: `This computer has no Claude fallback login, so new work stays on ${s.name} up to its limit already.` };
  if (s.fullUntil) return { value: 'off', said: `✓ ${s.name} is no longer used to full. New work moves to the fallback at the switch share again.` };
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
