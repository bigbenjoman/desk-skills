// suite: pass phase: reconcile (the waits code settles: done and merged, person steps, landed holds, typed clears-when, failure retries)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideReconcile, ruleModes, anyRule, keysNamed, RULES, RETRY_WAIT_MS, RECOMMENDS, raisedItem } from '../desk/bin/pass/reconcile.mjs';
import { SETTLE_ROWS, SWEEP_REDO, BASE_FORMAT } from '../desk/bin/pass/settle.mjs';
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

const READS = { landed: { landed: false, onBase: false, open: [] }, 'merged-pr': { pr: null }, tracker: 'indeterminate', evidence: { head: 'aaaaaaaaaaaa', base: 'bbbbbbbbbbbb' }, settle: true, note: undefined, failed: undefined, ledger: undefined,
  'pr-state': null, wait: undefined, lift: undefined };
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
// A sweep rebuild runs from fix tries (pass/fix-tries.mjs), and a base format run from baseFormatSettle
// (pass/red-base-run.mjs), which words its own lines, never through the settle handler, so neither raises an item.
t('DS-1120 AC5 every rule the settle handler can refuse defines its recommendation, the settle verbs included',
  [...RULES, ...SETTLE_ROWS.filter((r) => r !== SWEEP_REDO && r !== BASE_FORMAT)].every((r) => raisedItem(r, { key: 'AB-1', option: 'x' }, 'x').ok), true);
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
t('DS-1120 AC5 a refused keyed-wait close names the ask it would have closed',
  raisedItem('reconcile-keyed-waits', { key: 'ask:3', option: 'close it' }, 'ask:3: refused').line.includes('settle ask:3 by hand, as everything it waits on has merged'), true);
t('DS-1120 AC6 an item with no recommendation is refused', j(raisedItem('reconcile-new', { key: 'AB-1' }, 'x')), j({ ok: false, why: 'rule reconcile-new defines no recommendation, so its item was refused' }));
t('DS-1120 AC6 and so is one whose rule\'s text is blank', raisedItem('reconcile-retry', { key: 'AB-1' }, 'x', { 'reconcile-retry': '' }).ok, false);
t('DS-1120 AC6 and one whose text needs the option its item lacks', raisedItem('reconcile-typed-clears', { key: 'AB-1' }, 'x').ok, false);

