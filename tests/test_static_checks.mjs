// suite: static stage, each check of tests/static_checks.mjs on fixtures, and the plan job running it before the shards
// layer: L2
// covers: .github/workflows/tests.yml
// Each check the static stage runs, on a made-up tree or source that breaks it and one that does not,
// then its command line on a broken tree (exit 1 and the CI message), then the CI step that runs it
// before any shard. The real tree is the stage's to check, not this suite's: a shard never reports it.
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES } from '../desk/bin/pass/causes.mjs';
import { parseWorkflow, jobSteps } from '../desk/bin/workflow-yaml.mjs';
import { BASELINE_PATH as DEAD_BASELINE, deadCases, deadCheck } from './dead_code.mjs';
import { DAY_MS, datesProblems, expiring, futureStamps } from './fixture_dates.mjs';
import { baselineEntries, check } from './prose_check.mjs';
import { scratch } from './scratch.mjs';
import { SPLITS } from './split_cases.mjs';
import {
  IMPORT_FILES,
  MIN_NAMED,
  causesProblems,
  entryProblems,
  importsCheck,
  proseCheck,
  sizeCheck,
  splitCheck,
} from './static_checks.mjs';
import { mainsCheck, ownGuards } from './main_guards.mjs';
import { bareCuts, cutsCheck } from './text_cuts.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const stage = (...args) => spawnSync(process.execPath, [join(R, 'tests/static_checks.mjs'), ...args], { cwd: R, encoding: 'utf8' });

// ---- imports: the import-order rule, on every module IMPORT_FILES names ----------------------------
const I = scratch('desk-static-imports-');
for (const f of IMPORT_FILES) put(I, f, "import { a } from './a.mjs';\n");
t('the modules in order pass', importsCheck(I), []);
put(I, 'desk/bin/pass.mjs', "import { x } from './b.mjs';\nimport { y } from './a.mjs';\n");
t('AC1 statements out of module-path order fail, naming the file, the line and both paths', importsCheck(I),
  ["desk/bin/pass.mjs:2: import from './a.mjs' comes after './b.mjs', which it goes before"]);
const run = stage('--only', 'imports', '--root', I);
t('AC2 the command exits 1 on it', run.status, 1);
t('AC2 and prints the CI message: the check, the file, the line and the problem',
  run.stdout.split('\n')[0], "imports: desk/bin/pass.mjs:2: import from './a.mjs' comes after './b.mjs', which it goes before");
t('AC1 and names the rule and how to fix it', /^imports: Each named import of two or more names lists one name per line .*node tests\/import_order\.mjs --fix <file>/m.test(run.stdout), true);
t('AC1 the last line names the check that failed', run.stdout.trim().split('\n').at(-1).replace(/[\d.]+s$/, 'Ns'), 'static checks: imports (1) failed, in Ns');
// Run through a path holding a space and a symlink, as a checkout can be: it still checks, never a silent exit 0.
const L = join(scratch('desk-static-link-'), 'a checkout');
symlinkSync(R, L);
const linked = spawnSync(process.execPath, [join(L, 'tests/static_checks.mjs'), '--only', 'imports', '--root', I], { cwd: R, encoding: 'utf8' });
t('AC2 run by a path with a space, through a symlink, it still exits 1', linked.status, 1);
t('AC2 and prints the same message', linked.stdout.split('\n')[0], run.stdout.split('\n')[0]);
const order = spawnSync(process.execPath, [join(L, 'tests/import_order.mjs'), join(I, 'desk/bin/pass.mjs')], { cwd: R, encoding: 'utf8' });
t('so does import_order.mjs', order.status, 1);
const piped = spawnSync(process.execPath, ['--input-type=module', '-'], { cwd: R, encoding: 'utf8', input: "import './tests/static_checks.mjs';\nimport './tests/import_order.mjs';\n" });
t('imported from a script read on stdin, neither module throws or runs its command', [piped.status, piped.stderr, piped.stdout], [0, '', '']);
put(I, 'desk/bin/undraft.mjs', "import { a, b } from './a.mjs';\n");
t('names on one line fail in any module it names', importsCheck(I).at(-1), "desk/bin/undraft.mjs:1: 2 names not one per line in the import from './a.mjs'");
t('a module it names that is missing is a problem, not a pass', importsCheck(scratch('desk-static-none-')).length, IMPORT_FILES.length);

