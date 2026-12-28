// suite: gate report (test lock wait by caller class and repo, false NOT PROGRESSING flags, the Gate 0 to 1 line)
// layer: L1
// covers: desk/bin/gate-report.mjs, desk/bin/gate-conditions.mjs
// gate-report.mjs over recorded lease lines, ledger events and stop rows: two repos, a repair and a
// standing caller, lines from before the caller and modes were recorded, a broker-off part, and flags
// that a later stage, a handoff, a resume, a kill and nothing at all follow. Then gate-conditions.mjs:
// readable days, usage pauses, progress spells, holds, the lock-order split, a row's criteria, its
// requires and its window rule.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from '../desk/bin/desk-env.mjs';
import * as C from '../desk/bin/gate-conditions.mjs';
import * as G from '../desk/bin/gate-report.mjs';
import { rangeWindow } from '../desk/bin/cache-report.mjs';
import { waitFields } from '../desk/bin/leases.mjs';
import { append as ledgerAppend } from '../desk/bin/ticket-ledger.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
// A passing check prints its name alone: tests/run.sh fails a suite whose output holds FAIL anywhere,
// and the gate line a check reads can itself say FAIL.
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(ok ? `ok   ${name}` : `FAIL ${name}: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`); };

const REPOS = [
  { slug: 'acme__widgets', root: '/x/widgets', worktrees: '/x/widgets-worktrees' },
  { slug: 'acme__gadgets', root: '/y/gadgets', worktrees: '/y/trees' },
];
const day = (d, h = 10) => new Date(2026, 10, d, h).getTime();
const iso = (d, h = 10, m = 0) => new Date(2026, 10, d, h, m).toISOString();
const line = (o) => JSON.stringify({ kind: 'slot', event: 'grant', key: 'test', queue: 0, ...o });

// ---- the wait lines record their caller and modes --------------------------------------------
t('a wait line records its caller class and the modes in force',
  waitFields({ cls: 'test', worktree: '/w', waited: 5, queue: 1, sample: null, caller: 'repair', priority: 'on', broker: 'on' }),
  { class: 'test', worktree: '/w', wait_s: 5, queue: 1, load_1m: null, mem_free_pct: null, compressed_gb: null, caller: 'repair', priority_mode: 'on', slot_mode: 'on' });

// ---- one line as a wait ----------------------------------------------------------------------
const AT = G.repoMatcher(REPOS);
t('repoMatcher: a worktree under a repo\'s worktrees folder', AT('/y/trees/DS-4'), 'acme__gadgets');
t('repoMatcher: the main checkout', AT('/x/widgets'), 'acme__widgets');
t('repoMatcher: a folder no repo holds', AT('/z/elsewhere'), 'other');
t('repoMatcher: a sibling folder sharing a prefix is not inside', AT('/x/widgets-old/DS-1'), 'other');
const recorded = G.waitOf({ kind: 'slot', event: 'grant', key: 'tsc', at: iso(2), wait_s: 30, worktree: '/x/widgets-worktrees/DS-1', caller: 'standing', priority_mode: 'log', slot_mode: 'on', id: 'L-1' }, AT);
t('a recorded line keeps its caller and modes', [recorded.caller, recorded.repo, recorded.broker, recorded.priority], ['standing', 'acme__widgets', 'on', 'log']);
// An older line as the lock files wrote it (slot-lease.mjs note): the wait fields, no lease's units.
const oldRepair = G.waitOf({ kind: 'slot', event: 'gave-up', key: 'test', at: iso(2), wait_s: 900, worktree: '/x/widgets-worktrees/base-red-main-20261130000656', class: 'test', queue: 0 }, AT);
t('an older line from a repair\'s worktree is a repair, and one the lock files wrote had the broker off', [oldRepair.caller, oldRepair.broker, oldRepair.priority], ['repair', 'off', null]);
t('an older grant the broker wrote reads as a lease', G.waitOf({ kind: 'slot', event: 'grant', key: 'test', at: iso(2), wait_s: 1, worktree: '/x/widgets', id: 'L-2', units: 1, owner: 9, label: 'test' }, AT).broker, 'lease');
// The broker's gave-up line (leases.mjs place) has no lease id, but carries the units it asked for.
t('an older gave-up the broker wrote reads as a lease, not broker off',
  G.waitOf({ kind: 'slot', event: 'gave-up', key: 'test', at: iso(2), wait_s: 900, worktree: '/x/widgets', units: 1, owner: 9, label: 'test', why: 'full' }, AT).broker, 'lease');
t('a light, browser or queued line is not a test lock wait',
  [{ key: 'light' }, { key: 'browser' }, { event: 'queued' }, { kind: 'port' }, { wait_s: 'x' }].map((o) => G.waitOf({ kind: 'slot', event: 'grant', key: 'test', at: iso(2), wait_s: 3, worktree: '/x/widgets', ...o }, AT)),
  [null, null, null, null, null]);
t('a lint under tsc is a test lock wait', G.waitOf({ kind: 'slot', event: 'grant', key: 'lint', at: iso(2), wait_s: 3, worktree: '/x/widgets' }, AT)?.wait_s, 3);
t('waitsIn skips a line that is not JSON', G.waitsIn(`${line({ at: iso(2), wait_s: 4, worktree: '/x/widgets' })}\n{"wait_s": oops\n`, REPOS).length, 1);

