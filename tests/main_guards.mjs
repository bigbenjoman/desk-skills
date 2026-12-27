// A desk/bin script that reads the path it was started by to decide whether it was run: the static stage's
// `mains` check (tests/static_checks.mjs). ~/.claude/desk/bin links to the current release, which an install
// can move while the script loads; that path and the script's own then name different releases, and the
// script takes itself for an import and does nothing. desk/bin/is-main.mjs decides it for every script.
//
// Any line of a .mjs file under desk/bin that holds the started path (`process.argv[1]`), or takes it or the
// whole of `process.argv` under another name, is one, unless it is the shared call: a comparison can sit on
// another line. A line that uses the path for something else (a message, a log's name) says so with
// `main-ok: <reason>`.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const HELPER = 'desk/bin/is-main.mjs';
const SHARED = /\bisMain\(import\.meta\.url, process\.argv\[1\]\)/g;
const HOLDS = [
  /\bprocess\.argv(?:\[1\]|\.at\(1\))/,
  /\[\s*\w*\s*,\s*\w[^\]]*\]\s*=\s*process\.argv\s*(?:[;,]|$)/, // const [, started] = process.argv
  /\[\s*\w[^\]]*\]\s*=\s*process\.argv\.slice\(1\)/, // const [started] = process.argv.slice(1)
  /\b(?:const|let|var)\s+\w+\s*=\s*process\.argv\s*(?:[;,]|$)/, // const args = process.argv
  /\{[^}]*\bargv\b[^}]*\}\s*=\s*process\b(?!\.)/, // const { argv } = process
  /\bimport\b.*\bargv\b.*\bfrom\s*['"](?:node:)?process['"]/,
];
const REASON = /main-ok:\s*\S/;

const reads = (line) => {
  if (REASON.test(line) || /^\s*\/\//.test(line)) return false;
  const l = line.replace(SHARED, '');
  return HOLDS.some((re) => re.test(l));
};

// The lines of `text` that read it themselves: [line number].
export const ownGuards = (text) => text.split('\n').flatMap((l, i) => (reads(l) ? [i + 1] : []));

export const mainsCheck = (root) => readdirSync(join(root, 'desk/bin'), { recursive: true })
  .map((f) => `desk/bin/${f}`).filter((f) => f.endsWith('.mjs') && f !== HELPER).sort()
  .flatMap((f) => ownGuards(readFileSync(join(root, f), 'utf8')).map((n) => `${f}:${n}: reads the path it was started by, which names another release once an install lands while it loads: ask ${HELPER}`));
