// A PR's red checks read against its default branch (failure-class.mjs baseSplit's reads), one
// implementation for the pass (pass.mjs, its fix tries and outage step) and the merge driver
// (stale-base.mjs, before it re-runs a red ready PR): the job's check runs at the PR's exact merge base,
// and its newest completed run among the newest commits the default branch has gained since that merge
// base (latestOnBase says how many). Each commit's check runs are read once per reader (`cache`), every
// job's answered from that one read; one gh cannot read is unknown.
//
// makeBaseReads({ gh, repo, branch, cached }): gh(args) -> { ok, out } runs `gh` with args; cached(key,
// read) memoises a read for the reader's lifetime (the pass gives its own, which its other reads share;
// unset, memo() over a new Map).
import { runsState, failingTestNames, FAILED } from './failure-class.mjs';

const BASE_WALK = 25, HELD_WALK = 100;

// A read memoised in `cache`, its value or the error it threw, each kept and given back as it was.
export const memo = (cache = new Map()) => (key, read) => {
  if (!cache.has(key)) { try { cache.set(key, { v: read() }); } catch (e) { cache.set(key, { e }); } }
  const c = cache.get(key);
  if (c.e) throw c.e;
  return c.v;
};

export function makeBaseReads({ gh, repo, branch, cached = memo() }) {
  // Every job's latest check runs at a commit, read in one call and kept per reader: a walk asks about one
  // job at a time, and every PR's walk crosses the same base commits, so reading by name made one call per
  // job per commit (several hundred a pass for jobs the base never runs, past the supervisor's timeout).
  // -> Map name -> [{ status, conclusion, details_url }], or null unread (then each job is read by name).
  const runsByName = (sha) => cached(`check-runs:${sha}`, () => {
    const r = gh(['api', `repos/${repo}/commits/${sha}/check-runs?filter=latest&per_page=100`, '--paginate', '--jq', '.check_runs[] | {name, status, conclusion, details_url}']);
    if (!r.ok) return null;
    const byName = new Map();
    try {
      for (const line of r.out.split('\n').filter(Boolean)) {
        const { name, ...run } = JSON.parse(line);
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(run);
      }
    } catch { return null; }
    return byName;
  });
  // One job's latest check runs at a commit: from the commit's one read, else read by its name.
  const checkRunsAt = (sha, name) => {
    const all = runsByName(sha);
    if (all) return all.get(name) ?? [];
    return cached(`check-runs:${sha}:${name}`, () => {
      const r = gh(['api', `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`, '--jq', '[.check_runs[] | {status, conclusion, details_url}]']);
      try { return r.ok ? JSON.parse(r.out) : null; } catch { return null; }
    });
  };
  // Where a head stands: the default branch's tip and its merge base with it, with the merge base's
  // commit time where GitHub gives one (`merge_base_at`), or null unread.
  const baseAtOf = (head) => cached(`base-at:${head}`, () => {
    const r = gh(['api', `repos/${repo}/compare/${encodeURIComponent(branch)}...${head}`, '--jq', '[.base_commit.sha, .merge_base_commit.sha, .merge_base_commit.commit.committer.date] | @tsv']);
    const [base_sha, merge_base, at] = r.ok ? r.out.trim().split('\t') : [];
    if (!/^[0-9a-f]{40}$/.test(base_sha ?? '') || !/^[0-9a-f]{40}$/.test(merge_base ?? '')) return null;
    return { base_sha, merge_base, ...(Number.isFinite(Date.parse(at ?? '')) ? { merge_base_at: at } : {}) };
  });
  const mergeBaseOf = (head) => baseAtOf(head)?.merge_base ?? null;
  // The default branch's own commits since a merge base, newest first: its first-parent line from its
  // tip back to the merge base, so a merged PR's branch commits, whose runs are that branch's CI and not
  // the default branch's, are never read as the base. The tip is the one listed commit no other names as
  // a parent, since the compare lists by date, not by parent; with none or several, or a line that stops
  // short of the merge base, the list is unread. Every page is read. Null unread.
  const baseCommitsSince = (sha) => cached(`base-commits:${sha}`, () => {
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
  });
  // The base commits a job is read at for a head, newest first: the newest `walk` commits since the
  // merge base, and the merge base itself where fewer came since. Null unread.
  const baseWalkOf = (head, walk) => {
    const since = mergeBaseOf(head), commits = since ? baseCommitsSince(since) : null;
    if (!commits) return null;
    return [...commits.slice(0, walk), ...(commits.length > walk ? [] : [since])];
  };
  // The job's latest state on the base: its newest completed run along baseWalkOf (HELD_WALK commits for
  // a check already held, so a job that runs only on some pushes can still clear its hold, else
  // BASE_WALK). Null when a read fails (never an older run read past one), or when none of those commits
  // ran it: a job that does not run on the base's pushes is not read commit by commit back to the merge
  // base on every pass. -> { state, sha } of that run, or null.
  const latestRunOf = (head, name, held = false) => {
    for (const sha of baseWalkOf(head, held ? HELD_WALK : BASE_WALK) ?? []) {
      const runs = checkRunsAt(sha, name);
      if (runs == null) return null;
      const state = runsState(runs); if (state) return { state, sha };
    }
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
    for (const sha of baseWalkOf(head, BASE_WALK) ?? []) {
      const runs = checkRunsAt(sha, name);
      if (runs == null) return null;
      const state = runsState(runs);
      if (state === 'pass') fix = sha;
      else if (state === 'fail') return fix;
    }
    return null;
  });
  // A GitHub Actions job's failing tests (failure-class.mjs failingTestNames), by its job id; null unread.
  const jobTests = (id) => (id ? cached(`job-tests:${id}`, () => {
    const r = gh(['api', `repos/${repo}/actions/jobs/${id}/logs`]);
    return r.ok ? failingTestNames(r.out) : null;
  }) : null);
  // A PR's red check's failing tests: its job of that name in the run it failed in; null unread.
  const prTests = (f) => {
    if (!f?.runId || !f?.name) return null;
    const id = cached(`run-job:${f.runId}:${f.name}`, () => {
      const r = gh(['api', `repos/${repo}/actions/runs/${f.runId}/jobs?per_page=100`, '--jq', `[.jobs[] | select(.name == ${JSON.stringify(f.name)}) | .id][0] // empty`]);
      return r.ok && /^\d+$/.test(r.out.trim()) ? r.out.trim() : null;
    });
    return jobTests(id);
  };
  // The base's failing tests for a job at one commit: those of every failed job in the workflow run its
  // failed check run belongs to, not only the job of that name. A sharded suite need not put a test in
  // the same shard on the base as on the PR (the PR runs a scoped set, and shards balance by duration),
  // so a test the base fails in any of that run's jobs is the base's. Null when that check run is not an
  // Actions job, or any failed job's log is unread; [] when the job of that name names no test (a crash, a
  // timeout), so the check is read by its name. Another failed job naming none (a job gathering the
  // shards' results) adds nothing.
  const FAILED_JQ = [...FAILED].map((c) => `.conclusion == "${c}"`).join(' or ');
  const testsAt = (sha, name) => {
    const failed = (checkRunsAt(sha, name) ?? []).filter((r) => FAILED.has(String(r?.conclusion ?? '').toLowerCase()));
    const m = failed.map((r) => /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(String(r.details_url ?? ''))).find(Boolean);
    if (!m) return null;
    const ids = cached(`run-failed-jobs:${m[1]}`, () => {
      const r = gh(['api', `repos/${repo}/actions/runs/${m[1]}/jobs?per_page=100`, '--paginate', '--jq', `.jobs[] | select(${FAILED_JQ}) | .id`]);
      return r.ok ? r.out.split('\n').map((l) => l.trim()).filter((l) => /^\d+$/.test(l)) : null;
    });
    if (!ids) return null;
    const own = jobTests(m[2]);
    if (!own?.length) return own;
    const out = new Set(own);
    for (const id of new Set(ids)) {
      const t = jobTests(id);
      if (t == null) return null;
      for (const x of t) out.add(x);
    }
    return [...out];
  };
  // failure-class.mjs baseSplit's reads for one head.
  const forHead = (head) => ({
    mergeBase: () => mergeBaseOf(head),
    atMergeBase: (name) => { const sha = mergeBaseOf(head); return sha ? runsState(checkRunsAt(sha, name)) : null; },
    latestOnBase: (name, o) => latestOnBaseOf(head, name, o?.held === true),
    repairedOnBase: (name) => repairOf(head, name),
    failingTests: (f) => prTests(f),
    baseTests: (name, where) => {
      const sha = where === 'latest' ? latestRunOf(head, name)?.sha : mergeBaseOf(head);
      return sha ? testsAt(sha, name) : null;
    },
  });
  return { checkRunsAt, baseAtOf, mergeBaseOf, baseCommitsSince, latestOnBaseOf, forHead };
}
