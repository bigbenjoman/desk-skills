// What a session has cost so far, for the meter lever's line (hooks/desk-worker-hints.py): its own
// transcript's requests and its subagents', each counted once, at API list prices (cache-report.mjs
// sumRequests). A cost with any part missing is no cost: a line, a file or a folder that cannot be read,
// a request with no id or on a model with no price, or a transcript with no request prints nothing and
// exits 1, never a zero.
//
//   node meter-cost.mjs <transcript.jsonl>     -> the dollars, e.g. 1.234567
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { requestOf, sumRequests, transcripts } from './cache-report.mjs';

// A session with no subagent yet has no folder for them; any other failure to list it is thrown.
function subagentFiles(dir) {
  try { return transcripts(dir, { strict: true }); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

// -> dollars, or null where any of it cannot be read or priced
function sessionCost(file) {
  try {
    const files = [file, ...subagentFiles(join(file.replace(/\.jsonl$/, ''), 'subagents'))];
    const lines = files.flatMap((f) => readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)));
    const requests = lines.map(requestOf).filter(Boolean);
    return requests.length && requests.every((r) => r.id) ? sumRequests(lines).usd : null;
  } catch { return null; }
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
