// suite: CI full-scope jobs (every job that runs every suite takes its suites from plan_shards, within 40 minutes)
// layer: L2
// DS-1338 AC3: reads every .github/workflows/*.yml. A job that runs suites (tests/ci_shard.sh, run.sh or
// related.sh, or ci_shard_run.sh) must take them from tests/plan_shards.mjs: a step of its own that writes the matrix, or a
// matrix that is the output of the `needs` job whose step does. It must have timeout-minutes of 40 or less.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseWorkflow, jobSteps, mapping, unquote } from '../desk/bin/workflow-yaml.mjs';
import { MACOS_DURATIONS, REFRESH_MACOS, describe, durationsFromLog, mergeRecorded, staleNotice } from './plan_shards.mjs';
import { MACOS_SHARD_TIMEOUT_MIN } from '../desk/bin/macos-shards.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = join(R, '.github', 'workflows');
const MAX = 40;
// A key's text with the comment lines of a block scalar taken out.
const text = (k) => [k?.value ?? '', ...(k?.block ?? []).map((l) => l.text)].join('\n').replace(/^\s*#.*$/gm, '');
const runs = (job) => jobSteps(job).map((s) => text(s.run));
const runsSuites = (job) => runs(job).some((r) => /tests\/(ci_shard(_run)?|run|related)\.sh/.test(r));
const planned = (job) => runs(job).some((r) => /plan_shards\.mjs[^\n]*--github-output/.test(r));
const needs = (job) => text(job.keys.needs).split(/[\s,[\]]+/).filter((n) => n && n !== '-');
const timeout = (job) => { const v = job.keys['timeout-minutes']?.value; return /^\d+$/.test(v ?? '') ? Number(v) : null; };
// Whether a job takes its suites from plan_shards: its own steps write the matrix, or its matrix is the
// output of a `needs` job whose steps do.
const sharded = (jobs, job) => {
  if (planned(job)) return true;
  const from = /fromJSON\(\s*needs\.([\w-]+)\.outputs/.exec(text(job.keys.strategy))?.[1];
  const source = jobs.find((j) => j.id === from);
  return Boolean(source) && needs(job).includes(from) && planned(source);
};

const files = readdirSync(W).filter((f) => /\.ya?ml$/.test(f)).sort();
let full = 0;
const checked = [];
for (const f of files) {
  const { jobs } = parseWorkflow(readFileSync(join(W, f), 'utf8'));
  for (const job of jobs.filter(runsSuites)) {
    full++;
    checked.push(`${f} ${job.id}`);
    t(`AC3 ${f} job ${job.id} takes its suites from plan_shards`, sharded(jobs, job), true);
    const m = timeout(job);
    t(`AC3 ${f} job ${job.id} has timeout-minutes of ${MAX} or less`, m !== null && m <= MAX, true);
  }
}
t('AC3 the workflows run suites in at least one job (the reader finds them)', full > 0, true);
// The Linux shards tests.yml requires run tests/ci_shard_run.sh: the reader must see both.
for (const id of ['shard', 'bash32_shard']) t(`AC3 the reader checks tests.yml job ${id}`, checked.includes(`tests.yml ${id}`), true);

// ---- DS-1412: the macOS lane's plan, its shard timeout and its compare_pass replay -------------------
// The plan is at the durations the macOS lane recorded (--macos): every planned shard keeps MAC_MARGIN
// minutes of its timeout-minutes in hand, and the smoke replay (PASS_CMP_FULL '0') is what keeps the
// lane near that plan.
const MAC_MARGIN = 30;
const mac = parseWorkflow(readFileSync(join(W, 'nightly-macos.yml'), 'utf8')).jobs;
const macJob = (id) => mac.find((j) => j.id === id);
const planCall = runs(macJob('plan')).join('\n').match(/plan_shards\.mjs([^\n]*)--github-output/)?.[1] ?? '';
const flag = (k) => Number(planCall.match(new RegExp(`--${k} (\\d+)`))?.[1] ?? 1);
const runStep = jobSteps(macJob('shard')).find((s) => /tests\/ci_shard\.sh/.test(text(s.run)));
const atOnce = Number(text(runStep?.run).match(/tests\/ci_shard\.sh (\d+)/)?.[1]);
// The plan step's own command, run with --json in place of --github-output.
const cli = spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), ...planCall.trim().split(/\s+/).filter(Boolean), '--json'], { encoding: 'utf8' });
let macPlan = { shards: [] };
try { macPlan = JSON.parse(cli.stdout); } catch { /* the from check below fails */ }
const over = macPlan.shards.filter((x) => x.seconds > MAC_MARGIN * 60).map((x) => `shard ${x.shard}/${macPlan.shards.length} at ${(x.seconds / 60).toFixed(1)} min`);
t('DS-1412 AC4 the macOS plan has as many lanes per shard as ci_shard.sh runs suites at once', [flag('jobs'), flag('jobs') === atOnce], [atOnce, true]);
t('DS-1429 AC1 the macOS lane plans from the durations it recorded', [macPlan.from, macPlan.shards.length], [`the committed tests/${basename(MACOS_DURATIONS)}`, flag('shards')]);
t(`DS-1429 AC1 every macOS shard planned at those durations is within ${MAC_MARGIN} of its ${timeout(macJob('shard'))} minutes (${describe(macPlan).split('\n')[0]})`, over, []);
t(`DS-1429 AC1 ${MAC_MARGIN} minutes is inside the shard job's timeout-minutes`, MAC_MARGIN < timeout(macJob('shard')), true);
t('DS-1429 AC2 the release step reads a shard as timed out at the shard job\'s timeout-minutes', MACOS_SHARD_TIMEOUT_MIN, timeout(macJob('shard')));
t('DS-1412 AC3 the macOS lane plans from the committed durations and runs only the smoke compare_pass replay they record',
  [/--durations/.test(planCall), unquote(mapping(runStep?.env?.block ?? []).PASS_CMP_FULL?.value ?? '')], [false, '0']);
