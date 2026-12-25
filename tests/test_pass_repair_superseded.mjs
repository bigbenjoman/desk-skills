// suite: pass phase: red-base repairs another PR made needless (closed and recorded done by it, no worker)
// layer: L1
// covers: desk/bin/pass/repair-superseded.mjs
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideSupersededRepairs, repairCandidate, greenRead } from '../desk/bin/pass/repair-superseded.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const isRepair = (k) => k.startsWith('base-red-main');
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const snap = (tickets, more = {}) => ({ tickets: byKey(...tickets), isRepair, base: 'main', dry: false, ...more });
// The runner with stub handlers: each action answers from `answers` (a value, or a function of it).
function drive(s, answers = {}) {
  const READS = { superseded: null, 'push-fix': null, 'own-fix': (a) => !!s.tickets[a.key].worktree, 'pr-close': { ok: true, out: '' }, 'pr-state': null, 'flaky-ticket': undefined, 'flaky-pr': { ok: true }, merged: true, write: true, 'drop-worktree': 'its worktree was removed', report: undefined };
  const handlers = Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  return runSteps({ name: 'repairs', snapshot: () => s, decide: decideSupersededRepairs, handlers, report: { failed: [] } });
}
const of = (as, type) => as.filter((a) => a.type === type);
const lines = (as) => of(as, 'report').map((a) => a.line);
const c0 = (x) => repairCandidate(x, isRepair);
const FIXED = { why: 'on-base', by: { pr: 3561, at: '2026-11-23T09:00:00Z' } };

