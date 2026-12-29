// Whether a command starts Jest or `turbo run` without a bound on its workers, and the command with
// one added. Pure, so desk-env (drift's UNBOUND line) and locked-run.mjs (with-lock.sh) share it.
//
// A command starts Jest or `turbo run` (or `turbo <task>`, its short form) when its own words do, after
// an `env`, VAR=value words, a `mise exec … --` prefix, a one-off runner (npx, bunx, pnpm exec) or, for
// turbo, a package manager running its binary (`pnpm turbo run test`) or any other command running it
// (`dotenv -- turbo run test`, wrappedAt), or when it runs a package.json script one level deep
// (`bun|npm|pnpm|yarn run <script>`, `npm|pnpm|yarn test`, or the script's bare name, which npm does
// not take) whose own command does. Jest's bound is --maxWorkers, turbo's --concurrency; a command or
// script that already sets it is left alone. A command's own flags end at
// its first `--`, so the bound goes in before it and a flag after it is not the tool's. A script is
// added to only when it is one simple command with no `--`, as a script runner appends the flag to its
// end; npm takes it after a `--`, and keeps the flags before that `--` for itself. Yarn 1 drops the
// first `--` of any command where later yarns pass it on, so which one the repo uses (yarnOf) decides
// whether a turbo run it starts is given one more.
//
// A `turbo run` passes the words after its own `--` to every task it runs, so the test cap goes there
// only when every workspace script those tasks name starts Jest or Vitest, which both take
// --maxWorkers. Where Jest may run but its cap cannot be passed, bound asks for JEST_WORKER_CAP in the
// environment instead; Vitest reads no such variable, so there its own config is the limit. turbo
// itself refuses --maxWorkers, so bound takes one out of turbo's own words and passes its value on.
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { workspacePackages } from './test-scope.mjs';

export const PMS = new Set(['bun', 'npm', 'pnpm', 'yarn']);
const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
// A shell metacharacter: a command holding one is not one simple command, so nothing is added to it.
export const COMPOUND = /[;&|<>`$()\n]/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const FLAG = { jest: /^(?:--maxWorkers(?:=|$)|-w$)/, vitest: /^--(?:maxWorkers|max-workers)(?:=|$)/, turbo: /^--concurrency(?:=|$)/ };
// turbo's own subcommands: any other first word of its is a task, as after `run`.
const TURBO_COMMANDS = new Set(['bin', 'boundaries', 'clone', 'completion', 'config', 'daemon', 'devtools', 'docs', 'gen', 'generate', 'help', 'info', 'link', 'login', 'logout', 'ls', 'lsp', 'mcp', 'prune', 'query', 'scan', 'telemetry', 'unlink', 'watch']);

export const words = (s) => String(s ?? '').trim().split(/\s+/).filter(Boolean);
// A turbo glob (`*` any run of characters) as a RegExp matching a whole name.
export const globRe = (g) => new RegExp(`^${g.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
// A command that names jest as a word of its own, here or as a path's last part.
export const MENTIONS_JEST = /(?:^|[\s/])jest(?:\s|$)/;
// The words before the first `--`: a tool's own flags.
const flagsOf = (ws) => (ws.includes('--') ? ws.slice(0, ws.indexOf('--')) : ws);
const readScripts = (cwd) => { try { return JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).scripts ?? {}; } catch { return {}; } };
const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
// The yarn the repo holding `cwd` uses, from the nearest package.json's packageManager or yarn.lock:
// 1, 2 for any later one, or null where neither says.
function yarnOf(cwd) {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    const named = /"packageManager"\s*:\s*"yarn@(\d+)/.exec(read(join(d, 'package.json')));
    if (named) return named[1] === '1' ? 1 : 2;
    const lock = read(join(d, 'yarn.lock'));
    if (lock) return /^# yarn lockfile v1$/m.test(lock) ? 1 : 2;
    if (dirname(d) === d) return null;
  }
}
// The package a command runs in: its scripts (`scripts` where given), whether it is a pnpm workspace's
// root, whose own scripts `pnpm -w` runs, and its repo's yarn (yarnOf's).
const pkgOf = ({ cwd = process.cwd(), scripts = null } = {}) => ({ scripts: scripts ?? readScripts(cwd), root: existsSync(join(cwd, 'pnpm-workspace.yaml')), get yarn() { return yarnOf(cwd); } });