// ---- AC1, AC4, AC5: lock wait by class and repo, too few, the broker-off part ------------------
// 25 standing waits 1..25s in widgets with the broker on, 5 repair waits in gadgets, 3 broker-off waits.
const lines = [
  ...Array.from({ length: 25 }, (_, i) => line({ at: iso(3, 10, i), wait_s: i + 1, worktree: '/x/widgets-worktrees/DS-1', caller: 'standing', priority_mode: 'on', slot_mode: 'on', id: `L-${i}` })),
  ...Array.from({ length: 5 }, (_, i) => line({ at: iso(3, 11, i), wait_s: 10 * (i + 1), worktree: '/y/trees/base-main', caller: 'repair', priority_mode: 'on', slot_mode: 'on', id: `R-${i}` })),
  ...Array.from({ length: 3 }, (_, i) => line({ at: iso(3, 12, i), wait_s: 600, worktree: '/x/widgets-worktrees/DS-2', caller: 'standing', slot_mode: 'off' })),
  line({ at: iso(9), wait_s: 5000, worktree: '/x/widgets', caller: 'standing', slot_mode: 'on' }),
].join('\n');
const waits = G.waitsIn(lines, REPOS);
const lw = G.lockWaits(waits, { from: day(1, 0), to: day(8, 0) });
t('AC1 standing p50 and p90 with the broker on', [lw.on.classes.standing.n, lw.on.classes.standing.p50, lw.on.classes.standing.p90], [25, 13, 22.6]);
t('AC1 by repo', Object.keys(lw.on.repos), ['acme__gadgets', 'acme__widgets']);
t('AC1 the repair waits are gadgets\'', [lw.on.repos.acme__gadgets.repair.n, lw.on.repos.acme__widgets.repair.n], [5, 0]);
t('AC1 the modes in force', lw.on.modes, { broker: { on: 30 }, priority: { on: 30 } });
t('AC4 a class with fewer than 20 waits is too few to judge', [lw.on.classes.repair.tooFew, lw.on.classes.standing.tooFew], [true, false]);
t('AC5 the broker-off part apart', [lw.off.classes.standing.n, lw.off.classes.standing.p90, lw.all.classes.standing.n], [3, 600, 28]);
t('a wait after the window is left out', lw.all.classes.standing.p90 < 5000, true);

// ---- AC2: false stalls -------------------------------------------------------------------------
let seq = 0;
const ev = (key, type, data, at) => ({ seq: ++seq, key, type, data, at });
const flag = (key, stage, at) => ev(key, 'waiting', { on: 'progress', since: iso(2, 9), deadline: at, escalate_to: 'person', stage, escalated: at }, at);
const events = [
  // A: flagged at Stage 4, the same worker reaches 4b: false.
  flag('A', '4', iso(2, 10)), ev('A', 'legacy_set', { fields: { stage: '4b' } }, iso(2, 11)),
  // The wait written again after it escalated is the same flag.
  flag('A', '4', iso(2, 10)),
  // B: flagged, then handed off at the stage's end: false.
  flag('B', '3', iso(2, 10)), ev('B', 'triaged', { questions: [] }, iso(2, 12)), ev('B', 'legacy_set', { fields: { handoff: 'pending', handoff_stage: '4' } }, iso(2, 12)),
  // C: flagged, killed and resumed: real.
  flag('C', '4', iso(2, 10)), ev('C', 'legacy_set', { fields: { resume: 'pending' } }, iso(2, 13)), ev('C', 'spawned', { worker: 's', round: 1 }, iso(2, 14)), ev('C', 'legacy_set', { fields: { stage: '5' } }, iso(2, 15)),
  // D: flagged, nothing after: open.
  flag('D', '4', iso(3, 10)),
  // E: flagged, then the ticket finished: false.
  flag('E', '7', iso(3, 10)), ev('E', 'finished', { pr: 9, fields: null }, iso(3, 11)),
  // F: flagged, its stop row says reaped before any ledger word: real.
  flag('F', '4', iso(3, 10)), ev('F', 'legacy_set', { fields: { stage: '4b' } }, iso(3, 14)),
  // G: a mergeability escalation is not a NOT PROGRESSING flag.
  ev('G', 'waiting', { on: 'mergeability', since: iso(3), deadline: iso(3), escalate_to: 'person', escalated: iso(3) }, iso(3)),
  // H: flagged after the window.
  flag('H', '4', iso(9, 10)),
  // I: flagged at Stage 7, then handed off partway through Stage 7 (pass.mjs handedOff): a fresh session restarts it, real.
  flag('I', '7', iso(4, 10)), ev('I', 'legacy_set', { fields: { state: 'triaged', handoff: 'pending', handoff_stage: '7', handoff_mid: '7' } }, iso(4, 11)),
  // J: flagged, then requeued to a new worker (queue.mjs requeue clears the session): real.
  flag('J', '4', iso(4, 10)), ev('J', 'legacy_set', { fields: { state: 'triaged', session_id: null, resume: null, handoff: 'pending', handoff_stage: '4' } }, iso(4, 11)),
  // K, L, M: flagged, then only a stop row: a handoff at the stage's end, a reboot, a handoff partway through.
  flag('K', '4', iso(4, 10)), flag('L', '4', iso(4, 10)), flag('M', '4', iso(4, 10)),
  // N: handed off partway through Stage 7, its next session flagged, then handed off partway through 7
  // again. The ledger writes only changed fields, so that second handoff leaves handoff_mid out: real.
  ev('N', 'legacy_set', { fields: { state: 'triaged', handoff: 'pending', handoff_stage: '7', handoff_mid: '7' } }, iso(4, 8)),
  ev('N', 'legacy_set', { fields: { state: 'running', handoff: null, session_id: 's2' } }, iso(4, 9)),
  flag('N', '7', iso(4, 10)), ev('N', 'legacy_set', { fields: { state: 'triaged', handoff: 'pending', session_id: 's2' } }, iso(4, 11)),
  // O, P, Q: a real wait's stage is the worker's marker ("7/9", pass/advance.mjs), while handoff_mid and a
  // stop row's host_action hold the bare stage. O hands off partway through 7 and P's stop row starts 4
  // again: real. Q reaches 4b: false.
  flag('O', '7/9', iso(4, 10)), ev('O', 'legacy_set', { fields: { state: 'triaged', handoff: 'pending', handoff_stage: '7', handoff_mid: '7' } }, iso(4, 11)),
  flag('P', '4/9', iso(4, 10)),
  flag('Q', '4/9', iso(4, 10)), ev('Q', 'legacy_set', { fields: { stage: '4b/9' } }, iso(4, 11)),
];
const stops = [{ key: 'F', class: 'killed', reaped: true, at: iso(3, 12) }, { key: 'D', class: 'done', at: iso(1) },
  { key: 'K', class: 'handoff', marker: 'AUTOPILOT_HANDOFF', host_action: 'start-stage-4b', at: iso(4, 11) },
  { key: 'L', class: 'handoff', marker: 'AUTOPILOT_REBOOT', host_action: 'resume-pending', at: iso(4, 11) },
  { key: 'M', class: 'handoff', marker: null, host_action: 'start-stage-4', at: iso(4, 11) },
  { key: 'P', class: 'handoff', marker: 'AUTOPILOT_HANDOFF', host_action: 'start-stage-4', at: iso(4, 11) }];
