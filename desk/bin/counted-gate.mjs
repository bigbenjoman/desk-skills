// A ready PR red on a review gate §4 State checks lists as `approval` that did not fail for want of an
// approval: its error line counts the findings or requirement gaps of the review at the head (gate.mjs
// countedIn), or says the review of one account is missing there (reviewFrom). What it counts goes to the
// review fix desk's own review gets (fix-tries.mjs reviewFix), whichever account posted the review. Where
// desk's own verdict at the head is clean and the gate reads another account's alone, no try of desk's
// turns it green, and the item says whose review is missing. pass/fix-tries.mjs asks these.
import {
  openFindings,
  reviewGaps,
} from './fix-tries.mjs';
import {
  countedIn,
  evaluateGate,
  loginIn,
  reviewFrom,
  staleVerdict,
} from './gate.mjs';
import { parseVerdict } from './undraft.mjs';

const SEVS = ['P0', 'P1', 'P2'];
const short = (head) => String(head).slice(0, 9);
const n = (v) => Number(v) || 0;
const found = (v) => n(v?.p0) + n(v?.p1) + n(v?.p2);

// The error lines of PR status `s`'s red checks that hold it, each { name, line, kind }, `kind` its §4 State
// checks kind. gate: { required, advisory, stateChecks }.
function redLines(s, { required = [], advisory = [], stateChecks = [] }) {
  const failing = new Set(evaluateGate(s?.checks ?? [], { required, advisory }).failing.map((f) => f.name));
  const kinds = new Map(stateChecks.map((x) => [x.name, x.kind]));
  return (s?.checks ?? []).filter((c) => failing.has(c.name)).flatMap((c) => (c.errors ?? []).map((line) => ({ name: c.name, line, kind: kinds.get(c.name) ?? null })));
}
// The red approval gate of `s` whose error line counts findings or gaps: { name, line, counts }, or null.
export function countedGate(s, gate) {
  for (const x of redLines(s, gate)) {
    const counts = x.kind === 'approval' ? countedIn(x.line) : null;
    if (counts) return { name: x.name, line: x.line, counts };
  }
  return null;
}
// The red gate of `s` whose error line says the review verdict at the head is missing or stale, as fix-tries.mjs
// gateTry reads one: { name, line }, or null.
export const staleGate = (s, gate) => redLines(s, gate).find((x) => x.kind !== 'verdict' && x.kind !== 'external' && staleVerdict(x.line)) ?? null;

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
// A review of `head` with no verdict marker, its counts read from what its body lists.
function unmarkedAt(reviews, head) {
  return (reviews ?? []).filter((r) => r.author?.login && r.state !== 'DISMISSED' && r.commit?.oid === head && !parseVerdict(r.body)).map((r) => {
    const listed = openFindings(r.body, SEVS), of = (sev) => String(listed.filter((f) => f.sev === sev).length);
    return { id: r.id ?? null, login: r.author.login, at: r.submittedAt ?? null, body: r.body, verdict: { p0: of('P0'), p1: of('P1'), p2: of('P2'), gaps: String(reviewGaps(r.body).length) } };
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

// The tries whose worker works a review's findings or gaps, or the person's call on them.
const WORKS_REVIEW = new Set(['review', 'gaps', 'instruction', 'diagnosis']);
const workedAt = (t, head) => [t.fix?.finished ? t.fix : null, ...(t.fix_tries ?? [])].some((x) => x && x.head === head && !x.withdrawn && !x.refunded && WORKS_REVIEW.has(x.kind));
const clean = (v) => ['p0', 'p1', 'p2', 'deferred', 'gaps', 'unrefuted', 'partial'].every((k) => n(v[k]) === 0);
// The stuck call for a gate (`gate`, countedGate's or staleGate's) that reads only another account's review
// while desk's own verdict at the head is clean, or null. That account is the one the gate's line names, else
// §4 Gate reviewers', else the one that posted `review`, the review it counts. Where that account has a
// verdict at the head, only once a worker has worked the head and desk's clean verdict came after it.
// `handle`: the logins whose verdicts are desk's.
export function otherAccount(t, { gate, head, reviews, handle, reviewers = null, review = null }) {
  const at = verdictsAt(reviews, head), desk = at.findLast((x) => loginIn(x.login, handle));
  if (!gate || !desk || !clean(desk.verdict)) return null;
  const named = reviewFrom(gate.line);
  const who = named ? [named] : reviewers ? String(reviewers).split(',').map((x) => x.trim()).filter(Boolean) : review ? [review.login] : [];
  if (!who.length || who.some((l) => loginIn(l, handle))) return null;
  const theirs = review ?? at.findLast((x) => loginIn(x.login, who));
  if (theirs && !(workedAt(t, head) && Date.parse(desk.at) > Date.parse(theirs.at))) return null;
  const them = who.join(' or ');
  return { call: 'stuck', act: 'review', why: `its "${gate.name}" check counts only ${them}'s review, and the clean verdict at its head ${short(head)} is ${desk.login}'s, which it does not count: what is missing is ${theirs ? `a fresh review of that head from ${them}, whose last one there is not clean` : `${them}'s review of that head`}, so ask ${them} for it` };
}
// The stuck call for a counted gate nothing was sent for, in the gate's own words rather than as an approval.
export const countedStuck = (gate, review) => ({ call: 'stuck', act: 'settle', why: `its "${gate.name}" check says: ${gate.line} ${review ? `${review.login}'s review at the head lists nothing a fix worker may take` : 'No review at the head that desk can read lists it'}, so settle it on the PR, or ask for a fresh review of the head` });
