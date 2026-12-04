// The review bar's Dead on arrival class, decided by script: the static stage's `dead` check
// (tests/static_checks.mjs). A module under desk/bin, desk/templates or a skill's bin/ is dead when no
// file imports it and no file outside the suites names its path (a script, workflow, skill or
// reference running it as a command). An export of a live module is dead when nothing outside the
// suites uses it: not its own module, and not a file that imports the module or names its path. A
// module re-exporting another with `export *` passes its importers through.
//
// The cases on main when the check landed are in tests/fixtures/dead_baseline.json, which only
// shrinks: the static stage fails an entry that matches no case, and this guard fails a pull request
// whose baseline holds an entry its base does not. A base with no baseline file passes: the pull
// request adding it has nothing to grow from.
//
//   node tests/dead_code.mjs --base <ref>    the baseline at <ref> against the working tree's
//
// Exit 1 on growth, 2 on a usage error or a <ref> that is no commit, 0 otherwise.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { relativeImports, uncommented } from '../desk/bin/import-closure.mjs';
import { baseArg, fileAtRef, grown } from './prose_baseline_guard.mjs';

export const BASELINE_PATH = 'tests/fixtures/dead_baseline.json';
const SUBJECT = /^(desk\/(bin|templates)|skills\/[^/]+\/bin)\/.+\.[cm]?js$/;
// The suites, their scope lists (tests/*.covers) and their shared shell harness (tests/lib/). The
// stage scripts beside them (prose_check.mjs, scope_sections.mjs) run in CI, so they are consumers.
const isSuite = (p) => /^tests\/(test_|lib\/|[^/]+\.covers$)/.test(p);
// Hidden directories bar .github, dependencies, design notes and test data name nothing that runs.
const SKIP = /^(\.(?!github(\/|$))[^/]*|docs|tests\/fixtures)(\/|$)|(^|\/)node_modules(\/|$)/;

