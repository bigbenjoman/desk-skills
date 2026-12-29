// suite: worker lint scope and the whole-package lint drift line
// layer: L2
// claims: imports (repo file names below are test data, not what this suite runs)
// What a worker lints (§4 Related lint on its changed files, or §4 Lint in full), `desk-env lint-scope`
// in a scratch repo, and drift's FULLLINT proposal for a Lint item that runs ESLint over a whole package.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareRun, counts, entryFor, lintPlan } from '../desk/bin/baseline.mjs';
import { forPush, isFlatConfig, lintRuns, lintable, wholeLint } from '../desk/bin/lint-scope.mjs';
import { parseNameStatus } from '../desk/bin/test-scope.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${got}${ok ? '' : ` (want ${want})`}`); };
const T = scratch('desk-lint-scope-');

// ---- the selection, on fixture diffs ------------------------------------------------------------
const WEB = 'packages/web';
const relatedItems = [{ dir: WEB, cmd: 'bunx eslint --max-warnings=0' }];
const fullItems = [{ dir: WEB, cmd: 'bun run lint' }];
const show = (d) => `${d.scope} | ${d.runs.map((r) => `${r.dir}: ${r.cmd} [${r.files.join(' ')}]`).join(' ; ')} | skipped ${d.skipped.join(' ')}`;
const pick = (text, items = { relatedItems, fullItems }) => show(lintRuns(parseNameStatus(text), items));

t('AC4 changed files under the package are linted, relative to its directory',
  pick('M\tpackages/web/src/a.ts\nA\tpackages/web/src/b.tsx\n'), 'related | packages/web: bunx eslint --max-warnings=0 [src/a.ts src/b.tsx] | skipped ');
t('AC4 a renamed file is linted at its new path',
  pick('R091\tpackages/web/src/old.ts\tpackages/web/src/new.ts\n'), 'related | packages/web: bunx eslint --max-warnings=0 [src/new.ts] | skipped ');
t('AC4 a deleted file is not linted',
  pick('D\tpackages/web/src/gone.ts\nM\tpackages/web/src/a.ts\n'), 'related | packages/web: bunx eslint --max-warnings=0 [src/a.ts] | skipped ');
t('AC4 only deletions lint nothing', pick('D\tpackages/web/src/gone.ts\n'), 'related |  | skipped ');
t('AC4 files outside the package are skipped',
  pick('M\tpackages/api/src/x.ts\nM\tdocs/guide.md\nM\tpackages/web/src/a.ts\n'),
  'related | packages/web: bunx eslint --max-warnings=0 [src/a.ts] | skipped packages/api/src/x.ts docs/guide.md');
t('a file the linter does not read is skipped, so ESLint is never handed a stylesheet',
  pick('M\tpackages/web/src/a.css\nM\tpackages/web/README.md\n'), 'related |  | skipped packages/web/src/a.css packages/web/README.md');
t('untracked files count', pick('?? packages/web/src/fresh.ts\n'), 'related | packages/web: bunx eslint --max-warnings=0 [src/fresh.ts] | skipped ');
t('nothing changed lints nothing', pick(''), 'none |  | skipped ');
t('with no Related lint item, Lint runs in full', pick('M\tpackages/web/src/a.ts\n', { relatedItems: [], fullItems }), 'full | packages/web: bun run lint [] | skipped ');
t('a lint config change runs Lint in full', pick('M\tpackages/web/eslint.config.mjs\nM\tpackages/web/src/a.ts\n'), 'full | packages/web: bun run lint [] | skipped ');
t('a legacy .eslintrc change runs Lint in full', lintRuns(parseNameStatus('M\tpackages/web/.eslintrc.json\n'), { relatedItems, fullItems }).reason,
  'packages/web/.eslintrc.json is lint, test or build config');
t('a lockfile change runs Lint in full', lintRuns(parseNameStatus('M\tbun.lock\n'), { relatedItems, fullItems }).reason, 'bun.lock is a lockfile');
t('a config file renamed away runs Lint in full', pick('R100\tpackages/web/tsconfig.json\tpackages/web/tsconfig.base.json\n'), 'full | packages/web: bun run lint [] | skipped ');
t('a deleted lint config runs Lint in full', pick('D\tpackages/web/eslint.config.mjs\n'), 'full | packages/web: bun run lint [] | skipped ');
t('a directory with a Lint item and no Related lint item runs its Lint in full',
  pick('M\tpackages/web/src/a.ts\nM\tpackages/api/src/x.ts\n', { relatedItems, fullItems: [...fullItems, { dir: 'packages/api', cmd: 'pnpm lint' }] }),
  'related | packages/web: bunx eslint --max-warnings=0 [src/a.ts] ; packages/api: pnpm lint [] | skipped ');
