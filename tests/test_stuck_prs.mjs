// suite: DS-1515: a ticket's own open PR in conflict or red, recorded done on it whatever its queue state, and a P1's stuck PR on needs-you
// layer: L1
import { stopItems } from '../desk/bin/needs-you-unblock.mjs';
import {
  decidePrStatus,
  statusOfView,
} from '../desk/bin/pass/pr-status.mjs';
import { addAsk, readAsks, removeAsk } from '../desk/bin/asks.mjs';
import { addPutOff, clearPutOff, expiredUnsurfaced, putOffEntry, readRegister } from '../desk/bin/not-now.mjs';
import { decideReconcile, ruleModes } from '../desk/bin/pass/reconcile.mjs';
import { scratch } from './scratch.mjs';
import {
  keptPark,
  noteCleanAt,
  stuckPrItems,
  withRedSince,
} from '../desk/bin/pass/stuck-prs.mjs';
import { cleanAtHead } from '../desk/bin/undraft.mjs';
let fails = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want), ok = g === w; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${g}${ok ? '' : ` (want ${w})`}`); };
const drive = (steps, answer) => { const acts = []; for (let r = steps.next(); !r.done; r = steps.next(answer(r.value))) acts.push(r.value); return acts; };

const PASS_AT = '2026-12-12T10:00:00.000Z';
const NOW = Date.parse(PASS_AT);
const HEAD = 'a'.repeat(40);
const GATE = { required: ['tests'], advisory: ['preview'] };
const status = (pr, fields = {}) => ({ pr, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: HEAD, branch: null, base: 'main',
  checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }], at: PASS_AT, ...fields });
const dirty = (pr, fields = {}) => status(pr, { mergeable: 'CONFLICTING', mergeState: 'DIRTY', ...fields });
const red = (pr, fields = {}) => status(pr, { checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }], ...fields });
const listed = (n, branch, fields = {}) => ({ number: n, title: `fix: ${branch}`, headRefName: branch, baseRefName: 'main', isCrossRepository: false, ...fields });

// ---- which PRs need a fix try, and since when --------------------------------------------------------
const redSince = (s) => withRedSince(s, null, GATE)?.red_since ?? null;
t('DS-1515 a DIRTY PR, or one red on a required check, needs a fix try', [redSince(dirty(1)), redSince(red(1))], [PASS_AT, PASS_AT]);
t('DS-1515 a PR red only on an advisory check does not', redSince(status(1, { checks: [{ name: 'tests', status: 'completed', conclusion: 'success' }, { name: 'preview', status: 'completed', conclusion: 'failure' }] })), null);
t('DS-1515 nor a clean green one, nor a closed one', [redSince(status(1)), redSince(dirty(1, { state: 'CLOSED' }))], [null, null]);
t('DS-1515 AC2 a PR first read red is red since that read', withRedSince(red(5), null, GATE).red_since, PASS_AT);
t('DS-1515 AC2 read red again, it keeps the time it went red', withRedSince(red(5, { at: '2026-12-12T11:00:00.000Z' }), { pr: 5, red_since: '2026-12-12T07:00:00.000Z' }, GATE).red_since, '2026-12-12T07:00:00.000Z');
t('DS-1515 AC2 read clean and green, the time goes', 'red_since' in withRedSince(status(5), { pr: 5, red_since: '2026-12-12T07:00:00.000Z' }, GATE), false);
t('DS-1515 AC2 another PR\'s time is not carried', withRedSince(red(6), { pr: 5, red_since: '2026-12-12T07:00:00.000Z' }, GATE).red_since, PASS_AT);

// ---- the PR status step records it, and lists it for the fix tries ---------------------------------
const tk = (key, fields) => ({ key, branch: `fix/${key}-x`, ...fields });
const byKey = (list) => Object.fromEntries(list.map((x) => [x.key, x]));
// Answers each read from `reads`, and carries out an adopt on the ticket as pass.mjs's handler does.
const run = (tickets, reads, prs, fields = {}) => {
  const s = { tickets: byKey(tickets), dry: false, passAt: PASS_AT, gate: GATE, base: 'main', logins: 'me', openPrs: () => prs, ...fields };
  const acts = drive(decidePrStatus(s), (a) => {
    if (a.type === 'read-pr') return reads[a.pr] ?? null;
    if (a.type === 'adopt') Object.assign(s.tickets[a.key], a.record);
    if (a.type === 'stuck-pr') s.tickets[a.key].stuck_pr = a.status;
    return a.type === 'set' ? true : undefined;
  });
  return { acts, lists: acts.at(-1), of: (type) => acts.filter((a) => a.type === type) };
};
// Whether ticket `x`'s own open PR #900, DIRTY, is recorded on it.
const adopts = (x) => run([x], { 900: dirty(900), 4: status(4) }, [listed(900, x.branch)]).of('adopt').length === 1;
t('DS-1515 AC1 done with no PR recorded, it is', adopts(tk('A-1', { state: 'done' })), true);
const resumes = (stage, fields = {}) => ({ state: 'triaged', stage: '8/9', handoff: 'pending', handoff_stage: stage, ...fields });
t('DS-1515 AC1 triaged to resume at Stage 7 or later by its handoff, after its PR was opened, it is', [adopts(tk('A-2', resumes('7'))), adopts(tk('A-3', resumes('8')))], [true, true]);
t('DS-1515 AC1 parked at Stage 7, it is', adopts(tk('A-4', { state: 'parked', stage: '7/9', park: { question: 'which copy?' } })), true);
t('DS-1515 AC1 triaged with no handoff, whatever stage its last worker reached, or never run, it is', [adopts(tk('A-5', { state: 'triaged', stage: '3/9' })), adopts(tk('A-6', { state: 'triaged' })), adopts(tk('B-7', { state: 'triaged', stage: '9/9', handoff: null }))], [true, true, true]);
t('DS-1515 AC1 queued, failed, or parked before Stage 7, it is', [adopts(tk('C-1', { state: 'queued' })), adopts(tk('C-2', { state: 'failed', stage: '5/9' })), adopts(tk('C-3', { state: 'parked', stage: '3/9', park: { question: 'which copy?' } }))], [true, true, true]);
t('DS-1515 AC1 requeued for more work after an earlier PR merged, its new PR is', adopts(tk('C-4', { state: 'triaged', merged_at: PASS_AT, result: { pr: 4 } })), true);
t('DS-1515 one a person requeued --fresh to start over, or handed back to Stage 4b, is not', [adopts(tk('B-5', { state: 'triaged', stage: '9/9', handoff: null, requeued_fresh: true })), adopts(tk('B-6', resumes('4b')))], [false, false]);
// DS-1641: a worker that finished short of Stage 7 was parked so (pass/advance.mjs stoppedShort) or sent back to
// resume. Recorded done on its red or DIRTY draft, the stages it skipped would never run.
const SHORT_Q = 'STOPPED SHORT — its worker finished at Stage 4/9 with PR #900 still open, before Stage 7';
t('DS-1641 one parked on a stop short, or sent back from one to resume, is left on its own PR', [adopts(tk('D-1', { state: 'parked', stage: '4/9', park: { question: SHORT_Q } })),
  adopts(tk('D-2', { state: 'triaged', stage: '4/9', handoff: null, early_done: '4', prev_park: { question: SHORT_Q, round: 1 } }))], [false, false]);
{
  const r = run([tk('D-3', { state: 'parked', stage: '4/9', park: { question: SHORT_Q } })], { 900: red(900) }, [listed(900, 'fix/D-3-x')]);
  t('DS-1641 its red PR is kept on it with why, and the park stands', [r.of('adopt').length, /stopped short of Stage 7/.test(r.of('stuck-pr')[0]?.status?.left), r.of('stuck-pr')[0]?.status?.held ?? null], [0, true, null]);
}
t('DS-1641 a later park of its own, once that worker ran, is recorded as before', adopts(tk('D-4', { state: 'parked', stage: '5/9', early_done: '4', park: { question: 'which copy?' } })), true);
t('DS-1515 a running ticket, or one with a fix try queued, waits for it', [adopts(tk('A-7', { state: 'running', stage: '8/9' })), adopts(tk('A-8', resumes('7', { fix: { kind: 'conflict', pr: 3 } })))], [false, false]);
t('DS-1515 done on a recorded open PR is the PR status step\'s already, and a merged one is finished', [adopts(tk('A-9', { state: 'done', result: { pr: 900 } })), adopts(tk('B-1', { state: 'done', merged_at: PASS_AT }))], [false, false]);
t('DS-1515 a hold, a park a session claimed, or a Stage 7 conflict park in conflict, is left', [adopts(tk('B-2', { state: 'parked', stage: '8/9', park: { question: 'held behind B-9 until it merges', kind: 'hold' } })),
  adopts(tk('B-3', { state: 'parked', stage: '8/9', park: { question: 'q', claim: { session: 's1' } } })),
  adopts(tk('B-4', { state: 'parked', stage: '7/9', park: { question: 'CONFLICT at Stage 7 — main moved' } }))], [false, false, false]);
{
  const c7 = run([tk('C-5', { state: 'parked', stage: '7/9', park: { question: 'CONFLICT at Stage 7 — main moved' } })], { 900: red(900) }, [listed(900, 'fix/C-5-x')]);
  t('DS-1515 AC1 a Stage 7 conflict park whose PR is red, not in conflict, is recorded: resumeConflict sends it nothing', c7.of('adopt').length, 1);
  const closed = run([tk('C-6', { state: 'done', result: { pr: 899 }, pr_status: { pr: 899, state: 'CLOSED' } })], { 900: dirty(900) }, [listed(900, 'fix/C-6-x')]);
  t('DS-1515 AC1 done on a recorded PR since closed, its open PR is recorded in its place', [closed.of('adopt')[0]?.pr, closed.lists.undrafted.map((x) => x.s.pr)], [900, [900]]);
  const title = run([{ key: 'C-7', state: 'done' }], { 900: dirty(900) }, [listed(900, 'some-branch', { title: 'C-7: fix the banner' })]);
  t('DS-1515 AC1 with no branch recorded, a PR naming it only in its title is recorded', title.of('adopt')[0]?.pr, 900);
  const elsewhere = run([tk('C-8', { state: 'done' })], { 900: dirty(900) }, [listed(900, 'fix/C-8-other')]);
  t('DS-1515 one on a branch other than the ticket\'s recorded one is not its own, and is not read', [elsewhere.of('adopt').length, elsewhere.of('read-pr').length], [0, 0]);
}
{
  // A held ticket's PR is read and kept, so needs-you sees it stuck; read clean, it is cleared.
  const held = tk('H-1', { state: 'parked', stage: '8/9', park: { question: 'held behind B-9 until it merges', kind: 'hold' } });
  const r = run([held], { 900: dirty(900) }, [listed(900, 'fix/H-1-x')]);
  const kept = r.of('stuck-pr')[0]?.status;
  t('DS-1515 AC2 a held ticket\'s DIRTY PR is kept on it, red since this read, as held', [kept?.pr, kept?.red_since, kept?.held, kept?.left], [900, PASS_AT, true, 'held']);
  const again = run([{ ...held, stuck_pr: { ...kept, red_since: '2026-12-12T06:00:00.000Z' } }], { 900: dirty(900) }, [listed(900, 'fix/H-1-x')]);
  t('DS-1515 AC2 read again, it keeps when it went red', again.of('stuck-pr')[0]?.status.red_since, '2026-12-12T06:00:00.000Z');
  const green = run([{ ...held, stuck_pr: kept }], { 900: status(900) }, [listed(900, 'fix/H-1-x')]);
  t('DS-1515 AC2 read clean and green, it is cleared', green.of('stuck-pr')[0]?.status, null);
  const adopted = run([tk('H-2', { state: 'triaged', stuck_pr: { pr: 900, red_since: '2026-12-12T06:00:00.000Z' } })], { 900: dirty(900) }, [listed(900, 'fix/H-2-x')]);
  t('DS-1515 AC2 recorded once it may be, its status keeps the time it first read red, and stuck_pr goes', [adopted.of('pr-status')[0]?.status.red_since, adopted.of('adopt')[0]?.fields.at(-1)], ['2026-12-12T06:00:00.000Z', 'stuck_pr=null']);
}
{
  // A park awaiting approval of an exact write keeps its text and its approve action: its PR is only kept.
  const write = tk('H-3', { state: 'parked', stage: '8/9', park: { question: 'post the comment, awaiting approval', approve: { kind: 'jira-comment', target: 'H-3', body: 'the exact\ntext' } } });
  const r = run([write], { 900: dirty(900) }, [listed(900, 'fix/H-3-x')]);
  const kept = r.of('stuck-pr')[0]?.status;
  t('DS-1515 a park awaiting approval of a write is left parked, its DIRTY PR kept for needs-you', [r.of('adopt').length, kept?.pr, kept?.held, kept?.left], [0, 900, true, 'parked on a write awaiting approval']);
}
{
  // DS-1429: triaged to resume at Stage 7 with no PR recorded, its PR DIRTY.
  const r = run([tk('D-1', resumes('7'))],{ 731: dirty(731, { branch: 'fix/D-1-x', author: 'me' }) }, [listed(731, 'fix/D-1-x')]);
  const adopt = r.of('adopt')[0];
  t('DS-1515 AC1 a triaged ticket\'s DIRTY PR is recorded done on it', [adopt?.key, adopt?.pr, adopt?.fields.slice(0, 4)], ['D-1', 731, ['state=done', 'park=null', 'handoff_stage=null', 'result.pr=731']]);
  t('DS-1515 AC1 and it is a ready PR the fix tries take this pass (two reads the pass answers from one GitHub read)', [r.lists.undrafted.map((x) => x.t.key), r.lists.undrafted[0]?.s.pr, r.of('read-pr').length], [['D-1'], 731, 2]);
  t('DS-1515 AC1 the report says why', r.of('out')[0]?.line, "PR status: D-1's own PR #731 is in conflict with its base, and the ticket was triaged to resume at Stage 7: recorded it done on #731, so its fix tries take the PR this pass");
  t('DS-1515 AC2 its status keeps when it went red', r.of('pr-status')[0]?.status.red_since, PASS_AT);
}
{
  // DS-1580: done with pr empty, its draft PR red on a required check; the base-red ticket's is the same.
  const r = run([tk('D-2', { state: 'done' })], { 732: red(732, { isDraft: true }) }, [listed(732, 'fix/D-2-x')]);
  t('DS-1515 AC1 a done ticket with no PR recorded has its red draft recorded, as a draft', [r.of('adopt')[0]?.record.draft_pr, r.lists.drafts.map((x) => x.t.key)], [732, ['D-2']]);
}
{
  const parked = tk('D-3', { state: 'parked', stage: '7/9', park: { question: 'which wording for the banner?\nmore' } });
  const r = run([parked], { 733: red(733) }, [listed(733, 'fix/D-3-x')]);
  t('DS-1515 AC1 a parked ticket\'s park question goes on needs-you as it is cleared', r.of('adopt')[0]?.ask, 'D-3 was parked on "which wording for the banner?" when the pass recorded it done on its PR #733 for a fix try (red on "tests"), which cleared the park: answer it here if it still stands');
}
{
  const green = run([tk('E-1', resumes('7'))],{ 741: status(741) }, [listed(741, 'fix/E-1-x')]);
  t('DS-1515 a clean green PR is left to its ticket', [green.of('adopt').length, green.lists.undrafted.length], [0, 0]);
  const other = run([tk('E-2', { state: 'done' })], { 742: dirty(742, { author: 'alice' }) }, [listed(742, 'fix/E-2-x')]);
  t('DS-1515 a PR another account opened is never recorded, nor is the ticket parked', [other.of('adopt').length, other.of('park').length], [0, 0]);
  const base = run([tk('E-3', { state: 'done' })], { 743: dirty(743) }, [listed(743, 'fix/E-3-x', { baseRefName: 'release' })]);
  t('DS-1515 nor one into another base, which is not even read', [base.of('adopt').length, base.of('read-pr').length], [0, 0]);
  const two = run([tk('E-4', { state: 'done' })], { 744: dirty(744) }, [listed(744, 'fix/E-4-x'), listed(745, 'fix/E-4-y')]);
  t('DS-1515 of two open PRs naming it, the one on its branch is its own', two.of('adopt')[0]?.pr, 744);
  const twoNoBranch = run([{ key: 'E-7', state: 'done' }], { 748: dirty(748) }, [listed(748, 'fix/E-7-x'), listed(749, 'fix/E-7-y')]);
  t('DS-1515 with no branch recorded, two naming it are neither its own', twoNoBranch.of('adopt').length, 0);
  const unread = run([tk('E-5', { state: 'done' })], { 746: dirty(746) }, null);
  t('DS-1515 with the open-PR list unread nothing is recorded', unread.of('adopt').length, 0);
  const dry = run([tk('E-6', { state: 'done' })], { 747: dirty(747) }, [listed(747, 'fix/E-6-x')], { dry: true });
  t('DS-1515 a dry run records nothing and says it would', [dry.of('adopt').length, /would record it done on #747/.test(dry.of('out')[0]?.line ?? '')], [0, true]);
}
{
  // A ticket triaged to resume at Stage 4b, its draft PR green with a clean verdict at its head. The PR
  // status step reads no worker slot, so a full set of slots does not hold it.
  const DS1640 = { state: 'triaged', stage: '4/9', handoff: 'pending', handoff_stage: '4b' };
  const cleanAt = (n, head) => n === 2810 && head === HEAD;
  const r = run([tk('DS-1640', DS1640)], { 2810: status(2810, { isDraft: true }) }, [listed(2810, 'fix/DS-1640-x')], { cleanAt });
  const adopt = r.of('adopt')[0];
  t('DS-1783 AC1 its PR is recorded done on it, a draft the undraft step takes this pass', [adopt?.pr, adopt?.fields.slice(0, 4), r.lists.drafts.map((x) => x.t.key)],
    [2810, ['state=done', 'park=null', 'handoff_stage=null', 'result.pr=2810'], ['DS-1640']]);
  t('DS-1783 AC2 its handoff is cleared, and its tracker steps are due for the pass to make', [adopt?.fields.slice(-3), adopt?.record.tracker_steps, adopt?.record.handoff],
    [['handoff=null', 'tracker_steps=due', 'tracker_by=pass'], 'due', null]);
  t('DS-1783 AC1 the report says why', r.of('out')[0]?.line,
    `PR status: DS-1640's own PR #2810 is green with a clean review verdict at its head ${HEAD.slice(0, 9)}, and the ticket was triaged to resume at Stage 4b: recorded it done on #2810, so it goes to the merge without waiting for a worker slot, and the pass makes its tracker steps`);
  const ready = (fields, st, at = cleanAt) => run([tk('R-1', fields)], { 2810: st }, [listed(2810, 'fix/R-1-x')], { cleanAt: at }).of('adopt').length === 1;
  t('DS-1783 so is one handed off at Stage 5 or at Stage 7', [ready(resumes('5'), status(2810)), ready(resumes('7'), status(2810))], [true, true]);
  t('DS-1783 AC3 a verdict clean but not at its head, or none read, leaves it for its worker', [ready(DS1640, status(2810), () => false), ready(DS1640, status(2810), null)], [false, false]);
  const pending = status(2810, { checks: [{ name: 'tests', status: 'in_progress', conclusion: null }] });
  t('DS-1783 AC3 nor while a required check is red or still running', [ready(DS1640, red(2810)), ready(DS1640, pending)], [false, false]);
  t('DS-1783 nor one handed off before Stage 4b, with no handoff, or sent back after a stop short', [ready(resumes('4'), status(2810)), ready({ state: 'triaged', stage: '4/9' }, status(2810)),
    ready({ ...DS1640, prev_park: { question: SHORT_Q } }, status(2810))], [false, false, false]);
  t('DS-1783 nor a parked or queued one', [ready({ state: 'parked', stage: '5/9', park: { question: 'which copy?' } }, status(2810)), ready({ state: 'queued' }, status(2810))], [false, false]);
  // The pass's read of the reviews (pass.mjs readPrStatus): the latest verdict, clean at the head itself.
  const review = (sha, p1 = 0, login = 'me') => ({ author: { login }, state: 'COMMENTED', commit: { oid: sha }, submittedAt: '2026-12-19T09:40:00Z',
    body: `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=0 p1=${p1} p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=4 -->\n**desk-review, round 4**` });
  const OLD = 'b'.repeat(40), ROW = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
  t('DS-1783 a clean verdict at its head is clean at head; with the row unset, none or a TODO, as undraft reads it, none is',
    [cleanAtHead([review(HEAD)], 'me', HEAD, ROW), ...[undefined, '', 'none', 'TODO', 'TODO: set it'].map((row) => cleanAtHead([review(HEAD)], 'me', HEAD, row))], [true, false, false, false, false, false]);
  statusOfView({ state: 'OPEN', headRefOid: HEAD, reviews: [review(HEAD)] }, 2811, { handle: 'me', cleanRow: () => ROW });
  noteCleanAt({ headRefOid: HEAD, reviews: [review(OLD)] }, 2812, 'me', () => ROW);
  noteCleanAt({ headRefOid: HEAD, reviews: [review(HEAD)] }, 2813, 'me', () => 'none');
  const noted = (n) => run([tk(`N-${n}`, DS1640)], { [n]: status(n) }, [listed(n, `fix/N-${n}-x`)]).of('adopt').length;
  t('DS-1783 with no cleanAt given, the pass\'s own read of the PR\'s reviews decides', [noted(2811), noted(2812), noted(2813)], [1, 0, 0]);
  t('DS-1783 AC3 one at an older head, one not clean, or another account\'s, is not', [cleanAtHead([review(OLD)], 'me', HEAD, ROW), cleanAtHead([review(HEAD, 1)], 'me', HEAD, ROW), cleanAtHead([review(HEAD, 0, 'alice')], 'me', HEAD, ROW)], [false, false, false]);
}

