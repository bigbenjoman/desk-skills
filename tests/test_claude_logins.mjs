// suite: claude logins (every reader of Claude state covers each login: registry, probe, transcripts)
// layer: L2
// A fake claude whose `agents --json`, probe and sign-in answer per CLAUDE_CONFIG_DIR, under a scratch
// HOME with a second login at ~/.claude-logins/b: the registry read across logins and its failure, a
// worker's login from its login file, the maintenance stop, the spawn lookup's CLI, the claim's transcript,
// the check-out's session list, desk-q's probe scheduling, the pass's lift probe and each login's usage
// reading. Nothing reads this computer's logins.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin');
const T = scratch('desk-claude-logins-');
const H = join(T, 'home');
const B = join(H, '.claude-logins', 'b');
mkdirSync(join(H, '.claude'), { recursive: true });
for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_REPO_OVERRIDE', 'DESK_SLUG', 'DESK_STATE', 'DESK_CONFIG', 'DESK_QUEUE', 'DESK_AUTOPILOT_STATE']) delete process.env[k];
Object.assign(process.env, { HOME: H, DESK_CONFIG_ROOT: join(H, '.config', 'desk'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md'),
  DESK_USAGE_DIR: join(T, 'usage'), DESK_LOCK_DIR: join(T, 'locks') });
mkdirSync(process.env.DESK_LOCK_DIR);

// The fake claude: each folder's agents.json is its registry (a `broken` file fails the read), and a
// probe answers ok. Every call is logged with the folder it ran in.
const FB = join(T, 'bin');
const CALLS = join(T, 'calls');
mkdirSync(FB);
writeFileSync(join(FB, 'claude'), `#!/bin/sh
d="\${CLAUDE_CONFIG_DIR:-${H}/.claude}"
printf '%s|%s\\n' "\${CLAUDE_CONFIG_DIR-unset}" "$1" >> "${CALLS}"
case "$1" in
  agents) [ -f "$d/broken" ] && { echo "registry unavailable" >&2; exit 1; }; cat "$d/agents.json" 2>/dev/null || echo '[]' ;;
  -p) echo '{"type":"system"}'; echo '{"type":"result","is_error":false}' ;;
esac
`);
chmodSync(join(FB, 'claude'), 0o755);
process.env.PATH = `${FB}:${process.env.PATH}`;
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n').filter(Boolean) : []);
const resetCalls = () => rmSync(CALLS, { force: true });
const agents = (dir, list) => { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, 'agents.json'), JSON.stringify(list)); };
const subscriptions = (rows) => writeFileSync(process.env.DESK_SUBSCRIPTIONS,
  `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n${rows.map(([n, f, r]) => `| \`claude\` | \`${n}\` | \`${f}\` | \`${r}\` |`).join('\n')}\n`);

const L = await import(join(BIN, 'claude-logins.mjs'));
const E0 = await import(join(BIN, 'desk-env.mjs'));
const P = await import(join(BIN, 'usage-probe.mjs'));
const Q = await import(join(BIN, 'desk-q.mjs'));
const M = await import(join(BIN, 'maintenance.mjs'));
const C = await import(join(BIN, 'claims.mjs'));

// ---- AC14: one login behaves as today
agents(join(H, '.claude'), [{ sessionId: 'S-A', pid: 11 }]);
resetCalls();
const one = L.readRegistry();
t('AC14 one login: one registry read, with no CLAUDE_CONFIG_DIR', calls().join(), 'unset|agents');
t('AC14 one login: its sessions', one.live.map((a) => `${a.sessionId}:${a.pid}`).join(), 'S-A:11');
t('AC14 one login: its one probe is due, on the default login', Q.probesDue([], { now: Date.now() }).map((x) => x.login.name).join(), 'default');
t('AC14 one login: a worker anywhere holds its probe', Q.probesDue([{ rows: [{ k: 'running', t: { key: 'W-0' } }], prs: [], q: {} }], { now: Date.now() }).length, 0);
const usageEvent = () => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
  five_hour: { utilization: 0.1, resetsAt: Math.round(Date.now() / 1000) + 3600 }, seven_day: { utilization: 0.2, resetsAt: Math.round(Date.now() / 1000) + 86400 } } } })}\n`;
