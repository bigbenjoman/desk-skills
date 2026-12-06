// A cloud ticket's tracker steps, as a decision, and a Codex-built one's. A cloud session has no tracker
// access, and a Codex worker only edits files, so once its PR shows (pass.mjs advanceCloud, or
// publishCodexPatch, sets tracker_steps=due) the pass makes the steps a local worker's Stage 8 would: the PR-link comment under §3 jira-comment (posted once: its marker is looked for first) and
// the move to §4 Review state under §3 jira-transition, by the transition whose target is that state
// (none: no move; a ticket already in it or in §4 Done state is not moved back). A step whose row is
// not yes is put to the person once, with its command; a failed read or write leaves the ticket due,
// so the next pass tries again. A generator run by runSteps: each read and write is an action.
//
// The snapshot:
//   tickets      the queue's tickets, by key
//   dry          a dry run: say what it would do, change nothing
//   tracker      a Set of the keys the tracker holds (empty off Jira)
//   repo         owner/name, for the PR's URL
//   comment      §3 jira-comment's setting, and commentRow its key; move and moveRow for jira-transition
//   review       §4 Review state ('' unset, or none), and done §4 Done state
//   inProgress   §4 In-progress state: a Codex ticket's target where review is unset
//   now          the time, as an ISO string
//
// Actions, beside set and report, with what their handlers give back:
//   { type: 'post-once', key, mark, body }   → { ok, posted, read, out }: the comment, unless one holding mark
//                                              is there; read false when the comments could not be read
//   { type: 'status', key }                  → { ok, status, out }: the ticket's status name
//   { type: 'transitions', key }             → { ok, list: [{ id, to }], out }
//   { type: 'transition', key, id }          → { ok, out }
import { set, say, waitOn, sameState as same } from './shared.mjs';
import { isNone } from '../desk-env.mjs';
import { moveToReview } from './review-move.mjs';

export const cloudMark = (key) => `(${key}/desk-autopilot cloud PR)`;
export const codexMark = (key) => `(${key}/desk-autopilot codex PR)`;

// Whose PR it is (`tracker_by`): a cloud session's, or one the pass published from a Codex worker's patch
// (pass.mjs publishCodexPatch), which named the subscription that coded it (`codex_built`). A Codex
// ticket was never moved by a worker, so with §4 Review state unset it moves to §4 In-progress state,
// where a Claude worker's Stage 2 leaves it.
function flavour(t, s) {
  if (t.tracker_by === 'codex') {
    const c = t.codex_built ?? {};
    return { what: 'Codex PR', mark: codexMark(t.key), target: s.review && !isNone(s.review) ? s.review : s.inProgress,
      opened: `opened by the desk supervisor from a patch coded by Codex subscription ${c.n != null ? `#${c.n}` : '(unnumbered)'} (plan: ${c.plan || 'not recorded'})` };
  }
  return { what: 'cloud PR', mark: cloudMark(t.key), target: s.review, opened: 'opened by a cloud session' };
}

export function* decideTrackerSteps(s) {
  for (const t of Object.values(s.tickets)) {
    if (t.tracker_steps !== 'due') continue;
    const pr = t.result?.pr;
    const f = flavour(t, s);
    if (s.dry) { yield say(t.key, 'advanced', `${t.key} tracker steps (dry run): would comment ${f.what} #${pr} and move it to ${f.target || '§4 Review state'}`); continue; }
    if (!s.tracker.has(t.key) || pr == null) { yield set(t.key, 'tracker_steps=none'); continue; }
    const body = `PR #${pr}, ${f.opened}: https://github.com/${s.repo}/pull/${pr} ${f.mark}`;
    const did = []; const asks = []; let failed = null;
    if (s.comment !== 'yes') asks.push(`config §3 ${s.commentRow} is "${s.comment}": post the PR link with desk-jira comment ${t.key} "${body}"`);
    else {
      const r = yield { type: 'post-once', key: t.key, mark: f.mark, body };
      if (!r?.ok) failed = r?.read === false ? `its comments could not be read (${r?.out})` : `the PR-link comment was refused (${r?.out})`;
      else if (r.posted) did.push(`commented the link to PR #${pr}`);
    }
    if (!failed && f.target && !isNone(f.target)) {
      // With the row not yes the move is the person's whatever the status, so it is not read first.
      const st = s.move === 'yes' ? yield { type: 'status', key: t.key } : { ok: true, status: null };
      if (!st?.ok || (s.move === 'yes' && !st.status)) failed = `its status could not be read (${st?.out})`;
      else if (s.move !== 'yes' || (!same(st.status, f.target) && !same(st.status, s.done) && !(s.review && same(st.status, s.review)))) {
        const m = yield* moveToReview({ key: t.key, from: st.status, review: f.target, move: s.move, moveRow: s.moveRow });
        if (m.did) did.push(m.did); else if (m.ask) asks.push(m.ask); else if (m.failed) failed = m.failed;
      }
    }
    if (failed) { yield say(t.key, 'failed', `${t.key}: ${f.what} #${pr}'s tracker steps not all made, ${failed}: tried again next pass`); continue; }
    yield set(t.key, `tracker_steps=${s.now}`);
    if (did.length) yield say(t.key, 'advanced', `${t.key} ${f.what} #${pr} → tracker: ${did.join(', and ')}`);
    for (const a of asks) yield waitOn(t.key, 'step',`${t.key}: ${f.what} #${pr}'s tracker step is yours: ${a}`);
  }
}
