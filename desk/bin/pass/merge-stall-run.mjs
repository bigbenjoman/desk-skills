// What the merge stall step does with each stall pass/merge-stall.mjs finds: the wake, the live read of a
// PR the wakes did not move, the worker it is sent, and the record needs-you lists it from. Takes the pass
// context (pass/ctx.mjs) first, as pass/fix-tries-run.mjs does.
import {
  prBaseLag,
  prRecheck,
} from '../base-sync.mjs';
import {
  addFindings,
  findingEntry,
} from '../findings-log.mjs';
import { adoptedCall } from '../fix-tries.mjs';
import {
  evaluateGate,
  externalPassed,
} from '../gate.mjs';
import { sameHead } from '../merge-log.mjs';
import { localReviewSet } from '../review-threads.mjs';
import {
  applyFix,
  fixReads,
  readFeedback,
} from './fix-tries-run.mjs';
import {
  MERGEABLE,
  seenKey,
  settleStall,
  stallFinding,
  stallHead,
  stallLine,
  stallSent,
} from './merge-stall.mjs';
import { statusOfView } from './pr-status.mjs';
import { mergeExtra } from './shared.mjs';

const VIEW = 'state,isDraft,headRefOid,baseRefName,mergeStateStatus,statusCheckRollup';
// GitHub's merge states a stalled PR can hold: those mergeStalls reads as ready, BEHIND, whose base is
// checked, and UNKNOWN, which GitHub gives while it works the state out.
const STILL_READY = new Set([...MERGEABLE, 'BEHIND', 'UNKNOWN']);

// Stalled PR `x` of ticket `t`, read from GitHub and origin, never the mirror or a kept copy: { error } where
// a read failed, { changed } where it is no longer the ready PR the stall is about, else what
// merge-stall.mjs failedClaims reads.
export function readStalled(ctx, t, x) {
  const r = ctx.shOut('gh', ['pr', 'view', String(x.pr), '--repo', ctx.GH_REPO, '--json', VIEW], { fresh: true });
  let v = null;
  if (r.ok) { try { v = statusOfView(JSON.parse(r.out), x.pr); } catch { /* unread below */ } }
  if (!v?.head) return { error: r.ok ? 'GitHub gave no PR' : ctx.lastLine(r.out) };
  if (v.state !== 'OPEN') return { changed: `it is ${String(v.state).toLowerCase()}` };
  if (v.isDraft) return { changed: 'it is a draft' };
  // A front the driver's list gave no head for is read at the one GitHub gives.
  if (x.head && !sameHead(v.head, x.head)) return { changed: `its head is ${v.head.slice(0, 9)}` };
  if (!STILL_READY.has(v.mergeState)) return { changed: `GitHub reads its merge state as ${v.mergeState}` };
  const checks = v.checks;
  const lists = ctx.gateLists();
  const gate = evaluateGate(checks, lists);
  if (gate.state !== 'pass') return { changed: `its checks read ${gate.state} (${gate.reasons[0]})` };
  // The gate passes a required check its workflow skipped, as branch protection does. On a PR that has
  // stalled, a check that never ran is the first thing to doubt.
  const needed = new Set([...(lists.required ?? []), ...mergeExtra()]);
  const skipped = [...new Set(checks.filter((c) => needed.has(c.name) && c.conclusion === 'skipped').map((c) => c.name))];
  const { base, head } = v;
  const at = { repo: ctx.main, base, pr: x.pr, head };
  const lag = prBaseLag(at);
  if (lag.result === 'error') return { error: lag.why };
  // Only the files both sides change (`behind`), whatever §4 Re-check on a newer base says, `none` included:
  // that row is what the driver re-checks before a merge, and this PR's merge has stalled.
  const recheck = lag.result === 'behind' ?prRecheck({ ...at, scope: 'any', behind: true }) : null;
  if (recheck?.result === 'error') return { error: recheck.why };
  // The driver reads the review of a PR by its ticket, so one with no ticket has none to read here.
  const review = t ? reviewAt(ctx, t, { pr: x.pr, head }, checks) : {};
  if (review.error) return { error: review.error };
  return { base, head, mergeState: v.mergeState, lag, recheck, skipped, review: review.missing ?? null, reviewed: !!review.stands, note: review.note ?? null };
}

