// What git answers about fixed commits, kept on disk and shared by every desk process (desk-ui, desk-q,
// the pass, needs-you): a merge-base of two full SHAs, whether one is an ancestor of another, and a
// rev-parse of a full SHA. Those answers cannot change, so each is asked of git once per machine while it
// is among the newest MAX_ANSWERS kept; one dropped is asked again.
// Only a successful answer is kept, so a failure or a commit not fetched yet is asked again; a question
// naming a branch, HEAD or any other ref is never answered here, as its answer moves; and nothing is kept
// for, or answered in, a shallow clone, whose missing history can make an answer wrong.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { writeTextAtomic } from './dir-lock.mjs';

export const answersFile = () => join(process.env.HOME || homedir(), '.desk-autopilot', 'machine', 'git-answers.json');
// The newest this many answers are kept; the oldest go first.
export const MAX_ANSWERS = 5000;

const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})(?:\^\{commit\})?$/;
const REV_PARSE_FLAGS = new Set(['--verify', '--quiet', '-q']);

// The key `git -C <dir> <args>` is kept under, and its dir, or null for a question this cache never
// answers: anything but `merge-base <sha> <sha>`, `merge-base --is-ancestor <sha> <sha>` and
// `rev-parse [--verify] [--quiet|-q] <sha>[^{commit}]` with every SHA in full.
export function questionOf(args) {
  if (args[0] !== '-C' || typeof args[1] !== 'string') return null;
  const [dir, cmd, ...rest] = args.slice(1);
  if (cmd === 'merge-base') {
    const shas = rest[0] === '--is-ancestor' ? rest.slice(1) : rest;
    if (shas.length !== 2 || !shas.every((s) => SHA.test(s))) return null;
  } else if (cmd === 'rev-parse') {
    const revs = rest.filter((a) => !REV_PARSE_FLAGS.has(a));
    if (revs.length !== 1 || !COMMIT.test(revs[0]) || rest.indexOf(revs[0]) !== rest.length - 1) return null;
  } else return null;
  return { dir, key: [cmd, ...rest].join(' ') };
}

// Whether the repository `dir` sits in is a shallow clone: true where it cannot be told (no .git found).
export function shallowAt(dir) {
  try {
    for (let d = resolve(dir); ; d = dirname(d)) {
      const dot = join(d, '.git');
      if (existsSync(dot)) return existsSync(join(commonDirOf(dot), 'shallow'));
      if (existsSync(join(d, 'objects')) && existsSync(join(d, 'HEAD'))) return existsSync(join(d, 'shallow')); // a bare repository
      if (dirname(d) === d) return true;
    }
  } catch { return true; }
}
// The common git directory of `dot` (a .git folder, or a worktree's .git file naming its own).
function commonDirOf(dot) {
  if (statSync(dot).isDirectory()) return dot;
  const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, 'utf8'));
  if (!m) throw new Error(`${dot} names no gitdir`);
  const gitDir = isAbsolute(m[1].trim()) ? m[1].trim() : resolve(dirname(dot), m[1].trim());
  const common = join(gitDir, 'commondir');
  if (!existsSync(common)) return gitDir;
  const c = readFileSync(common, 'utf8').trim();
  return isAbsolute(c) ? c : resolve(gitDir, c);
}

// The answers as last read from disk, by key, and the file's mtime then.
let kept = null, keptAt = null, keptFile = null;
const pending = new Map();
function read(file) {
  let at = null;
  try { at = statSync(file).mtimeMs; } catch { /* none saved yet */ }
  if (kept && keptFile === file && keptAt === at) return kept;
  let next = new Map();
  try {
    const parsed = at == null ? null : JSON.parse(readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) next = new Map(Object.entries(parsed).filter(([, v]) => typeof v === 'string'));
  } catch { /* unreadable: no answers, so git is asked */ }
  kept = next; keptAt = at; keptFile = file;
  return kept;
}

// spawnSync's result shape for a kept answer to `git <args>`, or null where none is kept or the question
// is not one this cache answers.
export function keptAnswer(args) {
  const q = questionOf(args);
  if (!q) return null;
  const out = pending.get(q.key) ?? read(answersFile()).get(q.key);
  if (out == null || shallowAt(q.dir)) return null;
  return { status: 0, signal: null, stdout: out, stderr: '', error: null };
}

// Keeps git's answer `r` (spawnSync's shape) to `git <args>` where it succeeded and the question is one this
// cache answers, saving it once the current turn ends (and before the process exits).
export function keepAnswer(args, r) {
  const q = questionOf(args);
  if (!q || !r || r.error || r.status !== 0 || typeof r.stdout !== 'string' || shallowAt(q.dir)) return;
  if (pending.get(q.key) === r.stdout || read(answersFile()).get(q.key) === r.stdout) return;
  if (!pending.size) queueSave();
  pending.set(q.key, r.stdout);
}

// spawnSync's result for `git <args>`: the kept answer, else `ask()`'s (a spawnSync of it), kept where it may be.
export function gitAnswer(args, ask) {
  const known = keptAnswer(args);
  if (known) return known;
  const r = ask();
  keepAnswer(args, r);
  return r;
}

// What `cmd args` prints, as run() (a throwing execFileSync of it) gives it: for a git question about fixed
// commits, the kept answer, else run()'s, kept where it may be. With `env` set, or another command, run().
export const gitText = (cmd, args, env, run) => (cmd !== 'git' || env ? run() : gitAnswer(args, () => ({ status: 0, stdout: run() })).stdout);

let exitHooked = false;
function queueSave() {
  setImmediate(saveAnswers);
  if (!exitHooked) { exitHooked = true; process.on('exit', saveAnswers); }
}
// Writes what is pending into the file, merged with what other processes saved there since it was read.
function saveAnswers() {
  if (!pending.size) return;
  const file = answersFile();
  const all = new Map(read(file));
  for (const [k, v] of pending) { all.delete(k); all.set(k, v); }
  pending.clear();
  const entries = [...all].slice(-MAX_ANSWERS);
  try {
    writeTextAtomic(file, JSON.stringify(Object.fromEntries(entries)));
    kept = new Map(entries);
    keptAt = statSync(file).mtimeMs;
    keptFile = file;
  } catch { /* unsaved: git is asked again next time */ }
}
