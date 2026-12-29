// What an autopilot worker lints: each §4 Related lint item on the changed files under its directory,
// in place of the whole-package §4 Lint, which a type-aware ESLint over a large package can take
// gigabytes to run. A deleted file is not linted, a renamed one is linted at its new path, and a file
// under no Lint or Related lint item's directory, or of a kind the item's linter does not read, is
// skipped. A lockfile or config change can move any file's result, so it runs every Lint item in full,
// and a directory holding a changed file with fewer Related lint items than Lint items runs its Lint in
// full, as test-scope.mjs runs() does for suites. wholeLint() reads whether a Lint item lints a whole
// package with ESLint, and the Related lint item to propose for it (desk-env drift's FULLLINT).
// Pure: the package.json scripts are passed in.
import { words } from './run-bounds.mjs';
import { holds, isConfig, isLockfile, nearestDir, touchedPaths, wanted } from './test-scope.mjs';

const LINT_CONFIG = /(^|\/)(\.eslintrc[^/]*|\.eslintignore|eslint\.config\.[^/]+|biome\.jsonc?|\.oxlintrc[^/]*|\.stylelintrc[^/]*|stylelint\.config\.[^/]+|ruff\.toml|\.ruff\.toml|\.flake8|\.pylintrc)$/;
export const isLintConfig = (path) => LINT_CONFIG.test(path);
// An ESLint flat config file, which ESLint finds from the directory it runs in upwards.
export const isFlatConfig = (path) => /(^|\/)eslint\.config\.[cm]?[jt]s$/.test(path);
const LINTERS = [
  [/(^|[\s/])(eslint|oxlint|biome)(\s|$)/, /\.([cm]?[jt]sx?|vue|svelte|astro)$/],
  [/(^|[\s/])stylelint(\s|$)/, /\.(css|scss|sass|less)$/],
  [/(^|[\s/])(ruff|flake8|pylint)(\s|$)/, /\.pyi?$/],
];
// Whether `cmd`'s linter reads `path`; a command naming none of these linters is given every file.
export const lintable = (cmd, path) => { const l = LINTERS.find(([tool]) => tool.test(cmd)); return l ? l[1].test(path) : true; };

// The Lint items in full, less one whose filter leaves out all that was touched (test-scope.mjs wanted),
// `skipped` naming the files only such a filter keeps from being linted.
const inFull = ({ files, touched }, reason, fullItems) => ({
  scope: 'full', reason, files, touched,
  skipped: files.filter((f) => !nearestDir(fullItems, f) && fullItems.some((i) => i.covers?.(f) === false)),
  runs: fullItems.filter((i) => wanted(i, touched)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: [] })),
});

// `changes` as test-scope.mjs parseNameStatus gives them; the items are { dir, cmd } from §4 Related
// lint and §4 Lint. -> { scope: 'related' | 'full' | 'none', reason, files, touched: touchedPaths(), skipped: [paths], runs: [{ dir, cmd, files }] }
export function lintRuns(changes, { relatedItems = [], fullItems = [] } = {}) {
  const files = [...new Set(changes.filter((c) => c.status !== 'D').map((c) => c.path))];
  const touched = touchedPaths(changes);
  if (!changes.length) return { scope: 'none', reason: 'nothing changed against the base', files, touched, skipped: [], runs: [] };
  const full = (reason) => inFull({ files, touched }, reason, fullItems);
  if (!relatedItems.length) return full('§4 Related lint is none or unset');
  const moved = changes.flatMap((c) => [c.path, c.from]).find((p) => p && (isLockfile(p) || isConfig(p) || isLintConfig(p)));
  if (moved) return full(isLockfile(moved) ? `${moved} is a lockfile` : `${moved} is ${moved.includes('/') ? 'lint, test or build' : 'root'} config`);
  const related = new Map();
  const whole = new Set();
  const skipped = [];
  for (const f of files) {
    const near = nearestDir([...relatedItems, ...fullItems], f);
    if (!near) { skipped.push(f); continue; }
    const rel = relatedItems.filter((i) => i.dir === near.dir && holds(i, f));
    const lint = fullItems.filter((i) => i.dir === near.dir && holds(i, f));
    const takers = rel.filter((i) => lintable(i.cmd, near.rel));
    for (const i of takers) {
      if (!related.has(i)) related.set(i, []);
      related.get(i).push(near.rel);
    }
    if (lint.length > rel.length) for (const i of lint) whole.add(i);
    else if (!takers.length) skipped.push(f);
  }
  const runs = [
    ...relatedItems.filter((i) => related.has(i)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: related.get(i) })),
    ...fullItems.filter((i) => whole.has(i)).map((i) => ({ dir: i.dir, cmd: i.cmd, files: [] })),
  ];
  return { scope: 'related', reason: `${files.length} changed file(s): no lockfile or lint, test or build config`, files, touched, skipped, runs };
}

