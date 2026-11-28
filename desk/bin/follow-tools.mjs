// The follow-step checker's tools (follow-steps.mjs): which tool names the running Claude Code has,
// and the read-only search commands its Bash may run.
//
// Tools. A tool name granted that the build does not have (Glob and Grep, in builds whose file search
// goes through Bash) is no tool at all: the checker cannot use it and nothing says so. So before a
// checker is granted a tool, `claudeTools` asks the running claude for its tool list (the `tools` of a
// stream-json session's init line, read and the session stopped), cached per `claude --version` under
// <state>/follow/tools.json. `followGrants` keeps the names it has; one it lacks is a desk finding,
// replaced by its Bash equivalent (FOLLOW_TOOLS), never dropped.
//
// Search. The checker's Bash may run rg, grep, find, ls, cat, head, tail, wc and jq, alone or piped
// into each other, on paths under its directories only. Claude Code's Bash rules match a command's
// prefix, not its arguments, so this is a PreToolUse hook on Bash (`hook`), the one place a command's
// paths can be checked: it allows a search that passes `searchVerdict` and denies one that does not,
// and leaves any other command to the session's rules. With no allow rule for these commands, a build
// that ran no hook would refuse them all: it fails closed.
//
//   node follow-tools.mjs hook --dir <dir>… [--creds <dir>]   < the PreToolUse hook's JSON
//   node follow-tools.mjs probe <claude>                      the tool names, as a JSON array
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The tool names a checker is granted, each with the Bash commands that stand in for it in a build
// without it. Bash has none: it is the floor.
export const FOLLOW_TOOLS = { Read: 'cat, head and tail', Bash: null };

export const SEARCH_COMMANDS = ['rg', 'grep', 'find', 'ls', 'cat', 'head', 'tail', 'wc', 'jq'];
// Flags that write, run a command, follow a symlink out of the checked paths or never end. A single
// letter is matched inside a cluster of short flags (`-rR`); a word is matched whole, or before `=`.
const REFUSED = {
  find: { words: ['-delete', '-exec', '-execdir', '-ok', '-okdir', '-fprint', '-fprint0', '-fprintf', '-fls', '-follow', '-L'], letters: '' },
  rg: { words: ['--pre', '--pre-glob', '--hostname-bin', '--follow', '--search-zip'], letters: 'Lz' },
  grep: { words: ['--dereference-recursive'], letters: 'R' },
  tail: { words: ['--follow'], letters: 'fF' },
  jq: { words: [], letters: 'L' },
};
// A jq filter may not read the environment or load a module from outside the checked paths.
const JQ_REFUSED = /\$ENV\b|\benv\b|\bimport\b|\binclude\b|\$__prog_name\b/;

// Splits a command into pipeline segments of words, as sh would, or -> { why } for anything beyond
// words, quotes and `|`: a variable, a substitution, a redirection (but `2>/dev/null`), a list, a
// subshell, a brace expansion or a comment.
export function splitCommand(command) {
  const s = String(command ?? '');
  const segs = [[]];
  let word = null;
  const end = () => { if (word !== null) segs[segs.length - 1].push(word); word = null; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'") {
      const k = s.indexOf("'", i + 1);
      if (k < 0) return { why: 'an unclosed quote' };
      word = (word ?? '') + s.slice(i + 1, k); i = k; continue;
    }
    if (c === '"') {
      let v = '';
      let k = i + 1;
      for (; k < s.length && s[k] !== '"'; k++) {
        if (s[k] === '$' || s[k] === '`') return { why: 'a variable or substitution' };
        if (s[k] === '\\' && '"\\$`\n'.includes(s[k + 1])) k++;
        v += s[k];
      }
      if (k >= s.length) return { why: 'an unclosed quote' };
      word = (word ?? '') + v; i = k; continue;
    }
    if (c === '\\') { if (i + 1 >= s.length || s[i + 1] === '\n') return { why: 'a line continuation' }; word = (word ?? '') + s[++i]; continue; }
    if (c === ' ' || c === '\t') { end(); continue; }
    if (c === '2' && word === null && s.startsWith('2>/dev/null', i) && /^(?:[ \t|]|$)/.test(s.slice(i + 11, i + 12))) { i += 10; continue; }
    if (c === '|') {
      if (s[i + 1] === '|') return { why: 'a list (||)' };
      end(); if (!segs[segs.length - 1].length) return { why: 'an empty pipeline segment' };
      segs.push([]); continue;
    }
    if (c === '#' && word === null) return { why: 'a comment' };
    if ('$`'.includes(c)) return { why: 'a variable or substitution' };
    if ('<>'.includes(c)) return { why: 'a redirection' };
    if (';&\n\r'.includes(c)) return { why: 'more than one command' };
    if ('()'.includes(c)) return { why: 'a subshell' };
    if ('{}'.includes(c)) return { why: 'a brace expansion' };
    word = (word ?? '') + c;
  }
  end();
  if (!segs[segs.length - 1].length) return { why: 'an empty pipeline segment' };
  return { segs };
}

