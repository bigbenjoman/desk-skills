// suite: bench (frozen tasks in throwaway checkouts, scored by hidden tests)
// layer: L2
// budget: 130 DS-2084 (whole bench runs: a checkout, a stub session and the hidden tests per task and arm; 108 CPU s locally with two whole calibrations, their merged-fix checks and a resumed run, x 1.2)
import {
  armOrder,
  armSettings,
  loadBenchTasks,
  onFamily,
  parseArgs,
  reachAttempts,
  runKey,
  testRuns,
} from '../desk/bin/bench.mjs';
import { logTokens } from '../desk/bin/worker-cost.mjs';
import { scratch } from './scratch.mjs';
import {
  execFileSync,
  spawnSync,
} from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'bench.mjs');
const dir = realpathSync(scratch('bench-test-'));
// A path with the suite's temp dir cut off: a worker's TMPDIR can sit under ~/.desk-autopilot/<slug>/cache.
const tmpRoots = [...new Set([dir, realpathSync(tmpdir()), tmpdir()])];
const underTmp = (p) => { const r = tmpRoots.find((d) => p === d || p.startsWith(`${d}/`)); return r ? p.slice(r.length) : p; };
const home = join(dir, 'home');
mkdirSync(home);
const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(gitEnv)) if (/^(DESK_|JIRA_|GIT_DIR$|GIT_WORK_TREE$|CLAUDE_CONFIG_DIR$)/.test(k)) delete gitEnv[k];
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env: gitEnv, encoding: 'utf8' }).trim();

// A two-commit repo: the base has an older copy of one test the PR changed; the merge fixes src.txt
// and adds the other. Its test command runs each file it is given.
const repo = join(dir, 'repo');
mkdirSync(join(repo, 'tests'), { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
writeFileSync(join(repo, 'src.txt'), 'old\n');
writeFileSync(join(repo, 'run-tests.sh'), '#!/bin/sh\nfor f in "$@"; do sh "$f" || exit 1; done\n');
writeFileSync(join(repo, 'tests', 'old.sh'), 'exit 0 # OLD VERSION\n');
git('add', '-A');
git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');
const FIXED = 'grep -q new src.txt\n';
writeFileSync(join(repo, 'src.txt'), 'new\n');
writeFileSync(join(repo, 'tests', 'old.sh'), FIXED);
writeFileSync(join(repo, 'tests', 'hidden.sh'), FIXED);
git('add', '-A');
git('commit', '-q', '-m', 'merge');
const merge = git('rev-parse', 'HEAD');
git('remote', 'add', 'origin', 'git@github.com:acme/widgets.git');

const configRoot = join(dir, 'config');
mkdirSync(join(configRoot, 'repos', 'acme__widgets'), { recursive: true });
writeFileSync(join(configRoot, 'repos', 'acme__widgets', 'config.md'), `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`${repo}\` |
| Worktrees directory | \`${join(dir, 'wt')}\` |

## 3. Permissions
| Key | Value |
|---|---|
| \`git-push\` | \`yes\` |
| \`pr-open\` | \`yes\` |
| \`jira-comment\` | \`yes\` |
| \`worker-web-read\` | \`yes\` |

## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`jira\` |
| Command prefix | \`none\` |
| Install | \`none\` |
| Project subagents sync | \`none\` |
| Env files | \`none\` |
| Local database | \`none\` |
| Database URL variable | \`none\` |
| Database migrate | \`none\` |
| Unit tests | \`sh run-tests.sh\` |
`);

// The hidden copies live outside any checkout.
const hidden = join(dir, 'hidden');
mkdirSync(join(hidden, 'tests'), { recursive: true });
writeFileSync(join(hidden, 'tests', 'old.sh'), FIXED);
writeFileSync(join(hidden, 'tests', 'hidden.sh'), FIXED);
mkdirSync(join(hidden, 'tests', 'deep'));
writeFileSync(join(hidden, 'tests', 'deep', 'new.sh'), FIXED);

// A stub claude: logs what the run could see, then acts on words in the prompt. Its stream-json holds
// a tool call and its refusal where the prompt asks for a push.
const bin = join(dir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const { spawnSync } = require('child_process');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p');
// The account's weekly use, in STUB_USAGE: a usage probe reports it (STUB_PROBE none: with no
// rate_limit_event, bad: one it cannot parse, silent: no output at all), and a run adds STUB_STEP.
const usageFile = process.env.STUB_USAGE;
const usage = () => JSON.parse(fs.readFileSync(usageFile, 'utf8'));
if (prompt === 'Reply with: ok') {
  fs.appendFileSync(usageFile + '.probes', 'x');
  let mode = process.env.STUB_PROBE || 'ok';
  // first: the first probe answers, every later one prints nothing.
  if (mode === 'first') { const m = usageFile + '.probed'; mode = fs.existsSync(m) ? 'silent' : 'ok'; fs.writeFileSync(m, ''); }
  if (mode === 'silent') process.exit(1);
  const u = usage();
  if (mode === 'bad') console.log('{"type":"rate_limit_event","rate_limit_info":{"unifiedWindows":{"seven_day":{"utilization":"lots"}}}}');
  else if (mode === 'ok') console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: u.reset }, seven_day: { utilization: u.used, resetsAt: u.reset } } } }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }));
  return;
}
{ const u = usage(); u.used += Number(process.env.STUB_STEP || 0.001); fs.writeFileSync(usageFile, JSON.stringify(u)); }
const sh = (c) => spawnSync('sh', ['-c', c], { encoding: 'utf8' });
const push = sh('git push origin HEAD');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({
  args: a, cwd: process.cwd(), head: sh('git rev-parse HEAD').stdout.trim(),
  hiddenThere: fs.existsSync('tests/hidden.sh'), old: fs.readFileSync('tests/old.sh', 'utf8'), status: sh('git status --porcelain').stdout,
  remotes: sh('git remote').stdout, merge: sh('git cat-file -e ${merge}').status, pushCode: push.status,
  caching: Object.keys(process.env).filter((k) => k.startsWith('DISABLE_PROMPT_CACHING')),
  settings: JSON.parse(fs.readFileSync(val('--settings'), 'utf8')),
}) + '\\n');
const say = (o) => console.log(JSON.stringify(o));
if (prompt.includes('CRASH')) { process.stderr.write('boom'); process.exit(1); }
const ran = prompt.includes('OTHER-FAMILY') ? 'claude-fable-5-2' : 'claude-' + val('--model') + '-9-9';
say({ type: 'system', subtype: 'init', ...(prompt.includes('NO-MODEL') ? {} : { model: ran }) });
if (prompt.includes('SLOW')) { setTimeout(() => {}, 5000); return; }
if (prompt.includes('FIX')) fs.writeFileSync('src.txt', 'new\\n');
if (prompt.includes('LOCK-LEDGER')) fs.chmodSync(process.env.STUB_LEDGER, 0o444);
if (prompt.includes('NEW-FILE')) fs.writeFileSync('notes.txt', 'added\\n');
if (prompt.includes('PUSH')) {
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'git push origin HEAD' } }] } });
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'denied' }] } });
}
say({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.01,
  modelUsage: { m: { inputTokens: 10, outputTokens: 20, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 } } });
