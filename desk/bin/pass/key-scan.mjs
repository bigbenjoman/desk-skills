// A key in a finished worker's transcript: workers hold no key, so one in a session's log
// means a key reached it somewhere desk did not strip. The pass reads each worker's stream-json log
// when it finds the worker exited (pass.mjs recordWorkerHead), or ends a blind audit or shadow review,
// before its worktree is removed (pass.mjs endReview), and a session whose log holds a key
// gets one security ask on needs-you naming the session, its ticket, each key's prefix and the command
// that printed it (transcriptSources, by its program and flags only): never more of a key than its
// prefix, so the ask itself is safe to show and keep.
//
// What a session's log was read up to is kept in <state>/key-scan.json, so a log is read once however
// many passes find its worker exited, and a resumed session's new lines are read when it exits again.
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync, lstatSync, openSync, readSync, closeSync } from 'node:fs';
import { join, dirname, basename, relative, resolve, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { keyPrefixesIn, keyWordsIn, keyMaterialIn, keyLineRegex, isSecret } from '../env-secrets.mjs';
import { writeJsonAtomic } from '../dir-lock.mjs';

// Sessions kept in the file, newest last; an older one is read again only if its log is still there. More
// than run in a phase gate's window and its extension, so unscanned() reads few logs a pass already has.
const KEPT = 5000;

export const keyScanPath = (stateDir) => join(stateDir, 'key-scan.json');
// One line per ask, { at, key, session, prefixes, committed, times, ask, unchecked }, kept for good:
// key-scan.json keeps only what each session was read up to, and an answered ask leaves asks.json in time.
// `at` is when the log was scanned, `times` when each key showed in it, `unchecked` (where set) why whether
// its key is the repo's own is not known (readKeys), and `ask` the security ask's id.
export const exposureLog = (stateDir) => join(stateDir, 'key-exposures.jsonl');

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
// A file read's output that held a key (a Read call, or a Bash command that prints one file: fileRead)
// also carries each file read under that source, the session's working directory, the prefixes its output
// held and that output itself (`files`: [{ file, root, prefixes, output }]), for committedFile and
// pushedFile. What held a key any other way (a grep, a diff, a pipeline, an edit, the worker's own text) is
// under that source as `loose`: [{ root, strings }], for looking in the repo for the key. `output` and
// `strings` hold key material: they are for those comparisons only, and scanSession keeps none
// of them. `times` are the timestamps of the
// lines that held the source's keys, a line with none taking the one before it; left out where the text
// had no timestamp by then.
export function transcriptSources(text) {
  const calls = new Map();
  const reads = new Map();
  const files = new Map();
  const found = new Map();
  const times = new Map();
  const loose = new Map();
  const asFile = new Set(); // the calls whose output is kept under `files`
  let cwd = null, at = null;
  // `call` is the file read that printed the strings, judged by its file instead.
  const note = (source, strings, call = null) => {
    const holding = strings.filter((s) => keyPrefixesIn(s).length);
    const prefixes = [...new Set(holding.flatMap(keyPrefixesIn))];
    if (!prefixes.length) return prefixes;
    if (call) asFile.add(call);
    else loose.set(source, [...(loose.get(source) ?? []), { root: cwd, strings: holding }]);
    const was = found.get(source) ?? [];
    found.set(source, [...new Set([...was, ...prefixes])]);
    if (at) times.set(source, (times.get(source) ?? new Set()).add(at));
    return prefixes;
  };
  const strings = (v) => transcriptStrings(JSON.stringify(v ?? null));
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { note('a log line that is not JSON', [line]); continue; }
    const stamped = o?.timestamp ?? o?.written_at;
    if (Number.isFinite(Date.parse(stamped))) at = stamped;
    if (o?.type === 'system' && typeof o.cwd === 'string') cwd = o.cwd;
    const content = Array.isArray(o?.message?.content) ? o.message.content : [];
    for (const c of content) {
      if (c?.type !== 'tool_use' || !c.id) continue;
      calls.set(c.id, callLabel(c.name, c.input));
      const file = fileRead(c.name, c.input, cwd);
      if (file) reads.set(c.id, { file, root: cwd });
    }
    // A result line's top-level copy of the output (tool_use_result) is the same call's.
    const results = content.filter((c) => c?.type === 'tool_result');
    const callOf = (id) => calls.get(id) ?? `a tool call (${id || 'no id'}) from an earlier part of the log`;
    for (const c of content) {
      if (c?.type === 'tool_use') note(`${callLabel(c.name, c.input)}, in its own input`, strings(c.input));
      else if (c?.type === 'tool_result') {
        const source = `the output of ${callOf(c.tool_use_id)}`;
        const out = strings(c.content);
        const held = note(source, out, reads.has(c.tool_use_id) ? c.tool_use_id : null);
        // Two files can share a label (callLabel hides long path parts), so each is kept with its own keys.
        if (held.length && reads.has(c.tool_use_id)) {
          const byFile = files.get(source) ?? new Map();
          const { file, root } = reads.get(c.tool_use_id);
          const was = byFile.get(file) ?? { prefixes: [], output: '' };
          byFile.set(file, { root, prefixes: [...new Set([...was.prefixes, ...held])], output: `${was.output}\n${out.join('\n')}` });
          files.set(source, byFile);
        }
      }
      else if (o.type === 'assistant') note('the worker\'s own text', strings(c));
      else note(`a ${o.type || 'log'} message`, strings(c));
    }
    const rest = { ...o, message: o.message ? { ...o.message, content: undefined } : undefined };
    const only = results.length === 1 ? results[0].tool_use_id : null;
    note(results.length === 1 ? `the output of ${callOf(only)}` : `a ${o.type || 'log'} line`, strings(rest), asFile.has(only) ? only : null);
  }
  return [...found].map(([source, prefixes]) => ({ prefixes, source,
    ...(times.has(source) ? { times: [...times.get(source)] } : {}),
    ...(loose.has(source) ? { loose: loose.get(source) } : {}),
    ...(files.has(source) ? { files: [...files.get(source)].map(([file, f]) => ({ file, ...f })) } : {}) }));
}

