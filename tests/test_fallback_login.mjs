// suite: fallback login at a share (new workers move to the fallback at config §3b "Switch to the fallback login at %")
// layer: L1
// fallback-login.mjs's defaultFull, fallbackPast and fallbackCall at a switch share of 95 and of 100, with
// a fixed clock and readings built in place: a default at 94% stays, at 95% moves, back after the reset
// or a probe below the share, and a fallback past the share itself holds. Then the row's reader and the
// two lines that show the share (desk-env logins check and desk-q's usage line). A scratch HOME only.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

const T = scratch('desk-fallback-login-');
process.env.HOME = join(T, 'home');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
process.env.NO_COLOR = '1';
mkdirSync(process.env.HOME, { recursive: true });
const { defaultFull, fallbackCall, fallbackPast } = await import('../desk/bin/fallback-login.mjs');
const { fullWindow } = await import('../desk/bin/usage-pace.mjs');
const { fallbackAt } = await import('../desk/bin/desk-env.mjs');
const { checkLines } = await import('../desk/bin/logins.mjs');
const { usageLines, followsDefault } = await import('../desk/bin/desk-q.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const NOW = Date.parse('2026-11-28T22:50:00Z');
const inH = (h) => NOW / 1000 + h * 3600;
const DEF = { name: 'default', configDir: null }, FBL = { name: 'gmail', configDir: '/x/gmail' };
// A reading with the 5-hour window at `five` and the 7-day at `seven` (each 0–1), resetting in 2h and 31h.
const reading = (five, seven, { fiveIn = 2, sevenIn = 31 } = {}) => ({ five_hour: { utilization: five, resetsAt: inH(fiveIn) }, seven_day: { utilization: seven, resetsAt: inH(sevenIn) }, none: [] });

// ---- AC1, AC7: the default at 94% and at 95%
let full = defaultFull({ reading: reading(0.4, 0.94), at: 95, now: NOW });
t('AC7 94% at a 95% switch: not full', full.full, false);
let fc = fallbackCall({ def: DEF, fallback: FBL, full, now: NOW });
t('AC7 94%: new work stays on the default, nothing said', `${fc.on} ${fc.line}`, 'default null');

full = defaultFull({ reading: reading(0.4, 0.95), at: 95, now: NOW });
t('AC1 95% of the 7-day window at a 95% switch: full on that window, with room still', `${full.full} ${full.limit.type} ${full.limit.resetsAt === inH(31)} ${full.share}`, 'true seven_day true true');
t('AC1 the 5-hour window counts too', defaultFull({ reading: reading(0.97, 0.3), at: 95, now: NOW }).limit.type, 'five_hour');
t('AC1 at 100, 95% is not full (today\'s switch)', defaultFull({ reading: reading(0.4, 0.95), at: 100, now: NOW }).full, false);
t('AC1 at 100, the window at its limit is full, as before', defaultFull({ reading: reading(0.4, 1), at: 100, now: NOW }).why, 'at the weekly usage limit until 2026-11-30 05:50 UTC');

// ---- AC2: the move, said once in one login: line naming the share and the reset
fc = fallbackCall({ def: DEF, fallback: FBL, full, now: NOW });
t('AC2 95%: new work starts on the fallback, recorded with its window', `${fc.on} ${fc.record.login} ${fc.record.type}`, 'fallback gmail seven_day');
t('the record keeps that the switch was at the share, not a limit', fc.record.share, true);
t('a switch at the limit records share false (limitSwitch)',
  fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(0.4, 1), at: 95, now: NOW }), now: NOW }).record.share, false);
t('AC2 the login: line names the share, the switch and the reset',
  fc.line, 'login: new workers start on fallback login gmail, as default login default is at 95% of the weekly usage limit, past the switch to the fallback at 95% until 2026-11-30 05:50 UTC; workers already running stay on their own login');
const stay = fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(0.4, 0.97), at: 95, now: NOW + 60000 }), record: fc.record, now: NOW + 60000 });
t('AC2 still past the share next pass: stays on the fallback, said once', `${stay.on} ${stay.line} ${stay.record.since === fc.record.since}`, 'fallback null true');

// ---- AC3, AC7: back on the default after the reset, or a probe below the share
const LATER = NOW + 32 * 3600 * 1000;
const reset = defaultFull({ reading: reading(0.4, 0.97), at: 95, now: LATER });
t('AC7 the window reset: not full, though the last reading said 97%', reset.full, false);
fc = fallbackCall({ def: DEF, fallback: FBL, full: reset, record: stay.record, now: LATER });
t('AC3 after the reset: back on the default, said, the record cleared', `${fc.on} ${fc.record} ${fc.line}`,
  'default null login: new workers start on default login default again, as it has room; workers on fallback login gmail finish there');
const probed = defaultFull({ reading: reading(0.4, 0.9), at: 95, now: NOW + 3600 * 1000 });
t('AC3 a probe reading the default below the share: back on the default', fallbackCall({ def: DEF, fallback: FBL, full: probed, record: stay.record, now: NOW }).on, 'default');

