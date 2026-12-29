// Machine-wide leases: every desk process on this computer takes ports, lock slots, preview builds,
// merges and memory from one store, so none silently shares one. `desk-env lease …` runs this CLI.
//
//   <dir>/leases.json         { leases: [{ id, kind, key, pool, units, owner: { pid, start } | null,
//                               label, ttl, acquired, renewed?, expires }], wants?: [the queue, below] },
//                               rewritten whole under <dir>/leases.json.lock
//   <dir>/leases.log.jsonl    one line per change: grant, would-refuse, refuse, gave-up, renew,
//                               re-create, release, force-release, lapse, reset, trial (a restart of
//                               the shadow kinds' trial, trialOf), and queued: a lock run that starts
//                               to wait. A lock run's queued, grant, refuse and gave-up lines carry its
//                               wait (waitFields), whatever the slot kind's mode. With a kind on, a
//                               queued run's place: rejoin (a run taking back the place it gave up)
//                               and drop (a place whose owner exited, or whose rejoin time passed);
//                               with lock-order fifo-repair-bounded, pass-over (a repair served before a
//                               standing want that waited longer), and in shadow, would-serve (at a grant,
//                               the order fifo-repair-bounded would serve, where it differs); with
//                               lock-repair-lane shadow, would-lane (a repair the pool refused, where
//                               on would have tried the repair lane). A
//                               lock run's grant line names the release that took it (`release`). With
//                               lock-durable-requests on, a resumable place: keep (its owner left, and it
//                               stays), resume (its resume took it back), offer, wake, miss, decline,
//                               requeue and idle (the handoff of a freed slot to its resume, below)
//   <dir>/lock-waits/         the test lock's waits, by day, kept past the log's rotation (lock-waits.mjs)
//
// <dir> is DESK_LEASE_DIR, else ~/.desk-autopilot/machine. A lease's owner is a pid and that process's
// start time, read just before the store lock is waited for (readProcs), so a lease whose owner has
// exited by then, or whose pid belongs to a later process, lapses in the same decision as any grant it
// frees.
//
// Expiry: a lease expires its TTL after it was taken or last renewed. A live owner that has not
// renewed gets one more TTL of grace and lapses at twice its TTL (a "hard lapse"), so a Mac that wakes
// renews before anyone takes its leases while a hung holder still frees its key. A slot lease is
// exempt while its owner lives: the lock wrapper execs its command and nothing renews it. A lease
// with no owner (a preview build, which runs on Vercel after its worker exits) lapses at its expiry.
//
// Each kind is off, shadow or on (the machine profile's lease-kinds row; unnamed kinds are on):
// off takes nothing, shadow grants what on would refuse and logs a would-refuse, on refuses. The slot
// kind on only by default stays in shadow while a lock wrapper of an older release waits (kindMode).
//
// Exit codes: 0 granted (or released, or already gone, or the kind is off), 2 usage, 3 refused,
// 4 store unreadable, or this process's clock disagrees with the computer's (readClock), 75 gave up
// waiting (with-lock.sh's code).
//
// This module imports nothing from desk-env.mjs: desk-env's CLI imports it at run time, and a cycle
// through desk-env's top-level await never settles (node exits 13). What it needs from desk-env
// (machineValue, testLockSlots, lightLockSlots, psRows) is passed in as `env`: desk-env passes its own, and this
// file's CLI imports desk-env itself.
import {
  LOCK_OF,
  liveAdmits,
  liveWaiters,
  lockWaitingDir,
  poolRows,
  readLedger,
  startStamp,
} from './admit-ledger.mjs';
import {
  freshRead,
  heldFile,
} from './build-memo.mjs';
import { clipText } from './cut-text.mjs';
import {
  alive,
  lock,
  lockHolder,
  sleepSync,
  unlock,
  writeJsonAtomic,
} from './dir-lock.mjs';
import { keepWaits, keptWaits } from './lock-waits.mjs';
import {
  DEFAULT_LEASE_MODE,
  LEASE_KINDS,
  LOCK_DURABLE_KEY,
  LOCK_EXIT_KEY,
  LOCK_HANDOFF_KEY,
  LOCK_HANDOFF_MIN,
  LOCK_ORDER_KEY,
  LOCK_PASS_LIMIT,
  LOCK_PASS_LIMIT_KEY,
  LOCK_REPAIR_LANE_KEY,
  LOCK_STANDING_CAP_KEY,
  LOCK_STANDING_CAP_MIN,
  admissionRows,
  leaseKindsLine,
  leaseKindsProblem,
  lockDurableOn,
  lockExitMode,
  lockOrderMode,
  lockRepairLaneMode,
  olderWaitersProblem,
  parseLeaseKinds,
  parseMeminfo,
  profileValue,
  slotNamed,
} from './machine.mjs';
import {
  borrow,
  giveBack,
} from './marked-lines.mjs';
import {
  cacheRound,
  parsedFile,
} from './parse-cache.mjs';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import {
  basename,
  join,
} from 'node:path';
import { isMain } from './is-main.mjs';

const HOME = process.env.HOME || homedir();
const expandHome = (p) => p.replace(/^~(?=\/|$)/, HOME);

export const EXIT_OK = 0;
export const EXIT_USAGE = 2;
export const EXIT_REFUSED = 3;
export const EXIT_UNREADABLE = 4;
export const EXIT_GAVE_UP = 75;
// prod (merge-lease.mjs prod) is a kind the broker takes but no profile row sets: it is always on
// (kindMode), so the lease-kinds row, its trial and `lease mode` leave it out.
export const KINDS = Object.freeze([...LEASE_KINDS, 'prod']);
// test, tsc and lint share the heavy pool; browser is one slot, light its floor (lightLockSlots). job is tests/run.sh's
// job tokens (job-token.mjs): one per suite it runs, with the machine profile's job-tokens row on.
export const SLOTS = Object.freeze({ test: 'heavy', tsc: 'heavy', lint: 'heavy', browser: 'browser', light: 'light', job: 'job' });
// No operation holds the store lock for more than a second, as none starts a process under it (readProcs,
// withStore), so one this old was left by a holder that died, whatever process its pid names now.
export const STORE_LOCK_MAX_AGE_MS = 10_000;
// DESK_STORE_LOCK_WAIT_MS shortens the wait for a test.
const STORE_LOCK_WAIT_MS = Number(process.env.DESK_STORE_LOCK_WAIT_MS) || 15_000;
// This process as the store lock names its holder: its script and arguments on one line.
const SELF = clipText(process.argv.map((a, i) => (i < 2 ? basename(a) : a)).join(' ').replace(/\s+/g, ' '), 120);
const POLL_MS = 250;

export class LeaseUsageError extends Error {}
export class LeaseStoreError extends Error {}
// The store may be sound, but this process's clock is not the computer's (readClock), so it takes no part
// in it: a caller goes on as for a store it cannot read.
class LeaseClockError extends LeaseStoreError {}
const usage = (m) => new LeaseUsageError(m);

export const leaseDir = () => expandHome(process.env.DESK_LEASE_DIR || join(HOME, '.desk-autopilot', 'machine'));
export const storeFile = (dir = leaseDir()) => join(dir, 'leases.json');
export const logFile = (dir = leaseDir()) => join(dir, 'leases.log.jsonl');
// The log is rotated once it reaches LOG_ROTATE_BYTES: it becomes rotatedLogFile, replacing the one
// before, and when its trial began and last restarted (readLog's first and restarted) are kept in
// logStartFile, with the clashes of the file it replaced since the trial began or within CLASH_DAYS,
// so the trial outlives the lines it was read from.
export const LOG_ROTATE_BYTES = 8 * 1024 * 1024;
export const rotatedLogFile = (dir = leaseDir()) => `${logFile(dir)}.1`;
export const logStartFile = (dir = leaseDir()) => join(dir, 'leases.log.start.json');
// The log's text, the rotated file's lines before the live one's, '' with neither: for a reader of its waits.
export function logText(dir = leaseDir()) {
  let text = '';
  for (const f of [rotatedLogFile(dir), logFile(dir)]) try { text += readFileSync(f, 'utf8'); } catch { /* none */ }
  return text;
}
// The test lock's waits in the log and in the days kept past its rotation (lock-waits.mjs keptWaits).
export const waitLog = (dir = leaseDir()) => keptWaits(dir, [logFile(dir), rotatedLogFile(dir)]);

export const whole = (v) => (/^\d+$/.test(String(v ?? '').trim()) && Number(v) > 0 ? Number(v) : null);
// The heavy and light slot pools, each { floor, ceiling, current }, as admit-ledger.mjs poolRows gives
// their floors and ceilings. With headroom admission on (the machine profile's lock-admission row),
// the current size is the floor plus the runs admission let in above it that still run (the ledger,
// a run's process start time checked where `env` has psRows), never past the ceiling; otherwise each
// pool is its floor alone. `env` is desk-env's exports, or machineValue and testLockSlots.
export function slotPools(env) {
  // The rows as the profile holds them, as admission.mjs reads them: a TODO is a row that does not read.
  const get = env.machineProfile ? (k) => profileValue(env.machineProfile(), k) : (k) => env.machineValue(k);
  const admission = admissionRows(get, { testSlots: env.testLockSlots(), lightSlots: env.lightLockSlots?.() ?? null });
  const entries = admission.mode === 'on' ? readLedger(env.lockDir?.() ?? process.env.DESK_LOCK_DIR ?? '/tmp') : [];
  let starts = null;
  // ps unreadable: each admit counts by its pid alone, so a pool read never fails on it.
  if (env.psRows && entries.length) try {
    starts = ledgerStarts(entries.map((e) => e.pid), env.psRows);
    // Under the store lock, a run that has started since the process table was read (lockedEnv).
    for (const e of entries) if (env.startedSince?.(e.pid)) starts.set(e.pid, e.start);
  } catch { /* as above */ }
  const admits = liveAdmits(entries, { starts });
  const pool = (p) => { const { floor, ceiling } = poolRows(p, admission); return { floor, ceiling, current: Math.min(ceiling, floor + admits[p]) }; };
  return { heavy: pool('heavy'), light: pool('light') };
}
// Each pid's process start time as the ledger records it (admit-ledger.mjs startStamp): Map pid -> stamp.
export const ledgerStarts = (pids, psRows) => new Map([...startTimes(pids, psRows)].map(([p, s]) => [p, startStamp(s)]));
// The job pool's size: a token for each test worker every heavy slot may run, test-lock-slots x
// test-cap (test-cap 1 where unset), plus test-cap for the repair lane's slot with lock-repair-lane on,
// which bounds the suites running across the machine.
const jobTokens = (env) => {
  const cap = whole(env.machineValue('test-cap')) ?? 1;
  return (env.testLockSlots() + (lockRepairLaneMode(env.machineValue(LOCK_REPAIR_LANE_KEY)) === 'on' ? 1 : 0)) * cap;
};
// The pools' sizes: the heavy and light slots' current sizes (slotPools), the job pool (jobTokens),
// preview builds per Vercel team from preview-build-slots, memory from memory-ceiling-gb. `env` is
// desk-env's exports.
export const capacities = (env) => {
  const pools = slotPools(env);
  return {
    heavy: pools.heavy.current,
    light: pools.light.current,
    job: jobTokens(env),
    previewBuild: whole(env.machineValue('preview-build-slots')) ?? 1,
    mem: whole(env.machineValue('memory-ceiling-gb')),
  };
};
// The same for a kind that is off, which takes nothing: only the key's form is checked, so a mem
// lease is not refused for a memory ceiling it would never draw on.
const offCaps = (caps) => ({ ...caps, mem: caps.mem ?? Infinity });

// A kind's mode from the machine profile's lease-kinds row: off, shadow or on. -> { mode, problem },
// `problem` naming any entry the row holds that it does not know and what such a kind reads as (null
// when none). The slot kind on only by default stays in shadow while a lock wrapper of an older release
// waits (olderWaiters, read where `env` has lockDir, as desk-env's exports do; `waiters` gives them),
// and `problem` names each.
export function kindMode(kind, env, { waiters = null } = {}) {
  // The prod kind is always on (merge-lease.mjs prod): a production action run twice at once cannot be
  // undone, so no row turns it to shadow or off, and the lease trial never asks about it.
  if (kind === 'prod') return { mode: 'on', problem: null };
  const raw = env.machineValue('lease-kinds');
  const problem = leaseKindsLine(raw);
  const mode = (raw == null ? null : parseLeaseKinds(raw).modes[kind]) ?? DEFAULT_LEASE_MODE;
  if (kind === 'slot' && mode === 'on' && (raw == null || !slotNamed(raw)) && (waiters || typeof env.lockDir === 'function')) {
    let older = waiters ?? [];
    if (!waiters) try { older = olderWaiters({ dir: env.lockDir(), psRows: env.psRows }); } catch { /* unread: as on */ }
    const said = olderWaitersProblem(older);
    if (said) return { mode: 'shadow', problem: problem ? `${problem}; ${said}` : said };
  }
  return { mode, problem };
}

