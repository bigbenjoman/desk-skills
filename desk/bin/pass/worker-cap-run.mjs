// The worker cap's reading and write at the end of a pass's slot count (worker-cap.mjs nextCap): a change
// is set in the machine profile's autopilot-concurrency, logged beside it and reported, then the state is
// kept. What it decides is nextCap's; this is only the reads and the write.
import { prStatusOf } from '../batch-state.mjs';
import { runningIn } from '../borrow.mjs';
import { writeTextAtomic } from '../dir-lock.mjs';
import {
  overrideWhy,
  setSizingRows,
  withProfileLock,
} from '../machine.mjs';
import {
  capValue,
  changeLine,
  lockShareOf,
  logChange,
  nextCap,
  readMeminfo,
  readState,
  usageOf,
  workerCapRows,
  writeState,
} from '../worker-cap.mjs';
import { readFileSync } from 'node:fs';

// Worker cap: adjust from data. With the machine profile's worker-cap-adjust row on, this pass takes a
// reading of the computer and may raise or lower the cap in the profile's autopilot-concurrency by one;
// the new cap binds from the next pass, as this one has counted its slots. Running workers are never
// stopped. Off (unset), nothing is read or written. AUTOPILOT_WORKER_CAP=off skips it, as every test
// suite but the one that tests it sets.
//   machineCap   the machine's worker cap, or null
//   others       every other queue read this pass (borrow.mjs otherQueues), own this batch's
//   running      this batch's local workers, its base conflict fix and the repo's audits
//   ready        the ready local tickets; availGB available memory where /proc/meminfo has none, and
//                swapGb swap in use there (host-pressure.mjs), or null
//   lockQueue    suite-wait.mjs lockGate's reading; seven the login's 7-day usage; personUse whether the
//                person is using the computer
// -> the footer's line naming what held a raise at this reading, or null
export function adjustCap({ E, sayWait, PASS_AT, dry, report }, { machineCap, others, own, running, ready, availGB, swapGb, lockQueue, seven, personUse, repo }) {
  if (process.env.AUTOPILOT_WORKER_CAP === 'off' || machineCap == null || dry) return null;
  const lim = E.concurrencyLimits(E.machineValue('autopilot-concurrency'));
  const rows = workerCapRows((k) => E.machineValue(k), { cap: lim.cap, def: lim.def });
  for (const p of rows.problems) sayWait('rerun', `worker cap: ${p} (machine profile)`);
  if (!rows.on) return null;
  const profilePath = E.machineProfilePath();
  const mem = readMeminfo() ?? { availGb: Math.round(availGB * 10) / 10, swapGb };
  const queues = others.map((o) => o.q).filter(Boolean);
  const openPrs = [own, ...queues].reduce((n, q) => n + Object.values(q.tickets ?? {}).filter((t) => prStatusOf(t)?.state === 'OPEN').length, 0);
  // The cap is the machine's, so busy counts every repo's local workers this pass can read, not only
  // this batch's.
  const elsewhere = others.filter((o) => o.q).reduce((n, o) => n + runningIn(o.q, o.unstarted), 0);
  const reading = {
    busy: running + elsewhere, ready, availGb: mem.availGb, swapGb: mem.swapGb, lockShare: lockShareOf(lockQueue),
    usage: usageOf(seven, Date.parse(PASS_AT)), openPrs, personUse,
  };
  const prev = readState(profilePath);
  const { state, change } = nextCap(prev, reading, rows, lim.cap, PASS_AT, lim.def);
  return applyCap({ profilePath, prev, state, change, passAt: PASS_AT, repo, report });
}

// Writes nextCap's { state, change } for the reading taken from `prev` (the state as this pass read it),
// at `passAt` from repo `repo`, pushing the change's line to report.recovered. Returns the footer's line
// naming what held a raise at this reading (state.held), or null. Another pass that changed the cap
// since `prev` was read wins: its change stands, nothing is written and null is returned. A write that
// fails is reported and returns null.
export function applyCap({ profilePath, prev, state, change, passAt, repo, report }) {
  try {
    // The profile's lock covers the check against `prev` as well as the write, so of two passes
    // only one changes the cap, and a desk-env write in between keeps its rows.
    return withProfileLock(profilePath, () => {
      if (change && JSON.stringify(readState(profilePath)?.last ?? null) !== JSON.stringify(prev?.last ?? null)) return null;
      if (change) {
        const why = overrideWhy(`worker-cap-adjust ${change.to > change.from ? 'raised' : 'lowered'} it ${change.from} → ${change.to} at ${passAt.slice(0, 16)}Z: ${change.why}`);
        writeTextAtomic(profilePath, setSizingRows(readFileSync(profilePath, 'utf8'), [{ key: 'autopilot-concurrency', value: capValue(state.def, change.to), why }]));
        logChange(profilePath, change, { repo: repo ?? null });
        report.recovered.push(changeLine(change));
      }
      writeState(profilePath, state);
      return state.held ? `worker cap: ${state.held}` : null;
    });
  } catch (e) {
    report.recovered.push(`worker cap: not adjusted this pass (${String(e?.message ?? e).split('\n')[0]})`);
    return null;
  }
}
