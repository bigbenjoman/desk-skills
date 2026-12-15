// suite: the repo's subscription (a new session starts on it; a resume stays on its own login; a limit holds)
// layer: L3
// budget: 120 DS-1418 (98 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
// The real pass.mjs against a fake claude whose sign-in answers
// per config folder, a stub spawn-worker.sh that records the login each call was given, and each login's
// reading in its own probe log. A throwaway HOME: nothing reads this computer's logins.
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('desk-login-rotation-');
const H = join(T, 'home');
const dirOf = (name) => join(H, '.claude-logins', name);
for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_REPO_DIR', 'DESK_REPO_ROOT', 'DESK_WORKTREES_DIR', 'DESK_DEFAULT_BRANCH', 'DESK_SUBSCRIPTION',
  'DESK_BATCH', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE', 'DESK_CONFIG', 'CLAUDE_CODE_SESSION_ID', 'AUTOPILOT_DRY_RUN', 'AUTOPILOT_RERUN', 'AUTOPILOT_BATCH_BUDGET_USD', 'AUTOPILOT_START_STAGE', 'AUTOPILOT_TASK']) delete process.env[k];
Object.assign(process.env, { HOME: H, DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'machine.md'), DESK_LOCK_DIR: join(T, 'locks'),
  DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'), DESK_USAGE_DIR: join(T, 'usage') });
mkdirSync(process.env.DESK_LOCK_DIR);

// ---- the real pass -------------------------------------------------------------------------------
const W = join(T, 'w');
const bin = join(process.env.DESK_HOME, 'bin');
const CALLS = join(T, 'spawns');
const SIGNED_OUT = join(T, 'signed-out');
mkdirSync(bin, { recursive: true });
mkdirSync(join(W, 'stub'), { recursive: true });
mkdirSync(join(W, 'wt'), { recursive: true });
mkdirSync(join(H, '.claude'), { recursive: true });
// A cloud session starts only with a full commit installed.
writeFileSync(join(process.env.DESK_HOME, 'installed.json'), JSON.stringify({ commit: 'd'.repeat(40), dirty: false, at: '2026-12-01T00:00:00.000Z', from: null }));
for (const f of ['queue.mjs', 'harvest.mjs', 'desk-env.mjs', 'batch-state.mjs', 'briefing.mjs']) symlinkSync(join(BIN, f), join(bin, f));
writeFileSync(join(bin, 'setup-worktree.sh'), 'mkdir -p "$WT_DIR/$2"; echo "[setup-worktree] worktree=$WT_DIR/$2"; echo "[setup-worktree] branch=$3"\n');
// A folder listed in LIMITED, as `<folder> <reset epoch seconds | none>`, is at its usage limit: its
// preflight is refused and its probe rejected.
const LIMITED = join(T, 'limited');
// One line per call: ticket, session or `preflight`, the login it was given, and whether it resumes.
writeFileSync(join(bin, 'spawn-worker.sh'), `printf '%s|%s|%s|%s\\n' "$1" "$3" "\${AUTOPILOT_LOGIN_DIR-unset}" "\${AUTOPILOT_RESUME:+resume}" >> "${CALLS}"
ld="\${AUTOPILOT_LOGIN_DIR:-${H}/.claude}"
if [ "$3" = preflight ]; then
  if grep -qF "$ld " "${LIMITED}" 2>/dev/null; then echo "[preflight] usage-limit: the account is at its usage limit"; else echo "[preflight] pass"; fi
else echo "[spawn] ticket=$1"; fi\n`);
// Sign-in per folder: a folder's name is its account (its .account file's, where it has one), and a
// signed-out folder answers loggedIn false.
// Every `auth` call is recorded.
const AUTHS = join(T, 'auths');
// A `--cloud` start records the folder it ran under, and fails for a folder listed in CLOUD_FAIL.
const CLOUD_CALLS = join(T, 'cloud-calls');
const CLOUD_FAIL = join(T, 'cloud-fail');
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cloud');
writeFileSync(join(W, 'stub', 'claude'), `#!/bin/sh
d="\${CLAUDE_CONFIG_DIR:-${H}/.claude}"
case "$1" in
  agents) echo '[]' ;;
  --help) echo '  --environment <environment_id>  Create a cloud session in this environment' ;;
  auth) echo "$d" >> "${AUTHS}"
    if grep -qx "$d" "${SIGNED_OUT}" 2>/dev/null; then echo '{"loggedIn":false}'; exit 1; fi
    printf '{"loggedIn":true,"email":"%s@example.com"}\\n' "$(cat "$d/.account" 2>/dev/null || basename "$d")" ;;
  --cloud) echo "$d" >> "${CLOUD_CALLS}"
    if grep -qx "$d" "${CLOUD_FAIL}" 2>/dev/null; then cat "${join(FIXTURES, 'print-refused.txt')}" >&2; exit 1; fi
    if grep -qx "mode $d" "${CLOUD_FAIL}" 2>/dev/null; then cat "${join(FIXTURES, 'mode-refused.txt')}" >&2; exit 1; fi
    cat "${join(FIXTURES, 'created.txt')}" ;;
  -p) lim="$(grep -F "$d " "${LIMITED}" 2>/dev/null | head -n 1 | cut -d' ' -f2)"
    if [ "$lim" = none ]; then echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}'; echo '{"type":"result","is_error":true}'; exit 1; fi
    if [ -n "$lim" ]; then printf '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":%s}}\\n' "$lim"; echo '{"type":"result","is_error":true}'; exit 1; fi
    echo '{"type":"result","is_error":false}' ;;
esac
`);
chmodSync(join(W, 'stub', 'claude'), 0o755);
// `gh pr view` answers with GH_PR's JSON while that file exists, and with nothing otherwise.
const GH_PR = join(T, 'gh-pr.json');
writeFileSync(join(W, 'stub', 'gh'), `#!/bin/sh\nif [ "$1 $2" = "pr view" ] && [ -f "${GH_PR}" ]; then cat "${GH_PR}"; fi\nexit 0\n`, { mode: 0o755 });
const slug = 'acme__widgets';
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: join(W, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n  email = t@example.com\n  name = t\n');
spawnSync('git', ['init', '-q', '-b', 'main', join(W, 'repo')], { env: gitEnv });
spawnSync('git', ['-C', join(W, 'repo'), 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
const state = join(H, '.desk-autopilot', slug);
const config = join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md');
mkdirSync(dirname(config), { recursive: true });
// `sub` is the repo's §3b Subscription row, left out when null; `levers` sets the Phase 0 levers row to
// auto; `pacing` is the Usage pacing headroom row (off unless a check turns it on); `switchAt` is the
// "Switch to the fallback login at %" row, left out when null.
const writeConfig = (sub, to = config, levers = false, pacing = 'off', switchAt = null) => writeFileSync(to, [
  '## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${join(W, 'repo')}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, '',
  '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `autopilot-workers` | Run workers | `yes` | `yes` |', '',
  '## 3b. Cost and autonomy', '| Field | Recommended | Your setting |', '|---|---|---|', '| Autopilot worker concurrency | `3 / 3` | `3 / 3` |', `| Usage pacing headroom (points) | \`5\` | \`${pacing}\` |`,
  // DS-1480: a cloud session starts only in the repo's own environment, named by its id.
  '| Cloud environment | `none` | `widgets (env_01Widgets)` |',
  ...(sub ? [`| Subscription | \`default\` | \`${sub}\` |`] : []), ...(levers ? ['| Phase 0 levers | `auto` | `auto` |'] : []),
  ...(switchAt ? [`| Switch to the fallback login at % | \`100\` | \`${switchAt}\` |`] : []), '',
].join('\n'));
const QF = join(process.env.DESK_HOME, 'repos', slug, 'queue.json');
mkdirSync(dirname(QF), { recursive: true });
let floor = 47100;
const row = (k) => JSON.parse(readFileSync(QF, 'utf8')).tickets[k];
const calls = (k) => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n').filter((l) => l.startsWith(`${k}|`)) : []);
const auths = () => (existsSync(AUTHS) ? readFileSync(AUTHS, 'utf8').trim().split('\n').filter(Boolean) : []);
const event = (five, week) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
  five_hour: { utilization: five / 100, resetsAt: Math.round(Date.now() / 1000) + 3600 }, seven_day: { utilization: week / 100, resetsAt: Math.round(Date.now() / 1000) + 86400 } } } });

