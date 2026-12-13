// suite: phase gate (a gate decided from its metrics once its tickets merged and its window passed, the admit, undo)
// layer: L2
// covers: desk/bin/phase-gate.mjs, desk/bin/gates.json
// phase-gate.mjs over fixture merge times and gate-report records, with a stubbed Jira: not merged, the
// window not yet passed, a pass and its admit (decision-blocked and Precondition tickets left out), the
// window extended once for too few waits, a fail with its report and one needs-you item, a second tick
// that changes nothing, dry, undo, a step killed mid-list, the gate's lock; then the step's CLI as the
// supervisor runs it and gate.mjs decide and undo, with a fake desk-jira.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../desk/bin/phase-gate.mjs';
import { tryLock, unlock } from '../desk/bin/dir-lock.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };
const DAY = 86_400_000;
const at = (d, h = 10) => new Date(2026, 10, d, h).getTime();
const iso = (ms) => new Date(ms).toISOString();

const GATE = {
  id: '0-1', measured: ['A-1', 'A-2'], window_days: 7, baseline: { from: '2026-11-02', to: '2026-11-06' },
  admit: ['B-1', 'B-2', 'B-3', 'B-4', 'B-5'], next_gate: 'G-2', decision_blocked: { 'B-3': 'D10', 'B-4': 'D7' }, on_fail: 'Re-plan.',
};

// Records as gate-report.mjs gather gives them: waits by class, and NOT PROGRESSING flags.
const waits = (from, n, cls, s) => Array.from({ length: n }, (_, i) => ({ at: from + i * 60_000, wait_s: s, caller: cls, repo: 'r', broker: 'on', priority: 'on' }));
const flags = (from, n, verdict) => Array.from({ length: n }, (_, i) => ({ key: `F-${i}`, stage: '3/9', at: from + i * 3_600_000, verdict }));
// Merged on Nov 10 and 11; the window is Nov 11 10:00 + 7 days.
const TIMES = new Map([['A-1', at(10)], ['A-2', at(11)]]);
const DUE = at(18, 11);
const records = ({ repair = 25, repairS = 30, standingS = 50, falseNow = 0 } = {}) => ({
  waits: [...waits(at(3), 25, 'standing', 60), ...waits(at(12), repair, 'repair', repairS), ...waits(at(12), 25, 'standing', standingS)],
  flags: [...flags(at(3), 10, 'false'), ...flags(at(13), falseNow, 'false')], unread: [], ledgerFrom: {},
});
const reader = (o) => { let n = 0; const read = () => { n += 1; return { records: records(o), cycle: { s: 600, from: '--cycle' } }; }; read.count = () => n; return read; };

// Jira: descriptions by key, label calls recorded.
const jiraOf = (desc = {}, labelled = []) => {
  const calls = [];
  return { calls, get: (key) => { calls.push(['get', key]); return { labels: labelled.includes(key) ? ['autopilot'] : [], text: desc[key] ?? 'h2. Verification\n* Unit: tests.' }; },
    label: (key, op) => { calls.push([op, key]); } };
};
const labels = (j) => j.calls.filter((c) => c[0] !== 'get').map((c) => `${c[0]} ${c[1]}`);
const asker = () => { const asked = []; const ask = (gate, rec) => { asked.push(rec.verdict); return { id: asked.length }; }; ask.asked = asked; return ask; };

// ---- merge times ------------------------------------------------------------------------------
t('a ticket merged is one a queue records merged_at for or the merge log records merged, at its last merge',
  [...P.mergeTimes({ tickets: [{ key: 'A-1', merged_at: iso(at(10)) }, { key: 'A-3' }], log: [{ event: 'merged', ticket: 'A-1', at: iso(at(12)) }, { event: 'claim', ticket: 'A-2', at: iso(at(12)) }] })],
  [['A-1', at(12)]]);
t('the machine-wide merge log counts only the gate repo\'s merges',
  [...P.mergeTimes({ log: [{ event: 'merged', ticket: 'A-1', at: iso(at(12)), repo: 'o/other' }, { event: 'merged', ticket: 'A-2', at: iso(at(12)), repo: 'o/mine' }], repo: 'o/mine' }).keys()], ['A-2']);
