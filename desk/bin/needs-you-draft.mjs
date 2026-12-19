// A draft's review as GitHub has it now, for needs-you's item on it (DS-1782). The pass records why a
// draft is held when it reads the PR (undraft.mjs verdictAt), and that record can outlive the review it
// read: a verdict it found off the head may since have been posted at the head. So before wording a
// draft held on an off-head verdict, needs-you reads the newest verdict again: at the head and not clean,
// the item names its findings and offers a worker to fix them, never another review; still off the head,
// it names both commits.
import { repoVerdictLogins } from './desk-env.mjs';
import { verdictReviewAt } from './fix-tries.mjs';
import { latestReview } from './undraft.mjs';

// A draft's review, read from GitHub: the latest of desk's own reviews whose verdict is the one its
// undraft record names (`verdict at <sha>`). null when there are no reads, or the PR or that review
// cannot be read.
export function draftReviewOf(r, t, reads) {
  const at = /\bverdict at ([0-9a-f]{7,40})\b/.exec(String(t.undraft?.why ?? ''))?.[1];
  const logins = repoVerdictLogins(r.slug);
  if (!reads || t?.result?.pr == null || !at || !logins) return null;
  const { v } = reads.pr(r, t.result.pr, ',reviews');
  return verdictReviewAt(v?.reviews, logins, at);
}

// The undraft reasons for a verdict read off the head (undraft.mjs verdictAt and plainVerdictAt): the
// verdict's commit, then the head's.
const OFF_HEAD = /\b(?:review verdict|latest review) is for ([0-9a-f]{7,40}|an unknown commit), not the head ([0-9a-f]{7,40}|\?)/;
// The verdict counts that leave a draft not clean, in the order they are named.
const LEFT = ['p0', 'p1', 'p2', 'gaps', 'deferred'];
const short = (sha) => (/^[0-9a-f]{7,40}$/.test(sha) ? sha.slice(0, 7) : sha);
// The off-head need's commits, which a check that PR items name no commit leaves out.
export const OFF_HEAD_NEED = /its newest review is for commit (?:[0-9a-f]{7}|an unknown commit), not its head (?:[0-9a-f]{7}|\?)/;

// The newest of desk's own verdicts on ticket t's PR and the PR's head, read from GitHub: { sha, head,
// at (the verdict is for the head), left ([count, n] for each count above 0) }. null with no reads, PR or
// verdict logins, or where the head or a verdict cannot be read.
function readNow(r, t, reads) {
  const logins = repoVerdictLogins(r.slug);
  if (!reads || t?.result?.pr == null || !logins) return null;
  let v = null;
  try { v = reads.pr(r, t.result.pr, ',reviews')?.v; } catch { return null; }
  const head = String(v?.headRefOid ?? '');
  const verdict = latestReview(v?.reviews, logins)?.verdict;
  if (!head || !verdict?.sha) return null;
  return { sha: verdict.sha, head, at: head.startsWith(verdict.sha), left: LEFT.map((k) => [k, Number(verdict[k] ?? 0)]).filter(([, n]) => n > 0) };
}
// One read per ticket record and reads: the item's need and its actions both ask, and an item built
// without reads (listed before the reads are given) must not stand in for one built with them.
const memo = new WeakMap();
const readOnce = (r, t, reads) => {
  if (!reads) return null;
  const had = memo.get(t);
  if (had?.reads === reads) return had.now;
  const now = readNow(r, t, reads);
  memo.set(t, { reads, now });
  return now;
};

// Ticket t's draft held, by its undraft record `u`, on a verdict read off its head, as GitHub has it
// now ({ sha, head, at, left }, readNow), or as the record has it (`at` false) where GitHub cannot be
// read. null for a draft held on anything else.
export function offHeadNow(r, t, u, reads) {
  const m = OFF_HEAD.exec(String(u?.why ?? ''));
  if (!m) return null;
  return readOnce(r, t, reads) ?? { sha: m[1], head: m[2], at: false, left: [] };
}

// What the dirty verdict found, as `1 P0 and 2 P1 findings and 1 requirement gap`, and whether it
// names findings a worker fixes (P0 to P2) rather than gaps or deferrals only the person settles.
function foundWords(left) {
  const found = left.filter(([k]) => /^p\d$/.test(k)).map(([k, n]) => `${n} ${k.toUpperCase()}`);
  const total = left.filter(([k]) => /^p\d$/.test(k)).reduce((s, [, n]) => s + n, 0);
  const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
  const count = (k, one, many) => left.filter(([x]) => x === k).map(([, n]) => `${n} ${n === 1 ? one : many}`);
  const what = and([...(found.length ? [`${and(found)} finding${total === 1 ? '' : 's'}`] : []),
    ...count('gaps', 'requirement gap', 'requirement gaps'), ...count('deferred', 'deferred item', 'deferred items')]);
  return { what, fixes: total > 0, it: total + left.filter(([k]) => !/^p\d$/.test(k)).reduce((s, [, n]) => s + n, 0) === 1 ? 'it' : 'them' };
}

// The need for a draft offHeadNow read (`now`; null gives null), n being `PR #<n>`. `step()` is what to
// do while its verdict is still off the head, the pass's recorded action in the person's words. Only
// that off-head need names commits, both of them (DS-1782 AC2), as OFF_HEAD_NEED matches; every other
// PR item names none (DS-378).
export function offHeadNeed(n, now, step) {
  if (!now) return null;
  if (!now.at) return `${n} is a draft, and its newest review is for commit ${short(now.sha)}, not its head ${short(now.head)}. ${step()}; the next pass then picks it up.`;
  if (!now.left.length) return `${n} is a draft, and its review at its head is clean. Nothing is needed from you for it; the next pass takes it out of draft once nothing else holds it.`;
  const { what, fixes, it } = foundWords(now.left);
  const then = `the review of its new head then says whether ${it === 'it' ? 'it is' : 'they are'} gone, and the next pass takes it out of draft once that review is clean`;
  return fixes
    ? `${n} is a draft, and its code review at its head found ${what}. A worker on the PR can fix ${it}: send it back to one with resume, saying what to fix; ${then}.`
    : `${n} is a draft, and its code review at its head left ${what}. Say how to settle ${it} with resume; a worker on the PR carries out your call, and ${then}.`;
}

// The recommended action for such a draft whose verdict at its head is not clean: a worker on the PR,
// sent with resume. null for any other draft, whose item keeps its own actions.
export function offHeadResume(now) {
  if (!now?.at || !now.left.length) return null;
  const { what, fixes, it } = foundWords(now.left);
  return ['resume', `its review at its head found ${what}, which ${fixes ? `a worker can fix: resume "<instruction>" sends ${it} to a worker on the PR` : `a worker carries out once you say how: resume "<instruction>" sends your call to a worker on the PR`}, and the review of its new head says whether ${it === 'it' ? 'it is' : 'they are'} gone`];
}
