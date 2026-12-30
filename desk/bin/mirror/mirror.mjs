#!/usr/bin/env node
// The GitHub mirror: one daemon per computer keeps every configured repo's open PRs, their checks and
// reviews on disk (store.mjs), so a process can read a PR, or wait for a change, without asking GitHub.
//   node mirror.mjs run                     the daemon (the service runs it; KeepAlive restarts it)
//   node mirror.mjs read <repo> <pr> [--timeout <s>]
//                                           one PR: { value, fetched_at, source, age_s, stale, why,
//                                           fingerprint }, fetched on demand when it is outside the open
//                                           set, or waited for after a write; exit 1 when value is null
//   node mirror.mjs touch <repo> <pr>       a process wrote to the PR: reads are stale until it is fetched again
//   node mirror.mjs refresh <repo> <pr> [--timeout <s>] [--display]
//                                           fetch the PR again and wait for it (60s): the read plus
//                                           { refreshed }; exit 1 when no new copy came in time.
//                                           --display: only to show it, so it waits below the reserve
//   node mirror.mjs status                  { running, mode, heartbeat_at, repos: [{ synced_at, seq, … }], events }
//                                           from disk; exit 1 when no daemon is running
//   node mirror.mjs wait <repo> --since <n> [--timeout <s>]
//                                           wait for the repo's sequence number to pass <n>: { seq, changed };
//                                           exit 1 when the timeout (60s) passed first
//   node mirror.mjs install                 the service (service.mjs); run-by.mjs ensure installs it
//   node mirror.mjs shadow [--hours <n>]    per gate field, how often the gate's and the pass's live reads
//                                           disagreed with the mirror over the last n hours (24): shadow.mjs
// <repo> is a slug (owner__name) or owner/name.
//
// Each cycle (a minute), for each repo: one conditional read of its open-PR list, which GitHub answers
// 304 when nothing changed and does not count; then, when due, one snapshot, the batched GraphQL query
// for every open PR, 100 to a page. A snapshot is due on the daemon's first cycle (it reconciles the
// repo: no read is fresh until then), every cycle while any PR has a check running or failed, or a merge
// state or mergeability GitHub answered UNKNOWN, when the list read
// says it changed (until a snapshot has read that change), and otherwise every SNAPSHOT_IDLE_MS, or
// SNAPSHOT_EMPTY_MS for a repo with no open PR. Past the daemon's first snapshot of a repo, a snapshot
// is light: it reads each PR's own fields and check rollup state, and only the PRs whose head,
// updatedAt or rollup state moved, or with a check running or failed, have their checks, reviews and review
// threads read again, each at least every FULL_EVERY_MS; a PR's review threads and head check contexts
// past the snapshot's first page are paged through in the same cycle. Each repo has an hourly budget of GraphQL
// points (REPO_POINTS_KEY, repoBudget): a repo that spent it in the last hour is snapshotted at most
// every OVER_BUDGET_EVERY_MS, logged once, until its spend is under it. A
// snapshot page GitHub fails with a 5xx or a timeout is asked again at half the size, down to MIN_PAGE,
// and the repo's next snapshot starts at the size this one ended at; after PAGE_GROW_AFTER snapshots in a
// row succeed at a reduced size without stepping down, the size doubles, up to 100. A snapshot GitHub fails is not tried
// again for 2, 4, 8, 16, then every 30 minutes (store.mjs snapshotBackoffMs), whatever makes it due. A
// snapshot that got no HTTP answer at all is tried again the next cycle, with no back-off. A cycle that
// read no snapshot rechecks the repo's open PRs, while its hourly budget has room: one query reads every
// PR's merge state, rollup state and how many of its checks are in each state, and another the checks of
// each PR with one running, or whose rollup state or counts moved, at the size its snapshots answer at. A
// 304 with no change waiting for a snapshot then counts every stored PR as fetched, bar one found UNKNOWN,
// closed or at another head, one whose checks were due and not read, and one the recheck did not cover that
// has a check running or failed or reads BLOCKED. A snapshot that changes any stored PR, or the open set,
// bumps the repo's sequence number, which wakes waiters. A rate-limit bucket that answered 0 remaining, or
// refused a read whatever its headers say is left, is not read again until its reset plus a random 0 to 120
// seconds. The daemon stays idle, reading nothing, while the machine profile's `github-mirror` row is off, and exits after desk is updated so the service starts the new
// code. Its gh calls carry the mirror role in the GitHub call log (gh-calls.mjs), and each answer's
// rate-limit headers become the machine's budget figure for the token identity that answered it
// (gh-budget.mjs): the App installation's for a repo read as the App, else the gh login's.
//
// With the machine profile's `github-reserve` row on, the mirror keeps gh-budget.mjs RESERVE_SHARE of
// each bucket for writes and the person's own sessions: while the core or graphql figure of the identity
// a repo reads as is below it, the repo is read (its list, and its snapshot when due) at most every
// RESERVE_EVERY_MS, and a request asked for display only, or only because the stored copy is old, waits,
// until the figure is above the reserve again or the bucket resets. A request from a write, or for a PR outside the open set, is still served.
//
// Each repo is read as its owner's GitHub App installation where the daemon has the App (app-token.mjs),
// else on the gh login, and each identity's rate-limit buckets are kept apart. A read answered 401 on an
// installation token mints a new one and is tried once more; a second 401 reads it on the gh login and
// leaves that owner there for app-token.mjs RETRY_MS. Each cycle records who read each repo, and why
// any read on the gh login, in the store's app.json, which health.mjs names.
//
// With the machine profile's github-relay-queue row set, the daemon also reads the GitHub relay's hints
// from this computer's queue (events.mjs, which says what each hint reads): while the relay beats, a
// cycle makes only the recheck above and every repo is reconciled every 10 minutes; while it is quiet,
// the cycle polls as above. status's `events` and the health line say which.
//
// A PR read whole carries its conversation comments too, which a light snapshot keeps as stored; only
// relay comment hints keep them current, so readers take them from the mirror in events mode alone
// (reads.mjs textRead). Each repo cycled, and each issues hint, also lists its open ci-main-red issues
// assigned to the person's configured login (listIssues), which needs-you reads (reads.mjs issuesRead).
import { spawnSync } from 'node:child_process';
import { isMain } from '../is-main.mjs';
import * as E from '../desk-env.mjs';
import { ghCallPath, httpHeader, identityOf, readCalls, splitHttp } from '../gh-calls.mjs';
import { belowReserve, figure, headersOf, readBudget, readingOf, record as recordBudget, reserveShare } from '../gh-budget.mjs';
import { readInstalled } from '../installed.mjs';
import { benchSettingError } from '../machine.mjs';
import * as S from './store.mjs';
import * as C from './client.mjs';
import * as V from './events.mjs';
import { install } from './service.mjs';
import { appAuth } from './app-token.mjs';

export const JITTER_MS = 120 * 1000;
// Below the reserve, a repo is read at most this often.
export const RESERVE_EVERY_MS = 5 * 60 * 1000;
// Between rechecks, the stored PRs are marked current again once that moves their time on by this much.
const REMARK_MS = 10 * 1000;
const PAGE = 100, CONTEXTS = 100, MORE_CONTEXTS = 100, THREADS = 20, MORE_THREADS = 100, COMMENTS = 100;
// A snapshot page GitHub fails with a 5xx or a timeout (the query took too long) is asked again at half
// as many PRs, down to MIN_PAGE. After PAGE_GROW_AFTER snapshots in a row succeed at a reduced size with
// no step-down, the next one asks for twice as many, up to PAGE.
const MIN_PAGE = 10, PAGE_GROW_AFTER = 5;
const tooHeavy = (a) => a.status >= 500 || (a.json?.errors ?? []).some((e) => /time(d)? ?out/i.test(e.message ?? ''));

const ghRun = (args, env) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
const say = (line) => console.log(`${new Date().toISOString()} ${line}`);

// What `gh api -i` printed, read: { status, etag, json, rate, err, head, body }, `rate` the answer's
// rate-limit headers ({ resource, limit, remaining, reset }) or null where it carried none.
export function answerOf(r) {
  const { status, head, body } = splitHttp(r?.stdout);
  const etag = httpHeader(head, 'etag');
  const h = headersOf(head);
  const rate = h.remaining == null ? null : { resource: h.resource, limit: h.limit, remaining: h.remaining, reset: h.reset };
  let json = null;
  try { json = body.trim() ? JSON.parse(body) : null; } catch { /* not JSON */ }
  return { status, etag, json, rate, err: String(r?.stderr ?? '').trim(), head, body };
}

const lit = JSON.stringify;
const PR_SCALARS = `number title url body createdAt state mergedAt closedAt isDraft author { login } headRefName headRefOid baseRefName baseRefOid
  updatedAt mergeCommit { oid } mergeStateStatus mergeable reviewDecision autoMergeRequest { enabledAt mergeMethod }`;
// The light snapshot's fields: a PR's own fields and its head's check rollup state, without its checks,
// reviews or review threads, which cost nearly all of a snapshot's points.
const PR_LIGHT = `${PR_SCALARS}
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state } } } }`;
const CONTEXT_NODE = `__typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl checkSuite { workflowRun { workflow { name } } } }
      ... on StatusContext { context state description targetUrl createdAt }`;
// How many of a head's checks are in each state (countsOf), which costs no more however many there are.
const COUNTS = 'checkRunCountsByState { state count } statusContextCountsByState { state count }';
const COMMENTS_FIELD = `comments(first: ${COMMENTS}) { totalCount pageInfo { hasNextPage endCursor } nodes { ${S.COMMENT_NODE} } }`;
const PR_FIELDS = `${PR_SCALARS}
  reviews(last: ${S.REVIEWS_LAST}) { nodes { ${S.REVIEW_NODE} } }
  reviewThreads(first: ${THREADS}) { totalCount pageInfo { hasNextPage endCursor } nodes { ${S.THREAD_NODE} } }
  ${COMMENTS_FIELD}
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state contexts(first: ${CONTEXTS}) { totalCount pageInfo { hasNextPage endCursor } ${COUNTS}
    nodes { ${CONTEXT_NODE} } } } } } }`;
// The snapshot: a page of a repo's open PRs (`page` of them), oldest first, with what the gate and the
// merge driver read of each. The repo is written into the query, not passed as a variable, so the call
// log can name it. `light` asks for PR_LIGHT's fields only.
export const snapshotQuery = (owner, name, page = PAGE, light = false) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) {
    pullRequests(states: OPEN, first: ${Number(page)}, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor } nodes { ${light ? PR_LIGHT : PR_FIELDS} } } } }`;
// A PR's review threads past those the snapshot carried.
export const threadsQuery = (owner, name, number) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) { pullRequest(number: ${Number(number)}) {
    reviewThreads(first: ${MORE_THREADS}, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${S.THREAD_NODE} } } } } }`;
// A PR's conversation comments past those the snapshot carried.
export const commentsQuery = (owner, name, number) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) { pullRequest(number: ${Number(number)}) {
    comments(first: ${COMMENTS}, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${S.COMMENT_NODE} } } } } }`;
// A PR's head check contexts past those the snapshot carried, with the head's oid so a head that moved
// between the two reads is not stitched onto the first page.
export const contextsQuery = (owner, name, number) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) { pullRequest(number: ${Number(number)}) {
    commits(last: 1) { nodes { commit { oid statusCheckRollup { contexts(first: ${MORE_CONTEXTS}, after: $after) { pageInfo { hasNextPage endCursor }
      nodes { ${CONTEXT_NODE} } } } } } } } } }`;
