#!/usr/bin/env node
// The dependency-install host action (host-actions.mjs): the packages a worker asked for and the person
// approved, added to the ticket's branch by desk. Switched on by config §3 worker-dependency-install at
// `ask` alone, and run only on the person's own yes to that exact request (install-answer.mjs).
//
//   host action dependency-install {"packages": ["zod@^3"], "dir": "apps/web", "dev": true}
//
// `dir` (the folder of the manifest, the repo root when left out) and `dev` may be left out.
//
//   dep-install.mjs add --pm <manager> --worktree <path> --head <sha> --dir <folder> --dev <yes|no>
//       --out <dir> --by <who approved> --ticket <KEY> --path <folders to find the manager in>
//       --mark <when the pass marked the yes> --cwd <the pass's folder> -- <package>...
//
// The pass that starts it may be killed while it runs, so it holds the yes itself (claimYes): once as it
// starts, and once just before it writes, with what it is about to commit. A yes taken back before that
// second claim installs nothing, and after it the commit can be found (addedCommit) whoever was killed.
//
// The ticket's head is exported to a fresh folder and the package manager resolves the new lockfile
// there with every package script off, writing no node_modules or virtualenv. Only then are the manifest
// and lockfile copied to the ticket's worktree and committed, so a run that fails leaves it untouched. A
// manager with no such add (MANAGERS) is refused, and so is a repo whose settings name code the manager
// would run (`code`) or a branch that changed its settings, manifests or lockfiles (branchRefusal).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cutText } from './cut-text.mjs';
import { exportTree } from './export-tree.mjs';
import { isMain } from './is-main.mjs';

export const INSTALL_ID = 'dependency-install';
export const INSTALL_ROW = 'worker-dependency-install';
const SELF = fileURLToPath(import.meta.url);
const MAX_PACKAGES = 20;
const ADD_TIMEOUT_MS = 4 * 60 * 1000;
const GIT_TIMEOUT_MS = 60 * 1000;

// ---- what may be asked for -----------------------------------------------------------------------
// A package by name, with an optional version, range or tag. Everything a manager reads as something
// else holds a character these refuse, or ends as an archive file does.
const JS_SPEC = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*(@(?:[\^~]|[<>]=?|=)?[a-z0-9][a-z0-9._+-]*)?$/i;
const PY_VERSION = String.raw`(?:==|~=|!=|<=|>=|<|>)[0-9][0-9a-z.*+!-]*`;
const PY_SPEC = new RegExp(String.raw`^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?(?:\[[a-z0-9._-]+(?:,[a-z0-9._-]+)*\])?(?:${PY_VERSION}(?:,${PY_VERSION})*)?$`, 'i');
const ARCHIVE = /\.(?:tgz|tar|tar\.\w+|zip|whl)$/i;
const FOLDER = /^[A-Za-z0-9_@+][A-Za-z0-9._@+-]*$/;

const jsName = (spec) => { const at = spec.indexOf('@', 1); return at < 0 ? spec : spec.slice(0, at); }; // cut-ok: to the version's @
const pyName = (spec) => /^[A-Za-z0-9._-]+/.exec(spec)[0].toLowerCase().replace(/[-_.]+/g, '-');

