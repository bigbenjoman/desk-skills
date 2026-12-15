// suite: worker cap from data (the rows and their defaults, the memory reading, raising, lowering, holding at the floor and the ceiling)
// layer: L1
// covers: desk/bin/worker-cap.mjs desk/bin/machine.mjs
// worker-cap.mjs on fixture readings and /proc/meminfo text with a fixed clock; the machine profile's
// row checks; the state file, the change log and the profile row a change rewrites.
import {
  benchSettingError,
  benchWhy,
  overrideWhy,
  parseProfile,
  setSizingRows,
} from '../desk/bin/machine.mjs';
import {
  capValue,
  changeLine,
  fullUseOf,
  heldLine,
  lockShareOf,
  logChange,
  logPath,
  nextCap,
  raiseBlockers,
  readMemory,
  readState,
  usageOf,
  workerCapRows,
  writeState,
} from '../desk/bin/worker-cap.mjs';
import { scratch } from './scratch.mjs';
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const S = scratch('worker-cap-');
const get = (rows) => (k) => rows[k] ?? null;
const GB = 1024 * 1024; // kB per GB, as /proc/meminfo counts
const meminfo = ({ total = 32, free, avail, swapTotal = 8, swapFree = 8 }) =>
  `MemTotal: ${total * GB} kB\nMemFree: ${Math.round(free * GB)} kB\nMemAvailable: ${Math.round(avail * GB)} kB\nSwapTotal: ${swapTotal * GB} kB\nSwapFree: ${Math.round(swapFree * GB)} kB\n`;
const at = (min) => new Date(Date.UTC(2026, 10, 28, 8, 0) + min * 60_000).toISOString();

// AC1 + AC4 the rows: off unless on; each threshold defaults from the profile.
{
  t('issue-1593 AC1 unset is off, and says nothing', (({ on, problems }) => [on, problems])(workerCapRows(get({}), { cap: 4, def: 2 })), [false, []]);
  t('issue-1593 AC1 on turns it on', workerCapRows(get({ 'worker-cap-adjust': 'on' }), { cap: 4, def: 2 }).on, true);
  const bad = workerCapRows(get({ 'worker-cap-adjust': 'maybe' }), { cap: 4, def: 2 });
  t('issue-1593 AC1 a mode set wrong reads as off, and is said', [bad.on, bad.problems], [false, ['`worker-cap-adjust` is "maybe": want on or off; read as off']]);
  const d = workerCapRows(get({ 'worker-cap-adjust': 'on', 'memory-gb': '32' }), { cap: 4, def: 2 });
  // ceiling floor((32 - 4.8 person-baseline-gb) / 3) = 9; swap 10% of 32
  t('issue-1593 AC4 unset rows default from the profile (32 GB, cap 2 / 4)',
    [d.floor, d.ceiling, d.raiseMin, d.raiseGb, d.lowerGb, d.lowerReadings, d.swapGb, d.lockShare, d.openPrs], [2, 9, 120, 3, 2, 2, 3.2, 0.5, 8]);
  const measured = workerCapRows(get({ 'worker-cap-adjust': 'on', 'memory-gb': '32', 'person-baseline-gb': '14' }), { cap: 4, def: 2 });
  t('issue-1593 AC4 the ceiling follows the measured baseline', measured.ceiling, 6);
  t('issue-1593 AC4 no hardware rows: the ceiling is the cap, so it never raises', workerCapRows(get({ 'worker-cap-adjust': 'on' }), { cap: 4, def: 2 }).ceiling, 4);
  const set = workerCapRows(get({ 'worker-cap-adjust': 'on', 'worker-cap-floor': '3', 'worker-cap-ceiling': '6', 'worker-cap-raise-min': '60', 'worker-cap-lower-gb': '1.5', 'worker-cap-open-prs': '5' }), { cap: 4, def: 2 });
  t('issue-1593 AC4 set rows are read', [set.floor, set.ceiling, set.raiseMin, set.lowerGb, set.openPrs], [3, 6, 60, 1.5, 5]);
  const wrong = workerCapRows(get({ 'worker-cap-adjust': 'on', 'worker-cap-lower-readings': '0' }), { cap: 4, def: 2 });
  t('issue-1593 AC4 a row set wrong reads as its default, and says so', [wrong.lowerReadings, wrong.problems], [2, ['`worker-cap-lower-readings` is "0": want a whole number of readings, 1 or more; read as 2']]);
  const crossed = workerCapRows(get({ 'worker-cap-adjust': 'on', 'worker-cap-floor': '6', 'worker-cap-ceiling': '3' }), { cap: 4, def: 2 });
  t('issue-1593 AC1 a floor over the ceiling reads as off', [crossed.on, crossed.problems.length], [false, 1]);
  t('issue-1593 AC4 desk-env machine set checks each row', [benchSettingError('worker-cap-adjust', 'on'), benchSettingError('worker-cap-floor', '2'), benchSettingError('worker-cap-lock-share', '1.5'), benchSettingError('worker-cap-raise-gb', '0')],
    [null, null, '`worker-cap-lock-share` is "1.5": want a share over 0, at most 1', '`worker-cap-raise-gb` is "0": want a number of GB over 0']);
  t('issue-1593 AC1 the row\'s description says it is off when unset', /; off when unset$/.test(benchWhy('worker-cap-adjust')), true);
}