// What a relay hint reads again of a PR (events.mjs): its reviews and review threads with its review
// decision, its conversation comments, or its head's check rollup, each with its head so a head that
// moved is read whole instead, and its merge state, which any of them can change.
const MERGE_FIELDS = 'mergeStateStatus mergeable';
const PR_REVIEWS = `number headRefOid updatedAt ${MERGE_FIELDS} reviewDecision
  reviews(last: ${S.REVIEWS_LAST}) { nodes { ${S.REVIEW_NODE} } }
  reviewThreads(first: ${THREADS}) { totalCount pageInfo { hasNextPage endCursor } nodes { ${S.THREAD_NODE} } }`;
const PR_COMMENTS = `number headRefOid updatedAt ${MERGE_FIELDS}
  ${COMMENTS_FIELD}`;
const PR_CHECKS = `number headRefOid updatedAt ${MERGE_FIELDS}
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { state contexts(first: ${CONTEXTS}) { totalCount pageInfo { hasNextPage endCursor } ${COUNTS}
    nodes { ${CONTEXT_NODE} } } } } } }`;
// What a recheck reads of every stored open PR: its merge state, and its head's check rollup state and counts.
const PR_MERGE = `number state headRefOid baseRefOid ${MERGE_FIELDS}
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 1) { ${COUNTS} } } } } }`;
// Named PRs, open or not, in one query: each under the alias `pr<n>`, with `fields` of each (the
// mirror's own by default; the supervisor tick's status read gives its own, pr-status-batch.mjs).
export const prsQuery = (owner, name, numbers, fields = PR_FIELDS) => `query { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) { ${numbers.map((n) => `pr${Number(n)}: pullRequest(number: ${Number(n)}) { ${fields} }`).join(' ')} } }`;

const PENDING = new Set(['PENDING', 'EXPECTED']);
// A check contexts connection's COUNTS as one line, the states no check is in left out, or null where the
// read has none.
function countsOf(ctx) {
  const of = (kind, list) => (list ?? []).filter((c) => c.count > 0).map((c) => `${kind} ${c.state} ${c.count}`);
  if (!Array.isArray(ctx?.checkRunCountsByState) || !Array.isArray(ctx.statusContextCountsByState)) return null;
  return [...of('check', ctx.checkRunCountsByState), ...of('status', ctx.statusContextCountsByState)].sort().join(', ');
}
// One snapshot node as the store keeps it. `more` is the rest of its review threads, where it had more
// than the snapshot carried: { nodes, complete }; `moreChecks` the rest of its head's check contexts,
// and `moreComments` the rest of its conversation comments, alike. A node read without its comments (a
// light snapshot, a part read) gives none.
export function prOf(n, more = null, moreChecks = null, moreComments = null) {
  const commit = n.commits?.nodes?.[0]?.commit;
  const roll = commit?.statusCheckRollup, ctx = roll?.contexts, th = n.reviewThreads;
  const contexts = [...(ctx?.nodes ?? []), ...(moreChecks?.nodes ?? [])].map((c) => (c.__typename === 'StatusContext'
    ? { kind: 'status', name: c.context, status: PENDING.has(c.state) ? 'PENDING' : 'COMPLETED', conclusion: PENDING.has(c.state) ? null : c.state, started_at: c.createdAt ?? null, completed_at: null, url: c.targetUrl ?? null, description: c.description ?? null }
    : { kind: 'check', name: c.name, status: c.status, conclusion: c.conclusion ?? null, started_at: c.startedAt ?? null, completed_at: c.completedAt ?? null, url: c.detailsUrl ?? null, workflow: c.checkSuite?.workflowRun?.workflow?.name ?? null }));
  const firstPage = th?.pageInfo?.hasNextPage ? false : true;
  const list = [...(th?.nodes ?? []), ...(more?.nodes ?? [])].map(S.threadOf);
  const counts = countsOf(ctx);
  const headAt = commit && (!n.headRefOid || commit.oid === n.headRefOid) ? commit.committedDate ?? null : null;
  return {
    number: n.number, title: n.title ?? null, url: n.url ?? null, body: n.body ?? null, created_at: n.createdAt ?? null,
    state: n.state ?? null, merged_at: n.mergedAt ?? null, closed_at: n.closedAt ?? null,
    draft: !!n.isDraft, author: n.author?.login ?? null,
    head_ref: n.headRefName ?? null, head_sha: n.headRefOid ?? commit?.oid ?? null, head_at: headAt,
    base_ref: n.baseRefName ?? null, base_sha: n.baseRefOid ?? null, merge_commit: n.mergeCommit?.oid ?? null, updated_at: n.updatedAt ?? null,
    merge_state: n.mergeStateStatus ?? null, mergeable: n.mergeable ?? null, review_decision: n.reviewDecision ?? null,
    auto_merge: n.autoMergeRequest ? { enabled_at: n.autoMergeRequest.enabledAt ?? null, method: n.autoMergeRequest.mergeMethod ?? null } : null,
    checks: { state: roll?.state ?? null, complete: !ctx?.pageInfo?.hasNextPage || !!moreChecks?.complete, ...(counts == null ? {} : { counts }), contexts },
    reviews: (n.reviews?.nodes ?? []).map(S.reviewOf),
    threads: {
      total: th?.totalCount ?? 0,
      unresolved: list.filter((t) => !t.resolved).length,
      complete: firstPage || !!more?.complete,
      list,
    },
    ...(n.comments ? { comments: {
      total: n.comments.totalCount ?? 0,
      complete: !n.comments.pageInfo?.hasNextPage || !!moreComments?.complete,
      list: [...(n.comments.nodes ?? []), ...(moreComments?.nodes ?? [])].map(S.commentOf),
    } } : {}),
  };
}
// Whether any of a PR's checks is still queued or running.
export const running = (pr) => PENDING.has(pr?.checks?.state) || (pr?.checks?.contexts ?? []).some((c) => c.status !== 'COMPLETED');
// Whether any of a PR's checks failed. A failed check can be re-run, which moves neither the PR's head,
// its updatedAt nor its open-PR list entry, nor its rollup state while another check stays failed.
const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED']);
export const failedCheck = (pr) => (pr?.checks?.contexts ?? []).some((c) => FAILED.has(c.conclusion));
// Whether GitHub answered a PR's merge state or mergeability UNKNOWN, which it does while it computes
// them: the copy does not hold the value yet.
export const unknownMerge = (pr) => pr?.merge_state === 'UNKNOWN' || pr?.mergeable === 'UNKNOWN';
// Whether a stored copy may count as fetched again without being read: none of the above, nor BLOCKED,
// which GitHub changes to CLEAN some time after the last check ends.
const settled = (pr) => !running(pr) && !failedCheck(pr) && !unknownMerge(pr) && pr?.merge_state !== 'BLOCKED';

// Whether the checks of `v`, a stored PR's value, need reading again, its head's rollup state now being
// `state`: that moved, a check is running, not every check was read, or one may have been re-run. With none
// running, a re-run moves how many checks are in each state (`counts`, countsOf), and one that has finished
// again sends a relay hint; where either read has no counts, any failed check may have been re-run.
const checksDue = (v, state, counts = null) => running(v) || v.checks?.complete === false || (v.checks?.state ?? null) !== state
  || (counts != null && v.checks?.counts != null ? v.checks.counts !== counts : failedCheck(v));

// A stored PR's checks, reviews and review threads are read in full again at least this often, however
// unchanged the light snapshot finds it: a thread resolved need not move the PR's updatedAt.
export const FULL_EVERY_MS = 30 * 60 * 1000;
// Whether `n`, a PR node of the light snapshot, is unchanged from `p`, its stored entry: the same head
// and updatedAt, no checks to read again (checksDue), and every thread read.
export function unchanged(p, n) {
  const v = p?.value;
  if (!v || !n) return false;
  const state = n.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state ?? null;
  return v.head_sha === n.headRefOid && v.updated_at === n.updatedAt && !checksDue(v, state) && v.threads?.complete !== false;
}
// An unchanged PR as the light snapshot read it: its own fields from `n`, its checks, reviews, threads
// and comments as stored in `p`.
const keptPr = (p, n) => ({ ...prOf(n), checks: p.value.checks, reviews: p.value.reviews, threads: p.value.threads,
  ...(p.value.comments ? { comments: p.value.comments } : {}) });

// The bucket a resource's reads spend for the repo being read: the gh login's is the resource's own
// name, an App installation's `<resource>@<owner>`, as each installation has its own.
const bucketKey = (ctx, resource) => S.bucketName(resource, ctx.as?.app ? ctx.as.owner : null);
// Records an answer's rate-limit headers as its bucket's figures, and as a reading for the machine's
// budget (gh-budget.mjs) under the identity that answered (the App installation's while the repo reads
// as the App, else the gh login's), dated when the answer came, so the figure is that call's from then on.
function noteRate(ctx, a, resource) {
  const got = readingOf(a.head, { status: a.status, body: a.body, resource, source: 'mirror', now: ctx.clock() });
  const identity = ctx.as?.app ? ctx.as.identity : ctx.identity;
  if (got) store(ctx, () => { for (const l of recordBudget(identity, { answers: [got], root: ctx.root, now: ctx.clock() })) ctx.log(l); });
  // A refused answer reads 0 left (readingOf) even where its headers name points left: GitHub refuses a
  // query costing more than the bucket has, and the bucket must wait for its reset rather than be asked
  // again every cycle.
  const rate = got?.refused === 'primary' ? got.reading : a.rate;
  if (!rate) return;
  ctx.buckets[bucketKey(ctx, rate.resource || resource)] = { limit: rate.limit, remaining: rate.remaining, reset: rate.reset, at: new Date(ctx.now).toISOString() };
  ctx.bucketsDirty = true;
}
// Whether a read from `resource` may go now. A bucket last seen at 0 remaining waits until its reset
// plus a random 0 to JITTER_MS, chosen once and logged once.
export function bucketOpen(ctx, kind) {
  const resource = bucketKey(ctx, kind);
  const b = ctx.buckets[resource];
  if (!b || b.remaining !== 0 || !Number.isFinite(b.reset)) return true;
  if (!b.resume_at) {
    const extra = Math.floor(ctx.rand() * (JITTER_MS + 1));
    b.resume_at = new Date(b.reset * 1000 + extra).toISOString();
    ctx.bucketsDirty = true;
    ctx.log(`the ${resource} rate-limit bucket is empty: no ${resource} read until ${b.resume_at} (its reset ${new Date(b.reset * 1000).toISOString()} plus ${Math.round(extra / 1000)}s)`);
  }
  return ctx.now >= Date.parse(b.resume_at);
}

// The bucket below the reserve for the repo being read, as ctx.as: the first of core and graphql whose
// machine budget figure (gh-budget.mjs, read afresh, so a reading from this cycle counts) is under
// ctx.reserve of its limit, for the identity the repo reads as. -> { resource, identity, remaining,
// limit, reset, kept }, or null with the reserve off, no figure, or both above it.
export function reserveLow(ctx) {
  if (!(ctx.reserve > 0)) return null;
  const identity = ctx.as?.app ? ctx.as.identity : ctx.identity;
  const budget = readBudget(ctx.root)[identity] ?? {};
  for (const resource of ['core', 'graphql']) {
    const low = belowReserve(figure(budget[resource], ctx.now), ctx.reserve);
    if (low) return { resource, identity, ...low };
  }
  return null;
}

