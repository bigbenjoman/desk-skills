#!/usr/bin/env node
// Which environment variables hold a key: provider, cloud, chat or payment credentials a worker must
// never be given. Only fixed privileged handlers hold keys; a worker's worktree and test runs hold none.
//
//   env-secrets.mjs strip <src> <dest>   copy a dotenv file without its key lines; prints each name left out
//   env-secrets.mjs names                print each variable in this environment that holds a key
//
// A variable holds a key when its name says so (*_KEY, *_TOKEN, *SECRET*, *PASSWORD*) or its value
// starts with a known key prefix (sk-, sk_live_, sk_test_, xoxb-, AKIA). desk's own DESK_* variables
// are never keys: DESK_EXIT_KEY is a ticket id. Everything else in a file is copied as it is, so a
// file of non-secret settings comes through whole.
import { readFileSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SECRET_NAME = /(_KEY|_TOKEN)$|(^|_)SECRET|PASSWORD/i;
const SECRET_VALUE = /^(sk-|sk_live_|sk_test_|xoxb-|AKIA)/;
const DESK_OWN = /^DESK_/;

export const isSecretName = (name) => !DESK_OWN.test(name) && SECRET_NAME.test(name);
export const isSecretValue = (value) => SECRET_VALUE.test(String(value ?? '').trim().replace(/^["'`]/, ''));
export const isSecret = (name, value) => !DESK_OWN.test(name) && (isSecretName(name) || isSecretValue(value));

// `NAME=value`, `export NAME=value`, with spaces around `=` allowed, as dotenv readers take them.
const ASSIGN = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

// Whether a value opened with a quote is still open at the end of this line (a multi-line value).
function opens(value) {
  const q = value[0];
  if (!['"', "'", '`'].includes(q)) return null;
  for (let i = 1; i < value.length; i++) {
    if (q === '"' && value[i] === '\\') { i++; continue; }
    if (value[i] === q) return null;
  }
  return q;
}
const closes = (line, q) => {
  for (let i = 0; i < line.length; i++) {
    if (q === '"' && line[i] === '\\') { i++; continue; }
    if (line[i] === q) return true;
  }
  return false;
};

// The file's text with every key variable left out, a multi-line quoted value whole, and the names
// left out. A comment stands where each was, so a reader sees the variable exists and why it is empty.
export function stripEnvText(text) {
  const lines = text.split('\n');
  const out = [];
  const removed = [];
  for (let i = 0; i < lines.length; i++) {
    const m = ASSIGN.exec(lines[i]);
    if (!m) { out.push(lines[i]); continue; }
    const [, name, value] = m;
    const block = [lines[i]];
    const q = opens(value.trimStart());
    if (q) while (i + 1 < lines.length) { block.push(lines[++i]); if (closes(lines[i], q)) break; }
    if (isSecret(name, value)) {
      removed.push(name);
      out.push(`# ${name} left out by desk: workers hold no keys`);
    } else out.push(...block);
  }
  return { text: out.join('\n'), removed };
}

// The names in `env` whose variable holds a key, each a name a shell can unset.
export const secretEnvNames = (env = process.env) =>
  Object.entries(env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && isSecret(k, v)).map(([k]) => k);

function cli([cmd, ...args]) {
  if (cmd === 'strip' && args.length === 2) {
    const [src, dest] = args;
    const { text, removed } = stripEnvText(readFileSync(src, 'utf8'));
    writeFileSync(dest, text, { mode: statSync(src).mode & 0o777 });
    for (const n of removed) console.log(n);
    return 0;
  }
  if (cmd === 'names' && !args.length) {
    for (const n of secretEnvNames()) console.log(n);
    return 0;
  }
  console.error('usage: env-secrets.mjs strip <src> <dest> | env-secrets.mjs names');
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(cli(process.argv.slice(2)));
