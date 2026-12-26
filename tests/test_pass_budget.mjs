// suite: pass budget: the per-file budget's holds, the places a file may be edited in, and the re-sort
// layer: L1
import {
  RESORT,
  budgetFiles,
  budgetHolds,
  collisionHolds,
  placesFor,
} from '../desk/bin/pass/budget.mjs';
import {
  handoffCanStart,
  startsInCloud,
} from '../desk/bin/pass/shared.mjs';
import { blockersOf } from '../desk/bin/queue-states.mjs';
import {
  FALLBACK_SLOT_HOURS,
  placedMoves,
  plannedFiles,
  projectedFinish,
  resortQueue,
} from '../desk/bin/spawn-order.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const T = scratch('desk-pass-budget-');
const SHARED = 'desk/bin/shared-file.mjs';

// The context pass.mjs builds, as far as pass/budget.mjs reads it: one place a file, no conflict
// record, no sweep, no front ticket. `recs` are the triage records by key, `tickets` the queue's;
// `usageHeld` is the batch's usage hold, under which no handoff fills a place (handoffFills).
const budgetCtx = ({ recs, tickets = {}, running = [], handedOff = [], config = {}, concurrency = 1, usageHeld = false }) => ({
  state: T, dry: true, main: T, DEFAULT_BRANCH: 'main',
  E: { repoStateOf: () => { throw new Error('no state'); }, cloudSessions: () => ({ n: 0 }), batchBase: () => null },
  triageRec: (k) => recs[k] ?? null,
  fresh: { tickets }, all: Object.values(tickets), concurrency,
  budgetAppendOnly: [], budgetSerial: [], FILE_BUDGET: { big: 1, small: 1, lines: 400, serial: [] },
  conflictsBy: new Map(), PASS_MS: Date.parse('2026-12-06T12:00:00Z'),
  SWEEP: { files: 0 }, PRIORITY: { mode: 'off' }, isSweepKey: () => false, sweepGo: new Set(),
  atFront: () => false, above: () => false,
  runningKeys: new Set(running), reviewKeys: new Set(), handedOffKeys: new Set(handedOff),
  handoffFills: (k) => handoffCanStart(tickets[k], usageHeld),
  elsewhereRunning: [], budgetUnread: [], priorityOrder: [], budgetSlug: null, blobLines: null, treesAt: 0, refsMoved: 0,
  configOr: (id) => config[id] ?? null,
});

// AC2: two triaged tickets whose scopes share a budgeted file. The first, handed off to its next
// session, keeps its place; the second, a new start, is held naming the file, as at the merge-base.
{
  const recs = {
    'K-1': { files_in_scope: [SHARED, 'tests/test_shared.mjs'] },
    'K-2': { files_in_scope: [SHARED, 'tests/test_shared.mjs', 'desk/bin/other.mjs'] },
  };
  const tickets = { 'K-1': { key: 'K-1', state: 'triaged', handoff: 'pending' }, 'K-2': { key: 'K-2', state: 'triaged' } };
  const ctx = budgetCtx({ recs, tickets, handedOff: ['K-1'] });
  t('a test file fills no place', j(budgetFiles(ctx, 'K-2')), j([SHARED, 'desk/bin/other.mjs']));
  t('the file has one place', placesFor(ctx, SHARED), 1);
  t('the new ticket is held on the shared file by the handoff', j(budgetHolds(ctx, tickets['K-2'])),
    j([{ file: SHARED, k: 1, by: [], handoff: ['K-1'], front: [], elsewhere: [] }]));
  t('its collision hold names the file and the ticket', j(collisionHolds(ctx, tickets['K-2'])), j([{ file: SHARED, with: ['K-1'] }]));
  t('the handoff itself is not held by the new ticket', j(budgetHolds(ctx, tickets['K-1'])), j([]));
  const held = budgetCtx({ recs, tickets, handedOff: ['K-1'], usageHeld: true });
  t('a handoff that cannot start (usage hold) fills no place', j(budgetHolds(held, tickets['K-2'])), j([]));

  const run = budgetCtx({ recs, tickets: { ...tickets, 'K-1': { key: 'K-1', state: 'running' } }, running: ['K-1'] });
  t('a running ticket on the file holds a new one', j(collisionHolds(run, tickets['K-2'])), j([{ file: SHARED, with: ['K-1'] }]));
  const head = 'a'.repeat(40);
  const sync = (next) => ({ ...tickets['K-2'], fix: { kind: 'sync', format: true, pr: 2517, head }, base_sync: { head, next } });
  t('DS-1555 AC1 it does not hold the sync try of the PR next to merge, and holds any other sync try',
    j([budgetHolds(run, sync(true)).length, budgetHolds(run, sync(false)).length]), j([0, 1]));
  const two = { ...run, FILE_BUDGET: { big: 2, small: 2, lines: 400, serial: [] } };
  t('a file with two places holds nobody at one ticket', j(budgetHolds(two, tickets['K-2'])), j([]));
}

