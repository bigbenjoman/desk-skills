// suite: repo-stall: a batch stopped with nobody told is one item, whatever stopped it (DS-1462)
// layer: L1
// covers: desk/bin/repo-stall.mjs desk/bin/stall-sentinel.mjs
// repo-stall.mjs stallOf over records passed in: a health check holding spawns past 10 minutes, a
// supervisor-run batch with its timer loaded and no tick for 15, and passes that started nothing for an
// hour with work ready (a merge is not a start); a health record left by passes that stopped is no
// hold; a beat still live (a hard limit, a next tick) is no silence. A supervisor that still ticks a
// batch whose heartbeat stopped is not one that stopped: its tick record says what keeps each tick from
// a pass (a refused config row, a held lock, a failing pass), and that is the item, not pushed again
// once the supervisor's own push was shown. A running worker hides no started-nothing stall while a
// slot is free; a pass whose every slot was taken had nothing to start, unless a worker flagged as not
// progressing holds one. Then findStalls and pushStalls
// over a temporary HOME: a health key the repo's own supervisor sent is not pushed again, and a key goes
// out once for the machine, again only once its stall has cleared and come back. The repo's tick lock still
// held by its holder past three intervals while the standing batch goes unticked is one item naming it; a
// lock whose pid is dead, or reused by a later process, is none.
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const TMP = scratch('repo-stall-');
process.env.HOME = TMP;
process.env.DESK_HOME = join(TMP, 'desk');
const { stallOf: stallIn, findStalls, pushStalls, stallPushedFile, noteTick, lastTick, tickFile } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'repo-stall.mjs'));
const NOW = Date.parse('2026-12-09T02:00:00Z');
const ago = (m) => new Date(NOW - m * 60000).toISOString();
const { metricsPath } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'pass-metrics.mjs'));
// stallOf over a batch whose passes wrote `lines` to its metrics file, in a state folder of its own.
let states = 0;
const stallOf = ({ lines = [], ...o }) => {
  if (!lines.length) return stallIn(o);
  const state = join(TMP, `passes-${states += 1}`);
  mkdirSync(state);
  writeFileSync(metricsPath(state), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  return stallIn({ ...o, state });
};
const base = { slug: 'acme__web', state: '/nowhere', queue: '/nowhere/queue.json', now: NOW, health: null, beat: { at: NOW - 60000 }, tick: null };
const held = (mins, tried, at = ago(1)) => ({ at, holding: ['database'], since: { database: ago(mins) }, results: { database: { ok: false, why: 'docker not found', ...(tried ? { tried } : {}) } }, fixes: { database: 'start Docker' } });

t('nothing stopped: none', stallOf(base), null);
t('AC2 a hold under 10 minutes: none yet', stallOf({ ...base, health: held(9) }), null);
let s = stallOf({ ...base, health: held(10, ['desk started Docker Desktop (D) through Windows interop, and docker still did not answer after 12 check(s) (x)']) });
t('AC2 held 10 minutes: keyed as the check\'s own push, so it is told once', s?.key, 'health:acme__web:database');
t('AC2 it names the check, why, what desk tried and the fix', s?.need, 'acme__web: the local database health check has failed since 2026-12-09T01:50:00Z (docker not found), so no new worker has started there for 10m. Desk tried: desk started Docker Desktop (D) through Windows interop, and docker still did not answer after 12 check(s) (x). Fix: start Docker');
t('AC2 a record no pass has written for 30 minutes holds nothing now', stallOf({ ...base, health: held(60, null, ago(30)) }), null);
s = stallOf({ ...base, health: held(30) });
t('AC2 a check with no remedy says desk tried nothing', /Desk tried nothing: it has no remedy for this check\. Fix: start Docker$/.test(s?.need ?? ''), true);

// DS-1800 AC3: past 2 h the key names the latest check-in slot at or after the 2 h mark, so the next
// check-in tells it again, with its age and fix. The slots are local times, made here from NOW.
const pad = (n) => String(n).padStart(2, '0');
const local = (ms) => { const d = new Date(ms); return { hhmm: `${pad(d.getHours())}:${pad(d.getMinutes())}`, day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }; };
const slotAgo = (m) => local(NOW - m * 60000);
t('DS-1800 AC3 held 1 h 59 min, a check-in since: told once, as before', stallOf({ ...base, health: held(119), times: [slotAgo(5).hhmm] })?.key, 'health:acme__web:database');
s = stallOf({ ...base, health: held(180), times: [slotAgo(30).hhmm] });
t('DS-1800 AC3 held 3 h, a check-in 2 h 30 min in: a key nobody was told, naming that check-in', s?.key, `health:acme__web:database:held:${slotAgo(30).day}T${slotAgo(30).hhmm}`);
t('DS-1800 AC3 it names the check, how long it has held and the fix', /^acme__web: the local database health check has failed since 2026-12-08T23:00:00Z \(docker not found\), so no new worker has started there for 3h 0m\. .*Fix: start Docker$/.test(s?.need ?? ''), true);
t('DS-1800 AC3 held 3 h, the last check-in 1 h 30 min in: it waits for the next check-in', stallOf({ ...base, health: held(180), times: [slotAgo(90).hhmm] })?.key, 'health:acme__web:database');
t('DS-1800 AC3 held 3 h 20 min: its age in hours and minutes', /no new worker has started there for 3h 20m\./.test(stallOf({ ...base, health: held(200), times: [slotAgo(30).hhmm] })?.need ?? ''), true);

const q = { supervised: true };
t('AC5 a loaded timer that ticked 14 minutes ago: none', stallOf({ ...base, q, loaded: true, beat: { at: NOW - 14 * 60000 } }), null);
s = stallOf({ ...base, q, loaded: true, beat: { at: NOW - 16 * 60000 }, batch: 'b1' });
t('AC5 a loaded timer not ticking for 15 minutes: one item', s?.cause, 'silent');
t('AC5 keyed by the batch and its cause, so later ticks do not tell it again', s?.key, 'stalled:acme__web:b1:silent');
t('AC5 a pass given a hard limit reads live until it: none', stallOf({ ...base, q, loaded: true, beat: { at: NOW - 40 * 60000, until: NOW + 60000 } }), null);
t('AC5 it says the supervisor is loaded but not ticking, and the one step', /^acme__web \(batch b1\): its supervisor has not ticked it since 2026-12-09T01:44:00Z \(16 min ago\) though its timer is loaded.*the supervisor that would is the one not ticking\. Fix: check the supervisor: desk-q acme__web supervisor$/.test(s?.need ?? ''), true);
t('AC5 a timer not loaded is not this item', stallOf({ ...base, q, loaded: false, beat: { at: NOW - 60 * 60000 } }), null);
t('AC5 nor a batch not handed to the supervisor', stallOf({ ...base, q: {}, loaded: true, beat: { at: NOW - 60 * 60000 } }), null);

// A tick that runs no pass writes no heartbeat, so a stopped heartbeat alone is not a stopped supervisor:
// the supervisor's own record of its last finished tick says whether it still ticks, and what holds it.
const old = { at: NOW - 40 * 60000 };
const ROW = 'INVALID  §4 Evidence workflow mixes `none` with other items (none | pr-evidence.yml)';
const refused = (told, rows = [ROW]) => ({ at: NOW - 2 * 60000, held: { by: 'config', rows, told } });
s = stallOf({ ...base, q, loaded: true, beat: old, tick: refused(true) });
t('AC5 a supervisor that ticks but refuses a config row is not read as one not running', s?.cause, 'no-pass');
t('AC5 it is keyed by the batch and that cause', s?.key, 'stalled:acme__web:no-pass');
t('AC5 it names the refused row as why no pass runs, and fixing the row as the one step', s?.need,
  `acme__web: its supervisor ticks it, but no pass has run there since 2026-12-09T01:20:00Z (40 min ago): its config check refuses a row, and no pass runs until it is fixed (${ROW}). So nothing new starts or merges there. Desk tried nothing: it changes no config row itself. Fix: fix that row in the repo's desk config (/desk-setup); the next tick then runs a pass`);
t('AC5 it never says the supervisor is not running, nor to check it', /not ticked|not ticking|not running|check the supervisor/.test(s?.need ?? ''), false);
t('AC5 the row\'s own push was shown, so the stall is told already', s?.told, true);
t('AC3 a row push no notifier showed leaves the stall untold', stallOf({ ...base, q, loaded: true, beat: old, tick: refused(false) })?.told, false);
t('AC5 several refused rows are all named', /refuses 2 rows, and no pass runs until they are fixed \(A; B\)\..*Fix: fix those rows in/.test(stallOf({ ...base, q, loaded: true, beat: old, tick: refused(true, ['A', 'B']) })?.need ?? ''), true);
t('AC5 a tick that finished with nothing holding it is no stall', stallOf({ ...base, q, loaded: true, beat: old, tick: { at: NOW - 2 * 60000, held: null } }), null);
t('AC5 a refused tick under a heartbeat still fresh is none yet', stallOf({ ...base, q, loaded: true, beat: { at: NOW - 14 * 60000 }, tick: refused(true) }), null);
s = stallOf({ ...base, q, loaded: true, beat: old, tick: { at: NOW - 20 * 60000, held: { by: 'config', rows: [ROW], told: true } } });
t('AC5 once the ticks stop too, it is the supervisor not ticking, since its last tick', `${s?.cause} ${s?.since === NOW - 20 * 60000} ${/has not ticked it since 2026-12-09T01:40:00Z \(20 min ago\)/.test(s?.need ?? '')}`, 'silent true true');
s = stallOf({ ...base, q, loaded: true, beat: old, tick: { at: NOW - 60000, held: { by: 'lock', pid: 4242 } } });
t('AC5 a run holding the batch\'s lock is named, with where to see it', /a run still going \(pid 4242\) holds its lock, so each tick skips it\. .*Fix: see what that run is doing: desk-q acme__web supervisor$/.test(s?.need ?? '') && s?.told === false, true);
s = stallOf({ ...base, q, loaded: true, beat: old, tick: { at: NOW - 60000, held: { by: 'pass', why: 'no queue at /x/queue.json', told: true } } });
t('AC5 a pass that refuses before its heartbeat is named with its reason', /its pass refuses or fails \(no queue at \/x\/queue\.json\)\. .*Fix: read why in the supervisor's log: desk-q acme__web supervisor$/.test(s?.need ?? '') && s?.told === true, true);
t('AC5 a batch not handed over has no such item either', stallOf({ ...base, q: {}, loaded: true, beat: old, tick: refused(true) }), null);
t('AC2 a health hold is named before a refused row', stallOf({ ...base, health: held(12), q, loaded: true, beat: old, tick: refused(true) })?.cause, 'health');
// A supervisor installed with a long --interval (20 minutes) records when its next tick is due: from 15
// minutes after a refused tick until that next tick, it still reads as ticking, so the item stays no-pass
// and never flips to silent and back between ticks.
const longTick = (m) => ({ at: NOW - m * 60000, next: NOW - m * 60000 + 20 * 60000, held: { by: 'config', rows: [ROW], told: true } });
t('AC5 a 20-minute interval, 16 minutes after its last refused tick: still no-pass, not silent', stallOf({ ...base, q, loaded: true, beat: old, tick: longTick(16) })?.cause, 'no-pass');
t('AC5 a 20-minute interval, its next tick 9 minutes overdue: still no-pass', stallOf({ ...base, q, loaded: true, beat: old, tick: longTick(29) })?.cause, 'no-pass');
s = stallOf({ ...base, q, loaded: true, beat: old, tick: longTick(31) });
t('AC5 a 20-minute interval, its next tick over 10 minutes overdue: silent', `${s?.cause} ${s?.since === NOW - 31 * 60000}`, 'silent true');
t('AC5 a tick record with no next time falls back to 15 minutes', stallOf({ ...base, q, loaded: true, beat: old, tick: { at: NOW - 16 * 60000, next: null, held: { by: 'lock', pid: 1 } } })?.cause, 'silent');

const line = (m, extra = {}) => ({ at: ago(m), eligible: 2, spawned: 0, merged: 0, running: 0, held_by: { 'W-1': 'other' }, cap: { effective: 2 }, ...extra });
const lines = [line(70, { spawned: 1 }), line(59), line(30), line(1)];
t('AC5 nothing started for 59 minutes: none', stallOf({ ...base, lines }), null);
s = stallOf({ ...base, lines: [line(70, { spawned: 1 }), line(61), line(30), line(1)] });
t('AC5 nothing started for an hour with tickets ready: one item', s?.cause, 'no-start');
t('AC5 it names since when and what holds them', /^acme__web: passes have started nothing since 2026-12-09T00:59:00Z \(61 min\) with work ready on every one: W-1 other\. Fix: see what holds them: desk-q acme__web$/.test(s?.need ?? ''), true);
t('AC5 a merge is no start: it is still one item', stallOf({ ...base, lines: [line(61), line(30, { merged: 1 }), line(1)] })?.key, 'stalled:acme__web:no-start');
t('AC5 passes that have stopped (no live beat, last pass 3 hours ago) are no stall, so it clears', stallOf({ ...base, beat: { at: NOW - 180 * 60000 }, lines: [line(300), line(180)] }), null);
t('AC5 passes still running with no beat read: the last pass under 15 minutes old keeps it', stallOf({ ...base, beat: null, lines: [line(61), line(5)] })?.cause, 'no-start');
t('AC5 a worker running with a slot free hides nothing: still one item', stallOf({ ...base, lines: [line(61, { running: 1 }), line(30, { running: 1 }), line(1, { running: 1 })] })?.cause, 'no-start');
t('AC5 every slot taken by a running worker: the pass had nothing to start, so none', stallOf({ ...base, lines: [line(61, { running: 2 }), line(1, { running: 2 })] }), null);
t('AC5 a pass with every slot taken ends the run, as a start does', stallOf({ ...base, lines: [line(90), line(40, { running: 2 }), line(20, { running: 1 }), line(1, { running: 1 })] }), null);
s = stallOf({ ...base, lines: [line(120, { running: 2 }), line(61, { running: 1 }), line(1, { running: 1 })] });
t('AC5 the hour runs from the first pass with a slot free', `${s?.cause} ${s?.since === NOW - 61 * 60000}`, 'no-start true');
t('AC5 a cap lowered to the workers running is every slot taken', stallOf({ ...base, lines: [line(61, { running: 1, cap: { effective: 1 } }), line(1, { running: 1, cap: { effective: 1 } })] }), null);
t('AC5 no worker running under a cap of 0 is still a stall', stallOf({ ...base, lines: [line(61, { cap: { effective: 0 } }), line(1, { cap: { effective: 0 } })] })?.cause, 'no-start');
t('AC5 a line with no cap recorded counts as a slot free', stallOf({ ...base, lines: [line(61, { running: 3, cap: undefined }), line(1, { running: 3, cap: undefined })] })?.cause, 'no-start');
// DS-2115: a repo at 1 of its own 2 slots, the machine's 2 full with a worker of each of two repos, two
// tickets ready and held on slots. The pass lines carry what the pass records of those holders.
{
  const { slotsFull } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'pass-metrics.mjs'));
  const worker = (key, since = null) => ({ [key]: { key, state: 'running', waits: { progress: { since: ago(50), ...(since ? { escalated: since } : {}) } } } });
  const full = (other) => slotsFull({
    queues: [{ slug: 'acme__web', q: { tickets: worker('W-9') } }, { slug: 'acme__api', q: { tickets: other } }],
    slug: 'acme__web', cap: 2, machineAll: 2, machineCap: 2, countOf: (o) => Object.keys(o.q.tickets).length, here: (x) => x.state === 'running', waits: ['W-1', 'W-2'],
  });
  const waiting = { running: 1, held_by: { 'W-1': 'slots', 'W-2': 'slots' } };
  const series = (extra) => [line(65, extra), line(30, extra), line(1, extra)];
  const turn = { ...waiting, ...full(worker('A-1')) };
  t('DS-2115 AC1 AC3 the machine full with progressing workers of two repos, two tickets waiting on slots: none', stallOf({ ...base, lines: series(turn) }), null);
  t('DS-2115 a pass with no record of who holds the slots is still one item', stallOf({ ...base, lines: series(waiting) })?.cause, 'no-start');
  const stuckLine = { ...waiting, ...full(worker('A-1', ago(66))) };
  s = stallOf({ ...base, lines: series(stuckLine) });
  t('DS-2115 AC2 a slot held by a worker flagged as not progressing is one item naming it', s?.need,
    'acme__web: passes have started nothing since 2026-12-09T00:55:00Z (65 min) with work ready on every one: W-1 slots; W-2 slots. Worker slots are held by A-1 (acme__api), flagged NOT PROGRESSING. Fix: see why A-1 (acme__api) is not progressing: desk-q acme__api');
  t('DS-2115 AC2 not before its window', stallOf({ ...base, lines: [line(65, turn), line(59, stuckLine), line(1, stuckLine)] }), null);
  t('DS-2115 AC2 the repo\'s own cap full with a flagged worker is one item too',
    stallOf({ ...base, lines: series({ ...waiting, running: 2, slots_full: { scope: 'repo', stuck: [{ key: 'W-9', repo: 'acme__web' }], waits: ['W-1', 'W-2'] } }) })?.cause, 'no-start');
  t('DS-2115 a ticket the pass refused no local slot, as no login could start it, is still one item',
    stallOf({ ...base, lines: series({ ...turn, slots_full: { ...turn.slots_full, waits: ['W-1'] } }) })?.cause, 'no-start');
  const { machineBudget } = await import(join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'borrow.mjs'));
  const byHandCap = { q: { pass: { hold: { cause: 'machine', scope: 'machine', detail: machineBudget({ running: 2, wanted: 1, machine: 2, queues: [] }).line } } }, cap: { value: '2 / 2', why: 'override: set by hand with desk-env machine set' } };
  t('DS-2115 AC2 under a cap set by hand a flagged holder is still named', stallOf({ ...base, ...byHandCap, lines: series(stuckLine) })?.need, s?.need);
  t('DS-2115 AC1 under a cap set by hand progressing workers are none', stallOf({ ...base, ...byHandCap, lines: series(turn) }), null);
  t('DS-2115 a ticket held for another reason beside full slots is still one item', stallOf({ ...base, lines: series({ ...turn, held_by: { 'W-1': 'slots', 'W-2': 'memory' } }) })?.cause, 'no-start');
  t('DS-2115 so is one the test-lock queue held', stallOf({ ...base, lines: series({ ...turn, test_lock: ['W-1'] }) })?.cause, 'no-start');
}
// DS-1647: a machine worker cap set by hand that is all that holds the last pass is a stop on purpose.
const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin');
const { machineBudget } = await import(join(bin, 'borrow.mjs'));
const { overrideWhy } = await import(join(bin, 'machine.mjs'));
const { handCap, handCapHold } = await import(join(bin, 'hand-cap.mjs'));
const atCap = { cause: 'machine', scope: 'machine', detail: machineBudget({ running: 1, wanted: 1, machine: 1, queues: [] }).line };
const byMemory = { cause: 'machine', scope: 'machine', detail: 'machine budget: 1 of the machine\'s 3 worker(s) running across every repo, 12G of the 14G memory ceiling by worker weight (this repo\'s 4G each): the memory ceiling has no room for another 4G worker, so nothing starts this pass' };
const byHand = handCap({ value: '1 / 1', why: overrideWhy('') });
const byAdjust = handCap({ value: '1 / 2', why: overrideWhy('worker-cap-adjust lowered it 2 → 1 at 2026-12-12T22:00Z: swap in use') });
const quiet = [line(61), line(30), line(1)];
t('DS-1647 AC1 a cap set with desk-env machine set reads as set by hand', JSON.stringify(byHand), '{"value":"1 / 1","why":"override: set by hand with desk-env machine set"}');
t('DS-1647 AC1 the last pass held only by that cap raises no item', stallOf({ ...base, lines: quiet, q: { pass: { hold: atCap } }, cap: byHand }), null);
t('DS-1647 AC1 its words name the cap and its override note', handCapHold(atCap, byHand), 'the machine\'s worker cap (autopilot-concurrency) is 1 / 1, set by hand: "override: set by hand with desk-env machine set"');
t('DS-1647 AC2 a cap worker-cap-adjust lowered is not one set by hand', byAdjust, null);
t('DS-1647 AC2 so the same stop held by it is still one item', stallOf({ ...base, lines: quiet, q: { pass: { hold: atCap } }, cap: byAdjust })?.cause, 'no-start');
t('DS-1647 AC2 a machine held by its memory ceiling is still one item, whatever the cap', stallOf({ ...base, lines: quiet, q: { pass: { hold: byMemory } }, cap: byHand })?.cause, 'no-start');
t('DS-1647 AC2 another hold on the last pass is still one item', stallOf({ ...base, lines: quiet, q: { pass: { hold: { cause: 'memory', scope: 'machine' } } }, cap: byHand })?.cause, 'no-start');
t('DS-1647 a cap row with no override note is the proposal\'s, not set by hand', handCap({ value: '2 / 3', why: 'cap floor(14 GB / 4 GB per worker in its heavy stage), default half the cap' }), null);
t('AC2 a health hold is named before the rest',stallOf({ ...base, health: held(12), q, loaded: true, beat: { at: NOW - 60 * 60000 }, lines: [line(61), line(1)] })?.cause, 'health');

