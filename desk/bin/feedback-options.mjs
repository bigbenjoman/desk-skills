// A needs-you item for review feedback the fix tries left open: what the feedback says, and
// the options that settle it, each one carried out by desk. needs-you.mjs itemOf builds the item from
// these, and record carries out the one the person picks:
//
//   fix       sends a worker on the PR one more feedback try (fix-tries.mjs personFeedbackFix)
//   reply     posts the person's reply on the finding's thread and resolves it, or, for a finding in a
//             review body with no thread, posts it as a PR comment quoting the finding
//   accept    the same, with an accepted-as-built reply
//   hand <x>  posts a PR comment @-mentioning x with what is needed, and requests x's review on GitHub;
//             on a PR held only by a person's approval (approvalHand), what it asks for is that approval
//
// The findings come from the last feedback try on the PR, which quotes each thread and the review body
// whole; else from the stuck reason or the merge note. A review body is quoted, never named by its label.
import {
  ACCEPT_TEXT,
  HAND_END,
} from './accept-gaps.mjs';
import {
  BODY_LABEL as LABEL,
  bodyQuote,
  cleanApprovalText,
  personFeedbackFix,
} from './fix-tries.mjs';

const one = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
// A GitHub login: letters, digits and single hyphens, at most 39 characters.
const LOGIN = /^[A-Za-z\d](?:[A-Za-z\d]|-(?=[A-Za-z\d])){0,38}$/;
export const isLogin = (s) => LOGIN.test(String(s ?? ''));

// The reasons a PR is held or stuck on open review feedback: the stuck reason's form (fix-tries.mjs
// feedbackFix) and the merge driver's note (`review feedback: …`, desk-q prWhy code feedback).
export const STUCK_FEEDBACK = /^review feedback still open[^:]*: (.+)$/;
const CHANGES_ONLY = /^changes requested, which only the reviewer clears/;

