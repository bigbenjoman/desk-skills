// suite: light reviewers (the simplicity and tests reviewers on Sonnet: which a round moves, and what ends it)
// layer: L2
// covers: desk/bin/light-reviewers.mjs desk/bin/light-seats.mjs desk/bin/levers.mjs desk/bin/levers-trips.mjs desk/bin/findings.mjs
// `levers.mjs` and `desk-env light-seats` run as subprocesses on a scratch HOME, config and git repo.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const T = scratch('light-reviewers-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const HOME = join(T, 'home'), REPO = join(T, 'repo'), CONFIG = join(T, 'config'), SKILLS = join(T, 'skills');
Object.assign(process.env, { HOME, DESK_CONFIG_ROOT: CONFIG, DESK_HOME: join(T, 'deskhome'), DESK_MACHINE: join(T, 'none.md'), DESK_SKILLS_DIR: SKILLS, DESK_REPO_OVERRIDE: 'acme/widgets', GIT_CONFIG_NOSYSTEM: '1' });
const SLUG = 'acme__widgets';
const STATE = join(HOME, '.desk-autopilot', SLUG);
for (const d of [REPO, join(HOME, '.claude', 'agents'), join(SKILLS, 'desk-kiss'), join(CONFIG, 'repos', SLUG), join(STATE, 'workers'), join(STATE, 'logs')]) mkdirSync(d, { recursive: true });
spawnSync('git', ['-C', REPO, 'init', '-q', '-b', 'main']);
const levers = (row) => writeFileSync(join(CONFIG, 'repos', SLUG, 'config.md'), `# desk config

## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 3b. Cost and autonomy
| Field | Recommended | Your setting |
|---|---|---|
| Phase 0 levers | \`none\` | ${row} |
| Worker location | \`local\` | \`local\` |
`);
const LIGHT_ROW = '`auto` `trial:finder-model=sonnet-light`';
levers(LIGHT_ROW);
const agent = (name, body) => writeFileSync(join(HOME, '.claude', 'agents', `${name}.md`), `---\nname: ${name}\ndescription: a reviewer\nmodel: opus\n---\n${body}\n`);
agent('mira-playwright-expert', 'Review the tests.');
agent('ada-devils-advocate', 'Refute.');
writeFileSync(join(SKILLS, 'desk-kiss', 'SKILL.md'), '---\nname: desk-kiss\ndescription: smaller\n---\nAsk whether it should be smaller.\n');

const { lightRound, lightLines, lightRecord, BOTH_RATE } = await import('../desk/bin/light-reviewers.mjs');
const { seatVersion } = await import('../desk/bin/finder-eval.mjs');
const { buildAgents } = await import('../desk/bin/worker-agents.mjs');
const { read } = await import('../desk/bin/lever-log.mjs');
const { leverStatesIn } = await import('../desk/bin/levers-auto.mjs');
const { runTrips } = await import('../desk/bin/levers-trips.mjs');
const { LEVERS } = await import('../desk/bin/desk-env.mjs');
const { recordFindings, findingsPath, runsPath, readJsonl } = await import('../desk/bin/findings.mjs');

// ---- which reviewers a round moves
const PANEL = ['correctness', 'security', 'tests', 'requirements', 'simplicity', 'codex'];
const REFUTER = 'claude-opus-5-6';
const ev = (kind, o = {}) => ({ kind, lever: 'finder-model', value: 'sonnet-light', ...o });
const passed = (reviewer, o = {}) => ev('replay', { reviewer, passed: true, instructions: `${reviewer} v1`, effort: 'medium', refuter: REFUTER, ...o });
const LOG = [passed('simplicity'), passed('tests'), ev('approval')];
const LIVE = { instructions: { simplicity: 'simplicity v1', tests: 'tests v1' }, effort: 'medium', refuter: 'opus' };
const keys = Array.from({ length: 2000 }, (_, i) => `${i.toString(16).padStart(40, '0')}:1`);
const pick = (o = {}) => lightRound({ events: LOG, panel: PANEL, key: '', live: LIVE, ...o });
const single = keys.find((key) => pick({ key }).sonnet.length), twice = keys.find((key) => pick({ key }).both.length);
const moved = (o) => { const r = pick({ key: single, ...o }); return [r.sonnet, r.usual.map((u) => `${u.role}: ${u.why}`)]; };

