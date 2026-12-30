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
const HEREDOC = /<<-?\s*(["']?)(\w+)\1/y;

// Every quoted string in shell code, those inside `$(…)` too -> [{ v, at, before }]: its text with the
// shell's quoting off and `…` for each part put in, where it starts, and its command up to there. A
// heredoc's body is one.
export function shellStrings(src) {
  const out = [];
  const heredocs = [];
  let i = 0;
  // Reads commands up to the bracket `closer`, or to the end.
  function commands(closer) {
    let start = i;
    const put = (v, at) => out.push({ v, at, before: src.slice(start, at) });
    while (i < src.length) {
      const ch = src[i], here = ch === '<' && src[i - 1] !== '<' && src[i + 2] !== '<' && at(HEREDOC, src, i);
      if (ch === closer) return;
      if (ch === '\\') i += 2;
      else if (ch === "'") { const from = i, e = src.indexOf("'", i + 1); i = e < 0 ? src.length : e + 1; put(src.slice(from + 1, e < 0 ? src.length : e), from); }
      else if (ch === '"') { const from = i; put(doubled(), from); }
      else if (ch === '(') { i++; commands(')'); i++; }
      else if (ch === '#' && /\s/.test(src[i - 1] ?? ' ')) { while (i < src.length && src[i] !== '\n') i++; }
      else if (here) { heredocs.push({ end: here[2], before: src.slice(start, i) }); i += here[0].length; }
      else if (ch === '\n' && heredocs.length) {
        const { end, before } = heredocs.shift(), rest = src.slice(i + 1), stop = new RegExp(`^\\t*${end}$`, 'm').exec(rest);
        out.push({ v: rest.slice(0, stop?.index), at: i + 1, before });
        i += stop ? stop.index + stop[0].length + 1 : rest.length + 1;
        start = i;
      } else { i++; if (/[;|&\n]/.test(ch)) start = i; }
    }
  }
  // Reads a double-quoted string from its opening quote. -> its text
  function doubled() {
    let v = '';
    for (i++; i < src.length && src[i] !== '"';) {
      const put = src[i] === '$' && at(INSERTED, src, i);
      if (src[i] === '\\') { const next = src[i + 1] ?? ''; v += /["\\$`]/.test(next) ? next : next === '\n' ? '' : `\\${next}`; i += 2; }
      else if (src.startsWith('$(', i)) { i += 2; commands(')'); i++; v += '…'; }
      else if (put) { i += put[0].length; v += '…'; }
      else v += src[i++];
    }
    i++;
    return v;
  }
  commands(null);
  return out;
}
