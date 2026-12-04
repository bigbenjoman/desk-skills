// suite: static stage, each check of tests/static_checks.mjs on fixtures, and the plan job running it before the shards
// layer: L2
// covers: .github/workflows/tests.yml
// Each check the static stage runs, on a made-up tree or source that breaks it and one that does not,
// then its command line on a broken tree (exit 1 and the CI message), then the CI step that runs it
// before any shard. The real tree is the stage's to check, not this suite's: a shard never reports it.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CAUSES } from '../desk/bin/pass/causes.mjs';
import { parseWorkflow, jobSteps } from '../desk/bin/workflow-yaml.mjs';
import { baselineEntries, check } from './prose_check.mjs';
import { scratch } from './scratch.mjs';
import { SPLITS } from './split_cases.mjs';
import {
  IMPORT_FILES,
  MIN_NAMED,
  causesProblems,
  importsCheck,
  proseCheck,
  sizeCheck,
  splitCheck,
} from './static_checks.mjs';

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
t('AC1 the plan job is bounded well under the shards', Number(job('plan').keys['timeout-minutes']?.value) <= 10, true);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
