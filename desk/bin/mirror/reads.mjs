#!/usr/bin/env node
// Reading PRs from the GitHub mirror (store.mjs) instead of GitHub, for the gate (gate.mjs pr), the pass
// (pass.mjs readPrStatus) and the merge driver (its open-PR lists and review threads), with the machine
// profile's `github-mirror-reads` row on. Each read is one of:
//
//   mirror    the mirror's copy, fetched at most FRESH_MS ago, in the shape the caller reads from gh
//             (viewOf: `gh pr view --json`, listRead: `gh pr list --json`, threadsPayload: the THREADS_QUERY
//             answer), so the caller decides on it exactly as on a live read
//   unread    the copy is older than FRESH_MS, marked stale, or missing: the mirror is asked to fetch it
//             again (a request file, client.mjs), and the caller treats the PR as unread for this loop.
//             Nothing is read from GitHub
//   live      the row is off (mode off: every read as before), or the mirror's heartbeat is over
//             DEGRADED_MS old, it is idle, or its copy holds only the first of the PR's checks (mode
//             degraded): the caller reads GitHub through the gh wrapper with DESK_GH_MIRROR=degraded,
//             which the call log records as `mirror: degraded`
//
// A PR's body and comments (textRead) and the ci-main-red issues (issuesRead) have their own rules,
// beside each.
//
// A stale copy is never a reason to read live: only a mirror that is down is. The one exception is the
// pass's read of a draft it may undraft (pass/pr-facts.mjs draft), whose copy may also be older (draftWindowMs).
//
// CLI, for merge-driver.sh (repo: owner/name or a slug):
//   node reads.mjs mode                          on, off or degraded (the why after a tab)
//   node reads.mjs list <repo> [--base <branch>] [--json <fields>]
//                                                the open PRs as `gh pr list --json` gives them, each
//                                                with its `fingerprint`; exit 3 unread, 2 read live, 1 a
//                                                field the mirror's copy does not hold
//   node reads.mjs view <repo> <pr> --json <fields>
//                                                the PR as `gh pr view --json <fields>` gives it, with its
//                                                `fingerprint`; exits as list does
//   node reads.mjs threads <repo> <pr>          the PR's THREADS_QUERY answer; exit 3 unread, 2 read live
// An unread or live answer prints its why on stderr.
//   node reads.mjs look <repo>                  `<mode>\t<seq>\t<why>`: mode as `mode` prints it, and the
//                                                sequence number a loop reading the PRs now waits from
//                                                (lookSeq), for `mirror.mjs wait --since`
import { realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from '../desk-env.mjs';
import * as S from './store.mjs';
import { rollupOf } from './shadow.mjs';

export const READS_BEHAVIOUR = 'github-mirror-reads';
// A copy fetched longer ago than this is unread for a verdict.
export const FRESH_MS = 2 * 60 * 1000;
// A mirror whose last heartbeat is older than this is down: reads go live.
export const DEGRADED_MS = S.HELD_MS;
// The environment a live read made while the mirror is down runs gh under, so the call log marks it.
export const DEGRADED_ENV = Object.freeze({ DESK_GH_MIRROR: 'degraded' });
// The options a live read in place of the mirror's copy runs gh with: marked degraded where it is down.
export const degradedRun = (mode) => (mode === 'degraded' ? { env: { ...process.env, ...DEGRADED_ENV } } : {});

export const readsOn = () => { try { return E.machineBehaviour(READS_BEHAVIOUR).value === 'on'; } catch { return false; } };

// How PRs are read now: { mode: 'off' | 'degraded' | 'on', why }.
export function readMode({ root = S.mirrorRoot(), now = Date.now(), on = readsOn } = {}) {
  if (!on()) return { mode: 'off', why: `the machine profile's ${READS_BEHAVIOUR} row is off` };
  const m = S.readMirror(root);
  const down = (why) => ({ mode: 'degraded', why });
  if (!m?.cycle_at) return down('no mirror daemon has run on this computer');
  if (!(now - Date.parse(m.cycle_at) <= DEGRADED_MS)) return down(`the mirror's last heartbeat was ${m.cycle_at}, over ${DEGRADED_MS / 60000} minutes ago`);
  if (m.on === false) return down('the mirror is idle: the machine profile\'s github-mirror row is off');
  return { mode: 'on', why: null };
}

const iso = (ms) => new Date(ms).toISOString();
// Asks the mirror for a copy of PR n fetched now or later. Never throws: an unwritten request leaves the
// copy as old as it was, and the next read asks again.
function ask(slug, n, now, root, why) {
  try { S.writeRequest(slug, n, { at: iso(now), why: `a read found ${why}` }, root); } catch { /* asked again next read */ }
}

// How old a draft's copy may be for the pass's read of it before an undraft (pass/pr-facts.mjs draft): as
// long as the mirror may take to refresh it, the repo's cadence_ms and a cycle, never under FRESH_MS. On relay
// events the mirror marks every PR current each cycle, so a copy older than FRESH_MS there has a change it has
// not read yet, and the window stays FRESH_MS.
export function draftWindowMs(repo, { root = S.mirrorRoot() } = {}) {
  const every = relayMode(root) === 'events' ? 0 : S.readRepo(S.slugOf(repo), root)?.cadence_ms;
  return Math.max(FRESH_MS, (Number.isFinite(every) ? every : 0) + S.CYCLE_MS);
}

// One PR for a verdict. -> { source: 'mirror', value, view, fingerprint, fetched_at } | { source: 'unread',
// why } (a refresh asked) | { source: 'gone', why } (GitHub has no such PR) | { source: 'live', mode, why }. A copy holding only the first of a PR's checks
// (more than the mirror keeps) reads live, as no refresh would give it the rest: the mirror is degraded
// for that PR, so the read is marked so. `checks` false (a read of its review threads alone) takes such a
// copy as it is. `since` (ms) makes a copy fetched at or before it unread too, as one too old is: a read
// just after a worker finished passes when it finished, since a copy from before may predate its push.
// `maxAgeMs` is how old an open PR's copy may be, FRESH_MS but for the pass's draft read (draftWindowMs).
export function prRead(repo, n, { root = S.mirrorRoot(), now = Date.now(), mode = null, checks = true, since = null, maxAgeMs = FRESH_MS } = {}) {
  const md = mode ?? readMode({ root, now });
  if (md.mode !== 'on') return { source: 'live', mode: md.mode, why: md.why };
  const slug = S.slugOf(repo);
  const r = S.readPr(slug, n, { root, now, staleMs: Math.max(S.STALE_MS, maxAgeMs) });
  // GitHub answered that it has no such PR, in a copy fetched after `since`: that answer, not unread,
  // as asking again would only store the same null and leave the PR unread on every read.
  if (r?.gone && !(since != null && !(Date.parse(r.fetched_at) > since))) return { source: 'gone', why: r.why };
  const open = r?.value && r.value.state !== 'MERGED';
  const old = open && !(now - Date.parse(r.fetched_at) <= maxAgeMs);
  const early = open && since != null && !(Date.parse(r.fetched_at) > since);
  const why = !r ? 'no copy of it in the mirror'
    : r.value == null ? r.why
      : r.stale ? r.why
        : old ? `its copy fetched ${r.age_s}s ago, over ${maxAgeMs / 1000}s`
          : early ? `its copy fetched at ${r.fetched_at}, not after ${iso(since)}` : null;
  if (why) { ask(slug, n, now, root, why); return { source: 'unread', why }; }
  if (checks && r.value.checks?.complete === false) return { source: 'live', mode: 'degraded', why: 'the mirror holds only the first of its checks' };
  return { source: 'mirror', value: r.value, view: viewOf(r.value), fingerprint: r.fingerprint, fetched_at: r.fetched_at };
}

// The open PRs, of one base or all. -> { source: 'mirror', list } | { source: 'unread', why } |
// { source: 'live', mode, why }. The repo's copy is fresh when the mirror has reconciled it since it
// started and confirmed it whole (a snapshot, or an unchanged list) at most FRESH_MS ago.
// `fields`, where given, are gh's --json fields the caller asked for: each entry holds only those (and
// its fingerprint), and a field the mirror's copy does not hold throws, as gh refuses an unknown one.
// `head` keeps one head branch's. `maxAgeMs` (FRESH_MS) is how old a confirmed set or a PR's copy may be:
// Infinity takes any age, asks nothing, and the caller says how old from `synced`.
export function listRead(repo, { base = null, head = null, fields = null, root = S.mirrorRoot(), now = Date.now(), mode = null, maxAgeMs = FRESH_MS } = {}) {
  const missing = (fields ?? []).filter((f) => !VIEW_FIELDS.includes(f));
  if (missing.length) throw new Error(`the mirror's copy of a PR has no ${missing.join(', ')}`);
  const md = mode ?? readMode({ root, now });
  if (md.mode !== 'on') return { source: 'live', mode: md.mode, why: md.why };
  const slug = S.slugOf(repo);
  const prs = S.readPrs(slug, root), synced = S.readRepo(slug, root)?.synced_at ?? null;
  const why = S.repoStale(slug, { root, now })
    ?? (!prs ? 'no copy of its open PRs in the mirror' : null)
    ?? (Number.isFinite(maxAgeMs) && !(now - Date.parse(synced) <= maxAgeMs) ? `the mirror last confirmed its open PRs at ${synced ?? 'no time'}, over ${maxAgeMs / 1000}s ago` : null);
  if (why) return { source: 'unread', why };
  // A PR whose own copy is older than maxAgeMs (the mirror left it so to fetch it again, as a process
  // asked) is listed, marked `unread` with no fingerprint, so no kept verdict is reused on it. So is one
  // a process has asked for a newer copy of (a write the merge driver made, `touch`), until the mirror has
  // fetched it: its copy is from before the write.
  const list = Object.values(prs.prs ?? {}).filter((e) => e?.value && e.value.state === 'OPEN' && (!base || e.value.base_ref === base) && (!head || e.value.head_ref === head))
    .sort((a, b) => b.value.number - a.value.number).map((e) => {
      const v = viewOf(e.value);
      const shown = fields ? Object.fromEntries(fields.map((f) => [f, v[f]])) : v;
      if (S.asksPast(S.readRequest(slug, e.value.number, root), e)) return { ...shown, fingerprint: null, unread: true };
      if (!Number.isFinite(maxAgeMs) || now - Date.parse(e.fetched_at) <= maxAgeMs) return { ...shown, fingerprint: e.fingerprint ?? null };
      ask(slug, e.value.number, now, root, `its copy fetched at ${e.fetched_at ?? 'no time'}, over ${maxAgeMs / 1000}s ago`);
      return { ...shown, fingerprint: null, unread: true };
    });
  return { source: 'mirror', list, synced };
}

// One PR's review threads, as THREADS_QUERY answers. -> prRead's answers, with `payload` for a copy.
// A copy whose threads the mirror could not read whole is unread.
export function threadsRead(repo, n, opts = {}) {
  const r = prRead(repo, n, { ...opts, checks: false });
  if (r.source !== 'mirror') return r;
  if (r.value.threads?.complete === false || !Array.isArray(r.value.threads?.list)) {
    ask(S.slugOf(repo), n, opts.now ?? Date.now(), opts.root ?? S.mirrorRoot(), 'its review threads not read whole');
    return { source: 'unread', why: 'the mirror has not read its review threads whole' };
  }
  return { ...r, payload: threadsPayload(r.value) };
}

const login = (l) => (l ? { login: l } : null);
const reviewNode = (r) => ({ id: r.id, author: login(r.author), authorAssociation: r.association ?? '', body: r.body ?? '', state: r.state, submittedAt: r.submitted_at ?? null, commit: r.commit ? { oid: r.commit } : null });
const threadNode = (t) => ({
  id: t.id, isResolved: !!t.resolved, path: t.path ?? null, line: t.line ?? null, originalLine: t.original_line ?? null,
  comments: { nodes: t.first ? [{ author: login(t.first.author), body: t.first.body ?? '',
    pullRequestReview: t.first.review ? { id: t.first.review.id, commit: t.first.review.commit ? { oid: t.first.review.commit } : null } : null }] : [] },
  latest: { nodes: t.latest ? [{ author: login(t.latest.author), body: t.latest.body ?? '', createdAt: t.latest.at ?? null }] : [] },
});

// A stored PR (mirror.mjs prOf) as `gh pr view --json` gives the fields desk reads.
export function viewOf(p) {
  return {
    number: p.number, title: p.title ?? '', url: p.url ?? null, body: p.body ?? '', createdAt: p.created_at ?? null, updatedAt: p.updated_at ?? null,
    state: p.state, mergedAt: p.merged_at ?? null, closedAt: p.closed_at ?? null, isDraft: !!p.draft, author: login(p.author),
    headRefName: p.head_ref ?? '', headRefOid: p.head_sha ?? '', baseRefName: p.base_ref ?? '', baseRefOid: p.base_sha ?? '',
    mergeCommit: p.merge_commit ? { oid: p.merge_commit } : null,
    mergeStateStatus: p.merge_state ?? 'UNKNOWN', mergeable: p.mergeable ?? 'UNKNOWN', reviewDecision: p.review_decision ?? '',
    autoMergeRequest: p.auto_merge ? { enabledAt: p.auto_merge.enabled_at ?? null, mergeMethod: p.auto_merge.method ?? null } : null,
    statusCheckRollup: rollupOf(p.checks?.contexts),
    commits: p.head_sha ? [{ oid: p.head_sha, committedDate: p.head_at ?? null }] : [],
    reviews: (p.reviews ?? []).map(reviewNode),
  };
}

// The mirror moves a repo's sequence number just before it writes the PRs the move is for (mirror.mjs), so a
// loop that read the number inside that gap reads the old PRs: waiting from that number, it would take the
// change as seen. The number a loop waits from is therefore one less while the move is newer than the PRs
// written and under PUBLISH_MS old, so its wait ends at once and the next loop reads what was written. An
// older gap is a write that failed, which the mirror's next cycle moves the number for again.
export const PUBLISH_MS = 5000;
export function lookSeq(slug, { root = S.mirrorRoot(), now = Date.now() } = {}) {
  const seq = S.readSeq(slug, root);
  const at = (f) => { try { return statSync(join(S.repoDir(slug, root), f)).mtimeMs; } catch { return null; } };
  const moved = at('seq'), wrote = at('prs.json');
  return seq > 0 && moved != null && (wrote == null || moved > wrote) && now - moved < PUBLISH_MS ? seq - 1 : seq;
}

// The `gh pr view --json` fields a mirror copy holds.
export const VIEW_FIELDS = Object.freeze(Object.keys(viewOf({})));

// The relay's mode as the daemon last wrote it (events.mjs summary): 'events', 'polling', or null with no relay.
export const relayMode = (root = S.mirrorRoot()) => S.readMirror(root)?.events?.mode ?? null;

// A stored conversation comment (store.mjs commentOf) as `gh pr view --json comments` gives it, for the
// login `viewer` that gh is signed in as.
const commentView = (c, viewer) => ({
  id: c.id, author: login(c.author), authorAssociation: c.association ?? '', body: c.body ?? '', createdAt: c.created_at ?? null,
  includesCreatedEdit: !!c.edited, isMinimized: !!c.minimized, minimizedReason: c.minimized_reason ?? '', reactionGroups: [], url: c.url ?? '',
  viewerDidAuthor: !!c.author && c.author.toLowerCase() === String(viewer).toLowerCase(),
});

// Open PR n's `fields` (gh's --json names: the view's, and `comments`) for a read of its body or
// comments, from the mirror's copy as `gh pr view --json` gives them, or null to read them live. Only
// with mirror reads on and the relay in events mode, as only its comment hints keep a copy's comments
// current; only a copy fetched within FRESH_MS that no process has asked to fetch again (a write since);
// and, for comments, one holding them whole and not dirty, with `viewer` (the login gh is signed in as,
// which viewerDidAuthor is read against) known.
export function textRead(repo, n, fields, { viewer = null, root = S.mirrorRoot(), now = Date.now() } = {}) {
  if (!fields.length || !fields.every((f) => f === 'comments' || VIEW_FIELDS.includes(f))) return null;
  if (readMode({ root, now }).mode !== 'on' || relayMode(root) !== 'events') return null;
  const slug = S.slugOf(repo);
  const r = S.readPr(slug, n, { root, now });
  const v = r?.value;
  // `stale` covers a copy a process has asked to fetch again, and a repo not reconciled since the daemon started.
  if (!v || r.stale || v.state !== 'OPEN' || !(now - Date.parse(r.fetched_at) <= FRESH_MS)) return null;
  const view = viewOf(v);
  if (fields.includes('comments')) {
    const c = v.comments;
    if (!viewer || c?.complete !== true || c.dirty || !Array.isArray(c.list)) return null;
    view.comments = c.list.map((x) => commentView(x, viewer));
  }
  return Object.fromEntries(fields.map((f) => [f, view[f]]));
}

// The mirror lists a repo's ci-main-red issues on each reconcile (RECONCILE_MS, events.mjs) and on each
// issues hint, or each cycle while polling: a list older than two reconciles is no longer kept current.
export const ISSUES_MAX_AGE_MS = 20 * 60 * 1000;
// The repo's open ci-main-red issues assigned to `who` (a login), as the mirror last listed them
// (mirror.mjs listIssues): { source: 'mirror', list: [{ number, title, url, createdAt }], at } |
// { source: 'live', mode, why }: read them from GitHub, with the mirror off or down, or its list missing,
// another login's, or too old.
export function issuesRead(repo, who, { root = S.mirrorRoot(), now = Date.now(), mode = null } = {}) {
  const md = mode ?? readMode({ root, now });
  if (md.mode !== 'on') return { source: 'live', mode: md.mode, why: md.why };
  const i = S.readIssues(S.slugOf(repo), root);
  const me = String(who ?? '').trim().replace(/^@/, '').toLowerCase();
  const why = !me ? 'no GitHub handle is configured'
    : !i ? 'the mirror holds no list of its ci-main-red issues'
      : String(i.login ?? '').toLowerCase() !== me ? `the mirror lists ${i.login}'s ci-main-red issues, not ${me}'s`
        : !(now - Date.parse(i.at) <= ISSUES_MAX_AGE_MS) ? `the mirror last listed its ci-main-red issues at ${i.at}, over ${ISSUES_MAX_AGE_MS / 60000} minutes ago` : null;
  return why ? { source: 'live', mode: 'on', why } : { source: 'mirror', list: Array.isArray(i.list) ? i.list : [], at: i.at };
}

// A stored PR as review-threads.mjs THREADS_QUERY answers it, but for the PR's conversation comments,
// which this payload leaves out: readThreads' `late` names none of them here. Only the pass reads `late`
// (pass/fix-tries.mjs), from its own live read; the merge driver, which reads this, does not.
export const threadsPayload = (p) => ({ data: { repository: { pullRequest: {
  headRefOid: p.head_sha ?? '', reviewDecision: p.review_decision ?? null, author: login(p.author),
  reviews: { nodes: (p.reviews ?? []).map(reviewNode) },
  reviewThreads: { nodes: (p.threads?.list ?? []).map(threadNode) },
} } } });

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const usage = () => {
  console.error('usage: reads.mjs mode | look <repo> | list <repo> [--base <branch>] [--json <fields>] | view <repo> <pr> --json <fields> | threads <repo> <pr>');
  return 2;
};
const answer = (r, ok) => {
  if (r.source === 'mirror') { console.log(JSON.stringify(ok(r))); return 0; }
  console.error(`${r.source === 'unread' || r.source === 'gone' ? r.source : `read live (${r.mode})`}: ${r.why}`);
  return r.source === 'unread' ? 3 : 2;
};
// What each subcommand runs, given its repo, its PR and a reader of its flags. -> exit code
export const SUBCOMMANDS = {
  mode() { const m = readMode(); console.log(m.why ? `${m.mode}\t${m.why}` : m.mode); return 0; },
  look({ repo }) {
    if (!repo) return usage();
    const m = readMode();
    console.log(`${m.mode}\t${lookSeq(S.slugOf(repo))}\t${m.why ?? ''}`);
    return 0;
  },
  list({ repo, flag }) {
    if (!repo) return usage();
    try { return answer(listRead(repo, { base: flag('--base'), fields: flag('--json')?.split(',') ?? null }), (r) => r.list); }
    catch (e) { console.error(`reads: ${e.message}`); return 1; }
  },
  view({ repo, n, flag }) {
    if (!repo || !/^\d+$/.test(n ?? '') || !flag('--json')) return usage();
    const fields = flag('--json').split(','), missing = fields.filter((f) => !VIEW_FIELDS.includes(f));
    if (missing.length) { console.error(`reads: the mirror's copy of a PR has no ${missing.join(', ')}`); return 1; }
    return answer(prRead(repo, Number(n)), (r) => ({ ...Object.fromEntries(fields.map((f) => [f, r.view[f]])), fingerprint: r.fingerprint ?? null }));
  },
  threads({ repo, n }) {
    if (!repo || !/^\d+$/.test(n ?? '')) return usage();
    return answer(threadsRead(repo, Number(n)), (r) => r.payload);
  },
};
if (isMain) {
  const [cmd, ...a] = process.argv.slice(2);
  const flag = (f) => { const i = a.indexOf(f); return i < 0 ? null : a[i + 1] ?? null; };
  process.exitCode = (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)({ repo: a[0], n: a[1], flag });
}
