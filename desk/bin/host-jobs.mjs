#!/usr/bin/env node
// A host action too long for a pass to wait on (a `job` handler in host-actions.mjs: compare-pass, replay
// and cpu-profile), run as a process of its own that one pass starts and a later one collects. It is
// detached, so a pass that ends or is stopped leaves it running, and it keeps its place in the test
// lock's queue between passes. Per request, one per ticket, head and handler:
//
//   <dir>/jobs/<KEY>-<head>-<id>.job.json      the request and what it runs with: { key, head, handler, params,
//                                              opts, state (the batch's state folder), asked, started, attempt,
//                                              deaths, lockWait, code, pid, spawned }
//   <dir>/jobs/<KEY>-<head>-<id>.result.json   handleRequest's result for that attempt, once it ends
//   <dir>/jobs/<KEY>-<head>-<id>.log           what the job itself printed
//
//   host-jobs.mjs run <job file> <attempt>     what startJob starts, never run by hand
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { holds, writeJsonAtomic } from './dir-lock.mjs';
import { HEAD_LOCK_WAIT_S, handleRequest, requestStem, runFolder } from './host-actions.mjs';
import { GOT_LOCK } from './host-head-run.mjs';
import { isMain } from './is-main.mjs';
import { groupLeft, processRows } from './worker-stop.mjs';

const SELF = fileURLToPath(import.meta.url);
// How long a job with no pid recorded is taken to be starting.
const STARTING_MS = 5 * 60 * 1000;
// The runs of one request that may stop before they finish (a restart of the computer, a kill) before it
// goes to the person, and the least each run after such a stop waits for the lock.
const MAX_STOPS = 3;
const RESTART_WAIT_S = 600;
// How long a job no batch has collected is kept.
const KEEP_MS = 24 * 60 * 60 * 1000;

const jobPath = (dir, stem, ext) => join(dir, 'jobs', `${stem}.${ext}`);
const stemOf = (r) => requestStem(r.key, r.head, r.handler);
export const readJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
export const spanText = (ms) => { const m = Math.max(0, Math.floor(ms / 60000)); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };

// Ends the process group job `rec` leads. Only for one known to be its own: `left`, or its pid still held.
export function endGroup(rec) {
  try { process.kill(-rec.pid, 'SIGTERM'); } catch { /* it ended meanwhile */ }
}

// Whether the job of record `rec` ({ started, pid, spawned }) runs, and what file `result` holds, else null.
export function readRun(rec, result, now) {
  // Read before the result, so a job that ends between the two reads is not taken for a stopped one.
  const live = rec.pid ? holds(rec.pid, rec.spawned) : now - Date.parse(rec.started) < STARTING_MS;
  return { live, result: readJson(result) };
}

// Runs `script run <args>` as a detached process that prints to `log`, its record `rec` in `file`, and
// removes the last run's `result`.
export function launch({ script, args, cwd, file, result, log, rec }) {
  rmSync(result, { force: true });
  writeJsonAtomic(file, rec);
  const fd = openSync(log, 'w');
  try {
    const child = spawn(process.execPath, [script, 'run', ...args], { cwd, detached: true, stdio: ['ignore', fd, fd], env: process.env });
    child.on('error', () => { /* no pid was recorded, so a later pass finds it stopped */ });
    child.unref();
    if (child.pid) writeJsonAtomic(file, { ...rec, pid: child.pid, spawned: Date.now() });
  } finally { closeSync(fd); }
}

// A job's own first step. `launch` writes this too; it is here for a pass stopped between starting the job
// and writing it.
export function recordSelf(file, rec) {
  if (!rec.pid) writeJsonAtomic(file, { ...rec, pid: process.pid, spawned: Date.now() });
}

// The job of request { key, head, handler }, or null when none was started: { state: 'running' | 'done' |
// 'stopped', rec, result (when done), left (when stopped: whether processes of its run are still there) }.
// A failure whose own code has since been removed (an older release) counts as stopped. One whose processes
// cannot be read counts as running.
export function readJob(dir, req, { bootMs = 0, now = Date.now() } = {}) {
  const stem = stemOf(req);
  const rec = readJson(jobPath(dir, stem, 'job.json'));
  if (!rec) return null;
  const { live, result } = readRun(rec, jobPath(dir, stem, 'result.json'), now);
  if (result?.attempt === rec.attempt && (result.ok || result.busy || existsSync(rec.code))) return { state: 'done', rec, result };
  if (live) return { state: 'running', rec };
  try {
    return { state: 'stopped', rec, left: !!rec.pid && groupLeft({ id: rec.pid, at: rec.spawned }, processRows(), { bootMs }).length > 0 };
  } catch { return { state: 'running', rec }; }
}

// Starts job `rec` as its next attempt, in an empty run folder.
function startJob(dir, rec) {
  const stem = stemOf(rec);
  const file = jobPath(dir, stem, 'job.json');
  mkdirSync(join(dir, 'jobs'), { recursive: true });
  rmSync(runFolder(dir, rec.key, rec.head, rec.handler), { recursive: true, force: true });
  launch({ script: SELF, args: [file, String(rec.attempt)], cwd: dir, file, result: jobPath(dir, stem, 'result.json'), log: jobPath(dir, stem, 'log'), rec });
}

