#!/usr/bin/env node
// The levers' daily evaluation (levers-evaluate.mjs evaluateDue) as a process of its own, since it can take
// longer than a pass may last. One pass starts it and a later one, in whatever batch, prints its lines. It is
// detached, so a pass that ends or is stopped leaves it running. One on this computer at a time, in
// ~/.desk-autopilot/levers/:
//
//   evaluate-job.json          the last one started: { id, started, pid, spawned, telling (the pass printing
//                              how it ended: { pid, at }), said (one has printed it), failed (when a pass
//                              found it had failed, else null) }
//   evaluate-job.result.json   how it ended, once it has: { id, at, lines } or { id, at, error }
//   evaluate-job.log           what it printed itself
//
//   import { evaluationStep } from './levers-evaluate-job.mjs'
//   levers-evaluate-job.mjs run <id>     what evaluationStep starts, never run by hand
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { holds, tryLock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { endGroup, launch, readJson, readRun, recordSelf, spanText } from './host-jobs.mjs';
import { isMain } from './is-main.mjs';
import { evaluateDue, evaluationState } from './levers-evaluate.mjs';
import { leversDir } from './levers-view.mjs';

const SELF = fileURLToPath(import.meta.url);
// The least time between finding that one failed and starting the next.
const RETRY_MS = 60 * 60 * 1000;
// One still running after this long is taken to be stuck, and is ended.
const MAX_RUN_MS = 6 * 60 * 60 * 1000;
// How soon a batch with nothing else to do runs a pass again while one is out.
const CHECK_MS = 5 * 60 * 1000;

const at = (name) => join(leversDir(), name);
const recFile = () => at('evaluate-job.json');
const resultFile = () => at('evaluate-job.result.json');
const logFile = () => at('evaluate-job.log');
const iso = (ms) => new Date(ms).toISOString();

// How the evaluation of record `rec` stands: { running: ms } while it is out, else { lines } or { error }.
function outcomeOf(rec, now) {
  const { live, result } = readRun(rec, resultFile(), now);
  if (result?.id === rec.id) return result;
  if (!live) return { error: `its process stopped before it finished (what it printed is in ${logFile()})` };
  const running = now - Date.parse(rec.started);
  if (running < MAX_RUN_MS) return { running };
  endGroup(rec);
  return { error: `it had not finished after ${spanText(MAX_RUN_MS)}, so it was ended` };
}

function startJob() {
  const id = randomUUID();
  launch({ script: SELF, args: [id], file: recFile(), result: resultFile(), log: logFile(), rec: { id, started: iso(Date.now()), said: false, failed: null } });
}

// One pass's step: gives how the last evaluation ended, else starts one where the day's is due and none is
// out, unless `start` is false (a pass past its soft deadline). It waits on nothing.
//   -> { lines, next, delivered }: the pass's lines; when a pass is next needed for the evaluation (null for
//      no time of its own); and what the pass calls once it has printed them. A pass that ends before then
//      leaves them to the next one, and no evaluation starts over them.
export function evaluationStep({ now = Date.now(), start = true } = {}) {
  const step = (o = {}) => ({ lines: [], next: null, delivered: () => {}, ...o });
  const soon = iso(now + CHECK_MS);
  const lock = at('evaluate-job.lock.d');
  mkdirSync(leversDir(), { recursive: true });
  if (tryLock(lock) !== true) return step({ next: soon }); // another batch's pass is at this step
  try {
    const rec = readJson(recFile());
    const due = evaluationState({ now }) === 'due';
    const retryAt = (failed) => iso(Date.parse(failed) + RETRY_MS);
    if (rec && !rec.said) {
      if (rec.telling && holds(rec.telling.pid, rec.telling.at)) return step({ next: soon });
      const o = outcomeOf(rec, now);
      if (o.running != null) return step({ lines: [`levers evaluate: running in a process of its own, for ${spanText(o.running)} so far`], next: soon });
      const told = { ...rec, telling: { pid: process.pid, at: Date.now() }, failed: o.error ? rec.failed ?? iso(now) : null };
      writeJsonAtomic(recFile(), told);
      return step({
        lines: o.error ? [`levers evaluate: failed: ${o.error}. It is tried again after an hour`] : o.lines,
        next: !due ? null : o.error ? retryAt(told.failed) : soon,
        delivered: () => writeJsonAtomic(recFile(), { ...told, telling: null, said: true }),
      });
    }
    if (!due) return step();
    if (rec?.failed && now < Date.parse(retryAt(rec.failed))) return step({ next: retryAt(rec.failed) });
    if (!start) return step({ next: soon });
    startJob();
    return step({ lines: ['levers evaluate: started, in a process of its own'], next: soon });
  } finally { unlock(lock); }
}

// The job itself: evaluates, and writes how it ended. One the record no longer names does nothing.
function run([id]) {
  const rec = readJson(recFile());
  if (rec?.id !== id) return;
  recordSelf(recFile(), rec);
  let end;
  try {
    const r = evaluateDue();
    end = { lines: [r.line, ...(r.detail ?? [])].filter(Boolean) };
  } catch (e) {
    console.error(e);
    end = { error: String(e?.message ?? e).split('\n')[0] };
  }
  writeJsonAtomic(resultFile(), { id, at: iso(Date.now()), ...end });
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { run };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || args.length !== 1) { console.error('usage: levers-evaluate-job.mjs run <id>'); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}
