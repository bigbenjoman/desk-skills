// Which of the repo's PRs changed since an earlier read, and the PR reads kept on disk between passes on
// the strength of it. GitHub moves a PR's updated_at when it is opened, closed, merged, pushed to,
// edited, commented on or reviewed, so one REST read of the newest-updated PRs, sent with the ETag of
// its last answer (read-cache.mjs condGet: a 304, which GitHub does not count, while nothing changed),
// says for every kept read whether its PR is as it was. A PR's checks, mergeability and base tip move
// without it: those fields are never answered here for an open PR, and come from the supervisor tick
// (pr-read.mjs prTick).
//
// A read is kept with a mark, the newest updated_at at a change read made before it, and stands while no
// PR it speaks of was updated past that mark. Used by a pass the supervisor started, with the GitHub
// mirror's reads off (the mirror keeps its own copies): pass.mjs PR_CHANGES and KEPT.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { sameRepo } from '../desk-env.mjs';
import { condGet, openCache, repoCachePath } from '../read-cache.mjs';
import { FRESH_PR_FIELDS, prViewOf, prWritten, pushedBranch } from '../pr-reads.mjs';

// The newest-updated PRs one change read lists. More updated than this since a mark, and what changed
// is unknown: the read it was asked for is made again.
export const PAGE = 50;
// A mark is at least this old, so a PR updated within the same second as a change read, or whose
// updated_at GitHub is slow to show, still reads as changed next time.
export const SETTLE_MS = 60 * 1000;
// A read that would otherwise be made live (`proven`) is answered only on a change read this recent.
export const PROVEN_MS = 30 * 1000;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 60 * 1000;

const ROWS_JQ = `[.[] | {number, state, title, html_url, body, created_at, updated_at, merged_at, merge_commit_sha, user: {login: .user.login, type: .user.type},
  head: {ref: .head.ref, sha: .head.sha, repo: {full_name: .head.repo.full_name}}, base: {ref: .base.ref, repo: {full_name: .base.repo.full_name}},
  requested_reviewers: [.requested_reviewers[]? | {login, type}], requested_teams: [.requested_teams[]? | {name, slug}]}]`;
const ghRun = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: TIMEOUT_MS, killSignal: 'SIGKILL' });

// A REST PR as the change read gives it: `updated` in ms, `state` as gh pr view prints it.
const rowOf = (p) => ({ ...p, updated: Date.parse(p.updated_at), state: p.merged_at ? 'MERGED' : String(p.state).toUpperCase() });
const rowsOf = (body) => (Array.isArray(body) && body.every((p) => Number.isInteger(p?.number) && Number.isFinite(Date.parse(p?.updated_at))) ? body : null);

export const changesDir = (dir, repo) => repoCachePath(dir, 'pr-changes', repo);
// The change reads of `repo` and the reads kept on them, in its files under the cache directory `dir`:
// { changes, kept }, both null with no directory, and `through(args, read, opts)`: what `gh args` prints,
// from what is kept (`opts` as keptReads takes them) or else `read(args)`, which is then kept. `more` goes
// to prChanges and keptReads.
export function keptIn(dir, repo, more = {}) {
  const at = changesDir(dir, repo);
  const changes = at && prChanges({ repo, path: join(at, 'newest.json'), ...more });
  const kept = at && keptReads({ repo, path: join(at, 'reads.json'), changes, ...more });
  return { changes, kept, through(args, read, opts) {
    const had = kept?.before(args, opts);
    if (had !== undefined) return had;
    const out = read(args);
    kept?.after(args, out, opts);
    return out;
  } };
}

// How a script a pass started is told of that pass's kept reads (child-reads.mjs childEnv): { dir, written },
// or null for any other script. `keptByPass` is keptIn of `repo` on them, or null.
export const CHILD_ENV = 'DESK_PASS_READS';
export function readsOfPass(env = process.env) {
  try { const set = JSON.parse(env[CHILD_ENV] ?? 'null'); return set?.dir ? set : null; } catch { return null; /* not one a pass wrote */ }
}
export function keptByPass(repo, { env = process.env, ...more } = {}) {
  const set = readsOfPass(env);
  return set && keptIn(set.dir, repo, { ...more, written: set.written });
}

