// The repo's two PR lists the pass shares (pass.mjs openPrList and mergedPrList), kept on disk for
// LIST_MS so that every batch's pass in that time takes them from one read. Each list is a `gh pr list`,
// a GraphQL call, and a pass that read both each supervisor tick made most of the repo's `pr list` calls
// (DS-1658). Their readers can wait LIST_MS for a PR opened, closed or merged elsewhere: the ticketless
// step, the tracker Done step's other PRs on a key, a cloud ticket's PR and the reconcile step's adopt and
// close each act on a PR only after a read of that PR. The pass's own `gh pr create`, `close` and `reopen`
// drop the file (`wrote`), so its next read of the lists is live.
//
// The file, <cache dir>/pr-lists/<owner>__<name>.json, is read-cache.mjs's: `open` and `merged` each a
// list kept for LIST_MS, and `reviews-unread` for REVIEWS_UNREAD_MS once a read with the open PRs'
// review requests has failed while one without them did not (DS-1235): until then the list is read without
// them, so a repo whose token cannot read a team reviewer spends one call a read, not two.
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { openCache } from '../read-cache.mjs';
import { MERGED_WINDOW } from '../desk-q-eta.mjs';

export const LIST_MS = 20 * 60 * 1000;
export const REVIEWS_UNREAD_MS = 6 * 60 * 60 * 1000;
export const OPEN_FIELDS = 'number,title,url,headRefName,headRefOid,baseRefName,body,createdAt,author,isCrossRepository';
export const MERGED_FIELDS = 'number,title,headRefName,mergedAt,url,createdAt';
// The gh PR writes that change which PRs are open or merged.
const LIST_WRITES = ['create', 'close', 'reopen', 'merge'];

export const listsPath = (dir, repo) => (dir && /^[^/\s]+\/[^/\s]+$/.test(repo ?? '') ? join(dir, 'pr-lists', `${repo.replace('/', '__')}.json`) : null);

// The lists of `repo` (owner/name). `run(what, args, opts)` is gh: its output, or a throw naming `what`.
// `path` null keeps nothing on disk. Each list is read at most once a pass: a failed read throws again on
// a later call with no second read, as pass.mjs's memo did.
//   -> { open() -> { prs, reviewsUnread }, merged() -> [pr], wrote(cmd, args), drop() }
export function prLists({ repo, path, run, now = () => Date.now() }) {
  const memo = new Map();
  const once = (name, read) => {
    if (!memo.has(name)) {
      try { memo.set(name, { v: kept(name, read) }); } catch (e) { memo.set(name, { e }); }
    }
    const m = memo.get(name);
    if (m.e) throw m.e;
    return m.v;
  };
  const kept = (name, read) => {
    const had = openCache(path, { now: now() }).get(name);
    if (had !== undefined) return had;
    const v = read();
    // Opened again: the read may have written `reviews-unread` meanwhile.
    const c = openCache(path, { now: now() });
    c.set(name, v, { ttl: LIST_MS });
    c.save();
    return v;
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
      try { return { prs: openRead(`${OPEN_FIELDS},reviewRequests`).map((p) => ({ ...p, reviewRequests: p.reviewRequests ?? [] })), reviewsUnread: false }; } catch { /* read again without them */ }
      const prs = openRead(OPEN_FIELDS);
      const c = openCache(path, { now: now() });
      c.set('reviews-unread', true, { ttl: REVIEWS_UNREAD_MS });
      c.save();
      return { prs, reviewsUnread: true };
    }
    return { prs: openRead(OPEN_FIELDS), reviewsUnread: true };
  };
  const drop = () => {
    memo.clear();
    if (path) try { rmSync(path, { force: true }); } catch { /* a file left behind lapses with LIST_MS */ }
  };
  return {
    open: () => once('open', open),
    merged: () => once('merged', () => list(['--state', 'merged', '--limit', String(MERGED_WINDOW), '--json', MERGED_FIELDS], 'gh pr list --state merged', { maxBuffer: 64 << 20 }, false)),
    wrote: (cmd, args = []) => { if (cmd === 'gh' && args[0] === 'pr' && LIST_WRITES.includes(args[1])) drop(); },
    drop,
  };
}
