// The "ticketless PRs" step of a pass, as a decision: the open PRs into the batch's base under §1's
// handle that no queued ticket owns. The batch records them as `ticketless_prs`, and needs-you lists each
// one until it is merged or closed. One carrying desk's body fence a desk session opened, and the merge
// driver merges it once green and clean-reviewed at its head; one without it is recorded `fence: false`
// and only listed. Pure: it reads only the snapshot it is given.
//
// The snapshot:
//   prs       the open PRs as gh lists them ({ number, title, headRefName, baseRefName, body, createdAt,
//             author: { login } }), or null when they could not be read
//   tickets   every ticket queued in any of the repo's batches, as an array
//   heads     the base branch of each of the repo's batches: a PR from one is that batch's promotion or
//             epic PR, which the batch owns
//   handle    §1 GitHub handle, or null unread
//   base      the batch's base branch
//   recorded  the queue's `ticketless_prs`, or null
//   dry       a dry run
import { prNames } from '../recoveries.mjs';

// The line desk-pr opens every PR body it writes with: what tells a desk session's PR from one a person
// opened under the same handle.
export const DESK_PR_FENCE = '<!-- desk-pr: body -->';

// The key of the ticket that owns `pr`: its recorded branch is the PR's head, its PR is this one, or the
// PR's title or head names its key. Null when none does.
export function ownerOf(pr, tickets) {
  const n = Number(pr.number);
  return tickets.find((t) => (t.branch && t.branch === pr.headRefName)
    || [t.result?.pr, t.draft_pr].some((x) => x != null && Number(x) === n)
    || prNames(t.key)(pr))?.key ?? null;
}

// The snapshot's `tickets` and `heads`: `start`'s, then those of each batch in `batches` ({ queue }),
// read with `read`. A batch whose queue cannot be read owns nothing it can show.
export function repoOwners(batches, read, start = { tickets: [], heads: [] }) {
  const tickets = [...start.tickets]; const heads = [...start.heads];
  for (const b of batches) {
    try {
      const o = read(b.queue);
      tickets.push(...Object.values(o.tickets ?? {}));
      if (o.base) heads.push(o.base);
    } catch { /* owns nothing it can show */ }
  }
  return { tickets, heads };
}

// The PRs of `s` opened under the handle into the base that no ticket owns, as the queue records them,
// in PR order: one without desk's fence carries `fence: false`.
export function ticketlessPrs(s) {
  if (!s.handle || !Array.isArray(s.prs)) return [];
  return s.prs
    .filter((p) => p.baseRefName === s.base && p.author?.login?.toLowerCase() === s.handle.toLowerCase()
      && !(s.heads ?? []).includes(p.headRefName) && !ownerOf(p, s.tickets))
    .map((p) => ({ pr: Number(p.number), title: p.title ?? '', branch: p.headRefName ?? '', since: p.createdAt ?? null,
      ...(String(p.body ?? '').includes(DESK_PR_FENCE) ? {} : { fence: false }) }))
    .sort((a, b) => a.pr - b.pr);
}

// -> actions:
//   { type: 'set-batch', fields }  the queue's `ticketless_prs`, written only when it changed
//   { type: 'out', line }          a report line for each PR listed for the first time
// An unread PR list leaves the record as it is, so a gh failure neither lists nor drops anything.
export function decideTicketless(s) {
  if (s.prs == null || !s.handle) return [];
  const now = ticketlessPrs(s);
  const was = Array.isArray(s.recorded) ? s.recorded : [];
  const out = [];
  if (!s.dry && JSON.stringify(now) !== JSON.stringify(was)) {
    out.push({ type: 'set-batch', fields: [`ticketless_prs=${now.length ? JSON.stringify(now) : 'null'}`] });
  }
  for (const p of now.filter((x) => !was.some((w) => Number(w.pr) === x.pr))) {
    out.push({ type: 'out', line: p.fence === false
      ? `PR #${p.pr} (${p.branch}) into ${s.base} has no desk fence and no ticket owns it, so nothing will merge it: listed in needs-you`
      : `PR #${p.pr} (${p.branch}) into ${s.base} was opened by a desk session and no ticket owns it: the merge driver merges it once green and clean-reviewed at its head; listed in needs-you` });
  }
  return out;
}
