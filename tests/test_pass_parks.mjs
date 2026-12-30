// suite: pass phase: parks and holds (the clears-when, person-step, date, outside and merge hold decisions)
// layer: L1
import {
  HELD_PREFIX,
  IDLE_RECHECK_MS,
  STOPPED_PREFIX,
  UNTIL_PREFIX,
  badLabelText,
  dateHeld,
  isHeld,
  parkKind,
  personStepPark,
} from '../desk/bin/batch-state.mjs';
import { noDbPark, routedOpen } from '../desk/bin/batch-state.mjs';
import {
  deciderItems,
  presort,
} from '../desk/bin/decider.mjs';
import { shownState } from '../desk/bin/desk-q.mjs';
import { parseUntil } from '../desk/bin/hold-until.mjs';
import {
  claimReleaseStands,
  decideClaimRelease,
  decideClears,
  decideDateHolds,
  decideDeferred,
  decideLapsedRestates,
  decideMergeHolds,
  decideMergeOrder,
  decideOutsideBlockers,
  decideOutsideHolds,
  decidePersonInputs,
  decidePersonSteps,
  decidePromotionWaits,
  decideUntilHolds,
} from '../desk/bin/pass/parks.mjs';
import {
  DB_READ_TRIES,
  decideDbParks,
} from '../desk/bin/pass/parks.mjs';
import { ownMerge } from '../desk/bin/pass/own-merge.mjs';
import {
  runPhase,
  runSteps,
} from '../desk/bin/pass/run-phase.mjs';
import { foreignQuestion, namesOthers } from '../desk/bin/pass/shared.mjs';
import { databaseBrief } from '../desk/bin/pass/start-local.mjs';
import {
  applySet,
  holdForCapacity,
  newPark,
} from '../desk/bin/queue-writer.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const parked = (key, clears, fields = {}) => ({ key, state: 'parked', branch: `fix/${key}`, park: { question: 'which colour?', clears_when: clears }, ...fields });
const held = (key, by, fields = {}) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: blocked by ${by}` }, held_by: by, ...fields });

// A `landed` read's answer (intake.mjs blockerTruth): its code on the base or not, with any open PRs.
function L(landed, open = [], onBase = landed) { return { landed, onBase, open }; }
// The runner with stub handlers: each read answers from `answers` (a value, or a function of the
// action), else from READS. A plain decision runs through runPhase, a generator through runSteps.
const READS = {
  'merge-park': null, check: { holds: false }, 'own-merged': { pr: null }, 'assign-back': null, 'post-once': null, 'other-merged': null, 'drop-worktree': null, 'tail-after-merge': false, write: true, requeue: { ok: true, out: '' }, 'pr-verdict': null,
  'lift-put-off': { ok: true }, 'read-blockers': { unread: [], why: '' }, triage: {}, 'epic-merged': false, 'other-repo': false, landed: L(false), 'landed-here': false, unpromoted: null, 'on-base': null, 'edge-owner': null, 'db-exists': null,
};
const WRITES = ['set', 'report', 'front', 'park', 'date-line', 'epic-line', 'wait', 'move-standing'];
function drive(decide, s, answers = {}, steps = true) {
  const handlers = Object.fromEntries([...Object.keys(READS), ...WRITES].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const run = steps ? runSteps : runPhase;
  return run({ name: 'parks', snapshot: () => s, decide, handlers, report });
}
const types = (as) => as.map((a) => a.type);
const sets = (as) => as.filter((a) => a.type === 'set').flatMap((a) => a.fields);
const lines = (as, type = 'report') => as.filter((a) => a.type === type).map((a) => a.line);
// What settles a park or moves a hold: a queue write, a requeue, a park, a front.
const SETTLES = new Set(['set', 'write', 'requeue', 'lift-put-off', 'tail-after-merge', 'park', 'front']);
const settles = (as) => as.filter((a) => SETTLES.has(a.type));

const clearsSnap = (tickets, more = {}) => ({ tickets, onBase: false, dry: false, repo: 'o/r', putOff: new Set(), ...more });
const clears = (s, answers) => drive(decideClears, s, answers);
const PR_MERGED = { kind: 'pr-merged', pr: 41 };
const BASE_CONTAINS = 'base-contains';

// ---- parks whose condition cleared ----
// AC1: a park whose clears-when check could not run gets no action that settles it.
{
  const as = clears(clearsSnap(byKey(parked('A', PR_MERGED))), { check: { error: 'gh pr view 41: HTTP 502' } });
  t('AC1 a clears-when check that could not run settles nothing', j(settles(as)), '[]');
  t('AC1 and the park is reported left as it is', j(lines(as)), j(['A: could not check "PR #41 merged" (gh pr view 41: HTTP 502): left parked']));
}
{
  const as = clears(clearsSnap(byKey(parked('A', PR_MERGED))), { check: { holds: false, note: 'still open' } });
  t('a condition not yet holding is reported as waited on, and settles nothing', j([settles(as), lines(as)]), j([[], ['A: waiting on "PR #41 merged" (still open): left parked']]));
  t('one with no note says nothing', j(clears(clearsSnap(byKey(parked('A', PR_MERGED)))).filter((a) => a.type === 'report')), '[]');
}
// DS-864 AC1: a condition that can never hold is recorded none, with why, for the person: needs-you lists it
// and desk-q shows it as needs you, no longer waiting.
{
  const ON = { kind: 'commit-on', sha: '68c709f5a', branch: 'fix/A' };
  const never = 'the branch origin/fix/A has moved to 41736d45a, which 68c709f5a does not build on, so 68c709f5a can no longer land there: the push it waits on is stale';
  const as = clears(clearsSnap(byKey(parked('A', ON))), { check: { holds: false, never } });
  t('DS-864 AC1 a stale commit-on is recorded none, its why kept on the park, and nothing requeued',
    j([types(settles(as)), sets(as)]), j([['set'], ['park.clears_when={"kind":"none"}', `park.stale=${never}`]]));
  t('DS-864 AC1 and the pass says so', j(lines(as)), j([`A: "commit 68c709f5a on origin/fix/A" can never hold (${never}): recorded as none, to wait for an answer`]));
  const before = { ...parked('A', ON), lane: 'A', park: { question: 'push 68c709f5a onto fix/A', clears_when: ON } };
  // The state desk-q reads is the one the pass's own writes leave.
  const after = structuredClone(before);
  applySet(after, sets(as));
  t('DS-864 AC4 desk-q shows it as needs you, where it showed waiting before', `${shownState({ tickets: byKey(before) }, before)} → ${shownState({ tickets: byKey(after) }, after)}`, 'waiting → needs');
}
{
  const s = clearsSnap(byKey(parked('A', PR_MERGED, { park: { question: 'which colour?', clears_when: PR_MERGED, inputs: {} } })), { putOff: new Set(['A']) });
  const as = clears(s, { check: { holds: true } });
  t('a condition that holds requeues the ticket, records what cleared it and lifts its not-now entry',
    j(types(as)), j(['merge-park', 'check', 'own-merged', 'other-merged', 'requeue', 'set', 'lift-put-off', 'report']));
  t('and says so', j(lines(as)), j(['A: "PR #41 merged" holds: requeued, its not-now entry lifted']));
  t('a dry run lifts no not-now entry', j(types(clears({ ...s, dry: true }, { check: { holds: true } }))), j(['merge-park', 'check', 'own-merged', 'other-merged', 'requeue', 'set', 'report']));
  const refused = clears(s, { check: { holds: true }, requeue: { ok: false, out: 'locked\nqueue busy' } });
  t('a refused requeue leaves it parked', j([sets(refused), lines(refused)]), j([[], ['A: "PR #41 merged" holds, but the requeue was refused (queue busy): left parked']]));
}
// DS-1149 AC2: a park on its lock that clears is requeued (requeue puts it at the front), marked as the same run's resume.
{
  const LOCK = { kind: 'lock', pool: 'test' };
  const s = clearsSnap(byKey(parked('A', LOCK, { park: { question: 'waiting for a test lock slot', clears_when: LOCK } })), { passAt: '2026-11-18T12:00:00.000Z' });
  const as = clears(s, { check: { holds: true, note: 'a slot was offered to its request' } });
  t('DS-1149 AC2 a lock park whose slot is offered is requeued and marked lock_resume',
    j([types(settles(as)), sets(as).filter((f) => f.startsWith('lock_resume='))]),
    j([['requeue', 'set', 'set'], ['lock_resume={"pool":"test","at":"2026-11-18T12:00:00.000Z"}']]));
  const waiting = clears(s, { check: { holds: false, note: 'its request waits in the queue' } });
  t('DS-1149 one whose request still waits is left parked', j(settles(waiting)), '[]');
  const refused = clears(s, { check: { holds: true }, requeue: { ok: false, out: 'queue busy' } });
  t('DS-1149 a refused requeue sets no lock_resume', j(types(settles(refused))), j(['requeue']));
  const other = clears(clearsSnap(byKey(parked('A', PR_MERGED))), { check: { holds: true } });
  t('DS-1149 any other park that clears is not marked a lock resume', sets(other).some((f) => f.startsWith('lock_resume=')), false);
}
// DS-1109 AC4: "ticket <KEY> done" holds on Jira alone. KEY Done there with a PR still open closes
// nothing: one item names the PR, and the park waits. Unread, it waits too.
{
  const DONE = { kind: 'ticket-done', ticket: 'AB-9' };
  const s = clearsSnap(byKey(parked('A', DONE)), { putOff: new Set(['A']) });
  const open = clears(s, { check: { holds: true }, landed: L(true, [57]) });
  const w = open.filter((a) => a.type === 'wait');
  t('DS-1109 AC4 a park on a ticket Done in Jira with its PR open settles nothing', j(settles(open)), '[]');
  t('DS-1109 AC4 one item names the open PR, on that ticket', j(w.map((a) => [a.key, a.cause, a.line.includes('AB-9 is Done in Jira, but its PR #57 is still open')])), j([['AB-9', 'step', true]]));
  t('and gives the merge that refuses until Codex has read its head', w[0]?.line.includes('merge #57, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 57 --merge --repo o/r && gh pr merge 57 --repo o/r --match-head-commit <sha>), close it, or move AB-9 out of Done'), true);
  t('DS-1861 AC2 that item is the step of whoever has AB-9', j(w.map((a) => a.whose)), '[true]');
  t('DS-1109 AC4 and the park is said left', j(lines(open)), j(['A: "AB-9 done" holds in Jira, but AB-9\'s PR #57 is still open: left parked']));
  const unread = clears(s, { check: { holds: true }, landed: { landed: null, onBase: null, open: [] } });
  t('DS-1109 AC4 one whose PRs cannot be read settles nothing either', j([settles(unread), unread.filter((a) => a.type === 'wait').length]), j([[], 0]));
  t('DS-1109 AC4 with none open it is requeued as before', j(types(settles(clears(s, { check: { holds: true }, landed: L(true) })))), j(['requeue', 'set', 'lift-put-off']));
  t('DS-1109 AC4 another condition reads no PRs', clears(clearsSnap(byKey(parked('A', PR_MERGED))), { check: { holds: true }, landed: () => { throw new Error('read'); } }).some((a) => a.type === 'landed'), false);
}
// DS-1615 AC2/AC3: a ticket admitted with a person's step holding only its merge (merge_after), parked by
// its worker on that step not being done, is requeued to build now, with what cleared it for its briefing.
{
  const STEP = { kind: 'ticket-done', ticket: 'SV-9' };
  const gated = (more = {}) => clearsSnap(byKey(parked('A', STEP, { merge_after: 'SV-9', ...more })));
  const as = clears(gated());
  const what = 'SV-9 holds only this ticket\'s merge, not its build: build now through to the PR; the merge driver holds the merge until SV-9 is Done';
  t('DS-1615 AC2 a park only on its merge gate is requeued, not left parked', j([types(settles(as)), sets(as)]), j([['requeue', 'set'], [`cleared=${j({ what })}`]]));
  t('DS-1615 AC2 and says why', j(lines(as)), j(['A: parked on "SV-9 done", which holds only its merge: requeued']));
  t('DS-1615 AC2 one whose gate cannot be read is requeued all the same', types(settles(clears(gated(), { check: { error: 'Jira 502' } }))).includes('requeue'), true);
  t('DS-1615 AC2 a park on a ticket-done that is no merge gate still waits', j(settles(clears(clearsSnap(byKey(parked('A', STEP)))))), '[]');
  t('DS-1615 AC2 a lane C park on its merge gate is left for a person', types(clears(gated({ lane: 'C' }))).includes('requeue'), false);
  t('DS-1615 AC2 one parked on its merge gate again after that requeue is left for a person', j(settles(clears(gated({ prev_park: { question: 'q', round: 1, clears_when: STEP } })))), '[]');
  t('DS-1615 AC2 an earlier park on another step does not stop the requeue', types(settles(clears(gated({ prev_park: { question: 'q', round: 1, clears_when: { kind: 'ticket-done', ticket: 'SV-8' } } })))).includes('requeue'), true);
}
// issue-1724: a park the person answered since it parked is requeued though its check does not hold,
// since the check usually measures what the answered worker does; with no answer it waits as before.
{
  const CHECK = { kind: 'checks-pass', pr: 1144, checks: ['Backend tests'] };
  const s = (more = {}) => clearsSnap(byKey(parked('A', CHECK, more)), { answered: new Set(['A']) });
  const failing = { check: { holds: false, note: 'Backend tests is failure at c587e75dc' } };
  const as = clears(s(), failing);
  t('issue-1724 AC1 an answered park on a failing check is requeued, with no cleared record', j([types(settles(as)), sets(as)]), j([['requeue'], []]));
  t('issue-1724 AC1 and says why, not "left parked"', j(lines(as)), j([`A: answered since its park, so ""Backend tests" passing on PR #1144's head", which does not hold yet (Backend tests is failure at c587e75dc), no longer holds it: requeued`]));
  t('issue-1724 AC2 with no answer it stays parked, waited on', j([settles(clears(clearsSnap(byKey(parked('A', CHECK))), failing)), lines(clears(clearsSnap(byKey(parked('A', CHECK))), failing)).length]), j([[], 1]));
  t('issue-1724 an answered park whose check could not run is requeued too', types(clears(s(), { check: { error: 'gh down' } })).includes('requeue'), true);
  t('issue-1724 an answered lane C park is left for a person', types(clears(s({ lane: 'C' }), failing)).includes('requeue'), false);
  const refused = clears(s(), { ...failing, requeue: { ok: false, out: 'queue busy' } });
  t('issue-1724 a refused requeue leaves it parked, and says so', lines(refused)[0].endsWith('but the requeue was refused (queue busy): left parked'), true);
}
// A fix try parked before its worker started is dropped when the park clears, and the PR is read again.
{
  const tryOf = (kind, more = {}) => ({ try: 1, of: 2, kind, pr: 46, head: 'a'.repeat(40), what: 'x', at: 'T0', ...more });
  const withTry = (f) => parked('A', PR_MERGED, { fix: f, fix_tries: [{ try: 1, head: f.head, kind: f.kind, what: 'x', at: 'T0' }, { try: 1, head: 'b', kind: 'checks', what: 'y', at: 'T-1' }] });
  const s = clearsSnap(byKey(withTry(tryOf('protected'))), { passAt: '2026-11-18T12:00:00.000Z' });
  const as = clears(s, { check: { holds: true } });
  t('an unstarted fix try is dropped, not requeued', j(types(as)), j(['merge-park', 'check', 'own-merged', 'write', 'report']));
  t('it is finished with no worker, taken out of the tries, and the ticket is done on its PR', j(as.find((a) => a.type === 'write').fields),
    j(['fix.finished=2026-11-18T12:00:00.000Z', 'fix.ended=parked before its worker started, and "PR #41 merged" holds', 'fix.no_worker=true',
      `fix_tries=${j([{ try: 1, head: 'b', kind: 'checks', what: 'y', at: 'T-1' }])}`, 'state=done', 'park=null', 'handoff_stage=null', 'result.pr=46']));
  t('and the line names the try by its kind', j(lines(as)), j(['A: "PR #41 merged" holds: its protected files try 1 of 2 on PR #46, parked before its worker started, is dropped, and the PR is read again for what it needs now']));
  for (const [name, f] of [['a started try', tryOf('feedback', { started: 'T1' })], ['a person\'s call', tryOf('gaps')], ['a review sent back', tryOf('review', { person: true })], ['a renames try', tryOf('renames')]]) {
    t(`${name} is requeued as before`, types(clears(clearsSnap(byKey(withTry(f)), { passAt: 'P' }), { check: { holds: true } })).includes('requeue'), true);
  }
}
// #1294: a not-its-own park records no clears-when. Once #X merged, with no work of its own, it is done by #X.
{
  // Built as the pass parks it, so a rewording of the park is a rewording of what is read back.
  const q = foreignQuestion(52, 'PR #52 is on branch fix/other, not F\'s branch fix/F');
  const f = (more = {}) => clearsSnap(byKey({ key: 'F', state: 'parked', branch: 'fix/F', result: { pr: 52 }, park: { question: q, clears_when: { kind: 'none' } }, ...more }));
  const why = 'PR #52 is on branch fix/other, not F\'s branch fix/F';
  const as = clears(f(), { check: (a) => ({ holds: a.cond.kind === 'pr-merged' && a.cond.pr === 52 }), 'other-merged': { why, at: '2026-11-23T10:00:00Z' } });
  t('#1294 a not-its-own park whose PR merged is done by it, with no requeue', j(types(as)), j(['check', 'other-merged', 'write', 'drop-worktree', 'report']));
  t('#1294 its foreign result.pr is cleared, and the merge recorded', j(as.find((a) => a.type === 'write').fields),
    j(['state=done', 'park=null', 'handoff=null', 'handoff_stage=null', 'resume=null', 'result.pr=null', 'merged_at=2026-11-23T10:00:00Z',
      `done_by=${j({ pr: 52, why })}`, `result.summary=done by PR #52, not its own (${why}): "PR #52 merged" holds`]));
  t('#1294 not merged yet: left as it is, and nothing said', j(clears(f(), { check: { holds: false } })), j([{ type: 'check', key: 'F', cond: { kind: 'pr-merged', pr: 52 } }]));
  t('#1294 with work of its own: left as the person\'s', j(settles(clears(f(), { check: { holds: true }, 'other-merged': null }))), '[]');
  t('DS-1967 AC1 one whose PR names other tickets and not this one is not done by it: left as the person\'s',
    j(settles(clears(f(), { check: { holds: true }, 'other-merged': { why, at: '2026-11-23T10:00:00Z', others: ['B-2'] } }))), '[]');
  t('#1294 an unreadable check leaves it, and nothing said', j(lines(clears(f(), { check: { error: 'gh down' } }))), '[]');
  t('#1294 one a session has claimed is not touched', j(types(clears(f({ park: { question: q, claim: { session: 's' } } })))), '[]');
  t('#1294 any other park with no clears-when is not read', types(clears(clearsSnap(byKey(parked('A', { kind: 'none' }))))).length, 0);
}
// #1290: "PR #X merged" on a PR not its own, with no work of its own, is done by #X: no worker, no re-park.
{
  const s = clearsSnap(byKey(parked('A', PR_MERGED)));
  const why = 'PR #41 is on branch fix/other, not A\'s branch fix/A';
  const as = clears(s, { check: { holds: true }, 'other-merged': { why }, 'drop-worktree': 'its worktree /w/A, holding nothing origin lacks, was removed' });
  t('#1290 a park on another branch\'s PR merging is done by it, with no requeue', j(types(as)), j(['merge-park', 'check', 'own-merged', 'other-merged', 'write', 'drop-worktree', 'report']));
  t('#1290 it records done by #41, not as its result.pr', j(as.find((a) => a.type === 'write').fields),
    j(['state=done', 'park=null', 'handoff=null', 'handoff_stage=null', 'resume=null', `done_by=${j({ pr: 41, why })}`, `result.summary=done by PR #41, not its own (${why}): "PR #41 merged" holds`]));
  t('#1290 and says so, with its worktree', j(lines(as, 'report')), j([`A: "PR #41 merged" holds, and #41 is not its own (${why}) with no work of its own beside it: recorded done by #41, no worker spawned; its worktree /w/A, holding nothing origin lacks, was removed`]));
  t('#1290 a dry run removes no worktree', types(clears({ ...s, dry: true }, { check: { holds: true }, 'other-merged': { why } })).includes('drop-worktree'), false);
  const unread = clears(s, { check: { holds: true }, 'other-merged': { error: 'gh down' } });
  t('#1290 whether #41 is its own unread: left parked', j([settles(unread), lines(unread)]), j([[], ['A: "PR #41 merged" holds, but whether #41 is its own could not be read (gh down): left parked']]));
  t('#1290 its own PR, or one with work of its own beside it, is requeued as before', types(clears(s, { check: { holds: true }, 'other-merged': null })).includes('requeue'), true);
  const at = clears(s, { check: { holds: true }, 'other-merged': { why, at: '2026-11-23T10:00:00Z' } });
  t('#1294 #41\'s merge is recorded as the ticket\'s, so what is held behind it is released', as.length && at.find((a) => a.type === 'write').fields.includes('merged_at=2026-11-23T10:00:00Z'), true);
  t('#1290 another repo\'s PR is not read as one', types(clears(clearsSnap(byKey(parked('A', { ...PR_MERGED, repo: 'acme/other' }))), { check: { holds: true } })).includes('other-merged'), false);
}
// DS-1967: "PR #X merged" on a PR that did another ticket's work only unblocks this one: it is requeued.
{
  const why = 'PR #41 is on branch fix/B-2, not A-1\'s branch fix/A-1';
  const waits = (more = {}) => clearsSnap(byKey(parked('A-1', PR_MERGED, more)));
  const names = (others) => ({ check: { holds: true }, 'other-merged': { why, at: '2026-11-23T10:00:00Z', others } });
  const as = clears(waits(), names(['B-2']));
  t('DS-1967 AC1 a park on another ticket\'s PR merging is requeued, not recorded done', j([types(settles(as)), sets(as)]), j([['requeue', 'set'], [`cleared=${j({ what: 'PR #41 merged' })}`]]));
  t('DS-1967 AC1 and says whose work the PR was', j(lines(as)), j(['A-1: "PR #41 merged" holds, and #41 names B-2 and not A-1, so its own work is still to do: requeued']));
  t('DS-1967 AC2 one that names no other ticket instead of it is done by it', clears(waits(), names([])).find((a) => a.type === 'write')?.fields.includes('state=done'), true);
  t('DS-1967 a red base\'s repair is still done by whichever PR fixed the base', types(clears(waits({ admitted_by: 'base-red' }), names(['B-2']))).includes('requeue'), false);
  const requeued = (at) => clears(waits({ prev_park: { question: 'q', round: 1, requeued_at: at, clears_when: PR_MERGED } }), names(['B-2']));
  t('DS-1967 AC1 requeued before that PR merged (an answer) and parked on it again, it is requeued on the merge', types(settles(requeued('2026-11-23T09:59:59.000Z'))).join(), 'requeue,set');
  const again = requeued('2026-11-23T10:05:00.000Z');
  t('DS-1967 parked on that PR again after the requeue, it is the person\'s, never requeued each pass', j([types(settles(again)), sets(again)]),
    j([['set'], ['park.clears_when={"kind":"none"}', 'park.stale=#41 names B-2 and not A-1, and it parked on #41 again after it was requeued on that merge']]));

  const A = { key: 'A-1', branch: 'fix/A-1' };
  const others = (p, pattern = '[A-Z]+-[0-9]+') => j(namesOthers(A, p, pattern));
  t('DS-1967 the tickets a PR names are read from its branch, title and body', others({ branch: 'fix/B-2-x', title: 'fix: C-3 y', body: 'After D-4.' }), j(['B-2', 'C-3', 'D-4']));
  t('DS-1967 AC2 a PR naming this ticket in its branch, title or body names no other instead',
    [{ branch: 'fix/A-1-b', title: 'B-2' }, { branch: 'x', title: 'B-2, A-1' }, { branch: 'fix/B-2', body: 'Also does A-1.' }].map((p) => others(p)).join(), '[],[],[]');
  t('DS-1967 a longer key is not this ticket\'s', others({ branch: 'fix/A-12' }), j(['A-12']));
  t('DS-1967 a PR on this ticket\'s own branch is its work, whatever it names', others({ branch: 'fix/A-1', title: 'B-2' }), '[]');
  t('DS-1967 a PR naming no ticket names none', others({ branch: 'fix/typo', title: 'fix: a typo' }), '[]');
  t('DS-1967 with no key pattern set, this ticket\'s own family is read', others({ branch: 'fix/A-7', title: 'B-2' }, null), j(['A-7']));
}
{
  const s = clearsSnap(byKey(parked('A', PR_MERGED, { result: { pr: 7 } })));
  const as = clears(s, { check: { holds: true }, 'own-merged': { pr: 7 } });
  t('its own PR merged: closed out, recorded done', j(as.find((a) => a.type === 'write').fields),
    j(['state=done', 'park=null', 'handoff_stage=null', 'result.pr=7', 'result.summary=closed out: PR #41 merged, and its PR #7 merged']));
  t('and its line is said once the write is recorded', j(lines(as)), j(['A: "PR #41 merged" holds and its PR #7 merged: recorded done']));
  t('a refused write says nothing', j(lines(clears(s, { check: { holds: true }, 'own-merged': { pr: 7 }, write: false }))), '[]');
  const unread = clears(s, { check: { holds: true }, 'own-merged': { error: 'gh down' } });
  t('whether its own PR merged unread: left parked', j([settles(unread), lines(unread)]), j([[], ['A: "PR #41 merged" holds, but whether its own PR merged could not be read (gh down): left parked']]));
  const tail = clears(s, { check: { holds: true }, 'own-merged': { pr: 7 }, 'tail-after-merge': true });
  t('its own PR merged with its ticket not done: only the after-merge steps run', j(types(tail)), j(['merge-park', 'check', 'own-merged', 'tail-after-merge']));
}
// The ticket's own merged PR is read before whose park it is, and before a capacity hold.
{
  const RUN = { kind: 'run-completed', run: 41 };
  const STEP = 'Only the code reviewer can post the --full round: lane C';
  const ROUTED = { to: 'Joni Park', role: 'code-reviewer', account: 'acc-joni', at: 'T0', ask: STEP };
  const park = (more = {}, fields = {}) => clearsSnap(byKey(parked('A', RUN, { lane: 'A', result: { pr: 7 }, park: { question: STEP, clears_when: RUN, ...more }, ...fields })), { routeNote: true });
  const MERGED = { check: { holds: true, note: 'conclusion success' }, 'own-merged': { pr: 7, open: null, earlier: false } };
  const written = (as) => as.find((a) => a.type === 'write')?.fields ?? null;
  const done = clears(park(), MERGED);
  t('DS-2017 AC1 a park naming a step no worker may take is recorded done once its own PR merged', j(written(done)),
    j(['state=done', 'park=null', 'handoff_stage=null', 'result.pr=7', 'result.summary=closed out: Actions run 41 completed, conclusion success, and its PR #7 merged']));
  t('DS-2017 AC1 with no worker sent for its after-merge steps', types(done).some((x) => ['tail-after-merge', 'requeue'].includes(x)), false);
  t('DS-2017 AC1 so is a lane C park', written(clears(park({ question: 'which layout?' }, { lane: 'C' }), MERGED))?.[0], 'state=done');
  t('DS-2017 AC1 and one the ask gate put to the person', written(clears(park({ gate: { asked: true } }), MERGED))?.[0], 'state=done');
  const gate = (answers) => types(clears(park({ gate: { asked: true }, question: 'which plan?' }), answers));
  t('DS-2017 a gate-asked park whose PR has not merged is still never requeued, and nothing is said', j(gate({ check: { holds: true } })), j(['check', 'own-merged']));
  t('DS-2017 nor is one whose condition does not hold', j(gate({ check: { holds: false } })), j(['check']));
  const down = clears(park({ gate: { asked: true }, question: 'which plan?' }), { check: { error: 'gh down' } });
  t('DS-2017 AC6 one whose condition cannot be read stays parked, and the line says so', j([settles(down), lines(down)]), j([[], ['A: could not check "Actions run 41 completed" (gh down): left parked']]));
  t('DS-2017 with no merge, a step no worker may take is left parked, and the line gives that reason, not a lane', j([settles(clears(park(), { check: { holds: true } })), lines(clears(park(), { check: { holds: true } }))]),
    j([[], ['A: "Actions run 41 completed" holds, but its park names a step no worker may take: left parked for a person, never requeued for a headless worker']]));
  t('DS-2017 a merge from before it was sent back for more work ends no park left for a person', written(clears(park(), { ...MERGED, 'own-merged': { pr: 7, open: null, earlier: true } })), null);

  const routed = clears(park({ routed: ROUTED }), { ...MERGED, 'assign-back': { ok: true }, 'post-once': { ok: true, posted: true } });
  t('DS-2017 AC2 a routed step is assigned back and its person told, before the ticket is recorded done', j(types(routed)), j(['merge-park', 'check', 'own-merged', 'assign-back', 'post-once', 'write', 'report']));
  const note = routed.find((a) => a.type === 'post-once');
  t('DS-2017 AC2 the comment names them, the step\'s end and the merged PR, and carries its own marker', [note.body.startsWith('Joni Park, the step desk asked you for on A is no longer needed: its PR #7 has merged.'), note.body.includes(note.mark)].join(), 'true,true');
  const before = parked('A', RUN, { lane: 'A', park: { question: STEP, clears_when: RUN, routed: ROUTED } });
  const after = structuredClone(before);
  applySet(after, written(routed));
  t('DS-2017 AC2 it leaves the routed list', [!!routedOpen(before), !!routedOpen(after)].join(), 'true,false');
  const quiet = clears({ ...park({ routed: ROUTED }), routeNote: false }, { ...MERGED, 'assign-back': { ok: true } });
  t('DS-2017 AC2 with neither §3 row allowing a comment, none is posted, and it is closed out all the same', j([types(quiet).includes('post-once'), written(quiet)?.[0]]), j([false, 'state=done']));
  for (const [name, answers] of [['not assigned back', { 'assign-back': { why: 'HTTP 500' } }], ['a comment not posted', { 'assign-back': { ok: true }, 'post-once': { ok: false, out: 'HTTP 500' } }]]) {
    const as = clears(park({ routed: ROUTED }), { ...MERGED, ...answers });
    t(`DS-2017 AC2 ${name} leaves it parked for the next pass, and says so`, j([settles(as), lines(as)[0].endsWith('left parked, tried again next pass')]), j([[], true]));
  }
  t('DS-2017 AC2 a dry run writes nothing to Jira', types(clears({ ...park({ routed: ROUTED }), dry: true }, MERGED)).some((x) => ['assign-back', 'post-once'].includes(x)), false);
  t('DS-2017 AC2 a routed park a worker may take has its route ended before its after-merge steps', j(types(clears(park({ question: 'which layout?', routed: ROUTED }), { ...MERGED, 'assign-back': { ok: true }, 'post-once': { ok: true }, 'tail-after-merge': true }))),
    j(['merge-park', 'check', 'own-merged', 'assign-back', 'post-once', 'tail-after-merge', 'report']));

  const held = (fields = {}) => {
    const x = { key: 'A', state: 'triaged', branch: 'fix/A', result: { pr: 7 }, handoff: 'pending', handoff_stage: '7' };
    holdForCapacity(x, 'the release goes first');
    return clearsSnap(byKey({ ...x, ...fields }));
  };
  const freed = clears(held(), { 'own-merged': MERGED['own-merged'] });
  t('DS-2017 AC4 a capacity hold whose own PR merged ends, with no condition read', j(types(freed)), j(['own-merged', 'write', 'report']));
  const x = held().tickets.A;
  applySet(x, written(freed));
  t('DS-2017 AC4 and the queue takes the write: recorded done on its PR, no longer held', j([x.state, x.park, x.result.pr, x.handoff]), j(['done', null, 7, null]));
  t('DS-2017 AC4 one with no merge stays held, and nothing is said', j(types(clears(held()))), j(['own-merged']));
  t('DS-2017 AC4 so does one sent back for more work since that merge', j(types(clears(held(), { 'own-merged': { pr: 7, open: null, earlier: true } }))), j(['own-merged']));
  t('DS-2017 a capacity hold is read once a pass, not again after the base sync', j(types(clears({ ...held(), onBase: true }))), '[]');

  const OPEN = { 'own-merged': { pr: 7, open: 9, earlier: false } };
  t('DS-2017 AC5 another open PR of its own: left parked, naming it', j([settles(clears(park(), { ...MERGED, ...OPEN })), lines(clears(park(), { ...MERGED, ...OPEN }))]),
    j([[], ['A: "Actions run 41 completed, conclusion success" holds and its PR #7 merged, but its PR #9 is still open: left parked']]));
  t('DS-2017 AC5 a capacity hold too', j([settles(clears(held(), OPEN)), lines(clears(held(), OPEN))]), j([[], ['A: held for capacity, and its PR #7 merged, but its PR #9 is still open: left held']]));
  const ERR = { 'own-merged': { error: 'gh pr view 7: HTTP 502' } };
  t('DS-2017 AC6 whether its PR merged unread: left parked, and the line says so', j([settles(clears(park(), { ...MERGED, ...ERR })), lines(clears(park(), { ...MERGED, ...ERR }))]),
    j([[], ['A: "Actions run 41 completed, conclusion success" holds, but whether its own PR merged could not be read (gh pr view 7: HTTP 502): left parked']]));
  t('DS-2017 AC6 a capacity hold too', j([settles(clears(held(), ERR)), lines(clears(held(), ERR))]), j([[], ['A: held for capacity, and whether its own PR merged could not be read (gh pr view 7: HTTP 502): left held']]));
}
// What the clears step reads of a ticket's own merge (own-merge.mjs).
{
  const read = (tk, { merged = 7, states = {}, open = [], mergedAt = '2026-12-09T10:00:00Z' } = {}) => ownMerge({ key: 'AB-1', branch: 'fix/AB-1', ...tk }, {
    mergedPr: () => merged, view: (n) => { if (states[n] === 'unread') throw new Error('HTTP 502'); return { state: states[n] ?? 'MERGED', mergedAt }; }, openList: (pick) => pick(open),
  });
  const own = { result: { pr: 7 } };
  t('DS-2017 no merged PR reads none', j(read(own, { merged: null })), j({ pr: null }));
  t('DS-2017 a merged one with none open', j(read(own)), j({ pr: 7, open: null, earlier: false }));
  t('DS-2017 AC5 a recorded PR still open is found', read({ ...own, draft_pr: 9 }, { states: { 9: 'OPEN' } }).open, 9);
  t('DS-2017 AC5 so is an unrecorded one, by its branch', read(own, { open: [{ number: 12, headRefName: 'fix/AB-1-part-2' }] }).open, 12);
  t('DS-2017 AC5 another ticket\'s PR, one only titled with this key, and a fork\'s are not its own', read(own, { open: [
    { number: 12, headRefName: 'fix/AB-12' }, { number: 13, headRefName: 'fix/AB-2', title: 'after AB-1' }, { number: 14, headRefName: 'fix/AB-1', isCrossRepository: true }] }).open, null);
  t('DS-2017 AC6 a PR of its own that cannot be read is an error', read({ ...own, draft_pr: 9 }, { states: { 9: 'unread' } }).error, 'PR #9 could not be read');
  t('DS-2017 AC6 and so is an open list that cannot be', ownMerge({ key: 'AB-1', ...own }, { mergedPr: () => 7, view: () => ({ state: 'MERGED' }), openList: () => { throw new Error('gh down'); } }).error, 'gh down');
  t('DS-2017 a merge before its last requeue, or kept from an earlier round, is earlier', [read({ ...own, requeued_at: '2026-12-10T00:00:00Z' }).earlier, read({ merged_pr: [7] }).earlier].join(), 'true,true');
  t('DS-2017 one after its last requeue is not, nor one it was sent back on for its after-merge steps alone', [read({ ...own, requeued_at: '2026-12-08T00:00:00Z' }).earlier, read({ merged_pr: [7], merged_tail: 7, requeued_at: '2026-12-10T00:00:00Z' }).earlier].join(), 'false,false');
}
{
  const as = clears(clearsSnap(byKey(parked('A', PR_MERGED, { lane: 'C' }))), { check: { holds: true } });
  t('a lane C park that holds is left for a person', j([settles(as), lines(as)]), j([[], ['A: "PR #41 merged" holds, but it is lane C: left parked for a person, never requeued for a headless worker']]));
  const push = clears(clearsSnap(byKey(parked('A', { kind: 'push-ok', branch: 'fix/A' }, { lane: 'C' }))));
  t('a lane C push is never tried', j(types(push)), '["report"]');
}
{
  const links = clears(clearsSnap(byKey(parked('A', { kind: 'links-made', links: [], pr: 9 }))), { check: { holds: true } });
  t('links made: done again on its PR', j(sets(links)), j(['state=done', 'park=null', 'result.pr=9']));
  const merges = clears(clearsSnap(byKey(parked('A', PR_MERGED))), { 'merge-park': { call: 'done', pr: 12, head: 'abcdef1234567', grant: '§3 pr-merge is yes' } });
  t('a merge question desk may now merge is done on its PR, with no check', j(types(merges)), j(['merge-park', 'set', 'pr-verdict', 'report']));
  t('and keeps its words as the follow-on', sets(merges).some((f) => f.startsWith('follow_on=') && f.includes('which colour?')), true);
}
// issue-1477: a park settled into done leads its done line with the review read from its PR.
{
  const read = 'review read from the PR: round 1 at abcdef123, p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
  const asked = [];
  const verdict = (a) => { asked.push(a.pr); return read; };
  const merges = clears(clearsSnap(byKey(parked('A', PR_MERGED))), { 'merge-park': { call: 'done', pr: 12, head: 'abcdef1234567', grant: '§3 pr-merge is yes' }, 'pr-verdict': verdict });
  t('issue-1477 AC1 a merge question done on its PR leads with the PR\'s verdict', lines(merges)[0].startsWith(`A: ${read}; PR #12 recorded done`), true);
  const links = clears(clearsSnap(byKey(parked('A', { kind: 'links-made', links: [], pr: 9 }))), { check: { holds: true }, 'pr-verdict': verdict });
  t('issue-1477 AC1 links made: done again leads with the PR\'s verdict', lines(links)[0].startsWith(`A: ${read}; `), true);
  t('issue-1477 each verdict is read for the PR the ticket is done on', j(asked), '["12","9"]');
  const noPr = clears(clearsSnap(byKey(parked('A', { kind: 'links-made', links: [] }))), { check: { holds: true }, 'pr-verdict': () => { throw new Error('read with no PR'); } });
  t('issue-1477 links made with no PR reads no verdict', types(noPr).includes('pr-verdict'), false);
}
{
  const base = parked('B', { kind: BASE_CONTAINS, branch: 'main' });
  const tickets = byKey(base, parked('A', PR_MERGED));
  const keysChecked = (onBase) => clears(clearsSnap(tickets, { onBase })).filter((a) => a.type === 'check').map((a) => a.key);
  t('a park on "base contains" waits for the base step', j(keysChecked(false)), '["A"]');
  t('and only it is checked there', j(keysChecked(true)), '["B"]');
  const notClearable = byKey(parked('N', { kind: 'none' }), parked('L', { kind: 'live-read' }),
    // A held ticket with a recorded clears-when, so only its hold keeps it from being checked.
    held('H', 'X-1', { park: { question: `${HELD_PREFIX}: blocked by X-1`, clears_when: PR_MERGED } }), parked('C', PR_MERGED, { park: { question: 'q', clears_when: PR_MERGED, claim: { session: 's' } } }));
  t('none, live reads, holds and claimed parks are never checked', j(clears(clearsSnap(notClearable))), '[]');
}
// ---- lapsed restates ----
{
  const old = parked('U', { kind: 'unreadable', text: 'when it rains', at: new Date(NOW - 2 * 3600_000).toISOString() });
  const recent = parked('R', { kind: 'unreadable', text: 'soon', at: new Date(NOW - 60_000).toISOString() });
  const s = { tickets: byKey(old, recent), passAt: NOW, dry: false, usageHold: null };
  const as = drive(decideLapsedRestates, s, {}, false);
  t('an unreadable clears-when not restated within the hour is recorded none', j(sets(as)), j(['park.clears_when={"kind":"none"}']));
  t('and the person is told', j(lines(as)), j(['U: unreadable clears-when "when it rains" not restated within 60 minutes: recorded as none, to wait for an answer']));
  t('not on a usage hold, or in a dry run', j([decideLapsedRestates({ ...s, usageHold: { type: 'five_hour' } }), decideLapsedRestates({ ...s, dry: true })]), '[[],[]]');
}

