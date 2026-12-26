// with-lock.sh's lease client: the slot a test, tsc, browser or light run takes from the machine's
// lease broker (leases.mjs), behind the `slot` kind's lever (desk-env lease mode slot). A lint, which
// runs under `tsc`, is told apart and holds a `lint` slot.
//
//   node slot-lease.mjs mode                                  # off, shadow or on: the slot kind's mode
//   node slot-lease.mjs exit-mode <class>                     # off, or shadow|on <repo slug>:<ticket>: lock-exit-resume for this run
//   node slot-lease.mjs repair-lane <class>                   # off, shadow or on: lock-repair-lane for this run
//   node slot-lease.mjs take <class> --pid <owner> [--mode shadow|on] [--timeout <s>] [--waited <s>] [--express <dir>] [--would-lane] [--resumable <repo slug>:<ticket>] [--would-queue <repo slug>:<ticket>] [--why <file>] -- <command...>
//   node slot-lease.mjs note <queued|grant|gave-up|would-queue|would-lane> <class> --pid <wrapper pid> --waited <s> [--lane express|repair] [--resumable <repo slug>:<ticket>] [--fallback <why>] [--leases-unread <why>]
//   node slot-lease.mjs room <class> --pid <wrapper pid>      # exit 0 when the class's pool has a slot no lease or lock file holds
//   node slot-lease.mjs holders [--light]                     # who holds the test (or light) lock, one line
//   node slot-lease.mjs in-slot <pid>                         # exit 0 when <pid> runs inside a test or light slot
//
// `take` names the lease's owner (the wrapper's own pid, which then execs into the command, or the
// command's pid where the wrapper runs it as a child), so the lease is held for as long as the command
// runs and lapses the moment it exits. In `on` it waits for the slot in the broker's queue for its
// pool, oldest first, saying once what it waits on, who holds it and its place in the queue, and gives
// up after --timeout seconds (exit 75), naming its place then; the same worktree asking again with the
// same command within leases.mjs REJOIN_S seconds takes that place back; a slot whose lock file a live
// run holds with no lease (a wrapper from before the broker) counts as held. In `shadow` it makes one try, which
// shadow always grants, logging a would-refuse when the pool was full; the wrapper has already taken
// its legacy lock and ignores how this ends; --waited is how long it waited for that lock, which the
// grant line records. With `--express`, a run waiting in `on` takes the lane at that lock directory
// where it is free (exit 10): the light lock's express lane, or for a test or tsc run the heavy pool's
// repair lane. `--would-lane` (test or tsc) is the repair lane in shadow: a would-lane line where the
// pool refuses a repair that `on` would have tried the lane for. With `--resumable` and the machine
// profile's lock-durable-requests on, its place in the queue is kept for that batch ticket's resume when
// the run exits or gives up (leases.mjs, the queue). `note` logs a run's wait on the lock
// files where no lease line carries it; `--lane express` or `--lane repair` names the lane on a grant line,
// and `--fallback` says why a run with the kind on waits there (`take` writes it to its --why file).
//
// `room` is asked by such a run before it takes a lock file and again once it holds one: exit 0 with room,
// 3 with the pool full, 4 where the held leases cannot be counted, saying why on stdout.
//
// `repair-lane` is the machine profile's lock-repair-lane row for this run: `off` unless a repair's
// test or tsc run (lock-priority.mjs callerClass).
//
// `exit-mode` is the machine profile's lock-exit-resume lever for this run: `off` unless an autopilot
// worker (DESK_AUTOPILOT_WORKER=1, its ticket in DESK_EXIT_KEY) runs a test, tsc or light run in a
// repo; `on <slug>:<ticket>` only with the slot kind on and lock-durable-requests on, else `shadow`. In
// `on`, with-lock.sh takes with --timeout 1 --resumable: the pool is tried, headroom admission is asked
// once, and the pool is tried again. A refusal then leaves the request away in the queue while the worker ends parked on `lock <class> free`; in `shadow` it waits as before, and a run
// that would have queued and exited logs a would-queue line (take --would-queue, or note would-queue).
//
// Exit codes: 0 granted (or nothing to take), 10 took the lane, 75 gave up waiting, 4 the lease
// store is unreadable, 1 the broker failed otherwise. The wrapper falls back to its legacy lock on 4 and 1.
import { execFileSync } from 'node:child_process';
import { clipText } from './cut-text.mjs';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import * as A from './admission.mjs';
import { LOCK_OF, liveWaiters, lockWaitingDir } from './admit-ledger.mjs';
import { alive, tryLock } from './dir-lock.mjs';
import { tilde } from './logins.mjs';
import { callerClass, priorityMode } from './lock-priority.mjs';
import { LOCK_EXIT_KEY, LOCK_ORDER_KEY, LOCK_REPAIR_LANE_KEY, lockExitMode, lockOrderMode, lockRepairLaneMode } from './machine.mjs';
import { EXIT_GAVE_UP, EXIT_OK, EXIT_REFUSED, EXIT_UNREADABLE, LEASE_TAG, LeaseStoreError, SAMPLE_TIMEOUT_MS, acquire, capacities, kindMode, ledgerStarts, list, lockExitActs, logEvent, peek, poolOf, sampleLoad, waitFields } from './leases.mjs';
import * as TR from './test-runs.mjs';

