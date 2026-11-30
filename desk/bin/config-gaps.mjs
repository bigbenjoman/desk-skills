#!/usr/bin/env node
// A config §3 row workers keep being refused, as one question rather than one park per ticket.
//
// A park's refused-command signature is the step its worker was refused and the §3 row that step maps
// to: { step, row }. needs-you groups every park of a repo with the same signature into one item,
// `gap:<signature>`, naming the tickets and the exact row it proposes. Its approve queues that row here,
// for the next interactive /desk-setup to write; nothing here or in a pass writes the config. Its done
// arms each ticket's park to clear once the row reads `yes` (clears-when `row <key> yes`), which the next
// pass reads from the config again and requeues on.
//
//   node config-gaps.mjs queued <slug>        the rows approved for /desk-setup, as JSON
//   node config-gaps.mjs clear <slug> <row>   drop one once /desk-setup has written it
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { refusedStep } from './batch-state.mjs';
import { HOME, PERMISSION_KEYS, templatePath } from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

export const GAP = 'gap:';
// §3 rows no answer changes: never configurable, so a park naming one is never a gap to close.
const FIXED_ROWS = new Set(['slack-send', 'merge-bypass', 'others-prs', 'product-calls', 'legal-content']);
export const ROW_KEYS = Object.keys(PERMISSION_KEYS).filter((k) => !FIXED_ROWS.has(k));
export const namesRow = (text, key) => new RegExp(`(^|[^a-z0-9-])${key}([^a-z0-9-]|$)`).test(text);
// Words saying the worker could not take the step, rather than mentioning the row in passing.
const DENIED = /\bCONFIG_DENIED\b|\bawaiting approval\b|\b(?:refus\w*|denied|den(?:y|ies)|not (?:allowed|granted|permitted)|does(?:n't| not) grant)\b|\b(?:isn't|is not) (?:set to )?`?yes\b|\bis (?:set to )?`(?:no|ask)`|\((?:no|ask)\)/i;

// The signature of a park on a §3 row `setting(row)` does not read as `yes`, or null. A step no §3 row
// unlocks (aws, curl, `gh api`, …) has none, and nor does a force-push: its answer grants that one push.
export function gapSignature(question, setting) {
  const q = String(question ?? '');
  if (!DENIED.test(q) || refusedStep(q)) return null;
  const row = ROW_KEYS.find((k) => namesRow(q, k) && setting(k) !== 'yes');
  return row ? { step: row, row } : null;
}
export const gapKey = (sig) => `${GAP}${sig.step === sig.row ? sig.row : `${sig.step}@${sig.row}`}`;

// The row as the config would hold it once granted: the template's line for it with `yes` in its
// setting column, or a bare line where the template cannot be read.
export function proposedRow(row, template = templatePath()) {
  let line = null;
  try { line = readFileSync(template, 'utf8').split('\n').find((l) => l.startsWith(`| \`${row}\` |`)) ?? null; } catch { /* no template */ }
  const cells = line ? line.slice(1, -1).split(' | ').map((c) => c.trim()) : null;
  return cells?.length >= 4 ? `| ${[...cells.slice(0, -1), '`yes`'].join(' | ')} |` : `| \`${row}\` | \`yes\` |`;
}

// The rows approved for the next interactive /desk-setup, in the repo's desk state folder.
export const queuedPath = (slug, home = HOME) => join(home, '.desk-autopilot', slug, 'config-rows.json');
export function queuedRows(slug, home = HOME) {
  const f = queuedPath(slug, home);
  if (!existsSync(f)) return [];
  const rows = JSON.parse(readFileSync(f, 'utf8'))?.rows;
  return Array.isArray(rows) ? rows : [];
}
const edit = (slug, home, fn) => withDirLock(`${queuedPath(slug, home)}.lock`, () => {
  const rows = fn(queuedRows(slug, home));
  writeJsonAtomic(queuedPath(slug, home), { rows });
  return rows;
});
// Queues `row` at `yes` for /desk-setup, naming the tickets parked on it; one already queued is
// replaced, so approving twice queues it once.
export const queueRow = (slug, { row, line, tickets, at }, home = HOME) =>
  edit(slug, home, (rows) => [...rows.filter((r) => r.row !== row), { row, value: 'yes', line, tickets, at }]);
export const clearRow = (slug, row, home = HOME) => edit(slug, home, (rows) => rows.filter((r) => r.row !== row));

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const [cmd, slug, row] = process.argv.slice(2);
  if (cmd === 'queued' && slug) console.log(JSON.stringify(queuedRows(slug), null, 2));
  else if (cmd === 'clear' && slug && row) { clearRow(slug, row); console.log(`${row}: cleared from ${queuedPath(slug)}`); }
  else { console.error('usage: config-gaps.mjs queued <slug> | clear <slug> <row>'); process.exit(2); }
}
