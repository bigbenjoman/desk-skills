#!/usr/bin/env node
// The GitHub mirror: one daemon per computer keeps every configured repo's open PRs, their checks and
// reviews on disk (store.mjs), so a process can read a PR, or wait for a change, without asking GitHub.
//   node mirror.mjs run                     the daemon (the service runs it; KeepAlive restarts it)
//   node mirror.mjs read <repo> <pr>        one stored PR: { value, fetched_at, source, age_s, stale, why,
//                                           fingerprint }; exit 1 when the mirror holds no such open PR
//   node mirror.mjs wait <repo> --since <n> [--timeout <s>]
//                                           wait for the repo's sequence number to pass <n>: { seq, changed };
//                                           exit 1 when the timeout (60s) passed first
//   node mirror.mjs install                 the service (service.mjs); run-by.mjs ensure installs it
// <repo> is a slug (owner__name) or owner/name.
//
// Each cycle (a minute), for each repo: one conditional read of its open-PR list, which GitHub answers
// 304 when nothing changed and does not count; then, when due, one snapshot, the batched GraphQL query
// for every open PR, 100 to a page. A snapshot is due on the daemon's first cycle (it reconciles the
// repo: no read is fresh until then), every cycle while any PR has a check running, when the list read
// says it changed, and otherwise every SNAPSHOT_IDLE_MS. A 304 with nothing running counts every
// stored PR as fetched then. A snapshot that changes any stored PR, or the open set, bumps the repo's
// sequence number, which wakes waiters. A rate-limit bucket that answered 0 remaining is not read again until
// its reset plus a random 0 to 120 seconds. The daemon stays idle, reading nothing, while the machine
// profile's `github-mirror` row is off, and exits after desk is updated so the service starts the new
// code. Its gh calls carry the mirror role in the GitHub call log (gh-calls.mjs).
//
// Each repo is read as its owner's GitHub App installation where the daemon has the App (app-token.mjs),
// else on the gh login, and each identity's rate-limit buckets are kept apart. A read answered 401 on an
// installation token mints a new one and is tried once more; a second 401 reads it on the gh login and
// leaves that owner there for app-token.mjs RETRY_MS. Each cycle records who read each repo, and why
// any read on the gh login, in the store's app.json, which health.mjs names.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from '../desk-env.mjs';
import { ghCallPath } from '../gh-calls.mjs';
import { parseHttp } from '../base-red.mjs';
import { readInstalled } from '../installed.mjs';
import * as S from './store.mjs';
import { install } from './service.mjs';
import { appAuth } from './app-token.mjs';

export const BEHAVIOUR = 'github-mirror';
export const JITTER_MS = 120 * 1000;
const PAGE = 100, CONTEXTS = 50, THREADS = 20, REVIEWS = 20, MORE_THREADS = 100;

const ghRun = (args, env) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
const say = (line) => console.log(`${new Date().toISOString()} ${line}`);

// What `gh api -i` printed, read: { status, etag, json, rate, err }, `rate` the answer's rate-limit
// headers ({ resource, limit, remaining, reset }) or null where it carried none.
export function answerOf(r) {
  const out = String(r?.stdout ?? '');
  const { status, etag, body } = parseHttp(out);
  const cut = /\r?\n\r?\n/.exec(out);
  const head = cut ? out.slice(0, cut.index) : out;
  const h = (name) => new RegExp(`^${name}:[ \\t]*(.+?)[ \\t]*$`, 'im').exec(head)?.[1] ?? null;
  const num = (v) => (v == null ? null : Number(v));
  const rate = h('x-ratelimit-remaining') == null ? null
    : { resource: h('x-ratelimit-resource'), limit: num(h('x-ratelimit-limit')), remaining: num(h('x-ratelimit-remaining')), reset: num(h('x-ratelimit-reset')) };
  let json = null;
  try { json = body.trim() ? JSON.parse(body) : null; } catch { /* not JSON */ }
  return { status, etag, json, rate, err: String(r?.stderr ?? '').trim() };
}

