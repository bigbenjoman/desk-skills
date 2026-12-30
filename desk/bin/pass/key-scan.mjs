// A key in a finished worker's transcript: workers hold no key, so one in a session's log
// means a key reached it somewhere desk did not strip. The pass reads each worker's stream-json log
// when it finds the worker exited (pass.mjs recordWorkerHead), or ends a blind audit or shadow review,
// before its worktree is removed (pass.mjs endReview), and a session whose log holds a key
// gets one security ask on needs-you naming the session, its ticket, each key's prefix and the command
// that printed it (transcriptSources, by its program and flags only), with the program or file the key sat
// in where the output shows it (keyOrigins): never more of a key than its prefix, so the ask itself is safe
// to show and keep.
//
// What a session's log was read up to is kept in <state>/key-scan.json, so a log is read once however
// many passes find its worker exited, and a resumed session's new lines are read when it exits again.
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { join, dirname, relative, resolve, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { stateFolders } from '../batches.mjs';
import { cutText } from '../cut-text.mjs';
import { repoStateOf } from '../desk-env.mjs';
import { keyPrefixesIn, keyMaterialIn, keyLineRegex, isSecret } from '../env-secrets.mjs';
import { jsonEvents, jsonlRows } from '../jsonl-rows.mjs';
import { withDirLock, writeJsonAtomic, writeTextAtomic } from '../dir-lock.mjs';

// Sessions kept in the file, newest last; an older one is read again only if its log is still there. More
// than run in a phase gate's window and its extension, so unscanned() reads few logs a pass already has.
const KEPT = 5000;

export const keyScanPath = (stateDir) => join(stateDir, 'key-scan.json');
// One line per ask, { at, key, session, prefixes, committed, times, leaked, unchecked, ask, marks, answer }, kept
// for good: key-scan.json keeps only what each session was read up to, and an answered ask leaves asks.json in
// time. `at` is when the log was scanned, `ask` the security ask's id and `marks` what it asked about (marksOf);
// readKeys gives the rest. `answer` is what the person said of that ask, { chose, by, at } (answerExposures). A
// session whose every key is committed in the repo and was asked about before is a line too, `asked_before`
// true, with no `ask` or `marks`. A line a person
// adds to settle a log no pass has scanned (unscanned) holds `log`, the { bytes, sha256 } of what it settles.
export const exposureLog = (stateDir) => join(stateDir, 'key-exposures.jsonl');
// A line is added, and an answer written to one, under this lock, so neither loses the other.
const withExposures = (stateDir, change) => withDirLock(`${exposureLog(stateDir)}.lock`, change);
export const addExposure = (stateDir, row) => withExposures(stateDir, () => appendFileSync(exposureLog(stateDir), `${JSON.stringify(row)}\n`));

// What the person may answer an alert with. Neither is recommended, so no pass ever applies one by default.
export const REAL_KEY = 'real-key';
export const FALSE_ALARM = 'false-alarm';
const ALERT_CHOICE = Object.freeze({ options: Object.freeze([REAL_KEY, FALSE_ALARM]) });
// Adds what `more(e)` gives to each line `e` of the log it gives anything for, every other line left as it is.
// -> how many
function addToExposures(stateDir, more) {
  const file = exposureLog(stateDir);
  if (!jsonlRows(file).some(more)) return 0;
  return withExposures(stateDir, () => {
    let n = 0;
    const lines = readFileSync(file, 'utf8').split('\n').map((line) => {
      const [e] = jsonEvents(line);
      const added = e && more(e);
      if (!added) return line;
      n++;
      return JSON.stringify({ ...e, ...added });
    });
    writeTextAtomic(file, lines.join('\n'));
    return n;
  });
}
// Writes `answer` to each line of the log whose ask is `ask`. -> how many
export const answerExposures = (stateDir, ask, answer) => addToExposures(stateDir, (e) => (e.ask === ask ? { answer } : null));

// A thinking block's opaque field, which the model's API wrote and nobody printed: a `thinking` block's
// signature, a `redacted_thinking` block's encrypted data. Its base64 can hold a key's prefix by chance.
const OPAQUE = { thinking: 'signature', redacted_thinking: 'data' };
// Google Drive's crash reporter carries two of Google's own public client keys in its command line, which any
// process list prints. Those two annotations of that program are cut from the text before it is read for keys;
// the same key anywhere else, or another kind in them, stays. A command line ends at a newline, real or written,
// or where the shell would start another command.
const CRASH_REPORTER = /\/crashpad_handler[ \t]+--(?:(?!\\n)[^\r\n;|&])*/g;
const CLIENT_KEY = /([ \t]--annotation=(anonymous_feedback_submit_api_key|survey_api_key)=)AIza[\w-]{35}(?![\w+/=.-])/g;
// `text` less those keys, the annotation of each added to the set `passed`.
const lessClientKeys = (text, passed) => text.replace(CRASH_REPORTER, (command) => command.replace(CLIENT_KEY, (_, flag, name) => { passed.add(name); return flag; }));
// Every string in stream-json text but those opaque fields, less the crash reporter's keys (`passed` as above):
// each line parsed, so an escape (`\n`) never joins a key to the word before it; a line that does not parse is
// read as it is.
export function transcriptStrings(text, passed = new Set()) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(lessClientKeys(v, passed));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      const opaque = Object.hasOwn(OPAQUE, v.type) ? OPAQUE[v.type] : null;
      for (const [k, x] of Object.entries(v)) if (k !== opaque) walk(x);
    }
  };
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try { walk(JSON.parse(line)); } catch { out.push(lessClientKeys(line, passed)); }
  }
  return out;
}

// The prefixes of the keys stream-json text holds, each once (env-secrets.mjs keyPrefixesIn).
export const transcriptKeys = (text, passed) => [...new Set(transcriptStrings(text, passed).flatMap(keyPrefixesIn))];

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
// A file path's part is shown when it is lower-case letters and punctuation, or words with a capital each
// (`GoogleService-Info.plist`), or holds capitals and digits (`DS-1375`) but is too short for a generated key.
const WORDS = /^(?=.{1,40}$)[a-z]*(?:[._-]?[A-Z][a-z]+|[._-][a-z]+)+$/;
const shownPart = (p) => (/^[a-z._-]{1,40}$/.test(p) || WORDS.test(p) || /^[\w.-]{1,15}$/.test(p)) && !isSecret('', p);
const runs = (parts) => parts.filter((w, n) => w !== '…' || parts[n - 1] !== '…');
// A part of several words (`my docs`) is shown where each of them would be.
const shownPath = (path) => runs(path.split('/').map((p) => (p === '~' || p.split(' ').every((w) => !w || shownPart(w)) ? p : '…'))).join('/');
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
  const shown = path ? shownPath(raw.trim())
    : runs(raw.trim().split(/\s+/).map(word)).join(' ');
  return `${tool} \`${shown.length > SHOWN ? `${cutText(shown, SHOWN)}…` : shown}\``;
}

