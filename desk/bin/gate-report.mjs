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
// the lock files wrote rather than the broker) is reported apart.
// A class with fewer than MIN_WAITS waits is too few to judge.
//
// False stalls: each NOT PROGRESSING flag the pass raised in the window (a ticket ledger `waiting`
// event on `progress` with `escalated` set, pass/deadlines.mjs), judged by what its ticket did next in
// the ledger and its stop rows (stop-row.mjs): it is false where the same worker went on to finish the
// flagged stage (a later stage set, a handoff at a stage's end, the ticket done, a stop row of done or
// such a handoff) before any restart (a resume, a requeue, a new spawn, a handoff partway through the
// flagged stage, a reboot, a stop row of killed or failed) or a park or failure; otherwise it is
// real, or open while nothing has followed it yet. A repo whose ledger starts after a window does is
// named, as its flags before then are not read.
//
// The gate line (with both windows): pass when the current window's repair p90 is under one cycle,
// the repo's autopilot pass interval (its installed supervisor's, installed.mjs installedInterval, or
// --cycle), its standing p90 is no worse than the baseline's, and its false stalls per day are down at
// least 90% on the baseline's, counting its flags not yet decided as false. Any of those that is too
// few to judge, or that its undecided flags could still turn, makes the line too few to judge, never
// a pass.
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { LOCK_OF } from './admit-ledger.mjs';
import { allBatches } from './batches.mjs';
import { rangeWindow } from './cache-report.mjs';
import { roundStage } from './handoff.mjs';
import { DEFAULT_PASS_INTERVAL_S, installedInterval } from './installed.mjs';
import { leaseDir, logFile } from './leases.mjs';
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
// broker, priority }. `repoAt` is repoMatcher's. `broker` is the line's slot mode, or for a line from
// before lines carried it, `lease` where the broker wrote it (its lines carry the lease's `units`) and
// `off` where the lock files did. `priority` is the lever's mode, or null.
export function waitOf(e, repoAt) {
  if (e?.kind !== 'slot' || !['grant', 'gave-up'].includes(e.event) || LOCK_OF[e.key] !== 'test') return null;
  const at = Date.parse(e.at);
  if (!Number.isFinite(at) || !Number.isFinite(e.wait_s) || e.wait_s < 0) return null;
  const caller = CLASSES.includes(e.caller) ? e.caller : REPAIR_KEY.test(basename(String(e.worktree ?? ''))) ? 'repair' : 'standing';
  return { at, wait_s: e.wait_s, caller, repo: repoAt(String(e.worktree ?? '')), broker: e.slot_mode ?? (e.units != null ? 'lease' : 'off'), priority: e.priority_mode ?? null };
}

// The lease log's text as test lock waits, oldest first; a line that is not JSON is skipped.
export function waitsIn(text, repos) {
  const out = [];
  const repoAt = repoMatcher(repos);
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"wait_s"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const w = waitOf(e, repoAt);
    if (w) out.push(w);
  }
  return out;
}

// p50 and p90 of `waits`' seconds, and their count: { n, p50, p90, tooFew }.
export function waitStats(waits) {
  const xs = waits.map((w) => w.wait_s);
  return { n: xs.length, p50: quantile(xs, 0.5), p90: quantile(xs, 0.9), tooFew: xs.length < MIN_WAITS };
}

const countBy = (xs, f) => xs.reduce((m, x) => { const k = f(x) ?? 'not recorded'; m[k] = (m[k] ?? 0) + 1; return m; }, {});

// One part of a window's waits: stats by class, and by repo and class, and the modes its lines record.
export function waitPart(waits) {
  const byClass = (ws) => Object.fromEntries(CLASSES.map((c) => [c, waitStats(ws.filter((w) => w.caller === c))]));
  const repos = [...new Set(waits.map((w) => w.repo))].sort();
  return {
    classes: byClass(waits),
    repos: Object.fromEntries(repos.map((r) => [r, byClass(waits.filter((w) => w.repo === r))])),
    modes: { broker: countBy(waits, (w) => w.broker), priority: countBy(waits, (w) => w.priority) },
  };
}

