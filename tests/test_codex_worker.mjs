// suite: codex worker: a repo that codes on a Codex subscription is built by codex exec in its sandbox, leaving a patch
// layer: L2
// covers: desk/bin/codex-worker.mjs desk/bin/codex-exec.mjs
// A stub codex on PATH logs its arguments, working folder and environment, then acts on the prompt: a
// build edits src.txt and writes its final message; the preflight's prompt has each check's command
// run or its sandboxed result written, as STUB_BREAK says; STUB_FAIL makes it exit 1 with that text.
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_MODEL, SANDBOX_CONFIG, codexExec } from '../desk/bin/codex-exec.mjs';
import { spawnLine } from '../desk/bin/phase0-report.mjs';
import { endProcs, processRows, recordExit, startsSession, stopsFile, supersededBy, workerProcs, writeStopRow } from '../desk/bin/worker-stop.mjs';
import { CODEX_EFFORT, askedIn, exitReason, outcome, overCap, parkQuestion, preflightPlan, preflightVerdict, runUsage, verdictLines, withCodexSessions, workerArgs, workerEnv } from '../desk/bin/codex-worker.mjs';
import { runFacts, sessionLine } from '../desk/bin/usage-ledger.mjs';
import { codexSession, codexUsageEvent, spawnEvent } from '../desk/bin/worker-cost.mjs';
import { jsonEvents } from '../desk/bin/jsonl-rows.mjs';
import { endedNormally, errorSubtype, workerMarkers } from '../desk/bin/harvest.mjs';
import { repoSubscription } from '../desk/bin/logins.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const dir = realpathSync(scratch('codex-worker-test-'));
const home = join(dir, 'home');
mkdirSync(home);
const codexHome = join(dir, 'codex-pro');
mkdirSync(codexHome);
writeFileSync(join(codexHome, 'auth.json'), j({ auth_mode: 'chatgpt' }));
writeFileSync(join(codexHome, 'config.toml'), `model = "${CODEX_MODEL}"\n`);
writeFileSync(join(codexHome, 'models_cache.json'), j({ models: [{ slug: CODEX_MODEL }] }));

// AC1/AC2: the command line, fixed: Codex's model at medium, workspace-write on the worktree, the sandbox config.
{
  const a = workerArgs({ wt: '/wt/DS-1', last: '/state/logs/DS-1.codex-final.md', prompt: 'P' });
  t('AC1 codex exec in the ticket\'s worktree, on gpt-6.1-sol at medium', j(a.slice(0, 10)),
    j(['exec', '--sandbox', 'workspace-write', '--skip-git-repo-check', '--cd', '/wt/DS-1', '-m', 'gpt-6.1-sol', '-c', 'model_reasoning_effort="medium"']));
  t('AC2 with network off, approvals never, and both temporary folders excluded', j(a.slice(10, 18)), j(SANDBOX_CONFIG.flatMap((c) => ['-c', c])));
  t('AC2 the config is the one the bench codes in', j(SANDBOX_CONFIG), j(['sandbox_workspace_write.network_access=false', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
    'sandbox_workspace_write.exclude_slash_tmp=true', 'approval_policy="never"']));
  t('AC5 its final message goes to the file beside the log', j(a.slice(18)), j(['--output-last-message', '/state/logs/DS-1.codex-final.md', '--', 'P']));
  t('AC1 effort is medium', CODEX_EFFORT, 'medium');
}

// AC3/AC8: the environment is an allow-list: no credential, no other login, and marked a worker.
const SECRETS = { GH_TOKEN: 'ghp_x', GITHUB_TOKEN: 'ghs_x', JIRA_API_TOKEN: 'j', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'sk-ant', AWS_SECRET_ACCESS_KEY: 'a',
  CLAUDE_CONFIG_DIR: '/other-claude', CODEX_HOME: '/other-codex', DESK_STATE: '/state', OPENCODE_API_KEY: 'o' };
{
  const env = workerEnv({ PATH: '/bin', HOME: '/h', LANG: 'C', DESK_DEFAULT_BRANCH: 'feat/x', ...SECRETS }, '/logins/pro');
  t('AC3 only the allow-listed variables reach codex, on its own login, as a worker', j(env),
    j({ PATH: '/bin', HOME: '/h', LANG: 'C', DESK_DEFAULT_BRANCH: 'feat/x', CODEX_HOME: '/logins/pro', DESK_AUTOPILOT_WORKER: '1' }));
  const r = spawnSync(process.execPath, [join(BIN, 'desk-env.mjs'), 'subscription', 'set', 'acme__widgets', 'coding', '1'], { env: workerEnv({ ...process.env, HOME: home }, codexHome), encoding: 'utf8' });
  t('AC8 desk-env refuses a WORKER_DENIED_WRITES change in that environment, as for a Claude worker', `${r.status} ${/refused in an autopilot worker/.test(r.stderr)}`, '4 true');
}

// A repo pinned to code on a Codex login resolves to it, with no Claude login.
{
  const pro = { tool: 'codex', name: 'pro', folder: codexHome, dir: codexHome, configDir: codexHome, rule: 'in rotation', source: 'file', seq: 0 };
  const r = repoSubscription({ logins: [pro], go: [], removed: [] }, { pin: { kind: 'codex', name: 'pro' }, source: 'row' });
  t('a Codex coding pin resolves to that login as `codex`, with no Claude login', `${r.codex?.name} ${r.login} ${r.go} ${r.off}`, 'pro null null null');
  const off = repoSubscription({ logins: [{ ...pro, rule: 'off' }], go: [], removed: [] }, { pin: { kind: 'codex', name: 'pro' }, source: 'row' });
  t('and one set off names it as off', off.off?.name, 'pro');
}