// A stuck reason's named findings, split on its `; ` and joined again where a finding's own text holds
// one: a part that opens no finding, or one after a quoted first line not yet closed. A quote inside the
// line is never escaped, so its count proves nothing, and a part opens a finding only where it starts
// as threadLine, bodyItems or bodyQuote writes one: `path:line "…"`, `path:line`, a path holding a `/` or
// `.` before its quote (a file-level thread), a PR-level thread, a body's label, or a body's quote. A
// word before a quote (`call "bar"`) is the line's own text, not a place.
const OPENS = /^(?:"|a PR-level thread(?: "|$)|\S+'s review body\b|the review body\b|[^\s"]+:\d+(?: "|$)|[^\s":]*[./][^\s"]* ")/;
const OPEN_QUOTE = (s) => /^(?:"|a PR-level thread "|[^\s"]+ ")/.test(s) && !s.endsWith('"');
export function reasonParts(named) {
  const out = [];
  for (const p of String(named ?? '').split('; ')) {
    const prev = out.at(-1);
    if (prev != null && (OPEN_QUOTE(prev) || !OPENS.test(p))) out[out.length - 1] = `${prev}; ${p}`;
    else out.push(p);
  }
  return out.map(one).filter(Boolean);
}

// The findings ticket `t`'s open feedback names, each { id, text, body, whole, login }: the threads and
// review-body findings its feedback try on PR `pr` quoted, else what `why` (its stuck reason, or the
// merge note's text) names by text. -> { findings, changes, reviewer, source }: `changes` where the only
// thing open is a review requesting changes, `reviewer` the outside reviewer the try read, or null, and
// `source` where the findings were read: the `try`, the stuck `reason`, or the merge `note` (its first thread).
export function feedbackFindings(t, { pr, why = '', note = '' } = {}) {
  const f = t?.fix?.kind === 'feedback' && Number(t.fix.pr) === Number(pr) ? t.fix : null;
  const reviewer = f?.external?.login ?? LABEL.exec(String(why).split(' — ')[1] ?? '')?.[1] ?? null;
  const m = STUCK_FEEDBACK.exec(one(why));
  if (m && CHANGES_ONLY.test(m[1])) return { findings: [], changes: true, reviewer };
  if (f?.threads?.length) {
    // A body's listed findings say what it holds, so the body whole is named only where it lists none.
    const listed = f.threads.some((x) => x.body && !x.whole);
    return { changes: false, reviewer, source: 'try', findings: f.threads.filter((x) => one(x.text) && !(x.whole && listed)).map((x) => ({ id: x.id ?? null, text: one(x.text),
      ...(x.body ? { body: true } : {}), ...(x.whole ? { whole: true } : {}), login: LABEL.exec(one(x.text))?.[1] ?? reviewer })) };
  }
  // The stuck reason names them after its dash, `; `-joined: a thread as threadLine does, a review body's
  // finding by its label, the body whole by its quote (or, in an older reason, by its label alone, which
  // `label` marks for the listing to read).
  if (m) {
    const named = m[1].includes(' — ') ? m[1].slice(m[1].indexOf(' — ') + 3) : '';
    return { changes: false, reviewer, source: 'reason', findings: reasonParts(named).map((text) => {
      const label = /^(\S+)'s review body$|^the review body$/.exec(text);
      if (label) return { id: null, text, body: true, whole: true, label: true, login: label[1] ?? reviewer };
      if (/^".*"$/.test(text)) return { id: null, text, body: true, whole: true, login: reviewer };
      const lab = LABEL.exec(text);
      if (lab) return { id: null, text, body: true, login: lab[1] ?? reviewer };
      return { id: null, text, login: reviewer };
    }) };
  }
  // The merge note: `<n> unresolved thread(s) on a <colour> PR, first <thread>`.
  const first = /, first (.+)$/.exec(one(note))?.[1];
  return { changes: false, reviewer, source: 'note', findings: first ? [{ id: null, text: first, login: null }] : [] };
}

// Whether review feedback stuck reason `why` names nothing but clean approvals: review bodies quoted whole
// that list nothing to fix and say so outright (fix-tries.mjs cleanApprovalText). No feedback is open
// then, so none is listed: what holds the PR is a person's approval its review gate asks (needs-you
// approvalAsk), or a check that ran before the approval. Never where the review requested changes or its
// try recorded any decision but an approval, nor for a body named by its label alone or quoted cut,
// whose text was not read whole.
export function approvalOnly(t, why) {
  const m = STUCK_FEEDBACK.exec(one(why));
  if (!m || /\bchanges requested\b/.test(m[1].split(' — ')[0])) return false;
  const f = t?.fix?.kind === 'feedback' && Number(t.fix.pr) === Number(t?.result?.pr) ? t.fix : null;
  if (f?.decision && f.decision !== 'APPROVED') return false;
  const read = feedbackFindings(t, { pr: t?.result?.pr, why: one(why) });
  return !read.changes && read.findings.length > 0
    && read.findings.every((x) => x.whole && !x.label && !(read.source === 'reason' && x.text.endsWith('…"')) && cleanApprovalText(x.text));
}

// The hand option on a PR held only by a person's approval (needs-you approvalAsk): the §4 People code
// reviewer is asked for it, never `me` (§1 GitHub handle). [] where the row names no other login.
export function approvalHand({ me = null, codeReviewer = null } = {}) {
  const h = handTarget([], { me, codeReviewer });
  return h ? [[`hand ${h.login}`, null, `@${h.login} is the code reviewer: hand posts a PR comment asking @${h.login} for that approval and requests their review on GitHub, and the PR stays here until their approval clears it`]] : [];
}
// What hand posts for that approval: what it is for, in the item's words (`why`), and no review quoted.
export const approvalHandBody = (login, pr, why) => `@${login}, PR #${pr} waits on your approval: ${one(why)}. No code change clears it, only an approving review on GitHub at its latest commit. Please review and approve it.\n\n${HAND_END}`;

// A finding as the item names it: a thread by its path, line and first line; a review body's finding as
// that review's; the body whole by its quoted text.
export function findingText(x) {
  const who = x.login ? `${x.login}'s review` : 'the review';
  if (x.whole) return x.label ? `${who} (its text was not recorded: open the PR to read it)` : `${who}: ${/^".*"$/.test(x.text) ? x.text : bodyQuote(x.text)}`;
  if (x.body) return `${who}: ${x.text.replace(LABEL, '')}`;
  return x.text;
}
// The findings in one line, numbered where there is more than one, as reply's `<n>:` picks them.
export const findingsLine = (findings) => (findings.length === 1 ? findingText(findings[0])
  : findings.map((x, i) => `(${i + 1}) ${findingText(x)}`).join('; '));

// A GitHub login a §4 People row names: `@login` or `Name (login)`, the login in backticks or not, after the
// word GitHub or not, and the brackets escaped or not. null for none.
export function peopleLogin(row) {
  const s = String(row ?? '');
  const m = /@([A-Za-z\d-]+)/.exec(s) ?? /\(\s*(?:GitHub(?![A-Za-z\d-])[:\s]*)?`?([A-Za-z\d-]+)`?\s*\\?\)/i.exec(s);
  return m && isLogin(m[1]) && !/^github$/i.test(m[1]) ? m[1] : null;
}
// A §4 People row's text: its value `v`, or, where that names no login, its cell as written (`cell()`) up to the
// last login in brackets there, less the backticks. In `Name` (GitHub `login`) the brackets read as a note, and
// not as the value.
const LOGIN_NOTE = /\(\s*(?:GitHub(?![A-Za-z\d-])[:\s]*`?@?[A-Za-z\d-]+`?|`@?[A-Za-z\d-]+`|@[A-Za-z\d-]+)\s*\\?\)/gi;
export function peopleText(v, cell) {
  if (v == null || peopleLogin(v)) return v;
  const whole = String(cell() ?? ''), last = [...whole.matchAll(LOGIN_NOTE)].at(-1);
  return last ? whole.slice(0, last.index + last[0].length).replace(/`/g, '').trim() : v;
}
// The person to hand the step to: one a review body's own text @-mentions (the reviewer waits on them),
// else the §4 People code reviewer's login; never the reviewer itself or `me` (§1 GitHub handle).
// -> { login, from: 'review' | 'people' } | null.
export function handTarget(findings, { reviewer = null, me = null, codeReviewer = null } = {}) {
  const not = new Set([reviewer, me].filter(Boolean).map((x) => x.toLowerCase()));
  for (const x of findings.filter((y) => y.body)) {
    for (const m of String(x.text).matchAll(/(?<![\w`/.@-])@([A-Za-z\d][A-Za-z\d-]*)/g)) {
      if (isLogin(m[1]) && !not.has(m[1].toLowerCase())) return { login: m[1], from: 'review' };
    }
  }
  const p = peopleLogin(codeReviewer);
  return p && !not.has(p.toLowerCase()) ? { login: p, from: 'people' } : null;
}