// The repo's tick lock, held by its holder past three intervals (3 minutes each, from the tick record) while
// the standing batch's tick record has not moved: one item naming the lock, its holder and the step.
const LOCK = '/nowhere/supervisor.tick.lock';
const lockFor = (m, pid = process.pid) => ({ file: LOCK, pid, since: NOW - m * 60000 });
const rootTick = (m) => ({ at: NOW - m * 60000, next: NOW - m * 60000 + 3 * 60000, held: null });
const stuck = { ...base, q, loaded: true, beat: old, tick: rootTick(900), lock: lockFor(900) };
s = stallOf(stuck);
t('DS-1713 AC2 a tick lock held 15 hours with the standing batch unticked: one item', `${s?.cause} ${s?.key} ${s?.since === NOW - 900 * 60000}`, 'tick-lock stalled:acme__web:tick-lock true');
t('DS-1713 AC2 it names the lock file, its holder pid, how long and the step that clears it', s?.need,
  `acme__web: its supervisor's tick lock ${LOCK} has been held by pid ${process.pid} for 900 min and the standing batch has not been ticked in that time, so each tick an exit wakes waits on that lock and runs no round, so nothing new starts or merges in its standing batch. Desk tried nothing: it never clears a lock a live process holds. Fix: see what pid ${process.pid} is (ps -p ${process.pid} -o command=): if it is not a supervisor tick, delete ${LOCK}; if it is a tick stuck mid-round, stop it (kill ${process.pid}). The next tick then runs a round`);
