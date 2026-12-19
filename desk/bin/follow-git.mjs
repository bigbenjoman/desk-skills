// The git answers a follow step's gate asks (needs-you.mjs gateHeld) that cannot change once given, kept
// across builds and across processes in the repo's state folder (follow-git.json, read-cache.mjs
// openCache), so a listing asks git only what it has not been told:
//   - a commit named by its full SHA that git has: it stays there (a merged PR's commit is on the default
//     branch, which gc never drops);
//   - commit `a` on the line of commit `b` (merge-base a b is a): asked once for any two SHAs, and kept
//     on disk as `a` found on tip `b`. Where the ref has moved on since (the newest tip has the old one on
//     its line), every commit found on the old tip is on the new one too, so one git question for the tip
//     answers every commit found on it, where without this each commit asked git again.
// A no is never kept on disk (a commit not fetched yet, or not on the ref yet, may be later), and a ref
// moved back (a force-push) no longer has the old tip on its line, so its commits are asked again.
// Readers sharing the file can drop each other's entries on save; that only costs git questions.
import { repoStateOf } from './desk-env.mjs';
import { openCache } from './read-cache.mjs';
import { join } from 'node:path';

const SHA40 = /^[0-9a-f]{40}$/;
// An answer kept a month: a ticket's follow-on steps are settled well within that.
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
// Each state folder's disk cache, opened again (saved first) once a day, as openCache dates what it
// keeps by when it was opened; and `a b` -> whether a is on b's line, for every two SHAs asked since,
// a no included, dropped with them so a long-lived process keeps no more than a day's.
const REOPEN_MS = 24 * 60 * 60 * 1000;
const disks = new Map();
const pairs = new Map();
let opened = Date.now();
const diskOf = (stateDir) => {
  if (Date.now() - opened > REOPEN_MS) { saveFollowGit(); disks.clear(); pairs.clear(); opened = Date.now(); }
  const path = join(repoStateOf(stateDir), 'follow-git.json');
  if (!disks.has(path)) disks.set(path, openCache(path, { ttl: KEEP_MS }));
  return disks.get(path);
};

// gateHeld's two git questions for batch `stateDir`, answered from what is kept where it can be, else by
// `git(args)` (stdout trimmed, or null): commit(x) -> the commit's SHA or null; within(a, b) -> whether a
// is on b's line. With `keep` false (a reader a test gives, whose answers are its own) every one asks git.
export function followGit(stateDir, git, { keep = true } = {}) {
  if (!keep) return { commit: (x) => git(['rev-parse', '--verify', '--quiet', `${x}^{commit}`]), within: (a, b) => git(['merge-base', a, b]) === a };
  const disk = stateDir ? diskOf(stateDir) : null;
  // A read git has not answered (null: one still out while desk-q holds its reads, or one that failed) is
  // no answer, so nothing is kept and the next build asks again.
  const ask = (a, b) => {
    const k = `${a} ${b}`;
    if (pairs.has(k)) return pairs.get(k);
    const out = git(['merge-base', a, b]);
    if (out == null) return false;
    pairs.set(k, out === a);
    return out === a;
  };
  const commit = (x) => {
    const sha = SHA40.test(String(x));
    if (sha && disk?.get(`c:${x}`)) return x;
    const out = git(['rev-parse', '--verify', '--quiet', `${x}^{commit}`]);
    if (sha && out === x) disk?.set(`c:${x}`, true);
    return out;
  };
  const within = (a, b) => {
    if (!SHA40.test(String(a)) || !SHA40.test(String(b))) return git(['merge-base', a, b]) === a;
    const tip = disk?.get(`on:${a}`);
    const yes = (SHA40.test(String(tip)) && (tip === b || ask(tip, b))) || ask(a, b);
    if (yes && tip !== b) disk?.set(`on:${a}`, b);
    return yes;
  };
  return { commit, within };
}

// Writes every kept answer gained since the last save: after a listing's gates are read.
export function saveFollowGit() { for (const d of disks.values()) d.save(); }
