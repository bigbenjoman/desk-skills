// What was last read from worker logs, kept under each log's size and mtime, so a later run reads a log
// again only once it changes: the pass's ledger readers (usage-ledger.mjs recordSessions, ask-ledger.mjs
// measure, one section each of the batch's log-fingerprints.json) and the levers build (levers-view.mjs).
// A store is one JSON file written whole through a rename: { v, <section>: { <id>: { sig, ...read } } }.
// A store that cannot be read is empty, so every log is read as though none had been, and nothing is lost.
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { writeJsonAtomic, writeTextAtomic } from './dir-lock.mjs';

const V = 1;
export const fingerprintPath = (stateDir) => join(stateDir, 'log-fingerprints.json');

// A log's fingerprint, its size and mtime, or null where it cannot be read.
export function fingerprintOf(file) {
  try { const s = statSync(file); return `${s.size}:${s.mtimeMs}`; } catch { return null; }
}

// The fingerprint of a set of logs: each one's name and fingerprint, in name order.
export const logsPrint = (files) => JSON.stringify(files.map((f) => [basename(f), fingerprintOf(f)]).sort((a, b) => a[0].localeCompare(b[0])));

// The fingerprint of a view's inputs: each file's path and fingerprint, and `extra`, what else it is built
// from, hashed (levers-refresh.mjs, unblock-view.mjs).
export const inputsPrint = (files, extra = []) => createHash('sha256').update([...extra, ...files.map((f) => `${f}\t${fingerprintOf(f) ?? '-'}`)].join('\n')).digest('hex').slice(0, 16); // cut-ok: a hash

function readStore(path) {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    return s && typeof s === 'object' && s.v === V ? s : { v: V };
  } catch { return { v: V }; }
}

// Store `path`'s `section`: `get(id, sig, valid)` gives what was read under `sig` (and passing `valid`,
// given its entry) and keeps it, else null; `put(id, sig, read)` keeps a new read; `save()` writes back
// only what was kept, the other sections as they are. With `saveEveryMs`, a long run saves what it has
// read as it goes, so a run cut short keeps it. A store that cannot be written is read again next time.
export function logMemo(path, section, { saveEveryMs = Infinity } = {}) {
  const s = readStore(path)[section];
  const was = s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  const now = {};
  let saved = Date.now();
  const write = (entries) => {
    try {
      const store = readStore(path);
      if (JSON.stringify(store[section]) !== JSON.stringify(entries)) writeJsonAtomic(path, { ...store, v: V, [section]: entries });
    } catch { /* read again next time */ }
    saved = Date.now();
  };
  return {
    get(id, sig, valid = () => true) {
      const m = was[id];
      if (m?.sig !== sig || !valid(m)) return null;
      now[id] = m;
      const { sig: _sig, ...read } = m;
      return read;
    },
    put(id, sig, read) {
      now[id] = { sig, ...read };
      if (Date.now() - saved > saveEveryMs) write({ ...was, ...now });
      return read;
    },
    save: () => write(now),
  };
}

// logMemo's `get`, `put` and `save` over a file of its own, one read a line ({ id, sig, read }), each added
// as it is made: a run stopped at any point loses none but the one it was making. A later line of an id
// stands for it, a line cut short is no read, and `save()` leaves only what this run read or used.
export function journalMemo(path) {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { /* none kept */ }
  const was = new Map();
  for (const line of text.split('\n')) {
    try { const { id, sig, read } = JSON.parse(line); if (id && read) was.set(id, { sig, read }); } catch { /* blank or cut short */ }
  }
  let cut = text !== '' && !text.endsWith('\n');
  const now = new Map();
  const lineOf = (id, m) => `${JSON.stringify({ id, ...m })}\n`;
  return {
    get(id, sig) {
      const m = was.get(id);
      if (m?.sig !== sig) return null;
      now.set(id, m);
      return m.read;
    },
    put(id, sig, read) {
      now.set(id, { sig, read });
      try {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${cut ? '\n' : ''}${lineOf(id, { sig, read })}`);
        cut = false;
      } catch { /* read again next time */ }
      return read;
    },
    save() {
      if (!was.size && !now.size) return;
      try { writeTextAtomic(path, [...now].map(([id, m]) => lineOf(id, m)).join('')); } catch { /* the lines added stand */ }
    },
  };
}
