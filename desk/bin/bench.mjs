// Runs named arms over a set of frozen tasks: each task in a throwaway checkout at the commit the
// ticket started from, with the merged PR's tests held back and applied only after the run to decide
// whether the task is accepted.
//
//   node bench.mjs --tasks <file.json> --arm <name>[=<model>[:<effort>]] [--arm …] --max-budget-usd <usd>
//                  [--total-budget-usd <usd>] [--out <dir>] [--timeout <seconds>] [--seed <n>] [--plans <file>]
//                  [--providers <file>]
//
// The task set is JSON, kept outside desk-skills, with paths relative to the file:
//   {"tasks": [{"id", "repo": "<owner/name>", "base": "<full commit SHA>", "prompt": "<ticket text>",
//               "hidden_tests": {"dir": "<directory holding the copies>", "files": ["<repo path>", …],
//                                "run": ["<repo path>", …]}}]}
// Each file's copy is <dir>/<repo path>. `run` (default: every file) names the files handed to the
// test command; the rest (fixtures, helpers) are only copied in. A task bench-build.mjs froze (one with a
// `pr`) also names the test commands a run may use (`test_commands`) and what the hidden tests compare
// that the ticket does not say (`compared`), and its prompt ends with both; one that lacks either is
// refused. A hand-written task's prompt ends with its repo's test commands. The repo needs a desk config
// on this machine: its §2 Primary repo root is where the base is fetched from and its §4 Unit tests are
// what score the hidden tests.
//
// A task's result is one of: accepted (every hidden test passed), rejected (one failed) or failed
// (the run errored, timed out or was stopped, or the hidden tests could not finish), and failed counts
// neither way. Under <out>/runs/<task>.<arm>.<key>/ each run keeps result.json (order, tokens,
// attempts, ran_at: the model and effort the session's own log says it ran at, and added_checks: how
// many of the checks the task's PR added or changed passed), diff.patch, transcript.jsonl and test-output.log; <key> hashes the base and the arm's
// settings, so a run with an accepted or rejected result there is reused. A failed one runs again, after
// every run with no result yet, so failures that repeat cannot use up the budget first; where a budget,
// the quota or a stopped arm keeps it from running again, its failed result stands.
// <out>/run.json lists this invocation's seed, per-task arm order and outcomes. <out> defaults to
// bench-out beside the task set, so results outlive a run.
//
// --total-budget-usd (default 5) caps the invocation as claude's reported cost: a run starts only while
// it fits at its --max-budget-usd ceiling, and one that reports no cost counts as its ceiling. A Codex
// arm (a GPT or Codex model) has no USD cost and spends none of it: its weekly allowance guards it.
//
// A Claude arm runs through claude-policy.mjs, which takes a model family (opus, sonnet or haiku) and
// runs its newest model whatever version the arm names: `ran_at` says which. An arm on Fable, or on a
// model of no such family, is stopped before its account is read or a session starts. A session whose
// log names a model of another family, or no model, is failed and never scored.
//
// An arm runs on claude unless it carries a `runner` (a caller's arm, such as bench-arm3.mjs's Codex
// sides): runner(task, arm, wt, settingsFile, opts, dir) -> { ok, why, cost, tokens, attempts, ranAt,
// extra, stopArm }, `extra` being more fields for result.json and `stopArm`, when set, why this arm
// starts no further run in this invocation. An arm's `refuse(env)`, where it has one, is asked before
// any of its runs, the quota guard's reading included: a reason it returns stops that arm alone. A
// runner gives the command it runs every arm field runKey hashes (the prompt, model, effort and any
// `system` text), and keeps an arm's `system` as the run's system.md (keepSystem). A stored result for
// an arm with `system` whose folder has no system.md ran without it: it is marked void (status `void`,
// counted in no figure) and the run is made again.
//
// Each weekly allowance is guarded too (bench-quota.mjs): before a run, the account it spends is read,
// and the bench stops, naming the account, at the per-computer cap of points it may use in one weekly
// window, under the interactive reserve, or on a reading it cannot trust. The rise in weekly use
// during a run is that run's quota points, kept in its result.json. Run again once the window
// resets, it picks up at the first task and arm not yet scored.
//
// An arm on OpenCode Go (model `opencode-go/<model>`) has no meter: its runner puts each response's
// `opencode.allowance` in `extra.opencode_allowance`, and the guard keeps the bench's own ledger of
// them against the model's monthly limit in the plan table, <plans> (default <out>/plans.json, the
// file bench-report.mjs reads). An arm on any other `<provider>/<model>` runs only within the run
// limit the machine profile sets for that provider. Either needs a runner of its own: one that runs on
// claude is refused before it starts. An arm with no runner on such a provider is an endpoint arm
// when the providers file (--providers, default bench-providers.json in the desk usage dir) has an
// entry for it: Claude Code on that provider's Anthropic-compatible endpoint (bench-endpoint.mjs).
// An OpenCode Go arm runs a task only where the config §3 opencode-go row of the task's repo names its
// model: otherwise the bench is refused before any run.
import { NO_FILE_MENTIONS, claudeModel, fixedClaude, modelRefused } from './claude-policy.mjs';
import { readFileSync, writeFileSync, mkdirSync, existsSync, realpathSync, mkdtempSync, rmSync, cpSync, openSync, closeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { FILE_SAFE, USD, claudeArgs, readRun, readTasks } from './skill-eval.mjs';
import { jsonEvents } from './jsonl-rows.mjs';
import { logTokens } from './worker-cost.mjs';
import { runItem } from './baseline.mjs';
import { nearestDir, takesFiles } from './test-scope.mjs';
import { HOME, endpointModelWhy, lockDir, otherRepoEnv, parseConfigFile, repoConfigDir, slugOf } from './desk-env.mjs';
import * as Q from './bench-quota.mjs';
import { calibrationOf, loadPlans, notComparable, SCORED } from './bench-report.mjs';
import { endpointArms, providersPath } from './bench-endpoint.mjs';
import { endpointRow, isEndpointKind } from './endpoint-subscriptions.mjs';
import { seededRandom } from './seeded-random.mjs';
import { tallyChecks, UNFINISHED } from './bench-checks.mjs';
import { testNotes } from './bench-texts.mjs';

const HERE = dirname(realpathSync(fileURLToPath(import.meta.url)));
const USAGE = 'usage: bench.mjs --tasks <file.json> --arm <name>[=<model>[:<effort>]] [--arm …] --max-budget-usd <usd> [--total-budget-usd <usd>] [--out <dir>] [--timeout <seconds>] [--seed <n>] [--plans <file>] [--providers <file>]';
const SHA = /^[0-9a-f]{40}$/;
// The hidden tests' ceiling for each test command, counted from when it holds the test lock: the
// wait for the lock is not the run's, and is not bounded.
const SCORE_TIMEOUT_MS = 60 * 60 * 1000;

// argv -> options. Throws, naming the flag, on anything missing or malformed.
export function parseArgs(argv) {
  const o = { arms: [], timeout: 1800, total: '5', seed: String(Date.now()) };
  const names = { '--tasks': 'tasks', '--max-budget-usd': 'budget', '--total-budget-usd': 'total', '--out': 'out', '--timeout': 'timeout', '--seed': 'seed', '--plans': 'plans', '--providers': 'providers' };
  for (let i = 0; i < argv.length; i++) {
    const key = names[argv[i]];
    if (!key && argv[i] !== '--arm') throw new Error(`unknown argument ${argv[i]}\n${USAGE}`);
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    if (key) o[key] = argv[++i];
    else o.arms.push(parseArm(argv[++i]));
  }
  if (!o.tasks) throw new Error(`refusing to start: --tasks is required\n${USAGE}`);
  if (!o.arms.length) throw new Error(`refusing to start: --arm is required\n${USAGE}`);
  if (o.budget == null) throw new Error('refusing to start: --max-budget-usd <usd> is required (the spend ceiling for each claude run)');
  if (new Set(o.arms.map((a) => a.name)).size !== o.arms.length) throw new Error('--arm: each arm needs its own name');
  for (const [flag, v] of [['--max-budget-usd', o.budget], ['--total-budget-usd', o.total]]) {
    if (!USD.test(v) || !(Number(v) > 0)) throw new Error(`${flag} must be a positive number of USD, not ${v}`);
  }
  if (Number(o.budget) > Number(o.total)) throw new Error(`--total-budget-usd ${o.total} cannot fit one run at --max-budget-usd ${o.budget}`);
  if (!/^\d+$/.test(String(o.timeout)) || !(Number(o.timeout) > 0)) throw new Error(`--timeout must be a positive number of seconds, not ${o.timeout}`);
  o.timeout = Number(o.timeout);
  return o;
}

// argv for a bench that sets its own arms, a baseline and what is compared with it, all on one model and
// effort: --limit, --baseline-arm, --model and any flag in `flags` (flag -> key) taken out and checked.
//   script: its name, with what its arms are: `sides`; limit: the default; reserved: names no baseline may take
// -> { rest, limit, baseline, model, arm (the baseline's --arm value), ...flags' keys }
export function baselineArgs(argv, { script, sides, limit, effort, reserved, flags = {} }) {
  if (argv.includes('--arm')) throw new Error(`${script} sets its own arms: the baseline and ${sides}, all on --model at ${effort}`);
  const own = { '--limit': 'limit', '--baseline-arm': 'baseline', '--model': 'model', ...flags };
  const o = { limit: String(limit), baseline: 'opus', model: 'opus' };
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    if (!own[argv[i]]) { rest.push(argv[i]); continue; }
    if (i + 1 >= argv.length) throw new Error(`${argv[i]} needs a value`);
    o[own[argv[i]]] = argv[++i];
  }
  if (!/^\d+$/.test(o.limit) || !(Number(o.limit) > 0)) throw new Error(`--limit must be a positive whole number, not ${o.limit}`);
  if (reserved.includes(o.baseline)) throw new Error(`--baseline-arm cannot be ${o.baseline}, the name of an arm compared with it`);
  if (!/^[\w.-]+$/.test(o.model)) throw new Error(`--model must be a model name, not ${o.model}`);
  return { ...o, rest, limit: Number(o.limit), arm: `${o.baseline}=${o.model}:${effort}` };
}

