// suite: DS-1686: a worktree whose only unpushed commits are merges of the base holds nothing of its own
// layer: L2
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseMergesOnly, gitHeld, gitHold } from '../desk/bin/batch-state.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };

// A repo whose origin refs are set by hand: origin/main is the base, origin/fix/X-1 the branch as pushed.
function repo() {
  const dir = scratch('base-merges-');
  const g = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const git = (args) => { try { return g(...args); } catch { return null; } };
  const commit = (file, text, msg) => { writeFileSync(join(dir, file), text); g('add', file); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD'); };
  g('init', '-q', '-b', 'main');
  commit('a.txt', 'a\n', 'base');
  g('checkout', '-q', '-b', 'fix/X-1');
  g('update-ref', 'refs/remotes/origin/fix/X-1', commit('fix.txt', 'fix\n', 'the fix'));
  g('checkout', '-q', 'main');
  commit('m1.txt', 'm1\n', 'main one');
  g('update-ref', 'refs/remotes/origin/main', commit('m2.txt', 'm2\n', 'main two'));
  g('checkout', '-q', 'fix/X-1');
  return { dir, g, git, commit };
}
const merges = (r) => baseMergesOnly(r.git, 'fix/X-1', 'main');

// ---- AC1: the only unpushed commit is a merge of the base -------------------------------------------
{
  const r = repo();
  r.g('merge', '-q', '--no-edit', 'origin/main');
  const sha = r.g('rev-parse', 'HEAD');
  const why = gitHold(r.dir, r.git);
  t('AC1 the merge brings the base\'s commits, so the branch reads 3 commits ahead (the hold the pass met)', [why, gitHeld(why)],
    ['its branch fix/X-1 is 3 commit(s) ahead of origin/fix/X-1, not pushed', { wt: null }]);
  t('AC1 a clean worktree whose only unpushed commit is a merge of the base holds only that merge', merges(r), [sha]);
  r.g('checkout', '-q', 'main');
  r.g('update-ref', 'refs/remotes/origin/main', r.commit('m3.txt', 'm3\n', 'main three'));
  r.g('checkout', '-q', 'fix/X-1');
  t('AC1 and still once the base has moved on past what it merged', merges(r), [sha]);
  r.g('merge', '-q', '--no-edit', 'origin/main');
  t('AC1 two merges of the base, one after the other, are both base merges', merges(r)?.length, 2);
  r.g('reset', '-q', '--keep', 'origin/fix/X-1');
  t('AC1 dropped as the pass drops them, the worktree holds nothing', gitHold(r.dir, r.git), null);
}
// ---- AC3: a commit of the branch's own keeps the hold ------------------------------------------------
{
  const r = repo();
  r.commit('own.txt', 'own\n', 'work not pushed');
  t('AC3 an unpushed commit of its own is not a base merge', merges(r), null);
  r.g('merge', '-q', '--no-edit', 'origin/main');
  t('AC3 nor is it once a base merge follows it', merges(r), null);
}
{
  const r = repo();
  r.g('merge', '-q', '--no-edit', 'origin/main');
  r.commit('own.txt', 'own\n', 'work after the merge');
  t('AC3 a commit of its own after a base merge keeps the hold', merges(r), null);
}
{
  const r = repo();
  r.g('checkout', '-q', '-b', 'other', 'main~2');
  r.commit('other.txt', 'other\n', 'another branch\'s work');
  r.g('checkout', '-q', 'fix/X-1');
  r.g('merge', '-q', '--no-edit', 'other');
  t('AC3 a merge of a branch that is not the base keeps the hold', merges(r), null);
}
{
  const r = repo();
  r.g('checkout', '-q', 'main');
  r.g('update-ref', 'refs/remotes/origin/main', r.commit('fix.txt', 'main side\n', 'main edits the same file'));
  r.g('checkout', '-q', 'fix/X-1');
  try { r.g('merge', '-q', '--no-edit', 'origin/main'); } catch { /* a conflict, resolved by hand below */ }
  writeFileSync(join(r.dir, 'fix.txt'), 'resolved by hand\n');
  r.g('add', 'fix.txt');
  r.g('commit', '-q', '--no-edit');
  t('AC3 a base merge with a hand resolution holds work of its own', merges(r), null);
}
{
  const r = repo();
  r.g('merge', '-q', '--no-edit', 'origin/main');
  t('AC3 a branch git cannot read is not called a base merge', baseMergesOnly(() => null, 'fix/X-1', 'main'), null);
  t('AC3 nor one whose base ref is missing', baseMergesOnly(r.git, 'fix/X-1', 'no-such-base'), null);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
