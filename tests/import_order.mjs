#!/usr/bin/env node
// The import shape the static stage (tests/static_checks.mjs, its `imports` check) holds a module to,
// and test_lint.sh shows can fail: each named import with two or more names lists one
// name per line with a trailing comma, the names in code-point order (of the name before any `as`),
// and the import statements in code-point order of their module path as written. A side-effect import
// (`import './x.mjs'`) is never moved: the statements on each side of it are ordered separately.
//
//   node tests/import_order.mjs <file>...         print `<file>:<line>: <problem>` for each, exit 1 on any
//   node tests/import_order.mjs --fix <file>...   rewrite each file into that shape, exit 1 on one it cannot
//   node tests/import_order.mjs --fix             the same for every .mjs git tracks under desk/, skills/
//                                                 and tests/ (§4 Format, which the merge driver runs on a
//                                                 merged base, passes no files), skipping and naming on
//                                                 stderr each one it cannot rewrite, exit 0
//
// The import block runs from the first top-level `import` to the end of the last. A comment inside it
// travels with the import below it; anything else inside it but blank lines is a file --fix refuses.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cmp = (a, b) => {
  const x = [...a], y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0) - y[i].codePointAt(0);
    if (d) return d;
  }
  return x.length - y.length;
};
const nameKey = (n) => n.split(/\s+as\s+/)[0];

