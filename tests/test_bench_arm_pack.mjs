// suite: bench pack arm (the baseline against the same model with the start-4b pack at turn 0)
// layer: L2
// covers: desk/bin/bench-arm-pack.mjs desk/bin/bench.mjs desk/bin/bench-arm3.mjs desk/bin/bench-endpoint.mjs desk/bin/bench-report.mjs
// Also every runner the bench registers (DS-1544): each, run against stub claude and codex binaries on
// PATH, must give the command it starts every arm field the run key hashes, and keep the arm's system
// text as the run's system.md; the Fable runner, which no arm may use, must start nothing. Desk modules load only once the environment points at scratch.
import { mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync, chmodSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };

const dir = realpathSync(scratch('bench-arm-pack-test-'));
const home = join(dir, 'home');
const bin = join(dir, 'bin');
const stubLog = join(dir, 'stub.jsonl');
for (const d of [home, bin, join(dir, 'codex-home'), join(dir, 'usage')]) mkdirSync(d, { recursive: true });
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CODEX_HOME$|CLAUDE_CONFIG_DIR$|ANTHROPIC_|CLAUDE_CODE_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: home, DESK_HOME: join(dir, 'desk-home'), DESK_CONFIG_ROOT: join(dir, 'config'), DESK_USAGE_DIR: join(dir, 'usage'),
  DESK_SUBSCRIPTIONS: join(dir, 'subscriptions.md'), CODEX_HOME: join(dir, 'codex-home'), PATH: `${bin}:${process.env.PATH}`, STUB_LOG: stubLog });

// DS-1544: every runner the bench registers. Stub claude answers the usage probe with credits off and
// logs any other call's arguments; stub codex logs its arguments and writes its final message.
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
const val = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1]; };
const say = (o) => console.log(JSON.stringify(o));
if (val('-p') === 'Reply with: ok') {
  const reset = Math.floor(Date.now() / 1000) + 3 * 86400;
  say({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false,
    unifiedWindows: { five_hour: { utilization: 0.01, resetsAt: reset }, seven_day: { utilization: 0.1, resetsAt: reset } } } });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
  process.exit(0);
}
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'claude', args: a }) + '\\n');
say({ type: 'system', subtype: 'init', model: val('--model'), effort: val('--effort') });
say({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.01 });
`);
writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('fs');
const a = process.argv.slice(2);
if (a[0] === 'mcp' && a[1] === 'list') { console.log('[]'); process.exit(0); }
console.error('model: ' + a[a.indexOf('-m') + 1]);
console.error('provider: openai');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ tool: 'codex', args: a }) + '\\n');
fs.writeFileSync(a[a.indexOf('--output-last-message') + 1], 'done\\n');
`);
for (const b of ['claude', 'codex']) chmodSync(join(bin, b), 0o755);
writeFileSync(join(dir, 'codex-home', 'auth.json'), '{"auth_mode":"chatgpt"}');
writeFileSync(join(dir, 'codex-home', 'config.toml'), 'model = "gpt-6.1-sol"\n');
writeFileSync(join(dir, 'codex-home', 'models_cache.json'), JSON.stringify({ models: [{ slug: 'gpt-6.1-sol' }] }));
process.env.DESK_TEST_BENCH_BIN = bin;
await import('./bench-fixture-hook.mjs');

const { buildPack, readPack, parseArgs, PACK_ARM, PACK_HEADING, START_4B_FILES } = await import('../desk/bin/bench-arm-pack.mjs');
const { runClaude, runKey, promptFor, SYSTEM_FILE, voidStored, VOID } = await import('../desk/bin/bench.mjs');
const { runCodex, runFable, codexPrompt, CODEX_TASK_HEADING, ARMS: arm3Arms, FABLE_ARM } = await import('../desk/bin/bench-arm3.mjs');
const { ARMS: arm1Arms } = await import('../desk/bin/bench-arm1.mjs');
const { runEndpoint, endpointArms } = await import('../desk/bin/bench-endpoint.mjs');
const { loadRun } = await import('../desk/bin/bench-report.mjs');

