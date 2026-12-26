// suite: phase 0 baseline report and levers row (phase0-report.mjs, desk-env levers)
// layer: L2
// covers: desk/bin/phase0-report.mjs desk/bin/desk-env.mjs desk/bin/spawn-worker.sh desk/bin/lever-registry.mjs desk/bin/rework.mjs desk/bin/launched-model.mjs desk/bin/host-eligibility.mjs
// The report on fixture worker logs (stream-json), fix tries, digest answers, usage readings, spawn
// records and a stub gh; a main checkout behind origin with uncommitted files that the report leaves
// exactly as it found it; and the §3b Phase 0 levers row read through desk-env, with no row, known
// names and a name desk does not know.
import { appendFileSync, existsSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { logFacts, commandKey, report, spawnLine, spawnRecords, archivedBatches, claudeVersion, DAY_MS, perTicket, ticketRows, batchFigures, windowSpend, pinMismatches } from '../desk/bin/phase0-report.mjs';
import { readTokenLog, roundLine, tokensView, totalOf as roundTotal } from '../desk/bin/token-log.mjs';
import { logPreflight, preflightLine } from '../desk/bin/worker-cost.mjs';
import { parseLevers, LEVERS, HOME, rotateRound } from '../desk/bin/desk-env.mjs';
import { REGISTRY, leverFingerprints, installedPath, isValued } from '../desk/bin/lever-registry.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const has = (name, lines, re) => t(name, lines.some((l) => re.test(l)), true);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_BIN = join(ROOT, 'desk', 'bin', 'desk-env-cli.mjs');
const T = scratch('desk-phase0-');

// ---- AC5 / AC6: the levers row --------------------------------------------------------------
const config = (rows) => {
  const p = join(T, `cfg-${Math.random().toString(36).slice(2)}.md`);
  writeFileSync(p, `## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Preferred dev-server port | \`3000\` | \`3100\` |\n${rows}\n`);
  return p;
};
const env = (cfg) => ({ ...process.env, DESK_CONFIG: cfg, DESK_MACHINE: join(T, 'none.md'), HOME: T });
const levers = (cfg, ...a) => execFileSync('node', [ENV_BIN, 'levers', ...a], { encoding: 'utf8', env: env(cfg), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const noRow = config('');
t('AC5: no levers row: every lever is off', LEVERS.map((l) => levers(noRow, l)).every((v) => v === 'off'), true);
const valued = LEVERS.filter((l) => isValued(REGISTRY[l]));
t('AC5: no levers row: a lever with more than two arms reads off, not its baseline', `${valued.length} ${valued.map((l) => levers(noRow, l)).join(' ')}`, `9 ${valued.map(() => 'off').join(' ')}`);
t('AC5: no levers row: nothing on', levers(noRow).split('\n')[0], 'on: none');
t('AC5: the template TODO is off', levers(config('| Phase 0 levers | `none` | `TODO` (names) |'), 'codex'), 'off');
t('AC5: none is off', levers(config('| Phase 0 levers | `none` | `none` |')).split('\n')[0], 'on: none');
const mixed = config('| Phase 0 levers | `none` | `codex` `turbo` `effort, memory` |');
t('a named lever is on', levers(mixed, 'codex'), 'on');
t('a span may hold several, split on commas', levers(mixed, 'memory'), 'on');
t('a lever left out is off', levers(mixed, 'wrappers'), 'off');
const all = levers(mixed).split('\n');
t('AC6: the levers on are listed', all[0], 'on: codex effort memory');
t('AC6: an unknown value is named and read as off', all.some((l) => /^unknown: turbo \(.*read as off/.test(l)), true);
t('AC6: asking for an unknown lever is off', levers(mixed, 'turbo'), 'off');
t('AC6: parseLevers keeps unknowns apart', JSON.stringify(parseLevers(['Codex', 'nope'])), '{"on":["codex"],"unknown":["nope"]}');
t('AC6: the template names every lever desk knows', LEVERS.every((l) => readFileSync(join(ROOT, 'desk-config.md'), 'utf8').includes(`\`${l}\``)), true);

// ---- DS-1633: desk-env effort launches a worker start at its ticket's effort arm ------------------------------
// As spawn-worker.sh asks it: DESK_LEVERS is the pin's set (`none` empty), DESK_LEVER_VALUES its values.
{
  const efCfg = config('| Phase 0 levers | `none` | `effort` |\n| Worker effort | `none` | `0=high` |');
  const effortAt = (pinSet, values, starts, cfg = efCfg) => starts.map((s) => execFileSync('node', [ENV_BIN, 'effort', s], { encoding: 'utf8', env: { ...env(cfg), DESK_LEVERS: pinSet, DESK_LEVER_VALUES: values }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()).join(' ');
  const STARTS = ['0', '3', 'resume', 'task', '4b', '7'];
  t('DS-1633 AC3 the medium arm launches each worker start at medium, a review round and Stage 7 as with the lever off', effortAt('none', 'effort=medium', STARTS), 'medium medium medium medium default default');
  t('DS-1633 AC4 the low arm launches each worker start at low, a review round and Stage 7 as with the lever off', effortAt('effort', 'effort=low', STARTS), 'low low low low default default');
  t('DS-1633 the arm wins over §3b Worker effort', effortAt('effort', 'effort=low', ['0']), 'low');
  t('DS-1633 a ticket with no arm and the lever not in its pin launches with no effort', effortAt('none', '', ['0', '4b']), 'default default');
  t('DS-1633 a pin carrying the lever with no arm (from when it was on/off) still reads §3b Worker effort', effortAt('effort', '', ['0', '3']), 'high medium');
}

// ---- denials, parks, 4b rounds and readings in one log -------------------------------------
const say = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const use = (id, name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const deniedEvent = (id, tool) => JSON.stringify({ type: 'system', subtype: 'permission_denied', tool_name: tool, tool_use_id: id, message: `Permission to use ${tool} has been denied because Claude Code is running in don't ask mode.` });
const deniedResult = (id, tool) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: `Permission to use ${tool} has been denied because Claude Code is running in don't ask mode.` }] } });
const reading = (u, resetsAt) => JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: u, resetsAt } } } });
const result = (cost, input, output) => JSON.stringify({ type: 'result', is_error: false, duration_ms: 1000, total_cost_usd: cost, session_id: `result-${Math.random()}`, modelUsage: { m: { inputTokens: input, outputTokens: output } } });
const RESET = Math.floor(Date.now() / 1000) + 3 * 86400;

const one = [
  say('AUTOPILOT_STAGE: 4b/9 self-review'),
  use('a', 'Bash', { command: 'cd /x && git stash list' }), deniedEvent('a', 'Bash'), deniedResult('a', 'Bash'),
  use('b', 'Bash', { command: 'sed -n 1p f' }), deniedResult('b', 'Bash'),
  use('c', 'Write', { file_path: '/y' }), deniedEvent('c', 'Write'),
  JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'd', is_error: true, content: 'exit 1' }] } }),
  say('AUTOPILOT_PARK: which price?'),
  reading(0.4, RESET), '{"type":"rate_limit_event","rate_limit_info":{}}',
].join('\n');
const f = logFacts(one);
t('a denial counts once, by its event or its tool result', JSON.stringify(f.denials), '{"git stash":1,"sed":1,"Write":1}');
t('a failed tool call that is not a denial is not counted', Object.values(f.denials).reduce((a, b) => a + b, 0), 3);
t('a park the worker printed is counted', f.parks, 1);
const timed = logFacts(JSON.stringify({ type: 'assistant', timestamp: '2026-12-07T20:07:00.000Z', message: { content: [{ type: 'text', text: 'AUTOPILOT_PARK: which price?' }] } }));
t('DS-1471: a park carries the time of its log line, and null where the line has none',
  JSON.stringify([timed.parkRecords.map((p) => p.at), f.parkRecords.map((p) => p.at)]), '[["2026-12-07T20:07:00.000Z"],[null]]');
t('a Stage 4b entry is a review round', f.reviewRounds, 1);
t('a reading with no window is unreadable, not zero', `${f.readings.length} ${f.badReadings}`, '1 1');
t('commandKey: gh with its subcommand', commandKey('Bash', { command: 'gh api repos/x' }), 'gh api');
t('commandKey: an absolute path is its program', commandKey('Bash', { command: '/usr/bin/curl -s x' }), 'curl');
{
  // The codex lever's mechanism compares dead seats across arms, so the off arm's codex-exec.mjs review
  // calls count as Codex seat calls as the on arm's desk-codex finder and refuter calls do.
  const done = (id, exit) => JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: exit !== 0, content: exit ? `Exit code ${exit}\ntimed out` : 'NO FINDINGS' }] } });
  const seats = logFacts([
    use('o1', 'Bash', { command: 'node /home/u/.claude/desk/bin/codex-exec.mjs review \'Read the brief\'' }), done('o1', 124),
    use('o2', 'Bash', { command: 'node ~/.claude/desk/bin/codex-exec.mjs review \'Refute this: the prompt "Reply with exactly: CODEX_OK" is copied\'' }), done('o2', 0),
    use('n1', 'Bash', { command: 'desk-codex finder --base origin/main \'Read the brief\'' }), done('n1', 77),
    use('p1', 'Bash', { command: 'desk-codex probe' }), done('p1', 0),
    use('p2', 'Bash', { command: 'node ~/.claude/desk/bin/codex-exec.mjs version' }), done('p2', 124),
    use('p3', 'Bash', { command: 'node ~/.claude/desk/bin/codex-exec.mjs review "Reply with exactly: CODEX_OK"' }), done('p3', 124),
  ].join('\n'));
  t('DS-1451 AC1 both arms\' Codex seat calls are counted, and their dead ones, never a probe', `${seats.codexCalls} ${seats.codexDead}`, '3 2');
}

// ---- AC1, AC2, AC4, AC7, AC8, AC9: the report on a fixture batch ---------------------------
const NOW = Date.now();
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const S = join(T, 'state');
mkdirSync(join(S, 'logs'), { recursive: true });
mkdirSync(join(S, 'workers'), { recursive: true });
const log = (name, ...lines) => {
  const path = join(S, 'logs', name);
  writeFileSync(path, `${lines.join('\n')}\n`);
  utimesSync(path, NOW / 1000, NOW / 1000);
};
const init = (sid) => JSON.stringify({ type: 'system', subtype: 'init', session_id: sid });
log('A-1.log', init('s1'), say('AUTOPILOT_STAGE: 4b/9 self-review'), use('x', 'Bash', { command: 'git stash list' }), deniedEvent('x', 'Bash'),
  say('AUTOPILOT_PARK: what copy?'), reading(0.30, RESET), reading(0.42, RESET), result(2, 1000, 100));