t('a gate runs only in its own repo', P.repoGates([{ id: 'a', repo: 'o/mine' }, { id: 'b', repo: 'o/other' }, { id: 'c' }], 'o/mine').map((g) => g.id), ['a', 'c']);
t('a ticket requeued for rework since its merge is not merged, whatever the merge log says',
  [...P.mergeTimes({ tickets: [{ key: 'A-1', merged_at: iso(at(10)), state: 'triaged' }, { key: 'A-2', merged_at: iso(at(10)), state: 'done' }], log: [{ event: 'merged', ticket: 'A-1', at: iso(at(10)) }] }).keys()], ['A-2']);

// ---- AC1 ------------------------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const read = reader(), jira = jiraOf();
  const lines = P.stepGate({ gate: GATE, state, mode: 'on', times: new Map([['A-1', at(10)]]), read, jira, now: DUE });
  t('AC1: a measured ticket not merged records no verdict and labels nothing', [P.readRec(state, '0-1').verdict ?? null, jira.calls.length, read.count()], [null, 0, 0]);
  t('AC1: it says which tickets it waits on, once', [lines, P.stepGate({ gate: GATE, state, mode: 'on', times: new Map([['A-1', at(10)]]), read, jira, now: DUE + 1 })],
    [['gate 0-1: waiting on 1 of 2 measured tickets to merge (A-2)'], []]);
}

// ---- AC2 ------------------------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const read = reader();
  const lines = P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read, jira: jiraOf(), now: at(15) });
  t('AC2: inside the window one line says when the gate is decided, waiting on nobody',
    lines, [`gate 0-1: decided after ${new Date(at(18)).toISOString().replace(/\.\d+Z$/, 'Z')} (7 days after the last merge, A-2); waiting on nobody`]);
  t('AC2: the next tick says nothing more, reads no metrics and records no verdict',
    [P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read, jira: jiraOf(), now: at(16) }), read.count(), P.readRec(state, '0-1').verdict ?? null], [[], 0, null]);
}

// ---- AC3, AC4, AC5, AC6, AC9 ------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const desc = {
    'B-2': 'h2. Outcome\nx\n\nh2. Verification\n* Precondition: Legal supplies the wording.\n* Unit: x',
    'B-3': 'h2. Decisions\n* 2026-11-29 Jim: D10 is open.\n\nh2. Verification\n* Unit: x',
    'B-4': 'h2. Decisions\n* 2026-11-29 Ben: D7 decided, the second option.\n\nh2. Verification\n* Unit: x',
  };
  const jira = jiraOf(desc, ['B-5']);
  const ask = asker();
  const lines = P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE, ask });
  const rec = P.readRec(state, '0-1');
  t('AC3: every criterion met with 20 or more waits a class records a pass', [rec.verdict, rec.checks.map((c) => c.verdict)], ['pass', ['pass', 'pass', 'pass']]);
  t('AC3: the verdict records each metric with its threshold',
    [rec.metrics.repair_lock_wait_p90_s.value, rec.metrics.repair_lock_wait_p90_s.threshold, rec.metrics.standing_lock_wait_p90_s.threshold, rec.metrics.false_stalls_per_day.value, rec.metrics.false_stalls_per_day.threshold > 0],
    [30, 600, 60, 0, true]);
  t('AC4: the admit list and the next gate ticket are labelled, one already carrying it left as it is', labels(jira), ['add B-1', 'add B-4', 'add G-2']);
  t('AC4: B-5 is recorded as already labelled, not added', rec.admit['B-5'].status, 'already');
  t('AC5, AC6: a Precondition ticket and an undecided decision-blocked ticket are not labelled, and the verdict lists them',
    rec.decision_blocked.map((b) => [b.key, b.why, b.decision ?? null]), [['B-2', 'precondition', null], ['B-3', 'decision', 'D10']]);
  t('AC5: a decision-blocked ticket whose Decisions say Ben decided it is labelled', rec.admit['B-4'].status, 'labelled');
  t('a pass raises no needs-you item', ask.asked, []);
  t('the tick says the pass and each label', lines.filter((l) => /PASS|: labelled /.test(l)).length, 4);
  const again = P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE + DAY, ask });
  t('AC9: a second tick makes no second verdict, label or item', [again, labels(jira).length, ask.asked.length, P.readRec(state, '0-1').decided_at], [[], 3, 0, rec.decided_at]);
}

