// A ready PR of this batch's tickets that the merge driver neither merges nor holds. A PR is "ready" when
// it is open, out of draft, in a merge state GitHub merges (MERGEABLE) and green (`green`, the gate's read
// of its checks). Each pass reads two lists of them: every done ticket's PR status (prStatusOf), and the
// driver's own last open-PR list (`prs`, merge-driver.sh LIST_RAW, with each PR's state), each PR there
// matched to a ticket here, never by the driver's matching, so a PR the driver leaves out is still seen.
// The first pass that sees one ready at a head keeps the time in `seen` ({ <pr>: { head, since } }, kept
// in <state>/merge-driver/ready-seen.json). Once it has stayed ready for STALL_MS, it is a stall unless the
// driver accounts for it: a merge or a hold, of no head or of this one, among what the driver said of it
// (below), a loop line in the log's last LOOP_TAIL lines holding every merge (a red base, merges paused,
// the base or the PR list unreadable), or the sync try the driver asked for at this head was asked within
// STALL_MS or is running. A stall is a desk finding naming the PR and what the driver last
// said of it, and the pass wakes the driver to look again. One per PR and head.
//
// What the driver said of a PR is `said[<pr>]` ({ at, lines }), its record of the PR's lines in the last
// loop that logged one, kept whether the line reached the log or was left out as a repeat (merge-driver.sh
// said): `at` is when it last wrote one. A record older than STALL_MS is a PR the driver no longer looks
// at, so nothing in it accounts for the PR. With no record kept at all (`said` null: no driver running
// here), the driver's log, oldest first, stands in for it: its latest line naming the PR, past any
// saying only that its verdict was reused. A ready PR a loop does not try (a red base, merges paused, a
// merge first) gets a line saying so (merge-driver.sh untried), so its record stays fresh.
//
// A line saying a PR waits behind the PR first in order ("not next in order (#<front> is first)") holds
// it, and names the front: once ready PRs have waited behind one front for TURN_MS (kept in `seen` as
// `front:<n>`), the front is the stall, with `blocking` the PRs behind it. The driver passes a head over
// by then (merge-driver.sh MERGE_DRIVER_HEAD_TURN_SECS, checked once a loop), so one still in front is its fault.
import { prStatusOf, namedFirst, recordedPrs } from '../batch-state.mjs';
import { instructionFix, reviewTry } from '../fix-tries.mjs';
import { prNames } from '../recoveries.mjs';
import { finishingTry, syncTryNext } from '../spawn-order.mjs';
import { statusOfView } from './pr-status.mjs';
import { readyToStart } from './shared.mjs';
import { minute } from './stuck-prs.mjs';

