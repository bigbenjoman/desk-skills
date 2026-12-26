// The tool calls a worker log (claude's stream-json) shows refused or ending in error, read once for
// phase0-report.mjs's denial counts and levers-trips.mjs's trips.
//
//   import { toolOutcomes, bashCalls, codexCalls } from './log-tool-calls.mjs'
//   toolOutcomes(text) -> [{ line, session, tool, input, denied, exit, text }]
//   bashCalls(text)    -> [{ line, session, command, exit }], every Bash call with a result, 0 when it
//                         did not error, null when it was refused
//   codexCalls(text)   -> bashCalls narrowed to the review's Codex seat calls: desk-codex finder and
//                         refuter, and codex-exec.mjs review
//   codexReviews(text) -> [{ seat, vendor, login, n }], each Codex review call, desk-codex's or codex-exec.mjs review's
//   waitCalls(text)    -> [{ line, session, kind }], each desk-wait, ps, tail or TaskStop call
//   deskReads(text)    -> [{ session, bytes }], per start, the desk skill file bytes Read before its first edit
//   startOpener()      -> (event) => the start that event opens, or null
//   shellCommands(cmd) -> [[word, …]], one shell command's simple commands
//   gitPushArgs(words) -> the words after `push` in a git push, else null
import { CODEX_PROBE_PROMPT } from './prompt-openings.mjs';

export const DENIED = /Permission to use \S+.*\bdenied\b/;
const EXIT = /^Exit code (\d+)/;
export const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => x?.text ?? '').join('\n') : '');
const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// The tool results in one parsed log event, as [{ id, failed, text }]: `failed` is the tool's own
// is_error, `text` its output as the tool returned it (decoded, not as the log escapes it).
export const resultsIn = (d) => (d?.type === 'user' && Array.isArray(d.message?.content) ? d.message.content : [])
  .filter((c) => c?.type === 'tool_result').map((c) => ({ id: c.tool_use_id ?? null, failed: !!c.is_error, text: textOf(c.content) }));

// Every tool result in a log's text, in order, through resultsIn. Lines that are not JSON are skipped.
export function toolResults(text) {
  const out = [];
  for (const raw of String(text ?? '').split('\n')) {
    if (!raw.includes('tool_result')) continue;
    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    out.push(...resultsIn(d));
  }
  return out;
}

// Every tool call's outcome in a stream-json log, in order, once per tool_use id: a permission_denied
// event, or a tool result. `line` is the 1-based line it is on, `session` the start that line is in,
// `at` when it came back, as the log writes it, or null, `sub` whether a subagent made the call,
// `body` the result's text (null for a permission_denied event), `error` whether it errored and
// `denied` whether it was refused.
export function outcomes(text) {
  const out = [];
  const calls = new Map();
  const seen = new Set();
  let session = null;
  String(text ?? '').split('\n').forEach((raw, i) => {
    let d;
    try { d = JSON.parse(raw); } catch { return; }
    if (d?.type === 'system' && d.subtype === 'init') { session = d.session_id ?? null; return; }
    const push = (id, tool, o) => {
      if (id && seen.has(id)) return;
      if (id) seen.add(id);
      const c = calls.get(id);
      out.push({ line: i + 1, session, at: d.timestamp ?? null, sub: !!d.parent_tool_use_id, tool: tool ?? c?.name ?? null, input: c?.input ?? null, ...o });
    };
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) if (c?.type === 'tool_use') calls.set(c.id, { name: c.name, input: c.input });
    } else if (d?.type === 'system' && d.subtype === 'permission_denied') {
      push(d.tool_use_id, d.tool_name, { error: true, denied: true, body: null });
    } else {
      for (const { id, failed, text: body } of resultsIn(d)) push(id, null, { error: failed, denied: failed && DENIED.test(body), body });
    }
  });
  return out;
}

// Each call refused (a permission_denied event, or an errored result whose text says denied) or ending
// in a non-zero exit, in order, once per tool_use id, with the 1-based line its outcome is on and the
// session of the start that line is in. `text` is the result's first line after any `Exit code` line.
export function toolOutcomes(text) {
  const out = [];
  for (const { line, session, tool, input, error, denied, body } of outcomes(text)) {
    if (denied) { out.push({ line, session, tool, input, denied: true, exit: null, text: body == null ? null : firstLine(body) }); continue; }
    const m = error ? EXIT.exec(body.trim()) : null;
    if (m && Number(m[1]) !== 0) out.push({ line, session, tool, input, denied: false, exit: Number(m[1]), text: firstLine(body.trim().split('\n').slice(1).join('\n')) });
  }
  return out;
}

