// suite: base checks before a push, CI's four checks of a pull request against its base
// layer: L2
// covers: .github/workflows/tests.yml .github/desk-ci.yml
// tests/base_checks.mjs through `tests/static_checks.mjs --only base`, on a scratch clone holding the real
// guards, with a throwaway origin and a fake gh: a branch that breaks each check is refused naming it and its
// fix, the base compared with is the pull request's, the batch's or origin's default, and the branch is read
// merged into it. Then that CI's steps, the list a rerun cannot change and these checks name the same four.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCiConfig } from '../desk/bin/desk-ci.mjs';
import { importClosure } from '../desk/bin/import-closure.mjs';
import { FLOWS, sourceParts } from '../desk/bin/promises.mjs';
import { jobSteps, parseWorkflow } from '../desk/bin/workflow-yaml.mjs';
import { BASE_CHECKS } from './base_checks.mjs';
import { BASELINE_PATH as DEAD } from './dead_code.mjs';
import { BASELINE_PATH as PROSE } from './prose_baseline_guard.mjs';
import { scratch } from './scratch.mjs';
import { COUNTS_PATH } from './script_line_counts.mjs';
import { wantsBase } from './static_checks.mjs';

let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const R = join(dirname(fileURLToPath(import.meta.url)), '..');
const T = scratch('desk-base-checks-test-');
const W = join(T, 'work'), BIN = join(T, 'bin'), HOME = join(T, 'home');
for (const d of [W, BIN, HOME]) mkdirSync(d);

