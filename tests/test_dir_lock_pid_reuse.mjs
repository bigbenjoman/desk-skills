// suite: dir-lock pid reuse (a lock whose holder pid now belongs to a process started after it is stale)
// layer: L2
// covers: desk/bin/dir-lock.mjs desk/bin/ps-rows.mjs desk/bin/batches.mjs desk/bin/borrow.mjs
// After a reboot the dead holder's pid can belong to another live process. A lock must then read as
// stale, not held, or every taker stalls behind it.
import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pidStartMs, tryLock, tryLockFile, unlock, unlockFile } from '../desk/bin/dir-lock.mjs';
import { orchestratorHolder, supervisorHolder } from '../desk/bin/batches.mjs';
import { tryBorrowLock } from '../desk/bin/borrow.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// A live process that is not this one, standing in for the process that reused the holder's pid.
const other = spawn('sleep', ['60'], { stdio: 'ignore' });
const pid = other.pid;
const S = scratch('dir-lock-reuse-');
const hourAgo = Date.now() - 3_600_000;
try {
  const start = pidStartMs(pid);
  t('ps reads a live process start time, to the second', start != null && Math.abs(Date.now() - start) < 10_000, true);
  t('a pid with no process has no start time', pidStartMs(2 ** 22 + 7), null);

  const file = join(S, 'supervisor.lock');
  writeFileSync(file, JSON.stringify({ pid, since: new Date(hourAgo).toISOString() }));
  t('a file lock whose live pid started after its since is stale, and taken', tryLockFile(file), true);
  unlockFile(file);

  writeFileSync(file, JSON.stringify({ pid, since: new Date(Date.now() + 2_000).toISOString() }));
  t('a file lock whose live pid started before its since is held', tryLockFile(file), pid);

  writeFileSync(file, JSON.stringify({ pid }));
  t('a file lock with no since and a live pid is held', tryLockFile(file), pid);

  // A caller that only looks (the supervisor's check before it takes its own lock) reads the same way.
  const orch = join(S, 'orchestrator.lock');
  writeFileSync(orch, JSON.stringify({ pid, since: new Date(hourAgo).toISOString() }));
  writeFileSync(file, JSON.stringify({ pid, since: new Date(hourAgo).toISOString() }));
  t('a pass lock whose live pid started after its since has no holder', orchestratorHolder(S), null);
  t('nor has such a supervisor lock', supervisorHolder(S), null);
  writeFileSync(orch, JSON.stringify({ pid, since: new Date(Date.now() + 2_000).toISOString() }));
  writeFileSync(file, JSON.stringify({ pid, since: new Date(Date.now() + 2_000).toISOString() }));
  t('a pass lock whose live pid started before its since is held by it', orchestratorHolder(S), pid);
  t('and so is such a supervisor lock', supervisorHolder(S), pid);

  const borrow = join(S, 'desk-borrow.lock.d');
  mkdirSync(borrow);
  writeFileSync(join(borrow, 'pid'), String(pid));
  utimesSync(join(borrow, 'pid'), hourAgo / 1000, hourAgo / 1000);
  const got = tryBorrowLock({ dir: S });
  t('a borrow lock whose live pid started after its pid file was written is taken', got.ok, true);
  got.release?.();
  mkdirSync(borrow);
  writeFileSync(join(borrow, 'pid'), String(pid));
  t('a borrow lock whose live pid started before its pid file was written is held', tryBorrowLock({ dir: S }).holder, pid);

  const dir = join(S, 'queue.lock');
  mkdirSync(dir);
  writeFileSync(join(dir, 'pid'), `${pid}\n`);
  utimesSync(join(dir, 'pid'), hourAgo / 1000, hourAgo / 1000);
  t('a directory lock whose live pid started after its pid file was written is stale, and taken', tryLock(dir), true);
  unlock(dir);

  mkdirSync(dir);
  writeFileSync(join(dir, 'pid'), `${pid}\n`);
  t('a directory lock whose live pid started before its pid file was written is held', tryLock(dir), pid);
} finally { other.kill(); }

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
