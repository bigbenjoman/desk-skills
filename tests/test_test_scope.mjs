// suite: worker test scope and the memory status line
// layer: L2
// claims: imports (repo file names below are test data, not what this suite runs)
// What a worker tests before pushing (related tests, or the full suites when a change reaches past the
// import graph), and the `desk-env mem status` line. Scratch repos only.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { decide, runs, plansItself, parsePlan, leaveToCi, parseNameStatus, workspacePackages, sharedPackages, takesFiles, isConfig, uncoveredWorkspaces, packageManager, workspaceTestCmd } from '../desk/bin/test-scope.mjs';
import { rowFilters, selected } from '../desk/bin/row-filter.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const T = scratch('desk-test-scope-');

// ---- the decision, on fixture diffs ---------------------------------------------------------
const ws = join(T, 'ws');
const pkg = (dir, body) => { mkdirSync(join(ws, dir), { recursive: true }); writeFileSync(join(ws, dir, 'package.json'), JSON.stringify(body)); };
mkdirSync(ws, { recursive: true });
writeFileSync(join(ws, 'pnpm-workspace.yaml'), "packages:\n  - 'apps/*'\n  - \"packages/*\"\n  # a comment\n  - '!packages/scratch'\n");
pkg('.', { name: 'root', private: true });
pkg('apps/web', { name: 'web', dependencies: { '@acme/ui': 'workspace:*' } });
pkg('apps/admin', { name: 'admin', devDependencies: { '@acme/ui': 'workspace:*' }, scripts: { test: 'vitest run' } });
pkg('packages/ui', { name: '@acme/ui' });
pkg('packages/leaf', { name: '@acme/leaf' });
pkg('packages/scratch', { name: '@acme/scratch' });
const pkgs = workspacePackages(ws);
t('pnpm workspace globs expand to package dirs, less a negation', pkgs.map((p) => p.dir).join(' '), 'apps/admin apps/web packages/leaf packages/ui');
const shared = sharedPackages(pkgs);
t('a package another package depends on is shared', shared.map((s) => `${s.dir}<-${s.by.join('+')}`).join(' '), 'packages/ui<-apps/admin+apps/web');

const ch = (...paths) => paths.map((p) => ({ status: 'M', path: p }));
const scope = (changes, opts = { shared }) => { const d = decide(changes, opts); return `${d.scope}: ${d.reason}`; };
t('a leaf file runs related tests', scope(ch('apps/web/src/button.tsx', 'apps/web/src/button.test.tsx')).startsWith('related: 2 changed file(s)'), true);
t('an unshared workspace package is a leaf', scope(ch('packages/leaf/src/x.ts')).startsWith('related:'), true);
t('a shared package runs the full suites', scope(ch('apps/web/src/a.ts', 'packages/ui/src/button.tsx')),
  'full: packages/ui/src/button.tsx is in packages/ui (@acme/ui), a shared package apps/admin, apps/web depend on');
t('a lockfile runs the full suites', scope(ch('apps/web/src/a.ts', 'pnpm-lock.yaml')), 'full: pnpm-lock.yaml is a lockfile');
t('a nested lockfile counts', scope(ch('apps/api/uv.lock')), 'full: apps/api/uv.lock is a lockfile');
t('root config runs the full suites', scope(ch('vitest.config.ts')), 'full: vitest.config.ts is root config');
t('any root file other than docs is root config', scope(ch('.npmrc')), 'full: .npmrc is root config');
t('a project\'s test config runs the full suites', scope(ch('apps/web/tsconfig.json')), 'full: apps/web/tsconfig.json is test or build config');
t('conftest.py anywhere', scope(ch('apps/api/tests/conftest.py')), 'full: apps/api/tests/conftest.py is test or build config');
t('a root README is not config', scope(ch('README.md')).startsWith('related:'), true);
t('a deletion runs the full suites', scope([{ status: 'D', path: 'apps/web/src/old.ts' }]), 'full: apps/web/src/old.ts was deleted');
t('a rename runs the full suites', scope([{ status: 'R', path: 'apps/web/src/b.ts', from: 'apps/web/src/a.ts' }]), 'full: apps/web/src/a.ts was renamed to apps/web/src/b.ts');
t('no related-tests row runs the full suites', scope(ch('apps/web/src/a.ts'), { shared, related: false }), 'full: §4 Related tests is none or unset');
t('nothing changed runs nothing', decide([], { shared }).scope, 'none');
t('isConfig: a source file is not config', isConfig('apps/web/src/config.ts'), false);
t('isConfig: next.config.mjs is', isConfig('apps/web/next.config.mjs'), true);

// ---- what runs --------------------------------------------------------------------------------
const related = [{ dir: 'apps/web', cmd: 'pnpm vitest related --run' }, { dir: 'apps/api', cmd: 'uv run pytest --testmon' }, { dir: '.', cmd: 'pnpm jest --findRelatedTests' }];
const full = [{ dir: '.', cmd: 'pnpm turbo run test' }, { dir: 'apps/api', cmd: 'uv run pytest' }];
const show = (rs) => rs.map((r) => `${r.dir}|${r.cmd}|${r.files.join(',')}`).join(' ; ');
t('related: each file to its closest suite, relative to its dir; pytest picks its own set', show(runs(decide(ch('apps/web/src/a.ts', 'apps/api/app/m.py', 'lib/x.ts'), { shared }), { relatedItems: related, fullItems: full })),
  'apps/web|pnpm vitest related --run|src/a.ts ; apps/api|uv run pytest --testmon| ; .|pnpm jest --findRelatedTests|lib/x.ts');