// `logins` is [name, rule, five, week]: `default` is ~/.claude, any other a folder under ~/.claude-logins.
// Each login's account, as its .claude.json records it, is `<name>@example.com`.
function writeSubs(logins) {
  const rows = logins.map(([n, r]) => `| \`claude\` | \`${n}\` | \`${n === 'default' ? '~/.claude' : `~/.claude-logins/${n}`}\` | \`${r}\` |`);
  writeFileSync(process.env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${rows.join('\n')}\n`);
}
function world(logins, tickets, { sub = null, levers = false, pacing = 'off', switchAt = null } = {}) {
  for (const p of [state, process.env.DESK_USAGE_DIR, CALLS, AUTHS, SIGNED_OUT, LIMITED, process.env.DESK_SUBSCRIPTIONS, join(H, '.claude-logins'), join(H, '.claude.json')]) rmSync(p, { recursive: true, force: true });
  mkdirSync(join(state, 'logs'), { recursive: true });
  mkdirSync(join(state, 'workers'), { recursive: true });
  mkdirSync(process.env.DESK_USAGE_DIR, { recursive: true });
  writeConfig(sub, config, levers, pacing, switchAt);
  if (logins) {
    writeSubs(logins);
    for (const [n, , five, week] of logins) {
      if (n !== 'default') mkdirSync(dirOf(n), { recursive: true });
      writeFileSync(n === 'default' ? join(H, '.claude.json') : join(dirOf(n), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` } }));
      if (five != null) writeFileSync(join(process.env.DESK_USAGE_DIR, n === 'default' ? 'probe.log' : `probe.${n}.log`), `${event(five, week)}\n`);
    }
  }
  writeFileSync(QF, JSON.stringify({ version: 1, batch: slug, tickets }));
  return { ...gitEnv, PATH: `${join(W, 'stub')}:${process.env.PATH}`, DESK_CONFIG: config, DESK_QUEUE: QF, DESK_AUTOPILOT_STATE: state, WT_DIR: join(W, 'wt'),
    AUTOPILOT_MIN_AVAIL_GB: '0', AUTOPILOT_HEALTH_CHECKS: 'off', AUTOPILOT_ORCHESTRATOR: 'test', AUTOPILOT_PORT_FLOOR: String(floor += 100) };
}
const pass = (env) => { const r = spawnSync('node', [join(BIN, 'pass.mjs')], { env, cwd: join(W, 'repo'), encoding: 'utf8' }); return `${r.stdout}${r.stderr}`; };
const NEW = (key) => ({ key, state: 'triaged', open_questions: 0, branch: `fix/${key}` });
const fresh = { 'Y-1': NEW('Y-1') };
const on = (k) => row(k).login?.name ?? null;
const loginArg = (l) => l.split('|')[2];
const signOut = (dir) => writeFileSync(SIGNED_OUT, `${dir}\n`);
const addTicket = (key) => { const qd = JSON.parse(readFileSync(QF, 'utf8')); qd.tickets[key] = NEW(key); writeFileSync(QF, JSON.stringify(qd)); };
const { resetText } = await import(join(BIN, 'usage-limit.mjs'));
const DEF = join(H, '.claude');
const RESET = Math.round(Date.now() / 1000) + 7200;
const atLimit = (dir, at = RESET) => appendFileSync(LIMITED, `${dir} ${at ?? 'none'}\n`);
const batchOf = () => JSON.parse(readFileSync(QF, 'utf8'));
const TWO = { 'Y-1': NEW('Y-1'), 'Y-2': NEW('Y-2') };
// login-2 is the default and fuller; login-3 and login-4 are unused, with more room.
const THREE = [['login-2', 'default', 70, 70], ['login-3', 'unused', 10, 10], ['login-4', 'unused', 5, 5]];

