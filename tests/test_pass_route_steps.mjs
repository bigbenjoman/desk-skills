// suite: pass phase: steps routed to another person (pass/route-steps.mjs decideRouteSteps)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { decideRouteSteps } from '../desk/bin/pass/route-steps.mjs';
import { routedOpen, HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { shownState } from '../desk/bin/desk-q.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const PASS_AT = '2026-12-09T03:00:00.000Z';
const PEOPLE = { designer: 'Joni Park', 'product-owner': 'Ben Lavender (bigbenjoman)', 'infra-owner': 'Ben Lavender (bigbenjoman)', 'code-reviewer': 'Ben Lavender (bigbenjoman)' };
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const parked = (key, question, park = {}, fields = {}) => ({ key, state: 'parked', lane: 'A', park: { question, since: '2026-12-08T10:00:00.000Z', ...park }, ...fields });
const snap = (tickets, more = {}) => ({ tickets, onJira: true, trackerKeys: new Set(Object.keys(tickets)), perm: 'yes', people: PEOPLE, me: 'Avaneesh Ramasubban', needsRole: {}, passAt: PASS_AT, dry: false, ...more });

const READS = { assignee: { mine: true }, 'resolve-user': { id: 'acc-joni' }, route: { ok: true }, answer: null, 'assign-back': { ok: true }, requeue: { ok: true, out: '' } };
const WRITES = ['set', 'report', 'record-answer'];
function drive(s, answers = {}) {
  const handlers = Object.fromEntries([...Object.keys(READS), ...WRITES].map((type) => [type, (a) => {
    const v = Object.hasOwn(answers, type) ? answers[type] : READS[type];
    return typeof v === 'function' ? v(a) : v;
  }]));
  return runSteps({ name: 'routed steps', snapshot: () => s, decide: decideRouteSteps, handlers, report: { failed: [] } });
}
const types = (as) => as.map((a) => a.type);
const sets = (as) => as.filter((a) => a.type === 'set').flatMap((a) => a.fields);
const lines = (as) => as.filter((a) => a.type === 'report').map((a) => a.line);
const field = (as, name) => { const f = sets(as).find((x) => x.startsWith(`${name}=`)); return f ? JSON.parse(f.slice(name.length + 1)) : undefined; };

// ---- AC1: a step another role takes is routed to that role's person ----
{
  const as = drive(snap(byKey(parked('SV-1', 'Which layout should the pricing card use? This is a design call.'))));
  t('AC1 a design step is routed: assignee read, user resolved, then routed', j(types(as).filter((x) => !['set', 'report'].includes(x))), j(['assignee', 'resolve-user', 'route']));
  const route = as.find((a) => a.type === 'route');
  t('AC1 to the Designer\'s Jira account', route.account, 'acc-joni');
  t('AC1 its comment holds the exact ask', route.body.includes('Which layout should the pricing card use? This is a design call.'), true);
  t('AC1 and why the person cannot take it', route.body.includes('Avaneesh Ramasubban cannot take it: it is a design call'), true);
  t('AC1 and what desk does once it is answered', /records your answer in the ticket's Decisions, assigns SV-1 back to Avaneesh Ramasubban/.test(route.body), true);
  t('AC1 the park records it routed, to whom and since when', j(field(as, 'park.routed')), j({ to: 'Joni Park', role: 'designer', account: 'acc-joni', ask: 'Which layout should the pricing card use? This is a design call.', at: PASS_AT }));
}
{
  const as = drive(snap(byKey(parked('SV-2', 'AC9 needs the live Stripe fees for November, which only the account owner can read.'))), { 'resolve-user': (a) => ({ id: `acc:${a.name}` }) });
  t('AC1 live access is the Infra and security owner\'s', as.find((a) => a.type === 'route')?.account, 'acc:Ben Lavender');
}
{
  const as = drive(snap(byKey(parked('SV-3', 'Write the new empty-state line.')), { needsRole: { 'SV-3': 'product-owner' } }), { 'resolve-user': (a) => ({ id: `acc:${a.name}` }) });
  t('AC1 the park file\'s needs_role names the role', field(as, 'park.routed')?.role, 'product-owner');
}
{
  const as = drive(snap(byKey(parked('SV-4', 'The ticket gives this wording to Joni Park: which headline?'))));
  t('AC1 a §4 People person the park names takes it', field(as, 'park.routed')?.to, 'Joni Park');
}
{
  const as = drive(snap(byKey(parked('SV-5', 'Which layout? A design call.'))), { assignee: { mine: false } });
  t('AC1 only a ticket assigned to the person is routed', j(types(as)), j(['assignee']));
}
{
  const as = drive(snap(byKey(parked('SV-6', 'A design call: which layout?'))), { assignee: { why: 'desk-jira get SV-6: HTTP 502' } });
  t('AC1 an assignee not read routes nothing, and says so', j([types(as).includes('route'), lines(as)]), j([false, ['SV-6: its step is for Joni Park (Designer), but its assignee could not be read (desk-jira get SV-6: HTTP 502): left parked, read again next pass']]));
}
{
  const as = drive(snap(byKey(parked('SV-7', 'A design call: which layout?'))), { route: { why: 'desk-jira assign SV-7: HTTP 403' } });
  t('AC1 a route Jira refused is left parked and records nothing', j([sets(as), lines(as).length]), j([[], 1]));
}
{
  // Assigned, but its comment failed: recorded routed with the comment owed, since the ticket is now theirs.
  const as = drive(snap(byKey(parked('SV-7', 'A design call: which layout?'))), { route: { assigned: true, why: 'desk-jira comment SV-7 failed: HTTP 500' } });
  const r = field(as, 'park.routed');
  t('an assignment whose comment failed is recorded routed, the comment owed', j([r?.to, r?.uncommented, !!r?.body]), j(['Joni Park', 'desk-jira comment SV-7 failed: HTTP 500', true]));
  const next = drive(snap(byKey(parked('SV-7', 'A design call: which layout?', { routed: r }))));
  t('the next pass posts the owed comment before reading for an answer, with no assignee check', j(types(next).filter((x) => x !== 'report')), j(['route', 'answer', 'set']));
  t('and records it posted', j([field(next, 'park.routed')?.uncommented, field(next, 'park.routed')?.body, field(next, 'park.routed')?.to]), j([undefined, undefined, 'Joni Park']));
  const still = drive(snap(byKey(parked('SV-7', 'A design call: which layout?', { routed: r }))), { route: { assigned: true, why: 'HTTP 500' } });
  t('a comment still failing is tried again next pass, with no answer read', j(types(still)), j(['route', 'report']));
}

// ---- AC2: a routed park waits on them, not on the person ----
{
  const tk = parked('SV-1', 'A design call: which layout?', { routed: { to: 'Joni Park', role: 'designer', account: 'acc-joni', at: PASS_AT, ask: 'A design call: which layout?' } });
  t('AC2 a routed park reads as waiting in desk-q, not needs', shownState({ tickets: { 'SV-1': tk } }, tk), 'waiting');
  t('AC2 and routedOpen names who and since when', j(routedOpen(tk)), j({ to: 'Joni Park', role: 'designer', account: 'acc-joni', at: PASS_AT, ask: 'A design call: which layout?' }));
  const plain = parked('SV-9', 'A design call: which layout?');
  t('AC2 an unrouted one still needs the person', shownState({ tickets: { 'SV-9': plain } }, plain), 'needs');
}

// ---- AC3: their answer brings it back ----
const ROUTED = { to: 'Joni Park', role: 'designer', account: 'acc-joni', at: PASS_AT, ask: 'A design call: which layout?' };
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?', { routed: ROUTED }))), { answer: { text: 'Use the two-column one.', at: '2026-12-09T05:00:00.000Z' } });
  t('AC3 an answer: assigned back, recorded, then requeued', j(types(as).filter((x) => x !== 'report')), j(['answer', 'assign-back', 'record-answer', 'requeue']));
  t('AC3 the answer is recorded as theirs', j(as.find((a) => a.type === 'record-answer')), j({ type: 'record-answer', key: 'SV-1', text: 'Use the two-column one.', at: '2026-12-09T05:00:00.000Z', by: 'Joni Park (Designer)' }));
}
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?', { routed: ROUTED }))));
  t('AC3 no answer yet: nothing moves', j(types(as)), j(['answer']));
}
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?', { routed: ROUTED }))), { answer: { text: 'Two columns.', at: PASS_AT }, 'assign-back': { why: 'HTTP 500' } });
  t('AC3 not assigned back: nothing recorded, tried again next pass', j(types(as)), j(['answer', 'assign-back', 'report']));
}
{
  const as = drive(snap(byKey(parked('SV-1', 'lane C: a design call: which layout?', { routed: ROUTED }, { lane: 'C' }))), { answer: { text: 'Two columns.', at: '2026-12-09T05:00:00.000Z' } });
  t('AC3 a lane left for a person is not requeued, its answer kept', j([types(as).includes('requeue'), field(as, 'park.routed')?.answered]), j([false, '2026-12-09T05:00:00.000Z']));
}

