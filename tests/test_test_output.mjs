// suite: test output treatments (a test or build command run once, its output shortened, its full log kept)
// layer: L2
// covers: desk/bin/test-output.mjs desk/bin/shell-parts.mjs
import { shellParts } from '../desk/bin/shell-parts.mjs';
import {
  SHOWN_MAX,
  classify,
  compact,
  findRtk,
  hookAnswer,
  ruleNames,
  treat,
  unwrapped,
} from '../desk/bin/test-output.mjs';
import { scratch } from './scratch.mjs';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'test-output.mjs');
const dir = realpathSync(scratch('test-output-test-'));
const bin = join(dir, 'bin');
mkdirSync(bin);

// ---- which commands, and in what form ----
const is = (cmd) => { const c = classify(cmd); return c ? `${c.label} | ${c.kind} | ${c.form}` : 'none'; };
t('a locked suite run is the suite run', is('~/.claude/desk/bin/with-lock.sh test --cwd . -- bash tests/run.sh test_a.mjs 2>&1'), 'tests/run.sh | test | plain');
t('a timezone run under the lock is the suite run', is('with-lock.sh test --tz America/New_York --cwd apps/web -- pnpm jest --maxWorkers=2'), 'jest | test | plain');
t('an environment prefix is not the command', is('env CI=1 npx vitest run src/a.test.ts'), 'vitest | test | plain');
t('a package script', is('pnpm --filter web test:unit --maxWorkers=2'), 'pnpm test:unit | test | plain');
t('a build', is('npm run build'), 'npm build | build | plain');
t('a typecheck through its binary', is('./node_modules/.bin/tsc --noEmit'), 'tsc | typecheck | plain');
t('one suite file', is('node tests/test_a.mjs'), 'node <one suite> | test | plain');
t('reading a test file is not running it', is('head -60 tests/run.sh; cat tests/test_a.mjs'), 'none');
t('a quoted name is not a command', is('git commit -m "run npm test; bash tests/run.sh"'), 'none');
t('a pipe cuts the output', is('bash tests/run.sh | tail -20'), 'tests/run.sh | test | piped');
t('a redirect hides it', is('bash tests/run.sh > /tmp/suite.log 2>&1'), 'tests/run.sh | test | piped');
t('and names the file it went to', classify('bash tests/run.sh > /tmp/suite.log 2>&1').files.join(), '/tmp/suite.log');
t('a silent command beside it', is('cd apps/web && npx vitest run'), 'vitest | test | beside');
t('another command\'s output with it', is('bash tests/run.sh && git status'), 'tests/run.sh | test | mixed');
t('an operator in quotes splits nothing', shellParts("rg 'a && b' x; echo hi").parts.map((p) => p.text).join(' / '), "rg 'a && b' x / echo hi");
t('a quote in a comment hides no command after it', shellParts("npm test # it's the suite\ngit status").parts.map((p) => p.text).join(' / '), 'npm test / git status');
t('nor does a comment or an escape ending in a backslash', [shellParts('npm test # x\\\ngit status'), shellParts('npm test a\\\\\ngit status')].map((s) => s.parts.length).join(), '2,2');
t('what a substitution holds splits nothing', shellParts('echo $(a; b) | c').parts.map((p) => p.text).join(' / '), 'echo $(a; b) / c');
t('an operator at the end is known', shellParts('npm test &\n').last, '&');
t('a run sent to the background is not shown whole', is('bash tests/run.sh &'), 'tests/run.sh | test | scripted');
t('nor is any redirection but 2>&1 plain', ['2>&1', '>&/tmp/suite.log', 'a>/tmp/suite.log', '&>/tmp/suite.log', '</tmp/suite.log', '2>/dev/null'].map((x) => classify(`bash tests/run.sh ${x}`).form).join(), 'plain,piped,piped,piped,piped,piped');
t('each names the file written', ['>&/tmp/suite.log', 'a>/tmp/suite.log', '&>/tmp/suite.log', '2>&1'].map((x) => classify(`bash tests/run.sh ${x}`).files.join()).join(), '/tmp/suite.log,/tmp/suite.log,/tmp/suite.log,');
t('only commands rtk pipe names have a filter', ['npx vitest run', 'pytest -q', 'tsc', 'bash tests/run.sh', 'npx jest'].map((c) => classify(c).rtk).join(), 'vitest,pytest,tsc,,');

