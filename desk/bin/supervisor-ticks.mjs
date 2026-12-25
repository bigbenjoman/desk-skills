// Per-batch evidence of ticks that ran no pass, or whose pass timed out. Times are ISO dates,
// ages are milliseconds. next_wake_at is the earliest known time a look is due: park/retry
// deadlines are polled by the existing timer, and exits, intake and a capacity check may bring that look forward.
import { appendFileSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readLockFile, withDirLock, writeTextAtomic } from './dir-lock.mjs';

const iso = (ms) => new Date(ms).toISOString();
export const ticksPath = (state) => join(state, 'supervisor.ticks.jsonl');
const KEEP = 500;

export function nextWake({ now, everyMs, retryAt, parkAt, passBy, exitAt, checkAt, intake = false }) {
  const candidates = [
    [intake ? now : null, 'intake'], [exitAt, 'exit'], [Date.parse(checkAt), 'capacity_check'], [Date.parse(retryAt), 'retry'],
    [Date.parse(parkAt), 'park_timer'], [passBy, 'timer'], [now + everyMs, 'timer'],
  ].filter(([at]) => Number.isFinite(at));
  const [at, cause] = candidates.sort(([a], [b]) => a - b)[0];
  return { next_wake_at: iso(Math.max(now, at)), wake_cause: cause };
}

export function unchangedTick(passAt, recheckAt, retryAt) {
  return { outcome: 'skipped_unchanged', pass_at: passAt, pass_by: iso(Math.min(recheckAt, Date.parse(retryAt) || Infinity)) };
}

// Passes take orchestrator.lock without a `by`; queue commands that take it name their operation.
// The supervisor lock alone can also be held by the driver watcher or an idle tick's maintenance.
export function lockOutcome(file, pid, now = Date.now()) {
  const read = readLockFile(file);
  const lock = pid && read?.pid === pid ? read : null; // the holder may have left or still be writing
  return {
    outcome: basename(file) === 'orchestrator.lock' && lock && !lock.by ? 'pass_running' : 'lock_held',
    lock: basename(file), pid: typeof pid === 'number' ? pid : null,
    age_ms: lock ? Math.max(0, Math.floor(now - lock.heldFrom)) : null,
  };
}

// What a pass says when orchestrator.lock `file` is held by `pid`: its message, and the `held` its verdict
// carries for the supervisor's record of the refusal (supervisor.mjs runPass).
export function lockRefusal(file, pid) {
  const { since = '?', by = '' } = readLockFile(file) ?? {};
  return { held: lockOutcome(file, pid), message: `another orchestrator holds the lock (pid ${pid ?? '?'}${by ? `, ${by}` : ''}, since ${since}).\nif it is dead, remove ${file}` };
}

export function killedPass(result, startedAt, now = Date.now()) {
  if (result.error?.code !== 'ETIMEDOUT') return null;
  return { outcome: 'pass_killed', pass_at: startedAt, pid: result.pid ?? null, age_ms: Math.max(0, now - Date.parse(startedAt)) };
}

// Appends `record` to JSONL journal `file`, and keeps the newest `keep` once it holds a fifth more than that.
export function appendTrimmed(file, record, keep) {
  appendFileSync(file, `${JSON.stringify(record)}\n`);
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  if (lines.length > keep * 1.2) writeTextAtomic(file, `${lines.slice(-keep).join('\n')}\n`);
}

// A waiting tick can write alongside the round holding the tick lock. Serialize the append and
// occasional trim on the journal's own lock, independent of the locks reported in its lines.
export function appendTick(state, { now, repo, batch = null, ...record }) {
  const file = ticksPath(state);
  try {
    withDirLock(`${file}.lock`, () => appendTrimmed(file, { at: iso(now), repo, batch, ...record }, KEEP));
  } catch { /* advisory, like supervisor.rounds.jsonl */ }
}
