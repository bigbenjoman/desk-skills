// Whether a command starts Jest or `turbo run` without a bound on its workers, and the command with
// one added. Pure, so desk-env (drift's UNBOUND line) and locked-run.mjs (with-lock.sh) share it.
//
// A command starts Jest or `turbo run` (or `turbo <task>`, its short form) when its own words do, after
// an `env`, VAR=value words, a `mise exec … --` prefix, a one-off runner (npx, bunx, pnpm exec) or, for
// turbo, a package manager running its binary (`pnpm turbo run test`), or when it runs a package.json
// script (`bun|npm|pnpm|yarn run <script>`, `npm|pnpm|yarn test`, or the script's bare name, which npm
// does not take) whose own command does. A turbo run is also found behind a wrapper (`dotenv -- pnpm
// turbo test`, wrapAt) and through scripts that run other scripts (follow); Jest is not. A script is
// looked up in the package the command that names it runs in, which a flag (`pnpm -C web test`) or a `cd`
// may move from the one the row starts in (pkgOf). Jest's bound is
// --maxWorkers, turbo's --concurrency; a command or script that already sets it is left alone. A
// command's own flags end at its first `--`, so the bound goes in before it and a flag after it is not the tool's. A script is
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
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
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
// The package a command runs in, which every script it names is looked up in: its directory, its scripts
// (`scripts` where given), the workspace list standing in for the one read there, whether it is a pnpm
// workspace's root, whose own scripts `pnpm -w` runs, and its repo's yarn (yarnOf's). A command that
// moves to another directory or package goes on from inDir's or away's. `pkg` is one made already.
const pkgOf = ({ cwd = process.cwd(), scripts = null, workspaces = null, pkg = null } = {}) => pkg
  ?? { cwd: resolve(cwd), scripts: scripts ?? readScripts(cwd), workspaces, root: existsSync(join(cwd, 'pnpm-workspace.yaml')), get yarn() { return yarnOf(cwd); } };
