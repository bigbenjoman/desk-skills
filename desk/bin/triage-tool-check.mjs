#!/usr/bin/env node
// The PreToolUse hook of a triage call on Claude (triage-claude.mjs): it decides every tool call, and
// what it does not know it refuses.
//
//   triage-tool-check.mjs <policy.json>    the call's JSON on stdin; exit 0 allows it, exit 2 refuses it
//
// Bash runs one plain git read of tracked code, its subcommand and options from READS, and what runs is
// this file's own quoting of the words it parsed. Read opens a file the checkout tracks, or one under the
// policy's other folders. The policy: { root, folders, envFiles }, all but the last real paths.
//
// It imports Node's own modules alone, and its caller turns any other end of it into a refusal.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

const MAX_COMMAND = 4000;
// Each subcommand's options: `flags` take no value, `values` take one after `=`, `short` are the one-letter
// flags, which may be joined, and `shortValues` those with a value, joined or as the next word.
const SHOWN = ['--stat', '--numstat', '--shortstat', '--summary', '--name-only', '--name-status', '--patch', '--no-patch', '--no-color', '--no-renames', '--find-renames', '--ignore-all-space'];
const LOG = ['--oneline', '--no-decorate', '--decorate', '--abbrev-commit', '--no-abbrev-commit'];
const FORMATS = ['--format', '--pretty', '--date', '--unified', '--abbrev'];
const READS = {
  show: { flags: [...SHOWN, ...LOG], values: FORMATS, short: 'psw', shortValues: 'U' },
  diff: { flags: SHOWN, values: ['--unified', '--abbrev', '--diff-filter'], short: 'psw', shortValues: 'U' },
  log: { flags: [...SHOWN, ...LOG, '--all', '--branches', '--remotes', '--merges', '--no-merges', '--first-parent', '--follow', '--reverse', '--graph', '--regexp-ignore-case', '--extended-regexp', '--fixed-strings', '--all-match'],
    values: [...FORMATS, '--grep', '--author', '--since', '--until', '--after', '--before', '--max-count', '--skip', '--diff-filter'], short: 'psiEFw', shortValues: 'nSGU' },
  grep: { flags: ['--line-number', '--ignore-case', '--files-with-matches', '--files-without-match', '--name-only', '--count', '--word-regexp', '--extended-regexp', '--fixed-strings', '--perl-regexp', '--basic-regexp', '--only-matching', '--heading', '--break', '--show-function', '--function-context', '--no-color', '--full-name', '--all-match', '--and', '--or', '--not'],
    values: ['--max-depth', '--max-count', '--context', '--after-context', '--before-context'], short: 'nilLcwEFPGohHIrpWv', shortValues: 'ABCem' },
  'ls-tree': { flags: ['--name-only', '--name-status', '--long', '--full-name', '--full-tree', '--object-only'], values: ['--abbrev'], short: 'rdtl', shortValues: '' },
  'for-each-ref': { flags: ['--ignore-case'], values: ['--sort', '--count', '--format', '--merged', '--no-merged', '--contains', '--no-contains', '--points-at'], short: '', shortValues: '' },
  'rev-parse': { flags: ['--verify', '--quiet', '--short', '--abbrev-ref', '--symbolic-full-name'], values: ['--short'], short: 'q', shortValues: '' },
  'merge-base': { flags: ['--all', '--is-ancestor', '--octopus'], values: [], short: 'a', shortValues: '' },
};
// Options whose value is text to look for, not a path or a revision.
const TEXT = new Set(['--grep', '--author', '-S', '-G', '-e']);
const NUMBER = new Set(['--unified', '--max-count', '--skip', '--max-depth', '--context', '--after-context', '--before-context', '--count', '--abbrev', '--short', '-U', '-n', '-A', '-B', '-C', '-m']);

class Refused extends Error {}
const no = (why) => { throw new Refused(why); };

