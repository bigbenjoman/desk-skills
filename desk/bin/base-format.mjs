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
//    Each file is put back on its own first (restoreFiles), so one a command leaves unparsable gets its
//    bytes of before back and keeps none of the others from being put back.
//  - the repository itself: the work tree's own `.git` (a linked worktree's pointer file) and its gitdir's
//    `commondir` are put back first, before any other git call, and the run is not pushed. The config files,
//    hooks and nested repositories below are then put back with no git call in the work tree (each config
//    file by `--file` from outside any repository), so they are put back whatever the repository resolves
//    to. Where git still resolves it anywhere else, no git call runs there at all, and the worktree is not
//    reused: base-sync.mjs ensureBaseWorktree refuses one whose `.git` does not name this repository's
//    worktree (snapPointer, restorePointer).
//  - nested repositories: a base that already holds one, or a submodule's git directory, runs nothing,
//    as their own config and hooks are not checked here. A `.git` or submodule git directory a command
//    makes is removed and the run not pushed, and a run that stages a gitlink is not pushed, as the pass's
//    next git status would run that repository's own config (nestedGits). submodule.* keys are security
//    keys for the same reason.
//  - trace2: trace2.* keys are security keys, and every git call here runs with trace2 off (TRACE_OFF), so
//    no trace target a command planted is sent the pass's environment.
//  - git hooks: the hooks directory git reads (`--git-path hooks`, which follows core.hooksPath, and the
//    common one) is put back file by file (snapHooks, restoreHooks). A hooks path that is not a directory
//    (core.hooksPath=/dev/null) holds no hook, and is only checked to be one still.
//  - HEAD: a commit a command made, or a branch it checked out, is reset away (reHead).
// A path a command locked against being put back (a directory made read-only, a darwin user flag) is
// unlocked and put back again. Whatever is still not as before after that is a `stop`, never a plain
// error: the pass keeps it as the repository's git stop (base-quarantine.mjs), which holds every sync of
// the base and every worker start until the person clears it.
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
import { openDir, openTree, putMode, unflag } from './unlock-path.mjs';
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
export const SECURITY_KEY = /^(?:credential\..+|extensions\..+|core\.(?:sshcommand|fsmonitor|hookspath|askpass|gitproxy|pager|editor|worktree|attributesfile|repositoryformatversion)|url\..+\.(?:insteadof|pushinsteadof)|include\.path|includeif\..+\.path|remote\..+|http\..+|filter\..+|diff\..+\.(?:textconv|command)|merge\..+\.driver|gpg\..+|sequence\.editor|uploadpack\..+|protocol\..+|safe\.directory|submodule\..+|(?:fetch|push)\.recursesubmodules|trace2\..+)$/i;
// Every git call here runs with trace2 off whatever a config says (the environment outranks it), so a
// trace2.eventTarget or trace2.envVars no check here caught still writes nothing of the pass's.
const TRACE_OFF = { GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
const isInclude = (k) => /^(?:include\.path|includeif\..+\.path)$/i.test(k);
const keyOf = (entry) => { const nl = entry.indexOf('\n'); return nl < 0 ? entry : entry.slice(0, nl); }; // cut-ok: to a newline's position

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

// The SECURITY_KEY entries of one file's `git config --file <f> --list -z` output. -> [`key\nvalue`]
export function fileEntries(listZ) {
  return String(listZ ?? '').split('\0').filter(Boolean).filter((e) => SECURITY_KEY.test(keyOf(e)));
}
// Puts back each config file of `was` (Map(file -> fileEntries before the commands)) by itself, so one
// that cannot be read stops none of the others: one that no longer parses as config gets its bytes of
// before (`bytes`, Map(file -> Buffer, or null where it was not there)) back, or is removed where it was
// not there; one that parses has only its SECURITY_KEY keys that differ put back, as restoreSecurity does.
// A file gone since is left gone: removing one plants nothing. `read(f)` -> { there, ok, out }.
// One a command locked (a user flag on it, its directory read-only) is unlocked and put back again.
//   -> { changed: [file put back], left: [file still not as before, with why] }
export function restoreFiles({ was, bytes, read, git }) {
  const changed = [];
  const left = [];
  // -> { changed: bool, left: null | why }
  const once = (f, w) => {
    try {
      const now = read(f);
      if (!now.there) return { changed: false, left: null };
      if (!now.ok) {
        rmSync(f, { recursive: true, force: true });
        if (bytes.get(f)) writeFileSync(f, bytes.get(f));
        const again = read(f);
        return { changed: true, left: again.there && !again.ok ? `${f}: ${firstLine(again.out)}` : null };
      }
      const diff = securityDiff(new Map([[f, w ?? []]]), new Map([[f, fileEntries(now.out)]])).get(f);
      if (!diff) return { changed: false, left: null };
      for (const k of diff) {
        git(['config', '--file', f, '--unset-all', k]);
        for (const e of (w ?? []).filter((x) => keyOf(x) === k)) {
          const nl = e.indexOf('\n');
          git(['config', '--file', f, '--add', k, nl < 0 ? 'true' : e.slice(nl + 1)]);
        }
      }
      if (!bytes.get(f)) {
        const rest = read(f);
        if (rest.there && rest.ok && !rest.out) rmSync(f, { force: true });
      }
      const again = read(f);
      return { changed: true, left: again.there && (!again.ok || securityDiff(new Map([[f, w ?? []]]), new Map([[f, fileEntries(again.out)]])).size) ? f : null };
    } catch (e) { return { changed: true, left: `${f}: ${e.message}` }; }
  };
  for (const [f, w] of was) {
    let r = once(f, w);
    if (r.left) {
      const dir = openDir(dirname(f));
      try {
        unflag(f);
        // A lock file left beside it keeps every `git config --file` from writing it. The run is under the
        // base-sync lock, so no git of desk's holds one now. Removed once its directory is open again; one
        // that still cannot be is this file left, never a throw that skips the files after it.
        unflag(`${f}.lock`);
        rmSync(`${f}.lock`, { recursive: true, force: true });
        const again = once(f, w);
        r = { changed: r.changed || again.changed, left: again.left };
      } catch (e) { r = { changed: true, left: `${f}: ${e.message}` }; }
      finally { putMode(dir); }
    }
    if (r.changed) changed.push(f);
    if (r.left) left.push(r.left);
  }
  return { changed, left };
}

// Every `.git` under the work tree `root` but its own, a nested repository or a submodule's checkout,
// found without following a link. -> [path relative to root], sorted
export function nestedGits(root) {
  const out = [];
  const walk = (rel) => {
    let ents;
    try { ents = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const d of ents) {
      const r = rel ? join(rel, d.name) : d.name;
      if (d.name === '.git') { if (rel) out.push(r); continue; }
      if (d.isDirectory()) walk(r);
    }
  };
  walk('');
  return out.sort();
}

// The base worktree's own `.git` (a linked worktree's is a file naming its gitdir), or its gitdir's
// `commondir` (naming the common one), as it is now: what git resolves the repository from.
//   -> { kind: 'file', data, mode } | { kind: 'link', data } | { kind: 'dir', dev, ino } | null where not there
export function snapPointer(p) {
  let s;
  try { s = lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  if (s.isSymbolicLink()) return { kind: 'link', data: readlinkSync(p) };
  if (s.isDirectory()) return { kind: 'dir', dev: s.dev, ino: s.ino };
  return { kind: 'file', data: readFileSync(p), mode: s.mode & 0o7777 };
}
const samePointer = (a, b) => (a === null || b === null ? a === b : a.kind === b.kind
  && (a.kind === 'dir' ? a.dev === b.dev && a.ino === b.ino : a.kind === 'link' ? a.data === b.data : a.data.equals(b.data)));
// Puts `p` back as `was` (snapPointer) where it changed: what is there now is removed and the file or link
// written again. A directory (a main checkout's `.git`, the repository itself) cannot be made again here.
// One a command locked (a user flag, its directory read-only) is unlocked and put back again.
//   -> { changed: bool, left: bool }
export function restorePointer(p, was) {
  const once = () => {
    try {
      if (samePointer(was, snapPointer(p))) return { changed: false, left: false };
      if (was?.kind === 'dir') return { changed: true, left: true };
      rmSync(p, { recursive: true, force: true });
      if (was?.kind === 'link') symlinkSync(was.data, p);
      else if (was?.kind === 'file') { writeFileSync(p, was.data, { mode: was.mode }); chmodSync(p, was.mode); }
      return { changed: true, left: !samePointer(was, snapPointer(p)) };
    } catch { return { changed: true, left: true }; }
  };
  const r = once();
  if (!r.left || was?.kind === 'dir') return r;
  openTree(p);
  const dir = openDir(dirname(p));
  try { return { changed: true, left: once().left }; } finally { putMode(dir); }
}

// Every entry under `dir`, by its path in it: a directory's mode, a file's bytes and mode, a link's
// target. -> Map(rel -> { kind, data?, mode? }), or null where `dir` is not there.
// The directory itself is the entry '.', with the target it links to where it is a link.
function readTree(dir) {
  let root;
  try { root = lstatSync(dir); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  const out = new Map([['.', { kind: 'root', data: root.isSymbolicLink() ? readlinkSync(dir) : null, mode: root.isSymbolicLink() ? null : root.mode & 0o7777 }]]);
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
// written again, a removed one made again, and the directory's own mode put back. One a command locked (a
// directory made read-only, a user flag) is unlocked, with its parent, and put back again.
//   -> { changed: [path], left: [dir still not as before] }
export function restoreHooks(snap) {
  const changed = [];
  const left = [];
  for (const [dir, was] of snap) {
    // One that is a directory now would have git run what is in it: what it was cannot be made again here.
    if (was === NOT_DIR) { if (isDir(dir)) { changed.push(dir); left.push(dir); } continue; }
    const mine = [];
    let bad = restoreHooksDir(dir, was, mine);
    if (bad) {
      openTree(dir);
      const parent = openDir(dirname(dir));
      try { bad = restoreHooksDir(dir, was, mine); } finally { putMode(parent); }
    }
    for (const p of mine) if (!changed.includes(p)) changed.push(p);
    if (bad) left.push(dir);
  }
  return { changed, left };
}
// restoreHooks for one directory, pushing each path it put back to `changed`. -> true where it is still
// not as before
function restoreHooksDir(dir, was, changed) {
  try {
    let root = null;
    try { root = lstatSync(dir); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (was === null) {
      if (root) { changed.push(dir); rmSync(dir, { recursive: true, force: true }); }
      return isThere(dir);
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
    // Its own mode last: written to while it may still be read-only, so it is made writable first.
    const rootMode = wasRoot.data ? null : wasRoot.mode;
    const modeNow = () => { try { const s = lstatSync(dir); return s.isSymbolicLink() ? null : s.mode & 0o7777; } catch { return null; } };
    if (rootMode != null && modeNow() !== rootMode) { changed.push(dir); chmodSync(dir, rootMode | 0o700); }
    const now = readTree(dir);
    // Children before their parents: a path sorts after the directory holding it. A directory's mode is
    // put back only once what is in it is: one left read-only meanwhile would refuse the rest.
    const modes = [];
    for (const r of [...now.keys()].filter((x) => x !== '.').sort().reverse()) {
      const [a, b] = [was.get(r), now.get(r)];
      if (sameEntry(a, b)) continue;
      changed.push(join(dir, r));
      if (a?.kind === 'dir' && b.kind === 'dir') modes.push([join(dir, r), a.mode]);
      else rmSync(join(dir, r), { recursive: true, force: true });
    }
    for (const r of [...was.keys()].filter((x) => x !== '.').sort()) {
      const [a, b] = [was.get(r), now.get(r)];
      if (sameEntry(a, b) || (a.kind === 'dir' && b?.kind === 'dir')) continue;
      const p = join(dir, r);
      if (!changed.includes(p)) changed.push(p);
      if (a.kind === 'dir') { mkdirSync(p, { recursive: true }); modes.push([p, a.mode]); }
      else if (a.kind === 'link') symlinkSync(a.data, p);
      else { writeFileSync(p, a.data, { mode: a.mode }); chmodSync(p, a.mode); }
    }
    // Deepest first, so a parent made read-only again does not refuse a child's chmod.
    for (const [p, m] of modes.sort(([x], [y]) => y.length - x.length)) chmodSync(p, m);
    if (rootMode != null && modeNow() !== rootMode) chmodSync(dir, rootMode);
    const again = readTree(dir);
    return again.size !== was.size || [...was].some(([r, a]) => !sameEntry(a, again.get(r))) || (rootMode != null && modeNow() !== rootMode);
  } catch { return true; }
}

// The branch HEAD is on in `path` (`refs/heads/…`), or 'HEAD' where it is detached.
const headRef = (path, opts) => { const r = baseGit(path, ['symbolic-ref', '-q', 'HEAD'], opts); return r.ok && r.out ? r.out : 'HEAD'; };
// Puts HEAD back where it was before the commands (`head0`, { sha, ref }) where one moved it: a commit it
// made is reset away, a branch it checked out left for the one HEAD was on, at origin's base (`back`).
// `git` runs keyless and hookless in the base worktree.
//   -> { moved: false, left: false } | { moved: true, what, left: bool, now }
export function reHead({ git, base, head0, back }) {
  const read = () => {
    const r = git(['symbolic-ref', '-q', 'HEAD']);
    return { sha: git(['rev-parse', 'HEAD']).out, ref: r.ok && r.out ? r.out : 'HEAD' };
  };
  const was = read();
  if (was.sha === head0.sha && was.ref === head0.ref) return { moved: false, left: false };
  const at = String(was.sha).slice(0, 12);
  const what = was.ref !== head0.ref ? `HEAD was moved to ${was.ref === 'HEAD' ? 'a detached HEAD' : was.ref} at ${at}` : `the run made commit ${at} itself`;
  if (was.ref !== head0.ref) {
    git(head0.ref === 'HEAD' ? ['checkout', '-q', '--force', '--detach', `origin/${base}`] : ['checkout', '-q', '--force', head0.ref.replace(/^refs\/heads\//, ''), '--']);
  }
  // Reset only once HEAD is back on its own ref: on any other, the reset would move a branch that is not
  // the base's.
  if (read().ref === head0.ref) back();
  const now = read();
  const left = now.sha !== head0.sha || now.ref !== head0.ref;
  return { moved: true, what, left, now: `${now.ref === 'HEAD' ? 'detached' : now.ref} at ${String(now.sha).slice(0, 12)}` };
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
//    | { outcome: 'stop', why, path, left: [what is still not as before] }
// Every outcome but `pushed` and `stop` leaves the worktree back at origin's base, as it was found. `stop`
// is a run that left something in the repository desk could not put back (a hook, a config key, a nested
// repository, the `.git` pointer, HEAD): the pass keeps it as the repository's git stop (base-quarantine.mjs).
export function runBaseFormat({ path, base, sha, items, run, env: given = process.env, checks = [], slot = NO_SLOT }) {
  const env = { ...given, ...TRACE_OFF };
  const keyless = keylessEnv(env);
  const git = (args) => baseGit(path, args, { hookless: true, env: keyless });
  const before = { hookless: true, env };
  const caught = catchUp(path, base, null, before);
  if (caught) return { outcome: 'error', why: `${caught}, so nothing ran there` };
  const tip = baseGit(path, ['rev-parse', `origin/${base}`], before).out;
  if (tip !== sha) return { outcome: 'moved', why: `origin's ${base} moved from the red head ${String(sha).slice(0, 12)} to ${String(tip).slice(0, 12)}` };
  // Read without `hookless`, whose core.hooksPath=/dev/null would name /dev/null as the hooks directory:
  // rev-parse runs no hook.
  const gitPath = (args, e = env) => { const r = baseGit(path, ['rev-parse', '--path-format=absolute', ...args], { env: e }); return r.ok && r.out ? resolve(path, r.out) : null; };
  const common = gitPath(['--git-common-dir']);
  const gitDir = gitPath(['--git-dir']);
  if (!common || !gitDir) return { outcome: 'error', why: `could not read where the repository of ${path} is, so nothing ran there` };
  // Where HEAD is before the commands: a commit one makes, or a branch it checks out, is undone (settle).
  const head0 = { sha: baseGit(path, ['rev-parse', 'HEAD'], before).out, ref: headRef(path, before) };
  if (head0.sha !== sha) return { outcome: 'error', why: `${path} is at ${String(head0.sha).slice(0, 12)}, not origin's ${base} ${String(sha).slice(0, 12)}, so nothing ran there` };
  // What git resolves the repository from: the work tree's own `.git` and, for a linked worktree, its
  // gitdir's `commondir`. A command that repoints either would have the pass's next git call there run a
  // repository it made; each is put back before any other git call (settle).
  const pointers = [join(path, '.git'), ...(real(gitDir) !== real(common) ? [join(gitDir, 'commondir')] : [])];
  let pointers0;
  try { pointers0 = new Map(pointers.map((p) => [p, snapPointer(p)])); }
  catch (e) { return { outcome: 'error', why: `could not read the .git of ${path}: ${e.message}` }; }
  const where = { pointers0, gitDir, common, read: () => [gitPath(['--git-dir'], keyless), gitPath(['--git-common-dir'], keyless)] };
  // A repository already nested in the work tree, or a submodule's git directory: its own config and hooks
  // are run by the pass's next git status or a fetch that recurses, and nothing here reads them, so
  // nothing runs in such a base.
  const modules = [...new Set([join(common, 'modules'), join(gitDir, 'modules')])];
  const held = [...nestedGits(path), ...modules.filter((m) => isThere(m))];
  if (held.length) return { outcome: 'error', why: `${path} holds a nested git repository or a submodule (${held.join(', ')}), whose own config and hooks desk does not check, so nothing ran there` };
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
  // Each of those files, and each the base worktree reads, by itself as well: its security entries and
  // its bytes, so each is put back on its own whichever other one a command breaks (restoreFiles).
  const readOne = (g) => (f) => {
    try { if (!lstatSync(f)) return { there: false }; } catch { return { there: false }; }
    return { there: true, ...g(['config', '--file', f, '--list', '-z']) };
  };
  const origins = String(list0.out).split('\0').filter((_, i) => i % 2 === 0).filter((o) => o.startsWith('file:')).map((o) => resolve(path, o.slice(5)));
  const files0 = new Map();
  const bytes0 = new Map();
  const seen = new Set();
  const read0 = readOne((args) => baseGit(path, args, before));
  for (const f of [...origins, ...others, ...worktreeConfigs(common), ...globals].filter(Boolean)) {
    if (seen.has(real(f))) continue;
    seen.add(real(f));
    const r = read0(f);
    if (r.there && !r.ok) return { outcome: 'error', why: `could not read the git config ${f}: ${firstLine(r.out)}` };
    let b = null;
    try { if (r.there) b = readFileSync(f); } catch (e) { return { outcome: 'error', why: `could not read the git config ${f}: ${e.message}` }; }
    files0.set(f, r.there ? fileEntries(r.out) : []);
    bytes0.set(f, b);
  }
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
  // Each config file is read and put back by `--file` from outside any repository (`/`, with discovery
  // stopped there and no GIT_* variable of the pass's), so putting one back runs no git in `path`: it
  // works whatever a command did to the repository `path` resolves to, and reads no config but that file.
  const fileEnv = { ...Object.fromEntries(Object.entries(keyless).filter(([k]) => !k.startsWith('GIT_'))),
    ...TRACE_OFF, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CEILING_DIRECTORIES: '/' };
  const fileGit = (args) => baseGit('/', args, { env: fileEnv });
  const files = { was: files0, bytes: bytes0, read: readOne(fileGit), git: fileGit };
  try { return settle({ path, base, sha, items, run, checks, git, before, list, sec0, made, files, common, hooks0, modules, where, scratch, env, slot, head0 }); }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}

function settle({ path, base, sha, items, run, checks, git, before, list, sec0, made, files, common, hooks0, modules, where, scratch, env, slot, head0 }) {
  // -ff: a directory holding a repository of its own is removed too.
  // -> whether both went through.
  const back = () => { const reset = git(['reset', '-q', '--hard', `origin/${base}`]); const clean = git(['clean', '-ffdq']); return reset.ok && clean.ok; };
  // A run's outcome once the worktree is put back at origin's base. One that could not be leaves it ahead
  // of or apart from origin's base, which every later sync refuses: that is a stop, not the outcome.
  const undo = (res) => (back() ? res : { outcome: 'stop', path, left: [`the base worktree ${path}`], why: `${res.why ?? res.outcome}; and desk could not reset ${path} to origin's ${base}` });
  const kinds = [...new Set(items.map((i) => i.fix))].join(' and ');
  const global = join(scratch, 'gitconfig');
  writeFileSync(global, '');
  const cmdEnv = isolatedEnv(env, global);
  let failed = null;
  for (const it of items) {
    const r = run(it, cmdEnv);
    if (r.code !== 0 || r.stopped) { failed = { it, r }; break; }
  }
  // The work tree's `.git` and its gitdir's `commondir` first, before any other git call: one a command
  // repointed at a repository it made would have every git call in `path` run that repository's config
  // and hooks.
  const ptr = [...where.pointers0].map(([p, was]) => [p, restorePointer(p, was)]);
  const ptrChanged = ptr.filter(([, r]) => r.changed).map(([p]) => p);
  const ptrLeft = ptr.filter(([, r]) => r.left).map(([p]) => p);
  // Then everything that needs no git call in `path`, on every outcome, whatever git resolves `path` to
  // now: the config files, the hooks, and any repository a command made. None of these may wait on the
  // repository resolving as before, or a command that also breaks the pointer (or the config git reads to
  // resolve it) keeps all of them planted for the pass's next git call, in this worktree or any other
  // checkout of the repository.
  // A command that wrote a credential helper, an ssh command, a url rewrite or an fsmonitor into a config
  // git reads, or a hook, would have the next git call here, the push with the pass's credentials, or a
  // later base-sync merge and push run it. Each is put back before any git call in `path`, and such a run
  // is not pushed.
  // Each file by itself, so one a command left unparsable keeps none of the others from being put back,
  // and run from outside the repository (runBaseFormat's fileGit).
  // A linked worktree's config.worktree a command made under a new name is one more such file, not there before.
  for (const f of worktreeConfigs(common)) if (![...files.was.keys()].some((g) => real(g) === real(f))) { files.was.set(f, []); files.bytes.set(f, null); }
  const byFile = restoreFiles(files);
  const hk = restoreHooks(hooks0);
  // Removes each path, unlocking what a command locked (read-only directories, user flags) where the first
  // try fails; -> those still there.
  const rm = (p) => { try { rmSync(p, { recursive: true, force: true }); return isThere(p); } catch { return true; } };
  const remove = (ps) => ps.filter((p) => {
    if (!rm(p)) return false;
    openTree(p);
    const parent = openDir(dirname(p));
    try { return rm(p); } finally { putMode(parent); }
  });
  // A submodule's git directory a command made: its config and hooks would run on the next git status.
  const mods = modules.filter((m) => isThere(m));
  const modsLeft = remove(mods);
  // A repository a command made in the work tree: its `.git` is removed, so nothing commits it as a gitlink
  // or runs its config.
  // There was none before the commands (runBaseFormat refuses a base that holds one).
  const nested = nestedGits(path);
  const nestedLeft = remove(nested.map((g) => join(path, g)));
  // Only now a git call in `path`: where the pointer could not be put back, or git still resolves the
  // repository anywhere else, none runs there at all (no config read as a whole, no reset), and the
  // worktree is left as it is: base-sync.mjs ensureBaseWorktree refuses to reuse one whose `.git` does not
  // name this repository's worktree, so no later pass fetches or merges through it.
  const [dirNow, commonNow] = ptrLeft.length ? [null, null] : where.read();
  const moved = ptrLeft.length > 0 || !dirNow || !commonNow || real(dirNow) !== real(where.gitDir) || real(commonNow) !== real(where.common);
  // A config file, hook or repository already known to be left is a stop whatever else is found, and git
  // in `path` would read it (a planted fsmonitor or smudge filter runs on a checkout or reset), so no
  // further git runs there: no config read as a whole, no checkout, no reset. The person puts it back.
  const stuck = byFile.left.length > 0 || hk.left.length > 0 || modsLeft.length > 0 || nestedLeft.length > 0;
  const noGit = moved || stuck;
  // Then the config as the base worktree reads it, for what the files did not cover.
  const all = noGit ? { changed: [], left: [] } : restoreSecurity({ path, was: sec0, list, git, made });
  const cfg = { changed: [...new Set([...byFile.changed, ...all.changed])], left: [...new Set([...byFile.left, ...all.left])] };
  // The same holds for a key the config as a whole still carries: no checkout or reset after it.
  const held = noGit || all.left.length > 0;
  // A commit a command made, or a branch it checked out (git with its own -c user.*, which neither the
  // scratch global config nor hookless stops): HEAD is put back on its branch at origin's base. Left there,
  // every later sync would refuse the worktree for holding a commit origin's base does not.
  const head = held ? { moved: false, left: false } : reHead({ git, base, head0, back });
  // Not where HEAD could not be put back on its own ref: the reset would move another branch.
  const dirty = moved || held || head.moved || ptrChanged.length || mods.length || cfg.changed.length || hk.changed.length || nested.length;
  const unreset = dirty && !held && !head.left && !back();
  // Anything still not as before is read by the pass's next git call in any checkout of the repository:
  // that is no error to note and carry on from, but a stop (`stop`), which the pass keeps until the person
  // clears it (base-quarantine.mjs).
  const left = [...ptrLeft, ...cfg.left, ...hk.left, ...modsLeft, ...nestedLeft, ...(head.left ? [`HEAD of ${path}`] : []), ...(unreset ? [`the base worktree ${path}, which desk could not reset to origin's ${base}`] : [])];
  if (dirty) {
    const said = [
      ...(head.moved ? [`${head.what} while ${kinds} ran, so desk did not push (${head.left ? `still not as before: HEAD is ${head.now}` : `put back at origin's ${base}`})`] : []),
      ...(moved ? [`the repository ${path} resolves to changed while ${kinds} ran, so desk did not push and ran no git there; still not as before: ${ptrLeft.length ? ptrLeft.join(', ') : `git resolves it to ${dirNow ?? '(unreadable)'} and ${commonNow ?? '(unreadable)'}, not ${where.gitDir} and ${where.common}`}`] : []),
      ...(ptrChanged.length ? [`the .git of ${path} was repointed while ${kinds} ran, so desk did not push (put back: ${ptrChanged.filter((p) => !ptrLeft.includes(p)).join(', ') || 'none'})`] : []),
      ...(mods.length ? [`a submodule's git directory was made while ${kinds} ran, so desk did not push (removed: ${mods.filter((m) => !modsLeft.includes(m)).join(', ') || 'none'}${modsLeft.length ? `; still there: ${modsLeft.join(', ')}` : ''})`] : []),
      ...(nested.length ? [`a git repository was made in ${path} while ${kinds} ran, so desk did not push (removed: ${nested.filter((g) => !nestedLeft.includes(join(path, g))).join(', ') || 'none'}${nestedLeft.length ? `; still there: ${nestedLeft.join(', ')}` : ''})`] : []),
      ...(cfg.changed.length || cfg.left.length ? [`the git config ${path} reads changed while ${kinds} ran, so desk did not push${cfg.changed.length ? ` (put back: ${cfg.changed.join(', ')})` : ''}${cfg.left.length ? `; still not as before: ${cfg.left.join(', ')}` : ''}`] : []),
      ...(hk.changed.length || hk.left.length ? [`the git hooks of ${path} changed while ${kinds} ran, so desk did not push${hk.changed.length ? ` (put back: ${hk.changed.join(', ')})` : ''}${hk.left.length ? `; still not as before: ${hk.left.join(', ')}` : ''}`] : []),
      ...(unreset ? [`desk could not reset ${path} to origin's ${base} after it`] : []),
    ];
    if (moved || left.length) return { outcome: 'stop', why: said.join('; '), path, left: moved && !left.length ? [`the repository ${path} resolves to`] : left };
    return { outcome: 'error', why: said.join('; ') };
  }
  if (failed) {
    const { it, r } = failed;
    const what = it.dir === '.' ? it.cmd : `${it.dir}: ${it.cmd}`;
    const out = checkQuote(r.out);
    return undo({ outcome: 'failed', why: `§4 ${it.fix === 'format' ? 'Format' : 'Codegen'} \`${what}\` ${r.stopped ? `did not finish in ${RUN_TIMEOUT_MS / 1000}s` : `exited ${r.code}`}${out ? `: ${out}` : ''}` });
  }
  const changed = git(['status', '--porcelain']);
  if (!changed.ok) return undo({ outcome: 'error', why: `could not read what the run changed: ${firstLine(changed.out)}` });
  if (!changed.out) return { outcome: 'unchanged' };
  const message = `chore: ${kinds} ${base}, red on ${checks.map((c) => `"${c}"`).join(', ') || 'its checks'}\n\nRun by the desk pass on ${String(sha).slice(0, 12)} (§3b "Settle: format and codegen on a red base").`;
  const added = git(['add', '-A']);
  // A gitlink (mode 160000) staged against origin's base, made or moved, whether by the add or by the
  // command itself: pushed, a later checkout of it would run that repository's config.
  const raw = added.ok ? git(['diff', '--cached', '--raw', '--no-renames', '--ignore-submodules=none', `origin/${base}`]) : added;
  if (!raw.ok) return undo({ outcome: 'error', why: `could not read what the run staged: ${firstLine(raw.out)}` });
  const links = raw.out.split('\n').filter((l) => /^:(?:160000 \d+|\d+ 160000) /.test(l)).map((l) => l.split('\t').slice(1).join('\t'));
  if (links.length) return undo({ outcome: 'error', why: `the run staged a git submodule in ${path} (${links.join(', ')}), so desk did not push` });
  const committed = git(['commit', '-q', '--no-verify', '-m', message]);
  if (!committed.ok) return undo({ outcome: 'error', why: `could not commit what the run changed: ${firstLine(committed.out)}` });
  const commit = git(['rev-parse', 'HEAD']).out;
  // The push starts a preview build, so its unit is taken right before it: kept after a push that went
  // through, given back on every other outcome. One another build took while the commands ran pushes
  // nothing, for the next pass to try again.
  const unit = slot.take() ?? {};
  if (unit.wait) return undo({ outcome: 'slot', why: `the push to ${base} ${unit.wait}` });
  const pushed = baseGit(path, ['push', '--no-verify', 'origin', `HEAD:refs/heads/${base}`], before);
  if (!pushed.ok) {
    slot.give(unit);
    const why = pushed.out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ');
    return undo({ outcome: 'rejected', why: nonFastForward(pushed.out) ? `origin's ${base} moved before the push, so it was not a fast-forward and desk did not force it (${why})` : `the push was refused (${why})` });
  }
  slot.keep(unit);
  return { outcome: 'pushed', commit };
}