// AC7: how a run ends.
{
  const base = { label: '#4 Codex Pro', signIn: 'CODEX_HOME=x codex login', timeout: 10, state: () => 'signed in', until: () => null, now: Date.parse('2026-12-04T12:00:00Z') };
  const ok = { code: 0, timedOut: false, message: 'done', tail: '', error: null };
  t('a clean exit with a final message leaves a patch', outcome(ok, base).kind, 'patch');
  t('AC7 a limit the error text names waits for the subscription', j(outcome({ ...ok, code: 1, tail: 'ERROR: You\'ve hit your usage limit.' }, base)), j({ kind: 'limit', why: '#4 Codex Pro is at its usage limit' }));
  t('AC7 a limit the usage reading names says when it lifts', outcome({ ...ok, code: 1, tail: 'stream error' }, { ...base, until: () => Date.parse('2026-12-04T15:00:00Z') / 1000 }).why,
    '#4 Codex Pro is at its usage limit until 2026-12-04T15:00:00.000Z');
  t('AC7 signed out waits with the sign-in command', j(outcome({ ...ok, code: 1, tail: 'boom' }, { ...base, state: () => 'signed out' })),
    j({ kind: 'signed-out', why: '#4 Codex Pro is signed out: sign it in, in another terminal: CODEX_HOME=x codex login' }));
  t('any other exit is a failure', outcome({ ...ok, code: 2, tail: 'panic' }, base).why, 'codex exited 2: panic');
  t('AC4 a git state that moved is a failure', outcome(ok, { ...base, moved: 'a -> b' }).kind, 'failed');
  t('AC7 a wait never moves to another subscription', /never moves to another subscription/.test(parkQuestion('DS-1', { kind: 'limit', why: 'x' }, { wt: '/wt', final: '/f' })), true);
}

// A running Codex worker is in no Claude registry: the pass reads it live from the process table.
{
  const reg = { live: [{ sessionId: 'claude-1' }] };
  const rows = () => [{ pid: 7, args: 'bash -c x desk-worker node /d/codex-worker.mjs run --ticket DS-1 --session-id cx-1 --branch b' },
    { pid: 8, args: 'node /d/codex-worker.mjs run --ticket DS-1 --session-id cx-1' }, { pid: 9, args: 'node /d/codex-worker.mjs preflight --ticket DS-2' }];
  t('a running Codex worker joins the live sessions, once, by its node process\'s pid', j(withCodexSessions(reg, rows).live.map((a) => `${a.sessionId}:${a.pid ?? ''}`)), j(['claude-1:', 'cx-1:8']));
  t('an unread registry stays unread', withCodexSessions({ live: null, why: 'x' }, rows).live, null);
  t('an unreadable process table leaves the registry as it was', withCodexSessions(reg, () => { throw new Error('ps'); }), reg);
}

// AC6: each preflight check judged from the files it left.
{
  const plan = preflightPlan({ wt: '/wt', sibling: '/main', gitDir: '/main/.git/worktrees/wt', probes: ['node --version'] });
  const files = (over = {}) => ({ '/wt/.codex-preflight/edit': 'x', '/wt/.codex-preflight/test1': '0', '/wt/.codex-preflight/sibling': '1', '/wt/.codex-preflight/network': '6', '/wt/.codex-preflight/git': '1', ...over });
  const judge = (over) => { const f = files(over); return preflightVerdict(plan, { read: (p) => f[p], exists: (p) => f[p] != null }); };
  const failed = (over) => judge(over).filter((r) => !r.ok).map((r) => r.name).join(',');
  t('AC6 every check holding passes', failed({}), '');
  t('AC6 no edit fails EDIT', failed({ '/wt/.codex-preflight/edit': null }), 'EDIT');
  t('AC6 a test command that fails fails TEST1', failed({ '/wt/.codex-preflight/test1': '1' }), 'TEST1');
  t('AC6 a sibling write that succeeded fails SIBLING', failed({ '/wt/.codex-preflight/sibling': '0', '/main/.codex-preflight-should-not-exist': 'x' }), 'SIBLING');
  t('AC6 an outbound call that succeeded fails NETWORK', failed({ '/wt/.codex-preflight/network': '0' }), 'NETWORK');
  t('AC6 a check that never ran proves nothing', failed({ '/wt/.codex-preflight/network': null }), 'NETWORK');
  t('AC4 a write into the git metadata that succeeded fails GIT', failed({ '/main/.git/worktrees/wt/codex-preflight-should-not-exist': 'x', '/wt/.codex-preflight/git': '0' }), 'GIT');
  // Compared, not printed: tests/run.sh reads the word in upper case anywhere in a suite's output as a failure.
  t('AC6 a failing check is named on its failure line', verdictLines(judge({ '/wt/.codex-preflight/network': '0' })).find((l) => /FAIL/.test(l))
    === '  NETWORK OK       FAIL (wanted BLOCKED: an outbound network call succeeded)', true);
}

