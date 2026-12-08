// suite: pass phase: unblock (a ticket whose blocker's code is on another running batch's base moves there)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideBaseMoves, unblockModes, outsideWaits, moveCommand, BASE_MOVE } from '../desk/bin/pass/unblock.mjs';
import { anyRule } from '../desk/bin/pass/reconcile.mjs';
import { HELD_PREFIX, IDLE_RECHECK_MS } from '../desk/bin/batch-state.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const at = (ms = 0) => new Date(NOW + ms).toISOString();
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const modes = (master, row) => unblockModes((id) => (id === 'auto-unblock' ? master : id === BASE_MOVE ? row : null));
const HEAD = 'a'.repeat(40);
const held = (key, by, more = {}) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: blocked by ${by}` }, held_by: by, held_outside: by, ...more });
const built = (key, after, more = {}) => ({ key, state: 'done', branch: `feat/${key}`, result: { pr: '41' }, merge_after: after,
  pr_status: { state: 'OPEN', head: HEAD, base: 'main', branch: `feat/${key}`, author: 'desk-bot' }, ...more });
const rec = (blocker, more = {}) => ({ blockers: [{ key: blocker, category: 'indeterminate', type: 'Story', ...more }] });
const snap = (tickets, triage, more = {}) => ({ tickets, triage, defaultBranch: 'main', repoDefault: 'main', modes: modes('on'), now: NOW, dry: false,
  logins: 'desk-bot', queueBin: '/bin/queue.mjs', batch: null, ...more });

const RUNNING = [{ name: 'DS-691', base: 'feat/DS-691' }, { name: null, base: 'main' }];
const READS = { unpromoted: { branch: 'feat/DS-691', pr: null, state: 'none' }, running: RUNNING, transfer: { ok: true, out: 'moved' } };
function run(s, answers = {}) {
  const handlers = Object.fromEntries([...Object.keys(READS), 'set', 'report', 'epic-line'].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'base moves', snapshot: () => s, decide: decideBaseMoves, handlers, report });
  return { actions, of: (type) => actions.filter((a) => a.type === type), report };
}

// ---- modes ----
t('unset is off', anyRule(unblockModes(() => null)), false);
t('the master caps the rule', modes('shadow', 'on')[BASE_MOVE], 'shadow');
t('the rule row can hold itself below the master', modes('on', 'off')[BASE_MOVE], 'off');
t('the rule is on under an on master when unset', modes('on', null)[BASE_MOVE], 'on');
{
  const r = run(snap(byKey(held('DS-704', 'DS-700')), { 'DS-704': rec('DS-700') }, { modes: modes('off') }));
  t('off reads nothing', r.actions.length, 0);
}

// ---- AC1 a clean held ticket moves ----
{
  const s = snap(byKey(held('DS-704', 'DS-700')), { 'DS-704': rec('DS-700') });
  const r = run(s);
  t('AC1 it asks where the blocker merged, against this base', j(r.of('unpromoted').map((a) => [a.key, a.into])), j([['DS-700', 'main']]));
  t('AC1 it moves into the batch running on that branch', j(r.of('transfer').map((a) => [a.key, a.to, a.retarget])), j([['DS-704', 'DS-691', false]]));
  t('AC1 and says so', r.of('epic-line')[0]?.line, 'base move: DS-704: DS-700, which holds it, merged into feat/DS-691, the base of batch DS-691, and is not on main: moved');
  t('AC1 the read is stamped', JSON.parse(r.of('set')[0].fields[0].replace(/^base_move=/, '')).branch, 'feat/DS-691');
  t('AC1 no other batch on that branch: nothing moves', run(s, { running: [{ name: null, base: 'main' }] }).of('transfer').length, 0);
  t('AC1 a branch already promoted into this base: nothing moves', run(s, { unpromoted: { branch: 'feat/DS-691', pr: 9, state: 'merged' } }).of('transfer').length, 0);
  t('AC1 a blocker merged nowhere else: nothing moves', run(s, { unpromoted: null }).of('transfer').length, 0);
  // A feature base syncs from the default branch, so a blocker merged there reaches it with no move, and
  // an epic child never leaves its feature batch for the standing one.
  const feature = run(snap(s.tickets, s.triage, { defaultBranch: 'feat/E-1' }), { unpromoted: { branch: 'main', state: 'none' }, running: [{ name: null, base: 'main' }] });
  t('a blocker on the default branch moves nothing out of a feature batch', j([feature.of('transfer').length, feature.of('epic-line').length]), j([0, 0]));
  // Nor does a blocker on another batch's base move a child of the batch's own epic, or hand it on: it
  // stays in its feature batch, and the report names the move it skipped (DS-1138 Decisions 2026-12-08).
  const child = run(snap(s.tickets, { 'DS-704': { ...rec('DS-700'), epic: { key: 'E-1' } } }, { defaultBranch: 'feat/E-1', epic: 'E-1' }));
  t('a child of this feature batch\'s epic is neither moved nor handed on', j([child.of('transfer').length, child.of('report').length]), j([0, 0]));
  t('the report names the move it skipped for an epic child', child.of('epic-line')[0]?.line,
    'base move: DS-704: DS-700, which holds it, merged into feat/DS-691, the base of batch DS-691, and is not on feat/E-1, but it is a child of this batch\'s epic E-1, so it stays here');
  const childPr = run(snap(byKey(built('DS-705', 'DS-700')), { 'DS-705': { ...rec('DS-700'), epic: { key: 'E-1' } } }, { defaultBranch: 'feat/E-1', epic: 'E-1' }));
  t('an epic child with a PR is named, not retargeted', j([childPr.of('transfer').length, childPr.of('epic-line').length]), j([0, 1]));
  const childShadow = run(snap(s.tickets, { 'DS-704': { ...rec('DS-700'), epic: { key: 'E-1' } } }, { defaultBranch: 'feat/E-1', epic: 'E-1', modes: modes('shadow') }));
  t('shadow names a skipped epic-child move the same way', childShadow.of('epic-line')[0]?.line.endsWith('so it stays here'), true);
  const nowhere = run(snap(s.tickets, { 'DS-704': { ...rec('DS-700'), epic: { key: 'E-1' } } }, { defaultBranch: 'feat/E-1', epic: 'E-1' }), { unpromoted: null });
  t('an epic child whose blocker is on no other base is not named', nowhere.of('epic-line').length, 0);
  const other = run(snap(s.tickets, { 'DS-704': { ...rec('DS-700'), epic: { key: 'E-2' } } }, { defaultBranch: 'feat/E-1', epic: 'E-1' }));
  t('a ticket of another epic in a feature batch still moves', other.of('transfer').length, 1);
  // A condition hold the person set stays here: a move would drop it.
  const until = run(snap(byKey(held('DS-704', 'DS-700', { held_until: 'DS-650 merged', held_reason: 'r' })), s.triage));
  t('a ticket under a hold --until condition is not moved', until.of('transfer').length, 0);
}

// ---- blockers on two other bases: no one batch has them all, so nothing moves ----
{
  const two = { blockers: [{ key: 'DS-700', category: 'indeterminate', type: 'Story' }, { key: 'DS-701', category: 'indeterminate', type: 'Story' }] };
  const on = (a, b) => ({ unpromoted: (x) => ({ branch: x.key === 'DS-700' ? a : b, state: 'none' }), running: [...RUNNING, { name: 'DS-692', base: 'feat/DS-692' }] });
  const s = snap(byKey(built('DS-705', 'DS-700|DS-701')), { 'DS-705': two });
  t('its PR\'s blockers on two other bases: it is not moved', run(s, on('feat/DS-691', 'feat/DS-692')).of('transfer').length, 0);
  t('both on one other base: it moves there', j(run(s, on('feat/DS-691', 'feat/DS-691')).of('transfer').map((a) => a.to)), j(['DS-691']));
}

// ---- AC1 a built ticket's PR goes with it, retargeted ----
{
  const s = snap(byKey(built('DS-705', 'DS-700')), { 'DS-705': rec('DS-700') });
  const r = run(s);
  t('AC1 a built ticket moves with --retarget', j(r.of('transfer').map((a) => [a.key, a.to, a.retarget])), j([['DS-705', 'DS-691', true]]));
  t('AC1 a closed PR is no wait of its PR', outsideWaits(built('DS-705', 'DS-700', { pr_status: { state: 'CLOSED' } }), rec('DS-700'), {}).length, 0);
}

// ---- AC2 a move the transfer refuses is handed on with the exact command ----
{
  const s = snap(byKey(built('DS-705', 'DS-700')), { 'DS-705': rec('DS-700') }, { batch: 'DS-1100' });
  const dirty = 'DS-705 not moved with its PR: its worktree /w/DS-705 holds work origin does not have (uncommitted or untracked files: a.mjs). Nothing was moved';
  const r = run(s, { transfer: { ok: false, out: dirty } });
  const line = r.of('report')[0];
  t('AC2 handed on under WAITING ON YOU, as a step', j([line?.list, line?.cause]), j(['waiting', 'step']));
  t('AC2 naming why', line?.line.includes('holds work origin does not have (uncommitted or untracked files: a.mjs)'), true);
  t('AC2 with the exact transfer command', line?.line.endsWith('then run node /bin/queue.mjs --batch DS-1100 transfer DS-705 DS-691 --retarget'), true);
  // A head carrying its feature base's own commits is refused by the transfer (queue.mjs carriedFrom), so
  // it is handed on the same way, with the rebase note, never retargeted.
  const carried = 'PR #41\'s head aaaaaaaaa carries 3 commit(s) of feat/E-1 that feat/DS-691 lacks, which would join its diff there: rebase it onto feat/DS-691 first, so its base was not changed. Nothing was moved';
  const c = run(s, { transfer: { ok: false, out: carried } }).of('report')[0];
  t('AC2 a head carrying its feature base\'s commits is handed on with the rebase note and the command',
    j([c?.cause, c?.line.includes('rebase it onto feat/DS-691 first'), c?.line.endsWith('then run node /bin/queue.mjs --batch DS-1100 transfer DS-705 DS-691 --retarget')]), j(['step', true, true]));
  t('AC2 the command as moveCommand words it', moveCommand('/q.mjs', null, 'X-1', null, false), 'node /q.mjs transfer X-1 standing');
}

// ---- AC3 a PR desk did not open is left alone ----
{
  const theirs = built('DS-706', 'DS-700', { pr_status: { state: 'OPEN', head: HEAD, base: 'main', branch: 'feat/DS-706', author: 'someone' } });
  const r = run(snap(byKey(theirs), { 'DS-706': rec('DS-700') }));
  t('AC3 a PR by another account is not moved', r.of('transfer').length, 0);
  t('AC3 and the report says it is left alone', r.of('epic-line')[0]?.line.endsWith('PR #41 was opened by someone, not by desk-bot, so it is left alone'), true);
  const adopted = run(snap(byKey(built('DS-707', 'DS-700', { adopted: true })), { 'DS-707': rec('DS-700') }));
  t('AC3 an adopted PR is not moved', j([adopted.of('transfer').length, adopted.of('epic-line')[0]?.line.includes('was adopted, not opened by desk')]), j([0, true]));
  const branch = run(snap(byKey(built('DS-708', 'DS-700', { branch: 'feat/other' })), { 'DS-708': rec('DS-700') }));
  t('AC3 a PR on another branch is not moved', branch.of('transfer').length, 0);
}

// ---- what waits, and what does not ----
{
  t('a blocker the triage record does not link is no wait', outsideWaits(held('A-1', 'A-2'), { blockers: [] }, {}).length, 0);
  t('a blocker in this batch is no outside wait', outsideWaits(held('A-1', 'A-2'), rec('A-2'), { 'A-2': { key: 'A-2' } }).length, 0);
  t('an epic blocker lands only through its epic PR', outsideWaits(held('A-1', 'A-2'), rec('A-2', { type: 'Epic' }), {}).length, 0);
  t('one closed without landing is no wait', outsideWaits(held('A-1', 'A-2'), rec('A-2', { category: 'done', resolution: "Won't Do" }), {}).length, 0);
  t('a ticket a session claimed is left to it', outsideWaits(held('A-1', 'A-2', { park: { question: `${HELD_PREFIX}: x`, claim: { session: 's' } } }), rec('A-2'), {}).length, 0);
  const released = held('A-1', 'A-3', { held_outside: 'A-2|A-3' });
  t('a blocker released from its holds is no wait, though held_outside keeps it', j(outsideWaits(released, { blockers: [{ key: 'A-2', type: 'Story' }, { key: 'A-3', type: 'Story' }] }, {})), j(['A-3']));
  t('a running ticket is left',outsideWaits({ key: 'A-1', state: 'running', held_outside: 'A-2' }, rec('A-2'), {}).length, 0);
}

// ---- shadow, dry run, and the read interval ----
{
  const tickets = byKey(held('DS-704', 'DS-700'));
  const sh = run(snap(tickets, { 'DS-704': rec('DS-700') }, { modes: modes('shadow') }));
  t('shadow moves nothing', sh.of('transfer').length, 0);
  t('shadow says the exact move it would make', sh.of('epic-line')[0]?.line, 'base move (shadow): DS-704: DS-700, which holds it, merged into feat/DS-691, the base of batch DS-691, and is not on main: would run node /bin/queue.mjs transfer DS-704 DS-691');
  const dry = run(snap(tickets, { 'DS-704': rec('DS-700') }, { dry: true }));
  t('a dry run moves and records nothing', j([dry.of('transfer').length, dry.of('set').length]), j([0, 0]));
  const recent = byKey(held('DS-704', 'DS-700', { base_move: { read: at(-60000), waits: ['DS-700'], blocker: 'DS-700', branch: 'feat/DS-691' } }));
  const kept = run(snap(recent, { 'DS-704': rec('DS-700') }));
  t('within the interval GitHub is not asked again', kept.of('unpromoted').length, 0);
  t('and the move it found is still made', kept.of('transfer').length, 1);
  t('the read records the blockers it covered', JSON.parse(run(snap(byKey(held('DS-704', 'DS-700')), { 'DS-704': rec('DS-700') })).of('set')[0].fields[0].replace(/^base_move=/, '')).waits.join(), 'DS-700');
  // A blocker added within the interval on another base: the kept move no longer holds, so all are read again.
  const added = byKey(held('DS-704', 'DS-700|DS-701', { held_outside: 'DS-700|DS-701', base_move: { read: at(-60000), waits: ['DS-700'], blocker: 'DS-700', branch: 'feat/DS-691' } }));
  const split = run(snap(added, { 'DS-704': { blockers: [...rec('DS-700').blockers, ...rec('DS-701').blockers] } }),
    { unpromoted: (a) => ({ branch: a.key === 'DS-700' ? 'feat/DS-691' : 'feat/DS-999', state: 'none' }) });
  t('a blocker added within the interval is read, not the kept move reused', split.of('unpromoted').length, 2);
  t('and with the blockers now on two bases nothing moves', split.of('transfer').length, 0);
  t('a read from before waits were recorded is read again', run(snap(byKey(held('DS-704', 'DS-700', { base_move: { read: at(-60000), blocker: 'DS-700', branch: 'feat/DS-691' } })), { 'DS-704': rec('DS-700') })).of('unpromoted').length, 1);
  const none = byKey(held('DS-704', 'DS-700', { base_move: { read: at(-60000), waits: ['DS-700'] } }));
  t('a read that found nothing stands within the interval', run(snap(none, { 'DS-704': rec('DS-700') })).actions.length, 0);
  const stale = byKey(held('DS-704', 'DS-700', { base_move: { read: at(-IDLE_RECHECK_MS - 1) } }));
  t('past the interval it is read again', run(snap(stale, { 'DS-704': rec('DS-700') })).of('unpromoted').length, 1);
  const two = byKey(held('DS-704', 'DS-700'), held('DS-709', 'DS-700'));
  t('a blocker is asked once a pass however many wait on it', run(snap(two, { 'DS-704': rec('DS-700'), 'DS-709': rec('DS-700') })).of('unpromoted').length, 1);
}

const quiet = withNoIo(() => run(snap(byKey(held('DS-704', 'DS-700')), { 'DS-704': rec('DS-700') })).of('transfer').length);
t('the decision does no IO', j([quiet.out, quiet.threw, quiet.calls]), j([1, null, []]));

process.exit(fails ? 1 : 0);
