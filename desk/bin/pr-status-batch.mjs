// Every open ticket PR's status, read once per supervisor tick for the whole repo, in GraphQL queries of
// at most CHUNK PRs each, and kept in <repo state>/pr-status-tick.json for every batch's pass in that
// tick. The supervisor names the file to its passes in DESK_PR_TICK; a pass answers a PR the file
// covers from it, with no GitHub read, and reads any other PR live (pass.mjs readPrStatus).
//
// Each PR is kept as `gh pr view --json <the pass's fields>` prints it (viewOf), so the pass turns it
// into a status exactly as it does a live read (pass/pr-status.mjs statusOfView). A PR whose checks,
// reviews or comments run past one page has the rest read here, up to MORE_PAGES; one past those is left
// out, and so read live. Other `gh pr view` reads of the pass take the fields the tick holds from it too (pass.mjs
// tickAnswer), so a pass with N open ticket PRs makes this one batched read and no per-PR view.
//
// The file: { repo, at, prs: { <n>: view }, queries: [{ prs: [n], cost, error? }] }. A file for another
// repo, or older than TICK_MAX_MS, is not read.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { writeTextAtomic } from './dir-lock.mjs';
import { ownPr } from './batch-state.mjs';
import { prsQuery } from './mirror/mirror.mjs';
import {
  COMMENT_NODE,
  REVIEW_NODE,
  REVIEWS_LAST,
  readPr,
  slugOf,
} from './mirror/store.mjs';

export const CHUNK = 50;
export const TICK_FILE = 'pr-status-tick.json';
export const TICK_ENV = 'DESK_PR_TICK';
// A tick runs every batch's pass one after another; a file older than this is an earlier tick's.
export const TICK_MAX_MS = 30 * 60 * 1000;
// While mirror reads are on, a mirror copy older than this gives way to the tick's batched read.
export const MIRROR_MAX_AGE_S = 90;
const CONTEXTS = 100;
// The conversation comments one page holds, newest first, as REVIEWS_LAST is for reviews.
const COMMENTS_LAST = 100;
// One query's gh call is ended after this, so a hung call cannot hold the supervisor's round.
export const QUERY_TIMEOUT_MS = 60 * 1000;
// gh prints a time GitHub has not set, and an empty enum, as these.
const ZERO_TIME = '0001-01-01T00:00:00Z';

// The fields of each PR, under the mirror's named-PR query (mirror.mjs prsQuery) and with its review
// node. Not the mirror's own fields: a status context's description is left out, as gh pr view has none,
// and the PR's author carries its type.
// The body and conversation comments are for the undraft step's read of a draft (pass/pr-read.mjs UNDRAFT_FIELDS).
// Each list takes the cursor its next page starts from (`more`), none for the first.
const from = (word, cursor) => (cursor ? `, ${word}: ${JSON.stringify(cursor)}` : '');
const LISTS = {
  reviews: (cursor) => `reviews(last: ${REVIEWS_LAST}${from('before', cursor)}) { totalCount pageInfo { startCursor } nodes { ${REVIEW_NODE} } }`,
  comments: (cursor) => `comments(last: ${COMMENTS_LAST}${from('before', cursor)}) { totalCount pageInfo { startCursor } nodes { ${COMMENT_NODE} } }`,
  checks: (cursor) => `commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { contexts(first: ${CONTEXTS}${from('after', cursor)}) { pageInfo { hasNextPage endCursor }
    nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { workflow { name } } } }
      ... on StatusContext { context state targetUrl createdAt } } } } } } }`,
};
const FIELDS = `state url updatedAt createdAt mergedAt isDraft reviewDecision mergeable mergeStateStatus headRefOid headRefName baseRefName baseRefOid
  body author { __typename login } mergeCommit { oid }
  ${LISTS.reviews()}
  ${LISTS.comments()}
  ${LISTS.checks()}`;
