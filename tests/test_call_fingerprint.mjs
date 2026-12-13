// suite: call fingerprint (a decider call records what it was given and its verdict, so repeats can be counted)
// layer: L1
// covers: desk/bin/call-fingerprint.mjs desk/bin/decider.mjs desk/bin/control-plane-records.mjs desk/bin/triage-runs.mjs
// The fingerprint stays the same while only times, ages, the pass report and the items' order change, and
// moves with each input a verdict rests on; a session row holds it beside the verdict; and the calls in
// fixtures/control-plane/repeat-calls.jsonl are counted as first, repeat or unknown.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FINGERPRINT_VERSION, deciderFingerprint, repeatVerdicts, timeless } from '../desk/bin/call-fingerprint.mjs';
import { deciderCalls } from '../desk/bin/control-plane-records.mjs';
import { deciderItems, logDecider, outcome, readDeciderLog, sessionRow, startRow } from '../desk/bin/decider.mjs';
import { appendRows } from '../desk/bin/session-cost.mjs';
import { TRIAGE_RUNS_VERSION, runRow, runsPath, triageCalls } from '../desk/bin/triage-runs.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`); };

// ---- what a fingerprint covers ---------------------------------------------------------------------
const park = (over = {}) => ({ key: 'DS-1', state: 'parked', lane: 'A', park: { question: 'the tests fail in tests/a.sh', since: '2026-11-03T10:00:00Z', ...over } });
const itemsAt = ({ mins = 121, since = '2026-11-03T10:00:00Z', ageing = null, flip = false, ...over } = {}) => {
  const q = { tickets: { 'DS-1': park({ since, ...over }) } };
  const v = { parked: [{ key: 'DS-1', question: q.tickets['DS-1'].park.question, ...(ageing ? { ageing } : {}) }],
    waiting: [`main: RED BASE — it has been red for ${mins} minutes, since ${since}: see the run`, `follow: DS-9 follow-on. It is ${mins} days old and holds 0 tickets.`] };
  const items = deciderItems(v, q);
  return flip ? items.reverse() : items;
};
const call = (over = {}) => ({ state: '/s/acme__a', items: itemsAt(), rules: 'requeue lane A', webRead: true, targets: [{ word: 'standing', base: 'main' }], judgement: 'yes', ...over });
const print = (over) => deciderFingerprint(call(over)).fingerprint;
const base = print();
t('AC1 a fingerprint carries its version', deciderFingerprint(call()), { fingerprint: base, fingerprint_version: FINGERPRINT_VERSION });
t('a later pass listing the same items, older and in another order, has the same fingerprint',
  print({ items: itemsAt({ mins: 216, since: '2026-11-04T11:30:00Z', ageing: 'parked 30 h', flip: true }) }), base);
t('a pass report is no part of it', print({ report: 'PARKED: DS-1' }), base);
for (const [what, over] of Object.entries({
  'an item\'s question': { items: itemsAt({ question: 'the tests fail in tests/b.sh' }) },
  'one item fewer': { items: itemsAt().slice(1) },
  'a clears-when': { items: itemsAt({ clears_when: { kind: 'ticket-done', ticket: 'DS-2' } }) },
  'an answer': { items: itemsAt().map((i) => ({ ...i, answers: [{ at: '2026-11-03T11:00:00Z', text: 'carry on' }] })) },
  'an open question': { items: itemsAt().map((i) => ({ ...i, questions: ['which rule?'] })) },
  'the recovery rules': { rules: 'requeue lane B' },
  'autopilot-judgement': { judgement: 'ask' },
  'worker-web-read': { webRead: false },
  'the batches a ticket may move to': { targets: [] },
  'the batch': { state: '/s/acme__a/batches/feat' },
})) t(`${what} moves it`, print(over) === base, false);
const answered = (at) => print({ items: itemsAt().map((i) => ({ ...i, answers: [{ at, text: 'carry on' }] })) });
t('when an answer was given does not', answered('2026-11-03T11:00:00Z'), answered('2026-11-04T09:00:00Z'));
for (const [what, over] of Object.entries({
  'an answer': (d, n) => ({ answers: [{ at: 'a', text: `not before ${d}, and keep it for ${n} minutes` }] }),
  'an open question': (d, n) => ({ questions: [`keep logs for ${n} days?`] }),
  'a clears-when to restate': (d) => ({ restate: `usage resets at ${d} 10:00 UTC` }),
  'a clears-when': (d) => ({ clears: JSON.stringify({ kind: 'after', at: `${d}T10:00:00Z` }) }),
})) t(`a date or limit in ${what} moves it`, print({ items: itemsAt().map((i) => ({ ...i, ...over('2026-12-08', 5) })) }) === print({ items: itemsAt().map((i) => ({ ...i, ...over('2026-12-09', 15) })) }), false);

