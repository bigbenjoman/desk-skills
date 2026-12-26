// A merged tracker ticket's Done step, as a decision. Every merge queue.mjs merged records is marked
// tracker_done=due, whoever made it: the merge driver, a session relaying the merge line, a hand merge or
// GitHub's auto-merge, whether the pass read it on GitHub or a session recorded it. Where the merge driver
// already moved the ticket (merge-driver.sh close_merged) the status reads Done and nothing more is done;
// where it did not (a row that is not yes, a read that failed), this step makes the Done step: the
// ticket goes to §4 Done state under §3 jira-close-own-merged, by the transition whose target is that state, once no other PR on the key is still open (until then it stays
// due, so the pass that finds the last one merged moves it), with one comment naming the PR and its merge
// commit under §3 jira-comment (posted once: its marker is looked for first), and its status read back.
// A ticket in §4 Done state, moved or already there, has its linked GitHub issues closed as the driver's
// close_issues closes them (linked-issues.mjs). What the pass may not or cannot do (a row that is
// not yes, no transition leading to the state) goes to needs-you as one item naming the transition, and
// the comment with it where that is not made either. A failed read or write leaves the ticket due, so the
// next pass tries again. A generator run by runSteps: each read and write is an action.
// A move §4 Done when holds is not made here but handed to its own step (pass/done-when.mjs): one the
// merge driver held (done_when=due), and, merged outside the driver, a batch child's before its promotion
// and any where Done when is production (or unread). Its tracker_done is cleared and done_when set due.
// A ticket whose worker finished with no PR, naming the PR or commit that already fixed it
// (already_fixed, pass/advance.mjs from the DONE marker), owes the same step while it reads done: moved
// under §3 jira-close, whatever §4 Done when says, once that fix is read on the default branch, with the
// comment naming it. A fix not there, or one that could not be made out, moves nothing and is put to the person once.
//
// The snapshot:
//   tickets      the queue's tickets, by key
//   dry          a dry run: say what it would do, change nothing
//   tracker      a Set of the keys the tracker holds (empty off Jira)
//   repo         owner/name, for the PR's URL
//   comment      §3 jira-comment's setting, and commentRow its key; close and closeRow for jira-close-own-merged,
//                fixClose and fixCloseRow for jira-close, move and moveRow for jira-transition
//   done         §4 Done state ('' unset, or none); review and inProgress §4 Review and In-progress state
//   now          the time, as an ISO string
//   mode         §4 Done when as done-when.mjs doneWhen reads it, 'merge' or 'production', or 'unread'
//   child        whether the batch merges into a base other than the default branch
//
// Actions, beside set and report, with what their handlers give back:
//   { type: 'status', key }                  → { ok, status, category, out }: the ticket's status name and category
//   { type: 'open-prs', key, pr }            → { ok, prs: [n], out }: the PRs open on the key but pr
//   { type: 'transitions', key }             → { ok, list: [{ id, to }], out }
//   { type: 'transition', key, id }          → { ok, out }
//   { type: 'post-once', key, mark, body }   → { ok, posted, read, out }
//   { type: 'fix-on-default', key, fix }     → { ok, on, commit, why, out }: whether fix is on the default branch (fixOnDefault)
//   { type: 'close-issues', key }           close the GitHub issues its web links name (linked-issues.mjs)
//   { type: 'ask', key, text }               put text on needs-you as one item (asks.mjs), and say so
//   { type: 'out', line }                    a line of the pass's output
import { set, say, waitOn, stepOn, sameState as same, transitionTo } from './shared.mjs';
import { isNone } from '../desk-env.mjs';
import { adoptedMove } from './review-move.mjs';

export const doneMark = (key, pr) => `(${key}/desk-autopilot merged PR #${pr})`;
export const fixedMark = (key, by) => `(${key}/desk-autopilot already fixed by ${by})`;
// A line for the pass's output: this step runs after the report's opening lists are printed.
const line = (text) => ({ type: 'out', line: text });

// Whether `fix` ({ pr } or { commit }, harvest.mjs alreadyFixedIn) is on origin's default `branch`, by the
// PR's status (`readPr`, pass.mjs readPrStatus) and `git(...args)` -> { ok, code, out }.
//   -> { ok: true, on, commit, why }: `why` where it is not; { ok: false, out } unread
export function fixOnDefault(fix, { readPr, git, branch }) {
  let commit = fix.commit ?? null;
  if (fix.pr != null) {
    let gone = null, out = 'GitHub gave no status for it';
    const pr = readPr(fix.pr, { gone: (w) => { gone = w; }, unread: (w) => { out = w; }, failed: (w) => { out = w; } });
    if (!pr) return gone || /Could not resolve to a PullRequest/i.test(out) ? { ok: true, on: false, why: `GitHub has no PR #${fix.pr}` } : { ok: false, out };
    if (pr.state !== 'MERGED') return { ok: true, on: false, why: `PR #${fix.pr} is ${String(pr.state).toLowerCase()}, not merged` };
    commit = pr.merge_commit;
    if (pr.base === branch) return { ok: true, on: true, commit };
    if (!commit) return { ok: false, out: `PR #${fix.pr}'s merge commit was not given` };
  }
  const f = git('fetch', '-q', 'origin', branch);
  if (!f.ok) return { ok: false, out: f.out };
  const r = git('merge-base', '--is-ancestor', commit, `origin/${branch}`);
  if (r.ok) return { ok: true, on: true, commit };
  // 1: not an ancestor. 128: no such commit, though the branch was just fetched.
  return [1, 128].includes(r.code) ? { ok: true, on: false, why: `commit ${commit.slice(0, 12)} is not on ${branch}` } : { ok: false, out: r.out };
}