t('lintable: ESLint reads scripts, stylelint styles, ruff Python, an unknown linter everything',
  [lintable('bunx eslint', 'a.mts'), lintable('bunx eslint', 'a.scss'), lintable('pnpm stylelint', 'a.scss'), lintable('uv run ruff check', 'a.py'), lintable('make lint-files', 'a.go')].join(' '),
  'true false true true true');

// ---- `desk-env baseline lint` runs the same plan, compared against its directory's Lint record ---
const planOf = (text, items = { relatedItems, fullItems }) => lintPlan(lintRuns(parseNameStatus(text), items), items.fullItems);
const related = planOf('M\tpackages/web/src/a.ts\nA\tpackages/web/src/it\'s b.tsx\n');
t('AC1 baseline lint runs Related lint on the changed files, quoted for the shell',
  related.map((p) => `${p.dir}: ${p.run} <- ${p.of.join(' + ')}`).join(' ; '), `${WEB}: bunx eslint --max-warnings=0 src/a.ts 'src/it'\\''s b.tsx' <- bun run lint`);
t('AC1 baseline lint keeps a full run as the Lint item itself', planOf('M\tbun.lock\n').map((p) => `${p.run} ${p.of}`).join(' ; '), 'bun run lint null');
const err = (file, rule) => ({ file, rule, message: `bad ${rule}` });
const rec = (cmd, problems) => ({ dir: WEB, cmd, ok: true, tool: 'eslint', count: problems.length, errors: counts(problems) });
const entries = [rec('bun run lint', [err(`${WEB}/src/a.ts`, 'no-x'), err(`${WEB}/src/z.ts`, 'no-y')]), rec('bun run lint:css', [err(`${WEB}/src/a.ts`, 'no-z')])];
const two = planOf('M\tpackages/web/src/a.ts\n', { relatedItems, fullItems: [...fullItems, { dir: WEB, cmd: 'bun run lint:css' }] });
t('AC1 a related run compares against every Lint record of its directory, summed', JSON.stringify(entryFor(entries, two[0])?.errors),
  JSON.stringify({ [`${WEB}/src/a.ts\tno-x\tbad no-x`]: 1, [`${WEB}/src/z.ts\tno-y\tbad no-y`]: 1, [`${WEB}/src/a.ts\tno-z\tbad no-z`]: 1 }));
t('AC1 a full run compares against its own record', entryFor(entries, planOf('M\tbun.lock\n')[0])?.count, 2);
t('AC1 a related run with a Lint record missing is the full check', entryFor(entries.slice(0, 1), two[0]), undefined);
t('AC1 a related run with an unreadable Lint record is the full check', entryFor([{ dir: WEB, cmd: 'bun run lint', ok: false, why: 'x' }], related[0])?.ok, false);
const eslintOut = (rules) => `/w/${WEB}/src/a.ts\n${rules.map((r, i) => `  ${i + 1}:1  error  bad ${r}  ${r}`).join('\n')}\n\n✖ ${rules.length} problem${rules.length > 1 ? 's' : ''} (${rules.length} error${rules.length > 1 ? 's' : ''}, 0 warnings)\n`;
// The verdict word is left out of what is printed: tests/run.sh reads any FAIL in a suite's output as a failure.
const cmp = (rules) => { const r = compareRun({ entry: entryFor(entries, related[0]), run: { out: eslintOut(rules), code: 1 }, root: '/w', dir: WEB, cmd: related[0].label }); return `pass=${r.pass} ${r.lines.join(' | ').replace(/^[A-Z]+ /, '')}`; };
t('AC1 a related run passes on the errors the base already has in its files', cmp(['no-x']),
  `pass=true ${WEB}: bunx eslint --max-warnings=0 (on 2 changed file(s)): only the 1 error(s) the base already has`);
t('AC1 a related run fails on a new error, naming it', cmp(['no-x', 'no-new']),
  `pass=false ${WEB}: bunx eslint --max-warnings=0 (on 2 changed file(s)): 1 new error(s) beyond the base's 2 | ${'  '}${WEB}/src/a.ts:2  no-new  bad no-new`);

// ---- the drift proposal -------------------------------------------------------------------------
const prop = (cmd, scripts = {}, pm = 'npm', flat = false) => { const w = wholeLint(cmd, { scripts, pm, flat }); return w ? `${w.why} => ${w.proposal}` : 'null'; };
t('AC2 a lint script running eslint . proposes ESLint alone with its flags, through bunx',
  prop('bun run lint', { lint: 'eslint . --max-warnings=0 && stylelint "**/*.css"' }, 'bun', true),
  'runs the lint script, which runs ESLint over the whole package and 1 other command => bunx eslint --max-warnings=0 --no-warn-ignored');
