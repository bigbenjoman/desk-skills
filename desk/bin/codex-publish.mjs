// The supervisor's check of a Codex worker's patch (codex-worker.mjs leaves its changes uncommitted in
// the ticket's worktree), and the texts it publishes the patch with. pass.mjs publishCodexPatch runs the
// check, then commits, runs the repo's pre-push checks, pushes and opens the draft PR (or pushes to the
// PR a review fix-up is for) and makes the tracker steps, as a Claude worker's Stage 7 and 8 would.
//
// The check refuses a path a Claude worker's settings deny it (worker-settings.mjs): the worktree's git
// metadata and its `.claude/` folder (the harness write-protects it), a product env file (its dotenv
// names, env-secrets.mjs, and §4 Env files), and anything outside the worktree, which a patch can only
// reach by a link: desk state, credentials and another ticket's worktree are all outside it. It also
// refuses the code the supervisor itself runs, outside the sandbox, on the commit and push: the repo's
// git hooks and its pre-push script. That refusal reads paths as git names them; what stops a hook or
// a changed pre-push script running whatever the path is pass.mjs: it commits and pushes with hooks
// off and runs the default branch's pre-push script, never the worktree's. The commands that script
// runs (§4 Pre-push checks) run code the patch can change (package scripts, tests), so pass.mjs runs
// them back inside Codex's sandbox (checksSandbox: no network, writes only to the worktree, the system
// temporary folders and a throwaway HOME and TMPDIR, refused unsandboxed when a probe finds those limits
// not applied) in checksEnv: the worker's own allow-list, with no key or token in it and
// none of the person's git or gh sign-ins. As a second line, it pushes only while the git config the
// push runs with reads as it did at the commit (gitConfigDigest), read before any other git command
// after the checks. A tracked file the checks rewrote is put back to the commit first (putBack); a new
// commit or a new file still stops the push. And since the sandbox limits writes, not reads, nothing is published whose patch,
// file names or final message hold what looks like a key (secretsIn).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { envEntries } from './cloud-env.mjs';
import { cutText } from './cut-text.mjs';
import { envFileRels } from './desk-lines.mjs';
import { isEnvFileName, isPlaceholder, isSecret, keyPrefixesIn } from './env-secrets.mjs';
import { criteria } from './ticket-refresh.mjs';

// The only variables a Codex worker inherits (codex-worker.mjs workerEnv): none holds a key, and a test
// run still finds its tools.
export const WORKER_ENV_KEEP = /^(PATH|HOME|USER|LOGNAME|SHELL|LANG|LC_[A-Z_]+|TERM|TZ|TMPDIR|DESK_DEFAULT_BRANCH)$/;

// The DESK_ variables that place desk's config, state and locks, which the pre-push script's desk-env
// and with-lock.sh read: paths and names, never a key.
const CHECKS_DESK_KEEP = /^(DESK_(HOME|CONFIG|CONFIG_FILE|CONFIG_ROOT|QUEUE|BATCH|REPO_DIR|REPO_OVERRIDE|SKILLS_DIR|LOCK_DIR|MACHINE)|DESK_AUTOPILOT_STATE)$/;