// The top-level import statements in `text`, each { start, end } (0-based line indexes, end inclusive),
// its module path, default and namespace parts, its named list (null for none), the line each named
// item sits on, any text after it on its last line, and whether it is a side-effect import.
function parseImports(text) {
  const lines = text.split('\n'), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^import(?=[\s{*'"])/.test(lines[i])) continue;
    const start = i;
    const whole = /^import\s*([\s\S]*?)\s*(?:\bfrom\s*)?(['"])([^'"]+)\2(\s*;?)(\s*\/\/.*)?$/;
    let src = lines[i];
    while (!whole.test(src) && i + 1 < lines.length && !/;\s*$/.test(src)) src += '\n' + lines[++i];
    const m = src.match(whole);
    if (!m) throw new Error(`line ${start + 1}: an import statement this check cannot read`);
    const head = m[1], st = { start, end: i, path: m[3], semi: m[4].includes(';'), tail: m[5] || '', sideEffect: head === '' };
    const brace = head.match(/^(?:([\w$]+)\s*,\s*)?\{([\s\S]*)\}$/);
    if (brace) {
      st.default = brace[1] || null;
      if (/\/\/|\/\*/.test(brace[2])) throw new Error(`line ${start + 1}: a comment inside an import's braces`);
      st.names = [];
      let line = start;
      for (const part of brace[2].split(',')) {
        const before = part.slice(0, part.length - part.trimStart().length);
        line += (before.match(/\n/g) || []).length;
        const name = part.trim().replace(/\s+/g, ' ');
        if (name) st.names.push({ name, line });
        line += (part.trimStart().match(/\n/g) || []).length;
      }
      st.trailingComma = /,\s*$/.test(brace[2]);
    } else st.names = null, st.head = head;
    out.push(st);
  }
  return out;
}

// What is wrong with `text`'s imports, as [{ line (1-based), problem }].
function importProblems(text) {
  const out = [], sts = parseImports(text), lines = text.split('\n');
  for (const st of sts) {
    if (!st.names || st.names.length < 2) continue;
    const at = (n) => n + 1;
    const opener = /\{\s*$/.test(lines[st.start]);
    const closer = /^\}/.test(lines[st.end]) && st.end > st.start;
    const byLine = new Map();
    for (const n of st.names) byLine.set(n.line, (byLine.get(n.line) || 0) + 1);
    const crowded = [...byLine].find(([l, c]) => c > 1 || l === st.start || l === st.end);
    if (crowded || !opener || !closer) {
      const l = crowded ? crowded[0] : st.start;
      out.push({ line: at(l), problem: `${st.names.length} names not one per line in the import from '${st.path}'` });
    } else if (!st.trailingComma) out.push({ line: at(st.names.at(-1).line), problem: `no trailing comma after the last name in the import from '${st.path}'` });
    for (let k = 1; k < st.names.length; k++) {
      const a = st.names[k - 1], b = st.names[k];
      if (cmp(nameKey(a.name), nameKey(b.name)) > 0) {
        out.push({ line: at(b.line), problem: `names out of order in the import from '${st.path}': ${b.name} goes before ${a.name}` });
        break;
      }
    }
  }
  for (let k = 1; k < sts.length; k++) {
    const a = sts[k - 1], b = sts[k];
    if (a.sideEffect || b.sideEffect) continue;
    if (cmp(a.path, b.path) > 0) out.push({ line: b.start + 1, problem: `import from '${b.path}' comes after '${a.path}', which it goes before` });
  }
  return out.sort((x, y) => x.line - y.line);
}

const render = (st) => {
  const end = `from '${st.path}'${st.semi ? ';' : ''}${st.tail}`;
  if (st.sideEffect) return `import '${st.path}'${st.semi ? ';' : ''}${st.tail}`;
  if (!st.names) return `import ${st.head} ${end}`;
  const names = [...st.names].map((n) => n.name).sort((a, b) => cmp(nameKey(a), nameKey(b)));
  const lead = `import ${st.default ? `${st.default}, ` : ''}`;
  if (names.length < 2) return `${lead}{ ${names.join('')} } ${end}`;
  return `${lead}{\n${names.map((n) => `  ${n},\n`).join('')}} ${end}`;
};

// `text` with its imports in the shape importProblems holds it to. Throws on a block holding code.
export function formatImports(text) {
  const sts = parseImports(text);
  if (!sts.length) return text;
  const lines = text.split('\n');
  const units = [];
  let prevEnd = sts[0].start - 1;
  for (const st of sts) {
    const between = lines.slice(prevEnd + 1, st.start);
    const stray = between.find((l) => l.trim() && !/^\s*\/\//.test(l));
    if (stray !== undefined) throw new Error(`line ${lines.indexOf(stray, prevEnd + 1) + 1}: code between imports: ${stray.trim()}`);
    units.push({ st, comments: between.filter((l) => l.trim()) });
    prevEnd = st.end;
  }
  const runs = [[]];
  for (const u of units) {
    if (u.st.sideEffect) runs.push([u], []);
    else runs.at(-1).push(u);
  }
  const body = runs.flatMap((run) => [...run].sort((a, b) => cmp(a.st.path, b.st.path)))
    .flatMap((u) => [...u.comments, render(u.st)]);
  return [...lines.slice(0, sts[0].start), ...body.join('\n').split('\n'), ...lines.slice(prevEnd + 1)].join('\n');
}

// The `<file>:<line>: <problem>` lines for each file, a file that cannot be read or parsed included.
export function fileProblems(files, read = (f) => readFileSync(f, 'utf8')) {
  return files.flatMap((f) => {
    try { return importProblems(read(f)).map((p) => `${f}:${p.line}: ${p.problem}`); } catch (e) { return [`${f}: ${e.message}`]; }
  });
}

// The directories `--fix` with no files reaches: every .mjs git tracks under them.
export const FIX_DIRS = ['desk', 'skills', 'tests'];

// The tracked .mjs files under FIX_DIRS in the git checkout holding `cwd`, as absolute paths, each once
// (a conflicted file has a line per stage) and only those still on disk. Throws outside a checkout.
export function trackedFiles(cwd = process.cwd()) {
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a[0]} failed: ${(r.stderr || '').trim() || `exit ${r.status}`}`);
    return r.stdout;
  };
  const top = git('rev-parse', '--show-toplevel').trim();
  const listed = git('-C', top, 'ls-files', '-z', '--', ...FIX_DIRS.map((d) => `${d}/*.mjs`)).split('\0').filter(Boolean);
  return [...new Set(listed)].map((f) => join(top, f)).filter((f) => existsSync(f));
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const args = process.argv.slice(2), fix = args[0] === '--fix';
  let failed = false;
  if (fix) {
    // With no files named, a module --fix cannot rewrite (code between its imports) is skipped and named
    // on stderr: a dozen test suites keep `let fails = 0;` among theirs, and §4 Format must not fail every
    // merge on them. A file named on the command line still fails.
    let files = args.slice(1);
    const all = !files.length;
    if (all) {
      try { files = trackedFiles(); } catch (e) { console.log(e.message); process.exit(1); }
    }
    for (const f of files) {
      try {
        const text = readFileSync(f, 'utf8');
        const next = formatImports(text);
        if (next !== text) writeFileSync(f, next);
      } catch (e) {
        if (all) console.error(`skipped ${f}: ${e.message}`);
        else { failed = true; console.log(`${f}: ${e.message}`); }
      }
    }
  } else for (const l of fileProblems(args)) { failed = true; console.log(l); }
  process.exit(failed ? 1 : 0);
}
