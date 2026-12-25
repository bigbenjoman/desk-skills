// A ticket's PR a pass could not read, for its status or as a draft to undraft, kept on the ticket as
// `pr_unread` { pr, since, why, asked }: `since` the first pass in a row that could not, `why` the read's
// reason. It is said on that first pass, and once UNREAD_LIMIT_MS has passed it is the person's: `asked` is
// set, needs-you lists the PR as one item with the reason (unreadPrItems), and neither is reworded after.
// The item is its own, not the ticket's PR row, as that row is drawn from a status this PR may never have
// had. The first pass that reads the PR drops it.
import { samePr } from '../desk-q-merge-holds.mjs';
import { owesReopen } from '../queue-store.mjs';
import { set, waitOn } from './shared.mjs';
import { minute } from './stuck-prs.mjs';

export const UNREAD_LIMIT_MS = 60 * 60 * 1000;
export const PR_UNREAD = 'pr-unread';

// What this pass's PR reads came to, by ticket key. `note` keeps the first read that failed: its PR, the
// last line of its reason, whether it was a draft's (`pr-view`), and `hold`, why GitHub's budget holds reads
// (`held()`), which says nothing of the PR. `read` is each ticket whose status was read. `unread` is every
// PR whose status was not, those left for the budget included: the outage hold keeps what it holds of them
// (fix-tries.mjs outagePlan).
export function prUnreads(held) {
  const notes = new Map();
  const note = ({ key, pr, type }, why) => {
    if (!notes.has(key)) notes.set(key, { pr, draft: type === 'pr-view', hold: held() || null, why: String(why || 'the read gave no reason').trim().split('\n').pop() });
  };
  return { notes, note, read: new Set(), unread: new Set() };
}

// Whether PR n of ticket t is known merged or closed, so no read of it is owed: one closed to start its CI
// is still to reopen.
const over = (t, n) => (t.state === 'done' && t.merged_at != null)
  || (samePr(t.pr_status?.pr, n) && (t.pr_status.state === 'MERGED' || (t.pr_status.state === 'CLOSED' && !owesReopen(t))));

// The snapshot: { tickets, notes and read (prUnreads'), dry, at (the pass's time) }.
// Actions: `set`, `out` and `report`, as pass/undraft.mjs has them.
export function* decideUnread({ tickets, notes, read, dry, at }) {
  const holding = [...notes.values()].find((x) => x.hold)?.hold ?? null;
  const drafts = [];
  for (const t of Object.values(tickets)) {
    const noted = notes.get(t.key), x = noted && !over(t, noted.pr) ? noted : null, was = t.pr_unread ?? null;
    if (x?.hold && x.draft) drafts.push(`#${x.pr}`);
    if (!x || x.hold) {
      // A budget hold neither starts, ages nor ends one, unless the ticket has moved on from that PR.
      const own = was && !over(t, was.pr) && (t.state !== 'done' || samePr(was.pr, t.result?.pr));
      const stays = own && (x ? samePr(x.pr, was.pr) : holding && !read.has(t.key));
      if (was && !stays && !dry) yield set(t.key, 'pr_unread=null');
      continue;
    }
    const kept = samePr(was?.pr, x.pr) ? was : null;
    let spell = kept ?? { pr: x.pr, since: at, why: x.why };
    if (!spell.asked && Date.parse(at) - Date.parse(spell.since) >= UNREAD_LIMIT_MS) spell = { ...spell, why: x.why, asked: at };
    if (spell !== kept && !dry) yield set(t.key, `pr_unread=${JSON.stringify(spell)}`);
    if (spell.asked) yield waitOn(null, 'step', `${t.key}: PR UNREAD — PR #${x.pr} has not been read since ${spell.since}: ${spell.why}. Nothing undrafts, fixes or merges it on a read desk does not have`);
    else if (!kept) yield { type: 'out', line: `PR #${x.pr} (${t.key}) was not read this pass: ${x.why}; each pass tries again, and needs-you lists it after ${UNREAD_LIMIT_MS / 60000} minutes` };
  }
  if (drafts.length) yield { type: 'out', line: `undraft: ${holding}, so ${drafts.length} draft(s) were left unread, not failed (${drafts.join(', ')}); the next pass reads them` };
}

// needs-you's items for `batches` (its batch reads): each PR unread past the limit, once however many
// tickets are on it, whatever its ticket's state. `ghRepo(batch)` names its repo on GitHub.
export function unreadPrItems(batches, ghRepo) {
  const seen = new Set();
  return batches.filter((b) => !b.error && b.q).flatMap((r) => Object.values(r.q.tickets ?? {}).flatMap((t) => {
    const u = t.pr_unread, id = `${r.slug}#${u?.pr}`;
    if (!u?.asked || over(t, u.pr) || seen.has(id)) return [];
    seen.add(id);
    const since = Date.parse(u.since), gone = 'the first pass that reads it drops this item';
    return [{ r, dir: r.stateDir, t: { key: `${PR_UNREAD}:${t.key}` }, item: { kind: 'pr-unread', repoLevel: true, ticket: t.key, pr: Number(u.pr),
      need: `PR #${u.pr} (${t.key}) has not been read by any pass since ${minute(since)}, so nothing moves it on: ${u.why}. Check it on GitHub (\`gh pr view ${u.pr} --repo ${ghRepo(r)}\` shows what GitHub answers) and settle what stops the read`,
      actions: [['done', null, `records nothing: the next pass reads the PR again, and ${gone}`], ['not-now']],
      doneSays: `noted: the next pass reads PR #${u.pr} again, and ${gone}; done records nothing.`,
      since } }];
  }));
}