t('times and ages are blanked', [
  'since 2026-12-08T01:24:33.120Z', 'until 2026-12-12, which has passed', 'reset at 14:30', 'parked 30 h', 'red for 1h 20m', '40 minutes after its handoff', '12 min ago',
  'no stage change, commit or push for 47 minutes', 'red on every open PR with a run of it for 63 minutes, since 2026-12-08T01:24:33.120Z',
].map(timeless), ['since <time>', 'until <time>, which has passed', 'reset at <time>', 'parked <age>', 'red for <age>', '<age> after its handoff', '<age> ago',
  'no stage change, commit or push for <age>', 'red on every open PR with a run of it for <age>, since <time>']);
const kept = ['2 repairs merged within 24 hours', 'keep logs for 30 days', 'FAILED 3 times at head abc123456', 'for 3 merges', 'tests/a.mjs:12'];
t('a limit, a count, a SHA and a line number are not', kept.map(timeless), kept);

// ---- the recorded row ------------------------------------------------------------------------------
const now = new Date('2026-11-03T12:05:00.000Z');
const items = ['DS-3', 'DS-1', 'DS-2', 'DS-4'].map((ticket) => ({ id: `park-${ticket}`, ticket, kind: 'parked', text: `${ticket}?`, since: 's1', clears: null }));
const rec = { id: '2026-11-03T12-00-00-000Z', items, ...deciderFingerprint(call({ items })) };
const parkedAt = (ticket, over = {}) => ({ key: ticket, state: 'parked', park: { question: `${ticket}?`, since: 's1', ...over } });
const q = { tickets: { 'DS-1': { key: 'DS-1', state: 'triaged', park: null }, 'DS-2': parkedAt('DS-2'), 'DS-3': parkedAt('DS-3', { clears_when: { kind: 'ticket-done', ticket: 'DS-7' } }) } };
const told = outcome(rec, { cost: 0.1, settled: { 'park-DS-1': 'sent it back for another round', 'park-DS-4': 'moved it' }, handed: { 'park-DS-2': 'a product call', 'park-DS-3': 'waits' } }, q);
const row = sessionRow(rec, told, q, now);
t('AC1 a row names its caller and holds the fingerprint, its version and the verdict per ticket', [row.caller, row.fingerprint, row.fingerprint_version, row.verdict],
  ['decider', rec.fingerprint, FINGERPRINT_VERSION, [['DS-1', 'requeued'], ['DS-2', 'handed'], ['DS-3', 'waits on DS-7 done'], ['DS-4', 'left the batch']]]);
const reworded = outcome(rec, { cost: 0.1, settled: { 'park-DS-1': 'requeued', 'park-DS-4': 'moved to standing' }, handed: { 'park-DS-2': 'the person decides' } }, q);
t('the same verdict in other words reads the same', sessionRow(rec, reworded, q, now).verdict, row.verdict);
t('AC1 a session with no readable answer or stopped at the limit holds its fingerprint and no verdict',
  [{ cost: 0.1, error: 'timed out' }, { cost: null, limit: true, error: 'stopped at the usage limit' }].map((r) => { const x = sessionRow(rec, outcome(rec, r, q), q, now); return [x.fingerprint, x.verdict]; }),
  [[rec.fingerprint, null], [rec.fingerprint, null]]);