// The readings: MemAvailable and swap from /proc/meminfo, the lock share, usage against pace.
{
  t('issue-1593 AC2 MemAvailable and swap used are read', readMemory(meminfo({ free: 1, avail: 12.5, swapFree: 6 })), { availGb: 12.5, swapGb: 2 });
  t('issue-1593 AC2 no MemAvailable is no reading', readMemory('MemTotal: 100 kB\n'), null);
  t('issue-1593 AC2 the deepest lock queue share, unread queues left out', lockShareOf({ queues: [{ waiting: 1, at: 4 }, { waiting: 3, at: 4 }, { unread: true, waiting: null, at: 2 }] }), 0.75);
  t('issue-1593 AC2 no lock queue read is no reading', lockShareOf(null), null);
  const now = Date.UTC(2026, 10, 28);
  t('issue-1593 AC2 usage against the pace for the time left (half the week gone)', usageOf({ utilization: 0.4, resetsAt: (now + 3.5 * 86_400_000) / 1000 }, now), { used: 40, pace: 50, fullUse: false });
  t('issue-1593 AC2 a reading whose window reset is no reading', usageOf({ utilization: 0.4, resetsAt: (now - 1000) / 1000 }, now), null);
}

const rows = workerCapRows(get({ 'worker-cap-adjust': 'on', 'memory-gb': '32', 'worker-cap-floor': '2', 'worker-cap-ceiling': '6' }), { cap: 4, def: 2 });
const roomy = { busy: 4, ready: 3, availGb: 8, swapGb: 0, lockShare: 0.1, usage: { used: 40, pace: 55 }, openPrs: 2, personUse: false };

