import { samePr } from './desk-q-merge-holds.mjs';
import { RATE_LIMIT_LEAD, roundWaitText, roundWaiting } from './fix-tries.mjs';

// What desk-q's draft line says after `draft` for a check re-run once rather than sent to a fix worker
// (undraft call `u`), or null for any other call. Read in this order, the first match winning.
export function draftRerunTail(u) {
  const why = u?.why ?? '';
  // A check stuck pending: its run cancelled so the next pass re-runs it.
  if (u?.call === 'cancel') return ' · stuck check\'s run cancelled to re-run it, out of draft once green';
  // A check that failed on a rate limit is re-run once after a wait (fix-tries.mjs rateLimitCall).
  if ((u?.call === 'wait' || u?.call === 'rerun') && why.startsWith(RATE_LIMIT_LEAD)) {
    const at = u.call === 'wait' ? / re-run once at (\d{4}-\d\d-\d\d \d\d:\d\d UTC)/.exec(why)?.[1] : null;
    return ` · rate-limited check ${at ? `re-run at ${at}` : 're-run'}, out of draft once green`;
  }
  // A check stuck pending: its job re-run.
  if (u?.call === 'rerun' && /so that job is re-run$/.test(why)) return ' · stuck job re-run, out of draft once green';
  if (u?.call === 'rerun' && /failed on a GitHub read error/.test(why)) return ' · state check re-run once after a GitHub read error, out of draft once green';
  if ((u?.call === 'rerun' || (u?.call === 'wait' && /^checks re-run/.test(why))) && /ended by the runner/.test(why)) return ' · checks the runner ended re-run once, out of draft once green';
  return null;
}

// A repo's or batch's ready tickets, counted by what holds them. `hold(r, t)` is desk-q-model.mjs
// startHold and `clock(ms)` its time of day.
export function readyWaits({ hold, clock }) {
  const counted = (of) => function count(r) { return r.batches ? r.batches.reduce((a, b) => a + count(b), 0) : of(r); };
  const ready = (r) => (r.rows ?? []).filter((x) => x.k === 'ready');
  // Those only a worker or machine slot holds: they start as running workers finish.
  const unslotted = counted((r) => ready(r).filter((x) => hold(r, x.t)?.kind === 'slot').length);
  // Those the app's "ready, no free slot" callout counts (workers.ready_no_place): unslotted's and those a
  // shared file's budget holds, whose holders desk-q-model's slotHolders names in its hover card.
  // workers.ready_no_slot, which scripts read, and desk-q's own "ready with no free slot" stay unslotted's.
  const placeless = counted((r) => ready(r).filter((x) => ['slot', 'files'].includes(hold(r, x.t)?.kind)).length);
  // Those nothing holds, with a slot free, while passes run: they start at the next pass.
  const nextPassReady = counted((r) => (r.live ? ready(r).filter((x) => !hold(r, x.t)).length : 0));
  // Those the last pass held on the test lock queue: they start as runs finish, whatever slot is free.
  const lockHeldReady = counted((r) => ready(r).filter((x) => hold(r, x.t)?.kind === 'test-lock').length);
  // When the next-pass ones start, from the batches holding them only: "next pass at 04:55", "next pass of
  // each batch, from 04:55" where those batches' passes differ, or "next pass" with none recorded.
  const nextPassAt = (r) => {
    const at = [...new Set((r.batches ?? [r]).filter((b) => nextPassReady(b) > 0 && b.next != null).map((b) => b.next))];
    if (!at.length) return 'next pass';
    return at.length === 1 ? `next pass at ${clock(at[0])}` : `next pass of each batch, from ${clock(Math.min(...at))}`;
  };
  return { unslotted, placeless, nextPassReady, nextPassAt, lockHeldReady, machineLockHeld: (repos) => repos.reduce((a, r) => a + lockHeldReady(r), 0) };
}

// Whether the last pass held ticket `key` on the test lock queue while a run waited on it. Its metrics
// line counts such a ticket under slots, so it is read from the line's own list. One held only because
// that pass's own starts took the room is not: the next pass starts it.
export const onTestLock = (r, key) => r.passLine?.test_lock_waiting === true && (r.passLine.test_lock ?? []).includes(key);

// A review try the pass holds until something changes on its PR (config §3b review-round-change on), as
// desk-q-model.mjs prNeed's row for PR status ps: it waits on no one, and says what it watches. Else null.
const roundNeed = (t, ps) => (roundWaiting(t, ps) ? { k: 'waiting', segs: [[roundWaitText(ps.head), null]] } : null);

// Ticket t's `pr_unread` once its PR has gone unread for so long that it is the person's (pass/pr-unread.mjs), or null.
export const unreadAsked = (t) => (t?.pr_unread?.asked && samePr(t.pr_unread.pr, t.result?.pr) ? t.pr_unread : null);

// prNeed's row for a PR that stays as it is: one no pass can read, which is the person's (`needs` is prNeed's
// own, `warn` its colour) unless they hold it in draft, or a held review try (roundNeed). Else null.
export function heldUp(t, ps, needs, { draftHeld, warn }) {
  const lost = draftHeld ? null : unreadAsked(t);
  if (lost) return needs({ code: 'unread', text: lost.why, since: lost.since }, [`not read since ${lost.since}: ${lost.why}`, warn], [' · check it on GitHub', null]);
  return roundNeed(t, ps);
}