const flags = G.stallFlags(events, stops);
t('AC2 each flag judged', Object.fromEntries(flags.map((f) => [f.key, f.verdict])),
  { A: 'false', B: 'false', C: 'real', D: 'open', E: 'false', F: 'real', H: 'open', I: 'real', J: 'real', K: 'false', L: 'real', M: 'real', N: 'real', O: 'real', P: 'real', Q: 'false' });
t('AC2 a flag keeps its stage', flags.find((f) => f.key === 'A').stage, '4');
const fs = G.falseStalls(flags, { from: day(1, 0), to: day(8, 0) });
t('AC2 the window\'s counts', [fs.flags, fs.false, fs.real, fs.open], [15, 5, 9, 1]);
t('AC2 false stalls per day', fs.perDay, 5 / 7);

// ---- AC3, AC4: the gate line ---------------------------------------------------------------------
const stats = (n, p90) => ({ n, p50: p90 / 2, p90, tooFew: n < G.MIN_WAITS });
const fig = ({ repair = stats(30, 100), standing = stats(40, 300), perDay = 1, falses = 7 } = {}) => ({
  locks: { all: { classes: { repair, standing } } }, stalls: { false: falses, perDay } });
const base = fig({ perDay: 2, falses: 14 });
t('AC3 pass: repair p90 under one cycle, standing no worse, false stalls down 90%',
  G.gate({ baseline: base, current: fig({ repair: stats(25, 150), standing: stats(40, 300), perDay: 0.2, falses: 1 }), cycleS: 180 }).verdict, 'pass');
t('AC3 fail: repair p90 of a cycle or more', G.gate({ baseline: base, current: fig({ repair: stats(25, 180), perDay: 0.1 }), cycleS: 180 }).checks.map((c) => c.verdict), ['fail', 'pass', 'pass']);
t('AC3 fail: standing worse than baseline', G.gate({ baseline: base, current: fig({ repair: stats(25, 10), standing: stats(40, 301), perDay: 0.1 }), cycleS: 180 }).verdict, 'fail');
t('AC3 fail: false stalls down only 85%', G.gate({ baseline: base, current: fig({ repair: stats(25, 10), perDay: 0.3 }), cycleS: 180 }).checks[2].verdict, 'fail');
t('AC4 too few repair waits is too few to judge, never a pass',
  G.gate({ baseline: base, current: fig({ repair: stats(19, 10), perDay: 0 }), cycleS: 180 }).verdict, 'too few to judge');
t('AC4 too few standing waits in the baseline', G.gate({ baseline: fig({ standing: stats(3, 1), perDay: 2 }), current: fig({ repair: stats(25, 10), perDay: 0 }), cycleS: 180 }).checks[1].verdict, 'too few');
t('a fail outranks too few', G.gate({ baseline: base, current: fig({ repair: stats(5, 10), standing: stats(40, 999), perDay: 0 }), cycleS: 180 }).verdict, 'fail');
t('no false stalls in the baseline is too few to judge', G.gate({ baseline: fig({ perDay: 0, falses: 0 }), current: fig({ repair: stats(25, 10), perDay: 0 }), cycleS: 180 }).checks[2].verdict, 'too few');
// Baseline 2/day; now 0 false over 7 days with flags not yet decided: 1 could leave it down 93%, 2 only 86%.
const undecided = (open) => G.gate({ baseline: base, current: { ...fig({ repair: stats(25, 10), perDay: 0, falses: 0 }), stalls: { false: 0, perDay: 0, open, days: 7 } }, cycleS: 180 }).checks[2];
t('flags not yet decided that cannot take the cut under still pass', undecided(1).verdict, 'pass');
t('flags not yet decided that could take the cut under are too few to judge, never a pass', [undecided(2).verdict, undecided(2).text.endsWith('2 flags not yet decided could still take it under')], ['too few', true]);

