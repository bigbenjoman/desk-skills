// The review a fix takes its gap places from, for every route that sends a worker to a PR to carry out a
// call, an instruction or the person's `fix` (needs-you.mjs, queue.mjs handback, pass/route-gaps-run.mjs
// and pass/undraft.mjs). It is the review the pass reads as holding at the PR's head: posted by a login
// whose verdict counts on that PR, and at the head itself or at the older commit its verdict is carried from.
import { existsSync } from 'node:fs';
import { levers } from './desk-env.mjs';
import { verdictReviewAt } from './fix-tries.mjs';
import { leverOnFor } from './lever-pin.mjs';
import { verdictHandle } from './pass/shared.mjs';
import { execGit } from './remote-git.mjs';
import { DESK_REVIEW_CLEAN, reviewCarries, verdictAtHead } from './undraft.mjs';

// The `places` of a fix on ticket t's PR (fix-tries.mjs callLists, personReviewFix): { t, body }, `body`
// that review's, null where the PR or the review could not be read. `v` is the PR as GitHub has it now,
// { headRefOid, reviews } (null unread), `logins` desk's verdict logins, and `carry(sha, body)` whether a
// verdict posted on sha holds at the head, asked only where no review is at the head itself.
export function gapPlacesAt(t, v, { logins, carry }) {
  const head = v?.headRefOid;
  if (!head) return { t, body: null };
  const handle = verdictHandle(t, t.result?.pr, logins, v.reviews);
  const at = (sha) => verdictReviewAt(v.reviews, handle, sha)?.body ?? null;
  return { t, body: at(head) ?? at(verdictAtHead(v.reviews, handle, head, DESK_REVIEW_CLEAN, carry).carried) };
}

// That `carry` for a caller outside a pass, read with git in the checkout `dir`, as the pass and the merge
// driver read it (undraft.mjs reviewCarries): the PR's head and base are fetched first, once. `v` also has
// the PR's `baseRefName`, and `row()` gives the repo's levers for a ticket with no pin (this repo's by
// default). false whenever git or the ticket's pin cannot say.
export function carryIn(dir, t, v, row = levers) {
  const git = (args) => {
    try { return { ok: true, out: execGit('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }; } catch { return { ok: false, out: '' }; }
  };
  const base = v?.baseRefName, pr = t.result?.pr;
  let got;
  const fetched = () => (got ??= !!base && !!dir && existsSync(dir) && git(['fetch', '-q', 'origin', base, `pull/${pr}/head`]).ok);
  return (sha, body) => {
    try { return fetched() && reviewCarries({ reuse: leverOnFor('review-reuse', t, row()), from: sha, head: v.headRefOid, base: `origin/${base}`, body, git }); } catch { return false; }
  };
}
