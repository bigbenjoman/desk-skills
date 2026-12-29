// suite: locked-run (with-lock.sh bounds the Jest or turbo run it starts, holds installs to one slot, and logs a run's memory peak)
// layer: L2
// covers: desk/bin/run-bounds.mjs desk/bin/jest-cap-reach.mjs desk/bin/locked-run.mjs desk/bin/with-lock.sh desk/bin/leases.mjs desk/bin/desk-q.mjs desk/bin/machine.mjs
import { chmodSync, existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { analyse, bound, startsTurbo, unbounded } from '../desk/bin/run-bounds.mjs';
import { capReach, envListed } from '../desk/bin/jest-cap-reach.mjs';
import { workspacePackages } from '../desk/bin/test-scope.mjs';
import { jestWorkers, usedGiB } from '../desk/bin/locked-run.mjs';
import { readLog } from '../desk/bin/leases.mjs';
import { heaviestRuns } from '../desk/bin/desk-q.mjs';
import { propose, sizingSettingError } from '../desk/bin/machine.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'desk', 'bin', 'with-lock.sh');

// ---- the bound, as a function ------------------------------------------------------------------
const L = { jest: 4, turbo: 1 };
const scripts = { test: 'jest --ci', typecheck: 'turbo run typecheck', capped: 'jest --maxWorkers=2', both: 'jest && eslint .', lint: 'eslint .' };
const b = (ws) => bound(ws, L, { scripts }).words.join(' ');
t('#1526 AC1 a direct jest gets the test cap', b(['jest', 'src']), 'jest src --maxWorkers=4');
t('#1526 AC1 so does one behind env, a runner or VAR=value words', [b(['env', 'CI=1', 'jest']), b(['npx', 'jest']), b(['pnpm', 'exec', 'jest']), b(['NODE_OPTIONS=--x', 'jest'])],
  ['env CI=1 jest --maxWorkers=4', 'npx jest --maxWorkers=4', 'pnpm exec jest --maxWorkers=4', 'NODE_OPTIONS=--x jest --maxWorkers=4']);
t('#1526 AC1 a package.json script that starts jest gets it after the script', [b(['bun', 'run', 'test']), b(['pnpm', 'test']), b(['yarn', 'run', 'test', 'src/a.test.ts'])],
  ['bun run test --maxWorkers=4', 'pnpm test --maxWorkers=4', 'yarn run test src/a.test.ts --maxWorkers=4']);
t('#1526 AC1 npm takes it after --, once', [b(['npm', 'test']), b(['npm', 'run', 'test', '--', 'a.ts'])], ['npm test -- --maxWorkers=4', 'npm run test -- a.ts --maxWorkers=4']);
t('#1526 AC1 a cap already set, in the command or the script, is left alone', [b(['jest', '--maxWorkers=2']), b(['jest', '-w', '2']), b(['bun', 'run', 'test', '--maxWorkers=50%']), b(['bun', 'run', 'capped'])],
  ['jest --maxWorkers=2', 'jest -w 2', 'bun run test --maxWorkers=50%', 'bun run capped']);
t('#1526 AC2 turbo run gets its concurrency, directly or through a script', [b(['turbo', 'run', 'test']), b(['bun', 'run', 'typecheck'])], ['turbo run test --concurrency=1', 'bun run typecheck --concurrency=1']);
t('#1526 a bound goes in before the command\'s own --, which a flag after it does not count as set', [b(['turbo', 'run', 'test', '--', '--ci']), b(['jest', '--', 'a.test.ts']), b(['jest', '--', '--maxWorkers=2'])],
  ['turbo run test --concurrency=1 -- --ci', 'jest --maxWorkers=4 -- a.test.ts', 'jest --maxWorkers=4 -- --maxWorkers=2']);
t('#1526 sh -c bounds before its --, and leaves a quoted string it would have to rejoin alone', [bound(['sh', '-c', 'turbo run test -- --ci'], L, { scripts }).words[2], bound(['sh', '-c', 'jest -- "a b.test.ts"'], L, { scripts }).words[2]],
  ['turbo run test --concurrency=1 -- --ci', 'jest -- "a b.test.ts"']);
t('#1526 npm keeps flags before its -- for itself, so they set no bound', [b(['npm', 'test', '--maxWorkers=2']), b(['npm', 'test', '-w', 'web']), b(['npm', 'test', '--', '-w', '2'])],
  ['npm test --maxWorkers=2 -- --maxWorkers=4', 'npm test -w web -- --maxWorkers=4', 'npm test -- -w 2']);
t('#1526 npm passing a second -- on to the script gets nothing', [b(['npm', 'test', '--', '--', 'a.test.ts']), b(['npm', 'test', '--', '--', '--maxWorkers=2'])],
  ['npm test -- -- a.test.ts', 'npm test -- -- --maxWorkers=2']);
t('#1526 a script holding --, or another runner given --, gets nothing', [bound(['bun', 'run', 'dashed'], L, { scripts: { dashed: 'turbo run test -- --ci' } }).added, b(['pnpm', 'test', '--', 'x'])], [[], 'pnpm test -- x']);
t('#1526 AC2 a concurrency already set is left alone', b(['turbo', 'run', 'test', '--concurrency=4']), 'turbo run test --concurrency=4');
t('#1526 a script that is not one simple command, bun test, or another tool gets nothing', [b(['bun', 'run', 'both']), b(['bun', 'test']), b(['bun', 'run', 'lint']), b(['pytest', '-x']), b(['turbo', 'prune', 'web'])],
  ['bun run both', 'bun test', 'bun run lint', 'pytest -x', 'turbo prune web']);
t('#1526 sh -c with one simple command is bounded inside its string', bound(['sh', '-c', 'bun run test'], L, { scripts }).words, ['sh', '-c', 'bun run test --maxWorkers=4']);
t('#1526 sh -c with a compound string is left alone', bound(['sh', '-c', 'jest && true'], L, { scripts }).words, ['sh', '-c', 'jest && true']);
t('DS-1053 a command run-for.mjs times is bounded inside it', bound(['/usr/bin/node', '/x/run-for.mjs', '5000', '--', 'sh', '-c', 'bun run test'], L, { scripts }).words, ['/usr/bin/node', '/x/run-for.mjs', '5000', '--', 'sh', '-c', 'bun run test --maxWorkers=4']);
t('#1526 no limit for the tool adds nothing', bound(['turbo', 'run', 'test'], { jest: 4, turbo: null }, { scripts }).added, []);
t('#1526 analyse names the script a run goes through', analyse(['bun', 'run', 'test'], { scripts })?.via, 'test');
t('#1526 AC4 unbounded proposes the default bounds with no limits', unbounded('turbo run lint', { root: null }), { tool: 'turbo', why: 'starts turbo run with no --concurrency', bounded: 'turbo run lint --concurrency=1' });

// #1753: Jest a package script or turbo task starts gets the cap, or JEST_WORKER_CAP where it cannot.
const mono = { test: 'turbo run test --filter=!@x/*', npmt: 'turbo run test', unit: 'node scripts/test.js', lint: 'eslint .', capped: 'turbo run test --concurrency=2' };
const pkg = (name, scripts) => ({ name, scripts });
const jestPkgs = [pkg('@s/web', { test: 'jest --passWithNoTests', build: 'tsc' }), pkg('@s/api', { test: 'jest' }), pkg('@s/lint', { lint: 'eslint .' })];
const portal = [...jestPkgs, pkg('@x/portal', { test: 'mocha' })];
const NOYARN = scratch('locked-run-noyarn-'); // no packageManager or yarn.lock: a yarn of no known version
const bj = (ws, workspaces = jestPkgs, sc = mono) => { const r = bound(ws, L, { cwd: NOYARN, scripts: sc, workspaces }); return [r.words.join(' '), r.env]; };
t('#1753 AC1 bun run test over turbo over jest gets turbo\'s concurrency and -- --maxWorkers', bj(['bun', 'run', 'test']), ['bun run test --concurrency=1 -- --maxWorkers=4', null]);
t('#1753 AC1 so does the command that ran unbounded, its concurrency given already', bj(['bun', 'run', 'test', '--concurrency=1']), ['bun run test --concurrency=1 -- --maxWorkers=4', null]);
t('#1753 AC1 a turbo run of its own gets it after its --, adding one where it has none', [bj(['turbo', 'run', 'test']), bj(['turbo', 'run', 'test', '-F', 'web', '--', '--ci'])],
  [['turbo run test --concurrency=1 -- --maxWorkers=4', null], ['turbo run test -F web --concurrency=1 -- --ci --maxWorkers=4', null]]);
t('#1753 AC1 npm keeps its own -- and then passes turbo\'s', bj(['npm', 'run', 'npmt']), ['npm run npmt -- --concurrency=1 -- --maxWorkers=4', null]);
t('#1753 AC1 a direct jest gets the flag and no environment', bj(['jest', 'src']), ['jest src --maxWorkers=4', null]);
t('#1753 AC2 a task some package runs with another tool sets JEST_WORKER_CAP instead', bj(['turbo', 'run', 'test'], portal), ['turbo run test --concurrency=1', { JEST_WORKER_CAP: 4 }]);
t('#1753 AC1 a package the turbo run\'s --filter leaves out does not stop the flag', [bj(['bun', 'run', 'test'], portal), bj(['turbo', 'run', 'test', '--filter', '@s/*'], portal), bj(['turbo', 'run', 'test', '-F=@s/web', '-F', '@s/api'], portal)],
  [['bun run test --concurrency=1 -- --maxWorkers=4', null], ['turbo run test --filter @s/* --concurrency=1 -- --maxWorkers=4', null], ['turbo run test -F=@s/web -F @s/api --concurrency=1 -- --maxWorkers=4', null]]);
t('#1753 AC2 a filter it cannot read, or one naming no package, narrows nothing', [bj(['turbo', 'run', 'test', '--filter=./apps/*'], portal), bj(['turbo', 'run', 'test', '--filter=@s/web...'], portal), bj(['turbo', 'run', 'test', '--filter=web'], portal)],
  [['turbo run test --filter=./apps/* --concurrency=1', { JEST_WORKER_CAP: 4 }], ['turbo run test --filter=@s/web... --concurrency=1', { JEST_WORKER_CAP: 4 }], ['turbo run test --filter=web --concurrency=1', { JEST_WORKER_CAP: 4 }]]);
t('#1753 AC2 a yarn of no known version sets JEST_WORKER_CAP, as yarn 1 and later yarns treat a -- in a script\'s arguments differently', bj(['yarn', 'run', 'test']), ['yarn run test --concurrency=1', { JEST_WORKER_CAP: 4 }]);
t('#1753 AC2 so does a turbo -- that would be the first word bun passes the script', bj(['bun', 'run', 'capped']), ['bun run capped', { JEST_WORKER_CAP: 4 }]);
t('#1753 AC2 and a script whose command this does not follow', bj(['bun', 'run', 'unit']), ['bun run unit', { JEST_WORKER_CAP: 4 }]);
t('#1753 AC2 and a script holding jest it cannot append to', bj(['bun', 'run', 'both'], jestPkgs, scripts), ['bun run both', { JEST_WORKER_CAP: 4 }]);
t('#1753 AC2 a script, task or tool that starts no Jest sets nothing', [bj(['bun', 'run', 'lint']), bj(['turbo', 'run', 'lint']), bj(['pytest', '-x']), bj(['bun', 'test'])],
  [['bun run lint', null], ['turbo run lint --concurrency=1', null], ['pytest -x', null], ['bun test', null]]);
t('#1753 tasks that cap Jest themselves, or a cap after turbo\'s --, add nothing', [bj(['turbo', 'run', 'test'], [pkg('a', { test: 'jest -w 2' })]), bj(['turbo', 'run', 'test', '--', '--maxWorkers=2'])],
  [['turbo run test --concurrency=1', null], ['turbo run test --concurrency=1 -- --maxWorkers=2', null]]);

// turbo refuses --maxWorkers, so one among its own words is taken out and its value passed to
// the tasks; turbo behind a package manager is the same run; Vitest tasks take the cap as Jest's do.
const vitestPkgs = [pkg('@s/web', { test: 'vitest run' }), pkg('@s/api', { test: 'vitest' })];
const only = (ws, workspaces, sc) => bj(ws, workspaces, sc)[0];
t('DS-2099 AC1 a turbo run is given no --maxWorkers of its own, and its tasks get the value', [only(['turbo', 'run', 'test', '--maxWorkers=2']), only(['turbo', 'run', 'test', '--maxWorkers', '2', '-F', 'web']), only(['turbo', 'run', 'test', '--maxWorkers=2', '--', '--ci'])],
  ['turbo run test --concurrency=1 -- --maxWorkers=2', 'turbo run test -F web --concurrency=1 -- --maxWorkers=2', 'turbo run test --concurrency=1 -- --ci --maxWorkers=2']);
t('DS-2099 AC1 nor is one a package script starts, npm\'s after its -- included', [only(['bun', 'run', 'test', '--maxWorkers=2']), only(['pnpm', 'test', '--maxWorkers=2', '--', '--ci']), only(['npm', 'run', 'npmt', '--', '--maxWorkers=2'])],
  ['bun run test --concurrency=1 -- --maxWorkers=2', 'pnpm test -- --ci', 'npm run npmt -- --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC1 a percentage is passed on as given', only(['turbo', 'run', 'test', '--maxWorkers=50%']), 'turbo run test --concurrency=1 -- --maxWorkers=50%');
t('DS-2099 AC1 nor where its tasks cannot take the cap, which JEST_WORKER_CAP then carries', bj(['turbo', 'run', 'test', '--maxWorkers=2'], portal), ['turbo run test --concurrency=1', { JEST_WORKER_CAP: 2 }]);
t('DS-2099 AC1 inside sh -c too, the rest of the string as written', [bound(['sh', '-c', 'turbo run test --filter="@s/web"  --maxWorkers=2'], L, { workspaces: portal }).words[2], bound(['sh', '-c', 'mise exec -- pnpm turbo run test --maxWorkers=2'], L, { workspaces: jestPkgs }).words[2]],
  ['turbo run test --filter="@s/web" --concurrency=1', 'mise exec -- pnpm turbo run test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC1 a flag added to a script whose turbo run has its own -- reaches the tasks, so it stays', only(['bun', 'run', 'dashed', '--maxWorkers=2'], jestPkgs, { dashed: 'turbo run test -- --ci' }), 'bun run dashed --maxWorkers=2');
t('DS-2099 AC1 bound names what it took out, and nothing where it took none', [bound(['turbo', 'run', 'test', '--maxWorkers', '2'], L, { workspaces: jestPkgs }).dropped, bound(['jest', '--maxWorkers=2'], L).dropped], ['--maxWorkers 2', null]);
t('DS-2099 AC1 nor one whose script ends in a turbo run, while one ending in the runner keeps the flag', ['turbo run build && turbo run test', 'rm -rf out && turbo run test', 'turbo run build && vitest run'].map((x) => only(['pnpm', 'test', '--maxWorkers=2'], jestPkgs, { test: x })),
  ['pnpm test', 'pnpm test', 'pnpm test --maxWorkers=2']);
t('DS-2099 AC2 npm exec with no -- is given one, as npm would keep turbo\'s flags and first --', [only(['npm', 'exec', 'turbo', 'run', 'test']), only(['npm', 'exec', 'turbo', 'run', 'test', '--', '--maxWorkers=2']), only(['npm', 'x', 'turbo', 'test'])],
  ['npm exec -- turbo run test --concurrency=1 -- --maxWorkers=4', 'npm exec -- turbo run test --concurrency=1 -- --maxWorkers=2', 'npm x -- turbo test --concurrency=1 -- --maxWorkers=4']);
t('DS-2099 AC2 a one-off runner may name turbo\'s version', only(['npx', '--yes', 'turbo@2', 'run', 'test', '--maxWorkers=2']), 'npx --yes turbo@2 run test --concurrency=1 -- --maxWorkers=2');
const behind = [['pnpm'], ['pnpm', '-w'], ['pnpm', 'exec'], ['pnpm', 'dlx'], ['pnpm', '--filter', 'web'], ['npm', 'exec', '--'], ['npm', 'x', '-w', 'web', '--'], ['npx'], ['bun'], ['bun', 'run'], ['bunx']];
t('DS-2099 AC2 turbo behind a package manager is capped as a plain turbo run is, with the flag and without',
  behind.flatMap((p) => [only([...p, 'turbo', 'run', 'test']), only([...p, 'turbo', 'run', 'test', '--maxWorkers=4'])].map((x) => x.slice(p.join(' ').length + 1))),
  behind.flatMap(() => ['turbo run test --concurrency=1 -- --maxWorkers=4', 'turbo run test --concurrency=1 -- --maxWorkers=4']));
t('DS-2099 AC2 so is a script that starts it that way, and turbo\'s short form', [only(['pnpm', 'test'], jestPkgs, { test: 'pnpm turbo run test' }), only(['turbo', 'test']), only(['pnpm', 'turbo', 'test', '--maxWorkers=2'])],
  ['pnpm test --concurrency=1 -- --maxWorkers=4', 'turbo test --concurrency=1 -- --maxWorkers=4', 'pnpm turbo test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC2 so is a script run by its bare name, but not where a command of the package manager\'s has it', [only(['pnpm', 'test:unit', '--maxWorkers=2'], jestPkgs, { 'test:unit': 'turbo run test' }), only(['bun', '--silent', 'run', 'test'], jestPkgs, { test: 'turbo run test' }), only(['bun', 'test', '--maxWorkers=2'], jestPkgs, { test: 'turbo run test' })],
  ['pnpm test:unit --concurrency=1 -- --maxWorkers=2', 'bun --silent run test --concurrency=1 -- --maxWorkers=4', 'bun test --maxWorkers=2']);
t('DS-2099 a direct Jest behind exec -- is capped too', [b(['npm', 'exec', '--', 'jest']), b(['pnpm', 'exec', '--', 'jest'])], ['npm exec -- jest --maxWorkers=4', 'pnpm exec -- jest --maxWorkers=4']);
t('DS-2099 AC2 a yarn of no known version running turbo gets no --, which yarn 1 drops', bj(['yarn', 'turbo', 'run', 'test', '--maxWorkers=2']), ['yarn turbo run test --concurrency=1', { JEST_WORKER_CAP: 2 }]);
t('DS-2099 a script named turbo is still read as a script', only(['pnpm', 'run', 'turbo'], jestPkgs, { turbo: 'turbo run test' }), 'pnpm run turbo --concurrency=1 -- --maxWorkers=4');
t('DS-2099 AC4 a direct Jest or Vitest row keeps the flag as given', [['jest', '--maxWorkers=2'], ['pnpm', 'jest', '--maxWorkers=2'], ['vitest', 'run', '--maxWorkers=2'], ['pnpm', 'vitest', 'run', '--maxWorkers=2'], ['pnpm', 'unit', '--maxWorkers=2']].map((ws) => only(ws)),
  ['jest --maxWorkers=2', 'pnpm jest --maxWorkers=2', 'vitest run --maxWorkers=2', 'pnpm vitest run --maxWorkers=2', 'pnpm unit --maxWorkers=2']);
t('DS-2099 AC5 Vitest tasks, alone or beside Jest ones, take the cap after turbo\'s --', [bj(['turbo', 'run', 'test'], vitestPkgs), bj(['turbo', 'run', 'test'], [...jestPkgs, ...vitestPkgs])],
  [['turbo run test --concurrency=1 -- --maxWorkers=4', null], ['turbo run test --concurrency=1 -- --maxWorkers=4', null]]);
t('DS-2099 AC5 a Vitest task that caps itself, is compound or sits beside another tool gets none, and no JEST_WORKER_CAP', ['vitest run --maxWorkers=2', 'vitest run && tsc', 'mocha'].map((x) => bj(['turbo', 'run', 'test'], [...vitestPkgs, pkg('x', { test: x })])),
  [0, 1, 2].map(() => ['turbo run test --concurrency=1', null]));
t('DS-2099 AC5 nor do Vitest tasks yarn\'s turbo run starts', bj(['yarn', 'turbo', 'run', 'test'], vitestPkgs), ['yarn turbo run test --concurrency=1', null]);
t('#1753 no test cap sets nothing', bound(['bun', 'run', 'unit'], { jest: null, turbo: 1 }, { scripts: mono }).env, null);

// workspacePackages gives each package's scripts, following pnpm-workspace.yaml and skipping a `!` one.
const WS = scratch('locked-run-ws-');
for (const [d, s] of [['apps/web', { test: 'jest' }], ['apps/old', { test: 'mocha' }], ['packages/ui', { test: 'jest -w 1' }]]) {
  mkdirSync(join(WS, d), { recursive: true });
  writeFileSync(join(WS, d, 'package.json'), JSON.stringify({ scripts: s }));
}
writeFileSync(join(WS, 'pnpm-workspace.yaml'), 'packages:\n  - "apps/*"\n  - packages/**\n  - "!apps/old"\nonlyBuiltDependencies:\n  - esbuild\n');
t('#1753 workspacePackages gives the scripts of each package pnpm-workspace.yaml names', workspacePackages(WS).map((p) => p.scripts.test).sort(), ['jest', 'jest -w 1']);
t('DS-2099 AC2 pnpm -w runs the root\'s script from the workspace root, and elsewhere one this cannot read', [WS, join(WS, 'apps/web')].map((cwd) => bound(['pnpm', '-w', 'test', '--maxWorkers=2'], L, { cwd, scripts: { test: 'turbo run test' } }).words.join(' ')),
  ['pnpm -w test --concurrency=1', 'pnpm -w test --maxWorkers=2']);
// turbo's own flags may come before `run` or the task, and its --cwd names the workspace it runs in.
t('DS-2099 AC1 a turbo run with flags before run or the task is given none either', [['turbo', '--cwd', 'apps/web', 'run', 'test', '--maxWorkers=2'], ['pnpm', 'turbo', '--filter=web', 'test', '--maxWorkers=2'], ['turbo', '--filter', 'web', '--no-color', 'run', 'test', '--maxWorkers', '2']].map((ws) => only(ws)),
  ['turbo --cwd apps/web run test --concurrency=1 -- --maxWorkers=2', 'pnpm turbo --filter=web test --concurrency=1 -- --maxWorkers=2', 'turbo --filter web --no-color run test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 a leading flag before one of turbo\'s own commands, or with no task, starts no run', [only(['turbo', '--cwd', 'x', 'prune', 'web']), only(['turbo', '--version'])], ['turbo --cwd x prune web', 'turbo --version']);
const SUB = scratch('locked-run-sub-');
mkdirSync(join(SUB, 'mono', 'apps', 'web'), { recursive: true });
writeFileSync(join(SUB, 'mono', 'package.json'), JSON.stringify({ workspaces: ['apps/*'] }));
writeFileSync(join(SUB, 'mono', 'apps', 'web', 'package.json'), JSON.stringify({ name: 'web', scripts: { test: 'vitest run' } }));
t('DS-2099 AC5 turbo --cwd <dir> reads that directory\'s workspaces', [['turbo', '--cwd', 'mono', 'run', 'test'], ['turbo', 'run', 'test', '--cwd=mono'], ['turbo', 'run', 'test']].map((ws) => { const x = bound(ws, L, { cwd: SUB }); return [x.words.join(' '), x.env]; }),
  [['turbo --cwd mono run test --concurrency=1 -- --maxWorkers=4', null], ['turbo run test --cwd=mono --concurrency=1 -- --maxWorkers=4', null], ['turbo run test --concurrency=1', { JEST_WORKER_CAP: 4 }]]);
t('DS-2099 AC2 pnpm --filter-prod takes its value as the next word', only(['pnpm', '--filter-prod', 'web', 'turbo', 'run', 'test', '--maxWorkers=2']), 'pnpm --filter-prod web turbo run test --concurrency=1 -- --maxWorkers=2');

// Yarn 1 takes the first `--` of a command for itself, so its turbo run is given one; later yarns pass
// it on, as pnpm does. The repo's packageManager says which it uses, else its yarn.lock.
const Y1 = scratch('locked-run-yarn1-'), Y2 = scratch('locked-run-yarn2-'), Y4 = scratch('locked-run-yarn4-');
mkdirSync(join(Y1, 'apps', 'web'), { recursive: true });
writeFileSync(join(Y1, 'yarn.lock'), '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n\n');
writeFileSync(join(Y2, 'yarn.lock'), '# This file is generated by running "yarn install" inside your project.\n\n__metadata:\n  version: 8\n');
writeFileSync(join(Y4, 'package.json'), JSON.stringify({ packageManager: 'yarn@4.5.0' }));
writeFileSync(join(Y4, 'yarn.lock'), '# yarn lockfile v1\n');
const yarn = (cwd, ws, sc = { test: 'turbo run test' }) => { const x = bound(ws, L, { cwd, scripts: sc, workspaces: jestPkgs }); return [x.words.join(' '), x.env]; };
t('DS-2099 AC2 yarn 1 running turbo is given a -- of its own, from a package\'s directory too', [yarn(Y1, ['yarn', 'turbo', 'run', 'test', '--maxWorkers=2']), yarn(join(Y1, 'apps', 'web'), ['yarn', 'turbo', 'run', 'test']), yarn(Y1, ['yarn', 'turbo', 'run', 'test', '--', '--maxWorkers=2']), yarn(Y1, ['yarn', 'turbo', '--', 'run', 'test', '--maxWorkers=2'])],
  [['yarn turbo -- run test --concurrency=1 -- --maxWorkers=2', null], ['yarn turbo -- run test --concurrency=1 -- --maxWorkers=4', null], ['yarn turbo -- run test --concurrency=1 -- --maxWorkers=2', null], ['yarn turbo -- run test --concurrency=1 -- --maxWorkers=2', null]]);
t('DS-2099 AC2 so is a yarn 1 script that is a turbo run, with words of its own or none', [yarn(Y1, ['yarn', 'test']), yarn(Y1, ['yarn', 'test', '--maxWorkers=2']), yarn(Y1, ['yarn', 'run', 'test', '--force', '--maxWorkers=2'])],
  [['yarn test -- --concurrency=1 -- --maxWorkers=4', null], ['yarn test -- --concurrency=1 -- --maxWorkers=2', null], ['yarn run test -- --force --concurrency=1 -- --maxWorkers=2', null]]);
t('DS-2099 AC2 npm exec turbo -- <words> is one too, the -- being npm\'s', only(['npm', 'exec', 'turbo', '--', 'run', 'test', '--maxWorkers=2']), 'npm exec turbo -- run test --concurrency=1 -- --maxWorkers=2');
t('DS-2099 AC1 AC2 a turbo run behind a wrapper that ends in -- is capped as a plain one is, through a script too', [only(['dotenv', '-e', '.env', '--', 'turbo', 'run', 'test', '--maxWorkers=2']), only(['pnpm', 'dotenv', '--', 'turbo', 'test', '--maxWorkers=2']), only(['bun', 'run', 'dotenv', '--', 'turbo', 'run', 'test', '--maxWorkers=2']), only(['pnpm', 'test', '--maxWorkers=2'], jestPkgs, { test: 'dotenv -- turbo run test' })],
  ['dotenv -e .env -- turbo run test --concurrency=1 -- --maxWorkers=2', 'pnpm dotenv -- turbo test --concurrency=1 -- --maxWorkers=2', 'bun run dotenv -- turbo run test --concurrency=1 -- --maxWorkers=2', 'pnpm test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC1 behind one that may read turbo\'s -- it loses the flag, and JEST_WORKER_CAP carries the value', [bj(['dotenv', 'turbo', 'run', 'test', '--maxWorkers=2']), yarn(Y1, ['yarn', 'dotenv', '--', 'turbo', 'run', 'test', '--maxWorkers=2']), yarn(Y1, ['yarn', 'workspace', 'web', 'turbo', 'run', 'test', '--maxWorkers=2'])],
  [['dotenv turbo run test --concurrency=1', { JEST_WORKER_CAP: 2 }], ['yarn dotenv -- turbo run test --concurrency=1', { JEST_WORKER_CAP: 2 }], ['yarn workspace web turbo run test --concurrency=1', { JEST_WORKER_CAP: 2 }]]);
t('DS-2099 AC2 a later yarn\'s workspace passes the cap on', yarn(Y2, ['yarn', 'workspace', 'web', 'turbo', 'test', '--maxWorkers=2']), ['yarn workspace web turbo test --concurrency=1 -- --maxWorkers=2', null]);
t('DS-2099 AC4 a word that is turbo but starts no run is left alone', [['pnpm', '--filter', 'turbo', 'run', 'test', '--maxWorkers=2'], ['pnpm', 'test', '--', 'turbo', 'web', '--maxWorkers=2'], ['dotenv', '--', 'turbo', 'prune', 'web'], ['dotenv', '--', 'vitest', 'run', '--maxWorkers=2']].map((ws) => only(ws, jestPkgs, { test: 'vitest run' })),
  ['pnpm --filter turbo run test --maxWorkers=2', 'pnpm test -- turbo web --maxWorkers=2', 'dotenv -- turbo prune web', 'dotenv -- vitest run --maxWorkers=2']);
const given = (cmd, sc, workspaces = jestPkgs) => bj([...cmd.split(' '), '--maxWorkers=2'], workspaces, sc);
const T1 = { test: 'turbo run test' };
t('DS-2099 AC1 AC2 what a wrapper runs after its -- is read as a command of its own', ['dotenv -- pnpm turbo test', 'dotenv -- npm exec turbo -- run test', 'dotenv -e .env -- pnpm test', 'npx dotenv -- dotenv -- pnpm test', 'with-env staging -- pnpm turbo test'].map((x) => given(x, T1)),
  ['dotenv -- pnpm turbo test', 'dotenv -- npm exec turbo -- run test', 'dotenv -e .env -- pnpm test', 'npx dotenv -- dotenv -- pnpm test', 'with-env staging -- pnpm turbo test'].map((x) => [`${x} --concurrency=1 -- --maxWorkers=2`, null]));
t('DS-2099 AC1 AC2 so is what one runs with no --, its tasks capped by JEST_WORKER_CAP', ['dotenv turbo test', 'dotenv -e .env.test pnpm test', 'timeout -k 5 600 turbo test', 'node ./with-env.mjs pnpm turbo test', 'pnpm dotenv turbo test'].map((x) => given(x, T1)),
  ['dotenv turbo test', 'dotenv -e .env.test pnpm test', 'timeout -k 5 600 turbo test', 'node ./with-env.mjs pnpm turbo test', 'pnpm dotenv turbo test'].map((x) => [`${x} --concurrency=1`, { JEST_WORKER_CAP: 2 }]));
t('DS-2099 AC1 AC2 a script that runs another is followed to its turbo run', ['pnpm run test:all', 'dotenv -- pnpm test:all', 'npm run test:all --', 'pnpm mid'].map((x) => given('pnpm test', { test: x, mid: 'pnpm run test:all', 'test:all': 'turbo run test' })),
  [0, 1, 2, 3].map(() => ['pnpm test --concurrency=1 -- --maxWorkers=2', null]));
t('DS-2099 AC1 one that npm, or a compound script, stands in the way of loses the flag alone', [given('pnpm test', { test: 'npm run test:all', 'test:all': 'turbo run test' }), given('pnpm test --', { test: 'npm run test:all', 'test:all': 'turbo run test' }), given('pnpm test', { test: 'tsc && pnpm run test:all', 'test:all': 'turbo run test' })],
  [['pnpm test', { JEST_WORKER_CAP: 2 }], ['pnpm test --', { JEST_WORKER_CAP: 2 }], ['pnpm test', { JEST_WORKER_CAP: 2 }]]);
t('DS-2099 AC1 a yarn 1 script that runs another gets --concurrency, and no second -- to lose', yarn(Y1, ['yarn', 'test', '--maxWorkers=2'], { test: 'yarn test:all', 'test:all': 'turbo run test' }), ['yarn test -- --concurrency=1', { JEST_WORKER_CAP: 2 }]);
t('DS-2099 AC1 a flag that lands after the last script\'s own -- stays, and so does a wrapper\'s own', [given('pnpm test', { test: 'pnpm run test:all', 'test:all': 'turbo run test -- --ci' })[0], only(['with-env', '--maxWorkers=2', '--', 'pnpm', 'turbo', 'test'])],
  ['pnpm test --maxWorkers=2', 'with-env --maxWorkers=2 -- pnpm turbo test --concurrency=1 -- --maxWorkers=4']);
t('DS-2099 scripts that run each other in a circle are left alone', only(['pnpm', 'test', '--maxWorkers=2'], jestPkgs, { test: 'dotenv -- pnpm again', again: 'pnpm test' }), 'pnpm test --maxWorkers=2');
t('DS-2099 AC1 inside sh -c a wrapped run loses it too', bound(['sh', '-c', 'dotenv -- pnpm turbo test --maxWorkers=2'], L, { scripts: {}, workspaces: jestPkgs }).words[2], 'dotenv -- pnpm turbo test --concurrency=1 -- --maxWorkers=2');
// A package, a script's argument or a test filter named turbo is not the turbo binary.
const NOT_TURBO = ['yarn workspace @acme/turbo run test', 'yarn workspace turbo test', 'npm -w web test -- turbo web', 'npm -w turbo run test -- turbo run test', 'pnpm --filter web test -- turbo run test', 'pnpm --reporter append-only test -- turbo web',
  'bun run --filter turbo test', 'vitest run turbo run', 'vitest run -- turbo test', 'npx vitest run -- pnpm test', 'node node_modules/vitest/vitest.mjs run -- turbo test', 'dotenv -- pnpm unit', 'dotenv -- vitest run turbo'];
t('DS-2099 AC4 a row where turbo names a package, a filter or an argument keeps the flag, and gains none', NOT_TURBO.map((x) => given(x, { unit: 'vitest run' }, vitestPkgs)[0]), NOT_TURBO.map((x) => `${x} --maxWorkers=2`));
t('DS-2099 AC4 nor does one given no flag gain one', NOT_TURBO.map((x) => only(x.split(' '), vitestPkgs, { unit: 'vitest run' })), NOT_TURBO);
t('DS-2099 AC4 the same under yarn 1 and a later yarn', [Y1, Y2].map((cwd) => yarn(cwd, ['yarn', 'workspace', '@acme/turbo', 'run', 'test', '--maxWorkers=2'])[0]), [0, 1].map(() => 'yarn workspace @acme/turbo run test --maxWorkers=2'));
t('DS-2099 AC4 a yarn 1 script that is Jest takes the cap as before', yarn(Y1, ['yarn', 'test'], { test: 'jest' }), ['yarn test --maxWorkers=4', null]);
t('DS-2099 AC2 a later yarn, by packageManager over yarn.lock or by yarn.lock alone, is given the form pnpm is', [Y2, Y4].map((cwd) => [yarn(cwd, ['yarn', 'turbo', 'run', 'test', '--maxWorkers=2']), yarn(cwd, ['yarn', 'test'])]),
  [0, 1].map(() => [['yarn turbo run test --concurrency=1 -- --maxWorkers=2', null], ['yarn test --concurrency=1 -- --maxWorkers=4', null]]));
// A script is looked up in the package the command naming it runs in. The root's `test` is a turbo run, as
// is that of `frontend`, a workspace of its own; `apps/web`, a package of the root's, runs Vitest.
const MOVE = scratch('locked-run-move-');
const ROOT = { test: 'turbo run test', 'test:web': 'cd apps/web && pnpm test', 'test:front': 'cd frontend && pnpm test', 'test:flag': 'pnpm -C apps/web test', 'test:back': 'cd apps/web && tsc && cd ../.. && pnpm test', 'test:sub': '(cd apps/web && tsc) && pnpm test',
  'test:pop': 'pushd apps/web && tsc && popd && pnpm test', 'test:var': 'cd $WEB && pnpm test', 'test:turbo': 'cd apps/web && turbo run test', 'test:env': 'dotenv -- pnpm -C apps/web test',
  'test:box': 'docker compose exec web pnpm test', 'test:boxsh': "docker compose exec web sh -c 'cd /app && pnpm test --silent'", 'test:up': "docker compose exec db sh -c 'a && b' && pnpm test" };
for (const [d, p] of [['.', { workspaces: ['apps/*'], scripts: ROOT }], ['apps/web', { name: 'web', scripts: { test: 'vitest run' } }], ['frontend', { workspaces: ['pkgs/*'], scripts: { test: 'turbo run test', unit: 'vitest run' } }], ['frontend/pkgs/a', { name: 'a', scripts: { test: 'vitest run' } }]]) {
  mkdirSync(join(MOVE, d), { recursive: true });
  writeFileSync(join(MOVE, d, 'package.json'), JSON.stringify(p));
}
const moved = (cmd, limits = L, cwd = MOVE) => { const x = bound(cmd.split(' '), limits, { cwd }); return [x.words.join(' '), x.env]; };
const rows = (xs, f) => xs.map((x) => [x, f(x)]);
const TO_WEB = ['pnpm test:web', 'pnpm test:flag', 'pnpm test:env', 'pnpm test:var', 'pnpm -C apps/web test', 'yarn --cwd=apps/web test', 'bun --cwd apps/web run test', 'npm --prefix apps/web test --', 'npm test --prefix apps/web --',
  'npm run test --workspace=web --', 'npm test -w web --', 'npm test --workspaces --', 'npm test -ws --', 'pnpm --filter web exec pnpm test', 'yarn workspace web dotenv -- yarn test', 'env -C apps/web pnpm test'].map((x) => `${x} --maxWorkers=2`);
for (const [what, limits] of [['a turbo limit', L], ['none', { jest: 4, turbo: null }]]) {
  t(`DS-2099 AC4 a row that reaches another package's Vitest script keeps the flag and gains none, with ${what}`, rows(TO_WEB, (x) => moved(x, limits)[0]), rows(TO_WEB, (x) => x));
}
t('DS-2099 AC4 test-scope\'s startsTurbo reads none of them as a turbo run', TO_WEB.map((x) => x.replace(' --maxWorkers=2', '')).filter((x) => startsTurbo(x, MOVE)), []);
t('DS-2099 AC4 nor a row that changes directory itself', ['cd apps/web && pnpm test', 'cd frontend && pnpm test'].map((x) => startsTurbo(x, MOVE)), [false, true]);
// A container or another machine has files of its own, so no script or directory here is one there.
const BOXED = ['docker compose exec web pnpm test', 'docker-compose exec web yarn test', 'docker compose -f ci.yml run --rm web pnpm run test', 'docker exec -it web pnpm test', 'docker run -w /app/apps/web node:22 pnpm test', 'podman exec web bun run test', 'kubectl exec web -- pnpm test',
  'ssh ci pnpm test', 'sudo docker exec web pnpm test', 'sudo -E docker exec web pnpm test', 'dotenv -- docker compose exec web pnpm test', 'time docker exec web npx dotenv -- pnpm test', `docker exec web pnpm -C ${MOVE}/frontend test`, `docker exec web env -C ${MOVE} pnpm test`, 'docker exec web npm test --', 'pnpm test:box', 'pnpm test:boxsh'];
for (const [what, limits] of [['a turbo limit', L], ['none', { jest: 4, turbo: null }]]) {
  t(`DS-2099 AC4 a row run in a container or on another machine is left as written, given the flag or not, with ${what}`, rows(BOXED, (x) => [moved(`${x} --maxWorkers=2`, limits)[0], moved(x, limits)[0]]), rows(BOXED, (x) => [`${x} --maxWorkers=2`, x]));
}
t('DS-2099 AC4 and startsTurbo reads none of them as a turbo run, nor one in a string a container\'s shell runs', [...BOXED, "docker exec web sh -c 'cd /app && pnpm test --silent'"].filter((x) => startsTurbo(x, MOVE)), []);
const BOX_TURBO = ['docker compose exec web pnpm turbo run test', 'kubectl exec web -- turbo run test'];
t('DS-2099 AC1 AC3 a turbo run named there is still read as one', rows(BOX_TURBO, (x) => [moved(`${x} --maxWorkers=2`)[0], startsTurbo(x, MOVE)]), rows(BOX_TURBO, (x) => [`${x} --concurrency=1`, true]));
t('DS-2099 AC1 AC3 so is a script run here after a container\'s command, or behind a wrapper with a file of that name', [moved('pnpm test:up --maxWorkers=2')[0], startsTurbo('docker compose up -d && pnpm test', MOVE), moved('dotenv -e docker -- pnpm test --maxWorkers=2')[0]],
  ['pnpm test:up', true, 'dotenv -e docker -- pnpm test --concurrency=1 -- --maxWorkers=2']);
const TO_FRONT = ['pnpm -C frontend test', 'pnpm --dir=frontend run test', 'bun --cwd frontend run test', 'pnpm -C frontend turbo run test', 'env -C frontend pnpm turbo run test'];
t('DS-2099 AC1 AC2 a turbo script in a directory a flag names is capped by that directory\'s tasks', rows([...TO_FRONT.slice(0, 4), 'npm --prefix frontend test --', 'npm test --prefix frontend --'], (x) => moved(`${x} --maxWorkers=2`)),
  [...rows(TO_FRONT.slice(0, 4), (x) => [`${x} --concurrency=1 -- --maxWorkers=2`, null]), ...rows(['npm --prefix frontend test --', 'npm test --prefix frontend --'], (x) => [`${x} --concurrency=1 -- --maxWorkers=2`, null])]);
t('DS-2099 AC1 a yarn of no known version there, or an env that may take the --, gets --concurrency alone', rows(['yarn --cwd frontend test', TO_FRONT[4]], (x) => moved(`${x} --maxWorkers=2`)[0]), rows(['yarn --cwd frontend test', TO_FRONT[4]], (x) => `${x} --concurrency=1`));
t('DS-2099 AC3 and startsTurbo reads each as one', [...TO_FRONT, 'npm --prefix frontend test', 'yarn --cwd frontend test'].filter((x) => !startsTurbo(x, MOVE)), []);
const BACK = ['pnpm test:front', 'pnpm test:back', 'pnpm test:sub', 'pnpm test:pop', 'pnpm test:turbo'];
t('DS-2099 AC1 a script whose cd leads to a turbo run, or is undone before one, loses the flag', rows(BACK, (x) => [moved(`${x} --maxWorkers=2`)[0], startsTurbo(x, MOVE)]), rows(BACK, (x) => [x, true]));
t('DS-2099 scripts of one name in two packages are not a circle', moved('pnpm all --maxWorkers=2', L, (writeFileSync(join(MOVE, 'apps', 'web', 'package.json'), JSON.stringify({ name: 'web', scripts: { all: 'pnpm -C ../../frontend all', test: 'vitest run' } })),
  writeFileSync(join(MOVE, 'frontend', 'package.json'), JSON.stringify({ workspaces: ['pkgs/*'], scripts: { test: 'turbo run test', all: 'pnpm test' } })), join(MOVE, 'apps', 'web')))[0], 'pnpm all --concurrency=1 -- --maxWorkers=2');
t('DS-2099 AC2 pnpm -C into a package of the workspace reads that workspace\'s tasks', moved('pnpm -C apps/web exec turbo run test --maxWorkers=2'), ['pnpm -C apps/web exec turbo run test --concurrency=1 -- --maxWorkers=2', null]);
// cross-env only sets variables, wherever it stands.
const CROSS = ['cross-env CI=1', 'pnpm cross-env CI=1', 'pnpm exec cross-env NODE_ENV=test', 'npx cross-env CI=1', 'npx -y cross-env@7 CI=1 B=2', 'bun run cross-env CI=1', 'npm exec -- cross-env CI=1', 'pnpm exec env CI=1', 'mise exec -- cross-env CI=1', 'env -u CI', 'cross-env-shell CI=1'];
t('DS-2099 AC1 AC2 turbo behind cross-env, a package manager starting it or not, is capped as a plain turbo run is', rows(CROSS, (x) => given(`${x} turbo test`, {})), rows(CROSS, (x) => [`${x} turbo test --concurrency=1 -- --maxWorkers=2`, null]));
t('DS-2099 AC1 so is one npm or yarn 1 starts, given a -- of the package manager\'s', [given('npm exec cross-env CI=1 turbo test', {})[0], yarn(Y1, ['yarn', 'cross-env', 'CI=1', 'turbo', 'test', '--maxWorkers=2'])[0]],
  ['npm exec cross-env CI=1 -- turbo test --concurrency=1 -- --maxWorkers=2', 'yarn cross-env CI=1 turbo -- test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC1 and a script cross-env runs, or one a command of its own starts it in', [given('pnpm cross-env CI=1 pnpm test', T1), given('with-env cross-env CI=1 turbo test', {})],
  [['pnpm cross-env CI=1 pnpm test --concurrency=1 -- --maxWorkers=2', null], ['with-env cross-env CI=1 turbo test --concurrency=1', { JEST_WORKER_CAP: 2 }]]);
t('DS-2099 AC4 a Vitest run behind cross-env keeps the flag', ['pnpm cross-env CI=1 vitest run', 'npx cross-env CI=1 vitest run turbo'].map((x) => given(x, {}, vitestPkgs)[0]), ['pnpm cross-env CI=1 vitest run --maxWorkers=2', 'npx cross-env CI=1 vitest run turbo --maxWorkers=2']);
t('DS-2099 AC1 a script behind any flag of the package manager\'s, or by npm\'s short name, is read', ['pnpm --reporter=append-only test', 'pnpm run --if-present test', 'npm t --', 'npm run-script test --'].map((x) => given(x, T1)[0]),
  ['pnpm --reporter=append-only test', 'pnpm run --if-present test', 'npm t --', 'npm run-script test --'].map((x) => `${x} --concurrency=1 -- --maxWorkers=2`));
// A wildcard mid-path, or in part of a segment, is expanded too: a package it names that runs another
// tool keeps -- --maxWorkers off the turbo run.
const MID = scratch('locked-run-mid-');
for (const [d, s] of [['apps/web', { test: 'jest' }], ['services/a/pay-svc', { test: 'mocha' }], ['libs/x/core', { test: 'jest' }], ['tools/{odd}', { test: 'ava' }]]) {
  mkdirSync(join(MID, d), { recursive: true });
  writeFileSync(join(MID, d, 'package.json'), JSON.stringify({ name: d, scripts: s }));
}
writeFileSync(join(MID, 'package.json'), JSON.stringify({ workspaces: ['apps/*', 'services/*/*-svc', 'libs/**/core', 'tools/{a,b}'] }));
t('#1753 workspacePackages expands mid-path, part-segment, ** and {a,b} globs', workspacePackages(MID).map((p) => p.dir), ['apps/web', 'libs/x/core', 'services/a/pay-svc']);
const bm = bound(['turbo', 'run', 'test'], L, { cwd: MID });
t('#1753 AC2 a non-Jest task under a mid-path glob sets JEST_WORKER_CAP, not -- --maxWorkers', [bm.words.join(' '), bm.env], ['turbo run test --concurrency=1', { JEST_WORKER_CAP: 4 }]);
// A negated class excludes what it names, `[!x]` and `[^x]` alike; a ']' first in a class is one of its characters.
const NEG = scratch('locked-run-neg-');
for (const [d, s] of [['apps/web', { test: 'jest' }], ['apps/old', { test: 'mocha' }], ['libs/]x', { test: 'jest' }]]) {
  mkdirSync(join(NEG, d), { recursive: true });
  writeFileSync(join(NEG, d, 'package.json'), JSON.stringify({ name: d, scripts: s }));
}
writeFileSync(join(NEG, 'package.json'), JSON.stringify({ workspaces: ['apps/[!o]*', 'libs/[]]x'] }));
const negPkgs = workspacePackages(NEG);
writeFileSync(join(NEG, 'package.json'), JSON.stringify({ workspaces: ['apps/[^o]*'] }));
t('#1753 workspacePackages reads [!x] and [^x] as negated classes', [negPkgs.map((p) => p.dir), negPkgs.partial, workspacePackages(NEG).map((p) => p.dir)], [['apps/web', 'libs/]x'], undefined, ['apps/web']]);
const bn = bound(['turbo', 'run', 'test'], L, { cwd: NEG });
t('#1753 AC1 so a negated class leaving only Jest tasks gets -- --maxWorkers', [bn.words.join(' '), bn.env], ['turbo run test --concurrency=1 -- --maxWorkers=4', null]);
// An extglob is not read: the list is marked partial and the run falls back to JEST_WORKER_CAP.
writeFileSync(join(NEG, 'package.json'), JSON.stringify({ workspaces: ['apps/web', 'apps/!(web)'] }));
const ext = workspacePackages(NEG);
const be = bound(['turbo', 'run', 'test'], L, { cwd: NEG });
t('#1753 AC2 an extglob marks the list partial, and turbo sets JEST_WORKER_CAP, not -- --maxWorkers', [ext.map((p) => p.dir), ext.partial, be.words.join(' '), be.env],
  [['apps/web'], true, 'turbo run test --concurrency=1', { JEST_WORKER_CAP: 4 }]);

// AC3: the Jest workers under a run, from its process tree.
const procs = [{ pid: 10, ppid: 1, cmd: 'node with-lock' }, { pid: 11, ppid: 10, cmd: 'bun run test' }, { pid: 12, ppid: 11, cmd: 'node jest' },
  { pid: 13, ppid: 12, cmd: 'node /r/node_modules/.pnpm/jest-worker@29/node_modules/jest-worker/build/workers/processChild.js' },
  { pid: 14, ppid: 12, cmd: 'node /r/node_modules/jest-worker/build/workers/processChild.js' }, { pid: 15, ppid: 1, cmd: 'node /o/node_modules/jest-worker/build/workers/processChild.js' }];
t('#1753 AC3 jestWorkers counts jest-worker children under the run, not another run\'s', [jestWorkers(procs, 11), jestWorkers(procs, 99)], [2, 0]);

// ---- the machine profile row -------------------------------------------------------------------
const hw = { 'cpu-cores': '16', 'performance-cores': '16', 'efficiency-cores': '0', 'memory-gb': '32', wsl: 'yes' };
t('#1526 AC2 the proposal sets turbo-concurrency to 1', propose(hw).find((r) => r.key === 'turbo-concurrency')?.value, '1');
t('#1526 AC2 a hand-set turbo-concurrency is checked', [sizingSettingError('turbo-concurrency', '2'), sizingSettingError('turbo-concurrency', '0') != null], [null, true]);

// ---- with-lock.sh, on fixture commands ---------------------------------------------------------
const S = scratch('locked-run-');
const bin = join(S, 'bin'), app = join(S, 'app'), locks = join(S, 'locks'), leases = join(S, 'leases');
for (const d of [bin, app, locks, leases]) mkdirSync(d, { recursive: true });
for (const tool of ['bun', 'turbo', 'eslint']) {
  writeFileSync(join(bin, tool), `#!/bin/sh\necho "${tool} $*"\n`);
  chmodSync(join(bin, tool), 0o755);
}
writeFileSync(join(app, 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }));
const profile = join(S, 'machine.md');
writeFileSync(profile, '## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `test-cap` | `4` | test |\n| `turbo-concurrency` | `1` | test |\n');
const env = (extra = {}) => {
  const e = { ...process.env, HOME: S, PATH: `${bin}:${process.env.PATH}`, DESK_LOCK_DIR: locks, DESK_LEASE_DIR: leases, DESK_MACHINE: profile,
    DESK_CONFIG: join(S, 'no-config.md'), DESK_RUN_PEAK: 'off', ...extra };
  for (const k of ['DESK_TEST_LOCK_SLOTS', 'DESK_LOCK_HELD', 'DESK_EXIT_KEY', 'TEST_JOB_TOKENS', 'DESK_AUTOPILOT_WORKER']) if (!(k in extra)) delete e[k];
  return e;
};
const wl = (args, extra) => spawnSync('bash', [script, ...args], { cwd: app, env: env(extra), encoding: 'utf8' });

let r = wl(['test', '--', 'bun', 'run', 'test']);
t('#1526 AC1 a fixture `bun run test` whose script is jest starts with --maxWorkers=4', [r.status, r.stdout.trim()], [0, 'bun run test --maxWorkers=4']);
t('#1526 AC1 and with-lock.sh says it added the cap', r.stderr.includes('with-lock.sh: added --maxWorkers=4 to bound Jest, the test cap'), true);
r = wl(['test', '--', 'turbo', 'run', 'test']);
t('#1526 AC2 a fixture `turbo run test` starts with --concurrency=1', r.stdout.trim(), 'turbo run test --concurrency=1');
r = wl(['tsc', '--', 'turbo', 'run', 'typecheck', '--concurrency=3']);
t('#1526 AC2 a typecheck that sets its own concurrency runs as given', r.stdout.trim(), 'turbo run typecheck --concurrency=3');
r = wl(['browser', '--', 'turbo', 'run', 'test']);
t('#1526 a browser run is never bounded', r.stdout.trim(), 'turbo run test');

// #1753 a turbo monorepo whose test tasks are jest, and a script with-lock.sh cannot follow.
const repo = join(S, 'mono'), bin2 = join(S, 'bin2');
for (const d of [join(repo, 'apps', 'web'), join(repo, 'apps', 'api'), bin2]) mkdirSync(d, { recursive: true });
writeFileSync(join(repo, 'package.json'), JSON.stringify({ workspaces: ['apps/*'], scripts: { test: 'turbo run test', unit: 'node scripts/test.js' } }));
writeFileSync(join(repo, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { test: 'jest --passWithNoTests' } }));
writeFileSync(join(repo, 'apps', 'api', 'package.json'), JSON.stringify({ scripts: { test: 'jest' } }));
writeFileSync(join(bin2, 'bun'), '#!/bin/sh\necho "bun $* cap=${JEST_WORKER_CAP:-unset}"\n');
chmodSync(join(bin2, 'bun'), 0o755);
const wm = (args, extra = {}) => spawnSync('bash', [script, ...args], { cwd: repo, env: env({ PATH: `${bin2}:${process.env.PATH}`, ...extra }), encoding: 'utf8' });
r = wm(['test', '--', 'bun', 'run', 'test']);
t('#1753 AC4 bun run test over turbo over jest starts with turbo\'s concurrency and Jest\'s cap after --', [r.status, r.stdout.trim()], [0, 'bun run test --concurrency=1 -- --maxWorkers=4 cap=unset']);
t('#1753 AC1 and with-lock.sh says it added both', [/added --concurrency=1 to bound turbo run/.test(r.stderr), r.stderr.includes('with-lock.sh: added -- --maxWorkers=4 to bound Jest under turbo run, the test cap')], [true, true]);
r = wm(['test', '--', 'bun', 'run', 'unit']);
t('#1753 AC4 a script it cannot follow runs as given with JEST_WORKER_CAP set', [r.status, r.stdout.trim()], [0, 'bun run unit cap=4']);
t('#1753 AC2 and with-lock.sh says so', r.stderr.includes('with-lock.sh: set JEST_WORKER_CAP=4, the test cap, as the unit script may start Jest'), true);
r = wm(['test', '--', 'bun', 'run', 'unit'], { JEST_WORKER_CAP: '2' });
t('#1753 AC2 a JEST_WORKER_CAP already set is kept', r.stdout.trim(), 'bun run unit cap=2');
r = wm(['tsc', '--', 'bun', 'run', 'unit']);
t('#1753 AC2 only a test run is given JEST_WORKER_CAP', r.stdout.trim(), 'bun run unit cap=unset');

// with-lock.sh over a stub turbo that refuses the flag as the real one does.
writeFileSync(join(bin2, 'turbo'), '#!/bin/sh\nfor a in "$@"; do case "$a" in --) break ;; --maxWorkers*) echo "unexpected argument $a" >&2; exit 1 ;; esac; done\necho "turbo $*"\n');
writeFileSync(join(bin2, 'pnpm'), '#!/bin/sh\nexec "$@"\n');
for (const f of ['turbo', 'pnpm']) chmodSync(join(bin2, f), 0o755);
t('DS-2099 the stub turbo refuses the flag', spawnSync(join(bin2, 'turbo'), ['run', 'test', '--maxWorkers=2']).status, 1);
r = wm(['test', '--', 'turbo', 'run', 'test', '--maxWorkers=2']);
t('DS-2099 AC1 with-lock.sh starts a turbo row given the flag, its tasks capped', [r.status, r.stdout.trim()], [0, 'turbo run test --concurrency=1 -- --maxWorkers=2']);
t('DS-2099 AC1 and says what it took out', r.stderr.includes('with-lock.sh: took out --maxWorkers=2, which turbo refuses\n'), true);
r = wm(['test', '--', 'pnpm', 'turbo', 'run', 'test', '--maxWorkers=2']);
t('DS-2099 AC2 and one behind a package manager the same', [r.status, r.stdout.trim()], [0, 'turbo run test --concurrency=1 -- --maxWorkers=2']);
for (const d of ['web', 'api']) writeFileSync(join(repo, 'apps', d, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }));
r = wm(['test', '--', 'turbo', 'run', 'test']);
t('DS-2099 AC5 its note names Vitest where the tasks start it', [r.stdout.trim(), r.stderr.includes('added -- --maxWorkers=4 to bound Vitest under turbo run, the test cap')], ['turbo run test --concurrency=1 -- --maxWorkers=4', true]);
writeFileSync(join(repo, 'apps', 'api', 'package.json'), JSON.stringify({ scripts: { test: 'mocha' } }));
r = wm(['test', '--', 'turbo', 'run', 'test', '--maxWorkers=2']);
t('DS-2099 AC5 where no cap can be passed it says what limits the tasks', [r.stdout.trim(), r.stderr.includes('no cap could be passed to its tasks, so only its --concurrency and the repo\'s own test config limit them')], ['turbo run test --concurrency=1', true]);

// #1946: JEST_WORKER_CAP reaches Jest only through turbo's strict env mode and a Jest config that reads it.
const reach = join(S, 'reach');
const turboJson = (task) => writeFileSync(join(reach, 'turbo.json'), JSON.stringify({ tasks: { test: task } }));
const jestCfg = (text) => writeFileSync(join(reach, 'packages', 'web', 'jest.config.mjs'), text);
mkdirSync(join(reach, 'packages', 'web'), { recursive: true });
writeFileSync(join(reach, 'package.json'), JSON.stringify({ workspaces: ['packages/*'], scripts: { test: 'turbo run test' } }));
writeFileSync(join(reach, 'packages', 'web', 'package.json'), JSON.stringify({ name: '@r/web', scripts: { test: 'jest --passWithNoTests' } }));
mkdirSync(join(reach, 'packages', 'docs'), { recursive: true });
writeFileSync(join(reach, 'packages', 'docs', 'package.json'), JSON.stringify({ name: '@r/docs', scripts: { test: 'node check.js' } }));
const TURBO_DROP = { file: 'turbo.json', why: 'turbo runs the test task in strict env mode and turbo.json passes it no JEST_WORKER_CAP', add: '"JEST_WORKER_CAP" to tasks["test"].passThroughEnv' };
const CFG_DROP = { file: 'packages/web/jest.config.mjs', why: 'packages/web/jest.config.mjs does not read JEST_WORKER_CAP', add: "maxWorkers: process.env.JEST_WORKER_CAP ?? '50%'" };
const READS = "export default { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n";
turboJson({ env: ['CI', 'TZ'] });
jestCfg(READS);
const cr = (ws = ['turbo', 'run', 'test']) => capReach(ws, { cwd: reach });
const BARE = scratch('locked-run-bare-');
writeFileSync(join(BARE, 'package.json'), JSON.stringify({ scripts: { unit: 'tsc && jest' } }));
t('DS-2099 a script run by its bare name is followed to the Jest it starts', capReach(['pnpm', 'unit'], { cwd: BARE }).map((x) => x.why), ['the root has no Jest config to read JEST_WORKER_CAP']);
t('#1946 AC3 a turbo.json without passthrough, under strict env mode, is named', cr(), [TURBO_DROP]);
turboJson({ env: ['CI'], passThroughEnv: ['JEST_WORKER_CAP'] });
jestCfg("export default { maxWorkers: process.env.CI ? 2 : '50%' };\n");
t('#1946 AC3 a Jest config without the read is named', cr(), [CFG_DROP]);
writeFileSync(join(reach, 'turbo.json'), JSON.stringify({ globalEnv: ['JEST_*'], tasks: { test: {} } }));
jestCfg("import base from './jest.base.mjs';\nexport default base;\n");
writeFileSync(join(reach, 'packages', 'web', 'jest.base.mjs'), READS);
t('#1946 AC3 with both in place, through a global wildcard and an imported base config, it stays quiet', [cr(), cr(['bun', 'run', 'test'])], [[], []]);
// A config that reads it through a shared workspace package, a directory import or a preset is read.
mkdirSync(join(reach, 'packages', 'jest-config', 'base'), { recursive: true });
writeFileSync(join(reach, 'packages', 'jest-config', 'package.json'), JSON.stringify({ name: '@r/jest-config', main: 'main.js' }));
writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), "module.exports = { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n");
writeFileSync(join(reach, 'packages', 'jest-config', 'jest-preset.js'), "module.exports = { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n");
writeFileSync(join(reach, 'packages', 'jest-config', 'base', 'index.js'), "module.exports = { maxWorkers: process.env.JEST_WORKER_CAP ?? '50%' };\n");
mkdirSync(join(reach, 'packages', 'web', 'config'), { recursive: true });
writeFileSync(join(reach, 'packages', 'web', 'config', 'index.mjs'), READS);
t('#1946 a config reading it through a shared package, a package subpath, a directory or a preset stays quiet', [
  "import base from '@r/jest-config';\nexport default base;\n", "import base from '@r/jest-config/base';\nexport default base;\n",
  "import base from './config';\nexport default base;\n", "export default { preset: '@r/jest-config' };\n"].map((x) => (jestCfg(x), cr())), [[], [], [], []]);
t('#1946 a shared package that does not read it is still named', (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = {};\n'),
  jestCfg("import base from '@r/jest-config';\nexport default base;\n"), cr()), [CFG_DROP]);
// DS-1673: a base config a package spreads that caps Jest at or under the test cap needs no variable.
const crCap = () => capReach(['turbo', 'run', 'test'], { cwd: reach, cap: 4 });
writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), "module.exports = { testEnvironment: 'node', maxWorkers: 2 };\n");
jestCfg("const base = require('@r/jest-config');\nmodule.exports = { ...base, displayName: 'web' };\n");
t('DS-1673 AC1 a spread base setting a numeric maxWorkers at or under the cap stays quiet', [crCap(),
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = { "maxWorkers": 4 };\n'), crCap())], [[], []]);
t('DS-1673 AC1 one over the cap, a percentage, an override of the base, or no cap given is still named', [
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = { maxWorkers: 8 };\n'), crCap()),
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), "module.exports = { maxWorkers: '50%' };\n"), crCap()),
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = { maxWorkers: 2 };\n'),
    jestCfg("const base = require('@r/jest-config');\nmodule.exports = { ...base, maxWorkers: '50%' };\n"), crCap()),
  (jestCfg("const base = require('@r/jest-config');\nmodule.exports = { ...base };\n"), cr())], [[CFG_DROP], [CFG_DROP], [CFG_DROP], [CFG_DROP]]);
