// The "follow steps" step of a pass, as a decision: which merged tickets get a follow-step checker
// (follow-steps.mjs) for the steps they left that only read CI, desk's logs or desk's state, whose
// finished checker is read, and whose has run too long. Pure: it reads only the snapshot it is given.
//
// A ticket's steps are owed a run once its code is out (needs-you.mjs outAt: merged, or promoted for a
// batch child), each step's own gate holds (needs-you.mjs followGateHeld: an `after: main` step once the
// default branch has its merge), the step is due (follow-steps.mjs followDelayMs after the code went
// out), any condition it waits on has held (follow-waits.mjs) and the pass has made its review's
// post-merge criteria into steps. A step a checker found pending is checked again while followRetrying.
// One run per ticket at a time: a checker for every step it owes that names no desk report, then, for
// those that name one, the report itself and a checker once it has ended. The run's record (follow_run,
// with `report` where it is a report) stays on the ticket until a pass reads how it ended.
//
// A step marked as needing a desk session is started by pass/follow-session.mjs, once the tickets have
// had their slots; its run is stopped and read here as a checker's is.
//
// The snapshot:
//   sessions  whether desk sessions may run here (follow-session.mjs sessionsOn)
//   tickets   the queue's tickets, by key
//   labels    the repo's §4 Person-step labels, lowercased
//   out       a Map of the keys whose code is out, to when it went out, in ms
//   held      a Set of `<key>:<gate>` for each gate (merge, main) that holds for the ticket's steps
//   alive     a Set of the keys whose follow_run process is still running
//   now       the time, in ms
import { followOnPending, postMergeOwed, sameStep } from '../harvest.mjs';
import { owedSteps, checkOf, followKind, followDue, followRetrying, followLimit, reportOf, settled, shortOfRuns, FOLLOW_REPORT_MS } from '../follow-steps.mjs';

const ready = (s, t) => followOnPending(t) && !postMergeOwed(t) && s.out.has(t.key);
export const owedOf = (s, t) => (ready(s, t) ? owedSteps(t, s.labels, { now: s.now, out: s.out.get(t.key), sessions: !!s.sessions }).filter((x) => s.held.has(`${t.key}:${x.after ?? 'merge'}`)) : []);

// -> actions, in ticket order:
//   { type: 'harvest', key, run }          read the ended checker's output, record it and clear follow_run
//   { type: 'stop', key, run }             stop a checker or session past followLimit; the next pass reads it
//   { type: 'start', key, steps }          start a checker for these steps
//   { type: 'report', key, steps, report } run the desk report these steps name
//   { type: 'report-ended', key, run }     start a checker for run.steps on what the report printed
//   { type: 'report-stop', key, run }      stop a report past FOLLOW_REPORT_MS and record its steps
//   { type: 'report-drop', key, run }      stop a report whose steps were settled meanwhile
export function decideFollowSteps(s) {
  const out = [];
  for (const t of Object.values(s.tickets)) {
    const run = t.follow_run;
    if (run?.report) {
      const steps = ready(s, t) ? run.steps.filter((x) => t.follow_on.some((y) => sameStep(x, y)) && !settled(checkOf(t, x))) : [];
      const type = !steps.length ? 'report-drop' : !s.alive.has(t.key) ? 'report-ended' : s.now - Date.parse(run.started) >= FOLLOW_REPORT_MS ? 'report-stop' : null;
      if (type) out.push({ type, key: t.key, run: { ...run, steps } });
      continue;
    }
    if (run) {
      if (!s.alive.has(t.key)) out.push({ type: 'harvest', key: t.key, run });
      else if (s.now - Date.parse(run.started) > followLimit(run)) out.push({ type: 'stop', key: t.key, run });
      continue;
    }
    const steps = owedOf(s, t).filter((x) => followKind(x, s.labels, { sessions: !!s.sessions }) !== 'session');
    const plain = steps.filter((x) => !reportOf(x));
    const report = steps.length && !plain.length ? reportOf(steps[0]) : null;
    if (plain.length) out.push({ type: 'start', key: t.key, steps: plain });
    else if (report) out.push({ type: 'report', key: t.key, steps: steps.filter((x) => reportOf(x) === report), report });
  }
  return out;
}

// Whether a ticket still waits on a checker: a run is going, a step is owed one, or a step one found
// pending is due again within FOLLOW_WAIT_MS of falling due. Each keeps the batch from idling, so a pass
// comes back to it. A step not due yet, or one short of the runs it asks for until its next check, does
// not: the supervisor wakes an idle batch once it is (followDueSince).
export const followAwaits = (s) => Object.values(s.tickets).some((t) => t.follow_run || owedOf(s, t).length
  || (ready(s, t) && t.follow_on.some((x) => followKind(x, s.labels, { sessions: !!s.sessions }) === 'runnable' && checkOf(t, x)?.result === 'pending' && !shortOfRuns(checkOf(t, x))
    && followDue(x, s.out.get(t.key), s.now) && followRetrying(t, x, s.out.get(t.key), s.now))));
