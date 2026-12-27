// A Codex build's attempt as the pass reconciles it. A ticket whose recorded start login names
// a Codex subscription (pass/start-login.mjs codexPick, the queue's `login.codex`) was built by
// codex-worker.mjs: its session cannot be resumed, so neither a death nor a resume request may start
// another writer on its worktree. No heavy imports: pass/advance.mjs and pass/spawn-loop.mjs read it.

// The Codex subscription `t`'s current attempt started on ({ n, name, folder, label }), or null for a
// Claude worker. Read from the start's own record, never from the repo's coding pin now.
export const codexAttemptOf = (t) => (t?.login && typeof t.login === 'object' && t.login.codex ? t.login.codex : null);

// The fix tries that change the PR's code as a review asked: on a PR the supervisor published from a
// Codex patch (`codex_built`, pass.mjs publishCodexPatch), these run as a Codex worker too. A Fable
// escalation keeps its own fixed Claude model, and a clean rebuild (fix-tries.mjs) builds and commits
// on a branch of its own, which a Codex worker may not do and publishCodexPatch does not publish.
export const CODEX_FIX_KINDS = Object.freeze(['review', 'feedback']);
export const codexFixUp = (t) => !!(t?.codex_built && t.fix && !t.fix.finished && CODEX_FIX_KINDS.includes(t.fix.kind) && !['fable', 'clean'].includes(t.fix.escalate));

const labelOf = (t) => codexAttemptOf(t)?.label ?? codexAttemptOf(t)?.name ?? 'its Codex subscription';

// How each park of a held Codex build opens: interruptedQuestion, refusedQuestion and resumeRefusedLine.
const INTERRUPTED = (t) => `${t.key}'s Codex build on ${labelOf(t)} was interrupted: `;
const REFUSED = (t) => `${t.key}'s approved checkpoint was not used: `;
const NO_RESUME = (t) => `${t.key}: a Codex build on ${labelOf(t)} cannot resume its session `;
// Whether `t` is parked as an interrupted Codex build whose checkpoint a person may approve. Never an
// unfinished fix try, which keeps its own task (checkpoint.mjs checkpointRefusal).
export const interruptedPark = (t) => t?.state === 'parked' && !!codexAttemptOf(t) && !!t.session_id && !(t.fix && !t.fix.finished)
  && [INTERRUPTED, REFUSED, NO_RESUME].some((opens) => String(t.park?.question ?? '').startsWith(opens(t)));

// The park question for a Codex build whose process is gone with no exit record.
export const interruptedQuestion = (t) => `${INTERRUPTED(t)}its process is gone and it left no exit record. `
  + `Its worktree ${t.worktree ?? '(none recorded)'} is kept as it was for inspection, and it is not resumed, since a Codex session cannot be. `
  + 'Not reached: the check, commit, push, PR, review and Jira steps';

// The park question for an approved checkpoint (checkpoint.mjs) that started no session.
export const refusedQuestion = (t, why) => `${REFUSED(t)}${why}. No session was started, and its last session is not resumed or moved to another login. `
  + `Its worktree ${t.worktree ?? '(none recorded)'} and branch ${t.branch ?? '(none recorded)'} are kept as they are. A new approval, at the branch's commit now, is needed to hand its work on. `
  + 'Not reached: the rest of the build, the PR, review and Jira steps';

// A session started from a checkpoint is recorded with the build it took over, as the ticket's
// `checkpoint_from`: { by, session, login, writer, approved }, `by` the new session, `writer` the interrupted
// one's pid record (worker-stop.mjs writerRecord), since the new one's wrapper writes over the pid file, and
// `approved` the approval it started on (checkpoint.mjs approvedLogin).
// Where the new session never ran, the ticket's fields go back to the interrupted build, held again with
// its checkpoint spent, so no ordinary start takes its branch. `checkpoint_from` stays: a checkpoint
// approved after that is still checked against `writer`.
export const takenOver = (t, by, writer) => ({ by, session: t.session_id, login: t.login, writer, approved: t.checkpoint?.approved });
export const heldAgain = ({ session, login }) => [`session_id=${session}`, `login=${JSON.stringify(login)}`, 'checkpoint=null', 'handoff=null', 'resume=null', 'port=null'];
// The record of the build running session of `t` took over, or null where it did not start from a checkpoint.
export const takeoverOf = (t) => (t?.checkpoint_from && t.checkpoint_from.by === t.session_id ? t.checkpoint_from : null);

// The wait line for a resume asked of a Codex build.
export const resumeRefusedLine = (t) => `${NO_RESUME(t)}(resume=${t.resume}), so it waits to be requeued; `
  + `neither another Codex build nor a Claude worker is started on its worktree ${t.worktree ?? '(none recorded)'}. Requeue it with queue.mjs requeue ${t.key} for a fresh build`;
