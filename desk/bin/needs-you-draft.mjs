// A draft's review as GitHub has it now, for needs-you's item on it. The pass records why a draft is held
// when it reads the PR (undraft.mjs verdictAt), and that record can outlive the review it read: a verdict
// it found off the head may since have been posted at the head. So before wording a draft held on an
// off-head verdict, needs-you reads the review again, as the pass does: at the head and not clean, the item
// names what it found and offers a worker to fix it, never another review; still off the head, it names
// both commits.
import { onUnlessOff } from './config-schema.mjs';
import { openVerdicts, placesOn } from './counted-gate.mjs';
import { repoConfigValue, repoConfigValues, repoDirs, repoGateReviewers, repoPermission, repoVerdictLogins } from './desk-env.mjs';
import { ghRepoOf } from './desk-q-model.mjs';
import { draftHoldNow, holdCmd, overWords, refOf } from './draft-hold.mjs';
import { UNFETCHED, acceptedGaps, personReviewFix, quoteVerdicts, relistFix, relistedAt, repoLevers, unlistedIn, unreadableIn, verdictReviewAt } from './fix-tries.mjs';
import { gapPlacesAt, gateRows, ticketCarryIn } from './gap-places.mjs';
import { evaluateGate, stateFailing } from './gate.mjs';
import { andList } from './needs-you-contract.mjs';
import { verdictHandle } from './pass/shared.mjs';
import { externalReview } from './review-threads.mjs';
import { DESK_REVIEW_CLEAN, parseVerdict, verdictAtHead } from './undraft.mjs';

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

// The places a fix on ticket t's PR takes its gap lists from (gap-places.mjs gapPlacesAt), from `v`, the PR
// as GitHub has it now with its base and reviews (null unread), and `accepted`, the gaps the person
// accepted there, where `v` holds its comments, `workerMay` the repo's §3 grants, and `personGaps`, whether every gap
// is the person's, §3 autopilot-judgement not being yes. null where config §3b "Review: gap place lists" is off.
export function gapPlacesOf(r, t, v) {
  if (!onUnlessOff(repoConfigValue(r.slug, 'gap-places'))) return null;
  const logins = repoVerdictLogins(r.slug);
  return { ...gapPlacesAt(t, v, { logins, carry: carryOf(r, t, v), gates: gatesOf(r) }), accepted: acceptedGaps(t, v, { logins }), workerMay: workerMayIn(r), personGaps: judgementOf(r) !== 'yes' };
}
const judgementOf = (r) => repoPermission(r.slug, 'autopilot-judgement');
const carryOf = (r, t, v) => ticketCarryIn(repoDirs(r.slug).root, t, v, () => repoLevers(r.slug));
const gatesOf = (r) => gateRows((id) => repoConfigValues(r.slug, id), () => repoGateReviewers(r.slug));
const workerMayIn = (r) => (row) => repoPermission(r.slug, row) === 'yes';

// The person's extra try `fix` on ticket t's PR, quoting in full every open verdict its red review gates read, as
// the pass's own tries do (fix-tries.mjs quoteVerdicts): { fix }, or { error } where one is red and the PR's
// reviews could not be read, as the try would then leave part of the verdict out. `read()` gives the PR as GitHub
// has it now with its base, reviews and comments, { v, err }, and is asked only where a review gate is red.
export function quoteOpenVerdicts(r, t, fix, read) {
  const s = t.pr_status, gates = gatesOf(r);
  const red = Number(s?.pr) === Number(t.result?.pr) ? stateFailing(evaluateGate(s.checks ?? [], gates).failing, gates.stateChecks).find((x) => ['verdict', 'approval', 'external'].includes(x.kind)) : null;
  if (!red) return { fix };
  const { v, err } = read();
  const head = v?.headRefOid;
  if (!head || !Array.isArray(v.reviews)) return { error: `its "${red.name}" check is red, and the review it reads could not be read from GitHub${err ? ` (${err})` : ''} to quote it in full, so nothing was sent and it stays on your list` };
  const logins = repoVerdictLogins(r.slug), handle = verdictHandle(t, t.result.pr, logins, v.reviews);
  // Desk's verdict on an older commit that still holds at the head, where it has none at the head itself.
  const from = verdictAtHead(v.reviews, handle, head, DESK_REVIEW_CLEAN, carryOf(r, t, v)).carried;
  const old = from ? verdictReviewAt(v.reviews, handle, from) : null;
  const carried = old ? { id: old.id, login: old.author?.login, at: null, verdict: parseVerdict(old.body), body: old.body } : null;
  const payload = { data: { repository: { pullRequest: { headRefOid: head, reviews: { nodes: v.reviews } } } } };
  const opens = openVerdicts({ ...s, head }, gates, { head, reviews: v.reviews, handle, reviewers: gates.reviewers, carried }, { clean: repoConfigValue(r.slug, 'clean-verdict'), external: (login) => externalReview(payload, login) });
  const places = placesOn({ gapPlaces: onUnlessOff(repoConfigValue(r.slug, 'gap-places')), judgement: judgementOf(r), workerMay: workerMayIn(r) });
  // A review gate blocks on P2s too, so none is said to be left out.
  const whole = fix.kind === 'review' ? { ...fix, all_p2: true } : fix;
  return { fix: quoteVerdicts({ call: 'requeue', fix: whole }, opens, () => acceptedGaps(t, v, { logins }), places).fix };
}

