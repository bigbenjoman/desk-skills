// An interrupted Codex build's needs-you item, and what the person's approve on it records: the ticket's
// checkpoint (checkpoint.mjs), for one new session of the login or subscription they name, and the ticket
// queued to resume, which the next pass starts from that checkpoint (pass/start-local.mjs
// startFromCheckpoint). Every check that start makes is made here first, so an approval it would refuse
// writes nothing.
import { uptime } from 'node:os';
import { APPROVAL_MAX_MS, checkpointRefusal, checkpointWriter, newCheckpoint, worktreeUsers } from './checkpoint.mjs';
import { claudeLogins } from './claude-logins.mjs';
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

// Who a new session of ticket `t` in repo `slug` starts on, as an approval names it (pass/start-login.mjs
// checkpointPick): { name, pinned }. `pinned` is false where that is the pass's own login (a repo that
// codes on Codex, or one with no subscriptions file): this process cannot read it, so `name` is the one
// the build's own start recorded, null with none.
export function recipientFor(slug, t) {
  const subs = readSubscriptions(subscriptionsPath());
  const s = repoSubscription(subs, codingPinOf(null, subs, slug));
  if (s.go) return { name: s.go.name, pinned: true };
  if (s.codex || (!subs.exists && s.source === 'default')) return { name: t.login?.name ?? null, pinned: false };
  return { name: s.login?.name ?? null, pinned: true };
}

// Why no session of `to` would take ticket `t`, or null.
function recipientRefusal(slug, t, to) {
  const on = recipientFor(slug, t);
  if (!to) return `approve names who may take it: approve ${on.name ?? '<login>'}`;
  if (on.pinned) return on.name === to ? null : `new sessions here start on ${on.name ?? 'no login now'}, not ${to}`;
  const known = [...new Set([on.name, ...claudeLogins().map((l) => l.name)].filter(Boolean))];
  return known.includes(to) ? null : `${to} is not one of this computer's logins (${known.join(', ')})`;
}

// The item: approving it is recommended, and says what that does. `need`, `note` and `more` (the actions
// after approve and resume) are the parked item's own.
export function checkpointItem(r, t, { need, note, more }) {
  let to = null;
  try { to = recipientFor(r.slug, t).name; } catch { /* unreadable subscriptions: the person names the login */ }
  return { kind: 'parked', need, note, actions: [
    [`approve${to ? ` ${to}` : ''}`, `hands its last commit to one new session on ${to ?? 'the login you name'}, which carries on from there and is given nothing else of the interrupted one. It is refused, with nothing changed, if the branch has moved, the worktree holds uncommitted work or the old session may still be running, and it lasts ${HOURS} hours`,
      `${to ? '' : 'approve "<login>"; '}add "<test summary>" to say what was tested, or the new session is told no tests were run`],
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
  const refused = recipientRefusal(r.slug, t, to) ?? handoffTarget({ worktree: t.worktree, branch: t.branch });
  if (refused) return no(refused);
  const base = r.q?.base ?? defaultOf(r);
  const checkpoint = newCheckpoint(t, { base, by: owner, to, tests, now });
  const { head } = checkpoint, left = t.worker_head?.sha;
  if (head && left && head !== left) return no(`its branch has moved to ${head.slice(0, 9)} since its last session left it at ${left.slice(0, 9)}`); // cut-ok: a sha
  if (head && !checkpoint.base) return no(`no commit its branch shares with ${base} could be read`);
  const held = checkpointWriter(r.stateDir, t, { users: (reads.users ?? worktreeUsers)(t.worktree), bootMs: bootTime(process.env.DESK_BOOT_TIME, now, uptime()), rows: reads.rows });
  const why = checkpointRefusal({ ...t, checkpoint }, { owner, to, held, now });
  if (why) return no(why);
  // Only over the park and session it was checked on: one a pass or another answer moved on is left alone.
  const q = queue(['set', t.key, '--if', 'state=parked', '--if', `session_id=${t.session_id}`, '--if', `park.since=${t.park?.since ?? ''}`,
    `checkpoint=${JSON.stringify(checkpoint)}`, 'state=triaged', 'resume=pending', 'resume_why=null', 'handoff=null', 'park=null']);
  if (!q.ok) return no(one(q.out).replace(/\.$/, ''));
  return { ok: true, line: `checkpoint approved at ${head.slice(0, 9)} for ${to} until ${checkpoint.approved.expires_at}, and queued to resume: the next pass with a free slot starts one new session from it. Tests, as approved: ${checkpoint.tests}.` };
}
