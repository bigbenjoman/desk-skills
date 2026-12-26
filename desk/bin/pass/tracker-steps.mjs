// A cloud ticket's tracker steps, as a decision, and a Codex-built one's. A cloud session has no tracker
// access, and a Codex worker only edits files, so once its PR shows (pass.mjs advanceCloud, or
// publishCodexPatch, sets tracker_steps=due; the PR status step too, for a ticket it records done on a
// green PR clean at its head before its worker's Stage 8: pass/stuck-prs.mjs) the pass makes the steps a local worker's Stage 8 would: the PR-link comment under §3 jira-comment (posted once: its marker is looked for first) and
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
import { set, say, stepOn, sameState as same } from './shared.mjs';
import { codedBy } from '../codex-publish.mjs';
import { isNone } from '../desk-env.mjs';
import { moveToReview } from './review-move.mjs';

export const cloudMark = (key) => `(${key}/desk-autopilot cloud PR)`;
export const codexMark = (key) => `(${key}/desk-autopilot codex PR)`;

// Whose PR it is (`tracker_by`): a cloud session's, or one the pass published from a Codex worker's patch
// (pass.mjs publishCodexPatch), which named the subscription that coded it (`codex_built`). A Codex
// ticket was never moved by a worker, so it moves to §4 In-progress state, where a Claude worker's Stage
// 2 leaves it, and then on to §4 Review state where that is set, as its Stage 8 does.
//   -> { what, mark, targets: the states it moves through in order, opened }
function flavour(t, s) {
  const given = (x) => !!x && !isNone(x);
  // One the PR status step recorded done on its green PR, clean at its head, before a worker reached
  // Stage 8 (pass/stuck-prs.mjs): the comment carries Stage 8's marker, and one already linking the PR stands for it.
  if (t.tracker_by === 'pass') {
    return { what: 'PR', mark: `${t.key}/desk-ticket`, seen: `https://github.com/${s.repo}/pull/${t.result?.pr}`, targets: [s.review].filter(given),
      opened: 'green and clean-reviewed at its head, recorded done by the pass to merge without waiting for a worker' };
  }
  if (t.tracker_by === 'codex') {
    return { what: 'Codex PR', mark: codexMark(t.key), targets: [s.inProgress, s.review].filter(given),
      opened: `opened by the desk supervisor from a patch coded by ${codedBy(t.codex_built)}` };
  }
  return { what: 'cloud PR', mark: cloudMark(t.key), targets: [s.review].filter(given), opened: 'opened by a cloud session' };
}

export function* decideTrackerSteps(s) {
  for (const t of Object.values(s.tickets)) {
    if (t.tracker_steps !== 'due') continue;
    const pr = t.result?.pr;
    const f = flavour(t, s);
    if (s.dry) { yield say(t.key, 'advanced', `${t.key} tracker steps (dry run): would comment ${f.what} #${pr} and move it to ${f.targets.join(', then ') || '§4 Review state'}`); continue; }
    if (!s.tracker.has(t.key) || pr == null) { yield set(t.key, 'tracker_steps=none'); continue; }
    const body = `PR #${pr}, ${f.opened}: https://github.com/${s.repo}/pull/${pr} ${f.mark}`;
    const did = []; const asks = []; let failed = null;
    if (s.comment !== 'yes') asks.push(`config §3 ${s.commentRow} is "${s.comment}": post the PR link with desk-jira comment ${t.key} "${body}"`);
    else {
      const r = yield { type: 'post-once', key: t.key, mark: f.seen ?? f.mark, body };
      if (!r?.ok) failed = r?.read === false ? `its comments could not be read (${r?.out})` : `the PR-link comment was refused (${r?.out})`;
      else if (r.posted) did.push(`commented the link to PR #${pr}`);
    }
    // With the row not yes the move is the person's whatever the status, so it is not read first, and
    // only the last state is put to them. Each move reads the status again; one that cannot be made
    // stops the rest.
    for (const target of s.move === 'yes' ? f.targets : f.targets.slice(-1)) {
      if (failed) break;
      const st = s.move === 'yes' ? yield { type: 'status', key: t.key } : { ok: true, status: null };
      if (!st?.ok || (s.move === 'yes' && !st.status)) { failed = `its status could not be read (${st?.out})`; break; }
      if (s.move === 'yes' && (same(st.status, target) || same(st.status, s.done) || (s.review && same(st.status, s.review)))) continue;
      const m = yield* moveToReview({ key: t.key, from: st.status, review: target, move: s.move, moveRow: s.moveRow });
      if (m.did) did.push(m.did); else if (m.ask) { asks.push(m.ask); break; } else if (m.failed) failed = m.failed;
    }
    if (failed) { yield say(t.key, 'failed', `${t.key}: ${f.what} #${pr}'s tracker steps not all made, ${failed}: tried again next pass`); continue; }
    yield set(t.key, `tracker_steps=${s.now}`);
    if (did.length) yield say(t.key, 'advanced', `${t.key} ${f.what} #${pr} → tracker: ${did.join(', and ')}`);
    for (const a of asks) yield stepOn(t.key, `${t.key}: ${f.what} #${pr}'s tracker step is to be made by hand: ${a}`);
  }
}