const workerLog = join(process.env.DESK_USAGE_DIR, 'logs', 'W-1.log');
mkdirSync(dirname(workerLog), { recursive: true });
writeFileSync(workerLog, usageEvent());
t('AC14 one login: a fresh worker log holds its probe', Q.probesDue([], { now: Date.now() }).length, 0);
rmSync(workerLog);
// One login reached through CLAUDE_CONFIG_DIR: the header reads the log its probe writes.
const solo = { name: 'solo', configDir: join(T, 'solo') };
writeFileSync(P.loginProbeLog(process.env.DESK_USAGE_DIR, solo), usageEvent());
process.env.CLAUDE_CONFIG_DIR = join(T, 'solo');
t('AC14 one login under CLAUDE_CONFIG_DIR: desk-q\'s header reads its own probe\'s log', Q.usageOf([], Date.now()).reading.at != null, true);
// A subscriptions path that cannot be read: desk-q's probe timer carries on, as no login named.
const subsPath = process.env.DESK_SUBSCRIPTIONS;
process.env.DESK_SUBSCRIPTIONS = T;
t('an unreadable subscriptions file: the probe is still due, as no login named', Q.probesDue([], { now: Date.now() }).map((x) => x.login).join(), '');
process.env.DESK_SUBSCRIPTIONS = subsPath;
delete process.env.CLAUDE_CONFIG_DIR;
rmSync(process.env.DESK_USAGE_DIR, { recursive: true, force: true });

// ---- AC1, AC6: a worker on login B is live, and the spawn lookup finds its pid
subscriptions([['default', '~/.claude', 'in rotation'], ['b', '~/.claude-logins/b', 'standby']]);
agents(B, [{ sessionId: 'S-B', pid: 22 }]);
resetCalls();
const two = L.readRegistry();
t('AC1 the registry is read once in each login\'s folder', calls().join(), `unset|agents,${B}|agents`);
t('AC1 a worker on login B is live, tagged with its login', two.live.map((a) => `${a.sessionId}:${a.login}`).join(), 'S-A:default,S-B:b');
const cli = spawnSync('node', [join(BIN, 'claude-logins.mjs'), 'agents'], { encoding: 'utf8' });
t('AC6 the spawn lookup\'s CLI lists login B\'s worker with its pid', JSON.parse(cli.stdout).find((a) => a.sessionId === 'S-B')?.pid, 22);
t('a folder under ~/.claude-logins the file does not list is read too', (() => {
  agents(join(H, '.claude-logins', 'c'), [{ sessionId: 'S-C', pid: 33 }]);
  writeFileSync(join(H, '.claude-logins', 'c', '.credentials.json'), '{}');
  const r = L.readRegistry().live.some((a) => a.sessionId === 'S-C');
  rmSync(join(H, '.claude-logins', 'c'), { recursive: true });
  return r;
})(), true);
t('the caller\'s own CLAUDE_CONFIG_DIR is read too', (() => {
  agents(join(T, 'elsewhere'), [{ sessionId: 'S-E', pid: 44 }]);
  return L.readRegistry({ env: { ...process.env, CLAUDE_CONFIG_DIR: join(T, 'elsewhere') } }).live.some((a) => a.sessionId === 'S-E');
})(), true);
// A login removed from the rules while a worker runs on it: its folder is still read for that worker.
writeFileSync(process.env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| \`claude\` | \`default\` | \`~/.claude\` | \`in rotation\` |\n\n## Removed\n\n| Tool | Name | Folder |\n|---|---|---|\n| \`claude\` | \`b\` | \`~/.claude-logins/b\` |\n`);
t('a removed login\'s worker is still live, tagged with its login', L.readRegistry().live.map((a) => `${a.sessionId}:${a.login}`).join(), 'S-A:default,S-B:b');
t('a removed login\'s transcripts are still read', L.projectsDirs().includes(join(B, 'projects')), true);
t('a removed login is not one desk starts work on', L.probeLogins().some((l) => l.dir === B), false);
subscriptions([['default', '~/.claude', 'in rotation'], ['b', '~/.claude-logins/b', 'standby']]);

