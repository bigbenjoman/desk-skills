#!/usr/bin/env node
// A PR's review threads as the merge driver weighs them under §3 merge-feedback-first, and which of
// them a clean desk-review verdict has settled. merge-driver.sh pipes its GraphQL read (THREADS_QUERY)
// in, resolves the threads `resolve` names, and holds the PR on what is `left`:
//
//   review-threads.mjs query      the GraphQL query the payload answers
//   review-threads.mjs read --handle <§1 GitHub handle[,§4 Review account]> --clean "<§4 Clean review verdict>" [--pr <n> [--ticket <KEY>] [--repo <owner/name>]] < payload.json
//     (with --repo and --pr, the payload is a live read of that PR, compared with the mirror's copy: readThreads `shadow`)
//   review-threads.mjs verdict --handle <handle> --clean "<row>" --base <base branch> --pr <n> [--ticket <KEY>] < payload.json
//     (the review-reuse lever is read from KEY's pin in the queue; with no pin, or no KEY, the row.
//     On a cloud ticket KEY's own PR n, the login that opened it counts with the handle: verdictHandle)
//   review-threads.mjs approved --clean "<row>" < payload.json   (approvedAt)
//   review-threads.mjs fetch --repo <owner/name> --pr <n> [--cache-dir <dir>] [--head <sha> --updated <iso>] [--cached-exit <code>]
//     prints THREADS_QUERY's payload for PR n, from the disk cache where the PR is unchanged (cachedThreads);
//     with --cached-exit, an answer from the cache exits <code>, so the caller knows it was not a live read
//   review-threads.mjs drop --repo <owner/name> --pr <n> [--cache-dir <dir>]   (dropThreads)
//
// prints one JSON line: { decision, head, verdict, resolve: [thread], left: [thread], late: [post] } (late: latePosts), where a thread is
// { id, path, line, first, text }: `first` is the first line of its opening comment, `text` the two as
// one line names the thread (threadLine).
//
// A thread is settled when the latest desk-review verdict the handle posted is clean at the PR's head
// and the thread was opened by an earlier desk-review of the handle's: that verdict counts every P0 and
// P1 outstanding at the head, so a finding it no longer counts was fixed, outdated or not inline at all.
// A thread anyone else opened, or the handle opened outside a desk-review, is never settled here.
//
// pass.mjs imports readThreads and THREADS_QUERY: a ready PR's threads left, or a review at its head
// that is not clean (`review`), go to a fix worker (fix-tries.mjs feedbackFix, reviewFix).
//
// `verdict` prints what the merge driver holds a merge on where §4 Local review command is set
// (readVerdict). `read`'s `verdict` says only what settles threads: it is null for a verdict carried
// from an older head and for a review under a plain-text row, and goes unread under §3
// merge-feedback-first no.
import { execFileSync } from 'node:child_process';
import { clipText } from './cut-text.mjs';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { isMain } from './is-main.mjs';
import { openCache, repoCachePath } from './read-cache.mjs';
import { latestReview, verdictAt, verdictAtHead, verdictReadAt, reviewCarries, carryComment, markerClean, rowSet } from './undraft.mjs';
import { pairs, queueFile } from './desk-env.mjs';
import { leverOnFor } from './lever-pin.mjs';
import { readSettled } from './moved-out.mjs';
import { LOCAL_MARKERS } from '../templates/scripts/desk/review-gate.mjs';
import { isHuman, loginIn } from './gate.mjs';
import { verdictHandle } from './pass/shared.mjs';
import { shadowRead } from './mirror/shadow.mjs';
import { REVIEWS_LAST, REVIEW_NODE, THREAD_NODE } from './mirror/store.mjs';