// AC2 raising: at the cap for raise-min with every condition held, by one; any reading against it restarts the clock.
{
  let s = null; let c;
  for (const m of [0, 30, 60, 90]) ({ state: s, change: c } = nextCap(s, roomy, rows, 4, at(m)));
  t('issue-1593 AC2 at the cap with room for under 120 min: no raise yet', [c, s.at_cap_since], [null, at(0)]);
  ({ state: s, change: c } = nextCap(s, roomy, rows, 4, at(120)));
  t('issue-1593 AC2 at the cap with room for 120 min: raised by one', [c.from, c.to, s.at_cap_since, s.last.to], [4, 5, null, 5]);
  t('issue-1593 AC3 the change carries its figures', c.figures, '4/4 busy, 3 ready, 8 GB available, 0 GB swap, lock waits 10%, 7-day 40% at pace 55%, 2 open PRs');
  t('issue-1593 AC3 its line', changeLine(c), 'worker cap: raised 4 → 5, at the cap with room for 120 min (4/4 busy, 3 ready, 8 GB available, 0 GB swap, lock waits 10%, 7-day 40% at pace 55%, 2 open PRs)');
  t('issue-1593 AC2 the profile row keeps its default', [capValue(2, 5), capValue(3, 2)], ['2 / 5', '2 / 2']);

  const each = {
    'workers not all busy': { busy: 3 }, 'no ready local ticket': { ready: 0 }, 'memory under the margin': { availGb: 2.9 },
    'locks backed up': { lockShare: 0.5 }, 'usage ahead of pace': { usage: { used: 60, pace: 55 } }, 'no usage reading': { usage: null },
    'open PRs piling up': { openPrs: 9 }, 'the person using the computer': { personUse: true }, 'no memory reading': { availGb: null },
  };
  for (const [name, over] of Object.entries(each)) {
    let st = null;
    st = nextCap(st, roomy, rows, 4, at(0)).state;
    const mid = nextCap(st, { ...roomy, ...over }, rows, 4, at(60));
    const end = nextCap(mid.state, roomy, rows, 4, at(120));
    t(`issue-1593 AC2 ${name} once restarts the clock`, [mid.change, mid.state.at_cap_since, end.change, end.state.at_cap_since], [null, null, null, at(120)]);
  }
  t('issue-1593 AC2 every blocker is named', raiseBlockers({ ...roomy, busy: 2, openPrs: 9 }, rows, 4), ['2 of 4 local workers busy', '9 open PRs, over 8']);
  const gap = nextCap({ at_cap_since: at(0), seen_at: at(60), low: 0, last: null }, roomy, rows, 4, at(120));
  t('issue-1593 AC2 readings with no pass between them for over 30 min restart the clock', [gap.change, gap.state.at_cap_since], [null, at(120)]);
}

// Holding at the ceiling and the floor.
{
  const top = nextCap({ at_cap_since: at(0), seen_at: at(110), low: 0, last: null }, { ...roomy, busy: 6 }, rows, 6, at(120));
  t('issue-1593 AC5 at the ceiling: held, not raised', [top.change, top.why], [null, 'held at the ceiling of 6']);
  let s = null; let c;
  for (const m of [0, 5]) ({ state: s, change: c } = nextCap(s, { ...roomy, busy: 2, availGb: 1.5 }, rows, 2, at(m)));
  t('issue-1593 AC5 at the floor: held, not lowered', [c, /held at the floor of 2/.test(nextCap(null, { ...roomy, swapGb: 9 }, rows, 2, at(0)).why)], [null, true]);
}

// AC3 lowering: after lower-readings readings under the lower margin, or at once on swap; one at a time.
{
  const short = { ...roomy, availGb: 1.5 };
  const one = nextCap(null, short, rows, 5, at(0));
  t('issue-1593 AC3 one reading under 2 GB: not lowered yet', [one.change, one.state.low], [null, 1]);
  const two = nextCap(one.state, short, rows, 5, at(5));
  t('issue-1593 AC3 two readings in a row under 2 GB: lowered by one', [two.change.from, two.change.to, two.state.low, two.change.why], [5, 4, 0, '2 readings in a row under 2 GB available']);
  const broken = nextCap(nextCap(one.state, roomy, rows, 5, at(5)).state, short, rows, 5, at(10));
  t('issue-1593 AC3 a reading over the margin between them starts the count again', [broken.change, broken.state.low], [null, 1]);
  const swap = nextCap(null, { ...roomy, swapGb: 3.5 }, rows, 5, at(0));
  t('issue-1593 AC3 swap use over its size: lowered at once', [swap.change.to, swap.change.why], [4, '3.5 GB of swap in use, over 3.2 GB']);
  const left = nextCap(swap.state, { ...roomy, swapGb: 3.5 }, rows, 4, at(5));
  t('issue-1593 AC3 swap left in use and not growing: not lowered again', [left.change, left.state.swap_gb], [null, 3.5]);
  const grew = nextCap(left.state, { ...roomy, swapGb: 4 }, rows, 4, at(10));
  t('issue-1593 AC3 swap still growing over its size: lowered again', grew.change?.to, 3);
  const fell = nextCap(grew.state, { ...roomy, swapGb: 3.6 }, rows, 3, at(15));
  t('DS-1645 AC4 swap over its size but falling: not lowered', fell.change, null);
  // A lower under the profile's default keeps the default from before it, so the raises after it give it back.
  const low1 = workerCapRows(get({ 'worker-cap-adjust': 'on', 'worker-cap-floor': '1', 'worker-cap-ceiling': '6', 'worker-cap-raise-min': '0' }), { cap: 2, def: 2 });
  const down = nextCap(null, { ...roomy, swapGb: 9 }, low1, 2, at(0), 2);
  const up = nextCap(down.state, { ...roomy, busy: 1 }, low1, 1, at(5), 1);
  t('issue-1593 AC3 a lower under the default and a raise after it: the default comes back',
    [capValue(down.state.def, down.change.to), capValue(up.state.def, up.change?.to)], ['1 / 1', '2 / 2']);
  // The row the adjuster last wrote, 2 / 4, edited by hand to 3 / 4: the next raise keeps the 3.
  const wrote = { at_cap_since: null, seen_at: at(0), low: 0, swap_gb: 0, def: 2, last: { at: at(0), from: 3, to: 4 } };
  const edited = nextCap(wrote, roomy, low1, 4, at(5), 3);
  t('issue-1593 AC3 a default edited by hand since the last change is the one kept', capValue(edited.state.def, edited.change?.to), '3 / 5');
  const prior = nextCap({ at_cap_since: at(0), seen_at: at(100), low: 1, last: null }, short, rows, 4, at(110));
  t('issue-1593 AC3 a lower restarts the raise clock', [prior.change.to, prior.state.at_cap_since], [3, null]);
}