t('AC2 --max-warnings as two words also gets --no-warn-ignored, which is not added twice',
  [prop('npx eslint . --max-warnings 0', {}, 'npm', true), prop('npx eslint . --max-warnings=0 --no-warn-ignored', {}, 'npm', true)].join(' ; '),
  'runs ESLint over the whole package => npx eslint --max-warnings 0 --no-warn-ignored ; runs ESLint over the whole package => npx eslint --max-warnings=0 --no-warn-ignored');
t('AC2 an .eslintrc package gets no --no-warn-ignored, which only a flat config defines',
  prop('npx eslint . --max-warnings=0'), 'runs ESLint over the whole package => npx eslint --max-warnings=0');
t('AC2 a flat config named with -c gets --no-warn-ignored', prop('npx eslint -c eslint.config.mjs . --max-warnings=0'),
  'runs ESLint over the whole package => npx eslint -c eslint.config.mjs --max-warnings=0 --no-warn-ignored');
t('AC2 isFlatConfig reads eslint.config.* only', ['eslint.config.mjs', 'web/eslint.config.ts', '.eslintrc.js', 'eslint.config.json'].map(isFlatConfig).join(' '),
  'true true false false');
t('AC2 pnpm runs a script without `run`', prop('pnpm lint', { lint: 'eslint --cache -c eslint.config.mjs .' }, 'pnpm'),
  'runs the lint script, which runs ESLint over the whole package => pnpm exec eslint --cache -c eslint.config.mjs');
t('AC2 a direct whole-package eslint', prop('npx eslint src --ext .ts,.tsx'), 'runs ESLint over the whole package => npx eslint --ext .ts,.tsx');
t('AC2 eslint with no path lints the package too', prop('yarn lint', { lint: 'eslint' }, 'yarn'), 'runs the lint script, which runs ESLint over the whole package => yarn eslint');
t('AC2 the item\'s own package manager runs the binary, whatever the repo default', prop('bun run lint', { lint: 'eslint .' }, 'npm'),
  'runs the lint script, which runs ESLint over the whole package => bunx eslint');
t('AC2 an eslint already given files is not whole-package', prop('npx eslint src/a.ts'), 'null');
t('AC2 a script that runs no ESLint proposes nothing', prop('bun run lint', { lint: 'biome check .' }, 'bun'), 'null');
t('AC2 npm needs run for a script other than test', prop('npm lint', { lint: 'eslint .' }), 'null');

// ---- end to end: `desk-env lint-scope` and drift in a scratch repo -----------------------------
const BIN = join(import.meta.dirname, '..', 'desk', 'bin', 'desk-env-cli.mjs');
const repo = join(T, 'repo');
const bare = join(T, 'origin.git');
const g = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
g('config', 'user.email', 't@example.com'); g('config', 'user.name', 'T');
mkdirSync(join(repo, WEB, 'src'), { recursive: true });
writeFileSync(join(repo, WEB, 'src', 'a.ts'), 'export const a = 1;\n');
writeFileSync(join(repo, WEB, 'src', 'old.ts'), 'export const o = 1;\n');
writeFileSync(join(repo, WEB, 'src', 'gone.ts'), 'export const x = 1;\n');
writeFileSync(join(repo, WEB, 'package.json'), JSON.stringify({ name: 'web', scripts: { lint: 'eslint . --max-warnings=0 && stylelint "**/*.css"' } }));
writeFileSync(join(repo, 'bun.lock'), '{}\n');
writeFileSync(join(repo, 'eslint.config.mjs'), 'export default [];\n'); // a flat config above the package, so drift adds --no-warn-ignored
g('add', '.'); g('commit', '-qm', 'base'); g('remote', 'add', 'origin', bare); g('push', '-q', 'origin', 'main');
g('switch', '-qc', 'feat/x');
writeFileSync(join(repo, WEB, 'src', 'a.ts'), 'export const a = 2;\n');
g('mv', `${WEB}/src/old.ts`, `${WEB}/src/new.ts`);
g('rm', '-q', `${WEB}/src/gone.ts`);
g('commit', '-qam', 'change');
mkdirSync(join(repo, 'packages', 'api'), { recursive: true });
writeFileSync(join(repo, 'packages', 'api', 'x.ts'), 'export const y = 1;\n'); // untracked, outside the package
let cfgs = 0;
const cfg = (rows) => { const f = join(T, `cfg-${++cfgs}.md`); writeFileSync(f, `## 0. Repo\n\n| Field | Value |\n|---|---|\n| Default branch | \`main\` |\n\n## 4. Toolchain\n\n| Field | Value |\n|---|---|\n| Package manager | \`bun\` |\n${rows}`); return f; };
const env = (config) => ({ ...process.env, DESK_CONFIG: config, DESK_MACHINE: join(T, 'none.md'), HOME: T, DESK_DEFAULT_BRANCH: '' });
const cli = (config, ...args) => spawnSync('node', [BIN, ...args], { cwd: repo, encoding: 'utf8', env: env(config) }).stdout.replace(/\n+$/, '').split('\n').join(' | ');
const LINT = `| Lint | \`${WEB}: bun run lint\` |\n`;
const RELATED = `| Related lint | \`${WEB}: bunx eslint --max-warnings=0\` |\n`;
const withRelated = cfg(LINT + RELATED);
t('AC1 cli: the self-check lints the changed files with Related lint', cli(withRelated, 'lint-scope'),
  `scope=related | reason=3 changed file(s): no lockfile or lint, test or build config | changed=3 | skipped=1 (covered by no Lint item, or a kind its linter does not read: packages/api/x.ts) | ${WEB}\tbunx eslint --max-warnings=0\tsrc/a.ts src/new.ts`);