t('related: a suite with no changed file under it is skipped', show(runs(decide(ch('apps/web/src/a.ts'), { shared }), { relatedItems: related.slice(0, 2), fullItems: full })),
  'apps/web|pnpm vitest related --run|src/a.ts');
t('related: a file whose suite has no related item runs that suite in full', show(runs(decide(ch('apps/web/src/a.ts', 'apps/api/app/m.py'), { shared }), { relatedItems: related.slice(0, 1), fullItems: full })),
  'apps/web|pnpm vitest related --run|src/a.ts ; apps/api|uv run pytest|');
t('related: a root related item does not swallow a deeper suite', show(runs(decide(ch('src/a.ts', 'apps/api/app/m.py'), { shared }), { relatedItems: [{ dir: '.', cmd: 'pnpm vitest related --run' }], fullItems: [{ dir: '.', cmd: 'pnpm vitest run' }, { dir: 'apps/api', cmd: 'uv run pytest' }] })),
  '.|pnpm vitest related --run|src/a.ts ; apps/api|uv run pytest|');
t('related: two suites in one directory with no related item both run in full', show(runs(decide(ch('apps/api/app/s.py'), { shared }), { relatedItems: related.slice(0, 1), fullItems: [{ dir: 'apps/api', cmd: 'uv run pytest' }, { dir: 'apps/api', cmd: 'uv run pytest tests/contract' }] })),
  'apps/api|uv run pytest| ; apps/api|uv run pytest tests/contract|');
t('related: fewer related items than suites in a directory runs its suites in full too', show(runs(decide(ch('lib/m.py'), { shared }), { relatedItems: [{ dir: '.', cmd: 'pnpm vitest related --run' }], fullItems: [{ dir: '.', cmd: 'pnpm vitest run' }, { dir: '.', cmd: 'uv run pytest' }] })),
  '.|pnpm vitest related --run|lib/m.py ; .|pnpm vitest run| ; .|uv run pytest|');
t('related: every related item in the directory gets the file', show(runs(decide(ch('src/a.ts'), { shared }), { relatedItems: [{ dir: '.', cmd: 'pnpm vitest related --run' }, { dir: '.', cmd: 'pnpm jest --findRelatedTests' }], fullItems: [{ dir: '.', cmd: 'pnpm vitest run' }, { dir: '.', cmd: 'pnpm jest' }] })),
  '.|pnpm vitest related --run|src/a.ts ; .|pnpm jest --findRelatedTests|src/a.ts');
t('related: a file under no suite runs nothing', show(runs(decide(ch('docs/x.txt'), { shared }), { relatedItems: related.slice(0, 1), fullItems: full.slice(1) })), '');
t('full: every Unit tests item, no files', show(runs(decide(ch('pnpm-lock.yaml'), { shared }), { relatedItems: related, fullItems: full })),
  '.|pnpm turbo run test| ; apps/api|uv run pytest|');

// ---- touched workspaces no suite covers -------------------------------------------------------
const loose = (paths, opts) => uncoveredWorkspaces(decide(ch(...paths), { shared }), pkgs, opts).map((w) => `${w.dir}:${w.test ?? '-'}`).join(' ');
const webOnly = { relatedItems: [{ dir: 'apps/web', cmd: 'pnpm vitest related --run' }], fullItems: [{ dir: 'apps/web', cmd: 'pnpm test' }] };
t('DS-495 AC1 two touched workspaces: the one no item covers is named, with its test script', loose(['apps/web/src/a.ts', 'apps/admin/src/b.ts'], webOnly), 'apps/admin:vitest run');
t('DS-495 a workspace with no test script is named without one', loose(['packages/leaf/src/x.ts'], webOnly), 'packages/leaf:-');
t('DS-495 a root item with no filter covers every workspace', loose(['apps/admin/src/b.ts'], { relatedItems: [], fullItems: [{ dir: '.', cmd: 'pnpm turbo run test' }] }), '');
t('DS-495 a file outside every workspace is not a workspace', loose(['scripts/x.ts'], webOnly), '');
t('DS-495 scope full: only Unit tests items cover', uncoveredWorkspaces(decide(ch('apps/admin/src/b.ts', 'pnpm-lock.yaml'), { shared }), pkgs, { relatedItems: [{ dir: 'apps/admin', cmd: 'pnpm vitest related --run' }], fullItems: webOnly.fullItems }).map((w) => w.dir).join(' '), 'apps/admin');
t('DS-495 nothing changed names nothing', uncoveredWorkspaces(decide([], { shared }), pkgs, webOnly).length, 0);
t('packageManager: the configured row wins', packageManager(ws, 'pnpm (npm, npx forbidden)'), 'pnpm');
t('packageManager: none falls back to npm with no lockfile', packageManager(ws, 'none'), 'npm');
writeFileSync(join(ws, 'yarn.lock'), '');
t('packageManager: a root lockfile names it', packageManager(ws, null), 'yarn');
t('workspaceTestCmd: no cap with no runner shown', workspaceTestCmd('pnpm', 'node --test', '4'), 'pnpm run test');
t('workspaceTestCmd: a Vitest script takes the cap', workspaceTestCmd('pnpm', 'vitest run', '4, 2 while the spawn gate says hold'), 'pnpm run test --maxWorkers=4');
t('workspaceTestCmd: npm passes it after --', workspaceTestCmd('npm', 'jest', '2'), 'npm run test -- --maxWorkers=2');
t('workspaceTestCmd: no cap set', workspaceTestCmd('pnpm', 'jest', null), 'pnpm run test');

