// suite: pass phase: reconcile (the waits code settles: done and merged, person steps, landed holds, typed clears-when, failure retries)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReconcile, ruleModes, anyRule, keysNamed, RULES, RETRY_WAIT_MS, RECOMMENDS, raisedItem } from '../desk/bin/pass/reconcile.mjs';
import { SETTLE_ROWS } from '../desk/bin/pass/settle.mjs';
import { HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { renderPage } from '../desk/bin/digest.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const at = (ms = 0) => new Date(NOW + ms).toISOString();
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const modes = (master, rows = {}) => ruleModes((id) => (id === 'auto-reconcile' ? master : rows[id]));
const snap = (tickets, more = {}) => ({ tickets, triage: {}, modes: modes('on'), ledger: null, passAt: at(), base: 'main',
  trackerKeys: new Set(Object.keys(tickets)), ticketPattern: 'AB-[0-9]+', stepPutOffs: [], ...more });

const READS = { landed: { landed: false, onBase: false, open: [] }, 'merged-pr': { pr: null }, tracker: 'indeterminate', evidence: { head: 'aaaaaaaaaaaa', base: 'bbbbbbbbbbbb' }, settle: true, note: undefined, failed: undefined, ledger: undefined };
function run(s, answers = {}) {
  const handlers = Object.fromEntries(Object.keys(READS).map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  const report = { failed: [] };
  const actions = runSteps({ name: 'reconcile', snapshot: () => s, decide: decideReconcile, handlers, report });
  return { actions, settles: actions.filter((a) => a.type === 'settle'), notes: actions.filter((a) => a.type === 'note'),
    failed: actions.filter((a) => a.type === 'failed'), ledger: actions.find((a) => a.type === 'ledger')?.ledger, report };
}
const verbs = (r) => j(r.settles.map((a) => [a.key, a.verb]));

// ---- modes ----
t('unset is off for every rule', anyRule(ruleModes(() => null)), false);
t('the master caps each rule', j(Object.values(modes('shadow'))), j(RULES.map(() => 'shadow')));
t('a rule row can hold itself below the master', modes('on', { 'reconcile-retry': 'off' })['reconcile-retry'], 'off');

// ---- AC1 landed holds ----
const held = (key, by, more = {}) => ({ key, state: 'parked', park: { question: `${HELD_PREFIX}: blocked by ${by}` }, held_by: by, ...more });
const outsideRec = (key, blocker) => ({ [key]: { blockers: [blocker] } });
{
  const tickets = byKey(held('AB-1', 'AB-9'));
  const s = snap(tickets, { triage: outsideRec('AB-1', { key: 'AB-9', category: 'indeterminate' }) });
  const r = run(s, { landed: { landed: false, onBase: true, open: [] } });
  t('AC1 a held ticket whose blocker is on its base is released', verbs(r), j([['AB-1', 'release']]));
  t('AC1 under its rule', r.settles[0].rule, 'reconcile-landed-hold');
  t('AC1 a blocker with a PR still open holds', verbs(run(s, { landed: { landed: false, onBase: true, open: [7] } })), '[]');
  t('AC1 a blocker not on the base holds', verbs(run(s)), '[]');
  const done = snap(tickets, { triage: outsideRec('AB-1', { key: 'AB-9', category: 'done', resolution: "Won't Do" }) });
  t('AC1 a blocker closed without landing holds', verbs(run(done, { landed: { landed: true, onBase: false, open: [] } })), '[]');
  const two = snap(byKey(held('AB-1', 'AB-2|AB-9'), { key: 'AB-2', state: 'done', merged_at: at(-1000) }), { triage: outsideRec('AB-1', { key: 'AB-9', category: 'indeterminate' }) });
  t('AC1 every blocker must have landed', verbs(run(two)), '[]');
  t('AC1 one merged in the batch and one on the base release it', verbs(run(two, { landed: { landed: false, onBase: true, open: [] } })), j([['AB-1', 'release']]));
  const running = snap(byKey(held('AB-1', 'AB-2'), { key: 'AB-2', state: 'running' }));
  t('AC1 a running blocker holds, whatever git says of an earlier PR', verbs(run(running, { landed: { landed: true, onBase: true, open: [] } })), '[]');
}

// ---- AC2 done and merged ----
{
  const s = snap(byKey({ key: 'AB-1', state: 'parked', park: { question: 'which colour?' }, result: { pr: 41 } }));
  const r = run(s, { 'merged-pr': { pr: 41 }, tracker: 'done' });
  t('AC2 a waiting ticket Done with its PR merged is closed out', j(r.settles.map((a) => [a.key, a.verb, a.pr])), j([['AB-1', 'closeout', 41]]));
  t('AC2 not with its PR unmerged', verbs(run(s, { tracker: 'done' })), '[]');
  t('AC2 not while Jira has it open', verbs(run(s, { 'merged-pr': { pr: 41 } })), '[]');
  const again = snap(byKey({ key: 'AB-1', state: 'parked', park: { question: 'q?' }, branch: 'feat/AB-1', merged_pr: [41] }));
  t('AC2 not on a merge from an earlier round', verbs(run(again, { 'merged-pr': { pr: 41 }, tracker: 'done' })), '[]');
  const claimed = snap(byKey({ key: 'AB-1', state: 'parked', park: { question: 'q?', claim: { session: 's' } }, result: { pr: 41 } }));
  t('AC2 not a park a session holds', verbs(run(claimed, { 'merged-pr': { pr: 41 }, tracker: 'done' })), '[]');
}

// ---- AC3, AC4 prose clears-when ----
const prose = (key, text) => ({ key, state: 'parked', park: { question: 'waiting', clears_when: { kind: 'unreadable', text, at: at() } } });
{
  const r = run(snap(byKey(prose('AB-1', 'once AB-7 has shipped'))));
  t('AC3 prose naming one key becomes ticket <KEY> done', j(r.settles[0]?.fields), j([`park.clears_when=${j({ kind: 'ticket-done', ticket: 'AB-7' })}`]));
  const two = snap(byKey(prose('AB-1', 'after AB-7 and AB-8 are in')));
  const first = run(two);
  t('AC4 prose naming two keys is left as it is', verbs(first), '[]');
  t('AC4 and logged as untyped', j(first.notes.map((a) => a.line.startsWith('untyped:'))), '[true]');
  // The same park again, reworded: one ticket, cause and subject.
  const repeat = run({ ...snap(byKey(prose('AB-1', 'AB-8 and AB-7 must land first'))), ledger: first.ledger });
  t('AC4 a repeated park is not logged again', repeat.notes.length, 0);
  t('AC4 a key of another project counts too', run(snap(byKey(prose('AB-1', 'AB-7 and XY-2')))).settles.length, 0);
  t('AC3 prose naming no key is left', run(snap(byKey(prose('AB-1', 'when the vendor replies')))).actions.length, 1);
  t('AC3 prose naming only its own key is left', run(snap(byKey(prose('AB-1', 'AB-1 is reviewed')))).settles.length, 0);
  t('AC3 with no ticket key pattern a park is never typed', run(snap(byKey(prose('AB-1', 'once AB-7 or none has shipped')), { ticketPattern: null })).settles.length, 0);
  t('AC3 its own key beside one other still types the other', j(run(snap(byKey(prose('AB-1', 'AB-1 can start once AB-7 merges')))).settles[0]?.fields), j([`park.clears_when=${j({ kind: 'ticket-done', ticket: 'AB-7' })}`]));
  t('keys are read once each', j(keysNamed('AB-7, ab-7 and AB-7.', 'AB-[0-9]+')), j(['AB-7']));
}

// ---- AC5 person steps ----
{
  const step = { key: 'AB-1', state: 'parked', park: { question: 'your step: sign the form', kind: 'person-step' } };
  const r = run(snap(byKey(step)), { tracker: 'done' });
  t('AC5 a finished step of yours is dropped', verbs(r), j([['AB-1', 'drop']]));
  t('AC5 not while it is open', verbs(run(snap(byKey(step)))), '[]');
  const off = snap({}, { stepPutOffs: [{ ticket: 'step:AB-5', question: 'Run the step AB-5', cause: 'step', subject: 'Run the step AB-5', dir: '/s' }] });
  const c = run(off, { tracker: 'done' }).settles[0];
  t('AC5 a finished step in no batch loses its not-now', j([c?.verb, c?.putOff, c?.dir]), j(['clear-put-off', { ticket: 'step:AB-5', cause: 'step', subject: 'Run the step AB-5', question: 'Run the step AB-5' }, '/s']));
  // The object clearPutOff takes keys the register entry the step was put off under.
  const { addPutOff, putOffEntry, clearPutOff } = await import('../desk/bin/not-now.mjs');
  const dir = scratch('nn-');
  addPutOff(putOffEntry({ question: 'Run the step AB-5', ticket: 'step:AB-5', cause: 'step' }), dir);
  t('AC5 clearPutOff clears the step put-off from the settle payload', clearPutOff(c.putOff, dir).ok, true);
}

// ---- DS-1111 AC1 put-offs whose hold has cleared ----
{
  const { putOffEntry } = await import('../desk/bin/not-now.mjs');
  const off = (ticket, question, more = {}) => putOffEntry({ ticket, question, at: at(-86400000), ...more });
  const park = (key, question, more = {}) => ({ key, state: 'parked', park: { question }, ...more });
  const cleared = (tickets, putOffs) => run(snap(tickets, { putOffs, putOffDir: '/s' })).settles.filter((a) => a.rule === 'reconcile-put-off-cleared');
  const parked = byKey(park('AB-1', 'Which colour?'));
  t('DS-1111 AC1 a park still parked on that question keeps its put-off', cleared(parked, [off('AB-1', 'which colour')]).length, 0);
  const answered = byKey({ key: 'AB-1', state: 'queued' });
  const c = cleared(answered, [off('AB-1', 'Which colour?')])[0];
  t('DS-1111 AC1 a park cleared since loses its put-off', j([c?.verb, c?.putOff, c?.dir]), j(['clear-put-off', { ticket: 'AB-1', cause: 'park', subject: 'Which colour?', question: 'Which colour?' }, '/s']));
  t('DS-1111 AC1 and nothing is shown to the person', c?.quiet, true);
  t('DS-1111 AC1 a park on another question since loses it too', cleared(byKey(park('AB-1', 'Which size?')), [off('AB-1', 'Which colour?')]).length, 1);
  t('DS-1111 AC1 a ticket done loses it', cleared(byKey({ key: 'AB-1', state: 'done' }), [off('AB-1', 'Which colour?')]).length, 1);
  t('DS-1111 AC1 not while a ticket is still held behind it', cleared(byKey({ key: 'AB-1', state: 'queued' }, held('AB-2', 'AB-1')), [off('AB-1', 'Which colour?')]).length, 0);
  t('DS-1111 AC1 a ticket in no batch here is left', cleared({}, [off('AB-9', 'Which colour?')]).length, 0);
  const pr = off('AB-1', 'AB-1 pr', { cause: 'pr', subject: '' });
  const open = { key: 'AB-1', state: 'done', result: { pr: 7 }, pr_status: { pr: 7, state: 'OPEN' } };
  t('DS-1111 AC1 a put-off PR is kept while it is unmerged', cleared(byKey(open), [pr]).length, 0);
  t('DS-1111 AC1 and cleared once it has merged', cleared(byKey({ ...open, merged_at: at(-1000) }), [pr]).length, 1);
  t('DS-1111 AC1 a put-off PR closed unmerged is kept: drop or requeue is still open', cleared(byKey({ ...open, pr_status: { pr: 7, state: 'CLOSED' } }), [pr]).length, 0);
  t('DS-1111 AC1 a put-off on a ticket done with no PR is cleared', cleared(byKey({ key: 'AB-1', state: 'done' }), [off('AB-1', 'AB-1 failed', { cause: 'failed', subject: '' })]).length, 1);
  t('DS-1111 AC1 at shadow nothing is cleared', run(snap(answered, { putOffs: [off('AB-1', 'Which colour?')], putOffDir: '/s', modes: modes('on', { 'reconcile-put-off-cleared': 'shadow' }) })).settles.map((a) => a.shadow).join(), 'true');
}

// ---- AC6, AC7, AC8 failures ----
const failed = (episode, why = 'the worker ended with no marker') => byKey({ key: 'AB-1', state: 'failed', failed: { why, at: episode } });
const HEAD = { head: 'aaaaaaaaaaaa', base: 'bbbbbbbbbbbb' };
{
  const first = run(snap(failed('e1')));
  t('AC6 a new failure is not requeued before its timer', verbs(first), '[]');
  t('AC6 its standing line is nobody\'s', first.failed[0]?.cause, 'timer');
  const soon = run(snap(failed('e1'), { ledger: first.ledger, passAt: at(RETRY_WAIT_MS[0] - 1) }), { evidence: { ...HEAD, base: 'cccccccccccc' } });
  t('AC6 head and signature unchanged and no timer due: not requeued', verbs(soon), '[]');
  const moved = run(snap(failed('e1'), { ledger: first.ledger }), { evidence: { ...HEAD, head: 'dddddddddddd' } });
  t('a head that moved while it stayed failed requeues it', verbs(moved), j([['AB-1', 'requeue']]));
  const red = failed('e1', 'checks red on main');
  const redFirst = run(snap(red));
  t('a red base that moved requeues it', verbs(run(snap(red, { ledger: redFirst.ledger }), { evidence: { ...HEAD, base: 'cccccccccccc' } })), j([['AB-1', 'requeue']]));
  const due1 = run(snap(failed('e1'), { ledger: first.ledger, passAt: at(RETRY_WAIT_MS[0]) }));
  t('AC7 a due timer requeues it', verbs(due1), j([['AB-1', 'requeue']]));
  const second = run(snap(failed('e2'), { ledger: due1.ledger, passAt: at(RETRY_WAIT_MS[0] + 1000) }));
  const due2 = run(snap(failed('e2'), { ledger: second.ledger, passAt: at(RETRY_WAIT_MS[0] + 1000 + RETRY_WAIT_MS[1]) }));
  t('AC7 and a second time', verbs(due2), j([['AB-1', 'requeue']]));
  const third = run(snap(failed('e3'), { ledger: due2.ledger, passAt: at(1e8) }));
  t('AC8 the third failure raises one item', verbs(third), j([['AB-1', 'raise']]));
  t('AC8 listed for the person', third.failed[0]?.cause, 'step');
  const still = run(snap(failed('e3'), { ledger: third.ledger, passAt: at(2e8) }), { evidence: { ...HEAD, base: 'cccccccccccc' } });
  t('AC8 not raised or requeued again', verbs(still), '[]');
  t('AC8 the item keeps its wording', still.failed[0]?.line === third.failed[0]?.line && !!third.failed[0]?.line, true);
  t('DS-1120 AC5 the raised item carries the recommendation its rule defines', third.failed[0]?.line?.endsWith(` — Recommended: ${RECOMMENDS['reconcile-retry'].replaceAll('<KEY>', 'AB-1')}`), true);
  const fourth = run(snap(failed('e4'), { ledger: third.ledger, passAt: at(3e8) }));
  t('AC8 the same evidence failing again is not raised again', verbs(fourth), '[]');
  const decision = run(snap(failed('e1', 'needs your approval')), {});
  t('a failure waiting on a decision is never retried', decision.actions.length, 1);
  const refused = run(snap(failed('e1'), { ledger: first.ledger, passAt: at(RETRY_WAIT_MS[0]) }), { settle: false });
  t('a refused requeue goes back to the pass\'s own line', refused.failed.length, 0);
}

// ---- AC9 shadow ----
{
  const tickets = byKey(held('AB-1', 'AB-2'), { key: 'AB-2', state: 'done', merged_at: at(-1000) }, prose('AB-3', 'once AB-7 has shipped'));
  const s = snap(tickets, { modes: modes('shadow') });
  const r = run(s);
  t('AC9 at shadow every settle is marked shadow', j(r.settles.map((a) => [a.key, a.shadow])), j([['AB-1', true], ['AB-3', true]]));
  t('AC9 with one would-do line each', r.settles.every((a) => a.would.startsWith('would ')), true);
  t('AC9 said once, not on each pass', run({ ...s, ledger: r.ledger }).settles.length, 0);
  const f = run(snap(failed('e1'), { modes: modes('shadow') }));
  t('AC9 shadow leaves the pass\'s own failure line', f.failed.length, 0);
  t('off reads nothing', run(snap(tickets, { modes: modes('off') })).actions.length, 1);
}

// ---- AC10 the log and the digest ----
{
  const decision = { id: 'x1', ticket: 'AB-1', category: 'engineering', question: 'AB-1 was held: release it?', chose: 'release it', options: ['release it', 'leave it as it was'], source: 'reconcile', rule: 'reconcile-landed-hold', at: at() };
  const page = renderPage({ slot: '2026-12-01T17:00', since: null, groups: [{ slug: 'a__b', questions: [], decisions: [decision] }], bin: '/bin' });
  t('AC10 the digest lists it under Taken for you', page.includes('### Taken for you'), true);
  t('AC10 with the rule that fired', page.includes('`AB-1` rule `reconcile-landed-hold`'), true);
  t('AC10 and not as a session\'s decision', page.includes('### Decisions taken'), false);
}

// ---- DS-1120 AC5 and AC6: an item a rule raises carries that rule's own recommendation, or is refused ----
t('DS-1120 AC5 every rule defines its recommendation', RULES.every((r) => typeof RECOMMENDS[r] === 'string' && RECOMMENDS[r].trim() !== ''), true);
t('DS-1120 AC5 every rule the settle handler can refuse defines its recommendation, the settle verbs included',
  [...RULES, ...SETTLE_ROWS].every((r) => raisedItem(r, { key: 'AB-1', option: 'x' }, 'x').ok), true);
t('DS-1120 AC5 a refused superseded close names its ticket',
  raisedItem('settle-close-superseded', { key: 'AB-1', option: 'close it unmerged' }, 'AB-1: refused').line,
  'AB-1: refused — Recommended: close its PR unmerged: another PR for AB-1 merged and supersedes it');
t('DS-1120 AC5 a refused mirrored link names the step it would have taken',
  raisedItem('settle-link-mirror', { key: 'AB-1', option: 'link it' }, 'AB-1: refused').line,
  'AB-1: refused — Recommended: link it by hand with desk-jira, so its Blocks links match its "Blocked by" lines, or change the line');
t('DS-1120 AC5 a refused settle\'s item is its line with the rule\'s text',
  raisedItem('reconcile-landed-hold', { key: 'AB-1' }, 'AB-1: reconcile reconcile-landed-hold was refused (queue busy)').line,
  `AB-1: reconcile reconcile-landed-hold was refused (queue busy) — Recommended: ${RECOMMENDS['reconcile-landed-hold']}`);
{
  const s = snap(byKey(prose('AB-3', 'once AB-7 has shipped')));
  const [a] = run(s).settles;
  t('DS-1120 AC5 a refused typed-clears names the ticket it waits on, never its own',
    raisedItem(a.rule, a, 'AB-3: refused').line, 'AB-3: refused — Recommended: restate its clears-when as ticket AB-7 done, the one ticket it waits on, or as none');
}
t('DS-1120 AC6 an item with no recommendation is refused', j(raisedItem('reconcile-new', { key: 'AB-1' }, 'x')), j({ ok: false, why: 'rule reconcile-new defines no recommendation, so its item was refused' }));
t('DS-1120 AC6 and so is one whose rule\'s text is blank', raisedItem('reconcile-retry', { key: 'AB-1' }, 'x', { 'reconcile-retry': '' }).ok, false);
t('DS-1120 AC6 and one whose text needs the option its item lacks', raisedItem('reconcile-typed-clears', { key: 'AB-1' }, 'x').ok, false);

const quiet = withNoIo(() => run(snap(byKey(held('AB-1', 'AB-2'), { key: 'AB-2', state: 'done', merged_at: at(-1) }))).settles.length);
t('the decision does no IO', j([quiet.out, quiet.threw, quiet.calls]), j([1, null, []]));

process.exit(fails ? 1 : 0);