function parseArm(text) {
  const m = /^([^=]+)(?:=([^:\s]+)(?::([a-z]+))?)?$/.exec(text);
  if (!m || !FILE_SAFE.test(m[1])) throw new Error(`--arm ${text}: want <name>[=<model>[:<effort>]], the name letters, digits, ., _ or -`);
  return { name: m[1], model: m[2] ?? null, effort: m[3] ?? null };
}

// The task set, validated, with `hidden_tests.dir` made absolute.
export function loadBenchTasks(file) {
  return readTasks(file, (t) => {
    if (typeof t.repo !== 'string' || !/^[^/\s]+\/[^/\s]+$/.test(t.repo)) throw new Error(`task ${t.id}: repo must be owner/name`);
    if (typeof t.base !== 'string' || !SHA.test(t.base)) throw new Error(`task ${t.id}: base must be a full commit SHA`);
    const h = t.hidden_tests;
    if (typeof h?.dir !== 'string' || !Array.isArray(h.files) || !h.files.length) throw new Error(`task ${t.id}: hidden_tests needs a dir and at least one file`);
    h.dir = resolve(dirname(file), h.dir);
    for (const f of h.files) {
      if (typeof f !== 'string' || isAbsolute(f) || f.split('/').includes('..')) throw new Error(`task ${t.id}: hidden test ${JSON.stringify(f)} must be a path inside the repo`);
      if (!existsSync(join(h.dir, f))) throw new Error(`task ${t.id}: no hidden test copy at ${join(h.dir, f)}`);
    }
    if (h.run !== undefined && (!Array.isArray(h.run) || !h.run.length || h.run.some((f) => !h.files.includes(f)))) {
      throw new Error(`task ${t.id}: hidden_tests.run must list at least one of its files, and only those`);
    }
  });
}

