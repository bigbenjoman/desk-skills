// A ready PR red on a review gate §4 State checks lists as `approval` that did not fail for want of an
// approval: its error line counts the findings or requirement gaps of the review at the head (gate.mjs
// countedIn), or says the review of one account is missing there (reviewFrom). What it counts goes to the
// review fix desk's own review gets (fix-tries.mjs reviewFix), whichever account posted the review. Where
// desk's own verdict at the head is clean and the gate reads another account's alone, no try of desk's
// turns it green, and the item says whose review is missing. pass/fix-tries.mjs asks these.
import { acceptOnly } from './accept-gaps.mjs';
import {
  errorLinesOf,
  externalOpens,
  gapsAlone,
  gapsLeftSaid,
  headVerdict,
  nothingToWork,
  openFindings,
  personGapsIn,
  postsAt,
  reviewGaps,
  SETTLE_IT,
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
  const review = [...external, counted, ...reviewerVerdicts(s, gate, { head, reviews, handle, reviewers }).opens.map((x) => x.review)].find(leaves);
  return { review: review && !loginIn(review.login, handle) ? { login: review.login, body: review.body } : null, missing: by?.counts.gaps > 0 && !leaves(counted) ? by.name : null };
}

// The tries whose worker works a review's findings or gaps, or the person's call on them.
const WORKS_REVIEW = new Set(['review', 'gaps', 'instruction', 'diagnosis']);
const workedAt = (t, head) => [t.fix?.finished ? t.fix : null, ...(t.fix_tries ?? [])].some((x) => x && x.head === head && !x.withdrawn && !x.refunded && WORKS_REVIEW.has(x.kind));
const clean = (v, head) => verdictAt(v, head, markerClean(v)).clean;
// The accounts a gate reads: the one its line names, else §4 Gate reviewers'; [] where neither says, which
// is any account (the row's `any`).
const readBy = (gate, reviewers) => { const named = reviewFrom(gate.line); return named ? [named] : String(reviewers ?? '').split(',').map((x) => x.trim()).filter(Boolean); };
// What every red review gate of `s`, a verdict check or an approval check, has at the head: { opens, passed }.
// Each gate's `review` is the latest verdict of the accounts it reads, `own` where desk posted it, or null with
// none; a gate that counts a review with no verdict marker has that one (countedReview).
// `opens`: every gate ({ name, line, counted, review, own }), whatever its line says or asks, whose review
// leaves a finding, deferral or gap (nothingToWork), once for each review it reads. Each may send a fix try, and
// every try sent beside them quotes them all (fix-tries.mjs quoteVerdicts).
// `passed`: the stuck call where every verdict check's review, and that of every approval check whose line says
// the verdict is missing, not clean, or counts what it leaves (`counted`), is another account's and clean, so
// their runs ended before those reviews and no review try is owed, else null.
// gate: { required, advisory, stateChecks }. `carried`: desk's verdict on an older head that still holds at this
// one ({ id, login, at, verdict, body }), read as the oldest there, or null.
export function reviewerVerdicts(s, gate, { head, reviews, handle, reviewers = null, carried = null }) {
  const at = [...(carried ? [carried] : []), ...verdictsAt(reviews, head)], lines = redLines(s, gate);
  const reads = (x) => {
    const read = readBy(x, reviewers), counts = countedIn(x.line);
    const review = at.findLast((r) => !read.length || loginIn(r.login, read))
      ?? (counts ? countedReview(counts, reviews, { head, reviewers: read.length ? read.join(',') : null }) : null);
    return { ...x, counted: !!counts, review, own: !!review && loginIn(review.login, handle) };
  };
  // An approval check is known by the line that names whose review it reads, else by its first.
  const red = (kind) => stateFailing(evaluateGate(s.checks ?? [], gate).failing, gate.stateChecks).filter((x) => x.kind === kind).map(({ name }) => {
    const own = lines.filter((x) => x.name === name);
    return reads({ name, line: (own.find((x) => reviewFrom(x.line)) ?? (kind === 'approval' ? own[0] : null))?.line ?? '' });
  });
  const said = lines.filter((x) => x.kind === 'approval' && (countedIn(x.line) || uncleanVerdict(x.line)));
  const gates = [...[...staleLines(lines), ...said].map(reads), ...red('verdict')];
  const seen = new Set();
  const opens = [...gates, ...red('approval')].filter((x) => {
    const key = x.review && !nothingToWork(x.review.verdict) ? JSON.stringify([x.name, x.review.login, x.review.id]) : null;
    return key && !seen.has(key) && seen.add(key);
  });
  if (!gates.length || gates.some((x) => x.own || !nothingToWork(x.review?.verdict))) return { opens, passed: null };
  const [{ name, review }] = gates;
  return { opens, passed: { call: 'stuck', act: 'checks', why: `its "${name}" check is red though ${review.login}'s latest verdict at its head ${short(head)} lists no finding, deferral or gap: re-run the check if its run started before that review` } };
}
// Every verdict the red review gates of `s` read at the head that leaves something open, for a try to quote:
// reviewerVerdicts' `opens` (`of`: its reviews), then those of the checks an outside reviewer's review clears
// (externalOpens, whose `clean` and `external(login)` these are).
export const openVerdicts = (s, gate, of, { clean, external }) => [...reviewerVerdicts(s, gate, of).opens, ...externalOpens(s, { ...gate, clean, external })];
// Whether a verdict quoted beside a try (quoteVerdicts), or as one, goes with its gaps' places: only under §3
// autopilot-judgement are those gaps the worker's to close.
// -> { workerMay }, the §3 grants that say which of them still are not, or null.
export const placesOn = ({ gapPlaces, judgement, workerMay }) => (gapPlaces && judgement === 'yes' ? { workerMay } : null);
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
// than as an approval. `personGaps`: every requirement gap is the person's (§3 autopilot-judgement is not yes), so a
// review that leaves gaps alone has them named.
export const countedStuck = (gate, review, personGaps = false) => ({ call: 'stuck', act: 'settle', why: `its "${gate.name}" check ${gate.line ? `says: ${gate.line}` : 'is red:'} ${review ? `${review.login}'s review at the head ${personGaps && gapsAlone(review.body) ? gapsLeftSaid(review.body) : 'lists nothing a fix worker may take'}` : 'No review at the head that desk can read lists it'}, ${SETTLE_IT}` });
