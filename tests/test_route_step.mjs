// suite: route-step (a parked step only another person can take, routed to them in Jira)
// layer: L1
// covers: desk/bin/route-step.mjs
// stepRole, ownerOf and routeBody on §4 People rows; answerOf on Jira comments; resolveAccount,
// routeTicket and assignBack on a stubbed desk-jira; routeIdle on the person's own tickets the
// free-slot listing leaves out, with a scratch state folder; candidates' left-out entries it reads; and
// needs-you's routed items. Scratch directories only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepRole, stepOwner, ownerOf, nameOf, routeBody, routeMarker, answerOf, answerDecision, resolveAccount, routeTicket, assignBack, routeIdle, readRouted, routedAnswered, routedWaiting, idleOwner, peopleRows, ROLES, ROUTED_FILE, namedOwners, ticketOwner, ownerFor, readTicketText, TICKET_ROLE } from '../desk/bin/route-step.mjs';
import { CONFIG_ROWS } from '../desk/bin/desk-env.mjs';
import { listCandidates, leftOut, OUTSIDE_WHY } from '../desk/bin/candidates.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const PEOPLE = { designer: 'none', 'product-owner': 'Ben Lavender (bigbenjoman)', 'infra-owner': 'Sadegh Ops; infra paths: cdk/**', 'code-reviewer': 'Ben Lavender (bigbenjoman)' };
const ME = 'Avaneesh Ramasubban';

// ---- who a step is for ----
t('a row\'s person by name', [nameOf('Ben Lavender (bigbenjoman)'), nameOf('Sadegh Ops; infra paths: cdk/**'), nameOf('Joni @joni')], ['Ben Lavender', 'Sadegh Ops', 'Joni']);
t('AC1 new copy is the product owner\'s', stepRole({ text: 'The fix is new copy for the empty state: what should it say?', people: PEOPLE, me: ME }), 'product-owner');
t('AC1 a Clerk template outside the repo is infra\'s', stepRole({ text: 'The fix is in a Clerk email template outside the repo.', people: PEOPLE, me: ME }), 'infra-owner');
t('AC1 a review account\'s round is the code reviewer\'s', stepRole({ text: 'Recount the gap with a PullBot --full round on the reviewer account.', people: PEOPLE, me: ME }), 'code-reviewer');
t('AC1 a person the park names takes it', stepRole({ text: 'Ask Sadegh Ops which bucket policy applies.', people: PEOPLE, me: ME }), 'infra-owner');
t('AC1 needs_role wins over the words', stepRole({ needsRole: 'code-reviewer', text: 'new copy', people: PEOPLE, me: ME }), 'code-reviewer');
t('AC1 a design call goes to the product owner where the Designer row is none', stepOwner({ text: 'A design call: which layout?', people: PEOPLE, me: ME }), { role: 'product-owner', label: 'Product owner', name: 'Ben Lavender' });
t('AC5 an answer, an approval or a run on their machine is the person\'s', ['Which colour? I need your answer.', 'awaiting approval: the Jira comment', 'Run the import on your machine and resume'].map((text) => stepRole({ text, people: PEOPLE, me: ME })), [null, null, null]);
t('AC5 needs_role you is the person\'s', stepRole({ needsRole: 'you', text: 'a design call', people: PEOPLE, me: ME }), null);
t('AC5 words naming no role stay the person\'s', stepRole({ text: 'Which of the two fixes do you prefer?', people: PEOPLE, me: ME }), null);
t('AC5 a row naming the person, or unset, routes nothing', [ownerOf('product-owner', { 'product-owner': 'you' }), ownerOf('product-owner', { 'product-owner': `${ME} (avr)` }, { me: ME }), ownerOf('infra-owner', { 'infra-owner': 'TODO' }), ownerOf('infra-owner', {})], [null, null, null, null]);

// ---- the comment ----
{
  const owner = { role: 'product-owner', label: 'Product owner', name: 'Ben Lavender' };
  const body = routeBody({ key: 'SV-1682', owner, ask: 'Which line replaces "No results"?', person: ME });
  t('AC1 the comment names them, the exact ask, why, and what desk does after', body.split('\n\n'), [
    'Ben Lavender, desk needs one step on SV-1682 that config gives to you as Product owner: Which line replaces "No results"?',
    `${ME} cannot take it: it is a product or wording call, which config §4 People gives to the Product owner.`,
    `Answer with a comment on this ticket. Desk then records your answer in the ticket's Decisions, assigns SV-1682 back to ${ME} and carries on with it, with no step from ${ME}.`,
    '(SV-1682/desk-route)',
  ]);
  t('the answer kept as a Decisions entry, one line', answerDecision({ text: 'Use\n"Nothing here yet".', by: 'Ben Lavender (Product owner)', at: '2026-12-09T05:00:00.000Z' }), '* 2026-12-09 Ben Lavender (Product owner) answered on the ticket: Use "Nothing here yet".');
}

// ---- AC3: their answer ----
{
  const routed = { account: 'acc-ben', at: '2026-12-09T03:00:00.000Z' };
  const c = (who, created, body) => ({ author: { accountId: who }, created, body });
  const comments = [c('acc-ben', '2026-12-09T02:00:00.000+0000', 'before the route'), c('acc-me', '2026-12-09T04:00:00.000+0000', 'the person nudging'),
    c('acc-ben', '2026-12-09T05:00:00.000+0000', 'Use "Nothing here yet".'), c('acc-ben', '2026-12-09T06:00:00.000+0000', `desk echo ${routeMarker('SV-1')}`)];
  t('AC3 their latest comment after the route is the answer, not desk\'s or anyone else\'s', answerOf(comments, routed), { text: 'Use "Nothing here yet".', at: '2026-12-09T05:00:00.000Z' });
  t('AC3 none yet', answerOf(comments.slice(0, 2), routed), null);
}

// ---- the Jira calls, on a stubbed desk-jira ----
function jira(answers) {
  const calls = [];
  const run = (args) => { calls.push(args.join(' ')); const a = answers[args[0]]; return typeof a === 'function' ? a(args) : a ?? { status: 0, stdout: '' }; };
  return { calls, run };
}
{
  const j = jira({ users: { status: 0, stdout: 'acc-1\tBen Lavender\nacc-2\tBen Lavender-Smith\n' } });
  t('a name with one exact match resolves to it', resolveAccount('Ben Lavender', j.run), { id: 'acc-1' });
  t('several matches do not resolve, naming them', resolveAccount('Ben', jira({ users: { status: 0, stdout: 'acc-1\tBen A\nacc-2\tBen B\n' } }).run), { why: '2 Jira users match "Ben" (Ben A, Ben B)' });
  t('none does not resolve', resolveAccount('Nobody', jira({ users: { status: 0, stdout: '' } }).run), { why: 'no Jira user matches "Nobody"' });
}
{
  const j = jira({ comments: { status: 0, stdout: '[]' } });
  t('AC1 a route assigns with --route, then comments', [routeTicket('SV-1', 'acc-1', 'the ask', j.run), j.calls], [{ ok: true }, ['assign SV-1 acc-1 --route', 'comments SV-1 --json', 'comment SV-1 the ask']]);
  const again = jira({ comments: { status: 0, stdout: JSON.stringify([{ body: `x ${routeMarker('SV-1')}` }]) } });
  t('a route already commented is not commented twice', [routeTicket('SV-1', 'acc-1', 'the ask', again.run), again.calls], [{ ok: true }, ['assign SV-1 acc-1 --route', 'comments SV-1 --json']]);
  const refused = jira({ assign: { status: 1, stderr: 'desk-jira: HTTP 403' } });
  t('an assignment Jira refused is not commented', [routeTicket('SV-1', 'acc-1', 'b', refused.run).why, refused.calls.length], ['desk-jira assign SV-1 acc-1 --route: desk-jira: HTTP 403', 1]);
  const failed = jira({ comments: { status: 0, stdout: '[]' }, comment: { status: 1, stderr: 'desk-jira: HTTP 500' } });
  t('an assignment whose comment failed says it is assigned, so it is recorded', routeTicket('SV-1', 'acc-1', 'b', failed.run), { assigned: true, why: 'desk-jira comment SV-1 failed: desk-jira: HTTP 500' });
  const b = jira({});
  t('AC3 assigned back to the person\'s account', [assignBack('SV-1', b.run, 'acc-me'), b.calls], [{ ok: true }, ['assign SV-1 acc-me']]);
  t('AC3 an assignment back Jira refused says so', assignBack('SV-1', jira({ assign: { status: 1, stderr: 'HTTP 403' } }).run, 'acc-me'), { why: 'desk-jira assign SV-1 back: HTTP 403' });
}
t('AC1 every role desk routes to is a row desk-env reads', Object.keys(ROLES).filter((id) => !CONFIG_ROWS[id]), []);
t('AC1 and peopleRows keeps each row as config gives it', peopleRows((id) => `${id} person`), { designer: 'designer person', 'product-owner': 'product-owner person', 'infra-owner': 'infra-owner person', 'code-reviewer': 'code-reviewer person' });

// ---- AC6: the person's own tickets the listing leaves out ----
{
  const issue = (key, summary, assignee) => ({ key, fields: { issuetype: { name: 'Task' }, summary, issuelinks: [], assignee: assignee ? { accountId: assignee } : null } });
  const issues = [issue('SV-10', 'Rotate the Stripe keys', 'me'), issue('SV-11', 'Decide whether to adopt the new pricing policy', null)];
  const reads = { search: (jql) => ({ ok: true, issues: issues.filter((i) => (/currentUser/.test(jql) ? i.fields.assignee : !i.fields.assignee)), more: false }), description: () => ({ ok: true, text: '' }),
    mergedPrs: () => [], commits: () => [], openPrs: () => [], recent: () => [], queued: () => new Set(), liveEpics: () => new Set() };
  const r = listCandidates({ project: 'SV', priority: [], reads });
  t('AC6 the person\'s own left out as outside work is marked for routing, an unassigned one is not', r.left.map((l) => [l.key, !!l.own]), [['SV-10', true], ['SV-11', false]]);
  t('AC6 an answered one is outside work no longer', [leftOut(issues[0], {}), leftOut(issues[0], { answered: new Set(['SV-10']) })], [`${OUTSIDE_WHY} ("Rotate" in its summary)`, null]);
  t('AC6 a decision is the product owner\'s, access the infra owner\'s', [idleOwner({ summary: 'Pick a plan', why: `${OUTSIDE_WHY} ("decide" in its summary)` }, PEOPLE)?.role, idleOwner({ summary: 'Turn on the WAF', why: `${OUTSIDE_WHY} ("WAF" in its summary)` }, PEOPLE)?.role], ['product-owner', 'infra-owner']);
  t('AC5 a left-out ticket that reads as the person\'s own step is not routed', idleOwner({ summary: 'Approve the pricing policy', why: `${OUTSIDE_WHY} ("policy" in its summary)` }, PEOPLE), null);
}
{
  const S = scratch('route-idle-');
  const state = join(S, 'state');
  mkdirSync(state, { recursive: true });
  const left = [{ key: 'SV-10', why: `${OUTSIDE_WHY} ("keys" in its summary)`, summary: 'Rotate the Stripe keys' }];
  const calls = [];
  const io = (more = {}) => ({ text: () => ({ text: '' }), resolve: (n) => { calls.push(`resolve ${n}`); return { id: 'acc-sadegh' }; }, route: (k, a) => { calls.push(`route ${k} ${a}`); return { ok: true }; },
    comments: () => ({ comments: [] }), assignBack: (k) => { calls.push(`back ${k}`); return { ok: true }; }, record: (k, a, by) => calls.push(`record ${k} ${by}`), ask: (text, k) => calls.push(`ask ${k}`), ...more });
  const now = Date.parse('2026-12-09T03:00:00Z');
  const lines = routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io() });
  t('AC6 at yes it is routed to the infra owner', [calls, lines], [['resolve Sadegh Ops', 'route SV-10 acc-sadegh'], ['SV-10: left out as outside work: routed to Sadegh Ops (Infra and security owner) in Jira, with the ask as a comment; it waits on them, not on you']]);
  t('AC6 and kept, once', [readRouted(state)['SV-10']?.routed, routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io() })], [true, []]);
  t('AC2 it is listed as waiting on them', routedWaiting(state).map((x) => [x.key, x.to]), [['SV-10', 'Sadegh Ops']]);
  calls.length = 0;
  const answer = { comments: [{ author: { accountId: 'acc-sadegh' }, created: '2026-12-09T04:00:00.000+0000', body: 'Rotated; the new key is in the vault.' }] };
  const back = routeIdle({ state, left: [], perm: 'yes', people: PEOPLE, me: ME, now, io: io({ comments: () => answer }) });
  t('AC3 their answer: assigned back, recorded, offered again', [calls, back, [...routedAnswered(state)]], [['back SV-10', 'record SV-10 Sadegh Ops (Infra and security owner)'],
    ['SV-10: Sadegh Ops answered on the ticket: assigned back to you with the answer in its Decisions, and offered to admit again'], ['SV-10']]);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  routeIdle({ state, left, perm: 'ask', people: PEOPLE, me: ME, now, io: io() });
  t('AC4 at ask it is recommended once, never routed', [calls, !!readRouted(state)['SV-10']?.body, routeIdle({ state, left, perm: 'ask', people: PEOPLE, me: ME, now, io: io() })], [['resolve Sadegh Ops', 'ask SV-10'], true, []]);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  routeIdle({ state, left, perm: 'no', people: PEOPLE, me: ME, now, io: io() });
  t('AC4 at no it names who could take it, once', [calls, readRouted(state)['SV-10']?.could_do], [['ask SV-10'], true]);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  t('a dry run writes nothing', [routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, dry: true, io: io() }).length, JSON.parse(readFileSync(join(state, ROUTED_FILE), 'utf8'))], [1, {}]);
  // Assigned, but its comment failed: kept as routed with the comment owed, posted the next pass.
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ route: (k, a) => { calls.push(`route ${k} ${a}`); return { assigned: true, why: 'HTTP 500' }; } }) });
  const owed = readRouted(state)['SV-10'];
  t('assigned with its comment failed: kept routed, the comment owed', [owed?.routed, owed?.uncommented, !!owed?.body], [true, 'HTTP 500', true]);
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io() });
  const posted = readRouted(state)['SV-10'];
  t('the next pass posts the owed comment, then waits on them', [calls, posted?.uncommented, posted?.body, posted?.routed], [['route SV-10 acc-sadegh'], undefined, undefined, true]);
  // AC1 by way of AC6: the owner the ticket's text names for the step takes it.
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  const named = routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ text: () => ({ text: 'Key rotation is owned by Priya Natarajan.' }) }) });
  t('AC6 a left-out ticket whose text names an owner goes to them', [calls[0], readRouted(state)['SV-10']?.to, readRouted(state)['SV-10']?.role, named[0]], ['resolve Priya Natarajan', 'Priya Natarajan', 'ticket-owner',
    'SV-10: left out as outside work: routed to Priya Natarajan (owner the ticket names) in Jira, with the ask as a comment; it waits on them, not on you']);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  const unread = routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ text: () => ({ why: 'HTTP 502' }) }) });
  t('a ticket text not read routes nothing, recorded nowhere', [calls, unread, readRouted(state)], [[], ['SV-10: left out as outside work, but its text could not be read for who owns it (HTTP 502): read again next pass'], {}]);
}

// ---- AC1: the owner the ticket's own text names ----
{
  const desc = [
    'h2. Problem', 'The empty state is blank, and the layout breaks on mobile.', '',
    '*Copy owner:* Mira Chen', 'Designer: Joni Park', 'Owner: Sadegh Ops',
    'Key rotation belongs to Priya Natarajan.', 'The ticket gives the new wording to Mira Chen.',
    '{code}Owner: Not Real{code}', 'Assigned to the team.', `Reviewer: ${ME}`,
  ].join('\n');
  t('namedOwners reads labelled lines and running text, with the kind of step each is for', namedOwners(desc), [
    { who: 'Mira Chen', hint: 'product-owner' }, { who: 'Joni Park', hint: 'designer' }, { who: 'Sadegh Ops', hint: null }, { who: ME, hint: 'code-reviewer' },
    { who: 'Priya Natarajan', hint: 'infra-owner' }, { who: 'Mira Chen', hint: 'product-owner' }]);
  t('AC1 a copy step: the copy owner', ticketOwner(desc, 'product-owner', { me: ME }), { role: TICKET_ROLE, label: 'owner the ticket names', name: 'Mira Chen', ticket: true });
  t('AC1 a design step: the designer the ticket names', ticketOwner(desc, 'designer', { me: ME })?.name, 'Joni Park');
  t('AC1 a review step named only for the person falls to the plain owner line', ticketOwner(desc, 'code-reviewer', { me: ME })?.name, 'Sadegh Ops');
  t('AC1 two different owners for one kind of step name no one', ticketOwner('Copy owner: Mira Chen\nWording owner: Ben Lavender', 'product-owner', { me: ME }), null);
  t('AC1 a Jira mention carries its account', ticketOwner('Design sign-off by: [~accountid:557058:x-1]', 'designer', { me: ME }), { role: TICKET_ROLE, label: 'owner the ticket names', name: '[~accountid:557058:x-1]', ticket: true, account: '557058:x-1' });
  t('AC5 the person, named by first name, is never the owner', ticketOwner('Owner: Avaneesh', 'designer', { me: ME }), null);
  t('ticket-owner is a role needs_role may name', stepRole({ needsRole: 'ticket-owner', text: 'x', people: PEOPLE, me: ME }), TICKET_ROLE);
  t('ownerFor: the ticket\'s owner, else the §4 People row, never past a row naming the person', [ownerFor('product-owner', 'Copy owner: Mira Chen', PEOPLE, { me: ME })?.name, ownerFor('product-owner', '', PEOPLE, { me: ME })?.name,
    ownerFor('product-owner', 'Copy owner: Mira Chen', { 'product-owner': 'you' }, { me: ME }), ownerFor(TICKET_ROLE, '', PEOPLE, { me: ME })], ['Mira Chen', 'Ben Lavender', null, null]);
  t('the ticket\'s text is its description', readTicketText('SV-1', jira({ get: { status: 0, stdout: JSON.stringify({ fields: { description: 'Owner: Mira Chen' } }) } }).run), { text: 'Owner: Mira Chen' });
  t('and a read Jira refused says why', readTicketText('SV-1', jira({ get: { status: 1, stderr: 'HTTP 404' } }).run), { why: 'desk-jira get SV-1: HTTP 404' });
  t('the comment to a ticket-named owner', routeBody({ key: 'SV-1', owner: ticketOwner('Owner: Mira Chen', 'designer'), ask: 'Which layout?', person: ME }).split('\n\n').slice(0, 2),
    ['Mira Chen, desk needs one step on SV-1 that the ticket gives to you: Which layout?', `${ME} cannot take it: the ticket names Mira Chen as the owner of this step.`]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
