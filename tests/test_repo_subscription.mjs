// suite: repo subscription (config §3b Subscription; desk-env subscription, list and set; logins remove)
// layer: L2
// covers: desk/bin/desk-env.mjs desk/bin/logins.mjs desk/bin/needs-you-logins.mjs desk-config.md desk/bin/endpoint-subscriptions.mjs
// A scratch HOME with three Claude logins, each folder's .claude.json naming its account, a
// subscriptions file and three repo configs: resolution from DESK_SUBSCRIPTION, the row and the
// default; an unknown email; one login and no file; set and its refusals; remove refused for a repo's
// login; the list; the template row; the numbered list of Claude, Codex and OpenCode Go subscriptions
// with its roles, repo pins, Go rows and models; a fixture provider row in the table of endpoint
// subscriptions. Nothing reads this computer's logins or configs.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin', 'desk-env-cli.mjs');
const T = scratch('desk-repo-sub-');
const H = join(T, 'home');
const CFG = join(H, '.config', 'desk');
const SUBS = join(T, 'subscriptions.md');

// A Claude folder signed in to `email`; ~/.claude's account is in ~/.claude.json.
const account = (dir, email, json = join(dir, '.claude.json')) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(json, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: 'Max' } }));
};
account(join(H, '.claude'), 'ben.lavender@me.com', join(H, '.claude.json'));
account(join(H, '.claude-logins', 'login-3'), 'ben@voicepa.ai');
account(join(H, '.claude-logins', 'login-4'), 'ben@studia.io');
const SUBS_TEXT = '| Tool | Name | Folder | Rule |\n|---|---|---|---|\n'
  + '| `claude` | `default` | `~/.claude` | `default` |\n| `claude` | `login-3` | `~/.claude-logins/login-3` | `unused` |\n'
  + '| `claude` | `login-4` | `~/.claude-logins/login-4` | `unused` |\n';
writeFileSync(SUBS, SUBS_TEXT);

// A repo config whose §3b holds the Subscription row with `value`, or none for null.
const config = (slug, value) => {
  const dir = join(CFG, 'repos', slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'config.md');
  writeFileSync(path, ['# desk config', '', '## 0. Repo', '', '| Field | Value |', '|---|---|', `| GitHub repo | \`${slug.replace('__', '/')}\` |`, '',
    '## 3b. Cost and autonomy', '', '| Field | Recommended | Your setting |', '|---|---|---|',
    '| Usage pacing headroom (points) | `5` | `off` |',
    ...(value == null ? [] : [`| Subscription | \`default\` | \`${value}\` (a note) |`]),
    '| Check-in times | `08:00, 17:00` | `08:00` |', ''].join('\n'));
  return path;
};

const BASE = { ...process.env };
for (const k of ['DESK_SUBSCRIPTION', 'DESK_AUTOPILOT_WORKER', 'CLAUDE_CONFIG_DIR', 'DESK_CONFIG', 'DESK_REPO_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_BATCH', 'DESK_STATE', 'DESK_QUEUE', 'DESK_CONFIG_TEMPLATE']) delete BASE[k];
Object.assign(BASE, { HOME: H, DESK_CONFIG_ROOT: CFG, DESK_SUBSCRIPTIONS: SUBS, DESK_MACHINE: join(T, 'no-machine.md') });
const run = (args, env = {}) => {
  const r = spawnSync('node', [BIN, ...args], { cwd: T, encoding: 'utf8', env: { ...BASE, ...env } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
// `desk-env subscription` in a repo whose config is `path`: SUBSCRIPTION, FOLDER and SOURCE, or the exit and message.
const resolved = (path, env = {}) => {
  const r = run(['subscription'], { DESK_CONFIG: path, ...env });
  if (r.code !== 0) return `exit ${r.code}${r.out ? ` out=${r.out}` : ''}`;
  const kv = Object.fromEntries(r.out.split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^'|'$/g, '')]; }));
  return `${kv.SUBSCRIPTION} ${kv.FOLDER} ${kv.SOURCE}`;
};

const here = config('bigbenjoman__here', null);
t('AC1 no row: the Claude default, its folder, from default', resolved(here), 'ben.lavender@me.com ~/.claude default');
t('AC2 TODO row: as AC1', resolved(config('bigbenjoman__todo', 'TODO')), 'ben.lavender@me.com ~/.claude default');
const pinned = config('bigbenjoman__pinned', 'ben@studia.io');
t('AC3 the row: its account, folder, from the row', resolved(pinned), 'ben@studia.io ~/.claude-logins/login-4 row');
t('AC3 its CONFIG_DIR is the folder', run(['subscription'], { DESK_CONFIG: pinned }).out.includes(`CONFIG_DIR='${join(H, '.claude-logins', 'login-4')}'`), true);
t('AC4 DESK_SUBSCRIPTION wins over the row', resolved(pinned, { DESK_SUBSCRIPTION: 'ben@voicepa.ai' }), 'ben@voicepa.ai ~/.claude-logins/login-3 DESK_SUBSCRIPTION');
t('AC5 DESK_SUBSCRIPTION=default is the computer default', resolved(pinned, { DESK_SUBSCRIPTION: 'default' }), 'ben.lavender@me.com ~/.claude default');
t('AC6 the row matches any case', resolved(config('bigbenjoman__case', 'Ben@Studia.io')), 'ben@studia.io ~/.claude-logins/login-4 row');
const unknownPath = config('bigbenjoman__unknown', 'someone@example.com');
const unknown = run(['subscription'], { DESK_CONFIG: unknownPath });
t('AC7 an unknown email exits non-zero', unknown.code !== 0, true);
t('AC7 and prints no subscription', unknown.out, '');
t('AC7 its message names the row, the email and view 6', /§3b "Subscription" row/.test(unknown.err) && unknown.err.includes('someone@example.com') && /view 6/.test(unknown.err), true);
t('AC7 never the default', unknown.err.includes('never falls back to the default'), true);
t('AC7 an unknown DESK_SUBSCRIPTION names the variable', /DESK_SUBSCRIPTION names nobody@example.com/.test(run(['subscription'], { DESK_CONFIG: here, DESK_SUBSCRIPTION: 'nobody@example.com' }).err), true);
// AC8 with a home of its own holding one login and no file.
const ONE = join(T, 'one');
account(join(ONE, '.claude'), 'solo@example.com', join(ONE, '.claude.json'));
t('AC8 one login, no subscriptions file: its account and folder, from default', resolved(here, { HOME: ONE, DESK_SUBSCRIPTIONS: join(T, 'none.md') }), 'solo@example.com ~/.claude default');
t('--json: the same fields', JSON.stringify(JSON.parse(run(['subscription', '--json'], { DESK_CONFIG: pinned }).out)),
  JSON.stringify({ email: 'ben@studia.io', source: 'row', login: 'login-4', folder: '~/.claude-logins/login-4', configDir: join(H, '.claude-logins', 'login-4') }));