// ---- one cycle: the repo's pass interval -----------------------------------------------------------
t('one cycle is the installed supervisor\'s interval', G.cycleOf('acme__widgets', null, () => '240').s, 240);
t('with no supervisor installed it is the default', G.cycleOf('acme__widgets', null, () => null).s, 180);
t('a supervisor that names no interval is not called uninstalled', G.cycleOf('acme__widgets', null, () => '?'), { s: 180, from: 'the default pass interval: the supervisor installed for acme__widgets names none' });
t('--cycle stands in for it', G.cycleOf('acme__widgets', 90, () => '240'), { s: 90, from: '--cycle' });

// ---- arguments ---------------------------------------------------------------------------------------
t('both windows', G.parseArgs(['--baseline', '2026-11-24..2026-11-28', '--current', '2026-12-01..2026-12-07']).windows.map((w) => w.name), ['baseline', 'current']);
t('a window with no current is a usage error', G.parseArgs(['--baseline', '2026-11-24..2026-11-28']), null);
t('an unknown flag is a usage error', G.parseArgs(['--current', '2026-12-01..2026-12-07', '--days', '3']), null);
t('a bad cycle is a usage error', G.parseArgs(['--current', '2026-12-01..2026-12-07', '--cycle', '0']), null);

// ---- the records on disk: the lease log, a repo's ledger and its stop rows ------------------------
const T = scratch('desk-gate-');
const leases = join(T, 'machine');
mkdirSync(leases, { recursive: true });
// The log starts on Nov 1, so both windows' waits were kept whole.
writeFileSync(join(leases, 'leases.log.jsonl'), `${line({ at: iso(1, 0), event: 'queued' })}\n${lines}\n`);
const ledgerDir = join(T, 'repos', 'acme__widgets');
mkdirSync(ledgerDir, { recursive: true });
ledgerAppend(ledgerDir, [{ type: 'waiting', batch: 'standing', key: 'DS-1', at: iso(3, 10), data: { on: 'progress', since: iso(3, 9), deadline: iso(3, 10), escalate_to: 'person', stage: '4', escalated: iso(3, 10) } },
  { type: 'legacy_set', batch: 'standing', key: 'DS-1', at: iso(3, 11), data: { fields: { stage: '4b' } } }], { by: 'test' });
const state = join(T, 'state');
mkdirSync(join(state, 'workers'), { recursive: true });
writeFileSync(join(state, 'workers', 'DS-1.stops.jsonl'), `${JSON.stringify({ session: 's', class: 'done', at: iso(3, 12) })}\n{cut`);
t('stop rows carry their ticket', G.stopRows([state, join(T, 'nowhere')]).map((r) => [r.key, r.class]), [['DS-1', 'done']]);
const records = G.gather({ dir: leases, repos: [{ ...REPOS[0], ledger: ledgerDir, states: [state] }, { ...REPOS[1], ledger: join(T, 'repos', 'acme__gadgets'), states: [] }], readLevers: () => [] });
t('gather: the waits, the flags and the repos with no ledger', [records.waits.length, records.flags.map((f) => [f.key, f.verdict, f.repo]), records.unread], [34, [['DS-1', 'false', 'acme__widgets']], ['acme__gadgets']]);
t('gather: when each read ledger starts', records.ledgerFrom, { acme__widgets: Date.parse(iso(3, 10)) });
const text = G.reportText({ windows: [{ name: 'baseline', from: day(1, 0), to: day(4, 0) }, { name: 'current', from: day(1, 0), to: day(8, 0) }], records, cycle: { s: 180, from: '--cycle' } });
t('the report names the cycle', text.split('\n')[0], 'gate report: one cycle is 3.0m (--cycle)');
t('the report gives the waits the gate reads', text.includes('all, as the gate reads them: repair 5 waits'), true);
t('the report gives the broker-off part apart', text.includes('broker off: repair 0 waits, too few to judge; standing 3 waits, p50 10.0m, p90 10.0m, too few to judge'), true);
t('the report names a ledger that starts after the window', text.includes('acme__widgets\'s ticket ledger starts '), true);
// The ledger starts Nov 3: one false stall over the baseline's one readable day, then the same one over
// the current window's five: down 80%, which fails, and a fail outranks too few.
t('the report ends with one gate line', text.split('\n').at(-1),
  'gate 0 to 1: FAIL — repair lock wait: 5 waits, too few to judge: too few; standing lock wait p90 3.3m against 3.3m in the baseline: pass; '
  + 'false stalls 0.20/day against 1.00/day in the baseline, down 80% (pass at 90%): fail; no ticket ledger to read flags from: acme__gadgets');
t('the report gives false flags per 100 progress spells for both windows',
  text.split('\n').filter((l) => l.startsWith('  NOT PROGRESSING flags:')).map((l) => l.includes('100.00 per 100 progress spells (1 spells)')), [true, true]);