t('takesFiles: vitest', takesFiles('pnpm vitest related --run'), true);
t('takesFiles: a path to jest', takesFiles('node node_modules/.bin/jest --findRelatedTests'), true);
t('takesFiles: a word containing jest is not jest', takesFiles('pnpm run jester'), false);
t('takesFiles: pytest', takesFiles('uv run pytest --testmon'), false);
t('parseNameStatus: rename, untracked', JSON.stringify(parseNameStatus('M\ta.ts\nR087\told.ts\tnew.ts\n?? fresh.ts\n')),
  JSON.stringify([{ status: 'M', path: 'a.ts' }, { status: 'R', path: 'new.ts', from: 'old.ts' }, { status: 'A', path: 'fresh.ts' }]));

// ---- end to end: `desk-env test-scope` in a scratch repo ---------------------------------------
const BIN = join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs');
const repo = join(T, 'repo');
const bare = join(T, 'origin.git');
const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g('config', 'user.email', 't@example.com'); g('config', 'user.name', 'T');
mkdirSync(join(repo, 'src'));
writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
writeFileSync(join(repo, 'package.json'), '{"name":"r"}\n');
g('add', '.'); g('commit', '-qm', 'base'); g('remote', 'add', 'origin', bare); g('push', '-q', 'origin', 'main');
g('switch', '-qc', 'feat/x');
let cfgs = 0;
const cfg = (rows) => { const f = join(T, `cfg-${++cfgs}.md`); writeFileSync(f, `## 0. Repo\n\n| Field | Value |\n|---|---|\n| Default branch | \`main\` |\n\n## 4. Toolchain\n\n| Field | Value |\n|---|---|\n${rows}`); return f; };
const withRelated = cfg('| Unit tests | `pnpm test` |\n| Related tests | `pnpm vitest related --run` |\n');
const noRelated = cfg('| Unit tests | `pnpm test` |\n| Related tests | `none` |\n');
const scopeCli = (config) => spawnSync('node', [BIN, 'test-scope'], { cwd: repo, encoding: 'utf8',
  env: { ...process.env, DESK_CONFIG: config, DESK_MACHINE: join(T, 'none.md'), HOME: T, DESK_DEFAULT_BRANCH: '' } }).stdout.replace(/\n+$/, '').split('\n').join(' | ');
writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
g('commit', '-qam', 'change a');
writeFileSync(join(repo, 'src', 'b.ts'), 'export const b = 1;\n'); // untracked, still counted
t('cli: committed and untracked leaf files run related', scopeCli(withRelated),
  'scope=related | reason=2 changed file(s): no lockfile, config, shared package, deletion or rename | changed=2 | .\tpnpm vitest related --run\tsrc/a.ts src/b.ts');
t('cli: Related tests none runs Unit tests', scopeCli(noRelated), 'scope=full | reason=§4 Related tests is none or unset | changed=2 | .\tpnpm test\t');
writeFileSync(join(repo, 'package.json'), '{"name":"r","type":"module"}\n');
t('cli: an uncommitted root config change runs the full suites', scopeCli(withRelated), 'scope=full | reason=package.json is root config | changed=3 | .\tpnpm test\t');
// A turbo row, plain, behind a package manager or through a package script, is said to take no cap flag.
const NO_CAP = (cmd) => `turbo=${cmd} is a turbo run, which takes no worker cap flag: add no --maxWorkers, as with-lock.sh passes the cap to its tasks where it can`;
writeFileSync(join(repo, 'package.json'), '{"name":"r","scripts":{"test":"turbo run test","unit":"vitest run","built":"turbo run build && vitest run","all":"pnpm run test","web":"cd ../web && pnpm test"}}\n');
// Two packages beside the repo, reached by a directory flag or a cd: one's test is a turbo run, one's Vitest.
for (const [d, test] of [['front', 'turbo run test'], ['web', 'vitest run']]) { mkdirSync(join(T, d)); writeFileSync(join(T, d, 'package.json'), JSON.stringify({ scripts: { test } })); }
for (const cmd of ['pnpm cross-env CI=1 turbo test', 'npx cross-env CI=1 turbo test', 'pnpm -C ../front test', 'npm --prefix ../front test', 'turbo run test', 'pnpm turbo run test', 'pnpm test', 'turbo --cwd apps/web run test', 'dotenv -- turbo run test', 'dotenv -- pnpm turbo test', 'dotenv -- pnpm test', 'dotenv turbo test', 'pnpm run all']) {
  t(`DS-2099 AC3 cli: \`${cmd}\` is printed with the line`, scopeCli(cfg(`| Unit tests | \`${cmd}\` |\n| Related tests | \`none\` |\n`)),
    `scope=full | reason=§4 Related tests is none or unset | changed=3 | ${NO_CAP(cmd)} | .\t${cmd}\t`);
}
t('DS-2099 AC3 cli: a Jest or Vitest row is printed without it, one that builds with turbo first included', scopeCli(cfg('| Unit tests | `pnpm jest` `pnpm vitest run` `pnpm run unit` `pnpm run built` `yarn workspace @acme/turbo run test` `pnpm run web` `pnpm -C ../web test` `npm run test --workspace=web` `docker compose exec web pnpm test` |\n| Related tests | `none` |\n')),
  'scope=full | reason=§4 Related tests is none or unset | changed=3 | .\tpnpm jest\t | .\tpnpm vitest run\t | .\tpnpm run unit\t | .\tpnpm run built\t | .\tyarn workspace @acme/turbo run test\t | .\tpnpm run web\t | .\tpnpm -C ../web test\t | .\tnpm run test --workspace=web\t | .\tdocker compose exec web pnpm test\t');

