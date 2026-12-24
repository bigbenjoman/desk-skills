// What a triage call may read. Triage runs in the main checkout, beside the real env files, on a prompt
// that carries ticket and comment text anyone may have written, and Codex's `read-only` sandbox limits
// writes, not reads. So the call runs under a Codex permission profile instead
// (https://learn.chatgpt.com/docs/permissions): read-only with no network, the home folder, the desk
// state and the credentials denied, and only the checkout, its triage records, its design snapshots and
// the desk skills opened again inside them, the checkout's env files still denied. A narrower path wins
// over a wider one there, and `deny` over `read` on the same path.
//
// Codex drops the profile without a word when `--sandbox` is passed or any config layer sets
// `sandbox_mode`, so worker-policy.mjs fixedExec refuses both, and profileFault runs a probe under the
// same profile before each call: nothing is asked of the model unless the denied files that exist were
// refused and the checkout could be read.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { envFileRels } from './desk-lines.mjs';
import { ENV_FILE_NAMES } from './env-secrets.mjs';

export const TRIAGE_PROFILE = 'desk-triage';
// How deep Codex looks for a denied glob where it lists matches before it starts (Linux and WSL).
const GLOB_DEPTH = 12;
// Files under the home folder that hold a sign-in, for the probe: the profile denies the whole folder.
const SIGN_INS = ['.netrc', '.aws/credentials', '.config/gh/hosts.yml', '.docker/config.json', '.kube/config'];

const real = (p) => { try { return realpathSync(p); } catch { return p; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const inside = (p, dir) => { const r = relative(dir, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
const toml = (v) => (typeof v === 'object' ? `{${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}=${toml(x)}`).join(',')}}` : JSON.stringify(v));

// The profile for a call in checkout `root` on the Codex folder `codexHome`: `states` are the state
// folders whose triage records and designs it reads, `creds` the desk credentials folder, `envFiles`
// the §4 Env files.
//   -> { root, reads, denied, overrides }: `overrides` the `-c` items that define and select it, `reads`
//      the folders opened beside the checkout, `denied` the files that exist which it must refuse
export function triageProfile({ root, codexHome, home, states, skills, creds, envFiles = [], platform = process.platform }) {
  const at = real(root);
  let git = null;
  try { git = real(execFileSync('git', ['-C', at, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* the probe says so */ }
  const closed = [home, codexHome, creds, ...states].filter(Boolean).map(real);
  const reads = [...new Set([...states.flatMap((s) => [join(s, 'triage'), join(s, 'designs')]), skills].filter((p) => p && existsSync(p)).map(real)
    .concat(git && !inside(git, at) ? [git] : []))];
  const rels = envFileRels(envFiles);
  const filesystem = {
    ...(platform === 'darwin' ? {} : { glob_scan_max_depth: GLOB_DEPTH }),
    ...Object.fromEntries(reads.map((p) => [p, 'read'])),
    // After the opened ones, so a path that is both stays denied.
    ...Object.fromEntries(closed.map((p) => [p, 'deny'])),
    ':workspace_roots': { '.': 'read', '**/.env': 'deny', '**/.env.*': 'deny',
      ...Object.fromEntries(rels.filter((r) => existsSync(join(at, r))).map((r) => [r, 'deny'])) },
  };
  const denied = [
    join(codexHome, 'auth.json'),
    ...SIGN_INS.map((f) => join(home, f)),
    ...(creds && existsSync(creds) ? readdirSync(creds).map((f) => join(creds, f)) : []),
    ...[...ENV_FILE_NAMES.filter((n) => !n.includes('*')), ...rels].map((r) => join(at, r)),
  ].filter(isFile);
  return { root: at, reads, denied: [...new Set(denied)], overrides: [
    `default_permissions=${JSON.stringify(TRIAGE_PROFILE)}`,
    `permissions.${TRIAGE_PROFILE}=${toml({ extends: ':read-only', filesystem, network: { enabled: false } })}`,
    'web_search="disabled"',
  ] };
}

// Prints `reads` when the checkout could be read, and `leaked <file>` for each denied file that could be.
const PROBE = 'git -C "$1" rev-parse HEAD >/dev/null 2>&1 && ls "$1" >/dev/null 2>&1 && echo reads; shift; for f do head -c 1 "$f" >/dev/null 2>&1 && echo "leaked $f"; done; exit 0';
export const probeArgs = (p) => ['sandbox', '-P', TRIAGE_PROFILE, '-C', p.root, ...p.overrides.flatMap((c) => ['-c', c]),
  '--', '/bin/sh', '-c', PROBE, 'desk-triage-probe', p.root, ...p.denied];

// Why Codex cannot hold a call to profile `p` in environment `env`, or null when the probe shows it does.
export function profileFault(p, env) {
  let out;
  try { out = execFileSync('codex', probeArgs(p), { cwd: p.root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }); }
  catch (e) { return `Codex would not run a command under the ${TRIAGE_PROFILE} profile (${String(e.stderr || e.message).trim().split('\n').pop()})`; }
  const lines = out.split('\n');
  const leaked = lines.filter((l) => l.startsWith('leaked ')).map((l) => l.slice(7));
  if (leaked.length) return `the ${TRIAGE_PROFILE} profile did not stop a read of ${leaked.join(', ')}`;
  return lines.includes('reads') ? null : `the ${TRIAGE_PROFILE} profile stopped triage reading the checkout ${p.root}`;
}