// turbo's binary, with the version a one-off runner may name (`npx turbo@2`).
const TURBO = /^turbo(?:@.+)?$/;
// The package managers' and one-off runners' own flags that take their value as the next word.
export const PM_VALUE = new Set(['--filter', '--filter-prod', '-F', '-C', '--dir', '--cwd', '--package', '-p', '--workspace']);
// The index in `w` of the turbo binary a package manager or one-off runner runs, past its own flags and
// its exec word, or -1. bun and yarn also run a binary through `run`, where `pkg` (pkgOf's) has no
// script of that name; npm runs one only through exec.
function turboAt(w, pkg) {
  const pm = basename(w[0] ?? '');
  const npm = pm === 'npm';
  if (!PMS.has(pm) && !RUNNERS.has(pm)) return -1;
  const skipFlags = (i) => { while (w[i]?.startsWith('-') && w[i] !== '--') i += PM_VALUE.has(w[i]) || (npm && w[i] === '-w') ? 2 : 1; return i; };
  let i = skipFlags(1);
  if (pm === 'yarn' && w[i] === 'workspace') i = skipFlags(i + 2);
  if (PMS.has(pm)) {
    const runs = ['bun', 'yarn'].includes(pm) && pkg && pkg.scripts.turbo === undefined;
    if (['exec', 'x', 'dlx'].includes(w[i]) || (runs && w[i] === 'run')) i = skipFlags(i + 1);
    else if (npm) return -1;
  }
  if (w[i] === '--') i++;
  return TURBO.test(basename(w[i] ?? '')) ? i : -1;
}

// The command past what only sets up its environment. -> the remaining words.
function pastSetup(ws) {
  let w = ws;
  if (['env', 'cross-env'].includes(basename(w[0] ?? ''))) w = w.slice(1);
  while (w.length && ASSIGN.test(w[0])) w = w.slice(1);
  return basename(w[0] ?? '') === 'mise' && w[1] === 'exec' && w.includes('--') ? w.slice(w.indexOf('--') + 1) : w;
}

// pastSetup, and past what fetches the tool: a package manager with flags of its own is kept with them,
// as row-filter.mjs reads its --filter.
export function past(ws) {
  const w = pastSetup(ws);
  if (RUNNERS.has(basename(w[0] ?? ''))) return w.slice(1);
  return ['pnpm', 'npm'].includes(basename(w[0] ?? '')) && w[1] === 'exec' ? w.slice(w[2] === '--' ? 3 : 2) : w;
}

// past, and past a package manager's or one-off runner's own flags too where it runs turbo's binary.
function pastFlags(ws, pkg) {
  const w = pastSetup(ws);
  const turbo = turboAt(w, pkg);
  return turbo > 0 ? w.slice(turbo) : past(w);
}

// The index in `w`, at or after `i`, of the first word that is not one of turbo's flags or a flag's value.
function pastTurboFlags(w, i) {
  while (w[i]?.startsWith('-') && w[i] !== '--') i += TURBO_VALUE.has(w[i]) || /^(?:--filter|-F)$/.test(w[i]) ? 2 : 1;
  return i;
}

