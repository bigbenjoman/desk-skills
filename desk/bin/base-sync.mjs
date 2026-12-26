// A batch base's own worktree, and the sync that keeps it current with the default branch.
//
// A batch base (queue.mjs set-batch base=<branch>) drifts from the default branch for as long as the
// batch runs. pass.mjs keeps one worktree for it under the worktrees directory, a plain
// `git worktree add` with §4 Env files copied in, so the repo's pre-push hook finds them (no database:
// setup-worktree.sh makes one only for a ticket), and, before any pass that spawns and on any pass that finds the base behind,
// merges the default branch into the base there and pushes it, so new workers start on a current tree
// and a park waiting on the base containing the default branch clears.
//
// The sync is a merge commit, never a rebase: running workers branched from the base, and a rewritten
// base would strand them. It is all or nothing: a conflict is aborted and a refused push is rolled
// back, so the worktree is never left holding a merge origin does not have. A feature-mode batch's
// promotion PR needs the base to hold a commit the default branch lacks, which openingCommit pushes.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseFixKey, runBin, commandPrefix, configValues, isNone, parseCommandItem } from './desk-env.mjs';
import { rewriteEnvFiles } from './env-rewrite.mjs';
import { runItem } from './baseline.mjs';
import { execGit } from './remote-git.mjs';
import { hookEnvFailure, refusalLine } from './push-retry.mjs';
import { globToRegExp } from './gate.mjs';
import { quarantined } from './base-quarantine.mjs';

