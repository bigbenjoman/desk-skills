// suite: desk-q view 6's vendor fallback (DS-1724 PR c): the chain line, the headline while work is on Go or Codex, the o order editor and the all-full note
// layer: L2
// covers: desk/bin/desk-q-fallback.mjs desk/bin/desk-q-model.mjs desk/bin/desk-q.mjs
// The model's parts against chains given by hand, then desk-q open on Usage under a throwaway HOME,
// DESK_HOME, DESK_CONFIG_ROOT, machine profile and subscriptions file, on a fixed clock, NO_COLOR, where
// o edits the order and enter writes the same two machine rows `desk-env subscription fallback` writes.
import { TP_KIND } from './endpoint-test-row.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-fallback-view-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'), { recursive: true });
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\necho \'{"loggedIn": true}\'\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\necho "Logged in"\n', { mode: 0o755 });
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
const PERSONAL = join(H, '.claude-logins', 'personal'), CODEX = join(H, '.codex'), KEYS = join(H, '.config', 'desk', 'opencode-logins');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, PERSONAL, CODEX, KEYS]) mkdirSync(d, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
writeFileSync(join(PERSONAL, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'me@example.test', planDisplayName: 'Max' } }));
writeFileSync(join(CODEX, 'auth.json'), '{}');
writeFileSync(join(KEYS, 'gmail.key'), 'sk-test\n', { mode: 0o600 });
const PROFILE0 = '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n';
writeFileSync(env.DESK_MACHINE, PROFILE0);
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n'
  + '| `claude` | `personal` | `~/.claude-logins/personal` | `me@example.test` | `default` |\n| `codex` | `codexmain` | `~/.codex` | `-` | `default` |\n'
  + '| `opencode-go` | `gmail` | `~/.config/desk/opencode-logins/gmail.key` | `-` | `unused` |\n\n'
  + '## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| `gmail` | `ben@x.io` | `Go Plus` | `opencode-go/kimi-k3.1-pro` |\n');
// One repo with a queue, following the default.
const SLUG = 'acme__solo';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const QDIR = join(env.DESK_HOME, 'repos', SLUG);
mkdirSync(QDIR, { recursive: true });
writeFileSync(join(QDIR, 'queue.json'), JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, tickets: { 'S-1': { key: 'S-1', state: 'triaged' } } }));

// Thursday 17 December 2026, 11:00 local.
const FIXED = new Date(2026, 11, 17, 11, 0).getTime();
const iso = (d, h, m) => new Date(2026, 11, d, h, m).toISOString();

const M = await import(join(BIN, 'desk-q-model.mjs'));
const F = await import(join(BIN, 'desk-q-fallback.mjs'));
const text = (ls) => ls.map(M.textOf);
const usable = (v, label) => ({ vendor: v, label, usable: true, why: null });
const chainOf = (state = {}, extra = {}) => ({ on: true, order: ['go', 'codex'], problem: null,
  vendors: [usable('go', 'OpenCode Go'), usable('codex', 'Codex')], state: { active: null, since: null, claude_back_at: null, hold: null, skipped: [], ...state }, ...extra });
const def = { tool: 'claude', n: 1, plan: 'Max', login: { tool: 'claude', account: 'me@example.test', name: 'personal' }, limit: { type: 'seven_day', at: null } };

// ---- the chain line under the subscriptions
t('AC8 the chain reads Claude, then the order, then wait, and o changes it',
  text(F.fallbackRows(chainOf(), FIXED)), ['  When Claude is full   1 Claude → 2 Go → 3 Codex → wait  Press o to change it.']);
t('AC8 the order as set: codex first',
  text(F.fallbackRows(chainOf({}, { order: ['codex', 'go'] }), FIXED))[0], '  When Claude is full   1 Claude → 2 Codex → 3 Go → wait  Press o to change it.');
t('AC8 while Go has the work, the line under says since when',
  text(F.fallbackRows(chainOf({ active: 'go', since: iso(17, 9, 42) }), FIXED)), ['  When Claude is full   1 Claude → 2 Go → 3 Codex → wait  Press o to change it.', '                        Go in use since 09:42']);
