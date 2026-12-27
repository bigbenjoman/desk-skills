// suite: codex login (desk-codex calls run on the repo's reviewer pin, else the Codex default, keep the
// one their review started on, and never move to another login)
// layer: L2
// budget: 75 DS-1989 (30 CPU s locally with the Claude and Go reviewers' calls, and a PR run's p90 is about twice a local run, so ~60 s, x 1.2)
// covers: desk/bin/codex-login.mjs desk/bin/desk-codex.mjs desk/bin/claude-reviewer.mjs desk/bin/codex-exec.mjs desk/bin/review-wait.mjs desk/bin/codex-catalog.mjs
// A scratch HOME with ~/.codex and folders under ~/.codex-logins, each with its own rollout log in the
// shape Codex writes, and a fake codex on PATH that records the CODEX_HOME each call ran under. A folder
// holding a `signed-out` file fails `codex login status`, and one holding `at-limit` fails each call as
// Codex does at a usage limit. Nothing reads this computer's Codex folders.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { reviewWaitOf } from '../desk/bin/review-wait.mjs';
import { endpointEnv } from '../desk/bin/bench-endpoint.mjs';
import { REVIEW_WAIT, parkCauseOf } from '../desk/bin/park-cause.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(root, 'desk', 'bin', 'desk-codex.mjs');

const T = scratch('desk-codex-login-');
const H = join(T, 'home');
for (const d of ['bin', 'state', H]) mkdirSync(join(T, d), { recursive: true });
writeFileSync(join(T, 'bin', 'codex'), `#!/usr/bin/env bash
if [ "$1 $2" = "mcp list" ]; then echo '[]'; exit 0; fi
if [ "$1 $2" = "exec --help" ]; then exit 0; fi
if [ "$1" = login ]; then echo x >> "${T}/statuses"; [ -e "\${CODEX_HOME:-$HOME/.codex}/signed-out" ] && exit 1; exit 0; fi
m="$(printf '%s\\n' "$@" | grep -A1 -x -- -m | tail -1)"
echo "provider: openai" >&2
echo "model: $m" >&2
printf '%s' "\${CODEX_HOME-unset}" > "${T}/codex-home"
env > "${T}/codex-env"
echo x >> "${T}/calls"
if [ -e "\${CODEX_HOME:-$HOME/.codex}/at-limit" ]; then echo "You've hit your usage limit." >&2; exit 1; fi
out=""; prev=""
for a in "$@"; do [ "$prev" = --output-last-message ] && out="$a"; prev="$a"; done
echo CODEX_OK > "$out"
`);
chmodSync(join(T, 'bin', 'codex'), 0o755);
const CFG = join(T, 'config.md');
writeFileSync(CFG, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`codex-review\` | Cross-vendor refutation | \`yes\` | \`yes\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`codex\` |
| Codex review | \`none\` | \`finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=5\` |
`);
const SUBS = join(T, 'subscriptions.md');
const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_)/.test(k) || ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'OPENAI_API_KEY'].includes(k)) delete e[k];
  return { ...e, HOME: H, PATH: `${join(T, 'bin')}:${process.env.PATH}`, DESK_CONFIG: CFG, DESK_AUTOPILOT_STATE: join(T, 'state'),
    DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_SUBSCRIPTIONS: SUBS, DESK_REPO_OVERRIDE: 'acme/widgets' };
};
const read = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8') : null);
const count = (f) => (read(f) ?? '').split('\n').filter(Boolean).length;
let asWorker = false, extraEnv = {};
const call = (script, args, own = {}) => {
  for (const f of ['calls', 'statuses', 'codex-home']) rmSync(join(T, f), { force: true });
  const r = spawnSync('node', [script, ...args], { env: { ...env(), ...own, ...(asWorker ? { DESK_AUTOPILOT_WORKER: '1' } : {}), ...extraEnv }, encoding: 'utf8', timeout: 30000 });
  const on = r.stderr.match(/on Codex login ([^\s,]+)/)?.[1] ?? null;
  const sub = r.stderr.match(/on subscription (.+)$/m)?.[1] ?? null;
  const until = r.stderr.match(/waits until (\S+)$/m)?.[1] ?? null;
  return { status: r.status, out: r.stdout, err: r.stderr, on, sub, until, home: read('codex-home'), calls: count('calls'), statuses: count('statuses') };
};
const codex = (...args) => call(SCRIPT, args);
// The review form a review calls with the codex lever off, on the same config with no lever on.
const leverOff = (...args) => {
  const off = join(T, 'config-off.md');
  writeFileSync(off, readFileSync(CFG, 'utf8').replace(/(\| Phase 0 levers \| `none` \|) `codex` \|/, '$1 `none` |'));
  rmSync(join(T, 'claude-calls'), { force: true });
  const r = call(join(root, 'desk', 'bin', 'codex-exec.mjs'), ['review', ...args], { DESK_CONFIG: off });
  return { ...r, claude: count('claude-calls') };
};
// A new review: the subscription the last review's probe recorded is forgotten.
const newReview = () => rmSync(join(T, 'state', 'codex-review'), { recursive: true, force: true });

