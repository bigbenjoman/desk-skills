#!/usr/bin/env node
// A repo's AWS fallback: the repo variable DESK_AWS_FALLBACK, which every AWS job's runs-on reads, so
// at `on` the repo's CI runs on GitHub-hosted runners. Everything goes through `gh api`.
//   node aws-fallback.mjs watch
// The watchdog (.github/workflows/aws-fallback-watch.yml, dispatched by hand here, or called every
// 10 minutes from a workflow in another repo, which is then GITHUB_REPOSITORY and holds the issues). For each repo in
// DESK_AWS_WATCHED_REPOS (comma-separated owner/name) it reads the AWS runner labels the repo's
// .github/desk-ci.yml declares at its default branch. A repo with a job queued on one of them for over
// 15 minutes gets its fallback turned on, an issue in this repo naming it, the time and the oldest
// queued job, and then every run with a job queued on one cancelled and its cancelled jobs re-run; a
// comment on the issue names any run not re-run. A repo whose fallback is on already is left as
// it is, and gets an issue only when none was opened since the fallback went on. One that declares no
// labels, or whose file cannot be read, is never changed. Each watched repo is read with its owner's
// GitHub App installation token, APP_TOKEN_<OWNER> (appTokenVar), and a repo whose owner has none is
// left unchecked; FALLBACK_TOKEN only writes (the variable, cancels and re-runs); GH_TOKEN opens the
// issue in GITHUB_REPOSITORY. A read GitHub answers with a 5xx or a reply that is not JSON is tried
// again, up to READ_RETRIES times; a run's jobs still unreadable after that leave the repo unchecked
// and unchanged, without failing the run. Exit 1 when a repo could not be read or fully handled.
//   node aws-fallback.mjs off --repo owner/name
// Deletes the repo's DESK_AWS_FALLBACK and reads it back, so its next runs queue for its AWS runners.
//   node aws-fallback.mjs status [--repo owner/name]
// Whether each repo's fallback is on and since when (the variable's updated_at), and when the
// watchdog in its home last ran. Without --repo, every repo the home watches. The home is §4 AWS
// fallback watch home (watchHome), whose aws-fallback-watch.yml runs the watch or calls this repo's.
// Where that is HOME_REPO, which has no schedule, it says so and names the row.
// desk-ci.mjs runs off and status as `desk-ci.mjs aws-fallback off|status`.
//   node aws-fallback.mjs overflow
// The other way round, for GITHUB_REPOSITORY alone (.github/workflows/ci-overflow.yml, every 10
// minutes on the repo's AWS label): when a job queued on a GitHub-hosted ubuntu label has waited over
// 10 minutes with at least 6 such jobs queued, it turns the repo variable DESK_CI_OVERFLOW on, which
// tests.yml's and base-tests.yml's runs-on read to pick the AWS label its .github/desk-ci.yml declares,
// and restarts those workflows' runs that have a hosted job queued and none in progress. Once no job
// has been queued over 3 minutes for 30 minutes, or the day's AWS minutes (UTC) pass the cap
// (DESK_CI_OVERFLOW_CAP, default 10,000), it turns it off again, the latter with an issue. Runs and
// jobs are read with GH_TOKEN, which opens the issue; the variables, cancels and re-runs need
// OVERFLOW_TOKEN, a fine-grained token with Variables and Actions write on that repo alone.
import { realpathSync, readFileSync, existsSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCiConfig, CI_CONFIG, ghCall, awsSet, readJobs } from './desk-ci.mjs';
import { configValue } from './desk-env.mjs';
import { ROWS } from './config-schema.mjs';

export const FALLBACK_VAR = 'DESK_AWS_FALLBACK';
export const WATCHED_VAR = 'DESK_AWS_WATCHED_REPOS';
const WATCHDOG = 'aws-fallback-watch.yml';
export const HOME_REPO = ROWS.find((e) => e.id === 'aws-watch-home').default;
export const STUCK_MS = 15 * 60e3;
const ISSUE_PAGES = 20;
const CANCEL_POLLS = 20;
const POLL_MS = 3000;
const REPO = /^[\w.-]+\/[\w.-]+$/;

export const READ_RETRIES = 2;
export const RETRY_MS = 2000;

const msg = (e) => String(e?.message ?? e).trim().split('\n')[0];
const ghApi = (token) => (path, opts = {}) => ghCall(path, { ...opts, token });