const failure = (a) => (a.json?.errors?.length ? a.json.errors.map((e) => e.message).join('; ') : `HTTP ${a.status ?? '?'}${a.err ? `: ${a.err}` : ''}`);

// The environment gh reads as `as`: an installation's token in GH_TOKEN, which gh takes before its own
// login, and its name for the call log; undefined, the daemon's own, for the gh login.
const envOf = (as) => (as?.app ? { ...process.env, GH_TOKEN: as.token, DESK_GH_IDENTITY: as.identity } : undefined);
// One gh read for the repo being cycled, as ctx.as. An installation token answered 401 is minted again
// and the read tried once more; a second 401, or no token to try, reads it on the gh login, where the
// owner stays for RETRY_MS (app-token.mjs).
function gh(ctx, args) {
  const a = answerOf(ctx.run(args, envOf(ctx.as)));
  if (a.status !== 401 || !ctx.as?.app) return a;
  const { owner } = ctx.as;
  ctx.log(`${owner}: GitHub refused the App installation token (HTTP 401), so a new one is minted and the read tried once more`);
  ctx.as = ctx.auth.renew(owner, ctx.now);
  if (ctx.as.app) {
    const b = answerOf(ctx.run(args, envOf(ctx.as)));
    if (b.status !== 401) return b;
    ctx.auth.refuse(owner, 'its App installation token was refused twice (HTTP 401)', ctx.now);
    ctx.as = { app: false, owner, why: 'its App installation token was refused twice (HTTP 401)' };
  }
  ctx.log(`${owner}: ${ctx.as.why}, so its repos read on the gh login`);
  return answerOf(ctx.run(args, envOf(ctx.as)));
}

// The rest of one of a PR's connections, after `cursor`, a page per request held to the graphql bucket:
// its GraphQL nodes. `query` is the page's query, `connOf(data)` the connection in its answer, `what` the
// connection's name for the log, and `stop(data)`, where given, a reason a page that answered still
// leaves the rest unread. -> { nodes, complete, calls, cost }
function restOf(owner, name, number, cursor, ctx, { query, connOf, what, stop = () => null }) {
  const nodes = [];
  let calls = 0, cost = 0;
  for (let after = cursor; after;) {
    if (!bucketOpen(ctx, 'graphql')) return { nodes, complete: false, calls, cost };
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${query}`, '-f', `after=${after}`]);
    calls++;
    noteRate(ctx, a, 'graphql');
    cost += a.json?.data?.rateLimit?.cost ?? 0;
    const conn = connOf(a.json?.data);
    if (a.status !== 200 || a.json?.errors?.length || !conn) {
      ctx.log(`${owner}/${name}#${number}: the rest of its ${what} could not be read: ${failure(a)}`);
      return { nodes, complete: false, calls, cost };
    }
    const why = stop(a.json.data);
    if (why) {
      ctx.log(`${owner}/${name}#${number}: ${why}`);
      return { nodes, complete: false, calls, cost };
    }
    nodes.push(...(conn.nodes ?? []));
    after = conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
  }
  return { nodes, complete: true, calls, cost };
}

// The rest of one PR's review threads, after `cursor`. -> restOf's answer
const moreThreads = (owner, name, number, cursor, ctx) => restOf(owner, name, number, cursor, ctx, {
  query: threadsQuery(owner, name, number), what: 'review threads', connOf: (d) => d?.repository?.pullRequest?.reviewThreads,
});

// The rest of one PR's conversation comments, after `cursor`. -> restOf's answer
const moreComments = (owner, name, number, cursor, ctx) => restOf(owner, name, number, cursor, ctx, {
  query: commentsQuery(owner, name, number), what: 'comments', connOf: (d) => d?.repository?.pullRequest?.comments,
});

// The rest of one PR's head check contexts, after `cursor`, for the head `oid` the first page was read
// at. A head that moved since leaves them incomplete, for the next snapshot to read whole. -> restOf's answer
const headOf = (d) => d?.repository?.pullRequest?.commits?.nodes?.[0]?.commit;
const moreContexts = (owner, name, number, oid, cursor, ctx) => restOf(owner, name, number, cursor, ctx, {
  query: contextsQuery(owner, name, number), what: 'check contexts', connOf: (d) => headOf(d)?.statusCheckRollup?.contexts,
  stop: (d) => (oid && headOf(d).oid !== oid ? 'its head moved while the rest of its check contexts were read, so they are read whole at the next snapshot' : null),
});

// One snapshot of a repo's open PRs, `page` to a query, every request held to the graphql bucket. A page
// GitHub fails with a 5xx or a timeout is asked again from the same cursor at half the size, down to
// MIN_PAGE, and the rest of the snapshot keeps the size that answered. `page` in the answer is the size
// the snapshot ended at, `calls` counts every request sent, failed ones too, and `cost` the points
// GitHub reported for them.
//
// With `stored` (the repo's stored entries a light snapshot may keep: { <n>: entry }), the pages ask for
// PR_LIGHT's fields only, and only the PRs not `unchanged` from their stored entry are then read in full
// (readChanged); the rest keep their stored checks, reviews and threads. `reused` names those.
//   -> { prs, calls, cost, page, reused } | { error, calls, cost, page, slow, unanswered }: `slow` when
//      GitHub failed it with a 5xx or a timeout at MIN_PAGE; `unanswered` when GitHub did not fail it:
//      the graphql bucket stopped it, or no HTTP answer came back
// The size to ask a failed read again at: half of `page`, down to MIN_PAGE, where GitHub failed `a` with a
// 5xx or a timeout and `page` is above MIN_PAGE, logged with `what` naming the read; else null.
function halved(a, page, ctx, what) {
  if (!tooHeavy(a) || page <= MIN_PAGE) return null;
  const half = Math.max(MIN_PAGE, Math.floor(page / 2));
  ctx.log(`${what} was answered ${failure(a)}, so it is asked again at ${half}`);
  return half;
}
export function snapshot(owner, name, ctx, page = PAGE, stored = null) {
  const nodes = [];
  let calls = 0, cost = 0;
  for (let after = null; ;) {
    // A page that empties the bucket stops the snapshot: a part of the open PRs is never stored.
    if (!bucketOpen(ctx, 'graphql')) return { error: 'the graphql rate-limit bucket emptied part way through', calls, cost, page, unanswered: true };
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${snapshotQuery(owner, name, page, !!stored)}`, ...(after ? ['-f', `after=${after}`] : [])]);
    calls++;
    noteRate(ctx, a, 'graphql');
    const conn = a.json?.data?.repository?.pullRequests;
    const ok = a.status === 200 && !a.json?.errors?.length && conn;
    const half = ok ? null : halved(a, page, ctx, `${owner}/${name}: the snapshot at ${page} PRs a page`);
    if (half) { page = half; continue; }
    if (!ok) return { error: failure(a), calls, cost, page, slow: tooHeavy(a), unanswered: a.status == null };
    cost += a.json.data.rateLimit?.cost ?? 0;
    nodes.push(...(conn.nodes ?? []));
    after = conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
    if (!after) break;
  }
  if (!stored) {
    const done = withThreads(owner, name, nodes, ctx);
    return { prs: done.prs, calls: calls + done.calls, cost: cost + done.cost, page, reused: [] };
  }
  const reused = nodes.filter((n) => unchanged(stored[n.number], n)).map((n) => n.number);
  const got = readChanged(owner, name, nodes.map((n) => n.number).filter((n) => !reused.includes(n)), ctx, page);
  calls += got.calls; cost += got.cost;
  if (got.error) return { ...got, calls, cost };
  const full = new Map(got.prs.map((p) => [p.number, p]));
  return { prs: nodes.map((n) => full.get(n.number) ?? keptPr(stored[n.number], n)), calls, cost, page: got.page, reused };
}

// The named open PRs a light snapshot found changed, read in full, `page` to a query and held to the
// graphql bucket as the snapshot's pages are: a query GitHub fails with a 5xx or a timeout is asked again
// at half as many, down to MIN_PAGE. Any PR not read fails it.
//   -> { prs, calls, cost, page } | { error, calls, cost, page, slow, unanswered }, as snapshot's
function readChanged(owner, name, numbers, ctx, page) {
  const nodes = [];
  let calls = 0, cost = 0;
  for (let i = 0; i < numbers.length;) {
    if (!bucketOpen(ctx, 'graphql')) return { error: 'the graphql rate-limit bucket emptied part way through', calls, cost, page, unanswered: true };
    const chunk = numbers.slice(i, i + page);
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${prsQuery(owner, name, chunk)}`]);
    calls++;
    noteRate(ctx, a, 'graphql');
    const repo = a.json?.data?.repository;
    const ok = a.status === 200 && repo && chunk.every((n) => repo[`pr${n}`]);
    const half = ok ? null : halved(a, page, ctx, `${owner}/${name}: the changed PRs at ${page} a query`);
    if (half) { page = half; continue; }
    if (!ok) return { error: a.status === 200 && repo ? `PRs ${chunk.filter((n) => !repo[`pr${n}`]).join(', ')} were not read: ${failure(a)}` : failure(a), calls, cost, page, slow: tooHeavy(a), unanswered: a.status == null };
    cost += a.json.data.rateLimit?.cost ?? 0;
    nodes.push(...chunk.map((n) => repo[`pr${n}`]));
    i += chunk.length;
  }
  const done = withThreads(owner, name, nodes, ctx);
  return { prs: done.prs, calls: calls + done.calls, cost: cost + done.cost, page };
}

// PR nodes as the store keeps them, each with the rest of its review threads, of its conversation
// comments and of its head's check contexts read. -> { prs, calls, cost }
function withThreads(owner, name, nodes, ctx) {
  let calls = 0, cost = 0;
  const prs = nodes.map((n) => {
    let more = null, moreChecks = null, moreText = null;
    if (n.reviewThreads?.pageInfo?.hasNextPage) {
      more = moreThreads(owner, name, n.number, n.reviewThreads.pageInfo.endCursor, ctx);
      calls += more.calls; cost += more.cost;
    }
    if (n.comments?.pageInfo?.hasNextPage) {
      moreText = n.comments.pageInfo.endCursor ? moreComments(owner, name, n.number, n.comments.pageInfo.endCursor, ctx) : { nodes: [], complete: false, calls: 0, cost: 0 };
      calls += moreText.calls; cost += moreText.cost;
    }
    const commit = n.commits?.nodes?.[0]?.commit, page = commit?.statusCheckRollup?.contexts?.pageInfo;
    if (page?.hasNextPage) {
      moreChecks = page.endCursor ? moreContexts(owner, name, n.number, commit.oid ?? null, page.endCursor, ctx) : { nodes: [], complete: false, calls: 0, cost: 0 };
      calls += moreChecks.calls; cost += moreChecks.cost;
    }
    return prOf(n, more, moreChecks, moreText);
  });
  return { prs, calls, cost };
}