// The person's extra try at the review findings ticket t's stuck reason `why` quotes: { fix }, or { error }, why
// nothing is sent. `read`: quoteOpenVerdicts'.
export function personTry(r, t, why, read) {
  const pr = t.result.pr;
  const fix = personReviewFix(t, { pr, head: t.pr_status?.head, why, places: gapPlacesOf(r, t, read().v) });
  if (!fix) return { error: `PR #${pr}'s stuck reason quotes no review finding, so nothing was sent.` };
  const quoted = quoteOpenVerdicts(r, t, fix, read);
  return quoted.error ? { error: `PR #${pr}: ${quoted.error}.` } : quoted;
}

// A review's own page on GitHub, which the mirror's copy of it holds, or its PR's where that could not be read.
const linkOf = (r, t, reads, review) => review?.url || (review?.id && reads?.reviewUrl?.(r, review.id)) || `https://github.com/${ghRepoOf(r)}/pull/${t.result.pr}`;

// The need for a review desk still cannot read in full after a review worker posted it again (fix-tries.mjs
// relistFix), `unlisted` being what it lists nowhere. `lead` names the PR and what the review found.
const unreadableNeed = (lead, unlisted, link, listed = []) => `${lead}. The review lists nothing desk can read for ${unlisted}, even after a review worker posted it again: ${link}.${listed.length ? ` What it does list: ${listed.join('; ')}.` : ''} Read it there and say how to settle what it found; a worker on the PR carries out your call.`;
// The need for a review whose inline comments GitHub did not give.
const unfetchedNeed = (lead, link) => `${lead}. The review's inline comments could not be fetched from GitHub, so desk sends no worker for what only they may list. Read it on the PR, ${link}, or wait; the next pass tries GitHub again.`;

// Ticket t's draft, whose review (`review`, as draftReviewOf reads it) counts what desk cannot read in it:
// { need, desk, comments }. `need`: null for a review not fetched, or listing all it counts. `desk`: the
// need asks nothing of the person yet, as the next pass sends the review worker that posts it again, or
// reads GitHub again for the inline comments it did not give. `comments`: the inline comments, read only
// where the body does not list each P0 and P1; reads that ask GitHub for none (the mirror's) say what
// becomes of a finding only they hold. `gaps`: the gaps the review does list.
export function unreadableDraft(r, t, reads, review, lead, gaps = []) {
  const v = review && parseVerdict(review.body);
  if (!v) return { need: null };
  let comments;
  const at = { pr: t.result.pr, head: t.undraft?.sha ?? v.sha, verdict: v, body: review.body,
    comments: () => (comments ??= reads?.reviewComments ? reads.reviewComments(r, review.id) : []) };
  const unlisted = unlistedIn(at);
  const link = () => linkOf(r, t, reads, review);
  if (comments === null) return { desk: true, need: unfetchedNeed(lead, link()) };
  if (!unlisted) return { need: null, comments };
  if (relistedAt(t, at.head)) return { need: unreadableNeed(lead, unlisted, link(), gaps), comments };
  if (!relistFix(t, at)) return { need: null, comments };
  const inline = comments && !reads?.reviewComments ? ' If its inline comments list them, they go to a fix worker instead.' : '';
  return { desk: true, comments, need: `${lead}, but the review does not list with a file:line, or under a gaps heading, ${unlisted} its verdict counts: ${link()}. Nothing is needed from you yet; the next pass sends one review worker to post it again with each one listed.${inline}` };
}

// A ready PR's need where its stuck reason `why` says either (fix-tries.mjs unreadableCall, unfetchedCall),
// else null. `yours`: the need for the person's gaps the same reason names (withUnread), said after it.
export function unreadableStuck(r, t, reads, n, why, yours = '') {
  const unlisted = unreadableIn(why), lead = `${n}'s code review is not clean`;
  // The review may be another account's (a gate's counted one), so the PR is linked.
  if (why === UNFETCHED) return unfetchedNeed(lead, linkOf(r, t, reads, null));
  if (!unlisted) return null;
  let review = null;
  try { review = verdictReviewAt(reads?.pr(r, t.result.pr, ',reviews')?.v?.reviews, repoVerdictLogins(r.slug), t.stuck?.head); } catch { /* unread: the PR is linked */ }
  return `${unreadableNeed(lead, unlisted, linkOf(r, t, reads, review))}${yours ? ` It also left ${yours}` : ''}`;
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
  const { v } = verdictAtHead(pr.reviews, logins, head, /^(todo|none)?$/i.test(row) ? DESK_REVIEW_CLEAN : row, undefined, null, () => null);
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
