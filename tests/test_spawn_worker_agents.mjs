// suite: spawn worker agents (a spawned worker can run desk-review's learned-checks step, and gets its named review agents with no .claude/agents; DS-1435: the window of the model it launches on; DS-1439: the 1-hour prompt cache it keeps; DS-1436: the stage sections a task try starts with on each start-text arm; and DS-1599: the chaining section, only with its lever on)
// layer: L2
// budget: 100 DS-1858 (79 CPU s at p90 over 37 CI runs, 2026-12-20 to 12-22)
// covers: desk/bin/spawn-worker.sh desk/bin/worker-settings.mjs skills/desk-autopilot/references/worker-contract-chaining.md desk/bin/worker-agents.mjs desk/bin/review-misses.mjs skills/desk-review/references/** skills/desk-autopilot/references/worker-contract-stage-3.md skills/desk-autopilot/references/worker-contract-stage-3-commands.md skills/desk-autopilot/references/worker-contract-task.md skills/desk-autopilot/references/autopilot-worker-contract.md
// spawn-worker.sh is run in a dry run through a stub claude that records its argv, in a repo with no
// .claude/agents. The --settings file it launched the worker with allows the review-misses.mjs command
// desk-review's Phase 3 names, run alone, and denies no form of it; desk-review says what to write when
// that step is refused anyway. The --agents file holds every named agent desk-review dispatches, and
// desk-review says that is how they arrive. Scratch HOME and repo only.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync, chmodSync, cpSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const refs = join(root, 'skills', 'desk-review', 'references');
const review = readdirSync(refs).map((f) => readFileSync(join(refs, f), 'utf8')).join('\n');
const flat = (s) => s.replace(/\s+/g, ' ');

const T = scratch('spawn-agents-');
for (const d of ['home', 'state', 'stub', 'repo']) mkdirSync(join(T, d), { recursive: true });
cpSync(join(root, 'agents'), join(T, 'home', '.claude', 'agents'), { recursive: true });
const git = (...a) => spawnSync('git', ['-C', join(T, 'repo'), ...a], { env: { ...process.env, HOME: join(T, 'home'), GIT_CONFIG_NOSYSTEM: '1' } });
git('init', '-q', '-b', 'main'); git('-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
writeFileSync(join(T, 'config.md'), `## 0. Repo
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
const SID = '11111111-2222-3333-4444-555555555555';
const stub = join(T, 'stub', 'claude');
writeFileSync(stub, `#!/usr/bin/env bash
if [ "$1" = agents ]; then printf '[{"sessionId":"%s","pid":4242}]' "${SID}"; exit 0; fi
if [ "$1" = --version ]; then echo '2.1.0 (Claude Code)'; exit 0; fi
if [ "$1" = --help ]; then exit 0; fi
n=0; while [ -e "$STUB_LOG.$n" ]; do n=$((n+1)); done
printf '%s\\0' "$@" > "$STUB_LOG.$n.tmp"
prev=""; for arg in "$@"; do
  if [ "$prev" = --settings ]; then cp "$arg" "$STUB_LOG.$n.settings"; break; fi
  prev="$arg"
done
printf '%s' "\${DESK_CONTEXT_WINDOW-unset}" > "$STUB_LOG.$n.window"
printf '%s' "\${FORCE_PROMPT_CACHING_5M-unset}" > "$STUB_LOG.$n.cache"
mv "$STUB_LOG.$n.tmp" "$STUB_LOG.$n"
`);
chmodSync(stub, 0o755);
const env = () => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete e[k];
  return { ...e, HOME: join(T, 'home'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${join(T, 'stub')}:${process.env.PATH}`,
    DESK_CONFIG: join(T, 'config.md'), DESK_HOME: join(root, 'desk'), DESK_STATE: join(T, 'state'),
    DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_QUEUE: join(T, 'queue.json'), DESK_SKILLS_DIR: join(root, 'skills'),
    AUTOPILOT_PORT: '3999', AUTOPILOT_BRANCH: 'fix/fix-thing', AUTOPILOT_DRY_RUN: '1', STUB_LOG: join(T, 'run') };
};

