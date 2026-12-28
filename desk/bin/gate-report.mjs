#!/usr/bin/env node
// The Gate 0 to 1 report: whether Phase 0 fixed the stall, from records desk already keeps. Read-only.
//
//   node gate-report.mjs --baseline <from>..<to> --current <from>..<to> [--cycle <s>] [--json]
//   node gate-report.mjs --current <from>..<to> [--cycle <s>] [--json]      the window alone, no gate line
//   desk-q gate-report …                                                    the same
//
// Days are local, both ends counted (cache-report.mjs rangeWindow).
//
// Lock wait: every run of the test lock (with-lock.sh test, tsc or a lint: the heavy pool) that ended
// its wait in the window, from the lease log's grant and gave-up lines (leases.mjs, the wait fields
// slot-lease.mjs writes), across every repo on this computer. A gave-up run counts the wait it gave up
// after. Each is put under its caller's class, repair or standing (lock-priority.mjs callerClass: the
// line's `caller`, else a worktree named as a repair's key is one), and under the repo whose root or
// worktrees folder holds its worktree (`other` for none). Each window gives p50 and p90 by class and
// by repo, with the lock-priority-repair and slot (broker) modes the lines record. The part of a
// window that ran with the broker off (a line's `slot_mode` off, or, before lines carried it, a line
// the lock files wrote rather than the broker) is reported apart, and the rest by the lock-order mode
// its lines record (`order_mode`). A class with fewer than MIN_WAITS waits is too few to judge, and so is
// every class of a window with a day whose waits were not all kept (lock-waits.mjs), which is named. How long
// each broker lease of the test lock was held is reported by class too.
//
// Usage pauses (gate-conditions.mjs): a repo's waits, holds and flags while its workers were
// usage-paused are left out of both windows, and its paused hours are printed.
//
// False stalls: each NOT PROGRESSING flag the pass raised in the window (a ticket ledger `waiting`
// event on `progress` with `escalated` set, pass/deadlines.mjs), judged by what its ticket did next in
// the ledger and its stop rows (stop-row.mjs): it is false where the same worker went on to finish the
// flagged stage (a later stage set, a handoff at a stage's end, the ticket done, a stop row of done or
// such a handoff) before any restart (a resume, a requeue, a new spawn, a handoff partway through the
// flagged stage, a reboot, a stop row of killed or failed) or a park or failure; otherwise it is
// real, or open while nothing has followed it yet. Each repo's false stalls per day divide by its
// readable days: the window from the local day its ledger starts, less its paused time. The window's
// rate is the sum of its repos'. False flags per 100 progress spells (the spells that started in the
// same part of the window) are reported beside it. A repo whose ledger starts after a window does is
// named.
//
// The gate line (with both windows): pass when the current window's repair p90 is under one cycle,
// the repo's autopilot pass interval (its installed supervisor's, installed.mjs installedInterval, or
// --cycle), its standing p90 is no worse than the baseline's, and its false stalls per day are down at
// least 90% on the baseline's, counting its flags not yet decided as false. Any of those that is too
// few to judge, or that its undecided flags could still turn, makes the line too few to judge, never
// a pass. A gate row's criteria can change those checks (gate-conditions.mjs criteriaRules), and its
// `requires` can hold the gate not yet measurable (phase-gate.mjs).
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isMain } from './is-main.mjs';
import * as E from './desk-env.mjs';
import { allBatches } from './batches.mjs';
import { rangeWindow } from './cache-report.mjs';
import { roundStage } from './handoff.mjs';
import * as C from './gate-conditions.mjs';
import { DEFAULT_PASS_INTERVAL_S, installedInterval } from './installed.mjs';
import { leaseDir, logText, waitLog } from './leases.mjs';
import { read as readLeverLog } from './lever-log.mjs';
import { isTestWait } from './lock-waits.mjs';
import { REPAIR_KEY } from './lock-priority.mjs';
import { quantile } from './quantile.mjs';
import { readStopRows } from './stop-review.mjs';
import { runRepo } from './suite-wait.mjs';
import { read as readLedger } from './ticket-ledger.mjs';

export const MIN_WAITS = 20;
export const FALSE_STALL_CUT = 0.9;
export const CLASSES = ['repair', 'standing'];
const DAY_MS = 86_400_000;

// ---- lock wait ---------------------------------------------------------------------------------
// The repo a worktree is in, as a function of the worktree: `repos` [{ slug, root, worktrees }], the
// first whose worktrees folder or root holds it, else 'other' (suite-wait.mjs runRepo).
export const repoMatcher = (repos) => runRepo(repos.map((r) => ({ name: r.slug, dirs: [r.worktrees, r.root] })));

