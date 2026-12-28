// The PRs the unblock pass stopped trying (unblock-tries.mjs), as needs-you says them. The record is on the
// PR's ticket (`unblock_stop`) or, for a batch's own epic PR, on `promotion.unblock_stop`: { pr, head, holds,
// tried: [{ what, at }], at }. A PR needs-you lists already says it there (stopWords); any other gets an item
// of its own, `unblock-stop:<KEY>`. It goes once the PR merges or closes, while a try is on it, and once the
// unblock pass clears the record, as the PR is stuck no longer or frees something else. done records nothing.
import { prStatusOf, routedOpen } from './batch-state.mjs';
import { timeOf } from './desk-q-model.mjs';
import { draftWaits } from './draft-hold.mjs';
import { sameHead } from './merge-log.mjs';
import { andList } from './needs-you-contract.mjs';
import { utc } from './utc.mjs';

export const UNBLOCK_STOP = 'unblock-stop';

// What desk tried on a PR it stopped trying, or '' with no record.
export const stopWords = (stop) => (stop?.tried?.length
  ? `Desk has stopped trying this PR itself: ${stop.tried.length} tries changed nothing it frees (${stop.tried.map((x) => `${x.what}, ${utc(x.at)}`).join('; ')}).` : '');

// Ticket `t`'s stop while it stands, else null.
export function stopOf(t) {
  const s = t?.unblock_stop, ps = prStatusOf(t);
  return s && ps?.state === 'OPEN' && Number(ps.pr) === Number(s.pr) && sameHead(ps.head, s.head) && !(t.fix && !t.fix.finished) ? s : null;
}

// The items of the stopped PRs of `batches` that have no row of their own: `listed(r)` gives the keys that do.
// One routed to someone has none until they answer: the note that it was routed says what desk tried. Nor has
// a draft the person holds until another PR merges, while it waits.
export const stopItems = (batches, listed) => batches.filter((r) => !r.error && r.q).flatMap((r) => {
  const stopped = Object.values(r.q.tickets ?? {}).filter((t) => stopOf(t) && !routedOpen(t) && !draftWaits(t));
  if (!stopped.length) return [];
  const rows = listed(r);
  return stopped.filter((t) => !rows.has(t.key)).map((t) => {
    const s = stopOf(t);
    return { r, dir: r.stateDir, t: { key: `${UNBLOCK_STOP}:${t.key}` }, item: { kind: UNBLOCK_STOP, repoLevel: true, ticket: t.key, pr: Number(s.pr),
      need: `${t.key}'s PR #${s.pr} is still stuck${s.holds?.length ? `, holding ${andList(s.holds)}` : ''}. ${stopWords(s)} Fix it yourself, or send it to a worker with what to change: queue.mjs handback ${t.key} "<what to fix>"`,
      actions: [['done', null, 'records nothing: this item goes once the PR merges, is stuck no longer, or frees something else'], ['not-now']],
      doneSays: `noted: this item goes once PR #${s.pr} merges, is stuck no longer, or frees something else; done records nothing.`,
      since: timeOf(s.at) } };
  });
});
