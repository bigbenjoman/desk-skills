// A ready PR red on a review gate §4 State checks lists as `approval` that did not fail for want of an
// approval: its error line counts the findings or requirement gaps of the review at the head (gate.mjs
// countedIn), or says the review of one account is missing there (reviewFrom). What it counts goes to the
// review fix desk's own review gets (fix-tries.mjs reviewFix), whichever account posted the review. Where
// desk's own verdict at the head is clean and the gate reads another account's alone, no try of desk's
// turns it green, and the item says whose review is missing. pass/fix-tries.mjs asks these.
import { acceptOnly } from './accept-gaps.mjs';
import {
  errorLinesOf,
  headVerdict,
  nothingToWork,
  openFindings,
  personGapsIn,
  postsAt,
  reviewGaps,
  staleLines,
} from './fix-tries.mjs';
import {
  countedIn,
  evaluateGate,
  loginIn,
  reviewFrom,
  stateFailing,
  uncleanVerdict,
} from './gate.mjs';
import {
  markerClean,
  parseVerdict,
  verdictAt,
} from './undraft.mjs';

const SEVS = ['P0', 'P1', 'P2'];
const short = (head) => String(head).slice(0, 9);
const n = (v) => Number(v) || 0;
const found = (v) => n(v?.p0) + n(v?.p1) + n(v?.p2);

// The error lines of PR status `s`'s red checks that hold it (errorLinesOf). gate: { required, advisory, stateChecks }.
const redLines = (s, gate) => errorLinesOf(s, evaluateGate(s.checks ?? [], gate), gate);
// The red approval gate of `s` whose error line counts findings or gaps: { name, line, counts }, or null.
export function countedGate(s, gate) {
  for (const x of redLines(s, gate)) {
    const counts = x.kind === 'approval' ? countedIn(x.line) : null;
    if (counts) return { name: x.name, line: x.line, counts };
  }
  return null;
}
// The red gate of `s` whose error line says the review verdict at the head is missing or stale: { name, line }, or null.
export const staleGate = (s, gate) => staleLines(redLines(s, gate))[0] ?? null;

