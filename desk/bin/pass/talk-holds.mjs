// A Desk conversation, a process the pass did not start, or what is left of a ticket's last session,
// holding a worker's worktree: the checks the pass makes before it records a worker running there, and
// under the claim lock desk-ui takes to put a conversation or a skill in one. pass.mjs and pass/start-local.mjs call these through the context.
import { HOME } from '../desk-env.mjs';
import { CONVERSATION_HOLD } from '../desk-q-model.mjs';
import {
  claimLock,
  heldBy as holdRecord,
  heldFolders,
  registryPath,
} from '../desk-ui-sessions.mjs';
import {
  lock as takeLock,
  unlock as dropLock,
} from '../dir-lock.mjs';
import {
  dirUsers,
  insideOf,
  processCwds,
  usersText,
} from '../suite-wait.mjs';
import { codexAttemptOf } from '../codex-attempt.mjs';
import { lastWriterHeld, writerHeld } from '../worker-stop.mjs';
import { toResume } from './shared.mjs';
import { join } from 'node:path';

// The Desk conversation holding worktree `wt` (desk-ui-sessions.mjs heldFolders), as the hold's why, or null.
export function conversationHold(wt) {
  const inWt = insideOf(wt);
  const talk = heldFolders(registryPath(HOME)).find((c) => inWt(c.cwd));
  return talk ? `${CONVERSATION_HOLD} ${wt} (pid ${talk.pid})` : null;
}
// A process the pass did not start working in worktree `wt` (a skill in a Desk terminal or in Terminal,
// say), or a skill desk-ui opened in Terminal whose shell has not got there yet (its hold record,
// desk-ui-sessions.mjs heldBy), as the hold's why, or null. Pass `{ fresh: true }` under the claim lock.
// The hold record is read before the processes are: desk-ui drops it only once Terminal's shell works in
// the worktree, so a record gone by the time it is read means that shell is already in the snapshot.
export function userHold(wt, { fresh = false } = {}) {
  const hold = holdRecord(HOME, wt);
  if (hold) return `its worktree ${wt} is held: ${hold.why}`;
  const users = dirUsers(wt, [process.pid, process.ppid], processCwds({ fresh })) ?? [];
  return users.length ? `its worktree ${wt} is the working directory of ${usersText(users)}, which the pass did not start` : null;
}
// Ticket `t`'s last session where it is not known to have ended (worker-stop.mjs lastWriterHeld), as the
// hold's why, or null: every start on its branch waits on it, here or in the cloud, and takes no slot. A
// session to be resumed is held by its own processes alone, whatever its exit record says, as it is again
// as it resumes (start-local.mjs resumeKilled). A checkpoint's is checked only as its new session starts
// (startFromCheckpoint), which parks it.
export function writerHold(t, { state, bootMs, rows }) {
  const workers = join(state, 'workers');
  const held = !toResume(t) ? lastWriterHeld(workers, t.key, t.session_id, { bootMs, rows })
    : codexAttemptOf(t) && t.checkpoint ? null : writerHeld(t.session_id, { pidFile: join(workers, `${t.key}.pid`), bootMs, rows });
  return held ? `its last session may still write to its branch ${t.branch ?? '(none recorded)'}: ${held}` : null;
}
// Runs `record()`, which records `key`'s worker running in worktree `wt`, unless a Desk conversation
// holds that worktree now, or a process works in it (a skill desk-ui started in a terminal, which no
// registry names). Checked under the claim lock desk-ui takes to put a conversation or a skill there
// (desk-ui-sessions.mjs claimLock), so one started since the spawn loop's check either holds it here,
// and the worker waits as the loop's hold does, or finds the worker running and works in a copy or is
// refused, `hold(key, talk, cause)` (pass/spawn-handlers.mjs holdForTalk) saying why. -> record()'s result, or 'held'
export function recordUnlessTalk(key, wt, record, hold) {
  const dir = claimLock(HOME, wt);
  let talk = null, cause = 'step';
  try { takeLock(dir); } catch (e) { talk = `${CONVERSATION_HOLD} ${wt}, or may: its claim lock is held (${e.message})`; cause = claimCause(e); }
  if (!talk) {
    try {
      talk = conversationHold(wt) ?? userHold(wt, { fresh: true });
      if (!talk) return record();
    } finally { dropLock(dir); }
  }
  hold(key, talk, cause);
  return 'held';
}
// The cause of a claim lock not taken (dir-lock.mjs lock): its wait timing out, which carries no code,
// clears by itself (rerun); a filesystem error (EACCES and the like) waits on the person (step).
export function claimCause(e) { return e?.code ? 'step' : 'rerun'; }