// ---- lock wrappers of an older release -------------------------------------------------------------
// A lock run of this release that waits (with-lock.sh queue, slot-lease.mjs enqueue) writes
// `<pid>.lease` beside its waiting marker `<pid>`: it reads a slot kind the lease-kinds row does not name
// as on, so with the kind on it waits for a lease. A wrapper of an older release reads it as shadow and
// waits on the lock files alone, and its marker has no tag. (With the kind on, a run granted its lease
// also holds a free lock file, with-lock.sh, so such a wrapper queues behind it rather than beside it.)
export const LEASE_TAG = '.lease';
// The lock classes with a waiting directory of their own.
const WAIT_CLASSES = Object.freeze([...new Set(Object.values(LOCK_OF))]);
// The runs waiting for a lock in lock directory `dir` whose marker has no LEASE_TAG, as
// [{ pid, release }], `release` the name of the release folder its script runs from (releaseOfPid), or
// null where that does not read. A marker whose run has exited (admit-ledger.mjs liveWaiters, its start
// time checked where `psRows` is given) is removed, and so is a tag whose run has exited. The tag goes in
// before the marker and comes out after it, so a run is named only where, after the markers were read,
// its tag is missing and then its marker still there: a run of this release leaving the queue between
// those reads never reads as older.
/** @param {{ dir?: string, psRows?: any, isAlive?: (pid: any) => boolean, releaseOf?: (pid: any) => string | null }} [o] */
export function olderWaiters({ dir, psRows = null, isAlive = alive, releaseOf = releaseOfPid } = {}) {
  const out = [];
  for (const cls of WAIT_CLASSES) {
    const wdir = lockWaitingDir(cls, dir);
    const startsOf = psRows ? (pids) => ledgerStarts(pids, psRows) : null;
    const live = liveWaiters(cls, dir, { isAlive, startsOf });
    let names = [];
    try { names = readdirSync(wdir); } catch { continue; }
    const tagged = new Set(names.filter((n) => /^\d+\.lease$/.test(n)).map((n) => Number(n.slice(0, -LEASE_TAG.length))));
    const untagged = (pid) => !existsSync(join(wdir, `${pid}${LEASE_TAG}`)) && existsSync(join(wdir, String(pid)));
    for (const pid of live) if (!tagged.has(pid) && untagged(pid) && !out.some((w) => w.pid === pid)) out.push({ pid, release: releaseOf(pid) });
    for (const pid of tagged) if (!isAlive(pid)) try { unlinkSync(join(wdir, `${pid}${LEASE_TAG}`)); } catch { /* gone already */ }
  }
  return out;
}
// The release folder (<desk home>/releases/<name>/bin) the script process `pid` runs from, read from
// the file bash holds its script open on (descriptor 255): /proc on Linux, else lsof. -> name or null.
export function releaseOfPid(pid) {
  let path = null;
  try { path = readlinkSync(`/proc/${pid}/fd/255`); } catch {
    try {
      const out = execFileSync('lsof', ['-a', '-p', String(pid), '-d', '255', '-Fn'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
      path = out.split('\n').find((l) => l.startsWith('n'))?.slice(1) ?? null;
    } catch { /* no lsof, or no such descriptor */ }
  }
  return /\/releases\/([^/]+)\/bin\/[^/]+$/.exec(path ?? '')?.[1] ?? null;
}

// The pool a lease of `kind` on `key` draws from: { pool, key, capacity, one, many }, `one` naming it
// when it holds one unit and `many` its units when it holds more. `caps` is capacities().
export function poolOf(kind, key, caps) {
  const k = String(key ?? '').trim();
  if (!KINDS.includes(kind)) throw usage(`unknown lease kind "${kind ?? ''}": want one of ${KINDS.join(', ')}`);
  if (!k) throw usage(`a ${kind} lease needs a key`);
  switch (kind) {
    case 'port': {
      const n = whole(k);
      if (!n || n > 65535) throw usage(`a port lease's key is a port number from 1 to 65535, not "${k}"`);
      return { pool: `port:${n}`, key: String(n), capacity: 1, one: `port ${n}`, many: `leases on port ${n}` };
    }
    case 'slot': {
      const p = SLOTS[k];
      if (!p) throw usage(`a slot lease's key is one of ${Object.keys(SLOTS).join(', ')}, not "${k}"`);
      if (p === 'heavy') return { pool: 'slot:heavy', key: k, capacity: caps.heavy, one: 'the heavy slot', many: 'heavy slots' };
      if (p === 'job') return { pool: 'slot:job', key: k, capacity: caps.job ?? 1, one: 'a job token', many: 'job tokens' };
      return { pool: `slot:${p}`, key: k, capacity: p === 'light' ? caps.light ?? 1 : 1, one: `the ${p} slot`, many: `${p} slots` };
    }
    case 'preview-build':
      return { pool: `preview-build:${k}`, key: k, capacity: caps.previewBuild, one: `the preview-build slot for ${k}`, many: `preview-build slots for ${k}` };
    case 'merge':
      if (!/^[\w.-]+\/[\w.-]+@\S+$/.test(k)) throw usage(`a merge lease's key is <owner>/<repo>@<base>, not "${k}"`);
      return { pool: `merge:${k}`, key: k, capacity: 1, one: `merges into ${k}`, many: `merges into ${k}` };
    // One production action at a time per repo (merge-lease.mjs prod, promotion.mjs prodHold).
    case 'prod':
      if (!/^[\w.-]+\/[\w.-]+$/.test(k)) throw usage(`a prod lease's key is <owner>/<repo>, not "${k}"`);
      return { pool: `prod:${k}`, key: k, capacity: 1, one: `production actions in ${k}`, many: `production actions in ${k}` };
    default: // mem
      if (caps.mem == null) throw usage("a mem lease needs the machine profile's memory-ceiling-gb, which is unset (desk-env machine get memory-ceiling-gb)");
      return { pool: 'mem', key: k, capacity: caps.mem, one: '1 GiB of memory', many: 'GiB of memory' };
  }
}

// Each pid's process start time, or null for one not running (a zombie counts as exited): from /proc
// on Linux, from one ps read (`psRows`, desk-env's) for them all elsewhere. -> Map pid -> start.
export function startTimes(pids, psRows) {
  const want = [...new Set(pids.filter((p) => Number.isInteger(p) && p > 0))];
  const out = new Map(want.map((p) => [p, null]));
  if (!want.length) return out;
  if (existsSync('/proc/self/stat')) {
    for (const p of want) {
      try {
        const s = readFileSync(`/proc/${p}/stat`, 'utf8');
        const f = s.slice(s.lastIndexOf(')') + 2).split(' '); // f[0] is field 3, the state
        if (f[0] !== 'Z') out.set(p, f[19]); // field 22, starttime
      } catch { /* not running */ }
    }
    return out;
  }
  // lstart prints local time, so it is read in UTC and the C locale (as hooks/desk-handoff.py
  // does): a command run under another TZ must read the same string for the same process.
  for (const r of psRows('pid=,stat=,lstart=', PS_UTC)) {
    if (out.has(r.pid) && !r.stat.startsWith('Z')) out.set(r.pid, r.lstart);
  }
  return out;
}
const PS_UTC = { LC_ALL: 'C', TZ: 'UTC0' };

// What `fn` gives now, or its error, for a later caller: () -> its value, or a throw of its error.
const early = (fn) => { try { const v = fn(); return () => v; } catch (e) { return () => { throw e; }; } };
// The process table, read before the store lock is waited for: under load one ps takes much of a second,
// and every other lease command waits behind the lock's holder. -> { at, psRows, startedSince }: `psRows()`
// gives the rows with the columns startTimes and suite-wait.mjs lockFileHolders read, throwing where ps
// failed; `startedSince(pid)` is whether a process the table does not hold runs now, as one that started
// while this one waited for the lock does. On Linux start times come from /proc, so the table is read only
// where `files`, the lock files' holders, are to be judged by it.
function readProcs(env, { files = false } = {}) {
  const at = Date.now();
  const rows = files || !existsSync('/proc/self/stat') ? early(() => env.psRows('pid=,stat=,etime=,lstart=', PS_UTC)) : () => [];
  const seen = early(() => new Set(rows().map((r) => r.pid)));
  return { at, psRows: rows, startedSince: (pid) => { const s = seen(); return s.size > 0 && !s.has(pid) && alive(pid); } };
}
// `env` as the pools' sizes are read from it under the store lock: the process table from `procs`, and
// the light slots, which read the free memory, as they were before the lock.
const lockedEnv = (env, procs) => ({ ...env, psRows: procs.psRows, startedSince: procs.startedSince,
  ...(env.lightLockSlots ? { lightLockSlots: early(() => env.lightLockSlots()) } : {}) });

// A process that is a Claude Code session: the claude binary, or node running the Claude Code CLI as
// its script, named by its entry point or by the `claude` link an npm install puts on the PATH (a
// `#!/usr/bin/env node` script shows in ps as `node <the link's path>`). `args` is ps's args column,
// which joins argv with spaces, so the script's path is matched across them: an npm prefix may hold one.
const CLAUDE_ENTRY = /(^|\/)@anthropic-ai\/claude-code\/cli\.m?js(\s|$)/;
const CLAUDE_LINK = /^(\S.*?\/)?claude(\s|$)/;
export const isClaudeProcess = (args) => {
  const words = String(args ?? '').trim().split(/\s+/);
  if (basename(words[0] ?? '') === 'claude') return true;
  if (!/^node(js)?$/.test(basename(words[0] ?? ''))) return false;
  const at = words.findIndex((w, i) => i > 0 && !w.startsWith('-'));
  if (at < 0) return false;
  const script = words.slice(at).join(' ');
  return CLAUDE_ENTRY.test(script) || CLAUDE_LINK.test(script);
};
// The nearest ancestor of `pid` that is a Claude Code session, or null. `rows` is
// psRows('pid=,ppid=,args=').
export function claudeAncestor(rows, pid) {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const seen = new Set();
  for (let p = byPid.get(pid)?.ppid; p > 1 && !seen.has(p); p = byPid.get(p)?.ppid) {
    seen.add(p);
    const r = byPid.get(p);
    if (!r) return null;
    if (isClaudeProcess(r.args)) return p;
  }
  return null;
}

// The pid an `--owner <value>` names: only `claude`, the Claude Code session above this process.
// Throws a usage error for any other value, or when no session is found. `env` is desk-env's exports.
export function ownerClaude(value, env) {
  if (value !== 'claude') throw usage(`--owner takes claude, not "${value}"`);
  const pid = claudeAncestor(env.psRows('pid=,ppid=,args='), process.pid);
  if (pid == null) throw usage('--owner claude: no Claude session was found above the caller');
  return pid;
}

export function readStore(file = storeFile()) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return { leases: [] };
    throw new LeaseStoreError(`the lease store ${file} is unreadable: ${e.message}`);
  }
  let s;
  try { s = JSON.parse(raw); } catch (e) { throw new LeaseStoreError(`the lease store ${file} is unreadable: ${e.message}`); }
  const ok = (l) => l && typeof l.id === 'string' && typeof l.pool === 'string' && Number.isInteger(l.units)
    && (l.owner === null || Number.isInteger(l.owner?.pid));
  if (!s || !Array.isArray(s.leases) || !s.leases.every(ok)) throw new LeaseStoreError(`the lease store ${file} is unreadable: it is not { leases: [...] } with an id, pool, units and owner on each`);
  const want = (w) => w && typeof w.pool === 'string' && Number.isInteger(w.units) && Number.isInteger(w.owner?.pid) && Number.isFinite(Date.parse(w.arrived));
  if (s.wants !== undefined && !(Array.isArray(s.wants) && s.wants.every(want))) throw new LeaseStoreError(`the lease store ${file} is unreadable: its wants are not a list with a pool, units, owner and arrival on each`);
  return s;
}

