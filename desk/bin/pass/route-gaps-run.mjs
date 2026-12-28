// The routed steps' reads and writes for a PR's review gaps (route-steps.mjs `gaps` and `gaps-fix`): the
// gaps of a ticket done on an open PR that can go to another person, and that person's answer sent to a
// worker on the PR as the call on them. What they decide is route-steps.mjs's.
import { onUnlessOff } from '../config-schema.mjs';
import { fixClass } from '../failure-class.mjs';
import {
  gapsFix,
  gapsOnOpenPr,
  routableGaps,
  verdictReviewAt,
} from '../fix-tries.mjs';
import { gapPlacesAt } from '../gap-places.mjs';

// `ticket(key)` is the ticket as it stands, `logins` desk's verdict logins, `view(pr)` the PR's
// { headRefOid, reviews } read from GitHub (throws unread), `gapPlaces` config §3b "Review: gap place
// lists" as desk-env gives it, `gates` the repo's review gates (gap-places.mjs gateRows),
// `carryOf(t, head)` whether a verdict holds at that head (undraft-run.mjs baseMovesOf's `carry`), `at` the
// pass's time, and `qTry` and `qRun` the pass's queue.mjs runners.
export function routedGaps({ ticket, logins, view, gapPlaces, gates, carryOf, at, qTry, qRun }) {
  return {
    // The routable review gaps of ticket `key` (fix-tries.mjs routableGaps): a draft's from desk's own
    // review at the PR's head. -> {gaps} or {why}.
    gaps(key) {
      const t = ticket(key), held = t && gapsOnOpenPr(t);
      if (!held) return { gaps: [] };
      if (!held.draft) return { gaps: routableGaps(t) };
      try {
        const v = view(t.result.pr), body = verdictReviewAt(v.reviews, logins, v.headRefOid)?.body ?? null;
        return { gaps: body == null ? [] : routableGaps(t, body) };
      } catch (e) { return { why: String(e?.message ?? e).trim().split('\n').pop() }; }
    },
    // A routed person's answer, sent to a worker on the PR as the call on its gaps (gapsFix), as the
    // person's own answer through needs-you is. A review that cannot be read is said in the worker's brief
    // rather than holding the answer. -> {ok, out}.
    fix(key, answer) {
      const t = ticket(key);
      let v = null;
      const on = onUnlessOff(gapPlaces);
      if (on) try { v = view(t.result.pr); } catch { /* unread: callLists */ }
      const places = on ? gapPlacesAt(t, v, { logins, gates, carry: (sha, body) => carryOf(t, v.headRefOid)(sha, body) }) : null;
      const fix = gapsFix({ pr: t.result.pr, head: t.pr_status?.head, ready: t.pr_status?.isDraft === false, answer, places });
      const fc = fixClass(fix, t);
      const w = qTry(['set', key, `fix=${JSON.stringify({ ...fix, class: fc.class, class_rule: fc.class_rule, at })}`]);
      if (!w.ok) return w;
      const rq = qRun(['requeue', key]);
      if (!rq.ok) qTry(['set', key, `fix=${t.fix ? JSON.stringify(t.fix) : 'null'}`]);
      return rq;
    },
  };
}