// ---- AC4: jira-route ask and no ----
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?')), { perm: 'ask' }));
  const r = field(as, 'park.route');
  t('AC4 at ask nothing is routed', types(as).includes('route'), false);
  t('AC4 the drafted comment and assignee are recorded as the recommendation', j([r?.to, r?.account, r?.body.includes('A design call: which layout?')]), j(['Joni Park', 'acc-joni', true]));
  const again = drive(snap(byKey(parked('SV-1', 'A design call: which layout?', { route: r })), { perm: 'ask' }));
  t('AC4 and it is asked once', j(again), '[]');
}
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?')), { perm: 'no' }));
  t('AC4 at no it parks as today, naming who could take the step', j([types(as).includes('route'), types(as).includes('resolve-user'), field(as, 'park.could_do')]), j([false, false, { to: 'Joni Park', role: 'designer' }]));
}
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?'))), { 'resolve-user': { why: '2 Jira users match "Joni Park" (Joni Park, Joni Park)' } });
  t('AC4 a name that resolves to several users parks as today, naming them and why', j(field(as, 'park.could_do')), j({ to: 'Joni Park', role: 'designer', why: '2 Jira users match "Joni Park" (Joni Park, Joni Park)' }));
}

// ---- AC5: the person's own steps are not routed ----
for (const q of ['Approve the migration? awaiting approval', 'Sign in to the browser profile on your machine, then resume', 'Which colour do you want? It needs your answer.']) {
  const as = drive(snap(byKey(parked('SV-8', q))));
  t(`AC5 not routed: "${q}"`, j(as), '[]');
}
{
  const as = drive(snap(byKey(parked('SV-8', 'A design call: which layout?')), { needsRole: { 'SV-8': 'you' } }));
  t('AC5 needs_role "you" is the person\'s', j(as), '[]');
}
{
  const as = drive(snap(byKey(parked('SV-8', 'Which wording? A product call.')), { people: { ...PEOPLE, 'product-owner': 'you' } }));
  t('AC5 a role whose row is the person stays theirs', j(as), '[]');
}
{
  const gated = parked('SV-8', 'A design call: which layout?', { approve: { kind: 'jira-comment', target: 'SV-8', body: 'x' } });
  t('AC5 a gated write awaiting approval stays the person\'s', j(drive(snap(byKey(gated)))), '[]');
  const held = parked('SV-8', `${HELD_PREFIX}: blocked by SV-2 — a design call`, {}, { held_by: 'SV-2' });
  t('a hold is never routed', j(drive(snap(byKey(held)))), '[]');
  t('nor anything without Jira', j(drive(snap(byKey(parked('SV-8', 'A design call: which layout?')), { onJira: false }))), '[]');
}

// ---- a dry run reads but writes nothing ----
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?')), { dry: true }));
  t('a dry run routes nothing and records nothing', j([types(as).includes('route'), sets(as)]), j([false, []]));
}

// The decision starts no process and writes no file.
{
  const { out, threw, calls } = withNoIo(() => [
    drive(snap(byKey(parked('SV-1', 'A design call: which layout?')))),
    drive(snap(byKey(parked('SV-1', 'A design call: which layout?', { routed: ROUTED }))), { answer: { text: 'Two columns.', at: PASS_AT } }),
  ].map((as) => as.length));
  t('the decision returns its actions', out.every((n) => n > 0), true);
  t('and starts no process and writes no file on the way', j([threw, calls]), '[null,[]]');
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
