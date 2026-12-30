// The review verdict on a finished ticket's PR, read from GitHub at the PR's head, for the pass's advance
// and clears steps. `read` is { logins, view }: the logins whose verdicts count (null where there are
// none), and view(pr), the PR's { headRefOid, reviews }, which throws where GitHub cannot be read. `t`,
// the ticket, reads its verdict by the logins the pass's own reads count on that PR (verdictHandle).
import { spawnSync } from 'node:child_process';
import { lastReviewAt } from '../decisions-change.mjs';
import { loginIn } from '../gate.mjs';
import { worktreeHead } from '../live-read.mjs';
import { cleanAtHead, doneVerdictLine, parseVerdict } from '../undraft.mjs';
import { deskUntracked, treeStatus } from '../untracked.mjs';
import { verdictHandle } from './shared.mjs';

// What a finished ticket's done line says of its review (doneVerdictLine).
export function verdictLine({ logins, view }, pr, t = null) {
  if (!logins) return 'review read from the PR: unread, no GitHub handle to read verdicts by (§1)';
  try {
    const v = view(pr);
    return doneVerdictLine(v, verdictHandle(t, pr, logins, v?.reviews));
  } catch (e) { return `review read from the PR: unread (${String(e?.message ?? e)})`; }
}

// A worktree's { head, status }: the commit it is at, and its porcelain status, each null unread.
function treeOf(worktree) {
  const r = spawnSync('git', ['-C', worktree, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  return { head: worktreeHead(worktree), status: r.status === 0 ? r.stdout : null };
}
// Whether that worktree is at commit `head` with nothing uncommitted, so the PR holds all its session's
// work. The files desk leaves untracked, a review's scratch files among them, are no work.
const holdsNoMore = (tree, head) => !!head && tree.head === head && tree.status != null
  && treeStatus(tree.status).every((l) => l.startsWith('?? ') && deskUntracked(l.slice(3)));

// Whether the review on PR #pr covers all its ticket's work: a verdict clean at its head under §4 Clean
// review verdict (`row`), posted since the last restart for new Decisions entries (`decisions_seen`), with
// the ticket's worktree at that head and nothing left in it. False where any of it could not be read.
// `tree`, the worktree's read, is a test's to give.
export function verdictClean({ logins, view, tree = treeOf }, pr, t, row) {
  if (!logins) return false;
  try {
    const v = view(pr);
    const handle = verdictHandle(t, pr, logins, v?.reviews);
    if (!cleanAtHead(v?.reviews, handle, v?.headRefOid, row)) return false;
    const at = lastReviewAt({ reviews: v.reviews }, { isVerdict: (b) => parseVerdict(b) != null, ownLogin: (l) => loginIn(l, handle) });
    if (t.decisions_seen && !(Date.parse(at ?? '') > Date.parse(t.decisions_seen))) return false;
    return !!t.worktree && holdsNoMore(tree(t.worktree), v.headRefOid);
  } catch { return false; }
}