// The fields of each view (viewOf), by the names `gh pr view --json` gives them.
export const VIEW_FIELDS = new Set(['state', 'url', 'updatedAt', 'createdAt', 'mergedAt', 'isDraft', 'reviewDecision', 'mergeable', 'mergeStateStatus', 'headRefOid', 'headRefName',
  'baseRefName', 'baseRefOid', 'body', 'author', 'mergeCommit', 'reviews', 'comments', 'commits', 'statusCheckRollup']);
// A PR author's login as gh prints it: an account that is not a user (an App's bot) as app/<login>.
// A review's author gh prints as GitHub gives it.
const loginOf = (a) => (a?.login && a.__typename && a.__typename !== 'User' ? `app/${a.login}` : a?.login ?? '');

// A status check rollup node as gh's PR export writes it (cli/cli api/export_pr.go).
function rollupNode(c) {
  if (c?.__typename === 'CheckRun') {
    return { __typename: 'CheckRun', name: c.name ?? '', workflowName: c.checkSuite?.workflowRun?.workflow?.name ?? '', status: c.status ?? '',
      conclusion: c.conclusion ?? '', startedAt: c.startedAt ?? ZERO_TIME, completedAt: c.completedAt ?? ZERO_TIME, detailsUrl: c.detailsUrl ?? '' };
  }
  return { __typename: c?.__typename ?? 'StatusContext', context: c?.context ?? '', state: c?.state ?? '', targetUrl: c?.targetUrl ?? '', startedAt: c?.createdAt ?? ZERO_TIME };
}

// Whether a PR node carries all its checks and reviews.
const contextsOf = (node) => node?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
const cut = (list) => (list?.totalCount ?? 0) > (list?.nodes ?? []).length;
const whole = (node) => !contextsOf(node)?.pageInfo?.hasNextPage && !cut(node.reviews) && !cut(node.comments);
// The further pages of one PR a tick reads, so a PR with hundreds of reviews is still read once a tick
// rather than live by every step of every pass. Past them it is left out.
export const MORE_PAGES = 10;
// `node` with the rest of its reviews, comments and checks, `ask(fields)` giving the PR's node with
// those alone, or null where they could not all be read, or its head moved between two pages.
function completed(node, ask) {
  let x = node;
  for (let i = 0; i < MORE_PAGES && !whole(x); i++) {
    const parts = { reviews: cut(x.reviews) && x.reviews.pageInfo?.startCursor, comments: cut(x.comments) && x.comments.pageInfo?.startCursor,
      checks: contextsOf(x)?.pageInfo?.hasNextPage && contextsOf(x).pageInfo.endCursor };
    const wanted = Object.entries(parts).filter(([, cursor]) => cursor);
    const got = wanted.length ? ask(`headRefOid ${wanted.map(([k, cursor]) => LISTS[k](cursor)).join(' ')}`) : null;
    if (!got || got.headRefOid !== node.headRefOid) return null;
    const next = { ...x };
    for (const k of ['reviews', 'comments']) if (parts[k]) next[k] = { ...got[k], nodes: [...(got[k]?.nodes ?? []), ...x[k].nodes] };
    if (parts.checks) {
      const commit = x.commits.nodes[0].commit, more = contextsOf(got);
      if (!more) return null;
      next.commits = { nodes: [{ commit: { ...commit, statusCheckRollup: { contexts: { ...more, nodes: [...contextsOf(x).nodes, ...(more.nodes ?? [])] } } } }] };
    }
    x = next;
  }
  return whole(x) ? x : null;
}

