// A red base's repair that yields to one already open. Several computers can run desk on one repo, and each
// reads a red base for itself and cuts its repair's key from the time it first read it, so two desks repair
// one failure under two branch names. Before a repair is admitted, and on each pass while one is unfinished,
// this step looks for an open PR into the base, from any account, on a repair branch of that base
// (desk-env.mjs isBaseRedKey), whose head holds the red commit or whose body names it. While one is open no
// repair is admitted here, and one waiting or running is parked: its worker is stopped with its session
// kept, so its slot frees. It goes on once that PR closes unmerged, or once the base has failed again on a
// commit that holds the PR's merge. A base gone green on that merge closes it (pass/repair-reads.mjs).
//
// A repair kept for a flaky check yields only to a PR for that failure (repair-flaky.mjs holdsRed): it goes on
// beside another failure's, and its own PR is not the earlier one there.
//
// Of two desks that each have a PR open, the later one yields to the lower-numbered, so they never wait on
// each other. A body that names the red commit counts only on a repair branch: other PRs name it to say the
// failure is not theirs.
//
// The parked row is held on a condition (batch-state.mjs untilHeld; hold-until.mjs `repair-pr`), so it is
// nobody's to act on, and keeps `wait_pr`: { pr, url, branch, author, since, stopped } (stopped: a session
// was ended for it, to be resumed).
import { runsInCloud } from './shared.mjs';
import { redRunHolds } from './repair-admit.mjs';
import { holdsRed, openRepairPr } from './repair-flaky.mjs';
import { abandonCloud } from './start-cloud.mjs';
import { UNTIL_PREFIX } from '../batch-state.mjs';
import { isBaseRedKey } from '../desk-env.mjs';
import { describeUntil, repairPrCond } from '../hold-until.mjs';
import { repairPrName } from '../queue-states.mjs';
import { everyTicket } from '../queue-store.mjs';

// The repair key PR branch `branch` ends in, for base `base`, or null.
export const repairKeyOf = (branch, base) => {
  const k = String(branch ?? '').split('/').pop();
  return isBaseRedKey(k, base) ? k : null;
};
// Whether `body` names one of commits `shas`, whole or cut to seven characters or more.
export const namesCommit = (body, shas) => (String(body ?? '').toLowerCase().match(/\b[0-9a-f]{7,40}\b/g) ?? []).some((c) => shas.some((s) => s.startsWith(c)));
// The commits red record `r` failed on.
const redShas = (r) => [...new Set([r.sha, ...(r.checks ?? []).map((c) => c?.sha)].filter(Boolean).map((s) => String(s).toLowerCase()))];

// The lowest-numbered of open PRs `prs` ({ number, head, branch, body }) that repairs red `red` and is not this
// batch's (`own`: its PR numbers and branches), or null. PR `known`, waited on already, stays one while it is
// open, however far the base has moved. contains(sha, head): whether `sha` is in `head`'s history, null unread.
export function theirRepair({ prs, red, own, known = null, contains }) {
  const shas = redShas(red);
  const mine = (p) => own.prs.has(String(p.number)) || own.branches.has(p.branch);
  return [...prs].sort((a, b) => a.number - b.number).find((p) => repairKeyOf(p.branch, red.branch) && !mine(p)
    && (p.number === known || namesCommit(p.body, shas) || shas.some((s) => contains(s, p.head) === true))) ?? null;
}

export const waitsOnPr = (t) => t?.state === 'parked' && t.wait_pr?.pr != null;
// What a row stops holding once it waits on no PR.
export const WAIT_CLEAR = ['held_until=null', 'held_reason=null', 'wait_pr=null'];
const UNDER_WAY = ['queued', 'triaged', 'running'];