// A reply GitHub broke rather than refused: a 5xx, or one cut short so that gh (Go's "unexpected end
// of JSON input", "invalid character …") or ghCall's JSON.parse could not read it. Each phrase holds a
// space, so the request path in ghCall's message (`acme/json`) never matches one.
const UNPARSED = /end of JSON input|JSON at position|is not valid JSON|invalid character/i;
export const badReply = (e) => e?.status >= 500 || (!e?.status && UNPARSED.test(String(e?.message ?? '')));

// `read`, tried again up to READ_RETRIES times on a bad reply, RETRY_MS longer before each try.
export const retrying = (read, sleep) => (path, opts) => {
  for (let i = 0; ; i++) {
    try { return read(path, opts); } catch (e) {
      if (i >= READ_RETRIES || !badReply(e)) throw e;
      sleep(RETRY_MS * (i + 1));
    }
  }
};

// The environment variable holding an owner's App installation token: APP_TOKEN_SOPHOS_EDUCATION for Sophos-Education.
export const appTokenVar = (owner) => `APP_TOKEN_${owner.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

// DESK_AWS_WATCHED_REPOS's value -> { repos: owner/name each once, bad: entries that are not one }.
export function watchedRepos(value) {
  const items = String(value ?? '').split(/[\s,]+/).filter(Boolean);
  return { repos: [...new Set(items.filter((r) => REPO.test(r)))], bad: items.filter((r) => !REPO.test(r)) };
}

// A job label set runs on the repo's AWS runners when it holds a declared label or its -on-demand
// twin, matched as desk-ci.mjs's ci-lint and classify match them.
export const onAws = (labels, aws) => {
  const set = awsSet(aws);
  return (labels ?? []).some((l) => typeof l === 'string' && set.has(l.trim().toLowerCase()));
};
const queuedAt = (j) => Date.parse(j.created_at ?? j.started_at);

// The jobs of a repo's unfinished runs -> { oldest: the job queued longest on an AWS label, when that
// is over STUCK_MS, else null; runs: the id of every run with a job queued on an AWS label }.
export function queuedAws(jobs, aws, now) {
  const queued = jobs.filter((j) => j.status === 'queued' && onAws(j.labels, aws));
  const stuck = queued.filter((j) => now - queuedAt(j) > STUCK_MS).sort((a, b) => queuedAt(a) - queuedAt(b));
  return { oldest: stuck[0] ?? null, runs: [...new Set(queued.map((j) => j.run_id))] };
}

// The AWS runner labels the repo's desk-ci.yml declares at its default branch. Throws when it cannot be read.
function readLabels(api, repo) {
  const file = api(`repos/${repo}/contents/${CI_CONFIG}`);
  if (typeof file?.content !== 'string') throw new Error(`${CI_CONFIG} is not a file`);
  return parseCiConfig(Buffer.from(file.content, 'base64').toString('utf8')).awsLabels;
}

// -> { on, value, updatedAt }; value null when the repo has no such variable.
function readFallback(api, repo, name = FALLBACK_VAR) {
  try {
    const v = api(`repos/${repo}/actions/variables/${name}`);
    return { on: v.value === 'on', value: v.value, updatedAt: v.updated_at ?? null };
  } catch (e) {
    if (e.status === 404) return { on: false, value: null, updatedAt: null };
    throw e;
  }
}

// Sets a variable read as `cur` (readFallback) to `value`: created when it does not exist yet.
function setVar(api, repo, name, cur, value) {
  const body = { name, value };
  if (cur.value == null) api(`repos/${repo}/actions/variables`, { method: 'POST', body });
  else api(`repos/${repo}/actions/variables/${name}`, { method: 'PATCH', body });
}
const turnOn = (api, repo, cur) => setVar(api, repo, FALLBACK_VAR, cur, 'on');

// The repo's queued and in-progress runs, each with its jobs. -> [{ run, jobs }]. A jobs read that
// throws carries the run's id as the error's `run`.
function liveRuns(read, repo) {
  const live = ['queued', 'in_progress'].flatMap((s) => read(`repos/${repo}/actions/runs?status=${s}&per_page=100`)?.workflow_runs ?? []);
  return live.map((run) => {
    try { return { run, jobs: read(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`)?.jobs ?? [] }; } catch (e) {
      e.run = run.id;
      throw e;
    }
  });
}

