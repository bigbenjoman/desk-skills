// suite: phase 1 exit metrics (gate 1 to 2 decided from code settles, decider sessions, repeat parks, put-offs, would-restarts and model calls per admit)
// layer: L1
// covers: desk/bin/phase1-metrics.mjs, desk/bin/phase-gate.mjs, desk/bin/gates.json, desk/bin/gate-report.mjs, desk/bin/not-now.mjs, desk/bin/decider.mjs
// phase1-metrics.mjs over fixture records: each criterion's pass, fail and too few, a repo with no
// records too few on every one, the records read from a repo's state folders, a would-restart judged as
// a NOT PROGRESSING flag is; then the Gate 1 to 2 row and phase-gate.mjs deciding it with a stubbed Jira.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as M from '../desk/bin/phase1-metrics.mjs';
import * as P from '../desk/bin/phase-gate.mjs';
import { flagVerdict } from '../desk/bin/gate-report.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const DAY = 86_400_000;
const at = (m, d, h = 10) => new Date(Date.UTC(2026, m, d, h)).getTime();
const iso = (ms) => new Date(ms).toISOString();
const n = (k, f) => Array.from({ length: k }, (_, i) => f(i));

// Baseline Nov 2..6 (5 days), window Dec 1..15 (14 days).
const BASE = { from: at(10, 2, 0), to: at(10, 7, 0) };
const WIN = { from: at(11, 1, 0), to: at(11, 15, 0) };
const GRACE = 600_000;
// Baseline records sit mid-window, so a gate's baseline read as local days holds them in any time zone.
const MID = at(10, 4);
// Records as phase1-metrics.mjs gather gives them; every criterion met by default.
const recs = (o = {}) => {
  const c = { code: 12, decider: 10, baseSessions: 100, sessions: 40, repeats: 10, putOffs: [], restarts: ['real'], baseCalls: 4, calls: 1, admits: 20, baseAdmits: 20, ledgerFrom: null, ...o };
  return {
    slug: 'o__r',
    sessions: [...n(c.baseSessions, (i) => MID + i * 60_000), ...n(c.sessions, (i) => WIN.from + i * 60_000)],
    log: [{ at: iso(WIN.from + 1), kind: 'session', changed: c.decider }, ...n(c.repeats, (i) => ({ at: iso(WIN.from + i * 1000), kind: 'repeat', ticket: `R-${i}` }))],
    decisions: n(c.code, (i) => ({ at: iso(WIN.from + i * 1000), source: 'reconcile' })),
    putOffs: [c.putOffs],
    restarts: c.restarts.map((verdict, i) => ({ key: `W-${i}`, stage: '4/9', at: WIN.from + DAY, verdict })),
    admits: [...n(c.baseAdmits, (i) => ({ key: `B-${i}`, at: MID + i * 1000, calls: c.baseCalls })), ...n(c.admits, (i) => ({ key: `A-${i}`, at: WIN.from + i * 1000, calls: c.calls }))],
    ledgerFrom: c.ledgerFrom,
  };
};
const judge = (o) => { const r = recs(o); return M.judge({ slug: r.slug, baseline: M.figuresOf(r, BASE, GRACE), current: M.figuresOf(r, WIN, GRACE) }); };
const verdictOf = (o, name) => judge(o).checks.find((c) => c.name === name).verdict;