// ---- date holds ----
const dateSnap = (tickets, triage, more = {}) => ({ tickets, triage, today: '2026-11-18', dry: false, ...more });
const dates = (s) => drive(decideDateHolds, s, {}, false);
// AC2: a triaged ticket whose blocked-until label cannot be read is held for the person.
{
  const as = dates(dateSnap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['blocked-until-2026-13-45'] } }));
  t('AC2 an unreadable blocked-until label holds the ticket for the person',
    j(as.filter((a) => a.type !== 'date-line')), j([{ type: 'park', key: 'A', kind: 'date', question: `${HELD_PREFIX}: ${badLabelText('blocked-until-2026-13-45')}` }, { type: 'set', key: 'A', fields: ['held_label=blocked-until-2026-13-45'] }]));
}
// AC3: a triaged ticket whose blocked-until date is later than today is held until that date.
{
  const as = dates(dateSnap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['blocked-until-2026-12-01'] } }));
  t('AC3 a later blocked-until date holds the ticket until that date',
    j(as), j([{ type: 'park', key: 'A', kind: 'date', question: `${HELD_PREFIX}: blocked until 2026-12-01 (label blocked-until-2026-12-01) — starts on that date by itself` }, { type: 'set', key: 'A', fields: ['held_label=blocked-until-2026-12-01'] }]));
  t('a date that has come holds nothing', j(dates(dateSnap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['blocked-until-2026-11-18'] } }))), '[]');
  t('a label the person let start is not held on again', j(dates(dateSnap(byKey({ key: 'A', state: 'triaged', held_label: 'blocked-until-2026-12-01' }), { A: { labels: ['blocked-until-2026-12-01'] } }))), '[]');
}
{
  const h = { key: 'A', state: 'parked', park: { question: `${HELD_PREFIX}: blocked until 2026-11-10` }, held_label: 'blocked-until-2026-11-10' };
  const as = dates(dateSnap(byKey(h), { A: { labels: ['blocked-until-2026-11-10'] } }));
  t('a held ticket whose date has come is released', j([sets(as), lines(as, 'date-line')]), j([['state=triaged', 'park=null', 'held_label=null'], ['date hold: A: 2026-11-10 has come; RELEASED']]));
  t('an unread record keeps the label it was held on', j(dates(dateSnap(byKey({ ...h, held_label: 'blocked-until-2026-12-10' }), { A: { facts_error: 'jira down' } }))), '[]');
  t('a dry run only says what it would do', j(dates(dateSnap(byKey(h), { A: { labels: [] } }, { dry: true }))), j([{ type: 'date-line', line: 'date hold (dry run): A: would release it' }]));
}

