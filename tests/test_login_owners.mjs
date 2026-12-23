// suite: each Claude account's owner and this computer's owner rule (DS-1837)
// layer: L2
// covers: desk/bin/login-owners.mjs desk/bin/logins.mjs desk/bin/machine.mjs desk/bin/desk-env-cli.mjs desk/bin/desk-q-model.mjs desk/bin/needs-you.mjs desk/bin/needs-you-logins.mjs desk/bin/day-keys.mjs
// The Owners table in subscriptions.md, the machine profile's login-owners row, and what desk-env
// subscription list, desk-q's Usage and needs-you show of them, on a fixed clock, under a throwaway HOME,
// DESK_CONFIG_ROOT, DESK_MACHINE and DESK_SUBSCRIPTIONS. One check or more per acceptance criterion.
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('login-owners-');
const H = join(T, 'home');
// The account check's claude and codex: every folder signed in.
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\necho \'{"loggedIn": true}\'\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\necho "Logged in"\n', { mode: 0o755 });
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { PATH: `${join(T, 'bin')}:${process.env.PATH}`, HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin' };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER', 'DESK_SUBSCRIPTION']) delete process.env[k];
Object.assign(process.env, env);
const WORK = join(H, '.claude-logins', 'work'), WORK2 = join(H, '.claude-logins', 'work2'), HOMEL = join(H, '.claude-logins', 'home');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), join(H, '.codex'), WORK, WORK2, HOMEL]) mkdirSync(d, { recursive: true });
const account = (dir, email) => writeFileSync(join(dir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: 'Ultra' } }));
account(WORK, 'work@example.test');
// work2 is a second folder signed in to the work account.
account(WORK2, 'work@example.test');
account(HOMEL, 'me@example.test');
const LOGINS = '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| `claude` | `work` | `~/.claude-logins/work` | `default` |\n'
  + '| `claude` | `work2` | `~/.claude-logins/work2` | `unused` |\n| `claude` | `home` | `~/.claude-logins/home` | `unused` |\n| `codex` | `default` | `~/.codex` | `default` |\n';
