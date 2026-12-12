// What a session has cost so far, for the meter lever's line (hooks/desk-worker-hints.py): its own
// transcript's requests and its subagents', each counted once, at API list prices (cache-report.mjs
// requestUsd). A cost with any part missing is no cost: a line or a file that cannot be read, a request
// on a model with no price or a transcript with no request prints nothing and exits 1, never a zero.
//
//   node meter-cost.mjs <transcript.jsonl>     -> the dollars, e.g. 1.234567
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestOf, requestUsd, transcripts } from './cache-report.mjs';

// -> dollars, or null where any of it cannot be read or priced
export function sessionCost(file) {
  const subagents = join(file.replace(/\.jsonl$/, ''), 'subagents');
  const requests = new Map();
  try {
    for (const f of [file, ...(existsSync(subagents) ? transcripts(subagents) : [])]) {
      for (const l of readFileSync(f, 'utf8').split('\n')) {
        if (!l.trim()) continue;
        const r = requestOf(JSON.parse(l));
        if (!r) continue;
        if (!r.id) return null;
        // Each content block's line repeats the request with the output so far, so the largest is its output.
        const had = requests.get(r.id);
        if (had) had.output = Math.max(had.output, r.output);
        else requests.set(r.id, r);
      }
    }
  } catch { return null; }
  const costs = [...requests.values()].map(requestUsd);
  return costs.length && costs.every(Boolean) ? costs.reduce((n, c) => n + c.total, 0) : null;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const cost = process.argv[2] ? sessionCost(process.argv[2]) : null;
  if (cost == null) process.exitCode = 1;
  else console.log(cost.toFixed(6));
}