t('the worktree has no .claude/agents', existsSync(join(T, 'repo', '.claude', 'agents')), false);
const r = spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'fix-thing', join(T, 'repo'), SID],
  { cwd: join(T, 'repo'), env: env(), encoding: 'utf8', timeout: 60000 });
const f = join(T, 'run.0');
for (let i = 0; i < 50 && !(existsSync(f) && statSync(f).size); i++) spawnSync('sleep', ['0.1']);
const a = existsSync(f) ? readFileSync(f, 'utf8').split('\0').slice(0, -1) : [];
const val = (flag) => (a.includes(flag) ? a[a.indexOf(flag) + 1] : undefined);
t('the worker is launched with --settings and --agents', [r.status, !!val('--settings'), !!val('--agents')], [0, true, true]);
t('AC4 and with --setting-sources "", so the agents reach it only through --agents', val('--setting-sources'), '');
const json = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return {}; } };

// ---- AC1/AC2: the learned-checks step either runs or is skipped with a stated reason
const perms = json(join(T, 'run.0.settings')).permissions ?? {};
const glob = (s) => new RegExp(`^${s.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
// A `prefix:*` rule is read both as a bare and a word-bounded prefix, as test_worker_settings.sh does.
const matches = (rule, cmd, bounded) => {
  const m = /^Bash\((.*)\)$/.exec(rule);
  if (!m) return false;
  if (!m[1].endsWith(':*') || m[1].slice(0, -2).includes('*')) return glob(m[1]).test(cmd);
  const pre = m[1].slice(0, -2);
  return bounded ? cmd === pre || cmd.startsWith(`${pre} `) : cmd.startsWith(pre);
};
const either = (rules, cmd) => (rules ?? []).filter((x) => matches(x, cmd, false) || matches(x, cmd, true));
const named = /`node <desk bin>\/review-misses\.mjs`/.test(review);
t('AC2 desk-review Phase 3 names the command it runs', named, true);
const cmd = `node ${join(root, 'desk', 'bin')}/review-misses.mjs`;
t('AC1 the spawned worker\'s settings allow that command, either way a prefix rule is read',
  [false, true].map((b) => (perms.allow ?? []).some((x) => matches(x, cmd, b))), [true, true]);
t('AC1 and deny no form of it', either(perms.deny, cmd), []);
const ran = spawnSync(process.execPath, [join(root, 'desk', 'bin', 'review-misses.mjs')], { env: env(), encoding: 'utf8' });
t('AC1 the command runs and prints the learned bar\'s path', [ran.status, ran.stdout.split('\n')[0]], [0, join(T, 'state', 'review-bar.learned.md')]);
t('AC2 desk-review runs it alone, never joined to another command', /Run that command on its own, never joined to another/.test(flat(review)), true);
t('AC2 a refused or failed run is skipped with a one-line reason in the header',
  /Where it is still refused or fails, the run goes on without learned checks and the header adds `· learned: skipped \(<the refusal or error, one line>\)`/.test(flat(review)), true);

// ---- AC3/AC4: the named agents arrive through --agents with no .claude/agents
const offered = json(val('--agents'));
const shipped = readdirSync(join(root, 'agents')).map((x) => x.replace(/\.md$/, ''));
const seats = shipped.filter((x) => review.includes(`\`${x}\``)).sort();
t('AC4 desk-review names some agents', seats.length >= 7, true);
t('AC4 every agent desk-review names is in the spawned worker\'s --agents file', seats.filter((x) => !offered[x]?.prompt), []);
t('AC3 desk-review says the agents may come through --agents with no .claude/agents',
  /Its worktree may have no `\.claude\/agents\/` directory at all, .* that is expected, not a missing role/.test(flat(review)), true);