// Named PRs of a repo, open or not, `page` to a query, held to the graphql bucket, each with `fields`
// (PR_FIELDS, the whole PR, by default; a part's fields leave the rest of prOf's answer empty). A query
// GitHub fails with a 5xx or a timeout is asked again at half as many, down to MIN_PAGE.
//   -> { prs, gone: [numbers GitHub has no PR for], calls, cost }; a PR in neither could not be read now.
export function fetchPrs(owner, name, numbers, ctx, fields = PR_FIELDS, page = PAGE) {
  const nodes = [], gone = [];
  let calls = 0, cost = 0;
  for (let i = 0, chunk; i < numbers.length; i += chunk.length) {
    chunk = numbers.slice(i, i + page);
    if (!bucketOpen(ctx, 'graphql')) break;
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${prsQuery(owner, name, chunk, fields)}`]);
    calls++;
    noteRate(ctx, a, 'graphql');
    cost += a.json?.data?.rateLimit?.cost ?? 0;
    const half = halved(a, chunk.length, ctx, `${owner}/${name}: ${chunk.length} PRs a query`);
    if (half) { page = half; chunk = []; continue; }
    const repo = a.json?.data?.repository;
    if (a.status !== 200 || !repo) { ctx.log(`${owner}/${name}: PRs ${chunk.join(', ')} could not be read: ${failure(a)}`); continue; }
    for (const n of chunk) {
      if (repo[`pr${n}`]) { nodes.push(repo[`pr${n}`]); continue; }
      const e = (a.json.errors ?? []).find((x) => (x.path ?? []).includes(`pr${n}`));
      if (e?.type === 'NOT_FOUND') gone.push(n);
      else ctx.log(`${owner}/${name}#${n} could not be read: ${e?.message ?? 'no answer'}`);
    }
  }
  const done = withThreads(owner, name, nodes, ctx);
  return { prs: done.prs, gone, calls: calls + done.calls, cost: cost + done.cost };
}

// A copy fetched on request is kept this long once its PR has left the open set.
export const CLOSED_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const SHUT = new Set(['CLOSED', 'MERGED']);

// Serves a repo's waiting requests (`asked`): drops each a stored copy already answers (a snapshot this
// cycle), then fetches the rest in one query. An open PR's copy goes to the open set, a closed or
// merged one's to closed.json; a change to either bumps the sequence number. A request whose PR could
// not be read (an empty bucket, an error) waits for the next round. Between cycles (ctx.cycleAt set),
// a PR already fetched on request since that cycle began waits for the next one: one fetch a cycle.
// With the repo's bucket below the reserve (`low`, reserveLow), a request asked for display only, or only
// because an open PR's stored copy is old, waits; the latter waits too while the repo's hourly budget has no room.
function serveRequests({ slug, ghRepo }, asked, ctx, low = null) {
  const { root, now } = ctx;
  const at = new Date(now).toISOString();
  const open = S.readPrs(slug, root) ?? { at, prs: {} }, closed = S.readClosed(slug, root) ?? { prs: {} };
  const stored = (q) => open.prs[q.number] ?? closed.prs[q.number];
  const answered = (q) => { const p = stored(q); return p && !S.asksPast(q, p); };
  const fetchedThisCycle = (q) => { const p = stored(q); return ctx.cycleAt != null && p?.source === 'request' && Date.parse(p.fetched_at) >= ctx.cycleAt; };
  for (const q of asked.filter(answered)) S.dropRequest(slug, q.number, Date.parse(stored(q).fetched_at), root);
  const waiting = asked.filter((q) => !answered(q) && !fetchedThisCycle(q));
  const room = hasRoom(S.readRepo(slug, root), wholePoints(waiting.length), ctx);
  const due = waiting.filter((q) => !(low && q.display) && !(q.aged && open.prs[q.number] && (low || !room))).map((q) => q.number);
  if (!due.length || !bucketOpen(ctx, 'graphql')) return;
  const [owner, name] = ghRepo.split('/');
  const got = fetchPrs(owner, name, due, ctx);
  ctx.fetches.push({ repo: ghRepo, numbers: due, calls: got.calls, cost: got.cost });
  if (got.cost) store(ctx, () => { const r = S.readRepo(slug, root); if (r) S.writeRepo(slug, { ...r, spent: spentAfter(r, got.cost, now) }, root); });
  // The fetch went out after every request it serves was read, so its copy is stamped no earlier than
  // the latest of them, though `now` was taken before they were read.
  const servedAt = Math.max(now, ...asked.filter((q) => due.includes(q.number)).map((q) => Date.parse(q.at)));
  const fetched = new Date(servedAt).toISOString();
  const was = contents(open) + contents(closed);
  place(open, closed, got, fetched, 'request', now);
  if (!keep(slug, open, closed, was, ctx)) return;
  for (const n of [...got.prs.map((p) => p.number), ...got.gone]) S.dropRequest(slug, n, servedAt, root);
}

// Puts whole PRs fetched at `fetched` (fetchPrs's `got`) into the open set or closed.json by their
// state, from `source`, and drops closed copies kept past CLOSED_KEEP_MS at `now`.
function place(open, closed, got, fetched, source, now) {
  for (const pr of got.prs) {
    const entry = { value: pr, fetched_at: fetched, source, fingerprint: S.fingerprint(pr), full_at: fetched };
    if (SHUT.has(pr.state)) { closed.prs[pr.number] = entry; delete open.prs[pr.number]; } else { open.prs[pr.number] = entry; delete closed.prs[pr.number]; }
  }
  for (const n of got.gone) { closed.prs[n] = { value: null, fetched_at: fetched, source, fingerprint: null }; delete open.prs[n]; }
  for (const [n, p] of Object.entries(closed.prs)) if (now - Date.parse(p.fetched_at) > CLOSED_KEEP_MS) delete closed.prs[n];
}
// Writes a repo's open set and closed.json, first bumping its sequence number where either's contents
// moved from `was`. -> whether every write went
function keep(slug, open, closed, was, ctx) {
  if (was !== contents(open) + contents(closed) && !store(ctx, () => S.bumpSeq(slug, ctx.root))) return false;
  return store(ctx, () => S.writePrs(slug, open, ctx.root)) && store(ctx, () => S.writeClosed(slug, closed, ctx.root));
}

// Runs `write`, collecting a failure for the cycle's one line rather than throwing. -> whether it wrote.
function store(ctx, write) {
  try { write(); return true; } catch (e) { ctx.failed.push(e); return false; }
}
// What a waiter is woken for: any stored PR's value, the open set included.
const contents = (prs) => JSON.stringify(Object.entries(prs?.prs ?? {}).map(([n, p]) => [n, JSON.stringify(p.value)]).sort());

// GraphQL points the mirror spent on a repo in the last SPEND_WINDOW_MS, from its repo.json `r`, whose
// `spent` is [[<ISO time>, <points>]] for each snapshot and fetch on request that reported a cost.
export const SPEND_WINDOW_MS = 60 * 60 * 1000;
const spentWithin = (r, now) => (r?.spent ?? []).filter(([at]) => now - Date.parse(at) < SPEND_WINDOW_MS);
export const spentIn = (r, now) => spentWithin(r, now).reduce((s, [, p]) => s + p, 0);
// `r`'s spent list at `now`, with `points` more spent then.
const spentAfter = (r, points, now) => [...spentWithin(r, now), ...(points > 0 ? [[new Date(now).toISOString(), points]] : [])];

// The machine profile row giving the GraphQL points an hour the mirror may spend on one repo. Unset, a
// repo's budget is REPO_POINTS_SHARE of the hourly limit of the graphql bucket it reads from (the App
// installation's 5,400, so 1,350), so no one repo can spend the bucket.
export const REPO_POINTS_KEY = 'github-mirror-repo-points';
export const REPO_POINTS_SHARE = 0.25;
const DEFAULT_GRAPHQL_LIMIT = 5000;
// A repo over its budget has its snapshot read at most this often, until its last hour's spend is under it.
export const OVER_BUDGET_EVERY_MS = 10 * 60 * 1000;
// The repo being cycled's hourly budget: ctx.repoPoints where the row sets it, else the share of its bucket.
export function repoBudget(ctx) {
  if (Number.isFinite(ctx.repoPoints) && ctx.repoPoints > 0) return ctx.repoPoints;
  const limit = ctx.buckets?.[bucketKey(ctx, 'graphql')]?.limit;
  return Math.floor((Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_GRAPHQL_LIMIT) * REPO_POINTS_SHARE);
}
// Whether `points` more fit in the hourly budget of the repo being read, whose repo.json is `r`.
const hasRoom = (r, points, ctx) => spentIn(r, ctx.now) + points <= repoBudget(ctx);
// The points reading the checks (PR_CHECKS) of the stored PR values `prs` may cost: their commits, their
// check contexts, at least one for each query of `page` PRs, and a query for each PR with more than CONTEXTS
// of them.
const checkPoints = (prs, page = PAGE) => Math.max(2 * Math.ceil(prs.length / PAGE), Math.ceil(prs.length / page)) + prs.filter((v) => (v.checks?.contexts ?? []).length > CONTEXTS).length;
// The points reading `n` PRs whole may cost: GitHub counts a point for each 100 of their connections.
const PR_CONNECTIONS = 5;
const wholePoints = (n) => Math.ceil((PR_CONNECTIONS * n) / 100);
// The machine profile's REPO_POINTS_KEY row as a number of points, or null where it is unset or is not
// one by the rule `desk-env machine set` checks it with (machine.mjs benchSettingError).
export function repoPointsRow(value = E.machineValue(REPO_POINTS_KEY)) {
  return value == null || benchSettingError(REPO_POINTS_KEY, value) ? null : Number(String(value).trim());
}

// The red-main alarm's issues (needs-you.mjs ci-red items): the repo's open issues with ISSUE_LABEL
// assigned to the person, by their configured login (`ctx.assignee(slug)`), never by whoever the token
// reading them is, so a read as the App lists the person's. One conditional REST read, which GitHub
// answers 304 at no cost while nothing changed. A repo with no login configured lists none.
export const ISSUE_LABEL = 'ci-main-red';
export const issuesPath = (ghRepo, login) => `repos/${ghRepo}/issues?labels=${ISSUE_LABEL}&state=open&assignee=${encodeURIComponent(login)}&per_page=${PAGE}`;
function listIssues({ slug, ghRepo }, ctx) {
  const login = String(ctx.assignee(slug) ?? '').trim().replace(/^@/, '');
  if (!login || !bucketOpen(ctx, 'core')) return;
  const had = S.readIssues(slug, ctx.root);
  const same = !!had && String(had.login ?? '').toLowerCase() === login.toLowerCase();
  const a = gh(ctx, ['api', '-i', issuesPath(ghRepo, login), ...(same && had.etag ? ['-H', `If-None-Match: ${had.etag}`] : [])]);
  noteRate(ctx, a, 'core');
  const at = new Date(ctx.now).toISOString();
  if (a.status === 304 && same) { store(ctx, () => S.writeIssues(slug, { ...had, at }, ctx.root)); return; }
  if (a.status !== 200 || !Array.isArray(a.json)) { ctx.log(`${ghRepo}: its ${ISSUE_LABEL} issues could not be listed: ${failure(a)}`); return; }
  const list = a.json.filter((i) => i && !i.pull_request).map((i) => ({ number: i.number, title: i.title ?? '', url: i.html_url ?? null, createdAt: i.created_at ?? null }));
  store(ctx, () => S.writeIssues(slug, { at, login, etag: a.etag ?? null, list }, ctx.root));
}

