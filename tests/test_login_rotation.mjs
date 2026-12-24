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
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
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
  if grep -qF "$ld " "${LIMITED}" 2>/dev/null; then
    lim="$(grep -F "$ld " "${LIMITED}" | head -n 1 | cut -d' ' -f2)"
    [ "$lim" = none ] && lim=null
    echo "[preflight] usage-limit: the account is at its usage limit"
    printf '[preflight] limit-json: {"type":"five_hour","resetsAt":%s}\\n' "$lim"
  else echo "[preflight] pass"; fi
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
// auto; `pacing` is the Usage pacing headroom row (off unless a check turns it on).
const writeConfig = (sub, to = config, levers = false, pacing = 'off') => writeFileSync(to, [
  '## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
  '## 2. Paths', '| Field | Value |', '|---|---|', `| Primary repo root | \`${join(W, 'repo')}\` |`, `| Worktrees directory | \`${join(W, 'wt')}\` |`, '',
  '## 3. Permissions', '| Key | Capability | Recommended | Your setting |', '|---|---|---|---|', '| `autopilot-workers` | Run workers | `yes` | `yes` |', '',
  '## 3b. Cost and autonomy', '| Field | Recommended | Your setting |', '|---|---|---|', '| Autopilot worker concurrency | `3 / 3` | `3 / 3` |', `| Usage pacing headroom (points) | \`5\` | \`${pacing}\` |`,
  // DS-1480: a cloud session starts only in the repo's own environment, named by its id.
  '| Cloud environment | `none` | `widgets (env_01Widgets)` |',
  ...(sub ? [`| Subscription | \`default\` | \`${sub}\` |`] : []), ...(levers ? ['| Phase 0 levers | `auto` | `auto` |'] : []), '',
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
function world(logins, tickets, { sub = null, levers = false, pacing = 'off' } = {}) {
  for (const p of [state, process.env.DESK_USAGE_DIR, CALLS, AUTHS, SIGNED_OUT, LIMITED, process.env.DESK_SUBSCRIPTIONS, join(H, '.claude-logins'), join(H, '.claude.json')]) rmSync(p, { recursive: true, force: true });
  mkdirSync(join(state, 'logs'), { recursive: true });
  mkdirSync(join(state, 'workers'), { recursive: true });
  mkdirSync(process.env.DESK_USAGE_DIR, { recursive: true });
  writeConfig(sub, config, levers, pacing);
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
// The pass's decision record (pass-decisions.mjs), and one ticket's row in it.
const decided = () => JSON.parse(readFileSync(join(state, 'pass-decisions.jsonl'), 'utf8').trim().split('\n').at(-1));
const candidate = (key) => decided().candidates.find((c) => c.key === key);
const addTicket = (key) => { const qd = JSON.parse(readFileSync(QF, 'utf8')); qd.tickets[key] = NEW(key); writeFileSync(QF, JSON.stringify(qd)); };
const { resetText } = await import(join(BIN, 'usage-limit.mjs'));
const { HOLD } = await import(join(BIN, 'worker-policy.mjs'));
const REFUSE = `none: ${HOLD}`;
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
t('DS-1829 AC3 its decision row names the login and vendor it started on', candidate('Y-1'), { key: 'Y-1', kind: 'new', verdict: 'started', reason: 'started', login: 'login-2', vendor: 'claude', stage: '0' });
t('DS-1829 a pass no limit held records no usage hold, and no fallback decision', ['usage' in decided(), 'fallback' in decided()], [false, false]);
t('DS-1829 AC4 and holds no email', readFileSync(join(state, 'pass-decisions.jsonl'), 'utf8').includes('@'), false);

// AC2, AC3: the repo's row pins login-3.
env = world(THREE, fresh, { sub: 'login-3@example.com' });
pass(env);
t('AC2 a pinned repo starts its worker on the pinned subscription', `${row('Y-1').state} ${on('Y-1')} ${loginArg(calls('Y-1').at(-1))}`, `running login-3 ${dirOf('login-3')}`);
t('AC3 and its preflight runs there', calls('Y-1')[0], `Y-1|preflight|${dirOf('login-3')}|`);

// AC4: a supervisor uses its configured subscription, ignoring a transient route override.
env = world(THREE, fresh, { sub: 'login-3@example.com' });
pass({ ...env, DESK_SUBSCRIPTION: 'login-4@example.com' });
t('DS-1856 an environment override does not move the supervisor off its configured subscription', `${on('Y-1')} ${loginArg(calls('Y-1')[0])} ${loginArg(calls('Y-1').at(-1))}`, `login-3 ${dirOf('login-3')} ${dirOf('login-3')}`);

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
  t(`DS-1829 AC3 ${why}: its decision row names the login it resumed on`, [candidate('K-1').verdict, candidate('K-1').login, candidate('K-1').vendor], ['started', 'b', 'claude']);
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
// The hold met at the preflight, against a reading of 10% used: the record shows the two apart.
const heldUsage = () => { const { reading_age_s: age, ...rest } = decided().usage; return [rest, age >= 0 && age < 600]; };
const USED_10 = [{ login: 'b', vendor: 'claude', window: 'five_hour', pct: 10, resets_at: new Date(RESET * 1000).toISOString() }, true];
t('DS-1829 AC1 the decision record names the login, window, percent used, reset and the reading\'s age', heldUsage(), USED_10);
t('AC7 nothing went to the other subscription', readFileSync(CALLS, 'utf8').includes(dirOf('c')), false);
t('AC7 the report says the batch holds', out.includes('Y-1: its preflight was refused at the 5-hour usage limit — not failed, and nothing else spawns until the limit lifts'), true);
t('issue-1490 AC4 with no fallback the refused preflight is reported once', out.split('Y-1: its preflight was refused at the 5-hour usage limit').length - 1, 1);
out = pass(env);
t('AC7 a pass later it starts and preflights nothing', `${calls('Y-1').length} ${calls('Y-2').length} ${row('Y-1').state} ${row('Y-2').state}`, '1 0 triaged triaged');
t('AC7 and the hold reads with its reset', out.includes(`the 5-hour usage limit until ${resetText(RESET)} holds every spawn and resume`), true);
t('DS-1829 AC1 a later pass held by the stored hold records it too', heldUsage(), USED_10);
t('DS-1829 AC2 and what the fallback order decided: none, as it is off', decided().fallback, { decision: 'none', skipped: [] });
t('DS-1829 AC4 a held pass\'s record holds no email', readFileSync(join(state, 'pass-decisions.jsonl'), 'utf8').includes('@'), false);
// The login's reading gone, as after a hold of days: the one the hold was set on stands, with its age.
rmSync(join(process.env.DESK_USAGE_DIR, 'probe.b.log'));
{ const qd = batchOf(); qd.usage_hold.reading.at -= 86_400_000; writeFileSync(QF, JSON.stringify(qd)); }
pass(env);
t('DS-1829 AC1 with no reading since, the record gives the one the hold was set on, a day old', [decided().usage.pct, Math.floor(decided().usage.reading_age_s / 3600)], [10, 24]);
t('AC7 nothing is benched or moved', `${batchOf().benched ?? null} ${row('Y-1').login_move ?? null}`, 'null null');

// DS-1724: a Claude login an older desk stored as `fallback` is never used. The default at its limit
// holds as a usage hold: nothing is preflighted on c, the pass says once a batch that c is no longer a
// fallback, and an older pass's switch record is cleared.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], TWO);
{ const qd = batchOf(); qd.login_fallback = { since: new Date().toISOString(), login: 'c', why: 'at the 5-hour usage limit', type: 'five_hour', resets_at: RESET, share: false }; writeFileSync(QF, JSON.stringify(qd)); }
atLimit(dirOf('b'));
out = pass(env);
const RETIRED_LINE = 'login: c is no longer a fallback: desk never moves work to a second Claude login; desk-env subscription fallback names other vendors';
t('DS-1724 a limit on the default holds as a usage hold, with no fallback', `${row('Y-1').state} ${row('Y-2').state} ${batchOf().usage_hold?.preflight} ${batchOf().usage_hold?.resets_at === RESET}`, 'triaged triaged Y-1 true');
t('DS-1724 nothing is preflighted or started on the retired fallback', readFileSync(CALLS, 'utf8').includes(dirOf('c')), false);
t('DS-1724 the pass says once that c is no longer a fallback', out.split(RETIRED_LINE).length - 1, 1);
t('DS-1724 an older pass\'s switch record is cleared, and the line is recorded as said', `${batchOf().login_fallback ?? null} ${batchOf().fallback_retired_said}`, 'null true');
out = pass(env);
t('DS-1724 the next pass of the batch does not say it again', out.includes(RETIRED_LINE), false);
// DS-1724: a ticket whose session is paused on the retired fallback login is requeued as a fresh session
// on the default once its limit lifts, never resumed there, whatever paused-login-move says.
const ON_C = { key: 'K-3', state: 'running', lane: 'A', open_questions: 0, session_id: 'sess-3', branch: 'fix/K-3', worktree: join(W, 'wt', 'K-3'), stage: '4/9', login: { name: 'c', config_dir: dirOf('c'), fallback: true } };
spawnSync('git', ['init', '-q', '-b', 'fix/K-3', join(W, 'wt', 'K-3')], { env: gitEnv });
spawnSync('git', ['-C', join(W, 'wt', 'K-3'), 'commit', '-q', '--allow-empty', '-m', 'init'], { env: gitEnv });
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], { 'K-3': ON_C });
writeFileSync(join(state, 'logs', 'K-3.log'), `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":${Math.round(Date.now() / 1000) - 60}}}\n`);
out = pass(env);
t('DS-1724 a ticket paused on a retired fallback login is not resumed there', calls('K-3').some((l) => l.includes(dirOf('c'))), false);
t('DS-1724 it is requeued as a fresh session on the default', out.includes('K-3: waiting to resume its session after a usage limit on login c: moved to a fresh session on this repo\'s subscription b'), true);
t('DS-1724 its fresh session starts on the default, not the old one on c', `${on('K-3')} ${row('K-3').session_id !== 'sess-3'} ${row('K-3').login?.fallback ?? null} ${calls('K-3').at(-1)?.split('|')[2]}`, `b true null ${dirOf('b')}`);
// Where the move is refused, the session is still not resumed on the retired login: it parks instead.
env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], { 'K-3': { ...ON_C, lane: undefined } });
writeFileSync(join(state, 'logs', 'K-3.log'), `{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":${Math.round(Date.now() / 1000) - 60}}}\n`);
out = pass(env);
t('DS-1724 a refused move does not resume it there either: it parks with the requeue command', `${calls('K-3').some((l) => l.includes(dirOf('c')))} ${row('K-3').state} ${/no longer uses, so it was not resumed\. Requeue it with queue\.mjs requeue K-3/.test(row('K-3').park?.question ?? '')}`, 'false parked true');
// A repo whose own subscription is the login stored as `fallback` resumes its session there, as any other.
for (const how of ['pending', 'usage']) {
  env = world([['b', 'default', 10, 10], ['c', 'fallback', 10, 10]], RESUMING(how, { login: { name: 'c', config_dir: dirOf('c'), fallback: true } }), { sub: 'c@example.com' });
  pass(env);
  t(`DS-1724 ${how}: a repo pinned to a login stored as fallback resumes there, not parked`, `${row('K-1').state} ${calls('K-1').at(-1)}`, `running K-1|sess-1|${dirOf('c')}|resume`);
}