// The pack keeps every file under its path, in order, and drops only paragraphs an earlier one holds.
const pack = buildPack([
  { path: 'a/SKILL.md', text: '# A\n\nRead the config first.\n\nA only.\n\n```\n\n```\n' },
  { path: 'b/SKILL.md', text: '# B\n\nRead  the config\nfirst.\n\nB only.\n\n```\n\n```\n\nB only.\n' },
]);
t('the pack opens with its heading', pack.startsWith(PACK_HEADING), true);
t('each file is under its own path, in order', pack.indexOf('<skill-file path="a/SKILL.md">') < pack.indexOf('<skill-file path="b/SKILL.md">'), true);
t('a paragraph an earlier file holds is dropped, whitespace aside', pack.split('Read').length - 1, 1);
t('a paragraph repeated in its own file is dropped', pack.split('B only.').length - 1, 1);
t('a paragraph with no words is never dropped', pack.split('```').length - 1, 4);
t('the rest is kept word for word', pack.includes('# B\n\nB only.'), true);

// readPack reads the listed files from the installed skills, and refuses a missing one by name.
const skills = join(dir, 'skills');
for (const p of START_4B_FILES) {
  mkdirSync(dirname(join(skills, p)), { recursive: true });
  writeFileSync(join(skills, p), `# ${p}\n\nShared rule paragraph.\n\nOwn text of ${p}.\n`);
}
const real = readPack(skills);
t('every listed file is in the pack', START_4B_FILES.every((p) => real.includes(`Own text of ${p}.`)), true);
t('the shared paragraph appears once', real.split('Shared rule paragraph.').length - 1, 1);
t('a missing skill file refuses to start, naming it', throws(() => readPack(join(dir, 'none'))), `refusing to start: the pack lists ${START_4B_FILES[0]}, which is not in ${join(dir, 'none')}`);

// The arms: the baseline under its stored name and the pack arm, both opus at medium.
const o = parseArgs(['--tasks', 'set.json', '--max-budget-usd', '2', '--total-budget-usd', '20']);
t('two arms, the baseline first', o.arms.map((a) => `${a.name}=${a.model}:${a.effort}`).join(' '), `opus=opus:medium ${PACK_ARM}=opus:medium`);
t('ten tasks by default', o.limit, 10);
t('the baseline arm takes the earlier run\'s name', parseArgs(['--tasks', 's', '--max-budget-usd', '1', '--baseline-arm', 'filed']).arms[0].name, 'filed');
t('--model runs both arms on that model, so a baseline stored under a full model id is reused', parseArgs(['--tasks', 's', '--max-budget-usd', '1', '--model', 'claude-opus-5-5']).arms.map((x) => `${x.name}=${x.model}:${x.effort}`).join(' '), `opus=claude-opus-5-5:medium ${PACK_ARM}=claude-opus-5-5:medium`);
t('a bad --model is refused', /--model must be/.test(throws(() => parseArgs(['--tasks', 's', '--max-budget-usd', '1', '--model', 'a b']))), true);
t('an --arm of its own is refused', /sets its own arms/.test(throws(() => parseArgs(['--tasks', 's', '--max-budget-usd', '1', '--arm', 'x=opus']))), true);
t('a bad --limit is refused', /--limit must be/.test(throws(() => parseArgs(['--tasks', 's', '--max-budget-usd', '1', '--limit', '0']))), true);

// The run key: an arm with no pack keys as it always did, so stored baseline runs are reused; the pack
// is part of the pack arm's key, so a changed pack is a new run.
const task = { id: 't1', base: 'a'.repeat(40), prompt: 'Ticket t1' };
const plain = { name: 'opus', model: 'opus', effort: 'medium' };
const before = createHash('sha256').update(JSON.stringify([task.base, promptFor(task, plain), 'opus', 'medium'])).digest('hex').slice(0, 12);
t('a run with no pack keeps its key', runKey(task, plain), before);
t('the pack changes the key', runKey(task, { ...plain, system: 'P1' }) !== before, true);
t('a changed pack is a new key', runKey(task, { ...plain, system: 'P1' }) !== runKey(task, { ...plain, system: 'P2' }), true);