// The program whose command line a process list's `line` is, or null where it cannot be told. Only the program's
// own name is shown, never an argument or a user. One given by its path is named by its last part, a macOS app's
// by its bundle where that is its name (`Google Drive`). Where `run` (shellParts) is one process list whose lines
// keep their start (keepsStart), its command says where the program is (programAt). Elsewhere a word may be a user's
// name, so a program is named only in the lines of a `ps aux` or a `ps -ef` (WHOLE), or by a path straight after
// four columns or more, a time among them.
const BARE = /^[a-z._/][a-z._/-]{0,39}(?:\d{1,2}(?:\.\d{1,2})?)?$/;
const COLUMN = /^(?:[\d.:,-]+|\?\??|(?:tty)?s?\d+|pts\/\d+|[DIRSTUWXZ][+<>sNLElVWX]*|\d+:\d\d[AP]M|[A-Z][a-z]{2}(?:\d{1,2}(?:[AP]M)?)?|\d{1,2}[A-Z][a-z]{2}\d\d)$/;
// Not the bare number or `-` that a terminal may be too: other columns hold those.
const TTY = /(?:\?\??|console|s\d+|tty\w+|hvc\d+|pts\/\d+)/.source;
const STATE = /[DIRSTUWXZt][+<>sNLElVWX]*/.source;
const STARTED = /(?:\d?\d:\d\d(?::\d\d)?(?:[AP]M)?|[A-Z][a-z]{2}\d\d(?:[AP]M)?|\d{1,2}[A-Z][a-z]{2}\d\d|\d{4})/.source;
const CPU_TIME = /(?:\d+-)?\d+:\d\d(?:[:.]\d\d)?/.source;
// The columns of `ps aux` and of `ps -ef` (`-eF` has three more), each a user first.
const WHOLE = new RegExp(`^\\S+ \\d+ (?:[\\d.,]+ [\\d.,]+ \\d+ \\d+ ${TTY} ${STATE} ${STARTED}|\\d+ \\d+ (?:\\d+ \\d+ \\d+ )?${STARTED} ${TTY}) ${CPU_TIME} `);
// The columns of any ps not told which to print: the last are the terminal, a state and a start time in some, and the
// CPU time.
const PLAIN = new RegExp(`^(?:\\S+ ){1,16}?${TTY} (?:${STATE} )?(?:${STARTED} )?${CPU_TIME} `);
const PID = /^\d+ /; // pgrep's
// The columns of a ps's -o that hold one word of any kind, and those that hold the program.
const PS_WORD = /^(?:[res]?user|[res]?group|uname|logname|m?wchan|tty?|tname|cls|class|policy|f|flags?|pri)$/;
const PS_RUN = /^(?:args|command|cmd|comm|ucomm|ucmd)$/;
// The columns a ps's words name with -o (`-o pid=,user=`, `-axo "pid user"`, `axo pid`).
const psFields = (words) => words.flatMap((w, i) => {
  const value = (i ? /^-[A-Za-z]*?o(.*)$/ : /^-?[A-Za-z]*?o(.*)$/).exec(w)?.[1];
  return value === undefined ? [] : (value || (words[i + 1] ?? '')).split(/[\s,]+/).filter(Boolean);
}).map((f) => f.replace(/[=:].*/, ''));
// A flag that gives a ps columns of its own beside those of -o.
const PS_LAYOUT = (w, i) => (i ? /^-[A-NP-Za-np-z]*[jlvfFO]/ : /^(?:-[A-NP-Za-np-z]*[jlvfFO]|[A-NP-Za-np-z]*[jlvfuO])/).test(w);
// How many of `words` (the start of a line) come before the program, in a line that a pgrep, a ps of columns not
// given, or a ps with the columns `fields` printed. -1 where that is not known, or a word is not what its column holds.
const past = (columns, words) => (columns.exec(words.join(' '))?.[0].split(' ').length ?? 0) - 1;
function programAt(words, program, flags, fields) {
  if (program === 'pgrep') return past(PID, words);
  if (!fields.length) return past(PLAIN, words);
  if (flags.some(PS_LAYOUT)) return -1;
  let n = 0;
  for (const field of fields) {
    if (PS_RUN.test(field)) return n;
    // A start time is five words, or two once it is a day old (`Dec 25`).
    const wide = field === 'lstart' ? 5 : /^(?:bsd)?start$/.test(field) && /^[A-Z][a-z]{2}$/.test(words[n]) ? 2 : 1;
    if (!PS_WORD.test(field) && !words.slice(n, n + wide).every((w) => COLUMN.test(w))) return -1;
    n += wide;
  }
  return -1;
}
function listedProgram(line, { parts } = { parts: [[]] }) {
  const [[lister = '', ...flags], ...piped] = parts;
  const kept = piped.map((p, i) => (i % 2 ? keepsStart(p) : p === '|'));
  const program = lister.split('/').at(-1);
  const fields = program === 'ps' ? psFields(flags) : [];
  // Columns the shell fills in (`-o $F`, `ps $FLAGS`) are not known.
  const lists = /^(?:ps|pgrep)$/.test(program) && kept.every(Boolean) && ![flags[0] ?? '', ...fields].some((w) => /^[$`]/.test(w));
  if (!lists && /^[+-]/.test(line)) return null; // a changed line of a diff
  const words = (lists && kept.some((k) => k.numbered) ? line.replace(/^\d+[:-]/, '') : line).trim().split(/\s+/);
  let n = lists ? programAt(words, program, flags, fields) : past(WHOLE, words);
  if (n < 0) {
    if (lists && fields.length) return null;
    const user = COLUMN.test(words[1]) ? 0 : -1;
    n = words.findIndex((w, i) => i !== user && !COLUMN.test(w));
    if (n < 4 || !words[n].startsWith('/') || !words.slice(0, n).some((w) => /\d:\d\d/.test(w))) return null;
  }
  const run = words.slice(n).join(' ');
  if (!run.startsWith('/')) return run && BARE.test(words[n]) && !isSecret('', words[n]) ? words[n] : null;
  const path = run.split(/ [-/]/)[0].replace('/Application Support/', '/');
  const [, bundle, inner] = /^\/(?:[^/]+\/)*?([^/]+)\.app\/Contents\/(?:[^/ ]+\/)+(.*)$/.exec(path) ?? [];
  const name = bundle && `${inner} `.startsWith(`${bundle} `) ? bundle : (inner ?? path.split(' ')[0].split('/').at(-1)).split(' ')[0];
  return name && name.split(' ').every((w) => shownPart(w.replace(/[()]/g, ''))) ? name : null;
}
// A Bash command as { parts, dir, expands, alone }: its parts, a list of words and then each operator (`|`, `;`, `&&`)
// and the words after it, where the `cd`s it opens with go (null with none), as typed, whether the shell fills in
// any of a word (`$X`, `$(…)`), and whether it was typed as one command, no operator in it. The folder it starts in is
// not known: an earlier call's `cd` may still hold. A word is all its quoted and plain pieces with nothing between them,
// its quotes off, so a value joined to a pattern (`PASS="…"`) is never a word of its own. A command that prints nothing
// (`|| true`), and a last `echo` of words that hold no key, is left out, since no line with a key is its. A new line is
// a `;`, but for one after an operator. Null where the shell would do more than run those words: a redirect, a group.
const EXPANSION = /\$[\w$!?#@*-]|\$\{[^}]*\}|\$\([^()]*\)|`[^`]*`/.source;
const QUOTED = `'[^']*'|"(?:[^"\`$\\\\]|\\\\[^\\n]|\\$(?![\\w({$!?#@*-])|${EXPANSION})*"`;
const TOKEN = new RegExp(`[ \\t]*(?:2>(?:&1|/dev/null)(?![^\\s|;&])|#[^\\n]*|([|;&]+|\\n)\\s*|((?:${QUOTED}|\\\\[^\\n]|\\$(?![\\w({$!?#@*'"-])|${EXPANSION}|[^\\s|;&<>\`$()'"\\\\])+))[ \\t]*`, 'y');
const PIECE = /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\(.)/gs;
const expandsIn = (word) => /`|\$[\w({$!?#@*-]/.test(word.replace(PIECE, (_, single, double) => (double ?? '').replace(/\\./gs, '')));
const THEN = /^(?:;|&&|\|\|)$/;
const silent = ([run, ...words], last) => run === 'true' || run === ':'
  || (last && (!run || (run === 'echo' && !words.some((w) => /[$`]/.test(w)) && !keyPrefixesIn(words.join(' ')).length)));
