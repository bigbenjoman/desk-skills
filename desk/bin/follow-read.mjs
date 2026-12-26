#!/usr/bin/env node
// The follow-step checker's one way to search and read files (follow-steps.mjs): its only Bash allow
// rule is `node <bin>/follow-read.mjs <cmd> <args>`. desk runs the command itself, without a shell,
// once every argument has passed this file's check:
//
//   - <cmd> is one of rg, grep, find, ls, cat, head, tail, wc and jq;
//   - every flag is one this file lists for that command, written whole (no abbreviated long option),
//     so nothing writes, runs a program, follows a link, reads a list of paths or a filter from a file,
//     reads the environment or never ends;
//   - every operand that names a file, and the directory it runs in, resolves under one of the roots
//     the checker was started with, walked one component at a time as the kernel walks it (a symlink
//     resolved where it is met, `..` applied after it, never to the text): the repo, the
//     state directories, ~/.desk-autopilot/maintenance, the machine's GitHub call log; never the repo's
//     credentials directory;
//   - no argument holds the value of one of the checker's environment variables (a token passed as a
//     pattern would come back in an error message, and so in a PR comment), the account name and the
//     names in the roots' and home directory's paths aside.
//
// The shell the Bash tool runs has already expanded quotes, globs and variables, so what is checked is
// argv exactly as the command gets it. The command runs with no stdin, a bare environment (PATH and
// LC_ALL only: no RIPGREP_CONFIG_PATH, no GREP_OPTIONS), rg with --no-config, and a time limit.
//
// The roots come from DESK_FOLLOW_ROOTS, JSON {roots: [<dir>…], creds: <dir>|null}, which startFollow
// sets in the checker's environment; a command line that set it itself would not match the allow rule.
//
//   node follow-read.mjs <cmd> <args>…   exit: the command's own, or 2 with `follow-read: refused: <why>`
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOTS_ENV = 'DESK_FOLLOW_ROOTS';
export const READ_TIMEOUT_MS = 60_000;

