// The host a worker starts on: the worker policy installed there and its native CLI's eligibility for
// unattended work, recorded with each start (phase0-report.mjs spawn-line) and rechecked from that record
// and the rights ledger alone. A check runs no model, probes no allowance and names no other route: a
// route that does not pass stays held.
//
//   node host-eligibility.mjs rights <grant|revoke> --runner <claude|codex> --sign-in <mode> --source <document> [--expires <iso>]
//       appends one line to the rights ledger (<DESK_HOME>/unattended-rights.jsonl); no line is rewritten
//   node host-eligibility.mjs recheck [--runner <claude|codex>] [--codex-home <login folder>] [--model <m>]
//       reads this host's evidence now (a Codex login's from its folder, else CODEX_HOME or ~/.codex), judges it against the ledger, appends the result to this host's
//       eligibility history (<DESK_HOME>/hosts/<host>.eligibility.jsonl) and prints it; exit 1 when held
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { modelSelection } from './launched-model.mjs';
import { claudeJsonPath, holdsSignIn } from './logins.mjs';
import { pick } from './subcommands.mjs';
import { ownSlug } from './worker-policy.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// The files that are the worker policy: what every launch is checked against.
export const POLICY_FILES = ['worker-policy.mjs', 'claude-policy.mjs', 'native-worker-config.py'];
// The flags each CLI's policy launches with: a CLI whose help lacks one cannot run its route as qualified.
export const POLICY_FLAGS = {
  claude: ['--print', '--model', '--settings', '--setting-sources', '--strict-mcp-config', '--session-id'],
  codex: ['--sandbox', '--model', '--config', '--disable', '--no-subagents', '--skip-git-repo-check', '--cd', '--output-last-message'],
};
const HELP = { claude: ['--help'], codex: ['exec', '--help'] };
const missingFrom = (help, cli) => POLICY_FLAGS[cli].filter((f) => !new RegExp(`(^|[\\s,])${f}(?![\\w-])`, 'm').test(help));

// What `<cli> <args>` prints, or null when it fails or cannot run. A local read only: no model or account call.
function runCli(cli, args, env = process.env) {
  try {
    const r = spawnSync(cli, args, { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], env });
    return r.status === 0 ? String(r.stdout ?? '') : null;
  } catch { return null; }
}
// The first line `<cli> --version` prints, trimmed, or null when it fails or prints nothing.
export function cliVersion(cli, run = runCli) {
  try { return String(run(cli, ['--version']) ?? '').trim().split('\n')[0].trim() || null; } catch { return null; }
}
const readJson = (p) => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

// The installed worker policy's revision: one hash over every policy file, or null with any missing, so a
// release that lacks one (a rollback past it) is never read as the policy.  -> { revision, missing }
export function policyRevision(dir = HERE) {
  const h = createHash('sha256');
  const missing = [];
  for (const f of POLICY_FILES) {
    try { h.update(`${f}\0`).update(readFileSync(join(dir, f))).update('\0'); } catch { missing.push(f); }
  }
  return { revision: missing.length ? null : h.digest('hex').slice(0, 16), missing };
}

// How the CLI's login signs in, read from its own files and never its credentials: `subscription` (a Claude
// login holding a sign-in, a Codex login on ChatGPT), `api_key` (a Codex login on a key, billed per call),
// or null where nothing says. A Codex worker's login is AUTOPILOT_CODEX_HOME; set but empty, it names
// none, so the default ~/.codex is never read in its place.
export function signInMode(cli, env = process.env) {
  if (cli === 'codex') {
    const home = Object.hasOwn(env, 'AUTOPILOT_CODEX_HOME') ? env.AUTOPILOT_CODEX_HOME || null : env.CODEX_HOME || join(E.HOME, '.codex');
    const mode = home && readJson(join(home, 'auth.json'))?.auth_mode;
    return mode === 'chatgpt' ? 'subscription' : mode === 'apikey' ? 'api_key' : null;
  }
  const dir = env.AUTOPILOT_LOGIN_DIR || env.CLAUDE_CONFIG_DIR || null;
  return holdsSignIn('claude', dir ?? join(E.HOME, '.claude'), claudeJsonPath({ configDir: dir })) ? 'subscription' : null;
}

// ---- the rights ledger ------------------------------------------------------------------------------------
// One line per grant or revocation of the right to run a CLI's sign-in unattended, each naming the document
// it rests on: { at, kind: 'grant' | 'revoke', runner, sign_in, source, expires_at? }. Lines are only appended.
export const rightsFile = (home = E.deskHome()) => join(home, 'unattended-rights.jsonl');
export function readRights(file = rightsFile()) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').flatMap((l) => {
    try { const r = JSON.parse(l); return r && ['grant', 'revoke'].includes(r.kind) && Number.isFinite(Date.parse(r.at)) ? [r] : []; } catch { return []; }
  });
}

