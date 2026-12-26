// The reads behind pass/sync-hold.mjs, as the base sync's handlers. `shOut` is the pass's runner, `main` the
// primary checkout, `base` the batch base and `source` the default branch, both fetched before these run.
import { liveUpToDate, rowUpToDate } from '../drift-asks.mjs';
import { catchUp } from '../base-sync.mjs';
export { prAtHead } from './sync-hold.mjs';

export function syncHoldReads({ shOut, main, repo, base, source, protectionRow }) {
  const git = (...args) => shOut('git', ['-C', main, ...args]);
  return {
    // Exit 1 is a conflict; any other failure says nothing about one.
    'merges-clean': () => { const r = git('merge-tree', '--write-tree', '--name-only', `origin/${base}`, `origin/${source}`); return r.ok ? true : r.code === 1 ? false : null; },
    'head-pushed': ({ sha }) => pushedAt(shOut, repo, base, sha) ?? committedAt(git('show', '-s', '--format=%ct', sha)),
    'must-be-current': () => liveUpToDate(repo, undefined, source) ?? rowUpToDate(protectionRow()),
    // The base worktree put at origin's base with nothing merged in: null, or why it could not be.
    'catch-up': ({ path }) => catchUp(path, base, source, { fetched: true }),
  };
}

// GitHub's own record of the push: a fix worker's commit can be older than its push by its whole
// verification, so the commit's time stands in only where that record cannot be read.
function pushedAt(shOut, repo, base, sha) {
  const r = shOut('gh', ['api', `repos/${repo}/activity?ref=${encodeURIComponent(`refs/heads/${base}`)}&per_page=10`]);
  try { return ms(Date.parse(JSON.parse(r.out).find((a) => a.after === sha)?.timestamp)); } catch { return null; }
}
const committedAt = (r) => (r.ok && r.out ? ms(Number(r.out) * 1000) : null);
const ms = (n) => (Number.isFinite(n) ? n : null);