// ---- days whose waits were not kept -------------------------------------------------------------------
{
  const w = { from: day(1, 12), to: day(6, 12) };
  t('a day is kept only where one span holds all of it that is in the window',
    [G.daysNotKept(w, [{ from: day(1, 12), to: Infinity }]), G.daysNotKept(w, [{ from: day(2, 1), to: day(4, 5) }, { from: day(4, 6), to: Infinity }]), G.daysNotKept(w, []), G.daysNotKept(w, null)],
    [[], ['2026-11-01', '2026-11-02', '2026-11-04'], ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], []]);
  const at = (spans) => ({ locks: G.lockWaits(waits, { from: day(1, 0), to: day(8, 0) }, {}, spans), stalls: { false: 7, perDay: 0 } });
  const g = G.gate({ baseline: base, current: at([{ from: day(4, 0), to: Infinity }]), cycleS: 180, rules: { minWaits: { standing: 20 } } });
  t('AC6: a window with days not kept is too few to judge for both classes, naming them, whatever a row\'s own minimum',
    g.checks.slice(0, 2).map((c) => [c.verdict, c.text]),
    [['too few', 'repair lock wait: 5 waits, too few to judge: the waits of 2026-11-01..2026-11-03 were not kept'],
      ['too few', 'standing lock wait: 28 waits now, 40 in the baseline, too few to judge: the waits of 2026-11-01..2026-11-03 were not kept']]);
  let bad = '';
  try { G.savedWait({ value: 860, gate: '0-1' }); } catch (e) { bad = e.message; }
  t('a saved baseline that does not say how many waits it is from is refused', /^its saved baseline lock wait needs/.test(bad), true);
}

// ---- DS-1655 AC1: false stalls divide by readable ledger days --------------------------------------
const DAY = 86_400_000;
const dec = (d, h = 10, m = 0) => new Date(2026, 11, d, h, m).getTime();
const nov = (d, h = 10) => new Date(2026, 10, d, h).getTime();
{
  // 81 false flags on Nov 26..28 in a ledger that starts Nov 26 08:00, read over Nov 24..28.
  const fl = Array.from({ length: 81 }, (_, i) => ({ key: `K-${i}`, stage: '4', at: nov(26 + (i % 3), 9 + (i % 10)), verdict: 'false', repo: 'r' }));
  const base = G.figuresOf({ waits: [], flags: fl, spells: [], ledgerFrom: { r: nov(26, 8) }, pauses: {} }, rangeWindow('baseline', '2026-11-24..2026-11-28'));
  t('AC1: 81 false flags over 3 readable days is 27.0/day, not 16.20', [base.stalls.perDay, base.stalls.byRepo.r.days], [27, 3]);
}

// ---- DS-1655 AC2: usage-paused time is left out -----------------------------------------------------
{
  const pauseEvents = [
    { key: 'A', type: 'legacy_set', at: new Date(dec(13, 6, 47)).toISOString(), data: { fields: { usage_paused: { type: 'seven_day', resets_at: 'x' } } } },
    { key: 'B', type: 'legacy_set', at: new Date(dec(13, 7)).toISOString(), data: { fields: { usage_paused: { type: 'seven_day' } } } },
    { key: 'C', type: 'legacy_set', at: new Date(dec(11, 1)).toISOString(), data: { fields: { usage_paused: { type: 'five_hour' } } } },
    { key: 'C', type: 'legacy_set', at: new Date(dec(11, 3)).toISOString(), data: { fields: { usage_paused: null } } },
    { key: 'B', type: 'parked', at: new Date(dec(13, 9)).toISOString(), data: {} },
  ];
  const pauses = C.pausesIn(pauseEvents);
  t('AC2: pauses from the ledger, merged, the last still open', pauses, [{ from: dec(11, 1), to: dec(11, 3) }, { from: dec(13, 6, 47), to: Infinity }]);
  // 4 false flags and 40 spells while the repo ran; 5 flags and 10 spells inside the Dec 11 pause, and 3
  // and 5 inside the open one, which neither window counts.
  const fl = [...Array.from({ length: 4 }, (_, i) => ({ key: `F-${i}`, stage: '4', at: dec(10 + (i % 3), 12), verdict: 'false', repo: 'r' })),
    ...Array.from({ length: 5 }, (_, i) => ({ key: `P-${i}`, stage: '4', at: dec(11, 2), verdict: 'false', repo: 'r' })),
    ...Array.from({ length: 3 }, (_, i) => ({ key: `Q-${i}`, stage: '4', at: dec(14, 12), verdict: 'false', repo: 'r' }))];
  const sp = [...Array.from({ length: 40 }, (_, i) => ({ key: `S-${i}`, at: dec(10 + (i % 3), 11), repo: 'r' })),
    ...Array.from({ length: 10 }, (_, i) => ({ key: `P-${i}`, at: dec(11, 1, 30), repo: 'r' })),
    ...Array.from({ length: 5 }, (_, i) => ({ key: `Q-${i}`, at: dec(14, 11), repo: 'r' }))];
  const rec = { waits: [], flags: fl, spells: sp, ledgerFrom: { r: dec(1) }, pauses: { r: pauses } };
  const short = G.figuresOf(rec, rangeWindow('a', '2026-12-10..2026-12-12'));
  const long = G.figuresOf(rec, rangeWindow('b', '2026-12-10..2026-12-16'));
  t('AC2: flags and spells while paused are left out', [short.stalls.false, short.stalls.spells, long.stalls.false, long.stalls.spells], [4, 40, 4, 40]);
  t('AC2: adding paused days leaves the per-spell rate as it was', [short.stalls.per100, long.stalls.per100], [10, 10]);
  t('AC2: the paused hours are counted', [short.stalls.pausedMs / 3_600_000, Math.round(long.stalls.pausedMs / 60_000)], [2, 2 * 60 + (4 * 24 - 6) * 60 - 47]);
  const tx = G.reportText({ windows: [rangeWindow('baseline', '2026-12-10..2026-12-12'), rangeWindow('current', '2026-12-10..2026-12-16')], records: { ...rec, unread: [] }, cycle: { s: 180, from: '--cycle' } });
  t('AC2: the report prints the paused hours it left out', tx.includes('r: false stalls 4 over 2.92 readable days (1.37/day), 10.00 per 100 progress spells (40 spells); 2.0h usage-paused left out'), true);
  t('AC2: a wait while its repo was paused is left out', G.lockWaits([{ at: dec(14), wait_s: 5, caller: 'standing', repo: 'r', broker: 'on' }, { at: dec(14), wait_s: 5, caller: 'standing', repo: 'q', broker: 'on' }], rangeWindow('c', '2026-12-10..2026-12-16'), { r: pauses }).all.classes.standing.n, 1);
  t('active time from a start, stepping over pauses; null inside an open one', [C.activeUntil(dec(11, 0), 3 * 3_600_000, pauses), C.activeUntil(dec(13), DAY, pauses)], [dec(11, 5), null]);
}

