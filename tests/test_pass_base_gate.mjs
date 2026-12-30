// suite: pass phase: the base gate (the decision, run through the generator runner)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { readFileSync } from 'node:fs';
import { decideBaseGate, decideBaseRed, sliceLabel, baseGateRed, baseChecksHold, redChecks, recordSpell, spellGreenAfter, keepsBaseRed } from '../desk/bin/pass/base-gate.mjs';
import { stampHolds } from '../desk/bin/base-red-spells.mjs';
import { repairHold, repairPause } from '../desk/bin/pass/repair-holds.mjs';
import { scratch } from './scratch.mjs';
import { normaliseRollup, parseStateChecks } from '../desk/bin/gate.mjs';
import { batchLine } from '../desk/bin/base-red.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { repairWaitLine } from '../desk/bin/queue-states.mjs';
import { BAND, repairWaitNotes } from '../desk/bin/desk-q-model.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const HEAD = 'a'.repeat(40);
const MOVED = 'b'.repeat(40);
const merged = (key, fields = {}) => ({ key, state: 'done', merged_at: '2026-11-18T10:00:00.000Z', result: { pr: Number(key.replace(/\D/g, '')) }, ...fields });
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const snap = (queue, fields = {}) => ({
  queue: { tickets: {}, promotion: { pr: 50 }, gate: null, ...queue }, alive: false, baseFix: false, conflict: null, settled: false,
  driverLive: true, slice: 5, base: 'feat/x', source: 'main', repo: 'o/r', log: '/state/logs/base-gate.log', dry: false, now: NOW, ...fields,
});

// The runner with stub handlers: each read answers from `answers` (a value, or a function of the
// action), else from what a quiet pass reads.
const READS = { milestone: false, 'pr-state': 'MERGED', 'base-head': HEAD, 'pr-draft': { state: 'OPEN', isDraft: false }, 'undo-ready': { ok: true, out: '' }, flush: { ok: true, conflicts: [] }, 'start-gate': 4242 };
const WRITES = ['set-batch', 'out', 'report', 'pending'];
function drive(s, answers = {}) {
  const handlers = Object.fromEntries([...Object.keys(READS), ...WRITES].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'base gate', snapshot: () => s, decide: decideBaseGate, handlers, report });
  if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
  return actions;
}
const types = (as) => as.map((a) => a.type);
const lines = (as, type = 'out') => as.filter((a) => a.type === type).map((a) => a.line);
const pending = (as) => as.at(-1)?.type === 'pending' ? as.at(-1).pending : 'no pending action last';
const batchWrites = (as) => as.filter((a) => a.type === 'set-batch').flatMap((a) => a.fields);
const fiveMerged = byKey(...['T-1', 'T-2', 'T-3', 'T-4', 'T-5'].map((k) => merged(k)), { key: 'T-6', state: 'running' });

