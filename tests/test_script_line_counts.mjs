// suite: script line counts, the scripts most tickets edit stay within a recorded count that only goes down
// layer: L2
// covers: tests/fixtures/script_line_counts.json .github/workflows/tests.yml
// desk/bin/pass.mjs, desk/bin/desk-q.mjs, desk/bin/desk-q-model.mjs and desk/bin/needs-you.mjs against tests/fixtures/
// script_line_counts.json: longer than its count warns (fails in mode `fail`), more than SLACK lines
// under fails. Then each check on made-up input, to prove it can fail, then the --base form CI runs in
// a scratch repo, then the CI step that runs it on every pull request.
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorkflow, jobSteps } from '../desk/bin/workflow-yaml.mjs';
import { scratch } from './scratch.mjs';
import { COUNTS_PATH, SLACK, lengthProblems, lineCount, modeProblems, parseCounts, raised, sort } from './script_line_counts.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');

// ---- the real scripts against the committed counts --------------------------------------------------
const { mode, counts } = parseCounts(readFileSync(join(R, COUNTS_PATH), 'utf8'));
t('the recorded scripts are the four', Object.keys(counts).sort(), ['desk/bin/desk-q-model.mjs', 'desk/bin/desk-q.mjs', 'desk/bin/needs-you.mjs', 'desk/bin/pass.mjs']);
t('the mode is warn or fail', modeProblems(mode), []);
const lines = Object.fromEntries(Object.keys(counts).map((p) => [p, existsSync(join(R, p)) ? lineCount(readFileSync(join(R, p), 'utf8')) : undefined]));
const real = sort(mode, { soft: lengthProblems(counts, lines).over, hard: lengthProblems(counts, lines).under });
for (const w of real.warnings) console.log(`warning: ${w}`);
t(`AC1 AC2 AC3 AC8 every script is within its recorded count and ${SLACK} lines of it, or only warned over it in mode warn`, real.failures, []);

// ---- each check on made-up input ---------------------------------------------------------------------
const P = 'desk/bin/x.mjs';
t('lines are newlines, as wc -l counts them', [lineCount(''), lineCount('a'), lineCount('a\n'), lineCount('a\nb\n')], [0, 0, 1, 2]);
const over = lengthProblems({ [P]: 500 }, { [P]: 501 });
t('AC1 one line over is over, naming the file, both counts and where new code goes', over, { over: [`${P} is 501 lines, over its recorded 500: new code goes in a module under desk/bin/pass/ or beside the script`], under: [] });
t('AC1 in mode warn an over-length script warns and does not fail', sort('warn', { soft: over.over, hard: over.under }), { warnings: over.over, failures: [] });
t('AC8 in mode fail an over-length script fails', sort('fail', { soft: over.over, hard: over.under }), { warnings: [], failures: over.over });
t('AC2 at its count, and exactly SLACK under it, passes', lengthProblems({ [P]: 500, b: 500 }, { [P]: 500, b: 500 - SLACK }), { over: [], under: [] });
t(`AC3 one line more than ${SLACK} under fails naming the count to record`, lengthProblems({ [P]: 500 }, { [P]: 500 - SLACK - 1 }).under, [`${P} is ${500 - SLACK - 1} lines, more than ${SLACK} under its recorded 500: record ${500 - SLACK - 1} in ${COUNTS_PATH}`]);
t('AC3 a drop fails in mode warn too', sort('warn', { soft: [], hard: ['x'] }).failures, ['x']);
t('a recorded script that does not exist fails', lengthProblems({ [P]: 500 }, {}).under, [`${P} is recorded in ${COUNTS_PATH} but does not exist: take it off`]);
t('a mode other than warn or fail fails', [modeProblems('fail'), modeProblems('warm'), modeProblems(undefined).length], [[], [`${COUNTS_PATH} mode is "warm", not one of warn or fail`], 1]);
t('AC4 AC9 a raised count is named with the base count and the new one', raised({ [P]: 500 }, { [P]: 520 }), [`${COUNTS_PATH} raises ${P} from 500 at the base to 520`]);
t('AC5 a lowered or unchanged count is not raised', raised({ [P]: 500, b: 7 }, { [P]: 300, b: 7 }), []);
t('a script the base does not list is not raised', raised({}, { [P]: 500 }), []);

