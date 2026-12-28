// Runs the model router's shadow observer (model-router-observe.mjs) for this repo once passes have ended,
// with no person in it. supervisor.mjs calls startObserver at the end of a round: with the observer on, a
// pass ended since the last run began and no run still going, it starts this script detached and waits for
// nothing, so no pass, worker start or merge waits on a run or reads what it did.
//
// A run observes each of the repo's batches in turn, each in a process of its own ended at RUN_LIMIT_MS, so
// an observer that hangs, crashes or cannot start is a recorded error and never a run that stays. It holds
// <repo state>/model-router-observer.lock, and keeps in <repo state>/model-router-observer.json when it began
// and ended and the last error any run met. Neither is in the observer's own store, which may be what failed.
//
//   node model-router-observer-run.mjs     one run over the repo's batches (or the one batch pinned)
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { constants, setPriority } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { batchPinned, listBatches, runBatches } from './batches.mjs';
import { cutText } from './cut-text.mjs';
import { batchPaths, repoStateOf, stateDir } from './desk-env.mjs';
import { isHeld, tryLock, unlock, writeJsonAtomic } from './dir-lock.mjs';
import { isMain } from './is-main.mjs';
import { activityLines, auditLines, inWindow, observeSettings } from './model-router-observe.mjs';
import { launchKeys, launchLines } from './model-router-evidence.mjs';
import { decisionsPath } from './next-activity.mjs';
import { usageDir } from './usage-files.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUN_LIMIT_MS = Number(process.env.DESK_OBSERVER_LIMIT_MS) || 10 * 60 * 1000;
const HOUR_MS = 3_600_000;
export const SILENT_MS = 24 * HOUR_MS;
// How long a start may go unrecorded before it counts: its pass has to end and a run to reach it.
export const START_GRACE_MS = HOUR_MS;

const lockDir = (repoState) => join(repoState, 'model-router-observer.lock');
export const runFile = (repoState) => join(repoState, 'model-router-observer.json');
export const readRun = (repoState) => { try { return JSON.parse(readFileSync(runFile(repoState), 'utf8')) ?? {}; } catch { return {}; } };

// Whether the observer records what happens now: on, usable and inside its window.
const recordsNow = (cfg, now) => Boolean(cfg.observe) && inWindow(cfg.observe, now);
// When the last pass of `batches` that recorded its decisions did, in ms, whoever ran it.
const lastPassMs = (batches) => Math.max(0, ...batches.map((b) => { try { return statSync(decisionsPath(b.state)).mtimeMs; } catch { return 0; } }));

// Starts a run over `batches` where one is due. `ended`: a pass ended that recorded no decisions, as one
// killed at its limit does.  -> whether it started one
export function startObserver(batches, { ended = false } = {}) {
  if (!recordsNow(observeSettings(), Date.now())) return false;
  const repoState = repoStateOf(batches[0].state);
  if (!ended && lastPassMs(batches) <= (Date.parse(readRun(repoState).started_at) || 0)) return false;
  if (isHeld(lockDir(repoState))) return false;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], { cwd: process.cwd(), env: process.env, detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
  return true;
}

// What went wrong in the observer's process `r`, in one line, or null.
function errorOf(r) {
  if (r.error?.code === 'ETIMEDOUT') return `the observer was stopped after ${RUN_LIMIT_MS / 1000} seconds`;
  if (r.error) return `the observer could not be started: ${r.error.code ?? r.error.message}`;
  let said = null;
  try { said = JSON.parse(String(r.stdout).trim().split('\n').at(-1)); } catch { /* it ended before it answered */ }
  if (said?.error) return String(said.error);
  if (r.status === 0) return null;
  const lines = String(r.stderr).split('\n').map((l) => l.trim()).filter(Boolean);
  return `the observer ended with ${r.signal ?? `exit ${r.status}`}: ${lines.find((l) => /^\w*Error\b/.test(l)) ?? lines[0] ?? 'it said nothing'}`;
}

// One run.  -> false where another run holds the lock
export function runObserver() {
  const repoState = repoStateOf(stateDir());
  if (tryLock(lockDir(repoState)) !== true) return false;
  try {
    const started_at = new Date().toISOString();
    let last = { ...readRun(repoState), started_at, ended_at: null };
    const keep = (more) => { last = { ...last, ...more }; try { writeJsonAtomic(runFile(repoState), last); } catch { /* the next round starts a run again */ } };
    keep({});
    const pinned = batchPinned();
    for (const b of runBatches(pinned)) {
      const env = { ...process.env };
      if (!pinned) { delete env.DESK_BATCH; if (b.name) env.DESK_BATCH = b.name; }
      const error = errorOf(spawnSync(process.execPath, [join(HERE, 'model-router-observe.mjs')], { env, encoding: 'utf8', timeout: RUN_LIMIT_MS, killSignal: 'SIGKILL' }));
      if (error) keep({ error: cutText(error, 200), error_at: new Date().toISOString() });
    }
    keep({ ended_at: new Date().toISOString() });
    return true;
  } finally { unlock(lockDir(repoState)); }
}

// Each repo of `slugs` whose observer is on and has recorded nothing for SILENT_MS though a worker started in
// that time: when it last recorded (else when it was switched on, or as far back as records are kept if that is
// later, as a start from before then may have been recorded and pruned), and the last error a run met, if any.
//   -> [{ repo, since, error, error_at }]
export function silentRepos(slugs, { dir = usageDir(), now = Date.now() } = {}) {
  const cfg = observeSettings(dir);
  if (!recordsNow(cfg, now) || now - cfg.observe.activatedAt < SILENT_MS) return [];
  const from = Math.max(cfg.observe.activatedAt, now - cfg.observe.retentionDays * 24 * HOUR_MS);
  return slugs.flatMap((repo) => {
    const recorded = [...auditLines(repo, dir).filter((l) => !l.dry_run), ...activityLines(repo, dir)].map((l) => Date.parse(l.at)).filter(Number.isFinite);
    const since = recorded.reduce((a, b) => Math.max(a, b), from);
    if (now - since < SILENT_MS) return [];
    const missed = (l) => l.outcome === 'spawned' && Date.parse(l.at) > since && Date.parse(l.at) <= now - START_GRACE_MS;
    if (!listBatches(repo).some((b) => launchKeys(b.state).some((k) => launchLines(b.state, k).some(missed)))) return [];
    const { error = null, error_at = null } = readRun(batchPaths(repo).state);
    return [{ repo, since: new Date(since).toISOString(), error, error_at }];
  });
}

if (isMain(import.meta.url, process.argv[1])) {
  if (process.argv.length > 2) { console.error('usage: model-router-observer-run.mjs'); process.exit(2); }
  // Workers and passes on this computer come first; the observer's processes inherit it.
  try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* it runs at the usual priority */ }
  runObserver();
}
