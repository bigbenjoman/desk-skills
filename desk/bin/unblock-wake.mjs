// What a merge may unblock, and the supervisor's wake for it. A ticket's own merge names itself. An epic
// or promotion PR's names the epic and every child it carried from the batch's base, since a ticket held
// behind one of those in another batch waits for its code on the default branch, not on that base.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import * as E from './desk-env.mjs';
import { isHeld, parkKind, promotionPr, readQueue } from './batch-state.mjs';
import { listBatches } from './batches.mjs';
import { blockersOf } from './queue-states.mjs';
import { everyTicket } from './queue-store.mjs';

// When ticket `t` last merged: a reworked one keeps its first merge as merged_at. Null for none.
export const lastMergedAt = (t) => [t?.merged_at, t?.merge?.at].filter(Boolean).sort((a, z) => Date.parse(a) - Date.parse(z)).at(-1) ?? null;

// The merges a queue's `promotion` records, each named by its PR and time. `promotion.landed` ({ pr,
// merged_at }) is one the archive check read that was not the batch's last: it is no slice's record, which
// a pass still writes, but it counts as one here, so the merge wakes once whichever is written first.
const mergeId = (m) => `${m.pr}@${m.merged_at}`;
const slicesOf = (p) => [...(Array.isArray(p?.merged) ? p.merged : []), ...(p?.landed ? [p.landed] : [])];
const mergesOf = (p) => new Set([...slicesOf(p), ...(p?.merged_at ? [p] : [])].map(mergeId));
// The promotion merge that carried ticket `t`'s last merge, or null.
const carrierOf = (q, t) => promotionPr({ ...q, promotion: { ...q?.promotion, merged: slicesOf(q?.promotion) } }, { merged_at: lastMergedAt(t) });

// The keys that landed with the promotion or epic merges queue `q` records and `was`, its `promotion`
// before, did not: its epic, and each child, archived ones included, whose last merge one of them carried.
function landedSince(was, q) {
  const before = mergesOf(was);
  const fresh = new Set([...mergesOf(q?.promotion)].filter((id) => !before.has(id)));
  if (!fresh.size) return [];
  const carried = Object.values(everyTicket(q)).filter((t) => { const m = carrierOf(q, t); return m && fresh.has(mergeId(m)); });
  return [...(q.epic ? [q.epic] : []), ...carried.map((t) => t.key)];
}
// The keys that landed on the default branch with no merge recorded for them, in a batch `q` whose base
// is all there: every merged child no recorded promotion carried, and the epic where its PR merged (`epic`).
export const landedUnrecorded = (q, { epic = false } = {}) => [...(epic && q?.epic ? [q.epic] : []),
  ...Object.values(everyTicket(q)).filter((t) => lastMergedAt(t) && !carrierOf(q, t)).map((t) => t.key)];

// The tickets of queue `q` held behind any of `keys`.
export const heldBehind = (q, keys) => Object.values(q?.tickets ?? {}).filter((x) => isHeld(x) && parkKind(x) === 'hold' && blockersOf(x).some((k) => keys.includes(k)));

// Wakes the supervisor for each ticket the landing of `keys` may unblock, in queue `file` and the repo's
// other batches, rather than leaving it to the interval or an idle batch's recheck. With no supervisor here
// none starts, and a wake that fails leaves it to them.
export function wakeUnblocked(keys, file = null) {
  if (!keys.length) return;
  try {
    const slug = E.repoSlug();
    const files = new Set([...(file ? [file] : []), ...listBatches(slug).map((b) => b.queue)].map((f) => resolve(f)));
    for (const f of files) {
      if (!existsSync(f)) continue;
      let held = [];
      try { held = heldBehind(readQueue(f), keys); } catch { /* unreadable: its own interval */ }
      for (const x of held) try { E.wakeBatch(slug, x.key, 'unblocked'); } catch { /* as above */ }
    }
  } catch { /* outside a repo there is no supervisor to wake */ }
}

// The same for the promotion or epic merges a write of queue `file` recorded, `was` being its `promotion`
// before that write and `now` after it. Every writer of a batch's fields calls it once the write is made,
// so it never throws: the write stands, and a record it cannot read leaves the wake to the interval.
export function wakePromoted(file, was, now) {
  try {
    const before = mergesOf(was);
    if ([...mergesOf(now)].some((id) => !before.has(id))) wakeUnblocked(landedSince(was, readQueue(file)), file);
  } catch { /* as above */ }
}
