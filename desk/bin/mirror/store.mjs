// The GitHub mirror's store: one folder per configured repo under the machine's mirror root, written
// only by the mirror daemon (mirror.mjs), read by anything; the requests folder alone is written by
// any process (client.mjs), asking the daemon to fetch a PR again.
//
//   <root>/mirror.json             { pid, started_at, cycle_at, on, commit, events }: the daemon now running,
//                                  rewritten every cycle (its heartbeat); `events` while it reads a relay
//                                  queue (events.mjs summary: { mode, since, why, heartbeat_at, queue_error,
//                                  reconcile_at, reconciles_last_hour, missed_last_hour, hints })
//   <root>/buckets.json            { <resource>: { limit, remaining, reset, at, resume_at } } from the
//                                  rate-limit headers of the mirror's own answers, the gh login's under
//                                  the resource's name and an App installation's as <resource>@<owner>:
//                                  its gate on its reads
//   <root>/budget.json             the machine's budget per token identity, which every process reads
//                                  (gh-budget.mjs, which owns it and its log)
//   <root>/app.json                { at, available, why, repos: { <owner/name>: { via: 'app', installation }
//                                    | { via: 'login', why } } }: who the last cycle read each repo as
//   <root>/app-tokens.json         the App's installation tokens, mode 0600 (app-token.mjs)
//   <root>/<slug>/repo.json        { repo, etag, list_at, list_status, list_pending, snapshot_at,
//                                    snapshot_cost, snapshot_calls, running, failed, unknown, synced_at, page,
//                                    page_successes, snapshot_failures, snapshot_failed_since,
//                                    snapshot_error, backoff_ms, backoff_until, cadence, cadence_ms,
//                                    spent, over_budget, base_tip }: base_tip { ref, sha, at, source }
//                                  the default branch's tip from the last relay push hint; list_pending while a
//                                  changed list has not been snapshotted; `cadence` why the snapshot is
//                                  due as often as it is, every cadence_ms ('checks running', 'checks failed',
//                                  'merge state unknown', 'idle', 'no open PRs' or 'over budget'); `spent` [[at, points]] the GraphQL points
//                                  spent on the repo in the last hour, and over_budget { since, spent,
//                                  budget } while that is over its budget (mirror.mjs repoBudget); `page` the snapshot's page size
//                                  where a 5xx or a timeout cut it (mirror.mjs MIN_PAGE), and
//                                  page_successes the snapshots in a row it has answered since (mirror.mjs
//                                  PAGE_GROW_AFTER); the snapshot_failures and
//                                  backoff_* fields while its snapshot is failing (snapshotBackoffMs),
//                                  gone on the first success
//   <root>/<slug>/prs.json         { at, prs: { <n>: { value, fetched_at, source, fingerprint, full_at } } }:
//                                  full_at when the PR's checks, reviews and threads were last read
//                                  rather than kept from the copy before (mirror.mjs FULL_EVERY_MS); a
//                                  value read whole holds comments { total, complete, list, dirty }, its
//                                  conversation comments (commentOf), `dirty` the time a relay hint said
//                                  they changed until they are read again; its checks hold `counts`, how many
//                                  are in each state as GitHub counts them (mirror.mjs countsOf)
//   <root>/<slug>/issues.json      { at, login, etag, list: [{ number, title, url, createdAt }] }: the
//                                  repo's open ci-main-red issues assigned to `login`, confirmed at `at`
//   <root>/<slug>/closed.json      { prs: { <n>: { value, fetched_at, source, fingerprint } } }: PRs fetched
//                                  on request that are closed or merged (value null: GitHub has no such PR)
//   <root>/<slug>/seq              the repo's sequence number, bumped on every change to its PRs
//   <root>/requests/<slug>@<n>.json  { slug, number, at, why[, display][, aged] }: fetch PR <n> again, for a
//                                  copy fetched at or after `at`; one file a PR, so requests made before the
//                                  daemon serves it are one fetch; `display` when asked only to show it,
//                                  `aged` when asked only because the stored copy is old
//
// <root> is ~/.claude/desk/state/github (DESK_MIRROR_DIR overrides it). Every file is written whole
// through a temporary file and a rename, so a reader never sees half of one, and a write that fails
// leaves the file it would have replaced as it was.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, watch } from 'node:fs';
import { join } from 'node:path';
import * as E from '../desk-env.mjs';
import { alive, withDirLock, writeJsonAtomic, writeTextAtomic } from '../dir-lock.mjs';