t('DS-1713 AC2 it is named before a health hold', stallOf({ ...stuck, health: held(12) })?.cause, 'tick-lock');
t('DS-1713 AC2 with no tick record, a lock held past three intervals is still named', stallOf({ ...stuck, tick: null })?.cause, 'tick-lock');
t('DS-1713 AC3 a lock held under three intervals: no such item', stallOf({ ...stuck, lock: lockFor(8) })?.cause, 'silent');
t('DS-1713 AC3 three intervals are read from the tick record: 20-minute ones need an hour', stallOf({ ...stuck, tick: { at: NOW - 61 * 60000, next: NOW - 41 * 60000, held: null }, lock: lockFor(59) })?.cause === 'tick-lock', false);
t('DS-1713 AC4 a lock held for hours while the standing batch still ticks: no such item', stallOf({ ...stuck, tick: rootTick(2) })?.cause === 'tick-lock', false);
t('DS-1713 a lock no process still holds (readTickLock reads no holder) is no stuck lock', stallOf({ ...stuck, lock: lockFor(900, null) })?.cause === 'tick-lock', false);
t('DS-1713 a feature batch names no tick lock: the standing batch has the repo\'s one item', stallOf({ ...stuck, batch: 'b1' })?.cause === 'tick-lock', false);
t('DS-1713 nor a repo whose timer is not loaded', stallOf({ ...stuck, loaded: false })?.cause === 'tick-lock', false);