const lit = JSON.stringify;
const PR_FIELDS = `number title isDraft author { login } headRefName headRefOid baseRefName updatedAt
  mergeStateStatus mergeable reviewDecision autoMergeRequest { enabledAt mergeMethod }
  latestReviews(first: ${REVIEWS}) { nodes { author { login } state submittedAt } }
  reviewThreads(first: ${THREADS}) { totalCount pageInfo { hasNextPage endCursor } nodes { isResolved } }
  commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: ${CONTEXTS}) { totalCount pageInfo { hasNextPage }
    nodes { __typename ... on CheckRun { name status conclusion startedAt completedAt detailsUrl }
      ... on StatusContext { context state targetUrl createdAt } } } } } } }`;
// The snapshot: a page of a repo's open PRs, oldest first, with what the gate and the merge driver read
// of each. The repo is written into the query, not passed as a variable, so the call log can name it.
export const snapshotQuery = (owner, name) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) {
    pullRequests(states: OPEN, first: ${PAGE}, after: $after, orderBy: { field: CREATED_AT, direction: ASC }) {
      pageInfo { hasNextPage endCursor } nodes { ${PR_FIELDS} } } } }`;
// A PR's review threads past those the snapshot carried.
export const threadsQuery = (owner, name, number) => `query($after: String) { rateLimit { cost remaining resetAt }
  repository(owner: ${lit(owner)}, name: ${lit(name)}) { pullRequest(number: ${Number(number)}) {
    reviewThreads(first: ${MORE_THREADS}, after: $after) { pageInfo { hasNextPage endCursor } nodes { isResolved } } } } }`;

const PENDING = new Set(['PENDING', 'EXPECTED']);
// One snapshot node as the store keeps it. `more` is the rest of its review threads, where it had more
// than the snapshot carried: { unresolved, complete }.
export function prOf(n, more = null) {
  const commit = n.commits?.nodes?.[0]?.commit;
  const roll = commit?.statusCheckRollup, ctx = roll?.contexts, th = n.reviewThreads;
  const contexts = (ctx?.nodes ?? []).map((c) => (c.__typename === 'StatusContext'
    ? { kind: 'status', name: c.context, status: PENDING.has(c.state) ? 'PENDING' : 'COMPLETED', conclusion: PENDING.has(c.state) ? null : c.state, started_at: c.createdAt ?? null, completed_at: null, url: c.targetUrl ?? null }
    : { kind: 'check', name: c.name, status: c.status, conclusion: c.conclusion ?? null, started_at: c.startedAt ?? null, completed_at: c.completedAt ?? null, url: c.detailsUrl ?? null }));
  const firstPage = th?.pageInfo?.hasNextPage ? false : true;
  return {
    number: n.number, title: n.title ?? null, draft: !!n.isDraft, author: n.author?.login ?? null,
    head_ref: n.headRefName ?? null, head_sha: n.headRefOid ?? commit?.oid ?? null, base_ref: n.baseRefName ?? null, updated_at: n.updatedAt ?? null,
    merge_state: n.mergeStateStatus ?? null, mergeable: n.mergeable ?? null, review_decision: n.reviewDecision ?? null,
    auto_merge: n.autoMergeRequest ? { enabled_at: n.autoMergeRequest.enabledAt ?? null, method: n.autoMergeRequest.mergeMethod ?? null } : null,
    checks: { state: roll?.state ?? null, complete: !ctx?.pageInfo?.hasNextPage, contexts },
    reviews: (n.latestReviews?.nodes ?? []).map((r) => ({ author: r.author?.login ?? null, state: r.state, submitted_at: r.submittedAt ?? null })),
    threads: {
      total: th?.totalCount ?? 0,
      unresolved: (th?.nodes ?? []).filter((t) => !t.isResolved).length + (more?.unresolved ?? 0),
      complete: firstPage || !!more?.complete,
    },
  };
}
// Whether any of a PR's checks is still queued or running.
export const running = (pr) => PENDING.has(pr?.checks?.state) || (pr?.checks?.contexts ?? []).some((c) => c.status !== 'COMPLETED');

// The bucket a resource's reads spend for the repo being read: the gh login's is the resource's own
// name, an App installation's `<resource>@<owner>`, as each installation has its own.
export const bucketKey = (ctx, resource) => (ctx.as?.app ? `${resource}@${String(ctx.as.owner).toLowerCase()}` : resource);
// Records an answer's rate-limit headers as its bucket's figures.
function noteRate(ctx, rate, resource) {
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

// The rest of one PR's review threads, after `cursor`. -> { unresolved, complete, calls }
function moreThreads(owner, name, number, cursor, ctx) {
  let unresolved = 0, calls = 0;
  for (let after = cursor; after;) {
    if (!bucketOpen(ctx, 'graphql')) return { unresolved, complete: false, calls };
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${threadsQuery(owner, name, number)}`, '-f', `after=${after}`]);
    calls++;
    noteRate(ctx, a.rate, 'graphql');
    const conn = a.json?.data?.repository?.pullRequest?.reviewThreads;
    if (a.status !== 200 || a.json?.errors?.length || !conn) {
      ctx.log(`${owner}/${name}#${number}: the rest of its review threads could not be read: ${failure(a)}`);
      return { unresolved, complete: false, calls };
    }
    unresolved += (conn.nodes ?? []).filter((t) => !t.isResolved).length;
    after = conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
  }
  return { unresolved, complete: true, calls };
}