t('DS-1673 a package setting a capped maxWorkers before it spreads its base is judged by the base', [
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = { maxWorkers: 8 };\n'),
    jestCfg("const base = require('@r/jest-config');\nmodule.exports = { maxWorkers: 2, ...base };\n"), crCap()),
  (writeFileSync(join(reach, 'packages', 'jest-config', 'main.js'), 'module.exports = { maxWorkers: 3 };\n'), crCap())], [[CFG_DROP], []]);
rmSync(join(reach, 'packages', 'jest-config'), { recursive: true });
rmSync(join(reach, 'packages', 'web', 'config'), { recursive: true });
jestCfg("import base from './jest.base.mjs';\nexport default base;\n");
turboJson({ env: ['CI'] });
t('#1946 AC1 a package script whose turbo run drops it is named too', cr(['bun', 'run', 'test']), [TURBO_DROP]);
t('#1946 a loose env mode, in turbo.json or on the run, passes everything', [
  (writeFileSync(join(reach, 'turbo.json'), JSON.stringify({ envMode: 'loose', tasks: { test: {} } })), cr()), (turboJson({}), cr(['turbo', 'run', 'test', '--env-mode=loose']))], [[], []]);
writeFileSync(join(reach, 'turbo.json'), JSON.stringify({ tasks: { test: { passThroughEnv: ['JEST_WORKER_CAP'] } } }));
writeFileSync(join(reach, 'packages', 'web', 'turbo.json'), JSON.stringify({ extends: ['//'], tasks: { test: { passThroughEnv: ['CI'] } } }));
t('#1946 a package turbo.json task replaces the root\'s list, unless it extends it', [cr(), (writeFileSync(join(reach, 'packages', 'web', 'turbo.json'), JSON.stringify({ extends: ['//'], tasks: { test: { passThroughEnv: ['$TURBO_EXTENDS$', 'CI'] } } })), cr())],
  [[{ file: 'packages/web/turbo.json', why: 'turbo runs the test task in strict env mode and packages/web/turbo.json passes it no JEST_WORKER_CAP', add: '"JEST_WORKER_CAP" to tasks.test.passThroughEnv' }], []]);