// ---- size: the 20,480-byte core cap, each core's own cap, and the stage files --------------------
const S = scratch('desk-static-size-');
put(S, 'skills/desk-autopilot/SKILL.md', 'x'.repeat(30000));
put(S, 'skills/desk-autopilot/references/worker-contract-stage-3.md', 'x'.repeat(20480));
put(S, 'skills/desk-ticket/SKILL.md', 'x'.repeat(18000));
put(S, 'skills/desk-x/SKILL.md', 'x'.repeat(20480));
t('cores and stage files within their caps pass', await sizeCheck(S), []);
put(S, 'skills/desk-x/SKILL.md', 'x'.repeat(20481));
t('AC4 a core one byte over fails naming the file, its size and the cap', await sizeCheck(S), ['skills/desk-x/SKILL.md is 20481 bytes, over the 20480-byte cap']);
put(S, 'skills/desk-ticket/SKILL.md', 'x'.repeat(18001));
put(S, 'skills/desk-autopilot/references/worker-contract-stage-3.md', 'x'.repeat(20481));
t('AC4 so does a core over its own cap, and a stage file over the cap', (await sizeCheck(S)).slice(1),
  ['skills/desk-ticket/SKILL.md is 18001 bytes, over its 18000-byte cap', 'skills/desk-autopilot/references/worker-contract-stage-3.md is 20481 bytes, over the 20480-byte cap']);
const sized = stage('--only', 'size', '--root', S);
t('AC4 the command exits 1, naming each', [sized.status, sized.stdout.includes('size: skills/desk-x/SKILL.md is 20481 bytes, over the 20480-byte cap')], [1, true]);

// ---- split: every heading, row and paragraph of the old file in exactly one new file ---------------
const P = scratch('desk-static-split-');
put(P, 'tests/fixtures/desk-x-before-split.md', '# X\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nPara one.\n\nPara two.\n');
put(P, 'skills/desk-x/SKILL.md', '# X\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nPara one.\n');
put(P, 'skills/desk-x/references/a.md', 'Para two.\n');
const cases = [{ skill: 'desk-x', suite: 'test_x_split.mjs', label: 'AC2', headings: 1, minRows: 1, rewritten: [], files: (core, refs) => refs }];
t('a split that kept everything passes', splitCheck(P, cases), []);
put(P, 'skills/desk-x/references/a.md', 'Para two, reworded.\n');
t('a paragraph the split dropped fails, naming the skill and its suite', splitCheck(P, cases),
  ['skills/desk-x: AC2 every paragraph of the old file survives the split (3 read): 1 (want 0; the rest of the split\'s checks are in tests/test_x_split.mjs)']);
put(P, 'skills/desk-x/references/a.md', 'Para two.\n\nPara one.\n');
t('so does a paragraph left in two files', splitCheck(P, cases).map((p) => p.split(':')[1]), [' AC2 and each is in exactly one file']);
t('a paragraph a later ticket rewrote is exempt where the case lists it', splitCheck(P, [{ ...cases[0], rewritten: [['DS-1', 'Para one.', 1]] }]), []);
t('and the case must say how many of the old file it rewrote',
  splitCheck(P, [{ ...cases[0], rewritten: [['DS-1', 'Para one.', 2]] }]).map((p) => p.split(':')[1]), [' AC2 DS-1 rewrote 2 of the old file']);
