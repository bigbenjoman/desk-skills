// suite: worker tools (each headless claude -p call is offered only the tools it uses, and a batch's workers share one system prompt)
// layer: L2
// budget: 85 DS-1418 (about 30 whole spawn-worker.sh runs, each a dozen node starts; 68 CPU s at p90 over 20 CI runs, 2026-12-01 to 12-08)
// covers: desk/bin/worker-tools.mjs desk/bin/spawn-worker.sh desk/bin/desk-env.sh agents/** skills/**/*.md
// The worker's --tools list matches what the worker contract and the skills it loads name, in both
// directions; spawn-worker.sh passes it to the worker and its preflight, and passes nothing with the
// off switch set. Two tickets' workers send the same appended system prompt, drop the per-machine
// sections, and carry their own briefing in the first message, at a later stage too, and never again
// on a resume. A stub claude on PATH records each call's argv. Scratch HOME and repo only.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync, statSync, chmodSync, cpSync, rmSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WORKER_TOOLS } from '../desk/bin/worker-tools.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Claude Code's built-in tool names, which a file can name.
const BUILTIN = ['Agent', 'AskUserQuestion', 'Bash', 'CronCreate', 'CronDelete', 'CronList', 'DesignSync', 'Edit',
  'EnterPlanMode', 'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep', 'ListAgents', 'Monitor',
  'NotebookEdit', 'PushNotification', 'Read', 'RemoteTrigger', 'ReportFindings', 'ScheduleWakeup', 'SendMessage',
  'SendToProject', 'SendToProjectContext', 'Skill', 'TaskStop', 'TodoWrite', 'ToolSearch', 'WebFetch', 'WebSearch',
  'Workflow', 'Write'];
// Named in what a worker reads, and deliberately not offered.
const NOT_OFFERED = {
  AskUserQuestion: 'a headless worker cannot ask: the contract says it has none',
  Monitor: 'a blocking primitive the contract says is refused',
};
// A worker reaches nothing with these, so none is offered and no file a worker reads may name one:
// a worker told to use one spends its park on a dead path. A park's channel is the park file.
const UNREACHABLE = {
  SendMessage: 'a worker starts with --setting-sources "", often on another Claude login, so it can never reach the orchestrator\'s agent registry',
  ListAgents: 'it lists only the agent registry of the worker\'s own login, which never holds the orchestrator',
};
// Offered, and named only by a skill a worker loads from outside this repo, so the scan cannot see it.
const NAMED_OUTSIDE = {
  ReportFindings: "a repo's §4 Local review /code-review reports its findings with it",
};
// Text that spells a tool's name but is not the tool.
const NOT_A_TOOL = [/§4 Workflow/g, /`Workflow` and its named states/g];

// What a worker reads: the contract, the batch notes header its briefing carries (queue.mjs seeds
// batch-notes.md from it), the skills its stages load, and the agents it dispatches.
const mdUnder = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? mdUnder(join(d, e.name)) : e.name.endsWith('.md') ? [join(d, e.name)] : []);
const refs = join(root, 'skills/desk-autopilot/references');
const SOURCES = [
  ...readdirSync(refs).filter((f) => /^(autopilot-worker-contract|worker-contract-.*|ask-or-take|batch-notes-header)\.md$/.test(f)).map((f) => join(refs, f)),
  ...['desk-ticket', 'desk-pr', 'desk-jira', 'desk-review', 'desk-review-response', 'desk-kiss', 'desk-dev']
    .flatMap((s) => mdUnder(join(root, 'skills', s))),
  ...mdUnder(join(root, 'agents')),
];

// AC1: none of the tools no worker uses.
const DROPPED = ['Workflow', 'CronCreate', 'CronDelete', 'CronList', 'RemoteTrigger', 'PushNotification', 'DesignSync',
  'NotebookEdit', 'EnterWorktree', 'ExitWorktree'];
t('AC1 the worker list excludes every unused tool', DROPPED.filter((x) => WORKER_TOOLS.includes(x)), []);
t('every listed tool is a Claude Code built-in', WORKER_TOOLS.filter((x) => !BUILTIN.includes(x)), []);

