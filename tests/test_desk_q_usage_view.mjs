// suite: desk-q Usage view (view 6: every subscription in one numbered table, with its plan, model, roles and windows)
// layer: L2
// desk-q's view 6 against a subscriptions file, each Claude login's .claude.json and probe log, each Codex
// login's session logs, each repo's Subscription row and a queue's usage hold, on a fixed clock, under
// a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT, DESK_LOCK_DIR and DESK_USAGE_DIR, with fake claude and
// codex binaries the account check calls. The c and r keys run desk-env subscription default, undo and
// remove desk-env's logins commands. Drawn at 126 columns under NO_COLOR. One check or more per
// acceptance criterion of DS-472, DS-623, DS-624, DS-1280, DS-1283 and DS-1770, and for DS-625's drawn
// states. A Vercel Token Pass row's credit comes from a local stand-in gateway; nothing reaches Vercel.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';
import { localDay } from '../desk/bin/machine.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-usage-view-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// A folder holding .signed-out is signed out; a Claude one signed in says the email its .claude.json records.
writeFileSync(join(T, 'bin', 'claude'), `#!/bin/sh
d="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ -f "$d/.signed-out" ]; then echo '{"loggedIn": false}'; exit 1; fi
echo '{"loggedIn": true}'
`, { mode: 0o755 });
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\nd="${CODEX_HOME:-$HOME/.codex}"\n[ -f "$d/.signed-out" ] && exit 1\necho "Logged in"\n', { mode: 0o755 });
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
// Each Claude account has a folder of its own, pinned to it (DS-528): ~/.claude is the person's own.
const PERSONAL = join(H, '.claude-logins', 'personal'), WORK = join(H, '.claude-logins', 'work'), SPARE = join(H, '.claude-logins', 'spare'), ALT = join(H, '.codex-logins', 'alt');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), PERSONAL, WORK, SPARE, join(H, '.codex'), ALT]) mkdirSync(d, { recursive: true });
// desk-q runs on the default's folder, as the pass does: a worker or a hold that names no login is on it.
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
// Each Claude login's account as its .claude.json records it; the default's is ~/.claude.json.
const account = (path, email, plan) => writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: plan } }));
account(join(PERSONAL, '.claude.json'), 'me@example.test', 'Ultra');
account(join(WORK, '.claude.json'), 'work@example.test', 'Max 5x');
account(join(SPARE, '.claude.json'), 'spare@example.test', 'Pro');

// Saturday 24 October 2026, 09:00 local.
const FIXED = new Date(2026, 9, 24, 9, 0).getTime();
const at = (d, h, m) => Math.round(new Date(2026, 9, d, h, m).getTime() / 1000);
const MIN = 60000;

// A repo's config, its Subscription row naming `sub` when given; null drops the repo.
function config(slug, sub = null) {
  const dir = join(env.DESK_CONFIG_ROOT, 'repos', slug);
  if (sub === false) return rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n| Autopilot worker concurrency | \`2 / 3\` | \`2 / 3\` |\n${sub ? `| Subscription | \`default\` | \`${sub}\` |\n` : ''}`);
}
// The repo with a queue, solo: its Subscription row naming `sub` when given, and `running` workers on
// the default (a worker with no login file runs on desk-q's own login, the default's folder).
// A running worker's login file, naming the default's folder.
function onDefault(slug, key) {
  const dir = join(H, '.desk-autopilot', slug, 'workers');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${key}.login.json`), JSON.stringify({ name: 'personal', config_dir: PERSONAL }));
}
function repo(hold = null, sub = null, running = 0) {
  const slug = 'acme__solo';
  config(slug, sub);
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  const tickets = { 'S-1': { key: 'S-1', state: 'triaged' } };
  for (let i = 0; i < running; i++) { tickets[`S-${i + 2}`] = { key: `S-${i + 2}`, state: 'running' }; onDefault(slug, `S-${i + 2}`); }
  writeFileSync(q, JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, tickets, ...(hold ? { usage_hold: hold } : {}) }));
}
// Rows as [tool, name, folder, rule]: each Claude row is written pinned to the account its folder is for.
const PINS = { personal: 'me@example.test', work: 'work@example.test', spare: 'spare@example.test' };
const pinOf = (r) => (r[0] === 'claude' ? PINS[r[2].split('/').at(-1)] ?? '-' : '-');
const subscriptions = (rows) => writeFileSync(env.DESK_SUBSCRIPTIONS,
  `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n${rows.map((r) => `| ${[...r.slice(0, 3), pinOf(r), r[3]].map((c) => `\`${c}\``).join(' | ')} |`).join('\n')}\n`);
const ROWS = [['claude', 'personal', '~/.claude-logins/personal', 'default'], ['claude', 'work', '~/.claude-logins/work', 'unused'],
  ['codex', 'codexmain', '~/.codex', 'default'], ['codex', 'alt', '~/.codex-logins/alt', 'unused']];
// ROWS with spare pinned, unused, as desk-q leaves the file once it has pinned the found folder. A section
// that resets the file to ROWS has the next open desk-q pin spare in the background, its write landing
// mid-section; resetting to PINNED leaves it nothing to pin.
const PINNED = [...ROWS.slice(0, 2), ['claude', 'spare', '~/.claude-logins/spare', 'unused'], ...ROWS.slice(2)];

// A Claude login's probe log holding one reading, written `ago` before FIXED.
function claudeReading(key, five, seven, ago = MIN) {
  const path = join(env.DESK_USAGE_DIR, key ? `probe.${key}.log` : 'probe.log');
  writeFileSync(path, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
    five_hour: { utilization: five[0], resetsAt: five[1] }, seven_day: { utilization: seven[0], resetsAt: seven[1] } } } })}\n`);
  utimesSync(path, (FIXED - ago) / 1000, (FIXED - ago) / 1000);
}
claudeReading('personal', [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
claudeReading('work', [0.58, at(24, 13, 20)], [0.72, at(26, 9, 0)]);
claudeReading('spare', [0.0, at(24, 15, 0)], [0.18, at(29, 22, 0)], 30 * MIN);

// A Codex login's session log holding one token_count event; a window given as null is one the plan lacks.
function codexReading(dir, five, seven, plan = 'pro') {
  const logs = join(dir, 'sessions', '2026', '10', '24');
  rmSync(join(dir, 'sessions'), { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const w = (x, minutes) => (x ? { used_percent: x[0], window_minutes: minutes, resets_at: x[1] } : null);
  writeFileSync(join(logs, 'rollout-1.jsonl'), `${JSON.stringify({ timestamp: new Date(FIXED - 10 * MIN).toISOString(), type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary: five ? w(five, 300) : w(seven, 10080), secondary: five ? w(seven, 10080) : null, plan_type: plan } } })}\n`);
}
codexReading(join(H, '.codex'), [16, at(24, 16, 40)], [27, at(26, 9, 0)]);
codexReading(ALT, [0, at(24, 12, 0)], [9, at(30, 18, 0)], 'plus');

const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const DOWN = '\x1b[B';

// desk-q open at `columns` (126: the subscriptions' table is 125 wide) under NO_COLOR (in colour with `color`), its account check and keys
// running desk-env for real. `raw` is the frame with its colours.
function open(start = { kind: 'overview', all: false }, columns = 126, color = false) {
  if (color) delete process.env.NO_COLOR; else process.env.NO_COLOR = '1';
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  // With `noCopy` set, the system's copier runs on Linux with no clipboard program and no terminal.
  const copied = [], at = { noCopy: false };
  const missing = () => { throw Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }); };
  const ui = Q.interactive({ input, output, start, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 600000, probeWith: async () => ({ ran: true }),
    copier: (s) => (at.noCopy ? Q.systemCopier(s, null, { plat: 'linux', wsl: false, run: missing }) : copied.push(s)) });
  const raw = () => output.buf.split('\x1b[H').at(-1).split('\r\n');
  const frame = () => raw().map((l) => plain(l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, '')));
  const press = async (k) => { input.write(k); await sleep(20); };
  // Until `pred` holds of the frame, or 10 seconds.
  const until = async (pred) => { for (let i = 0; i < 500 && !pred(frame()); i++) await sleep(20); return frame(); };
  // The selection moved down (or by `key`) onto the row starting `name`.
  const pick = async (name, key = DOWN) => { for (let i = 0; i < 10 && !named(frame().find((l) => l.startsWith('›')) ?? '', name); i++) await press(key); };
  return { ui, frame, raw, press, until, pick, copied, noCopy: (why) => { at.noCopy = why; }, done() { ui.finish(0); delete process.env.NO_COLOR; } };
}
// Usage open on its first frame after the account check.
async function usage(start, columns, color) {
  const u = open(start, columns, color);
  await sleep(20);
  await u.press('6');
  await u.until((x) => x.some((l) => l.startsWith('  Read at') || l.startsWith('  No login')));
  await sleep(150);
  return u;
}
// A line naming `name` first: a repo row's name is 2 columns in, a subscription row's 5, after its number.
const named = (l, name) => l.slice(2).startsWith(`${name} `) || /^. [ \d]{3}/.test(l) && l.slice(5).startsWith(`${name} `);
const rowOf = (f, name) => f.find((l) => named(l, name)) ?? null;
// A subscription row as board 1 lays it out at full width, every column left-aligned: a 2-column lead,
// then # 3, SUBSCRIPTION 25, PLAN 14, MODEL 15, CODING 10, REVIEWS 10, 5 HOUR 12, 7 DAY 15, MONTH 12 and
// WORKERS 7. `d7` null makes `h5` one cell across the windows and WORKERS (a row desk won't use).
const cellPad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length));
const row = (sel, n, name, plan, model, coding, reviews, h5, d7 = null, mo = 'n/a', w = '') => `${sel ? '›' : ' '} ${cellPad(n, 3)}${cellPad(name, 25)}${cellPad(plan, 14)}${cellPad(model, 15)}`
  + `${cellPad(coding, 10)}${cellPad(reviews, 10)}${d7 == null ? cellPad(h5, 46) : cellPad(h5, 12) + cellPad(d7, 15) + cellPad(mo, 12) + cellPad(w, 7)}`;
const HEAD = `  ${cellPad('#', 3)}${cellPad('SUBSCRIPTION', 25)}${cellPad('PLAN', 14)}${cellPad('MODEL', 15)}${cellPad('CODING', 10)}${cellPad('REVIEWS', 10)}${cellPad('5 HOUR', 12)}${cellPad('7 DAY', 15)}${cellPad('MONTH', 12)}WORKERS`;
// A row's CODING and REVIEWS cells.
const useOf = (f, name) => rowOf(f, name)?.slice(59, 69).trimEnd() ?? null;
const reviewsOf = (f, name) => rowOf(f, name)?.slice(69, 79).trimEnd() ?? null;
// The message line(s) desk-q shows after a key, joined.
const said = (f) => f.join('\n').replace(/\s+/g, ' ');
// The footer line, which can wrap onto the next (never onto the keys line under it).
const footer = (f, start) => { const i = f.findIndex((l) => l.startsWith(start)); return i < 0 ? null : f[i].length >= 100 && i + 1 < f.length - 1 && !/^(move|act) {2}/.test(f[i + 1]) ? `${f[i]} ${f[i + 1]}` : f[i]; };
const checked = (f) => !f.includes('Saving…');
const subsText = () => readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
const ruleIn = (tool, name) => (new RegExp(`^\\| \`${tool}\` \\| \`${name}\` \\| [^|]+ \\| [^|]+ \\| \`([^\`]+)\` \\|$`, 'm').exec(subsText()) ?? [])[1];
const deskEnv = (...args) => spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), 'logins', ...args], { encoding: 'utf8', env: process.env });

