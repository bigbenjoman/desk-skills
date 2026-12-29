// suite: pass phase: steps routed to another person (pass/route-steps.mjs decideRouteSteps)
// layer: L1
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { routedGaps } from '../desk/bin/pass/route-gaps-run.mjs';
import { decideRouteSteps } from '../desk/bin/pass/route-steps.mjs';
import { routedOpen, HELD_PREFIX } from '../desk/bin/batch-state.mjs';
import { shownState } from '../desk/bin/desk-q.mjs';
import { withNoIo } from './pass_phase_trap.mjs';
import { routableGaps } from '../desk/bin/fix-tries.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const j = (x) => JSON.stringify(x);

const PASS_AT = '2026-12-09T03:00:00.000Z';
const PEOPLE = { designer: 'Joni Park', 'product-owner': 'Ben Lavender (bigbenjoman)', 'infra-owner': 'Ben Lavender (bigbenjoman)', 'code-reviewer': 'Ben Lavender (bigbenjoman)' };
const byKey = (...ts) => Object.fromEntries(ts.map((x) => [x.key, x]));
const parked = (key, question, park = {}, fields = {}) => ({ key, state: 'parked', lane: 'A', park: { question, since: '2026-12-08T10:00:00.000Z', ...park }, ...fields });
const snap = (tickets, more = {}) => ({ tickets, onJira: true, trackerKeys: new Set(Object.keys(tickets)), perm: 'yes', people: PEOPLE, me: 'Avaneesh Ramasubban', needsRole: {}, passAt: PASS_AT, dry: false, ...more });

const READS = { check: { holds: false }, assignee: { mine: true }, 'ticket-text': { text: '' }, 'resolve-user': { id: 'acc-joni' }, 'resolve-account': (a) => ({ id: a.account }), route: { ok: true }, answer: null, 'assign-back': { ok: true }, requeue: { ok: true, out: '' }, gaps: { gaps: [] }, 'gaps-fix': { ok: true, out: '' } };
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
  t('AC1 a design step is routed: assignee read, ticket text read, user resolved, then routed', j(types(as).filter((x) => !['set', 'report'].includes(x))), j(['assignee', 'ticket-text', 'resolve-user', 'route']));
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
  // A Codex attempt's park is the supervisor's to settle: a role word in a path it quotes is no one's step.
  const login = { name: 'default', codex: { n: 4, name: 'codexmain', label: '#4 Codex pro' } };
  const q = "codex patch: SV-20's changes are left uncommitted in /code/infra-worktrees/SV-20; it waits for the supervisor to check and publish them";
  const as = (park = {}, fields = { login }) => drive(snap(byKey(parked('SV-20', q, park, fields)), { people: { ...PEOPLE, 'infra-owner': 'Joni Park' } }));
  t('a Codex patch waiting to be published is never routed, whatever its path reads as', j(types(as())), '[]');
  t('the same words on a Claude worker\'s park are', types(as({}, {})).includes('route'), true);
  t('one already routed is still settled', types(as({ routed: { to: 'Joni Park', role: 'infra-owner', account: 'acc-joni', ask: q, at: PASS_AT } })).includes('answer'), true);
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