// ---- the process's clock against the computer's --------------------------------------------------
// How far this process's clock may be from the time the file system gives a file just written: well inside
// the ages at which the store's lock and its clearing lock (dir-lock.mjs) count as left behind.
const CLOCK_SLACK_MS = 2_000;
// The time the file system of `dir` gives a file written there now, and whether this process's clock
// disagrees with it: { at, now, wrong } in ms. The clock is read on both sides of the write, so a sleep or
// a correction of the computer's clock between the reads is no disagreement. null where no file can be
// written there: the lock taken next fails on that itself. The probe is named as a temporary copy, which
// desk-ui's watcher does not count as a change of state (scratch, desk-q-stamp.mjs).
function readClock(dir) {
  const probe = join(dir, `leases.clock.tmp.${process.pid}.${randomBytes(4).toString('hex')}`);
  let fd;
  try {
    mkdirSync(dir, { recursive: true });
    const before = Date.now();
    fd = openSync(probe, 'wx');
    const at = fstatSync(fd).mtimeMs;
    const now = Date.now();
    return { at, now, wrong: at < Math.min(before, now) - CLOCK_SLACK_MS || at > Math.max(before, now) + CLOCK_SLACK_MS };
  } catch { return null; } finally {
    if (fd !== undefined) {
      closeSync(fd);
      try { unlinkSync(probe); } catch { /* gone */ }
    }
  }
}
// Every change to the store starts here, so a process whose clock is wrong neither lapses nor dates a
// lease, nor judges the lock's age: it is refused as it is for a store that cannot be read.
const lockStore = (dir) => {
  const c = readClock(dir);
  if (c?.wrong) throw new LeaseClockError(`this process's clock disagrees with the computer's: it reads ${new Date(c.now).toISOString()}, and a file written now is dated ${new Date(c.at).toISOString()}`);
  const lockDir = `${storeFile(dir)}.lock`;
  lock(lockDir, { waitMs: STORE_LOCK_WAIT_MS, maxAgeMs: STORE_LOCK_MAX_AGE_MS, cmd: SELF, timeout: (pid) => {
    const h = lockHolder(lockDir);
    const held = h.heldMs == null ? '' : ` (held for ${Math.round(h.heldMs / 100) / 10}s${h.cmd ? ` by ${h.cmd}` : ''})`;
    return new LeaseStoreError(`the lease store lock ${lockDir} is held by pid ${h.pid ?? pid ?? '?'} past the ${STORE_LOCK_WAIT_MS / 1000}s wait${held}`);
  } });
  return lockDir;
};
const appendLog = (dir, entries, hold, { rotate = true } = {}) => {
  if (!entries.length) return;
  if (rotate) try { rotateLog(dir); } catch { /* left to grow: rotated at the next append */ }
  appendFileSync(logFile(dir), entries.map((e) => `${JSON.stringify({ at: new Date().toISOString(), ...e, hold_ms: hold })}\n`).join(''));
};
// Rotates the log once it has reached `cap` bytes, under the store lock: its trial start, and the
// clashes of the rotated file it replaces that a reader still counts (since the trial began, or within
// CLASH_DAYS), are written to logStartFile first, so a rotation cut short loses nothing readLog reads. The
// test lock's waits are kept before that (lock-waits.mjs), and where they cannot be, it does not rotate.
// -> whether it rotated.
export function rotateLog(dir = leaseDir(), cap = LOG_ROTATE_BYTES, now = Date.now()) {
  let size;
  try { size = statSync(logFile(dir)).size; } catch { return false; }
  if (size < cap) return false;
  keepWaits(dir, [rotatedLogFile(dir), logFile(dir)], now);
  const log = readLog({ dir });
  const since = Math.min(trialOf(log)?.start ?? Infinity, now - CLASH_DAYS * 86_400_000);
  // `merged`: the rotated log whose clashes these are, so a reader before the rename counts them once.
  // A retry after a rotation stopped before its rename finds them already kept, and takes them once.
  const merged = rotatedIno(dir), kept = keptLog(dir);
  const clashes = [...kept.clashes, ...rotatedClashes(kept, merged, readLogLines(rotatedLogFile(dir)))].filter((e) => Date.parse(e.at) >= since);
  writeJsonAtomic(logStartFile(dir), { first: log.first, restarted: log.restarted, clashes, ...(merged != null ? { merged } : {}) });
  renameSync(logFile(dir), rotatedLogFile(dir));
  return true;
}

// ---- the machine's load and memory, and a lock run's wait --------------------------------------
// The longest one reading may take: a reading that does not answer in time is left empty, so the
// measurement never adds to the wait it measures.
export const SAMPLE_TIMEOUT_MS = 250;
const SYSCTL_NAMES = ['vm.loadavg', 'kern.memorystatus_level', 'kern.memorystatus_vm_pressure_level', 'vm.compressor_bytes_used', 'hw.memsize', 'vm.swapusage'];
const GIB = 2 ** 30;
const num = (v) => { const n = Number(v); return v != null && String(v).trim() !== '' && Number.isFinite(n) ? n : null; };
const round = (n, places) => (n == null ? null : Math.round(n * 10 ** places) / 10 ** places);
const ratio = (a, b) => (a == null || !b ? null : a / b);
// `1046.25M` (vm.swapusage's unit-suffixed size) in GiB, or null.
const sizeGb = (s) => {
  const m = /^([\d.]+)([KMGT])$/.exec(String(s ?? '').trim());
  return m && num(m[1]) != null ? num(m[1]) * 1024 ** ('KMGT'.indexOf(m[2]) + 1) / GIB : null;
};
const runQuiet = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: SAMPLE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'ignore'] });

