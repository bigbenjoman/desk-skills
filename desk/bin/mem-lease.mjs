// Worker memory as machine-wide leases (leases.mjs, the `mem` kind), behind that kind's lever
// (desk-env lease mode mem):
//   off     nothing is reserved, and a pass judges memory as it always did;
//   shadow  each worker spawn reserves its share, and a pass spawns by the legacy rules, so a spawn
//           past the ceiling is granted and the lease log records the would-refuse;
//   on      a pass starts no worker whose share does not fit under the ceiling beside what is
//           already reserved.
// A worker's share is its repo's weight, config §3b "Worker memory weight (GB)" (borrow.mjs
// workerWeight), or where the repo sets none the machine profile's memory-ceiling-gb divided by the
// machine profile's autopilot-concurrency cap (the repo's own cap where the profile sets none), at
// least 1 GiB, so a pool of reservations caps workers as the machine budget does. An interactive session reserves for a heavy run with `desk-env lease acquire mem <what for>
// --units <GiB> --owner claude --ttl <seconds>`, and every pass counts it. The pass reserves under its
// own pid with a short TTL, then hands the reservation to the worker's pid once the worker has
// started, so it returns to the pool when the worker exits. With no memory-ceiling-gb nothing is reserved.
import { acquire, capacities, kindMode, list, peek, release, tryAcquire } from './leases.mjs';
import { PICK_TTL, WORKER_TTL, handLeaseToWorker } from './port-lease.mjs';
// A worker's share of `ceiling` GiB with a worker cap of `cap`, where its repo sets no weight: at least
// 1, null with no ceiling.
import { flatShare as memShare } from './borrow.mjs';

const MOST_HOLDERS = 3;
const holderOf = (l) => `${l.label} ${l.units}G (${l.owner ? `pid ${l.owner.pid}` : 'no owner'})`;
const memReq = (key, units, ttl, label, pid) => ({ kind: 'mem', key: `worker ${key}`, units, ttl, label, pid });

// The memory pool as a pass reads it. `cap` is the machine's worker cap (borrow.mjs machineCap), or
// the repo's §3b "Autopilot worker concurrency" cap where the machine profile sets none; `weight` the
// repo's workerWeight gb (borrow.mjs), which is the share where given; with `take` false (a dry run)
// nothing is lapsed. A store that cannot be read, or a broker that fails any other way (a lease
// directory it cannot lock), is `unreadable`, so the pass judges memory by the legacy rules.
// -> { mode, ceiling, share, reserved, holders: [lease], unreadable } (ceiling null with none set;
//    unreadable the error, with reserved and holders unset).
export function memPool({ env, cap, weight = null, take = true }) {
  let mode;
  try { ({ mode } = kindMode('mem', env)); } catch (e) { return { mode: 'shadow', ceiling: null, share: null, unreadable: e.message }; }
  if (mode === 'off') return { mode, ceiling: null, share: null };
  const ceiling = capacities(env).mem;
  const share = ceiling > 0 && weight != null ? weight : memShare(ceiling, cap);
  if (ceiling == null) return { mode, ceiling, share };
  let leases;
  try { leases = take ? list({ env }) : peek({ env }); } catch (e) { return { mode, ceiling, share, unreadable: e.message }; }
  const holders = leases.filter((l) => l.kind === 'mem').sort((a, b) => b.units - a.units);
  return { mode, ceiling, share, reserved: holders.reduce((n, l) => n + l.units, 0), holders };
}

// How many workers the pool lets this pass start, and the report's line on it. `wanted` is the slots
// the pass would otherwise fill. With the kind off, or no ceiling, it limits nothing and says nothing;
// with the store unreadable it limits nothing and says so; in shadow it limits nothing and says what
// on would have done.  -> { room, line }   room is Infinity where the pool limits nothing.
export function memBudget(pool, { wanted = 0 } = {}) {
  if (!pool || pool.mode === 'off' || (pool.ceiling == null && !pool.unreadable)) return { room: Infinity, line: null };
  if (pool.unreadable) return { room: Infinity, line: `memory reservations: leases were unreadable (${pool.unreadable}), so memory is judged by the legacy rules` };
  const fits = Math.floor(Math.max(0, pool.ceiling - pool.reserved) / pool.share);
  const top = pool.holders.slice(0, MOST_HOLDERS).map(holderOf);
  const more = pool.holders.length - top.length;
  const head = `memory reservations: ${pool.reserved}G of the ${pool.ceiling}G ceiling reserved, a worker's share ${pool.share}G`
    + (top.length ? `; largest holders: ${top.join(', ')}${more > 0 ? ` and ${more} more` : ''}` : '');
  if (pool.mode === 'shadow') {
    return { room: Infinity, line: head + (fits < wanted ? `: on would start at most ${fits}; in shadow the legacy rules decide` : '') };
  }
  const tail = fits === 0 && wanted > 0 ? ": no worker's share fits under the ceiling, so nothing starts this pass"
    : fits < wanted ? `: starting at most ${fits}` : '';
  return { room: fits, line: head + tail };
}

