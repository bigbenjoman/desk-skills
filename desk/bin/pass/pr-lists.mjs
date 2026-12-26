// The repo's two PR lists the pass shares (pass.mjs openPrList and mergedPrList), kept on disk for
// LIST_MS so that every batch's pass in that time takes them from one read. Each list is a `gh pr list`,
// a GraphQL call, and read per pass both would be most of the repo's `pr list` calls. Readers that only list can wait LIST_MS for a PR opened, closed or merged elsewhere: the
// ticketless step, a cloud ticket's PR and the reconcile step's adopt and close, which each act on a PR
// only after a read of that PR. A reader that acts on a PR being absent (`confirmed`: the advance step's
// PR for a DONE naming none, a handoff's unrecorded PR, the tracker Done step's other PRs on a key, a
// PR shipped outside its worker, the duplicate-branch check's merged PR) reads the list live when the kept copy finds none, since a worker or a
// person opens and merges PRs in processes the pass never sees. The pass's own `gh pr create`, `close`,
// `reopen` and `merge` drop the file (`wrote`), so its next read of the lists is live.
//
// Given the pass's change reads (`changes`, pr-changes.mjs), a list is read in full once per FULL_MS and
// no more: a miss, a list past LIST_MS and one the pass's own write may have changed are each answered
// by the kept list with the PRs updated since it was read put in or taken out (PATCH). A miss is the
// usual answer before a spawn, so reading the list again for each would be a `gh pr list` or two a pass.
// Where the changes cannot be told, it is read live as without them.
//
// The file, <cache dir>/pr-lists/<owner>__<name>.json, is read-cache.mjs's: `open` and `merged` each a
// list kept for LIST_MS, `merged-files` the files of the recently merged PRs by number (mergedFiles),
// kept for FILES_MS, and `reviews-unread` for REVIEWS_UNREAD_MS once a read with the open PRs'
// review requests was refused for want of access while one without them was not (DS-1235): until then
// the list is read without them, so a repo whose token cannot read a team reviewer spends one call a
// read, not two. Any other failure of that read (a 5xx, a timeout) leaves them out of that read alone.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { openCache, repoCachePath } from '../read-cache.mjs';
import { memo } from '../base-reads.mjs';
import { MERGED_WINDOW } from '../desk-q-eta.mjs';
import { PROVEN_MS } from './pr-changes.mjs';

export const LIST_MS = 20 * 60 * 1000;
export const FULL_MS = 12 * 60 * 60 * 1000;
export const REVIEWS_UNREAD_MS = 6 * 60 * 60 * 1000;
const FILES_MS = 7 * 24 * 60 * 60 * 1000;
export const OPEN_FIELDS = 'number,title,url,headRefName,headRefOid,baseRefName,body,createdAt,author,isCrossRepository';
export const MERGED_FIELDS = 'number,title,headRefName,mergedAt,url,createdAt';
// What intake.mjs reads of a blocker's merged and closed PRs (its PR_FIELDS), kept beside the two lists above.
export const BLOCKER_FIELDS = 'number,title,headRefName,state,author,baseRefName,headRefOid,mergeCommit,mergedAt,createdAt';
// The gh PR writes that change which PRs are open or merged.
const LIST_WRITES = ['create', 'close', 'reopen', 'merge'];
// What gh says when the token may not read a field (a team reviewer's request), as against a failed call.
const UNREADABLE = /not accessible|required scopes|read:org|INSUFFICIENT_SCOPES|FORBIDDEN|HTTP 403/i;

export const listsPath = (dir, repo) => { const at = repoCachePath(dir, 'pr-lists', repo); return at && `${at}.json`; };

// `repo`'s open PRs as its passes last listed them in state folder `stateDir`, or null where they keep no list now.
export const keptOpenPrs = (stateDir, repo, now) => openCache(listsPath(join(stateDir, 'cache'), repo), { now }).get('open')?.prs ?? null;

const none = (v) =>v == null || (Array.isArray(v) && v.length === 0);

