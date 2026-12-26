// suite: desk-ui Usage & costs figures and the server's usage probe loop
// layer: L2
// budget: 80 DS-1884 (80 logins of another owner's, each through desk-env's own commands and the server; 43 CPU s in a local run)
// covers: desk/bin/desk-ui-probes.mjs desk/bin/desk-q-model.mjs desk/bin/desk-ui-events.mjs desk/bin/desk-ui.mjs desk/bin/desk-q.mjs desk/bin/subscription-owners.mjs desk/bin/models-owner.mjs desk/bin/desk-ui-models.mjs
// desk-q-model's subscriptionsJson against a subscriptions file, each Claude login's .claude.json and
// probe log and each repo's Subscription row, on a fixed clock under a throwaway HOME; the probe loop's
// heartbeat and rounds with a stub probe; and desk-q's screen leaving its probes to a fresh heartbeat
// and making them itself with the heartbeat stale or gone.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-ui-usage-');
const H = join(T, 'home');
mkdirSync(join(T, 'bin'));
writeFileSync(join(T, 'bin', 'launchctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const env = { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'),
  DESK_LOCK_DIR: join(T, 'locks'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_PLATFORM: 'darwin',
  DESK_SKILLS_DIR: join(T, 'skills'), PATH: `${join(T, 'bin')}:${process.env.PATH}` };
for (const k of ['DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_BATCH',
  'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'DESK_SUBSCRIPTION', 'COLORFGBG', 'COLORTERM', 'NO_COLOR', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DESK_AUTOPILOT_WORKER']) delete process.env[k];
Object.assign(process.env, env);
const PERSONAL = join(H, '.claude-logins', 'personal'), WORK = join(H, '.claude-logins', 'work'), SPARE = join(H, '.claude-logins', 'spare');
for (const d of [env.DESK_LOCK_DIR, env.DESK_USAGE_DIR, join(H, '.claude'), PERSONAL, WORK, SPARE]) mkdirSync(d, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
const account = (path, email, plan) => writeFileSync(path, JSON.stringify({ oauthAccount: { emailAddress: email, planDisplayName: plan } }));
account(join(PERSONAL, '.claude.json'), 'ben@studia.example', 'Max 20x');
account(join(WORK, '.claude.json'), 'ops@studia.example', 'Max 5x');
account(join(SPARE, '.claude.json'), 'ben@personal.example', 'Pro');

// Thursday 26 November 2026, 10:05 local.
const FIXED = new Date(2026, 10, 26, 10, 5).getTime();
const at = (d, h, m) => Math.round(new Date(2026, 10, d, h, m).getTime() / 1000);
const MIN = 60000;

function config(slug, sub = null) {
  const dir = join(env.DESK_CONFIG_ROOT, 'repos', slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.md'),
    `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n${sub ? `| Subscription | \`default\` | \`${sub}\` |\n` : ''}`);
}
function queue(slug, ready, more = {}) {
  const q = join(env.DESK_HOME, 'repos', slug, 'queue.json');
  mkdirSync(dirname(q), { recursive: true });
  const tickets = {};
  for (let i = 1; i <= ready; i++) tickets[`K-${i}`] = { key: `K-${i}`, state: 'triaged' };
  writeFileSync(q, JSON.stringify({ version: 1, batch: slug.split('__')[1], concurrency: 2, tickets, ...more }));
}
const subscriptions = (rows) => writeFileSync(env.DESK_SUBSCRIPTIONS,
  `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n${rows.map((r) => `| ${r.map((c) => `\`${c}\``).join(' | ')} |`).join('\n')}\n`);
function claudeReading(key, five, seven, ago = MIN) {
  const path = join(env.DESK_USAGE_DIR, `probe.${key}.log`);
  writeFileSync(path, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
    five_hour: { utilization: five[0], resetsAt: five[1] }, seven_day: { utilization: seven[0], resetsAt: seven[1] } } } })}\n`);
  utimesSync(path, (FIXED - ago) / 1000, (FIXED - ago) / 1000);
}

subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'off']]);
config('studia__desk-skills'); queue('studia__desk-skills', 3);
config('studia__studia-web', 'ops@studia.example');
config('studia__ai-agents', 'ops@studia.example');
config('studia__studia-reports', 'old@studia.example');
claudeReading('personal', [0.32, at(26, 13, 10)], [0.88, at(1 + 30, 8, 0)]);
claudeReading('work', [0.04, at(26, 14, 55)], [0.12, at(27, 11, 0)], 30 * MIN);

const Q = await import(join(BIN, 'desk-q.mjs'));
const P = await import(join(BIN, 'desk-ui-probes.mjs'));
const { appendPassDecisions, passRecord } = await import(join(BIN, 'pass-decisions.mjs'));

// ---- the figures the screen draws
let repos = Q.loadRepos(FIXED);
let s = Q.subscriptionsJson(repos, { now: FIXED });
// Home follows role defaults, including two accounts from one provider and a shared account.
const originalSubs = readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
for (const name of ['work', 'personal']) {
  writeFileSync(env.DESK_SUBSCRIPTIONS, `${originalSubs}\n## Reviews\n\n| Reviews default |\n|---|\n| claude ${name} |\n`);
  const home = Q.homeJson(Q.loadRepos(FIXED), { now: FIXED }).usage.defaults;
  t(`DS-1906 ${name} reviewer resolves in the home snapshot`, home.map((x) => [x.role, x.account, x.also_reviewer]),
    name === 'work' ? [['Reviewer', 'ops@studia.example', false], ['Default coder', 'ben@studia.example', false]]
      : [['Default coder', 'ben@studia.example', true]]);
  t(`DS-1906 ${name} readings stay with their account`, home.map((x) => x.windows.seven_day?.pct), name === 'work' ? [12, 88] : [88]);
  t(`DS-1906 ${name} unavailable monthly reading stays absent`, home.every((x) => x.windows.monthly === null), true);
  const lines = Q.usageLines({ defaults: home }, { now: FIXED });
  t(`DS-1906 ${name} Queue draws each role once`, lines.length, home.length);
}
writeFileSync(env.DESK_SUBSCRIPTIONS, originalSubs);
const byEmail = (list, e) => list.find((x) => x.email === e);
t('AC1 the default is ben@studia.example, its 7-day window at 88% with its reset', [s.default_email, byEmail(s.claude, 'ben@studia.example').reading.seven_day],
  ['ben@studia.example', { pct: 88, resets_at: at(31, 8, 0) * 1000 }]);
t('the default card carries its name, plan, folder and badge', (({ name, plan, folder, badge, is_default, off }) => ({ name, plan, folder, badge, is_default, off }))(byEmail(s.claude, 'ben@studia.example')),
  { name: 'personal', plan: 'Max 20x', folder: '~/.claude-logins/personal', badge: 'Default', is_default: true, off: false });
t('AC2 ops@studia.example is pinned by studia-web and ai-agents', [byEmail(s.claude, 'ops@studia.example').badge, byEmail(s.claude, 'ops@studia.example').pinned],
  ['Pinned · 2 repos', ['ai-agents', 'studia-web']]);
const S = await import(join(BIN, 'desk-ui-settings.mjs'));
t('each badge is badgeOf\'s, the rule Settings draws with', s.claude.map((x) => x.badge),
  s.claude.map((x) => S.badgeOf({ default: x.is_default, off: x.off, pinned: x.pinned })));
t('DS-1724 (f) the snapshot names no fallback login', 'fallback' in s, false);
t('AC2 each repo names the account it runs on', s.repos.map((r) => [r.name, r.email, r.source, r.known]), [
  ['ai-agents', 'ops@studia.example', 'row', true], ['desk-skills', 'ben@studia.example', 'default', true],
  ['studia-reports', 'old@studia.example', 'unknown email', false], ['studia-web', 'ops@studia.example', 'row', true]]);
t('a repo with a Subscription row is not unread', s.repos.map((r) => r.unread), [false, false, false, false]);
// A repo whose Subscription row could not be read (the rows failed, so usageTable gives it `sub` null).
t('a repo whose Subscription row cannot be read is unread, naming no account',
  (({ email, source, known, unread, off }) => ({ email, source, known, unread, off }))(Q.repoSubJson({ slug: 'studia__x', name: 'x', sub: null, workers: 0, ready: 0 })),
  { email: null, source: null, known: false, unread: true, off: null });
t('a subscription set off reads off', [byEmail(s.claude, 'ben@personal.example').badge, byEmail(s.claude, 'ben@personal.example').off], ['Off', true]);
t('nothing waits while no subscription is at its limit', s.waiting, []);
t('the probe interval goes with the figures', s.probe_every_ms, 5 * MIN);
t('AC4 no standby, rotation or most-room field or word', /standby|rotation|most room/i.test(JSON.stringify(s)), false);

// ---- AC3, AC6: the default at its 7-day limit, desk-skills waiting with its ready tickets
claudeReading('personal', [0.32, at(26, 13, 10)], [1, at(1 + 30, 8, 0)]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('AC6 the default at its limit carries the limit and its reset', byEmail(s.claude, 'ben@studia.example').limit, { type: 'seven_day', at: at(31, 8, 0) * 1000 });
t('AC3 desk-skills waits for ben@studia.example with its ready tickets, until the reset',
  s.waiting, [{ email: 'ben@studia.example', kind: 'claude', name: 'personal', type: 'seven_day', at: at(31, 8, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);

// ---- DS-1867: what each ticket the last pass considered does next, from that pass's own line
{
  const next = (now) => Q.subscriptionsJson(Q.loadRepos(now), { now }).repos.find((r) => r.name === 'desk-skills').next;
  t('DS-1867 a repo whose passes wrote no line yet has nothing next', next(FIXED), []);
  const state = join(H, '.desk-autopilot', 'studia__desk-skills'), reset = at(31, 8, 0), ago = (ms) => new Date(FIXED - ms).toISOString();
  mkdirSync(state, { recursive: true });
  const held = (key, more) => ({ key, kind: 'new', verdict: 'held', reason: 'usage', stage: '0', pool: { login: 'personal', vendor: 'claude' }, ...more });
  appendPassDecisions(state, passRecord({ at: ago(MIN), repo: 'studia__desk-skills', candidates: [held('K-1'), held('K-2', { kind: 'handoff', stage: '4b' }), held('GONE-1')],
    usageHold: { type: 'seven_day', resetsAt: reset, login: { name: 'personal' }, seen: FIXED - MIN, reading: { five_hour: null, seven_day: { utilization: 1, resetsAt: reset }, at: FIXED - 3 * MIN, none: [] } } }));
  t('DS-1867 AC1 Usage gives each waiting ticket its stage, pool, evidence time and reset, and none the queue no longer holds', next(FIXED).map(({ key, stage, state: is, pool, evidence, next: n }) => [key, stage, is, pool.login, evidence, n]),
    [['K-1', '0'], ['K-2', '4b']].map((x) => [...x, 'pool', 'personal', { from: 'usage-reading', at: ago(3 * MIN) }, { event: 'usage-reset', at: new Date(reset * 1000).toISOString() }]));
  t('DS-1889 each repo counts its cloud sessions apart from this Mac\'s workers', Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED }).repos.map((r) => typeof r.cloud), ['number', 'number', 'number', 'number']);
  t('DS-1889 each repo carries its last passes\' own facts, and none where no pass wrote a line', Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED }).repos.map((r) => [r.name, r.passes.map((p) => [p.at, p.usage.login, p.usage.window, 'reading_age_s' in p.usage])]),
    [['ai-agents', []], ['desk-skills', [[ago(MIN), 'personal', 'seven_day', false]]], ['studia-reports', []], ['studia-web', []]]);
  t('DS-1867 AC2 with no pass since, they read unknown', next(FIXED + 60 * MIN).map((a) => [a.state, a.why, a.route]), [['unknown', 'record-stale', null], ['unknown', 'record-stale', null]]);
  t('DS-1867 the figures hold still between passes, so the app is sent no change', JSON.stringify(next(FIXED)) === JSON.stringify(next(FIXED + 5000)), true);
}

// ---- DS-1724: the same limit with spare stored as Claude's fallback by an older desk. Desk never moves
// work to a second Claude login, so spare is unused and desk-skills waits for the default, even with a
// switch an older pass recorded on the queue. The old keys `fallback`, `is_fallback` and `on_fallback` are gone.
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'fallback']]);
const switched = { since: new Date(FIXED - 60 * MIN).toISOString(), login: 'spare', why: 'at the 7-day limit', type: 'seven_day', resets_at: at(31, 8, 0), share: false };
queue('studia__desk-skills', 3, { login_fallback: switched });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('DS-1724 a retired fallback reads Unused, never Fallback', byEmail(s.claude, 'ben@personal.example').badge, 'Unused');
t('DS-1724 (f) the snapshot carries no fallback, is_fallback or on_fallback key', [s, ...s.claude, ...s.repos].some((o) => ['fallback', 'is_fallback', 'on_fallback'].some((k) => k in o)), false);
t('DS-1724 desk-skills waits for the default, whatever an older switch record says', s.waiting,
  [{ email: 'ben@studia.example', kind: 'claude', name: 'personal', type: 'seven_day', at: at(31, 8, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);
queue('studia__desk-skills', 3);
const settingsRows = S.subscriptionsView(Q.usageViewJson(Q.loadRepos(FIXED), { now: FIXED }).logins).rows;
t('DS-1724 Settings badges it Unused too', settingsRows.find((r) => r.email === 'ben@personal.example')?.badge, 'Unused');
t('DS-1724 (f) the usage view carries no fallback key on any login', Q.usageViewJson(Q.loadRepos(FIXED), { now: FIXED }).logins.some((l) => 'fallback' in l), false);
claudeReading('personal', [0.32, at(26, 13, 10)], [0.88, at(1 + 30, 8, 0)]);

// ---- every Claude login set off: the default is off, and the repos on it cannot start work
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'off'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'off'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'off']]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('an off default reads off, and keeps the Default badge (screen-spec §9.5: Default, else Off)', (({ badge, off, is_default }) => ({ badge, off, is_default }))(byEmail(s.claude, 'ben@studia.example')),
  { badge: 'Default', off: true, is_default: true });
t('no default email while the default is off', s.default_email, null);
t('a repo on an off default is not known to start work', s.repos.find((r) => r.name === 'desk-skills')?.known, false);
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'off']]);

// ---- an unreadable subscriptions file blanks only the Usage & costs figures, not the model
const E = await import(join(BIN, 'desk-ui-events.mjs'));
{
  // A folder where the file should be: reading it fails (EISDIR).
  const unreadable = join(T, 'subscriptions-dir.md');
  mkdirSync(unreadable);
  process.env.DESK_SUBSCRIPTIONS = unreadable;
  let model = null, threw = null;
  try { model = await E.readModel(FIXED); } catch (e) { threw = e.message; }
  process.env.DESK_SUBSCRIPTIONS = env.DESK_SUBSCRIPTIONS;
  t('an unreadable subscriptions file does not fail the read model', threw, null);
  t('the read model carries the subscriptions error, and still its repos',
    [/EISDIR/.test(model?.body?.subscriptions?.error ?? ''), Array.isArray(model?.body?.repos)], [true, true]);
}