// The live case: a repair in draft on PR #3560 while main stayed red, whose fix another author merged in #3561.
const draft = { key: 'base-red-main-20261123080000', state: 'done', result: { pr: 3560 }, pr_status: { pr: 3560, state: 'OPEN' }, branch: 'fix/base-red', worktree: '/w/r' };
{
  const as = drive(snap([draft]), { superseded: FIXED });
  const close = of(as, 'pr-close')[0];
  t('a repair whose changes are on the base has its PR closed unmerged, the comment naming the PR that fixed it',
    `${close?.pr} ${/its changes are all on main already, and PR #3561 fixed main, so it has nothing left to do\. Its fix landed in #3561\./.test(close?.comment ?? '')}`, '3560 true');
  const fields = of(as, 'write')[0]?.fields ?? [];
  t('it is recorded done by that PR: done_by, its merge as merged_at, and its own PR off result.pr',
    j(['state=done', 'result.pr=null', 'merged_at=2026-11-23T09:00:00Z', 'done_by={"pr":3561,"why":"it fixed the red main this repair was for"}'].map((f) => fields.includes(f))), '[true,true,true,true]');
  t('a pending fix try, a park and a handoff are cleared, so no worker is spawned on it', ['fix=null', 'park=null', 'handoff=null', 'resume=null'].every((f) => fields.includes(f)), true);
  t('with no base tip read, no closed_tip is kept', fields.some((f) => f.startsWith('closed_tip=')), false);
  const tipped = of(drive(snap([draft]), { superseded: { ...FIXED, tip: 'c'.repeat(40) } }), 'write')[0]?.fields ?? [];
  t('the base tip it was closed on is kept as closed_tip, so a red failing on its fix can be told from one carried from below it',
    tipped.includes(`closed_tip=${'c'.repeat(40)}`), true);
  t('its worktree is removed and the line says so', `${of(as, 'drop-worktree').length} ${lines(as)[0]}`,
    '1 base-red-main-20261123080000: its changes are all on main already (PR #3561 fixed main): PR #3560 closed unmerged, recorded done by #3561, no worker spawned; its worktree was removed');
}
{
  const queued = { key: 'base-red-main', state: 'triaged', added_at: 'x' };
  const as = drive(snap([queued]), { superseded: { why: 'green', by: { pr: 77, at: 'a' }, sha: 'abcdef0123456789' } });
  t('a repair not yet spawned, the base green since it was admitted, closes no PR and is done by the fixing PR',
    `${of(as, 'pr-close').length} ${lines(as)[0]}`, '0 base-red-main: main has gone green since it began, at abcdef012345 (PR #77 fixed main): recorded done by #77, no worker spawned; its worktree was removed');
}
{
  const as = drive(snap([draft]), { superseded: { why: 'green', by: null } });
  const fields = of(as, 'write')[0]?.fields ?? [];
  t('with no PR to name, it is done with its own PR kept, closed, and no done_by, so a later red admits a repair afresh',
    j([fields.some((f) => f.startsWith('done_by')), fields.includes('result.pr=null'), fields.includes('state=done')]), '[false,false,true]');
}
t('still needed (the read says so): nothing is done', j(drive(snap([draft])).map((a) => a.type)), '["superseded"]');
{
  const as = drive(snap([draft]), { superseded: FIXED, 'pr-close': { ok: false, out: 'HTTP 403' } });
  t('a close that fails records nothing and says the next pass tries again',
    `${of(as, 'write').length} ${/PR #3560 could not be closed \(HTTP 403\): left as it is; the next pass tries again/.test(lines(as)[0])}`, '0 true');
}
{
  // DS-1214: a person merged the repair's PR before the pass closed it; its status still read OPEN.
  const as = drive(snap([draft]), { superseded: { why: 'green', by: { pr: 3560, at: '2026-12-01T02:23:40Z' }, mark: 'abc' },
    'pr-close': { ok: false, out: '! Pull request #3560 can\'t be closed because it was already merged' }, 'pr-state': { state: 'MERGED', mergedAt: '2026-12-01T02:20:00Z' } });
  const fields = of(as, 'write')[0]?.fields ?? [];
  t('DS-1214 AC3 a hand-merged repair PR closes its item as done, its merge recorded, and asks nothing',
    j([fields.includes('state=done'), fields.includes('result.pr=3560'), fields.includes('pr_status.state=MERGED'), fields.some((f) => f.startsWith('closed_superseded')), of(as, 'merged')[0], lines(as).length, of(as, 'report')[0]?.list]),
    j([true, true, true, false, { type: 'merged', key: draft.key, pr: '3560', at: '2026-12-01T02:20:00Z' }, 1, 'done']));
  t('DS-1214 AC2 nothing closes or merges it again: done and merged, it is no candidate', c0({ ...draft, state: 'done', merged_at: '2026-12-01T02:20:00Z', pr_status: { pr: 3560, state: 'MERGED' } }), false);
}
{
  const as = drive(snap([draft]), { superseded: FIXED, 'pr-close': { ok: false, out: 'already closed' }, 'pr-state': { state: 'CLOSED', mergedAt: null } });
  t('DS-1214 a close refused on a PR someone closed meanwhile is recorded as the close it was for',
    `${of(as, 'write').length} ${of(as, 'merged').length} ${of(as, 'report')[0]?.list}`, '1 0 done');
  const open = drive(snap([draft]), { superseded: FIXED, 'pr-close': { ok: false, out: 'HTTP 403' }, 'pr-state': { state: 'OPEN', mergedAt: null } });
  t('DS-1214 a close refused on a PR still open waits as before', `${of(open, 'write').length} ${of(open, 'report')[0]?.list}`, '0 waiting');
}
t('a read that fails leaves it as it is and says why',
  /could not tell whether the red base it repairs is fixed elsewhere \(no history\): left as it is/.test(lines(drive(snap([draft]), { superseded: { error: 'no history' } }))[0]), true);
t('a dry run says what it would do and changes nothing',
  j(drive(snap([draft], { dry: true }), { superseded: FIXED }).map((a) => a.type)), '["superseded","report"]');