// DS-1645: a lowered cap comes back once its reason has passed.
{
  // Sticky swap: lowered on swap growing over its size, then swap stays over it with memory free.
  let s = nextCap({ at_cap_since: null, seen_at: at(-5), low: 0, swap_gb: 2, last: null }, { ...roomy, swapGb: 3.5 }, rows, 5, at(0)).state;
  t('DS-1645 AC4 swap growing over its size still lowers', s.last?.to, 4);
  let c = null;
  for (const m of [5, 25, 45, 65, 85, 105, 124]) ({ state: s, change: c } = nextCap(s, { ...roomy, swapGb: 3.5, availGb: 16.8 }, rows, 4, at(m)));
  t('DS-1645 AC4 sticky swap with memory free: no raise before raise-min', [c, s.at_cap_since], [null, at(5)]);
  ({ state: s, change: c } = nextCap(s, { ...roomy, swapGb: 3.5, availGb: 16.8 }, rows, 4, at(125)));
  t('DS-1645 AC4 sticky swap with memory free: raised after raise-min', [c?.from, c?.to], [4, 5]);
  // A pass that could not read swap keeps the last figure, so the same level after it is not growth.
  const unread = nextCap(s, { ...roomy, swapGb: null }, rows, 5, at(130));
  const after = nextCap(unread.state, { ...roomy, swapGb: 3.5 }, rows, 5, at(135));
  t('DS-1645 AC1 swap unread for a pass, then at the same level: kept, not lowered', [unread.state.swap_gb, after.change], [3.5, null]);

  // A login used fully before its reset: its pace holds no raise, only its limit.
  const ahead = { used: 95, pace: 52 };
  t('DS-1645 AC3 a held raise names the pace it is over', raiseBlockers({ ...roomy, usage: ahead }, rows, 4), ['7-day usage 95% over even pace 52%']);
  t('DS-1645 AC2 ahead of pace on a login used fully: nothing holds the raise', raiseBlockers({ ...roomy, usage: { ...ahead, fullUse: true } }, rows, 4), []);
  t('DS-1645 AC2 a login used fully at its limit holds the raise', raiseBlockers({ ...roomy, usage: { used: 100, pace: 52, fullUse: true } }, rows, 4), ['7-day usage 100%, at its limit']);
  let f = null;
  for (const m of [0, 30, 60, 90, 120]) ({ state: f, change: c } = nextCap(f, { ...roomy, usage: { ...ahead, fullUse: true } }, rows, 4, at(m)));
  t('DS-1645 AC4 ahead of pace on a login used fully: raised after raise-min', c?.to, 5);
  const now = Date.parse(at(0));
  // Which login counts as used fully: the default, with a fallback only once it is full.
  const fu = { fallback: { name: 'login-2' }, switchAt: { pct: 100, bad: null }, paceOnDefault: true };
  t('DS-1645 AC2 the default with a fallback at a switch share of 100 is used fully', fullUseOf(fu), true);
  t('DS-1645 AC2 not used fully: no fallback, a lower share, a bad share, or pace read on the fallback',
    [fullUseOf({ ...fu, fallback: null }), fullUseOf({ ...fu, switchAt: { pct: 90, bad: null } }), fullUseOf({ ...fu, switchAt: { pct: 100, bad: 'not a number' } }), fullUseOf({ ...fu, paceOnDefault: false })],
    [false, false, false, false]);
  t('DS-1645 AC2 still used fully while the pass\'s pacing holds spawns on it: its pace does not hold the raise',
    raiseBlockers({ ...roomy, usage: { ...ahead, fullUse: fullUseOf({ ...fu, paceHold: true }) } }, rows, 4), []);
  t('DS-1645 AC2 usageOf carries the choice', usageOf({ utilization: 0.95, resetsAt: (now + 3.5 * 86_400_000) / 1000 }, now, { fullUse: true }), { used: 95, pace: 50, fullUse: true });

  // AC3: the state names what holds a raise while the cap's workers are busy and a ticket waits.
  const held = nextCap(null, { ...roomy, usage: ahead }, rows, 4, at(0));
  t('DS-1645 AC3 the held raise is kept with its reason', [held.state.held, heldLine(held.state)],
    ['raise held: 7-day usage 95% over even pace 52%', `worker cap: raise held: 7-day usage 95% over even pace 52% · ${at(0).slice(0, 16).replace('T', ' ')}`]);
  t('DS-1645 AC3 no hold is named with a slot free or nothing waiting',
    [nextCap(null, { ...roomy, busy: 3, usage: ahead }, rows, 4, at(0)).state.held, nextCap(null, { ...roomy, ready: 0, usage: ahead }, rows, 4, at(0)).state.held, heldLine(nextCap(held.state, roomy, rows, 4, at(5)).state)],
    [null, null, null]);
}