// §4 Large related runs `ci`, with a Related tests command that plans its own runs (--plan): a change
// reaching more than half the suites is full-ci, whatever this module's own scope, naming the plan's
// local suites as the Unit tests command's arguments. Any other repo, or a plan that fails, is as before.
const plan = (reach, local = 'test_a.sh test_b.sh') => parsePlan(`related: a line\nreach=${reach}\ntotal=10\nreason=why\nlocal=${local}\n`);
const rel = { scope: 'related', reason: 'r', files: ['x'] };
t('DS-1588 AC1 more than half the suites is full-ci', leaveToCi(rel, plan(6)).scope, 'full-ci');
t('DS-1588 AC1 half of them is not', leaveToCi(rel, plan(5)), rel);
t('DS-1588 AC1 nor is no plan', leaveToCi(rel, parsePlan('reach=6\n')), rel);
t('DS-1588 a command whose script does not mention --plan is not asked', [plansItself('bash t.sh', () => 'x --planned'), plansItself('bash t.sh', () => null), plansItself('bash t.sh', () => '# t.sh --plan')].join(' '), 'false false true');
g('checkout', '-q', '--', 'package.json');
const toy = (body) => { mkdirSync(join(repo, 'tests'), { recursive: true }); writeFileSync(join(repo, 'tests', 'related.sh'), body); };
const planRows = (large) => cfg(`| Unit tests | \`bash tests/run.sh\` |\n| Related tests | \`bash tests/related.sh\` |\n${large}`);
const atCi = planRows('| Large related runs | `ci` |\n');
const toyPlan = (reach, local) => toy(`[ "$1" = --plan ] || exit 9\nprintf 'reach=${reach}\\ntotal=10\\nreason=why\\nlocal=${local}\\n'\n`);
const asBefore = 'scope=related | reason=3 changed file(s): no lockfile, config, shared package, deletion or rename | changed=3 | .\tbash tests/related.sh\t';
toyPlan(9, 'test_a.sh test_b.sh');
t('DS-1588 AC1 cli: at ci a change reaching most suites is full-ci, its local suites on the Unit tests command', scopeCli(atCi),
  "scope=full-ci | reason=the change reaches 9 of 10 suites (why), left to CI; the suites whose covers: line names a changed file, and any the branch changed, run here | changed=3 | .\tbash tests/run.sh\ttest_a.sh test_b.sh");
t('DS-1588 cli: at local, and with the row unset, it stays related', [scopeCli(planRows('| Large related runs | `local` |\n')), scopeCli(planRows(''))].join(' || '), `${asBefore} || ${asBefore}`);
toyPlan(9, '');
t('DS-1588 cli: with no local suite it prints no suite line', scopeCli(atCi),
  "scope=full-ci | reason=the change reaches 9 of 10 suites (why), left to CI; no suite's covers: line names a changed file, so none runs here | changed=3");
toyPlan(3, 'test_a.sh');
t('DS-1588 cli: a change reaching fewer stays related', scopeCli(atCi), asBefore);
toy('# --plan\nexit 1\n');
t('DS-1588 cli: a plan that fails leaves the scope as it was', scopeCli(atCi), asBefore);
toyPlan(9, 'test_a.sh');
writeFileSync(join(repo, 'package.json'), '{"name":"r","type":"module"}\n');
t('DS-1588 AC1 cli: a change that would run the full suites is full-ci too', scopeCli(atCi).split(' | ')[0], 'scope=full-ci');