t('AC3 and that the review runs the same way', /the review runs exactly as it does with the files on disk/.test(flat(review)), true);
const contract = flat(readFileSync(join(root, 'skills', 'desk-autopilot', 'references', 'worker-contract-stage-3.md'), 'utf8'));
t('AC3 the worker contract does not read an absent .claude/agents as a fault', /come through `--agents`, so no `\.claude\/agents\/` is expected/.test(contract), true);

// ---- DS-1801 AC3: the worker's log names each key variable its env files are without, never a value,
// whether this start took it out or the worktree's setup did.
{
  const wt = join(T, 'env-wt');
  git('worktree', 'add', '-q', '-b', 'fix/env-wt', wt);
  writeFileSync(join(wt, '.env'), 'PAY_SECRET=not-for-the-log\nMAPS_API_KEY=dummy-maps\n# MAIL_TOKEN left out by desk: workers hold no keys\n');
  const s = spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'env-thing', wt, SID],
    { cwd: wt, env: { ...env(), AUTOPILOT_BRANCH: 'fix/env-wt', STUB_LOG: join(T, 'env-run') }, encoding: 'utf8', timeout: 60000 });
  const log = readFileSync(join(T, 'state', 'logs', 'env-thing.log'), 'utf8');
  const said = log.split('\n').filter((l) => l.startsWith('{"type":"desk_env_left_out"')).map((l) => JSON.parse(l).files);
  t('DS-1801 AC3 the worker\'s log names the keys left out', [s.status, said], [0, [['.env: MAIL_TOKEN PAY_SECRET']]]);
  t('DS-1801 AC3 and never a value', `${log}${s.stdout}${s.stderr}`.includes('not-for-the-log'), false);
}

// ---- DS-1437: the start-text lever. A resumed start on the diet arm is pointed at its stage's file and the
// Stage 3 command forms alone; on the config arm, or with no value, its prompt is today's. The preflight's
// agent check names exactly the agents the --agents file holds.
const argsOf = (extra, log) => {
  spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'fix-thing', join(T, 'repo'), SID],
    { cwd: join(T, 'repo'), env: { ...env(), STUB_LOG: join(T, log), ...extra }, encoding: 'utf8', timeout: 60000 });
  const p = join(T, `${log}.0`);
  for (let i = 0; i < 50 && !(existsSync(p) && statSync(p).size); i++) spawnSync('sleep', ['0.1']);
  return existsSync(p) ? readFileSync(p, 'utf8').split('\0').slice(0, -1) : [];
};
const pinned = (value) => writeFileSync(join(T, 'queue.json'), JSON.stringify({ tickets: { 'fix-thing': { key: 'fix-thing', state: 'running',
  levers: { set: value ? ['start-text'] : [], arms: value ? { 'start-text': value } : {}, ...(value ? { values: { 'start-text': value } } : {}) } } } }));