// The index in `ws` of a turbo that a command this does not know runs (`dotenv -e .env -- turbo run
// test`), or -1: one after a `--`, or one followed by `run`. A package script's own words, a flag's value
// and what follows another command on the line are not one. bun and yarn `run` a binary too, where `pkg`
// has no script of that name.
function wrappedAt(ws, pkg) {
  const s = scriptOf(ws, pkg ?? { scripts: {} });
  if (s && !(pkg && ['bun', 'yarn'].includes(s.pm) && s.script !== 'test' && pkg.scripts[s.script] === undefined)) return -1;
  const i = ws.findIndex((x, k) => k > 0 && TURBO.test(basename(x)) && (ws[k - 1] === '--' || (!ws[k - 1].startsWith('-') && ws[pastTurboFlags(ws, k + 1)] === 'run')));
  return ws.slice(0, Math.max(i, 0)).some((x) => COMPOUND.test(x)) ? -1 : i;
}

// The tool a command's own words start: { tool: 'jest' | 'turbo', args, from, start, at, loose } or null.
// `args` are its own words, less turbo's `run`; `from` is the index in `ws` of the tool, `start` the one
// its words begin at, and `at` the one its bound goes in at (its first `--`, else the end). `loose` says
// what becomes of a turbo's own `--`: 'npm' (through exec) or 'yarn' (yarn 1) where that package manager
// takes the first one and the flags before it for itself, having no `--` of its own yet; '?' where it
// may not arrive (a yarn of no known version, yarn 1's `workspace`, which drops two, or a wrapper that
// may read it); else null.
function toolOf(ws, pkg) {
  let w = pastFlags(ws, pkg);
  const at = (start) => { const i = ws.indexOf('--', start); return i < 0 ? ws.length : i; };
  if (basename(w[0] ?? '') === 'jest') { const from = ws.length - w.length; return { tool: 'jest', args: w.slice(1), from, start: from + 1, at: at(from + 1), loose: null }; }
  const direct = TURBO.test(basename(w[0] ?? ''));
  if (!direct) {
    const k = wrappedAt(ws, pkg);
    if (k < 0) return null;
    w = ws.slice(k);
  }
  const from = ws.length - w.length;
  const before = ws.slice(0, from).map((x) => basename(x));
  const pm = ['npm', 'yarn'].find((x) => before.includes(x));
  const dashes = pm ? before.slice(before.indexOf(pm)).filter((x) => x === '--').length : 0;
  // `yarn turbo -- <words>`, `npm exec turbo -- <words>`: the `--` is the package manager's.
  const first = direct && pm && !dashes && w[1] === '--' ? 2 : 1;
  const i = pastTurboFlags(w, first);
  if (!w[i] || w[i] === '--' || TURBO_COMMANDS.has(w[i])) return null;
  const keeps = !pm || (pm === 'yarn' && pkg?.yarn === 2);
  let loose = null;
  if (!direct) loose = ws[from - 1] === '--' && (keeps || dashes > 1) ? null : '?';
  else if (!keeps && pm === 'yarn' && before.includes('workspace')) loose = '?';
  else if (!keeps && !dashes && first === 1) loose = pm === 'npm' ? 'npm' : pkg?.yarn === 1 ? 'yarn' : '?';
  return { tool: 'turbo', args: [...w.slice(first, i), ...w.slice(w[i] === 'run' ? i + 1 : i)], from, start: from + first, at: at(from + first), loose };
}

// `ws` with the words a package manager passes to turbo put after a `--` of its own, so that it takes
// none of them for itself, or null where they need none: a loose turbo's under npm or yarn 1, and those
// yarn 1 gives a script that is one turbo run.
function dashedFor(ws, pkg) {
  const t = toolOf(ws, pkg);
  let i = t?.loose === 'npm' ? t.from : t?.loose === 'yarn' ? t.from + 1 : -1;
  const s = t ? null : scriptOf(ws, pkg);
  if (s?.pm === 'yarn' && s.extra.length && !s.extra.includes('--') && pkg.yarn === 1) {
    const body = pkg.scripts[s.script] ?? '';
    if (!COMPOUND.test(body) && toolOf(words(body), pkg)?.tool === 'turbo') i = ws.length - s.extra.length;
  }
  if (i < 0) return null;
  const d = ws.indexOf('--', i);
  return [...ws.slice(0, i), '--', ...ws.slice(i).filter((_, n) => n !== d - i)];
}