// ---- compact ----
// tests/run.sh's output: a lock wait, progress marks, a passing suite, and a failing one when asked.
const FAILED = ['== widgets (the counter)', 'ok: 2', 'took: 1 s', 'cpu: 0.400 s', 'exit 1', 'FAIL AC1 the counter starts at one: 0 (want 1)', '', '    at count (src/widgets.mjs:4:9)', 'FAIL 1 check(s) failed'];
const suites = (n) => Array.from({ length: n }, (_, i) => ['', `== passing suite ${i}`, 'ok: 12', 'took: 3 s', 'cpu: 1.200 s']).flat();
const runSh = (failed) => [`with-lock.sh: waiting for the heavy pool (3 slots), position 2 of 2`, 'bash 5.2.37(1)-release (bash); scripts with #!/usr/bin/env bash get /bin/bash', 'up to 3 suites at once', 'done test_a.mjs 3s',
  ...suites(40), ...(failed ? ['', ...FAILED] : []), '', ...(failed ? ['FAILURES above (482 checks passed)', 'failed suites: test_widgets.mjs'] : ['all passed: 480 checks']), ''].join('\n');
const pass = compact(runSh(false), 0);
t('AC2 a passing run is its summary', pass.text, 'all passed: 480 checks');
const bad = compact(runSh(true), 1);
t('AC2 a failing run keeps the failing suite word for word', bad.text.includes(FAILED.slice(4).join('\n')), true);
t('AC2 under its heading', bad.text.startsWith(FAILED[0]), true);
t('AC2 and the failed suite\'s file', bad.text.includes('failed suites: test_widgets.mjs'), true);
t('AC2 and no passing suite', /passing suite|^ok: /m.test(bad.text), false);
t('a suite that flaked is still named', compact(runSh(false).replace('\nall passed', '\nflaked: test_b.mjs\n\nall passed'), 0).text.includes('flaked: test_b.mjs'), true);

const vitest = ' RUN  v3.2.0 /repo\n\n ✓ src/a.test.ts (3 tests) 5ms\n ✓ src/b.test.ts (2 tests) 4ms\n ❯ src/c.test.ts (2 tests | 1 failed) 9ms\n   × adds two numbers 3ms\n     → expected 3 to be 4\n\n FAIL  src/c.test.ts > adds two numbers\nAssertionError: expected 3 to be 4\n ❯ src/c.test.ts:7:15\n\n Test Files  1 failed | 2 passed (3)\n      Tests  1 failed | 6 passed (7)\n';
const v = compact(vitest, 1);
t('AC2 a Vitest failure keeps its name, error and place', [' FAIL  src/c.test.ts > adds two numbers', 'AssertionError: expected 3 to be 4', ' ❯ src/c.test.ts:7:15'].every((l) => v.text.includes(l)), true);
t('a colour code does not hide a passing file', compact(vitest.replace(' ✓ src/a', ' \x1b[32m✓\x1b[39m src/a'), 1).text.includes('src/a.test.ts'), false);
const pytest = '============ test session starts ============\nplatform linux -- Python 3.13\ncollected 3 items\n\ntests/a.py ..                [ 66%]\ntests/b.py F                 [100%]\n\n____ test_add ____\nE   assert 3 == 4\n\nFAILED tests/b.py::test_add - assert 3 == 4\n====== 1 failed, 2 passed in 0.12s ======\n';
const p = compact(pytest, 1);
t('AC2 a pytest failure keeps its name and assertion', p.text.includes('FAILED tests/b.py::test_add - assert 3 == 4') && p.text.includes('E   assert 3 == 4'), true);
t('and drops the passing file', p.text.includes('tests/a.py'), false);

t('AC3 output with no known summary is not filtered', compact('compiling\nerror: no such module\n', 1).why, 'output not recognised');
t('AC3 no output is not filtered', compact('\n', 0).why, 'no output');
t('AC3 a failure the filter cannot see is not hidden', compact(runSh(false), 137).why, 'exit 137, but no failure recognised in the output');
const odd = treat({ treatment: 'compact', output: 'compiling\nerror: no such module\n', exit: 1 });
t('AC3 the fallback shows the output unchanged', odd.shown === 'compiling\nerror: no such module', true);
t('AC3 and loses nothing', odd.lost, 0);
t('a passing test named for an error is no failure', treat({ treatment: 'compact', output: 'ok   throws TypeError: yes\nFAIL b: 1 (want 2)\n', exit: 1 }).lost, 0);

// Past the most it shows, every failing test is still named, and the rest is in the log.
const many = [...Array.from({ length: 400 }, (_, i) => `FAIL check ${i}: no (want yes)\n${'detail '.repeat(30)}${i}`), '', 'FAILURES above (3 checks passed)', 'failed suites: test_x.mjs', ''].join('\n');
const cut = treat({ treatment: 'compact', output: `\n== big\n${many}`, exit: 1 });
t('a long failure is cut to what fits', cut.shown.length <= SHOWN_MAX, true);
t('AC2 with every failed test still named', Array.from({ length: 400 }, (_, i) => cut.shown.includes(`FAIL check ${i}: no (want yes)`)).every(Boolean), true);
t('and the line the rest starts at', /read the full log from line \d+$/.test(cut.shown), true);
t('what was cut counts as lost', cut.lost > 0 && cut.checked, true);
t('each line is shown once, in its place', new Set(cut.shown.split('\n')).size === cut.shown.split('\n').length && cut.shown.startsWith('== big\nFAIL check 0: no (want yes)\ndetail '), true);
// The long line does not fit, so it and the three after it are lost: one that is part of a line shown, a
// second copy of one shown, and the summary.
const masked = treat({ treatment: 'compact', exit: 1, output: ['', '== big', 'FAIL a: 1 (want 2)', '    at count (w.mjs:4:90) in a', '    same detail', 'x'.repeat(30_000), '    at count (w.mjs:4:9', '    same detail', '', 'FAILURES above (3 checks passed)', ''].join('\n') });
t('a lost line is not found inside another, nor in an earlier copy of it', `${masked.lost} ${masked.shown.includes('same detail')}`, '4 true');
const long = treat({ treatment: 'compact', output: `\n== big\nFAIL the first: ${'x'.repeat(40_000)} (want y)\nFAIL the second: 1 (want 2)\n\nFAILURES above (3 checks passed)\n`, exit: 1 });
t('AC2 one line too long to show hides no other failure', long.shown.includes('FAIL the first: xxx') && long.shown.includes('(cut: line 3 of the full log)') && long.shown.includes('FAIL the second: 1 (want 2)') && long.shown.length <= SHOWN_MAX, true);

