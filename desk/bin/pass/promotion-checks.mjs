// What pass.mjs's promotion PR checks step (promotionChecksStep) reads and says about the check tries of a
// feature batch's promotion PR. The calls and records themselves are base-fix.mjs's.
import { FIX_TRIES_MAX } from '../base-fix.mjs';
import { checkTryRed } from './base-gate.mjs';
import { tryWhat } from './shared.mjs';

// The checks the open promotion PR `v` ({ state, head, checks }, or null) fails, by name. A review gate
// (fix-tries.mjs reviewGates: every §4 State check and the verdict job) reads the PR's review or approval,
// which no change on the base clears, so it is not counted (checkTryRed, which `lists` and `stateChecks` are for).
export const promotionFailing = (v, opts) => (!v || v.state !== 'OPEN' || v.head == null ? [] : checkTryRed(v.checks, opts));

// Why the check try `fix` of PR `n` on `base` does not start this pass: { say }, its line's end, or { held },
// what the person clears; null where it starts.
//   last, session  the base's last try, and the session of its worker while that is live
//   gate           the base gate is running in the base worktree
//   wt, wtWhy      the base worktree's path, or null and why there is none
//   noRoom         why no worker may start now, or null
//   due            its slot was claimed, under the lock, which it was only where the pass began with it due
//   holds(wt)      what in the worktree stops a try, or null
export function tryWait({ n, fix, base, last, session, gate, wt, wtWhy, noRoom, due, holds }) {
  if (session) return { say: last?.kind === 'checks' && last.pr === n ? `check try ${last.try} of ${FIX_TRIES_MAX} is at it (session ${session})` : `its check try waits on the base ${tryWhat(last)} worker on ${base}` };
  const its = `check try ${fix.try} of ${fix.of}`;
  if (gate) return { say: `${its} waits on the base gate running in the base worktree` };
  if (!wt) return wtWhy ? { held: `the base worktree could not be used: ${wtWhy}` } : { say: `${its} waits on the base worktree` };
  if (noRoom) return { say: `${its} starts once a worker may (none may this pass: ${noRoom})` };
  if (!due) return { say: `${its} starts on the next pass` };
  const held = holds(wt);
  return held ? { held } : null;
}

// The line of `promotion.repair` record `rec` on a PR at `head` with nothing for a new try to take on: its checks
// by who has them, the repair ticket `ticket` (`ticketed`), the live check try `last` (`live`), or CI again.
export function repairLine(rec, { head, ticketed, ticket, live, last }) {
  const whose = (n) => (ticketed.includes(n) ? `with repair ticket ${ticket}` : live.includes(n) ? `with check try ${last.try} of ${FIX_TRIES_MAX}` : null);
  const parts = Map.groupBy(rec.checks, whose);
  return `promotion PR #${rec.pr}: ${[...parts].map(([who, names]) => `${names.join(', ')} ${who ? `${names.length === 1 ? 'is' : 'are'} ${who}` : `${names.length === 1 ? 'runs' : 'run'} again at ${String(head).slice(0, 12)}`}`).join('; ')}`;
}