// The daemon's cadence: a cycle a minute; a repo's snapshot every cycle while any of its PRs has a
// check running, else every SNAPSHOT_IDLE_MS (SNAPSHOT_EMPTY_MS with no open PR) or when its open-PR list
// changes.
export const CYCLE_MS = 60 * 1000;
export const SNAPSHOT_IDLE_MS = 5 * 60 * 1000;
export const SNAPSHOT_EMPTY_MS = 30 * 60 * 1000;
// A stored PR older than this, or one the daemon has not reconciled since it started, reads as stale.
export const STALE_MS = 3 * CYCLE_MS;
// After a repo's snapshot fails n times in a row, the next is not tried for 2^n minutes, up to 30.
const SNAPSHOT_BACKOFF_MAX_MS = 30 * 60 * 1000;
export const snapshotBackoffMs = (n) => Math.min(2 ** Math.max(1, n) * 60 * 1000, SNAPSHOT_BACKOFF_MAX_MS);
// A snapshot failing this long in a row is named in status and raised as a health item.
const SNAPSHOT_FAILING_TELL_MS = 30 * 60 * 1000;

// Whether the machine profile has the GitHub mirror on: its row github-mirror.
export const MIRROR_BEHAVIOUR = 'github-mirror';
export const mirrorOn = () => E.machineBehaviour(MIRROR_BEHAVIOUR).value === 'on';

export const mirrorRoot = (env = process.env) => env.DESK_MIRROR_DIR || join(E.deskHome(), 'state', 'github');
export const repoDir = (slug, root = mirrorRoot()) => join(root, slug);
// A slug, from a slug or owner/name: the configured repo's, else owner__name.
export function slugOf(repo) {
  const s = String(repo);
  if (!s.includes('/')) return s;
  try { return E.configuredRepos().find((r) => r.ghRepo === s)?.slug ?? s.replace('/', '__'); } catch { return s.replace('/', '__'); }
}

const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const readMirror = (root = mirrorRoot()) => readJson(join(root, 'mirror.json'));
export const readBuckets = (root = mirrorRoot()) => readJson(join(root, 'buckets.json')) ?? {};
export const readApp = (root = mirrorRoot()) => readJson(join(root, 'app.json'));
export const readRepo = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'repo.json'));
export const readPrs = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'prs.json'));
export const readClosed = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'closed.json'));
export const readIssues = (slug, root = mirrorRoot()) => readJson(join(repoDir(slug, root), 'issues.json'));
export function readSeq(slug, root = mirrorRoot()) {
  try { return Number(readFileSync(join(repoDir(slug, root), 'seq'), 'utf8').trim()) || 0; } catch { return 0; }
}

export const writeMirror = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'mirror.json'), v);
export const writeBuckets = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'buckets.json'), v);
export const writeApp = (v, root = mirrorRoot()) => writeJsonAtomic(join(root, 'app.json'), v);
export const writeRepo = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'repo.json'), v);
export const writePrs = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'prs.json'), v);
export const writeClosed = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'closed.json'), v);
export const writeIssues = (slug, v, root = mirrorRoot()) => writeJsonAtomic(join(repoDir(slug, root), 'issues.json'), v);