// A monorepo whose suites cover apps/web only; apps/portal has a test script and no suite of its own.
const mono = join(T, 'mono');
const m = (...a) => execFileSync('git', ['-C', mono, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const put = (p, body) => { mkdirSync(dirname(join(mono, p)), { recursive: true }); writeFileSync(join(mono, p), body); };
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(T, 'mono.git')]);
execFileSync('git', ['init', '-q', '-b', 'main', mono]);
m('config', 'user.email', 't@example.com'); m('config', 'user.name', 'T');
put('pnpm-workspace.yaml', 'packages:\n  - apps/*\n');
put('pnpm-lock.yaml', 'lockfileVersion: 9\n');
put('apps/web/package.json', '{"name":"web","scripts":{"test":"vitest run"}}\n');
put('apps/web/src/a.ts', 'export const a = 1;\n');
put('apps/portal/package.json', '{"name":"portal","scripts":{"test":"vitest run"}}\n');
put('apps/portal/src/main.tsx', 'export const App = () => null;\n');
m('add', '.'); m('commit', '-qm', 'base'); m('remote', 'add', 'origin', join(T, 'mono.git')); m('push', '-q', 'origin', 'main');
m('switch', '-qc', 'feat/portal');
const monoCfg = join(T, 'cfg-mono.md');
writeFileSync(monoCfg, readFileSync(cfg('| Package manager | `pnpm` |\n| Unit tests | `apps/web: pnpm test` |\n| Related tests | `apps/web: pnpm vitest related --run` |\n'), 'utf8')
  + '\n## 3b. Cost and autonomy\n\n| Field | Recommended | Your setting |\n|---|---|---|\n| Test worker cap under the test lock | `4` | `3` |\n');
const monoCli = () => spawnSync('node', [BIN, 'test-scope'], { cwd: mono, encoding: 'utf8',
  env: { ...process.env, DESK_CONFIG: monoCfg, DESK_MACHINE: join(T, 'none.md'), HOME: T, DESK_DEFAULT_BRANCH: '' } }).stdout.replace(/\n+$/, '').split('\n');
put('apps/web/src/a.ts', 'export const a = 2;\n');
put('apps/portal/src/main.tsx', 'export const App = () => 1;\n');
m('commit', '-qam', 'touch two workspaces');
t('DS-495 AC1 cli: a second touched workspace no item covers runs its test script too', monoCli().join(' | '),
  'scope=related | reason=2 changed file(s): no lockfile, config, shared package, deletion or rename | changed=2 | workspace=apps/portal (portal) has a changed file no §4 Related or Unit tests item covers, so its suite line runs its package.json test script (vitest run) there; workspace-test caps it, so add no --maxWorkers | apps/web\tpnpm vitest related --run\tsrc/a.ts | .\tdesk-env workspace-test apps/portal\t');
put('pnpm-lock.yaml', 'lockfileVersion: 9\n# admin\n');
put('apps/admin/package.json', '{"name":"admin","scripts":{"test":"jest"}}\n');
put('apps/admin/src/x.ts', 'export const x = 1;\n');
put('apps/docs/package.json', '{"name":"docs"}\n');
t('DS-495 AC2+AC3 cli: a new workspace runs its test script; one with none is named UNCOVERED', monoCli().join(' | '),
  'scope=full | reason=pnpm-lock.yaml is a lockfile | changed=6 | workspace=apps/admin (admin) has a changed file no §4 Related or Unit tests item covers, so its suite line runs its package.json test script (jest) there; workspace-test caps it, so add no --maxWorkers'
  + ' | workspace=apps/portal (portal) has a changed file no §4 Related or Unit tests item covers, so its suite line runs its package.json test script (vitest run) there; workspace-test caps it, so add no --maxWorkers'
  + ' | apps/web\tpnpm test\t | .\tdesk-env workspace-test apps/admin\t | .\tdesk-env workspace-test apps/portal\t'
  + ' | UNCOVERED\tapps/docs (docs)\thas a changed file no §4 Related or Unit tests item covers and no package.json test script: nothing ran for it, so the PR\'s Testing names it untested and never says its tests passed');

// `desk-env workspace-test`, against a stub pnpm: the uncommitted apps/admin (a workspace the branch adds,
// after any worker spawned) runs in its directory, capped; a failing script fails the command; a directory
// that is no workspace package, or one with no test script, runs nothing.
const stubBin = join(T, 'stub-path');
mkdirSync(stubBin, { recursive: true });
writeFileSync(join(stubBin, 'pnpm'), '#!/bin/sh\necho "pnpm $* in ${PWD##*/}"\ngrep -q failing package.json && exit 1\nexit 0\n', { mode: 0o755 });
const wsTest = (dir) => { const r = spawnSync('node', [BIN, 'workspace-test', dir], { cwd: mono, encoding: 'utf8',
  env: { ...process.env, DESK_CONFIG: monoCfg, DESK_MACHINE: join(T, 'none.md'), HOME: T, PATH: `${stubBin}:${process.env.PATH}` } });
  return `${r.status}: ${`${r.stdout}${r.stderr}`.trim().split('\n').join(' | ')}`; };
t('DS-495 AC2 workspace-test: a workspace added on the branch runs in its directory, capped', wsTest('apps/admin'),
  '0: pnpm run test --maxWorkers=3 in admin | PASS apps/admin: pnpm run test --maxWorkers=3 (exit 0)');
put('apps/admin/package.json', '{"name":"admin","scripts":{"test":"jest --failing"}}\n');
// Compared as a boolean: the suite runner reads the word for a failed check anywhere in this output.
t('DS-495 AC3 workspace-test: a failing test script exits 1 with its failed line, never PASS', wsTest('./apps/admin/')
  === '1: pnpm run test --maxWorkers=3 in admin | FAIL apps/admin: pnpm run test --maxWorkers=3 (exit 1)', true);
