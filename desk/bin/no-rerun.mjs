#!/usr/bin/env node
// Whether a rerun could change a ready PR's red checks: the merge driver's read (merge-driver.sh
// fixed_red) before it reruns one. A repo lists the CI steps whose result a rerun cannot change under
// `no-rerun-steps` in its .github/desk-ci.yml (desk-ci.mjs parseCiConfig), read as origin's base branch
// last fetched holds it, so a PR cannot change the list it is read by.
//
//   node no-rerun.mjs <owner/repo> <base branch> <head sha>   with the red checks on stdin, one a line:
//                                                             its name, a tab and its run id
//
// Exit 0 printing a line per check, `<name>\t<why>`, where every one of them failed at a listed step or
// only reports a job that did (failure-class.mjs rerunFixed); exit 1 for the usual way: no step listed,
// any other red, or a read that failed; exit 2 on a usage error.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { CI_CONFIG, parseCiConfig, profileJobs } from './desk-ci.mjs';
import { cacheDir, repoRoot } from './desk-env.mjs';
import { rerunFixed } from './failure-class.mjs';
import {
  gh,
  jobAnnotations,
  jobsCache,
  readRunJobs,
  readWorkflows,
  runnerFault,
  workflowsCache,
} from './gate.mjs';

const [repo, branch, head] = process.argv.slice(2);
if (!repo || !branch || !/^[0-9a-f]{40}$/.test(head ?? '')) {
  console.error('usage: no-rerun.mjs <owner/repo> <base branch> <head sha>  (red checks on stdin)');
  process.exit(2);
}

let steps = [];
try {
  steps = parseCiConfig(execFileSync('git', ['-C', repoRoot(), 'show', `refs/remotes/origin/${branch}:${CI_CONFIG}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })).noRerunSteps;
} catch { /* no such file on the base: nothing listed */ }
if (!steps.length) process.exit(1);

const failing = readFileSync(0, 'utf8').split('\n').filter(Boolean).map((l) => { const [name, runId] = l.split('\t'); return { name, runId: runId || null }; });

// The jobs each of `names` waits on, at any depth, by name, from the workflow file holding all of them.
function needs(names) {
  for (const { text } of readWorkflows({ repo, ref: head, run: gh, cache: workflowsCache(cacheDir) })) {
    const jobs = new Map(profileJobs(text).jobs.map((j) => [j.job, j]));
    const byName = new Map([...jobs.values()].map((j) => [j.name, j]));
    if (!names.every((n) => byName.has(n))) continue;
    const under = (j, seen = new Set()) => {
      for (const id of j.needs) if (jobs.has(id) && !seen.has(id)) { seen.add(id); under(jobs.get(id), seen); }
      return seen;
    };
    return Object.fromEntries(names.map((n) => [n, [...under(byName.get(n))].map((id) => jobs.get(id).name)]));
  }
  return {};
}
// The answer is kept a few minutes (gate.mjs jobsCache), so a driver that finds the PR as it was asks
// GitHub once, not every loop. A read that failed throws, and is not kept.
const orThrow = (x, what) => { if (!x) throw new Error(`${what} not read`); return x; };
let answer;
try {
  const cache = jobsCache(cacheDir);
  const key = `no-rerun:${repo}@${head}:${JSON.stringify([steps, failing])}`;
  answer = cache.get(key);
  if (answer === undefined) {
    answer = rerunFixed(failing, steps, {
      jobs: (id) => orThrow(readRunJobs(repo, id), `run ${id}'s jobs`),
      needs,
      ended: (j) => !!runnerFault(orThrow(jobAnnotations(repo, j.id), `job ${j.id}'s annotations`), j),
    });
    cache.set(key, answer);
    cache.save();
  }
} catch { answer = null; }
if (!answer) process.exit(1);
for (const x of answer) console.log(`${x.name}\t${x.step ? `failed at "${x.step}"` : `reports ${x.reports}`}`);
