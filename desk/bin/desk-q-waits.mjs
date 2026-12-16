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