// ---- deferred children ----
// AC1: an epic batch's unstarted child carrying the deferred label is recorded deferred and moved to
// the standing batch; a move refused is said and tried again next pass.
{
  const snap = (tickets, triage, more = {}) => ({ epicOn: true, tickets, triage, dry: false, ...more });
  const deferred = (s, answers = {}) => drive(decideDeferred, s, { 'move-standing': { ok: true, out: '' }, ...answers });
  const as = deferred(snap(byKey({ key: 'A', state: 'triaged' }, { key: 'B', state: 'done', merged_at: '2026-11-17T00:00:00Z' }), { A: { labels: ['autopilot', 'deferred'] }, B: { labels: [] } }));
  t('AC1 a deferred unstarted child is recorded deferred, then moved to the standing batch', j([sets(as), types(as)]), j([['deferred=true'], ['set', 'move-standing', 'date-line']]));
  t('AC1 the move is said', lines(as, 'date-line')[0], 'deferred: A carries the deferred label, so it holds no epic PR; MOVED to the standing batch');
  const no = deferred(snap(byKey({ key: 'A', state: 'triaged', deferred: true }), { A: { labels: ['deferred'] } }), { 'move-standing': { ok: false, out: 'queue: the standing batch is not running. Nothing was moved' } });
  t('a refused move is said, and the flag is not written again', j([sets(no), lines(no, 'date-line')]),
    j([[], ['deferred: A carries the deferred label, so it holds no epic PR; not moved to the standing batch (queue: the standing batch is not running. Nothing was moved), tried again next pass']]));
  const st = deferred(snap(byKey({ key: 'A', state: 'running', worktree: '/w/A' }), { A: { labels: ['deferred'] } }));
  t('AC1 a started deferred child is recorded deferred, and not moved', j([sets(st), types(st)]), j([['deferred=true'], ['set', 'date-line']]));
  t('it is said once', lines(st, 'date-line')[0], 'deferred: A carries the deferred label, so it holds no epic PR; it stays in this batch, already started');
  t('and not said again', j(deferred(snap(byKey({ key: 'A', state: 'running', worktree: '/w/A', deferred: true }), { A: { labels: ['deferred'] } }))), '[]');
  const pk = deferred(snap(byKey({ key: 'A', state: 'parked', park: { kind: 'until', question: 'held for web' }, held_until: 'web has 0 running' }), { A: { labels: ['Deferred '] } }));
  t('a parked deferred child is not moved, so its park is kept', j([sets(pk), types(pk)]), j([['deferred=true'], ['set', 'date-line']]));
  t('a deferred child already through is left alone', j(deferred(snap(byKey({ key: 'A', state: 'done', merged_at: '2026-11-17T00:00:00Z' }), { A: { labels: ['deferred'] } }))), '[]');
  t('a label taken away makes it a child again', j(sets(deferred(snap(byKey({ key: 'A', state: 'triaged', deferred: true }), { A: { labels: [] } })))), j(['deferred=null']));
  t('labels not read leave it as it is', j(deferred(snap(byKey({ key: 'A', state: 'triaged' }), { A: { facts_error: 'jira down' } }))), '[]');
  t('a batch that is no epic batch moves nothing', j(deferred(snap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['deferred'] } }, { epicOn: false }))), '[]');
  t('a dry run only says what it would do', j(types(deferred(snap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['deferred'] } }, { dry: true })))), j(['date-line']));
}