const promptOf = (a) => a[a.indexOf('-p') + 1] ?? '';
const CMDS = join(root, 'skills', 'desk-autopilot', 'references', 'worker-contract-stage-3-commands.md');
const TODAY = 'read the contract\'s stage file for Stage 4b and its Stage 3 file, whose §6 holds every command form you may run (a dev server\'s included), check git status';
pinned('diet');
const diet = promptOf(argsOf({ AUTOPILOT_START_STAGE: '4b' }, 'st-diet'));
t('DS-1437 AC2 a diet start resumed at a stage reads its stage\'s file and the Stage 3 command-forms file', diet.includes(`read the contract's stage file for Stage 4b and its Stage 3 commands file, ${CMDS}, which holds every command form you may run`), true);
t('DS-1437 AC2 and is pointed at no whole Stage 3 file', [diet.includes('its Stage 3 file'), diet.includes('worker-contract-stage-3.md')], [false, false]);
pinned('config');
t('DS-1437 AC3 a config start resumed at a stage gets today\'s prompt', promptOf(argsOf({ AUTOPILOT_START_STAGE: '4b' }, 'st-config')).includes(TODAY), true);
pinned(null);
t('DS-1437 AC3 and so does a ticket with no value', promptOf(argsOf({ AUTOPILOT_START_STAGE: '4b' }, 'st-none')).includes(TODAY), true);
pinned('diet');
t('DS-1437 a diet start at Stage 0 gets the same prompt as any', promptOf(argsOf({}, 'st-fresh')).includes('Work the ticket with the desk-ticket skill.'), true);
// ---- DS-1436: the start-text lever on a task try (AUTOPILOT_TASK). On the diet arm its system prompt holds
// the core, the task section and the Stage 4 section alone, and the task section says when to read each
// other stage file; on config, or with no value, every stage section, as before. A stage file the core
// names that is missing refuses the spawn on either arm.
const REFS = join(root, 'skills', 'desk-autopilot', 'references');
const headOf = (f) => readFileSync(join(REFS, f), 'utf8').split('\n')[0];
const STAGE_FILES = [...new Set(readFileSync(join(REFS, 'autopilot-worker-contract.md'), 'utf8').match(/worker-contract-stage-[0-9]+(-[a-z]+)?\.md/g))];
const systemOf = (a) => a[a.indexOf('--append-system-prompt') + 1] ?? '';
const TASK = { AUTOPILOT_TASK: 'Review the PR for $TICKET and fix what the review confirms.' };
const inlined = (sys) => STAGE_FILES.filter((f) => sys.includes(headOf(f))).sort();
pinned('diet');
const dietSys = systemOf(argsOf(TASK, 'task-diet'));
t('DS-1436 AC1 a diet task try holds the core and the task section', [dietSys.includes('## Stage sections: read each one when you reach it'), dietSys.includes(headOf('worker-contract-task.md'))], [true, true]);
t('DS-1436 AC1 and of the stage sections only Stage 4\'s', inlined(dietSys), ['worker-contract-stage-4.md']);
// The task section alone, from its heading to the core's stage-sections heading: the core names every
// stage file and the stage directory too, so a check on the whole prompt could not fail.
const taskOf = (sys) => sys.slice(sys.indexOf(headOf('worker-contract-task.md')), sys.indexOf('## Stage sections: read each one when you reach it'));
const flatDiet = flat(taskOf(dietSys));
t('DS-1436 AC2 its task section reads the Stage 5 rebase and push rules before any push', /`worker-contract-stage-5\.md` \(§4, the rebase and push rules;[^)]*\) before any push/.test(flatDiet), true);
t('DS-1436 AC2 and the Stage 3 command forms before a command it has not run yet', /`worker-contract-stage-3-commands\.md` \(the command forms you may run\) before you run a command you have not run yet/.test(flatDiet), true);
t('DS-1436 AC2 its task section names every stage file it does not inline, and where they are', [flatDiet.length > 0, STAGE_FILES.filter((f) => f !== 'worker-contract-stage-4.md' && !flatDiet.includes(`\`${f}\``)), flatDiet.includes(`\`${REFS}\``)], [true, [], true]);
t('DS-1436 AC2 and no longer says every stage section follows it', flatDiet.includes('a task worker has nothing to read later'), false);
pinned('config');
const configSys = systemOf(argsOf(TASK, 'task-config'));
t('DS-1436 AC3 a config task try holds every stage section, as before', inlined(configSys), [...STAGE_FILES].sort());
t('DS-1436 AC3 with its task section unchanged', flat(configSys).includes('Every stage section follows it in this system prompt, so a task worker has nothing to read later.'), true);
pinned(null);
t('DS-1436 AC3 and so does a ticket with no value', inlined(systemOf(argsOf(TASK, 'task-none'))), [...STAGE_FILES].sort());
pinned('diet');
const lean = join(T, 'skills-lean');
cpSync(join(root, 'skills'), lean, { recursive: true });
rmSync(join(lean, 'desk-autopilot', 'references', 'worker-contract-stage-8.md'));
const refused = spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'fix-thing', join(T, 'repo'), SID],
  { cwd: join(T, 'repo'), env: { ...env(), STUB_LOG: join(T, 'task-lean'), DESK_SKILLS_DIR: lean, ...TASK }, encoding: 'utf8', timeout: 60000 });