// One snapshot of a repo's open PRs, every request held to the graphql bucket. -> { prs, calls, cost } | { error }
export function snapshot(owner, name, ctx) {
  const nodes = [];
  let calls = 0, cost = 0;
  for (let after = null, first = true; first || after; first = false) {
    // A page that empties the bucket stops the snapshot: a part of the open PRs is never stored.
    if (!bucketOpen(ctx, 'graphql')) return { error: 'the graphql rate-limit bucket emptied part way through', calls, cost };
    const a = gh(ctx, ['api', 'graphql', '-i', '-f', `query=${snapshotQuery(owner, name)}`, ...(after ? ['-f', `after=${after}`] : [])]);
    calls++;
    noteRate(ctx, a.rate, 'graphql');
    const conn = a.json?.data?.repository?.pullRequests;
    if (a.status !== 200 || a.json?.errors?.length || !conn) return { error: failure(a) };
    cost += a.json.data.rateLimit?.cost ?? 0;
    nodes.push(...(conn.nodes ?? []));
    after = conn.pageInfo?.hasNextPage ? conn.pageInfo.endCursor : null;
  }
  const prs = nodes.map((n) => {
    if (!n.reviewThreads?.pageInfo?.hasNextPage) return prOf(n);
    const more = moreThreads(owner, name, n.number, n.reviewThreads.pageInfo.endCursor, ctx);
    calls += more.calls;
    return prOf(n, more);
  });
  return { prs, calls, cost };
}

// Runs `write`, collecting a failure for the cycle's one line rather than throwing. -> whether it wrote.
function store(ctx, write) {
  try { write(); return true; } catch (e) { ctx.failed.push(e); return false; }
}
// What a waiter is woken for: any stored PR's value, the open set included.
const contents = (prs) => JSON.stringify(Object.entries(prs?.prs ?? {}).map(([n, p]) => [n, JSON.stringify(p.value)]).sort());

