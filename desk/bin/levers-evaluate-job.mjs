#!/usr/bin/env node
// The levers' daily evaluation (levers-evaluate.mjs evaluateDue) as a process of its own, since it can take
// longer than a pass may last. One pass starts it and a later one, in whatever batch, prints its lines. It is
// detached, so a pass that ends or is stopped leaves it running. One on this computer at a time, in
// ~/.desk-autopilot/levers/:
//
//   evaluate-job.json          the last one started: { id, pid, spawned, said (a pass has printed how it
//                              ended), failed (when a pass found it had failed, else null) }
//   evaluate-job.result.json   how it ended, once it has: { id, at, lines } or { id, at, error }
//   evaluate-job.log           what it printed itself
//
//   import { evaluationStep } from './levers-evaluate-job.mjs'
//   levers-evaluate-job.mjs run <id>     what evaluationStep starts, never run by hand
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holds, tryLock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { spanText } from './host-jobs.mjs';
import { isMain } from './is-main.mjs';
import { evaluateDue, evaluationState } from './levers-evaluate.mjs';
import { leversDir } from './levers-view.mjs';

const SELF = fileURLToPath(import.meta.url);
// The least time between finding that one failed and starting the next.
const RETRY_MS = 60 * 60 * 1000;
// One still running after this long is taken to be stuck, and is ended.
const MAX_RUN_MS = 6 * 60 * 60 * 1000;

const at = (name) => join(leversDir(), name);
const recFile = () => at('evaluate-job.json');
const resultFile = () => at('evaluate-job.result.json');
const logFile = () => at('evaluate-job.log');
const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// How the evaluation of record `rec` stands: { running: ms } while it is out, else { lines } or { error }.
function outcomeOf(rec, now) {
  // Read before the result, so one that ends between the two reads is not taken for a stopped one.
  const live = !!rec.pid && holds(rec.pid, rec.spawned);
  const result = readJson(resultFile());
  if (result?.id === rec.id) return result;
  if (!live) return { error: `its process stopped before it finished (what it printed is in ${logFile()})` };
  if (now - rec.spawned < MAX_RUN_MS) return { running: now - rec.spawned };
  try { process.kill(-rec.pid, 'SIGTERM'); } catch { /* it ended meanwhile */ }
  return { error: `it had not finished after ${spanText(MAX_RUN_MS)}, so it was ended` };
}

function startJob() {
  const id = randomUUID();
  rmSync(resultFile(), { force: true });
  const fd = openSync(logFile(), 'w');
  try {
    const child = spawn(process.execPath, [SELF, 'run', id], { detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.on('error', () => { /* it has no pid, so the next step finds it stopped */ });
    child.unref();
    writeJsonAtomic(recFile(), { id, pid: child.pid ?? null, spawned: Date.now(), said: false, failed: null });
  } finally { closeSync(fd); }
}

// One pass's step: prints how the last evaluation ended, once, then starts one where the day's is due and none
// is out, unless `start` is false (a pass past its soft deadline). It waits on nothing.
//   -> the pass's lines
export function evaluationStep({ now = Date.now(), start = true } = {}) {
  const lock = at('evaluate-job.lock.d');
  mkdirSync(leversDir(), { recursive: true });
  if (tryLock(lock) !== true) return []; // another batch's pass is at this step
  try {
    const out = [];
    let rec = readJson(recFile());
    if (rec && !rec.said) {
      const o = outcomeOf(rec, now);
      if (o.running != null) return [`levers evaluate: running in a process of its own, for ${spanText(o.running)} so far`];
      rec = { ...rec, said: true, failed: o.error ? new Date(now).toISOString() : null };
      writeJsonAtomic(recFile(), rec);
      if (o.error) out.push(`levers evaluate: failed: ${o.error}. It is tried again after an hour`);
      else out.push(...o.lines);
    }
    if (!start || (rec?.failed && now - Date.parse(rec.failed) < RETRY_MS) || evaluationState({ now }) !== 'due') return out;
    startJob();
    return [...out, 'levers evaluate: started, in a process of its own'];
  } finally { unlock(lock); }
}

// The job itself: evaluates, and writes how it ended.
function run([id]) {
  // The pass writes this too; it is here for one stopped between starting the job and writing it.
  if (readJson(recFile())?.id !== id) writeJsonAtomic(recFile(), { id, pid: process.pid, spawned: Date.now(), said: false, failed: null });
  let end;
  try {
    const r = evaluateDue();
    end = { lines: [r.line, ...(r.detail ?? [])].filter(Boolean) };
  } catch (e) {
    console.error(e);
    end = { error: String(e?.message ?? e).split('\n')[0] };
  }
  writeJsonAtomic(resultFile(), { id, at: new Date().toISOString(), ...end });
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { run };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || args.length !== 1) { console.error('usage: levers-evaluate-job.mjs run <id>'); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}
