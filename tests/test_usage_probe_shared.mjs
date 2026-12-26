// suite: usage probe shared (a pass's probe joins the per-login probe lock and stamp desk-q's probe uses)
// layer: L2
// usage-probe.mjs probeShared, each call in its own node process as two passes would make it, against a
// stub claude that takes a second to answer and logs each call with its login folder, under a scratch
// usage directory and lock directory. Nothing reads this computer's logins or usage.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, existsSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const MOD = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'usage-probe.mjs')).href;
const T = scratch('desk-usage-probe-shared-');
const USAGE = join(T, 'usage');
const LOCKS = join(T, 'locks');
const CALLS = join(T, 'calls');
mkdirSync(LOCKS);
mkdirSync(join(T, 'bin'));
const CLAUDE = join(T, 'bin', 'claude');
writeFileSync(CLAUDE, `#!/bin/sh
printf '%s\\n' "\${CLAUDE_CONFIG_DIR-unset}" >> "${CALLS}"
sleep 1
echo '{"type":"system"}'
echo '{"type":"result","is_error":false}'
`);
chmodSync(CLAUDE, 0o755);
const login = (name) => ({ tool: 'claude', name, configDir: join(T, 'home', `.claude-logins/${name}`) });
const B = login('b');
const C = login('c');
const env = { ...process.env, HOME: join(T, 'home'), DESK_USAGE_DIR: USAGE, DESK_LOCK_DIR: LOCKS };
for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_CONFIG', 'DESK_QUEUE']) delete env[k];

// One pass's probe, in a process of its own.  -> its answer
const CHILD = `const P = await import(${JSON.stringify(MOD)}); console.log(JSON.stringify(P.probeShared(JSON.parse(process.argv[1]))));`;
const pass = (l, { timeoutMs = 10000 } = {}) => new Promise((res) => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify({ dir: USAGE, lockDir: LOCKS, claude: CLAUDE, login: l, timeoutMs, pollMs: 100 })], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('exit', () => { try { res(JSON.parse(out)); } catch { res({ error: out }); } });
});
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const reset = () => { rmSync(USAGE, { recursive: true, force: true }); rmSync(CALLS, { force: true }); mkdirSync(USAGE); };
const stamp = (l, at) => writeFileSync(join(USAGE, `probe.${l.name}.at`), String(at));
const log = (l) => join(USAGE, `probe.${l.name}.log`);
const OK_LOG = '{"type":"system"}\n{"type":"result","is_error":false}\n';
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// ---- AC1: two passes on one login reaching the probe together make one call, and both judge on it
reset();
const both = await Promise.all([pass(B), pass(B)]);
t('AC1 one probe call is made for the login', calls().length, 1);
t('AC1 both passes judge the limit lifted on its reading', both.map((r) => r.ok).join(), 'true,true');
t('AC1 one of them on the other\'s probe', both.filter((r) => r.shared).length, 1);

// ---- AC2: desk-q started a probe of the login 20 s ago: the pass waits for its answer and judges on it
reset();
stamp(B, Date.now() - 20000);
const waiting = pass(B);
await sleep(700);
writeFileSync(log(B), OK_LOG);
const r2 = await waiting;
t('AC2 the pass makes no probe call', calls().length, 0);
t('AC2 and judges on that probe\'s answer', `${r2.ok} ${r2.shared}`, 'true true');

// ---- AC3: a probe started under a minute ago that never answers: the hold stays, and the report says so
reset();
writeFileSync(log(B), OK_LOG);
utimesSync(log(B), new Date(Date.now() - 600000), new Date(Date.now() - 600000));
stamp(B, Date.now() - 20000);
const began = Date.now();
const r3 = await pass(B, { timeoutMs: 1500 });
t('AC3 the pass makes no probe call', calls().length, 0);
t('AC3 it waits the full time limit', Date.now() - began >= 1500, true);
t('AC3 the hold stays, an older reading not taken for the answer', r3.ok, false);
t('AC3 its report says the shared probe gave no answer', /^the shared probe of login b, started \d+s ago by another pass or desk-q, gave no answer within 2s$/.test(r3.why), true);

