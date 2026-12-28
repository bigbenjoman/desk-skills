// The review a fix takes its gap places from, for every route that sends a worker to a PR to carry out a
// call, an instruction or the person's `fix` (needs-you.mjs, queue.mjs handback, pass/route-gaps-run.mjs
// and pass/undraft.mjs). It is the review the pass works at the PR's head: another account's, where a red
// review gate reads that one and it leaves gaps (counted-gate.mjs otherGapReview), else the one that holds
// there, posted by a login whose verdict counts on that PR, and at the head itself or at the older commit
// its verdict is carried from.
import { existsSync } from 'node:fs';
import { parseStateChecks } from './config-schema.mjs';
import { otherGapReview } from './counted-gate.mjs';
import { levers } from './desk-env.mjs';
import { verdictReviewAt } from './fix-tries.mjs';
import { leverOnFor } from './lever-pin.mjs';
import { gateListsOf, verdictHandle } from './pass/shared.mjs';
import { execGit } from './remote-git.mjs';
import { DESK_REVIEW_CLEAN, reviewCarries, verdictAtHead } from './undraft.mjs';

// The `places` of a fix on ticket t's PR (fix-tries.mjs callLists, personReviewFix): { t, body, by, missing },
// `body` that review's, null where the PR or the review could not be read, `by` the login that posted it
// where it is not desk's, and `missing` the red check that counts gaps no review read here lists. `v` is the
// PR as GitHub has it now, { headRefOid, reviews } (null unread), `logins` desk's verdict logins, `gates`
// the repo's review gates (reviewGates), read against `status`, the PR's status as a pass read it, and
// `carry(sha, body)` whether a verdict posted on sha holds at the head, asked only where no review is at
// the head itself.
export function gapPlacesAt(t, v, { logins, carry, gates, status = t.pr_status }) {
  const head = v?.headRefOid;
  const pr = t.result?.pr;
  const handle = head ? verdictHandle(t, pr, logins, v.reviews) : logins;
  const { review, missing } = Number(status?.pr) === Number(pr) ? otherGapReview(status, v?.reviews, { head: head ?? status.head, handle, ...gates }) : {};
  const at = (sha) => verdictReviewAt(v.reviews, handle, sha)?.body ?? null;
  const body = !head ? null : review?.body ?? at(head) ?? at(verdictAtHead(v.reviews, handle, head, DESK_REVIEW_CLEAN, carry).carried);
  return { t, body, ...(review ? { by: review.login } : {}), ...(missing ? { missing } : {}) };
}

// A repo's review gates, as gapPlacesAt reads them: { required, advisory, stateChecks, reviewers }, from
// `values(id)`, its config rows' items, and `gateReviewers()`, its §4 Gate reviewers' logins. A row that
// cannot be read is as unset.
export function reviewGates(values, gateReviewers) {
  const read = (f) => { try { return f() ?? null; } catch { return null; } };
  return { ...gateListsOf({ required: read(() => values('required-checks')), advisory: read(() => values('advisory-checks')) }),
    stateChecks: parseStateChecks(read(() => values('state-checks'))).checks, reviewers: read(gateReviewers)?.join(',') || null };
}

// Whether a verdict posted on an older commit of PR `pr` holds at its `head`, as carry(sha, body), for a
// caller outside a pass: read with git in the checkout `dir`, as the pass reads it (undraft.mjs
// reviewCarries), the PR's head and its base branch `base` fetched first, once. `reuse()` is whether the
// review-reuse lever is on. false whenever git or `reuse` cannot say.
export function carryIn(dir, { pr, head, base, reuse }) {
  const git = (args) => {
    try { return { ok: true, out: execGit('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() }; } catch { return { ok: false, out: '' }; }
  };
  let got;
  const fetched = () => (got ??= !!base && !!dir && existsSync(dir) && git(['fetch', '-q', 'origin', base, `pull/${pr}/head`]).ok);
  return (sha, body) => {
    try { return fetched() && reviewCarries({ reuse: reuse(), from: sha, head, base: `origin/${base}`, body, git }); } catch { return false; }
  };
}
// The same for ticket t's PR as `v` has it, with its `baseRefName`: the lever is the ticket's pin, or with
// none `row()`, the repo's levers (this repo's by default).
export const ticketCarryIn = (dir, t, v, row = levers) => carryIn(dir, { pr: t.result?.pr, head: v?.headRefOid, base: v?.baseRefName, reuse: () => leverOnFor('review-reuse', t, row()) });