// ---- DS-1109 a merge closes every wait keyed to it ----
const lifts = (r) => j(r.actions.filter((a) => a.type === 'lift').map((a) => [a.key, a.putOff.question]));
const putOff = (ticket, question, dir = '/state', cause = null) => ({ ticket, question, cause, subject: null, dir });
{
  // AC1 an ask keyed to a PR
  const ask = (until, id = 3) => ({ id, text: 'sign the release off', until, dir: '/state' });
  const merged = (n) => ({ 'pr-state': (a) => ({ state: n.includes(a.pr) ? 'MERGED' : 'OPEN', mergedAt: null }) });
  const s = snap({}, { asks: [ask(['#41'])], putOffs: [putOff('ask:3', 'ask:3 ask')] });
  const r = run(s, merged([41]));
  t('DS-1109 AC1 an ask keyed to a merged PR is closed', j(r.settles.map((a) => [a.key, a.verb, a.ask, a.rule])), j([['ask:3', 'drop-ask', 3, 'reconcile-keyed-waits']]));
  t('DS-1109 AC1 its not-now goes with it', lifts(r), j([['ask:3', 'ask:3 ask']]));
  t('DS-1109 AC1 not while the PR is open', verbs(run(s, merged([]))), '[]');
  t('DS-1109 AC1 not while the PR cannot be read', verbs(run(s)), '[]');
  t('DS-1109 AC1 every PR it names must have merged', verbs(run(snap({}, { asks: [ask(['#41', '#42'])] }), merged([41]))), '[]');
  t('DS-1109 AC1 and every ticket it names finished', verbs(run(snap({}, { asks: [ask(['#41', 'AB-9'])], finished: new Set() }), merged([41]))), '[]');
  t('DS-1109 AC1 a finished ticket beside a merged PR closes it', verbs(run(snap({}, { asks: [ask(['#41', 'AB-9'])], finished: new Set(['AB-9']) }), merged([41]))), j([['ask:3', 'drop-ask']]));
  t('DS-1109 AC1 an ask on tickets alone is left to pruneAsks', verbs(run(snap({}, { asks: [ask(['AB-9'])], finished: new Set(['AB-9']) }), merged([41]))), '[]');
  t('DS-1109 AC1 an ask with no until stays', verbs(run(snap({}, { asks: [{ id: 4, text: 'x' }] }), merged([41]))), '[]');
  const sh = run({ ...s, modes: modes('on', { 'reconcile-keyed-waits': 'shadow' }) }, merged([41]));
  t('DS-1109 AC1 shadow closes nothing and says it would', j([sh.settles.length, sh.settles[0]?.shadow, lifts(sh)]), j([1, true, '[]']));
  t('DS-1109 AC1 the close names the until it judged', j(r.settles[0].until), j(['#41']));
  // The close is decided again under the asks lock: an ask asked again meanwhile with another until stays.
  const { addAsk, removeAsk, readAsks } = await import('../desk/bin/asks.mjs');
  const askDir = scratch('asks-');
  const { id } = addAsk(askDir, 'sign the release off', 0, { until: ['#41'] });
  addAsk(askDir, 'sign the release off', 0, { until: ['#41', '#50'] });
  t('DS-1109 AC1 an ask asked again with another until is not closed', j([removeAsk(askDir, id, { until: ['#41'] }), readAsks(askDir).length]), j([false, 1]));
  t('DS-1109 AC1 one still waiting on what was judged is', j([removeAsk(askDir, id, { until: ['#50', '#41'] }), readAsks(askDir).length]), j([true, 0]));
}
{
  // AC2 a park keyed to a ticket
  const parked = (key, on, more = {}) => ({ key, state: 'parked', park: { question: `waiting on ${on}`, clears_when: { kind: 'ticket-done', ticket: on } }, ...more });
  // Its duplicate row, put off under the same ticket with its own cause, is another item and keeps its deadline.
  const s = snap(byKey(parked('AB-1', 'AB-9')), { putOffs: [putOff('AB-1', 'waiting on AB-9'), putOff('AB-2', 'other'), putOff('AB-1', 'AB-1 duplicate', '/state', 'duplicate')] });
  const r = run(s, { landed: { landed: true, onBase: true, open: [] } });
  t('DS-1109 AC2 a park on a ticket whose PR merged into the base is requeued', j(r.settles.map((a) => [a.key, a.verb, a.rule])), j([['AB-1', 'requeue', 'reconcile-keyed-waits']]));
  t('DS-1109 AC2 with the condition for its worker', r.settles[0].what, 'AB-9 merged into main');
  t('DS-1109 AC2 and its not-now lifted, no other', lifts(r), j([['AB-1', 'waiting on AB-9']]));
  t('DS-1109 AC2 not while that ticket has a PR open', verbs(run(s, { landed: { landed: true, onBase: true, open: [5] } })), '[]');
  t('DS-1109 AC2 not before it is on the base', verbs(run(s)), '[]');
  const here = snap(byKey(parked('AB-1', 'AB-2'), { key: 'AB-2', state: 'done', merged_at: at(-1) }));
  t('DS-1109 AC2 one merged in this batch needs no read', j(run(here, { landed: () => { throw new Error('read'); } }).settles.map((a) => a.verb)), j(['requeue']));
  const again = snap(byKey(parked('AB-1', 'AB-2'), { key: 'AB-2', state: 'running' }));
  t('DS-1109 AC2 one in this batch sent back for work holds, whatever git says of an earlier PR', verbs(run(again, { landed: { landed: true, onBase: true, open: [] } })), '[]');
  // A lane left for a person, or a park the ask gate put to them, is settled by handing it to them: its
  // wait recorded none with why, never requeued for a worker, and its park's not-now lifted.
  const yours = (r) => j(r.settles.map((a) => [a.key, a.verb, a.fields?.[0], /^park\.stale=its wait on AB-9 is over \(AB-9 merged into main\)/.test(a.fields?.[1] ?? '')]));
  const handed = j([['AB-1', 'set', 'park.clears_when={"kind":"none"}', true]]);
  const lane = run(snap(byKey(parked('AB-1', 'AB-9', { lane: 'C' })), { putOffs: [putOff('AB-1', 'waiting on AB-9')] }), { landed: { landed: true, onBase: true, open: [] } });
  t('DS-1109 AC2 a lane left for a person is handed to them, not requeued', yours(lane), handed);
  t('DS-1109 AC2 saying it is lane C', /it is lane C, which no worker resumes/.test(lane.settles[0]?.fields?.[1] ?? ''), true);
  t('DS-1109 AC2 its park\'s not-now lifted', lifts(lane), j([['AB-1', 'waiting on AB-9']]));
  const asked = snap(byKey(parked('AB-1', 'AB-9', { park: { question: 'q', clears_when: { kind: 'ticket-done', ticket: 'AB-9' }, gate: { asked: true } } })));
  const gate = run(asked, { landed: { landed: true, onBase: true, open: [] } });
  t('DS-1109 AC2 a park the ask gate put to the person is handed to them, not requeued', yours(gate), handed);
  t('DS-1109 AC2 saying the ask gate put it to them', /the ask gate put it to you/.test(gate.settles[0]?.fields?.[1] ?? ''), true);
  // Another person's ticket is handed to them by name, on the pass's line, in the note needs-you shows and in the decision.
  const chris = run({ ...asked, ownerOf: (key) => (key === 'AB-1' ? 'Chris Anthony' : null) }, { landed: { landed: true, onBase: true, open: [] } }).settles[0];
  t('DS-1861 AC2 one on someone else\'s ticket is handed to them, and nothing about it says it is the person\'s',
    j([chris.did.startsWith('park handed to Chris Anthony: '), chris.fields[1].endsWith("the ask gate put it to Chris Anthony: it is Chris Anthony's to take on"), chris.option, /\byou\b|\byours\b/.test(j([chris.did, chris.would, chris.question, chris.fields]))]), j([true, true, 'hand it to Chris Anthony', false]));
  t('DS-1109 AC2 neither before that ticket merged', verbs(run(asked)), '[]');
  const shLane = run({ ...snap(byKey(parked('AB-1', 'AB-9', { lane: 'D' }))), modes: modes('on', { 'reconcile-keyed-waits': 'shadow' }) }, { landed: { landed: true, onBase: true, open: [] } });
  t('DS-1109 AC2 at shadow a hand-off changes nothing', j([shLane.settles.length, shLane.settles[0]?.shadow]), j([1, true]));
  const refused = run(s, { landed: { landed: true, onBase: true, open: [] }, settle: false });
  t('DS-1109 AC2 a refused requeue lifts nothing', lifts(refused), '[]');
}
{
  // AC3 a hold keyed to a ticket, put off with not-now
  const tickets = byKey(held('AB-1', 'AB-2'), { key: 'AB-2', state: 'done', merged_at: at(-1) });
  // needs-you puts a held item off under the cause `held`; a park of the same ticket is another item.
  const r = run(snap(tickets, { putOffs: [putOff('AB-1', `${HELD_PREFIX}: blocked by AB-2`, '/state', 'held'), putOff('AB-1', 'which colour?')] }));
  t('DS-1109 AC3 the hold is released', verbs(r), j([['AB-1', 'release']]));
  t('DS-1109 AC3 and its not-now deadline goes with it, not another item\'s', lifts(r), j([['AB-1', `${HELD_PREFIX}: blocked by AB-2`]]));
  t('DS-1109 AC3 kept while the hold stands', lifts(run(snap(byKey(held('AB-1', 'AB-9')), { putOffs: [putOff('AB-1', 'q', '/state', 'held')] }))), '[]');
  const off = run(snap(tickets, { putOffs: [putOff('AB-1', 'q', '/state', 'held')], modes: modes('on', { 'reconcile-keyed-waits': 'off' }) }));
  t('DS-1109 AC3 its row off keeps the not-now', j([verbs(off), lifts(off)]), j([j([['AB-1', 'release']]), '[]']));
  // Released by another step (the merge driver, the pass's release-due or outside-hold release, a triage
  // park's lifted holds): the next pass finds it no longer held, and its hold's not-now goes.
  const freed = (x) => run(snap(byKey(x), { putOffs: [putOff('AB-1', `${HELD_PREFIX}: blocked by AB-2`, '/state', 'held'), putOff('AB-1', 'which colour?')] }));
  t('DS-1109 AC3 a hold another step released has its not-now lifted next pass', lifts(freed({ key: 'AB-1', state: 'triaged' })), j([['AB-1', `${HELD_PREFIX}: blocked by AB-2`]]));
  t('DS-1109 AC3 so does one released and since done', lifts(freed({ key: 'AB-1', state: 'done' })), j([['AB-1', `${HELD_PREFIX}: blocked by AB-2`]]));
  const lanePark = (more = {}) => ({ key: 'AB-1', state: 'parked', park: { question: 'lane C — which colour?' }, ...more });
  t('DS-1109 AC3 a triage park whose holds were lifted loses only its hold\'s not-now', lifts(freed(lanePark())), j([['AB-1', `${HELD_PREFIX}: blocked by AB-2`]]));
  t('DS-1109 AC3 a triage park still held behind a blocker keeps it', lifts(freed(lanePark({ held_by: 'AB-9' }))), '[]');
  const shFreed = run({ ...snap(byKey({ key: 'AB-1', state: 'triaged' }), { putOffs: [putOff('AB-1', 'q', '/state', 'held')] }), modes: modes('on', { 'reconcile-keyed-waits': 'shadow' }) });
  t('DS-1109 AC3 at shadow it is said once, nothing lifted', j([lifts(shFreed), shFreed.notes.length]), j(['[]', 1]));
  // The hold put off as its own needs-you item (link:<T>:<B>, unpromoted:<T>:<B>) goes once T no longer
  // waits on B; an item of another blocker, or one whose link still stands, keeps its own.
  const items = [putOff('link:AB-1:AB-2', 'link:AB-1:AB-2 link', '/state', 'link'), putOff('unpromoted:AB-1:AB-2', 'unpromoted:AB-1:AB-2 unpromoted', '/state', 'unpromoted'),
    putOff('link:AB-1:AB-9', 'link:AB-1:AB-9 link', '/state', 'link')];
  const itemRun = (x) => lifts(run(snap(byKey(x), { putOffs: items })));
  t('DS-1109 AC3 a hold\'s link and unpromoted items lose their not-now once it is released', itemRun({ key: 'AB-1', state: 'triaged' }),
    j([['link:AB-1:AB-2', 'link:AB-1:AB-2 link'], ['unpromoted:AB-1:AB-2', 'unpromoted:AB-1:AB-2 unpromoted'], ['link:AB-1:AB-9', 'link:AB-1:AB-9 link']]));
  t('DS-1109 AC3 a hold still behind AB-9 keeps that item, not AB-2\'s', itemRun(held('AB-1', 'AB-9')),
    j([['link:AB-1:AB-2', 'link:AB-1:AB-2 link'], ['unpromoted:AB-1:AB-2', 'unpromoted:AB-1:AB-2 unpromoted']]));
  t('DS-1109 AC3 a link still marked (a cycle) keeps its item', itemRun({ key: 'AB-1', state: 'triaged', cycle_link: 'AB-2|AB-9' }), j([['unpromoted:AB-1:AB-2', 'unpromoted:AB-1:AB-2 unpromoted']]));
  t('DS-1109 AC3 a merge still ordered after AB-2 keeps its items', itemRun({ key: 'AB-1', state: 'done', merge_after: 'AB-2' }), j([['link:AB-1:AB-9', 'link:AB-1:AB-9 link']]));
  t('DS-1109 AC3 an item of a ticket not queued here keeps it', lifts(run(snap(byKey({ key: 'AB-5', state: 'triaged' }), { putOffs: items }))), '[]');
}
{
  // AC4 Done in Jira, its PR still open
  const s = snap(byKey({ key: 'AB-1', state: 'parked', park: { question: 'which colour?' }, result: { pr: 41 } }));
  const r = run(s, { 'merged-pr': { pr: null, open: 41 }, tracker: 'done' });
  const waits = r.actions.filter((a) => a.type === 'wait');
  t('DS-1109 AC4 nothing closes', verbs(r), '[]');
  t('DS-1109 AC4 one item names the open PR', j([waits.length, waits[0]?.cause, waits[0]?.line.includes('PR #41 is still open')]), j([1, 'step', true]));
  t('DS-1861 AC2 that item is the step of whoever has AB-1', j([waits[0]?.key, waits[0]?.whose]), j(['AB-1', true]));
  t('DS-1109 AC4 none while Jira has it open', run(s, { 'merged-pr': { pr: null, open: 41 } }).actions.filter((a) => a.type === 'wait').length, 0);
  const sh = run({ ...s, modes: modes('shadow') }, { 'merged-pr': { pr: null, open: 41 }, tracker: 'done' });
  t('DS-1109 AC4 at shadow it is said once, not put to the person', j([sh.actions.filter((a) => a.type === 'wait').length, sh.notes.length]), j([0, 1]));
  // One the step may not record done (held, claimed, queued) still gets the item, and nothing closes.
  for (const [what, x] of [['held', held('AB-1', 'AB-9', { result: { pr: 41 } })], ['claimed', { key: 'AB-1', state: 'parked', park: { question: 'q', claim: { session: 's1' } }, draft_pr: 41 }], ['queued', { key: 'AB-1', state: 'queued', draft_pr: 41 }]]) {
    const o = run(snap(byKey(x)), { 'merged-pr': { pr: null, open: 41 }, tracker: 'done' });
    const w = o.actions.filter((a) => a.type === 'wait');
    t(`DS-1109 AC4 a ${what} ticket Done in Jira with its PR open is one item naming the PR`, j([verbs(o), w.length, w[0]?.line.includes('PR #41 is still open')]), j(['[]', 1, true]));
  }
  const claimedOn = (more) => ({ key: 'AB-1', state: 'parked', park: { question: 'q', claim: { session: 's1' } }, ...more });
  t('DS-1109 AC4 a claimed ticket whose PR merged is never read in Jira', run(snap(byKey(claimedOn({ result: { pr: 41 } }))), { 'merged-pr': { pr: 41 }, tracker: () => { throw new Error('read'); } }).actions.filter((a) => a.type === 'wait').length, 0);
  t('DS-1109 AC4 nor its PR read with none recorded', run(snap(byKey(claimedOn({ branch: 'b' }))), { 'merged-pr': () => { throw new Error('read'); } }).actions.filter((a) => a.type === 'wait').length, 0);
}
{
  // AC5 recording a ticket done while its PR is open is refused, naming the PR
  const { noteCloseout, openPrOf } = await import('../desk/bin/closeout.mjs');
  const { writeFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dir = scratch('co-');
  const queue = join(dir, 'queue.json');
  // GitHub as the live read finds it: #41 open, #42 merged, #43 closed; any other cannot be read.
  const gh = { 41: 'OPEN', 42: 'MERGED', 43: 'CLOSED' };
  const read = (n) => { if (!gh[n]) throw new Error(`gh pr view ${n}`); return gh[n]; };
  writeFileSync(queue, j({ tickets: {
    'AB-1': { key: 'AB-1', state: 'parked', result: { pr: 41 }, pr_status: { pr: 41, state: 'OPEN' } },
    'AB-2': { key: 'AB-2', state: 'parked', result: { pr: 42 }, pr_status: { pr: 42, state: 'OPEN' } },
    'AB-3': { key: 'AB-3', state: 'parked', draft_pr: 41 },
    'AB-4': { key: 'AB-4', state: 'parked', result: { pr: 43 }, pr_status: { pr: 43, state: 'OPEN' } },
    'AB-5': { key: 'AB-5', state: 'parked', result: { pr: 44 } },
    'AB-7': { key: 'AB-7', state: 'parked', pr_status: { pr: 41, state: 'MERGED', url: 'https://github.com/o/other/pull/41' } },
  } }));
  const co = (ticket, more = {}) => noteCloseout({ queue, state: dir, ticket, read, here: 'https://github.com/o/r', ...more });
  const r = co('AB-1', { how: 'done' });
  t('DS-1109 AC5 a close-out with its PR open is refused, naming the PR', j([r?.pr, /PR #41 is still open/.test(r?.refused ?? '')]), j([41, true]));
  t('DS-1109 AC5 and writes no note', existsSync(join(dir, 'closed-out', 'AB-1.json')), false);
  t('DS-1109 AC5 the PR it says merged is not held open by a stale read', co('AB-1', { pr: 41 })?.refused, undefined);
  t('DS-1109 AC5 another PR it says merged is still refused', co('AB-1', { pr: 40 })?.pr, 41);
  t('DS-1109 AC5 a stored OPEN that GitHub now reads merged is no bar', co('AB-2', { how: 'done' })?.refused, undefined);
  t('DS-1109 AC5 nor one it reads closed', co('AB-4', { how: 'done' })?.refused, undefined);
  t('DS-1109 AC5 a recorded PR never read into the queue is read live', co('AB-3', { how: 'done' })?.pr, 41);
  const unread = co('AB-5', { how: 'done' });
  t('DS-1109 AC5 a PR that cannot be read refuses it, saying so', j([unread?.pr, /#44 could not be read/.test(unread?.refused ?? '')]), j([44, true]));
  t('DS-1109 AC5 a ticket with no PR is no bar', openPrOf({ key: 'AB-6' }, { read }), null);
  t('DS-1109 AC5 another repo\'s PR its status names is not read as this repo\'s', co('AB-7', { how: 'done' })?.refused, undefined);
  // This repo's open draft #41 beside a status kept for another repo's merged #41: the draft is still read.
  const twin = { key: 'AB-8', draft_pr: 41, pr_status: { pr: 41, state: 'MERGED', url: 'https://github.com/o/other/pull/41' } };
  t('DS-1109 AC5 this repo\'s draft of the number another repo\'s status names is still read', openPrOf(twin, { read, here: 'https://github.com/o/r' })?.pr, 41);
  t('DS-1109 AC5 so is its result PR of that number', openPrOf({ ...twin, draft_pr: undefined, result: { pr: 41 } }, { read, here: 'https://github.com/o/r' })?.pr, 41);
}

const quiet = withNoIo(() => run(snap(byKey(held('AB-1', 'AB-2'), { key: 'AB-2', state: 'done', merged_at: at(-1) }))).settles.length);
t('the decision does no IO', j([quiet.out, quiet.threw, quiet.calls]), j([1, null, []]));

process.exit(fails ? 1 : 0);