export const requestsDir = (root = mirrorRoot()) => join(root, 'requests');
const requestFile = (slug, number, root) => join(requestsDir(root), `${slug}@${Number(number)}.json`);
// A PR's request file is written and dropped only under its own lock, so neither can undo the other.
const withRequest = (slug, number, root, fn) => {
  mkdirSync(requestsDir(root), { recursive: true });
  return withDirLock(`${requestFile(slug, number, root)}.lock`, fn);
};
// Asks the daemon to fetch PR `number` again, for a copy fetched at or after `at` (an ISO time). A
// request already waiting stays one request, for the later of the two times. `display` marks one asked
// only to show the PR, which waits while its bucket is below the reserve (mirror.mjs), and `aged` one
// asked only because the stored copy is old, which waits then and while the repo's hourly budget is
// spent; a request is either only while every ask it joins is. -> the request now waiting
export function writeRequest(slug, number, { at, why, display = false, aged = false }, root = mirrorRoot()) {
  return withRequest(slug, number, root, () => {
    const was = readRequest(slug, number, root);
    const shown = !!display && (!was || was.display === true), old = !!aged && (!was || was.aged === true);
    if (was && Date.parse(was.at) >= Date.parse(at) && (!was.display || shown) && (!was.aged || old)) return was;
    const later = was && Date.parse(was.at) >= Date.parse(at) ? was : { at, why };
    const r = { slug, number: Number(number), at: later.at, why: later.why, ...(shown ? { display: true } : {}), ...(old ? { aged: true } : {}) };
    writeJsonAtomic(requestFile(slug, number, root), r);
    return r;
  });
}
export const readRequest = (slug, number, root = mirrorRoot()) => readJson(requestFile(slug, number, root));
// Every waiting request: [{ slug, number, at, why }].
export function readRequests(root = mirrorRoot()) {
  let names = [];
  try { names = readdirSync(requestsDir(root)); } catch { return []; }
  return names.filter((f) => f.endsWith('.json')).map((f) => readJson(join(requestsDir(root), f)))
    .filter((r) => r && r.slug && Number.isInteger(r.number) && Number.isFinite(Date.parse(r.at)));
}
// Removes a request a copy fetched at `servedAt` (ms) answers; one asked again since then stays.
// -> whether it removed one
export function dropRequest(slug, number, servedAt, root = mirrorRoot()) {
  return withRequest(slug, number, root, () => {
    const r = readRequest(slug, number, root);
    if (!r || Date.parse(r.at) > servedAt) return false;
    try { unlinkSync(requestFile(slug, number, root)); return true; } catch { return false; }
  });
}
// Whether a request asks for a newer copy than `p` (a stored entry).
export const asksPast = (r, p) => !!r && (!p || Date.parse(r.at) > Date.parse(p.fetched_at));

// A stored PR, open or not: the entry and whether it came from the open set.
export function storedPr(slug, number, root = mirrorRoot()) {
  const open = readPrs(slug, root)?.prs?.[String(number)];
  if (open) return { p: open, open: true };
  const closed = readClosed(slug, root)?.prs?.[String(number)];
  return closed ? { p: closed, open: false } : null;
}
// -> the new sequence number.
export function bumpSeq(slug, root = mirrorRoot()) {
  const n = readSeq(slug, root) + 1;
  writeTextAtomic(join(repoDir(slug, root), 'seq'), `${n}\n`);
  return n;
}

// The GraphQL selections reviewOf and threadOf read: the last REVIEWS_LAST reviews, each a REVIEW_NODE, and
// a THREAD_NODE, a review thread with its first comment (and the review that opened it) and its latest.
// review-threads.mjs THREADS_QUERY and the mirror's queries are both built from them, so the live read
// and the mirror's copy ask for the same fields.
export const REVIEWS_LAST = 100;
export const REVIEW_NODE = 'id url author { login } authorAssociation body state submittedAt commit { oid }';
export const THREAD_NODE = `id isResolved isOutdated path line originalLine
  comments(first: 1) { nodes { author { login } body pullRequestReview { id commit { oid } } } }
  latest: comments(last: 1) { nodes { author { login } body createdAt } }`;

// A review thread as the store keeps it, from a THREAD_NODE:
// { id, resolved, path, line, original_line, first: { author, body, review: { id, commit } | null } | null,
//   latest: { author, body, at } | null }, `first` its opening comment and `review` the review that opened it.
export function threadOf(t) {
  const c = t?.comments?.nodes?.[0], l = t?.latest?.nodes?.[0], r = c?.pullRequestReview;
  return {
    id: t?.id ?? null, resolved: !!t?.isResolved, path: t?.path ?? null, line: t?.line ?? null, original_line: t?.originalLine ?? null,
    first: c ? { author: c.author?.login ?? null, body: c.body ?? null, review: r ? { id: r.id ?? null, commit: r.commit?.oid ?? null } : null } : null,
    latest: l ? { author: l.author?.login ?? null, body: l.body ?? null, at: l.createdAt ?? null } : null,
  };
}
// A review as the store keeps it, from a REVIEW_NODE or gh pr view's: { id, author, association, state,
// body, submitted_at, commit, url }, `url` its page, left out where the read gave none (gh pr view).
export const reviewOf = (r) => ({ id: r?.id ?? null, author: r?.author?.login ?? null, association: r?.authorAssociation ?? null, state: r?.state ?? null, body: r?.body ?? null,
  submitted_at: r?.submittedAt ?? null, commit: r?.commit?.oid ?? null, ...(r?.url ? { url: r.url } : {}) });