// Package manager commands that win over a script of the same name.
export const PM_COMMANDS = new Set(['add', 'audit', 'config', 'create', 'dlx', 'env', 'exec', 'i', 'init', 'install', 'link', 'pack', 'patch', 'publish', 'remove', 'rm', 'run', 'set', 'store', 'unlink', 'up', 'update', 'upgrade', 'why', 'x']);
// The script of `pkg` (pkgOf's) a command runs: { pm, script, extra } or null. A flag that picks another
// package or directory (`--filter`, `-C`, `-w` outside the root) runs a script `pkg` does not hold: null.
function scriptOf(ws, pkg) {
  const w = past(ws);
  const pm = basename(w[0] ?? '');
  if (!PMS.has(pm)) return null;
  const skipFlags = (i) => { while (/^(?:-s|--silent|--bun)$/.test(w[i] ?? '') || (pm === 'pnpm' && pkg.root && /^(?:-w|--workspace-root)$/.test(w[i] ?? ''))) i++; return i; };
  let i = skipFlags(1);
  const run = w[i] === 'run';
  if (run) i = skipFlags(i + 1);
  const script = w[i];
  if (!script || script.startsWith('-')) return null;
  const bare = pm !== 'npm' && !PM_COMMANDS.has(script) && !(pm === 'bun' && ['build', 'test'].includes(script)) && typeof pkg.scripts[script] === 'string';
  return run || bare || (script === 'test' && pm !== 'bun') ? { pm, script, extra: w.slice(i + 1) } : null;
}
// The name of the package.json script of `cwd` that `ws` runs, or null.
export const scriptName = (ws, cwd) => scriptOf(ws, pkgOf({ cwd }))?.script ?? null;

// turbo's flags that take their value as the next word, which is then not a task.
const TURBO_VALUE = new Set(['--anon-profile', '--api', '--cache', '--cache-dir', '--cache-workers', '--concurrency', '--cwd', '--env-mode', '--global-deps', '--heap', '--ignore', '--log-order', '--log-prefix', '--login', '--output-logs', '--pkg-inference-root', '--profile', '--remote-cache-timeout', '--root-turbo-json', '--scope', '--since', '--team', '--token', '--trace', '--ui', '--verbosity']);
// The tasks a `turbo run`'s args name (a `<package>#<task>` as its task), its --filter values and the
// directory its --cwd runs it in ('.' for none).
export function turboArgs(args) {
  const tasks = [];
  const filters = [];
  let dir = '.';
  const f = flagsOf(args);
  for (let i = 0; i < f.length; i++) {
    const m = /^(--filter|-F|--cwd)(?:=(.*))?$/.exec(f[i]);
    if (m) { const v = m[2] ?? f[++i]; if (v && m[1] === '--cwd') dir = v; else if (v) filters.push(v); continue; }
    if (f[i].startsWith('-')) { if (TURBO_VALUE.has(f[i])) i++; continue; }
    tasks.push(f[i].split('#').pop());
  }
  return { tasks, filters, dir };
}

// The packages a turbo run's filters leave in. A package-name glob (`web`, `@x/*`) keeps what it
// names and `!<glob>` drops it; any other form (a path, `...`, `[ref]`) or a name matching nothing
// narrows nothing, so the result always holds every package turbo would run.
export function filtered(pkgs, filters) {
  const plain = (g) => /^[@\w*][\w@*/.-]*$/.test(g) && !g.includes('...');
  const hits = (globs) => pkgs.filter((p) => p.name && globs.some((g) => globRe(g).test(p.name)));
  const keep = filters.filter((x) => !x.startsWith('!'));
  const kept = keep.length && keep.every(plain) ? hits(keep) : [];
  const drop = new Set(hits(filters.filter((x) => x.startsWith('!') && plain(x.slice(1))).map((x) => x.slice(1))));
  return (kept.length ? kept : pkgs).filter((p) => !drop.has(p));
}

