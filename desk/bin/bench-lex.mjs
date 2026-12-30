// A test file's tokens, for bench-texts.mjs: JavaScript and TypeScript, and near enough Python. No
// parser: it only has to tell strings, regular expressions, names and brackets apart, and a line it reads
// wrongly spoils that line alone.
const ESCAPES = { n: '\n', t: '\t', r: '\r', 0: '\0' };
const unescape = (s) => s.replace(/\\(?:u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([^]))/g,
  (_, a, b, c, d) => (d === undefined ? String.fromCodePoint(parseInt(a ?? b ?? c, 16)) : ESCAPES[d] ?? d));

const ID = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUMBER = /\d[\w.]*/y;
const OPERATOR = /[=!]==?|\?\.(?!\d)|=>|&&|\|\||\?\?|\.\.\./y;
const TRIPLE = /("""|''')([^]*?)\1/y;
// What a `/` after it starts a regular expression, not a division.
const BEFORE_REGEX = /^(?:return|typeof|case|in|of|do|else|await|yield)$/;
const at = (re, src, i) => { re.lastIndex = i; return re.exec(src); };

// -> [{ k: 'str' | 're' | 'id' | 'num' | 'p', v, line, up }], `up` the index of the bracket it sits
// directly in, -1 for none. An opening bracket has its `close` index, a closing one its `open`. A
// template's text comes first, `…` for each part put in, then each of those parts as a `{` group with
// `part` set.
export function lexSource(src, python = false) {
  const toks = [];
  let line = 1, up = -1;
  const push = (k, v) => { toks.push({ k, v, line, up }); return toks.at(-1); };
  const lines = (s) => { for (const ch of s) if (ch === '\n') line++; };
  const open = (v) => { push('p', v); up = toks.length - 1; };
  function close(v) {
    const from = up;
    if (from >= 0) up = toks[from].up;
    const tok = push('p', v);
    if (from >= 0) { tok.open = from; toks[from].close = toks.length - 1; }
  }
  // Reads from `i` to the end, or, in a template, to the brace that closes the part put in.
  function scan(i, inner) {
    let depth = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '\n') { line++; i++; continue; }
      if (/\s/.test(ch)) { i++; continue; }
      if (python ? ch === '#' : src.startsWith('//', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
      if (!python && src.startsWith('/*', i)) { const e = src.indexOf('*/', i + 2), to = e < 0 ? src.length : e + 2; lines(src.slice(i, to)); i = to; continue; }
      const triple = python && at(TRIPLE, src, i);
      if (triple) { push('str', triple[2]); lines(triple[0]); i += triple[0].length; continue; }
      if (ch === "'" || ch === '"') {
        let e = i + 1;
        while (e < src.length && src[e] !== ch && src[e] !== '\n') e += src[e] === '\\' ? 2 : 1;
        const text = unescape(src.slice(i + 1, e));
        const f = python && /[fF]/.test(src[i - 1] ?? '');
        push('str', f ? text.replace(/\{[^{}]*\}/g, '…') : text);
        lines(src.slice(i, e));
        i = src[e] === ch ? e + 1 : e;
        continue;
      }
      if (ch === '`' && !python) { i = template(i + 1); continue; }
      const last = toks.at(-1);
      if (ch === '/' && !python && (!last || (last.k === 'p' && !/^[)\]]$/.test(last.v)) || (last.k === 'id' && BEFORE_REGEX.test(last.v)))) {
        let e = i + 1, set = false;
        while (e < src.length && src[e] !== '\n' && (set || src[e] !== '/')) {
          if (src[e] === '\\') e++;
          else if (src[e] === '[') set = true;
          else if (src[e] === ']') set = false;
          e++;
        }
        push('re', src.slice(i + 1, e));
        i = src[e] === '/' ? e + 1 : e;
        while (/[a-z]/.test(src[i] ?? '')) i++;
        continue;
      }
      const id = at(ID, src, i);
      if (id) {
        i += id[0].length;
        // A Python string's prefix is no name.
        if (!(python && /^[rbfu]{1,2}$/i.test(id[0]) && /["']/.test(src[i] ?? ''))) push('id', id[0]);
        continue;
      }
      const number = at(NUMBER, src, i);
      if (number) { push('num', number[0]); i += number[0].length; continue; }
      if (/[([{]/.test(ch)) { depth++; open(ch); i++; continue; }
      if (/[)\]}]/.test(ch)) {
        close(ch);
        i++;
        if (inner && --depth < 0) return i;
        continue;
      }
      const op = at(OPERATOR, src, i)?.[0] ?? ch;
      push('p', op);
      i += op.length;
    }
    return i;
  }
  // A template from just past its opening quote. -> just past its closing one
  function template(i) {
    const tok = push('str', '');
    const parts = [''];
    while (i < src.length && src[i] !== '`') {
      if (src[i] === '\\') { parts[parts.length - 1] += src.slice(i, i + 2); lines(src.slice(i, i + 2)); i += 2; continue; } // cut-ok: the rest is added next
      if (src.startsWith('${', i)) { open('{'); toks.at(-1).part = true; i = scan(i + 2, true); parts.push(''); continue; }
      if (src[i] === '\n') line++;
      parts[parts.length - 1] += src[i++];
    }
    tok.v = parts.map(unescape).join('…');
    return i + 1;
  }
  scan(0, false);
  // A bracket never closed holds the rest.
  for (const tok of toks) if (tok.k === 'p' && /^[([{]$/.test(tok.v)) tok.close ??= toks.length;
  return toks;
}

const INSERTED = /\$\{[^}]*\}|\$\w+|\$[@*#?]/y;
const HEREDOC = /<<-?\s*(["']?)([A-Za-z_]\w*)\1/y;
// What `$'…'`, a printf format and `echo -e` make of their escapes.
const ansi = (s) => s.replace(/\\(?:x([0-9a-fA-F]{1,2})|([0-7]{1,3})|([^]))/g, (_, hex, octal, c) => (c === undefined ? String.fromCodePoint(parseInt(hex ?? octal, hex ? 16 : 8)) : ESCAPES[c] ?? c));

// Reads shell code from `i`: `commands` to its end, or `segment` one part of a word. `strings`, `words`
// and `cmds` gather what shellLex gives.
function shellLexer(src, i = 0) {
  const strings = [], cmds = [], heredocs = [], words = [];
  // Reads commands up to the bracket `closer`, or to the end. `sub`: their output is put into another command.
  function commands(closer, sub = false) {
    let start = i, said = [], word = null, sent = false, past = 0; // `past`: the end of a `${…}` being read
    const put = (v, at) => strings.push({ v, at, before: src.slice(start, at) });
    const add = (v, from = i) => { word ??= { v: '', at: from }; word.v += v; };
    const flush = () => { if (word && !sent) { words.push({ ...word, said }); said = [...said, word.v]; } if (word) sent = false; word = null; };
    const done = (body) => { flush(); said = []; sent = false; cmds.push({ from: start, to: i, sub, body }); };
    while (i < src.length) {
      const ch = src[i], here = ch === '<' && src[i - 1] !== '<' && src[i + 2] !== '<' && at(HEREDOC, src, i);
      if (ch === closer) break;
      if (ch === '\\') { if (src[i + 1] !== '\n') add(src[i + 1] ?? ''); i += 2; }
      else if (ch === "'" || ch === '"' || src.startsWith("$'", i)) { const from = i, v = segment(); put(v, from); add(v, from); }
      else if (ch === '(') { const into = /[$<>]/.test(src[i - 1] ?? ''); if (src[i - 1] === '$') add('…'); else { flush(); sent = false; } i++; commands(')', into); i++; }
      else if (ch === '#' && /\s/.test(src[i - 1] ?? ' ')) { while (i < src.length && src[i] !== '\n') i++; }
      else if (here) { flush(); heredocs.push({ end: here[2], before: src.slice(start, i) }); i += here[0].length; }
      else if (ch === '\n' && heredocs.length) {
        const { end, before } = heredocs.shift(), rest = src.slice(i + 1), stop = new RegExp(`^\\t*${end}$`, 'm').exec(rest), body = rest.slice(0, stop?.index);
        strings.push({ v: body, at: i + 1, before });
        done(body);
        i += stop ? stop.index + stop[0].length + 1 : rest.length + 1;
        start = i;
      } else {
        const inserted = ch === '$' && i >= past && at(INSERTED, src, i);
        if (/[;|&\n]/.test(ch) && i >= past) { done(); start = i + 1; }
        else if (inserted) { add('…'); past = i + inserted[0].length; }
        else if (i >= past && /[\s<>)]/.test(ch)) { flush(); if (/[<>]/.test(ch)) sent = true; }
        else if (i >= past && !src.startsWith('$(', i)) add(ch);
        i++;
      }
    }
    done();
  }
  // Reads a double-quoted string from its opening quote. -> its text
  function doubled() {
    let v = '';
    for (i++; i < src.length && src[i] !== '"';) {
      const put = src[i] === '$' && at(INSERTED, src, i);
      if (src[i] === '\\') { const next = src[i + 1] ?? ''; v += /["\\$`]/.test(next) ? next : next === '\n' ? '' : `\\${next}`; i += 2; }
      else if (src.startsWith('$(', i)) { i += 2; commands(')', true); i++; v += '…'; }
      else if (put) { i += put[0].length; v += '…'; }
      else v += src[i++];
    }
    i++;
    return v;
  }
  // Reads one part of a word: a quoted string, `$'…'`, what the shell puts in, or a character. -> its text
  function segment() {
    const ch = src[i], put = ch === '$' && at(INSERTED, src, i);
    if (ch === '"') return doubled();
    if (ch === "'") { const from = i + 1, e = src.indexOf("'", from); i = e < 0 ? src.length + 1 : e + 1; return src.slice(from, e < 0 ? src.length : e); }
    if (src.startsWith("$'", i)) {
      const from = i += 2;
      while (i < src.length && src[i] !== "'") i += src[i] === '\\' ? 2 : 1;
      return ansi(src.slice(from, i++));
    }
    if (/^[$<>]\(/.test(src.slice(i, i + 2))) { i += 2; commands(')', true); i++; return '…'; } // cut-ok: only tested
    if (put) { i += put[0].length; return '…'; }
    if (ch === '\\') { i += 2; return src[i - 1] === '\n' ? '' : src[i - 1] ?? ''; }
    i++;
    return ch;
  }
  return { strings, cmds, words, commands, segment, at: () => i };
}

const DEFAULT = /\$\{\w+:?[-=+]([^}"'$`]+)\}/g;
// What shell code holds, inside `$(…)` too -> { strings, words, cmds }:
//   strings  every quoted string, a heredoc's body and a `${x:-default}` too, as { v, at, before }: its text with
//            the shell's quoting off and `…` for each part put in, where it starts, and its command up to there
//   words    every word of every command, bare or quoted, as { v, at, said }: its text, where it starts, and the
//            words of its command before it. Where a command is sent, `>file`, is none
//   cmds     every command, as { from, to, sub, body }: where it stands, whether its output is put into another
//            command by `$(…)` or `<(…)`, and the heredoc it is given
export function shellLex(src) {
  const { strings, words, cmds, commands } = shellLexer(src);
  commands(null);
  for (const m of src.matchAll(DEFAULT)) strings.push({ v: m[1], at: m.index, before: '' });
  return { strings, words, cmds };
}

// A raw shell word's text: its quoting off, and `…` for each part the shell puts in.
export function shellText(raw) {
  const lexer = shellLexer(raw);
  let v = '';
  while (lexer.at() < raw.length) v += lexer.segment();
  return v;
}

// The words of the shell command at the start of `src`, up to where it ends, at the bracket that closes the
// `$(…)` around it too. -> [raw word]
export function shellWords(src) {
  const words = [], lexer = shellLexer(src);
  let cur = null, depth = 0;
  for (let i = 0; i < src.length; i = lexer.at()) {
    const ch = src[i], goesOn = ch === '\\' && src[i + 1] === '\n';
    if (/[\n;&|]/.test(ch) || (ch === '#' && cur === null) || (ch === ')' && !depth)) break;
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    lexer.segment();
    if (goesOn) continue;
    if (/\s/.test(ch)) { if (cur !== null) words.push(cur); cur = null; } else cur = (cur ?? '') + src.slice(i, lexer.at());
  }
  if (cur !== null) words.push(cur);
  return words;
}

// The raw word a comparison is given at `i`: a quoted string, past any `$(…)` in it and joined to a `$'…'`
// after it, a `$(…)`, or plain characters up to a space, a quote or a bracket. null for none, or for a quote
// that is never closed or belongs to a string around this code.
export function shellOperand(src, i) {
  if (!/["']/.test(src[i]) && !/^\$['(]/.test(src.slice(i, i + 2))) return at(PLAIN, src, i)?.[0] ?? null; // cut-ok: only tested
  const lexer = shellLexer(src, i);
  let joins = true;
  while (joins) {
    const coded = src.startsWith("$'", lexer.at());
    lexer.segment();
    joins = src.startsWith("$'", lexer.at()) || (coded && /["']/.test(src[lexer.at()] ?? ''));
  }
  return lexer.at() > src.length ? null : src.slice(i, lexer.at());
}
const PLAIN = /(?!\\["'])[^\s"'|;&()]+/y;

const PRINTS = /^[\s{!]*(?:(?:if|then|elif|else|do|while|until|time|command)\s+|[^\s()"'$]+\)\s*)*(printf|echo)(?=\s)/;
// The commands that only pick or reorder what they are piped, so that it is still what was printed.
const FILTERS = /^\|\s*(?:sort|uniq|tr|cut|head|tail|sed|awk|cat|tee|rev|tac|paste|fold|column)\b/;
// What the printf or echo at the start of a command prints -> [text], or null where it is neither.
export function printedBy(code) {
  const m = PRINTS.exec(code);
  if (!m) return null;
  // Less where it is sent: `>file`, or `>` and the word after it.
  const args = shellWords(code.slice(m[0].length)).filter((w, i, all) => !/^\d?[<>](?!\()/.test(w) && !/^\d?[<>]+$/.test(all[i - 1] ?? '')).map(shellText);
  if (m[1] === 'printf') {
    if (args[0] === '--') args.shift();
    const [format = '', ...rest] = args;
    return [ansi(format).replace(/%(?:(%)|[-+ #0-9.*]*[a-zA-Z])/g, (_, percent) => percent ?? '…'), ...rest];
  }
  let decode = false;
  while (/^-[neE]+$/.test(args[0] ?? '')) decode = /e/.test(args.shift()) || decode;
  const said = args.join(' ');
  return [decode ? ansi(said) : said];
}
// Whether what the command that ends at `to` prints is handed to one that makes something else of it.
export const pipedOn = (src, { to }) => src[to] === '|' && src[to + 1] !== '|' && !FILTERS.test(src.slice(to));

// What a sed script takes lines by or looks for in a substitution, whatever its delimiter, and the texts it
// puts in -> { patterns, puts } of [{ v, at }]. null for a script that cannot be read to its end.
export function sedScript(code) {
  const patterns = [], puts = [];
  let i = 0;
  // Reads to the next `d`. In a pattern, one in `[…]` does not end it, nor does one after a backslash.
  function until(d, pattern) {
    const from = i;
    let v = '', set = false;
    for (; i < code.length && (set || code[i] !== d); i++) {
      if (code[i] === '\\' && !set) { i++; v += code[i] === d ? d : `\\${code[i] ?? ''}`; continue; }
      if (pattern && !set && code[i] === '[') {
        const open = /^\[\^?\]?/.exec(code.slice(i))[0]; // cut-ok: only its first characters
        set = code.indexOf(']', i + open.length) > 0;
        v += open;
        i += open.length - 1;
        continue;
      }
      if (code[i] === ']') set = false;
      v += code[i];
    }
    if (i >= code.length) return false;
    i++;
    (pattern ? patterns : puts).push({ v, at: from });
    return true;
  }
  const toEnd = (stop) => { const from = i; while (i < code.length && !stop.test(code[i])) i += code[i] === '\\' ? 2 : 1; return code.slice(from, i); };
  while (i < code.length) {
    const ch = code[i++];
    if (ch === '/') { if (!until('/', true)) return null; } else if (ch === '\\' && /\S/.test(code[i] ?? '')) { if (!until(code[i++], true)) return null; } else if (ch === 's' || ch === 'y') {
      const d = code[i++];
      if (!d || /[\w\s\\]/.test(d) || !until(d, ch === 's') || !until(d, false)) return null;
      while (/[gpIiMmEe\d]/.test(code[i] ?? '')) i++;
    } else if (/[aic]/.test(ch)) puts.push({ at: i, v: toEnd(/\n/).replace(/^\s*\\?\s*/, '') });
    else if (ch === '#') toEnd(/\n/);
    else if (/[rwbt:]/.test(ch)) toEnd(/[\n;}]/);
    else if (!/[\s;{}!,$~+\d…pdDgGhHnNPqQxlz=IM]/.test(ch)) return null;
  }
  return { patterns, puts };
}