// Reads again what GitHub changes of a repo's stored open PRs (`open`, its prs.json) with no relay hint
// and no move of its open-PR list: every PR's merge state (BLOCKED turned CLEAN after its last check, a
// conflict from a base that moved), then the checks of each PR checksDue names, at the page size the repo's
// snapshots answer at. Folds both into `open`, leaving fetched_at to the caller. A read the reserve,
// a closed bucket or the repo's hourly budget (`repo`, its repo.json, whose spend it adds to) has no
// room for is not made.
//   -> { left: Set(<n>), moved: [n] }: `left`, the PRs whose copy may not count as fetched now; `moved`,
//      those closed or at another head than the stored one, to be read whole
function recheck({ ghRepo }, open, repo, ctx) {
  const [owner, name] = ghRepo.split('/');
  const values = () => Object.values(open.prs ?? {}).map((p) => p.value).filter(Boolean);
  const read = (numbers, fields, points, why, page) => {
    if (!numbers.length || reserveLow(ctx) || !bucketOpen(ctx, 'graphql') || !hasRoom(repo, points, ctx)) return { prs: [], gone: [] };
    const got = fetchPrs(owner, name, numbers, ctx, fields, page);
    ctx.fetches.push({ repo: ghRepo, numbers, calls: got.calls, cost: got.cost, why });
    repo.spent = spentAfter(repo, got.cost, ctx.now);
    return got;
  };
  // Folds `fields` of a PR read into its stored copy; false where its head moved or it closed.
  const fold = (pr, fields) => {
    const p = open.prs[pr.number];
    if (pr.head_sha !== p.value.head_sha || SHUT.has(pr.state)) return false;
    p.value = { ...p.value, merge_state: pr.merge_state, mergeable: pr.mergeable, ...fields };
    p.fingerprint = S.fingerprint(p.value);
    return true;
  };
  const all = values(), pages = Math.ceil(all.length / PAGE);
  const merge = read(all.map((v) => v.number), PR_MERGE, 2 * pages, 'merge state recheck');
  const moved = new Set(merge.gone), states = new Map();
  for (const pr of merge.prs) if (fold(pr, { base_sha: pr.base_sha })) states.set(pr.number, pr.checks); else moved.add(pr.number);
  const due = values().filter((v) => states.has(v.number) && checksDue(v, states.get(v.number).state, states.get(v.number).counts));
  const checks = read(due.map((v) => v.number), PR_CHECKS, checkPoints(due, repo.page), 'check recheck', repo.page);
  for (const n of checks.gone) moved.add(n);
  const unread = new Set(due.map((v) => v.number));
  for (const pr of checks.prs) if (fold(pr, { checks: pr.checks, head_at: pr.head_at })) unread.delete(pr.number); else moved.add(pr.number);
  const left = new Set(values().filter((v) => moved.has(v.number) || unread.has(v.number) || unknownMerge(v) || (!states.has(v.number) && !settled(v))).map((v) => v.number));
  return { left, moved: [...moved] };
}
// Runs recheck and writes what it folded into `open`, bumping the repo's sequence number first, and sets
// the figures of `repo` that make its snapshot due. -> recheck's answer, or null where the store did not
// keep it
function recheckKept({ slug, ghRepo }, open, repo, ctx) {
  const was = contents(open);
  const got = recheck({ ghRepo }, open, repo, ctx);
  const prs = Object.values(open.prs).map((p) => p.value);
  repo.running = prs.some(running);
  repo.failed = prs.some(failedCheck);
  repo.unknown = prs.some(unknownMerge);
  if (was === contents(open)) return got;
  return store(ctx, () => S.bumpSeq(slug, ctx.root)) && store(ctx, () => S.writePrs(slug, open, ctx.root)) ? got : null;
}

function cycleRepo({ slug, ghRepo }, ctx) {
  const { root, now } = ctx;
  const at = new Date(now).toISOString();
  const [owner, name] = ghRepo.split('/');
  const repo = { ...(S.readRepo(slug, root) ?? {}), repo: ghRepo };
  const had = S.readPrs(slug, root);
  ctx.as = ctx.auth ? ctx.auth.as(owner, now) : null;
  const asked = ctx.requests.filter((q) => q.slug === slug);
  // Below the reserve, a repo read in the last RESERVE_EVERY_MS is not read this cycle; only its
  // requests that are not for display are served.
  const low = reserveLow(ctx);
  if (low) {
    ctx.reserved[ghRepo] = low;
    const lastRead = Math.max(Date.parse(repo.list_at ?? '') || 0, Date.parse(repo.snapshot_at ?? '') || 0);
    if (now - lastRead < RESERVE_EVERY_MS) {
      if (asked.length) serveRequests({ slug, ghRepo }, asked, ctx, low);
      return;
    }
  }
  let list = null;
  if (bucketOpen(ctx, 'core')) {
    list = gh(ctx, ['api', '-i', `repos/${ghRepo}/pulls?state=open&sort=updated&direction=desc&per_page=${PAGE}`,
      ...(repo.etag ? ['-H', `If-None-Match: ${repo.etag}`] : []), '--jq', 'length']);
    noteRate(ctx, list, 'core');
    repo.list_at = at;
    repo.list_status = list.status;
    if (list.status !== 200 && list.status !== 304) ctx.log(`${ghRepo}: the open-PR list read failed: ${failure(list)}`);
    // A changed list is kept as read, so the next read of it costs a 304, and stays pending until a
    // snapshot has read what changed.
    if (list.status === 200) {
      if (list.etag) repo.etag = list.etag;
      repo.list_pending = true;
    }
  }
  const last = repo.snapshot_at ? Date.parse(repo.snapshot_at) : 0;
  const reconciling = !had || last < Date.parse(ctx.startedAt);
  // A repo that spent its hourly budget is snapshotted at most every OVER_BUDGET_EVERY_MS, whatever else
  // makes it due; one with no open PRs and no change since its last snapshot, every SNAPSHOT_EMPTY_MS.
  const budget = repoBudget(ctx), spent = spentIn(repo, now);
  const over = spent >= budget;
  if (over && !repo.over_budget) {
    repo.over_budget = { since: at, spent, budget };
    ctx.log(`${ghRepo}: the mirror spent ${spent} GraphQL points on it in the last hour, over its budget of ${budget}, so its snapshot is read at most every ${OVER_BUDGET_EVERY_MS / 60000} minutes until the last hour's spend is under the budget`);
  } else if (!over && repo.over_budget) {
    ctx.log(`${ghRepo}: the last hour's spend (${spent} GraphQL points) is under its budget of ${budget} again, so it is read as usual`);
    delete repo.over_budget;
  }
  const empty = !!had && !Object.keys(had.prs ?? {}).length && !repo.list_pending;
  repo.cadence = over ? 'over budget' : repo.running ? 'checks running' : repo.failed ? 'checks failed' : repo.unknown ? 'merge state unknown' : empty ? 'no open PRs' : 'idle';
  repo.cadence_ms = over ? OVER_BUDGET_EVERY_MS : repo.running || repo.failed || repo.unknown ? S.CYCLE_MS : empty ? S.SNAPSHOT_EMPTY_MS : S.SNAPSHOT_IDLE_MS;
  // A reconcile (every repo's, or this one's) reads every PR whole, so a change the events missed that
  // does not move a PR's updatedAt (a thread resolved) is still read and counted.
  const forced = ctx.reconcile === true || (ctx.reconcile instanceof Set && ctx.reconcile.has(slug));
  // A stored PR whose hinted read did not happen makes the snapshot due, so it is read whole soon.
  const owes = !!had && Object.entries(had.prs ?? {}).some(([n, p]) => ctx.unread(slug, n, p));
  const due = reconciling || forced || owes || (over ? now - last >= OVER_BUDGET_EVERY_MS
    : repo.running || repo.failed || repo.unknown || !!repo.list_pending || now - last >= (empty ? S.SNAPSHOT_EMPTY_MS : S.SNAPSHOT_IDLE_MS));
  // A repo whose snapshot failed waits out its back-off whatever makes the snapshot due.
  const backingOff = !!repo.backoff_until && now < Date.parse(repo.backoff_until);
  let snapped = false;
  if (due && !backingOff && bucketOpen(ctx, 'graphql')) {
    const size = repo.page ?? PAGE;
    // Past the first snapshot since the daemon started, a stored PR read in full in the last FULL_EVERY_MS,
    // and not asked for again since (a write the PR's updatedAt need not show), may be kept as it is.
    const reusable = reconciling || forced ? {} : Object.fromEntries(Object.entries(had.prs ?? {}).filter(([n, p]) => p.full_at && !running(p.value)
      && now - Date.parse(p.full_at) < FULL_EVERY_MS && !S.asksPast(asked.find((q) => String(q.number) === n), p) && !ctx.unread(slug, n, p)));
    const snap = snapshot(owner, name, ctx, size, Object.keys(reusable).length ? reusable : null);
    repo.spent = spentAfter(repo, snap.cost ?? 0, now);
    ctx.snapshots.push({ repo: ghRepo, calls: snap.calls ?? 0, cost: snap.cost ?? null, error: snap.error ?? null, reused: snap.reused?.length ?? 0 });
    // The next snapshot starts at the size this one ended at, so a run of failures does not ask for every
    // size again each time.
    if (snap.page !== size) repo.page = snap.page;
    // A reduced size grows back once it has answered PAGE_GROW_AFTER snapshots in a row; a step-down, or
    // a failure GitHub answered, starts the count again.
    if (snap.page !== size || (snap.error && !snap.unanswered)) delete repo.page_successes;
    else if (!snap.error && size < PAGE) {
      repo.page_successes = (repo.page_successes ?? 0) + 1;
      if (repo.page_successes >= PAGE_GROW_AFTER) {
        const grown = Math.min(PAGE, size * 2);
        ctx.log(`${ghRepo}: ${repo.page_successes} snapshots in a row answered at ${size} PRs a page, so the next asks for ${grown}`);
        if (grown === PAGE) delete repo.page; else repo.page = grown;
        delete repo.page_successes;
      }
    }
    if (snap.error) ctx.log(`${ghRepo}: the snapshot failed: ${snap.error}`);
    if (snap.error && !snap.unanswered) {
      const n = (repo.snapshot_failures ?? 0) + 1;
      repo.snapshot_failures = n;
      repo.snapshot_failed_since ??= at;
      repo.snapshot_error = snap.error;
      repo.backoff_ms = S.snapshotBackoffMs(n);
      repo.backoff_until = new Date(now + repo.backoff_ms).toISOString();
      const why = snap.slow ? `the snapshot fails at ${snap.page} PRs a page too` : `the snapshot failed ${n} time${n === 1 ? '' : 's'} in a row`;
      ctx.log(`${ghRepo}: ${why}, so the repo is backing off: no snapshot until ${repo.backoff_until} (${repo.backoff_ms / 60000} minutes)`);
    } else if (!snap.error) {
      const prs = {};
      for (const pr of snap.prs) {
        const full_at = snap.reused.includes(pr.number) ? had.prs[pr.number].full_at : at;
        prs[pr.number] = { value: pr, fetched_at: at, source: 'snapshot', fingerprint: S.fingerprint(pr), full_at };
      }
      const next = { at, prs };
      const ids = new Set([...Object.keys(had?.prs ?? {}), ...Object.keys(prs)]);
      ctx.snapshots.at(-1).changed = had ? [...ids].filter((n) => (had.prs?.[n]?.fingerprint ?? null) !== (prs[n]?.fingerprint ?? null)).length : 0;
      // The sequence moves before the PRs are written: a write lost between the two wakes a waiter
      // early, and the next snapshot moves it again, so no change goes unannounced.
      if (contents(had) !== contents(next) && !store(ctx, () => S.bumpSeq(slug, root))) return;
      if (!store(ctx, () => S.writePrs(slug, next, root))) return;
      // A PR back in the open set (reopened) leaves closed.json, or it would answer once the PR leaves again.
      const closed = S.readClosed(slug, root);
      if (Object.keys(closed?.prs ?? {}).some((n) => prs[n])) {
        for (const n of Object.keys(prs)) delete closed.prs[n];
        store(ctx, () => S.writeClosed(slug, closed, root));
      }
      snapped = true;
      if (forced) ctx.reconciled.push(slug);
      repo.snapshot_at = at;
      repo.synced_at = at;
      repo.snapshot_cost = snap.cost;
      repo.snapshot_calls = snap.calls;
      repo.running = snap.prs.some(running);
      repo.failed = snap.prs.some(failedCheck);
      repo.unknown = snap.prs.some(unknownMerge);
      for (const k of ['list_pending', 'snapshot_failures', 'snapshot_failed_since', 'snapshot_error', 'backoff_ms', 'backoff_until']) delete repo[k];
    }
  }
  // With no snapshot read (none due, or one backing off), the PRs' merge states, which no change of the
  // list shows, are read again.
  let rechecked = null;
  if (!snapped && Object.keys(had?.prs ?? {}).length) {
    rechecked = recheckKept({ slug, ghRepo }, had, repo, ctx);
    if (!rechecked) return;
    if (rechecked.moved.length) repo.list_pending = true;
  }
  // An unchanged list, and none changed since the last snapshot: every stored PR is as it was, so it
  // counts as fetched now, except one a process has asked to fetch again (a write the list does not
  // show, such as a review), one whose hinted read did not happen (ctx.unread), and one the recheck
  // left (or, with no recheck, while no check runs, one not `settled`).
  if (!snapped && list?.status === 304 && (rechecked || !repo.running) && !repo.list_pending && had) {
    for (const [n, p] of Object.entries(had.prs ?? {})) {
      if (S.asksPast(asked.find((q) => String(q.number) === n), p) || ctx.unread(slug, n, p) || (rechecked ? rechecked.left.has(Number(n)) : !settled(p.value))) continue;
      p.fetched_at = at; p.source = 'list 304';
    }
    if (!store(ctx, () => S.writePrs(slug, { ...had, at }, root))) return;
    repo.synced_at = at;
  }
  store(ctx, () => S.writeRepo(slug, repo, root));
  listIssues({ slug, ghRepo }, ctx);
  // The reads above may have taken the bucket below the reserve: read again for the requests.
  const lowNow = reserveLow(ctx);
  if (lowNow) ctx.reserved[ghRepo] = lowNow;
  else delete ctx.reserved[ghRepo];
  if (asked.length) serveRequests({ slug, ghRepo }, asked, ctx, lowNow);
}