// A paragraph that is also the end of another (desk-review's bare "Then:") is exempt where the case
// names it as shared, and only then.
put(P, 'tests/fixtures/desk-x-before-split.md', '# X\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThen:\n\nPara two. Then:\n');
put(P, 'skills/desk-x/SKILL.md', '# X\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nThen:\n');
put(P, 'skills/desk-x/references/a.md', 'Para two. Then:\n');
t('a paragraph inside another fails as in two files', splitCheck(P, cases).map((p) => p.split(':')[1]), [' AC2 and each is in exactly one file']);
t('and passes where the case lists it as shared', splitCheck(P, [{ ...cases[0], shared: ['Then:'] }]), []);
// A #### heading is counted, and must be in exactly one file, where the case sets depth 4.
put(P, 'tests/fixtures/desk-x-before-split.md', '# X\n\n#### Deep\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\nPara two.\n');
put(P, 'skills/desk-x/SKILL.md', '# X\n\n#### Deep\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
put(P, 'skills/desk-x/references/a.md', '#### Deep\n\nPara two.\n');
t('a #### heading left in two files is not caught at the default depth', splitCheck(P, cases), []);
t('at depth 4 it fails', splitCheck(P, [{ ...cases[0], headings: 2, depth: 4 }]).map((p) => p.split(':')[1]), [' AC2 "#### Deep" is in exactly one file']);
put(P, 'skills/desk-x/references/a.md', 'Para two.\n');
t('and in one file it passes', splitCheck(P, [{ ...cases[0], headings: 2, depth: 4 }]), []);
// A split of a reference file names its own fixture, and SKILL.md is not one of its files.
put(P, 'tests/fixtures/desk-x-contract-before-split.md', '# C\n\nRule one.\n');
put(P, 'skills/desk-x/references/c.md', '# C\n\nRule one.\n');
const contract = { ...cases[0], fixture: 'desk-x-contract-before-split.md', minRows: 0, files: () => ['c.md'] };
t('a reference file split passes on its own fixture', splitCheck(P, [contract]), []);
put(P, 'skills/desk-x/SKILL.md', '# C\n\nRule one.\n');
t('and a copy left in SKILL.md is not read as one of its files', splitCheck(P, [contract]), []);
// Every frozen split fixture has its case, so no split's survival check is left to a shard.
const fixtures = readdirSync(join(R, 'tests/fixtures')).filter((f) => f.endsWith('-before-split.md')).sort();
t(`AC3 every split fixture has a case in tests/split_cases.mjs (${fixtures.length})`,
  fixtures.filter((f) => !SPLITS.some((c) => (c.fixture ?? `${c.skill}-before-split.md`) === f)), []);

// ---- prose: a reference the code lacks, against the baseline -----------------------------------
const Q = join(R, 'tests/fixtures/prose-code/queue-sub.md');
const prose = await proseCheck(R, { files: [Q], baseline: [] });
t('a reference the baseline does not hold fails, naming the file and line', prose.map((l) => l.split(' (')[0]), ['tests/fixtures/prose-code/queue-sub.md:4: the queue command has no subcommand frobnicate']);
t('one the baseline holds passes', await proseCheck(R, { files: [Q], baseline: baselineEntries(check([Q])) }), []);
const stale = [{ file: 'tests/fixtures/prose-code/queue-sub.md', kind: 'subcommand', value: 'gone', context: 'node ~/.claude/desk/bin/queue.mjs gone' }];
t('a baseline entry that matches nothing fails, saying to delete it', (await proseCheck(R, { files: [Q], baseline: [...baselineEntries(check([Q])), ...stale] })).map((l) => l.endsWith('delete this entry')), [true]);

// ---- causes: the DS-1192 invariant on the pass's source -----------------------------------------
const said = Array.from({ length: MIN_NAMED }, (_, i) => `sayWait('${i % 2 ? 'timer' : 'step'}', \`A-${i}\`);`).join('\n');
t('a pass that says every waiting line through a cause on the list passes', causesProblems({ 'pass.mjs': said, 'pass/causes.mjs': 'report.waiting.push(x);' }, CAUSES), []);
const planted = {
  'pass.mjs': said,
  'pass/x.mjs': [
    'if (x) report.waiting.push(`A-1: waits for the timer`);',
    "report['waiting'].push(`A-2: waits for a slot`);",
    'const w = report.waiting;',
    'const { waiting } = s.report;',
    "say('waiting', `A-3: no cause`);",
    "on({ type: 'report', list: 'waits', line: 'A-4' });",
    "sayWait('lunch', `A-5: a cause not on the list`);",
  ].join('\n'),
};
t('DS-1192 a line put on either list but through its cause fails, by name, computed, aliased or destructured, through the list-only say, by hand with no cause, or with a cause not on the list',
  causesProblems(planted, CAUSES), [
    'desk/bin/pass/x.mjs:1: puts a line on report.waiting or report.waits other than by report.say',
    'desk/bin/pass/x.mjs:2: puts a line on report.waiting or report.waits other than by report.say',
    'desk/bin/pass/x.mjs:3: puts a line on report.waiting or report.waits other than by report.say',
    'desk/bin/pass/x.mjs:4: puts a line on report.waiting or report.waits other than by report.say',
    'desk/bin/pass/x.mjs:5: says a waiting line through the list-only say(), which names no cause',
    'desk/bin/pass/x.mjs:6: a waiting action written out by hand names no cause',
    "desk/bin/pass/x.mjs:7: names the cause 'lunch', which is not on desk/bin/pass/causes.mjs's list",
  ]);
t('a scan that finds too few causes named fails rather than passing on nothing', causesProblems({ 'pass.mjs': "sayWait('step', 'x');" }, CAUSES),
  [`desk/bin/pass.mjs: the pass names 1 causes where it says its waiting lines, fewer than ${MIN_NAMED}: the scan has stopped reading them`]);

// ---- entry: no module under desk/bin/pass/ imports pass.mjs --------------------------------------
t('DS-2050 AC5 pass.mjs importing its modules passes, as does a module that only names pass.mjs in a comment',
  entryProblems({ 'pass.mjs': "import { a } from './pass/a.mjs';\n", 'pass/a.mjs': "// import { x } from '../pass.mjs';\nimport { b } from './b.mjs';\n", 'pass/b.mjs': 'export const b = 1;\n' }), []);
const EN = scratch('desk-static-entry-');
put(EN, 'desk/bin/pass.mjs', 'export const x = 1;\n');
put(EN, 'desk/bin/pass/a.mjs', "import { x } from '../pass.mjs';\nexport const a = x;\n");
const entry = stage('--only', 'entry', '--root', EN);
t('DS-2050 AC5 a module under desk/bin/pass/ that imports pass.mjs fails the command, naming the module',
  [entry.status, /^entry: desk\/bin\/pass\/a\.mjs: imports desk\/bin\/pass\.mjs$/m.test(entry.stdout)], [1, true]);

// ---- dead: a module nothing imports or runs, an export only the suites use ---------------------
const D = scratch('desk-static-dead-');
put(D, 'desk/bin/lib.mjs', 'export function live() {}\nexport const used = 1;\nexport { helper as alias };\nfunction helper() {}\n[...helper()];\n');
put(D, 'desk/bin/model.mjs', 'export const shown = 1;\n');
put(D, 'desk/bin/view.mjs', "export * from './model.mjs';\n");
put(D, 'desk/bin/cli.mjs', "#!/usr/bin/env node\nimport { live, used } from './lib.mjs';\nimport { shown } from './view.mjs';\nlive(used, shown);\n");
put(D, 'skills/desk-x/SKILL.md', 'Run `node ~/.claude/desk/bin/cli.mjs`.\n');
put(D, 'tests/test_lib.mjs', "import { live } from '../desk/bin/lib.mjs';\n");
t('a tree whose every module is imported or run by its path, and every export used outside the suites, passes', deadCheck(D, { baseline: [] }), []);
put(D, 'desk/bin/lib.mjs', 'export function live() {}\nexport const used = 1;\nexport { helper as alias };\nfunction helper() {}\n[...helper()];\nexport function onlyTested() {}\n');
put(D, 'tests/test_lib.mjs', "import { live, onlyTested } from '../desk/bin/lib.mjs';\n");
t('AC2 an export only its own test uses fails, naming the file, its line and the export', deadCheck(D, { baseline: [] }),
  ['desk/bin/lib.mjs:6: export onlyTested is used by nothing outside the suites, its own module included']);
put(D, 'desk/bin/orphan.mjs', 'export function lonely() {}\n');
t('AC1 a module nothing imports or runs fails, naming the module, and not each of its exports', deadCheck(D, { baseline: [] }).at(-1),
  'desk/bin/orphan.mjs: no file imports this module, and nothing outside the suites runs it by its path');
put(D, 'tests/test_orphan.sh', 'node desk/bin/orphan.mjs\n');
put(D, 'tests/lib/harness.sh', 'node desk/bin/orphan.mjs lonely\n');
put(D, 'tests/orphan.covers', 'desk/bin/orphan.mjs\n');
t('a suite, the suites\' harness or a scope list naming it by its path does not make it live', deadCheck(D, { baseline: [] }), [
  'desk/bin/lib.mjs:6: export onlyTested is used by nothing outside the suites, its own module included',
  'desk/bin/orphan.mjs: no file imports this module, and nothing outside the suites runs it by its path',
]);
put(D, '.github/workflows/x.yml', 'run: node desk/bin/orphan.mjs\n');
t('a workflow running it does, and its exports only the suites use fail', deadCheck(D, { baseline: [] }).at(-1),
  'desk/bin/orphan.mjs:1: export lonely is used by nothing outside the suites, its own module included');
// Two modules with one file name: a directory written before the name picks one, and a bare name either.
const E = scratch('desk-static-dead-names-');
put(E, 'desk/bin/gate.mjs', '');
put(E, 'desk/bin/pass/gate.mjs', '');
put(E, 'desk/bin/pass.mjs', "import './pass/gate.mjs';\n");
put(E, 'skills/desk-x/SKILL.md', 'Run `node ~/.claude/desk/bin/pass.mjs`, which reads pass/gate.mjs.\n');
t('a name written under the other module\'s directory does not name it', deadCheck(E, { baseline: [] }), ['desk/bin/gate.mjs: no file imports this module, and nothing outside the suites runs it by its path']);
put(E, 'desk/bin/pass.mjs', "import './pass/gate.mjs';\nspawn(process.execPath, [join(BIN, 'gate.mjs')]);\n");
t('a bare name, as a script starting it by its path writes it, does', deadCheck(E, { baseline: [] }), []);
const held = deadCases(D).map(({ file, kind, value }) => ({ file, kind, ...(value ? { value } : {}) }));
t('AC4 each case the baseline holds passes', deadCheck(D, { baseline: held }), []);
t('a baseline entry that matches no case fails, saying to delete it', deadCheck(D, { baseline: [...held, { file: 'desk/bin/gone.mjs', kind: 'module' }] }),
  [`${DEAD_BASELINE}: module desk/bin/gone.mjs matches no case: delete this entry`]);
const dead = stage('--only', 'dead', '--root', D);
t('AC1 the command exits 1, naming each, with how to fix it', [dead.status, dead.stdout.split('\n').slice(0, 2), /^dead: Delete the module or export/m.test(dead.stdout)],
  [1, ['dead: desk/bin/lib.mjs:6: export onlyTested is used by nothing outside the suites, its own module included', 'dead: desk/bin/orphan.mjs:1: export lonely is used by nothing outside the suites, its own module included'], true]);

// ---- the dead-code baseline only shrinks: the guard CI runs against a pull request's base --------
const G = scratch('desk-static-dead-guard-');
const git = (...a) => execFileSync('git', ['-C', G, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const guard = (ref = 'HEAD') => spawnSync(process.execPath, [join(R, 'tests/dead_code_guard.mjs'), '--base', ref], { cwd: G, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
git('init', '-q');
put(G, 'README', 'x\n');
git('add', '-A');
git('commit', '-qm', 'before the baseline');
put(G, DEAD_BASELINE, JSON.stringify(held));
const first = guard();
t('the guard passes the pull request adding the baseline, whose base has none', [first.status, first.stdout.trim()],
  [0, `no dead-code baseline at HEAD: ${DEAD_BASELINE} is new, so there is nothing for it to grow from`]);
t('and a base that is no commit is a usage error, not a pass', guard('no-such-ref').status, 2);
git('add', '-A');
git('commit', '-qm', 'base');
put(G, DEAD_BASELINE, JSON.stringify(held.slice(1)));
t('the guard passes a shrinking baseline', guard().status, 0);
put(G, DEAD_BASELINE, JSON.stringify([...held, { file: 'desk/bin/new.mjs', kind: 'module' }]));
const grew = guard();
t('and fails one that gains an entry, naming it', [grew.status, grew.stdout.split('\n')[0]], [1, `${DEAD_BASELINE} gains an entry: module desk/bin/new.mjs`]);
const exp = held.find((e) => e.kind === 'export');
put(G, DEAD_BASELINE, JSON.stringify([...held.filter((e) => e !== exp), { ...exp, file: 'desk/bin/new.mjs' }]));
const swapped = guard();
t('or one that swaps an entry for the same export of another file', [swapped.status, swapped.stdout.split('\n')[0]], [1, `${DEAD_BASELINE} gains an entry: export desk/bin/new.mjs ${exp.value}`]);

// ---- dates: fixed future timestamps in suites that read the real clock (DS-1519) ----------------
// Read at a fixed T0 in 2020, so every timestamp here is long past on the real clock.
const T0 = Date.parse('2020-01-01T00:00:00Z');
const F = scratch('desk-static-dates-');
put(F, 'tests/test_clock.mjs', [
  'const now = Date.now();',
  "const EVIDENCE = { expires_at: '2020-01-15T00:00:00.000Z' };",
  "const SLOT = '2020-01-20T09:30';",
  "const DONE = '2019-12-31T00:00:00Z';",
  "const LATER = '2020-01-25T00:00:00Z'; // fixture-date-ok: passed as the clock",
  "const NEXT = '2020-03-01T00:00:00Z'; // fixture-date-ok: a label",
  "const FAR = '2025-03-01T00:00:00Z';",
  "const FARTHER = '2099-01-01T00:00:00Z';",
  "const DAY = '2020-01-15';",
].join('\n'));
put(F, 'tests/test_new_date.sh', "node -e 'console.log(new Date().toISOString())'\nexp='2020-02-01T00:00:00+0100'\n");
put(F, 'tests/test_fixed.mjs', "const NOW = Date.parse('2019-12-01T00:00:00Z');\nconst at = new Date(NOW);\nconst EXP = '2020-01-15T00:00:00Z';\n");
put(F, 'tests/helper.mjs', "const now = Date.now();\nconst EXP = '2020-01-15T00:00:00Z';\n");
const stamps = futureStamps(F, T0);
t('DS-1519 AC1 each timestamp still to come in a suite that calls Date.now() or new Date(), with its line', stamps.map((x) => `${x.file}:${x.line} ${x.ts} ${x.reasoned}`), [
  'tests/test_clock.mjs:2 2020-01-15T00:00:00.000Z false', 'tests/test_clock.mjs:3 2020-01-20T09:30 false',
  'tests/test_clock.mjs:5 2020-01-25T00:00:00Z true', 'tests/test_clock.mjs:6 2020-03-01T00:00:00Z true',
  'tests/test_clock.mjs:7 2025-03-01T00:00:00Z false', 'tests/test_clock.mjs:8 2099-01-01T00:00:00Z false',
  'tests/test_new_date.sh:2 2020-02-01T00:00:00+0100 false']);
t('DS-1519 AC1 a timestamp with no zone is read as UTC, and +hhmm as +hh:mm', [stamps[1].ms, stamps[6].ms], [Date.parse('2020-01-20T09:30:00Z'), Date.parse('2020-01-31T23:00:00Z')]);
t('DS-1519 AC1 it fails each unreasoned one less than five years ahead, naming the file and line', datesProblems(stamps, T0).map((p) => p.split(' is ')[0]), [
  'tests/test_clock.mjs:2: 2020-01-15T00:00:00.000Z', 'tests/test_clock.mjs:3: 2020-01-20T09:30', 'tests/test_new_date.sh:2: 2020-02-01T00:00:00+0100']);
t('DS-1519 AC1 saying how far ahead and why it matters', datesProblems(stamps, T0)[0], 'tests/test_clock.mjs:2: 2020-01-15T00:00:00.000Z is 14 days ahead, and the file reads the real clock (Date.now() or new Date()): the day it passes, a block on that clock that shares it fails on main');
t('DS-1519 AC1 a suite reading only its fixed clock, and a file that is no suite, are not read', stamps.some((x) => /test_fixed|helper/.test(x.file)), false);
t('DS-1519 AC2 once it has passed, a timestamp is no problem', datesProblems(futureStamps(F, Date.parse('2020-02-02T00:00:00Z')), Date.parse('2020-02-02T00:00:00Z')), []);
const soon = expiring(stamps, T0);
t('DS-1519 AC3 a reasoned timestamp within 30 days is named for the daily issue, one further out is not', soon.map((x) => `${x.line} ${x.at}`), ['5 2020-01-25']);
// FAR comes inside five years at 18:00 on 2020-02-29 (five years of 365.25 days before it): read on 15 February.
const nearFive = expiring(futureStamps(F, T0 + 45 * DAY_MS), T0 + 45 * DAY_MS).filter((x) => x.line === 7);
t('DS-1519 AC3 a far one within 30 days of coming inside five years is named with the day the check starts failing it', nearFive.map((x) => x.what), ['comes within five years on 2020-02-29, and the dates check fails it from then']);
t('DS-1519 AC3 and not before', expiring(stamps, T0).some((x) => x.line === 7), false);
// The command line reads the real clock: a timestamp 10 days from now, written out when the suite runs.
const DC = scratch('desk-static-dates-cli-');
put(DC, 'tests/test_soon.mjs', `const now = Date.now();\nconst EXP = '${new Date(Date.now() + 10 * DAY_MS).toISOString()}';\n`);
const dated = stage('--only', 'dates', '--root', DC);
t('DS-1519 AC1 the command exits 1 naming the file and line, with how to fix it', [dated.status, /^dates: tests\/test_soon\.mjs:2: /m.test(dated.stdout), /^dates: Date the block's fixture from its own clock/m.test(dated.stdout)], [1, true, true]);

// ---- cuts: text shortened with a bare slice (DS-1591) --------------------------------------------
t('DS-1591 AC3 a text cut to a length, however it is written, is found', bareCuts([
  'const a = s.slice(0, 200);', 'const b = s.substring(0, 2_000);', 'const c = s.slice(0, LINE_MAX);', 'const d = `${s.slice(0, n - 1)}…`;',
  "const e = x.split('\\n')[0].slice(0, 120);", 'const f = s?.slice(0, 300);', 'const g = s.slice(0, 40);', 'const h = s.slice(0, cap);',
  'const i = s.slice(0, opts.max);', 'const j = s.slice(0, lineWidth - 2);', 'const k = text.slice(at, at + 200);',
  'const l = summary.slice(0, room);', 'const m = s.slice(0, Math.min(max, 300));', 'const o = s.slice(0, keep(f(x)));',
  'const p = summary.slice(0, 16);', 'const q = String(r.question).slice(0, 3);', 'const r = text.slice(at, at + 5);'].join('\n')),
[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
t('DS-1591 AC3 a hash, a date, a position, a list and a line with a reason are not', bareCuts([
  "sha.slice(0, 12); iso.slice(0, 19); String(r.head ?? '').slice(0, 9); new Date(t).toISOString().slice(0, 10); x.createdAt.slice(0, 16);", 's.slice(0, i);', 'xs.slice(0, SHOWN).map(f);', 'for (const x of xs.slice(0, SHOWN)) f(x);',
  '[...xs.slice(0, n - 1), y];', 'const ys = xs.slice(0, SHOWN); // cut-ok: a list', '// s.slice(0, 200)', 'cutText(s, 200);',
  "s.slice(0, s.indexOf(':')); s.slice(0, -1); s.slice(0, -'.json'.length);", 's.slice(0, i + 1); s.slice(0, m.index); s.slice(0, cutAt);'].join('\n')), []);
const K = scratch('desk-static-cuts-');
put(K, 'desk/bin/cut-text.mjs', 's.slice(0, 200);\n');
put(K, 'desk/bin/pass/x.mjs', "import { cutText } from '../cut-text.mjs';\ncutText(s, 200);\n");
t('DS-1591 AC3 a tree that cuts only through the helper passes', cutsCheck(K), []);
put(K, 'desk/bin/pass/x.mjs', '\nq(`result.summary=${summary.slice(0, 200)}`);\n');
const cut = stage('--only', 'cuts', '--root', K);
t('DS-1591 AC3 a new bare cut fails the command, naming the file and line, with how to fix it', [cut.status, cut.stdout.split('\n')[0], /^cuts: Shorten text with cutText/m.test(cut.stdout)],
  [1, 'cuts: desk/bin/pass/x.mjs:2: cuts text with a bare slice, which can end in half an emoji', true]);
put(K, 'desk/bin/pass/x.mjs', 'cutText(s, 200);\n');
put(K, 'desk/bin/x.sh', "node - <<'END'\nconsole.log(s.slice(0, 200));\nEND\n");
t('DS-1591 AC3 and so does one in the JavaScript a desk/bin script runs', cutsCheck(K), ['desk/bin/x.sh:2: cuts text with a bare slice, which can end in half an emoji']);

// ---- mains: a script deciding by itself whether it was run directly ------------------------------
t('DS-1968 AC3 a guard that compares the paths itself, however it is written, is found', ownGuards([
  'const isMain = () => { try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };',
  'if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) main();',
  'if (import.meta.url === pathToFileURL(process.argv[1]).href) main();', 'if (process.argv[1] === SELF) main();', 'if (SELF === resolve(process.argv[1])) main();',
  "if (process.argv[1]?.endsWith('x.mjs')) main();", 'const invoked = realpathSync(process.argv[1]);', 'const started = process.argv[1];', 'const [, started] = process.argv;',
  "if (basename(process.argv[1] ?? '') === 'x.mjs') main();", 'if (basename(process.argv.at(1)) == NAME) main();'].join('\n')), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
t('DS-1968 AC3 so is one compared on another line, or through another name', [
  'const started = resolve(process.argv[1]);\nif (started === fileURLToPath(import.meta.url)) main();',
  'if (fileURLToPath(import.meta.url) ===\n  resolve(process.argv[1])) main();',
  'const { argv } = process;\nif (realpathSync(argv[1]) === SELF) main();', "import { argv } from 'node:process';\nif (realpathSync(argv[1]) === SELF) main();",
  'const args = process.argv;\nif (args[1] === SELF) main();', 'const [started] = process.argv.slice(1);\nif (started === SELF) main();'].map(ownGuards), [[1], [2], [1], [1], [1], [1]]);
t('DS-1968 AC3 the shared one, a comment, a line with a reason and the other arguments are not', ownGuards([
  'if (isMain(import.meta.url, process.argv[1])) main();', "if (isMain(import.meta.url, process.argv[1]) && process.argv[2] === 'x') main();",
  '// process.argv[1] === self', 'if (process.argv[1] === SELF) main(); // main-ok: copied alone', "say(`run node ${process.argv[1]} again`); // main-ok: a message",
  'const [cmd, arg] = process.argv.slice(2);', 'const [, , c, ...a] = process.argv;', 'export function f(argv = process.argv, env = process.env) {', "const JSON_OUT = process.argv.includes('--json');",
  'if (import.meta.main) main();'].join('\n')), []);
const MG = scratch('desk-static-mains-');
put(MG, 'desk/bin/is-main.mjs', 'export const isMain = (u, s) => realpathSync(process.argv[1]) === s;\n');
put(MG, 'desk/bin/mirror/x.mjs', "import { isMain } from '../is-main.mjs';\nif (isMain(import.meta.url, process.argv[1])) main();\n");
t('DS-1968 AC3 a tree whose scripts ask is-main.mjs passes', mainsCheck(MG), []);
put(MG, 'desk/bin/mirror/x.mjs', '\nif (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main();\n');
const mains = stage('--only', 'mains', '--root', MG);
t('DS-1968 AC3 a new script that compares the paths itself fails the command, naming the file, the line and is-main.mjs',
  [mains.status, /^mains: desk\/bin\/mirror\/x\.mjs:2: .*desk\/bin\/is-main\.mjs$/m.test(mains.stdout), /^mains: Import isMain from desk\/bin\/is-main\.mjs/m.test(mains.stdout)], [1, true, true]);

// ---- the command line -------------------------------------------------------------------------
t('an unknown check is a usage error', stage('--only', 'nope').status, 2);

// ---- CI: the plan job runs the stage before the suites are chosen, on every event ----------------
const wf = parseWorkflow(readFileSync(join(R, '.github/workflows/tests.yml'), 'utf8'));
const job = (id) => wf.jobs.find((j) => j.id === id);
const text = (k) => [k?.value ?? '', ...(k?.block ?? []).map((l) => l.text)].join('\n');
const steps = jobSteps(job('plan'));
const si = steps.findIndex((s) => text(s.run).includes('static_checks.mjs'));
const step = steps[si] ?? {};
t('AC1 the plan job runs the static stage, whole', step.run?.value, 'node tests/static_checks.mjs');
t('AC1 on every event, and nothing lets it fail quietly', [step.if, Object.keys(step).sort(), 'continue-on-error' in job('plan').keys], [undefined, ['name', 'run'], false]);
t('AC1 before the suites are chosen and the shards planned', si >= 0 && si < steps.findIndex((s) => text(s.run).includes('scope_sections.mjs')), true);
t('AC1 the shards need the plan job, so none starts until the stage passes', /\bplan\b/.test(job('shard').keys.needs?.value ?? ''), true);
t('AC1 and the required tests job needs it, so its failure fails `tests`', /\bplan\b/.test(job('tests').keys.needs?.value ?? ''), true);
// 20, not 10, since the plan also builds bash 3.2 for its shards (up to 8 minutes, DS-1362).
t('AC1 the plan job is bounded well under the shards', Number(job('plan').keys['timeout-minutes']?.value) <= 20, true);
const gs = steps.find((s) => text(s.run).includes('dead_code_guard.mjs')) ?? {};
t('the plan job runs the dead-code baseline guard against the base on every pull request', [gs.run?.value, gs.if?.value, Object.keys(gs).sort()],
  ['node tests/dead_code_guard.mjs --base HEAD^1', "github.event_name == 'pull_request'", ['if', 'name', 'run']]);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
