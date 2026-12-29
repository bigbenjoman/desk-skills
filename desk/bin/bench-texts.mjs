// The output texts and field names a merged PR's hidden tests compare and its ticket does not give, read
// from the test source with no model, for the task's prompt (bench.mjs promptFor).
//
// Only the checks the PR added or changed are read: calls to a check helper (bench-checks.mjs), and, in
// other test runners' files, `expect(…)` and `assert…` statements. In a check these count:
//   texts     a string it wants (the last argument), one passed to a comparison (`includes`, `=== '…'`,
//             `grep -F`), and a constant of the same file it names there
//   patterns  a regular expression it tests with, or greps for
//   names     a property it reads, an object key it wants, a jq path, a snake_case word in a shell check
// It would rather list one too many than miss one: a name may be the test's own. A part of a text that is
// put in when the test runs is written `…`.
import { extname } from 'node:path';
import { changedAt, changedCalls, helpersIn } from './bench-checks.mjs';

const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0' };
const unescape = (s) => s.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([^]))/g,
  (_, a, b, c, d) => (d === undefined ? String.fromCodePoint(parseInt(a ?? b ?? c, 16)) : ESCAPES[d] ?? d));

// JavaScript (near enough Python) source from `at`, a bracket, to the one that closes it.
// -> { toks: [{ k: 'str' | 're' | 'id' | 'p', v, arg, depth }], end, closed }, `arg` counting the
// outermost commas. A template's text comes first, then each interpolation as a bracketed group.
function tokensOf(src, at, { arg = 0, depth = 0, hash = false } = {}) {
  const toks = [];
  const push = (k, v) => toks.push({ k, v, arg, depth });
  const outer = depth + 1;
  let i = at;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (src.startsWith('//', i) || (hash && ch === '#')) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2); i = e < 0 ? src.length : e + 2; continue; }
    if (ch === "'" || ch === '"') {
      let e = i + 1;
      while (e < src.length && src[e] !== ch) e += src[e] === '\\' ? 2 : 1;
      push('str', unescape(src.slice(i + 1, e)));
      i = e + 1;
      continue;
    }
    if (ch === '`') {
      const parts = [''], inner = [];
      i++;
      while (i < src.length && src[i] !== '`') {
        if (src[i] === '\\') { parts[parts.length - 1] += src.slice(i, i + 2); i += 2; continue; } // cut-ok: the rest is added next
        if (src.startsWith('${', i)) {
          const r = tokensOf(src, i + 1, { arg, depth, hash });
          inner.push(...r.toks);
          parts.push('');
          i = r.end;
          continue;
        }
        parts[parts.length - 1] += src[i++];
      }
      i++;
      push('str', parts.map(unescape).join('…'));
      toks.push(...inner);
      continue;
    }
    // An outermost comma leaves no token, and what follows one starts an expression.
    const last = toks.at(-1)?.arg === arg ? toks.at(-1) : null;
    if (ch === '/' && (!last || (last.k === 'p' && !/^[)\]]$/.test(last.v)) || (last.k === 'id' && last.v === 'return'))) {
      let e = i + 1, set = false;
      while (e < src.length && src[e] !== '\n' && (set || src[e] !== '/')) {
        if (src[e] === '\\') e++;
        else if (src[e] === '[') set = true;
        else if (src[e] === ']') set = false;
        e++;
      }
      push('re', src.slice(i + 1, e));
      i = e + 1;
      while (/[a-z]/.test(src[i] ?? '')) i++;
      continue;
    }
    const id = /^[\p{L}_$][\p{L}\p{N}_$]*/u.exec(src.slice(i, i + 200)); // cut-ok: only matched
    if (id) { push('id', id[0]); i += id[0].length; continue; }
    if (/[([{]/.test(ch)) { depth++; push('p', ch); i++; continue; }
    if (/[)\]}]/.test(ch)) {
      push('p', ch);
      depth--;
      i++;
      if (depth < outer) return { toks, end: i, closed: true };
      continue;
    }
    if (ch === ',' && depth === outer) { arg++; i++; continue; }
    const op = /^(?:[=!]==?|\?\.|=>|&&|\|\||\?\?)/.exec(src.slice(i, i + 3)); // cut-ok: only matched
    push('p', op ? op[0] : ch);
    i += op ? op[0].length : 1;
  }
  return { toks, end: i, closed: false };
}

// The calls whose string or pattern argument is what the output is compared with: string methods, and
// the page queries of testing-library.
const COMPARES = /^(?:includes|startsWith|endsWith|indexOf|lastIndexOf|match|matchAll|search|(?:get|find|query)(?:All)?By\w+)$/;
const EQUALS = /^[=!]==?$/;
// Properties of the language and of a finished process: no field of anybody's output.
const BUILT_IN = new Set(['length', 'stdout', 'stderr', 'env', 'argv', 'meta', 'prototype', 'constructor']);