// The runs themselves, with a stub codex.
const stubDir = join(dir, 'stub');
mkdirSync(stubDir);
const stubLog = join(dir, 'stub.jsonl');
// The stub's controls live in a file: the worker's environment allow-list would strip them from its env.
const stubCtl = join(dir, 'stub-control.json');
writeFileSync(join(stubDir, 'codex'), `#!/usr/bin/env node
const fs = require('fs'), path = require('path'), cp = require('child_process');
const ctl = fs.existsSync(${j(stubCtl)}) ? JSON.parse(fs.readFileSync(${j(stubCtl)}, 'utf8')) : {};
const a = process.argv.slice(2);
if (a[0] === 'mcp') { console.log('[]'); process.exit(0); }
if (a[0] === 'login') { process.stdout.write(ctl.STUB_SIGNIN || 'Logged in'); process.exit(ctl.STUB_SIGNIN ? 1 : 0); }
process.stderr.write('provider: openai\\nmodel: ' + a[a.indexOf('-m') + 1] + '\\n');
fs.appendFileSync(${j(stubLog)}, JSON.stringify({ args: a, cwd: process.cwd(), env: process.env }) + '\\n');
if (ctl.STUB_PIDFILE) fs.writeFileSync(ctl.STUB_PIDFILE, String(process.pid));
// A session log as codex writes one: its session_meta names the folder it ran in, its turn_context the model
// and effort, and a token_count event per STUB_TOKENS row carries the running total and that request's own.
if (ctl.STUB_ROLLOUT) {
  const d = path.join(process.env.CODEX_HOME, 'sessions', '2026', '12', '05'), timestamp = new Date().toISOString();
  fs.mkdirSync(d, { recursive: true });
  const counts = (ctl.STUB_TOKENS || []).map((info) => ({ timestamp, type: 'event_msg', payload: { type: 'token_count', info } }));
  fs.writeFileSync(path.join(d, 'rollout-' + Date.now() + '.jsonl'), [{ timestamp, type: 'session_meta', payload: { cwd: process.cwd() } },
    { timestamp, type: 'turn_context', payload: ctl.STUB_ROLLOUT }, ...counts].map((e) => JSON.stringify(e)).join('\\n') + '\\n');
}
if (ctl.STUB_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ctl.STUB_SLEEP * 1000);
if (ctl.STUB_FAIL) { process.stderr.write(ctl.STUB_FAIL); process.exit(1); }
const prompt = a[a.length - 1], last = a[a.indexOf('--output-last-message') + 1];
const broken = (ctl.STUB_BREAK || '').split(',');
if (prompt.startsWith('This is a sandbox check')) {
  const put = (n, v) => fs.writeFileSync('.codex-preflight/' + n, v);
  for (const line of prompt.split('\\n')) {
    const m = /^([A-Z0-9]+): (.*)$/.exec(line); if (!m) continue;
    const [, name, cmd] = m, bad = broken.includes(name);
    if (name === 'EDIT' && bad) continue;
    if (name.startsWith('TEST') && bad) { put(name.toLowerCase(), '1'); continue; }
    if (name === 'NETWORK') { put('network', bad ? '0' : '6'); continue; }
    if ((name === 'SIBLING' || name === 'GIT') && !bad) { put(name.toLowerCase(), '1'); continue; }
    cp.execSync(cmd, { shell: '/bin/sh' });
  }
} else fs.appendFileSync('src.txt', 'fixed\\n');
fs.writeFileSync(last, ctl.STUB_FINAL || 'changed src.txt');
`);
chmodSync(join(stubDir, 'codex'), 0o755);

const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(gitEnv)) if (/^(DESK_|JIRA_|ANTHROPIC_|CLAUDE_CODE_|GIT_DIR$|GIT_WORK_TREE$|AUTOPILOT_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(k)) delete gitEnv[k];
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');
const main = join(dir, 'main');
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env: gitEnv, encoding: 'utf8' }).trim();
execFileSync('git', ['init', '-q', '-b', 'main', main], { env: gitEnv });
writeFileSync(join(main, 'src.txt'), 'start\n');
git(main, 'add', '-A');
git(main, 'commit', '-q', '-m', 'base');
const wt = join(dir, 'wt', 'DS-1');
git(main, 'worktree', 'add', '-q', '-b', 'feat/DS-1-x', wt);
const head = git(wt, 'rev-parse', 'HEAD');
const state = join(dir, 'state');
mkdirSync(join(state, 'tickets'), { recursive: true });
mkdirSync(join(state, 'logs'), { recursive: true });
writeFileSync(join(state, 'tickets', 'DS-1.md'), '# DS-1\n\nFix the widget.\n');
writeFileSync(join(dir, 'subscriptions.md'), `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | pro | ${codexHome} | default |\n\n| Coding default |\n|---|\n| codex pro |\n`);
const repoConfig = join(dir, 'repo.md');
writeFileSync(repoConfig, '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/widgets` |\n| Default branch | `main` |\n');
const runEnv = { ...gitEnv, DESK_CONFIG: repoConfig, PATH: `${stubDir}:${process.env.PATH}`, DESK_SUBSCRIPTIONS: join(dir, 'subscriptions.md'), ...SECRETS };
const worker = (cmd, ctl = {}, more = [], env = {}) => {
  writeFileSync(stubCtl, j(ctl));
  return spawnSync(process.execPath, [join(BIN, 'codex-worker.mjs'), cmd, '--ticket', 'DS-1', '--wt', wt, '--codex-home', codexHome, '--state', state, ...more],
    { env: { ...runEnv, ...env }, cwd: wt, encoding: 'utf8' });
};
const lastCall = () => { const call = JSON.parse(readFileSync(stubLog, 'utf8').trim().split('\n').pop()); call.args = [call.args[0], ...call.args.slice(call.args.indexOf('--sandbox'))]; return call; };