// findStalls and pushStalls over files: two repos, one held by its database check past 10 minutes.
const st = (slug) => join(TMP, '.desk-autopilot', slug);
const health = { at: new Date().toISOString(), holding: ['database'], since: { database: new Date(Date.now() - 20 * 60000).toISOString() }, results: { database: { ok: false, why: 'docker not found' } }, fixes: { database: 'start Docker' } };
mkdirSync(st('acme__web'), { recursive: true });
writeFileSync(join(st('acme__web'), 'health.json'), JSON.stringify(health));
const queues = [{ slug: 'acme__api', batch: null, q: {} }, { slug: 'acme__web', batch: null, q: {} }];
let found = findStalls({ queues, loadedOf: () => false });
t('AC5 any repo finds another repo\'s hold', found.map((f) => `${f.key} told=${f.told}`).join(), 'health:acme__web:database told=false');
const pushed = [];
const push = (shown) => (fresh) => { pushed.push(fresh.map((f) => f.key)); return shown ? fresh.map((f) => f.key) : []; };
t('AC3 one no notifier showed is not recorded', JSON.stringify(pushStalls(found, push(false))), '[]');
t('AC3 so the next run pushes it again, and it is recorded once shown', JSON.stringify(pushStalls(found, push(true))), '["health:acme__web:database"]');
pushStalls(found, push(true));
t('AC5 pushed once for the machine', pushed.length, 2);
t('AC5 a cleared stall leaves the record', (pushStalls([], push(true)), JSON.parse(readFileSync(stallPushedFile(), 'utf8')).keys.length), 0);
writeFileSync(join(st('acme__web'), 'supervisor.json'), JSON.stringify({ notified: ['health:acme__web:database'] }));
found = findStalls({ queues, loadedOf: () => false });
t('AC5 a key the repo\'s own supervisor sent is told', found[0]?.told, true);
t('AC5 and is not pushed again', (pushStalls(found, push(true)), pushed.length), 2);

