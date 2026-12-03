// The Done move the merge driver held (merge-driver.sh hold_done marks the ticket done_when=due), as a
// decision. A held ticket is moved to §4 Done state under §3 jira-close-own-merged once its merge is on
// the default branch (a batch child's promotion PR has merged), and, with §4 Done when at production
// (done-when.mjs), once the post-merge watch has recorded it live on production from a deployment record
// (ship-times.mjs shipTimes prod_at). A merge reachable from production with no deployment record is not
// evidence. As at the merge, it waits while another PR on the key is open, by anyone. It acts only on the
// merge it was held for (heldPr): a ticket requeued onto a new PR waits for that one's merge. The move
// goes by the transition that leads to Done state (shared.mjs transitionTo, as the tracker Done step
// moves one), read back after; a failed read or move is tried again next pass. One the watch stopped
// reading (WATCH_DAYS after the merge that put it on the default branch) with no production time is put
// to the person once (done_when=expired), as is one whose row is not yes or with no transition leading
// to Done state (done_when=asked). A generator run by runSteps.
//
// The snapshot:
//   tickets      the queue's live tickets, by key
//   tracker      a Set of the keys the tracker holds (empty off Jira)
//   mode         'merge' or 'production' (done-when.mjs doneWhen)
//   close        §3 jira-close-own-merged's setting, and closeRow its key
//   done         §4 Done state ('' unset, or none: nothing is moved)
//   child        whether the batch merges into a base other than the default branch
//   landed(t, pr) the promotion PR that took child t's held PR pr to the default branch ({ pr, merged_at })
//                or null: the first after pr merged (post-merge.mjs prMergedAt)
//   finished     whether the batch's last promotion PR has merged, so none is to come: a child no promotion
//                carried is then put to the person once (done_when=expired)
//   promotes     whether desk opens promotion PRs for the batch at all (feature mode, or an epic batch); a
//                batch with neither (batch.mjs start --no-epic) never records one, so its child is put to
//                the person once (done_when=expired) rather than waiting on a promotion that never comes
//   base         the batch base branch, named in that ask
//   ships(t, pr) t's recorded ship times for its merged PR pr ({ prod_at?, prod_url? })
//   dry, now     a dry run; the time, as an ISO string
//
// Actions, beside set and report, with what their handlers (pass.mjs DONE_HANDLERS, shared with the
// tracker Done step, pass/tracker-done.mjs) give back:
//   { type: 'open-prs', key, pr }          → { ok, prs: [<n>], out }: PRs on the key still open, pr left out
//   { type: 'status', key }                → { ok, status, out }
//   { type: 'transitions', key }           → { ok, list: [{ id, to }], out }
//   { type: 'transition', key, id }        → { ok, out }
//   { type: 'close-issues', key }          → nothing: the GitHub issues its web links name are closed
import { set, say, waitOn, sameState as same, transitionTo } from './shared.mjs';
import { isNone } from '../desk-env.mjs';
import { mergedPr, prMergedAt, WATCH_DAYS } from '../post-merge.mjs';

const DAY_MS = 86_400_000;

// The PR whose merge the hold was made for: the merge queue.mjs merged recorded, where it names one and
// the ticket still names it (a requeue moves the ticket onto a new PR: null until that one merges), else
// the ticket's merged PR.
export function heldPr(t) {
  const merged = Number(t?.merge?.pr);
  if (!Number.isInteger(merged) || merged <= 0) return mergedPr(t);
  const moved = [t?.result?.pr, t?.pr_status?.pr].map(Number).some((n) => Number.isInteger(n) && n > 0 && n !== merged);
  return moved ? null : merged;
}