// A label that fails is tried again next tick, and only it.
{
  const state = scratch('phase-gate-');
  let down = true;
  const jira = jiraOf();
  const label = jira.label;
  jira.label = (key, op) => { if (down && key === 'B-1') throw new Error('Jira 503'); label(key, op); };
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE });
  down = false;
  const lines = P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE + 1 });
  t('a label Jira refused is tried again the next tick, alone', [lines, labels(jira).filter((l) => l === 'add B-1').length], [['gate 0-1: labelled B-1 autopilot'], 1]);
}

// A step killed mid-list never leaves a label its record does not own.
{
  const state = scratch('phase-gate-');
  const jira = jiraOf(), seen = [];
  const label = jira.label;
  jira.label = (key, op) => { const r = P.readRec(state, '0-1'); seen.push([key, r.verdict, r.admit?.[key]?.status]); label(key, op); };
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE });
  t('the verdict and a labelling status are saved before each label is written', seen[0], ['B-1', 'pass', 'labelling']);
  const killed = scratch('phase-gate-');
  mkdirSync(join(killed, 'gates'), { recursive: true });
  writeFileSync(P.recPath(killed, '0-1'), JSON.stringify({ verdict: 'pass', mode: 'on', decided_at: iso(DUE), admit: { 'B-1': { status: 'labelling' } } }));
  const j2 = jiraOf({}, ['B-1']);
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state: killed, mode: 'on', times: TIMES, read: reader(), jira: j2, now: DUE + 1 });
  t('a label a killed step wrote is the gate\'s on the next tick, and undo removes it',
    [P.readRec(killed, '0-1').admit['B-1'].status, P.undo({ gate: GATE, state: killed, jira: j2, now: DUE + 2 }).includes('gate 0-1: removed autopilot from B-1')], ['labelled', true]);
  // The ticket gains a Precondition, or the row goes to dry, before the next tick: the label stays the gate's.
  const s = scratch('phase-gate-');
  mkdirSync(join(s, 'gates'), { recursive: true });
  writeFileSync(P.recPath(s, '0-1'), JSON.stringify({ verdict: 'pass', mode: 'on', decided_at: iso(DUE), admit: { 'B-1': { status: 'labelling' } } }));
  const j3 = jiraOf({ 'B-1': 'h2. Verification\n* Precondition: x' }, ['B-1']);
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state: s, mode: 'on', times: TIMES, read: reader(), jira: j3, now: DUE + 1 });
  t('a label a killed step wrote stays the gate\'s when the next tick finds the ticket blocked, and undo removes it',
    [P.readRec(s, '0-1').admit['B-1'].status, P.undo({ gate: GATE, state: s, jira: j3, now: DUE + 2 }).includes('gate 0-1: removed autopilot from B-1')], ['blocked', true]);
  const dryRec = { verdict: 'pass', admit: { 'B-1': { status: 'labelling' } } };
  P.admit({ gate: { ...GATE, decision_blocked: {} }, rec: dryRec, mode: 'dry', jira: jiraOf({}, ['B-1']), now: DUE + 1 });
  t('and a dry pass over it keeps it the gate\'s', [dryRec.admit['B-1'].status, P.ownLabel(dryRec.admit['B-1'])], ['would-label', true]);
}

// Step and undo each hold the gate's lock.
{
  const state = scratch('phase-gate-');
  tryLock(P.lockPath(state, '0-1'));
  const tryStep = () => { try { return P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader(), jira: jiraOf(), now: DUE, lockWaitMs: 0 }); } catch (e) { return /is held by pid/.test(e.message) ? 'held' : e.message; } };
  const tryUndo = () => { try { return P.undo({ gate: GATE, state, jira: jiraOf(), now: DUE, lockWaitMs: 0 }); } catch (e) { return /is held by pid/.test(e.message) ? 'held' : e.message; } };
  t('while the gate\'s lock is held, neither step nor undo reads or writes its record', [tryStep(), tryUndo(), P.readRec(state, '0-1').verdict ?? null], ['held', 'held', null]);
  unlock(P.lockPath(state, '0-1'));
  tryStep();
  t('once it is free the step runs', P.readRec(state, '0-1').verdict, 'pass');
}

