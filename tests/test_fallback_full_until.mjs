// suite: a Claude login used to full until its reset (machine profile fallback-login-full-until)
// layer: L2
// covers: desk/bin/full-use.mjs desk/bin/machine.mjs desk/bin/desk-q-model.mjs
// Set and ended through desk-env machine set on a scratch profile (the previous copy kept), read by
// full-use.mjs fullUntil, which lifts usage pacing on the default, shown on desk-q's usage line, and
// ended by itself at the reset. f works on the Claude coding default with no fallback login.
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
const Full = await import('../desk/bin/full-use.mjs');
const { fullUntil, pacedFor } = Full;
const { FULL_UNTIL_KEY, benchSettingError, readProfile } = await import('../desk/bin/machine.mjs');
const { usageLines } = await import('../desk/bin/desk-q.mjs');

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'desk-env-cli.mjs');
const machineSet = (value) => spawnSync(process.execPath, [CLI, 'machine', 'set', `${FULL_UNTIL_KEY}=${value}`], { encoding: 'utf8', cwd: T, env: process.env });
const stored = () => readProfile(process.env.DESK_MACHINE)?.sizing?.[FULL_UNTIL_KEY]?.value ?? null;

const NOW = Date.parse('2026-12-12T20:00:00Z');
const RESET = Date.parse('2026-12-17T06:00:00Z');
const DEF = { name: 'studia', configDir: '/x/studia' }, OTHER = { name: 'gmail', configDir: '/x/gmail' };
const reading = (seven) => ({ five_hour: { utilization: 0.2, resetsAt: NOW / 1000 + 3600 }, seven_day: { utilization: seven, resetsAt: RESET / 1000 }, none: [] });

// ---- set: through the config writer, the previous copy kept
const value = `studia ${new Date(RESET).toISOString()}`;
let r = machineSet(value);
t('set: desk-env machine set writes it', r.status, 0);
t('set: and reads it back', r.stdout.includes(`${FULL_UNTIL_KEY}: ${value} (`), true);
t('set: stored in the profile', stored(), value);
t('a value not <login> <time> or off is refused, nothing written', `${machineSet('studia tomorrow').status} ${stored() === value}`, '1 true');
t('off is a value it takes', benchSettingError(FULL_UNTIL_KEY, 'off'), null);

// ---- what it lifts: usage pacing on the login it names, until the reset
const raw = stored();
t('fullUntil: the login it names, until the reset', fullUntil(raw, DEF, NOW), RESET);
t('fullUntil: another login is not used to full', fullUntil(raw, OTHER, NOW), null);
const ahead = { hold: true, bad: null, line: 'usage: 7-day 95%, pace 69% + 5: holding spawns' };
t('pacing ahead is lifted while used to full, saying so', `${pacedFor(ahead, fullUntil(raw, DEF, NOW)).hold} ${pacedFor(ahead, fullUntil(raw, DEF, NOW)).line}`,
  'false usage: 7-day 95%, pace 69% + 5, pacing lifted while it is used to full until 2026-12-17 06:00 UTC');
t('without it pacing still holds', pacedFor(ahead, null).hold, true);
t('a pacing row that does not read still holds', pacedFor({ hold: true, bad: 'bad row', line: 'x' }, RESET).hold, true);

// ---- show: on the default's line, with when it ends
const side = (full) => ({ logins: { claude: { name: 'studia', reading: { ...reading(0.97), at: NOW }, pinned: 0, fullUntil: full } } });
const plain = (lines) => lines.map((l) => l.segs.map((s) => s[0]).join(''));
t('show: the line says until when', plain(usageLines(side(fullUntil(raw, DEF, NOW)), { now: NOW }))[0].includes('│ default · used to full until Thu 17 Dec 06:00'), true);
t('show: without it the line names no fallback share', /fallback/.test(plain(usageLines(side(null), { now: NOW }))[0]), false);

// ---- auto-expiry at the reset: nothing to undo
t('at the reset it has ended by itself', fullUntil(raw, DEF, RESET), null);
t('after it, pacing holds again', pacedFor(ahead, fullUntil(raw, DEF, RESET + 1)).hold, true);

// ---- early end
r = machineSet('off');
t('end early: desk-env machine set off writes it', `${r.status} ${stored()}`, '0 off');
t('end early: the previous copy is kept', existsSync(`${process.env.DESK_MACHINE}.bak`) && readFileSync(`${process.env.DESK_MACHINE}.bak`, 'utf8').includes(value), true);
t('end early: no longer used to full', fullUntil(stored(), DEF, NOW), null);

// ---- desk-q's f: it works on the Claude coding default, with no fallback login anywhere
const row = { tool: 'claude', codes: true, name: '#1 Claude Max', login: DEF, fullUntil: null, weekEnds: RESET };
t('f is hinted on the Claude coding default only while it is used to full, to end it', `${Full.keyHint(row)}|${Full.keyHint({ ...row, fullUntil: RESET })}`, '|f end use to full · ');
t('f is not hinted on a login that does not code', Full.keyHint({ ...row, codes: false, fullUntil: RESET }), '');
const on = Full.keyCall(row);
t('f uses it to full until its weekly reset, saying pacing is lifted', `${on.value} | ${on.said}`,
  `studia ${new Date(RESET).toISOString()} | ✓ #1 Claude Max is used to full until Thu 17 Dec 06:00. New workers start on it up to its limit; f ends it sooner.`);
const off = Full.keyCall({ ...row, fullUntil: RESET });
t('f again ends it, naming usage pacing and no fallback', `${off.value} | ${off.said}`, 'off | ✓ #1 Claude Max is no longer used to full. Usage pacing holds new work on it again.');
t('the note under it names pacing, not a switch share', Full.note({ fullUntil: RESET }, NOW)[1], ': new workers start on it up to its limit, past its usage pacing. f ends it now.');
t('no wording says the fallback', /fallback/.test(JSON.stringify([on, off, Full.note({ fullUntil: RESET }, NOW), Full.keyCall({ ...row, codes: false })])), false);

console.log(fails ? `${fails} FAILED` : 'all used-to-full checks passed');
process.exit(fails ? 1 : 0);
