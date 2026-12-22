// A PR's red checks read against its default branch (failure-class.mjs baseSplit's reads), one
// implementation for the pass (pass.mjs, its fix tries and outage step) and the merge driver
// (stale-base.mjs, before it re-runs a red ready PR): the job's check runs at the PR's exact merge base,
// and its newest completed run among the newest commits the default branch has gained since that merge
// base (latestOnBase says how many). Each commit's check runs are read once per reader (`cache`), every
// job's answered from that one read; one gh cannot read is unknown.
//
// makeBaseReads({ gh, repo, branch, cached, disk, workflows }): gh(args) -> { ok, out[, code] } runs `gh` with args;
// cached(key, read) memoises a read for the reader's lifetime (the pass gives its own, which its other
// reads share; unset, memo() over a new Map). `disk` (read-cache.mjs openCache, in the repo's state
// folder, saved by the caller) keeps across readers what does not change: a commit's completed check
// runs, the ETag of one still running, a job log GitHub failed, and the checks the base never runs; and
// the ETag of where a head stands, the base's commits since a merge base up to the tip it was read at,
// and a finished job's failing tests. workflows() -> [{ file, text }] the base's workflow files (gate.mjs
// readWorkflows, workflow-yaml.mjs localWorkflows), read once and only for a check named `<caller> / <job>`,
// which is read as the base's <job> only where they show <caller> calling it (calledJob); unset, none is.
import {
  FAILED,
  allCompleted,
  failingTestNames,
  redOrCancelled,
  runsState,
} from './failure-class.mjs';
import { join } from 'node:path';
import {
  ETAG_MS,
  RUNS_JQ,
  condGet,
  etagKey,
  openCache,
  unlessFailed,
  unreadFailure,
} from './read-cache.mjs';
import { checkIsJob, workflowCallers } from './desk-ci.mjs';

// The repo's disk of base reads, in its state folder (desk-env.mjs repoStateOf), one file every reader
// shares: the pass, the merge driver (stale-base.mjs) and needs-you. No folder: nothing kept.
export const openBaseDisk = (repoState) => openCache(repoState ? join(repoState, 'base-reads.json') : null);

const BASE_WALK = 25, HELD_WALK = 100;
// How long `disk` keeps a commit's check runs once final, a week: they no longer change. Any other list
// is kept ETAG_MS and read again with its ETag (a 304, which GitHub does not count). And how long a check
// the base walk found on no commit is taken as one the base never runs.
const COMPLETE_MS = 7 * 24 * 60 * 60 * 1000, NEVER_MS = 6 * 60 * 60 * 1000;
// How long after its last run finished a commit's list is taken as final: a check run GitHub creates
// late (a workflow_run workflow, a job behind `needs`) is not on the list before then.
const SETTLE_MS = 10 * 60 * 1000;
// How long `disk` keeps a finished job's failing tests: as long as GitHub can keep its log (400 days at
// most), so for good. A finished job's log never changes, as a rerun is a job of its own id.
const JOB_TESTS_MS = 400 * 24 * 60 * 60 * 1000;
// The where-a-head-stands compare's gh-side projection: the body's own shape, only what baseAt reads.
const BASE_AT_JQ = '{base_commit: {sha: .base_commit.sha}, merge_base_commit: {sha: .merge_base_commit.sha, commit: {committer: {date: .merge_base_commit.commit.committer.date}}}}';
const SHA = /^[0-9a-f]{40}$/;
const baseAt = (j) => {
  const base_sha = j?.base_commit?.sha, merge_base = j?.merge_base_commit?.sha, at = j?.merge_base_commit?.commit?.committer?.date;
  if (!SHA.test(base_sha ?? '') || !SHA.test(merge_base ?? '')) return null;
  return { base_sha, merge_base, ...(Number.isFinite(Date.parse(at ?? '')) ? { merge_base_at: at } : {}) };
};
// A commit's check-runs page as listRuns keeps it: { runs, final } where final is every run completed,
// none failed or cancelled (a rerun changes those) and the last finished over SETTLE_MS ago; { more }
// where the list runs past its one page; null unread.
const pickRuns = (j, now = Date.now()) => {
  if (!Array.isArray(j?.check_runs)) return null;
  if (Number(j.total_count) > j.check_runs.length) return { more: true };
  const runs = j.check_runs.map((r) => ({ name: r?.name, status: r?.status, conclusion: r?.conclusion, details_url: r?.details_url ?? null }));
  const settled = j.check_runs.every((r) => !(now - Date.parse(r?.completed_at) < SETTLE_MS));
  return { runs, final: allCompleted(runs) && !redOrCancelled(runs) && settled };
};