t('#1946 envListed reads wildcards and ! exclusions', [envListed(['JEST_*']), envListed(['*', '!JEST_WORKER_CAP']), envListed(['CI'])], [true, false, false]);
rmSync(join(reach, 'packages', 'web', 'turbo.json'));
turboJson({ env: ['CI'] });
jestCfg("export default { maxWorkers: '50%' };\n");
// with-lock.sh says so at run time: the docs task is not Jest, so the run takes the fallback.
writeFileSync(join(bin2, 'turbo'), '#!/bin/sh\necho "turbo $* cap=${JEST_WORKER_CAP:-unset}"\n');
chmodSync(join(bin2, 'turbo'), 0o755);
r = spawnSync('bash', [script, 'test', '--', 'turbo', 'run', 'test'], { cwd: reach, env: env({ PATH: `${bin2}:${process.env.PATH}` }), encoding: 'utf8' });
t('#1946 AC2 with-lock.sh sets the fallback and says why it will not reach Jest', [r.stdout.trim(), r.stderr.includes('with-lock.sh: set JEST_WORKER_CAP=4, the test cap, as not every task'),
  r.stderr.includes('JEST_WORKER_CAP will not reach Jest: turbo runs the test task in strict env mode and turbo.json passes it no JEST_WORKER_CAP: add "JEST_WORKER_CAP" to tasks["test"].passThroughEnv to turbo.json; packages/web/jest.config.mjs does not read JEST_WORKER_CAP'),
  r.stderr.includes('a Jest config reads it')], ['turbo run test --concurrency=1 cap=4', true, true, false]);
