// The "follow sessions" step of a pass: which merged ticket's follow step, marked by its worker as needing a
// desk session, gets one now (follow-session.mjs). It comes after the spawn loop and the reviews, so a
// buildable ticket, an audit and a shadow review have had their slots first, and at most one runs at a time
// in a repo. How a session is stopped, read and recorded is the follow steps step's (pass/follow-steps.mjs).
import { owedOf } from './follow-steps.mjs';
import { followKind } from '../follow-steps.mjs';

// The steps a session is owed, the one whose code went out first at the head: [{ key, step }]. None of a
// ticket whose checker or session is still to be read.
const sessionsOwed = (s) => Object.values(s.tickets).filter((t) => !t.follow_run)
  .flatMap((t) => owedOf(s, t).filter((x) => followKind(x, s.labels, { sessions: s.sessions }) === 'session').map((step) => ({ key: t.key, step })))
  .sort((a, b) => s.out.get(a.key) - s.out.get(b.key));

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

// Runs the step: `start(key, step)` starts a session (startSession) and `keep(key, run)` keeps its run on the
// ticket. -> whether one started, which takes one of the pass's slots.
export function followSessions(snapshot, { dry, start, keep, out }) {
  let started = false;
  for (const a of decideFollowSessions(snapshot)) {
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