// Every Bash call that has a result, in order, once per tool_use id, with the 1-based line of its
// result: `exit` is the result's `Exit code` (0 for one that did not error), null for a refused call or
// an error with no exit code.
export function bashCalls(text) {
  return outcomes(text).filter((o) => o.tool === 'Bash').map(({ line, session, input, error, denied, body }) => {
    const m = error && !denied ? EXIT.exec(body.trim()) : null;
    return { line, session, command: String(input?.command ?? ''), exit: !error ? 0 : m ? Number(m[1]) : null };
  });
}

// The tools that write files.
export const WRITE_TOOLS = Object.freeze(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

// Reads a worker log's events in order and returns, for each that opens a start, that start:
// { session, init }, `init` its first init event, filled in when it comes and null until then. A start
// opens at its desk_spawn line: its session may then print several init events, or none (a Codex build,
// a start that died at once). A log with no desk_spawn line has a start per init event.
export function startOpener() {
  let cur = null;
  return (d) => {
    if (d?.type === 'desk_spawn') return (cur = { session: d.session ?? null, init: null, spawned: true });
    if (d?.type !== 'system' || d.subtype !== 'init') return null;
    const session = d.session_id ?? null;
    if (cur?.spawned && !cur.init) { Object.assign(cur, { session: session ?? cur.session, init: d }); return null; }
    if (cur?.spawned && cur.session === session) return null;
    return (cur = { session, init: d, spawned: false });
  };
}

// Per start (startOpener), in order, the bytes of desk skill files (a path under a
// `skills/desk-<name>/` directory outside the start's own working directory, so a desk-skills
// worktree's sources do not count) the worker Read before its first write, counted from each Read's
// result text: [{ session, bytes }], `bytes` null for a start with no init event.
const DESK_SKILL_FILE = /\/skills\/desk-[^/]+\//;
const isDeskSkillFile = (path, cwd) => DESK_SKILL_FILE.test(path) && !(cwd && path.startsWith(`${cwd.replace(/\/$/, '')}/`));
export function deskReads(text) {
  const out = [];
  const reads = new Map();
  const opens = startOpener();
  let cur = null;
  for (const raw of String(text ?? '').split('\n')) {
    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    const start = opens(d);
    if (start) { cur = { start, bytes: 0, edited: false }; out.push(cur); continue; }
    if (!cur || cur.edited) continue;
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        if (c?.type !== 'tool_use') continue;
        if (WRITE_TOOLS.includes(c.name)) { cur.edited = true; break; }
        if (c.name === 'Read' && isDeskSkillFile(String(c.input?.file_path ?? ''), cur.start.init?.cwd)) reads.set(c.id, cur);
      }
    } else {
      for (const { id, failed, text: body } of resultsIn(d)) {
        if (reads.get(id) === cur && !failed) cur.bytes += Buffer.byteLength(body);
      }
    }
  }
  return out.map(({ start, bytes }) => ({ session: start.session, bytes: start.init ? bytes : null }));
}

// A shell command as its simple commands, each a list of words with the quotes taken off, cut at each
// unquoted ;, &, |, parenthesis and newline. Enough to find a call in one; not a shell: a redirection, a
// substitution and a comment stay among the words. `strict` follows or refuses them instead, for a caller
// that must know everything the command does: it leaves out comments and redirections to /dev/null or
// another descriptor, keeps the file after a `<` as a word, and answers null for a substitution, a
// subshell, a heredoc, a background job, an unclosed quote or any other redirection.
export function shellCommands(src, { strict = false } = {}) {
  const commands = [];
  let words = [];
  let word = null;
  const endWord = () => { if (word != null) words.push(word); word = null; };
  const endCommand = () => { endWord(); if (words.length) commands.push(words); words = []; };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') {
      word ??= '';
      for (i += 1; i < src.length && src[i] !== c; i++) {
        if (c === '"') {
          if (strict && (src[i] === '`' || (src[i] === '$' && src[i + 1] === '('))) return null;
          if (src[i] === '\\' && /["\\$`]/.test(src[i + 1] ?? '')) i += 1;
        }
        word += src[i];
      }
      if (strict && i >= src.length) return null;
    } else if (c === '\\') {
      i += 1;
      if (src[i] !== '\n') word = (word ?? '') + (src[i] ?? '');
    } else if (strict && '`()'.includes(c)) return null;
    else if (strict && (c === '>' || (c === '&' && src[i + 1] === '>'))) {
      const to = /&?>{1,2}[ \t]*(?:\/dev\/null|&\d)(?![^ \t\n;&|()<>])/y;
      to.lastIndex = i;
      if (!to.test(src)) return null;
      if (/^\d$/.test(word ?? '')) word = null;
      endWord();
      i = to.lastIndex - 1;
    } else if (strict && c === '<') {
      if (src[i + 1] === '<' || src[i + 1] === '(') return null;
      endWord();
    } else if (strict && c === '&') {
      if (src[i + 1] !== '&') return null;
      endCommand();
      i += 1;
    } else if (strict && c === '#' && word == null) i = (src.indexOf('\n', i) + 1 || src.length + 1) - 2;
    else if ('\n;&|()'.includes(c)) endCommand();
    else if (c === ' ' || c === '\t') endWord();
    else word = (word ?? '') + c;
  }
  endCommand();
  return commands;
}