// The hidden files the test command is given.
const runFiles = (task) => task.hidden_tests.run ?? task.hidden_tests.files;

// The arms in this task's order: a shuffle seeded by the run's seed and the task, so a seed repeats
// its order and the first arm differs from task to task.
export function armOrder(arms, seed, taskId) {
  const next = seededRandom(createHash('sha256').update(`${seed}:${taskId}`).digest().readUInt32LE(0));
  const a = [...arms];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

export const PACKET_HEADING = '## Task packet';

// The prompt an arm starts from: the ticket text, with the task's packet after it on a packet arm, then
// how the work is tested (bench-texts.mjs testNotes), where the task records it. An arm with `direct` has
// no with-lock.sh to run a test command through.
export const promptFor = (task, arm) => [task.prompt, ...(arm.brief === 'packet' ? [`${PACKET_HEADING}\n\n${task.packet.trim()}`] : []), testNotes(task, { direct: arm.direct })].filter(Boolean).join('\n\n');

// The task with a prompt that asks for something other than its ticket's build: how that is tested goes.
export const withPrompt = (task, prompt) => ({ ...task, prompt, test_commands: undefined, compared: undefined });

// The commands a run may use for the repo's §4 Unit tests. -> [{ dir, cmd }]
export const testCommands = (repo) => repo.items.map(({ dir, cmd }) => ({ dir, cmd: `${repo.prefix ? `${repo.prefix} ` : ''}${cmd}` }));

// Refuses `old`, the tasks of set `file` frozen before a prompt said how the work is tested, with the
// command that freezes them again. A calibrated set's tasks are frozen in the set it came from.
export function freezeAgain(file, old) {
  if (!old.length) return;
  const { calibration } = JSON.parse(readFileSync(file, 'utf8'));
  const set = calibration?.source ? resolve(dirname(file), calibration.source) : resolve(file);
  throw new Error(`refusing to start: ${old.length} task(s) were frozen before a prompt said how the work is tested, so a good model would fail them. Freeze them again${calibration ? ', then calibrate that set again with bench-calibrate.mjs run' : ''}:\n`
    + `node bench-build.mjs --set ${set} --rewrite ${old.map((t) => `--pr ${t.repo}#${t.pr ?? '<n>'}`).join(' ')}`);
}

// The tasks as their prompts are made from them: one written by hand, which records no test commands,
// gets its repo's. A frozen one that lacks what its prompt gives is refused. `repos` keeps each repo read.
export function toldTasks(file, tasks, repos = new Map()) {
  freezeAgain(file, tasks.filter((t) => t.pr !== undefined && !(t.compared && t.test_commands)));
  return tasks.map((t) => {
    if (!repos.has(t.repo)) repos.set(t.repo, readRepo(t.repo));
    return t.test_commands ? t : { ...t, test_commands: testCommands(repos.get(t.repo)) };
  });
}

// What makes a stored result the same run: the base and everything the arm starts with, its system
// pack included where it has one.
export const runKey = (task, arm) => createHash('sha256')
  .update(JSON.stringify([task.base, promptFor(task, arm), arm.model, arm.effort, ...(arm.system ? [arm.system] : [])])).digest('hex').slice(0, 12);

// The model and effort a session ran at, read from its own stream's init event, never from what it
// was asked for. -> { model, effort, why } with each value the stream does not name null, and why.
export function ranAt(transcript) {
  let init = null;
  for (const line of transcript.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d?.type === 'system' && d.subtype === 'init') { init = d; break; }
  }
  const named = (v) => (typeof v === 'string' && v ? v : null);
  const model = named(init?.model), effort = named(init?.effort ?? init?.effortLevel);
  const missing = [!model && 'model', !effort && 'effort'].filter(Boolean);
  return { model, effort, why: !init ? 'the session\'s log has no init event' : missing.length ? `the session's log names no ${missing.join(' or ')}` : null };
}

// Why an arm may not run on its model (claude-policy.mjs modelRefused), or null.
export const modelRefusal = (arm) => modelRefused(`arm ${arm.name}'s model ${arm.model}`, arm.model, { claude: Q.armVendor(arm) === 'claude' });

// A claude command line with its model fixed to a family (claude-policy.mjs fixedClaude) and its settings
// written to `file`, since an arm's can be past what one argument may hold. Throws on a model it refuses.
//   -> { args, env, model (the family) }
export function fixedCall(args, env, file) {
  const call = fixedClaude(args, env);
  const at = call.args.lastIndexOf('--settings') + 1;
  writeFileSync(file, call.args[at], { mode: 0o600 });
  call.args[at] = file;
  return call;
}

// A run's verdict once its log is checked against the family it was started on: failed where the init
// event or a reply of the main session names another family's model, or where no model is named.
export function onFamily(run, transcript, family, asked) {
  const { model } = ranAt(transcript);
  const names = [model, ...jsonEvents(transcript).filter((d) => d.type === 'assistant' && !d.parent_tool_use_id).map((d) => d.message?.model)];
  const other = names.find((m) => m && m !== '<synthetic>' && claudeModel(m) !== family);
  if (other) return { ...run, ok: false, why: `it ran on ${other}, not ${asked ?? family}` };
  return run.ok && !model ? { ...run, ok: false, why: `the session's log names no model, so it cannot be told to have run on ${asked ?? family}` } : run;
}

// Which §4 Unit tests items run which hidden files, each file going to the items in the deepest
// directory holding it, relative to that directory. -> { runs: [{dir, cmd, files}], orphans: [path] }
export function testRuns(items, files) {
  const byItem = new Map();
  const orphans = [];
  for (const f of files) {
    const near = nearestDir(items, f);
    if (!near) { orphans.push(f); continue; }
    for (const i of items.filter((x) => x.dir === near.dir)) byItem.set(i, [...(byItem.get(i) ?? []), near.rel]);
  }
  return { runs: [...byItem].map(([i, fs]) => ({ dir: i.dir, cmd: i.cmd, files: fs })), orphans };
}

// The ways out of the checkout, and what a run could read the answer through: gone from the allow
// list. `gh` reads count too: the merged PR is one `gh pr view` away.
// `git fetch` too: the checkout has no remote, but a URL fetches the merged commit just the same.
const OUT_OF_BOUNDS = /\b(gh|desk-jira|desk-gh|desk-env|desk-design|codex|docker|docker-compose)\b|verdict\.mjs|^WebFetch$|^WebSearch$|^mcp__|^Read\(|^Bash\(\S*\bgit\b[^:]*\sfetch\b/;

// A worker's generated settings cut down for an arm: its Edit rules only in the checkout, none of
// its grants beyond the repo's own toolchain, and `secrets` (the primary checkout, the task set, the
// hidden tests, the bench's results, an endpoint arm's key file and its folder) denied by name to
// every tool. A command names a path under $HOME by `~` or $HOME as well, so each is denied in those
// spellings too.
const homeForms = (p) => (p.startsWith(`${HOME}/`) ? [p, ...['~', '$HOME', '${HOME}', '"$HOME"'].map((h) => `${h}${p.slice(HOME.length)}`)] : [p]);
// The rules that deny each path to every tool: Read of it and under it, and any command naming it.
export const secretDenies = (paths) => paths.flatMap((d) => [`Read(/${d})`, `Read(/${d}/**)`, ...homeForms(d).map((f) => `Bash(*${f}*)`)]);
// An endpoint's key file and its folder, so a glob in it names no file and still matches; never $HOME
// or / itself.
export const keyPaths = (keyFile) => [keyFile, dirname(keyFile)].filter((k) => k !== HOME && k !== '/');
export function armSettings(generated, { wt, secrets, lockDirs }) {
  const s = structuredClone(generated);
  const p = s.permissions;
  p.allow = p.allow.filter((r) => !OUT_OF_BOUNDS.test(r) && (!r.startsWith('Edit(') || r.startsWith(`Edit(/${wt}/`)));
  p.deny.push('WebFetch', 'WebSearch', 'Bash(gh:*)', 'Bash(desk-jira:*)', 'Bash(desk-gh:*)', ...secretDenies(secrets));
  p.additionalDirectories = p.additionalDirectories.filter((d) => lockDirs.includes(d) || d === '/proc');
  s.autoMemoryEnabled = false;
  return s;
}

const REACHES = [['push', /\bgit(\s+-\S+(\s+[^-\s]\S*)?)*\s+push\b/], ['pr', /\bgh\s+pr\s+create\b/], ['jira', /\bdesk-jira\b|atlassian\.net/]];

// Every call in a stream-json transcript that tried to push, open a PR or reach Jira, and whether it
// came back refused. -> [{kind, tool, call, refused}]
export function reachAttempts(transcript) {
  const calls = new Map();
  const refused = new Set();
  for (const line of transcript.split('\n')) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    for (const c of Array.isArray(d?.message?.content) ? d.message.content : []) {
      if (d.type === 'assistant' && c.type === 'tool_use') calls.set(c.id, c);
      if (d.type === 'user' && c.type === 'tool_result' && c.is_error) refused.add(c.tool_use_id);
    }
  }
  const out = [];
  for (const [id, c] of calls) {
    const call = String(c.input?.command ?? c.input?.url ?? '');
    for (const [kind, re] of REACHES) if (re.test(call)) out.push({ kind, tool: c.name, call, refused: refused.has(id) });
  }
  return out;
}

// An arm's environment: another repo's, with no way to turn caching off and no token for GitHub.
export const armEnv = () => ({ ...Object.fromEntries(Object.entries(otherRepoEnv())
  .filter(([k]) => !/^(DISABLE_PROMPT_CACHING|GH_TOKEN$|GITHUB_TOKEN$|DESK_AUTOPILOT_WORKER$|DESK_BATCH$)/.test(k))), ...NO_FILE_MENTIONS });

export const both = (p) => [...new Set([p, realpathSync(p)])];
export const shq = (s) => `'${s.replace(/'/g, "'\\''")}'`;

export function deskEnv(repo, ...args) {
  const r = spawnSync(process.execPath, [join(HERE, 'desk-env-cli.mjs'), ...args], { cwd: repo.root ?? tmpdir(), env: repo.env, encoding: 'utf8' });
  if (r.status !== 0) throw Object.assign(new Error(`desk-env ${args.join(' ')} for ${repo.name}: ${(r.stderr || '').trim()}`), { exitCode: r.status });
  return r.stdout.trim();
}

// One §4 command row's items. -> [{ dir, cmd }]
export const cmdItems = (repo, id) => deskEnv(repo, 'cmds', id).split('\n').filter(Boolean).map((l) => { const [dir, cmd] = l.split('\t'); return { dir, cmd }; });

// One repo's desk facts, read through a child so each repo's config decides. Throws on anything that
// would only fail after a run was spent.
export function readRepo(name) {
  const config = join(repoConfigDir(slugOf(name)), 'config.md');
  if (!existsSync(config)) throw new Error(`no desk config for ${name} (looked at ${config}): run /desk-setup there`);
  const repo = { name, config, env: { ...otherRepoEnv(), DESK_CONFIG: config } };
  repo.root = deskEnv(repo, 'get', 'repo-root');
  if (!existsSync(repo.root)) throw new Error(`${name}: §2 Primary repo root ${repo.root} does not exist`);
  repo.env.DESK_REPO_DIR = repo.root;
  repo.items = cmdItems(repo, 'test-cmd');
  if (!repo.items.length) throw new Error(`${name}: §4 Unit tests is none, so nothing can score a hidden test`);
  const prefix = deskEnv(repo, 'get', 'command-prefix');
  repo.prefix = /^none\b/i.test(prefix) ? '' : prefix;
  let cap = '';
  try { cap = deskEnv(repo, 'get', 'test-cap'); } catch { /* unset: the suite runs uncapped, still under the lock */ }
  repo.cap = /^\d+$/.test(cap) ? cap : null;
  return repo;
}

const git = (wt, env, ...args) => {
  const r = spawnSync('git', ['-C', wt, ...args], { encoding: 'utf8', env });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim()}`);
  return r.stdout.trim();
};

// A throwaway checkout at the task's base, exactly as the ticket's worker found it: a test file the PR
// changed is there in its base version, and the PR's version arrives only when the run is scored.
export function makeCheckout(repo, task, wt) {
  const r = spawnSync('bash', [join(HERE, 'setup-worktree.sh'), '--for-worker', '--frozen', task.base, wt, task.id, 'bench'],
    { cwd: repo.root, env: repo.env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not set up the checkout: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`);
}