// A package whose directory and scripts are not known.
const NO_PKG = { cwd: null, scripts: {}, workspaces: null, root: false, yarn: null, away: true };
// The same on another filesystem, where no directory a command names is one here either.
const REMOTE_PKG = { ...NO_PKG, remote: true };
// Commands that run the one they are given in a container or on another machine.
const REMOTE = new Set(['colima', 'ddev', 'devcontainer', 'docker', 'docker-compose', 'fly', 'flyctl', 'heroku', 'k3s', 'kubectl', 'lando', 'limactl', 'minikube', 'multipass', 'nerdctl', 'oc', 'podman', 'podman-compose', 'sail', 'ssh', 'vagrant', 'wsl']);
const isRemote = (ws) => ws.some((x) => REMOTE.has(plainName(x)));
// Another package of `pkg`'s workspace, picked by name: its scripts are not looked up. `from` is `pkg`.
const away = (pkg) => ({ ...pkg, scripts: {}, away: true, from: pkg });
// The package in the directory `dir`, as a command run in `pkg` names it.
function inDir(pkg, dir) {
  if (pkg.remote) return pkg;
  const d = dir.replace(/^(['"])(.*)\1$/, '$2');
  if (!d || /^[-~]|[$*?`\\'"]/.test(d) || (pkg.away && !isAbsolute(d))) return NO_PKG;
  const cwd = resolve(pkg.cwd ?? '/', d);
  return cwd === pkg.cwd && !pkg.away ? pkg : pkgOf({ cwd });
}
// The value of the last flag among `ws` that `re` matches, given after its `=` or as the next word, or null.
function flagValue(ws, re) {
  let v = null;
  ws.forEach((x, i) => { const m = re.exec(x); if (m) v = m[1] ?? ws[i + 1] ?? ''; });
  return v;
}
// The flags that name the directory a package manager, or a wrapper, runs its command in.
const PM_DIR = /^(?:-C|--cwd|--dir|--prefix)(?:=(.*))?$/;
const WRAPPER_DIR = /^(?:-C|--cd|--chdir|--cwd)(?:=(.*))?$/;
// The flags that pick other packages to run in (npm's -w is one too).
const PICKS = /^(?:--filter|--filter-prod|-F|--workspace|--workspaces|--ws|-ws|-r|--recursive|--parallel)(?:=|$)/;
const isNpm = (pm) => pm === 'npm' || pm === 'npx';
// The package `pm`, given its own `flags` in `pkg`, runs its script or binary in.
function placed(pm, flags, pkg) {
  const dir = flagValue(flags, PM_DIR);
  let p = dir === null ? pkg : inDir(pkg, dir);
  if (pm === 'pnpm' && !p.root && flags.some((x) => /^(?:-w|--workspace-root)$/.test(x))) {
    let d = p.away ? null : p.cwd;
    while (d && !existsSync(join(d, 'pnpm-workspace.yaml'))) d = dirname(d) === d ? null : dirname(d);
    p = d ? inDir(p, d) : away(p);
  }
  return flags.some((x) => PICKS.test(x) || (isNpm(pm) && /^-w(?:=|$)/.test(x))) ? away(p) : p;
}

// turbo's binary, with the version a one-off runner may name (`npx turbo@2`).
const TURBO = /^turbo(?:@.+)?$/;
// The package managers' and one-off runners' own flags that take their value as the next word.
export const PM_VALUE = new Set(['--filter', '--filter-prod', '-F', '-C', '--dir', '--cwd', '--package', '-p', '--workspace']);
// The index in `w`, at or after `i`, of the first word that is not one of `pm`'s flags or a flag's value.
function pastPmFlags(pm, w, i) {
  while (w[i]?.startsWith('-') && w[i] !== '--') i += PM_VALUE.has(w[i]) || w[i] === '--prefix' || (isNpm(pm) && w[i] === '-w') ? 2 : 1;
  return i;
}
// The binary a package manager or one-off runner runs, past its own flags, its exec word and a cross-env:
// { i: its index in `w`, exec: whether an exec word, a runner or cross-env names it as one, sure: whether
// no flag or workspace name came before it, pkg: the package it runs in }, or null. bun and yarn also run
// a binary through `run`, where that package has no script of its name; npm runs one only through exec.
function binOf(w, pkg) {
  const pm = basename(w[0] ?? '');
  const npm = pm === 'npm';
  let exec = RUNNERS.has(pm);
  if (!PMS.has(pm) && !exec) return null;
  const skipFlags = (i) => pastPmFlags(pm, w, i);
  let i = skipFlags(1);
  const sure = i === 1;
  const workspace = pm === 'yarn' && w[i] === 'workspace';
  if (workspace) i = skipFlags(i + 2);
  const here = (to) => { const p = placed(pm, w.slice(1, to), pkg ?? NO_PKG); return workspace ? away(p) : p; };
  if (!exec) {
    if (['exec', 'x', 'dlx'].includes(w[i])) { i = skipFlags(i + 1); exec = true; }
    else if (npm) return null;
    else if (w[i] === 'run' && ['bun', 'yarn'].includes(pm) && pkg) {
      const j = skipFlags(i + 1);
      if (here(j).scripts[basename(w[j] ?? '')] === undefined) i = j;
    }
  }
  const at = here(i);
  if (w[i] === '--') i++;
  const env = plainName(w[i] ?? '');
  if (CROSS_ENV.test(env) || (exec && env === 'env')) { i = pastEnv(w, i); exec = true; if (w[i] === '--') i++; }
  return { i, exec, sure: sure && !workspace, pkg: at };
}
// binOf's answer where that binary is turbo, else null.
function turboAt(w, pkg) {
  const bin = binOf(w, pkg);
  return bin && TURBO.test(basename(w[bin.i] ?? '')) ? bin : null;
}

const plainName = (x) => basename(x).replace(/(?:@.+|\.[cm]?js)$/, '');
const CROSS_ENV = /^cross-env(?:-shell)?$/;
// The index in `w`, at or after `i`, past each env or cross-env, its flags and its VAR=value words. An env
// with a flag that does more than set variables (`-C <dir>`) is not passed: wrapAt reads it.
function pastEnv(w, i = 0) {
  let j = i;
  const name = plainName(w[j] ?? '');
  if (name === 'env' || CROSS_ENV.test(name)) j++;
  if (name === 'env') {
    while (/^(?:-|-i|--ignore-environment|-u|--unset(?:=.*)?)$/.test(w[j] ?? '')) j += /^(?:-u|--unset)$/.test(w[j]) ? 2 : 1;
    if (w[j]?.startsWith('-')) return i;
  }
  while (ASSIGN.test(w[j] ?? '')) j++;
  return j === i ? i : pastEnv(w, j);
}
// The command past what only sets up its environment. -> the remaining words.
function pastSetup(ws) {
  const w = ws.slice(pastEnv(ws));
  const mise = basename(w[0] ?? '') === 'mise' && w[1] === 'exec' && w.includes('--') && flagValue(flagsOf(w), WRAPPER_DIR) === null;
  return mise ? pastSetup(w.slice(w.indexOf('--') + 1)) : w;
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
  return turbo ? w.slice(turbo.i) : past(w);
}

// The index in `w`, at or after `i`, of the first word that is not one of turbo's flags or a flag's value.
function pastTurboFlags(w, i) {
  while (w[i]?.startsWith('-') && w[i] !== '--') i += TURBO_VALUE.has(w[i]) || /^(?:--filter|-F)$/.test(w[i]) ? 2 : 1;
  return i;
}

// Commands that only run the one named after them, with their flags that take the next word as a value.
const WRAPPERS = new Map(Object.entries({
  dotenv: ['-e', '-v', '-c', '-f'], 'dotenv-cli': ['-e', '-v', '-c', '-f'],
  dotenvx: ['-e', '-f', '-fv', '-fk', '--env', '--env-file', '--env-vault-file', '--env-keys-file'],
  'env-cmd': ['-e', '-f', '-r', '--environments', '--file', '--rc-file'],
  env: ['-C', '-u', '--chdir', '--unset'], caffeinate: ['-t', '-w'], ionice: ['-c', '-n', '--class', '--classdata'], nice: ['-n', '--adjustment'], nohup: [],
  stdbuf: ['-i', '-o', '-e'], time: ['-f', '-o'], timeout: ['-k', '-s', '--kill-after', '--signal'], gtimeout: ['-k', '-s', '--kill-after', '--signal'],
  'xvfb-run': ['-e', '-f', '-n', '-p', '-s', '-w', '--auth-file', '--error-file', '--server-args', '--server-num', '--wait'],
}));
// Commands whose later words are their own (a test filter, a task's arguments), never a command they run.
const TAKES_WORDS = new Set(['ava', 'craco', 'cypress', 'jest', 'lerna', 'mocha', 'nx', 'playwright', 'pytest', 'react-scripts', 'tap', 'turbo', 'vitest']);
// A package manager's words that are not a binary: they run scripts.
const RUNS_SCRIPTS = new Set(['m', 'multi', 'recursive', 'run', 'run-script', 'start', 't', 'test', 'tst', 'workspace', 'workspaces']);

// Where the command a wrapper runs starts in `ws`: { at, loose, pkg } or null where `ws` is no wrapper. It
// is the words after the wrapper's `--` (`dotenv -e .env -- pnpm turbo test`), those after a known
// wrapper's own flags, or, for any other command, from the first package manager, one-off runner,
// cross-env or `turbo … run` that is not a flag's value. A package script, and what a package manager runs
// in a package it picks by name, is no wrapper unless WRAPPERS names it. `loose` is whether a `--` in that
// command may not arrive, as the wrapper, npm or yarn 1 may take it; `pkg` is the package it runs in,
// which is not known behind a container or another machine (REMOTE).
function wrapAt(ws, pkg) {
  const w = pastSetup(ws);
  const pm = basename(w[0] ?? '');
  const managed = PMS.has(pm) || RUNNERS.has(pm);
  const bin = managed ? binOf(w, pkg) : { i: 0, exec: true, sure: true, pkg };
  if (!bin || !w[bin.i]) return null;
  const { i, exec, sure } = bin;
  const name = plainName(w[i]);
  if (!exec && (RUNS_SCRIPTS.has(name) || PM_COMMANDS.has(name) || bin.pkg.scripts[w[i]] !== undefined || (!sure && !WRAPPERS.has(name)))) return null;
  const dash = w.indexOf('--', i + 1);
  const end = dash < 0 ? w.length : dash;
  const values = WRAPPERS.get(name);
  let k;
  if (values) {
    const skipFlags = (j) => { while (j < end && (w[j].startsWith('-') || ASSIGN.test(w[j]))) j += values.includes(w[j]) ? 2 : 1; return j; };
    k = skipFlags(i + 1);
    // dotenvx's `run`, or timeout's duration.
    if (/^(?:run|\d[\d.]*[smhd]?)$/.test(w[k] ?? '')) k = skipFlags(k + 1);
  } else {
    const starts = (x, n) => PMS.has(basename(x)) || RUNNERS.has(basename(x)) || CROSS_ENV.test(plainName(x)) || (TURBO.test(basename(x)) && w[pastTurboFlags(w, n + 1)] === 'run');
    k = w.findIndex((x, n) => n < end && (n === i ? managed : n > i && !w[n - 1].startsWith('-')) && starts(x, n));
  }
  let loose = k !== i;
  if (k < 0 || k >= end) {
    if (dash < 0) return null;
    k = dash + 1;
    loose = false;
  }
  const takes = pm === 'npm' || (pm === 'yarn' && pkg.yarn !== 2);
  loose ||= takes && (w.includes('workspace') || !w.slice(0, i).includes('--'));
  const dir = flagValue(w.slice(i + 1, k), WRAPPER_DIR);
  if (!w[k] || w.slice(0, k).some((x) => COMPOUND.test(x)) || w.slice(i, k).some((x, n) => TAKES_WORDS.has(plainName(x)) && !(n && w[i + n - 1].startsWith('-')))) return null;
  // A known wrapper's own words are flags and their values, which name no other command.
  const from = !values && isRemote(w.slice(i, k)) ? REMOTE_PKG : bin.pkg;
  return { at: ws.length - w.length + k, loose, pkg: dir === null ? from : inDir(from, dir) };
}

// The last command of a line, the one that words added to the line's end reach.
const lastOf = (s) => s.split(/&&|\|\||[;|]/).pop();
// That command of a line run in `pkg`, and the package it runs in once each `cd` before it is done:
// { ws, pkg }. One in a subshell of its own (`(cd web && tsc) && …`) moves nothing after it. A last command
// inside a string given to a container or another machine (`docker exec web sh -c 'tsc && …'`) runs there.
function lastIn(line, pkg) {
  const last = lastOf(line);
  const head = line.slice(0, line.length - last.length); // cut-ok: splits a command at its last operator
  const [closed] = /^(?:[^'"]|'[^']*'|"[^"]*")*/.exec(head);
  if (closed.length < head.length && isRemote(words(lastOf(closed)))) return { ws: words(last), pkg: REMOTE_PKG };
  let [at, was] = [pkg, NO_PKG];
  const stack = [];
  for (const part of head.replace(/\([^()]*\)/g, ' ').split(/[;&|]+/)) {
    const [cmd, ...args] = words(part);
    const [dir, ...more] = args.filter((x) => !/^-[-LP]$/.test(x));
    let to = at;
    if (cmd === 'popd') to = stack.pop() ?? NO_PKG;
    else if (cmd === 'cd' || cmd === 'pushd') {
      if (cmd === 'pushd') stack.push(at);
      to = dir === '-' ? was : inDir(at, more.length ? '' : dir ?? '');
    } else if ([cmd, ...args].some((x) => /^\(?(?:cd|pushd|popd)$/.test(x ?? ''))) to = NO_PKG;
    if (to !== at) [at, was] = [to, at];
  }
  return { ws: words(last), pkg: at };
}

// The command `ws` comes to, past every wrapper (wrapAt) and package script, each script's own words
// followed by those it is passed: { ws, pkg, lost, drops }. `pkg` is the package it runs in, `lost` whether
// npm keeps words added to the end of `ws` for itself, `drops` whether a `--` among them may not arrive. A
// compound command is followed no further, unless `last`, which follows the last command of each script,
// the one added words reach. `seen` holds each script followed so far (scriptKey's).
const scriptKey = (s) => `${s.pkg.cwd}\0${s.script}`;
function follow(ws, pkg, last = false, seen = []) {
  const end = { ws, pkg, lost: false, drops: false };
  if ((!last && ws.some((x) => COMPOUND.test(x))) || toolOf(ws, pkg)) return end;
  const wrap = wrapAt(ws, pkg);
  if (wrap) {
    const r = follow(ws.slice(wrap.at), wrap.pkg, last, seen);
    return { ...r, drops: r.drops || wrap.loose };
  }
  const s = scriptOf(ws, pkg);
  const body = s?.pkg.scripts[s.script];
  if (typeof body !== 'string' || s.picked || seen.includes(scriptKey(s))) return end;
  const dash = s.extra.indexOf('--');
  const npm = s.pm === 'npm';
  let passed = s.extra;
  if (npm) passed = dash < 0 ? [] : s.extra.slice(dash + 1);
  else if (s.pm === 'yarn' && pkg.yarn === 1 && dash >= 0) passed = s.extra.filter((_, n) => n !== dash);
  const step = last ? lastIn(body, s.pkg) : { ws: words(body), pkg: s.pkg };
  const r = follow([...step.ws, ...passed], step.pkg, last, [...seen, scriptKey(s)]);
  return { ws: r.ws, pkg: r.pkg, lost: r.lost || (npm && dash < 0), drops: r.drops || (s.pm === 'yarn' && (pkg.yarn === null || (pkg.yarn === 1 && dash < 0))) };
}

// The tool a command's own words start: { tool: 'jest' | 'turbo', args, pkg, from, start, at, loose } or
// null. `args` are its own words, less turbo's `run`; `pkg` is the package it runs in, `from` the index in
// `ws` of the tool, `start` the one its words begin at, and `at` the one its bound goes in at (its first
// `--`, else the end). `loose` says what becomes of a turbo's own `--`: 'npm' (through exec) or 'yarn'
// (yarn 1) where that package manager takes the first one and the flags before it for itself, having no
// `--` of its own yet; '?' where it may not arrive (a yarn of no known version, or yarn 1's `workspace`,
// which drops two); else null.
function toolOf(ws, pkg) {
  const w = pastFlags(ws, pkg);
  const at = (start) => { const i = ws.indexOf('--', start); return i < 0 ? ws.length : i; };
  if (basename(w[0] ?? '') === 'jest') { const from = ws.length - w.length; return { tool: 'jest', args: w.slice(1), pkg, from, start: from + 1, at: at(from + 1), loose: null }; }
  if (!TURBO.test(basename(w[0] ?? ''))) return null;
  const from = ws.length - w.length;
  const before = ws.slice(0, from).map((x) => basename(x));
  const pm = ['npm', 'yarn'].find((x) => before.includes(x));
  const dashes = pm ? before.slice(before.indexOf(pm)).filter((x) => x === '--').length : 0;
  // `yarn turbo -- <words>`, `npm exec turbo -- <words>`: the `--` is the package manager's.
  const first = pm && !dashes && w[1] === '--' ? 2 : 1;
  const i = pastTurboFlags(w, first);
  if (!w[i] || w[i] === '--' || TURBO_COMMANDS.has(w[i])) return null;
  const keeps = !pm || (pm === 'yarn' && pkg?.yarn === 2);
  let loose = null;
  if (!keeps && pm === 'yarn' && before.includes('workspace')) loose = '?';
  else if (!keeps && !dashes && first === 1) loose = pm === 'npm' ? 'npm' : pkg?.yarn === 1 ? 'yarn' : '?';
  return { tool: 'turbo', args: [...w.slice(first, i), ...w.slice(w[i] === 'run' ? i + 1 : i)], pkg: turboAt(pastSetup(ws), pkg)?.pkg ?? pkg, from, start: from + first, at: at(from + first), loose };
}

// `ws` with the words a package manager passes to turbo put after a `--` of its own, so that it takes
// none of them for itself, or null where they need none: a loose turbo's under npm or yarn 1, and those
// yarn 1 gives a script that is one turbo run.
function dashedFor(ws, pkg) {
  const t = toolOf(ws, pkg);
  let i = t?.loose === 'npm' ? t.from : t?.loose === 'yarn' ? t.from + 1 : -1;
  const s = t ? null : scriptOf(ws, pkg);
  if (s?.pm === 'yarn' && s.extra.length && !s.extra.includes('--') && pkg.yarn === 1) {
    const body = follow(words(s.pkg.scripts[s.script]), s.pkg);
    if (!body.ws.some((x) => COMPOUND.test(x)) && toolOf(body.ws, body.pkg)?.tool === 'turbo') i = ws.length - s.extra.length;
  }
  if (i < 0) return null;
  const d = ws.indexOf('--', i);
  return [...ws.slice(0, i), '--', ...ws.slice(i).filter((_, n) => n !== d - i)];
}

// Package manager commands that win over a script of the same name.
export const PM_COMMANDS = new Set(['add', 'audit', 'config', 'create', 'dlx', 'env', 'exec', 'i', 'init', 'install', 'link', 'pack', 'patch', 'publish', 'remove', 'rm', 'run', 'set', 'store', 'unlink', 'up', 'update', 'upgrade', 'why', 'x']);
// The package.json script a command run in `pkg` (pkgOf's) runs: { pm, script, extra, pkg, picked } or
// null. `extra` are the words after its name and `pkg` the package that holds it: the one in the directory
// a flag names (`-C`, `--cwd`, `--prefix`), or the workspace's root for `pnpm -w`. A flag before the name
// that picks other packages (`--filter`, `-r`) gives null. npm reads its flags after the name too, up to a
// `--`: one there gives the script of this package as a guess, `picked`, which holds for Jest alone.
function scriptOf(ws, pkg) {
  const w = past(ws);
  const pm = basename(w[0] ?? '');
  if (!PMS.has(pm)) return null;
  const long = pm === 'npm' || pm === 'pnpm';
  let i = pastPmFlags(pm, w, 1);
  const run = w[i] === 'run' || (long && w[i] === 'run-script');
  if (run) i = pastPmFlags(pm, w, i + 1);
  const script = !run && long && /^(?:t|tst)$/.test(w[i] ?? '') ? 'test' : w[i];
  if (!script || script.startsWith('-')) return null;
  const extra = w.slice(i + 1);
  const named = placed(pm, w.slice(1, i), pkg);
  if (named.away && !pkg.away) return null;
  const at = pm === 'npm' ? placed(pm, flagsOf(extra), named) : named;
  const picked = !!at.away && !named.away;
  if (picked && !at.from) return null;
  const holds = picked ? at.from : at;
  const bare = pm !== 'npm' && !PM_COMMANDS.has(script) && !(pm === 'bun' && ['build', 'test'].includes(script)) && typeof holds.scripts[script] === 'string';
  return run || bare || (script === 'test' && pm !== 'bun') ? { pm, script, extra, pkg: holds, picked } : null;
}
// The package.json script that `ws`, run in `cwd`, runs: { script, cwd: its package's directory } or null.
export function scriptAt(ws, cwd) {
  const s = scriptOf(ws, pkgOf({ cwd }));
  return s && { script: s.script, cwd: s.pkg.cwd };
}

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
  if (MENTIONS_JEST.test(body) || t || toolOf(follow(words(body), NO_PKG).ws, NO_PKG)) return 'unknown';
  const opaque = body.split(/&&|\|\||[;|]/).some((part) => {
    const w = pastFlags(words(part));
    const first = basename(w[0] ?? '');
    return (PMS.has(first) && !(first === 'bun' && w[1] === 'test')) || RUNNERS.has(first) || LAUNCHERS.test(first);
  });
  return opaque ? 'unknown' : 'none';
}

// The packages of the workspace the directory `at` is the root of, or else is listed in.
function workspaceOf(at) {
  for (let d = at; ; d = dirname(d)) {
    const pkgs = workspacePackages(d);
    if (pkgs.length || pkgs.partial) return d === at || pkgs.some((p) => join(d, p.dir) === at) ? pkgs : [];
    if (dirname(d) === d) return [];
  }
}

// What the tasks a `turbo run` names start, across every workspace package its filters leave in that
// has that script: 'jest', 'vitest' or 'both' only where each starts one as classify's 'jest' or
// 'vitest', so all take the flag; 'capped' or 'none' where no Jest is left without a cap; else
// 'unknown', as it is for a package list workspacePackages marks partial. The packages are those of the
// workspace `pkg`, the package the run starts in, is the root of or one of; its `workspaces`
// (workspacePackages' list) stands in for reading them.
function turboTests(args, pkg) {
  const { tasks, filters, dir } = turboArgs(args);
  const all = pkg.workspaces ?? (pkg.cwd ? workspaceOf(resolve(pkg.cwd, dir)) : []);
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
function scriptState(ws, pkg) {
  const s = scriptOf(ws, pkg);
  if (!s) return 'none';
  const body = s.pkg.scripts[s.script];
  return typeof body === 'string' ? classify(body) : 'unknown';
}

// What `ws` starts, with `scripts` (else `cwd`'s package.json) for a script it runs:
// -> { tool, via: null | script, cwd, drops, simple, has, takes, dashed, at, passed, tests, args } or null
// where it starts neither tool. `cwd` is the directory turbo runs in, or the one whose package.json holds
// a Jest script (null where not known), `drops` is whether what runs it may drop turbo's `--`, `simple` is
// false for a script that is not one simple command or holds a `--`, `has` whether the bound is set
// already, `takes` whether what runs the script takes its first `--` for itself (npm, and yarn 1 for a
// turbo run), `dashed` whether the command has a `--` already, `at` where the bound goes in (a script's:
// the end), `passed` how many words reach the script, and `tests` for a turbo run what its tasks start
// (turboTests' states). `args` are the tool's own words (for a script, its flags and those passed to it).
// Behind a wrapper, or a script that runs another, only a turbo run is given. The `drops` option says
// something outside `ws` may drop its `--`, and `pkg` (pkgOf's) stands for the other options.
export function analyse(ws, { drops: outer = false, ...opts } = {}) {
  const after = (xs) => (xs.includes('--') ? xs.slice(xs.indexOf('--') + 1) : []);
  const testsOf = (t, extra = []) => ([...after(t.args), ...extra].some((a) => FLAG.jest.test(a) || FLAG.vitest.test(a)) ? 'capped' : turboTests(t.args, t.pkg));
  const pkg = pkgOf(opts);
  const own = toolOf(ws, pkg);
  if (own) {
    return { tool: own.tool, via: null, cwd: own.pkg.cwd, drops: outer || own.loose === '?', simple: true, has: flagsOf(own.args).some((a) => FLAG[own.tool].test(a)), takes: false,
      dashed: own.args.includes('--'), at: own.at, passed: 0, tests: own.tool === 'turbo' ? testsOf(own) : null, args: own.args };
  }
  const wrap = wrapAt(ws, pkg);
  if (wrap) {
    const a = analyse(ws.slice(wrap.at), { pkg: wrap.pkg, drops: outer || wrap.loose });
    return a?.tool === 'turbo' ? { ...a, at: a.at + wrap.at } : null;
  }
  const s = scriptOf(ws, pkg);
  if (!s) return null;
  const body = s.pkg.scripts[s.script];
  if (typeof body !== 'string') return null;
  const end = follow(words(body), s.pkg, false, [scriptKey(s)]);
  const t = toolOf(end.ws, end.pkg);
  if (!t || (t.tool === 'turbo' ? s.picked : !toolOf(words(body), s.pkg))) return null;
  const takes = s.pm === 'npm' || (s.pm === 'yarn' && t.tool === 'turbo' && pkg.yarn === 1);
  const dashed = s.extra.includes('--');
  // What reaches the script: npm keeps the words before its `--`; another runner passes them all on.
  const passed = takes && dashed ? after(s.extra) : s.pm === 'npm' ? [] : s.extra;
  const simple = !end.lost && !end.ws.some((x) => COMPOUND.test(x)) && t.loose !== 'npm' && !t.args.includes('--') && !passed.includes('--') && (takes || !dashed);
  const drops = outer || end.drops || ['yarn', '?'].includes(t.loose) || (s.pm === 'yarn' && pkg.yarn === null);
  return { tool: t.tool, via: s.script, cwd: t.tool === 'turbo' ? t.pkg.cwd : s.pkg.cwd, drops, simple, has: [...t.args, ...passed].some((a) => FLAG[t.tool].test(a)), takes, dashed, at: ws.length,
    passed: passed.length, tests: t.tool === 'turbo' ? testsOf(t, after(passed)) : null, args: [...flagsOf(t.args), ...flagsOf(passed)] };
}

// The tool (toolOf's) that words added to the end of `ws` reach: its own, or the last its script starts.
const lastTool = (ws, pkg) => { const end = follow(ws, pkg, true); return toolOf(end.ws, end.pkg); };

// Whether a flag added to the command line `cmd`, run in `cwd`, is given to a turbo run, which `cmd`
// starts last, itself or through its package script.
export function startsTurbo(cmd, cwd) {
  const { ws, pkg } = lastIn(cmd, pkgOf({ cwd }));
  return lastTool(unwrap(ws)?.inner ?? ws, pkg)?.tool === 'turbo';
}

// The --maxWorkers flags among the words a turbo run reads itself, or that npm would keep on the way to
// it: { cut: the indexes in `ws` of each and its value, cap: the last one's value, a whole number or a
// percentage, or null }. Each is tagged with its index and followed (follow) to where it arrives, so one
// that lands after turbo's own `--`, for its tasks, stays, and so does a wrapper's own.
function strayCap(ws, pkg) {
  const cut = new Set();
  let cap = null;
  const wrap = toolOf(ws, pkg) ? null : wrapAt(ws, pkg);
  if (wrap) {
    const r = strayCap(ws.slice(wrap.at), wrap.pkg);
    return { cut: new Set([...r.cut].map((i) => i + wrap.at)), cap: r.cap };
  }
  const tagged = ws.map((x, i) => (FLAG.vitest.test(x) ? `${x}\0${i}` : x));
  const { ws: end, pkg: at } = follow(tagged, pkg, true);
  const t = toolOf(end, at);
  if (t?.tool !== 'turbo') return { cut, cap };
  // A package manager that takes turbo's first `--` leaves the words up to the next one to turbo.
  const next = ['npm', 'yarn'].includes(t.loose) ? end.indexOf('--', t.at + 1) : t.at;
  const to = next < 0 ? end.length : next;
  for (let i = 0; i < ws.length; i++) {
    if (tagged[i] === ws[i]) continue;
    const p = end.indexOf(tagged[i]);
    if (p >= 0 && (p < t.start || p >= to)) continue;
    cut.add(i);
    let v = ws[i].split('=')[1];
    if (v == null && /^\d+%?$/.test(ws[i + 1] ?? '')) { v = ws[++i]; cut.add(i); }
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
// or yarn 1 starts is given a `--` of the package manager's (dashedFor), or it would keep the bounds. One
// behind a wrapper is bounded as the command it is there.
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
  const wrap = w || toolOf(ws, pkg) ? null : wrapAt(ws, pkg);
  if (wrap && lastTool(ws, pkg)?.tool === 'turbo') {
    const r = bound(ws.slice(wrap.at), limits, { pkg: wrap.pkg, drops: opts.drops || wrap.loose });
    return { ...r, words: [...ws.slice(0, wrap.at), ...r.words] };
  }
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
    if (!a) why = scriptState(ws, pkg) === 'unknown' ? `the ${scriptOf(ws, pkg).script} script may start Jest through a command this does not follow` : null;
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
