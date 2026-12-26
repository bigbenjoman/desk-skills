// A checkpoint: the commit an interrupted writer left, which the owner approved handing to one new
// session of a named recipient. The queue holds it as the ticket's `checkpoint`:
//   { session, branch, head, base, stage, tests, approved: { by, to, at, expires_at } }
// `session` the interrupted session, `head` and `base` full commit ids, `stage` where the new session
// starts, `tests` the owner-approved test summary in one line, `to` the Claude login or OpenCode Go
// subscription that may take it. It is spent by one start or one refusal (pass/start-local.mjs
// startFromCheckpoint), and nothing in the interrupted session's log, transcript, resume file or handoff
// goes with it.
//
// The person's approve on the interrupted build's needs-you item writes it (needs-you-checkpoint.mjs).
// Until then the build stays held (codex-attempt.mjs): the spawn loop starts one only from a ticket that
// has a checkpoint.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { takeoverOf } from './codex-attempt.mjs';
import { loginIn } from './gate.mjs';
import { handoffTarget, roundStage } from './handoff.mjs';
import { worktreeHead } from './live-read.mjs';
import { dirUsers, processCwds } from './suite-wait.mjs';
import { treeStatus } from './untracked.mjs';
import { lastWriterHeld, writerHeld } from './worker-stop.mjs';

// The longest an approval may run, the longest test summary, and the most changed files named.
export const APPROVAL_MAX_MS = 24 * 60 * 60_000;
export const TESTS_MAX = 500;
export const FILES_MAX = 50;

const SHA = /^[0-9a-f]{40}$/;
const git = (wt, ...args) => {
  try { return execFileSync('git', ['--no-optional-locks', '-C', wt, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trimEnd(); } catch { return null; }
};

// The subscription or login a start's `pick` runs on, as an approval names it.
export const recipientOf = (pick) => pick?.go?.name ?? pick?.login?.name ?? null;

// The stage a session starts at from a build that never said how far it got, and the test summary of an
// approval that gives none.
const BUILD_STAGE = '3';
const TESTS_NOT_RUN = 'not run at this commit';

// The checkpoint of ticket `t` as its worktree stands, approved by `by` for `to` from `now` for as long
// as an approval may run. `base` is the branch it was cut from: the commit is the one the two share, on
// origin's copy where there is one. A head or base that cannot be read is null, which checkpointRefusal refuses.
export function newCheckpoint(t, { base, by, to, tests = '', now = Date.now() }) {
  const head = worktreeHead(t.worktree) ?? null;
  const shared = (ref) => git(t.worktree, 'merge-base', ref, head);
  return { session: t.session_id, branch: t.branch, head, base: head && (shared(`refs/remotes/origin/${base}`) || shared(`refs/heads/${base}`)) || null,
    stage: BUILD_STAGE, tests: tests.trim() || TESTS_NOT_RUN,
    approved: { by, to, at: new Date(now).toISOString(), expires_at: new Date(now + APPROVAL_MAX_MS).toISOString() } };
}

// The processes working in worktree `wt` but this one and its parent, or null where they could not be read.
export const worktreeUsers = (wt) => dirUsers(wt, [process.pid, process.ppid], processCwds({ fresh: true }));

// Why ticket `t`'s last writer is not known to have ended, or null (worker-stop.mjs), strictly: its
// session, whose pid record an earlier start from a checkpoint kept where that start's session wrote
// over the file, and then the session the file names now. `users` is worktreeUsers', `rows` the process table.
export function checkpointWriter(stateDir, t, { users, bootMs = null, rows }) {
  const workers = join(stateDir, 'workers');
  return writerHeld(t.session_id, { pidFile: join(workers, `${t.key}.pid`), kept: t.checkpoint_from?.writer, strict: true, users, bootMs, rows })
    ?? lastWriterHeld(workers, t.key, null, { bootMs, rows });
}

// Why approval `a` does not hold now, or null. `owner` is the person's own GitHub handle.
function approvalRefusal(a, { owner, to, now }) {
  if (!a || !loginIn(a.by, owner)) return 'the owner has not approved it';
  const at = Date.parse(a.at), until = Date.parse(a.expires_at);
  if (!Number.isFinite(at) || !Number.isFinite(until) || at > now) return 'its approval carries no readable start and end';
  if (until - at > APPROVAL_MAX_MS) return `its approval runs longer than ${APPROVAL_MAX_MS / 3_600_000} hours`;
  if (now >= until) return `its approval expired at ${a.expires_at}`;
  return a.to && a.to === to ? null : `it is approved for ${a.to || 'no recipient'}, not ${to ?? 'an unnamed login'}`;
}

// The login the owner's approval lets one session of queue row `t` run on, or null: its unspent
// checkpoint's while that approval holds, else the one its own last session started on, which a resume of
// that session keeps past the approval's end.
export function approvedLogin(t, { owner, now = Date.now() }) {
  const c = t?.checkpoint;
  const a = c ? (c.session === t.session_id ? c.approved : null) : takeoverOf(t)?.approved;
  return a && !approvalRefusal(a, { owner, to: a.to, now: c ? now : Date.parse(a.at) }) ? a.to : null;
}

// Why ticket `t`'s checkpoint cannot start a session now, or null. `held` is why its last writer is not
// known to have ended (worker-stop.mjs writerHeld, strict), or null. The worktree is read here: it must
// stand, clean, at the approved commit on the ticket's branch. An untracked file counts as unsaved
// work, but for the ones desk leaves (untracked.mjs).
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
  if (c.branch !== t.branch) return `the checkpoint is of branch ${c.branch ?? '(none)'}, not the ticket's, ${t.branch ?? '(none)'}`;
  const missing = handoffTarget({ worktree: t.worktree, branch: t.branch });
  if (missing) return missing;
  const head = worktreeHead(t.worktree);
  if (head !== c.head) return `its branch is at ${head?.slice(0, 9) ?? 'no readable commit'}, not the approved ${c.head.slice(0, 9)}`;
  if (git(t.worktree, 'merge-base', c.base, c.head) !== c.base) return `the checkpoint's base ${c.base.slice(0, 9)} is not behind its head`;
  const status = git(t.worktree, 'status', '--porcelain', '--untracked-files=all');
  if (status == null) return 'git status could not be read in its worktree';
  const unsaved = treeStatus(status);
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