// Each command's flags: `bool` take no value; `value` take one, of the kind named: `num` a count,
// `text` a pattern, glob, type or variable name, never a path. Short flags may be clustered (`-in`);
// a short value flag may carry its value glued (`-A3`) or take the next argument. A long value flag
// takes `--name=value` or `--name value`. `operands` says what each operand is: `path`, or for rg and
// grep `pattern` first unless -e gave one, for find paths up to the first predicate, for jq the filter
// first. find's predicates are listed whole, as find spells them, each with its value kind or none.
const NUM = 'num', TEXT = 'text';
export const SUBCOMMANDS = {
  rg: {
    bool: ['-n', '--line-number', '-N', '--no-line-number', '-i', '--ignore-case', '-s', '--case-sensitive', '-S', '--smart-case', '-F', '--fixed-strings',
      '-w', '--word-regexp', '-x', '--line-regexp', '-c', '--count', '-l', '--files-with-matches', '--files-without-match', '-o', '--only-matching',
      '-v', '--invert-match', '-H', '--with-filename', '-I', '--no-filename', '--no-heading', '--heading', '--hidden', '--no-ignore', '-u', '--files',
      '--json', '--column', '-U', '--multiline', '-a', '--text', '--color=never', '--no-messages'],
    value: { '-e': TEXT, '--regexp': TEXT, '-g': TEXT, '--glob': TEXT, '--iglob': TEXT, '-t': TEXT, '--type': TEXT, '-T': TEXT, '--type-not': TEXT,
      '-A': NUM, '--after-context': NUM, '-B': NUM, '--before-context': NUM, '-C': NUM, '--context': NUM, '-m': NUM, '--max-count': NUM,
      '-d': NUM, '--max-depth': NUM, '--sort': TEXT, '--sortr': TEXT },
    operands: 'pattern', first: ['--no-config'],
  },
  grep: {
    bool: ['-n', '--line-number', '-i', '--ignore-case', '-c', '--count', '-l', '--files-with-matches', '-L', '--files-without-match', '-v', '--invert-match',
      '-w', '--word-regexp', '-x', '--line-regexp', '-o', '--only-matching', '-h', '--no-filename', '-H', '--with-filename', '-s', '--no-messages',
      '-r', '--recursive', '-E', '--extended-regexp', '-F', '--fixed-strings', '-G', '--basic-regexp', '-a', '--text', '-I', '-q', '--quiet'],
    value: { '-e': TEXT, '--regexp': TEXT, '-A': NUM, '--after-context': NUM, '-B': NUM, '--before-context': NUM, '-C': NUM, '--context': NUM,
      '-m': NUM, '--max-count': NUM, '--include': TEXT, '--exclude': TEXT, '--exclude-dir': TEXT },
    operands: 'pattern',
  },
  find: {
    predicates: { '-name': TEXT, '-iname': TEXT, '-path': TEXT, '-ipath': TEXT, '-type': TEXT, '-maxdepth': NUM, '-mindepth': NUM, '-mtime': TEXT, '-mmin': TEXT,
      '-size': TEXT, '-newer': 'path', '-empty': null, '-print': null, '-print0': null, '-not': null, '!': null, '-o': null, '-or': null, '-a': null, '-and': null, '(': null, ')': null },
    operands: 'find',
  },
  ls: { bool: ['-l', '-a', '-A', '-h', '-t', '-r', '-S', '-1', '-d', '-R', '-F', '--all', '--human-readable'], value: {}, operands: 'path' },
  cat: { bool: ['-n', '--number', '-A', '--show-all'], value: {}, operands: 'path' },
  head: { bool: ['-q', '-v'], value: { '-n': NUM, '--lines': NUM, '-c': NUM, '--bytes': NUM }, operands: 'path' },
  tail: { bool: ['-q', '-v'], value: { '-n': NUM, '--lines': NUM, '-c': NUM, '--bytes': NUM }, operands: 'path' },
  wc: { bool: ['-l', '--lines', '-c', '--bytes', '-w', '--words', '-m', '--chars', '-L', '--max-line-length'], value: {}, operands: 'path' },
  jq: { bool: ['-r', '--raw-output', '-c', '--compact-output', '-s', '--slurp', '-e', '--exit-status', '-j', '--join-output', '-S', '--sort-keys', '-n', '--null-input', '-M', '--monochrome-output'],
    value: {}, pair: ['--arg'], operands: 'jq' },
};
export const READ_COMMANDS = Object.keys(SUBCOMMANDS);
// A jq filter may not read the environment or load a module.
const JQ_REFUSED = /\$ENV\b|\benv\b|\bimport\b|\binclude\b|\binput_filename\b|\$__prog_args\b|\bgetpath\s*\(\s*\[\s*"ENV/;

const refused = (why) => ({ ok: false, why });
const under = (p, dir) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
// Where the kernel would land for path `p` opened from directory `cwd`: each component taken in turn,
// a symlink resolved where it is met and `..` applied to the real directory reached so far, never to
// the text (`lnk/..` is the parent of lnk's target, not the directory holding lnk). Once a component
// does not exist, the rest is appended as written: nothing can be opened through it, so it points
// nowhere. -> the absolute path, or null when a `..` follows a component that does not exist (or
// cannot be resolved), which only a race could make readable.
function real(p, cwd = sep) {
  const s = String(p);
  let cur;
  try { cur = realpathSync(s.startsWith(sep) ? sep : cwd); } catch { return null; }
  const parts = s.split(sep).filter((x) => x !== '' && x !== '.');
  for (let i = 0; i < parts.length; i++) {
    if (parts[i] === '..') { cur = dirname(cur); continue; }
    const next = join(cur, parts[i]);
    try { cur = realpathSync(next); } catch {
      const rest = parts.slice(i + 1);
      return rest.includes('..') ? null : join(next, ...rest);
    }
  }
  return cur;
}

// The roots as the check uses them: each a real, existing directory that is neither / nor the home
// directory itself. -> { roots, creds } or { why }.
export function readRoots(raw, home = homedir()) {
  let d;
  try { d = JSON.parse(String(raw ?? '')); } catch { return { why: `${ROOTS_ENV} is not set to the checker's roots` }; }
  const roots = [];
  for (const r of Array.isArray(d?.roots) ? d.roots : []) {
    let rr;
    try { rr = realpathSync(String(r)); if (!statSync(rr).isDirectory()) continue; } catch { continue; }
    if (rr === sep || rr === real(home)) return { why: `a root may not be / or the home directory (${r})` };
    roots.push(rr);
  }
  if (!roots.length) return { why: `${ROOTS_ENV} names no existing directory` };
  return { roots, creds: d.creds ? real(resolve(String(d.creds))) ?? resolve(String(d.creds)) : null };
}

// Why `p`, an operand naming a file, is outside the roots, or null: one check, on its real path.
function pathWhy(p, { roots, creds, cwd }) {
  if (p === '') return 'an empty path';
  const r = real(p, cwd);
  if (r === null) return `${p}: a .. after a name that does not exist`;
  if (creds && under(r, creds)) return `${p}: the repo's credentials directory`;
  if (!roots.some((d) => under(r, d))) return `${p}: resolves to ${r}, outside ${roots.join(', ')}`;
  return null;
}

// The variables naming who runs the checker, not secrets: the account name is in every path under home.
const IDENTITY_ENV = ['USER', 'LOGNAME', 'USERNAME'];

// Whether `argv` (<cmd> <args>…) may run, run from `cwd` with roots `ctx`: { ok: true, cmd, args }, the
// command and the arguments to run it with, or { ok: false, why }. An argument holding an environment
// variable's value is refused, except a value naming who runs it (IDENTITY_ENV) or one that is a whole
// component of the home directory's path or a root's: those are already in every path the checker reads.
export function readVerdict(argv, { roots, creds = null, cwd = process.cwd(), env = process.env }) {
  const [cmd, ...args] = argv;
  const spec = Object.hasOwn(SUBCOMMANDS, cmd) ? SUBCOMMANDS[cmd] : null;
  if (!spec) return refused(`${cmd ?? '(nothing)'} is not one of ${READ_COMMANDS.join(', ')}`);
  const ctx = { roots, creds, cwd: resolve(cwd) };
  const here = pathWhy('.', ctx);
  if (here) return refused(`the directory it would run in: ${here}`);
  const named = new Set([env.HOME, homedir(), ...roots].flatMap((p) => String(p ?? '').split(sep)));
  const secret = Object.entries(env).filter(([k, v]) => k !== ROOTS_ENV && !IDENTITY_ENV.includes(k) && typeof v === 'string' && v.length >= 8 && !v.startsWith('/') && !named.has(v)).map(([, v]) => v);
  for (const a of args) if (secret.some((v) => a.includes(v))) return refused('an argument holds the value of an environment variable');
  const isValue = (kind, v, flag) => {
    if (v === undefined) return `${cmd} ${flag} needs a value`;
    if (kind === NUM) return /^[+-]?\d+$/.test(v) ? null : `${cmd} ${flag} takes a number, not ${v}`;
    if (kind === 'path') return pathWhy(v, ctx);
    return null;
  };
  // Operands are judged once every flag has been read: grep permutes its options and rg reads them all
  // before its positionals, so a -e/--regexp anywhere (or rg's --files, which takes no pattern) makes
  // every operand a file, the first one included.
  const ops = []; let patternGiven = false; let noPattern = false; let ended = false; let inPredicates = false;
  const operand = (a) => { ops.push(a); return null; };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (spec.operands === 'find') {
      if (!inPredicates && !(a.startsWith('-') || a === '!' || a === '(' || a === ')')) { const w = pathWhy(a, ctx); if (w) return refused(w); continue; }
      inPredicates = true;
      if (!Object.hasOwn(spec.predicates, a)) return refused(`find ${a} is not a predicate the checker may use`);
      const kind = spec.predicates[a];
      if (kind) { const w = isValue(kind, args[++i], a); if (w) return refused(w); }
      continue;
    }
    if (ended || a === '-' || !a.startsWith('-')) { const w = operand(a); if (w) return refused(w); continue; }
    if (a === '--') { ended = true; continue; }
    if (a.startsWith('--')) {
      const [name, glued] = a.includes('=') ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a, undefined];
      if (spec.bool.includes(a)) { if (cmd === 'rg' && a === '--files') noPattern = true; continue; }
      if (spec.pair?.includes(name) && glued === undefined) {
        if (args[i + 1] === undefined || args[i + 2] === undefined) return refused(`${cmd} ${name} needs a name and a value`);
        i += 2; continue;
      }
      const kind = spec.value[name];
      if (!kind) return refused(`${cmd} ${name} is not a flag the checker may use (each is written whole)`);
      const v = glued !== undefined ? glued : args[++i];
      const w = isValue(kind, v, name); if (w) return refused(w);
      if (name === '--regexp') patternGiven = true;
      continue;
    }
    // A short flag, or a cluster of them: each letter a listed flag, a value flag last or with its value glued.
    for (let k = 1; k < a.length; k++) {
      const f = `-${a[k]}`;
      if (spec.bool.includes(f)) continue;
      const kind = spec.value[f];
      if (!kind) return refused(`${cmd} ${f} is not a flag the checker may use`);
      const glued = a.slice(k + 1);
      const v = glued !== '' ? glued : args[++i];
      const w = isValue(kind, v, f); if (w) return refused(w);
      if (f === '-e') patternGiven = true;
      break;
    }
  }
  const skip = (spec.operands === 'pattern' && !patternGiven && !noPattern) || spec.operands === 'jq' ? 1 : 0;
  if (spec.operands === 'jq' && ops.length && JQ_REFUSED.test(ops[0])) return refused('a jq filter may not read the environment or load a module');
  for (const a of ops.slice(skip)) { const w = pathWhy(a, ctx); if (w) return refused(w); }
  return { ok: true, cmd, args: [...(spec.first ?? []), ...args] };
}

// Runs a passed verdict: the command's exit code, its output on this process's stdout and stderr.
export function runRead({ cmd, args }, { cwd = process.cwd(), env = process.env, timeout = READ_TIMEOUT_MS } = {}) {
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'], timeout, env: { PATH: env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' } });
  if (r.error?.code === 'ENOENT') { process.stderr.write(`follow-read: ${cmd} is not installed here\n`); return 127; }
  if (r.error) { process.stderr.write(`follow-read: ${cmd} ${r.error.code === 'ETIMEDOUT' ? `ran past ${timeout / 1000} s and was stopped` : r.error.message}\n`); return 124; }
  return r.status ?? 1;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) {
  const ctx = readRoots(process.env[ROOTS_ENV]);
  const v = ctx.why ? refused(ctx.why) : readVerdict(process.argv.slice(2), ctx);
  if (!v.ok) { process.stderr.write(`follow-read: refused: ${v.why}\n`); process.exit(2); }
  process.exit(runRead(v));
}
