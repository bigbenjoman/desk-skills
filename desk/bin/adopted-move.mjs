#!/usr/bin/env node
// Moves an adopted PR's ticket to §4 Review state once the merge driver has merged it. A worker's own PR
// has its ticket moved at its Stage 8, when the PR opens; a PR adopted with its ticket (queue.mjs adopt
// or takeover, with --filed or a tracker key) never had a worker reach Stage 8, so without this its
// ticket stays where it was. Run straight after merge-driver.sh close_merged, so a ticket that step
// moved to §4 Done state reads Done here and is left. The decision is pass/review-move.mjs adoptedMove
// (the pass's Done step runs it too, for a merge the driver did not confirm); this runs its reads and
// writes with desk-jira, prints its lines for the driver's log and puts what is left to the person on
// needs-you (asks.mjs). A PR not adopted, or a ticket not on Jira, prints nothing.
//
//   adopted-move.mjs <KEY> --pr <n> [--state <dir>]   (the state defaults to desk-env's)
//   adopted-move.mjs <KEY> --move-to <state>          moves KEY by the transition whose target is <state>
//                                                     (shared.mjs transitionTo), else by <state> as a
//                                                     transition's name; merge-driver.sh jira_move's one rule
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import * as E from './desk-env.mjs';
import { readQueueAt, attachArchive, everyTicket } from './queue-store.mjs';
import { addAsk } from './asks.mjs';
import { adoptedMove, parseStatus, parseTransitions } from './pass/review-move.mjs';
import { transitionTo } from './pass/shared.mjs';

const last = (s) => String(s ?? '').trim().split('\n').pop();
const sh = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}`, err: `${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
};

// adoptedMove's actions, run with `run` (cmd, args) -> { ok, out, err }.
export const jiraHandlers = (run = sh) => ({
  status: (a) => { const r = run('desk-jira', ['get', a.key, '--json']); return { ok: r.ok, ...parseStatus(r.out), out: last(r.ok ? r.out : r.err || r.out) }; },
  transitions: (a) => { const r = run('desk-jira', ['transitions', a.key]); return { ok: r.ok, list: r.ok ? parseTransitions(r.out) : [], out: last(r.ok ? r.out : r.err || r.out) }; },
  transition: (a) => { const r = run('desk-jira', ['transition', a.key, a.id]); return { ok: r.ok, out: last(r.ok ? r.out : r.err || r.out) }; },
});

// Runs a decision generator to its end with `handlers`, synchronously. → its return value.
export function runDecision(gen, handlers) {
  let step = gen.next();
  while (!step.done) step = gen.next(handlers[step.value.type](step.value));
  return step.value;
}

// The wrap-up for ticket <key> after PR <pr> merged: nothing unless `ticket` (its queue record) was
// adopted with its ticket. → { lines, asks }.
export function adoptedWrapUp({ key, pr, ticket, perm, review, done, inProgress, run = sh }) {
  if (!ticket?.adopted || E.adoptedTicketless(ticket)) return { lines: [], asks: [] };
  const moveRow = E.permissionKey('jira-transition') ?? 'jira-transition';
  const { lines, asks } = runDecision(adoptedMove({ key, pr, review, done, inProgress, move: perm, moveRow }), jiraHandlers(run));
  return { lines, asks };
}

// Moves <key> to <state> by the transition whose target is that state, else by <state> as a
// transition's name, with `run` (cmd, args). → { ok, out }: the transition's own result.
export function moveTo({ key, state, run = sh }) {
  const h = jiraHandlers(run);
  const list = h.transitions({ key });
  const to = list.ok ? transitionTo(list.list, state) : null;
  const r = run('desk-jira', ['transition', key, to?.id ?? state]);
  return { ok: r.ok, out: `${r.out}${r.err}` };
}

const isMain = (() => {
  try { return !!process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return false; }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const take = (flag) => { const at = args.indexOf(flag); return at < 0 ? undefined : args.splice(at, 2)[1]; };
  const moveState = take('--move-to');
  if (moveState !== undefined) {
    if (args.length !== 1 || !moveState.trim()) { console.error('usage: adopted-move.mjs <KEY> --move-to <state>'); process.exit(2); }
    const r = moveTo({ key: args[0], state: moveState });
    process.stdout.write(r.out);
    process.exit(r.ok ? 0 : 1);
  }
  const pr = take('--pr');
  const state = take('--state') || E.stateDir();
  const [key] = args;
  if (!key || args.length > 1 || !/^[0-9]+$/.test(pr ?? '')) { console.error('usage: adopted-move.mjs <KEY> --pr <n> [--state <dir>]'); process.exit(2); }
  const cfg = (id) => { try { return E.configValue(id); } catch { return null; } };
  if (String(cfg('tracker') ?? '').trim().toLowerCase() !== 'jira' || E.ticketKind(key).kind !== 'tracker') process.exit(0);
  let ticket = null;
  try { const file = E.queueFile(); ticket = everyTicket(attachArchive(readQueueAt(file), file))[key] ?? null; }
  catch (e) { console.log(`adopted check skipped: the queue could not be read (${last(e.message)})`); process.exit(0); }
  let perm = null;
  try { perm = E.permission('jira-transition'); } catch { perm = null; }
  const { lines, asks } = adoptedWrapUp({ key, pr: Number(pr), ticket, perm, review: cfg('review-state'), done: cfg('done-state'), inProgress: cfg('in-progress-state') });
  for (const l of lines) console.log(l);
  for (const a of asks) {
    try { addAsk(E.repoStateOf(state), a, Date.now(), { on: key }); } catch (e) { console.log(`it could not be put on needs-you (${last(e.message)}): ${a}`); }
  }
}