// Cancels a run and, once it has finished, re-runs its cancelled jobs (and only those, so a job that
// already passed does not run twice), so they pick their runners again. `budget.polls`, shared across
// a caller's restarts, caps their waits together. -> 'rerun'; 'pending' when it was cancelled but not
// re-run (not finished in time, or the re-run failed); 'failed' when not cancelled.
function restart(read, write, repo, id, sleep, log, budget = { polls: Infinity }) {
  try { write(`repos/${repo}/actions/runs/${id}/cancel`, { method: 'POST' }); } catch (e) {
    if (e.status !== 409) { log(`${repo}: run ${id} could not be cancelled: ${msg(e)}`); return 'failed'; }
  }
  try {
    for (let i = 0; i < CANCEL_POLLS; i++) {
      if (read(`repos/${repo}/actions/runs/${id}`).status === 'completed') {
        write(`repos/${repo}/actions/runs/${id}/rerun-failed-jobs`, { method: 'POST' });
        log(`${repo}: run ${id} cancelled and its cancelled jobs re-run`);
        return 'rerun';
      }
      if (budget.polls-- <= 0) break;
      sleep(POLL_MS);
    }
    log(`${repo}: run ${id} cancelled but not finished in time, so not re-run`);
  } catch (e) {
    log(`${repo}: run ${id} cancelled but not re-run: ${msg(e)}`);
  }
  return 'pending';
}

const issueTitle = (repo) => `AWS fallback on for ${repo}`;
const offHint = (repo) => `Back to AWS once its runners work: \`node ~/.claude/desk/bin/desk-ci.mjs aws-fallback off --repo ${repo}\`. Where it stands: \`node ~/.claude/desk/bin/desk-ci.mjs aws-fallback status\`.\n`;

// The issue for a repo whose fallback the watchdog turned on. -> { title, body }
export function fallbackIssue({ repo, at, job, runs }) {
  const since = job.created_at ?? job.started_at;
  return {
    title: issueTitle(repo),
    body: `${repo}'s AWS runners stopped taking jobs, so the watchdog turned its AWS fallback on at ${at}: its CI runs on GitHub-hosted runners until you turn it off.\n\n`
      + `Oldest queued job: **${job.name}** on ${(job.labels ?? []).join(', ')}, queued since ${since}: ${job.html_url ?? `run ${job.run_id}`}\n\n`
      + `Runs being cancelled and their cancelled jobs re-run: ${runs.join(', ') || 'none'}. A comment here names any not re-run.\n\n`
      + offHint(repo),
  };
}

// Opens `issue` in `home`. -> its number, or null when it could not be opened (logged).
function openIssue(issueApi, home, repo, issue, log) {
  try {
    const n = issueApi(`repos/${home}/issues`, { method: 'POST', body: issue })?.number ?? null;
    log(`${repo}: opened issue #${n}`);
    return n;
  } catch (e) { log(`${repo}: could not open its issue: ${msg(e)}`); return null; }
}

// A fallback that is on already: opens an issue only when none was opened since it went on (the
// watchdog's own failed to open, or someone turned it on by hand). -> true when nothing is missing.
function ensureIssue(issueApi, home, repo, cur, log) {
  // Issues and PRs come newest first, so page on until one was opened before the fallback went on.
  const after = cur.updatedAt ? Date.parse(cur.updatedAt) : -Infinity;
  const since = cur.updatedAt ? `&since=${encodeURIComponent(cur.updatedAt)}` : '';
  try {
    for (let page = 1; page <= ISSUE_PAGES; page++) {
      const issues = issueApi(`repos/${home}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}${since}`) ?? [];
      if (issues.some((i) => i.title === issueTitle(repo) && !i.pull_request && Date.parse(i.created_at) >= after)) return true;
      if (issues.length < 100 || Date.parse(issues.at(-1).created_at) < after) break;
      if (page === ISSUE_PAGES) { log(`${repo}: over ${ISSUE_PAGES * 100} issues in ${home} since its fallback went on, none checked further`); return false; }
    }
  } catch (e) { log(`${repo}: cannot read ${home}'s issues: ${msg(e)}`); return false; }
  const body = `${repo}'s AWS fallback has been on since ${cur.updatedAt ?? 'an unknown time'}, and no issue said so: its CI runs on GitHub-hosted runners until you turn it off.\n\n${offHint(repo)}`;
  return openIssue(issueApi, home, repo, { title: issueTitle(repo), body }, log) != null;
}

