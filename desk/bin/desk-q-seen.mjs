// desk-q's state-file reads that parse a file again only once it changes (parse-cache.mjs), kept beside
// desk-q.mjs and desk-q-model.mjs so neither grows. What they return is shared: read it, never change it.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readJsonOrRefuse, readQueueSeen } from './batch-state.mjs';
import { staleReads } from './build-memo.mjs';
import { forgetWorkers } from './codex-worker.mjs';
import { endedNormally, tailText } from './harvest.mjs';
import { forgetParsed, parsedFile } from './parse-cache.mjs';
import * as PM from './pass-metrics.mjs';
import { attachArchive, readArchiveSeen } from './queue-store.mjs';
import { diskStore, settled } from './seen-disk.mjs';
import { sinceGoesOn, triageEnded } from './triage-log.mjs';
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
// The ends of logs that have settled, kept across processes (seen-disk.mjs): a repo keeps a log for every
// ticket it ever triaged, and none of them change. `urls` are the modules that decide an end.
const ENDS = diskStore('triage-ends', { max: 10_000,
  urls: ['desk-q-seen', 'harvest', 'triage-log', 'usage-limit'].map((m) => new URL(`./${m}.mjs`, import.meta.url)) });
// How the triage log `file` ended: null while it runs, else { limit, resetsAt } (usage-limit.mjs), limit
// true where a usage limit stopped it. triage.sh writes how it ended (triage-log.mjs); a log from before it
// did is read for the event Claude ended on.
function triageEnd(file) {
  const text = sinceGoesOn(tailText(file, TRIAGE_TAIL));
  const end = triageEnded(text);
  if (end) return end;
  const l = /** @type {{ kind: string, resumed?: boolean, resetsAt?: number | null } | null} */ (usageLimit(text).last);
  return l?.kind === 'limit' && !l.resumed ? { limit: true, resetsAt: l.resetsAt } : endedNormally(text) ? { limit: false } : null;
}
// The triage log `file` as { at, end }, `at` its mtime and `end` how it ended (triageEnd), or null with no
// such log. Read again only once it changes, by this process or, once settled, by any.
const triageLog = (file) => parsedFile('triage log', file, (stamp) => {
  if (stamp === '-') return null;
  const at = Number(stamp.split(':')[1]) / 1e6;
  const known = ENDS.get(file, stamp);
  if (known !== undefined) return { at, end: known };
  let end;
  try { end = triageEnd(file); } catch { return { at, end: null }; /* unread: taken as running */ }
  if (settled(at)) ENDS.set(file, stamp, end);
  return { at, end };
});
// Every triage log in `dir`: [{ key, at, end }] (triageLog).
export function readTriageLogs(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return []; }
  return names.filter((n) => n.endsWith('.log')).flatMap((n) => {
    const log = triageLog(join(dir, n));
    return log ? [{ key: n.slice(0, -4), ...log }] : [];
  });
}

// A batch's queue as loadBatch and lightBatch read it, archive attached (queue-store.mjs attachArchive),
// parsed again only once it or its archive changes (batch-state.mjs readQueueSeen).
export const readBatchQueue = (queuePath) => readQueueSeen(queuePath, (p) => attachArchive(readJsonOrRefuse(p, 'restore it, or start a new batch there'), p, readArchiveSeen));

// The last pass's line in `stateDir` (pass-metrics.mjs latestLine).
export const passLineSeen = (stateDir) => parsedFile('pass line', PM.metricsPath(stateDir), () => PM.latestLine(stateDir));

// A JSON file's value, null where it is missing or unreadable (desk-q-model.mjs readJson).
export const readJsonSeen = (p) => parsedFile('json', p, () => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } });
