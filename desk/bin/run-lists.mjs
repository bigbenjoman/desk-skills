// The repo's runner.json, beside every batch's state, and the GitHub Actions run lists filtered by
// status alone (queued, in_progress, completed) kept in it beside health's runner read, so health and
// desk-ci read each status at most once per RUN_LIST_TTL_MS: at most 6 an hour. Each status's list is
// stored as soon as its read answers, whatever the reads after it do. Reads also narrowed by branch,
// head_sha or created are other queries and are not kept here, and desk-clearance's merge gate reads
// its lists live.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

export const RUN_LIST_TTL_MS = 10 * 60 * 1000;
// The fields of a run any caller reads from a list: health's runner check and desk-ci's app id read.
const FIELDS = ['id', 'name', 'path', 'created_at', 'started_at', 'head_sha', 'prs'];
// The PRs a run is for, by number: `prs` on a stored run, else GitHub's own list.
export const runPrs = (run) => run?.prs ?? [].concat(run?.pull_requests ?? []).map((p) => p?.number).filter(Boolean);

export const runListPath = (repo, status, perPage) => `repos/${repo}/actions/runs?status=${status}&per_page=${perPage}`;

// The repo-wide runner.json of the batch state `state`.
export const runnerFile = (state) => join(E.repoStateOf(state), 'runner.json');
export const readRunnerRecord = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
// runner.json changed under its write lock, so no two writers overwrite each other: change(current
// record) gives the new record, or null to leave it. A lock not taken leaves the file as it was.
export function updateRunnerRecord(file, change) {
  try {
    withDirLock(`${file}.lock`, () => {
      const next = change(readRunnerRecord(file));
      if (next) writeJsonAtomic(file, next);
    });
  } catch { /* left as it was */ }
}

// The runner.json of `repo` on this machine: the state this process runs under where `repo` is the repo
// it works in, else that repo's standing state folder; null where none resolves.
export function repoRunnerFile(repo) {
  try {
    const own = (() => { try { return E.ghRepo(); } catch { return null; } })();
    return runnerFile(own && own.toLowerCase() === String(repo).toLowerCase() ? E.stateDir() : E.batchPaths(E.slugOf(repo)).state);
  } catch { return null; }
}

// The list of `status` stored in `file`, while under ttlMs old and holding at least `perPage` runs' worth
// of page. -> { at (ms), runs }, or null where there is none to use; ttlMs 0 uses none.
export function storedRunList(file, status, { now, perPage, ttlMs = RUN_LIST_TTL_MS }) {
  if (!file || !(ttlMs > 0)) return null;
  const l = readRunnerRecord(file)?.lists?.[status];
  const at = Date.parse(l?.at ?? '');
  return Math.abs(now - at) < ttlMs && Array.isArray(l.runs) && Number(l.per_page) >= perPage ? { at, runs: l.runs } : null;
}

// Stores `runs`, the list of `status` read at `now` with that page size; the rest of the record is kept.
export function storeRunList(file, status, runs, { now, perPage }) {
  if (!file) return;
  const kept = [].concat(runs ?? []).map((x) => ({ ...x, prs: runPrs(x) })).map((r) => Object.fromEntries(FIELDS.filter((f) => r?.[f] !== undefined).map((f) => [f, r[f]])));
  updateRunnerRecord(file, (rec) => ({ ...(rec ?? {}), lists: { ...(rec?.lists ?? {}), [status]: { at: new Date(now).toISOString(), per_page: perPage, runs: kept } } }));
}