export const STALL_MS = 15 * 60 * 1000;
// How long ready PRs may wait behind one PR first in order before that PR is the stall: the driver's pass-over
// age and its longest pause between loops, from the same settings it reads, with its defaults.
const secs = (v, d) => (/^[1-9][0-9]*$/.test(v ?? '') ? Number(v) : d);
export const turnMs = (env = process.env) => (secs(env.MERGE_DRIVER_HEAD_TURN_SECS, 1800) + secs(env.MERGE_DRIVER_BUSY_MAX_SECS, 600)) * 1000;
export const TURN_MS = turnMs();
// A driver line that says why a PR is not merging, or that it merged: a hold, a refusal, a wait. A check
// not green yet is one only while it runs: a merge extra check that never reports holds its PR for good.
const ACCOUNTED = /\bMERGED\b|\bHELD\b|\bNOT merged\b|\bnot merging\b|\bcould not\b|\bbacked off\b|\bwaits on\b|\bred at\b|\bnot based on\b|\bparked for a person\b|\buntil tomorrow\b|\bnot next in order \(#[0-9]+ is first\)|\bnot green yet \(pending\): .*\bis (?:queued|in_progress|waiting|pending|requested)\b/;
// The PR a line says this one waits behind.
const FRONT = /\bnot next in order \(#([0-9]+) is first\)/;
// A loop's line that holds every PR, naming none.
const LOOP_HOLD = /\bHOLDING on red\b|\bmerges paused: |\bbase unreadable on\b|\bcould not list (the open )?PRs\b|\bthe open PRs are unread this (loop|sweep)\b|\bgh is signed out\b|Z held: |\bGitHub reads are held for the budget\b/;
const LOOP_TAIL = 40;
// A loop's line that its kept verdict still stands (merge-driver.sh try_pr): it says nothing of the
// outcome, which the driver logged when it first read that verdict and leaves out as a repeat after, so
// the PR's last line in the log is the one before it.
const REUSED = /\bverdict reused at [0-9a-f]{9}\b.*\bno gate reads$/;
// The head a driver line is about ("#5 red at 1a2b3c4d5 …"): a line about another head accounts for none.
const ofHead = (line, head) => { const m = /\bat ([0-9a-f]{9})\b/.exec(line); return !m || head.startsWith(m[1]); };
const accounts = (lines, head) => lines.some((l) => ACCOUNTED.test(l) && ofHead(l, head));
// A sync try of the PR at this head that was asked within STALL_MS, or whose worker is running.
const syncing = (t, head, now) => t.base_sync?.head === head && (now - Date.parse(t.base_sync.at) < STALL_MS
  || (t.state === 'running' && finishingTry(t) && t.fix.kind === 'sync' && t.fix.head === head));

// GitHub's mergeStateStatus values a green PR merges from: CLEAN, and HAS_HOOKS and UNSTABLE (a check no
// branch rule requires is failing or pending), which GitHub merges too. BEHIND, BLOCKED, DIRTY, DRAFT and
// UNKNOWN are not ready, and are left to the driver's own holds; but UNKNOWN, which GitHub gives while it
// works the state out, keeps a PR already in `seen` at that head ready, so one such read restarts no clock.
export const MERGEABLE = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

// The ticket an open PR of the driver's list is, as merge-driver.sh prs gives it: one recording its
// number or on its branch; else one with no branch that its title or head names, or one none of whose
// recorded PRs is in the list whose key is the first of its family the PR names (namedFirst).
function ownerOf(p, tickets, listed) {
  const n = Number(p?.number);
  return tickets.find((t) => recordedPrs(t).includes(n) || (t.branch && t.branch === p.headRefName))
    ?? tickets.find((t) => (!t.branch ? prNames(t.key)(p) : !recordedPrs(t).some((x) => listed.has(x)) && namedFirst(t.key, p)));
}

// -> { seen, stalls: [{ key, pr, head, since, last, said, wakes?, stalled_at?, outcome?, blocking?, behind? }] },
// `behind` the ticket of the first PR a front holds. `tickets` the queue's, `prs` the driver's last open-PR list, of which only the PRs into `base` (the batch's) are the driver's, `said` as above, `log`
// the driver log's lines oldest first (its rotated copy, then the live one), `now` epoch ms.
export function mergeStalls({ tickets, prs = [], base = null, said = null, seen = {}, log = [], now = Date.now(), green }) {
  const next = {}, stalls = [];
  const lines = log.filter(Boolean);
  const holdingAll = lines.slice(-LOOP_TAIL).some((l) => LOOP_HOLD.test(l));
  const mergeable = (s) => MERGEABLE.has(s.mergeState) || (s.mergeState === 'UNKNOWN' && seen[s.pr]?.head === s.head);
  const ready = (s) => s && s.state === 'OPEN' && s.isDraft === false && !!s.head && mergeable(s) && green(s);
  const found = new Map();
  for (const t of tickets) {
    const s = prStatusOf(t);
    if (!t.merged_at && ready(s)) found.set(Number(s.pr), { t, s });
  }
  const list = Array.isArray(prs) ? prs : [];
  const listed = new Set(list.map((p) => Number(p?.number)));
  for (const p of list) {
    const n = Number(p?.number);
    if (!Number.isInteger(n) || found.has(n) || (base && p.baseRefName !== base)) continue;
    const t = ownerOf(p, tickets, listed);
    // A PR the pass has since read closed or merged is no longer the driver's to merge.
    if (!t || (Number(t.pr_status?.pr) === n && t.pr_status.state !== 'OPEN')) continue;
    const s = statusOfView({ ...p, state: 'OPEN' }, n);
    if (ready(s)) found.set(n, { t, s });
  }
  const fronts = new Map();
  for (const [pr, { t, s }] of found) {
    const was = seen[pr];
    const since = was?.head === s.head && Number.isFinite(was.since) ? was.since : now;
    const named = new RegExp(`#${pr}(?![0-9])`);
    const logged = lines.findLast((l) => named.test(l) && !REUSED.test(l)) ?? lines.findLast((l) => named.test(l)) ?? null;
    const rec = said?.[pr];
    const fresh = rec && Number.isFinite(rec.at) && now - rec.at < STALL_MS ? rec.lines ?? [] : [];
    const read = (said == null ? [logged].filter(Boolean) : fresh).filter((l) => ofHead(l, s.head));
    const front = Number(read.map((l) => FRONT.exec(l)?.[1]).find(Boolean));
    if (front && front !== pr) fronts.set(front, [...(fronts.get(front) ?? []), { pr, key: t.key, line: read.find((l) => FRONT.test(l)) }]);
    // A PR the driver accounts for is no stall, so what was settled of it goes: it starts afresh once the hold lifts.
    const held = holdingAll || syncing(t, s.head, now) || accounts(read, s.head);
    const kept = held ? {} : settledAt(was, s.head);
    next[pr] = { head: s.head, since, ...kept };
    if (held || now - since < STALL_MS) continue;
    // `said`: the driver's own last word on this PR, null where it has said nothing of it; `last` falls
    // back to the log's last line, whatever it is about.
    const own = rec?.lines?.at(-1) ?? logged ?? null;
    stalls.push({ key: t.key, pr, head: s.head, since, last: own ?? lines.at(-1) ?? null, said: own, ...kept });
  }
  for (const [pr, behind] of fronts) {
    const { t, s } = found.get(pr) ?? frontOf(pr, tickets, list, listed);
    const head = s?.head ?? null;
    const was = seen[`front:${pr}`];
    const since = was?.head === head && Number.isFinite(was.since) ? was.since : now;
    const kept = holdingAll ? {} : settledAt(was, head);
    next[`front:${pr}`] = { head, since, ...kept };
    if (now - since < TURN_MS || holdingAll || stalls.some((x) => x.pr === pr)) continue;
    stalls.push({ key: t?.key ?? null, pr, head: head ?? '', since, last: behind[0].line, blocking: behind.map((b) => b.pr),
      behind: behind[0].key, said: said?.[pr]?.lines?.at(-1) ?? behind[0].line, ...kept });
  }
  return { seen: next, stalls };
}
// The record of stall `x` in `seen`: a front's is apart from the PR's own as a ready one.
export const seenKey = (x) => (x.blocking ? `front:${x.pr}` : String(x.pr));
// What settleStall kept of a stall (its wakes and outcome), which stands while the head does and the driver
// gives no hold.
const settledAt = (was, head) => (was?.head === head && was.stalled_at != null
  ? { wakes: was.wakes ?? 0, stalled_at: was.stalled_at, ...(was.outcome ? { outcome: was.outcome } : {}) } : {});

// The PR first in order that ready PRs wait behind, where it is not ready itself: its ticket and status, from
// a ticket recording it, else the driver's open list. -> { t, s }, either null where unknown.
function frontOf(n, tickets, list, listed) {
  const t = tickets.find((x) => Number(prStatusOf(x)?.pr) === n) ?? tickets.find((x) => recordedPrs(x).includes(n));
  const s = t && Number(prStatusOf(t)?.pr) === n ? prStatusOf(t) : null;
  if (s?.head) return { t, s };
  const p = list.find((x) => Number(x?.number) === n);
  return { t: t ?? (p ? ownerOf(p, tickets, listed) : null), s: p?.headRefOid ? { head: p.headRefOid } : s };
}

// ---- a stall the wakes do not clear ----------------------------------------------------------------
// The driver judges a PR again only when its head, checks or merge state change, so waking it over a PR
// that has not changed only reuses its verdict. After WAKES_MAX wakes at one head the PR is read live
// instead (pass/merge-stall-run.mjs readStalled), and the "clean and green" claim is checked (failedClaims):
// a claim that fails sends the PR to a worker naming what failed, and one that holds puts the PR in Needs
// you with the driver's own last word. A stall STALL_LIMIT_MS old with neither goes to Needs you saying
// why, so none is only ever logged.
export const WAKES_MAX = 3;
export const STALL_LIMIT_MS = 24 * 60 * 60 * 1000;
// How long a head may lack a commit of its base before its green checks say nothing of the merge.
export const STALE_BASE_MS = 3 * 24 * 60 * 60 * 1000;
// The workers one PR's stalls are sent, over all its heads, before the next is the person's.
export const STALL_TRIES_MAX = 2;

// What a live read (`live`, readStalled) shows wrong with the claim that a PR is clean and green:
// [{ kind: 'base' | 'skipped' | 'review', text }], [] where it holds.
// live: { base, mergeState, lag (base-sync.mjs prBaseLag), recheck (prRecheck, or null), skipped: [the
// checks a merge needs that were skipped at the head], review: why no review stands at the head, or null }.
export function failedClaims(live, now = Date.now()) {
  const out = [];
  const { base, lag, recheck } = live;
  const days = lag?.result === 'behind' ? Math.floor((now - lag.since) / 86_400_000) : 0;
  if (lag?.result === 'behind' && now - lag.since >= STALE_BASE_MS) out.push({ kind: 'base', text: `its base is stale: it lacks ${lag.commits} commit(s) of ${base}, the oldest from ${days} days ago` });
  else if (recheck?.result === 'stale') out.push({ kind: 'base', text: `its base is stale: ${base} has changed ${recheck.overlap.slice(0, 3).join(', ')}${recheck.overlap.length > 3 ? ` and ${recheck.overlap.length - 3} more` : ''}, which it changes too, since its checks ran` });
  else if (live.mergeState === 'BEHIND') out.push({ kind: 'base', text: `its base is stale: GitHub reads it as behind ${base}` });
  if (live.skipped?.length) out.push({ kind: 'skipped', text: `required ${live.skipped.length === 1 ? 'check' : 'checks'} ${live.skipped.map((n) => `"${n}"`).join(', ')} ${live.skipped.length === 1 ? 'was' : 'were'} skipped at its head, not run` });
  if (live.review) out.push({ kind: 'review', text: `no review stands at its head: ${live.review}` });
  return out;
}

// What the worker is asked to do about each failed claim, in the order it does them.
const ASKS = {
  base: (base) => `Merge origin/${base} into your branch (git merge, never a rebase or a force push).`,
  skipped: () => 'Find why each skipped check did not run (a path filter, a condition, a draft\'s run) and get it to run at the head you push; where the workflow rightly skips it for this change, change nothing for it and say so.',
  review: () => 'The head you push needs a review of its own.',
};
// The try for a stalled PR's failed claims: a review try where a review is all it lacks, else a fix by
// instruction (`from` 'stall') naming each. A review try has its own cap per head (reviewTry); the other goes
// once per head and STALL_TRIES_MAX times per PR. -> { call: 'requeue', fix } | { call: 'stuck', why }
export function stallFix(t, { pr, head, base }, failed) {
  const why = failed.map((f) => f.text).join('; ');
  if (failed.every((f) => f.kind === 'review')) {
    const c = reviewTry(t, { pr, head, why, base });
    return c?.call === 'requeue' ? { ...c, fix: { ...c.fix, ready: true, held: true } } : c;
  }
  const sent = (t.fix_tries ?? []).filter((x) => x.from === 'stall' && !x.withdrawn && !x.refunded);
  if (sent.some((x) => x.head === head)) return { call: 'stuck', why: `${why}, and the worker sent for that left its head where it was` };
  if (sent.length >= STALL_TRIES_MAX) return { call: 'stuck', why: `${why}, after ${sent.length} workers sent for stalls of this PR` };
  const answer = [`The merge driver has left this PR unmerged though it read as clean and green. Read live from GitHub, ${why}.`, ...failed.map((f) => ASKS[f.kind](base))].join('\n');
  return { call: 'requeue', fix: instructionFix(t, { pr, head, ready: true, answer, from: 'stall', why }) };
}

// What a pass does with stall `x` (mergeStalls), its ticket `t` as the queue has it now (null for a front
// no ticket here has):
//   wake    the driver looks again, one more wake counted
//   queued  a worker has the ticket already
//   fix     `call` sends a worker (stallFix); the caller records the outcome once it is queued
//   listed  the PR is in Needs you, for `outcome.why`
//   unread  neither: the live read failed or no longer shows a ready PR, so the next pass reads again
// -> { act, rec: what ready-seen.json keeps ({ wakes, stalled_at, outcome? }), call?, why? }
// `read()` gives the live read, called only when it is due: { error }, { changed: what differs } or
// failedClaims's `live`.
export function settleStall(x, t, { now = Date.now(), read }) {
  const busy = finishingTry(t) || ['running', 'triaged', 'queued'].includes(t?.state);
  // The worker a stall was sent has ended and the head is where it was (a review try changes no code): the
  // driver has not looked since, so it is a new stall, woken before it is read again.
  const ended = x.outcome?.kind === 'queued' && !busy;
  const rec = ended ? { wakes: 0, stalled_at: now } : { wakes: x.wakes ?? 0, stalled_at: x.stalled_at ?? now, ...(x.outcome ? { outcome: x.outcome } : {}) };
  const at = new Date(now).toISOString();
  const list = (why) => ({ act: 'listed', rec: { ...rec, outcome: { kind: 'needs-you', why, at } } });
  const late = now - rec.stalled_at >= STALL_LIMIT_MS;
  if (rec.outcome?.kind === 'needs-you') return { act: 'listed', rec };
  if (rec.wakes < WAKES_MAX && !late) return { act: 'wake', rec: { ...rec, wakes: rec.wakes + 1 } };
  if (busy) {
    const why = finishingTry(t) ? t.fix.what ?? t.fix.kind : `its ticket is ${t.state}`;
    return { act: 'queued', why, rec: { ...rec, outcome: { kind: 'queued', why, at: rec.outcome?.at ?? at } } };
  }
  const live = read();
  const unread = live.error ? `its live read failed (${live.error})` : live.changed ? `read live, ${live.changed}${x.blocking ? '' : ', which desk\'s own copy does not show yet'}` : null;
  if (unread) return late ? list(`${unread}, for a day`) : { act: 'unread', why: unread, rec };
  const failed = failedClaims(live, now);
  if (!failed.length) return list(`read live it is clean and green, with its base current${live.reviewed ? ' and a review at its head' : ''}, and the merge driver still does not merge it${live.note ? ` (${live.note})` : ''}`);
  const why = failed.map((f) => f.text).join('; ');
  if (t?.state !== 'done') return list(`${why}, and ${t ? `its ticket is ${t.state}` : 'no ticket of this batch has it'}, so no worker is sent`);
  const call = stallFix(t, { pr: x.pr, head: x.head || live.head, base: live.base }, failed);
  if (call?.call !== 'requeue') return list(call?.why ?? why);
  // A day old and still not queued (the disk full, a requeue refused): the caller lists it if this one is not.
  return { act: 'fix', call, why, rec, late };
}
// The record of a stall whose fix the caller tried to queue: queued, or, a day old, in Needs you.
export const stallSent = (r, queued, now = Date.now()) => ({ ...r.rec, ...(queued || r.late ? { outcome: { kind: queued ? 'queued' : 'needs-you', why: queued ? r.why : `${r.why}, and no worker could be queued for it`, at: new Date(now).toISOString() } } : {}) });

// ---- needs-you: a stalled PR only the person can move ------------------------------------------------
// One item per ticket holding `merge_stall` ({ pr, head, why, said, since, at, blocking?, ticketless? }, which
// the pass sets for a stall whose outcome is Needs you and clears once the PR is no stall),
// `merge-stall:<KEY>`: why desk could not settle it and the driver's own last word on it. It goes at once
// when the PR merges, closes or gets a new head. A front no ticket has is kept on the first ticket waiting
// behind it (`ticketless`). done records nothing.
export const MERGE_STALL = 'merge-stall';
// Ticket `t`'s merge_stall while it stands, else null.
export function stallOf(t) {
  const m = t?.merge_stall, s = Number(t?.pr_status?.pr) === Number(m?.pr) ? t.pr_status : null;
  return !m?.pr || t.merged_at || (!m.ticketless && finishingTry(t)) || (s && (s.state !== 'OPEN' || (s.head && m.head && s.head !== m.head))) ? null : m;
}
export const mergeStallItems = (batches) => batches.filter((b) => !b.error && b.q).flatMap((r) => Object.values(r.q.tickets ?? {}).flatMap((t) => {
  const m = stallOf(t);
  if (!m) return [];
  const said = m.said ? `the driver's own last word on it: ${m.said}` : 'the driver has logged nothing about it';
  const whose = m.ticketless ? `PR #${m.pr}, which no ticket of this batch has,` : `${t.key}'s PR #${m.pr}`;
  const stands = m.blocking?.length ? `has been first in the merge order since ${minute(m.since)} with ${m.blocking.map((n) => `#${n}`).join(', ')} waiting behind it` : `has been ready to merge since ${minute(m.since)}`;
  return [{ r, dir: r.stateDir, t: { key: `${MERGE_STALL}:${t.key}` }, item: { kind: MERGE_STALL, repoLevel: true, ticket: t.key, pr: Number(m.pr),
    need: `${whose} ${stands} and the merge driver has not merged it: ${m.why}; ${said}. Merge it yourself, or ${m.ticketless ? 'close it' : `send it to a worker: queue.mjs handback ${t.key} "<what to fix>"`}`,
    actions: [['done', null, 'records nothing: this item goes once the PR merges, gets a new head, or the driver gives a hold for it'], ['not-now']],
    doneSays: `noted: this item goes once PR #${m.pr} merges, gets a new head, or the merge driver gives a hold for it; done records nothing.`,
    since: m.since } }];
}));

// The sync tries of the PR next to merge (spawn-order.mjs syncTryNext) that could start and have waited
// STALL_MS since the driver asked for them (`base_sync.at`): -> [{ key, pr, since, line }]. `holders` names
// what fills the slots (none where one is free); a ticket of `tickets` is said with its stage. `heldBy(t)`
// is what else holds `t`, or null. `busyBy(t)` is why this pass passed `t` over for its worktree (pass.mjs
// busyWorktree), or null: that is then the cause, and the slots, which it would not have taken, are not
// named. Such a wait accounts for its PR: it is no stall of the driver's.
export function syncWaits({ tickets, holders = [], heldBy = () => null, busyBy = () => null, now = Date.now() }) {
  const byKey = new Map(tickets.map((t) => [t.key, t]));
  const named = (h) => { const st = byKey.get(h)?.stage; return st == null ? h : `${h} (Stage ${String(st).split('/')[0]})`; };
  const slotsBy = holders.length ? `${holders.map(named).join(', ')} ${holders.length === 1 ? 'holds' : 'hold'} the slots` : null;
  return tickets.filter((t) => readyToStart(t) && syncTryNext(t)).flatMap((t) => {
    const since = Date.parse(t.base_sync.at);
    if (!(now - since >= STALL_MS)) return [];
    const held = heldBy(t);
    const busy = busyBy(t);
    const fills = busy ? null : slotsBy;
    const why = [busy && `its worktree is in use (${busy})`, fills, held].filter(Boolean).join('; ') || 'this pass did not start it';
    return [{ key: t.key, pr: t.fix.pr, since, line: `merge stall: PR #${t.fix.pr} (${t.key}) is next to merge, and its sync try has waited ${Math.floor((now - since) / 60_000)} minutes to start: ${why}${fills && !held ? '; it takes the next one free' : ''}` }];
  });
}

// The desk finding for one stall, as findings-log.mjs findingEntry takes it.
export const stallFinding = (x, mins) => (x.blocking ? {
  what: `serious: PR #${x.pr} (${x.key ?? 'no ticket'}) has been first in the merge order for ${mins} minutes, with ready PR${x.blocking.length === 1 ? '' : 's'} ${x.blocking.map((n) => `#${n}`).join(', ')} waiting behind it, and the merge driver neither merged it nor passed its turn on`,
  evidence: [`PR #${x.pr}${x.head ? ` at ${x.head.slice(0, 9)}` : ''}, first in order since ${new Date(x.since).toISOString()}`, `the driver last logged: ${x.last ?? 'nothing'}`, 'desk/bin/pass/merge-stall.mjs mergeStalls'],
  fix: 'Find why the merge driver kept the turn on this PR past MERGE_DRIVER_HEAD_TURN_SECS (merge-driver.sh next_in_order and turn_passed) and have it merge the PR or pass its turn to the next ready PR.',
} : {
  what: `serious: ready PR #${x.pr} (${x.key}) stayed clean, green and out of draft for ${mins} minutes, and the merge driver neither merged it nor logged a hold`,
  evidence: [`PR #${x.pr} at ${x.head.slice(0, 9)}, ready since ${new Date(x.since).toISOString()}`, `the driver last logged: ${x.last ?? 'nothing'}`, 'desk/bin/pass/merge-stall.mjs mergeStalls'],
  fix: 'Find why the merge driver left this PR out of its ready set (merge-driver.sh prs and try_pr) and have it merge the PR or log the hold.',
});
// How each line the pass says of a stall opens.
export const stallHead = (x, mins) => `merge stall: PR #${x.pr} (${x.key ?? 'no ticket'}) ${x.blocking
  ? `first in order for ${mins} minutes with ${x.blocking.map((n) => `#${n}`).join(', ')} waiting behind it, and no merge or new head`
  : `clean and green for ${mins} minutes with no merge and no hold from the merge driver`}`;
// What the pass says of a stall it woke the driver for, `logged` what became of its finding.
export const stallLine = (x, mins, logged) => `${stallHead(x, mins)} (${logged}); the driver last logged: ${x.last ?? 'nothing'}; woke it to look again`;