// The one file a tool call prints, as an absolute path, else null: a Read call's file_path, or a Bash
// command that is one plain read of one file (`cat f`, `head -n 40 f`, `tail -20 f`, `sed -n '1,9p' f`,
// `nl f`) with no pipe, redirect, substitution or second command. A relative path is the session's
// working directory's (its init line's cwd); with none known it is not taken.
// Each reader, and whether its -n and -c take a value (head and tail; sed's -n takes none).
const READERS = { cat: false, nl: false, head: true, tail: true, sed: false };
const VALUED = /^-[nc]$/;
export function fileRead(name, input, cwd = null) {
  const abs = (f) => (isAbsolute(f) ? f : cwd ? resolve(cwd, f) : null);
  if (name === 'Read') return typeof input?.file_path === 'string' && input.file_path ? abs(input.file_path) : null;
  if (name !== 'Bash' || typeof input?.command !== 'string') return null;
  const command = input.command.trim();
  if (/[|;&<>`$()\n\\]/.test(command)) return null;
  const words = command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
  const [cmd, ...args] = words;
  if (!Object.hasOwn(READERS, cmd)) return null;
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (READERS[cmd] && VALUED.test(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    operands.push(a.replace(/^(['"])(.*)\1$/, '$2'));
  }
  // sed's first operand is its script, not a file.
  const paths = cmd === 'sed' ? operands.slice(1) : operands;
  return paths.length === 1 && paths[0] ? abs(paths[0]) : null;
}

// Whether `file` is committed in its git repository holding the key that was read from it: a regular
// file whose bytes now equal its blob at HEAD, a blob that holds each kind of key `prefixes` names, and
// in that blob too every word of `output` (what the read printed) that names a key (keyWordsIn: a
// `glpat-` token whole, though `-` and `_` cut its body into short runs) and every base64 run of 16 or
// more characters in it (a PEM key's body). So a file whose key was swapped for another of the same kind, read, then put
// back is not taken for committed: only the key that was printed is. The path and its repo's config are the worker's, so
// git only reads, and runs nothing that config could name: `cat-file blob` runs no filter or textconv,
// fsmonitor and hooks are off, and no transport may start (GIT_ALLOW_PROTOCOL, which a repo's
// protocol.*.allow cannot widen), so a partial clone's lazy fetch of a missing blob fails rather than
// run its remote's uploadpack or sshCommand. A file gone, a symlink, untracked, changed since its last
// commit or outside a repo is not.
const GIT_READ = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', '-c', 'log.showSignature=false'];
const GIT_READ_ENV = { GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
const MATERIAL = /[A-Za-z0-9+/]{16,}/g;
const gitRead = (dir, args, { input = '', timeout = 10000 } = {}) => spawnSync('git', [...GIT_READ, '-C', dir, ...args],
  { timeout, input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...GIT_READ_ENV } });
// Whether blob `bytes` holds each kind of key `prefixes` names and all the key material `output` printed.
function holdsKeys(bytes, prefixes, output) {
  const blob = bytes.toString('utf8');
  const held = keyPrefixesIn(blob);
  const material = [...keyWordsIn(output), ...(String(output).match(MATERIAL) ?? [])];
  return prefixes.every((p) => held.includes(p)) && material.every((m) => blob.includes(m));
}
export function committedFile(file, prefixes = [], output = '') {
  if (typeof file !== 'string' || !file.startsWith('/')) return false;
  try {
    if (!lstatSync(file).isFile()) return false;
    const head = gitRead(dirname(file), ['cat-file', 'blob', `HEAD:./${basename(file)}`]);
    if (head.status !== 0 || !head.stdout?.length || !head.stdout.equals(readFileSync(file))) return false;
    return holdsKeys(head.stdout, prefixes, output);
  } catch { return false; }
}

// `file`'s path in the worktree `root` it was read in, or null for one outside it.
const pathIn = (root, file) => {
  const path = root ? relative(root, file) : '';
  return path && path.split('/')[0] !== '..' && !isAbsolute(path) ? path : null;
};
// The same for a file that cannot be checked in its worktree `root` any more (removed, or at another commit
// since), from the repository's main checkout `repo`: whether any commit on a branch of its remote holds, at
// the file's path there, the key that was read. Only pushed commits are looked in, so a key a worker
// committed and never pushed is not taken for the repo's.
export function pushedFile(repo, { file, root, prefixes = [], output = '' }) {
  const path = pathIn(root, file);
  if (!repo || !path) return false;
  const log = gitRead(repo, ['log', '--remotes', '--full-history', '--format=%H', '--', `:(top,literal)${path}`]);
  if (log.status !== 0) return false;
  return log.stdout.toString('utf8').split('\n').filter(Boolean).some((sha) => {
    const blob = gitRead(repo, ['cat-file', 'blob', `${sha}:${path}`]);
    return blob.status === 0 && holdsKeys(blob.stdout, prefixes, output);
  });
}

// For a key printed any other way, which names no file: every line of the commit checked out in worktree
// `root` that holds any of `material`, as one text ('' for none), or null where that commit cannot be read.
// The key goes to git on its stdin, so no process list shows it.
function headLines(root, material) {
  if (!material.length || !root || !existsSync(root)) return null;
  const r = gitRead(root, ['grep', '-a', '-h', '-F', '--no-color', '--no-textconv', '--no-recurse-submodules', '-f', '-', 'HEAD', '--', ':/'], { input: `${material.join('\n')}\n` });
  return r.status === 0 ? r.stdout.toString('utf8') : r.status === 1 ? '' : null;
}
// The changes pushed commits made to files with a line that could hold a key of the kinds `prefixes`
// names, as one text, or null where the history of checkout `repo` could not be read in time. Searched by
// the key's kind, never the key itself, so it is in no process list.
const HISTORY_MS = 60_000;
function pushedLines(repo, prefixes) {
  const r = gitRead(repo, ['log', '--remotes', '--format=', '-p', '-U0', '--no-color', '--no-textconv', '--no-ext-diff', '-E', '-G', keyLineRegex(prefixes)], { timeout: HISTORY_MS });
  return r.status === 0 ? r.stdout.toString('utf8') : null;
}

// The security ask for session `session` of ticket `key` whose transcript holds keys with `prefixes`,
// printed where `sources` (transcriptSources) says: the first few, then how many more.
const SOURCES_SHOWN = 5;
const quoted = (ps) => ps.map((p) => `"${p}"`).join(', ');
// A source whose key is committed in the repo says so (`committed`: 'file' for one read from a file at that
// content, 'key' for one printed another way), and when every source is one the ask says the key is
// committed in the repo, not leaked to the worker.
const COMMITTED = { file: ', a file committed in the repo at this content', key: ', a key committed in the repo' };
export const securityText = (session, key, prefixes, sources = []) => {
  const shown = sources.slice(0, SOURCES_SHOWN).map((s) => `${s.source}${COMMITTED[s.committed] ?? ''} (${quoted(s.prefixes)})`);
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

// The keys stream-json `text` holds: { prefixes, sources, committed, times, unchecked }. A source is
// committed only when every file read under it is, each holding the keys it printed, and the commit its
// worktree has checked out holds every key it printed any other way; `committed` is every source so.
// `times` (ISO) are when the keys showed, those of the sources not committed where any is not; a key with
// no timestamp by its line takes the text's first, else `fallback` (ms). Given the main checkout `repo`, a
// key the worktree does not show committed is looked for in the pushed commits too (pushedFile,
// pushedLines, the latter read once per kind of key into `history`), and `unchecked` says why the first
// source's key that was found in neither could not be settled (its worktree gone, the history unread, a
// PEM body with nothing in it shaped like a key), where nothing else under that source is known to have
// leaked: nothing then says whether that key was the repo's.
function readKeys(text, fallback, repo = null, history = new Map()) {
  const prefixes = transcriptKeys(text);
  if (!prefixes.length) return { prefixes, sources: [], committed: false, times: [] };
  // Every file read is checked, each read of it once.
  const checked = new Map();
  const judge = (f) => {
    const id = JSON.stringify([f.file, f.root, f.prefixes, f.output]);
    if (!checked.has(id)) {
      checked.set(id, committedFile(f.file, f.prefixes, f.output) || (repo && pushedFile(repo, f)) ? 'committed'
        : repo && pathIn(f.root, f.file) && !existsSync(f.root) ? 'unchecked' : 'leaked');
    }
    return checked.get(id);
  };
  const pushed = () => {
    const id = keyLineRegex(prefixes);
    if (!history.has(id)) history.set(id, pushedLines(repo, prefixes));
    return history.get(id);
  };
  // What a source printed other than by reading one file, judged by the key material in it.
  const judgeLoose = ({ root, strings }) => {
    const id = JSON.stringify([root, strings]);
    if (!checked.has(id)) checked.set(id, look(root, strings));
    return checked.get(id);
  };
  const look = (root, strings) => {
    const keys = strings.map(keyMaterialIn);
    const material = [...new Set(keys.flatMap((k) => k.material))];
    const head = headLines(root, material);
    const missing = material.filter((m) => !head?.includes(m));
    if (material.length && !missing.length) return 'committed';
    if (!repo || !material.length) return 'leaked';
    const lines = pushed();
    if (missing.every((m) => lines?.includes(m))) return 'committed';
    return head === null || lines === null || keys.some((k) => k.vague) ? 'unchecked' : 'leaked';
  };
  let unchecked = null;
  const read = transcriptSources(text).map(({ files = [], loose = [], ...s }) => {
    const found = [...files.map(judge), ...loose.map(judgeLoose)];
    if (found.includes('unchecked') && !found.includes('leaked')) {
      const file = files[found.indexOf('unchecked')]?.file;
      unchecked ??= file ? `read from ${file}, whose worktree is gone and which no pushed commit holds with that key`
        : `printed by ${s.source}, which could be neither found in nor ruled out of its worktree's commit and the pushed commits`;
    }
    return found.length && found.every((x) => x === 'committed') ? { ...s, committed: loose.length ? 'key' : 'file' } : s;
  });
  const committed = read.length > 0 && read.every((s) => s.committed);
  const first = Date.parse(/"timestamp":"([^"]+)"/.exec(text)?.[1]);
  const start = new Date(Number.isFinite(first) ? first : fallback).toISOString();
  const times = [...new Set(read.filter((s) => committed || !s.committed).flatMap((s) => s.times ?? [start]))].sort();
  return { prefixes, sources: read.map(({ times: _, ...s }) => s), committed, times: times.length ? times : [start], unchecked };
}