// The rights `runner` on `signIn` stood on at `at`: the last ledger line for them recorded by then decides.
//   -> { status: 'granted' | 'expired' | 'revoked' | 'absent', since?, expires_at?, source? }
export function rightsAt(lines, runner, signIn, at) {
  let last = null;
  for (const l of lines) if (l.runner === runner && l.sign_in === signIn && Date.parse(l.at) <= at) last = l;
  if (!last) return { status: 'absent' };
  const dated = { since: last.at, source: last.source ?? null };
  if (last.kind === 'revoke') return { status: 'revoked', ...dated };
  const expires = last.expires_at ?? null;
  return { status: expires && Date.parse(expires) <= at ? 'expired' : 'granted', ...dated, expires_at: expires };
}

// ---- one host's evidence --------------------------------------------------------------------------------
// The fields of a host record nothing could read.
const unverifiedOf = (h) => [['policy_revision', h.policy_revision], ['cli_version', h.cli_version], ['flags', h.flags_missing], ['sign_in', h.sign_in]]
  .filter(([, v]) => v == null).map(([k]) => k).concat(h.rights?.status === 'absent' ? ['rights'] : []);

// This host's evidence for a start of `runner` on `model`, as its spawn line records it: the host, the
// policy revision, the CLI's version and the policy flags its help lacks (null where it could not be read),
// the sign-in mode, whether the model is fixed, the rights standing then, and what went unverified.
//   opts: env, run (`(cli, args) -> stdout | null`), dir (the policy's), rights (the ledger's lines), now, name
export function hostEvidence({ runner = 'claude', model = null, env = process.env, run = runCli, dir = HERE, rights = readRights(), now = Date.now(), name = hostname() } = {}) {
  const cli = runner === 'codex' ? 'codex' : 'claude';
  const help = run(cli, HELP[cli]);
  const policy = policyRevision(dir);
  const signIn = signInMode(cli, env);
  const h = {
    name, policy_revision: policy.revision, ...(policy.missing.length ? { policy_missing: policy.missing } : {}),
    cli, cli_version: cliVersion(cli, run),
    flags_missing: help == null ? null : missingFrom(help, cli),
    sign_in: signIn, model_selection: modelSelection(cli, model),
    rights: signIn ? rightsAt(rights, cli, signIn, now) : { status: 'absent' },
  };
  return { ...h, unverified: unverifiedOf(h) };
}

// Whether host record `host` lets its route run unattended at `now`, its rights read from the ledger's
// `rights` then, so a revocation recorded since the start withdraws it. Nothing but the record and the
// ledger is read, and a held route is never given another to run on.
//   -> { eligible, held: [reason], rights, unverified }
export function checkEligibility(host, { rights = readRights(), now = Date.now() } = {}) {
  const held = [];
  if (!host?.policy_revision) held.push('policy_unverified');
  const r = host?.sign_in ? rightsAt(rights, host.cli, host.sign_in, now) : { status: 'absent' };
  if (r.status !== 'granted') held.push(r.status === 'absent' ? 'terms_missing' : `terms_${r.status}`);
  if (host?.sign_in !== 'subscription') held.push('auth_invalid');
  if (!Array.isArray(host?.flags_missing) || host.flags_missing.length) held.push('flags_unsupported');
  if (host?.model_selection !== 'fixed') held.push('model_mutable');
  return { eligible: !held.length, held, rights: r, unverified: host?.unverified ?? unverifiedOf(host ?? {}) };
}

const hostFile = (name, kind, home) => join(home, 'hosts', `${String(name).replace(/[^A-Za-z0-9._-]/g, '_')}.${kind}`);
// A host's eligibility history, beside its rights ledger: one line per recheck, never rewritten.
export const historyFile = (name, home = E.deskHome()) => hostFile(name, 'eligibility.jsonl', home);