// The environment the supervisor runs a patch's pre-push checks in: the worker's allow-list, plus the
// DESK_ variables above where none holds a key, marked as a worker's, and with git never prompting.
// The person's git and gh sign-ins are kept out: `home` stands in for HOME (an empty folder, so no
// ~/.ssh, ~/.gitconfig or gh sign-in is found there), no global or system git config (where a
// credential helper such as osxkeychain or `gh auth git-credential` is set), a gh config folder
// `ghDir` with no sign-in in it, and a fixed git identity so a test that commits still can. `tmp` is
// TMPDIR, and `paths` the folders desk's own commands find their config and locks by (DESK_HOME,
// DESK_CONFIG_ROOT, ...), set explicitly since HOME no longer leads to them.
export function checksEnv(env = process.env, { ghDir = null, home = null, tmp = null, paths = {} } = {}) {
  const kept = Object.entries(env).filter(([k, v]) => typeof v === 'string'
    && (WORKER_ENV_KEEP.test(k) || (CHECKS_DESK_KEEP.test(k) && !isSecret(k, v))));
  const given = Object.entries(paths).filter(([k, v]) => typeof v === 'string' && v && (CHECKS_DESK_KEEP.test(k) || k === 'CODEX_HOME') && !isSecret(k, v));
  return {
    ...Object.fromEntries(kept), ...Object.fromEntries(given), DESK_AUTOPILOT_WORKER: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'desk checks', GIT_AUTHOR_EMAIL: 'desk-checks@localhost',
    GIT_COMMITTER_NAME: 'desk checks', GIT_COMMITTER_EMAIL: 'desk-checks@localhost',
    ...(home ? { HOME: home } : {}), ...(tmp ? { TMPDIR: tmp } : {}),
    ...(ghDir ? { GH_CONFIG_DIR: ghDir } : {}),
  };
}

// The permission profile the pre-push checks run under, defined in the config.toml of the CODEX_HOME the
// sandbox command runs with: Codex's built-in `:workspace` (writes to the working folder and the system
// temporary folders, no network) plus `writable` (the run's own HOME and TMPDIR, and the test lock's
// folder), network off. `codex sandbox -P` ignores the legacy sandbox_workspace_write keys.
export const CHECKS_PROFILE = 'desk-checks';
export function checksProfile(writable = []) {
  const p = `permissions.${CHECKS_PROFILE}`;
  return [`[${p}]`, 'extends = ":workspace"', '', `[${p}.filesystem]`,
    ...writable.map((w) => `${JSON.stringify(w)} = "write"`), '', `[${p}.network]`, 'enabled = false', ''].join('\n');
}

// The command that runs `command` inside Codex's own sandbox under CHECKS_PROFILE, with the worktree `wt`
// as its working folder. So the checks, which run code the patch can change, cannot write the repo's shared
// .git/config (a worktree's git metadata is outside it), the person's own config, ~/.ssh or any folder on
// PATH, and cannot send anything they read anywhere.
//   -> { bin, args }, or null on a platform Codex has no sandbox command for
export function checksSandbox({ command, wt, platform = process.platform }) {
  if (!['darwin', 'linux'].includes(platform)) return null;
  return { bin: 'codex', args: ['sandbox', '-P', CHECKS_PROFILE, '-C', wt, '--', ...command] };
}

// A probe run in the sandbox before the checks: it writes `allowed` (in the run's own folder, which must
// succeed) and `denied` (in the home folder outside every writable root, which must not). Each write is in
// a subshell: a POSIX shell (dash, Linux's /bin/sh) exits outright when a redirection on the special
// builtin `:` fails, so a refused write would end the probe before `exit 0` and read as a sandbox that
// would not run.
export const PROBE_MARK = 'desk-sandbox-probe';
export const probeCommand = (allowed, denied) => ['/bin/sh', '-c', '(: > "$1") && echo wrote; (: > "$2") 2>/dev/null && echo escaped; exit 0', PROBE_MARK, allowed, denied];

// What the sandbox could not apply, from the probe's run (`ran`: it exited 0, `out` its output) and the
// two files it left (`wrote`, `escaped`), or null when its limits hold.
export function probeFault({ ran, out, wrote, escaped }) {
  if (!ran) return `its sandbox command would not run with the ${CHECKS_PROFILE} profile (${firstLines(out, 300) || 'no output'})`;
  if (escaped) return 'its sandbox let a write outside the worktree and the run\'s own folders through';
  if (!wrote) return 'its sandbox refused a write to the run\'s own folder';
  return null;
}