// solo and api follow the default, web is pinned to work; two workers run on the default.
repo(null, null, 2);
config('acme__api');
config('acme__web', 'work@example.test');
subscriptions(ROWS);

// ---- DS-472 AC1: 6 opens Usage
let S = open();
await sleep(20);
await S.press('6');
let f = S.frame();
t('DS-472 AC1 6 opens the Usage view, its tab highlighted', `${f[0].replace(/ · \d\d:\d\d$/, '')} | ${f[1]}`, "desk-q | 1 Queue  2 Timeline  3 By day  4 Epics  5 Costs  6 Usage  7 What's new");
S.done();

// ---- AC1, AC3, AC8, AC12, AC14: the tables, the headline and the keys
S = await usage();
// spare, found under ~/.claude-logins, is shown once desk-q has pinned it to its account (DS-533 AC19).
f = await S.until((x) => !!rowOf(x, 'spare@example.test'));
// Its pin is desk-env run in the background, which outlives this screen: wait for it to reach the file,
// or it lands in a later section and changes the file and the rows under it.
await S.until(() => ruleIn('claude', 'spare') === 'unused');
// Pinned, spare is listed last in the file, so it is numbered 5: open the view again on that file.
S.done();
S = await usage();
f = S.frame();
t('DS-1280 AC1 one table with the columns # · SUBSCRIPTION · PLAN · MODEL · CODING · REVIEWS · 5 HOUR · 7 DAY · MONTH · WORKERS', f.includes(HEAD), true);
t('DS-1280 AC1 there is no second subscription table', f.some((l) => /^ {2}(CODEX|SUBSCRIPTION) /.test(l)), false);
t('DS-1280 AC1 one row per subscription, numbered as desk-env subscription list numbers them',
  // As a worker reads it, so the read moves no Subscription row into a Repos table.
  JSON.parse(spawnSync(process.execPath, [join(BIN, 'desk-env.mjs'), 'subscription', 'list', '--json'], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_WORKER: '1' } }).stdout).subscriptions
    .map((s) => `${s.n} ${(rowOf(f, s.account ?? s.name) ?? '').slice(2, 5).trim()}`).join(', '), '1 1, 2 2, 3 3, 4 4, 5 5');
t('DS-1280 AC2 AC3 AC4 the coding default: Claude Ultra, MODEL n/a, ◉ all, each window its use then its reset, no month, its 2 workers', rowOf(f, 'me@example.test'),
  row(1, '1', 'me@example.test', 'Claude Ultra', 'n/a', '◉ all', '○', '31% 14:05', '61% Tue 06:00', 'n/a', '2'));
t('DS-1280 AC3 a subscription one repo is pinned to reads ● 1 repo', rowOf(f, 'work@example.test'),
  row(0, '2', 'work@example.test', 'Claude Max 5x', 'n/a', '● 1 repo', '○', '58% 13:20', '72% Mon 09:00'));
t('DS-1280 AC3 a subscription no repo runs on reads ○', rowOf(f, 'spare@example.test'),
  row(0, '5', 'spare@example.test', 'Claude Pro', 'n/a', '○', '○', '0% 15:00', '18% Thu 22:00'));
t('DS-1280 AC2 AC3 the reviews default reads Codex and ◉ all under REVIEWS', rowOf(f, 'codexmain'), row(0, '3', 'codexmain', 'Codex', 'n/a', '○', '◉ all', '16% 16:40', '27% Mon 09:00'));
t('DS-1280 AC3 the other Codex login reads ○ in both', rowOf(f, 'alt'), row(0, '4', 'alt', 'Codex', 'n/a', '○', '○', '0% 12:00', '9% Fri 18:00'));
t('DS-1280 AC4 no cell draws a bar', f.some((l) => /[█·]{3}/.test(l)), false);
t('DS-1280 the headline names what codes and what reviews', f[3], 'Coding uses #1 Claude Ultra (me@example.test). Reviews use #3 Codex (codexmain). Press c or r on a row to change either.');
t('DS-1280 a subscription row selected: the keys offer c, r, a, x, : and q', f.at(-1), '↑↓ select · ←→ or 1–7 view · c use for coding · r use for reviews · o order · a add · x remove · : command · ? help · q quit');
const rotation = /in rotation|standby|○ standby|◌ off|new workers start on the one with most room|d make default/;
t('AC14 no rotation rule, legend, standby or d key appears', f.some((l) => rotation.test(l)), false);
S.done();
// DS-1280 AC10: at 80 columns no line wraps; the table's rows are cut with … instead.
S = await usage(undefined, 80);
f = S.frame();
t('DS-1280 AC10 at 80 columns no line is wider than the terminal', f.filter((l) => l.length > 80).length, 0);
// SUBSCRIPTION is cut to 14 columns there, so the row is found by its number.
const first = f.find((l) => /^. 1  /.test(l)) ?? '';
t('DS-1280 AC10 SUBSCRIPTION and MODEL narrow first, each cut with …', `${first.slice(5, 19)}|${first.slice(33, 42)}`, 'me@example.t… |n/a      ');
t('DS-1280 AC10 and a row still too wide is cut with …', `${first.length} ${first.endsWith('…')}`, '80 true');
t('DS-1280 AC10 the keys go on lines of their own, breaking between keys: the move line', f.at(-3), 'move  ↑↓ select · ←→ or 1–7 view');
t('DS-1280 AC10 the act line', f.at(-2), 'act   c use for coding · r use for reviews · o order · a add · x remove');
t('DS-1280 AC10 and the act line\'s last keys under it', f.at(-1), '      : command · ? help · q quit');
S.done();

// ---- DS-624 AC1-AC6: the repo table, on four more repos
// A repo's queue with `running` workers and `ready` tickets ready to start.
function batch(slug, running, ready) {
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  const tickets = {};
  for (let i = 0; i < running; i++) { tickets[`R-${i}`] = { key: `R-${i}`, state: 'running' }; onDefault(slug, `R-${i}`); }
  for (let i = 0; i < ready; i++) tickets[`T-${i}`] = { key: `T-${i}`, state: 'triaged' };
  writeFileSync(q, JSON.stringify({ version: 1, concurrency: 20, tickets }));
}
const FOUR = ['acme__voicepa', 'acme__pr-ninja', 'acme__idle', 'acme__elsewhere'];
config('acme__voicepa', 'work@example.test');
batch('acme__voicepa', 1, 2);
config('acme__pr-ninja');
batch('acme__pr-ninja', 2, 8);
config('acme__idle');
config('acme__elsewhere', 'stranger@example.test');
// A repo row as the canvas lays it out: REPO 16, CODES ON 29, REVIEWED BY 29, then WORKERS 9 and READY 8 on the right.
const repoLine = (sel, name, codes, reviews, w, r) => `${sel ? '›' : ' '} ${cellPad(name, 16)}${cellPad(codes, 29)}${cellPad(reviews, 29)}${w.padStart(9)}${r.padStart(8)}`;
S = await usage();
f = S.frame();
const REPO_HEAD = `  ${cellPad('REPO', 16)}${cellPad('CODES ON', 29)}${cellPad('REVIEWED BY', 29)}${'WORKERS'.padStart(9)}${'READY'.padStart(8)}`;
t('DS-1282 AC1 a repo table has the columns REPO, CODES ON, REVIEWED BY, WORKERS and READY', f.includes(REPO_HEAD), true);
t('DS-1282 AC1 a blank line separates it from the subscriptions', f[f.indexOf(REPO_HEAD) - 1], '');
t('DS-624 AC1 it comes after the subscription table', f.indexOf(REPO_HEAD) > f.indexOf(rowOf(f, 'spare@example.test')) && f.indexOf(rowOf(f, 'spare@example.test')) > 0, true);
t('DS-1282 AC1 a pinned repo reads pinned · its subscription ▾, 1 worker and 2 ready', rowOf(f, 'voicepa'), repoLine(0, 'voicepa', 'pinned · #2 Claude Max 5x ▾', 'default · #3 Codex ▾', '1', '2'));
t('DS-1282 AC1 a repo on the defaults reads default · each ▾, 2 workers and 8 ready', rowOf(f, 'pr-ninja'), repoLine(0, 'pr-ninja', 'default · #1 Claude Ultra ▾', 'default · #3 Codex ▾', '2', '8'));
t('DS-624 AC2 a repo with no batch reads 0 workers and 0 ready', rowOf(f, 'idle'), repoLine(0, 'idle', 'default · #1 Claude Ultra ▾', 'default · #3 Codex ▾', '0', '0'));
t('DS-624 AC6 a row naming an email that is no subscription here shows it, pinned', rowOf(f, 'elsewhere'), repoLine(0, 'elsewhere', 'pinned · stranger@example… ▾', 'default · #3 Codex ▾', '0', '0'));
// AC4, AC5: ↓ from the last subscription row (spare, #5) selects the first repo row, and ↑ comes back.
await S.pick('spare@example.test');
await S.press(DOWN);
f = S.frame();
t('DS-624 AC4 ↓ on the last subscription row selects the first repo row', f[f.indexOf(REPO_HEAD) + 1].startsWith('› '), true);
await S.press('\x1b[A');
t('DS-624 AC5 ↑ on the first repo row selects the last subscription row', rowOf(S.frame(), 'spare@example.test').startsWith('› '), true);

