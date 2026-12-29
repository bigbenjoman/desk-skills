// Each test, tsc or light run with-lock.sh takes a slot for, as a record of its own with a deadline, so
// the pass knows from the wrapper itself which runs wait for the lock and which run, for every worker.
//
//   <lease dir>/test-runs/open/<wrapper pid>.json     a run that waits or runs
//   <lease dir>/test-runs/closed/<id>.json            a run that ended: exited, gave up, or orphaned
//
// A record: { id, ticket (the worker's DESK_EXIT_KEY, or null), worktree, cls (test, tsc, lint or
// light), pool (the slots it waits for or holds: leases.mjs SLOTS of its class, or express for the light
// lock's express lane, job for a job token), cmd, pid (the process that holds it: the wrapper while it waits, the run's owner while it
// runs), start (that process's start time, admit-ledger.mjs startStamp, or null), state (queued,
// running or closed), queued_at, queue_deadline, started_at, run_deadline, closed_at, code, secs,
// outcome (exited, gave-up or orphaned), run (what a worker's run tests, test-skips.mjs runOf, or null),
// keeps_place (true on a gave-up one whose place in the queue is kept for its ticket's resume), goes_on
// (true on a gave-up one whose run went on to wait for another lock) }, times as ISO strings. Closing a worker's record logs it for the phase gates (test-skips.mjs logClosed).
//
// A run is queued as it starts to wait (slot-lease.mjs, for the lock files and for a lease), running
// once its command starts (locked-run.mjs run, which with-lock.sh always runs a test, tsc or light
// command under), and closed with its exit status and duration when the command exits. A run granted
// at once is never queued. The pass closes a record whose process has gone as orphaned (pass/deadlines.mjs).
//
// Deadlines: a queued run's is twice the test lock wait p90 of the last QUEUE_WINDOW_MS, from the gate
// report (gate-report.mjs) where this release has it and the window has enough waits to judge, never
// under QUEUE_FLOOR_MS; otherwise QUEUE_DEFAULT_MS. A running run's is the repo's config §4 "Test run
// deadline (minutes)", else RUN_DEFAULT_MS. Nothing here ever stops a run: the deadlines are read.
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cutText } from './cut-text.mjs';
import { alive, writeJsonAtomic } from './dir-lock.mjs';
import { SLOTS, leaseDir, logText } from './leases.mjs';
import { logClosed, runOf } from './test-skips.mjs';

const MIN = 60_000;
export const QUEUE_DEFAULT_MS = 120 * MIN;
export const QUEUE_FLOOR_MS = 30 * MIN;
export const QUEUE_WINDOW_MS = 7 * 24 * 60 * MIN;
export const RUN_DEFAULT_MS = 45 * MIN;
// Closed records are kept this long, and an open one whose process has gone this long after its last
// write is closed as orphaned by any writer, so records no pass reads do not pile up.
export const KEEP_MS = 7 * 24 * 60 * MIN;
const STALE_OPEN_MS = 24 * 60 * MIN;
// The lock classes a record is kept for: the test lock's (test, tsc and a lint under tsc) and the light lock's.
export const RECORDED = Object.freeze(['test', 'tsc', 'lint', 'light']);

export const runsDir = (dir = leaseDir()) => join(dir, 'test-runs');
const openDir = (dir) => join(runsDir(dir), 'open');
const closedDir = (dir) => join(runsDir(dir), 'closed');
const openFile = (pid, dir) => join(openDir(dir), `${pid}.json`);
const iso = (ms) => new Date(ms).toISOString();
const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return null; } };
const write = (f, rec) => { mkdirSync(dirname(f), { recursive: true }); writeJsonAtomic(f, rec); return rec; };

