// suite: import_order.mjs --fix with no files fixes every tracked .mjs under desk/, skills/ and tests/ (DS-1503 AC2)
// layer: L2
// The merge driver runs §4 Format on a merged base with no files named, so `--fix` alone has to reach
// every module the import shape covers: tracked .mjs under desk/, skills/ and tests/, and nothing else.
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {
  dirname,
  join,
} from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FIX_DIRS,
  formatImports,
  trackedFiles,
} from './import_order.mjs';
import { scratch } from './scratch.mjs';
import { IMPORT_FILES } from './static_checks.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');
const IO = join(R, 'tests/import_order.mjs');
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });
const put = (root, path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
const BAD = "import { b, a } from './a.mjs';\n";
const GOOD = "import {\n  a,\n  b,\n} from './a.mjs';\n";

const D = scratch('desk-import-fix-');
git(D, 'init', '-q');
const T = realpathSync(D); // git names the checkout by its real path; a suite's TMPDIR is a symlink
for (const f of ['desk/bin/x.mjs', 'skills/s/y.mjs', 'tests/z.mjs', 'docs/w.mjs', 'top.mjs', 'desk/bin/q.js', 'desk/bin/gone.mjs']) put(D, f, BAD);
git(D, 'add', '.');
put(D, 'desk/bin/untracked.mjs', BAD);
unlinkSync(join(D, 'desk/bin/gone.mjs'));

t('FIX_DIRS are desk, skills and tests', FIX_DIRS, ['desk', 'skills', 'tests']);
t('trackedFiles lists each tracked .mjs under them still on disk, from a subdirectory too',
  trackedFiles(join(D, 'desk')).map((f) => f.slice(T.length + 1)).sort(), ['desk/bin/x.mjs', 'skills/s/y.mjs', 'tests/z.mjs']);

const run = spawnSync(process.execPath, [IO, '--fix'], { cwd: D, encoding: 'utf8' });
t('AC2 --fix with no files exits 0 and prints nothing', [run.status, run.stdout, run.stderr], [0, '', '']);
for (const f of ['desk/bin/x.mjs', 'skills/s/y.mjs', 'tests/z.mjs']) t(`AC2 it rewrites tracked ${f}`, readFileSync(join(D, f), 'utf8'), GOOD);
for (const f of ['docs/w.mjs', 'top.mjs', 'desk/bin/q.js', 'desk/bin/untracked.mjs']) t(`it leaves ${f} alone`, readFileSync(join(D, f), 'utf8'), BAD);

const CODE = "import { a } from './a.mjs';\nconst k = 1;\nimport { b } from './b.mjs';\n";
put(D, 'tests/z.mjs', CODE);
put(D, 'desk/bin/x.mjs', BAD);
const skipped = spawnSync(process.execPath, [IO, '--fix'], { cwd: D, encoding: 'utf8' });
t('a tracked module it cannot rewrite is skipped: exit 0, named on stderr, left as it was',
  [skipped.status, skipped.stdout, skipped.stderr.trim(), readFileSync(join(D, 'tests/z.mjs'), 'utf8')],
  [0, '', `skipped ${join(T, 'tests/z.mjs')}: line 2: code between imports: const k = 1;`, CODE]);
t('and the rest are still rewritten', readFileSync(join(D, 'desk/bin/x.mjs'), 'utf8'), GOOD);
const named = spawnSync(process.execPath, [IO, '--fix', 'tests/z.mjs'], { cwd: D, encoding: 'utf8' });
t('named on the command line, the same module still fails, exit 1', [named.status, named.stdout.trim()], [1, 'tests/z.mjs: line 2: code between imports: const k = 1;']);

const outside = spawnSync(process.execPath, [IO, '--fix'], { cwd: scratch('desk-import-nogit-'), encoding: 'utf8' });
t('outside a git checkout it exits 1, saying git failed', [outside.status, /^git rev-parse failed/.test(outside.stdout)], [1, true]);

// The real tree, read only: §4 Format runs here on every base merge. A module it would skip is fine;
// one of the modules the static stage checks it can never skip, or the merge leaves that check red.
const skips = trackedFiles(R).filter((f) => { try { formatImports(readFileSync(f, 'utf8')); return false; } catch { return true; } }).map((f) => f.slice(realpathSync(R).length + 1));
t('none of the modules the static stage checks is one --fix with no files would skip', IMPORT_FILES.filter((f) => skips.includes(f)), []);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
