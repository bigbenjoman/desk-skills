// What the pass last read from a batch's finished worker logs, by each log's size and mtime, so a later
// pass skips a log that has not changed since (usage-ledger.mjs recordSessions, ask-ledger.mjs measure).
// One JSON file in the batch state folder, written whole through a rename: { v, <section>: { <id>: entry } },
// a section per reader, each entry what that reader needs to stand on the log without reading it again.
// A store that cannot be read is empty, so every log is read as though none had been, and nothing is lost.
import { readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { writeJsonAtomic } from './dir-lock.mjs';

const V = 1;
export const fingerprintPath = (stateDir) => join(stateDir, 'log-fingerprints.json');

// A log's fingerprint, its size and mtime, or null where it cannot be read.
export function fingerprintOf(file) {
  try { const s = statSync(file); return `${s.size}:${s.mtimeMs}`; } catch { return null; }
}

// The fingerprint of a set of logs: each one's name and fingerprint, in name order.
export const logsPrint = (files) => JSON.stringify(files.map((f) => [basename(f), fingerprintOf(f)]).sort((a, b) => a[0].localeCompare(b[0])));

function readStore(path) {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    return s && typeof s === 'object' && s.v === V ? s : { v: V };
  } catch { return { v: V }; }
}

// The entries of store `path`'s `section`, {} where it cannot be read.
export function readSection(path, section) {
  const s = readStore(path)[section];
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

// Replaces store `path`'s `section` with `entries`, the other sections as they are. -> whether it was
// written; a store that cannot be written only means the next pass reads the logs again.
export function writeSection(path, section, entries) {
  try {
    const store = readStore(path);
    if (JSON.stringify(store[section]) !== JSON.stringify(entries)) writeJsonAtomic(path, { ...store, v: V, [section]: entries });
    return true;
  } catch { return false; }
}
