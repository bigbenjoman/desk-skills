// The "follow waits" step of a pass, as a decision: each merged ticket's follow steps that wait on a
// condition (follow-waits.mjs waitCond) have it checked, and the answer is recorded on the ticket's
// follow_waits, which needs-you and the "follow steps" step read. It runs before that step, so a
// condition that holds makes its step due in the same pass. One that has held is not checked again.
//
// The snapshot:
//   tickets   the queue's tickets, by key
//   out       a Map of the keys whose code is out, to when it went out, in ms
//   now       the time, in ms
//   dry       whether this is a dry run, which records nothing
// The actions, each a yield:
//   check {key, cond}   -> checkWait's {holds, note, never} or {error}
//   set {key, fields}   records follow_waits
//   out {line}          a line of the report
import { UNREADABLE, checkCond, describeCond } from '../clears-when.mjs';
import { checkOf, settled } from '../follow-steps.mjs';
import { WAIT_STALE_MS, waitCond, waitRecord } from '../follow-waits.mjs';
import { followOnPending, postMergeOwed } from '../harvest.mjs';

// A condition still waited on has the time it was read written again only this often, so a pass that
// finds nothing changed writes nothing.
const REFRESH_MS = 60 * 60 * 1000;
const ON_PR = new Set(['pr-merged', 'pr-ready', 'pr-reviewed', 'checks-pass']);

// Whether `cond` holds, read as a park's is (clears-when.mjs checkCond), and never where it waits on a PR
// that closed without merging.
export function checkWait(cond, read) {
  const r = checkCond(cond, read);
  if (r.error || r.holds || r.never || !ON_PR.has(cond.kind)) return r;
  try {
    if (read.pr(cond.pr, cond.repo).state === 'CLOSED') return { holds: false, never: `PR ${cond.repo ?? ''}#${cond.pr} closed without merging, and this step waited on ${describeCond(cond)}` };
  } catch (e) { return { error: String(e?.message ?? e).trim().split('\n').pop() }; }
  return r;
}

const answerOf = (r) => (r?.holds ? { result: 'met' } : r?.never ? { result: 'never', note: r.never }
  : r?.error || !r ? { result: 'unread', note: r?.error ?? 'the check did not run' } : { result: 'waiting' });
const SAID = { met: 'holds, so the step is due', never: 'can no longer hold, so the step is listed in needs-you', unread: 'could not be read, so the step is listed in needs-you', waiting: 'does not hold yet, so the step waits' };

export function* decideFollowWaits(s) {
  const at = new Date(s.now).toISOString();
  for (const t of Object.values(s.tickets)) {
    if (!followOnPending(t) || postMergeOwed(t) || !s.out.has(t.key)) continue;
    const rows = [], lines = [];
    let write = false;
    for (const step of t.follow_on) {
      const cond = waitCond(t, step);
      if (!cond || cond.kind === UNREADABLE) continue;
      const was = waitRecord(t, step, cond);
      if (was?.result === 'met' || settled(checkOf(t, step))) { if (was) rows.push(was); continue; }
      const now = answerOf(yield { type: 'check', key: t.key, cond });
      const age = was ? s.now - Date.parse(was.at) : Infinity;
      // A failed read says nothing new: what an earlier pass read stands until it is stale.
      if (now.result === 'unread' && was?.result === 'waiting' && age < WAIT_STALE_MS) { rows.push(was); continue; }
      const same = was?.result === now.result && (was.note ?? null) === (now.note ?? null);
      if (same && !(now.result === 'waiting' && age >= REFRESH_MS)) { rows.push(was); continue; }
      write = true;
      rows.push({ step: step.step, ...(step.after ? { after: step.after } : {}), pr: t.result?.pr ?? null, cond, ...now, at });
      if (was?.result !== now.result) lines.push(`${t.key} follow steps: ${describeCond(cond)} ${SAID[now.result]}${now.note ? ` (${now.note})` : ''}`);
    }
    if (!write) continue;
    for (const line of lines) yield { type: 'out', line: s.dry ? `${line} (dry run: not recorded)` : line };
    if (!s.dry) yield { type: 'set', key: t.key, fields: [`follow_waits=${JSON.stringify(rows)}`] };
  }
}