// ---- AC2: one login's registry cannot be read
writeFileSync(join(B, 'broken'), '');
const failed = L.readRegistry();
t('AC2 one login failing fails the whole read', `${failed.ok} ${failed.live}`, 'false null');
t('AC2 the failure names the login', /claude login b .*registry unavailable/.test(failed.why), true);
t('AC2 the spawn lookup\'s CLI exits non-zero', spawnSync('node', [join(BIN, 'claude-logins.mjs'), 'agents']).status, 1);
rmSync(join(B, 'broken'));

// ---- AC3, AC5: stopping a worker on login B stops its process
const killed = [];
const marked = [];
M.stopForWindow({ key: 'W-1', session_id: 'S-B' }, { live: L.readRegistry().live, kill: (pid) => killed.push(pid), setQueue: (key, fields) => { marked.push(key, ...fields); return { ok: true }; } });
t('AC5 the maintenance stop kills login B\'s worker', killed.join(), '22');
t('AC5 and marks it to resume', marked.slice(0, 3).join(), 'W-1,state=triaged,resume=maintenance');

// ---- a worker's login, from the file spawn-worker.sh writes beside its settings
const S = join(T, 'state');
mkdirSync(join(S, 'workers'), { recursive: true });
t('a worker with no login file is on the default login', L.workerLoginDir(S, 'W-1'), null);
const event = execFileSync('node', [join(BIN, 'claude-logins.mjs'), 'login-event'], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: B } });
writeFileSync(E0.loginFile(S, 'W-1'), event);
t('spawn-worker\'s login file names login B', L.workerLoginDir(S, 'W-1'), B);
t('and reads back as login B', L.loginOf(L.workerLoginDir(S, 'W-1')).name, 'b');
writeFileSync(E0.loginFile(S, 'W-1'), execFileSync('node', [join(BIN, 'claude-logins.mjs'), 'login-event'], { encoding: 'utf8' }));
t('the default folder\'s login file reads as the default', L.workerLoginDir(S, 'W-1'), null);
// ---- AC13: the lift probe for a hold on login B runs in B's folder and is kept as B's
resetCalls();
const lb = L.loginOf(B);
const p = P.probeNow({ login: lb });
t('AC13 the probe succeeds', p.ok, true);
t('AC13 it runs with login B\'s config folder', calls().join(), `${B}|-p`);
t('AC13 its reading is kept as B\'s', `${existsSync(P.loginProbeLog(process.env.DESK_USAGE_DIR, lb))} ${existsSync(join(process.env.DESK_USAGE_DIR, 'probe.log'))}`, 'true false');
t('AC13 B\'s log is not the default\'s', P.loginProbeLog(process.env.DESK_USAGE_DIR, lb) !== P.probeLog(process.env.DESK_USAGE_DIR), true);
resetCalls();
P.probeNow();
t('AC14 the default probe runs as before, into probe.log', `${calls().join()} ${existsSync(join(process.env.DESK_USAGE_DIR, 'probe.log'))}`, 'unset|-p true');
rmSync(process.env.DESK_USAGE_DIR, { recursive: true, force: true });