// A PR node as `gh pr view --json` prints the fields the pass reads, or null where it is not whole.
export function viewOf(node) {
  if (!node?.state || !whole(node)) return null;
  const commit = node.commits?.nodes?.[0]?.commit ?? null;
  const contexts = commit?.statusCheckRollup?.contexts?.nodes;
  return {
    state: node.state, url: node.url ?? '', mergedAt: node.mergedAt ?? null, isDraft: !!node.isDraft, reviewDecision: node.reviewDecision ?? '',
    reviews: (node.reviews?.nodes ?? []).map((r) => ({ id: r.id ?? '', author: { login: r.author?.login ?? '' }, authorAssociation: r.authorAssociation ?? '', body: r.body ?? '', state: r.state ?? '',
      submittedAt: r.submittedAt ?? null, commit: { oid: r.commit?.oid ?? '' } })),
    mergeable: node.mergeable ?? '', mergeStateStatus: node.mergeStateStatus ?? '', headRefOid: node.headRefOid ?? '', headRefName: node.headRefName ?? '',
    baseRefName: node.baseRefName ?? '', baseRefOid: node.baseRefOid ?? '', author: { login: loginOf(node.author) },
    statusCheckRollup: contexts ? contexts.map(rollupNode) : null,
    commits: commit ? [{ oid: commit.oid, committedDate: commit.committedDate ?? null }] : [],
    mergeCommit: node.mergeCommit?.oid ? { oid: node.mergeCommit.oid } : null,
    // Kept only where the query asked for them: a tick file written before they were holds none.
    ...('body' in node ? { body: node.body ?? '' } : {}),
    ...('createdAt' in node ? { createdAt: node.createdAt ?? null } : {}),
    ...(node.comments ? { comments: (node.comments.nodes ?? []).map((c) => ({ id: c.id ?? '', author: { login: c.author?.login ?? '' },
      authorAssociation: c.authorAssociation ?? '', body: c.body ?? '', createdAt: c.createdAt ?? null, url: c.url ?? '' })) } : {}),
    // Moves on a comment too, which no other field here shows (supervisor.mjs outsideSig).
    ...(node.updatedAt ? { updatedAt: node.updatedAt } : {}),
  };
}

const ghRun = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  timeout: QUERY_TIMEOUT_MS, killSignal: 'SIGKILL' });