// Each account's latest review with a verdict at `head`, oldest first: { id, login, at, verdict, body }.
// `reviews`: the PR's, oldest first. A dismissed one stands for nothing.
function verdictsAt(reviews, head) {
  const last = new Map();
  for (const r of reviews ?? []) {
    const verdict = parseVerdict(r.body), login = r.author?.login;
    if (!login || r.state === 'DISMISSED' || !verdict?.sha || !String(head).startsWith(verdict.sha)) continue;
    last.delete(login);
    last.set(login, { id: r.id ?? null, login, at: r.submittedAt ?? null, verdict, body: r.body });
  }
  return [...last.values()];
}
// A review of `head` with no verdict marker, its counts read from what its body lists. One its account
// followed with a verdict there is left out: that verdict stands for it.
function unmarkedAt(reviews, head) {
  const followed = (r, i) => verdictsAt((reviews ?? []).slice(i + 1), head).some((x) => loginIn(x.login, r.author.login));
  return (reviews ?? []).filter((r, i) => r.author?.login && r.state !== 'DISMISSED' && r.commit?.oid === head && !parseVerdict(r.body) && !followed(r, i)).map((r) => {
    const listed = openFindings(r.body, SEVS), of = (sev) => String(listed.filter((f) => f.sev === sev).length);
    return { id: r.id ?? null, login: r.author.login, at: r.submittedAt ?? null, body: r.body, verdict: { sha: head, p0: of('P0'), p1: of('P1'), p2: of('P2'), gaps: String(reviewGaps(r.body).length) } };
  });
}
// The review at `head` that a gate's `counts` (countedIn) are of: the latest whose own counts are the same,
// else the latest with anything open of the kind counted (a gate may leave out a finding it reads as
// settled). `reviewers`: §4 Gate reviewers' logins, where the row names them, the only ones it can be. Null for none.
export function countedReview(counts, reviews, { head, reviewers = null }) {
  const open = (x) => (counts.findings > 0 && found(x.verdict) > 0) || (counts.gaps > 0 && n(x.verdict.gaps) > 0);
  const same = (x) => found(x.verdict) === counts.findings && n(x.verdict.gaps) === counts.gaps && ['p0', 'p1', 'p2'].every((k) => counts[k] == null || counts[k] === n(x.verdict[k]));
  const mayBe = (xs) => xs.filter((x) => open(x) && (!reviewers || loginIn(x.login, reviewers)));
  const marked = mayBe(verdictsAt(reviews, head));
  return marked.findLast(same) ?? marked.at(-1) ?? mayBe(unmarkedAt(reviews, head)).at(-1) ?? null;
}
// The review at `head` that the pass works in place of desk's own where it leaves gaps, read off the red
// checks of PR status `s` in the order the pass takes them (pass/fix-tries.mjs): the outside reviewer's a
// check of kind external reads (headVerdict), the one a gate's error line counts, and the one any other red
// review gate has open (reviewerVerdicts). -> { review: { login, body } | null, missing }: `missing` is the gate that counts
// gaps which no review read here leaves, else null. A login of `handle`'s is desk's own, whose review the
// caller reads itself. A status of another head says nothing of this one.
export function otherGapReview(s, reviews, { head, handle, required = [], advisory = [], stateChecks = [], reviewers = null }) {
  if (!head || s?.head !== head) return { review: null, missing: null };
  const gate = { required, advisory, stateChecks };
  const red = stateFailing(evaluateGate(s.checks ?? [], gate).failing, stateChecks);
  const leaves = (x) => !!x && (n(parseVerdict(x.body)?.gaps) > 0 || reviewGaps(x.body).length > 0);
  const external = red.filter((x) => x.kind === 'external').map(({ login }) => ({ login, body: headVerdict({ head, posts: postsAt(reviews, login, head) })?.body }));
  const by = countedGate(s, gate), counted = by && countedReview(by.counts, reviews, { head, reviewers });
  const review = [...external, counted, reviewerVerdicts(s, gate, { head, reviews, handle, reviewers }).open?.review].find(leaves);
  return { review: review && !loginIn(review.login, handle) ? { login: review.login, body: review.body } : null, missing: by?.counts.gaps > 0 && !leaves(counted) ? by.name : null };
}

