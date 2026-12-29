#!/usr/bin/env node
// Phase gates: once every ticket a gate measures has merged and its window has elapsed, the gate is
// decided from its metrics, and a pass admits the next phase by adding the autopilot label, which
// standing intake then admits. The supervisor runs `step` each tick, before intake.
//
//   node phase-gate.mjs step [--json]        every gate in gates.json, under config §3b gate-advance
//   node phase-gate.mjs decide <id> [--dry]  one gate now; --dry prints the verdict it would record (as
//                                            if decided now while it is not due) and the would-label
//                                            list, and writes nothing
//   node phase-gate.mjs undo <id>            remove only the labels the step added, logging each
//   gate.mjs decide … / gate.mjs undo …      the same
//
// The gates are rows of gates.json beside this file: the measured tickets, window_days, the baseline,
// the admit list, the next gate ticket and decision_blocked ({ <ticket>: <decision id> }). Each gate's
// record is <state>/gates/<id>.json; a fail also writes the re-plan report <state>/gates/<id>.md, and
// undo appends one line per removal to <state>/gates/<id>.log.
//
// A ticket merged is one the repo's queues record merged_at for, or the merge log records merged; the
// window runs window_days from the last of those merges. A window that elapses with a caller class short
// of MIN_WAITS waits (or any other criterion too few to judge) is extended once by window_days; still
// too few after that is a fail. gate-advance `off` reads nothing, `dry` records the verdict and the
// would-label list and writes neither Jira nor a needs-you item, and `on` (unset) labels on a pass and
// raises one needs-you item on a fail. A verdict is recorded once; a dry verdict is admitted from as
// recorded once the row is `on`. A "phase2-exit" gate is decided on the tick after the first that finds
// its window over, so the passes between have recorded that window's last merges and parks. A ticket is
// never labelled while it is decision-blocked with no Decisions line saying Ben decided it, or while its
// Verification starts with a Precondition line.
//
// A row may name a baseline figure an earlier gate's record saved, for a baseline whose records are no longer
// kept: `saved_baseline`, { standing_lock_wait_p90_s: { value, waits, gate } } (gate-report.mjs savedWait).
//
// A row may also carry `requires` (machine rows, levers and config rows that must be in force for the
// whole window), `window_rule` (where its window starts and how long it runs, in active days) and
// criteria beyond gate 0 to 1's (gate-conditions.mjs). A window whose requirements were not in force,
// or a criterion desk does not measure, is not yet measurable: no verdict is recorded and it is said
// once.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import * as C from './gate-conditions.mjs';
import * as G from './gate-report.mjs';
import * as P1 from './phase1-metrics.mjs';
import * as P2 from './phase2-metrics.mjs';
import { rangeWindow } from './cache-report.mjs';
import { repoTickets } from './batches.mjs';
import { reworked } from './batch-state.mjs';
import { sections } from './desk-design.mjs';
import { readLog } from './merge-log.mjs';
import { maintDir } from './maintenance.mjs';
import { readReleases } from './release-watch.mjs';
import { addAsk } from './asks.mjs';
import { withDirLock, writeTextAtomic } from './dir-lock.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const GATES_FILE = join(HERE, 'gates.json');
export const LABEL = 'autopilot';
export const MODES = Object.freeze(['off', 'dry', 'on']);
export const DEFAULT_MODE = 'on';
const DAY_MS = 86_400_000;

export function gateMode(raw) {
  const v = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase();
  return MODES.includes(v) ? v : DEFAULT_MODE;
}

export function loadGates(file = GATES_FILE) {
  const g = JSON.parse(readFileSync(file, 'utf8'))?.gates;
  if (!Array.isArray(g)) throw new Error(`${file} has no gates list`);
  return g;
}

// ---- merges and the window -----------------------------------------------------------------------
// Each ticket's last merge in ms, from queue tickets' merged_at and the merge log's merged events (the
// log is machine-wide: only `repo`'s, where one is given). A queue ticket gone round again since its
// merge (batch-state.mjs reworked) has not merged its current work, so it is not merged at all.
export function mergeTimes({ tickets = [], log = [], repo = null }) {
  const out = new Map();
  const note = (key, at) => { const ms = Date.parse(at ?? ''); if (key && Number.isFinite(ms) && !(out.get(key) >= ms)) out.set(key, ms); };
  for (const t of tickets) note(t.key, t.merged_at);
  for (const e of log) if (e?.event === 'merged' && (!repo || e.repo === repo)) note(e.ticket, e.at);
  for (const t of tickets) if (reworked(t)) out.delete(t.key);
  return out;
}