// ---- DS-1655 AC3: a row's requires, its unread criteria and its window rule ----------------------------
{
  // lock-order in shadow for the whole window: the lease log's would-serve lines say so.
  const shadow = Array.from({ length: 30 }, (_, i) => ({ key: 'lock-order', at: at(12) + i * 3_600_000, value: 'shadow', source: 'would-serve' }));
  const readShadow = () => ({ records: { ...records(), seen: shadow, levers: {} }, cycle: { s: 600, from: '--cycle' } });
  const row = { ...GATE, repo: 'o/r', requires: { machine: { 'lock-order': 'fifo-repair-bounded' } } };
  const state = scratch('phase-gate-'), jira = jiraOf(), ask = asker();
  const lines = P.stepGate({ gate: row, state, mode: 'on', times: TIMES, read: readShadow, jira, now: DUE, ask });
  t('AC3: a row requiring lock-order fifo-repair-bounded over a shadow window is not yet measurable, citing the shadow lines, and records nothing',
    [lines.length, /not yet measurable: machine lock-order was not fifo-repair-bounded for the whole window: 30 would-serve lines .* record shadow; no verdict is recorded$/.test(lines[0]), P.readRec(state, '0-1').verdict ?? null, P.readRec(state, '0-1').extended ?? null, ask.asked, labels(jira)],
    [1, true, null, null, [], []]);
  t('AC3: said once', P.stepGate({ gate: row, state, mode: 'on', times: TIMES, read: readShadow, jira, now: DUE + 1, ask }), []);
  // Bounded from the last line before the window (it starts Nov 11 10:00) and on every line in it.
  const bounded = [{ key: 'lock-order', at: at(11, 9), value: 'fifo-repair-bounded', source: 'wait' }, ...shadow.map((x) => ({ ...x, value: 'fifo-repair-bounded', source: 'wait' }))];
  t('the same row over a window of bounded-order lines is judged', P.decide({ gate: row, times: TIMES, now: DUE, read: () => ({ records: { ...records(), seen: bounded, levers: {} }, cycle: { s: 600, from: '--cycle' } }) }).verdict, 'pass');
  t('a criterion desk does not measure leaves the gate not yet measurable',
    P.decide({ gate: { ...GATE, criteria: [...GATE.criteria ?? [], 'real hangs unseen equal 0'] }, times: TIMES, now: DUE, read: reader() }).why, 'not yet measurable: desk does not measure "real hangs unseen equal 0"');
  const ruled = { ...GATE, window_rule: 'starts at the later of the last measured ticket\'s install and the first worker start after the 2026-11-13 usage pause; usage-paused intervals excluded; extends until the window holds 7 active days' };
  t('a window rule waits while its pause is open', P.decide({ gate: ruled, times: TIMES, now: DUE, read: reader(), activity: { pauses: [{ from: at(13, 6), to: Infinity }], spawns: [], installs: [at(11, 12)] } }).why,
    'the 2026-11-13 usage pause has not ended');
  const act = { pauses: [{ from: at(13, 6), to: at(14, 1) }], spawns: [at(13, 8), at(14, 2)], installs: [at(11, 12)] };
  t('a window rule starts at the first worker start after the pause and runs 7 active days',
    P.decide({ gate: ruled, times: TIMES, now: at(16), read: reader(), activity: act }).until, at(21, 2));
  // Its waits are all from Nov 12, before the window: too few, so it is extended by 7 active days, and a
  // pause in the extension, even one that starts after the extension was recorded, moves its end on.
  const later = { ...act, pauses: [...act.pauses, { from: at(22), to: at(23) }] };
  const ext = P.decide({ gate: ruled, times: TIMES, now: at(21, 3), read: reader(), activity: later });
  t('a window rule that leaves out pauses is extended by active time', [ext.kind, ext.until, ext.active_ms], ['extend', at(29, 2), 7 * DAY]);
  const rec = { extended: { from: at(11), until: ext.until, active_ms: ext.active_ms } };
  t('the extension\'s end is worked out afresh from the pauses', P.windowOf(ruled, at(11), rec, { ...later, pauses: [...later.pauses, { from: at(25), to: at(26) }] }).to, at(30, 2));
  const bounds = { ...GATE, criteria: ['repair lock wait p90 under one pass cycle, bounded-order lines only'] };
  t('the repair metric is the waits its check judged: bounded-order lines only, none here',
    P.judge(bounds, records(), { name: 'current', from: at(11), to: at(18) }, { s: 600 }).metrics.repair_lock_wait_p90_s, { value: null, waits: 0, threshold: 600, rule: 'under one pass cycle, bounded-order lines only' });
}