// AC3: with §3b "Queue order: placed tickets" at move-and-say, the re-sort's order is the one the
// merge-base's pass built from the same queue: spawn-order.mjs placedMoves, given the options the pass
// gave it then (the scope, the size's slot hours, the blockers, the places and the threshold). The
// queue is test_resort.mjs's #1625 one: X and Y placed at the front and gating nothing, H holding
// L1-L3 by blocker link, two workers, X, Y and H an hour each and the Ls four. Letting X go brings
// the finish forward an hour, past the 30-minute threshold, so move-and-say moves it and keep does not.
{
  const f = (k, n = 1) => Array.from({ length: n }, (_, i) => `desk/bin/${k.toLowerCase()}${i}.mjs`);
  const recs = {
    X: { size: 'S', files_in_scope: f('X', 3) }, Y: { size: 'S', files_in_scope: f('Y', 3) }, H: { size: 'S', files_in_scope: f('H') },
    L1: { size: 'L', files_in_scope: f('L1') }, L2: { size: 'L', files_in_scope: f('L2') }, L3: { size: 'L', files_in_scope: f('L3') },
  };
  const tickets = {
    X: { key: 'X', state: 'triaged', placed: true }, Y: { key: 'Y', state: 'triaged', placed: true }, H: { key: 'H', state: 'triaged' },
    ...Object.fromEntries(['L1', 'L2', 'L3'].map((k) => [k, { key: k, state: 'parked', held_by: 'H' }])),
  };
  const config = { 'placed-order': 'move-and-say', 'move-threshold': '30' };
  const got = RESORT(budgetCtx({ recs, tickets, config, concurrency: 2 }));
  const scope = (k) => (recs[k]?.files_in_scope ?? []);
  const hoursOf = (k) => FALLBACK_SLOT_HOURS[recs[k].size];
  const opts = { scope, fileCount: (k) => plannedFiles(recs[k]), cloud: startsInCloud, rank: () => 0, priority: 'off', sweep: () => false };
  const want = placedMoves(Object.values(tickets), {
    ...opts, thresholdH: 30 / 60, finished: () => false,
    finish: (keys) => projectedFinish(keys, { workers: 2, cloudWorkers: 0, cloud: () => false, hoursOf, scope, blockers: (k) => blockersOf(tickets[k]), running: [], held: [], places: () => 1 }),
  });
  t('the placed order is the merge-base order', j(got.order), j(want.order));
  t('the placed moves are the merge-base moves', j(got.placedMoved), j(want.placedMoved));
  t('so is whether it changed', got.changed, want.changed);
  t('and the queue really moves a placed ticket: X, an hour sooner', got.placedMoved.map((m) => `${m.key} ${Math.round(m.gainH * 60)}m`).join(' | '), 'X 60m');

  const off = RESORT(budgetCtx({ recs, tickets, config: {}, concurrency: 2 }));
  t('without move-and-say the placed tickets stay put', j(off.placedMoved), j([]));
  t('and the order is resortQueue\'s', j(off.order), j(resortQueue(Object.values(tickets), opts).order));
  t('which is not the move-and-say order', j(off.order) !== j(got.order), true);
}

{
  const { countElsewhere } = await import('../desk/bin/pass/budget.mjs');
  const handedOff = (key) => ({ key, state: 'triaged', open_questions: 0, handoff: 'pending' });
  const ctx = { E: { batchPaths: () => ({ state: '/no/such/state' }) }, elsewhereRunning: [], budgetUnread: [], budgetSlug: 'o__r', SWEEP: { files: 0 }, REPO_LOGIN: null, ownLogin: null,
    budgetAppendOnly: [], handoffWaits: (x) => x.key === 'H-1' };
  countElsewhere(ctx, [{ slug: 'o__r', batch: 'b', q: { tickets: { 'H-1': handedOff('H-1'), 'H-2': handedOff('H-2') } } }]);
  t('DS-1956 another batch\'s handoff waiting for credit fills no file place, one that could start does', JSON.stringify(ctx.elsewhereRunning.map((x) => x.key)), '["H-2"]');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
