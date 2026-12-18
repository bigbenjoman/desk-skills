// suite: import_order.mjs --fix with no files fixes the modules the static stage checks, IMPORT_FILES, and no others (DS-1503 AC2, DS-1682)
// layer: L2
// The merge driver and a worker run §4 Format on a merged base with no files named, so `--fix` alone has
// to reach every module the static stage's imports check holds to the shape, and nothing else: main
// keeps hundreds of others out of it, and rewriting them would put a repo-wide reformat in a ticket's PR.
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
import { formatImports } from './import_shape.mjs';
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
const [GONE, SKIP, ...KEPT] = IMPORT_FILES;
const OTHERS = ['desk/bin/x.mjs', 'skills/s/y.mjs', 'tests/z.mjs', 'docs/w.mjs', 'top.mjs', 'desk/bin/q.js'];
for (const f of [...IMPORT_FILES, ...OTHERS]) put(D, f, BAD);
git(D, 'add', '.');
unlinkSync(join(D, GONE));

const run = spawnSync(process.execPath, [IO, '--fix'], { cwd: join(D, 'desk'), encoding: 'utf8' });
t('DS-1682 --fix with no files, run from a subdirectory, exits 0 and prints nothing, a checked module gone from disk included', [run.status, run.stdout, run.stderr], [0, '', '']);
for (const f of [SKIP, ...KEPT]) t(`DS-1682 it rewrites ${f}, a module the static stage checks`, readFileSync(join(D, f), 'utf8'), GOOD);
for (const f of OTHERS) t(`DS-1682 it leaves tracked ${f} alone: the static stage does not check it`, readFileSync(join(D, f), 'utf8'), BAD);

const CODE = "import { a } from './a.mjs';\nconst k = 1;\nimport { b } from './b.mjs';\n";
put(D, SKIP, CODE);
put(D, KEPT[0], BAD);
const skipped = spawnSync(process.execPath, [IO, '--fix'], { cwd: D, encoding: 'utf8' });
t('a checked module it cannot rewrite is skipped: exit 0, named on stderr, left as it was',
  [skipped.status, skipped.stdout, skipped.stderr.trim(), readFileSync(join(D, SKIP), 'utf8')],
  [0, '', `skipped ${join(T, SKIP)}: line 2: code between imports: const k = 1;`, CODE]);
t('and the rest are still rewritten', readFileSync(join(D, KEPT[0]), 'utf8'), GOOD);
const named = spawnSync(process.execPath, [IO, '--fix', SKIP], { cwd: D, encoding: 'utf8' });
t('named on the command line, the same module still fails, exit 1', [named.status, named.stdout.trim()], [1, `${SKIP}: line 2: code between imports: const k = 1;`]);
const other = spawnSync(process.execPath, [IO, '--fix', 'tests/z.mjs'], { cwd: D, encoding: 'utf8' });
t('a module the static stage does not check is still rewritten when named', [other.status, readFileSync(join(D, 'tests/z.mjs'), 'utf8')], [0, GOOD]);

const outside = spawnSync(process.execPath, [IO, '--fix'], { cwd: scratch('desk-import-nogit-'), encoding: 'utf8' });
t('outside a git checkout it exits 1, saying git failed', [outside.status, /^git rev-parse failed/.test(outside.stdout)], [1, true]);

// The real tree, read only: §4 Format runs here on every base merge. A module it would skip is fine;
// one of the modules the static stage checks it can never skip, or the merge leaves that check red.
const tracked = git(R, 'ls-files', '-z', '--', 'desk/*.mjs', 'skills/*.mjs', 'tests/*.mjs').stdout.split('\0').filter(Boolean).map((f) => join(realpathSync(R), f));
const skips = tracked.filter((f) => { try { formatImports(readFileSync(f, 'utf8')); return false; } catch { return true; } }).map((f) => f.slice(realpathSync(R).length + 1));
t('none of the modules the static stage checks is one --fix with no files would skip', IMPORT_FILES.filter((f) => skips.includes(f)), []);

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