// ---- AC7, AC8 -------------------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const jira = jiraOf(), ask = asker();
  const lines = P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repair: 5 }), jira, now: DUE, ask });
  const rec = P.readRec(state, '0-1');
  t('AC7: a class with fewer than 20 waits extends the window once by window_days and says so',
    [rec.verdict ?? null, rec.extended.until, lines.length, /extended once by 7 days/.test(lines[0]), /waiting on nobody/.test(lines[0])], [null, at(25), 1, true, true]);
  t('AC7: inside the extension it waits', P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repair: 5 }), jira, now: at(20) }).length, 1);
  const after = P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repair: 5 }), jira, now: at(25, 11), ask });
  const r2 = P.readRec(state, '0-1');
  t('AC8: still too few after the extension is a fail with a re-plan report and one needs-you item, and nothing labelled',
    [r2.verdict, existsSync(P.reportPath(state, '0-1')), ask.asked, labels(jira), after.some((l) => /needs-you item 1/.test(l))], ['fail', true, ['fail'], [], true]);
}
{
  // Extended, then A-2 goes round again and merges after the extension ended: a new window, not a fail.
  const state = scratch('phase-gate-');
  const ask = asker();
  P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repair: 5 }), jira: jiraOf(), now: DUE, ask });
  const remerged = new Map([['A-1', at(10)], ['A-2', at(26)]]);
  const lines = P.stepGate({ gate: GATE, state, mode: 'on', times: remerged, read: reader({ repair: 5 }), jira: jiraOf(), now: at(26, 11), ask });
  const rec = P.readRec(state, '0-1');
  t('a re-merge after an extension starts a full window: no verdict, the old extension dropped',
    [rec.verdict ?? null, rec.extended ?? null, ask.asked, lines.length === 1 && /7 days after the last merge, A-2/.test(lines[0])], [null, null, [], true]);
  P.stepGate({ gate: GATE, state, mode: 'on', times: remerged, read: reader({ repair: 5 }), jira: jiraOf(), now: at(33, 11), ask });
  t('and that window can still be extended once', [P.readRec(state, '0-1').verdict ?? null, P.readRec(state, '0-1').extended?.until], [null, at(40)]);
}
{
  const state = scratch('phase-gate-');
  const jira = jiraOf(), ask = asker();
  P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repairS: 900 }), jira, now: DUE, ask });
  const rec = P.readRec(state, '0-1');
  const report = readFileSync(P.reportPath(state, '0-1'), 'utf8');
  t('AC8: a missed criterion is a fail, its report naming the criterion and the rule\'s recommendation',
    [rec.verdict, rec.checks[0].verdict, /repair lock wait p90 15\.0m is not under one cycle/.test(report), report.includes('Re-plan.'), ask.asked.length, labels(jira)], ['fail', 'fail', true, true, 1, []]);
  P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader({ repairS: 900 }), jira, now: DUE + DAY, ask });
  t('AC9: a fail is told once', ask.asked.length, 1);
  const real = P.failAsk(GATE, rec, state, DUE);
  const asks = JSON.parse(readFileSync(join(state, 'asks.json'), 'utf8')).asks;
  t('the fail\'s needs-you item carries the recommendation and the full contract',
    [real.added, asks[0].recommendation, Boolean(asks[0].blocked && asks[0].why_you && asks[0].if_silent)], [true, 'Re-plan.', true]);
}

// ---- AC10 -----------------------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const jira = jiraOf({ 'B-2': 'h2. Verification\nPrecondition: x' }), ask = asker();
  const lines = P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'dry', times: TIMES, read: reader(), jira, now: DUE, ask });
  const rec = P.readRec(state, '0-1');
  t('AC10: dry records the verdict and the would-label list, and writes nothing to Jira',
    [rec.verdict, rec.mode, rec.would_label, labels(jira), /dry/.test(lines[0])], ['pass', 'dry', ['B-1', 'B-3', 'B-4', 'B-5', 'G-2'], [], true]);
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'dry', times: TIMES, read: reader({ repairS: 900 }), jira, now: DUE + 1, ask });
  t('AC10: a dry verdict is not decided again', P.readRec(state, '0-1').verdict, 'pass');
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE + 2, ask });
  t('once the row is on, the dry pass is admitted as recorded', labels(jira), ['add B-1', 'add B-3', 'add B-4', 'add B-5', 'add G-2']);
  const failState = scratch('phase-gate-');
  P.stepGate({ gate: GATE, state: failState, mode: 'dry', times: TIMES, read: reader({ repairS: 900 }), jira: jiraOf(), now: DUE, ask });
  t('a dry fail raises no needs-you item', ask.asked, []);
}