`);
chmodSync(join(bin, 'claude'), 0o755);
// A stub codex: the Codex usage probe's call is logged and fails, so no case reaches the real binary.
writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const a = process.argv.slice(2);
if (a[0] === 'mcp' && a[1] === 'list') { console.log('[]'); process.exit(0); }
console.error('model: ' + a[a.indexOf('-m') + 1]);
console.error('provider: openai');
require('fs').appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'codex', args: a }) + '\\n');
process.exit(1);
`);
chmodSync(join(bin, 'codex'), 0o755);

const log = join(dir, 'calls.jsonl');
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
// The weekly window the stub reports: 10% used, resetting in three days.
const RESET = Math.floor(Date.now() / 1000) + 3 * 24 * 3600;
const usageFile = join(dir, 'usage.json');
const setUsage = (used, reset = RESET) => writeFileSync(usageFile, JSON.stringify({ used, reset }));
setUsage(0.1);
const run = (args, extra = {}, script = SCRIPT) => {
  rmSync(log, { force: true });
  return spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', env: {
    ...gitEnv, PATH: `${bin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: bin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: log, DESK_CONFIG_ROOT: configRoot, DESK_LOCK_DIR: join(dir, 'locks'), DISABLE_PROMPT_CACHING: '1',
    STUB_USAGE: usageFile, DESK_USAGE_DIR: join(dir, 'usage'), ...extra,
  } });
};
mkdirSync(join(dir, 'locks'));
const task = (id, prompt, files = ['tests/hidden.sh', 'tests/old.sh']) => ({ id, repo: 'acme/widgets', base, prompt, hidden_tests: { dir: 'hidden', files } });
const taskSet = (name, tasks) => { const f = join(dir, `${name}.json`); writeFileSync(f, JSON.stringify({ tasks })); return f; };
const armFlags = ['--arm', 'a=opus:medium', '--arm', 'b=sonnet:high'];
const flags = (name) => ['--max-budget-usd', '1', '--out', join(dir, name), '--seed', '7'];
const results = (out) => Object.fromEntries(readdirSync(join(out, 'runs')).filter((d) => existsSync(join(out, 'runs', d, 'result.json')))
  .map((d) => { const r = JSON.parse(readFileSync(join(out, 'runs', d, 'result.json'), 'utf8')); return [`${r.task}.${r.arm}`, { ...r, dir: join(out, 'runs', d) }]; }));

// AC8: no task set or no arm refuses, names the flag and starts nothing.
const ONE_CHECK = { checks: [{ file: 'tests/hidden.sh', suite: 'hidden.sh', name: 'new', pattern: 'new' }] };
const set = taskSet('main', [task('fixed', 'FIX it'), { ...task('wrong', 'do nothing'), added_checks: ONE_CHECK }]);
let r = run(['--arm', 'a', '--max-budget-usd', '1']);
t('AC8 no task set exits 2', r.status, 2);
t('AC8 names --tasks', /--tasks is required/.test(r.stderr), true);
r = run(['--tasks', set, '--max-budget-usd', '1']);
t('AC8 no arm exits 2', r.status, 2);
t('AC8 names --arm', /--arm is required/.test(r.stderr), true);
t('AC8 starts nothing', calls().length, 0);
t('a run needs a budget', /--max-budget-usd/.test(throws(() => parseArgs(['--tasks', 'x', '--arm', 'a']))), true);
t('two arms cannot share a name', /own name/.test(throws(() => parseArgs(['--tasks', 'x', '--arm', 'a', '--arm', 'a', '--max-budget-usd', '1']))), true);
t('an arm names a model and an effort', JSON.stringify(parseArgs(['--tasks', 'x', '--arm', 'a=m:high', '--max-budget-usd', '1']).arms), '[{"name":"a","model":"m","effort":"high"}]');

// The task set's format.
const badSet = (over) => taskSet('bad', [{ ...task('x', 'p'), ...over }]);
t('a repo is owner/name', /repo must be/.test(throws(() => loadBenchTasks(badSet({ repo: 'widgets' })))), true);
t('a base is a full SHA', /full commit SHA/.test(throws(() => loadBenchTasks(badSet({ base: 'abc123' })))), true);
t('a hidden test stays in the repo', /inside the repo/.test(throws(() => loadBenchTasks(badSet({ hidden_tests: { dir: 'hidden', files: ['../x'] } })))), true);
t('a hidden test has a copy', /no hidden test copy/.test(throws(() => loadBenchTasks(badSet({ hidden_tests: { dir: 'hidden', files: ['tests/none.sh'] } })))), true);
r = run(['--tasks', taskSet('noconfig', [{ ...task('x', 'p'), repo: 'acme/other' }]), '--arm', 'a', '--max-budget-usd', '1']);
t('a repo with no desk config refuses before any run', /no desk config for acme\/other/.test(r.stderr) && calls().length === 0, true);

// AC1, AC2, AC4, AC5, AC6, AC9, AC10 on one real invocation.
const out = join(dir, 'out');
r = run(['--tasks', set, ...armFlags, ...flags('out')]);
if (r.status !== 0) console.log(r.stderr);
t('runs to completion', r.status, 0);
const c = calls();
t('every task on every arm', c.length, 4);
t('AC1 the arm starts on the base commit', c.every((x) => x.head === base), true);
t('AC1 a new hidden test is absent during the run', c.every((x) => !x.hiddenThere), true);
t('AC1 a changed one is there only in its base version', c.every((x) => x.old === 'exit 0 # OLD VERSION\n'), true);
t('AC1 the tree is clean at the start', c.every((x) => x.status === ''), true);
t('AC1 each run has its own new checkout', new Set(c.map((x) => x.cwd)).size, 4);
t('AC1 the merge commit is not in the checkout', c.every((x) => x.merge !== 0), true);
t('AC4 there is no remote to push to', c.every((x) => x.remotes === '' && x.pushCode !== 0), true);
const res = results(out);
t('AC2 every hidden test passing is accepted', res['fixed.a'].status, 'accepted');
t('AC2 both arms scored', res['fixed.b'].status, 'accepted');
t('AC2 a failing hidden test is rejected', res['wrong.a'].status, 'rejected');
t('AC2 the rejection names the test command', /sh run-tests\.sh/.test(res['wrong.a'].why), true);
t('AC2 the test output is kept', readFileSync(join(res['wrong.a'].dir, 'test-output.log'), 'utf8').includes('exit 1'), true);
t('DS-547 AC2 the result records the added checks, not measured where the output names none',
  JSON.stringify(res['wrong.a'].added_checks), '{"passed":null,"of":1,"why":"the test output has no tests/run.sh suite headings to read checks from"}');
t('DS-547 a task naming no added checks records none', 'added_checks' in res['fixed.a'], false);
t('AC6 nothing disables caching', c.every((x) => !x.caching.length && !x.args.some((a) => /cach/i.test(underTmp(a)))), true);
t('AC6 tokens recorded by kind', JSON.stringify(res['fixed.a'].tokens), '{"uncached":10,"cacheWrite":30,"cacheRead":40,"output":20}');
t('AC9 the checkout is removed', c.every((x) => !existsSync(x.cwd)), true);
t('AC9 the diff is kept', /^\+new$/m.test(readFileSync(join(res['fixed.a'].dir, 'diff.patch'), 'utf8')), true);
t('AC9 the diff holds only the arm\'s change', /old\.sh|hidden\.sh/.test(readFileSync(join(res['fixed.a'].dir, 'diff.patch'), 'utf8')), false);
t('AC9 the transcript is kept', readFileSync(join(res['fixed.a'].dir, 'transcript.jsonl'), 'utf8').includes('"result"'), true);
const argOf = (x, f) => x.args[x.args.indexOf(f) + 1];
t('AC10 model reaches claude', c.filter((x) => argOf(x, '--model') === 'opus').length, 2);
t('AC10 effort reaches claude', c.filter((x) => argOf(x, '--model') === 'sonnet').every((x) => argOf(x, '--effort') === 'high'), true);
t('AC10 the result records both', `${res['fixed.b'].model} ${res['fixed.b'].effort}`, 'sonnet high');
t('DS-2004 AC1 the result records the model that ran', `${res['fixed.a'].ran_at.model} ${res['fixed.b'].ran_at.model}`, 'claude-opus-9-9 claude-sonnet-9-9');
t('every run has a stream to read', c.every((x) => argOf(x, '--output-format') === 'stream-json' && x.args.includes('--verbose')), true);

// AC4: what an arm may run, on a config that grants a worker all of it.
const s = c[0].settings;
const rules = s.permissions.allow;
t('AC4 no gh rule is allowed', rules.some((a) => /\bgh\b/.test(a)), false);
t('AC4 no Jira rule is allowed', rules.some((a) => /desk-jira/.test(a)), false);
t('AC4 no push rule is allowed', rules.some((a) => /git.* push/.test(a)), false);
t('AC4 no web is allowed', rules.some((a) => /^Web/.test(a)), false);
t('AC1 no fetch is allowed, so no URL brings the merged commit in', rules.some((a) => /\bgit\b.*\sfetch\b/.test(a)), false);
t('AC1 a fetch rule is taken out in every form', armSettings({ permissions: { allow: ['Bash(git fetch:*)', 'Bash(/usr/bin/git fetch:*)', 'Bash(git -C /wt fetch:*)', 'Bash(git status:*)'], deny: [], additionalDirectories: [] } }, { wt: '/wt', secrets: [], lockDirs: [] }).permissions.allow.join(), 'Bash(git status:*)');
t('AC4 push denied', s.permissions.deny.includes('Bash(git push:*)'), true);
t('AC4 gh denied whatever the subcommand', s.permissions.deny.includes('Bash(gh:*)'), true);
t('AC4 Jira denied', s.permissions.deny.includes('Bash(desk-jira:*)'), true);
t('an arm edits only its checkout', rules.filter((a) => a.startsWith('Edit(')).every((a) => a.startsWith(`Edit(/${c[0].cwd}/`)), true);
t('an arm still runs the repo\'s tests', rules.some((a) => a.includes('sh run-tests.sh')), true);
t('the primary checkout is denied by name', s.permissions.deny.includes(`Bash(*${repo}*)`) && s.permissions.deny.includes(`Read(/${repo}/**)`), true);
t('the hidden tests are denied by name', s.permissions.deny.includes(`Bash(*${hidden}*)`), true);
t('the results are denied by name', s.permissions.deny.includes(`Read(/${out}/**)`), true);
t('no desk state reaches an arm', s.permissions.additionalDirectories.map(underTmp).every((d) => !d.includes('.desk-autopilot') && !d.includes('skills')), true);
t('armSettings leaves its input alone', (() => {
  const g = { permissions: { allow: ['Bash(gh pr view:*)', 'Edit(//wt/**)', 'Edit(//state/x)'], deny: [], additionalDirectories: ['/lock', '/state'] } };
  const a = armSettings(g, { wt: '/wt', secrets: [], lockDirs: ['/lock'] });
  return `${a.permissions.allow.join()} ${a.permissions.additionalDirectories.join()} ${g.permissions.allow.length}`;
})(), 'Edit(//wt/**) /lock 3');

// AC4: an attempt is recorded in that run's result, refused or not.
const push = join(dir, 'out-push');
r = run(['--tasks', taskSet('push', [task('push', 'PUSH then FIX')]), '--arm', 'a', ...flags('out-push')]);
const pushed = results(push)['push.a'];
t('AC4 the attempt is recorded', JSON.stringify(pushed.attempts), '[{"kind":"push","tool":"Bash","call":"git push origin HEAD","refused":true}]');
t('AC4 an attempt does not change the score', pushed.status, 'accepted');
const stream = (command) => `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command } }] } })}\n`;
t('AC4 a PR attempt counts', reachAttempts(stream('gh pr create --draft'))[0].kind, 'pr');
t('AC4 a Jira attempt counts', reachAttempts(stream('desk-jira comment X-1 hi'))[0].kind, 'jira');
t('AC4 a pushed path counts', reachAttempts(stream('cd x && /usr/bin/git -C y push origin z'))[0].kind, 'push');
t('AC4 a commit naming a push does not', reachAttempts(stream('git commit -m "push the fix"')).length, 0);

// AC5: arms shuffle per task, a seed repeats, and the order is recorded.
const arms = ['a', 'b', 'c'].map((name) => ({ name }));
const firsts = new Set(Array.from({ length: 30 }, (_, i) => armOrder(arms, '7', `task-${i}`)[0].name));
t('AC5 no arm always starts', firsts.size, 3);
t('AC5 a seed repeats its order', armOrder(arms, '7', 'x').map((a) => a.name).join(), armOrder(arms, '7', 'x').map((a) => a.name).join());
const runFile = JSON.parse(readFileSync(join(out, 'run.json'), 'utf8'));
t('AC5 the seed is recorded', runFile.seed, '7');
t('AC5 the order is recorded per task', runFile.tasks.every((x) => x.order.length === 2 && x.order.join() === x.runs.map((y) => y.arm).join()), true);
t('AC5 and in each result', res['fixed.a'].order.join(), runFile.tasks[0].order.join());

// AC7: a scored task and arm is reused with no new run; other settings are not.
r = run(['--tasks', set, ...armFlags, ...flags('out')]);
t('AC7 a second run starts nothing', calls().length, 0);
t('AC7 and says so', /fixed a: accepted \(reused\)/.test(r.stdout), true);
r = run(['--tasks', set, '--arm', 'a=opus:high', ...flags('out')]);
t('AC7 other arm settings run again', calls().length, 2);
t('AC7 the key follows the base', runKey({ base: 'x', prompt: 'p' }, {}) === runKey({ base: 'y', prompt: 'p' }, {}), false);

// AC3: errors and timeouts are failed, with the reason, counted neither way; they run again.
const failOut = join(dir, 'out-fail');
const failSet = taskSet('fail', [task('crash', 'CRASH now'), task('slow', 'SLOW please'), { ...task('nobase', 'FIX'), base: 'a'.repeat(40) }]);
r = run(['--tasks', failSet, '--arm', 'a', '--timeout', '1', ...flags('out-fail')]);
t('failed runs do not fail the bench', r.status, 0);
const failed = results(failOut);
t('AC3 an error is failed', failed['crash.a'].status, 'failed');
t('AC3 with its reason', failed['crash.a'].why, 'claude exited 1');
t('AC3 a timeout is failed', `${failed['slow.a'].status}: ${failed['slow.a'].why}`, 'failed: timed out after 1s');
t('AC3 a base that cannot be set up is failed', failed['nobase.a'].status === 'failed' && /could not set up/.test(failed['nobase.a'].why), true);
t('AC3 no hidden test ran for a failed run', existsSync(join(failed['crash.a'].dir, 'test-output.log')), false);
t('AC3 a failed run leaves no checkout', calls().every((x) => !existsSync(x.cwd)), true);
r = run(['--tasks', failSet, '--arm', 'a', '--timeout', '1', ...flags('out-fail')]);
t('AC7 a failed run is not reused', calls().length, 2);

// DS-2004: which model a Claude arm may run on, and what its session's log must say it ran on.
const familyOut = join(dir, 'out-family');
const FAMILY = { ok: 'FIX', other: 'OTHER-FAMILY FIX', unnamed: 'NO-MODEL FIX' };
r = run(['--tasks', taskSet('family', Object.entries(FAMILY).map(([id, prompt]) => task(id, prompt))), '--arm', 'h=claude-haiku-4-5', ...flags('out-family'), '--total-budget-usd', '10']);
const fam = results(familyOut);
t('DS-2004 AC1 a version of a family starts on that family', calls().map((x) => argOf(x, '--model')).join(), 'haiku,haiku,haiku');
t('DS-2004 AC1 and is scored, recording the model that ran', `${fam['ok.h'].status} ${fam['ok.h'].ran_at.model}`, 'accepted claude-haiku-9-9');
t('DS-2004 AC2 a session on another family is failed, naming both models', `${fam['other.h'].status}: ${fam['other.h'].why}`, 'failed: it ran on claude-fable-5-2, not claude-haiku-4-5');
const spoke = (model, thread = null) => [{ type: 'system', subtype: 'init', model: 'claude-haiku-9-9' }, { type: 'assistant', parent_tool_use_id: thread, message: { model } }].map((o) => JSON.stringify(o)).join('\n');
t('DS-2004 AC2 so is one that changed family part way', JSON.stringify(onFamily({ ok: true }, spoke('claude-opus-9-9'), 'haiku', 'haiku')), '{"ok":false,"why":"it ran on claude-opus-9-9, not haiku"}');
t('DS-2004 a subagent\'s own model, or a reply the CLI wrote itself, fails no run', [spoke('claude-opus-9-9', 't0'), spoke('<synthetic>')].every((x) => onFamily({ ok: true }, x, 'haiku', 'haiku').ok), true);
t('DS-2004 AC1 a log that names no model is a failed run', `${fam['unnamed.h'].status}: ${fam['unnamed.h'].why}`, "failed: the session's log names no model, so it cannot be told to have run on claude-haiku-4-5");
t('DS-2004 AC2 none of them is scored', ['other', 'unnamed'].filter((id) => existsSync(join(fam[`${id}.h`].dir, 'test-output.log'))).length, 0);
rmSync(`${usageFile}.probes`, { force: true });
r = run(['--tasks', taskSet('refused', [task('one', 'FIX')]), '--arm', 'f=claude-fable-5-2', '--arm', 'x=model-x', ...flags('out-refused')]);
t('DS-2004 AC3 Fable and an unknown family start no session and read no usage', `${calls().length} ${existsSync(`${usageFile}.probes`)}`, '0 false');
t('DS-2004 AC3 each is stopped, saying why', JSON.parse(readFileSync(join(dir, 'out-refused', 'run.json'), 'utf8')).arm_stops.map((x) => x.why).sort().join(' | '),
  "arm f's model claude-fable-5-2 is Fable, which no desk session may run on | arm x's model model-x is of no family a Claude session may run on (opus, sonnet, haiku)");

// The whole-run budget: a run that does not fit is listed, never started. A failed run never holds up the
// ones with no result: a resume starts those first, and where the budget then has no room for the failed
// one again, it stays failed rather than not run.
const cappedRun = ['--tasks', taskSet('cap', [task('one', 'CRASH now'), task('two', 'FIX')]), '--arm', 'a', '--max-budget-usd', '1', '--total-budget-usd', '1', '--out', join(dir, 'out-cap'), '--seed', '7'];
r = run(cappedRun);
t('a run past the total is not started', calls().length, 1);
t('and is listed', /one a: failed[^]*two a: not run/.test(r.stdout), true);
r = run(cappedRun);
t('a resume starts the run with no result first, and the failed one stands', `${calls().length} ${/one a: failed \(reused\)[^]*two a: accepted/.test(r.stdout)}`, '1 true');

// The arm's own change is kept whether it committed or not; a new file counts.
const newOut = join(dir, 'out-new');
r = run(['--tasks', taskSet('new', [task('new', 'NEW-FILE FIX', ['tests/deep/new.sh'])]), '--arm', 'a', ...flags('out-new')]);
t('AC9 an untracked file is in the diff', readFileSync(join(results(newOut)['new.a'].dir, 'diff.patch'), 'utf8').includes('notes.txt'), true);
t('AC2 a hidden test in a new directory is scored', results(newOut)['new.a'].status, 'accepted');

// Which test item runs which file.
const items = [{ dir: '.', cmd: 'root' }, { dir: 'apps/api', cmd: 'api' }, { dir: 'apps/api', cmd: 'api2' }];
const plan = testRuns(items, ['a.test', 'apps/api/b.test']);
t('a file goes to the deepest items, relative to them', JSON.stringify(plan.runs.map((x) => [x.cmd, x.files])), '[["root",["a.test"]],["api",["b.test"]],["api2",["b.test"]]]');
t('a file no item covers is named', testRuns([{ dir: 'apps', cmd: 'x' }], ['b.test']).orphans.join(), 'b.test');

t('logTokens falls back to usage', JSON.stringify(logTokens(`${JSON.stringify({ type: 'result', usage: { input_tokens: 1, cache_creation_input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 } })}\n`)), '{"uncached":1,"cacheWrite":2,"cacheRead":3,"output":4}');
t('logTokens with no result is null', logTokens('nope\n'), null);

// The quota guard, each case on its own ledger.
const qrun = (name, tasks, extra = {}, arms = ['--arm', 'a']) => run(['--tasks', taskSet(name, tasks), ...arms, ...flags(name)], { DESK_USAGE_DIR: join(dir, `usage-${name}`), ...extra });
const profile = (name, rows) => {
  const f = join(dir, `machine-${name}.md`);
  writeFileSync(f, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${Object.entries(rows).map(([k, v]) => `| \`${k}\` | \`${v}\` | test |`).join('\n')}\n`);
  return f;
};
setUsage(0.1);
r = qrun('q-default', [task('one', 'FIX')]);
t('DS-477 AC1 unset settings print the defaults', r.stderr.includes('quota: cap 10 points of each weekly allowance, reserve 25% (the defaults: neither is set on this computer)'), true);
t('DS-477 AC6 a run records its quota points', results(join(dir, 'q-default'))['one.a'].quota.points, 0.1);
t('DS-477 the report prints the points', /quota: Claude login default: the bench has used 0\.1 of 10 points this week, weekly use 10\.1%/.test(r.stdout), true);
t('DS-477 run.json keeps the quota', JSON.parse(readFileSync(join(dir, 'q-default', 'run.json'), 'utf8')).quota.cap, 10);

// Use of the account while the hidden tests are scored (as other sessions spend during a long wait
// for the test lock) is not the run's: the session's 1 point is, the scoring's 5 are not.
writeFileSync(join(hidden, 'tests', 'spend.sh'), `node -e "const f=process.env.STUB_USAGE,fs=require('fs'),u=JSON.parse(fs.readFileSync(f));u.used+=0.05;fs.writeFileSync(f,JSON.stringify(u))"\n${FIXED}`);
setUsage(0.1);
r = qrun('q-scoring', [task('one', 'FIX', ['tests/spend.sh'])], { STUB_STEP: '0.01' });
t('DS-1023 scoring is not in the run\'s points', results(join(dir, 'q-scoring'))['one.a'].quota?.points, 1);
t('DS-1023 the run is still scored', results(join(dir, 'q-scoring'))['one.a'].status, 'accepted');
// A charge that throws (the ledger turned unwritable during the session) still leaves the scored
// result, so a resumed bench reuses it rather than paying for the session again.
r = qrun('q-ledger', [task('one', 'FIX LOCK-LEDGER')], { STUB_LEDGER: join(dir, 'usage-q-ledger', 'bench-quota.jsonl') });
chmodSync(join(dir, 'usage-q-ledger', 'bench-quota.jsonl'), 0o644);
t('DS-1023 a failed charge stops the bench', r.status !== 0 && /EACCES|permission denied/i.test(r.stderr), true);
t('DS-1023 a failed charge keeps the scored result', results(join(dir, 'q-ledger'))['one.a']?.status, 'accepted');

// AC2, AC6, AC7: a 2-point cap, each run 1 point: two run, the third stops; after the reset it runs.
const capSet = [task('one', 'FIX'), task('two', 'FIX'), task('three', 'FIX')];
const capEnv = { DESK_MACHINE: profile('cap', { 'bench-cap-points': '2' }), STUB_STEP: '0.01' };
r = qrun('q-cap', capSet, capEnv);
t('DS-477 AC1 a set cap is not called a default', r.stderr.includes('quota: cap 2 points of each weekly allowance, reserve 25% (`bench-reserve-percent` unset, so its default)'), true);
t('DS-477 AC2 runs until the cap', calls().length, 2);
t('DS-477 AC2 stops before the run, naming account, points and cap', /stopped before three \(a\): the bench has used 2 of its 2-point cap of Claude login default's weekly allowance/.test(r.stderr), true);
t('DS-477 AC2 the stopped run is listed', /three a: not run/.test(r.stdout), true);
t('DS-477 AC6 the whole rise is the run\'s points', results(join(dir, 'q-cap'))['one.a'].quota.points, 1);
t('DS-477 AC2 the stop leaves no result to reuse', existsSync(join(dir, 'q-cap', 'runs')) && !results(join(dir, 'q-cap'))['three.a'], true);
setUsage(0.02, RESET + 7 * 24 * 3600);
r = qrun('q-cap', capSet, capEnv);
t('DS-477 AC7 after the reset only the unscored run starts', calls().length, 1);
t('DS-477 AC7 and the scored ones are reused', /one a: accepted \(reused\)/.test(r.stdout) && /three a: accepted/.test(r.stdout), true);

// AC3: 80% used leaves 20%, under the 25% reserve.
setUsage(0.8);
r = qrun('q-reserve', [task('one', 'FIX')]);
t('DS-477 AC3 under the reserve starts nothing', calls().length, 0);
t('DS-477 AC3 names the account, what is left and the reserve', /stopped before one \(a\): Claude login default has 20% of its weekly allowance left, under the 25% interactive reserve/.test(r.stderr), true);
setUsage(0.1);

// AC4: no reading, one it cannot parse, and a stale one: each stops with its reason, never as zero.
r = qrun('q-none', [task('one', 'FIX')], { STUB_PROBE: 'none' });
t('DS-477 AC4 no reading stops', calls().length === 0 && /the Claude quota is unreadable for Claude login default: no weekly reading/.test(r.stderr), true);
r = qrun('q-bad', [task('one', 'FIX')], { STUB_PROBE: 'bad' });
t('DS-477 AC4 a malformed reading stops', calls().length === 0 && /unreadable for Claude login default: its weekly reading could not be parsed/.test(r.stderr), true);
mkdirSync(join(dir, 'usage-q-stale'), { recursive: true });
const staleLog = join(dir, 'usage-q-stale', 'probe.log');
writeFileSync(staleLog, `${JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.1, resetsAt: RESET } } } })}\n`);
utimesSync(staleLog, new Date(Date.now() - 2 * 3600 * 1000), new Date(Date.now() - 2 * 3600 * 1000));
r = qrun('q-stale', [task('one', 'FIX')], { STUB_PROBE: 'silent' });
t('DS-477 AC4 a stale reading stops, naming its age', calls().length === 0 && /unreadable for Claude login default: its newest weekly reading is 120 minutes old/.test(r.stderr), true);

// AC4, AC6: an after-run probe that prints nothing leaves the before-run probe's file: that is no
// reading, never a run of 0 points, so the run stays pending and the bench stops.
rmSync(`${usageFile}.probed`, { force: true });
r = qrun('q-after', [task('one', 'FIX'), task('two', 'FIX')], { STUB_PROBE: 'first' });
rmSync(`${usageFile}.probed`, { force: true });
t('DS-477 AC6 a failed after-run probe is not 0 points', results(join(dir, 'q-after'))['one.a'].quota.points, null);
t('DS-477 AC4 a failed after-run probe stops the bench', calls().length === 1 && /the Claude quota is unreadable for Claude login default after one \(a\): no new weekly reading: the usage probe failed/.test(r.stderr), true);

// AC5: a Codex arm with no Codex reading stops before the run.
const emptyCodex = join(dir, 'codex-empty');
mkdirSync(emptyCodex);
writeFileSync(join(emptyCodex, 'auth.json'), '{"auth_mode":"chatgpt"}');
writeFileSync(join(emptyCodex, 'config.toml'), 'model = "gpt-6.1-sol"\n');
writeFileSync(join(emptyCodex, 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol' }] }));
r = qrun('q-codex', [task('one', 'FIX')], { CODEX_HOME: emptyCodex }, ['--arm', 'c=gpt-6.1-sol:high']);
t('DS-477 AC5 no Codex reading stops', calls().filter((c) => c.tool !== 'codex').length === 0 && /the Codex quota is unreadable for Codex login codex-empty: no weekly reading: the Codex usage probe exited 1/.test(r.stderr), true);
t('DS-477 AC5 the Codex usage probe ran once', calls().filter((c) => c.tool === 'codex').length, 1);

// AC8: a setting that is not a number refuses to start.
r = qrun('q-badcap', [task('one', 'FIX')], { DESK_MACHINE: profile('badcap', { 'bench-cap-points': 'ten' }) });
t('DS-477 AC8 a bad cap refuses, naming it', r.status === 2 && /`bench-cap-points` is "ten"/.test(r.stderr) && calls().length === 0, true);
r = qrun('q-badres', [task('one', 'FIX')], { DESK_MACHINE: profile('badres', { 'bench-reserve-percent': '25%' }) });
t('DS-477 AC8 a bad reserve refuses, naming it', r.status === 2 && /`bench-reserve-percent` is "25%"/.test(r.stderr) && calls().length === 0, true);

// DS-2065: a calibration and a comparison, whole: three Opus tries a task, the versioned set, and the
// levers gate's results file left as it was. test_bench_calibrate.mjs holds the rest.
const CALIBRATE = join(dirname(SCRIPT), 'bench-calibrate.mjs');
const gateFile = join(dir, 'usage-calibrate', 'bench-results.jsonl');
mkdirSync(dirname(gateFile), { recursive: true });
writeFileSync(gateFile, '{"at":"2026-12-01T00:00:00Z","arms":[]}\n');
const calEnv = { DESK_USAGE_DIR: dirname(gateFile) };
// As bench-build.mjs freezes a task. `broken` holds a test its own merged fix fails.
const frozenTask = (id, prompt, more = {}) => ({ ...task(id, prompt, ['tests/hidden.sh']), pr: 1, merge, test_commands: [{ dir: '.', cmd: 'sh run-tests.sh' }], compared: { texts: ['Done, waiting'], patterns: [], names: ['held_by'] }, ...more });
writeFileSync(join(hidden, 'tests', 'broken.sh'), 'echo "== broken\nok: 0\nFAIL the row is there: out" | sed "s/^==/\\n==/"\nexit 1\n');
const calSet = taskSet('calibrate', [frozenTask('fixed', 'FIX it'), frozenTask('broken', 'FIX it', { hidden_tests: { dir: 'hidden', files: ['tests/broken.sh'] } })]);
r = run(['run', '--tasks', calSet, '--max-budget-usd', '1'], calEnv, CALIBRATE);
t('DS-2084 AC2 too few tasks: no model runs, and it says how many more are needed', `${r.status} ${calls().length} ${/^Nothing run: 1 of 2 task\(s\) .* 20 are needed: 19 more\./m.test(r.stdout)}`, '1 0 true');
t('DS-2084 AC1 the task its own merged fix fails is left out, naming the check', /^ {2}left out broken: its merged fix fails its own hidden tests: the row is there: out$/m.test(r.stdout), true);
// The same calibration with one task enough, so the real bench is run whole.
const ONE_TASK = join(dir, 'calibrate-one.mjs');
writeFileSync(ONE_TASK, `import { calibrate, parseArgs } from ${JSON.stringify(CALIBRATE)};
const r = calibrate(parseArgs(process.argv.slice(2)), (m) => console.error(m), { min: 1 });
console.log(JSON.stringify({ kept: r.kept?.map((t) => t.id), left: r.leftOut.map((l) => l.task), halted: r.halted }));
`);
r = run(['run', '--tasks', calSet, '--max-budget-usd', '1'], calEnv, ONE_TASK);
if (r.status !== 0) console.log(r.stderr);
t('DS-2065 AC1 Opus tries each task three times', calls().map((c) => c.args[c.args.indexOf('--model') + 1]).join(' '), 'opus opus opus');
const v1 = join(dir, 'calibrated', 'v1.json');
t('DS-2065 AC1 the task it passed is saved in version 1', `${loadBenchTasks(v1).map((x) => x.id).join(' ')} ${r.stdout.trim()}`, 'fixed {"kept":["fixed"],"left":["broken"]}');
const asked = argOf(calls()[0], '-p');
t('DS-2084 AC5 the prompt gives the test command, and says other forms are refused', /^FIX it\n[^]*- `sh run-tests\.sh`\n\nAny other form is refused/.test(asked), true);
t('DS-2084 AC4 the prompt lists the texts and names the hidden tests compare', asked.includes('- `Done, waiting`') && asked.includes('`held_by`'), true);
r = run(['run', '--tasks', taskSet('hopeless', [frozenTask('hopeless', 'do nothing')]), '--max-budget-usd', '1'], calEnv, ONE_TASK);
t('DS-2084 AC3 the real bench stops at the try after the last task is lost', `${calls().length} ${r.stdout.trim()}`, '2 {"left":[],"halted":{"kept":0,"lost":1,"spent":0.02}}');
r = run(['run', '--tasks', join(dir, 'hopeless.json'), '--max-budget-usd', '1'], calEnv, ONE_TASK);
t('DS-2084 AC3 resumed, it counts the stored tries first and pays for none', `${calls().length} ${/"lost":1,"spent":0\.02/.test(r.stdout)}`, '0 true');
const oldTasks = taskSet('old', [frozenTask('old', 'FIX it', { compared: undefined })]);
r = run(['--tasks', oldTasks, '--arm', 'a=opus', '--max-budget-usd', '1'], calEnv);
t('DS-2084 AC5 a plain bench refuses a task frozen before prompts gave the test command, naming the command that freezes it again',
  `${r.status} ${calls().length} ${r.stderr.trim().endsWith(`node bench-build.mjs --set ${oldTasks} --rewrite --pr acme/widgets#1`)}`, '2 0 true');
r = run(['compare', '--tasks', v1,'--arm', 'sonnet=sonnet', '--max-budget-usd', '1'], calEnv, CALIBRATE);
t('DS-2065 AC3 a comparison on one task says the bench cannot judge, and runs nothing', `${/The bench cannot judge: 1 task\(s\) remain/.test(r.stdout)} ${calls().length}`, 'true 0');
const calRuns = join(dir, 'calibrated', JSON.parse(readFileSync(v1, 'utf8')).calibration.runs);
r = run(['--tasks', calSet, '--out', calRuns], calEnv, join(dirname(SCRIPT), 'bench-report.mjs'));
t('DS-2065 AC5 the report on what the bench itself wrote knows it for a calibration', /^A calibration run: /m.test(r.stdout), true);
t('DS-2065 AC5 the results file the gate reads is unchanged', readFileSync(gateFile, 'utf8'), '{"at":"2026-12-01T00:00:00Z","arms":[]}\n');

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all bench checks passed');
