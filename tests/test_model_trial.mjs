// suite: the blind model trial (its fixed inputs, each activity's check, and a run on stub models)
// layer: L2
// covers: desk/bin/model-trial.mjs desk/bin/model-trial-rubric.md evals/model-trial/inputs.json
// No model is called: `claude` is a stub on PATH and `codex` one that fails.
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIVITIES, MIN_INPUTS, buildInputs, checkReply, defaultArms, logForArm, parseArgs, renderTrial, ticketFromLog, trialFigures } from '../desk/bin/model-trial.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'desk', 'bin', 'model-trial.mjs');
const dir = realpathSync(scratch('model-trial-test-'));

// The committed set.
const setText = readFileSync(join(ROOT, 'evals', 'model-trial', 'inputs.json'), 'utf8');
const set = JSON.parse(setText);
t('AC2 the set covers every activity', Object.keys(set.activities).sort().join(), [...ACTIVITIES].sort().join());
for (const [name, list] of Object.entries(set.activities)) t(`AC2 ${name} has at least ${MIN_INPUTS} inputs, each its own`, list.length >= MIN_INPUTS && new Set(list.map((i) => i.id)).size === list.length, true);
t('AC2 the set is desk-skills only', set.repo, 'bigbenjoman/desk-skills');
t('AC2 a ticket is a key and a date, never its text', [...set.activities.triage, ...set.activities.admission].every((i) => Object.keys(i).every((k) => ['id', 'kind', 'ticket', 'at', 'recorded'].includes(k))), true);
const share = (list, f) => list.filter(f).length / list.length;
t('a model that always confirms cannot match most refutations', share(set.activities.refutation, (i) => i.recorded === 'CONFIRMED') < 0.6, true);
t('nor one that always says fail most admission checks', share(set.activities.admission, (i) => i.recorded === 'fail') < 0.7, true);

