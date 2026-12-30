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
import { PRODUCTION_KIND, RELEASE_KIND,WAIT_STALE_MS, describeWait, waitCond, waitRecord } from '../follow-waits.mjs';
import { followOnPending, postMergeOwed } from '../harvest.mjs';
import { repoOfPr } from './pr-status.mjs';

// A condition still waited on has the time it was read written again only this often, so a pass that
// finds nothing changed writes nothing.
const REFRESH_MS = 60 * 60 * 1000;
const ON_PR = new Set(['pr-merged', 'pr-ready', 'pr-reviewed', 'checks-pass']);

// Whether `cond` holds, read as a park's is (clears-when.mjs checkCond), and never where it waits on a PR
// that closed without merging. A ticket Done in Jira holds only once its code is on the default branch, no PR of it open:
// read.landed(key) → intake.mjs blockerTruth's {landed, open}, landed null where it could not be read.
// read.released(sha) → mergeReleased's answer for the ticket's merge, and read.produced() whether production
// runs the merge of the ticket that fixes it (follow-fixes-run.mjs fixInProduction).
export function checkWait(cond, read) {
  if (cond.kind === RELEASE_KIND || cond.kind === PRODUCTION_KIND) {
    const own = cond.also ? checkWait(cond.also, read) : null;
    return own && !own.holds ? own : cond.kind === PRODUCTION_KIND ? read.produced() : read.released(cond.sha);
  }
  const r = checkCond(cond, read);
  if (r.holds && cond.kind === 'ticket-done') {
    const { landed, open } = read.landed(cond.ticket);
    if (landed == null) return { error: `whether ${cond.ticket}'s code is on the default branch could not be read` };
    // One PR of it can have landed with another still open.
    if (open.length) return { holds: false, note: `Done in Jira, with its PR #${open[0]} still open` };
    return landed ? r : { holds: false, note: 'Done in Jira, its code not on the default branch yet' };
  }
  if (r.error || r.holds || r.never || !ON_PR.has(cond.kind)) return r;
  try {
    if (read.pr(cond.pr, cond.repo).state === 'CLOSED') return { holds: false, never: `PR ${cond.repo ?? ''}#${cond.pr} closed without merging, and this step waited on ${describeCond(cond)}` };
  } catch (e) { return { error: String(e?.message ?? e).trim().split('\n').pop() }; }
  return r;
}

// Whether the installed release holds a ticket's merge, for read.released: `sha` its PR's merge commit and
// `landed` the promotion's that took it on, either missing, and `url` its PR's. `holds` is installed.mjs
// releaseHolds, asked about the batch's own `repo`. A PR its url puts in another repo is read by no pass, so
// with no commit recorded that is an error, which lists the step, and not a wait nothing ends.
export function mergeReleased({ sha, landed, url }, repo, holds) {
  if (!sha && !landed && url && repoOfPr(url) !== repoOfPr(`https://github.com/${repo}/pull/`)) return { error: `its PR ${url} is not in ${repo}, so no pass reads its merge commit` };
  return holds([sha, landed], repo);
}

const answerOf = (r) => (r?.holds ? { result: 'met' } : r?.never ? { result: 'never', note: r.never }
  : r?.error || !r ? { result: 'unread', note: r?.error ?? 'the check did not run' } : { result: 'waiting', ...(r.note ? { note: r.note } : {}) });
const SAID = { met: 'holds, so the step is due', never: 'can no longer hold, so the step is listed in needs-you', unread: 'could not be read, so the step is listed in needs-you', waiting: 'does not hold yet, so the step waits' };

// The condition step `s` of ticket `t` still has to be checked for, or null: none, one no form reads, one
// that has held, or one of a step a checker has settled.
const toCheck = (t, s) => {
  const cond = waitCond(t, s);
  return !cond || cond.kind === UNREADABLE || waitRecord(t, s, cond)?.result === 'met' || settled(checkOf(t, s)) ? null : cond;
};
// Whether an idle batch should run a pass, on the recheck timer, to check a merged ticket's condition
// again: only a pass does. One that can no longer hold is the person's, so it asks for none. So should a
// live read that waits on production and has not been made yet: only a pass sees that gate open.
export const waitsOnPass = (t) => (t.follow_on ?? []).some((s) => {
  if (s.live_read && s.after === 'production' && !checkOf(t, s)) return true;
  const cond = toCheck(t, s);
  return !!cond && waitRecord(t, s, cond)?.result !== 'never';
});

export function* decideFollowWaits(s) {
  const at = new Date(s.now).toISOString();
  for (const t of Object.values(s.tickets)) {
    if (!followOnPending(t) || postMergeOwed(t) || !s.out.has(t.key)) continue;
    const rows = [], lines = [];
    let write = false;
    for (const step of t.follow_on) {
      const cond = toCheck(t, step), was = waitRecord(t, step);
      if (!cond) { if (was) rows.push(was); continue; }
      const now = answerOf(yield { type: 'check', key: t.key, cond });
      const age = was ? s.now - Date.parse(was.at) : Infinity;
      // A failed read says nothing new: what an earlier pass read stands until it is stale.
      if (now.result === 'unread' && was?.result === 'waiting' && age < WAIT_STALE_MS) { rows.push(was); continue; }
      const waiting = now.result === 'waiting';
      if (was?.result === now.result && (waiting ? age < REFRESH_MS : was.note === now.note)) { rows.push(was); continue; }
      write = true;
      rows.push({ step: step.step, ...(step.after ? { after: step.after } : {}), pr: t.result?.pr ?? null, cond, ...now, at });
      if (was?.result !== now.result) lines.push(`${t.key} follow steps: ${describeWait(cond)} ${SAID[now.result]}${now.note ? ` (${now.note})` : ''}`);
    }
    if (!write) continue;
    for (const line of lines) yield { type: 'out', line: s.dry ? `${line} (dry run: not recorded)` : line };
    if (!s.dry) yield { type: 'set', key: t.key, fields: [`follow_waits=${JSON.stringify(rows)}`] };
  }
}