t('AC1 both passed and match their replay: both run on Sonnet', moved(), [['simplicity', 'tests'], []]);
t('AC1 a reviewer that is not routed does not run', moved({ panel: ['correctness', 'simplicity'] }), [['simplicity'], []]);
t('AC1 one whose instructions changed keeps its usual model, and the other moves', moved({ live: { ...LIVE, instructions: { ...LIVE.instructions, tests: 'tests v2' } } }), [['simplicity'], ['tests: instructions here tests v2, tests v1 in its replay']]);
t('AC1 another effort moves neither', moved({ live: { ...LIVE, effort: 'high' } })[0], []);
t('AC1 a refuter of another vendor moves neither, and says so', moved({ live: { ...LIVE, refuter: 'codex' }, panel: ['tests'] }), [[], [`tests: refuter here codex, ${REFUTER} in its replay`]]);
const CODEX_REFUTER = 'codex (gpt-6.1-sol at low)';
const byCodex = [passed('simplicity', { refuter: CODEX_REFUTER }), passed('tests', { refuter: CODEX_REFUTER }), ev('approval')];
t('DS-2085 AC3 a replay Codex refuted moves both in a round Codex refutes', moved({ events: byCodex, live: { ...LIVE, refuter: 'codex' } }), [['simplicity', 'tests'], []]);
t('DS-2085 AC3 at the replayed instructions and effort alone', [{ effort: 'high' }, { instructions: {} }].map((o) => moved({ events: byCodex, live: { ...LIVE, refuter: 'codex', ...o } })[0]), [[], []]);
t('DS-2085 it moves neither in a round Claude refutes, and says so', moved({ events: byCodex, panel: ['tests'] }), [[], [`tests: refuter here opus, ${CODEX_REFUTER} in its replay`]]);
t('AC1 a setup that could not be read moves neither', moved({ live: { instructions: {}, effort: null, refuter: null } })[0], []);
t('AC2 no other reviewer is ever moved or named', keys.slice(0, 200).every((key) => { const r = pick({ key }); return [...r.sonnet, ...r.both, ...r.usual.map((u) => u.role)].every((x) => ['simplicity', 'tests'].includes(x)); }), true);
t('AC3 a reviewer whose replay did not pass stays, the other moves', moved({ events: [passed('simplicity'), passed('tests', { passed: false }), ev('approval')] }), [['simplicity'], ['tests: its last replay did not pass']]);
t('AC3 a replay recorded after the approval needs another', moved({ events: [...LOG, passed('tests')] })[1], ["tests: its replay was recorded after Ben's approval, so it needs his approval again"]);
t('AC4 one round in five runs them on both models', [BOTH_RATE, Math.abs(keys.filter((key) => pick({ key }).both.length).length / keys.length - 0.2) < 0.03], [0.2, true]);
t('AC4 such a round runs every reviewer it moves twice, and none once', [pick({ key: twice }).both, pick({ key: twice }).sonnet], [['simplicity', 'tests'], []]);
t('AC4 the lines a worker reads, and the JSON its results file takes', lightLines(pick({ key: twice })), ['value: sonnet-light', 'sonnet: none', 'both: simplicity tests', 'usual: none', 'light: {"seats":["simplicity","tests"],"both":true}']);
t('AC6 a miss recorded since the approval moves neither', moved({ missed: 'K-1', panel: ['tests'] }), [[], ['tests: a Sonnet run missed a bug on K-1']]);
t('AC6 nor does one the pass has put in the lever log, until Ben approves again', [[], [ev('approval')]].map((more) => lightRecord([...LOG, { kind: 'trip', lever: 'finder-model', trip: 'sonnet-miss', ticket: 'K-1' }, ...more]).why === null), [false, true]);
t('AC7 another live review trial moves neither, and is named', moved({ others: ['codex'], panel: ['tests'] }), [[], ['tests: the codex trial is live, and only one review trial runs at a time']]);

// ---- recording the replay and the approval, then a worker's own command
const leversCli = (...args) => { const p = spawnSync('node', [join(BIN, 'levers.mjs'), ...args], { encoding: 'utf8' }); return [p.status, (p.stdout + p.stderr).trim()]; };
const { agents } = buildAgents({ home: HOME, wt: REPO });
const model = (seat, o = {}) => ({ seat, effort: 'medium', version: seatVersion(seat, agents), refuter: REFUTER, judged: 21, missed: [], passed: true, why: [], opus: { ran: 'claude-opus-5-6' }, sonnet: { ran: 'claude-sonnet-5-6' }, ...o });
const results = join(T, 'results.json');
const save = (data) => writeFileSync(results, JSON.stringify(data));

