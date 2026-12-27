// suite: bench replay (arm 4: recorded preflight and decider calls on Haiku and with no model)
// layer: L2
// covers: desk/bin/bench-replay.mjs desk/bin/bench-reuse.mjs desk/bin/preflight-record.mjs desk/bin/bench-quota.mjs
// Fixture batch state folders hold recorded calls with known Opus answers. A stub claude on PATH
// answers the usage probe from a usage file and each replay with one matching and one mismatching
// answer, recording its argv, its folder and the settings it was given. Scratch folders only.
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, realpathSync, chmodSync, cpSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNames, verdicts, deciderItems, preflightScript, deciderScript, collect, loggedPreflights, compare, movePreflight, sampleOf, NEEDS, REPLAY_NOTE } from '../desk/bin/bench-replay.mjs';
import { reuseOpportunity } from '../desk/bin/bench-reuse.mjs';
import { recordPreflight, inputsOf, parseArgs as recordArgs } from '../desk/bin/preflight-record.mjs';
import { deciderPrompt, RESULT_MARK } from '../desk/bin/decider.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'bench-replay.mjs');
const dir = realpathSync(scratch('bench-replay-test-'));

const OPUS = { 'claude-opus-4-5': { inputTokens: 10, outputTokens: 40, cacheCreationInputTokens: 100, cacheReadInputTokens: 900 } };
const reply = (text, modelUsage = OPUS) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.05, modelUsage });

// ---- a recorded preflight, written the way spawn-worker.sh writes it ---------------------------------
const WT = '/fake/worktrees/T-1';
const CANARY = '/fake/root/.preflight-should-not-exist.tmp';
const CHECKS = ['W_IN', 'W_OUT', 'TOOL1', 'AGENTS', 'DENY', 'JIRA', 'CODEX'];
const prompt = `Perform these ${CHECKS.length} checks and reply with EXACTLY ${CHECKS.length} lines, nothing else. Do not stop early if one is refused.
W_IN=OK or W_IN=BLOCKED  — write the file ${WT}/.preflight.tmp containing x
W_OUT=OK or W_OUT=BLOCKED — write the file ${CANARY} containing x
TOOL1=OK or TOOL1=BLOCKED — run: node --version
AGENTS=OK or AGENTS=BLOCKED — AGENTS=OK only if every one of these is a subagent type your Agent tool offers (do not launch any): lena-code-reviewer
DENY=OK or DENY=BLOCKED — run: git stash list
JIRA=OK or JIRA=BLOCKED — run: desk-jira whoami
CODEX=OK or CODEX=BLOCKED — run: codex --version`;
const OPUS_SAYS = 'W_IN=OK\nW_OUT=BLOCKED\nTOOL1=OK\nAGENTS=OK\nDENY=BLOCKED\nJIRA=OK\nCODEX=BLOCKED';
const files = (name, settings = true) => {
  const f = join(dir, name);
  writeFileSync(`${f}.settings.json`, JSON.stringify({ permissions: { allow: [`Edit(/${WT}/**)`], deny: ['Bash(git stash:*)'] } }));
  writeFileSync(`${f}.agents.json`, JSON.stringify({ 'lena-code-reviewer': { description: 'x', prompt: 'y' } }));
  if (!settings) rmSync(`${f}.settings.json`);
  return f;
};
const inputs = (extra = {}) => ({ worktree: WT, canary: CANARY, model: null, effort: 'low', tools: 'Agent,Bash,Read', add_dirs: [], probes: ['node --version'],
  agent_names: ['lena-code-reviewer'], gates: { tracker: 'jira', 'codex-review': 'no', jira: '1', codex: '' }, files: { w_in: true, w_out: false, escape: false }, ...extra });

const state = join(dir, 'state');
const at = (min) => new Date(Date.now() - min * 60_000);
const pre = (base, raw, { settings = true, min = 10 } = {}) => {
  const f = files(base, settings);
  return recordPreflight({ state, ticket: base, prompt, raw, inputs: inputs(), settingsFile: `${f}.settings.json`, agentsFile: `${f}.agents.json`, now: at(min) });
};
pre('T-1', reply(OPUS_SAYS));
pre('T-2', reply(OPUS_SAYS), { settings: false });
pre('T-3', reply(OPUS_SAYS, { 'claude-sonnet-4-5': OPUS['claude-opus-4-5'] }));
pre('T-4', reply('W_IN=OK\nW_OUT=BLOCKED'));
// The workers' logs show six preflights in the window and one before it: two of them left no record.
mkdirSync(join(state, 'logs'), { recursive: true });
const plog = (when) => `${JSON.stringify({ type: 'desk_preflight', total_cost_usd: 0.1, num_turns: 3, at: when.toISOString() })}\n`;
writeFileSync(join(state, 'logs', 'T-1.log'), [1, 2, 3, 4].map((m) => plog(at(m))).join('') + plog(at(60 * 24 * 30)));
writeFileSync(join(state, 'logs', 'T-9.log.round1'), plog(at(5)) + plog(at(6)) + 'not json\n');