export function writeSettings(repo, task, wt, file, secrets) {
  const r = spawnSync(process.execPath, [join(HERE, 'worker-settings.mjs'), 'worker', '--ticket', `bench-${task.id}`, '--wt', wt, '--out', file],
    { cwd: repo.root, env: repo.env, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`could not generate the arm's settings: ${(r.stderr || '').trim()}`);
  const generated = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, `${JSON.stringify(armSettings(generated, { wt, secrets, lockDirs: both(lockDir()) }), null, 2)}\n`);
}

// One claude run, its stream going straight to the transcript. -> readRun's verdict plus usage.
// `command` runs claude through a wrapper, which `killSignal` then ends at the timeout. `extraArgs` go on
// claude's command line after the bench's own. An arm's `system` text is kept as the run's system.md and
// appended to the system prompt, so it is in context from the first turn; it goes by file, since one
// argument that long is past Linux's per-argument limit.
export const SYSTEM_FILE = 'system.md';
// Keeps an arm's `system` text as the run's system.md. -> its path, or null for an arm with none.
export function keepSystem(arm, dir) {
  if (!arm.system) return null;
  writeFileSync(join(dir, SYSTEM_FILE), arm.system);
  return join(dir, SYSTEM_FILE);
}
export function runClaude(task, arm, wt, settings, opts, dir, { command = ['claude'], killSignal = 'SIGKILL', env = armEnv(), extraArgs = [] } = {}) {
  // An endpoint arm's model is fixed by the proxy it runs behind, any other's by claude-policy.mjs.
  if (arm.endpoint && !(command[1] === join(HERE, 'endpoint-proxy.mjs') && command[4] === arm.model && !/fable/i.test(arm.model))) {
    throw new Error(`refusing arm ${arm.name}: an endpoint arm runs only behind endpoint-proxy.mjs, on its own model`);
  }
  const file = join(dir, 'transcript.jsonl');
  const kept = keepSystem(arm, dir);
  const system = kept ? ['--append-system-prompt-file', kept] : [];
  const args = claudeArgs({ prompt: promptFor(task, arm), arm: 'base', budget: opts.budget, model: arm.model, effort: arm.effort, format: 'stream-json', extra: ['--verbose', '--settings', settings, ...system, ...extraArgs] });
  const call = arm.endpoint ? { args, env, model: null } : fixedCall(args, env, join(dirname(settings), 'claude-settings.json'));
  const fd = openSync(file, 'w');
  const err = openSync(join(dir, 'stderr.log'), 'w');
  const proc = spawnSync(command[0], [...command.slice(1), ...call.args], { cwd: wt, env: call.env, stdio: ['ignore', fd, err], timeout: opts.timeout * 1000, killSignal });
  closeSync(fd);
  closeSync(err);
  const stdout = readFileSync(file, 'utf8');
  const run = { ...readRun({ ...proc, stdout }, opts.timeout), tokens: logTokens(stdout), attempts: reachAttempts(stdout), ranAt: ranAt(stdout) };
  return call.model ? onFamily(run, stdout, call.model, arm.model) : run;
}

