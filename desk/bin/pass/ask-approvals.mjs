// The approval a PR of the person's own waits on, asked of the people who can give it. GitHub takes no
// approval from a PR's author, so where the person's own account opened a ready PR and a check, or GitHub's
// review decision, asks for a person's approval, this requests a review from every §4 Code reviewer with a
// GitHub login who is not the person, under config §3 pr-request-review `yes`. Under any other value nothing
// is asked, and needs-you says so (step-owner.mjs).
//
// What was asked is kept on the ticket as approval_asked ({pr, head, to, at}, or why it was refused), so a PR
// is asked about once: again only at a new head, where the request was refused, or the review it got was
// dismissed or approved an earlier commit (step-owner.mjs reviewEnd, which reads reviews against `at`).
//
// A reviewer GitHub already lists as requested, by whoever asked, is not asked again: that request is kept the
// same way, with `found`, under any value of pr-request-review, since keeping it asks nobody anything. It never
// replaces a request someone has answered and is not asked again on (step-owner.mjs standsAnew).
//
// The batch's own PR, its epic or promotion PR, is asked about the same way: no ticket owns it, so it is read
// as one (step-owner.mjs batchPr) and what was asked is kept on the queue's promotion record.
//
// A generator run by runSteps. Its actions beside the shared `set` and `report`:
//   request-review {key, pr, to}   -> {ok, out, at} (gh pr edit --add-reviewer), `at` when it was made
//   set-batch {fields}             queue fields to set on the batch
import { evaluateGate } from '../gate.mjs';
import { batchPr, ownPr, requestUnknown, reviewDue, reviewersOf, standsAnew } from '../step-owner.mjs';
import { PROVEN_MS } from './pr-changes.mjs';
import { set, say } from './shared.mjs';

const named = (logins) => logins.map((l) => `@${l}`).join(' and ');

// The snapshot: tickets, batchPr (the batch's own PR as a ticket, or null), own (whether the person's account opened a ticket's PR), red (whether a check of a
// ticket's PR failed), reviewers ({name, login}s), requested (the review requests open on a PR, requestsNow), perm (§3 pr-request-review), passAt (ISO), dry.
export function* decideAskApprovals(s) {
  const all = s.reviewers.map((p) => p.login).filter(Boolean);
  for (const t of [...Object.values(s.tickets), ...(s.batchPr ? [s.batchPr] : [])]) {
    if (!s.own(t)) continue;
    const red = s.red(t), due = s.perm === 'yes' && reviewDue(t, all, red);
    if (!due && !requestUnknown(t, all, red)) continue;
    const ps = t.pr_status, { pr } = t.result, open = s.requested(pr);
    const on = all.filter((l) => open.logins.includes(l.toLowerCase())), to = due ? all.filter((l) => !on.includes(l)) : [];
    const keep = (asked) => { const f = `approval_asked=${JSON.stringify({ pr, head: ps.head ?? null, ...asked })}`; return t === s.batchPr ? { type: 'set-batch', fields: [`promotion.${f}`] } : set(t.key, f); };
    const anew = standsAnew(t, on);
    if (on.length && anew && !s.dry) {
      yield keep({ to: on, at: open.at, found: true });
      yield say(t.key, 'advanced', `${t.key}: a review of PR #${pr} from ${named(on)} is already requested on GitHub, so desk does not request it again`);
    }
    if (!to.length) continue;
    const who = named(to);
    if (s.dry) { yield say(t.key, 'advanced', `${t.key}: would request a review of PR #${pr} from ${who}, as your account opened it (dry run)`); continue; }
    const r = yield { type: 'request-review', key: t.key, pr, to };
    const why = r?.ok ? null : String(r?.out ?? 'no answer').trim().split('\n').pop();
    // A request refused beside one kept above leaves that one as it is.
    if (!why) yield keep({ to: [...on, ...to], at: on.length ? open.at : r?.at ?? s.passAt, ...(on.length ? { found: true } : {}) });
    else if (!on.length || !anew) yield keep({ to, at: r?.at ?? s.passAt, why });
    yield say(t.key, why ? 'failed' : 'advanced', why ? `${t.key}: PR #${pr} needs an approval from ${who}, but GitHub refused the review request (${why}): ${t === s.batchPr ? 'ask them for it' : 'needs-you offers hand to ask again'}`
      : `${t.key}: requested a review of PR #${pr} from ${who}: it needs an approval, and your account opened it`);
  }
}

// (pr) -> { logins, at }: whom GitHub lists as asked to review PR `pr`, in lower case, and a time no later than
// that list was read. `openNow()` is the pass's open-PR list (pr-lists.mjs), read once and only when a PR needs
// it. No one where it, or its review requests, could not be read: asking GitHub for a review twice changes nothing.
export function requestsNow(openNow, now = Date.now) {
  let read = null;
  return (pr) => {
    if (!read) {
      const at = new Date(now() - PROVEN_MS).toISOString();
      let prs = [];
      try { prs = openNow().prs; } catch { /* unread: no one is known to be asked */ }
      read = { at, prs };
    }
    const p = read.prs.find((x) => String(x?.number) === String(pr));
    return { at: read.at, logins: (p?.reviewRequests ?? []).map((x) => x?.login?.toLowerCase()).filter(Boolean) };
  };
}

// The step runSteps (run-phase.mjs) runs in repo `slug` (GitHub `repo`). `queue()` reads the queue as it
// stands, `gate()` gives the pass's check lists, `openNow()` its open-PR list, and `shOut`, `handlers` and `report` are the pass's.
export const askApprovalsStep = ({ slug, repo, queue, gate, openNow, perm, dry, passAt, shOut, handlers, report }) => ({
  name: 'approvals asked',
  snapshot: () => ({ requested: requestsNow(openNow), tickets: queue().tickets, batchPr: batchPr(queue()), own: (t) => ownPr(slug, t), red: (t) => evaluateGate(t.pr_status?.checks ?? [], gate()).failing.length > 0, reviewers: reviewersOf(slug), perm: perm('pr-request-review'), dry, passAt }),
  decide: decideAskApprovals,
  handlers: { ...handlers, 'request-review': (a) => ({ at: new Date().toISOString(), ...shOut('gh', ['pr', 'edit', String(a.pr), '--repo', repo, '--add-reviewer', a.to.join(',')]) }) },
  report,
});
