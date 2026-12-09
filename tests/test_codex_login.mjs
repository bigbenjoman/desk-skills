// suite: codex login (desk-codex calls run on the repo's reviewer pin, else the Codex default, keep the
// one their review started on, and never move to another login)
// layer: L2
// covers: desk/bin/codex-login.mjs desk/bin/desk-codex.mjs desk/bin/review-wait.mjs desk/bin/codex-catalog.mjs
// A scratch HOME with ~/.codex and folders under ~/.codex-logins, each with its own rollout log in the
// shape Codex writes, and a fake codex on PATH that records the CODEX_HOME each call ran under. A folder
// holding a `signed-out` file fails `codex login status`, and one holding `at-limit` fails each call as
// Codex does at a usage limit. Nothing reads this computer's Codex folders.
import { existsSync, mkdirSync, readFileSync, rmSync, chmodSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { reviewWaitOf } from '../desk/bin/review-wait.mjs';
import { REVIEW_WAIT, parkCauseOf } from '../desk/bin/park-cause.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(root, 'desk', 'bin', 'desk-codex.mjs');

const T = scratch('desk-codex-login-');
const H = join(T, 'home');
for (const d of ['bin', 'state', H]) mkdirSync(join(T, d), { recursive: true });
writeFileSync(join(T, 'bin', 'codex'), `#!/usr/bin/env bash
if [ "$1" = login ]; then echo x >> "${T}/statuses"; [ -e "\${CODEX_HOME:-$HOME/.codex}/signed-out" ] && exit 1; exit 0; fi
printf '%s' "\${CODEX_HOME-unset}" > "${T}/codex-home"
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
| Codex review | \`none\` | \`finder=m-find:medium refuter=m-ref:low timeout=5\` |
`);
const SUBS = join(T, 'subscriptions.md');
const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_)/.test(k) || ['CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'OPENAI_API_KEY'].includes(k)) delete e[k];
  return { ...e, HOME: H, PATH: `${join(T, 'bin')}:${process.env.PATH}`, DESK_CONFIG: CFG, DESK_AUTOPILOT_STATE: join(T, 'state'),
    DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_SUBSCRIPTIONS: SUBS, DESK_REPO_OVERRIDE: 'acme/widgets',
    // As in a worker coding on an OpenCode Go subscription: its proxy, which a Claude reviewer must not use.
    ANTHROPIC_BASE_URL: 'http://127.0.0.1:9', ANTHROPIC_AUTH_TOKEN: 'proxy-token' };
};
const read = (f) => (existsSync(join(T, f)) ? readFileSync(join(T, f), 'utf8') : null);
const count = (f) => (read(f) ?? '').split('\n').filter(Boolean).length;
const codex = (...args) => {
  for (const f of ['calls', 'statuses', 'codex-home']) rmSync(join(T, f), { force: true });
  const r = spawnSync('node', [SCRIPT, ...args], { env: env(), encoding: 'utf8', timeout: 30000 });
  const on = r.stderr.match(/on Codex login ([^\s,]+)/)?.[1] ?? null;
  const sub = r.stderr.match(/on subscription (.+)$/m)?.[1] ?? null;
  const until = r.stderr.match(/waits until (\S+)$/m)?.[1] ?? null;
  return { status: r.status, out: r.stdout, err: r.stderr, on, sub, until, home: read('codex-home'), calls: count('calls'), statuses: count('statuses') };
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
  const d = join(dir(name), 'sessions', '2026', '11', '07');
  mkdirSync(d, { recursive: true });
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
newReview();
pinned([['acme__widgets', 'codex gone']], ['codex-2', 'default']);
r = codex('refuter', 'x');
t('DS-1278 a pin naming no subscription: exit 75, and the call does not move to the default', [r.status, r.calls, /acme__widgets's reviewer pin, codex gone, names no subscription/.test(r.err)], [75, 0, true]);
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
echo x >> "${T}/claude-calls"
if [ -e "\${CLAUDE_CONFIG_DIR}/at-limit" ]; then echo '{"type":"result","is_error":true,"api_error_status":429,"result":"You have hit your limit"}'; exit 1; fi
echo '{"type":"result","is_error":false,"result":"CODEX_OK"}'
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
r = codex('probe');
const claudeArgv = () => read('claude-argv').trim().split('\n');
t('DS-1279 AC1 the probe runs on claude, on the pinned login\'s folder, and codex is not run', [r.status, r.out, r.calls, read('claude-dir'), count('claude-calls')], [0, 'CODEX_OK\n', 0, CL, 1]);
t('DS-1279 AC1 it names the subscription and the vendor the verdict records', [r.sub, /^desk-codex: vendor claude$/m.test(r.err)], ['#2 Claude Ultra', true]);
r = codex('refuter', 'Refute: a.ts:1');
const pairOf = (flag) => claudeArgv()[claudeArgv().indexOf(flag) + 1];
t('DS-1279 AC1 the refuter runs read-only on claude, at opus and the refuter\'s effort, the prompt after --',
  [r.status, r.out, claudeArgv()[0], pairOf('--tools'), pairOf('--permission-mode'), pairOf('--model'), pairOf('--effort'), claudeArgv().slice(-2), read('claude-dir')],
  [0, 'CODEX_OK\n', '-p', 'Read,Grep,Glob', 'dontAsk', 'opus', 'low', ['--', 'Refute: a.ts:1'], CL]);
t('DS-1279 AC1 it runs on that login alone: the caller\'s endpoint proxy and token are not passed on', read('claude-reach'), 'unset unset');
t('DS-1279 AC1 its tools may not read the login\'s own credentials', JSON.parse(pairOf('--settings')).permissions.deny.includes(`Read(/${join(CL, '.credentials.json')})`), true);
t('DS-1279 AC1 settings prints the models the roles run at there, and the vendor', codex('settings').out, 'finder=opus:medium refuter=opus:low timeout=5 vendor=claude\n');
r = codex('finder', '--base', 'HEAD', 'Find bugs');
t('DS-1279 AC1 a finder there, with no shell, is given the diff from --base as a file to Read',
  [r.status, claudeArgv().some((l) => /^- \S+branch\.diff: the output of `git diff HEAD\.\.\.HEAD`/.test(l)), claudeArgv().some((l) => /^- \S+commits\.patch: each commit of `HEAD\.\.HEAD`/.test(l)),
    claudeArgv().at(-1).startsWith('Where the brief names a range `<sha>..HEAD`, read only the commits after <sha>')], [0, true, true, true]);
// A base merge's conflict resolution is in the commits file, so a round from 2 on reads it.
const MG = join(T, 'merged');
mkdirSync(MG, { recursive: true });
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.io', '-c', 'init.defaultBranch=main', ...a], { cwd: MG, encoding: 'utf8' });
g('init', '-q');
writeFileSync(join(MG, 'a.txt'), 'one\n');
g('add', '.'); g('commit', '-qm', 'base');
g('checkout', '-qb', 'feat');
writeFileSync(join(MG, 'a.txt'), 'ours\n');
g('commit', '-qam', 'ours');
g('checkout', '-q', 'main');
writeFileSync(join(MG, 'a.txt'), 'theirs\n');
g('commit', '-qam', 'theirs');
g('checkout', '-q', 'feat');
g('merge', '-q', 'main');
writeFileSync(join(MG, 'a.txt'), 'RESOLVED-BOTH\n');
g('commit', '-qam', 'merge main');
rmSync(join(T, 'claude-commits'), { force: true });
r = codex('finder', '--cd', MG, '--base', 'main', 'Find bugs');
t('DS-1279 a finder\'s commits file carries a base merge\'s conflict resolution', [r.status, read('claude-commits').includes('RESOLVED-BOTH'), read('claude-commits').includes('    merge main')], [0, true, true]);
// DS-1279 AC3: the Claude reviewer cannot start: the review waits, and nothing runs on Codex.
writeFileSync(join(CL, 'at-limit'), '');
r = codex('refuter', 'x');
t('DS-1279 AC3 an account answering 429: exit 76, the review waits, codex is not run', [r.status, r.calls, /the review waits: answered that it is at its usage limit/.test(r.err)], [76, 0, true]);
const claudeQ = r.err.match(/^desk-codex: park question: (.+)$/m)?.[1] ?? '';
t('DS-1279 AC3 its park question is a review wait naming the Claude subscription', [reviewWaitOf({ question: claudeQ })?.subscription, parkCauseOf({ question: claudeQ }).cause], ['#2 Claude Ultra', REVIEW_WAIT]);
rmSync(join(CL, 'at-limit'));
writeFileSync(join(CL, 'signed-out'), '');
newReview();
r = codex('probe');
t('DS-1279 AC3 a signed-out Claude reviewer: exit 76 before any call, and codex is not run', [r.status, r.calls, /acme__widgets's reviewer pin, #2 claude rev, is not signed in/.test(r.err)], [76, 0, true]);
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
t('DS-1279 AC1 signed in to its own pinned account, it reviews', [r.status, r.out, count('claude-calls')], [0, 'CODEX_OK\n', 1]);
// DS-1279 AC2: an OpenCode Go reviews default with no model reviews on nothing, not on Codex.
newReview();
writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | codex-2 | ${dir('codex-2')} | default |\n| opencode-go | go7 | ${join(H, 'go7.key')} | unused |\n\n| Reviews default |\n|---|\n| opencode-go go7 |\n`);
r = codex('refuter', 'x');
t('DS-1279 AC2 a Go reviews default with no model: exit 75, and codex is not run', [r.status, r.calls, /the reviews default, #2 opencode-go go7, has no OpenCode Go model/.test(r.err)], [75, 0, true]);
writeFileSync(SUBS, `${readFileSync(SUBS, 'utf8')}\n## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| go7 | - | Go | opencode-go/kimi-k3.1-pro |\n`);
r = codex('refuter', 'x');
t('DS-1279 AC3 a Go reviews default with no key: the review waits, and codex is not run', [r.status, r.calls, /the reviews default, #2 opencode-go go7, has no key desk can use/.test(r.err)], [76, 0, true]);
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
models('codex-2', 'm-ref', 'm-find');
r = cat('check');
t('DS-1481 the preflight checks the reviews login\'s catalog, not ~/.codex\'s', [r.status, r.stdout], [0, '  CODEXCAT ok       (finder m-find, refuter m-ref)\n']);
t('DS-1481 AC5 /desk-setup\'s default is the reviews login\'s catalog default', cat('default').stdout, 'm-ref\n');

// AC2, DS-1278 AC5: codex-2, the default, at its weekly limit and codex-3 with room: the review waits
// for codex-2, and no call runs on codex-3.
subs(['codex-2', 'default'], ['codex-3', 'unused']);
reading('codex-2', five(40), week(100, 20), 'secondary');
r = cat('check');
t('DS-1481 a reviews login at its limit is checked against no other login\'s catalog: the preflight says the review waits', [r.status, /CODEXCAT skipped {2}\(the Codex default, codex-2, is at its limit until .*so the review waits/.test(r.stdout)], [0, true]);
t('DS-1481 AC5 and /desk-setup still reads that login\'s catalog', cat('default').stdout, 'm-ref\n');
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
models('codex-3', 'm-find', 'm-ref');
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

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'codex login: all checks passed');
process.exit(fails ? 1 : 0);
