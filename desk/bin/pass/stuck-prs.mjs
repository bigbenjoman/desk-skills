// A ticket's own open PR in conflict with its base or red, wherever the queue left the ticket (DS-1515).
//
// The PR status, undraft and fix-try steps read only a done ticket's recorded PR (result.pr). A PR the
// ticket never recorded (done with result.pr empty, or on a recorded PR since closed), or one whose
// ticket sits queued, triaged, failed or parked, got no conflict or check fix try however long it stayed
// red. So the PR status step (pass/pr-status.mjs) first finds each such ticket's own open PR (ownOpenOf:
// its recorded one, else the one open PR whose title or head branch names it, on its branch where it has
// one) and reads it; one in conflict or red is recorded done on it (batch-state.mjs doneOnPr), as
// queue.mjs finish and a hand handback record one, so that step lists it and the same pass's fix tries
// take it (adoptOwnPr). A park is cleared with it, its question kept on needs-you until that PR merges
// (dropMergedAsks). A triaged ticket
// handed to a worker at Stage 4b or later whose own PR is green with a clean verdict at its head is
// recorded done on it too, so it reaches the merge without a worker slot (routeOf, readyToMerge).
//
// Some tickets have their PR read but are left as they are (routeOf): a running ticket or one with a fix
// try under way (its worker takes the PR); a triaged ticket requeued --fresh, or handed back to a worker
// starting before Stage 7 (the person sent it to that worker); a Stage 7 conflict park while its PR is in
// conflict (fix-tries.mjs resumeConflict sends that try); and a park a person or session holds (a hold, a
// spine or feature plan park, a claimed park, one left in a finished batch, one whose exact write awaits
// approval). Their PR's read is kept on the ticket as `stuck_pr`, so needs-you still sees it stuck.
//
// Each PR read keeps `red_since` on its status (withRedSince): when it was first read in conflict or red
// since it last read clean and green. needs-you lists a P0 or P1 ticket's PR that has stayed so for
// STUCK_MS with no fix try under way, and one a person's hold keeps from its fix try whatever its
// priority (stuckPrItems), naming the PR, its state and its last fix try.
import { dropAsks, readAsks } from '../asks.mjs';
import {
  approveOf,
  doneOnPr,
  holdsKept,
  leftPark,
  ownPr,
  planPark,
  prStatusOf,
  spinePark,
} from '../batch-state.mjs';
import { heldByPromotion } from '../base-fix.mjs';
import { priorityOf } from '../candidates.mjs';
import { repoConfigValues } from '../desk-env.mjs';
import {
  prInConflict,
  stageSevenConflictPark,
} from '../fix-tries.mjs';
import { evaluateGate } from '../gate.mjs';
import { clearPutOff, readRegister } from '../not-now.mjs';
import { owesReopen } from '../queue-store.mjs';
import { prNames } from '../recoveries.mjs';
import { priorityRank } from '../spawn-order.mjs';
import { cleanAtHead } from '../undraft.mjs';
import {
  PR_STAGE,
  notOwnPr,
  stoppedShortPark,
} from './shared.mjs';

export const STUCK_PR = 'stuck-pr';
const STUCK_MS = 2 * 60 * 60 * 1000;
const stageOf = (t) => Math.max(...[t?.stage, t?.handoff_stage].map((x) => parseInt(String(x ?? ''), 10)).filter(Number.isFinite), 0);
const tryUnderWay = (t) => t?.state === 'running' || !!(t?.fix && !t.fix.finished);

// Why PR status `s` needs a fix try: in conflict with its base, or red on its gate (`gate`, §4 Required
// and Advisory checks, as fix-tries.mjs needsFixNow reads it), or null for one open and neither.
function stuckWhy(s, gate) {
  if (s?.state !== 'OPEN' || !s.head) return null;
  if (prInConflict(s)) return 'in conflict with its base';
  const g = evaluateGate(s.checks ?? [], { required: gate?.required ?? [], advisory: gate?.advisory ?? [] });
  if (g.state !== 'fail') return null;
  const names = [...new Set(g.failing.map((c) => c.name))];
  return `red on ${names.map((n) => `"${n}"`).join(', ')}`;
}

// The status ticket `t` keeps for PR #n, its recorded one's (pr_status) or the one read while it was not
// done (stuck_pr), or null: what withRedSince carries `red_since` from.
export const keptStatus = (t, n) => [t?.pr_status, t?.stuck_pr].find((x) => x && Number(x.pr) === Number(n)) ?? null;

