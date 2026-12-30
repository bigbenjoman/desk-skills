// What an autopilot worker tests before it pushes: the tests related to its changed files, or the
// full suites. CI runs the full suites on every push regardless, so a worker runs only what its
// change can break, found through the import graph by the configured §4 Related tests command
// (`vitest related`, `jest --findRelatedTests`, or a pytest affected-set command). Some changes reach
// tests no import graph walk from the changed file finds, and those run the full suites:
//   - a lockfile: every dependency can have moved
//   - a root file, or a test or build config anywhere (package.json, tsconfig, *.config.*, conftest.py,
//     pyproject.toml, …): it changes how every test of its project runs
//   - a file in a shared package: a JS workspace package another workspace package depends on, whose
//     dependants' tests sit in other projects that a per-project related run never looks at
//   - a deleted or renamed file: its importers cannot be found from a path that no longer exists
// A changed file in a workspace package no configured suite holds (a new app, say) would run nothing,
// so uncoveredWorkspaces() names those packages, to be run by their own package.json test script.
// Pure apart from workspacePackages() and packageManager(), which read files under a root, and
// changesIn(), which asks git.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix } from 'node:path';

export const LOCKFILES = new Set([
  'pnpm-lock.yaml', 'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'bun.lockb', 'bun.lock',
  'uv.lock', 'poetry.lock', 'Pipfile.lock', 'pdm.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock',
]);
// Files at the root that change no test: documentation and licences.
const DOC = /(^|\/)(README|CHANGELOG|CONTRIBUTING|LICEN[CS]E|NOTICE|CODEOWNERS)([.-][^/]*)?$|\.(md|markdown|mdx|txt|rst)$/i;
// Test and build config, wherever it sits: it changes how every test of its project runs.
const CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|jsconfig\.json|[^/]+\.config\.[cm]?[jt]s|[^/]+\.config\.json|(jest|vitest)\.(setup|workspace)[^/]*|vitest\.workspace\.[^/]+|\.babelrc[^/]*|\.swcrc|conftest\.py|pyproject\.toml|setup\.cfg|setup\.py|pytest\.ini|tox\.ini|pnpm-workspace\.yaml|turbo\.json|nx\.json)$/;

const base = (p) => p.slice(p.lastIndexOf('/') + 1);
export const isLockfile = (path) => LOCKFILES.has(base(path));
export const isConfig = (path) => (!path.includes('/') && !DOC.test(path)) || CONFIG.test(path);