// ---- DS-1655: progress spells -----------------------------------------------------------------------
{
  const w = (key, since, extra = {}) => ({ key, type: 'waiting', at: since, data: { on: 'progress', since, ...extra } });
  const sp = C.progressSpells([w('A', iso(2, 9)), w('A', iso(2, 9), { escalated: iso(2, 10) }), { key: 'A', type: 'waited', at: iso(2, 11), data: { on: 'progress' } },
    w('A', iso(2, 12)), w('B', iso(2, 9)), { key: 'B', type: 'finished', at: iso(2, 10), data: {} }, w('B', iso(2, 13)),
    { key: 'C', type: 'waiting', at: iso(2), data: { on: 'mergeability', since: iso(2) } }]);
  t('a spell runs from its wait\'s first waiting event to its waited; a wait written again is the same spell', sp.map((s) => s.key), ['A', 'A', 'B', 'B']);
  const moved = C.progressSpells([w('D', iso(2, 9), { stage: '4' }), w('D', iso(2, 10), { stage: '4' }), w('D', iso(2, 10), { stage: '4', escalated: iso(2, 11) }),
    w('D', iso(2, 12), { stage: '5' })]);
  t('a wait replaced by another stage\'s is a new spell; a spell\'s time is its wait\'s last since', moved.map((s) => s.at), [day(2, 10), day(2, 12)]);
  const flagged = G.stallFlags([w('D', iso(2, 10), { stage: '4' }), w('D', iso(2, 10), { stage: '4', escalated: iso(2, 11) })]);
  t('a flag carries the start of the spell it escalated', flagged.map((f) => [f.at, f.spellAt]), [[day(2, 11), day(2, 10)]]);
  // A spell started the day before the window, escalated in it: per day it counts, per spell it does not.
  const fs = G.falseStalls([{ key: 'E', at: day(3, 1), spellAt: day(2, 23), verdict: 'false' }], { from: day(3, 0), to: day(4, 0) }, { spells: [{ key: 'E', at: day(2, 23) }] });
  t('per spell, a flag counts with its spell\'s window, so no flag goes without its spell', [fs.false, fs.spells, fs.spellFalse, fs.per100], [1, 0, 0, null]);
}

// ---- DS-1655 AC4: the wait lines record lock-order and the lane, and the report splits by it -------------
t('AC4: a wait line records the lock-order mode and its lane',
  waitFields({ cls: 'test', worktree: '/w', waited: 5, queue: 1, sample: null, order: 'shadow', lane: 'shared' }),
  { class: 'test', worktree: '/w', wait_s: 5, queue: 1, load_1m: null, mem_free_pct: null, compressed_gb: null, order_mode: 'shadow', lane: 'shared' });
{
  const ws = G.waitsIn([
    ...Array.from({ length: 20 }, (_, i) => line({ at: iso(3, 10, i), wait_s: i + 1, worktree: '/y/trees/base-main', caller: 'repair', slot_mode: 'on', order_mode: 'fifo-repair-bounded', lane: 'shared' })),
    ...Array.from({ length: 5 }, (_, i) => line({ at: iso(3, 11, i), wait_s: 300, worktree: '/y/trees/base-main', caller: 'repair', slot_mode: 'on', order_mode: 'shadow' })),
    line({ at: iso(3, 12), wait_s: 900, worktree: '/y/trees/base-main', caller: 'repair', slot_mode: 'on' }),
  ].join('\n'), REPOS);
  t('AC4: a wait keeps its order and lane', [ws[0].order, ws[0].lane, ws.at(-1).order], ['fifo-repair-bounded', 'shared', null]);
  const lk = G.lockWaits(ws, { from: day(1, 0), to: day(8, 0) });
  t('AC4: lock waits by lock-order mode', Object.fromEntries(Object.entries(lk.orders).map(([o, p]) => [o, [p.classes.repair.n, p.classes.repair.p90]])),
    { 'fifo-repair-bounded': [20, 18.1], 'not recorded': [1, 900], shadow: [5, 300] });
  const tx = G.windowText('current', { from: day(1, 0), to: day(8, 0) }, { locks: lk, stalls: G.falseStalls([], { from: day(1, 0), to: day(8, 0) }) });
  t('AC4: the report prints lock wait p90 by lock-order mode', tx.includes('broker on, lock-order fifo-repair-bounded: repair 20 waits, p50 11s, p90 18s'), true);
}

