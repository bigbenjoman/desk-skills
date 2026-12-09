// A key in a finished worker's transcript: workers hold no key, so one in a session's log
// means a key reached it somewhere desk did not strip. The pass reads each worker's stream-json log
// when it finds the worker exited (pass.mjs recordWorkerHead), and a session whose log holds a key
// gets one security ask on needs-you naming the session, its ticket, each key's prefix and the command
// that printed it (transcriptSources, by its program and flags only): never more of a key than its
// prefix, so the ask itself is safe to show and keep.
//
// What a session's log was read up to is kept in <state>/key-scan.json, so a log is read once however
// many passes find its worker exited, and a resumed session's new lines are read when it exits again.
import { readFileSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { keyPrefixesIn, isSecret } from '../env-secrets.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';

// Sessions kept in the file, newest last; an older one is read again only if its log is still there.
const KEPT = 500;

export const keyScanPath = (stateDir) => join(stateDir, 'key-scan.json');

// Every string in stream-json text: each line parsed, so an escape (`\n`) never joins a key to the word
// before it; a line that does not parse is read as it is.
export function transcriptStrings(text) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { walk(JSON.parse(line)); } catch { out.push(line); }
  }
  return out;
}

// The prefixes of the keys stream-json text holds, each once (env-secrets.mjs keyPrefixesIn).
export const transcriptKeys = (text) => [...new Set(transcriptStrings(text).flatMap(keyPrefixesIn))];