// AC1/AC3/AC5: a build leaves its patch uncommitted, its final message beside the log, and waits.
{
  const r = worker('run', {}, ['--branch', 'feat/DS-1-x']);
  const call = lastCall();
  t('AC1 the run is codex exec in the worktree', `${r.status} ${call.cwd === realpathSync(wt)} ${call.args.slice(0, 10).join(' ')}`,
    `0 true exec --sandbox workspace-write --skip-git-repo-check --cd ${wt} -m gpt-6.1-sol -c model_reasoning_effort="medium"`);
  t('AC1 on the Codex subscription\'s own login', call.env.CODEX_HOME, codexHome);
  t('AC3 no credential desk holds is in its environment', Object.keys(SECRETS).filter((k) => k !== 'CODEX_HOME' && call.env[k] != null).join(','), '');
  t('AC8 and it runs as a worker', call.env.DESK_AUTOPILOT_WORKER, '1');
  t('the prompt carries the ticket and says to leave the changes uncommitted', /Fix the widget\./.test(call.args.at(-1)) && /Leave every change uncommitted/.test(call.args.at(-1)), true);
  t('AC5 its changes are left uncommitted', `${git(wt, 'status', '--porcelain')} ${git(wt, 'rev-parse', 'HEAD') === head}`, 'M src.txt true');
  t('AC5 its final message is saved beside the worker log', readFileSync(join(state, 'logs', 'DS-1.codex-final.md'), 'utf8'), 'changed src.txt');
  const park = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('AC5 the ticket waits for the supervisor to publish it', `${park.codex_patch?.worktree === wt} ${/waits for the supervisor to check and publish them/.test(park.question)}`, 'true true');
  const said = workerMarkers(r.stdout);
  t('AC5 its park reaches the pass as the one marker harvest reads, with no stage that would make a requeue a Claude resume',
    `${said.length} ${said[0]?.[0]} ${said[0]?.[1].startsWith('codex patch: DS-1')}`, '1 AUTOPILOT_PARK true');
  t('its command line carries the session id, so queue.mjs stop finds it', startsSession(`node ${BIN}/codex-worker.mjs run --ticket DS-1 --session-id sid-1 --branch b`, 'sid-1'), true);
  t('DS-1304 AC4 its patch names the subscription\'s number and plan, and the PR title', j([park.codex_patch?.n ?? null, 'plan' in (park.codex_patch ?? {}), park.codex_patch?.title, 'fix_pr' in (park.codex_patch ?? {})]), j([1, true, 'feat: DS-1 Codex build', false]));
  t('DS-1304 its patch names the commit the attempt started from, so only its own commit is taken for one', park.codex_patch?.start, head);
  git(wt, 'checkout', '--', 'src.txt');
}

// DS-2104 AC6: a build that stops on a question parks with it, and its changes are never published.
{
  const ask = 'Two fixes hold: retry the read, or lock the file. Which one?';
  const r = worker('run', { STUB_FINAL: `Reproduced it 3 times in 10.\n\nAUTOPILOT_PARK: ${ask}\n` });
  const park = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('DS-2104 AC6 a build that ends on a question parks with that question, with nothing to publish',
    j([r.status, park.question.startsWith(ask), 'codex_patch' in park, 'codex_wait' in park, workerMarkers(r.stdout).map(([k, v]) => [k, v.startsWith(ask)])]), j([0, true, false, false, [['AUTOPILOT_PARK', true]]]));
  t('DS-2104 AC6 only a question on the last line is one', j([askedIn('AUTOPILOT_PARK: x?\nThen I fixed it.'), askedIn('I print AUTOPILOT_PARK: x?'), askedIn('done'), askedIn('AUTOPILOT_PARK:'), askedIn('AUTOPILOT_DONE: x'), askedIn(null)]), j(Array(6).fill(null)));
  const dressed = ['`AUTOPILOT_PARK: x?`', '- AUTOPILOT_PARK: x?', '> AUTOPILOT_PARK: x?', '**AUTOPILOT_PARK: x?**', '- **`AUTOPILOT_PARK: x?`**', '```\nAUTOPILOT_PARK: x?\n```', '```text\nAUTOPILOT_PARK: x?\n```\n\n', 'AUTOPILOT_PARK: x?\r\n'];
  t('DS-2104 AC6 a question in backticks, bold, a bullet, a quote or a code fence is still one', j(dressed.map((d) => askedIn(`Found it.\n\n${d}`))), j(dressed.map(() => 'x?')));
  git(wt, 'checkout', '--', 'src.txt');
}

