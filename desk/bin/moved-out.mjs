// The source copies a cut-off move left behind. queue.mjs transfer writes the tickets it moves into their new
// batch's queue first and takes them out of the old one second, so a move cut off between the two writes
// leaves each in both. The new batch's copy records the move (moved_from), and every read of the old queue's
// tickets (batch-state.mjs readQueue and readQueueSeen, a pass's queue-writer.mjs queueWriter, readSettled
// below) takes the old copy out by that record, so a ticket is in one batch whoever reads it; the next write
// there makes it so on disk.
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, normalize } from 'node:path';
import { BATCHES_DIR, namedBatches } from './desk-env.mjs';
import { parsedFile } from './parse-cache.mjs';
import { ledgerTarget } from './queue-ledger.mjs';
import { keys } from './queue-store.mjs';

// The other queues of the repo whose batch keeps its queue at `file`, archived batches left out.
export function siblingQueues(file) {
  if (basename(file) !== 'queue.json') return [];
  const { repoDir } = ledgerTarget(file);
  return [join(repoDir, 'queue.json'), ...namedBatches(repoDir).map((n) => join(repoDir, BATCHES_DIR, n, 'queue.json'))]
    .filter((f) => f !== normalize(file) && existsSync(f));
}

// Queue `file`'s tickets that a move brought there, as [key, moved_from]. One that cannot be read brought none.
const arrivals = (file) => parsedFile('moved in', file, () => {
  try {
    const text = readFileSync(file, 'utf8');
    if (!text.includes('"moved_from"')) return [];
    return Object.entries(JSON.parse(text).tickets ?? {}).flatMap(([key, t]) => (Array.isArray(t?.moved_from?.admitted) ? [[key, t.moved_from]] : []));
  } catch { return []; }
});

// The entries of `tickets` (queue `file`'s live ones) that another batch's copy records as moved there, as
// [key, moved_from]. A move lists when each entry it carried on from was added (`admitted`), so a ticket
// admitted here again since is not one of them; nor is one moved back here after that move.
export function movedOut(file, tickets) {
  if (!tickets || !Object.keys(tickets).length) return [];
  return siblingQueues(file).flatMap(arrivals).filter(([key, from]) => {
    const t = Object.hasOwn(tickets, key) ? tickets[key] : null;
    return !!t && from.admitted.some((at) => (at ?? null) === (t.added_at ?? null)) && String(from.at) > String(t.moved_from?.at ?? '');
  });
}

// Takes `key` out of queue `q`, moved to another batch; `from` is its moved_from there. No ticket left here
// collides with it or is merge-ordered behind it now; one whose Jira blocker it is (`left.ordered`)
// merges only once it lands (merge_after). An epic whose plan waits on the person (`left.epic`) notes where
// its child went: the supervisor's next plan tick discards the batch once no unfinished child is left
// (epic-plan.mjs actOnPlan), naming these.
export function takeOut(q, key, from) {
  const left = from.left ?? {};
  delete q.tickets[key];
  for (const o of Object.values(q.tickets)) {
    if (o.collides_with) o.collides_with = keys(o.collides_with).filter((k) => k !== key).join('|') || null;
    if (keys(o.merge_order).includes(key)) o.merge_order = keys(o.merge_order).filter((k) => k !== key).join('|') || null;
    if (left.ordered?.includes(o.key)) o.merge_after = [...new Set([...keys(o.merge_after), key])].join('|');
  }
  const epic = left.epic && Object.hasOwn(q.tickets, left.epic) ? q.tickets[left.epic] : null;
  if (epic) epic.moved_out = [...(Array.isArray(epic.moved_out) ? epic.moved_out : []), { key, to: left.to, base: left.base, at: from.at }];
}

// Queue `q`, read from `file`, without the copies a cut-off move left in it. -> `q`, changed in place.
export function settleMoved(file, q) {
  for (const [key, from] of movedOut(file, q?.tickets)) takeOut(q, key, from);
  return q;
}

// Queue `file` as plain JSON, settled so, for a reader of its tickets that wants neither its archive nor
// readQueue's refusal. Throws where the file cannot be read or parsed.
export const readSettled = (file) => settleMoved(file, JSON.parse(readFileSync(file, 'utf8')));