// runClaude hands the pack to claude as a file kept in the run's folder, and nothing for an arm with none.
// An executable stub, as the other bench suites write theirs: this suite starts a process (L2).
const fake = join(dir, 'fake-claude.mjs');
writeFileSync(fake, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(join(dir, 'argv.json'))}, JSON.stringify(process.argv.slice(2)));\n`);
chmodSync(fake, 0o755);
const runDir = join(dir, 'run');
mkdirSync(runDir);
const opts = { budget: '1', timeout: 30 };
writeFileSync(join(dir, 'settings.json'), '{}');
runClaude(task, { ...plain, system: 'THE PACK' }, dir, join(dir, 'settings.json'), opts, runDir, { command: [process.execPath, fake] });
let argv = JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8'));
const at = argv.indexOf('--append-system-prompt-file');
t('the pack goes as a system prompt file', argv[at + 1], join(runDir, SYSTEM_FILE));
t('the run keeps the pack it ran with', readFileSync(join(runDir, SYSTEM_FILE), 'utf8'), 'THE PACK');
t('the prompt is the ticket alone', argv[argv.indexOf('-p') + 1], 'Ticket t1');
const bare = join(dir, 'bare');
mkdirSync(bare);
runClaude(task, plain, dir, join(dir, 'settings.json'), opts, bare, { command: [process.execPath, fake] });
argv = JSON.parse(readFileSync(join(dir, 'argv.json'), 'utf8'));
t('an arm with no pack has no system prompt file', argv.includes('--append-system-prompt-file') || existsSync(join(bare, SYSTEM_FILE)), false);

const keyFile = join(dir, 'keys', 'ep.key');
mkdirSync(dirname(keyFile));
writeFileSync(keyFile, 'sk-test-endpoint\n');
chmodSync(keyFile, 0o600);

// Every runner the bench registers, read from the arm tables the bench modules export: an arm's own
// `runner`, else the bench's default, and an unmetered provider's arm as endpointArms makes it.
const providersFile = join(dir, 'providers.json');
writeFileSync(providersFile, JSON.stringify({ providers: { kimi: { base_url: 'http://127.0.0.1:9/anthropic', key_file: keyFile } } }));
const [epArm] = endpointArms([{ name: 'ep-arm', model: 'kimi/model-under-test' }], providersFile);
const benchArms = [...arm3Arms, FABLE_ARM, ...arm1Arms, ...o.arms, epArm];
const registered = new Set(benchArms.map((a) => a.runner ?? runClaude));

// Each runner by name: the arm it runs and the binary its command ends in. One registered above and
// missing here fails the walk.
const BRIEF = 'You are working ticket t1 in a sandbox checkout with no desk config. Work the task below directly.';
const ARM_FIELDS = { effort: 'high', system: BRIEF };
const RUNNERS = {
  runClaude: { run: runClaude, tool: 'claude', arm: { name: 'claude-arm', model: 'opus' } },
  runCodex: { run: runCodex, tool: 'codex', arm: { name: 'codex-arm', model: 'gpt-6.1-sol' } },
  runFable: { run: runFable, tool: null, arm: FABLE_ARM },
  runEndpoint: { run: runEndpoint, tool: 'claude', arm: { ...epArm, model: 'kimi/model-under-test' } },
};
t('AC3 every runner the bench registers is walked', [...registered].map((f) => f.name).sort().join(' '), Object.keys(RUNNERS).sort().join(' '));
t('AC3 the walk runs the very functions the arms register', [...registered].every((f) => RUNNERS[f.name]?.run === f), true);

// Whether an argument list carries text: in an argument, or in a file an argument names.
const carries = (args, text) => args.some((x) => x.includes(text) || (x.startsWith('/') && existsSync(x) && statSync(x).isFile() && readFileSync(x, 'utf8') === text));
const lastCall = () => readFileSync(stubLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1);
for (const [name, { run, tool, arm }] of Object.entries(RUNNERS)) {
  writeFileSync(stubLog, '');
  const runIn = join(dir, `runner-${name}`);
  const wt = join(runIn, 'checkout');
  mkdirSync(join(runIn, 'out'), { recursive: true });
  mkdirSync(wt);
  writeFileSync(join(runIn, 'settings.json'), '{}');
  const full = { ...arm, ...ARM_FIELDS };
  if (!tool) {
    const why = throws(() => run(task, full, wt, join(runIn, 'settings.json'), opts, join(runIn, 'out'), { env: { ...process.env } }));
    t(`DS-2004 AC3 ${name} is refused and starts nothing`, `${/^Worker held: /.test(why)} ${readFileSync(stubLog, 'utf8').length}`, 'true 0');
    continue;
  }
  const r = run(task, full, wt, join(runIn, 'settings.json'), opts, join(runIn, 'out'), { env: { ...process.env } });
  const call = readFileSync(stubLog, 'utf8').trim() ? lastCall() : { tool: null, args: [] };
  t(`AC3 ${name} ran ${tool}`, `${call.tool}${r.ok === false ? ` (${r.why})` : ''}`, tool);
  t(`AC3 ${name} passes the prompt`, carries(call.args, promptFor(task, full)), true);
  t(`AC3 ${name} passes the model`, call.args.includes(full.model.split('/').pop()), true);
  t(`AC3 ${name} passes the effort`, call.args.some((x) => x === full.effort || x === `model_reasoning_effort="${full.effort}"`), true);
  t(`AC3 ${name} passes the system text`, carries(call.args, BRIEF), true);
  t(`AC1 ${name} keeps the system text as the run's ${SYSTEM_FILE}`, existsSync(join(runIn, 'out', SYSTEM_FILE)) && readFileSync(join(runIn, 'out', SYSTEM_FILE), 'utf8'), BRIEF);
}