// Status `s` with `red_since`: kept from `was` (the ticket's kept status, keptStatus) on the same PR, else
// the time of this read, while it needs a fix try, and `red_why`, stuckWhy's reason at this read; both
// dropped once it does not.
export function withRedSince(s, was, gate) {
  if (!s || s.state !== 'OPEN') return s;
  const { red_since: _, red_why: __, ...rest } = s;
  const why = stuckWhy(s, gate);
  if (!why) return rest;
  const kept = was && Number(was.pr) === Number(s.pr) && was.red_since ? was.red_since : null;
  return { ...rest, red_since: kept ?? s.at ?? new Date().toISOString(), red_why: why };
}

// Why ticket `t`, parked, is held by a person or a session, so the pass records nothing on it, or null.
function heldWhy(t) {
  if (t.park?.claim?.session) return `parked on a park session ${t.park.claim.session} claimed`;
  if (leftPark(t)) return 'left in a finished batch, which only a person moves';
  if (spinePark(t)) return `parked on its spine's ${spinePark(t)}`;
  if (planPark(t)) return 'parked on its feature plan';
  if (holdsKept(t)) return 'held';
  if (approveOf(t)) return 'parked on a write awaiting approval';
  return null;
}

// A done ticket's recorded PR, closed unmerged and owed no reopen: its open PR naming it is another.
const closedRecorded = (t) => t.result?.pr != null && Number(t.pr_status?.pr) === Number(t.result.pr) && t.pr_status.state === 'CLOSED' && !owesReopen(t) && !t.closed_superseded;

// How the pass takes ticket `t`'s own open PR: { adopt: true } records the ticket done on it when it
// needs a fix try (and for a Stage 7 conflict park, `conflict: true`, only when it is red but not in
// conflict, which resumeConflict leaves); { left } only keeps its read (stuck_pr), naming why the pass
// sends it no fix try, with `held` when a person or session holds it; null reads nothing.
// A done ticket on its recorded PR is the PR status step's already, and a merged one finished; a running
// ticket or one with a fix try under way has a worker that takes the PR. A triaged ticket's own `stage`
// is its last worker's, which a requeue leaves as it was, so it never counts. One whose worker finished
// short of Stage 7 (pass/advance.mjs stoppedShort), parked so or sent back to resume, is left: recorded
// done on its PR, the stages it skipped would never run (DS-1641).
// A triaged ticket handed to a worker starting at Stage 4b or later gets `ready: true`: its PR, green
// with a clean review verdict at its head (readyToMerge), is recorded done on it so it goes to the merge
// without waiting for a worker slot, the undraft step's Stage 7 rules deciding whether it leaves draft.
const SENT_BACK = 'sent back to a worker that resumes the stage its last one stopped short of Stage 7 at';
const STOPPED_PARK = 'parked after its worker stopped short of Stage 7, until its park is answered';
const fromSelfReview = (stage) => { const s = String(stage ?? '').trim(), n = parseInt(s, 10); return n > 4 || /^4b$/i.test(s); };
function routeOf(t) {
  if (!t || tryUnderWay(t)) return null;
  if (t.state === 'done') return !t.adopted && !t.merged_at && (t.result?.pr == null || closedRecorded(t)) ? { adopt: true } : null;
  if (t.state === 'triaged') {
    if (t.requeued_fresh) return { left: 'requeued with --fresh to start over from Stage 0' };
    const at = parseInt(String(t.handoff_stage ?? ''), 10);
    const ready = t.handoff === 'pending' && fromSelfReview(t.handoff_stage) && !stoppedShortPark(t.prev_park?.question) ? { ready: true } : {};
    if (t.handoff === 'pending' && !(at >= PR_STAGE)) return { left: `handed to a worker that starts at Stage ${t.handoff_stage ?? '0'}`, ...ready };
    if (stoppedShortPark(t.prev_park?.question)) return { left: SENT_BACK };
    return { adopt: true, ...ready };
  }
  if (t.state === 'parked') {
    const held = heldWhy(t);
    if (held) return { left: held, held: true };
    if (stoppedShortPark(t.park?.question)) return { left: STOPPED_PARK };
    return { adopt: true, conflict: stageSevenConflictPark(t) };
  }
  return t.state === 'queued' || t.state === 'failed' ? { adopt: true } : null;
}

