// suite: desk-ui subscription writes (PUT /api/repos/<slug>/coding, POST /api/logins: desk-env's
// commands, its refusals as written, the add-subscription sign-in and the change stream told at once)
// layer: L1
// covers: desk/bin/desk-ui.mjs
// The server on a throwaway HOME, DESK_HOME and DESK_CONFIG_ROOT and a free port, with DESK_UI_TEST_BIN
// holding a desk-env.mjs stub that records its argv and answers as ctl.json says, and a stub in place of
// osascript, so no Terminal opens and nothing touches your real subscriptions or configs.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';
import { call as callPort, freePort } from './local-http.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('desk-ui-subs-');
const HOME = join(T, 'home');
const STUBS = join(T, 'bin');
Object.assign(process.env, { HOME, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_UI_TEST_BIN: STUBS, DESK_UI_STUB_DIR: T, DESK_SUBSCRIPTIONS: join(T, 'config', 'subscriptions.md') });
// The login the suite's caller runs on counts as one of this computer's (claudeLogins), which would move
// the folder an add takes: a desk worker has one, CI has none.
delete process.env.CLAUDE_CONFIG_DIR;
mkdirSync(HOME, { recursive: true });
writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const TOKEN = ['tok', 'e5'.repeat(30)].join('');
mkdirSync(process.env.DESK_CONFIG_ROOT, { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
for (const [slug, port] of [['acme__desk-skills', 3800], ['acme__studia-web', 3700]]) {
  const root = join(T, 'checkouts', slug);
  mkdirSync(root, { recursive: true });
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'),
    `## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | \`${root}\` |\n\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`${port}\` |\n`);
  mkdirSync(join(process.env.DESK_HOME, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_HOME, 'repos', slug, 'queue.json'), JSON.stringify({ version: 1, batch: 'w', concurrency: 2, tickets: {} }));
}
// Multi-account rules, as a computer that has pinned its accounts has them, and work-1's folder: an add
// counts only logins whose folders exist.
mkdirSync(join(HOME, '.claude-logins', 'work-1'), { recursive: true });
writeFileSync(process.env.DESK_SUBSCRIPTIONS, '# Subscriptions\n\n| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| claude | work-1 | ~/.claude-logins/work-1 | ben@studia.example | default |\n');

// desk-env's stub: each call keyed by its first two words (logins set, subscription set, logins check, …).
mkdirSync(STUBS, { recursive: true });
writeFileSync(join(STUBS, 'desk-env.mjs'), `import { appendFileSync, readFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const dir = process.env.DESK_UI_STUB_DIR;
let c = {};
try { c = JSON.parse(readFileSync(dir + '/ctl.json', 'utf8'))[argv.slice(0, 2).join(' ')] ?? {}; } catch {}
appendFileSync(dir + '/calls.jsonl', JSON.stringify(argv) + '\\n');
if (c.sleep) await new Promise((r) => setTimeout(r, c.sleep));
process.stdout.write(c.stdout ?? 'ok\\n');
process.stderr.write(c.stderr ?? '');
process.exit(c.exit ?? 0);
`);
const ctl = (o) => writeFileSync(join(T, 'ctl.json'), JSON.stringify(o));
const calls = () => (existsSync(join(T, 'calls.jsonl')) ? readFileSync(join(T, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
ctl({});

const { makeServer, signInArgs, ADD_WAIT_MS } = await import('../desk/bin/desk-ui.mjs');
const opened = [];
let builds = 0;
let clock = Date.now();
const PORT = await freePort();
const ORIGIN = `http://127.0.0.1:${PORT}`;
const call = (method, path, opts) => callPort(PORT, method, path, opts);
// The change stream builds no model here: only how often a write tells it to rebuild is counted.
const srv = makeServer({ p: PORT, log: () => {},
  signin: async (command) => { opened.push(command); return 0; },
  events: { now: () => clock, build: async () => { throw new Error('no model in this suite'); }, onBuild: () => { builds += 1; }, onError: () => {}, roots: () => [] } });
await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
const ex = await call('POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
const auth = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
const write = async (method, path, body) => { const r = await call(method, path, { headers: auth, body: JSON.stringify(body) }); let json = null; try { json = JSON.parse(r.text); } catch { /* not JSON */ } return { status: r.status, json }; };
const post = (path, body) => write('POST', path, body);
const toDefault = (slug) => write('PUT', `/api/repos/${slug}/coding`, { subscription: 'default' });
const settle = () => new Promise((r) => setTimeout(r, 400));

// ---- AC1, AC2: putting a repo back on the default runs desk-env subscription set (test_desk_ui_usage.mjs pins one)
const SET = 'acme__desk-skills: coding default (was ops@studia.example)\n';
ctl({ 'subscription set': { stdout: SET } });
const b0 = builds;
const r1 = await toDefault('acme__desk-skills');
t('AC2 it runs desk-env subscription set <slug> coding default', calls().at(-1), ['subscription', 'set', 'acme__desk-skills', 'coding', 'default']);
t('AC1 it answers 200 with desk-env\'s output', [r1.status, r1.json?.exit, r1.json?.stdout], [200, 0, SET]);
await settle();
t('AC12 a write that took tells the change stream at once', builds > b0, true);
const ran = calls().length;
t('DS-1884 AC3 the old pin by email, which could name another owner\'s, is gone and runs nothing', [(await post('/api/repos/acme__desk-skills/subscription', { to: 'ops@studia.example' })).status, calls().length], [405, ran]);

// ---- AC7: desk's refusal of an off subscription, as written
const OFF = "desk-env subscription set: ben@personal.example is off (claude work-3), so desk starts no new work on it: set it unused first (desk-env logins set claude work-3 unused); acme__studia-web's config is unchanged\n";
ctl({ 'subscription set': { exit: 4, stdout: '', stderr: OFF } });
const b7 = builds;
const r7 = await toDefault('acme__studia-web');
t('AC7 a refused pin is 409 with desk\'s text as written', [r7.status, r7.json], [409, { exit: 4, stdout: '', stderr: OFF }]);
await settle();
t('AC7 a refused write does not rebuild the stream', builds, b7);

// ---- AC3, AC4, AC5, AC6: the card writes
ctl({});
const r3 = await post('/api/logins', { op: 'default', tool: 'claude', name: 'work-2' });
t('AC3 Make default runs desk-env logins default claude work-2', [r3.status, calls().at(-1)], [200, ['logins', 'default', 'claude', 'work-2']]);
const r4 = await post('/api/logins', { op: 'set', tool: 'claude', name: 'work-3', rule: 'off' });
t('AC4 Turn off runs desk-env logins set claude work-3 off', [r4.status, calls().at(-1)], [200, ['logins', 'set', 'claude', 'work-3', 'off']]);
const PINNED = "logins: studia-web, ai-agents run on claude work-2, by their config's Subscription row: move them to another subscription first (desk-env subscription set <slug> <default|email>)\n";
ctl({ 'logins set': { exit: 1, stdout: '', stderr: PINNED }, 'logins remove': { exit: 1, stdout: '', stderr: PINNED } });
const r5 = await post('/api/logins', { op: 'set', tool: 'claude', name: 'work-2', rule: 'off' });
t('AC5 turning off a pinned subscription is 409 with desk\'s refusal naming both repos', [r5.status, r5.json?.stderr], [409, PINNED]);
const r6 = await post('/api/logins', { op: 'remove', tool: 'claude', name: 'work-2' });
t('AC6 removing it runs desk-env logins remove claude work-2 and is 409 with the refusal', [r6.status, calls().at(-1), r6.json?.stderr], [409, ['logins', 'remove', 'claude', 'work-2'], PINNED]);
ctl({ 'logins set': { exit: 2, stdout: '', stderr: 'usage: …\n' } });
t('a usage error is 500, not a refusal', (await post('/api/logins', { op: 'set', tool: 'claude', name: 'work-2', rule: 'unused' })).status, 500);
ctl({});

// Nothing outside the fixed commands runs.
const before = calls().length;
for (const [name, path, body] of [
  ['an op desk-env has but Desk does not offer', '/api/logins', { op: 'fee', tool: 'claude', name: 'work-2' }],
  ['a tool that is neither', '/api/logins', { op: 'remove', tool: 'gpt', name: 'work-2' }],
  ['a Codex subscription, which Desk does not change', '/api/logins', { op: 'set', tool: 'codex', name: 'default', rule: 'off' }],
  ['a name that reads as a flag', '/api/logins', { op: 'remove', tool: 'claude', name: '--json' }],
  ['a rule Desk does not set', '/api/logins', { op: 'set', tool: 'claude', name: 'work-2', rule: 'fallback' }],
  ['a rule on default', '/api/logins', { op: 'default', tool: 'claude', name: 'work-2', rule: 'off' }],
  ['a check with nothing being added', '/api/logins', { op: 'check', tool: 'claude', name: 'login-9' }],
  ['a check naming no tool', '/api/logins', { op: 'check', name: 'login-9' }],
  ['adding a Codex subscription with no name', '/api/logins', { op: 'add', tool: 'codex' }],
  ['adding a Codex subscription under a name that reads as a path', '/api/logins', { op: 'add', tool: 'codex', name: '../x' }],
  ['adding an OpenCode Go subscription by signing in', '/api/logins', { op: 'add', tool: 'opencode-go', name: 'work-kimi' }],
  ['adding under a name of its own', '/api/logins', { op: 'add', tool: 'claude', name: '../x' }],
]) t(`${name} is 400`, (await post(path, body)).status, 400);
t('none of them ran a command or opened Terminal', [calls().length - before, opened.length], [0, 0]);

// ---- AC8 to AC11: adding a subscription
const a = await post('/api/logins', { op: 'add', tool: 'claude' });
t('AC8 Add opens Terminal on the next folder\'s sign-in command', [a.status, opened], [200, ['CLAUDE_CONFIG_DIR=~/.claude-logins/login-2 claude']]);
t('AC8 and answers with the command to show', a.json, { name: 'login-2', folder: '~/.claude-logins/login-2', command: 'CLAUDE_CONFIG_DIR=~/.claude-logins/login-2 claude', then: '/login', opened: true, wait_ms: ADD_WAIT_MS });
t('AC8 osascript gets the command as its one argument, outside the script', signInArgs('CLAUDE_CONFIG_DIR=~/x claude').at(-1), 'CLAUDE_CONFIG_DIR=~/x claude');
const dir = join(HOME, '.claude-logins', 'login-2');
const listing = (logins) => ({ 'logins check': { stdout: JSON.stringify({ file: 'x', exists: true, errors: [], logins, usable: [] }) } });
ctl(listing([{ tool: 'claude', name: 'work-1', configDir: join(HOME, '.claude-logins', 'work-1'), state: 'signed in', liveEmail: 'ben@studia.example' }]));
const w = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
t('AC9 not signed in yet: waiting, read with desk-env logins check --json --folder <it>', [w.json?.state, calls().at(-1)], ['waiting', ['logins', 'check', '--json', '--folder', 'login-2']]);
ctl({ ...listing([{ tool: 'claude', name: 'login-2', configDir: dir, rule: 'standby', state: 'not set up', liveEmail: 'new@studia.example', email: 'new@studia.example', plan: 'Max 5x', pinnable: true, sameAs: null }]) });
const b10 = builds;
const s10 = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
t('AC10 signed in: pinned to its account, unused, with logins pin', calls().at(-1), ['logins', 'pin', 'claude', 'login-2']);
t('AC10 and the sheet is told it signed in', s10.json, { name: 'login-2', folder: '~/.claude-logins/login-2', email: 'new@studia.example', plan: 'Max 5x', ran: 'desk-env logins pin claude login-2', state: 'signed-in' });
await settle();
t('AC10 the stream is told, so it appears as Unused', builds > b10, true);
t('AC10 once added, the name is no longer being added', (await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' })).status, 400);

// AC11: the wait runs out, the sign-in is another login's account, or the check fails.
await post('/api/logins', { op: 'add', tool: 'claude' });
ctl(listing([]));
clock += ADD_WAIT_MS;
t('AC11 no sign-in after the wait fails as timed out', (await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' })).json?.state === 'failed' && true, true);
clock = Date.now();
await post('/api/logins', { op: 'add', tool: 'claude' });
ctl(listing([{ tool: 'claude', name: 'login-2', configDir: dir, state: 'not set up', liveEmail: 'ben@studia.example', pinnable: false, sameAs: 'work-1' }]));
const same = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
t('AC11 signed in to an account another login has fails, naming it', [same.json?.state, same.json?.why, same.json?.same_as, same.json?.email], ['failed', 'same', 'work-1', 'ben@studia.example']);
// DS-1884 AC3: the same, where work-1 is another owner's: only their (made-up) Models snapshot names it.
{
  const { publish } = await import('../desk/bin/models-store.mjs');
  const { modelsDir } = await import('../desk/bin/usage-files.mjs');
  const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const at = new Date(clock - 60_000).toISOString();
  const rec = (n, fields) => ({ id: id(n), version: 1, owner: 'employer', captured_at: at, ...fields });
  const made = publish('employer', { v: 1, owner: 'employer', aliases: [], windows: [], observations: [],
    models: [rec(1, { publisher: 'glint', release: 'pro', weight_licence: 'MIT', lifecycle: 'active' })],
    routes: [rec(2, { model_id: id(1), provider: 'anthropic', path: 'glint/pro', harness: 'claude', harness_version: '1', effort: 'high', tools: ['Bash'], context: 200000, region: 'eu' })],
    pools: [rec(3, { provider: 'anthropic' })],
    entitlements: [rec(4, { route_id: id(2), pool_id: id(3), subscription: { kind: 'claude', name: 'work-1' }, source: 'subscriptions file', status: 'active', observed_at: at, expires_at: new Date(clock + 86_400_000).toISOString() })] }, { now: clock });
  t('DS-1884 the made-up snapshot is sound', made.problems, []);
  const ownerFile = join(process.env.DESK_CONFIG_ROOT, 'models-owner');
  writeFileSync(ownerFile, 'acme\n');
  await post('/api/logins', { op: 'add', tool: 'claude' });
  t('DS-1884 AC3 signed in to another owner\'s account fails, naming neither their login nor its account', (await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' })).json,
    { name: 'login-2', folder: '~/.claude-logins/login-2', state: 'failed', why: 'same', email: null, same_as: null });
  await post('/api/logins', { op: 'add', tool: 'claude' });
  ctl({ 'logins check': { exit: 4, stdout: '', stderr: 'logins: claude work-1 could not be checked\n' } });
  const failed = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
  t('DS-1884 AC3 nor does a check that fails name it', [failed.json?.why, /work-1/.test(JSON.stringify(failed.json))], ['check', false]);
  rmSync(ownerFile);
  rmSync(modelsDir('employer'), { recursive: true });
}
await post('/api/logins', { op: 'add', tool: 'claude' });
ctl({ 'logins check': { exit: 4, stdout: '', stderr: 'logins: the subscriptions file has rows desk cannot read\n' } });
const bad = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
t('AC11 a check that fails gives desk\'s output as written', [bad.json?.state, bad.json?.why, bad.json?.stderr], ['failed', 'check', 'logins: the subscriptions file has rows desk cannot read\n']);

// AC11: the new folder's own check errors; and that check, ending its attempt, leaves an add made meanwhile.
await post('/api/logins', { op: 'add', tool: 'claude' });
ctl({ 'logins check': { ...listing([{ tool: 'claude', name: 'login-2', configDir: dir, state: 'error', why: 'claude did not answer within 20s' }])['logins check'], sleep: 300 } });
const older = post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
await new Promise((r) => setTimeout(r, 100));
await post('/api/logins', { op: 'add', tool: 'claude' });
const err = (await older).json;
t('AC11 the new folder\'s check erroring fails with desk\'s text, not a wait', [err?.state, err?.why, err?.stderr], ['failed', 'error', 'claude did not answer within 20s']);
ctl(listing([]));
t('an older check ending its attempt leaves the add made while it ran', (await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' })).json?.state, 'waiting');

// ---- DS-1286 AC7: a Codex subscription, named, is signed in the same way
// ~/.codex exists, and the file lists a Codex login-3 whose folder is gone: desk-q's add counts only
// logins whose folders exist (codexLogins), so it takes login-2, and so must this one.
mkdirSync(join(HOME, '.codex'), { recursive: true });
writeFileSync(process.env.DESK_SUBSCRIPTIONS, `${readFileSync(process.env.DESK_SUBSCRIPTIONS, 'utf8')}| codex | login-3 | ~/.codex-logins/login-3 |  | unused |\n`);
opened.length = 0;
const cx = await post('/api/logins', { op: 'add', tool: 'codex', name: 'work-codex' });
const cxDir = join(HOME, '.codex-logins', 'login-2');
t('AC7 adding Codex takes the folder desk-q\'s add takes, not counting a listed login whose folder is gone', [cx.status, cx.json?.name], [200, 'login-2']);
t('AC7 adding Codex opens Terminal on its folder\'s codex login', opened, ['CODEX_HOME=~/.codex-logins/login-2 codex login']);
t('AC7 and answers with the command to show, and nothing to type after it', [cx.json?.command, cx.json?.then], ['CODEX_HOME=~/.codex-logins/login-2 codex login', null]);
t('AC7 the folder is made now, holding its name as its label', existsSync(cxDir) ? readFileSync(join(cxDir, 'desk-label'), 'utf8') : null, 'work-codex\n');
// The Claude add of login-2 above is still waiting: each tool's add is its own.
const cxRow = { tool: 'codex', name: 'login-2', configDir: cxDir, rule: 'standby', source: 'found', state: 'signed in', email: 'ops@studia.example', plan: 'Pro', pinnable: false, sameAs: null };
ctl(listing([cxRow]));
const before2 = calls().length;
t('AC7 the Claude add\'s check of login-2 does not read the Codex login-2', (await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' })).json?.state, 'waiting');
t('AC7 and writes nothing', calls().slice(before2).filter((c) => c[1] !== 'check'), []);
ctl(listing([{ ...cxRow, tool: 'claude' }]));
t('AC7 a Claude row is not taken for the Codex folder', (await post('/api/logins', { op: 'check', tool: 'codex', name: 'login-2' })).json?.state, 'waiting');
ctl(listing([cxRow]));
const cs = await post('/api/logins', { op: 'check', tool: 'codex', name: 'login-2' });
t('AC7 signed in, a found folder (standby, as the file exists) is added unused with logins set codex <name> unused', [cs.json?.state, cs.json?.ran, calls().at(-1)],
  ['signed-in', 'desk-env logins set codex login-2 unused', ['logins', 'set', 'codex', 'login-2', 'unused']]);
ctl(listing([{ tool: 'claude', name: 'login-2', configDir: dir, rule: 'unused', source: 'file', state: 'signed in', email: 'x@studia.example', pinnable: false, sameAs: null }]));
const before3 = calls().length;
const listedAlready = await post('/api/logins', { op: 'check', tool: 'claude', name: 'login-2' });
t('AC7 the Claude add is still there, and one the file lists already writes nothing', [listedAlready.json?.state, listedAlready.json?.ran, calls().slice(before3).filter((c) => c[1] !== 'check')], ['signed-in', null, []]);

const audit = readFileSync(join(HOME, '.desk-autopilot', 'ui', 'audit.jsonl'), 'utf8');
t('every command is in the audit log', ['"subscription","set"', '"logins","remove"', '"<sign-in>"', '"logins","pin"'].every((s) => audit.includes(s)), true);

srv.close();
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