// ---- deadlines -----------------------------------------------------------------------------------
// A queued run's deadline in ms: twice the gate report's test lock wait p90 over the window ending at
// `now`, at least QUEUE_FLOOR_MS, where gate-report.mjs is installed and has enough waits to judge;
// else QUEUE_DEFAULT_MS. `report` is gate-report.mjs's exports, or null where it is not installed.
export function queueMs({ now = Date.now(), text = null, report = null } = {}) {
  try {
    if (!report?.waitsIn || !report?.waitStats || text == null) return QUEUE_DEFAULT_MS;
    const st = report.waitStats(report.waitsIn(text, []).filter((w) => w.at >= now - QUEUE_WINDOW_MS && w.at < now));
    return st.tooFew || !Number.isFinite(st.p90) ? QUEUE_DEFAULT_MS : Math.max(QUEUE_FLOOR_MS, Math.round(2 * st.p90 * 1000));
  } catch { return QUEUE_DEFAULT_MS; }
}
// gate-report.mjs's exports where this release has it, else null.
export const gateReport = () => import('./gate-report.mjs').catch(() => null);
// queueMs at `now`, reading the lease log and its rotated file, with `report` gate-report.mjs's exports
// (gateReport) or null.
export function queueMsNow(report, now = Date.now(), dir = leaseDir()) {
  if (!report) return QUEUE_DEFAULT_MS;
  return queueMs({ now, text: logText(dir), report });
}
// A running run's deadline in ms: config §4 "Test run deadline (minutes)" of the repo `configValue`
// reads (desk-env's, run in the command's directory), else RUN_DEFAULT_MS.
export function runMs(configValue = null) {
  try {
    const v = String(configValue?.('test-run-deadline') ?? '').trim().replace(/^`|`$/g, '');
    return /^[1-9]\d*$/.test(v) ? Number(v) * MIN : RUN_DEFAULT_MS;
  } catch { return RUN_DEFAULT_MS; }
}

// ---- writes ----------------------------------------------------------------------------------------
// Closes `rec` with `fields` and moves it to the closed folder. -> the closed record.
function closeRec(rec, fields, dir, now) {
  const done = { ...rec, ...fields, state: 'closed', closed_at: iso(now) };
  write(join(closedDir(dir), `${rec.id}.json`), done);
  try { unlinkSync(openFile(rec.wrapper, dir)); } catch { /* already gone */ }
  logClosed(done, { now, dir });
  return done;
}
// The open record for wrapper `pid`, or null. One left by an earlier process given the same pid (its
// start time differs from `start`) is closed as orphaned first.
function openOf(pid, start, dir, now) {
  const rec = readJson(openFile(pid, dir));
  if (!rec) return null;
  if (rec.wrapper_start && start && rec.wrapper_start !== start) { closeRec(rec, { outcome: 'orphaned' }, dir, now); return null; }
  return rec;
}

// Records wrapper `pid`'s run of `cls` as queued, with its queue deadline `ms` from `now`: { ticket,
// worktree, cmd, run, start (the wrapper's start time) }. A run already queued keeps its record. -> the record.
export function queued({ pid, cls, pool = null, ticket = null, worktree = null, cmd = '', run = null, start = null, ms = QUEUE_DEFAULT_MS, now = Date.now(), dir = leaseDir() }) {
  const was = openOf(pid, start, dir, now);
  if (was) return was;
  return write(openFile(pid, dir), {
    id: `${pid}-${now}`, ticket, worktree, cls, pool: pool ?? SLOTS[cls] ?? null, cmd: cutText(String(cmd), 160), run, wrapper: pid, wrapper_start: start, pid, start,
    state: 'queued', queued_at: iso(now), queue_deadline: iso(now + ms),
  });
}

// A wrapper's wait, as the lock clients record it (slot-lease.mjs for a slot, job-token.mjs for a job
// token): wrapper `pid`'s `cls` run of `cmd` in `worktree` (or what it returns, asked only where the
// run's own git read did not say) queued for the worker DESK_EXIT_KEY names,
// with its queue deadline from `report` (gateReport) and the wrapper's start time from `startsOf` (a Map
// pid -> start); and closed as gave-up `secs` in. A record that cannot be written never holds the run up.
export function queueWait({ cls, pool = null, pid, cmd = '', worktree = null, report = null, startsOf = null }) {
  if (!RECORDED.includes(cls)) return;
  try {
    let start = null;
    try { start = startsOf?.([pid]).get(pid) ?? null; } catch { /* unread */ }
    const ticket = process.env.DESK_EXIT_KEY || null;
    // The whole command here: the record cuts `cmd` short.
    const run = ticket ? runOf(cmd) : null;
    queued({ pid, cls, pool, ticket, worktree: typeof worktree === 'function' ? run?.worktree ?? worktree() : worktree, cmd, run, start, ms: queueMsNow(report) });
  } catch { /* the record is a measurement */ }
}
// `keepsPlace` for a run whose place in the queue is kept for its ticket's resume, so it did not go without.
// `goesOn` for a wait that ended with no grant while its run goes on to another lock, with a record of its own.
export function gaveUp({ cls, pid, secs, keepsPlace = false, goesOn = false }) {
  if (!RECORDED.includes(cls)) return;
  try { closed({ wrapper: pid, outcome: 'gave-up', secs, keepsPlace, goesOn }); } catch { /* the record is a measurement */ }
}