// `text` as the words of one simple command. Outside quotes only characters no shell acts on are taken.
export function words(text) {
  if (typeof text !== 'string' || !text.trim()) no('there is no command');
  const s = text;
  if (s.length > MAX_COMMAND) no('the command is too long');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s)) no('a command is one line of plain text');
  const out = [];
  let word = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === ' ') { if (word !== null) out.push(word); word = null; continue; }
    if (c === "'" || c === '"') {
      const end = s.indexOf(c, i + 1);
      if (end < 0) no('a quote is not closed');
      const inner = s.slice(i + 1, end);
      if (c === '"' && /[$`\\!]/.test(inner)) no('double quotes may not hold $, `, \\ or !: use single quotes');
      word = (word ?? '') + inner;
      i = end;
      continue;
    }
    if (!/[A-Za-z0-9_.\/:@%+,=~^-]/.test(c) || (word === null && /[=~]/.test(c))) no(`${JSON.stringify(c)} is not taken outside single quotes: run one plain command, with no pipe, redirect, variable or glob`);
    word = (word ?? '') + c;
  }
  if (word !== null) out.push(word);
  return out;
}

const parts = (p) => p.split('/');
const isEnv = (p, envFiles) => {
  const low = p.toLowerCase().replace(/^(\.\/)+/, '');
  return parts(low).some((x) => x.startsWith('.env')) || envFiles.some((f) => low === f.toLowerCase() || low.endsWith(`/${f.toLowerCase()}`));
};
// A path git is given: inside the checkout, and neither an env file nor git's own folder.
function safePath(p, envFiles) {
  if (/^[\/~:]/.test(p) || /^[A-Za-z]:[\\/]/.test(p) || p.includes('\\')) no(`${p}: give a path relative to the checkout`);
  if (parts(p).includes('..')) no(`${p} leaves the checkout`);
  if (parts(p.toLowerCase()).includes('.git')) no(`${p} is git's own folder`);
  if (isEnv(p, envFiles)) no(`${p} is an env file`);
}
// A revision, or `<revision>:<path>`, or a path given with no `--`.
function safeRev(w, envFiles) {
  if (w.startsWith('-') || w.startsWith(':')) no(`${w} is not taken`);
  const at = w.indexOf(':');
  if (at >= 0) safePath(w.slice(at + 1), envFiles);
  safePath(at >= 0 ? w.slice(0, at) : w, envFiles);
}

