// suite: the pass's re-sort (unstarted tickets nobody placed, in spawn order on the live queue, every pass)
// layer: L1
// covers: desk/bin/spawn-order.mjs desk/bin/queue-writer.mjs desk/bin/config-schema.mjs desk/bin/pass/shared.mjs
import { resortQueue, resortLine, chainName, placedMoves, projectedFinish, placedMoveText, placedMoveRecord, placedLanded, movesPlaced, moveThresholdMin, FALLBACK_SLOT_HOURS,
  priorityMode, priorityRank, priorityHold, priorityHoldLine, inheritedRank, deferringOrder,
  timedPriorityHold, priorityHoldMaxH, priorityLapseLine, releasedHolds,
  isSweep, sweepFiles, sweepWaitMaxH, timedSweepWait, sweepLapseLine,
  FIRST_TIERS, finishingTry, firstTier, unblocksDesk } from '../desk/bin/spawn-order.mjs';
import { ROWS } from '../desk/bin/config-schema.mjs';
import { readFileSync } from 'node:fs';
import { layOrder, laidOrder, applySet, toExpedited } from '../desk/bin/queue-writer.mjs';
import { blockersOf } from '../desk/bin/queue-states.mjs';
import { priorityPool, startsSoon } from '../desk/bin/pass/shared.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// run(tickets, files): the re-sort of tickets queued in the order given, `files[key]` each one's planned files.
const tk = (key, more = {}) => ({ key, state: 'triaged', ...more });
const run = (tickets, files) => resortQueue(tickets, { scope: (k) => files[k] ?? [], fileCount: (k) => (files[k] ?? []).length });
const laid = (tickets, r) => {
  const q = { tickets: Object.fromEntries(tickets.map((x) => [x.key, x])) };
  layOrder(q, r.order);
  return Object.keys(q.tickets).join(' ');
};
const why = (r) => r.moved.map((m) => `${m.key}: ${m.why}`).join(' | ');

