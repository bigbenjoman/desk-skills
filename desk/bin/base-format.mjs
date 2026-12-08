// A batch base red only on checks a format or codegen run fixes (config §4 "Checks a format or codegen
// run fixes") is fixed by the pass: §4 Format or §4 Codegen is run in the base's own worktree, what it
// changes is committed, and the commit is pushed as a fast-forward, never forced. The settle verb that
// decides it is pass/settle.mjs baseFormat; this module maps the red checks and makes the run.
//
// The commands are the base's own merged scripts, which no reviewer read as one change, so they run with
// no key in their environment (keylessEnv, and with-lock.sh under DESK_NO_KEYS), and no git hook runs for
// the commit or the push. Every git call after them runs keyless too, but the push, which needs the
// pass's credentials. What a command could plant for a later git call with the pass's credentials (the
// base-sync merge and push, a fetch) is checked after the commands, on every outcome, and a run that
// planted any of it is not pushed:
//  - git config: the commands get a scratch global config and no system one (isolatedEnv), so a
//    `git config --global` they run writes nowhere shared. In every file git reads with the pass's own
//    environment (the repo's config, which every ticket worktree shares, the global and XDG ones, and
//    their includes) only the keys that make git run a program or reach a host (SECURITY_KEY) are
//    compared, and only those that changed are put back (securityEntries, restoreSecurity), so the branch
//    keys a worker's `git push -u` writes there meanwhile are left as they are. The pass's git calls in
//    other checkouts of the repository read files the base worktree does not (the main checkout's
//    config.worktree, each linked worktree's, an include whose condition holds only there), so each of
//    those, and each file any include names, is compared and put back the same way, read by itself.
//  - git hooks: the hooks directory git reads (`--git-path hooks`, which follows core.hooksPath, and the
//    common one) is put back file by file (snapHooks, restoreHooks). A hooks path that is not a directory
//    (core.hooksPath=/dev/null) holds no hook, and is only checked to be one still.
// Files under HOME are not walled off otherwise (until a filesystem sandbox, as with-lock.sh's worker
// runs), so a command can still read them, and a file it writes there that git does not read as config
// or hooks is not checked. A process a command leaves behind is stopped with its process group when the
// command ends (the caller's run, baseline.mjs runItem `reap`), but one that leaves the group is not.
//
// The push starts a preview build, so it holds the base's preview-build slot, as every base push does
// (base-sync.mjs syncBase): it is taken right before the push, and a busy one pushes nothing. A slot
// already busy before the commands runs nothing.
//
// What it did is kept in <state>/base-format.json, one entry per red spell: { [ranId]: { at, sha, redHead,
// outcome, commit?, why? } }, so each spell is run at most once and a base still red after it goes on as before.
import { readFileSync, writeFileSync, renameSync, mkdirSync, rmSync, mkdtempSync, lstatSync, statSync, readdirSync, readlinkSync, symlinkSync, chmodSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { secretEnvNames } from './env-secrets.mjs';
import { catchUp, checkQuote, git as baseGit, nonFastForward } from './base-sync.mjs';

const FILE = 'base-format.json';
export const RUN_TIMEOUT_MS = 10 * 60 * 1000;

// The fixes red base record `checks` ([{ name, jobs? }], base-red.mjs) needs, given §4 "Checks a format
// or codegen run fixes" (`map`, parseFixChecks' checks): a check is fixed by its own name's fix, else,
// for a summary check, by its failed jobs' where every one of them is named. -> { fixes: [kind], unmapped: [name] }
export function fixesFor(checks, map) {
  const of = new Map((map ?? []).map((c) => [c.name, c.fix]));
  const fixes = new Set();
  const unmapped = [];
  for (const c of checks ?? []) {
    if (of.has(c.name)) { fixes.add(of.get(c.name)); continue; }
    const jobs = c.jobs ?? [];
    if (jobs.length && jobs.every((j) => of.has(j))) { for (const j of jobs) fixes.add(of.get(j)); continue; }
    unmapped.push(c.name);
  }
  return { fixes: [...fixes].sort(), unmapped };
}

// `env` with every variable that holds a key left out (env-secrets.mjs, the list worker test runs clear),
// and DESK_NO_KEYS set so with-lock.sh clears them again for anything it starts.
function keylessEnv(env = process.env) {
  const drop = new Set(secretEnvNames(env));
  return { ...Object.fromEntries(Object.entries(env).filter(([k]) => !drop.has(k))), DESK_NO_KEYS: '1' };
}
// The commands' environment: keyless, with git reading (and `git config --global` writing) only the
// scratch file `global` as its global config, and no system config.
export function isolatedEnv(env, global) {
  return { ...keylessEnv(env), GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: '1' };
}

export function readRuns(state) {
  try { return JSON.parse(readFileSync(join(state, FILE), 'utf8')) ?? {}; } catch { return {}; }
}
export function writeRun(state, id, rec) {
  const runs = readRuns(state);
  // Only the newest few red heads are kept: an older one's head is never red again.
  const kept = Object.entries({ ...runs, [id]: rec }).sort(([, a], [, b]) => String(a.at).localeCompare(String(b.at))).slice(-50);
  mkdirSync(state, { recursive: true });
  const f = join(state, FILE);
  writeFileSync(`${f}.tmp`, `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`);
  renameSync(`${f}.tmp`, f);
}

const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// The git config keys that make git run a program, read another file as config or hooks, or reach a host
// or send a header other than the one asked: written by a command, the pass's next git call would act on
// it with the pass's credentials. Matched on the key as `git config --list` prints it (section and name
// lower-cased).
export const SECURITY_KEY = /^(?:credential\..+|extensions\..+|core\.(?:sshcommand|fsmonitor|hookspath|askpass|gitproxy|pager|editor|worktree|attributesfile|repositoryformatversion)|url\..+\.(?:insteadof|pushinsteadof)|include\.path|includeif\..+\.path|remote\..+|http\..+|filter\..+|diff\..+\.(?:textconv|command)|merge\..+\.driver|gpg\..+|sequence\.editor|uploadpack\..+|protocol\..+|safe\.directory)$/i;
const isInclude = (k) => /^(?:include\.path|includeif\..+\.path)$/i.test(k);
const keyOf = (entry) => { const nl = entry.indexOf('\n'); return nl < 0 ? entry : entry.slice(0, nl); };

// The SECURITY_KEY entries of `git config --list --show-origin -z` output (`listZ`, read in `path`), by
// where each is read from: a config file's absolute path, or the origin as git gives it for one that is
// not a file (`command line:`). -> Map(origin -> [`key\nvalue`], in the order git reads them)
export function securityEntries(listZ, path) {
  const by = new Map();
  const parts = String(listZ ?? '').split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [origin, entry] = [parts[i], parts[i + 1]];
    if (!SECURITY_KEY.test(keyOf(entry))) continue;
    const at = origin.startsWith('file:') ? resolve(path, origin.slice(5)) : origin;
    if (!by.has(at)) by.set(at, []);
    by.get(at).push(entry);
  }
  return by;
}
// The keys whose entries differ between two securityEntries maps, by origin. -> Map(origin -> Set(key))
function securityDiff(was, now) {
  const out = new Map();
  const sorted = (xs) => [...(xs ?? [])].sort();
  for (const o of new Set([...was.keys(), ...now.keys()])) {
    const [a, b] = [sorted(was.get(o)), sorted(now.get(o))];
    const keys = new Set();
    for (const e of new Set([...a, ...b])) if (a.filter((x) => x === e).length !== b.filter((x) => x === e).length) keys.add(keyOf(e));
    if (keys.size) out.set(o, keys);
  }
  return out;
}