// Every file under root SKIP leaves in, as repo paths.
export function treeFiles(root, dir = '') {
  const out = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const p = dir ? `${dir}/${e.name}` : e.name;
    if (SKIP.test(p)) continue;
    if (e.isDirectory()) out.push(...treeFiles(root, p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

const ID = /[A-Za-z_$][\w$]*/g;
const lineAt = (text, i) => text.slice(0, i).split('\n').length;

// A module's own exports, as { name, local, line }: declarations and `export { a as b }` lists, not
// re-exports from another module or a default.
export function exportsOf(code) {
  const out = [];
  for (const m of code.matchAll(/^export\s+(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s*([A-Za-z_$][\w$]*)/gm)) out.push({ name: m[1], local: m[1], line: lineAt(code, m.index) });
  for (const m of code.matchAll(/^export\s*\{([^}]*)\}(?!\s*from\b)/gm)) {
    for (const item of m[1].split(',').map((s) => s.trim()).filter(Boolean)) {
      const [local, name = local] = item.split(/\s+as\s+/);
      if (name !== 'default') out.push({ name, local, line: lineAt(code, m.index) });
    }
  }
  return out;
}

// The cases in the tree at root: [{ file, kind: 'module' } | { file, kind: 'export', value, line }].
export function deadCases(root) {
  const files = treeFiles(root);
  const raw = new Map(), text = new Map();
  for (const f of files) {
    const t = readFileSync(join(root, f), 'utf8');
    if (t.includes('\0')) continue;
    raw.set(f, t);
    text.set(f, /\.[cm]?js$/.test(f) ? uncommented(f, t) : t);
  }
  const subjects = [...text.keys()].filter((f) => SUBJECT.test(f)).sort();
  const base = (f) => f.slice(f.lastIndexOf('/') + 1);
  const dirOf = (f) => f.split('/').at(-2);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A path is named by its file name, unless the directory written before it is that of another
  // subject with the same file name (`pass/undraft.mjs` names desk/bin/pass/undraft.mjs alone).
  const namedBy = (s) => {
    const others = new Set(subjects.filter((g) => g !== s && base(g) === base(s)).map(dirOf));
    others.delete(dirOf(s));
    const re = new RegExp(`(?:^|[^\\w.-])(?:([\\w.-]+)/)?${esc(base(s))}(?![\\w-])`, 'g');
    return (t) => t.includes(base(s)) && [...t.matchAll(re)].some((m) => !others.has(m[1]));
  };
  const importers = new Map(subjects.map((s) => [s, new Set()]));
  const reexporters = new Map(subjects.map((s) => [s, new Set()]));
  for (const [f, t] of text) {
    for (const p of relativeImports(f, t)) importers.get(p)?.add(f);
    if (/\.[cm]?js$/.test(f)) for (const m of t.matchAll(/^export\s*\*\s*from\s*(['"])(\.\.?\/[^'"]+)\1/gm)) reexporters.get(relativeImports(f, `export * from '${m[2]}'`)[0])?.add(f);
  }
  const ids = new Map();
  const idsOf = (f) => { if (!ids.has(f)) ids.set(f, new Set(text.get(f).match(ID))); return ids.get(f); };
  const out = [];
  for (const s of subjects) {
    const names = namedBy(s);
    const namers = [...text.keys()].filter((f) => f !== s && !isSuite(f) && names(text.get(f)));
    if (!importers.get(s).size && !namers.length) { out.push({ file: s, kind: 'module' }); continue; }
    // The files outside the suites that load it: its importers, its namers, and theirs through `export *`.
    const users = new Set(namers);
    const todo = [s], seen = new Set();
    while (todo.length) {
      const m = todo.pop();
      if (seen.has(m)) continue;
      seen.add(m);
      for (const f of importers.get(m) ?? []) if (!isSuite(f)) users.add(f);
      todo.push(...(reexporters.get(m) ?? []));
    }
    users.delete(s);
    const own = text.get(s).replace(/^export\s*\{[^}]*\}(?!\s*from\b)[^\n]*/gm, '');
    for (const e of exportsOf(raw.get(s))) {
      // A name read as a property (`x.name`, not `...name`) is not this one.
      const uses = own.match(new RegExp(`(?<![\\w$])(?<![^.]\\.)${esc(e.local)}(?![\\w$])`, 'g'))?.length ?? 0;
      if (uses < 2 && ![...users].some((f) => idsOf(f).has(e.name))) out.push({ file: s, kind: 'export', value: e.name, line: e.line });
    }
  }
  return out;
}

const key = (e) => JSON.stringify([e.kind, e.file, e.value ?? null]);
export const readBaseline = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []);

// The check's problems: each case the baseline does not hold, and each entry that matches no case.
export function deadProblems(cases, baseline) {
  const held = new Set(baseline.map(key)), found = new Set(cases.map(key));
  return [
    ...cases.filter((c) => !held.has(key(c))).map((c) => (c.kind === 'module'
      ? `${c.file}: no file imports this module, and nothing outside the suites runs it by its path`
      : `${c.file}:${c.line}: export ${c.value} is used by nothing outside the suites, its own module included`)),
    ...baseline.filter((e) => !found.has(key(e))).map((e) => `${BASELINE_PATH}: ${e.kind} ${e.file}${e.value ? ` ${e.value}` : ''} matches no case: delete this entry`),
  ];
}

export const deadCheck = (root, { baseline } = {}) => deadProblems(deadCases(root), baseline ?? readBaseline(join(root, BASELINE_PATH)));

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const ref = baseArg(process.argv.slice(2), 'dead_code.mjs');
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { stdio: 'ignore' });
  } catch {
    console.error(`dead_code.mjs: no commit ${ref} to compare the baseline with`);
    process.exit(2);
  }
  const atBase = fileAtRef(ref, BASELINE_PATH);
  // The pull request that adds the baseline has none at its base: nothing to compare.
  if (!atBase) {
    console.log(`no dead-code baseline at ${ref}: ${BASELINE_PATH} is new, so there is nothing for it to grow from`);
    process.exit(0);
  }
  const base = JSON.parse(atBase);
  const head = readBaseline(BASELINE_PATH);
  const added = grown(base, head, key);
  for (const e of added) console.log(`${BASELINE_PATH} gains an entry: ${e.kind} ${e.file}${e.value ? ` ${e.value}` : ''}`);
  console.log(added.length
    ? `The dead-code baseline only shrinks: delete the module or export, or give it a consumer, rather than adding it to ${BASELINE_PATH}.`
    : `the dead-code baseline does not grow (${base.length} entries at the base, ${head.length} now)`);
  process.exit(added.length ? 1 : 0);
}
