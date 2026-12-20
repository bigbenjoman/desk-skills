// Whether JEST_WORKER_CAP, the test cap's fallback (run-bounds.mjs bound's `env`), reaches the Jest a
// command starts. Pure but for reading the repo, so desk-env (drift's NOCAP line) and locked-run.mjs
// (with-lock.sh's note) share it. Nothing about any one repo is assumed: what is read comes from the
// repo's turbo.json files, its workspace packages and their Jest configs.
//
// Two things stop it:
//   - turbo. turbo 2 (a turbo.json with `tasks`) runs tasks in strict env mode unless `envMode` or the
//     run's --env-mode says loose, and then passes a task only the variables its `env`/`passThroughEnv`
//     or the global `globalEnv`/`globalPassThroughEnv` name (`*` a wildcard, `!` excluding). A package's
//     own turbo.json task replaces the root's lists, unless it holds "$TURBO_EXTENDS$". turbo 1's
//     `pipeline` schema runs loose by default, so it stops nothing here.
//   - the Jest config. Jest reads no JEST_WORKER_CAP itself: a config must, or a module it imports or
//     names as its `preset`, relative or a package (a workspace package or one in node_modules).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { workspacePackages } from './test-scope.mjs';
import { MENTIONS_JEST, analyse, classify, filtered, globRe, turboArgs, unwrap, words } from './run-bounds.mjs';

const VAR = 'JEST_WORKER_CAP';
export const CONFIG_READ = `maxWorkers: process.env.${VAR} ?? '50%'`;
const JEST_CONFIGS = ['jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'jest.config.cjs', 'jest.config.mts', 'jest.config.cts', 'jest.config.json'];
const OPERATOR = /^(?:&&|\|\||[;|&])$|[;&|<>`$()]/;

const readJson = (f) => { try { return JSON.parse(readFileSync(f, 'utf8').replace(/^\s*\/\/.*$/gm, '')); } catch { return null; } };

// The nearest directory at or above `dir` holding turbo.json, or null.
function turboRoot(dir) {
  for (let d = resolve(dir); ; d = dirname(d)) {
    if (existsSync(join(d, 'turbo.json'))) return d;
    if (dirname(d) === d) return null;
  }
}

// Whether turbo's env list `list` lets `name` through: its wildcards match, and no `!` entry drops it.
export function envListed(list, name = VAR) {
  if (!Array.isArray(list)) return false;
  const hit = (xs) => xs.some((g) => typeof g === 'string' && globRe(g).test(name));
  return hit(list.filter((g) => !String(g).startsWith('!'))) && !hit(list.filter((g) => String(g).startsWith('!')).map((g) => g.slice(1)));
}

// Why turbo drops the variable for `task` in each package `pkgs` names, from the turbo.json at `root`:
// -> [{ file, why, add }], none where it reaches them all.
function turboDrops(root, task, pkgs, flags = []) {
  const top = readJson(join(root, 'turbo.json'));
  if (!top?.tasks) return [];
  const mode = flags.map((f, i) => (/^--env-mode=/.test(f) ? f.slice(11) : f === '--env-mode' ? flags[i + 1] : null)).filter(Boolean).pop() ?? top.envMode ?? 'strict';
  if (mode !== 'strict') return [];
  if (envListed(top.globalEnv) || envListed(top.globalPassThroughEnv)) return [];
  const listed = (t) => envListed(t?.env) || envListed(t?.passThroughEnv);
  const out = [];
  for (const p of pkgs.length ? pkgs : [{ dir: '.', name: null }]) {
    const key = p.name && top.tasks[`${p.name}#${task}`] ? `${p.name}#${task}` : task;
    const own = p.dir === '.' ? null : readJson(join(root, p.dir, 'turbo.json'))?.tasks?.[task];
    const keeps = (k) => !own?.[k] || own[k].includes('$TURBO_EXTENDS$');
    const ok = (keeps('env') && envListed(top.tasks[key]?.env)) || (keeps('passThroughEnv') && envListed(top.tasks[key]?.passThroughEnv)) || listed(own);
    if (ok) continue;
    const file = own ? posix.join(p.dir, 'turbo.json') : 'turbo.json';
    if (out.some((x) => x.file === file)) continue;
    const at = own ? `tasks.${task}` : `tasks["${key}"]`;
    out.push({ file, why: `turbo runs the ${task} task in strict env mode and ${file} passes it no ${VAR}`, add: `"${VAR}" to ${at}.passThroughEnv` });
  }
  return out;
}