const now = Date.now();
const inHours = (h) => Math.floor((now + h * 3600 * 1000) / 1000);
const win = (used, minutes, resetH) => ({ used_percent: used, window_minutes: minutes, resets_at: inHours(resetH) });
const five = (used, resetH = 2) => win(used, 300, resetH);
const week = (used, resetH = 50) => win(used, 10080, resetH);
const DEFAULT = join(H, '.codex');
const dir = (name) => (name === 'default' ? DEFAULT : join(H, '.codex-logins', name));
// A login's folder and its newest reading: a token_count event with the windows given.
// `reached` is Codex's rate_limit_reached_type: it puts a window under 100% at its limit.
const reading = (name, primary, secondary = null, reached = null) => {
  const home = dir(name);
  const d = join(home, 'sessions', '2026', '11', '07');
  mkdirSync(d, { recursive: true });
  writeFileSync(join(home, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  writeFileSync(join(home, 'config.toml'), 'model = "gpt-6.1-sol"\n');
  if (!existsSync(join(home, 'models_cache.json'))) writeFileSync(join(home, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }, { slug: 'gpt-6.1-sol' }] }));
  writeFileSync(join(d, 'rollout-2026-11-07T10-00-00-a.jsonl'), `${JSON.stringify({ timestamp: new Date(now - 60000).toISOString(), type: 'event_msg',
    payload: { type: 'token_count', rate_limits: { primary, secondary, plan_type: 'pro', rate_limit_reached_type: reached } } })}\n`);
};
const subs = (...rows) => writeFileSync(SUBS, ['| Tool | Name | Folder | Rule |', '|---|---|---|---|',
  ...rows.map(([name, rule]) => `| codex | ${name} | ${dir(name)} | ${rule} |`)].join('\n') + '\n');
// The same, with a Repos table: each [slug, reviews pin] (- for the default).
const pinned = (pins, ...rows) => {
  subs(...rows);
  writeFileSync(SUBS, `${readFileSync(SUBS, 'utf8')}\n| Repo | Coding | Reviews |\n|---|---|---|\n${pins.map(([slug, pin]) => `| ${slug} | - | ${pin} |`).join('\n')}\n`);
};
const record = join(T, 'state', 'codex-probe.json');

// AC4: one Codex login and no subscriptions file: codex runs on ~/.codex as it always has, with no
// login checked and no CODEX_HOME set.
reading('default', five(70), week(10));
let r = codex('refuter', 'x');
t('AC4 one login: the call runs, on the caller\'s environment', [r.status, r.calls, r.home], [0, 1, 'unset']);
t('AC4 one login: no sign-in check and no login named', [r.statuses, r.on], [0, null]);
r = codex('probe');
t('AC4 one login: the probe records no login', [r.status, JSON.parse(readFileSync(record, 'utf8')).login], [0, undefined]);
t('DS-1278 AC6 one login and no subscriptions file: the call still names its subscription', r.sub, '#2 Codex Pro');
newReview();
// What a sole login at its limit gives today: codex runs and fails with its own error.
writeFileSync(join(DEFAULT, 'at-limit'), '');
const sole = codex('refuter', 'x');
rmSync(join(DEFAULT, 'at-limit'));
t('one login at its limit: codex runs and fails with its own error', [sole.status, sole.calls, /usage limit/.test(sole.err)], [1, 1, true]);

