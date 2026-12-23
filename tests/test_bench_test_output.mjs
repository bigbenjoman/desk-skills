// suite: bench test-output arms (the baseline against the same model with test output shortened two ways)
// layer: L2
// covers: desk/bin/bench-test-output.mjs desk/bin/test-output.mjs desk/bin/bench.mjs
// A stub claude on PATH, which runs one test command as Claude Code would: through the PreToolUse hook its
// settings name, where they name one. No paid call is made, and no rtk but the stub is reached.
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { armRows, judge, parseArgs, rtkWhy, transcriptUse } from '../desk/bin/bench-test-output.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'bench-test-output.mjs');
const dir = realpathSync(scratch('bench-test-output-test-'));
const home = join(dir, 'home');
mkdirSync(home);
const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(gitEnv)) if (/^(DESK_|JIRA_|GIT_DIR$|GIT_WORK_TREE$|CLAUDE_CONFIG_DIR$)/.test(k)) delete gitEnv[k];
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');

// A repo whose suite prints as tests/run.sh does: thirty passing suites, and the one under test.
const repo = join(dir, 'repo');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env: gitEnv, encoding: 'utf8' }).trim();
mkdirSync(join(repo, 'tests'), { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
writeFileSync(join(repo, 'src.txt'), 'old\n');
writeFileSync(join(repo, 'tests', 'run.sh'), `i=0; while [ $i -lt 30 ]; do printf '\\n== suite %s\\nok: 3\\ntook: 1 s\\ncpu: 0.100 s\\n' $i; i=$((i + 1)); done
printf '\\n== source\\nok: 1\\ntook: 1 s\\ncpu: 0.100 s\\n'
if grep -q new src.txt; then printf '\\nall passed: 91 checks\\n'; else printf 'exit 1\\nFAIL the source is new: old (want new)\\n\\nFAILURES above (90 checks passed)\\nfailed suites: test_source.sh\\n'; exit 1; fi
`);
git('add', '-A');
git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');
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
| Unit tests | \`bash tests/run.sh\` |
`);

const setDir = join(dir, 'set');
mkdirSync(join(setDir, 'hidden', 'tests'), { recursive: true });
writeFileSync(join(setDir, 'hidden', 'tests', 'test_source.sh'), '# run by tests/run.sh\n');
const task = (id, prompt) => ({ id, repo: 'acme/widgets', base, prompt, hidden_tests: { dir: 'hidden', files: ['tests/test_source.sh'] } });
const set = join(setDir, 'tasks.json');
const tasks = (...list) => writeFileSync(set, JSON.stringify({ tasks: list }));
tasks(task('fix', 'make the source new. FIX'), task('nofix', 'leave the source alone'));

const bin = join(dir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs = require('fs');
const { spawnSync } = require('child_process');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p');
const say = (o) => console.log(JSON.stringify(o));
if (prompt === 'Reply with: ok') {
  const reset = Math.floor(Date.now() / 1000) + 3 * 86400;
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: reset }, seven_day: { utilization: 0.1, resetsAt: reset } } } });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
  process.exit(0);
}
const settings = JSON.parse(fs.readFileSync(val('--settings'), 'utf8'));
const system = val('--append-system-prompt-file');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ model: val('--model'), effort: val('--effort'), system: system && fs.readFileSync(system, 'utf8'), dirs: settings.permissions.additionalDirectories }) + '\\n');
say({ type: 'system', subtype: 'init', model: val('--model'), effort: val('--effort') });
if (process.env.STUB_CRASH) process.exit(1);
let n = 0;
const use = (name, input) => { n += 1; say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't' + n, name, input }] } }); return 't' + n; };
const back = (id, text, failed) => say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text, ...(failed ? { is_error: true } : {}) }] } });
function bash(command) {
  const id = use('Bash', { command });
  let input = { command };
  for (const h of (settings.hooks?.PreToolUse ?? []).flatMap((m) => m.hooks).filter((x) => x.command.includes('test-output.mjs'))) {
    const r = spawnSync('sh', ['-c', h.command], { input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: input }), encoding: 'utf8' });
    const answer = r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput : null;
    if (answer?.permissionDecision === 'allow') input = answer.updatedInput;
  }
  const r = spawnSync('bash', ['-c', input.command], { encoding: 'utf8' });
  const text = (r.status ? 'Exit code ' + r.status + '\\n' : '') + r.stdout + r.stderr;
  back(id, text, r.status !== 0);
  return text;
}
const first = bash('bash tests/run.sh');
const log = /full output in (\\S+)/.exec(first);
if (log) { back(use('Read', { file_path: log[1] }), fs.readFileSync(log[1], 'utf8')); } else bash('bash tests/run.sh');
if (prompt.includes('FIX')) { back(use('Write', { file_path: 'src.txt' }), 'ok'); fs.writeFileSync('src.txt', 'new\\n'); }
bash('bash tests/run.sh');
bash('bash tests/run.sh | tail -3');
say({ type: 'result', subtype: 'success', is_error: false, result: 'done', duration_ms: 60000, ...(process.env.STUB_NO_COST ? {} : { total_cost_usd: 0.5 }),
  modelUsage: { m: { inputTokens: log ? 10 : 100, outputTokens: 20, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 } } });
