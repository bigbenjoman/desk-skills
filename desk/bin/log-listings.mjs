// Log listings kept between builds. A directory's stamp detects new and removed names; it cannot
// detect an append, so recent logs are stat'd once each build too. The parse cache's periodic reset
// starts a full scan again, including logs that had fallen outside the recent window.
import { remember } from './build-memo.mjs';
import { cacheRound, fileStamp } from './parse-cache.mjs';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const folders = new Map();
let round = -1;
const LOG_RECENT_MS = 6 * 60 * 60 * 1000;

// Files with their stats, retaining old files' last stats for callers that need a fallback reading.
// `recursive` walks subdirectories by their own stamps, rather than relisting the whole tree.
// Null means the folder cannot be read. Callers must not change the returned records.
export function logListing(root, { now = Date.now(), recent = LOG_RECENT_MS, recursive = false } = {}) {
  const next = cacheRound();
  if (round !== next) { folders.clear(); round = next; }
  return remember(['log listing', root, recent, recursive], () => {
    const stamp = fileStamp(root);
    if (stamp === '-') { folders.delete(root); return null; }
    const had = folders.get(root);
    let entries = had?.entries;
    if (!had || had.stamp !== stamp) {
      try { entries = readdirSync(root, { withFileTypes: true }); } catch { folders.delete(root); return null; }
    }
    const files = new Map(), logs = [];
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) {
        if (recursive) logs.push(...logListing(path, { now, recent, recursive }) ?? []);
        continue;
      }
      let st = had?.files.get(entry.name);
      if (!st || had.now - st.mtimeMs <= recent || recent > had.recent) {
        st = remember(['log stat', path], () => { try { return statSync(path); } catch { return null; } });
      }
      if (st) { files.set(entry.name, st); if (st.isFile()) logs.push({ path, st }); }
    }
    folders.set(root, { stamp, entries, files, recent, now });
    return logs;
  });
}