// A PR's conversation comment, as the mirror asks for it and keeps it (commentOf): the fields `gh pr view
// --json comments` gives, bar the viewer's own and reactions.
export const COMMENT_NODE = 'id author { login } authorAssociation body createdAt includesCreatedEdit isMinimized minimizedReason url';
export const commentOf = (c) => ({ id: c?.id ?? null, author: c?.author?.login ?? null, association: c?.authorAssociation ?? null, body: c?.body ?? '',
  created_at: c?.createdAt ?? null, edited: !!c?.includesCreatedEdit, minimized: !!c?.isMinimized, minimized_reason: c?.minimizedReason ?? null, url: c?.url ?? null });

const short = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 8);
// A PR's fingerprint, `<head>.<checks>.<reviews>.<threads>`: its head commit, then a short hash of each
// of its check rollup, its reviews and its review threads, so two reads of one PR differ exactly where
// one of those four did. Each review counts by its id and submit time too, so a second review by the same
// author in the same state changes it, and each thread by its id, whether it is resolved and its latest
// comment's time, so a reply changes it.
export function fingerprint(pr) {
  const checks = [pr?.checks?.state ?? null, pr?.checks?.complete ?? null,
    (pr?.checks?.contexts ?? []).map((c) => `${c.name}:${c.status}:${c.conclusion}`).sort()];
  const reviews = [pr?.review_decision ?? null, (pr?.reviews ?? []).map((r) => `${r.author}:${r.state}:${r.id ?? ''}:${r.submitted_at ?? ''}`).sort()];
  const threads = [pr?.threads?.total ?? null, pr?.threads?.unresolved ?? null, pr?.threads?.complete ?? null,
    (pr?.threads?.list ?? []).map((t) => `${t.id}:${t.resolved ? 1 : 0}:${t.latest?.at ?? ''}`).sort()];
  return `${String(pr?.head_sha ?? '').slice(0, 12)}.${short(checks)}.${short(reviews)}.${short(threads)}`;
}

// A daemon that has marked no cycle for this long is gone, whatever its pid now names: a pid left in
// mirror.json from before a reboot may belong to another process.
export const HELD_MS = 10 * CYCLE_MS;
// Whether mirror.json's record `m` is a daemon running now: its pid live and its last cycle recent.
export function daemonRunning(m, { now = Date.now(), live = alive } = {}) {
  if (!m || !Number.isInteger(m.pid) || m.pid <= 0 || !live(m.pid)) return false;
  return now - Date.parse(m.cycle_at) <= HELD_MS;
}

// Why mirror.json's record `m` is no daemon serving now, or null when one is: none running, or one idle
// because the machine profile has it off.
export function daemonDown(m, { now = Date.now(), live = alive } = {}) {
  if (!daemonRunning(m, { now, live })) return 'no mirror daemon is running';
  if (m.on === false) return 'the mirror is off on this computer (machine profile row github-mirror)';
  return null;
}
// Why no mirror is reading GitHub under `root`, or null while one is (daemonDown on its mirror.json).
export const mirrorDown = ({ root = mirrorRoot(), now, live } = {}) => daemonDown(readMirror(root), { now, live });
// When a buckets.json entry `b` that is empty lets requests through again (ms), or NaN while it is not empty.
export const bucketResume = (b) => (b?.remaining === 0 ? (b.resume_at ? Date.parse(b.resume_at) : b.reset * 1000) : NaN);
// The buckets.json name of `resource`'s bucket for reads as `owner`'s App installation, or as the gh
// login with no owner.
export const bucketName = (resource, owner = null) => (owner ? `${resource}@${String(owner).toLowerCase()}` : resource);
// The bucket a repo's `resource` reads spend: its owner's installation's while app.json says the last
// cycle read the repo as the App, else the gh login's.
export function repoBucket(slug, resource, root = mirrorRoot()) {
  const ghRepo = readRepo(slug, root)?.repo;
  const app = ghRepo && readApp(root)?.repos?.[ghRepo]?.via === 'app';
  return bucketName(resource, app ? ghRepo.split('/')[0] : null);
}

