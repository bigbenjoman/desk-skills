// What the pass reads of the computer it runs on before it counts local slots: whether the person is
// using it (person-use.mjs), with the batch's record of that, its processors' load against the machine
// profile's limit (machine-load.mjs), the room its memory, swap and disk leave (host-pressure.mjs), and
// whether it may start work on a shared account (pool-owner.mjs). Each takes the pass context
// (pass/ctx.mjs) first.
import {
  DEFAULT_DISK_FLOOR_GB,
  diskFloor,
} from '../health.mjs';
import {
  hostReserve,
  pressureNow,
} from '../host-pressure.mjs';
import {
  loadReading,
  loadUnknownLine,
} from '../machine-load.mjs';
import { SHARED_ACCOUNTS_KEY } from '../machine.mjs';
import {
  baselineFormulaLine,
  modeHolds,
  nextMode,
  othersHold,
  personUseRows,
  readIdle,
  readProcs,
  useCap,
} from '../person-use.mjs';
import { poolHold } from '../pool-owner.mjs';

// The person is using this computer (person-use.mjs): while the keyboard or mouse has had input within
// person-idle-min, or, where no idle time can be read, while processes that are not desk's hold more
// than the machine profile's baseline by its threshold, the local cap drops to person-use-floor and
// cloud-able tickets go only to the cloud; running workers are left running. Read only where the machine
// profile's person-use row is `on` (unset is off: a machine opts in), and never with
// AUTOPILOT_PERSON_USE=off (every test suite but the one that tests it). Off, the batch keeps no
// person_use record and the pass says nothing of it. A reading that cannot be taken keeps the mode the
// last pass left. Held past person-use-max-h, the mode is recorded as on and lifted: the cap returns, and
// needs-you names the hold, until the mode goes off. `on` is the floor held; `inUse` the person still
// using the computer, lifted or not, which keeps worker-cap-adjust from raising the cap.
// `workerCap` is the machine's worker cap, else the repo's, and `marks` the paths that mark a process as desk's.
export function personNow(ctx, { workerCap, marks }) {
  const person = readPerson(ctx, { workerCap, marks });
  recordPerson(ctx, person);
  return person;
}

function readPerson({ E, fresh, dry, q, sayWait, PASS_AT }, { workerCap, marks }) {
  const prev = fresh.person_use ?? null;
  if (process.env.AUTOPILOT_PERSON_USE === 'off' || E.machineProfile() == null) return { on: false, rows: null, prev, next: null };
  const rows = personUseRows((k) => E.machineValue(k));
  for (const p of rows.problems) sayWait('rerun', `person in use: ${p} (machine profile)`);
  if (!rows.on) return { on: false, rows, prev, next: null };
  // A baseline still the formula is said once a batch, when it is first seen.
  const formula = baselineFormulaLine((k) => E.machineValue(k));
  if (formula && !fresh.person_baseline_told) {
    sayWait('rerun', formula);
    if (!dry) q('set-batch', `person_baseline_told=${PASS_AT}`);
  }
  const idle = readIdle(process.env, { wsl: (() => { try { return E.isWSL(); } catch { return false; } })() });
  // Read whether or not idle time decides the mode: the local cap is sized from it (useCap).
  const procs = readProcs();
  const held = procs ? othersHold(procs, { marks: marks.filter(Boolean), self: process.pid }) : null;
  const next = nextMode(prev, held, rows, PASS_AT, idle?.s ?? null);
  const { floor, inUse } = modeHolds(next);
  const num = (k) => { const v = E.machineValue(k); return v == null || String(v).trim() === '' ? NaN : Number(v); };
  const cap = floor ? useCap(rows, { workerCap, memGb: num('memory-gb'), cores: num('cpu-cores'), held }) : null;
  return { on: floor, inUse, rows, prev, next, cap };
}