// ---- AC11, AC12: desk-q's scheduled probe, per login
// Login B is one a repo is pinned to: its folder signed in to b@example.com, and acme__pin's
// Subscription row naming that account.
const account = (dir, email, json = join(dir, '.claude.json')) => { mkdirSync(dir, { recursive: true }); writeFileSync(json, JSON.stringify({ oauthAccount: { emailAddress: email } })); };
const pin = (slug, value) => {
  const d = join(process.env.DESK_CONFIG_ROOT, 'repos', slug);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'config.md'), `## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Subscription | \`default\` | \`${value}\` |\n`);
};
account(B, 'b@example.com');
pin('acme__pin', 'b@example.com');
const repos = (running) => [{ rows: running.map((key) => ({ k: 'running', t: { key } })), prs: [], stateDir: S, q: {} }];
const now = Date.now();
const due = (r) => Q.probesDue(r, { now }).map((x) => x.login.name).join() || 'none';
t('AC11 no worker running: the default and login B are each due', due(repos([])), 'default,b');
process.env.CLAUDE_CONFIG_DIR = B;
t('a desk-q started on login B probes B as its own, and the default as another login', due(repos([])), 'b,default');
delete process.env.CLAUDE_CONFIG_DIR;
writeFileSync(E0.loginFile(S, 'W-1'), event);
t('AC11 AC12 a worker on login B only: no probe on B, and desk-q\'s own login is due', due(repos(['W-1'])), 'default');
mkdirSync(dirname(workerLog), { recursive: true });
writeFileSync(workerLog, usageEvent());
t('AC11 a fresh worker log is no reading of desk-q\'s own login', due(repos(['W-1'])), 'default');
rmSync(workerLog);
process.env.CLAUDE_CONFIG_DIR = B;
t('AC12 a desk-q on login B with a worker on B: no probe on its own login', due(repos(['W-1'])), 'default');
delete process.env.CLAUDE_CONFIG_DIR;
writeFileSync(P.probeLog(process.env.DESK_USAGE_DIR), usageEvent());
t('AC11 desk-q\'s own login with a fresh probe reading is not due', due(repos(['W-1'])), 'none');
rmSync(P.probeLog(process.env.DESK_USAGE_DIR));
rmSync(E0.loginFile(S, 'W-1'));
t('AC11 a worker on the default only: login B is still probed', due(repos(['W-1'])), 'b');
process.env.CLAUDE_CONFIG_DIR = B;
t('AC11 a desk-q on login B with a worker on the default only: its own login is due', due(repos(['W-1'])), 'b');
delete process.env.CLAUDE_CONFIG_DIR;
writeFileSync(P.loginProbeLog(process.env.DESK_USAGE_DIR, lb), usageEvent());
t('AC11 login B with a fresh reading of its own is not due', due(repos(['W-1'])), 'none');
resetCalls();
const keepAlive = setInterval(() => {}, 100); // the probe's child is unref'd, so nothing else holds the loop while it runs
let scheduled;
await new Promise((res) => { P.probe({ login: lb, claude: join(FB, 'claude'), now: now + 10 * 60000, done: res }).then((r) => { scheduled = r.ran; }); });
clearInterval(keepAlive);
const inUsage = (f) => join(process.env.DESK_USAGE_DIR, f);
t('AC11 the scheduled probe runs with login B\'s config folder', `${scheduled} ${calls().join()}`, `true ${B}|-p`);
t('AC11 its output and start time are kept as B\'s', `${readFileSync(inUsage('probe.b.log'), 'utf8').includes('"type":"result"')} ${existsSync(inUsage('probe.b.at'))} ${existsSync(inUsage('probe.log'))} ${existsSync(inUsage('probe.at'))}`, 'true true false false');

// ---- AC9: an idle claim on login B reads that session's own transcript
const tr = join(B, 'projects', '-repo', 'S-CLAIM.jsonl');
mkdirSync(dirname(tr), { recursive: true });
writeFileSync(tr, '{}\n');
t('AC9 the claimed session\'s transcript is found under login B', C.transcriptOf('S-CLAIM')?.path, tr);
t('AC9 a session with no transcript has none', C.transcriptOf('S-NONE'), null);

