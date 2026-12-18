#!/usr/bin/env node
// The command line of the import shape tests/import_shape.mjs defines, which the static stage
// (tests/static_checks.mjs, its `imports` check) holds a module to:
//
//   node tests/import_order.mjs <file>...         print `<file>:<line>: <problem>` for each, exit 1 on any
//   node tests/import_order.mjs --fix <file>...   rewrite each file into that shape, exit 1 on one it cannot
//   node tests/import_order.mjs --fix             the same for the modules the static stage checks
//                                                 (IMPORT_FILES) and nothing else (§4 Format, which the merge
//                                                 driver and a worker run on a merged base, passes no files),
//                                                 skipping and naming on stderr each one it cannot rewrite, exit 0
//
// With no files it reaches only IMPORT_FILES (DS-1682): main keeps hundreds of modules out of the shape
// the check does not hold them to, and a format run on a merged tree that rewrote them all would put a
// repo-wide reformat into a ticket's PR.
//
// It finds the checkout with git, so it starts a process: the static stage loads import_shape.mjs,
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
import { IMPORT_FILES } from './static_checks.mjs';

// The modules `--fix` with no files reaches: IMPORT_FILES in the git checkout holding the working
// directory, as absolute paths, only those on disk. Throws outside a checkout.
function checkedFiles() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git rev-parse failed: ${(r.stderr || '').trim() || `exit ${r.status}`}`);
  const top = r.stdout.trim();
  return IMPORT_FILES.map((f) => join(top, f)).filter((f) => existsSync(f));
}

const isMain = () => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
};
if (isMain()) {
  const args = process.argv.slice(2), fix = args[0] === '--fix';
  let failed = false;
  if (fix) {
    // With no files named, a module --fix cannot rewrite (code between its imports) is skipped and named
    // on stderr, so §4 Format never fails a merge on it; the static stage's imports check still names it.
    // A file named on the command line still fails.
    let files = args.slice(1);
    const all = !files.length;
    if (all) {
      try { files = checkedFiles(); } catch (e) { console.log(e.message); process.exit(1); }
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