t('AC1 cli: the pre-push check keeps Lint in full by default', cli(withRelated, 'lint-scope', '--push'),
  `scope=full | reason=--push and §4 Full lint before push is local | changed=3 | skipped=0 | ${WEB}\tbun run lint\t`);
t('AC1 cli: Full lint before push ci leaves the full lint to CI', cli(cfg(`${LINT}${RELATED}| Full lint before push | \`ci\` |\n`), 'lint-scope', '--push').split(' | ').pop(),
  `${WEB}\tbunx eslint --max-warnings=0\tsrc/a.ts src/new.ts`);
t('AC1 cli: Related lint none lints in full', cli(cfg(`${LINT}| Related lint | \`none\` |\n`), 'lint-scope'),
  `scope=full | reason=§4 Related lint is none or unset | changed=3 | skipped=0 | ${WEB}\tbun run lint\t`);

// `desk-env baseline lint` runs that plan under the real with-lock.sh: echo stands in for each linter.
mkdirSync(join(T, '.claude', 'desk'), { recursive: true }); mkdirSync(join(T, 'lock'));
symlinkSync(join(import.meta.dirname, '..', 'desk', 'bin'), join(T, '.claude', 'desk', 'bin'));
const echoes = `| Lint | \`${WEB}: echo whole-lint\` |\n| Related lint | \`${WEB}: echo related-lint\` |\n`;
const baselineLint = (rows, ...args) => spawnSync('node', [BIN, 'baseline', 'lint', ...args], { cwd: repo, encoding: 'utf8', env: { ...env(cfg(rows)), DESK_LOCK_DIR: join(T, 'lock') } }).stdout
  .split('\n').filter((l) => /^(lint scope|whole-lint|related-lint|PASS)/.test(l)).join(' | ');
t('AC1 cli: baseline lint is the self-check: Related lint on the changed files', baselineLint(echoes),
  `lint scope=related: 3 changed file(s): no lockfile or lint, test or build config | related-lint src/a.ts src/new.ts | PASS ${WEB}: echo related-lint (on 2 changed file(s)) (exit 0)`);
t('AC1 cli: baseline lint --push keeps Lint in full by default', baselineLint(echoes, '--push'),
  `lint scope=full: --push and §4 Full lint before push is local | whole-lint | PASS ${WEB}: echo whole-lint (exit 0)`);
t('AC1 cli: baseline lint --push with Full lint before push ci runs Related lint', baselineLint(`${echoes}| Full lint before push | \`ci\` |\n`, '--push').split(' | ')[1],
  'related-lint src/a.ts src/new.ts');
t('forPush leaves a full or empty plan alone', [forPush({ scope: 'none', runs: [] }, { fullItems }).scope, forPush({ scope: 'full', runs: [] }, { fullItems }).runs.length].join(' '), 'none 0');

const FULLLINT = `FULLLINT §4 Lint item "${WEB}: bun run lint" runs the lint script, which runs ESLint over the whole package and 1 other command and §4 Related lint is unset, so every worker's self-check lints the whole package: set §4 Related lint to \`${WEB}: bunx eslint --max-warnings=0 --no-warn-ignored\`, or \`none\``;
const drift = (config) => cli(config, 'drift').split(' | ').filter((l) => l.startsWith('FULLLINT')).join(' | ');
t('AC2 drift proposes a Related lint item for a whole-package ESLint', drift(cfg(LINT)), FULLLINT);
t('AC2 drift is quiet once Related lint is set', drift(withRelated), '');
t('AC2 drift takes Related lint none as a decision', drift(cfg(`${LINT}| Related lint | \`none\` |\n`)), '');

process.exitCode = fails ? 1 : 0;