// A cycle's (or serve's) state. `clock` runs on from `now` as real time passes, so a budget reading is
// dated when its answer came; `identity` is whose token gh used on the gh login (gh-budget.mjs), a repo
// read as the App answering as its installation's identity instead.
// `reserve` is the share of each bucket kept in reserve (gh-budget.mjs RESERVE_SHARE), 0 with the
// machine profile's github-reserve row off. `repoPoints` is the REPO_POINTS_KEY row (repoPointsRow), null
// where unset. `reconcile` makes every repo's snapshot due, whatever its cadence (true), or those of the
// slugs in a Set; `reconciled` collects the slugs it made due whose snapshot was read and kept.
// `unread(slug, n, copy)` says whether a stored PR's hinted read did not happen (events.mjs unreadFor).
// `assignee(slug)` is the login whose ci-main-red issues the repo lists (listIssues), null for none.
const context = ({ root, now, run, auth = null, log, rand, startedAt, cycleAt = null, identity, reserve = 0, repoPoints = null, reconcile = false, unread = () => false, assignee = () => null }) => {
  const began = Date.now();
  return { root, now, clock: () => now + (Date.now() - began), run, auth, as: null, log, rand, identity, startedAt: startedAt ?? new Date(now).toISOString(),
    cycleAt, reserve, repoPoints, reconcile, unread, assignee, reconciled: [], reserved: {}, buckets: S.readBuckets(root), bucketsDirty: false, failed: [], snapshots: [], fetches: [], requests: S.readRequests(root) };
};
// `reserved` is each repo whose bucket was below the reserve: { <owner/name>: reserveLow's answer }.
function finish(ctx) {
  if (ctx.bucketsDirty) store(ctx, () => S.writeBuckets(ctx.buckets, ctx.root));
  if (ctx.failed.length) ctx.log(`the mirror's store under ${ctx.root} could not be written (${ctx.failed.length} write${ctx.failed.length === 1 ? '' : 's'} this cycle): ${ctx.failed[0].message}`);
  return { snapshots: ctx.snapshots, fetches: ctx.fetches, failed: ctx.failed.length, reserved: ctx.reserved };
}
// Drops requests for a repo the mirror does not keep, once they are older than a held daemon record.
function dropStray(repos, ctx) {
  for (const q of ctx.requests) if (!repos.some((r) => r.slug === q.slug) && ctx.now - Date.parse(q.at) > S.HELD_MS) S.dropRequest(q.slug, q.number, ctx.now, ctx.root);
}

// Serves waiting requests between cycles, for `repos` at `now` (cycle's arguments), the current cycle
// having begun at `cycleAt` (ms; a PR fetched on request since then waits for the next), each repo read
// as its owner's identity from `auth`, as in cycle. -> as cycle, without reads
export function serve({ repos, root = S.mirrorRoot(), now = Date.now(), run = ghRun, auth = null, log = say, rand = Math.random, cycleAt = null, identity = identityOf(), reserve = 0, repoPoints = null }) {
  const ctx = context({ root, now, run, auth, log, rand, cycleAt, identity, reserve, repoPoints });
  for (const r of repos) {
    const asked = ctx.requests.filter((q) => q.slug === r.slug);
    if (!asked.length) continue;
    try {
      ctx.as = auth ? auth.as(r.ghRepo.split('/')[0], now) : null;
      serveRequests(r, asked, ctx, reserveLow(ctx));
    } catch (e) { log(`${r.ghRepo}: ${e.message}`); }
  }
  dropStray(repos, ctx);
  return finish(ctx);
}

// Applies one repo's due relay work `w` (events.mjs dueWork's, for the repo): a closed PR is moved to
// closed.json and the base tip recorded, both from the hint alone; an issues hint lists the repo's
// ci-main-red issues again (listIssues); then one query reads the review part of every PR a review hint
// named, one the comments of every PR a comment hint named (marked dirty until it answers), one the
// check part of every PR a check hint's head names (the PRs it named, else the open PRs at that head) and
// of those other hints name with a check running or failed,
// and one reads whole every PR a hint asked for whole, or whose head moved from the stored one. Below
// the reserve, only the reads are left to the next reconcile.
// -> { read: [n], unread: [n] }: the PRs read, and those a hint asked to read that were not
function hintRepo({ slug, ghRepo }, w, ctx) {
  const { root, now } = ctx;
  const at = new Date(now).toISOString();
  const [owner, name] = ghRepo.split('/');
  const open = S.readPrs(slug, root) ?? { at, prs: {} }, closed = S.readClosed(slug, root) ?? { prs: {} };
  const was = contents(open) + contents(closed);
  const moved = [];
  for (const c of w.closed) {
    const p = open.prs[c.number];
    if (!p?.value) continue;
    const value = { ...p.value, state: c.merged ? 'MERGED' : 'CLOSED', closed_at: c.at, merged_at: c.merged ? c.at : null, merge_commit: c.merged ? c.merge_commit : null, auto_merge: null };
    closed.prs[c.number] = { value, fetched_at: at, source: 'hint', fingerprint: S.fingerprint(value) };
    delete open.prs[c.number];
    moved.push(c.number);
  }
  if (w.push) store(ctx, () => S.writeRepo(slug, { ...(S.readRepo(slug, root) ?? { repo: ghRepo }), base_tip: { ...w.push, source: 'hint' } }, root));
  const reviewNums = w.reviews, commentNums = w.comments ?? [];
  const checkNums = w.checks.flatMap((c) => (c.numbers.length ? c.numbers : Object.values(open.prs).filter((p) => p.value?.head_sha === c.sha).map((p) => p.value.number)));
  // A comment hint marks the PR's stored comments dirty first: no reader takes them until a read
  // replaces them, so one that does not happen leaves them dirty.
  for (const n of commentNums) {
    const p = open.prs[n];
    if (p?.value) open.prs[n] = { ...p, value: { ...p.value, comments: { ...(p.value.comments ?? { total: 0, complete: false, list: [] }), dirty: at } } };
  }
  // A PR an earlier hinted read left unread, or a request waits on (a pass wrote to it), is read whole,
  // never in part: a part read would stamp the part it did not read current with it, answering the request.
  const whole = new Set(w.pr);
  for (const n of [...reviewNums, ...commentNums, ...checkNums]) {
    const p = open.prs[n];
    if (p?.value && (ctx.unread(slug, n, p) || S.asksPast(S.readRequest(slug, n, root), p))) whole.add(n);
  }
  ctx.as = ctx.auth ? ctx.auth.as(owner, now) : null;
  // A review or comment hint's PR with a check running or failed has its checks read too, as no hint tells
  // of one run again; where the repo's hourly budget has no room for that, it keeps the freshness it had.
  const unsure = [...new Set([...reviewNums, ...commentNums])].filter((n) => !checkNums.includes(n) && open.prs[n]?.value && (running(open.prs[n].value) || failedCheck(open.prs[n].value)));
  const room = hasRoom(S.readRepo(slug, root), checkPoints(unsure.map((n) => open.prs[n].value)), ctx);
  if (room) checkNums.push(...unsure);
  const low = reserveLow(ctx);
  if (low && (w.pr.length || w.reviews.length || commentNums.length || w.checks.length || w.issues)) ctx.log(`${ghRepo}: the ${low.resource} budget is below the reserve, so its relay hints' reads wait for the next reconcile`);
  if (w.issues && !low) listIssues({ slug, ghRepo }, ctx);
  let cost = 0;
  // `parted`: PRs a part read answered; `wholeRead`: PRs read whole; `unread`: PRs a read asked for did
  // not answer. `stamp` keeps each part-read PR's stored freshness, put back where another part failed.
  const parted = new Set(), wholeRead = new Set(), unread = new Set(), stamp = {};
  // Reads `fields` of the open PRs `numbers` and folds `partOf(pr)` into each stored copy at the same head.
  const part = (numbers, fields, why, partOf) => {
    const nums = [...new Set(numbers)].filter((n) => open.prs[n]?.value && !whole.has(n));
    if (!nums.length) return;
    if (low || !bucketOpen(ctx, 'graphql')) { for (const n of nums) unread.add(n); return; }
    const got = fetchPrs(owner, name, nums, ctx, fields);
    ctx.fetches.push({ repo: ghRepo, numbers: nums, calls: got.calls, cost: got.cost, why });
    cost += got.cost;
    for (const n of got.gone) whole.add(n);
    const ok = new Set();
    for (const pr of got.prs) {
      const p = open.prs[pr.number];
      if (pr.head_sha !== p.value.head_sha) { whole.add(pr.number); continue; }
      const value = { ...p.value, ...partOf(pr), merge_state: pr.merge_state, mergeable: pr.mergeable, updated_at: pr.updated_at ?? p.value.updated_at };
      stamp[pr.number] ??= { fetched_at: p.fetched_at, source: p.source };
      open.prs[pr.number] = { ...p, value, fetched_at: at, source: 'hint', fingerprint: S.fingerprint(value) };
      ok.add(pr.number);
      parted.add(pr.number);
    }
    for (const n of nums) if (!ok.has(n) && !whole.has(n)) unread.add(n);
  };
  part(reviewNums, PR_REVIEWS, 'review hint', (pr) => ({ review_decision: pr.review_decision, reviews: pr.reviews, threads: pr.threads }));
  part(commentNums, PR_COMMENTS, 'comment hint', (pr) => ({ comments: pr.comments }));
  part(checkNums, PR_CHECKS, 'check hint', (pr) => ({ checks: pr.checks, head_at: pr.head_at }));
  if (whole.size && !low && bucketOpen(ctx, 'graphql')) {
    const got = fetchPrs(owner, name, [...whole], ctx);
    ctx.fetches.push({ repo: ghRepo, numbers: [...whole], calls: got.calls, cost: got.cost, why: 'pull request hint' });
    cost += got.cost;
    place(open, closed, got, at, 'hint', now);
    for (const n of [...got.prs.map((p) => p.number), ...got.gone]) wholeRead.add(n);
  }
  for (const n of whole) if (!wholeRead.has(n)) unread.add(n);
  if (cost) store(ctx, () => { const r = S.readRepo(slug, root); if (r) S.writeRepo(slug, { ...r, spent: spentAfter(r, cost, now) }, root); });
  // Only a whole read clears a failed read: a part that answered does not cancel another that did not,
  // and the PR keeps the freshness it had before this turn.
  const missed = [...unread].filter((n) => !wholeRead.has(n));
  for (const n of [...missed, ...(room ? [] : unsure.filter((u) => !wholeRead.has(u)))]) if (stamp[n] && open.prs[n]) open.prs[n] = { ...open.prs[n], ...stamp[n] };
  const read = [...new Set([...parted, ...wholeRead])].filter((n) => !missed.includes(n));
  // A read the store did not keep is no read, and a PR a close hint moved is still open on disk.
  return keep(slug, open, closed, was, ctx) ? { read, unread: missed } : { read: [], unread: [...new Set([...read, ...missed, ...moved])] };
}