t('AC3 the trial does not start with nothing recorded, and says why', leversCli('decide', 'widgets', 'finder-model', 'trial'), [2, 'levers decide: sonnet-light is refused (simplicity: no replay is recorded; tests: no replay is recorded)']);
t('it is never set by hand', leversCli('decide', 'widgets', 'finder-model', 'sonnet-light')[0], 2);
t('AC3 an approval with no passed replay is refused', leversCli('approve', 'widgets', 'finder-model', 'sonnet-light')[0], 2);
save({ compare: '--compare-reading' });
t('a results file of another comparison is refused', leversCli('replay', 'widgets', results), [2, `levers replay: ${results} holds no --compare-models result for simplicity or tests`]);
save({ compare: '--compare-models', models: [model('simplicity', { passed: false, judged: 4, why: ['too few to judge'] }), model('mira-playwright-expert')] });
t('the replay is recorded for each reviewer', leversCli('replay', 'widgets', results)[0], 0);
t('with its instructions version, effort, refuter and result', read(SLUG).events.map((e) => [e.reviewer, e.passed, e.instructions === model(e.reviewer === 'tests' ? 'mira-playwright-expert' : 'simplicity').version, e.effort, e.refuter]),
  [['simplicity', false, true, 'medium', REFUTER], ['tests', true, true, 'medium', REFUTER]]);
t('Ben approves the reviewer that passed', leversCli('approve', 'widgets', 'finder-model', 'sonnet-light')[1].startsWith('levers approve: approved sonnet-light for tests with levers approve'), true);
levers('`auto` `trial:finder-model=sonnet-light` `trial:codex`');
t('AC7 the trial does not start beside another review trial, and names it', leversCli('decide', 'widgets', 'finder-model', 'trial'), [2, 'levers decide: sonnet-light is refused (the codex trial is live, and only one review trial runs at a time)']);
levers(LIGHT_ROW);
t('AC3 once both are recorded the trial starts', leversCli('decide', 'widgets', 'finder-model', 'trial')[0], 0);

const start = (key, effort = 'medium') => writeFileSync(join(STATE, 'workers', `${key}.runs.jsonl`), `${JSON.stringify({ at: new Date().toISOString(), ticket: key, session: 's', stage: '4b', effort })}\n`);
start('K-1'); start('K-2');
const seats = (ticket, { value = 'sonnet-light', refuter = 'claude', key = 'a'.repeat(40) } = {}) => {
  const p = spawnSync('node', [join(BIN, 'desk-env-cli.mjs'), 'light-seats', '--ticket', ticket, '--round', '1', '--panel', PANEL.join(','), '--key', key, '--refuter', refuter],
    { cwd: REPO, encoding: 'utf8', env: { ...process.env, DESK_LEVERS: 'finder-model', DESK_LEVER_VALUES: value ? `finder-model=${value}` : '' } });
  return p.status === 0 ? p.stdout.trim().split('\n') : [`exit ${p.status}`, p.stderr];
};
const once = Array.from({ length: 30 }, (_, i) => i.toString(16).padStart(40, '0')).find((k) => lightRound({ events: LOG, panel: ['tests'], key: `${k}:1`, live: LIVE }).sonnet.length);
t('AC1 desk-env light-seats moves the reviewer whose replay matches this worker', seats('K-1', { key: once }), ['value: sonnet-light', 'sonnet: tests', 'both: none', 'usual: simplicity (its last replay did not pass)', 'light: {"seats":["tests"],"both":false}']);
t('AC1 DS-2085 AC4 not where Codex refutes', seats('K-1', { key: once, refuter: 'codex' }).slice(1, 3), ['sonnet: none', 'both: none']);
t('AC2 a ticket on another value moves none by it', seats('K-1', { value: 'sonnet' }), ['value: sonnet (no reviewer moves by it here)']);
const whole = ['--ticket', 'K-1', '--round', '1', '--panel', 'tests', '--key', 'a', '--refuter', 'claude'];
t('a missing or unknown argument, a round that is no number, or an empty panel is refused',
  [['--round', '1'], [...whole, '--open', 'tests'], whole.with(3, 'one'), whole.with(5, ',')].map((args) => { const p = spawnSync('node', [join(BIN, 'desk-env-cli.mjs'), 'light-seats', ...args], { cwd: REPO, encoding: 'utf8' }); return [p.status, p.stderr.startsWith('usage: desk-env light-seats ')]; }), Array(4).fill([2, true]));

// ---- AC6: a bug only the Opus run confirmed
const HEAD = 'b'.repeat(40);
const said = (line) => `${JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: `AUTOPILOT_FINDINGS: ${JSON.stringify(line)}` }] } })}\n`;
const round = { round: 1, reviewer: 'self', head: HEAD, p0: 0, p1: 1, p2: 0, fixed: 1, carried: false, refuter_vendor: 'claude', seats: [{ role: 'tests-opus', surviving: 1, model: 'opus' }, { role: 'tests-sonnet', surviving: 0, model: 'sonnet' }],
  light: { seats: ['tests'], both: true, misses: [{ role: 'tests', id: 'O1', severity: 'P1', where: 'src/a.ts:12' }] } };
