// A red-base repair another PR made needless, settled before any worker runs it again. While a repair
// waits (in draft for its checks, queued, parked, or owed a fix try), someone else can fix the base: the
// base goes green, or the repair's own changes land through their PR. A worker spawned on it then finds
// nothing to do and parks for a person to close it. So before the spawn step, each such repair whose
// base has gone green since it began, or whose changes are all on the base already, has its PR closed
// unmerged, naming the PR that fixed the base, is recorded done by that PR (as a park on another's
// merged PR is, parks.mjs doneByOther), and has its worktree removed. No worker is spawned and nothing
// parks. A repair for which no fixing PR can be named is recorded done with its own PR, closed, so the
// next red spell admits a repair afresh. A base gone green only because its red run passed on a rerun was
// not fixed: that repair is kept and goes on as an ordinary fix PR for the flaky check (repair-flaky.mjs).
//
// The snapshot:
//   tickets    the queue's tickets, by key
//   isRepair   (key) -> whether the key is a red-base repair of this batch's base
//   base       the base's name, for the lines
//   dry        a dry run: say what would be done, change nothing
//   repairKey  the live red record's repair_key, or null when the base is not red now
//
// Actions:
//   push-fix {key}              -> null (nothing of its own to push) | { pr } | { why } (not pushed)
//   own-fix {key}               -> whether its worktree holds a commit of its own to push
//   superseded {key}            -> null (still needed, or not to be told yet) | { error } | { why: 'untested',
//                                  words } (the base is red only on passes that tested nothing: kept open) | { why: 'flaky', flaky } (kept open: the
//                                  row's `flaky`, repair-flaky.mjs) | { why: 'green' | 'on-base', by: { pr, at } | null,
//                                  sha?, mark? } (mark: the green read it closes on, kept as closed_green)
//   flaky-ticket {key, flaky}   says it in the repair's ticket file
//   flaky-pr {key, pr, flaky}   says it in the PR's body -> { ok, denied?, out? }
//   pr-close {key, pr, comment} -> { ok, out }
//   pr-state {pr}               -> { state: OPEN | CLOSED | MERGED, mergedAt } as gh reads it now, or null unread
//                                  (read only where the close was refused)
//   merged {key, pr, at}        -> whether the merge went in (queue.mjs merged)
//   write {key, fields}         -> whether the write went in
//   drop-worktree {key}         -> what was said of the worktree, or null
//   report (say)
import { say, waitOn } from './shared.mjs';
import { doneByFields } from './parks.mjs';
import { flakyWords, openRepairPr } from './repair-flaky.mjs';
import { WAIT_CLEAR, waitsOnPr } from './repair-yield.mjs';
import { untestedChecks, untestedWords } from '../base-red.mjs';
import { shippedSet } from '../batch-state.mjs';

// What the driver's own reads of the base say of a repair begun at `began` (ms): { untested: words } where
// the base is red only on passes that tested nothing, so the failure was never exercised and it is kept
// open; else { green, at, mark }. `red` is the red record (readBaseRed), `greenRec` the last green read
// (readGreenRec), whose mark is the tip SHA it read (its time in a record from before that was kept).
// Green: the base is not red, read green since the repair began, and not on the read the repair was
// closed on before (closedGreen), so a requeue is not closed again on it.
export function greenRead({ red, greenRec, base, began, closedGreen = null }) {
  if (red?.branch === base && untestedChecks(red).length) return { untested: untestedWords(red) };
  const at = Date.parse(greenRec?.at ?? '');
  const mark = greenRec ? (greenRec.sha ?? greenRec.at) : null;
  return { green: (!red || red.branch !== base) && Number.isFinite(at) && at > began && mark !== closedGreen, at, mark };
}

// A repair a worker could still be spawned on: not running, not merged, not already done by another
// PR, and not done unless its PR is still open (a fix try, a conflict or a merge waits on it).
export const repairCandidate = (t, isRepair) => isRepair(t.key) && t.state !== 'running' && !t.merged_at && !t.done_by
  && (t.state !== 'done' || openRepairPr(t) != null);

const short = (sha) => String(sha ?? '').slice(0, 12);

// A repair whose worker exited, failed or recorded done, with no PR, while the base is still red: what it
// committed and left unpushed is the fix, pushed and opened as its PR (push-fix) rather than asked about.
// Only the live red spell's own repair (repairKey, or its second, secondKey): one from an earlier spell
// fixed another failure. Not one this step closed itself (closed_superseded, cleared by a requeue),
// whose commits it judged needless. A handoff's next session pushes its own. One kept for a flaky check is
// pushed whether the base is red or green.
export const unpushedRepair = (t, s) => (!!t.flaky || (s.repairKey != null && (t.key === s.repairKey || (s.secondKey != null && t.key === s.secondKey))))
  && leftWithoutPr(t, s);
