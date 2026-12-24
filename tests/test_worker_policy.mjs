// suite: DS-1856 permanent worker model exclusion
// layer: L2
// covers: desk/bin/worker-policy.mjs desk/bin/spawn-worker.sh desk/bin/codex-exec.mjs desk/bin/pass/start-login.mjs desk/bin/pass/spawn-loop.mjs desk/bin/usage-limit.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendCloud, startCloud } from '../desk/bin/cloud-worker.mjs';
import { claudeReviewCall, codexExec, execArgs } from '../desk/bin/codex-exec.mjs';
import { decideUsageLimit } from '../desk/bin/pass/advance.mjs';
import { decideSpawn } from '../desk/bin/pass/spawn-loop.mjs';
import { preflight } from '../desk/bin/pass/start-login.mjs';
import { usageLimit } from '../desk/bin/usage-limit.mjs';
import { probeNow } from '../desk/bin/usage-probe.mjs';
import { HOLD, workerHold, nativeModel, fixedExec } from '../desk/bin/worker-policy.mjs';
import { claudeModel, fixedClaude } from '../desk/bin/claude-policy.mjs';
import { scratch } from './scratch.mjs';

const FIXED_MODEL = 'gpt-6.2-sol';
const dir = scratch('worker-policy-');
try {
  const env = { HOME: dir, CODEX_HOME: dir, PATH: [dir, dirname(process.execPath), '/usr/bin', '/bin'].join(':') };
  const calls = join(dir, 'calls');
  writeFileSync(join(dir, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  writeFileSync(join(dir, 'config.toml'), `model = "${FIXED_MODEL}"\n[mcp_servers.aws-mcp]\ncommand = "unused"\n`);
  writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: FIXED_MODEL }] }));
  assert.equal(nativeModel(dir, dir), FIXED_MODEL);
  // The settings the Codex app writes for itself pass in the forms it writes, and in no other.
  const plain = readFileSync(join(dir, 'config.toml'), 'utf8');
  const withConfig = (top, tables, cwd = dir) => { writeFileSync(join(dir, 'config.toml'), `${top}\n${plain}\n${tables}\n`); return nativeModel(dir, cwd); };
  const appSettings = ['service_tier = "default"', `[notice.model_migrations]
"gpt-5.4" = "gpt-5.5"
[features]
js_repl = false
[shell_environment_policy.set]
NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S = "abc"
[hooks.state."/repo/.codex/hooks.json:session_start:0:0"]
trusted_hash = "sha256:abc"`];
  assert.equal(withConfig(...appSettings), FIXED_MODEL);
  assert.equal(withConfig('', '[features]\njs_repl = false'), FIXED_MODEL);
  for (const [top, tables] of [['service_tier = "fast"', ''], ['unknown_key = true', ''], ['', '[notice]\nother = true'],
    ['', '[features]\njs_repl = true'], ['', '[features]\njs_repl = false\nmulti_agent = true'],
    ['', '[features]\nshell_tool = false'], ['', '[features]\njs_repl = false\nuntrusted_as_tool_output = false'],
    ['', '[shell_environment_policy]\ninherit = "all"'], ['', '[shell_environment_policy.set]\nOPENAI_BASE_URL = "https://example.com"'],
    ['', '[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype = "command"\ncommand = "true"']]) {
    assert.equal(withConfig(top, tables), null, `${top}${tables}`);
  }
  // A repo's own hook file passes, beside the app's settings too; one in the login's folder does not.
  const repo = join(dir, 'repo');
  mkdirSync(join(repo, '.codex'), { recursive: true });
  writeFileSync(join(repo, '.codex', 'hooks.json'), '{"hooks":{}}');
  assert.equal(withConfig(...appSettings, repo), FIXED_MODEL);
  writeFileSync(join(dir, 'config.toml'), plain);
  assert.equal(nativeModel(dir, repo), FIXED_MODEL);
  // No feature passes in a repo's file or the machine's, js_repl included. The machine's file is stood in
  // for by a copy of the check that reads it from this folder.
  const check = readFileSync(fileURLToPath(new URL('../desk/bin/native-worker-config.py', import.meta.url)), 'utf8');
  const machine = join(dir, 'machine.toml');
  writeFileSync(join(dir, 'check.py'), check.replace("'/etc/codex/config.toml'", JSON.stringify(machine)));
  const machineCheck = (text) => {
    writeFileSync(machine, text);
    return spawnSync('python3', [join(dir, 'check.py'), dir, repo, '^gpt-.*$'], { encoding: 'utf8' });
  };
  for (const [table, passes] of [['', true], ['[features]\n', true], ['[features]\njs_repl = false\n', false], ['[features]\nshell_tool = false\n', false]]) {
    writeFileSync(join(repo, '.codex', 'config.toml'), table);
    assert.equal(nativeModel(dir, repo), passes ? FIXED_MODEL : null, `repo: ${table}`);
    rmSync(join(repo, '.codex', 'config.toml'));
    const out = machineCheck(table);
    assert.equal(out.status === 0, passes, `machine: ${table}${out.stderr}`);
    if (!passes) assert.match(out.stderr, /custom feature policy/);
  }
  writeFileSync(join(dir, 'hooks.json'), '{"hooks":{}}');
  assert.equal(nativeModel(dir, dir), null);
  rmSync(join(dir, 'hooks.json'));
  const last = join(dir, 'last');
  for (const bin of ['claude', 'codex']) writeFileSync(join(dir, bin), `#!/bin/sh
if [ "$1" = mcp ]; then
  case "$*" in *"--disable plugins"*) ;; *) exit 1 ;; esac
  case "$*" in *mcp_servers.codex_app.enabled=false*) exit 1 ;; esac
  case "$*" in *mcp_servers.aws-mcp.enabled=false*) echo '[{"name":"aws-mcp","enabled":false},{"name":"codex_app","enabled":false}]';; *) echo '[{"name":"aws-mcp","enabled":true},{"name":"codex_app","enabled":false}]';; esac
  exit 0
fi
echo "$0 $*" >> "$HOME/calls"
echo "provider: openai" >&2
echo "model: $OBSERVED" >&2
if [ "$TOOL_TEXT" = yes ]; then echo "model: fable" >&2; echo "provider: other" >&2; fi
if [ "$OBSERVED" = drift ]; then sleep 2; touch "$HOME/orphan"; fi
echo ok > "$HOME/last"
`, { mode: 0o700 });
  const good = { AUTOPILOT_CODEX_HOME: dir, AUTOPILOT_MODEL: FIXED_MODEL };
  const configured = { codex: { dir, rule: 'on' } };
  assert.equal(workerHold(good, configured, (home) => nativeModel(home, dir)), null);
  assert.equal(workerHold(good, { login: { dir } }), HOLD);
  const claude = fixedClaude(['-p', 'a prompt mentioning Fable', '--model', 'opus', '--setting-sources', '', '--strict-mcp-config', '--settings', '{"permissions":{"deny":["Bash"]}}'], { ANTHROPIC_API_KEY: 'test', ANTHROPIC_BASE_URL: 'test', CLAUDE_CONFIG_DIR: dir });
  assert.equal(claude.model, 'opus');
  assert.equal(claude.env.CLAUDE_CONFIG_DIR, dir);
  assert.equal(claude.env.ANTHROPIC_API_KEY, undefined);
  assert.equal(claude.env.ANTHROPIC_BASE_URL, undefined);
  // DS-1907: no version is named anywhere, so the CLI runs the newest Opus. An exact version asks for the newest too.
  for (const asked of [[], ['--model', 'default'], ['--model', 'opus'], ['--model', 'claude-opus-5-5'], ['--model', 'claude-opus-9-1[1m]']]) {
    const call = fixedClaude(['-p', 'probe', ...asked], { ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-5-5' });
    assert.equal(call.args[call.args.indexOf('--model') + 1], 'opus');
    assert.doesNotMatch(JSON.stringify([call.args, call.env]), /claude-(?:opus|sonnet|haiku)-/);
  }
  assert.equal(claudeModel('claude-haiku-4-5-20251001'), 'haiku');
  for (const name of ['fable', 'claude-fable-5-2', 'claude-fable-9', 'claude-mythos-1', 'claude-opus-fable-5', 'my-opus', 'opusplan', '']) assert.equal(claudeModel(name), null);
  // Fable's setting names no model at all, and a subagent runs on the call's own model whatever it asks for.
  assert.equal(claudeModel(claude.env.ANTHROPIC_DEFAULT_FABLE_MODEL), null);
  assert.equal(claude.env.CLAUDE_CODE_SUBAGENT_MODEL, 'opus');
  assert.deepEqual(JSON.parse(claude.args[claude.args.indexOf('--settings') + 1]).permissions.deny, ['Bash']);
  assert.throws(() => fixedClaude(['-p', 'probe', '--model', 'claude-fable-5-2']));
  assert.throws(() => fixedClaude(['-p', 'probe', '--fallback-model', 'fable']));
  assert.throws(() => fixedClaude(['-p', 'probe', '--fallback-model=claude-fable-5-2']));
  assert.throws(() => fixedClaude(['-p', 'probe', '--settings', '{"fallbackModel":"claude-fable-5-2"}']));
  assert.throws(() => fixedClaude(['-p', 'probe', '--resume', 'legacy']));
  // A session begun on an older Opus resumes on the newest; one with a Fable turn never does.
  mkdirSync(join(dir, 'projects', 'p'), { recursive: true });
  const resume = (n, ...models) => {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    writeFileSync(join(dir, 'projects', 'p', `${id}.jsonl`), models.map((model) => JSON.stringify({ type: 'assistant', message: { model } })).join('\n'));
    return fixedClaude(['-p', 'probe', '--resume', id], { CLAUDE_CONFIG_DIR: dir });
  };
  assert.equal(resume(1, 'claude-opus-5-5', 'claude-opus-5-6').model, 'opus');
  assert.throws(() => resume(2, 'claude-opus-5-5', 'claude-fable-5-2'));
  // The wrapper lets any version of the asked family through, one desk has never seen too, and stops anything else.
  mkdirSync(join(dir, 'fake'));
  writeFileSync(join(dir, 'fake', 'claude'), '#!/bin/sh\nprintf "%s\\n" "$SAYS"\n', { mode: 0o700 });
  const wrapped = (...events) => spawnSync(process.execPath, [fileURLToPath(new URL('../desk/bin/claude-policy.mjs', import.meta.url)), '-p', 'probe'],
    { env: { HOME: dir, PATH: `${join(dir, 'fake')}:/usr/bin:/bin`, SAYS: events.map((e) => JSON.stringify(e)).join('\n') }, encoding: 'utf8' });
  const init = (model) => ({ type: 'system', subtype: 'init', model });
  const turn = (model) => ({ type: 'assistant', message: { model } });
  assert.equal(wrapped(init('claude-opus-9-1'), turn('claude-opus-9-1'), { type: 'result', modelUsage: { 'claude-opus-9-1': {}, 'claude-haiku-9': {} } }).status, 0);
  for (const events of [[init('claude-fable-5-2')], [init('claude-sonnet-5-6')], [init('claude-opus-9-1'), turn('claude-fable-9')],
    [init('claude-opus-9-1'), { type: 'result', modelUsage: { 'claude-fable-9': {} } }]]) {
    const out = wrapped(...events);
    assert.equal(out.status, 1);
    assert.match(out.stderr, /unapproved model/);
  }
  assert.throws(() => fixedClaude(['-p', 'probe', '--model', 'opus', '--setting-sources', 'user']));
  assert.throws(() => fixedClaude(['-p', 'probe', '--agents', '{"reviewer":{"model":"fable"}}']));
  assert.equal(workerHold({ AUTOPILOT_LOGIN_DIR: dir, AUTOPILOT_MODEL: 'opus' }, { login: { dir } }), null);
  assert.equal(workerHold({ AUTOPILOT_LOGIN_DIR: join(dir, 'other'), AUTOPILOT_MODEL: 'opus' }, { login: { dir } }), HOLD);

  assert.equal(workerHold(good, { go: { dir } }), HOLD);
  const go = { AUTOPILOT_GO_KEY: join(dir, 'go.key'), AUTOPILOT_MODEL: 'opencode-go/kimi-k3.1-pro' };
  const goRoute = { go: { dir: go.AUTOPILOT_GO_KEY, model: go.AUTOPILOT_MODEL } };
  assert.equal(workerHold(go, goRoute), null);
  assert.equal(workerHold({ ...go, AUTOPILOT_MODEL: 'opencode-go/claude-fable-5' }, goRoute), HOLD);
  assert.equal(workerHold({ ...go, AUTOPILOT_GO_KEY: join(dir, 'other.key') }, goRoute), HOLD);
  assert.equal(workerHold({ ...go, AUTOPILOT_RESUME: 'legacy' }, goRoute), HOLD);

  assert.equal(workerHold(good, { codex: { dir: join(dir, 'other'), rule: 'on' } }), HOLD);
  assert.equal(workerHold(good, { codex: { dir, rule: 'off' } }), HOLD);
  const ctx = { models: {}, ownLogin: { dir }, bin: fileURLToPath(new URL('../desk/bin', import.meta.url)), main: dir,
    shOut: (_command, args, { env: workerEnv }) => {
      const result = spawnSync('bash', args, { env: { ...env, ...workerEnv, HOME: dir, PATH: env.PATH }, encoding: 'utf8' });
      return { out: result.stdout + result.stderr };
    } };
  const shell = fileURLToPath(new URL('../desk/bin/spawn-worker.sh', import.meta.url));
  const run = (model, extra = {}, config = []) => codexExec({ args: execArgs({ sandbox: 'read-only', model, config, last, prompt: 'test' }),
    last, cwd: dir, env: { ...env, OBSERVED: FIXED_MODEL, ...extra }, timeout: 4 });
  for (const model of ['', 'default', 'opus', 'haiku', 'FABLE', 'fable[1m]', 'claude-fable-5-2', 'vendor/fable', 'unknown']) {
    assert.equal((await run(model)).error, HOLD);
  }
  for (const opts of [{}, { AUTOPILOT_MODEL: FIXED_MODEL }, ...['default', 'opus', 'Fable', 'claude-fable-5-2', 'unknown'].map((AUTOPILOT_MODEL) => ({ ...good, AUTOPILOT_MODEL })),
    ...['AUTOPILOT_MODEL_FALLBACK', 'AUTOPILOT_RESUME', 'AUTOPILOT_START_STAGE', 'AUTOPILOT_GO_KEY', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'OPENAI_BASE_URL', 'CLAUDE_CODE_SUBAGENT_MODEL'].map((k) => ({ ...good, [k]: 'fable' }))]) {
    assert.match(preflight(ctx, 'DS-1', dir, { ...opts }).failure, /fixed non-Fable model cannot be verified/);
    for (const flag of ['', '1']) {
      const result = spawnSync('bash', [shell, 'DS-1', dir, 'session'], { env: { ...env, ...opts, AUTOPILOT_PREFLIGHT: flag }, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(HOLD));
    }
  }
  for (const key of ['finder', 'text']) assert.match(preflight({ ...ctx, models: { [key]: 'fable' } }, 'DS-1', dir, { ...good }).failure, /fixed non-Fable model cannot be verified/);
  for (const cloudFix of [null, 'send', 'new']) {
    const t = { key: 'DS-1', fix: { escalate: 'fable', model: 'opus' } };
    assert.equal(decideSpawn({ t, cloudFix }).next().value.type, 'park-ask');
    assert.equal(t.fix.escalate, 'fable');
  }
  assert.match((await claudeReviewCall({ env, prompt: 'test', model: 'fable' })).refused, /fixed non-Fable Claude model/);
  assert.equal(startCloud('test', { env }).error, HOLD);
  assert.equal(sendCloud('session_1', 'test', { env }).error, HOLD);
  assert.equal(probeNow({ env, dir }).ok, false);
  assert.match(readFileSync(calls, 'utf8'), /--model haiku/);
  rmSync(calls);
  assert.equal((await run(FIXED_MODEL, {}, ['model="fable"'])).error, HOLD);
  assert.equal((await run(FIXED_MODEL, { OPENAI_BASE_URL: 'override' })).error, HOLD);
  for (const extra of [{ ANTHROPIC_DEFAULT_FABLE_MODEL: 'claude-fable-5-2' }, { CLAUDE_CODE_SUBAGENT_MODEL: 'fable' }, { CLAUDE_CODE_SUBAGENT_MODEL: 'claude-opus-5-5' }, { ANTHROPIC_DEFAULT_OPUS_MODEL: 'opus' }]) {
    assert.equal((await run(FIXED_MODEL, extra)).error, HOLD);
  }
  assert.ok(!existsSync(calls));
  const login = { dir };
  const refusal = JSON.stringify({ type: 'result', api_error_status: 429, api_error_params: { limit_kind: 'model', limit_model: 'Fable' } });
  assert.equal(usageLimit(refusal).last.type, 'seven_day_fable');
  for (const type of ['seven_day_fable', 'seven_day', 'seven_day_overage_included', 'unknown']) {
    const event = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: type } });
    assert.equal(usageLimit(event + '\n' + refusal).last.type, type === 'seven_day' ? type : 'seven_day_fable');
    const actions = [...decideUsageLimit({ tickets: {}, holds: [], waiting: [], stored: { type, preflight: 'DS-1' }, preLogin: login, repoLogin: login })];
    assert.equal(actions.some((a) => a.type === 'usage-hold'), type !== 'seven_day_fable');
  }
  const recorded = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day_overage_included', resetsAt: 1798390800, unifiedWindows: { five_hour: { status: 'allowed' }, seven_day: { status: 'allowed' } } } });
  assert.equal(usageLimit(recorded + '\n' + refusal).last.type, 'seven_day_fable');
  assert.equal(usageLimit(recorded + '\n' + refusal).last.resetsAt, 1798390800);
  rmSync(join(dir, 'models_cache.json'));
  assert.equal((await run(FIXED_MODEL)).error, HOLD);
  writeFileSync(join(dir, 'models_cache.json'), JSON.stringify({ models: [{ slug: FIXED_MODEL }] }));
  writeFileSync(join(dir, 'config.toml'), 'model = "fable"');
  assert.equal((await run(FIXED_MODEL)).error, HOLD);
  writeFileSync(join(dir, 'config.toml'), `model = "${FIXED_MODEL}"\n[mcp_servers.aws-mcp]\ncommand = "unused"\n`);
  assert.ok(!existsSync(calls));
  assert.equal((await run(FIXED_MODEL)).message.trim(), 'ok');
  assert.match(readFileSync(calls, 'utf8'), /--no-subagents --disable multi_agent_v2 --disable multi_agent --disable plugins --disable hooks/);
  assert.match(readFileSync(calls, 'utf8'), /mcp_servers\.aws-mcp\.enabled=false/);
  assert.match(readFileSync(calls, 'utf8'), /-m gpt-6\.2-sol /);
  assert.equal((await run(FIXED_MODEL, { TOOL_TEXT: 'yes' })).message.trim(), 'ok');
  // A review a Claude worker starts inherits what fixedClaude set on the worker.
  const { ANTHROPIC_DEFAULT_FABLE_MODEL, CLAUDE_CODE_SUBAGENT_MODEL } = claude.env;
  assert.ok(ANTHROPIC_DEFAULT_FABLE_MODEL && CLAUDE_CODE_SUBAGENT_MODEL);
  assert.equal((await run(FIXED_MODEL, { ANTHROPIC_DEFAULT_FABLE_MODEL, CLAUDE_CODE_SUBAGENT_MODEL })).message.trim(), 'ok');
  assert.ok(!existsSync(join(dir, '.desk-model-mismatch')));
  assert.equal((await run(FIXED_MODEL, { OBSERVED: 'drift' })).error, HOLD);
  assert.equal((await run(FIXED_MODEL)).error, HOLD);
  assert.equal(readFileSync(calls, 'utf8').trim().split('\n').length, 4);
  assert.ok(existsSync(join(dir, '.desk-model-mismatch')));
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.ok(!existsSync(join(dir, 'orphan')));
  console.log('ok DS-1856 prohibited calls 0, pinned control 1, mismatch stopped and quarantined');
} finally { rmSync(dir, { recursive: true, force: true }); }