// The tries whose worker works a review's findings or gaps, or the person's call on them.
const WORKS_REVIEW = new Set(['review', 'gaps', 'instruction', 'diagnosis']);
const workedAt = (t, head) => [t.fix?.finished ? t.fix : null, ...(t.fix_tries ?? [])].some((x) => x && x.head === head && !x.withdrawn && !x.refunded && WORKS_REVIEW.has(x.kind));
const clean = (v, head) => verdictAt(v, head, markerClean(v)).clean;
// The accounts a gate reads: the one its line names, else §4 Gate reviewers'; [] where neither says, which
// is any account (the row's `any`).
const readBy = (gate, reviewers) => { const named = reviewFrom(gate.line); return named ? [named] : String(reviewers ?? '').split(',').map((x) => x.trim()).filter(Boolean); };
// What every red review gate of `s` has at the head, however its line words it: a verdict check's, and an
// approval check's whose line says the verdict is missing, not clean, or counts what it leaves (`counted`).
// Each gate's `review` is the latest verdict of the accounts it reads, `own` where desk posted it, or null
// with none: { open, passed }. `open`: the first gate ({ name, line, counted, review, own }) whose review
// leaves a finding, deferral or gap (nothingToWork), or null. `passed`: the stuck call where every one's is
// another account's and clean, so their runs ended before those reviews and no review try is owed, else null.
// `quote`: the red verdict and approval checks, whatever their lines say, whose verdict leaves one of those,
// for every fix try sent beside them to quote (fix-tries.mjs quoteVerdicts).
// gate: { required, advisory, stateChecks }.
export function reviewerVerdicts(s, gate, { head, reviews, handle, reviewers = null }) {
  const at = verdictsAt(reviews, head), lines = redLines(s, gate);
  const reads = (x) => {
    const read = readBy(x, reviewers);
    const review = at.findLast((r) => !read.length || loginIn(r.login, read)) ?? null;
    return { ...x, counted: !!countedIn(x.line), review, own: !!review && loginIn(review.login, handle) };
  };
  const red = (kinds) => stateFailing(evaluateGate(s.checks ?? [], gate).failing, gate.stateChecks).filter((x) => kinds.includes(x.kind))
    .map(({ name }) => reads({ name, line: lines.find((x) => x.name === name && reviewFrom(x.line))?.line ?? '' }));
  const said = lines.filter((x) => x.kind === 'approval' && (countedIn(x.line) || uncleanVerdict(x.line)));
  const gates = [...[...staleLines(lines), ...said].map(reads), ...red(['verdict'])];
  const leaves = (x) => x.review && !nothingToWork(x.review.verdict);
  const open = gates.find(leaves) ?? null, quote = red(['verdict', 'approval']).filter(leaves);
  if (!gates.length || gates.some((x) => x.own || !nothingToWork(x.review?.verdict))) return { open, quote, passed: null };
  const [{ name, review }] = gates;
  return { open, quote, passed: { call: 'stuck', act: 'checks', why: `its "${name}" check is red though ${review.login}'s latest verdict at its head ${short(head)} lists no finding, deferral or gap: re-run the check if its run started before that review` } };
}
// The stuck call for a gate (`gate`, countedGate's or staleGate's) that reads only another account's review
// while desk's own verdict at the head is clean, or null. That account is the one the gate's line names, else
// §4 Gate reviewers', else the one that posted `review`, the review it counts. Where that account has a
// verdict at the head, only once a worker has worked the head and desk's clean verdict came after it.
// `handle`: the logins whose verdicts are desk's.
export function otherAccount(t, { gate, head, reviews, handle, reviewers = null, review = null }) {
  const at = verdictsAt(reviews, head), desk = at.findLast((x) => loginIn(x.login, handle));
  if (!gate || !desk || !clean(desk.verdict, head)) return null;
  const read = readBy(gate, reviewers);
  const who = read.length ? read : review ? [review.login] : [];
  if (!who.length || who.some((l) => loginIn(l, handle))) return null;
  const theirs = review ?? at.findLast((x) => loginIn(x.login, who));
  if (theirs && !(!clean(theirs.verdict, head) && workedAt(t, head) && Date.parse(desk.at) > Date.parse(theirs.at))) return null;
  const them = who.join(' or ');
  return { call: 'stuck', act: 'review', why: `its "${gate.name}" check counts only ${them}'s review, and the clean verdict at its head ${short(head)} is ${desk.login}'s, which it does not count: what is missing is ${theirs ? `a fresh review of that head from ${them}, whose last one there is not clean` : `${them}'s review of that head`}, so ask ${them} for it` };
}
// The stuck call `call` for the gaps of `review`, posted by an account that is not desk's, where the person can
// settle one only by accepting it: an acceptance is recorded on desk's own review alone (fix-tries.mjs
// acceptedFix), which this gate does not count, so what clears the gate is that account's fresh review. Any
// other call is returned as it is.
export function outsideGaps(call, gate, review) {
  if (call?.call !== 'stuck' || !personGapsIn(call.why).some(acceptOnly)) return call;
  return { call: 'stuck', act: 'review', why: `its "${gate.name}" check counts gaps in ${review.login}'s review, and accepting one on the PR does not clear it: ${call.why}. Tell ${review.login} your call on each, and ask for a fresh review of the head` };
}
// The stuck call for a red review gate nothing was sent for, in the gate's own words, where it has any, rather
// than as an approval.
export const countedStuck = (gate, review) => ({ call: 'stuck', act: 'settle', why: `its "${gate.name}" check ${gate.line ? `says: ${gate.line}` : 'is red:'} ${review ? `${review.login}'s review at the head lists nothing a fix worker may take` : 'No review at the head that desk can read lists it'}, so settle it on the PR, or ask for a fresh review of the head` });