turboJson({ passThroughEnv: ['JEST_WORKER_CAP'] });
jestCfg(READS);
r = spawnSync('bash', [script, 'test', '--', 'turbo', 'run', 'test'], { cwd: reach, env: env({ PATH: `${bin2}:${process.env.PATH}` }), encoding: 'utf8' });
t('#1946 AC2 and with both in place keeps its note', [r.stderr.includes('will not reach Jest'), r.stderr.includes('a Jest config reads it')], [false, true]);

// AC3: the install lock is one slot, whatever the test lock's slots.
const go = join(S, 'go'), started = join(S, 'started');
const first = spawn('bash', [script, 'install', '--', 'sh', '-c', `: > "${started}"; while [ ! -f "${go}" ]; do sleep 0.05; done; echo "$DESK_LOCK_CLASS"`], { cwd: app, env: env({ DESK_TEST_LOCK_SLOTS: '3' }), stdio: ['ignore', 'pipe', 'inherit'] });
let firstOut = '';
first.stdout.on('data', (c) => { firstOut += c; });
// 'close', not 'exit': on a loaded runner the exit can come before its output has been read.
const firstDone = new Promise((res) => first.on('close', res));
for (let i = 0; i < 200 && !existsSync(started); i++) spawnSync('sleep', ['0.05']);
r = wl(['install', '--timeout', '0', '--', 'true'], { DESK_TEST_LOCK_SLOTS: '3' });
t('#1526 AC3 a second install waits while one holds the install lock', [r.status, /gave up waiting for the install lock/.test(r.stderr)], [75, true]);
writeFileSync(go, '');
await firstDone;
t('#1526 AC3 the install ran under the install lock', firstOut.trim(), 'install');