t('DS-1412 AC5 no Linux workflow opts out of the full compare_pass replay', ['tests.yml', 'base-tests.yml'].filter((f) => /PASS_CMP_FULL/.test(readFileSync(join(W, f), 'utf8'))), []);

// ---- The macOS plan says when its timings are old or incomplete -------------------------------------
const NOW = Date.parse('2020-01-10T12:00:00Z');
const said = (recorded, unknown = []) => staleNotice({ recorded, unknown, now: NOW });
t('DS-1954 AC3 fresh, complete timings: no notice', said('2020-01-04'), null);
t('DS-1954 AC3 timings over 7 days old: their date, age and the refresh command', said('2020-01-02'),
  `stale timings: the macOS timings were recorded on 2020-01-02, 8 days ago (over 7). Refresh them from a macOS run in which every shard finished: ${REFRESH_MACOS}`);
t('DS-1954 AC3 a planned suite with no time is named, with the refresh command', [said('2020-01-09', ['test_new.sh']).includes('1 suite(s) have no recorded macOS time: test_new.sh.'), said('2020-01-09', ['test_new.sh']).endsWith(REFRESH_MACOS)], [true, true]);
t('DS-1954 AC3 timings with no date say so', /carry no recorded date/.test(said(undefined)), true);
t('DS-1954 AC3 the committed macOS timings carry a date', /^\d{4}-\d\d-\d\d$/.test(JSON.parse(readFileSync(MACOS_DURATIONS, 'utf8')).recorded), true);
{
  // The lane's own plan command, over a timings file from 2020 that lacks one of its two suites.
  const T = scratch('desk-ci-shards-');
  const old = join(T, 'old.json'), out = join(T, 'out'), summary = join(T, 'summary');
  writeFileSync(old, JSON.stringify({ recorded: '2020-01-02', seconds: { 'test_lint.sh': 5 } }));
  writeFileSync(out, ''); writeFileSync(summary, '');
  const planned = (...more) => spawnSync(process.execPath, [join(R, 'tests/plan_shards.mjs'), ...planCall.trim().split(/\s+/).filter((a) => a && a !== '--macos'), '--github-output', '--suites', 'test_lint.sh test_ci.mjs', '--durations', old, ...more], { encoding: 'utf8', env: { ...process.env, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: summary } });
  const linux = planned();
  t('DS-1954 AC3 a Linux plan writes no notice', [linux.status, /stale timings/.test(linux.stdout), readFileSync(summary, 'utf8')], [0, false, '']);
  const r = planned('--macos');
  const text = readFileSync(summary, 'utf8');
  t('DS-1954 AC3 the lane\'s plan puts both, and the refresh command, in the job summary and its log',
    [r.status, /recorded on 2020-01-02, \d+ days ago/.test(text), text.includes('no recorded macOS time: test_ci.mjs'), text.includes(`\`${REFRESH_MACOS}\``), r.stdout.includes('stale timings: ')], [0, true, true, true, true]);
  t('DS-1954 AC3 and still writes the matrix', readFileSync(out, 'utf8').trim().split('\n').every((l) => l.startsWith('matrix={')), true);
}
// --record dates the file by its log, and keeps the older date while any time in it is older.
const recLog = durationsFromLog('2020-01-08T23:59:00Z == a\n2020-01-09T00:01:00Z all passed: 1 checks', () => 'test_a.sh');
const recFiles = new Set(['test_a.sh', 'test_b.sh']);
t('DS-1954 AC3 a record of every timed suite takes the log\'s last day', mergeRecorded({ recorded: '2020-01-01', seconds: { 'test_a.sh': 5, 'test_gone.sh': 9 } }, recLog, recFiles), { recorded: '2020-01-09', seconds: { 'test_a.sh': 120 }, kept: [] });
t('DS-1954 AC3 one that lacks a timed suite keeps its time and the older date', mergeRecorded({ recorded: '2020-01-01', seconds: { 'test_a.sh': 5, 'test_b.sh': 7 } }, recLog, recFiles), { recorded: '2020-01-01', seconds: { 'test_a.sh': 120, 'test_b.sh': 7 }, kept: ['test_b.sh'] });

