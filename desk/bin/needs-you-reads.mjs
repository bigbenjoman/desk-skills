// What needs-you.mjs reads from outside the queue (READS): GitHub, the repo's checkout and its base,
// for work finished outside desk. needs-you.mjs re-exports READS, which the suites stand in for.
import {
  makeBaseReads,
  openBaseDisk,
} from './base-reads.mjs';
import {
  outOrNull,
  runOnce,
} from './build-memo.mjs';
import {
  repoConfigValue,
  repoStateOf,
} from './desk-env.mjs';
import {
  checkoutOf,
  ghRepoOf,
} from './desk-q-model.mjs';
import { savedOnBase } from './needs-you-copies.mjs';
import * as NM from './needs-you-mirror.mjs';
import { one } from './needs-you-shared.mjs';
import {
  OTHERS_PRS_MAX,
  mergedRead,
  repoWorkflows,
} from './needs-you.mjs';
import { raiseLine } from './raise-holds.mjs';
import { prsNaming } from './recoveries.mjs';
import {
  THREADS_QUERY,
  readInline,
  readThreads,
} from './review-threads.mjs';
import { execFileSync } from 'node:child_process';

// Batch `r`'s repo's default branch (§0), never a named batch's base.
export const defaultOf = (r) => repoConfigValue(r.slug, 'default-branch') ?? 'main';
// The branch batch `r` merges into: its own base, else the default branch.
export const baseOf = (r) => r.q?.base ?? defaultOf(r);
const quiet = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] };
export const READS = {
  // The line saying what raising `key` to `to` holds in batch `r`'s repo, or null where it is no raise.
  raiseHolds: (r, key, to) => raiseLine(r.slug, key, to),
  // The PR as GitHub (or with mirror reads on its mirror, needs-you-mirror.mjs) has it now: { v, err }.
  pr: (r, pr, more = '', o = {}) => NM.prView(ghRepoOf(r), pr, `state,mergedAt,isDraft,headRefOid${more}`, o),
  // The PR's open review threads as GitHub has them now, each { id, text } as the pass names a thread
  // (review-threads.mjs readThreads): { threads, err }, threads null where it could not be read.
  threads: (r, pr) => {
    const [owner, name] = ghRepoOf(r).split('/');
    const g = READS.gh(['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${pr}`, '-f', `query=${THREADS_QUERY}`]);
    if (!g.ok) return { threads: null, err: g.out };
    let read = null;
    try { read = readThreads(JSON.parse(g.out), { handle: null, clean: null }); } catch { /* unreadable: said below */ }
    return read ? { threads: [...read.resolve, ...read.left], err: '' } : { threads: null, err: 'GitHub answered with no pull request' };
  },
  // The page of the review with GraphQL node id `id` (gh pr view gives no link), or null where unread.
  reviewUrl: (r, id) => {
    const g = READS.gh(['api', 'graphql', '-f', 'query=query($id: ID!) { node(id: $id) { ... on PullRequestReview { url } } }', '-f', `id=${id}`, '--jq', '.data.node.url']);
    return g.ok && /^https:\/\/\S+$/.test(g.out) ? g.out : null;
  },
  // That review's inline comments, as fix-tries.mjs inlineFindings reads them, or null where unread.
  reviewComments: (r, id) => (id ? readInline(READS.gh, id).comments : null),
  // A gh command the person's choice carries out (a reply, a resolve, a PR comment, a review request): { ok, out }.
  gh: (args) => {
    try { return { ok: true, out: execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 }).trim() }; }
    catch (e) { return { ok: false, out: one(e.stderr || e.message) }; }
  },
  // The ticket's status category (`new`, `indeterminate`, `done`), read in the repo's own checkout so
  // its own Jira is the one asked.
  ticket: (r, key) => {
    try {
      const at = checkoutOf(r, 'read its ticket');
      return JSON.parse(execFileSync('desk-jira', ['get', key, '--json'], { ...quiet, cwd: at.cwd, env: at.env }))?.fields?.status?.statusCategory?.key ?? null;
    } catch { return null; }
  },
  // desk-jira run in the repo's own checkout, so its own Jira is the one written: its stdout, or a throw.
  jira: (r, args) => {
    const at = checkoutOf(r, 'write to its ticket');
    return execFileSync('desk-jira', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], cwd: at.cwd, env: at.env, maxBuffer: 64 << 20 });
  },
  git: (dir, args) => outOrNull(runOnce('git', ['-C', dir, ...args])),
  // The design copies a worker can read on batch `r`'s base (savedOnBase): published on a design ref or
  // saved under its Design canvases directory.
  copies: (r) => savedOnBase(r),
  // A job's latest state on `branch` as the pass reads it for a PR held there (base-reads.mjs), one reader
  // a listing: (head, name) -> 'pass' | 'fail' | null (unread, or no completed run). It reads through the
  // repo's disk of base reads (base-reads.mjs openBaseDisk), which the pass shares, saved after each answer
  // (a listing can be one of many in a long-lived process), so what a pass or the merge driver already
  // read (a commit's completed check runs) costs no request here, and what this reads costs none there.
  baseState: (r, branch) => {
    const gh = (args) => {
      try { return { ok: true, out: execFileSync('gh', args, { ...quiet, encoding: 'utf8', timeout: 60000, maxBuffer: 64 << 20 }).trim() }; }
      catch (e) { return { ok: false, code: e.status ?? null, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() }; }
    };
    const disk = openBaseDisk(r.stateDir ? repoStateOf(r.stateDir) : null);
    const { latestOnBaseOf } = makeBaseReads({ gh, repo: ghRepoOf(r), branch, disk, workflows: () => repoWorkflows(r) });
    return (head, name) => { try { return latestOnBaseOf(head, name, true); } finally { disk.save(); } };
  },
  // origin fetched in `dir`, so its remote refs are as GitHub has them: true, or false when it failed.
  fetch: (dir) => { try { execFileSync('git', ['-C', dir, 'fetch', '-q', 'origin'], { ...quiet, timeout: 120000 }); return true; } catch { return false; } },
  // The newest PR merged in repo `slug` whose branch names `key` (a title is not enough: another
  // ticket's PR often names it), read once per process: { pr, mergedAt }, or null, also when unread.
  merged: (slug, key) => {
    const id = `${slug}\t${key}`;
    if (!mergedRead.has(id)) {
      let hit = null;
      try {
        const p = prsNaming(ghRepoOf({ slug }), 'merged', key, { fields: 'mergedAt' }).sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))[0];
        if (p) hit = { pr: Number(p.number), mergedAt: p.mergedAt ?? null };
      } catch { /* unread: no PR found */ }
      mergedRead.set(id, hit);
    }
    return mergedRead.get(id);
  },
  // The newest open PR whose title or branch names `key`: { pr, err }, pr null when none is open. Every
  // open PR is read, as GitHub's text search never reads a branch name.
  open: (r, key) => {
    try {
      const p = prsNaming(ghRepoOf(r), 'open', key, { fields: 'title', inTitle: true }).sort((a, b) => Number(b.number) - Number(a.number))[0];
      return { pr: p ? Number(p.number) : null, err: '' };
    } catch (e) { return { pr: null, err: one(e.stderr || e.message) }; }
  },
  // The repo's open ci-main-red issues assigned to the person: [{ number, title, url, createdAt }], none
  // when unread. With mirror reads on, the mirror's list for the §1 GitHub handle (needs-you-mirror.mjs);
  // else, as GitHub lists them for the login gh is signed in as.
  ciRed: (r) => {
    let handle = null;
    try { handle = repoConfigValue(r.slug, 'github-handle'); } catch { /* none: read live */ }
    const live = () => JSON.parse(execFileSync('gh', ['issue', 'list', '--repo', ghRepoOf(r), '--label', 'ci-main-red', '--state', 'open', '--assignee', '@me', '--limit', '5', '--json', 'number,title,url,createdAt'], quiet));
    try { return NM.ciRedIssues(ghRepoOf(r), handle, live); }
    catch { return []; }
  },
  // The repo's open PRs, on every base, with what GitHub says of each one's review and merge state:
  // at most OTHERS_PRS_MAX, none when unread; the GitHub mirror's open set with mirror reads on.
  othersPrs: (r) => {
    try { return NM.openPrs(ghRepoOf(r), 'number,title,author,baseRefName,createdAt,reviewDecision,mergeStateStatus', ['--limit', String(OTHERS_PRS_MAX)], { limit: OTHERS_PRS_MAX }); }
    catch { return []; }
  },
};
