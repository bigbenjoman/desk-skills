// suite: desk-q Usage view adds a subscription of any kind (a, its kind and name, y, esc and the wait for
// its sign-in or key), and x removes one once confirmed
// layer: L2
// desk-q's view 6 adding a Claude account, a Codex login, an OpenCode Go key and a Vercel Token Pass key,
// under a throwaway HOME, DESK_HOME, DESK_CONFIG_ROOT, DESK_LOCK_DIR, DESK_USAGE_DIR and subscriptions file,
// with fake claude and codex binaries the account check (desk-env logins check) calls, a fake OpenCode
// answer for the Go key check and a local stand-in Vercel gateway for the Token Pass one. A test signs a new folder in partway through the wait by writing what the fake binary reads.
// Drawn at 126 columns (the subscriptions' table in full) under NO_COLOR.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-q-usage-add-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
// A Claude folder is signed in once its .claude.json exists (~/.claude.json for the default); a Codex
// folder once it holds auth.json. Neither binary says more than whether it is signed in.
writeFileSync(join(T, 'bin', 'claude'), `#!/bin/sh
if [ -n "$CLAUDE_CONFIG_DIR" ]; then f="$CLAUDE_CONFIG_DIR/.claude.json"; else f="$HOME/.claude.json"; fi
if [ -f "$f" ]; then echo '{"loggedIn": true}'; exit 0; fi
echo '{"loggedIn": false}'; exit 1
`, { mode: 0o755 });
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\nd="${CODEX_HOME:-$HOME/.codex}"\n[ -f "$d/auth.json" ] || exit 1\necho "Logged in"\n', { mode: 0o755 });
// The config root is the real one's place under HOME, so an OpenCode Go key file shows as ~/.config/desk/….
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), join(H, '.codex')]) mkdirSync(d, { recursive: true });
writeFileSync(join(H, '.codex', 'auth.json'), '{}');
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const account = (path, email, plan) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: plan } })); };
account(join(H, '.claude.json'), 'me@example.test', 'Ultra');

const slug = 'acme__solo';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
  '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n| Autopilot worker concurrency | `2 / 3` | `2 / 3` |\n');