// One lease log line as a test lock wait, or null where it is not one: { at, wait_s, caller, repo,
// broker, priority, order, lane }. `repoAt` is repoMatcher's. `broker` is the line's slot mode, or for a
// line from before lines carried it, `lease` where the broker wrote it (its lines carry the lease's
// `units`) and `off` where the lock files did. `priority`, `order` and `lane` are the lock-priority-repair
// lever's mode, the lock-order row's and the lane the run waited in, or null before lines carried them.
const callerOf = (e) => (CLASSES.includes(e.caller) ? e.caller : REPAIR_KEY.test(basename(String(e.worktree ?? ''))) ? 'repair' : 'standing');
export function waitOf(e, repoAt) {
  if (!isTestWait(e)) return null;
  return { at: Date.parse(e.at), wait_s: e.wait_s, caller: callerOf(e), repo: repoAt(String(e.worktree ?? '')), broker: e.slot_mode ?? (e.units != null ? 'lease' : 'off'),
    priority: e.priority_mode ?? null, order: e.order_mode ?? null, lane: e.lane ?? null };
}

// The lease log's text as parsed slot lines, oldest first; a line that is not JSON is skipped.
const slotLines = (text, want = /"kind":"slot"/) => String(text ?? '').split('\n').filter((l) => want.test(l)).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });

// The lease log's text as test lock waits, oldest first; a line that is not JSON is skipped.
export function waitsIn(text, repos) {
  const repoAt = repoMatcher(repos);
  return slotLines(text, /"wait_s"/).map((e) => waitOf(e, repoAt)).filter(Boolean);
}

// The lease log's text as test lock holds, [{ at, hold_s, caller, repo }], and what it records of the
// modes a gate row's `requires` can name (gate-conditions.mjs modesSeen).
export function leaseRecords(text, repos) {
  const repoAt = repoMatcher(repos);
  const lines = slotLines(text);
  return { holds: C.holdsIn(lines).map((h) => ({ at: h.at, hold_s: h.hold_s, caller: callerOf(h.grant), repo: repoAt(String(h.grant.worktree ?? '')) })),
    seen: lines.flatMap(C.modesSeen) };
}

// p50 and p90 of `waits`' seconds, and their count: { n, p50, p90, tooFew }. With `missing`, the days of
// their window whose waits were not all kept (daysNotKept), it is too few to judge however many it holds.
export function waitStats(waits, missing = []) {
  const xs = waits.map((w) => w.wait_s);
  return { n: xs.length, p50: quantile(xs, 0.5), p90: quantile(xs, 0.9), tooFew: xs.length < MIN_WAITS || missing.length > 0, ...(missing.length ? { missing } : {}) };
}

// The local days of window `w` whose test lock waits were not all kept, going by `spans`, the times the
// lease log was kept whole over (lock-waits.mjs keptWaits); none where `spans` is not given.
export function daysNotKept(w, spans) {
  const out = [];
  for (let day = C.dayStartOf(w.from), next; spans && day < w.to; day = next) {
    next = C.dayStartOf(day + 1.5 * DAY_MS); // a local day is 23 to 25 hours long
    const from = Math.max(day, w.from), to = Math.min(next, w.to);
    if (!spans.some((s) => s.from <= from && s.to >= to)) out.push(E.localDay(day));
  }
  return out;
}
// Days in order (`YYYY-MM-DD`) as text, a run of them as its ends: `2026-12-12..2026-12-15, 2026-12-20`.
function daysText(days) {
  const runs = [];
  for (const d of days) {
    const run = runs.at(-1);
    if (run && Date.parse(d) - Date.parse(run.at(-1)) === DAY_MS) run.push(d);
    else runs.push([d]);
  }
  return runs.map((r) => (r.length > 1 ? `${r[0]}..${r.at(-1)}` : r[0])).join(', ');
}

const countBy = (xs, f) => xs.reduce((m, x) => { const k = f(x) ?? 'not recorded'; m[k] = (m[k] ?? 0) + 1; return m; }, {});

// One part of a window's waits: stats by class, and by repo and class, and the modes its lines record.
export function waitPart(waits, missing = []) {
  const byClass = (ws) => Object.fromEntries(CLASSES.map((c) => [c, waitStats(ws.filter((w) => w.caller === c), missing)]));
  const repos = [...new Set(waits.map((w) => w.repo))].sort();
  return {
    classes: byClass(waits),
    repos: Object.fromEntries(repos.map((r) => [r, byClass(waits.filter((w) => w.repo === r))])),
    modes: { broker: countBy(waits, (w) => w.broker), priority: countBy(waits, (w) => w.priority) },
  };
}