// ---- AC4, AC7: a fallback that is itself past the share stays on the default, with the held line
const usable = fallbackPast({ reading: reading(0.2, 0.96), at: 95, now: NOW });
t('AC7 a fallback past the share itself: why it has no room', usable, 'is itself at 96% of the weekly usage limit, past the switch at 95% until 2026-11-30 05:50 UTC');
t('a fallback below the share has room', fallbackPast({ reading: reading(0.2, 0.5), at: 95, now: NOW }), null);
t('at 100 the fallback\'s share is never asked', fallbackPast({ reading: reading(0.2, 0.99), at: 100, now: NOW }), null);
t('DS-1127 AC6 at 100 a fallback at its own limit has no room', /^is itself at the .* until /.test(fallbackPast({ reading: reading(0.2, 1), at: 100, now: NOW }) ?? ''), true);
t('a fallback with no reading has room', fallbackPast({ reading: null, at: 95, now: NOW }), null);
fc = fallbackCall({ def: DEF, fallback: FBL, full, usable, now: NOW });
t('AC4 a fallback past the share: new work stays on the default, held, nothing recorded', `${fc.on} ${fc.held} ${fc.record}`, 'default true undefined');
t('AC4 the held line says the default still has room',
  fc.line, 'login: default login default is at 95% of the weekly usage limit, past the switch to the fallback at 95% until 2026-11-30 05:50 UTC, and fallback login gmail is itself at 96% of the weekly usage limit, past the switch at 95% until 2026-11-30 05:50 UTC, so new workers stay on the default, which has room still');
fc = fallbackCall({ def: DEF, fallback: FBL, full, usable: 'has not answered the trust prompt for this checkout (run this once in a terminal: claude)', now: NOW });
t('AC4 an untrusted fallback at the share: new work stays on the default, held, with room still',
  `${fc.on} ${fc.held} ${/fallback login gmail has not answered the trust prompt .*, so new workers stay on the default, which has room still$/.test(fc.line)}`, 'default true true');
fc = fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(0.4, 1), now: NOW }), usable: 'is signed out', now: NOW });
t('AC4 a default at its limit with an unusable fallback: the line as before', /is signed out, so new workers wait for the default as before$/.test(fc.line), true);

// ---- the row's reader
t('the row unset is 100', JSON.stringify(fallbackAt(null)), '{"pct":100,"bad":null}');
t('a whole percentage is read, a % sign allowed', `${fallbackAt('95').pct} ${fallbackAt(' 90% ').pct}`, '95 90');
t('anything else reads as 100 and is named', `${fallbackAt('0').pct} ${fallbackAt('95.5').pct} ${/Switch to the fallback login at %" is "abc"/.test(fallbackAt('abc').bad)}`, '100 100 true');
t('fullWindow at its default share is the window full', fullWindow(reading(0.99, 0.5), NOW), null);

// ---- AC5: the share beside the fallback
const check = checkLines({ exists: true, errors: [], logins: [
  { tool: 'claude', name: 'default', folder: '~/.claude', state: 'ok', email: 'a@x', plan: 'max', stored: 'default', source: 'file' },
  { tool: 'claude', name: 'gmail', folder: '~/.claude-logins/gmail', state: 'ok', email: 'b@x', plan: 'max', stored: 'fallback', source: 'file' }], usable: [] }, '/x/subscriptions.md', { fallbackAt: 95 });
t('AC5 logins check: the fallback\'s rule carries the share', check.some((l) => /gmail .*fallback at 95%/.test(l)), true);
t('AC5 logins check: the default\'s rule does not', check.some((l) => /default .*fallback at/.test(l)), false);
const side = (fallbackAtShares) => ({ logins: { claude: { name: 'a@x', reading: { ...reading(0.4, 0.5), at: NOW }, pinned: 0, fallbackAt: fallbackAtShares } } });
const plain = (lines) => lines.map((l) => l.segs.map((s) => s[0]).join(''));
// Home draws only the default's Claude line (the Usage tab lists every login), so the share sits beside it.
t('AC5 desk-q usage line: the share beside the default',
  plain(usageLines(side([95]), { now: NOW }))[0].includes('│ default · fallback at 95%'), true);
t('AC5 desk-q usage line: no share with no fallback login', plain(usageLines(side([]), { now: NOW }))[0].includes('fallback at'), false);

// ---- AC4: which repos follow the default, so switch at the share (desk-q followsDefault)
const follows = followsDefault({ defaults: { claude: { dir: '/x/a' } }, bySlug: new Map([
  ['o__row-default', { source: 'default' }], ['o__names-default', { source: 'row', login: { dir: '/x/a' } }], ['o__pinned', { source: 'row', login: { dir: '/x/b' } }]]) });
t('AC4 desk-q: a default row, a row naming the default\'s email and no row follow the default; a pinned one does not',
  ['o__row-default', 'o__names-default', 'o__no-row', 'o__pinned'].map(follows).join(' '), 'true true true false');

console.log(fails ? `${fails} FAILED` : 'all fallback login checks passed');
process.exit(fails ? 1 : 0);
