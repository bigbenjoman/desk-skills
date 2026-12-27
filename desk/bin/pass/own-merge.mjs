// Whether ticket t's own PR merged, as the clears step reads it (parks.mjs decideClears `own-merged`):
//   {pr: null}             none of its own merged
//   {pr, open, earlier}    PR #pr merged. `open` is another PR of its own still open, or null: one it
//                          records, or one whose branch names it. `earlier` is whether the ticket was sent
//                          back for more work after that merge, so the merge does not finish it; a ticket
//                          sent back only for its after-merge steps (merged_tail) was not.
//   {error}                a read failed
// `mergedPr(t)` gives its merged PR or null, `view(n)` a PR's { state, mergedAt }, and `openList(pick)` what
// `pick` takes from the open PRs; each throws where GitHub cannot be read.
import { openPrOf } from '../closeout.mjs';
import { mergedPrs } from '../queue-store.mjs';
import { prNames } from '../recoveries.mjs';
import { notOwnPr } from './shared.mjs';

// Ticket t's own PR, if it merged: the one it recorded, else a merged PR from its branch, or null. `view` is as
// above, `onBranch(b)` gives a merged PR from branch b as { number, author } or null, and `logins` are desk's
// own accounts. Throws where GitHub cannot be read.
export function mergedOf(t, { view, onBranch, logins }) {
  const known = [...new Set([t.result?.pr, t.draft_pr].filter((n) => n != null).map(Number))];
  for (const n of known) if (view(n).state === 'MERGED') return n;
  if (known.length || !t.branch) return null;
  // One found on its branch is its own only when desk's account opened it (notOwnPr): a collaborator's on
  // the same branch is another's PR, which the clears step settles as done by it.
  const found = onBranch(t.branch);
  if (!/^\d+$/.test(String(found?.number ?? ''))) return null;
  return notOwnPr(t, { pr: found.number, branch: t.branch, author: found.author?.login ?? null }, logins) ? null : Number(found.number);
}

export function ownMerge(t, { mergedPr, view, openList, openOf = openPrOf }) {
  try {
    const pr = mergedPr(t);
    if (pr == null) return { pr: null };
    const other = openOf(t, { pr, how: 'merged', read: (n) => view(n).state });
    if (other?.unread) return { error: `PR #${other.pr} could not be read` };
    // By branch alone: another ticket's PR often names this key in its title.
    const names = prNames(t.key);
    const mine = (p) => !p?.isCrossRepository && Number(p?.number) !== Number(pr) && (p?.headRefName === t.branch || names({ headRefName: p?.headRefName }));
    const open = other?.pr ?? openList((prs) => prs.filter(mine).map((p) => Number(p.number)))[0] ?? null;
    return { pr, open, earlier: Number(t.merged_tail) !== Number(pr) && sentBackSince(t, pr, view) };
  } catch (e) { return { error: e.message }; }
}

// Kept as an earlier round's PR (merged_pr), or merged before the ticket's last requeue.
const sentBackSince = (t, pr, view) => mergedPrs(t).some((p) => p.pr === Number(pr))
  || (!!t.requeued_at && Date.parse(view(pr).mergedAt) < Date.parse(t.requeued_at));
