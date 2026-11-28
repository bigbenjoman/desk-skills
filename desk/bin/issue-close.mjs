#!/usr/bin/env node
// Closes the GitHub issue a §4 Tracker none ticket (`issue-<n>`) works from once its PR has merged,
// where the PR's `Closes #<n>` did not: a merge into a base other than the default branch, or a squash
// whose message dropped the keyword. The issue gets a "Merged in #<pr>." comment. Run straight after
// the merge; a follow step the ticket left for later does not hold it open (it stays on needs-you).
// Where §3 gh-issue-close is not yes, nothing is closed and the issue is named as ready to close. Any
// other ticket, or a repo with a tracker, prints nothing.
//
//   issue-close.mjs <issue-n> --pr <n> [--repo <owner/name>]   (the repo defaults to §0 GitHub repo)
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as E from './desk-env.mjs';
import { ticketIssue } from './closing-keywords.mjs';
import { sh, why, parse, issueNotOpen, closeIssue } from './linked-issues.mjs';

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// How long a keyword GitHub should act on is given to close the issue itself, read every WAIT_MS.
export const WAIT_TRIES = 6;
export const WAIT_MS = 5000;

// One line saying what happened to the issue ticket `issue-<n>` works from after PR <pr> merged:
// already closed, closed, ready to close, or left open and why. `run` is (cmd, args) -> {ok, out, err};
// `perm` is §3 gh-issue-close's value, or null when unset; `sleep` waits that many ms.
export function closeTicketIssue({ ticket, pr, repo, perm, run = sh, sleep = pause }) {
  const n = ticketIssue(ticket);
  if (n == null) return [];
  const ref = `${repo}#${n}`;
  const prRead = run('gh', ['pr', 'view', String(pr), '--repo', repo, '--json', 'state,closingIssuesReferences']);
  const p = prRead.ok ? parse(prRead) : undefined;
  if (!p?.state) return [`${ref} left open: PR #${pr} could not be read (${prRead.ok ? 'no state' : why(prRead)})`];
  if (p.state !== 'MERGED') return [`${ref} left open: PR #${pr} is ${String(p.state).toLowerCase()}, not merged`];
  // GitHub acts on a keyword it honours a few seconds after the merge, so where the PR lists the issue
  // the state is read again for a while before desk closes it itself.
  const keyword = (p.closingIssuesReferences ?? []).some((i) => Number(i?.number) === n);
  for (let i = 0; i < (keyword ? WAIT_TRIES : 1); i++) {
    if (i) sleep(WAIT_MS);
    const notOpen = issueNotOpen(n, repo, run);
    if (notOpen) return [notOpen];
  }
  return [closeIssue({
    n, repo, comment: `Merged in #${pr}.`, perm, row: 'gh-issue-close', run,
    ready: `, PR #${pr} merged without closing it`, done: ' (its closing keyword did not close it; §3 gh-issue-close)',
  })];
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const take = (flag) => { const at = args.indexOf(flag); return at < 0 ? undefined : args.splice(at, 2)[1]; };
  const repo = take('--repo') ?? E.ghRepo();
  const pr = take('--pr');
  const [ticket] = args;
  if (!ticket || args.length > 1 || !/^[0-9]+$/.test(pr ?? '') || !/^[^/\s]+\/[^/\s]+$/.test(repo ?? '')) {
    console.error('usage: issue-close.mjs <issue-n> --pr <n> [--repo <owner/name>]'); process.exit(2);
  }
  if (E.ticketKind(ticket).kind !== 'issue') process.exit(0);
  for (const line of closeTicketIssue({ ticket, pr: Number(pr), repo, perm: E.permissionOrUnset('gh-issue-close') })) console.log(line);
}