// ---- DS-625 AC13, AC15, AC1, AC2, AC3: a repo row's keys, the hint under the table, and its dropdown
const HINT = '  Select a repo and press c or enter to change what it codes on, r for its reviewer, or click either.';
f = S.frame();
t('DS-625 AC15 a grey line under the repo table says how to change a repo\'s subscription', f[f.indexOf(rowOf(f, 'web')) + 1], HINT);
await S.pick('pr-ninja');
t('DS-1282 AC13 a repo row selected with nothing to undo: the keys offer enter or c, r, a, :, ? and q', S.frame().at(-1),
  '↑↓ select · ←→ or 1–7 view · enter or c change coding · r change reviewer · o order · a add · : command · ? help · q quit');
await S.press('\r');
// A menu offers no login the account check has not answered for yet.
f = await S.until((x) => !x.some((l) => l.includes('Checking which subscriptions are signed in')));
// The menu as the canvas lays it out: 18 columns in, a 68-wide box, its heading, then number 2, name 45 and the usage.
const IN = ' '.repeat(18);
const edge = (l, r) => `${IN}${l}${'─'.repeat(68)}${r}`;
const opt = (n, name, rest) => `${IN}│ ${cellPad(n, 2)}${cellPad(name, 45)}${cellPad(rest, 19)} │`;
const sub = (h5, d7) => `5h ${h5} · 7d ${d7}`;
const ri = f.indexOf(rowOf(f, 'pr-ninja'));
// Codex subscriptions are offered for coding too, since desk codes on Codex (DS-1304 AC6).
t('DS-1282 AC2 enter opens its CODES ON menu under the row, its arrow ▴', f.slice(ri, ri + 12).join('\n'), [
  repoLine(1, 'pr-ninja', 'default · #1 Claude Ultra ▴', 'default · #3 Codex ▾', '2', '8'),
  edge('┌', '┐'),
  `${IN}│ ${cellPad('CODES ON for pr-ninja', 66)} │`,
  opt('1', "This computer's default: #1 Claude Ultra ✓", ''),
  opt('2', 'Pin to #1 Claude Ultra', sub('31%', '61%')),
  opt('3', 'Pin to #2 Claude Max 5x', sub('58%', '72%')),
  opt('4', 'Pin to #3 Codex', sub('16%', '27%')),
  opt('5', 'Pin to #4 Codex', sub('0%', '9%')),
  opt('6', 'Pin to #5 Claude Pro', sub('0%', '18%')),
  opt('7', 'Add a subscription…', ''),
  edge('└', '┘'),
  `${IN} ✓ now · 1-7 or ↑↓ enter choose · esc close`].join('\n'));
t('DS-625 AC2 the keys while it is open', f.at(-1), '↑↓ choose · ←→ view · 1-7 pick · enter save · esc close · q quit');
t('DS-625 AC15 the hint gives way to the open dropdown', f.includes(HINT), false);
// A lone esc reaches the keys once readline's escape timeout has passed.
await S.press('\x1b');
await sleep(700);
t('DS-625 esc closes the dropdown', S.frame().includes(edge('┌', '┐')), false);
await S.pick('voicepa');
await S.press('\r');
f = await S.until((x) => !x.some((l) => l.includes('Checking which subscriptions are signed in')));
t('DS-625 AC3 a pinned repo\'s menu: ✓ on its subscription, not on the default', `${f.includes(opt('1', "This computer's default: #1 Claude Ultra", ''))} | ${f.includes(opt('3', 'Pin to #2 Claude Max 5x ✓', sub('58%', '72%')))}`, 'true | true');
S.done();
// AC2 where the keys go on two lines, the act line reads as the canvas has it.
S = await usage(undefined, 60);
await S.pick('pr-ninja');
await S.press('\r');
f = S.frame();
t('DS-625 AC2 the act line, where the keys wrap', f.at(-1), 'act   1-7 pick · enter save · esc close · q quit');
t('DS-625 AC2 and the move line above it', f.at(-2), 'move  ↑↓ choose · ←→ view');
S.done();
// AC3: with work the default, every repo on the default runs on work.
deskEnv('default', 'claude', 'work');
S = await usage();
f = S.frame();
t('DS-624 AC3 the default changed: each default row codes on the new default', `${rowOf(f, 'pr-ninja')} | ${rowOf(f, 'idle')}`,
  `${repoLine(0, 'pr-ninja', 'default · #2 Claude Max 5x ▾', 'default · #3 Codex ▾', '2', '8')} | ${repoLine(0, 'idle', 'default · #2 Claude Max 5x ▾', 'default · #3 Codex ▾', '0', '0')}`);
S.done();
subscriptions(PINNED);
for (const slug of FOUR) { config(slug, false); rmSync(join(env.DESK_HOME, 'repos', slug), { recursive: true, force: true }); }

// ---- AC2: two repos pinned to one subscription
config('acme__site', 'work@example.test');
S = await usage();
t('AC2 two repos pinned: ● 2 repos', useOf(S.frame(), 'work@example.test'), '● 2 repos');
S.done();
config('acme__site', false);

// ---- AC18, AC7, AC9, AC10: space changes nothing, c on the coding default changes nothing, x is refused
S = await usage();
let before = subsText();
await S.press(' ');
await sleep(200);
t('AC18 space on a subscription row changes no rule and leaves the file as it was', subsText(), before);
await S.press('c');
await sleep(200);
t('DS-1280 c on the coding default leaves the subscriptions file unchanged', subsText(), before);
t('DS-1280 and says it already codes', S.frame().includes('Coding already uses #1 Claude Ultra (me@example.test).'), true);
await S.press('r');
f = await S.until((x) => checked(x) && x.some((l) => l.startsWith('✓')));
t('DS-1279 AC4 r on a Claude subscription makes it the reviews default, with no coding worker counts',
  `${subsText() === before} ${said(f).includes('✓ Reviews now use #1 Claude Ultra (me@example.test). u undoes.')}`, 'false true');
t('DS-1279 AC4 the headline names the Claude reviewer', f[3].startsWith('Coding uses #1 Claude Ultra (me@example.test). Reviews use #1 Claude Ultra (me@example.test).'), true);
await S.press('u');
f = await S.until((x) => checked(x) && x.some((l) => l.includes('again.')));
t('DS-1279 AC4 u: Codex reviews again, the Reviews table gone', `${subsText().includes('## Reviews')} ${said(f).includes('Reviews use #4 Codex (codexmain) again.')} ${f[3].includes('Reviews use #4 Codex (codexmain).')}`, 'false true true');
// The write gave the file its header: put the fixture back as it was for the byte checks below.
subscriptions(PINNED);
await sleep(200);
await S.press('x');
await sleep(200);
t('AC9 x on the default does not remove it', subsText(), before);
t('AC9 and the message says to choose another for coding first', S.frame().includes('me@example.test is the coding default. Choose another for coding with c first.'), true);
await S.pick('work@example.test');
await S.press('x');
await sleep(200);
t('AC10 x on a subscription a repo is pinned to does not remove it', subsText(), before);
t('AC10 and the message names the repo to move first', S.frame().includes('work@example.test runs web. Move web to another subscription first.'), true);

// ---- DS-1280 AC6: c makes the selected subscription the coding default at once, and u undoes
await S.press('c');
f = await S.until((x) => checked(x) && x.some((l) => l.startsWith('✓')));
t('DS-1280 AC6 c: work is the default in the file, the old default unused', `${ruleIn('claude', 'work')} ${ruleIn('claude', 'personal')}`, 'default unused');
t('DS-1280 AC6 the line names it, the workers started on it and those finishing on the old one, and u undoes', said(f).includes(
  '✓ Coding now uses #2 Claude Max 5x (work@example.test). 0 workers started on it; 2 are finishing on #1 Claude Ultra (me@example.test). u undoes.'), true);
t('DS-1280 AC6 no confirmation was asked: the view shows work coding for all', `${useOf(f, 'work@example.test')} | ${useOf(f, 'me@example.test')}`, '◉ all | ○');
t('DS-1280 AC6 the headline names the new coding default', f[3], 'Coding uses #2 Claude Max 5x (work@example.test). Reviews use #4 Codex (codexmain). Press c or r on a row to change either.');
t('DS-1280 AC6 the keys offer u', f.at(-1), 'act   c use for coding · r use for reviews · o order · a add · x remove · u undo · : command · ? help · q quit');
await S.press('u');
f = await S.until((x) => checked(x) && x.some((l) => l.includes('again.')));
t('DS-1280 AC6 u: the old default codes again in the file', `${ruleIn('claude', 'personal')} ${ruleIn('claude', 'work')}`, 'default unused');
t('DS-1280 AC6 and in view 6', `${useOf(f, 'me@example.test')} | ${useOf(f, 'work@example.test')}`, '◉ all | ● 1 repo');
t('DS-1280 AC6 the message says so', said(f).includes('Coding uses #1 Claude Ultra (me@example.test) again.'), true);
await S.press('u');
t('u with nothing to undo says so', S.frame().includes('Nothing to undo.'), true);