// A Yarn range naming a script Yarn runs to make the package, as written or inside a patch: range.
const EXEC = /exec(?::|%3a)/i;
// The same in YAML, where a package whose name ends so is a key, its colon followed by a space (tinyexec: "npm:^1").
const YAML_EXEC = /exec(?::(?!\s)|%3a)/i;
// A git dependency as Yarn 2 and later lock one, as written or inside a patch: range.
const LOCKED_GIT = /(?:[#&]|%23|%26)commit(?:=|%3d)/i;

const NODE_MANAGER = { manifest: 'package.json', spec: JS_SPEC, name: jsName };
// Each manager whose add resolves a lockfile with package scripts off: its files, the command, `code`, what
// in the branch it would run as code whatever its flags say, and `unsafe`, why a version of it cannot.
const MANAGERS = {
  npm: { ...NODE_MANAGER, locks: ['package-lock.json', 'npm-shrinkwrap.json'],
    add: (dev) => ['install', '--package-lock-only', '--ignore-scripts', '--allow-git=none', '--location=project', '--no-audit', '--no-fund', ...(dev ? ['--save-dev'] : ['--save'])],
    // A git dependency's own .npmrc may name another program as git. An npm too old for --allow-git
    // prepares one with a second npm, which takes these over that file.
    env: () => ({ npm_config_ignore_scripts: 'true', npm_config_git: 'git' }) },
  pnpm: { ...NODE_MANAGER, locks: ['pnpm-lock.yaml'],
    add: (dev) => ['add', '--lockfile-only', '--ignore-scripts', '--ignore-pnpmfile', '--ignore-workspace-root-check', ...(dev ? ['--save-dev'] : [])],
    code: [['.pnpmfile.cjs'], ['.pnpmfile.mjs']] },
  yarn: { ...NODE_MANAGER, locks: ['yarn.lock'],
    // Yarn 1 has no lockfile-only add, so it installs into the export, which is thrown away.
    add: (dev, major) => ['add', ...(major === 1 ? ['--ignore-scripts', '--non-interactive', '--ignore-workspace-root-check'] : ['--mode=update-lockfile']), ...(dev ? ['--dev'] : [])],
    // Yarn 4 runs yarn.config.cjs after an add where the repo has its constraints checked. An older Yarn
    // stops on a setting it does not know, so only 4 is given that one. Every Yarn packs a git dependency by
    // running its scripts, --ignore-scripts or not, so git is allowed no protocol to fetch one by.
    env: (major) => ({ GIT_ALLOW_PROTOCOL: 'none', YARN_ENABLE_SCRIPTS: 'false', ...(major >= 4 ? { YARN_ENABLE_CONSTRAINTS_CHECKS: 'false' } : {}) }),
    unsafe: yarnRefusal, refuses: yarnRuns,
    // Matched anywhere, and any escape with it, as a key may be quoted.
    code: [['.yarnrc.yml', new RegExp(String.raw`yarnPath|plugins|${YAML_EXEC.source}|\\`, 'i')], ['.yarnrc', /yarn-path|\\/]] },
  bun: { ...NODE_MANAGER, locks: ['bun.lock', 'bun.lockb'],
    add: (dev) => ['add', '--lockfile-only', '--ignore-scripts', ...(dev ? ['--dev'] : [])],
    code: [['bunfig.toml', /scanner|\\/]] },
  uv: { manifest: 'pyproject.toml', locks: ['uv.lock'], spec: PY_SPEC, name: pyName,
    // A source distribution runs its own build code to be read, so only wheels are resolved. The repo's own
    // packages are built whatever the flags say, unless their manifests give all uv reads (buildsToRead).
    add: (dev) => ['add', '--no-sync', '--no-build', ...(dev ? ['--dev'] : [])], refuses: buildsToRead },
};
const SUPPORTED = Object.keys(MANAGERS);

// The files that decide what an add resolves and runs, by name in any case, wherever they sit: the
// settings a manager, Corepack or git's export reads, the manifests and the lockfiles.
const SETTINGS = new Set(['.npmrc', '.pnpmrc', '.pnpmfile.cjs', '.pnpmfile.mjs', 'pnpm-workspace.yaml', '.yarnrc', '.yarnrc.yml', 'yarn.config.cjs', '.pnp.cjs', '.pnp.loader.mjs', 'bunfig.toml', '.bunfig.toml',
  'uv.toml', '.python-version', '.python-versions', '.corepack.env', '.gitattributes']);
const ENV_FILE = /^\.env(?:\.(?:local|development|production|test|yarn))*$/;
const SETTINGS_FOLDERS = new Set(['node_modules', '.yarn', '.venv']);
const MANIFESTS = new Set(Object.values(MANAGERS).map((m) => m.manifest));
const LOCKS = new Set(Object.values(MANAGERS).flatMap((m) => m.locks));
function kindOf(path) {
  // A disk that ignores case also takes a letter such as the long s for its plain form.
  const folders = path.normalize('NFKC').toUpperCase().toLowerCase().split('/');
  const name = folders.pop();
  if (SETTINGS.has(name) || ENV_FILE.test(name) || folders.some((f) => SETTINGS_FOLDERS.has(f))) return 'settings';
  return MANIFESTS.has(name) ? 'manifest' : LOCKS.has(name) ? 'lockfile' : null;
}
// The package.json fields no add reads, which a worker may change without asking.
const FREE_FIELDS = new Set(['name', 'version', 'description', 'private', 'type', 'main', 'module', 'types', 'exports', 'files', 'bin', 'scripts', 'keywords']);

const inDir = (dir, file) => (dir === '.' ? file : `${dir}/${file}`);
// `dir` and each folder above it, up to the repo root.
const upFrom = (dir) => { const parts = dir === '.' ? [] : dir.split('/'); return [...parts.map((_, i) => parts.slice(0, parts.length - i).join('/')), '.']; };

const git = (cwd, args, env = {}) => spawnSync('git', ['-C', cwd, '--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
  { encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } });
const lastLine = (r) => cutText(String(r.stderr || r.stdout || r.error?.message || '').trim().split('\n').pop(), 300);
// File `path` as committed at `head`, or null where it is not a plain file there (a symlink included).
function committed(repo, head, path) {
  if (!/^100(?:644|755) blob /.test(git(repo, ['ls-tree', head, '--', path]).stdout ?? '')) return null;
  const r = git(repo, ['cat-file', 'blob', `${head}:${path}`]);
  return r.status === 0 ? r.stdout : null;
}

// What manifest or lockfile `path` holding `text` asks an add to resolve, as a hash.
function asksFor(path, text) {
  let said = text ?? '';
  if (/package\.json$/i.test(path)) {
    try { said = JSON.stringify(Object.entries(JSON.parse(text ?? '{}')).filter(([k, v]) => !FREE_FIELDS.has(k) && JSON.stringify(v) !== '{}').sort()); } catch { /* read as text */ }
  }
  return createHash('sha256').update(said).digest('hex');
}
// What `files` ask for as desk committed them at `head`: { path: hash }, kept on the ticket (deps_added).
export const addedAt = (repo, head, files) => Object.fromEntries(files.map((f) => [f, asksFor(f, committed(repo, head, f))]));
// The commit an installer made in `worktree` on its claim `adding` ({ head, files }, claimYes), or null:
// the first one after that head, where it holds what the claim said it would.
export function addedCommit(worktree, adding) {
  if (!worktree || !adding?.head || !adding.files) return null;
  const sha = git(worktree, ['rev-list', '--first-parent', '--ancestry-path', '--reverse', `${adding.head}..HEAD`]).stdout?.split('\n')[0];
  if (!sha) return null;
  const now = addedAt(worktree, sha, Object.keys(adding.files));
  return Object.entries(adding.files).every(([f, asks]) => now[f] === asks) ? sha : null;
}

// Why an add on the branch at `head` could run or resolve something the person was not shown, or null: the
// branch changed, since it left `base`, a file kindOf names, by anything but desk's own adds (`added`).
function branchRefusal({ repo, base, head, added }) {
  const from = git(repo, ['merge-base', head, base ?? '']).stdout?.trim();
  const r = from ? git(repo, ['diff-tree', '-r', '-z', '--no-renames', from, head]) : null;
  if (r?.status !== 0) return `what the ticket's branch changed since ${base ?? 'its base'} could not be read`;
  const parts = r.stdout.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const mode = parts[i].split(' ')[1], path = parts[i + 1], kind = kindOf(path);
    if (mode === '120000' || mode === '160000') return `${path} is a symlink or submodule the ticket's branch changed`;
    if (!kind || (kind === 'manifest' && mode === '000000')) continue;
    if (kind === 'settings') return `the ticket's branch changed ${path}, which decides what a package manager runs or where it looks`;
    const now = asksFor(path, committed(repo, head, path));
    if (now !== asksFor(path, committed(repo, from, path)) && now !== added?.[path]) return `the ticket's branch changed the packages or settings in ${path}, beyond what you approved`;
  }
  return null;
}

// Why the request `params` ({ packages, dir, dev }) may not be put to the person, or null. `managers` is
// config §4 Package manager's items; `repo` and `head` the ticket's worktree and its commit; `base` the
// ref its branch left; `added` what desk's own adds left on it (addedAt).
export function installRefusal(params, { managers = [], repo, head, base, added }) {
  const bad = params.packages.find((p) => !(JS_SPEC.test(p) || PY_SPEC.test(p)) || ARCHIVE.test(p));
  if (bad !== undefined) return `${JSON.stringify(bad)} is not a package name with an optional version: a path, a URL, a git address and a command option are never added`;
  if (params.dir !== '.' && !params.dir.split('/').every((s) => FOLDER.test(s))) return `its folder ${JSON.stringify(params.dir)} is not a path inside the ticket's worktree`;
  const known = managers.filter((m) => Object.hasOwn(MANAGERS, m));
  if (!known.length) return `desk adds a package only with ${SUPPORTED.join(', ')}, whose add it can run with package scripts off, and this repo's package manager is ${managers.join(', ') || 'not set'}`;
  const pm = managerAt(params, { managers, repo, head });
  if (!pm) return `${known.map((m) => inDir(params.dir, MANAGERS[m].manifest)).join(' or ')} is not a file committed on the ticket's branch`;
  const m = MANAGERS[pm];
  const odd = params.packages.find((p) => !m.spec.test(p));
  if (odd !== undefined) return `${JSON.stringify(odd)} is not a package name with an optional version as ${pm} writes one`;
  const names = params.packages.map(m.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice) return `it names ${twice} twice`;
  for (const folder of upFrom(params.dir)) {
    for (const [file, re] of m.code ?? []) {
      const text = committed(repo, head, inDir(folder, file));
      if (text != null && (!re || re.test(text))) return `${inDir(folder, file)} holds code ${pm} runs as it adds a package, which desk cannot keep from running`;
    }
    // Corepack fetches and runs whatever this names, a URL included.
    const pinned = m.manifest === 'package.json' ? packageManagerOf(committed(repo, head, inDir(folder, 'package.json'))) : null;
    if (pinned != null && !/^[a-z]+@\d[\w.+-]*$/.test(pinned)) return `${inDir(folder, 'package.json')} pins its package manager to ${JSON.stringify(pinned)}, which is not a released version`;
    const old = pinned?.startsWith(`${pm}@`) ? m.unsafe?.(pinned.slice(pm.length + 1)) : null; // cut-ok: past the manager's name and its @
    if (old) return `${inDir(folder, 'package.json')} pins ${pinned.split('+')[0]}, and ${old}`;
  }
  return m.refuses?.(repo, head) ?? branchRefusal({ repo, base, head, added });
}
const packageManagerOf = (text) => { try { const v = JSON.parse(text)?.packageManager; return v == null ? null : String(v); } catch { return null; } };
// The first of `managers` whose manifest is committed in the request's folder.
const managerAt = ({ dir }, { managers, repo, head }) => managers.find((m) => Object.hasOwn(MANAGERS, m) && committed(repo, head, inDir(dir, MANAGERS[m].manifest)) != null) ?? null;

// The refusal `why` gives for the first file at `head` whose path matches `name` and whose text `runs`, or null.
function refuseWhere(repo, head, name, runs, why) {
  const r = git(repo, ['ls-tree', '-r', '-z', '--name-only', head]);
  if (r.status !== 0) return 'the files on the ticket\'s branch could not be read';
  const found = r.stdout.split('\0').filter((f) => name.test(f)).find((f) => runs(committed(repo, head, f) ?? '', f));
  return found ? why(found) : null;
}
// The pyproject.toml at `head` whose package uv would build, running the repo's own code, to read what it
// depends on: one with dynamic fields, a build system and no [project], or a source that is a folder.
function buildsToRead(repo, head) {
  return refuseWhere(repo, head, /(?:^|\/)pyproject\.toml$/i,
    (text) => /\bdynamic\b|\\u/i.test(text) || (/\bbuild-system\b/.test(text) && !/^\s*\[\s*project\s*\]/m.test(text)) || (/\bsources\b/.test(text) && /\bpath\b["']?\s*=/.test(text)),
    (f) => `uv may run the repo's own build code to read ${f}, which desk cannot keep from running`);
}
// The refusal for a file at `head` with a dependency Yarn makes by running a script, or null. Yarn 4 may
// download a git dependency already locked to GitHub without git, asking no setting, and run its scripts to
// pack it. A new one it looks up with git first, which `env` stops.
function yarnRuns(repo, head) {
  return execToRun(repo, head) ?? refuseWhere(repo, head, /(?:^|\/)yarn\.lock$/i, (text) => LOCKED_GIT.test(text),
    (f) => `${f} holds a git dependency, whose own scripts yarn may run as it adds a package, which desk cannot keep from running`);
}
// The package.json or yarn.lock at `head` with a dependency Yarn makes by running a script (exec:). The
// script may be any file the branch changed, and a repo may mark one to run with package scripts off.
function execToRun(repo, head) {
  return refuseWhere(repo, head, /(?:^|\/)(?:package\.json|yarn\.lock)$/i, (text, f) => {
    if (/yarn\.lock$/i.test(f)) return YAML_EXEC.test(text);
    try {
      const said = JSON.parse(text.replace(/^\uFEFF/, '') || '{}');
      return [...DEP_FIELDS, 'resolutions'].some((k) => EXEC.test(JSON.stringify(said?.[k] ?? '')));
    } catch { return EXEC.test(text) || /\\u/i.test(text); }
  }, (f) => `yarn runs the script behind the exec: dependency in ${f} as it adds a package, which desk cannot keep from running`);
}
// Why Yarn `version` cannot add a package with scripts off, or null. Yarn 2's add always installs, and runs
// the repo's own install scripts. Yarn 3 runs a git dependency's scripts to pack it, whatever its settings
// say. Yarn 4 before 4.14 does too, and runs an exec: dependency's script, in a published package as well.
function yarnRefusal(version) {
  const [major, minor] = version.split('.').map((x) => Number.parseInt(x, 10));
  return major === 1 || major > 4 || (major === 4 && minor >= 14) ? null
    : `desk cannot keep Yarn ${version.split('+')[0]} from running scripts as it adds a package: it needs Yarn 1, or Yarn 4.14 or later`;
}

// The packages a request names, as the person reads them.
export function packagesText(params) {
  const list = (Array.isArray(params?.packages) ? params.packages : []).map((p) => `\`${String(p).replace(/[`\s]+/g, ' ')}\``);
  const dir = typeof params?.dir === 'string' && params.dir !== '.' ? ` in \`${params.dir.replace(/[`\s]+/g, ' ')}\`` : '';
  return `${list.join(', ') || 'no package'}${params?.dev === true ? ' (for development)' : ''}${dir}`;
}
// Config §4 Package manager's items as manager names: the first item's first word, and any other item
// that is one word ("npm is forbidden" names none).
export const managersOf = (items) => (items ?? []).map((x, i) => (i ? /^[a-z]+$/ : /^[a-z]+/).exec(String(x).trim())?.[0]).filter(Boolean);