// The change reads of `repo` (owner/name), its ETag kept in `path`. One read serves a pass until
// `again()` (the pass wrote to GitHub) or `within(ms)` finds it older than that.
//   mark()       -> what to keep a read under, taken before the read is made; null where unread
//   since(mark)  -> the PRs updated past `mark`, newest first; null where that cannot be told
export function prChanges({ repo, path, run = ghRun, now = () => Date.now() }) {
  let seen = null;
  const page = () => {
    if (seen) return seen;
    const at = now(), cache = openCache(path, { now: at });
    const rows = condGet(`repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${PAGE}`, rowsOf, cache, run, ROWS_JQ);
    cache.save();
    seen = { at, rows: rows?.map(rowOf) ?? null };
    return seen;
  };
  return {
    mark() {
      const { at, rows } = page();
      return rows ? Math.min(at - SETTLE_MS, Math.max(0, ...rows.map((r) => r.updated))) : null;
    },
    since(mark) {
      const { rows } = page();
      if (!rows || !Number.isFinite(mark)) return null;
      if (rows.length >= PAGE && rows.every((r) => r.updated > mark)) return null;
      return rows.filter((r) => r.updated > mark);
    },
    within(ms) { if (seen && now() - seen.at > ms) seen = null; },
    again() { seen = null; },
  };
}

// The fields that move only with updated_at.
const STILL = new Set(['number', 'title', 'url', 'state', 'isDraft', 'createdAt', 'mergedAt', 'mergeCommit', 'headRefOid', 'headRefName', 'baseRefName', 'author',
  'isCrossRepository', 'commits', 'reviews']);
// Of those, the ones a push to the PR's branch moves.
const PUSHED = ['headRefOid', 'commits'];

// What `gh args` asks of `repo`, where a kept answer can stand for it: a `gh pr view` of one PR, or a
// `gh pr list --head <branch>` of fields that move only with updated_at. Null for any other command. A
// body or comments only where the caller takes them on a recent change read (`proven`).
function askOf(repo, args, proven) {
  const here = (r) => sameRepo(r, repo);
  const still = (fields) => fields.every((f) => STILL.has(f) || (proven && FRESH_PR_FIELDS.has(f)));
  const v = prViewOf(args);
  if (v) {
    const [r, n] = v.key.split('#');
    if (!here(r) || (v.jq && v.jq !== 'state') || (!proven && v.fields.some((f) => FRESH_PR_FIELDS.has(f)))) return null;
    return { key: `view:${n}`, pr: Number(n), fields: v.fields, jq: v.jq, still: still(v.fields) };
  }
  if (args?.[0] !== 'pr' || args[1] !== 'list' || args.includes('--search')) return null;
  const at = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const branch = at('--head'), fields = String(at('--json') ?? '').split(',');
  return here(at('--repo')) && branch && still(fields) ? { key: `list:${args.join(' ')}`, branch, fields, still: true } : null;
}