// The number of the open PR from `branch` (not from a fork) in `lists` (prLists), as `gh pr list --head
// <branch> --state open -q '.[0].number'` prints it, or '' with none: from the kept open list, and read
// live where that finds none (openConfirmed), so a PR opened since the kept read is still found.
export function branchPrOf(lists, branch) {
  const n = lists.openConfirmed((l) => l.prs.find((p) => p?.headRefName === branch && !p?.isCrossRepository && /^\d+$/.test(String(p?.number ?? '')))?.number ?? null);
  return n == null ? '' : String(n);
}

// A changed PR (pr-changes.mjs `since`) as each list's `gh pr list` prints it.
const authorOf = (r) => (r.user?.type === 'Bot' ? { is_bot: true, login: `app/${r.user.login.replace(/\[bot\]$/, '')}` } : { is_bot: false, login: r.user?.login ?? '' });
const openRow = (r) => ({ number: r.number, title: r.title, url: r.html_url, headRefName: r.head?.ref, headRefOid: r.head?.sha, baseRefName: r.base?.ref, body: r.body ?? '',
  createdAt: r.created_at, author: authorOf(r),
  isCrossRepository: r.head?.repo?.full_name == null || r.head.repo.full_name !== r.base?.repo?.full_name });
const requestsOf = (r) => [...(r.requested_reviewers ?? []).map((u) => ({ __typename: u.type === 'Bot' ? 'Bot' : 'User', login: u.login })),
  ...(r.requested_teams ?? []).map((x) => ({ __typename: 'Team', name: x.name, slug: x.slug }))];
const mergedRow = (r) => ({ number: r.number, title: r.title, headRefName: r.head?.ref, mergedAt: r.merged_at, url: r.html_url, createdAt: r.created_at });
const blockerRow = (r) => ({ number: r.number, title: r.title, headRefName: r.head?.ref, state: r.state, author: authorOf(r), baseRefName: r.base?.ref, headRefOid: r.head?.sha,
  mergeCommit: r.merged_at && r.merge_commit_sha ? { oid: r.merge_commit_sha } : null, mergedAt: r.merged_at ?? null, createdAt: r.created_at });
// `list` with each changed PR taken out, and put back as it is now where it belongs, newest first as gh lists them.
const patchRows = (list, rows, state, row) => {
  if (!rows.length) return list;
  const moved = new Set(rows.map((r) => r.number));
  return [...list.filter((p) => !moved.has(Number(p?.number))), ...rows.filter((r) => r.state === state).map(row)].sort((a, b) => b.number - a.number);
};
const PATCH = {
  open: (v, rows) => ({ ...v, prs: patchRows(v.prs, rows, 'OPEN', (r) => ({ ...openRow(r), ...(v.reviewsUnread ? {} : { reviewRequests: requestsOf(r) }) })) }),
  merged: (v, rows) => patchRows(v, rows, 'MERGED', mergedRow).slice(0, MERGED_WINDOW), // cut-ok: a list of PRs
  'blocker-merged': (v, rows) => patchRows(v, rows, 'MERGED', blockerRow).slice(0, MERGED_WINDOW), // cut-ok: a list of PRs
  'blocker-closed': (v, rows) => patchRows(v, rows, 'CLOSED', blockerRow).slice(0, MERGED_WINDOW), // cut-ok: a list of PRs
};
// The entry beside a kept list saying when it was read: { at, full, mark, stale }: `full` its last read in
// full, `mark` what the change reads tell it by, and `stale` once the pass's own write may have changed it.
const readKey = (name) => `${name}-read`;

