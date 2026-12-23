// What the merge stall step does with each stall pass/merge-stall.mjs finds: the wake, the live read of a
// PR the wakes did not move, the worker it is sent, and the record needs-you lists it from. Takes the pass
// context (pass/ctx.mjs) first, as pass/fix-tries-run.mjs does.
import {
  prBaseLag,
  prRecheck,
  recheckRow,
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
import { localReviewSet } from '../review-threads.mjs';
import {
  applyFix,
  fixReads,
  readFeedback,
} from './fix-tries-run.mjs';
import {
  settleStall,
  stallFinding,
  stallSent,
} from './merge-stall.mjs';
import { mergeExtra } from './shared.mjs';
import { statusOfView } from './pr-status.mjs';

const VIEW = 'state,isDraft,headRefOid,baseRefName,mergeStateStatus,statusCheckRollup';
// GitHub's merge states a stalled PR can hold: those mergeStalls reads as ready, BEHIND, whose base is
// checked, and UNKNOWN, which GitHub gives while it works the state out.
const STILL_READY = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE', 'BEHIND', 'UNKNOWN']);

// Stalled PR `x` of ticket `t`, read from GitHub and origin, never the mirror or a kept copy: { error } where
// a read failed, { changed } where it is no longer the ready PR the stall is about, else what
// merge-stall.mjs failedClaims reads.
export function readStalled(ctx, t, x) {
  const r = ctx.shOut('gh', ['pr', 'view', String(x.pr), '--repo', ctx.GH_REPO, '--json', VIEW], { fresh: true });
  let v = null;
  if (r.ok) { try { v = statusOfView(JSON.parse(r.out), x.pr); } catch { /* unread below */ } }
  if (!v?.head) return { error: r.ok ? 'gh pr view gave no PR' : ctx.lastLine(r.out) };
  if (v.state !== 'OPEN') return { changed: `it is ${String(v.state).toLowerCase()}` };
  if (v.isDraft) return { changed: 'it is a draft' };
  if (v.head !== x.head) return { changed: `its head is ${v.head.slice(0, 9)}` };
  if (!STILL_READY.has(v.mergeState)) return { changed: `GitHub reads its merge state as ${v.mergeState}` };
  const checks = v.checks;
  const lists = ctx.gateLists();
  const gate = evaluateGate(checks, lists);
  if (gate.state !== 'pass') return { changed: `its checks read ${gate.state} (${gate.reasons[0]})` };
  // The gate passes a required check its workflow skipped, as branch protection does. On a PR that has
  // stalled, a check that never ran is the first thing to doubt.
  const needed = new Set([...(lists.required ?? []), ...mergeExtra()]);
  const skipped = [...new Set(checks.filter((c) => needed.has(c.name) && c.conclusion === 'skipped').map((c) => c.name))];
  const base = v.base;
  const at = { repo: ctx.main, base, pr: x.pr, head: x.head };
  const lag = prBaseLag(at);
  if (lag.result === 'error') return { error: lag.why };
  // Only the files both sides change (`behind`), and never §4 Re-check on a newer base's own command, which
  // the driver runs.
  const recheck = lag.result === 'behind' && recheckRow() !== null ? prRecheck({ ...at, scope: 'any', behind: true }) : null;
  if (recheck?.result === 'error') return { error: recheck.why };
  const review = reviewAt(ctx, t, x, checks);
  if (review.error) return { error: review.error };
  return { base, mergeState: v.mergeState, lag, recheck, skipped, review: review.missing ?? null, reviewed: !!review.stands, note: review.note ?? null };
}

// Whether a review stands at the head, where §4 Local review command has a merge wait on one: { stands },
// { missing: why none does }, { note } for one that is there and not clean, whose fix is the fix tries
// step's, {} where nothing waits on a review, or { error } unread.
function reviewAt(ctx, t, x, checks) {
  if (!localReviewSet(ctx.E.configValue('local-review'))) return {};
  if (externalPassed(checks, ctx.stateRow.checks)) return { stands: true };
  const fb = readFeedback(ctx, x.pr, false, t, true);
  if (!fb) return { error: 'its reviews could not be read' };
  const { carry, scope } = ctx.baseMoves(t, x.head);
  const v = fixReads(ctx, t, { pr: x.pr, head: x.head, checks }, false, null).verdict(fb.payload, carry, scope);
  if (!v) return { error: 'its reviews could not be read' };
  if (v.clean) return { stands: true };
  return v.settle || v.person ? { note: v.why } : { missing: v.why };
}

// Each stall of `stalls` settled (merge-stall.mjs settleStall), the record of each kept in `seen`, and each
// ticket's `merge_stall` set or cleared to match. `wake()` wakes the merge driver; `read` is readStalled,
// replaced by fixture tests. -> the report's lines.
export function runStalls(ctx, { stalls, seen, wake, now = Date.now(), read = readStalled }) {
  const lines = [], listed = new Map();
  for (const x of stalls) {
    const mins = Math.floor((now - x.since) / 60000);
    const head = `merge stall: PR #${x.pr} (${x.key}) clean and green for ${mins} minutes with no merge and no hold from the merge driver`;
    const t = ctx.queue().tickets[x.key];
    if (!t) continue;
    let r;
    try { r = settleStall(x, t, { now, read: () => read(ctx, t, x) }); }
    catch (e) { lines.push(`${head}: it could not be settled (${String(e?.message ?? e).split('\n')[0]}); the next pass tries again`); continue; }
    let rec = r.rec;
    if (r.act === 'fix') {
      const from = ctx.out.length;
      // An adopted PR with no ticket takes no worker, so it is listed instead.
      const call = adoptedCall(x.pr, r.call, ctx.E.adoptedTicketless(t));
      const queued = call.call === 'requeue' && applyFix(ctx, t, x.pr, x.head, call) === 'requeued';
      // The report's own lines are already laid out by this step, so what applyFix said goes with these.
      lines.push(...ctx.out.splice(from));
      rec = call.call === 'requeue' ? stallSent(r, queued, now) : { ...r.rec, outcome: { kind: 'needs-you', why: call.why, at: new Date(now).toISOString() } };
      if (queued) lines.push(`${head}: read live after ${rec.wakes} wakes, ${r.why}: a worker is queued for it`);
      else if (!rec.outcome) lines.push(`${head}: read live after ${rec.wakes} wakes, ${r.why}, but no worker could be queued for it; the next pass tries again`);
    } else if (r.act === 'wake') lines.push(wakeLine(ctx, x, mins, head, wake));
    else if (r.act === 'queued') lines.push(`${head}: not woken again, as a worker has it (${r.why})`);
    else if (r.act === 'unread') lines.push(`${head}: ${r.why}; the next pass reads it again`);
    if (rec.outcome?.kind === 'needs-you') {
      if (!listed.has(x.key)) listed.set(x.key, { pr: x.pr, head: x.head, why: rec.outcome.why, said: x.said, since: x.since, at: rec.outcome.at });
      lines.push(`${head}: listed in Needs you, as ${rec.outcome.why}; the driver last logged of it: ${x.said ?? 'nothing'}`);
    }
    seen[x.pr] = { ...seen[x.pr], ...rec };
  }
  for (const t of Object.values(ctx.queue().tickets)) {
    const want = listed.get(t.key) ?? null;
    if (JSON.stringify(t.merge_stall ?? null) !== JSON.stringify(want)) ctx.q('set', t.key, `merge_stall=${JSON.stringify(want)}`);
  }
  return lines;
}

function wakeLine(ctx, x, mins, head, wake) {
  let logged;
  try {
    const fresh = addFindings([findingEntry({ finding: stallFinding(x, mins), source: 'pass', ticket: x.key, id: `merge-stall-${x.pr}-${x.head.slice(0, 12)}` })], ctx.state);
    logged = fresh.length ? 'logged as a serious desk finding' : 'logged as a desk finding already';
  } catch (e) { logged = `not logged as a desk finding: ${String(e?.message ?? e).split('\n')[0]}`; }
  wake();
  return `${head} (${logged}); the driver last logged: ${x.last ?? 'nothing'}; woke it to look again`;
}
