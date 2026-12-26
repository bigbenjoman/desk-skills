// suite: triage rules (the checks that settle a ticket, or set its lane, before the model reads it)
// layer: L1
import { rulesVerdict, hardLane, rulesMode, rulesPath, RULES_EXIT } from '../desk/bin/triage-rules.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

// The mode: off, shadow or on; unset or anything else is shadow.
t('mode unset, empty, TODO or a word is shadow', [rulesMode(undefined), rulesMode(''), rulesMode('TODO'), rulesMode('soon')], ['shadow', 'shadow', 'shadow', 'shadow']);
t('mode on, off and shadow are read, any case', [rulesMode('on'), rulesMode(' OFF '), rulesMode('Shadow')], ['on', 'off', 'shadow']);
t('the record sits beside the triage record', rulesPath('/s', 'DS-1'), '/s/triage/DS-1.rules.json');
t('a settled verdict exits 4', RULES_EXIT, 4);

const other = { slug: 'o__other', ghRepo: 'o/other', root: '/r/other' };
const placement = (r) => (r === 'o/other' ? other : r === 'o/nowhere' ? { unknown: true } : r === 'o/twice' ? { unknown: true, slugs: ['a__x', 'b__x'] } : null);

// AC1: a Repository field naming another set-up repo routes there.
t('AC1 another set-up repo routes there', rulesVerdict({ repository: 'o/other' }, { placement }),
  { verdict: 'route', why: 'its Repository field names o/other', repo: other });
t('AC1 the route wins over blocking lint and open blockers', rulesVerdict({ repository: 'o/other', lint: [{ severity: 'blocking', rule: 'criteria', message: 'no criteria' }], blockers: [{ key: 'X-1', category: 'new' }] }, { placement })?.verdict, 'route');
t('AC1 this repo, or no Repository field, settles nothing', [rulesVerdict({ repository: 'o/here' }, { placement }), rulesVerdict({}, { placement })], [null, null]);

// AC2: a repo not set up is refused, in one line.
const nowhere = rulesVerdict({ repository: 'o/nowhere' }, { placement });
t('AC2 a repo not set up is refused', nowhere?.verdict, 'refuse');
t('AC2 its reason is one line naming the repo', [nowhere.why.includes('o/nowhere'), nowhere.why.includes('\n')], [true, false]);
t('AC2 a repo several configs claim names them', rulesVerdict({ repository: 'o/twice' }, { placement }).why.includes('several are (a__x, b__x)'), true);

// DS-1922: a promise finding raised in another repo is refused, by slug or by hash, and one raised here is not.
{
  const { raisedHash } = await import('../desk/bin/raised-in.mjs');
  const v = (raised_in, extra = {}) => rulesVerdict({ raised_in, ...extra }, { slug: 'o__here', placement });
  t('DS-1922 AC1 a promise finding another repo raised is refused, naming that repo', [v(['o__other'])?.verdict, v(['o__other']).why.startsWith('its promise finding was raised in o__other, not in o__here, ')], ['refuse', true]);
  t('DS-1922 AC1 so is one naming another repo by its hash', v([raisedHash('o__other')])?.verdict, 'refuse');
  t('DS-1922 AC1 one raised here, by slug or hash, settles nothing', [v(['o__here']), v([raisedHash('o__here')]), v(undefined)], [null, null, null]);
  t('DS-1922 a Repository field naming another set-up repo still routes first', v(['o__other'], { repository: 'o/other' })?.verdict, 'route');
}

// AC4: a blocking lint finding refuses with its line.
const lint = (rule, message, severity = 'blocking') => ({ severity, rule, message });
t('AC4 a blocking finding refuses with its line', rulesVerdict({ lint: [lint('criteria', 'no acceptance criteria')] }),
  { verdict: 'refuse', why: 'lint (blocking): no acceptance criteria' });
t('AC4 two findings are both named', rulesVerdict({ lint: [lint('criteria', 'a'), lint('size', 'b')] }).why, 'lint (blocking): a; lint (blocking): b');
t('AC4 a warning settles nothing', rulesVerdict({ lint: [lint('criteria', 'meh', 'warning')] }), null);
t('AC4 a design finding on a canvas no worker can read is admitted parked, not refused',
  rulesVerdict({ lint: [lint('design', 'design https://c/1 not saved')], design: { canvases: [{ url: 'https://c/1' }] } }), null);