// Applies the relay work due (events.mjs dueWork's: { <slug>: work }) for `repos` at `now`, each repo
// read as its owner's identity from `auth`, a PR `unread(slug, n, copy)` names read whole. -> as serve,
// with { read, unread: { <slug>: [n] } }, the PRs read and those whose hinted read did not happen (null
// for every PR of a repo whose work failed)
export function applyHints({ work, repos, root = S.mirrorRoot(), now = Date.now(), run = ghRun, auth = null, log = say, rand = Math.random, identity = identityOf(), reserve = 0, repoPoints = null, unread: marked = () => false, assignee = () => null }) {
  const ctx = context({ root, now, run, auth, log, rand, identity, reserve, repoPoints, unread: marked, assignee });
  const read = {}, unread = {};
  for (const r of repos) {
    if (!work[r.slug]) continue;
    try {
      const got = hintRepo(r, work[r.slug], ctx);
      if (got.read.length) read[r.slug] = got.read;
      if (got.unread.length) unread[r.slug] = got.unread;
    } catch (e) { log(`${r.ghRepo}: ${e.message}`); unread[r.slug] = null; }
  }
  return { ...finish(ctx), read, unread };
}

// An events-mode cycle's recheck of each of `repos`, read as its owner's identity from `auth`: what no
// relay hint tells of its stored open PRs (recheck). -> { <slug>: recheck's answer }, for the repos with
// an open PR; one whose recheck failed, or that the store did not keep, has every PR `left`
export function recheckRepos({ repos, root = S.mirrorRoot(), now = Date.now(), run = ghRun, auth = null, log = say, rand = Math.random, identity = identityOf(), reserve = 0, repoPoints = null }) {
  const ctx = context({ root, now, run, auth, log, rand, identity, reserve, repoPoints });
  const out = {};
  for (const r of repos) {
    const open = S.readPrs(r.slug, root), repo = S.readRepo(r.slug, root);
    if (!repo || !Object.keys(open?.prs ?? {}).length) continue;
    let got = null;
    try {
      ctx.as = auth ? auth.as(r.ghRepo.split('/')[0], now) : null;
      got = recheckKept(r, open, repo, ctx);
      store(ctx, () => S.writeRepo(r.slug, repo, root));
    } catch (e) { log(`${r.ghRepo}: ${e.message}`); }
    out[r.slug] = got ?? { left: new Set(Object.keys(open.prs).map(Number)), moved: [] };
  }
  finish(ctx);
  return out;
}

// An events-mode cycle with no reconcile due: every stored PR of a repo reconciled since `startedAt`
// counts as fetched at `at` (ms; events.mjs currentAt), as with an unchanged list in polling mode,
// except one with relay work pending, a hinted read not made or left by the recheck (`pending(slug,
// number, copy)`), one fetched since, or one with a request for a newer copy.
export function markCurrent({ repos, root = S.mirrorRoot(), now = Date.now(), at: asOf = now, startedAt, pending = () => false }) {
  const at = new Date(asOf).toISOString(), asked = S.readRequests(root);
  for (const { slug } of repos) {
    const repo = S.readRepo(slug, root), had = S.readPrs(slug, root);
    if (!had || !repo?.snapshot_at || Date.parse(repo.snapshot_at) < Date.parse(startedAt)) continue;
    for (const [n, p] of Object.entries(had.prs ?? {})) {
      if (pending(slug, n, p) || !(Date.parse(p.fetched_at) < asOf) || S.asksPast(asked.find((q) => q.slug === slug && String(q.number) === n), p)) continue;
      p.fetched_at = at; p.source = 'events';
    }
    try { S.writePrs(slug, { ...had, at }, root); S.writeRepo(slug, { ...repo, synced_at: at, cadence: 'relay events', cadence_ms: V.RECONCILE_MS }, root); } catch { /* the next cycle writes it */ }
  }
}

// One daemon turn with the relay queue read (events.mjs): `read`, the queue read that answered since the
// last turn (or null), is taken into `ev`; on a cycle (`tick`), the mode is checked. Every repo is
// reconciled first where a read answered after a failed one (each repo's hints held until it is), and on
// an events-mode cycle every RECONCILE_MS, its count of changes the events missed logged; another
// events-mode cycle rechecks the stored PRs (recheck) and marks them current, and each queue read that
// answers before the next cycle marks them current again, up to the recheck's time; a polling-mode cycle is
// the usual one. Then the relay work due is applied. `args` are cycle's.
//   -> { mode, reconciled: { repos, changed } | null, cycled, hinted, reserved }, `reserved` the cycle's
//      where one read GitHub
export function relayTurn({ ev, read = null, tick = false, defaultBranch = () => null, ...args }) {
  const { repos, now, log = say } = args;
  const wasDown = ev.queue.ok === false;
  if (read) V.take(ev, read, { now, repos, defaultBranch, log });
  const fresh = !!read?.ok && wasDown;
  const mode = tick ? V.tickMode(ev, now, log).mode : ev.mode;
  let reconciled = null, cycled = false, reserved;
  // A snapshot keeps no PR left unread as stored: it reads it whole.
  const unread = (slug, n, p) => V.unreadFor(ev, slug, n, p);
  // The repos a reconnect left to reconcile (events.mjs take): each one's hints wait until a snapshot of
  // it is read and kept, tried on the reconnect's turn and each cycle after it.
  for (const slug of [...ev.reconcile_due]) if (!repos.some((r) => r.slug === slug)) ev.reconcile_due.delete(slug);
  const owed = new Set(ev.reconcile_due);
  const periodic = tick && mode === 'events' && (ev.reconcile_at == null || now - ev.reconcile_at >= V.RECONCILE_MS);
  const pollTick = tick && mode !== 'events';
  // Marks the stored PRs current as of what both the last recheck and the queue reads since cover.
  const mark = () => {
    const { at, left, marked } = ev.rechecked;
    const asOf = Math.min(at, V.currentAt(ev, now));
    if (asOf <= marked || (asOf < at && asOf - marked < REMARK_MS)) return;
    ev.rechecked.marked = asOf;
    markCurrent({ repos, root: args.root, now, at: asOf, startedAt: args.startedAt,
      pending: (slug, n, p) => ev.reconcile_due.has(slug) || V.pendingFor(ev, slug, n) || unread(slug, n, p) || !!left[slug]?.left.has(Number(n)) });
  };
  // A failed queue read, or polling, leaves changes no recheck covers.
  if ((read && !read.ok) || mode !== 'events') ev.rechecked = null;
  if (read?.ok && ev.rechecked && (!tick || periodic)) mark();
  if (periodic || (owed.size && (tick || fresh))) {
    // A polling cycle reads every repo, the owed ones forced; any other reads only the repos reconciled.
    const only = periodic || pollTick ? null : owed;
    const r = cycle({ ...args, reconcile: periodic ? true : owed, only, unread });
    reserved = r.reserved;
    const done = new Set(r.reconciled.map((slug) => repos.find((x) => x.slug === slug)?.ghRepo));
    const changed = r.snapshots.filter((x) => done.has(x.repo)).reduce((s, x) => s + (x.changed ?? 0), 0);
    V.noteReconcile(ev, now, changed, r.reconciled, !only);
    const left = [...ev.reconcile_due];
    log(`reconciled ${r.reconciled.length} repo${r.reconciled.length === 1 ? '' : 's'}: ${changed} change${changed === 1 ? '' : 's'} the relay events missed`
      + (left.length ? `; ${left.join(', ')} could not be reconciled yet, so ${left.length === 1 ? 'its' : 'their'} hints wait` : ''));
    reconciled = { repos: r.reconciled.length, changed };
    ev.rechecked = null;
    cycled = !only;
  }
  if (tick && !cycled && mode === 'events') {
    // A stored PR the recheck finds at another head, or closed, is read whole this cycle.
    // One reconciled this turn, or still to be, is not rechecked.
    const rechecked = recheckRepos({ ...args, repos: repos.filter((r) => !owed.has(r.slug)) });
    for (const [slug, { moved }] of Object.entries(rechecked)) for (const n of moved) V.owe(ev, slug, n, now);
    ev.rechecked = { at: now, left: rechecked, marked: -Infinity };
    mark();
    serve({ ...args, cycleAt: now });
    cycled = true;
  } else if (tick && !cycled) {
    reserved = cycle({ ...args, unread }).reserved;
    ev.reconcile_at = now;
    cycled = true;
  }
  if (tick) for (const slug of [...ev.unread.keys()]) V.pruneUnread(ev, slug, S.readPrs(slug, args.root)?.prs ?? {});
  const work = V.dueWork(ev, now);
  if (work) V.noteReads(ev, applyHints({ ...args, work, unread }), now);
  return { mode, reconciled, cycled, hinted: !!work, reserved };
}

// Who read the repo this cycle, for app.json: { via: 'app', installation } or { via: 'login', why }.
const readAs = (as) => (as?.app ? { via: 'app', installation: as.installation } : { via: 'login', why: as?.why ?? null });

