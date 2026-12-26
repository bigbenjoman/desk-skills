// The desk usage folder and the bench's files in it, each defined once, below desk-env.mjs's import
// cycle: desk-env.mjs, logins.mjs, the bench modules and the usage readers all read them, and the bench
// modules import desk-env.mjs, so desk-env.mjs's subscription command could not import them back
// without the import never settling. This module imports nothing of desk's. desk-env.mjs re-exports
// HOME and expandHome, and the modules that owned the rest re-export theirs.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { OPENCODE_GO } from './endpoint-subscriptions.mjs';

export const HOME = process.env.HOME || homedir();
export const expandHome = (p) => (typeof p === 'string' ? p.replace(/^~(?=\/|$)/, HOME) : p);

// Where desk-q's usage probe (usage-probe.mjs) keeps its output, and the bench its providers, results
// and ledger.
export const usageDir = () => expandHome(process.env.DESK_USAGE_DIR ?? join(HOME, '.desk-autopilot', 'usage'));
// The bench's providers file (bench-endpoint.mjs): each endpoint provider's base URL and key file.
export const providersPath = (dir = usageDir()) => join(dir, 'bench-providers.json');
// The bench results file: one line per report written, machine-wide, which the levers gate reads
// (bench-gate.mjs) to tell whether an endpoint model has passed the bench.
export const resultsPath = (dir = usageDir()) => join(dir, 'bench-results.jsonl');
// The quota calibration runner's weights file, which the local Trends page's usage-limit cards read.
export const weightsPath = (dir = usageDir()) => join(dir, 'quota-weights.json');
// The Models snapshots of one owner (models-store.mjs), a folder each so no owner's facts sit in another's.
export const modelsDir = (owner, dir = usageDir()) => join(dir, 'models', 'v1', owner);

// The bench's OpenCode Go key file (the providers file's opencode-go key_file, relative to that file),
// or null.
export function benchGoKeyFile(path = providersPath()) {
  try {
    const f = JSON.parse(readFileSync(path, 'utf8'))?.providers?.[OPENCODE_GO.kind]?.key_file;
    return typeof f === 'string' && f.trim() ? resolve(dirname(path), expandHome(f.trim())) : null;
  } catch { return null; }
}

// The results file's lines, oldest first; a line that does not parse is skipped.
export function readResults(path = resultsPath()) {
  let text = '';
  try { text = readFileSync(path, 'utf8'); } catch { return []; }
  const rows = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const r = JSON.parse(line); if (r && Array.isArray(r.arms)) rows.push(r); } catch { /* a torn line */ }
  }
  return rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
}

// The models any bench report in usage dir `dir` ran, lowercased: a model with a bench result,
// whether or not it passed. None before the first bench run.
export function benchedModels(dir = usageDir()) {
  return new Set(readResults(resultsPath(dir)).flatMap((r) => r.arms.map((a) => a?.model)).filter((m) => typeof m === 'string').map((m) => m.toLowerCase()));
}