// ---- the change stream carries the figures on home, and a probe's end rebuilds it
let builds = 0;
const feed = E.makeFeed({ build: async (now) => { builds += 1; return { at: now, body: { repos: [], subscriptions: { n: builds } }, tickets: {}, batches: [] }; },
  roots: () => [], debounceMs: 5, tickMs: 60000 });
const { EventEmitter } = await import('node:events');
const res = Object.assign(new EventEmitter(), { text: '', writableLength: 0, writeHead() {}, flushHeaders() {}, write(x) { this.text += x; return true; }, end() {}, destroy() {} });
await feed.subscribe({ headers: {} }, res);
const before = builds;
feed.changed();
await new Promise((r) => setTimeout(r, 60));
t('a probe ending (changed) rebuilds the model the watcher cannot see change', builds, before + 1);
const homes = res.text.split('\n\n').filter((f) => /^event: home$/m.test(f)).map((f) => JSON.parse(f.match(/^data: (.*)$/m)[1]));
t('the home event sent to an open window carries the new subscriptions', homes.at(-1)?.subscriptions, { n: before + 1 });
feed.stop();

// ---- the probe loop: its heartbeat, its rounds and stop
const beat = join(T, 'ui', 'scheduler.json');
let clock = FIXED;
const made = [];
let ended = 0;
const loop = P.makeScheduler({ now: () => clock, tickMs: 30000, path: beat, due: () => [{ login: 'a' }, { login: 'b' }],
  probe: async (p) => { made.push(p.login); p.done(); }, changed: () => { ended += 1; } });
await loop.tick();
const b = JSON.parse(readFileSync(beat, 'utf8'));
t('AC13 a tick, with no window open, makes the probes due, one after another', made, ['a', 'b']);
t('each probe ending tells the change stream', ended, 2);
t('the heartbeat names this process, the time and the tick', b, { pid: process.pid, at: FIXED, every_ms: 30000 });
t('AC11 a heartbeat just written is fresh', P.schedulerFresh(FIXED + 10000, beat), true);
t('a heartbeat two ticks old and a little more is still fresh', P.schedulerFresh(FIXED + 70000, beat), true);
t('AC12 a heartbeat older than two ticks and the slack is stale', P.schedulerFresh(FIXED + 76000, beat), false);
writeFileSync(beat, JSON.stringify({ pid: 2 ** 22 + 12345, at: FIXED, every_ms: 30000 }));
t('AC12 a heartbeat from a process that has gone is stale', P.schedulerFresh(FIXED, beat), false);
t('no heartbeat is stale', P.schedulerFresh(FIXED, join(T, 'none.json')), false);
await loop.tick();
loop.stop();
t('stopping removes the heartbeat', existsSync(beat), false);
// One round at a time: a tick while a probe is still starting only writes the heartbeat.
let release;
const slow = P.makeScheduler({ now: () => clock, path: beat, due: () => [{ login: 'x' }], probe: () => new Promise((r) => { release = r; }) });
const first = slow.tick();
await new Promise((r) => setTimeout(r, 20)); // the round reaches its probe
clock += 30000;
slow.tick();
t('a tick during a round writes the heartbeat and starts no second round', [JSON.parse(readFileSync(beat, 'utf8')).at, slow.running], [FIXED + 30000, true]);
release(); await first; slow.stop();

// The server's loop makes the probes desk-q's screen would: here, work, which studia-web and ai-agents
// are pinned to and whose reading is 30 minutes old.
const due = Q.probesDue(Q.loadRepos(FIXED), { now: FIXED }).map((p) => p.login.name);
t('AC13 the probes due are the ones desk-q would make', due, ['work']);
// probesDueNow, which the server's loop runs through offThread, gives the same probes when run in a
// worker thread with this thread's environment.
const { offThread } = await import(join(BIN, 'desk-ui-offthread.mjs'));
const dueOff = offThread(pathToFileURL(join(BIN, 'desk-ui-probes.mjs')).href, 'probesDueNow');
t('probesDueNow, run in a worker thread by offThread, lists the same probes', (await dueOff(FIXED)).map((p) => p.login.name), ['work']);
// A due login marked signed out gets a sign-in check, a synchronous `claude auth status`, before its probe
// (usage-probe.mjs probeHeld). The server reads it in a worker thread (probeHeldNow) and hands the answer
// to the probe, so a Claude CLI slow to start never holds the server's requests (DS-1723 AC3).
{
  const U = await import(join(BIN, 'usage-probe.mjs'));
  const [{ login: work }] = await dueOff(FIXED);
  const fakeBin = join(T, 'fake-claude-bin');
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(join(fakeBin, 'claude'), '#!/bin/sh\nsleep 0.5\necho \'{"loggedIn":false}\'\n', { mode: 0o755 });
  mkdirSync(work.dir, { recursive: true });
  const path = process.env.PATH;
  process.env.PATH = `${fakeBin}:${path}`;
  U.noteSignIn(work, { state: 'signed out', why: 'the test' });
  const onThread = performance.now();
  const here = U.probeHeld({ login: work, now: FIXED });
  const tookHere = performance.now() - onThread;
  let last = performance.now(), gap = 0;
  const pulse = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 10);
  const heldOff = offThread(pathToFileURL(join(BIN, 'desk-ui-probes.mjs')).href, 'probeHeldNow');
  const off = await heldOff({ login: work, now: FIXED });
  clearInterval(pulse);
  t('control: the sign-in check on this thread holds it for the CLI\'s start', [tookHere >= 450, /marked signed out/.test(here?.why ?? '')], [true, true]);
  // Each check that finds the login signed out writes its mark again, with its own time.
  t('probeHeldNow holds the login from a worker thread too, and this thread keeps turning meanwhile', [/marked signed out/.test(off?.why ?? ''), gap < 200], [true, true]);
  const given = performance.now();
  const r = await U.probe({ login: work, now: FIXED, held: off });
  t('a probe handed a held answer runs no sign-in check of its own and makes no call', [r, performance.now() - given < 200], [{ ran: false, why: off.why }, true]);
  process.env.PATH = path;
  U.noteSignIn(work, { state: 'signed in' });
}

// ---- AC11, AC12: desk-q's screen with the server's heartbeat fresh, then stale
const { PassThrough } = await import('node:stream');
async function screenProbes(beatAt) {
  if (beatAt == null) rmSync(P.beatPath(), { force: true });
  else { mkdirSync(dirname(P.beatPath()), { recursive: true }); writeFileSync(P.beatPath(), JSON.stringify({ pid: process.pid, at: beatAt, every_ms: 30000 })); }
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {} });
  const output = { buf: '', columns: 104, rows: 60, write(x) { this.buf += x; }, on() {}, removeListener() {} };
  const calls = [];
  const ui = Q.interactive({ input, output, exit() {}, refreshMs: 600000, clock: () => FIXED, probeMs: 40, probeWith: async (p) => { calls.push(p.login?.name ?? null); return { ran: true }; },
    costWith: () => {}, loginsWith: async () => ({ list: [] }) });
  await new Promise((r) => setTimeout(r, 200));
  ui.finish(0);
  return calls;
}
t('AC11 with the server probing, desk-q makes no probe of its own', await screenProbes(FIXED - 5000), []);
// A login only this screen's CLAUDE_CONFIG_DIR names: the server, started without it, cannot probe it.
const SOLO = join(H, 'solo-login');
mkdirSync(SOLO, { recursive: true });
process.env.CLAUDE_CONFIG_DIR = SOLO;
t('with the server probing, desk-q still probes a login only its own CLAUDE_CONFIG_DIR names', (await screenProbes(FIXED - 5000)).includes('solo-login'), true);
process.env.CLAUDE_CONFIG_DIR = PERSONAL;
t('AC12 with the server\'s heartbeat stale, desk-q probes by itself', (await screenProbes(FIXED - 10 * MIN)).includes('work'), true);
t('AC12 with the server stopped (no heartbeat), desk-q probes by itself', (await screenProbes(null)).includes('work'), true);