// One watched repo, read with `read` and written with `write`. -> true when it was read and fully handled.
function watchRepo({ read, write, issueApi, home, repo, now, sleep, log }) {
  let aws;
  try { aws = readLabels(read, repo); } catch (e) {
    log(`${repo}: unchanged, cannot read its ${CI_CONFIG}: ${msg(e)}`);
    return false;
  }
  if (!aws.length) { log(`${repo}: unchanged, its ${CI_CONFIG} declares no aws-runner-labels`); return true; }
  let oldest, runs;
  try {
    const cur = readFallback(read, repo);
    if (cur.on) {
      log(`${repo}: AWS fallback on since ${cur.updatedAt ?? 'an unknown time'}, left on`);
      return ensureIssue(issueApi, home, repo, cur, log);
    }
    const jobs = liveRuns(read, repo).flatMap(({ run, jobs: js }) => js.map((j) => ({ run_id: run.id, ...j })));
    ({ oldest, runs } = queuedAws(jobs, aws, now));
    if (!oldest) { log(`${repo}: unchanged, no job queued on ${aws.join(', ')} for over ${STUCK_MS / 60e3} minutes`); return true; }
    turnOn(write, repo, cur);
  } catch (e) {
    if (e.run != null && badReply(e)) {
      log(`${repo}: unchecked, run ${e.run}'s jobs unreadable after ${READ_RETRIES + 1} tries, fallback unchanged: ${msg(e)}`);
      return true;
    }
    log(`${repo}: unchanged, ${msg(e)}`);
    return false;
  }
  log(`${repo}: AWS fallback turned on: ${oldest.name} queued since ${oldest.created_at ?? oldest.started_at}`);
  const n = openIssue(issueApi, home, repo, fallbackIssue({ repo, at: new Date(now).toISOString(), job: oldest, runs }), log);
  const left = runs.filter((id) => restart(read, write, repo, id, sleep, log) !== 'rerun');
  if (left.length && n != null) {
    try {
      issueApi(`repos/${home}/issues/${n}/comments`, { method: 'POST', body: { body: `Not re-run (the cancel or the re-run failed, or the cancel had not finished; the watchdog's log says which): ${left.join(', ')}. Cancel and re-run them by hand.` } });
    } catch (e) { log(`${repo}: could not comment on issue #${n}: ${msg(e)}`); }
  }
  return n != null && !left.length;
}

// The watchdog's run. `apiFor(token)` is the API called with that token. -> its exit code.
export function watch({ env, apiFor, issueApi, now, sleep, log }) {
  const { repos, bad } = watchedRepos(env[WATCHED_VAR]);
  let code = 0;
  for (const b of bad) { log(`${b}: not an owner/name in ${WATCHED_VAR}, skipped`); code = 1; }
  if (!repos.length) { log(`no repos watched: ${WATCHED_VAR} is empty`); return code; }
  if (!env.FALLBACK_TOKEN) { log(`no token to write to the watched repos: set the DESK_AWS_FALLBACK_TOKEN secret (${repos.join(', ')} unchecked)`); return 1; }
  const write = apiFor(env.FALLBACK_TOKEN);
  for (const repo of repos) {
    const owner = repo.split('/')[0];
    const token = env[appTokenVar(owner)];
    if (!token) {
      log(`${repo}: unchecked, no GitHub App token for ${owner} in ${appTokenVar(owner)}: the App is not installed on ${owner}, or the workflow did not mint its token`);
      code = 1;
      continue;
    }
    if (!watchRepo({ read: retrying(apiFor(token), sleep), write, issueApi, home: env.GITHUB_REPOSITORY, repo, now, sleep, log })) code = 1;
  }
  return code;
}

// ---- overflow: GitHub-hosted to AWS while the hosted queue is long ---------------------------------
export const OVERFLOW_VAR = 'DESK_CI_OVERFLOW';
export const STATE_VAR = 'DESK_CI_OVERFLOW_STATE';
export const OVERFLOW_WAIT_MS = 10 * 60e3;
export const OVERFLOW_MIN_QUEUED = 6;
export const DRAIN_MS = 30 * 60e3;
// An AWS runner takes a minute or two to boot, so a job queued that long is not a queue.
export const BOOT_MS = 3 * 60e3;
export const DEFAULT_CAP = 10000;
// The workflows whose runs-on reads DESK_CI_OVERFLOW, and the check's own, which runs on AWS too.
export const OVERFLOW_WORKFLOWS = ['tests.yml', 'base-tests.yml'];
const CHECK_WORKFLOW = 'ci-overflow.yml';
const RUN_PAGES = 10;
// The cancel polls one check spends across all its restarts: 5 minutes, half ci-overflow.yml's 10-minute
// timeout, so the check ends and saves what it left for the next one.
export const OVERFLOW_POLLS = 100;
const UBUNTU = /^ubuntu-/i;
const onUbuntu = (labels) => (labels ?? []).some((l) => typeof l === 'string' && UBUNTU.test(l.trim()));
const fileOf = (run) => basename(String(run.path ?? '').replace(/@.*$/, ''));
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

