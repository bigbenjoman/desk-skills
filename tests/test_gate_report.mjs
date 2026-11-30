// suite: gate report (test lock wait by caller class and repo, false NOT PROGRESSING flags, the Gate 0 to 1 line)
// layer: L1
// covers: desk/bin/gate-report.mjs
// gate-report.mjs over recorded lease lines, ledger events and stop rows: two repos, a repair and a
// standing caller, lines from before the caller and modes were recorded, a broker-off part, and flags
// that a later stage, a handoff, a resume, a kill and nothing at all follow.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as G from '../desk/bin/gate-report.mjs';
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
writeFileSync(join(leases, 'leases.log.jsonl'), `${lines}\n`);
const ledgerDir = join(T, 'repos', 'acme__widgets');
mkdirSync(ledgerDir, { recursive: true });
ledgerAppend(ledgerDir, [{ type: 'waiting', batch: 'standing', key: 'DS-1', at: iso(3, 10), data: { on: 'progress', since: iso(3, 9), deadline: iso(3, 10), escalate_to: 'person', stage: '4', escalated: iso(3, 10) } },
  { type: 'legacy_set', batch: 'standing', key: 'DS-1', at: iso(3, 11), data: { fields: { stage: '4b' } } }], { by: 'test' });
const state = join(T, 'state');
mkdirSync(join(state, 'workers'), { recursive: true });
writeFileSync(join(state, 'workers', 'DS-1.stops.jsonl'), `${JSON.stringify({ session: 's', class: 'done', at: iso(3, 12) })}\n{cut`);
t('stop rows carry their ticket', G.stopRows([state, join(T, 'nowhere')]).map((r) => [r.key, r.class]), [['DS-1', 'done']]);
const records = G.gather({ dir: leases, repos: [{ ...REPOS[0], ledger: ledgerDir, states: [state] }, { ...REPOS[1], ledger: join(T, 'repos', 'acme__gadgets'), states: [] }] });
t('gather: the waits, the flags and the repos with no ledger', [records.waits.length, records.flags.map((f) => [f.key, f.verdict, f.repo]), records.unread], [34, [['DS-1', 'false', 'acme__widgets']], ['acme__gadgets']]);
t('gather: when each read ledger starts', records.ledgerFrom, { acme__widgets: Date.parse(iso(3, 10)) });
const text = G.reportText({ windows: [{ name: 'baseline', from: day(1, 0), to: day(4, 0) }, { name: 'current', from: day(1, 0), to: day(8, 0) }], records, cycle: { s: 180, from: '--cycle' } });
t('the report names the cycle', text.split('\n')[0], 'gate report: one cycle is 3.0m (--cycle)');
t('the report gives the waits the gate reads', text.includes('all, as the gate reads them: repair 5 waits'), true);
t('the report gives the broker-off part apart', text.includes('broker off: repair 0 waits, too few to judge; standing 3 waits, p50 10.0m, p90 10.0m, too few to judge'), true);
t('the report names a ledger that starts after the window', text.includes('acme__widgets\'s ticket ledger starts '), true);
// One false stall in 3 days, then the same one in 7: down 57%, which fails, and a fail outranks too few.
t('the report ends with one gate line', text.split('\n').at(-1),
  'gate 0 to 1: FAIL — repair lock wait: 5 waits, too few to judge: too few; standing lock wait p90 3.3m against 3.3m in the baseline: pass; '
  + 'false stalls 0.14/day against 0.33/day in the baseline, down 57% (pass at 90%): fail; no ticket ledger to read flags from: acme__gadgets');

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