// The Jest config a package directory's script uses: its --config, else Jest's default names, else
// package.json's `jest` key. -> a path relative to `root`, or null where it has none.
function jestConfigOf(root, dir, body) {
  const ws = words(body);
  const i = ws.findIndex((w) => w === '--config' || w === '-c' || w.startsWith('--config='));
  if (i >= 0) {
    const v = ws[i].startsWith('--config=') ? ws[i].slice(9) : ws[i + 1];
    if (v && !v.startsWith('{')) return posix.join(dir, v.replace(/^['"]|['"]$/g, ''));
  }
  const name = JEST_CONFIGS.find((f) => existsSync(join(root, dir, f)));
  if (name) return posix.join(dir, name);
  return readJson(join(root, dir, 'package.json'))?.jest ? posix.join(dir, 'package.json') : null;
}

const EXTS = ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json'];
const isFile = (f) => { try { return statSync(f).isFile(); } catch { return false; } };

// The files a module path stands for, as Node or Jest would find them: the file, it with an extension,
// or, for a directory, its package.json `main` (or, as a preset, its jest-preset) or its index.
function moduleFiles(base, preset) {
  const out = [base, ...EXTS.map((x) => base + x)].filter(isFile);
  if (out.length) return out.slice(0, 1); // cut-ok: a list
  const main = readJson(join(base, 'package.json'))?.main;
  const names = [...(preset ? EXTS.map((x) => `jest-preset${x}`) : []), ...(typeof main === 'string' ? [main, ...EXTS.map((x) => main + x)] : []), ...EXTS.map((x) => `index${x}`)];
  const hit = names.map((n) => join(base, n)).find(isFile);
  return hit ? [hit] : [];
}

// The files a specifier `spec` in `file` names: relative to it, else a package in a node_modules at or
// above it, else a workspace package by name (`names`: name -> absolute dir).
function resolveSpec(file, spec, names, preset) {
  if (/^(?:node:|[a-z]+:)/.test(spec)) return [];
  if (/^\.{1,2}(?:\/|$)/.test(spec)) return moduleFiles(resolve(dirname(file), spec), preset);
  for (let d = dirname(file); ; d = dirname(d)) {
    const hit = moduleFiles(join(d, 'node_modules', spec), preset);
    if (hit.length) return hit;
    if (dirname(d) === d) break;
  }
  const parts = spec.split('/');
  const n = spec.startsWith('@') ? 2 : 1;
  const dir = names.get(parts.slice(0, n).join('/'));
  return dir ? moduleFiles(join(dir, ...parts.slice(n)), preset) : [];
}

// Whether a config file, or a module it imports, requires or names as its `preset` (three levels deep),
// reads the variable or sets a literal maxWorkers of a whole number at or under `cap`. A file's own
// literal maxWorkers decides, so one overriding its base's is judged by its own value, unless a spread
// follows it, which lets the base decide.
function reads(file, names, cap, depth = 0, seen = new Set()) {
  if (seen.has(file) || depth > 3) return false;
  seen.add(file);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return false; }
  if (text.includes(VAR)) return true;
  const set = /["']?\bmaxWorkers["']?\s*:\s*(\d+|'[^'\n]*'|"[^"\n]*")\s*(?=[,}\n]|$)/m.exec(text);
  if (set && !text.slice(set.index + set[0].length).includes('...')) {
    const n = set[1].replace(/^['"]|['"]$/g, '');
    return cap != null && /^\d+$/.test(n) && Number(n) >= 1 && Number(n) <= cap;
  }
  const specs = [...text.matchAll(/(?:from\s+|require\(\s*|import\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm)].map((m) => [m[1], false]);
  specs.push(...[...text.matchAll(/["']?preset["']?\s*:\s*['"]([^'"]+)['"]/g)].map((m) => [m[1], true]));
  return specs.some(([spec, preset]) => resolveSpec(file, spec, names, preset).some((f) => reads(f, names, cap, depth + 1, seen)));
}

// Why the Jest config of each package [{ dir, body }] does not read the variable, nor cap Jest at or
// under `cap` itself: -> [{ file, why, add }].
function configDrops(root, pkgs, cap) {
  const out = [];
  let names;
  for (const { dir, body } of pkgs) {
    const cfg = jestConfigOf(root, dir, body);
    names ??= new Map(workspacePackages(root).filter((p) => p.name).map((p) => [p.name, join(root, p.dir)]));
    if (cfg && !cfg.endsWith('package.json') && reads(join(root, cfg), names, cap)) continue;
    const file = cfg && !cfg.endsWith('package.json') ? cfg : posix.join(dir, 'jest.config.js');
    const why = cfg ? `${cfg} does not read ${VAR}` : `${dir === '.' ? 'the root' : dir} has no Jest config to read ${VAR}`;
    if (!out.some((x) => x.file === file)) out.push({ file, why, add: CONFIG_READ });
  }
  return out;
}

// A package's script body as Jest's: one that names jest, or one this cannot follow with a Jest config
// beside it. A script that caps Jest itself needs no variable.
const startsJest = (root, dir, body) => {
  const c = classify(body);
  return c === 'jest' || (c === 'unknown' && (MENTIONS_JEST.test(body) || JEST_CONFIGS.some((f) => existsSync(join(root, dir, f)))));
};

// Why JEST_WORKER_CAP set for the command `ws`, run in `cwd`, would not reach Jest, each with the file
// and what to add to it: -> [{ file, why, add }], `file` relative to `root` (default `cwd`). None where
// it reaches every Jest this can find, or the command starts none it can name. A Jest config capped at
// or under `cap`, the test cap, needs no variable.
export function capReach(ws, { cwd = process.cwd(), root = cwd, cap = null } = {}) {
  const w = unwrap(ws);
  if (w) return capReach(w.inner, { cwd, root, cap });
  const a = analyse(ws, { cwd });
  const rel = (f) => posix.normalize(relative(root, f).split('\\').join('/') || '.');
  if (a?.tool === 'turbo') {
    const at = turboRoot(cwd) ?? cwd;
    const args = a.args.slice(0, (a.args.findIndex((w) => OPERATOR.test(w)) + 1 || a.args.length + 1) - 1);
    const { tasks, filters } = turboArgs(args);
    const pkgs = filtered(workspacePackages(at), filters);
    const out = [];
    for (const task of tasks) {
      const jest = pkgs.filter((p) => typeof p.scripts?.[task] === 'string' && startsJest(at, p.dir, p.scripts[task]));
      if (!jest.length) continue;
      out.push(...turboDrops(at, task, jest, args), ...configDrops(at, jest.map((p) => ({ dir: p.dir, body: p.scripts[task] })), cap));
    }
    const seen = new Set();
    return out.map((x) => ({ ...x, file: rel(join(at, x.file)) })).filter((x) => !seen.has(x.file) && seen.add(x.file));
  }
  let body = ws.join(' ');
  if (a?.via || !a) {
    const s = readJson(join(cwd, 'package.json'))?.scripts ?? {};
    const name = a?.via ?? (/^(?:bun|npm|pnpm|yarn)$/.test(basename(ws[0] ?? '')) ? (ws[1] === 'run' ? ws[2] : ws[1] === 'test' ? 'test' : null) : null);
    if (typeof s[name] === 'string') body = s[name];
  }
  if (a?.tool !== 'jest' && !startsJest(cwd, '.', body)) return [];
  return configDrops(cwd, [{ dir: '.', body }], cap).map((x) => ({ ...x, file: rel(join(cwd, x.file)) }));
}

// with-lock.sh's note, or drift's, for capReach's list: "<why>: add <add> to <file>; …".
export const reachText = (drops) => drops.map((d) => `${d.why}: add ${d.add} to ${d.file}`).join('; ');