// One pass's step for request { key, head, handler, params }: starts its job, waits on it, or collects it.
// `opts` is what handleRequest runs it with ({ enabled, repo, base, slug }) and `state` the batch's state
// folder. A busy lock leaves the request waiting until HEAD_LOCK_WAIT_S has passed since it was first asked.
// A job asked for with other params (another suite) is never this request's: it is ended, and this one starts.
// -> { wait: line } while it is still out, or { result }, handleRequest's, with `waited` where it is busy.
export function jobStep(dir, req, { opts, state, bootMs = 0, now = Date.now() }) {
  const what = `host action ${req.handler}`;
  const found = readJob(dir, req, { bootMs, now });
  const other = !!found && !isDeepStrictEqual(found.rec.params, req.params);
  if (other && (found.state === 'running' || found.left)) {
    if (found.left || (found.rec.pid && holds(found.rec.pid, found.rec.spawned))) endGroup(found.rec);
    return { wait: `${what} is still out with other parameters, and that run is being ended: this one starts on a later pass` };
  }
  const j = other ? null : found;
  const askedMs = j ? Date.parse(j.rec.asked) : now;
  const waitedMs = now - askedMs;
  if (j?.state === 'running') {
    const got = existsSync(join(runFolder(dir, req.key, req.head, req.handler), GOT_LOCK));
    return { wait: got ? `${what} is running` : `${what} waits for a test lock slot (asked ${spanText(waitedMs)} ago)` };
  }
  if (j?.state === 'done' && !j.result.busy) return { result: j.result };
  if (j?.state === 'done' && waitedMs >= HEAD_LOCK_WAIT_S * 1000) return { result: { ...j.result, waited: spanText(waitedMs) } };
  if (j?.left) {
    endGroup(j.rec);
    return { wait: `${what} was stopped before it finished, and what it left running is being ended: it starts again on a later pass` };
  }
  const stopped = j?.state === 'stopped';
  const deaths = (j?.rec.deaths ?? 0) + (stopped ? 1 : 0);
  if (deaths >= MAX_STOPS) return { result: { ok: false, handler: req.handler, error: `its run was stopped before it finished ${deaths} times` } };
  const lockWait = Math.max(stopped ? RESTART_WAIT_S : 1, Math.ceil(HEAD_LOCK_WAIT_S - waitedMs / 1000));
  try {
    startJob(dir, { key: req.key, head: req.head, handler: req.handler, params: req.params, opts, state, asked: new Date(askedMs).toISOString(),
      started: new Date(now).toISOString(), attempt: (found?.rec.attempt ?? 0) + 1, deaths, lockWait, code: SELF });
  } catch (e) { return { result: { ok: false, handler: req.handler, error: `it could not be started: ${e.message}` } }; }
  return { wait: `${what} ${j ? `started again, as ${stopped ? 'its last run was stopped before it finished' : 'the test lock was busy'}` : 'started'}, in a process of its own` };
}

// Removes the jobs of the batch at `state` that no ticket waits on (`waiting(rec)`) and that no longer run,
// with their run folders, and any batch's once it is KEEP_MS old.
export function sweepJobs(dir, { state, waiting, bootMs = 0, now = Date.now() }) {
  let names = [];
  try { names = readdirSync(join(dir, 'jobs')).filter((f) => f.endsWith('.job.json')); } catch { return; }
  for (const f of names) {
    const rec = readJson(join(dir, 'jobs', f));
    if (!rec || (rec.state === state ? waiting(rec) : now - Date.parse(rec.started) < KEEP_MS)) continue;
    const j = readJob(dir, rec, { bootMs, now });
    if (!j || j.state === 'running') continue;
    if (j.left) { endGroup(rec); continue; }
    try {
      rmSync(runFolder(dir, rec.key, rec.head, rec.handler), { recursive: true, force: true });
      for (const ext of ['result.json', 'log', 'job.json']) rmSync(jobPath(dir, stemOf(rec), ext), { force: true });
    } catch { /* the job file is still there, so the next pass tries again */ }
  }
}

// The job itself: handles the request in `file`, clears its run folder of all but what it printed, and
// writes the result. An attempt that is no longer the file's does nothing.
function run([file, attempt]) {
  const rec = readJson(file);
  if (!rec || String(rec.attempt) !== attempt) return;
  recordSelf(file, rec);
  const dir = join(file, '..', '..');
  let r;
  try { r = handleRequest(rec, { ...rec.opts, dir, lockWait: rec.lockWait }); } catch (e) { r = { ok: false, handler: rec.handler, error: e.message }; }
  const at = runFolder(dir, rec.key, rec.head, rec.handler);
  let left = [];
  try { left = readdirSync(at).filter((f) => join(at, f) !== r.outFile); } catch { /* nothing ran */ }
  for (const f of left) try { rmSync(join(at, f), { recursive: true, force: true }); } catch (e) { console.error(`host-jobs: ${f} was not removed: ${e.message}`); }
  const { out: _out, ...result } = r;
  writeJsonAtomic(jobPath(dir, stemOf(rec), 'result.json'), { ...result, attempt: rec.attempt, at: new Date().toISOString() });
}

// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { run };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd) || args.length !== 2) { console.error('usage: host-jobs.mjs run <job file> <attempt>'); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}