// The tick record over files: the supervisor writes it (noteTick), stallOf and findStalls read it. A
// repo whose supervisor ticks and refuses a config row, its heartbeat 40 minutes old, is found as that,
// and not pushed while the row's own push was shown; one no notifier showed is pushed from here.
t('AC5 no tick record reads as none', lastTick(st('acme__api')), null);
mkdirSync(st('acme__api'), { recursive: true });
const apiQueue = join(process.env.DESK_HOME, 'repos', 'acme__api', 'queue.json');
mkdirSync(join(st('acme__api'), 'orchestrators'), { recursive: true });
writeFileSync(join(st('acme__api'), 'orchestrators', 'q.json'), JSON.stringify({ queue: apiQueue, at: new Date(Date.now() - 40 * 60000).toISOString() }));
noteTick(st('acme__api'), { by: 'config', rows: ['INVALID  §4 X'], told: true });
t('AC5 the tick record is read back as written', JSON.stringify(lastTick(st('acme__api'))?.held), '{"by":"config","rows":["INVALID  §4 X"],"told":true}');
const ticking = [{ slug: 'acme__api', batch: null, q: { supervised: true } }];
found = findStalls({ queues: ticking, loadedOf: () => true });
t('AC5 a ticking supervisor refusing a row is found as that, told by its own push', found.map((f) => `${f.key} told=${f.told}`).join(), 'stalled:acme__api:no-pass told=true');
const before = pushed.length;
t('AC5 so it is not pushed a second time', (pushStalls(found, push(true)), pushed.length), before);
noteTick(st('acme__api'), { by: 'config', rows: ['INVALID  §4 X'], told: false });
found = findStalls({ queues: ticking, loadedOf: () => true });
t('AC3 a row push never shown is pushed from here, with the row', (pushStalls(found, push(true)), `${pushed.length - before} ${pushed.at(-1)}`), '1 stalled:acme__api:no-pass');
noteTick(st('acme__api'), null, Date.now() - 30 * 60000);
t('AC5 the same heartbeat with ticks stopped too is the supervisor not ticking', findStalls({ queues: ticking, loadedOf: () => true })[0]?.cause, 'silent');
noteTick(st('acme__api'), { by: 'config', rows: ['INVALID  §4 X'], told: true }, Date.now() - 18 * 60000, Date.now() + 2 * 60000);
t('AC5 the next tick time is written and read back', lastTick(st('acme__api'))?.next > Date.now(), true);
t('AC5 a long interval\'s tick 18 minutes old with its next still to come reads as ticking', findStalls({ queues: ticking, loadedOf: () => true })[0]?.cause, 'no-pass');
writeFileSync(tickFile(st('acme__api')), '{torn');
t('AC5 a torn tick record reads as none', lastTick(st('acme__api')), null);