// ---- a park's question kept on needs-you goes once its PR merges ------------------------------------
{
  const adoptOf = (fields, pr) => run([tk('K-1', fields)], { [pr]: red(pr) }, [listed(pr, 'fix/K-1-x')]).of('adopt')[0];
  const parked = adoptOf({ state: 'parked', stage: '7/9', park: { question: 'which "wording"?' } }, 733);
  const requeued = adoptOf({ state: 'triaged', prev_park: { question: 'which copy?' } }, 734);
  // Each kept question as the pass records it now, its PR in `until`, and as it did before, in its text alone.
  const seed = (marked) => {
    const dir = scratch('kept-asks-');
    for (const a of [parked, requeued]) addAsk(dir, a.ask, NOW, { on: a.key, ...(marked ? { until: [`#${a.pr}`] } : {}) });
    addAsk(dir, 'check the banner on PR #733 by hand', NOW, { on: 'K-1', until: ['#733'] });
    return dir;
  };
  const ids = (dir) => readAsks(dir).map((a) => a.id);
  // A pass's reconcile step over the asks in `dir`, every rule off, its verbs carried out as pass.mjs does.
  // -> what it says of each ask it closed, and how many it recorded a PR on.
  const step = (dir, states) => {
    let recorded = 0;
    const record = (a, until) => { recorded++; addAsk(dir, a.text, NOW, { until }); };
    const putOffs = [...readRegister(dir, { now: NOW }).entries.values()].map((e) => ({ ...e, dir }));
    const s = { tickets: {}, triage: {}, modes: ruleModes(() => null), ledger: null, passAt: PASS_AT, base: 'main', trackerKeys: new Set(), stepPutOffs: [], putOffs,
      asks: readAsks(dir).map((a) => ({ ...keptPark(a, record), dir })), finished: new Set() };
    const acts = drive(decideReconcile(s), (a) => {
      if (a.type === 'pr-state') return states[a.pr] ? { state: states[a.pr] } : null;
      if (a.type === 'settle') return !a.shadow && removeAsk(a.dir, a.ask, { until: a.until });
      if (a.type === 'lift') clearPutOff(a.putOff, a.dir);
      return undefined;
    });
    return { said: acts.filter((a) => a.type === 'settle' && !a.shadow).map((a) => `${a.key}: ${a.did}`), recorded };
  };
  for (const marked of [true, false]) {
    const ac = marked ? 'AC1' : 'AC3', how = marked ? 'recorded with its PR' : 'naming its PR only in its text';
    const dir = seed(marked);
    const states = { 733: 'OPEN', 734: 'CLOSED' };
    t(`DS-1999 AC4 AC5 a kept question ${how} stays while the PR is open or closed unmerged`, [step(dir, states), ids(dir)], [{ said: [], recorded: marked ? 0 : 2 }, [1, 2, 3]]);
    t(`DS-1999 ${ac} each now waits on its PR, and stays while the PR is unread`, [step(dir, {}), readAsks(dir).map((a) => a.until)], [{ said: [], recorded: 0 }, [['#733'], ['#734'], ['#733']]]);
    states[733] = 'MERGED';
    t(`DS-1999 ${ac} one ${how} is closed once the PR merges, though every rule is off, and the report says why`, step(dir, states).said, [`ask:1: closed, as everything it waited on (#733) has merged: "${parked.ask}"`]);
    states[734] = 'MERGED';
    t(`DS-1999 ${ac} so is a requeued ticket's, and one a session recorded by hand is left to the rule's row`, [step(dir, states).said.length, ids(dir)], [1, [3]]);
  }
  const dir = seed(true);
  for (const id of [1, 3]) addPutOff(putOffEntry({ ticket: `ask:${id}`, cause: 'ask', subject: '', question: `ask:${id} ask`, at: PASS_AT }), dir);
  step(dir, { 733: 'MERGED' });
  t('DS-1999 AC6 its put-off goes with it, so nothing comes back at its date, and another ask\'s stands', expiredUnsurfaced(readRegister(dir, { now: NOW }), NOW + 30 * 86400000).map((e) => e.ticket), ['ask:3']);
}

