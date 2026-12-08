// Which lock callers are repairs: a batch base's sync (`base-<branch>`) and a red base's repair
// (`base-red-<branch>…`) hold every ticket of the batch, so their run is never skipped for a long wait
// (this lever), and goes ahead of a standing worker's within lock-order's bounds (leases.mjs
// poolOrder). The caller is the ticket its worker was spawned for
// (spawn-worker.sh exports it as DESK_EXIT_KEY, which every command the worker runs inherits).
import { LOCK_PRIORITY_KEY, lockPriorityMode } from './machine.mjs';

export const REPAIR_KEY = /^base-[A-Za-z0-9._-]+$/;

// 'repair' for a base sync or red-main repair's key, else 'standing'.
export const callerClass = (env = process.env) => (REPAIR_KEY.test(String(env.DESK_EXIT_KEY ?? '')) ? 'repair' : 'standing');

// The lever's mode on this machine: off, log or on. `machineValue` is desk-env's.
export function priorityMode(machineValue) {
  try { return lockPriorityMode(machineValue(LOCK_PRIORITY_KEY)); } catch { return 'off'; }
}

// Whether this caller's wait is never given up: a repair, with the lever on.
export const waitsForever = (machineValue, env = process.env) => callerClass(env) === 'repair' && priorityMode(machineValue) === 'on';