// ---- the run: once, its exit status, its log ----
const logDir = join(dir, 'logs');
const config = (over = {}) => { const f = join(dir, 'config.json'); writeFileSync(f, JSON.stringify({ treatment: 'compact', logDir, shim: '/tmp/x/run-test', allow: ['Bash(bash tests/run.sh:*)', 'Bash(npx vitest:*)', `Bash(bash ${dir}/*)`], deny: ['Bash(*/secret*)'], ...over })); return f; };
const counter = join(dir, 'ran');
const suite = (name, text, exit) => { const f = join(dir, name); writeFileSync(`${f}.txt`, text); writeFileSync(f, `echo x >> '${counter}'\ncat '${f}.txt' >&2\nexit ${exit}\n`); return `bash ${f}`; };
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
const run = (cmd, over, e = env) => spawnSync(process.execPath, [SCRIPT, 'run', config(over), cmd], { encoding: 'utf8', env: e });
const records = () => readFileSync(join(logDir, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

let r = run(suite('test_bad.sh', runSh(true), 3));
t('AC2 the exit status is the command\'s', r.status, 3);
t('AC2 the result says so', /\[test-output\] exit 3 · shortened \(tests\/run\.sh\)/.test(r.stdout), true);
t('AC2 the failure is shown', r.stdout.includes('FAIL AC1 the counter starts at one: 0 (want 1)'), true);
const path = /full output in (\S+)/.exec(r.stdout)?.[1];
t('AC2 the full log is byte for byte what was printed', readFileSync(path, 'utf8') === runSh(true), true);
t('AC2 the command ran once', readFileSync(counter, 'utf8'), 'x\n');
t('the run is recorded', JSON.stringify((({ exit, fallback, lost, log }) => ({ exit, fallback, lost, log: log === path }))(records()[0])), '{"exit":3,"fallback":null,"lost":0,"log":true}');
r = run(suite('test_big.sh', `\n== big\n${many}`, 1));
t('a cut result\'s log still holds everything', readFileSync(/full output in (\S+)/.exec(r.stdout)[1], 'utf8') === `\n== big\n${many}`, true);
r = run(suite('test_odd.sh', 'Segmentation fault\n', 139));
t('AC3 an unrecognised failure keeps its exit status', r.status, 139);
t('AC3 and its output', r.stdout.includes('\nSegmentation fault\n'), true);
t('AC3 and is recorded as a fallback', records().at(-1).fallback, 'output not recognised');
r = run(suite('test_ok.sh', runSh(false), 0));
t('a passing run exits 0', `${r.status} ${r.stdout.includes('all passed: 480 checks')}`, '0 true');
r = run(suite('test_none.sh', '', 0));
t('AC3 a command that prints nothing', `${r.status} ${/output shown unchanged: no output/.test(r.stdout)}`, '0 true');
writeFileSync(join(dir, 'test_signal.sh'), 'kill -TERM $$\n');
t('a command ended by a signal', run(`bash ${dir}/test_signal.sh`).status, 143);
r = run('git log');
t('the wrapper runs no other command, whoever calls it', `${r.status} ${r.stdout.trim()}`, '126 [test-output] not run: it is not a test or build command. Run it without this wrapper.');
t('nor a test the arm may not run', run('npx jest').status, 126);
writeFileSync(join(dir, 'a-file'), '');
r = run(suite('test_nolog.sh', 'still here\n', 4), { logDir: join(dir, 'a-file') });
t('with no log to write, the command still runs and shows its output', `${r.status} ${`${r.stdout}${r.stderr}`.includes('still here')}`, '4 true');

// ---- rtk, through a stub that answers as rtk 1.3.0's pipe does ----
const noRtk = { ...process.env, PATH: dir };
t('rtk missing is said, not installed', findRtk(noRtk).why, 'rtk is not on PATH');
writeFileSync(join(bin, 'rtk'), `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log(process.env.STUB_RTK === 'other' ? 'rtk 0.1.0' : 'rtk 1.3.0'); process.exit(0); }
if (process.env.STUB_RTK === 'other') { console.error('unrecognized subcommand'); process.exit(2); }
const text = require('fs').readFileSync(0, 'utf8');
if (a.includes('--passthrough') || process.env.STUB_RTK === 'same') { process.stdout.write(text); process.exit(0); }
if (process.env.STUB_RTK === 'broken') { console.error('panicked'); process.exit(1); }
if (a[2] !== 'vitest') process.exit(1);
process.stdout.write(text.split('\\n').filter((l) => /FAIL|Tests /.test(l)).join('\\n') + '\\nkept nothing in rtk: ' + process.env.RTK_RECALL + process.env.RTK_TELEMETRY_DISABLED + '\\n');
`);
chmodSync(join(bin, 'rtk'), 0o755);
t('the rtk on PATH gives its version', findRtk(env).version, '1.3.0');
t('another tool named rtk is not it', /has no working pipe command/.test(findRtk({ ...env, STUB_RTK: 'other' }).why), true);
// The command is npx vitest, so a stub npx stands for the whole run.
writeFileSync(join(dir, 'vitest.txt'), vitest);
writeFileSync(join(bin, 'npx'), `#!/bin/sh\ncat '${join(dir, 'vitest.txt')}'\nexit 1\n`);
chmodSync(join(bin, 'npx'), 0o755);
r = run('npx vitest run', { treatment: 'rtk' });
t('AC2 rtk keeps the exit status and names the failed test', `${r.status} ${r.stdout.includes('FAIL  src/c.test.ts > adds two numbers')}`, '1 true');
t('AC2 its full log is there too', readFileSync(/full output in (\S+)/.exec(r.stdout)[1], 'utf8') === vitest, true);
t('rtk sends nothing and keeps no copy of its own', r.stdout.includes('kept nothing in rtk: 01'), true);
t('each diagnostic line rtk leaves out is lost: the marked test, its detail, the error and its place', `${records().at(-1).lost} ${records().at(-1).checked}`, '4 true');
r = run('npx vitest run', { treatment: 'rtk' }, { ...env, STUB_RTK: 'broken' });
t('AC3 rtk failing keeps the output and the exit status', `${r.status} ${r.stdout.includes('AssertionError: expected 3 to be 4')}`, '1 true');
t('AC3 and records the fallback', records().at(-1).fallback, 'rtk pipe --filter vitest failed: exit 1');
run('npx vitest run', { treatment: 'rtk' }, { ...env, STUB_RTK: 'same' });
t('AC3 rtk handing the output back is a fallback', records().at(-1).fallback, 'rtk pipe --filter vitest gave the output back unchanged');
t('AC3 a command rtk has no filter for', treat({ treatment: 'rtk', output: 'x\n', exit: 0, filter: null }).fallback, 'rtk has no filter for this command');

// ---- the hook ----
const cfg = JSON.parse(readFileSync(config(), 'utf8'));
const ask = (command, over = {}, tool = 'Bash') => hookAnswer({ ...cfg, ...over }, { tool_name: tool, tool_input: { command, timeout: 5 } });
const asked = ask("bash tests/run.sh 'a b'")?.hookSpecificOutput;
t('the hook runs a plain suite through the wrapper', asked?.updatedInput.command, `'/tmp/x/run-test' 'bash tests/run.sh '\\''a b'\\'''`);
t('and the command can be read back from it', unwrapped(asked?.updatedInput.command), "bash tests/run.sh 'a b'");
t('keeping the call\'s other fields', asked?.updatedInput.timeout, 5);
t('any other command is left alone', ask('git status'), null);
t('so is another tool', ask('bash tests/run.sh', {}, 'Monitor'), null);
t('and a piped one', ask('bash tests/run.sh | tail -5'), null);
t('recorded with why', records().at(-1).left_alone, 'the command is piped, or redirected to or from a file');
// Each would run a second command, or write a file, that the arm's own rules never saw.
const smuggled = ["bash tests/run.sh # it's the suite\ngit log", 'bash tests/run.sh # x\\\ngit log', 'bash tests/run.sh a\\\\\ngit log', "bash tests/run.sh $'\\'' ; git log '", 'bash tests/run.sh\rgit log',
  'bash tests/run.sh $(git log)', 'bash tests/run.sh `git log`', 'bash tests/run.sh "$(git log)"', 'bash tests/run.sh <(git log)', 'bash tests/run.sh & git log', 'bash tests/run.sh &',
  'bash tests/run.sh >&/tmp/x/out', 'bash tests/run.sh a>/tmp/x/out', 'bash tests/run.sh &>/tmp/x/out', 'bash tests/run.sh </tmp/x/in',
  // Quotes nested in an expansion, which shellParts misreads, and text that arithmetic evaluates.
  `bash tests/run.sh "\${x:-"'"}"; git log "'"`, `bash tests/run.sh "\${x#'"'}" ; git log "\${x#'"'}"`, `bash tests/run.sh "\${x#'"'}" >/tmp/x/out "\${x#'"'}"`,
  "bash tests/run.sh ${x:='a[$(git log)]'} $[x]", "bash tests/run.sh ${x:='a[$(git log)]'} ${y:x}", 'bash tests/run.sh "${ git log; }"', 'bash tests/run.sh $HOME', 'bash tests/run.sh {a,b}', 'bash tests/run.sh "a'];
t('no command the arm\'s rules did not see is allowed through a suite\'s rule', smuggled.filter((x) => ask(x)).join(' / '), '');
t('nor run by the wrapper', smuggled.filter((x) => run(x).status !== 126).join(' / '), '');
t('words, patterns and simple quotes still are', ['bash tests/run.sh test_a.mjs 2>&1', 'npx vitest run src/**/*.test.ts --maxWorkers=2', `npx vitest -t 'adds $5 \\ "two"' "a 'b'"`].filter((x) => !ask(x)).join(' / '), '');
t('a command the arm may not run is never allowed by the hook', ask('npx jest'), null);
t('nor one it is denied', ask('bash tests/run.sh /secret/x'), null);
t('a command rtk does not support is left alone', ask('bash tests/run.sh', { treatment: 'rtk' }), null);
t('and recorded as unsupported', records().at(-1).left_alone, 'rtk has no filter for this command');
t('a rule names its command and arguments, not a longer word', ['bash tests/run.sh', 'bash tests/run.sh a', 'bash tests/run.shx'].map((c) => ruleNames(['Bash(bash tests/run.sh:*)'], c)).join(), 'true,true,false');
const hook = (input) => spawnSync(process.execPath, [SCRIPT, 'hook', config()], { input, encoding: 'utf8', env });
t('the hook answers on stdout', JSON.parse(hook(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'bash tests/run.sh' } })).stdout).hookSpecificOutput.permissionDecision, 'allow');
r = hook('not json');
t('a hook that fails blocks nothing', `${r.status} [${r.stdout}]`, '0 []');
t('a bad call is a usage error', spawnSync(process.execPath, [SCRIPT, 'run'], { encoding: 'utf8' }).status, 2);
t('each run has a log of its own', readdirSync(logDir).filter((f) => f.endsWith('.log')).length >= 8 && existsSync(path), true);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