// The subscriptions file's rule holds for a sole login too: off runs nothing, default and unused run
// on the caller's environment as before.
subs(['default', 'off']);
r = codex('refuter', 'x');
t('sole login off: exit 75, codex is not run, and the reason says the default is off', [r.status, r.calls, /the Codex default, default, is off/.test(r.err)], [75, 0, true]);
r = codex('probe');
t('sole login off: the probe refuses with the same reason rather than standing on its last pass', [r.status, r.calls, /the Codex default, default, is off/.test(r.err)], [75, 0, true]);
for (const rule of ['default', 'unused']) {
  subs(['default', rule]);
  r = codex('refuter', 'x');
  t(`sole login ${rule}: the call runs on the caller's environment, with no sign-in check`, [r.status, r.calls, r.home, r.statuses, r.on], [0, 1, 'unset', 0, null]);
}
// A sole listed login whose folder is gone: its rule still decides, ~/.codex being found does not.
subs(['gone', 'off']);
r = codex('refuter', 'x');
t('sole login off, its folder gone: exit 75 and codex is not run', [r.status, r.calls], [75, 0]);
subs(['gone', 'default']);
r = codex('refuter', 'x');
t('the default\'s folder gone: the review waits (exit 76), and the call does not move to ~/.codex', [r.status, r.calls, /the review waits: the Codex default, gone, is not signed in/.test(r.err)], [76, 0, true]);
subs(['default', 'off'], ['gone', 'in rotation']);
r = codex('refuter', 'x');
t('the one login found is off, another row in rotation has no folder: the review waits and codex is not run', [r.status, r.calls], [76, 0]);
writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | default | ${join(H, '.claude')} | default |\n`);
r = codex('refuter', 'x');
t('a file listing only Claude logins: the sole Codex login runs on the caller\'s environment as before', [r.status, r.calls, r.home], [0, 1, 'unset']);
rmSync(SUBS);

// More than one Codex login: every call runs on the default, named for the review record.
reading('codex-2', five(60), week(70));
r = codex('refuter', 'x');
t('AC4 a second folder but no subscriptions file: still one login, the caller\'s environment', [r.status, r.home, r.on, r.statuses], [0, 'unset', null, 0]);

// AC1: codex-2 the default, codex-3 unused with more room: the call runs on codex-2's folder.
reading('codex-3', five(5), week(5));
subs(['codex-2', 'default'], ['codex-3', 'unused']);
r = codex('refuter', 'x');
t('AC1 the call runs on the default\'s folder, with CODEX_HOME set for it', [r.status, r.calls, r.home, r.on], [0, 1, dir('codex-2'), 'codex-2']);
t('DS-1278 AC6 the call names its subscription by number, kind and plan', r.sub, '#1 Codex Pro');
// DS-1278 AC1: the reviews default reviews a repo with no reviewer pin, another repo's pin aside.
newReview();
pinned([['other__repo', 'codex codex-3']], ['codex-2', 'default'], ['codex-3', 'unused']);
r = codex('probe');
t('DS-1278 AC1 no reviewer pin: the review runs on the reviews default', [r.status, r.on, r.sub], [0, 'codex-2', '#1 Codex Pro']);
// DS-1278 AC2: the repo's reviewer pin decides, whatever the default.
newReview();
pinned([['acme__widgets', 'codex codex-3'], ['other__repo', '-']], ['codex-2', 'default'], ['codex-3', 'unused']);
r = codex('refuter', 'x');
t('DS-1278 AC2 a reviewer pin: the call runs on the pinned subscription', [r.status, r.home, r.on, r.sub], [0, dir('codex-3'), 'codex-3', '#2 Codex Pro']);
r = codex('probe');
t('DS-1278 AC2 and so does the probe', [r.status, r.on], [0, 'codex-3']);
asWorker = true;
r = codex('refuter', 'review from a coding worker');
t('DS-1856 coding worker reviews on the separately configured review subscription', [r.status, r.home, r.calls], [0, dir('codex-3'), 1]);
asWorker = false;
newReview();
pinned([['acme__widgets', 'codex gone']], ['codex-2', 'default']);
r = codex('refuter', 'x');
t('DS-1278 a pin naming no subscription: exit 75, and the call does not move to the default', [r.status, r.calls, /acme__widgets's reviewer pin, codex gone, names no subscription/.test(r.err)], [75, 0, true]);
for (const pin of ['claude gone', 'opencode-go gone', 'gone@x.io']) {
  newReview();
  pinned([['acme__widgets', pin]], ['codex-2', 'default']);
  r = codex('probe');
  t(`DS-1989 AC5 the pin ${pin}, naming no subscription: exit 76, the review waits, and codex is not run`, [r.status, r.calls, r.err.includes(`the review waits: acme__widgets's reviewer pin, ${pin}, names no subscription`)], [76, 0, true]);
}
// DS-1279 AC1: a reviewer pin on a Claude login: every call runs on claude under that login's folder,
// read-only, at opus, and names the subscription and the vendor the verdict records.
const CL = join(H, '.claude-logins', 'rev');
mkdirSync(CL, { recursive: true });
writeFileSync(join(CL, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'r@x.io', planDisplayName: 'Claude Ultra' } }));
writeFileSync(join(T, 'bin', 'claude'), `#!/usr/bin/env bash
if [ "$1" = auth ]; then [ -e "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/signed-out" ] && { echo '{"loggedIn":false}'; exit 1; }; echo '{"loggedIn":true}'; exit 0; fi
printf '%s' "\${CLAUDE_CONFIG_DIR-unset}" > "${T}/claude-dir"
printf '%s' "\${ANTHROPIC_BASE_URL-unset} \${ANTHROPIC_AUTH_TOKEN-unset}" > "${T}/claude-reach"
printf '%s\\n' "$@" > "${T}/claude-argv"
p=$(printf '%s\\n' "$@" | grep -o '/[^ :]*commits\\.patch' | head -1); [ -n "$p" ] && cat "$p" > "${T}/claude-commits"
printf '%s' "\${CLAUDECODE-unset} \${CLAUDE_CODE_SESSION_ID-unset}" > "${T}/claude-nested"
echo x >> "${T}/claude-calls"
if [ -e "${T}/claude-status" ]; then echo '{"type":"result","is_error":true,"api_error_status":'"$(cat "${T}/claude-status")"',"result":"refused"}'; exit 1; fi
ran='{"claude-opus-9-1":{},"claude-haiku-9":{}}'; [ -e "${T}/claude-ran" ] && ran="$(cat "${T}/claude-ran")"
echo '{"type":"result","is_error":false,"result":"CODEX_OK","modelUsage":'"$ran"'}'
`);
chmodSync(join(T, 'bin', 'claude'), 0o755);
const claudeRow = `| claude | rev | ${CL} | unused |`;
const withClaude = (pin) => {
  pinned([['acme__widgets', pin]], ['codex-2', 'default']);
  writeFileSync(SUBS, readFileSync(SUBS, 'utf8').replace(/(\| codex \| codex-2 [^\n]*\n)/, `$1${claudeRow}\n`));
};
newReview();
rmSync(join(T, 'claude-calls'), { force: true });
withClaude('claude rev');
// As in a worker coding on an endpoint subscription: its proxy, which a Claude reviewer must not use.
extraEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'proxy-token', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'outer' };
r = codex('probe');
const claudeArgv = () => read('claude-argv').trim().split('\n');
const pairOf = (flag) => claudeArgv()[claudeArgv().indexOf(flag) + 1];
t('DS-1989 AC1 the probe runs on claude, on the pinned login\'s folder, and codex is not run', [r.status, r.out, r.calls, read('claude-dir'), count('claude-calls')], [0, 'CODEX_OK\n', 0, CL, 1]);
t('DS-1989 AC1 it names the subscription, the vendor the verdict records and the models that ran',
  [r.sub, /^desk-codex: vendor claude$/m.test(r.err), /^desk-codex: model confirmed: claude-opus-9-1 and claude-haiku-9$/m.test(r.err)], ['#2 Claude Ultra', true, true]);
r = codex('refuter', 'Refute: a.ts:1');
t('DS-1989 AC1 the refuter runs read-only on claude, at opus and the refuter\'s effort, the prompt after --',
  [r.status, r.out, r.calls, claudeArgv()[0], pairOf('--tools'), pairOf('--permission-mode'), pairOf('--model'), pairOf('--effort'), claudeArgv().slice(-2), read('claude-dir')],
  [0, 'CODEX_OK\n', 0, '-p', 'Read,Grep,Glob', 'dontAsk', 'opus', 'low', ['--', 'Refute: a.ts:1'], CL]);