// Ticket `t`'s own open PR in `prs` (the pass's open-PR list) into `base`, not from a fork, or null: its
// recorded PR (ownPr) while open, else the one open PR whose title or head branch names it, among those
// on its branch where it has one (a PR on another branch is not its own: shared.mjs notOwnPr).
export function ownOpenOf(t, prs, base) {
  const open = prs.filter((p) => p && !p.isCrossRepository && Number.isFinite(Number(p.number)) && (!base || p.baseRefName === base));
  const rec = ownPr(t);
  const recorded = rec == null ? null : open.find((p) => Number(p.number) === Number(rec));
  if (recorded) return Number(recorded.number);
  const naming = open.filter(prNames(t.key)).filter((p) => !t.branch || p.headRefName === t.branch);
  return naming.length === 1 ? Number(naming[0].number) : null;
}

// What the ticket was, for the report and the park's note.
function wasOf(t) {
  if (t.state === 'done') return t.result?.pr == null ? 'done with no PR recorded' : `done on its closed PR #${t.result.pr}`;
  if (t.state === 'triaged') return t.handoff === 'pending' && t.handoff_stage ? `triaged to resume at Stage ${t.handoff_stage}` : 'triaged for a worker';
  if (t.state === 'parked') return stageOf(t) ? `parked at Stage ${stageOf(t)}` : 'parked';
  return t.state;
}

// The `stuck-pr` action keeping PR status `st` on ticket `t` as `stuck_pr` (with `left` and `held` from
// routeOf), or clearing one it holds; nothing when it already stands so.
function* keepStuck(t, st, route, s) {
  const next = st ? { ...st, left: route.left, ...(route.held ? { held: true } : {}) } : null;
  if (s.dry || (!next && t.stuck_pr == null)) return;
  yield { type: 'stuck-pr', key: t.key, status: next };
}

// Ticket `t` of PR status snapshot `s`, done on its own open PR where routeOf lets it be and that PR
// needs a fix try: run by pass/pr-status.mjs decidePrStatus before it reads the ticket's PR, with its
// `read(t, n)` (a generator, the PR's status or null). `s.openPrs()` is the pass's open-PR list, or null
// unread; `s.gate`, `s.base`, `s.logins` and `s.dry` are as decidePrStatus has them. The `adopt` action
// carries `record`, what `fields` set, for the handler to put on the ticket the steps after it read.
export function* adoptOwnPr(t, s, read) {
  const route = routeOf(t);
  if (!route) return;
  const prs = s.openPrs?.() ?? null;
  if (!Array.isArray(prs)) return;
  const n = ownOpenOf(t, prs, s.base);
  if (n == null) { yield* keepStuck(t, null, route, s); return; }
  const st = yield* read(t, n);
  if (!st?.state) return;
  if (notOwnPr(t, st, s.logins)) { yield* keepStuck(t, null, route, s); return; }
  const why = stuckWhy(st, s.gate);
  const ready = !why && route.ready && readyToMerge(st, n, s);
  if (!why && !ready) { yield* keepStuck(t, null, route, s); return; }
  if (!ready && (!route.adopt || (route.conflict && prInConflict(st)))) {
    const left = route.left ?? 'parked on a conflict at Stage 7, whose own conflict try the pass sends';
    yield* keepStuck(t, st, { ...route, left }, s);
    return;
  }
  const was = wasOf(t);
  const state = ready ? `green with a clean review verdict at its head ${st.head.slice(0, 9)}` : why;
  const so = ready ? 'so it goes to the merge without waiting for a worker slot, and the pass makes its tracker steps' : 'so its fix tries take the PR this pass';
  yield { type: 'out', line: `PR status: ${t.key}'s own PR #${n} is ${state}, and the ticket was ${was}: ${s.dry ? 'would record' : 'recorded'} it done on #${n}, ${so}` };
  if (s.dry) return;
  const draft = st.isDraft === true, summary = `PR #${n}: recorded by the pass, ${state} while the ticket was ${was}`;
  const branch = t.branch || !st.branch ? {} : { branch: st.branch };
  const park = t.state === 'parked' ? String(t.park?.question ?? '').split('\n')[0] : '';
  const answered = t.state === 'triaged' && !park ? String(t.prev_park?.question ?? '').split('\n')[0] : '';
  const purpose = ready ? 'to merge (green and clean at its head)' : `for a fix try (${why})`;
  const ask = park ? `${t.key} was parked on "${park}" when the pass recorded it done on its PR #${n} ${purpose}, which cleared the park: answer it here if it still stands`
    : answered ? `${t.key} was requeued after its park "${answered}" when the pass recorded it done on its PR #${n} ${purpose}, so no worker took up that answer: give it here if it still stands`
      : null;
  // No worker reaches its Stage 8, so the pass's tracker steps (pass/tracker-steps.mjs) make its comment and move.
  const tracker = ready ? { handoff: null, tracker_steps: 'due', tracker_by: 'pass' } : {};
  yield { type: 'adopt', key: t.key, pr: n,
    fields: [...doneOnPr(n, { draft, summary }), ...(branch.branch ? [`branch=${branch.branch}`] : []), ...(t.stuck_pr != null ? ['stuck_pr=null'] : []),
      ...Object.entries(tracker).map(([k, v]) => `${k}=${v ?? 'null'}`)],
    // pr_status is this read, for the PR status step's own read to keep its red_since (keptStatus).
    record: { state: 'done', park: null, handoff_stage: null, result: { ...(t.result ?? {}), pr: n, summary }, pr_status: st, ...(draft ? { draft_pr: n } : {}), ...branch, ...(t.stuck_pr != null ? { stuck_pr: null } : {}), ...tracker },
    ask };
}

