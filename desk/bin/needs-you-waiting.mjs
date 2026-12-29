// What waits on a colleague, for needs-you.mjs: the review requests standing on the tickets' PRs, which its list
// keeps in `waiting` rather than among the person's items, and the one item per person offering to remind them
// of what they have not answered (config §3b "Remind a colleague after (working days)"; unset, none is offered).
//
// A ticket's PR waits on whoever desk asked for a review who has submitted none since (step-owner.mjs
// stillAsked), and on whoever GitHub lists as requested, as the last pass read it (the queue's
// `review_requests`, pass/ticketless-prs.mjs). A listing given reads asks GitHub about each such PR again, so an
// answer or a merge since that pass takes it off at once; a read that fails leaves it as recorded.
//
// When each person was last reminded of each request is kept in REMINDED_FILE, in the state folder of the
// repo's standing batch: { "<request id>\t<person>": ISO }. The wait is counted from there.
import { HAND_END } from './accept-gaps.mjs';
import { repoConfigValue } from './desk-env.mjs';
import { ownHolds } from './desk-q-merge-holds.mjs';
import {
  checkFailed,
  ghRepoOf,
  prWhy,
} from './desk-q-model.mjs';
import {
  withDirLock,
  writeJsonAtomic,
} from './dir-lock.mjs';
import { draftWaits } from './draft-hold.mjs';
import { andList } from './needs-you-contract.mjs';
import {
  finite,
  one,
  standingDir,
} from './needs-you-shared.mjs';
import {
  sameReviewer,
  waitingOn,
} from './pass/ticketless-prs.mjs';
import { mergedPrs } from './queue-store.mjs';
import { answerOf } from './route-step.mjs';
import {
  headApprovals,
  holdNote,
  nameOfLogin,
  reviewAnswers,
  reviewWaits,
  samePr,
  stillAsked,
} from './step-owner.mjs';
import { utc } from './utc.mjs';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const REMIND = 'remind';
const REMINDED_FILE = 'reminders.json';

// ---- the review requests standing on tickets' PRs --------------------------------------------------
// The PRs of ticket t of batch r that wait on a review, and on whom: [{ pr, by }], `by` each { login, at, person },
// `at` null where no pass saw it asked and `person` false for a team or a bot. They are result.pr, on which alone desk
// asks, and each other open PR of its that a pass recorded a request on. A merge note (merged_at) stays through a
// rework, so it is of result.pr only where no earlier PR is kept as merged. A draft the person holds until another
// PR merges waits on that PR, not on a reviewer.
function askedOn(r, t) {
  const last = t.result?.pr, first = t.merged_at && !mergedPrs(t).length ? last : null;
  const over = (n) => samePr(n, first) || (samePr(n, t.pr_status?.pr) && (['MERGED', 'CLOSED'].includes(t.pr_status.state) || !!draftWaits(t)));
  const desks = t.state === 'done' && samePr(t.pr_status?.pr, last) && !over(last) ? stillAsked(t) : [];
  const recs = (r.q.review_requests ?? []).filter((p) => p?.key === t.key && !over(p.pr));
  const prs = [...(desks.length ? [last] : []), ...recs.map((p) => p.pr)];
  return prs.filter((pr, n) => prs.findIndex((x) => samePr(x, pr)) === n).map((pr) => {
    const ps = samePr(t.pr_status?.pr, pr) ? t.pr_status : null;
    const all = [...(samePr(pr, last) ? desks : []), ...recs.filter((p) => samePr(p.pr, pr)).flatMap(recordedAsks)];
    // Asked twice with no answer between, a reviewer has waited since the first.
    const answered = (p) => (ps?.answers ?? []).some((a) => sameReviewer(a.by, p.login) && Date.parse(a.at) > Date.parse(p.at));
    const since = (p) => { const asks = all.filter((x) => sameReviewer(x.login, p.login)); return asks.filter((x) => x.at && !answered(x)).map((x) => x.at).sort()[0] ?? p.at; };
    return { pr, by: all.filter((p, n) => all.findIndex((x) => sameReviewer(x.login, p.login)) === n).map((p) => ({ ...p, at: since(p) })) };
  }).filter((x) => x.by.length);
}
// The same from a pass's record of a PR's requests (pass/ticketless-prs.mjs waitingField).
const recordedAsks = (p) => (p.waiting_on ?? []).map((login) => ({ login, at: p.asked_at?.[login] ?? null, person: !(p.no_person ?? []).includes(login) }));