// ---- AC4: passes on two logins probe their own, neither waiting on the other
reset();
const two = await Promise.all([pass(B), pass(C)]);
t('AC4 each login gets its own probe call', calls().sort().join(), [B.configDir, C.configDir].sort().join());
t('AC4 neither judges on the other\'s', two.map((r) => `${r.ok} ${r.shared ?? false}`).join(), 'true false,true false');

// ---- AC5: the last probe started over a minute ago: the pass probes as before and stamps the start
reset();
stamp(B, Date.now() - 61000);
const before = Date.now();
const r5 = await pass(B);
t('AC5 the pass probes the login', `${calls().join()} ${r5.ok} ${r5.shared ?? false}`, `${B.configDir} true false`);
const at = Number(readFileSync(join(USAGE, 'probe.b.at'), 'utf8'));
t('AC5 and writes its start stamp, before the answer', at >= before && at < Date.now() - 900, true);

// ---- A pass with no reading joins a probe of its login still running (started under a minute ago, no
// log since), and otherwise probes at most once per PROBE_EVERY_MS from the last start
const { noReadingProbeDue, PROBE_EVERY_MS } = await import(MOD);
const due = () => noReadingProbeDue({ dir: USAGE, login: B });
reset();
t('no reading: never probed, so it probes', due(), true);
stamp(B, Date.now() - 20000);
t('no reading: a probe started 20s ago and still running is joined, not skipped', due(), true);
writeFileSync(log(B), OK_LOG);
t('no reading: one started 20s ago that has logged its answer is not repeated', due(), false);
stamp(B, Date.now() - 120000);
rmSync(log(B));
t('no reading: one started 2 minutes ago is not repeated', due(), false);
stamp(B, Date.now() - PROBE_EVERY_MS - 1000);
t('no reading: one older than PROBE_EVERY_MS is', due(), true);