// The fake gh answers `pr list` with gh.json through the -q filter it was given, and fails where there is none.
writeFileSync(join(BIN, 'gh'), `#!/bin/sh\nfor a; do [ "$p" = -q ] && q=$a; p=$a; done\nexec jq -r "$q" "${join(T, 'gh.json')}"\n`);
chmodSync(join(BIN, 'gh'), 0o755);
const openPrs = (prs) => writeFileSync(join(T, 'gh.json'), JSON.stringify(prs));
const QUEUE = join(T, 'queue.json');
const env = { PATH: `${BIN}:${process.env.PATH}`, HOME, TMPDIR: T, DESK_HOME: join(HOME, 'desk'), DESK_QUEUE: QUEUE, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (...a) => execFileSync('git', a, { cwd: W, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env }).trim();
const check = (extra = {}) => spawnSync(process.execPath, [join(R, 'tests/static_checks.mjs'), '--only', 'base', '--root', W], { cwd: W, encoding: 'utf8', env: { ...env, ...extra } });
const said = (r) => r.stdout.split('\n')[0];
const failed = (r) => [...new Set(r.stdout.split('\n').slice(1).map((l) => /^([a-z-]+): /.exec(l)?.[1]).filter(Boolean))];

// The real guards with what they import, the JSON those modules read and the docs the promise rows quote,
// one script held to its count, and two small baselines.
const P = 'desk/bin/held.mjs';
const put = (path, text) => { mkdirSync(dirname(join(W, path)), { recursive: true }); writeFileSync(join(W, path), text); };
const here = (path) => { try { return readFileSync(join(R, path), 'utf8'); } catch { return ''; } };
const modules = BASE_CHECKS.flatMap((c) => importClosure(c.script, here));
// A JSON file kept beside a module that names it, which the module may read as it loads (model-windows.mjs).
const data = modules.flatMap((p) => [...here(p).matchAll(/'(?:\.\/)?([\w-]+\.json)'/g)].map((m) => join(dirname(p), m[1]))).filter(here);
for (const p of new Set([...modules, ...data, ...FLOWS.map((f) => sourceParts(f.source).doc)])) put(p, here(p));
const lines = (n, w = 'x') => Array.from({ length: n }, (_, i) => `// ${w} ${i}\n`).join('');
const counts = (n) => put(COUNTS_PATH, JSON.stringify({ mode: 'fail', counts: { [P]: n } }));
const prose = (...values) => put(PROSE, JSON.stringify(values.map((value) => ({ file: 'skills/a/SKILL.md', kind: 'subcommand', value, context: value }))));
const commit = (m) => { git('add', '-A'); git('commit', '-qm', m); };
counts(500);
put(P, lines(490));
prose('one', 'two');
put(DEAD, JSON.stringify([{ file: 'desk/bin/a.mjs', kind: 'module' }]));
execFileSync('git', ['init', '-q', '--bare', join(T, 'origin.git')], { env });
git('init', '-q', '-b', 'main');
commit('main');
git('remote', 'add', 'origin', join(T, 'origin.git'));
git('push', '-q', 'origin', 'main');
const branch = (name, from) => git('checkout', '-q', '-b', name, from);

// ---- AC1: each check, refused by name with its fix --------------------------------------------------
openPrs([]);
branch('feat/clean', 'origin/main');
put('notes', 'x\n');
commit('clean');
const clean = check();
t('a branch that breaks none passes, saying the base it was compared with', [clean.status, said(clean)], [0, "base checks: compared with main (origin's default branch)"]);

branch('feat/broken', 'origin/main');
put(P, lines(504));
prose('one', 'two', 'three');
put(DEAD, JSON.stringify([{ file: 'desk/bin/a.mjs', kind: 'module' }, { file: 'desk/bin/b.mjs', kind: 'module' }]));
put('docs/guide/zz-new.md', '# New\n\nThe supervisor repaints the shed every 9 minutes.\n');
commit('breaks all four');
const broken = check();
t('AC1 a branch that breaks all four is refused, naming each', [broken.status, failed(broken).sort()], [1, BASE_CHECKS.map((c) => c.name).sort()]);
t('AC1 with what is wrong', [
  `line-counts: error: ${P} is 504 lines, over its recorded 500`,
  `prose-baseline: ${PROSE} gains an entry: skills/a/SKILL.md: subcommand three`,
  `dead-baseline: ${DEAD} gains an entry: module desk/bin/b.mjs`,
  'promises: docs/guide/zz-new.md: a new promise with no flow registry row: "The supervisor repaints the shed every 9 minutes."',
].filter((l) => !broken.stdout.includes(l)), []);
t('AC1 and how to fix it, said once', [
  'new code goes in a module under desk/bin/pass/ or beside the script',
  'prose-baseline: The prose baseline only shrinks: fix each reference, ',
  'dead-baseline: The dead-code baseline only shrinks: delete the module or export, ',
  'promises: Add a row to FLOWS in desk/bin/promises.mjs for each new promise, ',
].map((l) => broken.stdout.split(l).length - 1), [1, 1, 1, 1]);
t('AC1 and the last line names each, with no count of its lines', /^static checks: prose-baseline, line-counts, dead-baseline, promises failed, in /m.test(broken.stdout), true);

branch('feat/uncommitted', 'origin/main');
put(P, lines(503));
const dirty = check();
t('an uncommitted edit to a tracked file is read too', [dirty.status, failed(dirty)], [1, ['line-counts']]);
t('and left as it was, with nothing on the stash list', [git('status', '--porcelain'), git('stash', 'list')], [`M ${P}`, '']);
git('checkout', '-q', '--', P);

// ---- AC2: a branch into a feature branch is compared with that branch --------------------------------
branch('feat/base', 'origin/main');
counts(520);
put(P, lines(520));
commit('the feature base, over main');
git('push', '-q', 'origin', 'feat/base');
branch('feat/child', 'origin/feat/base');
put('notes', 'child\n');
commit('child');
t('compared with main, the feature branch\'s own growth would refuse it', [check().status, failed(check())], [1, ['line-counts']]);
openPrs([{ number: 12, baseRefName: 'feat/base' }]);
const byPr = check();
t('AC2 its open pull request\'s base is the one used', [byPr.status, said(byPr)], [0, 'base checks: compared with feat/base (the base of PR #12)']);
t('AC2 ahead of the batch\'s', said(check({ DESK_DEFAULT_BRANCH: 'main' })), 'base checks: compared with feat/base (the base of PR #12)');
openPrs([]);
const byEnv = check({ DESK_DEFAULT_BRANCH: 'feat/base' });
t('AC2 on a first push, the base its worker was given', [byEnv.status, said(byEnv)], [0, 'base checks: compared with feat/base (the base desk recorded for its batch)']);
writeFileSync(QUEUE, JSON.stringify({ base: 'feat/base', tickets: { 'T-1': { key: 'T-1', branch: 'feat/child' } } }));
const byQueue = check();
t('AC2 or, outside a worker, the base of the batch holding its ticket', [byQueue.status, said(byQueue)], [0, 'base checks: compared with feat/base (the base desk recorded for its batch)']);
writeFileSync(QUEUE, JSON.stringify({ base: 'feat/base', tickets: { 'T-1': { key: 'T-1', branch: 'feat/other' } } }));
t('a batch holding no ticket on this branch names no base for it', said(check()), "base checks: compared with main (origin's default branch)");
put('notes', 'child 2\n');
put(P, lines(521));
commit('grows past the feature base');
openPrs([{ number: 12, baseRefName: 'feat/base' }]);
t('AC2 and growth past the feature branch is refused', [check().status, check().stdout.includes(`line-counts: error: ${P} is 521 lines, over its recorded 520`)], [1, true]);

// ---- a base that has moved on: read as CI reads the merge ----------------------------------------------
openPrs([]);
branch('feat/behind', 'origin/main');
put('notes', 'behind\n');
commit('behind');
branch('feat/adds', 'origin/main');
put(P, `${lines(8, 'mine')}${lines(490)}`);
commit('within its count, on the main it left');
branch('moved', 'origin/main');
prose('one');
put(P, `${lines(490)}${lines(6, 'theirs')}`);
commit('main drops a baseline entry and grows within its count');
git('push', '-q', 'origin', 'moved:main');
git('checkout', '-q', 'feat/behind');
t('an entry the base has dropped since the branch left it is not the branch\'s', check().status, 0);
git('checkout', '-q', 'feat/adds');
t('growth over the count only once merged with the base is refused, as CI refuses it', check().stdout.includes(`line-counts: error: ${P} is 504 lines, over its recorded 500`), true);
branch('feat/conflicts', 'feat/clean');
prose('one', 'two', 'four');
commit('changes what main changed');
const conflicts = check();
t('a branch in conflict with its base is compared with where it left it, and says so',
  [conflicts.status, failed(conflicts), /does not merge cleanly into its base, so it is compared with [0-9a-f]{9}, where it left it/.test(said(conflicts))], [1, ['prose-baseline'], true]);

// ---- what cannot be read is said -----------------------------------------------------------------------
git('checkout', '-q', 'feat/behind');
writeFileSync(join(BIN, 'gh'), '#!/bin/sh\nexit 1\n');
t('gh failing falls back to the next base, and says so', said(check()), "base checks: compared with main (origin's default branch); gh could not say whether the branch has an open pull request");
const none = check({ DESK_DEFAULT_BRANCH: 'feat/gone' });
t('with no such base on origin the checks say they did not run', [none.status, said(none)], [0, 'base checks: NOT RUN, since origin has no feat/gone to compare with (the base desk recorded for its batch); CI runs them']);

// ---- when they run: a whole run outside CI, or by name -------------------------------------------------
t('they run on a whole run of the checkout, or by name', [wantsBase(null, null, {}), wantsBase(['base'], '/x', { CI: 'true' })], [true, true]);
t('not in CI, which runs them as steps, on another tree, or where other checks are named',
  [wantsBase(null, null, { CI: 'true' }), wantsBase(null, null, { GITHUB_ACTIONS: 'true' }), wantsBase(null, '/x', {}), wantsBase(['dates'], null, {})], [false, false, false, false]);

// ---- one list of four: CI's steps, the steps no rerun changes, and these -------------------------------
const plan = parseWorkflow(readFileSync(join(R, '.github/workflows/tests.yml'), 'utf8')).jobs.find((j) => j.id === 'plan');
const ci = jobSteps(plan).filter((s) => / --base HEAD\^1$/.test(s.run?.value ?? '')).map((s) => [s.name.value, s.run.value]);
t('each check CI makes against the base runs here, by the same script', BASE_CHECKS.map((c) => [c.step, `node ${c.script} --base HEAD^1`]), ci);
t('and .github/desk-ci.yml lists each as a step no rerun changes', parseCiConfig(readFileSync(join(R, '.github/desk-ci.yml'), 'utf8')).noRerunSteps, ci.map(([name]) => name));

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