// AC5 on WSL, the guest's MemAvailable is what is read: page cache keeping free memory low (the dip the
// Windows host's free memory shows) does not lower the cap.
{
  const wsl = readMemory(meminfo({ total: 16, free: 0.4, avail: 9 }));
  let s = null; let c = null;
  for (const m of [0, 5, 10, 15]) { const r = nextCap(s, { ...roomy, ...wsl }, rows, 5, at(m)); s = r.state; c = c ?? r.change; }
  t('issue-1593 AC5 WSL: free memory at 0.4 GB with 9 GB available never lowers the cap', [wsl.availGb, c, s.low], [9, null, 0]);
}

// AC3 the state, the log and the profile row a change rewrites.
{
  const dir = join(S, 'cfg'); mkdirSync(dir, { recursive: true });
  const profile = join(dir, 'machine.md');
  writeFileSync(profile, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `autopilot-concurrency` | `2 / 4` | cap floor(16 / 3) |\n| `worker-cap-adjust` | `on` | x |\n');
  const c = { at: at(120), from: 4, to: 5, why: 'at the cap with room for 120 min', figures: '4/4 busy' };
  writeState(profile, { at_cap_since: null, seen_at: at(120), low: 0, last: c });
  t('issue-1593 AC3 the state reads back', readState(profile).last, c);
  logChange(profile, c, { repo: 'o/r' });
  logChange(profile, { ...c, from: 5, to: 4 }, { repo: 'o/r' });
  t('issue-1593 AC3 every change is logged with its figures', readFileSync(logPath(profile), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((x) => [x.from, x.to, x.figures]), [[4, 5, '4/4 busy'], [5, 4, '4/4 busy']]);
  const text = setSizingRows(readFileSync(profile, 'utf8'), [{ key: 'autopilot-concurrency', value: capValue(2, 5), why: overrideWhy('worker-cap-adjust raised it 4 → 5') }]);
  const row = parseProfile(text).sizing['autopilot-concurrency'];
  t('issue-1593 AC2 the profile row takes the new cap as an override a re-write keeps', [row.value, /^override: worker-cap-adjust/.test(row.why)], ['2 / 5', true]);
}

if (fails) { console.log(`\n${fails} failed`); process.exit(1); }
console.log('\nall passed');