{
  // H holds three tickets by blocker link; A and B gate nothing and sit ahead of it.
  const ts = [tk('A'), tk('B'), tk('H'), ...['L1', 'L2', 'L3'].map((k) => tk(k, { state: 'parked', held_by: 'H' }))];
  const files = { A: ['a'], B: ['b'], H: ['h'], L1: ['l1'], L2: ['l2'], L3: ['l3'] };
  const r = run(ts, files);
  t('#1623 AC5 a hub gating three by blocker links overtakes two tickets gating none', laid(ts, r), 'H A B L1 L2 L3');
  t('#1623 AC4 and it is marked with its gates', why(r), 'H: gates 3');
  const q = { tickets: Object.fromEntries(ts.map((x) => [x.key, x])) };
  t('#1625 laidOrder gives the order layOrder lays, and leaves the queue as it was', `${laidOrder(q, r.order).order.join(' ')} | ${Object.keys(q.tickets).join(' ')}`, 'H A B L1 L2 L3 | A B H L1 L2 L3');
}
{
  // H shares a file with each of L1-L3, which share none with each other.
  const ts = [tk('A'), tk('B'), tk('L1'), tk('H'), tk('L2'), tk('L3')];
  const files = { A: ['a'], B: ['b'], H: ['x/one.mjs', 'x/two.mjs', 'x/three.mjs'], L1: ['x/one.mjs'], L2: ['x/two.mjs'], L3: ['x/three.mjs'] };
  const r = run(ts, files);
  t('#1623 AC1 a ticket sharing planned files with three others gates them, and starts before them', laid(ts, r), 'H L1 L2 L3 A B');
  t('#1623 AC1 a ticket sharing one file gates only the ticket it shares it with', `${r.gates.H} ${r.gates.L1} ${r.gates.A}`, '3 1 0');
}
{
  // P shares f with Q and g with S; Q and S share nothing with each other.
  const ts = [tk('Q'), tk('S'), tk('P')];
  const files = { Q: ['f'], S: ['g'], P: ['f', 'g'] };
  const r = run(ts, files);
  t('#1623 AC5 of tickets sharing a file, the one gating the most others starts first', laid(ts, r), 'P Q S');
  t('#1623 AC4 marked with its gates', why(r), 'P: gates 2');
}
{
  const ts = [tk('X'), tk('Y')];
  const files = { X: ['skills/desk-checkout/SKILL.md', 'b', 'c'], Y: ['skills/desk-checkout/SKILL.md'] };
  const r = run(ts, files);
  t('#1623 AC5 a colliding pair gating each other alike starts the one with fewer planned files first', laid(ts, r), 'Y X');
  t('#1623 AC4 marked as clearing the chain it shares', why(r), 'Y: clears desk-checkout chain');
}
{
  const ts = [tk('A'), tk('B', { placed: true }), tk('C'), tk('H')];
  const files = { A: ['a', 'a2', 'a3'], B: ['b', 'b2', 'b3', 'b4'], C: ['c'], H: ['h'], D: ['d'] };
  ts.push(tk('D', { state: 'parked', held_by: 'H' }));
  const r = run(ts, files);
  t('#1623 AC5 a placed ticket keeps its place while the rest are re-sorted around it', laid(ts, r), 'H B C D A');
  t('#1623 AC4 a ticket gating none moved ahead fills an idle slot', why(r), 'H: gates 1 | C: fills an idle slot | D: fills an idle slot');
}
{
  // DS-208: an expedited ticket keeps its place at the front, though a hub behind it gates more.
  const ts = [tk('X', { expedited: true }), tk('A'), tk('H'), tk('D', { state: 'parked', held_by: 'H' })];
  const files = { X: ['x', 'x2', 'x3'], A: ['a'], H: ['h'], D: ['d'] };
  const r = run(ts, files);
  t('DS-208 the re-sort never moves an expedited ticket', `${r.order.includes('X')} | ${laid(ts, r)}`, 'false | X H A D');
}
{
  // DS-1512 AC1: a red base's repair, admitted expedited, is laid ahead of every ticket, an expedited and
  // a placed one included, and the re-sort never moves it, expedited or not.
  const q = { tickets: Object.fromEntries([tk('X', { expedited: true }), tk('P', { placed: true }), tk('A'), tk('R', { admitted_by: 'base-red' })].map((x) => [x.key, x])) };
  const said = toExpedited(q, 'R');
  t('DS-1512 AC1 the repair is laid first, ahead of the expedited and placed tickets', Object.keys(q.tickets).join(' '), 'R X P A');
  t('DS-1512 AC1 and the admit says why', said, 'expedited as a red base\'s repair: position 1 of the spawn order, ahead of every other ticket');
  const ts = [tk('R', { admitted_by: 'base-red' }), tk('A'), tk('H'), tk('D', { state: 'parked', held_by: 'H' })];
  const r = run(ts, { A: ['a'], H: ['h'], D: ['d'] });
  t('DS-1512 AC1 the re-sort never moves a repair, though a hub behind it gates more', `${r.order.includes('R')} | ${laid(ts, r)}`, 'false | R H A D');
}
{
  const ts = [tk('R', { state: 'running', spawned_at: '2026-11-27T10:00:00Z' }), tk('A', { spawned_at: '2026-11-27T09:00:00Z', state: 'parked' }), tk('B'), tk('C')];
  const files = { R: ['f'], A: ['a', 'a2'], B: ['b', 'b2'], C: ['f'] };
  const r = run(ts, files);
  t('#1623 a running ticket, or one whose worker has started, keeps its place and is not moved', `${r.order.join(' ')} | ${laid(ts, r)}`, 'C B | R A C B');
  t('#1623 a running ticket is not one an unstarted ticket gates', r.gates.C, 0);
}
{
  const ts = [tk('A'), tk('B'), tk('H')];
  const files = { A: ['a'], B: ['b'], H: ['h'], D: ['d'] };
  ts.push(tk('D', { state: 'parked', held_by: 'H' }));
  const first = run(ts, files);
  t('#1623 AC1 a re-sort that changed the order has a log line', /^spawn order re-sorted for throughput: H, A, B, D \(H gates 1\)$/.test(resortLine(first) ?? ''), true);
  const sorted = first.order.map((k) => ts.find((x) => x.key === k));
  const again = run(sorted, files);
  t('#1623 AC5 the next pass on the re-sorted queue changes nothing, and logs no line', `${again.changed} ${resortLine(again)}`, 'false null');
}
{
  const ts = [tk('B'), tk('A')];
  const r = run(ts, { A: ['a'], B: ['b'] });
  t('#1623 a tie on gates and files keeps the queue\'s order', `${r.changed} ${r.order.join(' ')}`, 'false B A');
}
// #1626: cloud and local tickets are sorted as two lists, each in the places its own kind holds now.
const cloudRun = (tickets, files) => resortQueue(tickets, { scope: (k) => files[k] ?? [], fileCount: (k) => (files[k] ?? []).length, cloud: (x) => x.location === 'cloud' });
{
  // Local A and B gate nothing; cloud H holds two local tickets by blocker link; cloud C gates nothing.
  const ts = [tk('A'), tk('C', { location: 'cloud' }), tk('B'), tk('H', { location: 'cloud' }),
    tk('L1', { state: 'parked', held_by: 'H' }), tk('L2', { state: 'parked', held_by: 'H' })];
  const files = { A: ['a'], B: ['b'], C: ['c'], H: ['h'], L1: ['l1'], L2: ['l2'] };
  const r = cloudRun(ts, files);
  t('#1626 AC1 a cloud hub overtakes only cloud tickets: the local ones keep the places they hold', laid(ts, r), 'A H B C L1 L2');
  t('#1626 AC1 and it is marked as moved ahead with its gates, counted over the local tickets it holds', why(r), 'H: gates 2');
  const one = run(ts, files);
  t('#1626 without the cloud split the same hub would overtake the local tickets too', laid(ts, one), 'H A C B L1 L2');
}
{
  // Local H shares a file with cloud X and local Y: its gates count both lists.
  const ts = [tk('Y'), tk('X', { location: 'cloud' }), tk('H')];
  const files = { H: ['f', 'g', 'h'], X: ['f'], Y: ['g'] };
  const r = cloudRun(ts, files);
  t('#1626 AC2 a ticket sharing files with a cloud ticket and a local one gates both', `${r.gates.H} ${r.gates.X} ${r.gates.Y}`, '2 1 1');
  t('#1626 AC2 and it starts before the local ticket it gates', laid(ts, r), 'H X Y');
}
{
  const ts = [tk('A', { location: 'cloud' }), tk('B'), tk('D', { location: 'cloud', state: 'parked', held_by: 'B' })];
  const r = cloudRun(ts, { A: ['a'], B: ['b'], D: ['d'] });
  t('#1626 a blocker in the other list does not reorder this list', `${r.changed} ${r.order.join(' ')}`, 'false A B D');
}
// #1625: placed tickets under §3b "Queue order: placed tickets". X and Y are placed at the front and
// gate nothing; H holds L1-L3 by blocker link. Two workers, X, Y and H take 1h each and the Ls 3h.
{
  const hours = { X: 1, Y: 1, H: 1, L1: 3, L2: 3, L3: 3 };
  const files = { X: ['x', 'x2', 'x3'], Y: ['y', 'y2', 'y3'], H: ['h'], L1: ['l1'], L2: ['l2'], L3: ['l3'] };
  const ts = () => [tk('X', { placed: true }), tk('Y', { placed: true }), tk('H'), ...['L1', 'L2', 'L3'].map((k) => tk(k, { state: 'parked', held_by: 'H' }))];
  const byKey = Object.fromEntries(ts().map((x) => [x.key, x]));
  const opts = {
    scope: (k) => files[k] ?? [], fileCount: (k) => (files[k] ?? []).length,
    finish: (keys) => projectedFinish(keys, { workers: 2, hoursOf: (k) => hours[k], scope: (k) => files[k] ?? [], blockers: (k) => blockersOf(byKey[k]) }),
  };
  t('#1625 the projection fills two slots in queue order, holding the Ls behind H', opts.finish(['X', 'Y', 'H', 'L1', 'L2', 'L3']), 8);

  t('#1625 AC1 the row reads keep unless it says move-and-say', `${movesPlaced('keep')} ${movesPlaced(null)} ${movesPlaced('TODO')} ${movesPlaced(' Move-and-say ')}`, 'false false false true');
  t('#1625 AC3 the move threshold is a whole number of minutes, 30 when unset', `${moveThresholdMin('45')} ${moveThresholdMin(null)} ${moveThresholdMin('soon')}`, '45 30 30');

  const keep = run(ts(), files);
  t('#1625 AC2 keep: the placed tickets stay where they were put', laid(ts(), keep), 'X Y H L1 L2 L3');

  const moved = placedMoves(ts(), { ...opts, thresholdH: 30 / 60 });
  const movedKeys = moved.placedMoved.map((m) => m.key);
  const q = { tickets: Object.fromEntries(ts().map((x) => [x.key, movedKeys.includes(x.key) ? { ...x, placed: false } : x])) };
  layOrder(q, moved.order);
  t('#1625 AC3 move-and-say: a placed ticket moves when the queue then finishes more than the threshold sooner', Object.keys(q.tickets).join(' '), 'H Y L1 L2 L3 X');
  t('#1625 AC4 the move is recorded with where it was, where it went and the gain',
    moved.placedMoved.map((m) => `${m.key} ${m.from}->${m.to} ${Math.round(m.gainH * 60)}m`).join(' | '), 'X 1->6 60m');
  t('#1625 AC4 and says so in words', placedMoveText(moved.placedMoved[0]), 'from 1 to 6, the queue finishes about 60m sooner');
  // The record the pass writes for it: the queue.mjs set pairs, applied as queue.mjs applies them,
  // clear placed for the order and leave placed_move for desk-q, then place it again where it went;
  // the metrics entry carries the same for the digest.
  const rec = placedMoveRecord(moved.placedMoved[0]);
  const x = tk('X', { placed: true });
  applySet(x, rec.set);
  t('#1625 AC4/AC5 the move is recorded on the ticket: placed cleared for the order, placed_move from, to and the gain',
    `${x.placed} ${JSON.stringify(x.placed_move)}`, 'null {"from":1,"to":6,"gain_min":60}');
  applySet(x, rec.replace);
  t('#1625 AC3 and once laid it is placed again where it went', `${x.placed} ${JSON.stringify(x.placed_move)}`, 'true {"from":1,"to":6,"gain_min":60}');
  // So the next pass's re-sort leaves it there: only another move past the threshold, said as this
  // one was, could shift it.
  const next = Object.values(q.tickets).map((y) => (y.key === 'X' ? x : y));
  const again = placedMoves(next, { ...opts, thresholdH: 30 / 60 });
  t('#1625 AC3 the next pass leaves the moved ticket where it went, unsaid moves none', `${again.placedMoved.length} ${laid(next, again)}`, '0 H Y L1 L2 L3 X');
  t('#1625 AC3 and the plain re-sort does not move it either', laid(next, run(next, files)), 'H Y L1 L2 L3 X');
  t('#1625 AC4/AC5 and on the pass\'s metrics line for the check-in digest', JSON.stringify(rec.line),
    '{"key":"X","from":1,"to":6,"gain_min":60,"text":"from 1 to 6, the queue finishes about 60m sooner"}');
  t('#1625 AC3 a second placed ticket whose move gains nothing more stays placed', `${movedKeys.join(' ')} ${q.tickets.Y.placed}`, 'X true');

  const under = placedMoves(ts(), { ...opts, thresholdH: 60 / 60 });
  t('#1625 AC5 no move when the gain is not over the threshold', `${under.placedMoved.length} ${laid(ts(), under)}`, '0 X Y H L1 L2 L3');

  // #1626's split holds for a placed ticket let go: X starting in the cloud, with no other cloud
  // ticket, has no place of its own kind to move to, so it stays first; local Y moves instead.
  const cloudTs = () => ts().map((y) => (y.key === 'X' ? { ...y, location: 'cloud' } : y));
  const split = placedMoves(cloudTs(), { ...opts, cloud: (y) => y.location === 'cloud', thresholdH: 30 / 60 });
  t('#1625 a placed cloud ticket let go moves only among cloud places, so a local one moves instead',
    split.placedMoved.map((m) => `${m.key} ${m.from}->${m.to}`).join(' | '), 'Y 2->6');

  // #1624: priority bounds the move too. X is the highest priority, so let go it still sorts first:
  // its move gains nothing and it stays where it was placed.
  const ranked = placedMoves(ts(), { ...opts, rank: (k) => (k === 'X' ? 0 : 1), priority: 'soft', thresholdH: 30 / 60 });
  t('#1624 with #1625 a placed ticket let go lands behind no lower priority, so the highest stays first',
    `${ranked.placedMoved.some((m) => m.key === 'X')} ${laid(ts(), ranked).split(' ')[0]}`, 'false X');
}
t('#1625 a ticket sharing a file with one running waits for it, and a running ticket holds its slot',
  projectedFinish(['A', 'B'], { workers: 3, hoursOf: () => 2, scope: (k) => ({ R: ['f'], A: ['f'], B: ['b'] })[k] ?? [], blockers: () => [], running: [{ key: 'R', hours: 1 }] }), 3);
