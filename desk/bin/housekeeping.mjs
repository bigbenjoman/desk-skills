#!/usr/bin/env node
// The pull requests desk opens for its own housekeeping in the repos it runs on, and the person's
// approval of them. There are two kinds, told by their branch:
//   designs    desk-design-migrate/<base>, which moves tracked design folders to design refs
//   templates  desk-templates-<YYYY-MM-DD>, after §5's prefix, which /desk-update cuts to bring the
//              repo's committed desk scripts up to date
// needs-you lists every one, in every repo, as one item (needs-you-ticketless.mjs). Approving it records
// each PR here at the head and into the target shown, in <repo state>/housekeeping.json:
//   { approved: { <pr>: { head, target, at, from? } } }
// The merge driver takes a PR so approved out of draft and merges it once green, at that head only. A clean
// update from the target keeps the approval: `carry` moves it to the new head, `from` being the head the
// person approved, and both the pass and `covers` ask it to. At any other head the PR is asked again. The
// approval stands in for a clean review there. It is kept for the repo and not on a batch's queue, so a
// batch that ends before the PR is green does not lose it.
//
//   housekeeping.mjs covers <pr> <head sha> <target>   exit 0 where the approval covers this PR at this head
//                                                      into this target, or carries to it; 3 where it was
//                                                      approved at another head or target, saying so; 1 where
//                                                      it was not approved
// Exit 2 on usage, or where the approvals cannot be read.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { gitIn, readInstalled } from './installed.mjs';
import { isMain } from './is-main.mjs';
import { approvalCovers, sameSha } from './standing.mjs';
import { verdictCarries } from './undraft.mjs';

// The branch each design-folder PR comes from is this followed by the branch it deletes from.
export const MIGRATE_BRANCH = 'desk-design-migrate/';
const TEMPLATES_BRANCH = /^(?:[^/]+\/)?desk-templates-\d{4}-\d{2}-\d{2}$/;
// The kind of housekeeping PR branch `branch` makes, or null for any other PR.
export function housekeepingKind(branch) {
  const b = String(branch ?? '');
  return b.startsWith(MIGRATE_BRANCH) ? 'designs' : TEMPLATES_BRANCH.test(b) ? 'templates' : null;
}

// ---- the person's approval ----------------------------------------------------------------------
const FILE = 'housekeeping.json';
const short = (sha) => String(sha ?? '').slice(0, 9); // cut-ok: a sha
// Every approval kept in repo state folder `state`: { <pr>: { head, target, at, from? } }. A file that cannot be
// read throws, so a caller about to merge or approve stops on it.
export function readApprovals(state) {
  const file = join(state, FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).approved ?? {} : {};
}
// Whether approvals `all` cover PR `pr` at `sha` into `target`. -> { ok, known, why }, `known` where the PR
// was approved at all.
export function covers(all, pr, sha, target) {
  const a = all?.[String(pr)];
  if (!a) return { ok: false, known: false, why: `#${pr} is not among the housekeeping PRs approved` };
  const r = approvalCovers({ approved: { merge: { target: a.target, heads: { [pr]: a.head } } } }, pr, sha, target);
  return { known: true, ok: r.ok, why: r.ok && a.from ? `approved at ${short(a.from)}, before only clean updates from ${target}, into ${target}` : r.why };
}
// Moves the approval of PR `pr` to `sha` where only clean merges of `target` (and empty commits) came since
// the head approved (undraft.mjs verdictCarries). -> whether it did. git(args) runs git in the repo's
// checkout -> { ok, out }; what git cannot say carries nothing.
export function carry(state, pr, sha, target, git) {
  const was = readApprovals(state)[String(pr)];
  if (!was || was.target !== target || sameSha(was.head, sha)) return false;
  if (!git(['fetch', '-q', 'origin', target, `pull/${pr}/head`]).ok) return false;
  if (!verdictCarries({ from: was.head, head: sha, base: `origin/${target}`, git })) return false;
  const file = join(state, FILE);
  return withDirLock(`${file}.lock`, () => {
    // The person may have approved it at another head while git was asked.
    const all = readApprovals(state), now = all[String(pr)];
    if (now?.head !== was.head || now.target !== target) return false;
    writeJsonAtomic(file, { approved: { ...all, [pr]: { ...now, head: sha, from: now.from ?? now.head } } });
    return true;
  });
}
// Records PRs `prs` ([{ pr, head, target }]) as approved, and drops the approval of each PR not in `open`,
// the numbers of the repo's housekeeping PRs still open.
export function approve(state, prs, { open, at = new Date().toISOString() }) {
  const file = join(state, FILE);
  withDirLock(`${file}.lock`, () => {
    const kept = Object.entries(readApprovals(state)).filter(([pr]) => open.includes(Number(pr)));
    writeJsonAtomic(file, { approved: { ...Object.fromEntries(kept), ...Object.fromEntries(prs.map(({ pr, head, target }) => [pr, { head, target, at }])) } });
  });
}

// ---- the release every computer needs before a design-folder PR merges ----------------------------
const DESIGN_READER = 'desk/bin/desk-design.mjs';
// The first commit on the desk checkout `from`'s main branch that reads design refs, or null when none does.
export function firstRefsRelease(from) {
  if (!from) return null;
  const git = gitIn(from);
  for (const main of ['origin/main', 'main']) {
    const r = git('log', '--first-parent', '--reverse', '--format=%h', main, '-Srefs/desk/designs/', '--', DESIGN_READER);
    const first = r.status === 0 ? r.stdout.trim().split('\n')[0] : '';
    if (first) return first;
  }
  return null;
}
// That release, and whether the desk installed here has it: { release, here }, each null where it cannot be told.
export function refsRelease(installed = readInstalled()) {
  const release = firstRefsRelease(installed?.from);
  if (!release || !installed?.commit) return { release, here: null };
  const r = gitIn(installed.from)('merge-base', '--is-ancestor', release, installed.commit);
  return { release, here: r.status === 0 ? true : r.status === 1 ? false : null };
}

const git = (args) => { const r = spawnSync('git', args, { encoding: 'utf8', timeout: 60000 }); return { ok: r.status === 0, out: String(r.stdout ?? '').trim() }; };
const usage = () => { console.error('usage: housekeeping.mjs covers <pr> <head sha> <target>'); return 2; };
export const SUBCOMMANDS = {
  covers(rest, E) {
    if (rest.length !== 3) return usage();
    const state = E.repoStateOf(E.stateDir());
    let r = covers(readApprovals(state), ...rest);
    if (r.known && !r.ok && carry(state, ...rest, git)) r = covers(readApprovals(state), ...rest);
    (r.ok ? console.log : console.error)(r.why);
    return r.ok ? 0 : r.known ? 3 : 1;
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [sub, ...rest] = process.argv.slice(2);
  try { process.exitCode = (Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub] : usage)(rest, await import('./desk-env.mjs')); }
  catch (e) { console.error(`housekeeping: ${e.message}`); process.exitCode = 2; }
}
