// The red-main alarm (.github/workflows/ci-main-red.yml), the macOS lane's nightly gate
// (.github/workflows/nightly-macos.yml), and the slow and flaky suite issues of tests.yml's record
// job. All go through gh, with GH_REPO set.
//
// A lane is red while:
//   tests - its latest finished push run on main failed (failure, timed_out or startup_failure); a
//           cancelled or skipped run says nothing about the code;
//   macOS - its latest run on main that ran the suite failed or was cancelled (a cancelled run is
//           usually the job timeout, which GitHub reports as cancelled), or its latest such run that
//           was not cancelled is more than STALE_MS old with no run on main queued or in progress. A run that passed with only its plan job
//           run (the schedule, skipping the suite because main's head was already tested) counts as no
//           result, nor does a run cancelled before any shard started (a waiting run a newer one replaced);
//           a skip on the commit that latest run tested keeps the lane fresh. A red run's line names
//           the commits since the last green run, each run by the commit its shards tested. A first attempt
//           in which every shard passed but those cancelled at their time limit is not judged for
//           RERUN_WAIT_MS after its last shard ended: the auto-release re-runs those shards once
//           (desk/bin/maintenance.mjs rerunTimedOut). Meanwhile the lane is as the run before it left it,
//           no comment is made for that attempt and an open issue is not closed. It is red once the
//           second attempt fails, or none has started in that time, read at the next run of the alarm.
// While one is red, one issue labelled ci-main-red is open and assigned to OWNER; it is commented when
// a run goes red, and commented and closed once every lane is green and fresh.
//
// CLI (from anywhere in the repo):
//   node tests/ci_main_red.mjs alarm
//     opens, updates or closes the issue. The run that triggered it, if any, comes from RUN_ID,
//     RUN_NAME, RUN_EVENT, RUN_URL, RUN_SHA, RUN_CONCLUSION, RUN_CREATED and RUN_ATTEMPT; OWNER is who
//     it is assigned to.
//   node tests/ci_main_red.mjs nightly-target --head <sha> [--github-output]
//     prints sha=<the newest main commit whose tests check passed>, or <sha>, main's head, where
//     none of the latest 20 push runs passed it: the commit a scheduled macOS run tests, so both lanes land on
//     one commit the auto-release can install.
//   node tests/ci_main_red.mjs nightly-due [--head <sha>] [--github-output]
//     prints due=true unless <sha>, the commit nightly-target picked, is the commit the macOS lane last
//     tested, green or red (a shard job's name ends `on <sha>`, else its run's head); --github-output
//     appends it to $GITHUB_OUTPUT.
//   node tests/ci_main_red.mjs suites <dir>
//     reads a tests push run's shard result files (<dir>/shard-<n>.txt, and
//     the bash 3.2 shards' <dir>/bash32-<n>.txt) and opens or comments one
//     issue labelled ci-slow naming each suite over its CPU budget, and one labelled ci-flaky naming
//     each that failed then passed its retry, each assigned to OWNER as the red-main issue is. Neither
//     turns main red, so neither is ever ci-main-red's. RUN_URL and RUN_SHA name the run.
//   node tests/ci_main_red.mjs fixture-dates
//     opens one issue labelled fixture-expiry, assigned to OWNER, naming each fixed timestamp the static
//     stage's dates check allows that goes off within 30 days (tests/fixture_dates.mjs expiring), or
//     extends the open one with a comment naming those it does not name yet (DS-1519). The tree read is
//     FIXTURE_DATES_ROOT, else this checkout; FIXTURE_DATES_NOW (ISO) stands in for the clock.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sleepSync } from '../desk/bin/dir-lock.mjs';
import { onlyTimedOut } from '../desk/bin/macos-shards.mjs';
import { expiring, futureStamps } from './fixture_dates.mjs';