const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(dirname(q), { recursive: true });
writeFileSync(q, JSON.stringify({ version: 1, batch: 'solo', concurrency: 2, tickets: { 'S-1': { key: 'S-1', state: 'triaged' } } }));
const subsText = () => (existsSync(env.DESK_SUBSCRIPTIONS) ? readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8') : '');
// A file with only a Codex row: no Claude account is pinned, so the first add signs ~/.claude's account in too.
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `codex` | `codexmain` | `~/.codex` | `default` |\n');

const Q = await import(join(BIN, 'desk-q.mjs'));
const { checkGoKey } = await import(join(BIN, 'go-usage.mjs'));
const { callLogin } = await import(join(BIN, 'call-login.mjs'));
const { makeLabelledFolder, readSubscriptions } = await import(join(BIN, 'logins.mjs'));
const { PassThrough } = await import('node:stream');
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const DOWN = '\x1b[B', ESC = '\x1b';
const FIXED = new Date(2026, 9, 24, 9, 0).getTime();

// desk-q open at 126 columns under NO_COLOR, its account check running desk-env for real, rerun every
// 50ms while a login is being added.
function open(opts = {}) {
  process.env.NO_COLOR = '1';
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 126, rows: 60, write(s) { this.buf += s; }, on() {}, removeListener() {} };
  // With `noCopy` set, the system's copier runs on Linux with no clipboard program and no terminal.
  const copied = [], at = { noCopy: false };
  const missing = () => { throw Object.assign(new Error('spawnSync ENOENT'), { code: 'ENOENT' }); };
  const ui = Q.interactive({ input, output, start: { kind: 'overview', all: false }, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 600000,
    probeWith: async () => ({ ran: true }), copier: (s) => (at.noCopy ? Q.systemCopier(s, null, { plat: 'linux', wsl: false, run: missing }) : copied.push(s)), addCheckMs: 50, ...opts });
  const frame = () => output.buf.split('\x1b[H').at(-1).split('\r\n').map((l) => plain(l.replace(/\x1b\[J$/, '').replace(/\x1b\[K$/, '')));
  // Each key on its own read, as a terminal sends them.
  const press = async (...ks) => { for (const k of ks) { input.write(k); await sleep(60); } };
  const until = async (pred) => { for (let i = 0; i < 500 && !pred(frame()); i++) await sleep(20); return frame(); };
  // What the footer says from `start`, its wrapped lines joined.
  const said = (start) => { const j = frame().join(' ').replace(/\s+/g, ' '); const i = j.indexOf(start); return i < 0 ? null : j.slice(i); };
  return { frame, press, until, copied, said, noCopy: (b) => { at.noCopy = b; }, done() { ui.finish(0); delete process.env.NO_COLOR; } };
}
// A subscription row's name is 5 columns in, after its number.
const rowOf = (f, name) => f.find((l) => /^. [ \d]{3}/.test(l) && l.slice(5).startsWith(`${name} `)) ?? null;
const cellPad = (s, n) => s + ' '.repeat(Math.max(0, n - s.length));
// A subscription row as DS-1280 lays it out, up to its windows: # 3, SUBSCRIPTION 25, PLAN 14, MODEL 15,
// CODING 10 and REVIEWS 10; `rest` is a row waiting for its sign-in's one cell across the windows (46).
const row = (sel, n, name, plan, rest = null) => `${sel ? '›' : ' '} ${cellPad(n, 3)}${cellPad(name, 25)}${cellPad(plan, 14)}${cellPad('n/a', 15)}${cellPad('○', 10)}${cellPad('○', 10)}${rest == null ? '' : cellPad(rest, 46)}`;
// A row up to its windows, less its number, which follows the order the file lists it in.
const head = (l) => l?.slice(5, 79) ?? null;
const has = (f, s) => f.some((l) => l.includes(s));
const squash = (ls) => ls.join(' ').replace(/\s+/g, ' ').trim();
// Text the frame wraps to its width (the panel's last check, the footer), its wrapped lines joined.
const hasWrapped = (f, s) => squash(f).includes(s);
// The panel's numbered step, its wrapped lines joined: from the line "  <n>  " to the next blank or numbered one.
// The panel is under the table, whose rows start with their numbers too, so the last such line is the step.
const stepText = (f, n) => {
  const at = f.findLastIndex((l) => l.startsWith(`  ${n}  `));
  if (at < 0) return null;
  const end = f.findIndex((l, i) => i > at && (!l.trim() || /^ {2}\d {2}/.test(l)));
  return squash(f.slice(at, end < 0 ? undefined : end));
};
const paraAfter = (f, start) => { const at = f.findIndex((l) => l.startsWith(start)); const end = f.findIndex((l, i) => i > at && !l.trim()); return at < 0 ? null : squash(f.slice(at, end)); };
const folderOf = (f) => /CLAUDE_CONFIG_DIR=~\/\.claude-logins\/(login-\d+)/.exec(f.join('\n'))?.[1] ?? null;
const waitingRow = (f) => f.find((l) => l.includes('waiting for you to sign in…')) ?? null;
// The selection moved down onto a Claude row: a on a Codex row adds a Codex login. The rows follow the
// file's numbers, and codexmain is #1.
const onClaude = async (u) => { for (let i = 0; i < 6 && !/^› [ \d]{3}\S+@example\.test /.test(u.frame().find((l) => l.startsWith('›')) ?? ''); i++) await u.press(DOWN); };
const KEYS = '↑↓ select · x cancel add · 1 2 3 4 choose a kind · y copy command · esc stop adding';
const L = (n) => join(H, '.claude-logins', n);
const pinRow = (name, email, rule) => new RegExp(`^\\| \`claude\` \\| \`${name}\` \\| \`~/\\.claude-logins/${name}\` \\| \`${email.replace('.', '\\.')}\` \\| \`${rule}\` \\|$`, 'm');

// ---- with one login of each, a line offers a
const A = open();
await sleep(20);
await A.press('6');
let f = await A.until((x) => has(x, 'Press a to add a login.'));
const offerAt = f.findIndex((l) => l.startsWith('  If you have'));
t('with one login of each, a line offers a to add a login', squash(f.slice(offerAt, offerAt + 2)),
  'If you have another Claude or Codex subscription, add it to code or review on it, or pin repos to it. Nothing moves to another subscription on its own. Press a to add a login.');
t('and the keys offer a', f.at(-1).includes('a add ·'), true);

// ---- AC6 (and AC5): a file with only Codex rows: the first add asks for ~/.claude's account first
// codexmain, #1 in the file, comes first; ~/.claude, which the file does not list, last: a on it adds a Claude account.
await onClaude(A);
t('~/.claude\'s row is selected', A.frame().find((l) => l.startsWith('›'))?.slice(5, 20), 'me@example.test');
await A.press('a');
f = A.frame();
// DS-1281 AC1: a adds a new row, selected, and asks which kind it is and its name.
t('DS-1281 AC1 a new row appears, selected', f.find((l) => l.startsWith('›'))?.slice(5, 21), 'new subscription');
t('DS-1281 AC1 it asks which kind', squash([f.find((l) => l.startsWith('  Which kind?')) ?? '']), 'Which kind? 1 Claude 2 Codex 3 OpenCode Go 4 Vercel Token Pass');
t('DS-1281 AC1 with a name field', squash([f.find((l) => l.startsWith('  Name it')) ?? '']), "Name it _ shown until desk reads its account's email");
t('DS-1281 AC1 the keys', f.at(-1), '1 2 3 4 choose a kind · enter add · esc cancel');
t('DS-1281 AC1 nothing is written yet', subsText().includes('login-1'), false);
// DS-1281 AC5: kind 1 shows the terminal sign-in command, as before.
await A.press('1');
f = A.frame();
t('AC6 the panel is titled', has(f, '  ADD A CLAUDE ACCOUNT'), true);
t('AC6 its first step signs ~/.claude\'s account in to a folder of its own', stepText(f, 1),
  '1 In another terminal, run CLAUDE_CONFIG_DIR=~/.claude-logins/login-1 claude, then type /login and sign in to me@example.test.');
t('AC6 its second step is the new account', stepText(f, 2), '2 Then desk asks for the account you want to add, in a folder of its own.');
t('AC6 the waiting row is that account, selected', waitingRow(f), row(1, '', 'me@example.test', '—', 'waiting for you to sign in…'));
t('AC6 the keys', f.at(-1), KEYS);
t('AC6 desk makes no folder for a Claude login: its sign-in does', existsSync(L('login-1')), false);
t('while Claude is waiting, every provider is still offered', squash([f.find((l) => l.startsWith('  Which kind?')) ?? '']), 'Which kind? [1 Claude] 2 Codex 3 OpenCode Go 4 Vercel Token Pass');
await A.press('3');
t('switching from Claude to Go returns to naming a Go subscription', hasWrapped(A.frame(), 'Which kind? 1 Claude 2 Codex [3 OpenCode Go]'), true);
t('switching made no new Claude login', existsSync(L('login-1')), false);
await A.press(ESC);
await A.until((x) => !has(x, 'Which kind?'));
await A.press('a', '1');
f = A.frame();
await A.press('y');
t('AC6 y copies the first folder\'s command', A.copied.at(-1), 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-1 claude');

// ---- AC7: until that folder is signed in, a pass's Claude call runs on the caller's own environment
const callerEnv = { ...process.env };
t('AC7 before the first folder signs in, a Claude call keeps the caller\'s environment', callLogin({ env: callerEnv }).env, callerEnv);

// ---- AC8: the first folder signs in: it is pinned, ~/.claude goes to Removed, and the panel moves on
account(join(L('login-1'), '.claude.json'), 'me@example.test', 'Ultra');
f = await A.until((x) => folderOf(x) === 'login-2');
t('AC8 the file has the Account column', /^\| Tool \| Name \| Folder \| Account \| Rule \|$/m.test(subsText()), true);
t('AC8 with the first folder pinned to the current account, the default as ~/.claude was', pinRow('login-1', 'me@example.test', 'default').test(subsText()), true);
t('AC8 and ~/.claude in the Removed table', /## Removed[\s\S]*^\| `claude` \| `default` \| `~\/\.claude` \| `\d{4}-\d\d-\d\d` \|$/m.test(subsText()), true);
t('AC8 the panel moves on to the new account', `${stepText(f, 1)} | ${stepText(f, 2)}`,
  '1 In another terminal, run CLAUDE_CONFIG_DIR=~/.claude-logins/login-2 claude | 2 Type /login and sign in to the account you want to add.');
t('AC8 its row reads new account', waitingRow(f), row(1, '', 'new account', '—', 'waiting for you to sign in…'));
t('AC8 and the footer names the folder the account signs in through', has(f, 'me@example.test signs in for desk through ~/.claude-logins/login-1. esc stops adding the new account.'), true);
t('#1489 AC1 and above it, that ~/.claude moved to Removed and how to list it again', f.join(' ').replace(/\s+/g, ' ').includes('claude default (~/.claude) moved to Removed: once a Claude login is pinned to an account'), true);

// ---- AC9: the second folder signs in to a new account: it is pinned on standby
account(join(L('login-2'), '.claude.json'), 'new@example.test', 'Pro');
f = await A.until((x) => has(x, 'new@example.test is added'));
t('AC9 the new account is pinned on standby', pinRow('login-2', 'new@example.test', 'unused').test(subsText()), true);
t('AC9 its row shows it selected, unused in both roles', `${rowOf(f, 'new@example.test')?.[0]}${head(rowOf(f, 'new@example.test'))}`, `›${head(row(1, '', 'new@example.test', 'Claude Pro'))}`);
t('AC9 and the footer says it is added', has(f, 'new@example.test is added, unused. Press c on it to use it for coding.'), true);
t('AC9 the wait is over', f.at(-1).includes('esc stop adding'), false);
A.done();

// ---- AC1: with accounts pinned, a adds a new account row and the panel
const B = open();
await sleep(20);
await B.press('6');
await B.until((x) => has(x, 'a add ·'));
await onClaude(B);
await B.press('a', '1');
f = B.frame();
t('AC1 a new account row waits for its sign-in, selected', waitingRow(f), row(1, '', 'new account', '—', 'waiting for you to sign in…'));
t('AC1 the panel is titled', has(f, '  ADD A CLAUDE ACCOUNT'), true);
t('AC1 step 1 runs the next free folder', stepText(f, 1), '1 In another terminal, run CLAUDE_CONFIG_DIR=~/.claude-logins/login-3 claude');
t('AC1 step 2', stepText(f, 2), '2 Type /login and sign in to the account you want to add.');
t('AC1 and what desk does next', paraAfter(f, '  Desk adds'),
  "Desk adds the account, unused, as soon as it sees you're signed in. An account that's already listed isn't added twice: desk asks you to sign in to a different one.");
t('AC1 the keys', f.at(-1), KEYS);

// ---- AC4: y copies the panel's command
await B.press('y');
t('AC4 y copies the sign-in command', B.copied.at(-1), 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-3 claude');
B.noCopy(true);
await B.press('y');
const noCopyB = 'Could not copy the command (no clipboard command (wl-copy, xclip) worked). Run it in another terminal: CLAUDE_CONFIG_DIR=~/.claude-logins/login-3 claude';
t('DS-1492 AC5 y with no clipboard program says it could not copy, and gives the command', B.said('Could not copy')?.slice(0, noCopyB.length), noCopyB);
B.noCopy(false);

// ---- AC2: the new folder signs in to an account desk doesn't have: it is pinned on standby
account(join(L('login-3'), '.claude.json'), 'third@example.test', 'Max 5x');
f = await B.until((x) => has(x, 'third@example.test is added'));
t('AC2 the file gains the folder pinned on standby', pinRow('login-3', 'third@example.test', 'unused').test(subsText()), true);
t('AC2 view 6 shows it as an account row', head(rowOf(f, 'third@example.test')), head(row(1, '', 'third@example.test', 'Claude Max 5x')));

// ---- AC3: a folder signed in to an account desk already has is not added, and the panel keeps waiting
await B.press('a', '1');
t('AC3 the next account gets the next folder', folderOf(B.frame()), 'login-4');
account(join(L('login-4'), '.claude.json'), 'new@example.test', 'Pro');
f = await B.until((x) => has(x, "That's new@example.test"));
t('AC3 the panel says so', paraAfter(f, "  That's"), "That's new@example.test, which desk already has. Sign this folder in to a different account, or press esc.");
t('AC3 it keeps waiting', waitingRow(f)?.slice(5, 16), 'new account');
t('AC3 no row is added', /login-4/.test(subsText()), false);

// ---- AC10: esc stops adding; what is pinned stays and the file reads back
await B.press(ESC);
f = await B.until((x) => has(x, 'Cancelled: the new account is not added.'));
t('AC10 esc stops adding', `${has(f, 'ADD A CLAUDE ACCOUNT')} ${!!waitingRow(f)}`, 'false false');
t('AC10 the accounts pinned so far stay', ['login-1', 'login-2', 'login-3'].every((n) => new RegExp(`\`${n}\` \\| \`~/\\.claude-logins/${n}\` \\| \`[^-]`).test(subsText())), true);
t('AC10 and the file reads back with no errors', readSubscriptions(env.DESK_SUBSCRIPTIONS).errors.length, 0);
B.done();

// ---- kind 2 takes a name before any command
const E = open();
await sleep(20);
await E.press('6');
await E.until((x) => has(x, 'a add ·'));
await E.press('a', '\r');
t('enter before a kind is chosen asks for one', has(E.frame(), 'Press 1, 2, 3 or 4 to choose its kind first, or esc to cancel.'), true);
await E.press('2');
f = E.frame();
t('kind 2 asks for its name before any command', `${squash([f.find((l) => l.startsWith('  Which kind?')) ?? ''])} ${has(f, 'CODEX_HOME=')}`, 'Which kind? 1 Claude [2 Codex] 3 OpenCode Go 4 Vercel Token Pass false');
await E.press('\r');
t('an empty name is refused', has(E.frame(), 'Type a name first, or esc to cancel.'), true);
await E.press(...'work codex');
t('the name shows as it is typed', squash([E.frame().find((l) => l.startsWith('  Name it')) ?? '']).startsWith('Name it work codex_'), true);
await E.press('\r');
f = E.frame();
const CODEX_NEW = join(H, '.codex-logins', 'login-2');
t('then the row waits on standby under its label', rowOf(f, 'work codex'), row(1, '', 'work codex', '—', 'waiting for you to sign in: steps below'));
t('with the Codex panel', has(f, '  Add another Codex account'), true);
t('its third step says what desk shows once it is signed in', stepText(f, 3),
  '3 Come back here. Within a minute, work codex shows its email and plan, or stays work codex where its sign-in names no email. It starts unused: press r on it to use it for reviews.');
t('and the Codex sign-in command for its folder', f.find((l) => l.trim().startsWith('CODEX_HOME='))?.trim(), 'CODEX_HOME=~/.codex-logins/login-2 codex login');
t('the folder is made with its label in it', existsSync(join(CODEX_NEW, 'desk-label')) && readFileSync(join(CODEX_NEW, 'desk-label'), 'utf8'), 'work codex\n');

// ---- the Codex folder signs in: its row shows its label, signed in, on standby
writeFileSync(join(CODEX_NEW, 'auth.json'), '{}');
f = await E.until((x) => has(x, 'work codex is added'));
t('once signed in the row shows its label, unused in both roles', head(rowOf(f, 'work codex')), head(row(1, '', 'work codex', 'Codex')));
t('and the footer says it is added', has(f, 'work codex is added, unused. Press r on it to use it for reviews.'), true);
// DS-1416 AC1: with a subscriptions file, the add lists the folder it made, unused, rather than leaving it found.
t('DS-1416 AC1 the file gains its row, unused', /^\| `codex` \| `login-2` \| `~\/\.codex-logins\/login-2` \| [^|]+ \| `unused` \|$/m.test(subsText()), true);
E.done();

// ---- esc on a Codex login takes away the folder desk made for it
const C = open();
await sleep(20);
await C.press('6');
await C.until((x) => has(x, 'a add ·'));
await C.press('a', '2', ...'spare', '\r');
const CODEX_3 = join(H, '.codex-logins', 'login-3');
t('a second new Codex login gets login-3, its folder made', existsSync(join(CODEX_3, 'desk-label')), true);
await C.press(ESC);
f = await C.until((x) => has(x, 'Cancelled:'));
t('esc removes the folder desk made, which held only its label', `${existsSync(CODEX_3)} ${has(f, 'Cancelled: spare is not added.')}`, 'false true');
C.done();

// ---- DS-1281: kind 3 adds an OpenCode Go subscription once OpenCode accepts the key saved for it.
// OpenCode's answer (go-usage.mjs checkGoKey): 200 takes the key, with its usage response's windows as
// recorded in fixtures/opencode-go-usage.json, and 401 refuses it.
const GO_USAGE = JSON.parse(readFileSync(new URL('./fixtures/opencode-go-usage.json', import.meta.url), 'utf8'));
let goStatus = 200;
const goFetch = async () => ({ status: goStatus, ok: goStatus === 200, json: async () => GO_USAGE.body });
const KEY = join(H, '.config', 'desk', 'opencode-logins', 'work-kimi.key');
const G = open({ goKeyWith: (s) => checkGoKey(s, { fetch: goFetch }) });
await sleep(20);
await G.press('6');
await G.until((x) => has(x, 'a add ·'));
await G.press('a', '3', ...'work-kimi');
t('DS-1281 kind 3 is chosen and the name typed', `${squash([G.frame().find((l) => l.startsWith('  Which kind?')) ?? ''])} | ${squash([G.frame().find((l) => l.startsWith('  Name it')) ?? ''])}`,
  "Which kind? 1 Claude 2 Codex [3 OpenCode Go] 4 Vercel Token Pass | Name it work-kimi_ shown until desk reads its account's email");
await G.press('\r');
f = await G.until((x) => has(x, 'Last checked'));
const goN = /Add #(\d+) OpenCode Go \(work-kimi\)/.exec(f.join('\n'))?.[1] ?? null;
t('DS-1281 AC2 the panel is titled with the number it will get', goN != null, true);
t('DS-1281 AC2 step 1 is where to copy a key', stepText(f, 1), '1 Copy an API key from opencode.ai/console/go, signed in to the account you want to add.');
t('DS-1281 AC2 step 2 is the file to save it in, alone', stepText(f, 2),
  "2 Save it on its own in this file (press y to copy the path): ~/.config/desk/opencode-logins/work-kimi.key Only desk's proxy reads it. desk never shows the key, and workers can't open the file.");
t('DS-1281 AC2 step 3 is to come back', stepText(f, 3),
  `3 Come back here. Within 10 seconds desk checks the key with OpenCode and adds work-kimi, unused. To code with it, give it a benched model desk-env subscription model ${goN} <model>, then press c on it. Press r on it to review with it.`);
t('DS-1281 AC2 the check found no file yet', has(f, 'Checking for the key every 10 seconds. Last checked 09:00:00: no file yet.'), true);
t('DS-1281 AC2 its row waits for the key, selected', f.find((l) => l.startsWith('›'))?.includes('waiting for its key: steps below'), true);
t('DS-1281 AC2 the keys', f.at(-1), '↑↓ select · x cancel add · 1 2 3 4 choose a kind · y copy the path · esc stop adding');
await G.press('y');
t('DS-1281 AC2 y copies the path', G.copied.at(-1), '~/.config/desk/opencode-logins/work-kimi.key');
G.noCopy(true);
await G.press('y');
t('DS-1492 AC5 y with no clipboard program says it could not copy the path, and gives it', G.said('Could not copy')?.startsWith(
  `Could not copy the path (no clipboard command (wl-copy, xclip) worked). Save the key in ${G.copied.at(-1)}.`), true);
G.noCopy(false);
t('DS-1281 nothing is written while the key is awaited', subsText().includes('work-kimi'), false);

// ---- DS-1281 AC4: a key OpenCode refuses: the row says so and the panel stays
goStatus = 401;
// desk-q made the keys' folder, open to you only, so step 2's path can be saved to on a first add.
t('DS-1281 AC2 the keys folder is made, owner only', existsSync(dirname(KEY)) && (statSync(dirname(KEY)).mode & 0o777).toString(8), '700');
writeFileSync(KEY, ['sk', 'refused'].join('-'), { mode: 0o600 });
f = await G.until((x) => has(x, '◆ key refused'));
t('DS-1281 AC4 the row reads key refused', f.find((l) => l.includes('◆ key refused'))?.includes("◆ key refused: desk won't use it"), true);
t('DS-1281 AC4 the panel stays open', has(f, `Add #${goN} OpenCode Go (work-kimi)`), true);
t('DS-1281 AC4 and says what the check found', hasWrapped(f,'OpenCode refused the key (401: the key is not valid). Save a new one in the file.'), true);
t('DS-1281 AC4 nothing is written', subsText().includes('work-kimi'), false);

// ---- DS-1281 AC3: OpenCode accepts the key: the subscription is written, unused for coding and reviews
goStatus = 200;
f = await G.until((x) => has(x, 'work-kimi is added'));
t('DS-1281 AC3 the file lists it', /^\| `opencode-go` \| `work-kimi` \|/m.test(subsText()), true);
t('DS-1281 AC3 its row: name, plan, no model yet, unused for coding and reviews', head(rowOf(f, 'work-kimi')),
  `${cellPad('work-kimi', 25)}${cellPad('Go', 14)}${cellPad('not set', 15)}${cellPad('○', 10)}${cellPad('○', 10)}`);
t('DS-1281 AC3 its windows are OpenCode\'s: 5-hour 0%, 7-day 24%, monthly 12%, each with its reset',
  (rowOf(f, 'work-kimi')?.slice(79).match(/\d+%/g) ?? []).join(' '), '0% 24% 12%');
t('DS-1281 AC3 each window names its reset', (rowOf(f, 'work-kimi')?.slice(79).match(/% \S/g) ?? []).length, 3);
t('DS-1281 AC3 with the number the panel gave it', rowOf(f, 'work-kimi')?.slice(2, 5).trim(), goN);
t('DS-1281 AC3 selected, and the footer says it is added', `${rowOf(f, 'work-kimi')?.[0]} ${has(f, 'work-kimi is added, unused for coding and reviews.')}`, '› true');
t('DS-1281 AC3 the wait is over', has(f, 'Add #'), false);
t('DS-1281 AC3 the line says how to code with it', hasWrapped(f, `To code with it, give it a benched model desk-env subscription model ${goN} <model>, then press c on it.`), true);
// A name differing only in case is refused: on a case-insensitive disk it is the same key file.
await G.press('a', '3', ...'Work-Kimi', '\r');
t('DS-1281 a name differing only in case is refused', `${has(G.frame(), 'There is already an OpenCode Go subscription named work-kimi. Choose another name.')} ${has(G.frame(), 'Add #')}`, 'true false');
// A lone esc is read as one only once no key follows it within the escape timeout, so wait for it to land.
await G.press(ESC);
f = await G.until((x) => !has(x, 'Which kind?'));
t('DS-1281 esc on the picker selects again the row selected before a', rowOf(f, 'work-kimi')?.[0], '›');

// ---- DS-1281 AC6 and AC7: x asks first, naming the subscription; y removes it and keeps the key file
await G.press('x');
f = G.frame();
t('DS-1281 AC6 x asks to confirm, naming it', f.at(-1), `Remove #${goN} Go (work-kimi) from this computer's subscriptions?  y / n`);
await G.press('n');
t('DS-1281 AC6 n keeps it', `${!!rowOf(G.frame(), 'work-kimi')} ${/`work-kimi`/.test(subsText())}`, 'true true');
await G.press('x', 'y');
f = await G.until((x) => has(x, 'is removed'));
t('DS-1281 AC7 the row is removed', rowOf(f, 'work-kimi'), null);
t('DS-1281 AC7 the line says the key file is kept on disk', hasWrapped(f,`#${goN} Go (work-kimi) is removed from this computer's subscriptions. Its key file ~/.config/desk/opencode-logins/work-kimi.key is kept on disk.`), true);
t('DS-1281 AC7 and it is', existsSync(KEY), true);

// Escape and x both cancel a pending key without writing a subscription.
const beforeGo = G.frame().find((l) => l.startsWith('›'));
for (const cancel of [ESC, 'x']) {
  await G.press('a', '3', ...'spare-go', '\r');
  await G.until((x) => has(x, 'Add #'));
  await G.press(cancel);
  f = await G.until((x) => has(x, 'Cancelled:'));
  t(`${cancel === ESC ? 'esc' : 'x'} cancels the pending add and writes nothing`, `${has(f, 'Cancelled: spare-go is not added.')} ${subsText().includes('spare-go')}`, 'true false');
  t('cancelling selects the same subscription as before a', f.find((l) => l.startsWith('›')), beforeGo);
}
// A name that is not one is refused before any wait.
await G.press('a', '3', ...'bad name', '\r');
t('DS-1281 a name with a space is refused', `${has(G.frame(), '"bad name" is not a name: use letters, digits, dots, dashes or underscores. Choose another name.')} ${has(G.frame(), 'Add #')}`, 'true false');
await G.press(ESC);
await G.until((x) => !has(x, 'Which kind?'));
// Once a kind is chosen, a digit is the name's: 1 starts no Claude sign-in.
await G.press('a', '3', ...'1-go');
f = G.frame();
t('DS-1281 a name may start with 1, 2 or 3 once the kind is chosen', `${squash([f.find((l) => l.startsWith('  Which kind?')) ?? ''])} | ${squash([f.find((l) => l.startsWith('  Name it')) ?? '']).startsWith('Name it 1-go_')}`,
  'Which kind? 1 Claude 2 Codex [3 OpenCode Go] 4 Vercel Token Pass | true');
t('DS-1281 and the keys say a name is typed', f.at(-1), 'type a name · enter add · esc cancel');
await G.press(ESC);
G.done();

// ---- kind 4 adds a Vercel Token Pass subscription once Vercel takes its key as a Token
// Pass-scoped one with a pass active. Vercel is a local stand-in gateway (DESK_TEST_VERCEL_GATEWAY_URL,
// read under this test HOME by desk-q and by desk-env alike), answering each key as
// fixtures/vercel-token-pass-credits.json records: 401 for a key it refuses, token_pass null for a team
// with no Token Pass, and the active pass's credit for a scoped key, whose scope check is the 403 recorded.
const { RESET_WORDS, TPFX, startGateway } = await import('./vercel-gateway.mjs');
const TPKEYS = { scoped: ['tp', 'scoped', 'key'].join('-'), nopass: ['tp', 'nopass', 'key'].join('-'), invalid: ['tp', 'invalid', 'key'].join('-'),
  standard: ['tp', 'standard', 'key'].join('-'), standard2: ['tp', 'standard', 'key', '2'].join('-') };
// The scope checks the gateway served, per key: a standard key's is an inference Vercel bills, answered
// 200 with a one-token reply (checkTokenPassKey reads only that it succeeded).
const probes = {};
const { server: gateway, url: gatewayUrl } = await startGateway({ keys: TPKEYS, standard: ['standard', 'standard2'],
  credits: { scoped: TPFX.active, nopass: TPFX.no_token_pass, standard: TPFX.active, standard2: TPFX.active } },
({ name, method, path }) => { if (name && method === 'POST' && path === '/v1/messages') probes[name] = (probes[name] ?? 0) + 1; });
process.env.DESK_TEST_VERCEL_GATEWAY_URL = gatewayUrl;
const TP_KEY = join(H, '.config', 'desk', 'vercel-token-pass-logins', 'studia.key');
{
const P = open();
await sleep(20);
await P.press('6');
await P.until((x) => has(x, 'a add ·'));
await P.press('a');
t('DS-1770 the kinds offered are four, Vercel Token Pass the fourth', squash([P.frame().find((l) => l.startsWith('  Which kind?')) ?? '']), 'Which kind? 1 Claude 2 Codex 3 OpenCode Go 4 Vercel Token Pass');
t('DS-1770 and the keys say so', P.frame().at(-1), '1 2 3 4 choose a kind · enter add · esc cancel');
await P.press('4', ...'studia', '\r');
f = await P.until((x) => has(x, 'Last checked'));
const tpN = /Add #(\d+) Vercel Token Pass \(studia\)/.exec(f.join('\n'))?.[1] ?? null;
t('DS-1770 AC2 the panel is titled with the kind and the number it will get', tpN != null, true);
t('DS-1770 AC2 step 1 is the command that makes a Token Pass-scoped key', stepText(f, 1),
  '1 Create a Token Pass-scoped key for the team whose Token Pass you want to add: run vercel ai-gateway api-keys create --token-pass.');
t('DS-1770 AC2 step 2 is the file to save it in, alone', stepText(f, 2),
  "2 Save it on its own in this file (press y to copy the path): ~/.config/desk/vercel-token-pass-logins/studia.key Only desk's proxy reads it. desk never shows the key, and workers can't open the file.");
t('DS-1770 AC2 step 3 is to come back, and how it codes', stepText(f, 3),
  '3 Come back here. Within 10 seconds desk checks the key with Vercel and adds studia, unused. To code with it, choose its model with m, then pin a repo to it: select the repo and press c.');
t('DS-1770 AC2 the check found no file yet', has(f, 'Checking for the key every 10 seconds. Last checked 09:00:00: no file yet.'), true);
t('DS-1770 the keys while its key is awaited', f.at(-1), '↑↓ select · x cancel add · 1 2 3 4 choose a kind · y copy the path · esc stop adding');
await P.press('y');
t('DS-1770 y copies the path', P.copied.at(-1), '~/.config/desk/vercel-token-pass-logins/studia.key');

// ---- a key Vercel refuses: the panel says it is not valid, and nothing is added
writeFileSync(TP_KEY, `${TPKEYS.invalid}\n`, { mode: 0o600 });
f = await P.until((x) => has(x, '◆ key refused'));
t('DS-1770 AC3 the row reads key refused', f.find((l) => l.includes('◆ key refused'))?.includes("◆ key refused: desk won't use it"), true);
t('DS-1770 AC3 the panel says the key is not valid, and stays open', `${hasWrapped(f, 'Vercel refused the key (401: the key is not valid). Save a new one in the file.')} ${has(f, `Add #${tpN} Vercel Token Pass (studia)`)}`, 'true true');
t('DS-1770 AC3 nothing is added', subsText().includes('studia'), false);

// ---- a key for a team with no active Token Pass: the panel says so, and nothing is added
writeFileSync(TP_KEY, `${TPKEYS.nopass}\n`, { mode: 0o600 });
f = await P.until((x) => has(x, '◆ no Token Pass'));
t('DS-1770 AC4 the row reads no Token Pass', f.find((l) => l.includes('◆ no Token Pass'))?.includes("◆ no Token Pass: desk won't use it"), true);
t('DS-1770 AC4 the panel says the team has no Token Pass', hasWrapped(f, 'Vercel refused the key (the team has no active Token Pass). Save a new one in the file.'), true);
t('DS-1770 AC4 nothing is added', subsText().includes('studia'), false);

// ---- a standard AI Gateway key is refused once, and its billed scope check is not sent again
// every tick (50 ms here) while the file holds it; a new key in the file is checked.
writeFileSync(TP_KEY, `${TPKEYS.standard}\n`, { mode: 0o600 });
f = await P.until((x) => hasWrapped(x, 'this is a standard AI Gateway key'));
t('DS-1770 a standard key: the panel says Vercel refused it, and waits for a new key', `${hasWrapped(f, 'Vercel refused the key (only a Token Pass-scoped key is accepted')} ${hasWrapped(f, 'Waiting for a new key in the file: Vercel charges for each check of this one.')}`, 'true true');
await sleep(600);
t('DS-1770 its billed scope check is sent once, not on every tick after', probes.standard, 1);
writeFileSync(TP_KEY, `${TPKEYS.standard2}\n`, { mode: 0o600 });
await P.until(() => probes.standard2 === 1);
await sleep(600);
t('DS-1770 a new key in the file is checked, once', `${probes.standard} ${probes.standard2}`, '1 1');
t('DS-1770 nothing is added for a standard key', subsText().includes('studia'), false);

// ---- a Token Pass-scoped key: the subscription is added and its row shows its credit
writeFileSync(TP_KEY, `${TPKEYS.scoped}\n`, { mode: 0o600 });
f = await P.until((x) => has(x, 'studia is added'));
t('DS-1770 AC2 the file lists it', /^\| `vercel-token-pass` \| `studia` \|/m.test(subsText()), true);
t('DS-1770 AC2 its row: name, Token Pass, no model yet, unused for coding and reviews', head(rowOf(f, 'studia')),
  `${cellPad('studia', 25)}${cellPad('Token Pass', 14)}${cellPad('not set', 15)}${cellPad('○', 10)}${cellPad('○', 10)}`);
t('DS-1770 AC1 AC2 its row shows the dollars left and the day the credit resets', rowOf(f, 'studia')?.slice(79).trimEnd(), `$145.20 left · resets ${RESET_WORDS}`);
t('DS-1770 AC2 with the number the panel gave it, selected', `${rowOf(f, 'studia')?.slice(2, 5).trim()} ${rowOf(f, 'studia')?.[0]}`, `${tpN} ›`);
t('DS-1770 AC2 the line says how to code with it', hasWrapped(f, 'studia is added, unused for coding and reviews. To code with it, choose its model with m, then pin a repo to it: select the repo and press c.'), true);
t('DS-1770 AC2 the wait is over', has(f, 'Add #'), false);
await P.press('x', 'y');
f = await P.until((x) => has(x, 'is removed'));
t('DS-1770 x removes it, keeping its key file', `${rowOf(f, 'studia')} ${existsSync(TP_KEY)}`, 'null true');
P.done();
}
delete process.env.DESK_TEST_VERCEL_GATEWAY_URL;
gateway.close();

// ---- a save still running holds back the next write: desk-env rewrites the whole subscriptions file
let checkOut = '{"logins":[]}';
const writes = [];
const heldOpts = { loginsWith: (args, done) => { if (args[0] === 'check') done({ code: 0, out: checkOut, err: '' }); else writes.push({ args, done }); } };
const release = async () => { writes.at(-1).done({ code: 0, out: '', err: '' }); await sleep(20); };
const W = open(heldOpts);
await sleep(20);
await W.press('6');
await W.until((x) => has(x, 'a add ·'));
await onClaude(W);
await W.press('a', '1');
const held = folderOf(W.frame());
const BEGUN = L(held ?? 'missing');
mkdirSync(BEGUN, { recursive: true });
writeFileSync(join(BEGUN, 'begun'), '');
await W.press('\x1b[A');
t('while another account is selected during an add, Usage offers x remove', W.frame().at(-1).includes('x remove'), true);
await W.press('x', 'y');
t('a removal on another row is saving', writes.map((w) => w.args[0]).join(), 'remove');
await W.press(ESC);
f = await W.until((x) => has(x, 'Still saving the last change.'));
t('esc during that save starts no second write', writes.length, 1);
t('and says why, the row still waiting', `${has(f, 'Still saving the last change.')} ${!!waitingRow(f)}`, 'true true');
await release();
await W.press(ESC);
await W.until((x) => has(x, 'Saving…'));
t('esc once it is saved removes the login', writes.map((w) => w.args.slice(0, 3).join(' ')).at(-1), `remove claude ${held}`);
await release();
W.done();
rmSync(BEGUN, { recursive: true, force: true });
writes.length = 0;
const V = open(heldOpts);
await sleep(20);
await V.press('6');
await V.until((x) => has(x, 'a add ·'));
await onClaude(V);
await V.press('a', '1', '\x1b[A', 'x', 'y');
t('a removal is saving as the folder signs in', writes.length, 1);
checkOut = JSON.stringify({ logins: [{ tool: 'claude', configDir: BEGUN, state: 'signed in', rule: null, source: 'found', email: 'held@example.test' }] });
await sleep(150);
f = V.frame();
t('the sign-in starts no second write during that save', writes.length, 1);
t('and its one row keeps waiting', f.filter((l) => l.includes('waiting for you to sign in…')).length, 1);
await release();
await sleep(150);
t('once saved, the next check puts it on standby', writes.map((w) => w.args.join(' ')).at(-1), `set claude ${held} unused`);
V.done();

// ---- DS-1004: a check that overlaps a save is dropped, the add panel's timer starts none during one,
// and a fresh check runs once the save is done
writes.length = 0;
const checks = [];
const R = open({ loginsWith: (args, done) => (args[0] === 'check' ? checks : writes).push({ args, done }) });
const answer = async (logins) => { checks.at(-1).done({ code: 0, out: JSON.stringify({ logins }), err: '' }); await sleep(20); };
await sleep(20);
await R.press('6');
await answer([]);
await R.until((x) => has(x, 'a add ·'));
await onClaude(R);
await R.press('a', '1');
const raced = folderOf(R.frame());
const inFlight = checks.length;
await R.press('\x1b[A', 'x', 'y');
t('DS-1004 a removal is saving while a check is in flight', `${writes.length} ${checks.length}`, `1 ${inFlight}`);
const standby = [{ tool: 'claude', configDir: L(raced ?? 'missing'), state: 'signed in', rule: 'standby', email: 'raced@example.test' }];
await answer(standby);
t('DS-1004 AC2 that check\'s result is dropped: the row keeps waiting', `${has(R.frame(), 'raced@example.test is added')} ${!!waitingRow(R.frame())}`, 'false true');
await sleep(200);
t('DS-1004 AC3 the panel\'s timer starts no check while the save runs', checks.length, inFlight);
await release();
t('DS-1004 AC2 once saved, a fresh check runs', checks.length, inFlight + 1);
await answer(standby);
t('DS-1004 and its result is used', has(R.frame(), 'raced@example.test is added'), true);
R.done();

// ---- AC5 and AC10 with no subscriptions file: esc before the first sign-in writes nothing; after it,
// the pinned folder stays
rmSync(env.DESK_SUBSCRIPTIONS);
rmSync(join(H, '.claude-logins'), { recursive: true, force: true });
const N = open();
await sleep(20);
await N.press('6');
await N.until((x) => has(x, 'a add ·'));
await onClaude(N);
await N.press('a', '1');
f = N.frame();
t('AC5 with no file the first step signs ~/.claude\'s account in', stepText(f, 1),
  '1 In another terminal, run CLAUDE_CONFIG_DIR=~/.claude-logins/login-1 claude, then type /login and sign in to me@example.test.');
await N.press(ESC);
f = await N.until((x) => has(x, 'Cancelled:'));
t('AC10 esc before the first sign-in writes no file', existsSync(env.DESK_SUBSCRIPTIONS), false);
// a on a Claude row: the selection fell where the waiting row was.
for (let i = 0; i < 6 && !N.frame().find((l) => l.startsWith('›'))?.includes('me@example.test'); i++) await N.press('\x1b[A');
await N.press('a', '1');
t('AC10 a again starts the first add over', folderOf(N.frame()), 'login-1');
account(join(L('login-1'), '.claude.json'), 'me@example.test', 'Ultra');
f = await N.until((x) => folderOf(x) === 'login-2');
await N.press(ESC);
f = await N.until((x) => has(x, 'Cancelled: the new account is not added.'));
t('AC10 esc on the second step keeps the first folder pinned', pinRow('login-1', 'me@example.test', 'default').test(subsText()), true);
t('AC10 and the file reads back with no errors', readSubscriptions(env.DESK_SUBSCRIPTIONS).errors.length, 0);
N.done();

// ---- DS-1416 AC6: the add decides whether to write by whether the file lists the folder, not by its rule
t('DS-1416 AC6 a found folder, standby as the file exists, is listed unused', JSON.stringify(Q.addWrite('codex', 'login-3', { state: 'signed in', rule: 'standby', source: 'found' })), '["set","codex","login-3","unused"]');
t('DS-1416 AC6 one the file lists already writes nothing', Q.addWrite('codex', 'login-3', { state: 'signed in', rule: 'standby', source: 'file' }), null);

// ---- DS-1416 AC2: a Codex add with no subscriptions file writes one, the login unused
const sel = (f) => f.find((l) => l.startsWith('›')) ?? '';
const selectRow = async (u, name) => { for (let i = 0; i < 12 && !sel(u.frame()).slice(5).startsWith(`${name} `); i++) await u.press(DOWN); };
// A row's REVIEWS and CODING cells: after its number, name, plan and model.
const reviewsCell = (l) => l?.slice(69, 79).trim() ?? null;
const codingCell = (l) => l?.slice(59, 69).trim() ?? null;
// No Claude folder under ~/.claude-logins from here on, so no session migrates the file to account pins
// (settleAccounts) while a check below reads it.
rmSync(env.DESK_SUBSCRIPTIONS);
rmSync(join(H, '.claude-logins'), { recursive: true, force: true });
const P = open();
await sleep(20);
await P.press('6');
await P.until((x) => has(x, 'a add ·'));
await P.press('a', '2', ...'solo codex', '\r');
const solo = /CODEX_HOME=~\/\.codex-logins\/(login-\d+)/.exec(P.frame().join('\n'))?.[1] ?? 'missing';
writeFileSync(join(H, '.codex-logins', solo, 'auth.json'), '{}');
f = await P.until((x) => has(x, 'solo codex is added'));
t('DS-1416 AC2 with no file, the add says it is added', hasWrapped(f, 'solo codex is added, unused. Press r on it to use it for reviews.'), true);
// A new file with no row in default and unused words says standby, the older word desk reads as unused.
t('DS-1416 AC2 and writes the file with the login unused', new RegExp(`^\\| \`codex\` \\| \`${solo}\` \\| \`~/\\.codex-logins/${solo}\` \\| (?:[^|]+ \\| )?\`(unused|standby)\` \\|$`, 'm').test(subsText()), true);
P.done();

// ---- DS-1416 AC3: r on a signed-in Codex folder the file does not list lists it, then makes it the reviews default
const SPARE = join(H, '.codex-logins', 'login-7');
makeLabelledFolder(SPARE, 'spare codex');
writeFileSync(join(SPARE, 'auth.json'), '{}');
t('DS-1416 the spare folder is not listed', /login-7/.test(subsText()), false);
const S = open();
await sleep(20);
await S.press('6');
await S.until((x) => rowOf(x, 'spare codex') && has(x, 'a add ·'));
await selectRow(S, 'spare codex');
await S.press('r');
f = await S.until((x) => has(x, 'Reviews now use') || has(x, "Can't use"));
t('DS-1416 AC3 r says reviews now use it', hasWrapped(f, '✓ Reviews now use Codex (spare codex). u undoes.'), true);
t('DS-1416 AC3 its row is written, unused for coding', /^\| `codex` \| `login-7` \| `~\/\.codex-logins\/login-7` \|/m.test(subsText()), true);
f = await S.until((x) => reviewsCell(rowOf(x, 'spare codex')) === '◉ all');
t('DS-1416 AC3 and it is the reviews default', reviewsCell(rowOf(f, 'spare codex')), '◉ all');
S.done();

// ---- DS-1526: with reads held, as bin/desk-q opens the screen, a save's own frame shows what it wrote.
// desk-env runs as a child process, so its write to the subscriptions file reaches no file this process
// holds: the frame whose footer says the save is done must already show the row it changed, and so must
// the undo's (a save of a numbered row, by desk-env subscription default).
const SPARE9 = join(H, '.codex-logins', 'login-9');
makeLabelledFolder(SPARE9, 'held codex');
writeFileSync(join(SPARE9, 'auth.json'), '{}');
const HR = open({ holdsReads: true });
await sleep(20);
await HR.press('6');
await HR.until((x) => rowOf(x, 'held codex') && reviewsCell(rowOf(x, 'spare codex')) === '◉ all' && has(x, 'a add ·'));
await selectRow(HR, 'held codex');
await HR.press('r');
f = await HR.until((x) => has(x, 'Reviews now use') || has(x, "Can't use"));
t('DS-1526 with reads held, r says reviews now use it', hasWrapped(f, '✓ Reviews now use Codex (held codex). u undoes.'), true);
t('DS-1526 and that same frame shows it as the reviews default, the old default unused', `${reviewsCell(rowOf(f, 'held codex'))} ${reviewsCell(rowOf(f, 'spare codex'))}`, '◉ all ○');
await HR.press('u');
f = await HR.until((x) => has(x, 'again.') || has(x, 'Not saved') || has(x, 'nothing to undo'));
t('DS-1526 with reads held, u puts reviews back', hasWrapped(f, 'Reviews use') && hasWrapped(f, 'Codex (spare codex) again.'), true);
t('DS-1526 and that same frame shows the old default back', `${reviewsCell(rowOf(f, 'held codex'))} ${reviewsCell(rowOf(f, 'spare codex'))}`, '○ ◉ all');
HR.done();

// ---- DS-1416 AC5: an unlisted row whose listing desk-env refuses writes nothing else, and says why on its row
const SPARE2 = join(H, '.codex-logins', 'login-8');
makeLabelledFolder(SPARE2, 'other codex');
writeFileSync(join(SPARE2, 'auth.json'), '{}');
const refusedWrites = [];
const F = open({ loginsWith: (args, done) => {
  if (args[0] === 'check') return done({ code: 0, err: '', out: JSON.stringify({ logins: [{ tool: 'codex', name: 'login-8', folder: '~/.codex-logins/login-8', configDir: SPARE2, rule: 'standby', source: 'found', state: 'signed in' }] }) });
  refusedWrites.push(args);
  done({ code: 1, out: '', err: 'logins: the subscriptions file has rows desk cannot read; fix them first.' });
} });
const fileBefore = subsText();
await sleep(20);
await F.press('6');
await F.until((x) => rowOf(x, 'other codex') && has(x, 'a add ·'));
await selectRow(F, 'other codex');
await F.press('r');
f = await F.until((x) => has(x, "Can't use"));
t('DS-1416 AC5 only the listing was tried', JSON.stringify(refusedWrites), '[["set","codex","login-8","unused"]]');
t('DS-1416 AC5 nothing is written', subsText(), fileBefore);
t('DS-1416 AC5 its row says why', rowOf(f, 'other codex')?.slice(79).trim().startsWith("◆ can't use for reviews: the subscriptions"), true);
t('DS-1416 AC5 and the footer too', hasWrapped(f, "Can't use Codex (other codex) for reviews: the subscriptions file has rows desk cannot read; fix them first."), true);
F.done();
rmSync(SPARE2, { recursive: true, force: true });

// ---- DS-1416 AC4: c on a signed-in Claude folder the file does not list lists it, then makes it the coding default.
// desk-env runs for real, but the migration to account pins the new file would start is left out, so the
// undo below goes back to ~/.claude as it was.
rmSync(env.DESK_SUBSCRIPTIONS);
account(join(L('login-5'), '.claude.json'), 'other@example.test', 'Max');
const { execFile } = await import('node:child_process');
const realLogins = (args, done) => execFile(process.execPath, [join(BIN, 'desk-env-cli.mjs'), 'logins', ...args], (e, out, err) => done({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out, err }));
const M = open({ loginsWith: (args, done) => (args[0] === 'migrate' ? done({ code: 0, out: '', err: '' }) : realLogins(args, done)) });
await sleep(20);
await M.press('6');
await M.until((x) => rowOf(x, 'other@example.test') && has(x, 'a add ·'));
await selectRow(M, 'other@example.test');
await M.press('c');
f = await M.until((x) => has(x, 'Coding now uses') || has(x, "Can't use"));
t('DS-1416 AC4 c says coding now uses it', hasWrapped(f, '✓ Coding now uses ') && hasWrapped(f, '(other@example.test).') && hasWrapped(f, 'u undoes.'), true);
t('DS-1416 AC4 its row is written', /^\| `claude` \| `login-5` \| `~\/\.claude-logins\/login-5` \|/m.test(subsText()), true);
f = await M.until((x) => codingCell(rowOf(x, 'other@example.test')) === '◉ all');
t('DS-1416 AC4 and it is the coding default', codingCell(rowOf(f, 'other@example.test')), '◉ all');
await M.press('u');
f = await M.until((x) => has(x, 'again.') || has(x, 'Not saved') || has(x, 'nothing to undo'));
t('DS-1416 AC4 u puts coding back', hasWrapped(f, 'Coding uses') && hasWrapped(f, 'again.'), true);
M.done();

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-q Usage add-an-account checks passed');
process.exit(fails ? 1 : 0);