t('DS-1989 AC1 it runs on that login alone, with nothing of the caller\'s endpoint or session', [read('claude-reach'), read('claude-nested')], ['unset unset', 'unset unset']);
const denied = (...paths) => { const { deny } = JSON.parse(pairOf('--settings')).permissions; return paths.map((p) => deny.includes(`Read(/${p})`)); };
// No reviewer may read any login's credentials: its own, the other logins' and the endpoint keys.
const CREDS = [join(CL, '.credentials.json'), join(H, '.claude', '.credentials.json'), join(DEFAULT, 'auth.json'), join(dir('codex-2'), 'auth.json'), join(H, '.codex-logins', '*', 'auth.json')];
t('DS-1989 AC1 its tools may not read any login\'s credentials, its own or another\'s', denied(...CREDS), CREDS.map(() => true));
// Nor desk's own tokens, the user's other sign-ins or a product's env files.
const PRIVATE = [join(H, '.config', 'desk', '**'), join(H, '.aws', '**'), join(H, '.config', 'gh', 'hosts.yml'), join(H, '.ssh', '**'), '/**/.env.local'];
t('DS-1989 AC1 nor desk\'s tokens, the cloud and git sign-ins or an env file', denied(...PRIVATE), PRIVATE.map(() => true));
extraEnv = {};
t('DS-1989 AC1 settings prints the models the roles run at there, and the vendor', codex('settings').out, 'finder=opus:medium refuter=opus:low timeout=5 vendor=claude\n');
// A finder there has no shell: it is given the diff from --base, and each commit, a base merge's conflict
// resolution included, as files to Read.
const MG = join(T, 'merged');
mkdirSync(MG, { recursive: true });
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', '-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...a], { cwd: MG, encoding: 'utf8' });
const commit = (text, msg) => { writeFileSync(join(MG, 'a.txt'), text); g('add', '.'); g('commit', '-qm', msg); };
g('init', '-q');
commit('one\n', 'base');
g('checkout', '-qb', 'feat');
commit('ours\n', 'ours');
g('checkout', '-q', 'main');
commit('theirs\n', 'theirs');
g('checkout', '-q', 'feat');
g('merge', '-q', 'main');
commit('RESOLVED-BOTH\n', 'merge main');
r = codex('finder', '--cd', MG, '--base', 'main', 'Find bugs');
t('DS-1989 AC1 the finder runs on claude, given the branch\'s diff and commits as files',
  [r.status, r.calls, claudeArgv().some((l) => /^- \S+branch\.diff: the output of `git diff main\.\.\.HEAD`/.test(l)), read('claude-commits').includes('RESOLVED-BOTH'), read('claude-commits').includes('    merge main')], [0, 0, true, true, true]);
// DS-2045 AC1: with the codex lever off, the review form's calls run there too.
const REFUSED = join(T, 'state', 'codex-policy-refusal.json');
writeFileSync(REFUSED, JSON.stringify({ policy: 'codex-exec.mjs', why: 'w', text: 't' }));
r = leverOff('--cd', MG, '--base', 'main', 'Find bugs');
t('DS-2045 AC1 lever off: the finder runs on the pinned Claude login at the finder\'s effort, codex not run',
  [r.status, r.out, r.calls, r.claude, read('claude-dir'), pairOf('--model'), pairOf('--effort'), pairOf('--tools')], [0, 'CODEX_OK\n', 0, 1, CL, 'opus', 'medium', 'Read,Grep,Glob']);
t('DS-2045 AC1 lever off: it is given the branch\'s diff and commits as files',
  [claudeArgv().some((l) => /^- \S+branch\.diff: the output of `git diff main\.\.\.HEAD`/.test(l)), read('claude-commits').includes('RESOLVED-BOTH')], [true, true]);
t('DS-2045 AC1 lever off: it names the subscription, the vendor the verdict records and the models that ran',
  [r.sub, /^codex-exec: vendor claude$/m.test(r.err), /^codex-exec: model confirmed: claude-opus-9-1 and claude-haiku-9$/m.test(r.err)], ['#2 Claude Ultra', true, true]);
t('DS-2045 lever off: a refusal an earlier review recorded no longer stands', existsSync(REFUSED), false);
r = leverOff('Refute this: a.ts:1');
t('DS-2045 AC1 lever off: the refuter runs there at the refuter\'s effort, its prompt as given',
  [r.status, r.out, r.calls, r.claude, pairOf('--effort'), claudeArgv().slice(-2), /^codex-exec: vendor claude$/m.test(r.err)], [0, 'CODEX_OK\n', 0, 1, 'low', ['--', 'Refute this: a.ts:1'], true]);