const leftWithoutPr = (t, s) => s.isRepair(t.key) && !t.closed_superseded && !t.merged_at && !t.done_by && !t.handoff
  && (t.state === 'failed' || t.state === 'done') && t.result?.pr == null && t.draft_pr == null;
// One recorded done that way whose base went green before a pass pushed its fix: read only for whether its
// check is flaky, which gets the fix pushed. Anything else leaves it as it is.
const maybeFlaky = (t, s) => t.state === 'done' && !!t.worktree && !unpushedRepair(t, s) && leftWithoutPr(t, s);

// A repair kept for a flaky check: recorded on its row and in its ticket file once, and in its PR's body
// once for each PR it has. An earlier close as superseded no longer says anything of it.
// -> whether this pass recorded it
function* keepFlaky(t, flaky, s) {
  if (!t.flaky) {
    const kept = `${s.base} went green on a rerun, not on a fix (${flakyWords(flaky)})`;
    if (s.dry) { yield say(t.key, 'recovered', `${t.key} (dry run): ${kept}: would keep it open to fix the check`); return false; }
    if (!(yield { type: 'write', key: t.key, fields: [`flaky=${JSON.stringify(flaky)}`, ...(t.closed_superseded ? ['closed_superseded=null'] : [])] })) return false;
    yield { type: 'flaky-ticket', key: t.key, flaky };
    yield say(t.key, 'recovered', `${t.key}: ${kept}: kept open to fix the check`);
  }
  const pr = openRepairPr(t);
  if (s.dry || pr == null || String(flaky.pr) === String(pr)) return !t.flaky;
  const n = yield { type: 'flaky-pr', key: t.key, pr: String(pr), flaky };
  if (n?.ok) yield { type: 'write', key: t.key, fields: [`flaky=${JSON.stringify({ ...flaky, pr: Number(pr) })}`] };
  else yield waitOn(t.key, n?.denied ? 'grant' : 'rerun', `${t.key}: PR #${pr}'s body does not say its check is flaky yet (${String(n?.out ?? '').split('\n').pop()})`);
  return !t.flaky;
}

// Repair `t`'s unpushed fix pushed and opened as its PR, and said. -> 'pushed' | 'waits' (not pushed) | null
// (nothing of its own to push)
function* pushLeft(t, s) {
  const p = yield { type: 'push-fix', key: t.key };
  const unfixed = t.flaky ? `a check on ${s.base} is still flaky` : `${s.base} is still red`;
  if (p?.pr) { yield say(t.key, 'done', `${t.key}: its worker left an unpushed fix while ${unfixed}: pushed ${t.branch} and opened draft PR #${p.pr}`); return 'pushed'; }
  if (p?.why) { yield waitOn(t.key, p.cause ?? 'step', `${t.key}: its worker left a fix while ${unfixed}, but the pass did not push it: ${p.why}`); return 'waits'; }
  return null;
}

