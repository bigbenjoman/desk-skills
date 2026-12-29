// A change pushed after a PR opened (a fix try, a later worker round) can put a file under a §4 Merge
// holds path the PR did not touch before, and so turn a merge the driver would make into the person's.
// The pass reads each open PR's held files once per head (gate.mjs held) and compares them with its
// first read of that PR: what the first read held is the PR's own, and only a file held later is new.
//
//   newHolds(t, s, { defaultBranch, read }) -> null, or { record, holds, changed, fresh, drop, line?, ask? }
//     t       the queue's ticket: `hold_read` { pr, head, files, asked, asks } is the record of its PR's
//             reads (files: the first read's; asked: the new files the person was asked about; asks:
//             those asks, [{ id, files }]; hold: what holds the PR at that head, as a merge note, or
//             null, for a draft, which the merge driver notes none on: step-owner.mjs holdNote), `new_holds` the
//             files held now that the first read did not hold
//     s       its PR status (pass/pr-status.mjs): state, pr, head, base
//     read    () -> gate.mjs held's { head, holds: [{ glob, why, files }] }, or null unread
//     waitOf  (hold, t with this read as its hold_read) -> what the PR waits on under merge hold note `hold` where
//             that is not the person's merge (step-owner.mjs heldWait), or null: the line and the ask name its `who`, and the line gives its
//             `ask`. `hold` is kept on the ask, so needs-you lists it as whoever's step it then is
//     repo    §0 GitHub repo, for the merge command the line and the ask give (gate.mjs mergeCommand), which
//             refuses while Codex has not read the head
//     record  the next hold_read, but for the id of the ask recorded for `ask`, which the caller adds
//     holds   the next new_holds: held at this head and not by the first read, so a reverted change
//             clears it; changed: whether it differs from the ticket's
//     fresh   the new files no ask has named yet, with the report line, the person's ask and t's key
//     drop    ask ids to remove: no file an ask named is held now, or it was asked of an earlier PR
//   writeHoldAsks(state, r, failed) -> the hold_read to write: r.record with the id of r.ask's ask added,
//             after removing r.drop's asks. The ask waits on the ticket (until: [r.key]), so pruneAsks
//             drops it once the ticket is finished; one not added leaves r.fresh out of asked, to be
//             asked again at the next head. Asks are the repo's (asks.mjs), so a named batch's state
//             writes them in the standing batch's folder; failed(what, error) hears each that could not be
//   holdFields(r, record) -> the queue fields that keep the read: hold_read, new_holds where it changed, and
//             merge_blocked_head cleared, as the merge driver's record is now the older (step-owner.mjs holdsOn)
//   nowNeedsText(t) -> "now needs your merge: <files>" while the ticket has new holds, else null
//             (desk-q-merge-holds.mjs, re-exported here)

import { repoStateOf } from './desk-env.mjs';
import { addAsk, removeAsk } from './asks.mjs';
import { NOW_NEEDS, nowNeedsText } from './desk-q-merge-holds.mjs';
import { mergeCommand } from './gate.mjs';
import { andList } from './needs-you-contract.mjs';
import { holdApproval, samePr } from './step-owner.mjs';

export { NOW_NEEDS, nowNeedsText };

const filesOf = (holds) => [...new Set((holds ?? []).flatMap((h) => h.files ?? []))].sort();

