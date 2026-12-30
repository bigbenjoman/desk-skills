// §4 Live reads: a command the person wrote in config that fetches one real response from a live API
// (a staging endpoint behind a secret), each as `<name>: <command>`. A worker is refused the secret,
// so where it needs that response it parks naming the entry, and the pass runs the command on the
// host, never inside a worker, and never in the ticket's worktree or the person's own checkout: in a
// clean, detached checkout of origin's default branch the pass owns (prepareCheckout), fetched and
// brought to that branch before each run, so what runs is code that has been merged, not code the
// worker wrote. The park supplies only the entry's name, and for a paid call its estimate, which is
// checked against the entry's caps and never reaches the command; the command is the config's, with no
// argument added. Once per ticket, head (the ticket's, so a worker parking on it again after its
// requeue is the person's) and entry, detached as check-build.mjs runs a build, so the next pass
// reads how it ended:
//
//   <dir>/<KEY>-<head>-<name>.json   { name, base, command, cwd, pid, started }, written as it starts
//   <dir>/<KEY>-<head>-<name>.out    what it printed on stdout: the response
//   <dir>/<KEY>-<head>-<name>.err    what it printed on stderr
//   <dir>/<KEY>-<head>-<name>.code   its exit code, written once it ends
//
// A read that exits 0 having printed at most MAX_BYTES has its stdout saved, mode 0644, to
// <fixtures>/<KEY>/<name>.json, where the requeued worker reads it as an untrusted API response.
import { readFileSync, readdirSync, existsSync, mkdirSync, realpathSync, copyFileSync, chmodSync, statSync, lstatSync, appendFileSync, rmSync, unlinkSync, openSync, writeSync, fchmodSync, closeSync, constants } from 'node:fs';
import { cutText } from './cut-text.mjs';
import { join, dirname, resolve, relative, isAbsolute, basename, sep } from 'node:path';
import { homedir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { parseLiveReads } from './config-schema.mjs';
import {
  repoConfigValues,
  repoStateOf,
} from './desk-env.mjs';
import { startDetached, detachedRecord, anyRunning, hooklessGit, gitError, dirtyPaths } from './check-build.mjs';
import { NO_READS } from './follow-reads.mjs';
import { parkOnlyNames } from './undraft.mjs';
import { hostFixtureHead } from './host-actions.mjs';
import { excludeFromGit } from './git-exclude.mjs';

// The row's grammar is the config schema's: the items as { reads: [{ name, command, caps }], errors: [item] }.
export { parseLiveReads };
// Repo `slug`'s row for a ticket's follow steps, read only where one of `steps` names a live read; one that
// cannot be read has no entry.
export const readsRow = (slug, steps) => {
  if (!steps.some((s) => s.live_read)) return NO_READS;
  try { return parseLiveReads(repoConfigValues(slug, 'live-reads')); } catch { return NO_READS; }
};

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// A name stands alone: a dot ends it only where no name character follows, so `gateway` is not named
// by `gateway.models`, and a sentence's full stop still ends it.
const names = (s, name) => new RegExp(`(?<![\\w-]|[\\w-]\\.)${escape(name.toLowerCase())}(?![\\w-]|\\.[\\w-])`).test(s);

// The entries a park asks for and nothing else: every clause names one of them or is the not-reached
// tail (undraft.mjs parkOnlyNames). [{ name, command }] in row order, or null, which leaves the park
// as it is.
export function liveReadPark(question, reads) {
  if (!reads?.length) return null;
  const q = String(question ?? '');
  if (!parkOnlyNames(q, (s) => reads.some((r) => names(s, r.name)))) return null;
  return reads.filter((r) => names(q.toLowerCase(), r.name));
}

// ---- paid calls ----
// An entry with caps (`<name> [£0.10/call, £2/day]`) is a paid call. The park states each call's
// estimate beside its name, as `<name> (est £0.03)`; the pass runs it only within both caps, and logs
// every one it starts to the repo's spend log, one JSON line { at, day, name, key, head, est }, which
// the daily cap is checked against. Amounts are pounds, compared in ten-thousandths of a pound.
const units = (pounds) => Math.round(Number(pounds) * 1e4);
export const pounds = (n) => { const u = units(n); return `£${u % 100 ? (u / 1e4).toString() : (u / 1e4).toFixed(2)}`; };

// The estimate the park gives entry `name`, in pounds, or null when it gives none in that form.
export function estimateOf(question, name) {
  const m = new RegExp(`(?<![\\w-]|[\\w-]\\.)${escape(name.toLowerCase())}\\s*\\(\\s*est\\.?\\s*£\\s*(\\d+(?:\\.\\d+)?)\\s*\\)`).exec(String(question ?? '').toLowerCase());
  return m ? Number(m[1]) : null;
}

// The repo's spend log, shared by every batch of the repo, as the caps are the repo's config.
export const spendFile = (state) => join(repoStateOf(state), 'live-read-spend.jsonl');

// What entry `name` has spent on `day`, in pounds, from the spend log at `file`.
export function spentOn(file, name, day) {
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { return 0; }
  let u = 0;
  for (const line of text.split('\n')) {
    let r = null;
    try { r = JSON.parse(line); } catch { continue; }
    if (r?.name === name && r.day === day && Number.isFinite(Number(r.est))) u += units(r.est);
  }
  return u / 1e4;
}

export function logSpend(file, rec) {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(rec)}\n`);
}

// Why paid entry `read` ({ name, caps }) may not run at estimate `est` with `spent` already spent
// today, or null when it may. A free read (no caps) always may. An estimate under a ten-thousandth
// of a pound is no estimate: a paid call costs something, and a day at its cap must refuse the next.
export function capRefusal(read, est, spent) {
  if (!read.caps) return null;
  const { name, caps } = read;
  const at = `${pounds(caps.call)}/call, ${pounds(caps.day)}/day`;
  if (est == null) return `live read ${name} is a paid call (${at}), and the park gave no estimate for it, as \`${name} (est £0.03)\``;
  if (!(units(est) > 0)) return `live read ${name} is a paid call (${at}), and the park gave it an estimate of ${pounds(est)}, which is no cost: state what it costs, as \`${name} (est £0.03)\``;
  if (units(est) > units(caps.call)) return `live read ${name} is estimated at ${pounds(est)}, over its ${pounds(caps.call)}/call cap`;
  if (units(spent) + units(est) > units(caps.day)) return `live read ${name} has spent ${pounds(spent)} today of its ${pounds(caps.day)}/day cap, so a call estimated at ${pounds(est)} would pass it`;
  return null;
}

