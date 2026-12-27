// An interrupted Codex build's needs-you item, and what the person's approve on it records: the ticket's
// checkpoint (checkpoint.mjs), for one new session of the login or subscription they name, and the ticket
// queued to resume, which the next pass starts from that checkpoint (pass/start-local.mjs
// startFromCheckpoint). Every check that start makes is made here first, so an approval it would refuse
// writes nothing.
import { uptime } from 'node:os';
import { APPROVAL_MAX_MS, checkpointRefusal, checkpointWriter, newCheckpoint, worktreeUsers } from './checkpoint.mjs';
import { codingPinOf, repoConfigValue, subscriptionsPath } from './desk-env.mjs';
import { handoffTarget } from './handoff.mjs';
import { readSubscriptions, repoSubscription } from './logins.mjs';
import { one } from './needs-you-shared.mjs';
import { defaultOf } from './needs-you-reads.mjs';
import { bootTime } from './pass/shared.mjs';

export { interruptedPark } from './codex-attempt.mjs';

const HOURS = APPROVAL_MAX_MS / 3_600_000;

// Who may take the checkpoint, and its test summary: the action's own second word (`approve <login>`, as
// the item offers it) with the text as the summary, else the text's first word and the rest of it.
export function approvalArgs(id, text) {
  if (id) return { to: id, tests: text };
  const [, to = '', tests = ''] = /^\s*(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
  return { to, tests };
}

// Who a new session of ticket `t` in batch `r` starts on, as an approval names it (pass/start-login.mjs
// checkpointPick), or null. On a repo that codes on Codex, or one with no subscriptions file, that is the
// pass's own login: the one its last pass recorded, else the one the build's own start did.
export function recipientFor(r, t) {
  const subs = readSubscriptions(subscriptionsPath());
  const s = repoSubscription(subs, codingPinOf(null, subs, r.slug));
  if (s.go) return s.go.name;
  if (s.codex || (!subs.exists && s.source === 'default')) return r.q?.pass?.login ?? t.login?.name ?? null;
  return s.login?.name ?? null;
}

// The hold on `to` the last pass recorded (pass.mjs `pin_held`: its subscription at its limit, or its key
// refused), or null with none or one whose reset has passed.   -> { why, until: ms, or NaN where not known }
function holdOn(r, to, now) {
  const held = r.q?.pass?.pin_held;
  const until = Date.parse(held?.until);
  return !held || held.name !== to || until <= now ? null : { why: held.why, until };
}
// Why an approval for `to` would end before a session could start on it, or null.
function outlasted(r, to, now) {
  const held = holdOn(r, to, now);
  if (!held || held.until < now + APPROVAL_MAX_MS) return null;
  const when = Number.isNaN(held.until) ? 'once it takes work again' : `within ${HOURS} hours of its reset at ${new Date(held.until).toISOString()}`;
  return `no session can start on ${to} now (${held.why}), and an approval lasts only ${HOURS} hours, so approve it ${when}`;
}

// Why no session of `to` would take ticket `t`, or null.
function recipientRefusal(r, t, to, now) {
  const on = recipientFor(r, t);
  if (!to) return `approve names who may take it: approve ${on ?? '<login>'}`;
  return on === to ? outlasted(r, to, now) : `new sessions here start on ${on ?? 'no login now'}, not ${to}`;
}

// The item: it says what approving does, and recommends it unless it would be refused for now. `need`, `note` and `more` (the actions
// after approve and resume) are the parked item's own.
export function checkpointItem(r, t, { need, note, more }) {
  let to = null;
  try { to = recipientFor(r, t); } catch { /* unreadable subscriptions: the person names the login */ }
  const does = `hands its last commit to one new session on ${to ?? 'the login you name'}, which carries on from there and is given nothing else of the interrupted one. It is refused, with nothing changed, if the branch has moved, the worktree holds uncommitted work or the old session may still be running, and it lasts ${HOURS} hours`;
  const wait = to && outlasted(r, to, Date.now());
  return { kind: 'parked', need, note, actions: [
    [`approve${to ? ` ${to}` : ''}`, ...(wait ? [null, `${does}. Not yet: ${wait}`] : [does,
      `${to ? '' : 'approve "<login>"; '}add "<test summary>" to say what was tested, or the new session is told no tests were run`])],
    ['resume', null, 'resume "<instruction>" starts the build again from the beginning instead'], ...more] };
}

// Records the person's approval of ticket `t`'s checkpoint for `to`, with `tests` its test summary, and
// queues the ticket to resume. `queue(args)` runs queue.mjs on the ticket's batch; `reads` stands in for
// the process table and the worktree's processes.   -> { ok, line }
export function approveCheckpoint(r, t, { to, tests = '', by = null, now = Date.now(), queue, reads = {} }) {
  const no = (why) => ({ ok: false, line: `not approved: ${why}. Nothing was changed.` });
  if (by === 'decider') return no('only a person approves a checkpoint');
  const owner = repoConfigValue(r.slug, 'github-handle');
  if (!owner) return no('config §1 GitHub handle is not set, so the approval would name nobody');
  const refused = recipientRefusal(r, t, to, now) ?? handoffTarget({ worktree: t.worktree, branch: t.branch });
  if (refused) return no(refused);
  const base = r.q?.base ?? defaultOf(r);
  const checkpoint = newCheckpoint(t, { base, by: owner, to, tests, now });
  const { head } = checkpoint, left = t.worker_head?.sha;
  if (head && left && head !== left) return no(`its branch has moved to ${head.slice(0, 9)} since its last session left it at ${left.slice(0, 9)}`); // cut-ok: a sha
  if (head && !checkpoint.base) return no(`no commit its branch shares with ${base} could be read`);
  const writer = checkpointWriter(r.stateDir, t, { users: (reads.users ?? worktreeUsers)(t.worktree), bootMs: bootTime(process.env.DESK_BOOT_TIME, now, uptime()), rows: reads.rows });
  const why = checkpointRefusal({ ...t, checkpoint }, { owner, to, held: writer, now });
  if (why) return no(why);
  // Only over the park and session it was checked on: one a pass or another answer moved on is left alone.
  const q = queue(['set', t.key, '--if', 'state=parked', '--if', `session_id=${t.session_id}`, '--if', `park.since=${t.park?.since ?? ''}`,
    `checkpoint=${JSON.stringify(checkpoint)}`, 'state=triaged', 'resume=pending', 'resume_why=null', 'handoff=null', 'park=null']);
  if (!q.ok) return no(one(q.out).replace(/\.$/, ''));
  const held = holdOn(r, to, now);
  return { ok: true, line: `checkpoint approved at ${head.slice(0, 9)} for ${to} until ${checkpoint.approved.expires_at}, and queued to resume: the next pass with a free slot${held ? ` after ${to} resets at ${new Date(held.until).toISOString()}` : ''} starts one new session from it. Tests, as approved: ${checkpoint.tests}.` };
}
