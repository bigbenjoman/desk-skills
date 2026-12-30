// A commit of a repo as a plain tree, with nothing of the checkout it came from. In a module of its own,
// importing no other of desk's: host-actions.mjs builds its handlers as it loads, dep-install.mjs's among
// them, so dep-install.mjs may import nothing that imports host-actions.mjs.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

// Commit `sha` of `repo` as a plain tree in `to` (no .git), through git archive, its tar in `scratch`
// and removed after. -> null, or why it failed. Each step ends at `timeout` ms where one is given.
export function exportTree(repo, sha, to, scratch, timeout) {
  mkdirSync(to, { recursive: true });
  const tar = join(scratch, `${sha}.tar`);
  try {
    const a = spawnSync('git', ['-C', repo, 'archive', '--format=tar', '-o', tar, sha], { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
    if (a.status !== 0) return `git archive of ${sha} failed: ${(a.stderr || a.error?.message || '').trim()}`;
    const x = spawnSync('tar', ['-xf', tar, '-C', to], { encoding: 'utf8', timeout, killSignal: 'SIGKILL' });
    if (x.status !== 0) return `unpacking ${sha} failed: ${(x.stderr || x.error?.message || '').trim()}`;
    return null;
  } finally { rmSync(tar, { force: true }); }
}