const stem = (key, head, name) => `${key}-${head}-${name}`;
const file = (dir, key, head, name, ext) => join(dir, `${stem(key, head, name)}.${ext}`);
const lastLine = (p) => { try { return readFileSync(p, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? ''; } catch { return ''; } };

// The most a read may print on stdout to be saved: over it nothing is saved and the park is the person's.
export const MAX_BYTES = 1024 * 1024;

// The read of entry `name` recorded for ticket `key` at `head`, or null when none was started there:
// { state: 'running', command, base } or { state: 'done', command, base, code (a number, or null when
// it stopped without writing one), error (its last line on stderr, else on stdout), out (its stdout's
// path), bytes (its stdout's size) }, where base is the commit of the checkout it ran in, each with its
// process's `pid` and when it `started`. For a follow step's read, `head` is the day (pass/follow-read.mjs).
export function readRecord(dir, key, head, name) {
  if (!head) return null;
  const r = detachedRecord(dir, stem(key, head, name));
  if (!r) return null;
  const { command, base, pid, started } = r.rec;
  if (r.state === 'running') return { state: 'running', command, base, pid, started };
  const out = file(dir, key, head, name, 'out');
  const error = cutText(lastLine(file(dir, key, head, name, 'err')) || lastLine(out), 300);
  let bytes = 0;
  try { bytes = statSync(out).size; } catch { bytes = 0; }
  return { state: 'done', command, base, pid, started, code: r.code, error, out, bytes };
}

// Starts `command` with sh in cwd (the checkout prepareCheckout made, at commit `base`), detached
// (check-build.mjs startDetached): stdout and stderr to their files, its exit code to the code file.
// Returns the pid.
export function startRead(dir, { key, head, name, command, cwd, base }) {
  return startDetached(dir, stem(key, head, name), { command, cwd, streams: ['out', 'err'], label: 'live-read', record: { name, base } });
}

// Brings the pass's own checkout at `dir` to origin's `branch`, cloning `origin` there first if it is
// not yet a checkout: fetched, detached at the fetched commit, and clean, ignored files included.
// Nothing is cleaned or reset away: a checkout something wrote into is reported, not wiped, so the
// person sees what did. { ok: true, sha } or { ok: false, why }.
export function prepareCheckout(dir, { origin, branch }) {
  const git = hooklessGit(120000);
  const tail = gitError;
  if (!origin) return { ok: false, why: 'the primary checkout has no origin remote to clone it from' };
  if (!existsSync(join(dir, '.git'))) {
    if (existsSync(dir) && readdirSync(dir).length) return { ok: false, why: `${dir} is not a git checkout, and is not empty` };
    const c = git('clone', '--quiet', '--', origin, dir);
    if (c.status !== 0) return { ok: false, why: `cloning ${origin} into ${dir} failed: ${tail(c)}` };
  }
  const ref = `refs/remotes/origin/${branch}`;
  // From `origin` as given, not the remote the clone recorded, so a moved origin is followed.
  const f = git('-C', dir, 'fetch', '--quiet', '--', origin, `+refs/heads/${branch}:${ref}`);
  if (f.status !== 0) return { ok: false, why: `fetching origin's ${branch} into ${dir} failed: ${tail(f)}` };
  const s = git('-C', dir, 'status', '--porcelain', '--ignored', '--untracked-files=all');
  if (s.status !== 0) return { ok: false, why: `reading ${dir}'s status failed: ${tail(s)}` };
  if (s.stdout.trim()) return { ok: false, why: `${dir} is not clean (${dirtyPaths(s.stdout)})` };
  const co = git('-C', dir, 'checkout', '--quiet', '--detach', ref);
  if (co.status !== 0) return { ok: false, why: `checking out origin's ${branch} in ${dir} failed: ${tail(co)}` };
  const head = git('-C', dir, 'rev-parse', 'HEAD').stdout.trim();
  const want = git('-C', dir, 'rev-parse', ref).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(head) || head !== want) return { ok: false, why: `${dir} is at ${head.slice(0, 9) || 'no commit'}, not origin's ${branch} ${want.slice(0, 9)}` }; // cut-ok: a sha
  return { ok: true, sha: head };
}