function cycleRepo({ slug, ghRepo }, ctx) {
  const { root, now } = ctx;
  const at = new Date(now).toISOString();
  const [owner, name] = ghRepo.split('/');
  const repo = { ...(S.readRepo(slug, root) ?? {}), repo: ghRepo };
  const had = S.readPrs(slug, root);
  ctx.as = ctx.auth ? ctx.auth.as(owner, now) : null;
  let list = null;
  if (bucketOpen(ctx, 'core')) {
    list = gh(ctx, ['api', '-i', `repos/${ghRepo}/pulls?state=open&sort=updated&direction=desc&per_page=${PAGE}`,
      ...(repo.etag ? ['-H', `If-None-Match: ${repo.etag}`] : []), '--jq', 'length']);
    noteRate(ctx, list.rate, 'core');
    repo.list_at = at;
    repo.list_status = list.status;
    if (list.status !== 200 && list.status !== 304) ctx.log(`${ghRepo}: the open-PR list read failed: ${failure(list)}`);
  }
  const last = repo.snapshot_at ? Date.parse(repo.snapshot_at) : 0;
  const due = !had || last < Date.parse(ctx.startedAt) || repo.running || now - last >= S.SNAPSHOT_IDLE_MS || list?.status === 200;
  let snapped = false;
  if (due && bucketOpen(ctx, 'graphql')) {
    const snap = snapshot(owner, name, ctx);
    ctx.snapshots.push({ repo: ghRepo, calls: snap.calls ?? 0, cost: snap.cost ?? null, error: snap.error ?? null });
    if (snap.error) {
      ctx.log(`${ghRepo}: the snapshot failed: ${snap.error}`);
    } else {
      const prs = {};
      for (const pr of snap.prs) prs[pr.number] = { value: pr, fetched_at: at, source: 'snapshot', fingerprint: S.fingerprint(pr) };
      const next = { at, prs };
      // The sequence moves before the PRs are written: a write lost between the two wakes a waiter
      // early, and the next snapshot moves it again, so no change goes unannounced.
      if (contents(had) !== contents(next) && !store(ctx, () => S.bumpSeq(slug, root))) return;
      if (!store(ctx, () => S.writePrs(slug, next, root))) return;
      snapped = true;
      repo.snapshot_at = at;
      repo.snapshot_cost = snap.cost;
      repo.snapshot_calls = snap.calls;
      repo.running = snap.prs.some(running);
      // The list's new ETag is kept only once a snapshot has read what changed.
      if (list?.status === 200 && list.etag) repo.etag = list.etag;
    }
  }
  // An unchanged list with no check running: every stored PR is as it was, so it counts as fetched now.
  if (!snapped && list?.status === 304 && !repo.running && had) {
    for (const p of Object.values(had.prs ?? {})) { p.fetched_at = at; p.source = 'list 304'; }
    if (!store(ctx, () => S.writePrs(slug, { ...had, at }, root))) return;
  }
  store(ctx, () => S.writeRepo(slug, repo, root));
}

// Who read the repo this cycle, for app.json: { via: 'app', installation } or { via: 'login', why }.
const readAs = (as) => (as?.app ? { via: 'app', installation: as.installation } : { via: 'login', why: as?.why ?? null });

