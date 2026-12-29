// Which workspace packages a §4 row run at the repo root leaves out: the --filter/-F of a turbo, bun or
// pnpm command, its own or the one in the package.json script it runs. withReach() puts the answer on
// the item, where test-scope.mjs and lint-scope.mjs read it.
//
// Read: a package name or name glob (`web`, `@x/*`), a directory or directory glob (`./apps/*`, and
// `{./apps/*}` but for bun), and `!` before either. Not read, so the row's coverage is unknown: `...`,
// `[ref]`, any other form, a filter matching no package, and one whose meaning differs by version.
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { COMPOUND, PMS, globRe, past, words } from './run-bounds.mjs';
import { holderOf, segment } from './test-scope.mjs';

// A command naming one of the tools and a filter, in a form rowFilters does not follow.
const MENTIONS = /\b(?:turbo|bunx?|pnpm)\b.*\s['"]?(?:--filter|-F)/;
const TAKES_VALUE = /^(?:--filter(?:-prod)?|-F|-C|--dir|--cwd)$/;
const PM_WORDS = new Set(['run', 'recursive', 'exec', 'x', 'dlx']);
const unquote = (w) => w.replace(/^((?:--filter|-F)=)?(['"])(.*)\2$/, '$1$3');

// The filters among a tool's own flags. -> { tool, filters } | { unread } | null for none
function filtersIn(tool, ws) {
  const own = ws.includes('--') ? ws.slice(0, ws.indexOf('--')) : ws;
  const filters = [];
  for (let i = 0; i < own.length; i++) {
    const m = /^(?:--filter|-F)(?:=(.*))?$/.exec(own[i]);
    if (m) filters.push(m[1] ?? own[++i] ?? '');
    else if (/^(?:--filter|-F)/.test(own[i])) return { unread: own[i] };
  }
  return filters.length ? { tool, filters } : null;
}

// The filters `cmd` runs under, following the root package.json `scripts` it names.
// -> { tool, filters } | { unread: what could not be read } | null where it has none
export function rowFilters(cmd, scripts = {}, depth = 0) {
  const lost = () => (MENTIONS.test(cmd) ? { unread: cmd } : null);
  if (COMPOUND.test(cmd)) return lost();
  const w = past(words(cmd).map(unquote));
  const pm = basename(w[0] ?? '');
  if (pm === 'turbo') return filtersIn('turbo', w.slice(1));
  if (!PMS.has(pm)) return lost();
  let i = 1;
  while (i < w.length && (w[i].startsWith('-') || PM_WORDS.has(w[i]))) i += TAKES_VALUE.test(w[i]) ? 2 : 1;
  const flags = w.slice(1, i);
  const own = pm === 'pnpm' || pm === 'bun' ? filtersIn(pm, flags) : null;
  if (own) return own;
  const [name, ...rest] = w.slice(i);
  if (name === 'turbo') return filtersIn('turbo', rest);
  // `bun test` is bun's own test runner, not the script.
  if (typeof scripts[name] !== 'string' || depth > 2 || (pm === 'bun' && name === 'test' && !flags.includes('run'))) return null;
  // npm hands a script only the words after its `--`.
  const extra = pm !== 'npm' ? rest : rest.includes('--') ? rest.slice(rest.indexOf('--') + 1) : [];
  return rowFilters([scripts[name], ...extra].join(' '), scripts, depth + 1);
}

// Whether a glob's segments match a path's, `**` standing for any number of them.
const matches = (res, parts) => {
  if (!res.length) return !parts.length;
  if (res[0] === '**') return matches(res.slice(1), parts) || (parts.length > 0 && matches(res, parts.slice(1)));
  return parts.length > 0 && res[0].test(parts[0]) && matches(res.slice(1), parts.slice(1));
};
// A `/`-separated glob as a test, `*` staying within a segment, or null for a form segment() cannot read.
const pathGlob = (g) => {
  const res = g.split('/').map((s) => (s === '**' ? s : segment(s)));
  return res.includes(null) ? null : (path) => matches(res, path.split('/'));
};

// The packages one filter (less any `!`) names, or null where it cannot be read or names none. The root
// package counts as one, so a filter naming only it leaves every workspace out.
function named(x, tool, pkgs, rootName) {
  if (x.includes('...')) return null;
  const all = [{ dir: '.', name: rootName }, ...pkgs];
  const hit = (test) => { const ps = all.filter(test); return ps.length ? ps : null; };
  const dir = /^\.(?:\/(.*))?$/.exec(tool === 'bun' ? x : x.replace(/^\{(.*)\}$/, '$1'));
  if (dir) {
    const g = (dir[1] ?? '').replace(/\/+$/, '');
    if (!g) return all.slice(0, 1); // cut-ok: a list
    const test = /[{}]/.test(g) ? null : pathGlob(g);
    return test && hit((p) => p.dir !== '.' && test(p.dir));
  }
  if (!/^[@\w*][\w@*/.-]*$/.test(x)) return null;
  const found = hit((p) => p.name && globRe(x).test(p.name));
  // bun's `*` stays within a name's segment, or did not in earlier versions.
  if (tool === 'bun' && found?.some((p) => !pathGlob(x)(p.name))) return null;
  if (found || tool !== 'pnpm' || /[@/]/.test(x)) return found;
  // pnpm takes a name without its scope where one package alone has it.
  const scoped = hit((p) => p.name && globRe(`@*/${x}`).test(p.name));
  return scoped?.length === 1 ? scoped : null;
}

// The directories of the packages rowFilters' filters leave in: what the plain ones name (every package
// with none), less what the `!` ones do. -> { kept: Set } | { unread: filter }
export function selected({ tool, filters }, pkgs, rootName = null) {
  // pnpm 12.7 applies filters in order, so one after a `!` can put back what earlier versions leave out.
  if (tool === 'pnpm' && filters.some((x, i) => i && !x.startsWith('!') && filters[i - 1].startsWith('!'))) return { unread: filters.join(' ') };
  const kept = new Set(filters.every((x) => x.startsWith('!')) ? pkgs.map((p) => p.dir) : []);
  const drop = [];
  for (const x of filters) {
    const neg = x.startsWith('!');
    const hits = named(neg ? x.slice(1) : x, tool, pkgs, rootName);
    if (!hits) return { unread: x };
    for (const p of hits) { if (neg) drop.push(p.dir); else kept.add(p.dir); }
  }
  for (const d of drop) kept.delete(d);
  return { kept };
}

// The packages that depend on one, through any number of others. -> Set of dirs
function dependants(pkgs, dir) {
  const out = new Set();
  const next = [dir];
  while (next.length) {
    const { name } = pkgs.find((p) => p.dir === next[0]);
    next.shift();
    for (const q of name ? pkgs.filter((p) => p.deps.includes(name) && !out.has(p.dir)) : []) { out.add(q.dir); next.push(q.dir); }
  }
  return out;
}

// The row items ({ dir, cmd }) of the repo at `root`, whose workspacePackages are `pkgs`. A root item
// whose filter leaves a workspace out gains covers(path), false for a file in one, and reaches(path),
// also true for a file there that a package the item does cover depends on. A root item with a filter
// that cannot be read gains `unread`, the filter, and workspaceOf(path). Any other item is as it was.
export function withReach(items, pkgs, root) {
  let manifest = {};
  try { manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) ?? {}; } catch { /* no root package */ }
  return items.map((item) => {
    const f = item.dir === '.' ? rowFilters(item.cmd, manifest.scripts ?? {}) : null;
    if (!f) return item;
    const { kept, unread } = f.filters ? selected(f, pkgs, manifest.name) : f;
    const workspaceOf = (path) => holderOf(pkgs, path)?.dir ?? null;
    if (!kept) return { ...item, unread, workspaceOf };
    const covers = (path) => { const d = workspaceOf(path); return d === null || kept.has(d); };
    return { ...item, covers, reaches: (path) => covers(path) || [...dependants(pkgs, workspaceOf(path))].some((d) => kept.has(d)) };
  });
}