// The repo's snapshot as failing, from its repo.json `r`: { error, failures, since, next_try_at }, or
// null while it is not.
export const snapshotFailure = (r) => (r?.snapshot_failures
  ? { error: r.snapshot_error ?? null, failures: r.snapshot_failures, since: r.snapshot_failed_since ?? null, next_try_at: r.backoff_until ?? null }
  : null);
// snapshotFailure, only once it has failed for SNAPSHOT_FAILING_TELL_MS or more in a row.
export function snapshotFailing(r, now = Date.now()) {
  const f = snapshotFailure(r);
  return f && now - Date.parse(f.since) >= SNAPSHOT_FAILING_TELL_MS ? f : null;
}
const failingWords = (f) => `its snapshot is failing (${f.error}; ${f.failures} tr${f.failures === 1 ? 'y' : 'ies'} since ${f.since}, the next at ${f.next_try_at})`;

// Why the mirror's copy of a repo is not fresh, or null when it is: no daemon running, one idle
// because the machine profile has it off, or one that has not snapshotted the repo since it started
// (a daemon's first snapshot of each repo reconciles it), saying so when its snapshot is failing.
export function repoStale(slug, { root = mirrorRoot(), now = Date.now(), live = alive } = {}) {
  const m = readMirror(root), r = readRepo(slug, root);
  const down = daemonDown(m, { now, live });
  if (down) return down;
  if (!r?.snapshot_at || Date.parse(r.snapshot_at) < Date.parse(m.started_at)) {
    const f = snapshotFailure(r);
    return `the mirror has not reconciled this repo since it started${f ? `: ${failingWords(f)}` : ''}`;
  }
  return null;
}

// One stored PR as a process reads it: { value, fetched_at, source, age_s, stale, why, fingerprint, gone },
// or null when the mirror holds no PR `number` for the repo, open or fetched on request. `stale` is
// true when the repo is (repoStale), a process has asked for a copy newer than this one (after a
// write), or the PR was last fetched over STALE_MS ago (never, for a merged one), `why` saying which.
// A value of null is GitHub saying it has no such PR. `staleMs` is another limit in place of STALE_MS.
export function readPr(slug, number, { root = mirrorRoot(), now = Date.now(), live = alive, staleMs = STALE_MS } = {}) {
  const { p } = storedPr(slug, number, root) ?? {};
  return p ? prAnswer(slug, number, p, { root, now, live, staleMs }) : null;
}
const oldWhy = (slug, age, root, staleMs) => {
  const f = snapshotFailure(readRepo(slug, root));
  return `fetched ${age}s ago, over ${staleMs / 1000}s${f ? `: ${failingWords(f)}` : ''}`;
};
// readPr's answer for `p`, a stored entry already read (storedPr), so the store is not read for it again.
export function prAnswer(slug, number, p, { root = mirrorRoot(), now = Date.now(), live = alive, staleMs = STALE_MS } = {}) {
  const age = Math.max(0, Math.round((now - Date.parse(p.fetched_at)) / 1000));
  const asked = readRequest(slug, number, root);
  const before = repoStale(slug, { root, now, live })
    ?? (asksPast(asked, p) ? `asked at ${asked.at} (${asked.why}) for a copy newer than this one` : null);
  const why = before
    ?? (p.value === null ? `GitHub has no PR ${number} in this repo` : null)
    ?? (p.value.state !== 'MERGED' && age * 1000 > staleMs ? oldWhy(slug, age, root, staleMs) : null);
  // `gone`: GitHub's own answer that it has no such PR, in a copy no newer one has been asked for, so a
  // reader takes it as an answer (a failed read) rather than asking for the same answer again.
  return { value: p.value, fetched_at: p.fetched_at, source: p.source, age_s: age, stale: why != null, why, fingerprint: p.fingerprint, gone: before == null && p.value === null };
}

