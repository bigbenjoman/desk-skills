// Log listings kept for the life of the process. A directory's stamp detects new and removed names; it
// cannot detect an append, so recent logs are stat'd once each build too. Logs already outside the
// recent window are not stat'd again while the folder's stamp holds: the memo does not follow the parse
// cache's periodic reset, so an unchanged folder is never listed again and its old files never checked
// again. When the stamp moves, every name is stat'd again, as a name can be reused by a new file (a
// round log rotated aside and its worker's fresh log written under the old name). Skipping old files is
// a build's saving only: a read outside a build stats every name, so a direct reading (a pass, a CLI)
// sees a write to a log that had aged out of the window, as it always did. Inside builds such a write
// is seen once the folder's stamp moves, a read outside a build refreshes it, or a new process starts.
//
// A folder whose files have all aged out of the window (a Codex login's sessions keep one for every day
// it ran) is kept on disk too (seen-disk.mjs), so a new process does not stat tens of thousands of old
// logs to read a few new ones. It trusts that listing for RECHECK_MS after its files were last stat'd,
// then stats every one again, in a process that has held it since as in a new one, so a write made to an
// old log before the process started is seen within that time.
import { inBuild, remember } from './build-memo.mjs';
import { fileStamp } from './parse-cache.mjs';
import { diskStore, settled } from './seen-disk.mjs';
import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

const folders = new Map();
const LOG_RECENT_MS = 6 * 60 * 60 * 1000;
export const RECHECK_MS = 10 * 60 * 1000;
const OLD = diskStore('old-log-folders', { max: 2000, urls: [new URL(import.meta.url)] });

// Whether a listing kept on disk at `at` is past its RECHECK_MS, so its files are stat'd again.
const due = (at, now) => !(now - at >= 0 && now - at < RECHECK_MS);
// The listing of folder `root` at `stamp` as another process kept it, in `folders`' shape, or undefined.
// A kept file is [name, mtimeMs, size, ino, whether it is a plain file].
function keptFolder(root, stamp, recent, now) {
  const k = OLD.get(root, stamp);
  if (!k || k.recent < recent || due(k.at, now)) return undefined;
  const files = new Map(k.files.map(([name, mtimeMs, size, ino, plain]) => [name, { mtimeMs, size, ino, isFile: () => plain }]));
  return folderOf({ stamp, entries: k.files.map(([name]) => ({ name, isDirectory: () => false })), files, recent, now: k.at, keptAt: k.at }, root);
}
// Keeps the listing just stat'd where nothing in the folder is recent, or could have changed since.
function keepFolder(root, { stamp, entries, files, recent, now, quiet }) {
  if (!quiet || files.size !== entries.length || !settled(Number(stamp.split(':')[1]) / 1e6, now)) return;
  OLD.set(root, stamp, { at: now, recent, files: [...files].map(([name, st]) => [name, st.mtimeMs, st.size, st.ino, st.isFile()]) });
}
// A folder's record with its `logs`, and whether it is `quiet`: no folder in it and no file that was recent
// at `now`, so while its stamp holds a build has nothing in it to stat and answers with `logs` as they are.
function folderOf(f, root) {
  const under = join(root, '/');
  const logs = [...f.files].flatMap(([name, st]) => (st.isFile() ? [{ path: under + name, st }] : []));
  const quiet = [...f.files.values()].every((st) => f.now - st.mtimeMs > f.recent) && !f.entries.some((e) => e.isDirectory());
  return { ...f, logs, quiet };
}

// Files with their stats, retaining old files' last stats for callers that need a fallback reading.
// `recursive` walks subdirectories by their own stamps, rather than relisting the whole tree.
// Null means the folder cannot be read. Callers must not change the returned records.
export function logListing(root, { now = Date.now(), recent = LOG_RECENT_MS, recursive = false } = {}) {
  return remember(['log listing', root, recent, recursive], () => {
    const stamp = fileStamp(root);
    if (stamp === '-') { folders.delete(root); return null; }
    const had = folders.get(root) ?? (inBuild() ? keptFolder(root, stamp, recent, now) : undefined);
    let entries = had?.entries;
    const moved = !had || had.stamp !== stamp, recheck = moved || (had.keptAt != null && due(had.keptAt, now));
    if (!recheck && had.quiet && inBuild() && recent <= had.recent) { folders.set(root, had); return had.logs.slice(); }
    if (moved) {
      try { entries = readdirSync(root, { withFileTypes: true }); } catch { folders.delete(root); return null; }
    }
    const files = new Map(), nested = new Map(), every = recheck || !inBuild();
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (recursive) nested.set(entry.name, logListing(join(root, entry.name), { now, recent, recursive }) ?? []);
        continue;
      }
      let st = had?.files.get(entry.name);
      if (every || !st || had.now - st.mtimeMs <= recent || recent > had.recent) {
        const path = join(root, entry.name);
        st = remember(['log stat', path], () => { try { return statSync(path); } catch { return null; } });
      }
      if (st) files.set(entry.name, st);
    }
    const listed = folderOf({ stamp, entries, files, recent, now }, root);
    folders.set(root, listed);
    if (recheck) keepFolder(root, listed);
    if (!nested.size) return listed.logs.slice();
    // In the folder's own order, folders and files alike.
    const at = new Map(listed.logs.map((l) => [basename(l.path), [l]]));
    return entries.flatMap((e) => (e.isDirectory() ? nested : at).get(e.name) ?? []);
  });
}
