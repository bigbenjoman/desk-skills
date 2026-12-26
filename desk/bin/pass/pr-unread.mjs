// A PR a pass could not read, for its status or for what its next step needs, kept on its ticket as `pr_unread`
// { pr, since, why, asked }, or on the batch's `promotion` for its own promotion or epic PR: `since` the
// first pass in a row that could not, `why` the read's reason. It is said on that first pass, and once
// UNREAD_LIMIT_MS has passed it is the person's: `asked` is set, needs-you lists the PR as one item with
// the reason (unreadPrItems), and neither is reworded after. The item is its own, not the ticket's PR row,
// as that row is drawn from a status this PR may never have had. A pass that reads the PR drops it.
import { reworked } from '../batch-state.mjs';
import { samePr } from '../desk-q-merge-holds.mjs';
import { owesReopen } from '../queue-store.mjs';
import { runsInCloud, set, waitOn } from './shared.mjs';
import { minute } from './stuck-prs.mjs';

export const UNREAD_LIMIT_MS = 60 * 60 * 1000;
export const PR_UNREAD = 'pr-unread';
export const BATCH_PR = 'promotion';

// The reads made after another read of the PR answered, so they count though it did: a draft's, and what the
// pass, a fix try or a cloud session needs next (its head, reviews, events, commits, checks or body).
const LATER_READS = new Set(['pr-view', 'pr-next']);
// What this pass's PR reads came to. `note` keeps, by ticket key, the first read that failed: its PR, the
// last line of its reason, whether it was a draft's (`pr-view`), and `hold`, why GitHub's budget holds
// reads (`held()`), which says nothing of the PR. `got` is a read that answered: the status read, or, for a
// ticket whose fix try is queued or whose cloud session is running, the one made instead of it.
// `next` makes one of a step's later reads for its action `a` ({ key, pr, type }, no key for the batch's own
// PR) and gives back what `make(unread)` does: noted as `make` calls `unread(why)`, so one that then throws is
// kept too. Where it returns without that call, the same action's earlier failure in this pass is dropped, so
// the last of its reads decides; `got` leaves it, as a status read says nothing of that action's own read.
// `unread` is for a read that failed, never for one that answered with a moved head.
// `unread` is every PR whose status was not read, those left for the budget included: the outage hold keeps
// what it holds of them (fix-tries.mjs outagePlan).
export function prUnreads(held) {
  const notes = new Map(), read = new Set();
  const note = ({ key, pr, type, step = null }, why) => {
    if (notes.has(key) || (!LATER_READS.has(type) && read.has(String(pr)))) return;
    notes.set(key, { pr, ...(step && { step }), draft: type === 'pr-view', hold: held() || null, why: String(why || 'the read gave no reason').trim().split('\n').pop() });
  };
  const next = ({ key = BATCH_PR, pr, type }, make) => {
    let failed = false;
    const gave = make((why) => { failed = true; note({ key, pr, type: 'pr-next', step: type }, why); });
    if (!failed && notes.get(key)?.step === type) notes.delete(key);
    return gave;
  };
  const got = ({ key, pr }) => { if (!notes.get(key)?.step) notes.delete(key); read.add(String(pr)); };
  return { notes, read, note, next, got, unread: new Set() };
}

// Whether PR n of ticket t is known merged or closed, so no read of it is owed: one closed to start its CI
// is still to reopen, and a reworked ticket's merge was an earlier PR's.
const over = (t, n) => (t.state === 'done' && t.merged_at != null && samePr(t.result?.pr, n) && !reworked(t))
  || (samePr(t.pr_status?.pr, n) && (t.pr_status.state === 'MERGED' || (t.pr_status.state === 'CLOSED' && !owesReopen(t))));
// Whether the ticket has left PR n, which nothing read this pass: a worker here has it (a cloud session's
// PR is still the pass's to read), or it is done on another PR still open.
const left = (t, n, holding) => (t.state === 'running' ? !holding && !runsInCloud(t)
  : t.state === 'done' && t.result?.pr != null && !samePr(t.result.pr, n) && !over(t, t.result.pr));

// The tickets of queue `q`, and its own promotion or epic PR where it has one open, as one more.
const rowsOf = ({ tickets, promotion: p }) => [...Object.values(tickets ?? {}),
  ...(p?.pr != null && !p.merged_at ? [{ key: BATCH_PR, state: 'done', result: { pr: p.pr }, pr_unread: p.pr_unread }] : [])];