// The reader on fixtures: an unsharded job, a slow one, one whose plan step only fetches and one with a
// block-list `needs` are told apart from a sharded one.
const fx = parseWorkflow(`name: x
jobs:
  plan:
    timeout-minutes: 5
    steps:
      - run: node tests/plan_shards.mjs --shards 4 --github-output
  fetch:
    steps:
      - run: node tests/plan_shards.mjs --fetch d
  shard:
    needs: plan
    timeout-minutes: 30 # a comment
    strategy:
      matrix: \${{ fromJSON(needs.plan.outputs.matrix) }}
    steps:
      - run: bash tests/ci_shard.sh 2
  listed:
    needs:
      - fetch
      - plan
    strategy:
      matrix: \${{ fromJSON(needs.plan.outputs.matrix) }}
    steps:
      - run: |
          # tests/run.sh is only named in this comment
          echo hi
  fetched:
    needs: fetch
    strategy:
      matrix: \${{ fromJSON(needs.fetch.outputs.matrix) }}
    steps:
      - run: bash tests/ci_shard_run.sh shard 3
  whole:
    timeout-minutes: 90
    steps:
      - run: bash tests/run.sh
`).jobs;
const by = (id) => fx.find((j) => j.id === id);
t('fixture: the jobs are found', fx.map((j) => j.id), ['plan', 'fetch', 'shard', 'listed', 'fetched', 'whole']);
t('fixture: only the jobs that call a runner run suites', fx.filter(runsSuites).map((j) => j.id), ['shard', 'fetched', 'whole']);
t('fixture: sharded, block-list needs, fetch-only plan, runs everything itself',
  ['shard', 'listed', 'fetched', 'whole'].map((id) => sharded(fx, by(id))), [true, true, false, false]);
t('fixture: timeouts', [timeout(by('shard')), timeout(by('whole')), timeout(by('fetched'))], [30, 90, null]);

console.log(fails ? `${fails} failed` : `${full} full-scope jobs checked`, fails ? '' : 'checks passed');
process.exit(fails ? 1 : 0);