// The lane runs every 6 hours, so two missed runs read stale.
const STALE_MS = 12 * 3600e3;
// How long a timed-out first attempt waits for its re-run to start: the re-run waits for any lane run in
// progress and the one queued behind it, about an hour each, then for a release step.
export const RERUN_WAIT_MS = 3 * 3600e3;
// The macOS runs the alarm reads, a page at a time: 500 is about 125 days of skips on a quiet main.
const MACOS_PAGES = [50, 500];
const LABEL = 'ci-main-red';
const IN_FLIGHT = new Set(['queued', 'in_progress', 'waiting', 'pending', 'requested']);
const FAILED = new Set(['failure', 'timed_out', 'startup_failure']);
const SILENT = new Set(['cancelled', 'skipped']);
const FIELDS = 'databaseId,conclusion,event,url,headSha,createdAt,attempt';

const at = (r) => Date.parse(r.createdAt);
const hours = (ms) => `${Math.floor(ms / 3600e3)} h`;
// The commit a run tested: a macOS run's `tested` (testedOf) where it was read, else its head.
const testedSha = (r) => r.tested ?? r.headSha;
const sha7 = (r) => String(testedSha(r) ?? '').slice(0, 7);
const short = (r) => `${r.conclusion} at ${sha7(r)} ${r.url}`;
const isRed = (r) => FAILED.has(r.conclusion) || r.conclusion === 'cancelled';

// The listed runs (newest first) with the run that triggered the alarm in its place: the listing may
// not show it yet, or not its conclusion.
export function withTrigger(runs, trigger) {
  if (!trigger) return runs;
  return [trigger, ...runs.filter((r) => r.databaseId !== trigger.databaseId)].sort((a, b) => at(b) - at(a));
}

// A macOS run that concluded success with no job run but its plan skipped the suite (the quiet-day gate).
export const PLAN_JOB = 'macOS plan';
export const ranSuite = (jobs) => jobs.some((j) => j.name !== PLAN_JOB && j.conclusion !== 'skipped');
// A cancelled macOS run whose shards never reached a runner (no steps), or that had no jobs at all: the
// waiting push run a newer push replaced in the shared concurrency group. It says nothing about the code.
// One cancelled at its time limit started its shards, and stays red.
export const shardStarted = (jobs) => jobs.some((j) => j.name !== PLAN_JOB && (j.steps?.length ?? 0) > 0);

// Whether a finished macOS run waits for the one re-run of its timed-out shards.
export const awaitsRerun = (r, jobs, now) => r.attempt === 1 && r.conclusion === 'cancelled' && onlyTimedOut(jobs)
  && now - Math.max(...jobs.map((j) => Date.parse(j.completedAt) || 0)) < RERUN_WAIT_MS;

// -> { red, line }
export function testsLane(runs) {
  const r = runs.find((x) => !SILENT.has(x.conclusion));
  if (!r) return { red: false, line: 'tests: no finished run' };
  return { red: FAILED.has(r.conclusion), line: `tests: ${short(r)}` };
}

// The commits from the last green run that ran the suite to the red run `last`, as `ran` (newest first) has them.
function sinceGreen(ran, last, repo) {
  const green = ran.find((r) => r !== last && r.conclusion === 'success');
  if (!green) return 'no green run among the runs read';
  if (testedSha(green) === testedSha(last)) return `the last green run tested the same commit (${short(green)})`;
  const compare = repo ? ` https://github.com/${repo}/compare/${testedSha(green)}...${testedSha(last)}` : '';
  return `commits since the last green run: ${sha7(green)}..${sha7(last)}${compare}`;
}