// A path as typed, from the folder `dir` where one is given.
const HOMED = /^~[^/]*(?:\/|$)/;
const typedPath = (file, dir) => (!file || !dir || isAbsolute(file) || HOMED.test(file) ? file : `${dir.replace(/\/+$/, '')}/${file}`);
function shellParts(command) {
  const parts = [[]], text = command.trim().replace(/\\\n/g, ' ');
  let expands = false;
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const token = TOKEN.exec(text);
    if (!token) return null;
    if (token[1] === '\n') { if (parts.at(-1).length) parts.push(';', []); } // a line of a comment alone runs nothing
    else if (token[1]) parts.push(token[1], []);
    else if (token[2]) {
      expands ||= expandsIn(token[2]);
      parts.at(-1).push(token[2].replace(PIECE, (_, single, double, plain) => single ?? plain ?? double.replace(/\\(["\\$`])/g, '$1')));
    }
  }
  const alone = parts.length === 1;
  let dir = null;
  while (parts[0][0] === 'cd' && parts[0].length === 2 && parts[0][1] !== '-' && parts[1] === '&&') { dir = typedPath(parts[0][1], dir); parts.splice(0, 2); }
  for (let i = parts.length - 1; i > 0; i -= 2) {
    const last = i === parts.length - 1;
    if (THEN.test(parts[i - 1]) && (last || THEN.test(parts[i + 1])) && silent(parts[i], last)) parts.splice(i - 1, 2);
  }
  return { parts, dir, expands, alone };
}
// What a filter, as its words, does to the lines piped into it, where each one it prints still starts as it did:
// { program, numbered }, `numbered` where it puts a number before the line. Else null: it prints a part of a line,
// has a flag not known here, or reads a file of its own. Each: its flags, those that take a value, and how many
// words it takes.
const GREPS = [/[ivwEFGPxnsah]/, /[ABCme]/, 1];
const KEEPS = { grep: GREPS, egrep: GREPS, fgrep: GREPS, rg: [/[ivwFPxnNsSau]/, /[ABCme]/, 1], head: [/q/, /n/, 0], tail: [/q/, /n/, 0],
  sort: [/[nrufgbdihsVM]/, /[kt]/, 0], uniq: [/[diu]/, /[fs]/, 0], cat: [/[uv]/, /(?!)/, 0], cut: [/(?!)/, /[cb]/, 0] };
const KEEPS_LONG = /^--(?:line-buffered|color=(?:never|auto)|invert-match|ignore-case|fixed-strings|extended-regexp|perl-regexp|word-regexp|line-number|numeric-sort|reverse|unique|key=.+|lines=\d+)$/;
function keepsStart([run = '', ...args]) {
  const program = run.split('/').at(-1);
  if (!Object.hasOwn(KEEPS, program)) return null;
  const [plain, valued, takes] = KEEPS[program];
  let words = 0, pattern = false, numbered = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { words += args.length - i - 1; break; }
    if (a.startsWith('--')) {
      if (!KEEPS_LONG.test(a)) return null;
      numbered ||= a === '--line-number';
    } else if (/^[-+]\d+$/.test(a)) continue; // `head -20`
    else if (!/^-./.test(a)) words++;
    else for (let j = 1; j < a.length; j++) {
      if (valued.test(a[j])) {
        const value = a.slice(j + 1) || (args[++i] ?? ''); // cut-ok: a flag's value, whole
        if (program === 'cut' && !/^1?-\d+$/.test(value)) return null;
        pattern ||= a[j] === 'e';
        break;
      }
      if (!plain.test(a[j])) return null;
      numbered ||= takes === 1 && a[j] === 'n';
    }
  }
  return words > (pattern ? 0 : takes) ? null : { program, numbered };
}
// The one file a Bash command (shellParts) prints, by its path as typed, where its output does not say: a plain read
// (readerFile), a program of ONE_FILE given one file or a `git show <commit>:<file>`, after a `cd` or piped through
// filters. A search's pattern may be a credential, so a flag not known here, which may take the next word as its
// value, names nothing. -> { file, folder }, `folder` where the path may be a directory's, or null.
const SEARCH = /^-(?:[nicEFGPwHhsovxa]+|[ABCm]\d+)$/;
// Each program: the flags it may have, and the words it takes before the file.
const ONE_FILE = { grep: [SEARCH, 1], egrep: [SEARCH, 1], fgrep: [SEARCH, 1], rg: [/^-(?:[nicFPwHsovxaN]+|[ABCm]\d+)$/, 1],
  jq: [/^-[rcMSej]+$/, 1], awk: [/^-F.+$/, 1], cut: [/^-[dfcb].+$/, 0], sort: [/^-[nrufb]+$/, 0], uniq: [/^-[cdu]+$/, 0] };
const FILTERS = /^(?:head|tail|sort|uniq|[ef]?grep|rg|cut|tr|sed|awk|jq|cat|nl)$/;
// `<commit>:<file>`. A commit may hold a colon in braces (`HEAD^{/fix: x}`, `main@{10:00}`).
const COMMIT_FILE = /^(?!-)(?:[^\s:{]|\{[^}]*\})+:(.+)$/;
function printedFile({ parts, dir }) {
  const [read, ...rest] = parts;
  if (!rest.every((p, i) => (i % 2 ? FILTERS.test(p[0]) : p === '|'))) return null;
  const [run = '', ...args] = read;
  const program = run.split('/').at(-1);
  // A glob may be several files.
  const only = (file) => (file && !/[*?{]/.test(file) ? { file, folder: program === 'rg' } : null);
  if (program === 'git') return only(args[0] === 'show' && args.length === 2 && COMMIT_FILE.exec(args[1])?.[1]);
  if (!Object.hasOwn(ONE_FILE, program)) return only(typedPath(readerFile([program, ...args]), dir));
  const [known, before] = ONE_FILE[program];
  // `-A 3` as `-A3`, so a count is never taken for a word.
  const words = args.flatMap((a, i) => (/^-[ABCm]$/.test(a) && /^\d+$/.test(args[i + 1]) ? [a + args[i + 1]] : /^-[ABCm]$/.test(args[i - 1]) && /^\d+$/.test(a) ? [] : [a]));
  const operands = words.filter((a) => !a.startsWith('-'));
  if (operands.length !== before + 1 || operands[before].includes('=') || words.some((a) => a.startsWith('-') && !known.test(a))) return null;
  return only(typedPath(operands[before], dir));
}
// How the lines a Bash command prints open with their file's name, where it is one search, or several, that puts a
// name on every line, piped at most through filters that keep the start of a line (keepsStart): each search as { files, sure, revs, context, numbered, heading, cut, clipped }, else null.
//   files     the paths it was given: a name it prints opens with one of them, as typed (but for a git grep)
//   sure      whether it puts a name on every line. One given a single path may not: that may be a file.
//   revs      the words of a git grep that may be a commit, each { rev, sure }: one that is no commit is a path
//   context   whether it prints lines beside a match too
//   numbered  whether every line has its number after the name
//   heading   whether it prints a file's name on a line of its own, above that file's lines, not on each of them
//   cut       whether a filter may have dropped a line and kept one below it
//   clipped   whether a filter keeps only the start of each line, so another line's name may be a part of one
// A flag not known here may change what a line opens with, or take the next word as its value, so it is null too.
const SEARCHES = { grep: [/[nicEFGPwHsovxabIrR]/, /[ABCmef]/], rg: [/[nicFPwHsovxaNULuS.]/, /[ABCmefgtTEMj]/], git: [/[nicEFGPwHsovaIr]/, /[ABCmef]/] };
const LONG_PLAIN = /^--(?:hidden|no-ignore|no-heading|with-filename|ignore-case|smart-case|fixed-strings|extended-regexp|perl-regexp|line-number|no-line-number|recursive|word-regexp|no-messages|text|follow|only-matching|untracked|cached|color=never|heading|break)$/;
const LONG_VALUED = /^--(glob|iglob|type|type-not|include|exclude|exclude-dir|regexp|file|max-count|max-depth)(=|$)|^--(?:after-|before-)?context=/;
// A commit by its text. A branch's name may be a file's too.
const REV = /^(?:HEAD|(?=[a-f]*\d)[\da-f]{7,40})(?:[~^]\d*)*$/;
function searchNames([run = '', ...args]) {
  let program = run.split('/').at(-1).replace(/^[ef]grep$/, 'grep');
  if (program === 'git') {
    while (args[0] === '--no-pager' || args[0] === '-C') args.splice(0, args[0] === '-C' ? 2 : 1);
    if (args.shift() !== 'grep') return null;
  }
  if (!Object.hasOwn(SEARCHES, program)) return null;
  const [plain, valued] = SEARCHES[program];
  const files = [];
  let paths = null; // how many words came before a `--`
  let pattern = false, context = false, numbered = false, heading = false, always = program === 'git', recursive = program !== 'grep';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-') return null;
    if (a === '--') { paths = files.length; files.push(...args.slice(i + 1)); break; }
    if (!a.startsWith('-')) { files.push(a); continue; }
    const long = LONG_VALUED.exec(a);
    if (long) {
      if (long[1] === 'regexp' || long[1] === 'file') pattern = true;
      if (!long[1]) context = true;
      if (long[2] === '') i++;
    } else if (a.startsWith('--')) {
      if (!LONG_PLAIN.test(a)) return null;
      always ||= a === '--with-filename';
      recursive ||= a === '--recursive';
      if (/^--(?:no-)?line-number$/.test(a)) numbered = a === '--line-number';
      if (/^--(?:no-)?heading$/.test(a)) heading = a === '--heading';
    } else if (/^-\d+$/.test(a) && program !== 'rg') context = true;
    else for (let j = 1; j < a.length; j++) {
      const flag = a[j];
      if (valued.test(flag)) {
        pattern ||= flag === 'e' || flag === 'f';
        context ||= /[ABC]/.test(flag);
        if (j === a.length - 1) i++;
        break;
      }
      if (!plain.test(flag)) return null;
      always ||= flag === 'H';
      recursive ||= /[rR]/.test(flag);
      if (/[nN]/.test(flag)) numbered = flag === 'n';
    }
  }
  if (!pattern) { if (!files.length) return null; files.shift(); if (paths) paths--; }
  if (!files.length && !recursive) return null; // it reads its input
  const git = program === 'git';
  // A git grep puts no blank line above a name, so one is not told from the lines beside a match.
  if (heading && (program === 'grep' || (git && context))) return null;
  const revs = git ? files.slice(0, paths ?? files.length) : []; // cut-ok: a list, the words before a `--`
  return { files: git ? [] : files, sure: always || files.length !== 1 || /^(?:\.\.?|~)$|\/$/.test(files[0]), context, numbered, heading, cut: false, clipped: false,
    revs: revs.map((r) => ({ rev: r.split(':')[0], sure: paths !== null || r.includes(':') || REV.test(r) })) };
}
function namedLines({ parts }) {
  const found = [];
  for (let i = 0; i < parts.length; i += 2) {
    if (i && parts[i - 1] === '|') {
      // Nothing is known of a filter's input where no search feeds it (`true | tail -1`), nor of where a name is once a
      // filter puts a number before it, or may drop or move the line it has to itself.
      const search = found.at(-1), filter = keepsStart(parts[i]);
      if (!search || !filter || filter.numbered || (search.heading && !/^(?:cat|head|tail)$/.test(filter.program))) return null;
      if (filter.program === 'cut') search.clipped = true;
      else if (!/^(?:cat|head)$/.test(filter.program)) search.cut = true; // `head` drops lines at the end only
    } else if (i && !THEN.test(parts[i - 1])) return null;
    else {
      const search = searchNames(parts[i]);
      if (!search) return null;
      found.push(search);
    }
  }
  return found.length ? found : null;
}
// Whether `name` is the path `given` to a search or under it, by its text: a search prints a name as its path was
// typed, a glob's and a `~`'s as the shell expanded it.
const HOME = /^(?:\/(?:Users|home)\/[^/\s]+|\/root)(?=\/|$)/;
function under(name, given) {
  if (/^~(?:\/|$)/.test(given)) return HOME.test(name) && under(name.replace(HOME, '.'), given.replace('~', '.'));
  const fixed = given.split(/[*?[{]/)[0];
  if (fixed !== given) return fixed.includes('/') && name.startsWith(fixed) && name !== fixed;
  return name === given || name.startsWith(given.endsWith('/') ? given : `${given}/`);
}
// The file that line `at` of `lines`, all that a command's `searches` (namedLines) printed, opens with the name of or
// has it above, or null where the output does not prove one: a word of the file must never be shown as its name. Any
// of the searches may have printed the line, so each must read the same name for it. Where one may print no names, each
// must prove it (printsName) or the name be under a path that a search was given. A line of a file may open with a few
// words and a colon, so a name with a space needs the proof of every search.
function openingFile(at, lines, searches) {
  if (searches.length > 1 && searches.some((s) => s.heading)) return null;
  const names = new Set(searches.map((s) => (s.heading ? headingFile(at, lines, s) : readName(lines[at], lines, s))));
  const [name] = names;
  if (names.size !== 1 || !name || /^\d+$/.test(name)) return null;
  if (searches.every((s) => printsName(name, s))) return name;
  return !/\s/.test(name) && searches.some((s) => s.files.some((f) => under(name, f))) ? name : null;
}
// Whether `name`, read in what one search printed, is no text of a file: the search names every line, was given a path
// that the name is under (no glob, which may be a folder that a command in the file starts with), or numbers its lines,
// so that only a name comes before the number. A line beside a match in a file not named opens with its own number.
const printsName = (name, { files, sure, context, numbered }) => sure || files.some((f) => !/[*?[{]/.test(f) && under(name, f)) || (numbered && !(context && /^\d+-/.test(name)));
// The file whose name is above line `at` of `lines`, all that one search with a `heading` printed, or null. Only a line
// with its number is told from a name: with none, a name may be a line of a file. A name holds no colon, as an error
// (`rg: src: …`) does, nor is it a line that the Bash tool adds, for a command that failed or an output cut short.
const TOOL_LINE = /^Exit code \d+$|^\.\.\. ?\[/;
function headingFile(at, lines, { files, sure, revs, context, numbered, cut, clipped }) {
  if (!numbered || clipped) return null;
  const result = context ? /^(?:\d+[:-]|--$)/ : /^\d+:/;
  let n = at;
  while (n >= 0 && result.test(lines[n])) n--;
  if (n === at) return null;
  // No name above the first line: the one file it was given.
  if (n < 0) return sure || cut || context || /[*?[{]/.test(files[0]) ? null : files[0];
  const rev = revs.find((r) => lines[n].startsWith(`${r.rev}:`))?.rev;
  const name = rev ? lines[n].slice(rev.length + 1) : lines[n];
  return name.includes(':') || TOOL_LINE.test(name) ? null : name;
}
// The name `line` opens with if one search printed it, or null. A match is `<file>:…` and a line beside one
// `<file>-…`; where lines are numbered, the number and the same mark again come next. A name holds no colon.
const NUMBER = /(?=([:-])\d+\1)/g;
function readName(line, lines, { revs, context, numbered, clipped }) {
  // `l` less the commit it opens with, or '' where that may be a file's name and the rest its text.
  const lessRev = (l) => {
    const r = revs.find(({ rev }) => l.startsWith(`${rev}:`));
    if (!r) return l;
    const rest = l.slice(r.rev.length + 1);
    if (r.sure) return rest;
    // After a file's name comes the line's number, and after a commit another name and a colon, or a dash for a line
    // beside a match.
    if (numbered) return /^\d+:/.test(rest) ? l : rest;
    return context || rest.includes(':') ? '' : l;
  };
  const text = lessRev(line);
  if (numbered) {
    // Every place the name may end. One alone is where it ends; of several, the one another line proves. None is after
    // an indent, as in `app.yml-4-  # 2026-12-25`.
    const ends = (l) => {
      const word = /^[^:]*/.exec(l)[0].length;
      const all = [...l.matchAll(NUMBER)].filter((m) => m.index && m.index <= word && (context || m[1] === ':')).map((m) => l.slice(0, m.index)); // cut-ok: a file's name, whole
      return all.filter((n) => !all.some((s) => n.startsWith(s) && /^[:-]\d+[:-]\s/.test(n.slice(s.length)))); // cut-ok: what follows a name
    };
    const names = ends(text);
    if (names.length < 2) return names[0] ?? null;
    if (clipped) return null;
    const proven = new Set(lines.map((l) => ends(lessRev(l))).filter((n) => n.length === 1).flat());
    const left = names.filter((n) => proven.has(n));
    return left.length === 1 ? left[0] : null;
  }
  // With no number, nothing shows where the name of a line beside a match ends (`app.yml-  my key:`), whatever the lines
  // around it say. It has a dash after its name, so only a match can open with a name that has none.
  const name = /^([^:]+):/.exec(text)?.[1] ?? null;
  return context && name?.includes('-') ? null : name;
}
// The file a line names itself, where no search known here printed it: a path with a folder, an extension and a line
// number (`src/app.ts:12:`). Not a changed line of a diff (`+src/app.ts:12:`), one with a number between dashes, nor
// one with a dash where `command` may print the lines beside a match, since the name may then end at the dash.
const PATH_LINE = /^(?![+-])([^\s:]*\/[^\s:/]*\.\w{1,8}):\d+:/;
const BESIDE = /\s-(?:\w*[ABC]|\d)|context/;
function lineFile(line, command) {
  const path = PATH_LINE.exec(line)?.[1];
  return !path || /-\d+-/.test(path) || (path.includes('-') && BESIDE.test(command)) ? null : path;
}
// The one path a search was given (`printed`, printedFile), where `line` shows that it is a file: null where the line
// opens with a name in that path, which is then a folder, or where a filter may have taken that name off (`searches`
// null). The line must open with its number, or the path have an extension. The Grep tool prints a name from the
// folder an earlier `cd` left, so its line must open with its number and hold no other: a name comes before one.
const ONLY_NUMBER = /^\d+(?=[:-])(?!.*([:-])\d+\1)/;
function searchedFile(line, printed, searches) {
  if (!printed || searches?.length !== 1 || !searches[0].files.length) return null;
  if (printed.tool) return searches[0].numbered && ONLY_NUMBER.test(line) ? printed.file : null;
  if (searches[0].files.some((f) => under(line, f.endsWith('/') ? f : `${f}/`))) return null;
  return /^\d+[:-]/.test(line) || /\.\w+$/.test(printed.file) ? printed.file : null;
}
// Whether a Bash command (shellParts) is one `git diff`, `git show`, `git log -p` or `gh pr diff` alone, whose output
// is then all that git printed: no other command's line can pass for a part of a hunk, and no filter dropped one. Not
// one told to write names its own way or to compare any two files, nor a `git show` of a file, which may be a patch.
const PATCH = /^(?:-p|-u|-U\d*|--patch|--unified(?:=\d+)?)$/;
const RENAMED = /^--(?:src-prefix|dst-prefix|no-index)\b/;
function printsDiff({ parts: [[run = '', ...args]], alone }) {
  if (!alone || args.some((a) => RENAMED.test(a))) return false;
  const program = run.split('/').at(-1);
  if (program === 'gh') return args[0] === 'pr' && args[1] === 'diff';
  if (program !== 'git') return false;
  while (/^(?:--no-pager|-P|-C|-c)$/.test(args[0])) args.splice(0, /^-[Cc]$/.test(args[0]) ? 2 : 1);
  const [sub, ...words] = args;
  if (sub === 'log') return words.some((w) => PATCH.test(w));
  const paths = words.indexOf('--');
  if (sub === 'show') return !words.some((w, i) => (paths < 0 || i < paths) && (COMMIT_FILE.test(w) || /^:(?![/!(^])/.test(w)));
  // Two paths, one outside the repo, are compared as any two files, and named less the `/` they start with.
  const given = words.slice(paths + 1).filter((w) => !w.startsWith('-'));
  return sub === 'diff' && !(given.length === 2 && given.some((w) => /^(?:\/|~|\.\.(?:\/|$))/.test(w)));
}
// Whether a command that is no such diff alone, nor a search, may have printed a diff among its `lines`: its text speaks
// of git or a diff anywhere, or a line is a hunk's first, whole or cut. No line then shows where its key sat, as it may
// be a diffed file's text. A diff can be run in too many ways to tell which, so a mention is enough, but for one process
// list alone or piped through filters that run nothing and read no file (keepsStart), the shell filling in no word.
const holdsDiff = (command, run, lines) => (/\bgit|\bgh\b|diff|patch/i.test(command)
  && !(run && !run.expands && /^(?:.*\/)?(?:ps|pgrep)$/.test(run.parts[0][0]) && run.parts.slice(1).every((p, i) => (i % 2 ? keepsStart(p) : p === '|'))))
  || lines.some((l) => /^@+ -\d+(?:,\d+)? [+-]\d/.test(l));
// The file that each of `lines`, all that one diff alone (printsDiff) printed, is a part of, or null: only a line that
// a hunk's own counts (`@@ -3,7 +3,8 @@`) cover. A merge's combined diff (`@@@`) names none. `prefixed` is whether git
// was left to put its `a/` and `b/` before a name.
const DIFF_FILE = /^(?:--- a|\+\+\+ b)\/([^\t\n]+)/;
const HUNK = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;
function hunkFiles(lines, prefixed) {
  const out = lines.map(() => null);
  let files = null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('\\ ')) continue; // no newline at the end of the file
    const hunk = files && HUNK.exec(lines[i]);
    if (!hunk) {
      const old = /^--- ([^\t\r]+)/.exec(lines[i - 1] ?? '')?.[1], now = /^\+\+\+ ([^\t\r]+)/.exec(lines[i])?.[1];
      files = old && now && HUNK.test(lines[i + 1] ?? '') ? diffNames(old, now, prefixed) : null;
      continue;
    }
    out[i] = files.now;
    let before = Number(hunk[1] ?? 1), after = Number(hunk[2] ?? 1); // the lines of each version still to come
    for (; i + 1 < lines.length && (before || after); i++) {
      const mark = lines[i + 1][0] ?? ' ';
      if (mark === '\\') continue;
      if (!/[ +-]/.test(mark) || (mark !== '+' && !before) || (mark !== '-' && !after)) break;
      if (mark !== '+') before--;
      if (mark !== '-') after--;
      out[i + 1] = mark === '-' ? files.old : files.now;
    }
  }
  return out;
}
// The names in a diff's `---` and `+++` lines, less the `a/` and `b/` that git puts before them. A file added or
// deleted has one name.
function diffNames(old, now, prefixed) {
  const names = [old, now].map((n) => (n === '/dev/null' ? null : n));
  const [a, b] = names.map((n) => (n ? /^([abciow])\//.exec(n)?.[1] : null));
  const [o, n] = prefixed && a !== undefined && b !== undefined && a !== b ? names.map((x) => x && x.replace(/^\w\//, '')) : names;
  return { old: o ?? n, now: n ?? o };
}
// Where in `text` each key sat, as far as it shows: the one file its call printed (`printed`, printedFile), else
// the file whose diff it is in, the program of a process list's line, or the file the line names. `command` is the
// Bash command that printed the text ('' for none), `run` its words (shellParts), `diff` whether it is one diff alone
// (printsDiff), and `searches` how its lines name their file (namedLines). Each once.
function keyOrigins(text, { command = '', run, file: printed = null, diff = false, search: searches = null }) {
  if (printed && !printed.folder) return [`in the file ${shownPath(printed.file)}`];
  const out = new Set();
  const lines = text.split('\n');
  if (!diff && !searches && holdsDiff(command, run, lines)) return [];
  const diffed = diff ? hunkFiles(lines, !run.parts[0].includes('--no-prefix')) : null;
  for (const [at, line] of lines.entries()) {
    if (!line.includes('PRIVATE KEY-----') && !keyPrefixesIn(line).length) continue;
    const program = !diffed && listedProgram(line, run);
    const file = diffed ? diffed[at] : (searches ? openingFile(at, lines, searches) : lineFile(line, command)) ?? searchedFile(line, printed, searches);
    if (program) out.add(`in the command line of ${program}`);
    else if (file) out.add(`in the file ${shownPath(file)}`);
  }
  return [...out];
}

// When a log line was written, as it says, or null.
const lineTime = (o) => { const v = o?.timestamp ?? o?.written_at; return Number.isFinite(Date.parse(v)) ? v : null; };
// When a worker log's session began (ms, NaN where no line says: its first dated line, desk's own `at`
// lines before the session included) and its working directory (its init line's, else null).
function sessionStart(text) {
  let began = NaN;
  for (const line of text.split('\n')) {
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (!Number.isFinite(began)) began = Date.parse(lineTime(o) ?? o?.at);
    if (o?.type === 'system' && typeof o.cwd === 'string') return { began, cwd: o.cwd };
  }
  return { began, cwd: null };
}

// Where each key in stream-json text was printed: the tool call whose result (or own input) held it,
// the worker's own text or a sub-agent's (a line with a parent_tool_use_id), or a log line of no message. -> [{ prefixes, source }], one per source in the
// order first seen. A result whose call was in an earlier read (a resumed session) is named by its id.
// `held` is each text of that source that held a key, [{ root, strings, file, at }]: the session's working
// directory, the strings, the one file printed where the call was a plain read of one (fileRead), and the
// timestamp of its line, a line with none taking the one before it (null where there was none by then).
// `strings` hold key material: they are for looking for the key in the repo only, and scanSession keeps
// none of them. `from` is the programs and files its keys sat in, where its text or its call shows them
// (keyOrigins) and `source` does not already name the file. `cwd` is the session's working directory where
// `text` starts after its init line.
export function transcriptSources(text, cwd = null) {
  const calls = new Map();
  const reads = new Map();
  const found = new Map();
  const held = new Map();
  const prints = new Map(); // what each call prints: { command, run, file, diff, search }, or { named } where its label names the file
  const from = new Map();
  let at = null;
  const note = (source, strings, call = null, print = prints.get(call) ?? {}) => {
    const holding = strings.filter((s) => keyPrefixesIn(s).length);
    if (!holding.length) return;
    held.set(source, [...(held.get(source) ?? []), { root: cwd, strings: holding, file: reads.get(call) ?? null, at }]);
    found.set(source, [...new Set([...(found.get(source) ?? []), ...holding.flatMap(keyPrefixesIn)])]);
    const origins = print.named ? [] : holding.flatMap((s) => keyOrigins(s, print));
    if (origins.length) from.set(source, [...new Set([...(from.get(source) ?? []), ...origins])]);
  };
  const strings = (v) => transcriptStrings(JSON.stringify(v ?? null));
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { note('a log line that is not JSON', transcriptStrings(line)); continue; }
    at = lineTime(o) ?? at;
    if (o?.type === 'system' && typeof o.cwd === 'string') cwd = o.cwd;
    // A message's content is a list of blocks, or its text alone.
    const content = [o?.message?.content ?? []].flat();
    for (const c of content) {
      if (c?.type !== 'tool_use' || !c.id) continue;
      calls.set(c.id, callLabel(c.name, c.input));
      const file = fileRead(c.name, c.input, cwd);
      if (file) reads.set(c.id, file);
      if (c.name === 'Bash' && typeof c.input?.command === 'string') {
        const run = shellParts(c.input.command) ?? undefined;
        // A word that the shell fills in may be a flag, or several words.
        const typed = run && !run.expands ? run : null;
        prints.set(c.id, { command: c.input.command, run, file: typed && printedFile(typed), diff: !!typed && printsDiff(typed), search: typed && namedLines(typed) });
      } else if (c.name === 'Grep') {
        const { path, context, ...i } = c.input ?? {};
        // The tool prints a name from the session's directory where it is in there, else whole.
        const given = typeof path !== 'string' ? [] : cwd ? [relative(cwd, resolve(cwd, path)), resolve(cwd, path)] : [path];
        const sure = !given[0]; // no path, or the session's directory
        const beside = !!(context || i['-A'] || i['-B'] || i['-C']);
        prints.set(c.id, { command: 'grep', file: typeof path === 'string' ? { file: path, folder: true, tool: true } : null,
          search: [{ files: sure ? [] : given, sure, revs: [], context: beside, numbered: i['-n'] !== false, cut: true }] });
      }
      else if (typeof c.input?.file_path === 'string') prints.set(c.id, { named: true });
    }
    // A result line's top-level copy of the output (tool_use_result) is the same call's.
    const results = content.filter((c) => c?.type === 'tool_result');
    const callOf = (id) => calls.get(id) ?? `a tool call (${id || 'no id'}) from an earlier part of the log`;
    for (const c of content) {
      if (c?.type === 'tool_use') note(`${callLabel(c.name, c.input)}, in its own input`, strings(c.input), null, { named: prints.get(c.id)?.named });
      else if (c?.type === 'tool_result') note(`the output of ${callOf(c.tool_use_id)}`, strings(c.content), c.tool_use_id);
      else if (o.type === 'assistant') note(o.parent_tool_use_id ? 'a sub-agent\'s own text' : 'the worker\'s own text', strings(c));
      else note(`a ${o.type || 'log'} message`, strings(c));
    }
    const rest = { ...o, message: o.message ? { ...o.message, content: undefined } : undefined };
    const only = results.length === 1 ? results[0].tool_use_id : null;
    note(results.length === 1 ? `the output of ${callOf(only)}` : `a ${o.type || 'log'} line`, strings(rest), only);
  }
  return [...found].map(([source, prefixes]) => ({ prefixes, source, ...(from.has(source) ? { from: from.get(source) } : {}), held: held.get(source) }));
}

// The one file a tool call prints, as an absolute path, else null: a Read call's file_path, or a Bash
// command that is one plain read of one file (`cat f`, `head -n 40 f`, `tail -20 f`, `sed -n '1,9p' f`,
// `nl f`) with no pipe, redirect, substitution or second command. A relative path is the session's
// working directory's (its init line's cwd); with none known it is not taken.
// Each reader, and whether its -n and -c take a value (head and tail; sed's -n takes none).
const READERS = { cat: false, nl: false, head: true, tail: true, sed: false };
const VALUED = /^-[nc]$/;
const absolute = (file, cwd) => (!file ? null : isAbsolute(file) ? file : cwd ? resolve(cwd, file) : null);
export function fileRead(name, input, cwd = null) {
  if (name === 'Read') return typeof input?.file_path === 'string' ? absolute(input.file_path, cwd) : null;
  if (name !== 'Bash' || typeof input?.command !== 'string' || /[|;&<>`$()\n\\]/.test(input.command.trim())) return null;
  const words = shellParts(input.command)?.parts[0];
  const file = words ? readerFile(words) : null;
  // The log may not say where a home folder is.
  return file && HOMED.test(file) ? null : absolute(file, cwd);
}
// The one file a reader's `words` print, as typed.
function readerFile([cmd, ...args]) {
  if (!Object.hasOwn(READERS, cmd ?? '')) return null;
  const operands = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (READERS[cmd] && VALUED.test(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    operands.push(a);
  }
  // sed's first operand is its script, not a file.
  const paths = cmd === 'sed' ? operands.slice(1) : operands;
  return paths.length === 1 ? paths[0] : null;
}

// Whether a printed key is the repo's own is one question with one rule, however it was printed (judgeKey):
//   committed  commits made before the session began hold it
//   unchecked  a git read failed, or only a later commit holds it, which may be the worker's own commit of
//              a key that leaked to it
//   leaked     every commit was read and none holds it
// A text holding several keys is leaked where any one is. A session's leaked keys are kept apart from its
// unchecked ones (readKeys), so an unchecked key never hides a leak, nor does settling it clear one.
//
// The repo's config and files are the worker's, so git only reads, and runs nothing that config could
// name: no textconv or external diff, fsmonitor and hooks are off, and no transport may start
// (GIT_ALLOW_PROTOCOL, which a repo's protocol.*.allow cannot widen), so a partial clone's lazy fetch of a
// missing blob fails rather than run its remote's uploadpack or sshCommand. The key goes to git only on
// its stdin, so no process list shows it.
const GIT_READ = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never', '-c', 'log.showSignature=false', '-c', 'core.quotePath=false'];
const GIT_READ_ENV = { GIT_ALLOW_PROTOCOL: 'none', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' };
// What git printed, or null where it failed. An exit status of `none` is an answer of nothing, not a failure.
function gitText(dir, args, { input = '', timeout = 10_000, none = 0 } = {}) {
  const r = spawnSync('git', [...GIT_READ, '-C', dir, ...args],
    { timeout, input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...GIT_READ_ENV } });
  return r.status === 0 || r.status === none ? r.stdout.toString('utf8') : null;
}
// The commit that worktree `root` has checked out, or null where there is none to read.
const headOf = (root) => (root && existsSync(root) && gitText(root, ['rev-parse', '--verify', 'HEAD'])?.trim()) || null;
// Every line of `commit` that holds any of `material`, as one text, or null where it cannot be read.
const linesAt = (dir, commit, material) => gitText(dir, ['grep', '-a', '-h', '-F', '--no-color', '--no-textconv', '--no-recurse-submodules', '-f', '-', commit, '--', ':/'],
  { input: `${material.join('\n')}\n`, none: 1 });
// The changes made by the pushed commits, and by those under `head` where given, to files with a line that
// could hold a key of the kinds `prefixes` names: [{ at, text }], `at` (ms) when each was committed, or
// null where checkout `dir`'s history could not be read in time. Searched by the key's kind, never the key.
// A private key's body can change under a BEGIN line that does not, so for one every change to such a file
// is read. What a merge added by itself is in no such change: linesAt finds it in a commit that has it.
// Never `--text`: it matches images and audio line by line, which took git to 36 GB on a repo of 11,000
// commits. So a key only a binary file holds is found by linesAt alone: one it does not reach (gone before the
// session, on another branch, or with the worktree gone) reads as leaked or unchecked, an ask too many, never
// one too few.
const HISTORY_MS = 60_000;
function changesIn(dir, head, prefixes) {
  const mark = `commit-${randomUUID()}`;
  const log = (...args) => gitText(dir, ['log', '--remotes', ...(head ? [head] : []), `--format=${mark} %ct`, '-p', '-U0', '--no-renames',
    '--no-color', '--no-textconv', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', ...args], { timeout: HISTORY_MS });
  let out = log('-E', '-G', keyLineRegex(prefixes));
  if (out && prefixes.includes('private key')) {
    const files = [...new Set([...out.matchAll(new RegExp(DIFF_FILE, 'gm'))].map((m) => m[1]))];
    const all = files.length ? log('--full-history', '--', ...files.map((f) => `:(top,literal)${f}`)) : '';
    out = all === null ? null : out + all;
  }
  return out === null ? null : out.split(`${mark} `).slice(1).map((c) => ({ at: parseInt(c, 10) * 1000, text: c }));
}
// Whether the key material in `strings` is the repo's own: { is, why }, `is` by the rule above and `why`
// what an unchecked one could not be settled by. Looked for in the last commit before the session (`began`,
// ms) under the one checked out in its worktree `root`, which is quick, then in the history of the main
// checkout `repo` (`root`'s own where none is given). `history` keeps each history read.
function judgeKey(strings, { repo, root, began, prefixes, history }) {
  const dir = repo ?? root;
  if (!dir) return { is: 'leaked' };
  const keys = strings.map(keyMaterialIn);
  const material = [...new Set(keys.flatMap((k) => k.material))];
  const shapeless = { is: 'unchecked', why: 'in which nothing is shaped like a generated key' };
  if (!material.length) return shapeless;
  const head = headOf(root);
  let failed = !head;
  const without = (left, text) => {
    if (text === null) failed = true;
    return text ? left.filter((m) => !text.includes(m)) : left;
  };
  const dated = Number.isFinite(began);
  let left = material;
  if (dated && head) {
    const base = gitText(dir, ['rev-list', '-1', `--min-age=${Math.floor(began / 1000)}`, head])?.trim() ?? null;
    left = without(left, base && linesAt(dir, base, left));
    if (!left.length) return { is: 'committed' };
  }
  const id = JSON.stringify([dir, head, keyLineRegex(prefixes)]);
  if (!history.has(id)) history.set(id, changesIn(dir, head, prefixes));
  const changes = history.get(id);
  const textOf = (cs) => cs.map((c) => c.text).join('\n');
  if (!changes) failed = true;
  else if (dated) {
    left = without(left, textOf(changes.filter((c) => c.at <= began)));
    if (!left.length) return { is: 'committed' };
  }
  // What is left is in no commit from before the session. Is it in a later one?
  if (changes) left = without(left, textOf(changes));
  if (left.length && head) left = without(left, linesAt(dir, head, left));
  if (!left.length) return { is: 'unchecked', why: dated ? 'which only a commit made since its session began holds' : 'which a commit holds, in a log that does not say when its session began' };
  const vague = new Set(keys.flatMap((k) => k.vague));
  if (!failed && left.some((m) => !vague.has(m))) return { is: 'leaked' };
  if (vague.size) return shapeless;
  return { is: 'unchecked', why: `which no commit that could be read holds, ${root && !existsSync(root) ? 'its worktree gone' : 'a git read having failed'}` };
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
// Which keys `strings` hold, for telling one asked about before without keeping it: part of the SHA-256 of
// each piece of its key material. A piece under MARK_MIN characters could be guessed from its digest, so it
// has none: a private key's short last line, beside its others.
const MARK_MIN = 16;
const marksOf = (strings) => [...new Set(strings.flatMap((s) => keyMaterialIn(s).material).filter((m) => m.length >= MARK_MIN).map((m) => digest(m).slice(0, 16)))]; // cut-ok: hex
// The marks of every key an exposure log of the repo has an ask for, open or answered: each batch keeps its own
// log, archived ones included, and all their asks are on the one needs-you.
function askedMarks(stateDir) {
  const states = new Set([stateDir, ...stateFolders(repoStateOf(stateDir))]);
  return new Set([...states].flatMap((s) => {
    markOlder(s);
    return jsonlRows(exposureLog(s)).flatMap((r) => r.marks ?? []);
  }));
}
// Gives each ask's line of the exposure log written before lines held `marks` its own, once: those of the keys
// in what was read of its session's log, or none where that log is gone.
function markOlder(stateDir) {
  const found = new Map(jsonlRows(exposureLog(stateDir)).filter((e) => !e.marks && !e.log && !e.asked_before)
    .map((e) => [JSON.stringify(e), marksRead(stateDir, e)]));
  addToExposures(stateDir, (e) => { const marks = found.get(JSON.stringify(e)); return marks ? { marks } : null; });
}
// -> marks, or null where a log of the ticket could not be read, to be tried again
function marksRead(stateDir, { key, session }) {
  const dir = join(stateDir, 'logs');
  try {
    for (const name of existsSync(dir) ? readdirSync(dir) : []) {
      if (LOG.exec(name)?.[1] !== key) continue;
      const buf = logBytes(join(dir, name)), whole = buf.toString('utf8');
      if (!whole.includes(`"session_id":"${session}"`)) continue;
      const read = buf.subarray(0, readSeen(stateDir)[session]?.bytes ?? buf.length).toString('utf8');
      return [...new Set(transcriptSources(read, sessionStart(whole).cwd).flatMap((s) => s.held.flatMap((h) => marksOf(h.strings))))];
    }
    return [];
  } catch { return null; }
}

// The security ask for session `session` of ticket `key` whose transcript holds keys with `prefixes`,
// printed where `sources` (transcriptSources) says: the first few, then how many more.
const SOURCES_SHOWN = 5;
const ORIGINS_SHOWN = 3;
const originText = (from = []) => (from.length ? `, ${from.slice(0, ORIGINS_SHOWN).join(' and ')}${from.length > ORIGINS_SHOWN ? ` and ${from.length - ORIGINS_SHOWN} more` : ''}` : '');
const quoted = (ps) => ps.map((p) => `"${p}"`).join(', ');
// A source whose key is committed in the repo says so (`committed`), and when every source is one the ask
// says the key is committed in the repo, not leaked to the worker.
export const securityText = (session, key, prefixes, sources = []) => {
  const shown = sources.slice(0, SOURCES_SHOWN).map((s) => `${s.source}${s.committed ? ', a key committed in the repo' : ''} (${quoted(s.prefixes)}${originText(s.from)})`);
  const more = sources.length > SOURCES_SHOWN ? `; and ${sources.length - SOURCES_SHOWN} more` : '';
  const printed = shown.length ? ` Printed by: ${shown.join('; ')}${more}.` : '';
  if (sources.length && sources.every((s) => s.committed)) {
    return `Security: worker session ${session} (${key}) read a key committed in the repo, starting ${quoted(prefixes)}.${printed} It is committed in the repo, not leaked to the worker: if it is a real key, rotate it and take it out of the repo.`;
  }
  return `Security: worker session ${session} (${key}) has a key in its transcript, starting ${quoted(prefixes)}.${printed} Rotate it, then find how it reached the worker: workers hold no keys. A key with no known prefix (an AWS secret access key) is not detected. Answer ${REAL_KEY} if it is one, which fails the phase gate, or ${FALSE_ALARM} if what matched is not a real key, which the gate then leaves out.`;
};
// The worker session and ticket a leak's ask names, or null for any other ask. A committed key's names no leak.
const LEAK_ASK = /^Security: worker session (\S+) \(([^)]*)\) has a key in its transcript/;
export function leakIn(ask) {
  const m = ask?.kind === 'security' ? LEAK_ASK.exec(String(ask.text ?? '')) : null;
  return m && { session: m[1], key: m[2] };
}

// Whether `file` is in the worktree `root`.
const inside = (root, file) => {
  const path = root ? relative(root, file) : '';
  return !!path && path.split('/')[0] !== '..' && !isAbsolute(path);
};
// The keys that stream-json `text`, a part of the log `whole`, holds: { prefixes, sources, committed,
// times, leaked, unchecked, passed }, or no more than `prefixes` and `passed` where it holds none; `passed` is
// the crash reporter's annotations whose keys were passed over (lessClientKeys). Each text that held a key is
// judged by itself (judgeKey):
//   committed  whether every one is the repo's own; a source is where all it printed are
//   unchecked  where any could not be settled, which source printed each and why it could not
//   times      (ISO) when the keys `committed` answers for showed: the unchecked ones where there are any,
//              else the leaked ones, else all of them
//   leaked     when the leaked ones showed, where there are unchecked ones too
// A source that printed only committed keys whose marks are all in `askedOf()` (askedMarks) is `known`; every
// other has its `marks` (marksOf).
// A key with no timestamp by its line takes the text's first, else `fallback` (ms). A plain read of one file
// outside the worktree is looked for in that file's own repo too: a clone the worker may read. Given neither
// the main checkout `repo` nor a working directory in the log, there is no commit to look in and every key
// is taken for leaked.
function readKeys(text, whole, fallback, repo = null, history = new Map(), askedOf = () => new Set()) {
  const over = new Set();
  const prefixes = transcriptKeys(text, over);
  const passed = [...over];
  if (!prefixes.length) return { prefixes, passed };
  const asked = askedOf();
  const { began, cwd } = sessionStart(whole);
  const checked = new Map(); // each text judged once
  const look = (root, strings, away) => {
    const here = judgeKey(strings, { repo, root, began, prefixes, history });
    const top = away && here.is !== 'committed' ? gitText(dirname(away), ['rev-parse', '--show-toplevel'])?.trim() : null;
    const there = top ? judgeKey(strings, { repo: top, root: top, began, prefixes, history }) : null;
    return there && there.is !== 'leaked' ? there : here;
  };
  const judge = ({ root, strings, file }) => {
    const away = file && !inside(root, file) ? file : null;
    const id = JSON.stringify([root, strings, away]);
    if (!checked.has(id)) checked.set(id, look(root, strings, away));
    return checked.get(id);
  };
  const first = Date.parse(/"timestamp":"([^"]+)"/.exec(text)?.[1]);
  const start = new Date(Number.isFinite(first) ? first : fallback).toISOString();
  const shown = { committed: new Set(), unchecked: new Set(), leaked: new Set() };
  const open = new Set();
  const sources = transcriptSources(text, cwd).map(({ held, ...s }) => {
    const found = held.map((h) => {
      const { is, why } = judge(h);
      shown[is].add(h.at ?? start);
      if (is === 'unchecked') open.add(`printed by ${s.source}, ${why}`);
      return is;
    });
    const committed = found.every((is) => is === 'committed');
    const marks = held.map((h) => marksOf(h.strings));
    const known = committed && marks.every((ms) => ms.length && ms.every((m) => asked.has(m)));
    return { ...s, ...(committed ? { committed } : {}), ...(known ? { known } : { marks: [...new Set(marks.flat())] }) };
  });
  // A key no source is named for was judged by nothing.
  if (prefixes.some((p) => !sources.some((s) => s.prefixes.includes(p)))) shown.leaked.add(start);
  const times = (is) => [...shown[is]].sort();
  const leaked = times('leaked');
  if (!open.size) return { prefixes, passed, sources, committed: !leaked.length, times: leaked.length ? leaked : times('committed') };
  return { prefixes, passed, sources, committed: false, times: times('unchecked'), ...(leaked.length ? { leaked } : {}), unchecked: [...open].join('; and ') };
}

// What exposure line `e`, the log's or one unscanned() gives, says of its session: { leaked, open, cleared },
// when the keys known to have leaked showed, when those not settled did, and when what the person answered was
// a false alarm did (left out where there is none). Only the person's own answer counts: with any other, the line reads as unanswered.
export function keysOf(e) {
  const times = e.committed ? [] : e.times ?? [e.at];
  const said = e.answer?.by === 'person' ? e.answer.chose : null;
  if (said === FALSE_ALARM) return { leaked: [], open: [], cleared: [...(e.leaked ?? []), ...times] };
  const open = !!e.unchecked && said !== REAL_KEY;
  return { leaked: [...(e.leaked ?? []), ...(open ? [] : times)], open: open ? times : [] };
}

const readSeen = (stateDir) => { try { return JSON.parse(readFileSync(keyScanPath(stateDir), 'utf8')) ?? {}; } catch { return {}; /* none yet */ } };
// Where session `session`'s log `buf` is read from: `was` bytes of it read before (one shorter than that is
// a new round's, read from its start), or further on where a person settled what it held by then (a
// `log` in the exposure log). Matched by content, so a settled log stays settled once it is moved aside.
const resumeAt = (stateDir, session, was, buf) => Math.max(was <= buf.length ? was : 0,
  ...jsonlRows(exposureLog(stateDir)).filter((r) => r.session === session && r.log?.bytes <= buf.length && digest(buf.subarray(0, r.log.bytes)) === r.log.sha256)
    .map((r) => r.log.bytes));

// The keys in the worker logs under `stateDir` written to since `since` (ms) that no pass has scanned yet:
// a live worker's, one that exited after the last pass, or a round moved aside unread (desk-env.mjs
// rotateRound: `<KEY>.log.round<n>`, gzipped). -> an exposure line for each that holds one. Reads only: the
// pass still scans and asks. Each key is looked for in the commits of the main checkout `repo`. An
// `unchecked` line has `stop` too, what to tell the person: the exposure line that settles its keys, a line
// rather than a moved log, so a key that did leak still counts whatever becomes of the log. A log that
// cannot be read is an unchecked line of no known time, since a key in it would be missed.
const LOG = /^(.+)\.log(?:\.round\d+(?:\.gz)?)?$/;
const logBytes = (path) => { const buf = readFileSync(path); return path.endsWith('.gz') ? gunzipSync(buf) : buf; };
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
      buf = logBytes(join(dir, name));
    } catch (e) {
      const stop = `worker log ${name} could not be read for keys (${e.message})`;
      return [{ key, session: null, committed: false, times: [null], unchecked: stop, stop }];
    }
    // A worker session's lines carry its id; a log with none is no worker session's.
    const whole = buf.toString('utf8');
    const session = /"session_id":"([^"]+)"/.exec(whole)?.[1];
    if (!session) return [];
    const from = resumeAt(stateDir, session, Number(seen[session]?.bytes) || 0, buf);
    if (from === buf.length) return [];
    const { sources, passed, unchecked, ...found } = readKeys(buf.subarray(from).toString('utf8'), whole, mtimeMs, repo, history);
    if (!found.prefixes.length) return [];
    if (!unchecked) return [{ key, session, ...found }];
    // Up to the last whole line, so one still being written is read again once it is all there.
    const lines = buf.lastIndexOf(10) + 1;
    const bytes = lines > from ? lines : buf.length;
    const row = JSON.stringify({ at: new Date().toISOString(), key, session, ...found, log: { bytes, sha256: digest(buf.subarray(0, bytes)) } });
    return [{ key, session, ...found, unchecked,
      stop: `worker log ${join(dir, name)} holds a key (${found.prefixes.join(', ')}) ${unchecked}, so whether the key is the repo's own is not known: once you have checked it, add this line to ${exposureLog(stateDir)}, with "committed" changed to true if every key so printed is the repo's own, or left false if one leaked: ${row}` }];
  });
}

// Reads session `session`'s log `log` past where it was last read, and asks once (`ask(text, choice)`, `choice`
// the options addAsk takes, null for a committed key) where it holds a key. -> { prefixes, text } when it asked, else null. A log that cannot be read is null,
// and is read again next time. The ask goes before what was read is saved, so an ask that throws leaves
// the log to be read again rather than lost. Each key is looked for in the commits of the main checkout
// `repo`, and one that cannot be settled says so on its exposure line (`unchecked`), so the Phase 2 gate
// is not decided on it. What a person settled already (unscanned) is not asked about again.
// Nor is a key committed in the repo that any session's ask was about: a source that printed only such keys is
// left out of the ask, and with no other source there is no ask, only its exposure line.
// Keys passed over (lessClientKeys), and those asked about before, are a line each to `say(text)`, once what was
// read is saved.
export function scanSession({ stateDir, key, session, log, ask, say = () => {}, repo = null, now = Date.now() }) {
  if (!session || !log) return null;
  const seen = readSeen(stateDir);
  let buf, mtimeMs;
  try { ({ mtimeMs } = statSync(log)); buf = readFileSync(log); } catch { return null; }
  const was = Number(seen[session]?.bytes) || 0;
  if (buf.length === was) return null;
  const { sources: all = [], passed, ...found } = readKeys(buf.subarray(resumeAt(stateDir, session, was, buf)).toString('utf8'), buf.toString('utf8'), mtimeMs, repo, new Map(), () => askedMarks(stateDir));
  const known = all.filter((s) => s.known);
  const marks = [...new Set(all.flatMap((s) => s.marks ?? []))];
  const sources = all.filter((s) => !s.known).map(({ marks: _, ...s }) => s);
  const holds = (some, p) => some.some((s) => s.prefixes.includes(p));
  // A prefix no source is named for stays in the ask.
  const prefixes = found.prefixes.filter((p) => holds(sources, p) || !holds(known, p));
  const text = prefixes.length ? securityText(session, key, prefixes, sources) : null;
  const record = (row) => addExposure(stateDir, { at: new Date(now).toISOString(), key, session, ...found, ...row });
  if (text) {
    // A key committed in the repo is no exposure whatever is said of it, so its ask is no choice.
    const asked = ask(text, found.committed ? null : ALERT_CHOICE);
    record({ prefixes, ...(asked?.id != null ? { ask: asked.id } : {}), marks });
  } else if (known.length) record({ asked_before: true });
  delete seen[session];
  seen[session] = { key, bytes: buf.length, ...(found.prefixes.length ? { prefixes: found.prefixes } : {}) };
  const names = Object.keys(seen);
  for (const n of names.slice(0, Math.max(0, names.length - KEPT))) delete seen[n];
  writeJsonAtomic(keyScanPath(stateDir), seen);
  if (passed.length) say(`${key}: the key scan passed over Google's own client keys in the command line of crashpad_handler (${passed.join(', ')})`);
  if (known.length) say(`${key}: the key scan did not ask again about a key committed in the repo that was already asked about (${quoted([...new Set(known.flatMap((s) => s.prefixes))])})`);
  return text ? { prefixes, sources, text } : null;
}

// scanSession for worker `key`'s session, its log under batch state `stateDir`, that never throws: what a
// pass says of it goes to `say(text)`: the key it asked about, keys passed over, or the scan that did not
// finish. -> scanSession's.
export function scanWorker({ stateDir, key, session, repo = null, ask, say }) {
  try {
    const found = scanSession({ stateDir, key, session, repo, log: join(stateDir, 'logs', `${key}.log`), ask, say });
    if (found) say(`${key}: ${found.text}; on needs-you`);
    return found;
  } catch (e) {
    say(`${key}: its transcript's key scan did not finish (${e.message}), so a key in it may not be on needs-you; a pass reads it again only if this worker runs again`);
    return null;
  }
}