// #1532: a green that tested nothing, a requeue on the same green, and a fix left unpushed.
{
  const as = drive(snap([draft]), { superseded: { why: 'untested', words: 'main\'s last green run tested nothing for "tests"' } });
  t('#1532 AC2 main red only on passes that tested nothing: kept open, nothing closed or written, its line says so',
    `${of(as, 'pr-close').length}${of(as, 'write').length} ${lines(as)[0]}`, '00 base-red-main-20261123080000: kept open: main\'s last green run tested nothing for "tests"');
}
{
  const as = drive(snap([{ key: 'base-red-main', state: 'triaged', added_at: 'x' }]), { superseded: { why: 'green', by: null, mark: 'b9276a8' } });
  const fields = of(as, 'write')[0]?.fields ?? [];
  t('#1532 AC3 a repair closed on a green read writes that read as closed_green, and closed_superseded',
    j(['closed_green=b9276a8', 'closed_superseded=yes'].map((f) => fields.includes(f))), '[true,true]');
  const onBase = drive(snap([draft]), { superseded: FIXED });
  t('#1532 a repair closed on its changes being on the base writes no closed_green', (of(onBase, 'write')[0]?.fields ?? []).some((f) => f.startsWith('closed_green')), false);
}
{
  // The decider alone: what the push-fix step answers is stubbed; pushRepairFix (pass.mjs) runs in test_pass_spawns_recovery.sh.
  const left = { key: 'base-red-main-20261126175511', state: 'done', branch: 'fix/base-red-main-20261126175511', worktree: '/w/x', result: { pr: null, summary: 'its worker finished' } };
  const live = { repairKey: left.key };
  const as = drive(snap([left], live), { 'push-fix': { pr: '3813' } });
  t('#1532 AC4 a push-fix that reports a draft PR is said as done, and the repair is not read for a close',
    `${of(as, 'superseded').length} ${lines(as)[0]}`, '0 base-red-main-20261126175511: its worker left an unpushed fix while main is still red: pushed fix/base-red-main-20261126175511 and opened draft PR #3813');
  const refused = drive(snap([left], live), { 'push-fix': { why: 'config §3 git-push is "ask"' } });
  t('#1532 AC4 a push-fix that reports why it did not push is said and owed on its row, and nothing else is done',
    `${refused.map((a) => a.type).join()} ${of(refused, 'write')[0]?.fields.join()} ${/but the pass did not push it: config §3 git-push is "ask"/.test(lines(refused)[0])}`, 'push-fix,report,own-fix,write push_owed=yes true');
  t('DS-1943 AC1 with the base still red, a push owed stays owed while it waits, and is cleared once it goes or there is nothing to push',
    [{ why: 'x' }, { pr: '1' }, null].map((p) => of(drive(snap([{ ...left, push_owed: 'yes' }], live), { 'push-fix': p, 'own-fix': !!p }), 'write').map((a) => a.fields.join()).join('+')).join(), ',push_owed=null,push_owed=null');
  t('DS-1192 the unpushed fix is said with the cause push-fix gives (a §3 row is a grant), and with none it is the person\'s step',
    [{ why: 'x', cause: 'grant' }, { why: 'x', cause: 'rerun' }, { why: 'x' }].map((p) => of(drive(snap([left], live), { 'push-fix': p }), 'report')[0]?.cause).join(), 'grant,rerun,step');
  t('#1532 AC4 a push-fix with nothing of its own to push goes on to the read as before', j(drive(snap([{ ...left, state: 'failed' }], live), { 'own-fix': false }).map((a) => a.type)), '["push-fix","superseded","own-fix"]');
  t('#1532 AC4 with main not red, a handoff pending, or a dry run, no push-fix is asked',
    [snap([left]), snap([{ ...left, handoff: 'pending' }], live), snap([left], { ...live, dry: true })].map((s) => of(drive(s), 'push-fix').length).join(), '0,0,0');
  t('#1532 AC4 a repair of an earlier red spell, or one this step closed as needless, is never pushed',
    [snap([left], { repairKey: 'base-red-main-20261127090000' }), snap([{ ...left, closed_superseded: 'yes' }], live)].map((s) => of(drive(s), 'push-fix').length).join(), '0,0');
}
{
  const began = Date.parse('2026-11-26T17:55:11Z');
  const greenRec = { at: '2026-11-26T18:30:00Z', sha: 'b9276a8' };
  const red = { branch: 'main', checks: [{ name: 'tests' }], no_work: [{ name: 'tests', sha: 'b9276a8', url: null }] };
  t('#1532 AC2 greenRead: main red only on passes that tested nothing keeps it open, naming the check',
    greenRead({ red, greenRec, base: 'main', began }).untested, 'main\'s last green run tested nothing for "tests"');
  t('#1532 greenRead: a green read since the repair began is green, its mark the tip SHA it read',
    j(greenRead({ red: null, greenRec, base: 'main', began })), j({ green: true, at: Date.parse(greenRec.at), mark: 'b9276a8' }));
  t('#1532 AC3 greenRead: the read a requeued repair was closed on is not green again; a newer one is',
    [greenRead({ red: null, greenRec, base: 'main', began, closedGreen: 'b9276a8' }).green, greenRead({ red: null, greenRec: { ...greenRec, sha: 'c0ffee1' }, base: 'main', began, closedGreen: 'b9276a8' }).green].join(), 'false,true');
  t('#1532 greenRead: red on a failure, or green before it began, is not green; a record with no sha marks by its time',
    [greenRead({ red: { branch: 'main', checks: [{ name: 'tests' }] }, greenRec, base: 'main', began }).green, greenRead({ red: null, greenRec: { ...greenRec, at: '2026-11-26T17:00:00Z' }, base: 'main', began }).green, greenRead({ red: null, greenRec: { at: greenRec.at, sha: null }, base: 'main', began }).mark].join(), `false,false,${greenRec.at}`);
}