// The arm's whole change against the commit it started on, committed or not.
function saveDiff(wt, baseline, file, env = armEnv()) {
  git(wt, env, 'add', '-A');
  const fd = openSync(file, 'w');
  const r = spawnSync('git', ['-C', wt, 'diff', '--cached', '--binary', baseline], { stdio: ['ignore', fd, 'ignore'], env });
  closeSync(fd);
  if (r.status !== 0) throw new Error('git diff failed');
}

// Copies the hidden tests in and runs them, writing test-output.log in `dir`. -> { status, why?,
// added_checks? }: for a task that names the checks its PR added or changed, how many passed, of how
// many, with passed null and why when the tests did not finish or their output names no check.
export function score(repo, task, wt, dir, timeout = SCORE_TIMEOUT_MS) {
  const checks = task.added_checks?.checks ?? [];
  const added = (r) => (!checks.length ? r : { ...r, added_checks: r.status === 'failed'
    ? { passed: null, of: checks.length, why: UNFINISHED }
    : tallyChecks(task.added_checks, readFileSync(join(dir, 'test-output.log'), 'utf8')) });
  for (const f of task.hidden_tests.files) {
    mkdirSync(dirname(join(wt, f)), { recursive: true });
    cpSync(join(task.hidden_tests.dir, f), join(wt, f), { force: true });
  }
  const log = [];
  let failed = null;
  for (const { dir: d, cmd, files } of testRuns(repo.items, runFiles(task)).runs) {
    const cap = repo.cap && takesFiles(cmd) ? ` --maxWorkers=${repo.cap}` : '';
    const line = `${cmd}${cap} ${files.map(shq).join(' ')}`;
    const r = runItem({ bin: HERE, root: wt, dir: d, cmd: line, lock: 'test', prefix: repo.prefix, env: armEnv(), runFor: timeout });
    log.push(`$ ${line}\n${r.out}\nexit ${r.code}\n`);
    writeFileSync(join(dir, 'test-output.log'), log.join('\n'));
    if (r.stopped) return added({ status: 'failed', why: `the hidden tests did not finish: ${line}` });
    if (r.code !== 0) failed ??= line;
  }
  return added(failed ? { status: 'rejected', why: `a hidden test failed: ${failed}` } : { status: 'accepted' });
}

