// suite: behaviour registry, release channel, desk-env diff and the behaviour-change check
// layer: L2
// covers: desk/bin/behaviours.mjs desk/bin/behaviour-change.mjs desk/bin/desk-env.mjs desk/bin/config-schema.mjs
// The registry against the config schema, channel resolution, `desk-env diff` through the CLI (on a
// copy of desk/bin whose registry marks two rows new), and the CI check on scratch git repos.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, symlinkSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { BEHAVIOURS, registryProblems, channelOf, channelProblem, resolveBehaviour, diffLines, behaviourOf } from '../desk/bin/behaviours.mjs';
import { changedRows, addedEntries, behaviourCheck, rowsOf, optInProblems, optInReasons, LABEL } from '../desk/bin/behaviour-change.mjs';
import { ROWS } from '../desk/bin/config-schema.mjs';
import { benchSettingError, ON_OFF_KEYS } from '../desk/bin/machine.mjs';
import { parseWorkflow, mapping, jobSteps, unquote } from '../desk/bin/workflow-yaml.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => {
  const g = JSON.stringify(got); const w = JSON.stringify(want);
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'BAD '} ${name}${g === w ? '' : `: got ${g}, want ${w}`}`);
};
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(ROOT, 'desk', 'bin');
delete process.env.DESK_AUTOPILOT_WORKER;

// ---- AC2 the registry, and the config schema reading it
t('the registry reads', registryProblems(), []);
const schemaBehaviours = ROWS.filter((e) => e.behaviour).map((e) => e.id).sort();
t('every repo row of the registry is a schema row marked behaviour, and only those', schemaBehaviours, BEHAVIOURS.filter((r) => r.where === 'repo').map((r) => r.name).sort());
t('each repo behaviour row is on/off with the registry\'s default', ROWS.filter((e) => e.behaviour).filter((e) => e.type !== 'on-off' || e.default !== behaviourOf(e.id).default).map((e) => e.id), []);
t('each machine behaviour row is one desk-env machine set takes', BEHAVIOURS.filter((r) => r.where === 'machine').filter((r) => benchSettingError(r.name, 'on') || benchSettingError(r.name, 'off')).map((r) => r.name), []);
// A new on/off setting must be a registry row, or the behaviour-change check cannot see it.
t('every on/off config row is a behaviour row', ROWS.filter((e) => e.type === 'on-off' && !e.behaviour).map((e) => e.id), []);
t('every on/off machine lever is a machine row of the registry', ON_OFF_KEYS.filter((k) => behaviourOf(k)?.where !== 'machine'), []);
t('the machine levers are found', ON_OFF_KEYS.includes('job-tokens') && !ON_OFF_KEYS.includes('lock-priority-repair'), true);
// DS-1463 AC2: each row that ships off is new, so early computers trial it and it can graduate, or says
// on the line above it, dated, why it stays opt-in.
const shipped = readFileSync(join(BIN, 'behaviours.mjs'), 'utf8');
t('DS-1463 AC2 every default-off row is new or carries a dated opt-in reason', optInProblems(BEHAVIOURS, shipped), []);
t('DS-1463 AC2 the rows that stay opt-in, each with its day and reason', [...optInReasons(shipped)].map(([n, r]) => [n, r.day, r.who]),
  [['admit-candidates', '2026-12-09', 'desk (DS-1463)'], ['pushed-cloud', '2026-12-09', 'desk (DS-1463)'], ['promotion-standing-item', '2026-12-09', 'desk (DS-1463)'],
    ['lock-exit-resume', '2026-12-12', 'desk (DS-1149)'],
    ['vendor-fallback', '2026-12-16', 'Ben (DS-1724)']]);
t('DS-1463 AC2 the rest of the default-off rows are new', BEHAVIOURS.filter((r) => r.default === 'off' && !r.isNew).length + BEHAVIOURS.filter((r) => r.isNew).length, BEHAVIOURS.filter((r) => r.default === 'off').length);
t('DS-1463 AC2 seventeen default-off rows are new', BEHAVIOURS.filter((r) => r.isNew).length, 17);
t('DS-1838 AC3 paused-login-move is no behaviour row, nor a machine lever', [behaviourOf('paused-login-move'), ON_OFF_KEYS.includes('paused-login-move')], [null, false]);
const row = (over) => ({ name: 'quiet-merges', where: 'repo', label: 'Quiet merges', short: 'Says less.', what: 'one line', shipped: '2026-12-01', default: 'off', isNew: true, ...over });
t('a new behaviour must ship off', registryProblems([row({ default: 'on' })]), ['behaviour `quiet-merges`: a new behaviour ships off, so its default is off']);
t('a day that does not exist is refused', registryProblems([row({ shipped: '2026-02-30' })]), ['behaviour `quiet-merges`: shipped is "2026-02-30", want a real YYYY-MM-DD']);
t('a name given twice, a bad where and a two-line what are refused', registryProblems([row(), row({ where: 'both', what: 'a\nb' })]).length, 3);
t('DS-2081 AC20 a row with no label or short description is refused, naming it', registryProblems([row({ label: undefined, short: ' ' })]),
  ['behaviour `quiet-merges`: label is not one line', 'behaviour `quiet-merges`: short is not one line']);
t('DS-2081 AC20 a machine row with no group, or one Settings has no heading for, is refused, naming it',
  [undefined, 'Misc', 'Workers'].map((group) => registryProblems([row({ where: 'machine', group })])),
  [['behaviour `quiet-merges`: group is "", want Tests and locks, Workers, Usage limits, GitHub, Desk app'],
    ['behaviour `quiet-merges`: group is "Misc", want Tests and locks, Workers, Usage limits, GitHub, Desk app'], []]);
t('DS-2081 AC12 a row says what shadow does exactly where desk-env machine set takes shadow',
  BEHAVIOURS.filter((r) => r.shadow).map((r) => r.name), BEHAVIOURS.filter((r) => r.where === 'machine' && !benchSettingError(r.name, 'shadow')).map((r) => r.name));

// ---- AC1 channel resolution
t('unset channel reads stable', channelOf(null), { channel: 'stable', bad: null });
t('early, any case', channelOf(' Early ').channel, 'early');
t('a typo reads stable and is named', channelOf('beta'), { channel: 'stable', bad: '`release-channel` is "beta": want stable or early, so it reads as stable' });
t('an empty channel cannot be set', channelProblem(' '), '`release-channel` is empty: want stable or early');
const fresh = row({});
const old = row({ isNew: false });
t('stable: a new behaviour unset reads as its default', resolveBehaviour(fresh, { channel: 'stable' }), { value: 'off', source: 'default' });
t('early: a new behaviour unset reads on', resolveBehaviour(fresh, { channel: 'early' }), { value: 'on', source: 'early channel' });
t('early: a new behaviour the repo sets keeps that value', resolveBehaviour(fresh, { set: 'off', channel: 'early' }), { value: 'off', source: 'repo config' });
t('early: a new machine behaviour the machine sets keeps that value', resolveBehaviour(row({ where: 'machine' }), { set: 'off', channel: 'early' }), { value: 'off', source: 'machine config' });
t('early: a behaviour that is not new keeps its default', resolveBehaviour(old, { channel: 'early' }), { value: 'off', source: 'default' });
t('diff lines: only values off their default, padded', diffLines([
  { name: 'release-channel', value: 'early', default: 'stable', source: 'machine config' },
  { name: 'borrow-idle', value: 'off', default: 'off', source: 'repo config' },
  { name: 'quiet-merges', value: 'on', default: 'off', source: 'early channel' },
]), ['release-channel  early  (default stable; from machine config)', 'quiet-merges     on     (default off; from early channel)']);

// ---- AC1, AC3 through the CLI. A copy of desk/bin (links, read through their own path) whose
// registry marks borrow-idle (a repo row) and job-tokens (a machine row) new.
const T = scratch('desk-behaviours-');
const bin = join(T, 'bin');
mkdirSync(bin);
for (const f of readdirSync(BIN)) if (f !== 'behaviours.mjs') symlinkSync(join(BIN, f), join(bin, f));
const registry = readFileSync(join(BIN, 'behaviours.mjs'), 'utf8');
// The fixture: every row not new, then the two marked new.
const marked = registry.replace(/isNew: true,/g, 'isNew: false,')
  .replace("{ name: 'borrow-idle', where: 'repo', shipped: '2026-10-21', default: 'off', isNew: false,", "{ name: 'borrow-idle', where: 'repo', shipped: '2026-10-21', default: 'off', isNew: true,")
  .replace("{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: false,", "{ name: 'job-tokens', where: 'machine', shipped: '2026-11-24', default: 'off', isNew: true,");
t('the copy marks two rows new', (marked.match(/isNew: true,/g) ?? []).length, 2);
writeFileSync(join(bin, 'behaviours.mjs'), marked);
const cfg = (rows) => { const p = join(T, `c${Math.random().toString(36).slice(2)}.md`); writeFileSync(p, `## 3b. Cost\n\n| Field | Recommended | Your setting |\n|---|---|---|\n${rows}\n`); return p; };
const profile = (rows) => { const p = join(T, `m${Math.random().toString(36).slice(2)}.md`); writeFileSync(p, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n${rows}\n`); return p; };
const run = (args, { config, machine, real = false }) => {
  const r = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', join(real ? BIN : bin, 'desk-env-cli.mjs'), ...args],
    { encoding: 'utf8', cwd: T, env: { ...process.env, HOME: T, DESK_CONFIG: config, DESK_MACHINE: machine } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const blank = cfg('| Preferred dev-server port | `3000` | `3100` |');
const none = join(T, 'no-machine.md');
const early = profile('| `release-channel` | `early` | release channel |');

t('stable: a new repo behaviour reads as unset', run(['get', 'borrow-idle'], { config: blank, machine: none }).code, 3);
t('stable: diff says every setting is at its default', run(['diff'], { config: blank, machine: none }).out, 'every behaviour setting is at its default (release-channel stable)');
t('early: get reads the new repo behaviour as on', run(['get', 'borrow-idle'], { config: blank, machine: early }).out, 'on');
t('early: machine get reads the new machine behaviour as on', run(['machine', 'get', 'job-tokens'], { config: blank, machine: early }).out, 'on');
t('early: a behaviour that is not new stays unset', run(['get', 'slot-candidates'], { config: blank, machine: early }).code, 3);
t('early: machine get of a machine behaviour that is not new stays unset', run(['machine', 'get', 'person-use'], { config: blank, machine: early }).code, 3);
// A script reading a machine row through machineValue (job-token.mjs, desk-q-model.mjs) honours the channel.
const readValue = (key, machine) => spawnSync(process.execPath, ['--preserve-symlinks', '--input-type=module', '-e',
  `import { machineValue } from ${JSON.stringify(pathToFileURL(join(bin, 'desk-env.mjs')).href)}; console.log(String(machineValue(${JSON.stringify(key)})));`],
  { encoding: 'utf8', cwd: T, env: { ...process.env, HOME: T, DESK_CONFIG: blank, DESK_MACHINE: machine } }).stdout.trim();
t('machineValue: a new machine behaviour reads on, early; unset on stable; a set value wins',
  [readValue('job-tokens', early), readValue('job-tokens', none), readValue('job-tokens', profile('| `release-channel` | `early` | x |\n| `job-tokens` | `off` | x |')), readValue('person-use', early)],
  ['on', 'null', 'off', 'null']);
const json = JSON.parse(run(['get', '--json', 'borrow-idle'], { config: blank, machine: early }).out).rows['borrow-idle'];
t('early: get --json names the source, and the row as not set', [json.value, json.source, json.set], ['on', 'early', false]);
t('early: diff names the channel and each new behaviour', run(['diff'], { config: blank, machine: early }).out.split('\n'), [
  'release-channel  early  (default stable; from machine config)',
  'borrow-idle      on     (default off; from early channel)',
  'job-tokens       on     (default off; from early channel)',
]);
const repoOff = cfg('| Borrow idle workers | `off` | `off` |\n| Propose candidates for a free slot | `off` | `on` |');
const earlyMachine = profile('| `release-channel` | `early` | release channel |\n| `job-tokens` | `off` | set by hand |\n| `vmmem-reclaim` | `on` | set by hand |');
t('early: a repo that sets a new behaviour off keeps it off', run(['get', 'borrow-idle'], { config: repoOff, machine: earlyMachine }).out, 'off');
t('diff names repo and machine values, and leaves out ones at their default', run(['diff'], { config: repoOff, machine: earlyMachine }).out.split('\n'), [
  'release-channel  early  (default stable; from machine config)',
  'slot-candidates  on     (default off; from repo config)',
  'vmmem-reclaim    on     (default off; from machine config)',
]);
const beta = run(['diff'], { config: blank, machine: profile('| `release-channel` | `beta` | typo |') });
t('a channel typo reads stable and is warned about', [beta.out, beta.err], ['every behaviour setting is at its default (release-channel stable)', 'warning: `release-channel` is "beta": want stable or early, so it reads as stable (desk-env machine set release-channel=stable|early)']);
t('diff takes no arguments', run(['diff', '--all'], { config: blank, machine: none }).code, 2);
t('the shipped registry: a repo row set on is listed from repo config', run(['diff'], { config: cfg('| Borrow idle workers | `off` | `on` |'), machine: none, real: true }).out, 'borrow-idle  on  (default off; from repo config)');

// machine set release-channel
const setMachine = join(T, 'set-machine.md');
const set = run(['machine', 'set', 'release-channel=Early'], { config: blank, machine: setMachine });
t('machine set release-channel writes it', [set.code, run(['machine', 'get', 'release-channel'], { config: blank, machine: setMachine }).out], [0, 'early']);
const typo = run(['machine', 'set', 'release-channel=beta'], { config: blank, machine: setMachine });
t('machine set refuses a channel that is not stable or early, writing nothing', [typo.code, typo.err, run(['machine', 'get', 'release-channel'], { config: blank, machine: setMachine }).out],
  [1, 'nothing written: `release-channel` is "beta": want stable or early', 'early']);

// paused-login-move is ignored where a profile still holds it, and desk-env machine says it
// was removed and why.
const moveOn = profile('| `paused-login-move` | `on` | set by hand |');
const removedWhy = '`paused-login-move` was removed 2026-12-21 (DS-1838): moving a worker paused at a usage limit to another Claude login circumvents usage limits under Anthropic\'s terms, so desk never does it, whatever this row says; a paused worker waits for its own login\'s reset, or, paused on the repo\'s own login, goes to OpenCode Go or another endpoint provider through vendor-fallback where that is on';
const gotMove = run(['machine', 'get', 'paused-login-move'], { config: blank, machine: moveOn });
t('DS-1838 AC3 machine get reads no value for the removed row, and says why', [gotMove.code, gotMove.out, gotMove.err], [3, '', removedWhy]);
t('DS-1838 AC3 machine why says it was removed and why', run(['machine', 'why', 'paused-login-move'], { config: blank, machine: moveOn }).out, removedWhy);
const putBack = run(['machine', 'set', 'paused-login-move=on'], { config: blank, machine: moveOn });
t('DS-1838 AC3 machine set refuses to store it again', [putBack.code, putBack.err], [1, `nothing written: ${removedWhy}`]);
const takeOut = run(['machine', 'set', 'paused-login-move='], { config: blank, machine: moveOn });
t('DS-1838 AC3 machine set <row>= takes it out of the profile', [takeOut.code, takeOut.out.split('\n').at(-1), readFileSync(moveOn, 'utf8').includes('paused-login-move')], [0, '  paused-login-move: removed', false]);

// ---- AC4 the behaviour-change check
const base = BEHAVIOURS.map((r) => ({ ...r }));
t('no change needs nothing', behaviourCheck({ before: base, after: base }).ok, true);
t('a row with its keys reordered is not a change', changedRows(base, base.map((r) => Object.fromEntries(Object.entries(r).reverse()))), []);
const added = [...base, row({})];
t('an added, a changed and a removed row are each named', changedRows(base, [...base.slice(1, -1), { ...base.at(-1), default: 'on' }, row({})]),
  [{ name: base.at(-1).name, how: 'changed' }, { name: 'quiet-merges', how: 'added' }, { name: base[0].name, how: 'removed' }]);
t('an added row without the label or an entry fails, naming both', behaviourCheck({ before: base, after: added }).lines.at(-1), `this pull request needs the \`${LABEL}\` label and a one-line entry in CHANGELOG.md`);
t('with the label but no entry it fails', behaviourCheck({ before: base, after: added, labels: [LABEL] }).ok, false);
t('with both it passes', behaviourCheck({ before: base, after: added, labels: ['bug', LABEL], entries: ['- x'] }).ok, true);
t('a registry that does not read fails even unchanged', behaviourCheck({ before: base, after: base, problems: ['x'] }).ok, false);
t('only list items the base lacks are entries', addedEntries('# Changelog\n\n- old\n', '# Changelog\n\nprose\n- new\n- old\n'), ['- new']);
t('a registry text loads as its rows; none loads as no rows', [(await rowsOf(registry)).length, (await rowsOf('')).length], [BEHAVIOURS.length, 0]);

// The CLI on a scratch repo, run from its root as CI runs it.
const repo = join(T, 'repo');
mkdirSync(join(repo, 'desk', 'bin'), { recursive: true });
const gitEnv = { ...process.env, HOME: T, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (...a) => execFileSync('git', a, { cwd: repo, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const regPath = join(repo, 'desk', 'bin', 'behaviours.mjs');
const logPath = join(repo, 'CHANGELOG.md');
git('init', '-q', '-b', 'main');
writeFileSync(regPath, registry);
writeFileSync(logPath, '# Changelog\n\n- 2026-11-30 first\n');
git('add', '-A'); git('commit', '-q', '-m', 'base');
const check = (labels = '[]') => {
  const r = spawnSync(process.execPath, [join(BIN, 'behaviour-change.mjs'), '--base', 'main', '--labels', labels], { cwd: repo, encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim() };
};
writeFileSync(regPath, registry.replace('// The behaviour registry', '// The registry of behaviours'));
t('cli: a comment-only change passes without the label', check(), { code: 0, out: 'no behaviour setting is added, changed or removed in desk/bin/behaviours.mjs' });
writeFileSync(regPath, registry.replace("name: 'handoff-requeue', where: 'repo', shipped: '2026-11-29', default: 'off', isNew: true,", "name: 'handoff-requeue', where: 'repo', shipped: '2026-11-29', default: 'on', isNew: false,"));
t('cli: a changed default without the label fails', check().code, 1);
writeFileSync(logPath, '# Changelog\n\n- 2026-12-01 handoff-requeue now on\n- 2026-11-30 first\n');
t('cli: with the label and an entry it passes', check(JSON.stringify([LABEL])), { code: 0, out: `behaviour settings in desk/bin/behaviours.mjs: handoff-requeue changed\nit carries the \`${LABEL}\` label and a CHANGELOG.md entry` });
writeFileSync(regPath, registry.replace("{ name: 'borrow-idle', where: 'repo'", "{ name: 'baseline-checks', where: 'repo'"));
t('cli: a registry naming a row twice fails, with the label', check(JSON.stringify([LABEL])).code, 1);
t('cli: labels that are not a JSON array of names exit 2', check('bug').code, 2);
// DS-1463 AC1: an added row that ships off must be new, unless it carries a dated opt-in reason.
writeFileSync(logPath, '# Changelog\n\n- 2026-12-09 quiet-merges\n- 2026-11-30 first\n');
const addRow = (rowText, above = '') => registry.replace("].map((r) => Object.freeze(r)));", `${above ? `  ${above}\n` : ''}  ${rowText}\n].map((r) => Object.freeze(r)));`);
const quiet = (def, isNew) => `{ name: 'quiet-merges', where: 'repo', shipped: '2026-12-09', default: '${def}', isNew: ${isNew}, label: 'Quiet merges', short: 'Merges say less.', what: 'merges say less' },`;
writeFileSync(regPath, addRow(quiet('off', true)));
t('DS-1463 AC1 cli: an added row that ships off and is new passes', check(JSON.stringify([LABEL])).code, 0);
writeFileSync(regPath, addRow(quiet('off', false)));
const stuck = check(JSON.stringify([LABEL]));
t('DS-1463 AC1 cli: an added row that ships off and is not new fails, with the label and an entry', [stuck.code, stuck.out.split('\n')[0]],
  [1, 'desk/bin/behaviours.mjs: behaviour `quiet-merges`: ships off and is not new, so no computer trials it and it never graduates: mark it `isNew: true`, ship it on as a fix, or put `// opt-in: YYYY-MM-DD <who>: <why>` on the line above it']);
writeFileSync(regPath, addRow(quiet('on', false)));
t('DS-1463 AC1 cli: an added row that ships on (a fix) passes', check(JSON.stringify([LABEL])).code, 0);
writeFileSync(regPath, addRow(quiet('off', false), '// opt-in: 2026-12-09 Sam: merges are each repo\'s own call'));
t('DS-1463 AC1 cli: an added opt-in row with a dated reason above it passes', check(JSON.stringify([LABEL])).code, 0);
for (const [what, above] of [['no day', '// opt-in: Sam: why'], ['a day that does not exist', '// opt-in: 2026-02-30 Sam: why'], ['no reason', '// opt-in: 2026-12-09 Sam:'], ['a blank line between', '// opt-in: 2026-12-09 Sam: why\n']]) {
  writeFileSync(regPath, addRow(quiet('off', false), above));
  t(`DS-1463 AC1 cli: an opt-in reason with ${what} does not count`, check(JSON.stringify([LABEL])).code, 1);
}
git('rm', '-q', '--cached', 'desk/bin/behaviours.mjs'); git('commit', '-q', '-m', 'no registry');
writeFileSync(regPath, registry);
t('cli: a registry the base lacks is all added rows', check().out.split('\n')[0].startsWith('behaviour settings in desk/bin/behaviours.mjs: baseline-checks added'), true);
const wf = parseWorkflow(readFileSync(join(ROOT, '.github', 'workflows', 'behaviour-change.yml'), 'utf8'));
const types = mapping(mapping(wf.on?.block ?? []).pull_request?.block ?? []).types?.value ?? '';
t('the workflow runs on pull requests, label changes and marking ready included', types.replace(/[[\]\s]/g, '').split(',').sort(), ['labeled', 'opened', 'ready_for_review', 'reopened', 'synchronize', 'unlabeled']);
t('DS-1367 AC1 its job is skipped on a draft PR', wf.jobs.map((j) => j.keys.if?.value ?? ''), ['github.event.pull_request.draft != true']);
const last = wf.jobs.length === 1 ? jobSteps(wf.jobs[0]).at(-1) : null;
t('its one job ends running the check on the merge commit\'s base with the PR\'s labels',
  [last?.run?.value, unquote(mapping(last?.env?.block ?? []).LABELS?.value ?? '')],
  ['node desk/bin/behaviour-change.mjs --base HEAD^1 --labels "$LABELS"', '${{ toJSON(github.event.pull_request.labels.*.name) }}']);
t('CHANGELOG.md exists', existsSync(join(ROOT, 'CHANGELOG.md')), true);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
