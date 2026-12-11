// Text shortened with a bare `.slice(0, n)` in desk/bin: the static stage's `cuts` check
// (tests/static_checks.mjs). Such a cut can end in half an emoji, which jq refuses in a record, so
// text is cut with desk/bin/cut-text.mjs.
//
// It reads a `.slice`, `.substring` or `.substr` from 0 to anything but a position as a length: a
// number over 20 (a short sha and an ISO time are within it), and any name or expression at all
// (`room`, `opts.max`, `Math.min(max, 300)`, `n - 1`); and a `.slice(at, at + <number over 20>)`. A
// position is not read: a negative, an `indexOf`, `lastIndexOf`, `findIndex`, `search` or `.index`, or
// i, j, k, at, end, pos, idx, index or a name ending in At, Index, Pos or End, give or take a number
// (`slice(0, i + 1)`). Nor is a list's cut, told by what follows (`.map(`) or comes before (`of xs`,
// `...xs`); any other cut that is not of text says so with `cut-ok: <reason>` on its line. It reads the
// .mjs files of desk/bin and the JavaScript its .sh scripts run.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const HELPER = 'desk/bin/cut-text.mjs';
// The second argument may hold calls nested two deep: `Math.min(max, f(x))`.
const ARG = /[^()]*(?:\((?:[^()]*|\([^()]*\))*\)[^()]*)*/.source;
const CUT = new RegExp(String.raw`\.(?:slice|substring|substr)\((?:0, ?(${ARG})|(\w+), ?\2 ?\+ ?(\d[\d_]*))\)`, 'g');
const SHORTEST = 21;
const NUMBER = /^\d[\d_]*$/;
const POSITION = /^-|\b(?:indexOf|lastIndexOf|findIndex|search)\(|\.index\b|^(?:[\w.]*\.)?(?:i|j|k|at|end|pos|idx|index|\w+(?:At|Index|Pos|End))(?: ?[+-] ?\d+)?$/;
const LIST_AFTER = /^\??\.(?:map|flatMap|filter|forEach|find|some|every|reduce|join|reverse|sort|entries)\(/;
const LIST_BEFORE = /(?:\bof |\.\.\.)[\w.]+$/;
const REASON = /cut-ok:\s*\S/;

// Whether a cut's arguments read as a length of text.
const isLength = (m) => {
  const arg = (m[1] ?? m[3]).trim();
  if (NUMBER.test(arg)) return Number(arg.replaceAll('_', '')) >= SHORTEST;
  return !POSITION.test(arg);
};

// The lines of `text` with a bare text cut: [line number].
export const bareCuts = (text) => text.split('\n').flatMap((l, i) => (!REASON.test(l) && !/^\s*\/\//.test(l)
  && [...l.matchAll(CUT)].some((m) => isLength(m)
    && !LIST_AFTER.test(l.slice(m.index + m[0].length)) && !LIST_BEFORE.test(l.slice(0, m.index))) ? [i + 1] : []));

export const cutsCheck = (root) => readdirSync(join(root, 'desk/bin'), { recursive: true })
  .map((f) => `desk/bin/${f}`).filter((f) => /\.(?:mjs|sh)$/.test(f) && f !== HELPER).sort()
  .flatMap((f) => bareCuts(readFileSync(join(root, f), 'utf8')).map((n) => `${f}:${n}: cuts text with a bare slice, which can end in half an emoji`));