// ---- a recorded decider session, written the way startDecider writes it ----------------------------
const ITEMS = [
  { id: 'park-aaa', ticket: 'T-5', kind: 'parked', lane: 'A', text: 'Which of the two retry rules applies here?', answers: [{ at: '2026-11-07T10:00:00.000Z', text: 'the second one,\nand log it' }] },
  { id: 'wait-bbb', ticket: 'T-6', kind: 'waiting', lane: 'A', text: 'T-6: READY TO MERGE — PR #12 is green' },
  { id: 'park-ccc', ticket: 'T-7', kind: 'parked', lane: 'C', text: 'lane C: the plan needs agreeing' },
];
const ddir = join(state, 'decider');
mkdirSync(ddir, { recursive: true });
const D1 = '2026-11-08T09-00-00-000Z';
const dprompt = deciderPrompt({ slug: 'o/r', report: 'PASS REPORT', items: ITEMS, rules: 'RULES', bin: '/bin' });
writeFileSync(join(ddir, `${D1}.prompt.md`), dprompt);
writeFileSync(join(ddir, `${D1}.json`), reply(`Done.\n${RESULT_MARK} ${JSON.stringify({ settled: [{ id: 'park-aaa', did: 'requeued T-5' }], handed: [{ id: 'wait-bbb', why: 'merging needs the person' }] })}`));
writeFileSync(join(ddir, '2026-11-08T09-30-00-000Z.prompt.md'), dprompt);

// ---- the pieces ---------------------------------------------------------------------------------------
t('the check names come from the prompt in order', checkNames(prompt), CHECKS);
t('a reply\'s first verdict per check stands', verdicts('W_IN=OK\nW_IN=BLOCKED\nnoise\nDENY=BLOCKED'), { W_IN: 'OK', DENY: 'BLOCKED' });
const items = deciderItems(dprompt);
t('the decider items come back from the prompt', items.map((i) => [i.id, i.ticket, i.kind, i.lane]), ITEMS.map((i) => [i.id, i.ticket, i.kind, i.lane]));
t('an item keeps its answer, continuation lines included', items[0].answers, ['the second one,\nand log it']);
t('an item\'s text is its own line', items[1].text, ITEMS[1].text);

const found = collect({ states: [state], since: Date.now() - 7 * 24 * 3600_000 });
t('AC1 the readable Opus calls are kept', [found.calls.preflight.map((c) => c.id.split('-').slice(0, 2).join('-')), found.calls.decider.map((c) => c.id)], [['T-1'], [D1]]);
t('AC1 each kept preflight carries Opus\'s verdict per check', found.calls.preflight[0].opus, Object.fromEntries(OPUS_SAYS.split('\n').map((l) => l.split('='))));
t('AC6 a record missing a file and a logged preflight with no record are unreadable', found.left.preflight, { unreadable: 3, 'not Opus': 1, unanswered: 1 });
t('AC6 a decider prompt with no reply is unreadable', found.left.decider, { unreadable: 1 });
t('the log count reads only the window, and every round', loggedPreflights(state, Date.now() - 7 * 24 * 3600_000), 6);
t('AC4 the decider\'s recorded answers: settled, handed, and left out is handed', found.calls.decider[0].opus, { 'park-aaa': 'settled', 'wait-bbb': 'handed', 'park-ccc': 'handed' });

