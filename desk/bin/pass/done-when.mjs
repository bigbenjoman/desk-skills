// The Done move the merge driver held (merge-driver.sh hold_done marks the ticket done_when=due), as a
// decision. A held ticket is moved to §4 Done state under §3 jira-close-own-merged once its merge is on
// the default branch (a batch child's promotion PR has merged), and, with §4 Done when at production
// (done-when.mjs), once the post-merge watch has recorded it live on production from a deployment record
// (ship-times.mjs shipTimes prod_at). A merge reachable from production with no deployment record is not
// evidence. As at the merge, it waits while another PR on the key is open, by anyone. The move goes by
// the transition that leads to Done state, read back after; a failed read or move is tried again next
// pass. One the watch stopped reading (WATCH_DAYS after the merge that put it on the default branch) with
// no production time is put to the person once (done_when=expired), as is one whose row is not yes
// (done_when=asked). A generator run by runSteps.
//
// The snapshot:
//   tickets      the queue's live tickets, by key
//   tracker      a Set of the keys the tracker holds (empty off Jira)
//   mode         'merge' or 'production' (done-when.mjs doneWhen)
//   close        §3 jira-close-own-merged's setting, and closeRow its key
//   done         §4 Done state ('' unset, or none: nothing is moved)
//   child        whether the batch merges into a base other than the default branch
//   landed(t)    the promotion PR that took child t to the default branch ({ pr, merged_at }) or null
//   ships(t)     t's recorded ship times for its merged PR ({ prod_at?, prod_url? })
//   dry, now     a dry run; the time, as an ISO string
//
// Actions, beside set and report, with what their handlers give back:
//   { type: 'open-prs', key, pr }          → { ok, open: [<n>], out }: PRs on the key still open, pr left out
//   { type: 'status', key }                → { ok, status, out }
//   { type: 'transitions', key }           → { ok, list: [{ id, to }], out }
//   { type: 'transition', key, id }        → { ok, out }: a transition's id, else the target state's name
//   { type: 'linked-issues', key }         → nothing: the GitHub issues its web links name are closed
import { set, say, waitOn } from './shared.mjs';
import { isNone } from '../desk-env.mjs';
import { mergedPr, WATCH_DAYS } from '../post-merge.mjs';

const DAY_MS = 86_400_000;
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();

export function* decideDoneWhen(s) {
  for (const t of Object.values(s.tickets)) {
    if (t.done_when !== 'due') continue;
    if (!s.tracker.has(t.key) || !s.done || isNone(s.done)) { yield set(t.key, 'done_when=none'); continue; }
    // Requeued since: its next merge holds it again.
    const pr = mergedPr(t);
    if (t.state !== 'done' || !pr) continue;
    const landed = s.child ? s.landed(t) : null;
    if (s.child && !landed) continue;
    const prod = s.mode === 'production' ? s.ships(t) : null;
    if (prod && !prod.prod_at) {
      // A child's watch runs from its promotion, the merge that put it on the default branch.
      if (Date.parse(s.now) - Date.parse(landed?.merged_at ?? t.merged_at) > (WATCH_DAYS + 1) * DAY_MS) {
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
    if (open.open?.length) continue;
    const st = yield { type: 'status', key: t.key };
    if (!st?.ok || !st.status) { yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, its status could not be read (${st?.out}): tried again next pass`); continue; }
    if (!same(st.status, s.done)) {
      // By the transition that leads to Done state, where exactly one does; else by its name.
      const ts = yield { type: 'transitions', key: t.key };
      const to = (ts?.list ?? []).filter((x) => same(x.to, s.done));
      const r = yield { type: 'transition', key: t.key, id: to.length === 1 ? to[0].id : s.done };
      const back = r?.ok ? yield { type: 'status', key: t.key } : null;
      if (!back?.ok || !same(back.status, s.done)) {
        yield say(t.key, 'failed', `${t.key}: not moved to ${s.done}, ${r?.ok ? `it reads ${back?.status ?? 'unreadable'} after the move` : `the move was refused (${r?.out})`}: tried again next pass`);
        continue;
      }
    }
    yield set(t.key, `done_when=${s.now}`);
    yield { type: 'linked-issues', key: t.key };
    yield say(t.key, 'advanced', `${t.key} → ${s.done}: PR #${pr} is ${why} (§3 ${s.closeRow})`);
  }
}
