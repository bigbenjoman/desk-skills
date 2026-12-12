#!/usr/bin/env node
// The command line of the import shape tests/import_shape.mjs defines, which the static stage
// (tests/static_checks.mjs, its `imports` check) holds a module to:
//
//   node tests/import_order.mjs <file>...         print `<file>:<line>: <problem>` for each, exit 1 on any
//   node tests/import_order.mjs --fix <file>...   rewrite each file into that shape, exit 1 on one it cannot
//   node tests/import_order.mjs --fix             the same for every .mjs git tracks under desk/, skills/
//                                                 and tests/ (§4 Format, which the merge driver runs on a
//                                                 merged base, passes no files), skipping and naming on
//                                                 stderr each one it cannot rewrite, exit 0
//
// It lists the tracked files with git, so it starts a process: the static stage loads import_shape.mjs,
// never this file, and an in-process (L1) suite stays one.
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fileProblems,
  formatImports,
} from './import_shape.mjs';

// The directories `--fix` with no files reaches: every .mjs git tracks under them.
const FIX_DIRS = ['desk', 'skills', 'tests'];

// The tracked .mjs files under FIX_DIRS in the git checkout holding the working directory, as absolute
// paths, each once (a conflicted file has a line per stage) and only those still on disk. Throws outside
// a checkout.
function trackedFiles() {
  const git = (...a) => {
    const r = spawnSync('git', a, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`git ${a[0] === '-C' ? a[2] : a[0]} failed: ${(r.stderr || '').trim() || `exit ${r.status}`}`);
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