// AC5: a measured run logs its peak against its ticket and step, and keeps its exit status.
r = wl(['test', '--', 'sh', '-c', 'sleep 0.2; exit 3'], { DESK_RUN_PEAK: 'on', DESK_PEAK_SAMPLE_MS: '20', DESK_EXIT_KEY: 'T-1526' });
t('#1526 AC5 a measured run exits with its command\'s status', r.status, 3);
r = wl(['tsc', '--', 'eslint', '.'], { DESK_RUN_PEAK: 'on', DESK_PEAK_SAMPLE_MS: '20' });
t('#1526 AC5 and passes its output through', r.stdout.trim(), 'eslint .');
const reads = usedGiB() != null;
t('#1597 a measured run where memory does not read (macOS) says it is unmeasured, and only there', r.stderr.includes('memory peak is not measured'), !reads);
const peaks = readLog({ dir: leases }).peaks;
const seen = peaks.map((e) => [e.ticket, e.step, e.class, e.code, typeof e.peak_rss_gb, e.worktree]);
t('#1526 AC5 each measured run is one release line with its ticket, step, exit and peak', seen,
  reads ? [['T-1526', 'test', 'test', 3, 'number', realpathSync(app)], [null, 'lint', 'tsc', 0, 'number', realpathSync(app)]] : []);