// ---- set
const row = (slug) => readFileSync(join(CFG, 'repos', slug, 'config.md'), 'utf8').split('\n').find((l) => l.startsWith('| Subscription |')) ?? null;
const forewatt = config('bigbenjoman__forewatt', null);
// A repo's Repos table row in the subscriptions file, or null.
const pinRow = (slug) => readFileSync(SUBS, 'utf8').split('\n').find((l) => l.startsWith(`| \`${slug}\` |`)) ?? null;
const set1 = run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@studia.io']);
t('AC9 set exits 0', set1.code, 0);
t('AC9 the pin is the account, in the Repos table: login-4 is bound to no account', pinRow('bigbenjoman__forewatt'), '| `bigbenjoman__forewatt` | `ben@studia.io` | `-` |');
t('AC9 the config is not written', row('bigbenjoman__forewatt'), null);
t('AC9 it reads back', resolved(forewatt), 'ben@studia.io ~/.claude-logins/login-4 row');
t('AC9 the output names the previous value', set1.out, 'bigbenjoman__forewatt: Subscription ben@studia.io (was default)');
t('DS-1275 AC4 the first set moved each row naming an account into the Repos table', ['bigbenjoman__pinned', 'bigbenjoman__case', 'bigbenjoman__unknown', 'bigbenjoman__todo'].map(pinRow).join(' / '),
  '| `bigbenjoman__pinned` | `ben@studia.io` | `-` | / | `bigbenjoman__case` | `ben@studia.io` | `-` | / | `bigbenjoman__unknown` | `someone@example.com` | `-` | / ');
const set2 = run(['subscription', 'set', 'bigbenjoman__forewatt', 'default']);
t('AC10 back to default: its row follows the default', pinRow('bigbenjoman__forewatt'), '| `bigbenjoman__forewatt` | `-` | `-` |');
t('AC10 names the email it was', set2.out, 'bigbenjoman__forewatt: Subscription default (was ben@studia.io)');
t('set leaves the config row as it was', (run(['subscription', 'set', 'bigbenjoman__pinned', 'BEN@voicepa.ai']), row('bigbenjoman__pinned')), '| Subscription | `default` | `ben@studia.io` (a note) |');
t('DS-1275 AC4 from then on the Repos table alone decides', resolved(pinned), 'ben@voicepa.ai ~/.claude-logins/login-3 row');
const before = readFileSync(forewatt, 'utf8');
const beforeSubs = readFileSync(SUBS, 'utf8');
const bad = run(['subscription', 'set', 'bigbenjoman__forewatt', 'someone@example.com']);
t('AC11 an unknown email exits non-zero', bad.code !== 0, true);
t('AC11 the config and the subscriptions file are unchanged', `${readFileSync(forewatt, 'utf8') === before} ${readFileSync(SUBS, 'utf8') === beforeSubs}`, 'true true');
t('AC11 the message names view 6', /view 6/.test(bad.err), true);
t('set refuses a repo with no config', run(['subscription', 'set', 'bigbenjoman__nope', 'default']).code !== 0, true);
const worker = run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@studia.io'], { DESK_AUTOPILOT_WORKER: '1' });
t('AC12 a worker is refused', worker.code !== 0 && /refused in an autopilot worker/.test(worker.err), true);
t('AC12 and nothing changes', `${readFileSync(forewatt, 'utf8') === before} ${readFileSync(SUBS, 'utf8') === beforeSubs}`, 'true true');

// ---- logins remove refused for a repo's login
run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@studia.io']);
const pinnedText = readFileSync(SUBS, 'utf8');
const rm = run(['logins', 'remove', 'claude', 'login-4']);
t('AC13 remove exits non-zero', rm.code !== 0, true);
t('AC13 it names forewatt, and the other repo on it, as running on it', rm.err.split('\n')[0], 'logins: bigbenjoman__case, bigbenjoman__forewatt run on claude login-4, by their config\'s Subscription row: move them to another subscription first (desk-env subscription set <slug> <default|email>)');
t('AC13 the subscriptions file is unchanged', readFileSync(SUBS, 'utf8'), pinnedText);

// ---- an off subscription: no repo is pinned to it, and one a repo is pinned to is not turned off
account(join(H, '.claude-logins', 'login-5'), 'ben@personal.example');
const login4Row = '| `claude` | `login-4` | `~/.claude-logins/login-4` | `unused` |\n';
const OFF_TEXT = pinnedText.replace(login4Row, `${login4Row}| \`claude\` | \`login-5\` | \`~/.claude-logins/login-5\` | \`off\` |\n`);
writeFileSync(SUBS, OFF_TEXT);
const beforeOff = readFileSync(forewatt, 'utf8');
const offSet = run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@personal.example']);
t('a pin to an off subscription exits 4', offSet.code, 4);
t('and the config and the file are unchanged', `${readFileSync(forewatt, 'utf8') === beforeOff} ${readFileSync(SUBS, 'utf8') === OFF_TEXT}`, 'true true');
t('its message says it is off and names the command that sets it unused', offSet.err,
  'desk-env subscription set: ben@personal.example is off (claude login-5), so desk starts no new work on it: set it unused first (desk-env logins set claude login-5 unused); bigbenjoman__forewatt\'s pin is unchanged');
writeFileSync(`${SUBS}.bak`, 'the copy before\n');
const offPinned = run(['logins', 'set', 'claude', 'login-4', 'off']);
t('turning off a subscription repos are pinned to exits non-zero', offPinned.code !== 0, true);
t('it names both repos and the command that moves them', offPinned.err.split('\n')[0], 'logins: bigbenjoman__case, bigbenjoman__forewatt run on claude login-4, by their config\'s Subscription row: move them to another subscription first (desk-env subscription set <slug> <default|email>)');
t('the subscriptions file and its .bak are unchanged', `${readFileSync(SUBS, 'utf8') === OFF_TEXT} ${readFileSync(`${SUBS}.bak`, 'utf8')}`, 'true the copy before\n');
t('an off subscription set unused', run(['logins', 'set', 'claude', 'login-5', 'unused']).code, 0);
t('can then be pinned to', `${run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@personal.example']).code} ${resolved(forewatt)}`, '0 ben@personal.example ~/.claude-logins/login-5 row');
run(['subscription', 'set', 'bigbenjoman__forewatt', 'ben@studia.io']);
t('a subscription no repo is pinned to is turned off', `${run(['logins', 'set', 'claude', 'login-5', 'off']).code} ${readFileSync(SUBS, 'utf8').includes('| `claude` | `login-5` | `~/.claude-logins/login-5` | `off` |')}`, '0 true');
writeFileSync(SUBS, SUBS_TEXT);

// ---- list
for (const s of ['bigbenjoman__here', 'bigbenjoman__todo', 'bigbenjoman__pinned', 'bigbenjoman__case', 'bigbenjoman__unknown', 'bigbenjoman__forewatt']) config(s, null);
config('bigbenjoman__voicepa', 'ben@voicepa.ai');
config('bigbenjoman__pr-ninja', null);
config('bigbenjoman__forewatt', 'someone@example.com');
const entries = (env = {}) => JSON.parse(run(['subscription', 'list', '--json'], env).out).repos
  .filter((e) => ['bigbenjoman__voicepa', 'bigbenjoman__pr-ninja', 'bigbenjoman__forewatt'].includes(e.slug))
  .map((e) => `${e.slug}=${e.coding}:${e.coding_pinned}`).join(' ');