t('AC8 a vendor passed over says why',
  text(F.fallbackRows({ ...chainOf(), vendors: [usable('go', 'OpenCode Go'), { vendor: 'codex', label: 'Codex', usable: false, why: 'codexmain is not signed in' }] }, FIXED)).at(-1),
  '                        Codex is skipped: codexmain is not signed in.');
t('a Codex no pass has reached reads as usable, with the chain\'s quiet note',
  text(F.fallbackRows({ ...chainOf(), vendors: [usable('go', 'OpenCode Go'), { vendor: 'codex', label: 'Codex', usable: true, why: 'not checked yet: desk checks Codex sign-in when Claude is full', checked: false }] }, FIXED)).at(-1),
  '                        Codex: not checked yet: desk checks Codex sign-in when Claude is full.');
t('the editor notes it is not checked yet',
  text(F.orderLines(F.orderEditor(chainOf()), { ...chainOf(), vendors: [usable('go', 'OpenCode Go'), { vendor: 'codex', label: 'Codex', usable: true, why: 'not checked yet: desk checks Codex sign-in when Claude is full', checked: false }] }, def)).find((l) => l.includes('Codex')),
  '  3  Codex               on    edits only · not checked yet');
t('AC8 off: the repos wait for Claude',
  text(F.fallbackRows(chainOf({}, { on: false }), FIXED)), ["  When Claude is full   off: its repos wait for Claude's reset.  Press o to change it."]);
t('AC8 on with nothing listed: the repos wait too',
  text(F.fallbackRows(chainOf({}, { order: [], vendors: [] }), FIXED))[0], "  When Claude is full   no vendor is listed, so its repos wait for Claude's reset.  Press o to change it.");
t('no chain read: no line', F.fallbackRows(null, FIXED), []);

// ---- the headline
t('AC8 while Go has the work, the headline says Claude is full, where new coding work is and until when, and what waits for Claude',
  text(F.fallbackHeadline(chainOf({ active: 'go', since: iso(17, 9, 42), claude_back_at: iso(18, 9, 0) }), def, FIXED)),
  ['▲ #1 Claude Max (me@example.test) has used its weekly allowance.', '  New coding work is on OpenCode Go until Fri 09:00.', '  Commits, reviews and resumes wait for Claude.']);
t('AC8 on Codex, with no reset known',
  text(F.fallbackHeadline(chainOf({ active: 'codex' }), null, FIXED)).slice(0, 2),
  ['▲ Claude is at its usage limit.', '  New coding work is on Codex until Claude has room again.']);
t('all full: the headline names which comes back first',
  text(F.fallbackHeadline(chainOf({ hold: { first_back: { vendor: 'codex', at: iso(17, 14, 0) } } }), def, FIXED)),
  ['▲ Claude, OpenCode Go and Codex are all full. Nothing new starts.', '  Codex is back first, at 14:00.']);
t('all full: the chain line under says it too',
  text(F.fallbackRows(chainOf({ hold: { first_back: { vendor: 'claude', at: iso(18, 9, 0) } } }), FIXED))[1], '                        All full. Claude is back first, at Fri 09:00.');
t('work on Claude: no fallback headline', F.fallbackHeadline(chainOf(), def, FIXED), null);
t('turned off since the pass last ran: no fallback headline', F.fallbackHeadline(chainOf({ active: 'go' }, { on: false }), def, FIXED), null);
t('its vendor taken out of the order since: no fallback headline', F.fallbackHeadline(chainOf({ active: 'go' }, { order: ['codex'] }), def, FIXED), null);
{
  const tp = chainOf({ active: TP_KIND }, { order: [TP_KIND, 'codex'], vendors: [usable(TP_KIND, '#5 Test'), usable('codex', 'Codex')] });
  t('DS-1765 while another endpoint provider has the work, the headline names it',
    text(F.fallbackHeadline(tp, null, FIXED)).slice(0, 2), ['▲ Claude is at its usage limit.', '  New coding work is on #5 Test until Claude has room again.']);
  t('DS-1765 the chain line names it by its short label', text(F.fallbackRows(tp, FIXED)).slice(0, 2),
    ['  When Claude is full   1 Claude → 2 Test → 3 Codex → wait  Press o to change it.', '                        Test in use']);
}

