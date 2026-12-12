// A ticket's own open PR in conflict with its base or red, wherever the queue left the ticket (DS-1515).
//
// The PR status, undraft and fix-try steps read only a done ticket's recorded PR (result.pr). A PR the
// ticket never recorded (done with result.pr empty), or one whose ticket sits triaged to resume, or
// parked, past the stage that opened it, got no conflict or check fix try however long it stayed red. So the PR status step
// (pass/pr-status.mjs) first finds each such ticket's own open PR (its recorded one, else the one open PR
// naming it on its branch, recoveries.mjs ownOpenNaming) and reads it; one in conflict or red is recorded
// done on it (batch-state.mjs doneOnPr), as queue.mjs finish and a hand handback record one, so that
// step lists it and the same pass's fix tries take it (adoptOwnPr). A running ticket waits for its
// worker to end. A park is cleared with it, its question kept on needs-you; a hold, a spine or feature
// plan park, a park an interactive session claimed and a Stage 7 conflict park (fix-tries.mjs
// resumeConflict) are left as they are.
//
// Each PR read keeps `red_since` on its status (withRedSince): when it was first read in conflict or red
// since it last read clean and green. needs-you lists a P0 or P1 ticket's PR that has stayed so for
// STUCK_MS with no fix try under way (stuckPrItems), naming the PR, its state and its last fix try.
import {
  doneOnPr,
  isHeld,
  ownPr,
  planPark,
  prStatusOf,
  spinePark,
} from '../batch-state.mjs';
import { priorityOf } from '../candidates.mjs';
import { repoConfigValues } from '../desk-env.mjs';
import {
  prInConflict,
  stageSevenConflictPark,
} from '../fix-tries.mjs';
import { evaluateGate } from '../gate.mjs';
import { ownOpenNaming } from '../recoveries.mjs';
import { priorityRank } from '../spawn-order.mjs';
import { notOwnPr } from './shared.mjs';

const STUCK_PR = 'stuck-pr';
const STUCK_MS = 2 * 60 * 60 * 1000;
// The stage a ticket's PR is opened at: a triaged or parked ticket before it has none of its own yet.
const PR_STAGE = 7;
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

// Status `s` with `red_since`: kept from `was` (the ticket's last pr_status) on the same PR, else the
// time of this read, while it needs a fix try, and `red_why`, stuckWhy's reason at this read; both
// dropped once it does not.
export function withRedSince(s, was, gate) {
  if (!s || s.state !== 'OPEN') return s;
  const { red_since: _, red_why: __, ...rest } = s;
  const why = stuckWhy(s, gate);
  if (!why) return rest;
  const kept = was && Number(was.pr) === Number(s.pr) && was.red_since ? was.red_since : null;
  return { ...rest, red_since: kept ?? s.at ?? new Date().toISOString(), red_why: why };
}

// Whether ticket `t` may have its own open PR recorded on it here: not merged, no worker or fix try
// under way, and either done with no PR recorded, triaged to resume past the stage that opens it (a
// pending handoff there, as fix-tries.mjs resumesAtSeven reads one), or parked past it on a park no
// person or session holds. A triaged ticket's own `stage` is its last worker's, which a requeue
// (--fresh too) and a handback (to Stage 4b) leave as it was, so it never counts.
function unrecordedFor(t) {
  if (!t || t.merged_at || tryUnderWay(t)) return false;
  if (t.state === 'done') return t.result?.pr == null && !t.adopted;
  if (t.state === 'triaged') return t.handoff === 'pending' && parseInt(String(t.handoff_stage ?? ''), 10) >= PR_STAGE;
  if (stageOf(t) < PR_STAGE) return false;
  return t.state === 'parked' && !isHeld(t) && !spinePark(t) && !planPark(t) && !t.park?.claim?.session && !stageSevenConflictPark(t);
}

