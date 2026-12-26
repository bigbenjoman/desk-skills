#!/usr/bin/env node
// Read-only `gh api`, for workers, whose settings deny `gh api` in every form because a GET cannot be
// told from a write by prefix. This parses the arguments instead and runs `gh api` only when they
// cannot write:
//
//   desk-gh read <endpoint> [flags]            a REST GET; fields only with `-X GET` (else gh POSTs)
//   desk-gh read graphql -f query='<query>'    a GraphQL query; one naming mutation or subscription is refused
//   desk-gh calls [--hour YYYY-MM-DDTHH] [--hours N] [--top N]
//                                              the GitHub call log's top callers, REST and GraphQL, for N
//                                              clock hours (local time) from that one, or the last N × 60
//                                              minutes (N is 1 unless given); GraphQL points by hour, token
//                                              type and caller (gh-calls.mjs); and each rate-limit refusal
//                                              budget.log probed in that time (gh-budget.mjs)
//
// Refused with exit 1: any method but GET, a query holding the word mutation or subscription, `--input`, a field read from a
// file (`-F k=@path`), a method-override header, and any flag not listed in FLAGS. Usage is exit 2;
// otherwise gh's own exit status.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { logDir, readCalls, refusal, reportLines, windowOf } from './gh-calls.mjs';
import { refusalLines, refusalsIn } from './gh-budget.mjs';
import { mirrorRoot } from './mirror/store.mjs';

// Whether `gh api <args>` only reads lives in gh-calls.mjs, where the gh wrapper's budget hold uses it too.
export { refusal, writeKeyword } from './gh-calls.mjs';

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
})();
const CALLS_USAGE = 'usage: desk-gh calls [--hour YYYY-MM-DDTHH] [--hours N] [--top N]';
// `desk-gh calls`: -> the exit code.
function calls(args) {
  let hour = null, hours = 1, top = 10;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--hour' && args[i + 1]) hour = args[++i];
    else if (args[i] === '--hours' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) hours = Number(args[++i]);
    else if (args[i] === '--top' && /^[1-9]\d*$/.test(args[i + 1] ?? '')) top = Number(args[++i]);
    else { console.error(CALLS_USAGE); return 2; }
  }
  let win;
  try { win = windowOf(hour, new Date(), hours); } catch (e) { console.error(`desk-gh: ${e.message}`); return 2; }
  const dir = logDir();
  const lines = reportLines(readCalls(dir, win.from, win.to), { ...win, top, dir });
  console.log([...lines, ...refusalLines(refusalsIn(mirrorRoot(), win.from, win.to))].join('\n'));
  return 0;
}

function usage() {
  console.error(`usage: desk-gh read <endpoint> [gh api flags]   (read-only gh api: GET, or a graphql query)\n       ${CALLS_USAGE.slice(7)}   (the GitHub call log's top callers)`);
  return 2;
}
// `desk-gh read`: -> the exit code.
function read(args) {
  if (!args.length) return usage();
  const why = refusal(args);
  if (why) {
    console.error(`desk-gh: refused, not read-only: ${why}`);
    return 1;
  }
  const r = spawnSync('gh', ['api', ...args], { stdio: 'inherit' });
  if (r.error) { console.error(`desk-gh: ${r.error.message}`); return 1; }
  return r.status ?? 1;
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { read, calls };

if (isMain) {
  const [cmd, ...args] = process.argv.slice(2);
  process.exit((Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : usage)(args));
}
