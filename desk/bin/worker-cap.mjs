// Worker cap: adjust from data. With the machine profile's `worker-cap-adjust` row on, each pass takes a
// reading of this computer and raises the local worker cap (the cap in the profile's
// autopilot-concurrency) by one once it has sat at the cap for a set time with room to spare, or lowers
// it by one when available memory runs short or swap fills. Running workers are never stopped: a lower
// cap only keeps new ones from starting. Each change is rewritten into the profile's
// autopilot-concurrency row (as an override, so `desk-env machine write` keeps it), appended to
// worker-cap.log beside the profile with its figures, and shown in desk-q.
//
// A raise needs every one of these, at every reading, for `worker-cap-raise-min` minutes on end:
//   - the local workers on this computer (every repo's) fill the cap, and a ready local ticket waits;
//   - available memory, Linux MemAvailable in this guest (on WSL never the Windows host's free memory,
//     which its page cache keeps low by design), at or over `worker-cap-raise-gb`;
//   - the lock queues' waiting runs under `worker-cap-lock-share` of their hold points;
//   - the login's 7-day usage at or under the even pace for the time left before its reset (desk-q's f,
//     using a login fully, lifts pacing, not the cap);
//   - the open PRs of every queue on this computer at or under `worker-cap-open-prs`;
//   - the person not using this computer (person-use.mjs), which caps it regardless.
// A reading that cannot be taken counts against a raise. Swap use is not one of them: on WSL swapped-out
// pages stay swapped after the pressure has gone, so swap left over `worker-cap-swap-gb` holds no raise.
// A lower comes after `worker-cap-lower-readings` readings in a row under `worker-cap-lower-gb`, or at
// once with swap use over `worker-cap-swap-gb` and grown since the last reading (or with no last reading
// of it). The cap never goes under `worker-cap-floor` or over `worker-cap-ceiling`. While the cap's
// workers are busy and a ready ticket waits, the state's `held` names what holds the raise.
//
// The rows (machine profile Sizing, set with `desk-env machine set`; machine.mjs checks each):
//   worker-cap-adjust          on | off                          off when unset: a machine opts in
//   worker-cap-floor           the lowest cap                     the autopilot-concurrency default
//   worker-cap-ceiling         the highest cap                    floor((memory-gb - person-baseline-gb) / 3 GB per worker), at least the cap
//   worker-cap-raise-min       minutes at the cap before a raise  120
//   worker-cap-raise-gb        GB available held for a raise      3, one worker's heavy stage
//   worker-cap-lower-gb        GB available under which it lowers 2/3 of worker-cap-raise-gb
//   worker-cap-lower-readings  readings under it before a lower   2
//   worker-cap-swap-gb         swap used over which it lowers     10% of memory-gb, at least 1
//   worker-cap-lock-share      lock waits / hold point under      0.5
//   worker-cap-open-prs        open PRs at or under               2 x the cap
import { writeTextAtomic } from './dir-lock.mjs';
import {
  RULES,
  parseMeminfo,
} from './machine.mjs';
import { personUseRows } from './person-use.mjs';
import { paceAt } from './usage-pace.mjs';
import {
  appendFileSync,
  readFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';

const GiB = 1024 ** 3;
const num = (v) => (v == null || String(v).trim() === '' ? NaN : Number(String(v).trim()));
const round1 = (n) => Math.round(n * 10) / 10;
// Readings further apart than this (no pass ran between them) restart the time at the cap.
export const GAP_MS = 30 * 60_000;

// The rows through `get(key)` (a profile value or null), with the cap's current `cap` and `def`
// (autopilot-concurrency), each with its default where unset. A row set but unreadable reads as its
// default and is a problem naming it; a floor over the ceiling is a problem that reads as off. While
// `worker-cap-adjust` is off only that row's problem is reported, since nothing acts on the rest.
// -> { on, floor, ceiling, raiseMin, raiseGb, lowerGb, lowerReadings, swapGb, lockShare, openPrs, problems }
export function workerCapRows(get, { cap, def = cap } = {}) {
  const raw = get('worker-cap-adjust');
  const mode = raw == null ? 'off' : String(raw).trim();
  const modeProblems = ['on', 'off', ''].includes(mode) ? [] : [`\`worker-cap-adjust\` is "${mode}": want on or off; read as off`];
  const problems = [];
  const memGb = num(get('memory-gb'));
  const baseGb = personUseRows(get).baselineGb;
  const whole = (n) => Number.isInteger(n) && n >= 1;
  const rows = {};
  const read = (k, dflt, ok, want) => {
    const v = get(k);
    if (v == null || String(v).trim() === '') return (rows[k] = dflt);
    const n = num(v);
    if (Number.isFinite(n) && ok(n)) return (rows[k] = n);
    problems.push(`\`${k}\` is "${v}": want ${want}; read as ${dflt}`);
    return (rows[k] = dflt);
  };
  const fromMem = Number.isFinite(memGb) ? Math.floor((memGb - baseGb) / RULES.workerHeavyGB) : cap;
  const floor = read('worker-cap-floor', Math.max(1, Math.min(def, cap)), whole, 'a whole number of workers, 1 or more');
  const ceiling = read('worker-cap-ceiling', Math.max(cap, floor, fromMem), whole, 'a whole number of workers, 1 or more');
  const raiseGb = read('worker-cap-raise-gb', RULES.workerHeavyGB, (n) => n > 0, 'a number of GB over 0');
  const v = {
    floor, ceiling, raiseGb,
    raiseMin: read('worker-cap-raise-min', 120, (n) => n >= 0, 'a number of minutes'),
    lowerGb: read('worker-cap-lower-gb', round1(raiseGb * 2 / 3), (n) => n >= 0, 'a number of GB'),
    lowerReadings: read('worker-cap-lower-readings', 2, whole, 'a whole number of readings, 1 or more'),
    swapGb: read('worker-cap-swap-gb', Number.isFinite(memGb) ? Math.max(1, round1(memGb * 0.1)) : 2, (n) => n >= 0, 'a number of GB'),
    lockShare: read('worker-cap-lock-share', 0.5, (n) => n > 0 && n <= 1, 'a share over 0, at most 1'),
    openPrs: read('worker-cap-open-prs', 2 * cap, (n) => Number.isInteger(n) && n >= 0, 'a whole number of PRs'),
  };
  let on = mode === 'on';
  if (v.floor > v.ceiling) { problems.push(`\`worker-cap-floor\` ${v.floor} is over \`worker-cap-ceiling\` ${v.ceiling}; read as off`); on = false; }
  return { on, ...v, problems: mode === 'on' ? [...modeProblems, ...problems] : modeProblems };
}

// This guest's memory from /proc/meminfo's text: -> { availGb, swapGb } (swapGb null with no swap
// figures), or null where it holds no MemAvailable. Only MemAvailable is read for memory: never
// MemFree, which page cache keeps low, and on WSL never the Windows host's free memory.
export function readMemory(text) {
  const m = parseMeminfo(text);
  if (m.MemAvailable == null) return null;
  const swap = m.SwapTotal != null && m.SwapFree != null ? round1((m.SwapTotal - m.SwapFree) / GiB) : null;
  return { availGb: round1(m.MemAvailable / GiB), swapGb: swap };
}
// /proc/meminfo read now, or the file AUTOPILOT_WORKER_CAP_MEMINFO names (a fixture); null where none.
export function readMeminfo(env = process.env) {
  try { return readMemory(readFileSync(env.AUTOPILOT_WORKER_CAP_MEMINFO || '/proc/meminfo', 'utf8')); } catch { return null; }
}

// The lock queues' deepest waiting share: waiting runs over each read queue's hold point (suite-wait.mjs
// lockGate's `queues`), or null where none was read.
export function lockShareOf(gate) {
  const read = (gate?.queues ?? []).filter((q) => !q.unread && q.waiting != null && q.at > 0);
  return read.length ? Math.max(...read.map((q) => q.waiting / q.at)) : null;
}
// 7-day usage against the even pace for the time left before its reset: -> { used, pace } in percent,
// or null with no reading for the current window. `seven` is a reading's seven_day.
export function usageOf(seven, now) {
  if (!seven || !(seven.resetsAt * 1000 > now)) return null;
  return { used: round1(seven.utilization * 100), pace: round1(paceAt(seven.resetsAt, now)) };
}

// What keeps this reading from counting toward a raise, one line each ([] when nothing does).
// `r` is the reading: { busy, ready, availGb, lockShare, usage, openPrs, personUse }, `cap` the cap.
export function raiseBlockers(r, rows, cap) {
  const out = [];
  if (r.personUse) out.push('the person is using this computer');
  if (!(r.busy >= cap)) out.push(`${r.busy} of ${cap} local workers busy`);
  if (!(r.ready > 0)) out.push('no ready local ticket waits');
  if (r.availGb == null) out.push('no reading of available memory');
  else if (r.availGb < rows.raiseGb) out.push(`${r.availGb} GB available, under ${rows.raiseGb} GB`);
  if (r.lockShare == null) out.push('no reading of the lock queues');
  else if (r.lockShare >= rows.lockShare) out.push(`lock waits at ${round1(r.lockShare * 100)}% of the hold point, ${round1(rows.lockShare * 100)}% or over`);
  if (r.usage == null) out.push('no 7-day usage reading');
  else if (r.usage.used > r.usage.pace) out.push(`7-day usage ${r.usage.used}% over even pace ${r.usage.pace}%`);
  if (r.openPrs == null) out.push('no count of open PRs');
  else if (r.openPrs > rows.openPrs) out.push(`${r.openPrs} open PRs, over ${rows.openPrs}`);
  return out;
}

// The figures a change is logged and shown with.
export function figures(r, cap) {
  const f = [`${r.busy}/${cap} busy`, `${r.ready} ready`, `${r.availGb ?? '?'} GB available`];
  if (r.swapGb != null) f.push(`${r.swapGb} GB swap`);
  if (r.lockShare != null) f.push(`lock waits ${round1(r.lockShare * 100)}%`);
  if (r.usage) f.push(`7-day ${r.usage.used}% at pace ${r.usage.pace}%`);
  if (r.openPrs != null) f.push(`${r.openPrs} open PRs`);
  return f.join(', ');
}

// The state after this reading, and the change it makes. `prev` is the stored state
// ({ at_cap_since, seen_at, low, held, swap_gb, def, last } or null), `r` the reading (raiseBlockers, plus
// swapGb), `cap` the cap now, `def` the autopilot-concurrency default now, `now` an ISO string.
// The state keeps the default from before its first change (`def`) while the row is still the one it
// last wrote, so a lower under the default and the raises after it give the default back (capValue).
// A row edited by hand since (its cap or its default) gives its own default.
// -> { state, change: null | { at, from, to, why, figures }, why }
export function nextCap(prev, r, rows, cap, now, def = cap) {
  const t = Date.parse(now);
  const gap = prev?.seen_at && t - Date.parse(prev.seen_at) > GAP_MS;
  const last = prev?.last ?? null;
  const keptDef = prev?.def != null && last?.to === cap && def === Math.min(prev.def, cap) ? prev.def : def;
  // A reading with no swap figure keeps the last one, so swap that has not grown never reads as new.
  const state = (o) => ({ at_cap_since: null, low: 0, held: null, ...o, swap_gb: r.swapGb ?? prev?.swap_gb ?? null, def: keptDef, seen_at: now, last: o.last ?? last });
  const change = (to, why) => ({ at: now, from: cap, to, why, figures: figures(r, cap) });
  // Lowering first: memory running short outranks every reason to raise. Swap lowers only as it grows
  // over the limit: swap left in use after the pressure has gone, which lowering stops no worker to
  // free, lowers it once, not on every pass down to the floor.
  const swapOver = r.swapGb != null && r.swapGb > rows.swapGb && !(prev?.swap_gb != null && r.swapGb <= prev.swap_gb);
  const low = r.availGb == null ? (prev?.low ?? 0) : r.availGb < rows.lowerGb ? (prev?.low ?? 0) + 1 : 0;
  if (swapOver || low >= rows.lowerReadings) {
    const why = swapOver ? `${r.swapGb} GB of swap in use, over ${rows.swapGb} GB` : `${low} readings in a row under ${rows.lowerGb} GB available`;
    if (cap <= rows.floor) return { state: state({ low: 0 }), change: null, why: `${why}; held at the floor of ${rows.floor}` };
    const c = change(cap - 1, why);
    return { state: state({ low: 0, last: c }), change: c, why };
  }
  const blockers = raiseBlockers(r, rows, cap);
  // Held, rather than simply not due: the cap's workers are busy and a ready ticket waits for a slot.
  const held = r.busy >= cap && r.ready > 0 && blockers.length ? `raise held: ${blockers.join('; ')}` : null;
  if (blockers.length) return { state: state({ low, held }), change: null, why: blockers.join('; ') };
  if (cap >= rows.ceiling) return { state: state({ low }), change: null, why: `held at the ceiling of ${rows.ceiling}` };
  const since = !gap && prev?.at_cap_since ? prev.at_cap_since : now;
  const mins = (t - Date.parse(since)) / 60_000;
  if (mins < rows.raiseMin) return { state: state({ low, at_cap_since: since }), change: null, why: `at the cap with room since ${since}; a raise after ${rows.raiseMin} min of that` };
  const c = change(cap + 1, `at the cap with room for ${Math.round(mins)} min`);
  return { state: state({ low, last: c }), change: c, why: c.why };
}

// The `kind` slots (process or test) left of `cap` once each of `claims` has its own: those that still hold
// (run-claims.mjs), one whose run is in doubt included, as it may still be filling them.
export const claimRoom = (cap, claims, kind) => Math.max(0, cap - claims.reduce((n, c) => n + c.slots[kind], 0));

// What one job whose model runs on another computer reserves: its worker's place and memory where the
// worker runs, and its agent's place and context on the inference host. They are two reservations, each
// counted against its own computer and released on its own, so the cap above never counts a model's memory.
//   -> { worker, inference }, each { on, slots, memory_gb }
export const jobReservations = ({ worker, inference }) => ({
  worker: { on: worker.host, slots: 1, memory_gb: worker.memory_gb },
  inference: { on: inference.host, slots: 1, memory_gb: inference.memory_gb },
});
// Why reservation `want` does not fit in `pool` ({ on, slots, memory_gb }) beside those `held` there, or
// null. A figure nobody measured is `capacity_unknown`, never room.
export function reservationWhy(want, pool, held) {
  if (want.on !== pool.on) return 'wrong_host';
  if (![want.memory_gb, pool.slots, pool.memory_gb].every((n) => Number.isFinite(n) && n >= 0)) return 'capacity_unknown';
  const used = (k) => held.reduce((n, r) => n + r[k], 0);
  if (used('slots') + want.slots > pool.slots) return 'slots_full';
  return used('memory_gb') + want.memory_gb > pool.memory_gb ? 'memory_full' : null;
}

// The autopilot-concurrency value for a new cap: the default kept (nextCap's state.def), at most the cap.
export const capValue = (def, to) => `${Math.min(def, to)} / ${to}`;
// The line the pass and desk-q show for a change.
export const changeLine = (c) => `worker cap: ${c.to > c.from ? 'raised' : 'lowered'} ${c.from} → ${c.to}, ${c.why} (${c.figures})`;
// The line desk-q shows for a raise held at the last reading (nextCap's state.held), or null. The pass's
// own footer shows `worker cap: <held>` for the reading it has just taken.
export const heldLine = (s) => (s?.held ? `worker cap: ${s.held} · ${String(s.seen_at).slice(0, 16).replace('T', ' ')}` : null);
// desk-q's head lines from the state `s`: the last change with when it was made, then heldLine's.
export const headLines = (s) => [
  ...(s?.last ? [`${changeLine(s.last)} · ${String(s.last.at).slice(0, 16).replace('T', ' ')}`] : []),
  ...(heldLine(s) ? [heldLine(s)] : []),
];

// The state file and the change log, beside the machine profile.
export const statePath = (profilePath) => join(dirname(profilePath), 'worker-cap.json');
export const logPath = (profilePath) => join(dirname(profilePath), 'worker-cap.log');
export function readState(profilePath) {
  try { return JSON.parse(readFileSync(statePath(profilePath), 'utf8')); } catch { return null; }
}
export const writeState = (profilePath, state) => writeTextAtomic(statePath(profilePath), `${JSON.stringify(state)}\n`);
export const logChange = (profilePath, c, extra = {}) => appendFileSync(logPath(profilePath), `${JSON.stringify({ ...c, ...extra })}\n`);