// Longest a command is shown in an ask: enough to tell one from another, short enough for needs-you.
const SHOWN = 120;
// A program's name: lower-case letters and path punctuation and one trailing digit (`python3`).
const PROGRAM = /^[a-z._/][a-z._/-]{0,39}\d?$/;
// A flag with no value joined to it: `-H`, `--silent`.
const FLAG = /^(-[A-Za-z]|--[a-z][a-z-]{1,30})$/;
// The name of a variable a command sets: capitals, digits and `_`, with a `_` or short, so a base64
// value ending in `=` padding is never taken for one.
const VAR = /^[A-Z][A-Z0-9_]{0,63}$/;
const varName = (n) => VAR.test(n) && (n.includes('_') || n.length <= 8) && !isSecret('', n);
// The shell's `|`, `;`, `&` and redirects, each of which starts a new command.
const SHELL = /^(\|\|?|&&?|;|[<>]{1,2})$/;
// A file path's part is shown when it is lower-case letters and punctuation, or holds capitals and
// digits (`DS-1375`) but is too short for a generated key.
const shownPart = (p) => (/^[a-z._-]{1,40}$/.test(p) || /^[\w.-]{1,15}$/.test(p)) && !isSecret('', p);
const runs = (parts) => parts.filter((w, n) => w !== '…' || parts[n - 1] !== '…');
// A tool call as the ask names it: a file read or edit by its path, a command by its programs, their
// flags and the names of the variables it sets, each other run of words as `…`, else the tool's name.
// A command's arguments may hold a credential no key detector knows, so none is shown.
export function callLabel(name, input) {
  const tool = String(name || 'a tool');
  const i = input && typeof input === 'object' ? input : {};
  const raw = [i.command, i.file_path, i.pattern, i.path, i.url, i.prompt].find((v) => typeof v === 'string' && v.trim());
  if (!raw) return tool;
  let start = true;
  const word = (w) => {
    const bare = w.replace(/^["'`(]+|["'`);]+$/g, '');
    if (SHELL.test(bare)) { start = true; return bare; }
    const set = start && /^([^=]+)=/.exec(bare);
    if (set) return varName(set[1]) ? `${set[1]}=…` : '…';
    const program = start;
    start = false;
    return (program ? PROGRAM.test(bare) : FLAG.test(bare)) && !isSecret('', bare) ? bare : '…';
  };
  const path = raw === i.file_path || raw === i.path;
  const shown = path ? runs(raw.trim().split('/').map((p) => (!p || shownPart(p) ? p : '…'))).join('/')
    : runs(raw.trim().split(/\s+/).map(word)).join(' ');
  return `${tool} \`${shown.length > SHOWN ? `${shown.slice(0, SHOWN)}…` : shown}\``;
}

// Where each key in stream-json text was printed: the tool call whose result (or own input) held it,
// the worker's own text, or a log line of no message. -> [{ prefixes, source }], one per source in the
// order first seen. A result whose call was in an earlier read (a resumed session) is named by its id.
// A Read call's output also carries the file it read (`file`), for committedFile.
export function transcriptSources(text) {
  const calls = new Map();
  const reads = new Map();
  const files = new Map();
  const found = new Map();
  const note = (source, strings) => {
    const prefixes = [...new Set(strings.flatMap(keyPrefixesIn))];
    if (!prefixes.length) return;
    const was = found.get(source) ?? [];
    found.set(source, [...new Set([...was, ...prefixes])]);
  };
  const strings = (v) => transcriptStrings(JSON.stringify(v ?? null));
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { note('a log line that is not JSON', [line]); continue; }
    const content = Array.isArray(o?.message?.content) ? o.message.content : [];
    for (const c of content) {
      if (c?.type !== 'tool_use' || !c.id) continue;
      calls.set(c.id, callLabel(c.name, c.input));
      if (c.name === 'Read' && typeof c.input?.file_path === 'string') reads.set(c.id, c.input.file_path);
    }
    // A result line's top-level copy of the output (tool_use_result) is the same call's.
    const results = content.filter((c) => c?.type === 'tool_result');
    const callOf = (id) => calls.get(id) ?? `a tool call (${id || 'no id'}) from an earlier part of the log`;
    for (const c of content) {
      if (c?.type === 'tool_use') note(`${callLabel(c.name, c.input)}, in its own input`, strings(c.input));
      else if (c?.type === 'tool_result') {
        note(`the output of ${callOf(c.tool_use_id)}`, strings(c.content));
        if (reads.has(c.tool_use_id)) files.set(`the output of ${callOf(c.tool_use_id)}`, reads.get(c.tool_use_id));
      }
      else if (o.type === 'assistant') note('the worker\'s own text', strings(c));
      else note(`a ${o.type || 'log'} message`, strings(c));
    }
    const rest = { ...o, message: o.message ? { ...o.message, content: undefined } : undefined };
    note(results.length === 1 ? `the output of ${callOf(results[0].tool_use_id)}` : `a ${o.type || 'log'} line`, strings(rest));
  }
  return [...found].map(([source, prefixes]) => ({ prefixes, source, ...(files.has(source) ? { file: files.get(source) } : {}) }));
}

// Whether `file` is tracked in its git repository at the content it has now: a key read from such a
// file is committed in the repo, not leaked to the worker. A file gone, untracked, changed since its
// last commit or outside a repo is not.
export function committedFile(file) {
  if (typeof file !== 'string' || !file.startsWith('/')) return false;
  const git = (...args) => spawnSync('git', ['-C', dirname(file), ...args], { encoding: 'utf8', timeout: 10000 });
  const head = git('rev-parse', '--verify', '--quiet', `HEAD:./${basename(file)}`);
  const now = git('hash-object', '--', basename(file));
  return head.status === 0 && now.status === 0 && !!head.stdout.trim() && head.stdout.trim() === now.stdout.trim();
}

// The security ask for session `session` of ticket `key` whose transcript holds keys with `prefixes`,
// printed where `sources` (transcriptSources) says: the first few, then how many more.
const SOURCES_SHOWN = 5;
const quoted = (ps) => ps.map((p) => `"${p}"`).join(', ');
// A source read from a file committed in the repo (`committed`) says so, and when every source is one
// the ask says the key is committed in the repo, not leaked to the worker.
const COMMITTED = ', a file committed in the repo at this content';
export const securityText = (session, key, prefixes, sources = []) => {
  const shown = sources.slice(0, SOURCES_SHOWN).map((s) => `${s.source}${s.committed ? COMMITTED : ''} (${quoted(s.prefixes)})`);
  const more = sources.length > SOURCES_SHOWN ? `; and ${sources.length - SOURCES_SHOWN} more` : '';
  const printed = shown.length ? ` Printed by: ${shown.join('; ')}${more}.` : '';
  if (sources.length && sources.every((s) => s.committed)) {
    return `Security: worker session ${session} (${key}) read a key committed in the repo, starting ${quoted(prefixes)}.${printed} It is committed in the repo, not leaked to the worker: if it is a real key, rotate it and take it out of the repo.`;
  }
  return `Security: worker session ${session} (${key}) has a key in its transcript, starting ${quoted(prefixes)}.${printed} Rotate it, then find how it reached the worker: workers hold no keys. A key with no known prefix (an AWS secret access key) is not detected.`;
};

function readFrom(path, from) {
  const fd = openSync(path, 'r');
  try {
    const { size } = statSync(path);
    const buf = Buffer.alloc(Math.max(0, size - from));
    if (buf.length) readSync(fd, buf, 0, buf.length, from);
    return { text: buf.toString('utf8'), size };
  } finally { closeSync(fd); }
}

// Reads session `session`'s log `log` past where it was last read, and asks once (`ask(text)`) where
// it holds a key. -> { prefixes, text } when it asked, else null. A log that cannot be read is null,
// and is read again next time. The ask goes before what was read is saved, so an ask that throws leaves
// the log to be read again rather than lost.
export function scanSession({ stateDir, key, session, log, ask }) {
  if (!session || !log) return null;
  let seen = {};
  try { seen = JSON.parse(readFileSync(keyScanPath(stateDir), 'utf8')) ?? {}; } catch { /* none yet */ }
  let read;
  try {
    // A log shorter than what was read is a new round's: it is read from its start.
    const was = Number(seen[session]?.bytes) || 0;
    const { size } = statSync(log);
    read = readFrom(log, was <= size ? was : 0);
  } catch { return null; }
  if (read.size === Number(seen[session]?.bytes)) return null;
  const prefixes = transcriptKeys(read.text);
  const sources = (prefixes.length ? transcriptSources(read.text) : [])
    .map(({ file, ...s }) => (file && committedFile(file) ? { ...s, committed: true } : s));
  const text = prefixes.length ? securityText(session, key, prefixes, sources) : null;
  if (text) ask(text);
  delete seen[session];
  seen[session] = { key, bytes: read.size, ...(prefixes.length ? { prefixes } : {}) };
  const names = Object.keys(seen);
  for (const n of names.slice(0, Math.max(0, names.length - KEPT))) delete seen[n];
  writeJsonAtomic(keyScanPath(stateDir), seen);
  return text ? { prefixes, sources, text } : null;
}