// How often a run waiting in `on` tries again: each try reads the process table.
const POLL_MS = 2000;
// `take --express`'s exit when the run took a lane (express or repair) rather than a lease.
const EXIT_LANE = 10;
// The lock classes the heavy pool's repair lane serves.
const HEAVY = new Set(['test', 'tsc']);
// lock-repair-lane for a run of class `cls`: off, shadow or on; off for any run but a repair's test or
// tsc run, and where the row does not read.
export function repairLaneMode(cls, env = process.env) {
  if (!HEAVY.has(cls) || callerClass(env) !== 'repair') return 'off';
  try { return lockRepairLaneMode(E.machineValue(LOCK_REPAIR_LANE_KEY)); } catch { return 'off'; }
}
// A slot lease's TTL. Its owner's exit, not its TTL, ends it (leases.mjs exempts a slot lease with a
// live owner from lapsing), so this only dates it. DESK_SLOT_LEASE_TTL sets it for a test fixture.
const ttl = () => (/^\d+$/.test(process.env.DESK_SLOT_LEASE_TTL ?? '') && Number(process.env.DESK_SLOT_LEASE_TTL) > 0 ? Number(process.env.DESK_SLOT_LEASE_TTL) : 600);
const LINTERS = new Set(E.LINT_BINS);

// This repo's §4 Lint and Related lint commands, without their directories; [] with no config or row.
function lintItems() {
  return ['lint-cmd', 'related-lint-cmd'].flatMap((id) => {
    try {
      const v = E.configValues(id);
      return v == null || E.isNone(v) ? [] : v.map((x) => E.parseCommandItem(x).cmd);
    } catch { return []; }
  });
}
// Whether `words` is a lint: a linter binary, or a §4 Lint or Related lint item with or without arguments added (the
// pre-push hook's rule for which items take the lock), run as it is or as the one argument of
// `bash -c` / `sh -c`, which is how the pre-push hook and the baseline runner run each item.
export function isLint(words) {
  // A run with-lock.sh wraps in local-gate.mjs (the local gate attestation) is the command after its `--`.
  if (basename(words[1] ?? '') === 'local-gate.mjs' && words[2] === 'run' && words.includes('--')) return isLint(words.slice(words.indexOf('--') + 1));
  const shell = words.length === 3 && words[1] === '-c' && /^(?:ba)?sh$/.test(basename(words[0]));
  const line = shell ? words[2].trim() : words.join(' ');
  if (LINTERS.has(basename(shell ? line.split(/\s+/)[0] : words[0] ?? ''))) return true;
  return lintItems().some((c) => line === c || line.startsWith(`${c} `));
}