// ---- waits only the epic PR meets ----
// AC2: a child parked until a commit already on the base is on the default branch holds no epic PR.
{
  const snap = (tickets, more = {}) => ({ epicOn: true, defaultBranch: 'main', tickets, dry: false, ...more });
  const waits = (s, onBase = true) => drive(decidePromotionWaits, s, { 'on-base': onBase });
  const onMain = (key, sha, branch = 'main', more = {}) => ({ key, state: 'parked', park: { question: 'needs B on main', clears_when: { kind: 'commit-on', sha, branch } }, ...more });
  const w = waits(snap(byKey(onMain('A', '4f2a9c1'))));
  t('AC2 a wait on main for a commit on the base is recorded', j(sets(w)), j(['promotion_wait=4f2a9c1']));
  t('and said', lines(w, 'date-line')[0], 'promotion wait: A waits for 4f2a9c1 on main, which is on the base already, so only the epic PR meets it: it holds no epic PR');
  t('one for a commit not on the base is not', j(settles(waits(snap(byKey(onMain('A', '4f2a9c1'))), false))), '[]');
  t('nor one not read', j(settles(waits(snap(byKey(onMain('A', '4f2a9c1'))), null))), '[]');
  t('nor a wait on another branch, which is not read', j(drive(decidePromotionWaits, snap(byKey(onMain('A', '4f2a9c1', 'feat/X'))), { 'on-base': () => { throw new Error('read'); } })), '[]');
  t('one recorded is not read again', j(drive(decidePromotionWaits, snap(byKey(onMain('A', '4f2a9c1', 'main', { promotion_wait: '4f2a9c1' }))), { 'on-base': () => { throw new Error('read'); } })), '[]');
  t('one released is cleared', j(sets(waits(snap(byKey({ key: 'A', state: 'triaged', promotion_wait: '4f2a9c1' }))))), j(['promotion_wait=null']));
  t('a batch that is no epic batch records nothing', j(waits(snap(byKey(onMain('A', '4f2a9c1')), { epicOn: false }))), '[]');
}

// ---- condition holds (#1940) ----
const untilT = (key, cond, fields = {}) => ({ key, state: 'parked', held_until: cond, held_reason: 'held for web',
  park: { kind: 'until', question: `${UNTIL_PREFIX}held for web — starts by itself once ${cond}` }, ...fields });
const untils = (tickets, more = {}) => drive(decideUntilHolds, { tickets, now: NOW, runningOf: () => 0, dry: false, ...more }, {}, false);
const RELEASE = ['state=triaged', 'park=null', 'held_until=null', 'held_reason=null'];
// AC1: the hold is released by itself once its condition is met, and needs no person.
{
  const running = untilT('A', 'acme/web has 2 running');
  const asked = [];
  const runningOf = (n) => (slug) => { asked.push(slug); return n; };
  t('#1940 AC1 a ticket held until another repo has N running stays held below N', j(untils(byKey(running), { runningOf: runningOf(1) })), '[]');
  const as = untils(byKey(running), { runningOf: runningOf(2) });
  t('#1940 AC1 it is released once that repo has N running, asking for that repo', j([sets(as), lines(as, 'date-line'), [...new Set(asked)]]),
    j([RELEASE, ['until hold: A: acme/web has 2 running; RELEASED'], ['acme__web']]));
  t('#1940 AC1 more than N releases it too', j(sets(untils(byKey(running), { runningOf: () => 5 }))), j(RELEASE));
  const timed = untilT('B', 'after 2026-11-18T13:00:00Z');
  t('#1940 AC1 a ticket held until a time stays held before it', j(untils(byKey(timed))), '[]');
  t('#1940 AC1 and is released once it has passed', j(lines(untils(byKey(timed), { now: Date.parse('2026-11-18T13:00:00Z') }), 'date-line')), j(['until hold: B: 2026-11-18T13:00:00.000Z has passed; RELEASED']));
  t('#1940 a condition desk cannot read is never released by the pass', j(untils(byKey(untilT('C', 'whenever')), { runningOf: () => 9 })), '[]');
  t('#1940 a ticket a blocker hold took over is not released on its condition', j(untils(byKey(held('D', 'X-1', { held_until: 'after 2026-01-01T00:00:00Z' })))), '[]');
  // Its blockers released it, triaged with its condition still on it: held on that again.
  const back = { key: 'E', state: 'triaged', held_until: 'after 2026-11-18T13:00:00Z', held_reason: 'held for web' };
  t('#1940 a ticket released from blockers that took over its hold is held on its condition again', j(untils(byKey(back))),
    j([{ type: 'park', key: 'E', kind: 'until', question: `${UNTIL_PREFIX}held for web — starts by itself once 2026-11-18T13:00:00.000Z has passed` },
      { type: 'date-line', line: 'until hold: E: released from its blockers, held again until 2026-11-18T13:00:00.000Z has passed' }]));
  t('#1940 one whose condition was met, or cannot be read, meanwhile only drops it',
    j([sets(untils(byKey(back), { now: Date.parse('2026-11-18T13:00:00Z') })), sets(untils(byKey({ ...back, held_until: 'whenever' })))]),
    j([['held_until=null', 'held_reason=null'], ['held_until=null', 'held_reason=null']]));
  t('#1940 one already started is not held again', j(untils(byKey({ ...back, worktree: '/wt/E' }))), '[]');
  t('#1940 a dry run only says what it would do', j(untils(byKey(timed), { now: Date.parse('2027-01-01T00:00:00Z'), dry: true })), j([{ type: 'date-line', line: 'until hold (dry run): B: would release it' }]));
}
{
  const p = (s) => j(parseUntil(s));
  t('#1940 AC1 the conditions: another repo has N running, or a time with its zone',
    [p('acme/web has 2 running'), p('acme__web  has 1 running'), p('after 2026-12-01T18:00:00+01:00'), p('2026-12-01T18:00Z')].join(' '),
    [j({ ok: true, cond: { kind: 'running', repo: 'acme/web', slug: 'acme__web', n: 2 } }), j({ ok: true, cond: { kind: 'running', repo: 'acme/web', slug: 'acme__web', n: 1 } }),
      j({ ok: true, cond: { kind: 'after', at: '2026-12-01T17:00:00.000Z' } }), j({ ok: true, cond: { kind: 'after', at: '2026-12-01T18:00:00.000Z' } })].join(' '));
  t('#1940 a repo named in any case is read by its lower-case slug, as its folders are named',
    j(parseUntil('BigBen/Desk-Skills has 1 running').cond), j({ kind: 'running', repo: 'BigBen/Desk-Skills', slug: 'bigben__desk-skills', n: 1 }));
  t('#1940 a condition with no repo, a zero, a time with no zone or a day no calendar has is refused',
    ['another repo has 2 running', 'acme/web has 0 running', 'after 2026-12-01T18:00', 'after 2026-02-30T10:00:00Z'].map((s) => parseUntil(s).ok).join(' '), 'false false false false');
  t('#1940 a condition hold is a hold of its own kind, read from its question too',
    j([parkKind(untilT('A', 'x')), parkKind({ park: { question: `${UNTIL_PREFIX}x` } }), isHeld(untilT('A', 'x'))]), '["until","until",true]');
  t('#1940 a blocked-until label left on a condition hold never reads it as a date hold',
    j(dateHeld(untilT('A', 'after 2027-01-01T00:00:00Z', { held_label: 'blocked-until-2026-11-20' }))), 'null');
}