// ---- DS-1639: while desk-q holds reads, a transcript is looked for once a refresh, not on every build
const BM = await import(join(BIN, 'build-memo.mjs'));
const late = join(B, 'projects', '-repo', 'S-LATE.jsonl');
BM.holdReads();
try {
  BM.oneBuild(() => C.transcriptOf('S-LATE'));
  writeFileSync(late, '{}\n');
  t('DS-1639 a later build in the same refresh reuses the first look', BM.oneBuild(() => C.transcriptOf('S-LATE')), null);
  t('DS-1639 a change made unheld looks on disk', BM.unheld(() => C.transcriptOf('S-LATE'))?.path, late);
  BM.staleReads();
  t('DS-1639 the next refresh looks again and finds it', BM.oneBuild(() => C.transcriptOf('S-LATE'))?.path, late);
} finally { BM.releaseReads(); rmSync(late, { force: true }); }

// ---- AC10: /desk-checkout lists sessions from both logins
const def = join(H, '.claude', 'projects', '-repo', 'S-DEF.jsonl');
mkdirSync(dirname(def), { recursive: true });
writeFileSync(def, '{}\n');
const py = spawnSync('python3', ['-I', '-c', `import sys; sys.dont_write_bytecode = True; sys.path.insert(0, ${JSON.stringify(join(ROOT, 'skills', 'desk-checkout', 'scripts'))})
import claude_activity as a, os
from datetime import datetime, timedelta
print(sorted(os.path.basename(f) for f in a.find_files(datetime.now() - timedelta(days=1))))`], { encoding: 'utf8', env: process.env });
t('AC10 both logins\' sessions are listed', py.stdout.trim(), "['S-CLAIM.jsonl', 'S-DEF.jsonl']");

// ---- usage readings per login: worker logs and probes on two logins, under a repo's state directory
rmSync(process.env.DESK_USAGE_DIR, { recursive: true, force: true });
mkdirSync(process.env.DESK_USAGE_DIR);
const U = join(H, '.desk-autopilot', 'acme__x');
mkdirSync(join(U, 'logs'), { recursive: true });
mkdirSync(join(U, 'workers'));
const inHours = (h) => Math.round(Date.now() / 1000) + h * 3600;
const reading = (five, seven) => `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: {
  ...(five == null ? {} : { five_hour: { utilization: five, resetsAt: inHours(2) } }), seven_day: { utilization: seven, resetsAt: inHours(48) } } } })}\n`;
const written = (path, text, ago) => { writeFileSync(path, text); const at = (Date.now() - ago) / 1000; utimesSync(path, at, at); };
const uLog = (name) => join(U, 'logs', name);
const onB = (key) => writeFileSync(E0.loginFile(U, key), event);
const nowU = Date.now();
const lDefault = L.loginOf(null);
const lBoth = () => [lDefault, lb].map((login) => P.readUsage({ login, now: nowU }).seven_day?.utilization ?? 'none').join();