// ---- the order editor
let ed = F.orderEditor(chainOf({}, { order: ['codex'] }));
t('o opens on the order, a vendor out of it last and off, the first vendor chosen', [ed.on, ed.items, ed.at], [true, [{ vendor: 'codex', use: true }, { vendor: 'go', use: false }], 1]);
t('board 4: the editor lists Claude first, then each vendor on or off',
  text(F.orderLines(ed, chainOf({}, { order: ['codex'] }), def)).slice(0, 6),
  ['  Order when Claude is full', '', '  Fall back  on', '  1  Claude Max          always first', '› 2  Codex               on    edits only', '  -  OpenCode Go         off']);
F.orderKey(ed, undefined, { name: 'down', shift: true });
t('shift+↓ moves the chosen vendor down', [ed.items.map((x) => x.vendor), ed.at], [['go', 'codex'], 2]);
F.orderKey(ed, undefined, { name: 'up' });
F.orderKey(ed, ' ', { name: 'space' });
t('space puts a vendor in use', F.orderSaved(ed), { on: true, order: ['go', 'codex'] });
F.orderKey(ed, undefined, { name: 'up' });
F.orderKey(ed, ' ', { name: 'space' });
t('space on the switch turns fallback off, the order kept', F.orderSaved(ed), { on: false, order: ['go', 'codex'] });
t('enter saves, esc closes', [F.orderKey(ed, '\r', { name: 'return' }), F.orderKey(ed, undefined, { name: 'escape' })], ['save', 'close']);
F.orderKey(ed, undefined, { name: 'up' });
t('↑ stops at the switch', ed.at, 0);

// ---- desk-q: o on Usage writes the machine profile as desk-env subscription fallback does
const Q = await import(join(BIN, 'desk-q.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
function open() {
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 126, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  const ui = Q.interactive({ input, output, start: { kind: 'overview', all: false }, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 600000, probeWith: async () => ({ ran: true }), copier: () => {} });
  const frame = () => output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => plain(l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, '')));
  const press = async (k) => { input.write(k); await sleep(30); };
  const until = async (pred) => { for (let i = 0; i < 300 && !pred(frame()); i++) await sleep(20); return frame(); };
  return { frame, press, until, done() { ui.finish(0); } };
}
const rowsOf = () => {
  const s = readFileSync(env.DESK_MACHINE, 'utf8');
  return ['vendor-fallback', 'vendor-fallback-order'].map((k) => new RegExp(`^\\| \`${k}\` \\| \`([^\`]*)\` \\|`, 'm').exec(s)?.[1] ?? null);
};
const S = open();
await sleep(20);
await S.press('6');
let f = await S.until((x) => x.some((l) => l.startsWith('  When Claude is full')));
t('AC9 Usage shows the chain, off while the setting is unset', f.find((l) => l.startsWith('  When Claude is full'))?.trimEnd(),
  "  When Claude is full   off: its repos wait for Claude's reset.  Press o to change it.");