// ---- DS-1280 AC7: r on a Codex login makes it the reviews default, coding unchanged; c on it is refused
await S.pick('alt');
before = subsText();
await S.press('c');
f = await S.until((x) => checked(x) && x.some((l) => l.startsWith('✓')));
t('DS-1304 AC6 c on a Codex subscription makes it the coding default, in the Coding table, the Claude default kept',
  `${subsText().includes('| Coding default |\n|---|\n| `codex alt` |')} ${ruleIn('claude', 'personal')} ${said(f).includes('✓ Coding now uses #5 Codex (alt).')}`, 'true default true');
await S.press('u');
f = await S.until((x) => checked(x) && x.some((l) => l.includes('again.')));
t('DS-1304 AC6 u: the Claude default codes again, the Coding table gone', `${subsText().includes('## Coding')} ${said(f).includes('Coding uses #1 Claude Ultra (me@example.test) again.')}`, 'false true');
subscriptions(PINNED);
await sleep(200);
before = subsText();
await S.press('r');
f = await S.until((x) => checked(x) && x.some((l) => l.startsWith('✓')));
t('DS-1280 AC7 r on codex alt makes it the reviews default, the coding default unchanged',
  `${ruleIn('codex', 'alt')} ${ruleIn('codex', 'codexmain')} ${ruleIn('claude', 'personal')}`, 'default unused default');
t('DS-1280 AC7 the same kind of line names it, with no worker counts as desk keeps none for Codex', said(f).includes('✓ Reviews now use #5 Codex (alt). u undoes.'), true);
t('DS-1280 AC7 and the view shows it', `${reviewsOf(f, 'alt')} | ${reviewsOf(f, 'codexmain')} | ${useOf(f, 'me@example.test')}`, '◉ all | ○ | ◉ all');
S.done();
// spare pinned to its account (DS-528), as desk-q pins a found folder.
subscriptions(PINNED);

// ---- DS-472 AC10, AC11, AC15: a signed-out login says so, the headline too, and y copies its sign-in command
writeFileSync(join(SPARE, '.signed-out'), '');
const O = open({ kind: 'overview', all: false });
await sleep(20);
await O.press('6');
f = await O.until((x) => x.some((l) => l.includes('◆ signed out')));
// A pinned account (DS-533): PLAN — as its folder's may be another account's.
t('DS-472 AC10 DS-533 AC6 DS-1280 AC8 a signed-out account says it is signed out and desk will not use it', rowOf(f, 'spare@example.test'),
  row(0, '3', 'spare@example.test', '—', 'n/a', '○', '○', '◆ signed out: desk won\'t use it'));
t('DS-1280 the headline still says what codes and reviews: the note names the signed-out one', f[3], 'Coding uses #1 Claude Ultra (me@example.test). Reviews use #4 Codex (codexmain). Press c or r on a row to change either.');
t('DS-472 AC10 DS-533 AC7 a note says how to sign it in', f.join(' ').replace(/\s+/g, ' ').includes('◆ sign in spare@example.test isn\'t signed in for desk yet. In another terminal, run CLAUDE_CONFIG_DIR=~/.claude-logins/spare claude, then type /login and sign in to spare@example.test. Press y to copy the command.'), true);
await O.pick('spare@example.test');
t('DS-472 AC11 with it selected, the keys offer y', O.frame().at(-1).includes('y copy command'), true);
await O.press('c');
await sleep(200);
t('DS-1280 AC8 c on a signed-out login says why it can\'t be chosen, the file unchanged', `${ruleIn('claude', 'personal')} ${said(O.frame()).includes(
  "#3 Claude Pro (spare@example.test) can't be chosen for coding: desk won't use it until it is signed in again. y copies the command that signs it in.")}`, 'default true');
await O.press('y');
t('DS-472 AC11 y copies its sign-in command to the clipboard', O.copied.join('\n'), 'CLAUDE_CONFIG_DIR=~/.claude-logins/spare claude');
t('DS-472 AC11 and the footer says so', footer(O.frame(), 'Copied'), 'Copied the sign-in command: CLAUDE_CONFIG_DIR=~/.claude-logins/spare claude. Run it in another terminal, then /login.');
O.noCopy(true);
await O.press('y');
{
  const want = 'Could not copy the sign-in command (no clipboard command (wl-copy, xclip) worked). Run it in another terminal: CLAUDE_CONFIG_DIR=~/.claude-logins/spare claude';
  const got = O.frame().join(' ').replace(/\s+/g, ' ');
  t('DS-1492 AC5 y with no clipboard program says it could not copy, and gives the command', got.slice(got.indexOf('Could not copy'), got.indexOf('Could not copy') + want.length), want);
}
O.noCopy(null);
await O.pick('codexmain');
await O.press('y');
t('y on a signed-in login copies nothing and says why', `${O.copied.length} ${O.frame().some((l) => l.startsWith('codexmain is signed in, so there is no sign-in command to copy.'))}`, '1 true');
rmSync(join(SPARE, '.signed-out'));

// ---- DS-472 AC9, AC17: x removes an unused login, leaving its folder and sign-in
await O.pick('spare@example.test', '\x1b[A');
t('x acts on the selected login', O.frame().find((l) => l.startsWith('›'))?.slice(5, 23), 'spare@example.test');
await O.press('x');
f = O.frame();
t('DS-1281 AC6 x asks first, naming the login', `${f.at(-1).includes('spare@example.test')} ${f.at(-1).endsWith("from this computer's subscriptions?  y / n")}`, 'true true');
await O.press('y');
f = await O.until(checked);
t('DS-472 AC9 x removes the login, and the footer says its folder and sign-in stay', footer(f, 'spare@example.test is removed'),
  'spare@example.test is removed from the rules for this computer. Its folder and sign-in are left as they are. u undoes.');
