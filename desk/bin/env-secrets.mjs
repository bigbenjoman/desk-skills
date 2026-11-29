#!/usr/bin/env node
// Which environment variables hold a key: provider, cloud, chat or payment credentials a worker must
// never be given. Only fixed privileged handlers hold keys; a worker's worktree and test runs hold none.
//
//   env-secrets.mjs strip <src> <dest>     copy a dotenv file without its key lines; prints each name left out
//   env-secrets.mjs names [--keep-runtime] print each variable in this environment that holds a key
//
// A variable holds a key when its name says so (*_KEY, *_TOKEN, *SECRET*, *PASSWORD*, `-` and `.`
// read as `_`) or its value starts with a known key prefix (SECRET_VALUE). A DESK_* or public
// client-side name (NOT_BY_NAME) is never a key by name (DESK_EXIT_KEY is a ticket id), though its
// value still can be. Everything else in a file is copied as it is, so a file of non-secret settings
// comes through whole.
//
// --keep-runtime leaves out the credentials the worker process itself and a dependency install run
// on (RUNTIME): spawn-worker.sh and setup-worktree.sh clear the rest, and a worker's test run clears
// those too (with-lock.sh).
import { readFileSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const SECRET_NAME = /(_KEY|_TOKEN)$|(^|_)SECRET|PASSWORD/i;
const SECRET_VALUE = new RegExp(`^(${['sk-', 'sk_live_', 'sk_test_', 'rk_live_', 'rk_test_', 'whsec_', 'xoxb-', 'xoxp-', 'xoxa-',
  'xoxe-', 'xapp-', 'AKIA', 'ASIA', 'AIza', 'ghp_', 'gho_', 'ghu_', 'ghs_', 'github_pat_', 'glpat-',
  'https://hooks.slack.com/', 'https://discord.com/api/webhooks/', 'https://discordapp.com/api/webhooks/']
  .map((p) => p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})`);
// Never a key by name: desk's own, and the client-side names a bundler ships to every browser
// (a publishable key), whose value is public by design. Their value is still checked.
const NOT_BY_NAME = /^(DESK_|NEXT_PUBLIC_|VITE_|PUBLIC_|EXPO_PUBLIC_|REACT_APP_|NUXT_PUBLIC_)/;
const RUNTIME = /^(ANTHROPIC_|CLAUDE_)|^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|NPM_AUTH_TOKEN|YARN_NPM_AUTH_TOKEN)$/;
// Claude Code on Bedrock signs in with the AWS credentials in its environment.
const BEDROCK_RUNTIME = /^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|AWS_BEARER_TOKEN_BEDROCK)$/;

export const isSecret = (name, value) =>
  (!NOT_BY_NAME.test(name) && SECRET_NAME.test(name.replace(/[-.]/g, '_')))
  || SECRET_VALUE.test(String(value ?? '').trim().replace(/^["'`]/, ''));

// The dotenv files a product's keys live in, as Read-rule globs: what a worker is refused to read
// (worker-settings.mjs, desk-lines.mjs). `.env.example` and the like hold no values and stay readable.
export const ENV_FILE_NAMES = Object.freeze(['.env', '.env.local', '.env.*.local', '.env.development', '.env.production',
  '.env.test', '.env.staging', '.env.preview']);
const ENV_FILE_RE = new RegExp(`^(${ENV_FILE_NAMES.map((n) => n.replace(/\./g, '\\.').replace(/\*/g, '.+')).join('|')})$`, 'i');
export const isEnvFileName = (base) => ENV_FILE_RE.test(base);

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
    // A CRLF file's lines end in \r, which `.` does not match: read each line without it, keep it on output.
    const cr = lines[i].endsWith('\r') ? '\r' : '';
    const m = ASSIGN.exec(cr ? lines[i].slice(0, -1) : lines[i]);
    if (!m) { out.push(lines[i]); continue; }
    const [, name, value] = m;
    const block = [lines[i]];
    const q = opens(value.trimStart());
    if (q) while (i + 1 < lines.length) { block.push(lines[++i]); if (closes(lines[i], q)) break; }
    if (isSecret(name, value)) {
      removed.push(name);
      out.push(`# ${name} left out by desk: workers hold no keys${cr}`);
    } else out.push(...block);
  }
  return { text: out.join('\n'), removed };
}

// The names in `env` whose variable holds a key, each a name a shell can unset; with keepRuntime, not
// the credentials the worker process and an install run on (RUNTIME).
export const secretEnvNames = (env = process.env, { keepRuntime = false } = {}) => {
  const bedrock = !!env.CLAUDE_CODE_USE_BEDROCK && !/^(0|false)?$/i.test(env.CLAUDE_CODE_USE_BEDROCK);
  const kept = (k) => keepRuntime && (RUNTIME.test(k) || (bedrock && BEDROCK_RUNTIME.test(k)));
  return Object.entries(env).filter(([k, v]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && isSecret(k, v) && !kept(k)).map(([k]) => k);
};

function cli([cmd, ...args]) {
  if (cmd === 'strip' && args.length === 2) {
    const [src, dest] = args;
    const { text, removed } = stripEnvText(readFileSync(src, 'utf8'));
    writeFileSync(dest, text, { mode: statSync(src).mode & 0o777 });
    for (const n of removed) console.log(n);
    return 0;
  }
  if (cmd === 'names' && (!args.length || (args.length === 1 && args[0] === '--keep-runtime'))) {
    for (const n of secretEnvNames(process.env, { keepRuntime: !!args.length })) console.log(n);
    return 0;
  }
  console.error('usage: env-secrets.mjs strip <src> <dest> | env-secrets.mjs names [--keep-runtime]');
  return 2;
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();
if (isMain) process.exit(cli(process.argv.slice(2)));