// The live runs (liveRuns) read against the overflow rules. -> { oldest: the hosted job queued
// longest, queued: how many hosted jobs are queued, trigger: whether that is a queue to overflow,
// restart: the OVERFLOW_WORKFLOWS runs with a hosted job queued and none in progress (so no started
// job loses its work), drained: no job on any label queued over BOOT_MS }. A hosted job is one on a
// GitHub-hosted ubuntu label: macOS queues on its own 5-job limit, which AWS does not relieve.
export function overflowQueue(live, aws, now) {
  const hosted = (j) => j.status === 'queued' && onUbuntu(j.labels) && !onAws(j.labels, aws);
  const jobs = live.flatMap((r) => r.jobs);
  const queued = jobs.filter(hosted).sort((a, b) => queuedAt(a) - queuedAt(b));
  const oldest = queued[0] ?? null;
  return {
    oldest,
    queued: queued.length,
    trigger: !!oldest && now - queuedAt(oldest) > OVERFLOW_WAIT_MS && queued.length >= OVERFLOW_MIN_QUEUED,
    restart: live.filter((r) => OVERFLOW_WORKFLOWS.includes(fileOf(r.run)) && r.jobs.some(hosted) && !r.jobs.some((j) => j.status === 'in_progress')).map((r) => r.run.id),
    drained: !jobs.some((j) => j.status === 'queued' && now - queuedAt(j) > BOOT_MS),
  };
}

// The minutes `jobs` ran on an AWS label inside [from, to): each job once by id, from its start to its
// end (or `to`, still running).
export function awsMinutes(jobs, aws, from, to) {
  const seen = new Set();
  let ms = 0;
  for (const j of jobs) {
    if (seen.has(j.id) || !j.started_at || !onAws(j.labels, aws)) continue;
    seen.add(j.id);
    const end = Math.min(j.completed_at ? Date.parse(j.completed_at) : to, to);
    ms += Math.max(0, end - Math.max(Date.parse(j.started_at), from));
  }
  return ms / 60e3;
}

// Today's (UTC) AWS minutes across the runs of OVERFLOW_WORKFLOWS and the check, created since the
// day before (a job waits at most a day to start). A completed run is read once per attempt: `cache`
// ({ "<run id>": "<attempt>:<minutes>" }, today's) keeps it, so a re-run, a new attempt, is read
// again with every attempt's jobs. -> { minutes, runs: the cache for the next check }
function dayMinutes(read, repo, aws, cache, now) {
  const from = Date.parse(`${dayOf(now)}T00:00:00Z`);
  const since = dayOf(from - 86400e3);
  const runs = {};
  let minutes = 0;
  for (const wf of [...OVERFLOW_WORKFLOWS, CHECK_WORKFLOW]) {
    for (let page = 1; page <= RUN_PAGES; page++) {
      const list = read(`repos/${repo}/actions/workflows/${wf}/runs?created=%3E%3D${since}&per_page=100&page=${page}`)?.workflow_runs ?? [];
      for (const r of list) {
        const attempt = String(r.run_attempt ?? 1);
        const [was, m] = String(cache[r.id] ?? '').split(':');
        if (r.status === 'completed' && was === attempt) { runs[r.id] = cache[r.id]; minutes += Number(m) || 0; continue; }
        const jobs = readJobs(read, repo, r.id);
        if (!jobs) throw new Error(`cannot read the jobs of run ${r.id}`);
        const got = awsMinutes(jobs, aws, from, now);
        if (r.status === 'completed') runs[r.id] = `${attempt}:${Math.round(got * 100) / 100}`;
        minutes += got;
      }
      if (list.length < 100) break;
    }
  }
  return { minutes, runs };
}

// DESK_CI_OVERFLOW_STATE's value -> { day, runs, drained, pending }; anything unreadable starts afresh.
function readState(value, now) {
  let s;
  try { s = JSON.parse(value ?? ''); } catch { s = null; }
  const today = s?.day === dayOf(now);
  return {
    runs: today && s.runs && typeof s.runs === 'object' ? s.runs : {},
    drained: typeof s?.drained === 'string' ? s.drained : null,
    pending: Array.isArray(s?.pending) ? s.pending.filter(Number.isSafeInteger) : [],
  };
}