// The lists of `repo` (owner/name). `run(what, args, opts)` is gh: its output, or a throw naming `what`.
// `path` null keeps nothing on disk. Each list is read at most once a pass (base-reads.mjs memo): a failed
// read throws again on a later call with no second read. `confirmed(pick)` is `pick` of the list, and
// where that is empty and the list came from the file, `pick` of one live read of it, kept for the pass.
// `openNow()` is the open list read live whatever the pass holds, for a step that acts on what is in it.
// `inState(state)` is the PRs that are open, merged or closed as intake.mjs reads a blocker's (BLOCKER_FIELDS,
// an open one's body too), as GitHub has them now, since a hold is lifted on them; undefined with no `changes`.
// `mergedNow(base)` is inState's merged PRs into `base`, brought up to date at each call, and
// `mergedFiles(base, since, max)` those merged since the date `since`, each with the files it changed: a merged
// PR's files never change, so the newest `max` are listed with theirs only when one not kept has merged.
//   -> { open() -> { prs, reviewsUnread }, merged() -> [pr], openNow(), openConfirmed(pick),
//        mergedConfirmed(pick), inState(state), mergedNow(base), mergedFiles(base, since, max) -> [{ number, mergedAt, files: [path] }],
//        wrote(cmd, args), drop() }
export function prLists({ repo, path, run, changes = null, now = () => Date.now() }) {
  const cache = new Map();
  const once = memo(cache);
  // The lists this pass took from the file, which a confirmed read may read again live.
  const fromFile = new Set();
  const save = (name, v, { full = now(), mark = null } = {}) => {
    // Opened again: the read may have written `reviews-unread` meanwhile.
    const c = openCache(path, { now: now() }), ttl = mark == null ? LIST_MS : FULL_MS;
    c.set(name, v, { ttl });
    c.set(readKey(name), { at: now(), full, mark }, { ttl });
    c.save();
    return v;
  };
  const load = (name) => {
    const c = openCache(path, { now: now() }), v = c.get(name), r = c.get(readKey(name));
    return v === undefined ? null : { v, at: r?.at ?? null, full: r?.full ?? null, mark: r?.mark ?? null, stale: !!r?.stale };
  };
  // The kept list as it is now, or undefined where the changes since it was read cannot be told. Written
  // only where it moved.
  const patched = (name) => {
    const had = changes ? load(name) : null;
    if (had?.mark == null || now() - had.full >= FULL_MS) return undefined;
    const rows = changes.since(had.mark);
    if (!rows) return undefined;
    return rows.length || had.stale ? save(name, PATCH[name](had.v, rows), { full: had.full, mark: changes.mark() }) : had.v;
  };
  // Read in full. The mark is taken first, so a PR changed while the list is read still shows as changed.
  const whole = (name, read) => {
    const mark = changes?.mark() ?? null;
    return save(name, read(), { mark });
  };
  const kept = (name, read) => {
    const had = load(name);
    if (had && !had.stale && (had.at == null || now() - had.at < LIST_MS)) { fromFile.add(name); return had.v; }
    const v = patched(name);
    if (v === undefined) return whole(name, read);
    fromFile.add(name);
    return v;
  };
  // As GitHub has it now: patched on a change read this recent, never the one the pass began with, as a
  // worker, a person or the merge driver may have opened or merged a PR since.
  const live = (name, read) => once(`${name}:live`, () => {
    changes?.within(PROVEN_MS);
    const v = patched(name) ?? whole(name, read);
    cache.set(name, { v });
    fromFile.delete(name);
    return v;
  });
  const confirmed = (name, read) => (pick) => {
    const v = pick(once(name, () => kept(name, read)));
    return none(v) && fromFile.has(name) ? pick(live(name, read)) : v;
  };
  // The merged list reads anything but a list as empty; the open list throws, as it always has.
  const list = (args, what, opts, strict = true) => {
    const prs = JSON.parse(run(what, ['pr', 'list', '--repo', repo, ...args], opts) || '[]');
    if (Array.isArray(prs)) return prs;
    if (strict) throw new Error(`${what}: not a PR list`);
    return [];
  };
  // gh pages through PRs up to --limit, and a list that fills it may have left some out, so it is read
  // again at twice the limit until one comes back short.
  const openRead = (json) => {
    for (let limit = 500; ; limit *= 2) {
      const prs = list(['--state', 'open', '--limit', String(limit), '--json', json], 'gh pr list --state open', { maxBuffer: 256 << 20 });
      if (prs.length < limit) return prs;
      if (limit >= 64000) throw new Error(`gh pr list --state open: ${limit} or more open PRs, so the list may be cut short`);
    }
  };
  const open = () => {
    if (!openCache(path, { now: now() }).get('reviews-unread')) {
      let why;
      try { return { prs: openRead(`${OPEN_FIELDS},reviewRequests`).map((p) => ({ ...p, reviewRequests: p.reviewRequests ?? [] })), reviewsUnread: false }; } catch (e) { why = String(e?.message ?? e); }
      const prs = openRead(OPEN_FIELDS);
      if (UNREADABLE.test(why)) {
        const c = openCache(path, { now: now() });
        c.set('reviews-unread', true, { ttl: REVIEWS_UNREAD_MS });
        c.save();
      }
      return { prs, reviewsUnread: true };
    }
    return { prs: openRead(OPEN_FIELDS), reviewsUnread: true };
  };
  const newest = (state, fields, strict) => list(['--state', state, '--limit', String(MERGED_WINDOW), '--json', fields], `gh pr list --state ${state}`, { maxBuffer: 64 << 20 }, strict);
  const merged = () => newest('merged', MERGED_FIELDS, false);
  const openNow = () => { cache.delete('open:live'); return live('open', open); };
  const inState = (state) => {
    if (!changes) return undefined;
    if (state === 'open') return openNow().prs.map((p) => ({ ...p, state: 'OPEN', mergeCommit: null, mergedAt: null }));
    return live(`blocker-${state}`, () => newest(state, BLOCKER_FIELDS, true).filter((p) => p?.state === state.toUpperCase()));
  };
  const mergedNow = (base) => { cache.delete('blocker-merged:live'); return inState('merged')?.filter((p) => p.baseRefName === base); };
  const mergedFiles = (base, since, max) => {
    const rows = mergedNow(base)?.filter((p) => Date.parse(p.mergedAt) >= since.getTime());
    if (!rows) return undefined;
    const had = openCache(path, { now: now() }).get('merged-files') ?? {};
    if (rows.some((p) => !had[p.number])) {
      const got = list(['--state', 'merged', '--base', base, '--limit', String(max), '--json', 'number,files'], 'gh pr list --state merged with files', { maxBuffer: 64 << 20 });
      for (const p of got) had[p.number] = (p.files ?? []).map((f) => f.path);
      // One created before all of those is past the list's end, and stays so: it has no files to give.
      const oldest = Math.min(...got.map((p) => p.number));
      for (const p of rows) if (got.length && p.number < oldest) had[p.number] ??= [];
      const c = openCache(path, { now: now() });
      c.set('merged-files', Object.fromEntries(rows.filter((p) => had[p.number]).map((p) => [p.number, had[p.number]])), { ttl: FILES_MS });
      c.save();
    }
    return rows.filter((p) => had[p.number]).map((p) => ({ number: p.number, mergedAt: p.mergedAt, files: had[p.number] }));
  };
  const drop = () => {
    cache.clear();
    fromFile.clear();
    if (changes && path) {
      changes.again();
      const c = openCache(path, { now: now() });
      for (const name of Object.keys(PATCH)) { const r = c.get(readKey(name)); if (r) c.set(readKey(name), { ...r, stale: true }, { ttl: FULL_MS }); }
      c.save();
      return;
    }
    if (path) try { rmSync(path, { force: true }); } catch { /* a file left behind lapses with LIST_MS */ }
  };
  return {
    open: () => once('open', () => kept('open', open)),
    merged: () => once('merged', () => kept('merged', merged)),
    openNow,
    inState,
    mergedNow,
    mergedFiles,
    openConfirmed: confirmed('open', open),
    mergedConfirmed: confirmed('merged', merged),
    wrote: (cmd, args = []) => { if (cmd === 'gh' && args[0] === 'pr' && LIST_WRITES.includes(args[1])) drop(); },
    drop,
  };
}