const LAUNCHERS = /^(?:node|sh|bash|zsh|dash|turbo|nx|lerna|env|cross-env|mise)$/;
// How a package.json script's command starts Jest or Vitest: 'jest' or 'vitest' (one simple command with
// no cap and no `--`, so a flag appended to it reaches the runner), 'capped' (one that sets its own),
// 'none' (it starts no Jest, nor a Vitest a flag can be appended to) or 'unknown' (it may start Jest,
// through something this does not follow).
export function classify(body) {
  const v = COMPOUND.test(body) ? [] : past(words(body));
  if (basename(v[0] ?? '') === 'vitest' && !v.includes('--')) return v.some((a) => FLAG.vitest.test(a)) ? 'capped' : 'vitest';
  const t = COMPOUND.test(body) ? null : toolOf(words(body));
  if (t?.tool === 'jest') return flagsOf(t.args).some((a) => FLAG.jest.test(a)) ? 'capped' : t.args.includes('--') ? 'unknown' : 'jest';
  if (MENTIONS_JEST.test(body) || t) return 'unknown';
  const opaque = body.split(/&&|\|\||[;|]/).some((part) => {
    const w = pastFlags(words(part));
    const first = basename(w[0] ?? '');
    return (PMS.has(first) && !(first === 'bun' && w[1] === 'test')) || RUNNERS.has(first) || LAUNCHERS.test(first);
  });
  return opaque ? 'unknown' : 'none';
}

// What the tasks a `turbo run` names start, across every workspace package its filters leave in that
// has that script: 'jest', 'vitest' or 'both' only where each starts one as classify's 'jest' or
// 'vitest', so all take the flag; 'capped' or 'none' where no Jest is left without a cap; else
// 'unknown', as it is for a package list workspacePackages marks partial. `opts.workspaces`
// (workspacePackages' list) stands in for reading them from `opts.cwd`.
function turboTests(args, opts) {
  const { tasks, filters, dir } = turboArgs(args);
  const all = opts.workspaces ?? workspacePackages(resolve(opts.cwd ?? process.cwd(), dir));
  if (!tasks.length || all.partial) return 'unknown';
  const pkgs = filtered(all, filters);
  const seen = new Set();
  for (const task of tasks) {
    const bodies = pkgs.map((p) => p.scripts?.[task]).filter((x) => typeof x === 'string');
    if (!bodies.length) return 'unknown';
    for (const x of bodies) seen.add(classify(x));
  }
  if (seen.size === 1) return [...seen][0];
  if (seen.size === 2 && seen.has('jest') && seen.has('vitest')) return 'both';
  return seen.has('jest') || seen.has('unknown') ? 'unknown' : 'capped';
}

// Whether a command that starts neither tool itself or through its script may still start Jest:
// 'unknown' for a package.json script it cannot read or classify cannot follow, else 'none'.
function scriptState(ws, opts) {
  const pkg = pkgOf(opts);
  const s = scriptOf(ws, pkg);
  if (!s) return 'none';
  const body = pkg.scripts[s.script];
  return typeof body === 'string' ? classify(body) : 'unknown';
}