// The PR's latest conversation comments the read carries, for the posts after a clean verdict (latePosts).
export const COMMENTS_LAST = 100;
export const THREADS_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
  headRefOid reviewDecision author{login} lastEditedAt editor{login __typename}
  commits(last:1){nodes{commit{oid committedDate}}}
  reviews(last:${REVIEWS_LAST}){nodes{${REVIEW_NODE}}}
  comments(last:${COMMENTS_LAST}){nodes{id author{login __typename} body createdAt}}
  reviewThreads(first:100){nodes{${THREAD_NODE}}}}}}`;

// The inline comments of the review with GraphQL node id `id` (gh pr view's `id`), as fix-tries.mjs
// inlineFindings reads them: { comments }, or { comments: null, error }. gh(args) -> { ok, out }.
export function readInline(gh, id) {
  const query = 'query($id: ID!) { node(id: $id) { ... on PullRequestReview { comments(first: 100) { nodes { path line originalLine body } } } } }';
  const r = gh(['api', 'graphql', '-f', `query=${query}`, '-f', `id=${id}`, '--jq', '.data.node.comments.nodes']);
  let nodes;
  try { nodes = r.ok ? JSON.parse(r.out) : null; } catch { nodes = null; }
  if (Array.isArray(nodes)) return { comments: nodes.map((x) => ({ path: x.path, line: x.line ?? x.originalLine ?? null, body: x.body })) };
  return { comments: null, error: r.ok ? 'gh api graphql returned no comments list' : r.out.split('\n').pop() };
}

// ---- a PR's THREADS_QUERY payload, kept on disk while the PR is unchanged ----
// The pass and the merge driver share one file per PR, <cache dir>/review-threads/<owner>__<name>-<n>.json
// (read-cache.mjs), keyed on the PR's head SHA and updatedAt as the caller's own status read gave them.
// A new comment or review moves updatedAt, so the next read with the new value goes to GitHub. A caller
// with no head or updatedAt reads GitHub every time. Desk's own reply or resolve drops the PR's file
// (dropThreads), since a resolve need not move updatedAt. An entry also lapses after read-cache's
// CACHE_MS, like any other read kept there.
export const threadsKey = ({ head, updated } = {}) => (head && updated ? `${head}@${updated}` : null);
export const threadsCachePath = (dir, repo, n) => {
  const at = /^\d+$/.test(String(n ?? '')) ? repoCachePath(dir, 'review-threads', repo) : null;
  return at && `${at}-${n}.json`;
};
const payloadHead = (out) => { try { return JSON.parse(out)?.data?.repository?.pullRequest?.headRefOid ?? null; } catch { return null; } };
// read() -> { ok, out } is the live read, sent where no entry stands for the key. Only a payload for the
// key's head is kept. -> read()'s answer, or { ok: true, out, cached: true } from the file.
export function cachedThreads({ dir, repo, n, head, updated, read, now = Date.now() }) {
  const key = threadsKey({ head, updated });
  const path = key ? threadsCachePath(dir, repo, n) : null;
  const c = path ? openCache(path, { now }) : null;
  const kept = c?.get(key);
  if (typeof kept === 'string' && payloadHead(kept) === head) return { ok: true, out: kept, cached: true };
  const r = read();
  if (c && r?.ok && payloadHead(r.out) === head) { c.set(key, r.out); c.save(); }
  return r;
}
export function dropThreads(dir, repo, n) {
  const path = threadsCachePath(dir, repo, n);
  if (path) try { rmSync(path, { force: true }); } catch { /* a file left behind lapses with CACHE_MS */ }
}

// An open review thread as the pass names it: { id, path, line, first (its first comment's first line), by
// (who opened it), on (the commit the review that opened it was at, or null), text, last }, `last` its
// newest comment ({ login, at, first }) where the read has it.
const threadOf = (t) => {
  const th = { id: t.id, path: t.path ?? '', line: t.line ?? t.originalLine ?? null, first: firstLine(t.comments?.nodes?.[0]?.body), by: t.comments?.nodes?.[0]?.author?.login ?? null, on: t.comments?.nodes?.[0]?.pullRequestReview?.commit?.oid ?? null };
  const l = t.latest?.nodes?.[0];
  return { ...th, text: threadLine(th), ...(l ? { last: { login: l.author?.login ?? null, at: l.createdAt ?? null, first: firstLine(l.body) } } : {}) };
};
const firstLine = (s) => String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '';

// payload: the GraphQL response. handle: §1 GitHub handle, or desk-env's verdictLogins list. clean: the §4 Clean review verdict row; a
// plain-text row is read against every count the verdict's marker writes, and an unset one settles nothing.
// `review` is the handle's latest desk-review when its verdict is at the head and not clean
// ({ id, verdict, body }), else null. With `shadow` ({ repo, n }: the read is PR n of repo, live from
// GitHub), the read is compared with the mirror's copy and logged (mirror/shadow.mjs, reader 'threads').
export function readThreads(payload, { handle, clean, shadow = null }) {
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr) return null;
  if (shadow?.repo && shadow.n != null) shadowRead({ repo: shadow.repo, n: shadow.n, reader: 'threads', view: pr });
  const reviews = pr.reviews?.nodes ?? [];
  const row = String(clean ?? '').trim();
  const latest = handle && rowSet(row) ? latestReview(reviews, handle) : null;
  const want = Object.keys(pairs(row)).length ? row : markerClean(latest?.verdict);
  const atHead = latest ? verdictAt(latest.verdict, pr.headRefOid, want) : null;
  const settles = !!atHead?.clean;
  const review = atHead?.settle ? { id: latest.id, verdict: latest.verdict, body: latest.body } : null;
  const index = new Map(reviews.map((r, i) => [r.id, i]));
  const at = latest ? index.get(latest.id) ?? -1 : -1;
  const own = (login) => loginIn(login, handle);
  const resolve = [], left = [];
  for (const t of pr.reviewThreads?.nodes ?? []) {
    if (t.isResolved) continue;
    const c = t.comments?.nodes?.[0];
    const i = index.get(c?.pullRequestReview?.id);
    const opener = i == null ? null : reviews[i];
    const ours = settles && own(c?.author?.login) && own(opener?.author?.login)
      && LOCAL_MARKERS.includes(firstLine(opener?.body)) && i < at;
    (ours ? resolve : left).push(threadOf(t));
  }
  const late = settles ? latePosts(pr, reviews.find((r) => r.id === latest.id)?.submittedAt, own) : [];
  return { decision: pr.reviewDecision || 'NONE', head: pr.headRefOid ?? '', verdict: settles ? latest.verdict.sha : null, review, resolve, left, late };
}

// The reviews and conversation comments posted on the PR after desk's clean verdict at its head, which
// that verdict never read: each { id, login, at, body, inline } (inline: a review's open threads), oldest first. Not the PR's author's,
// nor desk's own (`own`, the handle's): only another reviewer's, a person, PullBot or a Codex check
// alike. `since` is the verdict's submittedAt; none read, none is late. pass/fix-tries.mjs sends the
// P0s and P1s they name to a fix try (fix-tries.mjs lateFix).
export function latePosts(pr, since, own = () => false) {
  const from = Date.parse(since ?? '');
  if (!Number.isFinite(from)) return [];
  const author = pr?.author?.login ?? null;
  // A review's inline comments open its threads: each still open goes with that review as { path, line,
  // body } (fix-tries.mjs inlineFindings reads them), so a review naming its finding on a code line counts.
  const inline = new Map();
  for (const t of pr?.reviewThreads?.nodes ?? []) {
    const c = t.comments?.nodes?.[0];
    const id = c?.pullRequestReview?.id;
    if (t.isResolved || !id) continue;
    inline.set(id, [...(inline.get(id) ?? []), { path: t.path ?? null, line: t.line ?? t.originalLine ?? null, body: c.body ?? '' }]);
  }
  // A review someone dismissed is no finding left; a PENDING one has no submittedAt, so it is never late.
  const posts = [...(pr?.reviews?.nodes ?? []).filter((r) => r.state !== 'DISMISSED').map((r) => ({ id: r.id, login: r.author?.login ?? null, at: r.submittedAt, body: r.body, inline: inline.get(r.id) ?? [] })),
    ...(pr?.comments?.nodes ?? []).map((c) => ({ id: c.id, login: c.author?.login ?? null, at: c.createdAt, body: c.body }))];
  return posts.filter((x) => x.id && x.login && x.login !== author && !own(x.login) && Date.parse(x.at ?? '') > from && (String(x.body ?? '').trim() || x.inline?.length))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

// An outside reviewer's read of the PR, for a §4 State check of kind external: whether `login` has
// reviewed the head, that review's state and body, and the threads still open that its reviews began
// (each { id, text }), and `last`, when its latest review of this PR was submitted (ISO, null with none).
// `prior` is its review just before the one at the head, where that one is at another commit (so the
// head's is its only review there): { head, body, at }, else null. `replies` are what anyone else, bots aside, posted
// after `prior` and before the head's commit was made: each conversation comment and an edit of the PR's
// body ({ by, at, what: 'comment' | 'body edit' }), [] with no prior or no time for the head's commit.
// `posts` are its reviews of the head, oldest first, dismissed ones left out: { id, state, body }. Each thread's
// `review` is the id of the review that began it.
// payload: THREADS_QUERY's response. -> { head, reviewed, state, body, posts, threads, last, prior, replies } | null.
export function externalReview(payload, login) {
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr) return null;
  const head = pr.headRefOid ?? '';
  const mine = (pr.reviews?.nodes ?? []).filter((r) => loginIn(r.author?.login, login));
  const at = [...mine].reverse().find((r) => r.commit?.oid === head) ?? null;
  const ids = new Set(mine.map((r) => r.id));
  const began = (t) => t.comments?.nodes?.[0]?.pullRequestReview?.id;
  const threads = (pr.reviewThreads?.nodes ?? []).filter((t) => !t.isResolved && ids.has(began(t))).map((t) => ({ ...threadOf(t), review: began(t) }));
  const posts = mine.filter((r) => r.commit?.oid === head && r.state !== 'DISMISSED').map((r) => ({ id: r.id, state: r.state ?? null, body: String(r.body ?? '').trim() }));
  const last = mine.map((r) => r.submittedAt).filter(Boolean).sort().at(-1) ?? null;
  const before = at ? mine[mine.indexOf(at) - 1] : null;
  const prior = before?.commit?.oid && before.commit.oid !== head ? { head: before.commit.oid, body: String(before.body ?? '').trim(), at: before.submittedAt ?? null } : null;
  return { head, reviewed: !!at, state: at?.state ?? null, body: String(at?.body ?? '').trim(), posts, threads, last, prior, replies: repliesBetween(pr, prior?.at, login) };
}
// What a person other than `login` (gate.mjs isHuman) posted on the PR after `since` and before its head
// commit was made (the push): its conversation comments and the last edit of its body, as externalReview's `replies`.
function repliesBetween(pr, since, login) {
  const from = Date.parse(since ?? '');
  const commit = pr.commits?.nodes?.[0]?.commit;
  const to = commit?.oid === pr.headRefOid ? Date.parse(commit?.committedDate ?? '') : NaN;
  if (!Number.isFinite(from) || !Number.isFinite(to)) return [];
  const within = (x) => { const w = Date.parse(x.at ?? ''); return isHuman(x.who, login) && w > from && w < to; };
  return [...(pr.comments?.nodes ?? []).map((c) => ({ who: c.author, at: c.createdAt ?? null, what: 'comment' })),
    ...(pr.lastEditedAt ? [{ who: pr.editor, at: pr.lastEditedAt, what: 'body edit' }] : [])]
    .filter(within).map(({ who, at, what }) => ({ by: who.login, at, what }));
}

// Whether §4 Local review command names a review, so that a merge waits on its clean verdict.
export const localReviewSet = rowSet;

// Whether a clean review stands at the PR's head, for a merge: { head, clean, carried, range, said,
// why, settle, person, location }. A clean verdict for an older head counts where it still holds at the head
// (carry(sha, body), as verdictCarries or restsOnCarries says; `range` is the base range the latter
// checked, and `said` the comment that tells the PR). Not clean, `settle` is a review at the head that says so, and
// `person` a row only the person can set; with neither, a review worker has what it needs: there is
// no verdict, a stale one, or one the gate cannot read, and `targeted` what that review need read only
// (scope(sha, body), as reviewScope says), when a clean review for an older head narrows it, and
// `cleanAt` that older head.
// `location` is where the desk-format verdict at the head was reviewed (undraft.mjs verdictReadAt:
// `cloud` or `local`; one carried from an older head, where it was reviewed there), null where none is
// at the head.
export function readVerdict(payload, { handle, clean, carry, scope, cloudHead = null }) {
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr) return null;
  const head = pr.headRefOid ?? '';
  const row = String(clean ?? '').trim();
  if (!rowSet(row)) return { head, clean: false, carried: null, why: '§4 Clean review verdict is not set, so no review can be read as clean', settle: false, person: true, location: null };
  const reviews = pr.reviews?.nodes ?? [];
  const { v, carried, range, targeted, cleanAt } = verdictAtHead(reviews, handle, head, row, carry, scope);
  const location = verdictReadAt(reviews, handle, head, cloudHead, v.clean ? carried : null)?.location ?? null;
  if (v.clean) return { head, clean: true, carried, range, said: range ? carryComment(carried, head, range) : null, why: null, settle: false, person: false, location };
  // An unclean verdict carried from an older head is not at this one: reviewing the head posts it there.
  // `cleanAt`: the older head whose clean verdict does not hold here (verdictAtHead).
  return { head, clean: false, carried: null, why: v.why, settle: !!v.settle && !carried, person: false, location, ...(targeted ? { targeted } : {}), ...(cleanAt ? { cleanAt } : {}) };
}

// When the PR last had an approval at its head: the newest of an APPROVED review of the head and a clean
// verdict at it, whichever account posted it (never one carried from an older head). { head, at, by,
// verdict: { at, by } }, `at` null when there is neither and `verdict` the newest clean verdict alone, for
// the driver to weigh against when a red state check's run started.
export function approvedAt(payload, { clean }) {
  const pr = payload?.data?.repository?.pullRequest;
  if (!pr) return null;
  const head = pr.headRefOid ?? '';
  const reviews = pr.reviews?.nodes ?? [];
  const newest = (hits) => hits.sort((x, y) => Date.parse(y.at) - Date.parse(x.at))[0];
  const approved = reviews.filter((r) => r.state === 'APPROVED' && head && r.commit?.oid === head && r.submittedAt)
    .map((r) => ({ at: r.submittedAt, by: `an APPROVED review by ${r.author?.login ?? 'someone'}` }));
  const verdicts = [];
  if (rowSet(clean)) {
    for (const login of new Set(reviews.map((r) => r.author?.login).filter(Boolean))) {
      const { plain, v, review } = verdictAtHead(reviews, login, head, String(clean).trim());
      // The review the verdict was read from: under a plain-text row the one plainVerdictAt judged, else
      // the latest carrying a verdict marker.
      const id = plain ? v.review?.id : review?.id;
      const r = v.clean && id ? reviews.find((x) => x.id === id) : null;
      if (r?.submittedAt) verdicts.push({ at: r.submittedAt, by: 'a clean review verdict' });
    }
  }
  const best = newest([...approved, ...verdicts]), verdict = newest(verdicts);
  return { head, at: best?.at ?? null, by: best?.by ?? null, verdict: { at: verdict?.at ?? null, by: verdict?.by ?? null } };
}

// A thread as one line names it: `path:line "first line"`, cut to a readable length.
function threadLine(t, max = 100) {
  const where = t.path ? `${t.path}${t.line ? `:${t.line}` : ''}` : 'a PR-level thread';
  const first = clipText(t.first, max);
  return first ? `${where} "${first}"` : where;
}

const asCommand = isMain(import.meta.url, process.argv[1]);
const a = asCommand ? process.argv.slice(2) : [null];
const at = (flag) => (a.includes(flag) ? a[a.indexOf(flag) + 1] : undefined);
// The queue record of --ticket, or null (no flag, no queue, or no such ticket).
const ticketOf = () => {
  if (!at('--ticket')) return null;
  try { return readSettled(queueFile()).tickets?.[at('--ticket')] ?? null; } catch { return null; }
};
// The logins whose verdict counts on --pr: --handle, and a cloud ticket's PR opener on its own PR
// (pass/shared.mjs verdictHandle), as the pass reads the same PR. Given the payload, its reviews go in
// too, so the login that posted the verdict at a cloud ticket's head counts (cloudPoster), as on the pass's
// own reads.
const handleFor = (ticket, payload = null) => verdictHandle(ticket, at('--pr'), at('--handle'), payload?.data?.repository?.pullRequest?.reviews?.nodes ?? null);
function readCommand() {
  let r = null;
  const shadow = at('--repo') && /^\d+$/.test(at('--pr') ?? '') ? { repo: at('--repo'), n: Number(at('--pr')) } : null;
  try { const payload = JSON.parse(readFileSync(0, 'utf8')); r = readThreads(payload, { handle: handleFor(ticketOf(), payload), clean: at('--clean'), shadow }); } catch { /* unreadable: null */ }
  if (!r) { console.error('review-threads: no pull request in the payload'); process.exit(1); }
  console.log(JSON.stringify(r));
}
function verdictCommand() {
  const base = at('--base');
  const git = (args) => { try { return { ok: true, out: execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }; } catch { return { ok: false, out: '' }; } };
  let r = null;
  try {
    const payload = JSON.parse(readFileSync(0, 'utf8'));
    const head = payload?.data?.repository?.pullRequest?.headRefOid;
    // lever-part: review reuse start
    // Fetched only for a verdict at an older head, as the pass does before it asks the same thing, and
    // carried as the pass carries it: under the review-reuse lever, only while what it rests on holds.
    // The lever is the ticket's pin, as the pass reads it; a mangled pin reads no verdict.
    // No queue: the row.
    const ticket = ticketOf();
    const reuse = leverOnFor('review-reuse', ticket);
    const carry = (sha, body) => git(['fetch', '-q', 'origin', base, `pull/${at('--pr')}/head`]).ok && reviewCarries({ reuse, from: sha, head, base: `origin/${base}`, body, git });
    // lever-part: review reuse end
    r = readVerdict(payload, { handle: handleFor(ticket, payload), clean: at('--clean'), carry });
  } catch { /* unreadable: null */ }
  if (!r) { console.error('review-threads: no pull request in the payload'); process.exit(1); }
  console.log(JSON.stringify(r));
}
function approvedCommand() {
  let r = null;
  try { r = approvedAt(JSON.parse(readFileSync(0, 'utf8')), { clean: at('--clean') }); } catch { /* unreadable: null */ }
  if (!r) { console.error('review-threads: no pull request in the payload'); process.exit(1); }
  console.log(JSON.stringify(r));
}
function fetchCommand() {
  const repo = at('--repo') ?? '', n = at('--pr') ?? '';
  const [owner, name] = repo.split('/');
  const read = () => {
    try { return { ok: true, out: execFileSync('gh', ['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${n}`, '-f', `query=${THREADS_QUERY}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) }; } catch { return { ok: false, out: '' }; }
  };
  const r = cachedThreads({ dir: at('--cache-dir') || null, repo, n, head: at('--head') || null, updated: at('--updated') || null, read });
  if (!r.ok) process.exit(1);
  process.stdout.write(r.out);
  if (r.cached && /^\d+$/.test(at('--cached-exit') ?? '')) process.exitCode = Number(at('--cached-exit'));
}
// What each subcommand runs, its flags read with `at`.
export const SUBCOMMANDS = {
  query: () => console.log(THREADS_QUERY),
  read: readCommand,
  verdict: verdictCommand,
  approved: approvedCommand,
  fetch: fetchCommand,
  drop: () => dropThreads(at('--cache-dir') || null, at('--repo'), at('--pr')),
};
if (!asCommand) { /* imported */ } else if (Object.hasOwn(SUBCOMMANDS, a[0])) SUBCOMMANDS[a[0]]();
else {
  console.error('usage: review-threads.mjs query | read --handle <login> --clean "<row>" [--pr <n> [--ticket <KEY>] [--repo <owner/name>]] < payload.json | verdict --handle <login> --clean "<row>" --base <branch> --pr <n> [--ticket <KEY>] < payload.json | approved --clean "<row>" < payload.json | fetch --repo <owner/name> --pr <n> [--cache-dir <dir>] [--head <sha> --updated <iso>] [--cached-exit <code>] | drop --repo <owner/name> --pr <n> [--cache-dir <dir>]'); process.exit(2);
}