export function* decideTrackerDone(s) {
  for (const t of Object.values(s.tickets)) {
    if (t.tracker_done !== 'due') continue;
    const fix = t.already_fixed ?? null;
    // Parked since it finished (on a link not made, say): owed until it is done again, or requeued.
    if (fix && t.state !== 'done') continue;
    const pr = fix ? fix.pr ?? null : t.merge?.pr ?? t.result?.pr ?? null;
    const by = fix?.commit ? `commit ${fix.commit.slice(0, 12)}` : `PR #${pr}`;
    // What finished the ticket (`said` as an ask opens), the step it owes as a failed read names it, and the §3 row it closes under.
    const what = fix ? `already fixed by ${by}` : `PR #${pr} merged`;
    const said = fix ? `${t.key} was ${what}` : what;
    const step = fix ? `its close as ${what}` : `merged PR #${pr}'s Done step`;
    const [close, closeRow] = fix ? [s.fixClose, s.fixCloseRow] : [s.close, s.closeRow];
    const held = !fix && (t.done_when === 'due' || s.mode === 'production' || s.mode === 'unread' || !!s.child);
    if (s.dry) { yield line(`${t.key} tracker Done step (dry run): ${held ? 'would leave its Done move to the Done when step' : 'would move it to §4 Done state'}, ${fix ? what : `PR #${pr} having merged`}`); continue; }
    if (!s.tracker.has(t.key) || (pr == null && !fix)) { yield set(t.key, 'tracker_done=none'); continue; }
    if (fix && fix.pr == null && !fix.commit) {
      yield set(t.key, `tracker_done=${s.now}`);
      yield { type: 'ask', key: t.key, text: `${t.key} finished with no PR as already fixed, but its worker named no PR or commit desk can read (${JSON.stringify(fix.unread ?? null)}), so it is not moved: check what fixed it, then close it with desk-jira transition ${t.key} <the transition to ${s.done || 'Done'}>, or requeue it with queue.mjs requeue ${t.key}` };
      continue;
    }
    if (!s.done || isNone(s.done) || /^TODO/i.test(s.done)) {
      yield set(t.key, 'tracker_done=none');
      yield waitOn(t.key, 'step', `${t.key}: ${what}, but config §4 Done state is not set, so the ticket is not moved: run /desk-setup`);
      continue;
    }
    if (held) {
      const why = s.child ? 'a batch child, Done once its promotion merges' : s.mode === 'production' ? 'config §4 Done when is production'
        : t.done_when === 'due' ? 'held by the merge driver' : 'config §4 Done when could not be read';
      // A held adopted ticket still had no worker's Stage 8, so it goes to §4 Review state while it waits.
      if (t.adopted) {
        const a = yield* adoptedMove({ key: t.key, pr, review: s.review, done: s.done, inProgress: s.inProgress, move: s.move, moveRow: s.moveRow });
        for (const l of a.lines) if (!/^adopted, already /.test(l)) yield line(`${t.key} PR #${pr} merged: ${l}`);
        for (const text of a.asks) yield { type: 'ask', key: t.key, text };
      }
      yield set(t.key, 'tracker_done=none', ...(t.done_when === 'due' ? [] : ['done_when=due']));
      yield line(`${t.key}: PR #${pr} merged, its Done move left to the Done when step (${why})`);
      continue;
    }
    let st = yield { type: 'status', key: t.key };
    if (!st?.ok || !st.status) { yield say(t.key, 'failed', `${t.key}: ${step} not made, its status could not be read (${st?.out}): tried again next pass`); continue; }
    if (same(st.status, s.done)) {
      yield set(t.key, `tracker_done=${s.now}`);
      yield line(`${t.key}: ${what}, already ${st.status}`);
      yield { type: 'close-issues', key: t.key };
      continue;
    }
    const open = yield { type: 'open-prs', key: t.key, pr };
    if (!open?.ok) { yield say(t.key, 'failed', `${t.key}: ${step} not made, the PRs open on the key could not be listed (${open?.out}): tried again next pass`); continue; }
    // A PR adopted with its ticket had no worker's Stage 8 to move it to §4 Review state, and a merge the
    // driver did not confirm had no driver wrap-up either: where this step will not close it, it is moved
    // there now (pass/review-move.mjs adoptedMove, as merge-driver.sh adopted_move makes it).
    if (!fix && t.adopted && !(s.close === 'yes' && !open.prs.length)) {
      const a = yield* adoptedMove({ key: t.key, pr, review: s.review, done: s.done, inProgress: s.inProgress, move: s.move, moveRow: s.moveRow, st });
      for (const l of a.lines) if (!/^adopted, already /.test(l)) yield line(`${t.key} PR #${pr} merged: ${l}`);
      for (const text of a.asks) yield { type: 'ask', key: t.key, text };
      if (a.status) st = { ...st, status: a.status };
    }
    if (open.prs.length) {
      yield line(`${t.key}: ${what}, left in ${st.status}: ${open.prs.map((n) => `#${n}`).join(' ')} still open on the key`);
      continue;
    }
    const at = fix ? yield { type: 'fix-on-default', key: t.key, fix } : null;
    if (fix && !at?.ok) { yield say(t.key, 'failed', `${t.key}: ${step} not made, whether ${by} is on the default branch could not be read (${at?.out}): tried again next pass`); continue; }
    if (fix && !at.on) {
      yield set(t.key, `tracker_done=${s.now}`);
      yield { type: 'ask', key: t.key, text: `${t.key} finished with no PR as ${what}, but ${at.why}, so it is still ${st.status}: check what fixed it, then close it with desk-jira transition ${t.key} <the transition to ${s.done}>, or requeue it with queue.mjs requeue ${t.key}` };
      continue;
    }
    const sha = fix ? at.commit : t.pr_status?.pr === pr ? t.pr_status.merge_commit ?? null : null;
    const url = `https://github.com/${s.repo}/${fix?.commit ? `commit/${fix.commit}` : `pull/${pr}`}`;
    const mark = fix ? fixedMark(t.key, by) : doneMark(t.key, pr);
    const body = `${fix ? `Already fixed by ${by}` : what}: ${url}${fix?.commit ? '' : `, merge commit ${sha ?? '(not read)'}`}. Moved to ${s.done}. ${mark}`;
    const byHand = `move it to ${s.done} with desk-jira transition ${t.key} <the transition to ${s.done}> (desk-jira transitions ${t.key} lists them)`;
    const commentAsk = `then post desk-jira comment ${t.key} "${body}"`;
    let ask = null;
    if (close !== 'yes') ask = `config §3 ${closeRow} is "${close}": ${byHand}`;
    else {
      const list = yield { type: 'transitions', key: t.key };
      if (!list?.ok) { yield say(t.key, 'failed', `${t.key}: ${step} not made, its transitions could not be read (${list?.out}): tried again next pass`); continue; }
      const to = transitionTo(list.list, s.done);
      if (!to) ask = `no transition from ${st.status} leads to ${s.done}: ${byHand}`;
      else {
        let commented = false;
        if (s.comment === 'yes') {
          const c = yield { type: 'post-once', key: t.key, mark, body };
          if (!c?.ok) { yield say(t.key, 'failed', `${t.key}: ${step} not made, ${c?.read === false ? `its comments could not be read (${c?.out})` : `the comment was refused (${c?.out})`}: tried again next pass`); continue; }
          commented = true;
        }
        const r = yield { type: 'transition', key: t.key, id: to.id };
        if (!r?.ok) { yield say(t.key, 'failed', `${t.key}: ${fix ? step : `merged PR #${pr}'s move to ${s.done}`} was refused (${r?.out}): tried again next pass`); continue; }
        yield set(t.key, `tracker_done=${s.now}`);
        const back = yield { type: 'status', key: t.key };
        if (!back?.ok || !same(back.status, s.done)) {
          yield stepOn(t.key, `${t.key}: ${what} and its move to ${s.done} was sent, but it reads ${back?.status || 'unreadable'}: check it by hand`);
          continue;
        }
        yield line(`${t.key} ${what} → tracker: moved it from ${st.status} to ${s.done}${commented ? `, and commented ${fix ? 'what fixed it' : 'the PR and merge commit'}` : ''} (§3 ${closeRow})`);
        yield { type: 'close-issues', key: t.key };
        if (!commented) yield { type: 'ask', key: t.key, text: `${said} and ${t.key} is ${s.done}, but config §3 ${s.commentRow} is "${s.comment}": post desk-jira comment ${t.key} "${body}"` };
        continue;
      }
    }
    yield set(t.key, `tracker_done=${s.now}`);
    yield { type: 'ask', key: t.key, text: `${said}, and ${t.key} is still ${st.status}: ${ask}, ${commentAsk}` };
  }
}
