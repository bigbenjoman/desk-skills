// The unblock pass's repair of a worktree frozen by generated files alone (unblock-acts.mjs): a batch's base
// worktree whose sync is stuck on uncommitted changes, which holds every spawn, or a ticket's worktree held
// for them. Where every path that freezes it matches §4 Generated files, their diff is saved under
// <repo state>/unblock-diffs/ and those paths alone are put back as HEAD has them. Where one does not, or the
// row is unset, nothing is touched: the freeze stays the item needs-you already lists for it. A version that
// was staged and then changed again is saved too, in a patch of its own that the line's detail names.
//
//   generated({ slug, mine, rootOf, past, globs })  -> { records, todo }, as unblock-acts.mjs tierOne takes
//              them. A line of it carries `diff`, the saved patch's path, which `git apply` puts back
//   generatedGlobs()   -> §4 Generated files' globs, [] where it is unset or `none`
//
// What freezes a worktree is what its own hold reads: anything git status lists in the base worktree
// (base-sync.mjs catchUp), and changes to tracked files in a ticket's (batch-state.mjs gitHold).
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitHeld, gitHold, readQueue } from './batch-state.mjs';
import { BASE_DIRTY } from './base-sync.mjs';
import { SAFE_GIT } from './codex-publish.mjs';
import { withTempIndex } from './desk-design.mjs';
import * as E from './desk-env.mjs';
import { queueRun, worktreeBusy } from './desk-q-model.mjs';
import { globToRegExp } from './gate.mjs';
import { readyToStart } from './pass/shared.mjs';
import { recordUnlessTalk } from './pass/talk-holds.mjs';
import { withBaseSyncLock } from './promotion-owner.mjs';
import { blockersOf } from './queue-states.mjs';
import { execGit } from './remote-git.mjs';
import { NONE, entry, freesOf, heldAsPass, nameOf, print } from './unblock-entry.mjs';

export const DIFFS = 'unblock-diffs';

export function generatedGlobs() {
  let v = null;
  try { v = E.configValues('generated-files'); } catch { /* no config: the row reads as unset */ }
  // A glob of wildcards alone names every file, not the generated ones.
  return [].concat(v ?? []).map((g) => String(g).trim()).filter((g) => /[^*?/.\s]/.test(g) && !E.isNone(g) && !/^todo\b/i.test(g));
}

// git in worktree `wt`, paths taken literally and no hook run. Throws where git fails.
const git = (wt, args, opts = {}) => execGit('git', ['-C', wt, '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', ...SAFE_GIT, ...args],
  { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1 << 30, ...opts });
const quiet = (wt) => (args) => { try { return git(wt, args).trim(); } catch { return null; } };

// The paths that freeze `wt`, [{ path, untracked, twice }], `twice` one staged and then changed again, where every one is generated, else null: also null where
// one is in conflict or is a nested repository, and where git cannot say.
function onlyGenerated(wt, { untracked, globs }) {
  let out;
  try { out = git(wt, ['status', '--porcelain=v1', '-z', '--no-renames', `--untracked-files=${untracked ? 'all' : 'no'}`]); } catch { return null; }
  const found = out.split('\0').filter(Boolean).map((l) => ({ code: l.slice(0, 2), path: l.slice(3) })); // cut-ok: git's two-letter code
  const res = globs.map(globToRegExp);
  const ok = ({ code, path }) => !/U|AA|DD/.test(code) && !path.endsWith('/') && res.some((re) => re.test(path));
  return found.length && found.every(ok) ? found.map(({ code, path }) => ({ path, untracked: code === '??', twice: /^[^ ?][^ ?]$/.test(code) })) : null;
}

const named = (paths) => `${paths.slice(0, 3).map((p) => p.path).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;
const nul = (paths) => `${paths.map((p) => p.path).join('\0')}\0`;

// Saves how `paths` differ from HEAD in `wt`, untracked ones included, and gives the patch's file, then that of
// what was staged where the first does not hold it. The worktree's own index is not touched. Throws where
// there is nothing to save.
function saveDiff(wt, paths, { dir, name, now }) {
  const patchOf = (env) => git(wt, ['diff', '--cached', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--src-prefix=a/', '--dst-prefix=b/', 'HEAD'], { env, encoding: 'buffer' });
  const work = withTempIndex((tmp) => {
    const env = { ...process.env, ...tmp };
    git(wt, ['read-tree', 'HEAD'], { env });
    git(wt, ['add', '-A', '-f', '--pathspec-from-file=-', '--pathspec-file-nul'], { env, input: nul(paths) });
    return patchOf(env);
  });
  const staged = !work.length || paths.some((p) => p.twice) ? patchOf(process.env) : '';
  if (!work.length && !staged.length) throw new Error('its diff came out empty, so nothing was discarded');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${name.replace(/[^A-Za-z0-9._-]/g, '-')}-${new Date(now).toISOString().replace(/[:.]/g, '-')}`);
  return [[`${file}.patch`, work], [`${file}-staged.patch`, staged]].filter(([, patch]) => patch.length)
    .map(([f, patch]) => { writeFileSync(f, patch, { mode: 0o600, flag: 'wx' }); return f; });
}

