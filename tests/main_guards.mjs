// A desk/bin script that compares its own path with the one it was started by: the static stage's `mains`
// check (tests/static_checks.mjs). ~/.claude/desk/bin links to the current release, which an install can
// move while the script loads; the two paths then name different releases, and the script takes itself for
// an import and does nothing. desk/bin/is-main.mjs decides it for every script.
//
// It reads a line of a .mjs file under desk/bin that holds the started path (`process.argv[1]`) and
// resolves it, sets it beside `import.meta`, compares it or tests its text, or that names it for a later
// line to. Any other use (a message, a default parameter) is not one. A line that must decide for itself
// says so with `main-ok: <reason>`.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const HELPER = 'desk/bin/is-main.mjs';
const SHARED = /\bisMain\(import\.meta\.url, process\.argv\[1\]\)/g;
const STARTED = String.raw`process\.argv(?:\[1\]|\.at\(1\))`;
const HOLDS = new RegExp(STARTED);
const RESOLVES = /\bimport\.meta\b|real(?:path\w*(?:\.native)?)?\(|\bpathToFileURL\(/;
const COMPARES = [
  new RegExp(String.raw`${STARTED}(?:\s*\?\?\s*(?:''|""))?\)*(?:\.href)?\s*[!=]==?`),
  new RegExp(String.raw`[!=]==?\s*(?:[\w.]+\()*${STARTED}`),
  new RegExp(String.raw`${STARTED}\)*\??\.(?:endsWith|includes|match)\(`),
];
const NAMES = [
  new RegExp(String.raw`\b(?:const|let|var)\s+\w+\s*=\s*${STARTED}\s*(?:[;,]|\?\?|\|\||$)`),
  /\[\s*\w*\s*,\s*\w+[^\]]*\]\s*=\s*process\.argv\s*(?:[;,]|$)/,
];
const REASON = /main-ok:\s*\S/;

const decides = (line) => {
  if (REASON.test(line) || /^\s*\/\//.test(line)) return false;
  const l = line.replace(SHARED, '');
  return NAMES.some((re) => re.test(l)) || (HOLDS.test(l) && (RESOLVES.test(l) || COMPARES.some((re) => re.test(l))));
};

// The lines of `text` that decide it themselves: [line number].
export const ownGuards = (text) => text.split('\n').flatMap((l, i) => (decides(l) ? [i + 1] : []));

export const mainsCheck = (root) => readdirSync(join(root, 'desk/bin'), { recursive: true })
  .map((f) => `desk/bin/${f}`).filter((f) => f.endsWith('.mjs') && f !== HELPER).sort()
  .flatMap((f) => ownGuards(readFileSync(join(root, f), 'utf8')).map((n) => `${f}:${n}: compares the path it was started by itself, so it does nothing when an install lands while it loads: ask ${HELPER}`));