// ---- AC1: each criterion with its threshold ---------------------------------------------------------
{
  const j = judge();
  t('AC1: every criterion met is a pass, each check its own', [j.verdict, j.checks.map((c) => [c.name, c.verdict])],
    ['pass', [['code settles', 'pass'], ['decider sessions', 'pass'], ['repeat parks', 'pass'], ['put-offs', 'pass'], ['wrong restarts', 'pass'], ['calls per admit', 'pass']]]);
  const m = j.metrics.o__r;
  t('AC1: the metrics are the repo\'s, each with its threshold',
    [m.code_settle_share.value.toFixed(3), m.code_settle_share.threshold, m.decider_sessions_per_day.threshold.toFixed(1), m.repeat_parks_per_14_days.threshold, m.put_offs_unshown.threshold, m.wrong_would_restarts.threshold, m.model_calls_per_admit.threshold],
    ['0.545', 0.5, '6.0', 10, 0, 0, 2]);
}
t('code settles: under half of settled waits fails', verdictOf({ code: 10, decider: 11 }, 'code settles'), 'fail');
t('code settles: fewer than 20 settled waits is too few', verdictOf({ code: 10, decider: 9 }, 'code settles'), 'too few');
t('decider sessions: down 70% on the baseline per day passes, less fails', [verdictOf({ sessions: 80 }, 'decider sessions'), verdictOf({ sessions: 90 }, 'decider sessions')], ['pass', 'fail']);
t('decider sessions: fewer than 20 in the baseline is too few', verdictOf({ baseSessions: 19 }, 'decider sessions'), 'too few');
t('repeat parks: 11 in two weeks fails', verdictOf({ repeats: 11 }, 'repeat parks'), 'fail');
{
  const due = (dl, extra = {}) => ({ key: 'k', ticket: 'P-1', at: iso(WIN.from), deadline: iso(dl), ...extra });
  t('put-offs: one past its deadline and unshown fails, naming its ticket', [verdictOf({ putOffs: [due(WIN.to - DAY)] }, 'put-offs'), judge({ putOffs: [due(WIN.to - DAY)] }).checks[3].text],
    ['fail', 'put-offs past their deadline and unshown: 1 (P-1)']);
  t('put-offs: one shown, dismissed, claimed, or passed within a cycle of the end does not count',
    [due(WIN.to - DAY, { resurfaced_at: iso(WIN.to - 1000) }), due(WIN.to - DAY, { dismissed: true }), due(WIN.to - DAY, { claim: true }), due(WIN.to - 1000)].map((p) => verdictOf({ putOffs: [p] }, 'put-offs')),
    ['pass', 'pass', 'pass', 'pass']);
  const later = iso(WIN.to + DAY);
  t('put-offs: the register is read as it stood at the window\'s end, so one shown or cleared after it still counts',
    [[due(WIN.to - DAY), due(WIN.to - DAY, { resurfaced_at: later })], [due(WIN.to - DAY), { key: 'k', cleared: later }], [due(WIN.to - DAY), { key: 'k', cleared: iso(WIN.to - 1000) }]]
      .map((lines) => verdictOf({ putOffs: lines }, 'put-offs')),
    ['fail', 'fail', 'pass']);
  // A put-off from before entries were keyed (no deadline) is migrated as the register then stood.
  const legacy = { key: 'oldq', ticket: 'P-2', question: 'P-2 park', at: iso(WIN.from) };
  t('put-offs: a legacy put-off overdue at the end counts though it was cleared after the window, not before',
    [[legacy, { key: 'oldq', cleared: later }], [legacy, { key: 'oldq', cleared: iso(WIN.to - 1000) }]].map((lines) => verdictOf({ putOffs: lines }, 'put-offs')),
    ['fail', 'pass']);
}
t('wrong restarts: a would-restart whose worker finished the stage fails', verdictOf({ restarts: ['real', 'false'] }, 'wrong restarts'), 'fail');
t('wrong restarts: one not yet decided is too few, none at all a pass', [verdictOf({ restarts: ['real', 'open'] }, 'wrong restarts'), verdictOf({ restarts: [] }, 'wrong restarts')], ['too few', 'pass']);
t('calls per admit: down 50% passes, less fails', [verdictOf({ calls: 2 }, 'calls per admit'), verdictOf({ calls: 2.1 }, 'calls per admit')], ['pass', 'fail']);
t('calls per admit: an admit with no triage record is left out, so a baseline of them is too few', verdictOf({ baseCalls: null }, 'calls per admit'), 'too few');
t('calls per admit: fewer than 20 admits with a count is too few', verdictOf({ admits: 19 }, 'calls per admit'), 'too few');
t('calls per admit: a ledger starting after the baseline does is too few', verdictOf({ ledgerFrom: BASE.from + DAY }, 'calls per admit'), 'too few');
t('one fail makes the gate a fail, one too few with none failed too few to judge',
  [judge({ repeats: 11, baseSessions: 1 }).verdict, judge({ baseSessions: 1 }).verdict], ['fail', 'too few to judge']);

// ---- AC4: no records ---------------------------------------------------------------------------------
{
  const empty = { slug: 'o__none', sessions: [], log: [], decisions: [], putOffs: [], restarts: [], admits: [], ledgerFrom: null };
  const j = M.judge({ slug: 'o__none', baseline: M.figuresOf(empty, BASE), current: M.figuresOf(empty, WIN) });
  t('AC4: a repo with no Phase 1 records is too few to judge on every criterion, not a pass',
    [j.verdict, j.checks.map((c) => c.verdict), j.checks[2].text], ['too few to judge', Array(6).fill('too few'), 'repeat parks: o__none has no Phase 1 records in the window, too few to judge']);
}