written(uLog('A-1.log'), reading(0.1, 0.2), 60000);
written(uLog('B-1.log'), reading(0.3, 0.4), 1000);
onB('B-1');
t('AC1 each login reads its own worker\'s log, whichever is newest', lBoth(), '0.2,0.4');
written(P.loginProbeLog(process.env.DESK_USAGE_DIR, lb), reading(0.5, 0.6), 0);
t('AC1 a login\'s probe is read as that login\'s alone', lBoth(), '0.2,0.6');
written(P.probeLog(process.env.DESK_USAGE_DIR), reading(0.7, 0.8), 0);
t('AC1 and the default\'s as the default\'s', lBoth(), '0.8,0.6');
// /desk-admit's triage pool paces on the coding subscription, even if the shell uses Claude B.
written(P.probeLog(process.env.DESK_USAGE_DIR), reading(0.1, 0.2), 0);
written(P.loginProbeLog(process.env.DESK_USAGE_DIR, lb), reading(0.1, 0.99), 0);
const paceConfig = join(T, 'pace-config.md');
writeFileSync(paceConfig, '## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Usage pacing headroom (points) | `5` | `5` |\n');
const triagePool = (dir) => spawnSync(process.execPath, ['--input-type=module', '-e',
  `import { triageConcurrency } from ${JSON.stringify(join(BIN, 'intake.mjs'))}; console.log(triageConcurrency({ raw: '3', machine: 4, avail: () => 99, gate: () => ({ start: 0 }) }).k);`],
{ encoding: 'utf8', env: { ...process.env, DESK_CONFIG: paceConfig, ...(dir ? { CLAUDE_CONFIG_DIR: dir } : {}) } }).stdout.trim();
const priorSubs = readFileSync(process.env.DESK_SUBSCRIPTIONS, 'utf8');
const codexSessions = join(H, '.codex', 'sessions');
mkdirSync(codexSessions, { recursive: true });
writeFileSync(process.env.DESK_SUBSCRIPTIONS, priorSubs + '| codex | default | ~/.codex | default |\n\n## Coding\n\n| Coding default |\n|---|\n| codex default |\n');
const codexPace = (used) => writeFileSync(join(codexSessions, 'rollout-pace.jsonl'), JSON.stringify({
  timestamp: new Date().toISOString(), type: 'event_msg', payload: { type: 'token_count',
    rate_limits: { primary: { used_percent: used, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 86400 } } },
}) + '\n');
codexPace(20);
t('DS-1864 a triage pool follows its Codex coding default even when Claude B is ahead of pace', `${triagePool(B)} ${triagePool(null)}`, '3 3');
codexPace(99);
t('DS-1864 the Codex coding default ahead of pace reduces both pools to 1', `${triagePool(B)} ${triagePool(null)}`, '1 1');
writeFileSync(process.env.DESK_SUBSCRIPTIONS, priorSubs);
rmSync(join(H, '.codex'), { recursive: true });
rmSync(P.probeLog(process.env.DESK_USAGE_DIR));
rmSync(P.loginProbeLog(process.env.DESK_USAGE_DIR, lb));

// A round moved aside stays the login it ran on, when the next round starts on another.
const E = await import(join(BIN, 'desk-env.mjs'));
process.env.DESK_AUTOPILOT_STATE = U;
written(uLog('R-1.log'), reading(0.15, 0.55), 0);
onB('R-1');
E.rotateRound('R-1');
delete process.env.DESK_AUTOPILOT_STATE;
t('the round\'s log is moved aside and the login file stays for the pass', `${existsSync(uLog('R-1.log.round1.gz'))} ${L.workerLoginDir(U, 'R-1') === B}`, 'true true');
writeFileSync(E0.loginFile(U, 'R-1'), '{"login":"default","config_dir":null}\n');
t('AC1 a round on login B is B\'s after the next round starts on the default', lBoth(), '0.2,0.55');
t('a round with no login file of its own is its worker\'s latest login', L.logLoginDir(U, 'B-1.log.round7.gz'), B);
rmSync(uLog('R-1.log.round1.gz'));

// AC5: desk-q's usage line, with login B's reading the newest.
const seen = Q.usageOf([], nowU);
t('AC5 desk-q\'s line shows the default login\'s reading', Q.usageLine(seen, { now: nowU }).segs.map((s) => s[0]).join('').includes(' 20%'), true);
t('AC5 and not login B\'s', Q.usageLine(seen, { now: nowU }).segs.map((s) => s[0]).join('').includes(' 40%'), false);
process.env.CLAUDE_CONFIG_DIR = B;
t('AC5 a desk-q started on login B still shows the default login\'s', Q.usageOf([], nowU).reading.seven_day.utilization, 0.2);
delete process.env.CLAUDE_CONFIG_DIR;