// ---- needs-you: a P1 ticket's PR stuck for two hours ------------------------------------------------
const since = (h) => new Date(NOW - h * 3600000).toISOString();
const batch = (tickets) => ({ slug: 'acme__w', stateDir: '/x', q: { tickets: byKey(tickets) } });
// A status as the PR status step keeps it, read so since `h` hours ago.
const stuck = (st, h) => withRedSince(st, { pr: st.pr, red_since: since(h) }, GATE);
const doneOn = (key, pr, st, fields = {}) => ({ key, state: 'done', result: { pr }, pr_status: { pr, ...st }, ...fields });
const PRIO = { 'P-1': 'P1', 'P-2': 'P1', 'P-3': 'P2', 'P-4': 'P1', 'P-5': 'p0', 'P-6': 'P1' };
const ORDER = ['p0', 'p1', 'p2', 'p3'];
const items = stuckPrItems([batch([
  doneOn('P-1', 801, stuck(dirty(801), 3), { fix_tries: [{ kind: 'conflict', at: since(5), what: 'conflicts with main', finished: since(4.5) }] }),
  doneOn('P-2', 802, stuck(red(802), 1)),
  doneOn('P-3', 803, stuck(red(803), 5)),
  doneOn('P-4', 804, stuck(red(804), 5), { fix: { kind: 'checks', at: since(0.2) } }),
  doneOn('P-5', 805, stuck(red(805, { checks: [{ name: 'tests', status: 'completed', conclusion: 'failure' }, { name: 'preview', status: 'completed', conclusion: 'failure' }] }), 2)),
  doneOn('P-6', 806, status(806)),
])], (r, k) => ({ priority: PRIO[k] }), NOW, () => ORDER);
t('DS-1515 AC2 a P0 or P1 PR in conflict or red for two hours with no fix try under way is listed, and no other', items.map((i) => i.t.key), ['stuck-pr:P-1', 'stuck-pr:P-5']);
const p1 = items[0]?.item;
t('DS-1515 AC2 it names the PR, its state and its last fix try', p1?.need,
  'P-1 (P1) has its PR #801 DIRTY, in conflict with its base, since 2026-12-12T07:00Z, with no fix try under way; its last fix try was a conflict try at 2026-12-12T05:00Z (conflicts with main), and its worker finished at 2026-12-12T05:30Z. Fix the PR, or send it a fix try: queue.mjs handback P-1 "<what to fix>"');