t('DS-2045 AC1 lever off: its tools may not read any login\'s credentials, desk\'s tokens or an env file', denied(...CREDS, ...PRIVATE).every(Boolean), true);
writeFileSync(join(T, 'claude-ran'), '{"claude-sonnet-9":{}}');
r = leverOff('x');
t('DS-2045 lever off: a call that ran another model has failed, exit 77, with no answer', [r.status, r.out, r.calls, r.err.includes('(record the seat as died, "ran claude-sonnet-9, not opus")')], [77, '', 0, true]);
rmSync(join(T, 'claude-ran'));
r = leverOff('--codex-only', 'x');
t('DS-2045 a call for Codex alone runs on neither, exit 78, and is no fault to list', [r.status, r.out, r.calls, r.claude, existsSync(REFUSED)], [78, '', 0, 0, false]);
// DS-1989 AC4: a call that ran another model, or reported none, has failed, whatever it answered.
for (const [name, ran, said] of [['Fable', '{"claude-fable-9":{}}', 'claude-fable-9'], ['Fable beside the model asked for', '{"claude-opus-9-1":{},"claude-fable-9":{}}', 'claude-opus-9-1 and claude-fable-9'],
  ['another allowed family beside it', '{"claude-opus-9-1":{},"claude-sonnet-9":{}}', 'claude-opus-9-1 and claude-sonnet-9'], ['the helper alone', '{"claude-haiku-9":{}}', 'claude-haiku-9'],
  ['no model reported', '{}', 'a model claude did not report']]) {
  writeFileSync(join(T, 'claude-ran'), ran);
  r = codex('refuter', 'x');
  t(`DS-1989 AC4 ${name}: exit 77, no answer, codex not run, the seat's reason printed`, [r.status, r.out, r.calls, r.err.includes(`(record the seat as died, "ran ${said}, not opus")`)], [77, '', 0, true]);
}
t('DS-1989 AC4 and no probe pass stands on it', JSON.parse(readFileSync(record, 'utf8')).ok, false);
rmSync(join(T, 'claude-ran'));
// DS-1989 AC5: the account refuses the call: the review waits, and nothing runs on Codex.
for (const [status, why] of [['429', 'answered that it is at its usage limit (HTTP 429)'], ['401', 'could not start on opus: the Claude API refused the call with HTTP 401 (refused)']]) {
  writeFileSync(join(T, 'claude-status'), status);
  r = codex('refuter', 'x');
  t(`DS-1989 AC5 an account answering ${status}: exit 76, the review waits, codex is not run`, [r.status, r.calls, r.err.includes(`the review waits: #2 Claude Ultra, ${why}`)], [76, 0, true]);
  const off = leverOff('x');
  t(`DS-2045 AC3 lever off: so does the review form's call answered ${status}, with the same question to park with`,
    [off.status, off.out, off.calls, off.err.match(/codex-exec: (park question: .+)$/m)?.[1]], [76, '', 0, r.err.match(/desk-codex: (park question: .+)$/m)?.[1]]);
}
rmSync(join(T, 'claude-status'));
const claudeQ = r.err.match(/^desk-codex: park question: (.+)$/m)?.[1] ?? '';
t('DS-1279 the wait names the Claude subscription', [reviewWaitOf({ question: claudeQ })?.subscription, parkCauseOf({ question: claudeQ }).cause], ['#2 Claude Ultra', REVIEW_WAIT]);
writeFileSync(join(CL, 'signed-out'), '');
newReview();
r = codex('probe');
t('DS-1279 AC3 a signed-out Claude reviewer: exit 76 before any call, and codex is not run', [r.status, r.calls, /acme__widgets's reviewer pin, #2 claude rev, is not signed in/.test(r.err)], [76, 0, true]);
r = leverOff('x');
t('DS-2045 AC3 lever off: exit 76 too, and nothing runs on codex or another Claude login', [r.status, r.calls, r.claude, /codex-exec: the review waits: .*#2 claude rev, is not signed in/.test(r.err)], [76, 0, 0, true]);
rmSync(join(CL, 'signed-out'));
// A Claude reviewer pinned to an account (multi-account mode) signed in to another: it waits, and no
// diff goes through that other account; signed in to its own, it reviews.
const accountPinned = (acct) => writeFileSync(SUBS, `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| codex | codex-2 | ${dir('codex-2')} | - | default |\n| claude | rev | ${CL} | ${acct} | unused |\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| acme__widgets | - | claude rev |\n`);
newReview();
accountPinned('other@x.io');
rmSync(join(T, 'claude-calls'), { force: true });
r = codex('probe');
t('DS-1279 AC3 a Claude reviewer signed in to another account than its pin: exit 76, nothing runs on it or on codex',
  [r.status, r.calls, count('claude-calls'), /is signed in to r@x\.io instead of other@x\.io/.test(r.err)], [76, 0, 0, true]);
newReview();
accountPinned('r@x.io');
r = codex('probe');
t('DS-1279 AC1 signed in to its own pinned account, it reviews', [r.status, r.out, r.calls, count('claude-calls')], [0, 'CODEX_OK\n', 0, 1]);
writeFileSync(SUBS, readFileSync(SUBS, 'utf8').replace(/(\| claude \| rev .*\| )unused \|/, '$1off |'));
newReview();
r = codex('probe');
t('DS-1989 AC5 a Claude reviewer set off: exit 76, the review waits, and codex is not run', [r.status, r.calls, /#2 claude rev, is off \(desk-env logins set claude rev unused\)/.test(r.err)], [76, 0, true]);
r = leverOff('x');
t('DS-2045 AC3 lever off: a Claude reviewer set off waits too', [r.status, r.calls, r.claude, /the review waits: .*#2 claude rev, is off/.test(r.err)], [76, 0, 0, true]);
// An OpenCode Go reviews default with no model reviews on nothing, not on Codex.
newReview();
writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | codex-2 | ${dir('codex-2')} | default |\n| opencode-go | go7 | ${join(H, 'go7.key')} | unused |\n\n| Reviews default |\n|---|\n| opencode-go go7 |\n`);
r = codex('refuter', 'x');
t('DS-1989 AC5 a Go reviews default with no model: exit 76, the review waits, and codex is not run', [r.status, r.calls, /the review waits: the reviews default, #2 opencode-go go7, has no OpenCode Go model/.test(r.err)], [76, 0, true]);
writeFileSync(SUBS, `${readFileSync(SUBS, 'utf8')}\n## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| go7 | - | Go | opencode-go/kimi-k3.1-pro |\n`);
r = codex('refuter', 'x');
t('DS-1279 AC3 a Go reviews default with no key: the review waits, and codex is not run', [r.status, r.calls, /the reviews default, #2 opencode-go go7, has no key desk can use/.test(r.err)], [76, 0, true]);
r = leverOff('x');
t('DS-2045 AC3 lever off: a Go reviews default with no key waits too', [r.status, r.calls, r.claude, /the review waits: .*#2 opencode-go go7, has no key desk can use/.test(r.err)], [76, 0, 0, true]);
// DS-1989 AC2: with its key in place, every call runs through worker-endpoint.mjs and its proxy on that
// key and model. The usage read finds nothing listening, so no request leaves this computer.
{
  const usage = join(T, 'usage');
  mkdirSync(usage, { recursive: true });
  writeFileSync(join(H, 'go7.key'), 'a-go-key\n', { mode: 0o600 });
  const plans = join(usage, 'plans.json');
  writeFileSync(plans, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
    windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: 'opencode-go/kimi-k3.1-pro' }] }] }));
  writeFileSync(join(usage, 'bench-results.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), report: '/r.md', plans, baseline: 'opus', arms: [{ arm: 'go', model: 'opencode-go/kimi-k3.1-pro', ran: ['t1'], accepted: 1, rejected: 0, failed: 0, gbp_per_task: 1 }] })}\n`);
  const cfg = readFileSync(CFG, 'utf8');
  const goRow = (cell) => writeFileSync(CFG, cfg.replace(/(\| `codex-review` [^\n]*\n)/, `$1| \`opencode-go\` | Go models | \`no\` | ${cell} |\n`));
  goRow('`kimi-k3.1-pro eu zero-retention`');
  extraEnv = { DESK_USAGE_DIR: usage, DESK_OPENCODE_USAGE_URL: 'http://127.0.0.1:9/', DESK_HOME: join(T, 'desk'), CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'outer' };
  const made = (...args) => { rmSync(join(T, 'claude-calls'), { force: true }); const x = codex(...args); return { ...x, claude: count('claude-calls') }; };
  writeFileSync(join(T, 'claude-ran'), '{"kimi-k3.1-pro":{}}');
  for (const args of [['probe'], ['finder', '--cd', MG, '--base', 'main', 'Find bugs'], ['refuter', 'x']]) {
    r = made(...args);
    t(`DS-1989 AC2 the ${args[0]} runs on the Go subscription's model, and codex is not run`,
      [r.status, r.out, r.calls, r.claude, pairOf('--model'), /^desk-codex: vendor opencode-go$/m.test(r.err), /^desk-codex: model confirmed: kimi-k3\.1-pro$/m.test(r.err)], [0, 'CODEX_OK\n', 0, 1, 'kimi-k3.1-pro', true, true]);
    if (r.status) console.log(r.err);
  }
  const spent = readFileSync(join(usage, 'bench-quota.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
  t('DS-1989 AC2 on that subscription\'s key, its spend on its own ledger lines', [spent.keyFile, spent.model, spent.subscription], [join(H, 'go7.key'), 'opencode-go/kimi-k3.1-pro', true]);
  t('DS-1989 AC2 behind the proxy, in a session of its own, its key and every login\'s credentials kept from its tools',
    [/^http:\/\/127\.0\.0\.1:\d+ desk-endpoint-/.test(read('claude-reach')), read('claude-nested'), ...denied(join(H, 'go7.key'), join(DEFAULT, 'auth.json'), join(dir('codex-2'), 'auth.json'))], [true, 'unset unset', true, true, true]);
  for (const [role, args] of [['finder', ['--cd', MG, '--base', 'main', 'Find bugs']], ['refuter', ['Refute this: x']]]) {
    r = leverOff(...args);
    const line = readFileSync(join(usage, 'bench-quota.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
    t(`DS-2045 AC2 lever off: the ${role} runs on the Go subscription's model with its key, and codex is not run`,
      [r.status, r.out, r.calls, r.claude, pairOf('--model'), line.keyFile, /^codex-exec: vendor opencode-go$/m.test(r.err)], [0, 'CODEX_OK\n', 0, 1, 'kimi-k3.1-pro', join(H, 'go7.key'), true]);
    if (r.status) console.log(r.err);
  }
  writeFileSync(join(T, 'claude-ran'), '{"kimi-k3.1-pro":{},"glm-5.3":{}}');
  r = made('refuter', 'x');
  t('DS-1989 AC4 a Go call that ran another model beside its own has failed', [r.status, r.out, r.calls, /not kimi-k3\.1-pro/.test(r.err)], [77, '', 0, true]);
  goRow('`other eu zero-retention`');
  r = made('finder', '--cd', MG, '--base', 'main', 'Find bugs');
  t('DS-1989 AC3 a model config §3 does not name: nothing is sent, and the wait names the subscription and the model',
    [r.status, r.calls, r.claude, /the review waits: #2 OpenCode Go [^,]*, could not start on opencode-go\/kimi-k3\.1-pro: /.test(r.err)], [76, 0, 0, true]);
  const kimi = readFileSync(SUBS, 'utf8');
  for (const model of ['opencode-go/fable-9', 'opencode-go/kimi k3']) {
    writeFileSync(SUBS, kimi.replace('opencode-go/kimi-k3.1-pro', model));
    for (const args of [['probe'], ['finder', '--cd', MG, '--base', 'main', 'Find bugs'], ['refuter', 'x']]) {
      r = made(...args);
      t(`DS-1989 AC3 ${model}, ${args[0]}: exit 76, nothing sent, the subscription and the model named`,
        [r.status, r.out, r.calls, r.claude, r.err.includes(`, is set to review on ${model}: Worker held`), /the review waits: #2 OpenCode Go /.test(r.err)], [76, '', 0, 0, true, true]);
    }
  }
  // A model on no OpenCode Go provider, as a hand-edited file can hold: a Fable one, and an allowed one.
  for (const [model, why] of [['claude-fable-9', ': Worker held'], ['vercel-token-pass/zai/glm-5.3', ', which is not an OpenCode Go model']]) {
    writeFileSync(SUBS, kimi.replace('opencode-go/kimi-k3.1-pro', model));
    r = made('refuter', 'x');
    t(`DS-1989 AC3 ${model}: exit 76, nothing sent, the subscription and the model named`,
      [r.status, r.out, r.calls, r.claude, r.err.includes(` is set to review on ${model}${why}`), /#2 (OpenCode Go|opencode-go go7)/.test(r.err)], [76, '', 0, 0, true, true]);
  }
  writeFileSync(CFG, cfg);
  rmSync(join(T, 'claude-ran'));
  extraEnv = {};
}
// DS-1278 AC5: the pinned subscription at its limit: the review waits, and is not reviewed on the default.
newReview();
pinned([['acme__widgets', 'codex codex-3']], ['codex-2', 'default'], ['codex-3', 'unused']);
reading('codex-3', five(100, 3), week(40));
r = codex('refuter', 'x');
t('DS-1278 AC5 the pinned subscription at its limit: exit 76, no call runs, on no other login', [r.status, r.calls, r.on], [76, 0, null]);
t('DS-1278 AC5 it says the review waits, for which subscription, and until its reset', [/the review waits: acme__widgets's reviewer pin, #2 codex codex-3, is at its limit until/.test(r.err), r.until], [true, new Date(inHours(3) * 1000).toISOString()]);
const parkQ = r.err.match(/^desk-codex: park question: (.+)$/m)?.[1] ?? '';
t('DS-1278 AC5 it prints the question the worker parks with, typed as a review wait naming the subscription and its reset',
  [reviewWaitOf({ question: parkQ })?.subscription?.startsWith('#2 Codex '), reviewWaitOf({ question: parkQ })?.until, parkCauseOf({ question: parkQ }).cause, r.sub],
  [true, new Date(inHours(3) * 1000).toISOString(), REVIEW_WAIT, null]);
reading('codex-3', five(5), week(5));
newReview();
subs(['default', 'default'], ['codex-2', 'unused'], ['codex-3', 'unused']);
r = codex('finder', 'x');
t('AC1 a default of ~/.codex runs with no CODEX_HOME, and is named', [r.status, r.home, r.on], [0, 'unset', 'default']);
subs(['codex-2', 'in rotation'], ['codex-3', 'in rotation']);
r = codex('refuter', 'x');
t('AC1 a file in the older rules: the call runs on the default logins list shows, its first in rotation', [r.status, r.home, r.on], [0, dir('codex-2'), 'codex-2']);

// DS-1481: the preflight's catalog check and /desk-setup's default read the reviews login's catalog,
// codex-2's, never ~/.codex's.
const CAT = join(root, 'desk', 'bin', 'codex-catalog.mjs');
const cat = (arg) => spawnSync('node', [CAT, arg], { env: env(), encoding: 'utf8', timeout: 30000 });
const models = (name, ...slugs) => writeFileSync(join(dir(name), 'models_cache.json'), JSON.stringify({ models: slugs.map((slug, i) => ({ slug, priority: i + 1 })) }));
subs(['codex-2', 'default'], ['codex-3', 'unused']);
models('default', 'other');
models('codex-2', 'gpt-6.1-sol', 'gpt-6.2-sol');
r = cat('check');
t('DS-1481 the preflight checks the reviews login\'s catalog, not ~/.codex\'s', [r.status, r.stdout], [0, '  CODEXCAT ok       (finder gpt-6.2-sol, refuter gpt-6.1-sol)\n']);
t('DS-1481 AC5 /desk-setup\'s default is the reviews login\'s catalog default', cat('default').stdout, 'gpt-6.1-sol\n');

// AC2, DS-1278 AC5: codex-2, the default, at its weekly limit and codex-3 with room: the review waits
// for codex-2, and no call runs on codex-3.
subs(['codex-2', 'default'], ['codex-3', 'unused']);
reading('codex-2', five(40), week(100, 20), 'secondary');
r = cat('check');
t('DS-1481 a reviews login at its limit is checked against no other login\'s catalog: the preflight says the review waits', [r.status, /CODEXCAT skipped {2}\(the Codex default, codex-2, is at its limit until .*so the review waits/.test(r.stdout)], [0, true]);
t('DS-1481 AC5 and /desk-setup still reads that login\'s catalog', cat('default').stdout, 'gpt-6.1-sol\n');
rmSync(join(DEFAULT, 'models_cache.json'));
rmSync(join(dir('codex-2'), 'models_cache.json'));
r = codex('refuter', 'x');
t('AC2 the default at its limit: the review waits (exit 76), with no call on it or on codex-3', [r.status, r.calls, r.on], [76, 0, null]);
t('AC2 it names the default and the reset it waits for', [/the review waits: the Codex default, codex-2, is at its limit until/.test(r.err), r.until], [true, new Date(inHours(20) * 1000).toISOString()]);
writeFileSync(record, JSON.stringify({ ok: true, at: new Date().toISOString(), login: 'codex-2' }));
r = codex('probe');
t('AC2 the probe waits too, and stands on no earlier pass', [r.status, r.calls, r.out], [76, 0, '']);
reading('codex-2', five(40), week(70));

// DS-1278 AC3: a review that started on codex-2 keeps it when codex-3 becomes the default.
newReview();
r = codex('probe');
t('DS-1278 AC3 the review starts on the default, codex-2', [r.status, r.on], [0, 'codex-2']);
const made = spawnSync('node', [join(root, 'desk', 'bin', 'desk-env-cli.mjs'), 'logins', 'default', 'codex', 'codex-3'], { env: env(), cwd: T, encoding: 'utf8' });
t('AC3 desk-env logins default codex codex-3 succeeds', made.status, 0);
r = codex('refuter', 'x');
t('DS-1278 AC3 its refuter stays on codex-2', [r.status, r.home, r.on, r.sub], [0, dir('codex-2'), 'codex-2', '#1 Codex Pro']);
r = codex('finder', 'x');
t('DS-1278 AC3 and so does its finder', [r.status, r.on], [0, 'codex-2']);
// DS-1278 AC4: the next review's probe starts on the new default, and its calls follow.
writeFileSync(record, JSON.stringify({ ok: true, at: new Date().toISOString(), login: 'codex-2' }));
// codex-3's catalog lists both models, so each is probed (with none, both run at its default: one call).
models('codex-3', 'gpt-6.2-sol', 'gpt-6.1-sol');
r = codex('probe');
t('AC3 the probe runs on codex-3 and records it, a pass on codex-2 not standing, once for each configured model',[r.status, r.calls, r.on, JSON.parse(readFileSync(record, 'utf8')).login], [0, 2, 'codex-3', 'codex-3']);
r = codex('refuter', 'x');
t('DS-1278 AC4 the next review runs on the new default, codex-3', [r.status, r.home, r.on, r.sub], [0, dir('codex-3'), 'codex-3', '#2 Codex Pro']);
t('a pass under an hour old on the default stands', codex('probe').calls, 0);

// A subscription that is signed out runs no call, the review waits for it, and the call does not move
// to another login.
writeFileSync(join(dir('codex-3'), 'signed-out'), '');
r = codex('refuter', 'x');
t('a signed-out subscription: the review waits (exit 76), codex is not run, and the reason names it', [r.status, r.calls, /the review waits: .*codex-3, is not signed in/.test(r.err), r.until], [76, 0, true, null]);
rmSync(join(dir('codex-3'), 'signed-out'));
subs(['codex-2', 'off'], ['codex-3', 'off']);
r = codex('refuter', 'x');
t('the subscription a review started on set off: exit 75, and the call does not move', [r.status, r.calls, /the subscription this review started on, #2 codex codex-3, is off \(desk-env logins set codex codex-3 unused\)/.test(r.err)], [75, 0, true]);
newReview();
r = codex('refuter', 'x');
t('every Codex row off: exit 75 and codex is not run', [r.status, r.calls, /the Codex default, codex-\d, is off \(desk-env logins default codex <name>\)/.test(r.err)], [75, 0, true]);

// DS-1278 AC3: two PR reviews started from one checkout, each on its own --cd worktree, keep a
// subscription each when the default changes between their probes.
const prA = join(T, 'pr-a'), prB = join(T, 'pr-b');
mkdirSync(prA, { recursive: true });
mkdirSync(prB, { recursive: true });
subs(['codex-2', 'default'], ['codex-3', 'unused']);
t('DS-1278 AC3 PR A\'s review starts on codex-2', codex('probe', '--cd', prA).on, 'codex-2');
spawnSync('node', [join(root, 'desk', 'bin', 'desk-env.mjs'), 'logins', 'default', 'codex', 'codex-3'], { env: env(), cwd: T, encoding: 'utf8' });
codex('probe', '--cd', prB);
r = codex('refuter', '--cd', prA, 'x');
t('DS-1278 AC3 PR A\'s refuter stays on codex-2 after PR B\'s review started on codex-3', [r.status, r.on], [0, 'codex-2']);
r = codex('refuter', '--cd', prB, 'x');
t('DS-1278 AC3 and PR B\'s runs on codex-3', [r.status, r.on], [0, 'codex-3']);

// A worker on an endpoint subscription asks for a review: its environment, as the endpoint's own launch
// makes it, holds that endpoint's address and models, and the Codex call carries none of them.
{
  const plain = env();
  const made = endpointEnv(plain, { model: 'zai/glm-5.3', baseUrl: 'https://ai-gateway.vercel.sh/claude-code', headers: { 'x-test': '1' }, sessionHeader: null }, join(T, 'endpoint-home'));
  const added = Object.keys(made).filter((k) => made[k] !== plain[k]);
  asWorker = true;
  const carried = () => (read('codex-env') ?? '').split('\n').map((l) => l.split('=')[0]).filter((k) => added.includes(k) || k === 'ANTHROPIC_AUTH_TOKEN');
  const endpoint = Object.fromEntries([...added.map((k) => [k, made[k]]), ['ANTHROPIC_AUTH_TOKEN', 'desk-endpoint-run']]);
  const setups = [['a sole login', () => rmSync(SUBS), 'unset'], ['a sole listed login', () => subs(['default', 'default']), 'unset'],
    ['a named login', () => subs(['codex-2', 'default'], ['codex-3', 'unused']), dir('codex-2')]];
  t('DS-1956 the endpoint sets the names the policy refuses', ['ANTHROPIC_BASE_URL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'].every((k) => added.includes(k)), true);
  reading('default', five(20), week(10));
  for (const [name, setup, home] of setups) {
    // Without the other Codex folders a sole login is one no other was found beside.
    const aside = home === 'unset';
    if (aside) renameSync(join(H, '.codex-logins'), join(H, 'aside'));
    setup();
    newReview();
    extraEnv = endpoint;
    r = codex('refuter', 'x');
    t(`DS-1956 AC4 ${name}: an endpoint worker's review runs on Codex with none of the endpoint's variables`, [r.status, r.calls, r.home, carried()], [0, 1, home, []]);
    if (r.status) console.log(r.err);
    for (const [k, v] of [['OPENAI_BASE_URL', 'https://other.example'], ['OPENAI_MODEL', 'other'], ['CODEX_MODEL_PROVIDER', 'other']]) {
      extraEnv = { ...endpoint, [k]: v };
      r = codex('refuter', 'x');
      t(`DS-1956 AC4 ${name}: ${k} is still refused, and codex is not run`, [r.status !== 0, r.calls, r.err.includes(`the environment sets ${k},`)], [true, 0, true]);
    }
    if (aside) renameSync(join(H, 'aside'), join(H, '.codex-logins'));
  }
  extraEnv = {};
  asWorker = false;
}

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'codex login: all checks passed');
process.exit(fails ? 1 : 0);
