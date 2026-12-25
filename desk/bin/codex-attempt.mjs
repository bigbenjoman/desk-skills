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

// The park question for a Codex build whose process is gone with no exit record.
export const interruptedQuestion = (t) => `${t.key}'s Codex build on ${labelOf(t)} was interrupted: its process is gone and it left no exit record. `
  + `Its worktree ${t.worktree ?? '(none recorded)'} is kept as it was for inspection, and it is not resumed, since a Codex session cannot be. `
  + 'Not reached: the check, commit, push, PR, review and Jira steps';

// The wait line for a resume asked of a Codex build.
export const resumeRefusedLine = (t) => `${t.key}: a Codex build on ${labelOf(t)} cannot resume its session (resume=${t.resume}), so it waits to be requeued; `
  + `neither another Codex build nor a Claude worker is started on its worktree ${t.worktree ?? '(none recorded)'}. Requeue it with queue.mjs requeue ${t.key} for a fresh build`;