// A plan's pre-push form (`desk-env lint-scope --push`, `desk-env baseline lint --push`): §4 Lint in
// full, unless §4 Full lint before push (`fullLint`) is `ci`, which leaves the full lint to CI.
export function forPush(d, { fullLint, fullItems = [] } = {}) {
  if (d.scope !== 'related' || String(fullLint ?? '').trim().toLowerCase() === 'ci') return d;
  return inFull(d, '--push and §4 Full lint before push is local', fullItems);
}

// ESLint's flags that take their value as the next word, which is then not a path to lint.
const ESLINT_VALUE = new Set(['-c', '--config', '--ext', '-f', '--format', '-o', '--output-file', '--max-warnings', '--cache-location',
  '--cache-strategy', '--rulesdir', '--parser', '--parser-options', '--plugin', '--rule', '--env', '--global', '--ignore-path',
  '--ignore-pattern', '--resolve-plugins-relative-to', '--report-unused-disable-directives-severity', '--concurrency', '--flag']);
// What runs a package's own binary, per package manager.
const RUNNER = { bun: 'bunx', pnpm: 'pnpm exec', yarn: 'yarn', npm: 'npx' };
const PMS = new Set(Object.keys(RUNNER));

// The ESLint run in one shell command line: { runner, args, others } or null, `runner` the words that
// fetch it (`bunx`, `pnpm exec`), `args` its own and `others` how many other commands the line chains.
function eslintIn(line) {
  const parts = String(line ?? '').split(/&&|\|\||;/).map(words).filter((w) => w.length);
  for (const w of parts) {
    const at = w.findIndex((x) => x.replace(/^.*\//, '') === 'eslint');
    const before = w.slice(0, Math.max(at, 0)).join(' ');
    if (at < 0 || !['', 'bunx', 'npx', 'pnpm exec', 'npm exec', 'yarn', 'pnpm', 'bun x'].includes(before)) continue;
    return { runner: before, args: w.slice(at + 1), others: parts.length - 1 };
  }
  return null;
}

// Whether a §4 Lint item `cmd` runs ESLint over a whole package (no path, `.`, or a directory), directly
// or through the package.json script it names (`scripts`, the item directory's), and what to propose as
// its §4 Related lint item: ESLint alone with the same flags, run as the item's package manager (else
// `pm`) runs a package binary, so a script's other linters do not pick the changed files up. `flat`:
// whether the item's directory runs a flat config (an eslint.config.* there or above it). -> { why, proposal } | null
export function wholeLint(cmd, { scripts = {}, pm = 'npm', flat = false } = {}) {
  const ws = words(cmd);
  let found = eslintIn(cmd);
  let via = null;
  if (!found && PMS.has(ws[0])) {
    const script = ws[1] === 'run' ? ws[2] : ws[1];
    if (script && !script.startsWith('-') && typeof scripts[script] === 'string' && (ws[1] === 'run' || ws[0] !== 'npm' || script === 'test')) {
      found = eslintIn(scripts[script]);
      via = script;
    }
  }
  if (!found) return null;
  const flags = [];
  const paths = [];
  for (let i = 0; i < found.args.length; i++) {
    const a = found.args[i];
    if (a === '--') break;
    if (a.startsWith('-')) { flags.push(a); if (ESLINT_VALUE.has(a) && found.args[i + 1] != null) flags.push(found.args[++i]); continue; }
    paths.push(a);
  }
  if (paths.length && !paths.some((p) => p === '.' || p === './' || !/\.[A-Za-z0-9]+$/.test(p))) return null;
  const runner = found.runner === 'pnpm' ? RUNNER.pnpm : found.runner || RUNNER[PMS.has(ws[0]) ? ws[0] : pm] || RUNNER.npm;
  const more = found.others ? ` and ${found.others} other command${found.others > 1 ? 's' : ''}` : '';
  const why = via ? `runs the ${via} script, which runs ESLint over the whole package${more}` : 'runs ESLint over the whole package';
  // Given a path its config ignores, ESLint warns, and under --max-warnings that warning fails the run.
  // --no-warn-ignored turns that off, but only a flat config defines it: an .eslintrc run rejects it.
  const named = flags.some((f, i) => ['-c', '--config'].includes(flags[i - 1]) && isFlatConfig(f));
  const quiet = (flat || named) && flags.some((f) => f.startsWith('--max-warnings')) && !flags.includes('--no-warn-ignored') ? ['--no-warn-ignored'] : [];
  return { why, proposal: [runner, 'eslint', ...flags, ...quiet].join(' ') };
}
