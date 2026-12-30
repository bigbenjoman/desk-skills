// suite: DS-1856 permanent worker model exclusion
// layer: L2
// covers: desk/bin/worker-policy.mjs desk/bin/router-codex.mjs desk/bin/spawn-worker.sh desk/bin/codex-exec.mjs desk/bin/pass/start-login.mjs desk/bin/pass/spawn-loop.mjs desk/bin/usage-limit.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sendCloud, startCloud } from '../desk/bin/cloud-worker.mjs';
import { claudeReviewCall, codexExec, execArgs } from '../desk/bin/codex-exec.mjs';
import { forgetMachineProfile, repoSlug } from '../desk/bin/desk-env.mjs';
import { writeFallbackState } from '../desk/bin/fallback-state.mjs';
import { decideUsageLimit } from '../desk/bin/pass/advance.mjs';
import { decideSpawn } from '../desk/bin/pass/spawn-loop.mjs';
import { preflight } from '../desk/bin/pass/start-login.mjs';
import { usageLimit } from '../desk/bin/usage-limit.mjs';
import { probeNow } from '../desk/bin/usage-probe.mjs';
import { HOLD, fixedExec, holdDetail, nativeModel, routeMoved, workerHold } from '../desk/bin/worker-policy.mjs';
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
  // DS-1932: a handoff, a fix or base try and a resume start on the configured key and model, and on nothing else.
  const LATER = [{ AUTOPILOT_START_STAGE: '4b' }, { AUTOPILOT_TASK: 'fix it' }, { AUTOPILOT_RESUME: 'carry on' }];
  const laterHeld = (start, route) => {
    for (const x of LATER) {
      const [k] = Object.keys(x);
      assert.equal(workerHold({ ...start, ...x }, route), null, `AC1 to AC3 ${k} on ${start.AUTOPILOT_MODEL}`);
      assert.equal(workerHold({ ...start, ...x, AUTOPILOT_GO_KEY: join(dir, 'other.key') }, route), HOLD, `AC5 ${k} on another key`);
      assert.equal(workerHold({ ...start, ...x, AUTOPILOT_MODEL: `${start.AUTOPILOT_MODEL}-x` }, route), HOLD, `AC5 ${k} on another model`);
      const fable = start.AUTOPILOT_MODEL.replace(/[^/]+$/, 'claude-fable-5-2');
      assert.equal(workerHold({ ...start, ...x, AUTOPILOT_MODEL: fable }, { ...route, go: { ...route.go, model: fable } }), HOLD, `AC5 ${k} on Fable, though configured`);
      assert.equal(workerHold({ ...start, ...x, AUTOPILOT_MODEL_FALLBACK: 'fable' }, route), HOLD, `AC5 ${k} with a Fable fallback`);
    }
  };
  laterHeld(go, goRoute);

  // DS-1926: a repo pinned to Token Pass starts on its configured key and model, and on nothing else.
  const TP = 'vercel-token-pass';
  const tpKey = join(dir, 'tp.key');
  const tp = { AUTOPILOT_GO_KEY: tpKey, AUTOPILOT_MODEL: `${TP}/zai/glm-5.3` };
  const tpRoute = { source: 'row', go: { tool: TP, dir: tpKey, model: tp.AUTOPILOT_MODEL } };
  const none = { ...process.env };
  Object.assign(process.env, { DESK_AUTOPILOT_STATE: dir, DESK_MACHINE: join(dir, 'machine.md'), DESK_SUBSCRIPTIONS: join(dir, 'subscriptions.md'), DESK_CONFIG: join(dir, 'desk-config.md'), DESK_QUEUE: join(dir, 'queue.json') });
  try {
    const config = ({ codex = 'yes', models = 'kimi-k3.1-pro eu zero-retention' } = {}) => writeFileSync(process.env.DESK_CONFIG,
      `## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`codex-review\` | x | \`yes\` | \`${codex}\` |\n| \`opencode-go\` | x | \`no\` | \`${models}\` |\n`);
    const row = (login) => writeFileSync(process.env.DESK_QUEUE, JSON.stringify({ version: 1, tickets: { 'DS-1': { key: 'DS-1', login } } }));
    config();
    const setting = (on, order = 'go, codex') => { writeFileSync(process.env.DESK_MACHINE, `## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`vendor-fallback\` | \`${on}\` | x |\n| \`vendor-fallback-order\` | \`${order}\` | x |\n`); forgetMachineProfile(); };
    const record = (pinned) => writeFallbackState({ pinned }, join(dir, 'fallback-state.json'));
    writeFileSync(process.env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | cx | ${dir} | default |\n| ${TP} | tp | ${tpKey} | unused |\n| opencode-go | plus | ${go.AUTOPILOT_GO_KEY} | unused |\n
## Vercel Token Pass\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| tp | - | - | ${tp.AUTOPILOT_MODEL} |\n
## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| plus | - | Go Plus | ${go.AUTOPILOT_MODEL} |\n`);
    setting('off');
    record(null);
    assert.equal(workerHold(tp, tpRoute), null, 'AC1 the configured key and model start');
    laterHeld(tp, tpRoute);
    for (const model of [`${TP}/zai/fable-5`, `${TP}/fable/glm-5.3`, `${TP}/anthropic/claude-fable-5-2`]) {
      assert.equal(workerHold({ ...tp, AUTOPILOT_MODEL: model }, { ...tpRoute, go: { ...tpRoute.go, model } }), HOLD, `AC2 ${model}, configured or not`);
    }
    assert.equal(workerHold({ ...tp, AUTOPILOT_MODEL: `${TP}/moonshotai/kimi-k3` }, tpRoute), HOLD, 'AC2 another Token Pass model');
    assert.equal(workerHold({ ...tp, AUTOPILOT_GO_KEY: join(dir, 'other.key') }, tpRoute), HOLD, 'AC2 another key file');
    // What a preflight carries beside the model: the row's and the levers' Claude models, never Fable.
    for (const [start, route] of [[tp, tpRoute], [go, goRoute], [good, { codex: { dir } }]]) {
      for (const k of ['FINDER_MODEL', 'FINDER_DRAWN', 'TEXT_MODEL', 'MODEL_FALLBACK']) {
        assert.equal(workerHold({ ...start, [`AUTOPILOT_${k}`]: 'haiku' }, route, (m) => nativeModel(m, dir)), null, `AC1 ${k} on ${start.AUTOPILOT_MODEL}`);
        assert.equal(workerHold({ ...start, [`AUTOPILOT_${k}`]: 'fable' }, route, (m) => nativeModel(m, dir)), HOLD, `${k} fable on ${start.AUTOPILOT_MODEL}`);
      }
    }

    // AC3: the one other route is where the pass recorded the pin's work moved to, checked again here.
    const at = (m) => nativeModel(m, dir);
    const toGo = { key_file: tpKey, to: 'go' };
    setting('on');
    assert.equal(workerHold(go, tpRoute), HOLD, 'nothing recorded');
    record(toGo);
    assert.equal(workerHold(go, tpRoute), null, 'the recorded vendor\'s configured key and model');
    assert.equal(workerHold(tp, tpRoute), null, 'the pin itself still starts');
    assert.equal(workerHold({ ...go, AUTOPILOT_GO_KEY: join(dir, 'other.key') }, tpRoute), HOLD, 'another key file of that vendor');
    assert.equal(workerHold({ ...go, AUTOPILOT_MODEL: 'opencode-go/glm-5.3' }, tpRoute), HOLD, 'another model of that vendor');
    assert.equal(workerHold({ ...go, AUTOPILOT_RESUME: 'legacy' }, tpRoute), HOLD, 'a resume of a ticket whose row names no such vendor');
    config({ models: 'glm-5.3 eu zero-retention' });
    assert.equal(workerHold(go, tpRoute), HOLD, 'a model config §3 does not name');
    config();
    assert.equal(workerHold(good, tpRoute, at), HOLD, 'a vendor the record does not name');
    assert.equal(workerHold({ AUTOPILOT_LOGIN_DIR: dir, AUTOPILOT_MODEL: 'opus' }, tpRoute), HOLD, 'never a Claude login');
    for (const other of [{ ...tpRoute, source: 'default' }, { source: 'row', login: { dir: join(dir, 'c') } }, { source: 'row', codex: { dir: join(dir, 'cx2') } },
      { source: 'row', go: { tool: 'opencode-go', dir: join(dir, 'go2.key'), model: go.AUTOPILOT_MODEL } }]) assert.equal(workerHold(go, other), HOLD, 'AC6 no other repo moves on that record');
    record({ ...toGo, key_file: join(dir, 'old.key') });
    assert.equal(workerHold(go, tpRoute), HOLD, 'a record from another pin');
    record(toGo);
    setting('off');
    assert.equal(workerHold(go, tpRoute), HOLD, 'the fallback turned off since');
    setting('on', 'codex');
    assert.equal(workerHold(go, tpRoute), HOLD, 'the vendor taken out of the order since');
    record({ key_file: tpKey, to: 'codex' });
    assert.equal(workerHold(good, tpRoute, at), null, 'moved to the configured Codex login');
    assert.equal(workerHold({ ...good, AUTOPILOT_CODEX_HOME: join(dir, 'cx2') }, tpRoute, at), HOLD, 'another Codex login');
    for (const codex of ['no', 'ask']) {
      config({ codex });
      assert.equal(workerHold(good, tpRoute, at), HOLD, `DS-1932 AC7 a moved start on Codex with codex-review ${codex}`);
      assert.equal(workerHold(good, { source: 'row', codex: { dir, rule: 'on' } }, at), null, 'DS-1932 AC8 a repo a person pinned to Codex starts as before');
    }

    // DS-1932 AC4: with the credit back the move's record is gone, and a later session goes where the
    // ticket's own row says it started, that vendor's subscription and permission read again.
    config();
    setting('off');
    record(null);
    const onGo = { name: 'own', go: { key_file: '/ignored', model: go.AUTOPILOT_MODEL } };
    row(onGo);
    const cxNow = () => ({ source: 'default', login: null, codex: { tool: 'codex', name: 'cx', dir: join(dir, 'cx2'), rule: 'default' } });
    const held = (env, ticket = 'DS-1', route = tpRoute) => workerHold(env, route, at, ticket);
    for (const x of [...LATER, { AUTOPILOT_PREFLIGHT: '1' }]) {
      const [k] = Object.keys(x);
      assert.equal(held({ ...go, ...x }), null, `AC4 ${k} on the recorded provider`);
      assert.equal(held({ ...tp, ...x }), null, `AC4 ${k} on the pin still starts`);
      assert.equal(held({ ...go, ...x, AUTOPILOT_GO_KEY: '/ignored' }), HOLD, `AC5 ${k}: the row supplies no key`);
      assert.equal(held({ ...go, ...x, AUTOPILOT_MODEL: 'opencode-go/glm-5.3' }), HOLD, `AC5 ${k} on another model`);
      assert.equal(held({ ...go, ...x }, 'DS-2'), HOLD, `${k} of a ticket with no such row`);
      assert.equal(held({ ...go, ...x }, 'DS-1', { ...tpRoute, source: 'default' }), HOLD, `${k} in a repo not pinned to Token Pass`);
    }
    assert.equal(held(go), HOLD, 'a new start does not go by the row');
    config({ models: 'glm-5.3 eu zero-retention' });
    assert.equal(held({ ...go, ...LATER[0] }), HOLD, 'AC4 no longer allowed by config §3');
    config();
    row({ name: 'own', codex: { name: 'cx' } });
    assert.equal(held({ ...good, ...LATER[0] }), HOLD, 'a later stage never runs on Codex');
    writeFileSync(process.env.DESK_SUBSCRIPTIONS, readFileSync(process.env.DESK_SUBSCRIPTIONS, 'utf8').replace(/^\| opencode-go .*\n/m, ''));
    row(onGo);
    assert.equal(held({ ...go, ...LATER[0] }), HOLD, 'AC4 no longer set up');

    // DS-2051: the coding default changes under tickets already under way. Each row of the ticket's table, by
    // the route the default gives now: a later session stays on the subscription its queue row records.
    {
      const claudeDir = join(dir, 'c1'), other = join(dir, 'c2'), key = go.AUTOPILOT_GO_KEY;
      const listed = ({ c1 = 'unused', removed = false } = {}) => writeFileSync(process.env.DESK_SUBSCRIPTIONS,
        `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | c2 | ${other} | default |\n${removed ? '' : `| claude | c1 | ${claudeDir} | ${c1} |\n| opencode-go | plus | ${key} | unused |\n`}
## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n${removed ? '' : `| plus | - | Go Plus | ${go.AUTOPILOT_MODEL} |\n`}`);
      listed();
      config();
      const onClaude = { AUTOPILOT_LOGIN_DIR: claudeDir, AUTOPILOT_MODEL: 'opus' };
      const claudeNow = { source: 'default', login: { tool: 'claude', name: 'c1', dir: claudeDir }, go: null }, otherNow = { source: 'default', login: { tool: 'claude', name: 'c2', dir: other }, go: null };
      const goNow = { source: 'default', login: null, go: { tool: 'opencode-go', name: 'plus', dir: key, model: go.AUTOPILOT_MODEL } };
      const claudeWas = { name: 'c1', config_dir: claudeDir }, goWas = { name: 'own', config_dir: null, go: { name: 'plus', key_file: key, model: go.AUTOPILOT_MODEL, label: '#3 Go Plus' } };
      row(claudeWas);
      assert.equal(held(onClaude, 'DS-1', claudeNow), null, 'a fresh start on Claude, the default');
      assert.equal(held(go, 'DS-1', goNow), null, 'a fresh start on OpenCode Go, the default');
      assert.equal(held(onClaude, 'DS-1', goNow), HOLD, 'a fresh start planned on Claude, the default OpenCode Go now');
      for (const x of LATER) {
        const [k] = Object.keys(x);
        row(claudeWas);
        assert.equal(held({ ...onClaude, ...x }, 'DS-1', goNow), null, `DS-2051 AC1 ${k} on Claude, the default OpenCode Go now`);
        assert.equal(held({ ...onClaude, ...x }, 'DS-1', otherNow), null, `DS-2051 AC1 ${k} on its Claude login, the default another now`);
        assert.equal(held({ ...onClaude, ...x }, 'DS-1', cxNow()), null, `DS-2051 AC1 ${k} on Claude, the default Codex now`);
        assert.equal(held({ ...onClaude, ...x, AUTOPILOT_LOGIN_DIR: other }, 'DS-1', goNow), HOLD, `DS-2051 AC3 ${k} on a login neither configured nor recorded`);
        assert.equal(held({ ...onClaude, ...x, AUTOPILOT_MODEL: 'fable' }, 'DS-1', goNow), HOLD, `DS-2051 AC3 ${k} on Fable`);
        assert.equal(held({ ...onClaude, ...x }, 'DS-2', goNow), HOLD, `DS-2051 AC3 ${k} of a ticket with no row`);
        assert.equal(held({ ...onClaude, ...x }), HOLD, `${k} on its Claude login in a repo pinned to Token Pass since`);
        row(goWas);
        assert.equal(held({ ...go, ...x }, 'DS-1', claudeNow), null, `DS-2051 AC1 ${k} on OpenCode Go, the default Claude now`);
        assert.equal(held({ ...go, ...x, AUTOPILOT_GO_KEY: join(dir, 'other.key') }, 'DS-1', claudeNow), HOLD, `DS-2051 AC3 ${k} on another key`);
        assert.equal(held({ ...go, ...x, AUTOPILOT_MODEL: 'opencode-go/glm-5.3' }, 'DS-1', claudeNow), HOLD, `DS-2051 AC3 ${k} on another model`);
      }
      // AC4, AC5: what the refusal says, for a subscription removed, set off or no longer allowed.
      const later = LATER[0];
      const refusal = (env, was, route) => { row(was); return [held({ ...env, ...later }, 'DS-1', route), holdDetail({ ...env, ...later }, route, 'DS-1')]; };
      const saysNow = (what, got, ...parts) => { assert.equal(got[0], HOLD, what); for (const p of parts) assert.ok(got[1].includes(p), `${what}: ${p} in ${got[1]}`); };
      listed({ removed: true });
      saysNow('AC4 Go removed', refusal(go, goWas, claudeNow), `for ${go.AUTOPILOT_MODEL}`, 'expected Claude c1', "DS-1 started on #3 Go Plus, which is no longer one of this computer's subscriptions");
      saysNow('AC4 Claude removed', refusal(onClaude, claudeWas, goNow), 'expected OpenCode Go plus', "DS-1 started on Claude c1, which is no longer one of this computer's subscriptions");
      listed({ c1: 'off' });
      saysNow('AC4 Claude off', refusal(onClaude, claudeWas, goNow), 'it asked for Claude c1 for opus', 'expected OpenCode Go plus', 'DS-1 started on Claude c1, which is off');
      listed();
      // The folder signed in to another account since: a pin to the ticket's own account names no login now.
      mkdirSync(claudeDir, { recursive: true });
      const signedIn = (emailAddress) => writeFileSync(join(claudeDir, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress } }));
      const lost = { source: 'unknown email', email: 'a@x.test', login: null, go: null };
      signedIn('b@x.test');
      saysNow('AC3 another account', refusal(onClaude, { ...claudeWas, email: 'a@x.test' }, lost), 'DS-1 started on Claude c1, which is signed in to b@x.test, not a@x.test');
      // Bound to the new account since (logins.mjs pinLogin), it is still not the ticket's.
      writeFileSync(process.env.DESK_SUBSCRIPTIONS, `| Tool | Name | Folder | Account | Rule |\n|---|---|---|---|---|\n| claude | c1 | ${claudeDir} | b@x.test | default |\n`);
      for (const x of LATER) {
        row({ ...claudeWas, email: 'a@x.test' });
        assert.equal(held({ ...onClaude, ...x }, 'DS-1', cxNow()), HOLD, `AC3 ${Object.keys(x)[0]} on a folder bound to another account since`);
        row({ ...claudeWas, email: 'b@x.test' });
        assert.equal(held({ ...onClaude, ...x }, 'DS-1', cxNow()), null, `AC1 ${Object.keys(x)[0]} on a folder bound to its account`);
      }
      listed();
      signedIn('A@x.test');
      assert.equal(refusal(onClaude, { ...claudeWas, email: 'a@x.test' }, goNow)[0], null, 'AC1 signed in to its own account');
      rmSync(claudeDir, { recursive: true });
      // A cloud session's login is on its cloud record, not the row's.
      writeFileSync(process.env.DESK_QUEUE, JSON.stringify({ version: 1, tickets: { 'DS-1': { key: 'DS-1', session_id: null, cloud: { login: claudeWas } } } }));
      assert.equal(held({ ...onClaude, ...later }, 'DS-1', goNow), null, 'DS-2051 AC1 a ticket whose first session was a cloud one');
      config({ models: 'glm-5.3 eu zero-retention' });
      saysNow('AC4 Go not allowed', refusal(go, goWas, claudeNow), 'it asked for OpenCode Go plus', 'expected Claude c1', 'DS-1 started on OpenCode Go plus, which is not allowed for this repo (config §3 opencode-go');
      config();
      row(claudeWas);
      saysNow('AC5 neither', [HOLD, holdDetail({ ...onClaude, ...later, AUTOPILOT_LOGIN_DIR: other }, goNow, 'DS-1')], 'it asked for Claude c2', 'expected OpenCode Go plus', 'or Claude c1, where DS-1 started');
      // A session whose row names no login goes by the one spawn-worker.sh recorded for it.
      writeFileSync(process.env.DESK_QUEUE, JSON.stringify({ version: 1, tickets: { 'DS-1': { key: 'DS-1', session_id: 'sid', login: null } } }));
      mkdirSync(join(dir, 'workers'), { recursive: true });
      const recorded = join(dir, 'workers', 'DS-1.login.json');
      writeFileSync(recorded, JSON.stringify({ login: 'c1', config_dir: claudeDir }));
      assert.equal(held({ ...onClaude, ...later }, 'DS-1', goNow), null, 'DS-2051 AC1 a session with no login on its row');
      assert.equal(held({ ...onClaude, ...later }, 'DS-1', cxNow()), HOLD, 'and on a Codex repo it still needs its approval');
      rmSync(recorded);
      assert.deepEqual([routeMoved(claudeNow, goNow), routeMoved(claudeNow, otherNow), routeMoved(goNow, { ...goNow }), routeMoved(claudeNow, null)], [true, true, false, false]);
    }

    // DS-1970: a Codex repo runs one Claude session of a ticket, on the login its owner approved for that
    // ticket's checkpoint, as its queue row says; every other Claude start there stays held.
    writeFileSync(process.env.DESK_CONFIG, '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | `owner` |\n');
    writeFileSync(process.env.DESK_SUBSCRIPTIONS, ['own', 'spare', 'out'].reduce((s, n) => `${s}| claude | ${n} | ${join(dir, n)} | ${n === 'own' ? 'default' : n === 'out' ? 'off' : 'unused'} |\n`, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | cx | ${dir} | default |\n`));
    const cxRoute = { source: 'row', login: null, codex: { dir, rule: 'default' } };
    const claude = (name) => ({ AUTOPILOT_LOGIN_DIR: join(dir, name), AUTOPILOT_MODEL: 'opus' });
    const own = claude('own'), START = { AUTOPILOT_START_STAGE: '3' }, PRE = { AUTOPILOT_PREFLIGHT: '1' };
    const iso = (ms) => new Date(Date.now() + ms).toISOString(), HOUR = 3_600_000;
    const approved = (over = {}) => ({ by: 'owner', to: 'own', at: iso(-HOUR), expires_at: iso(HOUR), ...over });
    const ended = approved({ at: iso(-9 * HOUR), expires_at: iso(-HOUR) });
    const point = (over = {}, a = approved()) => ({ session_id: 'sid-old', checkpoint: { session: 'sid-old', approved: a }, ...over });
    const took = (a = approved(), by = 'sid-new') => ({ session_id: 'sid-new', checkpoint: null, checkpoint_from: { by, session: 'sid-old', approved: a } });
    const at1 = (tk, x, start = own, ticket = 'DS-1') => { writeFileSync(process.env.DESK_QUEUE, JSON.stringify({ version: 1, tickets: { 'DS-1': { key: 'DS-1', ...tk } } })); return held({ ...start, ...x }, ticket, cxRoute); };
    assert.equal(at1(point(), PRE), null, 'its preflight, the checkpoint unspent');
    assert.equal(at1(took(), START), null, 'its start, the checkpoint spent on it');
    assert.equal(at1(took(ended), { AUTOPILOT_RESUME: 'carry on' }), null, 'a resume of that session, past the approval\'s end');
    for (const [what, ...args] of [
      ['a ticket with no approval', { session_id: 'sid-old' }, PRE], ['another ticket', point(), PRE, own, 'DS-2'], ['another login', point(), PRE, claude('spare')],
      ['a login set off', point({}, approved({ to: 'out' })), PRE, claude('out')], ['Fable', point(), PRE, { ...own, AUTOPILOT_MODEL: 'fable' }],
      ['an approval by someone else', point({}, approved({ by: 'someone' })), PRE], ['an expired approval', point({}, ended), PRE],
      ['a checkpoint of another session', point({ session_id: 'sid-x' }), PRE], ['a later session than the one approved', took(approved(), 'sid-x'), START],
      ['a build from Stage 0', point(), {}],
    ]) assert.equal(at1(...args), HOLD, `DS-1970 ${what} stays held on a Codex repo`);
    assert.equal(held({ ...own, ...PRE }, 'DS-1', tpRoute), HOLD, 'DS-1970 and so does one on a repo that does not code on Codex');

    // DS-2092: a repo that codes on Claude starts a review fix-up on Codex only for the model router: while its trial holds a
    // reservation for that ticket, or live routing is approved on a report of that route that passes.
    {
      process.env.DESK_USAGE_DIR = join(dir, 'usage');
      const pilot = join(dir, 'usage', 'model-router-pilot'), live = join(dir, 'usage', 'model-router-live'), put = (f, v) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, v); };
      const route = `codex/${FIXED_MODEL}@codex:medium`, claudeRoute = { source: 'default', login: { tool: 'claude', name: 'own', dir: join(dir, 'own') } }, digest = 'd'.repeat(16);
      const plan = (over = {}) => put(join(pilot, 'plan.json'), JSON.stringify({ digest, repo: repoSlug(), route, ...over }));
      const reserve = { kind: 'reserve', attempt_id: 'a', plan_digest: digest, route, case: 'DS-1' };
      const ledger = (...rows) => put(join(pilot, 'paid', 'ledger.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
      const allow = (codex = 'yes') => writeFileSync(process.env.DESK_CONFIG, `## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | \`acme/widgets\` |\n\n## 3. Permissions\n\n| Key | What | Recommended | Your setting |\n|---|---|---|---|\n| \`codex-review\` | x | \`yes\` | \`${codex}\` |\n`);
      const fixUp = { ...good, AUTOPILOT_TASK: 'fix it', AUTOPILOT_CODEX_FIX: '7' }, asks = (env = fixUp, ticket = 'DS-1', on = claudeRoute) => workerHold(env, on, at, ticket);
      allow(); plan(); ledger(reserve);
      assert.equal(asks(), null, 'AC2 the reserved ticket\'s fix-up');
      assert.equal(asks({ ...good, AUTOPILOT_PREFLIGHT: '1' }), null, 'AC2 and its preflight');
      for (const [what, ...args] of [['another ticket', fixUp, 'DS-2'], ['no ticket named', fixUp, null], ['a task that is no fix-up', { ...good, AUTOPILOT_TASK: 'fix it' }], ['a resume', { ...fixUp, AUTOPILOT_RESUME: 'x' }],
        ['another Codex login', { ...fixUp, AUTOPILOT_CODEX_HOME: join(dir, 'cx2') }], ['another model', { ...fixUp, AUTOPILOT_MODEL: 'gpt-6.1-sol' }], ['a repo that codes on OpenCode Go', fixUp, 'DS-1', goRoute]]) {
        assert.equal(asks(...args), HOLD, `AC2 ${what} stays held`);
      }
      const codexCall = () => fixedExec(execArgs({ sandbox: 'workspace-write', cd: dir, model: FIXED_MODEL, effort: 'medium', last, prompt: 'x' }), { ...env, DESK_AUTOPILOT_WORKER: '1' }, dir).refused?.why ?? null;
      assert.equal(codexCall(), null, 'AC2 and so does its own codex call');
      for (const [what, change] of [['a settled attempt', () => ledger(reserve, { kind: 'settle', attempt_id: 'a', usd: 1 })], ['one given up', () => ledger(reserve, { kind: 'launch_void', attempt_id: 'a' })],
        ['no reservation', () => ledger()], ['another plan since', () => plan({ digest: 'e'.repeat(16) })], ['another repo\'s plan', () => plan({ repo: 'acme__other' })], ['a plan on another model', () => plan({ route: 'codex/gpt-6.1-sol@codex:medium' })],
        ['config §3 codex-review at no', () => allow('no')]]) {
        allow(); plan(); ledger(reserve);
        change();
        assert.equal(asks(), HOLD, `AC2 ${what} starts none`);
        assert.match(codexCall() ?? '', /not on the repo's coding subscription/, `AC2 ${what}: nor its codex call`);
      }
      allow(); rmSync(pilot, { recursive: true });
      const approvedAt = iso(-2 * HOUR), approval = (over = {}) => put(join(live, 'approval.json'), JSON.stringify({ repo: repoSlug(), approved_at: approvedAt,revoked_at: null, plan_digest: digest, routes: [route, 'claude/claude-opus-5-5@claude-code:high'], ...over }));
      const report = (over = {}) => put(join(pilot, 'reports', `${digest}.json`), JSON.stringify({ v: 1, report: { verdict: 'ready_for_decision', plan: { digest, route }, ...over } }));
      approval();
      assert.equal(asks(), HOLD, 'AC5 live routing with no Codex report');
      report({ verdict: 'blocked' });
      assert.equal(asks(), HOLD, 'AC5 nor with one that does not pass');
      report();
      assert.equal(asks(), null, 'AC5 with one that passes it may');
      approval({ revoked_at: iso(-HOUR) });
      assert.equal(asks(), HOLD, 'AC5 until it is turned off');
      const stop = (approved_at) => put(join(live, 'paid', 'ledger.jsonl'), `${JSON.stringify({ kind: 'stop', approval: 'x', approved_at, type: 'cost', why: 'spent', at: iso(-HOUR) })}\n`);
      approval();
      stop(iso(-3 * HOUR));
      assert.equal(asks(), null, 'AC5 a stop of an earlier approval is not this one\'s');
      stop(approvedAt);
      assert.equal(asks(), HOLD, 'AC5 or until a limit ends it, which leaves the approval itself unrevoked');
      assert.match(codexCall() ?? '', /not on the repo's coding subscription/, 'AC5 nor its codex call then');
      delete process.env.DESK_USAGE_DIR;
    }
  } finally {
    for (const k of ['DESK_AUTOPILOT_STATE', 'DESK_MACHINE', 'DESK_SUBSCRIPTIONS', 'DESK_CONFIG', 'DESK_QUEUE']) { if (none[k] === undefined) delete process.env[k]; else process.env[k] = none[k]; }
    forgetMachineProfile();
  }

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
