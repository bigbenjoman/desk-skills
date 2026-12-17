// suite: desk-ui Usage & costs figures and the server's usage probe loop
// layer: L2
// covers: desk/bin/desk-ui-probes.mjs desk/bin/desk-q-model.mjs desk/bin/desk-ui-events.mjs desk/bin/desk-ui.mjs desk/bin/desk-q.mjs
// desk-q-model's subscriptionsJson against a subscriptions file, each Claude login's .claude.json and
// probe log and each repo's Subscription row, on a fixed clock under a throwaway HOME; the probe loop's
// heartbeat and rounds with a stub probe; and desk-q's screen leaving its probes to a fresh heartbeat
// and making them itself with the heartbeat stale or gone.
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, utimesSync } from 'node:fs';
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

// ---- the figures the screen draws
let repos = Q.loadRepos(FIXED);
let s = Q.subscriptionsJson(repos, { now: FIXED });
const byEmail = (list, e) => list.find((x) => x.email === e);
t('AC1 the default is ben@studia.example, its 7-day window at 88% with its reset', [s.default_email, byEmail(s.claude, 'ben@studia.example').reading.seven_day],
  ['ben@studia.example', { pct: 88, resets_at: at(31, 8, 0) * 1000 }]);
t('the default card carries its name, plan, folder and badge', (({ name, plan, folder, badge, is_default, off }) => ({ name, plan, folder, badge, is_default, off }))(byEmail(s.claude, 'ben@studia.example')),
  { name: 'personal', plan: 'Max 20x', folder: '~/.claude-logins/personal', badge: 'Default', is_default: true, off: false });
t('AC2 ops@studia.example is pinned by studia-web and ai-agents', [byEmail(s.claude, 'ops@studia.example').badge, byEmail(s.claude, 'ops@studia.example').pinned],
  ['Pinned · 2 repos', ['ai-agents', 'studia-web']]);
const S = await import(join(BIN, 'desk-ui-settings.mjs'));
t('each badge is badgeOf\'s, the rule Settings draws with', s.claude.map((x) => x.badge),
  s.claude.map((x) => S.badgeOf({ default: x.is_default, off: x.off, fallback: x.is_fallback, pinned: x.pinned })));
t('with no fallback login there is none', s.fallback, null);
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
  s.waiting, [{ email: 'ben@studia.example', name: 'personal', type: 'seven_day', at: at(31, 8, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);

// ---- the same limit with spare as Claude's fallback. Whether desk-skills' new work is on spare is what
// its last pass recorded (the queue's login_fallback), never a guess: with no record (the pass found the
// fallback signed out, say, and held) desk-skills still waits for the default.
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'fallback']]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('the fallback badge reads Fallback', [byEmail(s.claude, 'ben@personal.example').badge, byEmail(s.claude, 'ben@personal.example').is_fallback], ['Fallback', true]);
t('with no switch recorded, the fallback takes no work and desk-skills waits for the default', [s.fallback, s.waiting.map((w) => w.repos.map((r) => r.name))],
  [{ name: 'spare', email: 'ben@personal.example', active: false, why: null }, [['desk-skills']]]);
