// The routes no worker of a repo can start on: a subscription's login or key, and its settings, that desk's
// own start checks refuse whatever the ticket. One record a repo, in its state directory, shared by its
// batches and written under a lock (pass/route-holds-run.mjs makes, checks and lifts each hold; needs-you
// lists it, needs-you-logins.mjs routeHoldItems):
//
//   route-holds.json   { <id>: { vendor, dir, model, worker_model, label, reason, review, since, checked_at,
//                                tickets: { <KEY>: { batch, extra? } } } }
//     dir       the login's folder, or the endpoint subscription's key file (its path, never the key)
//     model     the one model refused, or null where the refusal is the login's, whatever the model
//     review    the preflight line that refused, for one of the reviews' Codex settings, else null
//     tickets   each ticket that waits for it, with its batch (null: the standing one);
//               `extra`: a worker in no queue's tickets (the batch base's own, an audit's, a shadow review's),,
//               named until the next check, and again if it still waits then
//   route-holds.jsonl  one line for each hold made, lifted or, with the switch at report, only noted
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SLOW_HOLD_MS } from './codex-holds.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

// How long a held route is left alone between checks.
export const ROUTE_CHECK_MS = SLOW_HOLD_MS;

const holdsPath = (state) => join(state, 'route-holds.json');

export const holdId = ({ vendor, dir, model }) => `${vendor}-${createHash('sha256').update(JSON.stringify([vendor, dir, model ?? null])).digest('hex').slice(0, 8)}`; // cut-ok: hex

// The holds recorded in repo state directory `state`, by id. One missing or unreadable holds nothing.
export function readRouteHolds(state) {
  try {
    const all = JSON.parse(readFileSync(holdsPath(state), 'utf8'));
    return Object.fromEntries(Object.entries(all ?? {}).filter(([, h]) => h?.vendor && h.dir && h.reason && h.tickets));
  } catch { return {}; }
}

// Runs `change(holds)` on the record under its lock, and writes what it left where that differs.
//   -> what `change` returned
export function changeRouteHolds(state, change) {
  mkdirSync(state, { recursive: true });
  return withDirLock(`${holdsPath(state)}.lock`, () => {
    const holds = readRouteHolds(state);
    const was = JSON.stringify(holds);
    const out = change(holds);
    if (JSON.stringify(holds) !== was) writeJsonAtomic(holdsPath(state), holds);
    return out;
  });
}

// Whether ticket `key` of queue `q` still waits to start, so a hold still names it.
export const stillWaits = (q, key) => ['queued', 'triaged'].includes(q?.tickets?.[key]?.state);

export function logRouteHold(state, entry) {
  try {
    mkdirSync(state, { recursive: true });
    appendFileSync(join(state, 'route-holds.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
  } catch { /* the pass's own report still says it */ }
}
