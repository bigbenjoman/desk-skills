// suite: CI full-scope jobs (every job that runs every suite takes its suites from plan_shards, within 40 minutes)
// layer: L1
// DS-1338 AC3: reads every .github/workflows/*.yml. A job that runs suites (tests/ci_shard.sh, run.sh or
// related.sh) must take them from tests/plan_shards.mjs, itself or through a `needs` job of the same
// workflow whose matrix it uses, and must have timeout-minutes of 40 or less.
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got); const w = JSON.stringify(want); const ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const W = join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows');
const MAX = 40;
// macos-pr.yml runs every suite in one unsharded 90 minute job. DS-1313 deletes it: drop this entry then.
const EXEMPT = new Set(['macos-pr.yml']); // DS-1313

// A workflow's jobs: id -> its text, split at the two-space-indented keys under `jobs:`.
export const jobsOf = (text) => {
  const lines = text.split('\n'); const at = lines.findIndex((l) => /^jobs:\s*$/.test(l)); const jobs = {}; let id = null;
  if (at < 0) return jobs;
  for (const l of lines.slice(at + 1)) {
    if (/^\S/.test(l)) break;
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(l);
    if (m) { id = m[1]; jobs[id] = []; } else if (id) jobs[id].push(l);
  }
  return Object.fromEntries(Object.entries(jobs).map(([k, v]) => [k, v.join('\n')]));
};
const runsSuites = (body) => /tests\/(ci_shard|run|related)\.sh/.test(body.replace(/^\s*#.*$/gm, ''));
const needs = (body) => { const m = /^ {4}needs:\s*(.+)$/m.exec(body); return m ? m[1].replace(/[[\]\s]/g, '').split(',').filter(Boolean) : []; };
const timeout = (body) => { const m = /^ {4}timeout-minutes:\s*(\d+)/m.exec(body); return m ? Number(m[1]) : null; };
const plans = (body) => /plan_shards\.mjs/.test(body);
// Whether job $id takes its suites from plan_shards: its own steps call it, or its matrix is a `needs`
// job's output and that job calls it.
export const sharded = (jobs, id) => plans(jobs[id]) || (/matrix:\s*\$\{\{\s*fromJSON\(needs\.(\w[\w-]*)\.outputs/.test(jobs[id]) && needs(jobs[id]).some((n) => jobs[n] && plans(jobs[n])));

const files = readdirSync(W).filter((f) => /\.ya?ml$/.test(f)).sort();
let full = 0;
for (const f of files) {
  if (EXEMPT.has(f)) continue;
  const jobs = jobsOf(readFileSync(join(W, f), 'utf8'));
  for (const id of Object.keys(jobs).filter((j) => runsSuites(jobs[j]))) {
    full++;
    t(`AC3 ${f} job ${id} takes its suites from plan_shards`, sharded(jobs, id), true);
    const m = timeout(jobs[id]);
    t(`AC3 ${f} job ${id} has timeout-minutes of ${MAX} or less`, m !== null && m <= MAX, true);
  }
}
t('AC3 the workflows run suites in at least one job (the reader finds them)', full > 0, true);

// The reader on fixtures: an unsharded job and a slow one fail, a sharded one passes.
const fx = jobsOf(`name: x
jobs:
  plan:
    timeout-minutes: 5
    steps:
      - run: node tests/plan_shards.mjs --shards 4 --github-output
  shard:
    needs: plan
    timeout-minutes: 30
    strategy:
      matrix: \${{ fromJSON(needs.plan.outputs.matrix) }}
    steps:
      - run: bash tests/ci_shard.sh 2
  whole:
    timeout-minutes: 90
    steps:
      - run: bash tests/run.sh
`);
t('fixture: the jobs are found', Object.keys(fx), ['plan', 'shard', 'whole']);
t('fixture: only the jobs that call a runner run suites', Object.keys(fx).filter((j) => runsSuites(fx[j])), ['shard', 'whole']);
t('fixture: a job on a planned matrix is sharded', sharded(fx, 'shard'), true);
t('fixture: a job that runs everything itself is not', sharded(fx, 'whole'), false);
t('fixture: timeouts', [timeout(fx.shard), timeout(fx.whole)], [30, 90]);

console.log(fails ? `${fails} failed` : `${full} full-scope jobs checked`, fails ? '' : 'checks passed');
process.exit(fails ? 1 : 0);