const isP = (tok, v) => tok?.k === 'p' && (v instanceof RegExp ? v.test(tok.v) : tok.v === v);
// The index of the bracket closing the one at `i`.
const closeOf = (toks, i) => { const n = toks.findIndex((x, j) => j > i && x.k === 'p' && /[)\]}]/.test(x.v) && x.depth === toks[i].depth); return n < 0 ? toks.length : n; };
// The index of the bracket the token at `i` sits directly in, -1 for none.
function openOf(toks, i) {
  let open = i - 1;
  while (open >= 0 && !(isP(toks[open], /^[([{]$/) && toks[open].depth === toks[i].depth)) open--;
  return open;
}
// Whether the token at `i`, with a colon after it, is an object literal's key.
const isKey = (toks, i) => isP(toks[openOf(toks, i)], '{') && isP(toks[i - 1], /^[{,]$/);
// Whether the token at `i` sits directly in an array literal whose items a callback goes through.
function inCheckedList(toks, i) {
  const open = openOf(toks, i);
  if (!isP(toks[open], '[')) return false;
  const close = closeOf(toks, open);
  return isP(toks[close + 1], '.') && /^(?:every|some|filter|find|map|forEach)$/.test(toks[close + 2]?.v ?? '');
}

const META = /[.*+?^${}()|[\]]/;
// A regular expression with nothing special in it is a plain text: that text, else null.
function plainOf(source) {
  const bare = source.replace(/\\[^\w]/g, '');
  return META.test(bare) || /\\\w/.test(source) ? null : source.replace(/\\(.)/g, '$1');
}

function collector() {
  const texts = new Set(), patterns = new Set(), names = new Set();
  return {
    texts, patterns, names,
    text: (v) => texts.add(v),
    pattern(source) { const plain = plainOf(source); if (plain === null) patterns.add(source); else texts.add(plain); },
    name: (v) => names.add(v),
  };
}

// The string or pattern a constant of this file is declared as, on the declaration's own statement.
function constant(source, name, out) {
  const m = new RegExp(`(?:^|[\\s;])(?:const|let|var)\\s+${name.replace(/\$/g, '\\$')}\\s*=\\s*(?=['"\`/[])`).exec(source);
  if (!m) return;
  const from = m.index + m[0].length;
  const { toks } = tokensOf(`(${source.slice(from, from + 4000).split(/;\s*(?:\n|$)|\n(?=\S)/)[0]})`, 0); // cut-ok: one statement of source
  if (isP(toks[1], '[') && toks.some((x) => x.k === 'id')) return;
  for (const tok of toks) { if (tok.k === 'str') out.text(tok.v); else if (tok.k === 're') out.pattern(tok.v); }
}

// One check's arguments. `wants(arg)` says which argument holds what is wanted, whole.
function readTokens(toks, wants, source, out) {
  const before = out.texts.size + out.patterns.size;
  toks.forEach((tok, i) => {
    const prev = toks[i - 1], next = toks[i + 1];
    const compared = (isP(prev, '(') && COMPARES.test(toks[i - 2]?.v ?? '')) || EQUALS.test(prev?.k === 'p' ? prev.v : '') || EQUALS.test(next?.k === 'p' ? next.v : '');
    const key = tok.k === 'str' && isP(prev, '[') && isP(next, ']') && (toks[i - 2]?.k === 'id' || isP(toks[i - 2], /^[)\]]$/));
    if (tok.k === 'str') {
      if (key && !/\s/.test(tok.v)) out.name(tok.v);
      else if (key) out.text(tok.v);
      else if (wants(tok.arg) || compared || inCheckedList(toks, i)) out.text(tok.v);
    } else if (tok.k === 're') {
      if (wants(tok.arg) || compared || inCheckedList(toks, i) || (isP(next, '.') && /^(?:test|exec)$/.test(toks[i + 2]?.v ?? ''))) out.pattern(tok.v);
    } else if (tok.k === 'id') {
      const property = isP(prev, '.') || isP(prev, '?.');
      const called = isP(next, '(') || (isP(next, '?.') && isP(toks[i + 2], '('));
      if (property) {
        if (!called && !BUILT_IN.has(tok.v) && !/^[A-Z][A-Z0-9_]*$/.test(tok.v)) out.name(tok.v);
      } else if (wants(tok.arg) && isP(next, ':') && isKey(toks, i)) out.name(tok.v);
      else if (!called && (wants(tok.arg) || compared)) constant(source, tok.v, out);
    }
  });
  // A check whose own helper does the comparing: the sentences it hands that helper.
  if (out.texts.size + out.patterns.size === before) {
    for (const tok of toks) if (tok.k === 'str' && /\p{L}\s+\S*\p{L}/u.test(tok.v)) out.text(tok.v);
  }
}

// The words of the shell command at the start of `src`, up to where it ends. -> [raw word]
function shellWords(src) {
  const words = [];
  let cur = null, quote = null;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && quote === '"') cur += src[++i] ?? '';
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '\\' && src[i + 1] === '\n') { i++; continue; }
    if (ch === '\n' || ch === ';' || ch === '&' || ch === '|') break;
    if (/\s/.test(ch)) { if (cur !== null) words.push(cur); cur = null; continue; }
    if (ch === '#' && cur === null) break;
    if (ch === '"' || ch === "'") quote = ch;
    cur = (cur ?? '') + ch;
    if (ch === '\\') cur += src[++i] ?? '';
  }
  if (cur !== null) words.push(cur);
  return words;
}
const VARIABLE = /\$\([^()]*\)|\$\{[^}]*\}|\$\w+|\$[@*#?]/g;
// A shell word with its quotes off.
function unquoted(raw) {
  if (/^'[^']*'$/.test(raw)) return raw.slice(1, -1);
  return (/^"[^]*"$/.test(raw) ? raw.slice(1, -1) : raw).replace(/\\(["\\$`])/g, '$1');
}
// Its text: what the shell puts in is `…`.
const shellText = (raw) => unquoted(/^'[^']*'$/.test(raw) ? raw : raw.replace(VARIABLE, '…'));

const WORD = String.raw`("(?:\\.|[^"\\])*"|'[^']*'|[^\s"'|;&()]+)`;
const GREP = new RegExp(String.raw`\b[ef]?grep((?:\s+-{1,2}[A-Za-z][\w-]*(?:=\S+|\s+\d+(?=\s))?)*)(?:\s+--)?\s+${WORD}`, 'g');
const EQUAL = new RegExp(String.raw`\s(?:==?|!=)\s+${WORD}|(?:==|!=|=~)\s*${WORD}`, 'g');
const GLOBBED = /\*("(?:\\.|[^"\\])*"|'[^']*')\*/g;
const JQ_PATH = /(?<![\w/$}*.~-])\.[A-Za-z_]\w*(?:(?:\[[^\]]*\])?\.[A-Za-z_]\w*)*(?![\w/])/g;
const SNAKE = /(?<![\w$./{-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\w/(.-])/g;

// One shell check: `words` after its name, or, with none, the line it stands on.
function readShell(words, line, source, out) {
  const wanted = words.length > 1 ? words.at(-1) : null;
  if (wanted) out.text(shellText(wanted));
  const code = words.length ? (wanted ? words.slice(0, -1) : words).map(unquoted).join(' ') : line;
  for (const [, flags, word] of code.matchAll(GREP)) {
    const text = shellText(word);
    if (/\s-\w*F|--fixed-strings/.test(flags)) out.text(text);
    else if (/\\[|(+?]/.test(text)) out.patterns.add(text); // special to a basic grep, plain to egrep
    else out.pattern(text);
  }
  for (const [, a, b] of code.matchAll(EQUAL)) out.text(shellText(a ?? b));
  for (const [, word] of code.matchAll(GLOBBED)) out.text(shellText(word));
  for (const [path] of code.matchAll(JQ_PATH)) for (const [n] of path.replace(/\[[^\]]*\]/g, '').matchAll(/\w+/g)) out.name(n);
  // Not the file's own functions and variables.
  for (const [n] of code.matchAll(SNAKE)) if (!new RegExp(`(?:^|;)\\s*(?:(?:function|local|export)\\s+)?${n}(?:\\s*\\(\\)|=)`, 'm').test(source)) out.name(n);
}

const SHELL = (file, text) => ['.sh', '.bash', '.bats'].includes(extname(file)) || /^#!.*\b(?:ba|z)?sh\b/.test(text);
const span = (lines, row, col = 0) => [lines[row].slice(col), ...lines.slice(row + 1, row + 200)].join('\n');
const lineCount = (s) => s.split('\n').length - 1;

// The `expect(…)` and `assert…` statements the PR added or changed in one file. -> how many were read
function readStatements(lines, at, python, source, out) {
  let n = 0;
  lines.forEach((line, row) => {
    for (const m of line.matchAll(/(?<![\w$.])(?:(?:self|t)\.)?(expect|assert\w*(?:\.\w+)*)\s*(\(|(?=\s))/g)) {
      if (/^\s*(?:\/\/|#|\*|import\b|from\b)/.test(line)) continue;
      // Python's own assert is a statement, brackets or not.
      const bare = python && m[1] === 'assert';
      if (!bare && m[2] !== '(') continue;
      const from = m.index + m[0].length - m[2].length;
      const src = bare ? `(${span(lines, row, from).split(/\n(?!\s*(?:and|or|in|not|==)\b)/)[0]})` : span(lines, row, from);
      const first = tokensOf(src, 0, { hash: python });
      let end = first.end;
      const chain = [];
      while (m[1] === 'expect') {
        const dot = /^\s*\.\s*\w+\s*/.exec(src.slice(end));
        if (!dot) break;
        end += dot[0].length;
        if (src[end] === '(') { const r = tokensOf(src, end); chain.push(r.toks); end = r.end; }
      }
      const last = row + 1 + lineCount(src.slice(0, end));
      if (!at.some((x) => x >= row + 1 && x <= last)) continue;
      n++;
      const equal = m[1] !== 'expect' && (bare || first.toks.some((x) => x.arg > 0));
      for (const toks of chain) readTokens(toks, () => true, source, out);
      readTokens(first.toks, () => equal, source, out);
    }
  });
  return n;
}

// Something a person could get wrong: a letter outside the plain values every test compares with.
const SAYS = (s) => /\p{L}/u.test(s.replace(/\b(?:true|false|null|undefined|NaN)\b/g, ''));
const flat = (s) => s.replace(/\s+/g, ' ').trim();

// What the checks a PR added or changed compare, less what `ticket` already gives. `diff`, `defs` and
// `texts` are findChecks'. -> { texts, patterns, names, why? }, why when no such check could be read
export function comparedTexts({ diff, defs, texts }, ticket) {
  const out = collector();
  const calls = changedCalls({ diff, texts }, [...helpersIn(defs)]);
  let read = calls.length;
  for (const { file, lines, row, col, nameEnd } of calls) {
    const source = String(texts[file]);
    if (lines[row][col] === '(') {
      const { toks } = tokensOf(span(lines, row, col), 0);
      const args = toks.slice(1, -1).filter((x) => x.arg > 0);
      const last = Math.max(0, ...args.map((x) => x.arg));
      readTokens(args, (arg) => last > 1 && arg === last, source, out);
    } else if (SHELL(file, source)) {
      readShell(shellWords(span(lines, row, nameEnd)), lines[row].slice(0, col), source, out); // cut-ok: ends before a helper's name
    }
  }
  for (const [file, at] of changedAt(diff)) {
    if (!Object.hasOwn(texts, file) || SHELL(file, texts[file])) continue;
    read += readStatements(String(texts[file]).split('\n'), at, extname(file) === '.py', String(texts[file]), out);
  }
  const given = flat(ticket);
  const words = new Set(given.match(/[\p{L}\p{N}_$]+/gu) ?? []);
  const unsaid = (s) => SAYS(s) && !s.split('…').map(flat).every((part) => given.includes(part));
  return {
    texts: [...out.texts].filter(unsaid),
    patterns: [...out.patterns].filter((p) => SAYS(p.replace(/\\[a-zA-Z]/g, '')) && !given.includes(p)),
    names: [...out.names].filter((n) => SAYS(n) && !words.has(n)),
    ...(read ? {} : { why: 'no check the PR added or changed in its hidden tests could be read for the texts it compares' }),
  };
}

// One text as Markdown code: fenced by more backticks than it holds, and as JSON where it has a line break.
function code(text) {
  const s = /[\n\r]/.test(text) ? JSON.stringify(text) : text;
  const fence = '`'.repeat(Math.max(0, ...(s.match(/`+/g) ?? []).map((x) => x.length)) + 1);
  const pad = /^[` ]|[` ]$/.test(s) ? ' ' : '';
  return `${fence}${pad}${s}${pad}${fence}`;
}

// The prompt's section on how the work is tested: the commands the run may use, then what the hidden
// tests compare. '' where the task records neither.
export function testNotes({ test_commands: commands = [], compared = null }) {
  const { texts = [], patterns = [], names = [] } = compared ?? {};
  const list = (title, items) => (items.length ? [`${title}\n\n${items.map((x) => `- ${code(x)}`).join('\n')}`] : []);
  const parts = [
    ...(commands.length ? [`Run tests only like this, with the test files to run after it:\n\n${commands.map((c) => `- ${code(c)}`).join('\n')}\n\nAny other form is refused, such as running a test file with \`node\` or \`bash\` yourself.`] : []),
    ...list('The work is checked by tests you cannot see. They compare with these exact texts, which the ticket does not give. `…` stands for a part that varies, and one text may join several values:', texts),
    ...list('They look for these regular expressions, some to be present and some absent:', patterns),
    ...(names.length ? [`They read these names, mostly fields of the output or of a record, a few the tests' own: ${names.map(code).join(', ')}.`] : []),
  ];
  return parts.length ? `## How this is tested\n\n${parts.join('\n\n')}` : '';
}