// ---- DS-1655: test lock holds -----------------------------------------------------------------------------
{
  const L = (o) => ({ kind: 'slot', key: 'test', ...o });
  const hs = C.holdsIn([L({ event: 'grant', id: 'a', at: iso(3, 10), wait_s: 1, worktree: '/x/widgets', caller: 'standing' }), L({ event: 'grant', id: 'b', at: iso(3, 10), wait_s: 1 }),
    L({ event: 'release', id: 'a', at: iso(3, 10, 30) }), L({ event: 'lapse', id: 'b', at: iso(3, 11) }), L({ event: 'release', id: 'c', at: iso(3, 11) }), { kind: 'slot', key: 'browser', event: 'grant', id: 'd', at: iso(3) }]);
  t('a hold runs from its grant to its release or lapse', hs.map((h) => [h.grant.id, h.hold_s]), [['a', 1800], ['b', 3600]]);
  const recs = G.leaseRecords([JSON.stringify(L({ event: 'grant', id: 'a', at: iso(3, 10), wait_s: 1, worktree: '/x/widgets', caller: 'standing' })), JSON.stringify(L({ event: 'release', id: 'a', at: iso(3, 10, 30) }))].join('\n'), REPOS);
  t('holds carry their caller and repo', recs.holds, [{ at: day(3), hold_s: 1800, caller: 'standing', repo: 'acme__widgets' }]);
}

// ---- DS-1655: the proposed gate row's criteria ------------------------------------------------------------
const ROW_CRITERIA = [
  'repair lock wait p90 under one pass cycle, at least 20 repair waits, bounded-order lines only',
  'standing lock wait p90 not worse than the baseline (14.3m), at least 20 standing waits',
  'false NOT PROGRESSING flags per 100 progress spells down at least 90% on the baseline\'s readable days',
  'real hangs unseen equal 0 (every real flag spared by the run-aware clock has a test_run or lock_wait escalation or a would-restart in time)',
  'standing test-run hold p50 up at most 15% on 2026-12-05..2026-12-12',
];
const rules = C.criteriaRules(ROW_CRITERIA);
t('criteria: what desk reads of the proposed row', [rules.minWaits, rules.boundedOnly, rules.perSpells, rules.cut, rules.hold, rules.unknown.length],
  [{ repair: 20, standing: 20 }, true, true, 0.9, { maxUp: 0.15, from: '2026-12-05', to: '2026-12-12' }, 1]);
t('criteria: gate 0 to 1\'s rows are all read', C.criteriaRules(['repair lock wait p90 under one pass cycle', 'standing lock wait p90 not worse than the baseline', 'false NOT PROGRESSING hand-backs down at least 90% on the baseline']).unknown, []);
{
  const st = (n, p50, p90 = p50) => ({ n, p50, p90, tooFew: n < G.MIN_WAITS });
  const figs = ({ per100, perDay = 1, falses = 1, open = 0, spells = 100, bounded = st(25, 10), hold = st(30, 100) }) => ({
    locks: { all: { classes: { repair: st(25, 10), standing: st(40, 300) } }, orders: { 'fifo-repair-bounded': { classes: { repair: bounded } } } },
    stalls: { false: falses, perDay, per100, open, spells }, holds: { standing: hold } });
  const g = (cur, holdNow = st(30, 100)) => G.gate({ baseline: figs({ per100: 20, perDay: 27, falses: 20 }), current: { ...figs(cur), holds: { standing: holdNow } }, cycleS: 180, rules, holdRef: figs({ hold: st(30, 100) }) });
  t('AC5 gate: false stalls judged per 100 spells, not per day', g({ per100: 1.5, perDay: 27 }).checks[2].verdict, 'pass');
  t('AC5 gate: a per-spell cut short of 90% fails', g({ per100: 3, perDay: 0 }).checks[2].text, 'false stalls 3.00 per 100 spells against 20.00 per 100 spells in the baseline, down 85% (pass at 90%)');
  t('repair waits from bounded-order lines only', g({ per100: 1, bounded: st(5, 1) }).checks[0].text, 'repair lock wait (bounded-order lines): 5 waits, too few to judge');
  t('the standing hold p50 up 15% passes, up 16% fails', [g({ per100: 1 }, st(30, 115)).checks[3].verdict, g({ per100: 1 }, st(30, 116)).checks[3].verdict], ['pass', 'fail']);
}