// AC1: the repo follows the default; an unused login with more room is not chosen.
let env = world(THREE, fresh);
let out = pass(env);
t('AC1 the worker starts on the default subscription, not the roomier one', on('Y-1'), 'login-2');
t('AC1 its queue record names the subscription and its folder', `${row('Y-1').login.email} ${row('Y-1').login.config_dir}`, `login-2@example.com ${dirOf('login-2')}`);
t('AC1 spawn-worker.sh is given that folder', loginArg(calls('Y-1').at(-1)), dirOf('login-2'));
t('AC1 the report names the login', /Y-1 port=.* login=login-2 on #\d+ Claude[^;]*;/.test(out), true);

// AC2, AC3: the repo's row pins login-3.
env = world(THREE, fresh, { sub: 'login-3@example.com' });
pass(env);
t('AC2 a pinned repo starts its worker on the pinned subscription', `${row('Y-1').state} ${on('Y-1')} ${loginArg(calls('Y-1').at(-1))}`, `running login-3 ${dirOf('login-3')}`);
t('AC3 and its preflight runs there', calls('Y-1')[0], `Y-1|preflight|${dirOf('login-3')}|`);

// AC4: DESK_SUBSCRIPTION wins over the row.
env = world(THREE, fresh, { sub: 'login-3@example.com' });
pass({ ...env, DESK_SUBSCRIPTION: 'login-4@example.com' });
t('AC4 DESK_SUBSCRIPTION wins over the row', `${on('Y-1')} ${loginArg(calls('Y-1')[0])} ${loginArg(calls('Y-1').at(-1))}`, `login-4 ${dirOf('login-4')} ${dirOf('login-4')}`);

// The default ~/.claude, from a pass on it: nothing is passed, and the row names it.
env = world([['default', 'default', 90, 90], ['b', 'unused', 10, 10]], fresh);
pass(env);
t('the default ~/.claude is named on the row, with no folder', `${on('Y-1')} ${row('Y-1').login.config_dir}`, 'default null');
t('and a pass on it leaves the worker where it is', loginArg(calls('Y-1').at(-1)), 'unset');
pass({ ...world([['default', 'default', 90, 90], ['b', 'unused', 10, 10]], fresh), CLAUDE_CONFIG_DIR: dirOf('b') });
t('from a pass on login b, the worker is sent to ~/.claude, an empty folder', loginArg(calls('Y-1').at(-1)), '');

// AC5: a worker that started on b resumes there, though the default is c now.
const RESUMING = (resume, extra = {}) => ({ 'K-1': { key: 'K-1', state: 'triaged', resume, resume_why: 'test', open_questions: 0, session_id: 'sess-1', branch: 'fix/K-1',
  worktree: join(W, 'wt', 'K-1'), login: { name: 'b', config_dir: dirOf('b') }, ...extra } });
mkdirSync(join(W, 'wt', 'K-1'), { recursive: true });
const MOVED = [['c', 'default', 10, 10], ['b', 'unused', 90, 90]];
for (const [why, how] of [['killed', 'pending'], ['maintenance', 'maintenance'], ['usage limit', 'usage']]) {
  env = world(MOVED, RESUMING(how));
  out = pass(env);
  t(`AC5 ${why}: it resumes its own session on b, not the new default`, calls('K-1').at(-1), `K-1|sess-1|${dirOf('b')}|resume`);
  t(`AC5 ${why}: the preflight runs there too`, calls('K-1')[0], `K-1|preflight|${dirOf('b')}|`);
  t(`AC5 ${why}: the report names the login`, /K-1 resumed .* login=b on #\d+ Claude[^;]*;/.test(out), true);
}
// A row from before rows named a login resumes on what spawn-worker.sh recorded.
env = world(MOVED, RESUMING('pending', { login: undefined }));
writeFileSync(join(state, 'workers', 'K-1.login.json'), JSON.stringify({ login: 'b', config_dir: dirOf('b') }));
pass(env);
t('a row with no login resumes on the recorded one', calls('K-1').at(-1), `K-1|sess-1|${dirOf('b')}|resume`);
// Signed out since: no session starts, and it parks with the sign-in command.
env = world(MOVED, RESUMING('pending'));
signOut(dirOf('b'));
pass(env);
t('a resume on a login signed out since starts nothing', calls('K-1').length, 0);
t('and parks naming the login and its sign-in', `${row('K-1').state} ${row('K-1').park.question.includes('its login b (~/.claude-logins/b) is signed out')} ${row('K-1').park.question.includes('CLAUDE_CONFIG_DIR=~/.claude-logins/b claude, then /login')}`, 'parked true true');

// AC6: the default changes while a worker runs; the next new worker starts on the new default.
env = world([['b', 'default', 10, 10], ['c', 'unused', 90, 90]], fresh);
pass(env);
t('AC6 before the change the worker starts on b', on('Y-1'), 'b');
writeSubs([['b', 'unused', 10, 10], ['c', 'default', 90, 90]]);
addTicket('Y-2');
pass(env);
t('AC6 after it the next new worker starts on c', `${row('Y-2').state} ${on('Y-2')} ${loginArg(calls('Y-2').at(-1))}`, `running c ${dirOf('c')}`);
t('AC6 and the running one is left on b', on('Y-1'), 'b');

// A session after a handoff is new, so it starts on the repo's subscription.
const HANDED = { 'H-1': { key: 'H-1', state: 'triaged', open_questions: 0, handoff: 'pending', handoff_stage: '4b', session_id: 'old', branch: 'fix/H-1', worktree: join(W, 'wt', 'H-1'), login: { name: 'default', config_dir: null } } };
spawnSync('git', ['init', '-q', '-b', 'fix/H-1', join(W, 'wt', 'H-1')], { env: gitEnv });
spawnSync('git', ['-C', join(W, 'wt', 'H-1'), 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
env = world([['default', 'unused', 10, 10], ['b', 'default', 90, 90]], HANDED);
mkdirSync(join(state, 'handoffs'), { recursive: true });
writeFileSync(join(state, 'handoffs', 'H-1.json'), JSON.stringify({ ticket: 'H-1', stage: '4b', criteria: ['x'], lane: 'A', verification: [], review: [], evidence: [] }));
pass(env);
t('a session after a handoff starts on the repo\'s subscription', `${row('H-1').state} ${on('H-1')}`, 'running b');

// AC7: the repo's subscription at its limit, another with room: one preflight learns it, then nothing.
env = world([['b', 'default', 10, 10], ['c', 'unused', 90, 90]], TWO);
atLimit(dirOf('b'));
out = pass(env);
t('AC7 the refused ticket keeps its place, and nothing else spawns or preflights', `${row('Y-1').state} ${row('Y-2').state} ${calls('Y-1').length} ${calls('Y-2').length}`, 'triaged triaged 1 0');
t('AC7 the hold is recorded with the reset time', JSON.stringify([batchOf().usage_hold?.preflight, batchOf().usage_hold?.resets_at]), JSON.stringify(['Y-1', RESET]));
t('AC7 nothing went to the other subscription', readFileSync(CALLS, 'utf8').includes(dirOf('c')), false);
t('AC7 the report says the batch holds', out.includes('Y-1: its preflight was refused at the 5-hour usage limit — not failed, and nothing else spawns until the limit lifts'), true);
t('issue-1490 AC4 with no fallback the refused preflight is reported once', out.split('Y-1: its preflight was refused at the 5-hour usage limit').length - 1, 1);
out = pass(env);
t('AC7 a pass later it starts and preflights nothing', `${calls('Y-1').length} ${calls('Y-2').length} ${row('Y-1').state} ${row('Y-2').state}`, '1 0 triaged triaged');
t('AC7 and the hold reads with its reset', out.includes(`the 5-hour usage limit until ${resetText(RESET)} holds every spawn and resume`), true);
t('AC7 nothing is benched or moved', `${batchOf().benched ?? null} ${row('Y-1').login_move ?? null}`, 'null null');

// A fallback login: the pass whose preflight on the default is refused at the limit starts that ticket,
// and the next, on the fallback; once the default has room the next new worker starts on it again.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], TWO);
atLimit(dirOf('b'));
out = pass(env);
t('fallback AC1 the refused ticket was preflighted on the default first', calls('Y-1').map(loginArg).slice(0, 2).join(' '), `${dirOf('b')} ${dirOf('c')}`);
t('fallback AC1 the same pass starts new work on the fallback', `${row('Y-1').state} ${on('Y-1')} ${row('Y-1').login.fallback} ${loginArg(calls('Y-1').at(-1))} ${row('Y-2').state} ${on('Y-2')}`, `running c true ${dirOf('c')} running c`);
t('fallback AC3 the switch is logged with its reason', out.includes('login: new workers start on fallback login c, as default login b is at the 5-hour usage limit'), true);
t('fallback AC3 the spawn line names the login', /Y-1 port=.* login=c \(fallback\) on #\d+ Claude[^;]*;/.test(out), true);
t('fallback the switch is recorded and the default\'s hold no longer holds the batch', `${batchOf().login_fallback?.login} ${batchOf().usage_hold ?? null}`, 'c null');
rmSync(LIMITED);
// As a pass minutes later: the last probe of b is not one started under a minute ago, so it is not shared.
rmSync(join(process.env.DESK_USAGE_DIR, 'probe.b.at'), { force: true });
// And after b's reset: the switch's limit, the one the pass noted for b (noteLimit) and the one b's last
// probe was rejected at have all passed, so b is probed again (no probe is made before a known reset).
for (const f of ['probe.b.until', 'probe.b.log']) rmSync(join(process.env.DESK_USAGE_DIR, f), { force: true });
{ const qd = JSON.parse(readFileSync(QF, 'utf8')); qd.login_fallback.resets_at = Math.round(Date.now() / 1000) - 60; writeFileSync(QF, JSON.stringify(qd)); }
addTicket('Y-3');
out = pass(env);
t('fallback AC2 once the default has room the next worker starts on it', `${row('Y-3').state} ${on('Y-3')} ${loginArg(calls('Y-3').at(-1))}`, `running b ${dirOf('b')}`);
t('fallback AC2 a worker on the fallback stays there', on('Y-1'), 'c');
t('fallback AC3 the switch back is logged', out.includes('login: new workers start on default login b again, as it has room; workers on fallback login c finish there'), true);
t('fallback the record is cleared', batchOf().login_fallback ?? null, null);
// issue-1490: a limit met mid-pass, after pacing read the default, with the fallback past its own pacing
// headroom: new work does not move there, and the pass holds as before, saying why.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 99]], TWO, { pacing: '5' });
atLimit(dirOf('b'));
out = pass(env);
t('issue-1490 a fallback past its pacing headroom takes no work mid-pass', `${row('Y-1').state} ${row('Y-2').state} ${batchOf().usage_hold?.preflight} ${batchOf().login_fallback ?? null}`, 'triaged triaged Y-1 null');
t('issue-1490 nothing was preflighted on the fallback', readFileSync(CALLS, 'utf8').includes(dirOf('c')), false);
t('issue-1490 and the report says why', out.includes('fallback login c is past its usage pacing headroom'), true);
// issue-1890 AC1, AC2: the default's newest reading is past the 95% switch share (short of its limit) and
// a ticket is ready: the pass makes the switch before its spawn, so the ticket's preflight and spawn
// both run on the fallback, and no spawn line names the default.
env = world([['b', 'default', 98, 10], ['c', 'fallback', 10, 10]], fresh, { switchAt: '95' });
writeFileSync(join(dirOf('c'), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'c@example.com' }, projects: { [join(W, 'repo')]: { hasTrustDialogAccepted: true } } }));
out = pass(env);
t('issue-1890 AC1 the switch is made at the share', out.includes('login: new workers start on fallback login c, as default login b is at 98% of the 5-hour usage limit, past the switch to the fallback at 95%'), true);
t('issue-1890 AC2 the ticket is preflighted and spawned on the fallback, never the default', `${row('Y-1').state} ${on('Y-1')} ${calls('Y-1').map(loginArg).join(' ')}`, `running c ${dirOf('c')} ${dirOf('c')}`);
t('issue-1890 AC2 the spawn line names the fallback', /Y-1 port=.* login=c \(fallback\) on #\d+ Claude[^;]*;/.test(out), true);
t('issue-1890 AC2 no spawn line names the default', /Y-1 port=.* login=b[;\s]/.test(out), false);
// A repo pinned to an email never falls back.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], TWO, { sub: 'b@example.com' });
atLimit(dirOf('b'));
pass(env);
pass(env);
t('fallback a pinned repo holds as before', `${row('Y-1').state} ${row('Y-2').state} ${calls('Y-2').length} ${batchOf().login_fallback ?? null}`, 'triaged triaged 0 null');
// A fallback folder signed in to the default's own account shares its limits: the pass holds and says why.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], TWO);
writeFileSync(join(dirOf('c'), '.account'), 'b');
atLimit(dirOf('b'));
pass(env);
out = pass(env);
t('fallback on the default\'s own account holds as before', `${row('Y-1').state} ${row('Y-2').state} ${batchOf().login_fallback ?? null}`, 'triaged triaged null');
t('fallback on the default\'s own account says why', out.includes('fallback login c is signed in to b@example.com, the default\'s own account, so it shares the default\'s limits'), true);

// Cloud tickets while new work runs on the fallback. The last pass switched to c for b's
// 5-hour limit, which still holds, so this pass starts new work on c from the outset. `trusted` are the
// logins that have answered the folder-trust dialog for the checkout.
const CLOUD = (key) => ({ ...NEW(key), lane: 'A', location: 'cloud' });
const cloudCalls = () => (existsSync(CLOUD_CALLS) ? readFileSync(CLOUD_CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
function cloudWorld(tickets, { trusted = ['b', 'c'], fallbackOn = true, logins = [['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], sub = null } = {}) {
  for (const p of [CLOUD_CALLS, CLOUD_FAIL]) rmSync(p, { force: true });
  const e = world(logins, tickets, sub ? { sub } : {});
  for (const n of trusted) writeFileSync(join(dirOf(n), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` }, projects: { [join(W, 'repo')]: { hasTrustDialogAccepted: true } } }));
  mkdirSync(join(state, 'tickets'), { recursive: true });
  for (const k of Object.keys(tickets)) writeFileSync(join(state, 'tickets', `${k}.md`), `# ${k}\n\nSource: the user, in this conversation\n\nMake the widget save. AC1: it saves.\n`);
  if (fallbackOn) {
    const qd = batchOf();
    qd.login_fallback = { since: new Date().toISOString(), login: 'c', why: 'at the 5-hour usage limit', type: 'five_hour', resets_at: RESET, share: false };
    writeFileSync(QF, JSON.stringify(qd));
    atLimit(dirOf('b'));
  }
  return e;
}
env = cloudWorld({ 'CL-1': CLOUD('CL-1') });
out = pass(env);
t('issue-1894 AC1 a cloud ticket starts its session under the fallback login', `${row('CL-1').state} ${row('CL-1').stage} ${cloudCalls().join(' ')}`, `running cloud ${dirOf('c')}`);
t('issue-1894 AC1 the spawn line names the fallback login', /CL-1 in a cloud session on c@example\.com \(fallback login c\) on #\d+ Claude[^:]*: https:\/\/claude\.ai\/code\//.test(out), true);
t('issue-1894 AC1 the ticket keeps the fallback login it started on', `${row('CL-1').cloud.login.name} ${row('CL-1').cloud.login.fallback}`, 'c true');
// With new work on the fallback no worker keeps desk-q from probing the default, so the pass notes the
// default's known reset beside its probe stamp, where usage-probe.mjs's hold reads it.
const until = join(process.env.DESK_USAGE_DIR, 'probe.b.until');
t('DS-1127 AC1 a pass on the fallback notes the default\'s limit and reset for its probe', existsSync(until) ? JSON.stringify(JSON.parse(readFileSync(until, 'utf8'))) : null, JSON.stringify({ type: 'five_hour', resetsAt: RESET }));
// AC2: c has not trusted the checkout, so no cloud session starts, on c or on b: the ticket goes to a
// local worker on c, and one line says why.
env = cloudWorld({ 'CL-2': CLOUD('CL-2') }, { trusted: ['b'] });
out = pass(env);
t('issue-1894 AC2 with the fallback untrusted no cloud session starts on either login', cloudCalls().length, 0);
t('issue-1894 AC2 the ticket runs on this computer on the fallback', `${row('CL-2').state} ${on('CL-2')} ${row('CL-2').start_place?.where} ${loginArg(calls('CL-2').at(-1) ?? '|||')}`, `running c local ${dirOf('c')}`);
t('issue-1894 AC2 one line says why', out.split('cloud sessions: none starts this pass on fallback login c, where new work runs, and none on the default instead, claude c has not answered the folder-trust dialog').length - 1, 1);
// AC2: c's cloud start fails: the ticket is not parked or sent to b, but goes to this computer on c, and
// the cloud-able ticket after it this pass runs here too.
env = cloudWorld({ 'CL-3': CLOUD('CL-3'), 'CL-4': CLOUD('CL-4') });
writeFileSync(CLOUD_FAIL, `${dirOf('c')}\n`);
out = pass(env);
// The start goes in Auto (§3b "Cloud sessions start in Auto", on by default) and is made once: a refused
// start is never made again without the mode (DS-1220). One call, on c, none on b.
t('issue-1894 AC2 a failed cloud start on the fallback is tried once, on the fallback only', cloudCalls().join(' '), dirOf('c'));
t('issue-1894 AC2 the failed ticket is not parked, and waits for a local worker', `${row('CL-3').state} ${row('CL-3').stage ?? null} ${row('CL-3').start_place?.where} ${row('CL-3').location ?? null}`, 'triaged null local null');
t('issue-1894 AC2 the failed start is said in one line', /CL-3: cloud worker did not start on fallback login c, where new work runs: .*--cloud cannot be combined with --print.*It runs on this computer on c instead, not in the cloud on the default/.test(out), true);
t('issue-1894 AC2 the next cloud-able ticket runs on this computer on the fallback', `${row('CL-4').state} ${on('CL-4')} ${row('CL-4').start_place?.where}`, 'running c local');
t('issue-1894 AC2 and the line says why it does', out.includes('cloud sessions: none starts this pass on fallback login c, where new work runs, and none on the default instead, a cloud start on claude c failed'), true);
// AC2: b is past its 95% switch with c untrusted, so new work stays on b, which has room: its cloud-able
// ticket runs on this computer rather than in a cloud session on b.
env = cloudWorld({ 'CL-5': CLOUD('CL-5') }, { trusted: ['b'], fallbackOn: false, logins: [['b', 'default', 10, 98], ['c', 'fallback', 10, 10]] });
writeFileSync(config, `${readFileSync(config, 'utf8')}| Switch to the fallback login at % | \`100\` | \`95\` |\n`);
out = pass(env);
t('issue-1894 AC2 with the default past its switch and the fallback unusable, no cloud session starts', `${cloudCalls().length} ${row('CL-5').start_place?.where} ${on('CL-5')}`, '0 local b');
t('issue-1894 AC2 and one line says why', /cloud sessions: none starts this pass, default login b is at 98% of the weekly usage limit, past the switch to the fallback at 95% until .*, and fallback login c has not answered the folder-trust dialog.*so its cloud-eligible tickets run on this computer/.test(out), true);
// While new work runs on the default, a cloud ticket starts there as before.
env = cloudWorld({ 'CL-6': CLOUD('CL-6') }, { fallbackOn: false });
out = pass(env);
t('issue-1894 on the default a cloud ticket starts there as before', `${row('CL-6').state} ${cloudCalls().join(' ')} ${/CL-6 in a cloud session on b@example\.com \(login b\) on #\d+ Claude[^:]*: /.test(out)}`, `running ${dirOf('b')} true`);
// DS-1220 AC4: a Claude Code that refuses --permission-mode with --cloud (mode-refused.txt). The start is
// tried once and not again without the flag; the ticket is not parked but waits for a local worker, the
// cloud-able ticket after it runs here, and the lines name the refused flag.
env = cloudWorld({ 'CL-7': CLOUD('CL-7'), 'CL-8': CLOUD('CL-8') }, { fallbackOn: false });
writeFileSync(CLOUD_FAIL, `mode ${dirOf('b')}\n`);
out = pass(env);
t('DS-1220 AC4 a start refused the mode is tried once', cloudCalls().join(' '), dirOf('b'));
t('DS-1220 AC4 its ticket is not parked, and waits for a local worker', `${row('CL-7').state} ${row('CL-7').stage ?? null} ${row('CL-7').start_place?.where} ${row('CL-7').location ?? null}`, 'triaged null local null');
t('DS-1220 AC4 its line names the refused flag', /CL-7: not started in the cloud: claude --cloud refused --permission-mode auto: error: unknown option '--permission-mode'.*a session without it would open in Accept edits\. It runs on this computer instead/.test(out), true);
t('DS-1220 AC4 the next cloud-able ticket runs on this computer', `${row('CL-8').state} ${row('CL-8').start_place?.where}`, 'running local');
t('DS-1220 AC4 and the line says why it does', out.includes('cloud sessions: none starts this pass, claude --cloud refused --permission-mode auto'), true);

// AC8, AC9: a worker whose session ended at b's limit, c with room.
const PAUSED = { key: 'K-2', state: 'running', open_questions: 0, session_id: 'sess-2', branch: 'fix/K-2', worktree: join(W, 'wt', 'K-2'), stage: '4/9', login: { name: 'b', config_dir: dirOf('b') } };
mkdirSync(join(W, 'wt', 'K-2'), { recursive: true });
const rejected = (at) => `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":${at}}}\n`;
env = world([['b', 'default', 10, 10], ['c', 'unused', 90, 90]], { 'K-2': PAUSED });
writeFileSync(join(state, 'logs', 'K-2.log'), rejected(RESET));
atLimit(dirOf('b'));
out = pass(env);
t('AC8 before the reset it stays paused, with no session started', `${row('K-2').state} ${on('K-2')} ${calls('K-2').length} ${row('K-2').login_move ?? null}`, 'running b 0 null');
t('AC8 and is reported paused', out.includes(`K-2 on the 5-hour usage limit until ${resetText(RESET)}`), true);
rmSync(LIMITED);
writeFileSync(join(state, 'logs', 'K-2.log'), rejected(Math.round(Date.now() / 1000) - 60));
pass(env);
t('AC9 after the reset it resumes its own session on b', calls('K-2').at(-1), `K-2|sess-2|${dirOf('b')}|resume`);

// A limit on a login that is no longer the repo's (the default moved from b to c) holds only the work
// on it: a worker paused there waits, a resume refused there waits, and new work starts on c.
env = world([['b', 'unused', 10, 10], ['c', 'default', 90, 90]], { 'K-2': PAUSED, 'Y-1': NEW('Y-1') });
writeFileSync(join(state, 'logs', 'K-2.log'), rejected(RESET));
atLimit(dirOf('b'));
out = pass(env);
t('a worker paused on a login no longer the repo\'s waits there', `${row('K-2').state} ${on('K-2')} ${calls('K-2').length}`, 'running b 0');
t('and new work still starts on the repo\'s subscription', `${row('Y-1').state} ${on('Y-1')} ${batchOf().usage_hold ?? null}`, 'running c null');
env = world([['b', 'unused', 10, 10], ['c', 'default', 90, 90]], { ...RESUMING('pending'), 'Y-1': NEW('Y-1') });
atLimit(dirOf('b'));
out = pass(env);
t('a resume refused on its own login waits for it, and the batch goes on', `${row('K-1').state} ${row('K-1').resume} ${row('Y-1').state} ${on('Y-1')} ${batchOf().usage_hold ?? null}`, 'triaged pending running c null');
t('and the report says it waits for that login', out.includes('K-1: its preflight was refused at the usage limit on its own login b, so it waits for that login'), true);

// AC11: the row names an email no login here is signed in to.
env = world(THREE, fresh, { sub: 'nobody@example.com' });
out = pass(env);
t('AC11 nothing starts', `${row('Y-1').state} ${calls('Y-1').length}`, 'triaged 0');
t('AC11 the stall names the row and the email', out.includes('this repo\'s config §3b "Subscription" row names nobody@example.com, which is not one of this computer\'s subscriptions'), true);
out = pass({ ...world(THREE, fresh), DESK_SUBSCRIPTION: 'nobody@example.com' });
t('AC11 from DESK_SUBSCRIPTION, the stall names that', out.includes('DESK_SUBSCRIPTION names nobody@example.com'), true);

// A row pinned to a subscription since set off: nothing starts, and the one item asks for the pin to move.
env = world([['login-2', 'default', 70, 70], ['login-3', 'off', 10, 10]], fresh, { sub: 'login-3@example.com' });
out = pass(env);
t('a pin to an off subscription starts nothing, and the ticket stays queued', `${row('Y-1').state} ${calls('Y-1').length}`, 'triaged 0');
// The repo's slug is its git remote's, which this fixture repo has none of: desk-env names the one it reads.
const E_SLUG = () => /^SLUG='([^']*)'/m.exec(spawnSync('node', [join(BIN, 'desk-env-cli.mjs'), 'where'], { env, cwd: join(W, 'repo'), encoding: 'utf8' }).stdout)?.[1];
const item = /^NOTIFY: 1 item\(s\) need you — (\S+)$/m.exec(out)?.[1] ?? null;
t('it is one item needing you, named for the repo', item === E_SLUG(), true);
t('its stall names the repo, the email and the command that moves it', out.includes(`${item}: this repo's config §3b "Subscription" row names login-3@example.com, which is off (claude login-3), so nothing new starts for ${item}`)
  && out.includes(`Move ${item} to another subscription with desk-env subscription set <slug> <default|email>`), true);
t('the batch records it for needs-you', `${batchOf().subscription_off?.email} ${batchOf().subscription_off?.login}`, 'login-3@example.com login-3');
writeSubs([['login-2', 'default', 70, 70], ['login-3', 'unused', 10, 10]]);
pass(env);
t('once the subscription is unused, the record goes and the ticket starts on it', `${batchOf().subscription_off ?? null} ${row('Y-1').state} ${on('Y-1')}`, 'null running login-3');
// DESK_SUBSCRIPTION naming an off one only stalls the run: the item would tell them to move a row that does not name it.
out = pass({ ...world([['login-2', 'default', 70, 70], ['login-3', 'off', 10, 10]], fresh), DESK_SUBSCRIPTION: 'login-3@example.com' });
t('from DESK_SUBSCRIPTION, nothing starts, the stall names it, and no item is recorded', `${row('Y-1').state} ${calls('Y-1').length} ${out.includes('DESK_SUBSCRIPTION names login-3@example.com, which is off (claude login-3)')} ${batchOf().subscription_off ?? null}`, 'triaged 0 true null');

// AC12: the repo's subscription signed out.
env = world([['b', 'default', 10, 10], ['c', 'unused', 90, 90]], fresh);
signOut(dirOf('b'));
out = pass(env);
t('AC12 nothing starts, on b or on c', `${row('Y-1').state} ${calls('Y-1').length}`, 'triaged 0');
t('AC12 the stall gives b\'s sign-in command', out.includes('is signed out, so nothing new starts for this repo') && out.includes('CLAUDE_CONFIG_DIR=~/.claude-logins/b claude, then /login'), true);

// AC13: repo A follows the default, which is at its limit, and holds; repo B, pinned to b with room,
// has its own config, queue and state, and starts on b while A's hold stands.
env = world([['default', 'default', 10, 10], ['b', 'unused', 90, 90]], fresh);
atLimit(DEF);
pass(env);
t('AC13 repo A, on the default at its limit, holds', `${row('Y-1').state} ${batchOf().usage_hold?.preflight}`, 'triaged Y-1');
const otherState = join(H, '.desk-autopilot', 'acme__other');
const otherQueue = join(process.env.DESK_HOME, 'repos', 'acme__other', 'queue.json');
const otherConfig = join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__other', 'config.md');
for (const d of [join(otherState, 'logs'), join(otherState, 'workers'), dirname(otherQueue), dirname(otherConfig)]) mkdirSync(d, { recursive: true });
writeConfig('b@example.com', otherConfig);
writeFileSync(otherQueue, JSON.stringify({ version: 1, batch: 'acme__other', tickets: { 'Z-1': NEW('Z-1') } }));
pass({ ...env, DESK_CONFIG: otherConfig, DESK_QUEUE: otherQueue, DESK_AUTOPILOT_STATE: otherState, AUTOPILOT_PORT_FLOOR: String(floor += 100) });
const other = JSON.parse(readFileSync(otherQueue, 'utf8'));
t('AC13 repo B, pinned to b with room, starts on it', `${other.tickets['Z-1'].state} ${other.tickets['Z-1'].login?.name} ${loginArg(calls('Z-1').at(-1))} ${other.usage_hold ?? null}`, `running b ${dirOf('b')} null`);
t('AC13 and repo A still holds', `${row('Y-1').state} ${batchOf().usage_hold?.preflight}`, 'triaged Y-1');

// AC14: one login and no subscriptions file: as before.
env = world(null, fresh);
out = pass(env);
t('AC14 it spawns on ~/.claude as before', `${row('Y-1').state} ${loginArg(calls('Y-1').at(-1))} ${on('Y-1')}`, 'running unset null');
t('AC14 no sign-in check', auths().length, 0);
t('AC14 the report names no login', /login=/.test(out), false);
env = world(null, RESUMING('pending', { login: undefined }));
pass(env);
t('AC14 a resume is as before', `${calls('K-1').at(-1)} ${auths().length}`, 'K-1|sess-1|unset|resume 0');
env = { ...world(null, RESUMING('pending', { login: undefined })), CLAUDE_CONFIG_DIR: join(T, 'own') };
mkdirSync(join(T, 'own'), { recursive: true });
pass(env);
t('AC14 a pass under its own config folder resumes a worker with no record on it', calls('K-1').at(-1), 'K-1|sess-1|unset|resume');
env = world([['default', 'default', 50, 50]], TWO);
atLimit(DEF);
out = pass(env);
t('AC14 one login at its limit: the batch holds on the preflight', JSON.stringify([batchOf().usage_hold?.preflight, batchOf().usage_hold?.resets_at, calls('Y-2').length]), JSON.stringify(['Y-1', RESET, 0]));

// ---- the pass's own model calls: the decider, triage and epic planning ----------------------------
// Each runs on the repo's subscription, never on a login with more room; at its limit the decider waits
// and the others still run on it; with one login and no subscriptions file, nothing changes.
const preset = (fields) => writeFileSync(QF, JSON.stringify({ ...batchOf(), ...fields }));
const benchRow = (name, at = RESET) => ({ login: name, config_dir: name === 'default' ? null : dirOf(name), type: 'five_hour', resets_at: at, since: '2026-11-07T00:00:00.000Z', by: 'X-1' });
// As a pass not itself on login `name` records it (pass.mjs saveUsage).
const holdRow = (at = RESET, name = 'b') => ({ since: '2026-11-07T00:00:00.000Z', type: 'five_hour', resets_at: at, preflight: 'Y-1', paused: [], login_dir: dirOf(name) });
const SEEN = join(T, 'decider-login');
const DECIDER_CLAUDE = join(W, 'stub', 'decider-claude');
// Written aside and renamed into place, so the caller polling for the file never reads it empty.
writeFileSync(DECIDER_CLAUDE, `#!/bin/sh\nprintf '%s' "\${CLAUDE_CONFIG_DIR-unset}" > "${SEEN}.tmp.$$" && mv "${SEEN}.tmp.$$" "${SEEN}"\n`, { mode: 0o755 });
// In a child with the world's environment, from the repo: the decider's spawn environment (or `none`
// when it started nothing), epic planning's headless environment, and call-login.mjs's answer for triage.
const calling = (env) => {
  rmSync(SEEN, { force: true });
  const js = `
    const { existsSync, readFileSync } = await import('node:fs');
    const { startDecider } = await import(${JSON.stringify(join(BIN, 'decider.mjs'))});
    const { headlessEnv } = await import(${JSON.stringify(join(BIN, 'epic-plan.mjs'))});
    const rec = startDecider({ state: ${JSON.stringify(state)}, slug: 'acme__widgets', bin: ${JSON.stringify(BIN)}, report: '', items: [], rules: '', cwd: process.cwd(), claude: ${JSON.stringify(DECIDER_CLAUDE)} });
    for (let i = 0; !rec.wait && !existsSync(${JSON.stringify(SEEN)}) && i < 100; i++) await new Promise((r) => setTimeout(r, 50));
    const decider = rec.wait ? 'none' : readFileSync(${JSON.stringify(SEEN)}, 'utf8');
    const he = headlessEnv(process.env);
    console.log(JSON.stringify({ decider, line: rec.login ?? null, wait: rec.wait ?? null, epic: he === null ? 'none' : he.CLAUDE_CONFIG_DIR ?? 'unset' }));`;
  const r = spawnSync('node', ['--input-type=module', '-e', js], { env, cwd: join(W, 'repo'), encoding: 'utf8' });
  const d = spawnSync('node', [join(BIN, 'call-login.mjs'), 'dir'], { env, cwd: join(W, 'repo'), encoding: 'utf8' });
  try { return { ...JSON.parse(r.stdout.trim().split('\n').pop()), triage: d.stdout.trim() }; } catch { return { error: `${r.stdout}${r.stderr}` }; }
};

// AC1 to AC3: the repo's row names c; b, the default, has more room.
const ROOMY_DEFAULT = [['b', 'default', 10, 10], ['c', 'unused', 90, 90]];
env = world(ROOMY_DEFAULT, {}, { sub: 'c@example.com' });
let got = calling(env);
t('DS-621 AC1 triage and its lane challenge run on the repo\'s subscription c', got.triage, dirOf('c'));
t('DS-621 AC2 the decider runs on c', got.decider, dirOf('c'));
t('DS-621 AC2 its record names the login', got.line, 'c');
t('DS-621 AC3 epic planning\'s headless call runs on c', got.epic, dirOf('c'));
// AC4, AC5: the repo follows the default b, which is at its limit (the pass's usage_hold); c has room.
const ROOMY_OTHER = [['b', 'default', 100, 100], ['c', 'unused', 10, 10]];
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow() });
got = calling(env);
t('DS-621 AC4 no decider starts', got.decider, 'none');
t('DS-621 AC4 and it says why', got.wait, `the repo's subscription, b, is held on the 5-hour usage limit until ${resetText(RESET)}`);
t('DS-621 AC5 triage runs on the default, not on c', got.triage, dirOf('b'));
t('DS-621 AC5 and so does epic planning', got.epic, dirOf('b'));
// A hold in another of the repo's batches holds the decider too: the subscription is at its limit everywhere.
env = world(ROOMY_OTHER, {});
const OTHER = join(dirname(QF), 'batches', 'EPIC-1', 'queue.json');
mkdirSync(dirname(OTHER), { recursive: true });
writeFileSync(OTHER, JSON.stringify({ version: 1, batch: 'EPIC-1', tickets: {}, usage_hold: holdRow() }));
got = calling({ ...env, DESK_REPO_OVERRIDE: 'acme/widgets' });
t('DS-621 a hold in another batch of the repo holds the decider too', `${got.decider} ${got.triage}`, `none ${dirOf('b')}`);
rmSync(dirname(OTHER), { recursive: true, force: true });
// A hold whose reset has passed holds nothing.
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow(Math.round(Date.now() / 1000) - 60) });
t('DS-621 a hold past its reset holds nothing', calling(env).decider, dirOf('b'));
// A hold on another login, left from before the repo's row changed, holds nothing, even with no reset time.
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow(null, 'c') });
got = calling(env);
t('DS-621 a hold left on another subscription holds nothing', `${got.decider} ${got.wait}`, `${dirOf('b')} null`);

// DS-1486 AC1: accounts pinned, the repo on worker login b, and a hold the pass recorded on its own
// ~/.claude (no login_dir). With ~/.claude signed in to b's account the hold is the account's, so it
// holds b and nothing starts; with ~/.claude on another account it holds nothing.
const PINNED_B = `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| \`claude\` | \`b\` | \`~/.claude-logins/b\` | \`b@example.com\` | \`default\` |\n`;
for (const [own, want] of [['b@example.com', `triaged 0 Y-1 ${dirOf('b')}`], ['other@example.com', 'running 2 null null']]) {
  env = world([['b', 'default', 10, 10]], fresh);
  writeFileSync(process.env.DESK_SUBSCRIPTIONS, PINNED_B);
  writeFileSync(join(H, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: own } }));
  const { login_dir: _none, ...onOwn } = holdRow();
  preset({ usage_hold: onOwn });
  pass(env);
  t(`DS-1486 AC1 a hold on ~/.claude signed in to ${own}: Y-1's state, its calls, and the hold kept (now naming b)`,
    `${row('Y-1').state} ${calls('Y-1').length} ${batchOf().usage_hold?.preflight ?? null} ${batchOf().usage_hold?.login_dir ?? null}`, want);
}
// A bench a pass from before left steers nothing: the calls stay on the repo's subscription.
env = world(ROOMY_DEFAULT, {});
preset({ benched: { b: benchRow('b', null) } });
got = calling(env);
t('DS-621 a bench left from before moves no call off the subscription', `${got.decider} ${got.triage} ${got.epic}`, `${dirOf('b')} ${dirOf('b')} ${dirOf('b')}`);
out = pass(env);
t('a pass clears a bench left from before the upgrade', batchOf().benched ?? null, null);
// AC6: DESK_SUBSCRIPTION wins over the row.
env = world(ROOMY_DEFAULT, {});
got = calling({ ...env, DESK_SUBSCRIPTION: 'c@example.com' });
t('DS-621 AC6 with DESK_SUBSCRIPTION=c, triage runs on c', got.triage, dirOf('c'));
// The caller already on the subscription: its environment is kept.
env = world(ROOMY_DEFAULT, {}, { sub: 'c@example.com' });
got = calling({ ...env, CLAUDE_CONFIG_DIR: dirOf('c') });
t('DS-621 a caller already on the subscription keeps its environment', `${got.decider} ${got.triage} ${got.epic} ${got.line}`, `${dirOf('c')} keep ${dirOf('c')} null`);
// A row naming an account no login here is signed in to: no call runs, and none falls back to the caller's.
env = world(ROOMY_DEFAULT, {}, { sub: 'nobody@example.com' });
got = calling(env);
t('DS-621 an unknown subscription: no decider, no triage, no epic planning', `${got.decider} ${got.triage} ${got.epic}`,
  'none none: the repo\'s subscription, nobody@example.com, is not signed in to any login here none');
t('DS-621 and the decider says why', got.wait, 'the repo\'s subscription, nobody@example.com, is not signed in to any login here');
// DS-630 AC2: a ticket a pass from before left waiting to move off login b resumes its own session on b,
// though the repo's subscription is c, and the field is gone; one that is not waiting just loses it.
const WAITING = { ...RESUMING('x')['K-1'], resume: null, resume_why: null,
  login_move: { from: 'b', from_dir: dirOf('b'), stage: '4/9', type: 'five_hour', resets_at: RESET, at: '2026-11-07T00:00:00.000Z' } };
env = world(MOVED, { 'K-1': WAITING, 'D-1': { ...NEW('D-1'), state: 'done', login_move: { from: 'b', from_dir: dirOf('b') } } });
out = pass(env);
t('DS-630 AC2 the login_move is gone from the queue', `${row('K-1').login_move ?? null} ${row('D-1').login_move ?? null} ${row('D-1').state}`, 'null null done');
t('DS-630 AC2 it resumes its own session on the login it started on', calls('K-1').at(-1), `K-1|sess-1|${dirOf('b')}|resume`);
t('DS-630 AC2 the report says so', out.includes('K-1: no longer moved off login b: it resumes its own session there'), true);
// issue-1961: the pass's own model calls (triage and its challenge, the decider, epic planning) start
// where new workers do: on the fallback login while the fallback rule has moved new work there.
const FB = [['b', 'default', 98, 10], ['c', 'fallback', 10, 14]];
// triage.sh's own call: limitNote, imported (DS-1209 AC3: call-login.mjs has no limit-note subcommand).
const limitNote = (env2, type = 'seven_day', at = RESET) => spawnSync('node', ['--input-type=module', '-e',
  `console.log((await import(${JSON.stringify(join(BIN, 'call-login.mjs'))})).limitNote({ type: ${JSON.stringify(type)}, resetsAt: ${at} }))`],
{ env: env2, cwd: join(W, 'repo'), encoding: 'utf8' }).stdout.trim();
// `c` has answered the first-run prompts for the checkout, as the pass asks of a fallback taking work
// from a default only past its share (fallback-login.mjs fallbackUnusable).
const trustC = () => writeFileSync(join(dirOf('c'), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'c@example.com' }, projects: { [join(W, 'repo')]: { hasTrustDialogAccepted: true } } }));
// AC3: the default b past its 95% switch share, no pass having switched yet.
env = world(FB, {}, { switchAt: '95' });
trustC();
got = calling(env);
t('issue-1961 AC3 with the default over its fallback share, triage runs with the fallback\'s config folder', got.triage, dirOf('c'));
t('issue-1961 AC1 so do the decider and epic planning', `${got.decider} ${got.line} ${got.epic}`, `${dirOf('c')} c ${dirOf('c')}`);
// Short of the share, everything stays on the default.
env = world([['b', 'default', 50, 10], ['c', 'fallback', 10, 14]], {}, { switchAt: '95' });
got = calling(env);
t('issue-1961 short of the share every call stays on the default', `${got.triage} ${got.decider} ${got.epic}`, `${dirOf('b')} ${dirOf('b')} ${dirOf('b')}`);
// The switch a pass recorded stands, though the default's newest reading has room, until its limit resets.
const SWITCH = (at = RESET) => ({ login_fallback: { since: new Date().toISOString(), login: 'c', why: 'at the weekly usage limit', type: 'seven_day', resets_at: at, share: false } });
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], {});
preset(SWITCH());
got = calling(env);
t('issue-1961 AC1 while a pass has moved new work to the fallback, triage and the decider run there', `${got.triage} ${got.decider} ${got.epic}`, `${dirOf('c')} ${dirOf('c')} ${dirOf('c')}`);
preset(SWITCH(Math.round(Date.now() / 1000) - 60));
t('issue-1961 a switch whose limit has reset moves nothing', calling(env).triage, dirOf('b'));
// DS-1643: a switch made at the share, short of any limit, holds nothing once the default has room under
// it (fallback-login.mjs limitSwitch), in call-login's choice and in the pass alike, before its reset.
const SHARE_SWITCH = { login_fallback: { ...SWITCH().login_fallback, why: 'at 96% of the weekly usage limit, past the switch to the fallback at 95%', share: true } };
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], {}, { switchAt: '95' });
trustC();
preset(SHARE_SWITCH);
t('DS-1643 a switch made at the share moves no call once the default has room', calling(env).triage, dirOf('b'));
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], fresh, { switchAt: '95' });
trustC();
preset(SHARE_SWITCH);
out = pass(env);
t('DS-1643 a switch made at the share: the pass starts new work on the default again', `${row('Y-1').state} ${on('Y-1')} ${batchOf().login_fallback ?? null} ${out.includes('login: new workers start on default login b again')}`, 'running b null true');
// The fallback is judged afresh under a recorded switch, as the pass judges it: one now itself past the
// switch share takes no new work, so the calls (and the model router's reading) stay on the default.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 97, 14]], {}, { switchAt: '95' });
trustC();
preset(SWITCH());
t('a recorded switch to a fallback now itself past the share moves no call', calling(env).triage, dirOf('b'));
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], {});
preset(SWITCH(Math.round(Date.now() / 1000) - 60));
// DS-1209 AC1/AC4: a pacing switch (resets_at null) left on an idle batch, the workers back on the
// default: triage, the decider and epic planning run on the default, as the workers do.
const PACED = { login_fallback: { since: new Date().toISOString(), login: 'c', why: 'past the usage pacing headroom', type: 'pace', resets_at: null } };
const IDLE = join(dirname(QF), 'batches', 'IDLE-1', 'queue.json');
mkdirSync(dirname(IDLE), { recursive: true });
writeFileSync(IDLE, JSON.stringify({ version: 1, batch: 'IDLE-1', tickets: {}, ...PACED }));
got = calling({ ...env, DESK_REPO_OVERRIDE: 'acme/widgets' });
t('DS-1209 AC4 a stale pacing switch on an idle batch: triage runs on the default', got.triage, dirOf('b'));
t('DS-1209 AC1 and so do the decider and epic planning', `${got.decider} ${got.epic}`, `${dirOf('b')} ${dirOf('b')}`);
rmSync(dirname(IDLE), { recursive: true, force: true });
preset(PACED);
t('DS-1209 AC1 a pacing switch on the pinned batch pins nothing either', calling(env).triage, dirOf('b'));
// A switch for a limit whose reset was unread (a mid-pass fallback the probe could not name, with no
// usage_hold written) still stands, as the pass holds it until a probe finds it lifted.
preset({ login_fallback: { ...SWITCH().login_fallback, type: 'unknown', resets_at: null } });
got = calling(env);
t('DS-1209 a switch for a limit with no reset time still moves the calls, as the pass holds it', `${got.triage} ${got.decider} ${got.epic}`, `${dirOf('c')} ${dirOf('c')} ${dirOf('c')}`);
// The default's limit held in the queue (a refused preflight): new work and the calls go to the fallback.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], {});
preset({ usage_hold: holdRow(RESET, 'b') });
got = calling(env);
t('issue-1961 with the default held at its limit the calls run on the fallback, and the decider starts', `${got.triage} ${got.decider} ${got.wait}`, `${dirOf('c')} ${dirOf('c')} null`);
// A fallback that could take no new work: the calls stay on the default, as workers do.
env = world(FB, {}, { switchAt: '95' });
trustC();
signOut(dirOf('c'));
t('issue-1961 a signed-out fallback takes no call', calling(env).triage, dirOf('b'));
env = world(FB, {}, { switchAt: '95' });
trustC();
writeFileSync(join(dirOf('c'), '.account'), 'b');
t('issue-1961 a fallback on the default\'s own account takes no call', calling(env).triage, dirOf('b'));
env = world([['b', 'default', 98, 10], ['c', 'fallback', 97, 14]], {}, { switchAt: '95' });
trustC();
t('issue-1961 a fallback itself past the share takes no call', calling(env).triage, dirOf('b'));
// As the pass: a default only past its share keeps the work while the fallback has first-run prompts
// unanswered for this checkout, so the calls stay on the default with the workers.
env = world(FB, {}, { switchAt: '95' });
t('issue-1961 a fallback with prompts unanswered for the checkout takes no call from a default past its share', calling(env).triage, dirOf('b'));
// A repo pinned to its subscription never moves.
env = world(FB, {}, { sub: 'b@example.com', switchAt: '95' });
t('issue-1961 AC4 a repo pinned to an email stays on it', calling(env).triage, dirOf('b'));
// AC2: a call stopped at a limit names the login it ran on and the one the fallback rule picks.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 14]], {});
t('issue-1961 AC2 a limit on the default names it and the fallback the rule now picks',
  limitNote({ ...env, CLAUDE_CONFIG_DIR: dirOf('b') }), `on login b; the fallback rule now picks fallback login c, as default login b is at the weekly usage limit until ${resetText(RESET)}`);