// ---- AC11 -----------------------------------------------------------------------------------------
{
  const state = scratch('phase-gate-');
  const jira = jiraOf({}, ['B-5']);
  P.stepGate({ gate: { ...GATE, decision_blocked: {} }, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE });
  const before = labels(jira).length;
  const lines = P.undo({ gate: GATE, state, jira, now: DUE + 1 });
  const log = readFileSync(P.undoLog(state, '0-1'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).key);
  t('AC11: undo removes only the labels the step added, B-5 kept', labels(jira).slice(before), ['remove B-1', 'remove B-2', 'remove B-3', 'remove B-4', 'remove G-2']);
  t('AC11: each removal is logged and said', [log, lines.length], [['B-1', 'B-2', 'B-3', 'B-4', 'G-2'], 5]);
  t('AC11: an undone gate never labels again, and a second undo removes nothing',
    [P.stepGate({ gate: GATE, state, mode: 'on', times: TIMES, read: reader(), jira, now: DUE + 2 }), P.undo({ gate: GATE, state, jira, now: DUE + 3 })],
    [[], ['gate 0-1: no label the step added is left to remove']]);
}

// ---- sections -------------------------------------------------------------------------------------
t('a markdown Verification heading and a bulleted Precondition line count too',
  P.blockedWhy(GATE, 'B-1', '## Verification\n\n- Precondition: Ben supplies X')?.why, 'precondition');
t('a Precondition line later in Verification does not block', P.blockedWhy(GATE, 'B-1', 'h2. Verification\n* Unit: x\n* Precondition: y'), null);
t('a wiki numbered Precondition item (desk-jira writes 1. as #) blocks, read as an item and not a heading',
  P.blockedWhy(GATE, 'B-1', 'h2. Outcome\nx\n\nh2. Verification\n# Precondition: Legal supplies copy\n# Unit: x')?.why, 'precondition');
t('gate-advance reads off, dry and on, and anything else is on', ['off', 'DRY', ['on'], 'maybe', null].map(P.gateMode), ['off', 'dry', 'on', 'on', 'on']);
t('gates.json holds Gate 0 to 1 with its admit list, next gate and an empty decision-blocked list',
  (({ id, measured, admit, next_gate, decision_blocked, window_days }) => [id, measured.length, admit.length, next_gate, decision_blocked, window_days])(P.loadGates().find((g) => g.id === '0-1')),
  ['0-1', 22, 43, 'DS-1190', {}, 7]);

