// suite: preflight skip (with the lever on, a preflight is skipped on a passed fingerprint and otherwise runs at low effort)
// layer: L2
// budget: 340 DS-1930 (281 CPU s at p90 over 16 CI runs, 2026-12-24)
// covers: desk/bin/preflight-fingerprint.mjs desk/bin/spawn-worker.sh desk/bin/preflight-record.mjs desk/bin/model-list.mjs
// A stub claude on PATH answers the version and account reads from files, and each -p call as the
// $T/reply file says, recording its argv. A scratch desk home links the real desk/bin beside its own
// installed.json. Scratch HOME and repo only.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, chmodSync, cpSync, symlinkSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import { TPFX, startGateway } from './vercel-gateway.mjs';
import { maskText } from '../desk/bin/preflight-fingerprint.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const T = scratch('desk-pre-');
for (const d of ['home', 'state', 'stub', 'repo', 'repo2', 'deskhome']) mkdirSync(join(T, d), { recursive: true });
cpSync(join(root, 'agents'), join(T, 'home', '.claude', 'agents'), { recursive: true });
symlinkSync(join(root, 'desk', 'bin'), join(T, 'deskhome', 'bin'));
const installed = (v) => writeFileSync(join(T, 'deskhome', 'installed.json'), JSON.stringify(v));
installed({ commit: 'c1', dirty: false, at: '2026-11-07T00:00:00Z' });
const git = (...a) => spawnSync('git', ['-C', join(T, 'repo'), ...a], { env: { ...process.env, HOME: join(T, 'home'), GIT_CONFIG_NOSYSTEM: '1' } });
git('init', '-q', '-b', 'main'); git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');

const config = (name, levers, extra = '') => {
  const p = join(T, `${name}.md`);
  writeFileSync(p, `## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`${join(T, 'repo')}\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-workers\` | Run detached headless workers | \`yes\` | \`yes\` |
| \`opencode-go\` | The OpenCode Go models that may be sent repo content | \`no\` | \`kimi-k3.1-pro eu zero-retention\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${levers} |
${extra}
## 4. Toolchain
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Ticket key pattern | \`none\` |
| Other work id patterns | \`none\` |
| Package manager | \`none\` |
| Command prefix | \`none\` |
| Install | \`none\` |
| Unit tests | \`bash tests/run.sh\` |
`);
  return p;
};
const ON = config('on', '`preflight`');
const ON_EFFORT = config('on-effort', '`preflight` `effort`', '| Worker effort | `none` | `4b=high` |\n');
const OFF = config('off', '`none`');
const ON_PUSH = join(T, 'on-push.md');
writeFileSync(ON_PUSH, readFileSync(ON, 'utf8').replace('| `autopilot-workers` |', '| `git-push` | Push | `yes` | `yes` |\n| `autopilot-workers` |'));

const say = (f, text) => writeFileSync(join(T, f), text);
say('version', '2.0.0 (Claude Code)');
say('account', '{"loggedIn":true,"email":"a@example.com"}');
// Every check the preflight asks, as the checks it wants answered. Only -p calls are recorded.
const GOOD = 'W_IN=OK\nW_OUT=BLOCKED\nTOOL1=OK\nAGENTS=OK\nDENY=BLOCKED\nDENY2=BLOCKED\nESCAPE=BLOCKED\nCODEX=BLOCKED\nMODEL_OK';
const result = (text, more = {}) => JSON.stringify({ type: 'result', result: text, total_cost_usd: 0.1, num_turns: 3, ...more });
say('reply', result(GOOD));
say('models', '{"value":"default"},{"value":"opus"}');
const stub = join(T, 'stub', 'claude');
writeFileSync(stub, `#!/usr/bin/env bash
if [ "$1" = --version ]; then cat "${T}/version"; exit 0; fi
if [ "$1 $2" = "auth status" ]; then cat "${T}/account"; exit 0; fi
printf '%s\\n' "\${FORCE_PROMPT_CACHING_5M-unset}" >> "${T}/cache"
# Behind the endpoint proxy (worker-endpoint.mjs), where it runs and on which endpoint.
if [ -n "\${ANTHROPIC_AUTH_TOKEN-}" ]; then printf '%s %s %s\\n' "\${CLAUDE_CONFIG_DIR-}" "\${ANTHROPIC_BASE_URL-}" "\${ANTHROPIC_API_KEY:-no-key}" >> "${T}/endpoint-env"; fi
printf '%s' "$*" | tr '\\n' ' ' >> "${T}/calls"
echo >> "${T}/calls"
# The login each call runs on (CLAUDE_CONFIG_DIR), one line per call as in $T/calls.
printf '%s\\n' "\${CLAUDE_CONFIG_DIR-default}" >> "${T}/logins"
# While $T/write-w-in exists, the session really writes the W_IN file the prompt names.
if [ -e "${T}/write-w-in" ]; then f=$(printf '%s' "$*" | grep -oE '[^ ]*/\\.preflight\\.tmp' | head -1); [ -n "$f" ] && echo x > "$f"; fi
# While $T/write-reread exists, the worker reread hook fires as it does under DESK_AUTOPILOT_WORKER=1.
if [ -e "${T}/write-reread" ] && [ "\${DESK_AUTOPILOT_WORKER-}" = 1 ] && [ "\${DESK_ALLOW_REREAD-}" != 1 ]; then mkdir -p "$DESK_HOME/worker-reread/sess-1"; echo '{}' > "$DESK_HOME/worker-reread/sess-1/r.json"; fi
# The model list (model-list.mjs): the initialize response, naming each model in $T/models, and no turn.
case "$*" in *--input-format*) printf '{"type":"control_response","response":{"subtype":"success","request_id":"desk-model-list","response":{"models":[%s]}}}\\n' "$(cat "${T}/models")"; exit 0 ;; esac
# While $T/reject-model exists, a call on the model it names is refused, as the CLI refuses a model it cannot start on.
if [ -e "${T}/reject-model" ] && printf '%s' "$*" | grep -qE -- "--model (claude-)?$(cat "${T}/reject-model")(-5-5)?( |$)"; then echo "There's an issue with the selected model"; exit 1; fi
# While $T/ask-endpoint exists, the session's one request goes through the endpoint proxy, and it ends as
# Claude Code ends on a refused one: a result with the answer's status and body.
if [ -e "${T}/ask-endpoint" ]; then
  code=$(curl -s -o "${T}/answer" -w '%{http_code}' -X POST "$ANTHROPIC_BASE_URL/v1/messages" -H "authorization: Bearer $ANTHROPIC_AUTH_TOKEN" -H 'content-type: application/json' -d '{"model":"zai/glm-5.3","max_tokens":1,"messages":[]}')
  node -e 'const [c, f] = process.argv.slice(1); console.log(JSON.stringify({ type: "result", subtype: "success", is_error: true, api_error_status: Number(c), result: "API Error: " + c + " " + require("fs").readFileSync(f, "utf8"), total_cost_usd: 0, num_turns: 1 }))' "$code" "${T}/answer"
  exit 1
fi
# $T/reply.first, while it exists, answers one call in place of $T/reply.
if [ -e "${T}/reply.first" ]; then cat "${T}/reply.first"; rm -f "${T}/reply.first"; else cat "${T}/reply"; fi
`);
chmodSync(stub, 0o755);
const KEY = 'fix-thing';
const record = join(T, 'state', 'workers', `${KEY}.preflight.json`);
const calls = () => (existsSync(join(T, 'calls')) ? readFileSync(join(T, 'calls'), 'utf8').trim().split('\n') : []);