writeFileSync(env.DESK_SUBSCRIPTIONS, LOGINS);
// Each write stamped a minute on from the last, so this process's cached read of the profile sees it.
let stamp = Date.now() / 1000;
const profile = (rule) => {
  writeFileSync(env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`2 / 3\` | x |\n${rule ? `| login-owners | \`${rule}\` | set by hand |\n` : ''}`);
  stamp += 60;
  utimesSync(env.DESK_MACHINE, stamp, stamp);
  DE?.rereadChangedMachineProfile();
};
let DE = null;
profile(null);
const slug = 'acme__solo';
mkdirSync(join(env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
writeFileSync(join(env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n');

const M = await import(join(BIN, 'machine.mjs'));
const L = await import(join(BIN, 'logins.mjs'));
const O = await import(join(BIN, 'login-owners.mjs'));
DE = await import(join(BIN, 'desk-env.mjs'));
const deskEnv = (...args) => spawnSync(process.execPath, [join(BIN, 'desk-env-cli.mjs'), ...args], { encoding: 'utf8', env: process.env });
const subsText = () => readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
// Local days, so the rule's day boundary is this computer's.
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const RULE = 'owner=work owners=work,personal until=2027-01-04';

// ---- the rule ----------------------------------------------------------------------------------
t('the rule reads owner, owners and until', JSON.stringify(M.loginOwnersOf(RULE)), JSON.stringify({ owner: 'work', owners: ['work', 'personal'], until: '2027-01-04' }));
t('unset and off read as no rule', [M.loginOwnersOf(''), M.loginOwnersOf('off')].join(), ',');
t('owners that leave out this computer\'s own owner do not read', /leaves out work/.test(M.loginOwnersOf('owner=work owners=personal')?.problem ?? ''), true);
t('an unknown owner does not read', /"family" is not an owner/.test(M.loginOwnersOf('owner=family')?.problem ?? ''), true);
t('a day that is not real does not read', /until= wants a day/.test(M.loginOwnersOf('owner=work until=2027-02-30')?.problem ?? ''), true);
t('machine set refuses a rule that does not read', M.benchSettingError('login-owners', 'owner=work owners=x') != null, true);
t('machine set takes the rule', M.benchSettingError('login-owners', RULE), null);

// ---- AC2: both owners before the day, only this computer's own on and after it ---------------------
const before = O.poolingOf(RULE, at(2027, 1, 3, 23));
t('AC2 before 4 Jan 2027 both owners are permitted', JSON.stringify(before.permitted), JSON.stringify(['work', 'personal']));
t('AC2 before it pooling has not ended', before.ended, false);
const on = O.poolingOf(RULE, at(2027, 1, 4, 0));
t('AC2 on 4 Jan 2027 only the computer\'s own owner is permitted', JSON.stringify(on.permitted), JSON.stringify(['work']));
t('AC2 after it too', JSON.stringify(O.poolingOf(RULE, at(2027, 3, 1)).permitted), JSON.stringify(['work']));
t('AC2 personal is permitted before and not after', [before.permitted.includes('personal'), on.permitted.includes('personal')].join(), 'true,false');
t('AC2 the line says the pooling ended', O.ruleLine(on), 'Pooling ended on Mon 4 Jan 2027: this computer\'s repos may draw only on work subscriptions, this computer\'s own.');
t('AC2 the line before it says until when', O.ruleLine(before), 'Pooled until Mon 4 Jan 2027: this computer\'s repos may draw on work and personal subscriptions; from then, only on work subscriptions, this computer\'s own.');

// ---- AC3: a subscription with no owner is never permitted, and is named ----------------------------
let subs = L.readSubscriptions(env.DESK_SUBSCRIPTIONS);
t('AC3 every Claude account with no owner is named once: work2 is the work account\'s second folder', JSON.stringify(O.unowned(subs).map(O.unownedName)),
  JSON.stringify(['#1 (work@example.test)', '#3 (me@example.test)']));

// ---- AC1: owner set on a subscription, shown by desk-env -------------------------------------------
let r = deskEnv('subscription', 'owner', '1', 'work');
t('AC1 desk-env subscription owner sets it', r.status, 0);
t('AC1 it says whose the account is', r.stdout.trim().split('\n').at(-1), '#1 claude work: work@example.test is owned by work');
t('AC1 the Owners table records it by account', /^\| `work@example\.test` \| `work` \|$/m.test(subsText()), true);
r = deskEnv('subscription', 'owner', '3', 'personal');
r = deskEnv('subscription', 'owner', '4', 'work');
t('a Codex subscription takes no owner', [r.status, /only a Claude subscription takes an owner/.test(r.stderr)].join(), '4,true');
r = deskEnv('subscription', 'owner', '3', 'family');
t('an owner that is not work or personal is refused', [r.status, /is not an owner/.test(r.stderr)].join(), '4,true');
r = deskEnv('subscription', 'list');
const row = (n) => r.stdout.split('\n').find((l) => l.startsWith(`${n} `)) ?? '';
t('AC1 subscription list shows the owner beside the account', row(1).includes('work@example.test (work)'), true);
t('AC1 and personal beside the personal account', row(3).includes('me@example.test (personal)'), true);
t('with no rule set, subscription list says nothing of pooling', /Pooled|Pooling|No owner/.test(r.stdout), false);
// A write of another kind keeps the Owners table.
r = deskEnv('logins', 'set', 'claude', 'home', 'unused');
t('another write keeps the Owners table', /^\| `me@example\.test` \| `personal` \|$/m.test(subsText()), true);

// ---- AC4: two folders on one account are one account with one owner --------------------------------
subs = L.readSubscriptions(env.DESK_SUBSCRIPTIONS);
const [w1, w2] = L.numbered(subs).filter((s) => s.name === 'work' || s.name === 'work2');
t('AC4 the second folder on the work account has the work owner', [L.ownerOf(subs, w1), L.ownerOf(subs, w2)].join(), 'work,work');
t('AC4 and no subscription is left with no owner', O.unowned(subs).length, 0);

// ---- AC3 again, with a rule: the needs-you item --------------------------------------------------
const NY = await import(join(BIN, 'needs-you.mjs'));
const batch = { slug, name: slug, repo: slug, stateDir: join(T, 'state'), q: { tickets: {} }, rows: [], prs: [] };
profile(RULE);
// Finding the machine's home row can read every repo, so a list with nothing to say never looks for it.
let looked = 0;
const home = () => { looked++; return batch; };
t('AC3 with every subscription owned there is no item, and no home row is looked for', `${NY.loginOwnerItems(home, env.DESK_HOME, at(2027, 1, 2)).length} ${looked}`, '0 0');
t('AC3 and desk-q counts none', NY.loginOwnerCount([batch], at(2027, 1, 2)), null);
deskEnv('subscription', 'owner', '3', '-');
let items = NY.loginOwnerItems(home,env.DESK_HOME, at(2027, 1, 2));
t('AC3 one item names the subscription with no owner', items.length, 1);
t('AC3 it is the machine\'s, put off in desk\'s home', items[0]?.dir, env.DESK_HOME);
t('AC3 desk-q counts it once, under the machine\'s home row', JSON.stringify(NY.loginOwnerCount([batch], at(2027, 1, 2))), JSON.stringify({ slug, shown: 1, putOff: 0 }));
t('AC3 it names it and the command', /^#3 \(me@example\.test\) has no owner, so this computer's login-owners rule does not permit it for pooling\. .*desk-env subscription owner <n> work\|personal for each$/.test(items[0]?.item.need ?? ''), true);
const answer = (action) => NY.record({ word: slug, ticket: 'login-owner', action, now: at(2027, 1, 2), repos: [batch], reads: null });
let said = answer('done');
t('AC3 done is taken, and the item stays while one has no owner', `${said.ok} ${/once every Claude subscription has one this item goes/.test(said.line)} ${NY.loginOwnerCount([batch], at(2027, 1, 2))?.shown}`, 'true true 1');
said = answer('not-now');
t('AC3 not-now puts it off in desk\'s home, and desk-q counts it as put off', `${said.ok} ${said.line.includes(env.DESK_HOME)} ${JSON.stringify(NY.loginOwnerCount([batch], at(2027, 1, 2)))}`, `true true ${JSON.stringify({ slug, shown: 0, putOff: 1 })}`);
profile(null);
t('AC3 with no rule set there is no item', NY.loginOwnerItems(home, env.DESK_HOME, at(2027, 1, 2)).length, 0);
profile(RULE);
r = deskEnv('subscription', 'list');
t('AC3 subscription list names it as not permitted', r.stdout.includes('No owner, so not permitted for pooling: #3 (me@example.test).'), true);

// ---- AC1, AC2: desk-q's Usage ---------------------------------------------------------------------
deskEnv('subscription', 'owner', '3', 'personal');
const Q = await import(join(BIN, 'desk-q-model.mjs'));
process.env.NO_COLOR = '1';
const lines = (now) => { const p = Q.usageParts([], { now }); return [...p.rows, ...p.foot].map((x) => (typeof x === 'string' ? x : x.line ?? '')).map((s) => s.replace(/\x1b\[[0-9;]*m/g, '')); };
let shown = lines(at(2027, 1, 2));
// A row's SUBSCRIPTION cell, 25 columns after its number: the label, cut to leave room for the owner.
const cells = () => shown.filter((l) => /^ {2}[ \d]{3}\S/.test(l)).map((l) => l.slice(5, 30).trim());
t('AC1 Usage shows the owner beside the label', cells().includes('me@example.t… · personal'), true);
t('AC4 both work folders show the one owner', cells().filter((c) => c === 'work@example.test · work').length, 2);
t('AC2 Usage says nothing of pooling before the day', shown.some((l) => /Pooling ended/.test(l)), false);
shown = lines(at(2027, 1, 5));
t('AC2 Usage shows one line saying the pooling ended', shown.filter((l) => /Pooling ended on Mon 4 Jan 2027/.test(l)).length, 1);
deskEnv('subscription', 'owner', '3', '-');
shown = lines(at(2027, 1, 5));
t('AC3 Usage marks the subscription with no owner', cells().includes('me@example.t… · no owner'), true);
// A row pinned to an account its folder is no longer signed in to: the label and the owner are both
// the pinned account's.
const beforePin = subsText();
writeFileSync(env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n'
  + '| `claude` | `home` | `~/.claude-logins/home` | `me@example.test` | `default` |\n\n'
  + '| Account | Owner |\n|---|---|\n| `me@example.test` | `personal` |\n| `work@example.test` | `work` |\n');
account(HOMEL, 'work@example.test');
shown = lines(at(2027, 1, 5));
t('AC1 a pinned row shows its own account\'s owner, not the one its folder is signed in to', cells().filter((c) => /^me@/.test(c)).join(), 'me@example.t… · personal');
account(HOMEL, 'me@example.test');
writeFileSync(env.DESK_SUBSCRIPTIONS, beforePin);

// ---- AC5: the login a start picks is the one it picks with no owners or rule ------------------------
const pick = (s) => { const d = L.roleDefault(s, 'coding'); const c = L.repoSubscription(s, { value: 'default', source: 'default' }); return `${d?.name} ${c.login?.name}`; };
const withOwners = L.readSubscriptions(env.DESK_SUBSCRIPTIONS);
t('AC5 the coding default and the default Claude login are the same with owners and a rule set', pick(withOwners), pick({ ...withOwners, owners: [] }));

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