// The status of each of `numbers` in repo `repo` (owner/name), CHUNK PRs to a query. `run(args)` is gh,
// -> { status, stdout, stderr, error? }. A query GitHub answers with errors still gives the PRs it
// answered; after a query that timed out none is sent, and the PRs left are read live.
//   -> { views: { <n>: view }, queries: [{ prs, cost, error? }] }; a PR not in views is read live.
export function readStatuses({ repo, numbers, run = ghRun }) {
  const [owner, name] = String(repo).split('/');
  const views = {}, queries = [];
  const list = [...new Set(numbers.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  for (let i = 0; i < list.length; i += CHUNK) {
    const prs = list.slice(i, i + CHUNK);
    const r = run(['api', 'graphql', '-f', `query=${prsQuery(owner, name, prs, FIELDS)}`]);
    if (r?.error?.code === 'ETIMEDOUT') { queries.push({ prs, cost: null, error: `no answer in ${QUERY_TIMEOUT_MS / 1000}s` }); break; }
    let json = null;
    try { json = JSON.parse(String(r?.stdout ?? '')); } catch { /* unanswered */ }
    const found = json?.data?.repository;
    const errors = (json?.errors ?? []).map((e) => e?.message).filter(Boolean);
    const q = { prs, cost: json?.data?.rateLimit?.cost ?? null };
    if (!found) { queries.push({ ...q, error: errors.join('; ') || String(r?.stderr ?? '').trim().split('\n')[0] || `gh exited ${r?.status ?? '?'}` }); continue; }
    queries.push(errors.length ? { ...q, error: errors.join('; ') } : q);
    for (const n of prs) {
      const node = found[`pr${n}`];
      const v = viewOf(node?.state && !whole(node) ? completed(node, (fields) => {
        const m = run(['api', 'graphql', '-f', `query=${prsQuery(owner, name, [n], fields)}`]);
        let page = null;
        try { page = JSON.parse(String(m?.stdout ?? '')); } catch { /* unanswered: the PR is left out */ }
        queries.push({ prs: [n], cost: page?.data?.rateLimit?.cost ?? null, ...(page?.data?.repository ? {} : { error: `#${n}'s next page was not read` }) });
        return page?.data?.repository?.[`pr${n}`] ?? null;
      }) : node);
      if (v) views[n] = v;
    }
  }
  return { views, queries };
}

// The PRs of the queues' tickets a pass reads the status of: each ticket's own PR, unless its kept
// status already has that PR merged or closed.
export function openTicketPrs(queues) {
  const out = new Set();
  for (const q of queues) {
    for (const t of Object.values(q?.tickets ?? {})) {
      const n = t ? Number(ownPr(t)) : NaN;
      if (!Number.isInteger(n) || n <= 0) continue;
      if (Number(t.pr_status?.pr) === n && ['MERGED', 'CLOSED'].includes(t.pr_status?.state)) continue;
      out.add(n);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export const writeTick = (file, tick) => writeTextAtomic(file, `${JSON.stringify(tick)}\n`);

// The tick's views by PR number, from `file`, for repo `repo` (owner/name): empty with no file, one for
// another repo, or one older than TICK_MAX_MS.
export function readTick(file, repo, now = Date.now()) {
  const views = new Map();
  if (!file) return views;
  let tick;
  try { tick = JSON.parse(readFileSync(file, 'utf8')); } catch { return views; }
  if (String(tick?.repo ?? '').toLowerCase() !== String(repo ?? '').toLowerCase()) return views;
  const age = now - Date.parse(tick.at ?? '');
  if (!(age >= 0 && age <= TICK_MAX_MS)) return views;
  for (const [n, v] of Object.entries(tick.prs ?? {})) if (v?.state) views.set(Number(n), v);
  return views;
}

// Which read gives a PR's status while mirror reads are on: the mirror's copy (store.mjs readPr's
// answer) while it is fresh, fetched at most MIRROR_MAX_AGE_S ago and not marked stale, else the tick's
// batched read. -> 'mirror' | 'batch'
export function statusSource(copy, now = Date.now()) {
  if (!copy?.value || copy.stale) return 'batch';
  const age = now - Date.parse(copy.fetched_at ?? '');
  return age >= 0 && age <= MIRROR_MAX_AGE_S * 1000 ? 'mirror' : 'batch';
}

// How many of `numbers` the mirror's copy would serve were mirror reads on (statusSource), `copyOf(n)`
// being store.mjs readPr's answer for PR n (null with no copy, or no mirror).
export const mirrorServes = (numbers, copyOf, now = Date.now()) => numbers.filter((n) => statusSource(copyOf(n), now) === 'mirror').length;

// mirrorServes against this machine's mirror for repo `repo` (owner/name): 0 with no mirror to read.
// The supervisor counts through here, so it imports no mirror module itself: a suite runs a copy of it
// beside linked modules, where a './mirror/' import from the copy finds nothing.
export function mirrorFresh(repo, numbers, now = Date.now()) {
  try { const slug = slugOf(repo); return mirrorServes(numbers, (n) => readPr(slug, n), now); } catch { return 0; }
}

// The supervisor log's line for a tick's read, with `fresh` the PRs the mirror would serve.
export function tickLine(numbers, { views, queries }, fresh = 0) {
  const costs = queries.map((q) => q.cost ?? '?').join(', ');
  const said = queries.filter((q) => q.error).map((q) => q.error);
  const live = numbers.length - Object.keys(views).length;
  return `PR status: ${Object.keys(views).length} of ${numbers.length} open ticket PRs read in ${queries.length} ${queries.length === 1 ? 'query' : 'queries'} (cost ${costs})`
    + `${live ? `; ${live} left to each pass's live read` : ''}${fresh ? `; the mirror held ${fresh} under ${MIRROR_MAX_AGE_S}s old` : ''}`
    + `${said.length ? `; GitHub said: ${said.join('; ')}` : ''}`;
}
