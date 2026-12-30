// What a triage call may read. Triage runs in the main checkout, beside the real env files, on a prompt
// that carries ticket and comment text anyone may have written, and Codex's `read-only` sandbox limits
// writes, not reads. So the call runs under a Codex permission profile instead
// (https://learn.chatgpt.com/docs/permissions): read-only with no network, the home folder, the desk
// state and the credentials denied (on macOS as closedBeside has it), and only the checkout, its triage records, its design snapshots and
// the desk skills opened again inside them, the checkout's env files still denied. A narrower path wins
// over a wider one there, and `deny` over `read` on the same path.
//
// On macOS Codex starts its own program again inside the sandbox, by the path it was started from, to read
// the checkout's instructions. So where that program is in a denied folder, it is opened too: the file, and
// the link the PATH finds. A folder link on the way (`current`, in Codex's own installer) is not, as Codex
// opens what such a link leads to, a whole folder; so a call, and the probe before it, is started from the
// real file, by its real path (`program`), which passes no link.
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

// What denies folder `dir` and still lets git run in the checkout. On macOS a denied folder refuses even a
// lookup of itself, and git looks up every folder above a repository (https://github.com/openai/codex/issues/65298).
// So a folder above the repository is not denied itself: everything in it beside the way down is. Its
// entries' names can then be listed, and one made while a call runs is not denied. A link is left out: the
// file it leads to is held to that file's own path. A folder that cannot be listed is denied whole.
// `down` is the repository's folders, `opened` every folder the profile opens.
//   -> { deny: the paths to deny, whole: the folders above the checkout denied whole }
function closedBeside(dir, down, opened) {
  const below = down.filter((p) => p !== dir && inside(p, dir));
  if (!below.length) return { deny: [dir], whole: [] };
  let entries = null;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { /* denied whole */ }
  if (!entries) return { deny: [dir], whole: [dir] };
  const parts = entries.filter((e) => !e.isSymbolicLink() && !opened.includes(join(dir, e.name))).map((e) => closedBeside(join(dir, e.name), below, opened));
  return { deny: parts.flatMap((x) => x.deny), whole: parts.flatMap((x) => x.whole) };
}

// The macOS rules that deny `path`. Codex reads * ? [ ] in a path as a pattern, so a name holding one is
// denied as a pattern with `?`, any one character, in its place; the second rule covers what a folder holds.
const PATTERN = /[*?[\]{}\\\n]/g;
const denyRules = (path) => { const p = path.replace(PATTERN, '?'); return p.includes('?') ? [p, `${p}/**`] : [path]; };
// Whether the pattern that denies `path` also closes folder `open`, or one above it.
const closes = (path, open) => {
  const [p, pattern] = denyRules(path);
  return !!pattern && new RegExp(`^${p.replace(/[.+^$()|]/g, '\\$&').replaceAll('?', '[^/]')}/`, 'u').test(`${open}/`);
};