`);
// The Codex usage probe never reaches a real binary.
writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 1\n');
for (const b of ['claude', 'codex']) chmodSync(join(bin, b), 0o755);

const out = join(dir, 'out');
const stubLog = join(dir, 'calls.jsonl');
const calls = () => (existsSync(stubLog) ? readFileSync(stubLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
mkdirSync(join(dir, 'locks'));
// Only the stub folder and the system's own tools: an rtk installed on this machine is not reached.
const PATH = [bin, dirname(process.execPath), ...process.env.PATH.split(':')].filter((p) => !existsSync(join(p, 'rtk'))).join(':');
const run = (args, extra = {}) => {
  rmSync(stubLog, { force: true });
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...gitEnv, PATH, DESK_TEST_BENCH_BIN: bin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: stubLog, DESK_CONFIG_ROOT: configRoot,
    DESK_LOCK_DIR: join(dir, 'locks'), DESK_USAGE_DIR: join(dir, 'usage'), DESK_SUBSCRIPTIONS: join(dir, 'subscriptions.md'), ...extra } });
};
const flags = ['--tasks', set, '--out', out, '--max-budget-usd', '1', '--total-budget-usd', '20', '--seed', '7'];

// ---- the first invocation fails every run, the second makes them again ----
let r = run(flags, { STUB_CRASH: '1' });
t('a bench whose runs fail still reports', r.status, 0);
t('AC4 with no task accepted there is no cost per accepted task', /API-equivalent cost per accepted task \| no task accepted/.test(r.stdout), true);
// A failing run treated before one of those attempts crashed, two of its lines lost.
const runFolder = (start) => join(out, 'runs', readdirSync(join(out, 'runs')).find((d) => d.startsWith(start)));
writeFileSync(join(runFolder('nofix.compact.'), 'test-logs', 'runs.jsonl'), `${JSON.stringify({ exit: 1, lost: 2, checked: true, fallback: null })}\n`);
r = run(flags, { STUB_NO_COST: '' });
if (r.status !== 0) console.log(r.stderr);
t('AC4 the comparison runs', r.status, 0);
const made = calls();
t('AC4 the baseline and compact each ran both tasks, and rtk none', made.length, 4);
t('AC4 every run had one model and effort', [...new Set(made.map((c) => `${c.model} ${c.effort}`))].join(), 'opus medium');
t('the treated runs alone are told of the shortened output', made.filter((c) => /shortened result/.test(c.system ?? '')).length, 2);
t('and may read its logs', made.filter((c) => c.dirs.some((d) => d.endsWith('/test-logs'))).length, 2);

const { arms, stops } = armRows(out);
const [b, c] = [arms.get('opus'), arms.get('compact')];
t('AC4 acceptance comes from the same hidden tests', `${[...b.status].join()} / ${[...c.status].join()}`, 'fix,accepted,nofix,rejected / fix,accepted,nofix,rejected');
t('AC4 failed attempts count, though made again', `${b.failed} ${c.failed}`, '2 2');
t('AC4 a failed attempt with no cost is missing, not free', JSON.stringify(c.cost), '{"sum":1,"missing":2,"of":4}');
t('AC4 retries: the suite run again with nothing edited', `${b.reruns} ${c.reruns}`, '3 1');
t('AC4 fallback reads of the full log', `${b.logReads} ${c.logReads}`, '0 2');
t('the hook treated each plain suite run, a failed attempt\'s included', `${c.treated} ${c.failing}`, '5 4');
t('and lost no line but the two that attempt lost', `${c.lost} ${c.unchecked}`, '2 0');
t('a piped run is left alone, with why', JSON.stringify([...c.leftAlone]), '[["the command is piped, or redirected to or from a file",2]]');
t('AC4 elapsed time is each session\'s own, on both sides', `${b.minutes} ${c.minutes}`, '1 1');
t('AC4 the model and effort are those the session\'s log names', [...b.madeAt.values(), ...c.madeAt.values()].join(), Array(4).fill('opus at medium').join());
t('AC4 rtk missing stops its arm alone, with why', stops.get('rtk'), 'unavailable: rtk is not on PATH');

const runDir = runFolder('nofix.compact.');
t('AC2 a treated run keeps its full logs', readdirSync(join(runDir, 'test-logs')).filter((f) => f.endsWith('.log')).length, 2);
t('AC2 the model saw the failure and the exit status', /Exit code 1[^"]*FAIL the source is new: old \(want new\)[^"]*exit 1 · shortened/.test(readFileSync(join(runDir, 'transcript.jsonl'), 'utf8')), true);

t('AC4 the report shows cost with what is missing', /API-equivalent cost per accepted task \| at least \$1\.00 \(cost missing for 2 of 4 attempt\(s\)\) \| at least \$1\.00/.test(r.stdout), true);
t('AC4 too few pairs is insufficient evidence', /compact: insufficient evidence: .* over 2 pair\(s\) \(bar 20% over 12\)/.test(r.stdout), true);
t('AC4 rtk reads unavailable', r.stdout.includes('rtk: stopped: unavailable: rtk is not on PATH'), true);
t('the report says these are not Stage 4b sessions', r.stdout.includes('not Stage 4b sessions'), true);
const again = run(['report', '--tasks', set, '--out', out]);
t('report prints it again and runs nothing', `${again.status} ${again.stdout.startsWith('TEST-OUTPUT TREATMENTS')} ${r.stdout.endsWith(again.stdout)} ${calls().length}`, '0 true true 0');
const reused = run(flags);
t('a scored run is reused, not paid for again', `${reused.status} ${reused.stdout.endsWith(again.stdout)} ${calls().length}`, '0 true 0');

// ---- rtk there, with no filter for this repo's suite ----
writeFileSync(join(bin, 'rtk'), '#!/bin/sh\n[ "$1" = --version ] && echo "rtk 1.3.0" || cat\n');
chmodSync(join(bin, 'rtk'), 0o755);
const rtkRun = spawnSync(process.execPath, [SCRIPT, ...flags], { cwd: dir, encoding: 'utf8', env: { ...gitEnv, PATH: `${bin}:${PATH}`, DESK_TEST_BENCH_BIN: bin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: stubLog, DESK_CONFIG_ROOT: configRoot, DESK_LOCK_DIR: join(dir, 'locks'), DESK_USAGE_DIR: join(dir, 'usage') } });
t('AC4 rtk with nothing it supports spends nothing and names the commands', rtkRun.stdout.includes('rtk: stopped: unsupported commands: rtk 1.3.0 has no filter for bash tests/run.sh') && calls().length === 0, true);
t('one command it supports is enough', rtkWhy({ version: '1.3.0' }, ['bash tests/run.sh', 'npx vitest run']), null);

// ---- the bar ----
const each = (n, v) => new Map(Array.from({ length: n }, (_, i) => [`t${i}`, v]));
const arm = (over = {}, n = 12, input = 100) => ({ status: each(n, 'accepted'), input: each(n, input), madeAt: each(n, 'm at medium'), lost: 0, unchecked: 0, failing: 3, treated: 9, ...over });
const was = arm();
const verdict = (over, n, input) => judge(was, arm(over, n, input)).verdict;
t('20% less over 12 pairs, nothing lost, is met', verdict({}, 12, 80), 'met');
t('less than 20% is not met', verdict({}, 12, 81), 'not met');
t('AC4 a pair made on another model is insufficient evidence', verdict({ madeAt: new Map([...was.madeAt, ['t0', 'n at medium']]) }, 12, 50), 'insufficient evidence');
t('AC4 so is one whose log names no model', verdict({ madeAt: new Map([...was.madeAt, ['t0', null]]) }, 12, 50), 'insufficient evidence');
t('and a failure whose lost lines cannot be counted', verdict({ unchecked: 1 }, 12, 50), 'insufficient evidence');
t('a lost diagnostic line is not met', verdict({ lost: 1 }, 12, 50), 'not met');
t('a task fewer accepted is not met', verdict({ status: new Map([...was.status, ['t0', 'rejected']]) }, 12, 50), 'not met');
t('nor is one that failed instead', verdict({ status: new Map([...was.status, ['t0', 'failed']]) }, 12, 50), 'not met');
t('11 pairs is insufficient evidence', verdict({}, 11, 50), 'insufficient evidence');
t('so is a treatment that never ran', verdict({ treated: 0, failing: 0 }, 12, 50), 'insufficient evidence');
t('and one that met no failing command', verdict({ failing: 0 }, 12, 50), 'insufficient evidence');

const say = (id, name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const gave = (id, content = 'ok', failed = false) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: failed }] } });
const NPM = { command: 'npm test' }, LOG = { file_path: '/tmp/x/test-logs/1.log' };
const used = (...lines) => { const u = transcriptUse(lines.join('\n')); return `${u.runs} ${u.reruns} ${u.logReads}`; };
t('a run after an edit is not a retry', used(say('1', 'Bash', NPM), gave('1'), say('2', 'Edit', { file_path: 'a' }), gave('2'), say('3', 'Bash', NPM), gave('3'), say('4', 'Bash', NPM), say('4', 'Bash', NPM), gave('4', 'Exit code 1\nno', true)), '3 1 0');
const DENY = 'Permission to use Bash has been denied because';
t('AC4 a refused command is no run or retry, nor one the wrapper refused, nor one with no result', used(say('1', 'Bash', NPM), gave('1'), say('2', 'Bash', NPM), gave('2', DENY, true), say('3', 'Bash', NPM), gave('3', 'Exit code 126\n[test-output] not run: x', true), say('4', 'Bash', NPM)), '1 0 0');
t('AC4 a read of the full log that failed is no fallback read', used(say('1', 'Read', LOG), gave('1'), say('2', 'Read', LOG), gave('2', 'File does not exist.', true)), '0 0 1');

// ---- the arguments ----
const o = parseArgs(['--tasks', set, '--max-budget-usd', '2']);
t('twelve tasks and opus at medium by default', `${o.limit} ${o.arms.map((a) => `${a.name}=${a.model}:${a.effort}`).join()}`, '12 opus=opus:medium');
t('a paid run needs its budget', /--max-budget-usd/.test(throws(() => parseArgs(['--tasks', set]))), true);
t('a report does not', parseArgs(['report', '--tasks', set]).report, true);
t('an --arm of its own is refused', /sets its own arms/.test(throws(() => parseArgs(['--tasks', set, '--max-budget-usd', '1', '--arm', 'x']))), true);
t('the baseline cannot take a treatment\'s name', /--baseline-arm cannot be rtk/.test(throws(() => parseArgs(['--tasks', set, '--max-budget-usd', '1', '--baseline-arm', 'rtk']))), true);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