// The login whose review requested changes, the latest such review on the PR (`reviews()`, GitHub's
// reviews), else `reviewer`; never `me`. null for none.
export function changesBy({ reviewer = null, me = null, reviews = null } = {}) {
  const not = (l) => !isLogin(l) || (me && l.toLowerCase() === String(me).toLowerCase());
  const last = (reviews?.() ?? []).filter((v) => v?.state === 'CHANGES_REQUESTED').at(-1)?.author?.login;
  if (last && !not(last)) return last;
  return reviewer && !not(reviewer) ? reviewer : null;
}

// The options for open feedback on PR `pr`, recommended one first: [name, why, note] as itemOf's are.
// `hand` from handTarget. A body that only waits on another person's review, or changes requested with
// nothing left to fix, recommends handing it to them; findings in the code recommend fix.
export function feedbackActions({ pr, findings, changes, hand }) {
  const n = `PR #${pr}`;
  const it = findings.length === 1 ? 'it' : 'them';
  const waits = !!hand && (changes || (hand.from === 'review' && findings.length > 0 && findings.every((x) => x.whole)));
  const fixWhy = `a worker can change the code ${findings.length === 1 ? 'the finding points' : 'each finding points'} at: fix sends ${it} to a worker on ${n} for one more try, desk replies on and resolves each thread it fixed, and the review of its new head says whether ${it} ${findings.length === 1 ? 'is' : 'are'} gone`;
  const fix = findings.length ? [['fix', ...(waits ? [null, fixWhy.replace(/^a worker can/, 'if a code change settles it, a worker can')] : [fixWhy])]] : [];
  const pick = findings.length > 1 ? ', naming the finding by its number first (reply "2: <text>")' : '';
  const reply = findings.length ? [['reply', null, `reply "<text>" posts your reply on the finding's thread and resolves it${pick}; a finding in a review body has no thread, so it goes in a PR comment quoting the finding`]] : [];
  const accept = findings.length ? [['accept', null, `posts "accepted as built" on ${findings.length === 1 ? "the finding's thread" : "each finding's thread (accept \"<n>\" takes one)"} and resolves it, or a PR comment quoting a finding with no thread`]] : [];
  const handWhy = hand && `${changes ? (hand.from === 'changes' ? `@${hand.login} requested changes, which only their own review clears` : 'only a reviewer clears a review that requested changes') :hand.from === 'review' ? `the review waits on @${hand.login}, which no code change settles` : `@${hand.login} is the code reviewer`}: hand posts a PR comment asking @${hand.login} for what is needed and requests their review on GitHub, and the PR stays here until their review clears it`;
  const handOpt = hand ? [[`hand ${hand.login}`, ...(waits ? [handWhy] : [null, handWhy.replace(/^[^:]+: /, '')])]] : [];
  return waits ? [...handOpt, ...fix, ...reply, ...accept] : [...fix, ...reply, ...accept, ...handOpt];
}