// The runs an earlier check cancelled but could not re-run (restart's 'pending'), each tried again: its
// cancelled jobs re-run once it has finished cancelled, unless a newer run of its workflow on its branch
// has replaced it (re-running it would cancel that one); dropped once it finished any other way.
// -> { pending: the ids still waiting, failed: whether a read or re-run failed }
function retryPending(read, write, repo, ids, log) {
  let failed = false;
  const pending = ids.filter((id) => {
    try {
      const run = read(`repos/${repo}/actions/runs/${id}`);
      if (run.status !== 'completed') return true;
      if (run.conclusion !== 'cancelled') { log(`${repo}: run ${id} finished ${run.conclusion}, nothing to re-run`); return false; }
      const newest = read(`repos/${repo}/actions/workflows/${run.workflow_id}/runs?branch=${encodeURIComponent(run.head_branch ?? '')}&event=${run.event}&per_page=1`)?.workflow_runs?.[0];
      if (newest && newest.id !== id) { log(`${repo}: run ${id} not re-run: run ${newest.id} has replaced it`); return false; }
      write(`repos/${repo}/actions/runs/${id}/rerun-failed-jobs`, { method: 'POST' });
      log(`${repo}: run ${id}, cancelled by an earlier check, has its cancelled jobs re-run`);
      return false;
    } catch (e) {
      if (e.status === 404) { log(`${repo}: run ${id} is gone, nothing to re-run`); return false; }
      log(`${repo}: run ${id} still not re-run: ${msg(e)}`);
      failed = true;
      return true;
    }
  });
  return { pending, failed };
}

// DESK_CI_OVERFLOW_CAP's value -> the cap in minutes: DEFAULT_CAP when unset or not a positive number.
export function capOf(value, log = () => {}) {
  if (value == null || !String(value).trim()) return DEFAULT_CAP;
  const n = Number(String(value).trim());
  if (Number.isFinite(n) && n > 0) return n;
  log(`DESK_CI_OVERFLOW_CAP is ${value}, not a positive number of minutes: the default ${DEFAULT_CAP} applies`);
  return DEFAULT_CAP;
}

// The issue when the day's AWS minutes turned overflow off. -> { title, body }
export function capIssue({ repo, day, minutes, cap }) {
  return {
    title: `CI overflow off for ${repo}: over the daily AWS cap on ${day}`,
    body: `${repo} ran ${Math.round(minutes)} minutes on its AWS runners on ${day} (UTC), over the cap of ${cap}, so the overflow check turned ${OVERFLOW_VAR} off: its tests run on GitHub-hosted runners however long they queue, until the next UTC day.\n\n`
      + `A pull request labelled \`ci:aws\` still runs on AWS. The cap is the repo variable \`DESK_CI_OVERFLOW_CAP\` (minutes a day, default ${DEFAULT_CAP}); raise it and the next check may turn overflow on again today.\n`,
  };
}

const ago = (ms) => `${Math.round(ms / 60e3)} minutes`;