const switched = { since: new Date(FIXED - 60 * MIN).toISOString(), login: 'spare', why: 'at the 7-day limit', type: 'seven_day', resets_at: at(31, 8, 0), share: false };
queue('studia__desk-skills', 3, { login_fallback: switched });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('with the switch recorded, new work is on the fallback, moved at a limit', [s.fallback.active, s.fallback.why, s.repos.find((r) => r.name === 'desk-skills').on_fallback], [true, 'limit', true]);
// A sibling batch of the same repo whose idle queue keeps a record for a retired fallback ('old') hides
// neither the current switch nor gives the default a limit.
{
  const loaded = Q.loadRepos(FIXED);
  const ds = loaded.find((r) => r.slug === 'studia__desk-skills');
  const idle = { ...ds, id: `${ds.id}-idle`, q: { ...ds.q, tickets: {}, login_fallback: { ...switched, login: 'old', resets_at: at(29, 9, 0) } } };
  const both = Q.subscriptionsJson([idle, ...loaded], { now: FIXED });
  t('a retired fallback\'s record in a sibling batch hides no current switch', [both.fallback.active, both.repos.find((r) => r.name === 'desk-skills').on_fallback], [true, true]);
  const onlyOld = Q.subscriptionsJson([idle, ...loaded.filter((r) => r !== ds)], { now: FIXED });
  t('a retired fallback\'s record alone moves nothing and is no limit on the default',
    [onlyOld.fallback.active, onlyOld.repos.find((r) => r.name === 'desk-skills').on_fallback, byEmail(onlyOld.claude, 'ben@studia.example').limit], [false, false, { type: 'seven_day', at: at(31, 8, 0) * 1000 }]);
}
t('a pinned repo is never on the fallback', s.repos.filter((r) => r.on_fallback).map((r) => r.name), ['desk-skills']);
t('no repo on the fallback waits', s.waiting, []);
claudeReading('personal', [0.32, at(26, 13, 10)], [0.88, at(1 + 30, 8, 0)]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a limit the switch record alone keeps (usage_hold cleared) is still the default\'s limit, and the switch holds',
  [byEmail(s.claude, 'ben@studia.example').limit, s.fallback.active], [{ type: 'seven_day', at: at(31, 8, 0) * 1000 }, true]);
