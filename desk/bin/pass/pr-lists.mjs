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
// The file, <cache dir>/pr-lists/<owner>__<name>.json, is read-cache.mjs's: `open` and `merged` each a
// list kept for LIST_MS, and `reviews-unread` for REVIEWS_UNREAD_MS once a read with the open PRs'
// review requests was refused for want of access while one without them was not (DS-1235): until then
// the list is read without them, so a repo whose token cannot read a team reviewer spends one call a
// read, not two. Any other failure of that read (a 5xx, a timeout) leaves them out of that read alone.
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { openCache } from '../read-cache.mjs';
import { memo } from '../base-reads.mjs';
import { MERGED_WINDOW } from '../desk-q-eta.mjs';

export const LIST_MS = 20 * 60 * 1000;
export const REVIEWS_UNREAD_MS = 6 * 60 * 60 * 1000;
export const OPEN_FIELDS = 'number,title,url,headRefName,headRefOid,baseRefName,body,createdAt,author,isCrossRepository';
export const MERGED_FIELDS = 'number,title,headRefName,mergedAt,url,createdAt';
// The gh PR writes that change which PRs are open or merged.
const LIST_WRITES = ['create', 'close', 'reopen', 'merge'];
// What gh says when the token may not read a field (a team reviewer's request), as against a failed call.
const UNREADABLE = /not accessible|required scopes|read:org|INSUFFICIENT_SCOPES|FORBIDDEN|HTTP 403/i;

export const listsPath = (dir, repo) => (dir && /^[^/\s]+\/[^/\s]+$/.test(repo ?? '') ? join(dir, 'pr-lists', `${repo.replace('/', '__')}.json`) : null);

const none = (v) => v == null || (Array.isArray(v) && v.length === 0);

// The number of the open PR from `branch` (not from a fork) in `lists` (prLists), as `gh pr list --head
// <branch> --state open -q '.[0].number'` prints it, or '' with none: from the kept open list, and read
// live where that finds none (openConfirmed), so a PR opened since the kept read is still found.
export function branchPrOf(lists, branch) {
  const n = lists.openConfirmed((l) => l.prs.find((p) => p?.headRefName === branch && !p?.isCrossRepository && /^\d+$/.test(String(p?.number ?? '')))?.number ?? null);
  return n == null ? '' : String(n);
}

// The lists of `repo` (owner/name). `run(what, args, opts)` is gh: its output, or a throw naming `what`.
// `path` null keeps nothing on disk. Each list is read at most once a pass (base-reads.mjs memo): a failed
// read throws again on a later call with no second read. `confirmed(pick)` is `pick` of the list, and
// where that is empty and the list came from the file, `pick` of one live read of it, kept for the pass.
//   -> { open() -> { prs, reviewsUnread }, merged() -> [pr], openConfirmed(pick), mergedConfirmed(pick),
//        wrote(cmd, args), drop() }
export function prLists({ repo, path, run, now = () => Date.now() }) {
  const cache = new Map();
  const once = memo(cache);
  // The lists this pass took from the file, which a confirmed read may read again live.
  const fromFile = new Set();
  const save = (name, v) => {
    // Opened again: the read may have written `reviews-unread` meanwhile.
    const c = openCache(path, { now: now() });
    c.set(name, v, { ttl: LIST_MS });
    c.save();
    return v;
  };
  const kept = (name, read) => {
    const had = openCache(path, { now: now() }).get(name);
    if (had !== undefined) { fromFile.add(name); return had; }
    return save(name, read());
  };
  const live = (name, read) => once(`${name}:live`, () => {
    const v = save(name, read());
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
  const merged = () => list(['--state', 'merged', '--limit', String(MERGED_WINDOW), '--json', MERGED_FIELDS], 'gh pr list --state merged', { maxBuffer: 64 << 20 }, false);
  const drop = () => {
    cache.clear();
    fromFile.clear();
    if (path) try { rmSync(path, { force: true }); } catch { /* a file left behind lapses with LIST_MS */ }
  };
  return {
    open: () => once('open', () => kept('open', open)),
    merged: () => once('merged', () => kept('merged', merged)),
    openConfirmed: confirmed('open', open),
    mergedConfirmed: confirmed('merged', merged),
    wrote: (cmd, args = []) => { if (cmd === 'gh' && args[0] === 'pr' && LIST_WRITES.includes(args[1])) drop(); },
    drop,
  };
}