// An open PR's item where it is held or stuck on review feedback its fix tries left: { need, findings,
// all (its findings are a merge note's first thread only), hand, actions }, or null for any other PR. ctx: { why (its stuck reason), note (the merge note's text,
// where the merge driver holds it for feedback), repaired (how the need says desk's repairs failed),
// then (what follows the person's step, for a stuck PR), me (§1 GitHub handle), codeReviewer (§4 People
// row), reviews() -> the PR's reviews from GitHub, or null with no reads }.
export function feedbackItem(t, { why = '', note = null, repaired, then, me = null, codeReviewer = null, reviews = null }) {
  const pr = t.result.pr;
  const stuckOn = STUCK_FEEDBACK.test(why);
  if ((!stuckOn && note == null) || (stuckOn && approvalOnly(t, why))) return null;
  const read = feedbackFindings(t, { pr, why: stuckOn ? why : '', note: note ?? '' });
  // A review body a stuck reason named by its label alone is quoted from that reviewer's latest review with any text.
  let got;
  const bodyOf = (x) => {
    got ??= reviews?.() ?? [];
    const body = got.filter((v) => one(v?.body) && (!x.login || String(v.author?.login ?? '').toLowerCase() === x.login.toLowerCase())).at(-1)?.body;
    return body ? { ...x, label: false, text: `${x.login ? `${x.login}'s` : 'the'} review body: ${one(body)}` } : x;
  };
  const findings = read.findings.map((x) => (x.label && reviews ? bodyOf(x) : x));
  // Changes requested are cleared only by the review of whoever requested them, so the step is handed to
  // them, read from the PR's reviews (else the reviewer the try read), before §4 People's code reviewer.
  const changer = read.changes ? changesBy({ reviewer: read.reviewer, me, reviews: reviews ? () => (got ??= reviews() ?? []) : null }) : null;
  const hand = changer ? { login: changer, from: 'changes' } : handTarget(findings, { reviewer: read.reviewer, me, codeReviewer });
  const actions = feedbackActions({ pr, findings, changes: read.changes, hand });
  const what = read.changes ? 'a review requested changes, which only its reviewer clears, by reviewing it again'
    : read.source === 'note' || !findings.length ? (stuckOn ? why.replace(/^[^:]*: /, '') : note) : findingsLine(findings);
  const lead = stuckOn ? `PR #${pr} still has review feedback open ${repaired}` : `PR #${pr} is held for review`;
  const first = actions.find(([, y]) => y != null)?.[0]?.split(' ')[0];
  const step = first === 'hand' ? `It waits on @${hand.login}: hand it to them, or fix, reply or accept it yourself`
    : first === 'fix' ? `Send it to a worker to fix, reply on it, or accept it as built${hand ? `, or hand it to @${hand.login}` : ''}`
      : hand ? `Hand it to @${hand.login}, or settle it on GitHub` : 'Settle it on GitHub';
  return { findings, all: read.source === 'note', hand, actions, need: `${lead}: ${what}. ${step}; ${stuckOn ? then : 'desk then merges it'}.` };
}

// What reply and accept post: on a thread, the text; as a PR comment, the finding quoted first.
// ACCEPT_TEXT and HAND_END (accept-gaps.mjs) end what desk posts, which marks it as desk's (undraft.mjs
// redraftAsk); a reply is the person's own words, read as theirs.
export const commentBody = (finding, text) => `${findingText(finding).split('\n').map((l) => `> ${l}`).join('\n')}\n\n${text}`;
export const handBody = (login, pr, findings) => (findings.length
  ? `@${login}, PR #${pr} waits on you for its review feedback:\n\n${findings.map((x) => `> ${findingText(x)}`).join('\n>\n')}\n\n${HAND_END}`
  : `@${login}, PR #${pr} waits on you: a review requested changes, which only a new review clears. Please review it again.\n\n${HAND_END}`);

// The findings a reply or accept names: `text` opening with `<n>:` (or, for accept, being `<n>`) picks
// that one. -> { picked: [finding], text } | { error }.
export function pickFindings(findings, text, { needsText }) {
  const m = /^\s*(\d+)\s*(?::\s*([\s\S]*))?$/.exec(String(text ?? ''));
  if (m && (m[2] != null || !needsText)) {
    const i = Number(m[1]) - 1;
    if (!findings[i]) return { error: `there is no finding ${m[1]}: it names ${findings.length}` };
    return { picked: [findings[i]], text: String(m[2] ?? '').trim() };
  }
  if (needsText && findings.length > 1) return { error: `it names ${findings.length} findings, so say which: reply "<n>: <text>"` };
  return { picked: findings, text: String(text ?? '').trim() };
}

// Carries out the person's pick on open-feedback item `item` (needs-you.mjs record), each step read back
// from GitHub: fix, reply, accept or hand. Its findings are first matched with the PR's open threads
// now: a thread finding by its id, else its text; one whose thread is resolved since is left out, and a
// review body's finding has no thread. ctx: { r (its batch), t (the ticket), repo (owner/name), reads
// (needs-you READS: threads, gh), readPr(pr, fields) -> { v }, say(ok, line), send(fix) -> null once the queue
// reads it back sent, or why not, waitOn(login) -> where it was put off, dropCache(), places() -> the review
// its gaps are taken from (needs-you-draft.mjs gapPlacesOf), read for a review body's findings only,
// quoted(fix) -> { fix } quoting each open verdict a red review gate reads, or { error } (quoteOpenVerdicts) }.
// The findings a pick named that GitHub shows no open thread for, said rather than passed over.
const unmatched = (missed) => (missed?.length ? ` Not posted on ${missed.map(findingText).join('; ')}: GitHub shows no open thread matching ${missed.length === 1 ? 'it' : 'them'} now (resolved, or its text changed).` : '');

export function feedbackAnswer(verb, text, item, ctx) {
  const { t, repo, reads, say } = ctx;
  const pr = t.result.pr;
  const live = () => {
    const read = reads.threads(ctx.r, pr);
    if (!read.threads) return { error: `could not read PR #${pr}'s review threads from GitHub (${read.err}), so nothing was posted and it stays on your list.` };
    const byId = new Map(read.threads.map((h) => [h.id, h])), byText = new Map(read.threads.map((h) => [h.text, h]));
    // A merge note names only its first thread, so every thread open now is the feedback.
    if (item.feedbackAll) return { findings: [...read.threads.map((h) => ({ id: h.id, text: h.text })), ...item.feedback.filter((f) => f.body)] };
    const findings = [], missed = [];
    for (const f of item.feedback) {
      const h = !f.body && ((f.id && byId.get(f.id)) || byText.get(f.text));
      if (f.body || h) findings.push(h ? { ...f, id: h.id } : f);
      else missed.push(f);
    }
    return { findings, missed };
  };
  // One finding answered with `body`: a reply on its thread, then its resolve, or a PR comment quoting it.
  const postOn = (f, body) => {
    if (!f.id) {
      const c = reads.gh(['pr', 'comment', String(pr), '--repo', repo, '--body', commentBody(f, body)]);
      return c.ok ? { ok: true, line: `${findingText(f)}: it has no thread, so it went in a PR comment quoting it (${c.out || 'posted'})` }
        : { ok: false, line: `${findingText(f)}: the PR comment was refused (${c.out})` };
    }
    const a = reads.gh(['api', 'graphql', '-f', 'query=mutation($id:ID!,$body:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$body}){comment{url}}}',
      '-f', `id=${f.id}`, '-f', `body=${body}`, '--jq', '.data.addPullRequestReviewThreadReply.comment.url']);
    if (!a.ok) return { ok: false, line: `${findingText(f)}: the reply was refused (${a.out})` };
    const v = reads.gh(['api', 'graphql', '-f', 'query=mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}', '-f', `id=${f.id}`, '--jq', '.data.resolveReviewThread.thread.isResolved']);
    return v.ok && v.out === 'true' ? { ok: true, line: `${findingText(f)}: replied (${a.out || 'posted'}), and GitHub reads its thread resolved` }
      : { ok: false, line: `${findingText(f)}: replied (${a.out || 'posted'}), but GitHub did not resolve its thread (${v.out || 'no answer'}), so it stays open` };
  };
  if (verb === 'hand') {
    const to = String(text ?? '').trim().replace(/^@/, '');
    if (!isLogin(to)) return say(false, `hand needs a GitHub login to hand it to${to ? `, not "${one(to)}"` : ''}, so nothing was posted.`);
    // An item held by a person's approval (approvalFor, its reason) asks for that approval, quoting no review.
    const c = reads.gh(['pr', 'comment', String(pr), '--repo', repo, '--body', item.approvalFor ? approvalHandBody(to, pr, item.approvalFor) : handBody(to, pr, item.feedback ?? [])]);
    if (!c.ok) return say(false, `the PR comment to @${to} was refused (${c.out}), so nothing was handed on and it stays on your list.`);
    const q = reads.gh(['pr', 'edit', String(pr), '--repo', repo, '--add-reviewer', to]);
    const asked = (ctx.readPr(pr, ',reviewRequests').v?.reviewRequests ?? []).some((y) => String(y?.login ?? '').toLowerCase() === to.toLowerCase());
    if (!q.ok || !asked) return say(false, `posted the comment to @${to} on PR #${pr} (${c.out || 'posted'}), but GitHub ${q.ok ? 'does not list them as a requested reviewer' : `refused the review request (${q.out})`}, so ask them yourself; it stays on your list.`);
    // It waits on them now, so it is put off under their name, and comes back once the PR changes.
    return say(true, `posted a comment asking @${to} on PR #${pr} (${c.out || 'posted'}), and GitHub lists them as a requested reviewer. It is off your list while it waits on @${to} (${ctx.waitOn(to)}), and comes back if the PR changes and is still held.`);
  }
  if (verb === 'fix') {
    const l = live();
    if (l.error) return say(false, l.error);
    const fix = personFeedbackFix(t, { pr, head: t.pr_status?.head, threads: l.findings, external: t.fix?.kind === 'feedback' ? t.fix.external ?? null : null, places: l.findings.some((f) => f.body) ? ctx.places?.() ?? null : null });
    if (!fix) return say(false, `GitHub shows no open thread matching PR #${pr}'s findings now (resolved, or their text changed), so nothing was sent; the next pass reads the PR again.`);
    const quoted = ctx.quoted?.(fix) ?? { fix };
    if (quoted.error) return say(false, `PR #${pr}: ${quoted.error}.`);
    // send reads the queue back: null only where the ticket is triaged with this try on it, unfinished.
    const no = ctx.send(quoted.fix);
    if (no) return say(false, `its findings were not sent to a worker on PR #${pr} as asked: ${no}`);
    return say(true, `sent ${l.findings.length === 1 ? 'its finding' : `its ${l.findings.length} findings`} to a worker on PR #${pr} for one more try (the queue shows its feedback try recorded and the ticket requeued, triaged); desk replies on and resolves each thread it fixes, and the review of its new head says whether any is left.${unmatched(l.missed)}`);
  }
  // reply "<text>" posts the person's words, accept the accepted-as-built reply, on the findings picked.
  const needsText = verb === 'reply';
  if (!item.feedback?.length) return say(false, `PR #${pr}'s item names no finding to ${needsText ? 'reply on' : 'accept'}, so nothing was posted.`);
  const p = pickFindings(item.feedback, text, { needsText });
  if (p.error) return say(false, `${p.error}, so nothing was posted.`);
  if (needsText && !p.text) return say(false, 'reply needs the text to post.');
  const l = live();
  if (l.error) return say(false, l.error);
  const picked = l.findings.filter((f) => p.picked.some((y) => y.text === f.text));
  if (!picked.length) return say(false, `GitHub shows no open thread matching ${p.picked.length === 1 ? 'it' : 'them'} now (resolved, or its text changed), so nothing was posted; the next pass reads the PR again.`);
  const done = picked.map((f) => postOn(f, needsText ? p.text : ACCEPT_TEXT));
  ctx.dropCache();
  const ok = done.every((d) => d.ok);
  const missed = (l.missed ?? []).filter((f) => p.picked.some((y) => y.text === f.text));
  return say(ok, `${done.map((d) => d.line).join('; ')}. ${ok ? 'The next pass reads the PR again and drops this item once nothing holds it.' : 'What failed is said above; the item stays on your list.'}${unmatched(missed)}`);
}