// ---- DS-1655 AC3: requires --------------------------------------------------------------------------------
{
  const shadow = Array.from({ length: 652 }, (_, i) => ({ kind: 'slot', event: 'would-serve', at: new Date(dec(5) + i * 600_000).toISOString() }));
  const seen = [...shadow, { kind: 'slot', event: 'pass-over', at: new Date(dec(12, 19, 41)).toISOString() }].flatMap(C.modesSeen);
  const w = rangeWindow('current', '2026-12-05..2026-12-12');
  const reqs = C.requirements({ machine: { 'lock-order': 'fifo-repair-bounded', 'lease-kinds': 'slot=on' }, levers: { 'liveness-lock-aware': 'pinned' }, config: { 'progress-run-aware': 'on' } });
  t('requirements: one entry per thing named, lease-kinds by kind', reqs.map((r) => `${r.section} ${r.key}=${r.want}`),
    ['machine lock-order=fifo-repair-bounded', 'machine lease-kinds slot=on', 'levers liveness-lock-aware=pinned', 'config progress-run-aware=on']);
  const pin = { kind: 'override', lever: 'liveness-lock-aware', to: 'on', value: 'on', at: new Date(dec(13)).toISOString() };
  const now = (r) => ({ 'lease-kinds': 'on', 'progress-run-aware': 'on' })[r.row] ?? null;
  const c = C.requiresCheck(reqs, w, { seen, levers: [pin], now });
  t('AC3: shadow lock-order over the window is not measurable, citing the would-serve lines', [c.met, c.lines[0]],
    [false, `machine lock-order was not fifo-repair-bounded for the whole window: 652 would-serve lines ${E.localDay(dec(5))}..${E.localDay(dec(5) + 651 * 600_000)} record shadow`]);
  t('requires: a lever pinned only after the window is not in force for it', c.lines[2].startsWith('levers liveness-lock-aware was not pinned for the whole window: '), true);
  t('requires: a row nothing records is not in force, whatever it is set to today', c.lines[3],
    'config progress-run-aware was not on for the whole window: nothing records it before or over the window (it is on now, which shows nothing about the window)');
  const later = rangeWindow('later', '2026-12-14..2026-12-20');
  const ok = C.requiresCheck(C.requirements({ levers: { 'liveness-lock-aware': 'pinned' } }), later, { levers: [pin] });
  t('requires: a lever pinned before the window is in force for it', ok, { met: true, lines: ['levers liveness-lock-aware: pinned for the whole window, by the lever log'] });
  const row = (after, d) => ({ kind: 'row_change', after, at: new Date(dec(d)).toISOString() });
  t('requires: a lever the repo\'s levers row names is pinned, as admission pins it',
    C.requiresCheck(C.requirements({ levers: { 'liveness-lock-aware': 'pinned' } }), later, { levers: [row('liveness-lock-aware', 13)] }).met, true);
  t('requires: and not once the row stops naming it', C.leverTimeline([row('liveness-lock-aware', 13), row('none', 16)], 'liveness-lock-aware', later).map((x) => x.word), ['pinned', 'off']);
  t('requires: a section desk does not read is never met', C.requiresCheck(C.requirements({ repos: { x: 'on' } }), later).met, false);
  const order = C.requirements({ machine: { 'lock-order': 'fifo-repair-bounded' } });
  const waitLine = (d, h) => ({ kind: 'slot', event: 'grant', key: 'test', wait_s: 3, order_mode: 'fifo-repair-bounded', slot_mode: 'on', lane: 'shared', at: new Date(dec(d, h)).toISOString() });
  const inWin = [waitLine(15, 10), waitLine(18, 10)].flatMap(C.modesSeen);
  t('requires: lines in the window with none before it leave its start unread', C.requiresCheck(order, later, { seen: inWin }).met, false);
  t('requires: the last line before the window and every line in it agreeing is in force',
    C.requiresCheck(order, later, { seen: [waitLine(13, 22), ...[waitLine(15, 10), waitLine(18, 10)]].flatMap(C.modesSeen) }).met, true);
  const express = { kind: 'slot', event: 'grant', key: 'light', wait_s: 0, slot_mode: 'off', order_mode: 'fifo-repair-bounded', lane: 'express', at: new Date(dec(16)).toISOString() };
  t('requires: an express-lane grant says nothing of the slot kind; a test lock wait line does',
    [C.modesSeen(express).map((x) => x.key), C.modesSeen(waitLine(16, 10)).map((x) => x.key)], [['lock-order'], ['lock-order', 'lease-kinds slot']]);
  const repairLane = { ...express, key: 'test', lane: 'repair' };
  t('DS-1654 requires: a repair-lane grant on the test lock says nothing of the slot kind either', C.modesSeen(repairLane).map((x) => x.key), ['lock-order']);
}

// ---- DS-1655: window_rule --------------------------------------------------------------------------------
{
  const RULE = 'starts at the later of the last measured ticket\'s install and the first worker start after the 2026-12-13 usage pause; usage-paused intervals excluded; extends until the window holds 7 active days';
  const rule = C.windowRule(RULE);
  t('window_rule: its clauses read', rule, { pauseDay: '2026-12-13', afterInstall: true, excludePauses: true, activeDays: 7 });
  let threw = false;
  try { C.windowRule('starts whenever'); } catch { threw = true; }
  t('window_rule: a clause desk does not read throws', threw, true);
  const pauses = [{ from: dec(13, 6, 47), to: dec(15, 12) }, { from: dec(18), to: dec(19) }];
  t('window_rule: not started while the pause is open', C.ruleWindow(rule, dec(10), { pauses: [{ from: dec(13, 6, 47), to: Infinity }], spawns: [], installs: [dec(11)] }).unstarted, 'the 2026-12-13 usage pause has not ended');
  t('window_rule: not started before an install since the last measured merge', C.ruleWindow(rule, dec(10), { pauses, spawns: [dec(15, 13)], installs: [dec(9)] }).unstarted,
    'no install of desk is recorded since the last measured merge');
  t('window_rule: from the first worker start after the pause, 7 active days, a later pause added on', C.ruleWindow(rule, dec(10), { pauses, spawns: [dec(12), dec(15, 13)], installs: [dec(9), dec(11)] }),
    { from: dec(15, 13), to: dec(15, 13) + 8 * DAY });
  t('window_rule: from the install where it comes after that start', C.ruleWindow(rule, dec(10), { pauses, spawns: [dec(15, 13)], installs: [dec(16)] }).from, dec(16));
}

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
