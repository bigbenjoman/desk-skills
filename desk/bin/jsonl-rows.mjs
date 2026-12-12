// A jsonl log read leniently: each line that parses to an object, skipping torn or blank lines, and none
// where the file cannot be read. No imports beyond node, so any module can read a log through it.
import { readFileSync } from 'node:fs';

export function jsonlRows(path) {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => { if (!l) return []; try { const v = JSON.parse(l); return v && typeof v === 'object' ? [v] : []; } catch { return []; } });
}
