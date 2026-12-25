// A done ticket's PR a pass could not read, for its status or as a draft to undraft, kept on the ticket as
// `pr_unread` { pr, since, why, asked }: `since` the first pass in a row that could not, `why` the read's
// reason. It is said on that first pass, and once UNREAD_LIMIT_MS has passed it is the person's: `asked` is
// set, needs-you lists the PR as one item with the reason (desk-q-waits.mjs unreadAsked), and neither is
// reworded after. The first pass that reads the PR drops it.
import { samePr } from '../desk-q-merge-holds.mjs';
import { set, waitOn } from './shared.mjs';

export const UNREAD_LIMIT_MS = 60 * 60 * 1000;

// The reads that failed this pass: `why` maps a PR number, as text, to the first reason noted for it, or to
// null for one held back for GitHub's budget (`held()`), which says nothing of the PR. `unread` is every PR
// whose status the status step did not read, those left for the budget included: the outage hold keeps what
// it holds of them (fix-tries.mjs outagePlan).
export function prUnreads(held) {
  const why = new Map();
  return { why, unread: new Set(), note: (n, reason) => { if (!why.has(String(n))) why.set(String(n), held() ? null : String(reason || 'the read gave no reason').trim().split('\n').pop()); } };
}

// The snapshot: { tickets, why and unread (prUnreads'), dry, at (the pass's time), causeOf(t) (whose step the
// ticket's line is) }.
// Actions: `set`, `out` and `report`, as pass/undraft.mjs has them.
export function* decideUnread({ tickets, why, unread, dry, at, causeOf }) {
  const unasked = new Set([...unread].map(String));
  for (const t of Object.values(tickets)) {
    const n = t.state === 'done' && !t.merged_at && !['MERGED', 'CLOSED'].includes(t.pr_status?.state) ? t.result?.pr ?? null : null;
    const kept = samePr(t.pr_unread?.pr, n) ? t.pr_unread : null;
    const reason = n == null ? undefined : why.get(String(n));
    if (!reason) {
      const heldBack = kept && (reason === null || unasked.has(String(n)));
      if (t.pr_unread && !heldBack && !dry) yield set(t.key, 'pr_unread=null');
      continue;
    }
    let spell = kept ?? { pr: n, since: at, why: reason };
    if (!spell.asked && Date.parse(at) - Date.parse(spell.since) >= UNREAD_LIMIT_MS) spell = { ...spell, why: reason, asked: at };
    if (spell !== kept && !dry) yield set(t.key, `pr_unread=${JSON.stringify(spell)}`);
    if (spell.asked) yield waitOn(null, causeOf?.(t) ?? 'step', `${t.key}: PR UNREAD — PR #${n} has not been read since ${spell.since}: ${spell.why}. Nothing undrafts, fixes or merges it on a read desk does not have`);
    else if (!kept) yield { type: 'out', line: `PR #${n} (${t.key}) was not read this pass: ${reason}; each pass tries again, and needs-you lists it after ${UNREAD_LIMIT_MS / 60000} minutes` };
  }
}
