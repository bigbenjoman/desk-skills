// The approval a PR of the person's own waits on, asked of the people who can give it. GitHub takes no
// approval from a PR's author, so where the person's own account opened a ready PR and a check, or GitHub's
// review decision, asks for a person's approval, this requests a review from every §4 Code reviewer with a
// GitHub login who is not the person, under config §3 pr-request-review `yes`. Under any other value nothing
// is asked, and needs-you says so (step-owner.mjs).
//
// What was asked is kept on the ticket as approval_asked ({pr, head, to, at}, or why it was refused), so a PR
// is asked about once: again only at a new head, where the request was refused or an approval of an older
// commit no longer counts.
//
// The batch's own PR, its epic or promotion PR, is asked about the same way: no ticket owns it, so it is read
// as one (step-owner.mjs batchPr) and what was asked is kept on the queue's promotion record.
//
// A generator run by runSteps. Its actions beside the shared `set` and `report`:
//   request-review {key, pr, to}   -> {ok, out} (gh pr edit --add-reviewer)
//   set-batch {fields}             queue fields to set on the batch
import { evaluateGate } from '../gate.mjs';
import { approvalCause, batchPr, holdApproval, ownPr, reviewersOf } from '../step-owner.mjs';
import { set, say } from './shared.mjs';

// What a ready PR's approval is asked for, or null: a red check's error line, else the merge driver's note,
// GitHub's review decision or, with no check failing (`red`), a merge hold that wants the PR approved.
function wanted(t, red) {
  const cause = (t.pr_status.checks ?? []).map((c) => approvalCause(c.error)).find(Boolean);
  return cause ?? (/^approval: /.test(String(t.merge_blocked ?? '')) || (!red(t) && holdApproval(t.merge_blocked)) ? { then: '' } : null);
}

// The snapshot: tickets, batchPr (the batch's own PR as a ticket, or null), own (whether the person's account opened a ticket's PR), red (whether a check of a
// ticket's PR failed), reviewers ({name, login}s), perm (§3 pr-request-review), passAt (ISO), dry.
export function* decideAskApprovals(s) {
  const to = s.reviewers.map((p) => p.login).filter(Boolean);
  if (s.perm !== 'yes' || !to.length) return;
  for (const t of [...Object.values(s.tickets), ...(s.batchPr ? [s.batchPr] : [])]) {
    const ps = t.pr_status, pr = t.result?.pr;
    if (t.state !== 'done' || pr == null || t.merged_at || ps?.pr !== pr || ps.state !== 'OPEN' || ps.isDraft !== false || !s.own(t)) continue;
    const ask = wanted(t, s.red);
    if (!ask || (ps.approvals ?? []).some((a) => to.includes(a))) continue;
    const was = t.approval_asked?.pr === pr ? t.approval_asked : null;
    if (was && (was.head === ps.head || (!was.why && !ask.then))) continue;
    const who = to.map((l) => `@${l}`).join(' and ');
    if (s.dry) { yield say(t.key, 'advanced', `${t.key}: would request a review of PR #${pr} from ${who}, as your account opened it (dry run)`); continue; }
    const r = yield { type: 'request-review', key: t.key, pr, to };
    const why = r?.ok ? null : String(r?.out ?? 'no answer').trim().split('\n').pop();
    const kept = `approval_asked=${JSON.stringify({ pr, head: ps.head ?? null, to, at: s.passAt, ...(why ? { why } : {}) })}`;
    yield t === s.batchPr ? { type: 'set-batch', fields: [`promotion.${kept}`] } : set(t.key, kept);
    yield say(t.key, why ? 'failed' : 'advanced', why ? `${t.key}: PR #${pr} needs an approval from ${who}, but GitHub refused the review request (${why}): ${t === s.batchPr ? 'ask them for it' : 'needs-you offers hand to ask again'}`
      : `${t.key}: requested a review of PR #${pr} from ${who}: it needs an approval, and your account opened it`);
  }
}

// The step runSteps (run-phase.mjs) runs in repo `slug` (GitHub `repo`). `queue()` reads the queue as it
// stands, `gate()` gives the pass's check lists, and `shOut`, `handlers` and `report` are the pass's.
export const askApprovalsStep = ({ slug, repo, queue, gate, perm, dry, passAt, shOut, handlers, report }) => ({
  name: 'approvals asked',
  snapshot: () => ({ tickets: queue().tickets, batchPr: batchPr(queue()), own: (t) => ownPr(slug, t), red: (t) => evaluateGate(t.pr_status?.checks ?? [], gate()).failing.length > 0, reviewers: reviewersOf(slug), perm: perm('pr-request-review'), dry, passAt }),
  decide: decideAskApprovals,
  handlers: { ...handlers, 'request-review': (a) => shOut('gh', ['pr', 'edit', String(a.pr), '--repo', repo, '--add-reviewer', a.to.join(',')]) },
  report,
});
