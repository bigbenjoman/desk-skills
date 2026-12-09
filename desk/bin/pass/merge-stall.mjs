// DS-1468: a ready PR of this batch's tickets that the merge driver neither merges nor holds. Each pass
// reads every done ticket's PR status (prStatusOf); a PR open, out of draft, in a merge state GitHub
// merges (MERGEABLE) and green (`green`, the gate's read of its checks) is "ready". The first pass that
// sees it ready at a head keeps the time in `seen` ({ <pr>: { head, since } }, kept in
// <state>/merge-driver/ready-seen.json). Once it has stayed ready for STALL_MS, it is a stall unless the
// driver accounts for it: the driver's latest line naming it is a merge or a hold (whenever written: the
// driver says a repeated line once, merge-driver.sh said), or its last LOOP_TAIL lines hold every merge
// (a red base, merges paused, the base or the PR list unreadable). A stall is a desk finding naming the
// PR and what the driver last logged, and the pass wakes the driver to look again. One per PR and head.
import { prStatusOf } from '../batch-state.mjs';

export const STALL_MS = 15 * 60 * 1000;
// A driver line that says why a PR is not merging, or that it merged: a hold, a refusal, a wait.
const ACCOUNTED = /\bMERGED\b|\bHELD\b|\bNOT merged\b|\bnot merging\b|\bcould not\b|\bbacked off\b|\bwaits on\b|\bred at\b|\bnot based on\b|\bnot yet green\b/;
// A loop's line that holds every PR, naming none.
const LOOP_HOLD = /\bHOLDING on red\b|\bmerges paused: |\bbase unreadable on\b|\bcould not list (the open )?PRs\b|\bgh is signed out\b/;
const LOOP_TAIL = 40;

// GitHub's mergeStateStatus values a green PR merges from: CLEAN, and HAS_HOOKS and UNSTABLE (a check no
// branch rule requires is failing or pending), which GitHub merges too. BEHIND, BLOCKED, DIRTY, DRAFT and
// UNKNOWN are not ready, and are left to the driver's own holds.
const MERGEABLE = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

// -> { seen, stalls: [{ key, pr, head, since, last }] }. `tickets` the queue's, `log` the driver log's
// lines oldest first (its rotated copy, then the live one), `now` epoch ms.
export function mergeStalls({ tickets, seen = {}, log = [], now = Date.now(), green }) {
  const next = {}, stalls = [];
  const lines = log.filter(Boolean);
  const holdingAll = lines.slice(-LOOP_TAIL).some((l) => LOOP_HOLD.test(l));
  for (const t of tickets) {
    const s = prStatusOf(t);
    if (!s || t.merged_at || s.state !== 'OPEN' || s.isDraft !== false || !MERGEABLE.has(s.mergeState) || !s.head || !green(s)) continue;
    const was = seen[s.pr];
    const since = was?.head === s.head && Number.isFinite(was.since) ? was.since : now;
    next[s.pr] = { head: s.head, since };
    if (now - since < STALL_MS || holdingAll) continue;
    const last = lines.findLast((l) => new RegExp(`#${s.pr}(?![0-9])`).test(l)) ?? null;
    if (last && ACCOUNTED.test(last)) continue;
    stalls.push({ key: t.key, pr: s.pr, head: s.head, since, last: last ?? lines.at(-1) ?? null });
  }
  return { seen: next, stalls };
}

// The desk finding for one stall, as findings-log.mjs findingEntry takes it.
export const stallFinding = (x, mins) => ({
  what: `serious: ready PR #${x.pr} (${x.key}) stayed clean, green and out of draft for ${mins} minutes, and the merge driver neither merged it nor logged a hold`,
  evidence: [`PR #${x.pr} at ${x.head.slice(0, 9)}, ready since ${new Date(x.since).toISOString()}`, `the driver last logged: ${x.last ?? 'nothing'}`, 'desk/bin/pass/merge-stall.mjs mergeStalls'],
  fix: 'Find why the merge driver left this PR out of its ready set (merge-driver.sh prs and try_pr) and have it merge the PR or log the hold.',
});