// #1 ~/.claude, #2 login-3, #3 login-4, #4 the Codex default desk adds; forewatt's email is no login's.
const want14 = 'bigbenjoman__forewatt=null:true bigbenjoman__pr-ninja=1:false bigbenjoman__voicepa=2:true';
t('AC14 one entry per repo: slug, its coding subscription, whether pinned', entries(), want14);
t('AC14 every configured repo is listed', JSON.parse(run(['subscription', 'list', '--json']).out).repos.length, 8);
t('AC15 DESK_SUBSCRIPTION does not reach the list', entries({ DESK_SUBSCRIPTION: 'ben@studia.io' }), want14);
const rm3 = run(['logins', 'remove', 'claude', 'login-3']).err;
t('remove names only the repos on that login', /: bigbenjoman__voicepa runs on claude login-3/.test(rm3) && !rm3.includes('forewatt'), true);
writeFileSync(SUBS, SUBS_TEXT);
// ---- issue-1642 AC3: cloud-trust, the first-run prompts a cloud start of this repo would wait on
const CK = join(T, 'code', 'widgets');
mkdirSync(CK, { recursive: true });
const onStudia = config('bigbenjoman__widgets', 'ben@studia.io');
const trustOf = (dir, projects) => { const f = join(dir, '.claude.json'); const j = JSON.parse(readFileSync(f, 'utf8')); writeFileSync(f, JSON.stringify({ ...j, projects })); };
const ct = run(['subscription', 'cloud-trust'], { DESK_CONFIG: onStudia, DESK_REPO_ROOT: CK });
t('issue-1642 AC3 an untrusted checkout prints the command that answers it, from the checkout, under its login',
  ct.out, `login-4: a cloud start would wait on the folder-trust dialog ("Is this a project you created or one you trust?"). Run this once in a terminal: cd ${CK} && CLAUDE_CONFIG_DIR=~/.claude-logins/login-4 claude, then choose "Yes, I trust this folder", and exit`);
t('issue-1642 AC3 and exits 1', ct.code, 1);
trustOf(join(H, '.claude-logins', 'login-4'), { [CK]: { hasTrustDialogAccepted: true } });
const ct2 = run(['subscription', 'cloud-trust'], { DESK_CONFIG: onStudia, DESK_REPO_ROOT: CK });
t('issue-1642 AC3 a trusted one has nothing to answer', `${ct2.code} ${ct2.out}`, `0 login-4: ${CK} is trusted, nothing to answer`);
const SUBS_FB = join(T, 'subscriptions-fallback.md');
writeFileSync(SUBS_FB, SUBS_TEXT.replace('| `login-3` | `~/.claude-logins/login-3` | `unused` |', '| `login-3` | `~/.claude-logins/login-3` | `fallback` |'));
trustOf(H, { [CK]: { hasTrustDialogAccepted: true } });
const ct3 = run(['subscription', 'cloud-trust'], { DESK_CONFIG: here, DESK_REPO_ROOT: CK, DESK_SUBSCRIPTIONS: SUBS_FB });
t('DS-1724 a repo on the default is checked under the default alone, never a retired fallback', `${ct3.out.split('\n').map((l) => l.split(':')[0]).join(',')} ${ct3.code}`, 'default 0');

// ---- issue-1780: a switch checks the new login's first-run answers for the repo's checkout
// A repo config with §2 Primary repo root `checkout`, §3b Subscription `value` and Worker location `where`.
const withRoot = (slug, checkout, value = 'default', where = 'cloud') => {
  const p = config(slug, value);
  writeFileSync(p, readFileSync(p, 'utf8').replace('## 3b.', `## 2. Paths on your machine\n\n| Field | Value | Notes |\n|---|---|---|\n| Primary repo root | \`${checkout}\` | x |\n\n## 3b.`)
    .replace('| Check-in times', `| Worker location | \`local\` | \`${where}\` |\n| Check-in times`));
  return p;
};
const CK_T = join(T, 'code', 'trusted'), CK_U = join(T, 'code', 'untrusted');
for (const d of [CK_T, CK_U]) mkdirSync(d, { recursive: true });
trustOf(join(H, '.claude-logins', 'login-4'), { [CK]: { hasTrustDialogAccepted: true }, [CK_T]: { hasTrustDialogAccepted: true } });
withRoot('bigbenjoman__trusted', CK_T);
withRoot('bigbenjoman__untrusted', CK_U);
const sw1 = run(['subscription', 'set', 'bigbenjoman__trusted', 'ben@studia.io']);
t('issue-1780 AC1 a switch to a login that trusts the checkout prints only the switch', `${sw1.code} ${sw1.out}`, '0 bigbenjoman__trusted: Subscription ben@studia.io (was default)');
const sw2 = run(['subscription', 'set', 'bigbenjoman__untrusted', 'ben@voicepa.ai']);
const CK_L = join(T, 'code', 'local-only');
mkdirSync(CK_L, { recursive: true });
withRoot('bigbenjoman__local-only', CK_L, 'default', 'local');
t('issue-1780 a repo whose workers run on this computer has nothing to trust for the cloud', run(['subscription', 'set', 'bigbenjoman__local-only', 'ben@voicepa.ai']).out, 'bigbenjoman__local-only: Subscription ben@voicepa.ai (was default)');
t('issue-1780 AC2 a switch to one that does not still applies', `${sw2.code} ${pinRow('bigbenjoman__untrusted')}`, '0 | `bigbenjoman__untrusted` | `ben@voicepa.ai` | `-` |');
t('issue-1780 AC2 and prints the one-time command from the checkout', sw2.out.split('\n')[1],
  `bigbenjoman__untrusted: claude login-3 has not answered the folder-trust dialog ("Is this a project you created or one you trust?") for ${CK_U}, so until it does that repo's cloud-eligible tickets run on this computer and /desk-needs-you lists it. Run this once in a terminal: cd ${CK_U} && CLAUDE_CONFIG_DIR=~/.claude-logins/login-3 claude, then choose "Yes, I trust this folder", and exit`);
// The needs-you items, one a login, read in a child with this scratch HOME and config.
const NY = join(ROOT, 'desk', 'bin', 'needs-you.mjs');
const trustItemsNow = () => {
  const js = `const m = await import(${JSON.stringify(NY)}); const b = (slug) => ({ slug, stateDir: ${JSON.stringify(T)}, q: { tickets: {} } });`
    + ` console.log(JSON.stringify(m.trustItems([b('bigbenjoman__trusted'), b('bigbenjoman__untrusted')]).map((s) => [s.t.key, s.r.slug, s.item.need])));`;
  const r = spawnSync('node', ['--input-type=module', '-e', js], { cwd: T, encoding: 'utf8', env: BASE });
  return r.status === 0 ? JSON.parse(r.stdout) : `exit ${r.status}: ${r.stderr}`;
};
const items = trustItemsNow();
t('issue-1780 AC2 one needs-you item, for the login that has not trusted a repo, in that repo\'s batch', JSON.stringify(items.map(([k, s]) => `${k}@${s}`)), JSON.stringify(['login-trust:login-3@bigbenjoman__untrusted']));
t('issue-1780 AC2 it names the repo and its command', items[0][2].startsWith('claude login-3 has not trusted bigbenjoman__untrusted, so a cloud start there would wait') && items[0][2].endsWith(`bigbenjoman__untrusted: cd ${CK_U} && CLAUDE_CONFIG_DIR=~/.claude-logins/login-3 claude, then choose "Yes, I trust this folder", and exit`), true);
trustOf(join(H, '.claude-logins', 'login-3'), { [CK_U]: { hasTrustDialogAccepted: true } });
t('issue-1780 AC2 once trusted the item goes', JSON.stringify(trustItemsNow()), '[]');