// Puts back, in each config file, the SECURITY_KEY keys that differ from `was` (securityEntries before the
// commands), and no other key: each is unset in that file, then its old values added back in order. An
// include is put back first, as removing one changes which files are read. A file of `made` (one that was
// not there before the commands) that holds no entry once put back is removed. `list()` reads the config
// as the pass's git calls would (-z, --show-origin); `git(args)` runs git to write it.
//   -> { changed: [origin put back], left: [origin still not as before] }
export function restoreSecurity({ path, was, list, git, made = new Set() }) {
  const changed = new Set();
  for (let round = 0; round < 4; round += 1) {
    const l = list();
    if (!l.ok) return { changed: [...changed], left: [`the git config could not be read: ${firstLine(l.out)}`] };
    const diff = securityDiff(was, securityEntries(l.out, path));
    if (!diff.size) return { changed: [...changed], left: [] };
    const incl = [...diff].map(([o, ks]) => [o, new Set([...ks].filter(isInclude))]).filter(([, ks]) => ks.size);
    for (const [o, ks] of incl.length ? incl : [...diff]) {
      changed.add(o);
      // Not a file (a command-line or environment origin): nothing to put back, and the re-read says so.
      if (!o.startsWith('/')) continue;
      for (const k of ks) {
        git(['config', '--file', o, '--unset-all', k]);
        for (const e of (was.get(o) ?? []).filter((x) => keyOf(x) === k)) {
          const nl = e.indexOf('\n');
          git(['config', '--file', o, '--add', k, nl < 0 ? 'true' : e.slice(nl + 1)]);
        }
      }
      if (made.has(o) && existsSync(o)) {
        const rest = git(['config', '--file', o, '--list']);
        if (rest.ok && !rest.out) rmSync(o, { force: true });
      }
    }
  }
  const l = list();
  const left = l.ok ? [...securityDiff(was, securityEntries(l.out, path)).keys()] : [`the git config could not be read: ${firstLine(l.out)}`];
  return { changed: [...changed], left };
}