// The checks.
const ref = { recorded: 'REJECTED' };
t('refutation: one verdict is read and compared', JSON.stringify(checkReply('refutation', ref, 'CONFIRMED: line 3 does it')), '{"answer":"CONFIRMED","agrees":false}');
t('refutation: both verdicts are no answer', /exactly one/.test(checkReply('refutation', ref, 'CONFIRMED or REJECTED').why), true);
const lane = (o) => checkReply('triage', { recorded: 'A' }, JSON.stringify({ lane: 'A', reason: 'r', files: ['a.txt'], ...o }), (f) => f === 'a.txt');
t('triage: the lane is compared', lane({}).agrees, true);
t('triage: a file not in the checkout is no answer', /not in the checkout: b\.txt/.test(lane({ files: ['b.txt'] }).why), true);
t('triage: no files is no answer', /names no file/.test(lane({ files: [] }).why), true);
t('admission: a verdict in a fence is read', checkReply('admission', { recorded: 'fail' }, '```json\n{"verdict":"fail","evidence":["a:1"],"confidence":0.9}\n```').agrees, true);
t('admission: a pass with no evidence is no answer', /needs evidence/.test(checkReply('admission', { recorded: 'pass' }, '{"verdict":"pass","evidence":[],"confidence":1}').why), true);
const ciLog = ['== good suite', 'ok   fine: 1', '== the bad suite', 'ok   first: 1', 'FAIL second: 2 (want 3)', '', 'FAILURES above (2 checks passed)', 'failed suites: test_bad.mjs'].map((l) => `shard 1/2\tstep\t2026-12-01T00:00:00.0000000Z ${l}`).join('\n');
const seen = logForArm(ciLog);
t('ci: the log an arm sees drops the list of failed files', /failed suites|test_bad/.test(seen), false);
t('ci: and keeps the failed suite whole and a passed one as its heading', seen.includes('ok   first: 1') && seen.includes('== good suite') && !seen.includes('ok   fine'), true);
const retried = logForArm(['== flaky suite', '-- first run', 'FAIL once: 1', '-- retry', 'FAIL twice: 2', 'failed suites: test_f.mjs'].join('\n'));
t('ci: an arm sees no failure line its check would not take', !retried.includes('FAIL once') && retried.includes('FAIL twice: 2'), true);
t('ci: a coloured failure line reaches the arm', logForArm('== red suite\n\x1b[31mFAIL red: 1\x1b[0m').includes('FAIL red: 1'), true);
const ci = { fails: { lines: ['FAIL second: 2 (want 3)', 'failed suites: test_bad.mjs'], lineSuites: ['the bad suite', null], suites: ['the bad suite', 'test_bad.mjs'] } };
t('ci: the suite by heading with its failure line passes', checkReply('ci-failure', ci, 'Failing suite: the bad suite\nFAIL second: 2 (want 3)\nBecause.').agrees, true);
t('ci: another suite is a wrong answer', checkReply('ci-failure', ci, 'Failing suite: good suite\nFAIL second: 2 (want 3)').agrees, false);
t('ci: no quoted failure line is no answer', /quotes no FAIL line/.test(checkReply('ci-failure', ci, 'Failing suite: the bad suite\nIt broke.').why), true);
t('pr-text: a missing section is no answer', /lacks the template's ## Testing/.test(checkReply('pr-text', { headings: ['## Summary', '## Testing'] }, '## Summary\nx').why), true);
t('pr-text: nothing is recorded to compare', checkReply('pr-text', { headings: ['## Summary'] }, '## Summary\nx').agrees, null);

t('the default arms add each Codex model desk may run', defaultArms({ models: ['gpt-6.1-sol', 'other', 'gpt-6-luna-x', 'gpt-6.2-terra'] }).slice(-2).join(), 'codex-6.1-sol=gpt-6.1-sol:medium,codex-6.2-terra=gpt-6.2-terra:medium'); // cut-ok: a list
t('an unreadable catalog refuses rather than dropping them', /catalog is unreadable/.test(throws(() => defaultArms({ unreadable: 'not found' }))), true);
t('an unknown activity is refused', /--activity must be one of/.test(throws(() => parseArgs(['build', '--out', 'x', '--activity', 'y']))), true);
t('--out is required', /--out is required/.test(throws(() => parseArgs(['build']))), true);

// A build from a scratch repo, triage logs and CI logs.
const home = join(dir, 'home');
mkdirSync(home);
const gitEnv = { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
for (const k of Object.keys(gitEnv)) if (/^(DESK_|JIRA_|GIT_DIR$|GIT_WORK_TREE$|AUTOPILOT_|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(k)) delete gitEnv[k];
writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n');
const repo = join(dir, 'repo');
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env: { ...gitEnv, GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z', GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z' }, encoding: 'utf8' }).trim();
mkdirSync(repo);
execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: gitEnv });
writeFileSync(join(repo, 'a.txt'), 'old\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
const base = git('rev-parse', 'HEAD');
writeFileSync(join(repo, 'a.txt'), 'new\n');
git('commit', '-q', '-am', 'feat: new\n\nCo-Authored-By: Someone <x@example.com>');
const merge = git('rev-parse', 'HEAD');
const state = join(dir, 'state');
mkdirSync(join(state, 'triage'), { recursive: true });
const triageLog = (key, text) => writeFileSync(join(state, 'triage', `${key}.log`), [
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', input: { command: 'desk-jira get T-999' } }, { type: 'tool_use', id: 'b', input: { command: `desk-jira get ${key}; echo; desk-jira comments ${key}` } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'another ticket' }, { type: 'tool_result', tool_use_id: 'b', content: [{ text }] }] } }].map((l) => JSON.stringify(l)).join('\n'));
const nums = Array.from({ length: MIN_INPUTS }, (_, i) => i + 1);
for (const n of nums) triageLog(`T-${n}`, `key: T-${n}\nChange a.txt`);
const at = '2026-12-02T00:00:00Z';
const small = { repo: 'acme/mine', activities: {
  refutation: nums.map((n) => ({ id: `r${n}`, head: base, recorded: n % 2 ? 'CONFIRMED' : 'REJECTED', finding: `P1 a.txt:1: finding ${n}` })),
  triage: nums.map((n) => ({ id: `t${n}`, ticket: `T-${n}`, at, recorded: 'A' })),
  admission: nums.map((n) => ({ id: `s${n}`, kind: 'scope', ticket: `T-${n}`, at, recorded: 'pass' })),
  'ci-failure': nums.map((n) => ({ id: `c${n}`, run: n, recorded: ['test_bad.mjs'] })),
  'pr-text': nums.map((n) => ({ id: `p${n}`, base, merge })) } };
const inputs = join(dir, 'inputs.json');
writeFileSync(inputs, JSON.stringify(small));
const out = join(dir, 'out');
const deps = { root: repo, state, main: 'main', ghLog: () => ciLog, others: ['elsewhere'] };
const o = { out, inputs, activities: [...ACTIVITIES] };
const built = buildInputs(o, deps);
const tasksOf = (a) => JSON.parse(readFileSync(join(out, a, 'tasks.json'), 'utf8')).tasks;
t('AC2 every activity is built', built.map((b) => b.inputs).join(), ACTIVITIES.map(() => MIN_INPUTS).join());
t('AC2 building again gives the same set', JSON.stringify(buildInputs(o, deps)), JSON.stringify(built));
t('a ticket is read from its own triage reading', ticketFromLog(readFileSync(join(state, 'triage', 'T-3.log'), 'utf8'), 'T-3') === 'key: T-3\nChange a.txt', true);
t('no arm is told the recorded answer, and the scorer is', tasksOf('triage').every((x) => !/recorded answer/.test(x.ask) && /recorded answer is A\]/.test(x.prompt)), true);
t('a co-author trailer is not in the ask', /Someone/.test(tasksOf('pr-text')[0].ask), false);
triageLog('T-1', 'key: T-1\nAs Elsewhere does it');
t('AC2 a ticket naming another repo is left out, and too few inputs write nothing', /triage has 19 usable inputs and needs 20/.test(throws(() => buildInputs({ ...o, out: join(dir, 'out2'), activities: ['triage'] }, deps))) && !existsSync(join(dir, 'out2', 'triage')), true);
writeFileSync(inputs, JSON.stringify({ ...small, activities: { refutation: small.activities.refutation.map((x) => ({ ...x, finding: 'changed' })) } }));
t('AC2 a built set is fixed: a build that differs is refused', /The set is fixed/.test(throws(() => buildInputs({ ...o, activities: ['refutation'] }, deps))), true);

// A run on stub models, over four of the inputs: opus answers at once, haiku first says both verdicts, then one.
writeFileSync(join(out, 'refutation', 'tasks.json'), JSON.stringify({ tasks: tasksOf('refutation').slice(0, 4) })); // cut-ok: a list
const bin = join(dir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const say = (o) => console.log(JSON.stringify(o));
const prompt = val('-p');
if (prompt === 'Reply with: ok') {
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: ${Math.floor(Date.now() / 1000) + 259200} }, seven_day: { utilization: 0.1, resetsAt: ${Math.floor(Date.now() / 1000) + 259200} } } } });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
  return;
}
const model = val('--model');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ model, prompt, text: fs.readFileSync('a.txt', 'utf8'), commits: require('child_process').execSync('git log --oneline --all').toString().trim().split('\\n').length, settings: JSON.parse(val('--settings')) }) + '\\n');
say({ type: 'system', subtype: 'init', model: 'claude-' + model + '-9-9' });
const again = prompt.includes('An earlier answer could not be used');
say({ type: 'result', subtype: 'success', is_error: false, result: model === 'haiku' && !again ? 'CONFIRMED or REJECTED' : 'CONFIRMED: a.txt says so, says claude-' + model + '-9-9', total_cost_usd: 0.01, modelUsage: { m: { inputTokens: 10, outputTokens: 20, cacheCreationInputTokens: 30, cacheReadInputTokens: 40 } } });
`, { mode: 0o755 });
writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
mkdirSync(join(dir, 'queue'));
const log = join(dir, 'calls.jsonl');
writeFileSync(log, '');
const env = { ...gitEnv, PATH: `${bin}:${process.env.PATH}`, STUB_LOG: log, DESK_REPO_ROOT: repo, DESK_AUTOPILOT_STATE: state, DESK_QUEUE: join(dir, 'queue', 'queue.json'), DESK_CONFIG_ROOT: join(dir, 'config'), DESK_USAGE_DIR: join(dir, 'usage'), DESK_SUBSCRIPTIONS: join(dir, 'subscriptions.md') };
const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8', env });
const arms = ['--activity', 'refutation', '--arm', 'opus=opus:medium', '--arm', 'haiku=haiku'];
let r = run('run', '--out', out, ...arms, '--max-budget-usd', '1', '--total-budget-usd', '50', '--seed', '1');
if (r.status !== 0) console.log(r.stderr);
t('AC2 every arm runs every input', [r.status, /refutation: 8 answer\(s\)/.test(r.stdout)].join(), '0,true');
const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
t('AC2 on the same text, at the input\'s commit, with nothing later to read', calls.every((c) => c.text === 'old\n' && c.commits === 1), true);
t('an arm cannot edit, or read the trial folder, desk\'s records or the inputs file', calls.every((c) => ['Edit', ...[out, state, join(dir, 'queue'), realpathSync(ROOT)].map((d) => `Read(/${d}/**)`)].every((x) => c.settings.permissions.deny.includes(x))), true);
const providers = join(dir, 'providers.json');
writeFileSync(join(dir, 'go.key'), 'k\n', { mode: 0o600 });
writeFileSync(providers, JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://go.example/v1', key_file: 'go.key' }, 'vercel-token-pass': { base_url: 'https://pass.example', key_file: 'go.key' } } }));
const go = run('run', '--out', out, '--activity', 'refutation', '--arm', 'k=opencode-go/kimi-k3.1-pro', '--max-budget-usd', '1', '--providers', providers);
t('an OpenCode Go arm is refused where the repo\'s config does not name its model', go.status === 2 && /refusing to start: arm k would send acme\/mine's work to OpenCode Go, and config §3 opencode-go/.test(go.stderr), true);
const pass = run('run', '--out', out, '--activity', 'refutation', '--arm', 'p=vercel-token-pass/zai/glm-5.3', '--max-budget-usd', '1', '--providers', providers);
t('and so is a Vercel Token Pass arm', pass.status === 2 && /refusing to start: arm p would send acme\/mine's work to Vercel Token Pass, and config §3 vercel-token-pass/.test(pass.stderr), true);
const results = readdirSync(join(out, 'refutation', 'runs')).map((d) => JSON.parse(readFileSync(join(out, 'refutation', 'runs', d, 'result.json'), 'utf8')));
const of = (arm) => results.filter((x) => x.arm === arm);
t('AC3 rounds to clean are recorded', [of('opus').every((x) => x.rounds === 1), of('haiku').every((x) => x.rounds === 2 && x.clean)].join(), 'true,true');
t('AC3 and wall-clock time and the model that ran', results.every((x) => typeof x.seconds === 'number' && /-9-9$/.test(x.ran_at.model)), true);
t('a second round\'s cost and tokens add up', [of('haiku')[0].cost, of('haiku')[0].tokens.output].join(), '0.02,40');
const before = calls.length;
r = run('run', '--out', out, ...arms, '--max-budget-usd', '1', '--total-budget-usd', '50', '--seed', '1');
t('a stopped trial carries on: a written run is reused', [r.status, readFileSync(log, 'utf8').trim().split('\n').length].join(), `0,${before}`);
for (const [arm, why] of [['f=claude-fable-5-2', 'is Fable'], ['x=model-x', 'is of no family'], ['none', 'names no model']]) {
  t(`a Claude arm that ${why} is refused before any call`, run('run', '--out', out, '--activity', 'refutation', '--arm', arm, '--max-budget-usd', '1').stderr.includes(why) && readFileSync(log, 'utf8').trim().split('\n').length === before, true);
}

const blind = spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'bench-blind.mjs'), 'export', '--tasks', join(out, 'refutation', 'tasks.json'), '--out', join(out, 'refutation')], { cwd: repo, encoding: 'utf8', env });
const sheetText = existsSync(join(out, 'refutation', 'blind', 'sheets', 'r1.md')) ? readFileSync(join(out, 'refutation', 'blind', 'sheets', 'r1.md'), 'utf8') : blind.stderr;
t('AC3 bench-blind makes a sheet per input, with the recorded answer and no model name', [blind.status, /recorded answer is CONFIRMED/.test(sheetText), /haiku|opus/i.test(sheetText), /## Answer B/.test(sheetText)].join(), '0,true,false,true');
const figures = trialFigures(join(out, 'refutation'));
t('AC3 the report counts what matches the record and what was rightly confirmed', figures.map((f) => `${f.arm} ${f.agrees}/${f.compared} ${f.confirmed} ${f.rounds}`).join(), 'haiku 2/4 2 2,opus 2/4 2 1');
t('and shows an unscored arm as not scored', /\| haiku \| claude-haiku-9-9 \| 4 of 4 \| 0 \| 4 \| 2 \| 2 of 4 \| 2 \|.*not scored \|/.test(renderTrial([{ activity: 'refutation', figures }])), true);
t('a Codex arm only ChatGPT scored shows no blind score', /only its own vendor scored it/.test(renderTrial([{ activity: 'refutation', figures: figures.map((f) => ({ ...f, ownVendor: true, score: { mean: 5, n: 4 } })) }])), true);
rmSync(join(out, 'refutation'), { recursive: true });

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
console.log('all model trial checks passed');