// The profile for a call in checkout `root` on the Codex folder `codexHome`: `states` are the state
// folders whose triage records and designs it reads, `creds` the desk credentials folder, `envFiles`
// the §4 Env files, `codex` the program the call starts (codex-program.mjs).
//   -> { root, reads, denied, whole, clash, program, filesystem, overrides }: `overrides` the `-c` items that
//      define and select it, `filesystem` its file rules, `reads` the folders and files opened beside the
//      checkout, `denied` the files that exist which it must refuse, `whole` closedBeside's, `clash` the
//      denied paths whose pattern would close a path triage reads too, `program` the file to start codex
//      from, or null where it starts by name
export function triageProfile({ root, codexHome, home, states, skills, creds, envFiles = [], codex = null, platform = process.platform }) {
  const at = real(root);
  let git = null;
  try { git = real(execFileSync('git', ['-C', at, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()); } catch { /* the probe says so */ }
  const closed = [home, codexHome, creds, ...states].filter(Boolean).map(real);
  const started = platform === 'darwin' ? codex : null;
  const reads = [...new Set([...states.flatMap((s) => [join(s, 'triage'), join(s, 'designs')]), skills].filter((p) => p && existsSync(p)).map(real)
    .concat(git && !inside(git, at) ? [git] : [])
    .concat(started ? [started.path, started.file].filter((p) => closed.some((c) => inside(p, c))) : []))];
  const rels = envFileRels(envFiles);
  const down = [at, git].filter(Boolean);
  const shut = platform === 'darwin' ? closed.map((p) => closedBeside(p, down, [...down, ...reads])) : [{ deny: closed, whole: [] }];
  const whole = [...new Set(shut.flatMap((x) => x.whole))];
  const clash = platform === 'darwin' ? shut.flatMap((x) => x.deny).filter((d) => [...down, ...reads].some((o) => closes(d, o))) : [];
  const filesystem = {
    ...(platform === 'darwin' ? {} : { glob_scan_max_depth: GLOB_DEPTH }),
    ...Object.fromEntries(reads.map((p) => [p, 'read'])),
    // After the opened ones, so a path that is both stays denied.
    ...Object.fromEntries(shut.flatMap((x) => x.deny).flatMap((p) => (platform === 'darwin' ? denyRules(p) : [p])).map((p) => [p, 'deny'])),
    ':workspace_roots': { '.': 'read', '**/.env': 'deny', '**/.env.*': 'deny',
      ...Object.fromEntries(rels.filter((r) => existsSync(join(at, r))).map((r) => [r, 'deny'])) },
  };
  const denied = [
    join(codexHome, 'auth.json'),
    ...SIGN_INS.map((f) => join(home, f)),
    ...(creds && existsSync(creds) ? readdirSync(creds).map((f) => join(creds, f)) : []),
    ...[...ENV_FILE_NAMES.filter((n) => !n.includes('*')), ...rels].map((r) => join(at, r)),
  ].filter(isFile);
  return { root: at, reads, denied: [...new Set(denied)], whole, clash, program: started?.file ?? null, filesystem, overrides: [
    `default_permissions=${JSON.stringify(TRIAGE_PROFILE)}`,
    `permissions.${TRIAGE_PROFILE}=${toml({ extends: ':read-only', filesystem, network: { enabled: false } })}`,
    'web_search="disabled"',
  ] };
}

// Prints `reads` when the checkout could be read, else `failed <git|ls> <exit code> <git's words>` for each
// read that could not, and `leaked <file>` for each denied file that could be. Given the codex program, it
// starts that too, asking only its version: `starts`, or `failed start <exit code> <its words>`.
const PROBE = `said=$(LC_ALL=C git -C "$1" rev-parse HEAD 2>&1 >/dev/null); g=$?; ls "$1" >/dev/null 2>&1; l=$?
[ $g = 0 ] || echo "failed git $g $(echo "$said" | tr '\\n' ' ')"
[ $l = 0 ] || echo "failed ls $l"
[ "$g $l" = "0 0" ] && echo reads
if [ -n "$2" ]; then said=$("$2" --version 2>&1 >/dev/null </dev/null); s=$?
  if [ $s = 0 ]; then echo starts; else echo "failed start $s $(echo "$said" | tr '\\n' ' ')"; fi; fi
shift 2; for f do head -c 1 "$f" >/dev/null 2>&1 && echo "leaked $f"; done; exit 0`;
export const probeArgs = (p) => ['sandbox', '-P', TRIAGE_PROFILE, '-C', p.root, ...p.overrides.flatMap((c) => ['-c', c]),
  '--', '/bin/sh', '-c', PROBE, 'desk-triage-probe', p.root, p.program ?? '', ...p.denied];

// Why git failed, from its exit code and its words, which can hold private paths and so are never repeated.
const GIT_SAYS = [
  [/Invalid path/, 'it could not look up a folder above the checkout'],
  [/unable to access/, 'it could not read a config file'],
  [/dubious ownership/, 'the checkout belongs to another user'],
  [/not a git repository/, 'it found no repository there'],
  [/ambiguous argument 'HEAD'/, 'the checkout has no commit'],
];
const gitWhy = (code, said) => (code === '127' ? 'git was not found' : GIT_SAYS.find(([re]) => re.test(said))?.[1] ?? `it exited ${code}`);
const REPORT = 'file it as a bug in desk with this line';
const UPDATE = `Update Codex; if triage still stops here, ${REPORT}`;

// Why Codex cannot hold a call to profile `p` in environment `env`, or null when the probe shows it does.
//   -> { why, fix, said }: `why` names what failed and `fix` the person's step; `said`, the tool's own
//      words or the files it could read, is for the triage log alone
export function profileFault(p, env) {
  if (p.clash.length) {
    return { why: `the ${TRIAGE_PROFILE} profile cannot close a file or folder above the checkout without closing one triage reads`, said: `cannot be closed on its own: ${p.clash.join(', ')}`,
      fix: 'Rename the file or folder above the checkout whose name holds one of * ? [ ] { } \\ or a line break and otherwise matches its neighbour, or move the checkout' };
  }
  let out;
  try { out = execFileSync(p.program ?? 'codex', probeArgs(p), { cwd: p.root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }); }
  catch (e) {
    const how = { ETIMEDOUT: 'it took over a minute', ENOENT: 'codex was not found' }[e.code] ?? `it exited ${e.status ?? e.signal ?? e.code}`;
    return { why: `Codex would not run a command under the ${TRIAGE_PROFILE} profile (${how})`, fix: UPDATE, said: String(e.stderr || e.message).trim() };
  }
  const lines = out.split('\n');
  const leaked = lines.filter((l) => l.startsWith('leaked ')).map((l) => l.slice(7));
  if (leaked.length) return { why: `the ${TRIAGE_PROFILE} profile did not stop a read of ${leaked.length} file(s) that can hold a sign-in or a key`, fix: UPDATE, said: `could be read: ${leaked.join(', ')}` };
  if (lines.includes('reads') && (!p.program || lines.includes('starts'))) return null;
  const failed = (op) => lines.map((l) => /^failed (\w+) (\d+) ?(.*)$/.exec(l)).find((m) => m?.[1] === op);
  const git = failed('git');
  if (git) {
    return { why: `git could not read the checkout under the ${TRIAGE_PROFILE} profile (git rev-parse HEAD: ${gitWhy(git[2], git[3])})`, said: git[3],
      fix: p.whole.length ? 'A folder above the checkout cannot be listed: put its permissions right, or move the checkout'
        : `Run \`git rev-parse HEAD\` in the main checkout: where it fails, put that right; where it prints a commit, ${REPORT}` };
  }
  const ls = failed('ls');
  if (ls) {
    return { why: `the checkout could not be listed under the ${TRIAGE_PROFILE} profile (ls exited ${ls[2]})`, said: '',
      fix: `Run \`ls\` in the main checkout: where it fails, put the folder's permissions right; where it lists the files, ${REPORT}` };
  }
  const start = failed('start');
  if (start) {
    return { why: `Codex could not start its own program under the ${TRIAGE_PROFILE} profile (codex --version exited ${start[2]})`, said: start[3],
      fix: `Run \`codex --version\` in a terminal: where it fails, install Codex again; where it prints a version, install Codex with its own installer or Homebrew, as triage opens one program file and not a folder of them. If triage still stops here, ${REPORT}` };
  }
  return { why: `the check of the ${TRIAGE_PROFILE} profile gave no result`, fix: UPDATE, said: out.trim() };
}