// ---- reading the records -------------------------------------------------------------------------------
{
  const root = scratch('phase1-');
  const state = join(root, 'state'), batch = join(root, 'batch');
  for (const d of [join(state, 'decider'), join(state, 'triage'), join(batch, 'triage')]) mkdirSync(d, { recursive: true });
  for (const f of ['2026-12-02T10-00-00-000Z.json', '2026-12-02T10-00-00-000Z.prompt.md', 'notes.json']) writeFileSync(join(state, 'decider', f), '{}');
  writeFileSync(join(state, 'decider.jsonl'), `${JSON.stringify({ at: iso(WIN.from), kind: 'repeat', ticket: 'R-1' })}\n`);
  writeFileSync(join(state, 'decisions.jsonl'), `${JSON.stringify({ id: 'x', at: iso(WIN.from), source: 'reconcile', ticket: 'T-1', chose: 'release' })}\n`);
  writeFileSync(join(state, 'stall-restart.jsonl'), [{ at: iso(WIN.from), key: 'W-1', kind: 'would-restart', stage: '4/9' }, { at: iso(WIN.from), key: 'W-2', kind: 'held', stage: '4/9' }].map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(join(state, 'not-now.jsonl'), `${JSON.stringify({ key: 'abc', ticket: 'P-1', cause: 'park', subject: 'q', question: 'q', at: iso(WIN.from), deadline: iso(WIN.from + DAY), by: 'person', inputs: {}, hash: 'h' })}\n`);
  writeFileSync(join(state, 'triage', 'A-1.json'), JSON.stringify({ model_calls: 3 }));
  writeFileSync(join(batch, 'triage', 'A-2.rules.json'), JSON.stringify({ model_calls: 0 }));
  writeFileSync(join(batch, 'triage', 'A-3.calls'), '2\n');
  writeFileSync(join(state, 'triage', 'A-4.json'), JSON.stringify({ lane: 'A' }));
  const r = M.gather({ slug: 'o__r', ledger: join(root, 'no-ledger'), states: [state, batch, state] });
  t('the decider sessions are its run records, by the time each is named for', r.sessions, [Date.parse('2026-12-02T10:00:00.000Z')]);
  t('the decider log, the decisions, the would-restarts (not held ones) and the put-offs are read from each state folder once',
    [r.log.length, r.decisions.length, r.restarts.map((x) => [x.key, x.verdict]), r.putOffs.flat().map((p) => p.ticket)], [1, 1, [['W-1', 'open']], ['P-1']]);
  t('a triage\'s calls are its record\'s, a rules record\'s or its calls file; one model call for a record from before calls were counted; none with no record',
    ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'].map((k) => M.triageCalls([state, batch], k)), [3, 0, 2, M.PRE_COUNT_CALLS, null]);
}

// A would-restart is wrong where its worker went on to finish the stage, right where a restart came first.
{
  const ev = (type, key, h, data = {}) => ({ type, key, at: iso(at(11, 2, h)), data });
  const flag = { key: 'W-1', stage: '4/9', at: at(11, 2, 10) };
  const finished = [ev('legacy_set', 'W-1', 9, { fields: { stage: '4/9' } }), ev('legacy_set', 'W-1', 11, { fields: { stage: '5/9' } })];
  const restarted = [ev('requeued', 'W-1', 11), ev('legacy_set', 'W-1', 12, { fields: { stage: '5/9' } })];
  t('a would-restart is judged by what its ticket did after it', [flagVerdict(finished, [], flag), flagVerdict(restarted, [], flag), flagVerdict(finished.slice(0, 1), [], flag)], ['false', 'real', 'open']);
}

// ---- the Gate 1 to 2 row, and AC2 and AC3 ---------------------------------------------------------------
const ROW = P.loadGates().find((g) => g.id === '1-2');
t('the Gate 1 to 2 row reads the Phase 1 exit metrics over 14 days against the baseline window',
  [ROW.metrics, ROW.window_days, ROW.baseline, ROW.next_gate, ROW.decision_blocked, ROW.admit.length, ROW.admit.includes('DS-1197')],
  [P.PHASE1, 14, { from: '2026-11-24', to: '2026-11-28' }, 'DS-1191', { 'DS-1155': 'D10', 'DS-1162': 'D7' }, 27, true]);
{
  const gate = { ...ROW, measured: ['A-1'], baseline: { from: '2026-11-02', to: '2026-11-06' }, admit: ['DS-1155', 'DS-1156'] };
  const times = new Map([['A-1', WIN.from]]);
  const read = (o) => (g) => ({ records: g.metrics === P.PHASE1 ? recs(o) : null, cycle: { s: 600, from: '--cycle' } });
  const calls = [];
  const jira = { get: () => ({ labels: [], text: 'h2. Verification\n* Unit: x' }), label: (key, op) => calls.push(`${op} ${key}`) };
  const asked = [];
  const ask = (g, rec) => { asked.push(rec.verdict); return { id: 1 }; };
  const pass = scratch('phase1-');
  P.stepGate({ gate, state: pass, mode: 'on', times, read: read(), jira, now: WIN.to, ask });
  const rec = P.readRec(pass, '1-2');
  t('AC2: every criterion met labels the admit list less a decision-blocked ticket, and the Gate 2 to 3 ticket',
    [rec.verdict, calls, rec.decision_blocked.map((b) => b.key), Object.keys(rec.metrics)], ['pass', ['add DS-1156', 'add DS-1191'], ['DS-1155'], ['o__r']]);
  const fail = scratch('phase1-');
  calls.length = 0;
  P.stepGate({ gate, state: fail, mode: 'on', times, read: read({ repeats: 30 }), jira, now: WIN.to, ask });
  const r2 = P.readRec(fail, '1-2');
  t('AC3: a missed criterion records a fail, writes the re-plan report and raises one needs-you item, labelling nothing',
    [r2.verdict, existsSync(P.reportPath(fail, '1-2')), asked, calls], ['fail', true, ['fail'], []]);
  const few = scratch('phase1-');
  const lines = P.stepGate({ gate, state: few, mode: 'on', times, read: read({ baseSessions: 0 }), jira, now: WIN.to, ask });
  t('too few to judge extends the window once, as for Gate 0 to 1', [P.readRec(few, '1-2').verdict ?? null, /extended once by 14 days/.test(lines[0])], [null, true]);
}

process.exit(fails ? 1 : 0);