// DS-5's verdict, its park holding `park` before the session and `after` since, listed fresh or with an ageing marker.
const cameTo = (park, after, ageing) => {
  const r = { ...rec, items: deciderItems({ parked: [{ key: 'DS-5', question: 'DS-5?', ...(ageing ? { ageing } : {}) }] }, { tickets: { 'DS-5': parkedAt('DS-5', park) } }) };
  const left = { tickets: { 'DS-5': parkedAt('DS-5', { ...park, ...after }) } };
  return sessionRow(r, outcome(r, { cost: 0.1, settled: { [r.items[0].id]: 'done' }, handed: {} }, left), left, now).verdict[0][1];
};
const gate = { asked: true };
for (const ageing of [null, 'parked 30 h']) {
  t(`a park${ageing ? ' listed as ageing' : ''}: its ask gate released, a clears-when recorded, or left as it was`,
    [cameTo({ gate }, { gate: { asked: false, yes_at: now.toISOString() } }, ageing), cameTo({}, { clears_when: { kind: 'ticket-done', ticket: 'DS-7' } }, ageing), cameTo({ gate }, {}, ageing)],
    ['gate released', 'waits on DS-7 done', 'handed']);
}

// ---- the count, on the checked-in calls ------------------------------------------------------------
const root = scratch('call-fingerprint-');
const state = join(root, 'state');
mkdirSync(join(state, 'decider'), { recursive: true });
writeFileSync(join(state, 'decider.jsonl'), readFileSync(new URL('./fixtures/control-plane/repeat-calls.jsonl', import.meta.url), 'utf8'));
const count = (from, to) => repeatVerdicts(deciderCalls([state]), { from: Date.parse(from), to: Date.parse(to) })[0];
const DAY = ['2026-11-03T00:00:00Z', '2026-11-04T00:00:00Z'];
t('AC2 repeats are counted, one of a call before the window too, with whether the verdict matched', count(...DAY),
  { caller: 'decider', calls: 8, first: 2, repeats: 4, same: 2, changed: 1, unjudged: 1, unknown: 2 });
t('AC3 calls with no fingerprint are unknown, never first', count('2026-11-03T08:00:00Z', '2026-11-03T11:00:00Z'), { caller: 'decider', calls: 2, first: 0, repeats: 0, same: 0, changed: 0, unjudged: 0, unknown: 2 });
t('AC4 the same fingerprint at another version is no repeat', count('2026-11-03T15:30:00Z', '2026-11-03T16:30:00Z'), { caller: 'decider', calls: 1, first: 1, repeats: 0, same: 0, changed: 0, unjudged: 0, unknown: 0 });
writeFileSync(join(state, 'decider', '2026-11-03T18-00-00-000Z.json'), '');
writeFileSync(join(state, 'decider', '2026-11-03T18-00-00-000Z.settings.json'), '{}');
t('AC3 a result file with no row is unknown too', [count(...DAY).calls, count(...DAY).unknown], [9, 3]);
t('AC2 another caller\'s call is not matched', repeatVerdicts(['decider', 'other'].map((caller, at) => ({ caller, at, fingerprint: 'a', version: 1, verdict: [] })), { from: 0, to: 9 }).map((r) => r.first), [1, 1]);
logDecider(state, [row, { ...row, id: '2026-11-03T19-00-00-000Z' }]);
t('a written row is read back and matched', readDeciderLog(state).length === 12 && count('2026-11-03T18:30:00Z', DAY[1]).same, 1);

// ---- the fingerprint is written as the session starts
const startedAt = new Date('2026-11-03T20:00:00.000Z');
const started = { id: '2026-11-03T20-00-00-000Z', ...deciderFingerprint(call({ items })) };
t('DS-1657 a started row holds the fingerprint of what the session was given', startRow(started, startedAt),
  { at: startedAt.toISOString(), kind: 'started', caller: 'decider', id: started.id, fingerprint: rec.fingerprint, fingerprint_version: FINGERPRINT_VERSION });
