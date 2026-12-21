// Log listings kept for the life of the process. A directory's stamp detects new and removed names; it
// cannot detect an append, so recent logs are stat'd once each build too. Logs already outside the
// recent window are not stat'd again while the folder's stamp holds: the memo does not follow the parse
// cache's periodic reset, so an unchanged folder is never listed again and its old files never checked
// again. When the stamp moves, every name is stat'd again, as a name can be reused by a new file (a
// round log rotated aside and its worker's fresh log written under the old name). Skipping old files is
// a build's saving only: a read outside a build stats every name, so a direct reading (a pass, a CLI)
// sees a write to a log that had aged out of the window, as it always did. Inside builds such a write
// is seen once the folder's stamp moves, a read outside a build refreshes it, or a new process starts.
import { inBuild, remember } from './build-memo.mjs';
import { fileStamp } from './parse-cache.mjs';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const folders = new Map();
const LOG_RECENT_MS = 6 * 60 * 60 * 1000;

// Files with their stats, retaining old files' last stats for callers that need a fallback reading.
// `recursive` walks subdirectories by their own stamps, rather than relisting the whole tree.
// Null means the folder cannot be read. Callers must not change the returned records.
export function logListing(root, { now = Date.now(), recent = LOG_RECENT_MS, recursive = false } = {}) {
  return remember(['log listing', root, recent, recursive], () => {
    const stamp = fileStamp(root);
    if (stamp === '-') { folders.delete(root); return null; }
    const had = folders.get(root);
    let entries = had?.entries;
    const moved = !had || had.stamp !== stamp;
    if (moved) {
      try { entries = readdirSync(root, { withFileTypes: true }); } catch { folders.delete(root); return null; }
    }
    const files = new Map(), logs = [], every = moved || !inBuild();
    for (const entry of entries) {
      const path = join(root, entry.name);
      if (entry.isDirectory()) {
        if (recursive) logs.push(...logListing(path, { now, recent, recursive }) ?? []);
        continue;
      }
      let st = had?.files.get(entry.name);
      if (every || !st || had.now - st.mtimeMs <= recent || recent > had.recent) {
        st = remember(['log stat', path], () => { try { return statSync(path); } catch { return null; } });
      }
      if (st) { files.set(entry.name, st); if (st.isFile()) logs.push({ path, st }); }
    }
    folders.set(root, { stamp, entries, files, recent, now });
    return logs;
  });
}