t('DS-1436 AC4 a diet task try with a stage file the core names missing is refused, naming it',
  [refused.status !== 0, refused.stderr.includes(`FAIL: worker contract section missing at ${join(lean, 'desk-autopilot', 'references', 'worker-contract-stage-8.md')}`), existsSync(join(T, 'task-lean.0'))], [true, true, false]);

// ---- The command-chaining lever. On, a worker's system prompt ends with the contract's chaining
// section, on a task try too; off, or with no pin and no levers row, none of that section is in it.
const CHAIN = readFileSync(join(REFS, 'worker-contract-chaining.md'), 'utf8').trimEnd();
const chainPin = (on) => writeFileSync(join(T, 'queue.json'), JSON.stringify({ tickets: { 'fix-thing': { key: 'fix-thing', state: 'running',
  levers: { set: on ? ['command-chaining'] : [], arms: { 'command-chaining': on ? 'on' : 'off' } } } } }));
// The section's own lines, long enough that one found in the prompt came from it.
const chainLines = CHAIN.split('\n').filter((l) => l.length > 40);
const chainIn = (a) => { const text = `${systemOf(a)}\n${promptOf(a)}`; return chainLines.filter((l) => text.includes(l)).length; };
chainPin(true);
const chainOn = argsOf({}, 'chain-on');
t('DS-1599 AC1 with the lever on, the worker\'s contract ends with the whole chaining section', systemOf(chainOn).trimEnd().endsWith(CHAIN), true);
t('DS-1599 AC1 it has stage, commit and push run as one call joined with &&',
  /one Bash call, joined with `&&`/.test(flat(CHAIN)) && CHAIN.includes('git add <files> && git commit -m "<message>" && node ~/.claude/desk/bin/push-retry.mjs origin <branch>'), true);
t('DS-1599 AC2 and never chains a command that depends on reading the last one\'s output',
  flat(CHAIN).includes('**Never chain a command that depends on reading the last one\'s output.**'), true);
t('DS-1599 a task try on the lever gets it too', chainIn(argsOf(TASK, 'chain-task')), chainLines.length);
chainPin(false);
t('DS-1599 AC4 with the lever off, no line of the section is in the prompt', [chainLines.length > 5, chainIn(argsOf({}, 'chain-off')), chainIn(argsOf(TASK, 'chain-task-off'))], [true, 0, 0]);
rmSync(join(T, 'queue.json'));
t('DS-1599 AC4 nor with no pin and no levers row', chainIn(argsOf({}, 'chain-none')), 0);
chainPin(true);
rmSync(join(lean, 'desk-autopilot', 'references', 'worker-contract-chaining.md'));
const noChain = spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'fix-thing', join(T, 'repo'), SID],
  { cwd: join(T, 'repo'), env: { ...env(), STUB_LOG: join(T, 'chain-lean'), DESK_SKILLS_DIR: lean }, encoding: 'utf8', timeout: 60000 });
t('DS-1599 with the lever on and the section missing, the spawn is refused, naming it',
  [noChain.status !== 0, noChain.stderr.includes(`FAIL: worker contract section missing at ${join(lean, 'desk-autopilot', 'references', 'worker-contract-chaining.md')}`), existsSync(join(T, 'chain-lean.0'))], [true, true, false]);