r = wl(['test', '--', 'true']);
t('#1526 AC5 an unmeasured run logs no peak', readLog({ dir: leases }).peaks.length, peaks.length);
// #1567 where no flock holds fd 9 (stock macOS), a measured run hands on none, so a descriptor node
// opened for itself at fd 9 is never passed to the command.
r = spawnSync('node', [join(root, 'desk', 'bin', 'locked-run.mjs'), 'run', 'tsc', '--', 'sh', '-c', 'echo ran; exit 4'], { cwd: app, env: env({ DESK_PEAK_SAMPLE_MS: '20' }), encoding: 'utf8' });
t('#1567 a measured run outside flock runs its command and keeps its status', [r.status, r.stdout.trim()], [4, 'ran']);
t('#1526 AC5 usedGiB reads MemTotal less MemAvailable', usedGiB('MemTotal: 4194304 kB\nMemFree: 1 kB\nMemAvailable: 1048576 kB\n'), 3);

// desk-q's note names the heaviest runs of the last day, heaviest first.
const now = Date.parse('2026-11-26T12:00:00Z');
const at = (h) => new Date(now - h * 3600e3).toISOString();
const note = heaviestRuns([
  { at: at(1), ticket: 'SV-1', step: 'test', peak_rss_gb: 9.5 }, { at: at(2), ticket: null, worktree: '/w/SV-2', step: 'tsc', peak_rss_gb: 14.4 },
  { at: at(3), ticket: 'SV-3', step: 'lint', peak_rss_gb: 3.1 }, { at: at(4), ticket: 'SV-4', step: 'test', peak_rss_gb: 2 }, { at: at(30), ticket: 'SV-5', step: 'test', peak_rss_gb: 20 },
], now);
t('#1526 AC5 desk-q names the three heaviest locked runs of the last day', note?.replace(/ at \d\d:\d\d/g, ''), 'Heaviest locked runs today: SV-2 typecheck 14.4 GB, SV-1 test run 9.5 GB, SV-3 lint run 3.1 GB.');
t('#1526 AC5 and nothing with no runs', heaviestRuns([], now), null);
const overCap = heaviestRuns([
  { at: at(5), ticket: 'SV-6', step: 'test', peak_rss_gb: 19.8, jest_workers: 8, jest_cap: 4 }, { at: at(2), ticket: 'SV-7', step: 'test', peak_rss_gb: 6, jest_workers: 4, jest_cap: 4 },
  { at: at(1), ticket: 'SV-8', step: 'test', peak_rss_gb: 5, jest_workers: 3, jest_cap: null },
], now);
t('#1753 AC3 desk-q\'s memory note names a test run whose Jest workers went over the cap', overCap?.replace(/ at \d\d:\d\d/g, ''),
  'Heaviest locked runs today: SV-6 test run 19.8 GB, SV-7 test run 6 GB, SV-8 test run 5 GB. SV-6\'s test run ran 8 Jest workers against a cap of 4.');

console.log(fails ? `locked-run: ${fails} failed` : 'locked-run: all passed');
process.exitCode = fails ? 1 : 0;
