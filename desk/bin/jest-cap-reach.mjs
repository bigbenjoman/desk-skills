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
//   - the Jest config. Jest reads no JEST_WORKER_CAP itself: a config must (or one it imports).
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, posix, relative, resolve } from 'node:path';
import { workspacePackages } from './test-scope.mjs';
import { analyse, classify, filtered, turboArgs } from './run-bounds.mjs';

const VAR = 'JEST_WORKER_CAP';
export const CONFIG_READ = `maxWorkers: process.env.${VAR} ?? '50%'`;
const JEST_CONFIGS = ['jest.config.js', 'jest.config.ts', 'jest.config.mjs', 'jest.config.cjs', 'jest.config.mts', 'jest.config.cts', 'jest.config.json'];
const MENTIONS_JEST = /(?:^|[\s/])jest(?:\s|$)/;
const OPERATOR = /^(?:&&|\|\||[;|&])$|[;&|<>`$()]/;

const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);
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
  const re = (g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
  const hit = (xs) => xs.some((g) => typeof g === 'string' && re(g).test(name));
  return hit(list.filter((g) => !String(g).startsWith('!'))) && !hit(list.filter((g) => String(g).startsWith('!')).map((g) => g.slice(1)));
}

// Why turbo drops the variable for `task` in each package `pkgs` names, from the turbo.json at `root`:
// -> [{ file, why, add }], none where it reaches them all.
export function turboDrops(root, task, pkgs, flags = []) {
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

// Whether a config file, or a relative module it imports or requires (three levels deep), reads the variable.
function reads(file, depth = 0, seen = new Set()) {
  if (seen.has(file) || depth > 3) return false;
  seen.add(file);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return false; }
  if (text.includes(VAR)) return true;
  for (const m of text.matchAll(/(?:from\s+|require\(\s*|import\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g)) {
    const base = resolve(dirname(file), m[1]);
    const hit = [base, ...['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts', '.json'].map((x) => base + x)].find((f) => existsSync(f) && !f.endsWith('/'));
    if (hit && reads(hit, depth + 1, seen)) return true;
  }
  return false;
}

// Why the Jest config of each package [{ dir, body }] does not read the variable: -> [{ file, why, add }].
function configDrops(root, pkgs) {
  const out = [];
  for (const { dir, body } of pkgs) {
    const cfg = jestConfigOf(root, dir, body);
    if (cfg && !cfg.endsWith('package.json') && reads(join(root, cfg))) continue;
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
// it reaches every Jest this can find, or the command starts none it can name.
export function capReach(ws, { cwd = process.cwd(), root = cwd } = {}) {
  if (basename(ws[1] ?? '') === 'run-for.mjs' && ws[3] === '--') return capReach(ws.slice(4), { cwd, root });
  if (ws.length === 3 && ws[1] === '-c' && /^(?:ba|z|da)?sh$/.test(basename(ws[0]))) return capReach(words(ws[2]), { cwd, root });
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
      out.push(...turboDrops(at, task, jest, args), ...configDrops(at, jest.map((p) => ({ dir: p.dir, body: p.scripts[task] }))));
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
  return configDrops(cwd, [{ dir: '.', body }]).map((x) => ({ ...x, file: rel(join(cwd, x.file)) }));
}

// with-lock.sh's note, or drift's, for capReach's list: "<why>: add <add> to <file>; …".
export const reachText = (drops) => drops.map((d) => `${d.why}: add ${d.add} to ${d.file}`).join('; ');
