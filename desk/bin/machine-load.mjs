// The machine's load record: each supervisor tick, at most every SAMPLE_EVERY_MS, appends one sample of
// this computer to load.jsonl in the machine folder (leases.mjs leaseDir, shared by every repo's
// supervisor): load (1 minute), cores, memory available, compressed memory, swap used, free disk, the
// workers running here across every repo's batches and the memory each worker's process tree holds. Each
// reading that cannot be taken (a command that fails, times out or is missing) is null, and the rest are
// kept. The same tick rolls each finished UTC hour up into load-hourly.jsonl, the median and maximum of every measure, then drops raw samples older
// than RAW_KEEP_DAYS, never one in an hour not yet rolled up; hourly rows are kept HOURLY_KEEP_DAYS.
// With the machine profile's load-limit-per-core row set, the pass reads the last samples to hold new
// local workers while the processors are overloaded (loadReading, below), and with host-reserve-gb set it
// sizes the room for them from memory, swap and disk (host-pressure.mjs); unset, nothing reads them.
import { otherQueues, runningIn } from './borrow.mjs';
import { parseVmStat } from './desk-env.mjs';
import { tryLockFile, unlockFile, writeTextAtomic } from './dir-lock.mjs';
import { tailText } from './harvest.mjs';
import { leaseDir, sampleLoad } from './leases.mjs';
import { LOAD_LIMIT_KEY, loadLimitOf, parseMeminfo } from './machine.mjs';
import { readProcs, workerTrees } from './person-use.mjs';
import { quantile } from './quantile.mjs';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { join } from 'node:path';

export const SAMPLE_EVERY_MS = 5 * 60 * 1000;
export const RAW_KEEP_DAYS = 7;
export const HOURLY_KEEP_DAYS = 400;
// The longest one command may take: a reading that does not answer in time is null.
const RUN_TIMEOUT_MS = 2000;
const GIB = 2 ** 30;
const DAY_MS = 86_400_000;
export const MEASURES = ['load_1m', 'cores', 'mem_avail_gb', 'compressed_gb', 'swap_used_gb', 'disk_free_gb', 'workers'];

export const sampleFile = (dir = leaseDir()) => join(dir, 'load.jsonl');
export const hourlyFile = (dir = leaseDir()) => join(dir, 'load-hourly.jsonl');
const lockFile = (dir) => join(dir, 'load.lock');

const runQuiet = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: RUN_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });
const round2 = (n) => (n == null || !Number.isFinite(n) ? null : Math.round(n * 100) / 100);

// Free space, in GiB, from `df -Pk <path>`'s text: its last line's Available column (1024-byte blocks).
export function parseDf(text) {
  const m = /\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s/.exec(String(text ?? '').trim().split('\n').at(-1) ?? '');
  return m ? round2(Number(m[3]) * 1024 / GIB) : null;
}

// The workers running on this computer across every repo's batches (borrow.mjs runningIn: not those in a
// cloud session, nor a pass's slot claim for workers it has not started yet); a queue that cannot be read
// counts none.
export const machineWorkers = (queues = otherQueues({ seen: true })) => queues.filter((o) => !o.error)
  .reduce((n, o) => n + runningIn(o.q, o.unstarted, { claim: false }), 0);