t('AC4 a design finding on a saved canvas still refuses',
  rulesVerdict({ lint: [lint('design', 'design https://c/1 not saved')], design: { canvases: [{ url: 'https://c/1', saved: true }] } })?.verdict, 'refuse');
t('AC4 an issue or ticket file has its criteria and design filled by /desk-admit',
  ['issue', 'work-id', 'slug', 'tracker'].map((kind) => rulesVerdict({ lint: [lint('criteria', 'none'), lint('design', 'none')] }, { kind, fills: true })?.verdict ?? null),
  [null, null, null, 'refuse']);
t('AC4 outside a by-hand admission nothing fills them, so an issue or ticket file refuses on them',
  ['issue', 'work-id', 'slug'].map((kind) => rulesVerdict({ lint: [lint('criteria', 'none'), lint('design', 'none')] }, { kind })?.verdict ?? null),
  ['refuse', 'refuse', 'refuse']);
// DS-1230: /desk-admit fills a Jira ticket's missing "No UI." line, and its unset Size where §4 Size field
// is set (ticket-fill.mjs fillJira), from what the model finds, so neither refuses before it.
const noUi = lint('design', 'no design link and no "No UI." line: put the Figma or Claude Design URL in a Design section, or write "No UI." (or "Terminal output only.") there');
const unsized = lint('size', 'Size is unset: set the Size field (XS, S, M, L or XL)');
t('AC4 a Jira ticket missing only its "No UI." line or Size is left for the model to fill',
  rulesVerdict({ lint: [noUi, unsized] }, { kind: 'tracker', sizeField: 'customfield_10001', fills: true }), null);
t('AC4 with no Size field set, an unset Size still refuses a Jira ticket',
  rulesVerdict({ lint: [noUi, unsized] }, { kind: 'tracker', fills: true })?.why, `lint (blocking): ${unsized.message}`);
t('AC4 a Jira ticket still refuses on missing criteria',
  rulesVerdict({ lint: [noUi, lint('criteria', 'no acceptance criteria')] }, { kind: 'tracker', sizeField: 'customfield_10001', fills: true })?.why, 'lint (blocking): no acceptance criteria');
t('DS-1815 AC1 but for the unblock pass, whose admit writes them, the model triages it, and still refuses on any other finding',
  [[lint('criteria', 'no acceptance criteria')], [lint('criteria', 'none'), lint('open-decision', 'TBD')]].map((l) => rulesVerdict({ lint: l }, { kind: 'tracker', fills: 'criteria' })?.why ?? null), [null, 'lint (blocking): TBD']);
t('AC4 in standing intake or push (no fills) a Jira ticket missing its "No UI." line or Size refuses with the lint line',
  rulesVerdict({ lint: [noUi, unsized] }, { kind: 'tracker', sizeField: 'customfield_10001' })?.why, `lint (blocking): ${noUi.message}; lint (blocking): ${unsized.message}`);
t('AC4 an issue still refuses on other blocking rules',rulesVerdict({ lint: [lint('size', 'no size')] }, { kind: 'issue' })?.verdict, 'refuse');
t('unread facts or lint settle nothing', [rulesVerdict({ facts_error: 'x', lint: [lint('c', 'm')] }), rulesVerdict({ lint_error: 'x', lint: [lint('c', 'm')] })], [null, null]);
const step = { stepLabels: ['ben-step'], inputLabels: ['ben-input'] };
t("a ticket labelled as the person's step is admitted parked whatever its lint", rulesVerdict({ labels: ['Ben-Step'], lint: [lint('c', 'm')] }, step), null);
t("the person's step label still routes", rulesVerdict({ labels: ['ben-step'], repository: 'o/other' }, { ...step, placement })?.verdict, 'route');

// AC5: a Blocks link to a ticket not landed holds on it.
const b = (key, category = 'new', extra = {}) => ({ key, category, summary: `do ${key}`, type: 'Story', ...extra });
t('AC5 an open blocker outside any batch holds', rulesVerdict({ blockers: [b('X-1')] }),
  { verdict: 'hold', until: ['X-1'], why: 'blocked by X-1, outside any batch, not yet landed: held until it lands' });
