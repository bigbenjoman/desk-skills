// A lock that is a directory holding its holder's pid, shared by queue.mjs, upload-queue.mjs and the
// lever log (lever-log.mjs), so a fix to stale detection or the clearing race lands once.
// Creating a directory is atomic, so the mkdir that succeeds holds it. A holder that has exited never
// lets go, so its lock is cleared; every lock this process still holds goes when it exits.
//
//   import { tryLock, lock, unlock, withDirLock, lockPid, alive } from './dir-lock.mjs'
//   tryLock(dir)                                         -> true once taken, else the holder's pid (or null)
//   isHeld(dir, { maxAgeMs })                            -> whether tryLock would find it held, taking nothing
//   lock(dir, { waitMs, pollMs, maxAgeMs, cmd, timeout }) -> returns once held, or throws timeout(pid)
//   lockHolder(dir)                                      -> { pid, heldMs, cmd } of its holder
//   unlock(dir?)                                         -> lets go of dir, or of every lock this process holds
//   withDirLock(dir, fn, opts)                           -> fn()'s result, the lock held around it (lock()'s opts)
//   tryLockFile(file, fields) / unlockFile(file?)        -> the same, for a lock that is a {pid} JSON file
//   readLockFile(file)                                   -> that file's record and when it was taken, or null
import { closeSync, existsSync, fchmodSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runPs } from './ps-rows.mjs';

const held = new Set();
export const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const lockPid = (dir) => { try { return Number(readFileSync(join(dir, 'pid'), 'utf8').trim()) || null; } catch { return null; } };
export const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
// When `pid`'s process started, in ms, or null when ps cannot say. lstart is read in UTC and the C
// locale, on darwin and linux alike; it is whole seconds, rounded down. Bounded well inside
// clearStale's 5 seconds, since it runs under the clearing lock.
export const pidStartMs = (pid) => {
  const r = runPs('lstart=', { LC_ALL: 'C', TZ: 'UTC0' }, { pids: [pid], timeout: 2_000 });
  const ms = r.status === 0 ? Date.parse(`${r.stdout.trim()} GMT`) : NaN;
  return Number.isFinite(ms) ? ms : null;
};
// A live pid is still not the holder when its process started after the lock was taken: after a
// reboot the dead holder's pid can belong to another process. `sinceMs` is when the lock was taken.
// No process can have started over a second after a lock taken less than a second ago, so such a lock is
// answered without a ps: takers polling a lock that is let go within the second start none.
const reused = (pid, sinceMs) => {
  if (!sinceMs || Math.abs(Date.now() - sinceMs) < 1_000) return false;
  const s = pidStartMs(pid);
  return s != null && s > sinceMs + 1_000;
};
// `pid` still holds a lock taken at `sinceMs` (null when unknown): it runs, and is the process that took it.
export const holds = (pid, sinceMs) => alive(pid) && !reused(pid, sinceMs);
export const pidFileMs = (dir) => { try { return statSync(join(dir, 'pid')).mtimeMs; } catch { return null; } };
// A file lock's record as its holder wrote it, with `pid` a number or null, `sinceMs` when it says it was
// taken (null when it does not) and `heldFrom` that time, else the file's mtime. null while unreadable.
export const readLockFile = (file) => {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    const sinceMs = Date.parse(j?.since ?? '') || null;
    return { ...j, pid: Number(j?.pid) || null, sinceMs, heldFrom: sinceMs ?? statSync(file).mtimeMs };
  } catch { return null; }
};
const fileSinceMs = (file) => readLockFile(file)?.sinceMs ?? null;