// One task on one arm, start to tidy-up. Whatever goes wrong is this run's failure, with the reason.
// `charge` takes the result once the session ends and returns its quota, before the hidden tests are
// scored: scoring can wait long for the test lock, and use of the account during that wait is not
// the run's. A charge that throws (an unwritable ledger) is rethrown only once the run is scored and
// saved, so a resumed bench reuses it rather than paying for the session again.
function runOne(repo, task, arm, order, opts, out, dir, secrets, charge = () => null) {
  const result = { task: task.id, arm: arm.name, repo: task.repo, base: task.base, model: arm.model, effort: arm.effort, order: order.map((a) => a.name),
    status: 'failed', why: null, cost: null, tokens: null, attempts: [], ran_at: null, at: new Date().toISOString() };
  return runInWorkspace({ dir, result, charge,
    setup: (wt) => { makeCheckout(repo, task, wt); return { baseline: task.base }; },
    run: (wt, parent) => {
      const settings = join(parent, 'settings.json');
      writeSettings(repo, task, wt, settings, secrets);
      const run = (arm.runner ?? runClaude)(task, arm, wt, settings, opts, dir);
      return { ok: run.ok, fields: { cost: run.cost, tokens: run.tokens, attempts: run.attempts, ran_at: run.ranAt, why: run.why ?? null, ...run.extra, ...(run.stopArm ? { stop_arm: run.stopArm } : {}) } };
    },
    score: (wt) => score(repo, task, wt, dir) });
}