// AC1/AC2: a Codex arm's brief opens its prompt, the task after it under its own heading, and an arm
// with no brief starts from the task alone, as before.
writeFileSync(stubLog, '');
const codexOut = join(dir, 'codex-out');
mkdirSync(codexOut);
runCodex(task, { ...RUNNERS.runCodex.arm, ...ARM_FIELDS }, dir, null, opts, codexOut, { env: { ...process.env } });
const codexArgs = lastCall().args;
t('AC2 the brief reaches codex at the head of its prompt, the task under its heading', codexArgs[codexArgs.indexOf('--') + 1], `${BRIEF}\n\n${CODEX_TASK_HEADING}\n\nTicket t1`);
t('AC1 a Codex arm with no brief starts from the task alone', codexPrompt(task, RUNNERS.runCodex.arm), 'Ticket t1');

// AC4: a stored result for an arm with system text, from a run folder with no system.md, is void and
// rewritten so; one with its system.md, or for an arm with none, stands. The report counts a void run
// as not run, with why.
const storedRun = (name, withSystem) => {
  const d = join(dir, 'out-void', 'runs', name);
  mkdirSync(d, { recursive: true });
  const res = { task: 't1', arm: name, status: 'accepted', why: null, model: 'model-under-test' };
  writeFileSync(join(d, 'result.json'), JSON.stringify(res));
  if (withSystem) writeFileSync(join(d, SYSTEM_FILE), BRIEF);
  return { d, res };
};
const old = storedRun('old-codex', false);
const voided = voidStored({ name: 'old-codex', system: BRIEF }, old.d, old.res);
t('AC4 a stored run with no system.md for an arm with system text is void', `${voided?.status} ${voided?.void_status}`, `${VOID} accepted`);
t('AC4 and its result.json says so', JSON.parse(readFileSync(join(old.d, 'result.json'), 'utf8')).status, VOID);
const kept = storedRun('new-codex', true);
t('AC4 one that kept its system.md stands', voidStored({ name: 'new-codex', system: BRIEF }, kept.d, kept.res), null);
const plainRun = storedRun('plain-codex', false);
t('AC4 an arm with no system text stands', voidStored({ name: 'plain-codex' }, plainRun.d, plainRun.res), null);
writeFileSync(join(dir, 'out-void', 'run.json'), JSON.stringify({ seed: 1, tasks: [{ task: 't1', runs: [
  { arm: 'old-codex', status: 'accepted', reused: true, dir: old.d }, { arm: 'new-codex', status: 'accepted', reused: true, dir: kept.d }] }] }));
const loaded = Object.fromEntries(loadRun(join(dir, 'out-void')).tasks[0].runs.map((x) => [x.arm, x]));
t('AC4 the report counts a void run as not run', `${loaded['old-codex'].status} ${loaded['new-codex'].status}`, 'not run accepted');
t('AC4 naming why', /^void: /.test(loaded['old-codex'].why), true);

if (fails) { console.log(`FAIL ${fails} check(s) failed`); process.exit(1); }
