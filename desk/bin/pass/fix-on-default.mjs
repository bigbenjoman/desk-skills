// Whether what a worker says already fixed its ticket is on the default branch: the read the tracker Done
// step (tracker-done.mjs) makes before it closes a ticket finished with no PR.

// Whether `fix` ({ pr } or { commit }, harvest.mjs alreadyFixedIn) is on origin's default `branch`, by the
// PR's status (`readPr`, pass.mjs readPrStatus) and `commitOn(sha, branch)` -> { holds }, which throws
// where git cannot say (pass.mjs clearsRead).
//   -> { ok: true, on, commit, why }: `why` where it is not; { ok: false, out } unread
export function fixOnDefault(fix, { readPr, commitOn, branch }) {
  let commit = fix.commit ?? null;
  if (fix.pr != null) {
    let gone = null, out = 'GitHub gave no status for it';
    const pr = readPr(fix.pr, { gone: (w) => { gone = w; }, unread: (w) => { out = w; }, failed: (w) => { out = w; } });
    if (!pr) return gone || /Could not resolve to a PullRequest/i.test(out) ? { ok: true, on: false, why: `GitHub has no PR #${fix.pr}` } : { ok: false, out };
    if (pr.state !== 'MERGED') return { ok: true, on: false, why: `PR #${fix.pr} is ${String(pr.state).toLowerCase()}, not merged` };
    commit = pr.merge_commit;
    if (pr.base === branch) return { ok: true, on: true, commit };
    if (!commit) return { ok: false, out: `PR #${fix.pr}'s merge commit was not given` };
  }
  try {
    return commitOn(commit, branch).holds ? { ok: true, on: true, commit } : { ok: true, on: false, why: `commit ${commit.slice(0, 12)} is not on ${branch}` };
  } catch (e) { return { ok: false, out: e.message }; }
}