// ---- person-step holds ----
{
  const tickets = byKey(held('A', 'P-1|Q-2', { held_outside: 'P-1|Q-2' }));
  const rec = { blockers: [{ key: 'P-1', category: 'new', labels: ['my-step'] }, { key: 'Q-2', category: 'new' }] };
  const s = { tickets, triage: { A: rec }, stepLabels: ['my-step'], inputLabels: ['my-input'], dry: false };
  const as = drive(decidePersonSteps, s, {}, false);
  t('a blocker that is the person step only for the merge moves to the merge gate', j(sets(as)), j(['held_by=Q-2', 'held_outside=Q-2', 'merge_after=P-1']));
  t('and the ticket stays held behind the rest', j(lines(as, 'date-line')), j(['RECLASSIFIED A: P-1 is a person step: build now, merge after', 'person-step hold: A: still held behind Q-2']));
  const alone = drive(decidePersonSteps, { ...s, tickets: byKey(held('A', 'P-1', { held_outside: 'P-1' })) }, {}, false);
  t('with no hold left it is released to the front', j(types(alone)), j(['set', 'front', 'date-line', 'date-line']));
  const input = { key: 'B', state: 'triaged', merge_after: 'P-1' };
  const back = drive(decidePersonInputs, { ...s, tickets: byKey(input), triage: { B: { blockers: [{ key: 'P-1', category: 'new', labels: ['my-input'] }] } } }, {}, false);
  t('a merge gate on a blocker now labelled as the person input is a full hold again', j(types(back)), j(['park', 'set', 'date-line']));
  t('held behind it', j(sets(back)), j(['held_by=P-1', 'held_outside=P-1', 'merge_after=null']));
  const cap = { ...input, state: 'parked', park: { question: 'held for capacity: other work', kind: 'capacity', from: 'triaged' } };
  t('issue-1959 a capacity hold is never re-parked as a person-input hold', j(drive(decidePersonInputs, { ...s, tickets: byKey(cap), triage: { B: { blockers: [{ key: 'P-1', category: 'new', labels: ['my-input'] }] } } }, {}, false)), '[]');
}

// ---- outside blockers ----
{
  const tk = { key: 'DS-1', state: 'triaged' };
  const before = { blockers: [{ key: 'X-9', category: 'new' }] };
  const after = { blockers: [{ key: 'X-9', category: 'new', assignee: 'Sam' }] };
  const s = { tickets: byKey(tk), epic: null, onJira: true, trackerKeys: new Set(['DS-1']), triage: { 'DS-1': before }, now: NOW, dry: false };
  const as = drive(decideOutsideBlockers, s, { 'read-blockers': { unread: [], why: '' }, triage: { 'DS-1': after } });
  t('a ticket with outside blockers is read again, and its record read after the read', j(types(as)), j(['read-blockers', 'triage', 'set']));
  t('and records them as read', j(sets(as)), j(['outside_blockers=[{"key":"X-9","category":"new","assignee":"Sam"}]']));
  const fresh = drive(decideOutsideBlockers, { ...s, tickets: byKey({ ...tk, outside_blockers_read: new Date(NOW - 60_000).toISOString() }) });
  t('one read within the intake interval is not read again', types(fresh).includes('read-blockers'), false);
  t('nothing is read off Jira', j(drive(decideOutsideBlockers, { ...s, onJira: false })), '[]');
  const unread = drive(decideOutsideBlockers, s, { 'read-blockers': { unread: ['DS-1'], why: 'jira 503' }, triage: { 'DS-1': before } });
  t('a failed read is said', lines(unread, 'epic-line')[0], 'outside blockers: not read, kept as they were and tried again in 15 minutes: jira 503');
}

// ---- outside holds ----
{
  const tk = held('A', 'X-1|X-2', { held_outside: 'X-1|X-2' });
  const rec = { blockers: [{ key: 'X-1', category: 'done', resolution: 'Done' }, { key: 'X-2', category: 'new' }] };
  const s = { tickets: byKey(tk), epic: null, triage: { A: rec }, defaultBranch: 'main', repoDefault: 'main', now: NOW, dry: false };
  const stamp = `outside_read=${new Date(NOW).toISOString()}`;
  const asked = [];
  const as = drive(decideOutsideHolds, s, { landed: (a) => { asked.push(a.key); return L(a.key === 'X-1'); } });
  t('DS-1107 every linked blocker, Done in Jira or not, is asked whether it landed', j(asked), '["X-1","X-2"]');
  t('one that landed is lifted, the rest still hold, and when they were read is kept', j(sets(as)), j(['held_by=X-2', 'held_outside=X-2', stamp]));
  t('and it says so', lines(as, 'epic-line')[0], 'outside hold: A: X-1 Done and on main; still held behind X-2');
  // DS-1140 AC4: under wait-graph-dead-roots at on, a landed blocker the wait graph gives the person keeps its hold.
  const owner = (who, outside = false) => ({ landed: (a) => L(a.key === 'X-1'), 'edge-owner': (a) => (a.blocker === 'X-1' ? { owner: who, outside } : null) });
  const mine = drive(decideOutsideHolds, { ...s, deadRoots: 'on' }, owner('person'));
  t('DS-1140 AC4 a landed outside blocker that is the person\'s to move keeps the hold at on', j(sets(mine)), j([stamp]));
  t('DS-1140 AC3 one that is desk\'s is lifted as before', j(sets(drive(decideOutsideHolds, { ...s, deadRoots: 'on' }, owner('desk')))), j(['held_by=X-2', 'held_outside=X-2', stamp]));
  t('DS-1140 one outside every batch is lifted as before', j(sets(drive(decideOutsideHolds, { ...s, deadRoots: 'on' }, owner('person', true)))), j(['held_by=X-2', 'held_outside=X-2', stamp]));
  const shadowed = drive(decideOutsideHolds, { ...s, deadRoots: 'shadow' }, owner('person'));
  t('DS-1140 at shadow it is lifted as before, and the line says it would have been kept',
    `${j(sets(shadowed))} ${lines(shadowed, 'epic-line')[0]}`, `${j(['held_by=X-2', 'held_outside=X-2', stamp])} outside hold (shadow wait-graph-dead-roots): would keep A held behind X-1: a person moves it next in the wait graph`);
  t('DS-1140 at off the owner is never asked', types(drive(decideOutsideHolds, s, owner('person'))).includes('edge-owner'), false);
  const all =drive(decideOutsideHolds, { ...s, triage: { A: { blockers: [rec.blockers[0]] } } }, { landed: L(true) });
  t('lifting the last releases it to the front', j(types(all.filter((a) => !['epic-merged', 'other-repo', 'landed'].includes(a.type)))), j(['set', 'front', 'epic-line']));
  // A release by hand leaves held_outside behind; a capacity hold set since is ended only by queue.mjs release.
  const cap = { key: 'A', state: 'parked', park: { question: 'held for capacity: other work', kind: 'capacity', from: 'triaged' }, held_outside: 'X-1' };
  const capAs = drive(decideOutsideHolds, { ...s, tickets: byKey(cap), triage: { A: { blockers: [rec.blockers[0]] } } }, { landed: L(true) });
  t('issue-1959 a stale outside blocker landing never releases a capacity hold', j(types(capAs).filter((x) => ['set', 'front'].includes(x))), '[]');
  const away = drive(decideOutsideHolds, s, { 'other-repo': (a) => a.key === 'X-1', landed: (a) => { if (a.key === 'X-1') throw new Error('asked'); return L(false); } });
  t('Done in another repo lifts it with no landed read', lines(away, 'epic-line')[0], 'outside hold: A: X-1 Done in Jira, in another repo; still held behind X-2');
  const none = drive(decideOutsideHolds, s);
  t('nothing lifted, nothing said', j(lines(none, 'epic-line')), '[]');
  t('only when they were read is kept', j(sets(none)), j([stamp]));
  const both = { blockers: [rec.blockers[0], { key: 'X-2', category: 'done', resolution: 'Done' }] };
  const three = { ...s, tickets: byKey(tk, { ...tk, key: 'B' }, { ...tk, key: 'C' }), triage: { A: both, B: both, C: both } };
  const reads = [];
  const gh = { landed: (a) => { reads.push(`landed ${a.key}`); return L(false); }, 'epic-merged': (a) => { reads.push(`epic ${a.key}`); return false; } };
  drive(decideOutsideHolds, three, gh);
  t('DS-815 AC3 three tickets held behind the same two blockers ask GitHub once per blocker, and a Done one only whether it landed', j(reads), j(['landed X-1', 'landed X-2']));
  reads.length = 0;
  const readAt = (ago) => ({ ...tk, outside_read: new Date(NOW - ago).toISOString() });
  const later = drive(decideOutsideHolds, { ...three, tickets: byKey(readAt(60_000), { ...readAt(60_000), key: 'B' }, { ...readAt(60_000), key: 'C' }) }, gh);
  t('DS-815 AC3 and not again within the recheck interval', j(reads), '[]');
  t('so nothing is written', j(sets(later)), '[]');
  drive(decideOutsideHolds, { ...three, tickets: byKey(readAt(IDLE_RECHECK_MS - 1000)) }, gh);
  t('DS-815 AC3 not a second before the interval has passed', j(reads), '[]');
  drive(decideOutsideHolds, { ...three, tickets: byKey(readAt(IDLE_RECHECK_MS)) }, gh);
  t('DS-815 AC1 once the interval has passed, they are asked again', j(reads), j(['landed X-1', 'landed X-2']));
  reads.length = 0;
  const open = { blockers: [{ key: 'X-1', category: 'new' }, { key: 'X-2', category: 'new' }] };
  drive(decideOutsideHolds, { ...three, triage: { A: open, B: open, C: open } }, gh);
  t('DS-815 AC3 one not Done is asked once per pass whether it landed through its epic PR, and (DS-1107) once whether git has it on the base', j(reads), j(['epic X-1', 'epic X-2', 'landed X-1', 'landed X-2']));
  reads.length = 0;
  const openLater = drive(decideOutsideHolds, { ...three, triage: { A: open, B: open, C: open }, tickets: byKey(readAt(60_000), { ...readAt(60_000), key: 'B' }, { ...readAt(60_000), key: 'C' }) }, gh);
  t('DS-815 its own batch landing through its epic PR is read from disk on every pass, within the interval too (its GitHub read keeps its own interval, pass.mjs epicMerged)', j(reads), j(['epic X-1', 'epic X-2']));
  t('and asking it moves no ticket\'s clock', j(sets(openLater)), '[]');
  reads.length = 0;
  // A, not read within the interval, asks X-1; B, read a minute ago, picks up that answer, but X-2 is
  // B's alone and was not asked, so B's clock stays where it was, and X-2 is asked once B's interval passes.
  const sharedFirst = { ...tk, held_by: 'X-1', held_outside: 'X-1' };
  const shared = drive(decideOutsideHolds, { ...three, tickets: byKey(sharedFirst, { ...readAt(60_000), key: 'B' }), triage: { A: { blockers: [rec.blockers[0]] }, B: both } }, gh);
  t('DS-815 an answer another ticket fetched does not restart the clock of one whose blockers were not all asked', j(reads), j(['landed X-1']));
  t('so only the ticket that asked is stamped', j(shared.filter((a) => a.type === 'set').map((a) => a.key)), j(['A']));
  reads.length = 0;
  const fresh = drive(decideOutsideHolds, { ...s, tickets: byKey(readAt(60_000)), triage: { A: { blockers: [rec.blockers[0]] } } }, { ...gh, 'other-repo': (a) => a.key === 'X-1' });
  t('a blocker that needs no GitHub read still lifts within the interval', lines(fresh, 'epic-line')[0], 'outside hold: A: X-1 Done in Jira, in another repo; X-2 no longer linked as a blocker; RELEASED');
  t('and the release clears when they were read', sets(fresh).includes('outside_read=null'), true);
  // #1942: a ticket moved into a feature batch, held outside on blockers not Done in Jira whose code is on
  // that batch's base only (git's onBase, its PRs' heads there), is released at the next pass, read
  // against that base, not main.
  const moved = held('SV-4225', 'SV-4222|SV-4327', { held_outside: 'SV-4222|SV-4327', moved_from: { batch: null, base: 'main' } });
  const feat = { ...s, tickets: byKey(moved), defaultBranch: 'feat/SV-4221-pause', triage: { 'SV-4225': { blockers: [{ key: 'SV-4222', category: 'indeterminate' }, { key: 'SV-4327', category: 'new' }] } } };
  const featAs = drive(decideOutsideHolds, feat, { landed: L(true) });
  t('#1942 AC1 blockers on the feature base only release a ticket moved into its batch', j(sets(featAs)), j(['state=triaged', 'park=null', 'held_by=null', 'held_outside=null', 'outside_read=null']));
  t('#1942 AC1 and the line names that base', lines(featAs, 'epic-line')[0], 'outside hold: SV-4225: SV-4222, SV-4327 merged and on feat/SV-4221-pause, though not Done in Jira; RELEASED');
}