// One with no pid yet is between its mkdir and its write, unless it has sat that way for a minute
// (with-lock.sh's rule). With maxAgeMs, one older than that is stale whatever its pid, for a lock no
// holder keeps that long, whose dead holder's pid may since belong to another process. A holder pid
// whose process started after the lock's time (sinceOf) is another process that reuses it (reused).
function stale(dir, pidOf = lockPid, unwrittenMs = 60_000, maxAgeMs = 0, sinceOf = pidFileMs) {
  const pid = pidOf(dir);
  try {
    const age = Date.now() - statSync(dir).mtimeMs;
    if (maxAgeMs && age > maxAgeMs) return true;
    return pid ? !holds(pid, sinceOf(dir)) : age > unwrittenMs;
  } catch { return false; } // already gone
}

// Clear a stale lock. Takers that all saw the same stale lock must not each remove "the lock", or a
// slower one removes the fresh lock a faster one has just taken. So clearing takes its own lock and
// looks again under it: only a clearer can remove the lock while it exists, so a lock still stale
// under the clearing lock is the one that was seen. A clearing lock older than 5 seconds is a clearer
// that died mid-clear (clearing takes at most the 2s ps bound), and is removed for the next attempt.
function clearStale(dir, isStale = () => stale(dir)) {
  const clearing = `${dir}.clearing`;
  try { mkdirSync(clearing); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    try { if (Date.now() - statSync(clearing).mtimeMs > 5_000) rmSync(clearing, { recursive: true, force: true }); } catch { /* gone */ }
    return false;
  }
  try { if (isStale()) rmSync(dir, { recursive: true, force: true }); }
  finally { rmSync(clearing, { recursive: true, force: true }); }
  return true;
}

// Whether `dir` is held now, read without taking it: by tryLock's rule, a stale lock is free.
export const isHeld = (dir, { maxAgeMs = 0 } = {}) => existsSync(dir) && !stale(dir, lockPid, 60_000, maxAgeMs);

// Who holds `dir` now: { pid, heldMs, cmd }, heldMs since its pid was written and cmd what its holder
// wrote it runs (tryLock's `cmd`), each null where it cannot be read. Read again where the lock changed
// hands meanwhile (twice more at most), so one holder's time and command never go with another's pid.
export function lockHolder(dir) {
  for (let i = 0; ; i++) {
    const pid = lockPid(dir), at = pidFileMs(dir);
    let cmd = null;
    try { cmd = readFileSync(join(dir, 'cmd'), 'utf8').trim() || null; } catch { /* none written */ }
    const now = lockPid(dir);
    if (pid != null && now === pid && pidFileMs(dir) === at) return { pid, heldMs: at == null ? null : Math.max(0, Date.now() - at), cmd };
    if (i >= 2) return { pid: now, heldMs: null, cmd: null };
  }
}

// Takes `dir` without waiting: true once taken, else the holder's pid (null when it has written none
// yet). A stale lock is cleared and taken; one another taker is clearing counts as held. maxAgeMs as
// for stale. `cmd`, where given, is written beside the pid for lockHolder.
export function tryLock(dir, { maxAgeMs = 0, cmd = null } = {}) {
  mkdirSync(dirname(dir), { recursive: true });
  const isStale = () => stale(dir, lockPid, 60_000, maxAgeMs);
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'pid'), `${process.pid}\n`);
      held.add(dir);
      if (cmd) try { writeFileSync(join(dir, 'cmd'), `${cmd}\n`); } catch { /* it only names the holder */ }
      return true;
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (!(isStale() && clearStale(dir, isStale))) return lockPid(dir);
  }
}

// Takes `dir`, trying every pollMs and waiting up to waitMs; past it, throws timeout(pid) (pid null when
// none is written yet). `cmd` is tryLock's.
export function lock(dir, { waitMs = 10_000, pollMs = 50, maxAgeMs = 0, cmd = null, timeout = (pid) => new Error(`${dir} is locked by pid ${pid ?? '?'} past the ${waitMs / 1000}s wait`) } = {}) {
  const until = Date.now() + waitMs;
  for (;;) {
    const got = tryLock(dir, { maxAgeMs, cmd });
    if (got === true) return;
    if (Date.now() >= until) throw timeout(got);
    sleepSync(pollMs);
  }
}

