// suite: desk-q Usage view pins a repo's coding and reviewer (enter, c or r or a click opens a menu, 1-N or ↑↓ enter save, esc, u)
// layer: L2
// desk-q's view 6 changing a repo's coding or reviews pin from its menu, under a throwaway HOME, DESK_HOME,
// DESK_CONFIG_ROOT, DESK_LOCK_DIR, DESK_USAGE_DIR and subscriptions file, with fake claude and codex
// binaries the account check calls. A pick runs desk-env's subscription set for real, writing the fixture
// repo's pin to the subscriptions file's Repos table. Drawn at 126 columns under NO_COLOR. One check or more
// per DS-1282 acceptance criterion that a key, a click or a save drives.
import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-usage-pin-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// A Claude folder named in $T/signedout answers as signed out.
const claudeBin = (out, slow = false) => writeFileSync(join(T, 'bin', 'claude'), `#!/bin/sh\n${slow ? 'sleep 1\n' : ''}case "$CLAUDE_CONFIG_DIR" in ${out ? `*${out}*) echo '{"loggedIn": false}';; ` : ''}*) echo '{"loggedIn": true}';; esac\n`, { mode: 0o755 });
claudeBin(null);
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\necho "Logged in"\n', { mode: 0o755 });
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
// Each Claude account has a folder of its own, pinned to it (DS-528): ~/.claude is the person's own.
const PERSONAL = join(H, '.claude-logins', 'personal'), WORK = join(H, '.claude-logins', 'work'), SPARE = join(H, '.claude-logins', 'spare');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), PERSONAL, WORK, SPARE, join(H, '.codex')]) mkdirSync(d, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const account = (path, email, plan) => writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: plan } }));
account(join(PERSONAL, '.claude.json'), 'me@example.test', 'Ultra');
account(join(WORK, '.claude.json'), 'work@example.test', 'Max 5x');
account(join(SPARE, '.claude.json'), 'spare@example.test', 'Pro');
// A login's probe log holding one reading a minute before FIXED, its windows resetting in 2 and 50 hours.
const FIXED = new Date(2026, 9, 24, 9, 0).getTime();
const reading = (key, five, seven) => {
  const path = join(env.DESK_USAGE_DIR, `probe.${key}.log`);
  writeFileSync(path, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
    five_hour: { utilization: five, resetsAt: FIXED / 1000 + 7200 }, seven_day: { utilization: seven, resetsAt: FIXED / 1000 + 180000 } } } })}\n`);
  utimesSync(path, (FIXED - 60000) / 1000, (FIXED - 60000) / 1000);
};
reading('personal', 0.31, 0.61);
reading('work', 0.58, 0.72);
// #1 personal (the coding default), #2 work, #3 spare, #4 codexmain (the reviews default: Codex).
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n'
  + '| `claude` | `personal` | `~/.claude-logins/personal` | `me@example.test` | `default` |\n| `claude` | `work` | `~/.claude-logins/work` | `work@example.test` | `unused` |\n'
  + '| `claude` | `spare` | `~/.claude-logins/spare` | `spare@example.test` | `unused` |\n| `codex` | `codexmain` | `~/.codex` | `-` | `default` |\n');

// forewatt follows the default: its config has no Subscription row yet.
const CONFIG = join(env.DESK_CONFIG_ROOT, 'repos', 'acme__forewatt', 'config.md');
mkdirSync(dirname(CONFIG), { recursive: true });
writeFileSync(CONFIG, '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n');
// The pins are kept in the subscriptions file's Repos table: forewatt's coding and reviews cells, `-` read as default.
const configText = () => readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
const pins = () => { const m = /^\| `acme__forewatt` \| `([^`]+)` \| `([^`]+)` \|/m.exec(configText()); return m ? [m[1], m[2]].map((c) => (c === '-' ? 'default' : c)) : ['default', 'default']; };
const pinText = () => pins().join(' | ');

const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const DOWN = '\x1b[B', ESC = '\x1b';
// desk-env's subscription command run for real, each call counted, so a check can say nothing was written.
const { execFile, execFileSync } = await import('node:child_process');
let writes = 0;
const subscriptionWith = (args, done) => {
  writes++;
  execFile(process.execPath, [join(BIN, 'desk-env-cli.mjs'), 'subscription', ...args], (e, out, err) => done({ code: e ? (e.code ?? 1) : 0, out, err }));
};

function open() {
  process.env.NO_COLOR = '1';
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 126, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'overview', all: false }, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 600000, probeWith: async () => ({ ran: true }), subscriptionWith });
  const frame = () => output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => plain(l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, '')));
  // Each key on its own read, as a terminal sends them; a lone esc once readline's escape timeout passes.
  const press = async (...ks) => { for (const k of ks) { input.write(k); await sleep(k === ESC ? 700 : 40); } };
  const until = async (pred) => { for (let i = 0; i < 500 && !pred(frame()); i++) await sleep(20); return frame(); };
  return { frame, press, until, done() { ui.finish(0); delete process.env.NO_COLOR; } };
}
// A repo row's name is 2 columns in; a subscription row's 5, after its number.
const rowOf = (f, name) => f.find((l) => l.slice(2).startsWith(`${name} `) || (/^. [ \d]{3}/.test(l) && l.slice(5).startsWith(`${name} `))) ?? null;
// forewatt's CODES ON and REVIEWED BY cells, and what follows READY.
const codesOf = (f) => rowOf(f, 'forewatt')?.slice(18, 47).trimEnd() ?? null;
const reviewsOf = (f) => rowOf(f, 'forewatt')?.slice(47, 76).trimEnd() ?? null;
const endOf = (f) => rowOf(f, 'forewatt')?.slice(76).trim().replace(/^\d+\s+\d+\s*/, '') ?? null;
// The open menu's option lines, without its box.
const menuOf = (f) => { const a = f.findIndex((l) => l.includes('┌──')); return a < 0 ? [] : f.slice(a + 1, f.findIndex((l, i) => i > a && l.includes('└──'))).map((l) => l.replace(/^\s*│ ?/, '').replace(/\s*│\s*$/, '')); };
const isOpen = (f) => f.some((l) => l.includes('┌──'));
const saved = (f) => !f.includes('Saving…') && f.some((l) => l.startsWith('✓') || l.startsWith('Not saved:'));
const message = (f) => { const i = f.findIndex((l) => l.startsWith('✓')); return i < 0 ? null : [f[i], f[i + 1]]; };
const CHECKING = 'Checking which subscriptions are signed in…';
// view 6, with forewatt selected. A menu offers no login the account check has not answered for, so unless
// `settle` is false a menu is opened and closed first, once the check has answered.
async function usage(settle = true) {
  const u = open();
  await sleep(20);
  await u.press('6');
  await u.until((x) => x.some((l) => l.startsWith('  Read at') || l.startsWith('  No login')));
  for (let i = 0; i < 12 && !u.frame().find((l) => l.startsWith('›'))?.slice(2).startsWith('forewatt '); i++) await u.press(DOWN);
  if (settle) {
    await u.press('c');
    await u.until((x) => isOpen(x) && !x.some((l) => l.includes(CHECKING)));
    await u.press(ESC);
  }
  return u;
}

// ---- AC1: the repo table, a blank line under the subscriptions
let S = await usage();
let f = S.frame();
const head = f.findIndex((l) => /^ {2}REPO +CODES ON +REVIEWED BY +WORKERS +READY$/.test(l));
t('AC1 a repo table headed REPO, CODES ON, REVIEWED BY, WORKERS and READY', head >= 0, true);
t('AC1 a blank line separates it from the subscriptions', f[head - 1], '');
t('AC1 forewatt follows the default for coding', codesOf(f), 'default · #1 Claude Ultra ▾');
t('AC1 and for reviews, Codex', reviewsOf(f), 'default · #4 Codex ▾');
t('AC1 the old SET and RUNS ON columns are gone', f.some((l) => /RUNS ON|\bSET\b/.test(l)), false);

// ---- AC2: its CODES ON menu
await S.press('\r');
f = S.frame();
t('enter opens its CODES ON menu', isOpen(f), true);
t('AC2 the menu names the role and the repo', f.some((l) => l.includes('CODES ON for forewatt')), true);
t('AC2 it lists the default first, a pin to each signed-in subscription with its usage, then Add', menuOf(f).slice(1).map((l) => l.replace(/\s+/g, ' ').trim()).join(' | '),
  "1 This computer's default: #1 Claude Ultra ✓ | 2 Pin to #1 Claude Ultra 5h 31% · 7d 61% | 3 Pin to #2 Claude Max 5x 5h 58% · 7d 72% | 4 Pin to #3 Claude Pro no data | 5 Pin to #4 Codex no data | 6 Add a subscription…");
t('AC2 the repo\'s cell shows the menu open, ▴', codesOf(f), 'default · #1 Claude Ultra ▴');

// ---- AC3: 4 pins forewatt's coding to #3
await S.press('4');
f = await S.until(saved);
t('AC3 4: forewatt\'s coding is pinned to #3, its reviews unchanged', pinText(), 'claude spare | default');
t('AC3 the menu closes and the cell reads pinned', `${isOpen(f)} | ${codesOf(f)}`, 'false | pinned · #3 Claude Pro ▾');
t('AC3 the message says when new workers start and that running ones stay', message(f)?.join('\n'),
  '✓ forewatt is pinned to #3 Claude Pro. u undoes.\n  New workers start there from its next pass; its running workers stay where they are.');
t('AC3 a repo row selected after a save: the keys offer u', f.at(-1)?.trimEnd(), '↑↓ select · ←→ or 1–7 view · enter or c change coding · r change reviewer · a add · u undo · : command · ? help · q quit');

// ---- u puts it back on the default
await S.press('u');
f = await S.until((x) => !x.includes('Saving…') && x.some((l) => l.includes('again.')));
t('u: forewatt follows the default again', `${pinText()} | ${codesOf(f)}`, 'default | default | default · #1 Claude Ultra ▾');
t('u says so', f.includes('forewatt follows the default again.'), true);

// ---- AC4: r opens REVIEWED BY, ↓ enter pins the reviewer
await S.press('r');
f = S.frame();
t('AC4 r opens its REVIEWED BY menu, whose first option is the default', `${f.some((l) => l.includes('REVIEWED BY for forewatt'))} | ${menuOf(f)[1]?.replace(/\s+/g, ' ').trim()}`,
  "true | 1 This computer's default: #4 Codex ✓");
t('AC4 the reviewer can be Codex: it is offered', menuOf(f).some((l) => /Pin to #4 Codex/.test(l)), true);
await S.press(DOWN, DOWN, DOWN);
t('AC4 ↓ moves the choice down the options', menuOf(f).length > 0 && S.frame().some((l) => /│ › Pin to #3 Claude Pro/.test(l)), true);
await S.press('\r');
f = await S.until(saved);
t('AC4 enter: forewatt\'s reviewer is pinned to #3, its coding unchanged', pinText(), 'default | claude spare');
t('AC4 the cell reads pinned', reviewsOf(f), 'pinned · #3 Claude Pro ▾');
t('AC4 the message', message(f)?.join('\n'),
  '✓ forewatt\'s reviewer is pinned to #3 Claude Pro. u undoes.\n  New reviews start there from its next pass; reviews already running stay where they are.');

// ---- AC5: the coder and the reviewer one subscription: "same reviewer"
t('AC5 a coder that is not the reviewer has no same reviewer', endOf(f), '');
await S.press('c', '4');
f = await S.until((x) => !x.includes('Saving…') && x.some((l) => l.startsWith('✓ forewatt is pinned')));
t('AC5 coding and reviews both on #3: the row ends same reviewer', `${pinText()} | ${endOf(f)}`, 'claude spare | claude spare | same reviewer');

// ---- 1 puts a pinned role back on the default
await S.press('c');
t('the ✓ is on #3, not on the default', `${S.frame().some((l) => /│ 1 +This computer's default: #1 Claude Ultra *│/.test(l))} | ${S.frame().some((l) => /│ 4 +Pin to #3 Claude Pro ✓/.test(l))}`, 'true | true');
await S.press('1');
f = await S.until((x) => !x.includes('Saving…') && x.some((l) => l.startsWith('✓ forewatt follows')));
t('1: forewatt\'s coding follows the default', pinText(), 'default | claude spare');
t('its message', message(f)?.join('\n'),
  '✓ forewatt follows the default, #1 Claude Ultra. u undoes.\n  New workers start there from its next pass; its running workers stay where they are.');
t('and the row no longer ends same reviewer', endOf(f), '');

// ---- esc closes, the config unchanged
let before = configText(), wrote = writes;
await S.press('r');
await S.press(ESC);
f = S.frame();
t('esc closes the menu', isOpen(f), false);
t('and forewatt\'s config is unchanged', `${configText() === before} | ${writes - wrote} writes`, 'true | 0 writes');

// ---- the ✓ option closes it and writes nothing
await S.press('c', '1');
await sleep(300);
f = S.frame();
t('1 on the ✓ default closes the menu', isOpen(f), false);
t('and nothing is written', `${configText() === before} | ${writes - wrote} writes | ${f.includes('Saving…') || saved(f)}`, 'true | 0 writes | false');

// ---- a click on a role's cell opens its menu
const y = f.indexOf(rowOf(f, 'forewatt')) + 1;
await S.press(`\x1b[<0;${2 + 16 + 3};${y}M`);
f = S.frame();
t('a click on the CODES ON cell opens its menu under the row', `${f.some((l) => l.includes('CODES ON for forewatt'))} | ${f[y].includes('┌──')}`, 'true | true');
await S.press(ESC);
await S.press(`\x1b[<0;${2 + 16 + 29 + 3};${y}M`);
t('a click on the REVIEWED BY cell opens its menu', S.frame().some((l) => l.includes('REVIEWED BY for forewatt')), true);

// ---- a config that cannot be written: Not saved, the row unchanged
// The file and its folder read-only, so neither a write in place nor a rename over it can land.
chmodSync(env.DESK_SUBSCRIPTIONS, 0o444);
chmodSync(dirname(env.DESK_SUBSCRIPTIONS), 0o555);
await S.press('3');
f = await S.until(saved);
chmodSync(dirname(env.DESK_SUBSCRIPTIONS), 0o755);
chmodSync(env.DESK_SUBSCRIPTIONS, 0o644);
// The backup copied from the read-only file took its mode; the next save copies over it.
if (existsSync(`${env.DESK_SUBSCRIPTIONS}.bak`)) chmodSync(`${env.DESK_SUBSCRIPTIONS}.bak`, 0o644);
t('the message begins Not saved: with the reason', /^Not saved: \S/.test(f.find((l) => l.startsWith('Not saved:')) ?? ''), true);
t('and the row is unchanged', `${pinText()} | ${reviewsOf(f)}`, 'default | claude spare | pinned · #3 Claude Pro ▾');

// ---- a click beside the box, on an option's line, closes it and picks nothing
await S.press('c');
f = S.frame();
const line3 = f.findIndex((l) => /│ 3 +Pin to #2/.test(l)) + 1;
wrote = writes;
await S.press(`\x1b[<0;1;${line3}M`);
await sleep(300);
t('a click left of the box closes the menu and writes nothing', `${isOpen(S.frame())} | ${writes - wrote} writes | ${pinText()}`, 'false | 0 writes | default | claude spare');

// ---- DS-1304 AC6: desk codes on Codex, so a Codex subscription is offered for coding, and u undoes it
await S.press('c', '5');
f = await S.until((x) => !x.includes('Saving…') && x.some((l) => l.startsWith('✓ forewatt is pinned')));
t('DS-1304 AC6 5: forewatt\'s coding is pinned to #4 Codex, and u undoes', `${pinText()} | ${message(f)?.[0]}`, 'codex codexmain | claude spare | ✓ forewatt is pinned to #4 Codex. u undoes.');
await S.press('u');
f = await S.until((x) => !x.includes('Saving…') && x.some((l) => l.includes('again.')));
t('DS-1304 AC6 u: forewatt follows the default again', `${pinText()} | ${f.includes('forewatt follows the default again.')}`, 'default | claude spare | true');

// ---- Add a subscription… starts the add
await S.press('c', '6');
f = S.frame();
t('Add a subscription… closes the menu and asks which kind', `${isOpen(f)} | ${f.some((l) => l.includes('Which kind?'))}`, 'false | true');
await S.press(ESC);
S.done();

// ---- AC6: a signed-out subscription is not offered
claudeBin('spare');
S = await usage();
await S.press('c');
f = S.frame();
t('AC6 a signed-out subscription is not offered in a menu', `${menuOf(f).some((l) => /#3/.test(l))} | ${menuOf(f).some((l) => /Pin to #2/.test(l))}`, 'false | true');
await S.press(ESC, 'r');
t('AC6 nor in the reviewer menu', menuOf(S.frame()).some((l) => /#3/.test(l)), false);
S.done();

// ---- until the account check answers, no login is offered, and the menu says so
claudeBin('spare', true);
S = await usage(false);
await S.press('c');
f = S.frame();
t('AC6 before the check answers: no pin is offered and the footer says it is checking', `${menuOf(f).some((l) => /Pin to/.test(l))} | ${f.some((l) => l.includes(CHECKING))}`, 'false | true');
f = await S.until((x) => menuOf(x).some((l) => /Pin to #2/.test(l)));
t('AC6 once it has: the signed-in logins are offered, the signed-out one not, and the footer is clear', `${menuOf(f).some((l) => /Pin to #2/.test(l))} | ${menuOf(f).some((l) => /#3/.test(l))} | ${f.some((l) => l.includes(CHECKING))}`, 'true | false | false');
S.done();
claudeBin(null);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-q Usage pin checks passed');
process.exit(fails ? 1 : 0);