export function newHolds(t, s, { defaultBranch, read, waitOf = () => null, repo = null }) {
  if (s?.state !== 'OPEN' || !s.head || s.pr == null) return null;
  // A hold falls only on the merge into the default branch: one into a batch base merges past it.
  if (s.base && defaultBranch && s.base !== defaultBranch) return null;
  // A record of another PR (the ticket's earlier one, closed) is no record of this one.
  const was = samePr(t.hold_read?.pr, s.pr) ? t.hold_read : null;
  // A record with held files and no `hold` was made before it was kept, so its head is read once more.
  if (was?.head === s.head && ('hold' in was || !(was.files?.length || t.new_holds?.length))) return null;
  const r = read();
  if (!r?.head) return null;
  const now = filesOf(r.holds);
  const own = was ? (was.files ?? []) : now;
  const holds = now.filter((f) => !own.includes(f));
  const live = was && holds.length;
  // An ask goes once no file it named is held, even while a later file still is.
  const prior = live ? (was.asks ?? []) : (t.hold_read?.asks ?? []);
  const stale = live ? prior.filter((a) => !(a.files ?? []).some((f) => holds.includes(f))) : prior;
  const drop = stale.map((a) => a.id);
  const gone = stale.flatMap((a) => a.files ?? []);
  const asked = live ? (was.asked ?? []).filter((f) => !gone.includes(f)) : [];
  const fresh = holds.filter((f) => !asked.includes(f));
  // As the merge driver notes a hold, over every hold on the PR, the later files' first: one that wants more
  // than the PR's approval before one that does not, so the step is its reviewers' only where every hold
  // wants an approval.
  const over = (files) => (r.holds ?? []).filter((h) => h.files.some((f) => files.includes(f)));
  const notes = [...over(holds), ...over(own)].map((h) => `merge hold: ${h.why} — \`${h.glob}\``);
  const hold = notes.find((n) => !holdApproval(n)) ?? notes[0] ?? null;
  const record = { pr: s.pr, head: r.head, files: own, asked: [...asked, ...fresh], asks: live ? prior.filter((a) => !stale.includes(a)) : [], hold };
  const changed = JSON.stringify(holds) !== JSON.stringify(t.new_holds ?? []);
  if (!fresh.length) return { record, holds, changed, fresh, drop };
  const why = over(fresh).map((h) => `\`${h.glob}\`: ${h.why}`).join('; ');
  const it = fresh.length === 1 ? 'it' : 'them';
  const wait = waitOf(hold, { ...t, hold_read: record, merge_blocked_head: null }), who = wait?.who, needs = who ? `now needs ${who}` : NOW_NEEDS;
  const pinned = repo ? `, pinned to its head (${mergeCommand(s.pr, repo)})` : '';
  return {
    record, holds, changed, fresh, drop, key: t.key, hold,
    line: `${t.key}: PR #${s.pr} ${needs}: ${fresh.join(', ')}. A change pushed after the PR opened put ${it} under §4 Merge holds (${why}), so the merge driver leaves ${who ? `its step to ${who}` : `the merge to you${pinned}`}${wait?.ask ? `. It waits first on ${wait.ask}` : ''}`,
    ask: `PR #${s.pr} (${t.key}) ${needs}: a change pushed after it opened touched ${andList(fresh)}, under §4 Merge holds (${why}), so desk will not merge it. Recommended: keep the change${who ? '' : ` and merge #${s.pr} yourself once it is green${pinned}, then say done`}`,
  };
}

export const holdFields = (r, record) => [`hold_read=${JSON.stringify(record)}`, 'merge_blocked_head=null', ...(r.changed ? [`new_holds=${JSON.stringify(r.holds)}`] : [])];

export function writeHoldAsks(state, r, failed = () => {}) {
  const dir = repoStateOf(state);
  for (const id of r.drop) { try { removeAsk(dir, id); } catch (e) { failed('removed', e); } }
  const asks = [...r.record.asks];
  let asked = r.record.asked;
  if (r.ask) {
    // A wait on the ticket, so pruneAsks drops it once the ticket is finished.
    try { asks.push({ id: addAsk(dir, r.ask, Date.now(), { until: r.key ? [r.key] : [], on: r.key ?? null, hold: r.hold ?? null }).id, files: r.fresh }); }
    // Not asked, so not recorded as asked: the next head's read asks again.
    catch (e) { failed('recorded', e); asked = asked.filter((f) => !r.fresh.includes(f)); }
  }
  return { ...r.record, asked, asks };
}
