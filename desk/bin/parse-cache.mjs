// Parsed state files kept for the life of the process, so a build parses a file only when it changed.
// Each answer is checked against its files' inode, mtime (in nanoseconds) and size before every use: a
// file written in place, or replaced by an atomic rename (a new inode), is parsed again, and a missing
// file is a stamp of its own. Every FULL_PARSE_MS the whole cache is dropped, so the next build parses
// every file afresh and an answer that drifted from its file cannot stay wrong.
//
// An answer is shared by every caller that asks for it: read it, never change it.
import fs from 'node:fs';

export const FULL_PARSE_MS = 5 * 60 * 1000;
const kept = new Map();
let since = Date.now();

// The number of times the cache has been dropped whole, dropping it now when FULL_PARSE_MS has passed
// since the last time: a cache keyed on it (leases.mjs's log reader) starts again with it.
let round = 0;
export function cacheRound(now = Date.now()) {
  if (now - since >= FULL_PARSE_MS) { kept.clear(); since = now; round += 1; }
  return round;
}

// Drops the whole cache at the next read, as FULL_PARSE_MS passing does: after a change this process made
// itself, so the next build parses every file afresh whatever its stamp says.
export const forgetParsed = () => { since = -Infinity; };

// `path`'s identity as the cache compares it: its inode, mtime and size, or '-' where it cannot be
// stat'd (missing included).
export function fileStamp(path) {
  try {
    const s = fs.statSync(path, { bigint: true });
    return `${s.ino}:${s.mtimeNs}:${s.size}`;
  } catch { return '-'; }
}

// parse() for `paths` (one path or a list whose files it reads), kept under `name` and the paths until
// any of their stamps changes; parse is given those stamps, joined by `|`. A parse that throws is not kept,
// and throws to the caller.
export function parsedFile(name, paths, parse) {
  cacheRound();
  const list = Array.isArray(paths) ? paths : [paths];
  const key = JSON.stringify([name, list]);
  const stamp = list.map(fileStamp).join('|');
  const had = kept.get(key);
  if (had && had.stamp === stamp) return had.value;
  const value = parse(stamp);
  kept.set(key, { stamp, value });
  return value;
}
