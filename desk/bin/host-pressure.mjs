// The room this computer measures for new local workers. With the machine profile's host-reserve-gb row
// set, each pass reads the supervisor's load samples (machine-load.mjs, one at most every 5 minutes) and
// starts no local worker that the memory left after the reserve does not hold. Unset, nothing is read.
// It holds only new local starts: running workers, every other process, and cloud sessions are left alone.
//
// A reading is one of:
//   unknown  samples that cannot be read, none in the last LOAD_FRESH_MS, one with a figure missing, or none
//            before it to read swap growth from: no start until it is read, and the budget drops to the
//            workers running
//   swap     swap in use grew over SWAP_GROWTH_GB within LOAD_FRESH_MS: no start, and the budget drops to
//            one under the workers running, once per sample
//   short    available memory is under the reserve, or free disk under its floor: no start, and the budget
//            drops to the workers running
//   clear    room for as many workers as fit in the memory left after the reserve and what the running ones
//            may still grow to, at the 95th percentile of the worker trees sampled
// The budget is the most local workers this computer runs while it recovers. It rises by one after every
// RECOVER_MS of clear readings on end, back to the machine's cap, and is kept in host-pressure.json in the
// machine folder, which every repo's pass shares.
import { withDirLock, writeTextAtomic } from './dir-lock.mjs';
import { leaseDir } from './leases.mjs';
import { LOAD_FRESH_MS, readSamples } from './machine-load.mjs';
import { HOST_RESERVE_KEY, RULES, hostReserveOf } from './machine.mjs';
import { quantile } from './quantile.mjs';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SWAP_GROWTH_GB = 0.5;
export const RECOVER_MS = 15 * 60_000;
// Fewer worker trees sampled than this say too little: RULES.workerHeavyGB, or the largest seen, stands in.
export const MIN_TREES = 20;
// Passes further apart than this restart the time the readings have been clear.
const GAP_MS = 30 * 60_000;
// A tree is never sized under this, so a run of just-started workers cannot make room without end.
const MIN_TREE_GB = 0.5;

const round1 = (n) => Math.round(n * 10) / 10;
const MINUTES = LOAD_FRESH_MS / 60_000;
const FIGURES = [['mem_avail_gb', 'available memory'], ['swap_used_gb', 'swap in use'], ['disk_free_gb', 'free disk']];
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

// The GB one worker's process tree is sized at, from the samples' trees_gb.
export function treeGb(samples) {
  const seen = samples.flatMap((s) => (Array.isArray(s?.trees_gb) ? s.trees_gb.filter(finite) : []));
  if (seen.length < MIN_TREES) return Math.max(RULES.workerHeavyGB, ...seen);
  return Math.max(MIN_TREE_GB, round1(quantile(seen, 0.95)));
}

// The reading from `samples`, in the order taken, with `running` local workers on the computer.
//   diskFloorGb   free disk under which nothing starts, 0 for no floor
// -> { state, why, at, swapGb, fit }: fit only when clear
export function readPressure(samples, { reserveGb, diskFloorGb = 0, running, now = Date.now() }) {
  const s = samples.at(-1);
  const t = Date.parse(s?.at ?? '');
  const fresh = (at) => Math.abs(now - at) <= LOAD_FRESH_MS;
  if (!Number.isFinite(t) || !fresh(t)) return { state: 'unknown', why: `no sample in the last ${MINUTES} minutes`, at: null, swapGb: null };
  const base = { at: s.at, swapGb: finite(s.swap_used_gb) ? s.swap_used_gb : null };
  const missing = [...FIGURES.filter(([k]) => !finite(s[k])).map(([, name]) => name), ...(Array.isArray(s.trees_gb) ? [] : ["the workers' memory"])];
  if (missing.length) return { state: 'unknown', why: `no reading of ${missing.join(', ')}`, ...base };
  const before = samples.slice(0, -1).filter((x) => finite(x?.swap_used_gb) && t - Date.parse(x.at) <= LOAD_FRESH_MS);
  if (!before.length) return { state: 'unknown', why: `one sample in ${MINUTES} minutes, so swap growth cannot be read`, ...base };
  const grew = s.swap_used_gb - Math.min(...before.map((x) => x.swap_used_gb));
  if (grew > SWAP_GROWTH_GB) return { state: 'swap', why: `swap in use grew ${round1(grew)} GB to ${round1(s.swap_used_gb)} GB within ${MINUTES} minutes`, ...base };
  if (s.mem_avail_gb < reserveGb) return { state: 'short', why: `${round1(s.mem_avail_gb)} GB of memory available, under the ${reserveGb} GB kept for you (${HOST_RESERVE_KEY})`, ...base };
  if (diskFloorGb > 0 && s.disk_free_gb < diskFloorGb) return { state: 'short', why: `${round1(s.disk_free_gb)} GB of disk free, under the ${diskFloorGb} GB floor`, ...base };
  const each = treeGb(samples);
  // What the running workers may still take: up to `each` a worker, those started since the sample included.
  const owed = Math.max(0, running * each - s.trees_gb.reduce((n, gb) => n + Math.min(gb, each), 0));
  const fit = Math.max(0, Math.floor((s.mem_avail_gb - reserveGb - owed) / each));
  return { state: 'clear', why: `${round1(s.mem_avail_gb)} GB of memory available, ${reserveGb} GB of it kept for you and ${round1(owed)} GB for the running workers to grow into, at ${each} GB a worker`, ...base, fit };
}