preset(SWITCH());
t('issue-1961 AC2 a limit on the fallback itself says the rule picks it', limitNote({ ...env, CLAUDE_CONFIG_DIR: dirOf('c') }).startsWith('on login c, the login the fallback rule picks (default login b is'), true);
// AC7 to AC9: one login and no subscriptions file, from a caller on ~/.claude and on a folder of its own.
env = world(null, {});
got = calling(env);
t('DS-621 AC7 triage runs on the caller\'s own login', got.triage, 'keep');
t('DS-621 AC8 the decider runs on the caller\'s own login', `${got.decider} ${got.line}`, 'unset null');
t('DS-621 AC9 epic planning runs on the caller\'s own login', got.epic, 'unset');
mkdirSync(join(T, 'own'), { recursive: true });
got = calling({ ...env, CLAUDE_CONFIG_DIR: join(T, 'own') });
t('DS-621 AC7 to AC9 a caller under its own config folder stays on it', `${got.decider} ${got.triage} ${got.epic}`, `${join(T, 'own')} keep ${join(T, 'own')}`);
env = world([['default', 'default', 50, 50]], {});
got = calling(env);
t('DS-621 one login in a subscriptions file: every call runs as today', `${got.decider} ${got.triage} ${got.epic}`, 'unset keep unset');