const nameOf = (t) => (t.key === BATCH_PR ? 'the batch\'s own' : t.key);
const keep = (t, v) => (t.key === BATCH_PR ? { type: 'set-batch', fields: [`promotion.pr_unread=${v}`] } : set(t.key, `pr_unread=${v}`));

// The snapshot: { tickets, promotion (the queue's), notes and read (prUnreads'), openPrs() (the pass's
// open-PR list, or null unread), dry, at (the pass's time) }.
// Actions: `set`, `set-batch`, `out` and `report`, as pass/promotion-pr.mjs has them.
export function* decideUnread({ tickets, promotion, notes, read, openPrs, dry, at }) {
  const holding = [...notes.values()].find((x) => x.hold)?.hold ?? null;
  const stillOpen = (n) => { const prs = openPrs(); return !prs || prs.some((p) => samePr(p.number, n)); };
  const drafts = [];
  for (const t of rowsOf({ tickets, promotion })) {
    const noted = notes.get(t.key), x = noted && !over(t, noted.pr) ? noted : null, was = t.pr_unread ?? null;
    if (x?.hold && x.draft) drafts.push(`#${x.pr}`);
    if (!x || x.hold) {
      // Kept until a pass reads the PR: a budget hold, or an open-PR list that could not be read, ends none.
      const stays = was && !over(t, was.pr) && (samePr(x?.pr, was.pr)
        || (!read.has(String(was.pr)) && !left(t, was.pr, holding) && stillOpen(was.pr)));
      if (was && !stays && !dry) yield keep(t, 'null');
      continue;
    }
    const kept = samePr(was?.pr, x.pr) ? was : null;
    let spell = kept ?? { pr: x.pr, since: at, why: x.why };
    if (!spell.asked && Date.parse(at) - Date.parse(spell.since) >= UNREAD_LIMIT_MS) spell = { ...spell, why: x.why, asked: at };
    if (spell !== kept && !dry) yield keep(t, JSON.stringify(spell));
    if (spell.asked) yield waitOn(null, 'step', `${nameOf(t)}: PR UNREAD — PR #${x.pr} has not been read since ${spell.since}: ${spell.why}. Nothing undrafts, fixes or merges it on a read desk does not have`);
    else if (!kept) yield { type: 'out', line: `PR #${x.pr} (${nameOf(t)}) was not read this pass: ${x.why}; each pass tries again, and needs-you lists it after ${UNREAD_LIMIT_MS / 60000} minutes` };
  }
  if (drafts.length) yield { type: 'out', line: `undraft: ${holding}, so ${drafts.length} draft(s) were left unread, not failed (${drafts.join(', ')}); the next pass reads them` };
}

// needs-you's items for `batches` (its batch reads): each PR unread past the limit, once however many
// tickets are on it, whatever its ticket's state. `ghRepo(batch)` names its repo on GitHub.
export function unreadPrItems(batches, ghRepo) {
  const seen = new Set();
  return batches.filter((b) => !b.error && b.q).flatMap((r) => rowsOf(r.q).flatMap((t) => {
    const u = t.pr_unread, id = `${r.slug}#${u?.pr}`;
    if (!u?.asked || over(t, u.pr) || seen.has(id)) return [];
    seen.add(id);
    const since = Date.parse(u.since), gone = 'the first pass that reads it drops this item';
    return [{ r, dir: r.stateDir, t: { key: `${PR_UNREAD}:${t.key}` }, item: { kind: 'pr-unread', repoLevel: true, ...(t.key === BATCH_PR ? {} : { ticket: t.key }), pr: Number(u.pr),
      need: `PR #${u.pr} (${nameOf(t)}) has not been read by any pass since ${minute(since)}, so nothing moves it on: ${u.why}. Check it on GitHub (\`gh pr view ${u.pr} --repo ${ghRepo(r)}\` shows what GitHub answers) and settle what stops the read`,
      actions: [['done', null, `records nothing: the next pass reads the PR again, and ${gone}`], ['not-now']],
      doneSays: `noted: the next pass reads PR #${u.pr} again, and ${gone}; done records nothing.`,
      since } }];
  }));
}