export function* decideDoneWhen(s) {
  for (const t of Object.values(s.tickets)) {
    if (t.done_when !== 'due') continue;
    if (!s.tracker.has(t.key) || !s.done || isNone(s.done)) { yield set(t.key, 'done_when=none'); continue; }
    // The merge the hold was made for (queue.mjs merged records it as `merge`). Requeued since, the ticket
    // names another PR, not yet merged: its next merge records that one and holds it again.
    const pr = heldPr(t);
    if (t.state !== 'done' || !pr) continue;
    const landed = s.child ? s.landed(t, pr) : null;
    if (s.child && !landed) {
      // A base desk opens no promotion PR for: nothing it reads will say when the merge reaches the
      // default branch.
      if (s.promotes === false) {
        yield set(t.key, 'done_when=expired');
        yield waitOn(t.key, 'step', `${t.key}: PR #${pr} merged into ${s.base}, a branch desk opens no promotion PR for, so it cannot tell when it reaches the default branch and it is not moved to ${s.done}: once it is there, move it with desk-jira transition ${t.key} "${s.done}"`);
        continue;
      }
      // Merged into the base after the batch's last promotion, no promotion PR will carry it.
      if (s.finished) {
        yield set(t.key, 'done_when=expired');
        yield waitOn(t.key, 'step', `${t.key}: PR #${pr} merged into the batch base after its last promotion PR, so no promotion takes it to the default branch and it is not moved to ${s.done}: once it is there, move it with desk-jira transition ${t.key} "${s.done}"`);
      }
      continue;
    }
    const prod = s.mode === 'production' ? s.ships(t, pr) : null;
    if (prod && !prod.prod_at) {
      // A child's watch runs from its promotion, the merge that put it on the default branch.
      if (Date.parse(s.now) - Date.parse(landed?.merged_at ?? prMergedAt(t, pr)) >(WATCH_DAYS + 1) * DAY_MS) {
        yield set(t.key, 'done_when=expired');
        yield waitOn(t.key, 'step', `${t.key}: ${landed ? `promotion PR #${landed.pr}` : `PR #${pr}`} merged over ${WATCH_DAYS} days ago and no deployment record shows it live on production, so it is not moved to ${s.done} (config §4 Done when is production): once it is live, move it with desk-jira transition ${t.key} "${s.done}"`);
      }
      continue;
    }
    const why = prod ? `live on production (${prod.prod_url})` : s.child ? `on the default branch by promotion PR #${landed.pr}` : 'merged';
    if (s.dry) { yield say(t.key, 'advanced', `${t.key} done when (dry run): would move it to ${s.done}, PR #${pr} is ${why}`); continue; }
    if (s.close !== 'yes') {
      yield set(t.key, 'done_when=asked');
      yield waitOn(t.key, 'grant', `${t.key}: PR #${pr} is ${why}, but config §3 ${s.closeRow} is "${s.close}": move it with desk-jira transition ${t.key} "${s.done}"`);
      continue;
    }
    const open = yield { type: 'open-prs', key: t.key, pr };
    if (!open?.ok) { yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, its open PRs could not be listed (${open?.out}): tried again next pass`); continue; }
    // Its last PR's merge closes it, as the merge driver's does.
    if (open.prs?.length) continue;
    const st = yield { type: 'status', key: t.key };
    if (!st?.ok || !st.status) { yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, its status could not be read (${st?.out}): tried again next pass`); continue; }
    if (!same(st.status, s.done)) {
      // By the transition that leads to Done state, as the tracker Done step moves one.
      const ts = yield { type: 'transitions', key: t.key };
      if (!ts?.ok) { yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, its transitions could not be read (${ts?.out}): tried again next pass`); continue; }
      const to = transitionTo(ts.list, s.done);
      if (!to) {
        yield set(t.key, 'done_when=asked');
        yield waitOn(t.key, 'step', `${t.key}: PR #${pr} is ${why}, but no transition from ${st.status} leads to ${s.done}: move it with desk-jira transition ${t.key} <the transition to ${s.done}> (desk-jira transitions ${t.key} lists them)`);
        continue;
      }
      const r = yield { type: 'transition', key: t.key, id: to.id };
      const back = r?.ok ? yield { type: 'status', key: t.key } : null;
      if (!back?.ok || !same(back.status, s.done)) {
        yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, ${r?.ok ? `it reads ${back?.status ?? 'unreadable'} after the move` : `the move was refused (${r?.out})`}: tried again next pass`);
        continue;
      }
    }
    yield set(t.key, `done_when=${s.now}`);
    yield { type: 'close-issues', key: t.key };
    yield say(t.key, 'advanced', `${t.key} → ${s.done}: PR #${pr} is ${why} (§3 ${s.closeRow})`);
  }
}