t('DS-472 AC9 its folder and sign-in are left as they are', `${existsSync(SPARE)} ${existsSync(join(SPARE, '.claude.json'))}`, 'true true');
const spareRemoved = `| \`claude\` | \`spare\` | \`~/.claude-logins/spare\` | \`${localDay()}\` |`;
t('DS-472 AC9 #1489 AC3 the file names it as removed, today', subsText().split('\n').includes(spareRemoved), true);
t('DS-472 AC9 the view no longer lists it', rowOf(f, 'spare@example.test'), null);
const check17 = JSON.parse(deskEnv('check', '--json').stdout);
t('DS-472 AC17 the next account check does not list it again', check17.logins.some((l) => l.name === 'spare'), false);
await O.press('u');
f = await O.until((x) => checked(x) && x.some((l) => l.includes('is back')));
t('u after x lists it again, unused', `${ruleIn('claude', 'spare')} ${subsText().split('\n').includes(spareRemoved)}`, 'unused false');
t('and the view shows it unused', useOf(f, 'spare@example.test'), '○');
O.done();
// A worker's deny rules match on the command's start, and --batch may come first; desk-env refuses it too.
for (const argv of [['logins', 'set', 'claude', 'spare', 'off'], ['--batch', 'x', 'logins', 'set', 'claude', 'spare', 'off'], ['--batch', 'x', 'logins', 'remove', 'claude', 'spare'],
  ['--batch', 'x', 'logins', 'default', 'claude', 'spare'], ['--batch=x', 'machine', 'set', 'k', 'v'], ['costs', '--batch', 'x', 'write']]) {
  const was = existsSync(env.DESK_SUBSCRIPTIONS) ? readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8') : null;
  const r = spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), ...argv], { encoding: 'utf8', env: { ...process.env, DESK_AUTOPILOT_WORKER: '1' } });
  t(`a worker's desk-env ${argv.join(' ')} is refused`, r.status === 4 && /refused in an autopilot worker/.test(r.stderr) && (existsSync(env.DESK_SUBSCRIPTIONS) ? readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8') : null) === was, true);
}
t('desk-env logins remove refuses the default login', deskEnv('remove', 'claude', 'personal').stderr.trim().startsWith('logins: claude personal is'), true);
// The set u runs after x puts a removed login back in its own folder, though its name is not its folder's.
subscriptions([['claude', 'spare', '~/.claude-logins/spare', 'default'], ['claude', 'office', '~/.claude-logins/work', 'unused'], ROWS[2]]);
deskEnv('remove', 'claude', 'office');
const back = deskEnv('set', 'claude', 'office', 'unused');
t('u after x on a login named apart from its folder puts back that folder', `${back.status} ${/^\| `claude` \| `office` \| `~\/.claude-logins\/work` \| `[^`]+` \| `unused` \|$/m.test(subsText())} ${/^## Removed/m.test(subsText())}`, '0 true false');

// ---- AC4: the default at its 5-hour limit still reads default, its 5H bar at 100% with the reset time
subscriptions(PINNED);
repo({ since: new Date(FIXED - 20 * MIN).toISOString(), type: 'five_hour', resets_at: at(24, 14, 5), preflight: 'S-1', paused: [], login_dir: PERSONAL });
claudeReading('personal', [1, at(24, 14, 5)], [0.66, at(27, 6, 0)]);
const B = await usage();
t('AC4 the default at its limit reads ◉ all, its 5 HOUR at 100% with the reset', rowOf(B.frame(), 'me@example.test'),
  row(1, '1', 'me@example.test', 'Claude Ultra', 'n/a', '◉ all', '○', '100% 14:05', '66% Tue 06:00'));
// DS-792: a listing scoped to another repo, which loads solo only lightly, still reads solo's hold on the default.
config('acme__other792');
batch('acme__other792', 0, 1);
const limit792 = (word) => JSON.stringify(Q.usageOf(Q.loadRepos(FIXED, word), FIXED).logins?.claude?.limit ?? null);
t('DS-792 AC2 a listing scoped to another repo reads solo\'s usage hold as the unscoped listing does',
  `${limit792(null) !== 'null'} ${limit792('other792') === limit792(null)}`, 'true true');
config('acme__other792', false);
rmSync(join(env.DESK_HOME, 'repos', 'acme__other792'), { recursive: true, force: true });
B.done();
repo();
claudeReading('personal', [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);

// ---- At a subscription's limit, which repos wait, how many tickets are ready and when they start
// A login's probe log holding the rejection a real worker recorded at its limit (usage-limit-five-hour.json),
// its limit `type` and both windows as given.
const LIMIT_EVENT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'usage-limit-five-hour.json'), 'utf8');
function limitReading(key, type, five, seven) {
  const ev = JSON.parse(LIMIT_EVENT);
  const info = ev.rate_limit_info;
  info.rateLimitType = type;
  info.resetsAt = (type === 'five_hour' ? five : seven)[1];
  info.unifiedWindows = { five_hour: { utilization: five[0], resetsAt: five[1] }, seven_day: { utilization: seven[0], resetsAt: seven[1] } };
  const path = join(env.DESK_USAGE_DIR, key ? `probe.${key}.log` : 'probe.log');
  writeFileSync(path, `${JSON.stringify(ev)}\n`);
  utimesSync(path, (FIXED - MIN) / 1000, (FIXED - MIN) / 1000);
}
const WAIT_LAST = '  Repos pinned elsewhere keep running. Nothing moves to another subscription on its own.';
const KEYS_SUB = '↑↓ select · ←→ or 1–7 view · c use for coding · r use for reviews · o order · a add · x remove · : command · ? help · q quit';
const USUAL = 'Coding uses #1 Claude Ultra (me@example.test). Reviews use #4 Codex (codexmain). Press c or r on a row to change either.';
const KEYS_REPO = '↑↓ select · ←→ or 1–7 view · enter or c change coding · r change reviewer · o order · a add · : command · ? help · q quit';
// pr-ninja (8 ready) and forewatt (3 ready) follow the default; solo, api and web are pinned to work.
repo(null, 'work@example.test');
config('acme__api', 'work@example.test');
config('acme__pr-ninja');
batch('acme__pr-ninja', 0, 8);
config('acme__forewatt');
batch('acme__forewatt', 0, 3);
limitReading('personal', 'five_hour', [1, at(24, 14, 5)], [0.66, at(27, 6, 0)]);
let L = await usage();
f = L.frame();
t('DS-626 AC1 DS-1280 AC9 the coding default at its 5-hour limit: the banner names it, the repos that wait and the reset', f[3],
  '▲ #1 Claude Ultra (me@example.test) has used its 5-hour allowance. 2 repos wait until 14:05, with 11 tickets ready.');
const wait1 = f.findIndex((l) => l.startsWith('■ '));
t('DS-626 AC3 a ■ note names the repos waiting for it, their ready tickets and when they start', f[wait1],
  '■ pr-ninja and forewatt wait for me@example.test: 11 tickets ready, starting at 14:05.');
t('DS-626 AC3 and the line under it says pinned repos keep running and nothing moves', f[wait1 + 1], WAIT_LAST);
t('DS-626 the notes sit under the repo table, a blank line between, in place of the hint',
  `${f[wait1 - 1] === ''} ${f[wait1 - 2] === rowOf(f, 'web')} ${f.includes(HINT)}`, 'true true false');
t('DS-626 AC6 a subscription row selected: the act line is the one with no limit', f.at(-1), KEYS_SUB);
await L.pick('pr-ninja');
t('DS-626 AC6 a repo row selected: the act line is the one with no limit', L.frame().at(-1), KEYS_REPO);
L.done();
// AC4 in colour: the waiting repos' RUNS ON in red, and no other repo's.
const RED = '\x1b[38;5;210m';
L = await usage(undefined, 108, true);
const runsRed = (name) => { const l = L.raw().find((x) => plain(x).slice(2).startsWith(`${name} `)) ?? ''; return l.includes(`${RED}#1 Claude Ultra`) || l.includes(`${RED}#2 Claude Max`); };
t('DS-626 AC4 pr-ninja\'s and forewatt\'s CODES ON are red, and solo\'s, api\'s and web\'s are not',
  ['pr-ninja', 'forewatt', 'solo', 'api', 'web'].map(runsRed).join(' '), 'true true false false false');
t('DS-626 AC4 the ■ is red', L.raw().some((x) => x.includes(`${RED}■`)), true);
L.done();
// AC2: at its weekly limit.
limitReading('personal', 'seven_day', [0.4, at(24, 14, 5)], [1, at(27, 6, 0)]);
L = await usage();
f = L.frame();
t('DS-626 AC2 DS-1280 AC9 the coding default at its weekly limit: the banner says so', f[3],
  '▲ #1 Claude Ultra (me@example.test) has used its weekly allowance. 2 repos wait until Tue 06:00, with 11 tickets ready.');
t('DS-626 AC2 and the ■ note starts them then', f.find((l) => l.startsWith('■ ')), '■ pr-ninja and forewatt wait for me@example.test: 11 tickets ready, starting at Tue 06:00.');
L.done();
// AC5: desk-skills (1 ready) pinned to work, at its 5-hour limit, while the default has room.
claudeReading('personal', [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
limitReading('work', 'five_hour', [1, at(24, 15, 40)], [0.72, at(26, 9, 0)]);
repo();
config('acme__api');
config('acme__web');
config('acme__desk-skills', 'work@example.test');
batch('acme__desk-skills', 0, 1);
L = await usage();
f = L.frame();
t('DS-626 AC5 a pinned subscription at its limit: the headline is the usual one', f[3], USUAL);
t('DS-626 AC5 its ■ note names the one repo and its one ticket', f.filter((l) => l.startsWith('■ ')).join('\n'), '■ desk-skills waits for work@example.test: 1 ticket ready, starting at 15:40.');
t('DS-626 AC5 and the line under it', f[f.findIndex((l) => l.startsWith('■ ')) + 1], WAIT_LAST);
L.done();
// AC8: the default and work both at their 5-hour limits.
limitReading('personal', 'five_hour', [1, at(24, 14, 5)], [0.66, at(27, 6, 0)]);
L = await usage();
f = L.frame();
t('DS-626 AC8 two at their limits: the banner is the coding default\'s', f[3], '▲ #1 Claude Ultra (me@example.test) has used its 5-hour allowance. 5 repos wait until 14:05, with 12 tickets ready.');
t('DS-626 AC8 a ■ note each, the default\'s first, then the one line', f.slice(f.findIndex((l) => l.startsWith('■ ')), f.indexOf(WAIT_LAST) + 1).join('\n'), [
  '■ pr-ninja, forewatt, solo, api and web wait for me@example.test: 12 tickets ready, starting at 14:05.',
  '■ desk-skills waits for work@example.test: 1 ticket ready, starting at 15:40.', WAIT_LAST].join('\n'));
L.done();
// AC7: no subscription at its limit.
claudeReading('personal', [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
claudeReading('work', [0.58, at(24, 13, 20)], [0.72, at(26, 9, 0)]);
L = await usage();
f = L.frame();
t('DS-626 AC7 no subscription at its limit: no ■ note and no "Nothing moves" line', `${f.some((l) => l.startsWith('■'))} ${f.some((l) => l.includes('Nothing moves to another subscription on its own.'))}`, 'false false');
t('DS-626 AC7 and the hint is back under the repo table', f.includes(HINT), true);
L.done();
for (const slug of ['acme__pr-ninja', 'acme__forewatt', 'acme__desk-skills']) { config(slug, false); rmSync(join(env.DESK_HOME, 'repos', slug), { recursive: true, force: true }); }
config('acme__web', 'work@example.test');

// ---- DS-1724: a row an older desk stored as `fallback`, and an old switch share row, with the default
// at 96% of its week: desk never moves work to a second Claude login, so the headline is the usual one
// and no fallback is named anywhere.
const subsBefore = subsText();
subscriptions([ROWS[0], ['claude', 'work', '~/.claude-logins/work', 'fallback'], ...ROWS.slice(2)]);
const switchAt95 = (slug) => { const p = join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'); writeFileSync(p, `${readFileSync(p, 'utf8')}| Switch to the fallback login at % | \`95\` | \`95\` |\n`); };
switchAt95('acme__solo');
switchAt95('acme__api');
// Each rewritten log is given an age of its own, so desk-q reads it again rather than its cached reading.
claudeReading('personal', [0.31, at(24, 14, 5)], [0.96, at(27, 6, 0)], 2 * MIN);
claudeReading('work', [0.20, at(24, 13, 20)], [0.30, at(26, 9, 0)], 2 * MIN);
// The headline, from the line under the tabs to the blank line after it, its wrapped lines joined.
const headline = (fr) => fr.slice(3, fr.indexOf('', 3)).join(' ');
L = await usage();
t('DS-1724 the default past an old switch share: the usual headline, no fallback', headline(L.frame()),
  'Coding uses #1 Claude Ultra (me@example.test). Reviews use #3 Codex (codexmain). Press c or r on a row to change either.');
// The one line that may say the word is view 6's own migration of the row: `fallback -> unused`.
t('DS-1724 no line names a fallback, beyond migrating the row to unused', L.frame().filter((l) => /fallback/i.test(l) && !/fallback -> unused/.test(l)).join(' / '), '');
// web is pinned to work, so its CODING reads as any pinned row's.
t('DS-1280 the retired fallback reads as any other row, with no ◎ fallback', `${useOf(L.frame(), 'work@example.test')} | ${reviewsOf(L.frame(), 'work@example.test')} | ${L.frame().some((l) => l.includes('◎'))}`, '● 1 repo | ○ | false');
L.done();
writeFileSync(env.DESK_SUBSCRIPTIONS, subsBefore);
repo();
config('acme__api');
claudeReading('personal', [0.31, at(24, 14, 5)], [0.61, at(27, 6, 0)]);
claudeReading('work', [0.58, at(24, 13, 20)], [0.72, at(26, 9, 0)]);

// ---- DS-472 AC5: a Codex plan with no 5-hour window
codexReading(join(H, '.codex'), null, [27, at(26, 9, 0)], 'prolite');
const W = await usage();
t('DS-472 AC5 DS-1280 AC4 a window the plan lacks reads n/a, never 0% or no data', rowOf(W.frame(), 'codexmain'),
  row(0, '4', 'codexmain', 'Codex', 'n/a', '○', '◉ all', 'n/a', '27% Mon 09:00'));
W.done();

// ---- DS-472 AC12: a login with no reading yet, one the repo is pinned to
rmSync(join(env.DESK_USAGE_DIR, 'probe.work.log'));
repo(null, 'work@example.test');
const N = await usage();
f = N.frame();
t('DS-472 AC12 DS-1280 AC4 a login with no reading yet reads no data in its windows, n/a in the month it lacks', rowOf(f, 'work@example.test'),
  row(0, '2', 'work@example.test', 'Claude Max 5x', 'n/a', '● 2 repos', '○', 'no data', 'no data'));
t('DS-472 AC12 and a note says when it will be read', f.some((l) => /^note {2}no reading {5}Logins with no reading yet are read in the next 5 minutes\./.test(l)), true);
N.done();
// No repo pinned to it: the scheduled probe does not read it, and the note does not promise it will.
repo();
config('acme__web');
const N2 = await usage();
f = N2.frame();
t('a login no repo is pinned to, with no reading: the note says it is read once one is', f.some((l) => /^note {2}no reading {5}A login no repo is pinned to is read only once one is/.test(l)), true);
t('and does not promise a read in 5 minutes', f.some((l) => /read in the next 5 minutes/.test(l)), false);
N2.done();

// ---- every Codex login at its limit: the default still reads default
codexReading(join(H, '.codex'), [100, at(24, 16, 40)], [27, at(26, 9, 0)]);
codexReading(ALT, [100, at(24, 12, 0)], [9, at(30, 18, 0)], 'plus');
const X = await usage();
f = X.frame();
t('every Codex login at its limit: the reviews default still reads ◉ all, its 5 HOUR at 100%', rowOf(f, 'codexmain'), row(0, '4', 'codexmain', 'Codex', 'n/a', '○', '◉ all', '100% 16:40', '27% Mon 09:00'));
t('and the other reads ○', reviewsOf(f, 'alt'), '○');
X.done();
// DS-1280 AC5: a reading at 100% is amber, one under it green.
const AMBER = '\x1b[38;5;180m', GREEN = '\x1b[38;5;108m';
const X2 = await usage(undefined, 126, true);
const rawRow = (name) => X2.raw().find((l) => named(plain(l), name)) ?? '';
t('DS-1280 AC5 a window at 100% reads amber', `${rawRow('codexmain').includes(`${AMBER}100%`)} ${rawRow('alt').includes(`${AMBER}100%`)}`, 'true true');
t('DS-1280 AC5 one under 100% does not', `${rawRow('codexmain').includes(`${GREEN}27%`)} ${rawRow('codexmain').includes(`${AMBER}27%`)}`, 'true false');
X2.done();
codexReading(join(H, '.codex'), null, [27, at(26, 9, 0)], 'prolite');

// ---- DS-1280 AC1 AC2 AC3 AC4: an OpenCode Go subscription is a row of its own, numbered after the
// logins, and a Repos table pins a repo's reviews to alt and another's coding to work.
const GO_KEY = join(H, '.config', 'desk', 'opencode-logins', 'gmail.key');
mkdirSync(dirname(GO_KEY), { recursive: true });
writeFileSync(GO_KEY, 'not-a-real-key\n');
const goBefore = subsText();
subscriptions(PINNED);
writeFileSync(env.DESK_SUBSCRIPTIONS, `${subsText().trimEnd()}\n| \`opencode-go\` | \`gmail\` | \`~/.config/desk/opencode-logins/gmail.key\` | \`-\` | \`unused\` |\n\n`
  + '## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| `gmail` | `ben@x.io` | `Go Plus` | `opencode-go/kimi-k3.1-pro` |\n\n'
  + '## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| `acme__api` | `-` | `codex alt` |\n| `acme__web` | `claude work` | `-` |\n');
const G = await usage();
f = G.frame();
t('DS-1280 AC1 AC2 AC4 the Go row: #6, its account, Go Plus, its model, ○ in both roles, no data in its three windows', rowOf(f, 'ben@x.io'),
  row(0, '6', 'ben@x.io', 'Go Plus', 'kimi-k3.1-pro', '○', '○', 'no data', 'no data', 'no data'));
t('DS-1280 AC3 a subscription a repo pins reviews to reads ● 1 repo under REVIEWS', reviewsOf(f, 'alt'), '● 1 repo');
t('DS-1280 AC3 a subscription a repo pins coding to reads ● 1 repo under CODING', useOf(f, 'work@example.test'), '● 1 repo');
await G.pick('ben@x.io');
before = subsText();
await G.press('c');
f = await G.until((x) => said(x).includes('has no key desk can use'));
t('DS-1280 c on a Go row whose key file others can read says why, the file unchanged',
  `${subsText() === before} ${said(f).includes('has no key desk can use')}`, 'true true');
G.done();
// DS-1277 lets desk code on OpenCode Go: with its key file readable only by its owner, c makes the Go
// row the coding default, and every cell, the headline and c read that, not the Claude default.
chmodSync(GO_KEY, 0o600);
const goDefault = () => /^\| `opencode-go` \| `gmail` \|.*\| `default` \|$/m.test(subsText());
const G2 = await usage();
await G2.pick('ben@x.io');
await G2.press('c');
f = await G2.until((x) => !x.includes('Saving…') && said(x).includes('✓ Coding now uses #6') && useOf(x, 'ben@x.io') === '◉ all');
t('DS-1280 AC6 c on the Go row makes it the coding default', `${goDefault()} ${said(f).includes('✓ Coding now uses #6 Go Plus (ben@x.io).')}`, 'true true');
t('DS-1280 AC3 the Go coding default reads ◉ all under CODING, the Claude default ○', `${useOf(f, 'ben@x.io')} | ${useOf(f, 'me@example.test')}`, '◉ all | ○');
t('DS-1280 the headline names the Go row as what codes', headline(f).startsWith('Coding uses #6 Go Plus (ben@x.io). '), true);
await G2.press('c');
f = await G2.until((x) => said(x).includes('Coding already uses #6'));
t('DS-1280 c on the Go row again says it already codes, the file unchanged', `${goDefault()} ${said(f).includes('Coding already uses #6 Go Plus (ben@x.io).')}`, 'true true');
await G2.pick('me@example.test', '\x1b[A');
await G2.press('c');
f = await G2.until((x) => !x.includes('Saving…') && said(x).includes('✓ Coding now uses #1') && useOf(x, 'me@example.test') === '◉ all');
t('DS-1280 c on the Claude row moves coding back from Go', `${goDefault()} ${said(f).includes('✓ Coding now uses #1 Claude Ultra (me@example.test).')} ${useOf(f, 'me@example.test')} | ${useOf(f, 'ben@x.io')}`,
  'false true ◉ all | ○');
G2.done();

// ---- DS-1283: m on a Go row opens a menu of the models OpenCode offers it, benched or not. OpenCode's
// list is a fixture file desk-env reads in place of its URL; the bench results mark two models benched.
const MODELS = join(T, 'models.json');
writeFileSync(MODELS, JSON.stringify({ object: 'list', data: [{ id: 'kimi-k3.1-pro', type: 'chat' }, { id: 'glm-5', type: 'chat' }, { id: 'qwen-4', type: 'chat' }] }));
writeFileSync(join(env.DESK_USAGE_DIR, 'bench-results.jsonl'), `${JSON.stringify({ arms: [{ model: 'opus' }, { model: 'opencode-go/kimi-k3.1-pro' }, { model: 'opencode-go/glm-5' }] })}\n`);
process.env.DESK_OPENCODE_MODELS_URL = pathToFileURL(MODELS).href;
const goModel = () => /^\| `gmail` \| `ben@x\.io` \| `Go Plus` \| `([^`]+)` \|$/m.exec(subsText())?.[1] ?? null;
// The menu's lines, from its top edge to its bottom one, and the line of an option naming `name`.
const menuOf = (fr) => { const a = fr.findIndex((l) => l.includes('┌──')); return a < 0 ? [] : fr.slice(a, fr.findIndex((l, i) => i > a && l.includes('└──')) + 1); };
const optionOf = (fr, name) => menuOf(fr).find((l) => new RegExp(`│ [› ] ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `).test(l)) ?? null;
const M1 = await usage();
await M1.pick('me@example.test', '\x1b[A');
await M1.press('m');
t('DS-1283 AC5 m on a Claude row says only OpenCode Go subscriptions take a model, and opens nothing',
  `${said(M1.frame()).includes('Only OpenCode Go and Vercel Token Pass subscriptions take a model. #1 Claude Ultra (me@example.test) is a Claude subscription.')} ${menuOf(M1.frame()).length}`, 'true 0');
await M1.pick('codexmain');
await M1.press('m');
t('DS-1283 AC5 and on a Codex row', said(M1.frame()).includes('is a Codex subscription.'), true);
await M1.pick('ben@x.io');
t('DS-1283 the keys on a Go row offer m', M1.frame().slice(-2).join(' ').includes('m model · '), true);
await M1.press('m');
f = await M1.until((x) => x.some((l) => l.includes('Bench a model…')));
const menu1 = menuOf(f);
t('DS-1283 AC1 the menu is headed "#6 Go Plus codes with"', menu1[1]?.includes('│ #6 Go Plus codes with '), true);
t('DS-1283 AC1 the model it codes with: benched, ✓', /benched +✓ │$/.test(optionOf(f, 'kimi-k3.1-pro') ?? ''), true);
t('DS-1283 AC1 another benched model: benched, no ✓', /│ {3}glm-5 +benched {2,}│$/.test(optionOf(f, 'glm-5') ?? ''), true);
t('DS-1283 AC1 a model with no bench result: not benched', optionOf(f, 'qwen-4')?.includes("not benched: desk won't run it on tickets"), true);
t('DS-1283 AC1 Bench a model… is last', menu1.at(-2)?.includes('│   Bench a model…'), true);
t('DS-1283 AC1 the ✓ model is the one ↑↓ starts on', optionOf(f, 'kimi-k3.1-pro')?.includes('│ › kimi-k3.1-pro'), true);
t('DS-1283 the keys while it is open', f.at(-1), '↑↓ choose · enter code with this model · esc close · q quit');
// AC3: qwen-4 highlighted, enter: nothing written, the menu stays, the line says to bench it.
before = subsText();
await M1.press(DOWN);
await M1.press(DOWN);
await M1.press('\r');
f = await M1.until((x) => said(x).includes('qwen-4 is not benched'));
t('DS-1283 AC3 enter on a model not benched changes nothing and says to bench it first',
  `${subsText() === before} ${said(f).includes("qwen-4 is not benched, so desk won't run it on tickets. Bench it first: node ~/.claude/desk/bin/bench.mjs")} ${menuOf(f).length > 0}`, 'true true true');
// AC2: glm-5 chosen.
await M1.press('\x1b[A');
await M1.press('\r');
f = await M1.until((x) => !x.includes('Saving…') && said(x).includes('✓ #6'));
t('DS-1283 AC2 a benched model chosen becomes the subscription\'s', goModel(), 'opencode-go/glm-5');
t('DS-1283 AC2 the line says running workers finish on the old model and new ones use the new',
  said(f).includes('✓ #6 Go Plus (ben@x.io) now codes with glm-5. Running workers finish on kimi-k3.1-pro; new workers use glm-5. u undoes.'), true);
t('DS-1283 AC2 the menu closes and the MODEL cell reads glm-5', `${menuOf(f).length} ${rowOf(f, 'ben@x.io')?.slice(44, 59).trimEnd()}`, '0 glm-5');
await M1.press('u');
f = await M1.until((x) => !x.includes('Saving…') && said(x).includes('again.'));
t('DS-1283 u puts the old model back', `${goModel()} ${said(f).includes('#6 Go Plus (ben@x.io) codes with kimi-k3.1-pro again.')}`, 'opencode-go/kimi-k3.1-pro true');
// AC4: Bench a model… shows the bench command.
await M1.press('m');
await M1.until((x) => x.some((l) => l.includes('Bench a model…')));
for (let i = 0; i < 3; i++) await M1.press(DOWN);
await M1.press('\r');
f = await M1.until((x) => said(x).includes('To bench a model, run'));
t('DS-1283 AC4 Bench a model… shows the bench command, the menu closed',
  `${said(f).includes('To bench a model, run node ~/.claude/desk/bin/bench.mjs --tasks')} ${menuOf(f).length}`, 'true 0');
// esc closes it, nothing written.
before = subsText();
await M1.press('m');
await M1.until((x) => x.some((l) => l.includes('Bench a model…')));
await M1.press('\x1b');
await sleep(700);
t('DS-1283 esc closes the menu, nothing written', `${menuOf(M1.frame()).length} ${subsText() === before}`, '0 true');
M1.done();
// AC6: OpenCode's list cannot be read: the current model alone, saying so.
process.env.DESK_OPENCODE_MODELS_URL = pathToFileURL(join(T, 'no-such-models.json')).href;
const M2 = await usage();
await M2.pick('ben@x.io');
await M2.press('m');
f = await M2.until((x) => x.some((l) => l.includes('Bench a model…')));
t('DS-1283 AC6 an unreadable list: the current model alone, benched and ✓, then Bench a model…',
  `${/benched +✓ │$/.test(optionOf(f, 'kimi-k3.1-pro') ?? '')} ${optionOf(f, 'glm-5')} ${menuOf(f).length}`, 'true null 6');
t('DS-1283 AC6 and the menu says the list could not be read', menuOf(f).some((l) => l.includes("Could not read OpenCode's model list, so only this one is listed.")), true);
M2.done();

// ---- DS-1770: a Vercel Token Pass subscription is a row of its own, its credit read from Vercel as Usage
// opens. Vercel is a local stand-in gateway (DESK_TEST_VERCEL_GATEWAY_URL, read under this test HOME)
// answering the credits read as fixtures/vercel-token-pass-credits.json records, by the key the file holds.
const TPFX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'vercel-token-pass-credits.json'), 'utf8'));
const TPKEYS = { active: ['tp', 'active', 'key'].join('-'), unread: ['tp', 'unread', 'key'].join('-'), nopass: ['tp', 'nopass', 'key'].join('-'), invalid: ['tp', 'invalid', 'key'].join('-') };
const CREDITS = { active: TPFX.active, unread: TPFX.remaining_null, nopass: TPFX.no_token_pass };
const { createServer } = await import('node:http');
const gateway = createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const name = Object.keys(CREDITS).find((k) => req.headers.authorization === `Bearer ${TPKEYS[k]}`);
    const [status, body] = !name ? [401, { error: { message: 'Invalid API key', type: 'authentication_error' } }] : req.url === '/v1/credits' ? [200, CREDITS[name]] : [404, {}];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
});
await new Promise((r) => gateway.listen(0, '127.0.0.1', r));
process.env.DESK_TEST_VERCEL_GATEWAY_URL = `http://127.0.0.1:${gateway.address().port}`;
const TP_KEY = join(H, '.config', 'desk', 'vercel-token-pass-logins', 'studia.key');
mkdirSync(dirname(TP_KEY), { recursive: true });
const tpKey = (k) => writeFileSync(TP_KEY, `${TPKEYS[k]}\n`, { mode: 0o600 });
tpKey('active');
subscriptions(PINNED);
writeFileSync(env.DESK_SUBSCRIPTIONS, `${subsText().trimEnd()}\n| \`vercel-token-pass\` | \`studia\` | \`~/.config/desk/vercel-token-pass-logins/studia.key\` | \`-\` | \`unused\` |\n\n`
  + '## Vercel Token Pass\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| `studia` | `-` | `-` | `vercel-token-pass/zai/glm-5.3` |\n');
const tpModel = () => /^\| `studia` \| `-` \| `-` \| `([^`]+)` \|$/m.exec(subsText())?.[1] ?? null;
// SUBSCRIPTION to REVIEWS, then the windows' one cell: 5 HOUR, 7 DAY and MONTH are 39 columns, WORKERS after.
const tpWindows = (fr) => rowOf(fr, 'studia')?.slice(79).trimEnd() ?? null;
// A menu option's model, selected (› before it) or not.
const optModel = (l) => /│ [› ]\s*(\S+)/.exec(l)?.[1] ?? null;
const tpOpt = (fr, model) => menuOf(fr).find((l) => optModel(l) === model) ?? null;
const P1 = await usage();
f = await P1.until((x) => tpWindows(x) !== 'no data');
t('DS-1770 AC1 the Token Pass row: its number, name, plan and model, ○ in both roles', rowOf(f, 'studia')?.slice(0, 79),
  row(0, '6', 'studia', 'Token Pass', 'glm-5.3', '○', '○', '').slice(0, 79));
t('DS-1770 AC1 its windows read the dollars left and the day the credit resets', tpWindows(f), '$145.20 left · resets 17 Jan');
// AC6: m lists Token Pass's featured models, ✓ on the one it codes with, and no bench.
await P1.pick('studia');
t('DS-1770 the keys on a Token Pass row offer m', P1.frame().slice(-2).join(' ').includes('m model · '), true);
await P1.press('m');
f = await P1.until((x) => !!tpOpt(x, 'zai/glm-5.3-flash'));
const tpMenu = menuOf(f);
t('DS-1770 AC6 the menu is headed "#6 Token Pass codes with"', tpMenu[1]?.includes('│ #6 Token Pass codes with '), true);
t('DS-1770 AC6 it lists the featured models, by their Vercel ids', tpMenu.slice(2, -1).map(optModel).join(' '),
  'zai/glm-5.3 zai/glm-5.3-flash moonshotai/kimi-k3 moonshotai/kimi-k3.1-pro');
t('DS-1770 AC6 ✓ on the one it codes with, which ↑↓ starts on', /│ › zai\/glm-5\.3 +✓ │$/.test(tpOpt(f, 'zai/glm-5.3') ?? ''), true);
t('DS-1770 AC6 no model is marked unbenched, and there is no bench', `${tpMenu.some((l) => l.includes('not benched'))} ${tpMenu.some((l) => l.includes('Bench a model…'))}`, 'false false');
await P1.press(DOWN);
await P1.press('\r');
f = await P1.until((x) => !x.includes('Saving…') && said(x).includes('✓ #6'));
t('DS-1770 AC6 choosing one sets it, unbenched as it is', tpModel(), 'vercel-token-pass/zai/glm-5.3-flash');
t('DS-1770 AC6 the line says so', said(f).includes('✓ #6 Token Pass (studia) now codes with zai/glm-5.3-flash. Running workers finish on zai/glm-5.3; new workers use zai/glm-5.3-flash. u undoes.'), true);
t('DS-1770 AC6 the menu closes and the MODEL cell reads it, without its vendor', `${menuOf(f).length} ${rowOf(f, 'studia')?.slice(44, 59).trimEnd()}`, '0 glm-5.3-flash');
P1.done();
// AC5: remaining credit Vercel cannot read says unknown, never $0.
tpKey('unread');
const P2 = await usage();
f = await P2.until((x) => tpWindows(x)?.startsWith('credit'));
t('DS-1770 AC5 a remaining Vercel cannot read reads credit unknown, never $0', tpWindows(f), 'credit unknown · resets 17 Jan');
P2.done();
// A key Vercel refuses, or a team with no Token Pass: the row says so, but not that desk won't use it,
// as the start gate reads only the key file for this kind.
tpKey('nopass');
const P3 = await usage();
f = await P3.until((x) => tpWindows(x)?.startsWith('◆'));
t('DS-1770 a team with no active Token Pass: the row says so', tpWindows(f), '◆ no Token Pass: Vercel refuses its key');
P3.done();
tpKey('invalid');
const P4 = await usage();
f = await P4.until((x) => tpWindows(x)?.startsWith('◆ key'));
t('DS-1770 a key Vercel refuses: the row says so', tpWindows(f), '◆ key refused by Vercel');
P4.done();
delete process.env.DESK_TEST_VERCEL_GATEWAY_URL;
gateway.close();
delete process.env.DESK_OPENCODE_MODELS_URL;
rmSync(join(env.DESK_USAGE_DIR, 'bench-results.jsonl'));
writeFileSync(env.DESK_SUBSCRIPTIONS, goBefore);
rmSync(join(H, '.config'), { recursive: true, force: true });

// ---- AC16, AC17: one Claude login and no subscriptions file
rmSync(join(H, '.claude-logins'), { recursive: true, force: true });
rmSync(join(H, '.codex-logins'), { recursive: true, force: true });
rmSync(env.DESK_SUBSCRIPTIONS);
// With no file, desk-q runs on ~/.claude, the one login.
delete process.env.CLAUDE_CONFIG_DIR;
account(join(H, '.claude.json'), 'me@example.test', 'Ultra');
const One = await usage();
f = One.frame();
t('AC16 its only Claude row reads ◉ all', rowOf(f, 'me@example.test').slice(0, 69), row(1, '1', 'me@example.test', 'Claude Ultra', 'n/a', '◉ all', '○', '').slice(0, 69));
t('the line under the tabs says it codes', f[3].startsWith('Coding uses #1 Claude Ultra (me@example.test). '), true);
await One.press('c');
await sleep(300);
t('AC17 c on its row writes no subscriptions file', existsSync(env.DESK_SUBSCRIPTIONS), false);
One.done();

// ---- DS-1227 DS-1280: a login row's windows from a reading as given, a monthly one under MONTH
// No source on this computer writes a monthly window for a Claude login yet.
const M = await import(join(BIN, 'desk-q-model.mjs'));
const nov = (d, h, m) => Math.round(new Date(2026, 10, d, h, m).getTime() / 1000);
const login = (name) => ({ tool: 'claude', account: `${name}@example.test`, configDir: join(T, name), dir: join(T, name), name, rule: 'unused' });
const drawn = (name, reading) => M.loginRow({ tool: 'claude', login: login(name), plan: 'Pro', reading, workers: null, check: null, use: { pinned: [] }, multi: false }, FIXED).line;
// 5 HOUR runs from column 79 to 91, 7 DAY to 106 and MONTH to 118.
const cells = (line) => `${line.slice(79, 91)}|${line.slice(91, 106)}|${line.slice(106, 118)}`;
const MONTHLY = { five_hour: { utilization: 0.05, resetsAt: at(24, 13, 0) }, seven_day: null, monthly: { utilization: 0.14, resetsAt: nov(23, 6, 0) }, at: FIXED - MIN, none: ['seven_day'] };
const WEEKLY = { five_hour: { utilization: 0.31, resetsAt: at(24, 14, 5) }, seven_day: { utilization: 0.25, resetsAt: at(27, 6, 0) }, at: FIXED - MIN, none: [] };
const three = (a, b, c) => `${cellPad(a, 12)}|${cellPad(b, 15)}|${cellPad(c, 12)}`;
t('DS-1280 AC4 a seven-day reading: each window its use then its reset, MONTH n/a, no bar', cells(drawn('week', WEEKLY)), three('31% 14:05', '25% Tue 06:00', 'n/a'));
t('DS-1227 AC3 AC4 DS-1280 AC4 a monthly reading: 7 DAY n/a, MONTH its use and its reset a date in full', cells(drawn('kimi', MONTHLY)), three('5% 13:00', 'n/a', '14% 23 Nov'));
t('DS-1227 AC4 100% and a weekday still fit the 7 DAY column', cells(drawn('full', { ...WEEKLY, seven_day: { utilization: 1, resetsAt: at(27, 6, 0) } })), three('31% 14:05', '100% Tue 06:00', 'n/a'));
t('DS-1227 AC5 DS-1280 AC4 no reading: no data in the windows it has', cells(drawn('none', { five_hour: null, seven_day: null, at: null, none: [] })), three('no data', 'no data', 'n/a'));
t('DS-1227 AC5 DS-1280 AC4 no limit for the window: n/a', cells(drawn('nolimit', { ...WEEKLY, none: ['seven_day'] })), three('31% 14:05', 'n/a', 'n/a'));
// DS-1448: every other window a Claude reading keeps gets a line under its row, from the SUBSCRIPTION
// column, under its own key: the overage window as recorded (tests/fixtures/usage-windows-overage.jsonl),
// a model's own and one desk has no name for.
const OTHERS = { seven_day_overage_included: { utilization: 0.5, resetsAt: at(27, 6, 0) }, seven_day_opus: { utilization: 1, resetsAt: at(27, 6, 0) }, lunar_cycle: { utilization: 0.07, resetsAt: at(27, 6, 0) } };
const claudeSub = (name, reading, more = {}) => ({ tool: 'claude', login: login(name), plan: 'Pro', reading, workers: null, check: null, use: { pinned: [] }, multi: false, ...more });
const under = (x) => M.otherLines(x, FIXED);
const j = JSON.stringify;
t('DS-1448 AC1 AC2 AC3 the model, overage and unknown windows each get a line under the row, under its own key', j(under(claudeSub('more', { ...WEEKLY, others: OTHERS })).map((l) => l.line)),
  j(['     seven_day_overage_included 50% Tue 06:00', '     seven_day_opus 100% Tue 06:00', '     lunar_cycle 7% Tue 06:00']));
t('DS-1448 AC1 each fits a narrow terminal: under 50 columns', Math.max(...under(claudeSub('more', { ...WEEKLY, others: OTHERS })).map((l) => l.line.length)) < 50, true);
t('DS-1448 AC1 and the row itself is as it was', drawn('more', { ...WEEKLY, others: OTHERS }), drawn('more', WEEKLY));
t('DS-1448 a model window at 100% is amber', under(claudeSub('more', { ...WEEKLY, others: OTHERS }))[1].segs.find(([s]) => s === '100%')?.[1], '38;5;180');
t('DS-1448 a login set off reads grey', under(claudeSub('more', { ...WEEKLY, others: OTHERS }, { login: { ...login('more'), rule: 'off' } }))[1].segs.find(([s]) => s === '100%')?.[1], M.GREY);
t('DS-1448 a row desk won\'t use shows no other windows', under(claudeSub('more', { ...WEEKLY, others: OTHERS }, { check: { state: 'signed out' } })).length, 0);
t('DS-1448 AC6 a reading of the two windows alone has no line under its row', under(claudeSub('week', WEEKLY)).length, 0);
// DS-1280 AC5: an OpenCode Go reading at 100% is amber, in colour.
const goRow = (reading) => M.loginRow({ tool: 'opencode-go', login: { tool: 'opencode-go', name: 'gmail', dir: join(T, 'gmail.key'), account: 'ben@x.io', rule: 'unused' },
  plan: 'Go Plus', model: 'opencode-go/kimi-k3.1-pro', reading, workers: null, check: null, use: { pinned: [] }, pins: { coding: [], reviews: [] }, n: 6 }, FIXED);
const GO_FULL = { five_hour: { used: 100, resetsAt: at(24, 16, 20) }, seven_day: { used: 20, resetsAt: at(26, 6, 0) }, monthly: { used: 12, resetsAt: nov(23, 0, 0) }, at: FIXED - MIN, none: [] };
const goSegs = goRow(GO_FULL).segs;
t('DS-1280 AC5 a Go window at 100% is amber, one under it green', `${goSegs.find(([s]) => s === '100%')?.[1]} ${goSegs.find(([s]) => s === '20%')?.[1]}`, '38;5;180 38;5;108');
t('DS-1280 AC4 the Go row reads each window its use then its reset', cells(goRow(GO_FULL).line), three('100% 16:20', '20% Mon 06:00', '12% 23 Nov'));
// DS-1274 (DS-1280): a worker on an OpenCode Go or Codex subscription is that subscription's, by its row's
// record, never the Claude login spawn-worker.sh recorded for it, and a base fix try's Go record counts too.
// The Go row's WORKERS cell reads it; a Codex row's stays blank, as desk keeps no Codex count.
{
  const sd = join(T, 'runs-state');
  const goKey = join(T, 'runs-plus.key'), cx = join(T, 'runs-codex');
  const run = (key, login) => ({ k: 'running', t: { key, state: 'running', ...(login ? { login } : {}) } });
  const runs = [{ name: 'runs', stateDir: sd, q: { base: 'feat/x', base_fix: { running: 'sid', go: { key_file: goKey, label: '#6 Go Plus' } } }, baseFixLive: true,
    rows: [run('G-1', { name: 'own', config_dir: null, go: { key_file: goKey } }), run('G-2', { name: 'own', config_dir: null, go: { key_file: goKey } }),
      run('C-1', { name: 'own', config_dir: null, codex: { folder: cx } }), run('A-1', null)] }];
  t('DS-1274 the Go row counts the Go workers and the base fix try on it', JSON.stringify(M.runningOn(runs, { dir: goKey }, { split: true, sub: { tool: 'opencode-go', dir: goKey } })), JSON.stringify({ local: 3, cloud: 0 }));
  t('DS-1274 a Codex worker is its subscription\'s, by its record', M.runningOn(runs, { dir: cx }, { sub: { tool: 'codex', dir: cx } }), 1);
  t('DS-1274 the Claude login counts none of them as its own', M.runningOn(runs, { configDir: null }), 1);
}
const monthly = M.usageText({ tool: 'claude', login: login('kimi'), reading: MONTHLY }, FIXED);
t('DS-1227 AC3 a menu names a monthly window Mth, never month', `${monthly === '5h 5% · Mth 14%'} ${/month/i.test(monthly)}`, 'true false');

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-q Usage view checks passed');
process.exit(fails ? 1 : 0);
