// The output texts and field names a merged PR's hidden tests compare and its ticket does not give, read
// from the test source with no model, for the task's prompt (bench.mjs promptFor).
//
// Only the checks the PR added or changed are read: calls to a check helper (bench-checks.mjs, or one
// the file defines itself, whatever it prints for a failure) or to a function of the same file that calls one, and, in other test runners' files, `expect(…)` and `assert…`
// statements. A check is followed into what the same file defines for it: its constants, its functions
// and the rows of a table a loop or a callback takes it through. In them these count:
//   texts     a string it wants (the last argument), and one passed to a comparison (`includes`,
//             `=== '…'`, `grep -F`), directly or through a function's parameter
//   patterns  a regular expression it tests with, or greps for
//   names     a property it reads, an object key it wants, a jq path, a snake_case word in a shell check
// A call to a function around `assert` is a check too. A function's parameter counts where the function
// compares it, an item a loop or a callback takes from it, or a constant set from it. A shell helper given
// only a name is read with what decides whether it runs: the condition before it, or its `if` or `case`.
// A program quoted in a shell check (jq, `node -e`, sed, awk) is read for what it compares, and so are what
// a printf or an echo puts into a command and what the test wrote to a file it compares.
// A sentence that a check holds, in itself or in what it is followed into, and that is neither in those
// lists nor given by the ticket goes in `held`, which the prompt lists too: whatever form a comparison
// takes, its sentence reaches the prompt. `why` names that check, and one that compares something whose text
// is not in its file. Every other word such a check holds, bare or quoted, a field it is handed or takes out
// of a record included, goes in `words` the same way, so that no form of check has to be known for its text
// or its field name to reach the prompt. Those name no check: nearly every check holds one.
// Of a check the PR left alone, only what stands on a line the PR changed counts: a row added to its table.
// It would rather list one too many than miss one: a name may be the test's own. A part of a text that is
// put in when the test runs is written `…`.
import { extname } from 'node:path';
import { changedAt, helpersIn } from './bench-checks.mjs';
import {
  lexSource,
  pipedOn,
  printedBy,
  sedScript,
  shellLex,
  shellOperand,
  shellText,
  shellWords,
} from './bench-lex.mjs';

// The calls whose string or pattern argument is what the output is compared with: string methods, and
// the page queries of testing-library.
const COMPARES = /^(?:includes|startsWith|endsWith|indexOf|lastIndexOf|match|matchAll|search|split|has|(?:get|find|query)(?:All)?By\w+)$/;
const EQUALS = /^[=!]==?$/;
// What ends one side of an equals sign, the words a bracket after is no call, and the calls that only put what
// they are handed, or called on, in another form.
const STOPS = /^(?:&&|\|\||\?\??|[:,;{}()[\]=]|[=!]==?|=>|\.\.\.)$/;
const KEYWORD = /^(?:return|await|case|typeof|new|if|while|for|of|in|do|else|yield|and|or|not|assert)$/;
const GLOBAL = /^(?:undefined|null|true|false|NaN|Infinity|None|True|False|this|self|process|async|function|const|let|var|void|delete|instanceof|lambda|[A-Z][a-z]\w*|JSON)$/;
const RESHAPES =/^(?:String|RegExp|Set|Array|stringify|join|concat|freeze|from|of|entries|keys|values|trim\w*|to\w+Case|toString|map|flat|filter|slice|replace\w*|sort)$/;
// The list methods that hand a callback each row.
const WALKS = /^(?:every|some|filter|find|findIndex|map|flatMap|forEach)$/;
// The methods of console and of a stream that print.
const PRINTS = /^(?:log|error|info|warn|write)$/;
// A program that compares or runs code it is handed, or the option that hands it some.
const COMMANDS = /^(?:jq|[ef]?grep|rg|sed|awk|perl|bash|sh|zsh|-e|-c)$/;
// Properties of the language and of a finished process: no field of anybody's output.
const BUILT_IN = new Set(['length', 'stdout', 'stderr', 'env', 'argv', 'meta', 'prototype', 'constructor']);
const META = /[.*+?^${}()|[\]]/;

// A regular expression with nothing special in it is a plain text: that text, else null.
function plainOf(source) {
  const bare = source.replace(/\\[^\w]/g, '');
  return META.test(bare) || /\\\w/.test(source) ? null : source.replace(/\\(.)/g, '$1');
}
const patternItem = (source, line) => { const plain = plainOf(source); return plain === null ? { kind: 'pattern', v: source, line } : { kind: 'text', v: plain, line }; };
// A quoted key: a name, or a text where it is a sentence.
const keyItem = (v, line) => ({ kind: /\s/.test(v) ? 'text' : 'name', v, line });

const SENTENCE = /\p{L}\s+\S*\p{L}/u;
// Any two words, `held: 2 rows` too.
const WORDED = /[\p{L}\p{N}]\S*\s+\S*\p{L}/u;
const isSentence = (tok) => tok.k === 'str' && SENTENCE.test(tok.v);
// Whether these hold a text or a pattern that says something: a number or a null is no text read.
const saysAny = (items) => items.some((x) => (x.kind === 'text' || x.kind === 'pattern') && SAYS(x.v));
// The same of a text as it is written, whose escapes and printf's `%s` say nothing.
const says = (v) => SAYS(v.replace(/\\[a-zA-Z]|%[-\d.]*[a-zA-Z]/g, ''));