// DS-811: a DS-705-shaped hold. The blocker is Done, and its PR merged into a feature base that has no
// promotion PR. A day after it was resolved, the pass records the base on the ticket and says so once.
{
  const base = { branch: 'feat/DS-631-levers', pr: null, state: 'none' };
  const tk = held('DS-705', 'DS-692', { held_outside: 'DS-692' });
  const rec = (hours) => ({ blockers: [{ key: 'DS-692', category: 'done', resolution: 'Done', resolved: new Date(NOW - hours * 3600_000).toISOString() }] });
  const snap = (hours, ticket = tk) => ({ tickets: byKey(ticket), epic: null, triage: { 'DS-705': rec(hours) }, defaultBranch: 'main', repoDefault: 'main', now: NOW, dry: false });
  // Each pass that asks whether the blocker landed also stamps when it did (DS-815's outside_read).
  const stamp = `outside_read=${new Date(NOW).toISOString()}`;
  const asked = [];
  const as = drive(decideOutsideHolds, snap(48), { unpromoted: (a) => { asked.push(a.key); return base; } });
  const since = new Date(NOW - 48 * 3600_000).toISOString();
  t('DS-811 AC1 a Done blocker not landed a day on is asked where its code is', j(asked), '["DS-692"]');
  t('DS-811 AC1 the base and its promotion PR are recorded on the held ticket, which stays held',
    j(sets(as)), j([`unpromoted=${JSON.stringify({ 'DS-692': { ...base, since } })}`, stamp]));
  t('DS-811 AC1 and it is said once', lines(as, 'epic-line').join(),
    'outside hold: DS-705: DS-692 Done since 2026-11-16, its code on feat/DS-631-levers with no promotion PR: raised once, in needs-you');
  const young = drive(decideOutsideHolds, snap(23), { unpromoted: () => { throw new Error('asked'); } });
  t('DS-811 AC2 Done under a day: nothing asked, recorded or said', j([young.filter((a) => !['epic-merged', 'other-repo', 'landed', 'set'].includes(a.type)), sets(young)]), j([[], [stamp]]));
  const recorded = { ...tk, unpromoted: { 'DS-692': { ...base, since } } };
  const again = drive(decideOutsideHolds, snap(48, recorded), { unpromoted: base });
  t('DS-811 AC5 the next pass finds it again and raises nothing, nor writes it', j([sets(again), lines(again, 'epic-line')]), j([[stamp], []]));
  const opened = drive(decideOutsideHolds, snap(48, { ...recorded, unpromoted: { 'DS-692': { ...base, since, promote: 12 } } }), { unpromoted: { ...base, pr: 12, state: 'red' } });
  t('DS-811 a promotion PR that changed state is written, the PR asked for kept, and not said again',
    j([sets(opened), lines(opened, 'epic-line')]), j([[`unpromoted=${JSON.stringify({ 'DS-692': { ...base, pr: 12, state: 'red', since, promote: 12 } })}`, stamp], []]));
  const unread = drive(decideOutsideHolds, snap(48, recorded), { unpromoted: null });
  t('DS-811 a read that failed keeps what was recorded', j(sets(unread)), j([stamp]));
  const noLanded = drive(decideOutsideHolds, snap(48, recorded), { landed: null, unpromoted: () => { throw new Error('asked'); } });
  t('DS-811 so does a landed read that failed, with nothing said', j([sets(noLanded), lines(noLanded, 'epic-line')]), j([[stamp], []]));
  const recent = { ...recorded, outside_read: new Date(NOW - 60_000).toISOString() };
  const throttledReads = [];
  const throttled = drive(decideOutsideHolds, snap(48, recent), { landed: (a) => { throttledReads.push(`landed ${a.key}`); return L(false); }, unpromoted: (a) => { throttledReads.push(`unpromoted ${a.key}`); return base; } });
  t('DS-811 within the recheck interval nothing is asked, and the record is kept, unwritten and unsaid', j([throttledReads, sets(throttled), lines(throttled, 'epic-line')]), '[[],[],[]]');
  const landed = drive(decideOutsideHolds, snap(48, recorded), { landed: L(true) });
  t('DS-811 once it lands the record is dropped and the hold lifted', j(sets(landed)), j(['unpromoted=null', 'state=triaged', 'park=null', 'held_by=null', 'held_outside=null', 'outside_read=null']));
  const into = [];
  drive(decideOutsideHolds, { ...snap(48), defaultBranch: 'feat/DS-700-other', repoDefault: 'main' }, { unpromoted: (a) => { into.push(a.into); return base; } });
  t('DS-811 in a named batch its promotion PR is read into the repo default branch, which needs-you promotes into, not the batch base', j(into), '["main"]');
  t('DS-811 a dry run says it and writes nothing', j([sets(drive(decideOutsideHolds, { ...snap(48), dry: true }, { unpromoted: base })), lines(drive(decideOutsideHolds, { ...snap(48), dry: true }, { unpromoted: base }), 'epic-line')[0]?.startsWith('outside hold (dry run): DS-705')]), '[[],true]');
  // DS-947: its branch's promotion PR into the default branch has merged, and the batch base has not synced it yet.
  const promoted = { ...base, pr: 871, state: 'merged' };
  const named = { ...snap(48), defaultBranch: 'feat/DS-691-desk-app', repoDefault: 'main' };
  const waits = drive(decideOutsideHolds, named, { landed: L(false), unpromoted: promoted });
  t('DS-947 AC1 a merged promotion raises nothing: the hold stays, waiting for the base to sync', j([sets(waits), lines(waits, 'epic-line')]), j([[stamp], []]));
  const raisedBefore = drive(decideOutsideHolds, { ...named, tickets: byKey(recorded) }, { landed: L(false), unpromoted: promoted });
  t('DS-947 AC1 and a promote item raised before it merged is dropped, the ticket still held', j([sets(raisedBefore), lines(raisedBefore, 'epic-line')]), j([['unpromoted=null', stamp], []]));
  const synced = drive(decideOutsideHolds, named, { landed: L(true), unpromoted: () => { throw new Error('asked'); } });
  t('DS-947 AC2 once the base holds it the hold lifts', j(sets(synced)), j(['state=triaged', 'park=null', 'held_by=null', 'held_outside=null', 'outside_read=null']));
}

// DS-1107: git, not Jira, says whether a blocker in no batch is on the held ticket's base.
{
  const tk = held('A', 'X-1', { held_outside: 'X-1' });
  const snap = (category, ticket = tk) => ({ tickets: byKey(ticket), epic: null, triage: { A: { blockers: [{ key: 'X-1', category, ...(category === 'done' ? { resolution: 'Done' } : {}) }] } },
    defaultBranch: 'feat/x', repoDefault: 'main', now: NOW, dry: false });
  const released = ['state=triaged', 'park=null', 'held_by=null', 'held_outside=null', 'outside_read=null'];
  const merged = drive(decideOutsideHolds, snap('indeterminate'), { landed: L(true) });
  t('DS-1107 AC1 a blocker still in progress in Jira whose PR is on the feature base lifts the hold', j(sets(merged)), j(released));
  t('DS-1107 AC1 and it says why', lines(merged, 'epic-line')[0], 'outside hold: A: X-1 merged and on feat/x, though not Done in Jira; RELEASED');
  // An epic not Done: a merged slice promotion PR names it, so git would say it is on the base before its last child is.
  const epicSnap = { ...snap('indeterminate'), triage: { A: { blockers: [{ key: 'X-1', category: 'indeterminate', type: 'Epic' }] } } };
  const epicHeld = drive(decideOutsideHolds, epicSnap, { landed: () => { throw new Error('asked'); } });
  t('DS-1107 an epic not Done in Jira is not lifted by git (a slice promotion names it): only its epic PR lands it', j(sets(epicHeld)), '[]');
  t('DS-1107 and its epic PR merging still lifts it', lines(drive(decideOutsideHolds, epicSnap, { 'epic-merged': true, landed: () => { throw new Error('asked'); } }), 'epic-line')[0],
    'outside hold: A: X-1 landed on main through its epic PR; RELEASED');
  const more = drive(decideOutsideHolds, snap('indeterminate'), { landed: L(false, [13], true) });
  t('DS-1107 one not Done with a PR still open beside the merged one still holds', j(sets(more)), j([`outside_read=${new Date(NOW).toISOString()}`]));
  const onMain = drive(decideOutsideHolds, snap('indeterminate'), { landed: L(false) });
  t('DS-1107 AC2 one merged only into main, not the feature base, still holds', j([sets(onMain), lines(onMain, 'epic-line')]), j([[`outside_read=${new Date(NOW).toISOString()}`], []]));
  const noPr = drive(decideOutsideHolds, snap('indeterminate'), { landed: L(true, [], false) });
  t('DS-1107 one not Done with no PR at all is not landed by git', j(sets(noPr)), j([`outside_read=${new Date(NOW).toISOString()}`]));
  const doneNoPr = drive(decideOutsideHolds, snap('done'), { landed: L(true, [], false) });
  t('DS-1107 AC3 one Done in Jira with no PR lifts the hold', j(sets(doneNoPr)), j(released));
  const stamp = `outside_read=${new Date(NOW).toISOString()}`;
  const open = drive(decideOutsideHolds, snap('done'), { landed: L(false, [12]) });
  t('DS-1107 AC4 one Done with its PR still open holds, and its PR is recorded', j(sets(open)), j(['open_blocker_pr={"X-1":[12]}', stamp]));
  t('DS-1107 AC4 and one ask names it', j(lines(open, 'epic-line')), j(['outside hold: A: X-1 is Done in Jira, but PR #12 naming it is still open, so its code is not on feat/x: raised once, in needs-you']));
  const resolvedLong = { ...snap('done'), triage: { A: { blockers: [{ key: 'X-1', category: 'done', resolution: 'Done', resolved: new Date(NOW - 48 * 3600_000).toISOString() }] } } };
  const alone = drive(decideOutsideHolds, resolvedLong, { landed: L(false, [12]), unpromoted: () => { throw new Error('asked'); } });
  t('DS-1107 AC4 the open-PR ask stands alone: no promotion of an older PR is asked about beside it', j(sets(alone)), j(['open_blocker_pr={"X-1":[12]}', stamp]));
  const promo = { branch: 'feat/other', pr: 7, state: 'open', since: new Date(NOW - 48 * 3600_000).toISOString(), promote: 7 };
  const promoted = drive(decideOutsideHolds, { ...resolvedLong, tickets: byKey({ ...tk, unpromoted: { 'X-1': promo } }) }, { landed: L(false, [12]), unpromoted: () => { throw new Error('asked'); } });
  t('DS-1107 AC4 a promotion the person already asked for is kept, unwritten, while the open PR is asked about', j(sets(promoted)), j(['open_blocker_pr={"X-1":[12]}', stamp]));
  const recorded = { ...tk, open_blocker_pr: { 'X-1': [12] } };
  const again = drive(decideOutsideHolds, snap('done', recorded), { landed: L(false, [12]) });
  t('DS-1107 AC4 the next pass raises nothing again, nor writes it', j([sets(again), lines(again, 'epic-line')]), j([[stamp], []]));
  const unread = drive(decideOutsideHolds, snap('done', recorded), { landed: null });
  t('DS-1107 a read that failed keeps the record', j(sets(unread)), j([stamp]));
  const landedAfter = drive(decideOutsideHolds, snap('done', recorded), { landed: L(true) });
  t('DS-1107 AC4 once it merges the record goes and the hold lifts', j(sets(landedAfter)), j(['open_blocker_pr=null', ...released]));
  const unlinked = drive(decideOutsideHolds, { ...snap('done', recorded), triage: { A: { blockers: [] } } }, { landed: () => { throw new Error('asked'); } });
  t('DS-1107 AC5 a removed link ends the hold with no read, and its record goes', j([sets(unlinked), lines(unlinked, 'epic-line')]),
    j([['open_blocker_pr=null', ...released], ['outside hold: A: X-1 no longer linked as a blocker; RELEASED']]));
}