t('DS-495 workspace-test: no test script runs nothing', wsTest('apps/docs'), '2: desk-env workspace-test: apps/docs has no package.json test script');
t('DS-495 workspace-test: a directory that is no workspace package runs nothing', wsTest('../mono.git').startsWith('2: desk-env workspace-test: ../mono.git is not a workspace package'), true);

// ---- a root row's workspace filter --------------------------------------------------------------
const fpkgs = [['apps/web', 'web'], ['apps/admin', '@acme/admin'], ['packages/ui', '@acme/ui'], ['packages/x/core', '@acme/core']].map(([dir, name]) => ({ dir, name, deps: [] }));
const keeps = (cmd, scripts) => { const f = rowFilters(cmd, scripts); if (!f) return 'all'; const s = f.filters ? selected(f, fpkgs, 'root') : f; return s.kept ? [...s.kept].sort().join(' ') || 'none' : `unread ${s.unread}`; };
for (const [cmd, want, scripts] of [
  ['bun run --filter web test', 'apps/web'],
  ['bun --filter=web test', 'apps/web'],
  ["pnpm -F '@acme/*' test", 'apps/admin packages/ui packages/x/core'],
  ['pnpm --filter ./packages/* run test', 'packages/ui'],
  ['pnpm --filter {packages/ui} test', 'unread {packages/ui}'],
  ['pnpm --filter {./packages/**} test', 'packages/ui packages/x/core'],
  ['pnpm --filter admin test', 'apps/admin'],
  ['turbo run test --filter=admin', 'unread admin'],
  ['pnpm turbo run test --filter=web --filter=@acme/ui', 'apps/web packages/ui'],
  ['npx turbo run test --filter "!@acme/*"', 'apps/web'],
  ['pnpm --filter web exec turbo run test', 'apps/web'],
  ['turbo run test --filter=!./apps/admin --filter=./apps/*', 'apps/web'],
  ['pnpm --filter !web --filter ./apps/* test', 'unread !web ./apps/*'],
  ['pnpm --filter root test', '.'],
  ['turbo run test --filter=web...', 'unread web...'],
  ['turbo run test --filter=[HEAD^1]', 'unread [HEAD^1]'],
  ['pnpm --filter-prod web test', 'unread --filter-prod'],
  ["bun run --filter '*' test", 'unread *'],
  ['turbo run test && pnpm --filter web lint', 'unread turbo run test && pnpm --filter web lint'],
  ['turbo run test -- --filter=web', 'all'],
  ['pnpm turbo run test', 'all'],
  ['dotnet test --filter web', 'all'],
  ['bun run test', 'apps/web', { test: 'turbo run test --filter=!@acme/*' }],
  ['pnpm test --filter=web', 'apps/web', { test: 'turbo run test' }],
  ['npm test -- --filter=web', 'apps/web', { test: 'turbo run test' }],
  ['bun test', 'all', { test: 'turbo run test --filter=web' }],
  ['pnpm test', 'all', { test: 'pnpm test' }],
  ['pnpm dlx turbo@latest run test --filter=web', 'unread pnpm dlx turbo@latest run test --filter=web'],
  ['pnpm --workspace-concurrency 1 --filter web test', 'unread pnpm --workspace-concurrency 1 --filter web test'],
  ['pnpm --reporter append-only test', 'unread pnpm --reporter append-only test', { test: 'turbo run test --filter=web' }],
  ['pnpm dotenv -e .env -- turbo run test --filter=web', 'unread pnpm dotenv -e .env -- turbo run test --filter=web'],
  ['dotenv -- pnpm test:web', 'unread dotenv -- pnpm test:web', { 'test:web': 'pnpm --filter web test' }],
  ['concurrently "pnpm test:web"', 'unread concurrently "pnpm test:web"', { 'test:web': 'pnpm --filter web test' }],
  ['pnpm test', 'unread pnpm run test:web && pnpm run test:ui', { test: 'pnpm run test:web && pnpm run test:ui', 'test:web': 'pnpm --filter web test', 'test:ui': 'pnpm --filter ui test' }],
  ['pnpm test', 'all', { test: 'pnpm build && vitest run', build: 'turbo run build' }],
  ['pnpm test', 'unread run-s test:web test:ui', { test: 'run-s test:web test:ui', 'test:web': 'pnpm --filter web test', 'test:ui': 'pnpm --filter ui test' }],
  ['pnpm run-p test:*', 'unread pnpm run-p test:*', { 'test:web': 'pnpm --filter web test' }],
  ['concurrently "npm:test:web"', 'unread concurrently "npm:test:web"', { 'test:web': 'pnpm --filter web test' }],
  ['concurrently "pnpm:test:*"', 'unread concurrently "pnpm:test:*"', { 'test:web': 'pnpm --filter web test' }],
  ['pnpm run "/^test:(web|ui)$/"', 'unread pnpm run "/^test:(web|ui)$/"', { 'test:web': 'pnpm --filter web test' }],
  ['run-s lint test:unit', 'all', { lint: 'eslint .', 'test:unit': 'vitest run', dev: 'pnpm --filter web dev' }],
  ['pnpm vitest run', 'all'],
  ['bun run test -- --filter=web', 'unread bun run test -- --filter=web', { test: 'turbo run test' }],
]) t(`DS-2095 what a filter keeps: ${cmd}`, keeps(cmd, scripts), want);