// The PR reads kept in `path` between passes, each answered while `changes` shows its PR (or, for a
// branch's list, every PR from that branch) unchanged since it was made. A merged PR's stand for good.
//   before(args, { proven }) -> what the read prints, or undefined: then it is run, and `after` keeps it
//   after(args, out, { proven })
//   wrote(cmd, args)         the pass wrote to GitHub: what that may have changed is read live from here
//   pushed(branch)           the same for a push made outside the pass's runner; null: any branch
//   written()                those writes so far, as a script the pass starts takes them (`written`, child-reads.mjs)
// `branchOf(n)` is the branch PR `n` is from, null where unknown: a push of another leaves its head as read.
export function keptReads({ repo, path, changes, branchOf = () => null, written = null, now = () => Date.now() }) {
  let cache = null, pending = null;
  const open = () => openCache(path, { now: now(), ttl: KEEP_MS });
  const disk = () => (cache ??= open());
  // Opened again for each write: a script the pass started may have kept reads of its own meanwhile.
  const keep = (key, value) => {
    cache = open();
    cache.set(key, value, { ttl: KEEP_MS });
    cache.save();
  };
  const own = { all: !!written?.all, prs: new Set(written?.prs), branches: new Set(written?.branches) };
  const mayHavePushed = (n) => { const branch = branchOf(n); return branch == null || own.branches.has(branch); };
  const blind = (a) => own.all || (a.pr != null
    ? own.prs.has(a.pr) || (own.branches.size > 0 && a.fields.some((f) => PUSHED.includes(f)) && mayHavePushed(a.pr))
    : own.prs.size > 0 || own.branches.has(a.branch));
  // A read that still stands is kept under the newest mark, so PRs changing one after another never add up
  // to more than one change read lists.
  const standsOn = (a, had) => {
    const mark = changes.mark();
    if (!(mark > had.mark)) return;
    keep(a.key, { ...had, mark });
  };
  const holds = (a, had) => a.fields.every((f) => f in (had?.v ?? {}));
  const unchanged = (a, had) => {
    const rows = changes.since(had.mark);
    return !!rows && !rows.some((r) => (a.pr != null ? r.number === a.pr : r.head?.ref === a.branch));
  };
  const said = (a, had) => (a.pr == null ? had.out : a.jq ? had.v[a.jq] : JSON.stringify(Object.fromEntries(a.fields.map((f) => [f, had.v[f]]))));
  const final = (a, had) => a.pr != null && had?.v?.state === 'MERGED' && !a.fields.some((f) => FRESH_PR_FIELDS.has(f));
  const pushed = (branch) => { if (branch) own.branches.add(branch); else own.all = true; changes.again(); };
  return {
    before(args, { proven = false } = {}) {
      pending = null;
      const a = askOf(repo, args, proven);
      if (!a) return undefined;
      const had = disk().get(a.key);
      if (final(a, had) && holds(a, had)) return said(a, had);
      if (blind(a)) return undefined;
      if (proven) changes.within(PROVEN_MS);
      const stands = !!had && a.still && unchanged(a, had);
      if (stands && (a.pr == null || holds(a, had))) { standsOn(a, had); return said(a, had); }
      pending = { key: a.key, mark: a.still ? changes.mark() : null, had: stands || had?.v?.state === 'MERGED' ? had : null };
      return undefined;
    },
    after(args, out, { proven = false } = {}) {
      const p = pending;
      pending = null;
      const a = p && askOf(repo, args, proven);
      if (!a || a.key !== p.key) return;
      if (a.pr == null) {
        if (p.mark == null) return;
        keep(a.key, { mark: p.mark, out });
      } else {
        let v = null;
        try { v = a.jq ? { [a.jq]: out } : JSON.parse(out); } catch { return; }
        if (!v || typeof v !== 'object' || !a.fields.every((f) => f in v)) return;
        // Fields that move without updated_at are kept only once the PR has merged.
        if (v.state !== 'MERGED' && (!a.still || p.mark == null)) return;
        // A read of more fields of an unchanged PR joins the ones kept, under the older mark. Not where it
        // has merged since they were kept: they would then stand for good, its null mergedAt among them.
        const had = v.state === 'MERGED' && p.had?.v.state !== 'MERGED' ? null : p.had;
        keep(a.key, { mark: had?.mark ?? p.mark, v: { ...had?.v, ...v } });
      }
    },
    written: () => ({ all: own.all, prs: [...own.prs], branches: [...own.branches] }),
    wrote(cmd, args) {
      if (cmd === 'git') { pushed(pushedBranch(args)); return; }
      // Runs, workflows, issues and labels are not a PR's own fields.
      if (['run', 'workflow', 'issue', 'label', 'variable'].includes(args[0])) return;
      if (args[0] === 'pr' && args[1] === 'create' && args.includes('--head')) { pushed(args[args.indexOf('--head') + 1]); return; }
      const n = prWritten(args);
      if (n != null) own.prs.add(n); else own.all = true;
      changes.again();
    },
    pushed,
  };
}