// The PR whose merge ends ask `a`, a park's question kept by adoptOwnPr: its `pr`, else, for one raised
// before asks kept it, the PR its text names. null for any other ask.
const KEPT_ASK = /^\S+ was (?:parked on|requeued after its park) ".*" when the pass recorded it done on its PR #(\d+) .*: (?:answer|give) it here if it still stands$/;
const askPr = (a) => a?.pr ?? (Number(KEPT_ASK.exec(String(a?.text ?? ''))?.[1]) || null);

// Drops each kept question in `stateDir` whose PR has merged (`stateOf(n)`: the PR's state, null unread),
// and lifts its put-offs, which would otherwise be said again at their date. -> the report's lines
export function dropMergedAsks(stateDir, stateOf) {
  const prs = [...new Set(readAsks(stateDir).map(askPr).filter((n) => n != null))];
  const merged = new Map(prs.map((n) => [n, stateOf(n) === 'MERGED']));
  return dropAsks(stateDir, (a) => merged.get(askPr(a)) === true)
    .flatMap((a) => [`needs-you: ask ${a.id} dropped, as PR #${askPr(a)}, which its park was cleared for, has merged: "${a.text}"`, ...liftPutOffs(stateDir, `ask:${a.id}`)]);
}
function liftPutOffs(stateDir, item) {
  const reg = readRegister(stateDir);
  const off = reg.ok ? [...reg.entries].filter(([, e]) => e.ticket === item && !e.claim) : [];
  return off.flatMap(([key]) => {
    let why;
    try { const r = clearPutOff({ key }, stateDir); why = r.ok ? null : r.why; } catch (e) { why = e.message; }
    return why ? [`needs-you: the not-now on ${item} could not be lifted (${why})`] : [];
  });
}

// The head of each PR the pass read (noteCleanAt) that has a clean review verdict at it, by PR number.
const CLEAN_AT = new Map();
// Notes whether PR #n's view `v` (gh pr view, with its reviews) has `handle`'s verdict clean at its head
// under §4 Clean review verdict (`row()`); an unreadable row is not clean. -> v
export function noteCleanAt(v, n, handle, row) {
  let clean = false;
  try { clean = cleanAtHead(v?.reviews, handle, v?.headRefOid, row()); } catch { clean = false; }
  CLEAN_AT.set(Number(n), clean ? v.headRefOid : null);
  return v;
}
const cleanAtRead = (n, head) => !!head && CLEAN_AT.get(Number(n)) === head;

// Whether PR #n's status `st`, open and neither red nor in conflict (stuckWhy), is green on `s.gate` with a
// clean review verdict at its head (`s.cleanAt(n, head)`, else the pass's read of its reviews).
function readyToMerge(st, n, s) {
  if (st?.state !== 'OPEN' || !st.head || prInConflict(st)) return false;
  const g = evaluateGate(st.checks ?? [], { required: s.gate?.required ?? [], advisory: s.gate?.advisory ?? [] });
  return g.state === 'pass' && (s.cleanAt ?? cleanAtRead)(n, st.head) === true;
}