t('DS-1515 AC2 one never tried says so, and names the check its gate fails on, not an advisory one', /PR #805 red on "tests" since .*; it has had no fix try\./.test(items[1]?.item.need ?? ''), true);
t('DS-1515 AC2 done records nothing and says when it goes', [p1?.actions.map(([a]) => a), /goes once it reads clean and green or a fix try is under way; done records nothing/.test(p1?.doneSays ?? '')], [['done', 'not-now'], true]);
const at = (h, priority = 'P1', order = ORDER) => stuckPrItems([batch([doneOn('P-1', 801, stuck(red(801), h))])], () => ({ priority }), NOW, () => order).length;
t('DS-1515 AC2 the wait is two hours', [at(1.99), at(2)], [0, 1]);
{
  const st = stuck(red(801), 3), on = st.checks.filter((c) => c.conclusion === 'failure').map((c) => c.name);
  const inHand = (promotion) => stuckPrItems([{ ...batch([doneOn('P-1', 801, st, { base_red: { head: st.head, checks: on, held: true } })]) }].map((b) => ({ ...b, q: { ...b.q, promotion } })), () => ({ priority: 'P1' }), NOW, () => ORDER).length;
  t('DS-2014 AC4 a PR red only on what the promotion PR is being repaired for is not listed', [inHand(null), inHand({ pr: 500, repair: { pr: 500, checks: on } })], [1, 0]);
}
const JIRA = ['highest', 'high', 'medium', 'low', 'lowest'];
t('DS-1515 AC2 P0 and P1 are the two highest of §4 Priority: Jira\'s Highest and High where it lists none', [at(3, 'High', JIRA), at(3, 'Highest', JIRA), at(3, 'Medium', JIRA), at(3, 'P1', JIRA)], [1, 1, 0, 0]);

{
  // A PR kept while its ticket was not done (stuck_pr): a held one is listed whatever its priority, one
  // waiting for its worker only at P0 or P1.
  const keptOn = (key, state, st, extra = {}) => ({ key, state, stuck_pr: st, ...extra });
  const heldSt = { ...stuck(dirty(901), 3), left: 'held', held: true };
  const waitSt = { ...stuck(red(902), 3), left: 'requeued with --fresh to start over from Stage 0' };
  const list = (prio) => stuckPrItems([batch([keptOn('K-1', 'parked', heldSt), keptOn('K-2', 'triaged', waitSt)])], () => ({ priority: prio }), NOW, () => ORDER).map((i) => i.t.key);
  t('DS-1515 AC2 a held ticket\'s stuck PR is listed at any priority, a waiting one only at P0 or P1', [list('P3'), list('P1')], [['stuck-pr:K-1'], ['stuck-pr:K-1', 'stuck-pr:K-2']]);
  const held = stuckPrItems([batch([keptOn('K-1', 'parked', heldSt)])], () => null, NOW, () => ORDER)[0]?.item.need;
  t('DS-1515 AC2 it says why no fix try goes, with no priority recorded',
    held, 'K-1 has its PR #901 DIRTY, in conflict with its base, since 2026-12-12T07:00Z, with no fix try under way, and the pass sends it none while the ticket is held; it has had no fix try. Fix the PR, or let K-1 go so the pass sends it a fix try');
  t('DS-1515 AC2 a done ticket on a recorded PR reads that PR\'s status, not a stale stuck_pr', stuckPrItems([batch([doneOn('K-3', 903, status(903), { stuck_pr: heldSt })])], () => ({ priority: 'P1' }), NOW, () => ORDER).length, 0);
}
{
  // A draft the person put back and holds until another PR merges, in conflict for three hours, that the
  // unblock pass stopped trying: neither item lists it while it waits. With no hold, or once it is over, both do.
  const AT = since(4), hold = (state) => ({ pr: 910, repo: 'acme/web', n: 9, reason: 'web first', at: AT, seen: { for: AT, state, unread: null } });
  const tried = { pr: 910, head: HEAD, holds: [], tried: [{ what: 'a fresh review', at: AT }], at: AT };
  const both = (draft_hold) => {
    const b = [batch([doneOn('Q-1', 910, stuck(dirty(910, { isDraft: true }), 3), { undraft: { call: 'held', pr: 910 }, unblock_stop: tried, ...(draft_hold ? { draft_hold } : {}) })])];
    return [stuckPrItems(b, () => ({ priority: 'P1' }), NOW, () => ORDER).length, stopItems(b, () => new Set()).length];
  };
  t('DS-2019 AC1 a stuck draft held until another PR merges is no item of its own while it waits', both(hold('OPEN')), [0, 0]);
  t('DS-2019 AC1 with no hold, or once that PR merged or closed, it is one', [both(null), both(hold('MERGED')), both(hold('CLOSED'))], [[1, 1], [1, 1], [1, 1]]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