// DS-783 AC5: a blind audit whose preflight the repo's subscription refuses at its limit holds the batch,
// and the hold the pass saves names it: no ticket spawns, so the audit's is the pass's only preflight.
{
  env = world([['b', 'default', 10, 10], ['c', 'unused', 90, 90]], {}, { levers: true });
  atLimit(dirOf('b'));
  const here = E_SLUG();
  const { append } = await import(join(BIN, 'lever-log.mjs'));
  const { trialId } = await import(join(BIN, 'levers-auto.mjs'));
  const { auditQueueFile } = await import(join(BIN, 'levers-audit.mjs'));
  // The codex lever on trial since yesterday, and one of its merged PRs queued for audit.
  const e = append(here, { kind: 'override', lever: 'codex', from: 'off', to: 'trial', actor: 'ben', reason_code: 'ben_override', reason: 'trial codex', at: new Date(Date.now() - 86_400_000).toISOString() });
  const head = spawnSync('git', ['-C', join(W, 'repo'), 'rev-parse', 'HEAD'], { env: gitEnv, encoding: 'utf8' }).stdout.trim();
  writeFileSync(GH_PR, JSON.stringify({ mergeCommit: { oid: head }, commits: [] }));
  mkdirSync(dirname(auditQueueFile(here)), { recursive: true });
  // This week's spend, measured today, leaves the audit its share.
  writeFileSync(auditQueueFile(here), JSON.stringify({ v: 1, trials: {}, spend: { day: new Date().toISOString().slice(0, 10), usd: 1000 }, items: {
    'A-1': { ticket: 'A-1', key: 'audit.A-1', pr: 7, lever: 'codex', arm: 'on', trial_id: trialId(here, 'codex', { id: e.id }), model: 'default', state: 'queued',
      merged_at: new Date(Date.now() - 3_600_000).toISOString(), tries: 0 } } }));
  out = pass(env);
  rmSync(GH_PR);
  t('DS-783 AC5 the audit\'s preflight ran on the repo\'s subscription, and nothing else did', `${calls('audit.A-1').join(' ')} ${readFileSync(CALLS, 'utf8').trim().split('\n').length}`, `audit.A-1|preflight|${dirOf('b')}| 1`);
  t('DS-783 AC5 the batch\'s saved usage hold includes it, with the reset time', JSON.stringify([batchOf().usage_hold?.preflight, batchOf().usage_hold?.resets_at]), JSON.stringify(['audit.A-1', RESET]));
}

rmSync(T, { recursive: true, force: true });
if (fails) { console.log(`${fails} FAILED`); process.exit(1); }
console.log('all checks passed');
