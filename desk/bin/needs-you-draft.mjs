// A draft's review as GitHub has it now, for needs-you's item on it. The pass records why a draft is held
// when it reads the PR (undraft.mjs verdictAt), and that record can outlive the review it read: a verdict
// it found off the head may since have been posted at the head. So before wording a draft held on an
// off-head verdict, needs-you reads the review again, as the pass does: at the head and not clean, the item
// names what it found and offers a worker to fix it, never another review; still off the head, it names
// both commits.
import { repoConfigValue, repoVerdictLogins } from './desk-env.mjs';
import { draftHoldNow, holdCmd, overWords, refOf } from './draft-hold.mjs';
import { verdictReviewAt } from './fix-tries.mjs';
import { andList } from './needs-you-contract.mjs';
import { DESK_REVIEW_CLEAN, verdictAtHead } from './undraft.mjs';

// The item of a PR the person put back to draft (draft-hold.mjs heldDraft) in GitHub repo `repo`. One held
// until another PR merges is listed only once that hold is over, and says how it ended. With none, one
// whose body says not to merge before a PR (its undraft record's `first`) recommends that hold; only the
// person records it.
export function heldItem(t, repo) {
  const n = t.result.pr, d = draftHoldNow(t), first = d ? null : t.undraft.first;
  const ready = `gh pr ready ${n} --repo ${repo}`;
  const undraft = 'undraft runs gh pr ready for you, then reads the PR on GitHub there and then: out of draft, it is released and the merge driver takes it on; still a draft, it stays on your list with that note';
  const rest = [['done', null, 'if you undrafted it yourself, done reads it on GitHub there and then: out of draft, it is released; still a draft, it stays on your list with that note'], ['not-now']];
  if (first) {
    return { kind: 'held', need: `you put PR #${n} back to draft, so nothing undrafts or merges it, and its body says not to merge it before ${first}: hold it until that merges (${holdCmd(t.key, first)}, run in ${repo}'s checkout), or undraft it to release it now (${ready})`,
      actions: [['hold', `its body says not to merge it before ${first}: hold records that for you, the PR leaves your list, and each pass reads ${first} until it merges or closes`], ['undraft', null, undraft], ...rest] };
  }
  const why = !d?.over ? `you put PR #${n} back to draft, so nothing undrafts or merges it`
    : `your hold on PR #${n} until ${refOf(d.hold)} merged is over: ${overWords(d)}${d.over === 'MERGED' ? ', and config §3 standing-undraft is not yes, so desk leaves the undraft to you' : ', so nothing else releases it'}`;
  return { kind: 'held', need: `${why}: undraft it to release it (${ready})`,
    actions: [['undraft', `you put it back to draft, so desk undrafts it only on your word: ${undraft}`], ...rest] };
}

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

// The undraft reasons for a review read off the head (undraft.mjs verdictAt and plainVerdictAt): the
// review's commit, then the head's.
const OFF_HEAD = /\b(?:review verdict|latest review) is for ([0-9a-f]{7,40}|an unknown commit), not the head ([0-9a-f]{7,40}|\?)/;
const HEX = /^[0-9a-f]{7,40}$/;

// Ticket t's PR as the pass reads its review (undraft.mjs verdictAtHead, against the repo's Clean review
// verdict row): { at, head, sha, clean, left, why }. `at`: the review is for the head; `left`: [count, n]
// for each count that keeps it from clean; `why`: the pass's reason where it names no counts. null with
// no reads, PR or verdict logins, where the PR cannot be read, or where no review is posted.
function readNow(r, t, reads) {
  const logins = repoVerdictLogins(r.slug);
  if (!reads || t?.result?.pr == null || !logins) return null;
  let pr = null;
  try { pr = reads.pr(r, t.result.pr, ',reviews')?.v; } catch { return null; }
  const head = String(pr?.headRefOid ?? '');
  if (!head) return null;
  const row = String(repoConfigValue(r.slug, 'clean-verdict') ?? '').trim();
  const { v } = verdictAtHead(pr.reviews, logins, head, /^(todo|none)?$/i.test(row) ? DESK_REVIEW_CLEAN : row);
  if (v.clean) return { at: true, head, clean: true, left: [] };
  if (v.settle) {
    const left = (/not clean \(([^)]*)\)/.exec(v.why)?.[1] ?? '').split(/\s+/).map((p) => p.split('=')).map(([k, n]) => [k, Number(n)]).filter(([, n]) => n > 0);
    return { at: true, head, clean: false, left, why: v.why };
  }
  const m = OFF_HEAD.exec(String(v.why ?? ''));
  return m ? { at: false, sha: m[1], head, clean: false, left: [] } : null;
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