// ---- the handler ---------------------------------------------------------------------------------
// Where the manager is looked for: beside the node running desk, the system folders, then where each
// installer puts its own. Never a folder in the worktree.
const HOME = process.env.HOME ?? '';
const MANAGER_PATH = [dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin',
  ...(HOME ? ['.local/bin', '.bun/bin', 'Library/pnpm', '.local/share/pnpm', '.cargo/bin'].map((d) => join(HOME, d)) : [])];

// What queue.mjs is given to write to the queue the pass reads, beside the pass's folder: its DESK_ settings.
const deskSettings = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => /^DESK_[A-Z0-9_]*$/.test(k)));

export const dependencyInstall = ({ path = MANAGER_PATH, env = deskSettings } = {}) => Object.freeze({
  id: INSTALL_ID, capability: 'install', row: INSTALL_ROW, bins: ['node'], timeoutMs: ADD_TIMEOUT_MS + 2 * 60 * 1000,
  params: { packages: { type: 'strings', max: MAX_PACKAGES }, dir: { type: 'string', max: 200, default: '.' }, dev: { type: 'boolean', default: false } },
  admit: installRefusal,
  run: (p, { dir, head, repo, managers, key, approval }) => ({
    bin: 'node',
    args: [SELF, 'add', '--pm', managerAt(p, { managers, repo, head }) ?? '', '--worktree', repo, '--head', head, '--dir', p.dir, '--dev', p.dev ? 'yes' : 'no',
      '--out', dir, '--by', approval.by, '--ticket', key, '--path', path.join(delimiter), '--mark', approval.adding?.at ?? '', '--cwd', process.cwd(), '--', ...p.packages],
    env: env(),
  }),
});