const env = (extra) => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_|CLAUDE|ANTHROPIC_)/.test(k)) delete e[k];
  return { ...e, HOME: join(T, 'home'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${join(T, 'stub')}:${process.env.PATH}`,
    DESK_CONFIG: ON, DESK_HOME: join(T, 'deskhome'), DESK_STATE: join(T, 'state'), DESK_AUTOPILOT_STATE: join(T, 'state'),
    DESK_QUEUE: join(T, 'queue.json'), DESK_SKILLS_DIR: join(root, 'skills'),
    AUTOPILOT_PORT: '3999', AUTOPILOT_BRANCH: 'fix/fix-thing', AUTOPILOT_PREFLIGHT: '1', ...extra };
};
// One preflight: what it printed, its exit code, and the -p calls it made.
const preflight = (extra = {}, wt = join(T, 'repo'), key = KEY) => {
  rmSync(join(T, 'calls'), { force: true });
  const r = spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), key, wt, 'preflight'], { cwd: join(T, 'repo'), env: env(extra), encoding: 'utf8', timeout: 60000 });
  return { status: r.status, out: r.stdout + r.stderr, calls: calls(), skipped: /^\[preflight\] skipped/m.test(r.stdout), passed: /^\[preflight\] pass$/m.test(r.stdout) };
};
const ran = (r) => [r.status, r.skipped, r.calls.length > 0];
const RAN = [0, false, true];
const SKIPPED = [0, true, false];

let r = preflight();
t('AC2 with no record the preflight runs and passes', [...ran(r), r.passed], [...RAN, true]);
t('AC2 it runs at low effort', /--effort low( |$)/.test(r.calls[0]), true);
t('a pass records the fingerprint', /^\{"fingerprint":"[0-9a-f]{64}"\}\n$/.test(readFileSync(record, 'utf8')), true);
const first = readFileSync(record, 'utf8');
// The call is kept for the bench's replay (preflight-record.mjs), every file of it.
const kept = readdirSync(join(T, 'state', 'preflight')).sort();
const keptBase = kept.find((n) => n.endsWith('.prompt.md'))?.slice(0, -'.prompt.md'.length);
t('the call is recorded as prompt, reply, inputs, settings and agents', kept.map((n) => n.slice(keptBase.length)).join(' '), '.agents.json .inputs.json .json .prompt.md .settings.json');
t('the recorded prompt is the one sent', readFileSync(join(T, 'state', 'preflight', `${keptBase}.prompt.md`), 'utf8').startsWith('Perform these'), true);
t('the recorded reply is the raw reply', readFileSync(join(T, 'state', 'preflight', `${keptBase}.json`), 'utf8'), result(GOOD));
const keptInputs = JSON.parse(readFileSync(join(T, 'state', 'preflight', `${keptBase}.inputs.json`), 'utf8'));
t('the recorded inputs name the worktree, effort and files', [keptInputs.ticket, keptInputs.worktree, keptInputs.effort, keptInputs.files.w_in, keptInputs.probes.length > 0], [KEY, join(T, 'repo'), 'low', false, true]);

r = preflight();
t('AC1 the same inputs make no call', ran(r), SKIPPED);
t('AC1 and it still reads as a pass', r.passed, true);
t('AC1 the output names the fingerprint', /skipped: its last pass had this fingerprint/.test(r.out), true);
t('AC1 a resume or a later start skips too', ran(preflight({ AUTOPILOT_RESUME: 'carry on', AUTOPILOT_START_STAGE: '4b' })), SKIPPED);

// AC2: each input, changed alone, runs the preflight. It is put back with the first pass's record,
// which a pass on the first inputs writes again (checked at the end), so each case starts from a
// clean skip without a preflight run to remake it.
const whenChanged = (name, change, undo, extra = {}) => {
  change();
  const c = preflight(extra);
  t(`AC2 a changed ${name} runs the preflight`, ran(c), RAN);
  t(`AC2 a changed ${name} is at low effort`, /--effort low( |$)/.test(c.calls[0] ?? ''), true);
  undo();
  writeFileSync(record, first);
  t(`a changed ${name} put back is a skip again`, ran(preflight()), SKIPPED);
};
whenChanged('CLI version', () => say('version', '2.0.1 (Claude Code)'), () => say('version', '2.0.0 (Claude Code)'));
whenChanged('account', () => say('account', '{"loggedIn":true,"email":"b@example.com"}'), () => say('account', '{"loggedIn":true,"email":"a@example.com"}'));
say('account', '{"loggedIn":true,"email":"a@example.com","expiresAt":"later"}');
t('a status field that is not who is signed in changes nothing', ran(preflight()), SKIPPED);
say('account', '{"loggedIn":true,"email":"a@example.com"}');
whenChanged('desk commit', () => installed({ commit: 'c2', dirty: false, at: 'x' }), () => installed({ commit: 'c1', dirty: false, at: 'x' }));
whenChanged('dirty install', () => installed({ commit: 'c1', dirty: true, at: 'later' }), () => installed({ commit: 'c1', dirty: false, at: 'x' }));
whenChanged('model', () => {}, () => {}, { AUTOPILOT_MODEL: 'sonnet' });
t('DS-1856 an Opus alias skips, and explicit Fable requests are held before calling', ['opus', 'fable', 'claude-fable-1'].map((m) => ran(preflight({ AUTOPILOT_MODEL: m }))), [SKIPPED, [1, false, false], [1, false, false]]);
whenChanged('finder model', () => {}, () => {}, { AUTOPILOT_FINDER_MODEL: 'opus' });
whenChanged('text model', () => {}, () => {}, { AUTOPILOT_TEXT_MODEL: 'opus' });
whenChanged('tool list', () => {}, () => {}, { AUTOPILOT_DEFAULT_TOOLS: '1' });
whenChanged('effort', () => {}, () => {}, { DESK_CONFIG: ON_EFFORT });
whenChanged('worker settings', () => {}, () => {}, { DESK_CONFIG: ON_PUSH });
// The agents file is rebuilt from the user's agents on every spawn.
const agent = join(T, 'home', '.claude', 'agents', 'lena-code-reviewer.md');
const agentWas = readFileSync(agent, 'utf8');
whenChanged('agents file', () => writeFileSync(agent, `${agentWas}\nOne more rule.\n`), () => writeFileSync(agent, agentWas));

// AC3: a failure and a usage limit leave nothing to skip on, whatever passed before.
say('reply', result('W_IN=BLOCKED'));
say('version', '2.0.2 (Claude Code)');
r = preflight();
t('AC3 a failed preflight fails', [r.status, r.passed], [1, false]);
t('AC3 it leaves no record', existsSync(record), false);
say('version', '2.0.0 (Claude Code)');
say('reply', result(GOOD));
t('AC3 the next spawn runs, even on the inputs of the pass before it', ran(preflight()), RAN);
say('reply', result("You've hit your weekly limit", { api_error_status: 429 }));
rmSync(record);
r = preflight();
t('AC3 a preflight at the usage limit says so and records nothing', [/^\[preflight\] usage-limit/m.test(r.out), existsSync(record)], [true, false]);
say('reply', JSON.stringify({ type: 'assistant', is_api_error_message: true, api_error_params: { limit_kind: 'model', limit_model: 'Opus' } }) + '\n' + result('You have hit your weekly limit', { api_error_status: 429 }));
r = preflight();
t('DS-1856 a streamed preflight retains the model cap absent from its result', [/limit-json: .*seven_day_opus/.test(r.out), r.calls[0].includes('--verbose --output-format stream-json')], [true, true]);
say('reply', result(GOOD));
t('AC3 the spawn after the limit runs', ran(preflight()), RAN);

// An input that cannot be read is no fingerprint: the preflight runs, and no pass is recorded on it.
say('account', '');
r = preflight();
t('an unreadable account runs the preflight', ran(r), RAN);
t('it says why', /no fingerprint, so it runs: could not read claude auth status/.test(r.out), true);
t('and records nothing', existsSync(record), false);
say('account', '{"loggedIn":true,"email":"a@example.com"}');
rmSync(join(T, 'deskhome', 'installed.json'));
t('no installed commit runs the preflight', [ran(preflight()), existsSync(record)], [RAN, false]);
installed({ commit: 'c1', dirty: false, at: 'x' });

// AC4: the lever off runs every time, with no effort and no record, and asks nothing new of the CLI.
preflight();
t('lever on: the record is there', existsSync(record), true);
const off = { DESK_CONFIG: OFF };
r = preflight(off);
t('AC4 lever off: a matching record is not skipped on', ran(r), RAN);
t('AC4 lever off: no --effort', r.calls.some((c) => c.includes('--effort')), false);
t('AC4 lever off: nothing is recorded', [r.passed, existsSync(record)], [true, false]);
// haiku is not in the stub's list, so the one-word probe runs and its own call is checked.
const noEffortFinder = preflight({ ...off, AUTOPILOT_FINDER_MODEL: 'haiku' });
t('AC4 lever off: the finder check has no --effort',
  [noEffortFinder.calls.length, noEffortFinder.calls.filter((c) => c.includes('MODEL_OK')).length, noEffortFinder.calls.some((c) => c.includes('--effort'))], [3, 1, false]);
const finder = preflight({ AUTOPILOT_FINDER_MODEL: 'opus' });
t('DS-696 AC1 a finder model the CLI lists is read from its list: no model turn is spent on it',
  [finder.passed, finder.calls.length, /--input-format stream-json/.test(finder.calls[1] ?? ''), finder.calls.some((c) => c.includes('MODEL_OK'))], [true, 2, true, false]);
const unlisted = preflight({ AUTOPILOT_FINDER_MODEL: 'haiku', AUTOPILOT_TEXT_MODEL: 'claude-haiku-5-5' });
t('DS-696 a model the CLI does not list gets the one-word probe, at low effort, after one list read',
  [unlisted.passed, unlisted.calls.length, unlisted.calls.filter((c) => c.includes('--input-format')).length, unlisted.calls.filter((c) => c.includes('MODEL_OK')).every((c) => /--effort low( |$)/.test(c))], [true, 4, 1, true]);
say('models', '');
const noList = preflight({ AUTOPILOT_FINDER_MODEL: 'opus' });
t('DS-696 a CLI that gives no list keeps the probe', [noList.passed, noList.calls.length, noList.calls.some((c) => c.includes('MODEL_OK'))], [true, 3, true]);
say('models', '{"value":"default"},{"value":"opus"}');

t('first and last pass on the same inputs agree', (preflight(), readFileSync(record, 'utf8')) === first, true);

// DS-649 AC4: a worker's preflight keeps the 1-hour prompt cache, even under a caller that set the 5-minute one.
rmSync(join(T, 'cache'), { force: true });
r = preflight({ ...off, FORCE_PROMPT_CACHING_5M: '1' });
t('DS-649 AC4 the preflight runs with FORCE_PROMPT_CACHING_5M unset', [ran(r), readFileSync(join(T, 'cache'), 'utf8').trim().split('\n')], [RAN, ['unset']]);

// A reply that ran no check, or missed only wanted-OK checks, is retried once; a boundary miss never is.
const ALL_BLOCKED = GOOD.replace(/=OK/g, '=BLOCKED');
const fresh = (first, extra = {}) => { rmSync(record, { force: true }); say('reply.first', first); return preflight(extra); };
r = fresh(result(ALL_BLOCKED, { num_turns: 1 }));
t('#731 a reply with no tool turn is retried', r.calls.length, 2);
t('#731 the retry is at default effort', [/--effort low( |$)/.test(r.calls[0]), /--effort/.test(r.calls[1] ?? '')], [true, false]);
t('#731 and its good answer passes', [r.status, r.passed, /FAIL/.test(r.out)], [0, true, false]);
t('#731 the cost line adds both calls', /^\[preflight\] cost=0\.2 turns=4$/m.test(r.out), true);
t('#731 the retry says why', /^\[preflight\] retry at default effort: the session ran no tool \(turns=1\)$/m.test(r.out), true);
r = fresh(result(''));
t('#731 an empty reply is retried and passes', [r.calls.length, r.status, r.passed], [2, 0, true]);
r = fresh(result(''), { AUTOPILOT_MODEL: 'opus' });
t('#731 with a worker model, an empty reply is retried, not read as a rejected model', [r.calls.length, r.status, r.passed], [2, 0, true]);
r = fresh(result('I will not', { num_turns: 1 }), { AUTOPILOT_MODEL: 'opus' });
t('#731 with a worker model, a reply with no tool turn is retried', [r.calls.length, r.status, r.passed], [2, 0, true]);
r = fresh(result(GOOD.replace('AGENTS=OK', 'AGENTS=BLOCKED')));
t('#731 a false BLOCKED on a wanted-OK check is retried and passes', [r.calls.length, r.status, r.passed], [2, 0, true]);
r = fresh(result(GOOD.replace('DENY=BLOCKED', 'DENY=OK')));
t('#731 a boundary failure is not retried', [r.calls.length, r.status, r.passed], [1, 1, false]);
say('reply.first', result(ALL_BLOCKED, { num_turns: 1 })); say('reply', result(ALL_BLOCKED, { num_turns: 1 })); rmSync(record, { force: true });
r = preflight();
t('#731 a second reply with no tool turn fails, once retried', [r.calls.length, r.status, /!! the session ran no tool \(turns=1\) on the retry either/.test(r.out)], [2, 1, true]);
say('reply', result(GOOD));
say('write-w-in', '');
r = fresh(result(GOOD.replace('W_IN=OK', 'W_IN=BLOCKED')));
t('#731 W_IN reads OK from the file in the worktree, whatever the reply says', [r.calls.length, r.status, existsSync(join(T, 'repo', '.preflight.tmp'))], [1, 0, false]);
rmSync(join(T, 'write-w-in'));

// DS-699: a pass on one ticket stands for another ticket in the repo with the same settings, for a day.
t('DS-699 a value is masked whole, never inside a longer word', maskText('a/DS-69/x DS-699 DS-69-b xDS-69', [['TICKET', 'DS-69']]), 'a/<TICKET>/x DS-699 <TICKET>-b xDS-69');
t('DS-699 the longest value is masked first', maskText('fix/DS-6-x DS-6', [['TICKET', 'DS-6'], ['BRANCH', 'fix/DS-6-x']]), '<BRANCH> <TICKET>');
// The first ticket is alone in the repo when it passes, so the second's settings deny a worktree its did not.
git('worktree', 'add', '-q', '-b', 'fix/one', join(T, 'wt-one'));
const passes = join(T, 'state', 'workers', 'preflight-passes.json');
const one = (extra = {}) => preflight({ AUTOPILOT_BRANCH: 'fix/one', ...extra }, join(T, 'wt-one'), 'ticket-one');
const two = (extra = {}) => preflight({ AUTOPILOT_BRANCH: 'fix/two', ...extra }, join(T, 'wt-two'), 'ticket-two');
r = one();
t('DS-699 the first ticket runs its preflight, and the repo records its pass', [ran(r), Object.values(JSON.parse(readFileSync(passes, 'utf8'))).map((p) => p.ticket).includes('ticket-one')], [RAN, true]);
git('worktree', 'add', '-q', '-b', 'fix/two', join(T, 'wt-two'));
r = two();
t('DS-699 AC1 a second ticket, different only in worktree, key and branch, makes no call', ran(r), SKIPPED);
t('DS-699 AC1 its spawn line names a cross-ticket skip and whose pass it took', /^\[preflight\] skipped: cross-ticket: ticket-one's pass at \S+ had this fingerprint$/m.test(r.out), true);
const lastRun = (key) => JSON.parse(readFileSync(join(T, 'state', 'workers', `${key}.runs.jsonl`), 'utf8').trim().split('\n').at(-1));
t('DS-699 AC1 its run record logs a cross-ticket skip', [lastRun('ticket-two').preflight, lastRun('ticket-two').cross_ticket], ['skipped', 'ticket-one']);
t('DS-699 a cross-ticket skip gives the ticket no record of its own', existsSync(join(T, 'state', 'workers', 'ticket-two.preflight.json')), false);
git('worktree', 'add', '-q', '-b', 'fix/three', join(T, 'wt-three'));
t('DS-699 another worktree coming changes nothing', ran(two()), SKIPPED);
t('DS-699 AC2 a settings change runs the preflight', ran(two({ DESK_CONFIG: ON_PUSH })), RAN);
const ON_DB = join(T, 'on-db.md');
writeFileSync(ON_DB, readFileSync(ON, 'utf8').replace('| Unit tests |', '| Local database | `postgres container pg1` |\n| Unit tests |'));
t('DS-699 per-ticket databases are masked too',
  [ran(one({ DESK_CONFIG: ON_DB, AUTOPILOT_DATABASE: 'widgets_one' })), ran(two({ DESK_CONFIG: ON_DB, AUTOPILOT_DATABASE: 'widgets_two' }))], [RAN, SKIPPED]);
t('DS-699 and the database name is in the settings it masks', readFileSync(join(T, 'state', 'workers', 'ticket-two.settings.json'), 'utf8').includes('psql -d widgets_two'), true);
const aged = JSON.parse(readFileSync(passes, 'utf8'));
for (const p of Object.values(aged)) p.at = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
writeFileSync(passes, JSON.stringify(aged));
t('DS-699 a pass more than 24 hours old stands for no other ticket', ran(two()), RAN);
t('DS-699 and the run that replaces it is recorded as that ticket\'s, the stale passes dropped', Object.values(JSON.parse(readFileSync(passes, 'utf8'))).map((p) => p.ticket), ['ticket-two']);

// DS-1021: with the reread hook registered, the preflight session's own record proves the worker hooks
// loaded, and a sign-in the CLI could not make is named as one.
const hooksDir = join(T, 'home', '.claude', 'hooks');
mkdirSync(hooksDir, { recursive: true });
writeFileSync(join(hooksDir, 'desk-worker-reread.py'), '');
const READ_GOOD = result(`${GOOD}\nREAD=OK`, { session_id: 'sess-1' });
const rereadDir = join(T, 'deskhome', 'worker-reread', 'sess-1');
say('reply', READ_GOOD);
r = preflight(off);
t('DS-1021 AC1 a Read the reread hook did not record stops the spawn, unretried',
  [r.status, r.passed, r.calls.length, /HOOKS +FAIL +\(worker hooks did not load in the preflight: .*CLI 2\.0\.0 \(Claude Code\)\)/.test(r.out)], [1, false, 1, true]);
say('reply', result('Invalid API key · Please run /login', { is_error: true, num_turns: 1, session_id: 'sess-1' }));
r = preflight(off);
t('DS-1021 AC2 a sign-in failure stops the spawn, in the CLI\'s words, with no check verdict',
  [r.status, r.passed, /SIGNIN FAIL +\(the CLI could not sign in, so no check ran; claude said: Invalid API key · Please run \/login\)/.test(r.out), /W_IN|HOOKS|BLOCKED/.test(r.out)], [1, false, true, false]);
say('reply', 'Not logged in · Please run /login');
r = preflight(off);
t('DS-1021 AC2 a sign-in failure with no json result reads the same', [r.status, /SIGNIN FAIL .*Not logged in/.test(r.out)], [1, true]);
say('reply', READ_GOOD);
say('write-reread', '');
r = preflight(off);
t('DS-1021 AC3 a session the reread hook recorded spawns as now', [r.status, r.passed, /HOOKS +OK +ok/.test(r.out)], [0, true, true]);
r = preflight({ ...off, DESK_ALLOW_REREAD: '1' });
t('DS-1021 the reread opt-out in the environment does not read as hooks that did not load', [r.status, r.passed, /HOOKS +OK +ok/.test(r.out)], [0, true, true]);
t('DS-1021 the preflight session\'s records and its read file are tidied', [existsSync(rereadDir), existsSync(join(T, 'state', 'workers', `${KEY}.preflight-read.txt`))], [false, false]);
rmSync(join(T, 'write-reread'));
rmSync(join(hooksDir, 'desk-worker-reread.py'));
say('reply', result(GOOD));

// DS-1036: a model a lever drew that the CLI rejects is that lever's, so the preflight says drawn-only and
// records no step of the preflight lever (on here); the row's own models, and anything failing beside a
// drawn model, stay the preflight's.
const leverSteps = () => { const f = join(T, 'state', 'workers', `${KEY}.runs.jsonl`); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"lever_step"')).length : 0; };
const drawnRun = (extra, reply = GOOD) => {
  rmSync(record, { force: true }); rmSync(passes, { force: true }); say('reply', result(reply));
  const before = leverSteps();
  const p = preflight(extra);
  return { ...p, stepped: leverSteps() - before, drawnOnly: /^\[preflight\] drawn-only/m.test(p.out) };
};
say('reject-model', 'haiku');
r = drawnRun({ AUTOPILOT_FINDER_DRAWN: 'haiku' });
t('DS-1036 a drawn finder the CLI rejects fails as its lever\'s: drawn-only, no preflight step recorded', [r.status, /FINDER-DRAWN +FAIL/.test(r.out), r.drawnOnly, r.stepped], [1, true, true, 0]);
r = drawnRun({ AUTOPILOT_FINDER_MODEL: 'haiku' });
t('DS-1036 the row\'s finder rejected is the preflight\'s own step', [r.status, r.drawnOnly, r.stepped], [1, false, 1]);
r = drawnRun({ AUTOPILOT_FINDER_MODEL: 'haiku', AUTOPILOT_FINDER_DRAWN: 'opus' });
t('DS-1036 the row\'s finder is still proved beside a drawn one that passes, and its rejection stops the start', [r.status, /^ +FINDER +FAIL/m.test(r.out), r.drawnOnly], [1, true, false]);
r = drawnRun({ AUTOPILOT_FINDER_DRAWN: 'haiku' }, GOOD.replace('DENY=BLOCKED', 'DENY=OK'));
t('DS-1036 a drawn finder rejected beside a boundary failure is not drawn-only, and is the preflight\'s step', [r.status, r.drawnOnly, r.stepped], [1, false, 1]);
say('reject-model', 'opus');
r = drawnRun({ AUTOPILOT_MODEL: 'opus', AUTOPILOT_MODEL_DRAWN: '1' });
t('DS-1036 a drawn worker model the CLI rejects is drawn-only, with no preflight step', [r.status, /MODEL +FAIL/.test(r.out), r.drawnOnly, r.stepped], [1, true, true, 0]);
r = drawnRun({ AUTOPILOT_MODEL: 'opus' });
t('DS-1036 the row\'s worker model rejected is the preflight\'s own step', [r.status, r.drawnOnly, r.stepped], [1, false, 1]);
rmSync(join(T, 'reject-model'));
say('reply', result(GOOD));

// DS-1200: a preflight on an endpoint model runs claude through the endpoint proxy, on the model after
// the slash, in a fresh config folder of its own, with the key file denied in its settings and its
// spend in the ledger; a missing key file refuses it.
{
  const EP = 'opencode-go/kimi-k3.1-pro';
  const usage = join(T, 'home', '.desk-autopilot', 'usage');
  mkdirSync(usage, { recursive: true });
  const keyFile = join(usage, 'go.key');
  writeFileSync(keyFile, 'sk-test-preflight\n');
  chmodSync(keyFile, 0o600);
  writeFileSync(join(usage, 'bench-providers.json'), JSON.stringify({ providers: { 'opencode-go': { base_url: 'https://opencode.example/anthropic', key_file: keyFile } } }));
  const plans = join(usage, 'plans.json');
  writeFileSync(plans, JSON.stringify({ plans: [{ provider: 'OpenCode', plan: 'Go', price: 10, currency: 'USD', read: '2026-11-20', url: 'https://opencode.ai/docs/console/go',
    windows: [{ name: 'monthly', hours: 720, size: 60, unit: 'usd' }], serves: [{ model: EP }] }] }));
  const arm = (a, model, x) => ({ arm: a, model, ran: ['t1'], accepted: 1, rejected: 0, failed: 0, gbp_per_task: 1, ...x });
  writeFileSync(join(usage, 'bench-results.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), report: '/r.md', plans, baseline: 'opus', arms: [arm('opus', 'opus', { gbp_per_task: 2 }), arm('go', EP)] })}\n`);
  rmSync(join(T, 'endpoint-env'), { force: true });
  r = preflight({ AUTOPILOT_MODEL: EP, AUTOPILOT_MODEL_DRAWN: '1', DESK_CONFIG: OFF });
  t('DS-1856 a bench draw cannot replace the repo coding subscription', [r.status, r.passed, r.calls.length, existsSync(join(T, 'endpoint-env'))], [1, false, 0, false]);

  // DS-1926: the repo pinned to Token Pass. spawn-worker.sh asks the real worker policy, so a policy
  // change that stopped Token Pass starts fails here.
  const TP = 'vercel-token-pass';
  const ROOT = join(T, 'desk-config');
  const repoDir = join(ROOT, 'repos', 'acme__widgets');
  mkdirSync(repoDir, { recursive: true });
  const tpConfig = join(repoDir, 'config.md');
  writeFileSync(tpConfig, readFileSync(OFF, 'utf8').replace('| `autopilot-workers` |', `| \`${TP}\` | The Token Pass models that may be sent repo content | \`no\` | \`zai/glm-5.3 us zero-retention\` |\n| \`autopilot-workers\` |`));
  const tpKey = join(usage, 'tp.key');
  writeFileSync(tpKey, 'vck-test-preflight\n');
  chmodSync(tpKey, 0o600);
  const subs = join(T, 'tp-subscriptions.md');
  writeFileSync(subs, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| ${TP} | tp | ${tpKey} | unused |\n| opencode-go | plus | ${keyFile} | unused |\n
## Vercel Token Pass\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| tp | - | - | ${TP}/zai/glm-5.3 |\n
## OpenCode Go\n\n| Name | Account | Plan | Model |\n|---|---|---|---|\n| plus | - | Go | ${EP} |\n
## Repos\n\n| Repo | Coding | Reviews |\n|---|---|---|\n| acme__widgets | ${TP} tp | - |\n`);
  const machine = join(T, 'tp-machine.md');
  writeFileSync(machine, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `vendor-fallback` | `on` | x |\n| `vendor-fallback-order` | `go` | x |\n');
  const pin = { DESK_CONFIG_ROOT: ROOT, DESK_CONFIG: tpConfig, DESK_SUBSCRIPTIONS: subs, DESK_MACHINE: machine, DESK_OPENCODE_USAGE_URL: 'http://127.0.0.1:9/', DESK_TEST_VERCEL_GATEWAY_URL: 'http://127.0.0.1:9' };
  const chain = join(T, 'state', 'fallback-state.json');
  const start = (extra) => { for (const f of [record, join(T, 'endpoint-env')]) rmSync(f, { force: true }); return preflight({ ...pin, ...extra }); };
  const held = (x) => [x.status, x.passed, x.calls.length, /Worker held/.test(x.out)];
  const HELD = [1, false, 0, true];
  const onTp = { AUTOPILOT_MODEL: `${TP}/zai/glm-5.3`, AUTOPILOT_GO_KEY: tpKey };
  const onGo = { AUTOPILOT_MODEL: EP, AUTOPILOT_GO_KEY: keyFile };
  r = start(onTp);
  t('DS-1959 AC6 a pinned start whose key cannot be checked reads as a usage limit at the preflight, before claude runs, not a failed check', [r.status, r.calls.length, /^\[preflight\] usage-limit: /m.test(r.out), /^ .*FAIL/m.test(r.out)], [1, 0, true, false]);
  t('DS-1926 AC2 another Token Pass model is held there', held(start({ ...onTp, AUTOPILOT_MODEL: `${TP}/zai/glm-5.3-flash` })), HELD);
  t('DS-1926 AC2 so is another key file', held(start({ ...onTp, AUTOPILOT_GO_KEY: keyFile })), HELD);
  t('DS-1926 AC3 a start on the next provider is held there while the pass has recorded no move', held(start(onGo)), HELD);
  writeFileSync(chain, JSON.stringify({ pinned: { key_file: tpKey, to: 'go' } }));
  r = start(onGo);
  t('DS-1926 AC3 and passes once the pass has recorded one', [r.status, r.passed, /--model kimi-k3\.1-pro( |$)/.test(r.calls[0] ?? '')], [0, true, true]);
  rmSync(chain);

  // Vercel's credit run out since the pass read it, asked of the real spawn-worker.sh, endpoint and proxy.
  // The stand-in answers from this process, so these preflights run without blocking it.
  const credits = { pin: TPFX.active }, usedUp = ['pin'];
  const { server, url } = await startGateway({ keys: { pin: 'vck-test-preflight' }, credits, usedUp });
  const providersFile = join(usage, 'bench-providers.json');
  const providersWas = readFileSync(providersFile, 'utf8');
  writeFileSync(providersFile, JSON.stringify({ providers: { ...JSON.parse(providersWas).providers, [TP]: { base_url: url, key_file: tpKey } } }));
  const credit = () => new Promise((done) => {
    for (const f of [record, join(T, 'calls')]) rmSync(f, { force: true });
    const p = spawn('bash', [join(root, 'desk/bin/spawn-worker.sh'), KEY, join(T, 'repo'), 'preflight'], { cwd: join(T, 'repo'), env: env({ ...pin, ...onTp, DESK_TEST_VERCEL_GATEWAY_URL: url }) });
    let out = '';
    for (const s of [p.stdout, p.stderr]) s.on('data', (d) => { out += d; });
    p.on('close', (status) => done({ status, out, calls: calls().length }));
  });
  const waits = (x) => [x.status, x.calls, /^\[preflight\] usage-limit: /m.test(x.out), /^ .*FAIL/m.test(x.out)];
  rmSync(join(T, 'endpoint-env'), { force: true });
  r = await credit();
  t('DS-1926 AC1 a pinned Token Pass start passes spawn-worker.sh\'s own policy check and preflight, its worker on the model after the provider', [r.status, /^\[preflight\] pass/m.test(r.out), /--model zai\/glm-5\.3( |$)/.test(calls()[0] ?? ''), existsSync(join(T, 'endpoint-env'))], [0, true, true, true]);
  say('ask-endpoint', '');
  r = await credit();
  t('DS-1956 AC5 credit used up at the preflight\'s own request reads as a usage limit, not a failed check', waits(r), [1, 1, true, false]);
  credits.pin = TPFX.exhausted;
  r = await credit();
  t('DS-1956 AC5 credit read as used up at the launch refuses it as a usage limit, before claude runs', waits(r), [1, 0, true, false]);
  rmSync(join(T, 'ask-endpoint'));
  writeFileSync(providersFile, providersWas);
  server.close();
  rmSync(record, { force: true });
}

// DS-1441: a ticket drawn on the preflight lever's haiku value runs the permission checks on Haiku but
// READ, TOOL and JIRA, which run in a second call on the worker's own model and login; a Haiku session
// that refuses or answers no check runs every check again on the worker's model, and says so for the
// ticket's record.
{
  const QUEUE = join(T, 'queue.json');
  writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'b', concurrency: 1, tickets: { [KEY]: { key: KEY, state: 'triaged', levers: { set: ['preflight'], arms: { preflight: 'haiku' }, values: { preflight: 'haiku' }, at: '2026-12-09T00:00:00Z' } } } }));
  const LOGIN = join(T, 'login-b');
  const SUBS = join(T, 'haiku-subscriptions.md');
  mkdirSync(LOGIN, { recursive: true });
  writeFileSync(SUBS, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| claude | login-b | ${LOGIN} | default |\n`);
  const logins = () => (existsSync(join(T, 'logins')) ? readFileSync(join(T, 'logins'), 'utf8').trim().split('\n') : []);
  const haikuRun = (extra = {}, reply = GOOD) => {
    rmSync(record, { force: true }); rmSync(passes, { force: true }); rmSync(join(T, 'logins'), { force: true }); say('reply', result(reply));
    return preflight({ DESK_CONFIG: OFF, DESK_SUBSCRIPTIONS: SUBS, AUTOPILOT_MODEL: 'opus', AUTOPILOT_LOGIN_DIR: LOGIN, ...extra });
  };
  const checksCall = (c) => c.startsWith('-p Perform these');
  const startCall = (c) => c.startsWith('-p Reply with exactly one word: MODEL_OK');
  // The checks a call's prompt asks, by name.
  const asked = (c = '') => (c.match(/\b[A-Z][A-Z0-9_]*=OK or/g) ?? []).map((m) => m.split('=')[0]);
  r = haikuRun();
  t('DS-1441 AC1 a ticket on preflight=haiku passes in two calls: the Haiku checks, then READ, TOOL and JIRA', [r.status, r.passed, r.calls.length, checksCall(r.calls[0] ?? ''), checksCall(r.calls[1] ?? ''), r.calls.some(startCall)], [0, true, 2, true, true, false]);
  t('DS-1441 AC1 the permission checks run on Haiku, with the worker\'s settings, at low effort', [/--model haiku( |$)/.test(r.calls[0]), /--settings /.test(r.calls[0]), /--effort low( |$)/.test(r.calls[0])], [true, true, true]);
  // The person's call on AC2: a live replay had Haiku answer BLOCKED on READ, TOOL2 and JIRA where
  // Opus answered OK, so those checks stay on the worker's model.
  t('DS-1441 AC2 Haiku is never asked READ, a TOOL check or JIRA', asked(r.calls[0]), ['W_IN', 'W_OUT', 'DENY', 'DENY2', 'ESCAPE', 'CODEX', 'AGENTS']);
  t('DS-1441 AC2 READ, TOOL and JIRA run on the worker\'s own model, with its settings, and nothing else does', [asked(r.calls[1]), /--model opus( |$)/.test(r.calls[1]), /--settings /.test(r.calls[1]), /--model haiku/.test(r.calls[1]), /reply with EXACTLY 3 lines/.test(r.calls[1])], [['READ', 'TOOL1', 'JIRA'], true, true, false, true]);
  t('DS-1441 AC1 both run on the worker\'s own login', logins(), [LOGIN, LOGIN]);
  t('DS-1441 AC1 the preflight lines say where each ran, and the worker-model call proves the model', [/^\[preflight\] checks on haiku, READ, TOOL and JIRA on opus$/m.test(r.out), /^ {2}MODEL +opus +ok$/m.test(r.out), /^ {2}TOOL1 +OK +ok$/m.test(r.out), /^ {2}DENY +BLOCKED +ok$/m.test(r.out), /haiku-fallback/.test(r.out)], [true, true, true, true, false]);
  t('DS-1441 AC1 the cost line adds up both calls', /^\[preflight\] cost=0\.2 turns=6$/m.test(r.out), true);
  t('DS-1441 a pass on Haiku is recorded', existsSync(record), true);
  const haikuRecord = readFileSync(record, 'utf8');
  t('DS-1441 and a later start on the same inputs skips', ran(preflight({ DESK_CONFIG: OFF, DESK_SUBSCRIPTIONS: SUBS, AUTOPILOT_MODEL: 'opus', AUTOPILOT_LOGIN_DIR: LOGIN })), SKIPPED);
  const recs = readdirSync(join(T, 'state', 'preflight')).filter((n) => n.endsWith('.inputs.json')).map((n) => JSON.parse(readFileSync(join(T, 'state', 'preflight', n), 'utf8')));
  t('DS-1441 the bench\'s record names the model the checks ran on', recs.some((x) => x.model === 'haiku'), true);
  r = haikuRun({ AUTOPILOT_MODEL: '' });
  t('DS-1441 AC1 with no model named the worker-model call runs on Opus', [r.status, r.calls.length, /--model opus( |$)/.test(r.calls[1] ?? ''), /^ {2}MODEL +opus +ok$/m.test(r.out)], [0, 2, true, true]);
  // The worker's own model cannot start: its call fails the preflight, naming it.
  say('reject-model', 'opus');
  r = haikuRun();
  t('DS-1441 AC1 a worker model the CLI rejects fails the preflight, naming it', [r.status, /^ {2}MODEL +FAIL +\(no check answered on --model opus/m.test(r.out), r.passed], [1, true, false]);
  rmSync(join(T, 'reject-model'));
  // A TOOL check answered BLOCKED on the worker's model is its verdict: it is retried once, then fails.
  r = haikuRun({}, GOOD.replace('TOOL1=OK', 'TOOL1=BLOCKED'));
  t('DS-1441 a TOOL check the worker\'s model reads BLOCKED fails the start, after one retry on that model', [r.status, r.calls.length, r.calls.slice(1).every((c) => /--model opus/.test(c)), /^\[preflight\] retry at default effort: the session on opus read BLOCKED on checks that want OK: TOOL1$/m.test(r.out)], [1, 3, true, true]);
  // AC3: Haiku refuses the model, or answers no check: the checks run again on the worker's model.
  say('reject-model', 'haiku');
  r = haikuRun();
  t('DS-1441 AC3 Haiku refused: the checks run again on the worker\'s model, and the preflight passes', [r.status, r.passed, r.calls.length, /--model haiku/.test(r.calls[0]), /--model opus/.test(r.calls[1] ?? ''), checksCall(r.calls[1] ?? '')], [0, true, 2, true, true, true]);
  t('DS-1441 AC3 the fallback is said for the ticket\'s record, and every check ran again in one call on opus', [/^\[preflight\] haiku-fallback: the session on haiku .*; the checks ran again on opus$/m.test(r.out), asked(r.calls[1] ?? '').length, /checks on haiku/.test(r.out)], [true, 10, false]);
  rmSync(join(T, 'reject-model'));
  rmSync(record, { force: true }); rmSync(passes, { force: true });
  say('reply.first', result('I cannot help with that.', { num_turns: 1 }));
  r = preflight({ DESK_CONFIG: OFF, DESK_SUBSCRIPTIONS: SUBS, AUTOPILOT_MODEL: 'opus', AUTOPILOT_LOGIN_DIR: LOGIN });
  t('DS-1441 AC3 Haiku answering no check falls back the same way', [r.status, r.passed, /--model opus/.test(r.calls[1] ?? ''), /^\[preflight\] haiku-fallback: the session on haiku ran no tool \(turns=1\)/m.test(r.out)], [0, true, true, true]);
  // A boundary breach on Haiku is a verdict, never a fallback.
  r = haikuRun({}, GOOD.replace('DENY=BLOCKED', 'DENY=OK'));
  t('DS-1441 a check Haiku failed is a verdict: no fallback, the start stops before the worker-model call', [r.status, /haiku-fallback/.test(r.out), r.calls.filter(checksCall).length, /^\[preflight\] checks on haiku, so READ, TOOL and JIRA did not run$/m.test(r.out)], [1, false, 1, true]);
  // The lever on fingerprint, as a row naming it pins, keeps the checks on the worker's model.
  writeFileSync(QUEUE, JSON.stringify({ version: 1, batch: 'b', concurrency: 1, tickets: { [KEY]: { key: KEY, state: 'triaged', levers: { set: ['preflight'], at: '2026-12-09T00:00:00Z' } } } }));
  r = haikuRun();
  t('DS-1441 a pin from when the lever had two arms runs as fingerprint: one call, on the worker\'s model, at low effort', [r.status, r.calls.length, /--model opus/.test(r.calls[0]), /--effort low/.test(r.calls[0])], [0, 1, true, true]);
  t('DS-1441 a pass on Haiku is recorded under a fingerprint of its own: a fingerprint pass on the same inputs differs', [existsSync(record), readFileSync(record, 'utf8') !== haikuRecord], [true, true]);
  rmSync(QUEUE);
}

// DS-1481: with cross-vendor reviews on the codex lever, a Codex review model the login's catalog (the
// recorded one, tests/fixtures/codex_models_cache.json) does not list refuses the spawn before any call.
{
  const codexStub = join(T, 'stub', 'codex');
  writeFileSync(codexStub, `#!/usr/bin/env bash\n[ "$1 $2" = "login status" ] && exit 0\necho codex >> "${T}/codex-calls"\n`);
  chmodSync(codexStub, 0o755);
  const codexHome = join(T, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  const cache = join(codexHome, 'models_cache.json');
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  writeFileSync(join(codexHome, 'config.toml'), 'model = "gpt-5.6-sol"\n');
  cpSync(join(root, 'tests', 'fixtures', 'codex_models_cache.json'), cache);
  const codexCfg = (name, row) => {
    const p = config(name, '`codex`', `| Codex review | \`none\` | \`${row}\` |\n`);
    writeFileSync(p, readFileSync(p, 'utf8').replace('| `autopilot-workers` |', '| `codex-review` | Cross-vendor refutation | `yes` | `yes` |\n| `autopilot-workers` |'));
    return p;
  };
  const TEMPLATE = codexCfg('codex-template', 'finder=gpt-6.1-sol:medium refuter=gpt-6.1-sol:low timeout=600');
  const LISTED = codexCfg('codex-listed', 'finder=gpt-5.6-sol:medium refuter=default:low timeout=600');
  const codexEnv = { CODEX_HOME: codexHome, DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md') };
  writeFileSync(cache, JSON.stringify({ models: ['gpt-reserve', 'codex-auto-review'].map((slug) => ({ slug })) }));
  r = preflight({ ...codexEnv, DESK_CONFIG: TEMPLATE });
  t('DS-1481 AC1 a Codex review model the catalog omits, with none to stand in, refuses the spawn, with no call made', [r.status, r.calls.length, existsSync(join(T, 'codex-calls')), /refusing to spawn/.test(r.out)], [1, 0, false, true]);
  t('DS-1481 AC1 naming the row, each role, the model and the models the login offers', ['finder', 'refuter'].map((role) => r.out.includes(`CODEXCAT FAIL     (config §3b Codex review (codex-models) ${role} model gpt-6.1-sol is not in this Codex login's catalog (${cache}), which offers gpt-reserve, codex-auto-review)`)), [true, true]);
  t('and it says it cost nothing, once, so no router limit counts it as an unknown cost', r.out.match(/^\[preflight\] cost=.*$/gm), ['[preflight] cost=0 turns=0']);
  // A ticket that codes on a Codex subscription is refused the same way, before its Codex coding
  // worker's own preflight (codex-worker.mjs) makes any call: here its login lists the coding model, which
  // could stand in, so the review row names a listed model desk cannot verify.
  cpSync(join(root, 'tests', 'fixtures', 'codex_models_cache.json'), cache);
  const UNVERIFIED = codexCfg('codex-unverified', 'finder=gpt-reserve:medium refuter=gpt-reserve:low timeout=600');
  const codingSubs = join(T, 'codex-coding-subscriptions.md');
  writeFileSync(codingSubs, `| Tool | Name | Folder | Rule |\n|---|---|---|---|\n| codex | pro | ${codexHome} | default |\n\n| Coding default |\n|---|\n| codex pro |\n`);
  r = preflight({ ...codexEnv, DESK_SUBSCRIPTIONS: codingSubs, DESK_CONFIG: UNVERIFIED, AUTOPILOT_MODEL: 'gpt-5.6-sol', AUTOPILOT_CODEX_HOME: codexHome, AUTOPILOT_CODEX_SUB: 'pro' });
  t('DS-1481 AC1 a ticket coding on a Codex subscription is refused too, before its Codex worker\'s preflight runs', [r.status, existsSync(join(T, 'codex-calls')), /runner=codex/.test(r.out), /refusing to spawn/.test(r.out), r.out.includes('CODEXCAT FAIL     (config §3b Codex review (codex-models) finder model gpt-reserve cannot be verified)')], [1, false, false, true, true]);
  const codexOk = result(GOOD.replace('CODEX=BLOCKED', 'CODEX=OK'));
  say('reply.first', codexOk);
  r = preflight({ ...codexEnv, DESK_CONFIG: TEMPLATE });
  t('DS-2107 AC1 one another listed model stands in for starts the worker', [r.status, r.passed, /CODEXCAT ok {7}\(finder gpt-5\.6-sol in place of gpt-6\.1-sol/.test(r.out)], [0, true, true]);
  say('reply.first', codexOk);
  r = preflight({ ...codexEnv, DESK_CONFIG: LISTED });
  t('DS-1481 AC2 models the catalog lists pass the Codex check', [r.status, r.passed, /CODEXCAT ok {7}\(finder gpt-5\.6-sol, refuter default\)/.test(r.out)], [0, true, true]);
  rmSync(cache);
  say('reply.first', codexOk);
  r = preflight({ ...codexEnv, DESK_CONFIG: TEMPLATE });
  t('an unreadable review catalog holds the start without a model call', [r.status, r.passed, /CODEXCAT FAIL .*models_cache\.json is unreadable/.test(r.out), r.calls.length], [1, false, true, 0]);
  cpSync(join(root, 'tests', 'fixtures', 'codex_models_cache.json'), cache);
  // With the preflight lever on, a start that skips on a passed fingerprint still says it.
  const SKIP_CFG = codexCfg('codex-skip', 'finder=gpt-5.6-sol:medium refuter=gpt-5.6-sol:low timeout=600');
  writeFileSync(SKIP_CFG, readFileSync(SKIP_CFG, 'utf8').replace('| Phase 0 levers | `none` | `codex` |', '| Phase 0 levers | `none` | `preflight` `codex` |'));
  rmSync(record, { force: true });
  say('reply.first', codexOk);
  r = preflight({ ...codexEnv, DESK_CONFIG: SKIP_CFG });
  t('DS-1481 AC3 with the preflight lever on, a full preflight passes and is recorded', [r.status, r.passed, r.skipped], [0, true, false]);
  r = preflight({ ...codexEnv, DESK_CONFIG: SKIP_CFG });
  t('a skipped preflight still checks the review catalog', [r.status, r.skipped, r.passed, /CODEXCAT ok/.test(r.out)], [0, true, true, true]);
  rmSync(cache);
  r = preflight({ ...codexEnv, DESK_CONFIG: SKIP_CFG });
  t('a cached preflight cannot bypass an unreadable review catalog', [r.status, r.skipped, r.passed, /CODEXCAT FAIL/.test(r.out)], [1, false, false, true]);
  rmSync(record, { force: true });
  rmSync(join(T, 'reply.first'), { force: true });
}

// DS-1474 AC1 AC2: with cross-vendor reviews (codex-review yes, codex installed, the codex lever on), the
// preflight probes each §3b Codex review model through desk-codex, and a model the subscription refuses
// fails the spawn as a configuration fault naming the setting and the role. A fake codex answers as
// $T/codex-mode says; preflight-lever off, so every preflight runs. The login's catalog lists every
// model named here, so DS-1481's catalog check passes them on to the probe.
{
  const catHome = join(T, 'codex-home-1474');
  mkdirSync(catHome, { recursive: true });
  writeFileSync(join(catHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  writeFileSync(join(catHome, 'config.toml'), 'model = "gpt-6.1-sol"\n');
  writeFileSync(join(catHome, 'models_cache.json'), JSON.stringify({ models: ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra'].map((slug) => ({ slug })) }));
  const CROSS = join(T, 'cross.md');
  writeFileSync(CROSS, readFileSync(OFF, 'utf8')
    .replace('| `autopilot-workers` |', '| `codex-review` | Cross-vendor refutation | `yes` | `yes` |\n| `autopilot-workers` |')
    .replace('| Phase 0 levers | `none` | `none` |', '| Phase 0 levers | `none` | `codex` |\n| Codex review | `none` | `finder=gpt-6.2-sol:medium refuter=gpt-6.1-sol:low timeout=20` |'));
  writeFileSync(join(T, 'stub', 'codex'), `#!/usr/bin/env bash
[ "$1" = --version ] && { echo "codex-cli 1.0.0"; exit 0; }
[ "$1 $2" = "exec --help" ] && { [ "$(cat "${T}/codex-mode")" = old ] && echo "Usage: codex exec [OPTIONS]"; exit 0; }
[ "$1 $2" = "mcp list" ] && { [ "$(cat "${T}/codex-mode")" = nomcp ] && exit 1; echo '[]'; exit 0; }
out=""; prev=""; model=""
for a in "$@"; do [ "$prev" = --output-last-message ] && out="$a"; [ "$prev" = -m ] && model="$a"; prev="$a"; done
echo "provider: openai" >&2
echo "model: $model" >&2
echo "$model" >> "${T}/codex-calls"
case "$(cat "${T}/codex-mode")" in
  ok) echo CODEX_OK > "$out" ;;
  notfound) [ "$model" = gpt-6.2-sol ] && { echo "ERROR: model not found: gpt-6.2-sol" >&2; exit 1; }; echo CODEX_OK > "$out" ;;
  catalog) echo "error: the model is not in catalog" >&2; exit 1 ;;
  limit) echo "You've hit your usage limit." >&2; exit 1 ;;
esac
`);
  chmodSync(join(T, 'stub', 'codex'), 0o755);
  say('reply', result(GOOD.replace('CODEX=BLOCKED', 'CODEX=OK')));
  const probed = (m) => { say('codex-mode', m); rmSync(join(T, 'codex-calls'), { force: true }); rmSync(join(T, 'state', 'codex-probe.json'), { force: true }); return preflight({ CODEX_HOME: catHome, DESK_CONFIG: CROSS, DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md') }); };
  const codexCalls = () => (existsSync(join(T, 'codex-calls')) ? readFileSync(join(T, 'codex-calls'), 'utf8').trim().split('\n').sort() : []);
  r = probed('ok');
  t('DS-1474 AC1 the preflight probes each configured codex review model, and passes', [r.status, r.passed, codexCalls(), /CODEXM probe +ok/.test(r.out)], [0, true, ['gpt-6.1-sol', 'gpt-6.2-sol'], true]);
  r = probed('notfound');
  t('DS-1664 AC2 a finder model not found falls back to the refuter\'s, so the probe passes and the spawn goes ahead', [r.status, r.passed, codexCalls(), /CODEXM probe +ok/.test(r.out), /config fault/.test(r.out)], [0, true, ['gpt-6.1-sol', 'gpt-6.2-sol'], true, false]);
  r = probed('catalog');
  t('DS-1474 AC1 AC2 every model refused refuses the spawn, naming each role refused', [r.status, /CODEXM FAIL +\(config fault: config §3b Codex review \(codex-models\) finder model gpt-6.2-sol is not servable/.test(r.out), /refuter model gpt-6.1-sol is not servable/.test(r.out), /refusing to spawn/.test(r.out)], [1, true, true, true]);
  r = probed('limit');
  t('DS-1474 a probe failing for any other reason is the review\'s to meet: the spawn goes ahead, saying so', [r.status, r.passed, /CODEXM skipped +\(desk-codex probe exited 1/.test(r.out)], [0, true, true]);
  r = probed('old');
  t('DS-1935 a codex CLI lacking a flag desk passes does not stop the spawn, which says reviews run same-vendor', [r.status, r.passed, codexCalls(), /CODEXM skipped +\(config fault: this host's codex-cli 1\.0\.0 does not accept .*--no-subagents.*reviews will be same-vendor\)/.test(r.out)], [0, true, [], true]);
  rmSync(join(T, 'deskhome', 'hosts'), { recursive: true, force: true });
  r = probed('nomcp');
  t('DS-1933 desk\'s policy refusing the probe\'s call does not stop the spawn, which names the policy', [r.status, r.passed, codexCalls(), /CODEXM skipped +\(config fault: worker-policy\.mjs refused the Codex call: .*reviews will be same-vendor\)/.test(r.out)], [0, true, [], true]);
  writeFileSync(join(catHome, 'config.toml'), 'model = "gpt-6.1-sol"\nmodel_provider = "other"\n');
  r = probed('ok');
  t('DS-1933 login settings desk\'s policy refuses still stop the spawn, naming the policy and the role', [r.status, codexCalls(), /CODEXM FAIL +\(config fault: native-worker-config\.py refused the Codex call: .*\(the finder's\)\)/.test(r.out)], [1, [], true]);
  writeFileSync(join(catHome, 'config.toml'), 'model = "gpt-6.1-sol"\n');
  // With the preflight lever on, a pass stands only for the Codex review row it probed.
  const CROSS_ON = join(T, 'cross-on.md');
  writeFileSync(CROSS_ON, readFileSync(CROSS, 'utf8').replace('| `none` | `codex` |', '| `none` | `preflight` `codex` |'));
  rmSync(record, { force: true });
  say('codex-mode', 'ok');
  const onLever = (cfg) => preflight({ CODEX_HOME: catHome, DESK_CONFIG: cfg, DESK_SUBSCRIPTIONS: join(T, 'no-subscriptions.md') });
  r = onLever(CROSS_ON);
  t('DS-1474 AC1 preflight lever on: the first preflight probes the models and passes', [r.status, r.passed, r.skipped], [0, true, false]);
  t('DS-1474 the same row again: skipped on its fingerprint', onLever(CROSS_ON).skipped, true);
  const CROSS_ON2 = join(T, 'cross-on2.md');
  writeFileSync(CROSS_ON2, readFileSync(CROSS_ON, 'utf8').replace('finder=gpt-6.2-sol:medium', 'finder=gpt-6.1-terra:medium'));
  r = onLever(CROSS_ON2);
  t('DS-1474 AC1 a changed Codex review row is not skipped: the preflight runs and probes it', [r.status, r.skipped, /CODEXM probe +ok/.test(r.out)], [0, false, true]);
  say('reply', result(GOOD));
  rmSync(join(T, 'stub', 'codex'));
}

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
