// suite: pass phase: fix tries (the decision, run through the generator runner)
// layer: L1
// covers: desk/bin/counted-gate.mjs
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideConflictNow, decideConflictReads, decideOutage, decideRefunds, decideResumeConflicts, tryLabel } from '../desk/bin/pass/fix-tries.mjs';
import { reviewerGated, fixTryQuote } from '../desk/bin/pass/shared.mjs';
import { cloudFixMsg } from '../desk/bin/cloud-worker.mjs';
import * as FIX_TRIES_MOD from '../desk/bin/fix-tries.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { driveFixTries, fixReads, fixSnap } from './pass_steps_setup.mjs';
import { actCodes, coded } from './act_codes.mjs';

const {
  adoptedCall,
  parseOperatorChecks,
  confirmMergeable,
  outageRerunsMax,
  hostFull,
  frozenLine,
  hostSpells,
  baseSpells,
  withFinish,
  heldSpell,
  captureTry,
  reviewTry,
  withVerdictHead,
  renamesFix,
  feedbackFix,
  diffHunks,
  addressedThreads,
  answerable,
  answeredOpen,
  ANSWER_LEAD,
  personGapsIn,
  UNFETCHED,
} = coded(FIX_TRIES_MOD);
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const HEAD = 'a'.repeat(40);
const ok = (name) => ({ name, status: 'completed', conclusion: 'success', runId: '1' });
const red = (name, runId) => ({ name, status: 'completed', conclusion: 'failure', runId });
const pr = (checks, o = {}) => ({ pr: 697, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'BLOCKED', head: HEAD, checks, ...o });
const dirtyPr = (o = {}) => pr([ok('tests')], { mergeable: 'CONFLICTING', mergeState: 'DIRTY', pr: 704, ...o });
const redPr = () => pr([ok('tests'), red('Backend tests', '901'), red('Lint', '902')]);
const tk = (o = {}) => ({ key: 'T-1', branch: 'task/T-1', ...o });
const { checks: operator } = parseOperatorChecks(['Flows image missing: build it: ensure-flows-image.sh']);
const GATE = { required: ['tests'], advisory: [] };
const yes = { perm: 'yes', key: 'Resolve a ready PR\'s conflict' };
const snap = (undrafted, fields = {}) => fixSnap(undrafted, { conflictRows: { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': yes }, ...fields });
// The ctx fixCall reads, as the pass's `reads` handler builds it: every check rerun twice, the last
// rerun's gap over.
const ctx = (o = {}) => ({ repo: 'acme/widgets', base: 'main', ...GATE, operator, builds: [], premerge: [], stateChecks: [], reruns: () => 2, cooledDown: true, waived: () => false, conflictFiles: () => ['src/a.ts'], ...o });
const reads = (o = {}) => fixReads(ctx(o.ctx), o.reads);
function drive(s, answers = {}) {
  const { actions, failed } = driveFixTries(s, { 'conflict-files': ['src/a.ts'], reads: () => reads(), ...answers });
  if (failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(failed)}`); }
  return actions;
}
const types = (as) => as.map((a) => a.type);
const applied = (as) => as.filter((a) => a.type === 'apply');
const lines = (as, type = 'out') => as.filter((a) => a.type === type).map((a) => a.line);
// What a review try the live read found a verdict for says (liveReviewHold), after the PR's lead.
const RECORDED = `a review verdict is posted at its head ${HEAD.slice(0, 12)}, read live, so no review try goes out: that head is recorded as reviewed, and a check still red on it at the next pass goes to needs-you`;

// AC1: a ready PR in conflict with its base and no fix try yet gets one fix-worker action.
{
  const as = drive(snap([[tk(), dirtyPr()]]));
  t('AC1 a conflicted ready PR with no try yet returns one fix-worker action', applied(as).length, 1);
  const c = applied(as)[0]?.call;
  t('AC1 it is try 1 of 2 of a conflict fix, for that PR at its head', j([c?.call, c?.fix?.kind, c?.fix?.try, c?.fix?.of, c?.fix?.pr, c?.fix?.head === HEAD]), j(['requeue', 'conflict', 1, 2, 704, true]));
  t('AC1 its conflicting files are read and noted first, then who has seen it', j(types(as)), j(['conflict-files', 'note-conflict', 'gate-hold', 'human-seen', 'reads', 'apply']));
  t('AC1 the files noted are the ones git named', j(as.find((a) => a.type === 'note-conflict').entry), j({ files: ['src/a.ts'], ticket: 'T-1', pr: 704, head: HEAD }));
  t('and on the branch git merged, whose merged tree says which conflicts are import lines only', as.find((a) => a.type === 'note-conflict').branch, 'task/T-1');
  const noted = drive(snap([[tk(), dirtyPr()]]), { 'note-conflict': 'conflicts: PR #704 (T-1) is in conflict, but its files could not be worked out' });
  t('a conflict record that was not written is said', lines(noted)[0], 'conflicts: PR #704 (T-1) is in conflict, but its files could not be worked out');
  // Under a §3 row that is not yes, no worker resolves it.
  const asked = drive(snap([[tk(), dirtyPr()]], { conflictRows: { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': { perm: 'ask', key: 'Resolve an unreviewed PR\'s conflict' } } }));
  t('a conflict under a row that is not yes gets no try', applied(asked).length, 0);
  t('and says what the person does', lines(asked, 'report')[0], 'T-1: CONFLICT — PR #704 is out of draft and conflicts with main, and config §3 Resolve an unreviewed PR\'s conflict is "ask", so no fix worker resolves it: resolve it on the PR\'s branch and push');
  t('DS-1861 AC2 that line is the step of whoever has the ticket', j(asked.filter((a) => a.type === 'report').map((a) => [a.key, a.cause, a.whose])), j([['T-1', 'grant', true]]));
  const seen = drive(snap([[tk(), dirtyPr()]], { conflictRows: { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': { perm: 'ask', key: 'x' } } }), { 'human-seen': true });
  t('a PR a person has seen reads the reviewed row', applied(seen).length, 1);
}

// DS-1197: a ready sweep PR in conflict is rebuilt by the command its body records, before any fix worker.
{
  const MARK = '<!-- desk-pr:sweep v=1 command="npm run sort-imports" check="npm test" -->';
  const sweep = (o = {}) => tk({ sweep: true, worktree: '/wt/T-1', ...o });
  const conflicted = () => dirtyPr({ branch: 'task/T-1' });
  const on = { sweepRedo: 'on', push: 'yes', at: '2026-12-07T12:00:00.000Z' };
  const PUSHED = 'd'.repeat(40);
  const run = (tt, fields, answers) => drive(snap([[tt, conflicted()]], { ...on, ...fields }), { 'pr-body': MARK, ...answers });
  const sets = (as) => as.filter((a) => a.type === 'set').map((a) => a.fields).flat();

  const pushed = run(sweep(), {}, { 'sweep-redo': { ok: true, pushed: PUSHED, changed: ['src/a.ts'] } });
  const redo = pushed.find((a) => a.type === 'sweep-redo');
  t('DS-1197 AC1 a sweep PR recording its command is rebuilt, by that command, in its worktree at its head',
    j([redo?.command, redo?.check, redo?.worktree, redo?.branch, redo?.head === HEAD]), j(['npm run sort-imports', 'npm test', '/wt/T-1', 'task/T-1', true]));
  t('DS-1197 AC1 and no fix worker is sent', applied(pushed).length, 0);
  t('DS-1197 AC1 the push is said with how to undo it', lines(pushed, 'report')[0],
    `settle-sweep-redo: PR #704 (T-1) was in conflict with main: rebuilt on it by its sweep command, checked, and pushed at ddddddddd (undo: git push --force-with-lease=task/T-1:${PUSHED} origin ${HEAD}:refs/heads/task/T-1)`);
  t('DS-1197 AC1 and recorded against the head it rebuilt', sets(pushed)[0], `sweep_redo=${j({ head: HEAD, outcome: 'pushed', at: on.at, pushed: PUSHED })}`);

  const failed = run(sweep(), {}, { 'sweep-redo': { ok: false, reason: 'check', item: 'npm test', output: 'x\n1 failing' } });
  t('DS-1197 AC2 a failing check pushes nothing and sends no fix worker', applied(failed).length, 0);
  t('DS-1197 AC2 it is one item for the person', j(failed.filter((a) => a.type === 'report').map((a) => [a.list, a.line])),
    j([['waiting', "T-1: PR #704 is a sweep in conflict with main, and its check `npm test` failed on the rebuilt branch: 1 failing. Nothing was pushed: resolve the conflict on the PR's branch and push"]]));
  const refused = JSON.parse(sets(failed)[0].slice('sweep_redo='.length));
  t('DS-1861 AC2 it is the step of whoever has the ticket, at this pass and the next', j([failed, run(sweep({ sweep_redo: refused }))].map((as) => as.filter((a) => a.type === 'report').map((a) => [a.key, a.cause, a.whose]))), j([[['T-1', 'step', true]], [['T-1', 'step', true]]]));
  const again = run(sweep({ sweep_redo: refused }), {}, { 'sweep-redo': () => { throw new Error('rebuilt twice'); } });
  t('DS-1197 AC2 the item stands at the same head, with no second rebuild or fix worker', j([types(again).includes('sweep-redo'), applied(again).length, lines(again, 'report').length]), j([false, 0, 1]));
  const moved = drive(snap([[sweep({ sweep_redo: refused }), dirtyPr({ branch: 'task/T-1', head: 'f'.repeat(40) })]], on), { 'pr-body': MARK, 'sweep-redo': { ok: false, reason: 'error', why: 'x' } });
  t('DS-1197 a new head is tried again', types(moved).includes('sweep-redo'), true);

  const scope = run(sweep(), {}, { 'sweep-redo': { ok: false, reason: 'scope', files: ['lib/b.ts', 'lib/c.ts'] } });
  t('DS-1197 AC3 a file outside the scope pushes nothing, and one item names the files', j([applied(scope).length, lines(scope, 'report')]),
    j([0, ["T-1: PR #704 is a sweep in conflict with main, and running `npm run sort-imports` again there changed files outside the sweep's scope: lib/b.ts, lib/c.ts. Nothing was pushed: widen the sweep's scope, or resolve the conflict on the PR's branch and push"]]));

  const none = run(sweep(), {}, { 'pr-body': 'no marker here' });
  t('DS-1197 AC4 a sweep PR recording no command goes to the conflict fix worker as today', j([types(none).includes('sweep-redo'), applied(none)[0]?.call?.fix?.kind]), j([false, 'conflict']));
  t('DS-1197 AC4 and says nothing about a rebuild', lines(none).length, 0);
  const notSweep = drive(snap([[tk(), conflicted()]], on), { 'pr-body': MARK });
  t('DS-1197 a PR that is no sweep is not read for a command', j([types(notSweep).includes('pr-body'), applied(notSweep).length]), j([false, 1]));
  const off = run(sweep(), { sweepRedo: 'off' });
  t('DS-1197 with its row off nothing is read and the fix worker goes as today', j([types(off).includes('pr-body'), applied(off).length]), j([false, 1]));
  const shadow = run(sweep(), { sweepRedo: 'shadow' });
  t('DS-1197 at shadow it says what it would do, rebuilds nothing, and the fix worker goes as today', j([types(shadow).includes('sweep-redo'), applied(shadow).length, /would merge main into it taking main's side, run `npm run sort-imports` again/.test(lines(shadow)[0])]), j([false, 1, true]));
  const err = run(sweep(), {}, { 'sweep-redo': { ok: false, reason: 'error', why: 'its worktree has changes of its own' } });
  t('DS-1197 a rebuild that could not be tried goes to the fix worker, and says why', j([applied(err).length, lines(err)[0]]),
    j([1, 'fix tries: settle-sweep-redo: PR #704 (T-1) could not be rebuilt by its sweep command: its worktree has changes of its own']));
  const running = run(sweep({ state: 'running' }));
  t('DS-1197 a running worker is never rebuilt under, and the reason is said', j([types(running).includes('sweep-redo'), lines(running)[0]]), j([false, 'fix tries: settle-sweep-redo: PR #704 (T-1) is not rebuilt by its sweep command: a worker is running on T-1']));
  const stale = run(sweep({ sweep_redo: { head: 'b'.repeat(40), outcome: 'pushed', pushed: HEAD } }), {}, { 'sweep-redo': { ok: true, pushed: null, changed: [] } });
  t('DS-1197 a pushed head GitHub still reads as in conflict waits one pass, with no fix worker', applied(stale).length, 0);
  const asked = run(sweep(), { conflictRows: { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': { perm: 'no', key: 'x' } } });
  t('DS-1197 a conflict §3 keeps from workers is not rebuilt either', types(asked).includes('pr-body'), false);
  const noPush = run(sweep(), { push: 'ask' }, { 'sweep-redo': () => { throw new Error('rebuilt without git-push'); } });
  t('DS-1197 without config §3 git-push nothing is rebuilt, the fix worker goes as today, and the row is named',
    j([types(noPush).includes('sweep-redo'), applied(noPush)[0]?.call?.fix?.kind, lines(noPush)[0]]),
    j([false, 'conflict', 'fix tries: settle-sweep-redo: PR #704 (T-1) is not rebuilt by its sweep command: config §3 git-push is "ask"']));
  const late = run(sweep(), {}, { 'sweep-redo': { ok: false, reason: 'later', why: 'this pass is past its soft deadline', cut: null } });
  t('DS-1197 a rebuild with too little of the pass left waits for the next pass: no record, no fix worker',
    j([sets(late).length, applied(late).length, lines(late)[0]]),
    j([0, 0, 'fix tries: settle-sweep-redo: PR #704 (T-1) is a sweep in conflict with main, rebuilt by its sweep command next pass: this pass is past its soft deadline']));
  const CUT = { ok: false, reason: 'later', why: 'too little of this pass is left to run the sweep command', cut: { reason: 'command', item: 'npm run sort-imports' } };
  const cut1 = run(sweep(), {}, { 'sweep-redo': CUT });
  const cutRec = JSON.parse(sets(cut1)[0].slice('sweep_redo='.length));
  t('DS-1197 a run the deadline stopped waits for the next pass, recorded against its head, with no fix worker',
    j([cutRec.head === HEAD, cutRec.outcome, applied(cut1).length]), j([true, 'cut', 0]));
  const cut2 = run(sweep({ sweep_redo: cutRec }), {}, { 'sweep-redo': CUT });
  t('DS-1197 stopped twice at one head, it is tried again and then refused as a command that does not finish: one item, no endless retry',
    j([types(cut2).includes('sweep-redo'), applied(cut2).length, JSON.parse(sets(cut2)[0].slice('sweep_redo='.length)).outcome, lines(cut2, 'report')]),
    j([true, 0, 'refused', ["T-1: PR #704 is a sweep in conflict with main, and its sweep command `npm run sort-imports` failed on the rebuilt branch: it did not finish in the time a pass leaves it, twice. Nothing was pushed: resolve the conflict on the PR's branch and push"]]));
}

// DS-1318 AC1: a ready PR whose only missing required check is the review gate, with no desk-review verdict
// at its head, is sent to a review worker; a clean verdict there sends none.
{
  const STATE = [{ name: '🔐 Review gate', kind: 'approval' }];
  const gate = { required: ['tests', '🔐 Review gate'], advisory: [] };
  const fb = { decision: null, head: HEAD, verdict: null, review: null, resolve: [], left: [], payload: {} };
  const none = { head: HEAD, clean: false, why: 'no desk-review verdict at its head', settle: false, person: false };
  const run = (v) => drive(snap([[tk(), pr([ok('tests')])]], { gate, stateChecks: STATE }), { feedback: fb, reads: () => reads({ ctx: { ...gate, stateChecks: STATE }, reads: { verdict: () => v } }) });
  const c = applied(run(none))[0]?.call;
  t('DS-1318 AC1 the pass sends it to a review worker at its head, out of draft', `${c?.call} ${c?.fix?.kind} ${c?.fix?.ready} ${c?.fix?.pr} ${c?.fix?.head === HEAD}`, 'requeue rereview true 697 true');
  t('DS-1318 a clean verdict at the head sends nothing', applied(run({ ...none, clean: true, why: null })).length, 0);
  // DS-1668 AC1: the route picked the try off a kept read; it goes out only after a fresh one finds no
  // verdict at the head.
  const live = (got) => drive(snap([[tk(), pr([ok('tests')])]], { gate, stateChecks: STATE }), { feedback: (a) => (a.fresh ? got : fb), reads: () => reads({ ctx: { ...gate, stateChecks: STATE }, reads: { verdict: () => none } }) });
  const asked = live(fb);
  t('DS-1668 AC1 a ready PR\'s review try reads its reviews fresh before it goes out', j([asked.filter((a) => a.type === 'feedback').map((a) => a.fresh ?? false), applied(asked)[0]?.call?.fix?.kind]), j([[false, true], 'rereview']));
  const posted = live({ ...fb, verdict: HEAD });
  t('DS-1668 AC1 a clean verdict the live read finds at the head sends no review try', j([applied(posted).length, lines(posted)]), j([0, [`fix tries: PR #697 (T-1) is out of draft: ${RECORDED}`]]));
  t('DS-1668 AC1 an unclean one listing nothing sends no review of the head but its own, posted again (DS-2016)', j(applied(live({ ...fb, review: { id: 'R2', verdict: { p1: '1' }, body: 'x' } })).map((a) => a.call?.fix?.relist)), j([true]));
  t('DS-1668 AC1 a live read that fails sends none', applied(live(null)).length, 0);
  t('DS-1668 AC1 nor does a head that moved', applied(live({ ...fb, head: 'd'.repeat(40) })).length, 0);
}

// DS-1668 (review round 4, F1): a review try picked from the PR's checks alone (gateTry's stale-verdict
// line, verdictTry's red verdict check) is picked again on every pass while the check is red. So a verdict
// the live read finds at the head is recorded there, and the next pass puts the PR to the person rather
// than wait again; a review that is not clean goes to its findings fix in the same pass.
{
  const STALE = 'No desk-review verdict on this PR. Run /desk-review and post it.';
  const kept = { decision: null, head: HEAD, verdict: null, review: null, resolve: [], left: [], late: [], payload: { read: 'kept' } };
  const clean = { ...kept, verdict: HEAD, payload: { read: 'live' } };
  const P1 = { id: 'R2', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- a.ts:1 x' };
  const routes = {
    'gateTry\'s stale line': { cfg: { gate: { required: ['tests', 'Review gate'], advisory: [] } }, checks: [ok('tests'), { ...red('Review gate', '9'), errors: [STALE] }], yet: `its "Review gate" check says: ${STALE}` },
    'verdictTry\'s red check': { cfg: { gate: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review', kind: 'verdict' }] }, checks: [ok('tests'), red('desk-review', '9')], yet: 'its "desk-review" check is red, and a rerun reads the same verdict' },
  };
  for (const [route, { cfg, checks, yet }] of Object.entries(routes)) {
    // One pass: `was` is the kept read, `now` the live one; the heads recorded are returned with its actions.
    const pass = (ticket, was, now) => {
      const recorded = [];
      const as = drive(snap([[ticket, pr(checks)]], cfg), { feedback: (a) => (a.fresh ? now : was),
        reads: () => reads({ ctx: { ...cfg.gate, stateChecks: cfg.stateChecks ?? [] }, reads: { posted: (payload) => { recorded.push(payload.read); return true; } } }) });
      return { as, recorded };
    };
    const none = pass(tk(), kept, kept);
    t(`DS-1668 F1 ${route}: with no verdict at the head the review try goes out, and nothing is recorded`, j([applied(none.as)[0]?.call?.fix?.kind, none.recorded]), j(['rereview', []]));
    const first = pass(tk(), kept, clean);
    t(`DS-1668 F1 ${route}: a clean verdict the live read finds is recorded at the head, off that read, with no try`, j([applied(first.as).length, first.recorded, lines(first.as)]), j([0, ['live'], [`fix tries: PR #697 (T-1) is out of draft: ${RECORDED}`]]));
    // The second pass: the ticket as recordVerdict left it, the check still red, the kept read caught up.
    const reviewed = tk({ verdict_heads: withVerdictHead(tk(), 697, HEAD) });
    const second = pass(reviewed, clean, clean);
    const c = applied(second.as)[0]?.call;
    t(`DS-1668 F1 ${route}: on the second pass it is the person's, not another wait`, j([c, lines(second.as), second.as.some((a) => a.type === 'feedback' && a.fresh)]),
      j([{ call: 'stuck', act: 'review', why: `a review verdict is posted at PR #697's head ${HEAD.slice(0, 12)}, and a head is reviewed once, so no review runs there again, yet ${yet}` }, [], false]));
    const lag = applied(pass(reviewed, kept, clean).as)[0]?.call;
    t(`DS-1668 F1 ${route}: so it is where the kept read still lags`, lag?.call, 'stuck');
    const found = pass(tk(), kept, { ...clean, verdict: null, review: P1 });
    const fx = applied(found.as)[0]?.call;
    t(`DS-1668 F1 ${route}: a review that is not clean, found live, goes to its findings fix in the same pass`, j([fx?.call, fx?.fix?.kind, fx?.fix?.ready, found.recorded, applied(found.as).length]), j(['requeue', 'review', true, ['live'], 1]));
    t(`DS-1668 F1 ${route}: off the live read, with no kept read after it`, found.as.filter((a) => a.type === 'feedback').at(-1)?.fresh, true);
    const unlisted = pass(tk(), kept, { ...clean, verdict: null, review: { ...P1, body: 'x' } });
    t(`DS-1668 F1 ${route}: one listing nothing is recorded, and posted again by a review worker (DS-2016)`, j([applied(unlisted.as).map((a) => a.call?.fix?.relist), unlisted.recorded]), j([[true], ['live']]));
  }
  const { cfg, checks } = routes['gateTry\'s stale line'];
  const unread = [];
  const failed = drive(snap([[tk(), pr(checks)]], cfg), { feedback: (a) => (a.fresh ? null : kept), reads: () => reads({ ctx: cfg.gate, reads: { posted: () => { unread.push(1); return true; } } }) });
  t('DS-1668 F1 a live read that failed records nothing and waits', j([applied(failed).length, unread, lines(failed)]), j([0, [], ['fix tries: PR #697 (T-1) is out of draft: its reviews could not be read live before a review try; the next pass tries again']]));
}

// #737: with merge-feedback-first on, a red check reading an outside reviewer's review goes ahead of the
// feedback route: a stale changes-requested decision from that reviewer's older review, after a feedback
// try, waits for its review of the new head rather than going to the person.
{
  const EXT = [{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot' }];
  const OLD = 'b'.repeat(40);
  const payload = { data: { repository: { pullRequest: { headRefOid: HEAD, reviewDecision: 'CHANGES_REQUESTED',
    reviews: { nodes: [{ id: 'R1', author: { login: 'agent-pullbot' }, body: 'P0: drops the row', state: 'CHANGES_REQUESTED', commit: { oid: OLD } }] }, reviewThreads: { nodes: [] } } } } };
  const fb = { decision: 'CHANGES_REQUESTED', head: HEAD, verdict: null, review: null, resolve: [], left: [], payload };
  const tried = tk({ fix_tries: [{ try: 1, of: 2, head: OLD, kind: 'feedback', what: 'review feedback: changes requested' }] });
  const as = drive(snap([[tried, pr([ok('tests'), red('🔐 Review gate', '88')])]], { stateChecks: EXT }), { feedback: fb, reads: () => reads({ ctx: { stateChecks: EXT } }) });
  t('#737 a stale changes-requested from the outside reviewer waits for its next review, not the person', applied(as).length, 0);
  t('#925 and the pass says it waits for that reviewer', lines(as, 'external-wait').some((l) => /PR #697 \(T-1\) is out of draft: .*waits for agent-pullbot to review the head/.test(l)), true);
  t('#1365 the wait goes to the pass as one on that reviewer, with its head, not as a line of its own', j([as.filter((a) => a.type === 'external-wait').map((a) => [a.pr, a.head === HEAD, a.login]), lines(as).some((l) => /waits for agent-pullbot/.test(l))]), j([[[697, true, 'agent-pullbot']], false]));
  t('#1365 and the reviewer read is reported: no review at the head, its last one when it was', j(as.filter((a) => a.type === 'external-seen').map((a) => [a.login, a.reviewedAtHead, a.last])), j([['agent-pullbot', false, null]]));
  const clean = drive(snap([[tk(), pr([ok('tests'), { ...ok('🔐 Review gate'), completed: '2026-11-24T11:35:00Z' }])]], { stateChecks: EXT }), { feedback: fb, reads: () => reads({ ctx: { stateChecks: EXT } }) });
  t('#1365 a ready PR whose outside reviewer check passed at the head is that reviewer\'s clean review, timed by the check', j(clean.filter((a) => a.type === 'external-seen').map((a) => [a.login, a.pr, a.reviewedAtHead, a.last])), j([['agent-pullbot', 697, true, '2026-11-24T11:35:00Z']]));
  const wasStuck = drive(snap([[{ ...tried, stuck: { why: 'x' } }, pr([ok('tests'), red('🔐 Review gate', '88')])]], { stateChecks: EXT }), { feedback: fb, reads: () => reads({ ctx: { stateChecks: EXT } }) });
  t('#925 a ticket stuck before has its stuck record cleared while it waits for the reviewer', j(wasStuck.filter((a) => a.type === 'set')), j([{ type: 'set', key: 'T-1', fields: ['stuck=null'] }]));
  const at = { ...payload, data: { repository: { pullRequest: { ...payload.data.repository.pullRequest, reviews: { nodes: [{ id: 'R2', author: { login: 'agent-pullbot' }, body: 'P1: still drops it', state: 'CHANGES_REQUESTED', commit: { oid: HEAD } }] } } } } };
  const as2 = drive(snap([[tried, pr([ok('tests'), red('🔐 Review gate', '88')])]], { stateChecks: EXT }), { feedback: { ...fb, payload: at }, reads: () => reads({ ctx: { stateChecks: EXT } }) });
  const c = applied(as2)[0]?.call;
  t('#737 its review of the new head goes to a feedback try marked for it, with its text', `${c?.call} ${c?.fix?.kind} ${c?.fix?.external?.login} ${c?.fix?.threads?.[0]?.text.startsWith("agent-pullbot's review body: P1")}`, 'requeue feedback agent-pullbot true');
  // DS-1780: its review carried forward through a base merge, already answered by a reply, is the person's,
  // the base merge read from the PR's own head moves.
  const carried = { ...at, data: { repository: { pullRequest: { ...at.data.repository.pullRequest,
    reviews: { nodes: [{ ...payload.data.repository.pullRequest.reviews.nodes[0], body: 'P1: src/a.ts:3 still drops it', submittedAt: '2026-12-01T10:00:00Z' }, { ...at.data.repository.pullRequest.reviews.nodes[0], body: 'P1: src/a.ts:3 still drops it', submittedAt: '2026-12-01T12:05:00Z' }] },
    comments: { nodes: [{ id: 'C1', author: { login: 'avr' }, body: 'It keeps the row: see the description', createdAt: '2026-12-01T11:00:00Z' }] },
    commits: { nodes: [{ commit: { oid: HEAD, committedDate: '2026-12-01T12:00:00Z' } }] } } } } };
  let askedFrom = null;
  const carriedReads = (only) => () => reads({ ctx: { stateChecks: EXT }, reads: { moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: (from) => { askedFrom = from; return only; } }) } });
  const as3 = applied(drive(snap([[tried, pr([ok('tests'), red('🔐 Review gate', '88')])]], { stateChecks: EXT }), { feedback: { ...fb, payload: carried }, reads: carriedReads(true) }))[0]?.call;
  t('DS-1780 AC1 a carried-forward review a reply answered goes to the person, asked from its earlier head', `${as3?.call} ${/ask agent-pullbot for a fresh review/.test(as3?.why ?? '')} ${askedFrom === OLD}`, 'stuck true true');
  const as4 = applied(drive(snap([[tried, pr([ok('tests'), red('🔐 Review gate', '88')])]], { stateChecks: EXT }), { feedback: { ...fb, payload: carried }, reads: carriedReads(false) }))[0]?.call;
  t('DS-1780 a head with a commit of its own since goes to its feedback try', as4?.call, 'requeue');
}

// AC2: failed after two fix tries not spent on red checks naming a cause: stuck, and no third try.
{
  const two = [{ try: 1, head: 'b'.repeat(40), kind: 'checks', what: 'red: Lint' }, { try: 2, head: 'c'.repeat(40), kind: 'checks', what: 'red: Lint' }];
  const as = drive(snap([[tk({ fix_tries: two }), redPr()]]));
  const c = applied(as)[0]?.call;
  t('AC2 after two tries it returns a stuck record', j([applied(as).length, c?.call, c?.why]), j([1, 'stuck', 'still red after 2 fix tries: Backend tests, Lint']));
  t('AC2 and no third try', as.some((a) => a.type === 'apply' && a.call.call === 'requeue'), false);
  const first = drive(snap([[tk(), redPr()]]));
  t('a red PR with no try yet gets try 1', j([applied(first)[0]?.call.call, applied(first)[0]?.call.fix.try]), j(['requeue', 1]));
  t('a red PR is not read for conflicts or reviewers', j(types(first)), j(['gate-hold', 'reads', 'apply']));
}

// AC4: the decision starts no process, calls no git, gh or Jira, and writes nothing.
{
  const two = [{ try: 1, head: 'b'.repeat(40), kind: 'checks' }, { try: 2, head: 'c'.repeat(40), kind: 'checks' }];
  const r = withNoIo(() => types(drive(snap([[tk(), dirtyPr()], [tk({ key: 'T-2', fix_tries: two }), redPr()], [tk({ key: 'T-3' }), pr([ok('tests')])]]))));
  t('AC4 the decision returns its actions with no process started or file written', j([r.threw, r.calls]), j([null, []]));
  t('AC4 and returns them', r.out?.filter((x) => x === 'apply').length, 2);
}

// Config rows that do not parse make no try at all.
{
  const as = drive(snap([[tk(), dirtyPr()]], { rowErrors: ['§4 State checks does not parse: x (want y)'] }));
  t('a row that does not parse says so once, and makes no try', j(as), j([{ type: 'out', line: 'fix tries: none this pass, since config §4 State checks does not parse: x (want y). Run /desk-setup' }]));
  t('with no ready PR it says nothing', j(drive(snap([], { rowErrors: ['x'] }))), '[]');
}

// The reviewer check: a PR red only on a verdict state check, with the reviewer check failing, is held.
{
  const verdictPr = pr([ok('tests'), red('desk-review', '9')]);
  const s = snap([[tk(), verdictPr]], { reviewer: { key: 'reviewer', why: 'the account is not counted' }, gate: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review', kind: 'verdict' }] });
  t('reviewerGated reads that PR as held', reviewerGated(verdictPr, s), true);
  t('and not with no failing reviewer check', reviewerGated(verdictPr, { ...s, reviewer: null }), false);
  const as = drive(s);
  t('a held PR reads its review, with gate reviewers\' counted, then marks its hold and gets nothing else', j(as), j([{ type: 'reads', key: 'T-1', dirty: false, dirtyFiles: null }, { type: 'feedback', key: 'T-1', pr: 697, gate: true }, { type: 'gate-hold', key: 'T-1', on: true }]));
}

// Held only because the gate counts another account, a head the merge driver would hold for want
// of a clean verdict still gets its review try while the gate is red.
{
  const verdictPr = pr([ok('tests'), red('desk-review', '9')]);
  const base = { gate: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review', kind: 'verdict' }] };
  const s = snap([[tk(), verdictPr]], { ...base, reviewer: { key: 'reviewer', kind: 'mismatch', why: 'the gate counts another account' } });
  const fb = { head: HEAD, left: [], decision: null, review: null, payload: {} };
  const stale = { clean: false, why: 'its review verdict is for bbbbbbbbb, not the head' };
  const as = drive(s, { feedback: fb, reads: () => reads({ reads: { atHead: () => stale } }) });
  const c = applied(as)[0]?.call;
  t('#881 a mismatch-held PR with a stale verdict marks its hold and gets a review try', j([as.find((a) => a.type === 'gate-hold'), c?.call, c?.fix?.kind, c?.fix?.ready, c?.fix?.held]), j([{ type: 'gate-hold', key: 'T-1', on: true }, 'requeue', 'rereview', true, true]));
  t('#881 its try says why', c?.fix?.what, 'review its head: its review verdict is for bbbbbbbbb, not the head');
  const heldLive = drive(s, { feedback: (a) => (a.fresh ? { ...fb, verdict: HEAD } : fb), reads: () => reads({ reads: { atHead: () => stale } }) });
  t('DS-1668 AC1 a held PR\'s review try waits on a verdict a fresh read finds at its head', j([applied(heldLive).length, heldLive.some((a) => a.type === 'feedback' && a.fresh)]), '[0,true]');
  const heldFound = drive(s, { feedback: (a) => (a.fresh ? { ...fb, review: { id: 'R1', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- a.ts:1 x' } } : fb), reads: () => reads({ reads: { atHead: () => stale } }) });
  t('DS-1668 F1 a review that is not clean, found live on a held PR, gets its review fix and lifts the hold', j([applied(heldFound)[0]?.call?.fix?.kind, heldFound.filter((a) => a.type === 'gate-hold').map((a) => a.on)]), j(['review', [true, false]]));
  const clean = drive(s, { feedback: fb, reads: () => reads({ reads: { atHead: () => ({ clean: true }) } }) });
  t('#881 one whose head has a clean verdict gets nothing', applied(clean).length, 0);
  const findings = drive(s, { feedback: { ...fb, review: { id: 'R1', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- a.ts:1 x' } }, reads: () => reads({ reads: { atHead: () => stale } }) });
  const fx = applied(findings)[0]?.call;
  t('#902 one with a review at its head that is not clean gets a review fix, out of draft', j([fx?.call, fx?.fix?.kind, fx?.fix?.ready]), j(['requeue', 'review', true]));
  t('#902 and is not marked held', j(findings.find((a) => a.type === 'gate-hold')), j({ type: 'gate-hold', key: 'T-1', on: false }));
  const signinFindings = drive(snap([[tk(), verdictPr]], { ...base, reviewer: { key: 'reviewer-signin', kind: 'auth', why: 'signed out' } }), { feedback: { ...fb, review: { id: 'R1', verdict: { p0: '1', p1: '0' }, body: '### P0 (1)\n- a.ts:1 x' } }, reads: () => reads() });
  t('#902 whatever the reviewer check failed on', applied(signinFindings)[0]?.call?.fix?.kind, 'review');
  const elsewhere = drive(s, { feedback: { ...fb, head: 'd'.repeat(40), review: { id: 'R1', verdict: { p0: '1' }, body: 'x' } }, reads: () => reads() });
  t('#902 a review read at another head is not worked, and the hold stands', j([applied(elsewhere).length, elsewhere.find((a) => a.type === 'gate-hold')?.on]), j([0, true]));
  const personOnly = { id: 'R2', verdict: { p0: '0', p1: '0', gaps: '1' }, body: "### Requirement gaps\n- PERSON'S CALL · AC2: \"x\" — only the person can settle it\n" };
  const toPerson = drive(s, { feedback: { ...fb, review: personOnly }, reads: () => reads() });
  t('#902 a review whose only gap is the person\'s goes to them, and the hold lifts', j([applied(toPerson)[0]?.call?.call, toPerson.find((a) => a.type === 'gate-hold')?.on]), j(['stuck', false]));
  const unlisted = { feedback: { ...fb, review: { id: 'R3', verdict: { p0: '1' }, body: 'no list' } } };
  const noList = drive(s, { ...unlisted, reads: () => reads({ reads: { comments: () => null } }) });
  t('#902 a review that yields no call keeps its hold, as one whose inline comments GitHub did not give does (DS-2016 AC4)', j([applied(noList).length, noList.find((a) => a.type === 'gate-hold')?.on]), j([0, true]));
  const again = drive(s, { ...unlisted, reads: () => reads() });
  t('DS-2016 AC1 one listing nothing is posted again by a review worker, out of draft, read live first', j([applied(again)[0]?.call?.fix?.relist, applied(again)[0]?.call?.fix?.ready, again.some((a) => a.type === 'feedback' && a.fresh)]), j([true, true, true]));
  const twice = drive(snap([[tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] }), verdictPr]], { ...base, reviewer: s.reviewer }), { ...unlisted, reads: () => reads() });
  t('DS-2016 AC3 after that try it is the person\'s, saying so', applied(twice)[0]?.call?.why, 'its review was posted again and still lists nothing desk can read for 1 P0');
  const ungated = drive(snap([[tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] }), pr([ok('tests')])]]), { ...unlisted, reads: () => reads() });
  t('DS-2016 AC3 so is a green ready PR\'s, with no merge grant', applied(ungated)[0]?.call?.why, 'its review was posted again and still lists nothing desk can read for 1 P0');
  // The person's gap is listed; its deferred P2s are not, before the relist try or after it.
  const beside = { feedback: { ...fb, review: { ...personOnly, verdict: { p0: '0', p1: '0', p2: '2', deferred: '2', gaps: '1' } } }, reads: () => reads() };
  const besideOf = (s1) => applied(drive(s1, beside))[0]?.call?.why;
  const both = "its review was posted again and still lists nothing desk can read for 2 P2; review gaps only you can settle: PERSON'S CALL · AC2: \"x\" — only the person can settle it";
  t('DS-2016 AC3 beside a gap only the person settles, a ready PR\'s reason says both, held by its reviewer check or not',
    j([[tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] }), verdictPr], [tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] }), pr([ok('tests')])]].map((x, i) => besideOf(i ? snap([x]) : snap([x], { ...base, reviewer: s.reviewer })))), j([both, both]));
  const gateOnly = drive(s, { feedback: { ...fb, review: null, gateReview: unlisted.feedback.review }, reads: () => reads() });
  t('DS-2016 a gate reviewer\'s own review is never posted again by desk', applied(gateOnly).length, 0);
  const gateAfter = drive(snap([[tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] }), verdictPr]], { ...base, reviewer: s.reviewer }), { feedback: { ...fb, review: null, gateReview: unlisted.feedback.review }, reads: () => reads() });
  t('DS-2016 nor said to have been, where desk posted its own again at that head, and the hold stays', j([applied(gateAfter).length, gateAfter.find((a) => a.type === 'gate-hold')?.on]), j([0, true]));
  const p0 = { id: 'R4', verdict: { p0: '1', p1: '0' }, body: '### P0 (1)\n- src/a.ts:3 the refund rollback deletes the event' };
  const masked = drive(s, { feedback: { ...fb, review: null, gateReview: p0 }, reads: () => reads() });
  t('#902 a gate reviewer\'s review is worked though desk\'s own later verdict is clean', applied(masked)[0]?.call?.fix?.kind, 'review');
  const signin = drive(snap([[tk(), verdictPr]], { ...base, reviewer: { key: 'reviewer-signin', kind: 'auth', why: 'signed out' } }), { feedback: fb, reads: () => reads({ reads: { atHead: () => stale } }) });
  t('#881 a reviewer that cannot be read still holds the review', j(signin), j([{ type: 'reads', key: 'T-1', dirty: false, dirtyFiles: null }, { type: 'feedback', key: 'T-1', pr: 697, gate: true }, { type: 'gate-hold', key: 'T-1', on: true }]));
}

// A green PR: its review threads are read, and a stale stuck record is cleared.
{
  const green = pr([ok('tests')]);
  const as = drive(snap([[tk({ stuck: { why: 'x' } }), green]]));
  t('threads that could not be read are said, and nothing is tried', lines(as)[0], 'fix tries: PR #697 (T-1): its review threads could not be read; the next pass tries again');
  t('a ticket with nothing to fix has its stuck record cleared', j(as.filter((a) => a.type === 'set')), j([{ type: 'set', key: 'T-1', fields: ['stuck=null'] }]));
  t('but not on a dry run', as.length - drive(snap([[tk({ stuck: { why: 'x' } }), green]], { dry: true })).length, 1);
  const fb = { head: HEAD, left: [], decision: null, review: { id: 'R1', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- src/a.ts:12 the loop never ends' }, payload: {} };
  const rv = drive(snap([[tk(), green]]), { feedback: fb });
  const c = applied(rv)[0]?.call;
  t('a review at its head that is not clean goes to a review fix, out of draft', j([c?.call, c?.fix?.kind, c?.fix?.ready]), j(['requeue', 'review', true]));
  // A round whose gaps only widen a broad AC an earlier try worked, past triage's files: the scope question.
  const broad1 = 'AC2: "an avatar wherever a person shows" — src/list.tsx:4 shows a name with no avatar';
  const wideTk = tk({ fix_tries: [{ try: 1, head: 'b'.repeat(40), kind: 'review', gaps: [broad1] }] });
  const wideFb = { ...fb, review: { id: 'R2', verdict: { p0: '0', p1: '0', gaps: '1' }, body: '### Requirement gaps\n- AC2: "an avatar wherever a person shows" — src/card.tsx:9 shows a name with no avatar\n' } };
  const wideReads = (outside) => () => reads({ reads: { outside: () => outside, title: () => 'Show the avatar on the people list' } });
  const wide = applied(drive(snap([[wideTk, green]]), { feedback: wideFb, reads: wideReads(['src/card.tsx']) }))[0]?.call;
  t('a ready PR\'s widening round past triage\'s files is the person\'s scope question, not a fix try', j([wide?.call, /^review gaps only you can settle: PERSON'S CALL: AC2 reads wider than the title \("Show the avatar on the people list"\)/.test(wide?.why ?? '')]), j(['stuck', true]));
  const inside = applied(drive(snap([[wideTk, green]]), { feedback: wideFb, reads: wideReads([]) }))[0]?.call;
  t('inside triage\'s files it is not: the gap at its new file:line gets its try', j([inside?.call, (inside?.why ?? '').startsWith('review gaps only you can settle')]), j(['requeue', false]));
  // DS-1554: a red that only failed runner setup waits on the driver's rerun, which it makes beside no open feedback.
  const setupRed = [[tk({ stuck: { why: 'x' } }), pr([ok('tests'), red('Lint', '902')])]];
  const setupReads = () => reads({ ctx: { rerunPerm: 'yes', reruns: () => 0, rerunsOk: () => 0, setup: () => ['Install browsers'] } });
  t('DS-1554 a setup red beside open feedback gets its feedback try', applied(drive(snap(setupRed), { feedback: { ...fb, review: null, left: [{ id: 'TH1', text: 'a thread' }] }, reads: setupReads }))[0]?.call.fix?.kind, 'feedback');
  const setupAlone = drive(snap(setupRed), { feedback: { ...fb, review: null }, reads: setupReads });
  t('DS-1554 a setup red with none waits, said, and drops a stuck record', j([applied(setupAlone).length, setupAlone.find((a) => a.type === 'set')?.fields, /failed setting up its runner/.test(lines(setupAlone).at(-1))]), j([0, ['stuck=null'], true]));
  const moved = drive(snap([[tk(), green]]), { feedback: { ...fb, head: 'd'.repeat(40) } });
  t('threads read at another head make no try', applied(moved).length, 0);
  const worked = { head: HEAD, left: [{ id: 'TH1', text: 'a thread' }], decision: null, review: null, payload: {} };
  const tried = tk({ state: 'done', fix: { kind: 'feedback', try: 1, of: 2, head: 'e'.repeat(40), finished: 'x', threads: [{ id: 'TH1', text: 'a thread' }] } });
  const unsettled = drive(snap([[tried, green]]), { feedback: worked, 'settle-worked': [] });
  t('a thread a finished try worked that GitHub would not settle holds any new try', j([types(unsettled).includes('settle-worked'), applied(unsettled).length]), j([true, 0]));
  // After the try, a clean verdict at its head: the thread it quoted is replied on and resolved, and
  // nothing is stuck. One with a later reply is left open.
  const at = '2026-11-23T10:00:00Z';
  const triedAt = tk({ state: 'done', stuck: { why: 'review feedback still open' }, fix: { ...tried.fix, at, threads: [{ id: 'TH1', text: 'a thread', last_at: '2026-11-23T10:00:30Z' }] } });
  const done = drive(snap([[triedAt, green]]), { feedback: worked, 'settle-worked': (a) => a.worked.map((x) => x.id) });
  t('a clean verdict after a try that quoted one thread resolves it, and the PR is not stuck', j([done.find((a) => a.type === 'settle-worked')?.worked.map((x) => x.id), applied(done).length, done.some((a) => a.type === 'set' && a.fields.includes('stuck=null'))]), j([['TH1'], 0, true]));
  const replied = { ...worked, left: [{ id: 'TH1', text: 'a thread', last: { login: 'agent-pullbot', at: '2026-11-23T11:00:00Z', first: 'Not fixed: line 4 still drops it' } }] };
  const open = drive(snap([[triedAt, green]]), { feedback: replied });
  t('a thread with a later comment stays open', types(open).includes('settle-worked'), false);
  const held = snap([[triedAt, pr([ok('tests'), red('desk-review', '9')])]], { gate: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review', kind: 'verdict' }], reviewer: { key: 'reviewer', kind: 'mismatch', why: 'the gate counts another account' } });
  const heldDone = drive(held, { feedback: worked, 'settle-worked': (a) => a.worked.map((x) => x.id) });
  t('a PR the reviewer check holds has the thread resolved too', j([heldDone.find((a) => a.type === 'settle-worked')?.worked.map((x) => x.id)?.join(), heldDone.some((a) => a.type === 'gate-hold')]), j(['TH1', true]));
}

// A §4 Check builds check, built on its own: nothing is applied once the build starts.
{
  const build = { call: 'build', why: 'built', command: 'make it', checks: ['Image'] };
  const as = drive(snap([[tk(), redPr()]]), { reads: () => reads({ ctx: { builds: [{ name: 'Backend tests' }, { name: 'Lint' }], build: () => build } }) });
  t('a build that started applies nothing', j([types(as).includes('check-build'), applied(as).length]), j([true, 0]));
  const failed = drive(snap([[tk(), redPr()]]), { reads: () => reads({ ctx: { builds: [{ name: 'Backend tests' }, { name: 'Lint' }], build: () => build } }), 'check-build': { call: 'person', lead: 'its check build could not start', action: 'run it' } });
  t('one that could not start is stuck, with what to run', j([applied(failed)[0]?.call.call, applied(failed)[0]?.call.checks?.[0]]), j(['stuck', { name: 'Image', command: 'run it' }]));
  // No try left on Lint, and the build of the other red check failed: the stuck reason names neither build nor failure.
  const lead = 'its check build `make it` exited 1', broke = { call: 'person', why: `${lead} at abc`, lead, each: { build: 'make it', error: 'boom' } };
  const spent = tk({ fix_tries: ['b', 'c'].map((h, i) => ({ try: i + 1, head: h.repeat(40), kind: 'checks', what: 'red: Lint' })) });
  const beside = (o = {}) => drive(snap([[{ ...spent, ...o }, redPr()]]), { reads: () => reads({ ctx: { builds: [{ name: 'Backend tests' }], build: () => broke } }) });
  const first = beside(), why = applied(first)[0]?.call.why;
  const said = (as) => lines(as).filter((l) => l.includes('its check build'));
  t('DS-2106 a build that failed beside another stuck check is said on its own line', j([why, said(first)]), j(['still red after 2 fix tries: Backend tests says "boom", Lint', [`fix tries: PR #${redPr().pr} (T-1) is out of draft: ${lead}`]]));
  t('DS-2106 once: a later pass with the same stuck record says nothing more', j(said(beside({ stuck: { why, head: HEAD } }))), '[]');
}

// How the report names a try.
t('tryLabel: a numbered fix try', tryLabel({ kind: 'checks', try: 1, of: 2 }), 'fix try 1 of 2');
t('tryLabel: a review try', tryLabel({ kind: 'rereview', try: 2, of: 2 }), 'review try 2 of 2');
t('tryLabel: a protected files try', tryLabel({ kind: 'protected', try: 1, of: 2 }), 'protected files try 1 of 2');
t('tryLabel: an extra try', tryLabel({ kind: 'checks', extra: true }), 'extra fix try');
t('tryLabel: the capture try', tryLabel({ kind: 'capture' }), 'capture try');

// A deploy platform failing for every PR: one outage for the batch (decideOutage), its PRs held from
// fix tries, re-run on one PR on a back-off, and cleared once a PR passes it.
{
  const G = { required: ['tests', 'Deploy preview'], advisory: [] };
  const LINE = 'Error: The project is blocked by the platform, please retry later';
  const T0 = Date.parse('2026-11-22T10:00:00Z');
  const deploy = (n, o = {}) => ({ ...red('Deploy preview', String(900 + n)), errors: [o.line ?? LINE], ...o.check });
  const entry = (n, checks, o = {}) => ({ t: tk({ key: `O-${n}`, branch: `task/O-${n}` }), s: pr(checks, { pr: n, ...o }) });
  const three = [701, 702, 703].map((n) => entry(n, [ok('tests'), deploy(n)]));
  const handlersFor = (answers) => Object.fromEntries(['out', 'report', 'outage-rerun', 'outage-hold', 'outage-held', 'set-batch'].map((type) => [type, (a) => (typeof answers[type] === 'function' ? answers[type](a) : answers[type])]));
  const outage = (prs, o = {}, answers = {}) => {
    const report = { failed: [] };
    const as = runSteps({ name: 'outage', snapshot: () => ({ prs, gate: G, was: {}, now: T0, dry: false, rowErrors: [], ...o }), decide: decideOutage, handlers: handlersFor({ 'outage-rerun': { ok: true }, ...answers }), report });
    if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
    return { as, held: as.find((a) => a.type === 'outage-held'), hold: as.find((a) => a.type === 'outage-hold')?.hold, reruns: as.filter((a) => a.type === 'outage-rerun') };
  };
  const fixes = (prs, o) => drive(snap(prs.map((e) => [e.t, e.s]), { gate: G, outage: o.held.held.size ? o.held.held : null, outageRerun: o.held.rerun }), { reads: () => reads({ ctx: { required: G.required } }) });

  // #1250: 14 PRs red only on a review gate waiting for its reviewer are no outage: no hold, no OUTAGE line.
  const GATED = { required: ['tests', '🔐 Review gate', 'desk-review verdict', 'Deploy preview'], advisory: [] };
  const STATE = [{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot' }];
  const waits = (n) => ({ ...red('🔐 Review gate', String(1200 + n)), errors: [`No PullBot review from agent-pullbot at ${'a'.repeat(9)} yet`] });
  const gated = Array.from({ length: 14 }, (_, i) => entry(800 + i, [ok('tests'), waits(800 + i)]));
  const quiet = outage(gated, { gate: GATED, stateChecks: STATE });
  t('#1250 14 PRs red only on a review gate waiting for its reviewer raise no outage', `${quiet.held?.held?.size ?? 0} ${j(quiet.hold ?? {})}`, '0 {}');
  t('#1250 and the pass says no OUTAGE line', lines(quiet.as, 'report').filter((l) => /OUTAGE/.test(l)).length, 0);
  const verdictWaits = Array.from({ length: 3 }, (_, i) => entry(830 + i, [ok('tests'), { ...red('desk-review verdict', String(1300 + i)), errors: ['No desk-review verdict on this PR. Run /desk-review and post it.'] }]));
  t('#1250 nor does desk\'s own verdict check red on many PRs', outage(verdictWaits, { gate: GATED, stateChecks: STATE }).held?.held?.size ?? 0, 0);
  const shared = [...gated.slice(0, 3).map((e, i) => entry(800 + i, [ok('tests'), waits(800 + i), deploy(800 + i)]))];
  t('#1250 the same deploy error on a check that is no gate still raises the outage', j(outage(shared, { gate: GATED, stateChecks: STATE }).held?.held?.get('Deploy preview')?.prs), j([800, 801, 802]));

  // DS-1192: re-run by the pass, the outage waits on nobody; with §3 ci-rerun not yes, every re-run is refused, so it is the row's.
  const causeOf = (o) => o.as.find((a) => a.type === 'report' && /OUTAGE/.test(a.line))?.cause;
  const asked = outage(three, { ciRerun: 'ask' }, { 'outage-rerun': { ok: false, why: 'config §3 ci-rerun is "ask"' } });
  t('DS-1192 an outage the pass re-runs is a rerun; with ci-rerun not granted it is a grant, and says the pass re-runs nothing',
    `${causeOf(outage(three, { ciRerun: 'yes' }))} ${causeOf(asked)} ${/re-runs nothing while config §3 ci-rerun is "ask"/.test(asked.as.find((a) => a.cause === 'grant')?.line ?? '')}`, 'rerun grant true');

  // DS-2013 AC6: with re-runs not granted, none is tried or counted, and every line names the row that stops them.
  const noRow = { ciRerun: 'no', ciRerunKey: 'standing-ci-rerun' };
  const begun = outage(three, noRow);
  const off = outage(three, { ...noRow, was: begun.hold, now: T0 + 3 * 3600e3 });
  const offLines = [...lines(off.as, 'report'), ...applied(fixes(three, off)).map((a) => a.call.why)];
  t('DS-2013 AC6 past its back-off no re-run is tried, so none is kept as refused', j([off.reruns.length, (off.hold ?? begun.hold)['Deploy preview'].reruns]), '[0,[]]');
  t('DS-2013 AC6 the waiting line, the escalation and each held PR name the row, and none says the pass keeps re-running it',
    j([offLines.length, offLines.every((l) => l.includes('config §3 standing-ci-rerun is "no"')), offLines.some((l) => /keeps re-running|re-runs it on one PR|next re-run on one PR/.test(l))]), '[5,true,false]');
  const besideLint = applied(drive(snap([[tk({ key: 'O-701', branch: 'task/O-701' }), pr([red('Lint', '5'), deploy(701)], { pr: 701 })]], { gate: G, outage: off.held.held, outageRerun: [] }), { reads: () => reads({ ctx: { required: [...G.required, 'Lint'] } }) }));
  t('DS-2013 AC6 nor does the try for a check of the PR\'s own, told to leave the held one', j((besideLint[0]?.call.fix?.not_mine ?? []).map((f) => [f.name, f.command])),
    j([['Deploy preview', 'its platform is failing for every PR: the pass holds it, and re-runs nothing while config §3 standing-ci-rerun is "no"']]));

  // AC1: the same check red on three PRs with one platform line: no fix try for any.
  const first = outage(three);
  t('AC1 the check is held for the batch, with its three PRs', j(first.held.held.get('Deploy preview')?.prs), j([701, 702, 703]));
  t('AC1 no fix try is spent on it for any of them', applied(fixes(three, first)).map((a) => `${a.key} ${a.call.call} ${a.call.label}`).join(), 'O-701 held OUTAGE,O-702 held OUTAGE,O-703 held OUTAGE');
  t('AC1 the hold is kept from the pass it began', j(first.hold), j({ 'Deploy preview': { line: 'error: the project is blocked by the platform, please retry later', text: LINE, prs: [701, 702, 703], since: '2026-11-22T10:00:00.000Z', reruns: [], seen: [701, 702, 703].map((n) => ({ pr: n, head: HEAD, run: String(900 + n) })) } }));
  // #1327: a check a PR is held on as red on its base at its head is its base's, not a platform's: it neither starts nor joins a hold.
  const baseHeld = (e) => ({ ...e, t: { ...e.t, base_red: { class: 'base red', head: HEAD, merge_base: 'm'.repeat(40), checks: [], cleared: ['Deploy preview'] } } });
  const stale = outage([baseHeld(three[0]), baseHeld(three[1]), three[2]]);
  t('#1327 two of three PRs red on it only as their base was: no outage hold, no OUTAGE line', `${stale.held?.held?.size ?? 0} ${lines(stale.as, 'report').filter((l) => /OUTAGE/.test(l)).length}`, '0 0');
  t('#1327 the same PRs on another head are read as before', outage([{ ...baseHeld(three[0]), s: { ...three[0].s, head: 'f'.repeat(40) } }, baseHeld(three[1]), three[2]]).held?.held?.size ?? 0, 1);
  // Red on it at their merge base, with no hold naming it, and green on the base since (staleOf): the same.
  const staleOf = (tk, p, names) => ([701, 702].includes(p.pr) ? names.filter((n) => n === 'Deploy preview') : []);
  t('#1327 two PRs red on it where their base was red, green since, start no hold', outage(three, { staleOf }).held?.held?.size ?? 0, 0);
  const passed = [three[0], three[1], entry(703, [ok('tests'), ok('Deploy preview')])];
  const staleClear = outage(passed, { staleOf, was: first.hold, now: T0 + 13 * 60 * 1000 });
  t('#1327 as a hold they were in clears, their stale runs are not re-run', j(staleClear.reruns.map((a) => a.pr)), '[]');
  t('#1327 nor are they owed a re-run, so their fix tries update them', j(staleClear.held?.rerun ?? []), '[]');
  // DS-1183: a PR into a feature base, or into the default branch while it is recorded red, waits on its
  // base's repair: it neither starts nor joins a hold.
  const into = (e, base) => ({ ...e, s: { ...e.s, base } });
  const onFeature = outage(three.map((e) => into(e, 'feat/DS-691-desk-app')), { base: 'main' });
  t('DS-1183 AC1 PRs into a feature base red with one line start no hold and say no OUTAGE line', `${onFeature.held?.held?.size ?? 0} ${lines(onFeature.as, 'report').filter((l) => /OUTAGE/.test(l)).length}`, '0 0');
  const inBatch = outage(three.map((e) => into(e, 'feat/DS-691-desk-app')), { base: 'feat/DS-691-desk-app', repoDefault: 'main', baseRed: false });
  t('DS-1183 AC1 nor do they in a feature batch, whose base is that feature branch and is green', inBatch.held?.held?.size ?? 0, 0);
  t('DS-1183 AC3 while PRs into main in a batch on main still start it', outage(three.map((e) => into(e, 'main')), { base: 'main', repoDefault: 'main', baseRed: false }).held.held.size, 1);
  t('DS-1183 AC1 nor does one into main beside one into a feature base',outage([into(three[0], 'main'), into(three[1], 'feat/x')], { base: 'main' }).held?.held?.size ?? 0, 0);
  t('DS-1183 AC2 PRs into main while main is recorded red start no hold', outage(three.map((e) => into(e, 'main')), { base: 'main', baseRed: true }).held?.held?.size ?? 0, 0);
  const redLater = outage(three.map((e) => into(e, 'main')), { base: 'main', baseRed: true, was: first.hold, now: T0 + 60 * 1000 });
  t('DS-1183 AC2 a hold that began before main went red is lifted', j([redLater.held.held.size, redLater.hold, redLater.reruns.length]), j([0, {}, 0]));
  t('DS-1183 AC3 PRs into a green main start the hold as today', j(outage(three.map((e) => into(e, 'main')), { base: 'main', baseRed: false }).held.held.get('Deploy preview')?.prs), j([701, 702, 703]));
  // DS-1183 AC4: the hold re-runs one run at one head at most §3b "Outage re-runs per run" times.
  const spentOn = (counts, head = HEAD) => ({ 'Deploy preview': { ...first.hold['Deploy preview'], reruns: counts.flatMap(([n, k]) => Array.from({ length: k }, () => ({ pr: n, head, run: String(900 + n), at: '2026-11-22T10:00:00.000Z', ok: true }))) } });
  const due = T0 + 31 * 60 * 1000;
  t('DS-1183 AC4 a run re-run twice at its head is re-run again', j(outage(three, { was: spentOn([[701, 2]]), now: due }).reruns.map((a) => [a.pr, a.run])), j([[701, '1601']]));
  const spent = outage(three, { was: spentOn([[701, 3]]), now: due });
  t('DS-1183 AC4 once one run is re-run 3 times at its head it re-runs no more, on any PR', spent.reruns.length, 0);
  const spentSaid = lines(spent.as, 'report').filter((l) => /OUTAGE/.test(l));
  t('DS-1183 AC4 and raises one item naming the check and the run', spentSaid.length === 1 && spentSaid[0].includes('"Deploy preview"') && spentSaid[0].includes('re-run 3 times at the same head (run 1601 on PR #701)') && !/next re-run/.test(spentSaid[0]), true);
  const refusedOn = { 'Deploy preview': { ...first.hold['Deploy preview'], reruns: Array.from({ length: 3 }, () => ({ pr: 701, head: HEAD, run: '1601', at: '2026-11-22T10:00:00.000Z', ok: false })) } };
  t('DS-1183 AC4 re-runs GitHub refused do not count toward the cap', j(outage(three, { was: refusedOn, now: T0 + 31 * 60 * 1000 }).reruns.map((a) => a.pr)), j([701]));
  t('DS-1183 AC4 the same count at an older head does not stop it',outage(three, { was: spentOn([[701, 3]], 'f'.repeat(40)), now: due }).reruns.length, 1);
  t('DS-1183 AC4 the row sets the cap', j([['1', 1], ['4', 3]].map(([m, k]) => outage(three, { was: spentOn([[701, k]]), now: due, rerunsMax: m }).reruns.map((a) => a.pr))), j([[], [701]]));
  t('DS-1183 AC5 the row unset, blank or not a whole number reads as 3', j([undefined, null, '', 'TODO', '2.5', ' 5 '].map(outageRerunsMax)), j([3, 3, 3, 3, 3, 5]));
  t('DS-1183 AC5 and the hold reads it so: with no row a run re-run 3 times is not re-run again', outage(three, { was: spentOn([[701, 3]]), now: due, rerunsMax: undefined }).reruns.length, 0);
  const escalated = lines(outage(three, { was: spentOn([[701, 3]]), now: T0 + 3 * 3600e3 }).as, 'report').filter((l) => /PLATFORM OUTAGE/.test(l));
  t('DS-1183 AC4 the escalation past the deadline says the re-runs stopped at the cap, not that none can run', escalated.length === 1 && /re-run as often as config §3b "Outage re-runs per run" allows/.test(escalated[0]) && !/keeps re-running|no Actions run reports it/.test(escalated[0]), true);
  // AC2: one line, naming the check and the error line, and no STUCK line.
  const said = lines(first.as, 'report');
  t('AC2 the pass says it once, naming the check and the error line', said.length === 1 && said[0].startsWith(`OUTAGE — the deploy platform is failing for every PR: "Deploy preview" is red on 3 open PRs (#701, #702, #703) with the same error, "${LINE}", so no fix try is spent on it and none of them is stuck.`), true);
  t('AC2 and says when the next re-run is', /next re-run on one PR whose run has completed is due at 10:12 UTC/.test(said[0]), true);
  t('AC2 no rerun before the back-off has passed', first.reruns.length, 0);
  // AC3: once the back-off has passed, the check is re-run on one PR whose run has completed.
  const running = entry(701, [ok('tests'), deploy(701), { name: 'Build', status: 'in_progress', conclusion: null, runId: '1601' }]);
  running.s.checks[1] = { ...running.s.checks[1], runId: '1601' };
  const later = outage([running, ...three.slice(1)], { was: first.hold, now: T0 + 13 * 60 * 1000 });
  t('AC3 after the gap, one PR is re-run, never one whose run is still in progress', j(later.reruns.map((a) => [a.pr, a.run])), j([[702, '1602']]));
  t('AC3 the re-run is kept on the hold', j(later.hold['Deploy preview'].reruns.map((x) => [x.pr, x.ok])), j([[702, true]]));
  const after = outage(three, { was: later.hold, now: T0 + 30 * 60 * 1000 });
  t('AC3 the next waits twice as long after one that stayed red', after.reruns.length, 0);
  t('AC3 then it is due again', outage(three, { was: later.hold, now: T0 + 38 * 60 * 1000 }).reruns.length, 1);
  // While that re-run runs, the hold stays though only two PRs are red on it.
  const probing = [entry(701, [ok('tests'), deploy(701)]), entry(702, [ok('tests'), { name: 'Deploy preview', status: 'in_progress', conclusion: null, runId: '1602' }]), entry(703, [ok('tests'), deploy(703)])];
  const mid = outage(probing.filter((e) => e.s.pr !== 703), { was: later.hold, now: T0 + 14 * 60 * 1000 });
  t('a hold whose re-run is still running stays, with one PR left red', j(mid.held.held.get('Deploy preview')?.prs), j([701]));
  // So does one where another held PR's run of it is running, the merge driver's rerun and not the hold's.
  const driven = [entry(701, [ok('tests'), deploy(701)]), entry(703, [ok('tests'), { name: 'Deploy preview', status: 'in_progress', conclusion: null, runId: '1603' }])];
  const byDriver = outage(driven, { was: first.hold, now: T0 + 5 * 60 * 1000 });
  t('a hold with a held PR re-running it under the driver stays, its start kept', j([byDriver.held.held.get('Deploy preview')?.prs, byDriver.hold?.['Deploy preview']?.since ?? first.hold['Deploy preview'].since, lines(byDriver.as).some((l) => l.includes('its hold is lifted'))]), j([[701], '2026-11-22T10:00:00.000Z', false]));
  t('and the PR still red on it gets no fix try', applied(fixes(driven, byDriver)).map((a) => `${a.key} ${a.call.call}`).join(), 'O-701 held');
  // AC4: that re-run goes green: the hold clears, and the other PRs' checks are re-run.
  const green = [entry(701, [ok('tests'), deploy(701)]), entry(702, [ok('tests'), ok('Deploy preview')]), entry(703, [ok('tests'), deploy(703)])];
  const cleared = outage(green, { was: later.hold, now: T0 + 20 * 60 * 1000 });
  t('AC4 the hold clears', j([cleared.held.held.size, cleared.hold]), j([0, {}]));
  t('AC4 the other PRs\' checks are re-run', j(cleared.reruns.map((a) => [a.pr, a.run])), j([[701, '1601'], [703, '1603']]));
  t('AC4 the pass says so', lines(cleared.as).some((l) => l.startsWith('outage: "Deploy preview" passes on PR #702 again, so its platform is back and the hold is cleared: re-ran it on #701, #703')), true);
  t('AC4 a PR re-run as it cleared waits for that run, with no fix try', applied(fixes(green, cleared)).length, 0);
  // AC5: red on one PR only, it goes on as today.
  const one = outage([three[0]]);
  t('AC5 red on one PR there is no hold', j([one.held.held.size, one.reruns.length, lines(one.as, 'report').length]), j([0, 0, 0]));
  t('AC5 and it gets its fix try as today', applied(fixes([three[0]], one)).map((a) => a.call.call).join(), 'requeue');
  // AC6: red on several PRs with build-output lines that differ, each goes to its fix tries.
  const differ = [entry(701, [ok('tests'), deploy(701, { line: 'Type error: x is not a string' })]), entry(702, [ok('tests'), deploy(702, { line: 'Module not found: y' })]), entry(703, [ok('tests'), deploy(703, { line: 'Lint failed: 4 problems' })])];
  const dif = outage(differ);
  t('AC6 lines that differ make no hold', dif.held.held.size, 0);
  t('AC6 each PR goes to its fix tries', applied(fixes(differ, dif)).map((a) => a.call.call).join(), 'requeue,requeue,requeue');
  // A hold no longer red as one, with no re-run running, is lifted.
  const gone = outage([three[0]], { was: first.hold, now: T0 + 60 * 1000 });
  t('a hold red on one PR alone, with nothing re-running, is lifted', j([gone.held.held.size, gone.hold, lines(gone.as).some((l) => l.includes('its hold is lifted'))]), j([0, {}, true]));
  t('a dry run keeps no hold', outage(three, { dry: true }).hold, undefined);
  // The hold keeps its own line while a PR is red with it, so those PRs are re-run as it clears.
  const other = 'Error: Build queue timed out';
  const shifted = [entry(701, [ok('tests'), deploy(701)]), entry(702, [ok('tests'), ok('Deploy preview')]), ...[703, 704, 705].map((n) => entry(n, [ok('tests'), deploy(n, { line: other })]))];
  const kept = outage(shifted, { was: { 'Deploy preview': { ...first.hold['Deploy preview'], prs: [701, 702] } }, now: T0 + 20 * 60 * 1000 });
  t('a hold cleared while more PRs are red with another line re-runs its own and theirs', j(kept.reruns.map((a) => a.pr)), j([701, 703, 704, 705]));
  const both = outage(shifted.filter((e) => e.s.pr !== 702), { was: { 'Deploy preview': { ...first.hold['Deploy preview'], prs: [701, 702] } }, now: T0 + 5 * 60 * 1000 });
  t('one PR still red with the hold\'s line and more with a new one: all of them are held', j(both.held.held.get('Deploy preview')?.prs), j([701, 703, 704, 705]));
  // A re-run waiting on the preview build as the hold clears: the hold is kept, and that PR waits too.
  const clearing = outage(green, { was: later.hold, now: T0 + 20 * 60 * 1000 }, { 'outage-rerun': (a) => (a.pr === 703 ? { ok: false, wait: true, why: 'waits on the preview build for o/r#701' } : { ok: true }) });
  t('a re-run waiting on the preview build as it clears is kept as owed for the next pass', j([clearing.hold, clearing.held.rerun]), j([{ 'Deploy preview': { cleared: true, text: LINE, owed: [{ pr: 703, head: HEAD, run: '1603' }] } }, [701, 703]]));
  t('and says so', lines(clearing.as).some((l) => l.includes('re-ran it on #701; #703 waits on the preview build, and a later pass re-runs it')), true);
  t('neither gets a fix try this pass', applied(fixes(green, clearing)).length, 0);
  // DS-853 fix try 2: the owed re-run is made though the PR that passed has merged since, and the PR
  // waits for it rather than going to a fix try.
  const merged = [entry(701, [ok('tests'), { name: 'Deploy preview', status: 'in_progress', conclusion: null, runId: '1601' }]), entry(703, [ok('tests'), deploy(703)])];
  const paid = outage(merged, { was: clearing.hold, now: T0 + 25 * 60 * 1000 });
  t('an owed re-run is made once the PR that passed has merged', j([paid.reruns.map((a) => [a.pr, a.run]), paid.hold, paid.held.rerun]), j([[[703, '1603']], {}, [703]]));
  t('and says so', lines(paid.as).some((l) => l === 'outage: "Deploy preview"\'s platform is back, and the re-run its hold owed PR #703 is made now'), true);
  t('and that PR gets no fix try this pass', applied(fixes(merged, paid)).length, 0);
  const again = outage(merged, { was: clearing.hold, now: T0 + 25 * 60 * 1000 }, { 'outage-rerun': { ok: false, wait: true, why: 'waits on the preview build for o/r#9' } });
  // Unchanged, the kept hold is not rewritten: it stays owed as the file holds it.
  t('an owed re-run that waits again stays owed', j([again.hold, again.held.rerun, again.reruns.length]), j([undefined, [703], 1]));
  const gotGreen = outage([entry(703, [ok('tests'), ok('Deploy preview')])], { was: clearing.hold, now: T0 + 25 * 60 * 1000 });
  t('an owed re-run on a PR now green is dropped, with nothing re-run', j([gotGreen.reruns.length, gotGreen.hold, gotGreen.held.rerun]), j([0, {}, []]));
  const pushed = outage([entry(703, [ok('tests'), deploy(703)], { head: 'f'.repeat(40) })], { was: clearing.hold, now: T0 + 25 * 60 * 1000 });
  t('one on a PR pushed to since is dropped: its new head\'s runs are its own', j([pushed.reruns.length, pushed.hold]), j([0, {}]));
  // A PR whose status could not be read this pass keeps its debt; one the pass read as gone drops it.
  const unread = outage([merged[0]], { was: clearing.hold, now: T0 + 25 * 60 * 1000, unread: new Set([703]) });
  t('an owed re-run on a PR not read this pass is kept', j([unread.reruns.length, unread.hold]), j([0, undefined]));
  const closed = outage([merged[0]], { was: clearing.hold, now: T0 + 25 * 60 * 1000, unread: new Set() });
  t('one on a PR read as merged or closed is dropped', j([closed.reruns.length, closed.hold]), j([0, {}]));
  // A newer run of the check at the same head (a reopen's) is its own: the debt is dropped, not re-run.
  const replaced = outage([entry(703, [ok('tests'), deploy(703, { check: { runId: '2603' }, line: 'src/app.ts:12 Type error' })])], { was: clearing.hold, now: T0 + 25 * 60 * 1000 });
  t('an owed re-run whose run a newer one replaced is dropped, with nothing re-run', j([replaced.reruns.length, replaced.hold]), j([0, {}]));
  // A same-name check of another kind (a status that passed) is not the run owed: the debt stands.
  const sameName = outage([entry(703, [ok('tests'), { name: 'Deploy preview', status: 'completed', conclusion: 'success', runId: null, workflow: null }, deploy(703, { check: { workflow: 'Deploy' } })])], { was: clearing.hold, now: T0 + 25 * 60 * 1000 });
  t('an owed re-run is matched on its run, not a same-name status that passed', j(sameName.reruns.map((a) => [a.pr, a.run])), j([[703, '1603']]));
  // A held PR the pass could not read as the hold clears is owed its re-run of the run last seen red.
  const clearUnread = outage([green[0], green[1]], { was: later.hold, now: T0 + 20 * 60 * 1000, unread: new Set([703]) });
  t('a held PR not read as the hold clears is owed its last red run', j(clearUnread.hold?.['Deploy preview']?.owed), j([{ pr: 703, head: HEAD, run: '1603' }]));
  const readAgain = outage([entry(703, [ok('tests'), deploy(703)])], { was: clearUnread.hold, now: T0 + 25 * 60 * 1000 });
  t('and is re-run once it is read again, red on that run', j(readAgain.reruns.map((a) => [a.pr, a.run])), j([[703, '1603']]));
  // PRs owed a re-run are not counted toward a new outage: their red runs are the cleared one's.
  const bothWait = outage(green, { was: later.hold, now: T0 + 20 * 60 * 1000 }, { 'outage-rerun': { ok: false, wait: true, why: 'waits on the preview build for o/r#9' } });
  const twoOwed = outage([entry(701, [ok('tests'), deploy(701)]), entry(703, [ok('tests'), deploy(703)])], { was: bothWait.hold, now: T0 + 25 * 60 * 1000 });
  t('two PRs owed a re-run make no new outage, and both are re-run', j([twoOwed.held.held.size, twoOwed.reruns.map((a) => a.pr), twoOwed.hold, lines(twoOwed.as, 'report').length]), j([0, [701, 703], {}, 0]));
  // A PR whose run is still going as the hold clears (another job of it running) is owed its re-run too.
  const going = entry(703, [ok('tests'), deploy(703), { name: 'Build', status: 'in_progress', conclusion: null, runId: '1603' }]);
  const unfinished = outage([green[0], green[1], going], { was: later.hold, now: T0 + 20 * 60 * 1000 });
  t('a PR whose run is still going as it clears is owed its re-run, not re-run yet', j([unfinished.reruns.map((a) => a.pr), unfinished.hold, [...unfinished.held.rerun].sort()]), j([[701], { 'Deploy preview': { cleared: true, text: LINE, owed: [{ pr: 703, head: HEAD, run: '1603' }] } }, [701, 703]]));
  t('and the pass says a later pass re-runs it', lines(unfinished.as).some((l) => l.includes('re-ran it on #701; #703 has a run still going, and a later pass re-runs it')), true);
  const still = outage([going], { was: unfinished.hold, now: T0 + 22 * 60 * 1000 });
  t('while that run goes on, it stays owed, with no fix try', j([still.reruns.length, still.hold, still.held.rerun]), j([0, undefined, [703]]));
  const done = outage([entry(703, [ok('tests'), deploy(703)])], { was: unfinished.hold, now: T0 + 25 * 60 * 1000 });
  t('once that run completes red, the next pass re-runs it', j([done.reruns.map((a) => [a.pr, a.run]), done.hold]), j([[[703, '1603']], {}]));
  // DS-853 fix try 3: an owed run is found among the checks as stored (no `workflow`), though another
  // workflow's check of the same name is newer, passed or red.
  const otherWf = (conclusion) => outage([entry(703, [ok('tests'), deploy(703), { name: 'Deploy preview', status: 'completed', conclusion, runId: '2703' }])], { was: unfinished.hold, now: T0 + 25 * 60 * 1000 });
  t('an owed run is re-run though another workflow\'s same-name check passed since', j(otherWf('success').reruns.map((a) => [a.pr, a.run])), j([[703, '1603']]));
  t('and though another workflow\'s same-name check is red and newer', j(otherWf('failure').reruns.map((a) => [a.pr, a.run])), j([[703, '1603']]));
  t('the owed run passing on its own drops the debt, whatever the other workflow reads', j(outage([entry(703, [ok('tests'), { ...ok('Deploy preview'), runId: '1603' }, { ...red('Deploy preview', '2703'), errors: ['src/a.ts:1 x'] }])], { was: unfinished.hold, now: T0 + 25 * 60 * 1000 }).reruns.length), j(0));
  // A held PR whose run is going again (re-run) keeps its `seen` entry, so a clearing on a pass that
  // cannot read it still owes it that run.
  const rerunning = entry(703, [ok('tests'), { name: 'Deploy preview', status: 'in_progress', conclusion: null, runId: '1603' }]);
  const reGoing = outage([three[0], three[1], rerunning], { was: first.hold, now: T0 + 5 * 60 * 1000 });
  // Its seen entry kept, the hold is unchanged, so it is not rewritten.
  t('a held PR re-running its red run keeps its seen entry', j([reGoing.hold, first.hold['Deploy preview'].seen.find((x) => x.pr === 703)]), j([undefined, { pr: 703, head: HEAD, run: '1603' }]));
  const reHold = reGoing.hold ?? first.hold;
  const clearsUnread = outage([green[0], green[1]], { was: reHold, now: T0 + 20 * 60 * 1000, unread: new Set([703]) });
  t('so the hold clearing while it is unread owes it that run', j(clearsUnread.hold?.['Deploy preview']?.owed), j([{ pr: 703, head: HEAD, run: '1603' }]));
  t('and once read red on that run it is re-run', j(outage([entry(703, [ok('tests'), deploy(703)])], { was: clearsUnread.hold, now: T0 + 25 * 60 * 1000 }).reruns.map((a) => [a.pr, a.run])), j([[703, '1603']]));
  const clearsGoing = outage([green[0], green[1], rerunning], { was: reHold, now: T0 + 20 * 60 * 1000 });
  t('a hold clearing while that run is still going owes it too, with no fix try', j([clearsGoing.hold?.['Deploy preview']?.owed, clearsGoing.held.rerun.includes(703)]), j([[{ pr: 703, head: HEAD, run: '1603' }], true]));
  // A two-PR hold with one PR not read this pass is not lifted: it stays until that PR is read, so the
  // other PR is still re-run once the unread one reads green.
  const pair = outage([three[0], three[1]]);
  const halfRead = outage([three[0]], { was: pair.hold, now: T0 + 5 * 60 * 1000, unread: new Set([702]) });
  t('a hold with a held PR not read this pass is not lifted, and its other PR stays held', j([lines(halfRead.as).some((l) => l.includes('its hold is lifted')), halfRead.held.held.get('Deploy preview')?.prs, (halfRead.hold ?? pair.hold)['Deploy preview']?.seen?.map((x) => x.pr)]), j([false, [701], [701, 702]]));
  const pairBack = outage([three[0], entry(702, [ok('tests'), ok('Deploy preview')])], { was: halfRead.hold ?? pair.hold, now: T0 + 10 * 60 * 1000 });
  t('so once that PR reads green, the hold clears and the other PR is re-run', j(pairBack.reruns.map((a) => [a.pr, a.run])), j([[701, '1601']]));
  // A held PR the pass did not try to read (its ticket left the queue) is gone, not unread: the hold
  // lifts, and the PR left red on it goes to its fix tries.
  const dropped1 = outage([three[0]], { was: pair.hold, now: T0 + 5 * 60 * 1000, unread: new Set() });
  t('a hold whose other PR left the queue is lifted', j([lines(dropped1.as).some((l) => l.includes('its hold is lifted')), dropped1.hold, dropped1.held.held.size]), j([true, {}, 0]));
  t('and the PR left red on it gets its fix try', applied(fixes([three[0]], dropped1)).map((a) => a.call.call).join(), 'requeue');
  t('a seen entry at an old head is not kept', outage([three[0], three[1], entry(703, [ok('tests'), { name: 'Deploy preview', status: 'in_progress', conclusion: null, runId: '1603' }], { head: 'f'.repeat(40) })], { was: first.hold, now: T0 + 5 * 60 * 1000 }).hold?.['Deploy preview']?.seen?.some((x) => x.pr === 703), false);
  // A stuck record naming a held check drops it, whatever the PR's route this pass.
  const stuckT = tk({ key: 'O-701', branch: 'task/O-701', stuck: { why: 'x', pr: 701, head: HEAD, lead: 'still red after 2 tries', checks: [{ name: 'Lint' }, { name: 'Deploy preview' }] } });
  const dropped = drive(snap([[stuckT, three[0].s]], { gate: G, outage: first.held.held, outageRerun: [] }), { reads: () => reads({ ctx: { required: G.required } }) });
  t('a stuck record naming a check the outage now holds drops it', dropped.filter((a) => a.type === 'set').map((a) => a.fields.join()).join(), `stuck=${j({ ...stuckT.stuck, checks: [{ name: 'Lint' }], why: 'still red after 2 tries: Lint' })}`);
  // A re-run waiting on the preview build another PR holds is no re-run tried: the back-off does not grow.
  const leased = outage(three, { was: first.hold, now: T0 + 13 * 60 * 1000 }, { 'outage-rerun': { ok: false, wait: true, why: 'waits on the preview build for o/r#9' } });
  t('a re-run waiting on the preview build is not counted', j([leased.reruns.length, leased.hold]), j([1, undefined]));
  t('and the pass says it waits', lines(leased.as, 'report')[0]?.includes('It waits on the preview build before its re-run on PR #701'), true);

  // DS-904: the outage as the batch's one record (the queue's platform_outage), from fixture check runs.
  const recordOf = (o) => {
    const f = o.as.filter((a) => a.type === 'set-batch').flatMap((a) => a.fields).find((x) => x.startsWith('platform_outage='));
    return f === undefined ? undefined : JSON.parse(f.slice('platform_outage='.length));
  };
  const rec = recordOf(first);
  t('DS-904 AC1 the same check red on every open PR with a run of it records one outage for the batch', j(rec), j({ check: '"Deploy preview"', since: '2026-11-22T10:00:00.000Z', deadline: '2026-11-22T12:00:00.000Z' }));
  t('DS-904 AC1 written once, as one batch field, on no ticket', j([first.as.filter((a) => a.type === 'set-batch').length, first.as.filter((a) => a.type === 'set').length]), '[1,0]');
  const passing = [...three.slice(0, 2), entry(703, [ok('tests'), ok('Deploy preview')])];
  const notAll = outage(passing);
  t('DS-904 AC1 a check another open PR passes is no outage: nothing held or recorded', j([notAll.held.held.size, recordOf(notAll) ?? null]), '[0,null]');
  t('DS-904 AC1 and each PR red on it gets its own fix try', applied(fixes(passing, notAll)).map((a) => `${a.key} ${a.call.call}`).join(), 'O-701 requeue,O-702 requeue');
  t('DS-904 AC1 a pair is enough, where no other open PR has a run of it', j(recordOf(outage([...three.slice(0, 2), entry(703, [ok('tests')])]))?.check), j('"Deploy preview"'));
  const lasting = outage(three, { was: first.hold, recorded: rec, now: T0 + 30 * 60 * 1000 });
  t('DS-904 AC2 with the outage recorded, a later pass writes nothing more to the batch', recordOf(lasting), undefined);
  t('DS-904 AC2 and no fix try is spent on that check for any PR', applied(fixes(three, lasting)).map((a) => `${a.key} ${a.call.call} ${a.call.label}`).join(), 'O-701 held OUTAGE,O-702 held OUTAGE,O-703 held OUTAGE');
  const late = outage(three, { was: first.hold, recorded: rec, now: T0 + 125 * 60 * 1000, base: 'main' });
  const esc = recordOf(late);
  t('DS-904 AC3 past its deadline it is escalated once to the person, saying how long it has lasted',
    lines(late.as, 'report').filter((l) => l.startsWith('main: PLATFORM OUTAGE — ')).map((l) => /^main: PLATFORM OUTAGE — "Deploy preview" has been red on every open PR with a run of it for 125 minutes, since 2026-11-22T10:00:00.000Z, past its 120-minute deadline/.test(l)).join(), 'true');
  t('DS-904 AC3 and the escalation is recorded', esc?.escalated, '2026-11-22T12:05:00.000Z');
  t('DS-904 AC3 a later pass does not escalate it again', recordOf(outage(three, { was: first.hold, recorded: esc, now: T0 + 130 * 60 * 1000, base: 'main' })), undefined);
  const back = outage(green, { was: later.hold, recorded: esc, now: T0 + 135 * 60 * 1000 });
  t('DS-904 AC4 a PR\'s run of it going green clears the outage', j(back.as.filter((a) => a.type === 'set-batch').map((a) => a.fields)), j([['platform_outage=null']]));
  t('DS-904 AC4 and fix tries resume for that check', back.held.held.size, 0);
  const elsewhere = outage([...three.slice(0, 2), entry(704, [ok('tests'), ok('Deploy preview')])], { was: first.hold, recorded: rec, now: T0 + 20 * 60 * 1000 });
  t('DS-904 AC4 so does a run of it passing on an open PR it never held, re-running the others', j([recordOf(elsewhere), elsewhere.held.held.size, elsewhere.reruns.map((a) => a.pr)]), j([null, 0, [701, 702]]));
  const lone = outage([three[0]], { recorded: null });
  t('DS-904 AC5 a check red on one PR only records nothing, and is that PR\'s', j([recordOf(lone) ?? null, applied(fixes([three[0]], lone)).map((a) => a.call.call).join()]), '[null,"requeue"]');
  t('DS-904 a dry run records nothing', recordOf(outage(three, { dry: true })), undefined);
}

// issue-1669: a Stage 7 resume whose PR is in conflict goes to a conflict fix try in place of the session,
// or is parked naming the conflict; one the advance step parked goes the same way, or back to Stage 7
// once its conflict is resolved by hand.
{
  const STAGE7_PARK = 'CONFLICT at Stage 7 — PR #1655 conflicts with main';
  const seven = tk({ state: 'triaged', handoff: 'pending', handoff_stage: 7 });
  const parkedT = tk({ state: 'parked', handoff_stage: 7, park: { question: STAGE7_PARK } });
  const conflicting = pr([ok('tests')], { pr: 1655, mergeable: 'CONFLICTING', mergeState: 'DIRTY', isDraft: true });
  const mergeable = { ...conflicting, mergeable: 'MERGEABLE', mergeState: 'BLOCKED' };
  const rSnap = (resumes, fields = {}) => ({ resumes: resumes.map(([tt, s, o = {}]) => ({ t: tt, s, parked: false, notes: [], ...o })), base: 'main', dry: false,
    conflictRows: { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': yes }, ...fields });
  const ask = { 'pr-conflict-reviewed': yes, 'pr-conflict-unreviewed': { perm: 'ask', key: 'Resolve an unreviewed PR\'s conflict' } };
  const RREADS = { 'human-seen': false, 'conflict-files': ['src/a.ts'], 'base-at': null, requeue: { ok: true, out: 'T-1 requeued' }, apply: true };
  const rDrive = (s, answers = {}) => {
    const handlers = Object.fromEntries([...Object.keys(RREADS), 'set', 'report', 'park'].map((type) => [type, (a) => {
      const v = Object.hasOwn(answers, type) ? answers[type] : RREADS[type];
      return typeof v === 'function' ? v(a) : v;
    }]));
    const report = { failed: [] };
    const actions = runSteps({ name: 'stage 7 conflicts', snapshot: () => s, decide: decideResumeConflicts, handlers, report });
    if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
    return actions;
  };
  const tried = rDrive(rSnap([[seven, conflicting]]));
  const a = applied(tried)[0];
  t('issue-1669 AC1 a Stage 7 resume on a CONFLICTING PR goes to its conflict fix try, where its head stands read, then the row, its files after', j(types(tried)), j(['base-at', 'human-seen', 'conflict-files', 'apply']));
  t('issue-1669 AC1 the try is try 1 of 2 of a conflict fix at the head, with the files git named, not requeued as the ticket spawns as it is', j([a?.call?.call, a?.call?.fix?.kind, a?.call?.fix?.try, a?.call?.fix?.pr, a?.call?.fix?.head === HEAD, a?.call?.fix?.files, a?.parked]), j(['requeue', 'conflict', 1, 1655, true, ['src/a.ts'], false]));
  t('issue-1669 AC1 it is neither parked nor reported apart from the try', j(types(tried).filter((x) => x === 'park' || x === 'report')), '[]');
  const parkedTry = rDrive(rSnap([[parkedT, conflicting, { parked: true }]]));
  t('issue-1669 AC1 a ticket the advance step parked is requeued for the try', j(applied(parkedTry).map((x) => x.parked)), '[true]');
  // issue-1743: GitHub calls it MERGEABLE, merge-tree against the base finds the conflict (pass.mjs reads
  // the resume's status through confirmMergeable, as the advance step's conflict read does): the parked
  // ticket goes to its conflict try, not back to a Stage 7 that would park it again.
  const treeDirty = confirmMergeable({ ...mergeable, base_head: 'c'.repeat(40) }, null, () => ['src/a.ts']);
  const treeTry = rDrive(rSnap([[parkedT, treeDirty, { parked: true }]]));
  t('issue-1743 a parked Stage 7 ticket whose PR only merge-tree finds in conflict goes to its conflict try', j(applied(treeTry).map((x) => [x.call?.fix?.kind, x.parked])), j([['conflict', true]]));
  // A §3 row that is not yes: parked, not resumed and not sent; its files are never read.
  const rowPark = rDrive(rSnap([[seven, conflicting]], { conflictRows: ask }));
  const pk = rowPark.find((x) => x.type === 'park');
  t('issue-1669 under a conflict row that is not yes it is parked, no try sent and no files read', j([types(rowPark), pk?.question]), j([['base-at', 'human-seen', 'park', 'report'], 'CONFLICT — PR #1655 conflicts with main, and config §3 Resolve an unreviewed PR\'s conflict is "ask", so no fix worker resolves it and it is not resumed at Stage 7: resolve it on the PR\'s branch and push']));
  t('and its park carries the conflict act code', pk?.act, 'conflict');
  t('issue-1669 and the report says it is parked', lines(rowPark, 'report')[0], `T-1: ${pk?.question}`);
  t('issue-1669 a PR a person has seen reads the reviewed row', applied(rDrive(rSnap([[seven, conflicting]], { conflictRows: ask }), { 'human-seen': true })).length, 1);
  const parkedRow = rDrive(rSnap([[parkedT, conflicting, { parked: true }]], { conflictRows: ask }));
  t('issue-1669 one already parked stays parked: said as waiting, not parked again', j([types(parkedRow), parkedRow.find((x) => x.type === 'report')?.list]), j([['base-at', 'human-seen', 'report'], 'waiting']));
  const dryRow = rDrive(rSnap([[seven, conflicting]], { conflictRows: ask, dry: true }));
  t('DS-1861 AC2 a parked ticket\'s conflict is the step of whoever has it', j(parkedRow.filter((x) => x.type === 'report').map((x) => [x.cause, x.whose])), j([['step', true]]));
  t('issue-1669 a dry run parks nothing and says it would', j([types(dryRow).includes('park'), /^T-1 \(dry run\): would park instead of resuming at Stage 7: CONFLICT — /.test(lines(dryRow, 'report')[0])]), '[false,true]');
  // A requeue note naming the conflict is the instruction to resolve it, whatever the row says.
  const noted = rDrive(rSnap([[seven, mergeable, { notes: ['Merge main in and resolve the conflict with #1656.'] }]], { conflictRows: ask }));
  t('issue-1669 AC1 a requeue note naming a conflict sends the try without reading the row', j(types(noted)), j(['base-at', 'conflict-files', 'apply']));
  // Its conflict tries spent at this head: parked, naming the conflict.
  const spentT = { ...seven, fix_tries: [{ kind: 'conflict', head: HEAD, try: 1 }] };
  const spent = rDrive(rSnap([[spentT, conflicting]]));
  t('issue-1669 with its conflict tries spent at this head it is parked naming the conflict', j([types(spent), /^CONFLICT — PR #1655 conflicts with main, and it is still in conflict with main after .*: not resumed at Stage 7/.test(spent.find((x) => x.type === 'park')?.question)]), j([['base-at', 'park', 'report'], true]));
  t('issue-1669 one already parked so is only said as waiting', j(types(rDrive(rSnap([[{ ...parkedT, fix_tries: spentT.fix_tries }, conflicting, { parked: true }]])))), j(['base-at', 'report']));
  // A try the pass did not write (its class waits) on a ticket about to resume: parked, not resumed.
  const unwritten = rDrive(rSnap([[seven, conflicting]]), { apply: false });
  t('issue-1669 a try the pass did not write parks a ticket about to resume rather than leave it to Stage 7', j([types(unwritten), /^CONFLICT — PR #1655 conflicts with main, and no conflict fix try was sent for it this pass/.test(unwritten.find((x) => x.type === 'park')?.question)]), j([['base-at', 'human-seen', 'conflict-files', 'apply', 'park', 'report'], true]));
  t('issue-1669 one already parked is left parked', j(types(rDrive(rSnap([[parkedT, conflicting, { parked: true }]]), { apply: false }))), j(['base-at', 'human-seen', 'conflict-files', 'apply']));
  // Not in conflict: a resume goes ahead untouched; a ticket the advance step parked is requeued to finish Stage 7.
  t('issue-1669 a resume whose PR is not in conflict goes ahead, nothing read or written', j(types(rDrive(rSnap([[seven, mergeable]])))), '[]');
  const back = rDrive(rSnap([[parkedT, mergeable, { parked: true }]]));
  t('issue-1669 a parked one resolved by hand is requeued to finish Stage 7', j([types(back), lines(back, 'report')[0], back.find((x) => x.type === 'report')?.list]), j([['requeue', 'report'], 'T-1: PR #1655 no longer conflicts with main: requeued to finish Stage 7', 'recovered']));
  const refused = rDrive(rSnap([[parkedT, mergeable, { parked: true }]]), { requeue: { ok: false, out: 'queue.mjs: busy\nT-1 is held behind T-0' } });
  t('issue-1669 a refused requeue is said as waiting, with the refusal\'s last line', j([lines(refused, 'report')[0], refused.find((x) => x.type === 'report')?.list]), j(['T-1: PR #1655 no longer conflicts with main: its requeue was refused (T-1 is held behind T-0)', 'waiting']));
  t('issue-1669 a dry run requeues nothing', j(types(rDrive(rSnap([[parkedT, mergeable, { parked: true }]], { dry: true })))), '[]');
  // DS-1354 AC1: where the head stands is read and judges the earlier tries, as fixCall's ctx.baseAt does.
  const sha = (c) => c.repeat(40);
  const workedT = { ...seven, fix_tries: [{ try: 1, head: sha('b'), kind: 'conflict', base_sha: sha('1'), merge_base: sha('0') }, { try: 2, head: sha('c'), kind: 'conflict', base_sha: sha('2'), merge_base: sha('1') }] };
  const readAt = rDrive(rSnap([[workedT, conflicting]]), { 'base-at': { base_sha: sha('3'), merge_base: sha('2') } });
  const ra = applied(readAt)[0]?.call;
  t('DS-1354 AC1 a Stage 7 resume whose conflict tries worked is a requeue at try 1, its try carrying where its head stands', j([ra?.call, ra?.fix?.try, ra?.fix?.base_sha === sha('3'), ra?.fix?.merge_base === sha('2'), readAt.find((x) => x.type === 'base-at')?.head === HEAD]), j(['requeue', 1, true, true, true]));
  t('DS-1354 AC1 unread, its last try is not judged as worked and still counts', applied(rDrive(rSnap([[workedT, conflicting]])))[0]?.call?.fix?.try, 2);
}

// DS-1354 AC2: a conflict try saved without its base reads has them filled, by its own head and the time it was made.
{
  const sha = (c) => c.repeat(40);
  const AT = '2026-12-03T12:26:21.901Z';
  const unread = { try: 2, head: sha('6'), kind: 'conflict', what: 'conflicts with main', at: AT, finished: '2026-12-03T18:23:51.479Z' };
  const read = { try: 1, head: sha('5'), kind: 'conflict', base_sha: sha('1'), merge_base: sha('0'), at: '2026-12-03T10:00:00.000Z' };
  const T = tk({ key: 'DS-1228', fix_tries: [read, unread] });
  const fDrive = (s, answers = {}) => {
    const R = { 'merge-base': sha('4'), 'base-tip': sha('7') };
    const handlers = Object.fromEntries([...Object.keys(R), 'fill', 'set', 'report'].map((type) => [type, (a) => {
      const v = Object.hasOwn(answers, type) ? answers[type] : R[type];
      return typeof v === 'function' ? v(a) : v;
    }]));
    const report = { failed: [] };
    const actions = runSteps({ name: 'conflict try reads', snapshot: () => s, decide: decideConflictReads, handlers, report });
    if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
    return actions;
  };
  const filled = fDrive({ tickets: [T], dry: false });
  const fill = filled.find((x) => x.type === 'fill');
  t('DS-1354 AC2 the try with no reads is read by its own head and the time it was made, the one with reads left alone', j(filled.filter((x) => x.type === 'merge-base' || x.type === 'base-tip').map((x) => x.head ?? x.at)), j([sha('6'), AT]));
  t('DS-1354 AC2 its reads are filled, the rest of it kept', j(fill?.tries), j([read, { ...unread, base_sha: sha('7'), merge_base: sha('4') }]));
  t('DS-1354 AC2 and the report says so', lines(filled, 'report')[0], 'DS-1228: conflict try 2, saved without its base reads: filled');
  const failed = fDrive({ tickets: [T], dry: false }, { 'merge-base': null });
  t('DS-1354 AC2 a read that fails writes nothing, so the next pass tries again', j(types(failed)), j(['merge-base']));
  t('DS-1354 AC2 so does a base tip that does not read', j(types(fDrive({ tickets: [T], dry: false }, { 'base-tip': '' }))), j(['merge-base', 'base-tip']));
  t('DS-1354 AC2 a dry run writes nothing and says it would', j([types(fDrive({ tickets: [T], dry: true })).includes('fill'), /would fill them \(dry run\)$/.test(lines(fDrive({ tickets: [T], dry: true }), 'report')[0])]), '[false,true]');
  t('DS-1354 AC2 a ticket whose tries all have reads reads nothing', j(types(fDrive({ tickets: [tk({ fix_tries: [read] }), tk()], dry: false }))), '[]');
}

// Each pass keeps the files a done ticket's PR conflicts on now, once it has had a conflict try.
{
  const tries = [{ try: 1, head: 'b'.repeat(40), kind: 'conflict' }];
  const inConflict = (o = {}, ps = {}) => tk({ state: 'done', result: { pr: 697 }, fix_tries: tries, pr_status: pr([], { mergeable: 'CONFLICTING', mergeState: 'DIRTY', branch: 'feat/x', ...ps }), ...o });
  const WHY = 'git could not fetch its branch and main';
  const nDrive = (ticket, files, dry = false) => {
    const report = { failed: [] };
    const actions = runSteps({ name: 'conflicting files', snapshot: () => ({ tickets: [ticket], dry }), decide: decideConflictNow, handlers: { 'conflict-files': () => files, 'conflict-unread': () => WHY, set: () => null }, report });
    return j([...report.failed, ...actions.map((x) => (x.type === 'set' ? x.fields[0] : `${x.type} ${x.branch}`))]);
  };
  const at = (head, files) => ({ pr: 697, head, files });
  const kept = (c) => `conflict_now=${j(c)}`;
  const A = ['src/a.ts'], B = ['src/b.ts'], OLD = 'b'.repeat(40);
  t('DS-2087 the files are read by the PR\'s branch and kept with its head', nDrive(inConflict(), A), j(['conflict-files feat/x', kept(at(HEAD, A))]));
  t('DS-2087 read again each pass: a file no longer in conflict is dropped', nDrive(inConflict({ conflict_now: at(HEAD, A) }), B), j(['conflict-files feat/x', kept(at(HEAD, B))]));
  t('DS-2087 the same files at the same head write nothing', nDrive(inConflict({ conflict_now: at(HEAD, A) }), A), j(['conflict-files feat/x']));
  t('DS-2087 a failed read keeps the files read at this head', nDrive(inConflict({ conflict_now: at(HEAD, A) }), null), j(['conflict-files feat/x']));
  const READ = ['conflict-files feat/x', 'conflict-unread feat/x'], unlisted = (unread, head = HEAD) => ({ ...at(head, []), unread });
  t('DS-2087 a failed read drops an older head\'s files, which it may have repaired, and records why it named none', nDrive(inConflict({ conflict_now: at(OLD, A) }), null), j([...READ, kept(unlisted(WHY))]));
  t('a failed read with no list saved records why, and a read naming no file does too', j([nDrive(inConflict(), null), nDrive(inConflict(), [])]), j([j([...READ, kept(unlisted(WHY))]), j([...READ, kept(unlisted(WHY))])]));
  t('the same reason at the same head writes nothing, and another one takes its place', j([nDrive(inConflict({ conflict_now: unlisted(WHY) }), null), nDrive(inConflict({ conflict_now: unlisted('older') }), null)]), j([j(READ), j([...READ, kept(unlisted(WHY))])]));
  t('a later read that names the files takes the reason\'s place, with no try sent', nDrive(inConflict({ conflict_now: unlisted(WHY) }), A), j(['conflict-files feat/x', kept(at(HEAD, A))]));
  t('DS-2087 a PR no longer in conflict drops them, nothing read', nDrive(inConflict({ conflict_now: at(HEAD, A) }, { mergeable: 'MERGEABLE', mergeState: 'CLEAN' }), A), j([kept(null)]));
  // A ticket not done on its PR, which the pass keeps as stuck_pr: a Stage 7 conflict park, or one a person holds.
  const notDone = (o = {}) => { const { pr_status, result: _, ...x } = inConflict(); return { ...x, state: 'parked', park: { question: 'held' }, stuck_pr: { ...pr_status, left: 'held' }, ...o }; };
  t('a parked ticket whose own PR is in conflict, its tries made, gets its files, or why none are named', j([nDrive(notDone(), A), nDrive(notDone(), null)]), j([j(['conflict-files feat/x', kept(at(HEAD, A))]), j([...READ, kept(unlisted(WHY))])]));
  t('one with a worker or a fix try under way is left alone', j([nDrive(notDone({ state: 'running' }), A), nDrive(notDone({ state: 'triaged', fix: { try: 1, kind: 'conflict' } }), A)]), j(['[]', '[]']));
  const leftAlone = { 'no conflict try': inConflict({ fix_tries: [{ try: 1, head: OLD, kind: 'rereview' }] }), 'no conflict': inConflict({}, { mergeable: 'MERGEABLE', mergeState: 'CLEAN' }), 'not done': inConflict({ state: 'triaged' }) };
  t('DS-2087 any other ticket, and a dry run, read and write nothing', j([...Object.values(leftAlone).map((x) => nDrive(x, A)), nDrive(inConflict(), A, true)]), j(['[]', '[]', '[]', '[]']));
}

// A ready PR whose head merges from main alone moved since its last clean verdict gets a
// review try whatever its fix tries, free of them; one with a commit of its own since follows them as before.
{
  const OLD = 'b'.repeat(40);
  // The ticket at "extra try 2 of 2": both fix tries made, then the extra one.
  const spentT = tk({ fix_tries: [{ try: 1, head: 'c'.repeat(40), kind: 'checks', what: 'red: Lint' }, { try: 2, head: OLD, kind: 'checks', what: 'red: Lint' }, { try: 2, head: OLD, kind: 'checks', what: 'red: Lint', extra: true }],
    fix: { try: 2, of: 2, extra: true, kind: 'checks', head: OLD, finished: '2026-11-29T10:00:00Z' } });
  const stale = { head: HEAD, clean: false, carried: null, why: `its review verdict is for ${OLD.slice(0, 9)}, not the head ${HEAD.slice(0, 9)}`, settle: false, person: false, location: null, cleanAt: OLD };
  // Desk's own old review thread, which the stale verdict no longer settles, so it reads left open.
  const fb = { decision: 'COMMENTED', head: HEAD, verdict: null, review: null, resolve: [], left: [{ id: 'T1', text: 'src/a.ts:3 "drops the row"' }], payload: {} };
  let askedFrom = null;
  const moved = (only) => () => reads({ reads: { atHead: () => stale, verdict: () => stale, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: (from) => { askedFrom = from; return only; } }) } });
  const green = pr([ok('tests')]);
  const as = drive(snap([[spentT, green]]), { feedback: fb, reads: moved(true) });
  const c = applied(as)[0]?.call;
  t('issue-1885 AC1 at try 2 of 2, a head moved by a merge from main only gets a review try', j([applied(as).length, c?.call, c?.fix?.kind, c?.fix?.try, c?.fix?.of, c?.fix?.ready]), j([1, 'requeue', 'rereview', 1, 2, true]));
  t('issue-1885 AC1 the merge-only read is from the last clean verdict\'s head', askedFrom, OLD);
  t('issue-1885 AC3 the try says it is free and why', c?.fix?.what, `review its head (free of the fix tries: head moved by a merge from main only): ${stale.why}`);
  t('issue-1885 AC3 the report line names the rereview', tryLabel(c?.fix ?? {}), 'review try 1 of 2');
  const fresh = drive(snap([[tk({ fix_tries: [{ try: 1, head: OLD, kind: 'checks', what: 'red: Lint' }] }), green]]), { feedback: fb, reads: moved(true) });
  t('issue-1885 AC1 with tries left too it is a review try, not a fix try spent on the threads', j([applied(fresh)[0]?.call.fix?.kind, /\(free of the fix tries: head moved by a merge from main only\)/.test(applied(fresh)[0]?.call.fix?.what)]), j(['rereview', true]));
  const own = drive(snap([[spentT, green]]), { feedback: fb, reads: moved(false) });
  t('issue-1885 AC2 at try 2 of 2, a head with a commit of its own follows the tries: the person\'s', j([applied(own)[0]?.call.call, /^review feedback still open after 2 fix tries/.test(applied(own)[0]?.call.why)]), j(['stuck', true]));
  t('DS-1133 AC4 a stuck feedback route on a head nothing owes a review is marked the feedback\'s and not owed', j([applied(own)[0]?.call.feedback, applied(own)[0]?.call.review_owed]), j([true, undefined]));
  // On a head a fix try pushed CI-first (atHead `owed`), the feedback route's stuck call holds the merge for
  // that head's review only while no clean verdict is at it.
  const owedReads = (at) => () => reads({ reads: { atHead: () => at, verdict: () => at, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => false }) } });
  // Desk's own old threads are settled only by a verdict at the owed head, so its review try goes first.
  const owedFirst = applied(drive(snap([[spentT, green]]), { feedback: fb, reads: owedReads({ ...stale, owed: true }) }))[0]?.call;
  t('DS-1133 AC4 an owed head with no clean verdict gets its review try before the feedback route', j([owedFirst?.call, owedFirst?.fix?.kind, owedFirst?.fix?.owed]), j(['requeue', 'rereview', true]));
  // The threads the last try answered go with that review try, so they still wait on their reviewer after it.
  const answered = [{ id: 'T1', at: '2026-11-29T10:00:00Z' }];
  const owedAnswered = applied(drive(snap([[{ ...spentT, fix: { ...spentT.fix, answered } }, green]]), { feedback: fb, reads: owedReads({ ...stale, owed: true }) }))[0]?.call;
  t('DS-1133 AC4 the review try keeps the threads the last try answered', j([owedAnswered?.fix?.kind, owedAnswered?.fix?.answered]), j(['rereview', answered]));
  // With its review tries at the head spent, the feedback route's stuck call keeps the review owed.
  const reviewedT = { ...spentT, fix_tries: [...spentT.fix_tries, { try: 1, head: HEAD, kind: 'rereview', what: 'w' }, { try: 2, head: HEAD, kind: 'rereview', what: 'w' }] };
  const owedOpen = applied(drive(snap([[reviewedT, green]]), { feedback: fb, reads: owedReads({ ...stale, owed: true }) }))[0]?.call;
  t('DS-1133 AC4 a stuck feedback route on an owed head with no clean verdict keeps the review owed', j([owedOpen?.call, owedOpen?.feedback, owedOpen?.review_owed]), j(['stuck', true, true]));
  const owedClean = applied(drive(snap([[spentT, green]]), { feedback: fb, reads: owedReads({ head: HEAD, clean: true, owed: true }) }))[0]?.call;
  t('DS-1133 AC4 one with a clean verdict at that head owes no review: the feedback\'s own line', j([owedClean?.call, owedClean?.feedback, owedClean?.review_owed]), j(['stuck', true, undefined]));
  // Nor one whose outside reviewer's state check passed at the head: the merge driver takes that review as the
  // head's (driverReviewTry), so no desk review is owed or sent, and the stuck call stays the feedback's.
  const EXTS = { gate: { required: ['tests', '🔐 Review gate'], advisory: [] }, stateChecks: [{ name: '🔐 Review gate', kind: 'external', login: 'agent-pullbot' }] };
  const extReads = () => reads({ ctx: { stateChecks: EXTS.stateChecks }, reads: { atHead: () => ({ ...stale, owed: true }), verdict: () => ({ ...stale, owed: true }), moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => false }) } });
  const owedExt = applied(drive(snap([[spentT, pr([ok('tests'), ok('🔐 Review gate')])]], EXTS), { feedback: fb, reads: extReads }))[0]?.call;
  t('DS-1133 AC4 one whose outside reviewer\'s state check passed at that head owes no review: the feedback\'s own line', j([owedExt?.call, owedExt?.feedback, owedExt?.review_owed]), j(['stuck', true, undefined]));
  const ownLeft = drive(snap([[tk({ fix_tries: [{ try: 1, head: OLD, kind: 'checks', what: 'red: Lint' }] }), green]]), { feedback: fb, reads: moved(false) });
  t('issue-1885 AC2 with a try left, it is that fix try, as now', j([applied(ownLeft)[0]?.call.fix?.kind, applied(ownLeft)[0]?.call.fix?.try]), j(['feedback', 2]));
  const noThreads = drive(snap([[spentT, green]]), { feedback: { ...fb, left: [] }, reads: moved(true) });
  t('issue-1885 AC1 with no thread open, the held PR\'s review try says it is free too', /\(free of the fix tries: head moved by a merge from main only\)/.test(applied(noThreads)[0]?.call.fix?.what), true);
  const noThreadsOwn = drive(snap([[spentT, green]]), { feedback: { ...fb, left: [] }, reads: moved(false) });
  t('issue-1885 AC2 and does not with a commit of its own', j([applied(noThreadsOwn)[0]?.call.fix?.kind, /free/.test(applied(noThreadsOwn)[0]?.call.fix?.what)]), j(['rereview', false]));
  const unclean = drive(snap([[spentT, green]]), { feedback: fb, reads: () => (reads({ reads: { atHead: () => ({ ...stale, cleanAt: undefined }), verdict: () => ({ ...stale, cleanAt: undefined }), moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => true }) } })) });
  t('issue-1885 a head with no clean verdict before it is not merge-only: the tries hold', applied(unclean)[0]?.call.call, 'stuck');
  // With no §4 Local review command or no merge grant nothing waits on the verdict for a merge (atHead
  // reads null), but a red desk-review verdict check still holds the PR: the merge-only read stands there too.
  const VS = { gate: { required: ['tests', 'desk-review'], advisory: [] }, stateChecks: [{ name: 'desk-review', kind: 'verdict' }] };
  const ungranted = (only) => () => reads({ ctx: { stateChecks: VS.stateChecks }, reads: { atHead: () => null, verdict: () => stale, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => only }) } });
  const redVerdict = pr([ok('tests'), red('desk-review', '9')]);
  const noGrant = drive(snap([[spentT, redVerdict]], VS), { feedback: fb, reads: ungranted(true) });
  const ng = applied(noGrant)[0]?.call;
  t('issue-1885 AC1 with no merge grant, a red verdict check at try 2 of 2 and threads open, a merge-only head still gets its free review try', j([ng?.call, ng?.fix?.kind, /\(free of the fix tries: head moved by a merge from main only\)/.test(ng?.fix?.what)]), j(['requeue', 'rereview', true]));
  t('issue-1885 AC2 and a head with a commit of its own there follows the tries as now', applied(drive(snap([[spentT, redVerdict]], VS), { feedback: fb, reads: ungranted(false) }))[0]?.call.call, 'stuck');
  // A PR the reviewer check holds because the gate counts another account (heldTry) says its try is free too.
  const mismatch = { ...VS, reviewer: { key: 'reviewer', kind: 'mismatch', why: 'the gate counts another account' } };
  const heldOnly = drive(snap([[spentT, redVerdict]], mismatch), { feedback: { ...fb, left: [] }, reads: moved(true) });
  t('issue-1885 AC3 a held PR\'s merge-only review try names why it is free', /\(free of the fix tries: head moved by a merge from main only\)/.test(applied(heldOnly)[0]?.call.fix?.what), true);
  const heldOwn = drive(snap([[spentT, redVerdict]], mismatch), { feedback: { ...fb, left: [] }, reads: moved(false) });
  t('issue-1885 AC2 and not with a commit of its own', j([applied(heldOwn)[0]?.call.fix?.kind, /free/.test(applied(heldOwn)[0]?.call.fix?.what)]), j(['rereview', false]));
  // Where nothing waits on a verdict (no red verdict check, no driver's hold: atHead null), a merge-only head
  // gets no review try, so its open threads keep their feedback route as before rather than get no try.
  const unwaited = () => reads({ reads: { atHead: () => null, verdict: () => stale, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => true }) } });
  const noWait = applied(drive(snap([[spentT, green]]), { feedback: fb, reads: unwaited }))[0]?.call;
  t('issue-1885 a merge-only head nothing waits a verdict on keeps its threads\' feedback route: at 2 of 2, the person\'s as now', j([noWait?.call, /^review feedback still open after 2 fix tries/.test(noWait?.why)]), j(['stuck', true]));
  const noWaitLeft = applied(drive(snap([[tk({ fix_tries: [{ try: 1, head: OLD, kind: 'checks', what: 'red: Lint' }] }), green]]), { feedback: fb, reads: unwaited }))[0]?.call;
  t('issue-1885 and with a try left, that feedback try, as now', j([noWaitLeft?.fix?.kind, noWaitLeft?.fix?.try]), j(['feedback', 2]));
  // A red gate check (not a §4 verdict state check) whose line says the verdict is stale goes to gateTry's
  // review try first; on a merge-only head that try says it is free too.
  const GATE = '🔐 Review gate';
  const GS = { gate: { required: ['tests'], advisory: [] }, stateChecks: [{ name: GATE, kind: 'approval' }] };
  const staleGate = pr([ok('tests'), { ...red(GATE, '7'), error: 'No PullBot review at f93b2f8a0 yet', errors: ['No PullBot review at f93b2f8a0 yet'] }]);
  const gateReads = (only) => () => reads({ ctx: { stateChecks: GS.stateChecks }, reads: { atHead: () => stale, verdict: () => stale, moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => true, mergedOnly: () => only }) } });
  const gOnly = applied(drive(snap([[spentT, staleGate]], GS), { feedback: { ...fb, left: [] }, reads: gateReads(true) }))[0]?.call;
  t('issue-1885 AC3 gateTry\'s stale-verdict review try on a merge-only head names why it is free', j([gOnly?.fix?.kind, /\(free of the fix tries: head moved by a merge from main only\)/.test(gOnly?.fix?.what), /No PullBot review/.test(gOnly?.fix?.what)]), j(['rereview', true, true]));
  const gOwn = applied(drive(snap([[spentT, staleGate]], GS), { feedback: { ...fb, left: [] }, reads: gateReads(false) }))[0]?.call;
  t('issue-1885 AC2 and not with a commit of its own', j([gOwn?.fix?.kind, /free/.test(gOwn?.fix?.what)]), j(['rereview', false]));
}

// issue-1919 AC1: while the disk or /tmp is full or out of inodes, no fix try is started or spent.
{
  const disk = (gb, floor = 20) => ({ ok: gb >= floor, gb, floor, path: '/home/u/code/wt', ...(gb < floor ? { why: `${gb} GB free` } : {}) });
  t('issue-1919 AC1 the disk under its floor, as the health check reads it, is full', hostFull({ disk: disk(3) }), 'the disk is full: 3 GB free on /home/u/code/wt, under the 20 GB floor');
  t('issue-1919 AC1 the disk at or over its floor is not', hostFull({ disk: disk(20) }), null);
  t('issue-1919 AC1 a disk whose free space could not be read is not called full', hostFull({ disk: { ok: false, why: 'could not read the free space on /' } }), null);
  const inodes = { signal: 'TMPFS-INODES', at: 1, line: 'TMPFS-INODES: /tmp (tmpfs) has used 93% of its inodes (975,000 of 1,048,576)' };
  t('issue-1919 AC1 /tmp out of inodes, as the memory watch holds it, is full, in the watch\'s words', hostFull({ harm: [inodes] }), inodes.line);
  t('issue-1919 AC1 /tmp over its size line is full', hostFull({ harm: [{ signal: 'TMPFS-HIGH', line: 'TMPFS-HIGH: /tmp (tmpfs) holds 2.4G' }] }), 'TMPFS-HIGH: /tmp (tmpfs) holds 2.4G');
  t('issue-1919 AC1 a memory hold that is not /tmp\'s is not', hostFull({ harm: [{ signal: 'VMMEM-HIGH', line: 'VMMEM-HIGH: x' }, { signal: 'OOM-KILL', line: 'OOM-KILL: y' }] }), null);
  t('issue-1919 AC1 both at once are named together', hostFull({ disk: disk(3), harm: [inodes] }), `the disk is full: 3 GB free on /home/u/code/wt, under the 20 GB floor; ${inodes.line}`);
  t('issue-1919 AC1 nothing read is nothing full', hostFull(), null);
  t('issue-1919 AC1 the PRs held say so in one line', frozenLine(['#697 (T-1)', '#704 (T-2)'], 'the disk is full: 3 GB free on /, under the 20 GB floor'),
    'fix tries: none started or spent this pass, since the disk is full: 3 GB free on /, under the 20 GB floor: #697 (T-1), #704 (T-2) wait with their tries unspent, and fix tries resume on the first pass with space back');
  t('issue-1919 AC1 one PR held', frozenLine(['#697 (T-1)'], 'x').includes('#697 (T-1) waits with its try unspent'), true);
  // The spells it held, kept from pass to pass: opened as it fills, closed as space is back.
  const opened = hostSpells([], 'the disk is full', '2026-11-30T10:00:00Z');
  t('issue-1919 AC1 a full disk opens a spell', j(opened), j([{ from: '2026-11-30T10:00:00Z', to: null, why: 'the disk is full' }]));
  t('issue-1919 AC1 still full, the spell is kept as it was', hostSpells(opened, 'the disk is full', '2026-11-30T10:10:00Z') === opened, true);
  const closed = hostSpells(opened, null, '2026-11-30T10:20:00Z');
  t('issue-1919 AC1 space back closes it, and fix tries resume', j(closed), j([{ from: '2026-11-30T10:00:00Z', to: '2026-11-30T10:20:00Z', why: 'the disk is full' }]));
  t('issue-1919 AC1 with space, nothing changes', hostSpells(closed, null, '2026-11-30T10:30:00Z') === closed, true);
  t('issue-1919 AC1 only the newest spells are kept', hostSpells(Array.from({ length: 10 }, (_, i) => ({ from: String(i), to: String(i) })), 'full', 'now').map((x) => x.from).join(), '1,2,3,4,5,6,7,8,9,now');
  t('issue-1919 AC2 a red base\'s spell opens when the base went red, and is kept once it is green', j(hostSpells(hostSpells([], 'base red', '2026-11-30T10:10:00Z', '2026-11-30T09:00:00Z'), null, '2026-11-30T10:20:00Z')), j([{ from: '2026-11-30T09:00:00Z', to: '2026-11-30T10:20:00Z', why: 'base red' }]));
  // A try decided before this pass reads the disk (a Stage 7 resume's) reads the spell the last pass kept.
  t('issue-1919 AC1 a spell kept open reads as still full', heldSpell(opened), 'the disk is full');
  t('issue-1919 AC1 a closed or missing one does not', j([heldSpell(closed), heldSpell(undefined), heldSpell([])]), j([null, null, null]));
}

// issue-1919 AC2: a fix try that failed while the base was red, an outside reviewer was down or the disk
// was full is given back, with a line naming the try and the condition.
{
  const at = (hm) => `2026-11-30T${hm}:00.000Z`;
  const NOW = Date.parse(at('12:00'));
  const tries2 = (kind = 'checks') => [{ try: 1, head: 'b'.repeat(40), kind, what: 'red: Lint', at: at('10:00'), finished: at('10:40') }, { try: 2, head: 'c'.repeat(40), kind, what: 'red: Lint', at: at('11:00') }];
  const spent = (o = {}) => tk({ fix_tries: tries2(o.kind), fix: { kind: o.kind ?? 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') }, ...o.t });
  const refunds = (prs, spells, o = {}) => {
    const report = { failed: [] };
    const as = runSteps({ name: 'refunds', snapshot: () => ({ prs: prs.map(([tt, s]) => ({ t: tt, s })), spells, gate: GATE, now: NOW, at: at('12:00'), dry: false, ...o }),
      decide: decideRefunds, handlers: { out: () => {}, refund: () => {} }, report });
    if (report.failed.length) { fails++; console.log(`FAIL a handler was missing: ${j(report.failed)}`); }
    return as;
  };
  const given = (as) => as.filter((a) => a.type === 'refund').flatMap((a) => a.tries.filter((x) => x.refunded).map((x) => `${x.try} ${x.refunded_why}`));
  const BASE = { cond: 'base red', from: at('10:30'), to: null, checks: ['Lint'] };
  const both = refunds([[spent(), redPr()]], [BASE]);
  t('issue-1919 AC2 two red-checks tries spent while the base was red are both given back', j(given(both)), j(['1 base red', '2 base red']));
  t('issue-1919 AC2 with a line naming each try and the condition', lines(both)[0], 'fix tries: gave back fix try 1 of 2 on PR #697 (T-1), red: Lint: it failed while its base was red (since 2026-11-30 10:30 UTC), so it no longer counts toward the PR\'s tries');
  t('issue-1919 AC2 the tries are kept, marked when and why', j(both.find((a) => a.type === 'refund').tries[0]), j({ ...tries2()[0], refunded: at('12:00'), refunded_why: 'base red' }));
  // Given back, they count toward no cap: the PR gets try 1 again, not a stuck record.
  const back = both.find((a) => a.type === 'refund').tries;
  const next = applied(drive(snap([[tk({ fix_tries: back }), redPr()]])))[0]?.call;
  t('issue-1919 AC2 a PR whose tries were given back gets a try again, not stuck', j([next?.call, next?.fix?.try]), j(['requeue', 1]));
  t('issue-1919 AC2 where without the refund it was stuck', applied(drive(snap([[tk({ fix_tries: tries2() }), redPr()]])))[0]?.call?.call, 'stuck');
  // Each condition gives back the tries it could fail.
  const OUT = { cond: 'reviewer outage', from: at('09:00'), to: at('11:15'), login: 'agent-pullbot' };
  // A feedback try on that reviewer's review, as applyFix records it (fixTryQuote keeps its login).
  const onReview = (login = 'agent-pullbot') => (o = {}) => tk({ fix_tries: tries2('feedback').map((x) => ({ ...x, external: { login } })), fix: { kind: 'feedback', try: 2, of: 2, at: at('11:00'), finished: at('11:30') }, ...o.t });
  const reviewOut = refunds([[onReview()(), redPr()]], [OUT]);
  t('issue-1919 AC2 feedback tries on the outside reviewer\'s review, failed while it was down, are given back', j(given(reviewOut)), j(['1 reviewer outage', '2 reviewer outage']));
  t('issue-1919 AC2 its line names that reviewer and the outage', lines(reviewOut)[1].includes('it failed while agent-pullbot was down (2026-11-30 09:00 to 2026-11-30 11:15 UTC)'), true);
  // Fix try 1 P0: an outage gives back only that reviewer's tries, and only those that moved the head,
  // since no try is made at a new head until that reviewer reviews it; desk's own review tries are not its.
  t('issue-1919 fix 1 a reviewer down gives back no desk review try', given(refunds([[spent({ kind: 'review' }), redPr()]], [OUT])).length, 0);
  t('issue-1919 fix 1 nor a feedback try on another reviewer\'s review', given(refunds([[onReview('other-bot')(), redPr()]], [OUT])).length, 0);
  t('issue-1919 fix 1 nor a feedback try with no reviewer recorded (a thread desk replies on)', given(refunds([[spent({ kind: 'feedback' }), redPr()]], [OUT])).length, 0);
  const still = tk({ fix_tries: tries2('feedback').map((x) => ({ ...x, head: HEAD, external: { login: 'agent-pullbot' } })), fix: { kind: 'feedback', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } });
  t('issue-1919 fix 1 nor one whose worker left the head where it was', given(refunds([[still, redPr()]], [OUT])).length, 0);
  // Fix try 1 P0: a red base gives back only a try sent for checks it was red on.
  t('issue-1919 fix 1 a red base gives back no try sent for a check of the PR\'s own', given(refunds([[spent(), redPr()]], [{ ...BASE, checks: ['Backend tests'] }])).length, 0);
  t('issue-1919 fix 1 nor one sent for that check and another the base was not red on', given(refunds([[tk({ fix_tries: tries2().map((x) => ({ ...x, checks: ['Lint', 'Backend tests'] })), fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } }), redPr()]], [BASE])).length, 0);
  t('issue-1919 fix 1 nor any where the spell names no check', given(refunds([[spent(), redPr()]], [{ cond: 'base red', from: at('10:30'), to: null }])).length, 0);
  t('issue-1919 fix 1 the checks a try recorded are read before its what', j(given(refunds([[tk({ fix_tries: tries2().map((x) => ({ ...x, what: 'red: Other', checks: ['Lint'] })), fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } }), redPr()]], [BASE]))), j(['1 base red', '2 base red']));
  t('issue-1919 fix 1 a red-checks try records the checks it was sent for, a feedback try its reviewer', j([fixTryQuote({ kind: 'checks', checks: [{ name: 'Lint', url: 'u' }] }), fixTryQuote({ kind: 'feedback', external: { login: 'agent-pullbot', check: 'Pullbot' } }), fixTryQuote({ kind: 'feedback' })]), j([{ checks: ['Lint'] }, { external: { login: 'agent-pullbot' } }, {}]));
  // A red base's spells are kept one per check, so a check gone green closes its own.
  const redSpell = baseSpells([], ['Lint'], at('10:00'), at('09:00'));
  t('issue-1919 fix 1 a red base opens a spell for each check red on it, when the base went red', j(redSpell), j([{ from: at('09:00'), to: null, why: 'base red', checks: ['Lint'] }]));
  t('issue-1919 fix 1 the same checks again change nothing', baseSpells(redSpell, ['Lint'], at('10:10'), at('09:00')) === redSpell, true);
  const rotated = baseSpells(redSpell, ['Backend tests'], at('10:10'), at('09:00'));
  t('issue-1919 fix 1 a check gone green closes its spell, and one gone red later opens its own then', j(rotated), j([{ from: at('09:00'), to: at('10:10'), why: 'base red', checks: ['Lint'] }, { from: at('10:10'), to: null, why: 'base red', checks: ['Backend tests'] }]));
  t('issue-1919 fix 1 a green base closes every spell', j(baseSpells(rotated, null, at('10:20')).map((s) => s.to)), j([at('10:10'), at('10:20')]));
  // Round 4: a try on a check gone green on the base before it ran is not given back, though another check stays red.
  const lateTry = tk({ fix_tries: [{ try: 1, head: 'b'.repeat(40), kind: 'checks', what: 'red: Lint', checks: ['Lint'], at: at('10:30'), finished: at('10:40') }, { try: 2, head: 'c'.repeat(40), kind: 'checks', what: 'red: Lint', checks: ['Lint'], at: at('11:00') }], fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } });
  const asSpells = (xs) => xs.map((s) => ({ cond: 'base red', from: s.from, to: s.to, checks: s.checks }));
  t('issue-1919 round 4 a try on a check gone green on the base before it ran is not given back', given(refunds([[lateTry, redPr()]], asSpells(rotated))).length, 0);
  t('issue-1919 round 4 control: while that check was red it is', j(given(refunds([[lateTry, redPr()]], asSpells(baseSpells(redSpell, ['Lint', 'Backend tests'], at('10:10'), at('09:00'))))).length), '2');
  // Round 4: a check red on the base too but failing tests of the PR's own is not held, so its tries are not given back.
  const ownTry = (o) => tk({ fix_tries: tries2().map((x) => ({ ...x, ...o })), fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } });
  t('issue-1919 round 4 a try on a base-red check failing the PR\'s own tests there is not given back', given(refunds([[ownTry({ checks: ['Lint'], own: ['Lint'] }), redPr()]], [BASE])).length, 0);
  t('issue-1919 round 4 nor one recorded before `own` was, read from its what', given(refunds([[ownTry({ what: 'red: Lint; red on main too, but failing its own tests there: Lint (a.test)' }), redPr()]], [BASE])).length, 0);
  t('issue-1919 round 4 a red-checks try records which checks failed its own tests', j(fixTryQuote({ kind: 'checks', checks: [{ name: 'Lint', url: 'u', own_tests: ['a.test'] }, { name: 'E2E', url: 'v' }] })), j({ checks: ['Lint', 'E2E'], own: ['Lint'] }));
  // Gap: a full disk gives back the tries under caps of their own too, and those caps leave them out.
  const ownTries = (kind, o = {}) => tk({ fix_tries: [{ try: 1, of: 1, head: 'b'.repeat(40), kind, what: 'x', at: at('10:00'), finished: at('10:40'), ...o }, { try: 2, head: 'c'.repeat(40), kind: 'checks', what: 'red: Lint', at: at('11:00') }], fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } });
  const DISK_ALL = { cond: 'disk full', from: at('10:10'), to: at('10:20') };
  t('issue-1919 gap a full disk gives back a capture, protected-files, review, renames or extra try',
    j(['capture', 'protected', 'rereview', 'renames'].map((k) => given(refunds([[ownTries(k), redPr()]], [DISK_ALL])).join()).concat(given(refunds([[ownTries('checks', { extra: true }), redPr()]], [DISK_ALL])).join())),
    j(['1 disk full', '1 disk full', '1 disk full', '1 disk full', '1 disk full']));
  t('issue-1919 gap but a red base or a reviewer down gives none of them back',
    j([given(refunds([[ownTries('checks', { extra: true }), redPr()]], [{ ...BASE, from: at('10:10') }])), given(refunds([[ownTries('rereview'), redPr()]], [{ ...OUT }]))]), j([['2 base red'], []]));
  t('issue-1919 gap a capture try given back leaves the capture try to make', captureTry(tk({ fix_tries: [{ kind: 'capture', try: 1, of: 1, refunded: at('12:00') }] }), { pr: 697, head: HEAD, files: ['a.png'] })?.call, 'requeue');
  t('issue-1919 gap control: one not given back is spent', captureTry(tk({ fix_tries: [{ kind: 'capture', try: 1, of: 1 }] }), { pr: 697, head: HEAD, files: ['a.png'] })?.call, 'stuck');
  t('issue-1919 gap a review try given back at the head leaves its review tries', j(['refunded', 'kept'].map((w) => reviewTry(tk({ fix_tries: [1, 2].map((n) => ({ kind: 'rereview', try: n, head: HEAD, ...(w === 'refunded' ? { refunded: at('12:00') } : {}) })) }), { pr: 697, head: HEAD, why: 'w' })?.call)), j(['requeue', 'stuck']));
  // Round 4: changes requested with no thread left goes to the reviewer only after a feedback try that counts.
  const fb = (refunded) => tk({ fix_tries: [{ try: 1, head: 'b'.repeat(40), kind: 'feedback', what: 'review feedback: changes requested', ...(refunded ? { refunded: at('12:00'), refunded_why: 'disk full' } : {}) }] });
  t('issue-1919 round 4 a feedback try given back leaves changes requested a feedback try', j([true, false].map((r) => feedbackFix(fb(r), { pr: 697, head: HEAD, decision: 'CHANGES_REQUESTED', threads: [] })?.call)), j(['requeue', 'stuck']));
  t('issue-1919 gap a renames try given back sends its renames again', renamesFix(tk({ fix_tries: [{ kind: 'renames', extra: true, renames: [{ from: 'a', to: 'b' }], refunded: at('12:00') }] }), { pr: 697, head: HEAD, base: 'main', renames: [{ from: 'a', to: 'b', old: 'a', new: 'b' }] })?.call, 'requeue');
  t('issue-1919 AC2 a reviewer down gives back no red-checks try', given(refunds([[spent(), redPr()]], [OUT])).length, 0);
  t('issue-1919 AC2 a red base gives back no conflict try', given(refunds([[spent({ kind: 'conflict' }), redPr()]], [BASE])).length, 0);
  const DISK = { cond: 'disk full', from: at('10:30'), to: at('11:10') };
  const disk = refunds([[spent({ kind: 'conflict' }), redPr()]], [DISK]);
  t('issue-1919 AC2 a full disk gives back any try that overlapped it', j(given(disk)), j(['1 disk full', '2 disk full']));
  t('issue-1919 AC2 its line names the disk', lines(disk)[0].includes('it failed while the disk or /tmp was full (2026-11-30 10:30 to 2026-11-30 11:10 UTC)'), true);
  t('issue-1919 AC2 the ticket\'s own base red hold counts', j(given(refunds([[spent({ t: { base_red: { checks: ['Lint'], since: at('11:10'), head: HEAD, held: true } } }), redPr()]], []))), j(['2 base red']));
  t('issue-1919 AC2 but not a base red record that holds nothing, the PR red on its own checks', given(refunds([[spent({ t: { base_red: { checks: ['Lint'], since: at('11:10'), head: HEAD, held: false } } }), redPr()]], [])).length, 0);
  // A try's run ends when its worker finished, not when the next try was written.
  const GAP = { cond: 'disk full', from: at('10:45'), to: at('10:55') };
  t('issue-1919 AC2 a spell between a try\'s finish and the next try gives nothing back', given(refunds([[spent(), redPr()]], [GAP])).length, 0);
  const unstamped = tk({ fix_tries: tries2().map(({ finished: _f, ...x }) => x), fix: { kind: 'checks', try: 2, of: 2, at: at('11:00'), finished: at('11:30') } });
  t('issue-1919 AC2 a try with no finish recorded is not given back', j(given(refunds([[unstamped, redPr()]], [BASE]))), j(['2 base red']));
  // A review try's PR may be green: a later try shows the try failed, and changes requested the last one.
  const greenReview = (o = {}) => pr([ok('tests')], o);
  t('issue-1919 AC2 a feedback try followed by another is given back on a green PR', j(given(refunds([[onReview()(), greenReview()]], [OUT]))), j(['1 reviewer outage']));
  t('issue-1919 AC2 the last one too where changes are requested', j(given(refunds([[onReview()(), greenReview({ reviewDecision: 'CHANGES_REQUESTED' })]], [OUT]))), j(['1 reviewer outage', '2 reviewer outage']));
  // withFinish stamps the last try's finish from the ticket's fix before the next try is written.
  const two = tries2().map(({ finished: _f, ...x }) => x);
  t('issue-1919 AC2 the next try stamps the last one\'s finish', withFinish(two, { at: at('11:00'), finished: at('11:30') }).at(-1).finished, at('11:30'));
  t('issue-1919 AC2 not from a fix still running, or another try\'s', j([withFinish(two, { at: at('11:00') }) === two, withFinish(two, { at: at('10:00'), finished: at('10:40') }) === two, withFinish(two, { at: at('11:00'), finished: at('11:30'), no_worker: true }) === two]), j([true, true, true]));
  // What is not given back.
  t('issue-1919 AC2 a spell over before the try began gives nothing back', given(refunds([[spent(), redPr()]], [{ cond: 'disk full', from: at('08:00'), to: at('09:00') }])).length, 0);
  t('issue-1919 AC2 nor one that began after it ended', given(refunds([[spent(), redPr()]], [{ cond: 'disk full', from: at('11:45'), to: null }])).length, 0);
  t('issue-1919 AC2 a try still running is not failed, so it is not given back', j(given(refunds([[spent({ t: { fix: { kind: 'checks', try: 2, at: at('11:00') } } }), redPr()]], [BASE]))), j(['1 base red']));
  t('issue-1919 AC2 a stuck ticket stays the person\'s: nothing is given back', refunds([[spent({ t: { stuck: { why: 'still red after 2 fix tries' } } }), redPr()]], [BASE]).length, 0);
  t('issue-1919 AC2 a PR now green needs no try: its last try is not given back', j(given(refunds([[spent(), pr([ok('tests')])]], [BASE]))), j(['1 base red']));
  // No cap: tries already given back leave every later try failed so to be given back too (AC2 as worded).
  const later = [{ try: 1, head: 'd'.repeat(40), kind: 'checks', what: 'red: Lint', at: at('11:40'), finished: at('11:45') }, { try: 2, head: 'e'.repeat(40), kind: 'checks', what: 'red: Lint', at: at('11:50') }];
  const laterFix = { kind: 'checks', try: 2, of: 2, at: at('11:50'), finished: at('11:55') };
  const already = tk({ fix_tries: [...tries2().map((x) => ({ ...x, refunded: at('11:59'), refunded_why: 'base red' })), ...later], fix: laterFix });
  const again = refunds([[already, redPr()]], [BASE]);
  t('issue-1919 AC2 tries already given back do not stop later ones failed so being given back', j(again.filter((a) => a.type === 'refund').flatMap((a) => a.tries.map((x, i) => (x.refunded === at('12:00') ? i : null)).filter((i) => i !== null))), j([2, 3]));
  t('issue-1919 AC2 and the ones given back before are kept as they were', j(again.find((a) => a.type === 'refund')?.tries.slice(0, 2).map((x) => x.refunded)), j([at('11:59'), at('11:59')]));
  t('issue-1919 AC2 control: the same tries with none given back before are both given back', j(given(refunds([[tk({ fix_tries: later, fix: laterFix }), redPr()]], [BASE]))), j(['1 base red', '2 base red']));
  // A disk-full spell opens at the pass that first sees it, the same pass that stamps the try's finish.
  t('issue-1919 AC2 a spell opened at the pass that stamped the try\'s finish gives it back', j(given(refunds([[spent(), redPr()]], [{ cond: 'disk full', from: at('11:30'), to: null }]))), j(['2 disk full']));
  const dry = refunds([[spent(), redPr()]], [BASE], { dry: true });
  t('issue-1919 AC2 a dry run writes nothing and says it would', j([types(dry).includes('refund'), lines(dry)[0].startsWith('fix tries: (dry run) would give back fix try 1 of 2')]), j([false, true]));
  t('issue-1919 AC2 the step starts no process and writes nothing itself', j(withNoIo(() => types(refunds([[spent(), redPr()]], [BASE]))).calls), '[]');
}

// DS-1133: a ready PR whose review fix tries are spent, red with checks still running or a rerun due,
// and an unclean review at its head: the diagnosis try waits for CI to settle on the checks path, and the
// review route does not send it first.
{
  const item = [{ sev: 'P1', text: 'src/a.ts:12 the loop never ends' }];
  const tried = [{ try: 1, head: 'b'.repeat(40), kind: 'review', findings: item }, { try: 2, head: 'c'.repeat(40), kind: 'review', findings: item }];
  const fb = { head: HEAD, left: [], decision: null, review: { id: 'R1', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- src/a.ts:12 the loop never ends' }, payload: {} };
  const running = pr([ok('tests'), red('Backend tests', '901'), { name: 'e2e', status: 'in_progress', conclusion: null }]);
  const settles = (as) => j([applied(as).length, lines(as).some((l) => l.includes('waits for them to settle'))]);
  // The budget's tries spent: six review tries with no progress.
  const six = [1, 2, 3, 4, 5, 6].map((n) => ({ try: n, head: String(n).repeat(40), kind: 'review', findings: item }));
  for (const [label, o] of [['the fixed cap', {}], ['the progress budget', { levers: { set: ['progress-budget'] }, fix_tries: six }]]) {
    t(`DS-1133 ${label}: checks still running, no diagnosis try from the review route`, settles(drive(snap([[tk({ fix_tries: tried, ...o }), running]]), { feedback: fb })), j([0, true]));
    t(`DS-1133 ${label}: a rerun due, no diagnosis try from the review route`, settles(drive(snap([[tk({ fix_tries: tried, ...o }), redPr()]]), { feedback: fb, reads: () => reads({ ctx: { reruns: () => 1 } }) })), j([0, true]));
    const settled = applied(drive(snap([[tk({ fix_tries: tried, ...o }), redPr()]]), { feedback: fb }))[0]?.call;
    t(`DS-1133 ${label}: once CI settles, the diagnosis try goes`, `${settled?.call} ${settled?.fix?.kind}`, 'requeue diagnosis');
  }
}

// A fix try whose commit changes the line an open review thread is on answers that thread, and
// the PR then waits on that reviewer's re-review at the head rather than reading STUCK on it.
{
  const OLD = 'b'.repeat(40), FIX = 'f'.repeat(40);
  const SHOW = 'diff --git a/src/PlanLine.tsx b/src/PlanLine.tsx\n--- a/src/PlanLine.tsx\n+++ b/src/PlanLine.tsx\n@@ -42 +42,2 @@ export function PlanLine\n-  {plan.freeUntil && <Free/>}\n+  {inTrial(plan) && plan.freeUntil && <Free/>}\n+  {/* gated */}\ndiff --git a/src/PlanLine.spec.tsx b/src/PlanLine.spec.tsx\nnew file mode 100644\n--- /dev/null\n+++ b/src/PlanLine.spec.tsx\n@@ -0,0 +1,3 @@\n+a\n+b\n+c\n';
  const hunks = diffHunks(SHOW);
  t('DS-1210 diffHunks reads each file\'s hunks, old and new side', j(hunks), j({ 'src/PlanLine.tsx': [{ old: [42, 42], now: [42, 43] }], 'src/PlanLine.spec.tsx': [{ old: [0, 0], now: [1, 3] }] }));
  const commits = [{ commit: FIX, subject: 'fix(plan): SV-4644 gate "Free until" on inTrial(plan)', files: hunks }];
  const thread = (o = {}) => ({ id: 'PRRT_9', path: 'src/PlanLine.tsx', line: 42, first: '**P0** "Free until" shows outside a trial', by: 'agent-pullbot', text: 'src/PlanLine.tsx:42 "**P0** \\"Free until\\" shows outside a trial"', last: { login: 'agent-pullbot', at: '2026-12-01T09:00:00Z', first: '**P0** "Free until" shows outside a trial' }, ...o });
  t('DS-1210 a thread on a line the commit changed is addressed, by that commit', j(addressedThreads([thread()], commits).map((x) => [x.id, x.commit === FIX])), j([['PRRT_9', true]]));
  t('DS-1210 one on another line of the file is not', addressedThreads([thread({ line: 80 })], commits).length, 0);
  t('DS-1210 a thread a review opened on the fix commit, or at the head, is not answered by it', [addressedThreads([thread({ on: FIX })], commits, HEAD).length, addressedThreads([thread({ on: HEAD })], commits, HEAD).length, addressedThreads([thread({ on: OLD })], commits, HEAD).length].join(), '0,0,1');
  t('DS-1210 nor one on a file the commit left alone, nor a PR-level thread', addressedThreads([thread({ path: 'src/other.ts' }), thread({ path: '', line: null })], commits).length, 0);
  // Fix try 2 of 2 (a review fix) finished and pushed FIX past its head OLD: no tries left.
  const tries = [{ try: 1, of: 2, head: 'c'.repeat(40), kind: 'review', finished: true }, { try: 2, of: 2, head: OLD, kind: 'review', finished: true, what: 'review not clean' }];
  const spentTk = (o = {}) => tk({ state: 'done', fix_tries: tries, fix: { ...tries[1], ...o }, stuck: { pr: 697, why: 'review feedback still open after 2 fix tries' } });
  t('DS-1210 a finished review try that moved the head is read for threads its commit addressed', answerable(spentTk(), HEAD), true);
  t('DS-1210 not a feedback try (the pass settles its threads already), nor one at its own head, nor one read already', [answerable(spentTk({ kind: 'feedback' }), HEAD), answerable(spentTk(), OLD), answerable(spentTk({ answer_done: true }), HEAD)].join(), 'false,false,false');
  const fb = (left) => ({ decision: 'NONE', head: HEAD, verdict: null, review: null, resolve: [], left, payload: null });
  const replied = (a) => a.threads.map((x) => ({ id: x.id, commit: x.commit, at: '2026-12-01T10:00:00Z' }));
  // AC3: the fixture — the try's commit plus a thread on the same file and line.
  const as = drive(snap([[spentTk(), pr([ok('tests')])]], { prReply: 'ask' }), { feedback: fb([thread()]), 'fix-commits': commits, 'answer-addressed': replied });
  const ans = as.find((a) => a.type === 'answer-addressed');
  t('DS-1210 AC1/AC3 the thread on the commit\'s line is replied on', j(ans?.threads.map((x) => x.id)), j(['PRRT_9']));
  t('DS-1210 AC1 the reply names the commit and what changed', ans?.threads[0].body, `${ANSWER_LEAD} 2 of 2: commit ${FIX.slice(0, 12)} ("fix(plan): SV-4644 gate "Free until" on inTrial(plan)") changes src/PlanLine.tsx:42, the line this thread is on. Left open for agent-pullbot to re-review at the PR's head and resolve.`);
  t('DS-1210 AC1 under §3 pr-reply other than yes it is replied on, not resolved', ans?.resolve, false);
  t('DS-1210 AC1 the commits read are those since the try\'s head', j(as.filter((a) => a.type === 'fix-commits').map((a) => [a.from === OLD, a.to === HEAD])), j([[true, true]]));
  t('DS-1210 AC3 no STUCK reason: nothing goes to the person, and the old stuck record is cleared', j([applied(as).length, as.some((a) => a.type === 'set' && a.fields?.includes('stuck=null'))]), j([0, true]));
  t('DS-1210 AC2 it waits on that reviewer\'s re-review at the head', lines(as).some((l) => /PR #697 \(T-1\) is out of draft: its open thread .* was answered by fix try 2's commit, so it waits on agent-pullbot's re-review at a{12}$/.test(l)), true);
  const yesAs = drive(snap([[spentTk(), pr([ok('tests')])]], { prReply: 'yes' }), { feedback: fb([thread()]), 'fix-commits': commits, 'answer-addressed': replied });
  const ansYes = yesAs.find((a) => a.type === 'answer-addressed');
  t('DS-1210 AC1 under §3 pr-reply yes the pass resolves it too', [ansYes?.resolve, ansYes?.threads[0].body.endsWith('Resolved; reopen this thread if it still stands.')].join(), 'true,true');
  // A later pass: the thread is still open with the reply newest, so it still waits, and the commits are not read again.
  const later = spentTk({ answered: [{ id: 'PRRT_9', commit: FIX, at: '2026-12-01T10:00:00Z' }], answer_done: true });
  const mine = { login: 'me', at: '2026-12-01T10:00:01Z', first: `${ANSWER_LEAD} 2 of 2: commit ${FIX.slice(0, 12)}` };
  const again = drive(snap([[later, pr([ok('tests')])]]), { feedback: fb([thread({ last: mine })]) });
  t('DS-1210 AC2 on a later pass it still waits, with no try, no stuck reason and no second reply', j([applied(again).length, again.filter((a) => ['fix-commits', 'answer-addressed'].includes(a.type)).length, lines(again).some((l) => /waits on agent-pullbot's re-review/.test(l))]), j([0, 0, true]));
  // The reviewer answers the reply: the thread is theirs again, and with no tries left it is the person's.
  const back = drive(snap([[later, pr([ok('tests')])]]), { feedback: fb([thread({ last: { login: 'agent-pullbot', at: '2026-12-01T11:00:00Z', first: 'Still shows for a lapsed plan' } })]) });
  t('DS-1210 a reviewer\'s reply after the answer puts the thread back on its usual route', applied(back)[0]?.call.call, 'stuck');
  t('DS-1210 answeredOpen keeps a thread with nothing newer than the reply', answeredOpen(later, [thread()]).length, 1);
  // Control: a commit that changed another line answers nothing, and the PR reads stuck as before.
  const fresh = drive(snap([[spentTk(), pr([ok('tests')])]]), { feedback: fb([thread({ on: HEAD })]), 'fix-commits': commits, 'answer-addressed': replied });
  t('DS-1210 a thread raised on the fix at its head gets no reply and goes its usual way', j([fresh.find((a) => a.type === 'answer-addressed')?.threads.length, applied(fresh)[0]?.call.call]), j([0, 'stuck']));
  const other = drive(snap([[spentTk(), pr([ok('tests')])]]), { feedback: fb([thread({ line: 80 })]), 'fix-commits': commits, 'answer-addressed': replied });
  t('DS-1210 a thread the commit did not touch gets no reply and stays the person\'s', j([other.find((a) => a.type === 'answer-addressed')?.threads.length, applied(other)[0]?.call.call]), j([0, 'stuck']));
}

// An adopted PR's review finding: adopted with its ticket (--filed), a P2 at its head goes to a
// review fix try on its own branch as any batch PR's does; adopted with none, it stays with the person,
// the finding named (adoptedCall, as pass.mjs applyFix applies it).
{
  const green = pr([ok('tests')]);
  const fb = { head: HEAD, left: [], decision: null, review: { id: 'R1', verdict: { p0: '0', p1: '0', p2: '1' }, body: '### P2 (1)\n- src/a.ts:4 the docblock narrates the incident' }, payload: {} };
  const filed = tk({ key: 'SV-4823', branch: 'fix/sv-4823', adopted: true, adopted_ticket: true, lane: '?', state: 'done', result: { pr: '697' } });
  const c = applied(drive(snap([[filed, green]]), { feedback: fb }))[0]?.call;
  t('issue-1945 AC1 an adopted PR with a ticket and a P2 finding gets a review fix try', j([c?.call, c?.fix?.kind, c?.fix?.try, c?.fix?.pr]), j(['requeue', 'review', 1, 697]));
  t('issue-1945 AC1 the finding is what the try is for', c?.fix?.findings?.[0]?.text, '- src/a.ts:4 the docblock narrates the incident');
  t('issue-1945 AC1 with a ticket the try is kept as it is', adoptedCall(697, c, false), c);
  const none = adoptedCall(697, c, true);
  t('issue-1945 AC2 with no ticket it is stuck, not tried', none?.call, 'stuck');
  t('issue-1945 AC2 it says plainly it needs the person, naming the finding', none?.why, 'PR #697 was adopted with no ticket, so no worker takes its fix try and it needs you: review not clean: 1 P2 — P2: src/a.ts:4 the docblock narrates the incident. Fix it on the PR itself, and the merge driver merges it once it is green');
  t('issue-1945 any other call of a ticketless adopted PR is kept', adoptedCall(697, { call: 'held', why: 'x' }, true).call, 'held');
}

// issue-1923: a finding the last review fix try disputed, which the review still lists, goes to a judge
// before the next try: an uphold rides on that try, and an escalation (or a dismissal, which no judge
// may give) goes to the person with both sides. Each ruling is recorded on the ticket.
{
  const OLD = 'b'.repeat(40);
  const green = pr([ok('tests')]);
  const fb = { head: HEAD, left: [], decision: null, review: { id: 'R1', verdict: { p0: '0', p1: '1' }, body: '### P1 (1)\n- src/a.ts:12 the loop never ends' }, payload: {} };
  const dispute = { try: 1, pr: 697, head: OLD, finding: 'P1: src/a.ts:12 the loop never ends', reasoning: 'the loop breaks at src/a.ts:15 once the cursor is empty' };
  const disputed = tk({ fix_tries: [{ try: 1, head: OLD, kind: 'review', what: 'review not clean: 1 P1' }], disputes: [dispute] });
  const ruling = (outcome, answered, reasoning) => ({ dispute, sev: 'P1', finding: 'src/a.ts:12 the loop never ends', pr: 697, head: HEAD, raised_by: 'claude', judge: 'codex', outcome, answered, reasoning, at: '2026-11-30T12:00:00.000Z' });
  const run = (r) => drive(snap([[disputed, green]]), { feedback: fb, judge: r });
  const up = run(ruling('uphold', 'uphold', 'src/a.ts:15 breaks only when the cursor is null, never when it is empty'));
  const asked = up.find((a) => a.type === 'judge');
  t('issue-1923 AC1 a disputed finding the review still lists goes to the judge, with the finding and the dispute', j([asked?.pr, asked?.head === HEAD, asked?.finding, asked?.dispute?.reasoning]), j([697, true, { sev: 'P1', text: 'src/a.ts:12 the loop never ends' }, dispute.reasoning]));
  const upCall = applied(up)[0]?.call;
  t('issue-1923 AC2 an uphold sends the next try, which carries the judge\'s reasoning', j([upCall?.call, upCall?.fix?.upheld]), j(['requeue', [{ finding: 'P1: src/a.ts:12 the loop never ends', reasoning: 'src/a.ts:15 breaks only when the cursor is null, never when it is empty', judge: 'codex' }]]));
  const rec = (as) => { const s = as.find((a) => a.type === 'set' && a.fields[0].startsWith('rulings=')); return s ? JSON.parse(s.fields[0].slice('rulings='.length)) : null; };
  t('issue-1923 AC3 the ruling is recorded on the ticket with the finding, the dispute, the outcome and the reasoning', j(rec(up)?.map((r) => [r.finding, r.dispute.reasoning, r.outcome, r.reasoning])), j([['src/a.ts:12 the loop never ends', dispute.reasoning, 'uphold', 'src/a.ts:15 breaks only when the cursor is null, never when it is empty']]));
  const esc = applied(run(ruling('escalate', 'escalate', 'the break at src/a.ts:15 may well end it')))[0]?.call;
  t('issue-1923 AC2 an escalation goes to the person, with both sides', j([esc?.call, /^DISPUTED — /.test(esc?.why ?? ''), (esc?.why ?? '').includes(dispute.reasoning), (esc?.why ?? '').includes('the break at src/a.ts:15 may well end it')]), j(['stuck', true, true, true]));
  const dismissed = applied(run(ruling('escalate', 'dismiss', 'the finding is wrong')))[0]?.call;
  t('issue-1923 AC2 an attempted dismissal is treated as an escalation', j([dismissed?.call, /answered "dismiss", which it may not, so it is escalated/.test(dismissed?.why ?? '')]), j(['stuck', true]));
  const ruled = tk({ ...disputed, rulings: [ruling('uphold', 'uphold', 'x')] });
  const again = drive(snap([[ruled, green]]), { feedback: fb, judge: () => { throw new Error('judged twice'); } });
  t('issue-1923 a dispute already ruled on is not judged again, and its uphold still rides on the next try', j([again.some((a) => a.type === 'judge'), applied(again)[0]?.call?.call, applied(again)[0]?.call?.fix?.upheld?.[0]?.reasoning]), j([false, 'requeue', 'x']));
  const escalated = tk({ ...disputed, rulings: [ruling('escalate', 'escalate', 'the break may end it')] });
  const later = drive(snap([[escalated, green]]), { feedback: fb, judge: () => { throw new Error('judged twice'); } });
  t('issue-1923 AC2 an escalation stays with the person on the next pass, not sent back to a fix try', j([later.some((a) => a.type === 'judge'), applied(later)[0]?.call?.call, /^DISPUTED — /.test(applied(later)[0]?.call?.why ?? '')]), j([false, 'stuck', true]));
  const redisputed = tk({ ...ruled, disputes: [dispute, { ...dispute, try: 2, reasoning: 'still wrong' }] });
  const re = drive(snap([[redisputed, green]]), { feedback: fb, judge: () => { throw new Error('judged an upheld finding again'); } });
  t('issue-1923 a later try disputing an upheld finding again asks no judge, and the uphold stands', j([re.some((a) => a.type === 'judge'), applied(re)[0]?.call?.fix?.upheld?.length]), j([false, 1]));
  const gone = drive(snap([[disputed, green]]), { feedback: { ...fb, review: { ...fb.review, body: '### P1 (1)\n- src/b.ts:3 another finding' } }, judge: () => { throw new Error('judged a finding no longer listed'); } });
  t('issue-1923 a disputed finding the review no longer lists asks no judge', gone.some((a) => a.type === 'judge'), false);
  const dry = drive(snap([[disputed, green]], { dry: true }), { feedback: fb, judge: () => { throw new Error('judged on a dry run'); } });
  t('issue-1923 a dry run asks no judge', dry.some((a) => a.type === 'judge'), false);
  // A try that disputed every finding pushed nothing: the review is still at its own head.
  const sameDispute = { ...dispute, head: HEAD };
  const sameHead = tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'review', what: 'review not clean: 1 P1', findings: [{ sev: 'P1', text: 'src/a.ts:12 the loop never ends' }] }], disputes: [sameDispute] });
  const sameRuling = (outcome) => ({ ...ruling(outcome, outcome, 'it loops'), dispute: sameDispute });
  const upSame = applied(drive(snap([[sameHead, green]]), { feedback: fb, judge: sameRuling('uphold') }))[0]?.call;
  t('issue-1923 AC2 an uphold on a try that pushed nothing sends the next try, not the person', j([upSame?.call, upSame?.fix?.upheld?.[0]?.reasoning]), j(['requeue', 'it loops']));
  const nextPass = applied(drive(snap([[tk({ ...sameHead, rulings: [sameRuling('uphold')] }), green]]), { feedback: fb, judge: () => { throw new Error('judged twice'); } }))[0]?.call;
  t('issue-1923 and on the next pass, the uphold recorded, it still does', j([nextPass?.call, nextPass?.fix?.upheld?.length]), j(['requeue', 1]));
  // Under the progress budget, with the Fable step still left: the answer read before the ruling takes the
  // disputing try for a stall and carries that step, so the uphold must read it again.
  const budgeted = tk({ ...sameHead, levers: { set: ['progress-budget'] } });
  const upBudget = applied(drive(snap([[budgeted, green]]), { feedback: fb, judge: sameRuling('uphold') }))[0]?.call;
  t('issue-1923 under the budget, the try an uphold sends carries the uphold and no escalation step', j([upBudget?.call, upBudget?.fix?.upheld?.length, 'escalate' in (upBudget?.fix ?? {}), upBudget?.fix?.model]), j(['requeue', 1, false, undefined]));
  const stallBudget = applied(drive(snap([[tk({ ...budgeted, disputes: [] }), green]]), { feedback: fb }))[0]?.call;
  t('issue-1923 the budget control: with no dispute, the stalled try goes to diagnosis without model escalation', j([stallBudget?.call, stallBudget?.fix?.kind, stallBudget?.fix?.escalate]), j(['requeue', 'diagnosis', undefined]));
  const escSame = applied(drive(snap([[sameHead, green]]), { feedback: fb, judge: sameRuling('escalate') }))[0]?.call;
  t('issue-1923 an escalation on a try that pushed nothing goes to the person', j([escSame?.call, /^DISPUTED — /.test(escSame?.why ?? '')]), j(['stuck', true]));
  // The same, for a finding the review posted only inline: the body lists none of it.
  const inlineFb = { ...fb, review: { ...fb.review, body: '### P1 (1)\n' } };
  const inlineReads = () => reads({ reads: { comments: () => [{ path: 'src/a.ts', line: 12, body: 'P1: the loop never ends' }] } });
  const inlineTicket = tk({ ...sameHead, fix_tries: [{ ...sameHead.fix_tries[0], findings: [{ sev: 'P1', text: 'src/a.ts:12 the loop never ends', at: 'src/a.ts:12' }] }] });
  const upInline = drive(snap([[inlineTicket, green]]), { feedback: inlineFb, reads: inlineReads, judge: sameRuling('uphold') });
  t('issue-1923 AC2 an inline-only finding disputed on a try that pushed nothing goes to the judge, and an uphold sends the next try', j([upInline.some((a) => a.type === 'judge'), applied(upInline)[0]?.call?.call, applied(upInline)[0]?.call?.fix?.upheld?.length]), j([true, 'requeue', 1]));
  // The same, made by the last review fix try the PR may make: no try is left, so the answer is stuck.
  const older = ['c', 'd', 'e'].map((h, i) => ({ try: i + 1, head: h.repeat(40), kind: 'review', what: 'review not clean: 1 P1', findings: [{ sev: 'P1', text: `src/z.ts:${i + 1} an older finding` }] }));
  const lastTry = tk({ ...inlineTicket, fix_tries: [...older, { ...inlineTicket.fix_tries[0], try: 4 }] });
  const lastEsc = drive(snap([[lastTry, green]]), { feedback: inlineFb, reads: inlineReads, judge: sameRuling('escalate') });
  const lastCall = applied(lastEsc)[0]?.call;
  t('issue-1923 AC1 an inline-only finding disputed by the last allowed try still goes to the judge', lastEsc.some((a) => a.type === 'judge'), true);
  t('issue-1923 AC2 and its escalation goes to the person with both sides', j([lastCall?.call, /^DISPUTED — /.test(lastCall?.why ?? ''), (lastCall?.why ?? '').includes(sameDispute.reasoning), (lastCall?.why ?? '').includes('it loops')]), j(['stuck', true, true, true]));
  const lastLater = applied(drive(snap([[tk({ ...lastTry, rulings: [sameRuling('escalate')] }), green]]), { feedback: inlineFb, reads: inlineReads, judge: () => { throw new Error('judged twice'); } }))[0]?.call;
  t('issue-1923 AC2 on the next pass that escalation keeps its two sides in the stuck reason', j([lastLater?.call, /^DISPUTED — /.test(lastLater?.why ?? ''), (lastLater?.why ?? '').includes(sameDispute.reasoning)]), j(['stuck', true, true]));
}

// DS-2011: a gate listed as approval whose error line counts findings or gaps.
{
  const GATE = '🔐 Review gate', BOT = 'agent-pullbot', OLD = 'b'.repeat(40);
  const cfg = { gate: { required: ['tests', GATE], advisory: [] }, stateChecks: [{ name: GATE, kind: 'approval' }], handle: 'ben' };
  const FINDING = `1 outstanding finding(s) at ${HEAD.slice(0, 9)} (P0=0 P1=0 P2=1).`, GAPS = '2 open requirement gap(s).';
  const PROTECTED = 'Approval required — 1 protected file(s): `db/schema.sql`.';
  const review = (login, counts, lines = [], o = {}) => ({ id: `R-${login}-${o.at ?? 1}`, author: { login }, state: 'COMMENTED', submittedAt: `2026-12-27T0${o.at ?? 1}:00:00Z`, commit: { oid: o.sha ?? HEAD },
    body: ['<!-- desk-review:local -->', `<!-- desk-review:verdict v=1 sha=${o.sha ?? HEAD} p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex round=1 -->`.replace(/(p0|p1|p2|gaps)=0/g, (m, k) => `${k}=${counts[k] ?? 0}`), ...lines].join('\n') });
  const P2 = ['### P2 (1)', '- `src/a.ts:4` names the wrong row'];
  const TWO_GAPS = ['### Requirement gaps', '- AC1: "a" — src/a.ts:1 lacks it', '- AC2: "b" — src/b.ts:2 lacks it'];
  const mine = review('ben', {}, [], { at: 1 });
  const run = (errors, reviews, { t: tt = tk(), more = {}, fb = {}, comments = () => [] } = {}) => drive(snap([[tt, pr([ok('tests'), { ...red(GATE, '9'), errors }])]], { ...cfg, ...more }), {
    feedback: { decision: null, head: HEAD, verdict: HEAD, review: null, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } } }, ...fb },
    reads: () => reads({ ctx: { ...cfg.gate, stateChecks: cfg.stateChecks }, reads: { comments } }) });
  const callOf = (as) => applied(as)[0]?.call;
  const theirs = review(BOT, { p2: 1 }, P2, { at: 2 });

  const f = run([FINDING], [mine, theirs]);
  t('DS-2011 AC1 the P2 another account posted at the head goes to one fix worker, out of draft', j([applied(f).length, callOf(f)?.call, callOf(f)?.fix?.kind, callOf(f)?.fix?.ready, callOf(f)?.fix?.findings?.map((x) => x.sev)]), j([1, 'requeue', 'review', true, ['P2']]));
  const mixed = review(BOT, { p1: 1, p2: 1 }, ['### P1 (1)', '- `src/b.ts:9` drops the row', ...P2], { at: 2 });
  const both = run([`2 outstanding finding(s) at ${HEAD.slice(0, 9)} (P0=0 P1=1 P2=1).`], [mine, mixed], { fb: { late: [{ id: mixed.id, login: BOT, at: mixed.submittedAt, body: mixed.body, inline: [] }] } });
  t('DS-2011 AC1 a P1 beside it goes in the same try, ahead of the late post\'s', j([applied(both).length, callOf(both)?.fix?.kind, callOf(both)?.fix?.findings?.map((x) => x.sev)]), j([1, 'review', ['P1', 'P2']]));
  const plainBody = { ...theirs, body: P2.join('\n') };
  t('DS-2011 AC1 a review with no verdict marker is read by what it lists', callOf(run([FINDING], [mine, plainBody]))?.fix?.findings?.length, 1);
  t('DS-2011 AC1 the review whose counts the line gives is the one worked', callOf(run([FINDING], [theirs, review('other-bot', { p1: 1 }, ['### P1 (1)', '- `src/z.ts:1` x'], { at: 3 })]))?.fix?.findings?.[0]?.text.includes('src/a.ts:4'), true);
  const strict = run([FINDING], [mine, review('mallory', { p2: 1 }, P2, { at: 3 })], { more: { gateReviewers: BOT } });
  t('DS-2011 AC1 with §4 Gate reviewers naming accounts, no other account\'s review is worked', j([callOf(strict)?.call, callOf(strict)?.why.includes(`what is missing is ${BOT}'s review of that head`)]), j(['stuck', true]));
  t('DS-2011 AC1 nor is one of an older head, or dismissed', j([run([FINDING], [mine, review(BOT, { p2: 1 }, P2, { sha: OLD })]), run([FINDING], [mine, { ...theirs, state: 'DISMISSED' }])].map((as) => callOf(as)?.call)), j(['stuck', 'stuck']));

  const gapReview = review(BOT, { gaps: 2 }, TWO_GAPS, { at: 2 });
  const g = callOf(run([GAPS], [mine, gapReview]));
  const own = callOf(run([GAPS], [], { fb: { verdict: null, review: { id: 'R', verdict: { p0: '0', p1: '0', p2: '0', gaps: '2' }, body: TWO_GAPS.join('\n') } } }));
  t('DS-2011 AC2 its gaps go to the fix worker desk\'s own review\'s gaps go to', j([g?.fix?.kind, g?.fix?.gaps]), j([own?.fix?.kind, own?.fix?.gaps]));
  t('DS-2011 AC2 both of them', g?.fix?.gaps?.length, 2);
  const besideP2 = callOf(run([FINDING], [mine, review(BOT, { p2: 1, gaps: 1 }, P2, { at: 2 })], { more: { gapPlaces: true } }));
  t('DS-2056 AC3 a gap its verdict counts and does not list, beside a finding, is to be read in that account\'s review', j(besideP2?.fix?.gap_lists), j([{ unread: true, from: `${BOT}'s newest review` }]));
  const persons = review(BOT, { gaps: 1 }, ['### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — only the person can settle it"], { at: 2 });
  t('DS-2011 AC2 a gap only the person can settle is put to them', callOf(run(['1 open requirement gap(s).'], [mine, persons]))?.why.startsWith('review gaps only you can settle: '), true);
  const accepting = ['### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — takes 90s on the largest tenant. Recommended: accept AC2 as built"];
  const acceptIt = (login) => callOf(run(['1 open requirement gap(s).'], [review(login, { gaps: 1 }, accepting, { at: 2 })]))?.why ?? '';
  t('DS-2011 AC2 a gap to accept in another account\'s review asks for its fresh review, not for an acceptance desk would never read', j([personGapsIn(acceptIt(BOT)).length, acceptIt(BOT).includes(`Tell ${BOT} your call on each, and ask for a fresh review of the head`), acceptIt(BOT).includes('AC2')]), j([0, true, true]));
  t('DS-2011 AC2 one in desk\'s own review is still the person\'s to accept', personGapsIn(acceptIt('ben')).length, 1);
  const unjudged = callOf(run([GAPS], [mine, gapReview], { more: { judgement: 'no' } }));
  t('DS-2011 AC2 without autopilot-judgement they are the person\'s, as gaps and not as an approval', j([unjudged?.call, unjudged?.why.includes(GAPS), /approv/i.test(unjudged?.why ?? '')]), j(['stuck', true, false]));

  // DS-2016: a counted review that counts P2s its body lists nowhere.
  const bare = (login) => review(login, { p2: 1 }, [], { at: 2 });
  const asReview = (r, verdict) => ({ verdict: null, review: { id: r.id, verdict, body: r.body } });
  t('DS-2016 AC1 desk\'s own review a gate counts, listing nothing, is posted again by a review worker, desk\'s latest verdict there clean or it',
    j([{}, asReview(bare('ben'), { p2: '1' })].map((fb) => callOf(run([FINDING], [bare('ben')], { fb }))?.fix?.relist)), j([true, true]));
  const inlineOnly = review('ben', { p1: 1 }, [], { at: 2 });
  const P1_LINE = `1 outstanding finding(s) at ${HEAD.slice(0, 9)} (P0=0 P1=1 P2=0).`;
  t('DS-2016 AC4 where GitHub did not give its inline comments, no worker is sent and it is not said to list nothing',
    j([{}, asReview(inlineOnly, { p1: '1' })].map((fb) => callOf(run([P1_LINE], [inlineOnly], { fb, comments: () => null }))).map((c) => [c?.call, c?.why])), j([['stuck', UNFETCHED], ['stuck', UNFETCHED]]));
  const foreign = callOf(run([FINDING], [mine, bare(BOT)]));
  t('DS-2016 another account\'s is never posted again by desk, and is put to the person in the gate\'s words', j([foreign?.call, foreign?.fix ?? null, foreign?.why.includes(`${BOT}'s review at the head lists nothing a fix worker may take`)]), j(['stuck', null, true]));
  const mixedGap = review('ben', { p2: 1, gaps: 1 }, ['### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — only the person can settle it"], { at: 2 });
  mixedGap.body = mixedGap.body.replace('deferred=0', 'deferred=1');
  const relisted = tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'rereview', relist: true }] });
  t('DS-2016 AC3 beside a gap only the person settles, a counted gate\'s reason says both', callOf(run(['1 open requirement gap(s).'], [mixedGap], { t: relisted }))?.why,
    "its review was posted again and still lists nothing desk can read for 1 P2; review gaps only you can settle: PERSON'S CALL · AC2: \"x\" — only the person can settle it");

  // AC3: the fix worker ended with desk's clean verdict, which the gate does not count.
  const worked = tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'review', gaps: ['AC1: "a"'] }] });
  const after = [gapReview, review('ben', {}, [], { at: 3 })];
  const lost = callOf(run([GAPS], after, { t: worked }));
  t('DS-2011 AC3 a later clean verdict of desk\'s leaves that account\'s review as what is missing', j([lost?.call, lost?.why]),
    j(['stuck', `its "${GATE}" check counts only ${BOT}'s review, and the clean verdict at its head ${HEAD.slice(0, 9)} is ben's, which it does not count: what is missing is a fresh review of that head from ${BOT}, whose last one there is not clean, so ask ${BOT} for it`]));
  const older = callOf(run([GAPS], [review(BOT, { gaps: 2 }, TWO_GAPS, { sha: OLD }), mine], { t: worked, more: { gateReviewers: BOT } }));
  t('DS-2011 AC3 where the gate still counts a review of an older head, §4 Gate reviewers names whose is missing', j([older?.call, older?.why.includes(`what is missing is ${BOT}'s review of that head`)]), j(['stuck', true]));
  t('DS-2011 AC3 with no worker sent for that review yet, its gaps still go to one', callOf(run([GAPS], after))?.fix?.kind, 'review');
  const NAMED = `No PullBot review from ${BOT} at ${HEAD.slice(0, 9)} yet.`;
  const pushed = run([NAMED], [review(BOT, { p2: 1 }, P2, { sha: OLD }), mine], { t: tk({ fix_tries: [{ try: 1, head: OLD, kind: 'review' }] }) });
  t('DS-2011 AC3 at the head the worker pushed, the account the line names is the one missing, with no review try', j([applied(pushed).length, callOf(pushed)?.call, callOf(pushed)?.why.includes(`what is missing is ${BOT}'s review of that head`)]), j([1, 'stuck', true]));
  t('DS-2011 AC3 with no clean verdict of desk\'s there, the head still gets its review try', callOf(run([NAMED], [], { fb: { verdict: null } }))?.fix?.kind, 'rereview');
  t('DS-2011 AC3 nor is a gate that counts desk\'s own account read as another\'s', callOf(run([NAMED.replace(BOT, 'ben')], [mine], { fb: { verdict: null } }))?.fix?.kind, 'rereview');

  // DS-2073: a gate red from before that account's clean review of the head gets no review or fix try.
  const early = `No PullBot review at ${HEAD.slice(0, 9)} yet.`;
  const passedCall = (errors, reviews, o = {}) => callOf(run(errors, reviews, { fb: { verdict: null }, ...o }));
  const cleanOne = review(BOT, {}, [], { at: 3 });
  t('DS-2073 AC3 the account the gate\'s line names has a clean verdict at the head: no review try, the check is to be re-run',
    j([passedCall([NAMED], [theirs, cleanOne])].map((c) => [c?.call, c?.why?.includes(`${BOT}'s latest verdict at its head ${HEAD.slice(0, 9)} lists no finding, deferral or gap: re-run the check`)])), j([['stuck', true]]));
  t('DS-2073 AC3 nor where §4 Gate reviewers names it', passedCall([early], [cleanOne], { more: { gateReviewers: BOT } })?.call, 'stuck');
  const verdictCall = (reviews, { t: tt = tk(), fb = {}, checks = [red(GATE, '9')], stateChecks = [{ name: GATE, kind: 'verdict' }], gateReviewers = BOT, accepted = () => [], more = {} } = {}) => callOf(drive(snap([[tt, pr([ok('tests'), ...checks])]], { ...cfg, stateChecks, gateReviewers, ...more }), {
    feedback: { decision: null, head: HEAD, verdict: null, review: null, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } } }, ...fb },
    reads: () => reads({ ctx: { ...cfg.gate, stateChecks }, reads: { comments: () => [], accepted } }) }));
  t('DS-2073 AC3 nor on a gate that reads the verdict alone', verdictCall([cleanOne])?.call, 'stuck');
  const quoted = [passedCall([NAMED], [theirs]), verdictCall([theirs])];
  t('DS-2073 AC5 where that account\'s verdict has a finding, the fix try quotes it, on either kind of gate',
    j(quoted.map((c) => [c?.fix?.kind, c?.fix?.findings?.map((x) => x.text.includes('src/a.ts:4')), c?.fix?.verdict?.includes('p2=1')])), j([['review', [true], true], ['review', [true], true]]));
  t('DS-2073 AC5 its gaps go the same way', j([passedCall([NAMED], [gapReview]), verdictCall([gapReview])].map((c) => c?.fix?.gaps?.length)), j([2, 2]));
  const deferring = review(BOT, {}, ['Deferred: the retry cap is left for a later change'], { at: 2 });
  deferring.body = deferring.body.replace('deferred=0', 'deferred=1');
  const deferral = [passedCall([NAMED], [deferring]), verdictCall([deferring])];
  t('DS-2073 AC5 a deferral alone goes as that review\'s feedback, quoting it', j(deferral.map((c) => [c?.fix?.kind, c?.fix?.external?.login, c?.fix?.threads?.some((x) => x.text.includes('the retry cap is left'))])), j([['feedback', BOT, true], ['feedback', BOT, true]]));
  const posted = tk({ verdict_heads: [{ pr: 697, head: HEAD }] });
  t('DS-2073 AC5 nor does desk\'s own verdict, recorded at the head, keep it from its try', j([passedCall([NAMED], [mine, theirs], { t: posted, fb: { verdict: HEAD } }), verdictCall([mine, theirs], { t: posted, fb: { verdict: HEAD } })].map((c) => c?.fix?.kind)), j(['review', 'review']));
  const openThread = { id: 'T1', path: 'src/c.ts', line: 3, first: 'rename it', text: 'src/c.ts:3 rename it' };
  t('DS-2073 AC5 an open thread or changes requested beside a gap does not send a try that leaves the gap out',
    j([{ left: [openThread] }, { decision: 'CHANGES_REQUESTED' }].map((fb) => verdictCall([gapReview], { fb })).map((c) => [c?.fix?.kind, c?.fix?.gaps?.length])), j([['review', 2], ['review', 2]]));
  const lateMixed = verdictCall([mine, mixed], { fb: { verdict: HEAD, late: [{ id: mixed.id, login: BOT, at: mixed.submittedAt, body: mixed.body, inline: [] }] } });
  t('DS-2073 AC5 nor does a P1 posted after desk\'s clean verdict send one that leaves its P2 out', j([lateMixed?.fix?.kind, lateMixed?.fix?.findings?.map((x) => x.sev)]), j(['review', ['P1', 'P2']]));
  // What only the person settles in that verdict waits for the work a try can still take.
  const personGap = { ...persons, id: 'R-person' };
  const lateP1 = { id: 'C1', login: 'mallory', at: '2026-12-27T04:00:00Z', body: 'P1: `src/late.ts:5` loses the row', inline: [] };
  const aside = [{ verdict: HEAD, late: [lateP1] }, { left: [openThread] }, {}].map((fb) => verdictCall([mine, personGap], { fb }));
  t('DS-2073 a gap of theirs only the person settles does not keep a late P1 or an open thread from its try',
    j(aside.slice(0, 2).map((c) => [c?.call, c?.fix?.kind, (c?.fix?.answer ?? c?.fix?.threads?.[0]?.text ?? '').includes(c?.fix?.kind === 'instruction' ? 'src/late.ts:5' : 'src/c.ts:3')])), j([['requeue', 'instruction', true], ['requeue', 'feedback', true]]));
  t('DS-2073 with neither, the gap goes to the person', j([aside[2]?.call, aside[2]?.why?.startsWith('review gaps only you can settle: ')]), j(['stuck', true]));
  const answeredThread = tk({ fix: { kind: 'checks', try: 1, head: OLD, finished: 'x', answered: [{ id: 'T1', at: '2026-12-27T03:00:00Z' }] } });
  t('DS-2073 nor does a thread that only waits on its reviewer hide the gap', verdictCall([mine, personGap], { t: answeredThread, fb: { left: [openThread] } })?.why?.startsWith('review gaps only you can settle: '), true);
  const spentTries = tk({ fix_tries: ['c', 'd', 'e', 'f'].map((h, i) => ({ try: i + 1, head: h.repeat(40), kind: 'review', findings: [{ sev: 'P1', text: '`src/b.ts:9` drops the row' }] })).concat({ try: 1, head: 'f'.repeat(40), kind: 'diagnosis' }) });
  const theirP1 = review(BOT, { p1: 1 }, ['### P1 (1)', '- `src/b.ts:9` drops the row'], { at: 2 });
  const asLate = { id: theirP1.id, login: BOT, at: theirP1.submittedAt, body: theirP1.body, inline: [] };
  t('DS-2073 their verdict whose tries are spent is not sent again as a late post, and another reviewer\'s still is',
    j([[asLate], [asLate, lateP1]].map((late) => verdictCall([mine, theirP1], { t: spentTries, fb: { verdict: HEAD, late } })).map((c) => [c?.call, c?.fix?.kind, c?.fix?.sources])), j([['stuck', null, null], ['requeue', 'instruction', ['C1']]]));
  // A head moved by the base alone owes desk's review before its open threads are worked.
  const owing = callOf(drive(snap([[tk(), pr([ok('tests'), red(GATE, '9')])]], { ...cfg, stateChecks: [{ name: GATE, kind: 'verdict' }], gateReviewers: BOT }), {
    feedback: { decision: null, head: HEAD, verdict: null, review: null, resolve: [], left: [openThread], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: [personGap] } } } } } },
    reads: () => reads({ ctx: { ...cfg.gate, stateChecks: [{ name: GATE, kind: 'verdict' }] }, reads: { verdict: () => ({ clean: false, cleanAt: OLD }), moves: () => ({ carry: () => false, scope: () => null, baseMerge: () => false, mergedOnly: () => true }) } }) }));
  t('DS-2073 nor does such a gap replace the review try an open thread waits on', j([owing?.call, owing?.fix?.kind]), j(['requeue', 'rereview']));

  // The same verdicts on a PR the failing reviewer check holds (heldTry).
  const heldRun = (reviews, fb = {}) => drive(snap([[tk(), pr([ok('tests'), red(GATE, '9')])]], { ...cfg, stateChecks: [{ name: GATE, kind: 'verdict' }], gateReviewers: BOT, reviewer: { key: 'reviewer', kind: 'mismatch', why: 'the gate counts another account' } }), {
    feedback: { decision: null, head: HEAD, verdict: HEAD, review: null, gateReview: null, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } } }, ...fb },
    reads: () => reads({ reads: { atHead: () => ({ clean: false, why: 'stale' }) } }) });
  const heldDeferral = heldRun([mine, deferring]), heldMixed = heldRun([mine, mixed], { gateReview: { id: mixed.id, verdict: { p0: '0', p1: '1', p2: '1' }, body: mixed.body } });
  t('DS-2073 AC5 held by the reviewer check, a deferral alone still gets its try, quoting it, and lifts the hold',
    j([callOf(heldDeferral)?.fix?.kind, callOf(heldDeferral)?.fix?.threads?.some((x) => x.text.includes('the retry cap is left')), heldDeferral.find((a) => a.type === 'gate-hold')?.on]), j(['feedback', true, false]));
  t('DS-2073 AC5 and a P2 beside a P1 goes in the same try', j([callOf(heldMixed)?.fix?.kind, callOf(heldMixed)?.fix?.findings?.map((x) => x.sev)]), j(['review', ['P1', 'P2']]));
  t('DS-2073 AC3 a clean verdict of theirs there gets no try', applied(heldRun([mine, cleanOne])).length, 0);
  const ownP1 = { verdict: null, review: { id: 'R', verdict: { p0: '0', p1: '1', p2: '0' }, body: '### P1 (1)\n- `src/own.ts:7` never ends' } };
  t('DS-2073 AC8 a clean verdict of theirs hides no finding of desk\'s own review at the head', passedCall([NAMED], [cleanOne], { fb: ownP1 })?.fix?.findings?.[0]?.text.includes('src/own.ts:7'), true);
  const SECOND = 'Desk review', two = (line, kind) => verdictCall([cleanOne], { gateReviewers: null, checks: [{ ...red(GATE, '9'), errors: [NAMED] }, { ...red(SECOND, '8'), errors: [line] }], stateChecks: [{ name: GATE, kind: 'approval' }, { name: SECOND, kind }] });
  t('DS-2073 AC8 nor does it stop the review another red gate still wants', two(NAMED.replace(BOT, 'ben'), 'approval')?.fix?.kind, 'rereview');
  t('DS-2073 AC3 a second gate that counts any account wants none, its verdict there being clean', two('', 'verdict')?.call, 'stuck');
  t('DS-2073 AC4 a clean verdict of an older head stops no review try', passedCall([NAMED], [review(BOT, {}, [], { sha: OLD })])?.fix?.kind, 'rereview');
  t('DS-2073 a clean verdict from an account the gate does not name stops none', passedCall([NAMED], [review('mallory', {}, [], { at: 3 })])?.fix?.kind, 'rereview');
  t('DS-2073 AC3 a review without a marker that its account followed with a clean verdict gets no fix try', callOf(run([FINDING], [plainBody, cleanOne]))?.call, 'stuck');

  // What only the person settles is said once no route has a try left, whatever the feedback is stuck on.
  const triedFeedback = tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'feedback' }] });
  const settles = (c) => [c?.call, c?.why?.startsWith('review gaps only you can settle: ')];
  t('DS-2073 changes requested, or an open thread whose tries are spent, does not hide a gap only the person settles',
    j([{ decision: 'CHANGES_REQUESTED' }, { left: [openThread] }].map((fb) => settles(verdictCall([mine, personGap], { t: triedFeedback, fb })))), j([['stuck', true], ['stuck', true]]));
  t('DS-2073 changes requested with no thread beside such a gap sends no try that quotes nothing', j(settles(verdictCall([mine, personGap], { fb: { decision: 'CHANGES_REQUESTED' } }))), j(['stuck', true]));
  t('DS-2073 AC8 with no such gap, changes requested still gets its one try', verdictCall([mine], { fb: { verdict: HEAD, decision: 'CHANGES_REQUESTED' } })?.fix?.kind, 'feedback');

  // Every wording and every account a red review gate reads: the latest verdict there decides.
  const UNCLEAN = (counts) => `The desk-review verdict at ${HEAD.slice(0, 9)} is not clean: ${counts}.`;
  const laterDeferral = { ...deferring, id: 'R-later', submittedAt: '2026-12-27T05:00:00Z' };
  const anyVerdict = (reviews, o = {}) => verdictCall(reviews, { gateReviewers: null, ...o });
  const quotesDeferral = (c) => [c?.fix?.kind, c?.fix?.threads?.some((x) => x.text.includes('the retry cap is left')) ?? false];
  t('DS-2073 AC5 an approval gate whose line says the verdict is not clean sends its finding, or its deferral, to a try',
    j([passedCall([UNCLEAN('p2=1')], [theirs])?.fix?.findings?.length, quotesDeferral(passedCall([UNCLEAN('deferred=1')], [deferring]))]), j([1, ['feedback', true]]));
  t('DS-2073 AC3 one whose reviewer\'s verdict since is clean sends none', passedCall([UNCLEAN('p2=1')], [theirs, cleanOne])?.call ?? 'none', 'none');
  t('DS-2073 AC5 a gate counting an earlier verdict sends what the same account\'s later one leaves',
    j([quotesDeferral(passedCall([FINDING], [theirs, laterDeferral])), passedCall([FINDING], [theirs, { ...gapReview, id: 'R-gaps', submittedAt: '2026-12-27T05:00:00Z' }])?.fix?.gaps?.length]), j([['feedback', true], 2]));
  t('DS-2073 AC5 a verdict gate that counts any account sends another account\'s finding or deferral to a try, quoting it',
    j([anyVerdict([theirs])?.fix?.findings?.[0]?.text.includes('src/a.ts:4'), quotesDeferral(anyVerdict([deferring]))]), j([true, ['feedback', true]]));
  t('DS-2073 AC3 and with that account\'s verdict clean sends none, nor does an approval gate naming no account',
    j([anyVerdict([cleanOne]), passedCall([early], [cleanOne])].map((c) => [c?.call, c?.why?.includes('re-run the check')])), j([['stuck', true], ['stuck', true]]));
  const ownDeferral = { ...deferring, id: 'R-own', author: { login: 'ben' } };
  const ownFb = { verdict: null, review: { id: 'R-own', verdict: { p0: '0', p1: '0', p2: '0', deferred: '1', gaps: '0' }, body: ownDeferral.body } };
  const ownTry = anyVerdict([ownDeferral], { fb: ownFb });
  t('DS-2073 AC5 a deferral alone in desk\'s own verdict gets its try, whose worker posts the next desk review', j([quotesDeferral(ownTry), ownTry?.fix?.external ?? null]), j([['feedback', true], null]));
  t('DS-2073 AC8 and with no red review gate it stays the person\'s, with no try', callOf(drive(snap([[tk(), pr([ok('tests')])]], cfg), { feedback: { decision: null, head: HEAD, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: [ownDeferral] } } } } }, ...ownFb } }))?.call === 'requeue', false);

  // The one rule: any fix try sent while a review gate is red quotes the latest verdict's whole body.
  const { fixBrief, fixTask } = FIX_TRIES_MOD;
  const briefOf = (c) => (c?.fix ? fixBrief(tk({ fix: c.fix })) : '');
  const LEFT_OUT = 'Its P2 findings are not part of this try';
  const holds = (c, ...said) => [c?.call, c?.fix?.kind, said.every((x) => briefOf(c).includes(x)), briefOf(c).includes(LEFT_OUT)];
  const deferredIn = (r) => ({ ...r, body: r.body.replace('deferred=0', 'deferred=1') });
  const TABLE = ['| Severity | Finding |', '|---|---|', '| P2 | the pager drops its last row |'];
  const tabled = (login, counts = { p2: 1 }) => review(login, counts, TABLE, { at: 2 });
  t('DS-2073 AC5 round 5: a counted gate\'s P2 in a table row, another account\'s, goes to a try quoting it, as on a verdict gate or a "not clean" line',
    j([callOf(run([FINDING], [mine, tabled(BOT)])), verdictCall([tabled(BOT)]), passedCall([UNCLEAN('p2=1')], [tabled(BOT)])].map((c) => holds(c, 'the pager drops its last row'))), j(Array(3).fill(['requeue', 'feedback', true, false])));
  const proseGap = review(BOT, { gaps: 1 }, ['One criterion is unmet: nothing retries the upload.'], { at: 2 });
  t('DS-2073 AC5 round 5: so does a gap the counted review states in prose', j(holds(callOf(run(['1 open requirement gap(s).'], [mine, proseGap])), 'nothing retries the upload')), j(['requeue', 'feedback', true, false]));
  t('DS-2073 AC5 desk\'s own, still unreadable once posted again, goes the same way', j(holds(callOf(run([FINDING], [tabled('ben')], { t: relisted })), 'the pager drops its last row')), j(['requeue', 'feedback', true, false]));
  const ownGaps = { ...gapReview, id: 'R-gaps', author: { login: 'ben' } };
  const ungranted = callOf(drive(snap([[tk(), pr([ok('tests'), red(GATE, '9')])]], { ...cfg, judgement: 'no', stateChecks: [{ name: GATE, kind: 'verdict' }] }), {
    feedback: { decision: null, head: HEAD, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: [ownGaps] } } } } }, verdict: null, review: { id: 'R-gaps', verdict: { p0: '0', p1: '0', p2: '0', deferred: '0', gaps: '2' }, body: ownGaps.body } },
    reads: () => reads({ ctx: { ...cfg.gate, stateChecks: [{ name: GATE, kind: 'verdict' }] } }) }));
  t('DS-2073 without autopilot-judgement, gaps alone in desk\'s own verdict stay the person\'s on a verdict gate', j([ungranted?.call, ungranted?.fix ?? null]), j(['stuck', null]));
  const besideGap = deferredIn(review(BOT, { gaps: 1 }, ['Deferred: the retry cap is left for a later change', '', '### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — only the person can settle it"], { at: 2 }));
  for (const gapPlaces of [undefined, true]) {
    const tries = [callOf(run(['1 open requirement gap(s).'], [mine, besideGap], { more: { gapPlaces } })), verdictCall([besideGap], { more: { gapPlaces } })];
    const row = gapPlaces ? 'on' : 'unset';
    t(`DS-2073 AC5 a deferral beside a gap only the person settles still gets its try, the gap places row ${row}`, j(tries.map((c) => holds(c, 'the retry cap is left'))), j(Array(2).fill(['requeue', 'feedback', true, false])));
    t(`DS-2056 that try asks for no work on the gap, the row ${row}`, j(tries.map((c) => ['gap_lists' in (c?.fix ?? {}), /list them, then work|- Gap:/.test(briefOf(c)), briefOf(c).includes('change nothing for it and do not park on it')])), j(Array(2).fill([false, false, !!gapPlaces])));
  }
  // The outside reviewer an external check reads: its gaps go with their places only under autopilot-judgement.
  const outside = (reviews, judgement) => verdictCall(reviews, { stateChecks: [{ name: GATE, kind: 'external', login: BOT }], more: { gapPlaces: true, judgement } });
  t('DS-2056 without autopilot-judgement an outside reviewer\'s gaps are not asked for place by place',
    j(['yes', 'no'].map((judgement) => outside([deferredIn(gapReview)], judgement)).map((c) => [c?.fix?.kind, c?.fix?.gap_lists?.length ?? 0])), j([['feedback', 2], ['feedback', 0]]));
  t('DS-2056 nor are they on a verdict gate', j(['yes', 'no'].map((judgement) => verdictCall([deferredIn(review(BOT, { gaps: 2 }, ['Deferred: the retry cap is left for a later change', '', ...TWO_GAPS], { at: 2 }))], { more: { gapPlaces: true, judgement } })).map((c) => !!c?.fix && /list them, then work/.test(briefOf(c)))), j([true, false]));
  // A gap the brief lists is worked, or left, as it says there, whatever tag the quoted body gives it.
  const ABOVE = 'A gap listed above is handled as said there, whether or not that review tags it PERSON\'S CALL';
  const takeable = verdictCall([review(BOT, { gaps: 1 }, ['### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — src/a.ts:1 lacks it. Recommended: log the skipped row"], { at: 2 })]);
  t('DS-2073 a tagged gap sent on its recommendation is not taken back by the quoted verdict', j([takeable?.fix?.taken?.length, holds(takeable, 'Recommended, and your answer: log the skipped row', ABOVE)]), j([1, ['requeue', 'review', true, false]]));
  const leftToThem = verdictCall([review(BOT, { p1: 1, gaps: 1 }, ['### P1 (1)', '- `src/b.ts:9` drops the row', '### Requirement gaps', "- PERSON'S CALL · AC2: \"x\" — only the person can settle it"], { at: 2 })]);
  t('DS-2073 nor is one the brief leaves to the person given back to the worker', j([leftToThem?.fix?.person_gaps?.length, holds(leftToThem, 'change nothing for them and do not park on them', ABOVE)]), j([1, ['requeue', 'review', true, false]]));
  // Desk's own review, with a finding of each kind.
  const ownOf = (r) => ({ verdict: null, review: { id: r.id, verdict: Object.fromEntries([...r.body.matchAll(/\b(p0|p1|p2|deferred|gaps)=(\d)/g)].map(([, k, v]) => [k, v])), body: r.body } });
  const ownMixed = { ...mixed, id: 'R-mixed', author: { login: 'ben' } };
  const ownBoth = anyVerdict([ownMixed], { fb: ownOf(ownMixed) });
  t('DS-2073 AC5 round 5: desk\'s own P1 and P2 go in one try on a verdict gate, and its brief leaves neither out',
    j([ownBoth?.fix?.findings?.map((x) => x.sev), holds(ownBoth, 'drops the row', 'names the wrong row')]), j([['P1', 'P2'], ['requeue', 'review', true, false]]));
  const allThree = (login) => ({ ...deferredIn(review(login, { p1: 1, p2: 1 }, ['### P1 (1)', '- `src/b.ts:9` drops the row', ...P2, 'Deferred: the retry cap is left for a later change'], { at: 2 })) });
  const ownThree = allThree('ben'), botThree = allThree(BOT);
  const three = [anyVerdict([ownThree], { fb: ownOf(ownThree) }), verdictCall([botThree]), callOf(run([`2 outstanding finding(s) at ${HEAD.slice(0, 9)} (P0=0 P1=1 P2=1).`], [mine, botThree])), callOf(heldRun([mine, botThree]))];
  t('DS-2073 AC5 round 5: a P1 beside a P2 and a deferral, desk\'s own or another\'s, on each gate and on a held PR, is quoted with both',
    j(three.map((c) => holds(c, 'drops the row', 'names the wrong row', 'the retry cap is left'))), j(Array(4).fill(['requeue', 'review', true, false])));
  t('DS-2073 AC5 and the task it is sent with does not limit it to the P1', j(three.map((c) => [fixTask(tk({ fix: c?.fix ?? {} })).includes('work all that the review quoted in full there leaves open'), fixTask(tk({ fix: c?.fix ?? {} })).includes('and nothing else')])), j(Array(4).fill([true, false])));
  const besideIt = [{ verdict: HEAD, late: [lateP1] }, { left: [openThread] }].map((fb) => verdictCall([mine, personGap], { fb }));
  t('DS-2073 AC5 a try for a late post or an open thread quotes it too', j(besideIt.map((c) => holds(c, 'only the person can settle it'))), j([['requeue', 'instruction', true, false], ['requeue', 'feedback', true, false]]));
  const spentMixed = anyVerdict([ownThree], { fb: ownOf(ownThree), t: tk({ fix_tries: spentTries.fix_tries.filter((x) => x.kind === 'review') }) });
  t('DS-2073 AC5 and so does the diagnosis try once the review tries are spent', j(holds(spentMixed, 'names the wrong row', 'the retry cap is left')), j(['requeue', 'diagnosis', true, false]));
  // A gap the person accepted on the PR, which the quoted body still lists.
  const AC3 = 'AC3: "c" — src/c.ts:1 lacks it', SETTLED = `there is nothing to change for them, whatever it says of them:\n\n- Accepted: ${AC3}`;
  const ownWith = (counts, lines) => review('ben', counts, [...lines, '### Requirement gaps', `- ${AC3}`], { at: 2 });
  const accepting3 = (r, o = {}) => anyVerdict([r], { accepted: () => [AC3], ...o, fb: { ...ownOf(r), ...o.fb } });
  // [kind, gaps sent, gaps accepted], and whether each briefing names the gap as accepted below the quoted body.
  const settledIn = (c, quote = `> - ${AC3}`) => [c?.fix?.kind, c?.fix?.gaps ?? null, c?.fix?.accepted ?? null, ...[briefOf(c), cloudFixMsg({ pr: 697, branch: 'b', fix: c?.fix ?? {} })].map((b) => b.includes(quote) && b.indexOf(SETTLED) > b.indexOf(quote))];
  const p1Gap = ownWith({ p1: 1, gaps: 1 }, ['### P1 (1)', '- `src/b.ts:9` drops the row']);
  const p1Accepted = accepting3(p1Gap);
  t('DS-2073 a P1 beside a gap the person accepted: the try is for the P1, and the local and the cloud briefing name the gap as accepted after the quoted review',
    j([settledIn(p1Accepted), p1Accepted?.fix?.findings?.length, holds(p1Accepted, 'drops the row', ABOVE)]), j([['review', null, [AC3], true, true], 1, ['requeue', 'review', true, false]]));
  t('DS-2073 with no acceptance the gap is worked, and nothing is named as accepted', j([accepting3(p1Gap, { accepted: () => [] })].map((c) => [c?.fix?.gaps, c?.fix?.accepted ?? null, briefOf(c).includes('- Accepted:')])), j([[[AC3], null, false]]));
  const gapAlone = ownWith({ gaps: 1 }, []), no = { more: { judgement: 'no' } };
  t('DS-2073 a try for an open thread or a late post names it too', j([{ left: [openThread] }, { late: [lateP1] }].map((fb) => settledIn(accepting3(gapAlone, { ...no, fb })).slice(0, 4))), j([['feedback', null, [AC3], true], ['instruction', null, [AC3], true]]));
  t('DS-2073 and so does the diagnosis try', j(settledIn(accepting3(p1Gap, { t: tk({ fix_tries: spentTries.fix_tries.filter((x) => x.kind === 'review') }) })).slice(0, 4)), j(['diagnosis', null, [AC3], true]));
  const deferredGap = deferredIn(ownWith({ gaps: 1 }, ['Deferred: the retry cap is left for a later change'])), asThread = accepting3(deferredGap, no);
  t('DS-2073 and a try whose body is quoted as its feedback', j([settledIn(asThread, AC3), asThread?.fix?.gate_verdicts ?? null]), j([['feedback', null, [AC3], true, true], null]));
  let asked = 0;
  accepting3(ownThree, { accepted: () => { asked++; return []; } });
  t('DS-2073 the acceptances are not read where no quoted body lists a gap', asked, 0);
  // A body of markers and headings alone has nothing to quote.
  const empties = [callOf(run([FINDING], [mine, bare(BOT)])), verdictCall([bare(BOT)]), passedCall([UNCLEAN('p2=1')], [bare(BOT)])];
  t('DS-2073 AC5 an empty body stays with the person, on each gate', j(empties.map((c) => [c?.call, c?.why?.includes(`${BOT}'s review at the head lists nothing a fix worker may take`)])), j(Array(3).fill(['stuck', true])));
  const quotedOnce = callOf(run([FINDING], [mine, tabled(BOT)], { t: tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'feedback' }] }), fb: { late: [lateP1] } }));
  t('DS-2073 a counted review quoted at this head already does not keep a late P1 from its try', j([quotedOnce?.call, quotedOnce?.fix?.kind]), j(['requeue', 'instruction']));
  const noGate = callOf(drive(snap([[tk(), pr([ok('tests')])]], cfg), { feedback: { decision: null, head: HEAD, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: [ownMixed] } } } } }, ...ownOf(ownMixed) } }));
  t('DS-2073 AC8 with no red review gate a try carries no verdict body, and leaves the P2 out as before', j([noGate?.fix?.gate_verdicts ?? null, holds(noGate, 'drops the row')]), j([null, ['requeue', 'review', true, true]]));

  // AC4: the approval itself gets no worker once the protected-files try has judged the files.
  const judged = tk({ fix_tries: [{ try: 1, head: HEAD, kind: 'protected', paths: ['db/schema.sql'] }] });
  t('DS-2011 AC4 a line asking an approval for protected files sends no worker for the approval', applied(run([PROTECTED], [mine], { t: judged })).length, 0);
  t('DS-2011 AC4 and the one try that drops unneeded files stays', callOf(run([PROTECTED], [mine]))?.fix?.kind, 'protected');
  const UNKNOWN = 'The gate failed: see the log';
  t('DS-2011 AC6 a line desk does not recognise, over a clean verdict, sends nothing', applied(run([UNKNOWN], [mine, cleanOne])).length, 0);

  // Gaps alone are the person's without autopilot-judgement, on every kind of review gate.
  const theirGaps = (c) => [c?.call, c?.fix ?? null, c?.why?.includes('leaves only requirement gaps, which are yours to settle') ?? false, c?.why?.includes('src/b.ts:2 lacks it') ?? false];
  const gapCalls = [callOf(run([GAPS], [mine, gapReview], no)), callOf(run([NAMED], [mine, gapReview], no)), callOf(run([UNKNOWN], [mine, gapReview], no)), verdictCall([mine, gapReview], no), outside([gapReview], 'no')];
  t('DS-2076 AC1 without autopilot-judgement gaps alone go to the person, named, on every kind of review gate', j(gapCalls.map(theirGaps)), j(Array(5).fill(['stuck', null, true, true])));
  t('DS-2076 AC1 nor do changes requested beside them send a worker', j([callOf(run([GAPS], [mine, gapReview], { ...no, fb: { decision: 'CHANGES_REQUESTED' } })), outside([{ ...gapReview, state: 'CHANGES_REQUESTED' }], 'no')].map((c) => c?.call)), j(['stuck', 'stuck']));
  const gapsBeside = [outside([deferredIn(gapReview)], 'no'), verdictCall([mine, deferredIn(gapReview)], no)];
  t('DS-2076 AC1 a deferral beside them still goes, its briefings leaving every gap to the person',
    j(gapsBeside.map((c) => [c?.fix?.kind, c?.fix?.person_gaps?.length, ...[briefOf(c), cloudFixMsg({ pr: 697, branch: 'b', fix: c?.fix ?? {} })].map((b) => b.includes('every requirement gap the review lists, counts or states is only the person\'s to settle')), fixTask(tk({ fix: c?.fix ?? {} })).includes('change nothing for a requirement gap')])), j(Array(2).fill(['feedback', 2, true, true, true])));
  t('DS-2076 AC1 with it, they still go to a worker', j([outside([gapReview], 'yes'), verdictCall([mine, gapReview]), callOf(run([UNKNOWN], [mine, gapReview]))].map((c) => c?.call)), j(Array(3).fill('requeue')));

  // An approval gate's open verdict gets its try whatever the line says or asks.
  const ASKS = [UNKNOWN, PROTECTED];
  t('DS-2076 AC2 an approval gate whose line is not recognised, or asks an approval, sends a finding, a deferral or a gap to a try quoting it',
    j(ASKS.flatMap((line) => [[theirs, 'names the wrong row'], [deferring, 'the retry cap is left'], [gapReview, 'src/b.ts:2 lacks it']].map(([r, said]) => holds(callOf(run([line], [mine, r], { t: judged })), said).slice(0, 4)))),
    j(ASKS.flatMap(() => ['review', 'feedback', 'review'].map((kind) => ['requeue', kind, true, false]))));
  t('DS-2076 AC2 one from an account that gate does not read sends none', applied(run([UNKNOWN], [mine, theirs], { more: { gateReviewers: 'other-bot' } })).length, 0);
  t('DS-2076 AC5 a line that only asks an approval, over a clean verdict, sends no worker', applied(run([PROTECTED], [mine, cleanOne], { t: judged })).length, 0);

  // Several red gates. An open verdict on one is worked whatever the others wait on.
  const OUT = 'PullBot review', OTHER = 'other-bot', deferringOther = { ...deferring, id: 'R-other', author: { login: OTHER } };
  const several = (reviews, o = {}) => drive(snap([[o.t ?? tk(), pr([ok('tests'), { ...red(GATE, '9'), errors: [`No review from ${OTHER} at ${HEAD.slice(0, 9)} yet.`] }, red(OUT, '8')])]], { ...cfg, gate: { required: ['tests', GATE, OUT], advisory: [] }, stateChecks: [{ name: GATE, kind: 'approval' }, { name: OUT, kind: 'external', login: BOT }], ...o.more }), {
    feedback: { decision: null, head: HEAD, verdict: null, review: null, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } } } },
    reads: () => reads({ ctx: { required: ['tests', GATE, OUT], stateChecks: [{ name: GATE, kind: 'approval' }, { name: OUT, kind: 'external', login: BOT }] }, reads: { comments: () => [] } }) });
  t('DS-2076 AC4 with one gate waiting on its reviewer, the other\'s open verdict gets its try', j(holds(callOf(several([deferringOther])), 'the retry cap is left')), j(['requeue', 'feedback', true, false]));
  const personsOther = { ...persons, id: 'R-persons', author: { login: OTHER } };
  const waits = several([personsOther]);
  t('DS-2076 AC4 and what only the person settles there is put to them, the wait still reported', j([callOf(waits)?.call, callOf(waits)?.why?.includes('only the person can settle it'), waits.some((a) => a.type === 'external-wait' && a.login === BOT)]), j(['stuck', true, true]));
  t('DS-2076 AC4 with one gate left to the person, the other\'s open verdict gets its try',
    j([callOf(several([cleanOne, deferringOther])), callOf(several([deferring, personsOther]))].map((c) => [c?.call, c?.fix?.kind])), j([['requeue', 'feedback'], ['requeue', 'feedback']]));
  const bothOpen = callOf(several([theirs, deferringOther]));
  t('DS-2076 AC4 a try quotes every open verdict those gates read', j(holds(bothOpen, 'names the wrong row', 'the retry cap is left')), j(['requeue', 'feedback', true, false]));
  const pair = (reviews, lines, o = {}) => verdictCall(reviews, { gateReviewers: null, checks: [{ ...red(GATE, '9'), errors: [lines[0]] }, { ...red(SECOND, '8'), errors: [lines[1]] }], stateChecks: [{ name: GATE, kind: 'approval' }, { name: SECOND, kind: 'approval' }], ...o });
  const byName = (login) => `No review from ${login} at ${HEAD.slice(0, 9)} yet.`;
  t('DS-2076 AC4 two approval gates: the person\'s gap on the first does not hold back the finding on the second, and both are quoted',
    j(holds(pair([personsOther, theirs], [byName(OTHER), byName(BOT)]), 'only the person can settle it', 'names the wrong row')), j(['requeue', 'review', true, false]));
  const itemSpent = tk({ fix_tries: [...spentTries.fix_tries.slice(0, 2), spentTries.fix_tries.at(-1)] }), otherP2 = { ...theirs, id: 'R-p2', author: { login: OTHER }, submittedAt: '2026-12-27T01:30:00Z' };
  t('DS-2076 AC4 nor does a counted gate whose finding has had its tries', j(holds(pair([otherP2, theirP1], [P1_LINE, byName(OTHER)], { t: itemSpent }), 'names the wrong row')), j(['requeue', 'review', true, false]));

  // A red check only a person clears beside the review gate holds back no try for its verdict.
  const besideRun = (extra, reviews, { t: tt = tk(), line = FINDING, more = {}, kinds = [], ctx: over = {} } = {}) => {
    const stateChecks = [...cfg.stateChecks, ...kinds], required = ['tests', GATE, ...extra.map((x) => x.name)];
    return drive(snap([[tt, pr([ok('tests'), { ...red(GATE, '9'), errors: [line] }, ...extra])]], { ...cfg, gate: { required, advisory: [] }, stateChecks, ...more }), {
      feedback: { decision: null, head: HEAD, verdict: HEAD, review: null, resolve: [], left: [], late: [], payload: { data: { repository: { pullRequest: { headRefOid: HEAD, reviews: { nodes: reviews } } } } } },
      reads: () => reads({ ctx: { required, stateChecks, ...over } }) });
  };
  const IMAGE = 'Flows image missing', image = red(IMAGE, '7'), TITLE = 'PR title';
  const besideOf = (c) => [c?.call, c?.fix?.kind, c?.left?.act, c?.fix?.not_mine?.map((x) => x.name)];
  const operatorBeside = callOf(besideRun([image], [mine, theirs]));
  t('DS-2076 AC6 beside a check only a person clears, the finding still goes to a fix try, which carries that check for the person',
    j([...besideOf(operatorBeside), operatorBeside?.left?.why?.includes('ensure-flows-image.sh')]), j(['requeue', 'review', 'checks', [IMAGE], true]));
  t('DS-2076 AC6 on each line a gate may give, a deferral too',
    j([UNKNOWN, PROTECTED, NAMED].map((line) => besideOf(callOf(besideRun([image], [mine, deferring], { line, t: judged }))))), j(Array(3).fill(['requeue', 'feedback', 'checks', [IMAGE]])));
  t('DS-2076 AC6 its briefings say to leave that check red', j([briefOf(operatorBeside), cloudFixMsg({ pr: 697, branch: 'b', fix: operatorBeside?.fix ?? {} })].map((b) => b.includes(`- ${IMAGE} is red too, and it is not yours to fix: `))), j([true, true]));
  const titleBeside = callOf(besideRun([red(TITLE, '6')], [mine, theirs], { kinds: [{ name: TITLE, kind: null }] }));
  t('DS-2076 AC6 the same beside a check that reads the PR\'s state', j([...besideOf(titleBeside), titleBeside?.left?.why?.includes(`red on "${TITLE}"`)]), j(['requeue', 'review', 'checks', [TITLE], true]));
  // A gate whose line also wants a ticket key in the title leaves the person the key, and its verdict, or another gate's, a worker.
  const KEY = "No Jira key found. Add one, or apply the 'no-jira' label", KEY_GATE = 'Title review';
  const keyAlone = callOf(besideRun([], [mine, deferring], { line: KEY }));
  t('DS-2076 AC2 so does an approval gate whose line wants a ticket key in the title, the key left to the person', j([...besideOf(keyAlone), keyAlone?.left?.waiver, holds(keyAlone, 'the retry cap is left', `- ${GATE} is red too, and it is not yours to fix: it also wants a ticket key`)[2]]), j(['requeue', 'feedback', 'checks', [GATE], [GATE], true]));
  const keyBeside = callOf(besideRun([{ ...red(KEY_GATE, '5'), errors: [KEY] }], [mine, theirs], { kinds: [{ name: KEY_GATE, kind: 'external', login: 'other-bot' }] }));
  t('DS-2076 AC4 and one beside it does not hold back the other gate\'s verdict', j([...besideOf(keyBeside), keyBeside?.left?.waiver]), j(['requeue', 'review', 'checks', [KEY_GATE], [KEY_GATE]]));
  t('DS-2076 AC2 with a clean verdict that key is the person\'s, and no try goes', j([callOf(besideRun([], [mine, cleanOne], { line: KEY }))].map((c) => [c?.call, c?.act, c?.waiver])), j([['stuck', 'checks', [GATE]]]));
  t('DS-2076 AC6 with a clean verdict that check is the person\'s as before, and no try goes', j([callOf(besideRun([image], [mine, cleanOne], { line: UNKNOWN }))].map((c) => [c?.call, c?.act, c?.fix ?? null])), j([['stuck', 'checks', null]]));
  t('DS-2076 AC6 with gaps the person settles no try goes either', callOf(besideRun([image], [mine, gapReview], { more: { judgement: 'no' } }))?.call, 'stuck');
  t('DS-2076 AC6 a try with nothing else red carries none', j([callOf(run([FINDING], [mine, theirs]))].map((c) => [c?.left ?? null, c?.fix?.not_mine ?? null])), j([[null, null]]));
}

{
  const { asked, uncoded } = actCodes();
  t('every call above that puts a PR to the person carries an act code the unblock map knows', JSON.stringify([asked > 0, uncoded]), JSON.stringify([true, []]));
}

if (fails) { console.log(`${fails} failure(s)`); process.exit(1); }
console.log('all passed');