rmSync(join(T, 'queue.json'));
const pre = argsOf({ AUTOPILOT_PREFLIGHT: '1' }, 'st-pre');
const checked = (/^AGENTS=OK or AGENTS=BLOCKED[^\n]*: ([^\n]*)/m.exec(promptOf(pre))?.[1] ?? '').trim().split(/\s+/).filter(Boolean).sort();
const filed = Object.keys(json(pre[pre.indexOf('--agents') + 1])).sort();
t('DS-1437 AC4 the preflight\'s agent check lists the same names as the agents file', [checked.length > 0, JSON.stringify(checked)], [true, JSON.stringify(filed)]);

// ---- issue-1924 AC5: a fix try's own effort (AUTOPILOT_EFFORT, a Fable escalation try's) reaches claude
// as --effort, over the effort row; a value claude does not take is ignored, and none passes no --effort.
const launch = (extra, log) => {
  const args = argsOf(extra, log);
  return args.includes('--effort') ? args[args.indexOf('--effort') + 1] : null;
};
t('issue-1924 AC5 AUTOPILOT_EFFORT=high launches the worker with --effort high', launch({ AUTOPILOT_EFFORT: 'high' }, 'effort-high'), 'high');
t('issue-1924 AC5 without it, the effort lever off passes no --effort', val('--effort') ?? null, null);
t('issue-1924 AC5 a value claude does not take is ignored', launch({ AUTOPILOT_EFFORT: 'turbo' }, 'effort-bad'), null);

// ---- DS-1435: the worker's environment carries the window of the model it launches on
// (model-windows.mjs contextWindow), since a headless worker's SessionStart names no model for the
// handoff hook; no model named (the session default) exports none, whatever the parent had set.
const windowOf = (extra, log) => {
  spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), 'fix-thing', join(T, 'repo'), SID],
    { cwd: join(T, 'repo'), env: { ...env(), STUB_LOG: join(T, log), ...extra }, encoding: 'utf8', timeout: 60000 });
  const p = join(T, `${log}.0`);
  for (let i = 0; i < 50 && !(existsSync(p) && statSync(p).size); i++) spawnSync('sleep', ['0.1']);
  return existsSync(`${p}.window`) ? readFileSync(`${p}.window`, 'utf8') : null;
};
const cacheOf = (log) => (existsSync(join(T, `${log}.0.cache`)) ? readFileSync(join(T, `${log}.0.cache`), 'utf8') : null);
// A Claude worker launches on a family's newest model whatever version its row names, so none is exported
// and the hook reads the window from the first reply; one read off the row's version could be the wrong one.
for (const [model, family] of [['claude-opus-5-5', 'opus'], ['claude-sonnet-4-6', 'sonnet'], ['claude-sonnet-4-6[1m]', 'sonnet']]) {
  const log = `win-${model.replace(/\W/g, '-')}`;
  const window = windowOf({ AUTOPILOT_MODEL: model }, log);
  const args = readFileSync(join(T, `${log}.0`), 'utf8').split(/[\0\n]/);
  t(`DS-1907 a row naming ${model} launches ${family}, with no window exported`, [window, args[args.indexOf('--model') + 1]], ['unset', family]);
}
t('DS-1435 AC3 no model named exports none, not the parent\'s', windowOf({ DESK_CONTEXT_WINDOW: '123456' }, 'win-none'), 'unset');
t('DS-1435 an alias, which names no version, exports none', windowOf({ AUTOPILOT_MODEL: 'opus' }, 'win-alias'), 'unset');

// ---- DS-1439 AC2: a worker keeps the 1-hour prompt cache (stalls-and-spend.md "Prompt cache TTL"): the
// 5-minute override is unset in the environment it launches with, even under a caller that set it.
windowOf({ FORCE_PROMPT_CACHING_5M: '1' }, 'cache-5m');
t('DS-1439 AC2 a worker spawned under FORCE_PROMPT_CACHING_5M=1 launches with it unset', cacheOf('cache-5m'), 'unset');

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
