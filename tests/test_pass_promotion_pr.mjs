// suite: pass phase: the promotion PR, the epic PR, the promotion ledger and the epics read (the decisions)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decidePromotion, decideEpicReads, decideEpicPr, decideLedger, epicState, epicPending, promotionTitle, promotionOpens } from '../desk/bin/pass/promotion-pr.mjs';
import { ledgerHash } from '../desk/bin/ledger.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-11-18T12:00:00.000Z');
// The runner with stub handlers: each read answers from `answers` (a value, or a function of the action).
const TYPES = ['set', 'report', 'set-batch', 'base-line', 'out', 'open-draft-promotion', 'promotion-merge', 'feedback', 'verdict', 'ready', 'unready',
  'start-try', 'merger', 'driver-running', 'write-ledger', 'read-epics', 'epic-line', 'acceptance', 'seat-wait'];
function drive(decide, s, answers = {}) {
  const handlers = Object.fromEntries(TYPES.map((type) => [type, (a) => { const v = answers[type]; return typeof v === 'function' ? v(a) : v; }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'test', snapshot: () => s, decide, handlers, report });
  if (report.failed.length) { fails++; console.log(`FAIL an action with no handler: ${j(report.failed)}`); }
  return { actions, failed: report.failed };
}
const types = (as) => as.map((a) => a.type);
const lines = (as) => as.filter((a) => ['out', 'base-line', 'epic-line', 'report'].includes(a.type)).map((a) => a.line);

// ---- the promotion PR --------------------------------------------------------
const kid = (key, fields = {}) => ({ key, state: 'done', result: { pr: 10 }, ...fields });
const promo = (fields = {}) => ({
  promotion: null, tickets: { A: kid('A', { merged_at: '2026-11-18T10:00:00Z' }), B: { key: 'B', state: 'running' } },
  ready: true, featureMode: true, epicOn: false, epicDue: false, gateBusy: false, epic: 'DS-1', base: 'feat/x', source: 'main', dry: false, now: NOW, ...fields,
});
{
  const { actions } = drive(decidePromotion, promo());
  t('AC1 a feature batch\'s first pass with no promotion recorded opens one draft promotion PR', j(actions), j([{ type: 'open-draft-promotion', carry: {}, title: 'DS-1: promote feat/x to main' }]));
}
t('AC2 a promotion refused and recorded with a reason is not tried again', j(drive(decidePromotion, promo({ promotion: { pr: null, why: 'config §3 pr-open is "ask"' } })).actions), '[]');
t('a base worktree not ready, or owned by a fix worker, opens nothing', j(drive(decidePromotion, promo({ ready: false })).actions), '[]');
t('a dry run says what it would open', j(lines(drive(decidePromotion, promo({ dry: true })).actions)), j(['promotion PR (dry run): would open feat/x → main as a draft, titled "DS-1: promote feat/x to main"']));
t('a feature batch with no epic is titled Feature', promotionTitle(null, 'b', 'main', 2), 'Feature: promote b to main (slice 2)');
t('an open promotion PR is not read while the base gate runs', j(drive(decidePromotion, promo({ promotion: { pr: 5 }, gateBusy: true })).actions), '[]');
t('a promotion PR whose merge is recorded is not read again', j(drive(decidePromotion, promo({ promotion: { pr: 5, merged: [{ pr: 5 }] } })).actions), '[]');
t('an open promotion PR is read, and nothing follows', j(types(drive(decidePromotion, promo({ promotion: { pr: 5 } }), { 'promotion-merge': { state: 'OPEN' } }).actions)), '["promotion-merge"]');
t('an unreadable promotion PR waits for the next pass', j(types(drive(decidePromotion, promo({ promotion: { pr: 5 } }), { 'promotion-merge': null }).actions)), '["promotion-merge"]');
{
  const { actions } = drive(decidePromotion, promo({ promotion: { pr: 5, slice: 1 } }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z' } });
  const merged = [{ pr: 5, slice: 1, merged_at: '2026-11-18T11:00:00Z' }];
  t('a merged promotion PR with children to come opens the next slice, its gate reset', j(actions), j([
    { type: 'promotion-merge', pr: 5 },
    { type: 'base-line', line: 'promotion PR #5 (slice 1) merged into main' },
    { type: 'set-batch', fields: ['gate=null'] },
    { type: 'open-draft-promotion', carry: { slice: 2, since: '2026-11-18T11:00:00Z', merged }, title: 'DS-1: promote feat/x to main (slice 2)' },
  ]));
  const oid = 'f'.repeat(40);
  const withOid = drive(decidePromotion, promo({ promotion: { pr: 5, slice: 1 } }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z', mergeCommit: { oid } } });
  t('its merge commit is kept with the merge, where GitHub names one', j(withOid.actions.at(-1).carry.merged), j([{ ...merged[0], merge_commit: oid }]));
}
{
  const tickets = { A: kid('A', { merged_at: '2026-11-18T10:00:00Z' }) };
  const { actions } = drive(decidePromotion, promo({ tickets, promotion: { pr: 5 } }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z' } });
  t('the last promotion merging is recorded, and none opens after it', j(actions.slice(1)), j([{ type: 'set-batch', fields: [`promotion.merged=${j([{ pr: 5, slice: 1, merged_at: '2026-11-18T11:00:00Z' }])}`] }]));
  const dry = drive(decidePromotion, promo({ tickets, promotion: { pr: 5 }, dry: true }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z' } });
  t('a dry run records nothing for it', j(types(dry.actions)), '["promotion-merge"]');
}
// DS-1357: the base sync syncs the base first on a pass that may open one.
{
  const asked = [];
  const merged = (state) => (pr) => { asked.push(pr); return state === 'MERGED'; };
  t('DS-1357 AC4 a feature batch\'s first promotion PR is due, with no read', j([promotionOpens(promo(), merged('OPEN')), asked]), '[true,[]]');
  t('DS-1357 AC4 so is the next slice\'s, once the recorded one has merged', j([promotionOpens(promo({ promotion: { pr: 5 } }), merged('MERGED')), asked]), '[true,[5]]');
  t('DS-1357 AC4 a recorded one still open is not', promotionOpens(promo({ promotion: { pr: 5 } }), merged('OPEN')), false);
  asked.length = 0;
  t('DS-1357 AC4 nor one whose merge is recorded, or while the base gate runs, with no read', j([promotionOpens(promo({ promotion: { pr: 5, merged: [{ pr: 5 }] } }), merged('MERGED')),
    promotionOpens(promo({ promotion: { pr: 5 }, gateBusy: true }), merged('MERGED')), asked]), '[false,false,[]]');
  t('DS-1357 AC4 nor a refused one', promotionOpens(promo({ promotion: { pr: null, why: 'x' } }), merged('MERGED')), false);
  const epic = { featureMode: false, epicOn: true, epicDue: true };
  t('DS-1357 AC4 an epic PR is due once every child has merged', j([promotionOpens(promo(epic), merged('OPEN')), promotionOpens(promo({ ...epic, epicDue: false }), merged('OPEN'))]), '[true,false]');
  t('DS-1357 AC4 and again once the last has merged', j([promotionOpens(promo({ ...epic, promotion: { pr: 9, merged_at: 'x' } }), merged('OPEN')), promotionOpens(promo({ ...epic, promotion: { pr: 9 } }), merged('OPEN'))]), '[true,false]');
}
t('a dry run says it would open the next slice, and writes nothing',
  j(drive(decidePromotion, promo({ promotion: { pr: 5 }, dry: true }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z' } }).actions.slice(1).map((a) => a.type)), '["base-line","base-line"]');

// The epic PR, opened by an epic batch once its children have merged.
const epicBatch = (fields) => promo({ featureMode: false, epicOn: true, epicDue: true, ...fields });
t('an epic batch whose children have merged opens its epic PR', j(drive(decidePromotion, epicBatch({})).actions), j([{ type: 'open-draft-promotion', carry: {}, title: 'DS-1: promote feat/x to main' }]));
t('an epic PR refused last pass is tried again', j(types(drive(decidePromotion, epicBatch({ promotion: { pr: null, why: 'x' } })).actions)), '["open-draft-promotion"]');
t('an epic PR open and not merged opens nothing', j(drive(decidePromotion, epicBatch({ promotion: { pr: 7 } })).actions), '[]');
t('an epic batch with children to merge opens nothing', j(drive(decidePromotion, epicBatch({ epicDue: false })).actions), '[]');
t('the epic PR after a merged one carries its merge', j(drive(decidePromotion, epicBatch({ promotion: { pr: 7, merged_at: '2026-11-18T09:00:00Z' } })).actions[0].carry),
  j({ since: '2026-11-18T09:00:00Z', merged: [{ pr: 7, merged_at: '2026-11-18T09:00:00Z' }] }));

// ---- the promotion ledger ------------------------------------------------------
const LEDGER = '<!-- ledger -->\n| A | merged |';
const ledger = (fields = {}) => ({ promotion: { pr: 5 }, ledger: LEDGER, editPerm: 'yes', editKey: 'pr-edit', dry: false, ...fields });
t('a batch with no promotion PR writes no ledger', j(drive(decideLedger, { promotion: null }).actions), '[]');
t('a ledger unchanged since its last write is not written', j(drive(decideLedger, ledger({ promotion: { pr: 5, ledger: ledgerHash(LEDGER) } })).actions), '[]');
{
  // The last pass's write failed, so the hash it would have recorded is not on the queue.
  const { actions } = drive(decideLedger, ledger({ promotion: { pr: 5, ledger: ledgerHash('<!-- ledger -->\n| A | running |') } }), { 'write-ledger': { ok: true, action: 'edited' } });
  t('AC3 a ledger not written last pass is written again, and recorded once it is', j(actions), j([
    { type: 'write-ledger', pr: 5, ledger: LEDGER },
    { type: 'out', line: 'promotion PR #5: ledger comment edited' },
    { type: 'set-batch', fields: [`promotion.ledger=${ledgerHash(LEDGER)}`] },
  ]));
}
t('a write that fails is reported and records nothing, so the next pass tries again',
  j(drive(decideLedger, ledger(), { 'write-ledger': { ok: false, why: 'its comments could not be read (HTTP 502)' } }).actions.slice(1)),
  j([{ type: 'out', line: 'promotion PR #5: ledger not updated, since its comments could not be read (HTTP 502). The batch carries on; the next pass tries again' }]));
t('a comment already as it should read is recorded without a line', j(types(drive(decideLedger, ledger(), { 'write-ledger': { ok: true, action: 'unchanged' } }).actions)), '["write-ledger","set-batch"]');
t('without §3 pr-edit the ledger is not written, and the row is named', j(lines(drive(decideLedger, ledger({ editPerm: 'ask' })).actions)),
  j(['promotion PR #5: ledger not updated, since config §3 pr-edit is "ask". The batch carries on; the next pass tries again']));
t('a dry run says it would write the ledger', j(lines(drive(decideLedger, ledger({ dry: true })).actions)), j(['promotion PR #5 (dry run): would rewrite its ledger comment']));

// ---- the epic PR -----------------------------------------------------------------
const epicSnap = (fields = {}) => ({
  epicOn: true, due: true, promotion: { pr: 7, url: 'https://x/7' }, tickets: { A: kid('A', { merged_at: '2026-11-18T10:00:00Z' }) },
  epicPr: { pr: 7, state: 'OPEN', isDraft: true, head: 'abc' }, bf: null, baseFixLive: false, baseFix: false, baseFixRoom: true, noRoom: null,
  baseWt: '/wt/base', readyPerm: 'yes', readyKey: 'pr-ready', base: 'feat/x', source: 'main', repo: 'o/r', dry: false, ...fields,
});
t('an epic batch with children to merge has no epic PR step', j([drive(decideEpicPr, { epicOn: true, due: false }).actions, epicPending({ epicOn: true, due: false })]), '[[],false]');
t('the epic PR step is pending once its children have merged', epicPending(epicSnap()), true);
t('an epic PR not opened yet waits for the base section', j(drive(decideEpicPr, epicSnap({ promotion: { pr: null } })).actions), '[]');
t('an unreadable epic PR waits for the next pass', j(lines(drive(decideEpicPr, epicSnap({ epicPr: { pr: 7, unreadable: true } })).actions)), j(['epic PR #7: could not be read; the next pass tries again']));
t('a closed epic PR is the person\'s', j(lines(drive(decideEpicPr, epicSnap({ epicPr: { pr: 7, state: 'CLOSED' } })).actions)),
  j(['EPIC PR: #7 (feat/x → main) was closed without merging, so nothing lands on main: reopen it, or open a new one with queue.mjs set-batch promotion=null. https://x/7']));
{
  const fb = { head: 'abc', payload: {} };
  const clean = (fields, answers = {}) => drive(decideEpicPr, epicSnap(fields), { feedback: fb, verdict: { clean: true }, merger: { driver: true }, ready: { ok: true, out: '' }, ...answers }).actions;
  t('a draft with a clean review at its head is taken out of draft', j(clean({}).map((a) => a.type === 'out' ? a.line : a.type)),
    j(['feedback', 'verdict', 'merger', 'ready', 'set-batch', 'epic PR #7: its review is clean at its head, so it is out of draft; the merge driver merges it once it is green']));
  t('AC3 it is marked ready once, and the pass records that it did', j(clean({}).filter((a) => a.type === 'set-batch')), j([{ type: 'set-batch', fields: ['promotion.ready_by_pass=true'] }]));
  const step = (answers, fields = {}) => clean(fields, answers).filter((a) => a.type !== 'feedback' && a.type !== 'verdict' && a.type !== 'merger');
  t('AC1 a person step with every child merged and a clean review leaves it a draft: no ready', j(step({ merger: { driver: false, rows: '§3 pr-merge-green is "no"' } }).map((a) => a.type === 'ready' ? 'READY' : a.line)),
    j(['EPIC PR: #7 stays draft: no merge driver merges it (§3 pr-merge-green is "no"), so the merge is yours, pinned to its head (node ~/.claude/desk/bin/gate.mjs may-arm 7 --merge --repo o/r && gh pr merge 7 --repo o/r --match-head-commit <sha>). Marking it ready starts its one full CI run, so mark it ready once the step is done. https://x/7']));
  t('a note the merge driver wrote does not keep it a draft: the driver clears it only out of draft', j(step({}, { promotion: { pr: 7, url: 'https://x/7', merge_blocked: 'a merge hold' } }).map((a) => a.type)), '["ready","set-batch","out"]');
  t('AC1 holds carried by children keep it a draft', j(lines(step({}, { tickets: { A: kid('A', { merged_at: '2026-11-18T10:00:00Z', promotion_hold: 'sign-off' }) } }))),
    j(['epic PR #7: stays draft, its children carried holds into it']));
  t('without §3 pr-ready it is put to the person', j(lines(clean({ readyPerm: 'ask' }))), j(['EPIC PR: #7 has a clean review at its head, but config §3 pr-ready is "ask": mark it ready (gh pr ready 7 --repo o/r). https://x/7']));
  t('a dry run does not take it out of draft', j(types(clean({ dry: true }))), '["feedback","verdict","merger","out"]');
  t('a failed gh pr ready is said, and tried again next pass', j(lines(clean({}, { ready: { ok: false, out: 'x\nHTTP 500' } }))),
    j(['EPIC PR: #7 has a clean review at its head, but gh pr ready failed (HTTP 500): mark it ready. The next pass tries again. https://x/7']));
  t('a ready skipped after its live read asks nothing of the person', j(lines(clean({}, { ready: { ok: false, skipped: true, out: 'skipped after its live read: it is open at def, not abc' } }))),
    j(['epic PR #7: stays draft for now: marking it ready was skipped after its live read: it is open at def, not abc; the next pass tries again']));
  t('an unread review waits for the next pass', j(lines(drive(decideEpicPr, epicSnap(), { feedback: null }).actions)), j(['epic PR #7: its review could not be read; the next pass tries again']));
  const unclean = (fields) => drive(decideEpicPr, epicSnap(fields), { feedback: fb, verdict: { clean: false } }).actions;
  t('a draft with no clean review starts its review try', j(unclean({}).at(-1)), j({ type: 'start-try', fix: { kind: 'review', try: 1, of: 2, head: 'abc', pr: 7 } }));
  t('a review try with no worker room waits, naming why', j(lines(unclean({ baseFixRoom: false, noRoom: 'memory: 2.0G available' }))), j(['epic PR #7: review try 1 of 2 starts once a worker may (none may this pass: memory: 2.0G available)']));
  t('a review try with no base worktree waits for it', j(lines(unclean({ baseWt: null }))), j(['epic PR #7: review try 1 of 2 waits on the base worktree']));
  const spent = [{ kind: 'review', pr: 7, head: 'h1' }, { kind: 'review', pr: 7, head: 'h2' }];
  t('spent review tries wait on a live conflict fix worker', j(lines(unclean({ baseFixLive: true, bf: { running: 's1', tries: [...spent, { try: 1 }] } }))), j(['epic PR #7: its review try waits on the base conflict fix worker on feat/x']));
  t('spent review tries are the person\'s', j(lines(unclean({ bf: { running: null, tries: spent } }))),
    j(['EPIC PR: #7 stays draft: no clean review at abc after 2 review tries. Review it yourself, fix it on feat/x, or post a clean review at its head; it leaves draft once one stands there. A comment from you accepting the gaps its review lists starts one more review try at the next pass. https://x/7']));
  // Spent tries are recorded on the batch, so needs-you lists the PR; the record goes once they no longer apply.
  const AT = '2026-11-18T12:00:00.000Z';
  const rec = { pr: 7, head: 'abc', why: 'no clean review at abc after 2 review tries', tried: 2, since: AT };
  const stuckRun = (fields = {}, answers = {}) => drive(decideEpicPr, epicSnap({ at: AT, bf: { running: null, tries: spent }, ...fields }), { feedback: fb, verdict: { clean: false }, acceptance: null, ...answers }).actions;
  const sets = (as) => as.filter((a) => a.type === 'set-batch').map((a) => a.fields.join(' '));
  t('DS-1796 AC1 spent review tries are recorded as promotion.review_stuck', j(sets(stuckRun())), j([`promotion.review_stuck=${j(rec)}`]));
  t('DS-1796 AC1 the record keeps when it first stood, and is not written again unchanged',
    j(sets(stuckRun({ promotion: { pr: 7, url: 'https://x/7', review_stuck: { ...rec, since: '2026-11-17T09:00:00.000Z' } } }))), '[]');
  t('DS-1796 AC1 a dry run records nothing', j(sets(stuckRun({ dry: true }))), '[]');
  const acc = { by: 'bigben', at: '2026-11-18T11:00:00Z', url: null, gaps: ['AC2'] };
  const accepted = stuckRun({}, { acceptance: acc });
  t('DS-1796 AC3 the person\'s acceptance is recorded with the spent tries', j(sets(accepted)), j([`promotion.review_stuck=${j({ ...rec, accepted: acc })}`]));
  t('DS-1796 AC3 and it is no longer a wait on the person', j([accepted.some((a) => a.list === 'waiting'), lines(accepted)]),
    j([false, ['epic PR #7: no clean review at abc after 2 review tries; bigben\'s comment at 2026-11-18T11:00:00Z accepts AC2, recorded on the batch, so one more review try reviews its head with those gaps accepted, from the next pass']]));
  // The pass claims the try's slot only for an acceptance recorded before it began (pass.mjs epicReviewDue).
  t('DS-1796 AC3 negative: an acceptance first read this pass starts no try, its slot unclaimed', accepted.some((a) => a.type === 'start-try'), false);
  const recAcc = (a = acc) => ({ promotion: { pr: 7, url: 'https://x/7', review_stuck: { ...rec, accepted: a } } });
  const next = stuckRun(recAcc(), { acceptance: acc });
  t('DS-1796 AC3 at the next pass the acceptance starts one more review try, carrying it', j(next.at(-1)), j({ type: 'start-try', fix: { kind: 'review', try: 3, of: 3, head: 'abc', pr: 7, accepted: acc } }));
  t('DS-1796 AC3 and the record, unchanged, is not written again', j(sets(next)), '[]');
  t('DS-1796 AC3 the try waits for room as any review try does', j(lines(stuckRun({ ...recAcc(), baseWt: null }, { acceptance: acc })).at(-1)), j('epic PR #7: review try 3 of 3 waits on the base worktree'));
  t('DS-1796 AC3 the unclean verdict it follows at its head does not hold it back',
    drive(decideEpicPr, epicSnap({ at: AT, bf: { running: null, tries: spent }, ...recAcc() }), { feedback: (a) => (a.fresh ? { ...fb, verdict: { clean: false } } : fb), verdict: { clean: false }, acceptance: acc }).actions.at(-1).type, 'start-try');
  // Once a try has carried that acceptance, the PR is the person's again, and listed.
  const carried = stuckRun({ bf: { running: null, tries: [...spent, { kind: 'review', pr: 7, head: 'abc', accepted: acc.at }] } }, { acceptance: acc });
  const after = { ...rec, why: 'no clean review at abc after the review try that carried your acceptance of AC2', tried: 3 };
  t('DS-1796 AC3 after the try that carried it, the record drops the acceptance and says why', j(sets(carried)), j([`promotion.review_stuck=${j(after)}`]));
  t('DS-1796 AC3 and it is a wait on the person again', carried.some((a) => a.list === 'waiting'), true);
  const newer = { ...acc, at: '2026-11-19T10:00:00Z' };
  t('DS-1796 AC3 a newer acceptance, once recorded, starts a try again', j(stuckRun({ ...recAcc(newer), bf: { running: null, tries: [...spent, { kind: 'review', pr: 7, head: 'abc', accepted: acc.at }] } }, { acceptance: newer }).at(-1).fix?.try), '4');
  // A fresh review the unblock pass granted on the record starts as an acceptance's try does.
  const fresh = { at: '2026-12-25T09:00:00.000Z', why: 'its review tries are spent and 3 tickets wait behind it' };
  const withFresh = { promotion: { pr: 7, url: 'https://x/7', review_stuck: { ...rec, fresh } } };
  const freshRun = stuckRun(withFresh);
  t('DS-1813 AC1 a granted fresh review starts one more try, and is not a wait on the person', j([freshRun.at(-1), freshRun.some((a) => a.list === 'waiting'), sets(freshRun)]), j([{ type: 'start-try', fix: { kind: 'review', try: 3, of: 3, head: 'abc', pr: 7, fresh } }, false, []]));
  t('DS-1813 AC5 with no room for a base worker it waits, its grant kept', j([lines(stuckRun({ ...withFresh, baseFixRoom: false, noRoom: 'every slot is taken' })).at(-1), sets(stuckRun({ ...withFresh, baseFixRoom: false }))]), j(['epic PR #7: review try 3 of 3 starts once a worker may (none may this pass: every slot is taken)', []]));
  const freshRan = stuckRun({ ...withFresh, bf: { running: null, tries: [...spent, { kind: 'review', pr: 7, head: 'abc', fresh: fresh.at }] } });
  t('DS-1813 AC1 after that try the PR is the person\'s again, the grant dropped', j([freshRan.some((a) => a.type === 'start-try'), freshRan.some((a) => a.list === 'waiting'), sets(freshRan).some((s) => s.includes('fresh'))]), j([false, true, false]));
  t('DS-1796 AC3 the acceptance is read from the PR\'s review payload', j(stuckRun({}, { acceptance: (a) => { t('the acceptance read gets the review read', a.fb, fb); return null; } }).filter((a) => a.type === 'acceptance').length), '1');
  const was = { promotion: { pr: 7, url: 'https://x/7', review_stuck: rec } };
  t('DS-1796 a clean review at its head clears the record', sets(drive(decideEpicPr, epicSnap(was), { feedback: fb, verdict: { clean: true }, merger: { driver: true }, ready: { ok: true, out: '' } }).actions).includes('promotion.review_stuck=null'), true);
  t('DS-1796 a review try due again clears the record', sets(unclean(was)).includes('promotion.review_stuck=null'), true);
  t('DS-1796 a review that could not be read keeps it', j(sets(drive(decideEpicPr, epicSnap(was), { feedback: null }).actions)), '[]');
  t('DS-1796 a live conflict fix worker keeps it', j(sets(unclean({ ...was, baseFixLive: true, bf: { running: 's1', tries: [...spent, { try: 1 }] } }))), '[]');
  t('DS-1796 an unreadable PR keeps it', j(sets(drive(decideEpicPr, epicSnap({ ...was, epicPr: { pr: 7, unreadable: true } })).actions)), '[]');
  t('DS-1796 a PR out of draft clears it', sets(drive(decideEpicPr, epicSnap({ ...was, epicPr: { pr: 7, state: 'OPEN', isDraft: false, head: 'abc' } }), { merger: { driver: true }, 'driver-running': true }).actions).includes('promotion.review_stuck=null'), true);
  t('a running review try is waited on', j(lines(unclean({ baseFixLive: true, bf: { running: 's1', tries: [{ kind: 'review', pr: 7, head: 'h1', try: 1 }] } }))), j(['epic PR #7: review try 1 of 2 is at it (session s1)']));
  // DS-1668 AC1: the kept read may predate a verdict posted at the head, so the try waits on a live read.
  const live = (got) => drive(decideEpicPr, epicSnap(), { feedback: (a) => (a.fresh ? got : fb), verdict: { clean: false } }).actions;
  t('DS-1668 AC1 the epic PR\'s review try goes out only after a fresh read of its reviews', j(live(fb).filter((a) => a.type === 'feedback').map((a) => a.fresh ?? false)), '[false,true]');
  t('DS-1668 AC1 a verdict the live read finds at the head sends no review try', j(lines(live({ head: 'abc', verdict: 'abc', payload: {} }))), j(['epic PR #7: no review try this pass: a review verdict is posted at its head abc, read live; the next pass reads it']));
  t('DS-1668 AC1 so does an unclean verdict the kept read did not hold', types(live({ head: 'abc', review: { id: 'R9' }, payload: {} })).includes('start-try'), false);
  t('DS-1668 AC1 a live read that fails sends no review try', j(lines(live(null))), j(['epic PR #7: no review try this pass: its reviews could not be read live; the next pass reads it']));
  t('DS-1668 AC1 a head that moved since the kept read sends no review try', types(live({ head: 'def', payload: {} })).includes('start-try'), false);

  // A clean review at its head that ran with no Codex seat keeps it a draft and is run again.
  const noSeat = { clean: false, seat: true, why: 'its clean review at abc ran with no Codex seat' }, posted = { ...fb, verdict: 'abc' };
  const seatRec = (due) => ({ promotion: { pr: 7, url: 'https://x/7', seat_try: { pr: 7, head: 'abc', due, why: noSeat.why } } });
  const seatRun = (fields = {}, answers = {}) => drive(decideEpicPr, epicSnap({ at: AT, bf: { running: null, tries: spent }, ...fields }), { feedback: posted, verdict: noSeat, acceptance: null, 'seat-wait': null, ...answers }).actions;
  const seen = (as) => j([types(as).includes('start-try'), sets(as), as.some((a) => a.list === 'waiting')]);
  const recorded = (due) => `promotion.seat_try=${j({ pr: 7, head: 'abc', due, why: noSeat.why })}`;
  t('DS-2107 AC2 first read, its try is recorded due, for the next pass to claim a slot', seen(seatRun()), j([false, [recorded(true)], false]));
  t('DS-2107 AC2 and starts there though its review tries are spent and that verdict stands', j(seatRun(seatRec(true)).at(-1)), j({ type: 'start-try', fix: { kind: 'review', try: 1, of: 2, head: 'abc', pr: 7, seat: noSeat.why } }));
  const waits = seatRun(seatRec(true), { 'seat-wait': 'the login is signed out' });
  t('DS-2107 AC2 while no review could run it waits, no longer due', seen(waits), j([false, [recorded(false)], false]));
  t('DS-2107 AC2 and says why', lines(waits).at(-1), `epic PR #7: stays draft: ${noSeat.why}; no review try yet: the login is signed out`);
  t('DS-2107 AC2 a verdict with a Codex seat, read live, stops it', types(seatRun(seatRec(true), { verdict: (a) => (a.fb.live ? { clean: true } : noSeat), feedback: (a) => (a.fresh ? { ...posted, live: true } : posted) })).includes('start-try'), false);
  const seatSpent = seatRun({ ...seatRec(true), bf: { running: null, tries: [...spent, ...[1, 2].map((n) => ({ kind: 'review', try: n, pr: 7, head: 'abc', seat: true }))] } });
  t('DS-2107 AC2 after two at that head it is the person\'s, saying why', j([types(seatSpent).includes('start-try'), sets(seatSpent)[0].includes(`"why":"${noSeat.why}, still after 2 review tries`), seatSpent.some((a) => a.list === 'waiting')]), j([false, true, true]));
  t('DS-2107 the record goes with that verdict', sets(clean(seatRec(true)))[0], 'promotion.seat_try=null');

  // Out of draft on such a review, it gets the same tries, and nobody is asked to merge it meanwhile.
  const READY = { pr: 7, state: 'OPEN', isDraft: false, head: 'abc', unseated: noSeat.why };
  const ready = (fields = {}, answers = {}) => seatRun({ epicPr: READY, ...fields }, { merger: { driver: true }, 'driver-running': true, ...answers });
  const asksMerge = (as) => lines(as).some((l) => /merge it yourself|merges it once it is green/.test(l));
  t('an epic PR out of draft with no Codex seat has its try recorded due, and nothing says it merges', j([seen(ready()), asksMerge(ready())]), j([seen(seatRun()), false]));
  t('and the next pass starts it', j(ready(seatRec(true)).at(-1)), j(seatRun(seatRec(true)).at(-1)));
  t('while no review could run it waits, saying why', lines(ready(seatRec(true), { 'seat-wait': 'the login is signed out' })).at(-1), `epic PR #7: is not merged yet: ${noSeat.why}; no review try yet: the login is signed out`);
  const noDriver = { merger: { driver: false, rows: '§3 pr-merge-green is "no"' } };
  t('one a person merges gets them too, and is not put to them to merge', j([types(ready(seatRec(true), noDriver)).at(-1), asksMerge(ready(seatRec(true), noDriver))]), j(['start-try', false]));
  const readySpent = ready({ ...seatRec(true), bf: { running: null, tries: [1, 2].map((n) => ({ kind: 'review', try: n, pr: 7, head: 'abc', seat: true })) } });
  t('after two at that head it is the person\'s, recorded as out of draft', j([types(readySpent).includes('start-try'), sets(readySpent).length, sets(readySpent)[0].includes('"ready":true'), lines(readySpent)[0].startsWith(`EPIC PR: #7 is out of draft, but not to be merged yet: ${noSeat.why}, still after 2 review tries`)]), j([false, 1, true, true]));
  const p1 = { clean: false, why: 'its review verdict at abc is not clean (p1=1)' }, tried = { running: null, tries: [{ kind: 'review', try: 1, pr: 7, head: 'abc', seat: true }] };
  const unread = { epicPr: { ...READY, unseated: null } }, left = ready({ ...seatRec(true), ...unread, bf: tried }, { verdict: p1 });
  t('a try that leaves its review unclean puts why to the person, and claims no slot again', j([types(left).includes('start-try'), sets(left)[0], left.filter((a) => a.list === 'waiting').length]),
    j([false, `promotion.seat_try=${j({ pr: 7, head: 'abc', unclean: true, why: p1.why })}`, 1]));
  t('a try still at it is waited on', lines(ready({ ...seatRec(true), ...unread, baseFixLive: true, bf: { ...tried, running: 's1' } }, { verdict: p1 }))[0], 'epic PR #7: review try 1 of 2 is at it (session s1)');
  const seated = ready({ ...seatRec(true), ...unread }, { verdict: { clean: true } });
  t('once Codex has read its head, the record goes and it merges as any does', j([sets(seated)[0], lines(seated).at(-1)]), j(['promotion.seat_try=null', 'epic PR #7: out of draft; the merge driver merges it once it is green']));
  t('a review that could not be read asks for no merge', j([asksMerge(ready({}, { feedback: null })), lines(ready({}, { feedback: null }))]), j([false, ['epic PR #7: its review could not be read; the next pass tries again']]));
  const held = ready({ promotion: { ...seatRec(false).promotion, merge_blocked: 'approval: x' } }, { 'seat-wait': 'signed out' });
  t('another hold on it is said beside it', j([lines(held).length, lines(held).at(-1).includes('the merge driver holds it: approval: x')]), j([2, true]));
  t('one whose review Codex read has no review read made for it', types(ready({ epicPr: { ...READY, unseated: null } })).includes('feedback'), false);
}
{
  const out = (fields, answers) => lines(drive(decideEpicPr, epicSnap({ epicPr: { pr: 7, state: 'OPEN', isDraft: false, head: 'abc' }, ...fields }), answers).actions);
  // The person's merge asks for the Codex seat first.
  const MERGE_7 = 'node ~/.claude/desk/bin/gate.mjs may-arm 7 --merge --repo o/r && gh pr merge 7 --repo o/r --match-head-commit <sha>';
  t('out of draft with no merge driver to merge it, it is the person\'s', j(out({}, { merger: { driver: false, rows: '§3 pr-merge-green is "no"' } })),
    j([`EPIC PR: #7 is out of draft, but no merge driver merges it (§3 pr-merge-green is "no"): merge it yourself once it is green, pinned to its head (${MERGE_7}). https://x/7`]));
  t('out of draft and green-to-merge, the merge driver merges it', j(out({}, { merger: { driver: true }, 'driver-running': true })), j(['epic PR #7: out of draft; the merge driver merges it once it is green']));
  t('out of draft with no merge driver running, it is said', j(out({}, { merger: { driver: true }, 'driver-running': false })),
    j([`EPIC PR: #7 is out of draft, and no merge driver is running to merge it: start one, or merge it yourself once it is green, pinned to its head (${MERGE_7}). https://x/7`]));
  const back = (fields, answers) => drive(decideEpicPr, epicSnap({ epicPr: { pr: 7, state: 'OPEN', isDraft: false, head: 'abc' }, promotion: { pr: 7, url: 'https://x/7', ready_by_pass: true }, ...fields }), { unready: { ok: true, out: '' }, ...answers }).actions;
  const noDriver = { merger: { driver: false, rows: '§3 pr-merge-green is "no"' } };
  t('AC2 a ready epic PR the pass readied goes back to draft when a person step appears, and says so', j(back({}, noDriver).map((a) => a.type === 'waiting' || a.line ? a.line : a.type)),
    j(['merger', 'unready', 'set-batch', `EPIC PR: #7 is back in draft: no merge driver merges it (§3 pr-merge-green is "no"), so the merge is yours, pinned to its head (${MERGE_7}). Marking it ready starts its one full CI run, so mark it ready once the step is done. https://x/7`]));
  t('AC2 the record that the pass readied it is cleared', j(back({}, noDriver).filter((a) => a.type === 'set-batch')), j([{ type: 'set-batch', fields: ['promotion.ready_by_pass=null'] }]));
  t('a ready epic PR the person readied is left alone', j(lines(back({ promotion: { pr: 7, url: 'https://x/7' } }, noDriver))),
    j([`EPIC PR: #7 is out of draft, but no merge driver merges it (§3 pr-merge-green is "no"): merge it yourself once it is green, pinned to its head (${MERGE_7}). https://x/7`]));
  t('without §3 pr-ready it is not put back', j(types(back({ readyPerm: 'ask' }, noDriver))), '["merger","report"]');
  t('a merge the driver holds does not put it back: only a PR out of draft gets its note cleared', j(types(back({ promotion: { pr: 7, url: 'https://x/7', ready_by_pass: true, merge_blocked: 'a merge hold' } }, { merger: { driver: true } }))), '["merger","report"]');
  t('a failed undo is said and tried again', j(lines(back({}, { ...noDriver, unready: { ok: false, out: 'HTTP 500' } }))), j(['epic PR #7: gh pr ready --undo failed (HTTP 500); the next pass tries again']));
  t('a dry run does not put it back', j(types(back({ dry: true }, noDriver))), '["merger","out"]');
  t('AC4 with no person step it stays as it was: nothing is undone', j(types(back({}, { merger: { driver: true }, 'driver-running': true }))), '["merger","driver-running","out"]');
  t('a merge the driver holds is said',j(out({ promotion: { pr: 7, url: 'https://x/7', merge_blocked: 'a merge hold' } }, { merger: { driver: true } })), j(['EPIC PR: #7 is out of draft, but the merge driver holds it: a merge hold. https://x/7']));
  const noted = (at) => out({ promotion: { pr: 7, url: 'https://x/7', merge_blocked: `approval: "gate" needs approval from a human reviewer at ${at}: a person approves it before desk merges it`, review: { pr: 7, head: 'abc1234def' } } }, { merger: { driver: true }, 'driver-running': true });
  t('DS-2011 AC5 a note naming a commit the epic PR has moved past is not used', j(['abc1234', 'fff1234'].map((at) => noted(at)[0].includes('the merge driver holds it'))), '[true,false]');
  const approval = { cause: 'others-step', who: 'Chris Anthony', said: 'Its approval is not yours to give.' };
  const causes = (more) => drive(decideEpicPr, epicSnap({ epicPr: { pr: 7, state: 'OPEN', isDraft: false, head: 'abc' }, promotion: { pr: 7, url: 'https://x/7', merge_blocked: 'a merge hold' }, ...more }), { merger: { driver: true } }).actions.filter((a) => a.type === 'report').map((a) => [a.cause, a.line]);
  t('DS-1861 AC1 held for an approval the person cannot give, the epic PR is its reviewer\'s step, and says why', j([causes({ approval }), causes({})[0][0]]),
    j([[[approval, 'EPIC PR: #7 is out of draft, but the merge driver holds it: a merge hold. Its approval is not yours to give. https://x/7']], 'step']));
}

// What the epic PR waits on.
{
  const q = { epic: 'DS-1', base: 'feat/x', tickets: { A: kid('A', { merged_at: '2026-11-18T10:00:00Z' }) }, promotion: { pr: 7 } };
  const st = (qx, o = {}) => epicState(qx, { base: 'feat/x', defaultBranch: 'main', epicPr: { pr: 7, state: 'OPEN', isDraft: true }, ...o });
  t('an epic PR in draft waits for a clean review', st(q), 'epic PR #7, in draft until a clean review stands at its head');
  t('another batch\'s epic PR is named as that batch\'s', st(q, { own: false }), 'epic PR #7, which batch DS-1 lands');
  t('an epic PR opened this pass', st(q, { epicPr: null }), 'epic PR #7, opened as a draft this pass');
  t('an epic PR out of draft whose review Codex has not read is not said to merge', st({ ...q, promotion: { pr: 7, seat_try: { pr: 7, head: 'abc', due: true, why: 'no Codex seat' } } }, { epicPr: { pr: 7, state: 'OPEN', isDraft: false, head: 'abc' } }), 'epic PR #7, out of draft, but not merged yet: no Codex seat');
  t('children still to merge', st({ ...q, tickets: { A: { key: 'A', state: 'running' } } }), 'no epic PR until A merges into feat/x');
  t('a merged epic PR', st({ ...q, tickets: { A: { key: 'A', state: 'running' } }, promotion: { pr: 7, merged_at: 'x' } }), 'epic PR #7 merged into main');
}

// ---- the epics read ---------------------------------------------------------------
{
  const s = { onJira: true, tickets: { A: { key: 'A', state: 'running' }, B: { key: 'B', state: 'done' }, C: { key: 'C', state: 'queued' }, D: { key: 'D', state: 'queued' } },
    tracker: { A: true, B: true, C: true }, triage: { A: { links: [] }, B: { links: [] }, C: { epic: null }, D: { links: [] } } };
  const { actions } = drive(decideEpicReads, s, { 'read-epics': { ok: true, out: '[facts] A epic NOT READ: HTTP 500' } });
  t('only an unfinished tracker ticket whose record has no epic is read', j(actions[0]), j({ type: 'read-epics', keys: ['A'] }));
  t('the line names what was not read', actions[1].line, 'epics: read for 0 of 1 triage record(s) written before epics were recorded — not read, tried again next pass: A epic NOT READ: HTTP 500');
  t('off Jira nothing is read', j(drive(decideEpicReads, { ...s, onJira: false }).actions), '[]');
}

// AC5: every decision starts no process, calls no git, gh or Jira, and writes nothing, the queue included.
{
  const { out, threw, calls } = withNoIo(() => [
    [...decidePromotion(promo())],
    drive(decidePromotion, promo({ promotion: { pr: 5 } }), { 'promotion-merge': { state: 'MERGED', mergedAt: '2026-11-18T11:00:00Z' } }).actions,
    drive(decideLedger, ledger(), { 'write-ledger': { ok: true, action: 'edited' } }).actions,
    drive(decideEpicPr, epicSnap(), { feedback: { head: 'abc' }, verdict: { clean: false } }).actions,
    drive(decideEpicReads, { onJira: true, tickets: { A: { key: 'A', state: 'running' } }, tracker: { A: true }, triage: { A: {} } }, { 'read-epics': { ok: true, out: '' } }).actions,
  ]);
  t('AC5 the decisions return their actions', j(out?.map((as) => as.at(-1)?.type)), '["open-draft-promotion","open-draft-promotion","set-batch","start-try","epic-line"]');
  t('AC5 and start no process and write no file on the way', j([threw, calls]), '[null,[]]');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
