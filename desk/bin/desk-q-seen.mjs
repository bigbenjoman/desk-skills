// desk-q's state-file reads that parse a file again only once it changes (parse-cache.mjs), kept beside
// desk-q.mjs and desk-q-model.mjs so neither grows. What they return is shared: read it, never change it.
import { readFileSync } from 'node:fs';
import { readJsonOrRefuse, readQueueSeen } from './batch-state.mjs';
import { staleReads } from './build-memo.mjs';
import { forgetWorkers } from './codex-worker.mjs';
import { endedNormally, tailText } from './harvest.mjs';
import { forgetParsed, parsedFile } from './parse-cache.mjs';
import * as PM from './pass-metrics.mjs';
import { attachArchive } from './queue-store.mjs';
import { usageLimit } from './usage-limit.mjs';

// After a change desk-q made itself: every held read is stale, and every parsed file and the session
// registry are read afresh, whatever their stamps say (a rewrite can keep a file's mtime and size).
export function changedHere() {
  staleReads();
  forgetParsed();
  forgetWorkers();
}

// A triage log's last 64 KB holds the result line and the usage-limit event before it.
const TRIAGE_TAIL = 64 * 1024;
// How the triage log `file` ended: null while it runs, else { limit, resetsAt } (usage-limit.mjs), limit
// true where Claude refused it at a limit it never resumed from.
export const triageEnd = (file) => parsedFile('triage end', file, () => {
  let text = '';
  try { text = tailText(file, TRIAGE_TAIL); } catch { /* unread: taken as running */ }
  const l = /** @type {{ kind: string, resumed?: boolean, resetsAt?: number | null } | null} */ (usageLimit(text).last);
  return l?.kind === 'limit' && !l.resumed ? { limit: true, resetsAt: l.resetsAt } : endedNormally(text) ? { limit: false } : null;
});

// Ticket `key`'s triage record at `p`; throws as readJsonOrRefuse does.
export const triageRecordSeen = (p, key) => parsedFile('triage record', p, () => readJsonOrRefuse(p, `re-run triage.sh ${key}`));

// A batch's queue as loadBatch and lightBatch read it, archive attached (queue-store.mjs attachArchive),
// parsed again only once it or its archive changes (batch-state.mjs readQueueSeen).
export const readBatchQueue = (queuePath) => readQueueSeen(queuePath, (p) => attachArchive(readJsonOrRefuse(p, 'restore it, or start a new batch there'), p));

// The last pass's line in `stateDir` (pass-metrics.mjs latestLine).
export const passLineSeen = (stateDir) => parsedFile('pass line', PM.metricsPath(stateDir), () => PM.latestLine(stateDir));

// A JSON file's value, null where it is missing or unreadable (desk-q-model.mjs readJson).
export const readJsonSeen = (p) => parsedFile('json', p, () => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } });
