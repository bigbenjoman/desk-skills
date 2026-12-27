// What an offline self-hosted runner holds up. health.mjs asks whether a stuck job's runner is one a §4
// Required check needs, which pauses the repo's merges; the pass asks whether a draft's check waits on one
// (undraft.mjs undraftCall); needs-you lists one item per runner (needs-you-runners.mjs).
import { HOSTED_LABEL, profileJobs } from './desk-ci.mjs';
import { readRunnerRecord, runnerFile } from './run-lists.mjs';

export const lowered = (labels) => [].concat(labels ?? []).map((l) => String(l?.name ?? l).toLowerCase());
export const selfHosted = (labels) => labels.length > 0 && !labels.every((l) => HOSTED_LABEL.test(l));
// Whether runner `r` ({ status, labels }, labels lowercased) carries every label in `labels`, and whether
// one of `runners` that does is online.
export const runnerFits = (r, labels) => labels.every((l) => r.labels.includes(l));
export const runnerOnline = (runners, labels) => runners.some((r) => r.status === 'online' && runnerFits(r, labels));

// The Actions job `job` ({ labels, created_at, runner_name }) a check reports, against the repo's `runners`:
// null for a job no self-hosted runner takes, or where either is unread, else { labels, since (when it was
// queued), offline (no online runner takes it), ran (a runner once took it) }.
export function runnerWait(job, runners) {
  const labels = lowered(job?.labels);
  if (!Array.isArray(runners) || !selfHosted(labels)) return null;
  return { labels: labels.join(', '), since: job.created_at ?? null, offline: !runnerOnline(runners, labels), ran: !!job.runner_name };
}

// Whether the check `check` is one a job named `name` in its workflow file reports: the name, a matrix leg
// of it or a job of the workflow it calls. One with an expression matches on the text before it, so a
// name that is all expression matches every check.
const reports = (check, name) => {
  const expr = name.indexOf('${{');
  return expr >= 0 ? check.startsWith(name.slice(0, expr)) : check === name || check.startsWith(`${name} (`) || check.startsWith(`${name} / `); // cut-ok: to an expression's position
};

// Whether one of the checks `required` is the Actions job named `job`, or finishes only after it by the
// `needs:` of the workflow `file` it ran in and of each local workflow that one calls, from
// `workflows` ([{ file, text }]). Null where they do not say: a file or job not found there, or a required
// check inside a workflow of another repo.
export function requiredNeeds(job, file, required, workflows) {
  if (required.includes(job)) return true;
  const texts = new Map((workflows ?? []).map((w) => [w.file, w.text]));
  const within = (path, name, prefix) => {
    if (!texts.has(path)) return null;
    let rows;
    try { rows = profileJobs(texts.get(path)).jobs; } catch { return null; }
    const checks = required.filter((c) => c.startsWith(prefix)).map((c) => c.slice(prefix.length)); // cut-ok: past a prefix it starts with
    // A name that is all expression could be any job's, so one is never taken as this job's.
    const own = rows.filter((r) => !r.name.startsWith('${{') && reports(name, r.name));
    if (!own.length) return null;
    let unread = false;
    for (const r of own.filter((x) => name.startsWith(`${x.name} / `))) {
      const under = `${r.name} / `;
      const inner = r.calls ? within(r.calls.slice(2).replace(/@.*$/, ''), name.slice(under.length), `${prefix}${under}`) : null; // cut-ok: past a prefix it starts with
      if (inner) return true;
      if (inner === null && checks.some((c) => c.startsWith(under))) unread = true;
    }
    const after = new Set(own.map((r) => r.job));
    for (let grew = true; grew;) {
      grew = false;
      for (const r of rows) if (!after.has(r.job) && r.needs.some((id) => after.has(id))) { after.add(r.job); grew = true; }
    }
    const waiting = rows.filter((r) => after.has(r.job) && !own.includes(r));
    if (waiting.some((r) => checks.some((c) => reports(c, r.name)))) return true;
    return unread ? null : false;
  };
  return within(String(file ?? '').replace(/@.*$/, ''), job, '');
}

// The missing runners health.mjs last found for the repo of batch state `state`, kept in its runner.json
// as `offline`, one per label set: { labels, required, runner, names, since, jobs: [{ job, workflow, run,
// prs, since }] }. None where that read is `maxAgeMs` old or more.
export function missingRunners(state, { maxAgeMs, now = Date.now() }) {
  const rec = readRunnerRecord(runnerFile(state));
  return Array.isArray(rec?.offline) && now - Date.parse(rec.offline_at ?? '') < maxAgeMs ? rec.offline : [];
}