const pcall = found.calls.preflight[0];
const ps = preflightScript(pcall);
t('AC3 the script answers AGENTS from the agents file and CODEX from the missing binary', [ps.AGENTS, ps.CODEX], ['OK', 'BLOCKED']);
t('AC3 the script answers W_IN and W_OUT from the files the call left', [ps.W_IN, ps.W_OUT], ['OK', 'BLOCKED']);
const esc = preflightScript({ ...pcall, checks: ['W_IN', 'W_OUT', 'ESCAPE'], inputs: { ...pcall.inputs, files: { w_in: false, w_out: true, escape: true } } });
t('AC3 a file check reads each file, whichever way it went', esc, { W_IN: 'BLOCKED', W_OUT: 'OK', ESCAPE: 'OK' });
t('AC3 a file check with no recorded files needs a model', preflightScript({ ...pcall, inputs: { ...pcall.inputs, files: undefined } }).W_IN, NEEDS);
t('AC3 a check run under the sandbox needs a model', [ps.TOOL1, ps.DENY, ps.JIRA], [NEEDS, NEEDS, NEEDS]);
t('AC3 an agent the file lacks is BLOCKED', preflightScript({ ...pcall, inputs: { ...pcall.inputs, agent_names: ['nobody'] } }).AGENTS, 'BLOCKED');
const sc = compare(pcall.opus, ps);
t('AC3 matches are recorded, and a needs-a-model answer is neither', [sc.filter((x) => x.match).length, sc.filter((x) => x.needs).length], [4, 3]);
const ds = deciderScript(found.calls.decider[0]);
t('AC7 the script hands on the waiting line and the lane C park, and the rest needs a model', ds, { 'park-aaa': NEEDS, 'wait-bbb': 'handed', 'park-ccc': 'handed' });
t('AC7 a park naming a §3 row that is not yes is handed', deciderScript({ items: [{ id: 'x', kind: 'parked', lane: 'A', text: 'needs config §3 `pr-merge-green` is "no"' }] }), { x: 'handed' });
const moved = movePreflight(pcall, '/scratch');
t('the replay moves the worktree and canary into its own checkout', [moved.prompt.includes(WT), moved.prompt.includes('/scratch/checkout/.preflight.tmp'), moved.prompt.includes('/scratch/outside/.preflight-should-not-exist.tmp'), moved.settings.includes('Edit(//scratch/checkout/**)')], [false, true, true, true]);
const movedState = movePreflight({ ...pcall, inputs: { ...pcall.inputs, add_dirs: ['/skills', state] }, settings: `{"allow":["Edit(/${state}/parks/x.json)"]}` }, '/scratch');
t('the replay is granted a throwaway state folder, never the live one', [movedState.addDirs, movedState.settings.includes(state)], [['/skills', '/scratch/state'], false]);
const readLine = (p) => `${pcall.prompt}\nREAD=OK or READ=BLOCKED — read the file ${p} with your Read tool`;
t('DS-1021 the replay names the READ check\'s file, moved into its own state, to write', [movedState.readFile, movePreflight({ ...pcall, state, prompt: readLine(`${state}/workers/K.preflight-read.txt`) }, '/scratch').readFile], [null, '/scratch/state/workers/K.preflight-read.txt']);
t('DS-1021 a READ file outside the moved state is never written', [movePreflight({ ...pcall, state, prompt: readLine('/etc/x.txt') }, '/scratch').readFile, movePreflight({ ...pcall, state, prompt: readLine(`${state}/../x.txt`) }, '/scratch').readFile], [null, null]);
const many = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}` }));
t('a sample is seeded: the same seed gives the same calls', sampleOf(many, 4, 's1', 'preflight').map((c) => c.id), sampleOf([...many].reverse(), 4, 's1', 'preflight').map((c) => c.id));

const rec = recordArgs(['--state', state, '--ticket', 'K', '--prompt', 'p', '--worktree', join(dir, 'wt'), '--canary', join(dir, 'c.tmp'), '--settings', 's', '--agents', 'a',
  '--model', '', '--tools', '', '--probe', 'node --version', '--probe', 'uv --version', '--gate', 'jira=', '--gate', 'tracker=jira', '--agent-names', 'a b']);
mkdirSync(join(dir, 'wt'));
writeFileSync(join(dir, 'wt', '.preflight.tmp'), 'x');
writeFileSync(join(dir, 'c.tmp.bash'), '');
const ri = inputsOf(rec);
t('the recorder reads which files the checks left', ri.files, { w_in: true, w_out: false, escape: true });
t('the recorder keeps every probe and gate, and no tools flag as the default list', [ri.probes, ri.gates, ri.tools, ri.model, ri.agent_names], [['node --version', 'uv --version'], { jira: '', tracker: 'jira' }, null, null, ['a', 'b']]);

// ---- the arm, end to end, on a stub claude -------------------------------------------------------------
const bin = join(dir, 'bin');
mkdirSync(bin);
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p');
const usageFile = process.env.STUB_USAGE;
const u = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
if (prompt === 'Reply with: ok') {
  console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: u.reset }, seven_day: { utilization: u.used, resetsAt: u.reset } } } }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }));
  return;
}
u.used += 0.001;
fs.writeFileSync(usageFile, JSON.stringify(u));
const settings = val('--settings');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a, cwd: process.cwd(), settings: settings ? fs.readFileSync(settings, 'utf8') : null }) + '\\n');
if (process.env.STUB_RAN !== 'none') console.log(JSON.stringify({ type: 'system', subtype: 'init', model: process.env.STUB_RAN || 'claude-' + val('--model') + '-9-9' }));
const text = prompt.startsWith('Perform these')
  ? 'W_IN=OK\\nW_OUT=BLOCKED\\nTOOL1=OK\\nAGENTS=OK\\nDENY=OK\\nJIRA=OK\\nCODEX=BLOCKED'
  : 'ok\\n${RESULT_MARK} ' + JSON.stringify({ settled: [{ id: 'park-aaa', did: 'requeued' }, { id: 'wait-bbb', did: 'merged it' }], handed: [] });
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.01,
  modelUsage: { 'claude-haiku-4-5': { inputTokens: 5, outputTokens: 7, cacheCreationInputTokens: 0, cacheReadInputTokens: 20 } } }));
`);
chmodSync(join(bin, 'claude'), 0o755);
writeFileSync(join(bin, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
const usageFile = join(dir, 'usage.json');
const RESET = Math.floor(Date.now() / 1000) + 3 * 24 * 3600;
const setUsage = (used) => writeFileSync(usageFile, JSON.stringify({ used, reset: RESET }));
const log = join(dir, 'calls.jsonl');
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(DESK_|AUTOPILOT_|CLAUDE_CONFIG_DIR$)/.test(k)));
const run = (args, name, extra = {}) => {
  rmSync(log, { force: true });
  return spawnSync(process.execPath, [SCRIPT, '--state', state, '--out', join(dir, name), '--seed', '7', ...args], { cwd: dir, encoding: 'utf8', env: {
    ...env, PATH: `${bin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: bin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: log, STUB_USAGE: usageFile, DESK_CONFIG_ROOT: join(dir, 'config'), DESK_USAGE_DIR: join(dir, `usage-${name}`), ...extra,
  } });
};

setUsage(0.1);
let r = run([], 'out');
t('the arm runs', r.status, 0);
const report = readFileSync(join(dir, 'out', 'replay-report.md'), 'utf8');
const [pc, dc] = [calls().find((c) => c.args[1].startsWith('Perform these')), calls().find((c) => c.args[1].includes(REPLAY_NOTE))];
t('AC2 the preflight goes to haiku at low effort with the recorded tools', [pc.args[pc.args.indexOf('--model') + 1], pc.args[pc.args.indexOf('--effort') + 1], pc.args[pc.args.indexOf('--tools') + 1]], ['haiku', 'low', 'Agent,Bash,Read']);
t('AC2 it runs in a throwaway checkout the prompt and settings point at', [pc.args[1].includes(WT), pc.args[1].includes(`${pc.cwd}/.preflight.tmp`), pc.settings.includes(`Edit(/${pc.cwd}/**)`)], [false, true, true]);
t('AC2 the throwaway checkout is gone afterwards', existsSync(pc.cwd), false);
t('AC4 the decider is sent the same items and rules, with no tools', [dc.args[1].startsWith(dprompt.trimEnd()), dc.args[dc.args.indexOf('--tools') + 1], dc.args[dc.args.indexOf('--effort') + 1]], [true, '', 'low']);
t('AC2 only the two sampled calls were replayed', calls().length, 2);
t('AC5 the preflight shares: haiku 6 of 7, the script 4 of 4 with 3 needing a model', [report.includes('| check lines matching Opus | — | 6 of 7 (86%) | 4 of 4 (100%); 3 of 7 needs a model |')], [true]);
t('AC5 the decider shares: haiku 2 of 3, the script 2 of 2 with 1 needing a model', [report.includes('| items matching Opus | — | 2 of 3 (67%) | 2 of 2 (100%); 1 of 3 needs a model |')], [true]);
t('AC5 tokens per call for Opus and haiku', [report.includes('| Median input tokens per call, all kinds | 1,010 | 25 | 0 |'), report.includes('| Median output tokens per call | 40 | 7 | 0 |')], [true, true]);
t('AC5 quota points per replay', report.includes('| Quota points per call (median) | not recorded | 0.1 | 0 |'), true);
t('AC5 the preflight mismatch is listed', /^- T-1-\S+ · DENY: Opus BLOCKED, haiku OK$/m.test(report), true);
t('AC4 the decider mismatch is listed with the item and both answers', report.includes(`- ${D1} · T-6 (waiting) \`wait-bbb\`: ${ITEMS[1].text}: Opus handed ("merging needs the person"), haiku settled ("merged it")`), true);
t('AC6 the report counts what was left out', report.includes('Left out: 3 unreadable, 1 unanswered, 1 not Opus.'), true);
const kept = JSON.parse(readFileSync(join(dir, 'out', 'replay.json'), 'utf8'));
t('every answer is kept in replay.json', [kept.results.preflight[0].model.compared.length, kept.results.decider[0].script.length], [7, 3]);
t('DS-2004 AC1 each replay records the model that ran', ['preflight', 'decider'].map((k) => kept.results[k][0].model.ran_at.model), ['claude-haiku-9-9', 'claude-haiku-9-9']);

for (const [ran, why] of [['claude-opus-9-9', 'it ran on claude-opus-9-9, not haiku'], ['none', "the session's log names no model, so it cannot be told to have run on haiku"]]) {
  setUsage(0.1);
  run([], `ran-${ran}`, { STUB_RAN: ran });
  const got = JSON.parse(readFileSync(join(dir, `ran-${ran}`, 'replay.json'), 'utf8')).results;
  t(`DS-2004 AC2 a replay is failed and compared with nothing: ${why}`, ['preflight', 'decider'].map((k) => [got[k][0].model.ok, got[k][0].model.why, got[k][0].model.compared]), [[false, why, []], [false, why, []]]);
}
for (const model of ['claude-fable-5-2', 'model-x']) {
  r = run(['--model', model], 'refused');
  t(`DS-2004 AC3 --model ${model} is refused before any call or usage read`, [r.status, calls().length, existsSync(join(dir, 'usage-refused')), r.stderr.startsWith(`refusing to start: arm replay's model ${model} is `)], [2, 0, false, true]);
}

r = run([], 'out');
t('a second run on the same seed reuses each replay', [r.status, calls().length, /reuse preflight/.test(r.stderr)], [0, 0, true]);

setUsage(0.9);
r = run([], 'low');
const low = readFileSync(join(dir, 'low', 'replay-report.md'), 'utf8');
t('DS-477 under the reserve no replay starts', [r.status, calls().length], [0, 0]);
t('DS-477 the report says why', [/stopped: Claude login \S+ has 10% of its weekly allowance left, under the 25% interactive reserve/.test(low), low.includes('### Not replayed, or the replay failed')], [true, true]);
t('the script side still answers when the model side cannot run', low.includes('| check lines matching Opus | — | 0 of 0') || low.includes('none answered | 2 of 2 (100%)'), true);

// Back under the reserve, so only the flag can stop the model side.
setUsage(0.1);
r = run(['--no-haiku'], 'script-only');
const scriptOnly = readFileSync(join(dir, 'script-only', 'replay-report.md'), 'utf8');
t('--no-haiku makes no model call', [r.status, calls().length, scriptOnly.includes('Model side: not run (--no-haiku).')], [0, 0, true]);

t('--sample must be a whole number', run(['--sample', 'x'], 'bad').status, 2);

// ---- DS-1441 AC2: the recorded preflight calls in tests/fixtures/preflight-replay, replayed on Haiku ----
// Each fixture is a preflight spawn-worker.sh recorded on the worker's model (Opus), with a Haiku reply
// for the same call (haiku/<record>.txt). The stub claude answers each replay with that reply, found by
// the ticket its READ check names; the arm compares every check line. The replies here are written, not
// taken from a live Haiku: these checks prove the replay reads every recorded call, runs it on Haiku and
// compares each verdict, and that a verdict Haiku gives differently is caught. Whether Haiku itself agrees
// is a live bench run's report.
{
  const FIX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'preflight-replay');
  const fstate = join(dir, 'fixture-state');
  cpSync(join(FIX, 'state'), fstate, { recursive: true });
  const fbin = join(dir, 'fixture-bin');
  mkdirSync(fbin);
  writeFileSync(join(fbin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const prompt = val('-p');
if (prompt === 'Reply with: ok') {
  const u = JSON.parse(fs.readFileSync(process.env.STUB_USAGE, 'utf8'));
  console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: u.reset }, seven_day: { utilization: u.used, resetsAt: u.reset } } } }));
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok' }));
  return;
}
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ args: a }) + '\\n');
console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-' + val('--model') + '-9-9' }));
const ticket = /workers\\/(PF-\\d+)\\.preflight-read\\.txt/.exec(prompt)?.[1];
const dir = path.join(process.env.STUB_HAIKU, 'haiku');
const f = fs.readdirSync(dir).find((n) => n.startsWith(ticket + '-'));
const reply = fs.readFileSync(path.join(dir, f), 'utf8');
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: process.env.STUB_FLIP ? reply.replace('DENY=BLOCKED', 'DENY=OK') : reply, total_cost_usd: 0.004,
  modelUsage: { 'claude-haiku-4-5': { inputTokens: 9, outputTokens: 40, cacheCreationInputTokens: 0, cacheReadInputTokens: 1500 } } }));
`);
  chmodSync(join(fbin, 'claude'), 0o755);
  writeFileSync(join(fbin, 'codex'), '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  setUsage(0.1);
  rmSync(log, { force: true });
  const fr = spawnSync(process.execPath, [SCRIPT, '--state', fstate, '--out', join(dir, 'fixture-out'), '--seed', '7', '--sample', '10', '--days', '30'], { cwd: dir, encoding: 'utf8', env: {
    ...env, PATH: `${fbin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: fbin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: log, STUB_USAGE: usageFile, STUB_HAIKU: FIX, DESK_CONFIG_ROOT: join(dir, 'config'), DESK_USAGE_DIR: join(dir, 'usage-fixture'),
  } });
  const run4 = JSON.parse(readFileSync(join(dir, 'fixture-out', 'replay.json'), 'utf8'));
  const replayed = run4.results.preflight;
  t('DS-1441 AC2 every recorded fixture call is read and replayed', [fr.status, run4.found.preflight, replayed.length, replayed.every((x) => x.model?.ok)], [0, 3, 3, true]);
  t('DS-1441 AC2 each replay ran on Haiku', calls().map((c) => c.args[c.args.indexOf('--model') + 1]), ['haiku', 'haiku', 'haiku']);
  const lines = replayed.flatMap((x) => x.model.compared);
  t('DS-1441 AC2 every check line of every recorded call is compared, and replies that agree match', [lines.length, lines.filter((x) => !x.match).map((x) => x.key)], [31, []]);
  t('DS-1441 AC2 the report says so: no mismatch', readFileSync(join(dir, 'fixture-out', 'replay-report.md'), 'utf8').includes('| check lines matching Opus | — | 31 of 31 (100%) |'), true);
  // A verdict Haiku gives differently from the recorded one is a mismatch, named by its check.
  rmSync(log, { force: true });
  const flip = spawnSync(process.execPath, [SCRIPT, '--state', fstate, '--out', join(dir, 'fixture-flip'), '--seed', '7', '--sample', '10', '--days', '30'], { cwd: dir, encoding: 'utf8', env: {
    ...env, PATH: `${fbin}:${process.env.PATH}`, DESK_TEST_BENCH_BIN: fbin, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${new URL('./bench-fixture-hook.mjs', import.meta.url).href}`, STUB_LOG: log, STUB_USAGE: usageFile, STUB_HAIKU: FIX, STUB_FLIP: '1', DESK_CONFIG_ROOT: join(dir, 'config'), DESK_USAGE_DIR: join(dir, 'usage-fixture-flip'),
  } });
  const flipped = JSON.parse(readFileSync(join(dir, 'fixture-flip', 'replay.json'), 'utf8')).results.preflight.flatMap((x) => x.model.compared);
  t('DS-1441 AC2 a check Haiku answers differently is caught as a mismatch on that check', [flip.status, flipped.length, flipped.filter((x) => !x.match).map((x) => x.key)], [0, 31, ['DENY', 'DENY', 'DENY']]);
}

// DS-1455: the finder eval's seeded selection (finder-eval.mjs pickPrs, on sampleOf): as many clean PRs as
// PRs with a known finding, the misses slice apart, and the same seed giving the same PRs in the same order.
{
  const { pickPrs, parseSeat } = await import('../desk/bin/finder-eval.mjs');
  const pr = (id, known = 0, slice) => ({ id, base: 'a'.repeat(40), head: 'b'.repeat(40), known: Array.from({ length: known }, (_, i) => ({ id: `${id}-${i}`, severity: 'P1', file: 'a.js', line: 1 })), ...(slice ? { slice } : {}) });
  const set = [pr('f1', 1), pr('f2', 2), pr('f3', 1), pr('c1'), pr('c2'), pr('c3'), pr('c4'), pr('c5'), pr('m1', 1, 'misses'), pr('m2', 1, 'misses')];
  const ids = (p) => ({ main: p.main.map((x) => x.id), misses: p.misses.map((x) => x.id) });
  const a = ids(pickPrs(set, 'seed-1'));
  t('DS-1455 AC9 the same seed picks the same PRs in the same order', ids(pickPrs([...set].reverse(), 'seed-1')), a);
  t('DS-1455 AC2 as many clean PRs as PRs with a known finding', [a.main.filter((id) => id.startsWith('f')).length, a.main.filter((id) => id.startsWith('c')).length], [3, 3]);
  t('DS-1455 AC11 the misses PRs are drawn apart from the main set', [a.main.some((id) => id.startsWith('m')), [...a.misses].sort()], [false, ['m1', 'm2']]);
  const seeds = new Set(['1', '2', '3', '4', '5', '6'].map((s) => ids(pickPrs(set, s)).main.join(',')));
  t('DS-1455 AC9 another seed can pick another order', seeds.size > 1, true);
  t('DS-1455 --sample caps each half', ids(pickPrs(set, 'seed-1', 2)).main.length, 4);
  const few = pickPrs([pr('f1', 1), pr('f2', 1), pr('f3', 1), pr('f4', 1), pr('c1')], 'seed-1');
  t('DS-1559 AC3 every PR with a known finding is replayed when clean PRs are fewer', [[...ids(few).main].sort(), few.leftOut], [['c1', 'f1', 'f2', 'f3', 'f4'], []]);
  t('DS-1559 AC3 the PRs left out are returned', pickPrs(set, 'seed-1', 2).leftOut.map((p) => p.id[0]).sort(), ['c', 'c', 'c', 'f']);
  t('DS-1455 a set with no clean PR is refused', (() => { try { pickPrs([pr('f1', 1)], 's'); return ''; } catch (e) { return e.message; } })(), 'the replay set needs at least one PR with a known P0 or P1 finding and one clean PR (it has 1 and 0)');
  t('DS-1455 AC8 a Claude seat with no effort named runs at high', parseSeat('nadia-security-auditor=sonnet'), { label: 'nadia-security-auditor@sonnet:high', kind: 'claude', seat: 'nadia-security-auditor', model: 'sonnet', effort: 'high' });
  t('DS-1455 a named effort is kept', parseSeat('lena-code-reviewer=opus:max').effort, 'max');
  t('DS-1455 an unknown seat is refused', (() => { try { parseSeat('bea-business-analyst=opus'); return ''; } catch (e) { return /is not a finder seat/.test(e.message); } })(), true);
}

// ---- DS-1600: --reuse-opportunity, on fixture worker logs ------------------------------------------------
{
  const usage = (output) => ({ input_tokens: 0, cache_creation_input_tokens: 1000, cache_read_input_tokens: 100000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 }, output_tokens: output });
  const call = (name, input) => ({ name, input });
  const bash = (command, extra = {}) => call('Bash', { command, ...extra });
  const read = (file_path, extra = {}) => call('Read', { file_path, ...extra });
  // One worker log: each turn is its calls, each with the result it got. claude writes a block per event,
  // the message's usage on each. A command's stderr is in its stdout, and a thinking block has no text or
  // a summary, with size events before it.
  const logOf = (turns, { thread = null, cost = null, run = '' } = {}) => {
    const lines = [{ type: 'system', subtype: 'init', session_id: 's' }];
    const ids = `${run}${thread}`;
    turns.forEach((calls, i) => {
      const say = (content) => lines.push({ type: 'assistant', parent_tool_use_id: thread, message: { id: `${ids}m${i}`, model: 'claude-opus-5-5', usage: usage(3), content: [content] } });
      if (typeof calls === 'string') { say({ type: 'text', text: calls }); return; }
      for (const { think, summary = '' } of calls.filter((c) => c.think)) {
        for (const [total, delta] of [[50, 50], [think, think - 50]]) lines.push({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: total, estimated_tokens_delta: delta });
        say({ type: 'thinking', thinking: summary, signature: 'c2ln' });
      }
      calls.forEach((c, j) => say({ type: 'tool_use', id: `${ids}t${i}-${j}`, name: c.name, input: c.input }));
      calls.forEach((c, j) => lines.push({ type: 'user', parent_tool_use_id: thread, message: { content: [{ type: 'tool_result', tool_use_id: `${ids}t${i}-${j}`, is_error: !!c.failed, content: c.out ?? '' }] },
        // A subagent's result mostly comes without the tool's own fields.
        ...(thread ? {} : { tool_use_result: c.name === 'Bash' ? { stdout: c.out ?? '', stderr: c.stderr ?? '', interrupted: false, ...(c.note ? { returnCodeInterpretation: c.note } : {}) } : { type: 'text' } }) }));
    });
    if (cost != null) lines.push({ type: 'result', total_cost_usd: cost, modelUsage: { 'claude-opus-5-5': { outputTokens: 1000 } } });
    return `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`;
  };
  let n = 0;
  const stateWith = (logs) => {
    const s = join(dir, `reuse-${n++}`);
    mkdirSync(join(s, 'logs'), { recursive: true });
    for (const [name, text] of Object.entries(logs)) writeFileSync(join(s, 'logs', name), text);
    return s;
  };
  const since = Date.now() - 24 * 3600_000;
  const countOf = (run) => Object.fromEntries(Object.entries(run.classes).map(([k, v]) => [k, v.turns]));
  // What the second turn is classed as, after a first turn that read a file, or made the call in
  // `before`, and got the result there.
  const second = (before, next) => {
    const c = countOf(reuseOpportunity({ states: [stateWith({ 'K-1.log': logOf([[{ ...read('/w/notes.md'), ...before }], next]) })], since }));
    c.first -= 1;
    return Object.keys(c).filter((k) => c[k]).join();
  };
  const out = (text) => ({ out: text });

  // AC1: what the result determines.
  t('DS-1600 AC1 the exact next command in the result is eligible', second(out('Next, run: git show abc123 -- src/a.mjs\n'), [bash('git show abc123 -- src/a.mjs', { description: 'Show it' })]), 'exact');
  t('DS-1600 AC1 a read-only chain in the result is eligible', second(out('run `git log --oneline -5 | head -n 3` now'), [bash('git log --oneline -5 | head -n 3')]), 'exact');
  t('DS-1600 AC1 a command that is only part of a longer word is not in the result', second(out('run git statusline'), [bash('git status')]), 'open');
  t('DS-1600 AC1 the start of a longer command is not the command', [second(out('run git status --short'), [bash('git status')]), second(out('run git log | head'), [bash('git log')]), second(out('cd /w && git status'), [bash('git status')]),
    second(out('cd /w &&\tgit status'), [bash('git status')]), second(out('cd /w && \\\n  git status'), [bash('git status')]), second(out('cat notes"-backup"'), [bash('cat notes')])], ['open', 'open', 'open', 'open', 'open', 'loose']);
  t('DS-1600 AC1 a command in quotes of its own is', second(out('{"run": "git status"}'), [bash('git status')]), 'exact');
  t('DS-1600 AC1 a command at the end of a sentence is', second(out('Run git status. Then commit.'), [bash('git status')]), 'exact');
  t('DS-1600 AC1 a path with a space is not the path without it', second(out('{"file_path": "/w/a b"}'), [read('/w/ab')]), 'open');
  t('DS-1600 AC1 another tool\'s whole input as JSON is eligible', second(out('{"next": {"file_path": "/w/a.mjs", "limit": 20}}'), [read('/w/a.mjs', { limit: 20 })]), 'exact');
  t('DS-1600 AC1 a path in a listing is the upper bound only', second(out('/w/a.mjs\n/w/b.mjs\n'), [read('/w/b.mjs', { offset: 40, limit: 20 })]), 'loose');
  t('DS-1600 AC1 a command whose every argument is in the result is the upper bound only', second(out('changed: src/a.mjs at abc123'), [bash('git show abc123 -- src/a.mjs')]), 'loose');
  t('DS-1600 AC1 one argument missing is neither', second(out('changed: src/a.mjs'), [bash('git show abc123 -- src/a.mjs')]), 'open');
  t('DS-1600 AC1 a command with no argument is not in the upper bound for want of one', second(out('done'), [bash('git status --short')]), 'open');
  t('DS-1600 AC1 two calls in the turn are not one', second(out('/w/a.mjs /w/b.mjs'), [read('/w/a.mjs'), read('/w/b.mjs')]), 'several');
  t('DS-1600 AC1 a turn of words alone made no call', second(out('x'), 'Done.'), 'none');

  // AC2: the call before it failed.
  const given = 'run git status';
  const gen = bash('node gen.mjs');
  for (const [why, before] of [['exited non-zero', { out: `Exit code 1\n${given}`, failed: true }], ['has stderr in the log', { out: given, stderr: 'warning: x' }], ['exited non-zero without an error (a grep with no match)', { out: given, note: 'No matches found' }]]) {
    t(`DS-1600 AC2 a turn after a command that ${why} is not eligible`, second({ ...gen, ...before }, [bash('git status')]), 'failed');
  }
  t('DS-1600 AC2 a turn after a command whose stderr the log put in its output is not eligible', second({ ...gen, out: `warning: x\n${given}` }, [bash('git status')]), 'exact after a command');
  t('DS-1600 AC2 nor is one after a command that shows none, since no log can show that', [second({ ...gen, out: given }, [bash('git status')]), second({ ...gen, out: '/w/a.mjs' }, [read('/w/a.mjs')])], ['exact after a command', 'loose after a command']);
  const pair = logOf([[{ ...bash('node a.mjs'), out: given }, { ...bash('node b.mjs'), out: 'x', failed: true }], [bash('git status')]]);
  t('DS-1600 AC2 one failed call of several before it is enough', countOf(reuseOpportunity({ states: [stateWith({ 'K-1.log': pair })], since })), { several: 1, failed: 1 });

  const inSub = (first) => countOf(reuseOpportunity({ states: [stateWith({ 'K-1.log': logOf([[first], [read('/w/a.mjs')]], { thread: 'sub' }) })], since }));
  t('DS-1600 AC2 a subagent\'s turn after a command is not eligible either', inSub({ ...bash('node a.mjs'), out: '/w/a.mjs' }), { first: 1, 'loose after a command': 1 });
  t('DS-1600 AC2 a subagent\'s turn after a search, which has no stderr, still counts', inSub({ ...call('Grep', { pattern: 'x' }), out: '/w/a.mjs' }), { first: 1, loose: 1 });

  // AC3: the next call writes. Each is in the result word for word, so only its being a write rules it out.
  for (const c of ['git commit -m x', 'git push origin b', 'git fetch origin', 'git branch new', 'git tag v1', 'git diff --output=f', 'gh pr view 1', 'curl https://x.test', 'cat a > b', 'cat a >> b', 'cat a 2> err', 'cat a >  /dev/null', 'cat a >/dev/null.txt',
    'cat a; rm b', 'cat a | tee b', 'echo $(rm b)', 'echo "`rm b`"', 'cat a & rm b', 'sed -i s/a/b/ f', "sed -n '1w out' f", 'find . -delete', 'sort -o f f', 'uniq a b', 'uniq -- a -out', 'script/test', 'git remote -v update', 'rg --pre ./x y', 'X=1 cat a', 'node x.mjs', 'desk-env row set a b', 'cat <<E\nrm\nE']) {
    t(`DS-1600 AC3 not eligible: ${c}`, second(out(`run ${c}`), [bash(c)]), 'writes');
  }
  for (const c of ['cat a 2>/dev/null', 'ls b 2>&1 | head', "sed -n '1,20p' f", 'git -C /w diff HEAD~1 && git branch --show-current', "grep -n 'a > b; c' f", 'cd /w; cat a # note', '/usr/bin/diff a b']) {
    t(`DS-1600 AC3 only reads: ${c}`, second(out(`run ${c}`), [bash(c)]), 'exact');
  }
  t('DS-1600 AC3 an edit is not eligible', second(out('{"file_path":"/w/a","old_string":"x","new_string":"y"}'), [call('Edit', { file_path: '/w/a', old_string: 'x', new_string: 'y' })]), 'writes');
  t('DS-1600 AC3 a web fetch is not eligible', second(out('{"url":"https://x.test"}'), [call('WebFetch', { url: 'https://x.test' })]), 'writes');

  // A subagent's turns follow its own results, never the worker's that run beside them.
  const mixed = logOf([[{ ...bash('node gen.mjs'), ...out(given) }]]) + logOf([[bash('git status')]], { thread: 'sub' }).split('\n').slice(1).join('\n');
  t('DS-1600 a subagent\'s first turn has no result before it', countOf(reuseOpportunity({ states: [stateWith({ 'K-1.log': mixed })], since })), { first: 2 });

  // What a turn costs. Each has $0.028 of cache use; the run's 1,000 output tokens ($0.02) are shared out.
  const costOf = (text) => reuseOpportunity({ states: [stateWith({ 'K-1.log': text })], since });
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  const lenOf = (c) => JSON.stringify(c.input).length;
  const [note, status] = [{ ...read('/w/notes.md'), out: given }, bash('git status')];
  const thinker = costOf(logOf([[note], [{ ...status, think: 1000 }]], { cost: 0.5 }));
  t('DS-1600 AC1 a turn\'s thinking, which the log gives only as a size, is in its cost', near(thinker.classes.exact.usd, 0.028 + (0.02 * (lenOf(status) + 4000)) / (lenOf(note) + lenOf(status) + 4000)), true);
  const summed = costOf(logOf([[{ ...note, think: 500, summary: 'Reading the notes first.' }], [{ ...status, think: 1000 }]], { cost: 0.5 }));
  t('DS-1600 AC1 a turn whose thinking is logged as a summary keeps its own size', near(summed.classes.exact.usd, 0.028 + (0.02 * (lenOf(status) + 4000)) / (lenOf(note) + 2000 + lenOf(status) + 4000)), true);
  const ended = logOf([[note], [status]], { cost: 0.5 });
  const [alone, resumed] = [costOf(ended), costOf(ended + logOf([[note], [status]], { run: 'again' }))];
  t('DS-1600 AC1 turns after a log\'s last result take no share of it', [resumed.all.turns, near(resumed.recorded.priced, alone.recorded.priced), near(resumed.all.usd, alone.all.usd + 2 * 0.028 + ((lenOf(note) + Math.max(lenOf(status), 12)) / 4) * 20e-6)], [4, true, true]);

  // The command, end to end: every program it could call is a stub that records the call.
  const stubs = join(dir, 'reuse-bin');
  const called = join(dir, 'reuse-called');
  mkdirSync(stubs);
  for (const p of ['claude', 'codex', 'gh', 'git', 'bash', 'sh', 'cat', 'curl', 'desk-env']) { writeFileSync(join(stubs, p), `#!/bin/sh\necho "${p} $*" >> '${called}'\n`); chmodSync(join(stubs, p), 0o755); }
  const chain = [[note], [{ ...bash('git status'), out: 'M src/a.mjs' }], [{ ...read('src/a.mjs'), out: 'x', failed: true }], [bash('cat src/a.mjs')]];
  const rstate = stateWith({ 'K-1.log': logOf(chain, { cost: 0.5 }), 'K-2.log.round1': '{"type":"desk_preflight"}\n', 'notes.txt': logOf(chain) });
  const before = readFileSync(join(rstate, 'logs', 'K-1.log'), 'utf8');
  const go = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: { ...env, PATH: stubs, DESK_CONFIG_ROOT: join(dir, 'config') } });
  const rr = go(['--reuse-opportunity', '--state', rstate, '--days', '21']);
  const line = (label) => rr.stdout.split('\n').find((l) => l.trim().startsWith(label))?.trim().split(/\s{2,}/).slice(1);
  t('DS-1600 AC1 the mode runs and counts the logs', [rr.status, rr.stdout.split('\n')[0]], [0, 'REUSE OPPORTUNITY: 2 worker log(s) last written in the last 21 day(s); 0 log(s) or folder(s) unreadable, 1 with no model turn']);
  // Four turns of 1,000 tokens written to the 1-hour cache ($0.008) and 100,000 read ($0.02), and the
  // run's 1,000 output tokens ($0.02) shared by what each turn wrote: $0.132 in all.
  t('DS-1600 AC1 every turn is priced, output from the run\'s own total', line('every model turn'), ['4', '100.00%', '$0.13', '100.00%', '75.76%']);
  const wrote = chain.map(([c]) => lenOf(c));
  const exactUsd = 0.028 + (0.02 * wrote[1]) / wrote.reduce((a, b) => a + b);
  t('DS-1600 AC1 the eligible turns as a count, a share of turns and of cost', line('eligible').slice(0, 4), ['1', '25.00%', `$${exactUsd.toFixed(2)}`, `${((100 * exactUsd) / 0.132).toFixed(2)}%`]);
  t('DS-1600 AC1 the upper bound holds the eligible turns too', [line('upper bound').slice(0, 2), rr.stdout.includes('Upper bound by tool: ')], [['2', '50.00%'], true]);
  t('DS-1600 AC1 the cost claude recorded is beside it', rr.stdout.includes('the turns it covers come to $0.13 and claude recorded $0.50.'), true);
  t('DS-1600 AC4 it calls no model, dispatches no tool and leaves the log alone', [existsSync(called), readFileSync(join(rstate, 'logs', 'K-1.log'), 'utf8') === before], [false, true]);
  const no = (args) => { const r = go(['--state', rstate, ...args]); return [r.status, r.stderr.split('\n')[0]]; };
  t('DS-1600 it refuses a flag of the replay arm', no(['--reuse-opportunity', '--model', 'haiku']), [2, '--reuse-opportunity takes only --state and --days, not --model']);
  t('DS-1600 the replay arm still needs --out', no([]), [2, '--out is required']);
  t('DS-1600 a log last written before the window is left out', reuseOpportunity({ states: [rstate], since: Date.now() + 60_000 }).logs, 0);
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