function putBack(wt, paths) {
  const kept = paths.filter((p) => !p.untracked), added = paths.filter((p) => p.untracked).map((p) => p.path);
  if (kept.length) git(wt, ['restore', '--source=HEAD', '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: nul(kept) });
  for (let i = 0; i < added.length; i += 200) git(wt, ['clean', '-f', '-q', '--', ...added.slice(i, i + 200)]); // cut-ok: a list
}

const why = (e) => String(e?.stderr || e?.message || e).trim().split('\n')[0];

// Saves the diff of `wt`'s generated files and puts them back: the lines `es` with what came of it, or []
// where what freezes the worktree is no longer generated files alone.
function discard(es, wt, { untracked, globs, dir, name }) {
  const paths = onlyGenerated(wt, { untracked, globs });
  if (!paths) return [];
  let diff, staged;
  const failed = (e) => es.map((x) => ({ ...x, ...(diff ? { diff } : {}), result: 'failed', detail: why(e) }));
  try { [diff, staged] = saveDiff(wt, paths, { dir, name, now: Date.now() }); } catch (e) { return failed(e); }
  try {
    putBack(wt, paths);
    const list = git(wt, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all', '--', ...paths.slice(0, 200).map((p) => p.path)]); // cut-ok: a list
    if (list) throw new Error(`git still lists changes to ${named(paths)}`);
  } catch (e) { return failed(e); }
  return es.map((x) => ({ ...x, diff, result: 'cleared', detail: `discarded ${named(paths)}${staged ? `; what was staged is saved in ${staged}` : ''}` }));
}

// `fn()`, or null where a conversation or another process works in worktree `wt`: it is left to that one, and
// the next tick looks again.
const unlessUsed = (key, wt, fn) => { const did = recordUnlessTalk(key, wt, fn, () => {}); return did === 'held' ? null : did; };

// The base worktree a batch's sync is stuck on, or null: none while a fix try or the base gate works in it.
function frozenBase(q) {
  const s = q?.base_sync_stuck;
  return s?.path && BASE_DIRTY.test(s.why ?? '') && !q.base_fix?.running && q.gate?.state !== 'running' && existsSync(s.path) ? s : null;
}
// The worktree ticket `t` is held out of for uncommitted changes, or null.
function frozenTicket(t) {
  const wt = gitHeld(worktreeBusy(t)?.why)?.wt;
  return wt && existsSync(wt) ? wt : null;
}

export function generated({ slug, mine, rootOf, past, globs }) {
  if (!globs.length) return { records: [], todo: [] };
  const dir = join(E.repoStateOf(E.stateDir()), DIFFS);
  // `since` outlives a freeze that was cleared while its sync stays stuck, so the last clearing counts too.
  const clearedAt = (root) => past.findLast((e) => e.root === root && e.result === 'cleared')?.at ?? null;
  const line = (paths, e) => entry({ ...e, inputs: print(e.kind, e.since, clearedAt(e.root), paths.map((p) => p.path)) });
  const bases = mine.flatMap((b) => {
    const s = frozenBase(b.q), paths = s && onlyGenerated(s.path, { untracked: true, globs });
    if (!paths) return [];
    const name = nameOf(b), startable = Object.values(b.q.tickets ?? {}).filter((t) => readyToStart(t) && !blockersOf(t).length).map((t) => t.key);
    return [{
      entries: [line(paths, { root: `base:${slug}:${name}`, kind: 'base', key: `base worktree ${name}`, batch: b.batch ?? null, frees: { startable, closes: [] }, since: s.since ?? null,
        action: `save the diff of ${paths.length} generated file(s) in the base worktree of ${s.base ?? name}, and discard them` })],
      // Under the lock every base sync takes as well: the merge driver syncs a base with no pass running.
      run: (es) => heldAsPass(b.stateDir, () => {
        const did = withBaseSyncLock(b.stateDir, s.base, () => {
          if (frozenBase(readQueue(b.queue))?.path !== s.path) return [];
          return unlessUsed(name, s.path, () => discard(es, s.path, { untracked: true, globs, dir, name: `base-${name}` }));
        }, { waitMs: 0 });
        return Array.isArray(did) ? did : null;
      }),
    }];
  });
  const tickets = mine.flatMap((b) => Object.values(b.q?.tickets ?? {}).flatMap((t) => {
    const wt = frozenTicket(t), paths = wt && onlyGenerated(wt, { untracked: false, globs });
    if (!paths) return [];
    // The map's own root for the hold, so its going is not listed a second time.
    const root = `${b.stateDir}\t${t.key}`, r = rootOf(root);
    return [{
      entries: [line(paths, { root, kind: 'worktree', key: t.key, batch: b.batch ?? null, frees: freesOf(r), since: t.worktree_busy.at ?? null,
        action: `save the diff of ${paths.length} generated file(s) in ${t.key}'s worktree, and discard them` })],
      run: (es) => heldAsPass(b.stateDir, () => {
        if (frozenTicket(readQueue(b.queue).tickets?.[t.key]) !== wt) return [];
        const did = unlessUsed(t.key, wt, () => discard(es, wt, { untracked: false, globs, dir, name: t.key }));
        return did && did.map((e) => (e.result === 'cleared' ? { ...e, ...release(b, t.key, wt, e) } : e));
      }),
    }];
  }));
  return { records: [], todo: [...bases, ...tickets] };
}

// Drops ticket `key`'s hold where its worktree now holds nothing origin lacks. One still held, by commits not
// pushed, has freed nothing yet.
function release(b, key, wt, e) {
  const held = gitHold(wt, quiet(wt));
  if (held !== null) return { frees: NONE, detail: `${e.detail}; the worktree is still held: ${held ?? 'git could not say whether its branch is pushed'}` };
  const r = queueRun({ queuePath: b.queue, stateDir: b.stateDir }, ['set', key, 'worktree_busy=null']);
  return r.ok ? {} : { detail: `${e.detail}; the next pass drops its hold` };
}
