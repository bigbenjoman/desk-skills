// How a headless session's cost is recorded, shared by the decider (decider.mjs) and the Sentry
// investigator's settle step (sentry-watch.mjs): a JSON line per row in its log, and the cost as the
// report and batch notes give it.
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// The cost as the report gives it: unknown when the session left no result, never zero.
export const costText = (cost) => (cost == null ? 'cost unknown' : `$${cost.toFixed(2)}`);

// Appends each row to the JSON-lines log at `path`.
export function appendRows(path, rows) {
  if (!rows.length) return;
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}
