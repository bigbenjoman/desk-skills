// What a merge of the base is, one definition for undraft.mjs (a verdict carried past base merges) and
// batch-state.mjs (a worktree holding only base merges). Each takes a commit as `git rev-list --parents`
// prints it, [commit, ours, theirs, …], and git(args) returning { ok, out }.
export const treeOf = (c, git) => { const r = git(['rev-parse', `${c}^{tree}`]); return r.ok ? r.out : null; };
// A two-parent merge whose second parent is on `base` (a ref).
export const isBaseMerge = ([, , theirs, ...more], base, git) => !!theirs && !more.length && git(['merge-base', '--is-ancestor', theirs, base]).ok;
// A merge whose tree is the one git merges its two parents to: it resolved no conflict and added nothing.
export const cleanMerge = ([c, ours, theirs], git) => {
  const merged = git(['merge-tree', '--write-tree', '--no-messages', ours, theirs]);
  const tree = treeOf(c, git);
  return merged.ok && !!tree && merged.out.split('\n')[0] === tree;
};
