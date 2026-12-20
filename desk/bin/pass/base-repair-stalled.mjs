// A red base's repair that stalled, replaced. While a repair is unfinished the pass admits no other for
// the same red, so one that parks, fails or stops progressing would leave the base red until a person
// looks. Here such a repair is paused or dead (repairStall); an open PR into the base that already fixes
// the red is followed in its place, and only with none is a second repair of the spell admitted. A
// second repair that stalls too, or merges with the base still red, is the person's: no third starts.
// A repair waiting to start, being worked, or done with its PR open is left as it is.
//
// stalledRepair's reads, called only once the repair has stalled:
//   openPrs()       -> [{ number, head, key, checks }] | null: the open PRs into the base, `checks` their
//                      statusCheckRollup nodes and `key` the queue ticket whose PR it is, or null; null
//                      where the list could not be read
//   contains(head)  -> whether the red SHA is in `head`'s history, or null where that could not be read
// and, of a failed or PR-less repair, unpushed(t) -> whether the pass pushes its committed fix this pass,
// false where a check the push makes first would refuse it (a dirty worktree, a §3 row not granted).
import { WEDGE_PASSES } from './shared.mjs';
import { progressMs } from './deadlines.mjs';
import { cutText } from '../cut-text.mjs';
import { normaliseRollup, latestPerCheck } from '../gate.mjs';
import { sameRun, repairTicketText } from '../base-red.mjs';

const MIN = 60 * 1000;

// Why repair `t` is paused or dead at `now` (ms), or null where it is not: parked, failed, done with no
// PR, or running quiet past its stage's progress deadline, its log silent for WEDGE_PASSES (the count the
// pass stops a worker at, so a long model turn is not taken for a dead one) and no stage change, commit or
// push since (progress_at), outside a usage-limit or suite wait. A failed or PR-less repair whose fix the
// pass pushes for it (`unpushed(t)`, repair-superseded.mjs push-fix) is not dead, nor one handed to its
// next session (handoff), nor one done by another PR (done_by). Nor is one the pass closed as superseded
// (closed_superseded, with or without the PR that landed its fix named, which records merged_at too) until
// a red check has failed on a commit holding its fix (`redOnFix(t)` is true: its closed_tip is in the
// history of the commit that red check failed on). A red carried down from a commit below the fix, while
// the fix's own checks are still running, proves nothing; a failure on the fix proves it did not fix it.
export function repairStall(t, now, unpushed = () => false, redOnFix = () => false) {
  if (!t) return null;
  if (t.state === 'parked') return `parked${t.park?.question ? ` (${cutText(String(t.park.question), 100)})` : ''}`;
  const noPr = t.result?.pr == null && t.draft_pr == null;
  if (t.state === 'failed') return noPr && unpushed(t) ? null : 'failed';
  if (t.state === 'done') {
    if (t.closed_superseded) return redOnFix(t) === true ? 'closed as superseded, and a red check has failed since on a commit holding its fix' : null;
    if (t.merged_at || !noPr || t.handoff || t.done_by || unpushed(t)) return null;
    return 'done with no PR';
  }
  if (t.state !== 'running' || t.usage_paused || t.suite_wait_since != null) return null;
  const at = Date.parse(t.progress_at ?? '');
  const quiet = t.idle_passes ?? 0;
  if (!Number.isFinite(at) || quiet < WEDGE_PASSES || now - at <= progressMs(t.stage)) return null;
  return `running with no output for ${quiet} passes and no stage change, commit or push for ${Math.floor((now - at) / MIN)} minutes`;
}

// Whether PR `p`'s latest run of every check named in `names` passed on its head. A check it has no run
// of, or skipped, has not shown the fix.
export function passesRed(p, names) {
  const latest = latestPerCheck(normaliseRollup(p?.checks ?? []));
  return names.length > 0 && names.every((n) => {
    const runs = latest.filter((c) => c.name === n);
    return runs.length > 0 && runs.every((c) => c.status === 'completed' && c.conclusion === 'success');
  });
}

// What to do about `repair`, the red spell's repair (or an earlier spell's still open), with `second` the
// spell's second repair where one was admitted:
//   { live }                  the repair (or the second) is not stalled, or is parked on a run the red names
//                             (base-red.mjs sameRun) and no open PR fixes the red: nothing changes
//   { exhausted }             the second has stalled (its state) or merged with the base still red: the person's
//   { unread, why }           stalled, but the open PRs could not be read: tried again next pass
//   { follow: pr, why }       stalled, and open PR `pr` fixes the red: followed, no second repair
//   { admit: why }            stalled, and no open PR fixes it: a second repair is admitted
// `red` is the live red record (base-red.mjs), `why` the stalled repair's state, `redOnFix` as repairStall
// takes it, `prClosed(t)` whether repair `t`'s PR closed unmerged for good, and `state` the state directory
// whose tickets/<key>.md names the runs a parked repair was admitted for (null: the row alone). The stalled repair's own PR
// is never the one followed: it is that repair's, stalled with it. A second closed as superseded is judged
// as repairStall judges one, not as merged, though the merge of the PR that landed its fix is recorded on it.
export function stalledRepair({ repair, second = null, red, now, openPrs, contains, unpushed, redOnFix, prClosed = () => false, state = null }) {
  if (second) {
    if (second.merged_at && !second.closed_superseded) return { exhausted: `merged at ${second.merged_at} with ${red.branch} still red` };
    if (second.state === 'done' && !second.merged_at && !second.closed_superseded && prClosed(second)) {
      return { exhausted: `done with its PR #${second.result?.pr ?? second.draft_pr} closed unmerged` };
    }
    const again = repairStall(second, now, unpushed, redOnFix);
    return again ? { exhausted: again } : { live: second };
  }
  // A parked repair of a run the red still fails on holds it: its question is the person's to answer, and a
  // second repair would work the same failure beside it. An open PR that fixes the red is still followed.
  // Its ticket file under `state` names its run too, for a row admitted before rows kept `red_runs`.
  const held = repair?.state === 'parked' && sameRun(repair, red, state ? repairTicketText(state, repair.key) : null);
  const why = repairStall(repair, now, unpushed, redOnFix);
  if (!why) return { live: repair };
  const names = [...new Set((red.checks ?? []).map((c) => c.name).filter(Boolean))];
  const own = [repair.result?.pr, repair.draft_pr].filter((n) => n != null).map(String);
  const prs = openPrs();
  if (!Array.isArray(prs)) return held ? { live: repair } : { unread: 'the open PRs could not be read', why };
  let unread = null;
  for (const p of prs) {
    if (own.includes(String(p.number)) || !passesRed(p, names)) continue;
    const c = contains(p.head);
    if (c === true) return { follow: p, why };
    if (c == null) unread ??= `whether PR #${p.number}'s head holds ${String(red.sha).slice(0, 12)} could not be read`;
  }
  if (held) return { live: repair };
  return unread ? { unread, why } : { admit: why };
}
