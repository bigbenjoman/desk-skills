// The "follow sessions" step of a pass: which merged ticket's follow step, marked by its worker as needing a
// desk session, gets one now (follow-session.mjs). It comes after the spawn loop and the reviews, so a
// buildable ticket, an audit and a shadow review have had their slots first, and at most one runs at a time
// in a repo. How a session is stopped, read and recorded is the follow steps step's (pass/follow-steps.mjs).
import { owedOf } from './follow-steps.mjs';
import { clearScratch, sweepScratch } from '../follow-scratch.mjs';
import { sessionRunning, startSession } from '../follow-session.mjs';
import { followKind } from '../follow-steps.mjs';

// The steps a session is owed, the one whose code went out first at the head: [{ key, step }]. None of a
// ticket whose checker or session is still to be read.
const sessionsOwed = (s) => Object.values(s.tickets).filter((t) => !t.follow_run)
  .flatMap((t) => owedOf(s, t).filter((x) => followKind(x, s.labels, { sessions: s.sessions }) === 'session').map((step) => ({ key: t.key, step })))
  .sort((a, b) => s.out.get(a.key) - s.out.get(b.key));

// Whether a session is owed and none runs in the repo, so the pass's slot count asks for its one slot, as it
// does for a due blind audit: slots are counted only as far as something wants them. `snapshot()` is
// pass/follow-steps.mjs's, taken only where some ticket has a marked step.
export const sessionWanted = (tickets, snapshot, repoState) => Object.values(tickets).some((t) => t.merged_at && !t.follow_on_done && t.follow_on?.some?.((x) => x.session))
  && sessionsOwed(snapshot()).length > 0 && !sessionRunning(repoState);

// The snapshot is pass/follow-steps.mjs's, with
//   busy   () -> the key of the ticket whose session is running in the repo, or null
//   room   () -> why no worker slot is free for one, or null
// each asked only where a step is owed one.
// -> actions: { type: 'start', key, step } for one step, { type: 'wait', key, why }, or none.
export function decideFollowSessions(s) {
  const [next] = sessionsOwed(s);
  if (!next) return [];
  const busy = s.busy();
  const why = busy ? `one is running for ${busy}` : s.room();
  return [why ? { type: 'wait', key: next.key, why } : { type: 'start', ...next }];
}

// Clears the scratch folder of ticket `key`'s ended session `run`, before its result is recorded. -> the
// report's lines on what the session left running, or on a folder that would not go; none for a checker's run
export function clearSession(state, key, run) {
  if (!run.session) return [];
  const { stopped, left, kept } = clearScratch(state, run.id);
  const over = stopped + left.length;
  return [
    ...(over ? [`${key} follow steps: its desk session left ${over} process(es) running, ${stopped} stopped${left.length ? `, still there: ${left.join(', ')}` : ''}`] : []),
    ...(kept ? [`${key} follow steps: its desk session's scratch folder could not be removed (${kept})`] : []),
  ];
}

// Runs the step, clearing first any scratch folder in `call.state` no ticket's run names. `call` is
// startSession's arguments but the ticket and step, and `keep(key, run)` keeps a run on its ticket.
// -> whether one started, which takes one of the pass's slots.
export function followSessions(snapshot, { dry, call, keep, out, start = (key, step) => startSession({ ...call, t: snapshot.tickets[key], step }) }) {
  let started = false;
  if (!dry) sweepScratch(call.state, Object.values(snapshot.tickets).map((t) => t.follow_run?.id));
  const busy = () => sessionRunning(call.repoState)?.key ?? null;
  for (const a of decideFollowSessions({ busy, ...snapshot })) {
    if (a.type === 'wait') { out.push(`${a.key} follow steps: no desk session started yet, ${a.why}; a later pass tries again`); continue; }
    if (dry) { out.push(`${a.key} follow steps (dry run): would start a desk session on a step it left for after its merge`); continue; }
    let run;
    try { run = start(a.key, a.step); } catch (e) { run = { wait: String(e?.message ?? e).split('\n')[0] }; }
    if (run.wait) { out.push(`${a.key} follow steps: no desk session started yet, ${run.wait}; a later pass tries again`); continue; }
    keep(a.key, run);
    started = true;
    out.push(`${a.key} follow steps: a desk session started (pid ${run.pid}${run.login ? `, login ${run.login}` : ''}) on a step it left for after its merge; its output is ${run.out}`);
  }
  return started;
}