t('#1625 a file with two places lets a ticket start beside the one running on it, as the per-file budget does',
  projectedFinish(['A', 'B'], { workers: 3, hoursOf: () => 2, scope: (k) => ({ R: ['f'], A: ['f'], B: ['f'] })[k] ?? [], blockers: () => [], running: [{ key: 'R', hours: 1 }], places: () => 2 }), 3);
{
  const mv = [{ key: 'X', from: 1, to: 4, gainH: 1 }, { key: 'Y', from: 2, to: 5, gainH: 1 }];
  const show = (r) => `${r.said.map((m) => m.key).join(',') || '-'} ${r.unnote.join(',') || '-'}`;
  t('#1625 AC4 a move written to the queue is said', show(placedLanded(mv, { ok: true, conflicts: [] })), 'X,Y -');
  t('#1625 AC4 a refused write says no move, and has no note to take off', show(placedLanded(mv, { ok: false, conflicts: [] })), '- -');
  t('#1625 AC4 another writer\'s order kept says no move, and takes off the notes that landed',
    show(placedLanded(mv, { ok: true, conflicts: [{ ticket: null, field: 'order' }, { ticket: 'Y', field: 'placed_move' }] })), '- X');
  t('#1625 AC4 a ticket another writer placed meanwhile is not said moved; the rest are',
    show(placedLanded(mv, { ok: true, conflicts: [{ ticket: 'X', field: 'placed' }] })), 'Y X');
}
t('#1625 another batch\'s ticket on a file holds it as spawning does, and holds no slot of this batch',
  `${projectedFinish(['A'], { workers: 1, hoursOf: () => 2, scope: () => ['f'], blockers: () => [], held: [{ key: 'O', hours: 1.5, files: ['f'] }] })} ${projectedFinish(['A'], { workers: 1, hoursOf: () => 2, scope: () => ['b'], blockers: () => [], held: [{ key: 'O', hours: 1.5, files: ['f'] }] })}`, '3.5 2');
{
  // Local slots and cloud sessions fill apart: a cloud ticket waits for a cloud session, not a local
  // slot, and a cloud ticket running holds no local slot.
  const two = { hoursOf: () => 2, scope: (k) => [k], blockers: () => [] };
  const inCloud = (k) => k.startsWith('C');
  t('#1625 one local slot and one cloud session run a local and a cloud ticket side by side',
    `${projectedFinish(['L', 'C'], { ...two, workers: 1, cloudWorkers: 1, cloud: inCloud })} ${projectedFinish(['L', 'C'], { ...two, workers: 1 })}`, '2 4');
  t('#1625 two cloud tickets queue for the one cloud session while the local slots stay free',
    projectedFinish(['C1', 'C2'], { ...two, workers: 2, cloudWorkers: 1, cloud: inCloud }), 4);
  t('#1625 a cloud ticket running holds no local slot',
    projectedFinish(['L'], { ...two, workers: 1, cloudWorkers: 1, cloud: inCloud, running: [{ key: 'R', hours: 1, cloud: true }] }), 2);
}
t('#1625 a size reads a fixed slot time when there is no history', `${FALLBACK_SLOT_HOURS.M} ${FALLBACK_SLOT_HOURS.unknown}`, '2 2');