// One sample of this computer now. `run`, `read`, `cores`, `workers` and `procs` are tests'; each reading that
// throws or cannot be parsed is null.
export function takeSample({ now = Date.now(), platform = process.platform, run = runQuiet, read = (p) => readFileSync(p, 'utf8'),
  proc = '/proc', disk = homedir(), cores = availableParallelism, workers = machineWorkers, procs = readProcs } = {}) {
  const tryOr = (fn) => { try { return fn(); } catch { return null; } };
  const load = sampleLoad({ platform, proc, run, read });
  const avail = platform === 'linux'
    ? tryOr(() => { const m = parseMeminfo(read(join(proc, 'meminfo'))); return m.MemAvailable == null ? null : m.MemAvailable / GIB; })
    : platform === 'darwin'
      ? tryOr(() => {
        const out = run('vm_stat', []);
        if (!/Pages free:/.test(String(out))) return null;
        return parseVmStat(out).avail / GIB;
      })
      : null;
  return {
    at: new Date(now).toISOString(),
    load_1m: load.load_1m,
    cores: tryOr(() => { const n = Number(cores()); return Number.isInteger(n) && n > 0 ? n : null; }),
    mem_avail_gb: round2(avail),
    compressed_gb: load.compressed_gb,
    swap_used_gb: load.swap_used_gb,
    disk_free_gb: tryOr(() => parseDf(run('df', ['-Pk', disk]))),
    workers: tryOr(() => { const n = Number(workers()); return Number.isInteger(n) && n >= 0 ? n : null; }),
    trees_gb: tryOr(() => workerTrees(procs())),
  };
}

const parseLines = (text) => text.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
// A file's rows; a file not there yet has none. Any other read failure throws, so a history that could
// not be read is never taken as empty and written over.
const readLines = (file, read) => {
  let text;
  try { text = read(file); } catch (e) { if (e?.code === 'ENOENT') return []; throw e; }
  return parseLines(text);
};
// Every raw sample kept in machine folder `dir`, oldest first.
export const readSamples = (dir = leaseDir()) => readLines(sampleFile(dir), (f) => readFileSync(f, 'utf8'));
const hourOf = (at) => String(at).slice(0, 13);

// Each UTC hour of `samples` before `beforeHour` and after `afterHour` (hours as `YYYY-MM-DDTHH`, either
// may be null), in order: { hour, samples, <measure>: { median, max } }, nulls left out of each figure.
export function rollup(samples, { afterHour = null, beforeHour = null } = {}) {
  const byHour = new Map();
  for (const s of samples) {
    const h = hourOf(s?.at ?? '');
    if (h.length !== 13 || (afterHour && h <= afterHour) || (beforeHour && h >= beforeHour)) continue;
    if (!byHour.has(h)) byHour.set(h, []);
    byHour.get(h).push(s);
  }
  return [...byHour.keys()].sort().map((hour) => {
    const rows = byHour.get(hour);
    const row = { hour, samples: rows.length };
    for (const k of MEASURES) {
      const xs = rows.map((r) => r[k]).filter((v) => typeof v === 'number' && Number.isFinite(v));
      row[k] = { median: round2(quantile(xs, 0.5)), max: xs.length ? round2(Math.max(...xs)) : null };
    }
    return row;
  });
}

// ---- the load hold on new local workers ----------------------------------------------------------
// A sample older than this says nothing about the load now.
export const LOAD_FRESH_MS = 15 * 60 * 1000;
// Enough of the file's end for the last two samples and some unusable ones between them.
const LOAD_TAIL_BYTES = 8192;
const usable = (s) => Number.isFinite(Date.parse(s?.at ?? '')) && Number.isFinite(s.load_1m) && s.load_1m >= 0 && s.cores > 0;

// The load against `limit` (load per core, over 0), from `samples` in the order taken: held while the
// last two usable ones are both over it, so one short burst holds nothing.
// -> { state: 'held' | 'clear', load, cores, limit } | { state: 'unknown', limit } with no usable sample
//    in the last LOAD_FRESH_MS
export function loadState(samples, limit, now = Date.now()) {
  const last = samples.filter(usable).slice(-2);
  const s = last.at(-1);
  if (!s || now - Date.parse(s.at) > LOAD_FRESH_MS) return { state: 'unknown', limit };
  const held = last.length === 2 && last.every((x) => x.load_1m / x.cores > limit);
  return { state: held ? 'held' : 'clear', load: s.load_1m, cores: s.cores, limit };
}

