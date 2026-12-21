// The pass's soft deadline. The supervisor kills a pass at its hard limit (supervisor.mjs
// PASS_TIMEOUT_MS), and a killed pass prints no verdict and writes no passes.jsonl line, so every
// section after the one it was killed in is lost: the fix tries, the base gate, the deadlines. The
// supervisor gives the pass that limit in DESK_PASS_LIMIT_MS, and past SOFT_SHARE of it the pass starts
// no new work that can wait: each such section asks `defer(what)` before it starts, which says
// `deferred: past soft deadline` once for it and leaves the work to the next pass. A pass run by hand
// has no limit, so nothing is deferred.

// The environment variable the supervisor names the pass's hard limit in, in milliseconds.
export const PASS_LIMIT_ENV = 'DESK_PASS_LIMIT_MS';
// The share of the hard limit after which nothing that can wait is started.
export const SOFT_SHARE = 0.8;

// The soft deadline (epoch ms) of a pass started at `startedAt` under hard limit `raw` (ms, as the
// environment gives it), or null where no usable limit is given.
export function softDeadline(raw, startedAt, share = SOFT_SHARE) {
  const limit = Number(raw);
  if (raw == null || raw === '' || !Number.isFinite(limit) || limit <= 0 || !Number.isFinite(startedAt)) return null;
  return startedAt + Math.floor(limit * share);
}

// The report line for `what` deferred.
export const deferredLine = (what) => `deferred: past soft deadline — ${what}; the next pass does it`;

// The pass's gate: `defer(what)` is false before the deadline (or with none); past it, it is true, and
// the first time for each `what` it says the line (`say`) and keeps `what` in `deferred`, which the
// pass's metrics line records. Work that needs `need` ms to be worth starting is deferred too once
// less than that is left before the deadline.
export function softGate({ deadline, now = Date.now, say = () => {} }) {
  const deferred = [];
  return {
    deadline,
    deferred,
    defer(what, need = 0) {
      const left = deadline == null ? Infinity : deadline - now();
      if (left > 0 && left >= need) return false;
      if (!deferred.includes(what)) {
        deferred.push(what);
        say(deferredLine(what));
      }
      return true;
    },
  };
}