// A simple command's words (shellCommands) less any leading `VAR=value` and `rtk` wrapper.
export function commandWords(words) {
  let i = 0;
  while (i < words.length && (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || words[i] === 'rtk')) i += 1;
  return words.slice(i);
}

// The words after `push` where a simple command (commandWords) is a git push, whatever flags git has
// before it, else null.
export function gitPushArgs(words) {
  if (words[0] !== 'git') return null;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += ['-C', '-c'].includes(words[i]) ? 2 : 1;
  return words[i] === 'push' ? words.slice(i + 1) : null;
}

// The calls a worker spends waiting on its own suite or the test lock, so a report can count them per
// session: `desk-wait` (desk-wait.mjs, any path before it), `ps` or `tail` (a Bash call that
// starts with one), or `TaskStop` (the tool, or the KillShell and KillBash it replaced). In order, once
// per tool_use id, as [{ line, session, kind }]; a call refused still counts, since it cost a turn.
// Whether shell command `cmd` runs the script named `script`, any path before it.
export const runsScript = (cmd, script) =>
  new RegExp(`(?:^|[\\s/;&|])${script.replace(/[.]/g, '\\.')}(?:\\s|$)`).test(String(cmd ?? ''));
const LEADING = /^\s*(?:\S*\/)?(ps|tail)(?:\s|$)/;
export function waitCalls(text) {
  const out = [];
  for (const { line, session, tool, input } of outcomes(text)) {
    let kind = null;
    if (['TaskStop', 'KillShell', 'KillBash'].includes(tool)) kind = 'TaskStop';
    else if (tool === 'Bash') {
      const cmd = String(input?.command ?? '');
      kind = runsScript(cmd, 'desk-wait.mjs') ? 'desk-wait' : LEADING.exec(cmd)?.[1] ?? null;
    }
    if (kind) out.push({ line, session, kind });
  }
  return out;
}

// A review's Codex seat call, any path before it: through desk-codex for a finder or a refutation
// (the codex lever on), or through codex-exec.mjs review (off), so both arms count their dead seats.
const CODEX_CALL = /(?:^|[\s/;&|])desk-codex(?:\.mjs)?\s+(?:finder|refuter)(?=\s|$)/;
const CODEX_EXEC_REVIEW = /(?:^|[\s/;&|])codex-exec(?:\.mjs)?\s+review(?:\s|$)/;
// The probe runs through the same review form with the lever off, but is no seat, as desk-codex probe is not.
const CODEX_PROBE = new RegExp(`\\sreview\\s+(?:--cd\\s+\\S+\\s+)?(["'])${CODEX_PROBE_PROMPT}\\1`);
const execSeat = (c) => CODEX_EXEC_REVIEW.test(c) && !CODEX_PROBE.test(c);
export const codexCalls = (text) => bashCalls(text).filter((c) => CODEX_CALL.test(c.command) || execSeat(c.command));

// Every Codex review call a log shows, through desk-codex (the codex lever) or codex-exec.mjs review
// (any path before either), in order: its seat (`finder` or `refuter`; a codex-exec call is a refuter
// when its prompt asks to refute a finding); the vendor that ran it (desk-codex's `vendor <claude|
// opencode-go>` where a Claude login or a Go subscription reviewed, else `codex`); the Codex login it
// ran on where its output names one (`on Codex login <name>`), else null; and the number of the
// subscription it ran on where its output names one (`on subscription #<n> …`, codex-login.mjs
// reviewerLabel), else null.  -> [{ seat, vendor, login, n }]
const CODEX_LOGIN = /desk-codex: .*?\bon Codex login (\S+)/;
const CODEX_VENDOR = /desk-codex: vendor (\S+)/;
const CODEX_SUB = /desk-codex: .*?\bon subscription #(\d+)\b/;
// The seat (`finder` or `refuter`) Bash command `cmd` runs as a Codex review call, or null for none.
export const codexSeat = (cmd) => {
  const c = String(cmd ?? '');
  return CODEX_CALL.exec(c)?.[0].trim().split(/\s+/).at(-1) ?? (execSeat(c) ? (/Refute this/.test(c) ? 'refuter' : 'finder') : null);
};
export const codexReviews = (text) => outcomes(text).filter((o) => o.tool === 'Bash').flatMap(({ input, body }) => {
  const seat = codexSeat(input?.command);
  const n = CODEX_SUB.exec(body ?? '')?.[1];
  return seat ? [{ seat, vendor: CODEX_VENDOR.exec(body ?? '')?.[1] ?? 'codex', login: CODEX_LOGIN.exec(body ?? '')?.[1] ?? null, n: n == null ? null : Number(n) }] : [];
});
