// Text shortened with a bare `.slice(0, n)` in desk/bin: the static stage's `cuts` check
// (tests/static_checks.mjs). Such a cut can end in half an emoji, which jq refuses in a record, so
// text is cut with desk/bin/cut-text.mjs.
//
// It reads a `.slice`, `.substring` or `.substr` from 0 to a length: a number over 20 (a short sha and an
// ISO time are within it), a CAPITALS constant, n, a name holding max, limit, cap, width, size, chars or
// len (`opts.max`, `checkMax`), or a name less a number; and a `.slice(at, at + <number over 20>)`. A
// position (`slice(0, i)`) is not read. Nor is a list's cut, told by what follows (`.map(`) or comes
// before (`of xs`, `...xs`); any other says so with `cut-ok: <reason>` on its line. It reads the .mjs
// files of desk/bin and the JavaScript its .sh scripts run.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const HELPER = 'desk/bin/cut-text.mjs';
const LENGTH = /(?:[\w.]*\.)?(?:n|\w*(?:[Mm]ax|[Ll]imit|[Cc]ap|[Ww]idth|[Ss]ize|[Cc]hars|[Ll]en)\w*|[A-Z][A-Z0-9_]+)/.source;
const CUT = new RegExp(String.raw`\.(?:slice|substring|substr)\((?:0, ?(?:(\d[\d_]*)|${LENGTH}(?: ?- ?\d+)?|\w+ ?- ?\d+)|(\w+), ?\2 ?\+ ?(\d[\d_]*))\)`, 'g');
const SHORTEST = 21;
const LIST_AFTER = /^\??\.(?:map|flatMap|filter|forEach|find|some|every|reduce|join|reverse|sort|entries)\(/;
const LIST_BEFORE = /(?:\bof |\.\.\.)[\w.]+$/;
const REASON = /cut-ok:\s*\S/;

// The lines of `text` with a bare text cut: [line number].
export const bareCuts = (text) => text.split('\n').flatMap((l, i) => (!REASON.test(l) && !/^\s*\/\//.test(l)
  && [...l.matchAll(CUT)].some((m) => ((m[1] ?? m[3]) === undefined || Number((m[1] ?? m[3]).replaceAll('_', '')) >= SHORTEST)
    && !LIST_AFTER.test(l.slice(m.index + m[0].length)) && !LIST_BEFORE.test(l.slice(0, m.index))) ? [i + 1] : []));

export const cutsCheck = (root) => readdirSync(join(root, 'desk/bin'), { recursive: true })
  .map((f) => `desk/bin/${f}`).filter((f) => /\.(?:mjs|sh)$/.test(f) && f !== HELPER).sort()
  .flatMap((f) => bareCuts(readFileSync(join(root, f), 'utf8')).map((n) => `${f}:${n}: cuts text with a bare slice, which can end in half an emoji`));