// The mirror's status from disk alone, so it answers at once whether or not a daemon runs: { running,
// mode ('on', 'off' or 'not running'), heartbeat_at (its last cycle), pid, started_at, why, repos:
// [{ slug, repo, synced_at, snapshot_at, list_at, seq, requests, snapshot_failing, cadence, cadence_ms,
// over_budget, base_tip }], events }. `synced_at` is when the repo's copy was last confirmed whole: a
// snapshot, an unchanged list with no check running, or a relay events cycle. `snapshot_failing` is
// snapshotFailing's { error, failures, since, next_try_at }, or null; `cadence`, `cadence_ms`,
// `over_budget` and `base_tip` repo.json's, null where it has none; `events` mirror.json's, null with
// no relay queue read.
export function status({ root = mirrorRoot(), now = Date.now(), live = alive } = {}) {
  const m = readMirror(root), running = daemonRunning(m, { now, live });
  const asked = readRequests(root);
  let dirs = [];
  try { dirs = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch { /* no store yet */ }
  const repos = dirs.map((slug) => [slug, readRepo(slug, root)]).filter(([, r]) => r).map(([slug, r]) => ({
    slug, repo: r.repo ?? null, synced_at: r.synced_at ?? r.snapshot_at ?? null, snapshot_at: r.snapshot_at ?? null, list_at: r.list_at ?? null,
    seq: readSeq(slug, root), requests: asked.filter((q) => q.slug === slug).length, snapshot_failing: snapshotFailing(r, now),
    cadence: r.cadence ?? null, cadence_ms: r.cadence_ms ?? null, over_budget: r.over_budget ?? null, base_tip: r.base_tip ?? null,
  }));
  const why = running ? null : m ? `no mirror daemon is running; its last heartbeat was ${m.cycle_at}` : 'no mirror daemon has run on this computer';
  return { running, mode: running ? (m.on === false ? 'off' : 'on') : 'not running', heartbeat_at: m?.cycle_at ?? null, pid: m?.pid ?? null, started_at: m?.started_at ?? null, why, repos,
    events: running ? m.events ?? null : null };
}

// The daemon's sleep between cycles: resolves true REQUEST_SETTLE_MS after a request arrives, so a
// burst of them is served at once, or false when `ms` passes first. With `since`, a request already
// waiting that was written at or after it wakes the nap too. With `also`, a promise, it settling ends
// the nap at once, resolving false.
export const REQUEST_SETTLE_MS = 1000;
export function napUntilAsked(ms, root = mirrorRoot(), since = null, also = null) {
  return new Promise((resolve) => {
    let w = null, settle = null, end = null;
    const finish = (asked) => {
      try { w?.close(); } catch { /* already closed */ }
      clearTimeout(settle); clearTimeout(end);
      resolve(asked);
    };
    end = setTimeout(() => finish(false), ms);
    also?.then(() => finish(false), () => finish(false));
    try {
      mkdirSync(requestsDir(root), { recursive: true });
      const wake = () => { settle ??= setTimeout(() => finish(true), REQUEST_SETTLE_MS); };
      w = watch(requestsDir(root), wake);
      w.on('error', () => {});
      // A request written at or after `since` (ms) came while the daemon was busy, before this watch.
      if (since != null && readRequests(root).some((q) => Date.parse(q.at) >= since)) wake();
    } catch { /* without a watch, requests wait for the next cycle */ }
  });
}

// Waits for the repo's sequence number to pass `since`, on a watch of its folder (the number is
// written by a rename, so the watch sees it), read again every second in case a watch event is lost.
// -> { seq, changed }: changed false when `timeoutMs` passed first.
export function waitChange(slug, since, { root = mirrorRoot(), timeoutMs = 60 * 1000 } = {}) {
  const dir = repoDir(slug, root);
  return new Promise((resolve) => {
    let done = false, w = null, tick = null, end = null;
    const finish = (changed) => {
      if (done) return;
      done = true;
      try { w?.close(); } catch { /* already closed */ }
      clearInterval(tick); clearTimeout(end);
      resolve({ seq: readSeq(slug, root), changed });
    };
    const check = () => { if (readSeq(slug, root) > since) finish(true); };
    if (existsSync(dir)) { try { w = watch(dir, check); w.on('error', () => {}); } catch { /* the interval still reads it */ } }
    tick = setInterval(check, 1000);
    end = setTimeout(() => finish(false), timeoutMs);
    check();
  });
}
