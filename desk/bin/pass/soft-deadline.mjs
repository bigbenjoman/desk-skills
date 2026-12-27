// The pass's soft deadline. The supervisor kills a pass at its hard limit (supervisor.mjs
// PASS_TIMEOUT_MS), and a killed pass prints no verdict, so every section after the one it was killed in
// is lost: the fix tries, the base gate, the deadlines. The supervisor gives the pass that limit in
// DESK_PASS_LIMIT_MS, and past SOFT_SHARE of it the pass starts no new work that can wait: each such
// section asks `defer(what)` before it starts, which says `deferred: past soft deadline` once for it and
// leaves the work to the next pass. A pass run by hand has no limit, so nothing is deferred.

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
  // Keeps `what` as deferred, saying `line` the first time.
  const put = (what, line = deferredLine(what)) => {
    if (deferred.includes(what)) return;
    deferred.push(what);
    say(line);
  };
  return {
    deadline,
    deferred,
    defer(what, need = 0) {
      const left = deadline == null ? Infinity : deadline - now();
      if (left > 0 && left >= need) return false;
      put(what);
      return true;
    },
    put,
  };
}

// ---- the starts
// The hard limit has to hold one more start and every step after the starts, or the pass is killed in
// them. How long each takes is read from the last passes (pass-metrics.mjs recentTimes) and, for a start,
// from this pass's own so far.
const STARTS = 'starting workers: the tickets not yet started stay queued';
const longest = (xs) => Math.max(0, ...xs);
const middle = (xs) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] ?? 0;
const span = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

// The later steps of a batch with no pass to go by: as long as the slowest measured in a busy one.
export const UNTIMED_LATER_MS = 8 * 60 * 1000;

// What one more start and the later steps need: { start, later } in ms, the longest each took. A pass
// that has started nothing goes by the middle of the recent passes instead, so a few slow ones never keep
// every pass after them from starting anything.
export function startNeed({ starts = [], later = [] } = {}, own = [], begun = own.length) {
  const of = begun ? longest : middle;
  return { start: Math.max(of(starts), longest(own)), later: later.length ? of(later) : UNTIMED_LATER_MS };
}

// Whether the spawn loop starts no more, said and kept by `gate` (softGate) with how many tickets
// `waiting()` for the next pass: past the soft deadline, or once the time left before `hard`, the hard
// limit (epoch ms, null for none), would not cover startNeed(times, own, begun). `begun` is how many
// starts this pass has begun, and `own` the ms of those that have ended.  -> false, or why: 'past', 'short'
export function startsDeferred(gate, { hard, times, own = [], begun = own.length, waiting, now = Date.now }) {
  const left = hard == null ? Infinity : hard - now();
  const { start, later } = startNeed(times, own, begun);
  const past = gate.deadline != null && now() >= gate.deadline;
  if (!past && left >= start + later) return false;
  const n = waiting(), wait = `${n} ticket${n === 1 ? ' waits' : 's wait'} for the next pass`;
  gate.put(STARTS, past ? `deferred: past soft deadline — starting workers; ${wait}`
    : `deferred: too little time left — starting workers: one more start (${span(start)}) and the later steps (${span(later)}), by recent passes, need more than the ${span(left)} left; ${wait}`);
  return past ? 'past' : 'short';
}