// The job a check runs where another workflow calls the workflow it is in: GitHub names a called
// workflow's job `<caller job> / <job>` (base-tests.yml's `base tests / tests` and `base tests / plan` are
// tests.yml's `tests` and `plan`), and the base runs that job under its own name. Only for a caller the
// repo's workflow files show calling a workflow with that job (`callers`, desk-ci.mjs workflowCallers),
// a matrix leg or `${{ }}` name matched as checkIsJob does (`base tests / shard 2/4` is tests.yml's
// `shard ${{ matrix.shard }}/${{ matrix.of }}`): any other check named with a ` / `, such as
// `security / tests` from a job that calls nothing of the base's, is the PR's own, never the base's
// `tests`. Null for any other check.
export const calledJob = (name, callers) => {
  const s = String(name ?? ''), i = s.indexOf(' / ');
  if (i <= 0) return null;
  const job = s.slice(i + 3), jobs = callers?.get?.(s.slice(0, i));
  return Array.isArray(jobs) && jobs.some((n) => checkIsJob(job, n)) ? job : null;
};
// Whether a PR's check is one of the checks the merge driver holds the base red on (`names`), by its own
// name or as a called job the driver holds: with `tests` held, `base tests / tests` is, `base tests / plan`
// and `security / tests` are not (calledJob, over callers(), read at most once and only for a ` / ` name).
// needs-you leaves such a check off the person's items, and the pass folds its PR into the one RED BASE line.
export function driverHolds(names, callers) {
  const held = new Set(names);
  let map = null;
  return (name) => held.has(name) || (held.size > 0 && String(name).includes(' / ') && held.has(calledJob(name, map ??= callers())));
}
// A read by a job's name that, where the name reads nothing, reads the job it calls (calledJob, over
// callers()). Nothing is null or an empty list: a commit's runs read in one call give [] for a name with
// no run there (checkRunsAt), and `base tests / tests` is never run on the base by that name. Where the
// called job reads nothing too, the name's own read is kept.
const orCalled = (read, callers) => (name, ...rest) => {
  const v = read(name, ...rest), none = v == null || (Array.isArray(v) && v.length === 0);
  const job = none ? calledJob(name, callers()) : null;
  return job ? (read(job, ...rest) ?? v) : v;
};

// A read memoised in `cache`, its value or the error it threw, each kept and given back as it was.
export const memo = (cache = new Map()) => (key, read) => {
  if (!cache.has(key)) { try { cache.set(key, { v: read() }); } catch (e) { cache.set(key, { e }); } }
  const c = cache.get(key);
  if (c.e) throw c.e;
  return c.v;
};