// ---- DS-1275: one numbered list of Claude, Codex and OpenCode Go subscriptions, two roles, repo pins
// A file of three pinned Claude logins, two Codex logins and one Go row, and the bench's Go key; fakes
// for `claude auth status` (a folder's status.json) and `codex login status` (a folder's signed-in file).
const FB = join(T, 'bin');
mkdirSync(FB, { recursive: true });
writeFileSync(join(FB, 'claude'), '#!/bin/sh\nd="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"\n[ -f "$d/status.json" ] || { echo \'{"loggedIn": false}\'; exit 1; }\ncat "$d/status.json"\n');
writeFileSync(join(FB, 'codex'), '#!/bin/sh\nd="${CODEX_HOME:-$HOME/.codex}"\n[ -f "$d/signed-in" ] || { echo \'Not logged in\'; exit 1; }\necho \'Logged in\'\n');
chmodSync(join(FB, 'claude'), 0o755);
chmodSync(join(FB, 'codex'), 0o755);
const signedIn = (name, email) => { const d = join(H, '.claude-logins', name); account(d, email); writeFileSync(join(d, 'status.json'), JSON.stringify({ loggedIn: true, email })); };
signedIn('c1', 'a@x.io'); signedIn('c2', 'b@x.io'); signedIn('c3', 'c@x.io');
for (const n of ['cx1', 'cx2']) { mkdirSync(join(H, '.codex-logins', n), { recursive: true }); writeFileSync(join(H, '.codex-logins', n, 'signed-in'), ''); }
const U = join(T, 'usage');
mkdirSync(U, { recursive: true });
writeFileSync(join(U, 'bench-providers.json'), JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://opencode.ai/inference/go/anthropic', key_file: 'opencode-go.key' } } }));
writeFileSync(join(U, 'bench-results.jsonl'), `${JSON.stringify({ at: '2026-12-01T09:00:00Z', report: 'r1', arms: [{ arm: 'go-kimi', model: 'opencode-go/kimi-k3.1-pro' }, { arm: 'opus', model: 'claude-opus-5-5' }] })}\n`);
// OpenCode's model list as GET https://opencode.ai/inference/go/v1/models answered on 2026-12-02: its
// shape and four of its 35 entries, one of each type; the other fields of an entry are not read.
const MODELS = join(T, 'models.json');
writeFileSync(MODELS, JSON.stringify({ object: 'list', data: [
  { id: 'kimi-k3.1-pro', object: 'model', owned_by: 'opencode', type: 'chat', go: {} },
  { id: 'glm-5.3', object: 'model', owned_by: 'opencode', type: 'chat', go: {} },
  { id: 'jev-1.14', object: 'model', owned_by: 'opencode', type: 'decision', go: {} },
  { id: 'text-embedding-3-small', object: 'model', owned_by: 'opencode', type: 'embedding', go: {} }] }));
const S2 = join(T, 'subscriptions-ds1275.md');
const TABLE = ['| Tool | Name | Folder | Account | Rule |', '|---|---|---|---|---|',
  '| `claude` | `c1` | `~/.claude-logins/c1` | `a@x.io` | `default` |', '| `claude` | `c2` | `~/.claude-logins/c2` | `b@x.io` | `unused` |',
  '| `claude` | `c3` | `~/.claude-logins/c3` | `c@x.io` | `unused` |', '| `codex` | `cx1` | `~/.codex-logins/cx1` | `-` | `default` |',
  '| `codex` | `cx2` | `~/.codex-logins/cx2` | `-` | `unused` |', '| `opencode-go` | `gmail` | `~/.config/desk/opencode-logins/gmail.key` | `-` | `unused` |'].join('\n');
writeFileSync(S2, `${TABLE}\n\n## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| \`gmail\` | \`ben@x.io\` | \`Go Plus\` | \`-\` |\n`);
const webCfg = config('acme__studia-web', 'b@x.io');
config('acme__ai-agents', null);
const ENV = { DESK_SUBSCRIPTIONS: S2, DESK_USAGE_DIR: U, PATH: `${FB}:${process.env.PATH}`, DESK_OPENCODE_MODELS_URL: pathToFileURL(MODELS).href };
const sub = (args, env = {}) => run(['subscription', ...args], { ...ENV, ...env });
const listed = () => JSON.parse(sub(['list', '--json']).out);
const repoOf = (l, slug) => l.repos.find((r) => r.slug === slug);
const first = listed();
const rows = first.subscriptions;
t('DS-1275 AC1 seven rows, numbered 1 to 7 in list order', rows.map((r) => `${r.n}:${r.kind}:${r.name}`).join(' '),
  '1:claude:c1 2:claude:c2 3:claude:c3 4:codex:cx1 5:codex:cx2 6:opencode-go:gmail 7:opencode-go:opencode-go');
t('DS-1275 AC1 each with kind, name, account, plan, model, coding and reviews role', rows.every((r) => ['kind', 'name', 'account', 'plan', 'model', 'coding', 'reviews'].every((k) => k in r)), true);
t('DS-1275 AC1 a Claude row: its account and plan', `${rows[0].account} ${rows[0].plan} ${rows[0].model}`, 'a@x.io Max null');
t('DS-1275 AC1 a Go row: its account, plan and model', `${rows[5].account} ${rows[5].plan} ${rows[5].model}`, 'ben@x.io Go Plus null');
// #2 is pinned too: studia-web's row (AC4 below).
t('DS-1275 AC3 the Claude default codes and the Codex default reviews', rows.map((r) => `${r.coding ?? '-'}/${r.reviews ?? '-'}`).join(' '), 'default/- pinned/- -/- -/default -/- -/- -/-');
const migrated = readFileSync(S2, 'utf8');
t('DS-1275 AC3 and nothing else changes: every row stays where it was', migrated.includes(TABLE), true);
t('DS-1275 the bench key is kept as the first Go subscription\'s row', migrated.includes(`| \`opencode-go\` | \`opencode-go\` | \`${join(U, 'opencode-go.key')}\` | \`-\` | \`unused\` |`), true);
t('DS-1275 AC4 the repo\'s row pin is now its coding pin in subscriptions.md', migrated.includes('| `acme__studia-web` | `claude c2` | `-` |'), true);
writeFileSync(webCfg, readFileSync(webCfg, 'utf8').replace('`b@x.io`', '`c@x.io`'));
t('DS-1275 AC4 from then on subscriptions.md alone decides it', `${repoOf(listed(), 'acme__studia-web').coding} ${repoOf(listed(), 'acme__studia-web').coding_pinned}`, '2 true');
const text = sub(['list']).out;
t('DS-1275 the list names both defaults', text.includes('Coding uses #1 Claude c1 (a@x.io). Reviews use #4 Codex cx1.'), true);
t('DS-1275 the list numbers each row', /^7 +OpenCode Go +opencode-go /m.test(text), true);

// A refusal: non-zero, naming why, saying nothing changed.
const unchanged = (r, why) => r.code !== 0 && r.err.includes(why) && r.err.endsWith('nothing changed');
let snap = readFileSync(S2, 'utf8');
t('DS-1277 a Go subscription with no model is refused as the coding default', unchanged(sub(['default', 'coding', '6']), '#6 opencode-go gmail codes with no model yet: choose a benched one first (desk-env subscription model 6 <model>)') && readFileSync(S2, 'utf8') === snap, true);
const c4 = sub(['set', 'studia-web', 'coding', '4']);
t('DS-1304 AC6 a Codex subscription is accepted as a coding pin', `${c4.code} ${c4.out.split('\n').at(-1)} ${repoOf(listed(), 'acme__studia-web').coding}`, '0 acme__studia-web: coding pinned to #4 codex cx1 (was claude c2) 4');
sub(['set', 'studia-web', 'coding', '2']);
const dc4 = sub(['default', 'coding', '4']);
t('DS-1304 AC6 and as the coding default', `${dc4.code} ${dc4.out.split('\n').at(-1)}`, '0 coding: #4 codex cx1 is the default; #1 claude c1 no longer is');
t('DS-1304 AC6 it codes by default, the Codex default still reviewing', listed().subscriptions.slice(0, 5).map((r) => `${r.coding ?? '-'}/${r.reviews ?? '-'}`).join(' '), '-/- pinned/- -/- default/default -/-');
t('DS-1304 AC6 the file records it in its Coding table', readFileSync(S2, 'utf8').includes('| Coding default |\n|---|\n| `codex cx1` |'), true);
const rmc = run(['logins', 'remove', 'codex', 'cx1'], ENV);
t('DS-1304 the Codex coding default cannot be removed', rmc.code !== 0 && /is the (coding|Codex) default/.test(rmc.err), true);
const dc1 = sub(['default', 'coding', '1']);
t('DS-1304 a Claude login as the coding default drops the Coding table', `${dc1.code} ${readFileSync(S2, 'utf8').includes('## Coding')} ${listed().subscriptions[0].coding}`, '0 false default');
sub(['set', 'studia-web', 'coding', '5']);
const rm5 = run(['logins', 'remove', 'codex', 'cx2'], ENV);
t('DS-1304 a Codex login pinned only for coding cannot be removed, naming the repo', `${rm5.code !== 0} ${rm5.err.includes('acme__studia-web')}`, 'true true');
sub(['set', 'studia-web', 'coding', '2']);
snap = readFileSync(S2, 'utf8');
t('DS-1279 a Go subscription with no model is refused as a reviews pin', unchanged(sub(['set', 'ai-agents', 'reviews', '6']), '#6 opencode-go gmail codes with no model yet') && readFileSync(S2, 'utf8') === snap, true);
const r2 = sub(['default', 'reviews', '2']);
t('DS-1279 AC4 a Claude subscription is accepted as the reviews default', `${r2.code} ${r2.out.split('\n').at(-1)}`, '0 reviews: #2 claude c2 is the default; #4 codex cx1 no longer is');
t('DS-1279 AC4 it reviews by default, and the Claude default still codes', listed().subscriptions.slice(0, 4).map((r) => `${r.coding ?? '-'}/${r.reviews ?? '-'}`).join(' '), 'default/- pinned/default -/- -/-');
t('DS-1279 AC4 the file records it in its Reviews table', readFileSync(S2, 'utf8').includes('| Reviews default |\n|---|\n| `claude c2` |'), true);
const rm2 = run(['logins', 'remove', 'claude', 'c2'], ENV);
t('DS-1279 the Claude reviews default cannot be removed', rm2.code !== 0 && rm2.err.includes('is the reviews default'), true);
snap = readFileSync(S2, 'utf8');
const d3 = sub(['default', 'coding', '3']);
t('DS-1275 AC5 3 becomes the coding default and the previous default loses it', `${d3.code} ${d3.out.split('\n').at(-1)} ${listed().subscriptions.slice(0, 3).map((r) => r.coding ?? '-').join(',')}`,
  '0 coding: #3 claude c3 is the default; #1 claude c1 no longer is -,pinned,default');
const d5 = sub(['default', 'reviews', '5']);
t('DS-1275 AC6 5 becomes the reviews default', `${d5.code} ${listed().subscriptions.slice(3, 5).map((r) => r.reviews ?? '-').join(',')}`, '0 -,default');
const p1 = sub(['set', 'studia-web', 'coding', '1']);
t('DS-1275 AC9 studia-web codes on 1', `${p1.code} ${p1.out.split('\n').at(-1)} ${repoOf(listed(), 'acme__studia-web').coding}`, '0 acme__studia-web: coding pinned to #1 claude c1 (was claude c2) 1');
const p2 = sub(['set', 'studia-web', 'coding', 'default']);
t('DS-1275 AC10 back to the default removes the pin', `${p2.code} ${repoOf(listed(), 'acme__studia-web').coding_pinned} ${repoOf(listed(), 'acme__studia-web').coding}`, '0 false 3');
t('DS-1275 AC10 its row stays, following the default, so its config row is not read again', readFileSync(S2, 'utf8').includes('| `acme__studia-web` | `-` | `-` |'), true);
// A repo set up once the Repos table is made: its config row decides until the next list moves it there.
const lateCfg = config('acme__late', 'a@x.io');
t('DS-1275 AC4 a repo set up later runs on its config row\'s account', resolved(lateCfg, ENV), 'a@x.io ~/.claude-logins/c1 row');
t('DS-1275 AC4 the next list moves it into the Repos table, by name as c1 is bound to a@x.io', `${repoOf(listed(), 'acme__late').coding} ${readFileSync(S2, 'utf8').includes('| `acme__late` | `claude c1` | `-` |')}`, '1 true');
writeFileSync(lateCfg, readFileSync(lateCfg, 'utf8').replace('`a@x.io`', '`b@x.io`'));
t('DS-1275 AC4 and from then on its row there decides', resolved(lateCfg, ENV), 'a@x.io ~/.claude-logins/c1 row');
// c1 is bound to a@x.io: signed in to another account, its by-name pin takes no work, as an email pin.
account(join(H, '.claude-logins', 'c1'), 'z@x.io');
t('DS-1275 a by-name pin to a folder now signed in to another account resolves to no login', resolved(lateCfg, ENV), 'exit 4');
account(join(H, '.claude-logins', 'c1'), 'a@x.io');
const p4 = sub(['set', 'ai-agents', 'reviews', '4']);
t('DS-1275 AC11 ai-agents is reviewed by 4', `${p4.code} ${repoOf(listed(), 'acme__ai-agents').reviews} ${repoOf(listed(), 'acme__ai-agents').reviews_pinned}`, '0 4 true');
t('DS-1275 a repo coded and reviewed on two subscriptions is not the same reviewer', repoOf(listed(), 'acme__ai-agents').same_reviewer, false);
const keep = readFileSync(S2, 'utf8');
writeFileSync(S2, keep.replace('| `acme__ai-agents` | `-` | `codex cx1` |', '| `acme__ai-agents` | `codex cx1` | `codex cx1` |'));
t('DS-1275 AC12 a repo whose coding and reviews are one subscription carries same_reviewer', repoOf(listed(), 'acme__ai-agents').same_reviewer, true);
writeFileSync(S2, keep);
rmSync(join(H, '.codex-logins', 'cx2', 'signed-in'));
snap = readFileSync(S2, 'utf8');
t('DS-1275 AC19 a signed-out subscription is refused as a pin, naming why', unchanged(sub(['set', 'ai-agents', 'reviews', '5']), '#5 codex cx2 is signed out: sign it in, in another terminal: CODEX_HOME=') && readFileSync(S2, 'utf8') === snap, true);
const add = sub(['add', 'opencode-go', 'work-kimi']);
t('DS-1275 AC13 a Go subscription is added, printing its key file', `${add.code} ${add.out.split('\n').at(-1)}`, '0 #8 opencode-go work-kimi: added. Put its API key in ~/.config/desk/opencode-logins/work-kimi.key, open to you only (chmod 600); desk never shows it.');
t('DS-1275 AC2 it is numbered after the last, and every number stays the same', listed().subscriptions.map((r) => `${r.n}:${r.name}`).join(' '), '1:c1 2:c2 3:c3 4:cx1 5:cx2 6:gmail 7:opencode-go 8:work-kimi');
// A file listing no Codex login: the Codex default desk adds keeps its number when a row is added.
const S3 = join(T, 'subscriptions-no-codex.md');
writeFileSync(S3, `${TABLE.split('\n').slice(0, 3).join('\n')}\n`);
const numbersIn = () => JSON.parse(sub(['list', '--json'], { DESK_SUBSCRIPTIONS: S3 }).out).subscriptions.map((r) => `${r.n}:${r.kind}:${r.name}`).join(' ');
t('DS-1275 AC2 a file with no Codex row: the Codex default desk adds is numbered after it', numbersIn(), '1:claude:c1 2:codex:default 3:opencode-go:opencode-go');
sub(['add', 'opencode-go', 'w3'], { DESK_SUBSCRIPTIONS: S3 });
t('DS-1275 AC2 and an added row is numbered after the last, moving none', numbersIn(), '1:claude:c1 2:codex:default 3:opencode-go:opencode-go 4:opencode-go:w3');
mkdirSync(join(CFG, 'opencode-logins'), { recursive: true });
writeFileSync(join(CFG, 'opencode-logins', 'work-kimi.key'), 'not-a-key');
const rm8 = sub(['remove', '8']);
t('DS-1275 AC14 its row is removed and the line says the key file was kept', `${rm8.code} ${rm8.out.split('\n').at(-1)}`, '0 #8 opencode-go work-kimi: removed; its key file ~/.config/desk/opencode-logins/work-kimi.key is kept, and is not read again');
t('DS-1275 AC14 the key file left on disk does not bring it back', `${listed().subscriptions.length} ${existsSync(join(CFG, 'opencode-logins', 'work-kimi.key'))}`, '7 true');
const models = sub(['models', '6']);
t('DS-1275 AC15 each chat model OpenCode offers, benched or not', `${models.code} ${models.out}`, '0 opencode-go/kimi-k3.1-pro  benched\nopencode-go/glm-5.3  not benched');
const m16 = sub(['model', '6', 'opencode-go/kimi-k3.1-pro']);
t('DS-1275 AC16 a benched model is set', `${m16.code} ${listed().subscriptions[5].model}`, '0 opencode-go/kimi-k3.1-pro');
snap = readFileSync(S2, 'utf8');
t('DS-1275 AC17 a model with no bench result is refused', unchanged(sub(['model', '6', 'opencode-go/glm-5.3']), 'opencode-go/glm-5.3 has not been benched') && readFileSync(S2, 'utf8') === snap, true);
t('DS-1275 AC18 a Claude or Codex subscription takes no model', unchanged(sub(['model', '1', 'opencode-go/kimi-k3.1-pro']), 'only an OpenCode Go subscription takes a model') && unchanged(sub(['model', '4', 'x']), 'only an OpenCode Go subscription takes a model'), true);
const refused = ['set ai-agents reviews 4', 'default coding 1', 'add opencode-go w2', 'remove 6', 'model 6 opencode-go/kimi-k3.1-pro'].map((c) => {
  const r = sub(c.split(' '), { DESK_AUTOPILOT_WORKER: '1' });
  return r.code === 4 && r.err === `desk-env subscription ${c.split(' ')[0]}: refused in an autopilot worker; this change is the user's to confirm.`;
});
t('DS-1275 AC20 every write command exits 4 in a worker, saying so', `${refused.join(',')} ${readFileSync(S2, 'utf8') === snap}`, 'true,true,true,true,true true');

// ---- A Go subscription's account and plan, set by hand, its plan one the newest bench
// report's plan table names. Its own usage dir, so the bench rows the rest of this file reads stay as they are.
const U2 = join(T, 'usage-plans');
mkdirSync(U2, { recursive: true });
const PLANS = join(U2, 'plans.json');
const goPlan = (plan, size) => ({ provider: 'OpenCode', plan, price: 10, currency: 'USD', read: '2026-12-01', url: 'https://opencode.ai/docs/go',
  windows: [{ name: 'monthly', hours: 720, size, unit: 'usd' }], serves: [{ model: 'opencode-go/kimi-k3.1-pro' }] });
writeFileSync(PLANS, JSON.stringify({ plans: [goPlan('Go', 12), goPlan('Go Plus', 60), { provider: 'Anthropic', plan: 'Max', price: 100, currency: 'USD', read: '2026-12-01', serves: [{ model: 'claude-opus-5-5' }] }] }));
writeFileSync(join(U2, 'bench-results.jsonl'), [{ at: '2026-11-01T09:00:00Z', report: 'r0', plans: join(U2, 'old-plans.json'), arms: [] },
  { at: '2026-12-01T09:00:00Z', report: 'r1', plans: PLANS, arms: [{ arm: 'go-kimi', model: 'opencode-go/kimi-k3.1-pro' }] }].map((l) => JSON.stringify(l)).join('\n') + '\n');
const subP = (args) => sub(args, { DESK_USAGE_DIR: U2 });
const goSix = () => listed().subscriptions[5];
const pl = subP(['plan', '6', 'go']);
t('DS-1696 AC1 a plan the table names is recorded in its spelling, and the list shows it', `${pl.code} ${pl.out.split('\n').at(-1)} ${goSix().plan}`, '0 #6 opencode-go gmail: plan Go Go');
t('DS-1696 AC1 under PLAN in the text list', /^6 +OpenCode Go +gmail +ben@x\.io +Go +opencode-go\/kimi-k3\.1-pro /m.test(sub(['list']).out), true);
t('DS-1696 AC1 the file\'s OpenCode Go table holds it', readFileSync(S2, 'utf8').includes('| `gmail` | `ben@x.io` | `Go` | `opencode-go/kimi-k3.1-pro` |'), true);
const ac = subP(['account', '6', 'Ben.Go@X.io']);
t('DS-1696 AC2 an account is recorded, lower case, and the list shows it under ACCOUNT', `${ac.code} ${ac.out.split('\n').at(-1)} ${goSix().account}`, '0 #6 opencode-go gmail: account ben.go@x.io ben.go@x.io');
t('DS-1696 AC2 in the text list too', /^6 +OpenCode Go +gmail +ben\.go@x\.io +Go /m.test(sub(['list']).out), true);
snap = readFileSync(S2, 'utf8');
t('DS-1696 AC4 a plan the table does not name is refused, naming the Go plans it knows', unchanged(subP(['plan', '6', 'Ultra']), '"Ultra" is not a plan the newest bench report\'s plan table names: choose one of Go, Go Plus') && readFileSync(S2, 'utf8') === snap, true);
t('DS-1696 AC4 with no plan table, a plan is refused saying why', unchanged(sub(['plan', '6', 'Go']), 'desk knows no OpenCode Go plan yet: no bench report names a plan table') && readFileSync(S2, 'utf8') === snap, true);
t('DS-1696 an account that is not an email is refused', unchanged(subP(['account', '6', 'ben']), '"ben" is not an email address') && readFileSync(S2, 'utf8') === snap, true);
t('DS-1696 a Claude or Codex subscription takes neither by hand', unchanged(subP(['plan', '1', 'Go']), 'only an OpenCode Go subscription takes its plan by hand') && unchanged(subP(['account', '4', 'a@x.io']), 'only an OpenCode Go subscription takes its account by hand'), true);
t('DS-1696 both exit 4 in a worker, saying so', ['plan 6 Go', 'account 6 a@x.io'].every((c) => {
  const r = sub(c.split(' '), { DESK_USAGE_DIR: U2, DESK_AUTOPILOT_WORKER: '1' });
  return r.code === 4 && r.err === `desk-env subscription ${c.split(' ')[0]}: refused in an autopilot worker; this change is the user's to confirm.`;
}) && readFileSync(S2, 'utf8') === snap, true);
subP(['account', '6', 'ben@x.io']);
subP(['plan', '6', 'Go Plus']);
snap = readFileSync(S2, 'utf8');

// ---- DS-1277: a Go subscription codes, as the coding default or a repo's pin
const gmailKey = join(CFG, 'opencode-logins', 'gmail.key');
t('DS-1277 a Go subscription with no key is refused as the coding default', unchanged(sub(['default', 'coding', '6']), `#6 opencode-go gmail has no key desk can use: the key file ${gmailKey} does not exist`) && readFileSync(S2, 'utf8') === snap, true);
writeFileSync(gmailKey, 'k-gmail\n');
chmodSync(gmailKey, 0o644);
t('DS-1277 a key file others can read is refused, as a worker\'s spawn would refuse it', unchanged(sub(['default', 'coding', '6']), `#6 opencode-go gmail has no key desk can use: the key file ${gmailKey} is open to group or others (mode 644): chmod 600`) && readFileSync(S2, 'utf8') === snap, true);
chmodSync(gmailKey, 0o600);
t('DS-1277 a Go subscription takes no model OpenCode Go does not serve, so its key goes to no other provider', unchanged(sub(['model', '6', 'zai/glm-5']), 'zai/glm-5 is not an OpenCode Go model') && readFileSync(S2, 'utf8') === snap, true);
const g6 = sub(['default', 'coding', '6']);
t('DS-1277 AC11 a Go subscription is accepted as the coding default', `${g6.code} ${g6.out.split('\n').at(-1)}`, '0 coding: #6 opencode-go gmail is the default; #3 claude c3 no longer is');
t('DS-1277 AC11 its row says default, and the Claude default keeps its own', readFileSync(S2, 'utf8').includes('| `opencode-go` | `gmail` | `~/.config/desk/opencode-logins/gmail.key` | `-` | `default` |')
  && readFileSync(S2, 'utf8').includes('| `claude` | `c3` | `~/.claude-logins/c3` | `c@x.io` | `default` |'), true);
// #1 stays pinned: acme__late codes on it.
t('DS-1277 AC11 the list shows it coding, and the Claude default no longer', listed().subscriptions.map((r) => r.coding ?? '-').join(','), 'pinned,-,-,-,-,default,-');
const aiCfg = join(CFG, 'repos', 'acme__ai-agents', 'config.md');
const goSub = run(['subscription', '--json'], { ...ENV, DESK_CONFIG: aiCfg });
t('DS-1277 AC1 a repo following the default resolves to the Go subscription, its key file and model', `${goSub.code} ${goSub.out && JSON.stringify(JSON.parse(goSub.out))}`,
  '0 {"email":"ben@x.io","source":"default","kind":"opencode-go","name":"gmail","keyFile":"~/.config/desk/opencode-logins/gmail.key","model":"opencode-go/kimi-k3.1-pro"}');
t('DS-1277 AC2 a repo pinned to a Claude subscription keeps it', resolved(lateCfg, ENV), 'a@x.io ~/.claude-logins/c1 row');
const back = sub(['default', 'coding', '2']);
t('DS-1277 a Claude subscription made the coding default takes it back from the Go one', `${back.code} ${back.out.split('\n').at(-1)} ${listed().subscriptions.map((r) => r.coding ?? '-').join(',')}`,
  '0 coding: #2 claude c2 is the default; #6 opencode-go gmail no longer is pinned,default,-,-,-,-,-');
t('DS-1277 and the Go row is unused again', readFileSync(S2, 'utf8').includes('| `opencode-go` | `gmail` | `~/.config/desk/opencode-logins/gmail.key` | `-` | `unused` |'), true);
const pinGo = sub(['set', 'ai-agents', 'coding', '6']);
t('DS-1277 a Go subscription is accepted as a repo\'s coding pin', `${pinGo.code} ${JSON.parse(run(['subscription', '--json'], { ...ENV, DESK_CONFIG: aiCfg }).out).name}`, '0 gmail');

// ---- a repo's coding pin while the Claude login it codes on is at a usage limit. #2 is the default,
// acme__studia-web follows it, acme__late is pinned to #1; c4 is a second folder on c2's account.
signedIn('c4', 'b@x.io');
{
  const { noteLimit } = await import('../desk/bin/usage-probe.mjs');
  const full = (...names) => {
    for (const n of ['c1', 'c2']) rmSync(join(U, `probe.${n}.until`), { force: true });
    for (const n of names) noteLimit({ tool: 'claude', name: n, configDir: join(H, '.claude-logins', n) }, { type: 'seven_day', resetsAt: Math.floor(Date.now() / 1000) + 3600 }, U);
  };
  const base = readFileSync(S2, 'utf8');
  const web = (...args) => sub(['set', 'acme__studia-web', ...args]);
  const late = (...args) => sub(['set', 'acme__late', ...args]);
  const refusedFor = (r, name, stays) => r.code !== 0 && readFileSync(S2, 'utf8') === base && r.err.startsWith(`desk-env subscription set: claude ${name} is at the weekly usage limit until `)
    && r.err.endsWith(` UTC, and desk does not rotate Claude logins around a usage limit: it stays ${stays} until then`);
  const took = (r) => { const ok = `${r.code} ${readFileSync(S2, 'utf8') !== base}${r.code ? ` ${r.err}` : ''}`; writeFileSync(S2, base); return ok; };
  full('c2');
  t('with the default at its limit, a coding pin to another Claude account by number is refused', refusedFor(web('coding', '3'), 'c2', 'the default'), true);
  t('and by email', refusedFor(web('c@x.io'), 'c2', 'the default'), true);
  t('a reviews pin to another Claude account is allowed', took(web('reviews', '3')), '0 true');
  t('a coding pin to Codex is allowed', took(web('coding', '4')), '0 true');
  t('and to OpenCode Go', took(web('coding', '6')), '0 true');
  t('and to the limited login itself, which moves nothing', took(web('coding', '2')), '0 true');
  writeFileSync(S2, base.replace('| `claude` | `c3` | `~/.claude-logins/c3` | `c@x.io` |', '| `claude` | `c4` | `~/.claude-logins/c4` | `b@x.io` |'));
  t('and to another folder on the same account', took(web('coding', '3')), '0 true');
  t('a repo pinned to a login with room moves onto the limited default as before', took(late('coding', 'default')), '0 true');
  full('c1');
  t('with a repo\'s pinned login at its limit, unpinning it to the Claude default is refused', refusedFor(late('coding', 'default'), 'c1', 'acme__late\'s coding pin'), true);
  t('and in the email form', refusedFor(late('default'), 'c1', 'acme__late\'s coding pin'), true);
  t('and a pin to a third account by email', refusedFor(late('c@x.io'), 'c1', 'acme__late\'s coding pin'), true);
  t('a repo on another login is free to move', took(web('coding', '3')), '0 true');
  full();
  t('with no limit, the pin moves as before', [took(web('coding', '3')), took(web('c@x.io')), took(late('coding', 'default')), took(late('default'))].join(), '0 true,0 true,0 true,0 true');
}

// ---- A fixture provider row in the table of endpoint subscriptions; its subscriptions list
// with that row's label and are added under its key folder.
const S4 = join(T, 'subscriptions-ds1763.md');
writeFileSync(S4, `${['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| `claude` | `default` | `~/.claude` | `default` |',
  '| `test-provider` | `tp1` | `~/.config/desk/test-logins/tp1.key` | `unused` |'].join('\n')}\n`);
const TP = { DESK_SUBSCRIPTIONS: S4, DESK_TEST_ENDPOINT_SUBSCRIPTIONS: JSON.stringify([{ kind: 'test-provider', label: 'Test Provider', short: 'Test', keys: 'test-logins' }]) };
t('DS-1763 without the row, its subscription is left out', JSON.parse(run(['subscription', 'list', '--json'], { DESK_SUBSCRIPTIONS: S4 }).out).errors.some((e) => e.includes('tool "test-provider" is not one of')), true);
const tpAdd = run(['subscription', 'add', 'test-provider', 'tp2'], TP);
t('DS-1763 AC3 a subscription is added under the row\'s key folder', `${tpAdd.code} ${tpAdd.out.split('\n').at(-1)}`,
  '0 #4 test-provider tp2: added. Put its API key in ~/.config/desk/test-logins/tp2.key, open to you only (chmod 600); desk never shows it.');
const tpRows = JSON.parse(run(['subscription', 'list', '--json'], TP).out).subscriptions.filter((r) => r.kind === 'test-provider');
t('DS-1763 AC3 both list, each with its key file in the row\'s key folder', tpRows.map((r) => `${r.n}:${r.name}:${r.folder}:${r.model}`).join(' '),
  '2:tp1:~/.config/desk/test-logins/tp1.key:null 4:tp2:~/.config/desk/test-logins/tp2.key:null');
const tpText = run(['subscription', 'list'], TP).out;
t('DS-1763 AC3 the text list gives the row\'s label', /^2 +Test Provider +tp1 /m.test(tpText) && /^4 +Test Provider +tp2 /m.test(tpText), true);
t('DS-1763 AC3 and where each reads its key', tpText.includes('Each Test Provider subscription reads its key from its Folder; desk never shows it.\n  #2 tp1: ~/.config/desk/test-logins/tp1.key\n  #4 tp2: ~/.config/desk/test-logins/tp2.key'), true);
t('DS-1763 the file gains no OpenCode Go table for it', readFileSync(S4, 'utf8').includes('## OpenCode Go'), false);

// Removing one endpoint kind leaves another kind on the same key file in place.
const S5 = join(T, 'subscriptions-shared-key.md');
writeFileSync(S5, `${['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| `claude` | `default` | `~/.claude` | `default` |',
  '| `opencode-go` | `go1` | `~/.config/desk/test-logins/shared.key` | `unused` |',
  '| `test-provider` | `tp1` | `~/.config/desk/test-logins/shared.key` | `unused` |'].join('\n')}\n`);
const SHARED_TP = { ...TP, DESK_SUBSCRIPTIONS: S5 };
const sharedBefore = JSON.parse(run(['subscription', 'list', '--json'], SHARED_TP).out).subscriptions;
const sharedN = sharedBefore.find((r) => r.kind === 'test-provider').n;
const sharedRemove = run(['subscription', 'remove', String(sharedN)], SHARED_TP);
const sharedAfter = JSON.parse(run(['subscription', 'list', '--json'], SHARED_TP).out).subscriptions;
t('DS-1763 removing a fixture provider succeeds', sharedRemove.code, 0);
t('DS-1763 removal leaves the OpenCode Go row on the shared key file', sharedAfter.some((r) => r.kind === 'opencode-go' && r.name === 'go1'), true);
t('DS-1763 removal takes only the selected fixture provider', sharedAfter.some((r) => r.kind === 'test-provider'), false);

// Reserved login kinds and duplicate endpoint kinds cannot change how subscription rows are read.
const S6 = join(T, 'subscriptions-reserved-kinds.md');
writeFileSync(S6, `${['| Tool | Name | Folder | Rule |', '|---|---|---|---|', '| `claude` | `c1` | `~/.claude` | `default` |',
  '| `codex` | `x1` | `~/.codex` | `unused` |', '| `test-provider` | `tp1` | `~/.config/desk/test-logins/tp1.key` | `unused` |'].join('\n')}\n`);
const RESERVED_TP = { DESK_SUBSCRIPTIONS: S6, DESK_TEST_ENDPOINT_SUBSCRIPTIONS: JSON.stringify([
  { kind: 'claude', label: 'Wrong Claude', short: 'Wrong', keys: 'wrong-claude' },
  { kind: 'codex', label: 'Wrong Codex', short: 'Wrong', keys: 'wrong-codex' },
  { kind: 'test-provider', label: 'Test Provider', short: 'Test', keys: 'test-logins' },
  { kind: 'test-provider', label: 'Duplicate Provider', short: 'Duplicate', keys: 'duplicate-logins' },
]) };
const reservedRows = JSON.parse(run(['subscription', 'list', '--json'], RESERVED_TP).out).subscriptions;
t('DS-1763 a test row cannot reclassify a Claude login', reservedRows.find((r) => r.name === 'c1')?.folder, '~/.claude');
t('DS-1763 a test row cannot reclassify a Codex login', reservedRows.find((r) => r.name === 'x1')?.folder, '~/.codex');
const reservedText = run(['subscription', 'list'], RESERVED_TP).out;
t('DS-1763 a duplicate test kind keeps the first row', reservedText.includes('Test Provider') && !reservedText.includes('Duplicate Provider'), true);

// ---- the template
const TEMPLATE = readFileSync(join(ROOT, 'desk-config.md'), 'utf8');
const s3b = (TEMPLATE.split(/^## 3b\. /m)[1] ?? '').split(/^## /m)[0];
const tRow = s3b.split('\n').find((l) => l.startsWith('| Subscription |')) ?? '';
t('AC16 the template §3b has a Subscription row recommending default', tRow.startsWith('| Subscription | `default` | `TODO` ('), true);
t('AC16 its note says unset is default', /Unset is `default`\) \|$/.test(tRow), true);
const fresh = join(T, 'fresh.md');
writeFileSync(fresh, TEMPLATE);
t('AC16 a config set up from the template resolves to the default', resolved(fresh), 'ben.lavender@me.com ~/.claude default');

console.log(fails ? `${fails} FAIL` : 'all checks passed');
process.exit(fails ? 1 : 0);