// ---- needs-you: a ticket's PR stuck in conflict or red ----------------------------------------------
// A ticket whose open PR's status (its recorded PR's, or the one kept while it was not done, stuck_pr)
// has read in conflict or red for STUCK_MS (`red_since`) with no worker or fix try under way is one item,
// `stuck-pr:<KEY>`, naming the PR, its state and its last fix try: where its tracker priority (its triage
// record's `priority`) is one of the two highest of §4 Priority (P0 and P1 where it lists those; Jira's
// Highest and High where it lists none), or whatever its priority where a person or session holds it, so
// no fix try reaches it until they let it go. done records nothing: the item goes once the PR reads clean
// and green, or a fix try is under way.
const URGENT_RANKS = 2;
const orderIn = (r) => { try { return priorityOf(repoConfigValues(r.slug, 'jira-priority')).order; } catch { return priorityOf([]).order; } };
const urgent = (rec, order) => priorityRank(rec, order) < Math.min(URGENT_RANKS, order.length);
export const minute = (ms) => new Date(ms).toISOString().replace(/:\d\d\.\d{3}Z$/, 'Z');
const stateOf = (st) => (prInConflict(st) ? `${st.mergeState ?? st.mergeable}, in conflict with its base,` : st.red_why ?? 'red on its gate');
// The status needs-you reads for ticket `t`: its recorded PR's while done on one, else stuck_pr.
const stuckStatusOf = (t) => (t.state === 'done' && t.result?.pr != null ? prStatusOf(t) : t.stuck_pr ?? null);
function lastTry(t) {
  const x = [...(t.fix_tries ?? []), ...(t.fix ? [t.fix] : [])].filter((f) => f?.at).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!x) return 'it has had no fix try';
  const end = x.ended ?? (x.finished ? `its worker finished at ${minute(Date.parse(x.finished))}` : null);
  return `its last fix try was a ${x.kind ?? 'fix'} try at ${minute(Date.parse(x.at))}${x.what ? ` (${x.what})` : ''}${end ? `, and ${end}` : ''}`;
}

// The items for `batches` (needs-you's batch reads), `triageOf(batch, key)` its triage record reader and
// `orderOf(batch)` its repo's §4 Priority values in lower case, highest first (candidates.mjs priorityOf).
export const stuckPrItems = (batches, triageOf, now = Date.now(), orderOf = orderIn) => batches.filter((b) => !b.error && b.q).flatMap((r) => Object.values(r.q.tickets ?? {}).flatMap((t) => {
  const st = stuckStatusOf(t), since = Date.parse(st?.red_since ?? '');
  if ((t.merged_at && t.state === 'done') || st?.state !== 'OPEN' || !(now - since >= STUCK_MS) || tryUnderWay(t)) return [];
  // Red only on what the batch's promotion PR has in hand, it waits on that PR's check try or its one item.
  if (!prInConflict(st) && heldByPromotion(r.q, t, evaluateGate(st.checks ?? [], { required: r.ctx?.required ?? [], advisory: r.ctx?.advisory ?? [] }).failing.map((f) => f.name))) return [];
  const rec = triageOf(r, t.key);
  if (!st.held && !urgent(rec, orderOf(r))) return [];
  const prio = String(rec?.priority ?? '').trim();
  const left = st.left ? `, and the pass sends it none while the ticket is ${st.left}` : '';
  const send = t.state === 'done' ? `send it a fix try: queue.mjs handback ${t.key} "<what to fix>"` : st.held ? `let ${t.key} go so the pass sends it a fix try` : `let its worker take it`;
  const need = `${t.key}${prio ? ` (${prio})` : ''} has its PR #${st.pr} ${stateOf(st)} since ${minute(since)}, with no fix try under way${left}; ${lastTry(t)}. Fix the PR, or ${send}`;
  return [{ r, dir: r.stateDir, t: { key: `${STUCK_PR}:${t.key}` }, item: { kind: STUCK_PR, repoLevel: true, ticket: t.key, pr: Number(st.pr), need,
    actions: [['done', null, 'records nothing: the next pass reads the PR again, and this item goes once it reads clean and green or a fix try is under way'], ['not-now']],
    doneSays: `noted: the next pass reads PR #${st.pr} again, and this item goes once it reads clean and green or a fix try is under way; done records nothing.`,
    since } }];
}));
