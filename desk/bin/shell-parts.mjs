// A shell command split at its operators, read as bash reads quotes, escapes, comments and `$( )`.
//
//   import { shellParts } from './shell-parts.mjs'
//   shellParts(cmd) -> { parts: [{ text, op, redirects }], last, expands, subshell }
//
// `op` is the operator before a part (null for the first) and `redirects` whether it holds a redirection
// other than one of stdout and stderr into each other (`2>&1`). `last` is an operator with nothing after
// it, as in `cmd &`. `expands` is whether the command holds a substitution or a here-document, which is
// not read into: what is inside `$( )` splits nothing. `subshell` is whether it holds a parenthesis of
// any other kind. A quote after `$$` or `\$` is misread as an ANSI-C string, so a caller that lets a
// command run on this reading refuses one with `$'` or a backslash in it.
export function shellParts(command) {
  const s = String(command ?? '');
  const parts = [];
  let text = '', op = null, redirects = false, quote = null, depth = 0, expands = false, subshell = false;
  const end = (next) => {
    if (text.trim()) { parts.push({ text: text.trim(), op, redirects }); op = next; } else if (parts.length) op ??= next;
    text = ''; redirects = false;
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\\' && quote !== "'") { i += 1; text += s[i] === '\n' ? ' ' : c + (s[i] ?? ''); continue; }
    if (quote) {
      if (quote === '"' && (c === '`' || (c === '$' && s[i + 1] === '('))) expands = true;
      if (c === quote[0]) quote = null;
      text += c;
      continue;
    }
    // "'$" is an ANSI-C string, in which a backslash escapes.
    if (c === "'" || c === '"') { quote = c === "'" && s[i - 1] === '$' ? "'$" : c; text += c; continue; }
    if (c === '#' && (i === 0 || /[\s;&|()]/.test(s[i - 1]))) { while (i + 1 < s.length && s[i + 1] !== '\n') i += 1; continue; }
    if (c === '`') expands = true;
    if (c === '(') {
      const opens = /[$<>]/.test(s[i - 1] ?? '');
      if (opens) expands = true;
      if (s[i - 1] !== '$' && !depth) subshell = true;
      if (opens || depth) depth += 1;
    } else if (c === ')' && depth) depth -= 1;
    if (depth) { text += c; continue; }
    if (c === '<' || c === '>') {
      if (c === '<' && s[i + 1] === '<') expands = true;
      if (!/(?:^|\s)[12]>&[12](?:[\s;&|]|$)/.test(s.slice(Math.max(0, i - 2), i + 4))) redirects = true;
    }
    if (c === '&' && (/[<>]/.test(s[i - 1] ?? '') || s[i + 1] === '>')) { text += c; continue; }
    if (c === '|' || c === '&' || c === ';' || c === '\n' || c === '\r') {
      const two = `${c}${s[i + 1] ?? ''}`;
      const long = two === '&&' || two === '||' || two === '|&';
      if (long) i += 1;
      end(c === '\n' || c === '\r' ? ';' : two === '|&' ? '|' : long ? two : c);
      continue;
    }
    text += c;
  }
  end(null);
  return { parts, last: op, expands, subshell };
}