// { missing: [keys not merged], last: ms | null, lastKey }
export function merged(gate, times) {
  const missing = gate.measured.filter((k) => !times.has(k));
  let last = null, lastKey = null;
  for (const k of gate.measured) if (times.has(k) && !(last >= times.get(k))) { last = times.get(k); lastKey = k; }
  return { missing, last, lastKey };
}

// The extension recorded for the window that starts at `last`, or null: a later merge (a ticket that
// went round again) starts a new window, which the old extension does not cover.
export const extensionOf = (rec, last) => (rec.extended && rec.extended.from === last ? rec.extended : null);
// The window from the last merge `last`: window_days long, or as the row's window_rule gives it from the
// repo's `activity` (activityFor), where `to` is Infinity while a pause it reaches is open and
// { unstarted: why } stands for a window that has not started. An extension under a rule that leaves out
// usage pauses is `active_ms` more active time, its end worked out afresh from the pauses each time.
export function windowOf(gate, last, rec = {}, activity = null) {
  const ext = extensionOf(rec, last);
  if (!gate.window_rule) return { name: 'current', from: last, to: ext?.until ?? last + gate.window_days * DAY_MS };
  const rule = C.windowRule(gate.window_rule);
  const w = C.ruleWindow(rule, last, activity ?? {}, gate.window_days);
  if (w.unstarted) return { name: 'current', ...w };
  const to = w.to ?? Infinity;
  const extTo = !ext ? null : ext.active_ms != null && rule.excludePauses ? (to === Infinity ? to : C.activeUntil(to, ext.active_ms, activity?.pauses ?? []) ?? Infinity) : ext.until;
  return { name: 'current', from: w.from, to: extTo ?? to };
}
// The extension a window `w` that is too few to judge gets: window_days more, as active time under a rule
// that leaves out usage pauses. -> { until, active_ms? }, `until` Infinity while a pause it reaches is open.
function extensionFor(gate, w, activity = null) {
  const ms = gate.window_days * DAY_MS;
  if (!gate.window_rule || !C.windowRule(gate.window_rule).excludePauses) return { until: w.to + ms };
  return { until: C.activeUntil(w.to, ms, activity?.pauses ?? []) ?? Infinity, active_ms: ms };
}
export const baselineOf = (gate) => rangeWindow('baseline', `${gate.baseline.from}..${gate.baseline.to}`);

// The standing lock wait a row's `saved_baseline` gives in place of its baseline's days, or `st`, theirs.
const standingBase = (gate, st) => {
  const saved = gate.saved_baseline?.standing_lock_wait_p90_s;
  return saved ? G.savedWait(saved) : st;
};

