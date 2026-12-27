#!/usr/bin/env node
// The pull requests desk opens for its own housekeeping in the repos it runs on, and the person's
// approval of them. There are two kinds, told by their branch:
//   designs    desk-design-migrate/<base>, which moves tracked design folders to design refs
//   templates  desk-templates-<YYYY-MM-DD>, after §5's prefix, which /desk-update cuts to bring the
//              repo's committed desk scripts up to date
// needs-you lists every one, in every repo, as one item (needs-you-ticketless.mjs). Approving it records
// each PR here at the head and into the target shown, in <repo state>/housekeeping.json:
//   { approved: { <pr>: { head, target, at } } }
// The merge driver takes a PR so approved out of draft and merges it once green, at that head only. The
// approval stands in for a clean review there. It is kept for the repo and not on a batch's queue, so a
// batch that ends before the PR is green does not lose it.
//
//   housekeeping.mjs covers <pr> <head sha> <target>   exit 0 where the approval covers this PR at this head
//                                                      into this target; 3 where it was approved at another
//                                                      head or target, saying so; 1 where it was not approved
// Exit 2 on usage, or where the approvals cannot be read.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withDirLock, writeJsonAtomic } from './dir-lock.mjs';
import { gitIn, readInstalled } from './installed.mjs';
import { isMain } from './is-main.mjs';
import { approvalCovers } from './standing.mjs';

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
// Every approval kept in repo state folder `state`: { <pr>: { head, target, at } }. A file that cannot be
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
  return { known: true, ...approvalCovers({ approved: { merge: { target: a.target, heads: { [pr]: a.head } } } }, pr, sha, target) };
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

const usage = () => { console.error('usage: housekeeping.mjs covers <pr> <head sha> <target>'); return 2; };
export const SUBCOMMANDS = {
  covers(rest, E) {
    if (rest.length !== 3) return usage();
    const r = covers(readApprovals(E.repoStateOf(E.stateDir())), ...rest);
    (r.ok ? console.log : console.error)(r.why);
    return r.ok ? 0 : r.known ? 3 : 1;
  },
};
if (isMain(import.meta.url, process.argv[1])) {
  const [sub, ...rest] = process.argv.slice(2);
  try { process.exitCode = (Object.hasOwn(SUBCOMMANDS, sub) ? SUBCOMMANDS[sub] : usage)(rest, await import('./desk-env.mjs')); }
  catch (e) { console.error(`housekeeping: ${e.message}`); process.exitCode = 2; }
}