// A repair whose red run passed on a rerun is kept, to fix the flaky check.
{
  const flaky = { base: 'main', check: 'tests', run: '9', url: null, sha: 'abc', failed: 1, passed: 2 };
  const read = { superseded: { why: 'flaky', flaky } };
  const as = drive(snap([draft]), read);
  t('DS-1943 AC1 a base green only on a rerun: the repair is not closed, its row and ticket file say the check is flaky',
    `${as.map((a) => a.type).join()} ${of(as, 'write')[0]?.fields.join()}`, `superseded,write,flaky-ticket,report,flaky-pr,write flaky=${j(flaky)}`);
  t('DS-1943 AC3 the line names the check and the attempts that disagree', `${of(as, 'report')[0]?.list} ${lines(as)[0]}`,
    'recovered base-red-main-20261123080000: main went green on a rerun, not on a fix ("tests" is a flaky check on main: attempt 1 of run 9 failed and attempt 2 passed, both at commit abc): kept open to fix the check');
  t('DS-1943 AC3 its PR\'s body is given the words, and the row keeps which PR says so', `${of(as, 'flaky-pr')[0]?.pr} ${of(as, 'write')[1]?.fields.join()}`, `3560 flaky=${j({ ...flaky, pr: 3560 })}`);
  const noted = { ...draft, flaky: { ...flaky, pr: 3560 } };
  t('DS-1943 a repair whose PR says so already is left alone', j(drive(snap([noted]), { superseded: { why: 'flaky', flaky: noted.flaky } }).map((a) => a.type)), '["superseded"]');
  const denied = drive(snap([{ ...draft, flaky }]), { ...read, 'flaky-pr': { ok: false, denied: true, out: 'config §3 pr-edit is "ask"' } });
  t('DS-1943 a body it may not edit is said, as a grant to give, and nothing is recorded as noted', `${of(denied, 'write').length} ${of(denied, 'report')[0]?.cause} ${lines(denied)[0]}`,
    '0 grant base-red-main-20261123080000: PR #3560\'s body does not say its check is flaky yet (config §3 pr-edit is "ask")');
  t('DS-1943 a dry run keeps it and changes nothing', j(drive(snap([draft], { dry: true }), read).map((a) => a.type)), '["superseded","report"]');
  const left = { key: 'base-red-main-20261126175511', state: 'failed', branch: 'fix/x', flaky };
  const pushed = drive(snap([left]), { 'push-fix': { pr: '3813' } });
  t('DS-1943 AC1 a kept repair that left an unpushed fix has it pushed with the base green', lines(pushed)[0],
    'base-red-main-20261126175511: its worker left an unpushed fix while a check on main is still flaky: pushed fix/x and opened draft PR #3813');
  const done = { key: 'base-red-main-20261126175511', state: 'done', branch: 'fix/x', worktree: '/w/x', result: { pr: null } };
  const same = drive(snap([done]), { ...read, 'push-fix': { pr: '3813' } });
  t('DS-1943 AC1 one recorded done with its fix unpushed when the base went green on a rerun is kept and pushed in the same pass',
    `${same.map((a) => a.type).join()} ${of(same, 'write')[0]?.fields.join()}`, `superseded,write,flaky-ticket,report,push-fix,report flaky=${j(flaky)}`);
  const writes = (row, answers) => of(drive(snap([row]), answers), 'write').map((a) => a.fields.join()).filter((f) => f.startsWith('push_owed'));
  t('DS-1943 AC1 a push that waits, or a flake that could not be read, is owed on the row once, so a resting batch gets another pass',
    [writes(done, { ...read, 'push-fix': { why: 'x' } }), writes(done, { superseded: { error: 'x' } }), writes({ ...done, push_owed: 'yes' }, { superseded: { error: 'x' } })].map((w) => w.join('+')).join(), 'push_owed=yes,push_owed=yes,');
  // The pass reads main green or the driver's record stale (no repairKey) while the record is still there, so
  // the superseded read cannot tell yet: every answer that settles nothing leaves the push owed.
  const unsettled = [null, { why: 'untested', words: 'w' }, { error: 'x' }];
  t('DS-1943 AC1 a push owed is not cleared by a read that cannot tell yet, and one not owed before is owed from then on',
    [{ push_owed: 'yes' }, {}].map((o) => unsettled.map((superseded) => writes({ ...done, ...o }, { superseded }).join('+')).join()).join('|'), ',,|push_owed=yes,push_owed=yes,push_owed=yes');
  t('DS-1943 AC1 nor by a repair kept as flaky whose row could not be written',
    writes({ ...done, push_owed: 'yes' }, { ...read, write: false }).join('+'), '');
  t('DS-1943 it is cleared where there is no commit of its own to push, or the repair is running, has its PR or was closed as needless',
    [[{}, { 'own-fix': false }], [{ state: 'running' }], [{ result: { pr: 5 } }], [{ closed_superseded: 'yes' }]].map(([o, a]) => writes({ ...done, push_owed: 'yes', ...o }, a).join('+')).join(), Array(4).fill('push_owed=null').join());
  t('DS-1943 it is owed no longer once pushed, or once the read shows no flake',
    [writes({ ...done, flaky, push_owed: 'yes' }, { ...read, 'push-fix': { pr: '1' } }), writes({ ...done, push_owed: 'yes' }, { superseded: FIXED })].map((w) => w.join('+')).join(), 'push_owed=null,push_owed=null');
  for (const state of ['failed', 'done']) {
    const needless = drive(snap([{ ...done, state, flaky, push_refused: 'abc', push_owed: 'yes' }]), { superseded: { why: 'green', by: { pr: 77, at: 'a' }, mark: 'm' }, 'push-fix': { why: 'refused' } });
    t(`DS-1943 AC2 a ${state} kept repair whose push is refused is still closed by a later PR, nothing pushed`,
      `${of(needless, 'push-fix').length} ${/recorded done by #77/.test(lines(needless)[0])} ${of(needless, 'write').at(-1)?.fields.join()}`, '0 true push_owed=null');
  }
  t('DS-1943 with no flake shown, such a repair is left as it is, and one with no worktree is not read',
    [drive(snap([done]), { superseded: FIXED }), drive(snap([{ ...done, worktree: null }]), read)].map((as) => as.map((a) => a.type).join('+')).join(), 'superseded,own-fix');
  const closed = drive(snap([noted]), { superseded: { why: 'green', by: { pr: 77, at: 'a' }, mark: 'm' } });
  t('DS-1943 AC2 a kept repair a later PR made needless is closed naming it, its flaky record cleared',
    `${of(closed, 'pr-close').length} ${of(closed, 'write')[0]?.fields.includes('flaky=null')} ${/PR #77 fixed main/.test(lines(closed)[0])}`, '1 true true');
}

// Which repairs are read at all.
const c = (x) => repairCandidate(x, isRepair);
t('a running repair is left to its worker', c({ key: 'base-red-main', state: 'running' }), false);
t('a merged one, or one already done by another PR, is settled', [c({ key: 'base-red-main', state: 'done', merged_at: 'x', result: { pr: 1 } }), c({ key: 'base-red-main', state: 'parked', done_by: { pr: 2 } })].join(), 'false,false');
t('a done one with its PR closed is the red-base step\'s to admit afresh', c({ key: 'base-red-main', state: 'done', result: { pr: 1 }, pr_status: { pr: 1, state: 'CLOSED' } }), false);
t('a parked, queued or done-with-an-open-PR repair is read', [c({ key: 'base-red-main', state: 'parked' }), c({ key: 'base-red-main', state: 'queued' }), c(draft)].join(), 'true,true,true');
t('a ticket that is not a repair is never read', c({ key: 'ABC-1', state: 'parked' }), false);

console.log(fails ? `\n${fails} failed` : '\nall passed');
process.exit(fails ? 1 : 0);
