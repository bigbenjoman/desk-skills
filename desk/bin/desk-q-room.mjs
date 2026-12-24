// @ts-check
// How many more workers this computer has room for, as desk-q's overview and home JSON show it: the
// machine cap, free memory over the spawn gate, the memory ceiling and the load limit. Kept out of
// desk-q-model.mjs, which only shrinks; it re-exports all of it.
import { memoryRoom } from './borrow.mjs';
import {
  machineValue,
  machineWhy,
  repoConfigValue,
  spawnGate,
} from './desk-env.mjs';
import { withOthers } from './desk-q-model.mjs';
import {
  loadReading,
  loadRoom,
} from './machine-load.mjs';
import { RULES } from './machine.mjs';
import { pausedOnLimit } from './pass/shared.mjs';

// Those of machineRunning's workers paused at a usage limit (pass/shared.mjs pausedOnLimit): each still
// holds its slot, and resumes by itself when the limit lifts.
/** @type {(repos: any[]) => number} */
export const machinePaused = (repos) => withOthers(repos).reduce((a, r) => a + (r.error ? 0 : (r.rows ?? []).filter((x) => x.k === 'running' && pausedOnLimit(x.t)).length), 0);

// The memory one worker takes at its heaviest: the profile writes it into the cap's reason
// (machine.mjs propose), else the rule the profile is sized by.
export function workerGB() {
  const m = /(\d+(?:\.\d+)?) GB per worker/.exec(machineWhy('autopilot-concurrency') ?? '');
  return m ? Number(m[1]) : RULES.workerHeavyGB;
}

// Each pass gates on its own repo's §3b "Spawn gate", so the machine's is the highest of them; a repo
// with no row counts as the default, and so does a machine with no repos.
export const gateGiB = (repos) => (repos.length ? Math.max(...repos.map((r) => spawnGate(repoConfigValue(r.slug, 'spawn-gate')).start)) : spawnGate(null).start);

// How many more workers this machine could start: the smaller of the machine cap less the running
// workers, and the free memory above the spawn gate at `perWorker` GB each; no more than the load limit
// leaves while it holds (`load`, heldLoad's), which counts none of the running workers that are `paused`.
export function headroom({ running, paused = 0, cap, avail, gate, perWorker, load = null }) {
  const byMemory = Math.max(0, Math.floor((avail - gate) / perWorker));
  const room = cap == null ? byMemory : Math.max(0, Math.min(cap - running, byMemory));
  return load ? Math.min(room, loadRoom(running - paused)) : room;
}
// This computer's load reading while it holds new local workers (machine-load.mjs), else null.
export function heldLoad(now = Date.now()) {
  const r = loadReading({ get: (k) => machineValue(k), now });
  return r.state === 'held' ? r : null;
}
// headroom's `room` under the memory ceiling as well (desk-q-model.mjs machineMemory's `mem`): how many
// of the heaviest repo's workers fit in the GB the running workers' weights leave, else, where only a
// lighter repo's fit, how many of the lightest's, `light` true.   -> { room, light }
export function weightedRoom(room, mem) {
  if (!mem) return { room, light: false };
  const heavy = Math.min(room, memoryRoom(mem.ceiling, mem.used, mem.heavy));
  if (heavy > 0 || mem.light === mem.heavy) return { room: heavy, light: false };
  return { room: Math.min(room, memoryRoom(mem.ceiling, mem.used, mem.light)), light: true };
}