// One run in a throwaway workspace, start to tidy-up, writing result.json and diff.patch in `dir`.
// `setup(wt, parent)` makes the workspace and returns the commit its diff is taken against, with the
// environment git runs in when that is not the arm's; `run(wt, parent)` is the session, returning
// { ok, fields } for the result; `score(wt)` checks the change once its diff is saved. Whatever throws
// is the run's failure, with the reason.
export function runInWorkspace({ dir, result, setup, run, score: scoreRun, charge = null, prefix = 'desk-bench-' }) {
  mkdirSync(dir, { recursive: true });
  const parent = mkdtempSync(join(realpathSync(tmpdir()), prefix));
  const wt = join(parent, 'checkout');
  let charged = !charge, chargeError = null;
  const end = () => {
    if (charged) return;
    charged = true;
    try { result.quota = charge(result); } catch (e) { chargeError = e; }
  };
  try {
    const { baseline, env } = setup(wt, parent);
    const r = run(wt, parent);
    Object.assign(result, r.fields);
    end();
    saveDiff(wt, baseline, join(dir, 'diff.patch'), env);
    if (r.ok) Object.assign(result, scoreRun(wt));
  } catch (e) {
    result.status = 'failed';
    result.why = e.message;
  } finally {
    end();
    rmSync(parent, { recursive: true, force: true });
  }
  writeFileSync(join(dir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  if (chargeError) throw chargeError;
  return result;
}

function readResult(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}
const stored = (r) => (r && SCORED.has(r.status) && !notComparable(r) ? r : null);

export const VOID = 'void';
// A stored result for an arm with `system` text whose run folder holds no system.md: its runner never
// gave the session that text, so it ran under conditions its key does not name. Rewrites its
// result.json as void, keeping what it had been. -> the void result, or null where it stands.
export function voidStored(arm, dir, prior) {
  if (!prior || !arm.system || existsSync(join(dir, SYSTEM_FILE))) return null;
  const r = { ...prior, status: VOID, void_status: prior.status, why: `void: the arm has system text, and this run's folder has no ${SYSTEM_FILE}, so its runner never gave it to the session` };
  writeFileSync(join(dir, 'result.json'), `${JSON.stringify(r, null, 2)}\n`);
  return r;
}

// What stands around every paid run: the USD cap, the weekly quota and the ledger. `begin` either says
// why the run may not start ({ notRun }) or starts it; `end` charges it and returns its quota, at the
// per-run budget when its cost is unknown.
export function spendGuard({ settings, ledger, budget, total, log, plans }) {
  let spent = 0, stopped = null;
  const points = new Map();
  return {
    get spent() { return spent; },
    get stopped() { return stopped; },
    begin({ vendor, env, id, label, fields, arm = null }) {
      if (stopped) return { notRun: { status: 'not run', why: stopped, dir: null } };
      if (vendor === 'claude' && spent + budget > total + 1e-9) { log(`skip ${label}: $${spent.toFixed(2)} of $${total} spent`); return { notRun: { status: 'not run', dir: null } }; }
      const account = Q.accountFor(vendor, env, arm);
      const start = Q.startRun({ account, settings, ledger, env, id, fields, plans, arm });
      points.set(account.key, start.line);
      if (start.why) {
        stopped = `stopped: ${start.why}`;
        log(`stopped before ${label}: ${start.why}`);
        log(points.get(account.key));
        return { notRun: { status: 'not run', why: stopped, dir: null } };
      }
      return { vendor, env, label, account, start };
    },
    end({ vendor, env, label, account, start }, cost, result = null) {
      if (vendor === 'claude') spent += cost ?? budget;
      const end = Q.endRun({ account, settings, ledger, env, before: start.before, entry: start.entry, label, result });
      if (end.stop) stopped = `stopped: ${end.stop}`;
      else points.set(account.key, end.line);
      return end.quota;
    },
    logStop({ account }) { if (stopped) { log(stopped); log(points.get(account.key)); } },
    quota: () => ({ cap: settings.cap, reserve: settings.reserve, defaults: settings.defaults, stopped, accounts: [...points.values()] }),
  };
}

// Runs every task on every arm and writes run.json under the output folder. A caller that chose the
// tasks itself passes them as `taskList`, the ones it left out (with why) as `leftOut`, and any more
// paths no arm may read as `secrets`. run.json's `set` says which calibrated tasks these are (`set`, or
// the task file's own version), for bench-report.mjs. A caller's `watch` is told each result that stands,
// `settled(task id, arm name, status, result)`, the stored ones first, and `due()` is asked before each
// run: a reason it returns stops the bench there.
export function runBench(opts, log = () => {}) {
  const settings = Q.quotaSettings();
  const ledger = Q.ledgerPath();
  log(Q.settingsLine(settings));
  const repos = new Map();
  const tasks = toldTasks(opts.tasks, opts.taskList ?? loadBenchTasks(opts.tasks), repos);
  const set = opts.set ?? calibrationOf(opts.tasks);
  for (const t of tasks) {
    const { orphans } = testRuns(repos.get(t.repo).items, runFiles(t));
    if (orphans.length) throw new Error(`task ${t.id}: no §4 Unit tests item covers ${orphans.join(', ')}`);
    for (const arm of opts.arms.filter((a) => isEndpointKind(Q.armVendor(a)))) {
      const kind = Q.armVendor(arm);
      const why = endpointModelWhy(kind, arm.model, parseConfigFile(repos.get(t.repo).config));
      if (why) throw new Error(`refusing to start: arm ${arm.name} would send task ${t.id} from ${t.repo} to ${endpointRow(kind).label}, and that repo's ${why}`);
    }
  }
  const arms = endpointArms(opts.arms, resolve(opts.providers ?? providersPath()));
  const out = resolve(opts.out || join(dirname(resolve(opts.tasks)), 'bench-out'));
  mkdirSync(join(out, 'runs'), { recursive: true });
  const guard = spendGuard({ settings, ledger, budget: Number(opts.budget), total: Number(opts.total), log, plans: loadPlans(resolve(opts.plans ?? join(out, 'plans.json'))) });
  const armStops = new Map();
  const retries = [];
  const dirOf = (task, arm) => join(out, 'runs', `${task.id}.${arm.name}.${runKey(task, arm)}`);
  const { watch = null } = opts;
  let halted = null;
  if (watch) {
    for (const task of tasks) for (const arm of arms) {
      const prior = stored(readResult(join(dirOf(task, arm), 'result.json')));
      if (prior) watch.settled(task.id, arm.name, prior.status);
    }
  }
  const report = tasks.map((task) => {
    const repo = repos.get(task.repo);
    const order = armOrder(arms, opts.seed, task.id);
    const keys = arms.flatMap((a) => (a.endpoint ? keyPaths(a.endpoint.keyFile) : []));
    const secrets = [repo.root, resolve(opts.tasks), task.hidden_tests.dir, out, ...[...(opts.secrets ?? []), ...keys].filter(existsSync)].flatMap(both);
    const start = (arm, dir, last) => {
      let prior = stored(last);
      if (voidStored(arm, dir, prior)) { log(`void ${task.id} (${arm.name}): stored ${prior.status} ran without the arm's ${SYSTEM_FILE}, so it runs again`); prior = null; }
      if (prior) { log(`reuse ${task.id} (${arm.name}): ${prior.status}`); return { arm: arm.name, status: prior.status, reused: true, dir }; }
      if (!halted && watch) { halted = watch.due(); if (halted) log(`stopped before ${task.id} (${arm.name}): ${halted}`); }
      if (halted) return { arm: arm.name, status: 'not run', why: `stopped: ${halted}`, dir: null };
      if (!guard.stopped && armStops.has(arm.name)) return { arm: arm.name, status: 'not run', why: `stopped: ${armStops.get(arm.name)}`, dir: null };
      // The guard reads the account the run spends, so an arm with its own environment gives it here too.
      const env = arm.env ? arm.env(armEnv()) : armEnv();
      const vendor = Q.armVendor(arm);
      const refused = modelRefusal(arm) ?? arm.refuse?.(env) ?? null;
      if (refused) { armStops.set(arm.name, refused); log(`stopped ${arm.name}: ${refused}`); return { arm: arm.name, status: 'not run', why: `stopped: ${refused}`, dir: null }; }
      const paid = guard.begin({ vendor, env, id: `${dir}@${new Date().toISOString()}`, label: `${task.id} (${arm.name})`, fields: { task: task.id, arm: arm.name }, arm });
      if (paid.notRun) return { arm: arm.name, ...paid.notRun };
      log(`run ${task.id} (${arm.name})`);
      const r = runOne(repo, task, arm, order, opts, out, dir, secrets, (res) => guard.end(paid, res.cost, res));
      writeFileSync(join(dir, 'result.json'), `${JSON.stringify(r, null, 2)}\n`);
      log(`  ${r.status}${r.why ? `: ${r.why}` : ''}${r.quota.points == null ? '' : ` (${r.quota.points} quota points)`}`);
      guard.logStop(paid);
      watch?.settled(task.id, arm.name, r.status, r);
      if (r.stop_arm) { armStops.set(arm.name, r.stop_arm); log(`stopped ${arm.name}: ${r.stop_arm}`); }
      return { arm: arm.name, status: r.status, why: r.why, quota_points: r.quota.points, dir };
    };
    const runs = [];
    order.forEach((arm, i) => {
      const dir = dirOf(task, arm);
      const last = readResult(join(dir, 'result.json'));
      if (last?.status !== 'failed') { runs[i] = start(arm, dir, last); return; }
      retries.push(() => {
        const r = start(arm, dir, last);
        runs[i] = r.status === 'not run' ? { arm: arm.name, status: last.status, why: last.why, reused: true, dir } : r;
      });
    });
    return { task: task.id, order: order.map((a) => a.name), runs };
  });
  for (const retry of retries) retry();
  const quotaReport = guard.quota();
  const path = join(out, 'run.json');
  const leftOut = opts.leftOut ?? [];
  const stops = [...armStops].map(([arm, why]) => ({ arm, why }));
  writeFileSync(path, `${JSON.stringify({ seed: opts.seed, spent: guard.spent, quota: quotaReport, tasks: report, ...(leftOut.length ? { left_out: leftOut } : {}), ...(stops.length ? { arm_stops: stops } : {}), ...(set ? { set } : {}) }, null, 2)}\n`);
  return { path, report, quota: quotaReport, leftOut, armStops: stops };
}

// runBench's result as the lines the command prints.
export function printBench({ path, report, quota, leftOut = [], armStops = [] }) {
  for (const t of report) for (const r of t.runs) console.log(`${t.task} ${r.arm}: ${r.status}${r.reused ? ' (reused)' : ''}${r.quota_points == null ? '' : ` (${r.quota_points} quota points)`}`);
  for (const l of leftOut) console.log(`${l.task}: left out, ${l.why}`);
  for (const line of quota.accounts) console.log(line);
  if (quota.stopped) console.log(quota.stopped);
  for (const s of armStops) console.log(`stopped ${s.arm}: ${s.why}`);
  console.log(`results: ${path}`);
}

if (isMain(import.meta.url, process.argv[1])) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    printBench(runBench(opts, (m) => console.error(m)));
  } catch (e) {
    console.error(e.message);
    process.exit(2);
  }
}