// ---- the subscription routes: desk-env's own subscription commands, run by the server against this HOME
// Seven subscriptions: three Claude, two Codex and two OpenCode Go; #6 has its key, #7 none. A fake
// `claude auth status` reads a folder's status.json, so a folder without one is signed out. OpenCode's
// usage endpoint is a local server taking one key and refusing another; its model list is a file.
{
  const { chmodSync } = await import('node:fs');
  const { createServer } = await import('node:http');
  const { pathToFileURL } = await import('node:url');
  const { call: callPort, freePort } = await import('./local-http.mjs');
  writeFileSync(join(T, 'bin', 'claude'), '#!/bin/sh\nd="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"\n[ -f "$d/status.json" ] || { echo \'{"loggedIn": false}\'; exit 1; }\ncat "$d/status.json"\n', { mode: 0o755 });
  // personal is signed in to its own account, spare to another's, and work to none.
  for (const [dir, email] of [[PERSONAL, 'ben@studia.example'], [join(H, '.claude-logins', 'spare'), 'other@studia.example']]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'status.json'), JSON.stringify({ loggedIn: true, email }));
  }
  const keys = join(env.DESK_CONFIG_ROOT, 'opencode-logins');
  mkdirSync(keys, { recursive: true });
  const key = (name, text) => { writeFileSync(join(keys, `${name}.key`), text); chmodSync(join(keys, `${name}.key`), 0o600); };
  key('gmail', 'good-key\n');
  writeFileSync(env.DESK_SUBSCRIPTIONS, `${['| Tool | Name | Folder | Account | Rule |', '|---|---|---|---|---|',
    '| `claude` | `personal` | `~/.claude-logins/personal` | `ben@studia.example` | `default` |', '| `claude` | `work` | `~/.claude-logins/work` | `ops@studia.example` | `unused` |',
    '| `claude` | `spare` | `~/.claude-logins/spare` | `ben@personal.example` | `off` |', '| `codex` | `cx1` | `~/.codex-logins/cx1` | `-` | `default` |',
    '| `codex` | `cx2` | `~/.codex-logins/cx2` | `-` | `unused` |', `| \`opencode-go\` | \`gmail\` | \`${join(keys, 'gmail.key')}\` | \`-\` | \`unused\` |`,
    `| \`opencode-go\` | \`spare-go\` | \`${join(keys, 'spare-go.key')}\` | \`-\` | \`unused\` |`].join('\n')}\n\n## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| \`gmail\` | \`ben@studia.example\` | \`Go Plus\` | \`-\` |\n| \`spare-go\` | \`-\` | \`-\` | \`-\` |\n`);
  writeFileSync(join(env.DESK_USAGE_DIR, 'bench-results.jsonl'), `${JSON.stringify({ at: '2026-11-20T09:00:00Z', report: 'r1', arms: [{ arm: 'go-kimi', model: 'opencode-go/kimi-k3.1-pro' }] })}\n`);
  const models = join(T, 'models.json');
  writeFileSync(models, JSON.stringify({ object: 'list', data: [{ id: 'kimi-k3.1-pro', type: 'chat' }, { id: 'glm-5.3', type: 'chat' }, { id: 'text-embedding-3-small', type: 'embedding' }] }));
  // What changes while the server waits: on OpenCode's answer, on a desk-env command (through the stand-in below, which
  // asks here before and after it runs the real one), and as it next reads the clock.
  let whileOpenCodeAnswers = null, whileDeskEnvRuns = null, onClock = null;
  const opencode = createServer((req, res) => {
    if (req.url.startsWith('/desk-env?')) { whileDeskEnvRuns?.(decodeURIComponent(req.url.split('?')[1])); res.end(); return; }
    const auth = req.headers.authorization;
    whileOpenCodeAnswers?.(); whileOpenCodeAnswers = null;
    if (auth === 'Bearer good-key') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ usage: { rolling: { status: 'ok', percent: 40, resetsAt: new Date(2026, 10, 26, 14, 0).toISOString() } } })); return; }
    res.writeHead(401); res.end();
  });
  const ocPort = await freePort();
  await new Promise((r) => opencode.listen(ocPort, '127.0.0.1', r));
  Object.assign(process.env, { DESK_OPENCODE_USAGE_URL: `http://127.0.0.1:${ocPort}/usage`, DESK_OPENCODE_MODELS_URL: pathToFileURL(models).href });
  // One desk-skills worker running, on the Claude default.
  queue('studia__desk-skills', 0, { tickets: { 'K-9': { key: 'K-9', state: 'running', spawned_at: new Date(FIXED - 10 * MIN).toISOString() } } });
  mkdirSync(join(H, '.desk-autopilot', 'studia__desk-skills', 'workers'), { recursive: true });
  writeFileSync(join(H, '.desk-autopilot', 'studia__desk-skills', 'workers', 'K-9.login.json'), JSON.stringify({ name: 'personal', config_dir: PERSONAL }));

  const TOKEN = ['tok', 'e7'.repeat(30)].join('');
  mkdirSync(env.DESK_CONFIG_ROOT, { recursive: true });
  writeFileSync(join(env.DESK_CONFIG_ROOT, 'ui-token'), `${TOKEN}\n`, { mode: 0o600 });
  const { makeServer } = await import(join(BIN, 'desk-ui.mjs'));
  const PORT = await freePort();
  const ORIGIN = `http://127.0.0.1:${PORT}`;
  const srv = makeServer({ p: PORT, log: () => {}, signin: async () => 0, events: { now: () => { onClock?.(); return FIXED; }, build: async () => { throw new Error('no model here'); }, onError: () => {}, roots: () => [] } });
  await new Promise((r) => srv.listen(PORT, '127.0.0.1', r));
  const ex = await callPort(PORT, 'POST', '/api/auth/exchange', { headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: JSON.stringify({ token: TOKEN }) });
  const auth = { Origin: ORIGIN, 'Content-Type': 'application/json', Cookie: String(ex.headers['set-cookie']).split(';')[0], 'X-Desk-Load': JSON.parse(ex.text).loadToken };
  const api = async (method, path, body) => {
    const r = await callPort(PORT, method, path, { headers: auth, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    let json = null; try { json = JSON.parse(r.text); } catch { /* not JSON */ } return { status: r.status, json };
  };
  const list = async () => (await api('GET', '/api/subscriptions')).json;
  const repo = (l, slug) => l.repos.find((r) => r.slug === slug);

  // AC1
  const l1 = await api('GET', '/api/subscriptions');
  const rows = l1.json?.subscriptions ?? [];
  const homeDefaults = () => Q.homeJson(Q.loadRepos(FIXED), { now: FIXED }).usage.defaults;
  t('DS-1906 different providers resolve reviewer before coder', homeDefaults().map((x) => [x.role, x.provider]),
    [['Reviewer', 'Codex'], ['Default coder', 'Claude']]);
  t('DS-1284 AC1 the seven subscriptions, numbered', [l1.status, rows.map((r) => `${r.n}:${r.kind}:${r.name}`).join(' ')],
    [200, '1:claude:personal 2:claude:work 3:claude:spare 4:codex:cx1 5:codex:cx2 6:opencode-go:gmail 7:opencode-go:spare-go']);
  t('DS-1284 AC1 each with its roles and model', rows.map((r) => `${r.coding ?? '-'}/${r.reviews ?? '-'}/${r.model ?? '-'}`).join(' '),
    'default/-/- pinned/-/- -/-/- -/default/- -/-/- -/-/- -/-/-');
  t('DS-1284 AC1 a Claude row\'s readings: each window with its reset', rows[0].reading?.seven_day, { pct: 88, resets_at: at(31, 8, 0) * 1000, status: null });
  t('DS-1284 AC1 worker counts: the default\'s running worker, none counted for Codex', [rows[0].workers, rows[3].workers, rows[5].workers], [{ local: 1, cloud: 0 }, null, { local: 0, cloud: 0 }]);
  t('DS-1284 AC1 an OpenCode Go row reads OpenCode\'s own windows, and one it leaves out reads null, not 0%', [rows[5].reading?.five_hour, rows[5].reading?.monthly],
    [{ pct: 40, resets_at: at(26, 14, 0) * 1000, status: null }, null]);
  t('DS-1284 AC1 a Go row with no key and no ledger reads null', rows[6].reading?.five_hour, null);
  t('the list gives the run that benches a Go model, its report step included, as desk-q gives it', /bench\.mjs .* then node ~\/\.claude\/desk\/bin\/bench-report\.mjs /.test(l1.json?.bench ?? ''), true);
  t('DS-1284 AC1 each repo\'s coding and reviews, default or pinned, and same_reviewer',
    repo(l1.json, 'studia__studia-web'), { slug: 'studia__studia-web', coding: 2, coding_pinned: true, reviews: 4, reviews_pinned: false, same_reviewer: false });

  t('DS-1285 AC6 the first read does not wait on the sign-in check, and a login with no folder already reads signed out', rows.map((r) => r.unusable?.label ?? null),
    [null, null, null, 'Signed out', 'Signed out', null, null]);
  t('DS-1285 AC1 each row carries its PLAN and MODEL words', [rows[5].plan_label, rows[5].model_label, rows[3].plan_label, rows[3].model_label], ['Go Plus', 'not set', 'Codex', 'n/a']);
  let checked = rows;
  for (let i = 0; i < 200 && !checked[1]?.unusable; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    checked = (await list()).subscriptions;
  }
  t('DS-1285 AC6 once it answers: signed out, on another account, and a signed-in login usable', [checked[1]?.unusable?.label, checked[2]?.unusable, checked[0]?.unusable],
    ['Signed out', { label: 'Wrong account', why: 'is signed in to other@studia.example' }, null]);
  const said = readFileSync(join(PERSONAL, 'status.json'), 'utf8');
  rmSync(PERSONAL, { recursive: true, force: true });
  t('DS-1285 AC6 a deleted pinned folder reads signed out, though the last check said signed in', (await list()).subscriptions[0]?.unusable?.label, 'Signed out');
  mkdirSync(PERSONAL, { recursive: true });
  writeFileSync(join(PERSONAL, 'status.json'), said);
  const { takeRefusal } = await import(join(BIN, 'logins.mjs'));
  t('DS-1285 AC6 desk-env refuses a role on a login signed in to another account',
    /signed in to b@studia\.example instead of a@studia\.example/.test(takeRefusal({ n: 1, tool: 'claude', name: 'x', account: 'a@studia.example', rule: 'unused', dir: PERSONAL }, 'coding',
      { check: () => ({ state: 'signed in', email: 'b@studia.example' }) }) ?? ''), true);

  // AC3
  const snapOf = () => readFileSync(env.DESK_SUBSCRIPTIONS, 'utf8');
  const GMAIL = { kind: 'opencode-go', name: 'gmail' };
  const m1 = await api('PUT', '/api/subscriptions/6/model', { model: 'opencode-go/kimi-k3.1-pro', ...GMAIL });
  t('DS-1284 AC3 a benched model is set', [m1.status, (await list()).subscriptions[5].model], [200, 'opencode-go/kimi-k3.1-pro']);
  let snap = snapOf();
  const m2 = await api('PUT', '/api/subscriptions/6/model', { model: 'opencode-go/glm-5.3', ...GMAIL });
  t('DS-1284 AC3 an un-benched model is 409 with the reason, and nothing changes', [m2.status, /glm-5\.3 has not been benched/.test(m2.json?.stderr ?? ''), snapOf() === snap], [409, true, true]);
  const stale = await api('PUT', '/api/subscriptions/6/model', { model: 'opencode-go/kimi-k3.1-pro', kind: 'opencode-go', name: 'spare-go' });
  t('DS-1284 a number that is now another subscription\'s is 409, and nothing changes', [stale.status, stale.json?.error?.code, /#6 is now opencode-go gmail, not opencode-go spare-go/.test(stale.json?.error?.message ?? ''), snapOf() === snap], [409, 'changed', true, true]);

  // AC2
  const r2 = await api('POST', '/api/subscriptions/6/role', { role: 'coding', ...GMAIL });
  t('DS-1906 refreshed home follows the changed coding default', homeDefaults().at(-1).n, 6);
  t('DS-1284 AC2 #6 becomes the coding default', [r2.status, (await list()).subscriptions.map((r) => r.coding ?? '-').join(',')], [200, '-,pinned,-,-,-,default,-']);
  t('DS-1284 AC2 the answer carries the workers finishing on the old default', r2.json?.was, { n: 1, kind: 'claude', name: 'personal', workers: { local: 1, cloud: 0 } });
  t('DS-1284 AC2 making it the default again moves nothing from another', (await api('POST', '/api/subscriptions/6/role', { role: 'coding', ...GMAIL })).json?.was, null);

  // AC4
  const p1 = await api('PUT', '/api/repos/studia-web/coding', { subscription: 6, ...GMAIL });
  t('DS-1284 AC4 studia-web\'s coding is pinned, by its name', [p1.status, repo(await list(), 'studia__studia-web').coding, repo(await list(), 'studia__studia-web').coding_pinned], [200, 6, true]);
  const p2 = await api('PUT', '/api/repos/studia__studia-web/reviews', { subscription: 6, ...GMAIL });
  t('DS-1284 AC4 the same for reviews, by its slug, and it is its own reviewer', [p2.status, repo(await list(), 'studia__studia-web')], [200, { slug: 'studia__studia-web', coding: 6, coding_pinned: true, reviews: 6, reviews_pinned: true, same_reviewer: true }]);
  await api('PUT', '/api/repos/studia-web/coding', { subscription: 'default' });
  await api('PUT', '/api/repos/studia-web/reviews', { subscription: 'default' });
  t('DS-1284 AC4 default removes both pins', [repo(await list(), 'studia__studia-web').coding_pinned, repo(await list(), 'studia__studia-web').reviews_pinned], [false, false]);

  // AC5. On a first add the keys' folder is not there yet: the add makes it, open to you only.
  rmSync(keys, { recursive: true, force: true });
  const a5 = await api('POST', '/api/subscriptions', { kind: 'opencode-go', name: 'work-kimi' });
  t('DS-1284 AC5 adding a Go subscription gives its number and key path', [a5.status, a5.json?.n, a5.json?.key_file], [200, 8, join(keys, 'work-kimi.key')]);
  t('adding the first Go subscription makes the keys folder its key goes in, open to you only', existsSync(keys) && (statSync(keys).mode & 0o777).toString(8), '700');
  key('gmail', 'good-key\n');
  const keyOf = async () => { const k = (await api('GET', '/api/subscriptions/8')).json?.key; return `${k?.state}: ${k?.label}`; };
  t('DS-1284 AC5 with no key it is waiting for key', await keyOf(), 'missing: waiting for key');
  key('work-kimi', 'bad-key\n');
  t('DS-1284 AC5 a key OpenCode refuses reads key refused', await keyOf(), 'refused: key refused');
  key('work-kimi', 'good-key\n');
  t('DS-1284 AC5 a key OpenCode takes reads ready', await keyOf(), 'accepted: ready');

  // AC6
  const m6 = await api('GET', '/api/subscriptions/6/models');
  t('DS-1284 AC6 each model OpenCode offers #6, benched or not', [m6.status, m6.json?.models],
    [200, [{ model: 'opencode-go/kimi-k3.1-pro', benched: true, current: true }, { model: 'opencode-go/glm-5.3', benched: false, current: false }]]);

  // AC7
  snap = snapOf();
  const out = await api('POST', '/api/subscriptions/2/role', { role: 'coding', kind: 'claude', name: 'work' });
  t('DS-1284 AC7 a signed-out subscription is 409 with desk-env\'s reason', [out.status, /#2 claude work is signed out/.test(out.json?.stderr ?? '')], [409, true]);
  const off = await api('PUT', '/api/repos/ai-agents/coding', { subscription: 3, kind: 'claude', name: 'spare' });
  t('DS-1284 AC7 an off one is 409 with desk-env\'s reason', [off.status, /#3 claude spare is off/.test(off.json?.stderr ?? '')], [409, true]);
  const nine = await api('POST', '/api/subscriptions/9/role', { role: 'reviews', kind: 'codex', name: 'cx9' });
  t('DS-1284 AC7 an unknown number is 409 with desk-env\'s reason', [nine.status, /no subscription #9/.test(nine.json?.stderr ?? '')], [409, true]);
  const nope = await api('PUT', '/api/repos/nope/coding', { subscription: 6, ...GMAIL });
  t('DS-1284 AC7 a repo that is not configured is 409 with desk-env\'s reason', [nope.status, /no repo config for "nope"/.test(nope.json?.stderr ?? '')], [409, true]);
  t('DS-1284 AC7 reading an unknown number is 404, with a code of its own', await api('GET', '/api/subscriptions/9').then((r) => [r.status, r.json?.error?.code]), [404, 'no_subscription']);
  const claudeModels = await api('GET', '/api/subscriptions/1/models');
  t('DS-1284 AC7 a Claude subscription has no models: 409 with desk-env\'s reason', [claudeModels.status, /only an OpenCode Go subscription takes a model/.test(claudeModels.json?.error?.message ?? '')], [409, true]);
  t('DS-1284 AC7 and nothing changed', snapOf(), snap);
  // The server's own refusals: each never reaches desk-env, which would answer 409.
  for (const [name, method, path, body, status, code] of [
    ['a role neither coding nor reviews', 'POST', '/api/subscriptions/6/role', { role: 'admin', ...GMAIL }, 400, 'role'],
    ['a number that reads as a flag', 'POST', '/api/subscriptions/--json/role', { role: 'coding', ...GMAIL }, 404, 'no_subscription'],
    ['a model that reads as a flag', 'PUT', '/api/subscriptions/6/model', { model: '--json', ...GMAIL }, 400, 'model'],
    ['a write by number that does not name the subscription', 'PUT', '/api/subscriptions/6/model', { model: 'opencode-go/kimi-k3.1-pro' }, 400, 'name'],
    ['a pin that is neither a number nor default', 'PUT', '/api/repos/studia-web/coding', { subscription: '6', ...GMAIL }, 400, 'subscription'],
    ['a repo that reads as a flag', 'PUT', '/api/repos/--json/coding', { subscription: 6, ...GMAIL }, 400, 'repo'],
    ['adding a Claude subscription here', 'POST', '/api/subscriptions', { kind: 'claude', name: 'x' }, 400, 'kind'],
    ['a name that reads as a flag', 'POST', '/api/subscriptions', { kind: 'opencode-go', name: '--json' }, 400, 'name'],
  ]) {
    const r = await api(method, path, body);
    t(`DS-1284 ${name} is refused by the server and changes nothing`, [r.status, r.json?.error?.code, snapOf() === snap], [status, code, true]);
  }

  // A Vercel Token Pass subscription. Vercel's gateway is a local server: GET /v1/credits answers
  // the team's pass by key (tests/fixtures/vercel-token-pass-credits.json's shapes), and the scope check's
  // Messages request is the 403 a Token Pass-scoped key gets.
  const TP = { kind: 'vercel-token-pass', name: 'team-pass' };
  const pass = (token_pass) => ({ balance: '0', total_used: '0', token_pass });
  const { server: vercel, url: vercelUrl } = await (await import('./vercel-gateway.mjs')).startGateway({ keys: { good: 'tp-good', none: 'tp-none', unknown: 'tp-unknown' },
    credits: { good: pass({ remaining: '145.16', granted: '200.00', resets_at: '2027-01-17T00:00:00Z' }), none: pass(null),
      unknown: pass({ remaining: null, granted: '200.00', resets_at: '2027-01-17T00:00:00Z' }) } });
  process.env.DESK_TEST_VERCEL_GATEWAY_URL = vercelUrl;
  const tpKeys = join(env.DESK_CONFIG_ROOT, 'vercel-token-pass-logins');
  const tpKey = (text) => { writeFileSync(join(tpKeys, 'team-pass.key'), text); chmodSync(join(tpKeys, 'team-pass.key'), 0o600); };
  const kf = await api('POST', '/api/subscriptions/key-file', TP);
  t('DS-1769 AC2 Token Pass is told where its key goes before it is added, in a folder open to you only',
    [kf.status, kf.json?.key_file, existsSync(tpKeys) && (statSync(tpKeys).mode & 0o777).toString(8), snapOf() === snap], [200, join(tpKeys, 'team-pass.key'), '700', true]);
  t('DS-1769 AC2 and the command that makes a Token Pass-scoped key, as desk-env names it', kf.json?.key_command, 'vercel ai-gateway api-keys create --token-pass');
  const noFile = await api('POST', '/api/subscriptions', TP);
  t('DS-1769 AC3 adding it with no key saved is 409 saying so, and adds nothing', [noFile.status, /does not exist/.test(noFile.json?.stderr ?? ''), snapOf() === snap], [409, true, true]);
  tpKey('tp-none\n');
  const none = await api('POST', '/api/subscriptions', TP);
  t('DS-1769 AC3 a team with no Token Pass is 409 saying so, and adds nothing', [none.status, /the team has no active Token Pass/.test(none.json?.stderr ?? ''), snapOf() === snap], [409, true, true]);
  tpKey('tp-bad\n');
  const bad = await api('POST', '/api/subscriptions', TP);
  t('DS-1769 AC3 a key Vercel refuses is 409 saying so, and adds nothing', [bad.status, /Vercel answered 401: the key is not valid/.test(bad.json?.stderr ?? ''), snapOf() === snap], [409, true, true]);
  tpKey('tp-good\n');
  const added = await api('POST', '/api/subscriptions', TP);
  t('DS-1769 AC2 a key Vercel takes is added, with its number and key file', [added.status, added.json?.n, added.json?.key_file], [200, 9, join(tpKeys, 'team-pass.key')]);
  const tpRow = async () => (await list()).subscriptions.find((r) => r.n === 9);
  const r9 = await tpRow();
  t('DS-1769 AC1 its row has its PLAN and MODEL words, and no 5 hour or 7 day window', [r9?.kind, r9?.plan_label, r9?.model_label, r9?.unusable, r9?.reading?.none], [TP.kind, 'Token Pass', 'not set', null, ['five_hour', 'seven_day']]);
  t('DS-1769 AC1 and its credit: $145.16 left of $200, resetting 17 Jan', r9?.credit, { remaining_usd: 145.16, granted_usd: 200, resets_at: '2027-01-17T00:00:00.000Z', why: null });
  const again = await api('POST', '/api/subscriptions/key-file', TP);
  t('DS-1769 a Token Pass name already added is refused before its key is asked for', [again.status, /already a Vercel Token Pass subscription named team-pass/.test(again.json?.error?.message ?? '')], [409, true]);
  tpKey('tp-unknown\n');
  t('DS-1769 AC5 a balance Vercel cannot read is null, not 0', (await tpRow())?.credit?.remaining_usd, null);
  const m9 = await api('GET', '/api/subscriptions/9/models');
  t('DS-1769 AC4 its models are Token Pass\'s featured ones', [m9.status, m9.json?.models?.map((m) => m.model)],
    [200, ['vercel-token-pass/zai/glm-5.3', 'vercel-token-pass/zai/glm-5.3-flash', 'vercel-token-pass/moonshotai/kimi-k3', 'vercel-token-pass/moonshotai/kimi-k3.1-pro']]);
  const set9 = await api('PUT', '/api/subscriptions/9/model', { model: 'vercel-token-pass/zai/glm-5.3', ...TP });
  t('DS-1769 AC4 choosing one sets it, benched or not', [set9.status, (await tpRow())?.model, (await tpRow())?.model_label], [200, 'vercel-token-pass/zai/glm-5.3', 'zai/glm-5.3']);
  for (const [name, body, code] of [['a key file for an OpenCode Go subscription', { kind: 'opencode-go', name: 'x' }, 'kind'], ['a key file under a name that reads as a flag', { kind: TP.kind, name: '--json' }, 'name']]) {
    const r = await api('POST', '/api/subscriptions/key-file', body);
    t(`DS-1769 ${name} is refused by the server`, [r.status, r.json?.error?.code], [400, code]);
  }
  vercel.close();
  delete process.env.DESK_TEST_VERCEL_GATEWAY_URL;
  // The checks under this one number the subscriptions without it.
  rmSync(tpKeys, { recursive: true });
  writeFileSync(env.DESK_SUBSCRIPTIONS, snap);

  // ---- DS-1884: a subscription's page, and another owner's subscription. Two made-up owners' Models snapshots:
  // acme's two routes draw on #1 claude personal, and employer's one on #2 claude work and one on #4 codex cx1.
  {
    const { publish } = await import(join(BIN, 'models-store.mjs'));
    const { modelsDir } = await import(join(BIN, 'usage-files.mjs'));
    const iso = (ms) => new Date(ms).toISOString();
    const AT = iso(FIXED - MIN), LATER = iso(FIXED + 24 * 60 * MIN);
    const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const made = (owner) => {
      const rec = (n, fields) => ({ id: id(n), version: 1, owner, captured_at: AT, ...fields });
      return {
        model: (n, release) => rec(n, { publisher: 'glint', release, weight_licence: 'MIT', lifecycle: 'active' }),
        route: (n, m, provider, path, effort) => rec(n, { model_id: id(m), provider, path, harness: provider === 'openai' ? 'codex' : 'claude', harness_version: '1', effort, tools: ['Bash'], context: 200000, region: 'eu' }),
        pool: (n, provider) => rec(n, { provider }),
        draws: (n, r, pool, kind, name) => rec(n, { route_id: id(r), pool_id: id(pool), subscription: { kind, name }, source: 'subscriptions file', status: 'active', observed_at: AT, expires_at: LATER }),
      };
    };
    const a = made('acme'), e = made('employer');
    const none = { aliases: [], windows: [], observations: [] };
    const found = [
      publish('acme', { v: 1, owner: 'acme', ...none, models: [a.model(1, 'pro')], routes: [a.route(11, 1, 'anthropic', 'glint/pro', 'high'), a.route(12, 1, 'anthropic', 'glint/pro', 'low')],
        pools: [a.pool(21, 'anthropic')], entitlements: [a.draws(31, 11, 21, 'claude', 'personal'), a.draws(32, 12, 21, 'claude', 'personal')] }, { now: FIXED }),
      publish('employer', { v: 1, owner: 'employer', ...none, models: [e.model(2, 'secret-model')], routes: [e.route(13, 2, 'anthropic', 'secret/path', 'high'), e.route(14, 2, 'openai', 'secret/codex', 'high')],
        pools: [e.pool(22, 'anthropic'), e.pool(23, 'openai')], entitlements: [e.draws(33, 13, 22, 'claude', 'work'), e.draws(34, 14, 23, 'codex', 'cx1')] }, { now: FIXED }),
    ];
    t('DS-1884 the made-up snapshots are sound', found.map((x) => x.problems), [[], []]);
    const ownerFile = join(env.DESK_CONFIG_ROOT, 'models-owner');
    writeFileSync(ownerFile, 'acme\n');
    // The snapshot lists only a login whose folder is there.
    for (const name of ['cx1', 'cx2']) mkdirSync(join(H, '.codex-logins', name), { recursive: true });
    // #3 is signed in to #1's account, so the two are one allowance.
    account(join(SPARE, '.claude.json'), 'ben@studia.example', 'Pro');

    const one = await api('GET', '/api/subscriptions/1');
    t('DS-1884 AC1 one subscription gives its allowance once, the logins that share it and the routes that draw on it',
      [one.status, one.json.pool, one.json.shared_with, one.json.routes_state, one.json.routes.map((r) => [r.release, r.effort, r.path, r.state]), one.json.reading.seven_day.pct],
      [200, 1, [3], 'current', [['pro', 'low', 'glint/pro', 'ready'], ['pro', 'high', 'glint/pro', 'ready']], 88]);
    t('DS-1884 AC1 and no route repeats what is left of it', one.json.routes.some((r) => /pct|used|window|reading/.test(JSON.stringify(r))), false);

    const hidden = /ops@studia|claude-logins\/work|codex-logins\/cx1|secret|"work"|"cx1"/;
    const listed_ = await list();
    t('DS-1884 AC3 another owner\'s are listed by number and kind alone', listed_.subscriptions.filter((r) => r.restricted), [[2, 'claude', null, 'Claude'], [4, 'codex', 'default', 'Codex']].map(([n, kind, reviews, plan_label]) => ({ n, kind, name: null, account: null, plan: null, model: null,
      coding: null, reviews, coding_repos: [], reviews_repos: [], restricted: true, reading: null, workers: null, limit: null, unusable: null, plan_label, model_label: 'n/a', pool: n })));
    t('DS-1884 AC3 and nothing else in the list names them', hidden.test(JSON.stringify(listed_)), false);
    t('DS-1884 one no snapshot names is not restricted, so a login just added can be used', listed_.subscriptions.filter((r) => !r.restricted).map((r) => r.n), [1, 3, 5, 6, 7, 8]);
    const kept = snapOf();
    for (const [name, method, path, body] of [
      ['its detail', 'GET', '/api/subscriptions/2'], ['a Codex one\'s detail', 'GET', '/api/subscriptions/4'], ['its models', 'GET', '/api/subscriptions/2/models'],
      ['making it a default', 'POST', '/api/subscriptions/2/role', { role: 'reviews', kind: 'claude', name: 'work' }], ['a write that guesses its name', 'POST', '/api/subscriptions/2/role', { role: 'reviews', kind: 'claude', name: 'guess' }],
      ['pinning a repo to it', 'PUT', '/api/repos/ai-agents/coding', { subscription: 2, kind: 'claude', name: 'work' }], ['turning it off', 'POST', '/api/logins', { op: 'set', tool: 'claude', name: 'work', rule: 'off' }],
    ]) {
      const r = await api(method, path, body);
      t(`DS-1884 AC3 ${name} is refused, naming none of its fields, and changes nothing`, [r.status, r.json?.error?.code, Object.keys(r.json ?? {}), hidden.test(JSON.stringify(r.json)), snapOf() === kept], [403, 'restricted', ['error'], false, true]);
    }
    // Another owner's login whose folder has a name of its own, by that name or a link to it: desk-env logins takes either.
    writeFileSync(env.DESK_SUBSCRIPTIONS, kept.replace('claude-logins/work`', 'claude-logins/theirs`'));
    mkdirSync(join(H, '.claude-logins', 'theirs'), { recursive: true });
    symlinkSync(join(H, '.claude-logins', 'theirs'), join(H, '.claude-logins', 'linked'));
    const elsewhere = snapOf();
    for (const body of [{ op: 'remove', name: 'theirs' }, { op: 'set', name: 'theirs', rule: 'off' }, { op: 'default', name: 'theirs' }, { op: 'remove', name: 'linked' }]) {
      const r = await api('POST', '/api/logins', { tool: 'claude', ...body });
      t(`DS-1884 AC3 logins ${body.op} by the folder name ${body.name} is refused, and changes nothing`, [r.status, r.json?.error?.code, snapOf() === elsewhere], [403, 'restricted', true]);
    }
    mkdirSync(join(H, '.claude-logins', 'fresh'), { recursive: true });
    t('DS-1884 control: a folder no listed login has is still taken by its name', [(await api('POST', '/api/logins', { op: 'set', tool: 'claude', name: 'fresh', rule: 'unused' })).status, /`fresh`/.test(snapOf())], [200, true]);
    unlinkSync(join(H, '.claude-logins', 'linked'));
    for (const name of ['fresh', 'theirs']) rmSync(join(H, '.claude-logins', name), { recursive: true });

    // The file's errors: a fee of another owner's, a row of theirs that cannot be read (so is not listed), one of an
    // unknown login, and one of your own.
    const broken = `${kept.replace(/(`~\/\.claude-logins\/work` \| `ops@studia\.example` \| )`unused`/, '$1`secret`').replace('`~/.codex-logins/cx2` | `-`', '`~/.codex-logins/cx2` | `x@y.example`')}\n## Fees\n\n| Tool | Name | Plan | Monthly fee (USD) |\n|---|---|---|---|\n| codex | cx1 | Pro | secret |\n| claude | personal | Max | lots |\n`;
    writeFileSync(env.DESK_SUBSCRIPTIONS, broken);
    const lineOf = (text) => broken.split('\n').findIndex((l) => l.includes(text)) + 1;
    const HIDDEN = 'this row may belong to another owner, so what it says is not shown';
    const withErrors = await api('GET', '/api/subscriptions');
    t('DS-1884 AC3 the file\'s errors name no login that is or may be another owner\'s, only its line', withErrors.json?.errors,
      [`line ${lineOf('`secret`')}: ${HIDDEN}`, `line ${lineOf('x@y.example')}: ${HIDDEN}`, `line ${lineOf('| Pro |')}: ${HIDDEN}`, `line ${lineOf('| lots |')}: claude personal: fee "lots" is not dollars`]);
    for (const [name, path, body] of [['adding a Claude sign-in', '/api/logins', { op: 'add', tool: 'claude' }], ['adding an OpenCode Go one', '/api/subscriptions', { kind: 'opencode-go', name: 'new-go' }],
      ['turning yours off', '/api/logins', { op: 'set', tool: 'claude', name: 'spare', rule: 'unused' }]]) {
      const r = await api('POST', path, body), said = JSON.stringify(r.json);
      t(`DS-1884 AC3 nor does ${name}, refused for them, which still names your own row`, [r.status, /secret|cx1|cx2|claude work/.test(said), /claude personal: fee/.test(said), said.includes(HIDDEN)], [409, false, true, true]);
    }
    // While a row of another owner's cannot be read, or is gone, desk finds its signed-in folder again by the folder's name.
    const O = await import(join(BIN, 'subscription-owners.mjs'));
    const shown = async () => { const { subscriptions: x, usage } = (await E.buildModel(FIXED)).body; return { names: x.claude.map((c) => c.name), leaks: /ops@studia|theirs|claude-logins\/work|"work"/.test(JSON.stringify([x, usage])) }; };
    const workRow = kept.split('\n').find((l) => l.startsWith('| `claude` | `work` |'));
    const without = kept.replace(`${workRow}\n`, '');
    t('DS-1884 AC3 the snapshot leaves out a login of theirs whose row cannot be read', await shown(), { names: ['personal', 'spare'], leaks: false });
    const THEIRS = join(H, '.claude-logins', 'theirs');
    writeFileSync(env.DESK_SUBSCRIPTIONS, without);
    t('DS-1884 AC3 and one whose row was deleted by hand', await shown(), { names: ['personal', 'spare'], leaks: false });
    renameSync(WORK, THEIRS);
    for (const [how, text] of [['cannot be read', broken.replace('claude-logins/work`', 'claude-logins/theirs`')], ['is gone', without]]) {
      writeFileSync(env.DESK_SUBSCRIPTIONS, text);
      t(`DS-1884 AC3 and one whose folder has a name of its own, where its row ${how}`, await shown(), { names: ['personal', 'spare'], leaks: false });
    }
    t('DS-1884 AC3 nor can a write by that folder\'s name list it', (await api('POST', '/api/logins', { op: 'default', tool: 'claude', name: 'theirs' })).status, 403);
    renameSync(THEIRS, WORK);
    const spareRow = kept.split('\n').find((l) => l.startsWith('| `claude` | `spare` |'));
    writeFileSync(env.DESK_SUBSCRIPTIONS, kept.replace(`${spareRow}\n`, ''));
    t('DS-1884 control: one of yours found again is still shown', await shown(), { names: ['personal', 'spare'], leaks: false });

    // A login another owner removed, which their snapshot still names: a write by its name would list it again.
    const removedTable = (name) => `\n## Removed\n\n| Tool | Name | Folder | Removed |\n|---|---|---|---|\n| \`claude\` | \`${name}\` | \`~/.claude-logins/${name}\` | \`2026-11-20\` |\n`;
    writeFileSync(env.DESK_SUBSCRIPTIONS, without + removedTable('work'));
    const gone = snapOf();
    for (const body of [{ op: 'default' }, { op: 'set', rule: 'unused' }, { op: 'remove' }]) {
      const r = await api('POST', '/api/logins', { tool: 'claude', name: 'work', ...body });
      t(`DS-1884 AC3 logins ${body.op} on a login another owner removed is refused, and changes nothing`, [r.status, r.json?.error?.code, snapOf() === gone], [403, 'restricted', true]);
    }
    const employerPointer = join(modelsDir('employer'), 'current.json'), pointed = readFileSync(employerPointer, 'utf8');
    const putBack = () => api('POST', '/api/logins', { op: 'set', tool: 'claude', name: 'old', rule: 'unused' });
    mkdirSync(join(H, '.claude-logins', 'old'), { recursive: true });
    key('gone-go', 'good-key\n');
    writeFileSync(env.DESK_SUBSCRIPTIONS, kept + removedTable('old'));
    writeFileSync(employerPointer, '{');
    t('DS-1884 AC3 where their snapshot cannot be read, a removed login yours does not name is refused', (await putBack()).status, 403);
    t('DS-1884 AC3 and so is an OpenCode Go name whose key file is already there', (await api('POST', '/api/subscriptions', { kind: 'opencode-go', name: 'gone-go' })).json?.error?.code, 'restricted');
    writeFileSync(employerPointer, pointed);
    t('DS-1884 control: a removed login no snapshot names is put back', [(await putBack()).status, /^\| `claude` \| `old` \|.*`unused` \|$/m.test(snapOf())], [200, true]);
    rmSync(join(H, '.claude-logins', 'old'), { recursive: true });
    rmSync(join(keys, 'gone-go.key'));
    writeFileSync(env.DESK_SUBSCRIPTIONS, kept);
    t('DS-1884 AC1 a login that shares the account lists the same routes, though the snapshot names only the other', (await api('GET', '/api/subscriptions/3')).json?.routes?.map((r) => [r.release, r.effort]), [['pro', 'low'], ['pro', 'high']]);
    const drawn = async () => (await E.buildModel(FIXED)).body.subscriptions;
    const mine = await drawn();
    t('DS-1884 AC3 its figures as a role\'s default are left out of the usage lines', (await E.buildModel(FIXED)).body.usage.defaults.map((d) => d.n), [6]);
    const owners =O.subscriptionOwners();
    const onIt = { slug: 'x', name: 'x', source: 'row', known: false, on: null, off: null, next: [], passes: [] };
    const cut = O.ownOnly({ claude: [], codex: [], default_email: null, repos: [{ ...onIt, email: 'ops@studia.example', off: 'ops@studia.example' }, { ...onIt, email: 'cx1' }, { ...onIt, email: 'ben@studia.example' }],
      waiting: [{ kind: 'claude', name: 'work' }, { kind: 'claude', name: 'personal' }] }, owners);
    t('DS-1884 AC3 a repo pinned to one that is off, or to a Codex one, names no account, and a wait on one is left out', [cut.repos.map((r) => [r.email, r.off]), cut.waiting.map((w) => w.name)],
      [[[null, null], [null, null], ['ben@studia.example', null]], ['personal']]);
    const took = await api('POST', '/api/subscriptions/6/role', { role: 'reviews', ...GMAIL });
    t('DS-1884 AC3 a write that replaces it as the default does not name it', [took.status, took.json?.was, hidden.test(JSON.stringify(took.json)), /cx1/.test(took.json?.stdout ?? '')], [200, null, false, false]);
    writeFileSync(env.DESK_SUBSCRIPTIONS, snapOf().replaceAll('`cx2`', '`work`'));
    t('DS-1884 AC3 nor where a login of yours of another kind has its name', O.ownWords({ exit: 0, stdout: 'claude personal: default; work: unused\n', stderr: '' }, O.subscriptionOwners()).stdout, '');
    const refusal = (stderr) => O.ownWords({ exit: 1, stdout: '', stderr }, O.subscriptionOwners()).stderr;
    t('DS-1884 AC3 nor does a refusal that lists the logins with no kind', /work/.test(refusal('logins: no claude login "x": the logins are personal, work, spare, or a folder under ~/.claude-logins\n')), false);
    t('DS-1884 AC3 nor one that gives its kind', /work/.test(refusal('#2 claude work is signed out\n')), false);
    t('DS-1884 control: a refusal that gives your own login\'s kind is shown', [refusal('#5 codex work is signed out\n'), refusal('no codex login "work"\n')], ['#5 codex work is signed out\n', 'no codex login "work"\n']);
    writeFileSync(env.DESK_SUBSCRIPTIONS, snapOf().replace('| `codex` | `work` |', '| `codex` | `cx2` |'));
    t('DS-1884 control: a write naming only your own keeps desk-env\'s words', O.ownWords({ exit: 0, stdout: '#1 claude personal workers\n', stderr: '' }, owners).stdout, '#1 claude personal workers\n');
    t('DS-1884 AC3 the snapshot every window gets leaves them out, and the account a repo on one names', [mine.claude.map((x) => x.name), mine.codex.map((x) => x.name), hidden.test(JSON.stringify(mine))], [['personal', 'spare'], ['cx2'], false]);
    // What the last pass says of each ticket names the login it waits on: K-1's is at its limit, K-2 waits on that too.
    const LIMIT = at(29, 3, 33), limitAt = new Date(LIMIT * 1000).toISOString(), readAt = FIXED - 7 * MIN;
    const passSays = (vendor, login, other) => appendPassDecisions(join(H, '.desk-autopilot', 'studia__desk-skills'), passRecord({ at: new Date(FIXED - MIN).toISOString(), repo: 'studia__desk-skills',
      candidates: [['K-1', login], ['K-2', other]].map(([key, name]) => ({ key, kind: 'new', verdict: 'held', reason: 'usage', stage: '0', pool: { login: name, vendor } })),
      usageHold: { type: 'seven_day', resetsAt: LIMIT, vendor, login: { name: login }, seen: FIXED - MIN, reading: { five_hour: null, seven_day: { utilization: 1, resetsAt: LIMIT }, at: readAt, none: [] } } }));
    const saidOf = (subs) => { const r = subs.repos.find((x) => x.name === 'desk-skills'); return [r.next.map((x) => [x.key, x.pool.vendor, x.pool.login, x.pool.resets_at ?? null, x.evidence.at, x.next.at]), r.passes.map((p) => p.usage?.login ?? null)]; };
    const running = JSON.parse(readFileSync(join(env.DESK_HOME, 'repos', 'studia__desk-skills', 'queue.json'), 'utf8')).tickets;
    queue('studia__desk-skills', 0, { tickets: { ...running, ...Object.fromEntries(['K-1', 'K-2'].map((key) => [key, { key, state: 'triaged' }])) } });
    passSays('claude', 'personal', 'spare');
    t('DS-1884 control: a pass\'s word on your own login keeps its limit, and a wait on a limit that is not its own gives no time', saidOf(await drawn()),
      [[['K-1', 'claude', 'personal', limitAt, new Date(readAt).toISOString(), limitAt], ['K-2', 'claude', 'spare', null, null, null]], ['personal']]);
    passSays('claude', 'work', 'personal');
    t('DS-1884 AC3 and on another owner\'s gives its vendor alone', saidOf(await drawn()), [[['K-1', 'claude', null, null, null, null], ['K-2', 'claude', 'personal', null, null, null]], [null]]);

    writeFileSync(ownerFile, 'employer\n');
    t('DS-1884 read for the other owner, it is the first\'s that are restricted, logins on its account with it', (await list()).subscriptions.filter((r) => r.restricted).map((r) => r.n), [1, 3]);
    rmSync(ownerFile);
    t('DS-1884 with two owners and none named, neither\'s are shown', (await list()).subscriptions.filter((r) => r.restricted).map((r) => r.n), [1, 2, 3, 4]);
    writeFileSync(ownerFile, 'acme\n');
    const pointer = join(modelsDir('employer'), 'current.json'), was = readFileSync(pointer, 'utf8');
    writeFileSync(pointer, '{');
    t('DS-1884 where another owner\'s snapshot cannot be read, all but the session\'s own stay restricted', (await list()).subscriptions.filter((r) => !r.restricted).map((r) => r.n), [1, 3]);
    writeFileSync(pointer, was);

    // The bench's OpenCode Go key, which desk lists as a subscription named after its key file while no row holds it.
    // employer's snapshot names theirs-go, whose key file is the bench's, under its own name and under another.
    const beforeGo = snapOf(), providers = join(env.DESK_USAGE_DIR, 'bench-providers.json');
    const goFile = (base) => beforeGo.replaceAll('`work-kimi`', '`theirs-go`').replace('work-kimi.key', `${base}.key`);
    const bench = (base) => writeFileSync(providers, JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://opencode.example/anthropic', key_file: join(keys, `${base}.key`) } } }));
    const lines = (text, change) => text.split('\n').flatMap(change).join('\n');
    const noRow = (text) => lines(text, (l) => (l.includes('`theirs-go`') ? [] : [l]));
    // A Go row's Rule cell may hold any word, so it is a missing cell that makes one unreadable.
    const badRow = (text) => lines(text, (l) => [l.startsWith('| `opencode-go` | `theirs-go` |') ? l.replace(/ `unused` \|$/, '') : l]);
    writeFileSync(env.DESK_SUBSCRIPTIONS, goFile('work-kimi'));
    const withGo = JSON.parse(JSON.stringify({ v: 1, owner: 'employer', ...none, models: [e.model(2, 'secret-model')], routes: [e.route(13, 2, 'anthropic', 'secret/path', 'high'), e.route(14, 2, 'openai', 'secret/codex', 'high'), { ...e.route(15, 2, 'opencode-go', 'secret/go', 'high'), harness: 'opencode' }],
      pools: [e.pool(22, 'anthropic'), e.pool(23, 'openai'), e.pool(24, 'opencode-go')], entitlements: [e.draws(33, 13, 22, 'claude', 'work'), e.draws(34, 14, 23, 'codex', 'cx1'), e.draws(35, 15, 24, 'opencode-go', 'theirs-go')] }));
    t('DS-1884 the made-up snapshot naming an OpenCode Go one is sound', publish('employer', withGo, { now: FIXED }).problems, []);
    // While employer's has no row, acme's gmail stays shown as acme's own snapshot names it.
    const goToo = publish('acme', { v: 1, owner: 'acme', ...none, models: [a.model(1, 'pro')], routes: [a.route(11, 1, 'anthropic', 'glint/pro', 'high'), a.route(12, 1, 'anthropic', 'glint/pro', 'low'), { ...a.route(16, 1, 'opencode-go', 'glint/pro', 'high'), harness: 'opencode' }],
      pools: [a.pool(21, 'anthropic'), a.pool(26, 'opencode-go')], entitlements: [a.draws(31, 11, 21, 'claude', 'personal'), a.draws(32, 12, 21, 'claude', 'personal'), a.draws(36, 16, 26, 'opencode-go', 'gmail')] }, { now: FIXED });
    t('DS-1884 the made-up snapshot naming acme\'s own OpenCode Go one is sound', goToo.problems, []);
    key('theirs-go', 'good-key\n');
    for (const base of ['work-kimi', 'theirs-go']) {
      bench(base);
      for (const [how, text] of [['cannot be read', badRow(goFile(base))], ['was deleted', noRow(goFile(base))]]) {
        writeFileSync(env.DESK_SUBSCRIPTIONS, text);
        const l = await list(), row = l.subscriptions.find((s) => s.n === 8);
        t(`DS-1884 AC3 another owner's OpenCode Go one found by the bench's key ${base} is restricted where its row ${how}`,
          [l.subscriptions.length, row?.kind, row?.restricted, row?.name, /work-kimi|theirs-go/.test(JSON.stringify(l))], [8, 'opencode-go', true, null, false]);
        t(`DS-1884 control: and your own OpenCode Go one is not, where that row ${how}`, l.subscriptions.find((s) => s.name === 'gmail')?.restricted, undefined);
        const who = { kind: 'opencode-go', name: base };
        for (const [name, method, path, body] of [['its detail', 'GET', '/api/subscriptions/8'], ['its models', 'GET', '/api/subscriptions/8/models'],
          ['setting its model', 'PUT', '/api/subscriptions/8/model', { model: 'opencode-go/kimi-k3.1-pro', ...who }], ['making it a default', 'POST', '/api/subscriptions/8/role', { role: 'coding', ...who }],
          ['pinning a repo to it', 'PUT', '/api/repos/ai-agents/coding', { subscription: 8, ...who }], ['adding it by name', 'POST', '/api/subscriptions', who]]) {
          const r = await api(method, path, body);
          t(`DS-1884 AC3 ${name} is refused for bench key ${base} where its row ${how}, and changes nothing`, [r.status, r.json?.error?.code, /work-kimi|theirs-go/.test(JSON.stringify(r.json)), snapOf() === text], [403, 'restricted', false, true]);
        }
      }
      // A write to one of yours keeps the bench's row in the file, under its key file's name.
      const wrote = await api('PUT', '/api/subscriptions/6/model', { model: 'opencode-go/kimi-k3.1-pro', ...GMAIL });
      t(`DS-1884 AC3 and stays so once a write to yours has listed it as ${base}`, [wrote.status, snapOf().includes(`| \`opencode-go\` | \`${base}\` |`), (await list()).subscriptions.find((s) => s.n === 8)?.restricted, (await api('GET', '/api/subscriptions/8')).status], [200, true, true, 403]);
    }
    // With employer's snapshot naming no OpenCode Go one, the bench's is anyone's; unread, it may be theirs.
    writeFileSync(pointer, was);
    writeFileSync(env.DESK_SUBSCRIPTIONS, noRow(goFile('work-kimi')));
    bench('work-kimi');
    t('DS-1884 control: a bench key no snapshot can be naming is shown', (await list()).subscriptions.filter((r) => r.restricted).map((r) => r.n), [2, 4]);
    writeFileSync(pointer, '{');
    t('DS-1884 AC3 and is restricted where another owner\'s snapshot cannot be read', [(await list()).subscriptions.find((r) => r.n === 8)?.restricted, (await api('GET', '/api/subscriptions/8/models')).status], [true, 403]);
    writeFileSync(pointer, was);
    rmSync(providers);
    rmSync(join(keys, 'theirs-go.key'));
    writeFileSync(env.DESK_SUBSCRIPTIONS, beforeGo);

    // A Claude or Codex login of theirs whose row was deleted, which desk finds in the tool's own folder and any write
    // then lists as `default`: theirs before that write, and after it. A read is such a write
    // while a repo's config pins an account and the Repos table has no row for it, so each repo has one here.
    const repoRows = Q.loadRepos(FIXED).map((r) => `| \`${r.slug}\` | \`-\` | \`-\` |`).join('\n');
    const goLine = `| \`opencode-go\` | \`gmail\` | \`${join(keys, 'gmail.key')}\` | \`unused\` |`;
    for (const [kind, other] of [['codex', '| `claude` | `personal` | `~/.claude-logins/personal` | `default` |'], ['claude', '| `codex` | `cx1` | `~/.codex-logins/cx1` | `default` |']]) {
      const own = join(H, `.${kind}`), had = existsSync(own);
      mkdirSync(own, { recursive: true });
      writeFileSync(env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${other}\n${goLine}\n\n| Repo | Coding | Reviews |\n|---|---|---|\n${repoRows}\n`);
      for (const when of ['before a write', 'once a write to yours has listed it']) {
        const rowOf = (await list()).subscriptions.find((s) => s.kind === kind), at = `/api/subscriptions/${rowOf?.n}`;
        t(`DS-1884 AC3 another owner's ${kind} login in the tool's own folder is restricted ${when}`, [rowOf?.restricted, rowOf?.name, snapOf().includes(`| \`${kind}\` | \`default\` |`)], [true, null, when !== 'before a write']);
        t(`DS-1884 AC3 and its detail and making it a default are refused ${when}`, [(await api('GET', at)).status, (await api('POST', `${at}/role`, { role: 'reviews', kind, name: 'default' })).status], [403, 403]);
        if (kind === 'claude') t(`DS-1884 AC3 and so is a login write by its name ${when}`, (await api('POST', '/api/logins', { op: 'default', tool: 'claude', name: 'default' })).status, 403);
        t(`DS-1884 AC3 and the snapshot leaves it out ${when}`, (await drawn())[kind].some((x) => x.name === 'default'), false);
        if (when === 'before a write') t(`DS-1884 control: a write to yours is taken beside a ${kind} login of theirs`, (await api('PUT', '/api/subscriptions/2/model', { model: 'opencode-go/kimi-k3.1-pro', ...GMAIL })).status, 200);
      }
      if (!had) rmSync(own, { recursive: true });
    }
    // And one found under the logins folder, which pinning the accounts lists under its folder's name.
    writeFileSync(env.DESK_SUBSCRIPTIONS, beforeGo.replace('| `work` | `~/.claude-logins/work`', '| `theirs` | `~/.claude-logins/theirs`'));
    renameSync(WORK, THEIRS);
    t('DS-1884 AC3 one listed under its folder\'s name is restricted too, and yours are not', (await list()).subscriptions.filter((r) => r.restricted).map((r) => r.n), [2, 4]);
    t('DS-1884 AC3 and the snapshot leaves it out', await shown(), { names: ['personal', 'spare'], leaks: false });
    renameSync(THEIRS, WORK);
    writeFileSync(env.DESK_SUBSCRIPTIONS, beforeGo);

    // A Token Pass subscription of theirs beside one of yours. Neither has a key where Vercel would be asked about it.
    {
      const kind = TP.kind, who = { kind, name: 'theirs-pass' }, kimi = beforeGo.split('\n').find((l) => l.startsWith('| `opencode-go` | `work-kimi` |'));
      const tpLine = (name) => kimi.replace('`opencode-go`', `\`${kind}\``).replace('`work-kimi`', `\`${name}\``).replace(/`[^`]*work-kimi\.key`/, `\`${join(tpKeys, `${name}.key`)}\``);
      const alone = beforeGo.replace(kimi, `${kimi}\n${tpLine('mine-pass')}`), withPass = alone.replace(tpLine('mine-pass'), `${tpLine('mine-pass')}\n${tpLine('theirs-pass')}`);
      writeFileSync(env.DESK_SUBSCRIPTIONS, withPass);
      const { problems } = publish('employer', { v: 1, owner: 'employer', ...none, models: [e.model(2, 'secret-model')], routes: [e.route(13, 2, 'anthropic', 'secret/path', 'high'), e.route(14, 2, 'openai', 'secret/codex', 'high'), e.route(17, 2, kind, 'secret/pass', 'high')],
        pools: [e.pool(22, 'anthropic'), e.pool(23, 'openai'), e.pool(27, kind)], entitlements: [e.draws(33, 13, 22, 'claude', 'work'), e.draws(34, 14, 23, 'codex', 'cx1'), e.draws(37, 17, 27, kind, 'theirs-pass')] }, { now: FIXED });
      const l = await list();
      t('DS-1884 AC3 another owner\'s Token Pass one is restricted, with none of its credit, and yours is not', [problems, l.subscriptions.filter((r) => r.kind === kind).map((r) => [r.n, r.restricted ?? false, r.name, 'credit' in r]), /theirs-pass/.test(JSON.stringify(l))],
        [[], [[9, false, 'mine-pass', true], [10, true, null, false]], false]);
      const refused = async (tries, how) => {
        const kept_ = snapOf();
        for (const [what, method, path, body] of tries) {
          const r = await api(method, path, body);
          t(`DS-1884 AC3 ${what} is refused where another owner's Token Pass one ${how}, and changes nothing`, [r.status, r.json?.error?.code, /theirs-pass/.test(JSON.stringify(r.json)), snapOf() === kept_], [403, 'restricted', false, true]);
        }
      };
      const byName = [['adding it by name', 'POST', '/api/subscriptions', who], ['asking where its key goes', 'POST', '/api/subscriptions/key-file', who]];
      const cased = await api('POST', '/api/subscriptions/key-file', { kind, name: 'Theirs-Pass' });
      t('DS-1884 AC3 nor does asking by its name in another case give the name listed', [cased.status, cased.json?.error?.code, /theirs-pass/.test(JSON.stringify(cased.json))], [403, 'restricted', false]);
      t('DS-1884 control: yours, already added, is refused by its name', await api('POST', '/api/subscriptions/key-file', { kind, name: 'mine-pass' }).then((r) => [r.status, /named mine-pass/.test(r.json?.error?.message ?? '')]), [409, true]);
      await refused([['its detail', 'GET', '/api/subscriptions/10'], ['its models', 'GET', '/api/subscriptions/10/models'], ['setting its model', 'PUT', '/api/subscriptions/10/model', { model: `${kind}/zai/glm-5.3`, ...who }],
        ['pinning a repo to it', 'PUT', '/api/repos/ai-agents/coding', { subscription: 10, ...who }], ...byName], 'is listed');
      const orphan = (name) => `line 3: a Vercel Token Pass row for ${name}, which is not one of the subscriptions`;
      t('DS-1884 AC3 a file error naming it keeps its line alone, and one naming yours is whole', O.ownErrors([orphan('theirs-pass'), orphan('mine-pass')], O.subscriptionOwners()), [`line 3: ${HIDDEN}`, orphan('mine-pass')]);
      passSays(kind, 'theirs-pass', 'mine-pass');
      t('DS-1884 AC3 what the last pass says of it gives its vendor alone', saidOf(await drawn()), [[['K-1', kind, null, null, null, null], ['K-2', kind, 'mine-pass', null, null, null]], [null]]);
      // The vendor fallback names the subscription each vendor would use, and keeps where the pass moved work from.
      const { fallbackStatePath, writeFallbackState } = await import(join(BIN, 'fallback-state.mjs'));
      const statePath = fallbackStatePath(join(H, '.desk-autopilot', 'studia__desk-skills'));
      const chainOf = async (order) => { const put = await api('PUT', '/api/fallback', { order }); return [put.json?.fallback_chain, (await E.buildModel(FIXED)).body.fallback_chain]; };
      const passOf = (c) => { const v = [...c.vendors, ...c.unused].find((x) => x.vendor === kind); return [v.subscription, v.why ?? null, c.state.skipped.map((x) => x.why), c.state.pinned]; };
      writeFallbackState({ skipped: [{ vendor: kind, why: '#9 vercel-token-pass theirs-pass has no key' }], pinned: { key_file: join(tpKeys, 'theirs-pass.key'), to: 'go' } }, statePath, new Date(FIXED));
      const NOT_YOURS = 'its subscription belongs to another owner';
      writeFileSync(env.DESK_SUBSCRIPTIONS, beforeGo.replace(kimi, `${kimi}\n${tpLine('theirs-pass')}`));
      for (const [where, order, why] of [['in the order', [kind, 'go', 'codex'], NOT_YOURS], ['out of it', ['go', 'codex'], null]]) {
        const chains = await chainOf(order);
        t(`DS-1884 AC3 the fallback, written and in the snapshot, gives theirs by number alone with its vendor ${where}`, [chains.map(passOf), /theirs-pass|cx1/.test(JSON.stringify(chains))],
          [Array(2).fill([{ n: 9, name: null }, why, [NOT_YOURS], null]), false]);
      }
      writeFileSync(env.DESK_SUBSCRIPTIONS, withPass);
      t('DS-1884 control: and yours by its name', (await chainOf(['go', 'codex'])).map((c) => passOf(c)[0]), Array(2).fill({ n: 9, name: 'mine-pass' }));
      // When a limit resets is the login's it is on: WORK is theirs, PERSONAL yours, and codex cx1 theirs.
      const BACK = '2026-12-01T08:00:00.000Z', CLAUDE = { vendor: 'claude', at: BACK };
      for (const [whose, login, first, back, firstAt] of [['their Claude login\'s', WORK, CLAUDE, null, null], ['a login\'s nobody recorded', undefined, CLAUDE, null, null],
        ['their Codex login\'s, beside yours', PERSONAL, { vendor: 'codex', at: BACK }, BACK, null], ['yours', PERSONAL, CLAUDE, BACK, BACK]]) {
        writeFallbackState({ claude_login: login, claude_back_at: BACK, hold: { first_back: first } }, statePath, new Date(FIXED));
        t(`DS-1884 AC3 the fallback gives a reset only where it is of a login of yours: ${whose}`, (await chainOf(['go', 'codex'])).map(({ state: x }) => [x.claude_back_at, x.hold.first_back, x.claude_login]),
          Array(2).fill([back, { vendor: first.vendor, at: firstAt }, null]));
      }
      rmSync(statePath);
      writeFileSync(env.DESK_SUBSCRIPTIONS, alone);
      mkdirSync(tpKeys, { recursive: true });
      writeFileSync(join(tpKeys, 'theirs-pass.key'), 'tp-theirs\n', { mode: 0o600 });
      await refused(byName, 'has no row and its key file is there');
      rmSync(tpKeys, { recursive: true });
      writeFileSync(env.DESK_SUBSCRIPTIONS, beforeGo);
    }

    rmSync(modelsDir('employer'), { recursive: true });
    t('DS-1884 control: with one owner here every subscription is its own', [(await list()).subscriptions.some((r) => r.restricted), (await api('GET', '/api/subscriptions/2')).status, await drawn().then((x) => [x.claude.length, x.codex.length])], [false, 200, [3, 2]]);

    // One login of employer's, for each tool, through every way desk can hold it. Whatever the way, neither the list,
    // its detail, the live snapshot, a write by its number nor a write by its name shows or takes it, nor does a sign-in
    // on its account, and acme's own three stay as they are. Everything of employer's has `theirs` in its name, folder
    // or account; `b` is a second login on the same account.
    const { spawnSync } = await import('node:child_process');
    const { benchGoKeyFile } = await import(join(BIN, 'desk-env.mjs'));
    const L = await import(join(BIN, 'logins.mjs'));
    writeFileSync(join(T, 'bin', 'codex'), '#!/bin/sh\n[ -f "${CODEX_HOME:-$HOME/.codex}/auth.json" ]\n', { mode: 0o755 });
    const roots = { claude: join(H, '.claude-logins'), codex: join(H, '.codex-logins') };
    const ownDir = { claude: join(H, '.claude'), codex: join(H, '.codex') };
    const signIn = (tool, dir, email) => {
      mkdirSync(dir, { recursive: true });
      if (tool === 'codex') { writeFileSync(join(dir, 'auth.json'), JSON.stringify({ tokens: { id_token: `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.x` } })); return; }
      account(dir === ownDir.claude ? join(H, '.claude.json') : join(dir, '.claude.json'), email, 'Pro');
      writeFileSync(join(dir, 'status.json'), JSON.stringify({ loggedIn: true, email }));
    };
    const signOut = (tool, dir) => { for (const f of tool === 'codex' ? [join(dir, 'auth.json')] : [join(dir, 'status.json'), dir === ownDir.claude ? join(H, '.claude.json') : join(dir, '.claude.json')]) rmSync(f, { force: true }); };
    const naming = (owner, subs) => {
      rmSync(modelsDir(owner), { recursive: true, force: true });
      const m = made(owner);
      return publish(owner, { v: 1, owner, ...none, models: [m.model(1, 'pro')],
        routes: subs.map(([kind], i) => ({ ...m.route(10 + i, 1, L.PROVIDER_OF[kind], 'glint/pro', 'high'), ...(kind === L.GO ? { harness: 'opencode' } : {}) })),
        pools: subs.map(([kind], i) => m.pool(20 + i, L.PROVIDER_OF[kind])), entitlements: subs.map(([kind, name], i) => m.draws(30 + i, 10 + i, 20 + i, kind, name)) }, { now: FIXED }).problems;
    };
    const deskEnv = (...args) => { const r = spawnSync(process.execPath, [join(BIN, 'desk-env.mjs'), ...args], { env: process.env, encoding: 'utf8' }); if (r.status !== 0) throw new Error(`desk-env ${args.join(' ')}: ${r.stderr}`); };
    const editRow = (tool, name, change) => writeFileSync(env.DESK_SUBSCRIPTIONS, lines(snapOf(), (l) => (l.startsWith(`| \`${tool}\` | \`${name}\` |`) || (tool === L.GO && l.startsWith(`| \`${name}\` |`)) ? change(l) : [l])));
    const deleteRow = (tool, name) => editRow(tool, name, () => []);
    const breakRow = (tool, name) => editRow(tool, name, (l) => [l.replace(/ `[^`]*` \|$/, '')]);
    const removeIt = (tool, name) => (tool === L.GO ? deskEnv('subscription', 'remove', String(L.numbered(L.readSubscriptions(env.DESK_SUBSCRIPTIONS)).find((s) => s.tool === tool && s.name === name).n)) : deskEnv('logins', 'remove', tool, name));
    // A write to one of acme's: it saves every login desk found by itself as a row.
    const writeYours = () => deskEnv('subscription', 'model', String(L.numbered(L.readSubscriptions(env.DESK_SUBSCRIPTIONS)).find((s) => s.name === 'gmail').n), 'opencode-go/kimi-k3.1-pro');
    const LOGINS = ['claude', 'codex'], ALL = [...LOGINS, L.GO];
    // [the way desk holds it, the tools it can happen to, how the file gets there from it being listed (a = { tool, name }),
    //  where it starts: `named` (its name, `theirs` if not said), `base` (its folder's or key file's name, its own if not
    //  said, null for the tool's own folder, or for OpenCode Go the bench's key), `b` (listed or only found)]
    const WAYS = [
      ['listed', ALL, () => {}],
      ['listed, with b listed', ALL, () => {}, { b: 'listed' }],
      ['listed, with b found', LOGINS, () => {}, { b: 'found' }],
      ['listed as the tool\'s own default', LOGINS, () => {}, { named: 'default', base: null, b: 'found' }],
      ['listed, then its row renamed by hand', ALL, (a) => editRow(a.tool, a.name, (l) => [l.replace('`theirs`', '`theirs-now`')])],
      ['found, its row deleted', ALL, (a) => deleteRow(a.tool, a.name)],
      ['found by its folder\'s own name', ALL, (a) => deleteRow(a.tool, a.name), { base: 'theirs-dir' }],
      ['found in the tool\'s own folder, or by the bench\'s key', ALL, (a) => deleteRow(a.tool, a.name), { base: null }],
      ['its row deleted, with b listed', ALL, (a) => deleteRow(a.tool, a.name), { b: 'listed' }],
      ['saved as default by a write to another', ALL, (a) => { deleteRow(a.tool, a.name); writeYours(); }, { base: null }],
      ['unreadable', ALL, (a) => breakRow(a.tool, a.name)],
      ['unreadable, its folder with a name of its own', ALL, (a) => breakRow(a.tool, a.name), { base: 'theirs-dir' }],
      ['unreadable, in the tool\'s own folder', ALL, (a) => breakRow(a.tool, a.name), { base: null }],
      ['unreadable, with b listed', ALL, (a) => breakRow(a.tool, a.name), { b: 'listed' }],
      ['removed', ALL, (a) => removeIt(a.tool, a.name)],
      ['removed, with b listed', ALL, (a) => removeIt(a.tool, a.name), { b: 'listed' }],
      ['removed, with b found', LOGINS, (a) => removeIt(a.tool, a.name), { b: 'found' }],
      ['removed and signed out, with b listed', LOGINS, (a) => { removeIt(a.tool, a.name); signOut(a.tool, a.dir); }, { b: 'listed' }],
      ['removed and signed in to another account, with b found', LOGINS, (a) => { removeIt(a.tool, a.name); signIn(a.tool, a.dir, 'theirs-too@other.example'); }, { b: 'found' }],
      ['its row deleted, then removed by its folder\'s own name', LOGINS, (a) => { deleteRow(a.tool, a.name); removeIt(a.tool, 'theirs-dir'); }, { base: 'theirs-dir' }],
      ['removed, then its Removed row deleted', ALL, (a) => { removeIt(a.tool, a.name); deleteRow(a.tool, a.name); }],
      ['moved by logins migrate', ['claude'], () => deskEnv('logins', 'migrate'), { named: 'default', base: null, b: 'found' }],
      ['moved by logins migrate, ~/.claude signed out since', ['claude'], (a) => { deskEnv('logins', 'migrate'); signOut(a.tool, a.dir); }, { named: 'default', base: null, b: 'found' }],
      ['moved by logins pin on b', ['claude'], () => deskEnv('logins', 'pin', 'claude', 'theirs-b'), { named: 'default', base: null, b: 'found' }],
      ['listed and pinned by logins migrate', ['claude'], () => deskEnv('logins', 'migrate')],
      ['its row deleted, then listed by logins migrate', ['claude'], (a) => { deleteRow(a.tool, a.name); deskEnv('logins', 'migrate'); }, { base: 'theirs-dir' }],
      ['listed and signed out', LOGINS, (a) => signOut(a.tool, a.dir)],
      ['listed and signed out, with b listed', LOGINS, (a) => signOut(a.tool, a.dir), { b: 'listed' }],
      ['listed and signed out, with b found', LOGINS, (a) => signOut(a.tool, a.dir), { b: 'found' }],
      ['listed and signed in to another account, with b listed', LOGINS, (a) => signIn(a.tool, a.dir, 'theirs-too@other.example'), { b: 'listed' }],
      ['listed and signed in to yours', LOGINS, (a) => signIn(a.tool, a.dir, 'ben@studia.example')],
      ['listed first and signed in to yours', LOGINS, (a) => signIn(a.tool, a.dir, 'ben@studia.example'), { ahead: true }],
      ['pinned, then signed in to yours', ['claude'], (a) => { deskEnv('logins', 'migrate'); signIn(a.tool, a.dir, 'ben@studia.example'); }],
      ['pinned, then signed in to another account, with b listed', ['claude'], (a) => { deskEnv('logins', 'migrate'); signIn(a.tool, a.dir, 'theirs-too@other.example'); }, { b: 'listed' }],
      // Your own login shows their account's figures while its folder is signed in to it, so it is theirs meanwhile.
      ['listed, with yours signed in to its account', LOGINS, (a) => signIn(a.tool, folderOf(a.tool, MINE.find(([k]) => k === a.tool)[1]), 'theirs@other.example'), { taken: true }],
      ['listed, a repo pinned to its email, then signed out', ['claude'], (a) => { deskEnv('subscription', 'set', 'studia__studia-web', 'theirs@other.example'); signOut(a.tool, a.dir); }],
    ];
    const MINE = [['claude', 'personal'], ['codex', 'mine'], [L.GO, 'gmail']];
    const goPath = (name) => join(keys, `${name}.key`), folderOf = (tool, name) => (tool === L.GO ? goPath(name) : join(roots[tool], name));
    for (const [way, tools, move, { named = 'theirs', base = named, b = null, taken = false, ahead = false } = {}] of WAYS) for (const tool of tools) {
      for (const d of [...Object.values(roots), ...Object.values(ownDir), join(H, '.claude.json'), keys, providers]) rmSync(d, { recursive: true, force: true });
      mkdirSync(keys, { recursive: true });
      const a = { tool, name: named, dir: base !== null ? folderOf(tool, base) : tool === L.GO ? goPath('theirs-bench') : ownDir[tool] };
      const seconds = b ? [{ tool, name: 'theirs-b', dir: folderOf(tool, 'theirs-b') }] : [];
      for (const [k, name] of MINE) if (k === L.GO) key(name, 'good-key\n'); else signIn(k, folderOf(k, name), 'ben@studia.example');
      for (const s of [a, ...seconds]) if (tool === L.GO) writeFileSync(s.dir, 'good-key\n', { mode: 0o600 }); else signIn(tool, s.dir, 'theirs@other.example');
      if (tool === L.GO && base === null) bench('theirs-bench');
      const rowsAt = [...MINE.map(([k, name]) => [k, name, folderOf(k, name), k === L.GO ? 'unused' : 'default']), ...[a, ...(b === 'listed' ? seconds : [])].map((s) => [s.tool, s.name, s.dir, 'unused'])];
      if (ahead) rowsAt.reverse();
      const goRows = rowsAt.filter(([k]) => k === L.GO).map(([, name]) => `| \`${name}\` | \`${name === 'gmail' ? 'ben@studia.example' : 'theirs@other.example'}\` | \`-\` | \`-\` |\n`).join('');
      writeFileSync(env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${rowsAt.map((r) => `| ${r.map((c) => `\`${c}\``).join(' | ')} |\n`).join('')}\n| Name | Account | Plan | Model |\n|---|---|---|---|\n${goRows}\n| Repo | Coding | Reviews |\n|---|---|---|\n${repoRows}\n`);
      const sound = [L.readSubscriptions(env.DESK_SUBSCRIPTIONS).errors, naming('acme', MINE), naming('employer', [[tool, named]])].flat();
      let failed = null;
      try { move(a); } catch (e) { failed = e.message; }
      const yours = MINE.filter(([k]) => !taken || k !== tool);
      const at = snapOf(), dirs = [...[a, ...seconds].map((s) => s.dir), ...MINE.filter((m) => !yours.includes(m)).map(([k, name]) => folderOf(k, name))], leaks = (x) => /theirs/.test(JSON.stringify(x));
      const theirs = L.numbered(L.withBenchGo(L.readSubscriptions(env.DESK_SUBSCRIPTIONS), benchGoKeyFile())).filter((s) => s.tool === tool && dirs.includes(s.dir));
      const vendor = tool === L.GO ? 'go' : tool, ownName = MINE.find(([k]) => k === tool)[1];
      passSays(vendor, a.name, ownName);
      const l = await list(), live = (await E.buildModel(FIXED)).body;
      t(`DS-1884 AC3 and what the last pass says of another owner's ${tool} login ${way} gives its vendor alone`, saidOf(live.subscriptions),
        [[['K-1', vendor, null, null, null, null], ['K-2', vendor, taken ? null : ownName, null, null, null]], [null]]);
      // A tool's own folder is always drawn, so where it is not theirs it may be there, signed in to nothing.
      const names = (k) => live.subscriptions?.[k]?.map((x) => x.name).filter((x) => x !== 'default' || (k === tool && a.dir === ownDir[k]));
      const refused = [], by = async (what, method, path, body) => { const r = await api(method, path, body); if (r.status !== 403 || r.json?.error?.code !== 'restricted' || leaks(r.json)) refused.push(`${what}: ${r.status} ${JSON.stringify(r.json)}`); };
      for (const s of theirs) {
        await by(`detail #${s.n}`, 'GET', `/api/subscriptions/${s.n}`);
        await by(`role #${s.n}`, 'POST', `/api/subscriptions/${s.n}/role`, { role: 'reviews', kind: s.tool, name: s.name });
        if (tool === L.GO) await by(`models #${s.n}`, 'GET', `/api/subscriptions/${s.n}/models`);
      }
      // By name: the one it is listed or was removed under, and its folder's.
      const byName = [...new Set([...theirs.map((s) => s.name), ...L.readSubscriptions(env.DESK_SUBSCRIPTIONS).removed.filter((r) => r.tool === tool && dirs.includes(r.dir)).map((r) => r.name), named, ...[a, ...seconds].filter((s) => s.dir !== ownDir[tool]).map((s) => s.dir.split('/').at(-1).replace(/\.key$/, ''))])];
      for (const name of byName) {
        if (tool === L.GO) await by(`add ${name}`, 'POST', '/api/subscriptions', { kind: tool, name });
        if (tool === 'claude') for (const op of [{ op: 'default' }, { op: 'set', rule: 'unused' }, { op: 'remove' }]) await by(`${op.op} ${name}`, 'POST', '/api/logins', { tool, name, ...op });
        if (tool === 'codex' && (await api('POST', '/api/logins', { op: 'set', tool, name, rule: 'unused' })).status !== 400) refused.push(`set ${name}`);
      }
      // A new folder signed in to its account. The file's unreadable row refuses the add itself.
      let signedIn = null;
      if (tool !== L.GO) {
        const added = await api('POST', '/api/logins', { op: 'add', tool, ...(tool === 'codex' ? { name: 'new' } : {}) });
        if (added.status === 200) {
          signIn(tool, folderOf(tool, added.json.name), 'theirs@other.example');
          const c = (await api('POST', '/api/logins', { op: 'check', tool, name: added.json.name })).json;
          signedIn = c.state === 'failed' && c.why === 'same' && !leaks(c) ? null : c;
        } else if (added.status !== 409 || leaks(added.json)) signedIn = added;
      }
      t(`DS-1884 AC3 another owner's ${tool} login ${way} is neither shown nor taken`,
        { sound, failed, list: [theirs.filter((s) => !l.subscriptions?.find((x) => x.n === s.n)?.restricted).map((s) => s.name), leaks(l)], live: [names('claude'), names('codex'), leaks([live.subscriptions, live.usage])], refused, signedIn, changed: snapOf() !== at },
        { sound: [], failed: null, list: [[], false], live: [...LOGINS.map((k) => yours.filter((m) => m[0] === k).map((m) => m[1])), false], refused: [], signedIn: null, changed: false });
      t(`DS-1884 control: with ${tool} ${way}, yours are shown, sharing no figures with theirs`, yours.map(([k, name]) => l.subscriptions?.some((s) => s.kind === k && s.name === name && !s.restricted && !theirs.some((x) => x.n === s.pool))), yours.map(() => true));
    }
    // The last way left a repo pinned to their email, which no login here is signed in to.
    const unpinned = await api('PUT', '/api/repos/studia-web/coding', { subscription: 'default' });
    t('DS-1884 AC3 a write that replaces a repo\'s pin to their signed-out account does not name it', [unpinned.status, /theirs/.test(JSON.stringify(unpinned.json)), /theirs@/.test(snapOf())], [200, false, false]);
    const wrong = (email) => O.ownUnusable({ unusable: { label: 'Wrong account', why: `is signed in to ${email}` } }, O.subscriptionOwners()).unusable.why;
    t('DS-1884 AC3 a kept sign-in check names no account of theirs, and one of yours it does', [wrong('theirs@other.example'), wrong('ben@studia.example')], ['is signed in to another account', 'is signed in to ben@studia.example']);
    // Another process takes your cx-gone out of the file while the read waits on OpenCode, so theirs takes mine's number.
    const row = (k, name, dir, rule) => `| \`${k}\` | \`${name}\` | \`${dir}\` | \`${rule}\` |\n`, goneRow = row('codex', 'cx-gone', folderOf('codex', 'cx-gone'), 'unused');
    signIn('codex', folderOf('codex', 'mine'), 'ben@studia.example'); signIn('codex', folderOf('codex', 'theirs'), 'theirs@other.example');
    const before4 = `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${row('claude', 'personal', folderOf('claude', 'personal'), 'default')}${goneRow}${row('codex', 'mine', folderOf('codex', 'mine'), 'default')}${row('codex', 'theirs', folderOf('codex', 'theirs'), 'unused')}${row(L.GO, 'gmail', goPath('gmail'), 'unused')}\n| Repo | Coding | Reviews |\n|---|---|---|\n${repoRows}\n`;
    writeFileSync(env.DESK_SUBSCRIPTIONS, before4);
    t('DS-1884 the made-up snapshot naming a Codex login is sound', naming('employer', [['codex', 'theirs']]), []);
    whileOpenCodeAnswers = () => writeFileSync(env.DESK_SUBSCRIPTIONS, before4.replace(goneRow, ''));
    const midRead = (await list()).subscriptions;
    t('DS-1884 AC3 a row that leaves the file while a read waits puts no figures of theirs on yours', [snapOf().includes('cx-gone'), midRead.map((s) => [s.n, s.restricted ? null : s.name, s.model_label])],
      [false, [[1, 'personal', 'n/a'], [2, null, 'n/a'], [3, 'mine', 'n/a'], [4, null, 'n/a'], [5, 'gmail', 'not set']]]);
    t('DS-1884 AC3 a row that left the file while the list was read is not shown', [O.subscriptionOwners().restricted('claude', 'gone-meanwhile'), O.subscriptionOwners().restricted('claude', 'personal')], [true, false]);

    // A sign-in or the file changing while an answer waits, in each direction: whose a row is is read on both sides of
    // the wait, and it is theirs if either reading says so. Rows, in order: another tool's, `theirs`, `gone`, yours,
    // `mine-b`, your OpenCode Go one; `gone`, yours and `mine-b` are on your account, so they share one allowance.
    const YOU = 'ben@studia.example', THEM = 'theirs@other.example';
    const leak = (x) => /theirs/.test(JSON.stringify(x));
    const fileOf = (tool, without = null) => {
      const other = MINE.find(([k]) => k !== tool && k !== L.GO), own = MINE.find(([k]) => k === tool)[1];
      const rowsOf = [[...other, 'default'], [tool, 'theirs', 'unused'], [tool, 'gone', 'unused'], [tool, own, 'default'], [tool, 'mine-b', 'unused'], [L.GO, 'gmail', 'unused']];
      return `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${rowsOf.filter(([, name]) => name !== without).map(([k, name, rule]) => row(k, name, folderOf(k, name), rule)).join('')}\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| \`gmail\` | \`${YOU}\` | \`-\` | \`opencode-go/kimi-k3.1-pro\` |\n\n| Repo | Coding | Reviews |\n|---|---|---|\n${repoRows}\n`;
    };
    const lay = (tool) => {
      for (const d of [...Object.values(roots), ...Object.values(ownDir), join(H, '.claude.json')]) rmSync(d, { recursive: true, force: true });
      const own = MINE.find(([k]) => k === tool)[1];
      for (const [k, name] of MINE) if (k !== L.GO) signIn(k, folderOf(k, name), YOU);
      for (const name of ['gone', 'mine-b']) signIn(tool, folderOf(tool, name), YOU);
      signIn(tool, folderOf(tool, 'theirs'), THEM);
      writeFileSync(env.DESK_SUBSCRIPTIONS, fileOf(tool));
      return { own, dir: folderOf(tool, own), problems: [naming('acme', MINE), naming('employer', [[tool, 'theirs']])].flat() };
    };
    // [what changes, how it starts, what the wait does, the rows of the tool restricted by it, the numbers yours is listed
    //  sharing with, null where it is restricted]
    const MEANWHILE = [
      ['yours is signed back in from their account', (tool, own) => signIn(tool, own.dir, THEM), (tool, own) => signIn(tool, own.dir, YOU), [2, 4], null],
      ['yours is signed in to their account', () => {}, (tool, own) => signIn(tool, own.dir, THEM), [2, 4], null],
      ['a row of theirs leaves the file', () => {}, (tool) => writeFileSync(env.DESK_SUBSCRIPTIONS, fileOf(tool, 'theirs')), [2], [3, 5]],
      ['a row of yours leaves the file', () => {}, (tool) => writeFileSync(env.DESK_SUBSCRIPTIONS, fileOf(tool, 'gone')), [2, 3], [5]],
      ['your own row leaves the file', () => {}, (tool, own) => writeFileSync(env.DESK_SUBSCRIPTIONS, fileOf(tool, own.own)), [2, 4], null],
    ];
    for (const [what, start, change, shut, sharing] of MEANWHILE) for (const tool of LOGINS) {
      const set = () => { const own = lay(tool); start(tool, own); return own; };
      let own = set(), happened = 0;
      whileOpenCodeAnswers = () => { change(tool, own); happened += 1; };
      const l = await list();
      // Yours that are not restricted share the first of them's number.
      const open = [3, 4, 5].filter((n) => !shut.includes(n));
      t(`DS-1884 AC3 ${what} while the ${tool} list waits on OpenCode: nothing of theirs is sent, nor a row the readings disagree on`,
        [own.problems, happened, l.subscriptions.filter((s) => s.restricted).map((s) => [s.n, s.name, s.account, s.plan, s.reading]), l.subscriptions.filter((s) => open.includes(s.n)).map((s) => [s.n, s.pool]), leak(l)],
        [[], 1, shut.map((n) => [n, null, null, null, null]), open.map((n) => [n, open[0]]), false]);
      const seen = async (r) => (r.status === 200 ? r.json.shared_with : [r.status, r.json?.error?.code]);
      const want = sharing ?? [403, 'restricted'];
      own = set();
      whileOpenCodeAnswers = () => change(tool, own);
      const onKeys = await api('GET', '/api/subscriptions/4');
      own = set(); happened = 0;
      // The clock is read for the rows' usage once OpenCode has answered, then as the routes are asked for.
      whileOpenCodeAnswers = () => { let n = 0; onClock = () => { if (++n < 2) return; onClock = null; change(tool, own); happened += 1; }; };
      const onRoutes = await api('GET', '/api/subscriptions/4');
      onClock = null;
      // One already restricted when the routes would be asked for is refused before them, so nothing changes there.
      t(`DS-1884 AC3 and its detail, where ${what} during that wait, or while the ${tool} routes are read`, [await seen(onKeys), leak(onKeys.json), await seen(onRoutes), leak(onRoutes.json), happened], [want, false, want, false, what.includes('back') ? 0 : 1]);
    }
    whileOpenCodeAnswers = null;

    // The same while a desk-env command runs: a stand-in says when it starts and ends, then runs the real one.
    const standIn = join(T, 'stand-in');
    mkdirSync(standIn, { recursive: true });
    writeFileSync(join(standIn, 'desk-env.mjs'), `import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2), tell = (when) => fetch('http://127.0.0.1:${ocPort}/desk-env?' + encodeURIComponent([when, ...args].join(' ')));
await tell('before');
const r = spawnSync(process.execPath, [${JSON.stringify(join(BIN, 'desk-env.mjs'))}, ...args], { encoding: 'utf8' });
await tell('after');
process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exitCode = r.status;
`);
    process.env.DESK_UI_TEST_BIN = standIn;
    // `change` once, as the command starting so begins or has run.
    const meanwhile = (at, change) => { whileDeskEnvRuns = (said) => { if (!said.startsWith(at)) return; whileDeskEnvRuns = null; change(); }; };
    const REVIEWS = { role: 'reviews', ...GMAIL };
    for (const tool of LOGINS) {
      let own = lay(tool);
      signIn(tool, own.dir, THEM);
      meanwhile('after subscription list', () => signIn(tool, own.dir, YOU));
      const l = await list();
      t(`DS-1884 AC3 your ${tool} login signed back in as the list command ends is restricted, with nothing of theirs`, [whileDeskEnvRuns, l.subscriptions.filter((s) => s.restricted).map((s) => s.n), leak(l)], [null, [2, 4], false]);
      signIn(tool, own.dir, THEM);
      meanwhile('after subscription list', () => signIn(tool, own.dir, YOU));
      const kept = snapOf(), byN = await api('POST', '/api/subscriptions/4/role', { role: 'coding', kind: tool, name: own.own });
      t(`DS-1884 AC3 and a write by its number is refused`, [whileDeskEnvRuns, byN.status, byN.json?.error?.code, snapOf() === kept], [null, 403, 'restricted', true]);
      // The role's default before is yours, on their account on one side of the write only.
      const role = tool === 'claude' ? 'coding' : 'reviews';
      for (const [way, from, at, to] of [['signed back in from their account', THEM, 'after subscription list', YOU], ['signed in to their account', YOU, 'after subscription default', THEM]]) {
        own = lay(tool);
        signIn(tool, own.dir, from);
        meanwhile(at, () => signIn(tool, own.dir, to));
        const r = await api('POST', '/api/subscriptions/6/role', { ...REVIEWS, role });
        t(`DS-1884 AC3 a write that replaces your ${tool} login as a default, ${way} meanwhile, does not name it`, [whileDeskEnvRuns, r.status, r.json?.was, new RegExp(`\\b${own.own}\\b`).test(r.json?.stdout ?? ''), leak(r.json)], [null, 200, null, false, false]);
      }
      // A login of theirs on an account no snapshot records, which a new sign-in is on too.
      own = lay(tool);
      for (const [way, at, change] of [['signed out', 'after logins check', () => signOut(tool, folderOf(tool, 'theirs'))], ['signed in', 'after logins check', () => signIn(tool, folderOf(tool, 'theirs'), 'theirs-too@other.example')]]) {
        signIn(tool, folderOf(tool, 'theirs'), way === 'signed out' ? 'theirs-too@other.example' : THEM);
        const added = (await api('POST', '/api/logins', { op: 'add', tool, ...(tool === 'codex' ? { name: 'new' } : {}) })).json;
        signIn(tool, folderOf(tool, added.name), 'theirs-too@other.example');
        meanwhile(at, change);
        const c = (await api('POST', '/api/logins', { op: 'check', tool, name: added.name })).json;
        t(`DS-1884 AC3 a new ${tool} sign-in on their account is refused where theirs is ${way} while it is checked`, [whileDeskEnvRuns, c.state, c.why, leak(c)], [null, 'failed', 'same', false]);
        rmSync(folderOf(tool, added.name), { recursive: true });
      }
    }
    // A number's models: yours leaves the file as the command starts, so theirs has its number.
    lay('codex');
    key('theirs-go', 'good-key\n');
    const yourGo = row(L.GO, 'gmail', goPath('gmail'), 'unused'), both = fileOf('codex').replace(yourGo, `${yourGo}${row(L.GO, 'theirs-go', goPath('theirs-go'), 'unused')}`);
    writeFileSync(env.DESK_SUBSCRIPTIONS, both);
    t('DS-1884 the made-up snapshot naming an OpenCode Go one again is sound', naming('employer', [['codex', 'theirs'], [L.GO, 'theirs-go']]), []);
    meanwhile('before subscription models', () => writeFileSync(env.DESK_SUBSCRIPTIONS, both.replace(yourGo, '')));
    const models6 = await api('GET', '/api/subscriptions/6/models');
    t('DS-1884 AC3 the models of a number that becomes theirs while they are read are not sent', [whileDeskEnvRuns, models6.status, models6.json?.error?.code], [null, 403, 'restricted']);
    delete process.env.DESK_UI_TEST_BIN;
    rmSync(goPath('theirs-go'));

    // And while the live snapshot is built, as it first reads a file named `at`.
    const fs = (await import('node:fs')).default, { syncBuiltinESMExports } = await import('node:module');
    const builtWhile = async (change, { at = 'queue.json', shown = null } = {}) => {
      const real = { readFileSync: fs.readFileSync, openSync: fs.openSync };
      let done = 0;
      for (const [name, read] of Object.entries(real)) fs[name] = function (p, ...rest) { if (!done && String(p).endsWith(at)) { done = 1; change(); } return read.call(this, p, ...rest); };
      syncBuiltinESMExports();
      try { const { subscriptions: x, usage, inputs } = (await E.buildModel(FIXED)).body; return shown ? { done, ...shown(usage, inputs) } : { done, claude: x.claude?.map((s) => s.name).filter((n) => n !== 'default'), codex: x.codex?.map((s) => s.name).filter((n) => n !== 'default'), leaks: leak([x, usage]) }; }
      finally { Object.assign(fs, real); syncBuiltinESMExports(); }
    };
    // The Claude default's reading has no name on it: here the default moves between their login and yours, as its
    // usage log is read, and in the other direction before that. Theirs reads 77% and 66%, yours 11% and 22%.
    // Each case writes the logs at a time of their own, as desk reads a log again only once its time has moved.
    let ago = 2 * MIN;
    const logs = () => {
      ago += 1000;
      claudeReading('theirs', [0.77, at(26, 13, 10)], [0.66, at(1 + 30, 8, 0)], ago);
      claudeReading('personal', [0.11, at(26, 13, 10)], [0.22, at(1 + 30, 8, 0)], ago);
    };
    const figures = (usage, inputs) => ({ timed: inputs.usage.as_of !== null, pct: usage.pct, five: usage.reading.five_hour?.utilization ?? null, theirs: /0?\.?(?:77|66)\b/.test(JSON.stringify([usage.reading, usage.pct, usage.defaults])) });
    const ruled = (theirs, yours) => fileOf('claude').replace(/(`theirs` \|.*)`unused` \|/, `$1\`${theirs}\` |`).replace(/(`personal` \|.*)`default` \|/, `$1\`${yours}\` |`);
    const theirRow = /^\| `claude` \| `theirs` .*\n/m;
    const NOTHING = { done: 1, timed: false, pct: null, five: null, theirs: false };
    for (const [way, from, when, to] of [
      ['moves from their login to yours once it is read', ruled('default', 'unused'), 'probe.theirs.log', ruled('unused', 'default')],
      ['is their login, whose row leaves the file once it is read', ruled('default', 'unused'), 'probe.theirs.log', ruled('unused', 'default').replace(theirRow, '')],
      ['moves from your login to theirs before it is read', ruled('unused', 'default'), 'queue.json', ruled('default', 'unused')],
    ]) {
      lay('claude'); logs();
      writeFileSync(env.DESK_SUBSCRIPTIONS, from);
      t(`DS-1884 AC3 the snapshot shows no reading of theirs where the Claude default ${way}`, await builtWhile(() => writeFileSync(env.DESK_SUBSCRIPTIONS, to), { at: when, shown: figures }), NOTHING);
    }
    lay('claude'); logs();
    t('DS-1884 control: with your login the Claude default throughout, its reading is shown', await builtWhile(() => {}, { shown: figures }), { done: 1, timed: true, pct: { five_hour: 11, seven_day: 22 }, five: 0.11, theirs: false });
    // With accounts pinned, desk adds no Claude default of its own: here theirs, in ~/.claude, is the only Claude row.
    lay('codex');
    rmSync(roots.claude, { recursive: true });
    signIn('claude', ownDir.claude, THEM);
    const pinnedFile = (claudeRow, more = '') => `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n${claudeRow}| \`codex\` | \`mine\` | \`${folderOf('codex', 'mine')}\` | \`-\` | \`default\` |\n${more}`;
    const theirOwn = `| \`claude\` | \`theirs\` | \`~/.claude\` | \`${THEM}\` | \`default\` |\n`;
    writeFileSync(env.DESK_SUBSCRIPTIONS, pinnedFile(theirOwn));
    t('DS-1884 the made-up snapshot naming the login in ~/.claude is sound', naming('employer', [['claude', 'theirs']]), []);
    logs();
    renameSync(join(env.DESK_USAGE_DIR, 'probe.theirs.log'), join(env.DESK_USAGE_DIR, 'probe.log'));
    delete process.env.CLAUDE_CONFIG_DIR; // as the server starts
    writeFileSync(env.DESK_SUBSCRIPTIONS, pinnedFile(theirOwn.replace('`default`', '`no-such-rule`')));
    t('DS-1884 AC3 nor where the only Claude row, theirs, cannot be read', await builtWhile(() => {}, { shown: figures }), NOTHING);
    process.env.CLAUDE_CONFIG_DIR = PERSONAL;
    rmSync(join(env.DESK_USAGE_DIR, 'probe.log'));
    // Their default's row moved to the Removed table once its figures are read, so it has no number to be judged by.
    writeFileSync(env.DESK_SUBSCRIPTIONS, pinnedFile(theirOwn));
    const across = O.ownersOverTime();
    writeFileSync(env.DESK_SUBSCRIPTIONS, pinnedFile('', '\n## Removed\n\n| Tool | Name | Folder | Removed |\n|---|---|---|---|\n| `claude` | `theirs` | `~/.claude` | `2026-11-20` |\n'));
    const kept_ = O.ownUsage({ defaults: [{ n: null, account: THEM }, { n: 2, account: YOU }], reading: null, pct: null }, undefined, across.again()).defaults;
    t('DS-1884 AC3 a default of theirs whose row left the file is not shown, and yours is', kept_.map((d) => d.account), [YOU]);
    for (const tool of LOGINS) {
      const other = LOGINS.find((k) => k !== tool), rest = { done: 1, [tool]: ['gone', 'mine-b'], [other]: [MINE.find(([k]) => k === other)[1]], leaks: false };
      const inOrder = (x) => ({ done: x.done, claude: x.claude, codex: x.codex, leaks: x.leaks });
      let own = lay(tool);
      signIn(tool, own.dir, THEM);
      t(`DS-1884 AC3 the snapshot leaves out your ${tool} login signed back in from their account while it is built`, await builtWhile(() => signIn(tool, own.dir, YOU)), inOrder(rest));
      own = lay(tool);
      t(`DS-1884 AC3 and one signed in to their account meanwhile`, await builtWhile(() => signIn(tool, own.dir, THEM)), inOrder(rest));
      rmSync(modelsDir('employer'), { recursive: true });
      const seen = await builtWhile(() => naming('employer', [[tool, 'theirs']]));
      t(`DS-1884 AC3 and their ${tool} login where their first snapshot arrives meanwhile`, [seen[tool].includes('theirs'), seen.leaks], [false, false]);
    }
    lay('codex');

    const again = await api('POST', '/api/logins', { op: 'add', tool: 'codex', name: 'again' });
    signIn('codex', folderOf('codex', again.json.name), 'ben@studia.example');
    t('DS-1884 control: a sign-in on your own account is still taken', (await api('POST', '/api/logins', { op: 'check', tool: 'codex', name: again.json.name })).json.state, 'signed-in');
  }
  srv.close(); opencode.close();
  for (const k of ['DESK_OPENCODE_USAGE_URL', 'DESK_OPENCODE_MODELS_URL']) delete process.env[k];
}

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-ui Usage checks passed');
process.exit(fails ? 1 : 0);
