// suite: stuck time (each park, hold and stall as an interval with its cause, and the hours stuck per cause per repo per week)
// layer: L2
// covers: desk/bin/stuck-time.mjs desk/bin/ticket-ledger.mjs desk/bin/levers-page.mjs desk/bin/lever-registry.mjs
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';
import * as ST from '../desk/bin/stuck-time.mjs';
import { append as ledgerAppend, fold } from '../desk/bin/ticket-ledger.mjs';
import { renderPage } from '../desk/bin/levers-page.mjs';
import { REGISTRY, GUARDRAILS, reasonWording } from '../desk/bin/lever-registry.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = JSON.stringify;
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'stuck-time.mjs');
// Wednesday of ISO week 2026-W48, which runs from Monday 23 November.
const D = (day, h, m = 0) => `2026-11-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00.000Z`;
const lines = (S) => (existsSync(join(S, 'stuck-intervals.jsonl')) ? readFileSync(join(S, 'stuck-intervals.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
// The record as a reader takes it: the latest line of each interval.
const intervals = (S) => [...new Map(lines(S).map((e) => [`${e.batch}|${e.key}|${e.cause}|${e.start}`, e])).values()];
const links = (S) => JSON.parse(readFileSync(join(S, 'stuck-links.json'), 'utf8'));
const open = (S) => intervals(S).filter((e) => e.end == null).map((e) => `${e.key} ${e.cause} ${e.start}`).sort();

// ---- a pass's step: an interval opens when its cause appears and closes when it goes ----------------------------
{
  const S = scratch('stuck-time-');
  // Pass 1, 10:00: A parked on a question since 08:00 (classed), B kept waiting by the usage hold, C by a collision.
  const parked = [{ key: 'A', kind: 'question', class: 'missing decision', since: D(24, 8) }];
  const l1 = ST.stuckStep(S, { batch: 'b1', parked, waits: [{ key: 'B', cause: 'usage' }, { key: 'C', cause: 'collision' }], now: D(24, 10) });
  t('a new cause opens an interval: a park from its since, a hold from the pass', j(open(S)), j(['A park: question (missing decision) 2026-11-24T08:00:00.000Z', 'B usage 2026-11-24T10:00:00.000Z', 'C collision 2026-11-24T10:00:00.000Z']));
  t('a step that writes everything says nothing', j(l1), j([]));
  // Pass 2, 10:10: the same causes; nothing new is written.
  ST.stuckStep(S, { batch: 'b1', parked, waits: [{ key: 'B', cause: 'usage' }, { key: 'C', cause: 'collision' }], now: D(24, 10, 10) });
  t('a cause still there writes nothing more', lines(S).length, 3);
  // Pass 3, 12:00: B spawned, C's collision ended and the memory gate holds it, A still parked.
  ST.stuckStep(S, { batch: 'b1', parked, waits: [{ key: 'C', cause: ST.spawnHoldCause({ why: 'memory', harm: 'TMPFS-HIGH' }) }], now: D(24, 12) });
  const closed = intervals(S).filter((e) => e.end != null).map((e) => [e.key, e.cause, e.start, e.end]);
  t('a cause gone closes its interval at the pass, with its start and cause',
    j(closed), j([['B', 'usage', D(24, 10), D(24, 12)], ['C', 'collision', D(24, 10), D(24, 12)]]));
  t('a new cause on the same ticket opens its own interval', open(S).includes(`C memory harm: TMPFS-HIGH ${D(24, 12)}`), true);
  // Another batch's pass in the same repo closes none of b1's intervals.
  ST.stuckStep(S, { batch: 'b2', parked: [], waits: [{ key: 'Z', cause: 'lock' }], now: D(24, 12, 30) });
  t('another batch\'s pass leaves this batch\'s intervals open', open(S).length, 3);
  // A line cut off mid-write is skipped, and the next line is still read.
  appendFileSync(join(S, 'stuck-intervals.jsonl'), '{"key":"Q","cau');
  ST.stuckStep(S, { batch: 'b1', parked: [], waits: [{ key: 'C', cause: 'memory harm: TMPFS-HIGH' }], now: D(24, 14) });
  t('after a cut line, the next pass\'s close of A is read', intervals(S).find((e) => e.key === 'A' && e.end)?.end, D(24, 14));

  // The summary for week 2026-W48 at Wednesday noon: A 08:00-14:00 (6h), B 2h, C 2h collision then
  // 12:00 to now memory (24h), Z 12:30 to now lock (23.5h).
  const s = ST.weekSummary(S, { now: Date.parse(D(25, 12)) });
  t('the week\'s hours per cause, most first, with the tickets each held',
    j(s.causes.map((c) => [c.cause, c.hours, c.tickets])), j([['memory harm: TMPFS-HIGH', 24, 1], ['lock', 23.5, 1], ['park: question (missing decision)', 6, 1], ['usage', 2, 1], ['collision', 2, 1]]));
  t('the week\'s total hours and tickets affected', j([s.week, s.hours, s.tickets]), j(['2026-W48', 57.5, 4]));
  t('an interval is clipped to the week: last week\'s summary has none of this week\'s hours', ST.weekSummary(S, { now: Date.parse(D(25, 12)), weeksAgo: 1 }).tickets, 0);
  // Overlapping causes on one ticket count once in the total, and in its parked hours.
  const O = scratch('stuck-time-overlap-');
  ST.stuckStep(O, { batch: null, parked: [], waits: [{ key: 'X', cause: 'base red' }, { key: 'X', cause: 'gate reviewer down' }], now: D(23, 9) });
  ST.stuckStep(O, { batch: null, parked: [], waits: [{ key: 'X', cause: 'gate reviewer down' }], now: D(23, 11) });
  ST.stuckStep(O, { batch: null, parked: [], waits: [], now: D(23, 12) });
  t('a ticket stuck on two causes at once counts its hours once', j([ST.weekSummary(O, { now: Date.parse(D(25, 12)) }).hours, ST.parkedHours(O, { now: Date.parse(D(25, 12)) })(null, null, 'X')]), j([3, 3]));
}

// ---- a ticket's hours: from its admission, and an interval its gone batch left open ends at that batch's last pass ---------
{
  const S = scratch('stuck-time-hours-');
  // Batch F-1's passes: K parked at 09:00 (first admission), requeued at 10:00; K again from 12:00; F-1's
  // last pass at 13:00, after which it was archived with an interval still open.
  ST.stuckStep(S, { batch: 'F-1', parked: [{ key: 'K', kind: 'question', since: D(23, 9) }], now: D(23, 9) });
  ST.stuckStep(S, { batch: 'F-1', parked: [], now: D(23, 10) });
  ST.stuckStep(S, { batch: 'F-1', parked: [{ key: 'K', kind: 'question', since: D(23, 12) }], now: D(23, 12) });
  ST.stuckStep(S, { batch: 'F-1', parked: [{ key: 'K', kind: 'question', since: D(23, 12) }], now: D(23, 13) });
  const now = Date.parse(D(25, 12));
  const live = ST.parkedHours(S, { now, live: [{ name: null, created: null }] });
  t('a ticket admitted again counts only the hours after its new admission', j([live('F-1', null, 'K'), live('F-1', null, 'K', Date.parse(D(23, 11)))]), j([2, 1]));
  t('an interval its gone batch left open ends at that batch\'s last pass, every week after too',
    j([ST.weekSummary(S, { now, live: [{ name: null, created: null }] }).hours, ST.weekSummary(S, { now: now + 7 * 86_400_000, live: [{ name: null, created: null }] }).tickets]), j([2, 0]));
  t('while the batch is live it still counts to now', ST.parkedHours(S, { now, live: [{ name: null, created: null }, { name: 'F-1', created: null }] })('F-1', null, 'K'), 49);
  const U = scratch('stuck-time-unreadable-');
  mkdirSync(join(U, 'stuck-intervals.jsonl'));
  t('a record that cannot be read gives no hours, not none', ST.parkedHours(U), null);
  t('no record at all gives none', ST.parkedHours(scratch('stuck-time-none-'))(null, null, 'K'), 0);
}

// ---- a name used again: the later batch neither closes nor revives the earlier one's open interval -----------------
{
  const S = scratch('stuck-time-reused-');
  // The first F-2's state folder; archived, a second F-2 gets a new one (batch.mjs moves the first to .done/).
  const firstState = join(S, 'batches', 'F-2'), secondState = join(S, 'batches', 'F-2-again');
  mkdirSync(firstState, { recursive: true });
  mkdirSync(secondState, { recursive: true });
  // The first F-2 parks K at 09:00 on the 23rd; its last pass is at 11:00, then it is archived.
  ST.stuckStep(S, { batch: 'F-2', batchState: firstState, parked: [{ key: 'K', kind: 'question', since: D(23, 9) }], now: D(23, 9) });
  ST.stuckStep(S, { batch: 'F-2', batchState: firstState, parked: [{ key: 'K', kind: 'question', since: D(23, 9) }], now: D(23, 11) });
  // A second F-2 passes on the 24th with nothing stuck.
  ST.stuckStep(S, { batch: 'F-2', batchState: secondState, parked: [], now: D(24, 9) });
  t('a later batch of the same name does not close the earlier one\'s interval', intervals(S).filter((e) => e.end != null).length, 0);
  const live = ST.liveOf([{ name: 'F-2', state: secondState }, { name: 'F-2 (archived)', state: firstState, archived: 'F-2' }]);
  t('the live batches are read with when each began, an archived one left out', j(live), j([{ name: 'F-2', created: D(24, 9) }]));
  t('the earlier one\'s open interval ends at its own last pass, not revived by the name', ST.weekSummary(S, { now: Date.parse(D(25, 12)), live }).hours, 2);
  t('each batch\'s first pass writes its identity, the name its passes run under and when, in its own folder',
    j([ST.batchIdentity(firstState), ST.batchIdentity(secondState), ST.batchIdentity(join(S, 'none'))]), j([{ name: 'F-2', created: D(23, 9) }, { name: 'F-2', created: D(24, 9) }, null]));
  // The second F-2 parks K too, from 10:00 to 12:00 on the 24th: each F-2's K counts only its own hours.
  ST.stuckStep(S, { batch: 'F-2', batchState: secondState, parked: [{ key: 'K', kind: 'question', since: D(24, 10) }], now: D(24, 10) });
  ST.stuckStep(S, { batch: 'F-2', batchState: secondState, parked: [], now: D(24, 12) });
  const h = ST.parkedHours(S, { now: Date.parse(D(25, 12)), live });
  t('a ticket of one name in two batches counts, in each, only that batch\'s hours, though admitted before the later one\'s',
    j([h('F-2', D(23, 9), 'K', Date.parse(D(23, 8))), h('F-2', D(24, 9), 'K', Date.parse(D(24, 9)))]), j([2, 2]));
  t('while that first batch is the live one, it still counts to now', ST.weekSummary(S, { now: Date.parse(D(25, 12)), live: ST.liveOf([{ name: 'F-2', state: firstState }]) }).hours, 51);
}

// ---- a standing batch moved into its slot (move-batch.mjs), then a new standing batch -------------------------------
{
  const S = scratch('stuck-time-moved-');
  const slot = join(S, 'batches', 'E-1');
  mkdirSync(slot, { recursive: true });
  const parkedK = [{ key: 'K', kind: 'question', since: D(23, 9) }];
  // The standing batch parks K at 09:00 and passes again at 11:00.
  ST.stuckStep(S, { batch: null, batchState: S, parked: parkedK, now: D(23, 9) });
  ST.stuckStep(S, { batch: null, batchState: S, parked: parkedK, now: D(23, 11) });
  const before = ST.batchIdentity(S);
  // The move takes the queue and its state to the slot, keeps the repo's stuck files and retires the
  // standing slot's identity.
  rmSync(join(S, 'stuck-batch.json'));
  ST.stuckStep(S, { batch: 'E-1', batchState: slot, parked: parkedK, now: D(23, 12) });
  ST.stuckStep(S, { batch: 'E-1', batchState: slot, parked: parkedK, now: D(23, 15) });
  // A new standing batch's first pass, with nothing stuck.
  ST.stuckStep(S, { batch: null, batchState: S, parked: [], now: D(23, 16) });
  t('the new standing batch writes its own identity and closes nothing of the moved one\'s',
    j([ST.batchIdentity(S), intervals(S).filter((e) => e.end != null).length]), j([{ name: null, created: D(23, 16) }, 0]));
  t('the moved batch\'s identity was the standing slot\'s until the move', j(before), j({ name: null, created: D(23, 9) }));
  const live = ST.liveOf([{ name: null, state: S }, { name: 'E-1', state: slot }]);
  const s = ST.weekSummary(S, { now: Date.parse(D(24, 9)), live });
  t('the week shows the moved ticket once, with the hours it really sat parked', j([s.hours, s.tickets, s.causes.map((c) => [c.cause, c.hours, c.tickets])]), j([24, 1, [['park: question', 24, 1]]]));
}

// ---- the ledger: each interval's opening and closing is a stuck event, written first, once ----------------------
{
  const S = scratch('stuck-time-ledger-');
  const L = scratch('stuck-time-repo-');
  // As the pass writes it: under an id fixed by the interval.
  const ledger = (e) => ledgerAppend(L, [{ id: `stuck:${e.key}:${e.cause}:${e.start}:${e.end == null ? 'open' : 'close'}`, type: 'stuck', batch: 'b1', key: e.key, data: { cause: e.cause, start: e.start, end: e.end } }], { by: 'pass' });
  ST.stuckStep(S, { batch: 'b1', parked: [{ key: 'A', kind: 'person-step', since: D(24, 8) }], waits: [{ key: 'B', cause: 'test lock queue' }], ledger, now: D(24, 9) });
  t('an interval opening is a stuck event with its cause and start, and the fold has it open',
    j(fold(L).tickets.A.stuck), j({ 'park: person-step': D(24, 8) }));
  let failing = true;
  const flaky = (e) => { if (failing) throw new Error('disk full'); return ledger(e); };
  const said = ST.stuckStep(S, { batch: 'b1', parked: [], waits: [{ key: 'B', cause: 'test lock queue' }], ledger: flaky, now: D(24, 11) });
  t('a ledger write that fails records nothing, and says the next pass tries again', j([said.length, /next pass tries again/.test(said[0] ?? ''), intervals(S).filter((e) => e.end).length]), j([1, true, 0]));
  failing = false;
  ST.stuckStep(S, { batch: 'b1', parked: [], waits: [{ key: 'B', cause: 'test lock queue' }], ledger: flaky, now: D(24, 12) });
  t('the next pass closes it, in the ledger and the record', j([fold(L).tickets.A.stuck, intervals(S).find((e) => e.key === 'A' && e.end)?.end]), j([{}, D(24, 12)]));
  // A retry of an event already written (its record write lost) is folded once.
  ledger({ key: 'A', cause: 'park: person-step', start: D(24, 8), end: D(24, 12) });
  const events = readFileSync(join(L, 'ledger', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)).filter((e) => e.key === 'A');
  t('a retried event keeps its id, so the fold takes it once', j([events.length, new Set(events.map((e) => e.id)).size, fold(L).seq >= 3]), j([3, 2, true]));
}

// ---- a finished ticket's intervals close at its finish, and it opens none ----------------------------------------
{
  const S = scratch('stuck-time-finished-');
  // 09:00: A parked, B held on usage, C collided, D parked.
  const all = [{ key: 'A', kind: 'question', since: D(24, 9) }, { key: 'D', kind: 'question', since: D(24, 9) }];
  ST.stuckStep(S, { batch: null, parked: all, waits: [{ key: 'B', cause: 'usage' }, { key: 'C', cause: 'collision' }], now: D(24, 9) });
  // 12:00: A merged at 10:30, B failed at 11:00 yet still named by a wait, C finished at an unreadable time, D's
  // finish is stamped before its park began.
  ST.stuckStep(S, { batch: null, parked: [{ key: 'A', kind: 'question', since: D(24, 9) }], waits: [{ key: 'B', cause: 'usage' }],
    finished: [{ key: 'A', at: D(24, 10, 30) }, { key: 'B', at: D(24, 11) }, { key: 'C', at: 'soon' }, { key: 'D', at: D(24, 8) }], now: D(24, 12) });
  const ends = Object.fromEntries(intervals(S).filter((e) => e.end != null).map((e) => [e.key, e.end]).sort(([a], [b]) => a.localeCompare(b)));
  t('a finished ticket\'s interval closes at its finish, at the pass where that is unreadable, never before its start',
    j(ends), j({ A: D(24, 10, 30), B: D(24, 11), C: D(24, 12), D: D(24, 9) }));
  t('a finished ticket opens no interval, even one a park or wait still names', j(open(S)), j([]));
  t('a finish after the pass closes at the pass', (() => {
    const F = scratch('stuck-time-finished-late-');
    ST.stuckStep(F, { batch: null, waits: [{ key: 'E', cause: 'lock' }], now: D(24, 9) });
    ST.stuckStep(F, { batch: null, finished: [{ key: 'E', at: D(24, 20) }], now: D(24, 10) });
    return intervals(F).find((e) => e.key === 'E' && e.end)?.end;
  })(), D(24, 10));
}

// ---- the causes a park's kind does not name: merge-held, person-wait, put-off, unpromoted ------------------------
{
  const done = (x) => ({ key: 'M', state: 'done', result: { pr: 12 }, ...x });
  t('a done ticket whose open PR a merge hold keeps is merge-held, by its person\'s steps, the merge order or the driver\'s note', j([
    ST.waitCause(done({ merge_after: 'DS-1' })), ST.waitCause(done({ merge_order: 'DS-3' })), ST.waitCause(done({ merge_blocked: 'merge hold: infra — terraform/**' })),
    ST.waitCause(done({ merge_after: 'DS-1', merged_at: D(22, 9), merge: { pr: 11, at: D(22, 9) } })),
    ST.waitCause(done({ merge_after: 'DS-1', merged_at: D(24, 9) })), ST.waitCause(done({ merge_after: 'DS-1', result: {} })), ST.waitCause(done({ merge_blocked: 'review feedback: x' })),
    ST.waitCause(done({ merge_after: 'DS-1', pr_status: { pr: 12, state: 'CLOSED' } })), ST.waitCause({ ...done({ merge_after: 'DS-1' }), state: 'running' }),
  ]), j(['merge-held', 'merge-held', 'merge-held', 'merge-held', null, null, null, null, null]));
  t('a ticket finishes when it fails, or is done with no PR, or its own PR merged or closed; an earlier round\'s merge does not finish it', j([
    ST.finishedAt({ state: 'failed', updated_at: D(24, 11) }, D(24, 12)), ST.finishedAt({ state: 'failed' }, D(24, 12)),
    ST.finishedAt(done({ result: {}, updated_at: D(24, 10) }), D(24, 12)), ST.finishedAt(done({ merged_at: D(24, 9) }), D(24, 12)),
    ST.finishedAt(done({ merged_at: D(22, 9), merge: { pr: 12, at: D(24, 9, 30) } }), D(24, 12)),
    ST.finishedAt(done({ merged_at: D(22, 9), merge: { pr: 11, at: D(22, 9) } }), D(24, 12)),
    ST.finishedAt(done({ pr_status: { pr: 12, state: 'CLOSED' }, updated_at: D(24, 10) }), D(24, 12)),
    ST.finishedAt(done({}), D(24, 12)), ST.finishedAt({ state: 'parked' }, D(24, 12)),
  ]), j([D(24, 11), D(24, 12), D(24, 10), D(24, 9), D(24, 9, 30), null, D(24, 10), null, null]));
  const parked = (x) => ({ key: 'P', state: 'parked', park: { question: 'q' }, ...x });
  const behind = (since) => parked({ park: { question: 'held by orchestrator: blocked by DS-2' }, held_by: 'DS-2', held_outside: 'DS-2', unpromoted: { 'DS-2': { branch: 'epic/DS-9', since } } });
  t('a park on the person\'s step, or held behind one, is person-wait, one put off is put-off, a hold behind an unpromoted blocker is unpromoted', j([
    ST.waitCause(parked(), { kind: 'person-step', putOff: true }), ST.waitCause(behind(D(22, 9)), { kind: 'hold', personHold: true }),
    ST.waitCause(parked(), { kind: 'question', putOff: true }),
    ST.waitCause(behind(D(22, 9)), { kind: 'hold', now: D(24, 9) }), ST.waitCause(behind(D(24, 8)), { kind: 'hold', now: D(24, 9) }),
    ST.waitCause({ ...behind(D(22, 9)), held_by: null }, { kind: 'hold', now: D(24, 9) }), ST.waitCause(parked({ unpromoted: {} }), { kind: 'hold' }),
    ST.waitCause(parked(), { kind: 'question' }),
  ]), j(['person-wait', 'person-wait', 'put-off', 'unpromoted', null, null, null, null]));
  {
    const S = scratch('stuck-time-recaused-');
    ST.stuckStep(S, { batch: null, parked: [{ key: 'Q', kind: 'question', since: D(24, 8) }], now: D(24, 9) });
    ST.stuckStep(S, { batch: null, parked: [{ key: 'Q', kind: 'question', since: D(24, 8), cause: ST.PUT_OFF }], now: D(24, 12) });
    t('a park whose cause changes while parked opens the new cause at the pass, so no hour counts twice', j(intervals(S).map((e) => `${e.cause} ${e.start} ${e.end}`).sort()),
      j([`park: question ${D(24, 8)} ${D(24, 12)}`, `put-off ${D(24, 12)} null`]));
    t('and the week counts the park\'s hours once', ST.weekSummary(S, { now: Date.parse(D(24, 14)) }).hours, 6);
  }
  {
    const S = scratch('stuck-time-dropped-'), B = join(S, 'batch');
    mkdirSync(B, { recursive: true });
    ST.stuckStep(S, { batch: null, batchState: B, parked: [{ key: 'X', kind: 'question', since: D(24, 8) }], waits: [{ key: 'Y', cause: 'usage' }], now: D(24, 9) });
    const said = ST.closeTicket(S, { batchState: B, key: 'X', at: D(24, 10) });
    t('a dropped ticket\'s intervals close at its drop, and no other ticket\'s', j([said, open(S), intervals(S).find((e) => e.key === 'X')?.end]),
      j([[], [`Y usage ${D(24, 9)}`], D(24, 10)]));
    t('a drop in a batch no pass has begun closes nothing', j(ST.closeTicket(S, { batchState: join(S, 'none'), key: 'Y', at: D(24, 10) })), j([]));
  }
  const S = scratch('stuck-time-causes-');
  ST.stuckStep(S, { batch: null, parked: [{ key: 'P', kind: 'person-step', since: D(24, 8), cause: ST.waitCause(parked(), { kind: 'person-step' }) }, { key: 'Q', kind: 'question', since: D(24, 8), cause: null }],
    waits: [{ key: 'M', cause: ST.MERGE_HELD }], now: D(24, 9) });
  t('a park\'s cause, where set, stands in for its kind; with none, its kind names it', j(open(S)),
    j([`M merge-held ${D(24, 9)}`, `P person-wait ${D(24, 8)}`, `Q park: question ${D(24, 8)}`]));
  t('merge-held and put-off count as holds, person-wait and unpromoted as stalls',
    j([ST.MERGE_HELD, ST.PUT_OFF, ST.PERSON_WAIT, ST.UNPROMOTED].map(ST.isHold)), j([true, true, false, false]));
  t('each new cause has words a person knows it by', j([ST.MERGE_HELD, ST.PUT_OFF, ST.PERSON_WAIT, ST.UNPROMOTED].map(ST.causeName)),
    j(['held for a merge', 'question put off', 'waiting on your step', 'blocker not yet on the default branch']));
}

// ---- spawn holds name their cause -----------------------------------------------------------------------------
t('the spawn holds the pass counts name their cause', j([
  ST.spawnHoldCause({ why: 'usage', held: 'x' }), ST.spawnHoldCause({ why: 'memory', harm: 'VMMEM-HIGH' }), ST.spawnHoldCause({ why: 'memory' }), ST.spawnHoldCause({ why: 'lock' }),
  ST.spawnHoldCause({ held: 'the maintenance window holds every spawn' }), ST.spawnHoldCause({ held: 'the batch budget holds every spawn' }),
  ST.spawnHoldCause({ held: 'a failing health check (gh) holds every spawn' }), ST.spawnHoldCause({ held: 'config §3b "Check-in times" holds every spawn' }), ST.spawnHoldCause({}),
]), j(['usage', 'memory harm: VMMEM-HIGH', 'memory: low available', 'lock', 'maintenance', 'budget', 'health check', 'config', null]));

// ---- links, the line and the levers report --------------------------------------------------------------------
{
  const S = scratch('stuck-time-links-');
  const cwd = scratch('stuck-time-cwd-');
  const env = { ...process.env, DESK_AUTOPILOT_STATE: S, DESK_GH_REPO: 'acme/app', HOME: cwd };
  for (const k of Object.keys(env)) if (/^DESK_(BATCH|STUCK_NOW)$/.test(k)) delete env[k];
  const cli = (...a) => spawnSync('node', [BIN, ...a], { encoding: 'utf8', env, cwd });
  const cliAt = (now) => spawnSync('node', [BIN], { encoding: 'utf8', env: { ...env, DESK_STUCK_NOW: now }, cwd });
  writeFileSync(join(S, 'stuck-intervals.jsonl'), [
    { key: 'A', batch: null, cause: 'usage', start: D(23, 0), end: D(23, 10) },
    { key: 'B', batch: null, cause: 'usage', start: D(23, 0), end: D(23, 5) },
    { key: 'C', batch: null, cause: 'park: question', start: D(24, 0), end: D(24, 3) },
    { key: 'D', batch: null, cause: 'collision', start: D(24, 0), end: D(24, 1) },
    { key: 'E', batch: null, cause: 'lock', start: D(24, 0), end: D(24, 0, 30) },
  ].map((x) => JSON.stringify(x)).join('\n'));
  const linked = cli('link', 'usage', '1377');
  const linked2 = cli('link', 'park: question', 'https://github.com/acme/app/issues/88');
  t('link sets a cause\'s tracking issue, from its number or its URL', j([linked.status, linked.stdout.trim(), linked2.status, links(S)['park: question']]),
    j([0, 'stuck-time: usage → #1377 (https://github.com/acme/app/issues/1377)', 0, { ref: '#88', url: 'https://github.com/acme/app/issues/88' }]));
  t('a target that is no issue is refused', cli('link', 'lock', 'soon').status, 2);
  const s = ST.weekSummary(S, { now: Date.parse(D(25, 12)) });
  t('the line names the week, its hours and tickets, and the top three causes with their tracking issues', ST.stuckLine(s),
    'time parked by cause, week 2026-W48: 20h over 5 tickets; top: usage limit 15h (2 tickets, #1377) · parked: question 3.0h (1 ticket, #88) · waiting on shared files 1.0h (1 ticket)');
  t('with nothing stuck that week there is no line', ST.stuckLine(ST.weekSummary(S, { now: Date.parse(D(25, 12)), weeksAgo: 2 })), null);
  const none = (week) => `time parked by cause, week ${week}: none recorded`;
  const weekLines = (now) => cliAt(now).stdout.split('\n').filter(Boolean);
  t('the CLI prints this week\'s line and last week\'s, at the time it is given, across a year\'s end too', j([
    weekLines(D(25, 12)), weekLines('2026-12-02T12:00:00.000Z'), weekLines('2026-12-30T12:00:00.000Z'), weekLines('2027-01-05T12:00:00.000Z'),
  ]), j([[ST.stuckLine(s), none('2026-W47')], [none('2026-W49'), ST.stuckLine(s)], [none('2026-W53'), none('2026-W52')], [none('2027-W01'), none('2026-W53')]]));
  t('a time that is no date is refused', cliAt('soon').status, 2);
  const un = cli('unlink', 'usage');
  t('unlink drops a cause\'s link', j([un.status, 'usage' in links(S), cli('unlink', 'usage').status]), j([0, false, 1]));
  cli('link', 'usage', '#1377');

  const view = (repos) => ({ v: 1, generated_at: D(25, 12), tz: 'UTC', repos: [], baseline: null, line: { state: 'today' },
    panels: { status: {}, waiting: { items: [] }, cost: {}, guardrails: {}, board: { levers: [] }, changes: {}, overhead: {}, data_quality: {}, trends: { metrics: {} }, stuck_time: { repos } } });
  let page = '';
  try { page = renderPage(view([{ name: 'app', weeks: [ST.weekSummary(S, { now: Date.parse(D(25, 12)) }), ST.weekSummary(S, { now: Date.parse(D(25, 12)), weeksAgo: 1 })] }])); } catch (err) { page = `threw: ${err.message}`; }
  t('the levers report has a time-parked-by-cause table per repo and week, each cause linked to its tracking issue',
    j([/Time parked by cause/.test(page), /app · week 2026-W48 · 20h over 5 tickets/.test(page), /<th scope="row" class="td">usage<\/th><td class="td n">15h<\/td><td class="td n">2<\/td><td class="td"><a href="https:\/\/github.com\/acme\/app\/issues\/1377">#1377<\/a><\/td>/.test(page), /<th scope="row" class="td">lock<\/th><td class="td n">0.5h<\/td><td class="td n">1<\/td><td class="td">—<\/td>/.test(page), /week 2026-W47/.test(page)]),
    j([true, true, true, true, false]));
  let bare = '';
  try { bare = renderPage(view([])); } catch (err) { bare = `threw: ${err.message}`; }
  t('with nothing stuck the report has no such section', /Time parked by cause/.test(bare) || /^threw/.test(bare), false);
}

// ---- stalls apart from deliberate holds: each its own group and total, the repo's total their sum ------------------
{
  const write = (S, rows) => writeFileSync(join(S, 'stuck-intervals.jsonl'), rows.map((x) => JSON.stringify({ batch: null, ...x })).join('\n'));
  const both = scratch('stuck-time-groups-');
  // A held 10h with a question inside it for 3h; B held on a dependency 4h; C on usage 1h; D on the lock 0.5h.
  write(both, [
    { key: 'A', cause: 'park: hold', start: D(23, 0), end: D(23, 10) },
    { key: 'A', cause: 'park: question', start: D(23, 5), end: D(23, 8) },
    { key: 'B', cause: 'park: hold (dependency wait)', start: D(24, 0), end: D(24, 4) },
    { key: 'C', cause: 'usage', start: D(24, 0), end: D(24, 1) },
    { key: 'D', cause: 'lock', start: D(24, 0), end: D(24, 0, 30) },
  ]);
  const onlyHold = scratch('stuck-time-groups-hold-');
  write(onlyHold, [{ key: 'E', cause: 'park: hold', start: D(24, 0), end: D(24, 2) }]);
  const noHold = scratch('stuck-time-groups-nohold-');
  write(noHold, [{ key: 'F', cause: 'usage', start: D(24, 0), end: D(24, 1) }]);
  const now = Date.parse(D(25, 12));
  const s = ST.weekSummary(both, { now });
  const side = (g) => [g.hours, g.tickets, g.causes.map((c) => c.cause)];
  t('the holds, with their classes, are one group and every other cause the other, each most hours first',
    j([side(s.groups.stalled), side(s.groups.held)]), j([[4.5, 3, ['park: question', 'usage', 'lock']], [14, 2, ['park: hold', 'park: hold (dependency wait)']]]));
  t('the repo\'s hours are the two groups\' summed', j([s.hours, s.tickets]), j([18.5, 4]));
  t('a cause like a hold that is not one stays a stall', j([ST.isHold('park: hold'), ST.isHold('park: hold (dependency wait)'), ST.isHold('park: holding'), ST.isHold('usage')]), j([true, true, false, false]));

  const view = (repos) => ({ v: 1, generated_at: D(25, 12), tz: 'UTC', repos: [], baseline: null, line: { state: 'today' },
    panels: { status: {}, waiting: { items: [] }, cost: {}, guardrails: {}, board: { levers: [] }, changes: {}, overhead: {}, data_quality: {}, trends: { metrics: {} }, stuck_time: { repos } } });
  let page = '';
  try { page = renderPage(view([['both', both], ['only-hold', onlyHold], ['no-hold', noHold]].map(([name, S]) => ({ name, weeks: [ST.weekSummary(S, { now })] })))); } catch (err) { page = `threw: ${err.message}`; }
  const repo = (name) => { const at = page.indexOf(`${name} · week`); const next = page.indexOf('<tr class="grp"', at); return page.slice(at, next < 0 ? page.indexOf('</tbody>', at) : next); };
  const order = (h) => [...h.matchAll(/class="td sgrp">([^<]+)<|<th scope="row" class="td">([^<]+)<|class="td muted small">([^<]+)</g)].map((m) => m[1] ?? m[2] ?? m[3]);
  t('a repo with holds and stalls: its total, then Stalled with its total and causes, then Waiting on purpose with its own',
    j([/both · week 2026-W48 · 19h over 4 tickets/.test(page), order(repo('both'))]),
    j([true, ['Stalled · 4.5h over 3 tickets', 'park: question', 'usage', 'lock', 'Waiting on purpose · 14h over 2 tickets', 'park: hold', 'park: hold (dependency wait)']]));
  t('a repo with only holds says it had no stalls', j(order(repo('only-hold'))), j(['Stalled · 0.0h over 0 tickets', 'No stalls this week', 'Waiting on purpose · 2.0h over 1 ticket', 'park: hold']));
  t('a repo with no holds has no Waiting on purpose group', j(order(repo('no-hold'))), j(['Stalled · 1.0h over 1 ticket', 'usage']));
}

// ---- the guardrail: parked hours per ticket is one, on every lever ------------------------------------------------
t('the registry lists parked hours per ticket as a guardrail of every lever, with a rate-ratio margin',
  j([GUARDRAILS['parked-hours'], Object.values(REGISTRY).every((l) => l.guardrails['parked-hours'] === GUARDRAILS['parked-hours'])]),
  j([{ metric: 'parked hours per ticket', margin: { max_rate_ratio: 1.25 } }, true]));
t('a revert on it has its reason worded', reasonWording('guardrail_parked_hours'), 'parked hours per ticket rose past their margin');

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