// AC2, AC3, AC4: the printed readings.
const lines = (rows) => P.readingsText(rows, nowU).split('\n');
const printed = spawnSync('node', [join(BIN, 'usage-probe.mjs'), 'readings'], { encoding: 'utf8' });
t('AC3 each login is listed by name with both windows and their resets', /^default {2}5h 10%, resets \S+ \S+ UTC · 7d 20%, resets \S+ \S+ UTC\nb {8}5h 30%, resets \S+ \S+ UTC · 7d 40%, resets \S+ \S+ UTC\n$/.test(printed.stdout), true);
written(uLog('B-1.log'), reading(0.3, 0.4), 7 * 3600 * 1000);
t('AC2 a login with no reading in six hours reads as no reading', P.readUsage({ login: lb, now: nowU }).at, null);
t('AC2 and never the other login\'s figure, or zero', lines(P.usageByLogin({ now: nowU }))[1], 'b        no reading');
written(uLog('B-1.log'), reading(null, 0.4), 0);
t('AC4 a login with no 5-hour window is reported as having none', P.readUsage({ login: lb, now: nowU }).none.join(), 'five_hour');
t('AC4 and printed so', /^b {8}no 5-hour window · 7d 40%, resets /.test(lines(P.usageByLogin({ now: nowU }))[1]), true);
t('AC4 the other login keeps its 5-hour window', P.readUsage({ login: lDefault, now: nowU }).five_hour?.utilization, 0.1);
written(uLog('B-1.log'), JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.3, resetsAt: inHours(-1) }, seven_day: { utilization: 0.4, resetsAt: inHours(48) } } } }), 0);
t('a window past its reset reads 0%', /^b {8}5h 0%, reset /.test(lines(P.usageByLogin({ now: nowU }))[1]), true);

// Which login a desk-q on login B draws, by what the subscriptions file says of the default.
const startedOn = (dir, read) => { process.env.CLAUDE_CONFIG_DIR = dir; const r = read(); delete process.env.CLAUDE_CONFIG_DIR; return r; };
const lineOn = (dir) => startedOn(dir, () => Q.usageOf([], nowU).reading.seven_day?.utilization);
subscriptions([['default', '~/.claude', 'off'], ['b', '~/.claude-logins/b', 'in rotation']]);
t('AC6 a file leaving B the one login in use: a desk-q on B shows B\'s', lineOn(B), 0.4);
subscriptions([['b', '~/.claude-logins/b', 'in rotation']]);
t('AC6 a file listing only B: a desk-q on B shows B\'s', lineOn(B), 0.4);
subscriptions([]);
t('AC5 a file with no Claude rows, with a folder for login B: a desk-q on B shows the default login\'s', lineOn(B), 0.2);
rmSync(process.env.DESK_SUBSCRIPTIONS);
t('AC5 no file, with a folder for login B: a desk-q on B shows the default login\'s', lineOn(B), 0.2);
t('AC5 and a desk-q on a folder outside the logins folder shows it too', lineOn(join(T, 'elsewhere')), 0.2);
t('AC5 and the default its line shows is probed', startedOn(B, () => Q.probesDue([], { now: nowU }).map((x) => x.login.name).join()), 'b,default');
// desk-ui's server, started with no CLAUDE_CONFIG_DIR, never probes a folder with no rule, so a desk-q on
// it keeps probing that folder itself while the server's heartbeat is fresh.
const serverSkips = (dir) => startedOn(dir, () => Q.probesDue([], { now: nowU }).filter((p) => !Q.serverProbesLogin(p.login)).map((p) => `${p.login.name}:${p.login.source}`).join());
t('no file, a desk-q on login B under the logins folder: the server leaves B\'s probe to it', serverSkips(B), 'b:found');
t('and a desk-q on a folder outside the logins folder: the server leaves that one to it too', startedOn(join(T, 'elsewhere'), () => Q.serverProbesLogin(L.loginOf(join(T, 'elsewhere')))), false);
subscriptions([['default', '~/.claude', 'off'], ['b', '~/.claude-logins/b', 'in rotation']]);
t('a desk-q on a default set off never probes it, beside a login in rotation', Q.probesDue([], { now: nowU }).map((x) => x.login.name).join(), 'b');
t('and B in rotation is the server\'s to probe, so a desk-q on B leaves it to the server', serverSkips(B), '');
subscriptions([['default', '~/.claude', 'off'], ['b', '~/.claude-logins/b', 'off']]);
t('a desk-q on a default set off never probes it, with no other login in use', Q.probesDue([], { now: nowU + 86400000 }).length, 0);
subscriptions([['default', '~/.claude', 'in rotation'], ['b', '~/.claude-logins/b', 'off']]);
t('and with the default in rotation, its one probe is due a day on', Q.probesDue([], { now: nowU + 86400000 }).map((x) => x.login.name).join(), 'default');
subscriptions([['default', '~/.claude', 'unused'], ['b', '~/.claude-logins/b', 'default']]);
t('a file saying default and unused: both logins are ones desk may use', L.probeLogins().map((l) => `${l.name}:${l.rule}`).join(), 'default:standby,b:in rotation');
t('and with no worker running, desk-q probes the default, not the unused login no repo is pinned to', Q.probesDue([], { now: nowU }).map((x) => `${x.login.name}:${x.login.rule}`).sort().join(), 'b:in rotation');