// The machine's load and memory now: { load_1m, mem_free_pct, mem_pressure, compressed_gb,
// swap_used_gb, mem_total_gb }, each null where it cannot be read. macOS answers one sysctl read
// (mem_free_pct is kern.memorystatus_level, memory_pressure's free %; mem_pressure the kernel's level,
// 1 normal, 2 warn, 4 critical); Linux reads /proc (mem_free_pct is MemAvailable of MemTotal,
// mem_pressure /proc/pressure/memory's `some avg10` %, compressed_gb zswap's pool). The one sampler:
// anything else that reads the machine's load or memory for a lock calls this, not a copy.
export function sampleLoad({ platform = process.platform, proc = '/proc', run = runQuiet, read = (p) => readFileSync(p, 'utf8') } = {}) {
  const out = { load_1m: null, mem_free_pct: null, mem_pressure: null, compressed_gb: null, swap_used_gb: null, mem_total_gb: null };
  const tryRead = (p) => { try { return read(p); } catch { return ''; } };
  if (platform === 'linux') {
    out.load_1m = num(tryRead(join(proc, 'loadavg')).split(/\s+/)[0]);
    const b = parseMeminfo(tryRead(join(proc, 'meminfo')));
    const total = b.MemTotal ?? null;
    const avail = ratio(b.MemAvailable ?? null, total);
    out.mem_free_pct = round(avail == null ? null : avail * 100, 1);
    out.mem_total_gb = round(ratio(total, GIB), 2);
    out.swap_used_gb = round(b.SwapTotal == null || b.SwapFree == null ? null : (b.SwapTotal - b.SwapFree) / GIB, 2);
    out.compressed_gb = round(ratio(b.Zswap ?? null, GIB), 2);
    out.mem_pressure = num(/^some\b.*?\bavg10=([\d.]+)/m.exec(tryRead(join(proc, 'pressure', 'memory')))?.[1]);
    return out;
  }
  // `sysctl <names>` prints `name: value` for each name it knows, so one it does not leaves only
  // that reading empty; a run that fails or times out keeps whatever it printed.
  let text = '';
  try { text = run('sysctl', SYSCTL_NAMES); } catch (e) { text = typeof e?.stdout === 'string' ? e.stdout : ''; }
  const v = {};
  for (const line of String(text ?? '').split('\n')) {
    const at = line.indexOf(':');
    if (at > 0) v[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  out.load_1m = num(/^\{?\s*([\d.]+)/.exec(v['vm.loadavg'] ?? '')?.[1]);
  out.mem_free_pct = num(v['kern.memorystatus_level']);
  out.mem_pressure = num(v['kern.memorystatus_vm_pressure_level']);
  out.compressed_gb = round(ratio(num(v['vm.compressor_bytes_used']), GIB), 2);
  out.mem_total_gb = round(ratio(num(v['hw.memsize']), GIB), 2);
  out.swap_used_gb = round(sizeGb(/\bused = (\S+)/.exec(v['vm.swapusage'] ?? '')?.[1]), 2);
  return out;
}

// What a lock run's queued, grant, refuse or gave-up line says about its wait: its class, its
// worktree, the seconds it has waited, how many other runs wait for the same lock, and the load
// and memory (sampleLoad) at that moment. Where given, its caller's class (lock-priority.mjs
// callerClass: repair or standing) and the modes in force as it waited, the lock-priority-repair
// lever's (`priority`), the slot kind's (`broker`) and the lock-order row's (`order`), and the lane it
// waited in (`lane`: express, the light lock's express lane; repair, the heavy pool's repair lane; else
// shared), which gate-report.mjs reads. A run that fell back to the lock files with the slot kind on
// says why (`fallback`), and, where it could not count the held leases there, why not (`unread`).
export const waitFields = ({ cls, worktree, waited, queue, sample, caller = null, priority = null, broker = null, order = null, lane = null, fallback = null, unread = null }) => ({
  class: cls, worktree, wait_s: waited, queue,
  load_1m: sample?.load_1m ?? null, mem_free_pct: sample?.mem_free_pct ?? null, compressed_gb: sample?.compressed_gb ?? null,
  ...(caller ? { caller } : {}), ...(priority ? { priority_mode: priority } : {}), ...(broker ? { slot_mode: broker } : {}),
  ...(order ? { order_mode: order } : {}), ...(lane ? { lane } : {}), ...(fallback ? { fallback } : {}), ...(unread ? { leases_unread: unread } : {}),
});

// Appends one line to the log without the store lock: a lock run's queued, grant or gave-up line
// where no lease carries it. One short append is atomic, and a lock run must never queue behind the
// store to say it waited. A process whose clock is wrong dates its line by the computer's (readClock).
// Never throws: a log that cannot be written loses the line, not the run.
export function logEvent(entry, { dir = leaseDir() } = {}) {
  try {
    mkdirSync(dir, { recursive: true });
    const c = readClock(dir);
    appendFileSync(logFile(dir), `${JSON.stringify({ at: new Date(c?.wrong ? c.at : Date.now()).toISOString(), ...entry })}\n`);
    return true;
  } catch { return false; }
}

// fn(store, log) reads and changes the store under its lock; the store is written after if it changed,
// and each entry fn logged is appended with how long the lock was held, then handed to `after`, where
// given, once the lock is let go. log(entry, more): `more()`, where given, returns further fields whose
// reading starts processes (a lock run's wait), so it is called, and the entries appended, once the lock
// is let go, each dated when it was logged; a `more` that fails leaves its entry without them. fn itself
// starts no process: readProcs reads the process table before this is called. -> fn's result.
export function withStore(dir, fn, after = null) {
  const file = storeFile(dir);
  const lockDir = lockStore(dir);
  const t0 = performance.now();
  const held = () => Math.round(performance.now() - t0);
  let entries = [];
  const late = new Map();
  let out, hold;
  try {
    const store = readStore(file);
    const was = JSON.stringify(store);
    out = fn(store, (e, more = null) => {
      const entry = { at: new Date().toISOString(), ...e };
      entries.push(entry);
      if (more) late.set(entry, more);
    });
    if (JSON.stringify(store) !== was) writeJsonAtomic(file, store);
    if (late.size) try { rotateLog(dir); } catch { /* left to grow, as appendLog leaves it */ }
    hold = held();
    if (!late.size) appendLog(dir, entries, hold);
  } finally { unlock(lockDir); }
  if (late.size) {
    entries = entries.map((e) => {
      try { return { ...e, ...late.get(e)?.() }; } catch { return e; /* the entry goes without them */ }
    });
    appendLog(dir, entries, hold, { rotate: false });
  }
  after?.(entries);
  return out;
}

const brief = (l) => ({ id: l.id, kind: l.kind, key: l.key, units: l.units, owner: l.owner, label: l.label });

// Why lease `l` has lapsed at `t`, or null while it holds. `starts` holds the start times read for
// the owners (startTimes).
function lapseOf(l, starts, t) {
  const expires = Date.parse(l.expires);
  if (l.owner === null) return t > expires ? { why: 'TTL passed', detail: `no owner, and its ${l.ttl}s TTL passed at ${l.expires}` } : null;
  const now = starts.get(l.owner.pid);
  if (now == null || now !== l.owner.start) return { why: 'owner exited', ...(now != null ? { detail: `pid ${l.owner.pid} now belongs to a process started ${now}` } : {}) };
  if (l.kind !== 'slot' && t > expires + l.ttl * 1000) return { why: 'hard lapse', detail: `pid ${l.owner.pid} is alive but has not renewed it in twice its ${l.ttl}s TTL` };
  return null;
}
// Drops every lease that has lapsed, logging each, and adding each to `lapsed` when given.
function sweep(store, log, starts, t, lapsed = null) {
  store.leases = store.leases.filter((l) => {
    const gone = lapseOf(l, starts, t);
    if (gone) { log({ event: 'lapse', ...brief(l), ...gone }); lapsed?.push({ ...brief(l), ...gone }); }
    return !gone;
  });
}
// The start times of the store's owners and of the pids `more`, from `procs` (readProcs, or desk-env's
// exports with no lock held). An owner that has started since the table was read has the start recorded.
function ownerStarts(store, procs, more = []) {
  const owners = [...store.leases.flatMap((l) => l.owner ?? []), ...(store.wants ?? []).flatMap((w) => (w.left == null && w.away == null ? w.owner : []))];
  const starts = startTimes([...owners.map((o) => o.pid), ...more], procs.psRows);
  for (const o of owners) if (starts.get(o.pid) == null && procs.startedSince?.(o.pid)) starts.set(o.pid, o.start);
  return starts;
}

// ---- the queue: who waits for a pool, oldest first --------------------------------------------
// A request that names its `queue` ({ worktree, cmd, express }: a lock run, slot-lease.mjs) with its
// kind on holds a want while it waits: { want, pool, key, units, owner, label, worktree, cmd, arrived,
// express?, left? }. A pool's free units go to its live wants in the order they arrived, so a request
// is granted only where the units the older live wants ask for leave room for it. A run that gives up
// at its deadline is marked `left` and keeps its place for REJOIN_S seconds, served to nobody, for the
// next request from the same worktree with the same command to take back; a want whose owner exits
// without giving up is dropped.
//
// With the machine profile's lock-durable-requests on, a request whose queue names `resumable` ({ repo,
// ticket }: the batch ticket whose resume the pass starts) is durable: when its owner exits or gives up
// it is marked `away` and keeps its place, for the resume (a request naming the same resumable for the
// pool) to take back. When room frees for an away want it is `offered` that room, held from everyone
// behind it for lock-handoff-min minutes; a resume that has not started by then misses, and the want is
// `passed`: it keeps its place while the next request takes that slot, and is offered the next slot a
// grant in its pool and a later release free. One that has missed twice goes to the back then
// (`requeued`, the time its place now counts from); one that misses again after that is `idle`: it keeps
// its place for its resume but is offered no more slots, so a request whose pass has stopped cannot hold
// slots for ever. The pass drops the away wants of tickets
// that ended (dropRequests) and moves their handoffs on each run (advanceRequests). Each offer wakes the
// batch of the ticket it is held for (wakeOffered), so its resume starts within a tick rather than at the
// batch's next timed pass; a pass that runs with the offer standing and does not resume the ticket hands
// the slot on (declineOffers), and an offer whose batch was not woken waits out lock-handoff-min.
const REJOIN_S = 120;
const MISSES_BEFORE_BACK = 2;
const iso = (t) => new Date(t).toISOString();
// Where a want's place counts from: its arrival, or when it last went to the back.
const placeOf = (w) => Date.parse(w.requeued ?? w.arrived);
const byArrival = (a, b) => placeOf(a) - placeOf(b);
const wantBrief = (w) => ({ want: w.want, kind: w.kind, key: w.key, pool: w.pool, owner: w.owner, label: w.label, worktree: w.worktree, arrived: w.arrived,
  ...(w.resumable ? { resumable: w.resumable } : {}) });
// The lock-durable-requests lever, and lock-handoff-min in ms, from the machine profile through `env`.
const durableOn = (env) => { try { return lockDurableOn(env?.machineValue?.(LOCK_DURABLE_KEY)); } catch { return false; } };
// Whether lock-exit-resume acts, read through `env` (desk-env's exports): the lever `on`, with the slot
// kind on and durable requests on, so a worker's request outlives it for its resume. The one rule both
// ends of the handoff read: slot-lease.mjs exitMode (the worker reclaims its request) and the pass (it
// keeps the request for a lock park, else drops it). Throws where the profile cannot be read.
export const lockExitActs = (env) => lockExitMode(env.machineValue(LOCK_EXIT_KEY)) === 'on' && kindMode('slot', env).mode === 'on' && durableOn(env);
function handoffMs(env) {
  let v = null;
  try { v = env?.machineValue?.(LOCK_HANDOFF_KEY); } catch { /* unread: the default */ }
  const n = num(v);
  return (n != null && n > 0 ? n : LOCK_HANDOFF_MIN) * 60_000;
}
// A queue's `resumable` as a want stores it, or null where it does not name a repo and a ticket.
const resumeOf = (q) => {
  const r = q?.resumable;
  return r && typeof r.repo === 'string' && r.repo.trim() && typeof r.ticket === 'string' && r.ticket.trim() ? { repo: r.repo.trim(), ticket: r.ticket.trim() } : null;
};
const sameResume = (a, b) => !!a && !!b && a.repo === b.repo && a.ticket === b.ticket;
// Marks want `w` away at `t`, with why, keeping its place.
const goAway = (w, log, t, why) => {
  w.away = iso(t);
  delete w.left;
  log({ event: 'keep', ...wantBrief(w), why });
};
// Drops each want whose owner has exited without giving up, and each given-up place past REJOIN_S. With
// `durable`, a resumable want whose owner exited is kept away instead; without it, away wants are dropped.
function sweepWants(store, log, starts, t, durable) {
  if (!store.wants) return;
  store.wants = store.wants.filter((w) => {
    let why = null;
    if (w.left != null) why = t - Date.parse(w.left) > REJOIN_S * 1000 ? `gave up at ${w.left}, and nobody took the place back in ${REJOIN_S}s` : null;
    else if (w.away != null) why = durable ? null : 'its owner exited, and durable lock requests are off';
    else if (starts.get(w.owner.pid) !== w.owner.start) {
      if (durable && w.resumable) goAway(w, log, t, 'owner exited, and the request is resumable, so it keeps its place');
      else why = 'owner exited';
    }
    if (why) log({ event: 'drop', ...wantBrief(w), why });
    return !why;
  });
  if (!store.wants.length) delete store.wants;
}
// The lock-order row and its bounds from the machine profile through `env`: { mode, passLimit, capMs }.
function lockOrder(env) {
  const read = (k) => { try { return env?.machineValue?.(k); } catch { return null; } };
  const pass = num(read(LOCK_PASS_LIMIT_KEY)), cap = num(read(LOCK_STANDING_CAP_KEY));
  return { mode: lockOrderMode(read(LOCK_ORDER_KEY)), passLimit: pass != null && Number.isInteger(pass) && pass >= 1 ? pass : LOCK_PASS_LIMIT,
    capMs: (cap != null && cap > 0 ? cap : LOCK_STANDING_CAP_MIN) * 60_000 };
}
// Whether want `x` can take a slot now: it is not away, or it is away and a slot is offered to it.
const servable = (x) => x.away == null || x.offered != null;
// Pool `p`'s wants in the order they are served at `t` under `order` (lockOrder): `inOrder` is arrival
// order; `bounded` keeps the standing wants in arrival order and puts the repairs' wants (lock-priority.mjs)
// before them, but after the last one that is overdue: passed over by repairs `passLimit` times, waiting
// over `capMs`, or holding a slot offered for its resume, before or after the resume came (`handoff`).
// `live` is `bounded` with lock-order fifo-repair-bounded, else `inOrder`.
function poolOrder(store, p, order, t) {
  const inOrder = (store.wants ?? []).filter((x) => x.pool === p.pool && x.left == null).sort(byArrival);
  if (order.mode === 'fifo') return { inOrder, bounded: inOrder, live: inOrder };
  const overdue = (x) => servable(x) && (x.offered != null || x.handoff != null || (x.passedOver ?? 0) >= order.passLimit || t - placeOf(x) > order.capMs);
  const standing = inOrder.filter((x) => x.priority !== 'repair');
  const k = standing.findLastIndex(overdue) + 1;
  const bounded = [...standing.slice(0, k), ...inOrder.filter((x) => x.priority === 'repair'), ...standing.slice(k)];
  return { inOrder, bounded, live: order.mode === 'fifo-repair-bounded' ? bounded : inOrder };
}
// As want `w` of pool `p`, still queued, is granted under `order` at `t`: with lock-order
// fifo-repair-bounded, a repair's grant passes over each standing want that arrived before it, counted
// on that want and logged; in shadow, where the bounded order of the wants that can take a slot differs
// from their arrival order, a would-serve line records the order the bounded one would serve them in.
function settleOrder(store, log, p, w, order, t) {
  if (order.mode === 'fifo') return;
  const { inOrder, bounded } = poolOrder(store, p, order, t);
  if (order.mode === 'shadow') {
    const now = inOrder.filter(servable), would = bounded.filter(servable);
    if (would.some((x, i) => x !== now[i])) {
      log({ event: 'would-serve', ...wantBrief(w), served: w.want, would_serve: would[0].want, waiting: inOrder.length,
        order: would.map((x) => ({ want: x.want, owner: x.owner, caller: x.priority === 'repair' ? 'repair' : 'standing' })) });
    }
    return;
  }
  if (w.priority !== 'repair') return;
  for (const x of inOrder.slice(0, inOrder.indexOf(w))) {
    if (x.priority === 'repair') continue;
    x.passedOver = (x.passedOver ?? 0) + 1;
    log({ event: 'pass-over', ...wantBrief(x), by: w.want, passed_over: x.passedOver, limit: order.passLimit });
  }
}
// Takes the slot offered to away want `w` back at `t` as a missed handoff, logged as `event` with why:
// it is passed, offered the next slot a grant in its pool frees, or, past MISSES_BEFORE_BACK misses, idle.
function missOffer(w, log, t, event, why) {
  w.misses = (w.misses ?? 0) + 1;
  log({ event, ...wantBrief(w), offered: w.offered, misses: w.misses, why });
  delete w.offered;
  if (w.misses > MISSES_BEFORE_BACK) {
    w.idle = iso(t);
    log({ event: 'idle', ...wantBrief(w), why: `its resume missed the handoff again after going to the back of the queue, ${w.misses} misses in all, so it keeps its place but is offered no more slots` });
  } else w.passed = iso(t);
}
// Moves pool `p`'s away wants on at `t`, with `held` units of it held, and returns the wants that count
// ahead of those behind them, in order: every live one, and each away one offered or still waiting for
// room. An away want room has freed for is offered it; one offered past `limit` ms misses and is passed;
// a passed one is offered again once a slot frees after a grant (`refilled`), or after its second miss
// goes to the back; after a miss there it is idle, counted by nobody and offered nothing. An offer whose
// room has gone (the pool shrank) is withdrawn with no miss, and the want waits for room again. `order`
// is lockOrder's, the order the pool is served in; `own` the units headroom admission added to the pool
// for the run now asking, which are offered to nobody else, as they go when that run does.
function advanceWants(store, log, p, held, t, limit, order, own = 0) {
  const walk = () => {
    const counted = [];
    let ahead = 0, moved = false;
    for (const w of poolOrder(store, p, order, t).live) {
      const count = () => { counted.push(w); ahead += w.units; };
      if (w.away == null) { count(); continue; }
      const room = held + ahead + w.units + own <= p.capacity;
      if (w.offered != null) {
        if (held + ahead + w.units > p.capacity) {
          log({ event: 'withdraw', ...wantBrief(w), offered: w.offered, why: 'the pool has no room left for the slot offered to it, so it waits for the next one' });
          delete w.offered;
          count();
          continue;
        }
        if (t - Date.parse(w.offered) <= limit) { count(); continue; }
        missOffer(w, log, t, 'miss', `its resume did not start within ${limit / 60_000} minutes of the slot freeing for it, so the slot goes to the next request`);
        continue;
      }
      if (w.idle != null) continue;
      if (w.passed != null) {
        if (!(room && w.refilled)) continue;
        delete w.passed; delete w.refilled;
        if (w.misses === MISSES_BEFORE_BACK) {
          w.requeued = iso(t);
          log({ event: 'requeue', ...wantBrief(w), why: `its resume missed the handoff ${MISSES_BEFORE_BACK} times, so it goes to the back of the queue` });
          moved = true;
          continue;
        }
      }
      if (room) {
        w.offered = iso(t);
        log({ event: 'offer', ...wantBrief(w), why: `a slot is free for it, held for its resume for ${limit / 60_000} minutes` });
      }
      count();
    }
    return { counted, moved };
  };
  const first = walk();
  // A want sent to the back takes its new place before the queue is counted.
  return first.moved ? walk().counted : first.counted;
}
// Wakes the batch whose ticket each offer in `entries` is held for (env.wakeBatch, desk-env's: a file in
// its repo's exits folder, which starts a supervisor tick that passes that batch), so the resume starts
// at once rather than at the batch's next timed pass. Each wake is logged; one that cannot be made
// leaves the hold to lock-handoff-min as before. Never throws.
function wakeOffered(entries, env, dir) {
  for (const e of entries) {
    if (e.event !== 'offer' || !e.resumable || typeof env?.wakeBatch !== 'function') continue;
    const { repo, ticket } = e.resumable;
    let woke;
    try { woke = { file: env.wakeBatch(repo, ticket) }; } catch (err) { woke = { failed: String(err?.message ?? err).split('\n')[0] }; }
    logEvent({ event: 'wake', want: e.want, pool: e.pool, resumable: e.resumable, ...woke }, { dir });
  }
}
// After a grant in pool `p`, each passed want there waits for the slot after it.
const refill = (store, p) => { for (const w of store.wants ?? []) if (w.pool === p.pool && w.passed != null) w.refilled = true; };
// The field a repair's want carries (lock-priority.mjs): its class.
const repairOf = (q) => (q.priority === 'repair' ? { priority: 'repair' } : {});
// The want of a request owned by `owner`: its own live one, else (with `durable`) the away want its
// resumable names, taken back at its place, else a given-up place from the same worktree and command,
// taken back with its arrival, else a new one at the back.
function joinQueue(store, log, req, p, owner, t, durable) {
  const q = req.queue;
  const wants = (store.wants ??= []);
  const mine = wants.find((w) => w.pool === p.pool && w.left == null && w.away == null && w.owner.pid === owner.pid && w.owner.start === owner.start);
  if (mine) return mine;
  const resumable = durable ? resumeOf(q) : null;
  const away = resumable && wants.find((w) => w.pool === p.pool && w.away != null && sameResume(w.resumable, resumable));
  if (away) {
    log({ event: 'resume', ...wantBrief(away), was: away.owner, away: away.away, ...(away.offered ? { offered: away.offered } : {}), owner });
    // A resume that comes for a slot held for it keeps that slot's hold as `handoff` (poolOrder).
    const handoff = away.offered;
    for (const k of ['away', 'offered', 'passed', 'refilled', 'misses', 'idle', 'priority', 'handoff']) delete away[k];
    return Object.assign(away, { owner, units: req.units, label: req.label, worktree: q.worktree, cmd: q.cmd, express: !!q.express, ...repairOf(q), ...(handoff ? { handoff } : {}) });
  }
  const back = wants.filter((w) => w.pool === p.pool && w.left != null && w.worktree === q.worktree && w.cmd === q.cmd).sort(byArrival)[0];
  if (back) {
    log({ event: 'rejoin', ...wantBrief(back), was: back.owner, left: back.left, owner });
    delete back.left;
    delete back.priority;
    return Object.assign(back, { owner, units: req.units, label: req.label, express: !!q.express, ...repairOf(q), ...(resumable ? { resumable } : {}) });
  }
  const w = { want: `W-${randomBytes(5).toString('hex')}`, kind: req.kind, pool: p.pool, key: p.key, units: req.units, owner, label: req.label,
    worktree: q.worktree, cmd: q.cmd, arrived: new Date(t).toISOString(), express: !!q.express, ...repairOf(q), ...(resumable ? { resumable } : {}) };
  wants.push(w);
  return w;
}
const leaveQueue = (store, w) => {
  store.wants = store.wants.filter((x) => x !== w);
  if (!store.wants.length) delete store.wants;
};
// Moves the away wants of every pool that has one on at `t` (advanceWants), counting each pool's held
// units from its leases and from `outside(p, leases)`, tryAcquire's lock-file holders, where given. A
// pool whose size cannot be read is left as it is.
function advanceAway(store, log, env, t, caps, outside, procs) {
  const pools = new Map();
  for (const w of store.wants ?? []) if (w.away != null && !pools.has(w.pool)) pools.set(w.pool, w);
  if (!pools.size) return;
  let c = caps;
  try { c ??= capacities(env); } catch { return; }
  for (const w of pools.values()) {
    let p;
    try { p = poolOf(w.kind, w.key, c); } catch { continue; }
    advanceWants(store, log, p, heldIn(store, p, outside ? outside(p, store.leases, procs) : []).held, t, handoffMs(env), lockOrder(env));
  }
}
// The resumable wants of `store` as the pass reads them.
const requestRows = (store) => (store.wants ?? []).filter((w) => w.resumable).map((w) => ({ want: w.want, pool: w.pool, repo: w.resumable.repo, ticket: w.resumable.ticket,
  arrived: w.arrived, away: w.away ?? null, offered: w.offered ?? null, passed: w.passed ?? null, misses: w.misses ?? 0, idle: w.idle ?? null, ...(w.requeued ? { requeued: w.requeued } : {}) }));
// The resumable requests in the queue, read without the store lock and changing nothing:
// [{ want, pool, repo, ticket, arrived, away, offered, passed, misses, idle, requeued? }]. Throws
// LeaseStoreError when the store cannot be read.
export const resumableRequests = ({ dir = leaseDir() } = {}) => requestRows(readStore(storeFile(dir)));
// Under the store lock: lapses what has lapsed, keeps or drops wants whose owner exited as
// lock-durable-requests says, and moves every pool's handoffs on, so a slot that freed with nobody
// polling is offered and a missed handoff passes on. `outside` is tryAcquire's: the lock-file holders
// that hold a slot with no lease. -> resumableRequests' rows as they then stand.
export function advanceRequests({ env, dir = leaseDir(), now = Date.now, caps = null, outside = null }) {
  const procs = readProcs(env, { files: !!outside });
  const sizes = lockedEnv(env, procs);
  return withStore(dir, (store, log) => {
    const t = now();
    const starts = ownerStarts(store, procs);
    sweep(store, log, starts, t);
    sweepWants(store, log, starts, t, durableOn(env));
    advanceAway(store, log, sizes, t, caps, outside, procs);
    return requestRows(store);
  }, (entries) => wakeOffered(entries, env, dir));
}
// Takes back each slot still offered to the requests `declines` names ([{ repo, ticket, offered, why }])
// under the store lock: the pass their batch ran with that offer standing did not resume the ticket, so
// the slot goes to the next request rather than waiting out lock-handoff-min. Each counts as a missed
// handoff (missOffer), logged as `decline` with its why; an offer made since (`offered` differs) stays.
// -> how many were taken back.
export function declineOffers(declines, { dir = leaseDir(), now = Date.now } = {}) {
  return withStore(dir, (store, log) => {
    let n = 0;
    for (const w of store.wants ?? []) {
      const d = w.away != null && w.offered != null && declines.find((x) => sameResume(w.resumable, x) && x.offered === w.offered);
      if (d) { missOffer(w, log, now(), 'decline', d.why); n++; }
    }
    return n;
  });
}
// Removes the away wants of the tickets `drops` names ([{ repo, ticket, why }]) under the store lock,
// logging each with its why; a want whose owner runs is its live run's and is kept. -> how many went.
export function dropRequests(drops, { dir = leaseDir() } = {}) {
  return withStore(dir, (store, log) => {
    let n = 0;
    if (!store.wants) return n;
    store.wants = store.wants.filter((w) => {
      const d = w.away != null && drops.find((x) => sameResume(w.resumable, x));
      if (d) { log({ event: 'drop', ...wantBrief(w), why: d.why }); n++; }
      return !d;
    });
    if (!store.wants.length) delete store.wants;
    return n;
  });
}

const holderText = (l) => `${l.label} (${l.owner ? `pid ${l.owner.pid}` : 'no owner'}, ${l.id ? `lease ${l.id}` : 'no lease'}${l.units > 1 ? `, ${l.units} units` : ''})`;
// Why an acquire of `units` from pool `p` is refused, with `holders` holding `held` units of it: the
// pool is full, or the room it has goes to runs that waited longer (the queue).
export function refusal(p, units, holders, held) {
  const who = holders.map(holderText).join('; ');
  if (held + units <= p.capacity) return `${held} of ${p.capacity} ${p.many} are held, and runs that started to wait earlier are served first`;
  if (p.capacity === 1) return `${p.one} is held by ${who}`;
  if (held >= p.capacity) return `all ${p.capacity} ${p.many} are held: ${who}`;
  return `${held} of ${p.capacity} ${p.many} are held, and this asks for ${units}: ${who}`;
}

// The leases pool `p` holds, then `outside` (the pool's holders that hold no lease, a unit each, as
// { label, owner }), and the units they all hold.
const heldIn = (store, p, outside = []) => {
  const holders = [...store.leases.filter((l) => l.pool === p.pool), ...outside.map((o) => ({ ...o, units: 1 }))];
  return { holders, held: holders.reduce((n, l) => n + l.units, 0) };
};

const newLease = (req, p, owner, t, id = `L-${randomBytes(5).toString('hex')}`) => ({ id, kind: req.kind, key: p.key, pool: p.pool, units: req.units,
  owner, label: req.label, ttl: req.ttl, acquired: new Date(t).toISOString(), expires: new Date(t + req.ttl * 1000).toISOString() });

// Places a lease in pool `p` under the store lock, as a grant (`event` 'grant') or a renew's
// re-create. Over capacity it is refused, or in shadow granted with a would-refuse logged naming
// every holder. `ahead` is the units older waiters ask for first (the queue), and `at` the fields a
// refuse or gave-up line adds for the run's place in it, and `outside` heldIn's. `note(event)`, where
// given, returns fields added to the grant, refuse or gave-up line (a lock run's wait, waitFields). ->
// { lease, shadow? } or { refused }.
function place(store, log, req, p, owner, t, { mode, final, waited, id, event = 'grant', note = null, ahead = 0, at = null, outside = [] }) {
  const { holders, held } = heldIn(store, p, outside);
  const fits = held + ahead + req.units <= p.capacity;
  const why = fits ? null : refusal(p, req.units, holders, held);
  if (!fits && mode !== 'shadow') {
    if (final) {
      const e = waited ? 'gave-up' : 'refuse';
      log({ event: e, kind: req.kind, key: p.key, units: req.units, owner, label: req.label, why, ...(waited ? { wait_s: waited } : {}), ...at }, note && (() => note(e)));
    }
    return { refused: why };
  }
  const lease = newLease(req, p, owner, t, id);
  if (!fits) log({ event: 'would-refuse', kind: req.kind, key: p.key, units: req.units, owner, label: req.label, holders: holders.map(brief), why });
  store.leases.push(lease);
  log({ event, ...brief(lease), ttl: lease.ttl, expires: lease.expires }, note && (() => note(event)));
  return fits ? { lease } : { lease, shadow: why };
}

// The owner a request names: { pid } for a process, or null for none (`pid` null).
function ownerOf(req, starts) {
  if (req.pid == null) return null;
  const start = starts.get(req.pid);
  if (start == null) throw usage(`the owner pid ${req.pid} is not running`);
  return { pid: req.pid, start };
}

// The live ownerless lease in pool `p` that a request with no owner and the same label already holds:
// one PR's preview builds take one unit however many pushes or reruns start them.
const sameHolder = (store, req, p) => (req.pid == null && req.label && req.label !== 'unlabelled'
  ? store.leases.find((l) => l.pool === p.pool && l.owner === null && l.label === req.label) : null);

// ---- front claims: an ownerless request that has waited too long ------------------------------
// An ownerless request (a preview build's) has no process to hold a want, so it is not queued: each
// try takes a unit only if one is free. A request with `front` (a base sync that has waited past its
// bound, pass.mjs) that is refused leaves a claim instead: { pool, label, units, arrived, expires }.
// While a claim is live, every other request for the pool counts its units ahead, so the next unit
// that frees goes to the claimant's next try, whatever takes the slot between its tries. Claims are
// served oldest first; one lapses at its expiry (the request's TTL, renewed by each try), so a
// claimant that stops asking frees the pool, and is dropped once its request is granted.
function sweepClaims(store, log, t) {
  if (!store.claims) return;
  store.claims = store.claims.filter((c) => {
    const gone = t > Date.parse(c.expires);
    if (gone) log({ event: 'claim-lapse', pool: c.pool, label: c.label, arrived: c.arrived });
    return !gone;
  });
  if (!store.claims.length) delete store.claims;
}
// The units pool `p`'s live claims put ahead of `req`: every other label's, or for a front request
// only the claims older than its own.
function claimsAhead(store, req, p) {
  const claims = (store.claims ?? []).filter((c) => c.pool === p.pool).sort(byArrival);
  const mine = req.front ? claims.findIndex((c) => c.label === req.label) : -1;
  const before = req.front ? claims.slice(0, mine < 0 ? claims.length : mine) : claims.filter((c) => c.label !== req.label); // cut-ok: a list
  return before.reduce((n, c) => n + c.units, 0);
}
function settleClaim(store, log, req, p, t, granted) {
  if (!req.front || req.pid != null) return;
  const claims = (store.claims ??= []);
  const mine = claims.find((c) => c.pool === p.pool && c.label === req.label);
  if (granted) {
    if (mine) { store.claims = claims.filter((c) => c !== mine); log({ event: 'claim-served', pool: p.pool, label: req.label, arrived: mine.arrived }); }
  } else if (mine) mine.expires = new Date(t + req.ttl * 1000).toISOString();
  else {
    claims.push({ pool: p.pool, label: req.label, units: req.units, arrived: new Date(t).toISOString(), expires: new Date(t + req.ttl * 1000).toISOString() });
    log({ event: 'claim', pool: p.pool, label: req.label });
  }
  if (!store.claims.length) delete store.claims;
}

// One try at a lease. req: { kind, key, units, ttl, label, pid (null: no owner), final, waited, front?,
// admitted? }, `admitted` true where headroom admission grew the pool for this run (slot-lease.mjs);
// a refused try is logged only when `final` (a refuse with no wait, else gave-up). An ownerless
// request whose label a live ownerless lease of the pool holds renews that lease instead. With the kind
// on, a request with an owner that names its `queue` waits its turn in it (joinQueue); `lane()`, where
// given and the request's queue is `express`, is tried when the pool refuses it and it is the oldest
// live express waiter (the light lock's express lane, or the heavy pool's repair lane, true once
// taken). `wouldLane()`, where given, is the repair lane in shadow: the first time the pool refuses a
// repair's request while it is the oldest live repair waiting, a would-lane line is logged with the
// fields it returns. `caps` is capacities(), or a
// function read under the store lock. `env` is desk-env's exports; `note` is place()'s. With the kind
// on, `outside(p, leases)`, where given, names pool `p`'s holders that hold none of `leases` (a run on
// the lock files, slot-lease.mjs), read under the store lock, and each holds a unit. -> { lease,
// shadow? }, { lane: true }, or { refused: why, at? }, `at` its place in the queue: { position,
// waiting, held, capacity, next? }, `next` true where every want ahead of it is away with no slot offered.
export function tryAcquire(req, { env, dir = leaseDir(), caps = capacities(env), now = Date.now, mode = kindMode(req.kind, env).mode, note = null, lane = null, wouldLane = null, outside = null }) {
  const fresh = typeof caps === 'function';
  const sized = (e) => {
    const p = poolOf(req.kind, req.key, fresh ? caps(e) : caps);
    if (req.units > p.capacity) throw usage(`this asks for ${req.units} of ${p.many}, more than the ${p.capacity} there are`);
    return p;
  };
  if (!fresh) sized();
  const procs = readProcs(env, { files: mode === 'on' && !!outside });
  const sizes = fresh ? lockedEnv(env, procs) : env;
  return withStore(dir, (store, log) => {
    const p = sized(sizes);
    const t = now();
    const starts = ownerStarts(store, procs, req.pid == null ? [] : [req.pid]);
    sweep(store, log, starts, t);
    sweepClaims(store, log, t);
    const l = sameHolder(store, req, p);
    if (l) {
      Object.assign(l, { ttl: req.ttl, renewed: new Date(t).toISOString(), expires: new Date(t + req.ttl * 1000).toISOString() });
      log({ event: 'renew', ...brief(l), ttl: l.ttl, expires: l.expires });
      return { lease: l, renewed: true };
    }
    const owner = ownerOf(req, starts);
    const off = mode === 'on' && outside ? outside(p, store.leases, procs) : [];
    if (!(req.queue && owner && mode === 'on')) {
      const r = place(store, log, req, p, owner, t, { mode, final: req.final, waited: req.waited, note, outside: off, ahead: claimsAhead(store, req, p) });
      settleClaim(store, log, req, p, t, !!r.lease);
      return r;
    }
    const durable = durableOn(env);
    sweepWants(store, log, starts, t, durable);
    const w = joinQueue(store, log, req, p, owner, t, durable);
    const order = lockOrder(env);
    const { held } = heldIn(store, p, off);
    const counted = advanceWants(store, log, p, held, t, handoffMs(env), order, req.admitted ? req.units : 0);
    const { live, inOrder } = poolOrder(store, p, order, t);
    const i = live.indexOf(w);
    const next = i > 0 && !live.slice(0, i).some(servable);
    // A run headroom admission let in takes the slot added for it past requests that are away: it adds
    // the unit it holds, so the next floor slot to free is still theirs.
    const ahead = req.admitted && next ? 0 : counted.slice(0, counted.indexOf(w)).reduce((n, x) => n + x.units, 0);
    const at = { position: i + 1, waiting: live.length, held, capacity: p.capacity, ...(next ? { next } : {}) };
    // A lane serves its waiters oldest first, whatever lock-order says.
    const full = held + ahead + req.units > p.capacity;
    if (full && lane && w.express && inOrder.find((x) => x.express && x.away == null) === w && lane()) {
      leaveQueue(store, w);
      return { lane: true };
    }
    if (full && wouldLane && w.priority === 'repair' && w.wouldLane == null && inOrder.find((x) => x.priority === 'repair' && x.away == null) === w) {
      w.wouldLane = iso(t);
      log({ event: 'would-lane', kind: req.kind, key: p.key, want: w.want, owner, label: req.label, position: at.position, waiting: at.waiting, held, capacity: p.capacity }, wouldLane);
    }
    const r = place(store, log, req, p, owner, t, { mode, final: req.final, waited: req.waited, note, ahead, at: { position: at.position, waiting: at.waiting }, outside: off });
    if (r.lease) { settleOrder(store, log, p, w, order, t); leaveQueue(store, w); refill(store, p); }
    else if (req.final && w.resumable) goAway(w, log, t, 'gave up waiting, and the request is resumable, so it keeps its place');
    else if (req.final) w.left = new Date(t).toISOString();
    return r.lease ? r : { ...r, at };
  }, (entries) => wakeOffered(entries, env, dir));
}

// Takes a lease, waiting up to `wait` seconds for it (Infinity: until it is granted), trying every
// `poll` ms and calling `onWait(why, at)` at the first refusal it waits past (`at` its place in the
// queue, tryAcquire's), and `beforeTry(at)` before each try after that, `at` the last refusal's place
// (null where it had none), true from it being tryAcquire's `admitted`. With the kind off, takes nothing.
// `caps` is capacities(), or a function giving them afresh for each try, read under the store lock (a
// pool headroom admission grows while the run waits). `note`, `lane`, `wouldLane` and `outside` are tryAcquire's. ->
// { code, lease?, lane?, why?, at? }, `why` beside a lease saying what shadow let through, `at` beside a give-up.
// `mode`, where given, stands in for the kind's (a job token's lever is its own profile row).
export function acquire(req, { env, dir = leaseDir(), caps = capacities(env), now = Date.now, poll = POLL_MS, onWait = null, note = null, beforeTry = null, lane = null, wouldLane = null, outside = null, mode: given = null }) {
  const capsNow = typeof caps === 'function' ? caps : () => caps;
  const mode = given ?? kindMode(req.kind, env).mode;
  if (mode === 'off') {
    poolOf(req.kind, req.key, offCaps(capsNow(env)));
    return { code: EXIT_OK, why: `the ${req.kind} lease kind is off: nothing taken` };
  }
  const wait = req.wait ?? 0;
  const until = now() + wait * 1000;
  let waiting = false, lastAt = null;
  for (;;) {
    const final = now() >= until;
    const admitted = waiting && beforeTry?.(lastAt) === true;
    const r = tryAcquire({ ...req, final, waited: wait, admitted }, { env, dir, caps: capsNow, now, mode, note, lane, wouldLane, outside });
    if (r.lane) return { code: EXIT_OK, lane: true };
    // A renewed unit says so (`renewed …` on stderr), so a caller whose push fails keeps a build's unit.
    if (r.lease) return { code: EXIT_OK, lease: r.lease, ...(r.shadow ? { why: `shadow: granted, but on would refuse: ${r.shadow}` } : r.renewed ? { why: `renewed ${r.lease.kind} ${r.lease.key} (lease ${r.lease.id}), which the label ${r.lease.label} already held` } : {}) };
    const at = r.at ? { at: r.at } : {};
    if (final) return wait ? { code: EXIT_GAVE_UP, why: `gave up after ${wait}s waiting: ${r.refused}`, ...at } : { code: EXIT_REFUSED, why: `refused: ${r.refused}`, ...at };
    lastAt = r.at ?? null;
    if (!waiting) { waiting = true; onWait?.(r.refused, lastAt); }
    sleepSync(Math.max(1, Math.min(poll, until - now())));
  }
}

// Renews lease `id` for its new or same owner (`req.pid`): a fresh TTL from now, the owner changed to
// `req.pid`, and the label changed to `req.label` where one is given. With `req.expect` ({ pid?, label? })
// a held lease is renewed only while its owner pid and label still match, read under the store's lock,
// so a caller deciding from an earlier list never takes back a lease handed on since. A lease the store
// does not hold is re-created under the same id where its key is free, and refused (or in shadow
// granted) where another owner holds it. -> { code, lease?, holder?, why }.
export function renew(id, req, { env, dir = leaseDir(), caps = capacities(env), now = Date.now }) {
  const { mode } = kindMode(req.kind, env);
  if (mode === 'off') {
    poolOf(req.kind, req.key, offCaps(caps));
    return { code: EXIT_OK, why: `the ${req.kind} lease kind is off: nothing renewed` };
  }
  const p = poolOf(req.kind, req.key, caps);
  const procs = readProcs(env);
  return withStore(dir, (store, log) => {
    const t = now();
    const starts = ownerStarts(store, procs, req.pid == null ? [] : [req.pid]);
    sweep(store, log, starts, t);
    const owner = ownerOf(req, starts);
    const l = store.leases.find((x) => x.id === id);
    if (l) {
      if (l.pool !== p.pool || l.key !== p.key) throw usage(`lease ${id} is ${l.kind} ${l.key}, not ${req.kind} ${p.key}`);
      const x = req.expect;
      if (x && ((x.pid !== undefined && (l.owner?.pid ?? null) !== x.pid) || (x.label !== undefined && l.label !== x.label))) {
        return { code: EXIT_REFUSED, holder: l.label, why: `refused: lease ${id} is now held by ${l.label} (${l.owner ? `pid ${l.owner.pid}` : 'no owner'})` };
      }
      const was = l.owner;
      // A renew that names a label gives the lease that label (a branch's unit takes its PR's number).
      Object.assign(l, { owner, ...(req.label ? { label: req.label } : {}), ttl: req.ttl, renewed: new Date(t).toISOString(), expires: new Date(t + req.ttl * 1000).toISOString() });
      log({ event: 'renew', ...brief(l), ...(JSON.stringify(was) !== JSON.stringify(owner) ? { was } : {}), ttl: l.ttl, expires: l.expires });
      return { code: EXIT_OK, lease: l, why: `renewed ${l.kind} ${l.key} (lease ${id}) until ${l.expires}` };
    }
    const r = place(store, log, { ...req, label: req.label || 'unlabelled' }, p, owner, t, { mode, final: true, id, event: 're-create' });
    if (r.refused) return { code: EXIT_REFUSED, why: `refused: lease ${id} was gone, and ${r.refused}` };
    return { code: EXIT_OK, lease: r.lease, why: `re-created ${r.lease.kind} ${r.lease.key} (lease ${id}), which the store no longer held${r.shadow ? `; shadow: on would refuse: ${r.shadow}` : ''}` };
  });
}

// Gives back lease `id`, which only its owner (`pid`) may; one with no owner anyone may. With
// `ifExpires`, only while the lease still expires then: one another taker renewed since (a PR's
// rerun joining its push's unit) is kept for that taker's build. -> { code, why }.
export function release(id, pid, { env, dir = leaseDir(), now = Date.now, ifExpires = null }) {
  const procs = readProcs(env);
  return withStore(dir, (store, log) => {
    sweep(store, log, ownerStarts(store, procs), now());
    const l = store.leases.find((x) => x.id === id);
    if (!l) return { code: EXIT_OK, why: `lease ${id} was already gone` };
    if (l.owner && l.owner.pid !== pid) return { code: EXIT_REFUSED, why: `refused: lease ${id} is held by pid ${l.owner.pid}, and only its owner releases it` };
    if (ifExpires && l.expires !== ifExpires) return { code: EXIT_OK, why: `kept lease ${id}: it was renewed since, until ${l.expires}` };
    store.leases = store.leases.filter((x) => x !== l);
    log({ event: 'release', ...brief(l) });
    return { code: EXIT_OK, why: `released ${l.kind} ${l.key} (lease ${id})` };
  });
}

// Frees the ownerless preview-build units of team `team` that `done` names by label, in one store
// lock, logging each release with its `reason`. A unit taken or renewed after `at` (when the PR's
// preview finished) is kept: a push or rerun since started a build those checks are not. done: [{ pr,
// label, at, reason }] -> { freed: [pr] }, or, never throwing, { unreadable: why } when the store
// cannot be read and { failed: why } for any other failure (an unwritable lease directory, a full disk).
export function releasePreviews(team, done, { env, dir = leaseDir(), now = Date.now }) {
  try {
    const procs = readProcs(env);
    return { freed: withStore(dir, (store, log) => {
      sweep(store, log, ownerStarts(store, procs), now());
      return done.filter((d) => {
        const l = store.leases.find((x) => x.kind === 'preview-build' && x.key === team && x.owner === null && x.label === d.label);
        if (!l || (d.at && Date.parse(l.renewed ?? l.acquired) > Date.parse(d.at))) return false;
        store.leases = store.leases.filter((x) => x !== l);
        log({ event: 'release', ...brief(l), reason: d.reason });
        return true;
      });
    }).map((d) => d.pr) };
  } catch (e) {
    return e instanceof LeaseStoreError ? { unreadable: e.message } : { failed: String(e?.message ?? e).split('\n')[0] };
  }
}

// Frees lease `id` whoever holds it, for a person clearing a stuck lease; `reason` is required and
// logged with the holder. -> { code, why }.
export function forceRelease(id, reason, { env, dir = leaseDir(), now = Date.now }) {
  const why = String(reason ?? '').trim();
  if (!why) throw usage('force-release needs --reason <why>: the log keeps it beside the holder');
  const procs = readProcs(env);
  return withStore(dir, (store, log) => {
    sweep(store, log, ownerStarts(store, procs), now());
    const l = store.leases.find((x) => x.id === id);
    if (!l) return { code: EXIT_OK, why: `lease ${id} was already gone` };
    store.leases = store.leases.filter((x) => x !== l);
    log({ event: 'force-release', ...brief(l), reason: why });
    return { code: EXIT_OK, why: `force-released ${l.kind} ${l.key} (lease ${id}), held by ${holderText(l)}` };
  });
}

// Replaces an unreadable store with an empty one, moving the bad file aside under a dated name for
// inspection; `reason` is required and logged. A store that reads is refused: its leases are live,
// and force-release frees one. -> { code, why }.
export function resetStore(reason, { dir = leaseDir(), now = Date.now }) {
  const why = String(reason ?? '').trim();
  if (!why) throw usage('reset needs --reason <why>: the log keeps it');
  const file = storeFile(dir);
  const lockDir = lockStore(dir);
  const t0 = performance.now();
  try {
    try { readStore(file); return { code: EXIT_REFUSED, why: `refused: the lease store ${file} reads, so its leases are live; ${forceReleaseCommand('<id>')} frees one` }; }
    catch (e) { if (!(e instanceof LeaseStoreError)) throw e; }
    const aside = `${file}.unreadable-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
    renameSync(file, aside);
    writeJsonAtomic(file, { leases: [] });
    appendLog(dir, [{ event: 'reset', reason: why, moved_to: aside }], Math.round(performance.now() - t0));
    return { code: EXIT_OK, why: `moved the unreadable lease store to ${aside} and started an empty one` };
  } finally { unlock(lockDir); }
}

// The live leases, after lapsing those whose owner has gone or whose time is up; each lapsed is added
// to `lapsed` when given, as { id, kind, key, units, owner, label, why, detail? }.
export function list({ env, dir = leaseDir(), now = Date.now, lapsed = null }) {
  const procs = readProcs(env);
  return withStore(dir, (store, log) => {
    sweep(store, log, ownerStarts(store, procs), now(), lapsed);
    return store.leases;
  });
}
// The leases list() would leave, read without the store lock and changing nothing, for a screen that
// shows leases and never lapses one. Throws LeaseStoreError when the store cannot be read. `only(lease, t)`
// narrows them first, and with none left no owner is looked up, so no ps runs.
export function peek({ env, dir = leaseDir(), now = Date.now, only = () => true }) {
  const t = now(), leases = readStore(storeFile(dir)).leases.filter((l) => only(l, t));
  if (!leases.length) return [];
  const starts = ownerStarts({ leases }, env);
  return leases.filter((l) => !lapseOf(l, starts, t));
}
// A held lease past its expiry: its owner is alive and has not renewed it. A slot lease is never
// overdue: nothing renews it, and like lapseOf's hard lapse it is held for as long as its owner runs.
export const overdue = (l, t) => l.kind !== 'slot' && t > Date.parse(l.expires);
export const forceReleaseCommand = (id) => `desk-env lease force-release ${id} --reason <why>`;
export const RESET_COMMAND = 'desk-env lease reset --reason <why>';
// What a person does about LeaseStoreError `e`: a wrong clock is no fault of the store, and reset is
// refused under one too.
export const storeRemedy = (e) => (e instanceof LeaseClockError ? "the store is left as it is; put that process's clock right" : `a person moves it aside with ${RESET_COMMAND}`);

// The log as the screens read it: when it began (its first entry but a slot line with no lease, a
// lock run's wait line, which with-lock.sh logs with every kind off, so it never starts the trial),
// the latest trial restart, each would-refuse entry and each locked run's memory peak (locked-run.mjs's
// release line with peak_rss_gb), oldest first, as logged. A line that is not JSON is skipped; a
// missing log is an empty one; a log that cannot be read throws LeaseStoreError. The rotated log comes
// before the live one, and the trial start kept at the last rotation (logStartFile) counts as well.
// It reads without the store lock, so a rotation between its reads (the start file written, then the live
// log renamed over the rotated one) would leave the moved segment out: the rotated log's inode is compared
// before and after, and the read made again when a rotation moved it (twice more at most). The inode is
// read from the disk even while desk-q holds its reads (build-memo.mjs freshRead), whose index would
// answer both with the first.
export function readLog({ dir = leaseDir() } = {}) {
  return freshRead(() => {
    for (let i = 0; ; i += 1) {
      const before = rotatedIno(dir), log = readGeneration(dir, before);
      if (rotatedIno(dir) === before || i >= 2) return log;
    }
  });
}
// readLog of the default folder, parsed once a refresh while desk-q holds reads: the one held read that
// desk-q's lease notes (desk-q-model.mjs leaseNotes) and needs-you's lease trial ask share.
export const heldLog = () => heldFile(['lease log'], () => readLog());
const rotatedIno = (dir) => { try { return statSync(rotatedLogFile(dir)).ino; } catch { return null; } };
// The rotated log's clashes that the start file `kept` does not already hold: none where its `merged` is
// that log's inode `ino`, as a rotation not yet past its rename wrote it.
const rotatedClashes = (kept, ino, old) => (kept.merged != null && kept.merged === ino ? [] : old.clashes);
// One generation of the log, `ino` the rotated log's inode. A start file whose `merged` is that inode was
// written by a rotation not yet past its rename: it already holds that rotated log's clashes, so they
// are taken from it alone, never twice.
function readGeneration(dir, ino) {
  const kept = keptLog(dir);
  const old = readLogLines(rotatedLogFile(dir)), now = readLogLines(logFile(dir));
  const oldClashes = rotatedClashes(kept, ino, old);
  const times = (k) => [kept[k], old[k], now[k]].filter(Number.isFinite);
  const first = times('first'), restarted = times('restarted');
  return { first: first.length ? Math.min(...first) : null, restarted: restarted.length ? Math.max(...restarted) : null,
    clashes: [...kept.clashes, ...oldClashes, ...now.clashes], peaks: [...old.peaks, ...now.peaks] };
}
// What the last rotation kept (logStartFile): { first, restarted, clashes }, clashes [] with none.
const keptLog = (dir) => parsedFile('lease log start', logStartFile(dir), () => {
  let k;
  try { k = JSON.parse(readFileSync(logStartFile(dir), 'utf8')) ?? {}; } catch { k = {}; }
  return { ...k, clashes: Array.isArray(k.clashes) ? k.clashes : [] };
});
const emptyLog = () => ({ first: null, restarted: null, clashes: [], peaks: [] });
// Adds the log lines in `bytes` (a Buffer) to `log` (readLog's shape). Only a line that can change it is
// parsed: every line until `first` is set, then only those holding one of the marks, found by searching the
// bytes for each, never by splitting every line of a log that runs to megabytes. Only a parsed line is
// decoded: a 1 MB chunk's text is held outside V8's heap, so a 20 MB log's would pile up before a collection.
// Lines are folded in log order.
const lineEnd = (bytes, at) => { const n = bytes.indexOf(0x0a, at); return n === -1 ? bytes.length : n; };
function foldLog(log, bytes) {
  let at = 0;
  const foldAt = (s) => { const end = lineEnd(bytes, s); foldLine(log, bytes.toString('utf8', s, end)); return end + 1; };
  while (log.first == null && at < bytes.length) at = foldAt(at);
  const starts = new Set();
  for (const mark of ['"would-refuse"', `"${TRIAL_EVENT}"`, '"peak_rss_gb"']) {
    for (let i = bytes.indexOf(mark, at); i !== -1; i = bytes.indexOf(mark, i + mark.length)) starts.add(bytes.lastIndexOf(0x0a, i) + 1);
  }
  for (const s of [...starts].sort((a, b) => a - b)) foldAt(s);
  return log;
}
function foldLine(log, line) {
  if (!line.trim()) return;
  let e;
  try { e = JSON.parse(line); } catch { return; }
  const t = Date.parse(e?.at);
  if (!Number.isFinite(t)) return;
  if (!(e.kind === 'slot' && e.id === undefined)) log.first ??= t;
  if (e.event === TRIAL_EVENT) log.restarted = Math.max(log.restarted ?? t, t);
  else if (e.event === 'would-refuse' && KINDS.includes(e.kind)) log.clashes.push(e);
  else if (e.event === 'release' && typeof e.peak_rss_gb === 'number') log.peaks.push(e);
}
// What each log file's whole lines held when last read, by path: { round, ino, offset, edge, log }, `edge`
// the bytes just before `offset`. A read adds only the lines appended since, and starts the file again
// when it is a new file (a rotation), has shrunk, no longer holds `edge` where it was (rewritten in
// place), or the parse cache has started a new round (parse-cache.mjs cacheRound).
const logTails = new Map();
const EDGE_BYTES = 256;
const LOG_CHUNK = 1 << 20;
// Folds `lines` (whole lines, a Buffer read at tail.offset) into `tail`, and moves it past them.
function foldChunk(tail, lines) {
  foldLog(tail.log, lines);
  tail.edge = Buffer.concat([tail.edge, lines.subarray(Math.max(0, lines.length - EDGE_BYTES))]).subarray(-EDGE_BYTES);
  tail.offset += lines.length;
}
const sameEdge = (fd, tail) => {
  if (!tail.offset) return true;
  const buf = Buffer.alloc(tail.edge.length);
  return readSync(fd, buf, 0, buf.length, tail.offset - buf.length) === buf.length && buf.equals(tail.edge);
};
function readLogLines(file) {
  let fd;
  try { fd = openSync(file, 'r'); } catch (e) {
    if (e.code === 'ENOENT') { logTails.delete(file); return emptyLog(); }
    throw new LeaseStoreError(`the lease log ${file} is unreadable: ${e.message}`);
  }
  try {
    const st = fstatSync(fd), round = cacheRound();
    let tail = logTails.get(file);
    if (!tail || tail.round !== round || tail.ino !== st.ino || st.size < tail.offset || !sameEdge(fd, tail)) tail = { round, ino: st.ino, offset: 0, edge: Buffer.alloc(0), log: emptyLog() };
    let rest = Buffer.alloc(0);
    // A chunk at a time into one lent buffer (marked-lines.mjs borrow), so a log of tens of MB is never
    // held whole and its chunks are not left for the sweeper; a chunk holding no line end is read again
    // twice as long.
    let buf = null;
    try {
      for (let size = LOG_CHUNK; st.size > tail.offset;) {
        const want = Math.min(size, st.size - tail.offset);
        if (!buf || buf.length < want) { giveBack(buf); buf = borrow(want); }
        const got = readSync(fd, buf, 0, want, tail.offset);
        if (got <= 0) break;
        // Only whole lines are kept: a line still being written is read, but read again once it ends.
        const whole = buf.subarray(0, got).lastIndexOf(0x0a) + 1;
        if (whole) { foldChunk(tail, buf.subarray(0, whole)); continue; }
        if (tail.offset + got >= st.size) { rest = Buffer.from(buf.subarray(0, got)); break; }
        size *= 2;
      }
    } finally { giveBack(buf); }
    logTails.set(file, tail);
    const { first, restarted, clashes, peaks } = tail.log;
    return foldLog({ first, restarted, clashes: clashes.slice(), peaks: peaks.slice() }, rest);
  } catch (e) {
    throw e instanceof LeaseStoreError ? e : new LeaseStoreError(`the lease log ${file} is unreadable: ${e.message}`);
  } finally { closeSync(fd); }
}

// The trial: kinds in shadow grant what on would refuse and log each as a would-refuse, for TRIAL_DAYS
// from the log's first entry or its latest restart (an answer to the day-7 question restarts it for
// the kinds still in shadow). `log` is readLog's. -> { start, ends } in ms, or null with no log.
export const TRIAL_DAYS = 7;
export const TRIAL_EVENT = 'trial';
export function trialOf(log) {
  const start = log.restarted ?? log.first;
  return start == null ? null : { start, ends: start + TRIAL_DAYS * 86_400_000 };
}
// Restarts the trial for the kinds still in shadow, logging `reason`, under the store lock.
export function restartTrial(reason, { dir = leaseDir() } = {}) {
  const lockDir = lockStore(dir);
  try { appendLog(dir, [{ event: TRIAL_EVENT, reason: String(reason ?? '').trim() || 'restarted' }], 0); } finally { unlock(lockDir); }
}

export const listRow = (l) => [l.id, l.kind, l.key, l.units, l.owner ? `pid ${l.owner.pid}` : 'no owner', l.label, `${l.ttl}s`, l.acquired, l.expires].join('\t');
const LIST_HEAD = ['ID', 'KIND', 'KEY', 'UNITS', 'OWNER', 'LABEL', 'TTL', 'ACQUIRED', 'EXPIRES'].join('\t');
const listJson = (l) => JSON.stringify({ id: l.id, kind: l.kind, key: l.key, units: l.units, owner: l.owner, label: l.label, ttl: l.ttl, acquired: l.acquired, ...(l.renewed ? { renewed: l.renewed } : {}), expires: l.expires });

// `lease list --clashes`: each would-refuse of the last CLASH_DAYS days (or --days), oldest first,
// with who asked and who held it.
const CLASH_DAYS = 7;
const CLASH_HEAD = ['KIND', 'KEY', 'AT', 'REQUESTER', 'HOLDER'].join('\t');
const clashRow = (e) => ({ kind: e.kind, key: e.key, at: e.at, requester: e.label ?? 'unlabelled',
  holder: (e.holders ?? []).map((h) => h.label ?? 'unlabelled').join('; ') || 'unknown' });

export const LEASE_USAGE = `usage: desk-env lease acquire <kind> <key> --ttl <seconds> [--units <n>] [--wait <seconds>] [--label <text>] [--front] [<owner>]
       desk-env lease renew <lease id> <kind> <key> --ttl <seconds> [--units <n>] [--label <text>] [<owner>]
       desk-env lease release <lease id> [--pid <owner pid>] [--if-expires <its expires, unrenewed since>]
       ${forceReleaseCommand('<lease id>')}
       ${RESET_COMMAND}
       desk-env lease list [--json] [--clashes [--days <n>]]
       desk-env lease mode [<kind>]
kinds: port <number> | slot ${Object.keys(SLOTS).join('|')} | preview-build <vercel team> | merge <owner>/<repo>@<base> | mem <what for> (units in GiB)
<owner>: --pid <pid>, --owner claude (the nearest Claude Code session above the caller), or --no-owner
(preview-build only: it lapses when its TTL passes). By default the owner is the calling process.
An ownerless acquire whose --label a live ownerless lease of that pool holds renews that lease, so one
PR's builds hold one unit; a renew with no --label keeps the lease's label.
An ownerless acquire with --front that is refused claims the pool's next free unit: other requests count it
ahead until its next try takes the unit, or its claim lapses at its TTL.
A live owner that does not renew loses its lease at twice its TTL, except a slot's.
Each kind is off, shadow or on from the machine profile's lease-kinds row (desk-env machine set lease-kinds=port=on); unnamed kinds are ${DEFAULT_LEASE_MODE}.
force-release and reset are for a person clearing a stuck lease or an unreadable store.`;
const fallBack = (e) => `fall back to running without the lease; ${storeRemedy(e)}`;

// Parses `args` into positionals and the options `takes` names (value options; `flags` take none).
function parseArgs(args, takes, flags = []) {
  const pos = []; const opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq > 0 ? eq : undefined);
    if (flags.includes(name) && eq < 0) { opt[name] = true; continue; }
    if (!takes.includes(name)) throw usage(`unknown option --${name}`);
    const v = eq > 0 ? a.slice(eq + 1) : args[++i];
    if (v == null) throw usage(`--${name} needs a value`);
    opt[name] = v;
  }
  return { pos, opt };
}
const ownerPid = (v) => {
  if (v == null) return process.ppid;
  const n = whole(v);
  if (!n) throw usage(`--pid is a process id, not "${v}"`);
  return n;
};
// The owner pid an acquire or renew names: --pid, --owner claude, --no-owner (null), or the caller.
function requestedOwner(opt, kind, env) {
  const given = ['pid', 'owner', 'no-owner'].filter((k) => opt[k] != null);
  if (given.length > 1) throw usage(`name one owner, not ${given.map((k) => `--${k}`).join(' and ')}`);
  if (opt['no-owner']) {
    if (kind !== 'preview-build') throw usage(`only a preview-build lease may have no owner, not a ${kind} lease`);
    return null;
  }
  if (opt.owner != null) return ownerClaude(opt.owner, env);
  return ownerPid(opt.pid);
}
// The --ttl, --units and --label an acquire or renew takes; a renew with no --label keeps its label.
function sizing(opt, sub) {
  if (opt.ttl == null) throw usage(`${sub} needs --ttl <seconds>`);
  const ttl = whole(opt.ttl);
  if (!ttl) throw usage(`--ttl is a whole number of seconds, 1 or more, not "${opt.ttl}"`);
  const units = opt.units == null ? 1 : whole(opt.units);
  if (!units) throw usage(`--units is a whole number, 1 or more, not "${opt.units}"`);
  return { ttl, units, label: String(opt.label ?? '').trim() || (sub === 'renew' ? null : 'unlabelled') };
}

// `acquire` and `renew`, which take the same request.
function acquireOrRenew(sub, rest, { env, dir, out, err }) {
  const { pos, opt } = parseArgs(rest, ['ttl', 'units', 'wait', 'label', 'pid', 'owner'].filter((k) => sub === 'acquire' || k !== 'wait'), ['no-owner', ...(sub === 'acquire' ? ['front'] : [])]);
  const [id, kind, key, extra] = sub === 'acquire' ? [null, ...pos] : pos;
  if (extra != null) throw usage(`${sub} takes ${sub === 'renew' ? 'a lease id, ' : ''}a kind and a key, not "${extra}"`);
  if (sub === 'renew' && !id) throw usage('renew takes a lease id, a kind and a key');
  const caps = capacities(env);
  const { mode, problem } = kindMode(kind, env);
  poolOf(kind, key, mode === 'off' ? offCaps(caps) : caps); // a bad kind or key is named before a missing --ttl
  const s = sizing(opt, sub);
  if (opt.wait != null && !/^\d+(\.\d+)?$/.test(opt.wait)) throw usage(`--wait is a number of seconds, not "${opt.wait}"`);
  if (problem) err(`desk-env lease: the machine profile's ${problem}`);
  const req = { kind, key, ...s, wait: opt.wait == null ? 0 : Number(opt.wait), pid: requestedOwner(opt, kind, env) };
  if (opt.front && req.pid != null) throw usage('--front is for a request with --no-owner: one with an owner waits in the queue');
  if (opt.front) req.front = true;
  const onWait = (why) => err(`desk-env lease: waiting for ${poolOf(kind, key, caps).one}: ${why}`);
  const r = sub === 'acquire' ? acquire(req, { env, dir, caps, onWait }) : renew(id, req, { env, dir, caps });
  if (sub === 'acquire' && r.lease) out(r.lease.id);
  if (r.why) (r.code === EXIT_OK && sub === 'renew' ? out : err)(r.why);
  return r.code;
}

// What each subcommand runs, given its arguments and leaseCli's { env, dir, out, err }. -> exit code
export const SUBCOMMANDS = {
    acquire: (rest, io) => acquireOrRenew('acquire', rest, io),
    renew: (rest, io) => acquireOrRenew('renew', rest, io),
    release(rest, { env, dir, out, err }) {
      const { pos, opt } = parseArgs(rest, ['pid', 'if-expires']);
      if (pos.length !== 1) throw usage('release takes one lease id');
      const r = release(pos[0], ownerPid(opt.pid), { env, dir, ifExpires: opt['if-expires'] ?? null });
      (r.code === EXIT_OK ? out : err)(r.why);
      return r.code;
    },
    'force-release'(rest, { env, dir, out }) {
      const { pos, opt } = parseArgs(rest, ['reason']);
      if (pos.length !== 1) throw usage('force-release takes one lease id');
      const r = forceRelease(pos[0], opt.reason, { env, dir });
      out(r.why);
      return r.code;
    },
    reset(rest, { dir, out, err }) {
      const { pos, opt } = parseArgs(rest, ['reason']);
      if (pos.length) throw usage(`reset takes no arguments, not "${pos[0]}"`);
      const r = resetStore(opt.reason, { dir });
      (r.code === EXIT_OK ? out : err)(r.why);
      return r.code;
    },
    list(rest, { env, dir, out }) {
      const { pos, opt } = parseArgs(rest, ['days'], ['json', 'clashes']);
      if (pos.length) throw usage(`list takes no arguments, not "${pos[0]}"`);
      if (opt.days != null && !opt.clashes) throw usage('--days goes with --clashes');
      if (opt.clashes) {
        const days = opt.days == null ? CLASH_DAYS : whole(opt.days);
        if (!days) throw usage(`--days is a whole number of days, 1 or more, not "${opt.days}"`);
        const t = Date.now();
        const rows = readLog({ dir }).clashes.filter((e) => t - Date.parse(e.at) < days * 86_400_000);
        if (opt.json) for (const e of rows) out(JSON.stringify(clashRow(e)));
        else if (!rows.length) out(`no clashes in the last ${days} days`);
        else { out(CLASH_HEAD); for (const e of rows) out(Object.values(clashRow(e)).join('\t')); }
        return EXIT_OK;
      }
      const leases = list({ env, dir });
      if (opt.json) for (const l of leases) out(listJson(l));
      else if (!leases.length) out('no leases');
      else { out(LIST_HEAD); for (const l of leases) out(listRow(l)); }
      return EXIT_OK;
    },
    mode(rest, { env, out, err }) {
      const { pos } = parseArgs(rest, []);
      if (pos.length > 1) throw usage('mode takes at most one kind');
      if (pos[0] != null && !KINDS.includes(pos[0])) throw usage(`unknown lease kind "${pos[0]}": want one of ${KINDS.join(', ')}`);
      const kinds = pos.length ? pos : LEASE_KINDS;
      const { problem } = kindMode(kinds[0], env);
      if (problem) err(`desk-env lease: the machine profile's ${problem}`);
      for (const k of kinds) out(pos.length ? kindMode(k, env).mode : `${k}\t${kindMode(k, env).mode}`);
      return EXIT_OK;
    },
};

// The CLI: prints what happened and returns the exit code. `env` is desk-env's exports.
export function leaseCli(args, { env, dir = leaseDir(), out = (s) => console.log(s), err = (s) => console.error(s) }) {
  const [sub, ...rest] = args;
  try {
    if (Object.hasOwn(SUBCOMMANDS, sub)) return SUBCOMMANDS[sub](rest, { env, dir, out, err });
    throw usage(sub ? `unknown lease command "${sub}"` : 'which lease command?');
  } catch (e) {
    if (e instanceof LeaseUsageError) { err(`desk-env lease: ${e.message}`); err(LEASE_USAGE); return EXIT_USAGE; }
    if (e instanceof LeaseStoreError) { err(`desk-env lease: ${e.message}`); err(`desk-env lease: ${fallBack(e)}`); return EXIT_UNREADABLE; }
    throw e;
  }
}

// Run directly, nothing is mid-evaluation, so desk-env can be imported here.
if (isMain(import.meta.url, process.argv[1])) process.exit(leaseCli(process.argv.slice(2), { env: await import('./desk-env.mjs') }));
