// suite: machine load record (a sample every 5 minutes, the hourly rollup, a reading that cannot be taken, rotation, the load limit)
// layer: L1
// covers: desk/bin/machine-load.mjs
// machine-load.mjs on stubbed sysctl, vm_stat and df output (darwin) and /proc text (linux), with a
// fixed clock and a scratch machine folder.
import {
  RAW_KEEP_DAYS,
  hourlyFile,
  loadReading,
  loadRoom,
  loadState,
  loadTick,
  loadUnknownLine,
  machineWorkers,
  parseDf,
  rollup,
  sampleFile,
  takeSample,
} from '../desk/bin/machine-load.mjs';
import { profileProblems } from '../desk/bin/machine.mjs';
import { scratch } from './scratch.mjs';
import {
  readFileSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'NOT OK'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const MIN = 60_000;
const T0 = Date.parse('2026-12-21T09:00:00Z');

const sysctl = ['vm.loadavg: { 9.50 8.00 7.00 }', 'kern.memorystatus_level: 40', 'kern.memorystatus_vm_pressure_level: 1',
  `vm.compressor_bytes_used: ${3 * 2 ** 30}`, 'hw.memsize: 25769803776', 'vm.swapusage: total = 4096.00M  used = 2048.00M  free = 2048.00M  (encrypted)'].join('\n');
const vmStat = ['Mach Virtual Memory Statistics: (page size of 16384 bytes)', 'Pages free:                               65536.',
  'Pages active:                            100000.', 'Pages inactive:                           131072.', 'Pages speculative:                         32768.',
  'Pages purgeable:                           32768.'].join('\n');
const df = 'Filesystem     1024-blocks      Used Available Capacity  Mounted on\n/dev/disk3s5    971350180 600000000 104857600    86%    /System/Volumes/Data\n';
const mac = { sysctl, vm_stat: vmStat, df };
const macRun = (outs) => (cmd) => { if (!(cmd in outs)) throw Object.assign(new Error(`spawnSync ${cmd} ENOENT`), { code: 'ENOENT' }); return outs[cmd]; };
const GB = 1024 * 1024; // KB, as ps gives RSS
const procs = () => [{ pid: 10, ppid: 1, kb: GB / 4, cmd: 'bash -c x desk-worker claude -p' }, { pid: 11, ppid: 10, kb: GB, cmd: 'claude' }, { pid: 12, ppid: 11, kb: GB / 4, cmd: 'bash -c y desk-worker z' },
  { pid: 20, ppid: 1, kb: 2 * GB, cmd: 'bash -c x desk-worker codex' }, { pid: 30, ppid: 1, kb: 9 * GB, cmd: '/Applications/IDE.app/ide' }];
const fixed = { cores: () => 12, workers: () => 3, procs };

// AC1: one sample carries each measure.
t('AC1 on darwin the sample has load, cores, memory available, compressed, swap, free disk, workers and each worker tree\'s memory',
  takeSample({ now: T0, platform: 'darwin', run: macRun(mac), disk: '/Users/x', ...fixed }),
  { at: '2026-12-21T09:00:00.000Z', load_1m: 9.5, cores: 12, mem_avail_gb: 4, compressed_gb: 3, swap_used_gb: 2, disk_free_gb: 100, workers: 3, trees_gb: [1.5, 2] });
const calls = [];
takeSample({ now: T0, platform: 'darwin', run: (cmd, args) => { calls.push([cmd, ...args].join(' ')); return macRun(mac)(cmd); }, disk: '/Users/x', ...fixed });
t('AC1 on darwin free disk is read with df -Pk on the disk given', calls.filter((c) => c.startsWith('df')), ['df -Pk /Users/x']);
const proc = {
  '/p/loadavg': '3.25 2.00 1.00 2/1234 5678\n',
  '/p/meminfo': 'MemTotal:       16777216 kB\nMemFree:         1048576 kB\nMemAvailable:    6291456 kB\nSwapTotal:       2097152 kB\nSwapFree:        1572864 kB\nZswap:            262144 kB\n',
};
const read = (p) => { if (!(p in proc)) throw new Error(`ENOENT ${p}`); return proc[p]; };
t('AC1 on linux the sample reads /proc and df',
  takeSample({ now: T0, platform: 'linux', proc: '/p', read, run: macRun({ df }), ...fixed }),
  { at: '2026-12-21T09:00:00.000Z', load_1m: 3.25, cores: 12, mem_avail_gb: 6, compressed_gb: 0.25, swap_used_gb: 0.5, disk_free_gb: 100, workers: 3, trees_gb: [1.5, 2] });
{
  const q = (tickets, extra = {}) => ({ slug: 'o__r', q: { tickets: Object.fromEntries(tickets.map(([key, state]) => [key, { key, state }])), ...extra } });
  const claim = { pid: process.pid, at: new Date().toISOString(), floor: 6 };
  t('AC2 workers: the running tickets of every readable queue, not a pass\'s claim for slots it has not started, nor a start that never came up',
    machineWorkers([q([['A-1', 'running'], ['A-2', 'running'], ['A-3', 'done']], { slot_claim: claim }), { ...q([['B-1', 'running'], ['B-2', 'running']]), unstarted: new Set(['B-2']) }, { slug: 'x__y', error: 'unreadable' }]), 3);
}
t('AC1 df: the Available column of its last line, in GiB', [parseDf(df), parseDf('Filesystem 1024-blocks Used Available Capacity Mounted on\nmap auto_home 0 0 0 100% /System/Volumes/Data/home'), parseDf('')], [100, 0, null]);

// AC3: a reading that cannot be taken is null, and the rest are kept.
t('AC3 on darwin with vm_stat and df missing those two are null',
  takeSample({ now: T0, platform: 'darwin', run: macRun({ sysctl }), disk: '/d', ...fixed }),
  { at: '2026-12-21T09:00:00.000Z', load_1m: 9.5, cores: 12, mem_avail_gb: null, compressed_gb: 3, swap_used_gb: 2, disk_free_gb: null, workers: 3, trees_gb: [1.5, 2] });
t('AC3 on darwin with every command failing and the worker count unreadable every reading but cores is null',
  takeSample({ now: T0, platform: 'darwin', run: macRun({}), disk: '/d', cores: () => 8, workers: () => { throw new Error('queue unreadable'); }, procs: () => null }),
  { at: '2026-12-21T09:00:00.000Z', load_1m: null, cores: 8, mem_avail_gb: null, compressed_gb: null, swap_used_gb: null, disk_free_gb: null, workers: null, trees_gb: null });
t('AC3 on darwin a vm_stat that prints nothing useful is null, not 0',
  takeSample({ now: T0, platform: 'darwin', run: macRun({ ...mac, vm_stat: 'vm_stat: error\n' }), disk: '/d', ...fixed }).mem_avail_gb, null);
t('AC3 on linux an unreadable /proc leaves load and memory null',
  takeSample({ now: T0, platform: 'linux', proc: '/none', read, run: macRun({ df }), ...fixed }),
  { at: '2026-12-21T09:00:00.000Z', load_1m: null, cores: 12, mem_avail_gb: null, compressed_gb: null, swap_used_gb: null, disk_free_gb: 100, workers: 3, trees_gb: [1.5, 2] });

// AC1: the tick samples at most every 5 minutes.
{
  const dir = scratch('machine-load-');
  let n = 0;
  const sample = ({ now }) => ({ at: new Date(now).toISOString(), load_1m: ++n });
  const first = loadTick({ dir, now: T0, sample });
  // The file's mtime is when it was last written, which the clock below is read against.
  utimesSync(sampleFile(dir), T0 / 1000, T0 / 1000);
  const soon = loadTick({ dir, now: T0 + 4 * MIN, sample });
  const later = loadTick({ dir, now: T0 + 5 * MIN, sample });
  t('AC1 a tick appends one sample, one within 5 minutes appends none, one at 5 minutes appends another',
    [first, soon, later, lines(sampleFile(dir)).map((s) => s.load_1m)], [{ sampled: true, rolled: 0 }, null, { sampled: true, rolled: 0 }, [1, 2]]);
  writeFileSync(join(dir, 'load.lock'), JSON.stringify({ pid: process.ppid, since: new Date(Date.now() - 1000).toISOString() }));
  utimesSync(sampleFile(dir), 0, 0);
  t('AC1 a tick while another process holds the lock samples nothing', [loadTick({ dir, now: T0 + 20 * MIN, sample }), lines(sampleFile(dir)).length], [null, 2]);
}

// AC2: the hourly rollup.
{
  const at = (min) => new Date(T0 + min * MIN).toISOString();
  const samples = [
    { at: at(0), load_1m: 2, cores: 12, mem_avail_gb: 8, compressed_gb: 1, swap_used_gb: 0, disk_free_gb: 100, workers: 1 },
    { at: at(5), load_1m: 10, cores: 12, mem_avail_gb: 4, compressed_gb: 3, swap_used_gb: null, disk_free_gb: 99, workers: 3 },
    { at: at(10), load_1m: 4, cores: 12, mem_avail_gb: 6, compressed_gb: 2, swap_used_gb: 1, disk_free_gb: 98, workers: 2 },
    { at: at(15), load_1m: 6, cores: 12, mem_avail_gb: null, compressed_gb: 2, swap_used_gb: 3, disk_free_gb: 97, workers: 4 },
    { at: at(60), load_1m: 1, cores: 12, mem_avail_gb: 9, compressed_gb: 0, swap_used_gb: 0, disk_free_gb: 96, workers: 0 },
  ];
  const [h9, h10] = rollup(samples);
  t('AC2 an hour has the median and maximum of each measure and of running workers, nulls left out', h9, {
    hour: '2026-12-21T09', samples: 4, load_1m: { median: 5, max: 10 }, cores: { median: 12, max: 12 }, mem_avail_gb: { median: 6, max: 8 },
    compressed_gb: { median: 2, max: 3 }, swap_used_gb: { median: 1, max: 3 }, disk_free_gb: { median: 98.5, max: 100 }, workers: { median: 2.5, max: 4 } });
  t('AC2 each hour is its own row', h10.hour, '2026-12-21T10');
  t('AC2 a measure with no reading in the hour is null', rollup([{ at: at(0), load_1m: null }])[0].load_1m, { median: null, max: null });
  t('AC2 only hours after the last rolled and before the current one', rollup(samples, { afterHour: '2026-12-21T08', beforeHour: '2026-12-21T10' }).map((h) => h.hour), ['2026-12-21T09']);

  const dir = scratch('machine-load-');
  writeFileSync(sampleFile(dir), samples.slice(0, 4).map((s) => `${JSON.stringify(s)}\n`).join(''));
  utimesSync(sampleFile(dir), 0, 0);
  const sample = ({ now }) => ({ at: new Date(now).toISOString(), load_1m: 7 });
  const tick = loadTick({ dir, now: T0 + 61 * MIN, sample });
  t('AC2 the first tick in a new hour rolls up the finished hour, not the current one', [tick, lines(hourlyFile(dir)).map((h) => [h.hour, h.samples])], [{ sampled: true, rolled: 1 }, [['2026-12-21T09', 4]]]);
  utimesSync(sampleFile(dir), 0, 0);
  loadTick({ dir, now: T0 + 70 * MIN, sample });
  t('AC2 a later tick in the same hour rolls nothing up again', lines(hourlyFile(dir)).length, 1);
}

// AC4: 30 days of samples, rotated, keep every hour's rollup.
{
  const dir = scratch('machine-load-');
  const start = Date.parse('2026-11-21T00:00:00Z');
  const days = 30;
  const raw = [];
  for (let m = 0; m < days * 24 * 60; m += 5) raw.push({ at: new Date(start + m * MIN).toISOString(), load_1m: (m / 5) % 7, workers: 1 });
  writeFileSync(sampleFile(dir), raw.map((s) => `${JSON.stringify(s)}\n`).join(''));
  utimesSync(sampleFile(dir), 0, 0);
  const now = start + days * 24 * 60 * MIN;
  const tick = loadTick({ dir, now, sample: ({ now: n }) => ({ at: new Date(n).toISOString(), load_1m: 1 }) });
  const hourly = lines(hourlyFile(dir));
  const kept = lines(sampleFile(dir));
  t('AC4 every one of the 30 days\' 720 hours is rolled up', [tick.rolled, hourly.length, hourly[0].hour, hourly.at(-1).hour], [720, 720, '2026-11-21T00', '2026-12-20T23']);
  t('AC4 each hour holds all 12 of its samples', hourly.every((h) => h.samples === 12), true);
  t(`AC4 raw samples older than ${RAW_KEEP_DAYS} days are dropped once rolled up`,
    [kept[0].at, kept.at(-1).at, kept.length], [new Date(now - RAW_KEEP_DAYS * 24 * 60 * MIN).toISOString(), new Date(now).toISOString(), RAW_KEEP_DAYS * 24 * 12 + 1]);
  utimesSync(sampleFile(dir), 0, 0);
  loadTick({ dir, now: now + 60 * MIN, sample: ({ now: n }) => ({ at: new Date(n).toISOString(), load_1m: 1 }) });
  t('AC4 a later rotation keeps the 30 days already rolled up and adds the next hour', [lines(hourlyFile(dir)).length, lines(hourlyFile(dir))[0].hour], [721, '2026-11-21T00']);
  // An hourly file that is there but cannot be read is not an empty history: the tick fails and the rows stay.
  utimesSync(sampleFile(dir), 0, 0);
  const sample = ({ now: n }) => ({ at: new Date(n).toISOString(), load_1m: 1 });
  const read = (f) => { if (f === hourlyFile(dir)) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return readFileSync(f, 'utf8'); };
  let threw = null;
  try { loadTick({ dir, now: now + 120 * MIN, sample, read }); } catch (e) { threw = e.code; }
  t('AC4 an hourly file that cannot be read fails the tick and keeps every hour', [threw, lines(hourlyFile(dir)).length, lines(hourlyFile(dir))[0].hour], ['EACCES', 721, '2026-11-21T00']);
  utimesSync(sampleFile(dir), 0, 0);
  t('AC4 the next tick, with the file readable again, rolls up the hours since', [loadTick({ dir, now: now + 180 * MIN, sample }).rolled, lines(hourlyFile(dir)).length], [2, 723]);
}

// DS-1914: the load against the machine profile's limit, from the last two usable samples.
{
  const s = (min, load, cores = 18) => ({ at: new Date(T0 - min * MIN).toISOString(), load_1m: load, cores });
  const state = (...samples) => loadState(samples, 2, T0);
  t('DS-1914 AC1 the last two over the limit: held, with the latest load and the cores', state(s(10, 5), s(6, 60), s(1, 73)), { state: 'held', load: 73, cores: 18, limit: 2 });
  t('DS-1914 AC3 only the latest over it: not held', state(s(11, 60), s(6, 30), s(1, 73)).state, 'clear');
  t('DS-1914 AC3 a first sample over it, with none before: not held', state(s(1, 73)).state, 'clear');
  t('DS-1914 AC4 a new sample at or under it: not held', [state(s(6, 73), s(1, 36)).state, state(s(6, 73), s(1, 5)).state], ['clear', 'clear']);
  t('DS-1914 the limit is per core', [state(s(6, 37), s(1, 37)).state, state(s(6, 37, 20), s(1, 37, 20)).state], ['held', 'clear']);
  t('DS-1914 AC9 no sample, none in 15 minutes, or none usable: unknown', [state(), state(s(21, 73), s(16, 73)), state(s(6, null), s(1, 73, null))].map((r) => r.state), ['unknown', 'unknown', 'unknown']);
  t('DS-1914 AC9 one 15 minutes old still counts, and an unusable one is passed over', [state(s(20, 73), s(15, 73)).state, state(s(11, 73), s(6, 73), s(1, null)).state], ['held', 'held']);
  t('DS-1914 AC9 the report says the load is unknown', loadUnknownLine({ limit: 2 }), 'load unknown: no usable sample in the last 15 minutes, so load-limit-per-core 2 holds no start');
  t('DS-1914 AC5 room for one with none running, else none', [loadRoom(0), loadRoom(1)], [1, 0]);

  const dir = scratch('machine-load-');
  const reading = (limit, env = {}) => loadReading({ get: (k) => (k === 'load-limit-per-core' ? limit : null), dir, now: T0, env });
  t('DS-1914 AC9 with no sample file: unknown', reading('2').state, 'unknown');
  writeFileSync(sampleFile(dir), [...Array.from({ length: 200 }, (_, i) => s(1000 - i, 1)), s(6, 60), s(1, 73)].map((x) => `${JSON.stringify(x)}\n`).join(''));
  t('DS-1914 AC1 the samples are read from the end of the file', reading('2'), { state: 'held', load: 73, cores: 18, limit: 2 });
  t('DS-1914 AC8 no limit set: off, whatever the samples', [reading(null), reading('')], [{ state: 'off', problem: null }, { state: 'off', problem: null }]);
  t('DS-1914 the suites\' switch reads as off', reading('2', { AUTOPILOT_MACHINE_LOAD: 'off' }).state, 'off');
  const bad = (v) => `\`load-limit-per-core\` is "${v}": want a number over 0; it reads as unset, so the load holds no start`;
  t('DS-1914 AC10 a limit that is not a number over 0 reads as unset, and is named', ['0', '-1', 'two', 'TODO'].map((v) => reading(v)), ['0', '-1', 'two', 'TODO'].map((v) => ({ state: 'off', problem: bad(v) })));
  const profile = (value) => ({ sizing: { 'load-limit-per-core': { value } } });
  t('DS-1914 AC10 the machine profile check names it too', ['0', '1.5'].map((v) => profileProblems(profile(v))), [[bad('0')], []]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all checks passed');