// ---- DS-1127 AC1: a login whose last probe was rejected at a limit with a known reset is not probed
// before that reset, by a pass or by desk-q, and the pass is told the limit; once the reset passes it is.
const secs = (ms) => Math.floor(ms / 1000);
const limitedLog = (resetsAt) => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt } })}\n{"type":"result","is_error":true}\n`;
reset();
const ahead = secs(Date.now() + 3600000);
writeFileSync(log(B), limitedLog(ahead));
const held1 = await pass(B);
t('DS-1127 AC1 a login at a limit with its reset ahead is not probed', calls().length, 0);
t('DS-1127 AC1 the pass is told the limit and its reset', j(held1.limit), j({ type: 'seven_day', resetsAt: ahead }));
t('DS-1127 AC1 and that the probe was held, not failed', `${held1.ok} ${held1.held}`, 'false true');
const { probe } = await import(MOD);
const qProbe = await probe({ dir: USAGE, lockDir: LOCKS, claude: CLAUDE, login: B, env });
t('DS-1127 AC1 desk-q\'s probe holds too', `${qProbe.ran} ${calls().length}`, 'false 0');
// A window of its newest reading at its limit names the reset too.
writeFileSync(log(B), `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { seven_day: { utilization: 1, resetsAt: ahead }, five_hour: { utilization: 0.2, resetsAt: ahead } } } })}\n${OK_LOG}`);
await pass(B);
t('DS-1127 AC1 a reading with a window at its limit until a reset ahead is not probed', calls().length, 0);
writeFileSync(log(B), limitedLog(secs(Date.now() - 60000)));
await pass(B);
t('DS-1127 AC1 once the reset has passed it is probed', calls().length, 1);
// A limit the pass noted for the login (its workers moved to the fallback, so none holds its probe)
// names the reset too, though no probe log or reading of the login does.
const { noteLimit } = await import(MOD);
reset();
noteLimit(B, { type: 'five_hour', resetsAt: ahead }, USAGE);
const noted = await pass(B);
const qNoted = await probe({ dir: USAGE, lockDir: LOCKS, claude: CLAUDE, login: B, env });
t('DS-1127 AC1 a login the pass noted at a limit with its reset ahead is not probed, by a pass or desk-q', `${calls().length} ${noted.held} ${j(noted.limit)} ${qNoted.ran}`, `0 true ${j({ type: 'five_hour', resetsAt: ahead })} false`);
noteLimit(B, { type: 'five_hour', resetsAt: secs(Date.now() - 60000) }, USAGE);
noteLimit(B, { type: 'pace', resetsAt: null }, USAGE);
await pass(B);
t('DS-1127 AC1 a noted limit already past, or with no reset, is not kept, and the noted one holds until its reset', calls().length, 0);
// Several workers paused on the login at different resets, moved one by one: the latest reset is kept.
const noteOf = () => JSON.parse(readFileSync(join(USAGE, 'probe.b.until'), 'utf8')).resetsAt;
noteLimit(B, { type: 'five_hour', resetsAt: ahead - 600 }, USAGE);
t('DS-1127 AC1 a noted reset is not replaced by an earlier one', noteOf(), ahead);
noteLimit(B, { type: 'seven_day', resetsAt: ahead + 86400 }, USAGE);
t('DS-1127 AC1 a later reset replaces it', noteOf(), ahead + 86400);
writeFileSync(join(USAGE, 'probe.b.until'), `${j({ type: 'five_hour', resetsAt: ahead })}\n`);
writeFileSync(join(USAGE, 'probe.b.until'), `${j({ type: 'five_hour', resetsAt: secs(Date.now() - 60000) })}\n`);
await pass(B);
t('DS-1127 AC1 once the noted reset has passed it is probed', calls().length, 1);

// ---- DS-1127 AC2: a login whose probe the API refused is marked signed out, and not probed again
// until a sign-in check finds it signed in, which clears the mark.
const AUTH = join(T, 'auth');
const CLAUDE2 = join(T, 'bin', 'claude2');
writeFileSync(CLAUDE2, `#!/bin/sh
if [ "$1" = auth ]; then echo "{\\"loggedIn\\": $(cat "${AUTH}")}"; exit 0; fi
printf '%s\\n' "\${CLAUDE_CONFIG_DIR-unset}" >> "${CALLS}"
echo '{"type":"system"}'
echo '{"type":"result","is_error":true,"api_error_status":401,"result":"Invalid API key"}'
`);
chmodSync(CLAUDE2, 0o755);
const D = { ...login('d'), dir: join(T, 'home', '.claude-logins/d'), folder: '~/.claude-logins/d' };
mkdirSync(D.dir, { recursive: true });
const pass2 = (l) => new Promise((res) => {
  const c = spawn(process.execPath, ['--input-type=module', '-e', CHILD, JSON.stringify({ dir: USAGE, lockDir: LOCKS, claude: CLAUDE2, login: l, timeoutMs: 10000, pollMs: 100 })], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('exit', () => { try { res(JSON.parse(out)); } catch { res({ error: out }); } });
});
const mark = join(USAGE, 'probe.d.out');
reset();
writeFileSync(AUTH, 'false');
const refused = await pass2(D);
t('DS-1127 AC2 a probe the API refuses marks the login signed out', `${calls().length} ${refused.refused?.status} ${existsSync(mark)}`, '1 401 true');
{
  // DS-812: a real run a Cloudflare block refused, as recorded.
  const { apiRefusal, usageLimit } = await import(pathToFileURL(join(dirname(fileURLToPath(MOD)), 'usage-limit.mjs')).href);
  const log = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'api-refused-403.jsonl'), 'utf8');
  t('DS-812 AC4 a recorded 403 reads as the API refusing the call, not as a usage limit',
    j([apiRefusal(log)?.why, usageLimit(log).last]),
    j(['the Claude API refused the call with HTTP 403 (Failed to authenticate. API Error: 403 Attention Required! | Cloudflare)', null]));
}
stamp(D, Date.now() - 61000);
const out2 = await pass2(D);
t('DS-1127 AC2 a login marked signed out is not probed while a sign-in check finds it signed out', `${calls().length} ${out2.held} ${existsSync(mark)}`, '1 true true');
writeFileSync(AUTH, 'true');
await pass2(D);
t('DS-1127 AC2 once a sign-in check finds it signed in, the mark is cleared and it is probed', `${calls().length}`, '2');
const { noteSignIn } = await import(MOD);
const markWhy = () => (existsSync(mark) ? JSON.parse(readFileSync(mark, 'utf8')).why : null);
noteSignIn(D, { state: 'signed in' }, USAGE);
t('DS-1127 AC2 a sign-in check finding it signed in clears the mark', existsSync(mark), false);
noteSignIn(D, { state: 'signed out', why: 'no credentials' }, USAGE);
t('DS-1127 AC2 one finding it signed out marks it', markWhy(), 'signed out (no credentials)');
noteSignIn(D, { state: 'error', why: 'timed out' }, USAGE);
t('DS-1127 AC2 a check that could not run changes nothing', markWhy(), 'signed out (no credentials)');

// ---- DS-1448: every window a probe's reading carries is kept and printed under its own key: the
// recorded overage window (tests/fixtures/usage-windows-overage.jsonl), with a model's own window and a
// key desk has never seen added to it, as no event here has carried either.
{
  const { readLoginUsage, readingsText } = await import(MOD);
  reset();
  const rec = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'usage-windows-overage.jsonl'), 'utf8').split('\n')[0]);
  const at = secs(Date.now() + 2 * 3600000);
  const u = rec.rate_limit_info.unifiedWindows;
  u.seven_day.resetsAt = u.seven_day_overage_included.resetsAt = at;
  Object.assign(u, { seven_day_opus: { utilization: 0.81, resetsAt: at }, lunar_cycle: { utilization: 0.07, resetsAt: at } });
  writeFileSync(log(B), `${j(rec)}\n${OK_LOG}`);
  const now = Date.now();
  const r = readLoginUsage({ login: B, dir: USAGE, now });
  t('DS-1448 AC1 AC2 AC3 the probe\'s reading keeps the model window, the overage window and the unknown key', j(Object.keys(r.others ?? {})), j(['seven_day_overage_included', 'seven_day_opus', 'lunar_cycle']));
  const when = new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ');
  t('DS-1448 AC1 AC2 AC3 and the readings print each after the two windows, under its own key', readingsText([{ login: B, reading: r }], now),
    `b  no 5-hour window · 7d 50%, resets ${when} UTC · seven_day_overage_included 50%, resets ${when} UTC · seven_day_opus 81%, resets ${when} UTC · lunar_cycle 7%, resets ${when} UTC`);
  delete u.seven_day_overage_included; delete u.seven_day_opus; delete u.lunar_cycle;
  writeFileSync(log(B), `${j(rec)}\n${OK_LOG}`);
  t('DS-1448 AC6 a reading of the 7-day window alone prints as it always did', readingsText([{ login: B, reading: readLoginUsage({ login: B, dir: USAGE, now }) }], now), `b  no 5-hour window · 7d 50%, resets ${when} UTC`);
  // A model-scoped rejection: the limit the pass is told keeps its type, which names the model family.
  writeFileSync(log(B), `${j({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_opus', resetsAt: at } })}\n{"type":"result","is_error":true}\n`);
  const opus = await pass(B);
  t('DS-1448 AC5 a model-scoped limit holds the probe under its own type', `${calls().length} ${j(opus.limit)}`, `0 ${j({ type: 'seven_day_opus', resetsAt: at })}`);
}

// DS-1483: a probe start claude refuses with a multi-line error (an Error line, then stack frames) names
// its first line, the one a refused session start is read by (harvest.mjs startFailure); one line as before.
{
  const { probeNow } = await import(MOD);
  const EIO = 'Error: managed-settings.json: Settings file could not be read: EIO';
  const refusing = (name, lines) => {
    const path = join(T, 'bin', name);
    writeFileSync(path, `#!/bin/sh\n${lines.map((l) => `echo '${l}' >&2`).join('\n')}\nexit 1\n`);
    chmodSync(path, 0o755);
    return path;
  };
  const multi = probeNow({ dir: join(T, 'usage-1483'), claude: refusing('claude-multi', [EIO, '    at loadSettings (/opt/claude/cli.js:1:2)', '    at main (/opt/claude/cli.js:3:4)']), env: { PATH: process.env.PATH } });
  t('DS-1483 AC1 a probe start printing a multi-line error names its first line', multi.why.endsWith(`with no answer: ${EIO}`), true);
  const one = probeNow({ dir: join(T, 'usage-1483'), claude: refusing('claude-one', [EIO]), env: { PATH: process.env.PATH } });
  t('DS-1483 AC2 a probe start printing one line names it as before', one.why.endsWith(`with no answer: ${EIO}`), true);
}

console.log(fails ? `${fails} FAILED` : 'all usage probe shared checks passed');
process.exit(fails ? 1 : 0);