// One cycle over `repos` ([{ slug, ghRepo }]) at `now`, for the daemon started at `startedAt`. `run`
// runs gh with its arguments and environment ({ status, stdout, stderr }), `auth` gives each owner's
// identity (app-token.mjs appAuth; null reads every repo on the gh login and records no app.json),
// `rand` gives the bucket wait's jitter, and `log` takes a line. A write the store refuses is logged
// once for the whole cycle, and leaves the file it would have replaced whole.
// -> { snapshots: [{ repo, calls, cost, error }], failed, reads: { <owner/name>: readAs } }
export function cycle({ repos, root = S.mirrorRoot(), now = Date.now(), run = ghRun, auth = null, log = say, rand = Math.random, startedAt }) {
  const ctx = { root, now, run, auth, as: null, log, rand, startedAt: startedAt ?? new Date(now).toISOString(), buckets: S.readBuckets(root), bucketsDirty: false, failed: [], snapshots: [] };
  const reads = {};
  for (const r of repos) {
    ctx.as = null;
    try { cycleRepo(r, ctx); } catch (e) { log(`${r.ghRepo}: ${e.message}`); }
    reads[r.ghRepo] = readAs(ctx.as);
  }
  if (auth) store(ctx, () => S.writeApp({ at: new Date(now).toISOString(), ...auth.status(), repos: reads }, root));
  if (ctx.bucketsDirty) store(ctx, () => S.writeBuckets(ctx.buckets, root));
  if (ctx.failed.length) log(`the mirror's store under ${root} could not be written (${ctx.failed.length} write${ctx.failed.length === 1 ? '' : 's'} this cycle): ${ctx.failed[0].message}`);
  return { snapshots: ctx.snapshots, failed: ctx.failed.length, reads };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
// The daemon: a cycle every CYCLE_MS over every configured repo while the machine profile's row is on,
// read again each cycle. Exits 0 once desk's installed commit moves (the service starts it again on the
// new code), and 1 when another daemon is already running. `once` stops after one cycle (tests). `auth`
// is the App's identities (app-token.mjs appAuth), which `mirror.mjs run` gives it; null reads on the
// gh login.
export async function daemon({ root = S.mirrorRoot(), log = say, run = ghRun, auth = null, rand = Math.random, clock = Date.now, sleep = pause,
  on = () => { E.forgetMachineProfile(); return E.machineBehaviour(BEHAVIOUR).value === 'on'; },
  repos = () => E.configuredRepos(), commit = () => readInstalled()?.commit ?? null, once = false } = {}) {
  const was = S.readMirror(root);
  if (S.daemonRunning(was, { now: clock() }) && was.pid !== process.pid) { log(`another mirror daemon is running (pid ${was.pid}), so this one exits`); return 1; }
  const startedAt = new Date(clock()).toISOString(), version = commit();
  process.env.DESK_GH_ROLE = 'mirror';
  log(`the mirror daemon started (pid ${process.pid})`);
  for (;;) {
    if (commit() !== version) { log('desk was updated, so the mirror daemon exits for the service to start the new code'); return 0; }
    const now = clock(), live = on();
    const mark = () => S.writeMirror({ pid: process.pid, started_at: startedAt, cycle_at: new Date(now).toISOString(), on: live, commit: version }, root);
    try { mark(); } catch (e) { if (!live) log(`the mirror's store under ${root} could not be written: ${e.message}`); }
    if (live) {
      process.env.PATH = ghCallPath(process.env.PATH, E.machineBehaviour);
      cycle({ repos: repos().map((r) => ({ slug: r.slug, ghRepo: r.ghRepo })), root, now, run, auth, log, rand, startedAt });
    }
    if (once) return 0;
    await sleep(Math.max(1000, S.CYCLE_MS - (clock() - now)));
  }
}

// A slug, from a slug or owner/name.
const slugOf = (repo) => (String(repo).includes('/') ? (E.configuredRepos().find((r) => r.ghRepo === repo)?.slug ?? String(repo).replace('/', '__')) : String(repo));

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  const flag = (f) => { const i = rest.indexOf(f); return i < 0 ? null : rest[i + 1]; };
  try {
    if (cmd === 'run') process.exitCode = await daemon({ auth: appAuth({ root: S.mirrorRoot(), log: say }) });
    else if (cmd === 'read' && rest[0] && /^\d+$/.test(rest[1] ?? '')) {
      const r = S.readPr(slugOf(rest[0]), Number(rest[1]));
      console.log(JSON.stringify(r));
      process.exitCode = r ? 0 : 1;
    } else if (cmd === 'wait' && rest[0] && /^\d+$/.test(flag('--since') ?? '')) {
      const timeout = Number(flag('--timeout') ?? 60);
      const r = await S.waitChange(slugOf(rest[0]), Number(flag('--since')), { timeoutMs: timeout * 1000 });
      console.log(JSON.stringify(r));
      process.exitCode = r.changed ? 0 : 1;
    } else if (cmd === 'install') {
      const r = install();
      console.log(JSON.stringify(r));
      process.exitCode = r.ok ? 0 : 1;
    } else {
      console.error('usage: mirror.mjs run | read <repo> <pr> | wait <repo> --since <n> [--timeout <s>] | install');
      process.exitCode = 2;
    }
  } catch (e) { console.error(`mirror: ${e.message}`); process.exitCode = 1; }
}
