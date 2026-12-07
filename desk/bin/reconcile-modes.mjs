// The reconcile step's modes (pass/reconcile.mjs): config §3b "Reconcile typed waits" (auto-reconcile;
// unset is off) and one row per rule (unset is on), each rule running at the lower of the two. Kept at
// the top level so the supervisor reads them as the pass does, with the rules' preconditions that need
// no read beyond the queue, which the decider shares (decider.mjs CODE_SETTLES) so the two cannot drift.
import { isHeld, spinePark, leftPark, stoppedHold, dateHeld } from './batch-state.mjs';
import { UNREADABLE } from './clears-when.mjs';
import { blockersOf } from './queue-states.mjs';

export const MASTER_ROW = 'auto-reconcile';
export const RULES = Object.freeze(['reconcile-done-merged', 'reconcile-person-step', 'reconcile-landed-hold', 'reconcile-typed-clears', 'reconcile-retry']);
const RANK = { off: 0, shadow: 1, on: 2 };
const modeOf = (raw, unset) => { const v = String(raw ?? '').trim().toLowerCase(); return Object.hasOwn(RANK, v) ? v : unset; };
// Each rule's mode, from `read(rowId)`: the lower of the master row (unset is off) and its own (unset is on).
export function ruleModes(read) {
  const master = modeOf(read(MASTER_ROW), 'off');
  return Object.fromEntries(RULES.map((r) => {
    const own = modeOf(read(r), 'on');
    return [r, RANK[own] < RANK[master] ? own : master];
  }));
}
export const anyRule = (modes) => Object.values(modes).some((m) => m !== 'off');

// The settle verbs' rows (pass/settle.mjs has the verbs), here for the same reason as the rules'.
export const RELEASE_LANDED = 'settle-release-landed';
export const CLOSE_SUPERSEDED = 'settle-close-superseded';
export const SETTLE_ROWS = Object.freeze([RELEASE_LANDED, CLOSE_SUPERSEDED]);
// Each verb's mode, from `read(rowId)`: unset or unknown is off.
export function settleModes(read) {
  return Object.fromEntries(SETTLE_ROWS.map((r) => [r, modeOf(read(r), 'off')]));
}
// What a verb remembers it did, so the same verb on the same target at the same head runs once.
export const ranId = (verb, target, head) => `${verb}|${target}|${head ?? ''}`;
// Landed holds are released by the settle verb where its row is not off, else by the reconcile rule.
export const landedRule = (modes) => ((modes?.[RELEASE_LANDED] ?? 'off') !== 'off' ? RELEASE_LANDED : 'reconcile-landed-hold');
// Whether the settle verb released `t` behind the blockers `by` and it was held again since, by a person:
// the ticket written after the release. One unchanged since (`was`, its updated_at at the release) is a
// release whose queue write was lost, so it runs again. `ran` is the reconcile ledger's.
export function heldAgain(t, by, ran) {
  const prior = ran?.[ranId(RELEASE_LANDED, t.key, [...by].sort().join(','))];
  return !!prior && (t.updated_at ?? null) !== (prior.was ?? null);
}

export const claimed = (t) => !!t?.park?.claim?.session;
// A parked ticket the step may act on: not one a session holds, nor a spine's or finished batch's park.
export const ownPark = (t) => t?.state === 'parked' && !claimed(t) && !spinePark(t) && !leftPark(t);
// The blockers of a hold the landed-hold rule reads, or none where it leaves the hold alone.
export const landedHoldBlockers = (t) => (!t || !isHeld(t) || stoppedHold(t) || dateHeld(t) || claimed(t) ? [] : blockersOf(t));

// Every ticket key a line of prose names, once each.
export const keysNamed = (text, pattern) => {
  const own = pattern ? [...String(text ?? '').matchAll(new RegExp(`(?<![A-Za-z0-9_])(?:${pattern})(?![A-Za-z0-9_])`, 'gi'))].map((m) => m[0]) : [];
  const other = String(text ?? '').match(/(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9_]*-\d+(?![A-Za-z0-9_])/g) ?? [];
  return [...new Set([...own, ...other].map((k) => k.toUpperCase()))];
};
// The other tickets an unreadable clears-when of an own park names, or null where the typed-clears rule
// reads none; and of those, the one key it types the wait on (exactly one, of §4 Ticket key pattern's shape).
export function clearsKeys(t, pattern) {
  const c = t?.park?.clears_when;
  if (!ownPark(t) || isHeld(t) || c?.kind !== UNREADABLE) return null;
  return keysNamed(c.text, pattern).filter((k) => k !== String(t.key).toUpperCase());
}
export const typedKey = (keys, pattern) => (keys?.length === 1 && pattern && new RegExp(`^(?:${pattern})$`, 'i').test(keys[0]) ? keys[0] : null);

// A failed ticket's standing line while the retry rule holds a requeue for it: the pass prints it only then.
export const retryTimerLine = (key, why, due) => `${key}: FAILED (${why}) — reconcile requeues it at ${due}, or sooner on changed evidence`;
export const isRetryTimerLine = (line, key) => String(line ?? '').startsWith(`${key}: FAILED (`) && / — reconcile requeues it at \S+, or sooner on changed evidence$/.test(String(line));