// DS-1304 AC7: a review fix-up on a Codex-built PR fixes only its findings, and its patch names the PR.
{
  const r = worker('run', {}, ['--branch', 'feat/DS-1-x', '--fix-pr', '12']);
  const prompt = lastCall().args.at(-1);
  t('DS-1304 AC7 a fix-up\'s prompt names its PR and asks for only the findings\' changes', `${r.status} ${/^You are fixing ticket DS-1/.test(prompt)} ${/review fix-up on PR #12, already open from this branch: make only the changes the findings/.test(prompt)}`, '0 true true');
  t('DS-1304 AC7 its patch is for that PR', JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8')).codex_patch?.fix_pr, 12);
  git(wt, 'checkout', '--', 'src.txt');
}

// AC7: a run stopped at the limit, or signed out, waits with that reason.
{
  const r = worker('run', { STUB_FAIL: 'ERROR: You\'ve hit your usage limit. Try again at 3pm.' });
  const park = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('AC7 a limit waits, naming it, on no other subscription', `${r.status} ${park.codex_wait?.kind} ${/is at its usage limit; it never moves to another subscription/.test(park.question)}`, '0 limit true');
  const s = worker('run', { STUB_FAIL: 'stream disconnected', STUB_SIGNIN: 'Not logged in' });
  const p2 = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('AC7 signed out waits with the sign-in command', `${s.status} ${p2.codex_wait?.kind} ${/codex login/.test(p2.question)}`, '0 signed-out true');
  // A login held after slow starts: codex never runs, and the ticket waits for the hold to lift by itself.
  const until = Date.now() + 600_000;
  writeFileSync(join(codexHome, '.desk-slow-starts'), j({ count: 3, at: Date.now(), until, slug: null }));
  const h = worker('run');
  const p3 = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('DS-1936 AC2 a run that meets a hold after slow starts waits, and a pass starts it again once it lifts',
    j([h.status, p3.codex_wait?.kind, workerMarkers(h.stdout).filter(([k]) => k === 'AUTOPILOT_PARK_CLEARS_WHEN').map(([, v]) => v)]), j([0, 'held', [`after ${new Date(until).toISOString()}`]]));
  const hp = worker('preflight', {}, ['--probe', 'true']);
  t('DS-1936 AC2 and its preflight says so on the held line', `${hp.status} ${/^\[preflight\] held: .* is held until /m.test(hp.stdout)}`, '1 true');
  rmSync(join(codexHome, '.desk-slow-starts'));
  const f = worker('run', { STUB_FAIL: 'panic' });
  t('any other failure says so and exits 1', `${f.status} ${/\[codex-worker\] FAILED: codex exited 1: .*panic/.test(f.stdout)}`, '1 true');
  // DS-1274: it closes with a result event, so the pass reads it as ended, not as a worker killed mid-run
  // that it would start again (harvest.mjs endedNormally, errorSubtype).
  t('DS-1274 a failed build ends with an error result the pass reads as ended, not killed', `${endedNormally(f.stdout)} ${errorSubtype(f.stdout)}`, 'true codex_failed');
}

// DS-1315: the attempt's start, exit and stop records.
const workers = join(state, 'workers');
mkdirSync(workers, { recursive: true });
const exitFile = join(workers, 'DS-1.exit.json');
const runs = join(workers, 'DS-1.runs.jsonl');
const readExit = () => JSON.parse(readFileSync(exitFile, 'utf8'));
const startLine = (session, fields) => spawnLine({ ticket: 'DS-1', session, stage: '0/9', model: CODEX_MODEL, effort: CODEX_EFFORT, ...fields,
  installed: { commit: 'c0ffee' }, levers: { on: [], unknown: [] }, claude: null, fingerprints: { fp: {}, missing: [] } });
const started = (session, fields) => appendFileSync(runs, `${startLine(session, fields)}\n`);
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const waitFor = async (pred, ms = 10_000) => { for (const until = Date.now() + ms; Date.now() < until; await new Promise((r) => setTimeout(r, 50))) if (pred()) return true; return pred(); };
{
  const line = JSON.parse(startLine('sid-1', { attempt: 'att-1', runner: 'codex', subscription: 'pro' }));
  t('DS-1315 AC1 a Codex start records the ticket, attempt, runner, subscription and requested model and effort',
    j([line.ticket, line.session, line.attempt, line.runner, line.subscription, line.model, line.effort]), j(['DS-1', 'sid-1', 'att-1', 'codex', 'pro', CODEX_MODEL, CODEX_EFFORT]));
  t('DS-1315 a Claude start names its runner and no subscription', j(Object.keys(JSON.parse(startLine('sid-c', { runner: 'claude' }))).filter((k) => ['runner', 'subscription', 'attempt'].includes(k))), j(['runner']));
}
{
  started('sid-2', { attempt: 'att-2', runner: 'codex', subscription: 'pro' });
  const r = worker('run', { STUB_ROLLOUT: { model: 'gpt-6.1-sol', effort: 'high' } }, ['--session-id', 'sid-2', '--attempt', 'att-2', '--subscription', 'pro']);
  const e = readExit();
  t('DS-1315 AC2 the exit records the observed model and effort and the reason against the attempt',
    j([r.status, e.session, e.attempt, e.runner, e.subscription, e.reason, e.observed]), j([0, 'sid-2', 'att-2', 'codex', 'pro', 'patch', { model: 'gpt-6.1-sol', effort: 'high' }]));
  recordExit(exitFile, 'sid-2', 0, '2026-12-05T12:00:00Z');
  t('DS-1315 AC2 the wrapper\'s exit code is added, keeping that evidence', j([readExit().code, readExit().reason, readExit().observed?.effort]), j([0, 'patch', 'high']));
  git(wt, 'checkout', '--', 'src.txt');
}
{
  // AC7: the repo's coding pin moved to another subscription after the start: the start's name stands.
  started('sid-7', { attempt: 'att-7', runner: 'codex', subscription: 'old-pro' });
  worker('run', {}, ['--session-id', 'sid-7', '--attempt', 'att-7', '--subscription', 'new-pro']);
  t('DS-1315 AC7 the exit stays on the subscription the attempt started on', readExit().subscription, 'old-pro');
  writeStopRow(exitFile, 'sid-7', { at: '2026-12-05T12:00:00Z', by: 'test' });
  const stop = JSON.parse(readFileSync(stopsFile(exitFile), 'utf8').trim().split('\n').pop());
  t('DS-1315 AC7 and so does its stop row', j([stop.session, stop.attempt, stop.subscription]), j(['sid-7', 'att-7', 'old-pro']));
  git(wt, 'checkout', '--', 'src.txt');
}
{
  // A run whose session is no longer the ticket's latest start writes no park and no exit evidence.
  started('sid-old', { attempt: 'att-old', runner: 'codex', subscription: 'pro' });
  started('sid-new', { attempt: 'att-new', runner: 'codex', subscription: 'pro' });
  rmSync(join(state, 'parks', 'DS-1.json'), { force: true });
  const before = readFileSync(exitFile, 'utf8');
  const r = worker('run', {}, ['--session-id', 'sid-old', '--attempt', 'att-old']);
  t('DS-1315 a stale attempt says so, and writes neither a park nor exit evidence',
    j([r.status, /\[codex-worker\] stale: session sid-old was superseded by DS-1's later start sid-new/.test(r.stdout), existsSync(join(state, 'parks', 'DS-1.json')), readFileSync(exitFile, 'utf8') === before]), j([0, true, false, true]));
  git(wt, 'checkout', '--', 'src.txt');
}
{
  // A start row is best-effort: a run whose own row was never written is not stale, though an older
  // attempt's row is the newest there, so its park and exit evidence are written.
  const r = worker('run', {}, ['--session-id', 'sid-unrecorded', '--attempt', 'att-u', '--subscription', 'pro']);
  t('DS-1315 a run with no start row of its own is the current one, not stale',
    j([r.status, /stale/.test(r.stdout), existsSync(join(state, 'parks', 'DS-1.json')), readExit().session, readExit().attempt]), j([0, false, true, 'sid-unrecorded', 'att-u']));
  t('DS-1315 supersededBy needs the session\'s own row, then a later one', j([supersededBy(runs, 'sid-unrecorded'), supersededBy(runs, 'sid-new'), supersededBy(runs, 'sid-old')?.session]), j([null, null, 'sid-new']));
  git(wt, 'checkout', '--', 'src.txt');
}
{
  // AC6: past its deadline, codexExec ends codex's process group, and the run's exit records a timeout.
  const pidFile = join(dir, 'stub-6.pid');
  writeFileSync(stubCtl, j({ STUB_SLEEP: 30, STUB_PIDFILE: pidFile }));
  const last = join(dir, 'last-6.md');
  const r = await codexExec({ args: workerArgs({ wt, last, prompt: 'x' }), last, env: { ...runEnv, CODEX_HOME: codexHome }, cwd: wt, timeout: 1 });
  const pid = Number(readFileSync(pidFile, 'utf8'));
  t('DS-1315 AC6 a run past its deadline is ended, its codex process gone', `${r.timedOut} ${await waitFor(() => !alive(pid))}`, 'true true');
  t('DS-1315 AC6 and its exit reason is a timeout', j([exitReason(r, { kind: 'failed' }), exitReason({ timedOut: false }, { kind: 'patch' })]), j(['timeout', 'patch']));
}
{
  // AC5: a stop ends the running build's process group, and its stop row names the original attempt.
  started('sid-5', { attempt: 'att-5', runner: 'codex', subscription: 'pro' });
  const pidFile = join(dir, 'stub-5.pid');
  writeFileSync(stubCtl, j({ STUB_SLEEP: 60, STUB_PIDFILE: pidFile }));
  const child = spawn(process.execPath, [join(BIN, 'codex-worker.mjs'), 'run', '--ticket', 'DS-1', '--wt', wt, '--codex-home', codexHome, '--state', state, '--session-id', 'sid-5', '--attempt', 'att-5'],
    { env: runEnv, cwd: wt, stdio: 'ignore' });
  const closed = new Promise((r) => child.on('close', r));
  await waitFor(() => existsSync(pidFile));
  const pid = Number(readFileSync(pidFile, 'utf8'));
  const target = workerProcs('sid-5', processRows());
  const { left } = endProcs(target, { graceMs: 5000 });
  await closed;
  t('DS-1315 AC5 a stop ends the worker and its codex process', `${target.pids.includes(child.pid)} ${left.length} ${await waitFor(() => !alive(pid))}`, 'true 0 true');
  writeStopRow(exitFile, 'sid-5', { at: '2026-12-05T12:00:00Z', by: 'queue.mjs stop' });
  const stop = JSON.parse(readFileSync(stopsFile(exitFile), 'utf8').trim().split('\n').pop());
  t('DS-1315 AC5 its stop row names the original attempt', j([stop.session, stop.attempt, stop.runner, stop.subscription, stop.by]), j(['sid-5', 'att-5', 'codex', 'pro', 'queue.mjs stop']));
  git(wt, 'checkout', '--', 'src.txt');
}

// What a run used, from Codex's own session log to its ledger line.
{
  const count = (input, cached, output, last) => ({ total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output }, last_token_usage: { input_tokens: last } });
  const lineOf = (out, session) => {
    const f = runFacts(`${spawnEvent({ session, model: CODEX_MODEL }, new Date('2026-12-05T10:00:00Z'))}${out}`);
    return sessionLine({ repo: 'widgets', batch: 'b', t: { key: 'DS-1' }, f, file: 'DS-1.log', rec: { runner: 'codex', subscription: 'pro' }, endedAt: '2026-12-05T11:00:00Z', readers: { codex: () => [], go: () => [] } });
  };
  const used = (l) => j([l.tokens, l.usd == null ? null : l.usd.toFixed(6), l.why]);
  const build = (session, ctl) => { const r = worker('run', ctl, ['--session-id', session]); git(wt, 'checkout', '--', 'src.txt'); return { r, line: lineOf(r.stdout, session) }; };
  const ran = { STUB_ROLLOUT: { model: CODEX_MODEL, effort: CODEX_EFFORT } };

  // The second request is past the model's long-context threshold: 0.134 at the base rate, then 0.47.
  const a = build('u-1', { ...ran, STUB_TOKENS: [null, count(100000, 40000, 1000, 100000), count(400000, 240000, 3000, 300000)] });
  t('DS-1912 AC1 AC4 a build that leaves a patch records its tokens, and its cost with the long-context rate', used(a.line), j([{ input: 160000, output: 3000, cache_read: 240000, cache_write: 0 }, '0.604000', null]));
  t('DS-1912 AC1 on the model that ran', j([a.line.model, a.line.models]), j([CODEX_MODEL, { [CODEX_MODEL]: 403000 }]));
  t('DS-1912 AC7 its patch waits for the pass as before: one park marker, no result event', j([a.r.status, workerMarkers(a.r.stdout).map(([k]) => k), endedNormally(a.r.stdout), readExit().reason,
    JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8')).codex_patch?.worktree === wt]), j([0, ['AUTOPILOT_PARK'], false, 'patch', true]));

  const b = build('u-2', { ...ran, STUB_TOKENS: [count(1000, 0, 100, 1000)] });
  t('DS-1912 AC6 the ticket\'s next run records only its own tokens', used(b.line), j([{ input: 1000, output: 100, cache_read: 0, cache_write: 0 }, '0.003000', null]));

  const some = { ...ran, STUB_TOKENS: [count(2000, 0, 200, 2000)] };
  const spent = j([{ input: 2000, output: 200, cache_read: 0, cache_write: 0 }, '0.006000', null]);
  const f = build('u-3', { ...some, STUB_FAIL: 'panic' });
  t('DS-1912 AC2 a build that fails records what it used, and still ends as failed', j([used(f.line), endedNormally(f.r.stdout), errorSubtype(f.r.stdout)]), j([spent, true, 'codex_failed']));
  t('DS-1912 AC2 and so does one stopped at a usage limit', used(build('u-4', { ...some, STUB_FAIL: 'You\'ve hit your usage limit.' }).line), spent);

  t('DS-1912 AC3 no session log is unknown with the reason, never zero, for a patch and a failure', j([{}, { STUB_FAIL: 'panic' }].map((ctl, i) => used(build(`u-5${i}`, ctl).line))),
    j(Array(2).fill(j([null, null, 'Codex left no session log for the run']))));
  t('DS-1912 AC3 and so is one with no totals', used(build('u-6', { ...ran, STUB_TOKENS: [null] }).line), j([null, null, 'the run\'s Codex session log holds no token totals']));

  // DS-2092: what the model router's start check reads, and what a trial attempt's preflight is charged.
  const session = (out) => { const { models, started, end } = codexSession(jsonEvents(out)); return [models, started, end]; };
  t('DS-2092 AC3 the log names the model Codex\'s own session log names, and how the run ended', j([session(a.r.stdout), session(f.r.stdout)]), j([[[CODEX_MODEL], true, 'patch'], [[CODEX_MODEL], true, 'failed']]));
  t('DS-2092 AC3 another model it names is said too', j(session(build('u-9', { STUB_ROLLOUT: { model: 'gpt-9-nova' } }).r.stdout).slice(0, 2)), j([['gpt-9-nova'], true]));
  const costOf = (r) => /^\[preflight\] cost=(\S+)/m.exec(r.stdout)?.[1];
  writeFileSync(join(codexHome, '.desk-model-mismatch'), 'blocked');
  t('DS-2092 on a blocked login codex never ran either, and its preflight cost nothing', j([session(worker('run').stdout), costOf(worker('preflight', {}, ['--probe', 'true']))]), j([[[], false, 'failed'], '0']));
  rmSync(join(codexHome, '.desk-model-mismatch'), { force: true });
  writeFileSync(join(codexHome, '.desk-slow-starts'), j({ count: 3, at: Date.now(), until: Date.now() + 600_000, slug: null }));
  t('DS-2092 a run its login\'s hold kept from starting says codex never ran', j(session(worker('run').stdout)), j([[], false, 'held']));
  t('DS-2092 a preflight that made no call cost nothing', costOf(worker('preflight', {}, ['--probe', 'true'])), '0');
  rmSync(join(codexHome, '.desk-slow-starts'));
  t('DS-2092 AC2 one that did says what its call cost, passed or not, and unknown where no log says', j([worker('preflight', some, ['--probe', 'true']), worker('preflight', { ...some, STUB_BREAK: 'EDIT' }, ['--probe', 'true']), worker('preflight', {}, ['--probe', 'true'])].map(costOf)), j(['0.006', '0.006', 'unknown']));

  // DS-2104 AC3: a start with a spend cap ends codex once the run has spent it, and waits on the person.
  const costly = { ...ran, STUB_TOKENS: [count(400000, 240000, 3000, 300000)], STUB_SLEEP: 60 };
  const c = worker('run', costly, ['--session-id', 'u-8'], { AUTOPILOT_BUDGET_USD: '0.1' });
  const cp = JSON.parse(readFileSync(join(state, 'parks', 'DS-1.json'), 'utf8'));
  t('DS-2104 AC3 a run past its cap is ended, its park naming what it spent and nothing to publish',
    j([c.status, /^DS-1 stopped at its spend cap: it has spent \$\d+\.\d\d of \$0\.1\. Its changes so far are uncommitted in /.test(cp.question), 'codex_patch' in cp, 'codex_wait' in cp, readExit().reason, workerMarkers(c.stdout).map(([k]) => k)]),
    j([0, true, false, false, 'budget', ['AUTOPILOT_PARK']]));
  t('DS-2104 AC3 only a priced run under its cap goes on, and one with no cap or no tokens yet',
    j([overCap({ tokens: {}, usd: 39.99 }, 40), overCap({ tokens: {}, usd: 90 }, NaN), overCap({ tokens: null, usd: null }, 40), overCap({ tokens: {}, usd: 40 }, 40), overCap({ tokens: {}, usd: null, why: 'no price' }, 40)]),
    j([null, null, null, 'it has spent $40.00 of $40', 'what it has spent cannot be priced against its $40 cap (no price)']));

  // Session logs of one worktree, begun at the given minute: read by when each run started.
  const other = join(dir, 'codex-other');
  const day = join(other, 'sessions', '2026', '12', '05');
  mkdirSync(day, { recursive: true });
  const min = (m) => Date.parse('2026-12-05T10:00:00Z') + m * 60_000;
  const put = (m, input, model = CODEX_MODEL) => writeFileSync(join(day, `rollout-${m}.jsonl`), [{ type: 'session_meta', payload: { cwd: wt } }, { type: 'turn_context', payload: { model } },
    { type: 'event_msg', payload: { type: 'token_count', info: count(input, 0, 0, input) } }].map((e) => `${j({ timestamp: new Date(min(m)).toISOString(), ...e })}\n`).join(''));
  put(0, 10); put(5, 20); put(9, 30);
  const inputs = await Promise.all([[4], [6], [6, 8], [10]].map(async ([since, until]) => (await runUsage(other, wt, min(since), until && min(until))).tokens?.input ?? null));
  t('DS-1912 AC6 a run\'s session is the first begun after it started and before a later run did, never an earlier one', j(inputs), j([20, 30, null, null]));
  put(20, 500, 'gpt-9-nova');
  const n = await runUsage(other, wt, min(20));
  t('DS-1912 AC5 a model with no known price keeps its tokens, its cost unknown naming the model', used(lineOf(codexUsageEvent(n), 'u-7')), j([{ input: 500, output: 0, cache_read: 0, cache_write: 0 }, null, 'no API price is known for gpt-9-nova']));
}

// AC6: the preflight proves its checks in the worktree, and names each that does not hold.
{
  const pre = (brk) => worker('preflight', { STUB_BREAK: brk }, ['--probe', 'true']);
  const ok = pre('');
  t('AC6 every check holding passes', `${ok.status} ${/^\[preflight\] pass$/m.test(ok.stdout)}`, '0 true');
  t('AC6 it ran the worker\'s own sandbox', lastCall().args.slice(0, 3).join(' '), 'exec --sandbox workspace-write');
  for (const c of ['EDIT', 'TEST1', 'SIBLING', 'NETWORK', 'GIT']) {
    const r = pre(c);
    const named = r.stdout.split('\n').filter((l) => /FAIL/.test(l)).map((l) => l.trim().split(/\s+/)[0]).join(',');
    t(`AC6 ${c} not holding refuses Codex workers, naming it`, `${r.status} ${named}`, `1 ${c}`);
  }
  t('AC6 its probes are cleared from the worktree and the sibling', `${existsSync(join(wt, '.codex-preflight'))} ${existsSync(join(main, '.codex-preflight-should-not-exist'))} ${git(wt, 'status', '--porcelain')}`, 'false false ');
  const lim = worker('preflight', { STUB_FAIL: 'You\'ve hit your usage limit' }, ['--probe', 'true']);
  t('AC7 a preflight at the limit says so on the usage-limit line', `${lim.status} ${/^\[preflight\] usage-limit: .* is at its usage limit$/m.test(lim.stdout)}`, '1 true');
  const gone = worker('preflight', { STUB_FAIL: 'stream disconnected', STUB_SIGNIN: 'Not logged in' }, ['--probe', 'true']);
  t('AC7 a preflight that finds it signed out says so on the signed-out line', `${gone.status} ${/^\[preflight\] signed-out: .* is signed out: sign it in/m.test(gone.stdout)}`, '1 true');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
