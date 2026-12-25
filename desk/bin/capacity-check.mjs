// When a batch whose waiting tickets are held by a subscription's limit is looked at again: the one check
// kept in <batch state>/supervisor.check.json, so it outlives a restart and comes due with no worker
// running. The supervisor writes it from each pass's decision line and wakes a pass for it
// (supervisor.mjs armCheck, awaitCheck). A check coming due only starts a pass, which judges the
// subscription again: it lifts no hold and makes no model call.
//
//   { v, event, pool: { vendor, login }, resets_at, set_at, due_at, tries }
//     event   reset  the limit's known reset, plus up to RESET_JITTER_MS so repos on one pool spread out
//             retry  the pool could not be read past its reset, or the pass due left no record: at
//                    growing waits (retry-wait.mjs)
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';
import { isEndpointVendor } from './machine.mjs';
import { nextActivities } from './next-activity.mjs';
import { retryWait, stillWaiting } from './retry-wait.mjs';

const RESET_JITTER_MS = 30_000;
const iso = (ms) => new Date(ms).toISOString();
const ms = (at) => { const t = Date.parse(at ?? ''); return Number.isFinite(t) ? t : null; };

export const checkDue = (check, now = Date.now()) => !!check && !stillWaiting(check.set_at, check.due_at, now);

const samePool = (a, b) => a?.vendor === b?.vendor && a?.login === b?.login;
const retryOf = (check, { now, retryAt = null, random }) => {
  const tries = (check.event === 'retry' ? Number(check.tries) || 0 : 0) + 1;
  return { ...check, event: 'retry', set_at: iso(now), due_at: iso(retryAt > now ? retryAt : now + retryWait(tries, random)), tries };
};
// A due check whose pass left no decision line (killed, refused, or held off by a lock), kept and tried later.
export const deferCheck = (check, { now = Date.now(), random = Math.random } = {}) => retryOf(check, { now, random });

// The check a pass's decision `line` leaves, `prev` the one kept before it, or null where no waiting ticket
// is held by a pool's limit. Only an endpoint provider (OpenCode Go, Token Pass) is retried past its reset,
// as only its reading can be made again at no cost: a Claude or Codex limit is the pass's own to judge there.
// `retryAt(pool)` is when that pool's reader may next be called (ms), or null.
export function nextCheck(prev, line, { now = Date.now(), retryAt = () => null, random = Math.random } = {}) {
  const at = ms(line?.at);
  if (at == null || !line.usage) return null;
  // Judged as the pass began: a reset that came while it ran is due at once.
  const held = nextActivities(line, { now: at }).activities.filter((a) => a.pool && ['usage', 'no-login'].includes(a.reason));
  // The limit the line names, which a ticket on another subscription can wait for too.
  const pool = { vendor: line.usage.vendor, login: line.usage.login };
  const reset = held.find((a) => a.next?.event === 'usage-reset' && a.next.at != null)?.next.at;
  if (reset) {
    if (prev?.event === 'reset' && prev.resets_at === reset && samePool(prev.pool, pool) && stillWaiting(prev.set_at, prev.due_at, now)) return prev;
    return { v: 1, event: 'reset', pool, resets_at: reset, set_at: iso(now), due_at: iso(ms(reset) + Math.round(random() * RESET_JITTER_MS)), tries: 0 };
  }
  if (!held.length || !isEndpointVendor(pool.vendor)) return null;
  const tried = prev?.event === 'retry' && samePool(prev.pool, pool) ? prev.tries : 0;
  return retryOf({ v: 1, event: 'retry', pool, resets_at: line.usage.resets_at ?? null, tries: tried }, { now, retryAt: retryAt(pool), random });
}

const checkPath = (state) => join(state, 'supervisor.check.json');
export function readCheck(state) {
  try { const c = JSON.parse(readFileSync(checkPath(state), 'utf8')); return c?.v === 1 && c.pool ? c : null; } catch { return null; }
}
export function writeCheck(state, check) {
  if (check) writeJsonAtomic(checkPath(state), check);
  else rmSync(checkPath(state), { force: true });
}