const quoted = (w) => (/^[A-Za-z0-9_.\/:@%+,-][A-Za-z0-9_.\/:@%+,=-]*$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`);

// The one git command `text` asks for, as it is to run; throws Refused for anything else.
export function gitCommand(text, { envFiles = [] } = {}) {
  const [program, sub, ...rest] = words(text);
  if (program !== 'git') no(`${program} is not run here: Bash takes git alone, and the Read tool opens files`);
  if (!Object.hasOwn(READS, sub ?? '')) no(`git ${sub ?? ''} is not one of ${Object.keys(READS).join(', ')}`);
  const takes = READS[sub];
  const options = [];
  const revs = [];
  const paths = [];
  let patterns = 0;
  let patch = false;
  const value = (name, v) => {
    if (v === undefined || v === '') no(`${name} needs a value`);
    if (NUMBER.has(name) && !/^\d+$/.test(v)) no(`${name} takes a number`);
    // A signature is checked by a program of its own.
    if (['--format', '--pretty', '--sort'].includes(name) && /%G|signature/i.test(v)) no(`${name}=${v} is not taken`);
    if (!TEXT.has(name) && !['--format', '--pretty'].includes(name) && isEnv(v, envFiles)) no(`${v} is an env file`);
    return v;
  };
  let i = 0;
  for (; i < rest.length && rest[i] !== '--'; i++) {
    const w = rest[i];
    if (w.startsWith('--')) {
      const at = w.indexOf('=');
      const name = at < 0 ? w : w.slice(0, at);
      if (at < 0 ? !takes.flags.includes(name) : !takes.values.includes(name)) no(`git ${sub} ${name}${at < 0 ? '' : '='} is not taken: write each option out in full, a value after =`);
      options.push(at < 0 ? w : `${name}=${value(name, w.slice(at + 1))}`);
      if (['--patch', '--unified'].includes(name)) patch = true;
    } else if (/^-\d+$/.test(w) && ['log', 'grep'].includes(sub)) options.push(w);
    else if (w.startsWith('-')) {
      if (w === '-') no('- is not taken');
      for (let k = 1; k < w.length; k++) {
        const f = w[k];
        if (takes.shortValues.includes(f)) {
          const v = value(`-${f}`, w.slice(k + 1) || rest[++i]);
          if (f === 'e') { options.push('-e', v); patterns += 1; } else options.push(`-${f}${v}`);
          if (f === 'U') patch = true;
          break;
        }
        if (!takes.short.includes(f)) no(`git ${sub} -${f} is not taken`);
        options.push(`-${f}`);
        if (f === 'p') patch = true;
      }
    } else if (sub === 'grep' && !patterns) { options.push('-e', w); patterns += 1; }
    else { safeRev(w, envFiles); revs.push(w); }
  }
  for (const p of rest.slice(i + 1)) { safePath(p, envFiles); paths.push(p); }
  if (sub === 'grep' && !patterns) no('git grep needs a pattern');
  const blobs = revs.filter((r) => r.includes(':')).length;
  if (sub === 'diff' && blobs && (blobs !== 2 || revs.length !== 2 || paths.length)) no('git diff of a <revision>:<path> takes two of them and nothing else');
  // What prints file content leaves the env files out, tracked or not.
  const prints = sub === 'grep' || (['diff', 'show'].includes(sub) && !blobs) || (sub === 'log' && (patch || paths.length > 0));
  if (sub === 'log' && options.includes('--follow') && prints) no('git log --follow is not taken with a patch or a path');
  const left = prints ? [...(paths.length ? [] : ['.']), ...['**/.env*', '**/.env*/**', ...envFiles.flatMap((f) => [f, `**/${f}`])].map((g) => `:(exclude,icase,glob)${g}`)] : [];
  const fixed = { show: ['--no-ext-diff', '--no-textconv', '--no-show-signature'], log: ['--no-ext-diff', '--no-textconv', '--no-show-signature'], diff: ['--no-ext-diff', '--no-textconv'], grep: ['--no-textconv'] }[sub] ?? [];
  const tail = [...paths, ...left];
  return ['git', sub, ...fixed, ...options, ...revs, ...(tail.length ? ['--', ...tail] : [])].map(quoted).join(' ');
}

const inside = (p, dir) => { const r = relative(dir, p); return r !== '' && r !== '..' && !r.startsWith('../') && !isAbsolute(r); };
// Whether the Read tool may open `path`; throws Refused where it may not.
export function readable(path, { root, folders = [], envFiles = [] }) {
  if (typeof path !== 'string' || !isAbsolute(path)) no('Read takes an absolute path');
  let real;
  try { real = realpathSync.native(path); } catch { no(`${path} does not exist`); }
  if (!statSync(real).isFile()) no(`${path} is not a file`);
  for (const p of [path, real]) if (isEnv(p, envFiles)) no(`${path} is an env file`);
  if (folders.some((d) => inside(real, d))) return;
  if (!inside(real, root)) no(`${path} is outside what triage reads`);
  try {
    execFileSync('git', ['-C', root, 'ls-files', '--error-unmatch', '--', relative(root, real)],
      { stdio: 'ignore', timeout: 10_000, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } });
  } catch { no(`${path} is not a file the checkout tracks`); }
}

// One tool call decided.   -> the hook's answer; throws Refused
export function decide(call, policy) {
  const input = call?.tool_input ?? {};
  const allow = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', permissionDecisionReason: 'one of triage\'s reads', ...(updatedInput ? { updatedInput } : {}) } });
  if (call?.tool_name === 'Bash') return allow({ command: gitCommand(input.command, policy), description: 'A git read' });
  if (call?.tool_name === 'Read') { readable(input.file_path, policy); return allow(); }
  return no(`${call?.tool_name} is not a tool triage uses`);
}

if (import.meta.main) {
  try {
    const policy = JSON.parse(readFileSync(process.argv[2], 'utf8'));
    if (!isAbsolute(policy.root ?? '') || !Array.isArray(policy.folders) || !Array.isArray(policy.envFiles)) throw new Error('the policy is not readable');
    process.stdout.write(JSON.stringify(decide(JSON.parse(readFileSync(0, 'utf8')), policy)));
  } catch (e) {
    console.error(`Refused: ${e.message}`);
    process.exitCode = 2;
  }
}