// The id of the reservation this pass took for each key (pass.mjs memHeld), null where it reserved
// nothing: handed to the worker with it, and named in its launch evidence.
export const memLeases = new Map();

// Reserves a worker's share for `key` under the pass's pid, for PICK_TTL, until handToWorker moves it
// to the worker. -> {} where nothing is reserved (the kind off, no ceiling, the store unreadable),
// { id } once reserved, { refused } where the kind on refuses it under the store lock (a session or
// another pass reserved since this pass counted), so the worker must not start, or { why } where the
// broker failed, which reserves nothing and holds nothing, as the legacy rules would not.
export function reserveForWorker({ env, pool, label, key }) {
  if (!pool || pool.mode === 'off' || pool.ceiling == null || pool.unreadable) return {};
  try {
    const r = tryAcquire({ ...memReq(key, pool.share, PICK_TTL, label, process.pid), final: true }, { env, mode: pool.mode });
    return r.lease ? { id: r.lease.id } : { refused: r.refused };
  } catch (e) { return { why: e.message }; }
}

// A waiting lint asks this often: each try reads the process table, and it waits for a worker to exit.
const LINT_POLL_MS = 2000;
// Reserves memory for desk's own lint of a batch base (the base gate's, the baseline's), so it waits for
// room beside the workers as one of them would. It takes a worker's share or the ceiling over the worker
// cap, whichever is more: at a cap of 1 it runs beside no worker. `wait` is the seconds it may wait
// (Infinity: until there is room), and `say` gets a line naming who holds the budget as it starts to
// wait; in shadow it never waits, and the line says what on would have done.
// -> { id } once reserved, { refused } where `wait` ran out, or {} where nothing is reserved and the lint
//    runs as it is (the kind off, no ceiling, or the broker failing, which `say` is told).
/** @param {{ env: any, cap: number, weight?: number | null, label: string, wait?: number, say?: (line: string) => void, pid?: number }} o */
export function reserveForLint({ env, cap, weight = null, label, wait = 0, say = () => {}, pid = process.pid }) {
  const pool = memPool({ env, cap, weight });
  if (pool.unreadable) { say(`${label}: leases were unreadable (${pool.unreadable}), so it runs without a memory reservation`); return {}; }
  if (pool.mode === 'off' || pool.ceiling == null) return {};
  const units = Math.max(pool.share, memShare(pool.ceiling, cap));
  const asks = `${units}G of the ${pool.ceiling}G memory ceiling`;
  try {
    const r = acquire({ kind: 'mem', key: 'base lint', units, ttl: WORKER_TTL, label, pid, wait },
      { env, mode: pool.mode, poll: LINT_POLL_MS, onWait: (why) => say(`${label} waits for ${asks}: ${why}`) });
    if (!r.lease) return { refused: `${label} asked for ${asks} and ${r.why}` };
    if (r.why) say(`${label} would have waited for ${asks} (${r.why})`);
    return { id: r.lease.id };
  } catch (e) {
    say(`${label}: the lease broker failed (${e.message}), so it runs without a memory reservation`);
    return {};
  }
}
// Gives a lint's reservation back; one that cannot be given back lapses when this process exits.
export function releaseLint({ env, id, pid = process.pid }) {
  if (id) try { release(id, pid, { env }); } catch { /* lapses with this process */ }
}

// Hands reservation `id` from the pass to the worker's process. -> null, or why it stays with the pass.
export const handToWorker = ({ env, id, key, share, workerPid, label }) => handLeaseToWorker({ env, id, req: memReq(key, share, null, label, null), workerPid });