function recordPerson({ dry, q, report }, person) {
  const { on, since, calm_since, gb, cpu, lifted, why } = person.next ?? { on: false, since: null, calm_since: null, gb: null, cpu: null, lifted: false };
  // desk-q says the mode from this record, the floor with it; needs-you the hold, from a lifted one.
  const was = person.prev;
  // A lift kept for the episode keeps the max it passed.
  const maxH = was?.lifted && was.since === since ? (was.max_h ?? person.rows?.maxH) : person.rows?.maxH;
  const fit = person.cap?.fit ?? null;
  const stored = person.next ? { on, since, calm_since, gb, cpu, floor: person.rows.floor, fit, ...(lifted ? { lifted, why, max_h: maxH } : {}) } : null;
  // A fit that drops is written at once; one that rises by a single worker is not, so a reading at a
  // boundary does not rewrite the record every pass.
  const fitMoved = Number.isInteger(was?.fit) && Number.isInteger(fit) ? fit < was.fit || fit >= was.fit + 2 : (was?.fit ?? null) !== fit;
  // Written when the mode, when it went calm, its lift, its floor or what fits beside the person changes:
  // not every pass's reading.
  const changed = (was?.on ?? false) !== on || (was?.calm_since ?? null) !== (stored?.calm_since ?? null) || (was != null && stored == null)
    || (was?.lifted ?? false) !== (lifted ?? false) || (on && ((was?.floor ?? null) !== stored.floor || fitMoved));
  if (!dry && changed) q('set-batch', `person_use=${stored ? JSON.stringify(stored) : 'null'}`);
  // While on, the mode's line is said with the workers holding the floor (pass.mjs PERSON_ROOM).
  if (!on && was?.on && person.next) report.recovered.push(`person in use: off, ${person.next.why}; the local cap is back`);
  else if (lifted && !was?.lifted) report.recovered.push(`person in use: on since ${since}, past person-use-max-h ${person.rows.maxH}, so the local cap is back; /desk-needs-you says why`);
}

// Whether the machine profile sets host-reserve-gb, so new local workers are held to the room measured on
// the computer (host-pressure.mjs) and the pass counts every worker on it. A row that does not read is
// said, and reads as unset.
export function reserveSet({ E, sayWait }) {
  if (E.machineProfile() == null) return false;
  const { gb, problem } = hostReserve((k) => E.machineValue(k));
  if (problem) sayWait('rerun', `host pressure: ${problem} (machine profile)`);
  return gb != null;
}

// The room measured on the computer (host-pressure.mjs pressureNow) with `running` local workers on it
// and the machine's worker `cap` (null: none), or null where it is not limited. A room of none is said.
export function pressureRead({ E, sayWait, PASS_AT, dry }, { running, cap }) {
  const p = pressureNow({ get: (k) => E.machineValue(k), running, cap: cap ?? Infinity, diskFloorGb: diskFloor().gb ?? DEFAULT_DISK_FLOOR_GB, now: Date.parse(PASS_AT), dry });
  if (p && p.room <= 0) sayWait('slot', p.line);
  return p;
}

// Why this computer may start nothing on the account `sub` spends (pool-owner.mjs), or null. With
// host-reserve-gb set, a shared account with no owner named holds as well.
export function poolNow({ E, PASS_AT }, sub) {
  if (E.machineProfile() == null) return null;
  const needOwner = hostReserve((k) => E.machineValue(k)).gb != null;
  return poolHold(E.machineValue(SHARED_ACCOUNTS_KEY), sub, { now: Date.parse(PASS_AT), needOwner });
}

// The computer's load against the machine profile's load-limit-per-core (machine-load.mjs loadReading):
// held, no local worker of any kind starts while one runs here (decideSlots takes it into the machine's
// room), and cloud starts and running workers carry on. Off with the row unset, unknown with no sample to
// go by, which is said, as a row that does not read is.
export function loadNow({ E, sayWait, PASS_AT }) {
  if (E.machineProfile() == null) return { state: 'off', problem: null };
  const load = loadReading({ get: (k) => E.machineValue(k), now: Date.parse(PASS_AT) });
  if (load.problem) sayWait('rerun', `load limit: ${load.problem} (machine profile)`);
  if (load.state === 'unknown') sayWait('rerun', loadUnknownLine(load));
  return load;
}