// AC1, AC2: the default, a login a repo is pinned to and an unused one, none with a worker running or a
// fresh reading: only the default and the pinned login are probed, until a repo is pinned to the third.
const day = (r) => Q.probesDue(r, { now: nowU + 86400000 }).map((x) => x.login.name).sort().join() || 'none';
account(join(H, '.claude-logins', 'c'), 'c@example.com');
subscriptions([['default', '~/.claude', 'default'], ['b', '~/.claude-logins/b', 'unused'], ['c', '~/.claude-logins/c', 'unused']]);
t('AC1 the scheduled probe covers the default and the pinned login, not the unused one', day([]), 'b,default');
pin('acme__pin2', 'C@example.com');
t('AC2 a repo just pinned to the unused login: the next probe covers it', day([]), 'b,c,default');
rmSync(join(process.env.DESK_CONFIG_ROOT, 'repos', 'acme__pin2'), { recursive: true });
pin('acme__pin', 'default');
t('a login no repo is pinned to any longer is not probed', day([]), 'default');
writeFileSync(E0.loginFile(S, 'W-2'), JSON.stringify({ login: 'c', config_dir: join(H, '.claude-logins', 'c') }));
t('a worker on a login no repo is pinned to does not hold the default\'s probe', day(repos(['W-2'])), 'default');
rmSync(E0.loginFile(S, 'W-2'));

// AC6: one login. Every worker log is its, with no login file, and the line is the one it always was.
rmSync(join(H, '.claude-logins'), { recursive: true });
rmSync(E0.loginFile(U, 'B-1'));
t('AC6 one login: every worker log reads as its own', lines(P.usageByLogin({ now: nowU })).length, 1);
t('AC6 one login: the newest log wins, as it always did', Q.usageOf([], nowU).reading.seven_day.utilization, 0.4);

// ---- DS-531: with accounts pinned, ~/.claude is never probed, and its workers are still read
agents(B, [{ sessionId: 'S-B', pid: 22 }]);
writeFileSync(process.env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| `claude` | `b` | `~/.claude-logins/b` | `b@example.com` | `in rotation` |\n');
resetCalls();
const pinnedLive = L.readRegistry();
t('DS-531 AC8 the registry still reads ~/.claude with accounts pinned', calls().includes('unset|agents'), true);
t('DS-531 AC8 so a worker still running there is live', pinnedLive.live.map((a) => `${a.sessionId}:${a.login}`).join(), 'S-A:default,S-B:b');
t('DS-531 AC7 probeLogins leaves out ~/.claude', L.probeLogins().map((l) => l.name).join(), 'b');
t('DS-531 AC7 desk-q probes each account folder and never ~/.claude', Q.probesDue([], { now: nowU + 86400000 }).map((x) => x.login.name).join(), 'b');
t('DS-531 AC7 nor with no account in use', (() => {
  writeFileSync(process.env.DESK_SUBSCRIPTIONS, '| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| `claude` | `b` | `~/.claude-logins/b` | `b@example.com` | `off` |\n');
  return Q.probesDue([], { now: nowU + 86400000 }).length;
})(), 0);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all checks passed');
process.exit(fails ? 1 : 0);