// Rechecks `host` and appends the result to its history.  -> checkEligibility's answer
export function recheck(host, { rights = readRights(), now = Date.now(), file = historyFile(host.name) } = {}) {
  const got = checkEligibility(host, { rights, now });
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify({ at: new Date(now).toISOString(), host: host.name, cli: host.cli, cli_version: host.cli_version, flags_missing: host.flags_missing, policy_revision: host.policy_revision, ...got })}\n`);
  return got;
}

// ---- this host's codex CLI --------------------------------------------------------------------------------
// Whether it accepts every flag desk passes, as last read, in <DESK_HOME>/hosts/<host>.codex-cli.json:
// { at, slug, cli_version, flags_missing }, `at` when this version was first read lacking those flags and
// `slug` the repo whose call read it. Only needs-you relies on it, to know a fault was found.
export const codexCliFile = (name = hostname(), home = E.deskHome()) => hostFile(name, 'codex-cli.json', home);

// The command that upgrades the codex PATH finds, by where its file really is.
function upgradeCommand(env) {
  for (const d of String(env.PATH ?? '').split(delimiter)) {
    if (!d) continue;
    try {
      const path = realpathSync(join(d, 'codex'));
      const s = statSync(path);
      if (!s.isFile() || !(s.mode & 0o111)) continue;
      return /\/Caskroom\//.test(path) ? 'brew upgrade --cask codex' : /\/node_modules\//.test(path) ? 'npm install -g @openai/codex@latest' : 'codex update';
    } catch { /* not in this folder */ }
  }
  return 'codex update';
}

// Why no codex call can run on this host, or null: its codex lacks a flag desk passes. The CLI's help is read
// each time, since a launcher (a version manager's shim, a wrapper script) can run another codex with its own
// file unchanged. Help that could not be read says nothing, so it is neither a fault nor recorded. With
// `recorded`, only a host whose record names a fault is read, so listing needs-you items starts no codex on a
// sound one.
//   -> { at, slug, version, flags, upgrade, why }
export function codexCliFault({ env = process.env, run = (cli, args) => runCli(cli, args, env), file = codexCliFile(), now = Date.now(), recorded = false } = {}) {
  let rec = readJson(file);
  if (recorded && !rec?.flags_missing?.length) return null;
  const help = run('codex', HELP.codex);
  if (!/^\s*Usage:/m.test(help ?? '')) return null;
  const read = { cli_version: cliVersion('codex', run), flags_missing: missingFrom(help, 'codex') };
  if (JSON.stringify([rec?.cli_version, rec?.flags_missing]) !== JSON.stringify([read.cli_version, read.flags_missing])) {
    rec = { at: new Date(now).toISOString(), slug: recorded ? rec.slug : ownSlug(), ...read };
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(rec)}\n`); } catch { /* unrecorded: the next call tries again */ }
  }
  if (!rec.flags_missing.length) return null;
  const version = rec.cli_version ?? 'codex (version unreadable)';
  const flags = rec.flags_missing.join(', ');
  const upgrade = upgradeCommand(env);
  return { at: rec.at, slug: rec.slug ?? null, version, flags, upgrade, why: `this host's ${version} does not accept ${flags}, which desk passes on its codex calls, so none ran; upgrade it with: ${upgrade}` };
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
const usage = () => {
  console.error('usage: host-eligibility.mjs rights <grant|revoke> --runner <claude|codex> --sign-in <mode> --source <document> [--expires <iso>]\n'
    + '       host-eligibility.mjs recheck [--runner <claude|codex>] [--codex-home <login folder>] [--model <m>]');
  process.exit(2);
};
const recordRight = (kind) => ({ opt, runner }) => {
  if (!opt('--sign-in') || !opt('--source')
    || (opt('--expires') != null && (kind !== 'grant' || !Number.isFinite(Date.parse(opt('--expires')))))) usage();
  const line = { at: new Date().toISOString(), kind, runner, sign_in: opt('--sign-in'), source: opt('--source'), ...(opt('--expires') ? { expires_at: new Date(opt('--expires')).toISOString() } : {}) };
  mkdirSync(dirname(rightsFile()), { recursive: true });
  appendFileSync(rightsFile(), `${JSON.stringify(line)}\n`);
  console.log(JSON.stringify(line));
};
// What each subcommand runs, given a reader of its options and its runner.
export const SUBCOMMANDS = {
  'rights grant': recordRight('grant'),
  'rights revoke': recordRight('revoke'),
  recheck({ opt, runner }) {
    const env = opt('--codex-home') ? { ...process.env, AUTOPILOT_CODEX_HOME: opt('--codex-home') } : process.env;
    const got = recheck(hostEvidence({ runner, model: opt('--model'), env }));
    if (runner === 'codex') codexCliFault({ env });
    console.log(JSON.stringify(got));
    process.exitCode = got.eligible ? 0 : 1;
  },
};
if (isMain()) {
  const { run, rest: args } = pick(SUBCOMMANDS, process.argv.slice(2));
  const opt = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] ?? null : null; };
  const runner = opt('--runner') ?? 'claude';
  if (!['claude', 'codex'].includes(runner) || !run) usage();
  run({ opt, runner });
}