// A-2's log holds a start from before records existed (s0) and a recorded one after it (s2).
log('A-2.log', init('s0'), say('AUTOPILOT_STAGE: 3/9 implement'), init('s2'), say('AUTOPILOT_DONE: pr=2'), result(1, 3000, 300));
log('A-3.log', JSON.stringify({ type: 'desk_spawn', session: 's3' }), say('AUTOPILOT_STAGE: 3/9 implement'));
log('A-4.log', result(9, 9, 9));
utimesSync(join(S, 'logs', 'A-4.log'), (NOW - 10 * DAY_MS) / 1000, (NOW - 10 * DAY_MS) / 1000);
const queue = join(S, 'queue.json');
writeFileSync(queue, JSON.stringify({ tickets: {
  'A-1': { key: 'A-1', state: 'done', added_at: iso(3 * DAY_MS), merged_at: iso(DAY_MS), branch: 'feat/A-1',
    fix_tries: [{ try: 1, kind: 'checks', at: iso(DAY_MS) }, { try: 2, kind: 'review', at: iso(DAY_MS) }, { kind: 'capture', at: iso(DAY_MS) },
      { try: 1, kind: 'checks', at: iso(20 * DAY_MS) }] },
  'A-2': { key: 'A-2', state: 'done', added_at: iso(3 * DAY_MS), merged_at: iso(2 * DAY_MS), branch: 'feat/A-2' },
  'A-3': { key: 'A-3', state: 'running', added_at: iso(DAY_MS), branch: 'feat/A-3', fix_tries: [{ try: 1, kind: 'review', at: iso(DAY_MS) }] },
  'A-4': { key: 'A-4', state: 'done', added_at: iso(30 * DAY_MS), merged_at: iso(15 * DAY_MS) },
} }));
// AC8: spawn-worker's line, with and without an installed commit.
const rec = (o) => writeFileSync(join(S, 'workers', `${o.ticket}.runs.jsonl`), `${spawnLine(o)}\n`, { flag: 'a' });
rec({ ticket: 'A-1', session: 's1', installed: { commit: 'abcdef1234567890' }, levers: { on: ['codex'], unknown: [] }, systemBytes: 1000, promptBytes: 500 });
rec({ ticket: 'A-2', session: 's2', installed: { commit: 'abcdef1234567890' }, levers: { on: [], unknown: ['turbo'] }, systemBytes: 3000, promptBytes: 1500 });
const line = JSON.parse(spawnLine({ ticket: 'Z-1', session: 's', stage: '4b', installed: null, levers: { on: ['effort'], unknown: [] }, systemBytes: '12', promptBytes: '' }));
t('AC8: the spawn line records the levers on', JSON.stringify(line.levers), '["effort"]');
t('AC8: no installed commit is null, never a guess', line.desk_commit, null);
t('AC8: an empty byte count is null', `${line.system_bytes} ${line.prompt_bytes} ${line.stage}`, '12 null 4b');
t('AC8: records are read back', spawnRecords(S).length, 2);
t('DS-1437 the spawn line records the --agents file\'s bytes, null when not passed', `${JSON.parse(spawnLine({ ticket: 'Z-1', session: 's', installed: null, levers: { on: [], unknown: [] }, agentsBytes: '4096' })).agents_bytes} ${line.agents_bytes}`, '4096 null');
// DS-1437: per start, the desk skill files a worker Read before its first edit, from its own log.
{
  const ev = (o) => JSON.stringify(o);
  const read = (id, path) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Read', input: { file_path: path } }] } });
  const res = (id, text, err = false) => ev({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: err, content: text }] } });
  const edit = (id) => ev({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Edit', input: { file_path: '/wt/a.mjs' } }] } });
  const init = (sid) => ev({ type: 'system', subtype: 'init', session_id: sid, cwd: '/wt' });
  const log = [
    init('r1'), read('a', '/h/.agents/skills/desk-autopilot/references/worker-contract-stage-4.md'), res('a', 'x'.repeat(100)),
    read('b', '/wt/src/app.mjs'), res('b', 'y'.repeat(50)),
    read('w', '/wt/skills/desk-autopilot/references/worker-contract-stage-4.md'), res('w', 'w'.repeat(40)),
    read('c', '/h/.agents/skills/desk-ticket/SKILL.md'), res('c', 'missing', true),
    edit('d'), res('d', 'ok'),
    read('e', '/h/.agents/skills/desk-pr/SKILL.md'), res('e', 'z'.repeat(70)),
    init('r2'), read('f', '/h/.agents/skills/desk-autopilot/references/worker-contract-stage-3-commands.md'), res('f', 'é'.repeat(10)),
  ].join('\n');
  const { deskReads } = await import('../desk/bin/log-tool-calls.mjs');
  t('DS-1437 a start counts the desk skill files it read before its first edit, by bytes, and no other file, desk-skills source in its own worktree, failed read or later read',
    JSON.stringify(deskReads(log)), JSON.stringify([{ session: 'r1', bytes: 100 }, { session: 'r2', bytes: 20 }]));
}
t('the spawn line records the effort', JSON.parse(spawnLine({ ticket: 'Z-1', session: 's', effort: 'high', installed: null, levers: { on: [], unknown: [] } })).effort, 'high');
t('the spawn line reads default with no effort passed', line.effort, 'default');
const fell = JSON.parse(spawnLine({ ticket: 'Z-1', session: 's', model: 'default', modelFallback: 'sonnet', installed: null, levers: { on: ['worker-model'], unknown: [] } }));
t('DS-1036 AC5 a start that fell back from its drawn model records the model it ran and the one it drew', `${fell.model} ${fell.model_fallback}`, 'default sonnet');
t('DS-1036 a start that did not fall back carries no model_fallback', 'model_fallback' in line, false);
const fellF = JSON.parse(spawnLine({ ticket: 'Z-1', session: 's', model: 'default', finderFallback: 'haiku', installed: null, levers: { on: ['finder-model'], unknown: [] } }));
t('DS-1036 AC5 a start whose drawn finder model fell back records the finder model it drew', `${fellF.finder_fallback} ${'model_fallback' in fellF} ${'finder_fallback' in line}`, 'haiku false false');

// ---- the claude version and lever-code fingerprints on the spawn line ------------------------
const TREE = join(T, 'tree');
const put = (p, body) => { mkdirSync(dirname(join(TREE, p)), { recursive: true }); writeFileSync(join(TREE, p), body); };
const paths = [...new Set(Object.values(REGISTRY).flatMap((l) => l.code.map((c) => c.path)))];
// A file a lever declares a part of carries that part's markers, as the real one does.
const partsIn = (p) => [...new Set(Object.values(REGISTRY).flatMap((l) => l.code).filter((c) => c.path === p && c.part).map((c) => c.part))];
const fileOf = (p, v = {}) => [`${p} v1`, ...partsIn(p).flatMap((part) => [`# lever-part: ${part} start`, `${part} ${v[part] ?? 'v1'}`, `# lever-part: ${part} end`])].join('\n') + '\n';
for (const p of paths) put(p, fileOf(p));
const inTree = (p) => join(TREE, p);
const fpLine = (o = {}) => JSON.parse(spawnLine({ ticket: 'F-1', session: 's', installed: null, levers: { on: [], unknown: [] },
  claude: '2.1.0 (Claude Code)', fingerprints: leverFingerprints(REGISTRY, inTree), ...o }));
const first = fpLine();
t('AC1: the spawn line carries the claude version', first.claude_version, '2.1.0 (Claude Code)');
t('AC1: one hash per lever the registry declares', JSON.stringify(Object.keys(first.lever_fp)), JSON.stringify(Object.keys(REGISTRY)));
t('AC1: every hash is set when every file exists', Object.values(first.lever_fp).every((h) => /^[0-9a-f]{16}$/.test(h)), true);
t('AC3: two starts on the same code hash the same', JSON.stringify(fpLine().lever_fp), JSON.stringify(first.lever_fp));
put('hooks/desk-worker-hints.py', fileOf('hooks/desk-worker-hints.py', { wrappers: 'v2' }));
const second = fpLine();
t('AC2: a changed wrappers part of the hints hook changes the wrappers hash', second.lever_fp.wrappers !== first.lever_fp.wrappers, true);
t('AC2: and no other lever\'s, the meter in the same file included',Object.keys(REGISTRY).filter((n) => n !== 'wrappers').every((n) => second.lever_fp[n] === first.lever_fp[n]), true);
t('AC4: a failing claude --version is null', claudeVersion(() => null), null);
t('AC4: a claude that cannot be run is null', claudeVersion(() => { throw new Error('ENOENT'); }), null);
t('AC4: the version is the first line, trimmed', claudeVersion(() => ' 2.1.0 (Claude Code)\n'), '2.1.0 (Claude Code)');
const noClaude = JSON.parse(execFileSync(process.execPath, [join(ROOT, 'desk', 'bin', 'phase0-report.mjs'), 'spawn-line', '--ticket', 'F-2', '--session', 's'],
  { encoding: 'utf8', env: { ...env(noRow), PATH: join(T, 'no-bin'), DESK_HOME: join(T, 'no-desk') }, stdio: ['ignore', 'pipe', 'pipe'] }));
t('AC4: with no claude on PATH the spawn line is still written, version null', `${noClaude.ticket} ${noClaude.claude_version}`, 'F-2 null');
const FIX = { a: { code: [{ path: 'desk/bin/a.mjs' }, { path: 'desk/bin/gone.mjs' }] }, b: { code: [{ path: 'desk/bin/gone-too.mjs' }] } };
put('desk/bin/a.mjs', 'a\n');
const partial = leverFingerprints(FIX, inTree);
t('AC5: a lever with a missing file hashes the files that exist', partial.fp.a, leverFingerprints({ a: { code: [{ path: 'desk/bin/a.mjs' }] } }, inTree).fp.a);
t('AC5: a lever with no file that exists is null', partial.fp.b, null);
t('AC5: the spawn line names each missing file', JSON.stringify(fpLine({ fingerprints: partial }).lever_fp_missing), '["desk/bin/gone.mjs","desk/bin/gone-too.mjs"]');
const savedDeskHome = process.env.DESK_HOME;
process.env.DESK_HOME = join(T, 'desk-home');
t('the installed copy is hashed: desk/ under DESK_HOME', installedPath('desk/bin/x.mjs'), join(T, 'desk-home', 'bin', 'x.mjs'));
t('the installed copy is hashed: hooks/ under ~/.claude', installedPath('hooks/h.py'), join(HOME, '.claude', 'hooks', 'h.py'));
const savedSkillsDir = process.env.DESK_SKILLS_DIR;
process.env.DESK_SKILLS_DIR = join(T, 'skills-dir');
t('DS-1599 the installed copy is hashed: skills/ under the skills folder', installedPath('skills/desk-x/references/r.md'), join(T, 'skills-dir', 'desk-x', 'references', 'r.md'));
if (savedSkillsDir === undefined) delete process.env.DESK_SKILLS_DIR; else process.env.DESK_SKILLS_DIR = savedSkillsDir;
if (savedDeskHome === undefined) delete process.env.DESK_HOME; else process.env.DESK_HOME = savedDeskHome;

const ghCalls = [];
const gh = (args) => {
  ghCalls.push(args.join(' '));
  if (args[1] === 'list') return { status: 0, stdout: JSON.stringify([{ databaseId: 7, headBranch: 'feat/A-1', workflowName: 'CI' }, { databaseId: 8, headBranch: 'main', workflowName: 'CI' }]) };
  if (args[2] === '7') return { status: 0, stdout: JSON.stringify({ jobs: [{ name: 'test', conclusion: 'failure' }, { name: 'lint', conclusion: 'success' }] }) };
  return { status: 1, stdout: '' };
};
const base = {
  slug: 'o__r', batches: [{ name: null, queue, state: S }], days: 7, now: NOW, gh, repo: 'o/r', root: null,
  installed: { commit: 'abcdef1234567890', at: '2026-11-06T00:00:00Z' }, levers: { on: [], unknown: ['turbo'] },
  answered: { 'o__r/A-1/aaa': iso(DAY_MS), 'o__r/A-1/bbb': iso(30 * DAY_MS), 'x__y/A-1/ccc': iso(DAY_MS) },
  tokenLog: join(T, 'no-token-log.jsonl'),
  contract: join(ROOT, 'skills', 'desk-autopilot', 'references', 'autopilot-worker-contract.md'), memoryIndex: join(T, 'no-memory.md'),
};
const out = report(base);
const batch = out.slice(out.indexOf('batch (standing):'), out.findIndex((l) => l.startsWith('total')));
const total = out.slice(out.findIndex((l) => l.startsWith('total')));
console.log(out.map((l) => `      | ${l}`).join('\n'));
has('AC1: tickets with work and accepted ones, a ticket outside the window left out', batch, /tickets with work or a merge in the window: 3, accepted \(PR merged\): 2$/);
has('AC1: spend in the window, a run with no result named', batch, /spent in the window: 4,000 input tokens · 400 output tokens · \$3\.00 API-equivalent \(1 run\(s\) with no result event not counted\)$/);
has('AC1: tokens and cost per accepted ticket', batch, /per accepted ticket: 2,000 input tokens · 200 output tokens · \$1\.50 API-equivalent, over 2 of 2$/);
has('AC1: fix tries per accepted ticket: accepted tickets\' tries in the window, a capture not a try', batch, /fix tries per accepted ticket: 1\.00 \(2 made by accepted tickets\)/);
has('AC1: repair cycles by kind, every ticket\'s', batch, /repair cycles by kind: review 2 · capture 1 · checks 1$/);
has('AC1: needs-you raised and answered, this repo and window only', batch, /needs-you items: 1 raised \(worker parks\) · 1 answered/);
has('AC1: permission denials by command', batch, /permission denials by command: 1 in all: git stash 1$/);
has('AC1: Stage 4b review rounds', batch, /Stage 4b review rounds: 1$/);
has('AC1: red CI by failing job, batch branches only', batch, /red CI runs by failing job: test 1$/);
has('AC1: red CI in total counts every failed run, a run whose jobs cannot be read named', total, /red CI runs by failing job: CI \(jobs not read\) 1 · test 1$/);
has('AC1: quota used, from the readings in the logs', batch, /7-day window resetting .*: 30% to 42%, 12 point\(s\) used/);
has('AC2: the installed desk commit', out, /^installed desk: abcdef123456, installed 2026-11-06T00:00:00Z$/);
has('AC2: the instructions a worker loads now', out, /^instructions a worker loads now: worker contract core [\d,]+ bytes, memory index none$/);
has('AC2 / AC9: the desk commit each start used, a start before records, in a recorded log too, not recorded', batch, /desk commit workers ran on: abcdef123456 \(2 start\(s\)\) · not recorded \(2 start\(s\)\)$/);
has('AC2: instruction bytes per start', batch, /instructions loaded at start: 3,000 bytes on average over 2 start\(s\) \(system prompt 2,000, first message 1,000\)/);
has('AC2: each session\'s desk commit and bytes on its own line', batch, /start A-1 session s1 at \S+ \(stage 0, effort default\): desk abcdef123456, levers codex, 1,500 bytes loaded$/);
has('AC7: the levers on for the batch', batch, /levers on: codex \(1 start\(s\)\) · none \(1 start\(s\)\) · not recorded \(2 start\(s\)\)$/);
has('AC6: the report names an unknown lever as off', out, /^levers row now: on none; unknown, read as off: turbo$/);
t('the only gh calls are reads', ghCalls.every((c) => /^run (list|view) /.test(c)), true);

// Logs without queue rows still belong to the batch and the repo's window spend.
{
  const state = join(T, 'batches', 'spend');
  mkdirSync(join(state, 'logs'), { recursive: true });
  const queue = join(state, 'queue.json');
  writeFileSync(queue, JSON.stringify({ tickets: {
    'Q-1': { key: 'Q-1', added_at: iso(DAY_MS), merged_at: iso(DAY_MS / 2) },
  } }));
  const ledger = [];
  for (const [key, cost] of [['Q-1', 1], ['base-feat-Q-2', 2], ['DROPPED-1', 3]]) {
    const path = join(state, 'logs', `${key}.log`);
    const text = result(cost, cost * 100, cost * 10);
    writeFileSync(path, `${text}\n`);
    if (key === 'DROPPED-1') ledger.push(roundLine({ text, repo: 'o__r', batch: 'spend',
      ticket: key, session: JSON.parse(text).session_id, at: new Date(NOW) }));
    utimesSync(path, NOW / 1000, NOW / 1000);
  }
  const tokenLog = join(state, 'tokens.jsonl');
  writeFileSync(tokenLog, ledger.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const lines = report({ ...base, tokenLog, batches: [{ name: 'spend', state, queue }], ci: false });
  t('DS-1859 AC1 AC2: batch and total include base-sync and dropped spend',
    lines.filter((l) => /spent in the window: 600 input tokens · 60 output tokens · \$6.00/.test(l)).length, 2);
  has('DS-1859 AC3: accepted average excludes spend without queue rows', lines,
    /per accepted ticket: 100 input tokens · 10 output tokens · \$1.00/);
  t('DS-1859 AC3: excluded amount is named in batch and total', lines.filter((l) =>
    /left out of per accepted ticket figures \(no queue row or before current admission\): 500 input tokens · 50 output tokens · \$5.00/.test(l)).length, 2);
  has('DS-1859 AC4: token log agrees with window spend', lines,
    /token log, rounds recorded in the window: 660 tokens .* · \$6.00 notional/);
}

// Reused batch names and moved tickets must not duplicate or lose queue attribution.
{
  const batches = [0, 1, 2].map((i) => {
    const state = join(T, 'reused', String(i));
    mkdirSync(state, { recursive: true });
    const queue = join(state, 'queue.json');
    writeFileSync(queue, JSON.stringify({ tickets: { [`R-${i}`]: { key: `R-${i}` } } }));
    return { name: `reused-${i}`, archived: 'reused', state, queue, created: iso((3 - i) * DAY_MS) };
  });
  batches[2].created = new Date(NOW + DAY_MS).toISOString();
  const ledger = batches.map((b, i) => roundLine({ text: result(i + 1, (i + 1) * 100, 10), repo: 'o__r',
    batch: i === 2 ? 'before-move' : 'reused', ticket: `R-${i}`, session: `reused-${i}`, at: new Date(NOW) }));
  ledger.push(roundLine({ text: result(4, 400, 10), repo: 'o__r', batch: 'reused',
    ticket: 'DROPPED', session: 'dropped-reused', at: new Date(NOW - 1.5 * DAY_MS) }));
  const tokenLog = join(T, 'reused', 'tokens.jsonl');
  writeFileSync(tokenLog, ledger.map((r) => JSON.stringify(r)).join('\n'));
  const lines = report({ ...base, tokenLog, batches, ci: false });
  const spend = lines.filter((l) => /spent in the window:/.test(l));
  t('reused names: each round belongs to one batch, including dropped spend by creation time',
    spend.map((l) => l.match(/\$[\d.]+/)[0]).join(','), '$1.00,$6.00,$3.00,$10.00');
  t('moved and reused-name tickets keep their queue attribution', lines.filter((l) => /no queue row or before current admission/.test(l)).length, 2);
  has('only the dropped round is excluded from the total average', lines,
    /left out of per accepted ticket figures \(no queue row or before current admission\): 400 input tokens · 10 output tokens · \$4.00/);
}

// Recorded sessions retain their log's batch after a move or a ticket's readmission.
{
  const batches = ['moved', 'old', 'new'].map((name) => {
    const state = join(T, 'attribution', 'batches', name);
    mkdirSync(join(state, 'logs'), { recursive: true });
    const queue = join(state, 'queue.json');
    const tickets = name === 'moved' ? {} : { SAME: { key: 'SAME' } };
    if (name === 'new') tickets.DROPPED = { key: 'DROPPED' };
    writeFileSync(queue, JSON.stringify({ tickets }));
    return { name, state, queue };
  });
  const ledger = [];
  const add = (index, ticket, cost, batch, session) => {
    const text = JSON.stringify({ ...JSON.parse(result(cost, cost * 100, 10)), session_id: session });
    const path = join(batches[index].state, 'logs', `${ticket}.log`);
    writeFileSync(path, `${text}\n`);
    utimesSync(path, (NOW - DAY_MS) / 1000, (NOW - DAY_MS) / 1000);
    ledger.push(roundLine({ text, repo: 'o__r', batch, ticket, session, at: new Date(NOW) }));
  };
  add(0, 'base-feat-test', 1, null, 'moved-base');
  add(0, 'GONE', 2, null, 'moved-dropped');
  add(1, 'SAME', 3, 'old', 'old-session');
  add(2, 'SAME', 4, 'new', 'new-session');
  add(1, 'DROPPED', 5, 'old', 'dropped-session');
  const tokenLog = join(T, 'attribution', 'tokens.jsonl');
  writeFileSync(tokenLog, ledger.map((r) => JSON.stringify(r)).join('\n'));
  const lines = report({ ...base, tokenLog, batches, ci: false });
  t('recorded moved sessions and readmitted tickets retain their source batch',
    lines.filter((l) => /spent in the window:/.test(l)).map((l) => l.match(/\$[\d.]+/)[0]).join(','),
    '$3.00,$8.00,$4.00,$15.00');
  has('dropped spend remains excluded even with a row in another batch', lines,
    /left out of per accepted ticket figures \(no queue row or before current admission\): 800 input tokens · 30 output tokens · \$8.00/);
  // Without surviving logs, the recorded batch still beats rows in other batches.
  const withoutLogs = batches.map((b) => ({ ...b, state: join(T, 'missing', 'batches', b.name) }));
  const recorded = report({ ...base, tokenLog, batches: withoutLogs, ci: false });
  has('recorded batch excludes dropped spend despite readmission elsewhere', recorded,
    /left out of per accepted ticket figures \(no queue row or before current admission\): 800 input tokens · 30 output tokens · \$8.00/);
}

// A refused preflight after readmission must not redate the previous worker's spend.
{
  const state = join(T, 'batches', 'readmitted-log');
  mkdirSync(join(state, 'logs'), { recursive: true });
  const queue = join(state, 'queue.json');
  const run = (...args) => execFileSync(process.execPath, [join(ROOT, 'desk/bin/queue.mjs'), ...args], {
    cwd: T, encoding: 'utf8', env: { ...env(noRow), DESK_QUEUE: queue, DESK_AUTOPILOT_STATE: state, DESK_REPO_ROOT: T },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  run('add', 'SAME');
  const log = join(state, 'logs', 'SAME.log');
  writeFileSync(log, `${result(2, 200, 20)}\n`);
  const earlier = new Date(NOW - 2 * DAY_MS);
  utimesSync(log, earlier, earlier);
  run('drop', 'SAME');
  run('add', 'SAME');
  t('readmission leaves the log to a dropped worker that may still write it', readdirSync(join(state, 'logs')).join(), 'SAME.log');
  const addedAt = JSON.parse(readFileSync(queue, 'utf8')).tickets.SAME.added_at;
  logPreflight(state, 'SAME', { usd: 0.25, turns: 1 }, { addedAt });
  const opts = { ...base, now: Date.now() + 1000,
    batches: [{ name: 'readmitted-log', state, queue }], ci: false };
  has('a preflight without a start leaves old spend excluded', report(opts),
    /left out of per accepted ticket figures .*: 200 input tokens · 20 output tokens · \$2.00/);
  // The next pass's start moves the refused preflight's log aside as a round of its own (pass.mjs).
  rotateRound('SAME', { state });
  logPreflight(state, 'SAME', { usd: 0.5, turns: 1 }, { addedAt });
  appendFileSync(log, `${result(5, 500, 50)}\n`);
  run('set', 'SAME', `merged_at=${new Date().toISOString()}`);
  const lines = report({ ...opts, now: Date.now() + 1000 });
  has('readmitted worker average includes its new session and both its preflights', lines,
    /per accepted ticket: 500 input tokens · 50 output tokens · \$5.75/);
  t('old worker spend stays excluded in batch and total after merge', lines.filter((l) =>
    /left out of per accepted ticket figures .*: 200 input tokens · 20 output tokens · \$2.00/.test(l)).length, 2);
  t('spend less what is left out is the accepted ticket\'s, a refused preflight included, in batch and total', lines.filter((l) =>
    /spent in the window: 700 input tokens · 70 output tokens · \$7.75 API-equivalent$/.test(l)).length, 2);
  has('the token log line agrees with the spend and names the refused preflight', lines,
    /token log, rounds recorded in the window: 770 tokens .* · \$7.75 notional \(\$0.25 of it preflights that started no worker\), over 2 round\(s\)$/);

  // A refused preflight is left out like a round: with no queue row, or from before the ticket joined.
  run('drop', 'SAME');
  t('a dropped ticket\'s refused preflight is left out with its rounds', report({ ...opts, now: Date.now() + 1000 }).filter((l) =>
    /left out of per accepted ticket figures .* · \$7.75 API-equivalent$/.test(l)).length, 2);
  const alone = join(T, 'batches', 'preflight-alone');
  mkdirSync(join(alone, 'logs'), { recursive: true });
  writeFileSync(join(alone, 'queue.json'), JSON.stringify({ tickets: { EARLY: { key: 'EARLY', added_at: iso(DAY_MS) } } }));
  for (const [key, usd, at] of [['EARLY', 0.1, NOW - 2 * DAY_MS], ['GONE', 0.2, NOW - DAY_MS], ['OLD', 0.4, NOW - 8 * DAY_MS]]) {
    logPreflight(alone, key, { usd, turns: 1 });
    utimesSync(join(alone, 'logs', `${key}.log`), at / 1000, at / 1000);
  }
  const only = report({ ...base, batches: [{ name: 'preflight-alone', state: alone, queue: join(alone, 'queue.json') }], ci: false });
  t('a batch of only refused preflights shows its spend, one from before the window not counted', only.filter((l) =>
    /spent in the window: 0 input tokens · 0 output tokens · \$0.30 API-equivalent$/.test(l)).length, 2);
  t('all of it is left out: one before its ticket joined, one with no queue row', only.filter((l) =>
    /left out of per accepted ticket figures .*: 0 input tokens · 0 output tokens · \$0.30/.test(l)).length, 2);
  has('and is on the token log line with no round', only, /token log, .* · \$0.30 notional \(\$0.30 of it preflights that started no worker\), over 0 round\(s\)$/);

  // A log is moved aside only when it is an earlier admission's and nothing still writes it.
  const rounds = (key, cost, opts) => {
    const file = join(state, 'logs', `${key}.log`);
    writeFileSync(file, `${result(1, 10, 10)}\n`);
    utimesSync(file, earlier, earlier);
    logPreflight(state, key, cost, opts);
    return readdirSync(join(state, 'logs')).filter((n) => n.startsWith(key)).join();
  };
  const paid = { usd: 0.1, turns: 1 };
  t('a dropped worker still running keeps its log', rounds('BUSY', paid, { addedAt, busy: () => true }), 'BUSY.log');
  t('a log written since admission keeps its place', rounds('LATER', paid, { addedAt: new Date(NOW - 3 * DAY_MS).toISOString() }), 'LATER.log');
  t('a key with no queue row keeps its log', rounds('base-x', paid), 'base-x.log');
  t('a resumed session keeps the log it carries on', rounds('RESUMED', paid, { addedAt, resume: true }), 'RESUMED.log');
  t('a skipped preflight moves nothing', rounds('SKIPPED', { skipped: true }, { addedAt }), 'SKIPPED.log');
}

// Readmission leaves earlier spend out; a resumed session's usage is cumulative across a move.
{
  const state = join(T, 'batches', 'readmitted');
  mkdirSync(state, { recursive: true });
  const queue = join(state, 'queue.json');
  writeFileSync(queue, JSON.stringify({ tickets: {
    SAME: { key: 'SAME', added_at: iso(DAY_MS), merged_at: iso(0) },
  } }));
  const ledger = [
    ['readmitted', 'earlier', 2, NOW - 2 * DAY_MS],
    ['old-name', 'resumed', 3, NOW - DAY_MS / 2],
    ['readmitted', 'resumed', 5, NOW],
  ].map(([batch, session, cost, at]) => roundLine({
    text: result(cost, cost * 100, cost * 10), repo: 'o__r', batch,
    ticket: 'SAME', session, at: new Date(at),
  }));
  const tokenLog = join(state, 'tokens.jsonl');
  writeFileSync(tokenLog, ledger.map((r) => JSON.stringify(r)).join('\n'));
  const lines = report({ ...base, tokenLog, batches: [{ name: 'readmitted', state, queue }], ci: false });
  t('readmission names earlier excluded spend in batch and total', lines.filter((l) =>
    /left out of per accepted ticket figures .*: 200 input tokens · 20 output tokens · \$2.00/.test(l)).length, 2);
  t('resumed moved session counts cumulative spend once in batch and total', lines.filter((l) =>
    /spent in the window: 700 input tokens · 70 output tokens · \$7.00/.test(l)).length, 2);
  has('deduplicated token log agrees with spend', lines,
    /token log, rounds recorded in the window: 770 tokens .* · \$7.00 notional, over 2 round/);
  const usage = tokensView({ rounds: readTokenLog(tokenLog), repo: 'o__r', days: 7, now: NOW });
  t('and Usage & costs counts the moved session once too', `${usage.total.total} ${usage.total.usd} ${usage.total.rounds}`, '770 7 2');
}

// AC4 / AC9: no readings anywhere: unreadable with the reason, never zero.
const S2 = join(T, 'state2');
mkdirSync(join(S2, 'logs'), { recursive: true });
writeFileSync(join(S2, 'logs', 'B-1.log'), `${result(1, 10, 10)}\n`);
// B-2 merged after a finished run and a retry that left no result event: its finished run still
// counts in the spend, and it is left out of the per-ticket figure, said so, never a zero.
writeFileSync(join(S2, 'logs', 'B-2.log'), `${result(1, 10, 10)}\n`);
writeFileSync(join(S2, 'logs', 'B-2.log.round1'), `${JSON.stringify({ type: 'desk_spawn', session: 'b2-unknown' })}\n${say('AUTOPILOT_STAGE: 3/9 implement')}\n`);
writeFileSync(join(S2, 'queue.json'), JSON.stringify({ tickets: {
  'B-1': { key: 'B-1', state: 'running', added_at: iso(DAY_MS) },
  'B-2': { key: 'B-2', state: 'done', added_at: iso(DAY_MS), merged_at: iso(DAY_MS / 24) },
} }));
for (const name of readdirSync(join(S2, 'logs'))) utimesSync(join(S2, 'logs', name), NOW / 1000, NOW / 1000);
const bare = report({ ...base, batches: [{ name: 'E-1', queue: join(S2, 'queue.json'), state: S2 }], ci: false });
has('a ticket with one run unfinished keeps its finished run\'s spend', bare, /^ {2}spent in the window: 20 input tokens · 20 output tokens · \$2\.00 API-equivalent \(1 run\(s\) with no result event not counted\)$/);
has('an accepted ticket with spend not fully recorded is left out, said so', bare, /^ {2}per accepted ticket: not recorded: no accepted ticket has its spend fully recorded; 1 accepted ticket\(s\) left out/);
has('AC4: an account with no reading is unreadable with the reason', bare, /^ {2}quota, the signed-in login: unreadable: no 7-day usage reading in any worker log or usage probe output since /);
has('AC4 / AC9: a batch with no reading is unreadable: not recorded', bare, /^ {2}quota, the signed-in login: unreadable: not recorded in this batch's logs$/);
t('AC4: never a zero quota', bare.some((l) => /quota.*\b0%/.test(l)), false);
has('AC9: no spawn record is not recorded, never zero', bare, /desk commit workers ran on: not recorded \(3 start\(s\)\)$/);
has('AC9: no recorded bytes', bare, /instructions loaded at start: not recorded$/);
has('red CI not read is said', bare, /red CI runs by failing job: not read \(--no-ci\)$/);
const badGh = report({ ...base, gh: () => ({ status: 1, stderr: 'HTTP 401: Bad credentials' }) });
has('red CI unreadable names the reason', badGh, /red CI runs by failing job: unreadable: gh run list failed: HTTP 401: Bad credentials$/);
writeFileSync(join(S2, 'logs', 'B-1.log'), `{"type":"rate_limit_event","rate_limit_info":{}}\n${result(1, 10, 10)}\n`);
const garbled = report({ ...base, batches: [{ name: 'E-1', queue: join(S2, 'queue.json'), state: S2 }], ci: false });
has('AC4: readings that cannot be read are unreadable, with the reason', garbled, /^ {2}quota, the signed-in login: unreadable: every reading in the window failed to parse \(1 more reading\(s\) could not be read\)$/);

// A named batch archived inside the window (batch.mjs moves its queue and state folders to .done/)
// still has its section and its share of the total.
const QR = join(T, 'qroot');
const SR = join(T, 'sroot');
const doneQ = join(QR, 'batches', '.done', 'E-9');
const doneS = join(SR, 'batches', '.done', 'E-9');
mkdirSync(doneQ, { recursive: true });
mkdirSync(join(doneS, 'logs'), { recursive: true });
mkdirSync(join(QR, 'batches', '.done', 'no-queue'), { recursive: true });
writeFileSync(join(doneQ, 'queue.json'), JSON.stringify({ tickets: { 'C-1': { key: 'C-1', state: 'done', added_at: iso(2 * DAY_MS), merged_at: iso(DAY_MS) } } }));
writeFileSync(join(doneS, 'logs', 'C-1.log'), `${result(1, 10, 10)}\n`);
const archived = archivedBatches({ queueRoot: QR, stateRoot: SR });
t('an archived batch is listed with its queue and state, a folder with no queue is not', archived.map((b) => `${b.name} ${b.queue === join(doneQ, 'queue.json')} ${b.state === doneS}`).join(', '), 'E-9 (archived) true true');
const withArchived = report({ ...base, batches: archived, ci: false });
has('an archived batch has its own section', withArchived, /^batch E-9 \(archived\):$/);
has('an archived batch counts in the total', withArchived.slice(withArchived.findIndex((l) => l.startsWith('total'))), /^ {2}tickets with work or a merge in the window: 1, accepted \(PR merged\): 1$/);

// ---- AC3: a dirty checkout behind origin is reported and left exactly as it was ------------
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const origin = join(T, 'origin.git');
const main = join(T, 'main');
const other = join(T, 'other');
git(T, 'init', '-q', '--bare', '-b', 'main', origin);
git(T, 'clone', '-q', origin, main);
writeFileSync(join(main, 'a.txt'), 'a\n');
git(main, 'add', 'a.txt');
git(main, 'commit', '-q', '-m', 'first');
git(main, 'push', '-q', 'origin', 'HEAD:main');
git(T, 'clone', '-q', origin, other);
writeFileSync(join(other, 'b.txt'), 'b\n');
git(other, 'add', 'b.txt');
git(other, 'commit', '-q', '-m', 'second');
git(other, 'push', '-q', 'origin', 'HEAD:main');
git(main, 'fetch', '-q', 'origin');
git(main, 'worktree', 'add', '-q', '-b', 'feat/W-1', join(T, 'wt'), 'HEAD');
writeFileSync(join(main, 'a.txt'), 'changed\n');
writeFileSync(join(main, 'new.txt'), 'new\n');
const snapshot = (dir) => {
  const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); const s = statSync(p); return s.isDirectory() ? walk(p) : [`${p} ${s.size} ${s.mtimeMs}`]; });
  // --no-optional-locks: a plain status may rewrite the index, and the snapshot must not change it.
  return [git(dir, '--no-optional-locks', 'status', '--porcelain'), ...walk(dir)];
};
const before = snapshot(main);
const checked = report({ ...base, root: main, defaultBranch: 'main', ci: false });
const after = snapshot(main);
const moved = [...after.filter((l) => !before.includes(l)), ...before.filter((l) => !after.includes(l))];
t('AC3: nothing in the checkout, its .git included, is changed', moved.join(', ') || 'unchanged', 'unchanged');
has('AC3: behind origin and uncommitted files are reported', checked, /^main checkout: .* on main, 1 behind and 0 ahead of origin\/main as last fetched, 2 uncommitted file\(s\) \(reported only: nothing is fetched, reset or checked out\)$/);
has('AC2: each live worktree\'s base', checked, /^ {2}worktree .*wt \(feat\/W-1\): base [0-9a-f]{12}, 1 behind origin\/main$/);
has('AC2: the main checkout\'s commit', checked, new RegExp(`^main checkout: .* at ${git(main, 'rev-parse', 'HEAD').slice(0, 12)} `));

// ---- per-ticket rows: one per admitted ticket, across a live and an archived batch ---------
// 36 tickets admitted in the last 7 days, 24 merged and 12 not, split over a live batch (P-1..P-20)
// and an archived one (P-21..P-36), plus two admitted before the window whose work is all older.
const PR_ROOT = join(T, 'per-ticket');
const liveQ = join(PR_ROOT, 'q', 'batches', 'E-7', 'queue.json');
const liveS = join(PR_ROOT, 's', 'batches', 'E-7');
const archQ = join(PR_ROOT, 'q', 'batches', '.done', 'E-8', 'queue.json');
const archS = join(PR_ROOT, 's', 'batches', '.done', 'E-8');
const tickets = { [liveQ]: {}, [archQ]: {} };
const stateOf = { [liveQ]: liveS, [archQ]: archS };
for (const s of [liveS, archS]) for (const d of ['logs', 'workers', 'triage']) mkdirSync(join(s, d), { recursive: true });
mkdirSync(dirname(liveQ), { recursive: true });
mkdirSync(dirname(archQ), { recursive: true });
const PIN = { set: ['codex', 'memory'], arms: { codex: 'on', memory: 'off' }, trial_ids: { codex: 'T-1', memory: 'T-2' }, fp: { codex: 'abc' }, at: iso(DAY_MS) };
for (let i = 1; i <= 36; i++) {
  const key = `P-${i}`;
  const q = i <= 20 ? liveQ : archQ;
  const s = stateOf[q];
  // Admitted between 1 and 6 days ago, by i, so a narrower window holds a known subset.
  const added = iso(DAY_MS * (1 + (i % 6)) + i * 60_000);
  const merged = i % 3 !== 0;
  tickets[q][key] = { key, type: i % 2 ? 'Story' : 'Bug', lane: 'A', state: merged ? 'done' : i % 9 === 0 ? 'failed' : 'running',
    added_at: added, ...(merged ? { merged_at: iso(DAY_MS / 2) } : {}), branch: `feat/${key}`,
    login: { name: i % 2 ? 'work' : 'personal', config_dir: null }, ...(i === 1 ? { levers: PIN } : {}),
    fix_tries: i === 1 ? [{ try: 1, kind: 'checks', at: iso(DAY_MS) }, { kind: 'capture', at: iso(DAY_MS) }] : [] };
  if (i !== 2) writeFileSync(join(s, 'triage', `${key}.json`), JSON.stringify({ size: i % 2 ? 'M' : 's' }));
  const lines = [init(`ps-${i}`), result(1 + i * 0.37 + 0.002, 100 * i, 10 * i)];
  if (i === 1) lines.splice(1, 0, say('AUTOPILOT_STAGE: 4b/9 self-review'), say('AUTOPILOT_PARK: approve the pricing call?'),
    say('AUTOPILOT_PARK: worktree setup failed'), use('pd', 'Bash', { command: 'gh api x' }), deniedEvent('pd', 'Bash'));
  if (i % 4 === 0) lines.unshift(preflightLine({ usd: 0.05 * i, turns: 1 }).trim());
  if (i !== 36) writeFileSync(join(s, 'logs', `${key}.log`), `${lines.join('\n')}\n`);
  if (i !== 36) utimesSync(join(s, 'logs', `${key}.log`), NOW / 1000, NOW / 1000);
  // P-5's second run left no result event.
  if (i === 5) writeFileSync(join(s, 'logs', `${key}.log.round1`), `${init('ps-5b')}\n${say('AUTOPILOT_STAGE: 3/9 implement')}\n`);
  if (i === 1) writeFileSync(join(s, 'workers', `${key}.runs.jsonl`), `${spawnLine({ ticket: key, session: 'ps-1', installed: { commit: 'feedface00112233' }, levers: { on: ['codex'], unknown: [] }, claude: '2.1.0 (Claude Code)' })}\n`);
  // P-3's start was recorded before starts carried a claude version.
  if (i === 3) writeFileSync(join(s, 'workers', `${key}.runs.jsonl`), `${JSON.stringify({ at: iso(DAY_MS), ticket: key, session: 'ps-3', stage: '0', desk_commit: 'feedface00112233', levers: [] })}\n`);
}
// Two tickets admitted before the window, merged and last worked before it.
tickets[liveQ]['OLD-1'] = { key: 'OLD-1', state: 'done', added_at: iso(20 * DAY_MS), merged_at: iso(15 * DAY_MS), branch: 'feat/OLD-1' };
tickets[archQ]['OLD-2'] = { key: 'OLD-2', state: 'failed', added_at: iso(9 * DAY_MS), branch: 'feat/OLD-2' };
for (const [k, s] of [['OLD-1', liveS], ['OLD-2', archS]]) {
  writeFileSync(join(s, 'logs', `${k}.log`), `${result(50, 1, 1)}\n`);
  utimesSync(join(s, 'logs', `${k}.log`), (NOW - 12 * DAY_MS) / 1000, (NOW - 12 * DAY_MS) / 1000);
}
for (const q of [liveQ, archQ]) writeFileSync(q, JSON.stringify({ tickets: tickets[q] }));
const ptBatches = [{ name: 'E-7', queue: liveQ, state: liveS }, ...archivedBatches({ queueRoot: join(PR_ROOT, 'q'), stateRoot: join(PR_ROOT, 's') })];
const ptGh = (args) => {
  if (args[1] === 'list') return { status: 0, stdout: JSON.stringify([{ databaseId: 71, headBranch: 'feat/P-1', workflowName: 'CI' }, { databaseId: 72, headBranch: 'feat/P-1', workflowName: 'CI' }, { databaseId: 73, headBranch: 'main', workflowName: 'CI' }]) };
  return { status: 0, stdout: JSON.stringify({ jobs: [{ name: 'test', conclusion: 'failure' }] }) };
};
const SINCE = NOW - 7 * DAY_MS;
const pt = perTicket({ slug: 'o__r', batches: ptBatches, since: SINCE, until: NOW, gh: ptGh, repo: 'o/r' });
const rowOf = (k) => pt.rows.find((r) => r.key === k);
t('per-ticket AC1: one row per admitted ticket across a live and an archived batch', pt.rows.length, 36);
t('per-ticket AC1: 24 merged, 12 not', `${pt.rows.filter((r) => r.merged_at).length} ${pt.rows.filter((r) => !r.merged_at).length}`, '24 12');
t('per-ticket AC1: every key once', new Set(pt.rows.map((r) => r.key)).size, 36);
// A ticket merged once and requeued since is marked reworked; one merged and never requeued is not.
{
  const rq = join(PR_ROOT, 'rw', 'queue.json'), rs = join(PR_ROOT, 'rw', 'state');
  mkdirSync(join(rs, 'logs'), { recursive: true });
  writeFileSync(rq, JSON.stringify({ tickets: {
    'RW-1': { key: 'RW-1', state: 'triaged', added_at: iso(3 * DAY_MS), merged_at: iso(2 * DAY_MS), branch: 'feat/RW-1' },
    'RW-2': { key: 'RW-2', state: 'done', added_at: iso(3 * DAY_MS), merged_at: iso(2 * DAY_MS), branch: 'feat/RW-2' },
  } }));
  // An archived ticket's round is over: respawned on PR 12, closed unmerged, it still reads as finished.
  writeFileSync(join(PR_ROOT, 'rw', 'queue.archive.json'), JSON.stringify({ tickets: {
    'RW-3': { key: 'RW-3', state: 'done', added_at: iso(3 * DAY_MS), merged_at: iso(2 * DAY_MS), branch: 'feat/RW-3', result: { pr: 12 }, merged_pr: [5], pr_status: { pr: 12, state: 'CLOSED' } },
  } }));
  const rw = perTicket({ slug: 'o__r', batches: [{ name: 'RW', queue: rq, state: rs }], since: SINCE, until: NOW, ci: false });
  t('per-ticket: a merged ticket requeued since is marked reworked, one never requeued is not', ['RW-1', 'RW-2'].map((k) => rw.rows.find((r) => r.key === k)?.reworked).join(), 'true,false');
  t('per-ticket: an archived ticket is never marked reworked', rw.rows.find((r) => r.key === 'RW-3')?.reworked, false);
}
t('per-ticket AC1: the archived batch\'s tickets are there', rowOf('P-30')?.batch, 'E-8 (archived)');
const aggregateOf = () => {
  const spend = windowSpend({ slug: 'o__r', batches: ptBatches, since: SINCE, now: NOW, tokenLog: base.tokenLog });
  return ptBatches.map((b) => batchFigures({ queue: b.queue, state: b.state, slug: 'o__r', since: SINCE, spend: spend.of(b) })).reduce((n, f) => n + f.cost, 0);
};
const noSpend = { spent: roundTotal([]), leftOut: roundTotal([]) };
const printedTotal = () => {
  const printed = report({ ...base, batches: ptBatches, ci: false });
  return printed.slice(printed.findIndex((l) => l.startsWith('total'))).find((l) => /spent in the window/.test(l)).match(/\$([\d,.]+) API-equivalent/)?.[1];
};
const rowSum = pt.rows.reduce((n, r) => n + r.cost, 0);
t('per-ticket AC2: the rows\' costs sum to the aggregate\'s, to the cent', rowSum.toFixed(2), aggregateOf().toFixed(2));
t('per-ticket AC2: and to the total the report prints', printedTotal(), rowSum.toFixed(2));
t('per-ticket AC2: no ticket admitted earlier spent in the window', JSON.stringify(pt.carried_in), '{"cost":0,"tickets":[]}');
// OLD-1, admitted before the window, runs again inside it: the aggregate counts that run and no row
// may, so it is carried in, and rows plus carried_in still reconcile to the cent.
const old1 = join(liveS, 'logs', 'OLD-1.log');
utimesSync(old1, (NOW - DAY_MS) / 1000, (NOW - DAY_MS) / 1000);
const carry = perTicket({ slug: 'o__r', batches: ptBatches, since: SINCE, until: NOW, ci: false });
const carryRows = carry.rows.reduce((n, r) => n + r.cost, 0);
t('per-ticket AC2: a ticket admitted earlier that spent in the window has no row and is carried in',
  `${carry.rows.length} ${carryRows.toFixed(2)} ${JSON.stringify(carry.carried_in)}`, `36 ${rowSum.toFixed(2)} {"cost":50,"tickets":[{"batch":"E-7","key":"OLD-1","cost":50}]}`);
t('per-ticket AC2: rows plus carried_in equal the aggregate and the printed total', `${(carryRows + carry.carried_in.cost).toFixed(2)} ${printedTotal()}`, `${aggregateOf().toFixed(2)} ${aggregateOf().toFixed(2)}`);
utimesSync(old1, (NOW - 12 * DAY_MS) / 1000, (NOW - 12 * DAY_MS) / 1000);
const p1 = rowOf('P-1');
const FIELDS = ['slug', 'batch', 'key', 'type', 'lane', 'size', 'admitted_at', 'merged_at', 'state', 'cost', 'cost_complete', 'input', 'output',
  'preflight_cost', 'runs', 'unknown_runs', 'starts', 'fix_tries', 'parks', 'parks_by_class', 'park_records', 'review_rounds', 'denials', 'denials_by_command',
  'ci_reds', 'ci_reds_by_job', 'desk_commits', 'start_records', 'login', 'pin', 'pin_mismatch'];
t('per-ticket AC3: every row holds every field', pt.rows.every((r) => FIELDS.every((k) => k in r)), true);
t('per-ticket AC3: identity, type, lane, size, admitted and login', `${p1.slug} ${p1.key} ${p1.type} ${p1.lane} ${p1.size} ${p1.admitted_at === tickets[liveQ]['P-1'].added_at} ${p1.login}`, 'o__r P-1 Story A M true work');
t('per-ticket AC3: a size recorded in lower case reads as its size', rowOf('P-4').size, 'S');
t('per-ticket AC3: merged_at, or the terminal state for one not merged', `${p1.merged_at != null} ${rowOf('P-9').merged_at} ${rowOf('P-9').state}`, 'true null failed');
t('per-ticket AC3: cost, tokens and starts', `${p1.cost.toFixed(3)} ${p1.input} ${p1.output} ${p1.starts} ${p1.cost_complete}`, '1.372 100 10 1 true');
t('per-ticket AC3: preflight dollars are in the cost and on their own', `${rowOf('P-4').preflight_cost.toFixed(2)} ${rowOf('P-4').cost.toFixed(3)}`, '0.20 2.682');
t('per-ticket AC3: fix tries, a capture not a try', p1.fix_tries, 1);
t('DS-1517 AC3: each counted try is kept with its time and whether the person started it', JSON.stringify(p1.fix_try_records), JSON.stringify([{ at: iso(DAY_MS), kind: 'checks', person: false }]));
t('per-ticket AC3: parks by class', JSON.stringify(p1.parks_by_class), '{"missing decision":1,"runner or resource":1}');
t('DS-1471: each park is recorded with its class, and its time where the log line carries one',
  JSON.stringify(p1.park_records.map((p) => p.class).sort()), '["missing decision","runner or resource"]');
t('per-ticket AC3: Stage 4b rounds and permission denials', `${p1.review_rounds} ${p1.denials} ${JSON.stringify(p1.denials_by_command)}`, '1 1 {"gh api":1}');
t('per-ticket AC3: CI reds on its own branch only', `${p1.ci_reds} ${JSON.stringify(p1.ci_reds_by_job)} ${rowOf('P-2').ci_reds}`, '2 {"test":2} 0');
t('per-ticket AC3: distinct desk commits and the levers and claude version of each start',
  `${JSON.stringify(p1.desk_commits)} ${JSON.stringify(p1.start_records.map((s) => [s.session, s.levers, s.claude_version]))}`,
  '["feedface00112233"] [["ps-1",["codex"],"2.1.0 (Claude Code)"]]');
t('per-ticket AC3: a start with no record is there with nothing filled in', JSON.stringify(rowOf('P-7').start_records), '[{"at":null,"session":"ps-7","stage":null,"desk_commit":null,"levers":null,"claude_version":null,"lever_fp":null,"system_bytes":null,"prompt_bytes":null,"agents_bytes":null,"desk_read_bytes":0}]');
const p5 = rowOf('P-5');
t('per-ticket AC4: a run with no result event leaves the cost incomplete', `${p5.cost_complete} ${p5.unknown_runs} ${p5.runs}`, 'false 1 2');
t('per-ticket AC4: and no estimate is filled in: the recorded run alone', p5.cost.toFixed(3), (1 + 5 * 0.37 + 0.002).toFixed(3));
t('per-ticket AC5: no triage size is null and the row is still printed', rowOf('P-2')?.size, null);
t('per-ticket AC6: a start that recorded no claude version is null', JSON.stringify(rowOf('P-3').start_records.map((s) => [s.desk_commit, s.claude_version])), '[["feedface00112233",null]]');
t('per-ticket AC8: a pinned ticket holds the pin\'s set, arms, trial ids and fingerprints', JSON.stringify(p1.pin), JSON.stringify({ set: PIN.set, arms: PIN.arms, trial_ids: PIN.trial_ids, fp: PIN.fp }));
t('per-ticket AC9: a ticket with no pin holds null', rowOf('P-2').pin, null);
// P-1 is pinned to codex and memory, and its start recorded codex alone.
t('DS-639 AC8 a ticket whose start recorded levers other than its pin carries pin_mismatch true', p1.pin_mismatch, true);
t('DS-639 AC8 a ticket with no pin never mismatches', `${rowOf('P-3').pin_mismatch} ${rowOf('P-2').pin_mismatch}`, 'false false');
const ptReport = report({ ...base, batches: ptBatches, ci: false });
const pm = ptReport.findIndex((l) => l.startsWith('pin mismatch'));
t('DS-639 AC7 the report lists the ticket under "pin mismatch", with what it started on and its pin',
  ptReport.slice(pm, pm + 2).map((l) => l.replace(/started [^,]+, session [^,]+/, 'started <at>')).join('\n'),
  'pin mismatch: starts whose levers differ from their ticket\'s pin\n  P-1 (batch E-7): started <at>, with codex; pinned codex, memory');
t('DS-639 AC7 and no other ticket is listed', ptReport.slice(pm + 1).filter((l) => /^ {2}\S+ \(batch /.test(l)).length, 1);
const agreeQ = join(PR_ROOT, 'agree-queue.json');
writeFileSync(agreeQ, JSON.stringify({ tickets: { 'P-1': { key: 'P-1', added_at: iso(DAY_MS), levers: { set: ['codex'], at: iso(DAY_MS) } } } }));
t('DS-639 AC7 a start that ran its pin is not listed', pinMismatches({ queue: agreeQ, state: liveS, since: SINCE }).length, 0);
t('DS-639 AC7 nothing to list says so', report({ ...base, batches: [{ name: 'E-7', queue: agreeQ, state: liveS }], ci: false }).find((l) => l.startsWith('pin mismatch')),
  'pin mismatch: none (every start recorded its ticket\'s pinned levers)');
t('per-ticket: a ticket no worker ran has a row, costing nothing, complete', `${rowOf('P-36')?.cost} ${rowOf('P-36')?.starts} ${rowOf('P-36')?.cost_complete}`, '0 0 true');
// A cloud worker writes no log here: its row is one run of unrecorded spend, never a complete zero.
const cloudQ = join(PR_ROOT, 'cloud-queue.json');
writeFileSync(cloudQ, JSON.stringify({ tickets: { 'C-1': { key: 'C-1', added_at: iso(DAY_MS), location: 'cloud', cloud: { url: 'https://claude.ai/code/s1', started_at: iso(DAY_MS) } } } }));
const cloudRow = ticketRows({ queue: cloudQ, state: liveS, slug: 'o__r', since: SINCE }).rows[0];
t('per-ticket AC4: a cloud worker\'s row is incomplete, not a complete zero', `${cloudRow.key} ${cloudRow.cost_complete} ${cloudRow.runs} ${cloudRow.cost}`, 'C-1 false 1 0');
// issue-1689: moved local after its session went idle, then its pin cleared (location=auto, stored as none).
const movedQ = join(PR_ROOT, 'moved-queue.json');
writeFileSync(movedQ, JSON.stringify({ tickets: { 'C-2': { key: 'C-2', added_at: iso(DAY_MS), location: null, cloud: { url: 'https://claude.ai/code/s2', started_at: iso(DAY_MS), pr_at: iso(DAY_MS), moved_local_at: iso(DAY_MS) } } } }));
const movedRow = ticketRows({ queue: movedQ, state: liveS, slug: 'o__r', since: SINCE }).rows[0];
t('issue-1689 a ticket moved local keeps its cloud session\'s row once its pin is cleared', `${movedRow.key} ${movedRow.cost_complete} ${movedRow.runs}`, 'C-2 false 1');
// A done, merged ticket moves to the queue's archive file (queue-store.mjs archiveDone): it still has a row.
const archivedQ = join(PR_ROOT, 'archived-queue.json');
writeFileSync(archivedQ, JSON.stringify({ tickets: { 'L-1': { key: 'L-1', added_at: iso(DAY_MS), state: 'parked' } } }));
writeFileSync(join(PR_ROOT, 'archived-queue.archive.json'), JSON.stringify({ tickets: {
  'A-1': { key: 'A-1', added_at: iso(2 * DAY_MS), state: 'done', merged_at: iso(DAY_MS), result: { pr: 1 } },
  'L-1': { key: 'L-1', added_at: iso(2 * DAY_MS), state: 'done', merged_at: iso(DAY_MS), result: { pr: 2 } },
} }));
// DS-1037: a ticket's row carries the handoffs that started a fresh session, as the pass counted them
// on the ticket (a marker the pass parked is not one), 0 with none.
const handQ = join(PR_ROOT, 'hand-queue.json');
writeFileSync(handQ, JSON.stringify({ tickets: { 'HO-1': { key: 'HO-1', added_at: iso(DAY_MS), handoffs: 2 }, 'HO-2': { key: 'HO-2', added_at: iso(DAY_MS) } } }));
writeFileSync(join(liveS, 'logs', 'HO-1.log'), `${say('AUTOPILOT_HANDOFF: 5')}\n${say('AUTOPILOT_HANDOFF: 5')}\n${say('AUTOPILOT_HANDOFF: 5')}\n${result(1, 10, 10)}\n`);
const handRows = ticketRows({ queue: handQ, state: liveS, slug: 'o__r', since: SINCE }).rows;
t('DS-1037 a ticket row carries the handoffs the pass counted, not the markers', handRows.map((r) => `${r.key} ${r.handoffs}`).sort().join(', '), 'HO-1 2, HO-2 0');
// A ticket that was stuck on its progress budget, then recovered and merged, still reads as not converged.
const stuckQ = join(PR_ROOT, 'stuck-queue.json');
writeFileSync(stuckQ, JSON.stringify({ tickets: {
  'ST-1': { key: 'ST-1', added_at: iso(DAY_MS), state: 'done', merged_at: iso(DAY_MS), stuck: null, was_stuck: { at: iso(DAY_MS), budget: true } },
  'ST-2': { key: 'ST-2', added_at: iso(DAY_MS), state: 'done', merged_at: iso(DAY_MS), stuck: null, was_stuck: { at: iso(DAY_MS), budget: false } },
  'ST-3': { key: 'ST-3', added_at: iso(DAY_MS), state: 'done', merged_at: iso(DAY_MS) },
} }));
t('DS-1453 AC4 a ticket once stuck reads stuck after the mark clears, and a spent budget stays spent',
  ticketRows({ queue: stuckQ, state: liveS, slug: 'o__r', since: SINCE }).rows.map((r) => `${r.key} ${r.stuck} ${r.budget_spent}`).sort().join(', '), 'ST-1 true true, ST-2 true false, ST-3 false false');
const archRows = ticketRows({ queue: archivedQ, state: liveS, slug: 'o__r', since: SINCE }).rows;
t('levers: an archived ticket has a per-ticket row, and a ticket in both is the live copy once',
  archRows.map((r) => `${r.key} ${r.state}`).sort().join(', '), 'A-1 done, L-1 parked');
t('levers: an archived ticket counts in the batch figures', batchFigures({ queue: archivedQ, state: liveS, slug: 'o__r', since: SINCE, spend: noSpend }).accepted, 1);
t('per-ticket: red CI not read is null, never zero', perTicket({ slug: 'o__r', batches: ptBatches, since: SINCE, until: NOW, ci: false }).rows[0].ci_reds, null);
const nineIso = new Date(NOW - 5 * DAY_MS).toISOString();
const twoIso = new Date(NOW - 2 * DAY_MS).toISOString();
const exitOf = (...a) => { try { execFileSync(process.execPath, [join(ROOT, 'desk', 'bin', 'phase0-report.mjs'), ...a], { env: env(noRow), stdio: 'ignore' }); return 0; } catch (e) { return e.status; } };
t('per-ticket AC7: the window flags are refused without --per-ticket', `${exitOf('--since', nineIso)} ${exitOf('--json')}`, '2 2');
t('per-ticket AC10: a window that is not one is refused', `${exitOf('--per-ticket', '--since', 'soon')} ${exitOf('--per-ticket', '--since', twoIso, '--until', nineIso)}`, '2 2');
const want = Object.values({ ...tickets[liveQ], ...tickets[archQ] }).filter((x) => Date.parse(x.added_at) >= Date.parse(nineIso) && Date.parse(x.added_at) < Date.parse(twoIso)).map((x) => x.key).sort();
const win = perTicket({ slug: 'o__r', batches: ptBatches, since: Date.parse(nineIso), until: Date.parse(twoIso), ci: false });
t('per-ticket AC10: a --since/--until window holds exactly the tickets admitted in it', JSON.stringify(win.rows.map((r) => r.key).sort()), JSON.stringify(want));
t('per-ticket AC10: the window is a proper subset', want.length > 0 && want.length < 36, true);
t('per-ticket AC10: the window is printed with the rows', `${win.since} ${win.until}`, `${nineIso} ${twoIso}`);

// ---- rework share by cause -------------------------------------------------------------------
// R-1 ran once. R-2 handed off to 4b, then went back for a review fix, a red-check fix, and a resume
// after the 5-hour limit inside the red-check round. R-3's second round left no result event.
const RW = join(T, 'rework');
const rwQ = join(RW, 'queue.json');
for (const d of ['logs', 'workers', 'triage']) mkdirSync(join(RW, d), { recursive: true });
const at = (h) => iso(DAY_MS * 2 - h * 3_600_000);
const spawnAt = (h, stage = '0', session = 'x') => JSON.stringify({ type: 'desk_spawn', session, stage, model: 'default', effort: 'default', at: at(h) });
const pre = (h, usd) => preflightLine({ usd, turns: 1 }, new Date(Date.parse(at(h)))).trim();
const rejected = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: RESET } });
const rwLog = (name, ...lines) => writeFileSync(join(RW, 'logs', name), `${lines.join('\n')}\n`);
rwLog('R-1.log', spawnAt(0), init('r1'), result(3, 10, 1), say('AUTOPILOT_DONE: pr=1 jira=Done'));
rwLog('R-2.log.round1', pre(0, 0.1), spawnAt(0), init('a'), result(4, 10, 1), say('AUTOPILOT_HANDOFF: 4b'));
rwLog('R-2.log.round2', spawnAt(1, '4b'), init('b'), result(1, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
rwLog('R-2.log.round3', pre(3, 0.2), spawnAt(3, 'task'), init('c'), result(2, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
rwLog('R-2.log', spawnAt(5, 'task'), init('d'), result(1.5, 10, 1), rejected, spawnAt(6, 'resume'), init('d'), result(2.5, 10, 1));
rwLog('R-3.log.round1', spawnAt(0), init('e'), result(1, 10, 1), say('AUTOPILOT_PARK: which price?'));
rwLog('R-3.log', spawnAt(2), init('f'), say('AUTOPILOT_STAGE: 3/9 implement'));
writeFileSync(rwQ, JSON.stringify({ tickets: {
  'R-1': { key: 'R-1', added_at: at(-1), merged_at: at(1), branch: 'feat/R-1' },
  'R-2': { key: 'R-2', added_at: at(-1), merged_at: at(7), branch: 'feat/R-2',
    fix_tries: [{ try: 1, kind: 'review', class: 'application defect', at: at(2) }, { try: 2, kind: 'checks', at: at(4) }] },
  'R-3': { key: 'R-3', added_at: at(-1), branch: 'feat/R-3' },
} }));
const rw = perTicket({ slug: 'o__r', batches: [{ name: 'RW', queue: rwQ, state: RW }], since: SINCE, until: NOW, ci: false });
const rwRow = (k) => rw.rows.find((r) => r.key === k);
const r2 = rwRow('R-2');
t('DS-692 AC3: a ticket with one start has a rework share of 0', `${rwRow('R-1').rework_share} ${rwRow('R-1').rework_cost} ${JSON.stringify(rwRow('R-1').rework_starts)}`, '0 0 []');
t('DS-692: the starts add up to the row\'s cost', r2.cost.toFixed(2), '9.80');
t('DS-692: a handoff session is the first attempt\'s, and each later start has its cause and cost',
  JSON.stringify(r2.rework_starts.map((s) => [s.cause, s.class, s.cost.toFixed(2)])),
  '[["review round","application defect","2.20"],["CI red","application defect","1.50"],["usage limit","quota","1.00"]]');
t('DS-692: the rework share is the later starts\' cost over the whole', r2.rework_share.toFixed(4), (4.7 / 9.8).toFixed(4));
t('DS-692: split by cause', JSON.stringify(Object.fromEntries(Object.entries(r2.rework_by_cause).map(([k, v]) => [k, v.toFixed(2)]))), '{"review round":"2.20","CI red":"1.50","usage limit":"1.00"}');
t('DS-692: a later start with no result event leaves the share unknown, never a guess', `${rwRow('R-3').rework_share} ${rwRow('R-3').rework_starts[0].cause} ${rwRow('R-3').rework_starts[0].cost}`, 'null other null');
t('DS-692 AC1: the summary weights by cost and counts unknown-cost tickets apart',
  `${rw.rework.share.toFixed(4)} ${rw.rework.known} ${JSON.stringify(rw.rework.unknown)}`, `${(4.7 / 12.8).toFixed(4)} 2 ["R-3"]`);
const rwLines = report({ ...base, batches: [{ name: 'RW', queue: rwQ, state: RW }], ci: false });
const rwAt = rwLines.findIndex((l) => l.startsWith('rework share'));
t('DS-692 AC1: the report prints the rework share, its split by cause and the unknown-cost tickets apart', rwLines.slice(rwAt, rwAt + 4).join('\n'),
  'rework share, tickets admitted in the window: 37%, $4.70 of $12.80 over 2 ticket(s) with their cost recorded (what each ticket\'s starts after its first cost, over all it cost)\n' +
  '  by cause: review round $2.20 (17%) · CI red $1.50 (12%) · usage limit $1.00 (8%)\n' +
  '  by failure class: application defect $3.70 · quota $1.00\n' +
  '  unknown cost, counted apart: 1 ticket(s): R-3');

// K-1 was killed before any result event, so its resume's running total holds both starts' spend.
// K-2 hit the 5-hour limit, answered again once it lifted, and was then killed. K-3 printed its
// handoff only in its final result text.
const KW = join(T, 'rework-kills');
const kwQ = join(KW, 'queue.json');
for (const d of ['logs', 'workers', 'triage']) mkdirSync(join(KW, d), { recursive: true });
const kwLog = (name, ...lines) => writeFileSync(join(KW, 'logs', name), `${lines.join('\n')}\n`);
kwLog('K-1.log', spawnAt(0), init('k1'), say('AUTOPILOT_STAGE: 3/9 implement'), spawnAt(1, 'resume'), init('k1'), result(10, 10, 1));
kwLog('K-2.log', spawnAt(0), init('k2'), rejected, say('AUTOPILOT_STAGE: 4/9 verify'), result(2, 10, 1), spawnAt(1, 'resume'), init('k2'), result(3, 10, 1));
kwLog('K-3.log.round1', spawnAt(0), init('k3'), JSON.stringify({ type: 'result', is_error: false, total_cost_usd: 2, result: 'Verified.\nAUTOPILOT_HANDOFF: 4b' }));
kwLog('K-3.log', spawnAt(1, '4b'), init('k3b'), result(1, 10, 1));
writeFileSync(kwQ, JSON.stringify({ tickets: Object.fromEntries(['K-1', 'K-2', 'K-3'].map((k) => [k, { key: k, added_at: at(-1), branch: `feat/${k}` }])) }));
const kw = perTicket({ slug: 'o__r', batches: [{ name: 'KW', queue: kwQ, state: KW }], since: SINCE, until: NOW, ci: false });
const kwRow = (k) => kw.rows.find((r) => r.key === k);
t('rework: a resume after a start that left no result cannot be split, so the share is unknown and the ticket counted apart',
  `${kwRow('K-1').rework_share} ${kwRow('K-1').rework_starts[0].cause} ${kwRow('K-1').rework_starts[0].cost} ${kw.rework.unknown.includes('K-1')}`, 'null killed null true');
t('rework: a usage limit that lifted before the worker was killed is a kill, as the pass reads it',
  JSON.stringify(kwRow('K-2').rework_starts.map((s) => [s.cause, s.class, s.cost])), '[["killed","runner or resource",1]]');
t('rework: a handoff printed in the final result text is read as harvest reads it, so the next session is not rework',
  `${kwRow('K-3').rework_share} ${JSON.stringify(kwRow('K-3').rework_starts)}`, '0 []');

// CX-1's two Codex rounds failed, CX-2's Codex fix-up failed after a Claude round, CX-3's failed on a model
// with no known price, and CX-4's left a patch, so no result event. A failed round's result names no cost.
const CX = join(T, 'rework-codex');
const cxQ = join(CX, 'queue.json');
for (const d of ['logs', 'workers', 'triage']) mkdirSync(join(CX, d), { recursive: true });
const cxLog = (name, ...lines) => { const p = join(CX, 'logs', name); writeFileSync(p, `${lines.join('\n')}\n`); utimesSync(p, NOW / 1000, NOW / 1000); };
const cxUsed = (usd) => JSON.stringify({ type: 'desk_codex_usage', model: 'gpt-6.1-sol', tokens: null, usd, why: usd == null ? 'no API price is known' : null });
const cxFailed = JSON.stringify({ type: 'result', subtype: 'codex_failed', is_error: true, result: 'codex build failed' });
cxLog('CX-1.log.round1', spawnAt(0), cxUsed(0.5), cxFailed);
cxLog('CX-1.log', pre(1, 0.1), spawnAt(1, '0', 'y'), cxUsed(0.25), cxFailed);
cxLog('CX-2.log.round1', spawnAt(0), init('cx2'), result(2, 10, 1), say('AUTOPILOT_DONE: pr=1 jira=Done'));
cxLog('CX-2.log', spawnAt(2, 'task', 'y'), cxUsed(0.5), cxFailed);
cxLog('CX-3.log.round1', spawnAt(0), init('cx3'), result(2, 10, 1), say('AUTOPILOT_DONE: pr=1 jira=Done'));
cxLog('CX-3.log', spawnAt(2, 'task', 'y'), cxUsed(null), cxFailed);
cxLog('CX-4.log', spawnAt(0), cxUsed(0.75), say('AUTOPILOT_PARK: a Codex patch to publish'));
writeFileSync(cxQ, JSON.stringify({ tickets: Object.fromEntries(['CX-1', 'CX-2', 'CX-3', 'CX-4'].map((k) => [k, { key: k, added_at: at(-1), merged_at: at(5), branch: `feat/${k}` }])) }));
const cx = perTicket({ slug: 'o__r', batches: [{ name: 'CX', queue: cxQ, state: CX }], since: SINCE, until: NOW, ci: false });
const cxRow = (k) => { const r = cx.rows.find((x) => x.key === k); return [+r.cost.toFixed(2), r.cost_complete, +r.rework_cost.toFixed(2), r.rework_share == null ? null : +r.rework_share.toFixed(2)]; };
t('rework: two failed Codex rounds cost their sum, and the rework is the second\'s', JSON.stringify(cxRow('CX-1')), '[0.85,true,0.35,0.41]');
t('rework: a failed Codex fix-up\'s dollars are in the row\'s cost its share divides by', JSON.stringify(cxRow('CX-2')), '[2.5,true,0.5,0.2]');
t('rework: a Codex round with no known price leaves the cost incomplete and the share unknown', `${JSON.stringify(cxRow('CX-3'))} ${cx.rework.unknown.includes('CX-3')}`, '[2,false,0,null] true');
t('rework: a Codex round that left a patch keeps its dollars, its row incomplete', JSON.stringify(cxRow('CX-4')), '[0.75,false,0,0]');
const cxBatches = [{ name: 'CX', queue: cxQ, state: CX }];
const cxSpend = windowSpend({ slug: 'o__r', batches: cxBatches, since: SINCE, now: NOW, tokenLog: base.tokenLog });
const cxFig = batchFigures({ queue: cxQ, state: CX, slug: 'o__r', since: SINCE, spend: cxSpend.of(cxBatches[0]) });
has('the report\'s token log line carries the same Codex dollars, and the run with no known cost', report({ ...base, batches: cxBatches, ci: false }),
  /token log, .* · \$6\.10 notional, over 7 round\(s\), 1 with no result line not counted, except the cost of 1 Codex run\(s\), 1 Codex round\(s\) with no known cost$/);
has('and so does its spend line', report({ ...base, batches: cxBatches, ci: false }),
  /spent in the window: .* · \$6\.10 API-equivalent \(1 run\(s\) with no result event not counted, except the cost of 1 Codex run\(s\)\) \(1 Codex run\(s\) with no known cost\)$/);
t('a ticket with a Codex round of no known cost has no notional in the top tickets, never a part sum',
  JSON.stringify(tokensView({ rounds: [], repo: 'o__r', days: 7, now: NOW, statesOf: () => [CX] }).top.map((x) => [x.ticket, x.usd == null ? null : +x.usd.toFixed(2)]).sort()),
  '[["CX-1",0.85],["CX-2",2.5],["CX-3",null],["CX-4",null]]');
t('the batch\'s spend and its fully recorded tickets read a Codex run\'s dollars the same way', JSON.stringify([+cxFig.cost.toFixed(2), +cxFig.accCost.toFixed(2), cxFig.accKnown, cxFig.unpriced]), '[6.1,3.35,2,1]');

// ---- DS-1551: a ticket's Stage 7 work, and the later starts that wrote its text again.
// S-1 ran Stage 7 once. S-2's Stage 7 was resumed, then handed off and carried on; then one fix round
// edited the PR body and commented, one edited only a label and had an edit refused, and one ran Stage 7.
// S-3's Stage 7 left no result event, S-4 has none, and S-5 wrote its PR with no Stage 7 session.
const S7 = join(T, 'stage7');
const s7Q = join(S7, 'queue.json');
for (const d of ['logs', 'workers', 'triage']) mkdirSync(join(S7, d), { recursive: true });
const s7Log = (name, ...lines) => writeFileSync(join(S7, 'logs', name), `${lines.join('\n')}\n`);
const start7 = (h, stage, model) => JSON.stringify({ type: 'desk_spawn', session: 'x', stage, model, effort: 'high', at: at(h) });
const ranCmd = (id, command, ok = true) => [use(id, 'Bash', { command }), JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: !ok, content: ok ? 'ok' : 'Exit code 1' }] } })];
s7Log('S-1.log.round1', start7(0, '0', 'opus'), init('s1'), result(5, 10, 1), say('AUTOPILOT_HANDOFF: 7'));
s7Log('S-1.log', pre(1, 0.25), start7(1, '7', 'sonnet'), init('s1b'), ...ranCmd('a', 'gh pr edit 4 --body-file /tmp/b.md'), result(1, 10, 1), say('AUTOPILOT_DONE: pr=1 jira=Done'));
s7Log('S-2.log.round1', start7(0, '0', 'opus'), init('s2'), result(5, 10, 1), say('AUTOPILOT_HANDOFF: 7'));
s7Log('S-2.log.round2', start7(1, '7', 'sonnet'), init('s2b'), result(1, 10, 1), start7(2, 'resume', 'sonnet'), init('s2b'), result(1.5, 10, 1), say('AUTOPILOT_HANDOFF: 7'));
s7Log('S-2.log.round3', start7(3, '7', 'sonnet'), init('s2c'), result(2, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
s7Log('S-2.log.round4', start7(4, 'task', 'opus'), init('s2d'), ...ranCmd('b', 'gh pr edit 2 --body-file /tmp/b.md'), ...ranCmd('c', 'desk-jira comment S-2 --file /tmp/c.md'), result(3, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
s7Log('S-2.log.round5', start7(5, 'task', 'opus'), init('s2e'), ...ranCmd('d', 'gh pr edit 2 --add-label ready'), ...ranCmd('e', 'gh pr edit 2 --title x', false), result(3, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
s7Log('S-2.log', start7(6, 'task', 'opus'), init('s2f'), say('AUTOPILOT_STAGE: 7/9 PR'), result(3, 10, 1), say('AUTOPILOT_DONE: pr=2 jira=In Review'));
s7Log('S-3.log', start7(0, '7', null), init('s3'), say('AUTOPILOT_STAGE: 7/9 PR'));
s7Log('S-4.log', start7(0, '0', 'opus'), init('s4'), result(1, 10, 1));
s7Log('S-5.log.round1', start7(0, '0', 'opus'), init('s5'), ...ranCmd('f', 'gh pr edit 5 --title y'), result(1, 10, 1), say('AUTOPILOT_DONE: pr=5 jira=In Review'));
s7Log('S-5.log', start7(1, 'task', 'opus'), init('s5b'), ...ranCmd('g', 'gh pr edit 5 --title z'), result(1, 10, 1));
writeFileSync(s7Q, JSON.stringify({ tickets: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`S-${n}`, { key: `S-${n}`, added_at: at(-1), branch: `feat/S-${n}` }])) }));
const s7 = perTicket({ slug: 'o__r', batches: [{ name: 'S7', queue: s7Q, state: S7 }], since: SINCE, until: NOW, ci: false });
const s7Of = (k) => { const r = s7.rows.find((x) => x.key === k); return JSON.stringify([r.stage7_starts, r.stage7_cost, r.stage7_models, r.text_redos]); };
t('DS-1551 AC3: a ticket\'s Stage 7 cost is its Stage 7 start\'s, its preflight included, and writing the text once is no redo', s7Of('S-1'), '[1,1.25,["sonnet"],0]');
t('DS-1551 AC3: its resumes and carried-on starts are the same Stage 7; a start that rewrote the PR or ran Stage 7 again is one redo, and a label or a refused edit none', s7Of('S-2'), '[2,3.5,["sonnet","sonnet"],2]');
t('DS-1551 AC6: a Stage 7 start with no result has no known cost, and one whose line named no model says so', s7Of('S-3'), '[1,null,[null],0]');
t('DS-1551: a ticket with no Stage 7 start has no Stage 7 cost and no redo', `${s7Of('S-4')} ${s7Of('S-5')}`, '[0,null,[],0] [0,null,[],0]');

// ---- spawn-worker.sh appends the line for every start-------------------------------------
const spawn = readFileSync(join(ROOT, 'desk', 'bin', 'spawn-worker.sh'), 'utf8');
const from = spawn.indexOf('# The desk commit and levers this start runs on');
const to = spawn.indexOf('\ncd "$WT"', from);
if (from < 0 || to < 0) throw new Error('spawn-worker.sh has no recording step to run');
// Run spawn-worker.sh's own recording step, as it stands in the script, against a scratch state.
const S3 = join(T, 'state3');
mkdirSync(join(S3, 'workers'), { recursive: true });
const step = spawn.slice(from, to);
const spawnEnv = (extra) => {
  return { ...env(mixed), BIN: join(ROOT, 'desk', 'bin'), TICKET: 'W-9', SID: 'sid-9', STATE: S3, LOG: join(S3, 'W-9.log'), SYSTEM: 'héllo', PROMPT: 'abc', MODEL: 'opus', EFFORT: 'high', ...extra };
};
execFileSync('bash', ['-c', step], { env: spawnEnv({ START: '4b' }) });
execFileSync('bash', ['-c', step], { env: spawnEnv({ START: 'resume' }) });
execFileSync('bash', ['-c', step], { env: spawnEnv({ START: '0', BIN: join(T, 'no-bin') }) });
const written = readFileSync(join(S3, 'workers', 'W-9.runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const [w1, w2] = written;
t('AC8: a start writes one line per start, a failed record none and no error', written.length, 2);
t('AC8: the line names the ticket, session, stage and model', `${w1.ticket} ${w1.session} ${w1.stage} ${w1.model} ${w2.stage}`, 'W-9 sid-9 4b opus resume');
t('the line and the worker\'s log both record the effort', `${w1.effort} ${JSON.parse(readFileSync(join(S3, 'W-9.log'), 'utf8').split('\n')[0]).effort}`, 'high high');
t('AC8: the line records the levers on and the unknown ones', `${JSON.stringify(w1.levers)} ${JSON.stringify(w1.unknown_levers)}`, '["codex","effort","memory"] ["turbo"]');
t('AC8: the bytes handed over, counted in bytes', `${w1.system_bytes} ${w1.prompt_bytes}`, '6 3');
t('AC8: the record is read back by the report', spawnRecords(S3).length, 2);
t('AC1: spawn-worker\'s line carries the claude version and a hash per declared lever',
  `${'claude_version' in w1} ${JSON.stringify(Object.keys(w1.lever_fp ?? {}))}`, `true ${JSON.stringify(Object.keys(REGISTRY))}`);

// Time per accepted ticket reads the starts the per-ticket rows read: a record whose session left no
// worker log here is not the ticket's first start.
{
  const S3 = join(T, 'state-time');
  mkdirSync(join(S3, 'logs'), { recursive: true });
  mkdirSync(join(S3, 'workers'), { recursive: true });
  writeFileSync(join(S3, 'logs', 'C-1.log'), `${init('c1')}\n${result(1, 10, 10)}\n`);
  const HOUR = DAY_MS / 24;
  const startAt = (session, hoursAgo) => writeFileSync(join(S3, 'workers', 'C-1.runs.jsonl'),
    `${spawnLine({ ticket: 'C-1', session, now: new Date(NOW - hoursAgo * HOUR), installed: null, levers: { on: [], unknown: [] }, claude: null, fingerprints: { fp: {}, missing: [] } })}\n`, { flag: 'a' });
  startAt('ghost', 20);
  startAt('c1', 10);
  const q3 = join(S3, 'queue.json');
  writeFileSync(q3, JSON.stringify({ tickets: { 'C-1': { key: 'C-1', state: 'done', added_at: iso(30 * HOUR), merged_at: iso(2 * HOUR) } } }));
  const since = NOW - 7 * DAY_MS;
  const rowHours = ticketRows({ queue: q3, state: S3, slug: 'o__r', since }).rows.map((r) => (Date.parse(r.merged_at) - Date.parse(r.start_records[0].at)) / HOUR);
  t('time per ticket: the baseline reads the session-matched starts the rows read, as the rows do',
    `${batchFigures({ queue: q3, state: S3, slug: 'o__r', since, spend: noSpend }).accHours.map((h) => h.toFixed(2))} ${rowHours.map((h) => h.toFixed(2))}`, '8.00 8.00');
}

// ---- DS-1634: the model each start's session named, beside the one its worker-model arm assigned ----
{
  const { about, ...cases } = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'worker-model-starts.json'), 'utf8'));
  const WM = join(T, 'worker-model-state');
  for (const d of ['logs', 'workers']) mkdirSync(join(WM, d), { recursive: true });
  // Each start as the log holds it: its desk_spawn line, then the init events its session printed.
  const put = (key, arm, starts) => {
    writeFileSync(join(WM, 'logs', `${key}.log`), starts.map((s) => [{ type: 'desk_spawn', session: s.record.session, stage: s.record.stage, model: s.record.model, effort: s.record.effort, at: s.record.at }, ...(s.inits ?? [s.init])]
      .map((d) => `${JSON.stringify(d)}\n`).join('') + `${result(1, 10, 1)}\n`).join(''));
    writeFileSync(join(WM, 'workers', `${key}.runs.jsonl`), starts.map((s) => `${JSON.stringify({ ticket: key, ...s.record })}\n`).join(''));
    const set = arm === 'config' ? [] : ['worker-model'];
    return [key, { key, state: 'done', added_at: iso(2 * DAY_MS), merged_at: iso(DAY_MS), levers: { set, arms: { 'worker-model': arm }, trial_ids: { 'worker-model': 'o__r/worker-model/initial' }, values: { 'worker-model': arm }, fp: {} } }];
  };
  const { starts: [fellBack] } = cases.fallback;
  const queued = [...Object.entries(cases).map(([k, c]) => put(`WM-${k}`, c.arm, c.starts)),
    // Off its pin for more than the worker model: its finder fell back too, or it ran on the repo's subscription.
    put('WM-finder', 'sonnet', [{ ...fellBack, record: { ...fellBack.record, finder_fallback: 'haiku' } }]),
    // A Codex build prints no init event.
    put('WM-codex', 'config', [{ record: { ...cases.baseline.starts[0].record, runner: 'codex', model_fallback: 'default' }, inits: [] }]),
    // One start whose session printed its init event again and again, on each arm's outcome.
    ...['proven', 'fallback'].map((k) => put(`WM-${k}-again`, 'sonnet', cases[k].starts.map((s) => ({ ...s, inits: [s.init, s.init, s.init] })))),
    // A Fable try resumed, the resume dead before its init event.
    put('WM-dead-resume', 'sonnet', [cases.escalated.starts[1], { record: { ...cases.escalated.starts[1].record, stage: 'resume', escalate: undefined }, inits: [] }]),
    // Stage 7 on the text model where it is the arm's own model too, and where the arm chose the model.
    ...[['text', true], ['own', false]].map(([k, text_step]) => put(`WM-stage7-${k}`, 'sonnet', [{ ...cases.proven.starts[0], record: { ...cases.proven.starts[0].record, stage: '7', text_step } }])),
    put('WM-stage7-baseline', 'config', [{ ...cases.baseline.starts[0], record: { ...cases.baseline.starts[0].record, stage: '7', model: 'haiku', text_step: true } }]),
    // One session started twice: each start keeps the model its own init event named.
    put('WM-resumed', 'sonnet', [...cases.proven.starts, { record: { ...cases.proven.starts[0].record, stage: 'resume' }, init: { ...cases.proven.starts[0].init, model: 'claude-opus-5-5' } }])];
  const q = join(WM, 'queue.json');
  writeFileSync(q, JSON.stringify({ tickets: Object.fromEntries(queued) }));
  const rows = ticketRows({ queue: q, state: WM, slug: 'o__r', since: NOW - 7 * DAY_MS }).rows;
  const row = (k) => rows.find((r) => r.key === `WM-${k}`);
  const models = (k) => row(k).start_records.map((s) => [s.launched_model ?? null, s.assigned_model ?? null].join(' on ')).join('; ');
  t('DS-1634 AC1 a start record holds the model its session named beside the one its arm assigned', models('proven'), 'claude-sonnet-5-5 on sonnet');
  t('DS-1634 AC1 and an endpoint arm\'s, named by its session without the provider', models('endpoint'), 'kimi-k3.1-pro on opencode-go/kimi-k3.1-pro');
  t('DS-1634 AC1 a start that fell back holds the model it ran on, not the one it was asked for', models('fallback'), 'claude-opus-5-5 on sonnet');
  t('DS-1634 AC1 a start whose session named no model holds none', `${'launched_model' in row('unproven').start_records[0]} ${row('unproven').start_records[0].assigned_model}`, 'false sonnet');
  t('DS-1633 AC3 AC4 a start record names the effort and model its spawn line launched it with, beside the model its session named',
    ['proven', 'fallback'].map((k) => row(k).start_records.map((s) => `${s.effort} ${s.model} ${s.launched_model}`)).join('; '), 'high sonnet claude-sonnet-5-5; high default claude-opus-5-5');
  t('DS-1634 AC1 a session started twice gives each start its own model', models('resumed'),'claude-sonnet-5-5 on sonnet; claude-opus-5-5 on sonnet');
  t('DS-1634 an escalated try names the step that chose its model, and no assigned one', `${row('escalated').start_records[1].other_model_step} ${'assigned_model' in row('escalated').start_records[1]}`, 'escalation false');
  t('DS-1634 AC4 a ticket off its pin for a worker model that could not start alone says so', `${row('fallback').pin_mismatch} ${row('fallback').worker_fallback_only}`, 'true true');
  t('DS-1634 AC4 nor does a clean rebuild that fell back again take it out of its arm', `${row('clean').worker_fallback_only} ${row('clean').start_records.map((s) => !!s.worker_fallback)}`, 'true true,true');
  t('DS-1634 a session that printed its init event three times is one start', ['proven-again', 'fallback-again'].map((k) => `${row(k).starts} ${models(k)}`).join('; '), '1 claude-sonnet-5-5 on sonnet; 1 claude-opus-5-5 on sonnet');
  t('DS-1634 a resume with no init event is a start of its own, naming no model, on the step its session started on',
    row('dead-resume').start_records.map((s) => `${s.launched_model ?? null} ${s.other_model_step}`).join('; '), 'claude-fable-5-2 escalation; null escalation');
  t('DS-1634 a Stage 7 start is the text model\'s where its record says so, whichever model that is', ['stage7-text', 'stage7-own', 'stage7-baseline'].map((k) => row(k).start_records[0].other_model_step ?? 'arm').join(' '), 'stage7-text-model arm stage7-text-model');
  t('DS-1634 AC4 one off its pin for anything else does not',['finder', 'codex', 'proven'].map((k) => `${row(k).pin_mismatch} ${!!row(k).worker_fallback_only}`).join(', '), 'true false, true false, false false');
  t('DS-1633 a ticket off its pin only for a model fallback says so, for the effort lever to keep, and one off it for a finder fallback does not',
    ['fallback', 'finder', 'proven'].map((k) => `${row(k).pin_mismatch} ${!!row(k).model_fallback_only}`).join(', '), 'true true, true false, false false');
}

// ---- DS-1866: each host's worker policy and native CLI eligibility ----------------------------------------
{
  const { hostEvidence, checkEligibility, recheck, readRights, rightsFile, historyFile, codexCliFile, POLICY_FILES, POLICY_FLAGS } = await import('../desk/bin/host-eligibility.mjs');
  const { hostname } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const H = join(T, 'hosts');
  const dirOf = (...p) => { const d = join(H, ...p); mkdirSync(d, { recursive: true }); return d; };
  // A release's policy files; one rolled back past a policy file lacks it.
  const release = (name, v, skip = []) => { const d = dirOf(name); for (const f of POLICY_FILES) if (!skip.includes(f)) writeFileSync(join(d, f), `${f} ${v}\n`); return d; };
  const login = dirOf('claude-login');
  writeFileSync(join(login, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'worker@example.test' } }));
  const keyed = dirOf('codex-key');
  writeFileSync(join(keyed, 'auth.json'), JSON.stringify({ auth_mode: 'apikey' }));
  const signedOut = dirOf('signed-out');
  // A fake CLI: its help lists the policy's flags less `drop`, its version `version`.
  const cli = (drop = [], version = '2.1.0 (Claude Code)') => (name, args) => (args.includes('--help')
    ? POLICY_FLAGS[name].filter((f) => !drop.includes(f)).map((f) => `  ${f} <value>`).join('\n') : version);
  const DOC = 'https://example.test/terms#unattended';
  const ledger = [{ at: iso(30 * DAY_MS), kind: 'grant', runner: 'claude', sign_in: 'subscription', source: DOC, expires_at: iso(-365 * DAY_MS) }];
  const claudeHost = (o = {}) => hostEvidence({ runner: 'claude', model: 'default', env: { CLAUDE_CONFIG_DIR: login }, run: cli(), dir: release('release-a', 'a'), rights: ledger, now: NOW, name: 'm5-pro', ...o });
  const a = claudeHost();
  const b = hostEvidence({ runner: 'codex', model: 'gpt-6.1-sol', env: { AUTOPILOT_CODEX_HOME: keyed }, run: cli(['--no-subagents'], null), dir: release('release-b', 'b'), rights: ledger, now: NOW, name: 'm4-pro' });
  t('DS-1866 a host record names its host, policy revision, CLI, sign-in, model selection and dated rights',
    JSON.stringify([a.name, /^[0-9a-f]{16}$/.test(a.policy_revision), a.cli, a.cli_version, a.flags_missing, a.sign_in, a.model_selection, a.rights.status, a.rights.since, a.rights.source, a.unverified]),
    JSON.stringify(['m5-pro', true, 'claude', '2.1.0 (Claude Code)', [], 'subscription', 'fixed', 'granted', iso(30 * DAY_MS), DOC, []]));
  t('DS-1866 what a host could not read is unverified, never a guess', JSON.stringify([b.cli_version, b.flags_missing, b.sign_in, b.rights.status, b.unverified]),
    JSON.stringify([null, ['--no-subagents'], 'api_key', 'absent', ['cli_version', 'rights']]));

  // AC1: two hosts on different releases, in the report.
  const HS = join(T, 'host-state');
  mkdirSync(join(HS, 'logs'), { recursive: true });
  mkdirSync(join(HS, 'workers'), { recursive: true });
  const hq = join(HS, 'queue.json');
  writeFileSync(hq, JSON.stringify({ tickets: { 'H-1': { key: 'H-1', state: 'running', added_at: iso(DAY_MS) }, 'H-2': { key: 'H-2', state: 'running', added_at: iso(DAY_MS) } } }));
  for (const [key, sid, commit, host] of [['H-1', 'h1', 'aaaa1111bbbb2222', a], ['H-2', 'h2', 'cccc3333dddd4444', b]]) {
    writeFileSync(join(HS, 'logs', `${key}.log`), `${init(sid)}\n${result(1, 10, 10)}\n`);
    writeFileSync(join(HS, 'workers', `${key}.runs.jsonl`), `${spawnLine({ ticket: key, session: sid, now: new Date(NOW - 3_600_000), installed: { commit }, levers: { on: [], unknown: [] }, claude: null, host })}\n`);
  }
  const hostReport = (rights) => report({ ...base, batches: [{ name: 'H', queue: hq, state: HS }], ci: false, rights });
  const lineOf = (lines, name) => lines.find((l) => l.startsWith(`  ${name}: `)) ?? '';
  const hr = hostReport(ledger);
  console.log(hr.slice(hr.findIndex((l) => l.startsWith('hosts'))).map((l) => `      | ${l}`).join('\n'));
  t('DS-1866 AC1 the two hosts are on different policy revisions', a.policy_revision !== b.policy_revision, true);
  t('DS-1866 AC1 each host shows its own policy revision and release', [['m5-pro', a, 'aaaa1111bbbb'], ['m4-pro', b, 'cccc3333dddd']].every(([n, h, c]) => lineOf(hr, n).includes(`worker policy ${h.policy_revision} on desk ${c},`)), true);
  t('DS-1866 AC1 and its own unverified fields', `${/unverified: none;/.test(lineOf(hr, 'm5-pro'))} ${/unverified: cli_version, rights;/.test(lineOf(hr, 'm4-pro'))}`, 'true true');
  t('DS-1866 AC1 a host whose evidence passes is eligible now, the other held with its reasons',
    `${/now eligible$/.test(lineOf(hr, 'm5-pro'))} ${/now held \(terms_missing, auth_invalid, flags_unsupported\)$/.test(lineOf(hr, 'm4-pro'))}`, 'true true');
  const hrows = ticketRows({ queue: hq, state: HS, slug: 'o__r', since: NOW - 7 * DAY_MS }).rows;
  t('DS-1866 each per-ticket start names its host and policy revision', JSON.stringify(hrows.map((r) => [r.key, r.start_records[0].host, r.start_records[0].policy_revision])),
    JSON.stringify([['H-1', 'm5-pro', a.policy_revision], ['H-2', 'm4-pro', b.policy_revision]]));
  has('DS-1866 a report with no host recorded says so', report({ ...base, ci: false, rights: [] }), /^hosts: not recorded \(no start recorded its host\)$/);

  // AC2: each failing piece of evidence holds the route, with no probe and no other route.
  const signedOutHost = claudeHost({ env: { CLAUDE_CONFIG_DIR: signedOut } });
  const flagless = [claudeHost({ run: cli(['--strict-mcp-config']) }), claudeHost({ run: () => null })];
  const mutable = ['claude-fable-5-2', 'sonnet[1m]', 'opencode-go/fable-x'].map((m) => claudeHost({ model: m }));
  const held =(h, rights = ledger) => checkEligibility(h, { rights, now: NOW }).held.join(',');
  t('DS-1866 AC2 the passing host is eligible', JSON.stringify(checkEligibility(a, { rights: ledger, now: NOW })),
    JSON.stringify({ eligible: true, held: [], rights: a.rights, unverified: [] }));
  t('DS-1866 AC2 missing terms hold the route', held(a, []), 'terms_missing');
  t('DS-1866 AC2 expired terms hold it', held(a, [{ ...ledger[0], expires_at: iso(DAY_MS) }]), 'terms_expired');
  t('DS-1866 AC2 a login with no sign-in is invalid auth, as is a Codex key billed per call',
    `${held(signedOutHost)} | ${held(b)}`, 'terms_missing,auth_invalid | terms_missing,auth_invalid,flags_unsupported');
  t('DS-1866 AC2 a CLI lacking a policy flag, or whose help cannot be read, holds it', flagless.map((h) => held(h)).join(' | '), 'flags_unsupported | flags_unsupported');
  t('DS-1866 AC2 a model the CLI could choose holds it, Fable never fixed', mutable.map((h) => held(h)).join(' '), 'model_mutable model_mutable model_mutable');
  // The check runs where a stub claude and codex on PATH record every call; reading evidence is the control.
  const stubs = dirOf('stub-bin');
  const marker = join(H, 'stub-calls');
  for (const c of ['claude', 'codex']) writeFileSync(join(stubs, c), `#!/bin/sh\necho "${c} $*" >> '${marker}'\n`, { mode: 0o755 });
  const inChild = (code, arg = '') => spawnSync(process.execPath, ['--input-type=module', '-e', `import * as M from 'file://${join(ROOT, 'desk', 'bin', 'host-eligibility.mjs')}'; ${code}`, arg],
    { encoding: 'utf8', env: { ...env(noRow), PATH: stubs, DESK_HOME: join(T, 'stub-desk') } });
  const probes = () => (existsSync(marker) ? readFileSync(marker, 'utf8').trim().split('\n').length : 0);
  const quiet = inChild('console.log(JSON.stringify(M.checkEligibility(JSON.parse(process.argv[1]), { rights: [], now: 0 })))', JSON.stringify(a));
  const checked = probes();
  inChild("M.hostEvidence({ runner: 'claude', rights: [] })");
  t('DS-1866 AC2 the check calls no CLI and no probe, where a stub CLI records any', `${JSON.parse(quiet.stdout).held.join(',')} ${checked} ${probes() > 0}`, 'terms_missing 0 true');
  t('DS-1866 AC2 a held route is given no other route to run on, paid or not', JSON.stringify(Object.keys(checkEligibility(b, { rights: ledger, now: NOW }))), '["eligible","held","rights","unverified"]');

  // Rollback: a release that lacks a policy file has no revision, and its work stays held.
  const rolled = claudeHost({ dir: release('release-old', 'old', ['native-worker-config.py']) });
  t('DS-1866 a rolled-back release missing a policy file has no revision, unverified, and is held',
    JSON.stringify([rolled.policy_revision, rolled.policy_missing, rolled.unverified, held(rolled)]), JSON.stringify([null, ['native-worker-config.py'], ['policy_revision'], 'policy_unverified']));

  // AC3: a documented revocation withdraws eligibility on recheck; the history and the start record stay.
  const REVOKED = 'https://example.test/terms/2026-12#revocation';
  const revoked = [...ledger, { at: iso(60_000), kind: 'revoke', runner: 'claude', sign_in: 'subscription', source: REVOKED }];
  const hist = join(H, 'm5-pro.eligibility.jsonl');
  const first = recheck(a, { rights: revoked, now: NOW - DAY_MS, file: hist });
  const after = recheck(a, { rights: revoked, now: NOW, file: hist });
  t('DS-1866 AC3 a recheck before the revocation is eligible, after it withdrawn', `${first.eligible} ${after.eligible} ${after.held} ${after.rights.source}`, `true false terms_revoked ${REVOKED}`);
  const rows = readFileSync(hist, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  t('DS-1866 AC3 the eligibility history keeps both rechecks, each dated, with the policy it judged',
    JSON.stringify(rows.map((r) => [r.at, r.host, r.policy_revision, r.eligible, r.rights.status])),
    JSON.stringify([[iso(DAY_MS), 'm5-pro', a.policy_revision, true, 'granted'], [iso(0), 'm5-pro', a.policy_revision, false, 'revoked']]));
  t('DS-1866 AC3 the start\'s own record still shows the rights it started on', JSON.parse(readFileSync(join(HS, 'workers', 'H-1.runs.jsonl'), 'utf8')).host.rights.status, 'granted');
  t('DS-1866 AC3 the report reads the revocation: the host is held now', /now held \(terms_revoked\)$/.test(lineOf(hostReport(revoked), 'm5-pro')), true);

  // The CLI: the ledger only grows, and a recheck with no CLI to read is held and recorded.
  const DH = join(T, 'host-desk-home');
  const HBIN = join(ROOT, 'desk', 'bin', 'host-eligibility.mjs');
  const cliEnv = { ...env(noRow), DESK_HOME: DH, PATH: join(T, 'no-bin'), CLAUDE_CONFIG_DIR: login };
  const run = (...args) => spawnSync(process.execPath, [HBIN, ...args], { encoding: 'utf8', env: cliEnv });
  const granted = run('rights', 'grant', '--runner', 'claude', '--sign-in', 'subscription', '--source', DOC, '--expires', iso(-30 * DAY_MS));
  const pulled = run('rights', 'revoke', '--runner', 'claude', '--sign-in', 'subscription', '--source', REVOKED);
  t('DS-1866 AC3 the rights command appends each grant and revocation, never rewriting one',
    `${granted.status} ${pulled.status} ${readRights(rightsFile(DH)).map((r) => `${r.kind}:${r.source}`).join(' ')}`, `0 0 grant:${DOC} revoke:${REVOKED}`);
  t('DS-1866 the rights command refuses a grant with no source', run('rights', 'grant', '--runner', 'claude', '--sign-in', 'subscription').status, 2);
  // A Codex start records its own login's sign-in; with none named, ~/.codex (here on ChatGPT) is not read in its place.
  const codexHome = dirOf('home-chatgpt', '.codex');
  writeFileSync(join(codexHome, 'auth.json'), JSON.stringify({ auth_mode: 'chatgpt' }));
  const codexStart = (...extra) => JSON.parse(spawnSync(process.execPath, [join(ROOT, 'desk', 'bin', 'phase0-report.mjs'), 'spawn-line', '--ticket', 'H-3', '--session', 'h3', '--runner', 'codex', ...extra],
    { encoding: 'utf8', env: { ...env(noRow), HOME: join(H, 'home-chatgpt'), PATH: join(T, 'no-bin'), DESK_HOME: DH } }).stdout).host.sign_in;
  t('DS-1866 a Codex start records its own login\'s sign-in, never the default ~/.codex', `${codexStart('--codex-home', keyed)} ${codexStart()}`, 'api_key null');
  // DS-1935 AC1: a recheck of a codex CLI lacking a flag records it held, with its version and the flag.
  const oldBin = dirOf('old-codex');
  writeFileSync(join(oldBin, 'codex'), `#!/bin/sh\n[ "$1" = --version ] && echo "codex-cli 0.150.1" && exit 0\necho "Usage: codex exec"\necho "${POLICY_FLAGS.codex.filter((f) => f !== '--no-subagents').join(' ')}"\n`, { mode: 0o755 });
  const oldHome = join(H, 'old-desk');
  const old = spawnSync(process.execPath, [HBIN, 'recheck', '--runner', 'codex', '--codex-home', keyed], { encoding: 'utf8', env: { ...cliEnv, DESK_HOME: oldHome, PATH: `${oldBin}:/usr/bin:/bin` } });
  const oldRow = JSON.parse(readFileSync(historyFile(hostname(), oldHome), 'utf8'));
  const oldCli = JSON.parse(readFileSync(codexCliFile(hostname(), oldHome), 'utf8'));
  t('DS-1935 AC1 a recheck marks native codex held on the host, naming the CLI version and the flag it lacks',
    JSON.stringify([old.status, oldRow.held.includes('flags_unsupported'), oldRow.cli_version, oldRow.flags_missing, oldCli.cli_version, oldCli.flags_missing]),
    JSON.stringify([1, true, 'codex-cli 0.150.1', ['--no-subagents'], 'codex-cli 0.150.1', ['--no-subagents']]));
  const re = run('recheck');
  t('DS-1866 AC2 a recheck with no CLI to read is held, exit 1, and recorded', `${re.status} ${JSON.parse(re.stdout).held.join(',')} ${readFileSync(historyFile(hostname(), DH), 'utf8').trim().split('\n').length}`,
    '1 terms_revoked,flags_unsupported 1');
}

if (fails) { console.log(`\n${fails} failure(s)`); process.exit(1); }
console.log('\nall passed');