// ---- a run's wait: who else waits, and the line the lease log keeps -----------------------------
// Each run waiting for a lock holds a marker file named by its wrapper's pid in that lock's waiting
// directory, in the lock directory beside the lock files, from when it starts to wait until it is
// granted or gives up; with-lock.sh keeps it on the lock files, `take` while it waits for a lease. The
// queue at any moment is the markers whose run still runs (admit-ledger.mjs liveWaiters, which removes
// the rest): a waiter killed mid-wait counts no longer, nor does a later process given its pid.
export const waitingDir = (cls, dir = E.lockDir()) => lockWaitingDir(cls, dir);
const startsOf = (pids) => ledgerStarts(pids, E.psRows);
// How many runs other than `self` wait for `cls`'s lock now.
const queueDepth = (cls, self) => liveWaiters(cls, E.lockDir(), { startsOf }).filter((p) => p !== self).length;
const enqueue = (cls, pid) => {
  try {
    mkdirSync(waitingDir(cls), { recursive: true });
    let start = null;
    try { start = startsOf([pid]).get(pid); } catch { /* unread: the marker holds none */ }
    // The tag first, so no reader finds the marker without it (leases.mjs olderWaiters).
    writeFileSync(join(waitingDir(cls), `${pid}${LEASE_TAG}`), '');
    writeFileSync(join(waitingDir(cls), String(pid)), start ?? '');
  } catch { /* the queue is a measurement */ }
};
const dequeue = (cls, pid) => {
  for (const f of [String(pid), `${pid}${LEASE_TAG}`]) try { unlinkSync(join(waitingDir(cls), f)); } catch { /* not queued */ }
};
// Beside a repair's marker on the lock files with lock-repair-lane shadow, `<pid>.repair` says the run is
// a repair (with-lock.sh queue writes it before its would-lane note, unqueue removes it).
export const REPAIR_TAG = '.repair';
// Whether `pid` is the oldest live repair waiting on `cls`'s lock files: no other live waiter's repair
// tag is older than its own (by the tag's time, then the lower pid). The broker logs a would-lane line
// only for its oldest live repair waiting (leases.mjs tryAcquire), as `on` gives one repair the one lane
// slot; this is the lock files' same rule. A run whose own tag does not read is older than none.
export function oldestRepair(cls, pid, dir = E.lockDir()) {
  const wdir = waitingDir(cls, dir);
  const at = (p) => { try { return statSync(join(wdir, `${p}${REPAIR_TAG}`)).mtimeMs; } catch { return null; } };
  const mine = at(pid) ?? Infinity;
  let live = [];
  try { live = liveWaiters(cls, dir, { startsOf }); } catch { return true; }
  return !live.some((p) => {
    if (p === pid) return false;
    const t = at(p);
    return t != null && (t < mine || (t === mine && p < pid));
  });
}
// The git worktree this run's command runs in, else its directory.
function worktree() {
  try { return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8', timeout: SAMPLE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || process.cwd(); }
  catch { return process.cwd(); }
}
// The slot kind's mode, or null where it cannot be read.
const brokerMode = () => { try { return kindMode('slot', E).mode; } catch { return null; } };
// The fields of a wait line for class `cls`'s run, its wrapper `pid`, `waited` seconds in, with its
// caller's class, the lock-priority-repair, slot and lock-order modes it waited under, its lane, and
// (`fell`) why it fell back to the lock files and could not count the leases there.
const orderMode = () => { try { return lockOrderMode(E.machineValue(LOCK_ORDER_KEY)); } catch { return null; } };
const waitNow = (cls, pid, waited, broker = brokerMode(), lane = 'shared', fell = {}) => waitFields({ cls, worktree: worktree(), waited, queue: queueDepth(cls, pid), sample: sampleLoad(),
  caller: callerClass(), priority: priorityMode(E.machineValue), broker, order: orderMode(), lane, ...fell });
// An error's text as one short line, for a log line's field.
const oneLine = (e) => clipText(String(e?.message ?? e).replace(/\s+/g, ' ').trim(), 300);

// The run's record (test-runs.mjs): queued as wrapper `pid` starts to wait for `cls`'s lock, running `words`,
// with its queue deadline from gate-report.mjs's exports `report`; closed as gave-up `waited` seconds in.
const recordQueued = (cls, pid, words, report) => TR.queueWait({ cls, pid, cmd: words.join(' '), worktree: worktree(), report, startsOf });
const recordGaveUp = (cls, pid, waited) => TR.gaveUp({ cls, pid, secs: waited });

// `<repo slug>:<ticket>` -> { repo, ticket }, or null where it is not that.
const resumableOf = (s) => { const m = /^([^:\s]+):([^:\s]+)$/.exec(String(s ?? '')); return m ? { repo: m[1], ticket: m[2] } : null; };

// The lock-exit-resume lever for a run of class `cls` (the header): `off`, or `<mode> <slug>:<ticket>`.
// Anything that does not read is off.
// A task worker (AUTOPILOT_TASK: a fix or base try, a review sweep; or one resumed with
// AUTOPILOT_NO_HANDOFF, as spawn-worker.sh tells them) is off: the pass counts its try and starts no
// resume for it, so a lock exit would spend the try with nothing run.
function exitMode(cls) {
  const env = process.env;
  if (env.DESK_AUTOPILOT_WORKER !== '1' || env.AUTOPILOT_TASK || env.AUTOPILOT_NO_HANDOFF || !['test', 'tsc', 'light'].includes(cls)) return 'off';
  const ticket = String(env.DESK_EXIT_KEY ?? '').trim();
  if (!/^[^:\s]+$/.test(ticket)) return 'off';
  try {
    const mode = lockExitMode(E.machineValue(LOCK_EXIT_KEY));
    if (mode === 'off') return 'off';
    const slug = E.repoSlug();
    if (!/^[^:\s]+$/.test(String(slug ?? ''))) return 'off';
    // `on` needs a lease queue that keeps a request whose owner left: else the run waits, as in shadow.
    return `${lockExitActs(E) ? 'on' : 'shadow'} ${slug}:${ticket}`;
  } catch { return 'off'; }
}

// Logs a queued, grant or gave-up line for a run that waited on the lock files, not a lease: the slot
// kind is off, or a shadow lease failed; or a would-lane line, a repair's run that starts to wait there
// with lock-repair-lane shadow. A grant line names `release`, the release this runs from. A
// queued or gave-up line also queues or closes the run's record; a queued one's command follows `--`.
// -> 0, logged or not; a would-lane note is 1 where it is not logged because the run is not the oldest
// live repair waiting, so the wrapper asks again on its next retry (the broker's every-poll check).
function note(rest, release, report) {
  const sep = rest.indexOf('--');
  const [event, cls, ...more] = sep < 0 ? rest : rest.slice(0, sep); // cut-ok: a list
  const words = sep < 0 ? [] : rest.slice(sep + 1);
  const opt = (n) => { const i = more.indexOf(`--${n}`); return i < 0 ? null : more[i + 1]; };
  const pid = Number(opt('pid')), waited = opt('waited'), lane = opt('lane'), res = opt('resumable');
  const fell = { fallback: opt('fallback'), unread: opt('leases-unread') };
  const resumable = res == null ? null : resumableOf(res);
  const laneOk = (lane === 'express' && cls === 'light') || (lane === 'repair' && HEAVY.has(cls));
  if (!['queued', 'grant', 'gave-up', 'would-queue', 'would-lane'].includes(event) || !LOCK_OF[cls] || !Number.isInteger(pid) || pid <= 0 || !/^\d+$/.test(waited ?? '')
    || (lane != null && !(laneOk && event === 'grant')) || (res != null && !(resumable && event === 'would-queue')) || (event === 'would-lane' && !HEAVY.has(cls))) {
    console.error('usage: slot-lease.mjs note <queued|grant|gave-up|would-queue|would-lane> <class> --pid <wrapper pid> --waited <s> [--lane express|repair] [--resumable <repo slug>:<ticket>] [--fallback <why>] [--leases-unread <why>] [-- <command...>]'); return 2;
  }
  // Only the oldest live repair waiting is the one `on` would have given the lane slot.
  if (event === 'would-lane' && !oldestRepair(cls, pid)) return 1;
  // The lock files carried this wait, so the broker was off for it whatever the slot kind's mode.
  logEvent({ event, kind: 'slot', key: cls, ...(resumable ? { resumable } : {}), ...waitNow(cls, pid, Number(waited), 'off', lane ?? 'shared', fell), ...(event === 'grant' ? { release } : {}) });
  if (event === 'queued') recordQueued(cls, pid, words, report);
  if (event === 'gave-up') recordGaveUp(cls, pid, Number(waited));
  return 0;
}

// Headroom admission's look at a run waiting for a slot lease, with lock-admission on (admission.mjs
// grantRun): every DESK_ADMIT_RECHECK_S seconds (10) at most, a test, tsc or light run asks to be let
// in above its pool's floor, which grows the pool capacities() reports by one while it runs. It prints
// the waiting line grant gives it as grant says. In the broker's queue (`at`, the run's last place in
// it) only its oldest live waiter asks (`at.next`: the requests ahead of it are away, with nobody to
// ask), so the run admission lets in is the run the slot goes to. -> look(at), which returns grant's key,
// or null with admission off.
function headroom(cls, pid, say) {
  const every = /^[1-9]\d*$/.test(process.env.DESK_ADMIT_RECHECK_S ?? '') ? Number(process.env.DESK_ADMIT_RECHECK_S) : 10;
  const judged = ['test', 'tsc', 'light'].includes(cls);
  let last = null, said = null, saidAt = null, next = 0;
  return (at = null) => {
    if (!judged || (at && at.position > 1 && !at.next) || Date.now() < next) return last;
    next = Date.now() + every * 1000;
    let r = null;
    try { r = A.grantRun(E, { cls, pid, last, said, saidAt }); } catch { /* no room: the floor alone */ }
    if (!r) return null;
    last = r.key;
    if (r.say) { say(`with-lock.sh: ${r.text}`); said = r.key; saidAt = r.at; }
    return last;
  };
}

// The light lock's express lane, for a small run with the slot kind on (with-lock.sh): its lock
// directory `d`, taken for the owner `pid` as with-lock.sh's mkdir path holds it, its pid file naming
// the owner, so it is held while the owner runs. A pid file naming a live pid (with-lock.sh writes two)
// is held. -> true once taken.
function takeLane(d, pid) {
  let pids = [];
  try { pids = readFileSync(join(d, 'pid'), 'utf8').split(/\s+/).filter(Boolean).map(Number); } catch { /* none written */ }
  if (pids.some(alive) || tryLock(d) !== true) return false;
  writeFileSync(join(d, 'pid'), `${pid}\n`);
  return true;
}

// The commit of the desk release this script runs from, which each grant line names (installed.mjs
// recordedCommit), or `unknown` where its record does not read.
const runningRelease = async () => (await import('./installed.mjs')).recordedCommit() ?? 'unknown';

// A run's place in its pool's queue (leases.mjs tryAcquire's `at`), as the waiting and gave-up lines say it.
const placeText = (at) => (at ? `position ${at.position} of ${at.waiting} in its queue, ${at.held} of ${at.capacity} slot${at.capacity === 1 ? '' : 's'} held` : null);
// What makes a run the same run when it asks again: its directory and its command.
const commandHash =(words, cwd = process.cwd()) => createHash('sha256').update([cwd, ...words].join('\0')).digest('hex').slice(0, 16);

// Takes the slot for `words` run by lock class `cls`, owned by `pid`, whose wrapper has already
// waited `waited` seconds on the lock files. Its grant, refuse or gave-up line carries its wait; a
// wait here is queued and logged as it starts. In `on` the run waits its turn in the broker's queue
// for its pool, oldest first, and says its place in it as it starts to wait and as it gives up. With
// `express` (the lane's lock directory), a run the pool refuses takes the lane where it is free and it
// is the oldest run waiting for that lane, and the wrapper logs its grant; with `wouldLane` (the repair
// lane in shadow) such a run logs a would-lane line instead and waits. In `on` a slot whose lock file a run
// holds with no lease is held (`outside`, suite-wait.mjs lockFileRuns). Its grant line names the
// release it runs from (`release`). A run that waits is queued in its record (test-runs.mjs), its
// deadline from gate-report.mjs's exports `report`, and closed there if it gives up. Where the broker
// fails, why is written to the file `why`, for the wrapper's lines on the lock files. -> the exit code,
// EXIT_LANE for the lane.
function take({ cls, pid, timeout, words, waited = 0, express = null, wouldLane = false, mode = null, resumable = null, wouldQueue = null, outside, release, report = null, why: whyFile = null }) {
  const say = (s) => console.error(s);
  const key = cls === 'tsc' && isLint(words) ? 'lint' : cls;
  const s = `${key} ${tilde(process.cwd())}: ${words.join(' ')}`;
  const label = clipText(s, 160);
  const t0 = Date.now();
  const sofar = () => waited + Math.round((Date.now() - t0) / 1000);
  const look = headroom(cls, pid, say);
  const queue = { worktree: worktree(), cmd: commandHash(words), express: !!express, ...(callerClass() === 'repair' ? { priority: 'repair' } : {}),
    ...(resumable ? { resumable } : {}) };
  const placeFields = (at) => (at ? { position: at.position, waiting: at.waiting } : {});
  try {
    const caps = capacities(E);
    const p = poolOf('slot', key, caps);
    const what = p.pool === 'slot:heavy' ? `the heavy pool (${p.capacity} slot${p.capacity === 1 ? '' : 's'})` : p.one;
    // Shadow grants every try, so it never waits, whatever `wait` says. While a run waits, each try
    // reads the pools afresh under the store lock, after its look at headroom.
    const r = acquire({ kind: 'slot', key, units: 1, ttl: ttl(), label, pid, wait: timeout ?? Infinity, queue }, {
      env: E, caps: () => capacities(E), poll: POLL_MS, beforeTry: (at) => /^admit:/.test(look(at) ?? ''), mode,
      lane: express ? () => takeLane(express, pid) : null, outside,
      wouldLane: wouldLane ? () => waitNow(key, pid, sofar()) : null,
      onWait: (why, at) => {
        enqueue(key, pid);
        recordQueued(key, pid, words, report);
        logEvent({ event: 'queued', kind: 'slot', key, label, ...placeFields(at), ...waitNow(key, pid, sofar()) });
        // lock-exit-resume in shadow: in `on` this run would have left its request and ended parked here.
        if (wouldQueue) logEvent({ event: 'would-queue', kind: 'slot', key, label, resumable: wouldQueue, ...placeFields(at), ...waitNow(key, pid, sofar()) });
        const where = placeText(at);
        if (look(at) == null) say(`with-lock.sh: waiting for ${what}${where ? `, ${where}` : ''}: ${why}`);
        else if (where) say(`with-lock.sh: waiting for ${what}, ${where}`);
      },
      note: (e) => { dequeue(key, pid); return { ...waitNow(key, pid, sofar()), ...(e === 'grant' ? { release } : {}) }; },
    });
    if (r.lane) return EXIT_LANE;
    if (r.code === EXIT_GAVE_UP || r.code === EXIT_REFUSED) {
      recordGaveUp(key, pid, sofar());
      const where = placeText(r.at);
      say(`with-lock.sh: gave up waiting for ${what} after ${timeout}s${where ? ` at ${where}` : ''}: ${r.why}`);
      return EXIT_GAVE_UP;
    }
    return r.code;
  } catch (e) {
    const unread = e instanceof LeaseStoreError;
    if (whyFile) try { writeFileSync(whyFile, `${unread ? 'store unreadable' : 'broker failed'}: ${oneLine(e)}\n`); } catch { /* the wrapper names the exit code */ }
    if (unread) { say(`with-lock.sh: leases were unreadable (${e.message}), so this run takes the ${cls} lock instead`); return EXIT_UNREADABLE; }
    say(`with-lock.sh: the lease broker failed (${e.message}), so this run takes the ${cls} lock instead`);
    return 1;
  } finally { dequeue(key, pid); }
}

// Whether `cls`'s pool has a slot for the run of wrapper `pid`, which fell back to the lock files: its
// live leases, and the lock files live runs hold with no lease (suite-wait.mjs lockFileHolders), each
// hold one. Once the run holds a lock file itself, only the files taken before its own count, so of two
// such runs taking the last slot together one keeps it. A file's age is when its slot was taken: a mkdir
// slot's own, as its pid file is written again once its command starts. The broker reads the lock files
// and writes its grant under one hold of the store lock, so that count takes the lock too: a grant that
// missed this run's file is in the store by then, and a later one sees the file. Where the lock cannot
// be taken the store is read without it. -> EXIT_OK, EXIT_REFUSED (full), or EXIT_UNREADABLE where the
// leases cannot be counted, saying why on stdout.
async function room(cls, pid) {
  try {
    const { lockFileHolders } = await import('./suite-wait.mjs');
    const p = poolOf('slot', cls, capacities(E));
    const files = lockFileHolders(E.lockDir(), p.pool).flatMap((h) => { try { return [{ ...h, at: statSync(h.file).mtimeMs }]; } catch { return []; /* let go since */ } });
    const mine = files.find((h) => h.pids.includes(pid));
    const locked = () => { try { return list({ env: E }); } catch { return null; } };
    const leases = ((mine && locked()) ?? peek({ env: E })).filter((l) => l.pool === p.pool && l.owner?.pid !== pid);
    const owners = new Set(leases.map((l) => l.owner?.pid));
    const before = (h) => !mine || h.at < mine.at || (h.at === mine.at && h.file < mine.file);
    const others = files.filter((h) => h !== mine && before(h) && !h.pids.some((x) => owners.has(x)));
    return leases.reduce((n, l) => n + l.units, 0) + others.length < p.capacity ? EXIT_OK : EXIT_REFUSED;
  } catch (e) { console.log(oneLine(e)); return EXIT_UNREADABLE; }
}

// Who holds the test lock (with --light, the light lock instead), as suite-wait.mjs's one line, or
// nothing where nobody can be named: with-lock.sh prints it when it starts to wait on its lock files.
async function holders(rest) {
  if (rest.some((a) => a !== '--light')) { console.error('usage: slot-lease.mjs holders [--light]'); return 2; }
  const S = await import('./suite-wait.mjs');
  const dir = E.lockDir(), locks = rest.includes('--light') ? 'light' : 'test';
  const runs = S.holdersNow(dir, locks);
  if (runs.length) console.log(S.holdersText(runs));
  return 0;
}
// Exit 0 when <pid> already runs inside a test or light lock slot (suite-wait.mjs inSlot), else 1.
async function inSlot(rest) {
  const pid = Number(rest[0]);
  if (rest.length !== 1 || !Number.isInteger(pid) || pid <= 0) { console.error('usage: slot-lease.mjs in-slot <pid>'); return 2; }
  const S = await import('./suite-wait.mjs');
  const dir = E.lockDir();
  return S.inSlot(pid, { procs: S.processList(), holders: S.lockHolders(dir, { locks: 'both' }), ages: S.processAges(), stamps: S.lockHolderStamps(dir, { locks: 'both' }) }) ? 0 : 1;
}

// What each subcommand runs, given its arguments. -> exit code
export const SUBCOMMANDS = {
  mode() {
    // A lease-kinds row it cannot read is named as the wrapper starts, on stderr, which it passes on.
    try {
      const m = kindMode('slot', E);
      console.log(m.mode);
      if (m.problem) console.error(`with-lock.sh: the machine profile's ${m.problem}`);
    } catch { console.log('off'); return 1; }
    return 0;
  },
  room(rest) {
    const pid = Number(rest[2]);
    if (rest.length !== 3 || !LOCK_OF[rest[0]] || rest[1] !== '--pid' || !Number.isInteger(pid) || pid <= 0) { console.error('usage: slot-lease.mjs room <class> --pid <wrapper pid>'); return 2; }
    return room(rest[0], pid);
  },
  'exit-mode'(rest) {
    if (rest.length !== 1) { console.error('usage: slot-lease.mjs exit-mode <class>'); return 2; }
    console.log(exitMode(rest[0]));
    return 0;
  },
  'repair-lane'(rest) {
    if (rest.length !== 1) { console.error('usage: slot-lease.mjs repair-lane <class>'); return 2; }
    console.log(repairLaneMode(rest[0]));
    return 0;
  },
  holders,
  'in-slot': inSlot,
  note: async (rest) => note(rest, rest[0] === 'grant' ? await runningRelease() : null, rest[0] === 'queued' ? await TR.gateReport() : null),
  take: takeCommand,
};

async function cli([sub, ...rest]) {
  if (Object.hasOwn(SUBCOMMANDS, sub)) return SUBCOMMANDS[sub](rest);
  console.error('usage: slot-lease.mjs mode | exit-mode <class> | repair-lane <class> | holders [--light] | in-slot <pid> | room <class> --pid <pid> | note <queued|grant|gave-up|would-lane> <class> --pid <pid> --waited <s> [--lane express|repair] | take <class> --pid <pid> [--timeout <s>] [--waited <s>] [--express <dir>] [--would-lane] -- <command...>');
  return 2;
}

async function takeCommand(rest) {
  const at = rest.indexOf('--');
  const head = at < 0 ? rest : rest.slice(0, at);
  const words = at < 0 ? [] : rest.slice(at + 1);
  const [cls] = head;
  const opt = (n) => { const i = head.indexOf(`--${n}`); return i < 0 ? null : head[i + 1]; };
  const pid = Number(opt('pid'));
  const timeout = opt('timeout'), waited = opt('waited'), express = opt('express'), resume = opt('resumable'), would = opt('would-queue'), given = opt('mode');
  const resumable = resume == null ? null : resumableOf(resume);
  const wouldQueue = would == null ? null : resumableOf(would);
  const wouldLane = head.includes('--would-lane');
  if (!cls || !Number.isInteger(pid) || pid <= 0 || !words.length || (timeout != null && !/^\d+$/.test(timeout)) || (waited != null && !/^\d+$/.test(waited))
    || (express != null && (!(cls === 'light' || HEAVY.has(cls)) || !express)) || (wouldLane && (!HEAVY.has(cls) || express != null))
    || (resume != null && !resumable) || (would != null && !wouldQueue) || (given != null && !['shadow', 'on'].includes(given))) {
    console.error('usage: slot-lease.mjs take <class> --pid <pid> [--mode shadow|on] [--timeout <s>] [--waited <s>] [--express <dir>] [--would-lane] [--resumable <repo slug>:<ticket>] [--would-queue <repo slug>:<ticket>] [--why <file>] -- <command...>'); return 2;
  }
  // The mode the wrapper read as it started holds for the whole run: read again here, a waiter that came
  // or went meanwhile could turn a run that skipped the lock files into a shadow grant over a full pool.
  const mode = given ?? (() => { try { return kindMode('slot', E).mode; } catch { return null; } })();
  const { lockFileRuns } = await import('./suite-wait.mjs');
  return take({ cls, pid, timeout: timeout == null ? null : Number(timeout), words, waited: waited == null ? 0 : Number(waited), express, wouldLane, mode,
    resumable, wouldQueue, why: opt('why'), outside: lockFileRuns(E.lockDir(), pid), release: await runningRelease(),
    // Only `on` waits for a lease, so only it can queue a record.
    report: mode === 'on' ? await TR.gateReport() : null });
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(await cli(process.argv.slice(2)));