// Records wrapper `wrapper`'s run as running, owned by `pid` (whose start time is `start`), with its
// running deadline `ms` from `now`. A run never queued gets its record here. -> the record.
export function running({ wrapper, pid, start = null, cls, pool = null, ticket = null, worktree = null, cmd = '', ms = RUN_DEFAULT_MS, now = Date.now(), dir = leaseDir() }) {
  const was = openOf(wrapper, pid === wrapper ? start : null, dir, now);
  return write(openFile(wrapper, dir), {
    ...(was ?? { id: `${wrapper}-${now}`, wrapper, wrapper_start: pid === wrapper ? start : null, queued_at: null, queue_deadline: null }),
    ticket: was?.ticket ?? ticket, worktree: was?.worktree ?? worktree, cls: was?.cls ?? cls, pool: pool ?? was?.pool ?? SLOTS[was?.cls ?? cls] ?? null, cmd: cutText(String(was?.cmd ?? cmd), 160),
    run: was?.run ?? null, pid, start, state: 'running', started_at: iso(now), run_deadline: iso(now + ms),
  });
}

// Closes wrapper `wrapper`'s run: `outcome` exited (with its exit `code`) or gave-up, `secs` how long its
// command ran (or waited, for a gave-up). `run`, read as the command started, replaces the queued one:
// the commit may have moved while it waited. Records past KEEP_MS are pruned as it goes. -> the closed
// record, or null where there is none.
export function closed({ wrapper, code = null, secs = null, outcome = 'exited', run = null, keepsPlace = false, goesOn = false, now = Date.now(), dir = leaseDir() }) {
  const rec = readJson(openFile(wrapper, dir));
  const done = rec ? closeRec(rec, { code, secs, outcome, ...(run ? { run } : {}), ...(keepsPlace ? { keeps_place: true } : {}), ...(goesOn ? { goes_on: true } : {}) }, dir, now) : null;
  prune({ now, dir });
  return done;
}

// Closes `rec`, open with its process gone, as orphaned. -> the closed record, or null where it is not
// open any more (its own process closed it meanwhile).
export function orphaned(rec, { now = Date.now(), dir = leaseDir() } = {}) {
  const cur = readJson(openFile(rec.wrapper, dir));
  if (!cur || cur.id !== rec.id || cur.state !== rec.state) return null;
  return closeRec(cur, { outcome: 'orphaned' }, dir, now);
}

// ---- reads -----------------------------------------------------------------------------------------
// Every open record, each with `alive`: whether its process still runs (its pid alive and, where both
// are known, the same start time; `startsOf(pids)` is a Map pid -> start, or null to skip that check).
export function openRuns({ dir = leaseDir(), isAlive = null, startsOf = null } = {}) {
  let names = [];
  try { names = readdirSync(openDir(dir)).filter((n) => /^\d+\.json$/.test(n)); } catch { return []; }
  const recs = names.map((n) => readJson(join(openDir(dir), n))).filter((r) => r && r.id && Number.isInteger(r.pid));
  let starts = null;
  try { starts = startsOf ? startsOf(recs.filter((r) => r.start).map((r) => r.pid)) : null; } catch { /* unread: by pid alone */ }
  const live = isAlive ?? alive;
  return recs.map((r) => ({ ...r, alive: live(r.pid) && (!r.start || !starts || !starts.has(r.pid) || starts.get(r.pid) === r.start) }));
}

// Every closed record whose file was written at or after `since` (ms), as written. Its closed_at says
// when it ended: the pass reads them to end a run pause at its runs' close (pass/deadlines.mjs runPause).
export function closedRuns({ dir = leaseDir(), since = 0 } = {}) {
  let names = [];
  try { names = readdirSync(closedDir(dir)).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const f = join(closedDir(dir), n);
    try { if (statSync(f).mtimeMs < since) continue; } catch { continue; }
    const r = readJson(f);
    if (r && r.id && r.closed_at) out.push(r);
  }
  return out;
}

// Drops closed records past KEEP_MS and closes, as orphaned, open ones whose process has gone and which
// nothing has written for STALE_OPEN_MS (a run no pass reads). Never throws.
export function prune({ now = Date.now(), dir = leaseDir(), isAlive = null } = {}) {
  try {
    for (const n of readdirSync(closedDir(dir))) {
      const f = join(closedDir(dir), n);
      try { if (now - statSync(f).mtimeMs > KEEP_MS) unlinkSync(f); } catch { /* gone meanwhile */ }
    }
  } catch { /* none closed */ }
  try {
    for (const r of openRuns({ dir, isAlive })) {
      if (r.alive) continue;
      try { if (now - statSync(openFile(r.wrapper, dir)).mtimeMs > STALE_OPEN_MS) orphaned(r, { now, dir }); } catch { /* gone meanwhile */ }
    }
  } catch { /* none open */ }
}