const readSeen = (stateDir) => { try { return JSON.parse(readFileSync(keyScanPath(stateDir), 'utf8')) ?? {}; } catch { return {}; /* none yet */ } };
// Where a log of `size` bytes is read from, `was` bytes of it read before: one shorter than that is a new
// round's, read from its start.
const resumeAt = (was, size) => (was <= size ? was : 0);

// The keys in the worker logs under `stateDir` written to since `since` (ms) that no pass has scanned yet:
// a live worker's, one that exited after the last pass, or a round moved aside unread (desk-env.mjs
// rotateRound: `<KEY>.log.round<n>`, gzipped). -> [{ key, session, committed, times }]. Reads only: the
// pass still scans and asks. A key its worktree does not show committed is looked for in
// the pushed commits of the main checkout `repo`. Throws naming a log that cannot be read, since a key in it
// would be missed, and one whose key could be settled in neither place (readKeys' `unchecked`).
const LOG = /^(.+)\.log(?:\.round\d+(?:\.gz)?)?$/;
export function unscanned(stateDir, since = 0, repo = null) {
  const dir = join(stateDir, 'logs');
  let names;
  try { names = readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const seen = readSeen(stateDir);
  const history = new Map();
  return names.flatMap((name) => {
    const key = LOG.exec(name)?.[1];
    if (!key) return [];
    let buf, mtimeMs;
    try {
      ({ mtimeMs } = statSync(join(dir, name)));
      if (mtimeMs < since) return [];
      buf = readFileSync(join(dir, name));
      if (name.endsWith('.gz')) buf = gunzipSync(buf);
    } catch (e) { throw new Error(`worker log ${name} could not be read for keys (${e.message})`); }
    // A worker session's lines carry its id; a log with none is no worker session's.
    const session = /"session_id":"([^"]+)"/.exec(buf.toString('utf8'))?.[1];
    const was = Number(seen[session]?.bytes) || 0;
    if (!session || was === buf.length) return [];
    const { prefixes, committed, times, unchecked } = readKeys(buf.subarray(resumeAt(was, buf.length)).toString('utf8'), mtimeMs, repo, history);
    if (unchecked) throw new Error(`worker log ${join(dir, name)} holds a key (${prefixes.join(', ')}) ${unchecked}, so whether the key is the repo's own is not known: once you have checked it, move the log out of that folder`);
    return prefixes.length ? [{ key, session, committed, times }] : [];
  });
}