// This pass's step, over red record `red` (null where the base is not red now). `deps`:
//   openPrs()          the open PRs into the base (pass.mjs readOpenPrs), or null unread
//   contains(sha, head), prState(n) -> { state, mergedAt, mergeCommit } or null unread
//   kill({ key, sid }) -> { read, left }, and stopRow(t) once the row is written
// -> the wait, { pr, url, branch, author, since, line }, or null where this repair goes on as before.
export function yieldRepair(ctx, red, deps) {
  const { dry, report, q, queue, GH_REPO, DEFAULT_BRANCH: base, shOut } = ctx;
  const qx = queue();
  const rows = Object.values(qx.tickets).filter((t) => isBaseRedKey(t.key, base) && !t.merged_at);
  const waiting = rows.filter(waitsOnPr);
  if (!red && !waiting.length) return null;
  // The rows that repair this red.
  const ours = red ? rows.filter((t) => holdsRed(t, red)) : [];
  const at = new Date().toISOString();
  const kept = qx.base_red?.branch === red?.branch && qx.base_red?.since === red?.since ? qx.base_red?.waits_on ?? null : null;
  const known = (red ? ours : waiting).find(waitsOnPr)?.wait_pr ?? kept;
  const all = Object.values(everyTicket(qx)).filter((t) => isBaseRedKey(t.key, base));
  const prs = deps.openPrs();
  const own = { prs: new Set(all.flatMap((t) => [t.result?.pr, t.draft_pr]).filter((n) => n != null).map(String)), branches: new Set(all.map((t) => t.branch).filter(Boolean)) };
  const over = (w, r) => waitOver(w, r, { prs, prState: deps.prState, holds: (merge) => redRunHolds({ shOut, repo: GH_REPO, red }, { key: `PR #${w.pr}`, result: { pr: w.pr }, pr_status: { merge_commit: merge } }).holds, base });

  let theirs = red && prs ? theirRepair({ prs, red, own, known: known?.pr ?? null, contains: deps.contains }) : null;
  let ended = null;
  if (theirs) {
    theirs = { pr: theirs.number, url: theirs.url || `https://github.com/${GH_REPO}/pull/${theirs.number}`, branch: theirs.branch, author: theirs.author ?? null, since: theirs.number === known?.pr ? known.since : at };
    // A repair here with an earlier PR open goes on, and the later one yields to it.
    const mine = ours.map((t) => prs.find((p) => p.branch === t.branch)?.number ?? openRepairPr(t)).filter((n) => n != null).map(Number);
    if (mine.some((n) => n < theirs.pr)) { ended = `this desk's own PR #${Math.min(...mine)} is the earlier one`; theirs = null; }
  } else if (known) {
    ended = over(known, red);
    if (!ended) theirs = known;
  }

  // A repair of this red goes on once the red's wait ends; one of another failure, which this red says nothing
  // of, only once its own PR closes unmerged.
  for (const t of waiting) {
    const why = ours.includes(t) ? ended : over(t.wait_pr, null);
    if (why) release(ctx, t, why);
  }
  if (!theirs) return null;
  const reason = `${repairPrName(theirs)} already repairs the red ${base}`;
  const cond = repairPrCond(GH_REPO, theirs.pr);
  for (const t of ours) {
    if (waitsOnPr(t) ? t.wait_pr.pr === theirs.pr : !UNDER_WAY.includes(t.state)) continue;
    if (dry) { report.advanced.push(`${t.key} (dry run): would park it, as ${reason}`); continue; }
    const stop = t.state === 'running' ? stopWorker(ctx, t, deps) : { ok: true };
    if (!stop.ok) { report.say('rerun', `${t.key}: ${reason}, but its own worker could not be stopped (${stop.why}): it runs on, and the next pass tries again`); continue; }
    q('park', t.key, '--kind', 'until', `${UNTIL_PREFIX}${reason} — starts by itself once ${describeUntil(cond)}`);
    q('set', t.key, `held_until=${cond.raw}`, `held_reason=${reason}`, `wait_pr=${JSON.stringify({ ...theirs, stopped: !!stop.session || !!t.wait_pr?.stopped })}`);
    if (stop.session) deps.stopRow(t);
    report.advanced.push(`${t.key}: ${reason}, so it waits on that PR${stop.said ?? ''}: ${theirs.url}`);
  }
  return { ...theirs, line: `No repair starts here while ${reason}: ${theirs.url}. One starts if that PR closes unmerged, or if ${base} fails again after it merges` };
}

// Why the wait on PR `w`, not among the open ones, is over, or null while it is not: it closed unmerged, or it
// merged and red `red` failed on a commit that holds its merge. Anything unread, or a base not red, keeps it.
function waitOver(w, red, { prs, prState, holds, base }) {
  if (prs?.some((p) => p.number === w.pr)) return null;
  const st = prState(w.pr);
  if (st?.state === 'CLOSED') return `PR #${w.pr} closed unmerged`;
  if (st?.state !== 'MERGED' || !red) return null;
  return holds(st.mergeCommit) === true ? `PR #${w.pr} merged, and ${base} failed again on a run that includes it: bring ${base} into your branch first, then fix what still fails` : null;
}

// Parked row `t` back in the queue, where its stopped session resumes, or a cloud one that ended starts anew.
function release(ctx, t, why) {
  const { dry, report, q } = ctx;
  const { pr, stopped } = t.wait_pr;
  if (dry) { report.advanced.push(`${t.key} (dry run): would let it go on, as ${why}`); return; }
  const cloud = t.cloud?.abandoned_at && t.cloud.pr_at == null && t.result?.pr == null;
  q('set', t.key, 'state=triaged', 'park=null', ...WAIT_CLEAR,
    ...(cloud ? ['cloud=null'] : []), ...(stopped && t.session_id ? ['resume=repair-pr', `resume_why=desk stopped it to wait on PR #${pr}, another desk's repair of the same red; ${why}`] : []));
  report.advanced.push(`${t.key}: ${why}, so it goes on${stopped && t.session_id ? ' in its own session' : ''}`);
}

// Running row `t`'s worker ended with its session, branch and worktree kept, or its cloud session recorded
// abandoned, as nothing here can end one. -> { ok, why?, session?, said? }
function stopWorker(ctx, t, { kill }) {
  if (runsInCloud(t) && !t.session_id) return { ok: true, said: `; ${abandonCloud(ctx, t, null)}` };
  if (!t.session_id) return { ok: false, why: 'it records no session' };
  const r = kill({ key: t.key, sid: t.session_id });
  if (!r.read) return { ok: false, why: 'its processes could not be read' };
  if (r.left.length) return { ok: false, why: `pid ${r.left.join(', ')} is still alive` };
  return { ok: true, session: true, said: '; its worker is stopped, its session kept' };
}