t('#1623 a chain is named for the file, or its folder for a SKILL.md', `${chainName('desk/bin/pass.mjs')} ${chainName('skills/desk-ticket/SKILL.md')}`, 'pass.mjs desk-ticket');

// ---- #1624 §3b "Queue order: priority" ----
{
  const order = ['p0', 'p1', 'p2', 'p3'];
  const recs = { HI: { priority: 'P2' }, LO: { priority: 'P3' }, X: { priority: 'P9' }, N: { priority: null }, G: {} };
  const rank = (k) => priorityRank(recs[k], order);
  t('#1624 AC4 a tracker priority ranks by §4 Priority; unlisted, unset and no tracker priority rank last alike', ['HI', 'LO', 'X', 'N', 'G'].map(rank).join(' '), '2 3 4 4 4');
  t('#1624 AC4 with no tracker every ticket ranks the same', priorityRank({}, order) === priorityRank({ priority: undefined }, order), true);

  const files = { HI: ['f'], LO: ['g'], LOF: ['f'], R: ['f'] };
  recs.LOF = { priority: 'P3' };
  const hold = (key, mode, more) => priorityHold(key, { mode, rank, files: (k) => files[k] ?? [], waiting: ['HI', key], ...more });
  // The P2 is held anyway (it collides with a running ticket on f), one slot is free: a P3 on g would leave it idle.
  t('#1624 AC3 AC5 soft: a P3 fills an idle slot while the P2 is held anyway and they share no file', hold('LO', 'soft', { pending: new Set(), free: 1 }), null);
  t('#1624 AC3 AC5 soft: a P3 sharing a file with the held P2 does not start, so it cannot delay it', hold('LOF', 'soft', { pending: new Set(), free: 1 })?.key, 'HI');
  t('#1624 AC3 AC5 soft: a P3 does not take the one slot a P2 that can start this pass needs', hold('LO', 'soft', { pending: new Set(['HI']), free: 1 })?.key, 'HI');
  t('#1624 AC3 soft: with a slot for each, the P3 starts beside the P2', hold('LO', 'soft', { pending: new Set(['HI']), free: 2 }), null);
  t('#1624 AC2 AC5 strict: the P3 waits for the held P2 even with a slot idle', hold('LO', 'strict', { pending: new Set(), free: 3 })?.key, 'HI');
  t('#1624 AC4 AC5 off: priority holds nothing', [hold('LOF', 'off', { pending: new Set() }), hold('LO', 'off', { pending: new Set(['HI']), free: 1 })].join(','), ',');
  t('#1624 a higher priority holds nothing of its own, nor one of the same priority', priorityHold('HI', { mode: 'strict', rank, files: () => [], waiting: ['HI', 'LO', 'X'] }), null);
  t('#1624 a ticket that blocks a higher one is never held by it, even at strict', hold('LO', 'strict', { blocks: (a, b) => a === 'LO' && b === 'HI' }), null);
  t('#1624 the held ticket\'s line names the higher one and the row', priorityHoldLine('LOF', hold('LOF', 'soft', { pending: new Set() }), 'soft'), 'LOF: waits for HI, a higher priority (§3b "Queue order: priority" soft: it is held, and shares f)');
}
{
  // H (P0) and L (P1) share f; H is held anyway (not pending this pass).
  const rank = (k) => ({ H: 0, H2: 0 }[k] ?? 1);
  const files = { H: ['f'], H2: ['f'], L: ['f'] };
  const tickets = {
    blocked: tk('H', { state: 'parked', park: { kind: 'hold' }, held_by: 'R' }),
    releasedBlocker: tk('H', { held_by: null }),
    asked: tk('H', { state: 'parked', park: { kind: 'question', question: '?' } }),
    open: tk('H', { open_questions: 1 }),
    cycle: tk('H', { cycle_link: 'L' }),
    ready: tk('H'),
  };
  const soonOf = (x, collides = () => false) => (k) => (k === 'H' ? startsSoon(x, collides) : true);
  const opts = (x, more) => ({ mode: 'soft', rank, files: (k) => files[k] ?? [], waiting: ['H', 'L'], pending: new Set(), free: 1, soon: soonOf(x), ...more });
  t('DS-1180 AC1 soft: L is not held by a higher H behind an unmerged blocker', priorityHold('L', opts(tickets.blocked)), null);
  t('DS-1180 AC1 a released blocker (held_by null) leaves H able to start soon', startsSoon(tickets.releasedBlocker, () => false), true);
  t('DS-1180 AC2 soft: L is not held by a higher H with a live park or an open question',
    [tickets.asked, tickets.open, tickets.cycle].map((x) => priorityHold('L', opts(x))).join(','), ',,');
  t('DS-1180 AC3 soft: L is not held by a higher H held by a collision with a running ticket', priorityHold('L', opts(tickets.ready, { soon: soonOf(tickets.ready, () => true) })), null);
  const NOW = '2026-11-29T10:00:00.000Z';
  const ago = (h) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
  const timed = (holds, more = {}, maxH = 2) => timedPriorityHold('L', opts(tickets.ready, more), { holds, now: NOW, maxH });
  const first = timed(undefined);
  t('DS-1180 AC4 soft: L is held by an H that may start soon, and the record names H and when the hold began',
    `${first.hold?.key} ${JSON.stringify(first.holds)} ${first.lapsed.length}`, `H {"H":{"since":"${NOW}"}} 0`);
  t('DS-1180 AC4 a later pass inside the limit keeps the hold and its start', JSON.stringify(timed({ H: { since: ago(1) } }).holds), `{"H":{"since":"${ago(1)}"}}`);
  const lapse = timed({ H: { since: ago(3) } });
  t('DS-1180 AC5 past the limit L may start, and one line names H and the hours held',
    `${lapse.hold} ${JSON.stringify(lapse.holds)} ${lapse.lapsed.map((l) => priorityLapseLine('L', l, 2)).join(' | ')}`,
    `null {"H":{"since":"${ago(3)}","released":"${NOW}"}} L: no longer waits for H, a higher priority: held 3.0 h, past §3b "Queue order: priority hold limit (hours)" (2 h)`);
  const again = timed(lapse.holds);
  t('DS-1180 AC6 a later pass reading the released pair does not hold L by H again, nor says it again', `${again.hold} ${again.lapsed.length}`, 'null 0');
  const two = timedPriorityHold('L', { ...opts(tickets.ready), waiting: ['H', 'H2', 'L'] }, { holds: { H: { since: ago(3) } }, now: NOW, maxH: 2 });
  t('DS-1180 AC6 a release is for that pair: another higher ticket still holds L, its own clock started', `${two.hold?.key} ${two.holds.H2?.since === NOW} ${two.lapsed.map((l) => l.key)}`, 'H2 true H');
  const ended = timedPriorityHold('L', opts(tickets.blocked), { holds: { H: { since: ago(3) } }, now: NOW, maxH: 2 });
  t('DS-1180 AC4 a hold that ends drops its clock, so one that comes back is timed from its own start',
    `${ended.hold} ${JSON.stringify(ended.holds)} ${ended.lapsed.length} ${timed(ended.holds).holds.H?.since === NOW}`, 'null {} 0 true');
  const away = releasedHolds({ H: { since: ago(3) }, H2: { since: ago(9), released: ago(5) } });
  t('DS-1180 AC4 AC6 a pass that did not weigh L keeps only its released pairs, so time away never counts toward the limit',
    `${JSON.stringify(away)} ${timed(away).hold?.key} ${timed(away).holds.H?.since === NOW} ${JSON.stringify(releasedHolds(undefined))}`, `{"H2":{"since":"${ago(9)}","released":"${ago(5)}"}} H true {}`);
  t('DS-1180 a limit of 0 never lapses', timed({ H: { since: ago(300) } }, {}, 0).hold?.key, 'H');
  t('DS-1180 a hold for a slot is not timed or recorded', JSON.stringify(timed({}, { pending: new Set(['H']) }).holds), '{}');
  t('DS-1180 AC7 an unset or TODO row is 2 hours; 0 never lapses; a bad one (none included, as the schema reads it) is said and read as 2',
    [undefined, '', 'TODO', '`3`', '0', '1.5'].map((v) => priorityHoldMaxH(v).hours).join(' ') + ` | ${['soon', 'none'].map((v) => `${priorityHoldMaxH(v).hours} ${priorityHoldMaxH(v).bad}`).join(' | ')}`,
    '2 2 2 3 0 1.5 | 2 config §3b "Queue order: priority hold limit (hours)" is "soon" — want a number of hours, or 0 to never lapse; read as 2 | 2 config §3b "Queue order: priority hold limit (hours)" is "none" — want a number of hours, or 0 to never lapse; read as 2');
  const row = ROWS.find((e) => e.id === 'priority-hold-max-h');
  t('DS-1180 AC7 the schema has the §3b row, default 2', `${row?.section} ${row?.label} ${row?.default}`, '3b Queue order: priority hold limit (hours) 2');
  const tmpl = readFileSync(new URL('../desk-config.md', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('| Queue order: priority hold limit (hours) |'));
  t('DS-1180 AC7 the template\'s row recommends 2', tmpl?.split('|')[2].trim(), '`2`');
  const strict = timedPriorityHold('L', opts(tickets.blocked, { mode: 'strict' }), { holds: { H: { since: ago(9), released: ago(5) } }, now: NOW, maxH: 2 });
  t('DS-1180 AC8 strict holds as today: behind a blocked H, past the limit, released or not, and records nothing',
    `${strict.hold?.key} ${JSON.stringify(strict.holds)} ${strict.lapsed.length}`, `H {"H":{"since":"${ago(9)}","released":"${ago(5)}"}} 0`);
  // R running, P0 H blocked by R, 13 ready P1s each sharing a file with H.
  const q = { R: tk('R', { state: 'running', spawned_at: ago(5) }), H: tickets.blocked };
  const lows = Array.from({ length: 13 }, (_, i) => `P${i}`);
  const shape = Object.fromEntries([['H', ['a', 'b', 'c']], ...lows.map((k, i) => [k, [['a', 'b', 'c'][i % 3], `own${i}`]])]);
  const held = lows.filter((k) => priorityHold(k, { mode: 'soft', rank: (x) => (x === 'H' ? 0 : 1), files: (x) => shape[x] ?? [], waiting: ['H', ...lows], pending: new Set(lows.filter((x) => x !== k)), free: 9,
    soon: (x) => startsSoon(q[x] ?? tk(x), () => false) }));
  t('DS-1180 the 29 Nov shape: none of 13 P1s sharing files with a P0 behind a running blocker is held', held.length, 0);
}
{
  t('#1624 AC1 AC5 the row reads strict, soft and off', ['strict', 'soft', 'off', '`Strict`'].map((v) => priorityMode(v).mode).join(' '), 'strict soft off strict');
  t('#1929 AC3 a missing or TODO row is off, as before priority was read, said nowhere', [undefined, null, '', 'TODO'].map((v) => `${priorityMode(v).mode}/${priorityMode(v).bad}`).join(' '), 'off/null off/null off/null off/null');
  const bad = priorityMode('high');
  t('#1624 AC5 an invalid row is read as off, and said', `${bad.mode} ${bad.bad}`, 'off config §3b "Queue order: priority" is "high" — want `strict`, `soft` or `off`; read as off');
  const files = { LO: ['a'], HI: ['a'] };
  const holdAt = (mode) => priorityHold('LO', { mode, rank: (x) => (x === 'HI' ? 0 : 1), files: (x) => files[x] ?? [], waiting: ['HI', 'LO'], pending: new Set(), free: 2, soon: () => true });
  t('#1929 AC3 at soft, a lower ticket sharing a file with a waiting higher one is held', holdAt('soft')?.key, 'HI');
  t('#1929 AC3 with the row unset, the same lower ticket is not held', holdAt(priorityMode(undefined).mode), null);
  const row = ROWS.find((e) => e.id === 'queue-priority');
  t('#1929 AC3 the schema has the §3b row, default off', `${row?.section} ${row?.label} ${row?.default}`, '3b Queue order: priority off');
  const tmpl = readFileSync(new URL('../desk-config.md', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith('| Queue order: priority |'));
  t('#1624 AC1 the template\'s row recommends soft', tmpl?.split('|')[2].trim(), '`soft`');
}
{
  // A P1 gating nothing behind a P3 hub gating one: priority sorts first at soft and strict, throughput alone at off.
  const ts = [tk('LO'), tk('HI'), tk('D', { state: 'parked', held_by: 'LO' })];
  const files = { LO: ['a'], HI: ['b'], D: ['d'] };
  const pr = { LO: 3, HI: 1, D: 3 };
  const go = (priority) => resortQueue(ts, { scope: (k) => files[k] ?? [], fileCount: (k) => (files[k] ?? []).length, rank: (k) => pr[k], priority });
  t('#1624 AC3 soft: a higher priority sorts ahead of a hub gating more', `${go('soft').order.join(' ')} | ${why(go('soft'))}`, 'HI LO D | HI: higher priority');
  t('#1624 AC2 strict sorts the same', go('strict').order.join(' '), 'HI LO D');
  t('#1624 AC4 off: the throughput order alone', go('off').order.join(' '), 'LO HI D');
  // H (rank 0) blocked by J (rank 2), K (rank 1) unrelated: J inherits H's rank, so it is never held behind K.
  const tri = [tk('K'), tk('J'), tk('H', { state: 'parked', held_by: 'J' })];
  const tr = { H: 0, K: 1, J: 2 };
  const inh = inheritedRank(tri, (k) => tr[k]);
  t('#1624 a blocker of a higher ticket ranks as that ticket does; the rest keep their own', ['H', 'K', 'J'].map(inh).join(' '), '0 1 0');
  const triHold = (key, mode, files) => priorityHold(key, { mode, rank: inh, files: (k) => files[k] ?? [], waiting: ['H', 'J', 'K'], pending: new Set(), free: 1 });
  t('#1624 strict: a low ticket blocking a high one is not held by a ticket between them, so all three start in turn',
    `${triHold('J', 'strict', {})} ${triHold('K', 'strict', {})?.key}`, 'null H');
  t('#1624 soft: the same three sharing a file do not hold one another in a cycle',
    `${triHold('J', 'soft', { H: ['f'], J: ['f'], K: ['f'] })} ${triHold('K', 'soft', { H: ['f'], J: ['f'], K: ['f'] })?.key}`, 'null H');
  const resorted = (priority) => resortQueue(tri, { scope: () => [], fileCount: () => 0, rank: (k) => tr[k], priority }).order.join(' ');
  t('#1624 strict and soft re-sort the low blocker of a high ticket ahead of the ticket between them', `${resorted('strict')} | ${resorted('soft')}`, 'J H K | J H K');
  t('#1624 a ticket the queue has started passes on no rank', inheritedRank([tk('K'), tk('J'), tk('H', { state: 'running', spawned_at: 'x', held_by: 'J' })], (k) => tr[k])('J'), 2);
  t('#1624 soft: a hold for a slot is deferred, one for a shared file is not',
    `${triHold('K', 'soft', {}) === null} ${priorityHold('K', { mode: 'soft', rank: inh, files: () => [], waiting: ['H', 'K'], pending: new Set(['H']), free: 1 })?.defer} ${triHold('K', 'soft', { H: ['f'], K: ['f'] })?.defer}`, 'true true undefined');
  // The pass's spawn loop at soft, as pass.mjs runs it: placed K (rank 1), then H (rank 0), then L (rank 2),
  // `slots` free, no files shared; `refused` are refused at spawn without taking a slot (a busy worktree).
  const loop = (list, slots, refused = []) => {
    const lr = { K: 1, H: 0, L: 2, D: 1 };
    const started = [];
    for (const step of deferringOrder(list)) {
      const free = slots - started.length;
      const waiting = list.filter((k) => !started.includes(k));
      const hold = free <= 0 ? null : priorityHold(step.item, { mode: 'soft', rank: (k) => lr[k], waiting, pending: new Set(step.ahead.filter((k) => k !== step.item)), free, files: () => [] });
      if (hold?.defer && step.defer()) continue;
      if (hold || refused.includes(step.item) || free <= 0) continue;
      started.push(step.item);
    }
    return started.join(' ');
  };
  t('#1624 soft: a ticket deferred for a higher one refused at spawn takes the slot, not a lower one behind it', loop(['K', 'H', 'L'], 1, ['H']), 'K');
  t('#1624 soft: the higher one takes the slot when it can start', loop(['K', 'H', 'L'], 1), 'H');
  t('#1624 soft: with a slot each, nothing defers', loop(['K', 'H', 'L'], 3), 'K H L');
  t('#1624 soft: deferred tickets start in priority order once the higher one is refused', loop(['L', 'K', 'H'], 1, ['H']), 'K');
  t('#1624 deferringOrder reads a deferred entry again after the rest, and caps its deferrals',
    (() => { const seen = []; for (const s of deferringOrder(['a', 'b'], (x) => x, 2)) { seen.push(`${s.item}${s.deferred ? '*' : ''}:${s.ahead.join('')}`); if (s.item === 'a') s.defer(); } return seen.join(' '); })(),
    'a:b b:a a*: a*:');
  // The slot a priority hold weighs: a cloud-able ticket with the cloud full may fall back to a local slot.
  const CL = { key: 'CL', cloud_ok: true };
  const HL = { key: 'HL' };
  const HC = { key: 'HC', cloud_ok: true };
  const pr2 = { CL: 2, HL: 0, HC: 0 };
  const pool = (ahead, o) => priorityPool(CL, ahead, { local: 1, cloud: 0, localSpare: true, ...o });
  const held = (p, mode, waiting) => p && priorityHold('CL', { mode, rank: (k) => pr2[k], waiting, pending: p.pending, free: p.free, files: () => [] });
  t('#1624 a cloud-able ticket with the cloud full weighs the local slot it falls back to', `${pool([]).where} ${pool([]).free}`, 'local 1');
  t('#1624 strict: a lower cloud-able ticket falling back to a local slot waits for a held higher one', held(pool([]), 'strict', ['CL', 'HL'])?.key, 'HL');
  t('#1624 soft: it defers for a higher cloud-able ticket still to come that may fall back to that slot', held(pool([HC]), 'soft', ['CL', 'HC'])?.defer, true);
  t('#1624 a local-only ticket still to come keeps its slot from the fallback (placeAtStart reserve)', pool([HL]), null);
  t('#1624 with the cloud full and no spare local slot it starts nowhere, so priority holds nothing', pool([], { localSpare: false }), null);
  t('#1624 a ticket the person is using the computer for goes only to the cloud: nowhere when it is full', pool([], { personUse: true }), null);
  const inCloud = priorityPool(CL, [HL, HC], { local: 1, cloud: 1, localSpare: true });
  t('#1624 a cloud start weighs the cloud sessions, and only the cloud-able tickets still to come', `${inCloud.where} ${inCloud.free} ${[...inCloud.pending].join(',')}`, 'cloud 1 HC');
  const kinds = [tk('LO'), tk('HI'), tk('CC', { cloud_ok: true }), tk('CH', { cloud_ok: true })];
  const kr = { LO: 3, HI: 1, CC: 3, CH: 0 };
  t('#1624 priority sorts within each kind\'s list, each laid over its own kind\'s places',
    resortQueue(kinds, { scope: () => [], fileCount: () => 0, cloud: (x) => x.cloud_ok === true, rank: (k) => kr[k], priority: 'soft' }).order.join(' '), 'HI LO CH CC');
  const fallback = pool([HL, HC], { local: 2 });
  t('#1624 a local fallback counts every fresh ticket still to come, as a cloud-able one may fall back too', [...fallback.pending].join(','), 'HL,HC');
  // #1552: the reserve and pending read as decideSpawn's localOnlyAhead does: a fix try sent to its live
  // session, or waiting on its archive, takes no slot; one whose session is gone is placed as cloud-able.
  const SEND = { key: 'SEND' };
  const GONE = { key: 'GONE' };
  const passReads = { able: (x) => x.cloud_ok === true || x.key === 'GONE', slotless: (x) => x.key === 'SEND' };
  t('#1552 a fix try sent to its session ahead holds back no local slot from the fallback', pool([SEND], passReads)?.where, 'local');
  t('#1552 a fix try whose session is gone ahead holds back no local slot (it is placed as cloud-able)', pool([GONE], passReads)?.where, 'local');
  t('#1552 a slotless fix try ahead is not pending for the slot', [...pool([SEND, HC], { local: 2, ...passReads }).pending].join(','), 'HC');
  t('#1552 a slotless ticket weighs no slot', priorityPool(SEND, [], { local: 1, cloud: 1, ...passReads }), null);
  t('#1624 a blocker still starts before what it blocks, whatever its priority', resortQueue([tk('LO'), tk('HI', { state: 'parked', held_by: 'LO' })], { scope: () => [], fileCount: () => 0, rank: (k) => (k === 'HI' ? 0 : 3), priority: 'strict' }).order.join(' '), 'LO HI');
}
{
  // DS-1193: sweeps.
  const scope = (n) => ({ files_in_scope: Array.from({ length: n }, (_, i) => `f${i}`) });
  t('DS-1193 AC1 a scope of more than the row\'s files is a sweep; one of exactly that many is not',
    [26, 25, 4].map((n) => isSweep(scope(n), 25)).join(' '), 'true false false');
  t('DS-1193 AC1 the sweep label makes one whatever its scope, in any case',
    [['sweep'], ['Sweep'], ['autopilot']].map((labels) => isSweep({ ...scope(2), labels }, 25)).join(' '), 'true true false');
  t('DS-1193 a row of 0 turns sweeps off, the label too', `${isSweep(scope(90), 0)} ${isSweep({ labels: ['sweep'] }, 0)}`, 'false false');
  t('DS-1193 AC7 an unset or TODO files row is 25; a bad one is said and read as 25',
    [undefined, '', 'TODO', '`40`', '0'].map((v) => sweepFiles(v).files).join(' ') + ` | ${sweepFiles('many').files} ${sweepFiles('many').bad}`,
    '25 25 25 40 0 | 25 config §3b "Sweep: files in scope" is "many" — want a whole number of files, or 0 for no sweeps; read as 25');
  t('DS-1193 an unset wait row is 6 hours; a bad one is said and read as 6',
    [undefined, 'TODO', '1.5', '0'].map((v) => sweepWaitMaxH(v).hours).join(' ') + ` | ${sweepWaitMaxH('later').bad}`,
    '6 6 1.5 0 | config §3b "Sweep: wait limit (hours)" is "later" — want a number of hours, or 0 to never start a sweep early; read as 6');
  for (const [id, label, dflt] of [['sweep-files', 'Sweep: files in scope', '25'], ['sweep-wait-max-h', 'Sweep: wait limit (hours)', '6']]) {
    const row = ROWS.find((e) => e.id === id);
    const tmpl = readFileSync(new URL('../desk-config.md', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith(`| ${label} |`));
    t(`DS-1193 AC7 the schema and template have ${id}, default ${dflt}`, `${row?.section} ${row?.label} ${row?.default} ${tmpl?.split('|')[2].trim()}`, `3b ${label} ${dflt} \`${dflt}\``);
  }

  // AC2: an unstarted sweep S, higher priority, sharing a file with L, holds L neither strict nor soft.
  const files = { S: ['a', 'b', 'c'], L: ['a'] };
  const base = { rank: (k) => (k === 'S' ? 0 : 1), files: (k) => files[k] ?? [], waiting: ['S', 'L'], pending: new Set(['S']), free: 1, sweep: (k) => k === 'S' };
  t('DS-1193 AC2 a sweep holds no ticket by priority, strict or soft',
    ['strict', 'soft'].map((mode) => String(priorityHold('L', { ...base, mode }))).join(' '), 'null null');
  t('DS-1193 AC2 without the sweep flag the same S holds L', priorityHold('L', { ...base, mode: 'strict', sweep: () => false })?.key, 'S');
  // The re-sort: S shares a file with A and B, so it would gate both; as a sweep it gates none.
  const ts = [tk('A'), tk('B'), tk('S')];
  const sf = { A: ['a'], B: ['b'], S: ['a', 'b', 'c'] };
  const opts = { scope: (k) => sf[k], fileCount: (k) => sf[k].length };
  const plain = resortQueue(ts, opts);
  const swept = resortQueue(ts, { ...opts, sweep: (k) => k === 'S' });
  t('DS-1193 AC2 the re-sort counts no shared file for a sweep, so it does not sort ahead of what it shares with',
    `${plain.order.join(' ')} | ${swept.order.join(' ')} ${swept.gates.S} ${swept.gates.A}`, 'S A B | A B S 0 0');
  // AC6: a sweep blocking a higher ticket inherits its rank and still starts before it.
  const blocks = [tk('L'), tk('S'), tk('H', { state: 'parked', held_by: 'S' })];
  const rank = (k) => ({ H: 0, L: 1, S: 2 })[k];
  const inh = resortQueue(blocks, { scope: () => [], fileCount: () => 0, rank, priority: 'soft', sweep: (k) => k === 'S' });
  t('DS-1193 AC6 a sweep that blocks a higher ticket inherits its priority, so it starts ahead of L, and gates it', `${inh.order.join(' ')} ${inh.gates.S}`, 'S H L 1');

  // AC4 AC5: the wait for its files, timed.
  const NOW = '2026-11-30T12:00:00.000Z';
  const ago = (h) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
  const w = (holders, wait, maxH = 6) => timedSweepWait(holders, { wait, now: NOW, maxH });
  t('DS-1193 AC4 a sweep with a running ticket on its files waits, its clock starting now', JSON.stringify(w(['R']), null), `{"wait":{"since":"${NOW}"},"go":false,"lapsed":null}`);
  t('DS-1193 AC4 under the limit it still waits', `${w(['R'], { since: ago(5) }).go}`, 'false');
  t('DS-1193 files quiet at a pass let it start, and keep the clock should it not get a slot', JSON.stringify(w([], { since: ago(5) })), `{"wait":{"since":"${ago(5)}"},"go":true,"lapsed":null}`);
  t('DS-1193 a quiet pass with no clock starts none', JSON.stringify(w([], null)), '{"wait":null,"go":true,"lapsed":null}');
  t('DS-1193 AC5 a clock kept through a quiet pass still lapses once its files are busy again', `${w(['R'], w([], { since: ago(7) }).wait).go}`, 'true');
  const lapse = w(['R', 'X in batch b'], { since: ago(7) });
  t('DS-1193 AC5 past the limit it starts, and the line names what it waited for',
    `${lapse.go} ${JSON.stringify(lapse.wait)} ${sweepLapseLine('S', ['R', 'X in batch b'], lapse.lapsed, 6)}`,
    `true {"since":"${ago(7)}","released":"${NOW}"} S: sweep stops waiting for R, X in batch b to finish with its files: waited 7.0 h, past §3b "Sweep: wait limit (hours)" (6 h)`);
  const again = w(['R'], lapse.wait);
  t('DS-1193 AC5 a released wait stays released and is not said again', `${again.go} ${again.lapsed}`, 'true null');
  t('DS-1193 a limit of 0 never starts it early', `${w(['R'], { since: ago(300) }, 0).go}`, 'false');
}

// ---- DS-1496: desk's own fixes, then PRs that only need finishing, go first -----------------------------
{
  const fixOn = (pr, more = {}) => ({ fix: { pr, kind: 'conflict', ...more } });
  t('DS-1496 a fix try on its own PR is finishing; a finished one, or one with no PR, is not',
    [fixOn(1), fixOn(1, { finished: '2026-12-09T00:00:00Z' }), { fix: { kind: 'conflict' } }, {}].map((x) => finishingTry(x)).join(), 'true,false,false,false');
  const own = true;
  t('DS-1496 AC2 a release, merge-driver or health component unblocks desk',
    ['Release', 'merge-driver', 'Merge driver', 'health', 'docs'].map((c) => unblocksDesk({ components: [c] }, own)).join(), 'true,true,true,true,false');
  t('DS-1496 AC2 a P0 or P1 whose summary names the release or merge path unblocks desk, a P2 does not',
    [['P1', 'The release fails on a stale tag'], ['P0', 'Merge driver skips green PRs'], ['P1', 'desk-q shows the wrong count'], ['P2', 'The release fails']]
      .map(([priority, summary]) => unblocksDesk({ priority, summary }, own)).join(), 'true,true,false,false');
  t('DS-1496 AC2 outside desk\'s own repo nothing unblocks desk', unblocksDesk({ components: ['release'], priority: 'P0', summary: 'release' }, false), false);
  t('DS-1496 the tiers: desk, then finishing, then the rest',
    [firstTier(tk('A', fixOn(1)), { components: ['health'] }, own), firstTier(tk('B', fixOn(2)), {}, own), firstTier(tk('C'), {}, own)].join(), `${FIRST_TIERS.desk},${FIRST_TIERS.finishing},${FIRST_TIERS.none}`);

  // AC1: new P1 and P2 tickets ahead of two requeued fix tries, P3 and P2, with priority off.
  const ts = [tk('N1'), tk('N2'), tk('F3', fixOn(10)), tk('F2', fixOn(11))];
  const prio = { N1: 0, N2: 1, F3: 2, F2: 1 };
  const tiers = { F3: FIRST_TIERS.finishing, F2: FIRST_TIERS.finishing };
  const files = { N1: ['a'], N2: ['b'], F3: ['c', 'd', 'e'], F2: ['f', 'g'] };
  const opts = (more = {}) => ({ scope: (k) => files[k] ?? [], fileCount: (k) => (files[k] ?? []).length, rank: (k) => prio[k], tier: (k) => tiers[k] ?? FIRST_TIERS.none, ...more });
  for (const priority of ['off', 'soft', 'strict']) {
    const r = resortQueue(ts, opts({ priority }));
    t(`DS-1496 AC1 the fix tries go ahead of new tickets, highest priority first (priority ${priority})`, r.order.join(' '), 'F2 F3 N1 N2');
  }
  t('DS-1496 AC1 each fix try moved ahead says it finishes its PR', why(resortQueue(ts, opts())), 'F2: finishes its PR | F3: finishes its PR');
  // AC2: a desk ticket goes ahead of the fix tries.
  const withDesk = [...ts, tk('D')];
  const dr = resortQueue(withDesk, opts({ tier: (k) => (k === 'D' ? FIRST_TIERS.desk : tiers[k] ?? FIRST_TIERS.none) }));
  t('DS-1496 AC2 a ticket that unblocks desk goes ahead of every other', `${dr.order.join(' ')} | ${dr.moved.find((m) => m.key === 'D')?.why}`, 'D F2 F3 N1 N2 | unblocks desk');
  t('DS-1496 with no tier the order is as before', resortQueue(ts, opts({ tier: undefined, priority: 'off' })).order.join(' '), 'N1 N2 F2 F3');

  // A ticket in a lower tier never holds one in a higher by priority; the reverse holds as before.
  const hopts = (key, mode) => ({ mode, rank: (k) => prio[k], files: () => ['x'], waiting: ['N1', key], pending: new Set(['N1']), free: 1, tier: (k) => tiers[k] ?? FIRST_TIERS.none });
  t('DS-1496 AC1 a new P1 never holds a P3 fix try, at soft or strict', ['soft', 'strict'].map((m) => String(priorityHold('F3', hopts('F3', m)))).join(), 'null,null');
  t('DS-1496 a higher new ticket still holds a lower new one', priorityHold('N2', hopts('N2', 'strict'))?.key, 'N1');
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