// Where the reads merged tickets' follow steps name (pass/follow-read.mjs) keep their output, and their
// checkers theirs: beside the repo's state directory, never under it, as every other follow-step checker
// may read that and quote it on a PR.
export function followReadDir(state) {
  const repoState = repoStateOf(state);
  return join(dirname(repoState), 'follow-reads', basename(repoState), relative(repoState, state));
}

// Whether something runs in the pass's one checkout for live reads and check builds, so it may not be moved:
// never once this pass has brought it up, as what runs there then started from it. `ctx` is pass.mjs's CTX.
export const checkoutBusy = (ctx) => !ctx.readCheckout && [ctx.READ_DIR, followReadDir(ctx.state), ctx.BUILD_DIR].some((dir) => anyRunning(dir));
// Brings that checkout to origin's default branch, once a pass: { cwd, sha }, { busy: true } while it may not
// be moved, or { why } where it cannot be brought there, which no later pass clears by itself.
export function bringCheckout(ctx) {
  if (checkoutBusy(ctx)) return { busy: true };
  ctx.readCheckout ??= prepareCheckout(ctx.READ_CHECKOUT, { origin: ctx.originUrl(), branch: ctx.READ_BRANCH });
  const { ok, sha, why } = ctx.readCheckout;
  return ok ? { cwd: ctx.READ_CHECKOUT, sha } : { why: `the pass's checkout could not be brought to origin's ${ctx.READ_BRANCH}: ${why}` };
}

