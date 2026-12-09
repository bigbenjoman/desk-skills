// The tool calls a worker log (claude's stream-json) shows refused or ending in error, read once for
// phase0-report.mjs's denial counts and levers-trips.mjs's trips.
//
//   import { toolOutcomes, bashCalls, codexCalls } from './log-tool-calls.mjs'
//   toolOutcomes(text) -> [{ line, session, tool, input, denied, exit, text }]
//   bashCalls(text)    -> [{ line, session, command, exit }], every Bash call with a result, 0 when it
//                         did not error, null when it was refused
//   codexCalls(text)   -> bashCalls narrowed to the review's desk-codex finder and refuter calls
//   waitCalls(text)    -> [{ line, session, kind }], each desk-wait, ps, tail or TaskStop call
//   deskReads(text)    -> [{ session, bytes }], per start, the desk skill file bytes Read before its first edit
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
// `body` the result's text (null for a permission_denied event), `error` whether it errored and
// `denied` whether it was refused.
function outcomes(text) {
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
      out.push({ line: i + 1, session, tool: tool ?? c?.name ?? null, input: c?.input ?? null, ...o });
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

// Per start (one per init event, in order), the bytes of desk skill files (a path under a
// `skills/desk-<name>/` directory outside the start's own working directory, so a desk-skills
// worktree's sources do not count) the worker Read before its first write, counted from each Read's
// result text: [{ session, bytes }].
const DESK_SKILL_FILE = /\/skills\/desk-[^/]+\//;
const isDeskSkillFile = (path, cwd) => DESK_SKILL_FILE.test(path) && !(cwd && path.startsWith(`${cwd.replace(/\/$/, '')}/`));
export function deskReads(text) {
  const out = [];
  const reads = new Map();
  let cur = null;
  for (const raw of String(text ?? '').split('\n')) {
    let d;
    try { d = JSON.parse(raw); } catch { continue; }
    if (d?.type === 'system' && d.subtype === 'init') { cur = { session: d.session_id ?? null, cwd: d.cwd ?? null, bytes: 0, edited: false }; out.push(cur); continue; }
    if (!cur || cur.edited) continue;
    if (d?.type === 'assistant') {
      for (const c of d.message?.content ?? []) {
        if (c?.type !== 'tool_use') continue;
        if (WRITE_TOOLS.includes(c.name)) { cur.edited = true; break; }
        if (c.name === 'Read' && isDeskSkillFile(String(c.input?.file_path ?? ''), cur.cwd)) reads.set(c.id, cur);
      }
    } else {
      for (const { id, failed, text: body } of resultsIn(d)) {
        if (reads.get(id) === cur && !failed) cur.bytes += Buffer.byteLength(body);
      }
    }
  }
  return out.map(({ session, bytes }) => ({ session, bytes }));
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

// A review's call through desk-codex for a finder or a refutation, any path before it.
const CODEX_CALL = /(?:^|[\s/;&|])desk-codex(?:\.mjs)?\s+(?:finder|refuter)(?:\s|$)/;
export const codexCalls = (text) => bashCalls(text).filter((c) => CODEX_CALL.test(c.command));
