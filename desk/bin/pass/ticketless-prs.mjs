// The "ticketless PRs" step of a pass, as a decision: the open PRs into the batch's base under §1's
// handle that no queued ticket owns. The batch records them as `ticketless_prs`. desk adopts each one,
// with its body fence or without (`fence: false`, DS-1460): the merge driver merges it once green and
// clean-reviewed at its head under config §3's own grant, and needs-you lists it only where that merge
// is the person's. One desk opened for its own housekeeping (housekeeping.mjs) is recorded with its head and
// checks, and needs-you lists them all as one item. Pure: it reads only the snapshot it is given.
//
// The snapshot:
//   prs       the open PRs as gh lists them ({ number, title, headRefName, baseRefName, body, createdAt,
//             author: { login }, reviewRequests }), or null when they could not be read
//   tickets   every ticket queued in any of the repo's batches, as an array
//   heads     the base branch of each of the repo's batches: a PR from one is that batch's promotion or
//             epic PR, which the batch owns
//   handle    §1 GitHub handle, or null unread
//   base      the batch's base branch
//   recorded  the queue's `ticketless_prs`, or null
//   reviewsUnread  the PRs' review requests could not be read: each PR keeps the `waiting_on` recorded for it
//   ownersUnread   another batch's queue could not be read: the record may lose PRs but gains none
//   states         each housekeeping PR's head, checks and hold (housekeeping-checks.mjs), by number
//   approvals      the housekeeping PRs the person approved (housekeeping.mjs readApprovals), by number
//   own       this batch's own tickets, and `requested` the queue's `review_requests` for their PRs, or null
//   passAt    the pass's start time, ISO: when a review request it had not seen before is kept as asked
//   dry       a dry run
import {
  namedFirst,
  recordedPrs,
} from '../batch-state.mjs';
import { covers, housekeepingKind } from '../housekeeping.mjs';
import { prNames } from '../recoveries.mjs';
import { BEGIN as DESK_PR_FENCE } from '../pr-body.mjs';

// The line desk-pr opens every PR body it writes with: what tells a desk session's PR from one a person
// opened under the same handle.
export { DESK_PR_FENCE };

const onBranch = (t, pr) => !!t.branch && t.branch === pr.headRefName;
const numbered = (t, pr) => recordedPrs(t).includes(Number(pr.number));
const byHandle = (s, p) => p.author?.login?.toLowerCase() === s.handle?.toLowerCase();

// The key of the ticket that owns `pr`: the one whose recorded branch is the PR's head or whose PR is this
// one; only where no ticket records it, the one the PR names first of its key's family (namedFirst), else any
// its title or head names. Null when none does.
export function ownerOf(pr, tickets) {
  const recorded = tickets.find((t) => onBranch(t, pr) || numbered(t, pr));
  if (recorded) return recorded.key;
  const named = tickets.filter((t) => prNames(t.key)(pr));
  return (named.find((t) => namedFirst(t.key, pr)) ?? named[0])?.key ?? null;
}

// The snapshot's `tickets` and `heads`: `start`'s, then those of each batch in `batches` ({ queue }),
// read with `read`. A batch whose queue cannot be read owns nothing it can show, and its queue is in
// `unread`: a caller that would merge what no ticket owns stops on it.
export function repoOwners(batches, read, start = { tickets: [], heads: [] }) {
  const tickets = [...start.tickets]; const heads = [...start.heads]; const unread = [];
  for (const b of batches) {
    try {
      const o = read(b.queue);
      tickets.push(...Object.values(o.tickets ?? {}));
      if (o.base) heads.push(o.base);
    } catch { unread.push(b.queue); }
  }
  return { tickets, heads, unread };
}

// Who PR `p` waits on for a review, other than `handle`: its pending review requests as gh lists them
// (reviewRequests), a user or bot by login and a team by its slug (or name), in GitHub's order. GitHub
// drops a reviewer's request once they submit a review (approved, changes requested or a comment), so a
// review answered leaves none. A request gh lists with no name is still someone else's step: `a reviewer`.
export function waitingOn(p, handle) {
  const me = String(handle ?? '').toLowerCase();
  const names = (Array.isArray(p.reviewRequests) ? p.reviewRequests : [])
    .map((x) => String(x?.login || x?.slug || x?.name || 'a reviewer'))
    .filter((n) => n.toLowerCase() !== me);
  return [...new Set(names)];
}

// The PRs of `s` opened under the handle into the base that no ticket owns, as the queue records them,
// in PR order: one without desk's fence carries `fence: false`, and one with a review requested from
// someone else carries `waiting_on`, those reviewers (waitingOn).
export function ticketlessPrs(s) {
  if (!s.handle || !Array.isArray(s.prs)) return [];
  return s.prs
    .filter((p) => p.baseRefName === s.base && byHandle(s, p)
      && !(s.heads ?? []).includes(p.headRefName) && !ownerOf(p, s.tickets))
    .map((p) => ({ pr: Number(p.number), title: p.title ?? '', branch: p.headRefName ?? '', since: p.createdAt ?? null,
      ...(String(p.body ?? '').includes(DESK_PR_FENCE) ? {} : { fence: false }),
      ...waitingField(s, p), ...headFields(s, p) }))
    .sort((a, b) => a.pr - b.pr);
}