// git in `cwd`, held to the shared remote bound (remote-git.mjs). `hookless` runs no hook whatever the
// checkout's config says, and `env` replaces the pass's environment for the call.
export const git = (cwd, args, { hookless = false, env } = {}) => {
  const a = ['-C', cwd, ...(hookless ? ['-c', 'core.hooksPath=/dev/null'] : []), ...args];
  try { return { ok: true, out: execGit('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) }).trim() }; }
  catch (e) { return { ok: false, out: `${e.stdout ?? ''}${e.stderr ?? ''}`.trim() || e.message, ...(e.stopped ? { stopped: true } : {}) }; }
};
const firstLine = (s) => String(s).split('\n').map((l) => l.trim()).find(Boolean) ?? '';

export const baseWorktreePath = (worktreesDir, base) => join(worktreesDir, baseFixKey(base));

const rowItems = (id) => {
  let v = null;
  try { v = configValues(id); } catch { /* no config: the row reads as unset */ }
  return v && !isNone(v[0]) ? v : [];
};
// §4 Env files the base worktree lacks, copied from the primary checkout by copy-env.sh --base, so a
// pre-push hook that reads one finds it. The base has no database of its own, so every §4 Database URL
// variable in them is blanked by the worker database rule (env-rewrite.mjs); a copy whose blanking
// does not read back is removed. -> { copied: [rel], missing: [rel] }
export function seedEnvFiles({ main, path }) {
  // A path outside the worktree is never read, removed or rewritten here; copy-env.sh refuses it too.
  const files = rowItems('env-files');
  const outside = files.filter((rel) => isAbsolute(rel) || rel.split(/[/\\]/).includes('..'));
  const lacking = files.filter((rel) => !outside.includes(rel) && !existsSync(join(path, rel)));
  // Every sync, whatever the row says or lacks: --base also takes the keys out of the env files already
  // there, since a copy made before keys were left out still holds them.
  try {
    execFileSync('bash', [join(dirname(fileURLToPath(import.meta.url)), 'copy-env.sh'), '--base'],
      { cwd: path, env: { ...process.env, DESK_ENV_FROM: main }, stdio: 'ignore' });
  } catch { /* a file it could not copy is missing below */ }
  if (!lacking.length) return { copied: [], missing: outside };
  const vars = rowItems('db-url-var');
  const copied = [], missing = [...outside];
  for (const rel of lacking) {
    const there = existsSync(join(path, rel)) && rewriteEnvFiles({ mode: 'blank', wt: path, vars, files: [rel], log: () => {}, error: () => {} }).bad === 0;
    if (!there) rmSync(join(path, rel), { force: true });
    (there ? copied : missing).push(rel);
  }
  return { copied, missing };
}

// The base worktree is made on a detached HEAD at origin's base, never on the branch: every sync and
// push goes through origin/<base> and HEAD:refs/heads/<base>, and a branch can be checked out in one
// worktree only, so the primary checkout or another worktree holding <base> would otherwise leave
// nowhere to sync it. Neither of those is ever touched. One made on the branch by an earlier pass is
// still reused: it is known by its path. Either way it gets the env files it lacks, and the keys are
// taken out of those it has (seedEnvFiles).
// While the repository's git stop is set (base-quarantine.mjs), nothing is made or reused, and no git runs.
// -> { ok: true, path, made, env: { copied, missing } } | { ok: false, path, why, stopped? }
export function ensureBaseWorktree({ main, worktrees, base, state = null }) {
  const stop = quarantined(state);
  if (stop) return { ok: false, path: baseWorktreePath(worktrees, base), why: stop, stopped: true };
  const r = baseWorktree({ main, worktrees, base });
  if (r.ok) return { ...r, env: seedEnvFiles({ main, path: r.path }) };
  // A stop set after the check above reaches the git calls it makes as execGit's refusal: still `stopped`.
  return r.stopped || quarantined(state) ? { ...r, stopped: true } : r;
}
// A reused base worktree's `.git` is to be the pointer file `git worktree add` wrote: naming a gitdir in
// this repository's `<common>/worktrees/`, whose `commondir` names that common directory. A format or
// codegen command can repoint it (base-format.mjs), and where that could not be put back, every git call
// there (the sync's fetch, with the pass's environment) would run a repository the command made. Read from
// the files alone, no git call in `path`. -> null, or { why, stopped? } for what is wrong (`stopped` where
// the git stop refused the one git call it makes, in `main`)
function ownPointer(main, path, real) {
  const c = git(main, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!c.ok || !c.out) return { why: `could not read where the repository of ${main} is`, stopped: c.stopped };
  const common = real(resolve(main, c.out));
  const wrong = pointerWrong(path, common, real);
  return wrong ? { why: wrong } : null;
}
function pointerWrong(path, common, real) {
  const p = join(path, '.git');
  try {
    if (!lstatSync(p).isFile()) return `${p} is not the pointer file git writes for a worktree`;
    const named = /^gitdir: (.+)$/m.exec(readFileSync(p, 'utf8'))?.[1]?.trim();
    const admin = named ? real(resolve(path, named)) : null;
    if (!admin || dirname(admin) !== real(join(common, 'worktrees'))) return `${p} names ${named ?? 'no gitdir'}, not a worktree of ${common}`;
    const cd = readFileSync(join(admin, 'commondir'), 'utf8').trim();
    if (real(resolve(admin, cd)) !== common) return `${join(admin, 'commondir')} names ${cd}, not ${common}`;
  } catch (e) { return `could not read ${p}: ${e.message}`; }
  return null;
}
function baseWorktree({ main, worktrees, base }) {
  const path = baseWorktreePath(worktrees, base);
  const list = git(main, ['worktree', 'list', '--porcelain']);
  if (!list.ok) return { ok: false, path, why: `could not list worktrees: ${firstLine(list.out)}`, stopped: list.stopped };
  // git lists the real path (/private/var on macOS for a /var path), so compare real paths.
  const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
  const mine = list.out.split('\n\n').map((b) => ({
    dir: /^worktree (.+)$/m.exec(b)?.[1],
    branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1],
    detached: /^detached$/m.test(b),
  })).find((w) => w.dir && real(w.dir) === real(path));
  if (mine && (mine.detached || mine.branch === base)) {
    const bad = ownPointer(main, path, real);
    return bad ? { ok: false, path, why: `${bad.why}, so desk runs no git there: move ${path} aside so the base worktree can be made again`, stopped: bad.stopped } : { ok: true, path, made: false };
  }
  if (mine) return { ok: false, path, why: `${path} has ${mine.branch ?? 'another branch'} checked out, not ${base}: move it aside so the base worktree can be made` };
  if (existsSync(path)) return { ok: false, path, why: `${path} exists but is not a worktree of ${main}: move it aside so the base worktree can be made` };
  const fetched = git(main, ['fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (!fetched.ok) return { ok: false, path, why: `could not fetch ${base} from origin: ${firstLine(fetched.out)}`, stopped: fetched.stopped };
  const add = git(main, ['worktree', 'add', '-q', '--detach', path, `origin/${base}`]);
  if (!add.ok) return { ok: false, path, why: `git worktree add for ${base} failed: ${firstLine(add.out)}`, stopped: add.stopped };
  return { ok: true, path, made: true };
}

// A plain `[rejected]` is git refusing a non-fast-forward; a hook or branch protection says
// `[remote rejected]`, which a retry cannot fix.
export const nonFastForward = (out) => /non-fast-forward|fetch first|\[rejected\]/i.test(out);

// Merges origin/<branch> into <base> in the base worktree and pushes. `push` is false when the
// permission row does not allow it, and `dry` only probes: neither changes anything.
//   -> { ok: true, merged: <commits that came in>, pushed, retried }
//    | { ok: false, reason: 'conflict', files, merged } | { ok: false, reason: 'push', why }
//    | { ok: false, reason: 'permission', merged } | { ok: false, reason: 'error', why }
//    | { ok: false, reason: 'slot', why, merged }
// Bring the base worktree to origin's base, with origin's <branch> fetched beside it: a reason it could
// not, or null. Anything of its own the worktree holds is not this script's to push. `fetched`: the
// caller has just fetched both.
// With no <branch>, only the base is fetched; `opts` are git's (hookless, env). Forced (`+`), as git's
// default refspec is: a base origin reset (a promoted feature's, put back at the default branch) would
// otherwise refuse the fetch as a non-fast-forward, and the tracking refs only ever mirror origin.
const fetchBoth = (path, base, branch, opts) => git(path, ['fetch', '-q', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`, ...(branch ? [`+refs/heads/${branch}:refs/remotes/origin/${branch}`] : [])], opts);
const fetchFailed = (base, branch, f) => `could not fetch ${branch ? `${base} and ${branch}` : base} from origin: ${firstLine(f.out)}`;
export const catchUp = (path, base, branch, opts = {}) => catchUpWith(path, base, branch, opts).why;
// Its reason where the base worktree has uncommitted changes, as unblock-generated.mjs reads it on the queue.
export const BASE_DIRTY = /^the base worktree .+ has uncommitted changes: /;
// catchUp, and what a merged promotion let it set aside: { why, promoted? }. `promoted` (opts) is a
// function giving the newest PR from <base> into <branch> that has merged: { pr, mergedAt, head }, null with
// none, or { error } unread. It is asked only when the worktree holds commits origin's base does not.
function catchUpWith(path, base, branch, { fetched = false, promoted = null, dry = false, ...opts } = {}) {
  const f = fetched ? { ok: true } : fetchBoth(path, base, branch, opts);
  if (!f.ok) return { why: fetchFailed(base, branch, f) };
  const dirty = git(path, ['status', '--porcelain'], opts);
  if (!dirty.ok || dirty.out) return { why: `the base worktree ${path} has uncommitted changes: commit or discard them there` };
  const ahead = git(path, ['rev-list', '--count', `origin/${base}..HEAD`], opts);
  let set = null;
  if (ahead.out !== '0') {
    const held = `the base worktree ${path} holds ${ahead.out} commit(s) origin's ${base} does not: push or drop them there`;
    const p = promoted ? promotedWork(path, base, branch, promoted, { dry, opts }) : {};
    if (!p.saved) return { why: `${held}${p.note ?? ''}` };
    if (p.saved.dry) return { why: null, promoted: p.saved };
    set = p.saved;
  }
  const ff = git(path, ['merge', '-q', '--ff-only', `origin/${base}`], opts);
  return { why: ff.ok ? null : `could not fast-forward ${path} to origin/${base}: ${firstLine(ff.out)}`, ...(set ? { promoted: set } : {}) };
}

// The commits the base worktree holds beyond origin's base, set aside when a merged PR from <base> into
// <branch> already carries them: a feature promoted by a squash or rebase merge, then origin's base reset
// to <branch>, leaves the worktree holding the history the merge folded in. They are carried when that
// merge is newer than every one of them (by commit time, merge commits included) and each is in the PR's
// head; any newer, or not in that head (never pushed), is work no PR carries, which stays the person's.
// Saved on a ref, then the worktree is put at origin's base. `promoted()` gives { pr, mergedAt, head }.
//   -> { saved: { ref, sha, count, pr, merged_at, dry? } } | { note } for the person's line
function promotedWork(path, base, branch, promoted, { dry, opts }) {
  const log = git(path, ['log', '--format=%H %ct %s', `origin/${base}..HEAD`], opts);
  if (!log.ok) return { note: '' };
  const commits = log.out.split('\n').filter(Boolean).map((l) => {
    const [sha, t, ...s] = l.split(' ');
    return { sha, t: Number(t), subject: s.join(' ') };
  });
  const named = (cs) => `${cs.slice(0, 5).map((c) => `${c.sha.slice(0, 12)} ${c.subject}`).join('; ')}${cs.length > 5 ? `; and ${cs.length - 5} more` : ''}`;
  let m;
  try { m = promoted(); } catch (e) { m = { error: firstLine(e?.message ?? e) }; }
  if (m?.error) return { note: `; whether a merged PR from ${base} into ${branch} carries them could not be read (${m.error})` };
  const at = Date.parse(m?.mergedAt ?? '');
  if (m?.pr == null || !Number.isFinite(at)) return { note: `; no merged PR from ${base} into ${branch} carries them: ${named(commits)}` };
  const newer = commits.filter((c) => !Number.isFinite(c.t) || c.t * 1000 > at);
  if (newer.length) return { note: `; PR #${m.pr} merged ${base} into ${branch} at ${m.mergedAt}, and ${newer.length} of them are newer than that merge: ${named(newer)}` };
  const merged = `; PR #${m.pr} merged ${base} into ${branch} at ${m.mergedAt}`;
  const head = /^[0-9a-f]{40,64}$/.test(m.head ?? '') && git(path, ['cat-file', '-e', `${m.head}^{commit}`], opts).ok ? m.head : null;
  if (!head) return { note: `${merged}, but its head ${m.head ? String(m.head).slice(0, 12) : '(unread)'} is not in the worktree, so whether it carries them cannot be told: ${named(commits)}` };
  const outside = git(path, ['rev-list', `origin/${base}..HEAD`, `^${head}`], opts);
  if (!outside.ok) return { note: `${merged}, but which of them its head ${head.slice(0, 12)} holds could not be read: ${firstLine(outside.out)}` };
  const notIn = new Set(outside.out.split('\n').filter(Boolean));
  const unpushed = commits.filter((c) => notIn.has(c.sha));
  if (unpushed.length) return { note: `${merged}, and ${unpushed.length} of them are not in its head ${head.slice(0, 12)}: ${named(unpushed)}` };
  const sha = git(path, ['rev-parse', 'HEAD'], opts).out;
  const ref = `refs/desk/base-backup/${baseFixKey(base)}/${sha.slice(0, 12)}`;
  const saved = { ref, sha, count: commits.length, pr: m.pr, merged_at: m.mergedAt };
  if (dry) return { saved: { ...saved, dry: true } };
  const u = git(path, ['update-ref', ref, sha], opts);
  if (!u.ok) return { note: `; PR #${m.pr} merged into ${branch} at ${m.mergedAt} carries them, but they could not be saved on ${ref}: ${firstLine(u.out)}` };
  const r = git(path, ['reset', '-q', '--hard', `origin/${base}`], opts);
  if (!r.ok) return { note: `; PR #${m.pr} merged into ${branch} at ${m.mergedAt} carries them, and they are saved on ${ref}, but the worktree could not be moved to origin/${base}: ${firstLine(r.out)}` };
  return { saved };
}

// A base origin no longer has: GitHub's delete-branch-on-merge removes it once a promotion PR from it
// merges into <branch>. Asked only once fetching it has failed. -> null while origin has it (or
// cannot be asked: the fetch's failure stands), else
// { last, at, merged } with origin's <branch> fetched: <last> the base's last known head (origin's base
// as last fetched, else the worktree's HEAD), <at> origin's <branch> head, and <merged> whether
// everything the base worktree knows of is in <branch>, so recreating the base at <at> loses nothing.
// | { error } when <branch> could not be fetched.
function goneFromOrigin(path, base, branch) {
  const ls = git(path, ['ls-remote', '--heads', 'origin', `refs/heads/${base}`]);
  if (!ls.ok || ls.out) return null;
  const f = git(path, ['fetch', '-q', 'origin', `refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  if (!f.ok) return { error: `${base} is missing on origin, and ${branch} could not be fetched to see whether it was merged: ${firstLine(f.out)}` };
  const known = git(path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${base}^{commit}`]);
  const head = git(path, ['rev-parse', 'HEAD']).out;
  const last = known.ok && known.out ? known.out : head;
  const at = git(path, ['rev-parse', `origin/${branch}`]).out;
  // Both must be in <branch>: a worktree HEAD beyond origin's base holds work no one pushed.
  const unmerged = [last, head].find((sha) => !git(path, ['merge-base', '--is-ancestor', sha, `origin/${branch}`]).ok) ?? null;
  return { last: unmerged ?? last, at, merged: !unmerged };
}

const CHECK_TIMEOUT_MS = 300_000;
// The end of a check's output, short enough to quote in a report line or keep on the queue.
export const checkQuote = (out) => String(out ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-10).join('\n').slice(-800);

// §4 Merged-tree check as a function of a worktree: null while it passes, else { command, output }.
// null with the row unset or `none`.
export function mergedTreeCheck() {
  const row = configValues('merged-tree-check-cmd');
  if (!row || isNone(row)) return null;
  const items = row.map(parseCommandItem);
  const prefix = commandPrefix();
  // `stopped`: it timed out or never started, so the failure says nothing about the tree.
  const check = (root) => {
    for (const { dir, cmd } of items) {
      const r = runItem({ bin: runBin(), root, dir, cmd, lock: 'nolock', prefix, timeout: CHECK_TIMEOUT_MS });
      if (r.code !== 0 || r.stopped) {
        return { command: dir === '.' ? cmd : `${dir}: ${cmd}`, output: r.stopped ? `it did not finish in ${CHECK_TIMEOUT_MS / 1000}s` : checkQuote(r.out) || `it exited ${r.code} and printed nothing`, ...(r.stopped ? { stopped: true } : {}) };
      }
    }
    return null;
  };
  check.row = row.join('\n');
  return check;
}

// §4 Merged-tree check on PR <pr> as it would land: its <head> merged into origin's <base>, in a
// detached checkout at <dir> that is removed after. GitHub reports no conflict or BEHIND for two PRs
// that each add the next migration where the base need not be up to date, so only this sees it.
// A result is kept in <cache> per head, base commit and §4 row, so a held PR is not checked every loop
// and a changed row checks it again. A check that timed out or never started is an error, never kept.
//   -> { result: 'none' } | { result: 'pass' | 'fail', base_sha, check? } | { result: 'error', why }
export function prTreeCheck({ repo, cache, dir, base, pr, head, check = mergedTreeCheck() }) {
  if (!check) return { result: 'none' };
  const fetched = fetchBaseAndHead({ repo, base, pr, head });
  if (fetched) return fetched;
  const baseSha = git(repo, ['rev-parse', `origin/${base}`]).out;
  const row = createHash('sha1').update(String(check.row ?? '')).digest('hex').slice(0, 12);
  const kept = join(cache, `tree-${pr}-${head}-${baseSha}-${row}.json`);
  try { return JSON.parse(readFileSync(kept, 'utf8')); } catch { /* not checked at these commits yet */ }
  const drop = throwawayCheckout(repo, dir, baseSha);
  if (drop.why) return { result: 'error', why: `no checkout of ${base} could be made at ${dir}: ${drop.why}` };
  let r;
  const m = git(dir, ['-c', 'user.name=desk', '-c', 'user.email=desk@localhost', 'merge', '-q', '--no-ff', '--no-edit', head]);
  if (!m.ok) r = { result: 'error', why: `merging its head into ${base} at ${baseSha.slice(0, 9)} fails here: ${firstLine(m.out)}` };
  else {
    const failed = check(dir);
    if (failed?.stopped) r = { result: 'error', why: `\`${failed.command}\` ${failed.output}` };
    else r = failed ? { result: 'fail', base_sha: baseSha, check: failed } : { result: 'pass', base_sha: baseSha };
  }
  drop();
  if (r.result !== 'error') { try { writeFileSync(kept, JSON.stringify(r)); } catch { /* checked again next time */ } }
  return r;
}

// A detached checkout of <sha> at <dir>, made afresh: the function that removes it, or { why } where it
// could not be made.
function throwawayCheckout(repo, dir, sha) {
  const drop = () => { git(repo, ['worktree', 'remove', '--force', dir]); rmSync(dir, { recursive: true, force: true }); git(repo, ['worktree', 'prune']); };
  drop();
  const add = git(repo, ['worktree', 'add', '-q', '--detach', dir, sha]);
  return add.ok ? drop : { why: firstLine(add.out) };
}

// Fetches origin's <base>, and PR <pr>'s <head> where this clone lacks it: null, or the error result.
function fetchBaseAndHead({ repo, base, pr, head }) {
  const f = git(repo, ['fetch', '-q', 'origin', `refs/heads/${base}:refs/remotes/origin/${base}`]);
  if (!f.ok) return { result: 'error', why: `could not fetch ${base} from origin: ${firstLine(f.out)}` };
  if (!git(repo, ['cat-file', '-e', `${head}^{commit}`]).ok && !git(repo, ['fetch', '-q', 'origin', `pull/${pr}/head`]).ok) {
    return { result: 'error', why: `its head ${String(head).slice(0, 9)} could not be fetched` };
  }
  return null;
}

// Which §4 Stale-check paths origin's <base> changed since PR <pr>'s <head> branched from it: the diff
// from their merge base to origin's <base>, so a PR's own change to a listed path never counts. The
// globs match as the other §4 path rows do (gate.mjs globToRegExp), so `uv.lock` matches at any depth.
// `paths` is [] with the row unset, TODO or `none`.
//   -> { result: 'none' } | { result: 'current' | 'stale', merge_base, files } | { result: 'error', why }
export function prStalePaths({ repo, base, pr, head, paths = rowItems('stale-check-paths').filter((p) => p && !/^todo\b/i.test(p)) }) {
  if (!paths.length) return { result: 'none' };
  const fetched = fetchBaseAndHead({ repo, base, pr, head });
  if (fetched) return fetched;
  const mb = git(repo, ['merge-base', head, `origin/${base}`]);
  if (!mb.ok || !mb.out) return { result: 'error', why: `no merge base of its head and ${base}: ${firstLine(mb.out)}` };
  // No rename pairing, so a listed file moved away still counts by its old name; NUL-separated, so a
  // path git would quote (a non-ASCII byte) reads as it is.
  const d = git(repo, ['diff', '--name-only', '--no-renames', '-z', mb.out, `origin/${base}`]);
  if (!d.ok) return { result: 'error', why: `could not diff ${base} since its merge base: ${firstLine(d.out)}` };
  const res = paths.map(globToRegExp);
  const files = d.out.split('\0').filter((f) => f && res.some((re) => re.test(f)));
  return { result: files.length ? 'stale' : 'current', merge_base: mb.out, files };
}

// How far PR <pr>'s <head> is behind origin's <base>: the base's first-parent commits it lacks, and
// `since` when the oldest of them was made (ms), which is how long the head has gone without the base.
// `tip` is the newest of them, made at `tip_at` (ms).
//   -> { result: 'current' } | { result: 'behind', commits, since, tip, tip_at } | { result: 'error', why }
export function prBaseLag({ repo, base, pr, head }) {
  const fetched = fetchBaseAndHead({ repo, base, pr, head });
  if (fetched) return fetched;
  const r = git(repo, ['log', '--first-parent', '--format=%H %ct', `${head}..origin/${base}`]);
  if (!r.ok) return { result: 'error', why: `could not read ${base} since its head ${String(head).slice(0, 9)}: ${firstLine(r.out)}` };
  const lacks = r.out.split('\n').filter(Boolean).map((l) => l.split(' ')).map(([sha, at]) => ({ sha, at: Number(at) * 1000 }));
  return lacks.length ? { result: 'behind', commits: lacks.length, since: Math.min(...lacks.map((c) => c.at)), tip: lacks[0].sha, tip_at: lacks[0].at } : { result: 'current' };
}

// §4 Re-check on a newer base: 'any' (unset, TODO or `any`: any change to the base re-checks a PR), null
// for `none` (a green PR merges as it stands), else the scope command as { dir, cmd }.
export function recheckRow() {
  let v = null;
  try { v = configValues('recheck-base'); } catch { /* no config: the row reads as unset */ }
  const s = String(v?.[0] ?? '').trim();
  if (!s || /^todo\b/i.test(s) || /^any$/i.test(s)) return 'any';
  return isNone(s) ? null : parseCommandItem(s);
}

// How far before its head commit's time a PR's checks may have taken their merge commit's base: a clock
// a little ahead of GitHub's, or a push made just after a base commit landed.
export const RECHECK_SLACK_SECS = 300;
const SCOPE_TIMEOUT_MS = 120_000;

// What origin's <base> gained since PR <pr>'s checks ran on its merge commit. GitHub builds that merge
// commit from the base as it stood when the head was pushed, and a rerun reuses it, so the base commits
// made after the head commit (less `slack` seconds) are the ones its checks never saw: walking the base's
// first-parent line back from its tip to the first commit at or before then, else to the merge base.
// Any file they change re-checks it, unless `scope` (recheckRow) is a command: run in a throwaway
// checkout of the base with its head merged in at <dir>, with `--base <since> --head <base sha>` added, it prints JSON whose
// `suites` lists the suites that change reaches (bar any in `always`, those every change runs, as
// tests/scope_sections.mjs --json prints), and an empty list exempts it, kept in <cache> per range and
// row. A command that fails or prints no list exempts nothing.
// With `behind` (the base's protection does not require an up-to-date branch, so GitHub merges it as it
// stands), a base change touching none of the files the PR changes (its merge base to its head) needs no
// re-check: a base moving faster than CI would otherwise send a green PR round sync tries for good.
// One its files overlap is re-checked whatever `scope` says, the shared files as `overlap`. `behind` may
// be a function, called only once the base is found to have moved, as its read costs API calls.
//   -> { result: 'none' } | { result: 'current', since } | { result: 'stale' | 'exempt' | 'behind', since,
//      base_sha, files, overlap?, suites?, scope_why? } | { result: 'error', why }
export function prRecheck({ repo, cache, dir, base, pr, head, scope = recheckRow(), slack = RECHECK_SLACK_SECS, behind = false }) {
  if (scope === null) return { result: 'none' };
  const fetched = fetchBaseAndHead({ repo, base, pr, head });
  if (fetched) return fetched;
  const mb = git(repo, ['merge-base', head, `origin/${base}`]);
  if (!mb.ok || !mb.out) return { result: 'error', why: `no merge base of its head and ${base}: ${firstLine(mb.out)}` };
  const at = Number(git(repo, ['show', '-s', '--format=%ct', head]).out);
  if (!Number.isFinite(at) || at <= 0) return { result: 'error', why: `could not read when its head ${String(head).slice(0, 9)} was committed` };
  const line = git(repo, ['log', '--first-parent', '--format=%H %ct', `${mb.out}..origin/${base}`]);
  if (!line.ok) return { result: 'error', why: `could not read ${base} since its merge base: ${firstLine(line.out)}` };
  const commits = line.out.split('\n').filter(Boolean).map((l) => { const [sha, t] = l.split(' '); return { sha, t: Number(t) }; });
  const seen = commits.findIndex((c) => c.t <= at - slack);
  if (seen === 0 || !commits.length) return { result: 'current', since: commits[0]?.sha ?? mb.out };
  const since = seen > 0 ? commits[seen].sha : mb.out;
  const baseSha = commits[0].sha;
  const d = git(repo, ['diff', '--name-only', '--no-renames', '-z', since, baseSha]);
  if (!d.ok) return { result: 'error', why: `could not diff ${base} since ${since.slice(0, 9)}: ${firstLine(d.out)}` };
  const files = d.out.split('\0').filter(Boolean);
  if (!files.length) return { result: 'current', since };
  const r = { since, base_sha: baseSha, files };
  if (typeof behind === 'function' ? behind() : behind) {
    const own = git(repo, ['diff', '--name-only', '--no-renames', '-z', mb.out, head]);
    if (!own.ok) return { result: 'error', why: `could not list the files its head ${String(head).slice(0, 9)} changes: ${firstLine(own.out)}` };
    const mine = new Set(own.out.split('\0').filter(Boolean));
    r.overlap = files.filter((f) => mine.has(f));
    return { result: r.overlap.length ? 'stale' : 'behind', ...r };
  }
  if (scope === 'any') return { result: 'stale', ...r };
  const s = scopeSuites({ repo, cache, dir, since, baseSha, head, scope });
  if (s.suites && !s.suites.length) return { result: 'exempt', ...r, suites: [] };
  return { result: 'stale', ...r, ...(s.suites ? { suites: s.suites } : { scope_why: s.why }) };
}

// The suites the scope command says the base change <since>..<baseSha> reaches: { suites } or { why }.
// It runs where <head> is merged into the base, so a suite or claim the PR adds counts too.
function scopeSuites({ repo, cache, dir, since, baseSha, head, scope }) {
  const row = createHash('sha1').update(`${scope.dir}\n${scope.cmd}`).digest('hex').slice(0, 12);
  const kept = join(cache, `recheck-${since}-${baseSha}-${head}-${row}.json`);
  try { return JSON.parse(readFileSync(kept, 'utf8')); } catch { /* not read for this range yet */ }
  const drop = throwawayCheckout(repo, dir, baseSha);
  if (drop.why) return { why: `no checkout of the base could be made at ${dir}: ${drop.why}` };
  const m = git(dir, ['-c', 'user.name=desk', '-c', 'user.email=desk@localhost', 'merge', '-q', '--no-ff', '--no-edit', head]);
  if (!m.ok) { drop(); return { why: `its head does not merge into the base here: ${firstLine(m.out)}` }; }
  const cmd = `${scope.cmd} --base ${since} --head ${baseSha}`;
  const run = runItem({ bin: runBin(), root: dir, dir: scope.dir, cmd, lock: 'nolock', prefix: commandPrefix(), timeout: SCOPE_TIMEOUT_MS });
  drop();
  let out = null;
  try { out = JSON.parse(run.out.slice(run.out.indexOf('{'), run.out.lastIndexOf('}') + 1)); } catch { /* no JSON */ }
  // The suites every change runs (`always`) are left out: they would run for any base change at all.
  const always = new Set(Array.isArray(out?.always) ? out.always.map(String) : []);
  const said = run.code === 0 && !run.stopped && Array.isArray(out?.suites) ? { suites: out.suites.map(String).filter((s) => !always.has(s)) }
    : { why: `\`${scope.cmd}\` ${run.stopped ? 'did not finish' : run.code !== 0 ? `exited ${run.code}` : 'printed no suites list'}` };
  if (said.suites) { try { writeFileSync(kept, JSON.stringify(said)); } catch { /* read again next time */ } }
  return said;
}

// Puts the base worktree back at origin's base, for a fix try that ended without pushing what it merged
// (keepUnpushed first keeps what it committed).
export function dropUnpushed({ path, base }) {
  git(path, ['reset', '-q', '--hard', `origin/${base}`]);
  git(path, ['clean', '-fdq']);
}

// What a fix try committed in the base worktree and did not push, kept on <ref> before dropUnpushed
// puts the worktree back: { ref, sha }, { sha, error } when the ref could not be written, or null
// when HEAD holds nothing beyond origin's base.
export function keepUnpushed({ path, base, ref }) {
  const ahead = git(path, ['rev-list', '--count', `origin/${base}..HEAD`]);
  if (!ahead.ok || ahead.out === '0') return null;
  const sha = git(path, ['rev-parse', 'HEAD']).out;
  const u = git(path, ['update-ref', ref, sha]);
  return u.ok ? { ref, sha } : { sha, error: firstLine(u.out) };
}

// Brings the base worktree, at origin's base, to a merge an earlier try kept: null once it is there,
// else why it is stale. It is current only while it holds origin's <base> and <branch> as they are now.
export function startFromKept({ path, base, branch, kept }) {
  const sha = kept?.sha;
  if (!sha || !git(path, ['cat-file', '-e', `${sha}^{commit}`]).ok) return 'its commit is gone';
  for (const b of [base, branch]) {
    if (!git(path, ['merge-base', '--is-ancestor', `origin/${b}`, sha]).ok) return `origin/${b} has moved since it was kept`;
  }
  const ff = git(path, ['merge', '-q', '--ff-only', sha]);
  return ff.ok ? null : `the base worktree could not move to it: ${firstLine(ff.out)}`;
}

// A push to the base starts a preview build, so each one holds the preview-build slot. `slot.take()`
// -> { wait } naming why the push waits for a later pass, else the unit taken ({} with nothing to take);
// `slot.give(unit)` after a refused push, `slot.keep(unit)` after one that went through (pass.mjs
// previewSlot, freeSlot and keepSlot). The default takes nothing.
const NO_SLOT = { take: () => ({}), give: () => {}, keep: () => {} };

// `check` is a mergedTreeCheck function, run on each clean merge before its push; one it fails is
// undone and comes back as { ok: false, reason: 'check', files: [], check: { command, output }, merged }.
// A push the slot holds back is undone too: { ok: false, reason: 'slot', why, merged }, or beside
// `recreate` for a recreation.
//
// A base missing on origin whose last known head is already in <branch> (merged, then deleted) is
// pushed back at origin's <branch> head before the sync, and every result after says so in
// `recreated: { last, at }`. Without the push grant, or on a dry run, it is not recreated:
// { ok: false, reason: 'permission', merged: 0, recreate: { last, at } } or
// { ok: true, merged: 0, pushed: false, dry: true, recreate: { last, at } }. One whose last known
// head is not in <branch> is never recreated: { ok: false, reason: 'missing', why, last }. A refused
// recreation is { ok: false, reason: 'push', why, recreate: { last, at } }.
//
// `promoted` (catchUpWith) lets a worktree holding commits a merged promotion PR already carries be put
// at origin's base rather than refused; without it any such commit is refused for the person.
export function syncBase({ path, base, branch, push = true, dry = false, check = null, slot = NO_SLOT, state = null, promoted = null }) {
  const fail = (why) => ({ ok: false, reason: 'error', why });
  // The repository's git stop (base-quarantine.mjs): no fetch, merge or push runs while it is set.
  const stop = quarantined(state);
  if (stop) return { ...fail(stop), stopped: true };
  const f = fetchBoth(path, base, branch);
  if (f.ok) return syncPresent({ path, base, branch, push, dry, check, slot, fetched: true, promoted });
  const gone = goneFromOrigin(path, base, branch);
  if (!gone) return fail(fetchFailed(base, branch, f));
  if (gone.error) return fail(gone.error);
  const { last, at } = gone;
  if (!gone.merged) {
    return { ok: false, reason: 'missing', last, why: `${base} is missing on origin, and its last known head ${last.slice(0, 12)} is not in ${branch}, so it was not recreated: push that commit back to ${base} on origin, or end the batch` }; // cut-ok: a sha
  }
  if (dry) return { ok: true, merged: 0, pushed: false, retried: false, dry: true, recreate: { last, at } };
  if (!push) return { ok: false, reason: 'permission', merged: 0, recreate: { last, at } };
  const unit = slot.take();
  if (unit.wait) return { ok: false, reason: 'slot', recreate: { last, at }, why: `${base} is missing on origin, and recreating it at ${branch}'s head ${at.slice(0, 12)} ${unit.wait}` };
  // <at> is origin's <branch> as it stands, which its own CI checked: no pre-push hook to run (see below).
  const p = git(path, ['push', '-q', '--no-verify', 'origin', `${at}:refs/heads/${base}`]);
  if (!p.ok) {
    slot.give(unit);
    return { ok: false, reason: 'push', recreate: { last, at }, why: `${base} is missing on origin, and recreating it at ${branch}'s head ${at.slice(0, 12)} was refused: ${refusalLine(p.out)}` };
  }
  slot.keep(unit);
  const r = syncPresent({ path, base, branch, push, dry, check, slot, promoted });
  return { ...r, recreated: { last, at } };
}

// A worktree whose commits a merged promotion carries (catchUpWith) is put at origin's base first, and
// every result after says so in `promoted: { ref, sha, count, pr, merged_at }` (`dry` set on a dry run,
// which moves nothing and merges nothing).
function syncPresent({ path, base, branch, push, dry, check, slot = NO_SLOT, fetched = false, promoted = null }) {
  const { why: stuck, promoted: set } = catchUpWith(path, base, branch, { fetched, promoted, dry });
  if (stuck) return { ok: false, reason: 'error', why: stuck };
  if (set?.dry) return { ok: true, merged: 0, pushed: false, retried: false, dry: true, promoted: set };
  const r = syncCaughtUp({ path, base, branch, push, dry, check, slot });
  return set ? { ...r, promoted: set } : r;
}

function syncCaughtUp({ path, base, branch, push, dry, check, slot }) {
  const fail = (why) => ({ ok: false, reason: 'error', why });
  const behind = () => Number(git(path, ['rev-list', '--count', `HEAD..origin/${branch}`]).out) || 0;
  let merged = behind();
  if (!merged) return { ok: true, merged: 0, pushed: false, retried: false };
  if (dry || !push) {
    const probe = git(path, ['merge-tree', '--write-tree', '--name-only', 'HEAD', `origin/${branch}`]);
    // With --name-only, a conflict prints the tree, then one conflicted path per line up to a blank line.
    if (!probe.ok) {
      const [, ...rest] = probe.out.split('\n');
      const end = rest.findIndex((l) => !l.trim());
      const files = [...new Set(end < 0 ? rest : rest.slice(0, end))].filter(Boolean);
      return files.length ? { ok: false, reason: 'conflict', files, merged } : fail(`could not probe merging ${branch} into ${base}: ${firstLine(probe.out)}`);
    }
    return dry ? { ok: true, merged, pushed: false, retried: false, dry: true } : { ok: false, reason: 'permission', merged };
  }

  // One unit covers the push and its retry; given back unless a push went through.
  const held = { unit: null, pushed: false };
  try { return mergeAndPush({ path, base, branch, check, slot, held, merged, behind, fail }); }
  finally { if (held.unit) (held.pushed ? slot.keep : slot.give)(held.unit); }
}

function mergeAndPush({ path, base, branch, check, slot, held, merged, behind, fail }) {
  for (let attempt = 0; ; attempt += 1) {
    const before = git(path, ['rev-parse', 'HEAD']).out;
    const m = git(path, ['merge', '-q', '--no-ff', '--no-edit', '-m', `Merge ${branch} into ${base}`, `origin/${branch}`]);
    if (!m.ok) {
      const files = git(path, ['diff', '--name-only', '--diff-filter=U']).out.split('\n').filter(Boolean);
      git(path, ['merge', '--abort']);
      git(path, ['reset', '-q', '--hard', before]);
      return files.length ? { ok: false, reason: 'conflict', files, merged } : fail(`merging ${branch} into ${base} failed: ${firstLine(m.out)}`);
    }
    if (check) {
      const failed = check(path);
      // Whatever it wrote goes, or the next sync refuses a dirty worktree.
      git(path, ['reset', '-q', '--hard', failed ? before : 'HEAD']);
      git(path, ['clean', '-fdq']);
      if (failed) return { ok: false, reason: 'check', files: [], check: failed, merged };
    }
    if (!held.unit) {
      const unit = slot.take();
      if (unit.wait) {
        git(path, ['reset', '-q', '--hard', before]);
        return { ok: false, reason: 'slot', merged, why: `the push to ${base} ${unit.wait}` };
      }
      held.unit = unit;
    }
    // A merged tree that is origin/<branch>'s own adds nothing the default branch's CI has not
    // checked, so it pushes with --no-verify: the base worktree has no installed dependencies, and a
    // hook that runs the repo's checks could only fail there, on the worktree, not the code. Where
    // the base holds content of its own the hook runs, and a failing check refuses the push; a hook
    // that could not run its checks at all is skipped, and the result says so in `hookSkipped`.
    const own = git(path, ['rev-parse', 'HEAD^{tree}']).out !== git(path, ['rev-parse', `origin/${branch}^{tree}`]).out;
    const pushTo = (verify) => git(path, ['push', '-q', ...(verify ? [] : ['--no-verify']), 'origin', `HEAD:refs/heads/${base}`]);
    let p = pushTo(own);
    const hookSkipped = own && !p.ok ? hookEnvFailure(p.out) : null;
    if (hookSkipped) p = pushTo(false);
    held.pushed = p.ok;
    if (p.ok) return { ok: true, merged, pushed: true, retried: attempt > 0, ...(hookSkipped ? { hookSkipped } : {}) };
    // Never leave a merge origin does not have: the next sync starts from origin's base again.
    git(path, ['reset', '-q', '--hard', before]);
    // The merge driver can merge a PR into the base between our fetch and our push. Once only.
    if (attempt === 0 && nonFastForward(p.out)) {
      const again = catchUp(path, base, branch);
      if (again) return fail(again);
      merged = behind();
      if (!merged) return { ok: true, merged: 0, pushed: false, retried: true };
      continue;
    }
    return { ok: false, reason: 'push', why: `the push to ${base} was refused${attempt ? ' (after one fetch and retry)' : ''}: ${refusalLine(p.out)}` };
  }
}

// GitHub opens no PR between two branches with nothing between them, so a promotion PR from a base
// with no commits beyond <branch> needs one: an empty commit, pushed to the base. Refused, it is rolled
// back like a refused sync. The push starts a preview build, so it holds `slot` as syncBase's do; a
// slot another build holds makes nothing and pushes nothing, for a later pass to try again. `unit` is
// the unit kept for the push's build, for the caller to put the new PR's number on.
//   -> { ok: true, ahead: <commits the base has beyond branch>, pushed, unit? }
//    | { ok: false, reason: 'permission' | 'slot' | 'push' | 'error', why }
export function openingCommit({ path, base, branch, push = true, message, slot = NO_SLOT }) {
  const stuck = catchUp(path, base, branch);
  if (stuck) return { ok: false, reason: 'error', why: stuck };
  const ahead = Number(git(path, ['rev-list', '--count', `origin/${branch}..HEAD`]).out) || 0;
  if (ahead) return { ok: true, ahead, pushed: false };
  if (!push) return { ok: false, reason: 'permission', why: `${base} has no commits beyond ${branch}, and pushing the empty commit a PR needs is not granted` };
  const unit = slot.take();
  if (unit.wait) return { ok: false, reason: 'slot', why: `the push of an empty commit to ${base} ${unit.wait}` };
  const before = git(path, ['rev-parse', 'HEAD']).out;
  const c = git(path, ['commit', '-q', '--allow-empty', '-m', message]);
  if (!c.ok) {
    slot.give(unit);
    return { ok: false, reason: 'error', why: `could not make the empty commit in ${path}: ${firstLine(c.out)}` };
  }
  // An empty commit: no pre-push hook has anything to check (see syncBase).
  const p = git(path, ['push', '-q', '--no-verify', 'origin', `HEAD:refs/heads/${base}`]);
  if (p.ok) { slot.keep(unit); return { ok: true, ahead: 1, pushed: true, unit }; }
  slot.give(unit);
  git(path, ['reset', '-q', '--hard', before]);
  return { ok: false, reason: 'push', why: `the push of an empty commit to ${base} was refused: ${refusalLine(p.out)}` };
}
