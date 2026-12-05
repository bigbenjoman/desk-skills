// A repo's GitHub Actions run list filtered by status alone (queued, in_progress, completed), kept in
// the repo's runner.json beside health's runner read, so every caller on this machine reads each status
// at most once per RUN_LIST_TTL_MS: at most 6 an hour (DS-1349, DS-1383). Each status's list is stored
// as soon as its read answers, whatever the reads after it do. Reads also narrowed by branch, head_sha or
// created are other queries and are not kept here.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as E from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

export const RUN_LIST_TTL_MS = 10 * 60 * 1000;
// The fields of a run any caller reads from a list: health's runner check and desk-ci's app id read.
const FIELDS = ['id', 'name', 'created_at', 'started_at', 'head_sha'];

export const runListPath = (repo, status, perPage) => `repos/${repo}/actions/runs?status=${status}&per_page=${perPage}`;

// The runner.json of `repo` on this machine (health.mjs runnerFile): the state this process runs under
// where `repo` is the repo it works in, else that repo's standing state folder; null where none resolves.
export function repoRunnerFile(repo) {
  try {
    const own = (() => { try { return E.ghRepo(); } catch { return null; } })();
    const state = own && own.toLowerCase() === String(repo).toLowerCase() ? E.stateDir() : E.batchPaths(E.slugOf(repo)).state;
    return join(E.repoStateOf(state), 'runner.json');
  } catch { return null; }
}

const readRecord = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// The list of `status` stored in `file`, while under ttlMs old and holding at least `perPage` runs' worth
// of page. -> { at (ms), runs }, or null where there is none to use; ttlMs 0 uses none.
export function storedRunList(file, status, { now, perPage, ttlMs = RUN_LIST_TTL_MS }) {
  if (!file || !(ttlMs > 0)) return null;
  const l = readRecord(file)?.lists?.[status];
  const at = Date.parse(l?.at ?? '');
  return Math.abs(now - at) < ttlMs && Array.isArray(l.runs) && Number(l.per_page) >= perPage ? { at, runs: l.runs } : null;
}

// Stores `runs`, the list of `status` read at `now` with that page size, under runner.json's write lock;
// the rest of the record is kept. A lock not taken leaves the file as it was.
export function storeRunList(file, status, runs, { now, perPage }) {
  if (!file) return;
  const kept = [].concat(runs ?? []).map((r) => Object.fromEntries(FIELDS.filter((f) => r?.[f] !== undefined).map((f) => [f, r[f]])));
  try {
    withDirLock(`${file}.lock`, () => {
      const rec = readRecord(file) ?? {};
      writeJsonAtomic(file, { ...rec, lists: { ...(rec.lists ?? {}), [status]: { at: new Date(now).toISOString(), per_page: perPage, runs: kept } } });
    });
  } catch { /* left as it was */ }
}