// A window's waits ({ from, to } in ms, `to` exclusive): all of them, and the broker-off part and the
// rest apart.
export function lockWaits(waits, { from, to }) {
  const inside = waits.filter((w) => w.at >= from && w.at < to);
  return { all: waitPart(inside), off: waitPart(inside.filter((w) => w.broker === 'off')), on: waitPart(inside.filter((w) => w.broker !== 'off')) };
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
// and `stops` (stop rows, each with its ticket as `key`): [{ key, stage, at, verdict: false | real | open }].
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
    flags.push({ key: ev.key, stage: d.stage ?? null, at, verdict: verdictAfter(events, i + 1, stops, { key: ev.key, stage: d.stage, at }, mids.get(ev.key)) });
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

// A window's flags ({ from, to }): how many were raised in it, false, real and open, false per day,
// and the window's days.
export function falseStalls(flags, { from, to }) {
  const inside = flags.filter((f) => f.at >= from && f.at < to);
  const n = (v) => inside.filter((f) => f.verdict === v).length;
  const days = (to - from) / DAY_MS;
  return { flags: inside.length, false: n('false'), real: n('real'), open: n('open'), days, perDay: days > 0 ? n('false') / days : null };
}

// ---- the gate ----------------------------------------------------------------------------------
// What the phase gates' metrics share (phase1-metrics.mjs, phase2-metrics.mjs): whether `at` (ms) is in
// window { from, to }, `to` exclusive; a share as a whole percent; a figure to two places; and the verdict
// of its checks, where one fail outranks too few.
export const inside = (at, { from, to }) => at >= from && at < to;
export const pct = (x) => `${Math.floor(x * 100)}%`;
export const fixed = (x) => (x == null ? '-' : Number(x).toFixed(2));
export const verdictOf = (checks) => (checks.some((c) => c.verdict === 'fail') ? 'fail' : checks.some((c) => c.verdict === 'too few') ? 'too few to judge' : 'pass');
// The standing-class lock wait `now` against the baseline's `was`, as a check and as a metric row.
export const standingCheck = (now, was) => ({ name: 'standing lock wait', ...(now.tooFew || was.tooFew
  ? { verdict: 'too few', text: `standing lock wait: ${now.n} waits now, ${was.n} in the baseline, too few to judge` }
  : { verdict: now.p90 <= was.p90 ? 'pass' : 'fail', text: `standing lock wait p90 ${secs(now.p90)} against ${secs(was.p90)} in the baseline${now.p90 <= was.p90 ? '' : ', worse'}` }) });
export const standingMetric = (now, was) => ({ value: now.p90, waits: now.n, threshold: was.p90, baseline_waits: was.n, rule: 'not worse than the baseline' });

// The gate's verdict from the baseline's and the current window's figures and one cycle's seconds:
// { verdict: pass | fail | too few to judge, checks: [{ name, verdict, text }] }.
export function gate({ baseline, current, cycleS }) {
  const fmt = secs;
  const repair = current.locks.all.classes.repair;
  const standing = current.locks.all.classes.standing, was = baseline.locks.all.classes.standing;
  const stall = current.stalls, wasStall = baseline.stalls;
  const checks = [
    repair.tooFew
      ? { name: 'repair', verdict: 'too few', text: `repair lock wait: ${repair.n} waits, too few to judge` }
      : { name: 'repair', verdict: repair.p90 < cycleS ? 'pass' : 'fail', text: `repair lock wait p90 ${fmt(repair.p90)} ${repair.p90 < cycleS ? 'is under' : 'is not under'} one cycle (${fmt(cycleS)})` },
    standingCheck(standing, was),
    !wasStall.false
      ? { name: 'false stalls', verdict: 'too few', text: 'false stalls: none in the baseline to cut, too few to judge' }
      : (() => {
        const cut = 1 - stall.perDay / wasStall.perDay;
        // Its flags not yet decided could each still prove false: a pass holds only if it would with them.
        const open = stall.open ?? 0;
        const worst = open ? 1 - (stall.perDay + open / stall.days) / wasStall.perDay : cut;
        const verdict = cut < FALSE_STALL_CUT ? 'fail' : worst >= FALSE_STALL_CUT ? 'pass' : 'too few';
        return { name: 'false stalls', verdict,
          text: `false stalls ${perDay(stall.perDay)} against ${perDay(wasStall.perDay)} in the baseline, ${cut >= 0 ? `down ${Math.floor(cut * 100)}%` : `up ${Math.floor(-cut * 100)}%`} (pass at ${FALSE_STALL_CUT * 100}%)`
            + (verdict === 'too few' ? `, but ${open} flag${open === 1 ? '' : 's'} not yet decided could still take it under` : '') };
      })(),
  ];
  return { verdict: verdictOf(checks), checks };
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

// The records the report reads: { waits, flags, unread, ledgerFrom } with `unread` the repos whose
// ledger has none, and `ledgerFrom` each read ledger's first event's time in ms, by repo.
export function gather({ repos = configuredRepoRecords(), dir = leaseDir() } = {}) {
  let text = '';
  try { text = readFileSync(logFile(dir), 'utf8'); } catch { /* no log: no waits */ }
  const waits = waitsIn(text, repos);
  const flags = [], unread = [], ledgerFrom = {};
  for (const r of repos) {
    if (!existsSync(join(r.ledger, 'ledger'))) { unread.push(r.slug); continue; }
    let events = [];
    try { events = readLedger(r.ledger).events; } catch { unread.push(r.slug); continue; }
    const first = Date.parse(events[0]?.at);
    if (Number.isFinite(first)) ledgerFrom[r.slug] = first;
    flags.push(...stallFlags(events, stopRows(r.states)).map((f) => ({ ...f, repo: r.slug })));
  }
  return { waits, flags, unread, ledgerFrom };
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
export function windowText(name, w, figures) {
  const { locks, stalls } = figures;
  return [`${name} ${dayOf(w.from)}..${dayOf(w.to - 1)}`,
    '  lock wait (the test lock):',
    ...partLines('all, as the gate reads them', locks.all).map((l) => `  ${l}`),
    ...partLines('broker on', locks.on).map((l) => `  ${l}`),
    ...partLines('broker off', locks.off).map((l) => `  ${l}`),
    `  NOT PROGRESSING flags: ${stalls.flags}, false stalls ${stalls.false} (${perDay(stalls.perDay)}), real ${stalls.real}, not yet decided ${stalls.open}`,
    ...Object.entries(stalls.lateLedgers ?? {}).map(([r, ms]) => `  ${r}'s ticket ledger starts ${dayOf(ms)}: its flags before then are not read`)].join('\n');
}

// A window's figures; its stalls name the repos whose ledger starts after the window does.
export function figuresOf(records, w) {
  const late = Object.fromEntries(Object.entries(records.ledgerFrom ?? {}).filter(([, ms]) => ms > w.from));
  return { locks: lockWaits(records.waits, w), stalls: { ...falseStalls(records.flags, w), lateLedgers: late } };
}

export function reportText({ windows, records, cycle }) {
  const out = [`gate report: one cycle is ${secs(cycle.s)} (${cycle.from})`];
  const unread = records.unread.length ? `no ticket ledger to read flags from: ${records.unread.join(', ')}` : null;
  if (unread) out.push(unread);
  const figs = windows.map((w) => figuresOf(records, w));
  windows.forEach((w, i) => out.push('', windowText(w.name, w, figs[i])));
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

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
if (isMain) process.exitCode = cli(process.argv.slice(2));
