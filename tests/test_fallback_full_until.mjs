// suite: a Claude login used to full until its reset (machine profile fallback-login-full-until)
// layer: L2
// covers: desk/bin/fallback-login.mjs desk/bin/machine.mjs desk/bin/desk-q-model.mjs
// Set and ended through desk-env machine set on a scratch profile (the previous copy kept), read by
// fallback-login.mjs fullUntil and switchAtFor over a repo's 95% row, shown on desk-q's usage line, and
// ended by itself at the reset. Then a switch made at the share holds nothing once the share is raised.
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

const T = scratch('desk-full-until-');
process.env.HOME = join(T, 'home');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
process.env.NO_COLOR = '1';
process.env.TZ = 'UTC';
delete process.env.DESK_AUTOPILOT_WORKER;
mkdirSync(process.env.HOME, { recursive: true });
const { defaultFull, fallbackCall, fullUntil, limitSwitch, pacedFor, switchAtFor } = await import('../desk/bin/fallback-login.mjs');
const { FULL_UNTIL_KEY, benchSettingError, readProfile } = await import('../desk/bin/machine.mjs');
const { usageLines } = await import('../desk/bin/desk-q.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-env-cli.mjs');
const machineSet = (value) => spawnSync(process.execPath, [CLI, 'machine', 'set', `${FULL_UNTIL_KEY}=${value}`], { encoding: 'utf8', cwd: T, env: process.env });
const stored = () => readProfile(process.env.DESK_MACHINE)?.sizing?.[FULL_UNTIL_KEY]?.value ?? null;

const NOW = Date.parse('2026-12-12T20:00:00Z');
const RESET = Date.parse('2026-12-17T06:00:00Z');
const DEF = { name: 'studia', configDir: '/x/studia' }, FBL = { name: 'gmail', configDir: '/x/gmail' };
const reading = (seven) => ({ five_hour: { utilization: 0.2, resetsAt: NOW / 1000 + 3600 }, seven_day: { utilization: seven, resetsAt: RESET / 1000 }, none: [] });

// ---- set: through the config writer, the previous copy kept
const value = `studia ${new Date(RESET).toISOString()}`;
let r = machineSet(value);
t('set: desk-env machine set writes it', r.status, 0);
t('set: and reads it back', r.stdout.includes(`${FULL_UNTIL_KEY}: ${value} (`), true);
t('set: stored in the profile', stored(), value);
t('a value not <login> <time> or off is refused, nothing written', `${machineSet('studia tomorrow').status} ${stored() === value}`, '1 true');
t('off is a value it takes', benchSettingError(FULL_UNTIL_KEY, 'off'), null);

// ---- the override over the repo's own row (the call triage took: it wins while it lasts)
const raw = stored();
t('fullUntil: the login it names, until the reset', fullUntil(raw, DEF, NOW), RESET);
t('fullUntil: another login is not used to full', fullUntil(raw, FBL, NOW), null);
const at = switchAtFor({ pct: 95, bad: null }, DEF, raw, NOW);
t('switchAtFor: a repo row of 95 reads as 100 while it lasts', `${at.pct} ${at.fullUntil === RESET}`, '100 true');
t('a default at 97% is not full while used to full', defaultFull({ reading: reading(0.97), at: at.pct, now: NOW }).full, false);
t('at its limit it is full all the same', defaultFull({ reading: reading(1), at: at.pct, now: NOW }).full, true);
// Pacing would move new work to the fallback well short of the limit; while used to full it is lifted.
const ahead = { hold: true, bad: null, line: 'usage: 7-day 95%, pace 69% + 5: holding spawns' };
t('pacing ahead is lifted while used to full, saying so', `${defaultFull({ reading: reading(0.95), pace: pacedFor(ahead, at), at: at.pct, now: NOW }).full} ${pacedFor(ahead, at).line}`,
  'false usage: 7-day 95%, pace 69% + 5, pacing lifted while it is used to full until 2026-12-17 06:00 UTC');
t('without the override pacing still moves it', defaultFull({ reading: reading(0.5), pace: pacedFor(ahead, { pct: 95, fullUntil: null }), at: 95, now: NOW }).limit.type, 'pace');
t('a pacing row that does not read still holds', pacedFor({ hold: true, bad: 'bad row', line: 'x' }, at).hold, true);

// ---- show: on the default's line, with when it ends
const side = (full) => ({ logins: { claude: { name: 'studia', reading: { ...reading(0.97), at: NOW }, pinned: 0, fallbackAt: [95], fullUntil: full } } });
const plain = (lines) => lines.map((l) => l.segs.map((s) => s[0]).join(''));
t('show: the line says until when, in place of the share', plain(usageLines(side(fullUntil(raw, DEF, NOW)), { now: NOW }))[0].includes('│ default · used to full until Thu 17 Dec 06:00'), true);
t('show: without it the share is shown as before', plain(usageLines(side(null), { now: NOW }))[0].includes('│ default · fallback at 95%'), true);

// ---- auto-expiry at the reset: nothing to undo
t('at the reset it has ended by itself', fullUntil(raw, DEF, RESET), null);
t('after it, the repo row applies again', switchAtFor({ pct: 95, bad: null }, DEF, raw, RESET + 1).pct, 95);

// ---- early end
r = machineSet('off');
t('end early: desk-env machine set off writes it', `${r.status} ${stored()}`, '0 off');
t('end early: the previous copy is kept', existsSync(`${process.env.DESK_MACHINE}.bak`) && readFileSync(`${process.env.DESK_MACHINE}.bak`, 'utf8').includes(value), true);
t('end early: no longer used to full', fullUntil(stored(), DEF, NOW), null);
t('end early: the repo row applies again', switchAtFor({ pct: 95, bad: null }, DEF, stored(), NOW).pct, 95);

// ---- a switch made at the share is recorded as one, and new work goes back once the share is raised
const share = defaultFull({ reading: reading(0.95), at: 95, now: NOW });
const moved = fallbackCall({ def: DEF, fallback: FBL, full: share, at: { pct: 95, fullUntil: null }, now: NOW });
t('a switch at the share is recorded as one, its why naming the share',
  `${moved.record.share} ${moved.record.why}`, 'true at 95% of the weekly usage limit, past the switch to the fallback at 95% until 2026-12-17 06:00 UTC');
t('a switch at the limit is not', fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(1), now: NOW }), now: NOW }).record.share, false);
const raised = switchAtFor({ pct: 95, bad: null }, DEF, value, NOW);
const back = fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(0.95), at: raised.pct, now: NOW }), record: moved.record, at: raised, now: NOW });
t('the share raised by the override: back on the default, saying why', `${back.on} ${back.record} ${back.line}`,
  'default null login: new workers start on default login studia again, as it has room under the switch to the fallback at 100% while it is used to full until 2026-12-17 06:00 UTC; workers on fallback login gmail finish there');
t('only a switch at a limit holds the default; one at the share, or one from before records said which, does not',
  `${limitSwitch(moved.record)} ${limitSwitch({ ...moved.record, share: false })} ${limitSwitch({ type: 'seven_day', why: 'at the weekly usage limit' })}`, 'false true false');
const rowRaised = fallbackCall({ def: DEF, fallback: FBL, full: defaultFull({ reading: reading(0.95), at: 100, now: NOW }), record: moved.record, at: { pct: 100, fullUntil: null }, now: NOW });
t('the share row raised to 100: back on the default, naming the share', rowRaised.line.includes('as it has room under the switch to the fallback at 100%;'), true);

console.log(fails ? `${fails} FAILED` : 'all used-to-full checks passed');
process.exit(fails ? 1 : 0);