// A window's waits ({ from, to } in ms, `to` exclusive), less those of a repo while it was usage-paused
// (`pauses`, by repo): all of them, the broker-off part and the rest apart, and the broker-on part by
// the lock-order mode its lines record (`orders`), which orders only the broker's queue. `spans` is
// daysNotKept's.
export function lockWaits(waits, { from, to }, pauses = {}, spans = null) {
  const missing = daysNotKept({ from, to }, spans);
  const inside = waits.filter((w) => w.at >= from && w.at < to && !C.pausedAt(w.at, pauses[w.repo]));
  const on = inside.filter((w) => w.broker !== 'off');
  const orders = [...new Set(on.map((w) => w.order ?? 'not recorded'))].sort();
  return { all: waitPart(inside, missing), off: waitPart(inside.filter((w) => w.broker === 'off'), missing), on: waitPart(on, missing),
    orders: Object.fromEntries(orders.map((o) => [o, waitPart(on.filter((w) => (w.order ?? 'not recorded') === o), missing)])) };
}

// A window's standing and repair test lock holds, as waitStats gives seconds: { standing, repair }.
export function holdStats(holds, w, pauses = {}) {
  const inside = holds.filter((h) => h.at >= w.from && h.at < w.to && !C.pausedAt(h.at, pauses[h.repo]));
  return Object.fromEntries(CLASSES.map((c) => [c, waitStats(inside.filter((h) => h.caller === c).map((h) => ({ wait_s: h.hold_s })))]));
}

// ---- false stalls ------------------------------------------------------------------------------
// What a ticket's later record says about a flag: 'false' (it finished the stage first), 'real' (a
// restart, a park or a failure came first), or null (nothing decides it). `stage` is the flag's, and
// `mid` the ticket's handoff_mid as its events so far leave it (midOf).
const unset = (v) => v == null || v === 'null';
// A stage as the handoff fields and stop rows write it: a flag's is the worker's marker as the queue
// keeps it ("7/9", pass/advance.mjs), while handoff_mid and host_action hold the bare stage ("7").
const stageKey = (s) => roundStage(s) ?? String(s);
// A ticket's handoff_mid after event `ev`, from `mid` before it: a legacy_set holds only the fields it
// changed (queue-ledger.mjs), so one that leaves handoff_mid out leaves it as it was.
const midOf = (mid, ev) => {
  const f = ev.type === 'legacy_set' ? ev.data?.fields : null;
  return f && 'handoff_mid' in f ? f.handoff_mid : mid;
};
function ledgerVerdict(ev, stage, mid) {
  const f = ev.type === 'legacy_set' ? ev.data?.fields ?? {} : {};
  switch (ev.type) {
    case 'legacy_set':
      if (f.resume != null && f.resume !== false) return 'real';
      // A requeue clears the session (queue.mjs requeue): a new worker starts the stage again.
      if ('session_id' in f && unset(f.session_id)) return 'real';
      // A handoff partway through the flagged stage (pass.mjs handedOff, handoff_mid) restarts it in a
      // fresh session; one at a stage's end finished it.
      if (f.handoff === 'pending') return !unset(mid) && stageKey(mid) === stageKey(stage) ? 'real' : 'false';
      if (f.stage != null && stageKey(f.stage) !== stageKey(stage)) return 'false';
      return null;
    case 'finished': return 'false';
    case 'spawned': case 'requeued': case 'parked': case 'failed': return 'real';
    default: return null;
  }
}
const STOP_VERDICT = { done: 'false', killed: 'real', failed: 'real', parked: 'real' };
// A handoff stop row finished the flagged stage only where it is a handoff, not a reboot, and its next
// session starts at another stage (stop-row.mjs host_action).
function stopVerdict(row, stage) {
  if (row.reaped === true) return 'real';
  if (row.class === 'handoff') return row.marker === 'AUTOPILOT_REBOOT' || row.host_action === `start-stage-${stageKey(stage)}` ? 'real' : 'false';
  return STOP_VERDICT[row.class] ?? null;
}

// Every NOT PROGRESSING flag in ledger `events` (oldest first), each judged against the events after it
// and `stops` (stop rows, each with its ticket as `key`): [{ key, stage, at, spellAt, verdict: false | real | open }],
// `spellAt` the start of the progress spell it escalated (gate-conditions.mjs progressSpells).
// A flag is one wait's escalation, counted once however often the wait is written after it.
export function stallFlags(events, stops = []) {
  const flags = [];
  const seen = new Set();
  const mids = new Map();
  events.forEach((ev, i) => {
    mids.set(ev.key, midOf(mids.get(ev.key) ?? null, ev));
    const d = ev.data ?? {};
    if (ev.type !== 'waiting' || d.on !== 'progress' || typeof d.escalated !== 'string') return;
    const at = Date.parse(d.escalated);
    const id = `${ev.key}\0${d.escalated}`;
    if (!Number.isFinite(at) || seen.has(id)) return;
    seen.add(id);
    const spellAt = Date.parse(d.since ?? '');
    flags.push({ key: ev.key, stage: d.stage ?? null, at, spellAt: Number.isFinite(spellAt) ? spellAt : at, verdict: verdictAfter(events, i + 1, stops, { key: ev.key, stage: d.stage, at }, mids.get(ev.key)) });
  });
  return flags;
}