// Ticket t's draft held, by its undraft record `u`, on a review read off its head, as GitHub has it now
// (readNow), or as the record has it where GitHub cannot be read. null for a draft held on anything else.
export function offHeadNow(r, t, u, reads) {
  const m = OFF_HEAD.exec(String(u?.why ?? ''));
  if (!m) return null;
  return readOnce(r, t, reads) ?? { at: false, sha: m[1], head: m[2], clean: false, left: [] };
}

// The words for each count a verdict leaves, one and many.
const WORDS = { gaps: ['requirement gap', 'requirement gaps'], deferred: ['deferred item', 'deferred items'],
  unrefuted: ['finding no second reviewer has checked', 'findings no second reviewer has checked'],
  partial: ['part of the review that did not run', 'parts of the review that did not run'] };
// What a review at the head left, as `1 P0 and 2 P1 findings and 1 requirement gap`, and its kind: `fix`
// for P0 to P2 findings a worker fixes, `settle` for gaps or deferrals the person says how to settle, and
// `review` for a review that did not finish (unrefuted or partial alone), which only another review clears.
// Unrefuted findings are counted among the P findings already, so they are named only without them.
function foundWords(left) {
  const ps = left.filter(([k]) => /^p\d$/.test(k)), total = ps.reduce((s, [, n]) => s + n, 0);
  const rest = left.filter(([k]) => WORDS[k] && !(k === 'unrefuted' && total));
  const what = andList([...(ps.length ? [`${andList(ps.map(([k, n]) => `${n} ${k.toUpperCase()}`))} finding${total === 1 ? '' : 's'}`] : []),
    ...rest.map(([k, n]) => `${n} ${WORDS[k][n === 1 ? 0 : 1]}`)]);
  const count = total + rest.reduce((s, [, n]) => s + n, 0);
  const kind = total ? 'fix' : rest.some(([k]) => k === 'gaps' || k === 'deferred') ? 'settle' : what ? 'review' : 'settle';
  return { what: what || 'items its review does not read as clean', kind, it: count === 1 ? 'it' : 'them' };
}
const gone = (it) => `the review of its new head then says whether ${it === 'it' ? 'it is' : 'they are'} gone`;

// The need for a draft offHeadNow read (`now`; null gives null), n being `PR #<n>`. `step()` is what to
// do while its review is still off the head, the pass's recorded action in the person's words. Only that
// off-head need names commits, both of them; every other PR item names none.
export function offHeadNeed(n, now, step) {
  if (!now) return null;
  if (!now.at) {
    const of = HEX.test(now.sha) ? `commit ${now.sha.slice(0, 7)}` : 'a commit desk cannot read';
    return `${n} is a draft, and its newest review is for ${of}, not its head${HEX.test(now.head) ? ` ${now.head.slice(0, 7)}` : ''}. ${step()}; the next pass then picks it up.`;
  }
  if (now.clean) return `${n} is a draft, and its review at its head is clean. Nothing is needed from you for it; the next pass takes it out of draft once nothing else holds it.`;
  const { what, kind, it } = foundWords(now.left);
  const then = `${gone(it)}, and the next pass takes it out of draft once that review is clean`;
  if (kind === 'fix') return `${n} is a draft, and its code review at its head found ${what}. A worker on the PR can fix ${it}: send it back to one with resume, saying what to fix; ${then}.`;
  if (kind === 'settle') return `${n} is a draft, and its code review at its head left ${what}. Say how to settle ${it} with resume; a worker on the PR carries out your call, and ${then}.`;
  return `${n} is a draft, and its code review at its head did not finish: it left ${what}. ${step()}; the next pass then picks it up.`;
}

// The recommended action for such a draft whose review at its head left findings or gaps: a worker on the
// PR, sent with resume. null for any other draft, whose item keeps its own actions.
export function offHeadResume(now) {
  if (!now?.at || now.clean) return null;
  const { what, kind, it } = foundWords(now.left);
  if (kind === 'review') return null;
  return ['resume', `its review at its head ${kind === 'fix' ? 'found' : 'left'} ${what}, which ${kind === 'fix' ? `a worker can fix: resume "<instruction>" sends ${it} to a worker on the PR` : `a worker carries out once you say how: resume "<instruction>" sends your call to a worker on the PR`}, and ${gone(it).replace(' then ', ' ')}`];
}