// A repair left with a fix of its own and no PR owes that push until this step settles it, whatever else it
// found: the base may be red to one read and green to another (repairKey is the pass's own, `superseded`
// takes the driver's record), a read can fail, a push can wait. Its row keeps that as push_owed, which
// wakes a resting batch for another pass (supervisor.mjs), which reads the base afresh for it (pass.mjs
// BASE_RED_KEPT): a done row alone does neither. So only a settled repair, or one with nothing left to
// push, has it cleared.
export function* decideSupersededRepairs(s) {
  for (const t of Object.values(s.tickets)) {
    const settled = yield* settleRepair(t, s);
    if (s.dry) continue;
    const owed = !settled && leftWithoutPr(t, s) && !!(yield { type: 'own-fix', key: t.key });
    if (!!t.push_owed !== owed) yield { type: 'write', key: t.key, fields: [`push_owed=${owed ? 'yes' : 'null'}`] };
  }
}
// One repair. -> true only where it is settled: its fix pushed, it closed, or the base read fixed with no
// flake, so its fix is not wanted. Every other way out leaves what it owes standing.
function* settleRepair(t, s) {
  const left = !s.dry && unpushedRepair(t, s);
  // Nothing of its own to push goes on to the check below.
  if (left && !t.flaky) { const p = yield* pushLeft(t, s); if (p) return p === 'pushed'; }
  const candidate = repairCandidate(t, s.isRepair);
  const kept = !!t.flaky && unpushedRepair(t, s);
  if (!candidate && !kept && !maybeFlaky(t, s)) return false;
  const r = yield { type: 'superseded', key: t.key };
  const needless = ['green', 'on-base'].includes(r?.why);
  // One kept for a flaky check is read first, so a fix a later PR made needless is closed, never pushed.
  if (left && kept && !needless) { const p = yield* pushLeft(t, s); if (p) return p === 'pushed'; }
  if (!r) return false;
  if (!candidate && !kept && needless) return true;
  if (r.error) { yield waitOn(t.key, 'rerun',`${t.key}: could not tell whether the red base it repairs is fixed elsewhere (${r.error}): left as it is`); return false; }
  if (r.why === 'untested') { if (candidate || kept) yield waitOn(t.key, 'rerun',`${t.key}: kept open: ${r.words}`); return false; }
  if (r.why === 'flaky') {
    const now = { ...t, flaky: r.flaky, closed_superseded: null };
    return (yield* keepFlaky(t, r.flaky, s)) && unpushedRepair(now, s) && (yield* pushLeft(now, s)) === 'pushed';
  }
  const how = r.why === 'green' ? `${s.base} has gone green since it began${r.sha ? `, at ${short(r.sha)}` : ''}` : `its changes are all on ${s.base} already`;
  const by = r.by?.pr != null ? r.by : null;
  const fixed = by ? `PR #${by.pr} fixed ${s.base}` : `${s.base} was fixed by a change no PR could be named for`;
  const pr = openRepairPr(t);
  if (s.dry) { yield say(t.key, 'done', `${t.key} (dry run): ${how} (${fixed}): would close${pr != null ? ` its PR #${pr} unmerged` : ''}, record it done and spawn nothing`); return null; }
  if (pr != null) {
    const c = yield { type: 'pr-close', key: t.key, pr: String(pr),
      comment: `desk is closing this red-base repair unmerged: ${how}, and ${fixed}, so it has nothing left to do.${by ? ` Its fix landed in #${by.pr}.` : ''}\n(${t.key}/desk-autopilot repair-superseded)` };
    // A close refused because the PR has merged or closed since its status was read (a person merged
    // the repair) is read again: merged, it is the repair's own merge, recorded done with it, and
    // nothing closes or merges it again; closed, the close is done. Open or unread, it waits as before.
    const st = c?.ok ? null : yield { type: 'pr-state', pr: String(pr) };
    if (st?.state === 'MERGED') {
      const at = st.mergedAt ?? null;
      // Recorded as any ticket shipped outside its worker is (batch-state.mjs shippedSet), its fix try cleared.
      const fields = [...shippedSet(t, `its PR #${pr} was merged outside desk${at ? ` at ${at}` : ''}, which repaired ${s.base}`, pr, at).slice(2), 'fix=null'];
      if (!(yield { type: 'write', key: t.key, fields })) return null;
      if (!(yield { type: 'merged', key: t.key, pr: String(pr), at })) return null;
      const wt = yield { type: 'drop-worktree', key: t.key };
      yield say(t.key, 'done', `${t.key}: its PR #${pr} was merged outside desk${at ? ` at ${at}` : ''}: recorded done with that merge, nothing closed or merged again${wt ? `; ${wt}` : ''}`);
      return null;
    }
    if (!c?.ok && st?.state !== 'CLOSED') { yield waitOn(t.key, 'rerun', `${t.key}: ${how}, but its PR #${pr} could not be closed (${String(c?.out ?? '').split('\n').pop()}): left as it is; the next pass tries again`); return null; }
  }
  const closedOwn = pr != null ? `; its PR #${pr} closed unmerged` : '';
  // A pending fix try is cleared too, so no worker is spawned on it.
  const fields = [...(by ? doneByFields(t, by.pr, { why: `it fixed the red ${s.base} this repair was for`, at: by.at }, `(it fixed the red ${s.base} this repair was for): ${how}${closedOwn}`)
    : ['state=done', 'park=null', 'handoff=null', 'handoff_stage=null', 'resume=null', `result.summary=closed unmerged: ${how}${closedOwn}`]), 'fix=null', 'closed_superseded=yes', ...(t.flaky ? ['flaky=null'] : []), ...(waitsOnPr(t) ? WAIT_CLEAR : []),
    // When, and the base tip it was closed on, which holds its fix where its changes were on the base: a
    // red check failing on that tip or later shows the red outlived the fix (base-repair-stalled.mjs).
    `closed_at=${new Date(s.now ?? Date.now()).toISOString()}`,
    ...(r.tip ? [`closed_tip=${r.tip}`] : []),
    // The green read it was closed on, so a requeue is not closed again on that same read.
    ...(r.mark ? [`closed_green=${r.mark}`] : [])];
  if (!(yield { type: 'write', key: t.key, fields })) return null;
  const wt = yield { type: 'drop-worktree', key: t.key };
  yield say(t.key, 'done', `${t.key}: ${how} (${fixed}): ${pr != null ? `PR #${pr} closed unmerged, ` : ''}recorded ${by ? `done by #${by.pr}` : 'done'}, no worker spawned${wt ? `; ${wt}` : ''}`);
  return true;
}
