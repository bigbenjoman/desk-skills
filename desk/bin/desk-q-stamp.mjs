// desk-q's state stamp for one batch's state folder (desk-q-model.mjs stampWalk): only what the screen reads.
// A pass writes its state folder every few seconds (health, lock holds, key scans, gates, exits), and
// each write replaces a file, which moves the folder's own time. Stamped whole, the folder made nearly
// every tick of an open screen reread the queues while a pass ran, though the screen shows none of it.
// So, while desk-q holds reads (build-memo.mjs), the folder is stamped as the names in it (a file added
// or removed) and, for each entry a build has read (a file, or the folder holding one), its time and
// size. A file only a pass reads changes no stamp; REREAD_MS still rereads everything on the clock.
// With nothing held (a test, or desk-ui's worker), heldPaths is null and the folder is stamped whole.
import { heldPaths } from './build-memo.mjs';
import { quietStateName } from './desk-env.mjs';
import {
  join,
  sep,
} from 'node:path';

// Files desk writes many times a second that no view reads: a lock (file or folder, and anything in
// it), a write's temporary copy, a command's captured stderr, and the merge driver's said.<pid> notes.
// The merge driver's own locks are the exception: whether a driver holds one decides a held ticket's
// state and the Health row (desk-env.mjs mergeDriverHolder, installed.mjs lockVersion). desk-ui's
// change stream (desk-ui-events.mjs) leaves them out of what it watches, and the stamp out of a folder's names.
const DRIVER_LOCKS = new Set(['merge-driver.lock.d', 'repo.lock.d']);
export const scratch = (n) => (/\.lock(\.d)?$/.test(n) && !DRIVER_LOCKS.has(n)) || /\.part$/.test(n) || /\.tmp(\.|$)/.test(n) || /\.err$/.test(n) || /^said\.\d+$/.test(n);

// For each state folder stamped, the names of its entries a build's reads are or lie under: no more than
// the folder holds. Kept for good, as staleReads empties build-memo's index at every reread: an entry
// read once is watched from then on. Each stamp adds what the builds since the last one read.
const entries = new Map();
// The entries of `state` read by a build so far, or null with no reads held.
export function readEntries(state) {
  const paths = heldPaths();
  if (paths == null) return null;
  if (!entries.has(state)) entries.set(state, new Set());
  const names = entries.get(state), under = state + sep;
  for (const p of paths) {
    if (!p.startsWith(under)) continue;
    const end = p.indexOf(sep, under.length);
    names.add(p.slice(under.length, end < 0 ? undefined : end));
  }
  return names;
}

// The walk for `state` in stampWalk's form, yielding each ['stat' | 'readdir', path]; `whole` is its
// stampOf(path, depth, out), which stamps a path's time and size and, to `depth`, what is in it.
export function* stateFolderStamp(state, out, whole) {
  const watch = readEntries(state);
  if (watch == null) { yield* whole(state, 1, out); return; }
  const names = yield ['readdir', state];
  if (names instanceof Error) { out.push(`${state} -`); return; }
  out.push(`${state} [${names.filter((n) => !quietStateName(n) && !scratch(n)).sort().join('/')}]`);
  for (const n of [...watch].sort()) if (!quietStateName(n)) yield* whole(join(state, n), 0, out);
}