// `runs` newest first; a run with `skipped: true` skipped the suite, or was cancelled before a shard started. `running`: a run on main is queued or
// in progress, so it is the latest run and the lane is not stale. `repo` (owner/name) links a red run's
// commits since the last green run. A run marked `awaiting` (awaitsRerun) is not judged, and where it is the
// latest the lane is `waiting` on it, as on a run in progress. -> { red, line, waiting? }
export function macosLane(runs, now, running = false, repo = '') {
  const all = runs.filter((r) => !r.skipped && r.conclusion !== 'skipped');
  const ran = all.filter((r) => !r.awaiting);
  if (all[0]?.awaiting) {
    const before = ran.length ? macosLane(ran, now, true, repo) : { red: false, line: 'macOS: no earlier run' };
    return { ...before, line: `${before.line}; waiting for the re-run of the shards that timed out at ${sha7(all[0])} ${all[0].url}`, waiting: true };
  }
  const last = ran[0];
  if (!last) return { red: true, line: 'macOS: no run on main that ran the suite' };
  const reds = [];
  if (isRed(last)) reds.push(`latest ${last.event} run ${short(last)}, ${sinceGreen(ran, last, repo)}`);
  const done = ran.find((r) => r.conclusion !== 'cancelled');
  // A passed skip on the commit `done` tested found main unmoved since, which keeps the lane fresh.
  const unmoved = done && runs.find((r) => r.skipped && r.conclusion === 'success' && r.headSha === done.headSha && at(r) > at(done));
  const checked = unmoved ? at(unmoved) : done && at(done);
  if (!done) reds.push('stale: no run on main finished without being cancelled');
  else if (now - checked > STALE_MS && !running) reds.push(`stale: the latest run that finished started ${hours(now - at(done))} ago (${short(done)})`);
  return reds.length ? { red: true, line: `macOS: ${reds.join('; ')}` } : { red: false, line: `macOS: ${short(last)}` };
}

// What the alarm does with the open issue (null when none): { action: 'create' | 'comment' | 'assign' |
// 'close' | 'none', body }. A run that passed while another lane stays red adds no comment, nor does
// a scheduled check, nor a `replaced` trigger (cancelled before any shard started, so it finished
// nothing), though the body still names it: only the scheduled check has no trigger. Nor does a trigger
// `awaiting` its re-run, and no issue closes while a lane is `waiting` on one.
export function decide({ lanes, issue, trigger, replaced = false }) {
  const red = lanes.filter((l) => l.red).map((l) => `- ${l.line}`);
  const what = trigger ? `**${trigger.name}** finished **${trigger.conclusion}**${replaced ? ' before any shard started' : ''} on main at ${sha7(trigger)}: ${trigger.url}` : 'The daily check of main';
  if (red.length) {
    const body = `${what}\n\nRed now:\n${red.join('\n')}\n`;
    if (issue == null) return { action: 'create', body: `${body}\nThis issue closes itself when the latest run of each lane is green and fresh again (.github/workflows/ci-main-red.yml).` };
    return { action: trigger && !replaced && !trigger.awaiting && trigger.conclusion !== 'success' ? 'comment' : 'assign', body };
  }
  if (issue == null) return { action: 'none', body: 'main is green and no issue is open' };
  if (lanes.some((l) => l.waiting)) return { action: 'none', body: 'the open issue stays until the re-run of the macOS lane finishes' };
  return { action: 'close', body: `Green again: ${trigger && !replaced ? `**${trigger.name}** passed at ${sha7(trigger)} (${trigger.url}), and ` : ''}the latest tests and macOS runs on main are green and fresh.` };
}

// The commit the lane last tested, green or red, from its completed runs on main, newest first: a passed
// run tested its head or skipped it as already tested; any other tested it only if a shard started
// (`skipped` false, which the caller sets from its jobs). -> its run, or undefined
// A passed run marked `skipped` tested nothing new. `tested` is the commit its shards ran on (testedOf).
const lastTested = (runs) => runs.find((r) => (r.conclusion === 'success' && r.skipped !== true) || (isRed(r) && r.skipped === false));
// -> due unless `head`, the commit picked, is the commit the lane last tested.
export const nightlyDue = (runs, head) => { const r = lastTested(runs); return !head || (r?.tested ?? r?.headSha) !== head; };
// The commit a run's shards tested: the ` on <sha>` its shard job names, and no other job's, end with,
// else its head (a run from before the lane picked its commit).
export const testedOf = (r, jobs) => jobs.map((j) => / on ([0-9a-f]{7,40})$/.exec(j.name)?.[1]).find(Boolean) ?? r.headSha;
// The job that writes the `tests` check the auto-release reads (tests.yml).
export const TESTS_JOB = 'tests';
// The newest commit whose `tests` check passed, from main's completed tests push runs newest first: a
// run that passed, or one that failed only after its `tests` job passed (its `record` job, say), read
// through `jobsOf`. Where none of them passed, main's head, which the lane then tests as it always did:
// the newest pass is out of reach, and the lane must not stop. -> the commit
export function nightlyTarget(runs, head, jobsOf = () => []) {
  for (const r of runs) {
    if (r.conclusion === 'success') return r.headSha;
    if (r.conclusion === 'failure' && jobsOf(r).some((j) => j.name === TESTS_JOB && j.conclusion === 'success')) return r.headSha;
  }
  return head;
}