// What `ws` starts, with `scripts` (else `cwd`'s package.json) for a script it runs:
// -> { tool, via: null | script, drops, simple, has, takes, dashed, at, passed, tests, args } or null
// where it starts neither tool. `drops` is whether what runs it may drop turbo's `--`, `simple` is
// false for a script that is not one simple command or holds a `--`, `has` whether the bound is set
// already, `takes` whether what runs the script takes its first `--` for itself (npm, and yarn 1 for a
// turbo run), `dashed` whether the command has a `--` already, `at` where the bound goes in (a script's:
// the end), `passed` how many words reach the script, and `tests` for a turbo run what its tasks start
// (turboTests' states). `args` are the tool's own words (for a script, its flags and those passed to it).
export function analyse(ws, { cwd = process.cwd(), scripts = null, workspaces = null } = {}) {
  const after = (xs) => (xs.includes('--') ? xs.slice(xs.indexOf('--') + 1) : []);
  const testsOf = (args, extra = []) => ([...after(args), ...extra].some((a) => FLAG.jest.test(a) || FLAG.vitest.test(a)) ? 'capped' : turboTests(args, { cwd, workspaces }));
  const pkg = pkgOf({ cwd, scripts });
  const own = toolOf(ws, pkg);
  if (own) {
    return { tool: own.tool, via: null, drops: own.loose === '?', simple: true, has: flagsOf(own.args).some((a) => FLAG[own.tool].test(a)), takes: false,
      dashed: own.args.includes('--'), at: own.at, passed: 0, tests: own.tool === 'turbo' ? testsOf(own.args) : null, args: own.args };
  }
  const s = scriptOf(ws, pkg);
  if (!s) return null;
  const body = pkg.scripts[s.script];
  if (typeof body !== 'string') return null;
  const t = toolOf(words(body), pkg);
  if (!t) return null;
  const takes = s.pm === 'npm' || (s.pm === 'yarn' && t.tool === 'turbo' && pkg.yarn === 1);
  const dashed = s.extra.includes('--');
  // What reaches the script: npm keeps the words before its `--`; another runner passes them all on.
  const passed = takes && dashed ? after(s.extra) : s.pm === 'npm' ? [] : s.extra;
  const simple = !COMPOUND.test(body) && t.loose !== 'npm' && !t.args.includes('--') && !passed.includes('--') && (takes || !dashed);
  const drops = ['yarn', '?'].includes(t.loose) || (s.pm === 'yarn' && pkg.yarn === null);
  return { tool: t.tool, via: s.script, drops, simple, has: [...t.args, ...passed].some((a) => FLAG[t.tool].test(a)), takes, dashed, at: ws.length,
    passed: passed.length, tests: t.tool === 'turbo' ? testsOf(t.args, after(passed)) : null, args: [...flagsOf(t.args), ...flagsOf(passed)] };
}

// The last command of a line, the one that words added to the line's end reach.
const lastOf = (s) => s.split(/&&|\|\||[;|]/).pop();
// The tool (toolOf's) that words added to the end of `ws` reach: its own, or the last its script starts.
function lastTool(ws, pkg) {
  const own = toolOf(ws, pkg);
  if (own) return own;
  const body = pkg.scripts[scriptOf(ws, pkg)?.script];
  return typeof body === 'string' ? toolOf(words(lastOf(body)), pkg) : null;
}

// Whether a flag added to the command line `cmd`, run in `cwd`, is given to a turbo run, which `cmd`
// starts last, itself or through its package script.
export function startsTurbo(cmd, cwd) {
  const ws = words(lastOf(cmd));
  return lastTool(unwrap(ws)?.inner ?? ws, pkgOf({ cwd }))?.tool === 'turbo';
}

