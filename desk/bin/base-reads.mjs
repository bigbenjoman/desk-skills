// A PR's red checks read against its default branch (failure-class.mjs baseSplit's reads), one
// implementation for the pass (pass.mjs, its fix tries and outage step) and the merge driver
// (stale-base.mjs, before it re-runs a red ready PR): the job's check runs at the PR's exact merge base,
// and its newest completed run among the newest commits the default branch has gained since that merge
// base (latestOnBase says how many). Each read once per reader (`cache`); one gh cannot read is unknown.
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
  const checkRunsAt = (sha, name) => cached(`check-runs:${sha}:${name}`, () => {
    const r = gh(['api', `repos/${repo}/commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`, '--jq', '[.check_runs[] | {status, conclusion, details_url}]']);
    try { return r.ok ? JSON.parse(r.out) : null; } catch { return null; }
  });
  // Where a head stands: the default branch's tip and its merge base with it, or null unread.
  const baseAtOf = (head) => cached(`base-at:${head}`, () => {
    const r = gh(['api', `repos/${repo}/compare/${encodeURIComponent(branch)}...${head}`, '--jq', '[.base_commit.sha, .merge_base_commit.sha] | @tsv']);
    const [base_sha, merge_base] = r.ok ? r.out.split('\t') : [];
    return /^[0-9a-f]{40}$/.test(base_sha ?? '') && /^[0-9a-f]{40}$/.test(merge_base ?? '') ? { base_sha, merge_base } : null;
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
  // The job's latest state on the base: its newest completed run among the newest BASE_WALK commits since
  // the merge base (HELD_WALK for a check already held, so a job that runs only on some pushes can still
  // clear its hold), else at the merge base itself when fewer came since. Null when a read fails (never
  // an older run read past one), or when none of those commits ran it: a job that does not run on the
  // base's pushes is not read commit by commit back to the merge base on every pass.
  // -> { state, sha } of that run, or null.
  const latestRunOf = (head, name, held = false) => {
    const since = mergeBaseOf(head), commits = since ? baseCommitsSince(since) : null, walk = held ? HELD_WALK : BASE_WALK;
    if (!commits) return null;
    for (const sha of commits.slice(0, walk)) {
      const runs = checkRunsAt(sha, name);
      if (runs == null) return null;
      const state = runsState(runs); if (state) return { state, sha };
    }
    if (commits.length > walk) return null;
    const state = runsState(checkRunsAt(since, name));
    return state ? { state, sha: since } : null;
  };
  const latestOnBaseOf = (head, name, held = false) => latestRunOf(head, name, held)?.state ?? null;
  // The commit that repaired a job on the base since the PR branched: the oldest commit of the
  // newest passing streak of its runs, newest first over the BASE_WALK commits since the merge base (and
  // the merge base itself where fewer came since), where an older run in that walk failed. The PR's head
  // lacks it, as it lacks every commit since its merge base, so a PR red on that job is red on the base
  // that commit fixed, whether its merge base was red or the base went red after it branched. Null when
  // the newest run fails, no run in the walk failed, or a read fails. -> sha | null.
  const repairOf = (head, name) => cached(`repair:${head}:${name}`, () => {
    const since = mergeBaseOf(head), commits = since ? baseCommitsSince(since) : null;
    if (!commits) return null;
    const walk = [...commits.slice(0, BASE_WALK), ...(commits.length > BASE_WALK ? [] : [since])];
    let fix = null;
    for (const sha of walk) {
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