// What ticket `key`'s events from index `from` on, and its stop rows after `at`, say of a flag at its
// stage `stage`, with `mid` its handoff_mid before them: false | real | open.
function verdictAfter(events, from, stops, { key, stage, at }, mid) {
  let verdict = null, when = Infinity;
  for (const later of events.slice(from)) {
    if (later.key !== key) continue;
    mid = midOf(mid, later);
    const v = ledgerVerdict(later, stage, mid);
    if (v) { verdict = v; when = Date.parse(later.at); break; }
  }
  // A stop row of the ticket's after the flag, where it comes before the ledger's word on it.
  const row = stops.filter((s) => s.key === key && Date.parse(s.at) > at && stopVerdict(s, stage)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  if (row && !(Date.parse(row.at) >= when)) verdict = stopVerdict(row, stage);
  return verdict ?? 'open';
}

// The same judgement of any flag { key, stage, at (ms) } raised outside the ledger (a would-restart),
// against the events after `at`.
export function flagVerdict(events, stops, flag) {
  let mid = null, i = 0;
  for (; i < events.length && !(Date.parse(events[i].at) > flag.at); i++) if (events[i].key === flag.key) mid = midOf(mid, events[i]);
  return verdictAfter(events, i, stops, flag, mid);
}

// A window's flags ({ from, to }): how many were raised in it, false, real and open, false per day, the
// window's days, and the progress spells that started in it and false flags per 100 of them. The
// per-spell figures (`spellFalse`, `spellOpen`) count the flags of those spells, by their spell's start,
// so every flag counted has its spell in the denominator. With `repos` ({ <slug>: { from, pauses } },
// gate-conditions.mjs activeOf), each repo is counted over its readable days less its paused time
// (`byRepo`), and false per day is the sum of the repos' rates; `openPerDay` is its flags not yet
// decided, per day the same way.
const spellOf = (f) => ({ ...f, at: f.spellAt ?? f.at });
export function falseStalls(flags, w, { repos = null, spells = [] } = {}) {
  const count = (fs, sfs, ss, days, pausedMs = 0) => {
    const n = (xs, v) => xs.filter((f) => f.verdict === v).length;
    const spellFalse = n(sfs, 'false');
    return { flags: fs.length, false: n(fs, 'false'), real: n(fs, 'real'), open: n(fs, 'open'), days, pausedMs, perDay: days > 0 ? n(fs, 'false') / days : null,
      openPerDay: days > 0 ? n(fs, 'open') / days : 0, spells: ss.length, spellFalse, spellOpen: n(sfs, 'open'), per100: ss.length ? (100 * spellFalse) / ss.length : null };
  };
  const bySpell = flags.map(spellOf);
  if (!repos) return count(flags.filter((f) => inside(f.at, w)), bySpell.filter((f) => inside(f.at, w)), spells.filter((s) => inside(s.at, w)), (w.to - w.from) / DAY_MS);
  const byRepo = Object.fromEntries(Object.entries(repos).map(([slug, r]) => {
    const act = C.activeOf(w, r);
    const kept = (x) => x.repo === slug && x.at >= act.from && x.at < w.to && !C.pausedAt(x.at, r.pauses);
    return [slug, count(flags.filter(kept), bySpell.filter(kept), spells.filter(kept), act.ms / DAY_MS, act.pausedMs)];
  }));
  const parts = Object.values(byRepo);
  const sum = (k) => parts.reduce((s, p) => s + (p[k] ?? 0), 0);
  const total = count([], [], [], sum('days'), sum('pausedMs'));
  const spellsN = sum('spells');
  return { ...total, flags: sum('flags'), false: sum('false'), real: sum('real'), open: sum('open'), spells: spellsN, spellFalse: sum('spellFalse'), spellOpen: sum('spellOpen'),
    perDay: parts.some((p) => p.days > 0) ? sum('perDay') : null, openPerDay: sum('openPerDay'), per100: spellsN ? (100 * sum('spellFalse')) / spellsN : null, byRepo };
}

// ---- the gate ----------------------------------------------------------------------------------
// What the phase gates' metrics share (phase1-metrics.mjs, phase2-metrics.mjs): whether `at` (ms) is in
// window { from, to }, `to` exclusive; a share as a whole percent; a figure to two places; and the verdict
// of its checks, where not yet measurable (a row's `requires` not in force, or a criterion desk does not
// measure) outranks a fail, and a fail outranks too few.
export const inside = (at, { from, to }) => at >= from && at < to;
export const pct = (x) => `${Math.floor(x * 100)}%`;
export const fixed = (x) => (x == null ? '-' : Number(x).toFixed(2));
export const UNMEASURABLE = 'not yet measurable';
export const verdictOf = (checks) => (checks.some((c) => c.verdict === UNMEASURABLE) ? UNMEASURABLE : checks.some((c) => c.verdict === 'fail') ? 'fail'
  : checks.some((c) => c.verdict === 'too few') ? 'too few to judge' : 'pass');
// The days a window's or its baseline's waits were not kept, as the end of a too few to judge line.
const notKeptText = (now, was = {}) => {
  const said = [[now, 'the waits'], [was, 'the baseline\'s waits']].filter(([st]) => st.missing).map(([st, what]) => `${what} of ${daysText(st.missing)} were not kept`);
  return said.length ? `: ${said.join(', and ')}` : '';
};
// A gate row's saved baseline wait, { value, waits, gate }, as waitStats gives one: its p90 in seconds, how many
// waits it is from and the gate whose record saved it, for a baseline older than the waits still kept.
export function savedWait({ value, waits, gate }) {
  if (!Number.isFinite(value) || !Number.isInteger(waits) || !gate) throw new Error('its saved baseline lock wait needs a value in seconds, how many waits it is from and the gate that saved it');
  return { n: waits, p50: null, p90: value, tooFew: waits < MIN_WAITS, savedBy: gate };
}
// The standing-class lock wait `now` against the baseline's `was`, as a check and as a metric row.
const baselineText = (was) => `${secs(was.p90)} in the baseline${was.savedBy ? ` (${was.p90}s from ${was.n} waits, saved by gate ${was.savedBy})` : ''}`;
export const standingCheck = (now, was) => ({ name: 'standing lock wait', ...(now.tooFew || was.tooFew
  ? { verdict: 'too few', text: `standing lock wait: ${now.n} waits now, ${was.n} in the baseline, too few to judge${notKeptText(now, was)}` }
  : { verdict: now.p90 <= was.p90 ? 'pass' : 'fail', text: `standing lock wait p90 ${secs(now.p90)} against ${baselineText(was)}${now.p90 <= was.p90 ? '' : ', worse'}` }) });
export const standingMetric = (now, was) => ({ value: now.p90, waits: now.n, threshold: was.p90, baseline_waits: was.n, ...(was.savedBy ? { baseline_saved_by: was.savedBy } : {}), rule: 'not worse than the baseline' });

// The gate's verdict from the baseline's and the current window's figures and one cycle's seconds:
// { verdict: pass | fail | too few to judge, checks: [{ name, verdict, text }], repair: the repair waits
// it judged }. `rules` is
// gate-conditions.mjs criteriaRules' reading of the row's criteria: the waits each class needs, repair
// waits from bounded-order lines only, false stalls per 100 progress spells rather than per day, the
// cut, and the standing hold check against `holdRef`, the figures of the range it names.
const BOUNDED = 'fifo-repair-bounded';
const atLeast = (st, min) => (min == null ? st : { ...st, tooFew: st.n < min || !!st.missing });
export function gate({ baseline, current, cycleS, rules = {}, holdRef = null }) {
  const fmt = secs;
  const min = rules.minWaits ?? {};
  const repairAll = rules.boundedOnly ? current.locks.orders?.[BOUNDED]?.classes.repair ?? waitStats([]) : current.locks.all.classes.repair;
  const repair = atLeast(repairAll, min.repair);
  const standing = atLeast(current.locks.all.classes.standing, min.standing), was = atLeast(baseline.locks.all.classes.standing, min.standing);
  const checks = [
    repair.tooFew
      ? { name: 'repair', verdict: 'too few', text: `repair lock wait${rules.boundedOnly ? ' (bounded-order lines)' : ''}: ${repair.n} waits, too few to judge${notKeptText(repair)}` }
      : { name: 'repair', verdict: repair.p90 < cycleS ? 'pass' : 'fail', text: `repair lock wait p90 ${fmt(repair.p90)} ${repair.p90 < cycleS ? 'is under' : 'is not under'} one cycle (${fmt(cycleS)})` },
    standingCheck(standing, was),
    stallCheck(current.stalls, baseline.stalls, rules),
    ...(rules.hold ? [holdCheck(current.holds?.standing, holdRef?.holds?.standing, rules.hold)] : []),
  ];
  return { verdict: verdictOf(checks), checks, repair };
}

// False stalls now against the baseline's, per day, or per 100 progress spells with `rules.perSpells`.
function stallCheck(stall, wasStall, rules) {
  const cutAt = rules.cut ?? FALSE_STALL_CUT;
  const spells = !!rules.perSpells;
  const rate = (s) => (spells ? s.per100 : s.perDay);
  const unit = spells ? (x) => (x == null ? '-' : `${x.toFixed(2)} per 100 spells`) : perDay;
  const falses = (s) => (spells ? s.spellFalse ?? s.false : s.false);
  if (!falses(wasStall) || rate(wasStall) == null) return { name: 'false stalls', verdict: 'too few', text: 'false stalls: none in the baseline to cut, too few to judge' };
  if (rate(stall) == null) return { name: 'false stalls', verdict: 'too few', text: `false stalls: no ${spells ? 'progress spells' : 'readable days'} in the window, too few to judge` };
  const cut = 1 - rate(stall) / rate(wasStall);
  // Its flags not yet decided could each still prove false: a pass holds only if it would with them.
  const open = (spells ? stall.spellOpen ?? stall.open : stall.open) ?? 0;
  const worstRate = spells ? (100 * ((falses(stall) ?? 0) + open)) / stall.spells : stall.perDay + (stall.openPerDay ?? open / stall.days);
  const worst = open ? 1 - worstRate / rate(wasStall) : cut;
  const verdict = cut < cutAt ? 'fail' : worst >= cutAt ? 'pass' : 'too few';
  return { name: 'false stalls', verdict,
    text: `false stalls ${unit(rate(stall))} against ${unit(rate(wasStall))} in the baseline, ${cut >= 0 ? `down ${Math.floor(cut * 100)}%` : `up ${Math.floor(-cut * 100)}%`} (pass at ${Math.round(cutAt * 100)}%)`
      + (verdict === 'too few' ? `, but ${open} flag${open === 1 ? '' : 's'} not yet decided could still take it under` : '') };
}

// The standing test-run hold p50 now against the range the criterion names: up at most `maxUp`.
function holdCheck(now, ref, { maxUp, from, to }) {
  const name = 'standing hold';
  if (!now || !ref || now.tooFew || ref.tooFew) return { name, verdict: 'too few', text: `standing test-run hold: ${now?.n ?? 0} runs now, ${ref?.n ?? 0} on ${from}..${to}, too few to judge` };
  const up = now.p50 / ref.p50 - 1;
  return { name, verdict: up <= maxUp ? 'pass' : 'fail',
    text: `standing test-run hold p50 ${secs(now.p50)} against ${secs(ref.p50)} on ${from}..${to}, ${up >= 0 ? `up ${Math.floor(up * 100)}%` : `down ${Math.floor(-up * 100)}%`} (pass at up to ${Math.round(maxUp * 100)}%)` };
}

// ---- reading the records -----------------------------------------------------------------------
// Every configured repo as { slug, root, worktrees, ledger, states }: its dirs (desk-env repoDirs), its
// ledger's folder beside its standing queue, and every batch's state folder, archived ones included.
export function configuredRepoRecords() {
  return E.configuredRepos().map(({ slug }) => repoRecordsOf(slug));
}
export function repoRecordsOf(slug) {
  const { root, worktrees } = E.repoDirs(slug);
  let states = [];
  try { states = allBatches(slug).map((b) => b.state); } catch { /* no batches */ }
  return { slug, root, worktrees, ledger: dirname(E.batchPaths(slug).queue), states };
}

// Every stop row under the state folders `states`, each with its ticket as `key`.
export const stopRows = (states) => states.flatMap((s) => readStopRows(s));

// A repo ledger's events as what a window rule reads: its usage pauses and its worker starts (ms).
export const activityOf = (events) => ({ pauses: C.pausesIn(events), spawns: events.filter((e) => e.type === 'spawned').map((e) => Date.parse(e.at)).filter(Number.isFinite) });
// Repo `slug`'s activity from its ledger, or none where it cannot be read.
export function repoActivity(slug) {
  try { return activityOf(readLedger(repoRecordsOf(slug).ledger).events); } catch { return { pauses: [], spawns: [] }; }
}

// The records the report reads: { waits, spans, holds, seen, flags, spells, unread, ledgerFrom, pauses, spawns,
// levers } with `spans` the times the waits were kept whole over (lock-waits.mjs keptWaits), `unread` the repos whose ledger has none, `ledgerFrom` each read ledger's first event's
// time in ms, `pauses` and `spawns` its usage pauses and worker starts and `levers` its lever log's
// events, by repo. `readLevers(slug)` reads a lever log.
export function gather({ repos = configuredRepoRecords(), dir = leaseDir(), readLevers = (slug) => readLeverLog(slug).events } = {}) {
  // The waits are kept past the log's rotation; holds and modes are read from its two files alone.
  const { text, spans } = waitLog(dir);
  const waits = waitsIn(text, repos);
  const { holds, seen } = leaseRecords(logText(dir), repos);
  const flags = [], spells = [], unread = [], ledgerFrom = {}, pauses = {}, spawns = {}, levers = {};
  for (const r of repos) {
    try { levers[r.slug] = readLevers(r.slug); } catch { /* unread: a lever it requires is not measurable */ }
    if (!existsSync(join(r.ledger, 'ledger'))) { unread.push(r.slug); continue; }
    let events = [];
    try { events = readLedger(r.ledger).events; } catch { unread.push(r.slug); continue; }
    const first = Date.parse(events[0]?.at);
    if (Number.isFinite(first)) ledgerFrom[r.slug] = first;
    ({ pauses: pauses[r.slug], spawns: spawns[r.slug] } = activityOf(events));
    flags.push(...stallFlags(events, stopRows(r.states)).map((f) => ({ ...f, repo: r.slug })));
    spells.push(...C.progressSpells(events).map((s) => ({ ...s, repo: r.slug })));
  }
  return { waits, spans, holds, seen, flags, spells, unread, ledgerFrom, pauses, spawns, levers };
}

// Whether window `w` ran with everything gate row `g`'s `requires` names in force: { met, lines }, its
// levers read from the lever log of the gate's repo (`owner/name`, its slug `owner__name`).
export function requiresOf(g, records, w, now = C.valueNow) {
  const slug = g.repo ? E.slugOf(String(g.repo)) : '';
  return C.requiresCheck(C.requirements(g.requires), w, { seen: records.seen ?? [], levers: records.levers?.[slug] ?? null, now });
}

// One cycle: `given` seconds, else the installed supervisor's interval for `slug`, else the default.
export function cycleOf(slug, given = null, read = installedInterval) {
  if (given != null) return { s: given, from: '--cycle' };
  let raw = null;
  try { raw = read(slug); } catch { /* not installed */ }
  const v = Number(raw);
  if (raw != null && Number.isFinite(v) && v > 0) return { s: v, from: `the supervisor's pass interval for ${slug}` };
  return { s: DEFAULT_PASS_INTERVAL_S, from: raw == null ? `the default pass interval: no supervisor is installed for ${slug}`
    : `the default pass interval: the supervisor installed for ${slug} names none` };
}

// ---- text --------------------------------------------------------------------------------------
export const secs = (s) => (s == null ? '-' : s < 120 ? `${Math.round(s)}s` : `${(s / 60).toFixed(1)}m`);
const perDay = (x) => (x == null ? '-' : `${x.toFixed(2)}/day`);
const statText = (c, st) => `${c} ${st.n} waits${st.n ? `, p50 ${secs(st.p50)}, p90 ${secs(st.p90)}` : ''}${st.tooFew ? ', too few to judge' : ''}`;
const modesText = (m) => Object.entries(m).sort().map(([k, n]) => `${k} ${n}`).join(', ');

function partLines(name, p) {
  const n = CLASSES.reduce((s, c) => s + p.classes[c].n, 0);
  if (!n) return [`  ${name}: no waits`];
  return [`  ${name}: ${CLASSES.map((c) => statText(c, p.classes[c])).join('; ')}`,
    `    modes: lock-priority-repair ${modesText(p.modes.priority)}; broker ${modesText(p.modes.broker)}`,
    ...Object.entries(p.repos).map(([r, cs]) => `    ${r}: ${CLASSES.map((c) => statText(c, cs[c])).join('; ')}`)];
}

const dayOf = (ms) => E.localDay(ms);
const hours = (ms) => `${(ms / 3_600_000).toFixed(1)}h`;
const per100 = (s) => (s.per100 == null ? `no progress spells` : `${s.per100.toFixed(2)} per 100 progress spells (${s.spells} spells)`);
export function windowText(name, w, figures) {
  const { locks, stalls, holds } = figures;
  return [`${name} ${dayOf(w.from)}..${dayOf(w.to - 1)}`,
    '  lock wait (the test lock):',
    ...partLines('all, as the gate reads them', locks.all).map((l) => `  ${l}`),
    ...partLines('broker on', locks.on).map((l) => `  ${l}`),
    ...Object.entries(locks.orders ?? {}).flatMap(([o, p]) => partLines(`broker on, lock-order ${o}`, p).slice(0, 1).map((l) => `  ${l}`)),
    ...partLines('broker off', locks.off).map((l) => `  ${l}`),
    ...(holds ? [`  test lock hold: ${CLASSES.map((c) => statText(c, holds[c]).replace(' waits', ' runs')).join('; ')}`] : []),
    `  NOT PROGRESSING flags: ${stalls.flags}, false stalls ${stalls.false} (${perDay(stalls.perDay)}, ${per100(stalls)}), real ${stalls.real}, not yet decided ${stalls.open}`,
    ...Object.entries(stalls.byRepo ?? {}).map(([r, s]) => `    ${r}: false stalls ${s.false} over ${s.days.toFixed(2)} readable days (${perDay(s.perDay)}), ${per100(s)}${s.pausedMs ? `; ${hours(s.pausedMs)} usage-paused left out` : ''}`),
    ...Object.entries(stalls.lateLedgers ?? {}).map(([r, ms]) => `  ${r}'s ticket ledger starts ${dayOf(ms)}: its days before then are not counted`)].join('\n');
}

// A window's figures: lock waits, holds and false stalls, each repo's over its readable days less its
// usage pauses; its stalls name the repos whose ledger starts after the window does.
export function figuresOf(records, w) {
  const late = Object.fromEntries(Object.entries(records.ledgerFrom ?? {}).filter(([, ms]) => ms > w.from));
  const pauses = records.pauses ?? {};
  const read = Object.entries(records.ledgerFrom ?? {});
  // With no ledger read there are no repos to count by, and the window's own days stand.
  const repos = read.length ? Object.fromEntries(read.map(([slug, from]) => [slug, { from, pauses: pauses[slug] ?? [] }])) : null;
  return { locks: lockWaits(records.waits, w, pauses, records.spans), holds: holdStats(records.holds ?? [], w, pauses),
    stalls: { ...falseStalls(records.flags, w, { repos, spells: records.spells ?? [] }), lateLedgers: late } };
}

export function reportText({ windows, records, cycle }) {
  const out = [`gate report: one cycle is ${secs(cycle.s)} (${cycle.from})`];
  const unread = records.unread.length ? `no ticket ledger to read flags from: ${records.unread.join(', ')}` : null;
  if (unread) out.push(unread);
  const figs = windows.map((w) => figuresOf(records, w));
  const lockOrder = (w) => {
    const seen = (records.seen ?? []).filter((x) => x.key === 'lock-order' && inside(x.at, w));
    const n = countBy(seen, (x) => `${x.value} (${x.source})`);
    return seen.length ? `  lock-order as the lease log records it: ${modesText(n)}` : '  lock-order: no line in the window records it';
  };
  windows.forEach((w, i) => out.push('', windowText(w.name, w, figs[i]), lockOrder(w)));
  if (windows.length === 2) {
    const g = gate({ baseline: figs[0], current: figs[1], cycleS: cycle.s });
    out.push('', `gate 0 to 1: ${g.verdict.toUpperCase()} — ${g.checks.map((c) => `${c.text}: ${c.verdict}`).join('; ')}${unread ? `; ${unread}` : ''}`);
  }
  return out.join('\n');
}

// ---- CLI ---------------------------------------------------------------------------------------
export const USAGE = 'usage: gate-report.mjs [--baseline <from>..<to>] --current <from>..<to> [--cycle <s>] [--json]';
// The windows and cycle argv names: { windows, cycle } or null on a usage error.
export function parseArgs(argv) {
  const opt = (k) => { const i = argv.indexOf(k); return i < 0 ? undefined : argv[i + 1] ?? ''; };
  const known = new Set(['--baseline', '--current', '--cycle', '--json']);
  for (let i = 0; i < argv.length; i += 1) {
    if (!known.has(argv[i])) return null;
    if (argv[i] !== '--json') i += 1;
  }
  if (opt('--current') === undefined) return null;
  const windows = [...(opt('--baseline') !== undefined ? [rangeWindow('baseline', opt('--baseline'))] : []), rangeWindow('current', opt('--current'))];
  if (!windows.every(Boolean)) return null;
  const c = opt('--cycle');
  if (c !== undefined && !/^[1-9]\d*$/.test(c)) return null;
  return { windows, cycle: c === undefined ? null : Number(c), json: argv.includes('--json') };
}

export function cli(argv, { out = console.log, err = console.error } = {}) {
  const a = parseArgs(argv);
  if (!a) { err(USAGE); return 2; }
  const records = gather();
  const cycle = a.cycle != null ? cycleOf(null, a.cycle) : cycleOf(E.repoSlug());
  if (a.json) {
    const figs = a.windows.map((w) => ({ ...w, ...figuresOf(records, w) }));
    out(JSON.stringify({ cycle, unread: records.unread, ledgerFrom: records.ledgerFrom, windows: figs,
      ...(figs.length === 2 ? { gate: gate({ baseline: figs[0], current: figs[1], cycleS: cycle.s }) } : {}) }, null, 2));
  } else out(reportText({ windows: a.windows, records, cycle }));
  return 0;
}

if (isMain(import.meta.url, process.argv[1])) process.exitCode = cli(process.argv.slice(2));