// A repo whose root rows leave packages out: core has a test script, bare has none, and web, which the
// rows cover, depends on lib through mid. Each case starts from the same commit.
const filt = join(T, 'filt');
const fg = (...a) => execFileSync('git', ['-C', filt, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const fput = (p, body) => { mkdirSync(dirname(join(filt, p)), { recursive: true }); writeFileSync(join(filt, p), body); };
execFileSync('git', ['init', '-q', '-b', 'main', filt]);
fg('config', 'user.email', 't@example.com'); fg('config', 'user.name', 'T');
fput('package.json', '{"name":"root","workspaces":["apps/*","packages/*"]}\n');
fput('src/a.ts', '1\n');
for (const [dir, body] of [['apps/web', { name: 'web', dependencies: { mid: '*' } }], ['packages/mid', { name: 'mid', dependencies: { lib: '*' } }], ['packages/lib', { name: 'lib', scripts: { test: 'vitest run' } }],
  ['packages/core', { name: 'core', scripts: { test: 'vitest run' } }], ['packages/bare', { name: 'bare' }]]) { fput(`${dir}/package.json`, JSON.stringify(body)); fput(`${dir}/src/a.ts`, '1\n'); }
fg('add', '.'); fg('commit', '-qm', 'base'); fg('update-ref', 'refs/remotes/origin/main', 'HEAD');
const fcli = (cmd, rows, touch, ...flags) => {
  fg('reset', '-q', '--hard'); fg('clean', '-qfd');
  touch();
  return spawnSync('node', [BIN, cmd, ...flags], { cwd: filt, encoding: 'utf8', env: { ...process.env, DESK_CONFIG: cfg(rows), DESK_MACHINE: join(T, 'none.md'), HOME: T, DESK_DEFAULT_BRANCH: '' } })
    .stdout.replace(/\n+$/, '').split('\n').filter((l) => !/^(reason|changed|workspace|turbo)=/.test(l)).join(' | ');
};
const edit = (...dirs) => () => { for (const d of dirs) fput(`${d}/src/a.ts`, '2\n'); };
const ROOT = 'bun run --filter web test';
const testRow = `| Package manager | \`bun\` |\n| Unit tests | \`${ROOT}\` |\n`;
const relRow = `${testRow}| Related tests | \`apps/web: bunx vitest related --run\` |\n`;
const own = (d) => `.\tdesk-env workspace-test packages/${d}\t`;
t('DS-2095 AC1+AC2 a change only in a left-out workspace runs its own script, not the root row', fcli('test-scope', testRow, edit('packages/core')), `scope=full | ${own('core')}`);
t('DS-2095 AC1+AC2 the same with scope related', fcli('test-scope', relRow, edit('packages/core')), `scope=related | ${own('core')}`);
t('DS-2095 AC1 a file deleted there does not bring the root row back', fcli('test-scope', relRow, () => rmSync(join(filt, 'packages/core/src/a.ts'))), `scope=full | ${own('core')}`);
t('DS-2095 a file moved out of a covered workspace keeps the root row', fcli('test-scope', testRow, () => fg('mv', 'apps/web/src/a.ts', 'packages/core/src/b.ts')), `scope=full | .\t${ROOT}\t | ${own('core')}`);
t('DS-2095 AC3 with no test script it is named UNCOVERED', fcli('test-scope', testRow, edit('packages/bare')).split('\t').slice(0, 2).join(' '), 'scope=full | UNCOVERED packages/bare (bare)');
t('DS-2095 AC4 a change in both runs both', fcli('test-scope', testRow, edit('apps/web', 'packages/core')), `scope=full | .\t${ROOT}\t | ${own('core')}`);
t('DS-2095 AC4 a root file and that workspace, scope related', fcli('test-scope', `${testRow}| Related tests | \`${ROOT}:related\` |\n`, edit('.', 'packages/core')), `scope=related | .\t${ROOT}:related\t | ${own('core')}`);
t('DS-2095 a left-out package a covered one depends on, through another, keeps the root row too', fcli('test-scope', testRow, edit('packages/lib')), `scope=full | .\t${ROOT}\t | ${own('lib')}`);
t('DS-2095 AC5 a root row with no filter is offered as before', fcli('test-scope', '| Unit tests | `bun run test` |\n', edit('packages/core')), 'scope=full | .\tbun run test\t');
const unknown = (cmd, f, ws) => `UNKNOWN\t${cmd}\tits filter could not be read (${f}), so whether it covers ${ws} is unknown: the PR's Testing says so, and never says it covered them`;
const ODD = 'turbo run test --filter=web...';
t('DS-2095 AC7 a filter desk cannot read: the row runs, its coverage said to be unknown', fcli('test-scope', `| Unit tests | \`${ODD}\` |\n`, edit('packages/core')), `scope=full | .\t${ODD}\t | ${unknown(ODD, 'web...', 'packages/core')}`);
t('DS-2095 AC4 a file moved out of a left-out workspace runs both', fcli('test-scope', testRow, () => fg('mv', 'packages/core/src/a.ts', 'apps/web/src/b.ts')), `scope=full | .\t${ROOT}\t | ${own('core')}`);
// The base commit with another root package.json, then an edit.
const listed = (extra, ...dirs) => () => { fput('package.json', JSON.stringify({ name: 'root', workspaces: ['apps/*', 'packages/*'], ...extra })); fg('commit', '-qam', 'root'); fg('update-ref', 'refs/remotes/origin/main', 'HEAD'); edit(...dirs)(); };
t('DS-2095 a workspace list naming the root: a root file still runs the filtered row', fcli('test-scope', testRow, listed({ workspaces: ['.', 'apps/*', 'packages/*'] }, '.')), `scope=full | .\t${ROOT}\t`);
t('DS-2095 a row filtered to the root package keeps running for a workspace the root depends on', fcli('test-scope', '| Unit tests | `bun run --filter root test` |\n', listed({ dependencies: { core: '*' } }, 'packages/core')), `scope=full | .\tbun run --filter root test\t | ${own('core')}`);
t('DS-2095 AC7 a workspace glob desk cannot read leaves the filtered row unknown', fcli('test-scope', testRow, listed({ workspaces: ['apps/*', 'packages/!(legacy)'] }, 'packages/core')), `scope=full | .\t${ROOT}\t | ${unknown(ROOT, 'web, with a workspace glob desk cannot read', 'packages/core/src')}`);
fcli('test-scope', testRow, listed({}));
t('DS-2095 AC7 no workspace changed, nothing is unknown', fcli('test-scope', `| Unit tests | \`${ODD}\` |\n`, edit('.')), `scope=full | .\t${ODD}\t`);

const LINT = 'turbo run lint --filter=web';
const lintRow = (cmd, rel = '') => `| Lint | \`${cmd}\` |\n${rel}`;
const REL = '| Related lint | `apps/web: bunx eslint` |\n';
const skip = (n, files) => `skipped=${n} (covered by no Lint item, or a kind its linter does not read: ${files})`;
for (const [how, rows, flags, scoped] of [['Related lint unset', lintRow(LINT), [], 'full'], ['scope related', lintRow(LINT, REL), [], 'related'], ['--push', lintRow(LINT, REL), ['--push'], 'full']]) {
  t(`DS-2095 AC6 ${how}: a change only in a left-out workspace is skipped, not linted by the root row`, fcli('lint-scope', rows, edit('packages/core'), ...flags), `scope=${scoped} | ${skip(1, 'packages/core/src/a.ts')}`);
}
t('DS-2095 AC6 a mixed change keeps the root row and names the file it leaves out', fcli('lint-scope', lintRow(LINT), edit('apps/web', 'packages/core')), `scope=full | ${skip(1, 'packages/core/src/a.ts')} | .\t${LINT}\t`);
t('DS-2095 AC5 a root lint row with no filter runs as before', fcli('lint-scope', lintRow('turbo run lint'), edit('packages/core')), 'scope=full | skipped=0 | .\tturbo run lint\t');
t('DS-2095 AC7 a lint filter desk cannot read', fcli('lint-scope', lintRow(`${LINT}...`), edit('packages/core')), `scope=full | skipped=0 | .\t${LINT}...\t | ${unknown(`${LINT}...`, 'web...', 'packages/core')}`);

// ---- `desk-env mem status` ----------------------------------------------------------------------
// A profile written while desk had a CI runner still holds its reservation row, which nothing reads.
const profile = join(T, 'machine.md');
writeFileSync(profile, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `runner-memory-reserved-gb` | `24` | the runner VM memory |\n');
// WSL prints a second line, the reclaim's state (desk-env isWSL), so each check pins §2 "Running on
// WSL?" and passes on any host: `no` holds the one memory line, `yes` adds the reclaim line.
const wslCfg = (v) => { const f = join(T, `wsl-${v}.md`); writeFileSync(f, readFileSync(noRelated, 'utf8') + `\n## 2. Paths on your machine\n\n| Field | Value |\n|---|---|\n| Running on WSL? | \`${v}\` |\n`); return f; };
const mem = (machine, wsl = 'no') => spawnSync('node', [BIN, 'mem', 'status'], { encoding: 'utf8',
  env: { ...process.env, DESK_CONFIG: wslCfg(wsl), DESK_MACHINE: machine, HOME: T } }).stdout.trim();
t('mem status: an old profile\'s runner reservation holds nothing back', /^vmmem=\S+ avail=\S+ rss=\S+$/.test(mem(profile)), true);
t('mem status: no profile', /^vmmem=\S+ avail=\S+ rss=\S+$/.test(mem(join(T, 'none.md'))), true);
t('DS-1371 mem status: off WSL, the memory line alone', /^vmmem=\S+ avail=\S+ rss=\S+$/.test(mem(profile, 'no')), true);
t('DS-1371 mem status: on WSL, the memory line then the reclaim line', /^vmmem=\S+ avail=\S+ rss=\S+\nreclaim: (on|off)\b.*; last run: never$/.test(mem(profile, 'yes')), true);

rmSync(T, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : 'all test-scope checks passed');
process.exit(fails ? 1 : 0);