queue('studia__desk-skills', 3, { login_fallback: { ...switched, resets_at: at(26, 9, 0) } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a switch whose limit has lifted holds nothing', [s.fallback.active, byEmail(s.claude, 'ben@studia.example').limit], [false, null]);
queue('studia__desk-skills', 3, { login_fallback: switched });
claudeReading('spare', [0.2, at(26, 14, 0)], [1, at(28, 9, 0)]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a repo moved to the fallback waits for the fallback once that reaches its own limit',
  s.waiting, [{ email: 'ben@personal.example', name: 'spare', type: 'seven_day', at: at(28, 9, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);
// The default's limit lifting before the fallback's: the pass sends new work back to the default then.
queue('studia__desk-skills', 3, { login_fallback: { ...switched, type: 'five_hour', resets_at: at(26, 13, 10) } });
claudeReading('personal', [0.32, at(26, 13, 10)], [0.2, at(1 + 30, 8, 0)]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a moved repo waits for the default when its limit lifts before the fallback\'s, marked as going back',
  s.waiting, [{ email: 'ben@studia.example', name: 'personal', type: 'five_hour', at: at(26, 13, 10) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: true, via: 'ben@personal.example' }]);
// The default's 7-day window at 88% two days in is past its pacing headroom, so once its 5-hour limit
// lifts the pass keeps new work on the fallback: the repo waits on the fallback's reset.
claudeReading('personal', [0.32, at(26, 13, 10)], [0.88, at(1 + 30, 8, 0)]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a moved repo whose default is past its pacing headroom waits on the fallback, not back on the default',
  s.waiting, [{ email: 'ben@personal.example', name: 'spare', type: 'seven_day', at: at(28, 9, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);
// The default used to full past that lift (machine profile fallback-login-full-until): the pass lifts its
// pacing (full-use.mjs pacedFor), so the repo goes back to the default at its 5-hour reset after all.
writeFileSync(env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | \`5 / 10\` | x |\n| fallback-login-full-until | \`personal ${new Date(at(31, 8, 0) * 1000).toISOString()}\` | x |\n`);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a moved repo whose default is used to full goes back at the lift, its pacing lifted as the pass lifts it',
  s.waiting, [{ email: 'ben@studia.example', name: 'personal', type: 'five_hour', at: at(26, 13, 10) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: true, via: 'ben@personal.example' }]);
writeFileSync(env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| autopilot-concurrency | `5 / 10` | x |\n');
// Two moved repos, studia-zendesk with pacing off: it goes back to the default, while desk-skills, held
// by pacing, still waits on the fallback and is never dropped.
{
  const zd = join(env.DESK_CONFIG_ROOT, 'repos', 'studia__studia-zendesk');
  mkdirSync(zd, { recursive: true });
  writeFileSync(join(zd, 'config.md'), '## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | `3000` | `3100` |\n| Usage pacing headroom (points) | `5` | `off` |\n');
  queue('studia__studia-zendesk', 2, { login_fallback: { ...switched, type: 'five_hour', resets_at: at(26, 13, 10) } });
  s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
  t('with mixed pacing, the unpaced repo goes back to the default and the paced one still waits on the fallback', s.waiting, [
    { email: 'ben@studia.example', name: 'personal', type: 'five_hour', at: at(26, 13, 10) * 1000, repos: [{ name: 'studia-zendesk', ready: 2 }], back: true, via: 'ben@personal.example' },
    { email: 'ben@personal.example', name: 'spare', type: 'seven_day', at: at(28, 9, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: false, via: null }]);
  rmSync(zd, { recursive: true, force: true });
  rmSync(join(env.DESK_HOME, 'repos', 'studia__studia-zendesk'), { recursive: true, force: true });
}
// The default at its 7-day limit lifting first: its full reading resets with it, so pacing holds nothing
// at the lift and the repo goes back to the default then.
claudeReading('personal', [0.32, at(26, 13, 10)], [1, at(27, 12, 0)]);
queue('studia__desk-skills', 3, { login_fallback: { ...switched, resets_at: at(27, 12, 0) } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a moved repo whose default\'s 7-day limit lifts first goes back to the default at that reset',
  s.waiting, [{ email: 'ben@studia.example', name: 'personal', type: 'seven_day', at: at(27, 12, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: true, via: 'ben@personal.example' }]);
// Another batch holding the default at its 5-hour limit, while the default's 7-day window is full until
// later: at the 5-hour reset the moved repo's pass still finds the default full on its reading, so the
// repo goes back only at the 7-day reset.
queue('studia__studia-web', 0, { usage_hold: { type: 'five_hour', resets_at: at(26, 13, 10), login_dir: PERSONAL } });
queue('studia__desk-skills', 3, { login_fallback: { ...switched, type: 'five_hour', resets_at: at(26, 13, 10) } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a held 5-hour limit on the default does not hide its full 7-day window: the moved repo goes back at the 7-day reset',
  s.waiting.filter((w) => w.repos.some((r) => r.name === 'desk-skills')),
  [{ email: 'ben@studia.example', name: 'personal', type: 'seven_day', at: at(27, 12, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: true, via: 'ben@personal.example' }]);
// Another batch's hold on the default lifting at 11:00, while the moved repo's own switch record holds
// the default until 13:00 and no window is full: its own pass keeps it on the fallback until 13:00, so
// it goes back then, not at the other batch's 11:00.
claudeReading('personal', [0.32, at(26, 13, 10)], [0.2, at(1 + 30, 8, 0)]);
queue('studia__studia-web', 0, { usage_hold: { type: 'five_hour', resets_at: at(26, 11, 0), login_dir: PERSONAL } });
queue('studia__desk-skills', 3, { login_fallback: { ...switched, type: 'five_hour', resets_at: at(26, 13, 0) } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a moved repo goes back when the limits its own pass holds have lifted, not at another batch\'s earlier hold',
  s.waiting.filter((w) => w.repos.some((r) => r.name === 'desk-skills')),
  [{ email: 'ben@studia.example', name: 'personal', type: 'five_hour', at: at(26, 13, 0) * 1000, repos: [{ name: 'desk-skills', ready: 3 }], back: true, via: 'ben@personal.example' }]);
rmSync(join(env.DESK_HOME, 'repos', 'studia__studia-web'), { recursive: true, force: true });
queue('studia__desk-skills', 3, { login_fallback: { ...switched, resets_at: at(27, 12, 0) } });
claudeReading('personal', [0.32, at(26, 13, 10)], [0.88, at(1 + 30, 8, 0)]);
rmSync(join(env.DESK_USAGE_DIR, 'probe.spare.log'));
// A switch made at the default's pacing headroom: the default has room, so no limit and why 'pace'.
queue('studia__desk-skills', 3, { login_fallback: { ...switched, why: 'past the usage pacing headroom', type: 'pace', resets_at: null } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a switch at the pacing headroom moves new work, says why, and is no limit on the default',
  [s.fallback.active, s.fallback.why, byEmail(s.claude, 'ben@studia.example').limit, s.waiting], [true, 'pace', null, []]);
// A switch at the share (an 80% switch, the default's 7-day window at 88%): the window is past the switch
// but short of its limit, so the default has room, no limit, and its real figure; why 'share'.
queue('studia__desk-skills', 3, { login_fallback: { ...switched, why: 'at 88% of the weekly usage limit, past the switch to the fallback at 80%', share: true } });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a switch at the share moves new work, says why, and is no limit on the default, which keeps its figure',
  [s.fallback.active, s.fallback.why, byEmail(s.claude, 'ben@studia.example').limit, byEmail(s.claude, 'ben@studia.example').reading.seven_day.pct, s.waiting],
  [true, 'share', null, 88, []]);
t('desk-q\'s loginLimit reads no limit on the default from a switch at the share',
  Q.loginLimit(Q.loadRepos(FIXED), (await import(join(BIN, 'claude-logins.mjs'))).loginOf(PERSONAL), FIXED), null);
// A record written before records said which (no `share`): the pass judges it afresh (fallback-login.mjs
// limitSwitch), so the screen reads no limit from it either, and the move as at the share.
queue('studia__desk-skills', 3, { login_fallback: (({ share, ...r }) => r)(switched) });
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a switch record with no share field is no limit on the default, as the pass reads it',
  [s.fallback.active, s.fallback.why, byEmail(s.claude, 'ben@studia.example').limit], [true, 'share', null]);
queue('studia__desk-skills', 3, { login_fallback: switched });
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'unused']]);
s = Q.subscriptionsJson(Q.loadRepos(FIXED), { now: FIXED });
t('a switch record left once spare is no longer the fallback moves nothing and is no limit on the default',
  [s.fallback, s.repos.find((r) => r.name === 'desk-skills').on_fallback, byEmail(s.claude, 'ben@studia.example').limit, s.waiting], [null, false, null, []]);
subscriptions([['claude', 'personal', '~/.claude-logins/personal', 'ben@studia.example', 'default'],
  ['claude', 'work', '~/.claude-logins/work', 'ops@studia.example', 'unused'],
  ['claude', 'spare', '~/.claude-logins/spare', 'ben@personal.example', 'fallback']]);
queue('studia__desk-skills', 3);
const settingsRows = S.subscriptionsView(Q.usageViewJson(Q.loadRepos(FIXED), { now: FIXED }).logins).rows;
t('Settings badges the fallback the same way', settingsRows.find((r) => r.email === 'ben@personal.example')?.badge, 'Fallback');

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
  const opencode = createServer((req, res) => {
    const auth = req.headers.authorization;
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
  const srv = makeServer({ p: PORT, log: () => {}, events: { now: () => FIXED, build: async () => { throw new Error('no model here'); }, onError: () => {}, roots: () => [] } });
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
  t('DS-1284 AC7 reading an unknown number is 404', (await api('GET', '/api/subscriptions/9')).status, 404);
  const claudeModels = await api('GET', '/api/subscriptions/1/models');
  t('DS-1284 AC7 a Claude subscription has no models: 409 with desk-env\'s reason', [claudeModels.status, /only an OpenCode Go subscription takes a model/.test(claudeModels.json?.error?.message ?? '')], [409, true]);
  t('DS-1284 AC7 and nothing changed', snapOf(), snap);
  // The server's own refusals: each never reaches desk-env, which would answer 409.
  for (const [name, method, path, body, status, code] of [
    ['a role neither coding nor reviews', 'POST', '/api/subscriptions/6/role', { role: 'admin', ...GMAIL }, 400, 'role'],
    ['a number that reads as a flag', 'POST', '/api/subscriptions/--json/role', { role: 'coding', ...GMAIL }, 404, 'subscription'],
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
  srv.close(); opencode.close();
  for (const k of ['DESK_OPENCODE_USAGE_URL', 'DESK_OPENCODE_MODELS_URL']) delete process.env[k];
}

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all desk-ui Usage checks passed');
process.exit(fails ? 1 : 0);