// Reads session `session`'s log `log` past where it was last read, and asks once (`ask(text)`) where
// it holds a key. -> { prefixes, text } when it asked, else null. A log that cannot be read is null,
// and is read again next time. The ask goes before what was read is saved, so an ask that throws leaves
// the log to be read again rather than lost. Given the main checkout `repo`, a key its worktree does not
// show committed is looked for in the pushed commits, and one neither can settle says so on its exposure
// line (`unchecked`), so the Phase 2 gate is not decided on it.
export function scanSession({ stateDir, key, session, log, ask, repo = null, now = Date.now() }) {
  if (!session || !log) return null;
  const seen = readSeen(stateDir);
  let read, mtimeMs;
  try {
    let size;
    ({ size, mtimeMs } = statSync(log));
    read = readFrom(log, resumeAt(Number(seen[session]?.bytes) || 0, size));
  } catch { return null; }
  if (read.size === Number(seen[session]?.bytes)) return null;
  const { prefixes, sources, committed, times, unchecked } = readKeys(read.text, mtimeMs, repo);
  const text = prefixes.length ? securityText(session, key, prefixes, sources) : null;
  if (text) {
    const asked = ask(text);
    appendFileSync(exposureLog(stateDir), `${JSON.stringify({ at: new Date(now).toISOString(), key, session, prefixes, committed, times, ...(unchecked ? { unchecked } : {}), ...(asked?.id != null ? { ask: asked.id } : {}) })}\n`);
  }
  delete seen[session];
  seen[session] = { key, bytes: read.size, ...(prefixes.length ? { prefixes } : {}) };
  const names = Object.keys(seen);
  for (const n of names.slice(0, Math.max(0, names.length - KEPT))) delete seen[n];
  writeJsonAtomic(keyScanPath(stateDir), seen);
  return text ? { prefixes, sources, text } : null;
}