// The issue for each kind of finding a shard result file carries (its `slow=` and `flaked=` lines).
export const SUITE_ISSUES = {
  slow: { label: 'ci-slow', color: 'FBCA04', description: 'a suite on main is over its CPU budget', title: 'slow suites: over their CPU budget on main', what: 'over their CPU budget' },
  flaked: { label: 'ci-flaky', color: 'D93F0B', description: 'a suite on main failed, then passed its retry', title: 'flaky suites: failed, then passed their retry on main', what: 'failed, then passed their retry' },
};

// Shard result files' text -> { slow: ['<suite>=<CPU s>/<budget>', ...], flaked: ['<suite>', ...] }, each once.
export function shardFindings(texts) {
  const found = { slow: new Set(), flaked: new Set() };
  for (const text of texts) {
    for (const line of String(text).split('\n')) {
      const m = line.match(/^(slow|flaked)=(.*)$/);
      if (m) for (const w of m[2].split(/\s+/).filter(Boolean)) found[m[1]].add(w);
    }
  }
  return { slow: [...found.slow].sort(), flaked: [...found.flaked].sort() };
}

// What a kind's open issue (null when none) gets for the run's findings: null when there are none.
// -> { action: 'create' | 'comment', body }
export function suiteIssue(kind, items, issue, run) {
  if (!items.length) return null;
  const line = (s) => {
    const m = kind === 'slow' && s.match(/^(.+)=([\d.]+)\/(\d+)$/);
    return m ? `- ${m[1]}: ${m[2]} CPU seconds, budget ${m[3]}` : `- ${s}`;
  };
  const body = `**tests** on main at ${String(run.sha ?? '').slice(0, 7)}: ${run.url}\n\nSuites ${SUITE_ISSUES[kind].what}:\n${items.map(line).join('\n')}\n`;
  return { action: issue == null ? 'create' : 'comment', body };
}

// The fixture-expiry issue: what the dates check allows that goes off within 30 days (DS-1519).
export const FIXTURE_ISSUE = { label: 'fixture-expiry', color: 'C5DEF5', description: 'a suite\'s fixed timestamp goes off within 30 days', title: 'fixture timestamps going off within 30 days' };
export const stampKey = (s) => `${s.file}:${s.line} ${s.ts}`;
// What the open issue (null when none), whose body and comments are `seen`, gets for `items`
// (fixture_dates.mjs expiring): null when the issue already names each.
// -> { action: 'create' | 'comment', body } | null
export function fixtureIssue(items, issue, seen = '') {
  const fresh = items.filter((s) => !seen.includes(stampKey(s)));
  if (!fresh.length) return null;
  const body = `Fixed timestamps in suites that read the real clock, going off within 30 days (tests/fixture_dates.mjs):\n${fresh.map((s) => `- \`${stampKey(s)}\` ${s.what}`).join('\n')}\n\nMove each before then: date the block's fixture from its own clock, or have it read the file's fixed NOW.\n`;
  return { action: issue == null ? 'create' : 'comment', body };
}

// A read that GitHub answers with a 5xx (a 502 is a blip) is tried again, 4 attempts in all with the wait
// doubling from 2 s (2, 4, 8 s); RETRY_WAIT_MS sets the first wait (the tests set it to 0). A 4xx, or any
// other failure, is not retried. Only reads are: a write that failed with a 5xx may have landed, and
// repeating it would comment twice.
const ATTEMPTS = 4;
const retryable = (args) => args[0] === 'run' || (args[0] === 'api' && !args.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)/.test(a)));
function gh(args) {
  const first = Number(process.env.RETRY_WAIT_MS ?? 2000);
  for (let n = 1; ; n++) {
    try {
      return execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      const err = String(e.stderr ?? e.message).trim();
      const again = retryable(args) && /HTTP 5\d\d/.test(err) && n < ATTEMPTS;
      if (err) console.error(err);
      if (!again) {
        if (n > 1) throw new Error(`gh ${args.join(' ')} failed after ${n} attempts: ${err.split('\n')[0]}`, { cause: e });
        throw e;
      }
      console.error(`gh ${args.join(' ')}: attempt ${n} of ${ATTEMPTS} failed, trying again`);
      if (first > 0) sleepSync(first * 2 ** (n - 1));
    }
  }
}
const assignTo = (n, owner) => { try { gh(['issue', 'edit', String(n), '--add-assignee', owner]); } catch { console.log(`could not assign issue #${n} to ${owner}`); } };
// Makes the label where it is missing. -> its open issue's row (the oldest, where several are),
// or null when none is open. Read through REST, not `gh issue list`: that answers from search, which
// lags writes, so it can miss an issue opened seconds earlier.
const openIssueRow = (label, color, description) => {
  try { gh(['label', 'create', label, '--color', color, '--description', description]); } catch { /* it exists */ }
  const open = JSON.parse(gh(['api', `repos/{owner}/{repo}/issues?labels=${encodeURIComponent(label)}&state=open&sort=created&direction=asc&per_page=100`]));
  return open.find((i) => !i.pull_request) ?? null;
};
const openIssue = (...a) => openIssueRow(...a)?.number ?? null;

