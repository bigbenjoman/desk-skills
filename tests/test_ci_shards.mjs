// suite: CI full-scope jobs (every job that runs every suite takes its suites from plan_shards, within 40 minutes)
// layer: L1
// DS-1338 AC3: reads every .github/workflows/*.yml. A job that runs suites (tests/ci_shard.sh, run.sh or
// related.sh, or ci_shard_run.sh) must take them from tests/plan_shards.mjs: a step of its own that writes the matrix, or a
// matrix that is the output of the `needs` job whose step does. It must have timeout-minutes of 40 or less.
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseWorkflow, jobSteps, mapping, unquote } from '../desk/bin/workflow-yaml.mjs';
import { plan, readDurations } from './plan_shards.mjs';
import { repoMap } from './scope_sections.mjs';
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
// The plan is at the committed durations, which are Linux timings: the check holds the plan inside
// timeout-minutes, and the smoke replay (PASS_CMP_FULL '0') is what keeps the lane near that plan.
const mac = parseWorkflow(readFileSync(join(W, 'nightly-macos.yml'), 'utf8')).jobs;
const macJob = (id) => mac.find((j) => j.id === id);
const planCall = runs(macJob('plan')).join('\n').match(/plan_shards\.mjs([^\n]*)--github-output/)?.[1] ?? '';
const flag = (k) => Number(planCall.match(new RegExp(`--${k} (\\d+)`))?.[1] ?? 1);
const runStep = jobSteps(macJob('shard')).find((s) => /tests\/ci_shard\.sh/.test(text(s.run)));
const atOnce = Number(text(runStep?.run).match(/tests\/ci_shard\.sh (\d+)/)?.[1]);
const macPlan = plan(repoMap(R).suites.map((s) => s.file), readDurations(), flag('shards'), flag('jobs'));
const macSlowest = Math.max(...macPlan.shards.map((x) => x.seconds));
t('DS-1412 AC4 the macOS plan has as many lanes per shard as ci_shard.sh runs suites at once', [flag('jobs'), flag('jobs') === atOnce], [atOnce, true]);
t(`DS-1412 AC4 its slowest planned shard at the committed durations (${(macSlowest / 60).toFixed(1)} min) fits the shard job's timeout-minutes (${timeout(macJob('shard'))})`, macSlowest <= timeout(macJob('shard')) * 60, true);
t('DS-1412 AC3 the macOS lane plans from the committed durations and runs only the smoke compare_pass replay they record',
  [/--durations/.test(planCall), unquote(mapping(runStep?.env?.block ?? []).PASS_CMP_FULL?.value ?? '')], [false, '0']);
t('DS-1412 AC5 no Linux workflow opts out of the full compare_pass replay', ['tests.yml', 'base-tests.yml'].filter((f) => /PASS_CMP_FULL/.test(readFileSync(join(W, f), 'utf8'))), []);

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