// PR `pr` of batch r on GitHub now: { v, logins }, `logins` those still requested, or null where it is unread.
function onGitHub(reads, r, pr, o) {
  const v = reads?.pr?.(r, pr, ',reviewRequests,reviewDecision,reviews', o)?.v;
  if (!v?.state) return null;
  return { v, logins: v.state !== 'OPEN' ? [] : Array.isArray(v.reviewRequests) ? waitingOn(v, null) : null };
}
// A PR no ticket owns (`p`, the queue's ticketless_prs record) with its reviewers as GitHub has them now, or
// null once it is merged or closed. One that waits on nobody is not read.
export function freshTicketless(reads, r, p) {
  const now = p.waiting_on?.length ? onGitHub(reads, r, p.pr) : null;
  if (!now) return p;
  if (now.v.state !== 'OPEN') return null;
  return now.logins ? { ...p, waiting_on: p.waiting_on.filter((l) => now.logins.some((x) => sameReviewer(x, l))) } : p;
}

// Ticket t with the reviews GitHub shows now, so its item says what a reviewer has answered since the last pass.
const withReviews = (t, v) => (Array.isArray(v.reviews) ? { ...t, pr_status: { ...t.pr_status, approvals: headApprovals(v.reviews, v.headRefOid), answers: reviewAnswers(v.reviews, v.headRefOid) } } : t);
// Ticket t with the merge driver's note that its PR wants an approval replaced by the merge hold the pass read on it,
// if any, as GitHub now counts the open PR approved; else null. The driver writes that note before it reads a hold,
// so one the pass read files for but no note keeps the approval's. So does one with a failed check, which can ask for
// an approval of its own, and one since closed or put back to draft, whose next step is the person's.
function approvalMet(t, v) {
  if (v.state !== 'OPEN' || v.isDraft || v.reviewDecision !== 'APPROVED' || !/^approval: /.test(String(t.merge_blocked ?? '')) || (t.pr_status?.checks ?? []).some(checkFailed)) return null;
  const hold = holdNote({ ...t, merge_blocked: null });
  return hold || !ownHolds(t).length ? { ...t, merge_blocked: hold } : null;
}

// The requests standing on the tickets' PRs of `batches`:
//   row(r, x)          x, a ticket row, with its ticket as read now, or null where the approval it waited for has
//                      come and nothing on it is the person's
//   takes(r, x, item)  whether that row's item is nobody's but its reviewers', or its PR has merged, so that it
//                      is not listed, put off or not (handing it to a reviewer puts it off, and it is theirs
//                      until they answer); the item is kept for the entry
//   entries()          the PRs waiting, as `waiting` lists them
// `readsOf(key)` are the reads the item keyed `key` is read with, null for none.
export function reviewWaiting(batches, readsOf = () => null) {
  const id = (r, t) => `${r.stateDir}\t${t.key}`, held = new Map();
  for (const r of batches) {
    for (const t of Object.values(r.q.tickets ?? {})) {
      held.set(id(r, t), askedOn(r, t).map(({ pr, by }) => {
        // The ticket's row is about result.pr, so what another PR of its waits on says nothing of the row.
        const now = onGitHub(readsOf(t.key), r, pr), row = samePr(pr, t.result?.pr), met = now && row ? approvalMet(t, now.v) : null;
        const read = now && row ? withReviews(met ?? t, now.v) : t;
        return { r, t: read, pr, row, beside: false, moves: !!met && !prWhy(r, read), merged: now?.v.state === 'MERGED', by: now?.logins ? by.filter((p) => now.logins.some((l) => sameReviewer(l, p.login))) : by, item: null };
      }));
    }
  }
  const heldFor = (r, t) => held.get(id(r, t)) ?? [];
  return {
    row: (r, x) => { const h = x.pr ? heldFor(r, x.t).find((y) => y.row) : null; return !h ? x : h.moves ? null : { ...x, t: h.t }; },
    takes(r, x, item) {
      const all = heldFor(r, x.t), h = all.find((y) => y.row);
      for (const y of all) y.beside = !item.fyi;
      if (!h || !x.pr || item.kind !== 'pr') return false;
      const logins = h.by.map((p) => p.login), handed = item.actions.find(([, why]) => why != null)?.[0] ?? '';
      // Handing it to someone already asked is no step either.
      const waits = h.merged || (logins.length > 0 && (reviewWaits(r.slug, h.t, prWhy(r, h.t), logins) || logins.some((l) => sameReviewer(handed, `hand ${l}`))));
      if (waits) { h.item = item; for (const y of all) y.beside = false; }
      return waits;
    },
    entries: () => [...held.values()].flat().filter((h) => h.by.length).map(prEntry),
  };
}
// `beside`: the ticket has another step, which the list gives the person as an item.
function prEntry({ r, t, pr, by, item, beside }) {
  const logins = by.map((p) => p.login), since = earliest(by.map((p) => p.at));
  return { r, t, kind: 'pr', actions: [], ...item, ticket: t.key, pr, beside, waitingOn: logins, since, broken: false, requests: by.map((p) => reviewRequest(r, pr, p, t.key)),
    need: `PR #${pr} (${t.key}) waits on ${andList(logins)} for a review${since == null ? '' : `, asked for ${utc(since)}`}: ${beside ? 'its ticket is on your list too, for another step' : 'it is off your list until the review is answered or the PR merges'}` };
}
const earliest = (ats) => finite(Math.min(...ats.map((at) => Date.parse(at)).filter(Number.isFinite)));