// Over files: the tick lock file and the root tick record. This process holds the lock; with no `since`
// written, its age is the file's mtime, 15 hours back (this process started after any written `since`
// that old, so dir-lock would read it as a reused pid, as the last checks show).
mkdirSync(st('acme__lock'), { recursive: true });
const lockPath = join(st('acme__lock'), 'supervisor.tick.lock');
// Each write is a second older than the last: parse-cache keeps a file whose inode, mtime and size are unchanged.
let lockAt = Math.floor(Date.now() / 1000) - 15 * 3600;
const ageLock = (fields) => { writeFileSync(lockPath, JSON.stringify(fields)); lockAt -= 1; utimesSync(lockPath, lockAt, lockAt); };
ageLock({ pid: process.pid });
noteTick(st('acme__lock'), null, Date.now() - 15 * 3600000, Date.now() - 15 * 3600000 + 180000);
const lockQueues = [{ slug: 'acme__lock', batch: null, q: { supervised: true } }];
const lockStalled = () => findStalls({ queues: lockQueues, loadedOf: () => true }).filter((f) => f.cause === 'tick-lock');
found = lockStalled();
t('DS-1713 AC2 a held tick lock file is found for its repo, once, naming the file and its holder', `${found.length} ${found[0]?.key} ${found[0]?.need.includes(`${lockPath} has been held by pid ${process.pid} for 900 min`)}`, '1 stalled:acme__lock:tick-lock true');
ageLock({ pid: 2 ** 22 + 12345 });
t('DS-1713 a lock whose holder has exited is none (the next tick clears it)', lockStalled().length, 0);
ageLock({ pid: process.pid, since: new Date(Date.now() - 15 * 3600000).toISOString() });
t('DS-1713 nor one whose pid a process started after it now has', lockStalled().length, 0);
ageLock({ pid: process.pid });
noteTick(st('acme__lock'), null, Date.now() - 60000, Date.now() + 120000);
t('DS-1713 AC4 once the standing batch ticks again, the item goes', lockStalled().length, 0);

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
