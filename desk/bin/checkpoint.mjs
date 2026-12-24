// A checkpoint: the commit an interrupted writer left, which the owner approved handing to one new
// session of a named recipient. The queue holds it as the ticket's `checkpoint`:
//   { session, branch, head, base, stage, tests, approved: { by, to, at, expires_at } }
// `session` the interrupted session, `head` and `base` full commit ids, `stage` where the new session
// starts, `tests` the owner-approved test summary in one line, `to` the subscription or login that may
// take it. It is spent by one start or one refusal (pass/start-local.mjs startFromCheckpoint), and
// nothing in the interrupted session's log, transcript, resume file or handoff goes with it.
//
// No command records an approval yet, so every interrupted Codex build stays held (codex-attempt.mjs);
// the spawn loop starts one only from a ticket that has a checkpoint.
import { execFileSync } from 'node:child_process';
import { loginIn } from './gate.mjs';
import { roundStage } from './handoff.mjs';

// The longest an approval may run, the longest test summary, and the most changed files named.
export const APPROVAL_MAX_MS = 24 * 60 * 60_000;
export const TESTS_MAX = 500;
export const FILES_MAX = 50;

const SHA = /^[0-9a-f]{40}$/;
const git = (wt, ...args) => {
  try { return execFileSync('git', ['--no-optional-locks', '-C', wt, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd(); } catch { return null; }
};

// The subscription or login a start's `pick` runs on, as an approval names it.
export const recipientOf = (pick) => pick?.codex?.name ?? pick?.go?.name ?? pick?.login?.name ?? null;

// Why approval `a` does not hold now, or null. `owner` is the person's own GitHub handle.
function approvalRefusal(a, { owner, to, now }) {
  if (!a || !loginIn(a.by, owner)) return 'the owner has not approved it';
  const at = Date.parse(a.at), until = Date.parse(a.expires_at);
  if (!Number.isFinite(at) || !Number.isFinite(until) || at > now) return 'its approval carries no readable start and end';
  if (until - at > APPROVAL_MAX_MS) return `its approval runs longer than ${APPROVAL_MAX_MS / 3_600_000} hours`;
  if (now >= until) return `its approval expired at ${a.expires_at}`;
  return a.to && a.to === to ? null : `it is approved for ${a.to || 'no recipient'}, not ${to ?? 'an unnamed login'}`;
}

// Why ticket `t`'s checkpoint cannot start a session now, or null. `held` is why its last writer is not
// known to have ended (worker-stop.mjs writerHeld, strict), or null. The worktree is read here: it must
// stand, clean, at the approved commit on the ticket's branch. An untracked file counts as unsaved
// work, but for the ones worktree setup leaves (`.claude/`, `.desk-*`).
export function checkpointRefusal(t, { owner, to, held, now = Date.now() }) {
  const c = t.checkpoint;
  if (!c || typeof c !== 'object') return 'it has no checkpoint';
  if (t.fix && !t.fix.finished) return 'an unfinished fix try keeps its own task';
  if (!c.session || c.session !== t.session_id) return `the checkpoint is of session ${c.session ?? '(none)'}, not its last one, ${t.session_id ?? '(none)'}`;
  if (!SHA.test(c.head) || !SHA.test(c.base)) return 'the checkpoint names no full commit id for its head and base';
  if (!roundStage(c.stage)) return `the checkpoint names stage ${c.stage ?? '(none)'}, which no session starts at`;
  if (typeof c.tests !== 'string' || !c.tests.trim() || c.tests.length > TESTS_MAX || /[\r\n]/.test(c.tests)) return `the checkpoint has no test summary of one line and at most ${TESTS_MAX} characters`;
  const refused = approvalRefusal(c.approved, { owner, to, now });
  if (refused) return refused;
  if (held) return `its last session is not known to have ended: ${held}`;
  if (!t.branch || c.branch !== t.branch || git(t.worktree, 'symbolic-ref', '--short', 'HEAD') !== t.branch) return `its worktree is not on the checkpoint's branch ${c.branch ?? '(none)'}`;
  const head = git(t.worktree, 'rev-parse', 'HEAD');
  if (head !== c.head) return `its branch is at ${head?.slice(0, 9) ?? 'no readable commit'}, not the approved ${c.head.slice(0, 9)}`;
  if (git(t.worktree, 'merge-base', c.base, c.head) !== c.base) return `the checkpoint's base ${c.base.slice(0, 9)} is not behind its head`;
  const status = git(t.worktree, 'status', '--porcelain', '--untracked-files=all');
  if (status == null) return 'git status could not be read in its worktree';
  const unsaved = status.split('\n').filter((l) => l && !/^\?\? "?\.(?:claude\/|desk-)/.test(l));
  return unsaved.length ? `its worktree holds ${unsaved.length} uncommitted file(s)` : null;
}

// The briefing section a session started from `t`'s checkpoint gets: the approved commit, the files it
// changes with their line counts, and the test summary.
export function renderCheckpoint(t) {
  const c = t.checkpoint;
  const files = (git(t.worktree, 'diff', '--numstat', `${c.base}..${c.head}`) ?? '').split('\n').filter(Boolean)
    .map((l) => { const [add, del, ...path] = l.split('\t'); return `- ${path.join('\t')} (+${add} -${del})`; });
  const more = files.length - FILES_MAX;
  return [
    `## Checkpoint: this session starts at Stage ${roundStage(c.stage)}`,
    '',
    `An earlier session on this ticket was interrupted and cannot be resumed. ${c.approved.by} approved handing you its committed work, and nothing else of that session. ` +
      `You are the only writer on branch ${t.branch}, in worktree ${t.worktree}, at commit ${c.head}.`,
    '',
    `Read its change with \`git diff ${c.base}..${c.head}\`. Never open that session's log, transcript, resume file or handoff: take the ticket, this change and the test summary as all that is known, and check the change yourself before you build on it.`,
    '',
    'Files it changes:',
    '',
    ...(files.length ? files.slice(0, FILES_MAX) : ['- none']), // cut-ok: a list of files, its rest counted below
    ...(more > 0 ? [`- and ${more} more, which the diff shows`] : []),
    '',
    `Tests, as approved: ${c.tests.trim()}`,
    '',
  ].join('\n');
}

// The park question for a checkpoint that was refused.
export const refusedQuestion = (t, why) => `${t.key}'s approved checkpoint was not used: ${why}. No session was started, and its last session is not resumed or moved to another login. `
  + `Its worktree ${t.worktree ?? '(none recorded)'} and branch ${t.branch ?? '(none recorded)'} are kept as they are. A new approval, at the branch's commit now, is needed to hand its work on. `
  + 'Not reached: the rest of the build, the PR, review and Jira steps';