// Whether a review stands at the head, where §4 Local review command has a merge wait on one: { stands },
// { missing: why none does }, { note } for one that is there and not clean, whose fix is the fix tries
// step's, {} where nothing waits on a review, or { error } unread, kept as the PR's failed read (pr-unread.mjs).
function reviewAt(ctx, t, x, checks) {
  if (!localReviewSet(ctx.E.configValue('local-review'))) return {};
  if (externalPassed(checks, ctx.stateRow.checks)) return { stands: true };
  return ctx.UNREADS.next({ key: t.key, pr: x.pr, type: 'merge-stall' }, (unread) => {
    let error = null;
    const lost = (why) => { error = `its reviews could not be read: ${ctx.lastLine(why)}`; unread(why); };
    const fb = readFeedback(ctx, x.pr, false, t, true, lost);
    if (!fb) return { error };
    const { carry, scope } = ctx.baseMoves(t, x.head);
    const v = fixReads(ctx, t, { pr: x.pr, head: x.head, checks }, false, null).verdict(fb.payload, carry, scope);
    if (!v) { lost('GitHub gave no reviews for it'); return { error }; }
    if (v.clean) return { stands: true };
    return v.settle || v.person ? { note: v.why } : { missing: v.why };
  });
}

// Each stall of `stalls` settled (merge-stall.mjs settleStall), the record of each kept in `seen`, and each
// ticket's `merge_stall` set or cleared to match. `wake()` wakes the merge driver; `read` is readStalled,
// replaced by fixture tests. -> the report's lines.
export function runStalls(ctx, { stalls, seen, wake, now = Date.now(), read = readStalled }) {
  const lines = [], listed = new Map();
  for (const x of stalls) {
    const mins = Math.floor((now - x.since) / 60000);
    const head = stallHead(x, mins);
    // A front no ticket has is settled with none, and kept on the ticket waiting behind it.
    const t = ctx.queue().tickets[x.key] ?? null;
    const holder = t ?? ctx.queue().tickets[x.behind];
    if (!holder) continue;
    // A read that throws is a failed read, so a stall whose read never works still reaches Needs you.
    const live = () => { try { return read(ctx, t, x); } catch (e) { return { error: String(e?.message ?? e).split('\n')[0] }; } };
    const r = settleStall(x, t, { now, read: live });
    let rec = r.rec;
    if (r.act === 'fix') {
      const from = ctx.out.length;
      // An adopted PR with no ticket takes no worker, so it is listed instead.
      const call = adoptedCall(x.pr, r.call, ctx.E.adoptedTicketless(t));
      const queued = call.call === 'requeue' && applyFix(ctx, t, x.pr, call.fix.head, call) === 'requeued';
      // The report's own lines are already laid out by this step, so what applyFix said goes with these.
      lines.push(...ctx.out.splice(from));
      rec = call.call === 'requeue' ? stallSent(r, queued, now) : { ...r.rec, outcome: { kind: 'needs-you', why: call.why, at: new Date(now).toISOString() } };
      if (queued) lines.push(`${head}: read live after ${rec.wakes} wakes, ${r.why}: a worker is queued for it`);
      else if (!rec.outcome) lines.push(`${head}: read live after ${rec.wakes} wakes, ${r.why}, but no worker could be queued for it; the next pass tries again`);
    } else if (r.act === 'wake') lines.push(wakeLine(ctx, x, mins, wake));
    else if (r.act === 'queued') lines.push(`${head}: not woken again, as a worker has it (${r.why})`);
    else if (r.act === 'unread') lines.push(`${head}: ${r.why}; the next pass reads it again`);
    // An outcome `rec` no longer holds is not kept from the last pass.
    const { head: at = null, since = x.since, left } = seen[seenKey(x)] ?? {};
    seen[seenKey(x)] = { head: at, since, ...(left ? { left } : {}), ...rec };
    if (rec.outcome?.kind === 'needs-you') {
      if (!listed.has(holder.key)) listed.set(holder.key, { pr: x.pr, head: x.head, ...(left ? { left } : {}), why: rec.outcome.why, said: x.said, since: x.since, at: rec.outcome.at, ...(x.blocking ? { blocking: x.blocking } : {}), ...(t ? {} : { ticketless: true }) });
      lines.push(`${head}: listed on needs-you, as ${rec.outcome.why}; the driver last logged of it: ${x.said ?? 'nothing'}`);
    }
  }
  for (const t of Object.values(ctx.queue().tickets)) {
    const want = listed.get(t.key) ?? null;
    if (JSON.stringify(t.merge_stall ?? null) !== JSON.stringify(want)) ctx.q('set', t.key, `merge_stall=${JSON.stringify(want)}`);
  }
  return lines;
}

function wakeLine(ctx, x, mins, wake) {
  let logged;
  try {
    const fresh = addFindings([findingEntry({ finding: stallFinding(x, mins), source: 'pass', ticket: x.key, id: `merge-stall-${x.pr}-${x.head.slice(0, 12)}` })], ctx.state);
    logged = fresh.length ? 'logged as a serious desk finding' : 'logged as a desk finding already';
  } catch (e) { logged = `not logged as a desk finding: ${String(e?.message ?? e).split('\n')[0]}`; }
  wake();
  return stallLine(x, mins, logged);
}