// The config files of this repository that the base worktree's git does not read but the pass's git calls
// in another checkout of it do: the main checkout's `<common>/config.worktree` and each linked worktree's
// `<common>/worktrees/*/config.worktree`. -> [absolute path], there or not
export function worktreeConfigs(common) {
  if (!common) return [];
  let names = [];
  try { names = readdirSync(join(common, 'worktrees')); } catch { /* no linked worktree */ }
  return [join(common, 'config.worktree'), ...names.sort().map((n) => join(common, 'worktrees', n, 'config.worktree'))];
}
// The files the include entries of `byOrigin` (securityEntries) name, whatever their condition: a
// relative path is read from the including file's directory, `~/` from HOME. -> [absolute path]
export function includeTargets(byOrigin, home) {
  const out = [];
  for (const [o, entries] of byOrigin) {
    if (!o.startsWith('/')) continue;
    for (const e of entries) {
      const nl = e.indexOf('\n');
      if (nl < 0 || !isInclude(keyOf(e))) continue;
      const v = e.slice(nl + 1);
      if (v.startsWith('~/')) { if (home) out.push(join(home, v.slice(2))); }
      else out.push(resolve(dirname(o), v));
    }
  }
  return out;
}
const real = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };

// Every entry under `dir`, by its path in it: a directory's mode, a file's bytes and mode, a link's
// target. -> Map(rel -> { kind, data?, mode? }), or null where `dir` is not there.
// The directory itself is the entry '.', with the target it links to where it is a link.
function readTree(dir) {
  let root;
  try { root = lstatSync(dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const out = new Map([['.', { kind: 'root', data: root.isSymbolicLink() ? readlinkSync(dir) : null }]]);
  const walk = (rel) => {
    for (const n of readdirSync(join(dir, rel))) {
      const r = rel ? join(rel, n) : n;
      const p = join(dir, r);
      const s = lstatSync(p);
      if (s.isSymbolicLink()) out.set(r, { kind: 'link', data: readlinkSync(p) });
      else if (s.isDirectory()) { out.set(r, { kind: 'dir', mode: s.mode & 0o7777 }); walk(r); }
      else out.set(r, { kind: 'file', data: readFileSync(p), mode: s.mode & 0o7777 });
    }
  };
  walk('');
  return out;
}
const sameEntry = (a, b) => !!a && !!b && a.kind === b.kind && (a.kind === 'link' || a.kind === 'root' ? a.data === b.data
  : a.mode === b.mode && (a.kind === 'dir' || a.data.equals(b.data)));
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

// A hooks path that is there and is not a directory (core.hooksPath=/dev/null, a documented way to turn
// hooks off): git runs no hook from it, so there is nothing in it to snap; it is only to stay that way.
const NOT_DIR = 'not a directory';
const isThere = (p) => { try { lstatSync(p); return true; } catch (e) { if (e.code === 'ENOENT') return false; throw e; } };
// Each hooks directory of `dirs` as it is now. -> Map(dir -> readTree, or NOT_DIR)
export function snapHooks(dirs) {
  return new Map([...new Set(dirs.filter(Boolean))].map((d) => [d, isThere(d) && !isDir(d) ? NOT_DIR : readTree(d)]));
}
// Puts each directory of `snap` (snapHooks) back as it was: an entry made since is removed, a changed one
// written again, a removed one made again. -> { changed: [path], left: [dir still not as before] }
export function restoreHooks(snap) {
  const changed = [];
  const left = [];
  for (const [dir, was] of snap) {
    // One that is a directory now would have git run what is in it: what it was cannot be made again here.
    if (was === NOT_DIR) { if (isDir(dir)) { changed.push(dir); left.push(dir); } continue; }
    try {
      let root = null;
      try { root = lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (was === null) {
        if (root) { changed.push(dir); rmSync(dir, { recursive: true, force: true }); }
        continue;
      }
      // Gone, something not a directory in its place, or a link to somewhere else: it is made again as it
      // was (a link only removed, never what it points to), then filled below.
      const wasRoot = was.get('.');
      const nowRoot = root ? readTree(dir)?.get('.') : null;
      if (!root || !sameEntry(wasRoot, nowRoot) || !isDir(dir)) {
        changed.push(dir);
        rmSync(dir, { recursive: !root?.isSymbolicLink(), force: true });
        if (wasRoot.data) symlinkSync(wasRoot.data, dir);
        if (!isDir(dir)) mkdirSync(dir, { recursive: true });
      }
      const now = readTree(dir);
      // Children before their parents: a path sorts after the directory holding it.
      for (const r of [...now.keys()].filter((x) => x !== '.').sort().reverse()) {
        const [a, b] = [was.get(r), now.get(r)];
        if (sameEntry(a, b)) continue;
        changed.push(join(dir, r));
        if (a?.kind === 'dir' && b.kind === 'dir') chmodSync(join(dir, r), a.mode);
        else rmSync(join(dir, r), { recursive: true, force: true });
      }
      for (const r of [...was.keys()].filter((x) => x !== '.').sort()) {
        const [a, b] = [was.get(r), now.get(r)];
        if (sameEntry(a, b) || (a.kind === 'dir' && b?.kind === 'dir')) continue;
        const p = join(dir, r);
        if (!changed.includes(p)) changed.push(p);
        if (a.kind === 'dir') { mkdirSync(p, { recursive: true }); chmodSync(p, a.mode); }
        else if (a.kind === 'link') symlinkSync(a.data, p);
        else { writeFileSync(p, a.data, { mode: a.mode }); chmodSync(p, a.mode); }
      }
      const again = readTree(dir);
      if (again.size !== was.size || [...was].some(([r, a]) => !sameEntry(a, again.get(r)))) left.push(dir);
    } catch { left.push(dir); }
  }
  return { changed, left };
}

// The default `slot`: takes nothing (base-sync.mjs's NO_SLOT).
const NO_SLOT = { take: () => ({}), give: () => {}, keep: () => {} };

// Runs `items` ([{ fix, dir, cmd }]) in base worktree `path`, at origin's `base` where it is still `sha`
// (the tip the red was read at), commits what they changed and pushes it to `base` without force.
// `run(item, env)` runs one command (baseline.mjs runItem in the pass) -> { code, out, stopped }; it is
// to return only once every process the command started has stopped. `env` is the pass's own
// environment: the fetch before the commands and the push after them use it whole, the commands get it
// isolated (isolatedEnv), and every git call after them gets it keyless. `slot` is the preview-build
// slot (base-sync.mjs syncBase's): asked for and given back before the commands, then taken right before
// the push, kept after a push that went through and given back on every other outcome.
//   -> { outcome: 'pushed', commit } | { outcome: 'unchanged' } | { outcome: 'moved', why }
//    | { outcome: 'slot', why } | { outcome: 'failed', why } | { outcome: 'rejected', why } | { outcome: 'error', why }
// Every outcome but `pushed` leaves the worktree back at origin's base, as it was found.
export function runBaseFormat({ path, base, sha, items, run, env = process.env, checks = [], slot = NO_SLOT }) {
  const keyless = keylessEnv(env);
  const git = (args) => baseGit(path, args, { hookless: true, env: keyless });
  const before = { hookless: true, env };
  const caught = catchUp(path, base, null, before);
  if (caught) return { outcome: 'error', why: `${caught}, so nothing ran there` };
  const tip = baseGit(path, ['rev-parse', `origin/${base}`], before).out;
  if (tip !== sha) return { outcome: 'moved', why: `origin's ${base} moved from the red head ${String(sha).slice(0, 12)} to ${String(tip).slice(0, 12)}` };
  // Read without `hookless`, whose core.hooksPath=/dev/null would name /dev/null as the hooks directory:
  // rev-parse runs no hook.
  const gitPath = (args) => { const r = baseGit(path, ['rev-parse', '--path-format=absolute', ...args], { env }); return r.ok && r.out ? resolve(path, r.out) : null; };
  const common = gitPath(['--git-common-dir']);
  // The git config as the pass's git calls read it, in the base worktree and in every other checkout of
  // the repository (read, never run: --list starts nothing): the files the base worktree reads, then each
  // other checkout's config.worktree and each file an include names, whatever its condition, that the
  // base worktree does not read, each by itself (--file, which follows no include: a file one names is
  // in `others` itself).
  const home = env.HOME;
  const others = new Set();
  const list = () => {
    const b = baseGit(path, ['config', '--list', '--show-origin', '-z'], before);
    if (!b.ok) return b;
    const read = new Set(String(b.out).split('\0').filter((_, i) => i % 2 === 0).filter((o) => o.startsWith('file:')).map((o) => real(resolve(path, o.slice(5)))));
    const parts = [b.out];
    for (const f of [...new Set([...others, ...worktreeConfigs(common)])]) {
      if (read.has(real(f)) || !existsSync(f)) continue;
      read.add(real(f));
      const r = baseGit(path, ['config', '--file', f, '--list', '--show-origin', '-z'], before);
      if (!r.ok) return { ok: false, out: `${f}: ${r.out}` };
      parts.push(r.out);
    }
    return { ok: true, out: parts.filter(Boolean).map((s) => (s.endsWith('\0') ? s : `${s}\0`)).join('') };
  };
  let list0;
  for (let round = 0; round < 8; round += 1) {
    list0 = list();
    if (!list0.ok) break;
    const n = others.size;
    for (const f of includeTargets(securityEntries(list0.out, path), home)) others.add(f);
    if (others.size === n) break;
  }
  if (!list0.ok) return { outcome: 'error', why: `could not read the git config of ${path}: ${firstLine(list0.out)}` };
  const sec0 = securityEntries(list0.out, path);
  // The config files git would read once made: one a command makes, and that holds nothing once put
  // back, is removed.
  const xdg = env.XDG_CONFIG_HOME || (home ? join(home, '.config') : null);
  const globals = [env.GIT_CONFIG_GLOBAL && resolve(path, env.GIT_CONFIG_GLOBAL), home && join(home, '.gitconfig'), xdg && join(xdg, 'git', 'config')];
  const made = new Set([...globals, ...others, ...worktreeConfigs(common)].filter((f) => f && !existsSync(f)));
  let hooks0;
  try { hooks0 = snapHooks([gitPath(['--git-path', 'hooks']), common && join(common, 'hooks')]); }
  catch (e) { return { outcome: 'error', why: `could not read the git hooks of ${path}: ${e.message}` }; }
  // A slot another build holds runs nothing. The unit is only asked for here, and given back: the one the
  // push holds is taken right before it (settle), as every base push does, so the commands' time does
  // not come out of its lease.
  const probe = slot.take() ?? {};
  if (probe.wait) return { outcome: 'slot', why: `the push to ${base} ${probe.wait}` };
  slot.give(probe);
  const scratch = mkdtempSync(join(tmpdir(), 'desk-base-format-'));
  try { return settle({ path, base, sha, items, run, checks, git, before, list, sec0, made, hooks0, scratch, env, slot }); }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}

function settle({ path, base, sha, items, run, checks, git, before, list, sec0, made, hooks0, scratch, env, slot }) {
  const back = () => { git(['reset', '-q', '--hard', `origin/${base}`]); git(['clean', '-fdq']); };
  const kinds = [...new Set(items.map((i) => i.fix))].join(' and ');
  const global = join(scratch, 'gitconfig');
  writeFileSync(global, '');
  const cmdEnv = isolatedEnv(env, global);
  let failed = null;
  for (const it of items) {
    const r = run(it, cmdEnv);
    if (r.code !== 0 || r.stopped) { failed = { it, r }; break; }
  }
  // A command that wrote a credential helper, an ssh command, a url rewrite or an fsmonitor into a config
  // git reads, or a hook, would have the next git call here, the push with the pass's credentials, or a
  // later base-sync merge and push run it. Each is put back before any git call, whatever the run's
  // outcome, and such a run is not pushed.
  const cfg = restoreSecurity({ path, was: sec0, list, git, made });
  const hk = restoreHooks(hooks0);
  if (cfg.changed.length || cfg.left.length || hk.changed.length || hk.left.length) {
    back();
    const said = [
      ...(cfg.changed.length || cfg.left.length ? [`the git config ${path} reads changed while ${kinds} ran, so desk did not push${cfg.changed.length ? ` (put back: ${cfg.changed.join(', ')})` : ''}${cfg.left.length ? `; still not as before: ${cfg.left.join(', ')}` : ''}`] : []),
      ...(hk.changed.length || hk.left.length ? [`the git hooks of ${path} changed while ${kinds} ran, so desk did not push${hk.changed.length ? ` (put back: ${hk.changed.join(', ')})` : ''}${hk.left.length ? `; still not as before: ${hk.left.join(', ')}` : ''}`] : []),
    ];
    return { outcome: 'error', why: said.join('; ') };
  }
  if (failed) {
    const { it, r } = failed;
    back();
    const what = it.dir === '.' ? it.cmd : `${it.dir}: ${it.cmd}`;
    const out = checkQuote(r.out);
    return { outcome: 'failed', why: `§4 ${it.fix === 'format' ? 'Format' : 'Codegen'} \`${what}\` ${r.stopped ? `did not finish in ${RUN_TIMEOUT_MS / 1000}s` : `exited ${r.code}`}${out ? `: ${out}` : ''}` };
  }
  const changed = git(['status', '--porcelain']);
  if (!changed.ok) { back(); return { outcome: 'error', why: `could not read what the run changed: ${firstLine(changed.out)}` }; }
  if (!changed.out) return { outcome: 'unchanged' };
  const message = `chore: ${kinds} ${base}, red on ${checks.map((c) => `"${c}"`).join(', ') || 'its checks'}\n\nRun by the desk pass on ${String(sha).slice(0, 12)} (§3b "Settle: format and codegen on a red base").`;
  const added = git(['add', '-A']);
  const committed = added.ok ? git(['commit', '-q', '--no-verify', '-m', message]) : added;
  if (!committed.ok) { back(); return { outcome: 'error', why: `could not commit what the run changed: ${firstLine(committed.out)}` }; }
  const commit = git(['rev-parse', 'HEAD']).out;
  // The push starts a preview build, so its unit is taken right before it: kept after a push that went
  // through, given back on every other outcome. One another build took while the commands ran pushes
  // nothing, for the next pass to try again.
  const unit = slot.take() ?? {};
  if (unit.wait) { back(); return { outcome: 'slot', why: `the push to ${base} ${unit.wait}` }; }
  const pushed = baseGit(path, ['push', '--no-verify', 'origin', `HEAD:refs/heads/${base}`], before);
  if (!pushed.ok) {
    slot.give(unit);
    back();
    const why = pushed.out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ');
    return { outcome: 'rejected', why: nonFastForward(pushed.out) ? `origin's ${base} moved before the push, so it was not a fast-forward and desk did not force it (${why})` : `the push was refused (${why})` };
  }
  slot.keep(unit);
  return { outcome: 'pushed', commit };
}