// Ticket `t` of PR status snapshot `s`, done on its own open PR where unrecordedFor lets it be and that
// PR needs a fix try: run by pass/pr-status.mjs decidePrStatus before it reads the ticket's PR, with its
// `read(t, n)` (a generator, the PR's status or null). `s.openPrs()` is the pass's open-PR list, or null
// unread; `s.gate`, `s.base`, `s.logins` and `s.dry` are as decidePrStatus has them. The `adopt` action
// carries `record`, what `fields` set, for the handler to put on the ticket the steps after it read.
export function* adoptOwnPr(t, s, read) {
  if (!unrecordedFor(t)) return;
  const prs = s.openPrs?.() ?? null;
  if (!Array.isArray(prs)) return;
  const n = Number(ownPr(t) ?? ownOpenNaming(prs, t.key, t.branch));
  const p = prs.find((x) => Number(x?.number) === n);
  if (!p || p.isCrossRepository || (s.base && p.baseRefName !== s.base)) return;
  const st = yield* read(t, n);
  if (!st?.state || notOwnPr(t, st, s.logins)) return;
  const why = stuckWhy(st, s.gate);
  if (!why) return;
  const was = t.state === 'done' ? 'done with no PR recorded' : t.state === 'triaged' ? `triaged to resume at Stage ${t.handoff_stage}` : `parked at Stage ${stageOf(t)}`;
  yield { type: 'out', line: `PR status: ${t.key}'s own PR #${n} is ${why}, and the ticket was ${was}: ${s.dry ? 'would record' : 'recorded'} it done on #${n}, so its fix tries take the PR this pass` };
  if (s.dry) return;
  const draft = st.isDraft === true, summary = `PR #${n}: recorded by the pass, ${why} while the ticket was ${was}`;
  const branch = t.branch || !st.branch ? {} : { branch: st.branch };
  const park = t.state === 'parked' ? String(t.park?.question ?? '').split('\n')[0] : '';
  yield { type: 'adopt', key: t.key, pr: n,
    fields: [...doneOnPr(n, { draft, summary }), ...(branch.branch ? [`branch=${branch.branch}`] : [])],
    record: { state: 'done', park: null, handoff_stage: null, result: { ...(t.result ?? {}), pr: n, summary }, ...(draft ? { draft_pr: n } : {}), ...branch },
    ask: park ? `${t.key} was parked on "${park}" when the pass recorded it done on its PR #${n} for a fix try (${why}), which cleared the park: answer it here if it still stands` : null };
}

// ---- needs-you: a P0 or P1 ticket's PR stuck in conflict or red ------------------------------------
// A ticket whose tracker priority (its triage record's `priority`) is one of the two highest of §4
// Priority (P0 and P1 where it lists those; Jira's Highest and High where it lists none), whose open PR's
// status has read in conflict or red for STUCK_MS (`red_since`) with no worker or fix try under way, is
// one item, `stuck-pr:<KEY>`, naming the PR, its state and its last fix try. done records nothing: the
// item goes once the PR reads clean and green, or a fix try is under way.
const URGENT_RANKS = 2;
const orderIn = (r) => { try { return priorityOf(repoConfigValues(r.slug, 'jira-priority')).order; } catch { return priorityOf([]).order; } };
const urgent = (rec, order) => priorityRank(rec, order) < Math.min(URGENT_RANKS, order.length);
const minute = (ms) => new Date(ms).toISOString().replace(/:\d\d\.\d{3}Z$/, 'Z');
const stateOf = (st) => (prInConflict(st) ? `${st.mergeState ?? st.mergeable}, in conflict with its base,` : st.red_why ?? 'red on its gate');
function lastTry(t) {
  const x = [...(t.fix_tries ?? []), ...(t.fix ? [t.fix] : [])].filter((f) => f?.at).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (!x) return 'it has had no fix try';
  const end = x.ended ?? (x.finished ? `its worker finished at ${minute(Date.parse(x.finished))}` : null);
  return `its last fix try was a ${x.kind ?? 'fix'} try at ${minute(Date.parse(x.at))}${x.what ? ` (${x.what})` : ''}${end ? `, and ${end}` : ''}`;
}

// The items for `batches` (needs-you's batch reads), `triageOf(batch, key)` its triage record reader and
// `orderOf(batch)` its repo's §4 Priority values in lower case, highest first (candidates.mjs priorityOf).
export const stuckPrItems = (batches, triageOf, now = Date.now(), orderOf = orderIn) => batches.filter((b) => !b.error && b.q).flatMap((r) => Object.values(r.q.tickets ?? {}).flatMap((t) => {
  const st = prStatusOf(t), since = Date.parse(st?.red_since ?? '');
  if (t.merged_at || st?.state !== 'OPEN' || !(now - since >= STUCK_MS) || tryUnderWay(t)) return [];
  const rec = triageOf(r, t.key);
  if (!urgent(rec, orderOf(r))) return [];
  const need = `${t.key} (${String(rec.priority).trim()}) has its PR #${st.pr} ${stateOf(st)} since ${minute(since)}, with no fix try under way; ${lastTry(t)}. Fix the PR, or send it a fix try: queue.mjs handback ${t.key} "<what to fix>"`;
  return [{ r, dir: r.stateDir, t: { key: `${STUCK_PR}:${t.key}` }, item: { kind: STUCK_PR, repoLevel: true, ticket: t.key, pr: Number(st.pr), need,
    actions: [['done', null, 'records nothing: the next pass reads the PR again, and this item goes once it reads clean and green or a fix try is under way'], ['not-now']],
    doneSays: `noted: the next pass reads PR #${st.pr} again, and this item goes once it reads clean and green or a fix try is under way; done records nothing.`,
    since } }];
}));