// This computer's reading: loadState with the profile's row (`get(key)`, a profile value or null) and the
// samples in `dir`, or { state: 'off', problem } where the row is unset or not a number over 0 (`problem`
// says which). AUTOPILOT_MACHINE_LOAD=off, as the suites run, reads as unset.
export function loadReading({ get, dir = leaseDir(), now = Date.now(), env = process.env }) {
  if (env.AUTOPILOT_MACHINE_LOAD === 'off') return { state: 'off', problem: null };
  const { limit, problem } = loadLimitOf(get(LOAD_LIMIT_KEY));
  if (limit == null) return { state: 'off', problem };
  let samples = [];
  try { samples = parseLines(tailText(sampleFile(dir), LOAD_TAIL_BYTES)); } catch { /* no samples: unknown */ }
  return loadState(samples, limit, now);
}

// "load 73 on 18 cores (4.1 a core), over the limit of 2 a core"
export const loadWords = (r) => `load ${r.load} on ${r.cores} core${r.cores === 1 ? '' : 's'} (${Math.round(r.load / r.cores * 10) / 10} a core), over the limit of ${r.limit} a core`;
// How many local workers may start under a held reading with `running` on the computer: one with none
// running, so a load that is not desk's never stops it for good, else none.
export const loadRoom = (running) => (running > 0 ? 0 : 1);
// The pass's words for a held reading, with `running` workers on the computer.
export const loadHeldLine = (r, running) => `${loadWords(r)} (${LOAD_LIMIT_KEY}) in the last two samples: `
  + (loadRoom(running) ? 'no worker is running on this computer, so one may start' : `no new local worker starts until a sample is at or under it, and the ${running} running carr${running === 1 ? 'ies' : 'y'} on`);
export const loadUnknownLine = (r) => `load unknown: no usable sample in the last ${LOAD_FRESH_MS / 60_000} minutes, so ${LOAD_LIMIT_KEY} ${r.limit} holds no start`;

// The tick's step, in machine folder `dir`: a sample when SAMPLE_EVERY_MS has passed since the last
// (the sample file's mtime), then every finished hour not yet rolled up, then the raw file trimmed.
// Another process holding the lock skips it. -> { sampled, rolled } (rolled: hours rolled up), or null
// when it did nothing. `read` is tests'.
export function loadTick({ dir = leaseDir(), now = Date.now(), sample = takeSample, read = (f) => readFileSync(f, 'utf8') } = {}) {
  let last = 0;
  try { last = statSync(sampleFile(dir)).mtimeMs; } catch { /* no sample yet */ }
  if (now - last < SAMPLE_EVERY_MS) return null;
  mkdirSync(dir, { recursive: true });
  if (tryLockFile(lockFile(dir)) !== true) return null;
  try {
    try { last = statSync(sampleFile(dir)).mtimeMs; } catch { last = 0; }
    if (now - last < SAMPLE_EVERY_MS) return null;
    appendFileSync(sampleFile(dir), `${JSON.stringify(sample({ now }))}\n`);
    const samples = readLines(sampleFile(dir), read);
    const hourly = readLines(hourlyFile(dir), read);
    const rolledTo = hourly.at(-1)?.hour ?? null;
    const fresh = rollup(samples, { afterHour: rolledTo, beforeHour: hourOf(new Date(now).toISOString()) });
    const kept = hourly.filter((h) => Date.parse(`${h.hour}:00:00Z`) >= now - HOURLY_KEEP_DAYS * DAY_MS);
    if (fresh.length || kept.length < hourly.length) writeTextAtomic(hourlyFile(dir), [...kept, ...fresh].map((h) => `${JSON.stringify(h)}\n`).join(''));
    // A raw sample goes only once its hour is rolled up and it is past RAW_KEEP_DAYS.
    const upTo = fresh.at(-1)?.hour ?? rolledTo;
    const raw = samples.filter((s) => !(upTo && hourOf(s.at) <= upTo && Date.parse(s.at) < now - RAW_KEEP_DAYS * DAY_MS));
    if (raw.length < samples.length) writeTextAtomic(sampleFile(dir), raw.map((s) => `${JSON.stringify(s)}\n`).join(''));
    return { sampled: true, rolled: fresh.length };
  } finally { unlockFile(lockFile(dir)); }
}