// ---- one reminder per person ------------------------------------------------------------------------
// One thing asked of one person: { r, id, label, name, at } and `login` and `pr` for a review, or `routed` (the
// route's record) and `key` for a step. `id` is what the reminder is posted on.
const reviewRequest = (r, pr, { login, at, person = true }, key = null) => ({ r, id: `#${pr}`, pr, login, person, name: nameOfLogin(r.slug, login), at, label: `a review of PR #${pr}${key ? ` (${key})` : ''}` });
export const ticketlessRequests = (r, p) => recordedAsks(p).map((q) => reviewRequest(r, p.pr, q));
export const askedSince = (p) => earliest(recordedAsks(p).map((q) => q.at));
// None for a route whose comment is still owed: they have not been asked yet.
export const routedRequests = (r, key, h) => (h.uncommented ? [] : [{ r, id: key, key, routed: h, name: one(h.to), at: h.at ?? null, label: `the step on ${key} ("${one(h.ask)}")` }]);

// The working days a request of repo `slug` stands before a reminder is offered, or null for never.
export function remindAfter(slug) {
  let raw = null;
  try { raw = repoConfigValue(slug, 'colleague-reminder'); } catch { /* an unreadable config reads as unset */ }
  const v = String(raw ?? '').trim();
  return /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : null;
}
// The whole working days, Monday to Friday on this computer's clock, from `from` to `now`: one asked on a
// Friday at 15:00 has stood for one on Monday at 15:00, and one asked at a weekend counts from Monday's start.
export function workingDays(from, now) {
  const d = new Date(from), weekend = () => [0, 6].includes(d.getDay());
  if (Number.isNaN(d.getTime())) return 0;
  if (weekend()) d.setHours(0, 0, 0, 0);
  while (weekend()) d.setDate(d.getDate() + 1);
  for (let n = 0; ; n++) {
    do d.setDate(d.getDate() + 1); while (weekend());
    if (d.getTime() > now) return n;
  }
}