// Whether `p` is `dir` or under it.
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
// `p` with its symlinks resolved as far as it exists: the real path of its deepest existing ancestor,
// with the rest appended.
function real(p) {
  let head = p;
  const rest = [];
  for (;;) {
    try { return join(realpathSync(head), ...rest); } catch { /* not there: try its parent */ }
    const up = dirname(head);
    if (up === head) return p;
    rest.unshift(head.slice(up.length).replace(/^[/\\]/, ''));
    head = up;
  }
}

// Why a word that may be a path is outside the checked paths, or null when it is inside. Every operand
// is taken as a possible path, so a pattern beginning with / or holding a `..` segment is refused too.
function pathWhy(w, { scope, creds, cwd, home }) {
  if (w === '' || w === '-') return null;
  if (/^~[^/]/.test(w)) return `${w}: another user's home`;
  const abs = resolve(cwd, w.startsWith('~') ? home + w.slice(1) : w);
  if (w.split(/[/\\]/).includes('..')) return `${w}: a .. segment`;
  const r = real(abs);
  if (creds && (under(abs, creds) || under(r, real(creds)))) return `${w}: the repo's credentials directory`;
  if (!inScope(abs, scope)) return `${w}: outside ${scope.join(', ')}`;
  return null;
}
// Whether `abs` is under one of `scope`, both as written (or against the directory's real path, as a
// shell's directory is) and with symlinks resolved.
const inScope = (abs, scope) => scope.some((d) => { const rd = real(d); return (under(abs, d) || under(abs, rd)) && under(real(abs), rd); });

// Whether `command` is a read-only search under `dirs` (the checker's directories and its repo):
// null when its first word is not a search command (the session's rules decide it), else { ok: true }
// or { ok: false, why }.
export function searchVerdict(command, { dirs, creds = null, cwd = process.cwd(), home = homedir() }) {
  const first = String(command ?? '').trimStart().match(/^[^\s|;&<>()$`'"\\]+/)?.[0];
  if (!SEARCH_COMMANDS.includes(first)) return null;
  const split = splitCommand(command);
  if (split.why) return { ok: false, why: `${split.why}: a search here is words, quotes and | only` };
  const scope = dirs.map((d) => resolve(d));
  const ctx = { scope, creds: creds ? resolve(creds) : null, cwd: resolve(cwd), home };
  if (!inScope(ctx.cwd, scope)) return { ok: false, why: `the shell's directory ${ctx.cwd} is outside ${scope.join(', ')}` };
  for (const [cmd, ...args] of split.segs) {
    if (!SEARCH_COMMANDS.includes(cmd)) return { ok: false, why: `${cmd} is not a read-only search command (${SEARCH_COMMANDS.join(', ')})` };
    const bad = REFUSED[cmd] ?? { words: [], letters: '' };
    for (const a of args) {
      if (a.startsWith('-') && a !== '-') {
        if (cmd === 'jq' && JQ_REFUSED.test(a)) return { ok: false, why: 'a jq filter may not read the environment or load a module' };
        const name = a.split('=')[0];
        if (bad.words.includes(name) || (!a.startsWith('--') && [...a.slice(1)].some((l) => bad.letters.includes(l)))) return { ok: false, why: `${cmd} ${name} writes, runs a command, follows a link or never ends` };
        const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : a.match(/[/~].*$/)?.[0];
        const why = value != null && /[/~]/.test(value) ? pathWhy(value, ctx) : null;
        if (why) return { ok: false, why };
        continue;
      }
      if (cmd === 'jq' && JQ_REFUSED.test(a)) return { ok: false, why: 'a jq filter may not read the environment or load a module' };
      const why = pathWhy(a, ctx);
      if (why) return { ok: false, why };
    }
  }
  return { ok: true };
}

// The PreToolUse hook's answer for its stdin `input`, as the JSON to print, or '' for no decision.
export function hookAnswer(input, { dirs, creds = null }) {
  let d;
  try { d = JSON.parse(input); } catch { return ''; }
  if (d?.tool_name !== 'Bash') return '';
  const v = searchVerdict(d.tool_input?.command, { dirs, creds, cwd: d.cwd || process.cwd() });
  if (!v) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: v.ok ? 'allow' : 'deny',
    permissionDecisionReason: v.ok ? `a read-only search under ${dirs.join(', ')}` : `refused: ${v.why}` } });
}