// Cloud tickets: a cloud session starts on the login a local worker would. `trusted` are the logins that
// have answered the folder-trust dialog for the checkout.
const CLOUD = (key) => ({ ...NEW(key), lane: 'A', location: 'cloud' });
const cloudCalls = () => (existsSync(CLOUD_CALLS) ? readFileSync(CLOUD_CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
function cloudWorld(tickets, { trusted = ['b', 'c'], logins = [['b', 'default', 10, 10], ['c', 'unused', 10, 10]], sub = null } = {}) {
  for (const p of [CLOUD_CALLS, CLOUD_FAIL]) rmSync(p, { force: true });
  const e = world(logins, tickets, sub ? { sub } : {});
  for (const n of trusted) writeFileSync(join(dirOf(n), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` }, projects: { [join(W, 'repo')]: { hasTrustDialogAccepted: true } } }));
  mkdirSync(join(state, 'tickets'), { recursive: true });
  for (const k of Object.keys(tickets)) writeFileSync(join(state, 'tickets', `${k}.md`), `# ${k}\n\nSource: the user, in this conversation\n\nMake the widget save. AC1: it saves.\n`);
  return e;
}
// A cloud ticket starts on the default, never on a retired fallback.
env = cloudWorld({ 'CL-6': CLOUD('CL-6') });
out = pass(env);
t('DS-1856 a cloud ticket is held before starting any Claude subscription', [row('CL-6').state, cloudCalls().length, /fixed non-Fable model cannot be verified/.test(out)], ['parked', 0, true]);
// DS-1220 AC4: a Claude Code that refuses --permission-mode with --cloud (mode-refused.txt). The start is
// tried once and not again without the flag; the ticket is not parked but waits for a local worker, the
// cloud-able ticket after it runs here, and the lines name the refused flag.
env = cloudWorld({ 'CL-7': CLOUD('CL-7'), 'CL-8': CLOUD('CL-8') });
writeFileSync(CLOUD_FAIL, `mode ${dirOf('b')}\n`);
out = pass(env);
t('DS-1856 no cloud adapter is started even when more cloud work is ready', [cloudCalls().length, calls('CL-7').length, calls('CL-8').length], [0, 0, 0]);
t('DS-1856 both cloud tickets are held without local or cloud fallback', [row('CL-7').state, row('CL-8').state, /fixed non-Fable model cannot be verified/.test(out)], ['parked', 'parked', true]);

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
t('and the report says it waits for that login', out.includes('K-1: its preflight was refused at the 5-hour usage limit on its own login b, so it waits for that login'), true);

// The fallback order recorded Claude at its limit while b was the default, and the batch's
// stored hold names b. With the default now c, neither holds the batch: the record is written lifted,
// the stored hold cleared, new work starts on c, and the worker paused on b waits there alone.
{
  const FALLBACK = join(state, 'fallback-state.json');
  const record = (name) => writeFileSync(FALLBACK, JSON.stringify({ active: 'codex', since: new Date(Date.now() - 600_000).toISOString(), claude_back_at: new Date(RESET * 1000).toISOString(),
    claude_login: dirOf(name), hold: null, skipped: [], updated_at: new Date().toISOString() }));
  writeFileSync(process.env.DESK_MACHINE, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | test |\n| `vendor-fallback-order` | `codex` | test |\n');
  // c has no reading since the record, so only the record's login says the limit is not c's.
  env = world([['b', 'unused', 10, 10], ['c', 'default']], { 'K-2': PAUSED, 'Y-1': NEW('Y-1') });
  writeFileSync(join(state, 'logs', 'K-2.log'), rejected(RESET));
  atLimit(dirOf('b'));
  record('b');
  writeFileSync(QF, JSON.stringify({ ...batchOf(), usage_hold: { since: '2026-11-07T00:00:00.000Z', type: 'unknown', resets_at: RESET, preflight: null, paused: [], login_dir: dirOf('b') } }));
  out = pass(env);
  const after = JSON.parse(readFileSync(FALLBACK, 'utf8'));
  t('DS-1848 AC1/AC3 a limit recorded and stored for the old default holds nothing: the stored hold is cleared', `${batchOf().usage_hold ?? null}`, 'null');
  t('DS-1848 AC2 the record is written lifted, and said', `${after.active} ${after.claude_back_at} ${out.includes('fallback: Claude\'s limit lifted: new coding work goes back to Claude')}`, 'null null true');
  t('DS-1848 AC2 a new ticket starts on the new default, on Claude', `${row('Y-1').state} ${on('Y-1')} ${loginArg(calls('Y-1').at(-1) ?? '')}`, `running c ${dirOf('c')}`);
  t('DS-1848 AC4 the worker paused on the old default stays paused there', `${row('K-2').state} ${on('K-2')} ${calls('K-2').length} ${out.includes(`K-2 on the 5-hour usage limit until ${resetText(RESET)}, then it resumes`)}`, 'running b 0 true');
  t('DS-1848 AC7 and the report names no hold on every spawn', out.includes('holds every spawn and resume'), false);
  // AC5: the same record for the login that is still the default holds the batch as before.
  env = world([['b', 'default', 100, 100], ['c', 'unused', 10, 10]], fresh);
  record('b');
  out = pass(env);
  t('DS-1848 AC5 a limit recorded for the current default still holds the batch', `${row('Y-1').state} ${calls('Y-1').length} ${batchOf().usage_hold?.resets_at === RESET} ${batchOf().usage_hold?.login_dir} ${out.includes('holds every spawn and resume')}`,
    `triaged 0 true ${dirOf('b')} true`);
  rmSync(process.env.DESK_MACHINE);
}

// AC11: the row names an email no login here is signed in to.
env = world(THREE, fresh, { sub: 'nobody@example.com' });
out = pass(env);
t('AC11 nothing starts', `${row('Y-1').state} ${calls('Y-1').length}`, 'triaged 0');
t('AC11 the stall names the row and the email', out.includes('this repo\'s config §3b "Subscription" row names nobody@example.com, which is not one of this computer\'s subscriptions'), true);
out = pass({ ...world(THREE, fresh), DESK_SUBSCRIPTION: 'nobody@example.com' });
t('DS-1856 an unknown transient override does not change the configured default', [on('Y-1'), calls('Y-1').length], ['login-2', 2]);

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
t('DS-1856 an off subscription requested only by an override does not change the default', [on('Y-1'), calls('Y-1').length, batchOf().subscription_off ?? null], ['login-2', 2, null]);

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

// The decider and epic planner can use the pinned Claude subscription via their fixed-model adapters.
// The generic call-login CLI remains held and cannot open an arbitrary adapter.
const ROOMY_DEFAULT = [['b', 'default', 10, 10], ['c', 'unused', 90, 90]];
env = world(ROOMY_DEFAULT, {}, { sub: 'c@example.com' });
let got = calling(env);
t('DS-1856 fixed headless calls use the pinned subscription and the generic call stays held',
  [got.triage, got.decider, got.line, got.epic, got.wait], [REFUSE, dirOf('c'), 'c', dirOf('c'), null]);
const ROOMY_OTHER = [['b', 'default', 100, 100], ['c', 'unused', 10, 10]];
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow() });
got = calling(env);
t('DS-621 AC4 no decider starts', got.decider, 'none');
t('DS-621 AC4 the account hold still names its reset', got.wait, `the repo's subscription, b, is held on the 5-hour usage limit until ${resetText(RESET)}`);
t('DS-1856 the generic call stays held and epic planning stays on login b', [got.triage, got.epic], [REFUSE, dirOf('b')]);
env = world(ROOMY_OTHER, {});
const OTHER = join(dirname(QF), 'batches', 'EPIC-1', 'queue.json');
mkdirSync(dirname(OTHER), { recursive: true });
writeFileSync(OTHER, JSON.stringify({ version: 1, batch: 'EPIC-1', tickets: {}, usage_hold: holdRow() }));
got = calling({ ...env, DESK_REPO_OVERRIDE: 'acme/widgets' });
t('DS-621 a hold in another batch of the repo still holds the pinned decider', [got.decider, got.wait],
  ['none', `the repo's subscription, b, is held on the 5-hour usage limit until ${resetText(RESET)}`]);
rmSync(dirname(OTHER), { recursive: true, force: true });
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow(Math.round(Date.now() / 1000) - 60) });
t('DS-621 a hold past its reset no longer supplies the wait reason', calling(env).wait, null);
env = world(ROOMY_OTHER, {});
preset({ usage_hold: holdRow(null, 'c') });
got = calling(env);
t('DS-621 a hold left on another subscription no longer supplies the wait reason', [got.decider, got.wait], [dirOf('b'), null]);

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
// A retired bench and a transient override cannot open an unqualified adapter.
env = world(ROOMY_DEFAULT, {});
preset({ benched: { b: benchRow('b', null) } });
got = calling(env);
t('DS-621 a stale bench opens no other route', [got.decider, got.triage, got.epic], [dirOf('b'), REFUSE, dirOf('b')]);
out = pass(env);
t('a pass clears a bench left from before the upgrade', batchOf().benched ?? null, null);
env = world(ROOMY_DEFAULT, {});
got = calling({ ...env, DESK_SUBSCRIPTION: 'c@example.com' });
t('DS-1856 an override cannot open an unqualified triage route', got.triage, REFUSE);
env = world(ROOMY_DEFAULT, {}, { sub: 'c@example.com' });
got = calling({ ...env, CLAUDE_CONFIG_DIR: dirOf('c') });
t('DS-1856 fixed headless calls use the selected login; an arbitrary adapter is still held', [got.decider, got.triage, got.epic], [dirOf('c'), REFUSE, dirOf('c')]);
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
// DS-1724: the pass's own model calls (triage and its challenge, the decider, epic planning) never use a
// non-default Claude login: with a row an older desk stored as `fallback`, the default full, a switch an
// older pass recorded, or the default held at its limit, they stay on the default and the decider waits.
const FB = [['b', 'default', 98, 100], ['c', 'fallback', 10, 14]];
// triage.sh's own call: limitNote, imported (DS-1209 AC3: call-login.mjs has no limit-note subcommand).
const limitNote = (env2) => spawnSync('node', ['--input-type=module', '-e',
  `console.log((await import(${JSON.stringify(join(BIN, 'call-login.mjs'))})).limitNote())`],
{ env: env2, cwd: join(W, 'repo'), encoding: 'utf8' }).stdout.trim();
env = world(FB, {});
writeFileSync(join(dirOf('c'), '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'c@example.com' }, projects: { [join(W, 'repo')]: { hasTrustDialogAccepted: true } } }));
got = calling(env);
t('DS-1856 a full default cannot cause a headless call to another login', [got.triage, got.decider, got.line, got.epic], [REFUSE, dirOf('b'), 'b', dirOf('b')]);
preset({ login_fallback: { from: 'b', to: 'c' } });
got = calling(env);
t('DS-1724 a switch an older pass recorded cannot move fixed calls', [got.triage, got.decider, got.epic], [REFUSE, dirOf('b'), dirOf('b')]);
preset({ usage_hold: holdRow() });
got = calling(env);
t('DS-1724 the default account hold still names its reset', got.wait,
  `the repo's subscription, b, is held on the 5-hour usage limit until ${resetText(RESET)}`);
t('DS-1724 a limit on the default names only the login it ran on', limitNote({ ...env, CLAUDE_CONFIG_DIR: dirOf('b') }), 'on login b');
env = world(null, {});
got = calling(env);
t('DS-1856 fixed headless calls inherit the sole login without opening the generic call', [got.triage, got.decider, got.epic], [REFUSE, 'unset', 'unset']);
mkdirSync(join(T, 'own'), { recursive: true });
got = calling({ ...env, CLAUDE_CONFIG_DIR: join(T, 'own') });
t('DS-1856 fixed calls inherit the caller folder when no subscriptions are listed', [got.decider, got.triage, got.epic], [join(T, 'own'), REFUSE, join(T, 'own')]);
env = world([['default', 'default', 50, 50]], {});
got = calling(env);
t('DS-1856 listing a sole login enables fixed calls while the generic adapter stays held', [got.decider, got.triage, got.epic], ['unset', REFUSE, 'unset']);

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