const whoKey = (name) => one(name).toLowerCase();
const shortHash = (s) => createHash('sha256').update(s).digest('hex').slice(0, 8); // cut-ok: a hash
// The key of the reminder item for `name` on the requests `ids`, `remind:<person>:<id>`. No two people's are the
// same: a name its slug does not spell out in full (an accent, a hyphen, another alphabet) carries a hash of it
// too. `<id>` is a hash of the requests, so a yes answers only the list that was shown: once another request joins
// it or one leaves, the old key is no longer listed and its yes is refused.
function remindKey(name, ids) {
  const who = whoKey(name), slug = who.normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const whole = slug.replaceAll('-', ' ') === who;
  return `${REMIND}:${whole ? slug : [slug, shortHash(who)].filter(Boolean).join('-')}:${shortHash(ids.join('\n'))}`;
}
export const isRemind = (key) => String(key ?? '').startsWith(`${REMIND}:`);
// What reminder `item` is put off under: its person, and the requests it named. It stays put off while every request
// it names now was named then, so one answered since, or a batch that holds only some of them, does not bring it back.
export function remindPutOff(item) {
  const inputs = { requests: item.requestIds.join(', ') };
  const covers = (was) => { const then = String(was.requests ?? '').split(', '); return item.requestIds.every((id) => then.includes(id)); };
  return { of: `${REMIND}:${whoKey(item.person)}`, inputs, legacy: (was) => (covers(was) ? inputs : was) };
}
const remindedId = (q) => `${q.id}\t${whoKey(q.name)}`;
function readReminded(dir) {
  try { const v = JSON.parse(readFileSync(join(dir, REMINDED_FILE), 'utf8')); return v && typeof v === 'object' ? v : {}; } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}
// When request `q` started waiting: when it was asked, or last reminded.
const waitFrom = (q, reminded) => Math.max(Date.parse(q.at), Date.parse(reminded[remindedId(q)]) || 0);

// One item for each person of a repo with requests past its row (remindAfter), over the `requests` of `entries`,
// what waits on others: reviewWaiting's entries, and needs-you.mjs's ticketless and routed items.
export function reminderItems(entries, now = Date.now()) {
  const groups = new Map();
  for (const q of entries.flatMap((i) => (i.item ?? i).requests ?? []).filter((x) => x.person !== false && Number.isFinite(Date.parse(x.at)))) {
    const id = `${q.r.slug}\t${whoKey(q.name)}`;
    groups.set(id, [...(groups.get(id) ?? []), q]);
  }
  return [...groups.values()].flatMap((all) => {
    const [{ r, name }] = all, days = remindAfter(r.slug), dir = standingDir(r);
    if (days == null) return [];
    let reminded;
    // With no record of who was reminded when, one could go out twice, so none is offered.
    try { reminded = readReminded(dir); } catch { return []; }
    const due = all.filter((q, n) => all.findIndex((x) => x.id === q.id) === n && workingDays(waitFrom(q, reminded), now) >= days)
      .map((q) => ({ ...q, reminded: reminded[remindedId(q)] ?? null }));
    if (!due.length) return [];
    const ids = due.map((q) => q.id), n = due.length, sorted = [...ids].sort();
    const said = due.map((q) => `${q.label}, asked for ${utc(q.at)}${q.reminded ? ` and last reminded ${utc(q.reminded)}` : ''}`);
    return [{ r, dir, t: { key: remindKey(name, sorted) }, item: { kind: REMIND, repoLevel: true, person: name, requests: due, requestIds: sorted,
      need: `${name} has not answered ${n === 1 ? 'a request that has' : `${n} requests that have`} stood for ${days} working day${days === 1 ? '' : 's'} or more: ${said.join('; ')}`,
      blocked: andList(ids),
      why_you: `a reminder goes to ${name} in your name, so desk posts one only when you say so`,
      if_silent: `nothing is posted, and desk goes on waiting for ${name}`,
      actions: [[REMIND, `posts one comment to ${name} on ${n === 1 ? ids[0] : `each of ${andList(ids)}`}, and the wait starts again`], ['not-now']],
      since: finite(Math.min(...due.map((q) => waitFrom(q, reminded)))) } }];
  });
}

// What a reminder says: on a PR, @-mentioning the reviewer and ending as desk's other hand-offs do; on a ticket,
// naming its assignee, with the marker that keeps desk from reading it as an answer or an owner.
const body = (q) => (q.pr != null
  ? `@${q.login}, a reminder: PR #${q.pr} has waited for your review since ${utc(q.at)}. Please review it on GitHub when you can.\n\n${HAND_END}`
  : `${q.name}, a reminder: ${q.key} has waited for your answer since ${utc(q.at)}: ${one(q.routed.ask)}\n\nAnswer with a comment on this ticket.\n\n(${q.key}/desk-reminder)`);

