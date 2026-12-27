// Whether a round 1 may carry its P2s because it is the first review after a resolved conflict on a PR
// that had reviewed clean (config §3b "Carry P2s after a conflict"). desk-review's verdict.mjs asks it
// where a round 1 marks a P2 carried with no follow-up ticket. It rests on desk's own records alone,
// never on what the results file says:
//
//   the repair       the ticket's last conflict try (queue.json fix_tries) whose head the reviewed commit
//                    grew from, by a merge of the base. A conflict a worker resolved in a rebase of its
//                    own records no try, and a merged-tree failure or a rebuilt branch is no such repair
//   the verdict      the latest desk-review verdict the user's logins posted on the PR at that head, or the
//                    one the pass recorded as carried to it (findings.mjs recordCarry), with every count 0
//   the first review no verdict posted or recorded at a commit between that head and the reviewed one
//
// Anything missing or unreadable is a `why`, and the usual round 1 rule stands.
//
//   node conflict-carry.mjs <full reviewed SHA>   prints { from } or { why } as JSON, from the checkout
//
// verdict.mjs runs it as a process: modules here import verdict.mjs, which would wait on itself.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { isBaseMerge } from './base-merge.mjs';
import { readQueue } from './batch-state.mjs';
import { runBatches } from './batches.mjs';
import * as E from './desk-env.mjs';
import { findingsPath, readJsonl } from './findings.mjs';
import { conflictTries } from './fix-tries.mjs';
import { loginIn } from './gate.mjs';
import { isMain } from './is-main.mjs';
import { DESK_REVIEW_CLEAN, firstParentChain, parseVerdict, verdictAt } from './undraft.mjs';

export const CONFLICT_CARRY = 'conflict-carry';
const short = (sha) => String(sha).slice(0, 9);

// sha: the reviewed commit. ticket: its queue ticket. reviews: its PR's reviews, oldest first, as gh pr
// view gives them. lines: its findings lines. logins: whose verdicts count. git(args) -> { ok, out }.
// -> { from: the head the repair started from } or { why }.
export function conflictCarry({ sha, ticket, reviews, lines, logins, git }) {
  const tries = conflictTries(ticket?.fix_tries).filter((x) => x.head && x.base && !x.check);
  if (!tries.length) return { why: 'the ticket has no recorded conflict repair' };
  const chainOf = (x) => firstParentChain({ from: x.head, head: sha, base: `origin/${x.base}`, git });
  const repair = tries.findLast((x) => chainOf(x)?.some((c) => isBaseMerge(c, `origin/${x.base}`, git)));
  if (!repair) return { why: `${short(sha)} is not a recorded conflict repair's head with its base merged in` };
  const from = repair.head;

  const posted = (reviews ?? []).filter((r) => loginIn(r.author?.login, logins)).map((r) => parseVerdict(r.body)).filter(Boolean);
  const at = (head) => posted.findLast((v) => v.sha === head) ?? null;
  const between = chainOf(repair).map(([c]) => c).filter((c) => c !== sha);
  const earlier = between.find((c) => at(c) || (lines ?? []).some((l) => l?.head && c.startsWith(l.head)));
  if (earlier) return { why: `${short(earlier)} was already reviewed after the conflict repair, so this is not the first review after it` };

  const carriedFrom = (lines ?? []).findLast((l) => l?.head === from && l.from)?.from;
  const verdict = at(from) ?? (carriedFrom ? at(carriedFrom) : null);
  if (!verdict) return { why: `no review verdict is on record for ${short(from)}, the head the conflict repair started from` };
  const { clean, why } = verdictAt(verdict, verdict.sha, DESK_REVIEW_CLEAN);
  return clean ? { from } : { why: `before the conflict, ${why}` };
}

// conflictCarry's answer for `sha` reviewed in checkout `cwd`, its records read from this repo's batches
// and its PR. The ticket is the one whose branch is checked out there.
export function readConflictCarry(sha, { cwd = process.cwd() } = {}) {
  try {
    if (E.behaviourValue(CONFLICT_CARRY).value !== 'on') return { why: 'config §3b "Carry P2s after a conflict" is off' };
    const git = (args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); return { ok: r.status === 0, out: String(r.stdout ?? '').trim() }; };
    const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD']).out;
    const held = branch ? runBatches().filter((b) => existsSync(b.queue)).flatMap((b) => Object.entries(readQueue(b.queue).tickets ?? {})
      .filter(([, t]) => t.branch === branch).map(([key, ticket]) => ({ key, ticket, state: b.state }))) : [];
    if (held.length !== 1) return { why: `${held.length || 'no'} queue ticket${held.length > 1 ? 's have' : ' has'} the branch ${branch || '(none checked out)'}` };
    const { key, ticket, state } = held[0];
    const pr = conflictTries(ticket.fix_tries).at(-1)?.pr;
    if (pr == null) return { why: 'the ticket has no recorded conflict repair' };
    const r = spawnSync('gh', ['pr', 'view', String(pr), '--repo', E.ghRepo(), '--json', 'reviews'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
    if (r.status !== 0) return { why: `PR #${pr}'s reviews could not be read` };
    return conflictCarry({ sha, ticket, reviews: JSON.parse(r.stdout).reviews, lines: readJsonl(findingsPath(state, key)), logins: E.verdictLogins(), git });
  } catch (e) {
    return { why: `desk's conflict record could not be read: ${String(e?.message ?? e).split('\n')[0]}` };
  }
}

if (isMain(import.meta.url, process.argv[1])) {
  const [sha, ...rest] = process.argv.slice(2);
  if (!/^[0-9a-f]{40}$/.test(sha ?? '') || rest.length) { process.stderr.write('usage: conflict-carry.mjs <full reviewed SHA>\n'); process.exit(2); }
  process.stdout.write(`${JSON.stringify(readConflictCarry(sha))}\n`);
}
