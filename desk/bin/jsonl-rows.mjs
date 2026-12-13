// A jsonl log read leniently: each line that parses to an object, in order, skipping torn or blank lines.
// No imports beyond node, so any module can read a log through it.
import { readFileSync } from 'node:fs';

// The objects in a log's text.
export const jsonEvents = (text) => String(text).split('\n').flatMap((l) => { if (!l.trim()) return []; try { const v = JSON.parse(l); return v && typeof v === 'object' ? [v] : []; } catch { return []; } });

// The objects in a log's file, none where it cannot be read.
export function jsonlRows(path) {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  return jsonEvents(text);
}