// The failed tests push runs on main (`runs`, newest first) the open issue never recorded, oldest first: those
// newer than the newest run whose URL the issue's body or comments name (the issue's own opening when it names
// none), and whose URL is in none of them. An alarm run that died on a 5xx left such a run behind.
function unrecorded(runs, text, since, skip) {
  const named = runs.filter((r) => r.url && text.includes(r.url));
  const cutoff = named.length ? Math.max(...named.map(at)) : Date.parse(since) || 0;
  return runs.filter((r) => FAILED.has(r.conclusion) && r.databaseId !== skip && !text.includes(r.url) && at(r) > cutoff).reverse();
}
// -> the new issue's number, read from the URL gh prints.
const createIssue = (label, title, body) => gh(['issue', 'create', '--label', label, '--title', title, '--body', body]).trim().replace(/^.*\//, '');

function suites(dir, env) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => /^(shard|bash32)-\d+\.txt$/.test(f)) : [];
  const found = shardFindings(files.map((f) => readFileSync(join(dir, f), 'utf8')));
  for (const kind of Object.keys(SUITE_ISSUES)) {
    const { label, color, description, title } = SUITE_ISSUES[kind];
    console.log(`${label}: ${found[kind].join(' ') || 'none'}`);
    if (!found[kind].length) continue;
    // Each kind on its own, so a gh failure on one still lets the other be reported, and fails the step.
    try {
      const issue = openIssue(label, color, description);
      const d = suiteIssue(kind, found[kind], issue, { sha: env.RUN_SHA, url: env.RUN_URL });
      let n = issue;
      if (d.action === 'create') n = createIssue(label, title, d.body);
      else gh(['issue', 'comment', String(issue), '--body', d.body]);
      if (env.OWNER) assignTo(n, env.OWNER);
      console.log(`${label}: ${d.action} #${n}`);
    } catch (e) {
      console.log(`${label}: could not open or update its issue: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
      process.exitCode = 1;
    }
  }
}
function fixtureDates(env, now) {
  const { label, color, description, title } = FIXTURE_ISSUE;
  const root = env.FIXTURE_DATES_ROOT || join(dirname(fileURLToPath(import.meta.url)), '..');
  const items = expiring(futureStamps(root, now), now);
  console.log(`${label}: ${items.map(stampKey).join(', ') || 'none'}`);
  if (!items.length) return;
  const row = openIssueRow(label, color, description);
  const issue = row?.number ?? null;
  const seen = issue == null ? '' : `${row.body ?? ''}\n${gh(['api', `repos/{owner}/{repo}/issues/${issue}/comments?per_page=100`, '--paginate', '--jq', '.[].body'])}`;
  const d = fixtureIssue(items, issue, seen);
  if (!d) { console.log(`${label}: #${issue} names each already`); return; }
  const n = d.action === 'create' ? createIssue(label, title, d.body) : (gh(['issue', 'comment', String(issue), '--body', d.body]), issue);
  if (env.OWNER) assignTo(n, env.OWNER);
  console.log(`${label}: ${d.action} #${n}`);
}
const recordedLate = (r) => `**tests** finished **${r.conclusion}** on main at ${sha7(r)}: ${r.url}\n\nRecorded late: the alarm run for it could not read GitHub, so a later one adds it here.\n`;
const runList = (wf, more = []) => JSON.parse(gh(['run', 'list', '--workflow', wf, '--branch', 'main', '--status', 'completed', ...more, '--json', FIELDS]));
const jobsOf = (r) => JSON.parse(gh(['run', 'view', String(r.databaseId), '--json', 'jobs'])).jobs ?? [];

function triggerOf(env) {
  if (!env.RUN_ID) return null;
  return { databaseId: Number(env.RUN_ID), name: env.RUN_NAME, event: env.RUN_EVENT, conclusion: env.RUN_CONCLUSION, url: env.RUN_URL, headSha: env.RUN_SHA, createdAt: env.RUN_CREATED, attempt: Number(env.RUN_ATTEMPT) || undefined };
}

function alarm(env, now) {
  const trigger = triggerOf(env);
  const mine = (name, keep) => (trigger?.name === name && keep(trigger) ? trigger : null);
  const tests = withTrigger(runList('tests.yml', ['--event', 'push', '--limit', '10']), mine('tests', (r) => r.event === 'push'));
  // Only a success or a cancelled run can have skipped the suite; look up jobs newest first until one
  // finished the suite, and past a red latest one to the last green run that ran it. A quiet main
  // piles up skips, four a day, so read further back when the first page holds no such run.
  const jobs = new Map();
  const jobsOnce = (r) => { if (!jobs.has(r.databaseId)) jobs.set(r.databaseId, jobsOf(r)); return jobs.get(r.databaseId); };
  // The lane's newest runs, whatever their state. The trigger's own row may lag its end; one at a later
  // attempt is its re-run, already started, whose jobs `run view` now shows in place of the trigger's.
  const live = JSON.parse(gh(['run', 'list', '--workflow', 'nightly-macos.yml', '--branch', 'main', '--limit', '10', '--json', 'databaseId,status,attempt']));
  const rerunning = (r) => live.some((x) => x.databaseId === r.databaseId && x.attempt > r.attempt && IN_FLIGHT.has(x.status));
  const cancelledRun = (r) => {
    r.awaiting = r === trigger && rerunning(r);
    r.skipped = !r.awaiting && !shardStarted(jobsOnce(r));
    r.awaiting ||= !r.skipped && awaitsRerun(r, jobsOnce(r), now);
  };
  const readTested = (r) => { r.tested ??= testedOf(r, jobsOnce(r)); };
  const settled = (runs) => {
    let latest = null, done = null;
    for (const r of runs) {
      if (r.conclusion === 'success') r.skipped = !ranSuite(jobsOnce(r));
      else if (r.conclusion === 'cancelled') cancelledRun(r);
      if (r.awaiting) readTested(r);
      if (r.skipped || r.awaiting || r.conclusion === 'skipped') continue;
      latest ??= r;
      if (r.conclusion !== 'cancelled') done ??= r;
      // The runs macosLane names: the latest, the latest not cancelled and the last green one.
      if (r === latest || r === done || r.conclusion === 'success') readTested(r);
      if (r.conclusion === 'success' || (!SILENT.has(r.conclusion) && !isRed(latest))) return true;
    }
    return false;
  };
  let macos;
  for (const limit of MACOS_PAGES) {
    const listed = runList('nightly-macos.yml', ['--limit', String(limit)]);
    macos = withTrigger(listed, mine('macOS', () => true));
    if (settled(macos) || listed.length < limit) break;
  }
  // A replaced run that triggered the alarm finished nothing: the issue gets no comment for it. Pushes
  // to main share a concurrency group in both workflows, so either lane's waiting run can be replaced.
  const cut = (trigger?.name === 'macOS' || trigger?.name === 'tests') && trigger.conclusion === 'cancelled' ? trigger : null;
  if (cut && cut.skipped === undefined) cancelledRun(cut);
  const replaced = cut?.skipped === true;
  if (trigger?.name === 'macOS') readTested(trigger);
  const running = live.some((r) => IN_FLIGHT.has(r.status) && r.databaseId !== trigger?.databaseId);
  const macosNow = macosLane(macos, now, running, env.GH_REPO);
  // A re-run in progress has left the completed runs, so the lane reads as the run before it: no close on that.
  if (live.some((r) => r.attempt > 1 && IN_FLIGHT.has(r.status) && !(r.databaseId === trigger?.databaseId && r.attempt === trigger.attempt))) macosNow.waiting = true;
  const lanes = [testsLane(tests), macosNow];
  for (const l of lanes) console.log(l.line);
  const row = openIssueRow(LABEL, 'B60205', 'a CI lane on main is red, cancelled or stale');
  const issue = row?.number ?? null;
  if (issue != null && tests.some((r) => FAILED.has(r.conclusion) && r.databaseId !== trigger?.databaseId)) {
    const seen = gh(['api', `repos/{owner}/{repo}/issues/${issue}/comments?per_page=100`, '--paginate', '--jq', '.[].body']);
    for (const r of unrecorded(tests, `${row.body ?? ''}\n${seen}`, row.created_at, trigger?.databaseId)) {
      // A comment that fails to post fails the alarm before the trigger's own comment: that comment would name a
      // newer run and move the cutoff past this one, so the next alarm run records both.
      gh(['issue', 'comment', String(issue), '--body', recordedLate(r)]);
      console.log(`recorded the earlier failed run ${r.url} on #${issue}`);
    }
  }
  const d = decide({ lanes, issue, trigger, replaced });
  const assign = (n) => assignTo(n, env.OWNER);
  if (d.action === 'create') {
    const n = createIssue(LABEL, 'main is red: a CI lane on main is failing, cancelled or stale', d.body);
    if (env.OWNER) assign(n);
  } else if (d.action === 'comment' || d.action === 'assign') {
    if (d.action === 'comment') gh(['issue', 'comment', String(issue), '--body', d.body]);
    if (env.OWNER) assign(issue);
  } else if (d.action === 'close') {
    gh(['issue', 'comment', String(issue), '--body', d.body]);
    gh(['issue', 'close', String(issue)]);
  }
  console.log(d.action === 'none' ? d.body : `${d.action}${issue != null ? ` #${issue}` : ''}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [cmd, ...args] = process.argv.slice(2);
  const now = Date.now();
  if (cmd === 'alarm') alarm(process.env, now);
  else if (cmd === 'suites' && args[0]) suites(args[0], process.env);
  else if (cmd === 'fixture-dates') fixtureDates(process.env, process.env.FIXTURE_DATES_NOW ? Date.parse(process.env.FIXTURE_DATES_NOW) : now);
  else if (cmd === 'nightly-due') {
    const runs = runList('nightly-macos.yml', ['--limit', '50']);
    // Newest first until the run that tested a commit: a red one only if its shards started.
    // A passed run that skipped the suite found its pick already tested, so the look goes on past it.
    for (const r of runs) {
      if (r.conclusion !== 'success' && !isRed(r)) continue;
      const jobs = jobsOf(r);
      r.skipped = r.conclusion === 'success' ? !ranSuite(jobs) : !shardStarted(jobs);
      if (!r.skipped) { r.tested = testedOf(r, jobs); break; }
    }
    const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : '';
    const due = nightlyDue(runs, head);
    console.log(`due=${due}`);
    if (args.includes('--github-output')) appendFileSync(process.env.GITHUB_OUTPUT, `due=${due}\n`);
  } else if (cmd === 'nightly-target') {
    const head = args.includes('--head') ? args[args.indexOf('--head') + 1] : '';
    const sha = nightlyTarget(runList('tests.yml', ['--event', 'push', '--limit', '20']), head, jobsOf);
    console.log(`sha=${sha}`);
    if (args.includes('--github-output')) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
  } else { console.error('usage: ci_main_red.mjs alarm | nightly-target --head <sha> [--github-output] | nightly-due [--head <sha>] [--github-output] | suites <dir> | fixture-dates'); process.exit(2); }
}