// The gate's figures and metrics over `w`: { checks, verdict, metrics, baseline }. A "phase1-exit" or
// "phase2-exit" gate's metrics are its repo's (phase1-metrics.mjs, phase2-metrics.mjs), by slug.
export const PHASE1 = 'phase1-exit';
export const PHASE2 = 'phase2-exit';
export function judge(gate, records, w, cycle) {
  const base = baselineOf(gate);
  if (!base) throw new Error(`gate ${gate.id}: its baseline ${gate.baseline?.from}..${gate.baseline?.to} is not a range of days`);
  if (gate.metrics === PHASE1) {
    const grace = cycle.s * 1000;
    const j = P1.judge({ slug: records.slug, baseline: P1.figuresOf(records, base, grace), current: P1.figuresOf(records, w, grace) });
    return { ...j, baseline: { from: base.from, to: base.to } };
  }
  if (gate.metrics === PHASE2) {
    const was = P2.figuresOf(records, base);
    const j = P2.judge({ slug: records.slug, baseline: { ...was, standing: standingBase(gate, was.standing) }, current: P2.figuresOf(records, w) });
    return { ...j, baseline: { from: base.from, to: base.to } };
  }
  const rules = C.criteriaRules(gate.criteria);
  const baseline = G.figuresOf(records, base), current = G.figuresOf(records, w);
  baseline.locks.all.classes.standing = standingBase(gate, baseline.locks.all.classes.standing);
  const holdRange = rules.hold ? rangeWindow('hold', `${rules.hold.from}..${rules.hold.to}`) : null;
  const g = G.gate({ baseline, current, cycleS: cycle.s, rules, holdRef: holdRange ? G.figuresOf(records, holdRange) : null });
  const cls = current.locks.all.classes, was = baseline.locks.all.classes;
  const cut = rules.cut ?? G.FALSE_STALL_CUT;
  const rate = (s) => (rules.perSpells ? s.per100 : s.perDay);
  const metrics = {
    repair_lock_wait_p90_s: { value: g.repair.p90, waits: g.repair.n, threshold: cycle.s, rule: `under one pass cycle${rules.boundedOnly ? ', bounded-order lines only' : ''}` },
    standing_lock_wait_p90_s: G.standingMetric(cls.standing, was.standing),
    [rules.perSpells ? 'false_stalls_per_100_spells' : 'false_stalls_per_day']: { value: rate(current.stalls), open: current.stalls.open,
      threshold: rate(baseline.stalls) == null ? null : rate(baseline.stalls) * (1 - cut), baseline: rate(baseline.stalls), rule: `down at least ${Math.round(cut * 100)}% on the baseline` },
    ...(rules.hold ? { standing_hold_p50_s: { value: current.holds.standing.p50, runs: current.holds.standing.n, rule: `up at most ${Math.round(rules.hold.maxUp * 100)}% on ${rules.hold.from}..${rules.hold.to}` } } : {}),
  };
  // A row that requires something not in force for the whole window, or names a criterion desk does not
  // measure, gives no pass or fail.
  const req = gate.requires ? G.requiresOf(gate, records, w) : null;
  const blocked = [
    ...(req && !req.met ? [{ name: 'requires', verdict: G.UNMEASURABLE, text: `not yet measurable: ${req.lines.filter((l) => l.includes(' was not ')).join('; ')}` }] : []),
    ...rules.unknown.map((c) => ({ name: 'criterion', verdict: G.UNMEASURABLE, text: `not yet measurable: desk does not measure "${c}"` })),
  ];
  const checks = [...g.checks, ...blocked];
  return { verdict: G.verdictOf(checks), checks, metrics, baseline: { from: base.from, to: base.to }, ...(req ? { requires: req.lines } : {}) };
}

// What the gate is at `now`, from its record `rec`: { kind: off | undone | decided | unmerged | unstarted | waiting | closing | unmeasurable | extend | verdict, … }.
// `read(gate, window)` gives the records and cycle (gate-report.mjs gather and cycleOf), read only once the window has elapsed.
// `activity` is the repo's pauses and worker starts a window_rule reads (gate-report.mjs repoActivity).
export function decide({ gate, times, rec = {}, now = Date.now(), read, activity = null }) {
  if (rec.undone) return { kind: 'undone' };
  if (rec.verdict) return { kind: 'decided' };
  const m = merged(gate, times);
  if (m.missing.length) return { kind: 'unmerged', ...m };
  const w = windowOf(gate, m.last, rec, activity);
  if (w.unstarted) return { kind: 'unstarted', why: w.unstarted, ...m };
  if (now < w.to) return { kind: 'waiting', until: w.to, ...m };
  // The gate runs before its tick's passes, which record what the window's last minutes held.
  if (gate.metrics === PHASE2 && rec.closed !== w.to) return { kind: 'closing', closed: w.to, ...m };
  const { records, cycle } = read(gate, w);
  const j = judge(gate, records, w, cycle);
  // Not yet measurable is no verdict: nothing is recorded, and the window is not extended for it.
  if (j.verdict === G.UNMEASURABLE) return { kind: 'unmeasurable', why: j.checks.filter((c) => c.verdict === G.UNMEASURABLE).map((c) => c.text).join('; '), ...m };
  if (j.verdict === 'too few to judge' && !extensionOf(rec, m.last)) {
    const why = j.checks.filter((c) => c.verdict === 'too few').map((c) => c.text).join('; ');
    return { kind: 'extend', ...extensionFor(gate, w, activity), why, ...m };
  }
  const verdict = j.verdict === 'pass' ? 'pass' : 'fail';
  return { kind: 'verdict', ...j, ...m, verdict, window: { from: w.from, to: w.to }, cycle,
    ...(j.verdict === 'too few to judge' ? { why: 'too few to judge after the window was extended once' } : {}) };
}