// ---- AC1: a named owner in the ticket text takes the step ----
{
  const desc = 'h2. Problem\nThe empty state says nothing.\n\nCopy owner: Mira Chen\nDesigner: Joni Park';
  const as = drive(snap(byKey(parked('SV-40', 'The fix is new copy for the empty state: what should it say?'))), { 'ticket-text': { text: desc }, 'resolve-user': (a) => ({ id: `acc:${a.name}` }) });
  const r = field(as, 'park.routed');
  t('AC1 the owner the ticket names for a copy step takes it, not the §4 People product owner', j([r?.to, r?.role, r?.account]), j(['Mira Chen', 'ticket-owner', 'acc:Mira Chen']));
  const route = as.find((a) => a.type === 'route');
  t('AC1 its comment says the ticket gives it to them', [route.body.startsWith('Mira Chen, desk needs one step on SV-40 that the ticket gives to you:'), route.body.includes('the ticket names Mira Chen as the owner of this step')].join(), 'true,true');
}
{
  const as = drive(snap(byKey(parked('SV-41', 'Which layout should the card use? A design call.'))), { 'ticket-text': { text: 'The fix is new copy, which the ticket gives to Mira Chen.' } });
  t('AC1 an owner named for another kind of step leaves the role\'s §4 People person', field(as, 'park.routed')?.to, 'Joni Park');
}
{
  const as = drive(snap(byKey(parked('SV-42', 'Who signs off the refund flow?')), { needsRole: { 'SV-42': 'ticket-owner' } }), { 'ticket-text': { text: 'Owned by [~accountid:557058:abc-1]' } });
  t('AC1 needs_role ticket-owner and a Jira mention: that exact account checked, no user search, then routed to it', j([types(as).includes('resolve-user'), as.find((a) => a.type === 'resolve-account')?.account, field(as, 'park.routed')?.account]), j([false, '557058:abc-1', '557058:abc-1']));
  const none = drive(snap(byKey(parked('SV-43', 'Who signs off the refund flow?')), { needsRole: { 'SV-43': 'ticket-owner' } }));
  t('AC1 needs_role ticket-owner where the ticket names no one routes nothing', j(types(none)), j(['assignee', 'ticket-text']));
}
{
  const as = drive(snap(byKey(parked('SV-44', 'A design call: which layout?'))), { 'ticket-text': { why: 'desk-jira get SV-44: HTTP 502' } });
  t('AC1 ticket text not read routes nothing, and says so', j([types(as).includes('route'), lines(as)]), j([false, ['SV-44: its step is for Joni Park (Designer), but its text could not be read for an owner it names (desk-jira get SV-44: HTTP 502): left parked, read again next pass']]));
}
{
  const as = drive(snap(byKey(parked('SV-45', 'Which wording? A product call.')), { people: { ...PEOPLE, 'product-owner': 'you' } }), { 'ticket-text': { text: 'Copy owner: Mira Chen' } });
  t('AC5 a role whose row is the person stays theirs, whoever the ticket names', j(as), '[]');
}
// Only an explicit owner field or a Jira account mention names an owner, and only an exact match routes.
const COPY_PARK = 'The fix is new copy for the empty state: what should it say?';
const byName = (a) => ({ id: `acc:${a.name}` });
{
  const as = drive(snap(byKey(parked('SV-47', COPY_PARK))), { 'ticket-text': { text: 'Go to Settings and change the copy, then hand the copy to Settings > Billing.' }, 'resolve-user': byName });
  t('a free-text "Settings" instruction names no owner: the §4 People product owner takes it', j([as.filter((a) => a.type === 'resolve-user').map((a) => a.name), field(as, 'park.routed')?.to, field(as, 'park.routed')?.role]), j([['Ben Lavender'], 'Ben Lavender', 'product-owner']));
}
{
  const partial = (a) => (a.name === 'Mira' ? { why: 'no Jira user is named exactly "Mira" (partial matches: Mira Chen)' } : byName(a));
  const as = drive(snap(byKey(parked('SV-48', COPY_PARK))), { 'ticket-text': { text: 'Copy owner: Mira' }, 'resolve-user': partial });
  t('a partial name in an owner field is never assigned: it falls back to the §4 People person', j([as.filter((a) => a.type === 'resolve-user').map((a) => a.name), field(as, 'park.routed')?.to, field(as, 'park.routed')?.account]), j([['Mira', 'Ben Lavender'], 'Ben Lavender', 'acc:Ben Lavender']));
  const none = drive(snap(byKey(parked('SV-49', COPY_PARK)), { people: { ...PEOPLE, 'product-owner': 'none' } }), { 'ticket-text': { text: 'Copy owner: Mira' }, 'resolve-user': partial });
  t('with no §4 People person to fall back to, it parks naming who and why', j(field(none, 'park.could_do')), j({ to: 'Mira', role: 'ticket-owner', why: 'no Jira user is named exactly "Mira" (partial matches: Mira Chen)' }));
}
{
  const as = drive(snap(byKey(parked('SV-50', COPY_PARK))), { 'ticket-text': { text: 'Copy owner: [~accountid:557058:gone]' }, 'resolve-account': { why: 'no Jira user has account id 557058:gone' }, 'resolve-user': byName });
  t('a mention that does not resolve exactly is ignored for the §4 People person', j([field(as, 'park.routed')?.to, field(as, 'park.routed')?.account]), j(['Ben Lavender', 'acc:Ben Lavender']));
}
{
  const as = drive(snap(byKey(parked('SV-51', COPY_PARK)), { meAccount: 'acc-me' }), { 'ticket-text': { text: 'Copy owner: [~accountid:acc-me]' } });
  t('AC5 a mention of the person\'s own §1 Jira account id is the person: their step, never routed', j(types(as)), j(['assignee', 'ticket-text']));
  const other = drive(snap(byKey(parked('SV-52', COPY_PARK)), { meAccount: 'acc-me' }), { 'ticket-text': { text: 'Copy owner: [~accountid:acc-other]' } });
  t('a mention of anyone else still routes to them', field(other, 'park.routed')?.account, 'acc-other');
}
{
  // A park frozen on an owner the ticket gave who did not resolve, from before exact matching: decided again by role.
  const frozen = { to: 'Settings', role: 'ticket-owner', why: 'no Jira user matches "Settings"' };
  const as = drive(snap(byKey(parked('SV-53', COPY_PARK, { could_do: frozen }))), { 'resolve-user': byName });
  t('a could_do naming no resolvable person is re-decided by role, with no ticket read', j([types(as).filter((x) => !['set', 'report'].includes(x)), field(as, 'park.routed')?.to, field(as, 'park.routed')?.role]), j([['assignee', 'resolve-user', 'route'], 'Ben Lavender', 'product-owner']));
  const tkt = drive(snap(byKey(parked('SV-54', 'Who signs off the refund flow? A product call.', { could_do: frozen })), { needsRole: { 'SV-54': 'ticket-owner' } }), { 'resolve-user': byName });
  t('one the worker gave to the ticket\'s owner is re-decided by its words\' role', field(tkt, 'park.routed')?.to, 'Ben Lavender');
  const unres = drive(snap(byKey(parked('SV-55', COPY_PARK, { could_do: frozen }))), { 'resolve-user': { why: 'no Jira user matches "Ben Lavender"' } });
  const cd = field(unres, 'park.could_do');
  t('one whose role\'s person does not resolve either is kept by role', j(cd), j({ to: 'Ben Lavender', role: 'product-owner', why: 'no Jira user matches "Ben Lavender"', by_role: true }));
  t('and is not decided again', j(drive(snap(byKey(parked('SV-55', COPY_PARK, { could_do: cd }))))), '[]');
  const noRole = drive(snap(byKey(parked('SV-56', 'Which of the two fixes do you prefer?', { could_do: frozen }))));
  t('one whose words name no role is marked so, once', j(field(noRole, 'park.could_do')), j({ ...frozen, by_role: true }));
  const plain = { to: 'Ben Lavender', role: 'product-owner', why: 'no Jira user matches "Ben Lavender"' };
  t('a could_do for a §4 People person is never decided again', j(drive(snap(byKey(parked('SV-57', COPY_PARK, { could_do: plain }))))), '[]');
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

// ---- AC1: a review gap held on a ticket done on an open PR is routed too ----
const DESIGN_GAP = 'PERSON\'S CALL · AC2: "the card matches the board": which layout the pricing card takes is a design call. Recommended: two columns';
const COPY_GAP = 'PERSON\'S CALL · AC3: "the empty state says why": the wording of the empty-state line is new copy. Recommended: "Nothing yet"';
const onPr = (key, fields = {}) => ({ key, state: 'done', lane: 'A', result: { pr: 77 }, pr_status: { pr: 77, state: 'OPEN', isDraft: true, head: 'abc1234' },
  undraft: { why: 'verdict at abc1234 not clean (sha=abc1234 p0=0 p1=0 p2=0 gaps=1)' }, ...fields });
const gapSnap = (tk, more = {}) => snap(byKey(tk), { gapHeld: new Set([tk.key]), ...more });
{
  const as = drive(gapSnap(onPr('SV-20')), { gaps: { gaps: [DESIGN_GAP] } });
  t('AC1 a review gap that is a design call: gaps read, assignee read, ticket text read, user resolved, then routed', j(types(as).filter((x) => !['set', 'report'].includes(x))), j(['gaps', 'assignee', 'ticket-text', 'resolve-user', 'route']));
  const route = as.find((a) => a.type === 'route');
  t('AC1 its comment quotes the gap and names the PR', [route.body.includes(DESIGN_GAP), route.body.includes('PR #77')].join(), 'true,true');
  const g = field(as, 'gap_step');
  t('AC1 kept on gap_step for that PR, routed to the Designer', j([g?.pr, g?.routed?.to, g?.routed?.role, g?.routed?.account]), j([77, 'Joni Park', 'designer', 'acc-joni']));
}
{
  const as = drive(gapSnap(onPr('SV-21')), { gaps: { gaps: [DESIGN_GAP, 'PERSON\'S CALL · AC4: "it is fast": whether 2s is fast enough. Recommended: yes'] } });
  t('AC5 a gap the person settles keeps every gap on the PR theirs', j(types(as)), j(['gaps']));
  const two = drive(gapSnap(onPr('SV-22')), { gaps: { gaps: [DESIGN_GAP, COPY_GAP] } });
  t('and gaps of two roles are not split between them', j(types(two)), j(['gaps']));
}
{
  t('a ticket done on a PR not held on gaps reads nothing', j(drive(snap(byKey(onPr('SV-23')), { gapHeld: new Set() }))), '[]');
  const as = drive(gapSnap(onPr('SV-24')), { gaps: { why: 'gh pr view 77: HTTP 502' } });
  t('gaps not read are said, and read again next pass', j([types(as), lines(as)[0]]), j([['gaps', 'report'], 'SV-24: PR #77 is held on review gaps, but they could not be read (gh pr view 77: HTTP 502): read again next pass']));
}
{
  const as = drive(gapSnap(onPr('SV-25'), { perm: 'no' }), { gaps: { gaps: [COPY_GAP] }, 'resolve-user': (a) => ({ id: `acc:${a.name}` }) });
  t('AC4 at no the PR\'s gaps stay the person\'s, naming who could take them', j(field(as, 'gap_step')), j({ pr: 77, could_do: { to: 'Ben Lavender', role: 'product-owner' } }));
}
{
  const as = drive(gapSnap(onPr('SV-46')), { gaps: { gaps: [COPY_GAP] }, 'ticket-text': { text: 'Wording owner: Mira Chen' }, 'resolve-user': (a) => ({ id: `acc:${a.name}` }) });
  t('AC1 a review gap goes to the owner the ticket names too', field(as, 'gap_step')?.routed?.to, 'Mira Chen');
}
{
  const ROUTED_GAP = { to: 'Joni Park', role: 'designer', account: 'acc-joni', at: PASS_AT, ask: DESIGN_GAP };
  const tk = onPr('SV-26', { gap_step: { pr: 77, routed: ROUTED_GAP } });
  t('AC2 a PR whose gaps are routed reads as waiting, not needs', shownState({ tickets: { 'SV-26': tk } }, tk), 'waiting');
  t('AC2 and routedOpen names who and since when', routedOpen(tk)?.to, 'Joni Park');
  t('AC2 a route kept for another PR is not this PR\'s', routedOpen({ ...tk, result: { pr: 78 }, pr_status: { ...tk.pr_status, pr: 78 } }), null);
  t('AC2 nor once the PR has merged', routedOpen({ ...tk, pr_status: { ...tk.pr_status, state: 'MERGED' } }), null);
  t('AC2 an unrouted one still needs the person', shownState({ tickets: { 'SV-20': onPr('SV-20') } }, onPr('SV-20')), 'needs');
  const as = drive(snap(byKey(tk)), { answer: { text: 'Two columns.', at: '2026-12-09T05:00:00.000Z' } });
  t('AC3 their answer: assigned back, recorded, then sent to a worker on the PR as the gaps call', j(types(as).filter((x) => x !== 'report' && x !== 'set')), j(['answer', 'assign-back', 'record-answer', 'gaps-fix']));
  t('AC3 the gaps call carries their answer', as.find((a) => a.type === 'gaps-fix')?.answer, 'Joni Park (Designer) answered on the ticket: Two columns.');
  t('AC3 and the route is recorded answered and sent', j([field(as, 'gap_step')?.routed?.answered, field(as, 'gap_step')?.routed?.sent]), j(['2026-12-09T05:00:00.000Z', true]));
  const refused = drive(snap(byKey(tk)), { answer: { text: 'Two columns.', at: PASS_AT }, 'gaps-fix': { ok: false, out: 'refused' } });
  t('AC3 a refused gaps call leaves them answered, not sent', j([field(refused, 'gap_step')?.routed?.answered, field(refused, 'gap_step')?.routed?.sent]), j([PASS_AT, undefined]));
  const spent = onPr('SV-26', { gap_step: { pr: 77, routed: { ...ROUTED_GAP, answered: PASS_AT, sent: true } } });
  t('a route spent on an earlier review leaves new gaps routable', types(drive(gapSnap(spent), { gaps: { gaps: [DESIGN_GAP] } })).includes('route'), true);
  const left = onPr('SV-26', { gap_step: { pr: 77, routed: { ...ROUTED_GAP, answered: PASS_AT } } });
  t('one answered but not sent is not routed again', j(drive(gapSnap(left), { gaps: { gaps: [DESIGN_GAP] } })), '[]');
}

// ---- the gaps read off the PR, and the answer sent as the gaps call (pass/route-gaps-run.mjs routedGaps) ----
{
  const SHA = 'a'.repeat(40);
  const PLACES = { gap: 'AC2', search: "git grep -n 'columns' -- src", places: ['src/a.tsx:4', 'src/b.tsx:9'] };
  const body = `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${SHA} p0=0 p1=0 p2=0 deferred=0 gaps=1 unrefuted=0 partial=0 vendor=codex round=1 -->\n<!-- desk-review:places v=1 gaps=1 items=${j([PLACES])} -->\n\n### Requirement gaps\n- ${DESIGN_GAP}\n`;
  const run = ({ view = () => ({ headRefOid: SHA, reviews: [{ author: { login: 'me' }, body }] }), gapPlaces = 'on', requeue = { ok: true, out: '' }, tk = onPr('SV-31'), gates, carryOf = () => () => false } = {}) => {
    const wrote = [];
    const g = routedGaps({ ticket: () => tk, logins: 'me', view, gapPlaces, gates, carryOf, at: PASS_AT, qTry: (a) => { wrote.push(a); return { ok: true, out: '' }; }, qRun: (a) => { wrote.push(a); return requeue; } });
    return { g, wrote, sent: (answer) => { g.fix('SV-31', answer); return JSON.parse(wrote[0][2].slice('fix='.length)); } };
  };
  const unread = () => { throw new Error('gh pr view 77\nHTTP 502'); };
  t('the routable gaps are read off desk\'s review at the head', j(run().g.gaps('SV-31')), j({ gaps: [DESIGN_GAP] }));
  t('and one that cannot be read gives why', j(run({ view: unread }).g.gaps('SV-31')), j({ why: 'HTTP 502' }));
  const f = run().sent('Joni Park (Designer) answered on the ticket: Two columns.');
  t('DS-2056 AC2 the answer goes to a worker as the gaps call, with the gap, its search and every place', j([f.kind, f.pr, f.at, f.answer.endsWith('Two columns.'), f.gap_lists]), j(['gaps', 77, PASS_AT, true, [{ gap: 'AC2', texts: [DESIGN_GAP], search: PLACES.search, places: PLACES.places }]]));
  const MERGED = 'b'.repeat(40);
  const moved = { view: () => ({ headRefOid: MERGED, reviews: [{ author: { login: 'me' }, body }] }) };
  t('DS-2056 AC2 so it does once a base merge moved the head the review still holds at', j(run({ ...moved, carryOf: (tk, head) => (sha) => tk.key === 'SV-31' && head === MERGED && sha === SHA }).sent('Two columns.').gap_lists), j(f.gap_lists));
  t('DS-2056 AC3 where it no longer holds, the gaps are marked unread', j(run(moved).sent('Two columns.').gap_lists), j([{ unread: true }]));
  const session = { view: () => ({ headRefOid: SHA, reviews: [{ author: { login: 'session' }, body }] }) };
  t('DS-2056 AC2 and on a cloud ticket whose session posted the review', j(run({ ...session, tk: onPr('SV-31', { location: 'cloud', cloud: { pr: 77, opener: 'session' } }) }).sent('Two columns.').gap_lists), j(f.gap_lists));
  // A ready PR whose red gate counts another account's review, desk's own there clean.
  const counted = { gates: { required: ['gate'], advisory: [], stateChecks: [{ name: 'gate', kind: 'approval' }], reviewers: null },
    tk: onPr('SV-31', { pr_status: { pr: 77, state: 'OPEN', isDraft: false, head: SHA, checks: [{ name: 'gate', status: 'completed', conclusion: 'failure', runId: '9', errors: ['1 open requirement gap(s).'] }] } }),
    view: () => ({ headRefOid: SHA, reviews: [{ author: { login: 'me' }, body: body.replace('gaps=1 unr', 'gaps=0 unr').replace(/<!-- desk-review:places[^]*/, '') }, { author: { login: 'agent-pullbot' }, body }] }) };
  t('DS-2056 AC2 and for another account\'s review a red gate counts', j(run(counted).sent('Two columns.').gap_lists), j(f.gap_lists));
  t('DS-2056 AC3 a review it cannot read still sends the answer, the gaps marked unread', j(run({ view: unread }).sent('Two columns.').gap_lists), j([{ unread: true }]));
  t('DS-2056 AC7 with the row off the call names no places', 'gap_lists' in run({ gapPlaces: 'off' }).sent('Two columns.'), false);
  const refused = run({ requeue: { ok: false, out: 'refused' } });
  t('a refused requeue takes the fix back', j([refused.g.fix('SV-31', 'x').ok, refused.wrote.at(-1)]), j([false, ['set', 'SV-31', 'fix=null']]));
}

// ---- which gaps are routable (fix-tries.mjs routableGaps) ----
{
  const review = (...gaps) => `<!-- desk-review -->\n### Requirement gaps\n${gaps.map((g) => `- ${g}`).join('\n')}\n`;
  t('a draft whose gaps are all the person\'s call: each is routable', j(routableGaps(onPr('SV-30'), review(DESIGN_GAP))), j([DESIGN_GAP]));
  t('one with an untagged gap still gets a try: none', j(routableGaps(onPr('SV-30'), review(DESIGN_GAP, 'AC5: "it logs": nothing logs it'))), '[]');
  t('a gap only the person\'s own comment accepts: none', j(routableGaps(onPr('SV-30'), review('PERSON\'S CALL · AC6: "x": y. Recommended: accept it as built'))), '[]');
  t('a PR not held on gaps: none', j(routableGaps(onPr('SV-30', { undraft: null }), review(DESIGN_GAP))), '[]');
}

// ---- a park whose recorded condition already holds is routed to no one ----
{
  const Q = 'A design call: which layout?';
  const waits = (clears) => snap(byKey(parked('SV-60', Q, { clears_when: clears })));
  const RUN = { kind: 'run-completed', run: 41 };
  t('DS-2017 AC3 its condition holds: nothing is routed, recorded or said', j(types(drive(waits(RUN), { check: { holds: true } }))), j(['check']));
  t('DS-2017 AC3 nor recommended at jira-route ask', j(types(drive({ ...waits(RUN), perm: 'ask' }, { check: { holds: true } }))), j(['check']));
  t('DS-2017 AC3 one that does not hold yet is routed as before', types(drive(waits(RUN), { check: { holds: false } })).includes('route'), true);
  const unread = drive(waits(RUN), { check: { error: 'gh run view 41: HTTP 502' } });
  t('DS-2017 AC3 one that cannot be read is not routed this pass, and says so', j([types(unread), lines(unread)]),
    j([['check', 'report'], ['SV-60: its step was not routed, as whether "Actions run 41 completed" already holds could not be read (gh run view 41: HTTP 502): read again next pass']]));
  for (const c of [{ kind: 'none' }, { kind: 'push-ok', branch: 'fix/SV-60' }]) t(`DS-2017 AC3 ${c.kind} is never checked, so it is routed as before`, j([types(drive(waits(c))).includes('check'), types(drive(waits(c))).includes('route')]), j([false, true]));
}

// ---- a dry run reads but writes nothing ----
{
  const as = drive(snap(byKey(parked('SV-1', 'A design call: which layout?')), { dry: true }));
  t('a dry run routes nothing and records nothing', j([types(as).includes('route'), sets(as)]), j([false, []]));
}

// A parked ticket with no park record (held behind another by held_by, as the other-repo hand-over
// leaves one) has no step to route, and does not stop the step for the tickets after it.
{
  const held = { key: 'SV-8', state: 'parked', lane: 'A', held_by: 'SV-9', park: null };
  const as = drive(snap(byKey(held, parked('SV-1', 'A design call: which layout?'))));
  t('a parked ticket with no park routes nothing, and the next park is still routed', j([as.some((a) => a.key === 'SV-8'), field(as, 'park.routed')?.to]), j([false, 'Joni Park']));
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