// The overflow check's run, for env.GITHUB_REPOSITORY. `aws` is its declared AWS runner labels. -> exit code
export function overflow({ env, read, write, issueApi, aws, now, sleep, log }) {
  const repo = env.GITHUB_REPOSITORY;
  if (!REPO.test(repo ?? '')) { log('no repo to check: GITHUB_REPOSITORY is not owner/name'); return 1; }
  if (!aws.length) { log(`${repo}: unchanged, its ${CI_CONFIG} declares no aws-runner-labels to overflow to`); return 1; }
  if (!env.OVERFLOW_TOKEN) { log(`${repo}: unchanged, no token to write its variables: set the DESK_CI_OVERFLOW_TOKEN secret`); return 1; }
  const cap = capOf(env.DESK_CI_OVERFLOW_CAP, log);
  let fallback, cur, stateVar, state, q, usage;
  try {
    fallback = readFallback(write, repo);
    cur = readFallback(write, repo, OVERFLOW_VAR);
    stateVar = readFallback(write, repo, STATE_VAR);
    state = readState(stateVar.value, now);
    q = overflowQueue(liveRuns(read, repo), aws, now);
    usage = dayMinutes(read, repo, aws, state.runs, now);
  } catch (e) { log(`${repo}: unchanged, ${msg(e)}`); return 1; }
  if (fallback.on) {
    log(`${repo}: unchanged, its AWS fallback is on, so no job runs on AWS`);
    if (!state.pending.length) return 0;
    // Runs an earlier check cancelled still re-run: their jobs now go to GitHub-hosted runners.
    const r = retryPending(read, write, repo, state.pending, log);
    try { setVar(write, repo, STATE_VAR, stateVar, JSON.stringify({ day: dayOf(now), runs: state.runs, drained: state.drained, pending: r.pending })); } catch (e) { log(`${repo}: could not save ${STATE_VAR}: ${msg(e)}`); return 1; }
    return r.failed ? 1 : 0;
  }
  const day = dayOf(now);
  const used = `${Math.round(usage.minutes)} of ${cap} AWS minutes used on ${day}`;
  const next = { day, runs: usage.runs, drained: null, pending: [] };
  let code = 0;
  if (state.pending.length) {
    const r = retryPending(read, write, repo, state.pending, log);
    next.pending = r.pending;
    if (r.failed) code = 1;
  }
  try {
    if (cur.on && usage.minutes > cap) {
      write(`repos/${repo}/actions/variables/${OVERFLOW_VAR}`, { method: 'DELETE' });
      log(`${repo}: overflow turned off: ${used}, over the cap`);
      if (openIssue(issueApi, repo, repo, capIssue({ repo, day, minutes: usage.minutes, cap }), log) == null) code = 1;
    } else if (cur.on && q.drained) {
      next.drained = state.drained ?? new Date(now).toISOString();
      if (now - Date.parse(next.drained) >= DRAIN_MS) {
        write(`repos/${repo}/actions/variables/${OVERFLOW_VAR}`, { method: 'DELETE' });
        log(`${repo}: overflow turned off: no job queued over ${ago(BOOT_MS)} since ${next.drained} (${used})`);
      } else log(`${repo}: overflow left on: drained since ${next.drained}, off after ${ago(DRAIN_MS)} (${used})`);
    } else if (cur.on) {
      log(`${repo}: overflow left on: a job is queued over ${ago(BOOT_MS)} (${used})`);
    } else if (!q.trigger) {
      log(`${repo}: overflow off: ${q.queued} hosted job(s) queued${q.oldest ? `, the oldest since ${q.oldest.created_at ?? q.oldest.started_at}` : ''}; it turns on at ${OVERFLOW_MIN_QUEUED} with one queued over ${ago(OVERFLOW_WAIT_MS)}`);
    } else if (usage.minutes > cap) {
      log(`${repo}: overflow not turned on: ${q.queued} hosted jobs queued, but ${used}, over the cap`);
    } else {
      setVar(write, repo, OVERFLOW_VAR, cur, 'on');
      log(`${repo}: overflow turned on: ${q.queued} hosted jobs queued, ${q.oldest.name} since ${q.oldest.created_at ?? q.oldest.started_at} (${used})`);
      // Every run about to be cancelled is saved first, so a check ended mid-loop (its job's timeout)
      // still leaves them for the next check to re-run; the save after the loop keeps only those not re-run.
      const kept = next.pending;
      const saved = JSON.stringify({ ...next, pending: [...new Set([...kept, ...q.restart])] });
      setVar(write, repo, STATE_VAR, stateVar, saved);
      stateVar = { ...stateVar, value: saved };
      const budget = { polls: OVERFLOW_POLLS };
      const left = [];
      for (const id of q.restart) {
        const r = restart(read, write, repo, id, sleep, log, budget);
        if (r === 'pending') left.push(id);
        else if (r === 'failed') code = 1;
      }
      next.pending = [...new Set([...kept, ...left])];
      if (left.length) log(`${repo}: run(s) ${left.join(', ')} not re-run yet: each check tries again`);
    }
  } catch (e) { log(`${repo}: ${msg(e)}`); code = 1; }
  try { setVar(write, repo, STATE_VAR, stateVar, JSON.stringify(next)); } catch (e) { log(`${repo}: could not save ${STATE_VAR}: ${msg(e)}`); code = 1; }
  return code;
}

// -> exit code
export function off({ api, repo, log }) {
  const cur = readFallback(api, repo);
  if (cur.value == null) { log(`${repo}: AWS fallback already off (no ${FALLBACK_VAR} variable)`); return 0; }
  api(`repos/${repo}/actions/variables/${FALLBACK_VAR}`, { method: 'DELETE' });
  const after = readFallback(api, repo);
  if (after.value != null) { log(`${repo}: not off: ${FALLBACK_VAR} still reads back as ${after.value}`); return 1; }
  log(`${repo}: AWS fallback off, read back: its next runs queue for its AWS runners`);
  return 0;
}

