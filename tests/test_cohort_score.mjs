// suite: cohort score (a week's admitted tickets: what they cost within 14 days of admission over their unique merges to main)
// layer: L2
// covers: desk/bin/cohort-score.mjs desk/bin/usage-week.mjs tests/fixtures/cohort-score/*.jsonl
// The checked-in cohort is the week 2026-11-01 to 2026-11-07 in one repo (tests/fixtures/cohort-score: its
// ticket ledger's events, its usage ledger lines, and the same sessions' requests as usage-week.mjs readSpend
// gives them). T-1 merged; T-2 parked; T-3 merged on day 15, with one run before its horizon ended and one
// after; T-4 was admitted twice and its PR's merge recorded twice; T-5 failed. T-0, admitted the week
// before, merged in the week and is in no figure but the week's merges. Session i-2 is on no ledger line.
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const T = scratch('desk-cohort-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_|CLAUDE_|CODEX_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'desk'), DESK_CONFIG_ROOT: join(T, 'cfg') });
mkdirSync(join(T, 'home'), { recursive: true });

const C = await import('../desk/bin/cohort-score.mjs');
const W = await import('../desk/bin/usage-week.mjs');
const { append, ledgerPaths, noteMissed, read: readLedger } = await import('../desk/bin/ticket-ledger.mjs');
const { attachArchive } = await import('../desk/bin/queue-store.mjs');
const { queueEvents } = await import('../desk/bin/queue-ledger.mjs');
const { shippedElsewhere } = await import('../desk/bin/batch-state.mjs');
const FIX = fileURLToPath(new URL('./fixtures/cohort-score', import.meta.url));
const rowsIn = (f) => readFileSync(join(FIX, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const EVENTS = rowsIn('events.jsonl');
const LINES = rowsIn('usage.jsonl');
const REQUESTS = rowsIn('requests.jsonl');

let fails = 0;
const j = JSON.stringify;
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const REPO = 'o__acme';
const [week] = C.cohortWeeks('2026-11-03', '2026-11-03');
const MATURE = Date.parse('2026-11-22T00:00:00Z');
const SIZES = { 'T-1': 'S', 'T-2': 'S', 'T-3': 'M' };
const NO_USAGE = { subs: [], snapshots: [], billing: { rows: [] } };
// The fixture cohort scored, with its events, lines or requests edited.
// `view(pr)` is GitHub's PR, as ghPr gives it: by default, none can be read.
function score({ events = EVENTS, lines = LINES, requests = REQUESTS, now = MATURE, batches = [{ name: null, q: { tickets: {} } }], rows = {}, gone = [], lost = -Infinity, usage = NO_USAGE, view = () => null } = {}) {
  const spend = requests.map((q) => ({ ...q, at: Date.parse(q.at) }));
  const coverage = new Map(C.cohortWeeks('2026-11-01', '2026-11-20').map((w) => [w.days[0], W.weekReport({ lines, spend, week: w })]));
  const records = C.readRecords(events, { batches, ghRepo: 'o/acme', home: 'main', view });
  const c = C.cohortOf({ repo: REPO, week, ...records, lost, lines, coverage, now, rowsOf: (as) => [...new Set(as.map((a) => a.key))].filter((key) => !gone.includes(key)).map((key) => ({ key, size: SIZES[key] ?? null, acceptance: rows[key]?.merged_at ? 'accepted' : 'not_accepted', ...rows[key] })) });
  return { c, text: C.scoreText([{ week, cohorts: [c], usage: C.quotaAndCash(week, usage) }]) };
}
const without = (f) => (xs) => xs.filter((x) => !f(x));
const put = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const lineOf = (text, start) => text.split('\n').find((l) => l.trim().startsWith(start))?.trim() ?? null;

t('a cohort week is Sunday to Saturday', [week.days[0], week.days.at(-1)], ['2026-11-01', '2026-11-07']);
t('2026-11-01 to 2026-11-28 is four cohorts', C.cohortWeeks('2026-11-01', '2026-11-28').map((w) => w.days[0]), ['2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22']);

// ---- AC1 to AC4: the score ---------------------------------------------------------------------------
const ok = score();
t('AC1 spend within 14 days of each admission, its unique merges to main, and one over the other', [ok.c.status, ok.c.tickets, ok.c.spend, ok.c.merges, ok.c.ratio], ['mature', 5, 12, 2, 6]);
t('AC1 it is printed per repo', lineOf(ok.text, REPO), 'o__acme: $6.00 per merge to main: $12.00 spent over 2 unique merges');
const only = (key) => score({ events: EVENTS.filter((e) => e.key === key || e.key === 'T-0') }).c;
t('every caller\'s lines naming the ticket count', only('T-1').spend, 4);
t('AC2 a parked and a failed ticket\'s spend counts, with no merge', ['T-2', 'T-5'].map((k) => [only(k).spend, only(k).merges]), [[3, 0], [0.5, 0]]);
t('AC3 a day-15 merge is not counted, and spend to day 14 is', [only('T-3').spend, only('T-3').merges], [2, 0]);
t('AC4 both admissions\' spend counts, and the merge once', [only('T-4').tickets, only('T-4').spend, only('T-4').merges], [1, 2.5, 1]);
const once = score({ events: EVENTS.filter((e) => (e.key === 'T-4' || e.key === 'T-0') && e.id !== 'e12') }).c;
t('AC4 without the second admission, the run in its horizon alone is left out', once.spend, 1);

// ---- AC5: no merge -------------------------------------------------------------------------------------
const none = score({ events: without((e) => e.type === 'merged' || e.type === 'legacy_set')(EVENTS) });
t('AC5 spend, zero merges and no ratio', [none.c.spend, none.c.merges, none.c.ratio], [12, 0, null]);
t('AC5 printed so', lineOf(none.text, REPO), 'o__acme: no ratio: $12.00 spent, 0 merges to main');

// ---- AC6: coverage ---------------------------------------------------------------------------------------
const gone = (session) => score({ requests: without((q) => q.session === session)(REQUESTS) });
t('AC6 a day in the cohort\'s own week with no transcript', [gone('w-5').c.status, gone('w-5').c.ratio ?? null], ['incomplete', null]);
t('AC6 a day late in a horizon too, whichever ticket\'s session it was', gone('w-0').c.status, 'incomplete');
t('AC6 printed incomplete with no figure, naming the day and the check', gone('w-0').text.split('\n').slice(3),
  ['  o__acme: INCOMPLETE, no figure: 1 day(s) of its tickets\' horizons failed the coverage check (2026-11-10); usage-ledger.mjs reconcile --week 2026-11-14 says why']);
const late = { ...REQUESTS[0], session: 'x-1', caller: 'decider', at: '2026-11-21T09:00:00.000Z' };
t('AC6 a failed day after every horizon leaves the score standing', score({ requests: [...REQUESTS, late] }).c.ratio, 6);
t('AC6 a failed day before the first admission does too, with that week\'s unattributed spend unknown',
  ((s) => [s.c.ratio, s.c.unattributed])(score({ requests: [...REQUESTS, { ...late, at: '2026-11-01T09:00:00.000Z' }] })), [6, null]);
t('AC6 a week nothing was recorded in fails every day', score({ lines: without((l) => l.session === 'w-0')(LINES), requests: without((q) => q.session === 'w-0')(REQUESTS) }).c.status, 'incomplete');
t('a ticket ledger that starts after the week does, or none, is incomplete', [score({ events: EVENTS.slice(1) }).c, score({ events: [] }).c].map((c) => [c.status, c.why]),
  [['incomplete', 'the repo\'s ticket ledger starts 2026-11-02, after the week does'], ['incomplete', 'the repo has no ticket ledger, so its admissions are not recorded']]);
// The fixture's ledger as ticket-ledger.mjs append writes it, with T-1's merge cut off mid-write; with `rotate`,
// its events moved to an archive since.
const cutLog = (rotate) => {
  const dir = join(T, `cut-${rotate}`);
  const put = (e, snapshotEvery) => append(dir, [e], { by: e.by, ...(snapshotEvery ? { snapshotEvery } : {}) });
  for (const e of EVENTS.slice(0, 7)) put(e);
  appendFileSync(ledgerPaths(dir).events, j(EVENTS[7]).slice(0, 60));
  EVENTS.slice(8).forEach((e, i, rest) => put(e, rotate && i === rest.length - 1 ? 2 : null));
  return { log: readLedger(dir), live: readFileSync(ledgerPaths(dir).events, 'utf8') };
};
const CUT = ['incomplete', 'the repo\'s ticket ledger lost a record by 2026-11-05, so an admission or a merge may be missing'];
for (const rotate of [false, true]) {
  const { log, live } = cutLog(rotate);
  const s = score({ events: log.events, lost: C.lostBy(log) }).c;
  t(`a merge's ledger line cut off is incomplete, never a score without it${rotate ? ', its events archived since too' : ''}`, [live === '', log.events.length, s.status, s.why], [rotate, 13, ...CUT]);
}
t('a record lost before the week leaves the score standing; one lost after its last horizon may be its merge, recorded late', [week.from - 1, MATURE + 1, Infinity].map((lost) => score({ lost }).c).map((c) => c.ratio ?? c.status), [6, 'incomplete', 'incomplete']);
t('a gap in the ledger\'s numbers is a lost record too, dated by the next event that is no merge', [C.lostBy({ events: EVENTS.filter((e) => e.seq !== 7), torn: [], gaps: [{ after: 6, next: 8 }], missed: [] }), C.lostBy({ events: EVENTS, torn: [], gaps: [], missed: [] })], [Date.parse('2026-11-05T09:00:00.000Z') + C.WRITE_LAG_MS, -Infinity]);
// A record lost on the week's first day, then event `type` dated the day before it, then an event of Monday's.
const lostAt = (type, before = '2026-10-31T12:00:00Z') => C.lostBy({ torn: [], gaps: [{ after: 1, next: 3 }], missed: [],
  events: [{ seq: 1, type: 'stuck', at: before }, { seq: 3, type, at: '2026-10-31T23:50:00Z' }, { seq: 4, type: 'admitted', at: '2026-11-02T09:00:00Z' }] });
for (const type of ['merged', 'automerge_armed', 'automerge_disarmed', 'ask_answered', 'ask_presented']) {
  t(`a record lost in the week with a backdated ${type} after it leaves the week incomplete`, [lostAt(type), score({ lost: lostAt(type) }).c.status], [Date.parse('2026-11-02T09:01:00Z'), 'incomplete']);
}
t('a loss is never dated before an event written ahead of it', lostAt('admitted', '2026-11-01T08:00:00Z'), Date.parse('2026-11-01T08:00:00Z'));
t('nor before the day ends where the next event waited on the ledger lock over midnight', C.lostBy({ torn: [], gaps: [{ after: 0, next: 2 }], missed: [], events: [{ seq: 2, type: 'admitted', at: '2026-10-31T23:59:59Z' }] }) >= week.from, true);
// An append that failed outright takes no number, so the ledger is whole without it: the writer's note of it, or
// the queue, which was written first, is what shows it.
{
  const dir = join(T, 'failed');
  append(dir, EVENTS, { by: 'queue' });
  const before = C.lostBy(readLedger(dir));
  noteMissed(dir, { batch: 'standing', why: 'the ledger is locked' });
  const log = readLedger(dir);
  const lost = C.lostBy(log);
  t('a failed append its writer noted is a lost record, in a ledger with no gap or torn line', [before === -Infinity, log.gaps.length, log.torn.length, Math.abs(Date.now() - lost) < 60_000, score({ events: log.events, lost }).c.status], [true, 0, 0, true, 'incomplete']);
  appendFileSync(ledgerPaths(dir).missed, '{"at":"2026-1');
  t('a note cut off is a loss at no known time', C.lostBy(readLedger(dir)) === Infinity, true);
}
// The fixture's ledger, numbered as it would be had the events named never been appended.
const unsaid = (...lost) => EVENTS.filter((e) => !lost.includes(e.id)).map((e, i) => ({ ...e, seq: i + 1 }));
const inQueue = (tickets, more = {}) => [{ name: null, q: { tickets, ...more } }];
const mergedAs = (pr, at, more = {}) => ({ merge: { by: 'd', pr, head_sha: 'bbbbbbb', base: 'main', at }, merged_at: at, ...more });
const T1 = { added_at: '2026-11-02T08:59:59.900Z', ...mergedAs(11, '2026-11-04T09:00:00.000Z') };
const against = (events, batches) => ((c) => c.why ?? c.ratio)(score({ events, batches }).c);
const lacks = (what, key) => `the repo's ticket ledger lacks 1 ${what} its queues hold (${key})`;
t('a queue and a ledger that agree leave the score standing', against(EVENTS, inQueue({ 'T-1': T1 })), 6);
t('a merge the queue holds and an unbroken ledger does not is incomplete, never a score without it', against(unsaid('e8'), inQueue({ 'T-1': T1 })), lacks('merge', 'T-1'));
t('so is an admission', against(unsaid('e3', 'e6'), inQueue({ 'T-1': T1, 'T-2': { added_at: '2026-11-02T09:00:00.000Z' } })), lacks('admission', 'T-2'));
t('and the second or the first admission of a ticket the ledger has admitted once', [['e12', {}], ['e4', { first_added_at: '2026-11-02T10:00:00.000Z' }]].map(([id, row]) => against(unsaid(id), inQueue({ 'T-4': { added_at: '2026-11-06T10:00:00.000Z', ...row } }))), [lacks('admission', 'T-4'), lacks('admission', 'T-4')]);
t('and the middle one of three, which only the row\'s earlier admissions keep', against(unsaid('e12'), inQueue({ 'T-4': { added_at: '2026-11-10T10:00:00.000Z', first_added_at: '2026-11-02T10:00:00.000Z', earlier_added_at: ['2026-11-06T10:00:00.000Z'] } })), lacks('admission', 'T-4'));
t('a first merge is missed though a later one was recorded', against(unsaid('e10'), inQueue({ 'T-4': mergedAs(14, '2026-11-06T11:00:00.000Z', { merged_at: '2026-11-05T10:00:00.000Z' }) })), lacks('merge', 'T-4'));
put(join(T, 'arch', 'queue.archive.json'), j({ tickets: { 'T-1': T1 } }));
t('an archived row is read, beside the live one of a ticket admitted again too', [{}, { 'T-1': { added_at: '2026-12-01T00:00:00.000Z' } }].map((live) => against(unsaid('e8'), [{ name: null, q: attachArchive({ tickets: live }, join(T, 'arch', 'queue.json')) }])), [lacks('merge', 'T-1'), lacks('merge', 'T-1')]);
t('a merge from before the ledger, past the horizon, or of another ticket\'s PR is none of the week\'s', [mergedAs(12, '2026-10-29T00:00:00.000Z'), mergedAs(12, '2026-11-19T00:00:00.000Z'), { merged_at: '2026-11-05T00:00:00.000Z', done_by: { pr: 11 } }].map((row) => against(EVENTS, inQueue({ 'T-2': row }))), [6, 6, 6]);
t('nor is one into a batch\'s base until its promotion merges', [undefined, { pr: 50, merged_at: '2026-11-06T00:00:00Z' }].map((promotion) => against(EVENTS, inQueue({ 'T-2': { merge: { pr: 12, base: 'feat/e', at: '2026-11-04T00:00:00.000Z' } } }, { base: 'feat/e', promotion }))), [6, lacks('merge', 'T-2')]);
// The events each queue write of `writes` ([batch, time, the rows before, the rows after]) appends, among the
// fixture's by time, less those named in `lost`.
const wrote = (writes, ...lost) => [...EVENTS.filter((e) => !lost.includes(e.id)), ...writes.flatMap(([batch, when, before, after]) => queueEvents({ tickets: before }, { tickets: after }, { batch, at: when }))]
  .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).map((e, i) => ({ ...e, seq: i + 1 }));
{
  // Ticket `key` moved from the standing batch into E-1 at `when`, as queue.mjs transfer writes its row there.
  const move = (key, when, row = {}) => {
    const after = { [key]: { key, state: 'triaged', result: null, added_at: when, moved_from: { batch: null, base: 'main', at: when }, ...row } };
    return { write: ['E-1', new Date(Date.parse(when) + 5000).toISOString(), {}, after], batches: [{ name: 'E-1', q: { tickets: after } }] };
  };
  const scored = (m, ...lost) => against(wrote([m.write], ...lost), m.batches);
  const alone = move('T-2', '2026-11-04T09:00:00.000Z');
  const nextWeek = move('T-2', '2026-11-10T09:00:00.000Z');
  const withPr = move('T-2', '2026-11-04T09:00:00.000Z', { state: 'done', result: { pr: 12 }, added_at: '2026-11-02T08:59:59.900Z' });
  t('a ticket moved without its PR, in its week or after it, or with its PR, is no lost admission', [alone, nextWeek, withPr].map((m) => scored(m)), [6, 6, 6]);
  put(join(T, 'moved', 'queue.archive.json'), j(alone.batches[0].q));
  t('nor is its row once archived', against(wrote([alone.write]), [{ name: 'E-1', q: attachArchive({ tickets: {} }, join(T, 'moved', 'queue.json')) }]), 6);
  t('but one whose admission was lost before the move is, whichever week the move was in', [alone, nextWeek, withPr].map((m) => scored(m, 'e3', 'e6')), Array(3).fill(lacks('admission', 'T-2')));
  t('so is a second admission lost before a move with its PR', scored(move('T-4', '2026-11-06T15:00:00.000Z', { state: 'done', result: { pr: 14 }, added_at: '2026-11-06T10:00:00.000Z' }), 'e12'), lacks('admission', 'T-4'));
  const dropped = ['standing', '2026-11-03T12:00:00.000Z', { 'T-2': { key: 'T-2', state: 'triaged' } }, {}];
  t('and one lost after the ticket was dropped from the batch it was first admitted to', against(wrote([dropped, alone.write]), alone.batches), lacks('admission', 'T-2'));
  t('a ticket from before the ledger, moved out of a batch the ledger had not seen, lost none', against(wrote([['E-1', alone.write[1], {}, { 'T-2': { ...alone.batches[0].q.tickets['T-2'], moved_from: { batch: 'E-0', base: 'main', at: alone.write[1] } } }]], 'e3', 'e6'), alone.batches), 4.5);
}
{
  // T-2's merge recorded with no PR, then each later row of `rows` ([time, row, PR]), on a ticket that held `row`
  // before. A row's `at` is the time its merge is given, else the time it is typed, and `by` records it whole, as
  // the merge driver does. `gh` is each PR as GitHub has it, by number: { at, base } where it merged, {} where it
  // did not, and unread where it is not there. A row given PR null records another merge with none. With
  // `archived`, the ticket's last row is in the archive alone; `first` is when the first merge is typed. Gives the
  // week's merges, or 'unnamed' or the reason where it gets no figure.
  const FIRST = '2026-11-04T09:00:00.000Z';
  const asked = [];
  const outcome = (gh, row, rows, { archived = false, dropped = false, first = FIRST } = {}) => {
    const merge = (pr, when, by = null, base = by && 'main') => ({ merge: { by, pr, head_sha: by && 'bbbbbbb', base, at: when } });
    const steps = [[first, { ...row, ...merge(null, first), merged_at: first }]];
    for (const [when, { by, base, at, ...more }, pr] of rows) steps.push([when, { ...steps.at(-1)[1], ...more, ...(pr !== undefined ? merge(pr, at ?? when, by, base) : {}) }]);
    const held = { key: 'T-2', state: 'parked' };
    const writes = [['2026-11-03T12:00:00.000Z', row], ...steps].map(([when, r], i, all) => ['standing', when, { 'T-2': i ? all[i - 1][1] : held }, { 'T-2': r }]);
    const last = { 'T-2': steps.at(-1)[1] };
    const file = join(T, `noted-${asked.length}`, 'queue.json');
    if (archived) put(join(dirname(file), 'queue.archive.json'), j({ tickets: last }));
    const view = (pr) => { asked.push(pr); const v = gh[pr]; return v ? { state: v.at ? 'MERGED' : 'CLOSED', mergedAt: v.at ?? null, baseRefName: v.base ?? 'main' } : null; };
    const batches = archived ? [{ name: null, q: attachArchive({ tickets: {} }, file) }] : inQueue(dropped ? {} : last);
    const { c } = score({ events: wrote(writes), batches, view });
    return c;
  };
  const merges = (c) => c.merges ?? (/recorded with no PR/.test(c.why) ? 'unnamed' : c.why);
  const noted = (gh, row, ...rows) => merges(outcome(gh, row, rows));
  const DONE = { key: 'T-2', state: 'done', result: { pr: 12 } };
  const NO_PR = { key: 'T-2', state: 'done', result: null };
  const LATER = '2026-11-05T09:00:00.000Z';
  const LAST = '2026-11-06T09:00:00.000Z';
  const PAST = '2026-11-20T09:00:00.000Z';
  const driver = { by: 'merge-driver' };
  const both = (gh, ...rows) => [DONE, NO_PR].map((row) => noted(gh, row, ...rows));
  const AT12 = { 12: { at: FIRST } };
  // A later record of the merge at the time typed, naming PR 12 and its base.
  const named = [LAST, { at: FIRST, base: 'main' }, 12];
  t('a merge recorded with no PR counts once GitHub shows its ticket\'s PR merged by then; none named, or GitHub unread, leaves no figure', [both(AT12), both({}, named)], [[3, 'unnamed'], ['unnamed', 'unnamed']]);
  t('the reason says which PR GitHub could not give, or that none of the ticket\'s matches it, and no command', [outcome({}, DONE, []).why, outcome({}, NO_PR, []).why],
    [`1 merge recorded with no PR may be one already counted or not (T-2 at ${FIRST}: PR #12 could not be read from GitHub)`, `1 merge recorded with no PR may be one already counted or not (T-2 at ${FIRST}: GitHub shows no PR of the ticket's merged by then to match it)`]);
  t('GitHub showing its PR merged by then counts it once, named again or not, by hand or whole', [both(AT12, named), both(AT12, [LAST, { ...driver, at: FIRST }, 12]), both(AT12, [LATER, driver, 12])], [[3, 3], [3, 3], [3, 3]]);
  t('a PR GitHub shows merged after the merge was recorded, or not at all, does not match it', [both({ 12: { at: LATER } }, named), both({ 12: {} }, named)], [['unnamed', 'unnamed'], ['unnamed', 'unnamed']]);
  t('another PR\'s merge counts beside it, which matches no merge made before it', both({ ...AT12, 15: { at: LATER } }, [LATER, driver, 15]), [4, 'unnamed']);
  t('two merges with no PR need two PRs merged by then', [noted(AT12, DONE, [LAST, {}, null], named), noted({ ...AT12, 15: { at: LATER } }, DONE, [LAST, {}, null], [LAST, driver, 15], named)], ['unnamed', 4]);
  t('one GitHub shows merged after the horizon is not the week\'s', both({ ...AT12, 15: { at: PAST } }, named, [PAST, driver, 15]), [3, 3]);
  // PR 12 merged on day 13 of T-2's horizon, its merge typed on day 15 with no PR, then named at that time.
  // GitHub's time stands, not the one typed.
  const DAY13 = '2026-11-14T09:00:00.000Z', DAY15 = '2026-11-16T12:00:00.000Z';
  const typedLate = (gh) => merges(outcome(gh, DONE, [[DAY15, { base: 'main' }, 12]], { first: DAY15 }));
  t('a merge typed late counts at GitHub\'s merge time, in the horizon or out of it', [typedLate({ 12: { at: DAY13 } }), typedLate({ 12: { at: DAY15 } }), typedLate({})], [3, 2, 'unnamed']);
  // Requeued and done on PR 16, which a person merges, then requeued again onto PR 17,
  // whose status replaces 16's: 16 is only in merged_pr.
  const AT16 = '2026-11-05T08:00:00.000Z';
  const on16 = (state) => [LATER, { result: { pr: 16 }, merged_pr: [12], requeued_at: LATER, pr_status: { pr: 16, state, merged_at: state === 'MERGED' ? AT16 : null } }];
  const on17 = [LAST, { result: { pr: 17 }, merged_pr: [12, 16], pr_status: { pr: 17, state: 'OPEN' } }];
  t('a later PR merged with no record of its own counts at GitHub\'s time, behind a later status too', [noted({ ...AT12, 16: { at: AT16 } }, DONE, on16('MERGED')), noted({ ...AT12, 16: { at: AT16 }, 17: {} }, DONE, on16('MERGED'), on17, named)], [4, 4]);
  // Requeued onto PR 16, which a pass has seen opened (draft_pr) and a person merged before the worker reported it.
  const draft16 = [LATER, { result: null, merged_pr: [12], requeued_at: LATER, draft_pr: 16 }];
  t('a later PR recorded only as a draft is read too', noted({ ...AT12, 16: { at: AT16 } }, DONE, draft16), 4);
  t('and is left out where GitHub shows it closed unmerged', noted({ ...AT12, 16: {} }, DONE, on16('CLOSED'), named), 3);
  // A later record with a PR replaced the one with none, and a pass archived the ticket.
  t('a ticket archived since is read from its archived row, with no command to refuse', outcome({ ...AT12, 15: { at: LATER } }, DONE, [[LATER, driver, 15]], { archived: true }).merges, 4);
  t('a ticket dropped since is read from the PRs its ledger events name', outcome(AT12, DONE, [], { dropped: true }).merges, 3);
  asked.length = 0;
  outcome(AT12, { ...DONE, pr_status: { pr: 7, state: 'MERGED', url: 'https://github.com/o/other/pull/7' } }, []);
  t('another repo\'s PR is never asked for by its number here', asked, [12]);
  asked.length = 0;
  const twin = outcome(AT12, { ...DONE, merged_pr: [{ pr: 12, url: 'https://github.com/o/other/pull/12' }] }, []);
  t('a PR named bare and as another repo\'s of the same number may be either, so no figure', [twin.why, asked], [`1 merge recorded with no PR may be one already counted or not (T-2 at ${FIRST}: PR #12 may be another repo's)`, []]);
  asked.length = 0;
  const elsewhere = { ...DONE, result: { pr: 7 }, pr_status: { pr: 7, state: 'MERGED', url: 'https://github.com/o/other/pull/7' } };
  const closedThere = outcome({ 7: { at: FIRST } }, elsewhere, []);
  t('a ticket closed on another repo\'s PR never takes this repo\'s PR of that number, named bare by its ledger', [closedThere.why, asked], [`1 merge recorded with no PR may be one already counted or not (T-2 at ${FIRST}: PR #7 may be another repo's)`, []]);
  t('one named as this repo\'s too is read', outcome(AT12, { ...DONE, merged_pr: [{ pr: 12, url: 'https://github.com/o/other/pull/12' }, { pr: 12, url: 'https://github.com/o/acme/pull/12' }] }, []).merges, 3);
  // T-9, admitted in no cohort here at `from`, its merge typed at `when` with no PR, its queue row `row`.
  const scoreOther = (from, when, { row, view } = {}) => score({ view, batches: inQueue(row ? { 'T-9': row } : {}), events: [...EVENTS, { type: 'admitted', key: 'T-9', batch: 'standing', at: from, data: {} },
    { type: 'legacy_set', key: 'T-9', batch: 'standing', at: when, data: { fields: { merge: { by: null, pr: null, head_sha: null, base: null, at: when } } } }].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) }).c;
  const other = (from, when, more) => ((c) => c.ratio ?? c.why)(scoreOther(from, when, more));
  t('one typed later may have been made in the week', other('2026-10-31T00:00:00.000Z', PAST), `1 merge recorded with no PR may be one already counted or not (T-9 at ${PAST}: GitHub shows no PR of the ticket's merged by then to match it)`);
  t('one typed before the week, or of a ticket the ledger first holds after it, is none of the week\'s', [other('2026-10-30T10:00:00.000Z', '2026-10-31T00:00:00.000Z'), other('2026-11-09T00:00:00.000Z', PAST)], [6, 6]);
  // Before the week, T-9's merge with no PR, on a row that had PR 18 and now keeps PR 19 only in merged_pr.
  const T9 = { key: 'T-9', state: 'done', result: { pr: 20 }, merged_pr: [18, 19] };
  const gh9 = (v18) => (pr) => ({ 18: v18, 19: { state: 'MERGED', mergedAt: '2026-11-03T00:00:00Z', baseRefName: 'main' }, 20: { state: 'OPEN', mergedAt: null } })[pr];
  const typed = ['2026-10-30T10:00:00.000Z', '2026-10-31T00:00:00.000Z'];
  t('a PR of its ticket\'s GitHub could not read leaves every week from its admission on with no figure', other(...typed, { row: T9, view: gh9(null) }),
    '1 merge recorded with no PR may be one already counted or not (T-9 at 2026-10-31T00:00:00.000Z: PR #18 could not be read from GitHub)');
  t('a later merge GitHub shows of a ticket it does not settle still counts among the week\'s merges to main', scoreOther(...typed, { row: T9, view: gh9({ state: 'CLOSED', mergedAt: null }) }).per_week, 4);
}
t('a PR recorded merged in two weeks is in the first one\'s merges only', C.mainMerges(['2026-11-05', '2026-11-09'].map((d) => ({ type: 'merged', key: 'T-1', batch: 'standing', at: `${d}T00:00:00.000Z`, data: { by: 'd', pr: 11, head_sha: 'aaaaaaa', base: 'main' } })), { home: 'main', ghRepo: 'o/acme', batches: [] }).merges.map((m) => new Date(m.at).toISOString().slice(0, 10)), ['2026-11-05', '2026-11-05']); // cut-ok: a day
t('a week with no admission says so', lineOf(score({ events: EVENTS.slice(0, 1) }).text, REPO), 'o__acme: no ticket admitted');

// ---- AC7: maturity -----------------------------------------------------------------------------------------
const young = score({ now: MATURE - 1 });
t('AC7 listed as not mature, with no figure', [young.c.status, young.text.split('\n').slice(3)], ['not mature', ['  o__acme: NOT MATURE, no figure: its last 14-day horizon ends 2026-11-22']]);

// ---- AC8: what stands beside it ------------------------------------------------------------------------------
t('AC8 merge yield, size mix and merges that week', ['merge yield', 'size mix', 'merges to main that week'].map((s) => lineOf(ok.text, s)),
  ['merge yield: 40% (2 of 5 tickets)', 'size mix: S 2, M 1, unknown 2', 'merges to main that week, any cohort\'s: 3']);
t('spend on no ticket\'s line is beside the score, never in it', [ok.c.unattributed, lineOf(ok.text, 'unattributed')], [2.25, 'unattributed, that week\'s spend no ticket\'s ledger line covers: $2.25']);
t('AC8 each guardrail rate, unknown with no reading', lineOf(ok.text, 'guardrail rates'), 'guardrail rates to date: acceptance rate 0%; fix tries and parks per ticket unknown; CI reds on the branch per ticket unknown; '
  + 'review P0 and P1 findings per ticket unknown; post-merge reverts or red main within 24 hours per ticket unknown; parked hours per ticket unknown');
t('AC8 quota and cash, unknown with no reading', [lineOf(ok.text, 'quota'), lineOf(ok.text, 'cash')], ['quota: unknown', 'cash: unknown']);
const read = score({ rows: { 'T-1': { merged_at: 'x', ci_reds: 1, fix_tries: 2 }, 'T-2': { ci_reds: 2, parks_by_class: { question: 1 }, fix_tries: 0 }, 'T-5': { base_red_repair: true, ci_reds: 9 } } });
t('AC8 a rate over the tickets read, a red base\'s repair left out', read.c.rates.slice(0, 3).map((g) => [g.name, g.rate, g.n, g.of]), [['acceptance', 0.25, 4, 4], ['fix-tries-parks', 1.5, 2, 4], ['ci-reds', 1.5, 2, 4]]);
const part = score({ rows: { 'T-1': { merged_at: 'x' } }, gone: ['T-2', 'T-4'] });
t('a ticket whose queue row is gone is counted as not read', [part.c.rates[0].rate, /acceptance rate 33% \(3 of 5 tickets read\)/.test(part.text)], [1 / 3, true]);
const snap = (day, used, name = 'work') => ({ v: 1, day, kind: 'claude', name, windows: { seven_day: { used, resets_at: '2026-11-09T00:00:00.000Z' } } });
const usage = { subs: [{ tool: 'codex', name: 'main' }], billing: { rows: [{ kind: 'claude', name: 'work', month: '2026-11', fee: 200, overage: null }] },
  snapshots: ['2026-10-31', ...week.days].flatMap((d, i) => [snap(d, i * 5), ...(i === 3 ? [] : [snap(d, i, 'gap')])]) };
const used = score({ usage }).text;
t('AC8 quota used that week, unknown where a day has no reading', lineOf(used, 'quota'), 'quota, points of each 7-day limit used that week: codex main unknown; claude work 35%; claude gap unknown');
t('AC8 cash as entered, unknown where not', lineOf(used, 'cash'), 'cash, as entered for the month: codex main 2026-11 fee unknown, overage unknown; claude work 2026-11 fee $200.00, overage unknown; claude gap 2026-11 fee unknown, overage unknown');

// ---- which merges reach main ------------------------------------------------------------------------------------
const mergeEv = (key, pr, at, base, batch) => ({ type: 'merged', key, batch, at, data: { by: 'd', pr, head_sha: 'aaaaaaa', base } });
const field = (key, merge, batch) => ({ type: 'legacy_set', key, batch, at: merge.at, data: { fields: { merge } } });
const epic = { name: 'E-1', q: { base: 'feat/e-1', tickets: {}, promotion: { pr: 50, merged_at: '2026-11-06T00:00:00Z' } } };
const standing = { name: null, q: { tickets: { 'A-4': { merge: { pr: 44 } }, 'A-9': { pr_status: { pr: 7, url: 'https://github.com/o/other/pull/7' } } } } };
// E-2's promotion PR is recorded with no merge, as a person's merge of it leaves an archived batch's queue.
const unread = { name: 'E-2.1', archived: 'E-2', q: { base: 'feat/e-2', tickets: {}, promotion: { pr: 60 } } };
const merges = (evs, view) => C.mainMerges(evs, { home: 'main', ghRepo: 'o/acme', batches: [standing, epic, unread], view });
t('two children of a batch reach main in its one promotion PR', merges([mergeEv('A-1', 41, '2026-11-04T00:00:00Z', 'feat/e-1', 'E-1'), mergeEv('A-2', 42, '2026-11-05T00:00:00Z', 'feat/e-1', 'E-1')]).merges.map((m) => [m.key, m.id]), [['A-1', 50], ['A-2', 50]]);
t('one merged into the base after it has not', merges([mergeEv('A-3', 43, '2026-11-07T00:00:00Z', 'feat/e-1', 'E-1')]).merges, []);
t('a child merged while its batch ran in the standing slot counts through the batch it moved to', merges([mergeEv('A-1', 41, '2026-11-04T00:00:00Z', 'feat/e-1', 'standing')]), { merges: [{ key: 'A-1', id: 50, at: Date.parse('2026-11-06T00:00:00Z') }], unplaced: [] });
t('and is named as not counted where no batch is on its base any more', merges([mergeEv('A-8', 48, '2026-11-04T00:00:00Z', 'feat/e-9', 'standing')]), { merges: [], unplaced: [{ key: 'A-8', at: Date.parse('2026-11-04T00:00:00Z') }] });
const at = '2026-11-04T00:00:00Z';
t('a merge with no base is its batch\'s, unless its PR is another repo\'s', [field('A-4', { pr: 44, base: null, at }, 'standing'), field('A-9', { pr: 7, base: null, at }, 'standing')].map((e) => merges([e]).merges.length), [1, 0]);
t('one whose batch or whose ticket\'s row is gone is named as not counted', ['gone', 'standing'].map((b) => merges([field('A-5', { pr: 45, base: null, at }, b)])).map((m) => [m.merges.length, m.unplaced.map((u) => u.key)]), [[0, ['A-5']], [0, ['A-5']]]);
t('but not where the same merge is recorded with its base too', merges([mergeEv('A-6', 46, at, 'main', 'standing'), field('A-6', { pr: 46, base: null, at }, 'standing')]).unplaced, []);
// A-9 closed on o/other's PR 7 (recorded with no base), then this repo's PR 7 merged later.
const twinLater = merges([field('A-9', { pr: 7, base: null, at }, 'standing'), mergeEv('A-9', 7, '2026-11-20T00:00:00Z', 'main', 'standing')]).merges;
t('another repo\'s PR never dates this repo\'s PR of the same number', twinLater.map((m) => [m.id, new Date(m.at).toISOString().slice(0, 10)]), [[7, '2026-11-20']]); // cut-ok: a day
// The same, but A-9 was dropped and admitted again: its fresh row names only this repo's PR 7. The ledger never
// records pr_status, so only the summary of needs-you's done record, written as the ledger writes it, says the
// first merge was o/other's.
{
  const parked = { key: 'A-9', state: 'parked', result: null, pr_status: { pr: 7, url: 'https://github.com/o/other/pull/7' } };
  const done = { ...parked, state: 'done', result: { summary: `shipped outside its worker: you said done; ${shippedElsewhere(7, 'o/other')} at 2026-11-04 00:00 UTC`, pr: 7 },
    pr_status: { ...parked.pr_status, state: 'MERGED', merged_at: at } };
  const recorded = { ...done, merge: { pr: 7, base: null, head_sha: null, at, by: 'needs-you' } };
  const writes = [[parked, done, '2026-11-04T00:00:01.000Z'], [done, recorded, '2026-11-04T00:00:02.000Z']]
    .flatMap(([before, after, when]) => queueEvents({ tickets: { 'A-9': before } }, { tickets: { 'A-9': after } }, { batch: 'standing', at: when }));
  t('needs-you\'s done record names the other repo in a field the ledger keeps, and never its pr_status', [writes.some((e) => JSON.stringify(e.data).includes('o/other/pull')), writes.some((e) => JSON.stringify(e.data).includes('o/other'))], [false, true]);
  const readmitted = { name: null, q: { tickets: { 'A-9': { key: 'A-9', state: 'done', pr_status: { pr: 7, url: 'https://github.com/o/acme/pull/7' } } } } };
  const dropped = C.mainMerges([...writes, mergeEv('A-9', 7, '2026-11-20T00:00:00Z', 'main', 'standing')], { home: 'main', ghRepo: 'o/acme', batches: [readmitted], view: () => undefined }).merges;
  t('nor once its ticket is dropped and admitted again, by what the ledger recorded then', dropped.map((m) => [m.id, new Date(m.at).toISOString().slice(0, 10)]), [[7, '2026-11-20']]); // cut-ok: a day
  // Admitted again on 2026-11-10, after which this repo's PR 7 merged, recorded with no base: the old summary is
  // not its.
  const again = { type: 'admitted', key: 'A-9', batch: 'standing', at: '2026-11-10T00:00:00.000Z', data: {} };
  const local = C.mainMerges([...writes, again, field('A-9', { pr: 7, base: null, at: '2026-11-20T00:00:00Z' }, 'standing')], { home: 'main', ghRepo: 'o/acme', batches: [readmitted], view: () => undefined }).merges;
  t('and this repo\'s PR of that number merged after the admission, recorded with no base, still counts', local.map((m) => [m.id, new Date(m.at).toISOString().slice(0, 10)]), [[7, '2026-11-20']]); // cut-ok: a day
  // A merge recorded with no PR after the admission, with the old row gone: the ticket's 7 may be o/other's, so
  // this repo's PR 7 is never taken for it.
  const unnamed = C.settleUnnamed([...writes, again, field('A-9', { pr: null, base: null, at: '2026-11-20T00:00:00Z' }, 'standing')],
    { batches: [{ q: { tickets: { 'A-9': { key: 'A-9', state: 'done' } } } }], ghRepo: 'o/acme', view: (pr) => (pr === 7 ? { mergedAt: '2026-11-15T00:00:00Z', baseRefName: 'main' } : null) });
  t('nor is this repo\'s PR of that number taken for a merge recorded with no PR, its row gone', [unnamed.settled.has('A-9'), unnamed.unsettled.get('A-9')?.why], [false, 'PR #7 may be another repo\'s']);
}
const child = [mergeEv('A-7', 47, at, 'feat/e-2', 'E-2')];
t('a promotion no queue records is read from GitHub: merged, open, and unread', [{ state: 'MERGED', mergedAt: '2026-11-08T00:00:00Z' }, { state: 'OPEN', mergedAt: null }, null].map((v) => merges(child, () => v)).map((m) => [m.merges, m.unplaced.map((u) => u.key)]),
  [[[{ key: 'A-7', id: 60, at: Date.parse('2026-11-08T00:00:00Z') }], []], [[], []], [[], ['A-7']]]);
// Base feat/r, and the name R, reused: R-1 merged there as PR 70 in the archived batch, whose promotion was PR
// 71, and was admitted again into the live one, listed first, whose promotion was PR 81.
const reused = ({ oldStart = '2026-11-01T00:00:00Z', newStart = '2026-11-07T00:00:00Z', oldQ = {}, newRow = {} } = {}) => [
  { name: 'R', q: { base: 'feat/r', started_at: newStart, tickets: { 'R-1': newRow }, promotion: { pr: 81, merged_at: '2026-11-12T00:00:00Z' } } },
  { name: 'R (archived)', archived: 'R', q: { base: 'feat/r', started_at: oldStart, tickets: { 'R-1': { result: { pr: 70 } } }, promotion: { pr: 71, merged_at: '2026-11-05T00:00:00Z' }, ...oldQ } }];
const reusedMerge = (batches, { pr = 70, base = 'feat/r', when = at, view = () => null } = {}) => {
  const m = C.mainMerges([base ? mergeEv('R-1', pr, when, base, 'R') : field('R-1', { pr, base, at: when }, 'R')], { home: 'main', ghRepo: 'o/acme', batches, view });
  return [m.merges.map((x) => x.id), m.unplaced.map((u) => u.key)];
};
t('a base reused: each merge is its own batch\'s, by when each started', [reusedMerge(reused()), reusedMerge(reused(), { pr: 80, when: '2026-11-09T00:00:00Z' })], [[[71], []], [[81], []]]);
t('so is one recorded with no base', reusedMerge(reused(), { base: null }), [[71], []]);
t('with no start recorded, by the row that names its PR', reusedMerge(reused({ oldStart: null, newStart: null })), [[71], []]);
t('and not counted, by name, where no row does, or the earlier batch is gone', [reusedMerge(reused({ oldStart: null, newStart: null, oldQ: { tickets: {} } })), reusedMerge(reused().slice(0, 1))], [[[], ['R-1']], [[], ['R-1']]]);
t('nor where the earlier batch\'s promotion was closed, which the later one\'s may have carried', reusedMerge(reused({ oldQ: { promotion: { pr: 71 } } }), { view: () => ({ state: 'CLOSED', mergedAt: null }) }), [[], ['R-1']]);
t('the later batch\'s own merge, its promotion still open, is not on main', reusedMerge(reused().map((b, i) => (i ? b : { ...b, q: { ...b.q, promotion: { pr: 81 } } })), { pr: 80, when: '2026-11-09T00:00:00Z', view: () => ({ state: 'OPEN', mergedAt: null }) }), [[], []]);

// ---- the command --------------------------------------------------------------------------------------------------
t('the weeks asked for: this one and the four before it, or those named', [C.parseArgs([], Date.parse('2026-12-12T12:00:00Z')), C.parseArgs(['--from', '2026-11-01', '--to', '2026-11-28'])].map((ws) => [ws[0].days[0], ws.at(-1).days[0], ws.length]),
  [['2026-11-08', '2026-12-06', 5], ['2026-11-01', '2026-11-22', 4]]);
put(join(T, 'cfg', 'repos', REPO, 'config.md'), '## 0. This repo\n\n| Field | Value |\n|---|---|\n| GitHub repo | `o/acme` |\n| Default branch | `main` |\n\n## 2. Paths\n\n| Field | Value |\n|---|---|\n| Primary repo root | `/fixture/acme` |\n| Worktrees directory | `/fixture/acme-worktrees` |\n');
const repoDir = join(T, 'desk', 'repos', REPO);
put(join(repoDir, 'ledger', 'events.jsonl'), readFileSync(join(FIX, 'events.jsonl'), 'utf8'));
const admitted = Object.fromEntries(EVENTS.filter((e) => e.type === 'admitted').map((e) => [e.key, e.at]));
put(join(repoDir, 'queue.json'), j({ version: 1, tickets: Object.fromEntries(Object.entries(admitted).map(([key, added_at]) => [key, { key, state: 'done', added_at, branch: `feat/${key}`, fix_tries: [] }])) }));
for (const [key, size] of Object.entries(SIZES)) put(join(T, 'home', '.desk-autopilot', REPO, 'triage', `${key}.json`), j({ key, size }));
put(join(T, 'costs', 'usage.jsonl'), readFileSync(join(FIX, 'usage.jsonl'), 'utf8'));
// The fixture's requests as the transcripts they were read from: Opus output at $20 a million tokens.
for (const q of REQUESTS) {
  const common = { sessionId: q.session, cwd: q.cwd, timestamp: q.at };
  put(join(T, 'home', '.claude', 'projects', 'acme', `${q.session}.jsonl`), [{ type: 'user', entrypoint: q.caller === 'worker' ? 'sdk-cli' : 'cli', ...common, message: { role: 'user', content: 'Work the ticket.' } },
    { type: 'assistant', requestId: `${q.session}-r`, ...common, message: { id: `${q.session}-m`, model: q.model, content: [], usage: { input_tokens: 0, output_tokens: q.usd * 50_000 } } }].map((l) => `${j(l)}\n`).join(''));
}
put(join(T, 'bin', 'gh'), '#!/bin/sh\necho \'[{"databaseId":1,"headBranch":"feat/T-1","workflowName":"tests"}]\'\n');
chmodSync(join(T, 'bin', 'gh'), 0o755);
const BIN = fileURLToPath(new URL('../desk/bin/cohort-score.mjs', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${join(T, 'bin')}${delimiter}${process.env.PATH}`, DESK_COST_DIR: join(T, 'costs'), DESK_USAGE_DIR: join(T, 'usage'), DESK_SUBSCRIPTIONS: join(T, 'subscriptions.md') } });
const run = cli('--from', '2026-11-01', '--to', '2026-11-07');
t('the command scores the same week from the records on disk', [run.status, run.stderr, ...['o__acme', 'unattributed', 'merge yield', 'size mix', 'merges to main'].map((s) => lineOf(run.stdout, s))],
  [0, '', ...['o__acme', 'unattributed', 'merge yield', 'size mix', 'merges to main'].map((s) => lineOf(ok.text, s))]);
t('its guardrail rates are read from the tickets\' rows', /CI reds on the branch per ticket 0\.20;/.test(run.stdout), true);
put(join(repoDir, 'queue.json'), j({ version: 2, tickets: { 'T-2': { key: 'T-2', state: 'done', added_at: admitted['T-2'], ...mergedAs(12, '2026-11-05T00:00:00.000Z') } } }));
t('and gives no figure once the queue on disk holds a merge the ledger does not', lineOf(cli('--from', '2026-11-01', '--to', '2026-11-07').stdout, REPO), `o__acme: INCOMPLETE, no figure: ${lacks('merge', 'T-2')}`);
t('a day after today, no date and an unknown flag are refused', [cli('--to', '2999-01-01'), cli('--from', 'soon'), cli('--week', '2026-11-07')].map((r) => r.status), [2, 2, 2]);

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