// AC7 and AC2: every tool a file names is offered (naming the tool and the file), and every tool
// offered is named somewhere.
const toolsNamed = (text) => {
  let s = text;
  for (const re of NOT_A_TOOL) s = s.replace(re, '');
  return BUILTIN.filter((tool) => new RegExp(`\\b${tool}\\b`).test(s));
};
const namedIn = (texts) => {
  const m = new Map();
  for (const [f, text] of texts) for (const tool of toolsNamed(text)) m.set(tool, [...(m.get(tool) || []), relative(root, f)]);
  return m;
};
const named = namedIn(SOURCES.map((f) => [f, readFileSync(f, 'utf8')]));
t(`the scan read the worker's files (${SOURCES.length})`, SOURCES.length > 40, true);
const missing = [...named].filter(([tool]) => !WORKER_TOOLS.includes(tool) && !NOT_OFFERED[tool] && !UNREACHABLE[tool]).map(([tool, fs]) => `${tool} (named in ${fs.join(', ')})`);
t('AC7 every tool the contract and skills name is in the worker list', missing, []);
t('AC2 every tool in the worker list is named by the contract or a skill', WORKER_TOOLS.filter((x) => !named.has(x) && !NAMED_OUTSIDE[x]), []);
t('a tool named outside this repo is offered and not also named here (else drop it from NAMED_OUTSIDE)',
  Object.keys(NAMED_OUTSIDE).filter((x) => !WORKER_TOOLS.includes(x) || named.has(x)), []);
t('a tool named but not offered is still named (else drop it from NOT_OFFERED)', Object.keys(NOT_OFFERED).filter((x) => !named.has(x)), []);

// No tool a worker cannot reach anything with is offered, or named by a file a worker reads.
const unreachableIn = (m) => [...m].filter(([tool]) => UNREACHABLE[tool])
  .flatMap(([tool, fs]) => fs.map((f) => `${f} names ${tool}, which a worker cannot reach: ${UNREACHABLE[tool]}`));
t('DS-887 every unreachable tool is a Claude Code built-in with a reason', Object.entries(UNREACHABLE).filter(([x, why]) => !BUILTIN.includes(x) || !why), []);
t('DS-887 AC5 the worker list offers no unreachable tool', WORKER_TOOLS.filter((x) => UNREACHABLE[x]), []);
t('DS-887 AC3 no file a worker reads names a tool it cannot reach', unreachableIn(named), []);
{
  const contract = join(refs, 'autopilot-worker-contract.md');
  const added = `${readFileSync(contract, 'utf8')}\n2. \`SendMessage\` the orchestrator with the question.\n`;
  const [got] = unreachableIn(namedIn([[contract, added]]));
  t('DS-887 AC3 a line telling a worker to SendMessage the orchestrator fails, naming the file, the tool and why',
    !!got && got.startsWith('skills/desk-autopilot/references/autopilot-worker-contract.md names SendMessage,') && got.includes('agent registry'), true);
  // The orchestrator's own references message live workers, and are not what a worker reads.
  const orch = ['sharing-the-machine.md', 'orchestrator-recovery.md', 'concurrency-and-memory.md'].map((f) => join(refs, f));
  t('DS-887 AC4 the orchestrator references name SendMessage (else this check proves nothing)', orch.every((f) => /\bSendMessage\b/.test(readFileSync(f, 'utf8'))), true);
  t('DS-887 AC4 they are not read as a worker\'s, so raise no reachability finding', orch.filter((f) => SOURCES.includes(f)), []);
}

// AC5: every tool an agent definition names is in the worker's list.
for (const f of readdirSync(join(root, 'agents')).filter((x) => x.endsWith('.md'))) {
  const fm = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(root, 'agents', f), 'utf8'))?.[1] || '';
  const tools = (/^tools:\s*(.+)$/m.exec(fm)?.[1] || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (tools.length) t(`AC5 ${f}: every tool it names is in the worker list`, tools.filter((x) => !WORKER_TOOLS.includes(x)), []);
}

// The CLI prints each list comma-joined, and refuses an unknown one.
const cli = (k) => spawnSync('node', [join(root, 'desk/bin/worker-tools.mjs'), k], { encoding: 'utf8' });
t('worker-tools.mjs worker', cli('worker').stdout.trim(), WORKER_TOOLS.join(','));
t('worker-tools.mjs none is empty', cli('none').stdout, '\n');
t('worker-tools.mjs <unknown> exits 2', cli('bogus').status, 2);