// Reads one JavaScript (near enough Python) file's checks. `read(i)` below gives what the call or range at
// token `i` compares, as [{ kind: 'text' | 'pattern' | 'name', v, line }]. A check's items add
// `kind: 'unread'`, a comparison whose text is not in the file, and, of the check and what it is followed
// into, `kind: 'held'`, each sentence, and `kind: 'word'`, each other text and field name, compared or not.
function sourceReader(source, helpers, python) {
  const T = lexSource(source, python);
  const isP = (i, v) => T[i]?.k === 'p' && (v instanceof RegExp ? v.test(T[i].v) : T[i].v === v);
  const isId = (i, v) => T[i]?.k === 'id' && (v === undefined || (v instanceof RegExp ? v.test(T[i].v) : T[i].v === v));
  const isOpen = (i) => T[i]?.close !== undefined;
  const inside = (i, from, to) => i >= from && i < to;

  // The end of the expression at `i`: a comma, a semicolon, its bracket's end, or a line that starts another,
  // which is one with no operator before the line break or after it.
  const joins = (i) => (T[i].k === 'p' && !isP(i, /^[)\]}]$/)) || isId(i, /^(?:and|or|in|not|instanceof)$/);
  function exprEnd(i) {
    let j = i;
    while (j < T.length) {
      if (isP(j, /^[,;)\]}]$/)) return j;
      if (j > i && T[j].line > T[j - 1].line && !joins(j - 1) && !(joins(j) && (T[j].part || !isP(j, /^[{[(]$/)))) return j;
      j = isOpen(j) ? T[j].close + 1 : j + 1;
    }
    return j;
  }
  // The ranges between the commas of the bracket at `open`, empty ones left out unless `holes`.
  function parts(open, holes = false) {
    const out = [];
    let from = open + 1;
    for (let j = open + 1; j <= T[open].close; j = isOpen(j) ? T[j].close + 1 : j + 1) {
      if (j < T[open].close && !isP(j, ',')) continue;
      if (j > from || holes) out.push([from, j]);
      from = j + 1;
    }
    return out;
  }
  // An object literal's [key token, its value's range].
  const entries = (open) => parts(open).map(([a, b]) => (isP(a + 1, ':') ? [T[a], [a + 2, b]] : [T[a], [a, b]]));

  // What each name stands for: { from, to } where it holds, and one of value (a range, or its part `pick`),
  // fn ({ params, body }) or row ({ table, pick }), a name a loop or a callback binds to a part of each row.
  // A bare { from, to } is a parameter.
  const decls = new Map();
  const declare = (name, d) => decls.set(name, [...(decls.get(name) ?? []), d]);
  const block = (i) => (T[i]?.up >= 0 ? [T[i].up, T[T[i].up].close] : [-1, T.length]);
  // The names a pattern binds: [{ name, pick }], `pick` an index, a key or null for the whole. A name in a
  // pattern inside it stands for that whole part.
  function binds(i) {
    if (isId(i)) return [{ name: T[i].v, pick: null }];
    if (isP(i, '[')) return parts(i, true).flatMap(([a, b], pick) => (a < b ? binds(a).map(({ name }) => ({ name, pick })) : []));
    if (isP(i, '{')) return parts(i).filter(([a]) => isId(a)).flatMap(([a]) => binds(isP(a + 1, ':') ? a + 2 : a).map(({ name }) => ({ name, pick: T[a].v })));
    return [];
  }
  // A function's parameters, from its bracket or its one bare name: [{ name, arg, pick, rest }].
  const paramsAt = (i) => (isId(i) ? [{ name: T[i].v, arg: 0, pick: null }] : parts(i).flatMap(([a], arg) => { const rest = isP(a, '...'); return binds(rest ? a + 1 : a).map((b) => ({ ...b, arg, rest })); }));
  // The fields a pattern takes each name from, `state` in `{ state }` and in `{ state: now }`, those around it
  // too: name -> [{ from, to, keys, value }], `value` what it is taken out of, where that is known.
  const taken = new Map();
  function take(open, from, to, value) {
    for (let j = open + 1; j < T[open].close; j++) {
      if (!isId(j) || isP(j + 1, ':')) continue;
      const keys = isP(j - 1, ':') ? [j - 2] : isP(T[j].up, '{') ? [j] : [];
      for (let p = T[j].up; p > open; p = T[p].up) if (isP(p - 1, ':')) keys.push(p - 2);
      taken.set(T[j].v, [...(taken.get(T[j].v) ?? []), { from, to, keys, value }]);
    }
  }
  // The function whose parameters are at `i` and whose body starts at `body`.
  function fnAt(i, body) {
    const range = isP(body, '{') ? [body, T[body].close] : [body, exprEnd(body)];
    const params = paramsAt(i);
    for (const p of params) { p.decl = { from: i, to: range[1] }; declare(p.name, p.decl); }
    if (isOpen(i)) take(i, i, range[1]);
    return { params, body: range, all: [i, range[1]] };
  }
  const fns = new Map(); // a function expression's first token -> its fn
  T.forEach((tok, i) => {
    if (isP(i, '=>')) {
      const first = isP(i - 1, ')') ? T[i - 1].open : i - 1;
      fns.set(first, fnAt(first, i + 1));
    } else if (isId(i, 'function') || (python && isId(i, 'def'))) {
      const named = isId(i + 1), open = named ? i + 2 : i + 1;
      if (!isOpen(open)) return;
      const fn = fnAt(open, T[open].close + (python ? 2 : 1));
      if (named) { const [from, to] = block(i); declare(T[i + 1].v, { from, to, fn, at: i }); } else fns.set(i, fn);
    }
  });
  // Every name of the declaration whose first name or pattern is at `j`. A pattern's names are followed only
  // into a literal: what a call returns is not known here.
  function declareAll(j) {
    const [from, to] = block(j);
    while (isId(j) || isOpen(j)) {
      const eq = isOpen(j) ? T[j].close + 1 : j + 1;
      let end = eq;
      if (isP(eq, '=')) {
        const value = [eq + 1, exprEnd(eq + 1)], fn = fns.get(isId(eq + 1, 'async') ? eq + 2 : eq + 1);
        if (isId(j)) declare(T[j].v, { from, to, at: j, ...(fn ? { fn } : { value }) });
        else if (isP(eq + 1, T[j].v)) for (const { name, pick } of binds(j)) declare(name, { from, to, at: j, value, pick });
        if (isOpen(j)) take(j, from, to, value);
        [, end] = value;
      } else if (isId(j)) declare(T[j].v, { from, to, at: j });
      if (!isP(end, ',')) return;
      j = end + 1;
    }
  }
  T.forEach((tok, i) => {
    if (isId(i, /^(?:const|let|var)$/)) declareAll(i + 1);
    else if (python && isId(i) && isP(i + 1, '=') && T[i - 1]?.line !== tok.line) {
      const [from, to] = block(i);
      declare(tok.v, { from, to, at: i, value: [i + 2, exprEnd(i + 2)] });
    } else if (isId(i, 'for') && isP(i + 1, '(') && isId(i + 2)) {
      const target = i + 3, of = isOpen(target) ? T[target].close + 1 : target + 1;
      if (!isId(of, 'of')) return;
      const end = T[i + 1].close, body = isP(end + 1, '{') ? T[end + 1].close : exprEnd(end + 1);
      for (const { name, pick } of binds(target)) declare(name, { from: i, to: body, at: i, row: { table: [of + 1, end], pick } });
      if (isOpen(target)) take(target, i, body);
    }
  });
  // Where the value a method is called on starts, from its last token: `TABLE`, `[…]`, `Object.entries(…)`.
  function receiver(i) {
    for (;;) {
      if (T[i]?.open !== undefined) {
        i = T[i].open;
        if (!isId(i - 1) || isId(i - 1, /^(?:return|of|in|await|case|else|yield|typeof)$/)) return i;
        i--;
      }
      if (!isId(i)) return null;
      if (!isP(i - 1, /^\??\.$/)) return i;
      i -= 2;
    }
  }
  // A callback's first parameter is each row of the list it is called on.
  for (const [first, fn] of fns) {
    const open = isId(first - 1, 'async') ? first - 2 : first - 1;
    if (!isP(open, '(') || !isId(open - 1, WALKS) || !isP(open - 2, /^\??\.$/)) continue;
    const start = receiver(open - 3);
    if (start !== null) for (const p of fn.params) if (p.arg === 0) p.decl.row = { table: [start, open - 2], pick: p.pick };
  }
  // What the name at `i` stands for there: the innermost place it is declared, the last one before it.
  const inOrder = () => { for (const list of decls.values()) list.sort((a, b) => a.from - b.from || (a.at ?? a.from) - (b.at ?? b.from)); };
  inOrder();
  // A name set again later stands for its new value from there.
  T.forEach((tok, i) => {
    if (python || !isId(i) || !isP(i + 1, '=') || isP(i - 1, /^\??\.$/)) return;
    const d = resolve(i);
    if (d && d.at !== undefined && d.at !== i && !d.row) declare(tok.v, { from: d.from, to: d.to, at: i, value: [i + 2, exprEnd(i + 2)] });
  });
  inOrder();
  function resolve(i) {
    const list = decls.get(T[i].v) ?? [];
    let best = null;
    for (let n = list.length - 1; n >= 0; n--) {
      const d = list[n];
      if (best && d.from < best.from) break;
      if (inside(i, d.from, d.to) && (!best || best.at > i)) best = d;
    }
    return best;
  }

  // Whether a function of this file prints its first argument, the check's name, and decides something: a
  // check helper, whatever word it prints for a failure and whatever it is called.
  function judges(fn) {
    if (fn.judges !== undefined) return fn.judges;
    const [first] = fn.params, body = T.slice(...fn.body);
    const names = (i) => T.slice(i + 2, T[i + 1].close).some((x, n) => x.k === 'id' && x.v === first.name && !isP(i + 1 + n, '.'));
    fn.judges = first?.arg === 0 && first.pick === null && fn.params.some((p) => p.arg > 0)
      && body.some((x) => (x.k === 'p' && (x.v === '?' || EQUALS.test(x.v))) || (x.k === 'id' && x.v === 'if'))
      && body.some((x, n) => { const i = fn.body[0] + n; return isId(i, PRINTS) && isP(i - 1, '.') && isP(i + 1, '(') && names(i); });
    return fn.judges;
  }
  // A helper this file defines prints FAIL itself, or judges; one of another file is taken by its name.
  const printsFail = (fn) => (fn.fail ??= T.slice(...fn.body).some((x) => x.k === 'str' && /FAIL/.test(x.v)));
  const isHelper = (i) => {
    if (!isId(i) || !isP(i + 1, '(') || isP(i - 1, '.') || isId(i - 1, 'function')) return false;
    const d = resolve(i), listed = helpers.has(T[i].v);
    return d ? !!d.fn && ((listed && printsFail(d.fn)) || judges(d.fn)) : listed;
  };
  // The function of this file the call at `i` runs.
  const calledFn = (i) => (isId(i) && isP(i + 1, '(') && !isP(i - 1, '.') ? resolve(i)?.fn ?? null : null);

  // The two sides of the equals sign at `e`, each up to the next operator that is not part of its value.
  function sides(e) {
    let from = e, to = e + 1;
    for (let k = e - 1; k >= 0 && !isOpen(k) && (T[k].open !== undefined || !isP(k, STOPS)) && !isId(k, KEYWORD); k = from - 1) {
      if (T[k].line < T[from].line && !joins(k) && !joins(from)) break;
      from = T[k].open ?? k;
    }
    for (const end = exprEnd(to); to < end && (isOpen(to) || !isP(to, STOPS));) to = isOpen(to) ? T[to].close + 1 : to + 1;
    return [[from, e], [e + 1, to]];
  }
  // The tokens of a range that make up its value. What a call is handed is left out, unless the call only
  // puts it in another form, or `all`.
  function said([from, to], all = false) {
    const out = [];
    for (let i = from; i < to; i++) {
      const fn = all ? null : fns.get(i);
      if (fn) i = fn.body[1] - (isP(fn.body[0], '{') ? 0 : 1);
      else if (!all && isP(i, '(') && isId(i - 1) && !isId(i - 1, KEYWORD) && !RESHAPES.test(T[i - 1].v)) i = T[i].close;
      else out.push(i);
    }
    return out;
  }
  // The names among them that stand for a value: with `props`, one a property is read from too.
  const namesIn = (range, { all = false, props = all } = {}) => said(range, all).filter((i) => isId(i) && !isP(i - 1, /^\??\.$/) && !(isP(i + 1, ':') && isP(T[i].up, '{') && isP(i - 1, /^[{,]$/))
    && (props || i + 1 >= range[1] || !isP(i + 1, /^\??\.$/) || (isP(i + 3, '(') && RESHAPES.test(T[i + 2].v))));
  // The names imported from a file beside this one: the tests' own.
  const beside = new Set();
  T.forEach((tok, i) => {
    if (tok.k !== 'str' || !tok.v.startsWith('./') || !isId(i - 1, 'from')) return;
    for (let j = i - 2; j >= 0 && !isId(j, 'import'); j--) if (isId(j)) beside.add(T[j].v);
  });
  // Every comparison's operands. `all`: what a method looks for, all of which counts.
  const operands = [];
  T.forEach((tok, i) => {
    if (isP(i, EQUALS)) operands.push(...sides(i).map((range) => ({ range })));
    else if (isP(i, '(') && isP(i - 2, /^\??\.$/) && isId(i - 1, COMPARES)) operands.push({ range: [i + 1, tok.close], all: true });
    else if (isId(i, /^(?:test|exec)$/) && isP(i - 1, '.') && isP(i + 1, '(')) { const start = receiver(i - 2); if (start !== null) operands.push({ range: [start, i - 1], all: true }); }
  });
  // The tokens they mark as compared, and of those the names a method looks for.
  const marks = new Set(), sought = new Set();
  for (const { range, all } of operands) {
    for (const i of said(range, all)) if (T[i].k === 'str' || T[i].k === 're' || (isP(i, /^[[{]$/) && !T[i].part && !(isP(i, '[') && (isId(i - 1) || isP(i - 1, /^[)\]]$/))))) marks.add(i);
    for (const i of namesIn(range, { props: all })) { marks.add(i); if (all) sought.add(i); }
  }
  // Whether the token at `i` is itself compared: in a comparison's operand, or beside an equals sign.
  const compared = (i) => marks.has(i) || isP(i - 1, EQUALS) || isP((T[i].close ?? i) + 1, EQUALS) || (T[i].k === 're' && isP(i + 1, '.') && isId(i + 2, /^(?:test|exec)$/));
  // Whether it sits directly in an array literal, or a set of one, whose items a callback goes through or
  // something is looked for in.
  const inCheckedList = (i) => {
    const list = T[i].up;
    if (!isP(list, '[')) return false;
    const end = isP(list - 1, '(') && isId(list - 2, 'Set') ? T[list - 1].close : T[list].close;
    return isP(end + 1, '.') && (isId(end + 2, WALKS) || isId(end + 2, /^(?:includes|indexOf|has)$/));
  };

  // The assert or expect statement at `i`: { end, wanted, message, items() }, `wanted` the ranges it
  // compares with and `message` those that only say what failed. null where none is there.
  function statement(i) {
    if (!isId(i, /^(?:expect$|assert)/) || isId(i - 1, /^(?:import|def|function)$/) || (isP(i - 1, '.') && !/^(?:self|t)$/.test(T[i - 2]?.v ?? ''))) return null;
    // Python's own assert is a statement, brackets or not.
    if (python && T[i].v === 'assert') {
      const range = [i + 1, exprEnd(i + 1)];
      return { end: range[1] - 1, wanted: [], message: [], items: () => read(range, false) };
    }
    const isExpect = T[i].v === 'expect';
    let open = i + 1;
    while (!isExpect && isP(open, '.') && isId(open + 1)) open += 2;
    if (!isP(open, '(')) return null;
    const args = parts(open), chain = [];
    let end = T[open].close;
    while (isExpect && isP(end + 1, '.') && isId(end + 2)) {
      end += 2;
      if (!isP(end + 1, '(')) continue;
      chain.push([end, T[end + 1].close]);
      end = T[end + 1].close;
    }
    // Node's and unittest's own take what was got, what is wanted and a message, or a condition and a message.
    const own = !isExpect && (T[i].v === 'assert' || isP(i - 1, '.')), says = isId(open - 1, /^(?:assert|ok|ifError|assert(?:True|False|IsNone|IsNotNone))$/);
    const used = own ? args.slice(0, says ? 1 : 2) : args; // cut-ok: the message after them is no output
    const wants = ([a], n) => args.length > 1 && (!own || (!says && (n === 1 || T[a].k === 'str' || T[a].k === 're')));
    return { end, wanted: [...used.filter(wants), ...chain.map(([a, b]) => [a + 2, b])], message: args.slice(used.length), // cut-ok: a list of arguments
      items: () => [...used.flatMap((a, n) => read(a, wants(a, n))), ...chain.flatMap(([a, b]) => read([a, a + 2], false).concat(read([a + 2, b], !isId(a, 'toHaveProperty'))))] };
  }
  // Whether a function of this file makes such a statement, itself or through another it calls.
  function asserts(fn) {
    if (fn.asserts !== undefined) return fn.asserts;
    fn.asserts = false;
    for (let i = fn.body[0]; i < fn.body[1] && !fn.asserts; i++) { const called = calledFn(i); fn.asserts = called ? asserts(called) : !!statement(i); }
    return fn.asserts;
  }

  // The arguments a call hands a parameter.
  const handed = (args, p) => (p.rest ? args.slice(p.arg) : args.slice(p.arg, p.arg + 1)); // cut-ok: a list of arguments
  // Which of a function's parameters it compares with something: itself, an item a loop or a callback takes
  // from it, or a constant set from it.
  function paramsWanted(fn) {
    if (fn.wanted) return fn.wanted;
    const out = fn.wanted = [];
    const take = (names, seen = new Set()) => {
      for (const i of names) {
        const d = resolve(i);
        if (!d || seen.has(d)) continue;
        seen.add(d);
        const p = fn.params.find((x) => x.decl === d), source = d.row?.table ?? d.value;
        if (p) { if (!out.includes(p)) out.push(p); } else if (source && inside(d.from, ...fn.body)) take(namesIn(source), seen);
      }
    };
    const inBody = ([from]) => inside(from, ...fn.body);
    for (const { range, all } of operands) if (inBody(range)) take(namesIn(range, { props: all }));
    for (let i = fn.body[0]; i < fn.body[1]; i++) {
      const wanted = statement(i)?.wanted ?? [];
      if (isP(i + 1, '(')) {
        const args = parts(i + 1);
        if (isHelper(i)) { if (args.length > 2) wanted.push(args.at(-1)); } else if (calledFn(i)) wanted.push(...paramsWanted(calledFn(i)).flatMap((p) => handed(args, p)));
      }
      for (const range of wanted) take(namesIn(range, { all: true }));
    }
    return out;
  }

  const memo = new Map();
  // What the tokens of a range compare. `want`: the range is itself what is wanted, so its strings count.
  // `own`: it stands in the check, where a call's strings count too.
  function read([from, to], want, own = true) {
    const key = `${from} ${to} ${want} ${own}`;
    if (memo.has(key)) return memo.get(key);
    const out = [];
    memo.set(key, out);
    const put = (items) => { for (const x of items) out.push(x); };
    for (let i = from; i < to; i++) {
      const tok = T[i], { line } = tok;
      const quotedKey = tok.k === 'str' && ((isP(i - 1, '[') && isP(i + 1, ']') && (T[i - 2]?.k === 'id' || isP(i - 2, /^[)\]]$/))) || (isP(i + 1, ':') && isP(tok.up, '{') && isP(i - 1, /^[{,]$/) && want));
      const counts = want || compared(i);
      if (quotedKey) put([keyItem(tok.v, line)]);
      else if (tok.k === 'str' && isId(i + 1, 'in')) put([keyItem(tok.v, line)]);
      else if (tok.k === 'str' && /^(?:hasOwn|hasOwnProperty|toHaveProperty)$/.test(T[tok.up - 1]?.v ?? '')) put([keyItem(tok.v, line)]);
      else if (tok.k === 'str' && (counts || inCheckedList(i))) put([isId(tok.up - 1, 'RegExp') ? patternItem(tok.v, line) : { kind: 'text', v: tok.v, line }]);
      else if (tok.k === 're' && (counts || inCheckedList(i))) put([patternItem(tok.v, line)]);
      else if (isHelper(i) && parts(i + 1).length > 1) { put(readHelper(i)); i = T[i + 1].close; }
      else if (statement(i)) { const s = statement(i); put(s.items()); i = s.end; }
      else if (isP(i, /^[[{]$/) && !want && !tok.part && compared(i)) { put(read([i + 1, tok.close], true, own)); i = tok.close; }
      else if (tok.k === 'id') {
        const called = isP(i + 1, '(') || (isP(i + 1, '?.') && isP(i + 2, '('));
        if (isP(i - 1, /^\??\.$/)) {
          if (!called && !BUILT_IN.has(tok.v) && !/^[A-Z][A-Z0-9_]*$/.test(tok.v)) put([{ kind: 'name', v: tok.v, line }]);
        } else if (isP(i + 1, ':') && isP(tok.up, '{') && isP(i - 1, /^[{,]$/)) {
          if (want) put([{ kind: 'name', v: tok.v, line }]);
        } else {
          put(follow(i, counts, called));
          if (own && (want || sought.has(i)) && untold(i, called)) put([{ kind: 'unread', v: tok.v, line }]);
          // Strings handed to a call are not what a followed constant holds, but for one that only joins them.
          if (called && want && !own && !/^(?:String|Array)$/.test(tok.v) && isOpen(i + 1)) { put(read([i + 2, T[i + 1].close], false, own)); i = T[i + 1].close; }
        }
      }
    }
    return out;
  }
  // Whether the wanted name at `i` is given a value nowhere in the file: imported, or a row of a list that is
  // not written out. The parameter of a function is read where the function is called.
  function untold(i, called) {
    const d = resolve(i);
    if (!d) return called ? beside.has(T[i].v) : !KEYWORD.test(T[i].v) && !GLOBAL.test(T[i].v);
    if (!d.row) return false;
    const open = literal(d.row.table[0]);
    return isId(open) && !isId(open, 'Object') && !resolve(open);
  }
  // What the name at `i` stands for, read as the check uses it.
  function follow(i, counts, called) {
    const d = resolve(i);
    if (!d) return [];
    if (d.row) {
      // Of a row whose one field is read, that field. A function it holds is read where it is called.
      const field = d.row.pick === null && isP(i + 1, '.') && isId(i + 2) ? i + 2 : null, runs = called || (field && isP(field + 1, '('));
      return counts || runs ? rowsOf({ ...d.row, pick: field && (runs || !isP(field + 1, '(')) ? T[field].v : d.row.pick }, !runs) : [];
    }
    if (d.value) { const range = inside(i, ...d.value) ? null : partOf(d.value, d.pick); return range ? read(range, counts, false) : []; }
    if (!d.fn || inside(i, ...d.fn.body)) return [];
    const body = [...read(d.fn.body, false, false), ...(counts ? returned(d.fn).flatMap((r) => read(r, true, false)) : [])];
    if (!called || !isP(i + 1, '(')) return body;
    const args = parts(i + 1);
    return [...body, ...paramsWanted(d.fn).flatMap((p) => handed(args, p).flatMap((a) => pickOf(a, p.pick)))];
  }
  // The ranges a function returns.
  const returned = (fn) => (isP(fn.body[0], '{')
    ? T.slice(...fn.body).flatMap((x, n) => { const i = fn.body[0] + n; return isId(i, 'return') && !isP(i - 1, '.') ? [[i + 1, exprEnd(i + 1)]] : []; })
    : [fn.body]);
  // Where the value at `i` is written out: past the names that stand for it, and Object.freeze.
  function literal(i, depth = 0) {
    if (!isId(i) || depth > 9) return i;
    if (isId(i, 'Object') && isId(i + 2, 'freeze') && isP(i + 3, '(')) return literal(i + 4, depth + 1);
    const d = resolve(i), range = d?.value && !inside(i, ...d.value) ? partOf(d.value, d.pick, depth + 1) : null;
    return range ? literal(range[0], depth + 1) : i;
  }
  // The range of a value's part: all of it, a list's item or an object's field. null where it is not written
  // out, undefined where it has no such part.
  function partOf([a, b], pick = null, depth = 0) {
    if (pick === null) return [a, b];
    const open = literal(a, depth), list = typeof pick === 'number';
    if (!isP(open, list ? '[' : '{')) return null;
    return list ? parts(open)[pick] : entries(open).find(([k]) => k.v === pick)?.[1];
  }
  // What a part of a value says, or all the value says where it cannot be taken apart; without `want`, what
  // it compares.
  function pickOf(range, pick, want = true) {
    const part = partOf(range, pick);
    return part === undefined ? [] : read(part ?? range, want);
  }
  function rowsOf({ table: [a, b], pick }, want = true) {
    // `.entries()` of a list gives [index, row].
    if (isId(b - 3, 'entries') && isP(b - 2, '(') && !isId(a, 'Object')) pick = null;
    const open = literal(a);
    if (isId(open, 'Object') && isId(open + 2, /^(?:entries|keys|values)$/) && isP(open + 3, '(')) {
      const how = T[open + 2].v, of = literal(open + 4);
      if (!isP(of, '{')) return [];
      return entries(of).flatMap(([k, v]) => (how === 'values' ? pickOf(v, pick, want) : how === 'keys' || pick === 0 ? (want ? [{ kind: 'text', v: k.v, line: k.line }] : []) : read(v, want)));
    }
    if (!isP(open, '[')) return [];
    return parts(open).flatMap(([from, to]) => (isP(from, '...') ? rowsOf({ table: [from + 1, to], pick }, want) : pickOf([from, to], pick, want)));
  }
  // A check helper's call: its name, what was got, then, with three arguments or more, what is wanted.
  function readHelper(i) {
    const args = parts(i + 1).slice(1);
    return args.flatMap((arg, n) => read(arg, n > 0 && n === args.length - 1));
  }

  // A function of this file that hands its first parameter to a check helper as the check's name.
  const wrappers = new Set();
  for (let size = -1; size !== wrappers.size;) {
    size = wrappers.size;
    for (const { fn } of [...decls.values()].flat()) {
      if (!fn?.params.length || wrappers.has(fn)) continue;
      for (let i = fn.body[0]; i < fn.body[1]; i++) {
        if (!isHelper(i) && !wrappers.has(calledFn(i))) continue;
        const name = parts(i + 1)[0];
        if (name && T.slice(...name).some((x) => x.k === 'id' && x.v === fn.params[0].name)) { wrappers.add(fn); break; }
      }
    }
  }

  // The tokens that are no text of the output: a check's name, an assert's message, what is printed or
  // thrown, and the input the code under test is given.
  const aside = new Uint8Array(T.length);
  T.forEach((tok, i) => {
    const s = statement(i), open = i + 1;
    const ranges = s ? s.message
      : isP(open, '(') && (isHelper(i) || wrappers.has(calledFn(i))) ? parts(open).slice(0, 1) // cut-ok: a list of arguments
        : isP(open, '(') && isId(i, PRINTS) && isP(i - 1, '.') && isId(i - 2, 'console') ? [[open, T[open].close]]
          : isId(i, 'throw') ? [[open, exprEnd(open)]] : [];
    for (const [a, b] of ranges) aside.fill(1, a, b);
  });
  // The names imported from elsewhere, the code under test and node's own: what a call hands one is input.
  const outside = new Set(), modules = new Set();
  const isBeside = (from, to) => T.slice(from, to).some((x) => x.k === 'str' && x.v.startsWith('./'));
  T.forEach((tok, i) => {
    if (!isId(i, 'import')) return;
    if (isP(i + 1, '(')) {
      let eq = isId(i - 1, 'await') ? i - 2 : i - 1;
      if (!isP(eq, '=') || isBeside(i + 1, T[i + 1].close)) return;
      eq--;
      if (isId(eq)) modules.add(T[eq].v);
      else if (isP(eq, '}')) for (const { name } of binds(T[eq].open)) outside.add(name);
      return;
    }
    let from = i + 1;
    while (from < T.length && !isId(from, 'from') && T[from].k !== 'str') from++;
    if (isId(from, 'from') && !isBeside(from, from + 2)) for (let j = i + 1; j < from; j++) if (isId(j)) (isId(j - 1, 'as') && isP(j - 2, '*') ? modules : outside).add(T[j].v);
  });
  // Those taken out of a module by name: `const { decide } = MODULE`.
  T.forEach((tok, i) => { if (isP(i, '}') && isP(i + 1, '=') && isId(i + 2) && modules.has(T[i + 2].v) && isId(tok.open - 1, /^(?:const|let|var)$/)) for (const { name } of binds(tok.open)) outside.add(name); });
  const uses = new Map(); // a parameter -> where it is used
  T.forEach((tok, i) => { const d = tok.k === 'id' && !isP(i - 1, /^\??\.$/) ? resolve(i) : null; if (d && d.at === undefined) uses.set(d, [...(uses.get(d) ?? []), i]); });
  // An argument with a function in it may hold checks of its own.
  const put = ([a, b]) => { if (aside[a] || T.slice(a, b).some((x) => x.k === 'p' && x.v === '=>') || T.slice(a, b).some((x) => x.k === 'id' && x.v === 'function')) return false; aside.fill(1, a, b); return true; };
  T.forEach((tok, i) => {
    if (!isId(i) || !isP(i + 1, '(')) return;
    const called = isP(i - 1, '.') ? isId(i - 2) && !isP(i - 3, /^\??\.$/) && modules.has(T[i - 2].v) : outside.has(tok.v) && !resolve(i);
    // A command handed to a shell, or to a program that compares, may hold what the output is compared with.
    const runs = /^exec(?:Sync)?$/.test(tok.v) || (/^(?:spawn|exec)/.test(tok.v) && T.slice(i + 1, T[i + 1].close).some((x) => x.k === 'str' && COMMANDS.test(x.v)));
    if (called && !runs && !isHelper(i) && !statement(i)) parts(i + 1).forEach(put);
  });
  // So is what a function of this file only passes on to one, or only prints.
  for (let changed = true, round = 0; changed && round < 6; round++) {
    changed = false;
    T.forEach((tok, i) => {
      const fn = isHelper(i) ? null : calledFn(i);
      if (!fn) return;
      parts(i + 1).forEach((arg, n) => {
        const to = fn.params.filter((p) => (p.rest ? n >= p.arg : n === p.arg));
        if (to.length && to.every((p) => (uses.get(p.decl) ?? []).filter((u) => inside(u, ...fn.body)).every((u) => aside[u])) && put(arg)) changed = true;
      });
    });
  }
  // Whether the name at `i` is a field: one read off a value, or the key of an object or a pattern. A method that
  // is called and a constant of a module are none.
  const isField = (i) => isId(i) && (isP(i - 1, /^\??\.$/)
    ? !isP(i + 1, '(') && !/^(?:length|stdout|stderr|prototype|constructor)$/.test(T[i].v) && !isId(i - 2, /^(?:process|import)$/) && !(isId(i - 2) && modules.has(T[i - 2].v))
    : isP(T[i].up, '{') && !T[T[i].up].part && isP(i - 1, /^[{,]$/) && isP(i + 1, /^[:,}=]$/));
  // The sentences, the other texts and the fields written in a range, and every value given to a name it uses.
  const holds = new Map();
  function heldAt([from, to]) {
    const key = `${from} ${to}`;
    if (!holds.has(key)) {
      const near = [], next = new Set();
      for (let i = from; i < to; i++) {
        if (aside[i]) continue;
        if (T[i].k === 'str' || T[i].k === 're') { if (says(T[i].v)) near.push({ kind: SENTENCE.test(T[i].v) ? 'held' : 'word', v: T[i].v, line: T[i].line }); } else if (isField(i)) near.push({ kind: 'word', v: T[i].v, line: T[i].line });
      }
      for (const i of namesIn([from, to], { all: true })) {
        if (aside[i]) continue;
        for (const x of taken.get(T[i].v) ?? []) {
          if (!inside(i, x.from, x.to)) continue;
          for (const k of x.keys) near.push({ kind: 'word', v: T[k].v, line: T[k].line });
          next.add(x.value);
        }
        const d = resolve(i);
        for (const x of !d ? [] : d.at === undefined ? [d] : decls.get(T[i].v).filter((o) => o.from === d.from)) next.add(x.row?.table ?? x.fn?.all ?? x.value);
      }
      next.delete(undefined);
      holds.set(key, { near, next });
    }
    return holds.get(key);
  }
  // Those of these ranges and of all they are followed into.
  function heldIn(ranges) {
    const seen = new Set(), out = [], left = [...ranges];
    while (left.length) {
      const range = left.pop(), key = `${range[0]} ${range[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const { near, next } = heldAt(range);
      for (const x of near) out.push(x);
      left.push(...next);
    }
    return out;
  }

  return {
    // Every check: { from, to } its lines and `items()`.
    checks() {
      const out = [];
      T.forEach((tok, i) => {
        const fn = isHelper(i) ? null : calledFn(i), named = wrappers.has(fn);
        if (!isHelper(i) && !(fn && (named || asserts(fn)))) return;
        const args = parts(i + 1), { close } = T[i + 1];
        if (!args.length) return;
        out.push({ from: tok.line, to: T[close]?.line ?? tok.line, items() {
          const items = fn ? [...follow(i, false, true), ...args.slice(named ? 1 : 0).flatMap((a) => read(a, false))] : readHelper(i);
          const held = heldIn([[args[0][0], close], ...(fn ? [fn.all] : [])]);
          if (saysAny(items)) return [...items, ...held];
          // Nothing read, and a flag set in more than one place: what sets it is not known.
          const flag = !items.length && T.slice(args[0][1], close).some((x, n) => {
            const j = args[0][1] + n, d = isId(j) && !isP(j - 1, /^\??\.$/) ? resolve(j) : null;
            return d?.at !== undefined && !d.fn && decls.get(x.v).filter((o) => o.from === d.from && o.at !== undefined).length > 1;
          });
          // A check whose own helper, from another file, does the comparing: the sentences it hands that helper.
          return [...items, ...held, ...(flag ? [{ kind: 'unread', v: '', line: tok.line }] : []), ...T.slice(args[0][1], close).filter(isSentence).map((x) => ({ kind: 'text', v: x.v, line: x.line }))];
        } });
      });
      return out;
    },
    // Every `expect(…)` and `assert…` statement, the same way.
    statements() {
      const out = [];
      T.forEach((tok, i) => {
        const s = statement(i);
        if (s) out.push({ from: tok.line, to: T[s.end]?.line ?? tok.line, items: () => [...s.items(), ...heldIn([[i + 1, s.end + 1]])] });
      });
      return out;
    },
  };
}

// A shell word with its quotes off, and what the shell puts in left as it is written.
const unquoted = (raw) => raw.replace(/'([^']*)'|"((?:\\[^]|[^"\\])*)"|\\(["'\\$`])/g, (_, single, double, escaped) => single ?? double?.replace(/\\(["\\$`])/g, '$1') ?? escaped);

// What stands right before a word that is compared, which shellOperand reads: the pattern of a grep, one side
// of an equals sign, a quoted part of a glob, and another pattern of the grep before it.
const GREP = /\b[ef]?grep((?:\s+-{1,2}[A-Za-z][\w-]*(?:=\S+|\s+\d+(?=\s))?)*)(?:\s+--\s+|\s+(?!-\w))/g;
const EQUAL = /\s(?:===?|=|!==?)\s+|(?:===?|!==?|=~)\s*/g;
const GLOBBED = /\*(?=["'])/g;
const ALSO = /(?:\s+-[A-Za-z]+)*\s+-[A-Za-z]*e\s+/y;
// A command that compares files, a file's content put into a command, and a file that is written to.
const FILES = /(?<=(?:^|[;&|({!\n]|\b(?:if|then|elif|else|do|while))\s*)(diff|cmp|comm)(?=\s)/g;
const CONTENT = /\$\(\s*(?:(?:cat|head|tail|sort|uniq)\s+(?:-\w+\s+(?:\d+\s+)?)*|<\s*(?!\())/g;
const WRITTEN = /(?<![<>&\d=-])>{1,2}\s*(?=["'$\w/.])/g;
const JQ_PATH = /(?<![\w/$}*.~-])\.[A-Za-z_]\w*(?:(?:\[[^\]]*\])?\.[A-Za-z_]\w*)*(?![\w/])/g;
const SNAKE = /(?<![\w$./{-])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?![\w/(.-])/g;
// The keywords of an `if` or a `case` where a command starts, and the pattern of one of a case's arms.
const SHELL_WORD = /(?<=(?:^|[;&|({)]|\b(?:then|else|do|!))\s*)\b(?:if|then|elif|fi|case|esac)(?=[\s;)&|]|$)/g;
const CASE_ARM = /(?:\bin|;;)\s*\(?((?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s()"';&])+)\)/g;
const SHELL_FN = /^[ \t]*(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/gm;

// A program quoted in a shell check: a quoted text in it, what it compares with an equals sign or a list,
// the calls that look for a text, a pattern or a field, and a pattern it tests with or takes lines by.
const QUOTED = String.raw`"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'`;
const IN_PROGRAM = new RegExp(QUOTED, 'g');
const EQUATED = new RegExp(String.raw`[=!]==?\s*(${QUOTED})|(${QUOTED})\s*[=!]=`, 'g');
const SEEKS = /(?<![\w$])(?:(contains|inside|startswith|endswith|r?index|indices|[lr]trimstr|split|IN|includes|startsWith|endsWith|indexOf|lastIndexOf)|(test|match|capture|scan|splits)|has|hasOwn)\(/g;
const BY_KEY = new RegExp(String.raw`(?<=[\w.)\]?])\[\s*(${QUOTED})\s*\]`, 'g');
const SLASHED = /(?<=^|[\s(!,;&|{}=:~>?[])\/((?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])+)\//g;
const TESTS = /^[a-z]*\.(?:test|exec)\(/;
const TAKES = /\.(?:match|matchAll|search|split|replace|replaceAll)\(\s*$/;
// The commands whose quoted argument is a program, and those that take one only after an option.
const RUNS_PROGRAM = /(?:^|[\s({!/])(?:(?:jq|sed|awk|perl|eval)\s|(?:node|python3?|bash|sh|zsh)\s(?:.*\s)?-\w*[ecp]\s+$)/s;
const JQ_VALUE = /\s--(?:arg|argjson)\s+\S+\s+$/;
const isProgram = ({ before }) => RUNS_PROGRAM.test(before) && !JQ_VALUE.test(before);
// A command that runs a script by its path, `node "$B/queue.mjs" …`: what it is given is input.
const TO_SCRIPT = /^\s*(?:!\s*)?(?:\w+=\S*\s+)*(?:node|bash|sh|python3?)\s+"?\$\{?(\w+)\}?\/[^\s"]*"?\s/;
// What may stand before a command, the words of the shell's own and the common commands, whose name and options
// are no text of the output, and those of them that are given names of variables.
const LEADS = /^(?:!|\{|if|then|elif|else|do|while|until|time|command|exec|[A-Za-z_]\w*\+?=[^]*)$/;
const SETS = /^(?:local|export|declare|typeset|readonly|read|unset|shift)$/;
const TOOLS = /^(?:test|for|case|in|fi|done|esac|return|exit|break|continue|eval|source|trap|wait|kill|sleep|true|false|set|cd|pwd|jq|[ef]?grep|rg|sed|awk|perl|node|python3?|bash|sh|zsh|env|echo|printf|cat|head|tail|sort|uniq|cut|tr|tee|wc|rev|diff|cmp|comm|find|xargs|ls|cp|mv|rm|ln|mkdir|mktemp|touch|chmod|stat|date|basename|dirname|git|seq|paste|timeout)$/;
// The words of jq, JavaScript and Python themselves, in a program quoted in a shell check.
const PROGRAM_WORD = /^(?:and|or|not|null|true|false|if|then|elif|else|end|as|def|reduce|foreach|try|catch|length|keys|empty|const|let|var|function|return|new|typeof|undefined|require|process|console|JSON|import|from|for|in|of|print|BEGIN|END|NR|NF|next)$/;
// A quoted argument that is sed's script, not a file it reads, and a program whose texts need no quotes.
const TO_SED = /(?:^|[\s({!/])sed(?:(?:\s+(?:-[a-zA-Z.]+|''|""))*|\s(?:.*\s)?(?:-\w*e|--expression))[\s=]+$/s;
const UNQUOTED = /(?:^|[\s({!/])(?:sed|perl)\s/;
const isShellSentence = (s) => WORDED.test(s.replace(/%[-\d.]*[a-zA-Z]/g, ''));
// A basic regular expression, where `\(` is special and `|` and `+` are plain, is not read as another kind.
const basicItem = (v, line) => (/\\[|(+?]/.test(v) ? { kind: 'pattern', v, line } : patternItem(v, line));
// What a quoted text in a program says: `…` for a part put in, an escape as the character it stands for.
const programText = (raw) => raw.slice(1, -1).replace(/\\\([^()]*\)|\\([^])/g, (_, c) => (c === undefined ? '…' : c === 'n' || c === 't' ? ' ' : c));

// What a quoted program compares, as [{ kind, v, line }], `line` its first.
function readProgram({ v: code, before }, line) {
  const out = [];
  const at = (m) => line + code.slice(0, m.index).split('\n').length - 1; // cut-ok: only counted
  const textsIn = (s) => [...s.matchAll(IN_PROGRAM)].map((m) => programText(m[0]));
  for (const m of code.matchAll(EQUATED)) out.push({ kind: 'text', v: programText(m[1] ?? m[2]), line: at(m) });
  for (const m of code.matchAll(SEEKS)) {
    const from = m.index + m[0].length, given = textsIn(code.slice(from, literalEnd(code, from - 1))); // cut-ok: the call's own arguments
    if (m[1]) for (const v of given) out.push({ kind: 'text', v, line: at(m) });
    else if (given.length) out.push(m[2] ? patternItem(given[0], at(m)) : keyItem(given[0], at(m)));
  }
  // A list or object it compares with: its texts, and its keys.
  for (const m of code.matchAll(/[=!]=\s*(?=[[{])/g)) {
    const from = m.index + m[0].length, wanted = code.slice(from, literalEnd(code, from)); // cut-ok: the literal alone
    for (const k of wanted.matchAll(IN_PROGRAM)) out.push(/^\s*:/.test(wanted.slice(k.index + k[0].length)) ? keyItem(programText(k[0]), at(m)) : { kind: 'text', v: programText(k[0]), line: at(m) });
    for (const [, v] of wanted.replace(IN_PROGRAM, '""').matchAll(/([A-Za-z_]\w*)\s*:/g)) out.push({ kind: 'name', v, line: at(m) });
  }
  for (const m of code.matchAll(BY_KEY)) out.push(keyItem(programText(m[1]), at(m)));
  if (TO_SED.test(before)) for (const { v, at: index } of sedScript(code)?.patterns ?? []) out.push(basicItem(v, at({ index })));
  const byLine = /(?:^|[\s({!/])(?:awk|perl)\s/.test(before);
  for (const m of code.matchAll(SLASHED)) if (byLine || TESTS.test(code.slice(m.index + m[0].length)) || TAKES.test(code.slice(0, m.index))) out.push(patternItem(m[1], at(m))); // cut-ok: only tested
  return out;
}

// Reads one shell file's checks: { from, to } each one's lines and `items()` what it compares.
function shellChecks(source, defs) {
  const lines = source.split('\n');
  const lineAt = (at) => source.slice(0, at).split('\n').length; // cut-ok: only counted
  // A function's body is read again for each check that calls it: each code once here.
  const lexed = new Map(), wordsAt = new Map();
  const lex = (code) => { if (!lexed.has(code)) lexed.set(code, shellLex(code)); return lexed.get(code); };
  // The file's own functions, each with its body and the line that starts on.
  const fns = new Map();
  for (const m of source.matchAll(SHELL_FN)) {
    const from = m.index + m[0].length;
    fns.set(m[1], { body: source.slice(from, shellClose(source, from)), line: lineAt(from) }); // cut-ok: a function's own body
  }
  const helpers = new Set(defs);
  for (let size = -1; size !== helpers.size;) {
    size = helpers.size;
    for (const [name, { body }] of fns) if (new RegExp(`(?:^|[\\s;{])(?:${[...helpers].join('|') || '(?!)'})\\s+"\\$\\{?1\\}?`).test(body)) helpers.add(name);
  }
  const variables = new Set([...source.matchAll(/(?:^|;)\s*(?:(?:local|export)\s+)?([A-Za-z_]\w*)=/gm)].map((m) => m[1]));
  // The values the file gives a variable:assigned a quoted text, or a `for` loop's words.
  const values = new Map();
  const valuesOf = (name) => { if (!values.has(name)) values.set(name, readValues(name)); return values.get(name); };
  const readValues = (name) => [
    ...[...source.matchAll(new RegExp(`(?:^|[\\s;])${name}=(?=["'\\w/.-]|\\$')`, 'g'))].map((m) => ({ raw: shellOperand(source, m.index + m[0].length), line: lineAt(m.index + 1) })).filter((v) => v.raw !== null),
    ...[...source.matchAll(new RegExp(`(?:^|[\\s;])for\\s+${name}\\s+in\\s([^]*?)(?:;|\\n)\\s*do\\b`, 'g'))].flatMap((m) => shellWords(m[1].replace(/\\\n/g, '  ')).map((raw) => ({ raw, line: lineAt(m.index + 1 + m[0].indexOf(raw)) }))),
  ];
  // What is compared at `line`, by each word: its text, or, for a variable alone, the values it is given.
  const compare = (raw, line, item) => {
    const alone = /^"?\$\{?([A-Za-z_]\w*)\}?"?$/.exec(raw);
    if (!alone) return [item(shellText(raw), line)];
    const given = valuesOf(alone[1]);
    return given.length || setBy(alone[1], line) ? given.map((v) => item(shellText(v.raw), v.line)) : [{ kind: 'unread', v: alone[1], line }];
  };
  const text = (v, line) => ({ kind: 'text', v, line });
  // Where each variable is set from a command, or from the exit code of the one before: { row, col }.
  const setAt = new Map();
  lines.forEach((l, row) => {
    for (const m of l.matchAll(/(?<=^|[\s;({])([A-Za-z_]\w*)=(?="?(?:`|\$\?)|"[^"]*\$\(|\$\()/g)) setAt.set(m[1], [...(setAt.get(m[1]) ?? []), { row, col: m.index }]);
  });
  // The command that last set `name` at or before `line`: { code, line }, or null.
  function setBy(name, line) {
    const at = setAt.get(name)?.findLast(({ row }) => row < line);
    if (!at) return null;
    let { row } = at;
    const before = lines[row].slice(0, at.col); // cut-ok: the command that ran before it
    if (/^\w+="?\$\?/.test(lines[row].slice(at.col))) return before.trim() || !row ? { code: before, line: row + 1 } : { code: lines[row - 1], line: row };
    let code = lines[row].slice(at.col);
    while (row + 1 < lines.length && row < at.row + 50 && shellOpen(code)) code += `\n${lines[++row]}`;
    return { code, line: at.row + 1 };
  }
  // Each line with its quoted parts and comments blanked, for its keywords and operators.
  const bare = lines.map((l) => l.replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (q) => '_'.repeat(q.length)).replace(/(?<=^|\s)#.*$/, ''));
  const between = (a, b) => (a.row === b.row ? lines[a.row].slice(a.col, b.col) : [lines[a.row].slice(a.col), ...lines.slice(a.row + 1, b.row), lines[b.row].slice(0, b.col)].join('\n')); // cut-ok: code between two keywords
  // The code that decides whether the command at `row`, `col` runs: the conditions before it on its own
  // line, or, where none leads to it, those of the `if` or the arms of the `case` around it. -> [{ code, line }]
  function decidedBy(row, col) {
    let first = row;
    while (first > 0 && /(?:&&|\|\|?|\\)\s*$/.test(bare[first - 1])) first--;
    const out = [{ code: between({ row: first, col: 0 }, { row, col }), line: first + 1 }];
    if (!/(?:^|[;{)]|\b(?:then|else|do))\s*$/.test(bare[row].slice(0, col))) return out; // cut-ok: only tested
    let depth = 0, then = null;
    for (let r = row; r >= Math.max(0, row - 200) && (r === row || !/^\}/.test(bare[r])); r--) {
      for (const m of [...bare[r].matchAll(SHELL_WORD)].reverse()) {
        if (r === row && m.index >= col) continue;
        const at = { row: r, col: m.index }, word = m[0];
        if (word === 'fi' || word === 'esac') depth++;
        else if (depth) depth -= word === 'if' || word === 'case' ? 1 : 0;
        else if (word === 'then') then = at;
        else if (word === 'case') return [...out, { code: between(at, { row, col }), line: r + 1 }];
        else {
          if (then) out.push({ code: between(at, then), line: r + 1 });
          then = null;
          if (word === 'if') return out;
        }
      }
    }
    return out;
  }
  // The variables that hold the test's own directory, whose scripts may do the comparing.
  const ownDirs = new Set(lines.filter((l) => /\$\{?(?:0|BASH_SOURCE)/.test(l) && !l.includes('/..')).flatMap((l) => [...l.matchAll(/(?:^|[\s;])(\w+)=/g)].map((m) => m[1])));
  // What stands before a check's name, and before the command it runs.
  const NAMED = new RegExp(`(?:^|[\\s;{(])(?:${['ok', ...helpers].join('|')})\\s+$`);
  const CHECKS = new RegExp(`(?:^|[\\s;{(])(?:${[...helpers].join('|') || '(?!)'})\\s+(?:"(?:\\\\.|[^"\\\\])*"|'[^']*')\\s+$`);
  // The texts a quoted string holds: itself, unless it is a program or a script's argument, those quoted in
  // it, and a program's own words.
  function heldString(s, line) {
    const script = TO_SCRIPT.exec(s.before);
    if (script && !ownDirs.has(script[1]) && !script[0].includes('/tests/')) return [];
    const program = isProgram(s) || CHECKS.test(s.before), sed = TO_SED.test(s.before) ? sedScript(s.v) : null;
    const found = sed ? [...sed.patterns, ...sed.puts].map((x) => x.v) : [...s.v.matchAll(IN_PROGRAM)].map((m) => programText(m[0]));
    if (program && !sed) found.push(...[...s.v.matchAll(SLASHED)].map((m) => m[1]));
    // All of a program that could not be read and whose texts need no quotes, so that its check is named.
    if (!program || (!sed && !found.length && UNQUOTED.test(s.before))) found.push(s.v);
    // The words of a program outside its quotes: its fields, whatever takes them.
    if (program && !sed) for (const [v] of s.v.replace(IN_PROGRAM, '""').matchAll(/(?<![\w$…])[\p{L}_]\w+(?!\w|\s*\()/gu)) if (!PROGRAM_WORD.test(v) && !TOOLS.test(v)) found.push(v);
    return found.filter(says).map((v) => ({ kind: isShellSentence(v) ? 'held' : 'word', v, line }));
  }
  // The words of every command in shell code, `field D-2 state`, less the commands themselves, their options,
  // the names of checks and what the quoted strings above already give.
  function wordsIn(code, line) {
    const key = `${line} ${code}`, out = wordsAt.get(key) ?? [];
    if (wordsAt.has(key)) return out;
    wordsAt.set(key, out);
    for (const w of lex(code).words) {
      const first = w.said.findIndex((x) => !LEADS.test(x)), given = first < 0 ? [] : w.said.slice(first), [tool] = given; // cut-ok: the words before it
      let { v } = w;
      if (tool === undefined) {
        if (!/^[A-Za-z_]\w*\+?=/.test(v)) continue;
        v = v.replace(/^\w+\+?=/, '');
      } else if (given.length === 1 && (tool === 'ok' || helpers.has(tool))) continue;
      else if (SETS.test(tool)) { if (!/=/.test(v)) continue; v = v.replace(/^\w+\+?=/, ''); } else if ((TOOLS.test(tool) || tool === '[' || tool === '[[') && (v.startsWith('-') || (tool === 'for' && given.length < 3) || (tool === 'jq' && v.startsWith('.')))) continue;
      if (says(v) && !/\s/.test(v)) out.push({ kind: 'word', v, line: line + code.slice(0, w.at).split('\n').length - 1 }); // cut-ok: only counted
    }
    return out;
  }
  // The quoted texts in shell code, less the names its checks are given and what the commands `listed` print.
  const isListed = (s, listed) => listed.some((c) => s.at >= c.from && s.at < c.to) && printedBy(s.before);
  const heldIn = (code, line, listed = []) => lex(code).strings.filter((s) => !NAMED.test(s.before) && !isListed(s, listed)).flatMap((s) => heldString(s, line + code.slice(0, s.at).split('\n').length - 1)); // cut-ok: only counted
  // The path at the start of `code`, written the one way.
  const oneWay = (s) => s.replace(/\$\{(\w+)\}/g, '$$$1');
  const pathOf = (code) => oneWay(unquoted(shellWords(code)[0] ?? ''));
  // What the test writes to each file: path -> [{ said, line }], `said` null where it is not written out.
  let writes = null;
  function writesTo(path) {
    if (writes) return writes.get(path) ?? [];
    writes = new Map();
    for (const { from, to, body } of lex(source).cmds) {
      const code = source.slice(from, to);
      for (const m of code.matchAll(WRITTEN)) {
        const file = pathOf(code.slice(m.index + m[0].length));
        writes.set(file, [...(writes.get(file) ?? []), { said: printedBy(code) ?? (body !== undefined && /^[\s{]*cat\b/.test(code) ? [body] : null), line: lineAt(from) }]);
      }
    }
    return writesTo(path);
  }
  // Whether a command other than one that compares, prints or writes a file is given it: it is an input.
  const givenOn = (path) => lines.some((l) => oneWay(l).replace(/\b(?:diff|cmp|comm)\b[^;&|]*|(?:\b(?:cat|head|tail|sort|uniq)\s|\$\(\s*<)[^;&|)]+|>{1,2}\s*[^\s;&|]+/g, '').split(path).slice(1).some((after) => !/^[\w./-]/.test(after)));
  // The texts of the file at the start of `code`, `held` where it is an input too: null where the test does
  // not write them out, [] for a function's own parameter, which is read where the function is called.
  function contentOf(code) {
    const path = pathOf(code), written = writesTo(path);
    if (/\$[1-9@*]/.test(path)) return [];
    if (!written.length || written.some((w) => !w.said)) return null;
    const kind = givenOn(path) ? 'held' : 'text';
    return written.flatMap((w) => w.said.map((v) => ({ kind, v, line: w.line })));
  }
  // The texts of the files that diff, cmp and comm compare in shell code, `unread` where neither has any.
  const filesCompared = (code, line) => [...code.matchAll(FILES)].filter((m) => !fns.has(m[1])).flatMap((m) => {
    const operands = shellWords(code.slice(m.index + m[0].length)).filter((w) => !/^(?:-|\d?>|<(?!\())/.test(w)).slice(0, 2); // cut-ok: its two operands
    const read = operands.map((w) => (w.startsWith('<(') ? null : contentOf(w)));
    return !operands.length || read.some(Boolean) ? read.flatMap((x) => x ?? []) : [{ kind: 'unread', v: '', line: line + code.slice(0, m.index).split('\n').length - 1 }]; // cut-ok: only counted
  });
  // The comparisons in shell code whose first line is `line`, in the commands that set the variables it
  // reads, and in the functions of the file it calls.
  function readCode(code, line, seen = new Set()) {
    const out = [];
    for (const m of code.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
      const set = setBy(m[1], line + code.slice(0, m.index).split('\n').length - 1), key = `${m[1]}=${set?.line}`; // cut-ok: only counted
      if (set && !seen.has(key)) { seen.add(key); out.push(...readCode(set.code, set.line, seen)); }
    }
    // The plain patterns of a `case`.
    if (/\bcase\s/.test(code)) for (const m of code.matchAll(CASE_ARM)) for (const [, quoted, plain] of m[1].matchAll(/("(?:\\.|[^"\\])*"|'[^']*')|([^"'*|]+)/g)) out.push(text(shellText(quoted ?? plain), line));
    const at = (m) => line + code.slice(0, m.index).split('\n').length - 1; // cut-ok: only counted
    for (const m of code.matchAll(GREP)) {
      const item = /\s-\w*F|--fixed-strings/.test(m[1]) ? text : basicItem;
      let from = m.index + m[0].length;
      for (let raw = shellOperand(code, from); raw !== null;) {
        out.push(...compare(raw, at(m), item));
        ALSO.lastIndex = from + raw.length;
        const more = ALSO.test(code);
        from = ALSO.lastIndex;
        raw = more ? shellOperand(code, from) : null;
      }
    }
    for (const m of code.matchAll(EQUAL)) {
      const raw = shellOperand(code, m.index + m[0].length);
      if (raw === null || /^[[{]./.test(raw)) continue;
      out.push(...compare(raw, at(m), text));
      const file = /^"?\$\(\s*(?:cat\s+|<\s*(?!\())/.exec(raw);
      if (file && !contentOf(raw.slice(file[0].length))) out.push({ kind: 'unread', v: '', line: at(m) });
    }
    for (const m of code.matchAll(CONTENT)) out.push(...(contentOf(code.slice(m.index + m[0].length)) ?? []));
    out.push(...filesCompared(code, line));
    // What a printf or an echo prints, where that is put into a command.
    const printed = lex(code).cmds.filter((c) => c.sub && !pipedOn(code, c) && printedBy(code.slice(c.from, c.to)));
    for (const c of printed) for (const v of printedBy(code.slice(c.from, c.to))) out.push(text(v, at({ index: c.from })));
    for (const s of lex(code).strings) {
      out.push(...readProgram(s, at({ index: s.at })));
      if (CHECKS.test(s.before)) out.push(...readCode(s.v, at({ index: s.at }), seen));
    }
    out.push(...heldIn(code, line, printed), ...wordsIn(code, line));
    for (const m of code.matchAll(/\$\{?([A-Za-z_]\w*)/g)) {
      if (seen.has(`=${m[1]}`)) continue;
      seen.add(`=${m[1]}`);
      for (const v of valuesOf(m[1])) if (!v.raw.includes('$(')) out.push(...heldString({ v: shellText(v.raw), before: '' }, v.line));
    }
    for (const m of code.matchAll(GLOBBED)) {
      const raw = shellOperand(code, m.index + 1);
      if (raw !== null && code[m.index + 1 + raw.length] === '*') out.push(...compare(raw, at(m), text));
    }
    for (const m of code.matchAll(JQ_PATH)) for (const [n] of m[0].replace(/\[[^\]]*\]/g, '').matchAll(/\w+/g)) out.push({ kind: 'name', v: n, line: at(m) });
    // Not the file's own functions and variables.
    for (const m of code.matchAll(SNAKE)) if (!fns.has(m[0]) && !variables.has(m[0])) out.push({ kind: 'name', v: m[0], line: at(m) });
    for (const m of code.matchAll(/(?:^|[\s;|&(!])([A-Za-z_]\w*)(?=[\s;)]|$)/gm)) {
      const fn = fns.get(m[1]);
      if (!fn || defs.has(m[1])) continue;
      const args = shellWords(code.slice(m.index + m[0].length));
      // A function that compares one of its arguments: the sentences it is handed.
      if (/(?:grep|=)[^\n]*\$\{?[1-9@*]/.test(fn.body)) {
        for (const raw of args) if (/\p{L}\s+\S*\p{L}/u.test(raw)) out.push(...compare(raw, at(m), text));
      }
      // One that compares files: those it is handed.
      if (/\$\{?[1-9]/.test(fn.body)) out.push(...filesCompared(fn.body.replace(/\$\{?([1-9])\}?/g, (whole, n) => (args[n - 1] ? unquoted(args[n - 1]) : whole)), fn.line));
      if (!seen.has(m[1])) { seen.add(m[1]); out.push(...readCode(fn.body, fn.line, seen)); }
    }
    return out;
  }
  const call = new RegExp(`(?:^|[\\s;&|({])(${[...helpers].join('|') || '(?!)'})(?=\\s+["'$])`, 'g');
  const out = [];
  let last = { from: 0, to: 0 }; // the check before, whose quoted command may run over this line
  lines.forEach((l, row) => {
    if (/^\s*#/.test(l)) return;
    for (const m of l.matchAll(call)) {
      // A name inside a quoted command is a function that command calls, not a check of its own.
      if (shellOpen([...(row < last.to ? lines.slice(last.from - 1, row) : []), l.slice(0, m.index)].join('\n'))) continue; // cut-ok: only scanned for quotes
      const start = m.index + m[0].length;
      const words = shellWords([l.slice(start), ...lines.slice(row + 1, row + 200)].join('\n')).slice(1);
      let to = row, held = l.slice(start);
      while (to + 1 < lines.length && shellOpen(held)) held += `\n${lines[++to]}`;
      // A function of the file around a check helper, unless it runs its argument: what it compares itself,
      // and the sentences it is handed.
      const around = defs.has(m[1]) ? null : fns.get(m[1]);
      last = { from: row + 1, to: to + 1 };
      out.push({ from: row + 1, to: to + 1, items: () => {
        if (around && !/\beval\b/.test(around.body)) {
          return [...words.filter((raw) => /\p{L}\s+\S*\p{L}/u.test(raw)).flatMap((raw) => compare(raw, row + 1, text)), ...readCode(`: ${words.join(' ')}`, row + 1), ...readCode(around.body, around.line)];
        }
        const wanted = words.length > 1 ? words.at(-1) : null;
        const run = wanted ? words.slice(0, -1) : words, stored = /^"?\$\{?([A-Za-z_]\w*)\}?"?$/.exec(run.length === 1 ? run[0] : '');
        // A command written in full, held in a variable, or, with none given, what leads to the helper's line.
        const code = !words.length ? decidedBy(row, m.index)
          : [{ code: run.length > 1 ? run.join(' ') : unquoted(run[0]), line: row + 1 }, ...(stored ? valuesOf(stored[1]).map((v) => ({ code: unquoted(v.raw), line: v.line })) : [])];
        const items = [...(wanted ? compare(wanted, row + 1, text) : []), ...code.flatMap((c) => readCode(c.code, c.line, new Set(stored ? [`=${stored[1]}`] : [])))];
        // Of several arguments the first may be what was got, not a command.
        if (run.length > 1) items.push(...wordsIn(`: ${run[0]}`, row + 1).filter((x) => !TOOLS.test(x.v) && !fns.has(x.v)));
        if (saysAny(items)) return items;
        // A function of another file may do the comparing: the sentences it is handed.
        return [...items, ...(words.length ? code : []).flatMap((c) => heldIn(c.code, c.line)).filter((x) => x.kind === 'held').map((x) => text(x.v, x.line))];
      } });
    }
  });
  return out;
}
// Where the shell function whose body starts at `from` closes: its brace, those in quotes and comments
// passed over. The body's first line where none does.
function shellClose(src, from) {
  let quote = null, depth = 0;
  for (let i = from; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\' && quote !== "'") i++;
    else if (quote) { if (ch === quote) quote = null; } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#' && /\s/.test(src[i - 1])) { while (i + 1 < src.length && src[i + 1] !== '\n') i++; } else if (ch === '{') depth++;
    else if (ch === '}' && --depth < 0) return i;
  }
  const eol = src.indexOf('\n', from);
  return eol < 0 ? src.length : eol;
}
// The end of the bracketed literal, or the call's arguments, that opens at `from`.
function literalEnd(src, from) {
  const next = new RegExp(`${QUOTED}|[[{(]|[\\]})]`, 'g');
  next.lastIndex = from;
  let depth = 0;
  for (let m = next.exec(src); m; m = next.exec(src)) {
    if (/^[[{(]/.test(m[0])) depth++;
    else if (/^[\]})]/.test(m[0]) && --depth === 0) return next.lastIndex;
  }
  return src.length;
}
// Whether the shell command so far goes on to the next line: a backslash at its end, or an open quote.
function shellOpen(src) {
  let quote = null;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '\\' && quote !== "'") { if (i === src.length - 1) return true; i++; } else if (quote) { if (src[i] === quote) quote = null; } else if (src[i] === '"' || src[i] === "'") quote = src[i];
  }
  return quote !== null;
}

const SHELL = (file, text) => ['.sh', '.bash', '.bats'].includes(extname(file)) || /^#!.*\b(?:ba|z)?sh\b/.test(text);

// Something a person could get wrong: a letter outside the plain values every test compares with.
const SAYS = (s) => /\p{L}/u.test(s.replace(/\b(?:true|false|null|undefined|NaN)\b/g, ''));
const flat = (s) => s.replace(/\s+/g, ' ').trim();
// A text's words alone, as the same text can be quoted and escaped in two ways.
const wordsOf = (s) => ` ${s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
const WORDY = /[\p{L}\p{N}_]/u;

// Whether `ticket` gives a text, in whole words: `held` is not given by "withheld".
function givenIn(ticket, part) {
  for (let at = ticket.indexOf(part); at >= 0; at = ticket.indexOf(part, at + 1)) {
    const end = at + part.length;
    if (!(WORDY.test(part[0]) && WORDY.test(ticket[at - 1] ?? '')) && !(WORDY.test(part.at(-1)) && WORDY.test(ticket[end] ?? ''))) return true;
  }
  return false;
}

// What the checks a PR added or changed compare, less what `ticket` already gives. `diff`, `defs` and
// `texts` are findChecks'. -> { texts, patterns, names, held?, words?, why? }: held and words the sentences and
// the other words those checks hold in a form not known to compare them, why the checks they stand in, those that compare a text from outside
// their file, and each file where no such check could be read
export function comparedTexts({ diff, defs, texts }, ticket) {
  const found = { text: new Set(), pattern: new Set(), name: new Set(), word: new Set() };
  const helpers = helpersIn(defs);
  const files = [...changedAt(diff)].filter(([file]) => Object.hasOwn(texts, file)), unread = [], open = [];
  for (const [file, at] of files) {
    let read = 0;
    const source = String(texts[file]);
    const js = SHELL(file, source) ? null : sourceReader(source, helpers, extname(file) === '.py');
    const changed = new Set(at);
    for (const check of js ? [...js.checks(), ...js.statements()] : shellChecks(source, helpers)) {
      const own = at.some((n) => n >= check.from && n <= check.to);
      const items = check.items().filter((x) => own || changed.has(x.line));
      if (own || items.length) read++;
      for (const { kind, v } of items) {
        if (Object.hasOwn(found, kind)) found[kind].add(v);
        else open.push({ file, line: check.from, kind, v });
      }
    }
    if (!read) unread.push(file);
  }
  const given = flat(ticket);
  const unsaid = (s) => SAYS(s) && !s.split('…').map(flat).every((part) => !part || givenIn(given, part));
  // The checks with a comparison whose text is not in their file, or a sentence that is not listed.
  const listed = [...found.text, ...found.pattern].map(wordsOf).join('\n'), lost = new Map(), lines = new Map();
  for (const { file, line, kind, v } of open) {
    if (kind === 'held' && !lost.has(v)) lost.set(v, unsaid(v) && !listed.includes(wordsOf(v)));
    if (kind === 'unread' || lost.get(v)) lines.set(file, (lines.get(file) ?? new Set()).add(line));
  }
  const words = [...found.word].filter((v) => unsaid(v) && !found.text.has(v) && !found.pattern.has(v) && !found.name.has(v));
  // One with a space, `* one`, stands with the sentences.
  const held = [...[...lost].flatMap(([v, is]) => (is ? [v] : [])), ...words.filter((v) => /\s/.test(v))], single = words.filter((v) => !/\s/.test(v));
  const unsure = [...lines].filter(([file]) => !unread.includes(file)).map(([file, at]) => `${file}:${[...at].join(',')}`);
  const why = [
    ...(files.length && !unread.length ? [] : [`no check the PR added or changed in ${unread.join(', ') || 'its hidden tests'} could be read for the texts it compares`]),
    ...(unsure.length ? [`these checks may compare a text that could not be read: ${unsure.join(' ')}`] : []),
  ].join('; ');
  return {
    texts: [...found.text].filter(unsaid),
    patterns: [...found.pattern].filter((p) => SAYS(p.replace(/\\[a-zA-Z]/g, '')) && !givenIn(given, p)),
    names: [...found.name].filter((n) => SAYS(n) && !givenIn(given, n)),
    ...(held.length ? { held } : {}),
    ...(single.length ? { words: single } : {}),
    ...(why ? { why } : {}),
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
// tests compare. '' where the task records neither. A command for a directory goes through with-lock.sh,
// the one form a Claude run's settings allow it in; `direct` is for a run that has no such script.
export function testNotes({ test_commands: commands = [], compared = null }, { direct = false } = {}) {
  const { texts = [], patterns = [], names = [], held = [], words = [] } = compared ?? {};
  const list = (title, items) => (items.length ? [`${title}\n\n${items.map((x) => `- ${code(x)}`).join('\n')}`] : []);
  const command = ({ dir, cmd }) => (dir === '.' ? code(cmd) : direct ? `${code(cmd)}, run from ${code(dir)}` : code(`~/.claude/desk/bin/with-lock.sh test --cwd ${dir} -- ${cmd}`));
  const parts = [
    ...(commands.length ? [`Run tests only like this, with the test files to run after it:\n\n${commands.map((c) => `- ${command(c)}`).join('\n')}\n\nAny other form is refused, such as running a test file with \`node\` or \`bash\` yourself.`] : []),
    ...list('The work is checked by tests you cannot see. They compare with these exact texts, which the ticket does not give. `…` stands for a part that varies, and one text may join several values:', texts),
    ...list('They look for these regular expressions, some to be present and some absent:', patterns),
    ...list('They also hold these texts. Each is either compared with the output or only an input to a test:', held),
    ...(names.length ? [`They read these names, mostly fields of the output or of a record, a few the tests' own: ${names.map(code).join(', ')}.`] : []),
    ...(words.length ? [`They also hold these words. Each is a field they read, a value they compare, or only an input to a test: ${words.map(code).join(', ')}.`] : []),
  ];
  return parts.length ? `## How this is tested\n\n${parts.join('\n\n')}` : '';
}