// AC1: the slice size of children merged since the last gate starts a gate.
{
  const as = drive(snap({ tickets: fiveMerged }));
  t('AC1 the slice size of children merged since the last promotion starts a gate', types(as).includes('start-gate'), true);
  t('its record is in the queue, and flushed, before it starts', j(types(as).slice(types(as).indexOf('base-head'), types(as).indexOf('start-gate') + 1)), j(['base-head', 'set-batch', 'flush', 'start-gate']));
  t('the record names the base head and the slice', j(JSON.parse(batchWrites(as)[0].slice('gate='.length))),
    j({ state: 'running', pid: null, started: '2026-11-18T12:00:00.000Z', sha: HEAD, slice: { n: 1, keys: ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'], of: 6, last: false } }));
  t('then its pid, flushed again', j([batchWrites(as)[1], types(as)[types(as).indexOf('start-gate') + 2]]), j(['gate.pid=4242', 'flush']));
  t('and it says so', lines(as)[0], 'BASE GATE: started on feat/x for slice 1: 5 of 6 children, since 5 children merged since the last promotion (pid 4242): merges main in, then runs every acceptance spec and the repo\'s Typecheck, Lint and Unit tests there; log /state/logs/base-gate.log');
  t('a started gate keeps the batch from idle', pending(as), true);
  // Since the last gate: children a passed gate covered do not count toward the next slice.
  const covered = { state: 'passed', sha: HEAD, ready: true, pr: 50, slice: { n: 1, keys: ['T-1', 'T-2', 'T-3', 'T-4', 'T-5'], of: 9, last: false } };
  const later = byKey(...['T-1', 'T-2', 'T-3', 'T-4', 'T-5', 'T-6', 'T-7', 'T-8', 'T-9', 'T-10'].map((k) => merged(k)));
  t('AC1 five more merged since the last gate, on a moved base, start the next', types(drive(snap({ tickets: later, gate: covered }), { 'base-head': MOVED })).includes('start-gate'), true);
  t('four merged since the last promotion start none', types(drive(snap({ tickets: byKey(...['T-1', 'T-2', 'T-3', 'T-4'].map((k) => merged(k))) }))).includes('start-gate'), false);
  const four = drive(snap({ tickets: byKey(...['T-1', 'T-2', 'T-3', 'T-4'].map((k) => merged(k))) }));
  t('and say how many more the slice needs, with no git read', j([lines(four), types(four).includes('base-head'), pending(four)]),
    j([['BASE GATE: the next slice runs once 1 more child(ren) merge into feat/x (4 of 5 so far), a milestone child merges, or the last child merges'], false, false]));
  const ms = drive(snap({ tickets: byKey(merged('T-1'), merged('T-2')) }), { milestone: (a) => a.key === 'T-2' });
  t('a milestone child merged starts one before the slice is full', j([types(ms).includes('start-gate'), lines(ms)[0].includes(', since milestone T-2 merged')]), '[true,true]');
  t('each uncovered child\'s milestone label is read, in order', j(ms.filter((a) => a.type === 'milestone').map((a) => a.key)), j(['T-1', 'T-2']));
  t('merges before the last promotion do not count', types(drive(snap({ tickets: fiveMerged, promotion: { pr: 50, since: '2026-11-18T11:00:00.000Z' } }))).includes('start-gate'), false);
}

// AC2: a failed gate on a base that has not moved starts no new gate.
{
  const failed = { state: 'failed', sha: HEAD, pr: 50, redrafted: true, failures: ['Unit tests failed'], slice: { n: 1, keys: ['T-1'], of: 6, last: false } };
  const as = drive(snap({ tickets: fiveMerged, gate: failed }));
  t('AC2 a failed gate whose base has not moved returns no new gate', types(as).includes('start-gate'), false);
  t('it reports the failure and how to run it again', j(lines(as, 'report')), j([
    'BASE GATE: Unit tests failed',
    'BASE GATE: failed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), so promotion PR #50 stays draft. Fix it on feat/x: the gate runs again once feat/x moves, or now with queue.mjs set-batch gate=null',
  ]));
  t('and holds nothing', pending(as), false);
  t('once the base moves, it runs again', types(drive(snap({ tickets: fiveMerged, gate: failed }), { 'base-head': MOVED })).includes('start-gate'), true);
  t('a base head that could not be read is not a move', types(drive(snap({ tickets: fiveMerged, gate: failed }), { 'base-head': null })).includes('start-gate'), false);
}

// A gate recorded as running.
{
  const running = { state: 'running', pid: 77, started: '2026-11-18T11:00:00.000Z', sha: HEAD, slice: { n: 2, keys: ['T-1'], of: 3, last: true } };
  const live = drive(snap({ gate: running }, { alive: true }));
  t('a running gate whose process is alive is reported running, and holds', j([types(live), lines(live)]), j([['out', 'pending'],
    ['BASE GATE: running on feat/x (slice 2: 1 of 3 children, the last) since 2026-11-18T11:00:00.000Z (pid 77); log /state/logs/base-gate.log']]));
  t('and that holds the batch', pending(live), true);
  const dead = drive(snap({ gate: running, tickets: byKey(merged('T-1')) }));
  t('one whose process is gone is recorded failed first', j(JSON.parse(batchWrites(dead)[0].slice('gate='.length))),
    j({ ...running, state: 'failed', finished: '2026-11-18T12:00:00.000Z', failures: ['the gate stopped without a result (pid 77): see /state/logs/base-gate.log'] }));
  t('and reported as a failed gate', lines(dead, 'report')[0], 'BASE GATE: the gate stopped without a result (pid 77): see /state/logs/base-gate.log');
}

// What the gate waits on.
{
  const fix = drive(snap({ tickets: fiveMerged }, { baseFix: true, conflict: { line: 'src/a.ts conflicts' } }));
  t('a base fix worker in the base worktree holds the gate', j([types(fix), lines(fix)]), j([['out', 'pending'], ['BASE GATE: waits on the conflict fix worker on feat/x: src/a.ts conflicts']]));
  t('and the batch', pending(fix), true);
  const ask = drive(snap({ tickets: fiveMerged, base_push_ask: true }));
  t('an unapproved base sync holds the gate before it starts', j([types(ask).includes('start-gate'), lines(ask), pending(ask)]),
    j([false, ['BASE GATE: waits on the base sync, asked once for the batch in /desk-needs-you (its base-push item)'], true]));
  t('an approved one does not', types(drive(snap({ tickets: fiveMerged, base_push_ask: true, approved: { base_push: true } }))).includes('start-gate'), true);
  const slot = drive(snap({ tickets: fiveMerged }, { slotWait: 'the push to feat/x waits on the preview build for acme: held' }));
  t('a base sync waiting for the preview-build slot holds a due gate before it starts', j([types(slot).includes('start-gate'), lines(slot), pending(slot)]),
    j([false, ['BASE GATE: waits on the base sync, which waits for the preview-build slot (the push to feat/x waits on the preview build for acme: held); a later pass starts it'], true]));
  const live = { state: 'running', pid: 77, started: '2026-11-18T11:00:00.000Z', sha: HEAD, slice: { n: 1, keys: ['T-1'], of: 6, last: false } };
  t('and leaves a running gate as it is', lines(drive(snap({ gate: live }, { alive: true, slotWait: 'held' })))[0].startsWith('BASE GATE: running on feat/x'), true);
  const dry = drive(snap({ tickets: fiveMerged }, { dry: true }));
  t('a dry run says it would start, writes nothing, and holds nothing', j([lines(dry), batchWrites(dry), pending(dry)]), j([['BASE GATE (dry run): would start on feat/x'], [], false]));
  const refused = drive(snap({ tickets: fiveMerged }), { flush: { ok: false, conflicts: [] } });
  t('a refused queue write starts no gate', j([types(refused).includes('start-gate'), lines(refused).at(-1), pending(refused)]),
    j([false, 'BASE GATE: not started on feat/x: its record could not be written to the queue (see the failures above); the next pass tries again', true]));
  const raced = drive(snap({ tickets: fiveMerged }), { flush: { ok: true, conflicts: [{ ticket: null, field: 'gate' }] } });
  t('nor does one whose gate field another writer took', types(raced).includes('start-gate'), false);
}

// The last slice: once every child has settled.
{
  const parked = { key: 'T-9', state: 'parked', park: { question: 'which colour?' } };
  const stopped = drive(snap({ tickets: byKey(merged('T-1'), parked) }, { settled: true }));
  t('a parked child stops the last slice, said in the waiting list', j(lines(stopped, 'report')), j(['BASE GATE: not run, since 1 child(ren) did not finish: T-9 (parked: which colour?). The base is checked once every child has merged into feat/x; promotion PR #50 stays draft']));
  t('and reads no PR state', types(stopped).includes('pr-state'), false);
  const noPr = drive(snap({ tickets: byKey(merged('T-1'), { key: 'T-2', state: 'done', result: {} }) }, { settled: true }));
  t('a child that finished with no PR cannot merge', lines(noPr, 'report')[0], 'BASE GATE: not run, since T-2 (finished with no PR) cannot merge into feat/x: requeue or drop it');
  const open = byKey(merged('T-1'), { key: 'T-2', state: 'done', result: { pr: 2 } });
  const waitDriver = drive(snap({ tickets: open }, { settled: true }), { 'pr-state': (a) => (a.pr === 2 ? 'OPEN' : 'MERGED') });
  t('an open child PR is waited on while a merge driver runs', j([lines(waitDriver), pending(waitDriver)]), j([['BASE GATE: waits on T-2 (PR #2) merging into feat/x'], true]));
  t('each child PR\'s state is read once, in order', j(waitDriver.filter((a) => a.type === 'pr-state').map((a) => a.pr)), '[1,2]');
  const noDriver = drive(snap({ tickets: open }, { settled: true, driverLive: false }), { 'pr-state': (a) => (a.pr === 2 ? 'OPEN' : 'MERGED') });
  t('and put to the person when none runs', lines(noDriver, 'report')[0], 'BASE GATE: waits on T-2 (PR #2) merging into feat/x, and no merge driver is running: merge them, each pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm <n> --merge --repo o/r && gh pr merge <n> --repo o/r --match-head-commit <sha>)');
  const closed = drive(snap({ tickets: open }, { settled: true }), { 'pr-state': (a) => (a.pr === 2 ? 'CLOSED' : 'MERGED') });
  t('a closed child PR cannot merge, and is not waited on', j([lines(closed, 'report'), pending(closed)]), j([['BASE GATE: not run, since T-2 (PR #2 closed without merging) cannot merge into feat/x: requeue or drop it'], false]));
  const all = drive(snap({ tickets: byKey(merged('T-1'), merged('T-2')) }, { settled: true }));
  t('every child merged starts the last slice', JSON.parse(batchWrites(all)[0].slice('gate='.length)).slice.last, true);
  t('saying no why', lines(all)[0].startsWith('BASE GATE: started on feat/x for slice 1: 2 of 2 children, the last (pid 4242)'), true);
}

// A gate that passed, and the promotion PR it holds.
{
  const passed = (fields = {}) => ({ state: 'passed', sha: HEAD, pr: 50, ready: true, slice: { n: 1, keys: ['T-1'], of: 6, last: false }, ...fields });
  const one = byKey(merged('T-1'));
  const ok = drive(snap({ tickets: one, gate: passed(), promotion: { pr: 50, url: 'https://x/50' } }));
  t('a passed gate with its PR ready says so', j([lines(ok), pending(ok)]), j([['BASE GATE: passed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children): every acceptance spec, Typecheck, Lint and Unit tests. Promotion PR #50 is ready for review: https://x/50 (merging it is yours, pinned to its head: node ~/.claude/desk/bin/gate.mjs may-arm 50 --merge --repo o/r && gh pr merge 50 --repo o/r --match-head-commit <sha>)'], false]));
  t('and asks gh nothing about its PR', types(ok).includes('pr-draft'), false);
  const two = byKey(merged('T-1'), merged('T-2'));
  const redraft = drive(snap({ tickets: two, gate: passed() }));
  t('a child no gate covered puts the ready PR back to draft', j(redraft.filter((a) => ['pr-draft', 'undo-ready'].includes(a.type))), j([{ type: 'pr-draft', pr: 50 }, { type: 'undo-ready', pr: 50 }]));
  t('recorded as redrafted', JSON.parse(batchWrites(redraft)[0].slice('gate='.length)).redrafted, true);
  t('and said', lines(redraft)[0], 'BASE GATE: passed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), and 1 child(ren) no gate has covered merged into feat/x since, so promotion PR #50 is in draft until the next slice\'s gate passes: https://github.com/o/r/pull/50');
  t('a PR already draft is not undone again', types(drive(snap({ tickets: two, gate: passed() }), { 'pr-draft': { state: 'OPEN', isDraft: true } })).includes('undo-ready'), false);
  const refused = drive(snap({ tickets: two, gate: passed() }), { 'undo-ready': { ok: false, out: 'HTTP 403\nforbidden' } });
  t('a refused undo is put to the person', lines(refused, 'report')[0], 'BASE GATE: promotion PR #50 holds T-2, which no gate has covered, and could not go back to draft (forbidden): gh pr ready 50 --repo o/r --undo. The next pass tries again');
  t('an unread PR is a refused undo too', lines(drive(snap({ tickets: two, gate: passed() }), { 'pr-draft': null }), 'report')[0].includes('(it could not be read)'), true);
  t('a dry run asks gh nothing', types(drive(snap({ tickets: two, gate: passed() }, { dry: true }))).includes('pr-draft'), false);
  t('no promotion PR to mark ready is said', lines(drive(snap({ tickets: one, gate: passed({ pr: null }), promotion: { why: 'refused' } })), 'report')[0],
    'BASE GATE: passed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), but the batch has no promotion PR to mark ready (refused): open one from feat/x to main');
  t('a PR still draft is said with its note', lines(drive(snap({ tickets: one, gate: passed({ ready: false, note: 'pr-ready is ask' }) })), 'report')[0],
    'BASE GATE: passed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), but promotion PR #50 is still draft: pr-ready is ask. https://github.com/o/r/pull/50');
  const last = drive(snap({ tickets: one, gate: passed({ close_out: ['AC2'], slice: { n: 1, keys: ['T-1'], of: 1, last: true } }) }, { settled: true }));
  t('the last slice\'s pass is followed by the close-out', lines(last).at(-1), 'close-out: check only AC2 per criterion, which no spec covers; every other criterion\'s spec passed on feat/x');
  const parked = { key: 'T-9', state: 'parked', park: { question: 'q' } };
  const slice = drive(snap({ tickets: byKey(merged('T-1'), parked), gate: passed() }));
  t('a parked child is named as not in the slice, before the gate\'s own line', j(lines(slice)), j(['BASE GATE: not in this slice: T-9 (parked: q)',
    'BASE GATE: passed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children): every acceptance spec, Typecheck, Lint and Unit tests. Promotion PR #50 is ready for review: https://github.com/o/r/pull/50 (merging it is yours, pinned to its head: node ~/.claude/desk/bin/gate.mjs may-arm 50 --merge --repo o/r && gh pr merge 50 --repo o/r --match-head-commit <sha>)']));
  const stoppedLast = drive(snap({ tickets: byKey(merged('T-1'), merged('T-2'), parked), gate: passed() }, { settled: true }));
  t('a stopped last slice, once its ready PR goes back to draft, says the PR stays draft', lines(stoppedLast, 'report')[0],
    'BASE GATE: the last slice is not run, since 1 child(ren) did not finish: T-9 (parked: q). The base is checked as a whole once every child has merged into feat/x; promotion PR #50 stays draft');
}

// A gate that failed on a conflict.
{
  const conflicted = { state: 'failed', sha: HEAD, pr: 50, redrafted: true, conflict: ['src/a.ts'], slice: { n: 1, keys: ['T-1'], of: 6, last: false } };
  const one = byKey(merged('T-1'));
  const worker = drive(snap({ tickets: one, gate: conflicted }, { conflict: { line: 'src/a.ts conflicts', worker: true } }));
  t('a conflict a fix worker takes is said, and holds', j([lines(worker), pending(worker)]), j([['BASE GATE: failed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), since main conflicts with feat/x: src/a.ts conflicts. The gate runs again once feat/x moves'], true]));
  const person = drive(snap({ tickets: one, gate: conflicted }, { conflict: { line: 'src/a.ts conflicts', worker: false, said: false } }));
  t('one no fix worker may take goes to the person', lines(person, 'report')[0], 'BASE GATE: failed on feat/x at aaaaaaaaaaaa (slice 1: 1 of 6 children), so promotion PR #50 stays draft: src/a.ts conflicts');
  const said = drive(snap({ tickets: one, gate: conflicted }, { conflict: { line: 'src/a.ts conflicts', worker: false, said: true } }));
  t('once, where the base sync already said it', j([lines(said, 'report'), lines(said).length]), '[[],1]');
}

t('sliceLabel says no slice as null', sliceLabel(undefined), null);

// AC4: the decision starts no process, calls no git, gh or Jira, and writes nothing, the queue included.
{
  const { out, threw, calls } = withNoIo(() => [
    drive(snap({ tickets: fiveMerged })),
    drive(snap({ tickets: fiveMerged, gate: { state: 'failed', sha: HEAD, pr: 50, failures: [] } })),
    drive(snap({ tickets: byKey(merged('T-1'), merged('T-2')), gate: { state: 'passed', sha: HEAD, pr: 50, ready: true, slice: { n: 1, keys: ['T-1'], of: 2 } } }, { settled: true })),
  ].map(types));
  t('AC4 the decision returns its actions', j(out?.map((x) => x.includes('pending') && x.length > 1)), '[true,true,true]');
  t('AC4 and starts no process and writes no file on the way', j([threw, calls]), '[null,[]]');
}

// DS-903: the red base as the batch's record (decideBaseRed), from the merge driver's record of fixture
// check runs: its one line said once, escalated once past its deadline, and cleared once it is green.
{
  const SINCE = '2026-11-18T11:30:00.000Z';
  const minsOn = (m) => new Date(Date.parse(SINCE) + m * 60000).toISOString();
  const red = { branch: 'main', sha: HEAD, checks: [{ name: 'tests', sha: HEAD, url: 'https://github.com/o/r/actions/runs/77' }],
    merges: [{ pr: 802, ticket: 'T-2', sha: MOVED, at: SINCE }, { pr: 801, ticket: 'T-1', sha: HEAD, at: SINCE }], repair_key: 'main-red', since: SINCE, at: SINCE };
  const held = ['#811 (T-11)', '#812 (T-12)', '#813 (T-13)', '#814 (T-14)'];
  const line = batchLine(red, { held, repair: { key: 'main-red', state: 'admitted to start as a slot frees' } });
  const decide = (fields) => decideBaseRed({ recorded: null, red, known: true, line, at: minsOn(5), dry: false, ...fields });
  const recordOf = (as) => JSON.parse(batchWrites(as).find((f) => f.startsWith('base_red='))?.slice('base_red='.length) ?? 'null');
  const notices = (as) => as.filter((a) => a.type === 'notice').map((a) => a.line);

  const first = decide();
  t('AC1 a red base first read is one notice for the batch', notices(first).length, 1);
  t('AC1 naming the check and the two merges desk made', /"tests" \(run https:\/\/github\.com\/o\/r\/actions\/runs\/77\) failed/.test(notices(first)[0]) && notices(first)[0].includes('#802 (T-2), #801 (T-1)'), true);
  t('AC1 and the four PRs it holds on that one line, with no line of their own', `${held.every((h) => notices(first)[0].includes(h))} ${lines(first, 'report').length}`, 'true 0');
  const rec = recordOf(first);
  t('AC1 the batch records it once, with its start and a 60-minute deadline', j(rec), j({ branch: 'main', check: 'tests', checks: ['tests'], since: SINCE, deadline: minsOn(60), merges: [{ pr: 802, ticket: 'T-2' }, { pr: 801, ticket: 'T-1' }] }));

  const again = decide({ recorded: rec, at: minsOn(20) });
  t('AC2 the next pass with the base still red sends no second notice, and writes nothing', j(again), '[]');
  const newSpell = decide({ recorded: rec, red: { ...red, since: minsOn(90) }, at: minsOn(95) });
  t('AC2 a new red spell is a new record and notice', `${notices(newSpell).length} ${recordOf(newSpell)?.since}`, `1 ${minsOn(90)}`);

  const late = decide({ recorded: rec, at: minsOn(75) });
  const esc = recordOf(late);
  t('AC3 past its deadline it is escalated to the person once, with how long it has lasted',
    j([notices(late).length, lines(late, 'report')]), j([0, ['main: RED BASE — it has been red for 75 minutes, since 2026-11-18T11:30:00.000Z, past its 60-minute deadline: tests still fails there, so the merge driver merges nothing into it. The last merges desk made: #802 (T-2), #801 (T-1)']]));
  t('AC3 and the escalation is recorded', esc?.escalated, minsOn(75));
  const later = decide({ recorded: esc, at: minsOn(80) });
  t('AC3 a later pass escalates it no second time: its line stays, the record is not written', j([batchWrites(later), lines(later, 'report').length, /red for 80 minutes/.test(lines(later, 'report')[0])]), j([[], 1, true]));

  const moved = recordOf(decide({ recorded: esc, red: { ...red, checks: [{ name: 'lint', sha: HEAD, url: null }] }, at: minsOn(85) }));
  t('within a spell the record names the checks failing now, and keeps its start, deadline and escalation', j([moved?.check, moved?.since, moved?.deadline, moved?.escalated]), j(['lint', SINCE, minsOn(60), minsOn(75)]));
  const matrix = recordOf(decide({ red: { ...red, checks: [{ name: 'test (ubuntu-latest, 20)', sha: HEAD, url: null }, { name: 'lint', sha: HEAD, url: null }] } }));
  t('issue-1919 the record keeps each check name whole, a matrix job\'s ", " included', j(matrix?.checks), j(['test (ubuntu-latest, 20)', 'lint']));
  const repairWait = 'main: RED BASE REPAIR — repair ticket main-red is merged with main still red';
  t('a repair that needs the person is said on each pass after the notice', j(lines(decide({ recorded: rec, at: minsOn(20), repairWait }), 'report')), j([repairWait]));
  t('and not beside the notice, which names it', `${notices(decide({ repairWait })).length} ${lines(decide({ repairWait }), 'report').length}`, '1 0');
  // DS-1512 AC3: the repair waiting to start is kept on the record; past the pass interval it is a red line
  // naming the repair, how long the base has been red and why it has not started, in desk-q and needs-you too.
  const repairStart = { key: 'main-red', since: minsOn(10), why: 'the maintenance window holds every spawn', every_ms: 180000 };
  const waiting = recordOf(decide({ recorded: rec, at: minsOn(12), repairStart }));
  t('DS-1512 AC3 the record keeps the repair waiting to start, and why', j(waiting?.repair_wait), j(repairStart));
  t('DS-1512 AC3 within the pass interval nothing is said', lines(decide({ recorded: waiting, at: minsOn(12), repairStart }), 'report').length, 0);
  const want = 'main-red, the repair of main, has not started in 5 min, and main has been red for 15 min. Why: the maintenance window holds every spawn.';
  t('DS-1512 AC3 past it the pass says it, naming the repair, the red and why', j(lines(decide({ recorded: waiting, at: minsOn(15), repairStart }), 'report')), j([`main: RED BASE REPAIR NOT STARTED — ${want}`]));
  t('DS-1512 AC3 the line desk-q and needs-you draw from the record', repairWaitLine(waiting, Date.parse(minsOn(15))), want);
  const note = repairWaitNotes({ repo: 'widgets', batch: null, q: { base_red: waiting } }, Date.parse(minsOn(15)));
  t('DS-1512 AC3 desk-q draws it in red', j([note.length, note[0]?.tag, note[0]?.text[0][0], note[0]?.sgr === BAND.slice('1;7;'.length)]), j([1, '▲ widgets', want, true]));
  t('DS-1512 AC3 once it starts the record drops it, and nothing is drawn', j([recordOf(decide({ recorded: waiting, at: minsOn(16) }))?.repair_wait, repairWaitLine(recordOf(decide({ recorded: waiting, at: minsOn(16) })), Date.parse(minsOn(16)))]), j([undefined, null]));
  // A repair merged with the base still red moves the spell onto another repair, or a wait, mid-spell.
  const onK = recordOf(decide({ repair: 'main-red' }));
  t('the record keeps the repair the spell is on', onK?.repair, 'main-red');
  t('the same repair on the next pass is no second notice', notices(decide({ recorded: onK, repair: 'main-red', at: minsOn(20) })).length, 0);
  const waits = decide({ recorded: onK, repair: 'main-red waiting', at: minsOn(20), repairWait });
  t('a change of it mid-spell says the line again, in place of the repair wait, and records it',
    j([notices(waits).length, lines(waits, 'report').length, recordOf(waits)?.repair, recordOf(waits)?.since]), j([1, 0, 'main-red waiting', SINCE]));
  t('a record from before it was kept says nothing more, and starts keeping it',
    j([notices(decide({ recorded: rec, repair: 'main-red-2', at: minsOn(20) })).length, recordOf(decide({ recorded: rec, repair: 'main-red-2', at: minsOn(20) }))?.repair]), j([0, 'main-red-2']));

  t('AC4 once the driver reads it green, the record is cleared', j(batchWrites(decide({ recorded: esc, red: null, line: null }))), j(['base_red=null']));
  t('AC4 with nothing said but the spell\'s line', j(decide({ recorded: esc, red: null, line: null }).filter((a) => !['set-batch', 'spell'].includes(a.type))), '[]');
  // Each spell's phase times, kept on the record pass by pass, are one line once it ends.
  const repairRows = (fields = {}) => [{ key: 'base-red-main-20261118113000', added_at: minsOn(1), spawned_at: minsOn(12), ...fields },
    { key: 'base-red-main-20261117090000', added_at: '2026-11-17T09:00:00.000Z', merged_at: '2026-11-17T12:00:00.000Z', result: { pr: 700 } }];
  const s1 = recordOf(decide({ recorded: rec, at: minsOn(15), repairRows: repairRows(), repair: 'base-red-main-20261118113000' }));
  t('DS-1659 AC3 the record keeps this spell\'s repair as it spawned, and not an earlier spell\'s merged one',
    j(s1?.repairs_seen), j({ 'base-red-main-20261118113000': { spawned: minsOn(12), pr: null, opened: null, merged: null } }));
  const s2 = recordOf(decide({ recorded: s1, at: minsOn(40), repairRows: repairRows({ draft_pr: 901 }), repair: 'base-red-main-20261118113000' }));
  t('DS-1659 AC3 its PR is opened at the first pass that reads it', j(s2?.repairs_seen?.['base-red-main-20261118113000']), j({ spawned: minsOn(12), pr: 901, opened: minsOn(40), merged: null }));
  const s3 = recordOf(decide({ recorded: s2, at: minsOn(50), repairRows: repairRows({ result: { pr: 901 }, merged_at: minsOn(130) }), repair: 'base-red-main-20261118113000' }));
  t('DS-1659 AC3 a later pass keeps when it was first read, and adds the merge', j(s3?.repairs_seen?.['base-red-main-20261118113000']), j({ spawned: minsOn(12), pr: 901, opened: minsOn(40), merged: minsOn(130) }));
  const ended = decide({ recorded: s3, red: null, line: null, at: minsOn(160), repairRows: repairRows({ result: { pr: 901 }, merged_at: minsOn(130) }) });
  const sp = ended.find((a) => a.type === 'spell');
  t('DS-1659 AC3 green writes the spell as one line: detected, spawned, PR opened, merged, green, each phase timed, the longest named',
    j([sp?.line.detected, sp?.line.green, sp?.line.minutes, sp?.line.phases.map((p) => `${p.from}>${p.to}:${p.minutes}`), sp?.line.longest, sp?.line.repairs.map((r) => r.key)]),
    j([SINCE, minsOn(160), 160, ['detected>repair spawned:12', 'repair spawned>PR opened:28', 'PR opened>repair merged:90', 'repair merged>green:30'], 'PR opened → repair merged', ['base-red-main-20261118113000']]));
  t('DS-1659 AC3 with its report line', sp?.words, `main: RED BASE spell over, red 2.7h from ${SINCE}: detected → repair spawned 12m, repair spawned → PR opened 28m, PR opened → repair merged 1.5h, repair merged → green 30m (longest: PR opened → repair merged)`);
  const byHand = decide({ recorded: rec, red: null, line: null, at: minsOn(200), repairRows: [] }).find((a) => a.type === 'spell');
  t('DS-1659 AC3 a spell no repair ran in is one phase, detected to green', j([byHand?.line.phases, byHand?.line.longest]), j([[{ from: 'detected', to: 'green', minutes: 200 }], 'detected → green']));
  // A spell that ended and a new one that began between two passes: the old one's line comes before the
  // record is replaced, its green the new spell's start.
  const NEXT = minsOn(300), nextRed = { ...red, since: NEXT };
  const gap = decide({ recorded: s3, red: nextRed, at: minsOn(310), repairRows: repairRows({ result: { pr: 901 }, merged_at: minsOn(130) }) });
  const gapSpell = gap.find((a) => a.type === 'spell');
  t('DS-1659 AC3 a spell replaced by a new one no pass saw the green between writes its line before the record is replaced',
    j([gap.map((a) => a.type).slice(0, 2), gapSpell?.line.detected, gapSpell?.line.green, gapSpell?.line.green_by, gapSpell?.line.phases.at(-1), recordOf(gap)?.since]),
    j([['spell', 'set-batch'], SINCE, NEXT, 'next red', { from: 'repair merged', to: 'green', minutes: 170 }, NEXT]));
  t('DS-1659 AC3 and its report line says the green is taken from the next spell', /no pass read its green, so it is taken as the next spell's start/.test(gapSpell?.words ?? ''), true);
  // Its repair opened, merged and went green, then a new red, all inside one pass interval: the PR first
  // read on this pass is stamped after the taken green, and that phase is left out, not the whole line.
  const onlySpawned = recordOf(decide({ recorded: rec, at: minsOn(15), repairRows: repairRows(), repair: 'base-red-main-20261118113000' }));
  const quick = decide({ recorded: onlySpawned, red: nextRed, at: minsOn(310), repairRows: repairRows({ result: { pr: 902 }, merged_at: minsOn(130) }) }).find((a) => a.type === 'spell');
  t('DS-1659 AC3 a replaced spell whose PR was first read after the next red still writes its line, without that phase',
    j(quick?.line.phases.map((p) => `${p.from}>${p.to}`)), j(['detected>repair spawned', 'repair spawned>repair merged', 'repair merged>green']));
  // The new spell's repair already spawned when the pass reads the red: it is not the old spell's.
  const newRepair = { key: 'base-red-main-20261118163000', added_at: minsOn(301), spawned_at: minsOn(302) };
  const both = decide({ recorded: rec, red: nextRed, at: minsOn(310), repairRows: [newRepair], repair: newRepair.key });
  const bothSpell = both.find((a) => a.type === 'spell');
  t('DS-1659 AC3 the new spell\'s repair, spawned before the pass, is not the replaced spell\'s, and the old line is written',
    j([bothSpell?.line.repairs.map((r) => r.key), bothSpell?.line.phases.map((p) => `${p.from}>${p.to}`), Object.keys(recordOf(both)?.repairs_seen ?? {})]),
    j([[], ['detected>green'], [newRepair.key]]));
  t('DS-1659 AC3 the same spell read again, or a dry run, writes no such line',
    j([decide({ recorded: s3, at: minsOn(140) }).some((a) => a.type === 'spell'), decide({ recorded: s3, red: nextRed, dry: true }).some((a) => a.type === 'spell')]), j([false, false]));
  t('DS-1659 AC3 a stale driver record, or a dry run, writes no spell', j([decide({ recorded: s3, red: null, known: false, line: null }), decide({ recorded: s3, red: null, line: null, dry: true })]), '[[],[]]');
  // Every batch that held the red writes to the repo's one file, so one spell stays one line: the fuller.
  const SD = scratch('base-red-spells-');
  const spells = () => readFileSync(`${SD}/base-red-spells.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  // Every batch copies the spell's start from the one driver record, so the same spell has the same `detected`.
  const other = { ...byHand.line, green: minsOn(170) };
  const kept = [recordSpell(SD, other).kept, recordSpell(SD, sp.line).kept, recordSpell(SD, other).kept, recordSpell(SD, { ...other, branch: 'release' }).kept];
  t('DS-1659 AC3 one spell written by two batches is one line in the repo file, the one with more phases; another branch\'s is its own',
    j([kept, spells().map((l) => [l.branch, l.phases.length])]), j([['added', 'replaced', 'already', 'added'], [['main', 4], ['release', 1]]]));
  // Two spells back to back: the first's green is the second's start (`green_by: 'next red'`), so the two
  // touch there and are still two lines, whichever has more phases.
  const BD = scratch('base-red-spells-back-');
  const firstOf = { ...gapSpell.line }, secondOf = { ...sp.line, detected: NEXT, green: minsOn(400) };
  const backToBack = [recordSpell(BD, firstOf).kept, recordSpell(BD, secondOf).kept, recordSpell(BD, { ...byHand.line, detected: NEXT, green: minsOn(400) }).kept];
  t('DS-1659 AC3 a spell starting where a replaced one\'s green was taken is a line of its own',
    j([backToBack, readFileSync(`${BD}/base-red-spells.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l).detected)]), j([['added', 'added', 'already'], [SINCE, NEXT]]));
  // Another batch whose pass missed the second spell closes the first at the second's green, as one long
  // line: it is cut back to the second's start, whichever batch writes first, and the two stay two lines.
  const missed = { ...sp.line, green: minsOn(400) };
  const cut = (dir, order) => { order.forEach((l) => recordSpell(dir, l)); return readFileSync(`${dir}/base-red-spells.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); };
  const after = cut(scratch('base-red-spells-missed-'), [firstOf, secondOf, missed]), before = cut(scratch('base-red-spells-missed-first-'), [missed, firstOf, secondOf]);
  const shape = (ls) => ls.map((l) => [l.detected, l.green, l.green_by ?? null]);
  t('DS-1659 AC3 a batch that missed the next spell does not merge two spells into one line, written after or before the others',
    j([shape(after), shape(before), before[0].phases.map((p) => `${p.from}>${p.to}`)]),
    j([[[SINCE, NEXT, 'next red'], [NEXT, minsOn(400), null]], [[SINCE, NEXT, 'next red'], [NEXT, minsOn(400), null]],
      ['detected>repair spawned', 'repair spawned>PR opened', 'PR opened>repair merged', 'repair merged>green']]));
  // A spell is matched by its start, never by overlapping times, so no write order folds two spells into
  // one line: neither line ended by a next red (a batch that missed the green and the next spell closes
  // the first at the second's green), and both so ended at different starts (a batch that missed the
  // second spell closes the first at the third's start). Each keeps only its own repairs.
  const spell2Repair = { key: 'base-red-main-20261118163000', spawned: minsOn(302), pr: null, opened: null, merged: null };
  const wide = (green, by) => ({ ...sp.line, green, ...(by ? { green_by: by } : {}), repairs: [...sp.line.repairs, spell2Repair] });
  const sorted = (ls) => shape(ls).sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
  const ownRepairs = (ls) => ls.find((l) => l.detected === SINCE)?.repairs.map((r) => r.key);
  const noNext = { ...sp.line }, bWide = wide(minsOn(400)), cWide = wide(minsOn(500), 'next red');
  const noNextRuns = [[noNext, secondOf, bWide], [bWide, noNext, secondOf], [bWide, secondOf, noNext], [noNext, bWide, secondOf]]
    .map((order, k) => cut(scratch(`base-red-spells-nonext-${k}-`), order));
  t('DS-1659 AC3 a batch that missed a green and the next spell, with neither line ended by a next red, keeps two spells, in any order',
    j(noNextRuns.map((ls) => [sorted(ls), ownRepairs(ls)])), j(noNextRuns.map(() => [[[SINCE, minsOn(160), null], [NEXT, minsOn(400), null]], ['base-red-main-20261118113000']])));
  const bothNextRuns = [[firstOf, cWide, secondOf], [cWide, secondOf, firstOf], [cWide, firstOf, secondOf], [secondOf, cWide, firstOf]]
    .map((order, k) => cut(scratch(`base-red-spells-bothnext-${k}-`), order));
  t('DS-1659 AC3 two lines both ended by a next red at different starts keep two spells, in any order',
    j(bothNextRuns.map((ls) => [sorted(ls), ownRepairs(ls)])), j(bothNextRuns.map(() => [[[SINCE, NEXT, 'next red'], [NEXT, minsOn(400), null]], ['base-red-main-20261118113000']])));
  // A green only a pass read: the driver keeps its `since` while main goes red again, so a later batch
  // record starts its spell at the green the spells log holds (`spell_from`), not at the ended spell's start,
  // and a batch that held the red across that green and missed it cannot fold the two into one line.
  const passGreen = (orderB) => {
    const GD = scratch('base-red-spells-passgreen-');
    const write = (acts) => { const l = acts.find((a) => a.type === 'spell')?.line; if (l) recordSpell(GD, l); return l; };
    const none = spellGreenAfter(GD, 'main', SINCE, minsOn(20));
    write(decide({ recorded: rec, red: null, line: null, at: minsOn(10) }));
    const greenRead = spellGreenAfter(GD, 'main', SINCE, minsOn(20));
    const rec2 = recordOf(decide({ at: minsOn(20), greenRead, readNow: 'red' }));
    const bLine = decide({ recorded: rec, red: null, line: null, at: minsOn(30) });
    if (orderB === 'first') write(bLine);
    const second = write(decide({ recorded: rec2, red: null, line: null, at: minsOn(30) }));
    if (orderB !== 'first') write(bLine);
    return [none, greenRead, rec2?.since, rec2?.spell_from, second?.detected, shape(readFileSync(`${GD}/base-red-spells.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)))];
  };
  t('DS-1659 AC3 a green only a pass read starts the next record\'s spell there, and the two spells stay two lines whichever batch writes first',
    j([passGreen('first'), passGreen('last')]),
    j([0, 1].map(() => [null, minsOn(10), SINCE, minsOn(10), minsOn(10), [[SINCE, minsOn(10), null], [minsOn(10), minsOn(30), null]]])));
  // The batch left holding the next spell held its record through that green, and the driver kept its
  // `since`: its record ends at the green the log holds, and a new one starts there.
  const heldGreen = () => {
    const GD = scratch('base-red-spells-heldgreen-');
    const write = (acts) => { const l = acts.find((a) => a.type === 'spell')?.line; if (l) recordSpell(GD, l); return l; };
    write(decide({ recorded: rec, red: null, line: null, at: minsOn(10) }));
    const held = decide({ recorded: rec, at: minsOn(20), greenRead: spellGreenAfter(GD, 'main', SINCE, minsOn(20)), readNow: 'red' });
    const endedLine = write(held), recH = recordOf(held);
    const again = decide({ recorded: recH, at: minsOn(25), greenRead: spellGreenAfter(GD, 'main', SINCE, minsOn(25)), readNow: 'red' });
    write(decide({ recorded: recH, red: null, line: null, at: minsOn(30) }));
    return [[endedLine?.detected, endedLine?.green, endedLine?.green_by ?? null], notices(held).length, recH?.spell_from, again.some((a) => a.type === 'spell') || notices(again).length,
      shape(readFileSync(`${GD}/base-red-spells.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l)))];
  };
  t('DS-1659 AC3 a record held through a green only a pass read ends at that green, and the next spell is a line of its own',
    j(heldGreen()), j([[SINCE, minsOn(10), null], 1, minsOn(10), 0, [[SINCE, minsOn(10), null], [minsOn(10), minsOn(30), null]]]));
  // A pass that could not read the base now (unread, or no completed run yet) holds the driver's red as it
  // stands: the green in the log is no sign of a new spell after it, so neither record starts one there.
  const G10 = minsOn(10);
  const blind = ['unread', 'unknown', null].map((readNow) => {
    const held = decide({ recorded: rec, at: minsOn(20), greenRead: G10, readNow }), fresh = recordOf(decide({ at: minsOn(20), greenRead: G10, readNow }));
    return [held.some((a) => a.type === 'spell'), notices(held).length, recordOf(held)?.spell_from ?? null, fresh?.since, fresh?.spell_from ?? null];
  });
  t('DS-1659 AC3 a pass that read the base unread or unknown starts no spell at a green in the log, held or new',
    j(blind), j(['unread', 'unknown', null].map(() => [false, 0, null, SINCE, null])));
  t('DS-1659 AC3 the green read is only the branch\'s, from the driver\'s since on, and no later than now',
    j([spellGreenAfter(SD, 'release', minsOn(0), minsOn(1000)), spellGreenAfter(SD, 'main', minsOn(1), minsOn(1000)), spellGreenAfter(SD, 'main', SINCE, minsOn(100))]), j([minsOn(170), null, null]));
  t('DS-1659 AC3 an unwritable state folder is said, not thrown', j([recordSpell(`${SD}/base-red-spells.jsonl/x`, sp.line).ok]), j([false]));
  const rep = [`base_red=${j({ since: NEXT })}`];
  t('DS-1659 AC3 a spell line not written keeps the record, cleared or replaced, for the next pass to write it',
    j([keepsBaseRed(['base_red=null'], { spellFailed: true }), keepsBaseRed(rep, { spellFailed: true }), keepsBaseRed(['base_red=null']), keepsBaseRed(rep)]), j([true, true, false, false]));
  t('DS-1659 AC3 a cap ask not taken off keeps it from being cleared, not from being replaced',
    j([keepsBaseRed(['base_red=null'], { capDropFailed: true }), keepsBaseRed(rep, { capDropFailed: true })]), j([true, false]));

  // What held the repair, and the time at a usage limit, on the spell's line.
  const KEY = 'base-red-main-20261118113000';
  const row = (fields = {}) => ({ key: KEY, added_at: minsOn(1), state: 'triaged', ...fields });
  const read = (fields) => repairHold({ repair: { key: KEY, state: 'triaged' }, now: Date.parse(minsOn(60)), ...fields });
  const startHold = read({ rows: [row()], start: { key: KEY, why: 'the maintenance window holds every spawn' } });
  t('DS-2074 AC1 a repair waiting to start is held on its start, by what held it', j(startHold), j({ key: KEY, step: 'start', why: 'the maintenance window holds every spawn' }));
  t('DS-2074 AC1 with no repair admitted, the pass\'s own word on it is the hold',
    j([read({ repair: { key: KEY, first: 'its failed run is being re-run first' } })?.why, read({ repair: { off: 'config §3 batch-base-push is "no"' } })?.why]),
    j(['its failed run is being re-run first', 'config §3 batch-base-push is "no"']));
  t('DS-2074 AC1 a repair being worked, or merged, is held by nothing', j([read({ rows: [row({ state: 'running' })] }), read({ rows: [row({ state: 'done', result: { pr: 901 }, merged_at: minsOn(50) })] })]), '[null,null]');
  t('DS-2074 AC1 a parked, failed or limit-paused one is held by that',
    j([row({ state: 'parked', park: { question: 'which one?' } }), row({ state: 'failed', failed: { why: 'preflight failed' } }), row({ state: 'running', usage_paused: { type: 'five_hour' } })].map((r) => read({ repair: { key: KEY, state: r.state }, rows: [r] })?.why)),
    j(['it is parked: which one?', 'it failed: preflight failed', 'its worker is paused at a usage limit']));
  const pr = row({ state: 'done', result: { pr: 901 }, pr_status: { pr: 901, isDraft: false } });
  const said = (line, at = minsOn(58)) => ({ 901: { at: Date.parse(at), lines: [line], prev: [] } });
  const mergeHold = read({ rows: [pr], said: said('#901 HELD: merges paused') });
  t('DS-2074 AC2 a ready repair PR not merged is held by the merge driver\'s last word on it', j(mergeHold), j({ key: KEY, step: 'merge', why: 'the merge driver: #901 HELD: merges paused' }));
  t('DS-2074 AC2 a driver that has said nothing of it lately is named as that',
    j([read({ rows: [pr], said: said('#901 HELD: merges paused', minsOn(20)) })?.why, read({ rows: [pr] })?.why]), j([`the merge driver has said nothing of PR #901 since ${minsOn(20)}`, 'the merge driver has said nothing of PR #901']));
  t('DS-2074 AC2 a draft is held by why it stays one', read({ rows: [{ ...pr, pr_status: { pr: 901, isDraft: true }, undraft: { call: 'person', why: 'its review verdict is not clean (partial=1)' } }] })?.why,
    'PR #901 is a draft: its review verdict is not clean (partial=1)');
  t('DS-2074 AC2 one the driver has just merged is held by nothing', read({ rows: [pr], said: said('#901 MERGED (x)') }), null);
  const words = (repair, fields) => { const h = read({ repair: { key: KEY, ...repair }, rows: [row({ state: 'done', result: { pr: 901 }, ...fields })] }); return h && [h.step, h.why]; };
  const merged = { merged_at: minsOn(50) }, closedPr = { pr_status: { pr: 901, state: 'CLOSED', isDraft: true } };
  t('DS-2074 AC1 after a merged repair, what keeps the next from starting is the hold',
    j([words({ line: 'no second repair starts: waiting for a run that includes the repair' }, merged), words({ state: 'done' }, { pr_status: { pr: 901, state: 'MERGED' } })]),
    j([['start', 'no second repair starts: waiting for a run that includes the repair'], null]));
  t('DS-2074 AC1 a repair whose PR closed unmerged is held by what holds its replacement, else by the closed PR',
    j([words({ first: 'its failed run is being re-run first' }, closedPr), words({ state: 'done with its PR #901 closed unmerged, so no third starts', needs: true, held: true }, closedPr), words({ state: 'done' }, closedPr)]),
    j([['start', 'its failed run is being re-run first'], ['start', 'done with its PR #901 closed unmerged, so no third starts'], ['merge', 'PR #901 is closed, not merged']]));
  const running = { state: 'running', result: null };
  t('DS-2074 AC1 a running repair is held only where the pass says it stalled, never by the words that say which repair it is',
    j([words({ state: 'running, the second repair of this red' }, running), words({ state: 'running with no output, so open PR #7 is followed', held: true }, running), words({ state: 'running, the repair of an earlier red', dead: true }, running)]),
    j([null, ['start', 'running with no output, so open PR #7 is followed'], ['start', 'its worker has stopped making progress']]));

  const step = (recorded, at, fields = {}) => recordOf(decide({ recorded, at: minsOn(at), repair: KEY, ...fields })) ?? recorded;
  const h1 = step(null, 5, { repairRows: [row()], hold: startHold });
  t('DS-2074 AC1 the same hold on the next pass writes nothing', j(decide({ recorded: h1, at: minsOn(15), repair: KEY, repairRows: [row()], hold: startHold })), '[]');
  const h2 = step(h1, 50, { repairRows: [row({ spawned_at: minsOn(45), state: 'running' })] });
  const done = (f = {}) => [{ ...pr, spawned_at: minsOn(45), ...f }];
  const h3 = step(h2, 70, { repairRows: done(), hold: mergeHold });
  const heldEnd = decide({ recorded: h3, red: null, line: null, at: minsOn(160), repairRows: done({ merged_at: minsOn(130) }) }).find((a) => a.type === 'spell');
  t('DS-2074 AC1 AC2 the spell\'s line names each hold, its start ended by the spawn and its merge by the merge', j(heldEnd?.line.holds),
    j([{ ...startHold, from: minsOn(5), to: minsOn(45), minutes: 40 }, { ...mergeHold, from: minsOn(70), to: minsOn(130), minutes: 60 }]));
  t('DS-2074 AC2 and its report line names the longest', /; longest hold, on its repair's merge, 60m: the merge driver: #901 HELD: merges paused$/.test(heldEnd?.words ?? ''), true);
  const brief = [step(null, 5, { hold: startHold }), 5.1, 5.3].reduce((r, m) => step(r, m, { hold: { ...startHold, why: `at ${m}` } }));
  t('DS-2074 holds the same length to the minute name the first of them', /; longest hold, on its repair's start, [^:]+: the maintenance window/.test(decide({ recorded: brief, red: null, line: null, at: minsOn(5.5) }).find((a) => a.type === 'spell')?.words ?? ''), true);
  t('DS-2074 a spell with no hold and no pause has neither on its line', j([sp.line.holds, sp.line.pauses, sp.line.paused_minutes]), j([undefined, undefined, undefined].map((x) => x ?? null)));

  const secs = (m) => Date.parse(minsOn(m)) / 1000;
  t('DS-2074 AC3 the batch\'s own usage hold is the pause, unless new work moved off it and the repair has started',
    j([repairPause({ hold: { since: minsOn(-20), resets_at: secs(60) } }), repairPause({ hold: { since: null }, moved: true }), repairPause({ hold: {}, moved: true, waiting: true }), repairPause({ row: { usage_paused: { resets_at: secs(60) } } }), repairPause({})]),
    j([{ since: minsOn(-20), until: minsOn(60) }, null, { since: null, until: null }, { since: null, until: minsOn(60) }, null]));
  const p1 = step(null, 5, { pause: { since: minsOn(-20), until: minsOn(60) } });
  const p2 = step(p1, 65), p3 = step(p2, 100, { pause: { since: minsOn(90), until: minsOn(400) } });
  const pausedEnd = decide({ recorded: p3, red: null, line: null, at: minsOn(120), pause: { since: minsOn(90), until: minsOn(400) } }).find((a) => a.type === 'spell');
  t('DS-2074 AC3 a spell across two pauses records both, from no earlier than its start to the reset or the green, and their minutes',
    j([pausedEnd?.line.pauses, pausedEnd?.line.paused_minutes]), j([[{ from: SINCE, to: minsOn(60) }, { from: minsOn(90), to: minsOn(120) }], 90]));
  t('DS-2074 AC3 and says so in the report', /; 1\.5h of it at a usage limit$/.test(pausedEnd?.words ?? ''), true);
  // A line cut back to an earlier green keeps only the holds and pauses before it, and one with a hold is the fuller.
  const HD = scratch('base-red-spells-holds-'), bare = { ...heldEnd.line };
  delete bare.holds;
  recordSpell(HD, bare);
  t('DS-2074 of two batches\' lines with the same phases, the one naming the holds is kept', recordSpell(HD, heldEnd.line).kept, 'replaced');
  recordSpell(HD, { ...pausedEnd.line, detected: minsOn(100), green: minsOn(170) });
  t('DS-2074 a line cut back to the next spell\'s start cuts its holds there',
    j(readFileSync(`${HD}/base-red-spells.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((l) => l.detected === SINCE)?.holds?.map((h) => [h.step, h.to, h.minutes])),
    j([['start', minsOn(45), 40], ['merge', minsOn(100), 30]]));
  const many = Array.from({ length: 30 }, (_, k) => k).reduce((hs, k) => stampHolds(hs, { key: KEY, step: 'merge', why: `w${k}` }, minsOn(k * 2)), null);
  t('DS-2074 the record keeps a bounded number of holds, the open one among them', j([many.length, many.at(-1).why, many.at(-1).to]), j([20, 'w29', null]));

  // Twelve passes writing the one file at once start processes, so that case is in test_base_red.mjs (L2).
  t('AC4 a stale driver record keeps the batch\'s as it is', j(decide({ recorded: esc, red: null, known: false, line: null })), '[]');
  t('no red base and none recorded: nothing', j(decide({ red: null, line: null })), '[]');
  t('a dry run says the notice and records nothing', j([notices(decide({ dry: true })).length, batchWrites(decide({ dry: true }))]), j([1, []]));
  const r = withNoIo(() => decide());
  t('the decision starts no process and writes no file', j([r.threw, r.calls]), '[null,[]]');

  // DS-1126: a live repair gives the red base 3 hours before the person hears of it; with none, 60 minutes.
  const live = (fields) => decide({ liveRepair: true, ...fields });
  const recLive = recordOf(live());
  t('DS-1126 a red base with a live repair records a 180-minute deadline', recLive?.deadline, minsOn(180));
  const under = live({ recorded: recLive, at: minsOn(170) });
  t('DS-1126 AC1 red for under 3 hours with a live repair raises no person item', j(lines(under, 'report')), '[]');
  const over = live({ recorded: recLive, at: minsOn(185) });
  t('DS-1126 AC2 red for over 3 hours raises one item, naming its 180-minute deadline',
    j([lines(over, 'report').length, /red for 185 minutes, .* past its 180-minute deadline/.test(lines(over, 'report')[0] ?? ''), recordOf(over)?.escalated]), j([1, true, minsOn(185)]));
  t('DS-1126 AC2 and only one: a later pass says the same item again, not a second',
    j([lines(live({ recorded: recordOf(over), at: minsOn(190) }), 'report').length]), '[1]');
  t('DS-1126 with no live repair the 60-minute deadline stays', j([recordOf(decide())?.deadline, lines(decide({ recorded: rec, at: minsOn(75) }), 'report').length]), j([minsOn(60), 1]));
  const wentLive = live({ recorded: esc, at: minsOn(90) });
  t('DS-1126 AC1 a repair that goes live after the 60-minute escalation takes the item back until its 3 hours are up',
    j([lines(wentLive, 'report'), recordOf(wentLive)?.escalated ?? null, recordOf(wentLive)?.deadline]), j([[], null, minsOn(180)]));
  const died = decide({ recorded: recLive, at: minsOn(70), repairWait });
  t('DS-1126 a repair no longer live past 60 minutes is escalated at once, beside its RED BASE REPAIR line',
    j([lines(died, 'report').length, recordOf(died)?.deadline, recordOf(died)?.escalated]), j([2, minsOn(60), minsOn(70)]));
  // AC3: green drops the WAITING ON YOU lines (none is said) and the repair-cap ask a capped red put on needs-you.
  const green = decide({ recorded: esc, red: null, line: null, capAsks: [{ key: 'main-red-2', id: 7 }] });
  t('DS-1126 AC3 once main reads green the main item is dropped: no line, the record cleared, the cap ask taken off',
    j([lines(green, 'report'), batchWrites(green), green.filter((a) => a.type === 'drop-cap-ask')]), j([[], ['base_red=null'], [{ type: 'drop-cap-ask', key: 'main-red-2', id: 7 }]]));
  t('DS-1126 AC3 a cap ask is taken off even once the batch record has gone', j(decide({ red: null, line: null, capAsks: [{ key: 'k', id: 3 }] }).map((a) => a.type)), j(['drop-cap-ask']));
  t('DS-1126 AC3 a cap ask no row of the batch is marked with goes only where the batch recorded the red',
    j([decide({ recorded: esc, red: null, line: null, capAsks: [{ key: null, id: 4 }] }).filter((a) => a.type === 'drop-cap-ask'), decide({ red: null, line: null, capAsks: [{ key: null, id: 4 }] })]),
    j([[{ type: 'drop-cap-ask', key: null, id: 4 }], []]));
  t('DS-1126 AC3 the cap asks are taken off before the record is cleared, so a failed one can keep it',
    j(decide({ recorded: esc, red: null, line: null, capAsks: [{ key: 'k', id: 3 }] }).map((a) => a.type)), j(['drop-cap-ask', 'spell', 'set-batch']));
  t('DS-1126 AC3 a stale driver record, or a dry run, takes nothing off', j([decide({ recorded: esc, red: null, known: false, line: null, capAsks: [{ key: 'k', id: 3 }] }), decide({ recorded: esc, red: null, line: null, dry: true, capAsks: [{ key: 'k', id: 3 }] })]), '[[],[]]');
}

// The promotion PR's own required checks, as base-gate.mjs finish() counts them before it marks the PR
// ready: a draft red only on its review gate is not held in draft by it.
{
  const fx = JSON.parse(readFileSync(new URL('./fixtures/promotion-pr-draft-review-gate.json', import.meta.url), 'utf8'));
  const checks = normaliseRollup(fx.statusCheckRollup);
  const required = ['Lint, Type Check & Build', 'Unit tests', 'Verify script sign-off', 'E2E', '🔐 Review gate', '🏁 CI gate'];
  const { checks: stateChecks } = parseStateChecks(['🔐 Review gate: approval', '🏁 CI gate']);
  const red = (cs, draft) => baseGateRed(cs, { required, stateChecks, draft });
  t('AC1 a draft promotion PR red only on its review gates has no red required check, so it leaves draft', j(red(checks, fx.isDraft)), '[]');
  const lintRed = checks.map((c) => (c.name === 'Unit tests' ? { ...c, conclusion: 'failure' } : c));
  t('AC2 a draft with another required check red keeps it, and stays draft', j(red(lintRed, true)), j(['Unit tests']));
  t('AC3 out of draft, a red review gate counts as any red required check', j(red(checks, false)), j(['🔐 Review gate', '🏁 CI gate']));
  const verdictRed = (draft) => baseGateRed([{ name: 'desk-review verdict', status: 'completed', conclusion: 'failure' }], { required: ['desk-review verdict'], stateChecks, draft });
  t('the desk-review verdict job is a review gate too: set aside in draft', j(verdictRed(true)), '[]');
  t('the desk-review verdict job counts out of draft', j(verdictRed(false)), j(['desk-review verdict']));
  t('a red check §4 Required checks does not name is not the gate\'s to count', j(baseGateRed([{ name: 'preview', status: 'completed', conclusion: 'failure' }], { required: ['Unit tests'], stateChecks, draft: true })), '[]');
  t('a pending or skipped required check is not red', j(baseGateRed([{ name: 'Unit tests', status: 'in_progress', conclusion: null }, { name: 'E2E', status: 'completed', conclusion: 'skipped' }], { required: ['Unit tests', 'E2E'], stateChecks, draft: true })), '[]');
  // pass.mjs's check tries read the same PR through redChecks: every red check, its State checks aside.
  const preview = [...lintRed, { name: 'preview', status: 'completed', conclusion: 'failure' }];
  t('redChecks without `only` counts a red check §4 Required checks does not name, less those set aside', j(redChecks(preview, { lists: { required }, aside: new Set(stateChecks.map((x) => x.name)) })), j(['Unit tests', 'preview']));
  t('redChecks with `only` keeps those names alone', j(redChecks(preview, { lists: { required }, only: ['preview'] })), j(['preview']));
}

// DS-1367 AC6: a draft promotion PR whose required `tests` CI skipped leaves draft on the gate's own run and
// its base's push run, `base tests / tests`, passed on its head.
{
  const o = { required: ['tests'], baseChecks: ['base tests / tests'], draft: true };
  const skipped = { name: 'tests', status: 'completed', conclusion: 'skipped' };
  const base = (status, conclusion) => ({ name: 'base tests / tests', status, conclusion });
  const hold = (cs, x = {}) => j(baseChecksHold(cs, { ...o, ...x }));
  t('DS-1367 AC6 its base run passed: nothing holds it', hold([skipped, base('completed', 'success')]), j({ red: [], waiting: [] }));
  t('DS-1367 AC6 its base run failed: red', hold([skipped, base('completed', 'failure')]), j({ red: ['base tests / tests'], waiting: [] }));
  t('DS-1367 AC6 its base run still running: waited for', hold([skipped, base('in_progress', null)]), j({ red: [], waiting: ['base tests / tests'] }));
  t('DS-1367 AC6 no base run on its head: waited for', hold([skipped]), j({ red: [], waiting: ['base tests / tests'] }));
  t('DS-1367 AC6 a draft whose tests ran is held to them alone, as before', hold([{ ...skipped, conclusion: 'success' }]), j({ red: [], waiting: [] }));
  t('DS-1367 AC6 out of draft, nothing is asked', hold([skipped], { draft: false }), j({ red: [], waiting: [] }));
  t('DS-1367 AC6 §4 Base checks none asks nothing', hold([skipped], { baseChecks: [] }), j({ red: [], waiting: [] }));
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