// Dry-run spawns through a stub claude.
const T = scratch('desk-tools-');
for (const d of ['home', 'state', 'stub', 'repo']) mkdirSync(join(T, d), { recursive: true });
// spawn-worker.sh builds the --agents file from the user-level agents and refuses a spawn without them.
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
const project = join(T, 'home', '.claude', 'projects', '-test-repo');
mkdirSync(project, { recursive: true });
writeFileSync(join(project, `${SID}.jsonl`), JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5' } }) + '\n');
// `claude agents --json` reports the session, so spawn-worker finds its pid at once; `claude --version`
// and `claude --help` (each start's spawn line) answer without being counted as a call; any other call
// writes its argv, NUL-separated, to the next free $STUB_LOG.<n>, moved into place whole: a large
// system prompt takes more than one write, and argv() below reads the file as soon as it is there.
const stub = join(T, 'stub', 'claude');
writeFileSync(stub, `#!/usr/bin/env bash
if [ "$1" = agents ]; then printf '[{"sessionId":"%s","pid":4242}]' "${SID}"; exit 0; fi
if [ "$1" = --version ]; then echo '2.1.0 (Claude Code)'; exit 0; fi
if [ "$1" = --help ]; then exit 0; fi
n=0; while [ -e "$STUB_LOG.$n" ]; do n=$((n+1)); done
args=(); while [ "$#" -gt 0 ]; do
  if [ "$1" = --settings ]; then args+=("$1" "$(cat "$2")"); shift 2
  else args+=("$1"); shift; fi
done
printf '%s\\0' "\${args[@]}" > "$STUB_LOG.$n.tmp"
mv "$STUB_LOG.$n.tmp" "$STUB_LOG.$n"
`);
chmodSync(stub, 0o755);

const env = (log, extra = {}) => {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^(DESK_|AUTOPILOT_|CLAUDE_CONFIG_DIR$|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete e[k];
  return { ...e, HOME: join(T, 'home'), GIT_CONFIG_NOSYSTEM: '1', PATH: `${join(T, 'stub')}:${process.env.PATH}`,
    DESK_CONFIG: join(T, 'config.md'), DESK_HOME: join(root, 'desk'), DESK_STATE: join(T, 'state'),
    DESK_AUTOPILOT_STATE: join(T, 'state'), DESK_QUEUE: join(T, 'queue.json'), DESK_SKILLS_DIR: join(root, 'skills'),
    AUTOPILOT_PORT: '3999', AUTOPILOT_BRANCH: 'fix/fix-thing', STUB_LOG: join(T, log), ...extra };
};
const spawnWorker = (sid, log, extra, key = 'fix-thing', brief = []) => spawnSync('bash', [join(root, 'desk/bin/spawn-worker.sh'), key, join(T, 'repo'), sid, ...brief],
  { cwd: join(T, 'repo'), env: env(log, extra), encoding: 'utf8', timeout: 60000 });
// The argv of call n, waiting a few seconds for a detached one.
const argv = (log, n) => {
  const f = join(T, `${log}.${n}`);
  for (let i = 0; i < 50 && !(existsSync(f) && statSync(f).size); i++) spawnSync('sleep', ['0.1']);
  return existsSync(f) ? readFileSync(f, 'utf8').split('\0').slice(0, -1) : null;
};
const toolsOf = (a) => (a && a.includes('--tools') ? a[a.indexOf('--tools') + 1] : undefined);
const LIST = WORKER_TOOLS.join(',');
// The finder model check's call: it follows the preflight's one or two (a reply that ran no check is
// retried) and the model-list read, which this stub answers with no list.
const finderCall = (log) => {
  for (const n of [1, 2, 3]) { const c = argv(log, n); if (c?.includes('Reply with exactly one word: MODEL_OK')) return c; }
  return null;
};

// Each launch is a whole spawn-worker.sh run, so one serves every check that reads it alike.
const plainPrompt = (c) => !!c && JSON.parse(c[c.indexOf('--settings') + 1]).env?.CLAUDE_CODE_DISABLE_FILE_MENTIONS === '1';

// AC3: the preflight offers the same list; the finder model check offers none.
let r = spawnWorker('preflight', 'pre', { AUTOPILOT_PREFLIGHT: '1', AUTOPILOT_FINDER_MODEL: 'opus' });
const pre = argv('pre', 0);
t('AC3 the preflight runs', !!pre && pre.includes('-p') && pre.includes('--settings'), true);
t('and in the preflight\'s', plainPrompt(pre), true);
t('AC3 the preflight offers the same list as the worker', toolsOf(pre), LIST);
t('the finder model check is offered no tool', toolsOf(finderCall('pre')), '');

// AC6: the off switch gives every call Claude Code's default list.
r = spawnWorker(SID, 'off', { AUTOPILOT_DRY_RUN: '1', AUTOPILOT_DEFAULT_TOOLS: '1' });
let a = argv('off', 0);
t('AC6 off switch: the worker still launches', !!a && a.includes('-p'), true);
t('AC6 off switch: no --tools, so the default list', toolsOf(a), undefined);
r = spawnWorker('preflight', 'preoff', { AUTOPILOT_PREFLIGHT: '1', AUTOPILOT_FINDER_MODEL: 'opus', AUTOPILOT_DEFAULT_TOOLS: '1' });
t('AC6 off switch: the preflight passes no --tools', [!!finderCall('preoff'), toolsOf(argv('preoff', 0)), toolsOf(finderCall('preoff'))], [true, undefined, undefined]);

// A batch's ticket workers share one system prompt: dry-run spawns of two tickets, each with its own
// briefing, compared by the system prompt and the first message each sends.
const brief = (key) => {
  const p = join(T, 'state', `${key}.brief.md`);
  writeFileSync(p, `Answer file to wait on: ${join(T, 'state', 'answers', `${key}.txt`)}\n\n` +
    `## Answer from the user\n\nFor ${key}: use makeFixture from tests/helpers.\n`);
  return p;
};
const launch = (key, log, extra = {}) => {
  const r2 = spawnWorker(SID, log, { AUTOPILOT_DRY_RUN: '1', ...extra }, key, [brief(key)]);
  const a2 = argv(log, 0) ?? [];
  const val = (flag) => (a2.includes(flag) ? a2[a2.indexOf(flag) + 1] : undefined);
  return { status: r2.status, stderr: r2.stderr, argv: a2, prompt: val('-p') ?? '', system: val('--append-system-prompt') ?? '' };
};
const one = launch('fix-one', 'one');
const two = launch('fix-two', 'two');
t('briefing: both dry-run spawns launch a worker', [one.status, two.status, !!one.prompt, !!two.prompt], [0, 0, true, true]);
if (one.status) console.log(one.stderr);

// AC1: the worker's own claude -p call.
a = one.argv;
t('AC1 dry-run spawn launches the worker', one.status === 0 && a.includes('-p') && a.includes('--append-system-prompt'), true);
t('an @path in the worker\'s prompt stays text', plainPrompt(a), true);
t('AC1 the worker is launched with --tools <worker list>', toolsOf(a), LIST);
t('the worker is named <repo>-ticket-<KEY>', a[a.indexOf('--name') + 1], 'widgets-ticket-fix-one');
t('AC1 its --tools excludes Workflow', (toolsOf(a) || '').split(',').includes('Workflow'), false);
t('DS-887 AC5 the spawned worker is offered neither SendMessage nor ListAgents',
  (toolsOf(a) || 'unset').split(',').filter((x) => ['SendMessage', 'ListAgents'].includes(x)), []);

t('briefing AC1 both workers carry the same appended system prompt', one.system === two.system && one.system.length > 0, true);
t('briefing AC1 and it names neither ticket', [one.system, two.system].some((s) => /fix-one|fix-two/.test(s)), false);
t('briefing AC2 each includes --exclude-dynamic-system-prompt-sections',
  [one, two].map((w) => w.argv.includes('--exclude-dynamic-system-prompt-sections')), [true, true]);

t('briefing AC3 the whole briefing is in the first message', one.prompt.includes(`# Briefing for this ticket\n\n${readFileSync(join(T, 'state', 'fix-one.brief.md'), 'utf8').trimEnd()}`), true);
t('briefing AC3 its binding answer included', one.prompt.includes('For fix-one: use makeFixture'), true);
t('briefing AC3 and each worker gets only its own', two.prompt.includes('For fix-two: use makeFixture') && !two.prompt.includes('fix-one'), true);
t('briefing AC3 the system prompt holds no briefing', one.system.includes('Briefing for this ticket'), false);

const RESUME = 'Your previous run of this session was killed before it finished. Carry on.';

// The memory lever (config §3b Phase 0 levers): on, the memory folder is not added and the first
// message carries the index's digest, its size logged; off, the folder is added and there is no digest.
const MEM = join(T, 'home', '.claude', 'projects', join(T, 'repo').replace(/[^A-Za-z0-9]/g, '-'), 'memory');
mkdirSync(MEM, { recursive: true });
writeFileSync(join(MEM, 'MEMORY.md'), '- [One](one.md) — first rule\n- [Two](two.md) — second rule\n');
const leverCfg = join(T, 'config-memory.md');
writeFileSync(leverCfg, `${readFileSync(join(T, 'config.md'), 'utf8')}
## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`memory\` |
`);
const addsMem = (w) => w.argv.some((x, i) => x === MEM && w.argv[i - 1] === '--add-dir');
const workerLog = join(T, 'state', 'logs', 'fix-one.log');
const digestLines = () => (existsSync(workerLog) ? readFileSync(workerLog, 'utf8') : '').split('\n').filter((l) => l.includes('"desk_memory_digest"'));
const memOn = launch('fix-one', 'memon', { DESK_CONFIG: leverCfg });
t('memory AC1 lever on: the worker is not given the memory folder', [memOn.status, addsMem(memOn)], [0, false]);
t('memory AC3 lever on: the first message ends with the whole index', memOn.prompt.endsWith('all 2 of its entries: nothing was cut. The files it links to are not loaded.\n\n- [One](one.md) — first rule\n- [Two](two.md) — second rule'), true);
t('memory AC3 and it follows the briefing', memOn.prompt.indexOf('# Briefing for this ticket') < memOn.prompt.indexOf('# Memory digest'), true);
t('memory AC2 the digest size is logged', digestLines().map((l) => JSON.parse(l).bytes), [Buffer.byteLength('- [One](one.md) — first rule\n- [Two](two.md) — second rule\n')]);
t('memory the system prompt is unchanged', memOn.system === one.system, true);
const memResumed = launch('fix-one', 'memresumed', { DESK_CONFIG: leverCfg, AUTOPILOT_RESUME: RESUME });
t('memory a resumed worker gets no second digest', [memResumed.prompt, digestLines().length], [RESUME, 1]);

// A named batch's worker is given the repo's design snapshots folder; a standing batch's is not.
const BATCH = join(T, 'state', 'batches', 'b1');
const DESIGNS = join(T, 'state', 'designs');
mkdirSync(join(DESIGNS, 'EPIC-1'), { recursive: true });
mkdirSync(BATCH, { recursive: true });
const addsDesigns = (w) => w.argv.some((x, i) => x === DESIGNS && w.argv[i - 1] === '--add-dir');
const inBatch = launch('fix-one', 'designsbatch', { DESK_STATE: BATCH, DESK_AUTOPILOT_STATE: BATCH });
const standing = launch('fix-two', 'designsstanding');
t('memory AC5 lever off: the worker is given the memory folder, with no digest', [standing.status, addsMem(standing), standing.prompt.includes('# Memory digest')], [0, true, false]);
t('designs a named batch\'s worker is given the repo\'s designs folder, a standing batch\'s is not',
  [inBatch.status, addsDesigns(inBatch), standing.status, addsDesigns(standing)], [0, true, 0, false]);
rmSync(join(T, 'state', 'batches'), { recursive: true, force: true });
rmSync(DESIGNS, { recursive: true, force: true });

// The effort lever (config §3b Phase 0 levers and Worker effort): on, each session is launched at the
// effort named for how it starts, or medium; off, with no --effort. Either way its log records it.
let cfgN = 0;
const effortCfg = (row, levers = 'effort') => {
  const p = join(T, `config-effort-${cfgN += 1}.md`);
  writeFileSync(p, `${readFileSync(join(T, 'config.md'), 'utf8')}
## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | \`${levers}\` |
${row ? `| Worker effort | \`none\` | \`${row}\` |\n` : ''}`);
  return p;
};
const flagOf = (w) => (w.argv.includes('--effort') ? w.argv[w.argv.indexOf('--effort') + 1] : 'none');
const TASK = 'Fix the review finding on $TICKET.';
const startsOf = (key) => { const f = join(T, 'state', 'logs', `${key}.log`); return readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('"desk_spawn"')).map((l) => JSON.parse(l)); };
const row = '0=low 4b=high 7=xhigh task=max resume=low';
const on = { DESK_CONFIG: effortCfg(row) };
t('effort AC1 a Stage 0 session runs at the effort named', flagOf(launch('eff-a', 'e0', on)), 'low');
const later = launch('eff-a', 'e4b', { ...on, AUTOPILOT_START_STAGE: '4b' });
t('effort AC1 a later start runs at its own', flagOf(later), 'high');
t('briefing AC4 a later-stage worker starts at its stage', later.prompt.includes('This session starts at Stage 4b'), true);
t('briefing AC4 and is pointed at the briefing in its first message', later.prompt.includes('the briefing below in this message is what it left for you'), true);
t('briefing AC4 not at its system prompt', /briefing in your system prompt/.test(later.prompt), false);
t('briefing AC4 which follows', later.prompt.includes('# Briefing for this ticket') && !later.system.includes('Briefing for this ticket'), true);
t('briefing AC4 the same system prompt as a Stage 0 worker', later.system === one.system, true);
t('effort AC2 a start the row does not name runs at medium, passed', flagOf(launch('eff-a', 'e5', { ...on, AUTOPILOT_START_STAGE: '5' })), 'medium');
t('effort AC2 with no row every start runs at medium', flagOf(launch('eff-a', 'enorow', { DESK_CONFIG: effortCfg('') })), 'medium');
t('effort AC6 a task session runs at task', flagOf(launch('eff-a', 'etask', { ...on, AUTOPILOT_TASK: TASK })), 'max');
t('effort AC6 a resume wins over a task, as its prompt does', flagOf(launch('eff-a', 'eres', { ...on, AUTOPILOT_RESUME: RESUME, AUTOPILOT_TASK: TASK })), 'low');
const noTask = { DESK_CONFIG: effortCfg('0=low') };
const task = launch('eff-a', 'etask2', { ...noTask, AUTOPILOT_TASK: TASK });
const resumed = launch('eff-a', 'eres2', { ...noTask, AUTOPILOT_RESUME: RESUME });
t('effort AC6 task and resume unnamed run at medium, passed', [flagOf(task), flagOf(resumed)], ['medium', 'medium']);
t('briefing AC5 a resumed worker resumes its session', resumed.argv.includes('--resume'), true);
t('briefing AC5 and is not handed a second copy of the briefing', [resumed.prompt, resumed.system].some((s) => s.includes('Briefing for this ticket')), false);
t('briefing AC5 its prompt is the resume text', resumed.prompt, RESUME);
t('effort AC3 the log records each start, model and effort', startsOf('eff-a').slice(0, 2).map((s) => `${s.stage} ${s.model} ${s.effort}`), ['0 opus low', '4b opus high']);
t('effort AC3 a task and a resume are recorded as those starts', startsOf('eff-a').map((s) => s.stage), ['0', '4b', '5', '0', 'task', 'resume', 'task', 'resume']);

t('DS-2083 a start\'s own effort stands in place of the row\'s, `default` as no --effort at all', ['xhigh', 'default'].map((e) => flagOf(launch('eff-d', `eown-${e}`, { ...on, AUTOPILOT_EFFORT: e }))), ['xhigh', 'none']);
t('DS-2083 and the log records it', startsOf('eff-d').map((s) => s.effort), ['xhigh', 'default']);

const badCfg = { DESK_CONFIG: effortCfg('0=low 7=turbo') };
const bad = launch('eff-b', 'ebad', badCfg);
t('effort AC4 an unknown value refuses the spawn, naming it', [bad.status, /^FAIL: .*Worker effort.*unknown effort `turbo`/m.test(bad.stderr), bad.argv.length], [1, true, 0]);
r = spawnWorker('preflight', 'ebadpre', { AUTOPILOT_PREFLIGHT: '1', ...badCfg });
t('effort AC4 it is refused before the preflight spends anything', [r.status, /unknown effort `turbo`/.test(r.stderr), argv('ebadpre', 0)], [1, true, null]);

const off = launch('eff-c', 'eoff', { DESK_CONFIG: effortCfg('0=turbo', 'codex') });
t('effort AC5 lever off: no --effort, and the row is not read', [off.status, flagOf(off)], [0, 'none']);
const comparableArgs = (w) => w.argv.map((arg, i) => w.argv[i - 1] === '--settings' ? arg.replace(/config(?:-effort-\d+)?\.md/g, 'config.md') : arg);
t('effort AC5 lever off: the launch arguments and settings match a config with neither row', comparableArgs(off), comparableArgs(launch('eff-c', 'eplain')));
t('effort AC3 lever off: the log shows effort default', startsOf('eff-c').map((s) => s.effort), ['default', 'default']);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