// One cycle over `repos` ([{ slug, ghRepo }]) at `now`, for the daemon started at `startedAt`. `run`
// runs gh with its arguments and environment ({ status, stdout, stderr }), `auth` gives each owner's
// identity (app-token.mjs appAuth; null reads every repo on the gh login and records no app.json),
// `rand` gives the bucket wait's jitter, and `log` takes a line. A write the store refuses is logged
// once for the whole cycle, and leaves the file it would have replaced whole. Waiting requests are
// served after each repo's snapshot, as the same identity. Every answer's rate-limit headers go to the
// machine's budget under the identity that answered: `identity`, whose token gh used, on the gh login,
// or the App installation's (gh-budget.mjs). `reserve` is the share of each bucket kept in reserve
// (0, the default, keeps none): a repo whose bucket is below it is read at most every RESERVE_EVERY_MS.
// `repoPoints` is each repo's hourly GraphQL budget (null, the default, takes repoBudget's share).
// `reconcile` snapshots every repo (true), or each repo whose slug is in a Set, whatever its cadence, and
// reads each of its PRs whole (a back-off or the reserve still holds it). `only`, a Set of slugs, cycles
// just those repos (the rest keep their requests and app.json record). `assignee(slug)` is the login
// whose ci-main-red issues each repo cycled lists (listIssues); null, the default, lists none.
//   -> { snapshots: [{ repo, calls, cost, error, reused, changed }], fetches: [{ repo, numbers, calls, cost }], failed,
//        reads: { <owner/name>: readAs }, reserved: { <owner/name>: reserveLow }, reconciled: [slug] }; `changed`
//        counts the stored PRs a snapshot found changed, added or gone; `reconciled`, the repos `reconcile`
//        made due whose snapshot was read and kept
export function cycle({ repos, root = S.mirrorRoot(), now = Date.now(), run = ghRun, auth = null, log = say, rand = Math.random, startedAt, identity = identityOf(), reserve = 0, repoPoints = null, reconcile = false, only = null, unread = () => false, assignee = () => null }) {
  const ctx = context({ root, now, run, auth, log, rand, startedAt, identity, reserve, repoPoints, reconcile, unread, assignee });
  const reads = {};
  for (const r of repos) {
    if (only && !only.has(r.slug)) continue;
    ctx.as = null;
    try { cycleRepo(r, ctx); } catch (e) { log(`${r.ghRepo}: ${e.message}`); }
    reads[r.ghRepo] = readAs(ctx.as);
  }
  dropStray(repos, ctx);
  if (auth) store(ctx, () => S.writeApp({ at: new Date(now).toISOString(), ...auth.status(), repos: only ? { ...(S.readApp(root)?.repos ?? {}), ...reads } : reads }, root));
  return { ...finish(ctx), reads, reconciled: ctx.reconciled };
}

// Logs each repo that went below the reserve since the last cycle (`was`) and each back above it, given
// the cycle's `reserved`. -> `reserved`, for the next cycle.
export function logReserve(was, reserved, share, log) {
  for (const [repo, l] of Object.entries(reserved ?? {})) {
    if (was[repo]?.resource === l.resource && was[repo]?.identity === l.identity) continue;
    log(`${repo}: the ${l.resource} budget for ${l.identity} is below the reserve (${l.remaining} of ${l.limit} left, ${Math.round(share * 100)}% is ${l.kept}), so the repo is read at most every ${RESERVE_EVERY_MS / 60000} minutes and display-only refreshes wait, until it is above the reserve or resets at ${new Date(l.reset * 1000).toISOString()}`);
  }
  for (const repo of Object.keys(was)) if (!reserved?.[repo]) log(`${repo}: its budget is above the reserve again, so the repo is read as usual`);
  return reserved ?? {};
}

// The daemon: a cycle every CYCLE_MS over every configured repo while the machine profile's row is on,
// read again each cycle. Between cycles it sleeps until a process asks for a fetch (napUntilAsked, which
// also wakes for one asked while the daemon was busy), or until the graphql bucket reopens while a request
// waits, and serves the waiting requests then rather than at the next cycle. Exits 0 once desk's
// installed commit moves (the service starts it again on the new code), and 1 when another daemon is
// already running. `once` stops after one cycle (tests). `auth` is the App's identities
// (app-token.mjs appAuth), which `mirror.mjs run` gives it; null reads on the gh login. `reserve` gives
// the share kept in reserve, read with the profile each cycle (RESERVE_SHARE with github-reserve on,
// else 0); a repo going below it, or back above, is logged once. `repoPoints` gives each repo's hourly
// GraphQL budget, read with the profile each cycle (repoPointsRow). `relay` gives the relay queue
// (events.mjs relayOf), read with the profile each cycle; while it is set, `queue` reads it (events.mjs
// readQueue) in the background, the nap also ending when that read answers, and each turn is relayTurn's.
export async function daemon({ root = S.mirrorRoot(), log = say, run = ghRun, auth = null, rand = Math.random, clock = Date.now, sleep = (ms, since, also) => S.napUntilAsked(ms, root, since, also),
  on = () => { E.forgetMachineProfile(); return S.mirrorOn(); },
  reserve = () => reserveShare(E.machineBehaviour), repoPoints = () => repoPointsRow(),
  relay = () => V.relayOf(), queue = (r) => V.readQueue(r), defaultBranch = defaultBranchOf, assignee = handleOf,
  repos = () => E.configuredRepos(), commit = () => readInstalled()?.commit ?? null, once = false } = {}) {
  const was = S.readMirror(root);
  if (S.daemonRunning(was, { now: clock() }) && was.pid !== process.pid) { log(`another mirror daemon is running (pid ${was.pid}), so this one exits`); return 1; }
  const startedAt = new Date(clock()).toISOString(), version = commit();
  const kept = () => repos().map((r) => ({ slug: r.slug, ghRepo: r.ghRepo }));
  process.env.DESK_GH_ROLE = 'mirror';
  log(`the mirror daemon started (pid ${process.pid})`);
  let next = clock(), live = false, share = 0, points = null, wasLow = {}, rel = null, ev = V.newState(), reading = null, read = null;
  for (;;) {
    if (commit() !== version) { log('desk was updated, so the mirror daemon exits for the service to start the new code'); return 0; }
    const now = clock(), tick = now >= next;
    if (tick) {
      live = on();
      try { share = reserve(); } catch { share = 0; }
      try { points = repoPoints(); } catch { points = null; }
      let r = null;
      try { r = live ? relay() : null; } catch { r = null; }
      if (r?.url !== rel?.url) { ev = V.newState(); if (r) log(`the mirror reads the relay queue ${r.url}`); else if (rel) log('the relay queue row is off, so the mirror polls'); }
      rel = r;
      if (rel) V.tickMode(ev, now, log);
      next = now + S.CYCLE_MS;
      const mark = () => S.writeMirror({ pid: process.pid, started_at: startedAt, cycle_at: new Date(now).toISOString(), on: live, commit: version, ...(rel ? { events: V.summary(ev, now) } : {}) }, root);
      try { mark(); } catch (e) { if (!live) log(`the mirror's store under ${root} could not be written: ${e.message}`); }
      if (live) process.env.PATH = ghCallPath(process.env.PATH);
    }
    const args = { repos: live ? kept() : [], root, now, run, auth, log, rand, startedAt, reserve: share, repoPoints: points, assignee };
    if (live && rel) {
      const turn = relayTurn({ ev, read, tick, defaultBranch, ...args });
      if (turn.reserved) wasLow = logReserve(wasLow, turn.reserved, share, log);
      if (!turn.cycled) serve({ ...args, cycleAt: next - S.CYCLE_MS });
    } else if (live && tick) wasLow = logReserve(wasLow, cycle(args).reserved, share, log);
    else if (live) serve({ ...args, cycleAt: next - S.CYCLE_MS });
    // A read this pass did not take (the mirror or the queue row turned off meanwhile) is dropped.
    read = null;
    if (once) return 0;
    // A read of a queue the row has since moved off is dropped.
    if (live && rel && !reading && clock() >= ev.queue.retry_at) {
      const url = rel.url, began = clock();
      reading = queue(rel).catch((e) => ({ ok: false, error: e.message })).then((r) => { reading = null; if (url === rel?.url) read = { ...r, began }; });
    }
    // A bucket that reopens after this pass began (during it, too) serves the waiting requests then: the
    // first to reopen of the buckets the waiting requests' repos read on (an installation's or the login's).
    // Relay work falling due, or a queue read answering, ends the nap too.
    const buckets = S.readBuckets(root);
    const reopens = Math.min(...S.readRequests(root).map((q) => S.bucketResume(buckets[S.repoBucket(q.slug, 'graphql', root)])).filter((t) => t > now));
    const wake = Math.min(next, reopens > now ? reopens : Infinity, rel ? V.nextDue(ev) : Infinity, rel && !reading ? ev.queue.retry_at : Infinity);
    if (!read) await sleep(Math.max(1000, wake - clock()), now, reading);
  }
}

// A configured repo's default branch (§0 Default branch), or null where its config does not read.
function defaultBranchOf(slug) {
  try { return E.repoConfigValue(slug, 'default-branch'); } catch { return null; }
}
// A configured repo's §1 GitHub handle, whose ci-main-red issues the mirror lists, or null.
function handleOf(slug) {
  try { return E.repoConfigValue(slug, 'github-handle'); } catch { return null; }
}

const usage = () => {
  console.error('usage: mirror.mjs run | read <repo> <pr> [--timeout <s>] | touch <repo> <pr> | refresh <repo> <pr> [--timeout <s>] [--display] | status | wait <repo> --since <n> [--timeout <s>] | install | shadow [--hours <n>]');
  return 2;
};
const isPr = (repo, pr) => repo && /^\d+$/.test(pr ?? '');
const printed = (r) => { console.log(JSON.stringify(r)); return r; };
// What each subcommand runs, given its arguments, a reader of its flags and its --timeout. -> exit code
export const SUBCOMMANDS = {
  run: () => daemon({ auth: appAuth({ root: S.mirrorRoot(), log: say }) }),
  async read([repo, pr], { timeoutMs }) {
    if (!isPr(repo, pr)) return usage();
    return printed(await C.read(S.slugOf(repo), Number(pr), { timeoutMs })).value ? 0 : 1;
  },
  touch([repo, pr]) {
    if (!isPr(repo, pr)) return usage();
    printed(C.touch(S.slugOf(repo), Number(pr)));
    return 0;
  },
  async refresh(rest, { timeoutMs }) {
    const [repo, pr] = rest;
    if (!isPr(repo, pr)) return usage();
    return printed(await C.refresh(S.slugOf(repo), Number(pr), { timeoutMs, display: rest.includes('--display') })).refreshed ? 0 : 1;
  },
  status: () => (printed(C.status()).running ? 0 : 1),
  async wait([repo], { flag, timeoutMs }) {
    if (!isPr(repo, flag('--since'))) return usage();
    return printed(await S.waitChange(S.slugOf(repo), Number(flag('--since')), { timeoutMs })).changed ? 0 : 1;
  },
  install: () => (printed(install()).ok ? 0 : 1),
  async shadow(rest, { flag }) {
    if (!/^\d+(\.\d+)?$/.test(flag('--hours') ?? '24')) return usage();
    const SH = await import('./shadow.mjs');
    const to = new Date(), from = new Date(to.getTime() - Number(flag('--hours') ?? 24) * 3600000);
    const dir = SH.logDir();
    for (const l of SH.reportLines(readCalls(dir, from, to), { from, to, dir })) console.log(l);
    return 0;
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (f) => { const i = rest.indexOf(f); return i < 0 ? null : rest[i + 1]; };
  // --timeout in seconds, 60 when absent; anything but a number of seconds is a usage error.
  const timeoutMs = rest.includes('--timeout') && !/^\d+(\.\d+)?$/.test(flag('--timeout') ?? '') ? NaN : Number(flag('--timeout') ?? 60) * 1000;
  try {
    if (Number.isNaN(timeoutMs) && cmd !== 'run') {
      console.error('mirror: --timeout takes a number of seconds');
      process.exitCode = 2;
    } else process.exitCode = await (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(rest, { flag, timeoutMs });
  } catch (e) { console.error(`mirror: ${e.message}`); process.exitCode = 1; }
}