// Saves a finished read's stdout as the ticket's fixture, <fixtures>/<key>/<name>.json, mode 0644.
// Returns its path.
export function saveFixture(fixtures, key, name, out) {
  const dir = join(fixtures, key);
  mkdirSync(dir, { recursive: true });
  const to = join(dir, `${name}.json`);
  copyFileSync(out, to);
  chmodSync(to, 0o644);
  return to;
}

// The commit `worktree` is at, or null where it cannot be read.
export function worktreeHead(worktree) {
  const r = spawnSync('git', ['-C', worktree, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  const sha = (r.stdout ?? '').trim();
  return r.status === 0 && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

// Where a ticket's fixtures are copied in its worktree, relative to the root: untracked, and kept out
// of git status by the worktree's info/exclude.
export const WORKTREE_FIXTURES = '.desk-fixtures';

// A folder in the worktree the pass writes into: whatever the worker left at its path that is not a
// real folder (a symlink above all, which would carry the pass's writes out of the worktree) is
// removed, without following it, and the folder made.
function realDir(path) {
  let st = null;
  try { st = lstatSync(path); } catch { st = null; }
  if (st && !st.isDirectory()) unlinkSync(path);
  if (!st || !st.isDirectory()) mkdirSync(path);
}

// Writes `data` to `to`, mode 0644, replacing what is there without following a symlink at `to`.
function writeNew(to, data) {
  rmSync(to, { force: true, recursive: true });
  const fd = openSync(to, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o644);
  try { writeSync(fd, data); fchmodSync(fd, 0o644); } finally { closeSync(fd); }
}

// Why the file holding `data` is a program and no recording, told by its content, or null: a `#!` line,
// or an ELF, Mach-O or Windows PE header. An image or a screen recording is none of these.
function programWhy(data) {
  const is = (what) => `it is a program (${what}), not a recording`;
  if (data.toString('latin1', 0, 2) === '#!') return is('a script with a #! line');
  if (data.length < 8) return null;
  const magic = data.readUInt32BE(0);
  if (magic === 0x7f454c46) return is('an ELF binary');
  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(magic)) return is('a Mach-O binary');
  // A universal Mach-O shares its first four bytes with a Java class, whose next four are 45 or more.
  if ([0xcafebabe, 0xcafebabf].includes(magic) && data.readUInt32BE(4) < 45) return is('a Mach-O binary');
  // `MZ` alone can start a text file: the header it points to settles it.
  if (data.toString('latin1', 0, 2) === 'MZ' && data.length >= 64) {
    const at = data.readUInt32LE(60);
    if (data.toString('latin1', at, at + 4) === 'PE\0\0') return is('a Windows PE binary');
  }
  return null;
}

// Copies ticket `key`'s fixtures into `worktree`/WORKTREE_FIXTURES/<key>/, from <state>/fixtures/<key>/
// and, for a named batch, the repo state's, where a person saves them and which a worker cannot read.
// Only regular files of at most `max` bytes are copied; a name in both folders is copied from the
// batch's. A file over the limit, a name holding a path separator, a program (programWhy), or anything
// that is not a regular file (a symlink, a folder) is left, with why. A host action's output, saved for the head it ran at
// (host-actions.mjs hostFixtureName), is copied only while the worktree is still at that head;
// otherwise it is left, and an earlier copy removed. Returns null when neither folder exists,
// otherwise { dir, copied: [name], refused: [{ name, why }] }.
export function copyFixtures({ state, key, worktree, max = MAX_BYTES }) {
  const from = [...new Set([state, repoStateOf(state)])].map((s) => join(s, 'fixtures', key)).filter((d) => existsSync(d));
  if (!from.length) return null;
  const dir = join(worktree, WORKTREE_FIXTURES, key);
  const copied = [];
  const refused = [];
  let head;
  const now = () => (head === undefined ? (head = worktreeHead(worktree)) : head);
  for (const src of from) {
    for (const name of readdirSync(src).sort()) {
      if (copied.includes(name)) continue;
      if (/[/\\]/.test(name)) { refused.push({ name, why: 'its name holds a path separator' }); continue; }
      const ranAt = hostFixtureHead(name);
      if (ranAt && ranAt !== now()) {
        refused.push({ name, why: `it is a result for ${ranAt.slice(0, 9)}, and the worktree is at ${now()?.slice(0, 9) ?? 'no commit'}` }); // cut-ok: a sha
        rmSync(join(dir, name), { force: true });
        continue;
      }
      const st = lstatSync(join(src, name));
      if (!st.isFile()) { refused.push({ name, why: `it is ${st.isSymbolicLink() ? 'a symlink' : 'not a file'}` }); continue; }
      if (st.size > max) { refused.push({ name, why: `it is ${st.size} bytes, over the ${max}-byte copy limit` }); continue; }
      const data = readFileSync(join(src, name));
      const program = programWhy(data);
      if (program) { refused.push({ name, why: program }); continue; }
      if (!copied.length) { realDir(dirname(dir)); realDir(dir); }
      writeNew(join(dir, name), data);
      copied.push(name);
    }
  }
  if (copied.length) excludeFromGit(worktree, `/${WORKTREE_FIXTURES}/`);
  return { dir, copied, refused };
}

// The most an answer's named files may total to be copied into a ticket's fixtures.
export const NAMED_MAX_BYTES = 50 * 1024 * 1024;

// The absolute paths an answer names (`~/` expanded against `home`), each once, in order. A path in
// quotes or backticks runs to the closing one, spaces and all; otherwise it starts a word or follows a
// bracket, runs to the first unescaped space (`Screen\ Recording`, as a dragged-in path is written),
// and loses a sentence's trailing punctuation. One slash and a word (`/pullbot`) is a slash command.
const PATH = /(?<=^|[\s(<[{])(["'`])((?:~\/|\/)[^\n]*?)\1(?=$|[\s.,;:!?)>\]}])|(?<=^|[\s"'`(<[{])((?:~\/|\/)(?:\\ |[^\s"'`)<>\]}])*)/g;
export function pathsIn(text, home = homedir()) {
  const out = [];
  for (const m of String(text ?? '').matchAll(PATH)) {
    const p = m[2]?.trimEnd() ?? m[3].replace(/[.,;:!?]+$/, '').replace(/\\ /g, ' ');
    if (!/^(~\/|\/[^/]+\/)/.test(p)) continue;
    const abs = resolve(p.startsWith('~/') ? join(home, p.slice(2)) : p);
    if (!out.includes(abs)) out.push(abs);
  }
  return out;
}

const inside = (p, dir) => { const rel = relative(resolve(dir), p); return rel === '' || (!!rel && !rel.startsWith('..') && !isAbsolute(rel)); };
// Where the disk ignores case (macOS and Windows by default), `~/library` and `/users/me` are the same
// folders as `~/Library` and `/Users/me`, so a path is judged in one case.
const fold = (p) => (['darwin', 'win32'].includes(process.platform) ? p.toLowerCase() : p);
const realOf = (p) => fold(realpathSync.native(p));

// Where installed programs live: an answer naming a path here (`/usr/bin/time -v`) names the tool it ran.
const PROGRAM_DIRS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/libexec', '/usr/local/bin', '/usr/local/sbin', '/opt/homebrew/bin', '/opt/homebrew/sbin', '/snap/bin'];

// Copies each existing file or folder an answer names into <state>/fixtures/<key>/, where the pass
// copies a ticket's fixtures into its worktree. A folder gives its own visible regular files, not its
// subfolders. Nothing is copied from the state folders, from home or above it, from a hidden folder or
// ~/Library (credentials, keychains and cookies live there), from a system program folder
// (PROGRAM_DIRS), or from a git checkout's root, no program is copied (programWhy), and a path
// whose files total over `max` bytes copies nothing. A file whose name an earlier path in the answer
// already gave is not copied, so one never silently replaces another. { dir, copied: [{ path, names }],
// notFound: [path], tooLarge: [{ path, bytes }], refused: [{ path, why }], over: [name], replaced:
// [name] }, where `over` names copied files a worker's copy refuses and `replaced` the files that were
// already in the fixtures folder before this answer.
export function saveNamedFixtures({ state, key, text, home = homedir(), max = NAMED_MAX_BYTES }) {
  const dir = join(state, 'fixtures', key);
  const res = { dir, copied: [], notFound: [], tooLarge: [], refused: [], over: [], replaced: [] };
  const states = [...new Set([state, repoStateOf(state)])];
  const given = new Map();
  for (const path of pathsIn(text, home)) {
    if (states.some((s) => inside(path, s))) continue;
    if (!existsSync(path)) { res.notFound.push(path); continue; }
    // Judged where a symlink leads, so a link cannot carry a hidden folder's files out.
    const real = realOf(path), realHome = existsSync(home) ? realOf(home) : fold(resolve(home));
    if (states.some((s) => existsSync(s) && inside(real, realOf(s)))) continue;
    if (inside(realHome, real)) { res.refused.push({ path, why: 'it is your home folder or above it' }); continue; }
    // Judged as named too: a program folder can hold links to where the program is installed.
    const programs = PROGRAM_DIRS.find((d) => inside(fold(path), fold(d)) || inside(real, fold(d)));
    if (programs) { res.refused.push({ path, why: `it is in ${programs}, where programs live, so it was read as a tool and not a recording` }); continue; }
    const segs = relative(inside(real, realHome) ? realHome : '/', real).split(sep);
    if (segs.some((s) => s.startsWith('.'))) { res.refused.push({ path, why: 'it is in a hidden folder' }); continue; }
    if (inside(real, realHome) && segs[0] === fold('Library')) { res.refused.push({ path, why: 'it is in ~/Library, where apps keep keychains, cookies and mail' }); continue; }
    const st = statSync(path);
    let files;
    if (st.isFile()) files = [{ from: path, name: basename(path), size: st.size }];
    else if (st.isDirectory()) {
      if (existsSync(join(path, '.git'))) { res.refused.push({ path, why: 'it is a git checkout: name the folder or file inside it' }); continue; }
      files = [];
      for (const name of readdirSync(path).sort()) {
        if (name.startsWith('.')) continue;
        const f = lstatSync(join(path, name));
        if (f.isFile()) files.push({ from: join(path, name), name, size: f.size });
        else res.refused.push({ path: join(path, name), why: `it is ${f.isSymbolicLink() ? 'a symlink' : 'a folder'}, and only the files directly in a named folder are copied` });
      }
    } else { res.refused.push({ path, why: 'it is not a file or folder' }); continue; }
    const bytes = files.reduce((n, f) => n + f.size, 0);
    if (bytes > max) { res.tooLarge.push({ path, bytes }); continue; }
    if (!files.length) continue;
    const names = [];
    for (const f of files) {
      if (given.has(fold(f.name))) { res.refused.push({ path: f.from, why: `a file named ${f.name} was already copied from ${given.get(fold(f.name))}: rename one and record it again` }); continue; }
      let there = null;
      try { there = lstatSync(join(dir, f.name)); } catch { there = null; }
      if (there && !there.isFile()) { res.refused.push({ path: f.from, why: `${join(dir, f.name)} is ${there.isSymbolicLink() ? 'a symlink' : 'a folder'}, which is never replaced` }); continue; }
      const data = readFileSync(f.from);
      const program = programWhy(data);
      if (program) { res.refused.push({ path: f.from, why: program }); continue; }
      if (there) res.replaced.push(f.name);
      mkdirSync(dir, { recursive: true });
      writeNew(join(dir, f.name), data);
      given.set(fold(f.name), path);
      names.push(f.name);
      if (f.size > MAX_BYTES) res.over.push(f.name);
    }
    if (names.length) res.copied.push({ path, names });
  }
  return res;
}