// A digest of the git config the push will run with, read as the pass reads it (`env`): every value
// from every file, includes followed, with its origin. The checks run code the patch can change, which
// can write the repo's shared .git/config or the person's own (a credential.helper `!cmd`, a
// core.sshCommand, a pushurl or insteadOf), and a push runs what it finds there: a digest that differs
// from the one taken when the patch was committed means nothing is pushed.   -> 'sha256:<hex>'
export function gitConfigDigest(wt, env = process.env) {
  const out = execFileSync('git', ['-C', wt, 'config', '--list', '--show-origin', '--show-scope', '-z'], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
  return `sha256:${createHash('sha256').update(out).digest('hex')}`;
}

// Every git command the supervisor runs in a patch's worktree starts with these: no core.fsmonitor runs,
// whatever config names one (a nested repository's too: -c reaches git's child processes).
export const SAFE_GIT = Object.freeze(['-c', 'core.fsmonitor=false']);
const gitOut = (wt, ...a) => execFileSync('git', ['-C', wt, ...SAFE_GIT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

const digestOf = (abs) => {
  try { return lstatSync(abs).isFile() ? `sha256:${createHash('sha256').update(readFileSync(abs)).digest('hex')}` : null; } catch { return null; }
};

// The untracked files in `wt`, each with its digest: what worktree setup put there (copy-env.sh copies
// each §4 Env file, ignored by git or not) before a Codex attempt starts. codex-worker.mjs records it on
// the patch as `setup`.   -> [{ path, sha256 }]
export function setupFiles(wt, { max = 500 } = {}) {
  const out = [];
  for (const path of gitOut(wt, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter((p) => p && !p.endsWith('/'))) {
    const sha256 = digestOf(join(wt, path));
    if (sha256) out.push({ path, sha256 });
    if (out.length >= max) break;
  }
  return out;
}

const isEnvFile = (rel, envFiles) => isEnvFileName(basename(rel)) || envFileRels(envFiles).includes(rel);

// Every path the patch changes, added, deleted or untracked, relative to the worktree (a rename as its
// two sides). Ignored files are not part of it: a commit never takes them. Nor is an env file setup put
// there (`keep`, setupFiles at the attempt's start) while it is still untracked and unchanged: Codex did
// not write it. Changed, it is listed, and refused. `submodules` is git status's --ignore-submodules:
// `dirty` lists a submodule whose commit changed without running git inside it, `all` lists none.
export function patchPaths(wt, { envFiles = [], keep = [], submodules = 'dirty' } = {}) {
  const kept = new Map(keep.filter((k) => k?.path && isEnvFile(k.path, envFiles)).map((k) => [k.path, k.sha256]));
  return gitOut(wt, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames', `--ignore-submodules=${submodules}`)
    .split('\0').filter(Boolean)
    .filter((e) => !(e.startsWith('?? ') && kept.has(e.slice(3)) && kept.get(e.slice(3)) === digestOf(join(wt, e.slice(3)))))
    .map((e) => e.slice(3)).filter(Boolean);
}

// Puts each file the commit `sha` holds, and the worktree has changed, deleted or staged since, back to
// that commit: a pre-push check that regenerates tracked files rewrites them, and the commit holds all
// the patch wrote. Nothing is put back while HEAD is another commit, or a file the commit does not hold
// is there. A submodule on another commit is neither read nor put back: the push is by SHA. Hooks off.
// The caller reads the git config first (gitConfigDigest), since a filter it names runs here.
//   -> { ok: HEAD is `sha` and nothing but a submodule differs from it now, back: the paths put back,
//        left: the paths that stopped it, or would not go back }
export function putBack(wt, sha, { envFiles = [], keep = [] } = {}) {
  const now = () => [...new Set(patchPaths(wt, { envFiles, keep, submodules: 'all' }))];
  const onSha = () => gitOut(wt, 'rev-parse', 'HEAD').trim() === sha;
  try {
    const paths = now();
    const held = new Set(gitOut(wt, 'ls-tree', '-r', '-z', '--full-tree', sha).split('\0')
      .filter((e) => e && !e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1)));
    const extra = paths.filter((p) => !held.has(p));
    if (extra.length || !onSha()) return { ok: false, back: [], left: extra };
    if (!paths.length) return { ok: true, back: [], left: [] };
    execFileSync('git', ['-C', wt, '-c', 'core.hooksPath=/dev/null', ...SAFE_GIT, '--literal-pathspecs', 'restore', '--no-recurse-submodules', `--source=${sha}`, '--staged', '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'],
      { input: paths.join('\0'), stdio: ['pipe', 'ignore', 'pipe'] });
    const left = now();
    return { ok: !left.length && onSha(), back: paths.filter((p) => !left.includes(p)), left };
  } catch { return { ok: false, back: [], left: [] }; }
}

// The setup files patchPaths leaves out, which `git add` must leave out too.   -> pathspecs to add after `--`
export const addSpecs = (kept) => ['.', ...kept.map((p) => `:(exclude,literal)${p}`)];

// The paths the index holds as a submodule (a gitlink, mode 160000).
function gitlinks(wt) {
  return new Set(gitOut(wt, 'ls-files', '--stage', '-z').split('\0')
    .filter((e) => e.startsWith('160000 ')).map((e) => e.slice(e.indexOf('\t') + 1)));
}

// The folders of code the supervisor runs on the commit and push: the hooks folders desk-setup and
// husky use, the worktree's own core.hooksPath where it is inside the worktree, and scripts/desk.
function runsOutside(wt) {
  let hooks = null;
  try { hooks = gitOut(wt, 'config', '--get', 'core.hooksPath').trim(); } catch { /* unset */ }
  const own = hooks ? relative(resolve(wt), resolve(wt, hooks)) : null;
  return ['.githooks', '.husky', 'scripts/desk', ...(own && !own.startsWith('..') && !own.startsWith(sep) ? [own.split(sep).join('/')] : [])];
}

const inside = (root, p) => p === root || p.startsWith(`${root}${sep}`);
const real = (p) => { try { return realpathSync(p); } catch { return null; } };

// Why path `rel` of the patch in `wt` is one a Claude worker could not have written, or null.
// A nested repository or a submodule is refused whole: once committed, the supervisor's git commands would
// run inside it, under a config (a core.fsmonitor, a hook) that no digest of the worktree's own covers.
export function deniedWhy(wt, rel, { envFiles = [], outside = runsOutside(wt), links = new Set() } = {}) {
  const parts = rel.split('/').filter(Boolean);
  if (parts[0] === '.git') return "the worktree's git metadata";
  if (parts.includes('.git')) return 'git metadata of a nested repository';
  if (links.has(rel.replace(/\/$/, ''))) return 'a submodule (a gitlink), which git would run commands inside';
  if (rel.endsWith('/')) return 'a nested git repository, which git would run commands inside';
  if (parts[0] === '.claude') return "the worktree's .claude/ folder, which a worker may not write";
  const ran = outside.find((d) => rel === d || rel.startsWith(`${d}/`));
  if (ran) return `the repo's git hooks or pre-push checks (${ran}/), which the supervisor runs outside the Codex sandbox`;
  if (isEnvFileName(basename(rel)) || envFileRels(envFiles).includes(rel)) return 'an env file, which a worker may not read or write';
  const root = real(wt) ?? resolve(wt);
  const abs = join(wt, rel);
  const parent = real(dirname(abs));
  if (parent && !inside(root, parent)) return `under a link that leads outside the worktree, to ${parent}`;
  let st = null;
  try { st = lstatSync(abs); } catch { return null; }
  // git status names a folder only for a nested repository or a submodule; it lists a plain one's files.
  if (st.isDirectory()) return 'a nested git repository or submodule, which git would run commands inside';
  if (!st.isSymbolicLink()) return null;
  const to = resolve(dirname(abs), readlinkSync(abs));
  const lands = real(to) ?? to;
  return inside(root, lands) ? null : `a link to ${to}, outside the worktree`;
}

// The check. `keep` is the patch's `setup` (setupFiles): those still untracked and unchanged are no part
// of it, and `kept` names them for staging to leave out (addSpecs).
// -> { kind: 'empty' } | { kind: 'denied', denied: [{ path, why }] } | { kind: 'ok', paths, kept }
export function checkPatch(wt, { envFiles = [], keep = [] } = {}) {
  const paths = patchPaths(wt, { envFiles, keep });
  if (!paths.length) return { kind: 'empty' };
  const outside = runsOutside(wt);
  const links = gitlinks(wt);
  const denied = paths.map((path) => ({ path, why: deniedWhy(wt, path, { envFiles, outside, links }) })).filter((d) => d.why);
  if (denied.length) return { kind: 'denied', denied };
  const listed = new Set(paths);
  const kept = keep.map((k) => k?.path).filter((p) => p && !listed.has(p) && existsSync(join(wt, p)) && isEnvFile(p, envFiles));
  return { kind: 'ok', paths, kept };
}

// The values of the worktree's env files a key could be copied from: each one isSecret names, 8
// characters or more, and each line of 16 or more of a value that runs over several. A placeholder
// (`placeholders`, §4 Env placeholder prefixes) is no key, and a patch may well hold the same one.
function envValues(wt, { envFiles = [], placeholders } = {}) {
  let root = [];
  try { root = readdirSync(wt).filter(isEnvFileName); } catch { /* none */ }
  const out = [];
  for (const rel of new Set([...root, ...envFileRels(envFiles)])) {
    let text = '';
    let fd = null;
    // A regular file only (a link followed), judged on the open descriptor: a blocking open of a named pipe
    // waits for a writer, and the pass with it, and a check before the open could be raced.
    try {
      fd = openSync(join(wt, rel), fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
      if (!fstatSync(fd).isFile()) continue;
      text = readFileSync(fd, 'utf8');
    } catch { continue; } finally { if (fd != null) closeSync(fd); }
    for (const { name, raw } of envEntries(text, { dotted: true })) {
      const v = raw.trim().replace(/^(["'`])([\s\S]*)\1$/, '$2');
      if (v.length < 8 || !isSecret(name, v) || isPlaceholder(v, placeholders)) continue;
      out.push(v, ...v.split('\n').map((l) => l.trim()).filter((l) => l.length >= 16 && l !== v));
    }
  }
  return out;
}

// What looks like a key in the patch's added lines or codex's final message: a provider's key shape
// (keyPrefixesIn) or a value of one of the worktree's env files. Never the value itself.
//   -> [{ where, what }]
export function secretsIn(wt, { envFiles = [], placeholders, added = '', final = '' } = {}) {
  const values = envValues(wt, { envFiles, placeholders });
  return [['the patch', added], ["codex's final message", final]]
    .map(([where, text]) => ({ where, what: keyKinds(text, values).join(', ') })).filter((h) => h.what);
}

// What in `text` looks like a key: each provider's key shape, and any of `values` (envValues).
const keyKinds = (text, values) => [...keyPrefixesIn(text), ...(values.some((v) => text.includes(v)) ? ['a value from an env file'] : [])];

// The env-files and env-placeholders rows, read through desk-env (`E`) as secretsIn and its kin take them.
// No env-files row is none. Placeholders as copy-env.sh reads them: unset is the default prefixes
// (undefined), and a row that cannot be read is none.
export function envRows(E) {
  let envFiles = [];
  try { const v = E.configValues('env-files'); envFiles = v && !E.isNone(v) ? v : []; } catch { /* no row */ }
  let placeholders;
  try { const v = E.configValues('env-placeholders'); placeholders = v == null ? undefined : E.isNone(v) ? [] : v; } catch { placeholders = []; }
  return { envFiles, placeholders };
}

// `texts`, each one that holds what looks like a key replaced by `as`.
function keysWithheld(wt, texts, as, opts) {
  const values = envValues(wt, opts);
  return texts.map((x) => (keyKinds(x, values).length ? as : x));
}

// What a patch record holds of its ticket's text, as the commit and the PR may show it: its title, and its
// criteria, each withheld whole where it holds what looks like a key. The criteria are read as one text,
// as written: a key over several lines (a private key) shows in none of them alone.
export function ticketShown(wt, key, rec, opts) {
  const plain = `feat: ${key} Codex build`;
  const criteria = rec.criteria ?? [];
  const [title, asked] = keysWithheld(wt, [rec.title || plain, criteria.join('\n')], null, opts);
  return { title: cutText(title ?? plain, 200), criteria: asked === null ? ["(withheld: the ticket's criteria hold what looks like a key)"] : criteria };
}

// Paths, and checkPatch's denied ones, as a park or a report may show them: a path, or a reason (a link's
// target), that holds what looks like a key is withheld on its own, and every other one is named in full.
export const pathsShown = (wt, paths, opts) => keysWithheld(wt, paths, '[a path withheld: its name holds what looks like a key, see the worktree]', opts);
export function deniedShown(wt, denied, opts) {
  const paths = pathsShown(wt, denied.map((d) => d.path), opts);
  const whys = keysWithheld(wt, denied.map((d) => d.why), 'its reason is withheld too', opts);
  return paths.map((path, n) => ({ path, why: whys[n] }));
}

// The subscription that coded it, by number and plan: "Codex subscription #4 (plan: pro)".
export function codedBy(rec) {
  const n = rec?.n != null ? `#${rec.n}` : rec?.subscription ?? 'unnumbered';
  return `Codex subscription ${n} (plan: ${rec?.plan || 'not recorded'})`;
}

// A ticket's PR title from its tracker text (desk-jira get's `type :` and `summary :` lines) or its
// ticket file's first heading: `fix: <KEY> <summary>` for a bug, else `feat: <KEY> <summary>`.
export function titleFrom(key, text) {
  const s = String(text ?? '');
  const field = (name) => new RegExp(`^${name}\\s*:\\s*(.+)$`, 'mi').exec(s)?.[1]?.trim() ?? null;
  const summary = field('summary') ?? /^#\s+(.+)$/m.exec(s)?.[1]?.replace(new RegExp(`^${key}\\b[\\s:—-]*`), '').trim() ?? '';
  const type = /bug/i.test(field('type') ?? '') ? 'fix' : 'feat';
  return `${type}: ${key} ${summary || 'Codex build'}`.trim();
}

// The commit message: the PR's title, and the subscription that coded it. SUPERVISOR_MARK in it tells a
// commit the supervisor made from a patch (pass.mjs madeCommit, which takes only one made directly on
// the commit its Codex attempt started from).
export const SUPERVISOR_MARK = 'checked, committed and pushed by the desk supervisor';
export const commitMessage = (title, rec) => `${title}\n\nCoded by ${codedBy(rec)} with codex exec; ${SUPERVISOR_MARK}.\n`;
export const fixCommitMessage = (key, pr, rec) => `fix: ${key} review fix-up on PR #${pr}\n\nCoded by ${codedBy(rec)} with codex exec; ${SUPERVISOR_MARK}.\n`;

// The ticket's acceptance criteria from its text (ticket-text.mjs ticketText), one line each with its list
// marker off. Only the ticket's own words: what follows its `## Comments` line is anyone's.
export const criteriaFrom = (text) => criteria(String(text ?? '').split(/^## Comments$/m)[0]).map((l) => l.replace(/^(?:[#*-]+|\d+[.)])\s+/, ''));

// The draft PR's body (§5 PR body: intro, Changes, Testing), from the ticket's criteria and codex's final
// message. `back`: the files the pre-push checks rewrote, which putBack put back to the commit.
export function prBody({ key, rec, final, paths, back = [] }) {
  const said = String(final ?? '').trim() || '(codex left no final message)';
  return [`${key}, coded by ${codedBy(rec)} with codex exec in its sandbox. The desk supervisor checked the patch (no path a worker may not write), committed it, ran the repo's pre-push checks and opened this draft.`,
    ...(rec?.criteria?.length ? ['', `What ${key} asks for:`, '', ...rec.criteria.map((c) => `- ${c}`)] : []),
    '', '### Changes', '', ...paths.map((p) => `- \`${p}\``), '',
    '### Testing', '',
    ...(back.length ? ["The repo's pre-push checks passed, and rewrote these tracked files as they ran. Each was put back to this commit before the push, so what the checks wrote is not in it:", '', ...back.map((p) => `- \`${p}\``), ''] : []),
    "Codex's final message, as it wrote it (what it changed, the tests it ran and their results):", '',
    ...said.split('\n').map((l) => `> ${l}`), ''].join('\n');
}

// The failing command in scripts/desk/pre-push.sh's output (`pre-push: FAIL  <cmd> (…)`), or null.
export function prePushFailure(out) {
  const m = /^pre-push: FAIL {2}(.+?)(?: \(in (\S+)\))? \(\d+s, exit \d+\)$/m.exec(String(out ?? ''));
  return m ? (m[2] ? `${m[1]} (in ${m[2]})` : m[1]) : null;
}

const NOT_REACHED = 'Not reached: the commit, push, PR, review and Jira steps';
const firstLines = (text, max = 600) => { const s = String(text ?? '').trim().replace(/\s+/g, ' '); return s.length > max ? `${cutText(s, max)}…` : s; };

// The park questions the check and the publish end in.
// `withheld`: secretsIn found a key in the final message, so the park does not quote it.
const shown = (final, withheld) => (withheld || keyPrefixesIn(final).length ? '(withheld: it holds what looks like a key)' : firstLines(final) || '(none)');
export const emptyQuestion = (key, final, { withheld = false } = {}) => `${key}: its Codex worker finished with no changes, so nothing was committed or pushed. Codex's final message: ${shown(final, withheld)}. ${NOT_REACHED}`;
export const secretQuestion = (key, hits) => `${key}: its Codex patch was not published, as ${hits.map((h) => `${h.where} holds what looks like a key (${h.what})`).join(' and ')}, so nothing was committed or pushed: check the worktree by hand. ${NOT_REACHED}`;
export const deniedQuestion = (key, denied) => `${key}: its Codex patch touches ${denied.length === 1 ? 'a path' : 'paths'} a worker may not write, so nothing was committed or pushed: ${denied.map((d) => `${d.path} (${d.why})`).join('; ')}. ${NOT_REACHED}`;
// The worktree no longer holds the commit the checks passed: the checks ran code the patch can change,
// which may have committed or written since, so nothing after that commit is pushed unchecked.
export const configQuestion = (key, sha) => `${key}: its Codex patch was committed at ${String(sha).slice(0, 12)}, but the git config its push would run with has changed since (or could not be read), most likely written by its pre-push checks, so nothing was pushed: check the repo's .git/config and your own git config by hand. Not reached: the push, PR, review and Jira steps`;
// `files`: those putBack would not or could not put back, as pathsShown gives them.
export const movedQuestion = (key, sha, tip, files = []) => {
  const what = files.length ? `files that are not as it has them: ${files.slice(0, 10).join(', ')}${files.length > 10 ? `, and ${files.length - 10} more` : ''}` : 'or files written after it';
  return `${key}: its Codex patch was committed at ${String(sha).slice(0, 12)}, but its worktree has since changed (HEAD ${tip ? String(tip).slice(0, 12) : 'unreadable'}, ${what}), so nothing was pushed: only the checked commit may be. Not reached: the push, PR, review and Jira steps`;
};
// The commit, as its first 12 characters, that a park on movedQuestion is about, or null for any other
// question. Such a park is tried again once only files the commit holds differ from it, or none do.
export const movedFrom = (question) => /^\S+: its Codex patch was committed at ([0-9a-f]{12}), but its worktree has since changed /.exec(String(question ?? ''))?.[1] ?? null;
export const sandboxQuestion = (key, version, fault, sha) => `${key}: its Codex patch is committed at ${String(sha).slice(0, 12)}, but ${version || 'codex (its version unreadable)'} cannot run the repo's pre-push checks in its sandbox: ${fault}. Nothing was run unsandboxed or pushed. Not reached: the push, PR, review and Jira steps`;
export const prePushQuestion =(key, cmd, sha) => `${key}: its Codex patch is committed at ${String(sha).slice(0, 12)}, but the repo's pre-push check \`${cmd}\` failed, so nothing was pushed. Not reached: the push, PR, review and Jira steps`;