// The settings that run the hook, for the checker's settings file.
const shq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
export function searchHook({ dirs, creds = null, node = process.execPath }) {
  const self = fileURLToPath(import.meta.url);
  const args = [node, self, 'hook', ...dirs.flatMap((d) => ['--dir', d]), ...(creds ? ['--creds', creds] : [])];
  return { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: args.map(shq).join(' '), timeout: 10 }] }] };
}

// ---- which tools the running claude has ---------------------------------------------------------
// -> the tool names `claude` starts with, or null when it could not say. Cached per version under
// <state>/follow/tools.json; a failed probe is not cached, so the next checker asks again.
export function claudeTools({ state, claude = 'claude', env = process.env, probe = runProbe }) {
  const v = spawnSync(claude, ['--version'], { env, encoding: 'utf8', timeout: 30_000 });
  const version = v.status === 0 ? String(v.stdout).trim() : null;
  const file = join(state, 'follow', 'tools.json');
  if (version) {
    try { const c = JSON.parse(readFileSync(file, 'utf8')); if (c.version === version && Array.isArray(c.tools)) return { version, tools: c.tools }; } catch { /* none cached */ }
  }
  const tools = probe({ claude, env });
  if (version && tools) {
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify({ version, tools })}\n`); } catch { /* asked again next time */ }
  }
  return { version, tools };
}

function runProbe({ claude, env }) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'probe', claude], { env, encoding: 'utf8', timeout: 90_000 });
  try { const t = JSON.parse(String(r.stdout).trim()); return Array.isArray(t) ? t.map(String) : null; } catch { return null; }
}

// What a checker is granted from the names the running claude has (`tools`, null when unknown):
// { grant: names to grant, missing: [{ tool, instead }] }, a name it lacks, or could not confirm, with
// the Bash commands that stand in for it.
export function followGrants(tools) {
  const grant = [];
  const missing = [];
  for (const [tool, instead] of Object.entries(FOLLOW_TOOLS)) {
    if (Array.isArray(tools) && tools.includes(tool)) grant.push(tool);
    else missing.push({ tool, instead });
  }
  return { grant, missing };
}

// ---- CLI ---------------------------------------------------------------------------------------
const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'hook') {
    const dirs = [];
    let creds = null;
    for (let i = 0; i < rest.length; i += 2) {
      if (rest[i] === '--dir') dirs.push(rest[i + 1]);
      else if (rest[i] === '--creds') creds = rest[i + 1];
    }
    let input = '';
    try { input = readFileSync(0, 'utf8'); } catch { /* no input: no decision */ }
    const out = dirs.length ? hookAnswer(input, { dirs, creds }) : '';
    if (out) process.stdout.write(`${out}\n`);
  } else if (cmd === 'probe' && rest[0]) {
    // The init line comes before the first request; the session is stopped once it is read.
    const child = spawn(rest[0], ['-p', 'Reply ok.', '--output-format', 'stream-json', '--verbose', '--max-turns', '1',
      '--setting-sources', '', '--strict-mcp-config', '--permission-mode', 'dontAsk'], { stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '';
    let done = false;
    const stop = setTimeout(() => { child.kill('SIGKILL'); process.exit(1); }, 60_000);
    child.stdout.on('data', (b) => {
      buf += b;
      for (let k; !done && (k = buf.indexOf('\n')) >= 0; buf = buf.slice(k + 1)) {
        let d; try { d = JSON.parse(buf.slice(0, k)); } catch { continue; }
        if (d?.type === 'system' && d.subtype === 'init' && Array.isArray(d.tools)) {
          done = true; clearTimeout(stop); child.kill('SIGTERM');
          process.stdout.write(`${JSON.stringify(d.tools)}\n`);
        }
      }
    });
    child.on('error', () => process.exit(1));
    child.on('close', () => { clearTimeout(stop); process.exit(done ? 0 : 1); });
  } else {
    console.error('usage: follow-tools.mjs hook --dir <dir>… [--creds <dir>] | probe <claude>');
    process.exit(2);
  }
}