// Lets go of `dir`, or with none every lock this process holds; never one another process holds.
export function unlock(dir) {
  for (const d of dir ? [dir] : [...held].reverse()) {
    if (lockPid(d) === process.pid) rmSync(d, { recursive: true, force: true });
    held.delete(d);
  }
}
process.on('exit', () => unlock());

const heldError = (dir, waitMs) => (pid) => new Error(`${dir} is held by pid ${pid ?? '? (no pid written yet)'} past the ${waitMs / 1000}s wait`);

// fn()'s result, with `dir` held around it (lock()'s options).
export function withDirLock(dir, fn, opts = {}) {
  lock(dir, { timeout: heldError(dir, opts.waitMs ?? 10_000), ...opts });
  try { return fn(); }
  finally { unlock(dir); }
}

// A lock that is a file of JSON { pid, since, ... }: pass.mjs's orchestrator.lock, which queue.mjs stop
// takes too. Created exclusively, so of two takers only one holds it, and a stale one (a dead holder,
// a live pid whose process started after `since`, or unreadable for longer than its write takes) is
// cleared as a stale directory lock is. -> true once taken, else the holder's pid (null while
// unreadable). Let go on exit while it still names this process.
const heldFiles = new Set();
export const filePid = (file) => { try { return Number(JSON.parse(readFileSync(file, 'utf8')).pid) || null; } catch { return null; } };
// The pid that still holds file lock `file` (holds), or null: for a caller that only looks.
export const fileHolder = (file) => { const pid = filePid(file); return pid && holds(pid, fileSinceMs(file)) ? pid : null; };
export function tryLockFile(file, fields = {}) {
  mkdirSync(dirname(file), { recursive: true });
  for (;;) {
    try {
      writeFileSync(file, JSON.stringify({ pid: process.pid, since: new Date().toISOString(), ...fields }), { flag: 'wx' });
      heldFiles.add(file);
      return true;
    } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const isStale = () => stale(file, filePid, 5_000, 0, fileSinceMs);
    if (!(isStale() && clearStale(file, isStale))) return filePid(file);
  }
}
// Lets go of `file`, or with none every file lock this process holds; never one another process holds.
export function unlockFile(file) {
  for (const f of file ? [file] : [...heldFiles]) {
    try { if (filePid(f) === process.pid) rmSync(f, { force: true }); } catch { /* gone */ }
    heldFiles.delete(f);
  }
}
process.on('exit', () => unlockFile());

// Writes `text` to `file` through a temporary file and a rename, so a reader that takes no lock always
// sees one whole version. With `mode`, the temporary file has that mode before any text is in it (a
// left-over one included), so the file is never readable more widely, not even before the rename.
// The text goes through the one descriptor that created the file, so a mode read-only for its owner
// (0400, 0440) still writes; a failed write removes the temporary file. With `sync`, the text and then
// its rename reach the disk before it returns, so a power cut leaves the old file or the whole new one.
export function writeTextAtomic(file, text, { mode, sync = false } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}`;
  if (mode == null && !sync) { writeFileSync(tmp, text); renameSync(tmp, file); return; }
  rmSync(tmp, { force: true }); // a left-over one may be wider, or read-only, and is never reopened
  let fd;
  try {
    fd = openSync(tmp, 'wx', mode ?? 0o666);
    if (mode != null) fchmodSync(fd, mode); // the umask may have narrowed it
    writeFileSync(fd, text);
    if (sync) fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, file); // atomic within the same filesystem
    if (sync) { fd = openSync(dirname(file), 'r'); fsyncSync(fd); closeSync(fd); fd = undefined; }
  } catch (e) {
    if (fd !== undefined) try { closeSync(fd); } catch { /* closed */ }
    rmSync(tmp, { force: true });
    throw e;
  }
}

// writeTextAtomic of `obj` as JSON.
export const writeJsonAtomic = (file, obj, opts) => writeTextAtomic(file, `${JSON.stringify(obj, null, 2)}\n`, opts);