// The --maxWorkers flags among the words a turbo run reads itself: { cut: the indexes in `ws` of each
// and its value, cap: the last one's value, a whole number or a percentage, or null }.
function strayCap(ws, pkg) {
  const cut = new Set();
  let cap = null;
  const t = lastTool(ws, pkg);
  if (t?.tool !== 'turbo') return { cut, cap };
  let [from, to] = [t.start, t.at];
  if (!toolOf(ws, pkg)) {
    // Words added to a script whose turbo run has its own `--` go to its tasks, so they stay.
    if (t.args.includes('--')) return { cut, cap };
    const { pm, extra } = scriptOf(ws, pkg);
    const passed = (pm === 'npm' || (pm === 'yarn' && pkg.yarn === 1)) && extra.includes('--') ? extra.slice(extra.indexOf('--') + 1) : extra;
    from = ws.length - extra.length;
    to = passed.includes('--') ? ws.length - passed.length + passed.indexOf('--') : ws.length;
  }
  for (let i = from; i < to; i++) {
    if (!FLAG.vitest.test(ws[i])) continue;
    cut.add(i);
    let v = ws[i].split('=')[1];
    if (v == null && i + 1 < to && /^\d+%?$/.test(ws[i + 1])) { v = ws[++i]; cut.add(i); }
    if (/^[1-9]\d*%?$/.test(v ?? '')) cap = v.endsWith('%') ? v : Number(v);
  }
  return { cut, cap };
}
// The string `s` less the words at the indexes `cut` and the space before each, the rest as written.
const withoutWords = (s, cut) => s.trim().split(/(\s+)/).filter((_, i) => !cut.has(Math.ceil(i / 2))).join('');

// The command a wrapper runs: run-for.mjs's timed one (`node run-for.mjs <ms> -- <command...>`) or a
// `sh -c '<string>'`'s words. -> { via: 'run-for' | 'sh', inner } or null for any other command.
export function unwrap(ws) {
  if (basename(ws[1] ?? '') === 'run-for.mjs' && ws[3] === '--') return { via: 'run-for', inner: ws.slice(4) };
  if (ws.length === 3 && ws[1] === '-c' && /^(?:ba|z|da)?sh$/.test(basename(ws[0]))) return { via: 'sh', inner: words(ws[2]) };
  return null;
}

export const flagFor = (tool, n) => (tool === 'jest' ? `--maxWorkers=${n}` : `--concurrency=${n}`);

