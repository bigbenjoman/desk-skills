// Adds a pattern to a clone's info/exclude, once, so a path stays out of `git status` without touching
// the repo's .gitignore: the node side of setup-worktree.sh's exclude_from_git. info/exclude is
// shared by every worktree of the clone. A worker can rewrite its worktree's .git file, so the path
// git names is used only where it is an info/exclude that is not a symlink. Returns true once the
// pattern is in the file.
import { spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export function excludeFromGit(dir, pattern) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--git-path', 'info/exclude'], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  const excl = resolve(dir, r.stdout.trim());
  if (!/[/\\]info[/\\]exclude$/.test(excl)) return false;
  let st = null;
  try { st = lstatSync(excl); } catch { st = null; }
  if (st && !st.isFile()) return false;
  const now = st ? readFileSync(excl, 'utf8') : '';
  if (now.split(/\r?\n/).includes(pattern)) return true;
  mkdirSync(dirname(excl), { recursive: true });
  appendFileSync(excl, `${now && !now.endsWith('\n') ? '\n' : ''}${pattern}\n`);
  return true;
}