writeFileSync(join(state, 'decider', `${started.id}.json`), '');
logDecider(state, [startRow(started, startedAt), startRow({ ...started, id: '2026-11-03T19-00-00-000Z' }, startedAt)]);
const at20 = deciderCalls([state]).filter((c) => c.at === startedAt.getTime());
t('DS-1657 a call whose session row was never written still has its fingerprint, and no verdict', at20.map((c) => [c.fingerprint, c.version, c.verdict]), [[rec.fingerprint, FINGERPRINT_VERSION, null]]);
t('DS-1657 a call with both rows is one call, its verdict from its session row', [count(...DAY).calls, count('2026-11-03T18:30:00Z', DAY[1])], [11, { caller: 'decider', calls: 2, first: 0, repeats: 2, same: 1, changed: 0, unjudged: 1, unknown: 0 }]);

// ---- a triage run's row
const tri = join(root, 'triage');
mkdirSync(tri, { recursive: true });
writeFileSync(join(tri, 'DS-1.log'), ['{"type":"system","subtype":"init","session_id":"s1"}', 'not json', '{"type":"system","subtype":"init","session_id":"s2"}', '{"type":"system","subtype":"init","session_id":"s1"}'].join('\n'));
writeFileSync(join(tri, 'DS-1.json'), JSON.stringify({ ticket: 'DS-1', lane: 'B', size: null, sized: 'M' }));
const runOf = (rc, hash = 'h1') => runRow({ ticket: 'DS-1', started: '2026-11-03T10:00:00.000Z', calls: '2', log: join(tri, 'DS-1.log'), rc, hash, out: join(tri, 'DS-1.json') });
t('DS-1657 a triage run\'s row holds its sessions, calls, inputs and the lane and size it estimated (sized, not the tracker\'s size)', runOf('0'),
  { at: '2026-11-03T10:00:00.000Z', ticket: 'DS-1', calls: 2, sessions: ['s1', 's2'], fingerprint: 'h1', fingerprint_version: TRIAGE_RUNS_VERSION, verdict: { lane: 'B', sized: 'M' } });
writeFileSync(join(tri, 'DS-1-s.json'), JSON.stringify({ ticket: 'DS-1', lane: 'B', size: 'M', sized: 'S' }));
const sizedOf = (out) => runRow({ ticket: 'DS-1', started: '2026-11-03T10:00:00.000Z', calls: '1', log: join(tri, 'DS-1.log'), rc: '0', hash: 'h1', out }).verdict;
t('DS-1657 two same-lane runs triage sized differently are different verdicts, whatever the tracker\'s Size',
  repeatVerdicts([{ caller: 'triage', at: 1, fingerprint: 'f', version: 1, verdict: sizedOf(join(tri, 'DS-1.json')) }, { caller: 'triage', at: 2, fingerprint: 'f', version: 1, verdict: sizedOf(join(tri, 'DS-1-s.json')) }], { from: 0, to: 10 }),
  [{ caller: 'triage', calls: 2, first: 1, repeats: 1, same: 0, changed: 1, unjudged: 0, unknown: 0 }]);
t('DS-1657 a run that failed has no verdict, and one on an unread ticket no fingerprint', [runOf('1').verdict, runOf('0', '').fingerprint], [null, null]);
const runsState = join(root, 'runs-state');
appendRows(runsPath(runsState), [runOf('0'), { ...runOf('0'), ticket: 'DS-2' }, { ...runOf('0'), at: '2026-11-03T11:00:00.000Z' }]);
t('DS-1657 a triage run repeats only its own ticket\'s inputs', repeatVerdicts(triageCalls([runsState]), { from: Date.parse(DAY[0]), to: Date.parse(DAY[1]) }),
  [{ caller: 'triage', calls: 3, first: 2, repeats: 1, same: 1, changed: 0, unjudged: 0, unknown: 0 }]);

rmSync(root, { recursive: true, force: true });
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