t('AC5 a Done blocker not on the base holds', rulesVerdict({ blockers: [b('X-1', 'done')] }, { landed: () => false })?.until, ['X-1']);
t('AC5 a Done blocker on the base settles nothing', rulesVerdict({ blockers: [b('X-1', 'done')] }, { landed: () => true }), null);
t('AC5 a Done blocker whose landing cannot be read settles nothing', rulesVerdict({ blockers: [b('X-1', 'done'), b('X-2')] }, { landed: () => null }), null);
t('AC5 onto a named base (admit --base), an open blocker settles nothing: holdsFor frees one already there', rulesVerdict({ blockers: [b('X-1')] }, { ontoBase: true }), null);
t('AC5 onto a named base, a Done blocker not on it still holds', rulesVerdict({ blockers: [b('X-1', 'done')] }, { ontoBase: true, landed: () => false })?.until, ['X-1']);
t('AC5 two blockers are both named', rulesVerdict({ blockers: [b('X-1'), b('X-2', 'done')] }, { landed: () => false }).why, 'blocked by X-1, X-2, outside any batch, not yet landed: held until each lands');
t('AC5 a blocker in this admission or a live batch waits there, not here',
  [rulesVerdict({ blockers: [b('X-1')] }, { peers: ['X-1'] }), rulesVerdict({ blockers: [b('X-1')] }, { inBatch: (k) => k === 'X-1' })], [null, null]);
t("AC5 a blocker that is the person's step settles nothing", [
  rulesVerdict({ blockers: [b('X-1', 'new', { labels: ['ben-step'] })] }, step),
  rulesVerdict({ blockers: [b('X-1', 'new', { type: 'Task', summary: 'Apply the migration' })] }),
], [null, null]);
t('AC5 blocking lint refuses before a hold', rulesVerdict({ lint: [lint('c', 'm')], blockers: [b('X-1')] })?.verdict, 'refuse');
t('no record settles nothing', [rulesVerdict(null), rulesVerdict('x')], [null, null]);

// AC6: a hard lane rule sets lane C.
t('AC6 size L and XL are lane C', [hardLane({ size: 'L' })?.lane, hardLane({ size: 'xl' })?.lane], ['C', 'C']);
t('AC6 the size reason names it', hardLane({ size: 'XL' }).why.startsWith('size XL: '), true);
t('AC6 a pending priority proposal is lane C, naming its value', hardLane({ size: 'S', priority_proposal: { to: 'P1' } }),
  { lane: 'C', why: 'a pending priority proposal (to P1) on it, which a person settles before a worker takes it' });
t('AC6 size S or M with no proposal sets nothing', [hardLane({ size: 'S' }), hardLane({ size: 'M', priority_proposal: null }), hardLane(null)], [null, null, null]);

// AC5: intake checks a held ticket's typed condition in code (holdStill), with no triage.
const { holdStill, modelCalls, epicCallsLine } = await import('../desk/bin/intake.mjs');
const cat = (m) => (k) => m[k] ?? null;
const held = { outcome: 'held', until: ['X-1', 'X-2'], base: 'main' };
t('AC5 a hold holds while a blocker is open in Jira', holdStill(held, 'main', { category: cat({ 'X-1': 'new', 'X-2': 'done' }), landed: () => true }),
  { holds: true, why: 'X-1 is not done' });
t('AC5 a hold holds while a Done blocker is not on the base', holdStill(held, 'main', { category: cat({ 'X-1': 'done', 'X-2': 'done' }), landed: (k) => k !== 'X-2' }),
  { holds: true, why: 'X-2 is done but not on main yet' });
t('AC5 a hold whose blocker cannot be read holds, to check again', [
  holdStill(held, 'main', { category: () => null, landed: () => true }).holds,
  holdStill(held, 'main', { category: () => 'done', landed: () => null }).holds,
], [true, true]);
t('AC5 a hold clears once each blocker is Done and on the base', holdStill(held, 'main', { category: () => 'done', landed: () => true }), { holds: false });
t('AC5 the base the hold names is the one checked', (() => { let on = null; holdStill(held, 'feat/x', { category: () => 'done', landed: (k, b) => { on = b; return true; } }); return on; })(), 'feat/x');
// An epic is never transitioned to Done, so a hold on one outside any batch lifts once its batch recorded
// its epic PR merged, as the pass's outside holds read it (batches.mjs epicMerged).
const onEpic = { outcome: 'held', until: ['E-1'], base: 'main' };
t('AC5 a hold on an epic not Done holds while its epic PR has not merged',
  holdStill(onEpic, 'main', { category: () => 'indeterminate', landed: () => true, epic: () => false }), { holds: true, why: 'E-1 is not done' });