// ---- the step as the supervisor runs it, with a fake desk-jira on PATH ---------------------------------
{
  const root = scratch('phase-gate-cli-');
  const bin = join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'desk-jira'), `#!/bin/sh\necho "$*" >> "${root}/jira.calls"\nif [ "$1" = get ]; then printf '%s\\n' '{"fields":{"labels":["x"],"description":"h2. Verification\\n* Unit: y"}}'; fi\n`);
  chmodSync(join(bin, 'desk-jira'), 0o755);
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const prev = process.env.PATH;
  process.env.PATH = env.PATH;
  t('deskJira reads labels and the description, and labels through desk-jira', [P.deskJira.get('B-1'), (P.deskJira.label('B-1', 'add'), readFileSync(join(root, 'jira.calls'), 'utf8'))],
    [{ labels: ['x'], text: 'h2. Verification\n* Unit: y' }, 'get B-1 --json\nlabels B-1 add autopilot\n']);
  process.env.PATH = prev;
  // Every measured ticket merged long ago in the merge log, no lock waits: the first tick extends once.
  const gates = P.loadGates();
  const mergeLog = join(root, 'merges.jsonl');
  writeFileSync(mergeLog, gates[0].measured.map((k) => JSON.stringify({ event: 'merged', ticket: k, at: '2026-11-01T00:00:00Z', repo: 'bigbenjoman/desk-skills', pr: 1 })).join('\n'));
  const state = join(root, 'state');
  const run = () => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'phase-gate.mjs'), 'step', '--json'], {
    encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: join(root, 'home'), DESK_CONFIG_ROOT: join(root, 'cfg'), DESK_REPO_OVERRIDE: 'bigbenjoman/desk-skills', DESK_AUTOPILOT_STATE: state,
      DESK_MERGE_LOG: mergeLog, DESK_LEASE_DIR: join(root, 'leases'), DESK_QUEUE: join(root, 'queue.json') } });
  const first = run();
  let out;
  try { out = JSON.parse(first.stdout).lines; } catch { out = [`no JSON: status ${first.status} ${first.signal ?? ''} ${String(first.stderr).slice(-400)}`]; }
  const lineOf = (id) => out.filter((l) => l.startsWith(`gate ${id}:`));
  t('the supervisor\'s step prints its lines as JSON: too few waits extends the window once', lineOf('0-1').length === 1 && /extended once/.test(lineOf('0-1')[0]) ? 'extended' : out, 'extended');
  t('the next gate waits on its own measured tickets', lineOf('1-2').length === 1 && /^gate 1-2: waiting on 43 of 43 measured tickets/.test(lineOf('1-2')[0]) ? 'waiting' : out, 'waiting');
  t('the step wrote the gate\'s record in the state folder', Boolean(JSON.parse(readFileSync(join(state, 'gates', '0-1.json'), 'utf8')).extended), true);
  t('nothing was asked of Jira before a verdict', readFileSync(join(root, 'jira.calls'), 'utf8').split('\n').filter(Boolean).length, 2);
  // gate.mjs decide and undo, as a person runs them: dispatched to phase-gate.mjs.
  const gateCli = (...args) => spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'gate.mjs'), ...args], {
    encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: join(root, 'home'), DESK_CONFIG_ROOT: join(root, 'cfg'), DESK_REPO_OVERRIDE: 'bigbenjoman/desk-skills', DESK_AUTOPILOT_STATE: state,
      DESK_MERGE_LOG: mergeLog, DESK_LEASE_DIR: join(root, 'leases'), DESK_QUEUE: join(root, 'queue.json') } });
  const nosuch = gateCli('decide', 'nosuch');
  const dry = gateCli('decide', '0-1', '--dry');
  const undone = gateCli('undo', '0-1');
  t('gate.mjs decide, decide --dry and undo reach phase-gate.mjs',
    [nosuch.status, /no gate nosuch/.test(nosuch.stderr), dry.status, /^gate 0-1: /.test(dry.stdout), /would label \(44\)/.test(dry.stdout), undone.status, undone.stdout.trim()],
    [2, true, 0, true, true, 0, 'gate 0-1: no verdict recorded, nothing to undo']);
  const other = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'phase-gate.mjs'), 'step', '--json'], {
    encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: join(root, 'home'), DESK_CONFIG_ROOT: join(root, 'cfg'), DESK_REPO_OVERRIDE: 'acme/widgets',
      DESK_AUTOPILOT_STATE: join(root, 'other'), DESK_MERGE_LOG: mergeLog, DESK_LEASE_DIR: join(root, 'leases'), DESK_QUEUE: join(root, 'queue.json') } });
  const inBatch = spawnSync(process.execPath, [join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'gate.mjs'), 'decide', '0-1'], {
    encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: join(root, 'home'), DESK_CONFIG_ROOT: join(root, 'cfg'), DESK_REPO_OVERRIDE: 'bigbenjoman/desk-skills',
      DESK_AUTOPILOT_STATE: join(state, 'batches', 'b1'), DESK_MERGE_LOG: mergeLog, DESK_LEASE_DIR: join(root, 'leases'), DESK_QUEUE: join(root, 'queue.json') } });
  t('a gate command run inside a named batch uses the repo\'s gate record, not the batch\'s',
    [inBatch.status, /^gate 0-1: FAIL/m.test(inBatch.stdout), P.readRec(state, '0-1').verdict, existsSync(join(state, 'batches', 'b1', 'gates'))], [0, true, 'fail', false]);
  t('another repo\'s supervisor decides no gate of this one', [other.stdout.trim(), existsSync(join(root, 'other', 'gates'))], ['{"lines":[]}', false]);
}

process.exit(fails ? 1 : 0);
