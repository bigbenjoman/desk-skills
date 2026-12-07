// suite: pass phase: settle verbs (release a hold whose blockers landed, close a superseded desk PR), run by reconcile
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReconcile, ruleModes } from '../desk/bin/pass/reconcile.mjs';
import { settleModes, releaseLanded, closeSuperseded, supersedingPr, SETTLE_ROWS, RELEASE_LANDED, CLOSE_SUPERSEDED } from '../desk/bin/pass/settle.mjs';
import { DESK_PR_FENCE } from '../desk/bin/pass/ticketless-prs.mjs';
import { deciderSettings } from '../desk/bin/decider.mjs';
import { HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const at = (ms = 0) => new Date(NOW + ms).toISOString();
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
// Reconcile's own rules at `master`, each settle verb at `rows[id]`.
const modes = (master, rows = {}) => ({ ...ruleModes((id) => (id === 'auto-reconcile' ? master : null)), ...settleModes((id) => rows[id]) });
const snap = (tickets, more = {}) => ({ tickets, triage: {}, modes: modes('off', { [RELEASE_LANDED]: 'on', [CLOSE_SUPERSEDED]: 'on' }), ledger: null, passAt: at(), base: 'main',
  trackerKeys: new Set(), ticketPattern: 'AB-[0-9]+', stepPutOffs: [], prs: [], handle: 'desk-bot', repo: 'o/r', closeGrant: 'yes', ...more });

const READS = { landed: { landed: false, onBase: false, open: [] }, 'merged-pr': { pr: null }, tracker: 'indeterminate', evidence: { head: null, base: null },
  'pr-state': { state: 'MERGED', mergedAt: at(-1000) }, settle: true, note: undefined, wait: undefined, failed: undefined, ledger: undefined,
  'edge-owner': { owner: 'desk', outside: false } };
function run(s, answers = {}) {
  const handlers = Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const actions = runSteps({ name: 'reconcile', snapshot: () => s, decide: decideReconcile, handlers, report: { failed: [] } });
  return { actions, settles: actions.filter((a) => a.type === 'settle'), notes: actions.filter((a) => a.type === 'note'),
    waits: actions.filter((a) => a.type === 'wait'), reads: actions.filter((a) => a.type === 'pr-state'), ledger: actions.find((a) => a.type === 'ledger')?.ledger };
}
const verbs = (r) => j(r.settles.map((a) => [a.key, a.verb]));

// ---- the rows ----
t('each verb has its own row, unset off', j(settleModes(() => null)), j(Object.fromEntries(SETTLE_ROWS.map((r) => [r, 'off']))));
t('a row reads off, shadow or on', settleModes((id) => (id === RELEASE_LANDED ? 'Shadow' : 'maybe'))[RELEASE_LANDED], 'shadow');
t('anything else is off', settleModes(() => 'maybe')[CLOSE_SUPERSEDED], 'off');
t('every verb has an id, preconditions, act and undo', [releaseLanded, closeSuperseded].every((v) => SETTLE_ROWS.includes(v.id)
  && ['preconditions', 'act', 'undo'].every((k) => typeof v[k] === 'function')), true);

// ---- release a landed hold ----
const held = (key, by, more = {}) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: blocked by ${by}` }, held_by: by, ...more });
const merged = (key) => ({ key, state: 'done', merged_at: at(-1000) });
{
  // AC1
  const s = snap(byKey(held('AB-1', 'AB-2|AB-3'), merged('AB-2'), merged('AB-3')));
  const r = run(s);
  t('AC1 a hold whose every blocker landed is released', verbs(r), j([['AB-1', 'release']]));
  t('AC1 under the settle verb, whatever the reconcile master says', r.settles[0].rule, RELEASE_LANDED);
  t('AC1 with a decision entry, which the digest lists under Taken for you', j([r.settles[0].question, r.settles[0].option, r.settles[0].category]),
    j(['AB-1 was held behind AB-2, AB-3, and AB-2, AB-3 landed on main: release it?', 'release it', 'engineering']));
  t('AC1 logged with how to undo it', r.settles[0].did, 'hold released: AB-2, AB-3 landed on main (undo: queue.mjs hold AB-1 AB-2 AB-3)');

  // AC2
  const one = snap(byKey(held('AB-1', 'AB-2|AB-3'), merged('AB-2'), { key: 'AB-3', state: 'queued' }));
  const kept = run(one);
  t('AC2 one blocker not landed keeps the hold', verbs(kept), '[]');
  t('AC2 and the unmet blocker is named in the log', j(kept.notes.map((n) => n.line)), j(['hold kept: AB-3 has not landed on main']));
  t('AC2 named once, not every pass', run({ ...one, ledger: kept.ledger }).notes.length, 0);
  const outside = snap(byKey(held('AB-1', 'AB-9')), { triage: { 'AB-1': { blockers: [{ key: 'AB-9', category: 'indeterminate' }] } } });
  t('AC2 a blocker outside the batch that is not on the base holds and is named', j(run(outside).notes.map((n) => n.line)), j(['hold kept: AB-9 has not landed on main']));
  t('AC2 one outside the batch on the base releases it', verbs(run(outside, { landed: { landed: false, onBase: true, open: [] } })), j([['AB-1', 'release']]));
  const away = run(snap(byKey(held('AB-1', 'AB-2|AB-9', { held_outside: 'AB-9' }), merged('AB-2')), { triage: outside.triage }), { landed: { landed: false, onBase: true, open: [] } });
  t('a hold on a blocker in no batch is undone by a set, which queue.mjs hold would refuse', away.settles[0].undo,
    `queue.mjs set AB-1 state=parked "held_by=AB-2|AB-9" "held_outside=AB-9" park.kind=hold "park.question=${HELD_PREFIX}: blocked by AB-2, AB-9"`);
  t('a precondition: a ticket held behind no blocker', releaseLanded.preconditions({ key: 'AB-1', blockers: [], base: 'main' }).why, 'AB-1 is held behind no blocker');
  t('a precondition: a blocker left unread', releaseLanded.preconditions({ key: 'AB-1', blockers: [{ key: 'AB-2', landed: null }], base: 'main' }).why, 'AB-2 has not landed on main (not read)');

  // AC6: held again by a person, the ticket was written after the release
  const reheld = (by = 'AB-2|AB-3') => snap(byKey(held('AB-1', by, { updated_at: at(30000) }), merged('AB-2'), merged('AB-3')));
  const again = run({ ...reheld(), ledger: r.ledger, passAt: at(60000) });
  t('AC6 released once and held again behind the same blockers, it is not released again', verbs(again), '[]');
  t('AC6 a release whose queue write was lost (the ticket unwritten since) runs again', verbs(run({ ...s, ledger: r.ledger, passAt: at(60000) })), j([['AB-1', 'release']]));
  t('AC6 and says why once', j(again.notes.map((n) => n.line.replace(/ at \S+ /, ' at <t> '))), j(['hold kept: it was released behind AB-2, AB-3 at <t> and held again since, so it is not released again']));
  t('AC6 held behind other blockers, it is released', verbs(run({ ...snap(byKey(held('AB-1', 'AB-2'), merged('AB-2'))), ledger: r.ledger })), j([['AB-1', 'release']]));
  t('AC6 a refused release runs again', verbs(run({ ...s, ledger: run(s, { settle: false }).ledger })), j([['AB-1', 'release']]));
  const later = run({ ...reheld(), ledger: r.ledger, passAt: at(90 * 24 * 3600 * 1000) });
  t('AC6 nor months later, after what was said has aged out', j([verbs(later), Object.keys(later.ledger.ran).length]), j(['[]', 1]));
  t('AC6 its blockers in another order are the same state', verbs(run({ ...reheld('AB-3|AB-2'), ledger: r.ledger })), '[]');
  t('what it did is forgotten once its ticket leaves the queue', Object.keys(run({ ...snap(byKey(merged('AB-2'))), ledger: r.ledger }).ledger.ran).length, 0);

  const shadow = run(snap(s.tickets, { modes: modes('off', { [RELEASE_LANDED]: 'shadow' }) }));
  t('shadow: one would-do line and nothing done', j([shadow.settles.length, shadow.settles[0].shadow, shadow.settles[0].would]),
    j([1, true, 'would release its hold: AB-2, AB-3 landed on main (undo: queue.mjs hold AB-1 AB-2 AB-3)']));
  t('off: the reconcile rule releases it as before', run(snap(s.tickets, { modes: modes('on') })).settles[0].rule, 'reconcile-landed-hold');
  t('off, with reconcile off too: nothing is read', run(snap(s.tickets, { modes: modes('off') })).actions.length, 1);

  // DS-1140: under wait-graph-dead-roots, who moves each landed blocker next decides whether the pass may release it.
  const owners = (m) => ({ 'edge-owner': (a) => m[a.blocker] ?? { owner: 'desk', outside: false } });
  const onRow = { ...s, deadRoots: 'on' };
  const desk = run(onRow);
  t('DS-1140 AC3 a desk-owned edge whose preconditions hold is released through the settle step', j(desk.settles.map((a) => [a.key, a.verb, a.rule])), j([['AB-1', 'release', RELEASE_LANDED]]));
  t('DS-1140 AC3 each blocker\'s owner is read', desk.actions.filter((a) => a.type === 'edge-owner').map((a) => a.blocker).join(','), 'AB-2,AB-3');
  const ben = run(onRow, owners({ 'AB-3': { owner: 'person', outside: false } }));
  t('DS-1140 AC4 a person-owned edge is never released', verbs(ben), '[]');
  t('DS-1140 AC4 and the pass says why, once', j(ben.notes.map((n) => n.line)), j(['hold kept: AB-3 is yours to move next in the wait graph, so the pass never releases AB-1 from it']));
  t('DS-1140 AC4 nor on the next pass', verbs(run({ ...onRow, ledger: ben.ledger }, owners({ 'AB-3': { owner: 'person', outside: false } }))), '[]');
  t('DS-1140 AC4 nor under the reconcile rule', verbs(run({ ...onRow, modes: modes('on') }, owners({ 'AB-3': { owner: 'person', outside: false } }))), '[]');
  t('DS-1140 an owner the graph could not read keeps the hold', verbs(run(onRow, { 'edge-owner': null })), '[]');
  t('DS-1140 an outside blocker assigned to the person that has landed has no move left: released',
    verbs(run(onRow, owners({ 'AB-3': { owner: 'person', outside: true } }))), j([['AB-1', 'release']]));
  const shadowEdge = run({ ...s, deadRoots: 'shadow' }, owners({ 'AB-3': { owner: 'person', outside: false } }));
  t('DS-1140 shadow: the person\'s edge is released as before, and the pass says it would have kept it',
    j([verbs(shadowEdge), shadowEdge.notes.map((n) => n.line)]),
    j([j([['AB-1', 'release']]), ['(shadow wait-graph-dead-roots) would keep the hold: AB-3 is yours to move next in the wait graph, so the pass never releases AB-1 from it']]));
  t('DS-1140 off: no owner is read', run(s).actions.filter((a) => a.type === 'edge-owner').length, 0);
}

// ---- close a superseded PR ----
const DESK_BODY = `${DESK_PR_FENCE}\nbody`;
const pr = (n, more = {}) => ({ number: n, title: `feat: AB-1 thing`, headRefName: 'feat/AB-1-thing', headRefOid: 'a'.repeat(40), baseRefName: 'main',
  body: DESK_BODY, author: { login: 'desk-bot' }, createdAt: at(-5000), ...more });
const doneBy = (more = {}) => ({ key: 'AB-1', state: 'done', branch: 'feat/AB-1-thing', done_by: { pr: 20, why: 'a person merged it' }, ...more });
{
  // AC3
  const s = snap(byKey(doneBy()), { prs: [pr(10)] });
  const r = run(s);
  t('AC3 a desk PR a merged PR for the same ticket supersedes is closed', verbs(r), j([['AB-1', 'close']]));
  t('AC3 the superseding PR is read as it is now', j(r.reads.map((a) => a.pr)), j([20]));
  t('AC3 with a comment saying how to reopen it', r.settles[0].comment.includes('To reopen it: `gh pr reopen 10 --repo o/r`'), true);
  t('AC3 naming the PR that merged', r.settles[0].comment.startsWith(`desk is closing this PR unmerged: PR #20 for AB-1 merged at ${at(-1000)} and supersedes it.`), true);
  t('AC3 logged with how to undo it', r.settles[0].did, 'PR #10 closed unmerged: PR #20 for AB-1 merged and supersedes it (undo: gh pr reopen 10 --repo o/r)');
  t('AC3 a recorded merge of its own supersedes it too', supersedingPr({ merged_pr: [{ pr: 7 }, 8] }, 10, 'o/r'), 8);
  t('AC3 the open PR is never its own superseder', supersedingPr({ merged_pr: [10] }, 10, 'o/r'), null);
  t('AC3 nor is a merge kept from another repo, whose number here is another PR', supersedingPr({ merged_pr: [8, { pr: 9, url: 'https://github.com/x/y/pull/9' }] }, 10, 'o/r'), 8);
  t('AC3 a merge kept with this repo\'s url counts', supersedingPr({ merged_pr: [{ pr: 9, url: 'https://github.com/O/r/pull/9' }] }, 10, 'o/r'), 9);
  const shipped = { result: { pr: 12 }, pr_status: { pr: 12, url: 'https://github.com/o/r/pull/12', state: 'MERGED' } };
  t('AC3 a replacement shipped outside its worker (its own result.pr) supersedes it', supersedingPr(shipped, 10, 'o/r'), 12);
  t('AC3 but not where its status names another repo', supersedingPr({ ...shipped, pr_status: { ...shipped.pr_status, url: 'https://github.com/x/y/pull/12' } }, 10, 'o/r'), null);

  // AC4
  const ask = run({ ...s, closeGrant: 'ask' });
  t('AC4 at ask nothing is closed', ask.settles.length, 0);
  t('AC4 one item is raised for the person', j(ask.waits.map((w) => [w.key, w.cause])), j([['AB-1', 'grant']]));
  t('AC4 naming the PR and its close command', ask.waits[0].line.includes('PR #10 is superseded') && ask.waits[0].line.includes('gh pr close 10 --repo o/r'), true);
  t('AC4 and again next pass while it stays open', run({ ...s, closeGrant: 'ask', ledger: ask.ledger }).waits.length, 1);
  const no = run({ ...s, closeGrant: 'no' });
  t('at no nothing is closed or raised, and it is logged once', j([no.settles.length, no.waits.length, no.notes.map((n) => n.line)]),
    j([0, 0, ['PR #10 not closed: PR #20 for AB-1 merged and supersedes it, but config §3 pr-close-superseded is no']]));

  // AC5, one fixture per precondition that can fail
  const unmet = (name, more, answers, why) => {
    const x = run({ ...s, ...more }, answers);
    t(`AC5 ${name}: not closed`, x.settles.length + x.waits.length, 0);
    t(`AC5 ${name}: the failed precondition is logged`, j(x.notes.map((n) => n.line)), j([`PR #10 not closed: ${why}`]));
  };
  unmet('not desk-fenced', { prs: [pr(10, { body: 'a person wrote this' })] }, {}, 'PR #10 carries no desk fence, so a person may have opened it');
  unmet('opened by another account', { prs: [pr(10, { author: { login: 'someone' } })] }, {}, "PR #10 was opened by someone, not by desk's account");
  unmet('into another base', { prs: [pr(10, { baseRefName: 'release' })] }, {}, 'PR #10 is into release, not main');
  unmet('superseding PR still open', {}, { 'pr-state': { state: 'OPEN', mergedAt: null } }, 'PR #20, which would supersede it, has not merged (it is open)');
  unmet('superseding PR closed unmerged', {}, { 'pr-state': { state: 'CLOSED', mergedAt: null } }, 'PR #20, which would supersede it, has not merged (it is closed)');
  unmet('superseding PR unread', {}, { 'pr-state': null }, 'PR #20, which would supersede it, has not merged (it could not be read)');
  unmet('times unread', { prs: [pr(10, { createdAt: null })] }, {}, 'when PR #10 opened or PR #20 merged could not be read');
  unmet('opened after the merge', { prs: [pr(10, { createdAt: at(-10) })] }, {}, 'PR #10 was opened after PR #20 merged, so it is later work');
  unmet('a worker running', { tickets: byKey(doneBy({ state: 'running' })) }, {}, 'a worker is running on AB-1');
  unmet('a fix try pending', { tickets: byKey(doneBy({ fix: { kind: 'review', pr: 10 } })) }, {}, 'a fix try on PR #10 is still to run');
  t('AC5 each failure is logged once', run({ ...s, prs: [pr(10, { body: '' })], ledger: run({ ...s, prs: [pr(10, { body: '' })] }).ledger }).notes.length, 0);
  t('a PR no ticket here owns is not read', run({ ...s, prs: [pr(10, { title: 'other', headRefName: 'feat/other' })] }).reads.length, 0);
  const elsewhere = { key: 'AB-1', state: 'done', branch: 'feat/AB-1-thing', merged_pr: [8], result: { pr: 10 }, pr_status: { pr: 10, url: 'https://github.com/x/y/pull/10', state: 'MERGED' } };
  t('nor one whose number the ticket recorded for another repo\'s PR', run({ ...s, tickets: byKey(elsewhere), prs: [pr(10, { title: 'other', headRefName: 'feat/other' })] }).reads.length, 0);
  t('nor one that only names the key in its title', run({ ...s, prs: [pr(10, { title: 'feat: AB-2 builds on AB-1', headRefName: 'feat/AB-2-more' })] }).reads.length, 0);
  t('a PR on a branch naming its key is its own', run({ ...s, tickets: byKey(doneBy({ branch: null })), prs: [pr(10, { headRefName: 'fix/AB-1-again' })] }).settles.length, 1);
  t('a ticket with nothing merged supersedes nothing', run({ ...s, tickets: byKey({ key: 'AB-1', state: 'triaged', branch: 'feat/AB-1-thing' }) }).reads.length, 0);

  // AC6
  const again = run({ ...s, ledger: r.ledger, passAt: at(60000) });
  t('AC6 closed once at this head, it is not closed again (reopened by a person)', j([again.settles.length, again.reads.length]), j([0, 0]));
  t('AC6 a new head is another state', verbs(run({ ...s, prs: [pr(10, { headRefOid: 'b'.repeat(40) })], ledger: r.ledger })), j([['AB-1', 'close']]));
  t('AC6 a reopened PR is not closed again months later', run({ ...s, ledger: r.ledger, passAt: at(90 * 24 * 3600 * 1000) }).settles.length, 0);

  const shadow = run({ ...s, modes: modes('off', { [CLOSE_SUPERSEDED]: 'shadow' }), closeGrant: 'ask' });
  t('shadow: one would-do line, whatever §3 says, and nothing raised', j([shadow.settles.length, shadow.settles[0].shadow, shadow.waits.length]), j([1, true, 0]));
  t('off: no PR is read', run({ ...s, modes: modes('off', { [RELEASE_LANDED]: 'on' }) }).reads.length, 0);
}

// ---- AC7 the decider is given no settle verb ----
{
  const allow = [...deciderSettings({ bin: '/b', state: '/s' }).permissions.allow, ...deciderSettings({ bin: '/b', state: '/s', judgement: 'yes' }).permissions.allow];
  t('AC7 no allowed command runs settle.mjs', allow.filter((a) => /settle/.test(a)).join(), '');
  t('AC7 nor closes a PR or releases a hold', allow.filter((a) => /gh pr close|gh pr reopen| set:|release|hold/.test(a)).join(), '');
}

const quiet = withNoIo(() => run(snap(byKey(doneBy()), { prs: [pr(10)] })).settles.length);
t('the decision does no IO', j([quiet.out, quiet.threw, quiet.calls]), j([1, null, []]));

process.exit(fails ? 1 : 0);