const recordOf = (recorded, p) => (Array.isArray(recorded) ? recorded : []).find((w) => Number(w?.pr) === Number(p.number));
// A housekeeping PR's `head`, which an approval pins, and its `checks` ({ state, why }) and `hold` ({ at, why }),
// which its needs-you item shows. With either unread, the one recorded at the same head stands, else it has none.
function headFields(s, p) {
  if (!housekeepingKind(p.headRefName)) return {};
  const read = s.states?.get(Number(p.number)), was = recordOf(s.recorded, p);
  const head = read?.head ?? p.headRefOid ?? was?.head;
  const kept = was?.head === head ? was : null, checks = read?.checks ?? kept?.checks, hold = read?.hold ?? kept?.hold;
  return { ...(head ? { head } : {}), ...(checks ? { checks } : {}), ...(hold ? { hold } : {}) };
}

// A PR's `waiting_on` field: its reviewers other than the person, or, with the requests unread, what
// was recorded for it, so a failed read neither lists the PR as the person's nor drops a wait. Beside it,
// `asked_at` is when a pass first saw each request ({ name: ISO }), kept while it stands, and `no_person` the
// names no one person can be reminded by: a team's, a bot's and a request's with no name.
function waitingField(s, p, recorded = s.recorded) {
  const was = recordOf(recorded, p);
  if (s.reviewsUnread) return was?.waiting_on?.length ? { waiting_on: was.waiting_on, ...(was.asked_at ? { asked_at: was.asked_at } : {}), ...(was.no_person ? { no_person: was.no_person } : {}) } : {};
  const names = waitingOn(p, s.handle);
  if (!names.length) return {};
  const seen = Object.entries(was?.asked_at ?? {}), since = (n) => seen.find(([x]) => sameReviewer(x, n))?.[1] ?? s.passAt;
  const others = names.filter((n) => !p.reviewRequests.some((x) => x?.login === n && x.__typename !== 'Bot'));
  return { waiting_on: names, ...(s.passAt ? { asked_at: Object.fromEntries(names.map((n) => [n, since(n)])) } : {}), ...(others.length ? { no_person: others } : {}) };
}
// Whether `a` and `b` (waitingOn's) name one reviewer. A team is `<org>/<slug>` in some reads and its bare slug in
// others (pr-lists.mjs), so it is told by its slug.
const bareName = (l) => String(l).split('/').at(-1).toLowerCase();
export const sameReviewer = (a, b) => bareName(a) === bareName(b);

// The open PRs of this batch's tickets (`own`) with a review requested from someone other than the handle,
// as the queue's `review_requests`: [{ pr, key, waiting_on, asked_at, no_person }], in PR order. `key` is the
// ticket's (ownerOf, over every batch's tickets, so a PR another batch's ticket records is never this batch's
// for naming one of its keys), as a spawn takes the PR's number off a ticket whose PR is still open. Anyone can name
// a ticket in a PR, so one no ticket records by number is a ticket's only where it is no fork's and is on its
// branch or opened by the handle: another person's PR is theirs, and no reminder goes on it.
const ticketsOwn = (s, p) => s.tickets.some((t) => numbered(t, p)) || (!p.isCrossRepository && (byHandle(s, p) || s.tickets.some((t) => onBranch(t, p))));
export const reviewRequests = (s) => s.prs.filter((p) => ticketsOwn(s, p))
  .map((p) => ({ pr: Number(p.number), key: ownerOf(p, s.tickets), ...waitingField(s, p, s.requested) }))
  .filter((p) => p.waiting_on && (s.own ?? []).some((t) => t.key === p.key))
  .sort((a, b) => a.pr - b.pr);

// -> actions:
//   { type: 'carry', pr, head, target }  a housekeeping PR approved at another head: housekeeping.mjs carry
//   { type: 'set-batch', fields }  the queue's `ticketless_prs` or `review_requests`, each written only when it changed
//   { type: 'out', line }          a report line for each PR listed for the first time
// An unread PR list leaves the record as it is, so a gh failure neither lists nor drops anything.
// With another batch's queue unread (`ownersUnread`), that batch may own any PR, so the record only
// shrinks: a PR already recorded stays until a readable ticket owns it or it closes, and none is added.
export function decideTicketless(s) {
  if (s.prs == null || !s.handle) return [];
  const was = Array.isArray(s.recorded) ? s.recorded : [];
  const all = ticketlessPrs(s);
  const now = s.ownersUnread ? all.filter((p) => was.some((w) => Number(w?.pr) === p.pr)) : all;
  // Before the record gains the new head, so needs-you does not ask again for a PR a clean update moved.
  const moved = (p) => p.head && s.approvals?.[p.pr]?.target === s.base && !covers(s.approvals, p.pr, p.head, s.base).ok;
  const out = s.dry ? [] : now.filter(moved).map((p) => ({ type: 'carry', pr: p.pr, head: p.head, target: s.base }));
  if (!s.dry && JSON.stringify(now) !== JSON.stringify(was)) {
    out.push({ type: 'set-batch', fields: [`ticketless_prs=${now.length ? JSON.stringify(now) : 'null'}`] });
  }
  const asked = reviewRequests(s);
  if (!s.dry && JSON.stringify(asked) !== JSON.stringify(s.requested ?? [])) {
    out.push({ type: 'set-batch', fields: [`review_requests=${asked.length ? JSON.stringify(asked) : 'null'}`] });
  }
  for (const p of now.filter((x) => !was.some((w) => Number(w.pr) === x.pr))) {
    if (housekeepingKind(p.branch)) out.push({ type: 'out', line: `PR #${p.pr} (${p.branch}) into ${s.base} is desk's own housekeeping and no ticket owns it: needs-you lists it with every other one, for one approval` });
    else out.push({ type: 'out', line: `PR #${p.pr} (${p.branch}) into ${s.base} ${p.fence === false ? 'is under the handle with no desk fence' : 'was opened by a desk session'} and no ticket owns it: desk adopts it, and the merge driver merges it once green and clean-reviewed at its head under config §3's own grant (needs-you lists it only where that merge is the person's)` });
  }
  return out;
}