// ---- Jira: who may be labelled ---------------------------------------------------------------------
// The lines of `text`'s section `name`, as desk-design.mjs sections splits it (in wiki text `# item` is a
// numbered item, not a heading).
const sectionLines = (text, name) => sections(text).find((s) => s.name.toLowerCase() === name.toLowerCase())?.lines.map((l) => l.text) ?? [];
const bare = (l) => l.replace(/^\s*(?:[*#-]+|\d+[.)])\s*/, '').trim();

// Why ticket `key` (its description `text`) is not labelled, or null: its Verification starts with a
// Precondition line, or the gate lists it as decision-blocked and no Decisions line says Ben decided it.
export function blockedWhy(gate, key, text) {
  const first = sectionLines(text, 'Verification').map(bare).find(Boolean) ?? '';
  if (/^precondition\b/i.test(first)) return { why: 'precondition', line: first };
  const decision = gate.decision_blocked?.[key];
  if (!decision) return null;
  const word = new RegExp(`\\b${String(decision).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
  const decided = sectionLines(text, 'Decisions').some((l) => word.test(l) && /\bBen\b/.test(l) && /\bdecided\b/i.test(l));
  return decided ? null : { why: 'decision', decision };
}

export const admitKeys = (gate) => [...new Set([...gate.admit, ...(gate.next_gate ? [gate.next_gate] : [])])];

// desk-jira on PATH, as the pass calls it.
const runJira = (args) => {
  const r = spawnSync('desk-jira', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 64 << 20 });
  if (r.status !== 0) throw new Error(`${r.stderr ?? ''}${r.error?.message ?? ''}`.trim().split('\n').pop() || `desk-jira ${args[0]} exited ${r.status}`);
  return r.stdout;
};
export const deskJira = {
  get: (key) => { const f = JSON.parse(runJira(['get', key, '--json']))?.fields ?? {}; return { labels: Array.isArray(f.labels) ? f.labels : [], text: String(f.description ?? '') }; },
  label: (key, op) => { runJira(['labels', key, op, LABEL]); },
};

// Each admit ticket not yet settled, read and (at `on`) labelled: rec.admit[key] is labelling (saved
// before the Jira write), labelled, already (it carried the label first: never removed by undo), blocked,
// would-label (dry) or error (tried again next tick; `tried` once a label write was attempted). `save`
// stores the record around each label write, so a step killed mid-list never leaves a label its record
// does not own. -> lines said.
export const ownLabel = (v) => v?.status === 'labelled' || v?.status === 'labelling' || v?.tried === true;
export function admit({ gate, rec, mode, jira = deskJira, now = Date.now(), save = () => {} }) {
  rec.admit ??= {};
  const lines = [];
  const settled = new Set(['labelled', 'already', 'blocked', ...(mode === 'dry' ? ['would-label'] : [])]);
  for (const key of admitKeys(gate)) {
    const was = rec.admit[key];
    if (settled.has(was?.status)) continue;
    const at = new Date(now).toISOString();
    let tried = ownLabel(was);
    try {
      const t = jira.get(key);
      const b = blockedWhy(gate, key, t.text);
      // `tried` rides along, so undo still removes a label written before the tick that saved it died.
      const own = tried ? { tried: true } : {};
      if (b) { rec.admit[key] = { status: 'blocked', at, ...b, ...own }; lines.push(`gate ${gate.id}: ${key} not labelled: ${b.why === 'precondition' ? `its Verification starts "${cutText(b.line, 80)}"` : `decision ${b.decision} is not recorded as decided by Ben`}`); continue; }
      if (mode === 'dry') { rec.admit[key] = { status: 'would-label', at, ...own }; continue; }
      if (t.labels.includes(LABEL)) { rec.admit[key] = { status: tried ? 'labelled' : 'already', at }; save(); continue; }
      tried = true;
      rec.admit[key] = { status: 'labelling', at };
      save();
      jira.label(key, 'add');
      rec.admit[key] = { status: 'labelled', at };
      save();
      lines.push(`gate ${gate.id}: labelled ${key} ${LABEL}`);
    } catch (e) {
      rec.admit[key] = { status: 'error', at, error: cutText(String(e?.message ?? e), 200), ...(tried ? { tried: true } : {}) };
      lines.push(`gate ${gate.id}: ${key} not labelled yet (${rec.admit[key].error}); the next tick tries again`);
    }
  }
  rec.decision_blocked = Object.entries(rec.admit).filter(([, v]) => v.status === 'blocked').map(([key, v]) => ({ key, ...v }));
  if (mode === 'dry') rec.would_label = Object.entries(rec.admit).filter(([, v]) => v.status === 'would-label').map(([k]) => k);
  return lines;
}

// ---- records -----------------------------------------------------------------------------------------
export const recPath = (state, id) => join(state, 'gates', `${id}.json`);
export const reportPath = (state, id) => join(state, 'gates', `${id}.md`);
export const undoLog = (state, id) => join(state, 'gates', `${id}.log`);
// Step, decide and undo each read and replace the record, so each holds the gate's lock throughout.
export const lockPath = (state, id) => join(state, 'gates', `${id}.lock`);
const withGate = (state, id, waitMs, fn) => withDirLock(lockPath(state, id), fn, { waitMs });
const STEP_LOCK_WAIT_MS = 10_000;
const UNDO_LOCK_WAIT_MS = 20 * 60_000;
export function readRec(state, id) { try { return JSON.parse(readFileSync(recPath(state, id), 'utf8')) ?? {}; } catch { return {}; } }
const writeRec = (state, id, rec) => writeTextAtomic(recPath(state, id), `${JSON.stringify(rec, null, 2)}\n`);

const day = (ms) => E.localDay(ms);
const when = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const checksText = (checks) => checks.map((c) => `${c.text}: ${c.verdict}`).join('; ');

export function reportText(gate, rec) {
  return [`# Gate ${gate.id}: ${rec.verdict.toUpperCase()}`, '',
    `Decided ${rec.decided_at} over ${day(rec.window.from)}..${day(rec.window.to - 1)}${rec.extended ? ' (extended once)' : ''}, against the baseline ${gate.baseline.from}..${gate.baseline.to}. One cycle is ${G.secs(rec.cycle.s)} (${rec.cycle.from}).`,
    ...(rec.why ? ['', `Why: ${rec.why}.`] : []), '', '## Criteria', ...rec.checks.map((c) => `- ${c.text}: ${c.verdict}`), '',
    ...(rec.notes?.length ? ['## Not counted', ...rec.notes.map((n) => `- ${n}`), ''] : []),
    '## Recommendation', gate.on_fail ?? 'Re-plan before the next phase is admitted.', '',
    `Nothing was admitted: the ${gate.admit.length} tickets on the admit list${gate.next_gate ? ` and ${gate.next_gate}` : ''} stay unlabelled.`, ''].join('\n');
}

// The needs-you item a fail raises, once.
export function failAsk(gate, rec, state, now) {
  const failed = rec.checks.filter((c) => c.verdict !== 'pass').map((c) => c.text).join('; ');
  const text = `Gate ${gate.id} failed (${failed}); re-plan before Phase ${gate.id.split('-')[1]} is admitted. Report: ${reportPath(state, gate.id)}`;
  return addAsk(state, text, now, { contract: {
    blocked: `the ${gate.admit.length} tickets gate ${gate.id} admits${gate.next_gate ? ` and ${gate.next_gate}` : ''}`,
    why_you: 'a failed gate is re-planned by you; desk admits nothing on a fail',
    recommendation: gate.on_fail ?? 'Re-plan before the next phase is admitted.',
    if_silent: 'nothing is admitted and the next phase waits',
  } });
}

// One tick for one gate, under the gate's lock (throws when another holds it past lockWaitMs). -> lines
// said this tick. `said` keeps the last status line so a waiting gate says its line once, not every tick.
export function stepGate({ lockWaitMs = STEP_LOCK_WAIT_MS, ...o }) {
  return withGate(o.state, o.gate.id, lockWaitMs, () => stepLocked(o));
}
function stepLocked({ gate, state, mode, times, read, jira = deskJira, now = Date.now(), ask = failAsk, activity = activityFor(gate) }) {
  const rec = readRec(state, gate.id);
  const save = () => writeRec(state, gate.id, rec);
  const d = decide({ gate, times, rec, now, read, activity });
  const lines = [];
  const say = (line) => { if (rec.said !== line) { rec.said = line; lines.push(line); } };
  if (d.kind === 'undone') return [];
  const stale = rec.extended && d.last != null && !extensionOf(rec, d.last);
  if (stale) delete rec.extended;
  if (d.kind === 'unmerged') say(`gate ${gate.id}: waiting on ${d.missing.length} of ${gate.measured.length} measured tickets to merge (${d.missing.join(', ')})`);
  else if (d.kind === 'unstarted') say(`gate ${gate.id}: its window has not started (${d.why}); waiting on nobody`);
  else if (d.kind === 'waiting') {
    say(d.until === Infinity ? `gate ${gate.id}: its window waits for a usage pause to end before it can hold ${gate.window_days} active days; waiting on nobody`
      : `gate ${gate.id}: decided after ${when(d.until)} (${rec.extended ? 'the window extended once' : gate.window_rule ? 'its window rule' : `${gate.window_days} days after the last merge, ${d.lastKey}`}); waiting on nobody`);
  } else if (d.kind === 'unmeasurable') say(`gate ${gate.id}: ${d.why}; no verdict is recorded`);
  else if (d.kind === 'closing') {
    rec.closed = d.closed;
    say(`gate ${gate.id}: its window ended ${when(d.closed)}; decided next tick, once this tick's passes have recorded its last merges and parks; waiting on nobody`);
  } else if (d.kind === 'extend') {
    rec.extended = { at: when(now), from: d.last, until: d.until === Infinity ? null : d.until, ...(d.active_ms != null ? { active_ms: d.active_ms } : {}), why: d.why };
    say(`gate ${gate.id}: too few to judge (${d.why}); the window is extended once by ${gate.window_days} ${d.active_ms != null ? 'active ' : ''}days, decided after ${d.until === Infinity ? 'a usage pause ends' : when(d.until)}; waiting on nobody`);
  } else if (d.kind === 'verdict') {
    Object.assign(rec, { gate: gate.id, verdict: d.verdict, mode, decided_at: when(now), window: d.window, baseline: d.baseline, cycle: d.cycle,
      checks: d.checks, metrics: d.metrics, last_merge: { key: d.lastKey, at: when(d.last) }, ...(d.notes?.length ? { notes: d.notes } : {}), ...(d.why ? { why: d.why } : {}) });
    lines.push(`gate ${gate.id}: ${d.verdict.toUpperCase()}${mode === 'dry' ? ' (dry: nothing written to Jira)' : ''}: ${checksText(d.checks)}${d.why ? `; ${d.why}` : ''}`);
    lines.push(...(d.notes ?? []).map((n) => `gate ${gate.id}: ${n}`));
    if (d.verdict === 'fail') { mkdirSync(dirname(reportPath(state, gate.id)), { recursive: true }); writeFileSync(reportPath(state, gate.id), reportText(gate, rec)); rec.report = reportPath(state, gate.id); }
    save();
  }
  if (rec.verdict === 'pass') lines.push(...admit({ gate, rec, mode, jira, now, save }));
  if (rec.verdict === 'fail' && mode === 'on' && rec.asked == null) {
    const a = ask(gate, rec, state, now);
    rec.asked = a.id;
    lines.push(`gate ${gate.id}: needs-you item ${a.id} raised with the re-plan report`);
  }
  if (lines.length || stale || d.kind === 'extend' || d.kind === 'verdict') save();
  return lines;
}

// ---- reading the real records ---------------------------------------------------------------------
export function readTimes(slug = E.repoSlug(), repo = E.ghRepo()) {
  let tickets = [], log = [];
  try { tickets = repoTickets(slug); } catch { /* no batches */ }
  try { log = readLog(); } catch { /* no merge log */ }
  return mergeTimes({ tickets, log, repo });
}
// A gate is its own repo's: the supervisor runs for every repo on the computer, each with its own Jira.
export const repoGates = (gates, repo) => gates.filter((g) => !g.repo || g.repo === repo);
export const readRecords = (gate = null, w = null, slug = E.repoSlug()) => ({
  records: gate?.metrics === PHASE1 ? P1.gather(P1.repoRecords(slug)) : gate?.metrics === PHASE2 ? P2.gather(P2.repoRecords(slug, gate.repo ?? E.ghRepo()), { since: w?.from, until: w?.to }) : G.gather(),
  cycle: G.cycleOf(slug) });
// Desk's installs (ms, oldest first) as release-watch.mjs records them, leaving out one made while a
// release was pinned, which need not be main's head.
function installTimes(dir = maintDir()) {
  return readReleases(dir).filter((r) => !r.pinned).map((r) => Date.parse(r.at)).filter(Number.isFinite).sort((a, b) => a - b);
}
// The repo activity a gate's window_rule reads, with desk's installs, or null for a gate with none.
export const activityFor = (gate) => (gate.window_rule ? { ...G.repoActivity(gate.repo ? E.slugOf(String(gate.repo)) : E.repoSlug()), installs: installTimes() } : null);
export function configMode() { try { return gateMode(E.configValue('gate-advance')); } catch { return DEFAULT_MODE; } }

// A gate is the repo's, not a batch's: its record, lock and undo live in the repo's state folder, so a
// command run with DESK_BATCH set reads the record the supervisor's standing tick wrote.
const gateState = () => E.repoStateOf(E.stateDir());

export function step({ gates = null, state = gateState(), mode = configMode(), times = null, read = null, jira = deskJira, now = Date.now() } = {}) {
  if (mode === 'off') return [];
  gates ??= repoGates(loadGates(), E.ghRepo());
  if (!gates.length) return [];
  const t = times ?? readTimes();
  const r = read ?? ((g, w) => readRecords(g, w));
  const out = [];
  for (const gate of gates) {
    try { out.push(...stepGate({ gate, state, mode, times: t, read: r, jira, now })); } catch (e) {
      out.push(`gate ${gate.id}: not decided this tick (${String(e?.message ?? e).split('\n')[0]}); the next tick tries again`);
    }
  }
  return out;
}

// gate.mjs undo: each label the step added (or was writing when it stopped) is removed and logged; the
// record is marked undone first, so the step never labels again from it. Waits for a running step's
// lock. -> lines.
export function undo({ lockWaitMs = UNDO_LOCK_WAIT_MS, ...o }) {
  return withGate(o.state, o.gate.id, lockWaitMs, () => undoLocked(o));
}
function undoLocked({ gate, state, jira = deskJira, now = Date.now() }) {
  const rec = readRec(state, gate.id);
  if (!rec.verdict) return [`gate ${gate.id}: no verdict recorded, nothing to undo`];
  rec.undone ??= { at: when(now) };
  writeRec(state, gate.id, rec);
  const lines = [];
  for (const [key, v] of Object.entries(rec.admit ?? {})) {
    if (!ownLabel(v) || v.removed_at) continue;
    try {
      jira.label(key, 'remove');
      v.removed_at = when(now);
      mkdirSync(dirname(undoLog(state, gate.id)), { recursive: true });
      appendFileSync(undoLog(state, gate.id), `${JSON.stringify({ at: v.removed_at, gate: gate.id, key, removed: LABEL })}\n`);
      lines.push(`gate ${gate.id}: removed ${LABEL} from ${key}`);
    } catch (e) { lines.push(`gate ${gate.id}: ${key} still labelled (${cutText(String(e?.message ?? e), 200)}); run undo again`); }
    writeRec(state, gate.id, rec);
  }
  if (!lines.length) lines.push(`gate ${gate.id}: no label the step added is left to remove`);
  return lines;
}

// ---- CLI ---------------------------------------------------------------------------------------------
export const USAGE = 'usage: phase-gate.mjs step [--json] | decide <id> [--dry] | undo <id>';
const num = (x) => (x == null ? '-' : Number(x).toFixed(2));
// One line per metric; a metric with no rule is a repo's group of them, its lines under its name.
const metricLines = (metrics, pad = '  ') => Object.entries(metrics).flatMap(([k, m]) => (m?.rule == null
  ? [`${pad}${k}:`, ...metricLines(m ?? {}, `${pad}  `)]
  : [`${pad}${k}: ${num(m.value)} (threshold ${num(m.threshold)}, ${m.rule})`]));
function dryText(gate, { times, read, jira, state, now, activity = activityFor(gate) }) {
  const rec = readRec(state, gate.id);
  const { last } = merged(gate, times);
  const full = last == null ? null : windowOf(gate, last, rec, activity);
  const d = decide({ gate, times, rec: { ...rec, verdict: null, undone: null, closed: full?.to }, now, read, activity });
  const out = [`gate ${gate.id}: ${d.kind === 'unmerged' ? `${d.missing.length} measured tickets not merged (${d.missing.join(', ')})`
    : d.kind === 'unstarted' ? `its window has not started (${d.why})` : d.kind === 'waiting' ? `due after ${d.until === Infinity ? 'a usage pause ends' : when(d.until)}`
      : d.kind === 'extend' ? `due now: the window would be extended once (${d.why})` : d.kind === 'unmeasurable' ? 'due now, but not yet measurable' : 'due now'}`];
  if (rec.verdict) out.push(`recorded: ${rec.verdict} at ${rec.decided_at}${rec.undone ? `, undone at ${rec.undone.at}` : ''}`);
  // As if decided now: the window so far from its start (the last merge among those merged, or its rule's).
  if (d.last == null || full?.unstarted) return out.join('\n');
  const w = d.kind === 'verdict' ? d.window : { name: 'current', from: full.from, to: Math.min(full.to, Math.max(now, full.from + 1)) };
  const { records, cycle } = read(gate, w);
  const j = judge(gate, records, w, cycle);
  out.push(`${d.kind === 'verdict' || d.kind === 'extend' ? 'verdict' : 'if decided now'} over ${day(w.from)}..${day(w.to - 1)}: ${j.verdict.toUpperCase()}: ${checksText(j.checks)}`);
  out.push(...metricLines(j.metrics), ...(j.notes ?? []).map((n) => `  ${n}`), ...(j.requires ?? []).map((l) => `  requires: ${l}`));
  const scratch = {};
  admit({ gate, rec: scratch, mode: 'dry', jira, now });
  out.push(`would label (${scratch.would_label.length}): ${scratch.would_label.join(' ') || 'none'}`);
  for (const b of scratch.decision_blocked) out.push(`not labelled: ${b.key} (${b.why === 'precondition' ? b.line : `decision ${b.decision}`})`);
  for (const [k, v] of Object.entries(scratch.admit)) if (v.status === 'error') out.push(`unread: ${k} (${v.error})`);
  return out.join('\n');
}

// What each subcommand runs, given its arguments and cli's own; `on` marks one that runs on a named gate,
// which it is given.
export const SUBCOMMANDS = {
  step: { run({ rest, out, gates, st, times, read, jira, now }) {
    const lines = step({ gates: gates ?? undefined, state: st(), times: times ?? undefined, read: read ?? undefined, jira, now });
    out(rest.includes('--json') ? JSON.stringify({ lines }) : lines.join('\n'));
  } },
  decide: { on: 'gate', run({ gate, rest, out, st, times, read, jira, now }) {
    if (rest.includes('--dry')) { out(dryText(gate, { times: times ?? readTimes(), read: read ?? ((g, w) => readRecords(g, w)), jira, state: st(), now })); return; }
    const mode = configMode();
    if (mode === 'off') { out(`gate ${gate.id}: gate-advance is off, nothing decided`); return; }
    out(stepGate({ gate, state: st(), mode, times: times ?? readTimes(), read: read ?? ((g, w) => readRecords(g, w)), jira, now }).join('\n') || `gate ${gate.id}: nothing new`);
  } },
  undo: { on: 'gate', run({ gate, out, st, jira, now }) { out(undo({ gate, state: st(), jira, now }).join('\n')); } },
};

export function cli(argv, { out = console.log, err = console.error, gates = null, state = null, times = null, read = null, jira = deskJira, now = Date.now() } = {}) {
  const [cmd, ...rest] = argv;
  const st = () => state ?? gateState();
  const sub = Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : null;
  if (!sub) { err(USAGE); return 2; }
  const id = sub.on === 'gate' ? rest.shift() : null;
  const gate = id && (gates ?? repoGates(loadGates(), E.ghRepo())).find((g) => g.id === id);
  if (sub.on === 'gate' && !gate) { err(id ? `no gate ${id} in ${GATES_FILE}` : USAGE); return 2; }
  sub.run({ gate, rest, out, gates, st, times, read, jira, now });
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) {
  try { process.exitCode = cli(process.argv.slice(2)); } catch (e) { console.error(`phase-gate: ${String(e?.message ?? e).split('\n')[0]}`); process.exitCode = 1; }
}