// ---- the install ---------------------------------------------------------------------------------
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];
// Why the manifest `after` is not `before` with exactly `names` added, or null.
function manifestRefusal(m, before, after, names) {
  if (m.manifest !== 'package.json') {
    const text = after.toLowerCase().replace(/[-_.]+/g, '-');
    const gone = names.find((n) => !text.includes(n));
    return gone ? `${gone} is not in the manifest it wrote` : null;
  }
  const a = JSON.parse(before), b = JSON.parse(after);
  const key = Object.keys({ ...a, ...b }).find((k) => !DEP_FIELDS.includes(k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  if (key) return `it changed ${key} in the manifest`;
  for (const f of DEP_FIELDS) {
    const other = Object.keys({ ...a[f], ...b[f] }).find((n) => a[f]?.[n] !== b[f]?.[n] && !names.includes(n));
    if (other) return `it changed ${other}, which was not asked for`;
  }
  const gone = names.find((n) => !DEP_FIELDS.some((f) => b[f]?.[n] != null));
  return gone ? `${gone} is not in the manifest it wrote` : null;
}

function findManager(pm, path) {
  for (const d of path) { const p = join(d, pm); if (existsSync(p) && statSync(p).isFile()) return p; }
  throw new Error(`${pm} is not in ${path.join(', ')}`);
}

// Claims the yes to ticket `ticket`'s packages for this process, in the queue under its lock, only while the
// claim made at `mark` still stands on it: `more` is what the claim says beside whose it is and when.
// -> when it was made. Throws where the yes was taken back, or another pass has claimed it since.
function claimYes({ ticket, mark, cwd }, more = {}) {
  const at = new Date().toISOString();
  const r = spawnSync(process.execPath, [join(dirname(SELF), 'queue.mjs'), 'set', ticket, `park.install.adding=${JSON.stringify({ pid: process.pid, at, ...more })}`,
    '--if', 'state=parked', '--if', 'park.install.yes=true', '--if', `park.install.adding.at=${mark}`], { cwd, encoding: 'utf8', timeout: GIT_TIMEOUT_MS });
  if (r.status !== 0) throw new Error(`the yes to it could not be confirmed as still standing: ${lastLine(r)}`);
  return at;
}

// Adds the packages and commits them. -> { commit (null where the branch already has them), files }.
// Throws, with the worktree as it was, on anything that stops it. `mark` is when the pass marked the yes,
// and `cwd` the folder it runs in, from which queue.mjs finds the same queue.
export function addPackages({ pm, packages, dir, dev, worktree, head, out, by, ticket, path, mark, cwd }) {
  // Before the run folder is touched, which a later pass's installer may be using by now.
  const claimed = claimYes({ ticket, mark, cwd });
  if (git(worktree, ['rev-parse', 'HEAD']).stdout?.trim() !== head) throw new Error('the ticket\'s worktree has moved to another commit');
  const m = MANAGERS[pm];
  const names = packages.map(m.name);
  const manifest = inDir(dir, m.manifest);
  const files = [manifest, ...upFrom(dir).flatMap((d) => m.locks.map((l) => inDir(d, l)))];
  const tree = join(out, 'tree');
  const index = join(out, 'index');
  const clean = () => { rmSync(tree, { recursive: true, force: true }); rmSync(index, { force: true }); };
  clean();
  mkdirSync(out, { recursive: true });
  try {
    const failed = exportTree(worktree, head, tree, out, GIT_TIMEOUT_MS);
    if (failed) throw new Error(failed);
    // The export has no .git: it is read against the ticket's head through an index of its own.
    const gitDir = git(worktree, ['rev-parse', '--absolute-git-dir']).stdout.trim();
    const inTree = (args) => {
      const r = git(tree, ['--git-dir', gitDir, '--work-tree', tree, ...args], { GIT_INDEX_FILE: index });
      if (r.status !== 0) throw new Error(`git could not read the export: ${lastLine(r)}`);
      return r.stdout;
    };
    const status = () => new Set(inTree(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']).split('\0').filter(Boolean));
    inTree(['read-tree', head]);
    const before = status();
    // git archive may fill in or leave out a file (export-subst, export-ignore), and a Mac's disk folds two
    // names into one, so what the request's checks read must be what the manager will. A .gitattributes
    // left out is no matter: no manager reads it.
    const odd = [...before].filter((x) => !/^ D (?:.*\/)?\.gitattributes$/.test(x)).map((x) => x.slice(3)).find(kindOf); // cut-ok: git's two status letters and a space
    if (odd) throw new Error(`${odd} is not the same once exported as it is on the ticket's branch`);

    const env = { PATH: path.join(delimiter), HOME, LANG: 'C.UTF-8', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0', COREPACK_ENV_FILE: '0',
      // A folder that is not there, so uv never runs the Python of a committed .venv.
      UV_PROJECT_ENVIRONMENT: join(out, 'no-venv') };
    const bin = findManager(pm, path);
    const run = (args, major = null) => {
      const r = spawnSync(bin, args, { cwd: join(tree, dir), env: { ...env, ...m.env?.(major) }, encoding: 'utf8', timeout: ADD_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
      if (r.error?.code === 'ETIMEDOUT') throw new Error(`${pm} did not finish within ${ADD_TIMEOUT_MS / 60000} minutes`);
      if (r.status !== 0) throw new Error(`${pm} ${args[0]} failed: ${cutText(String(r.stderr || r.stdout || r.error?.message || '').trim().replace(/\s*\n\s*/g, ' | '), 600)}`);
      return r.stdout;
    };
    const version = m.unsafe ? run(['--version']).trim() : null;
    const old = version == null ? null : m.unsafe(version);
    if (old) throw new Error(old);
    const major = version == null ? null : Number.parseInt(version, 10);
    run([...m.add(dev, major), ...packages], major);

    const changed = [...status()].filter((x) => !before.has(x)).map((x) => x.slice(3)).filter((f) => !f.split('/').includes('node_modules')); // cut-ok: git's two status letters and a space
    const extra = changed.filter((f) => !files.includes(f));
    if (extra.length) throw new Error(`${pm} also changed ${extra.slice(0, 5).join(', ')}${extra.length > 5 ? ', …' : ''}, and only the manifest and lockfile may change`);
    const wrong = manifestRefusal(m, committed(worktree, head, manifest), readFileSync(join(tree, manifest), 'utf8'), names);
    if (wrong) throw new Error(`${pm} did not add exactly those packages: ${wrong}`);
    if (!changed.length) return { commit: null, files: [] };
    // Read back through git, whose settings may store a file with other line endings.
    inTree(['add', '--', ...changed]);
    const asks = Object.fromEntries(changed.map((f) => [f, asksFor(f, inTree(['cat-file', 'blob', `:${f}`]))]));
    const claim = () => claimYes({ ticket, mark: claimed, cwd }, { head, files: asks });
    return { commit: commitFiles({ worktree, tree, files: changed, packages, by, ticket, claim }), files: changed };
  } finally { clean(); }
}

// Copies `files` from the export into the worktree and commits them alone, whatever else it holds.
// `claim()` is made once nothing is left to check, and throws where they may no longer be added.
function commitFiles({ worktree, tree, files, packages, by, ticket, claim }) {
  const dirty = git(worktree, ['status', '--porcelain', '--', ...files]);
  if (dirty.status !== 0 || dirty.stdout.trim()) throw new Error(`the ticket's worktree has uncommitted changes in ${files.join(' or ')}`);
  const had = files.filter((f) => existsSync(join(worktree, f)));
  const link = had.find((f) => lstatSync(join(worktree, f)).isSymbolicLink());
  if (link) throw new Error(`${link} is a symlink in the ticket's worktree`);
  const step = (args) => { const r = git(worktree, args); if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${lastLine(r)}`); };
  claim();
  try {
    for (const f of files) copyFileSync(join(tree, f), join(worktree, f));
    step(['add', '--', ...files]);
    step(['commit', '-q', '--no-verify', '--only', '-m', `chore(deps): add ${packages.join(', ')}`,
      '-m', `Approved by ${by} for ${ticket}. Added by desk with package scripts off.`, '--', ...files]);
  } catch (e) {
    git(worktree, ['reset', '-q', '--', ...files]);
    for (const f of files) if (!had.includes(f)) rmSync(join(worktree, f), { force: true });
    if (had.length) git(worktree, ['checkout', '-q', 'HEAD', '--', ...had]);
    throw e;
  }
  return git(worktree, ['rev-parse', 'HEAD']).stdout.trim();
}

function add(argv) {
  const at = argv.indexOf('--');
  const o = {};
  for (let i = 0; i < at; i += 2) o[argv[i].replace(/^--/, '')] = argv[i + 1];
  const missing = ['pm', 'worktree', 'head', 'dir', 'dev', 'out', 'by', 'ticket', 'path', 'mark', 'cwd'].find((k) => !o[k]);
  if (at < 0 || missing || at === argv.length - 1) { console.error(`dep-install: ${missing ? `--${missing} is needed` : 'no package named'}`); process.exit(2); }
  try { console.log(JSON.stringify(addPackages({ ...o, dev: o.dev === 'yes', path: o.path.split(delimiter), packages: argv.slice(at + 1) }))); }
  catch (e) { console.error(String(e?.message ?? e).replace(/\s*\n\s*/g, ' | ')); process.exit(1); }
}
// What each subcommand runs, given its arguments.
export const SUBCOMMANDS = { add };
if (isMain(import.meta.url, process.argv[1])) {
  const [cmd, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(SUBCOMMANDS, cmd)) { console.error('usage: dep-install.mjs add … -- <package>...'); process.exit(2); }
  SUBCOMMANDS[cmd](args);
}
