#!/usr/bin/env node
// A config §3 row workers keep being refused, as one question rather than one park per ticket.
//
// A park's refused-command signature is the §3 row its refused step maps to: one answer to that row
// clears every step it gates. needs-you groups every park of a repo on the same row into one item,
// `gap:<row>`, naming the tickets and the exact row it proposes. Its approve queues that row here,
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
import { PERMISSION_KEYS, batchPaths, templateRowLine } from './desk-env.mjs';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';

export const GAP = 'gap:';
// §3 rows no answer changes: never configurable, so a park naming one is never a gap to close.
const FIXED_ROWS = new Set(['slack-send', 'merge-bypass', 'others-prs', 'product-calls', 'legal-content']);
export const ROW_KEYS = Object.keys(PERMISSION_KEYS).filter((k) => !FIXED_ROWS.has(k));
export const namesRow = (text, key) => new RegExp(`(^|[^a-z0-9-])${key}([^a-z0-9-]|$)`).test(text);
// Words saying the worker could not take the step, rather than mentioning the row in passing.
const DENIED = /\bCONFIG_DENIED\b|\bawaiting approval\b|\b(?:refus\w*|denied|den(?:y|ies)|not (?:allowed|granted|permitted)|does(?:n't| not) grant)\b|\b(?:isn't|is not) (?:set to )?`?yes\b|\bis (?:set to )?`(?:no|ask)`|\((?:no|ask)\)/i;

// The §3 row a park was refused on, one `setting(row)` does not read as `yes`, or null. A step no §3 row
// unlocks (aws, curl, `gh api`, …) has none, and nor does a force-push: its answer grants that one push.
export function gapRow(question, setting) {
  const q = String(question ?? '');
  if (!DENIED.test(q) || refusedStep(q)) return null;
  return ROW_KEYS.find((k) => namesRow(q, k) && setting(k) !== 'yes') ?? null;
}

// The row as the config would hold it once granted: the template's line for it with `yes` in its
// setting column, or a bare line where the template cannot be read.
export function proposedRow(row) {
  let line = null;
  try { line = templateRowLine({ section: '3', row, value: 'yes' }); } catch { /* no template */ }
  return line ?? `| \`${row}\` | \`yes\` |`;
}

// The rows approved for the next interactive /desk-setup, in the repo's desk state folder.
export const queuedPath = (slug) => join(batchPaths(slug).state, 'config-rows.json');
export function queuedRows(slug) {
  const f = queuedPath(slug);
  if (!existsSync(f)) return [];
  const rows = JSON.parse(readFileSync(f, 'utf8'))?.rows;
  return Array.isArray(rows) ? rows : [];
}
const edit = (slug, fn) => withDirLock(`${queuedPath(slug)}.lock`, () => {
  const rows = fn(queuedRows(slug));
  writeJsonAtomic(queuedPath(slug), { rows });
  return rows;
});
// Queues `row` at `yes` for /desk-setup, naming the tickets parked on it; one already queued is
// replaced, so approving twice queues it once.
export const queueRow = (slug, { row, line, tickets, at }) =>
  edit(slug, (rows) => [...rows.filter((r) => r.row !== row), { row, value: 'yes', line, tickets, at }]);
export const clearRow = (slug, row) => edit(slug, (rows) => rows.filter((r) => r.row !== row));

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
const usage = () => { console.error('usage: config-gaps.mjs queued <slug> | clear <slug> <row>'); process.exit(2); };
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = {
  queued(slug) { if (!slug) usage(); console.log(JSON.stringify(queuedRows(slug), null, 2)); },
  clear(slug, row) { if (!slug || !row) usage(); clearRow(slug, row); console.log(`${row}: cleared from ${queuedPath(slug)}`); },
};
if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  (Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(...args);
}