export function makeBaseReads({ gh, repo, branch, cached = memo(), disk = null, workflows = () => [] }) {
  // The callers of the base's own workflows (desk-ci.mjs workflowCallers), read once per reader.
  const callers = () => cached(`workflow-callers:${branch}`, () => { try { return workflowCallers(workflows()); } catch { return new Map(); } });
  const called = (read) => orCalled(read, callers);
  // A commit's latest check runs, [{ name, status, conclusion, details_url }], or null unread. With
  // `disk`, one kept final (pickRuns) is answered from it with no request, and any other is read with the
  // ETag of its last answer (condGet), so an unchanged one is a 304 GitHub does not count; more than one
  // page is read in full, every page.
  const listRuns = (sha) => {
    const path = `repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`;
    if (disk) {
      const kept = disk.get(etagKey(path, RUNS_JQ))?.value;
      if (kept?.final) return kept.runs;
      const v = condGet(path, pickRuns, disk, (args) => ({ stdout: gh(args).out }), RUNS_JQ, (x) => (x.final ? COMPLETE_MS : ETAG_MS));
      if (!v) return null;
      if (!v.more) return v.runs;
    }
    const r = gh(['api', path, '--paginate', '--jq', '.check_runs[] | {name, status, conclusion, details_url}']);
    if (!r.ok) return null;
    try { return r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return null; }
  };
  // Every job's latest check runs at a commit, read in one call and kept per reader: a walk asks about one
  // job at a time, and every PR's walk crosses the same base commits, so reading by name made one call per
  // job per commit (several hundred a pass for jobs the base never runs, past the supervisor's timeout).
  // -> Map name -> [{ status, conclusion, details_url }], or null unread (then each job is read by name).
  const runsByName = (sha) => cached(`check-runs:${sha}`, () => {
    const runs = listRuns(sha);
    if (!Array.isArray(runs)) return null;
    const byName = new Map();
    for (const { name, ...run } of runs) {
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(run);
    }
    return byName;
  });
  // A check the base walk found run on none of its commits, kept on `disk` for NEVER_MS with the tip it
  // walked from and how many commits it read: a walk from that same tip no longer than that one is
  // skipped, and `disk` says so. Once the base gains a commit the walk runs again, so a run of the check
  // there is seen; the commits below it come from `disk` (listRuns).
  const neverKey = (name) => `never-on-base:${name}`;
  const neverRan = (name, shas) => {
    const kept = disk?.get(neverKey(name));
    return shas.length > 0 && kept?.tip === shas[0] && kept.walked >= shas.length;
  };
  const ranOnNone = (name, shas) => {
    if (!disk || !shas.length) return;
    const kept = disk.get(neverKey(name));
    disk.set(neverKey(name), { walked: Math.max(shas.length, kept?.tip === shas[0] ? kept.walked : 0), tip: shas[0] }, { ttl: NEVER_MS });
  };
  // One job's latest check runs at a commit: from the commit's one read, else read by its name.
  const checkRunsAt = (sha, name) => {
    const all = runsByName(sha);
    if (all) return all.get(name) ?? [];
    return cached(`check-runs:${sha}:${name}`, () => {
      const r = gh(['api', `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`, '--paginate', '--jq', '.check_runs[] | {status, conclusion, details_url}']);
      try { return r.ok ? r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l)) : null; } catch { return null; }
    });
  };
  // Where a head stands: the default branch's tip and its merge base with it, with the merge base's
  // commit time where GitHub gives one (`merge_base_at`), or null unread. With `disk` the compare is
  // read with the ETag of its last answer (condGet): the base tip moves, so the answer is not kept as
  // final, but one unchanged since is a 304 GitHub does not count.
  const baseAtOf = (head) => cached(`base-at:${head}`, () => {
    const path = `repos/${repo}/compare/${encodeURIComponent(branch)}...${head}`;
    if (disk) return condGet(path, baseAt, disk, (args) => ({ stdout: gh(args).out }), BASE_AT_JQ);
    const r = gh(['api', path, '--jq', BASE_AT_JQ]);
    try { return r.ok ? baseAt(JSON.parse(r.out)) : null; } catch { return null; }
  });
  const mergeBaseOf = (head) => baseAtOf(head)?.merge_base ?? null;
  // The default branch's own commits since a merge base, newest first: its first-parent line from its
  // tip back to the merge base, so a merged PR's branch commits, whose runs are that branch's CI and not
  // the default branch's, are never read as the base. The tip is the one listed commit no other names as
  // a parent, since the compare lists by date, not by parent; with none or several, or a line that stops
  // short of the merge base, the list is unread. Every page is read. Null unread. Given `tip` (the base
  // tip's SHA where the head's compare read it), a line from that tip down to `sha` never changes: `disk`
  // keeps it, the newest tip's for each merge base, for ETAG_MS, and answers a later ask at that same tip
  // with no request. A line read from another tip (the base moved between the two reads) is not kept.
  const linesSince = (sha) => {
    const r = gh(['api', `repos/${repo}/compare/${sha}...${encodeURIComponent(branch)}?per_page=100`, '--paginate', '--jq', '.commits[] | [.sha, ([.parents[].sha] | join(","))] | @tsv']);
    if (!r.ok) return null;
    const rows = r.out.split('\n').filter(Boolean).map((l) => { const [c, ps = ''] = l.split('\t'); return [c, ps.split(',').filter(Boolean)]; });
    const parents = new Map(rows), named = new Set(rows.flatMap(([, ps]) => ps));
    const tips = rows.filter(([c]) => !named.has(c));
    if (tips.length !== 1) return rows.length ? null : [];
    const line = [];
    let s = tips[0][0];
    for (; parents.has(s) && line.length < rows.length; s = parents.get(s)[0]) line.push(s);
    return s === sha ? line : null;
  };
  const baseCommitsSince = (sha, tip = null) => cached(`base-commits:${sha}${tip ? `@${tip}` : ''}`, () => {
    const key = `base-commits:${sha}`, kept = tip ? disk?.get(key) : undefined;
    if (kept?.tip === tip && Array.isArray(kept.line)) return kept.line;
    const line = linesSince(sha);
    if (tip && disk && line && (line[0] ?? sha) === tip) disk.set(key, { tip, line }, { ttl: ETAG_MS });
    return line;
  });
  // The base commits a job is read at for a head, newest first: the newest `walk` commits since the
  // merge base, and the merge base itself where fewer came since. Null unread. With `disk`, the base tip
  // the head's compare read is passed on, so a line read up to that same tip is kept (baseCommitsSince).
  const baseWalkOf = (head, walk) => {
    const at = baseAtOf(head), since = at?.merge_base ?? null;
    const commits = since ? baseCommitsSince(since, disk ? at.base_sha : null) : null;
    if (!commits) return null;
    return [...commits.slice(0, walk), ...(commits.length > walk ? [] : [since])];
  };
  // The job's latest state on the base: its newest completed run along baseWalkOf (HELD_WALK commits for
  // a check already held, so a job that runs only on some pushes can still clear its hold, else
  // BASE_WALK). Null when a read fails (never an older run read past one), or when none of those commits
  // ran it: a job that does not run on the base's pushes is not read commit by commit back to the merge
  // base on every pass, nor walked again while `disk` keeps it as one the base never runs (neverRan).
  // -> { state, sha } of that run, or null.
  const latestRunOf = (head, name, held = false) => {
    const shas = baseWalkOf(head, held ? HELD_WALK : BASE_WALK) ?? [];
    if (neverRan(name, shas)) return null;
    for (const sha of shas) {
      const runs = checkRunsAt(sha, name);
      if (runs == null) return null;
      const state = runsState(runs); if (state) return { state, sha };
    }
    ranOnNone(name, shas);
    return null;
  };
  const latestOnBaseOf = (head, name, held = false) => latestRunOf(head, name, held)?.state ?? null;
  // The commit that repaired a job on the base since the PR branched: the oldest commit of the newest
  // passing streak of its runs along baseWalkOf (BASE_WALK), where an older run there failed. The PR's
  // head lacks it, as it lacks every commit since its merge base, so a PR red on that job is red on the
  // base that commit fixed, whether its merge base was red or the base went red after it branched. Null
  // when the newest run fails, no run in the walk failed, or a read fails. -> sha | null.
  const repairOf = (head, name) => cached(`repair:${head}:${name}`, () => {
    let fix = null;
    const shas = baseWalkOf(head, BASE_WALK) ?? [];
    if (neverRan(name, shas)) return null;
    for (const sha of shas) {
      const runs = checkRunsAt(sha, name);
      if (runs == null) return null;
      const state = runsState(runs);
      if (state === 'pass') fix = sha;
      else if (state === 'fail') return fix;
    }
    return null;
  });
  // A GitHub Actions job's failing tests (failure-class.mjs failingTestNames), by its job id; null unread.
  // A log GitHub failed is kept failed on `disk` (unlessFailed), so it is not asked for again. Only a
  // finished job's log is read (GitHub gives none while it runs): the tests read from it are kept on
  // `disk` for JOB_TESTS_MS.
  const jobTests = (id) => (id ? cached(`job-tests:${id}`, () => {
    const kept = disk?.get(`job-tests:${id}`);
    if (Array.isArray(kept)) return kept;
    return unlessFailed(disk, `job-log:${id}`, () => {
      const r = gh(['api', `repos/${repo}/actions/jobs/${id}/logs`]);
      if (!r.ok) return unreadFailure(r.code, r.out) ? undefined : null;
      const tests = failingTestNames(r.out);
      disk?.set(`job-tests:${id}`, tests, { ttl: JOB_TESTS_MS });
      return tests;
    });
  }) : null);
  // A job's id and the steps it failed at, from a jobs list line (`<id>\t<step>\t…`, STEPS_JQ); null for no id.
  const STEPS_JQ = `[.id, ((.steps // [])[] | select(.conclusion == "failure" or .conclusion == "timed_out") | .name)] | @tsv`;
  const jobLine = (l) => { const [id, ...steps] = String(l ?? '').trim().split('\t'); return /^\d+$/.test(id ?? '') ? { id, steps: steps.filter(Boolean) } : null; };
  // A PR's red check's job of that name in the run it failed in, { id, steps }; null unread.
  const prJob = (f) => (f?.runId && f?.name ? cached(`run-job:${f.runId}:${f.name}`, () => {
    const r = gh(['api', `repos/${repo}/actions/runs/${f.runId}/jobs?per_page=100`, '--jq', `[.jobs[] | select(.name == ${JSON.stringify(f.name)}) | ${STEPS_JQ}][0] // empty`]);
    return r.ok ? jobLine(r.out) : null;
  }) : null);
  // Its failing tests, and the steps it failed at (null for none read).
  const prTests = (f) => jobTests(prJob(f)?.id ?? null);
  const prSteps = (f) => { const s = prJob(f)?.steps; return s?.length ? s : null; };
  // The base's failing tests for a job at one commit: those of every failed job in the workflow run its
  // failed check run belongs to, not only the job of that name. A sharded suite need not put a test in
  // the same shard on the base as on the PR (the PR runs a scoped set, and shards balance by duration),
  // so a test the base fails in any of that run's jobs is the base's. Null when that check run is not an
  // Actions job, or any failed job's log is unread; [] when the job of that name names no test (a crash, a
  // timeout), so the check is read by its name. Another failed job naming none (a job gathering the
  // shards' results) adds nothing.
  const FAILED_JQ = [...FAILED].map((c) => `.conclusion == "${c}"`).join(' or ');
  // The job a check failed as at a base commit, [run id, job id] from its check run's URL; null for none.
  const failedJobAt = (sha, name) => (checkRunsAt(sha, name) ?? []).filter((r) => FAILED.has(String(r?.conclusion ?? '').toLowerCase()))
    .map((r) => /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(String(r.details_url ?? ''))).find(Boolean)?.slice(1) ?? null;
  // A run's failed jobs, [{ id, steps }] (the steps each failed at); null unread.
  const runFailedJobs = (run) => cached(`run-failed-jobs:${run}`, () => {
    const r = gh(['api', `repos/${repo}/actions/runs/${run}/jobs?per_page=100`, '--paginate', '--jq', `.jobs[] | select(${FAILED_JQ}) | ${STEPS_JQ}`]);
    return r.ok ? r.out.split('\n').map(jobLine).filter(Boolean) : null;
  });
  // The steps a check's job failed at on a base commit; null unread or naming none.
  const stepsAt = (sha, name) => {
    const m = failedJobAt(sha, name);
    const s = m ? (runFailedJobs(m[0]) ?? []).find((j) => j.id === m[1])?.steps : null;
    return s?.length ? s : null;
  };
  const testsAt = (sha, name) => {
    const m = failedJobAt(sha, name);
    if (!m) return null;
    const ids = runFailedJobs(m[0])?.map((j) => j.id);
    if (!ids) return null;
    const own = jobTests(m[1]);
    if (!own?.length) return own;
    const out = new Set(own);
    for (const id of new Set(ids)) {
      const t = jobTests(id);
      if (t == null) return null;
      for (const x of t) out.add(x);
    }
    return [...out];
  };
  // failure-class.mjs baseSplit's reads for one head. Each job is read by its own name, else, where that
  // reads nothing, as the job a caller of the base's workflows runs (calledJob): base-tests.yml's
  // `base tests / tests` is tests.yml's `tests`, which the base runs under that name, so a PR red on it
  // while the base is red is read against the base's own run of `tests`. A ` / ` check from any other
  // job reads nothing on the base, so it is the PR's own.
  // The base commit a side names: the job's latest run since the merge base, or the merge base itself.
  const baseSideOf = (head, name, where) => (where === 'latest' ? latestRunOf(head, name)?.sha : mergeBaseOf(head));
  const forHead = (head) => ({
    mergeBase: () => mergeBaseOf(head),
    atMergeBase: called((name) => { const sha = mergeBaseOf(head); return sha ? runsState(checkRunsAt(sha, name)) : null; }),
    latestOnBase: called((name, o) => latestOnBaseOf(head, name, o?.held === true)),
    repairedOnBase: called((name) => repairOf(head, name)),
    failingTests: (f) => prTests(f),
    baseTests: called((name, where) => {
      const sha = baseSideOf(head, name, where);
      return sha ? testsAt(sha, name) : null;
    }),
    failingSteps: (f) => prSteps(f),
    baseSteps: called((name, where) => {
      const sha = baseSideOf(head, name, where);
      return sha ? stepsAt(sha, name) : null;
    }),
  });
  // checkRunsAt by a job's name, else the job it calls, as forHead reads it.
  const jobRunsAt = called((name, sha) => checkRunsAt(sha, name));
  return { callers, checkRunsAt, jobRunsAt, baseAtOf, mergeBaseOf, baseCommitsSince, latestOnBaseOf: (head, name, held) => called((n) => latestOnBaseOf(head, n, held))(name), forHead };
}
