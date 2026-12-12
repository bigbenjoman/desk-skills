// What a process can do, as the same user, to keep a path from being written or removed: take the write
// bit off a directory, or (on darwin) set a user flag (uchg, uappnd) on it or a file. Each is undone here
// before a write is tried again; a system flag (schg) needs root, which nothing desk runs has.
import { execFileSync } from 'node:child_process';
import { chmodSync, lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// Clears `p`'s user flags (darwin; elsewhere there are none to clear), not following a link.
export function unflag(p) {
  if (process.platform !== 'darwin') return;
  try { execFileSync('chflags', ['-h', 'nouchg,nouappnd', p], { stdio: 'ignore' }); } catch { /* not there, or not ours */ }
}
// Gives directory `d` its owner's write and search bits back and clears its user flags.
//   -> its mode before, for putMode, or null where it was not a directory or needed nothing
export function openDir(d) {
  unflag(d);
  try {
    const s = lstatSync(d);
    if (!s.isDirectory() || (s.mode & 0o300) === 0o300) return null;
    chmodSync(d, (s.mode & 0o7777) | 0o300);
    return { d, mode: s.mode & 0o7777 };
  } catch { return null; }
}
export const putMode = (was) => { if (was) try { chmodSync(was.d, was.mode); } catch { /* gone */ } };
// `p` and everything under it, without following a link, made removable: each directory writable, every
// user flag cleared. What it could not open, the caller's retry reads as still there.
export function openTree(p) {
  let s;
  try { s = lstatSync(p); } catch { return; }
  unflag(p);
  if (!s.isDirectory()) return;
  openDir(p);
  let names = [];
  try { names = readdirSync(p); } catch { return; }
  for (const n of names) openTree(join(p, n));
}