// The budget after reading `r`. `prev` is the stored state or null, `cap` the machine's worker cap (Infinity
// with none), `running` the local workers on the computer, `now` ms.
// -> { budget (null: the cap), clear_since, sample_at, seen_at }
export function nextBudget(prev, r, { cap, running, now = Date.now() }) {
  const at = new Date(now).toISOString();
  const was = Math.min(prev?.budget ?? Infinity, cap);
  const keep = (budget, clearSince) => ({ budget: budget < cap ? budget : null, clear_since: clearSince, sample_at: r.at ?? prev?.sample_at ?? null, seen_at: at });
  if (r.state !== 'clear') {
    const low = Math.min(was, running);
    return keep(r.state === 'swap' && r.at !== prev?.sample_at ? Math.max(0, low - 1) : low, null);
  }
  if (was >= cap) return keep(cap, null);
  const since = prev?.clear_since && now - Date.parse(prev.seen_at) <= GAP_MS ? prev.clear_since : at;
  return now - Date.parse(since) >= RECOVER_MS ? keep(was + 1, at) : keep(was, since);
}

// How many local workers may start, and the pass's words for it. `held` is whether the reading itself
// stops every start, rather than a budget or a fit that is used up.
export function pressureRoom(r, budget, running) {
  const on = `the ${running} running carr${running === 1 ? 'ies' : 'y'} on`;
  if (r.state !== 'clear') {
    const until = r.state === 'unknown' ? 'until it is read' : 'until it clears';
    return { room: 0, held: true, line: `host pressure: ${r.state === 'unknown' ? `unknown, ${r.why}` : r.why}: no new local worker starts ${until}; ${on}` };
  }
  const left = budget == null ? Infinity : Math.max(0, budget - running);
  const room = Math.min(r.fit, left);
  const why = left < r.fit ? `recovering at ${budget} local worker(s), one more after each ${RECOVER_MS / 60_000} minutes of clear readings` : r.why;
  return { room, held: false, line: `host pressure: room for ${room} more local worker(s): ${why}; ${on}` };
}

export const stateFile = (dir = leaseDir()) => join(dir, 'host-pressure.json');
const lockDir = (dir) => join(dir, 'host-pressure.lock');
// A state never written is null; one that cannot be read throws, as it may hold a lowered budget.
function readState(dir) {
  let text;
  try { text = readFileSync(stateFile(dir), 'utf8'); } catch (e) { if (e?.code === 'ENOENT') return null; throw e; }
  const s = JSON.parse(text);
  if (!s || typeof s !== 'object' || !(s.budget === null || (Number.isInteger(s.budget) && s.budget >= 0))) throw new Error('host-pressure.json holds no budget');
  return s;
}

// This pass's room: null where the row is unset or does not read (`problem` said by the caller), else
// { room, held, line, state, swapGb }. The budget moves under the machine folder's lock, and not on a dry
// run. A pass that cannot take the lock, or read or write the state, starts nothing.
// AUTOPILOT_MACHINE_LOAD=off, as the suites run, reads as unset.
export function pressureNow({ get, running, cap, diskFloorGb = 0, dir = leaseDir(), now = Date.now(), dry = false, env = process.env }) {
  const { gb } = hostReserve(get, env);
  if (gb == null) return null;
  const blind = (why) => { const r = { state: 'unknown', why }; return { ...pressureRoom(r, null, running), state: r.state, swapGb: null }; };
  let r;
  try { r = readPressure(readSamples(dir), { reserveGb: gb, diskFloorGb, running, now }); } catch (e) { r = { state: 'unknown', why: `the load samples cannot be read (${e?.code ?? 'error'})`, at: null, swapGb: null }; }
  const step = () => {
    const next = nextBudget(readState(dir), r, { cap, running, now });
    if (!dry) writeTextAtomic(stateFile(dir), `${JSON.stringify(next)}\n`);
    return { ...pressureRoom(r, next.budget, running), state: r.state, swapGb: r.swapGb };
  };
  try { return dry ? step() : withDirLock(lockDir(dir), step, { waitMs: 2000 }); } catch (e) { return blind(`its record cannot be kept (${String(e?.message ?? e).split('\n')[0]})`); }
}

// The reserve row as read: { gb, problem }, gb null where nothing is limited.
export function hostReserve(get, env = process.env) {
  return env.AUTOPILOT_MACHINE_LOAD === 'off' ? { gb: null, problem: null } : hostReserveOf(get(HOST_RESERVE_KEY));
}
