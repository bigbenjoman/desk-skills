// suite: lever cost (a ticket's lever cost, read from the usage ledger: each run once, by stage, unknown where a run is)
// layer: L1
// covers: desk/bin/levers-evaluate.mjs desk/bin/usage-ledger.mjs
// repoRows and evaluateDue over the checked-in ledger, queue and start records in fixtures/lever-cost, in a
// scratch HOME. Each fixture ticket is one case: LC-1 a worker, a resume, a review round and a fix try
// (beside an earlier admission's run, a later one's and another repo's); LC-2 one run read twice; LC-3 two
// resumed runs of one session; LC-4 a start with no line; LC-5 a run with no cost; LC-6 a resume its run's
// line ended before; LC-7 a ticket its queue says started, with no record and no line.
import { copyFileSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('lever-cost-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
const configRoot = join(T, 'config');
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: configRoot, DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const { evaluateDue, excludedWhy, repairSpend, repoRows } = await import('../desk/bin/levers-evaluate.mjs');
const { readCallLog, readUsageLog, runFacts, ticketRunCost } = await import('../desk/bin/usage-ledger.mjs');

const { journalMemo } = await import('../desk/bin/log-fingerprints.mjs');

const FIX = new URL('./fixtures/lever-cost/', import.meta.url).pathname;
const NOW = Date.parse('2026-12-02T08:00:00.000Z');
const SLUG = 'acme__cost';
const state = join(T, 'home', '.desk-autopilot', SLUG);
const queue = join(T, 'q', 'queue.json');
for (const d of [join(state, 'workers'), join(T, 'q')]) mkdirSync(d, { recursive: true });
copyFileSync(join(FIX, 'queue.json'), queue);
for (const l of readFileSync(join(FIX, 'starts.jsonl'), 'utf8').split('\n').filter(Boolean)) {
  writeFileSync(join(state, 'workers', `${JSON.parse(l).ticket}.runs.jsonl`), `${l}\n`, { flag: 'a' });
}

const entries = readUsageLog(join(FIX, 'usage.jsonl'));
// LC-1 is admitted again later, in another batch.
const again = { name: 'again', queue: join(T, 'q', 'batches', 'again', 'queue.json'), state: join(state, 'batches', 'again') };
mkdirSync(join(T, 'q', 'batches', 'again'), { recursive: true });
writeFileSync(again.queue, JSON.stringify({ version: 1, tickets: { 'LC-1': { key: 'LC-1', state: 'done', added_at: '2026-11-23T08:00:00.000Z', spawned_at: '2026-11-24T09:00:00.000Z', session_id: 's-x' } } }));
const batches = [{ name: null, queue, state }, again];
const gh = () => ({ status: 0, stdout: '[]' });
const rowsWith = (over = {}) => repoRows({ slug: SLUG, ghRepo: 'acme/cost', now: NOW, batches, gh, entries, ...over }).rows;
const rows = rowsWith();
const row = (key, rs = rows) => rs.find((r) => r.key === key);
const costOf = (r) => [r.cost, r.cost_complete, excludedWhy(r, 'wrappers', null)];

t('AC1 the cost is the sum of the worker, resume, review round and fix try runs', costOf(row('LC-1')), [7.75, true, null]);
t('AC1 it is listed by stage, in the order first reached', row('LC-1').cost_by_stage,
  [{ stage: '0', runs: 1, usd: 4.25 }, { stage: 'resume', runs: 1, usd: 1 }, { stage: '4b', runs: 1, usd: 2 }, { stage: 'task', runs: 1, usd: 0.5 }]);

// DS-1635 AC7: the 7-day window points each stage's runs saw used reach the row from its own ledger lines.
// LC-1's worker run read its window five times, 10% to 13%; its resume read it once, so is no figure.
const seven = (utilization) => ({ seven_day: { utilization, resetsAt: 1764900000 } });
const windowed = entries.map((l) => (l.run === 's-1a@2026-11-20T09:00:00.000Z' ? { ...l, windows: { start: seven(0.1), end: seven(0.13), readings: 5 } }
  : l.run === 's-1a@2026-11-20T12:00:00.000Z' ? { ...l, windows: { start: seven(0.13), end: seven(0.14), readings: 1 } } : l));
t('DS-1635 AC7 the row carries each stage\'s 7-day window points from its runs\' readings, null where a run has under two', row('LC-1', rowsWith({ entries: windowed })).points_by_stage,
  [{ stage: '0', runs: 1, points: 3 }, { stage: 'resume', runs: 1, points: null }, { stage: '4b', runs: 1, points: null }, { stage: 'task', runs: 1, points: null }]);
t('DS-1635 AC7 a ticket with a start that has no line has no quota reading, never the runs it has read as the whole', row('LC-4').points_by_stage, null);

t('AC1 a later admission of the ticket takes its own run, whose line names the same batch', costOf(rows.find((r) => r.key === 'LC-1' && r.batch === 'again')), [60, true, null]);
t('AC1 a batch moved to another name keeps the runs its lines recorded under the old one', rowsWith({ batches: [{ ...batches[0], name: 'moved' }, again] }).filter((r) => r.key === 'LC-1').map((r) => r.cost), [7.75, 60]);
// The later admission's batch, its queue entry dropped: its start record and line are left.
const dropped = { name: 'dropped', queue: join(T, 'q', 'batches', 'dropped', 'queue.json'), state: join(state, 'batches', 'dropped') };
for (const d of [join(T, 'q', 'batches', 'dropped'), join(dropped.state, 'workers')]) mkdirSync(d, { recursive: true });
writeFileSync(dropped.queue, JSON.stringify({ version: 1, tickets: {} }));
writeFileSync(join(dropped.state, 'workers', 'LC-1.runs.jsonl'), `${JSON.stringify({ at: '2026-11-24T09:00:00.020Z', ticket: 'LC-1', session: 's-x', stage: '0' })}\n`);
t('AC5 runs of a later admission since dropped make the cost unknown, never part of it', costOf(row('LC-1', rowsWith({ batches: [batches[0], dropped] }))), [null, false, 'cost_incomplete']);
// The same queue with LC-1's entry changed.
const queueWith = (name, over) => {
  const file = join(T, 'q', `${name}.json`);
  const q = JSON.parse(readFileSync(queue, 'utf8'));
  Object.assign(q.tickets['LC-1'], over);
  writeFileSync(file, JSON.stringify(q));
  return file;
};
const movedCost = (name, at) => costOf(row('LC-1', rowsWith({ batches: [{ ...batches[0], queue: queueWith(name, { moved_from: { batch: 'dropped', at } }) }, dropped] })));
t('AC1 the runs a ticket made in the batch it was moved from are its own', movedCost('moved', '2026-11-25T08:00:00.000Z'), [67.75, true, null]);
t('AC5 runs made there after the move, of a later admission since dropped, make the cost unknown', movedCost('moved-before', '2026-11-22T08:00:00.000Z'), [null, false, 'cost_incomplete']);
// LC-1's PR retargeted to batch `target`, where its fix try s-1c ran, its earlier runs made in batch
// `source`. Both batches' start records, and `source` discarded, with its records, its queue and its logs.
const startsOf = (key, keep) => readFileSync(join(FIX, 'starts.jsonl'), 'utf8').split('\n').filter((l) => l && JSON.parse(l).ticket === key && keep(JSON.parse(l))).map((l) => `${l}\n`).join('');
const batchOf = (name, starts, file) => {
  const dir = join(T, name);
  mkdirSync(join(dir, 'workers'), { recursive: true });
  writeFileSync(join(dir, 'workers', 'LC-1.runs.jsonl'), starts);
  return { name, state: dir, queue: file };
};
const retargeted = { moved_from: { batch: 'source', at: '2026-11-21T08:00:00.000Z' }, session_id: 's-1c' };
const target = batchOf('target', startsOf('LC-1', (s) => s.session === 's-1c'), queueWith('target', retargeted));
const source = batchOf('source', startsOf('LC-1', (s) => s.session !== 's-1c'), dropped.queue);
const ofLC1 = (...sessions) => entries.filter((l) => l.ticket === 'LC-1' && sessions.includes(l.session));
const retargetCost = (lines, ...bs) => costOf(row('LC-1', rowsWith({ entries: lines, batches: bs })));
t('AC1 a retargeted ticket\'s runs in both batches are its cost', retargetCost(ofLC1('s-1a', 's-1b', 's-1c'), target, source), [7.75, true, null]);
t('AC4 one whose first runs have no line is unknown, with its source batch kept or discarded', [retargetCost(ofLC1('s-1c'), target, source), retargetCost(ofLC1('s-1c'), target)], [[null, false, 'cost_incomplete'], [null, false, 'cost_incomplete']]);
const movedFirst = batchOf('moved-first', startsOf('LC-1', (s) => s.session === 's-1c'), queueWith('moved-first', { ...retargeted, spawned_at: '2026-11-21T08:59:48.000Z' }));
t('AC1 one moved before it first started keeps its known cost, its start recorded seconds after its spawn', retargetCost(ofLC1('s-1c'), movedFirst), [0.5, true, null]);
// LC-1's entry archived, and one batch that holds both its starts and a later admission's.
const same = { name: null, state: join(T, 'same') };
mkdirSync(join(same.state, 'workers'), { recursive: true });
const firstStarts = readFileSync(join(state, 'workers', 'LC-1.runs.jsonl'), 'utf8');
const laterStart = readFileSync(join(dropped.state, 'workers', 'LC-1.runs.jsonl'), 'utf8');
const archivedCost = (starts, archived_at) => {
  writeFileSync(join(same.state, 'workers', 'LC-1.runs.jsonl'), starts);
  return costOf(row('LC-1', rowsWith({ batches: [{ ...same, queue: queueWith('archived', { archived_at }) }] })));
};
t('AC1 an archived ticket\'s runs, all started before it was archived, are its cost', archivedCost(firstStarts + laterStart, '2026-11-25T08:00:00.000Z'), [67.75, true, null]);
t('AC5 a start after it was archived, of a later admission to the same batch since dropped, makes the cost unknown', archivedCost(firstStarts + laterStart, '2026-11-22T08:30:00.000Z'), [null, false, 'cost_incomplete']);
// The later admission's batch discarded: its start record is gone, its line is left.
t('AC5 a line of a later admission whose batch was discarded, started after the archive, makes the cost unknown', archivedCost(firstStarts, '2026-11-22T08:30:00.000Z'), [null, false, 'cost_incomplete']);
t('AC5 so does one that matches none of this admission\'s own starts, with nothing archived', archivedCost(firstStarts, null), [null, false, 'cost_incomplete']);
const withoutLater = entries.filter((l) => l.session !== 's-x');
t('AC1 the same archived ticket without that line keeps its known cost', costOf(row('LC-1', rowsWith({ entries: withoutLater, batches: [{ ...same, queue: queueWith('archived', { archived_at: '2026-11-22T08:30:00.000Z' }) }] }))), [7.75, true, null]);
const resumedLater = { ...entries.find((l) => l.session === 's-1c'), run: 's-1c@later', started_at: '2026-11-24T09:00:00.000Z', ended_at: '2026-11-24T10:00:00.000Z' };
t('AC5 a line started after the archive makes it unknown even under the entry\'s own session', costOf(row('LC-1', rowsWith({ entries: [...withoutLater, resumedLater], batches: [{ ...same, queue: queueWith('archived', { archived_at: '2026-11-22T08:30:00.000Z', session_id: 's-1c' }) }] }))), [null, false, 'cost_incomplete']);
t('the worker logs\' own sum stays beside it', [row('LC-1').log_cost, row('LC-1').log_cost_complete], [0, true]);

// The use cache's reading of a run: its session's tokens, with no dollars field.
const ledgerRun = entries.filter((l) => l.ticket === 'LC-2').at(-1);
const { usd: _usd, preflight_usd: _preflight, ...noDollars } = ledgerRun;
const useReading = { ...noDollars, tokens: { input: 1, output: 2, cache_read: 3, cache_write: 4 } };
t('AC2 one run written twice in the ledger is counted once, at its latest reading', [row('LC-2').cost, row('LC-2').cost_by_stage], [3, [{ stage: '0', runs: 1, usd: 3 }]]);
t('AC2 the use cache\'s reading of the same run, before or after the ledger\'s, adds nothing', [[...entries, useReading], [useReading, ...entries]].map((e) => costOf(row('LC-2', rowsWith({ entries: e })))), [[3, true, null], [3, true, null]]);

t('AC3 two resumed runs of one session are both counted', [row('LC-3').cost, row('LC-3').cost_by_stage], [8, [{ stage: '0', runs: 1, usd: 5 }, { stage: 'resume', runs: 2, usd: 3 }]]);

t('AC4 a start with no ledger line makes the cost unknown and leaves the row out', costOf(row('LC-4')), [null, false, 'cost_incomplete']);
t('AC4 so does a resume made after its run\'s line was written', costOf(row('LC-6')), [null, false, 'cost_incomplete']);
t('AC4 and a ticket whose queue says it started, with nothing else recorded', costOf(row('LC-7')), [null, false, 'cost_incomplete']);
t('AC4 and more runs in its worker logs than the ledger holds', [ticketRunCost([ledgerRun], { runs: 2 }).cost, ticketRunCost([ledgerRun], { runs: 1 }).cost], [null, 3]);

t('AC5 one run with no cost makes the ticket\'s cost unknown, not the rest\'s sum', costOf(row('LC-5')), [null, false, 'cost_incomplete']);
t('AC5 its stages show which one is unknown', row('LC-5').cost_by_stage, [{ stage: '0', runs: 1, usd: 4 }, { stage: '4b', runs: 1, usd: null }]);
const usdOf = (result) => runFacts(`${JSON.stringify({ type: 'result', session_id: 's', ...result })}\n`).usd;
t('AC5 a result event that names no cost is written to the ledger as unknown; a zero it names is kept', [usdOf({ subtype: 'codex_failed' }), usdOf({ total_cost_usd: 0 }), usdOf({ total_cost_usd: 2 })], [null, 0, 2]);

// A log's cost as its starts leave it: a start's line, and a result event with the session's running total.
const startLine = { type: 'desk_spawn', session: 's', at: '2026-11-20T09:00:00.000Z' };
const total = (n) => ({ type: 'result', session_id: 's', total_cost_usd: n });
const logUsd = (...events) => runFacts(events.map((e) => `${JSON.stringify(e)}\n`).join('')).usd;
t('AC5 a resume in the same log that left no result event makes the run\'s cost unknown, until one that does', [logUsd(startLine, total(2)), logUsd(startLine, total(2), startLine), logUsd(startLine, total(2), startLine, total(5))], [2, null, 5]);
// LC-2's run in its worker log, which the ledger's line (3 dollars, no preflight) is checked against. The
// evaluation can run before the pass that added to the log has written the line again.
const runStart = { type: 'desk_spawn', session: 's-2', at: '2026-11-20T09:00:00.000Z' };
const ranFor = (usd) => ({ type: 'result', session_id: 's-2', total_cost_usd: usd });
const refused = { type: 'desk_preflight', total_cost_usd: 0.25, num_turns: 1, at: '2026-11-21T09:00:00.000Z' };
mkdirSync(join(state, 'logs'), { recursive: true });
const loggedCost = (events, lines = entries) => {
  writeFileSync(join(state, 'logs', 'LC-2.log'), events.map((e) => `${JSON.stringify(e)}\n`).join(''));
  const got = costOf(row('LC-2', rowsWith({ entries: lines })));
  rmSync(join(state, 'logs', 'LC-2.log'));
  return got;
};
t('AC1 a run whose log still gives its line\'s dollars keeps its known cost', loggedCost([runStart, ranFor(3)]), [3, true, null]);
t('AC5 a preflight in an ended run\'s log that its line does not hold yet makes the cost unknown', loggedCost([runStart, ranFor(3), refused]), [null, false, 'cost_incomplete']);
t('AC1 once the line is written again the cost holds that preflight', loggedCost([runStart, ranFor(3), refused], [...entries, { ...ledgerRun, preflight_usd: 0.25 }]), [3.25, true, null]);
t('AC5 so do dollars a resume in the same log added since the line', loggedCost([runStart, ranFor(3), ranFor(4)]), [null, false, 'cost_incomplete']);
// DS-2093: what an evaluation read of the worker logs, kept in a journal as it reads them.
{
  const file = join(T, 'journal', 'reads.jsonl');
  const at = new Date('2026-11-21T10:00:00.000Z');
  const log = (key, session, usd) => {
    const path = join(state, 'logs', `${key}.log`);
    writeFileSync(path, [{ type: 'desk_spawn', session, at: '2026-11-20T09:00:00.000Z' }, { type: 'result', session_id: session, total_cost_usd: usd }].map((e) => `${JSON.stringify(e)}\n`).join(''));
    utimesSync(path, at, at);
  };
  // The dollars each log gave, and whether the ticket's cost stands on its line's 3 dollars (LC-2) or its log's.
  const read = (rs) => ['LC-2', 'LC-7'].map((k) => [row(k, rs).log_cost, row(k, rs).cost]);
  log('LC-2', 's-2', 3); log('LC-7', 's-7', 5);
  const plain = rowsWith();
  const cold = rowsWith({ memo: journalMemo(file) });
  t('DS-2093 AC6 rows read through a journal are those read without one', JSON.stringify(cold) === JSON.stringify(plain), true);
  // Other dollars at the same size and time: only reading a log again would show them.
  log('LC-2', 's-2', 8); log('LC-7', 's-7', 6);
  const warm = rowsWith({ memo: journalMemo(file) });
  t('DS-2093 AC4 a ticket already read is not read again, for its row or for its ledger check', [read(warm), JSON.stringify(warm) === JSON.stringify(plain)], [[[3, 3], [5, null]], true]);
  // A run stopped while it wrote LC-7's row.
  const kept = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  writeFileSync(file, `${kept.filter((l) => !l.includes('LC-7')).join('\n')}\n${kept.find((l) => l.includes('LC-7')).slice(0, 80)}`);
  t('DS-2093 AC4 a run stopped part way reads only what it had not finished reading', read(rowsWith({ memo: journalMemo(file) })), [[3, 3], [6, null]]);
  t('DS-2093 AC4 and what it then read is kept', readFileSync(file, 'utf8').split('\n').filter(Boolean).every((l) => JSON.parse(l).id), true);
  writeFileSync(join(state, 'logs', 'LC-2.log'), readFileSync(join(state, 'logs', 'LC-2.log'), 'utf8'));
  t('DS-2093 a log written to since is read again', read(rowsWith({ memo: journalMemo(file) })), [[8, null], [6, null]]);
  for (const k of ['LC-2', 'LC-7']) rmSync(join(state, 'logs', `${k}.log`));
}
t('AC5 a run\'s latest line stands, so one written again as unknown is unknown', ticketRunCost([ledgerRun, { ...ledgerRun, usd: null }]).cost, null);
t('AC5 a Codex run\'s zero, written before its missing cost was read as unknown, is unknown', [ticketRunCost([{ ...ledgerRun, runner: 'codex', usd: 0 }]).cost, ticketRunCost([{ ...ledgerRun, runner: 'claude', usd: 0 }]).cost], [null, 0]);

// The calls about a ticket and its shadow seats, from fixtures/lever-cost/calls.jsonl.
const calls = readCallLog(join(FIX, 'calls.jsonl'));
const called = rowsWith({ calls });
const before = new Map(rows.map((r) => [`${r.key}|${r.batch}`, r.cost]));
const added = called.filter((r) => r.cost !== before.get(`${r.key}|${r.batch}`)).map((r) => [r.key, r.batch, r.cost - before.get(`${r.key}|${r.batch}`)]);
t('DS-1623 AC4 each tagged call is in its own ticket\'s cost once, the triage before a later admission in that one\'s, and in no other', added,
  [['LC-1', null, 0.875], ['LC-3', null, 0.5], ['LC-1', 'again', 1]]);
t('DS-1623 AC4 the calls show by caller, and a shadow seat\'s dollars move out of its session\'s stage', called.find((r) => r.key === 'LC-1' && r.batch === null).cost_by_stage,
  [{ stage: '0', runs: 1, usd: 4.25 }, { stage: 'resume', runs: 1, usd: 1 }, { stage: '4b', runs: 1, usd: 1.25 }, { stage: 'shadow', runs: 1, usd: 0.75 }, { stage: 'task', runs: 1, usd: 0.5 },
    { stage: 'triage', runs: 1, usd: 0.5 }, { stage: 'decider', runs: 1, usd: 0.25 }, { stage: 'follow-steps', runs: 1, usd: 0.125 }]);
const arm = (a) => called.filter((r) => r.pin?.arms?.wrappers === a).map((r) => r.cost).filter((c) => c != null);
t('DS-1623 AC4 each arm holds its own tickets\' calls alone', [arm('on'), arm('off')], [[8.625, 3], [8.5]]);
// What LC-2 costs with one more call, made in the admission of `admitted_at` (its own is 20 Nov's), its entry
// changed by `over`, with `bs` more batches: 3 where the call is in no cost of LC-2's, 5 where it is.
const ownAdmission = '2026-11-20T08:00:00.000Z';
const dropped19 = '2026-11-19T08:00:00.000Z';
const oneCall = (admitted_at, { over = {}, bs = [], ...call } = {}) => {
  const file = join(T, 'q', 'one-call.json');
  const q = JSON.parse(readFileSync(queue, 'utf8'));
  Object.assign(q.tickets['LC-2'], over);
  writeFileSync(file, JSON.stringify(q));
  return row('LC-2', rowsWith({ batches: [{ ...batches[0], queue: file }, ...bs], calls: [{ ...calls[0], ticket: 'LC-2', caller: 'decider', usd: 2, at: '2026-11-21T08:00:00.000Z', admitted_at, ...call }] })).cost;
};
t('AC4 a call made in an admission since dropped, before or after this one, is in no ticket\'s cost', [ownAdmission, dropped19, '2026-11-20T20:00:00.000Z'].map((a) => oneCall(a)), [5, 3, 3]);
const moved = { moved_from: { batch: 'b', at: ownAdmission, admitted: ['2026-11-18T08:00:00.000Z', '2026-11-19T12:00:00.000Z'] } };
t('AC4 one made before its ticket was moved, once or twice, is the moved ticket\'s, and one of an admission dropped before that is not', ['2026-11-18T08:00:00.000Z', '2026-11-19T12:00:00.000Z', dropped19].map((a) => oneCall(a, { over: moved })), [5, 5, 3]);
const movedRow = (over) => { oneCall(null, { over }); return row('LC-2', rowsWith({ batches: [{ ...batches[0], queue: join(T, 'q', 'one-call.json') }] })); };
t('DS-2031 AC3 a moved ticket\'s row says when it was first admitted, and one never moved does not', [movedRow(moved), movedRow({})].map((r) => [r.admitted_at, r.first_admitted_at]), [[ownAdmission, '2026-11-18T08:00:00.000Z'], [ownAdmission, undefined]]);
// An admission from before the evidence window, in a batch of its own.
const old = { name: 'old', queue: join(T, 'q', 'old.json'), state: join(T, 'old') };
writeFileSync(old.queue, JSON.stringify({ version: 1, tickets: { 'LC-2': { key: 'LC-2', state: 'done', added_at: '2026-01-05T08:00:00.000Z' } } }));
t('AC4 a triage that led to an admission older than the evidence window is not a later one\'s', ['2026-01-04T08:00:00.000Z', '2026-01-06T08:00:00.000Z'].map((at) => oneCall(null, { caller: 'triage', at, bs: [old] })), [3, 5]);
// LC-2 archived and admitted again in one batch, twice: the archive holds the second admission and when the first was.
writeFileSync(join(T, 'q', 'one-call.archive.json'), JSON.stringify({ tickets: { 'LC-2': { key: 'LC-2', state: 'done', added_at: '2026-11-18T08:00:00.000Z', earlier_added_at: ['2026-11-16T08:00:00.000Z', '2026-11-17T08:00:00.000Z'] } } }));
t('AC4 a triage that led to an admission since archived is not the next one\'s, however many came between', ['15', '16', '17', '19'].map((d) => oneCall(null, { caller: 'triage', at: `2026-11-${d}T12:00:00.000Z` })), [3, 3, 3, 5]);
rmSync(join(T, 'q', 'one-call.archive.json'));
const unknownCall = { ...calls[0], ticket: 'LC-2', usd: null };
t('DS-1623 a call about a ticket whose cost is not known makes the ticket\'s unknown', costOf(row('LC-2', rowsWith({ calls: [unknownCall] }))), [null, false, 'cost_incomplete']);
const unread = calls.find((c) => c.stage === 'shadow');
t('DS-1623 a shadow seat whose cost is not known stays in its session\'s, which is whole', costOf(row('LC-1', rowsWith({ calls: [{ ...unread, usd: null }] }))), [7.75, true, null]);

// AC6: the evaluation's printed lines.
mkdirSync(join(configRoot, 'repos', SLUG), { recursive: true });
writeFileSync(join(configRoot, 'repos', SLUG, 'config.md'), '## 0. Repo\n| Field | Value |\n|---|---|\n| GitHub repo | `acme/cost` |\n| Default branch | `main` |\n\n## 3b. Cost and autonomy\n| Field | Recommended | Your setting |\n|---|---|---|\n| Phase 0 levers | `none` | `auto` |\n');
const ran = evaluateDue({ now: NOW, configRoot, tz: 'UTC', rowsFor: () => ({ rows, batches }), calls });
const printed = ran.detail.filter((l) => l.includes('; tickets with '));
t('AC6 a lever\'s printed line shows each arm\'s share of tickets with a complete cost', printed.filter((l) => l.startsWith('  wrappers ')).map((l) => l.split('; tickets with ')[1].split('; merged within ')[0]), ['a complete cost: off 25% (1 of 4), on 67% (2 of 3)']);
t('AC6 a lever with no tickets prints no line of its own', printed.length, 1);
t('DS-1623 AC6 the run prints the last 24 hours\' dollars of calls about no one ticket, this repo\'s alone, one with no cost counted', ran.detail.filter((l) => l.includes('unattributed')),
  ['  unattributed control-plane spend, in no arm, over the last 24 hours: $0.60 over 3 call(s) (cost $0.60), 1 with no cost recorded']);
t('a red base\'s repair with an unknown cost still has its worker logs\' part in what the repairs cost',
  repairSpend([{ base_red_repair: true, cost: null, cost_complete: false, log_cost: 1.25 }, { base_red_repair: true, cost: 2, cost_complete: true, log_cost: 1 }]), { tickets: 2, usd: 3.25, unknown: 1 });

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