t('AC9 the keys offer o', f.slice(-3).join(' ').includes('o order'), true);
await S.press('o');
f = S.frame();
t('AC9 o opens the editor in place of the headline', f.includes('  Order when Claude is full') && f.some((l) => l.startsWith('› 2  OpenCode Go         on')), true);
t('AC9 its keys', f.at(-1).trimEnd() === '↑↓ choose · shift+↑↓ move · space on or off · enter save · esc cancel' || f.at(-2).includes('shift+↑↓ move'), true);
await S.press('\x1b[A');
await S.press(' ');
await S.press('\x1b[B');
await S.press('\x1b[1;2B');
await S.press('\r');
f = await S.until((x) => x.join(' ').includes('u undoes'));
t('AC9 enter writes both machine rows, the order as moved', rowsOf(), ['on', 'codex,go']);
t('AC9 desk-q says where work goes now', f.join(' ').replace(/\s+/g, ' ').includes('✓ When Claude is full, new coding work now goes to Codex, then OpenCode Go, then waits. u undoes.'), true);
f = await S.until((x) => x.some((l) => l.includes('1 Claude → 2 Codex')));
t('AC9 the chain line reads the new order', f.find((l) => l.startsWith('  When Claude is full'))?.trimEnd(), '  When Claude is full   1 Claude → 2 Codex → 3 Go → wait  Press o to change it.');
await S.press('u');
await S.until((x) => x.join(' ').includes('Back as it was'));
t('AC9 u puts both rows back as they read before', rowsOf(), ['off', 'go,codex']);
await S.press('o');
await S.press('\r');
f = S.frame();
t('enter with nothing changed writes nothing', [f.join(' ').includes('Nothing changed.'), rowsOf()], [true, ['off', 'go,codex']]);
await S.press('o');
await S.press('\x1b');
t('esc closes the editor', S.frame().includes('  Order when Claude is full'), false);
await S.press('o');
await S.press('\t');
f = S.frame();
t('tab closes the editor and goes on to the next view', [f.includes('  Order when Claude is full'), f[1].includes('7 What\'s new')], [false, true]);
await S.press('6');
await S.until((x) => x.some((l) => l.startsWith('  When Claude is full')));
// A value desk cannot read: the chain warns, and enter in the editor writes it again as read.
writeFileSync(env.DESK_MACHINE, readFileSync(env.DESK_MACHINE, 'utf8').replace(/^\| `vendor-fallback-order` \| `[^`]*`/m, '| `vendor-fallback-order` | `claude,go`'));
await S.press('o');
await S.press('\r');
await S.until((x) => x.join(' ').includes('u undoes'));
t('enter rewrites an order desk could not read', rowsOf(), ['off', 'go,codex']);
// Opened, then the setting changed elsewhere: enter on the untouched editor keeps that change.
await S.press('o');
writeFileSync(env.DESK_MACHINE, readFileSync(env.DESK_MACHINE, 'utf8').replace(/^\| `vendor-fallback` \| `off`/m, '| `vendor-fallback` | `on`'));
await S.press('\r');
t('enter on an untouched editor keeps a change made elsewhere while it was open', [S.frame().join(' ').includes('Nothing changed.'), rowsOf()], [true, ['on', 'go,codex']]);
writeFileSync(env.DESK_MACHINE, readFileSync(env.DESK_MACHINE, 'utf8').replace(/^\| `vendor-fallback` \| `on`/m, '| `vendor-fallback` | `off`'));
// Opened while on, turned off elsewhere, then reordered here: only the order is written, so it stays off.
const flip = (a, b) => writeFileSync(env.DESK_MACHINE, readFileSync(env.DESK_MACHINE, 'utf8').replace(new RegExp(`^\\| \`vendor-fallback\` \\| \`${a}\``, 'm'), `| \`vendor-fallback\` | \`${b}\``));
flip('off', 'on');
await S.press('o');
flip('on', 'off');
await S.press('\x1b[1;2B');
await S.press('\r');
await S.until((x) => x.join(' ').includes('u undoes'));
t('a save writes only what the editor changed: a fallback turned off elsewhere stays off', rowsOf(), ['off', 'codex,go']);
await S.press('u');
await S.until((x) => x.join(' ').includes('Back as it was'));
t('u puts back only what the save wrote', rowsOf(), ['off', 'go,codex']);

// The pass's fallback state in the batch's state folder (~/.desk-autopilot/<slug>): the headline says where new work is.
mkdirSync(join(H, '.desk-autopilot', SLUG), { recursive: true });
writeFileSync(join(H, '.desk-autopilot', SLUG, 'fallback-state.json'), JSON.stringify({ active: 'go', since: iso(17, 9, 42), claude_back_at: iso(18, 9, 0), hold: null, skipped: [], updated_at: iso(17, 9, 42) }));
await S.press('o');
await S.press('\x1b[A');
await S.press(' ');
await S.press('\r');
f = await S.until((x) => x.some((l) => l.startsWith('  New coding work is on')));
t('AC8 with Go in use, the headline says so', f.find((l) => l.startsWith('  New coding work is on'))?.trimEnd(), '  New coding work is on OpenCode Go until Fri 09:00.');
S.done();

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