// `ws` with its bound added, where it needs one and `limits` ({ jest, turbo }, each a whole number or
// null) gives it. A `sh -c '<string>'` whose string is one simple command is bounded inside the string;
// where the bound goes in before a `--` there, a string holding a quote or backslash is left alone,
// since its words cannot be rejoined as written. A command run-for.mjs times
// (`node run-for.mjs <ms> -- <command...>`) is bounded inside it.
//
// Jest and Vitest under a turbo run get the cap after turbo's `--` where every task's script starts one;
// through a package script that `--` must not be the first word the script is given, as some versions of
// bun consume a leading one. Where Jest may run and its cap cannot be passed, `env` asks for
// JEST_WORKER_CAP, with `why` saying what stopped the flag. A --maxWorkers among turbo's own words is
// taken out first (`dropped`, as given), its value standing in for `limits.jest`. A turbo run that npm
// or yarn 1 starts is given a `--` of the package manager's (dashedFor), or it would keep the bounds.
// -> { words, added: [{ tool, flag, via }], env: null | { JEST_WORKER_CAP }, why, dropped: null | string },
// an added `tool` being 'jest', 'turbo', or under a turbo run turboTests' 'jest', 'vitest' or 'both'.
export function bound(ws, limits, opts = {}) {
  const none = { words: ws, added: [], env: null, why: null, dropped: null };
  const w = unwrap(ws);
  if (w?.via === 'run-for') {
    const r = bound(w.inner, limits, opts);
    return { ...r, words: [...ws.slice(0, 4), ...r.words] };
  }
  const own = w?.inner ?? ws;
  const pkg = pkgOf(opts);
  const dashed = w ? null : dashedFor(ws, pkg);
  if (dashed) return bound(dashed, limits, opts);
  const { cut, cap: given } = w && COMPOUND.test(ws[2]) ? { cut: new Set() } : strayCap(own, pkg);
  if (cut.size) {
    const kept = w ? [ws[0], ws[1], withoutWords(ws[2], cut)] : ws.filter((_, i) => !cut.has(i));
    return { ...bound(kept, { ...limits, jest: given ?? limits.jest }, opts), dropped: own.filter((_, i) => cut.has(i)).join(' ') };
  }
  if (w?.via === 'sh') {
    const { inner } = w;
    if (COMPOUND.test(ws[2])) return none;
    const r = bound(inner, limits, opts);
    if (!r.added.length && !r.dropped) return { ...none, env: r.env, why: r.why };
    const appended = inner.every((w, i) => r.words[i] === w);
    if (!appended && /['"\\]/.test(ws[2])) return { ...none, env: r.env, why: r.why };
    return { ...r, words: [ws[0], ws[1], appended ? [ws[2].trim(), ...r.words.slice(inner.length)].join(' ') : r.words.join(' ')] };
  }
  const a = analyse(ws, opts);
  const cap = limits.jest;
  let out = ws;
  const added = [];
  const n = a ? limits[a.tool] : null;
  if (a && !a.has && a.simple && n) {
    const flag = flagFor(a.tool, n);
    out = [...ws.slice(0, a.at), ...(a.takes && !a.dashed ? ['--'] : []), flag, ...ws.slice(a.at)];
    added.push({ tool: a.tool, flag, via: null });
  }
  let why = null;
  if (cap && a?.tool === 'turbo' && ['jest', 'vitest', 'both'].includes(a.tests)) {
    const flag = flagFor('jest', cap);
    const turboAdded = added.length > 0;
    if (!a.simple) why = `the ${a.via} script's turbo run cannot be given more words`;
    else if (a.drops) why = `turbo's own -- may not reach it through what runs it in ${a.via ? `the ${a.via} script` : 'this command'}, as yarn 1 and some wrappers take one for themselves`;
    else if (!a.via) out = [...out, ...(a.dashed ? [] : ['--']), flag];
    else if (a.takes) out = [...out, ...(a.dashed || turboAdded ? [] : ['--']), '--', flag];
    else if (a.passed || turboAdded) out = [...out, '--', flag];
    else why = `turbo's -- would be the first word the ${a.via} script is given, which some package managers drop`;
    if (!why) added.push({ tool: a.tests, flag, via: 'turbo' });
  }
  // Vitest reads no JEST_WORKER_CAP, so tasks that start only Vitest ask for none.
  if (!cap || a?.tests === 'vitest' || added.some((x) => x.tool !== 'turbo')) return { ...none, words: out, added };
  if (!why) {
    if (!a) why = scriptState(ws, opts) === 'unknown' ? `the ${scriptOf(ws, pkg).script} script may start Jest through a command this does not follow` : null;
    else if (a.tool === 'jest') why = a.has ? null : `the ${a.via} script cannot be given --maxWorkers as one simple command`;
    else if (a.tests === 'unknown') why = 'not every task the turbo run names is a script that starts Jest or Vitest as one simple command';
  }
  return { ...none, words: out, added, env: why ? { JEST_WORKER_CAP: cap } : null, why };
}

// Why a §4 command item starts an unbounded run, with its bounded form, or null: `cmd` and `dir` as
// parseCommandItem gives them, `root` the repo (null reads no package.json), `limits` as bound takes
// them, Jest's defaulting to 4 and turbo's to 1 so a profile with neither row still gets a proposal.
export function unbounded(cmd, { root, dir = '.', limits = {} }) {
  if (COMPOUND.test(cmd)) return null;
  const ws = words(cmd);
  const opts = root ? { cwd: join(root, dir) } : { scripts: {} };
  const a = analyse(ws, opts);
  if (!a || a.has || !a.simple) return null;
  const n = limits[a.tool] ?? (a.tool === 'jest' ? 4 : 1);
  const what = a.tool === 'jest' ? 'starts Jest with no worker cap' : 'starts turbo run with no --concurrency';
  return { tool: a.tool, why: a.via ? `runs the ${a.via} script, which ${what}` : what, bounded: bound(ws, { [a.tool]: n }, opts).words.join(' ') };
}