// Request `q` read again just before its reminder is posted: null while it stands, else why nothing is posted,
// `unread` where that could not be told.
function noLonger(q, reads) {
  if (q.pr != null) {
    const now = onGitHub(reads, q.r, q.pr, { fresh: true });
    if (!now?.logins) return { unread: true, why: `PR #${q.pr} could not be read from GitHub` };
    if (now.v.state !== 'OPEN') return { why: `PR #${q.pr} is ${now.v.state.toLowerCase()}` };
    return now.logins.some((l) => sameReviewer(l, q.login)) ? null : { why: `GitHub no longer lists @${q.login} as asked to review PR #${q.pr}` };
  }
  let comments;
  try { comments = JSON.parse(reads.jira(q.r, ['comments', q.key, '--json'])); } catch (e) { return { unread: true, why: `${q.key}'s comments could not be read (${one(e.stderr || e.message)})` }; }
  return answerOf(comments, q.routed) ? { why: `${q.name} has answered on ${q.key}` } : null;
}
function post(q, reads) {
  if (q.pr != null) {
    const c = reads.gh(['pr', 'comment', String(q.pr), '--repo', ghRepoOf(q.r), '--body', body(q)]);
    return c.ok ? null : c.out;
  }
  try { reads.jira(q.r, ['comment', q.key, body(q)]); return null; } catch (e) { return one(e.stderr || e.message); }
}

// The person's yes on reminder item `i`: one comment on each request it lists that still stands, each kept as
// reminded once it is posted, so a failure part way never posts one again.
export function remind(i, { reads, say, now = Date.now() }) {
  const dir = standingDir(i.r), file = join(dir, REMINDED_FILE), at = new Date(now).toISOString();
  const posted = [], over = [], failed = [];
  try {
    withDirLock(`${file}.lock`, () => {
      for (const q of i.requests) {
        const reminded = readReminded(dir), last = reminded[remindedId(q)] ?? null;
        // Reminded by another answer since this item was read.
        if (last !== q.reminded) { over.push(`${q.id} was reminded at ${utc(last)}`); continue; }
        const gone = noLonger(q, reads), why = gone ? null : post(q, reads);
        if (gone) { (gone.unread ? failed : over).push(gone.why); continue; }
        if (why != null) { failed.push(`the comment on ${q.id} was refused (${one(why)})`); continue; }
        posted.push(q.id);
        writeJsonAtomic(file, { ...reminded, [remindedId(q)]: at });
      }
    });
  } catch (e) { failed.push(one(e.message)); }
  const parts = [posted.length ? `posted a reminder to ${i.person} on ${andList(posted)}, and the wait starts again` : `no reminder was posted to ${i.person}`,
    ...(over.length ? [`not needed: ${over.join('; ')}`] : []), ...(failed.length ? [`not posted: ${failed.join('; ')}. What failed stays on your list`] : [])];
  return say(!failed.length, `${parts.join('. ')}.`);
}

// What list `c` (needs-you.mjs collect) holds that an answer to a group of asks can reach: its items, and what
// waits on a colleague on a ticket, whose not-now or hand record still takes.
export const answerable = (c) => [...c.items, ...c.waiting.filter((i) => i.kind !== 'ticketless' && i.actions.length)];

// `waiting`'s entry as `list --json` gives it: who it waits on, and since when (null where no pass saw it asked).
export const waitingJson = (i) => ({ batch: i.r.word, key: i.t.key, pr: i.pr ?? null, waiting_on: i.waitingOn, since: i.since == null ? null : new Date(i.since).toISOString(), question: i.need });
// The same as one of the lines after list's count.
export function waitingText(i, named) {
  const since = i.since == null ? '' : ` since ${utc(i.since)}`, who = i.waitingOn.length === 1 ? 'them' : 'each';
  const at = [i.kind === 'pr' ? i.t.key : null, named ? null : i.r.name].filter(Boolean).join(', '), where = at ? ` (${at})` : '';
  return i.kind === 'routed' ? ` Waiting on ${andList(i.waitingOn)}: ${i.ticket}${where}, a step routed to them in Jira${since}; yours again once they answer on the ticket.`
    : ` Waiting on ${andList(i.waitingOn)}: PR #${i.pr}${where}, a review requested from ${who}${since}; ${i.beside ? 'its ticket is on your list too, for another step.' : 'yours again once it is answered.'}`;
}