// ---- merge holds ----
{
  const tk = { key: 'A', state: 'running', merge_after: 'P-1|G-2' };
  const rec = {
    blockers: [{ key: 'P-1', category: 'done', labels: ['my-step'] }, { key: 'G-2', category: 'done', resolution: 'Done' }],
    blocker_needs: { 'G-2': { needs: 'merge', why: 'its API' } },
  };
  const s = { tickets: byKey(tk), triage: { A: rec }, stepLabels: ['my-step'], inputLabels: [], dry: false };
  const asked = [];
  const as = drive(decideMergeHolds, s, { 'landed-here': (a) => { asked.push(a.key); return false; } });
  t('a step Done is lifted with no landed read; a triage gate is asked whether it landed', j(asked), '["G-2"]');
  t('and the gate not landed still holds the merge', j([sets(as), lines(as, 'epic-line')]), j([['merge_after=G-2'], ['merge hold: A: P-1 Done; still merges only after G-2']]));
  const free = drive(decideMergeHolds, s, { 'landed-here': true });
  t('both lifted frees the merge', lines(free, 'epic-line')[0], 'merge hold: A: P-1, G-2 Done; free to merge');
  const closed = { ...rec, blockers: [rec.blockers[0], { ...rec.blockers[1], resolution: 'Won\'t Do' }] };
  const never = drive(decideMergeHolds, { ...s, triage: { A: closed } }, { 'landed-here': () => { throw new Error('asked'); } });
  t('a gate closed without shipping is not asked and still holds', j(sets(never)), '["merge_after=G-2"]');
  const cut = drive(decideMergeHolds, { ...s, triage: { A: { ...rec, blockers: [] } } }, { 'landed-here': () => { throw new Error('asked'); } });
  t('keys no longer linked are lifted with no read', j([sets(cut), lines(cut, 'epic-line')]), j([['merge_after=null'], ['merge hold: A: P-1, G-2 no longer linked as a blocker; free to merge']]));
  t('a record whose blockers were not read lifts nothing', j(drive(decideMergeHolds, { ...s, triage: { A: {} } })), '[]');
  const merged = { ...tk, state: 'done', merged_at: '2026-12-19T08:00:00.000Z', result: { pr: 7 }, pr_status: { pr: 7, state: 'MERGED' } };
  t('a merged ticket waits on nothing', j(drive(decideMergeHolds, { ...s, tickets: byKey(merged) })), '[]');
  // Requeued since it merged, its merge_after kept: the merge driver holds its new PR by it.
  const again = { ...merged, result: { pr: 12 }, pr_status: { pr: 12, state: 'OPEN', at: '2026-12-20T08:00:00.000Z' } };
  t('one requeued since is lifted for its new PR, open or still being built', j([again, { ...again, state: 'running' }].map((x) => sets(drive(decideMergeHolds, { ...s, tickets: byKey(x) }, { 'landed-here': true })))), j([['merge_after=null'], ['merge_after=null']]));
  const reads = (x) => drive(decideOutsideBlockers, { ...s, tickets: byKey(x), epic: null, onJira: true, trackerKeys: new Set(['A']), now: NOW }, { 'read-blockers': { unread: [], why: '' }, triage: { A: rec } }).filter((a) => a.type === 'read-blockers').map((a) => a.keys);
  t('and its blockers are read from Jira again, which a merged one\'s are not', j([reads(again), reads(merged)]), j([[['A']], []]));
}

// ---- merge-order holds ----
{
  const later = { key: 'B', state: 'done', result: { pr: 12 }, merge_order: 'A|C' };
  const s = (a, c = { key: 'C', state: 'running' }) => ({ tickets: byKey(later, a, ...(c ? [c] : [])), dry: false });
  const open = drive(decideMergeOrder, s({ key: 'A', state: 'done', result: { pr: 11 } }), {}, false);
  t('DS-1031 AC2 while the earlier PR is unmerged the merge order holds', j(open), '[]');
  const one = drive(decideMergeOrder, s({ key: 'A', state: 'done', result: { pr: 11 }, merged_at: '2026-11-28T10:00:00Z' }), {}, false);
  t('DS-1031 AC2 the pass after it merges lifts that one, the rest still held', j([sets(one), lines(one, 'out')]), j([['merge_order=C'], ['merge order: B: A merged; still merges only after C']]));
  const all = drive(decideMergeOrder, s({ key: 'A', state: 'done', merged_at: 'x' }, null), {}, false);
  t('DS-1031 a ticket named that left the batch holds nothing', j([sets(all), lines(all, 'out')]), j([['merge_order=null'], ['merge order: B: A merged; C no longer in this batch; free to merge']]));
  const noPr = drive(decideMergeOrder, s({ key: 'A', state: 'done', result: { pr: null } }, null), {}, false);
  t('DS-1031 a ticket named that finished with no PR lands nothing, so it holds nothing', j([sets(noPr), lines(noPr, 'out')]), j([['merge_order=null'], ['merge order: B: A done with no PR; C no longer in this batch; free to merge']]));
  const by = drive(decideMergeOrder, s({ key: 'A', state: 'done', done_by: 'Z' }), {}, false);
  t('DS-1031 one done by another ticket\'s PR holds until that PR merges', j(by), '[]');
  const again = drive(decideMergeOrder, s({ key: 'A', state: 'running', merged_at: '2026-11-28T10:00:00Z', merged_pr: [11] }), {}, false);
  t('DS-1031 one merged once and requeued since holds until its current PR merges', j(again), '[]');
  const reopened = drive(decideMergeOrder, s({ key: 'A', state: 'done', result: { pr: 13 }, merged_at: '2026-11-28T10:00:00Z', merged_pr: [11], pr_status: { pr: 13, state: 'OPEN', at: '2026-11-28T12:00:00Z' } }), {}, false);
  t('DS-1031 and still holds once that round is done on an unmerged PR', j(reopened), '[]');
  const dry = drive(decideMergeOrder, { ...s({ key: 'A', merged_at: 'x' }, null), dry: true }, {}, false);
  t('DS-1031 a dry run writes nothing', j(sets(dry)), '[]');
}

// ---- a parked ticket's file claims ----
// A ticket parked past §3b's hours stops holding back the tickets it shares files with.
{
  const H = 3600e3;
  const hoursAgo = (h) => new Date(NOW - h * H).toISOString();
  const holder = (h, fields = {}) => ({ key: 'P', state: 'parked', park: { question: 'which colour?', since: hoursAgo(h) }, collides_with: 'B|C', ...fields });
  const later = { key: 'B', state: 'done', result: { pr: 12 }, collides_with: 'P', merge_order: 'P|A' };
  const startHeld = held('C', 'P|A', { collides_with: 'P', overlap_held: 'P' });
  // Each held ticket's triage record reads, with no Jira blocker: one that does not read keeps its claims.
  const read0 = { B: { blockers: [] }, C: { blockers: [] } };
  const snap = (p, more = {}) => ({ tickets: byKey(p, later, startHeld, { key: 'A', state: 'running' }), feature: false, releaseMs: 12 * H, now: NOW, dry: false, ...more, triage: { ...read0, ...more.triage } });
  const run = (s) => drive(decideClaimRelease, s, {}, false);
  const fresh = run(snap(holder(11)));
  t('DS-1161 AC1 a ticket parked under the hours keeps its file claims', j(fresh), '[]');
  const old = run(snap(holder(13)));
  t('DS-1161 AC1 one parked past them frees the merge order and the start hold on it, others kept',
    j(old.filter((a) => a.type === 'set').map((a) => [a.key, a.fields])), j([['B', ['merge_order=A', 'freed_from=P']], ['C', ['held_by=A', 'freed_from=P']]]));
  const before = run({ ...snap(holder(13)), tickets: byKey(holder(13), { key: 'A', state: 'running' }, held('C', 'P|A', { collides_with: 'P', overlap_held: 'P|A', freed_from: 'Z' })) });
  t('DS-1161 AC1 freed_from keeps what it named, so the merge driver\'s --deps skip the parked one too', j(before.find((a) => a.type === 'set')?.fields), j(['held_by=A', 'freed_from=Z|P']));
  // A start hold plan-batch did not record as a shared file's alone (overlap_held) may be a person's
  // `queue.mjs hold`, or one planned before the field: it stays.
  const explicit = run({ ...snap(holder(13)), tickets: byKey(holder(13), { key: 'A', state: 'running' }, held('C', 'P|A', { collides_with: 'P' })) });
  t('DS-1161 AC1 a start hold not named in overlap_held is kept, a person\'s queue.mjs hold included', j(explicit), '[]');
  // Each release is written only while the record it was decided on stands, checked again under the
  // queue lock: a `queue.mjs hold C P` landing meanwhile takes P out of overlap_held, held_by unchanged.
  // The flush checks it against the ticket as the release leaves it (tests/test_queue_writer.mjs DS-1161).
  const guard = old.find((a) => a.type === 'set' && a.key === 'C')?.when;
  const cur = (c, p = holder(13)) => ({ tickets: byKey(p, c) });
  const releasedC = { ...startHeld, held_by: 'A', freed_from: 'P' };
  t('DS-1161 AC1 a release carries its guard, which holds before and after its own write',
    typeof guard === 'function' && guard(startHeld, cur(startHeld)) && guard(releasedC, cur(releasedC)), true);
  const personHeld = { ...releasedC, overlap_held: null };
  t('DS-1161 AC1 a person\'s hold landing meanwhile keeps the release from being written', guard(personHeld, cur(personHeld)), false);
  const claimedNow = holder(13, { park: { question: 'q', since: hoursAgo(13), claim: { session: 's-1', at: hoursAgo(0) } } });
  t('DS-1161 AC1 so does a session claiming the parked one meanwhile', guard(releasedC, cur(releasedC, claimedNow)), false);
  t('DS-1161 AC1 and the parked one resuming meanwhile', guard(releasedC, cur(releasedC, { ...holder(13), state: 'running', park: null })), false);
  const repark = { ...startHeld, park: { question: `${HELD_PREFIX}: blocked by P, A, Z` } };
  t('DS-1161 AC1 and a person\'s hold naming another blocker meanwhile, which writes a new park', guard(repark, cur(repark)), false);
  t('DS-1161 AC1 a release that frees its ticket leaves park null, which its guard holds for', guard({ ...releasedC, park: null }, cur(releasedC)), true);
  t('DS-1161 AC1 a merge-order release alone guards only the parked one', claimReleaseStands([], ['P'])({ key: 'B', merge_order: 'A' }, cur(later)), true);
  t('DS-1161 AC1 each release line names its ticket, so the pass says it only once its write is kept', j(old.filter((a) => a.type === 'out').map((a) => a.key)), j(['B', 'C']));
  t('DS-1161 AC1 and each release is logged', j(lines(old, 'out')), j([
    'file claims released: B no longer waits on P (parked 13 h) for the files they share, parked past §3b\'s 12 h',
    'file claims released: C no longer waits on P (parked 13 h) for the files they share, parked past §3b\'s 12 h']));
  const jira = run(snap(holder(13), { triage: { B: { blockers: [{ key: 'P', category: 'indeterminate' }] } } }));
  t('DS-1161 AC1 a Jira blocker is no file claim, so it still holds', j(jira.filter((a) => a.type === 'set').map((a) => a.key)), '["C"]');
  const inherited = run(snap(holder(13), { containers: { S: { subtasks: ['C'], blocked_by: [{ key: 'P' }] } } }));
  t('DS-1161 AC1 nor is one its container story hands it', j(inherited.filter((a) => a.type === 'set').map((a) => a.key)), '["B"]');
  const viaStory = run(snap(holder(13), { triage: { C: { blockers: [{ key: 'S' }] } }, containers: { S: { subtasks: ['P'], blocked_by: [] } } }));
  t('DS-1161 AC1 nor a subtask of a container story it is blocked by', j(viaStory.filter((a) => a.type === 'set').map((a) => a.key)), '["B"]');
  // triage.sh sets a ticket's record aside for its run (up to 600 s), and a failed run leaves none: its
  // Jira blockers cannot be read, so a parked one it shares files with must not be freed as a file claim.
  const keyed = (as) => j(as.filter((a) => a.type === 'set').map((a) => a.key));
  t('DS-1161 AC1 a ticket whose triage record does not read (mid-triage, or a failed run) keeps its claims', keyed(run(snap(holder(13), { triage: { B: null, C: null } }))), '[]');
  t('DS-1161 AC1 so does one whose record has no blocker list read', keyed(run(snap(holder(13), { triage: { B: { facts_error: 'jira 503' }, C: { blockers: 'unread' } } }))), '[]');
  t('DS-1161 AC1 only the ticket whose record does not read keeps them', keyed(run(snap(holder(13), { triage: { C: null } }))), '["B"]');
  // triage.sh's model writes the record with no `blockers` key; ticket-facts.mjs adds it later, so a run
  // failing between them leaves a record whose Jira blockers were never read.
  const modelOnly = run(snap(holder(13), { triage: { B: { lane: 'A', blocker_needs: {} } } }));
  t('DS-1161 AC1 so does one whose record the model wrote and ticket-facts never read, its merge order kept', keyed(modelOnly), '["C"]');
  t('DS-1161 AC1 a key no tracker holds (links n/a) has no Jira blockers, so its claims are freed', keyed(run(snap(holder(13), { triage: { B: { links: 'n/a' } } }))), '["B","C"]');
  const heldGuard = old.find((a) => a.type === 'set' && a.key === 'C')?.when;
  const setZ = { ...releasedC, held_by: 'P|Z' };
  t('DS-1161 AC1 a person\'s set held_by=P|Z landing meanwhile keeps the release from being written', heldGuard(setZ, cur(setZ)), false);
  const noShare = run({ ...snap(holder(13)), tickets: byKey(holder(13), { ...later, collides_with: null }) });
  t('DS-1161 AC1 a merge order on a ticket it shares no file with is left', j(noShare), '[]');
  const feature = run(snap(holder(13), { feature: true }));
  t('DS-1161 AC1 in a feature batch a start hold stays, the plan may order it, the merge order goes', j(feature.filter((a) => a.type === 'set').map((a) => [a.key, a.fields])), j([['B', ['merge_order=A', 'freed_from=P']]]));
  const claimed = run(snap(holder(13, { park: { question: 'q', since: hoursAgo(13), claim: { session: 's-1', at: hoursAgo(1) } } })));
  t('DS-1161 AC1 a park a session has claimed is being worked, so it keeps its claims', j(claimed), '[]');
  t('DS-1161 AC1 at 0 hours nothing is ever released', j(run(snap(holder(1000), { releaseMs: 0 }))), '[]');
  t('DS-1161 AC1 a dry run writes nothing and says what it would free', j([sets(run(snap(holder(13), { dry: true }))), lines(run(snap(holder(13), { dry: true })), 'out').length]), j([[], 2]));
  t('DS-1161 AC1 a park with no time recorded is not released', j(run(snap(holder(13, { park: { question: 'q' } })))), '[]');
  // AC2: once released, a resumed holder claims nothing back: the freed ticket's merge order is not
  // restored, and the holder's branch meets what merged as any conflict does.
  const resumed = run({ ...snap(holder(13)), tickets: byKey({ ...holder(13), state: 'running', park: null }, { ...later, merge_order: 'A' }, held('C', 'A', { collides_with: 'P', overlap_held: 'P' })) });
  t('DS-1161 AC2 a resumed holder takes no released claim back', j(resumed), '[]');
}