// `git diff --name-status -M` lines (and `?? <path>` for untracked files) -> [{ status, path, from }].
export function parseNameStatus(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    const f = line.split('\t');
    if (f.length === 1) { const m = /^\?\?\s+(.+)$/.exec(line); if (m) out.push({ status: 'A', path: m[1] }); continue; }
    const status = f[0][0];
    if ((status === 'R' || status === 'C') && f.length >= 3) out.push({ status, path: f[2], from: f[1] });
    else out.push({ status, path: f[1] });
  }
  return out;
}
// The changes `range` (git diff's revision arguments) names in worktree `root`, as parseNameStatus gives
// them, or null where git cannot say: a caller then runs the check in full or stops, never runs nothing.
export function changesIn(root, ...range) {
  try {
    return parseNameStatus(execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', 'diff', '--name-status', '-M', ...range],
      { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { return null; }
}

// A glob with its `{a,b}` groups expanded. -> [globs]
function braces(g) {
  const m = /\{([^{}]*)\}/.exec(g);
  if (!m) return [g];
  return m[1].split(',').flatMap((alt) => braces(g.slice(0, m.index) + alt + g.slice(m.index + m[0].length)));
}
// An extglob (`@(a|b)`, `!(x)`, `+(x)`, `*(x)`, `?(x)`), which segment() does not read.
const EXTGLOB = /[@!+*?]\(/;
// One path segment of a glob as a RegExp: `*` any run, `?` one character, `[...]` a class, `[!...]`
// and `[^...]` a negated one, and an unclosed `[` itself. Null for a form it cannot read: an extglob,
// or a class the RegExp refuses (`[z-a]`).
export const segment = (s) => {
  if (EXTGLOB.test(s)) return null;
  let re = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*') { re += '[^/]*'; continue; }
    if (c === '?') { re += '[^/]'; continue; }
    if (c === '[') {
      const neg = s[i + 1] === '!' || s[i + 1] === '^';
      const from = i + 1 + (neg ? 1 : 0);
      const end = s.indexOf(']', from + 1); // a `]` first in the class is one of its characters
      if (end > 0) {
        re += `[${neg ? '^' : ''}${s.slice(from, end).replace(/[\\\]^[]/g, '\\$&')}]`;
        i = end;
        continue;
      }
    }
    re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  try { return new RegExp(`^${re}$`); } catch { return null; }
};
// The directories a glob's segments match, `**` standing for zero or more directories in any segment
// and `subdirs(dir)` listing a directory's own. A segment segment() cannot read calls `unread()` and
// matches nothing. -> [dirs]
function globDirs(segs, subdirs, unread, at = '') {
  if (!segs.length) return at ? [at] : [];
  const [s, ...rest] = segs;
  if (s === '**') return [...globDirs(rest, subdirs, unread, at), ...subdirs(at || '.').flatMap((d) => globDirs(segs, subdirs, unread, d))];
  if (!/[*?[]/.test(s) && !EXTGLOB.test(s)) return globDirs(rest, subdirs, unread, at ? posix.join(at, s) : s);
  const re = segment(s);
  if (!re) { unread(); return []; }
  return subdirs(at || '.').filter((d) => re.test(posix.basename(d))).flatMap((d) => globDirs(rest, subdirs, unread, d));
}

// The workspace globs of a JS monorepo (pnpm-workspace.yaml's `packages:`, else package.json's
// `workspaces`), each expanded to the directories under the root that hold a package.json.
// -> [{ dir, name, deps: [names], test: its package.json test script | null, scripts: { name: command } }],
// with `partial: true` on the list where a glob held a form it cannot read (an extglob).
export function workspacePackages(root) {
  const read = (p) => { try { return readFileSync(join(root, p), 'utf8'); } catch { return null; } };
  let globs = [];
  const pnpm = read('pnpm-workspace.yaml');
  if (pnpm) {
    const block = /^packages:\s*\n((?:[ \t]*(?:-.*|#.*)?\n?)*)/m.exec(pnpm)?.[1] ?? '';
    globs = block.split('\n').map((l) => /^\s*-\s*['"]?([^'"#\s]+)['"]?/.exec(l)?.[1]).filter(Boolean);
  } else {
    try {
      const w = JSON.parse(read('package.json') ?? '{}').workspaces;
      globs = Array.isArray(w) ? w : Array.isArray(w?.packages) ? w.packages : [];
    } catch { globs = []; }
  }
  const isDir = (p) => { try { return statSync(join(root, p)).isDirectory(); } catch { return false; } };
  const subdirs = (p) => { try { return readdirSync(join(root, p)).filter((d) => d !== 'node_modules' && !d.startsWith('.') && isDir(posix.join(p, d))).map((d) => posix.join(p, d)); } catch { return []; } };
  const dirs = new Set();
  const excluded = new Set();
  let partial = false;
  for (const raw of globs) {
    const neg = raw.startsWith('!');
    for (const g of braces(raw.replace(/^!/, '').replace(/^\.\//, '').replace(/\/+$/, ''))) {
      for (const d of globDirs(g.split('/').filter(Boolean), subdirs, () => { partial = true; })) (neg ? excluded : dirs).add(d);
    }
  }
  const out = [];
  for (const dir of [...dirs].filter((d) => !excluded.has(d)).sort()) {
    const text = read(posix.join(dir, 'package.json'));
    if (!text) continue;
    try {
      const p = JSON.parse(text);
      const deps = Object.keys({ ...p.dependencies, ...p.devDependencies, ...p.peerDependencies, ...p.optionalDependencies });
      const test = typeof p.scripts?.test === 'string' && p.scripts.test.trim() ? p.scripts.test.trim() : null;
      const scripts = Object.fromEntries(Object.entries(p.scripts ?? {}).filter(([, v]) => typeof v === 'string'));
      out.push({ dir, name: p.name ?? null, deps, test, scripts });
    } catch { /* an unreadable manifest is no package */ }
  }
  // A glob it could not read may name packages the list lacks, or exclude ones it holds.
  if (partial) out.partial = true;
  return out;
}

// -> [{ dir, name, by: [dependant dirs] }]: the workspace packages another workspace package depends on.
export function sharedPackages(pkgs) {
  return pkgs.filter((p) => p.name).map((p) => ({ dir: p.dir, name: p.name, by: pkgs.filter((q) => q !== p && q.deps.includes(p.name)).map((q) => q.dir) }))
    .filter((p) => p.by.length);
}

const under = (path, dir) => dir === '.' || path === dir || path.startsWith(`${dir}/`);
// Every path the changes touch, a deleted or renamed-away one included.
export const touchedPaths = (changes) => [...new Set(changes.flatMap((c) => (c.from ? [c.path, c.from] : [c.path])))];

// The decision. `changes` from parseNameStatus; `shared` from sharedPackages; `related` is whether
// §4 Related tests is set to something other than none.
// -> { scope: 'full' | 'related' | 'none', reason, files, touched: touchedPaths() }
export function decide(changes, { shared = [], related = true } = {}) {
  const files = [...new Set(changes.map((c) => c.path))];
  const touched = touchedPaths(changes);
  if (!changes.length) return { scope: 'none', reason: 'nothing changed against the base', files, touched };
  const full = (reason) => ({ scope: 'full', reason, files, touched });
  if (!related) return full('§4 Related tests is none or unset');
  const lock = changes.find((c) => isLockfile(c.path) || (c.from && isLockfile(c.from)));
  if (lock) return full(`${lock.path} is a lockfile`);
  const gone = changes.find((c) => c.status === 'D' || c.status === 'R');
  if (gone) return full(gone.status === 'D' ? `${gone.path} was deleted` : `${gone.from} was renamed to ${gone.path}`);
  const cfg = changes.find((c) => isConfig(c.path));
  if (cfg) return full(cfg.path.includes('/') ? `${cfg.path} is test or build config` : `${cfg.path} is root config`);
  for (const c of changes) {
    const s = shared.find((p) => under(c.path, p.dir));
    if (s) return full(`${c.path} is in ${s.dir} (${s.name}), a shared package ${s.by.join(', ')} depend${s.by.length === 1 ? 's' : ''} on`);
  }
  return { scope: 'related', reason: `${files.length} changed file(s): no lockfile, config, shared package, deletion or rename`, files, touched };
}

// Vitest and Jest take the changed files as arguments (`vitest related`, `jest --findRelatedTests`);
// any other related-tests command (a pytest affected-set command, say) chooses its own set and runs
// as written, once a changed file sits under its directory.
export const takesFiles = (cmd) => /(^|[\s/])(vitest|jest)(\s|$)/.test(cmd);

// A Related tests command that sizes its own runs says how far the change reaches when run with --plan
// (desk-skills' tests/related.sh): the lines reach=, total=, reason= and local=, the last naming the suites
// to run here. plansItself() is whether a script the command names mentions the flag (`read(path)` gives a
// file's text or null), so a command that does not know it is never run with it.
export const plansItself = (cmd, read) => cmd.split(/\s+/).some((w) => /\.(sh|mjs|js|py)$/.test(w) && /(^|[\s"'])--plan\b/m.test(read(w) ?? ''));
// -> { reach, total, reason, local: [suites] } | null when the output is not a plan
export function parsePlan(text) {
  const v = Object.fromEntries([...String(text ?? '').matchAll(/^(reach|total|reason|local)=(.*)$/gm)].map((m) => [m[1], m[2].trim()]));
  if (!/^\d+$/.test(v.reach ?? '') || !/^[1-9]\d*$/.test(v.total ?? '')) return null;
  return { reach: Number(v.reach), total: Number(v.total), reason: v.reason ?? '', local: (v.local ?? '').split(/\s+/).filter(Boolean) };
}
// The decision once the plan is read: scope full-ci, leaving the suites to CI, where the change reaches
// more than half of them; otherwise the decision as it was.
export function leaveToCi(decision, plan) {
  if (!plan || decision.scope === 'none' || plan.reach * 2 <= plan.total) return decision;
  const here = plan.local.length ? `the suites whose covers: line names a changed file, and any the branch changed, run here` : `no suite's covers: line names a changed file, so none runs here`;
  return { ...decision, scope: 'full-ci', reason: `the change reaches ${plan.reach} of ${plan.total} suites (${plan.reason}), left to CI; ${here}`, local: plan.local };
}

// What to run. `relatedItems` and `fullItems` are { dir, cmd } from §4 Related tests and §4 Unit
// tests. With scope related, each changed file goes to the directory, among every item's, that
// holds it most closely, and to every item there: each Related tests item runs with the file, and
// the Unit tests items there run in full when the directory has fewer Related tests items than
// Unit tests items, since which suite lacks a related form cannot be told. A suite left out of
// §4 Related tests is never skipped. With scope full-ci, the Unit tests items run the decision's `local`
// suites, named as their arguments, or nothing where there are none. An item whose filter leaves a
// workspace out (row-filter.mjs withReach) holds no file in it, and with scope full runs only where a
// touched path is one it reaches.
// -> [{ dir, cmd, files: [paths relative to dir] }]
const depth = (dir) => (dir === '.' ? 0 : dir.split('/').length);
export const holds = (item, path) => under(path, item.dir) && (item.covers?.(path) ?? true);
export const wanted = (item, touched) => !item.reaches || touched.some(item.reaches);
// The package holding `path` most closely, or null.
export const holderOf = (pkgs, path) => pkgs.filter((p) => under(path, p.dir)).reduce((a, p) => (a && depth(a.dir) >= depth(p.dir) ? a : p), null);
// The directory, among the items', that holds `path` most closely, and `path` relative to it.
// -> { dir, rel } | null when no item holds it
export function nearestDir(items, path) {
  const holders = items.filter((i) => holds(i, path));
  if (!holders.length) return null;
  const dir = holders.reduce((a, i) => (depth(i.dir) > depth(a) ? i.dir : a), holders[0].dir);
  return { dir, rel: dir === '.' ? path : path.slice(dir.length + 1) };
}
export function runs(decision, { relatedItems = [], fullItems = [] } = {}) {
  if (decision.scope === 'none') return [];
  if (decision.scope === 'full') return fullItems.filter((i) => wanted(i, decision.touched)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: [] }));
  if (decision.scope === 'full-ci') return decision.local.length ? fullItems.map((i) => ({ dir: i.dir, cmd: i.cmd, files: decision.local })) : [];
  const related = new Map();
  const full = new Set();
  for (const f of decision.files) {
    const near = nearestDir([...relatedItems, ...fullItems], f);
    if (!near) continue;
    const { dir } = near;
    const rel = relatedItems.filter((i) => i.dir === dir && holds(i, f));
    const unit = fullItems.filter((i) => i.dir === dir && holds(i, f));
    for (const i of rel) {
      if (!related.has(i)) related.set(i, []);
      related.get(i).push(near.rel);
    }
    if (unit.length > rel.length) for (const i of unit) full.add(i);
  }
  return [
    ...relatedItems.filter((i) => related.has(i)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: takesFiles(i.cmd) ? related.get(i) : [] })),
    ...fullItems.filter((i) => full.has(i)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: [] })),
  ];
}

// The workspace packages (from workspacePackages) holding a changed file, one moved away included, that
// no suite runs() picks holds: with scope related, no §4 Related or Unit tests item; with scope full, no
// Unit tests item. Each file counts toward the deepest package holding it. -> [{ dir, name, test }]
export function uncoveredWorkspaces(decision, pkgs, { relatedItems = [], fullItems = [] } = {}) {
  if (decision.scope === 'none') return [];
  const items = decision.scope === 'full' ? fullItems : [...relatedItems, ...fullItems];
  const hit = new Set();
  for (const f of decision.touched) {
    const holder = holderOf(pkgs, f);
    if (holder && !nearestDir(items, f)) hit.add(holder);
  }
  return pkgs.filter((p) => hit.has(p)).map((p) => ({ dir: p.dir, name: p.name, test: p.test }));
}

// An UNKNOWN line per item that `ran` (runs()'s, or lintRuns' `runs`) whose filter withReach could not
// read, naming the touched workspaces no other item holds more closely. -> [lines]
export function unknownCoverage(ran, items, touched) {
  return items.filter((i) => i.unread && ran.some((r) => r.dir === i.dir && r.cmd === i.cmd)).flatMap((i) => {
    const dirs = new Set(touched.filter((p) => nearestDir(items, p).dir === i.dir).map(i.workspaceOf).filter(Boolean));
    return dirs.size ? [`UNKNOWN\t${i.cmd}\tits filter could not be read (${i.unread}), so whether it covers ${[...dirs].join(', ')} is unknown: the PR's Testing says so, and never says it covered them`] : [];
  });
}

// The package manager that runs a workspace's test script: §4 Package manager's first word where it
// is set, else the one the root lockfile belongs to, else npm.
const PM_LOCKS = [['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['package-lock.json', 'npm']];
// The root lockfile and the package manager it belongs to, first match in PM_LOCKS: { name, lock } | null.
export function lockfileManager(root) {
  for (const [lock, name] of PM_LOCKS) { try { statSync(join(root, lock)); return { name, lock }; } catch { /* not this one */ } }
  return null;
}
export function packageManager(root, configured) {
  const word = /^[A-Za-z0-9][A-Za-z0-9._+-]*/.exec(String(configured ?? '').trim())?.[0];
  if (word && !/^(none|todo)$/i.test(word)) return word;
  return lockfileManager(root)?.name ?? 'npm';
}
// What runs a workspace package's own test script, in its directory. A Vitest or Jest script gets the
// worker cap (`cap`, config §3b) here, since the command alone does not show the runner.
export function workspaceTestCmd(pm, script = '', cap = null) {
  const cmd = `${pm} run test`;
  const n = /^\s*([1-9][0-9]*)\b/.exec(String(cap ?? ''))?.[1];
  if (!n || !takesFiles(String(script))) return cmd;
  return `${cmd}${pm === 'npm' ? ' --' : ''} --maxWorkers=${n}`;
}