// -> exit code
export function status({ api, repos, home = HOME_REPO, log }) {
  let code = 0;
  let list = repos;
  if (!list.length) {
    try { list = watchedRepos(api(`repos/${home}/actions/variables/${WATCHED_VAR}`).value).repos; } catch (e) {
      log(`cannot read ${home}'s ${WATCHED_VAR}: ${msg(e)}. Name a repo with --repo owner/name`);
      return 1;
    }
    if (!list.length) log(`${home} watches no repos (${WATCHED_VAR} is empty)`);
  }
  for (const repo of list) {
    try {
      const cur = readFallback(api, repo);
      if (cur.on) log(`${repo}: AWS fallback on since ${cur.updatedAt ?? 'an unknown time'}`);
      else log(`${repo}: AWS fallback off${cur.value == null ? '' : ` (${FALLBACK_VAR}=${cur.value} since ${cur.updatedAt ?? 'an unknown time'})`}`);
    } catch (e) { log(`${repo}: cannot read ${FALLBACK_VAR}: ${msg(e)}`); code = 1; }
  }
  try {
    const last = api(`repos/${home}/actions/workflows/${WATCHDOG}/runs?per_page=1`)?.workflow_runs?.[0];
    log(last ? `watchdog last ran ${last.created_at} (${last.conclusion ?? last.status}): ${last.html_url}` : `watchdog has not run on ${home}`);
  } catch (e) { log(`cannot read the watchdog's runs on ${home}: ${msg(e)}`); code = 1; }
  if (home === HOME_REPO) log(`${home} runs the watchdog only when dispatched by hand: set §4 AWS fallback watch home to the repo that runs it on a schedule, to read that repo's`);
  return code;
}

// The watchdog's home: §4 AWS fallback watch home, read with `read`, else HOME_REPO where the row is
// unset or there is no config to read. -> owner/name; throws on a value that is not one.
export function watchHome(read = () => configValue('aws-watch-home')) {
  let v;
  try { v = read(); } catch { v = null; }
  if (v == null || !String(v).trim()) return HOME_REPO;
  if (!REPO.test(String(v).trim())) throw new Error(`§4 AWS fallback watch home wants owner/name, not ${v}`);
  return String(v).trim();
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const USAGE = 'usage: aws-fallback.mjs watch | overflow | off --repo owner/name | status [--repo owner/name]';

// The AWS runner labels the checkout's .github/desk-ci.yml declares: none without one.
const ownLabels = () => (existsSync(CI_CONFIG) ? parseCiConfig(readFileSync(CI_CONFIG, 'utf8')).awsLabels : []);

// What each subcommand runs, given the environment, its --repo and the line writer. -> exit code
export const SUBCOMMANDS = {
  watch: ({ env, log }) => watch({ env, apiFor: ghApi, issueApi: ghApi(), now: Date.now(), sleep: sleepMs, log }),
  overflow: ({ env, log }) => overflow({ env, read: ghApi(), write: ghApi(env.OVERFLOW_TOKEN), issueApi: ghApi(), aws: ownLabels(), now: Date.now(), sleep: sleepMs, log }),
  off({ repo, log }) {
    if (!repo) { console.error('usage: aws-fallback off --repo owner/name'); return 2; }
    return off({ api: ghApi(), repo, log });
  },
  status({ repo, log }) {
    let home;
    try { home = watchHome(); } catch (e) { console.error(msg(e)); return 2; }
    return status({ api: ghApi(), repos: repo ? [repo] : [], home, log });
  },
};

// The CLI, for this file and desk-ci.mjs. -> exit code
export function cli(args, env = process.env) {
  const [cmd, ...rest] = args;
  const flag = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? null : rest[i + 1] ?? ''; };
  const log = (l) => console.log(l);
  const repo = flag('repo');
  if (repo != null && !REPO.test(repo)) { console.error(`--repo wants owner/name, not ${repo}`); return 2; }
  if (Object.hasOwn(SUBCOMMANDS, cmd)) return SUBCOMMANDS[cmd]({ env, repo, log });
  console.error(USAGE);
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  try { process.exitCode = cli(process.argv.slice(2)); } catch (e) { console.error(msg(e)); process.exitCode = 2; }
}