const log = join(STATE, 'logs', 'K-1.log');
const liveUsual = () => seats('K-2', { key: once }).find((l) => l.startsWith('usual:'));
writeFileSync(log, said({ ...round, light: { ...round.light, misses: [] } }));
t('AC6 a round of both runs with no miss stops nothing', liveUsual(), 'usual: simplicity (its last replay did not pass)');
writeFileSync(log, said(round));
t('AC6 while the worker that recorded the miss still runs, another ticket goes back to its usual models', liveUsual(), 'usual: simplicity (its last replay did not pass), tests (a Sonnet run missed a bug on K-1)');
recordFindings(STATE, 'K-1', log, 's');
rmSync(log);
const line = readJsonl(findingsPath(STATE, 'K-1'))[0];
t('AC1 AC6 the harvested round keeps each run\'s model and the miss', [line.seats.map((s) => [s.role, s.model]), line.light.misses.length], [[['tests-opus', 'opus'], ['tests-sonnet', 'sonnet']], 1]);
t('AC6 and so once it is harvested', /tests \(a Sonnet run missed a bug on K-1\)/.test(liveUsual()), true);
t('AC6 a findings line whose miss is garbled is refused, not read as no miss', recordFindings(STATE, 'K-3', (() => { const f = join(T, 'k3.log'); writeFileSync(f, said({ ...round, light: { seats: ['tests'] } })); return f; })()).unreadable.length, 1);

const trialId = leverStatesIn(read(SLUG).events)['finder-model'].id;
const ticket = { key: 'K-1', state: 'pr', levers: { set: ['finder-model'], arms: { 'finder-model': 'sonnet-light' }, values: { 'finder-model': 'sonnet-light' }, trial_ids: { 'finder-model': `${SLUG}/finder-model/${trialId}=sonnet-light` }, at: new Date(Date.now() - 3_600_000).toISOString() } };
const trip = () => runTrips({ slug: SLUG, name: 'widgets', state: STATE, queue: { tickets: { 'K-1': ticket } }, states: Object.fromEntries(LEVERS.map((n) => [n, 'auto'])) });
t('AC6 the next pass reverts the lever on that one miss', [trip().line, leverStatesIn(read(SLUG).events)['finder-model'].state], ['levers trips: finder-model trial → reverted (sonnet-miss on K-1)', 'reverted']);
t('AC6 naming the run, the finding and where', /the Opus run of tests confirmed a P1 at src\/a\.ts:12 that its Sonnet run missed/.test(read(SLUG).events.findLast((e) => e.kind === 'trip').reason), true);
t('AC6 a ticket already on the lever stays on its usual models after it', /tests \(a Sonnet run missed a bug on K-1, and Ben has not approved it again since\)/.test(liveUsual()), true);

// ---- AC6: a review run again at one head and round, whose line is in the run record
const again = (key, misses, review_run) => { const f = join(T, `${key}.log`); writeFileSync(f, said({ ...round, review_run, light: { ...round.light, misses } })); recordFindings(STATE, key, f, 's'); };
t('AC6 Ben approves again and a new trial starts', [leversCli('approve', 'widgets', 'finder-model', 'sonnet-light')[0], leversCli('decide', 'widgets', 'finder-model', 'trial')[0]], [0, 0]);
again('K-4', [], 'one');
t('AC6 a clean round of the new trial stops nothing', liveUsual(), 'usual: simplicity (its last replay did not pass)');
again('K-4', round.light.misses, 'two');
t('AC6 the miss of the repeated round is in the run record alone', [readJsonl(findingsPath(STATE, 'K-4')).length, readJsonl(runsPath(STATE, 'K-4')).map((r) => r.round_repeat.light.misses.length)], [1, [1]]);
t('AC6 it stops the lever before the pass reads it', /tests \(a Sonnet run missed a bug on K-4\)/.test(liveUsual()), true);
const newTrial = leverStatesIn(read(SLUG).events)['finder-model'].id;
const k4 = { ...ticket, key: 'K-4', levers: { ...ticket.levers, trial_ids: { 'finder-model': `${SLUG}/finder-model/${newTrial}=sonnet-light` }, at: new Date().toISOString() } };
const pass4 = runTrips({ slug: SLUG, name: 'widgets', state: STATE, queue: { tickets: { 'K-4': k4 } }, states: Object.fromEntries(LEVERS.map((n) => [n, 'auto'])) });
const tripped = pass4.events.find((e) => e.kind === 'trip');
t('AC6 and the next pass ends the trial on it, citing the run record', [tripped?.trip, tripped?.ticket, tripped?.evidence_file, tripped?.evidence_line], ['sonnet-miss', 'K-4', runsPath(STATE, 'K-4'), 1]);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