// ---- the --base form CI runs, in a scratch repo --------------------------------------------------------
const T = scratch('desk-line-counts-');
const git = (...a) => execFileSync('git', ['-C', T, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = (args) => spawnSync(process.execPath, [join(R, 'tests/script_line_counts.mjs'), ...args], { cwd: T, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '' } });
const write = (m, n, len = n) => {
  writeFileSync(join(T, COUNTS_PATH), JSON.stringify({ mode: m, counts: { [P]: n } }));
  writeFileSync(join(T, P), 'x\n'.repeat(len));
};
git('init', '-q');
mkdirSync(join(T, 'tests/fixtures'), { recursive: true });
mkdirSync(join(T, 'desk/bin'), { recursive: true });
write('warn', 500);
git('add', '-A');
git('commit', '-qm', 'base');
const msg = (from, to) => `${COUNTS_PATH} raises ${P} from ${from} at the base to ${to}`;
t('the counts as committed pass', [run(['--base', 'HEAD']).status, run(['--base', 'HEAD']).stdout.trim()], [0, 'the script line counts hold (mode warn)']);
write('warn', 520);
const r4 = run(['--base', 'HEAD']);
t('AC4 in mode warn a raised count passes with a warning naming the file, the base count and the new one', [r4.status, r4.stdout.includes(`warning: ${msg(500, 520)}`)], [0, true]);
write('fail', 520);
const r9 = run(['--base', 'HEAD']);
t('AC9 in mode fail a raised count fails naming them', [r9.status, r9.stdout.includes(`error: ${msg(500, 520)}`)], [1, true]);
write('fail', 450);
t('AC5 a lowered count passes, in mode fail too', run(['--base', 'HEAD']).status, 0);
write('warn', 500, 501);
const r1 = run(['--base', 'HEAD']);
t('AC1 in mode warn an over-length script passes with a warning', [r1.status, r1.stdout.includes(`warning: ${P} is 501 lines, over its recorded 500`)], [0, true]);
write('fail', 500, 501);
const r8 = run(['--base', 'HEAD']);
t('AC8 in mode fail an over-length script fails', [r8.status, r8.stdout.includes(`error: ${P} is 501 lines, over its recorded 500`)], [1, true]);
write('warn', 500, 399);
t('AC3 a drop of more than SLACK fails in mode warn', run(['--base', 'HEAD']).status, 1);
write('fail', 520);
const r0 = run(['--base', 'no-such-ref']);
t('a counts file missing at the base raises nothing, where the same counts against the base fail',
  [r0.status, r0.stdout.trim(), run(['--base', 'HEAD']).status], [0, 'the script line counts hold (mode fail)', 1]);
t('a usage error exits 2', [run([]).status, run(['--base']).status, run(['--base', 'HEAD', 'x']).status], [2, 2, 2]);

// ---- CI: the step runs on every pull request, before the suites are chosen ----------------------------
// That every pull request triggers the workflow and `tests` needs `plan` is tests/test_prose_baseline_guard.mjs's check.
const wf = parseWorkflow(readFileSync(join(R, '.github/workflows/tests.yml'), 'utf8'));
const job = (id) => wf.jobs.find((j) => j.id === id);
const text = (k) => [k?.value ?? '', ...(k?.block ?? []).map((l) => l.text)].join('\n');
const steps = jobSteps(job('plan'));
const gi = steps.findIndex((s) => text(s.run).includes('script_line_counts.mjs'));
const step = steps[gi] ?? {};
t('the plan job runs the counts check against the base', step.run?.value, 'node tests/script_line_counts.mjs --base HEAD^1');
t('only on a pull request, and nothing lets it fail quietly: no continue-on-error on the step or the job',
  [step.if?.value, Object.keys(step).sort(), 'continue-on-error' in job('plan').keys], ["github.event_name == 'pull_request'", ['if', 'name', 'run'], false]);
t('before the suites are chosen, so a scope that runs nothing still runs it', gi >= 0 && gi < steps.findIndex((s) => text(s.run).includes('scope_sections.mjs')), true);

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