t('AC5 a hold on an epic not Done clears once its epic PR merged',
  holdStill(onEpic, 'main', { category: () => 'indeterminate', landed: () => false, epic: (k) => k === 'E-1' }), { holds: false });
t('AC5 an epic merged frees only itself', holdStill(held, 'main', { category: () => 'new', landed: () => true, epic: (k) => k === 'X-1' }),
  { holds: true, why: 'X-2 is not done' });
// The rule that held it reads the same epicMerged as holdStill: with the row at on, a ticket blocked only by
// an epic whose promotion merged (Jira not Done) is not held, so holdStill's release is not undone by the
// rule holding it again on the next intake (the release-and-hold loop).
{
  const epicB = { key: 'E-1', category: 'indeterminate', summary: 'the epic', type: 'Epic' };
  let merged = false;
  const reader = (k) => k === 'E-1' && merged;
  const intake = (entry) => {
    if (entry?.outcome === 'held' && holdStill(entry, 'main', { category: () => 'indeterminate', landed: () => true, epic: reader }).holds) return entry;
    const v = rulesVerdict({ blockers: [epicB] }, { epicMerged: reader });
    const settles = rulesMode('on') === 'on' && !!v;
    return settles && v.verdict === 'hold' ? { outcome: 'held', until: v.until, base: 'main' } : { outcome: 'triaged' };
  };
  const first = intake(null);
  t('AC5 before its epic PR merges, an open epic blocker holds by rule', first, { outcome: 'held', until: ['E-1'], base: 'main' });
  merged = true;
  t('AC5 at on, a ticket blocked only by an epic whose promotion merged (Jira not Done) is not held',
    rulesVerdict({ blockers: [epicB] }, { epicMerged: reader }), null);
  const second = intake(first);
  t('AC5 the intake after the merge releases the hold and the rule does not hold it again', second, { outcome: 'triaged' });
  t('AC5 and a further intake does not hold it either: no loop', intake(second), { outcome: 'triaged' });
  t('AC5 an epic merged frees only itself in the rule too',
    rulesVerdict({ blockers: [epicB, b('X-1')] }, { epicMerged: reader })?.until, ['X-1']);
}
const { epicMerged } = await import('../desk/bin/batches.mjs');
const epicQ = (merged_at) => ({ epic: 'E-1', base: 'feat/e-1', promotion: { pr: 7, merged_at } });
t("epicMerged reads the epic's own batch's recorded merge",
  [epicMerged('E-1', { own: epicQ('2026-12-01T00:00:00Z') }), epicMerged('E-1', { own: epicQ(null) }), epicMerged('E-1', { own: { ...epicQ('x'), feature: true } })],
  [true, false, false]);
t('epicMerged outside a repo finds no batch', epicMerged('E-1', { own: { epic: 'E-2' }, slug: null }), false);
// AC7: every admission's model calls, a failed triage's included, and an epic's start.
t('AC7 a rule makes none, a record says its own, a failed triage the count it left',
  [modelCalls({ rule: {} }), modelCalls({ rec: { model_calls: 2 }, calls: 5 }), modelCalls({ why: 'failed', calls: 1 }), modelCalls({ why: 'failed', calls: null }), modelCalls({ rec: {} })],
  [0, 2, 1, null, 0]);
t("AC7 an epic's admission adds what starting its feature batch called",
  [epicCallsLine('E-1', { rec: { model_calls: 1 } }, { model_calls: 3 }), epicCallsLine('E-1', { why: 'x', calls: null }, { model_calls: 2 })],
  ["triage: epic E-1's admission made 4 model calls (3 starting its feature batch)", "triage: epic E-1's admission made an unknown number of model calls (2 starting its feature batch)"]);

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