// ---- DS-895: a park's kind ----
// AC1: a ticket held behind a sibling, its park question since reworded, still reads as held.
{
  const sib = { key: 'S-1', state: 'running' };
  const was = held('A', 'S-1', { park: { question: `${HELD_PREFIX}: blocked by S-1`, kind: 'hold' } });
  const reworded = { ...was, park: { question: 'waits for S-1 to merge, then starts', kind: 'hold' } };
  const qOf = (x) => ({ tickets: byKey(sib, x) });
  t('DS-895 AC1 a hold whose question was reworded is still held', isHeld(reworded), true);
  t('DS-895 AC1 and desk-q shows it as it showed the hold before the rewording', `${shownState(qOf(reworded), reworded)}`, `${shownState(qOf(was), was)}`);
  t('DS-895 AC1 a cleared condition does not settle it as a park of its own',
    j(settles(clears(clearsSnap(byKey(sib, { ...reworded, park: { ...reworded.park, clears_when: PR_MERGED } })), { check: { holds: true } }))), '[]');
  t('DS-895 AC1 a park of its own whose question opens like a hold is not one', isHeld({ key: 'B', state: 'parked', park: { question: `${HELD_PREFIX}?`, kind: 'question' } }), false);
}
// AC3: a park recorded before parks carried their kind, or taken in from a park file holding only a
// question, gets the kind its question opens as.
{
  const kinds = (qs) => qs.map((x) => newPark(x).kind).join(' ');
  t('DS-895 AC3 a park taken in from its question alone gets the kind the question opens as',
    kinds(['which colour?', "the person's step: apply the migration", `${HELD_PREFIX}: blocked by X-1`, `${STOPPED_PREFIX} at x`, `${HELD_PREFIX}: blocked until 2026-12-01 (label b)`, `${HELD_PREFIX}: ${badLabelText('b')}`]),
    'question person-step hold stopped date date');
  t('DS-895 AC3 a writer that names the kind records that kind', newPark(`${HELD_PREFIX}: blocked by X-1`, 'x', 'stopped').kind, 'stopped');
  t('DS-895 AC3 a park recorded with no kind is read by its question', j(['which colour?', `${HELD_PREFIX}: blocked by X-1`, `${STOPPED_PREFIX} at x`].map((x) => parkKind({ park: { question: x } }))), '["question","hold","stopped"]');
  t('DS-895 AC3 an unknown kind on a park is read by its question', parkKind({ park: { question: 'which colour?', kind: 'held' } }), 'question');
  t('DS-895 a person step is read by its kind, its question reworded or not',
    j([{ question: 'apply the migration on staging', kind: 'person-step' }, { question: "the person's step: apply the migration" }, { question: "the person's step: apply it", kind: 'question' }]
      .map((park) => personStepPark({ state: 'parked', park }))), '[true,true,false]');
}

// AC5: the decisions start no process, call no git, gh or Jira, and write nothing, the queue included.
{
  const { out, threw, calls } = withNoIo(() => [
    clears(clearsSnap(byKey(parked('A', PR_MERGED), parked('B', { kind: BASE_CONTAINS, branch: 'main' }))), { check: { holds: true } }),
    drive(decideLapsedRestates, { tickets: byKey(parked('U', { kind: 'unreadable', at: '2020-01-01T00:00:00Z' })), passAt: NOW, dry: false, usageHold: null }, {}, false),
    dates(dateSnap(byKey({ key: 'A', state: 'triaged' }), { A: { labels: ['blocked-until-2026-12-01'] } })),
    drive(decidePersonSteps, { tickets: byKey(held('A', 'P-1', { held_outside: 'P-1' })), triage: { A: { blockers: [{ key: 'P-1', category: 'new', labels: ['s'] }] } }, stepLabels: ['s'], inputLabels: [], dry: false }, {}, false),
    drive(decideOutsideBlockers, { tickets: byKey({ key: 'DS-1', state: 'triaged' }), epic: null, onJira: true, trackerKeys: new Set(['DS-1']), triage: { 'DS-1': { blockers: [{ key: 'X-9', category: 'new' }] } }, now: NOW, dry: false }),
    drive(decideOutsideHolds, { tickets: byKey(held('A', 'X-1', { held_outside: 'X-1' })), epic: null, triage: { A: { blockers: [{ key: 'X-1', category: 'done' }] } }, defaultBranch: 'main', repoDefault: 'main', now: NOW, dry: false }, { landed: L(true) }),
    drive(decideMergeHolds, { tickets: byKey({ key: 'A', state: 'running', merge_after: 'P-1' }), triage: { A: { blockers: [{ key: 'P-1', category: 'done' }] } }, stepLabels: [], inputLabels: [], dry: false }),
  ].map((as) => as.length));
  t('AC5 every decision returns its actions', out.every((n) => n > 0), true);
  t('AC5 and starts no process and writes no file on the way', j([threw, calls]), '[null,[]]');
}

// ---- parks claiming no database (DS-1617) ----
// AC2/AC3: a park saying the worktree has no database is checked against a fake container's database
// list; where it lists the ticket's per-ticket database, the ticket is requeued saying so, and its next
// briefing names the database and §4 Database migrate, never left for the person.
{
  const Q = "SV-1451's database-backed integration tests can't run because this worktree has no database of its own. Can one be set up, or will you run them yourself?";
  const noDb = (key, fields = {}) => ({ key, state: 'parked', lane: 'B', branch: `fix/${key}`, database: 'studia_web_sv_1451', park: { question: Q, since: '2026-12-12T16:30:00Z' }, ...fields });
  const snap = (tickets, more = {}) => ({ tickets, dry: false, passAt: '2026-12-12T17:00:00Z', container: 'studia-web-postgres-1', noDb: null, putOff: new Set(), ...more });
  const E = { configValues: (id) => (id === 'db-migrate-cmd' ? ['pnpm db:migrate'] : []), isNone: (v) => v === 'none' };
  const CONTAINER = ['postgres', 'studia_web', 'studia_web_sv_1451'];
  const asked = [];
  const fake = { 'db-exists': (a) => { asked.push(a.names); return { missing: a.names.filter((n) => !CONTAINER.includes(n)) }; } };
  const as = drive(decideDbParks, snap(byKey(noDb('SV-1451'))), fake);
  t('DS-1617 AC3 the fake container is asked for the ticket\'s database', j(asked), j([['studia_web_sv_1451']]));
  t('DS-1617 AC2 a database the container lists requeues the park', j(types(settles(as))), j(['requeue', 'set']));
  const cleared = JSON.parse(sets(as)[0].replace(/^cleared=/, '')).what;
  t('DS-1617 AC2 what cleared it names the database', /studia_web_sv_1451 exists in the container studia-web-postgres-1/.test(cleared), true);
  t('DS-1617 AC2 and the requeued round\'s briefing names it with the migrate command', /studia_web_sv_1451.*`pnpm db:migrate`/s.test(databaseBrief(E, noDb('SV-1451').database)), true);
  t('DS-1617 AC2 and the pass says why', lines(as)[0], 'SV-1451: parked saying it has no database, but studia_web_sv_1451 exists in studia-web-postgres-1: requeued');

  const gone = drive(decideDbParks, snap(byKey(noDb('SV-1', { database: 'studia_web_sv_1' }))), fake);
  t('DS-1617 one the container does not list is recorded checked, not requeued', j(types(settles(gone))), j(['set']));
  t('DS-1617 so the decider sorts it as any other park', /^park\.db_check=\{"found":false,"why":"studia_web_sv_1 is not in the container/.test(sets(gone)[0]), true);
  const down = { 'db-exists': { error: 'Error response from daemon: container is not running' } };
  const unread = drive(decideDbParks, snap(byKey(noDb('SV-1'))), down);
  t('DS-1617 an unread container is tried again next pass, not yet left for the person', j(sets(unread)), j(['park.db_read_errors=1']));
  const lastTry = drive(decideDbParks, snap(byKey(noDb('SV-1', { park: { question: Q, db_read_errors: DB_READ_TRIES - 1 } }))), down);
  t('DS-1617 and after DB_READ_TRIES passes unread it is recorded and left for the person', j([types(settles(lastTry)), /could not be read .*3 passes in a row/.test(sets(lastTry)[0])]), j([['set'], true]));
  t('DS-1617 a read that gives no answer never requeues', j(types(settles(drive(decideDbParks, snap(byKey(noDb('SV-1'))))))), j(['set']));
  t('DS-1617 a dry pass records no retry', j(sets(drive(decideDbParks, snap(byKey(noDb('SV-1')), { dry: true }), down))), '[]');
  const none = drive(decideDbParks, snap(byKey(noDb('SV-1', { database: 'none' }))), { 'db-exists': () => { throw new Error('read'); } });
  t('DS-1617 with no database recorded the container is not read', j(sets(none)), j([`park.db_check=${j({ found: false, why: 'setup recorded no per-ticket database for it', at: '2026-12-12T17:00:00Z' })}`]));
  const again = drive(decideDbParks, snap(byKey(noDb('SV-1', { prev_park: { question: Q } }))), { 'db-exists': () => { throw new Error('read'); } });
  t('DS-1617 a second such park after a requeue naming it is not requeued again', j(types(settles(again))), j(['set']));
  t('DS-1617 a checked park is not read again', j(drive(decideDbParks, snap(byKey(noDb('SV-1', { park: { question: Q, db_check: { found: false } } }))))), '[]');
  t('DS-1617 nor a lane C one', j(drive(decideDbParks, snap(byKey(noDb('SV-1', { lane: 'C' }))))), '[]');
  t('DS-1617 nor another question', j(drive(decideDbParks, snap(byKey(noDb('SV-1', { park: { question: 'which colour?' } }))))), '[]');
  t('DS-1617 the words it reads', j(['no per-ticket database', 'runs without a database', 'no database-backed tests changed', 'a db of its own'].map(noDbPark)), j([true, true, false, false]));
  t('DS-1617 and a database word naming something else is not one', j(['this worktree has no db', 'no database migrations in this change', 'shipped without a db changes note'].map(noDbPark)), j([true, false, false]));

  // The decider's presort leaves an unchecked one to the pass, and sorts a checked one as before.
  const item = (fields) => deciderItems({ parked: [{ key: 'SV-1451', question: Q }] }, { tickets: byKey(noDb('SV-1451', fields)) });
  t('DS-1617 presort waits on an unchecked no-database park', presort(item({})).waits.length, 1);
  t('DS-1617 and gives a checked one to the session', presort(item({ park: { question: Q, db_check: { found: false } } })).ask.length, 1);

  // AC1: the briefing names the worktree's database and §4 Database migrate.
  t('DS-1617 AC1 the briefing names the database and the migrate command', /studia_web_sv_1451.*`pnpm db:migrate`.*Do not park asking for a database/s.test(databaseBrief(E, 'studia_web_sv_1451')), true);
  t('DS-1617 AC1 and says nothing with none', databaseBrief(E, 'none'), '');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
