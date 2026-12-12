// suite: route-step (a parked step only another person can take, routed to them in Jira)
// layer: L1
// covers: desk/bin/route-step.mjs
// stepRole, ownerOf and routeBody on §4 People rows; answerOf on Jira comments; resolveAccount,
// routeTicket and assignBack on a stubbed desk-jira; routeIdle on the person's own tickets the
// free-slot listing leaves out, with a scratch state folder; candidates' left-out entries it reads; and
// needs-you's routed items. Scratch directories only.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepRole, ownerOf, nameOf, routeBody, routeMarker, answerOf, answerDecision, resolveAccount, resolveMention, routeTicket, assignBack, routeIdle, readRouted, routedAnswered, routedWaiting, idleRole, peopleRows, ROLES, ROUTED_FILE, namedOwners, ownersFor, readTicketText, TICKET_ROLE, personAccount } from '../desk/bin/route-step.mjs';
import { CONFIG_ROWS } from '../desk/bin/desk-env.mjs';
import { listCandidates, leftOut, OUTSIDE_WHY } from '../desk/bin/candidates.mjs';
import { scratch } from './scratch.mjs';

// The step's first owner, and the owner the ticket's text alone names (no §4 People row to fall back to).
const ownerFor = (role, text, people, opts) => ownersFor(role, text, people, opts)?.owner ?? null;
const ticketOwner = (text, role, opts) => ownersFor(role, text, {}, opts)?.owner ?? null;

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
t('AC1 a design call goes to the product owner where the Designer row is none', ownerOf(stepRole({ text: 'A design call: which layout?', people: PEOPLE, me: ME }), PEOPLE, { me: ME }), { role: 'product-owner', label: 'Product owner', name: 'Ben Lavender' });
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
  t('several partial matches do not resolve, naming them', resolveAccount('Ben', jira({ users: { status: 0, stdout: 'acc-1\tBen A\nacc-2\tBen B\n' } }).run), { why: 'no Jira user is named exactly "Ben" (partial matches: Ben A, Ben B)' });
  t('a partial name with one match never resolves to it', resolveAccount('Ben', jira({ users: { status: 0, stdout: 'acc-1\tBen Lavender\n' } }).run), { why: 'no Jira user is named exactly "Ben" (partial matches: Ben Lavender)' });
  t('two users named exactly so do not resolve', resolveAccount('Ben Lavender', jira({ users: { status: 0, stdout: 'acc-1\tBen Lavender\nacc-2\tben lavender\n' } }).run), { why: '2 Jira users are named "Ben Lavender"' });
  t('none does not resolve', resolveAccount('Nobody', jira({ users: { status: 0, stdout: '' } }).run), { why: 'no Jira user matches "Nobody"' });
  const user = (u) => jira({ api: { status: 0, stdout: JSON.stringify(u) } });
  const asked = user({ accountId: '557058:x-1', active: true, accountType: 'atlassian' });
  t('a mention resolves only to its exact, active account', [resolveMention('557058:x-1', asked.run), asked.calls], [{ id: '557058:x-1' }, ['api api/3/user?accountId=557058%3Ax-1']]);
  t('a mention of another account, an inactive one or an app does not resolve', [resolveMention('557058:x-1', user({ accountId: '557058:x-2' }).run), resolveMention('557058:x-1', user({ accountId: '557058:x-1', active: false }).run),
    resolveMention('557058:x-1', user({ accountId: '557058:x-1', accountType: 'app' }).run), resolveMention('557058:x-1', jira({ api: { status: 1, stderr: 'HTTP 404 from GET api/3/user' } }).run)],
  [{ why: 'no Jira user has account id 557058:x-1' }, { why: 'Jira account 557058:x-1 is not an active person' }, { why: 'Jira account 557058:x-1 is not an active person' }, { why: 'desk-jira api user 557058:x-1: HTTP 404 from GET api/3/user' }]);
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
  t('AC6 a decision is the product owner\'s, access the infra owner\'s', [idleRole({ summary: 'Pick a plan', why: `${OUTSIDE_WHY} ("decide" in its summary)` }, PEOPLE), idleRole({ summary: 'Turn on the WAF', why: `${OUTSIDE_WHY} ("WAF" in its summary)` }, PEOPLE)].map((role) => ownerOf(role, PEOPLE)?.role), ['product-owner', 'infra-owner']);
  t('AC5 a left-out ticket that reads as the person\'s own step is not routed', idleRole({ summary: 'Approve the pricing policy', why: `${OUTSIDE_WHY} ("policy" in its summary)` }, PEOPLE), null);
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
  for (const perm of ['ask', 'no']) {
    writeFileSync(join(state, ROUTED_FILE), '{}\n');
    const texts = [];
    routeIdle({ state, left, perm, people: PEOPLE, me: ME, now, io: io({ ask: (text) => texts.push(text) }) });
    t(`DS-1545 AC2 at ${perm} the ask names the word and offers admitting it anyway`, texts.map((x) => [x.includes('("keys" in its summary)'), x.endsWith('If "keys" does not mean that here, admit it anyway with /desk-admit SV-10.')]), [[true, true]]);
  }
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
  const named = routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ text: () => ({ text: 'Key rotation owner: Priya Natarajan' }) }) });
  t('AC6 a left-out ticket whose owner field names an owner goes to them', [calls[0], readRouted(state)['SV-10']?.to, readRouted(state)['SV-10']?.role, named[0]], ['resolve Priya Natarajan', 'Priya Natarajan', 'ticket-owner',
    'SV-10: left out as outside work: routed to Priya Natarajan (owner the ticket names) in Jira, with the ask as a comment; it waits on them, not on you']);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ text: () => ({ text: 'Key rotation is owned by Priya Natarajan.' }) }) });
  t('a name in running text is not an owner: the §4 People row takes it', [calls, readRouted(state)['SV-10']?.to], [['resolve Sadegh Ops', 'route SV-10 acc-sadegh'], 'Sadegh Ops']);
  writeFileSync(join(state, ROUTED_FILE), '{}\n');
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, meAccount: 'acc-me', now, io: io({ text: () => ({ text: 'Key rotation owner: [~accountid:acc-me]' }) }) });
  t('a left-out ticket whose owner is a mention of the person stays theirs', [calls, readRouted(state)], [[], {}]);
  // A could_do kept for an owner the ticket gave who did not resolve is decided again by role, once.
  writeFileSync(join(state, ROUTED_FILE), `${JSON.stringify({ 'SV-10': { to: 'Settings', role: TICKET_ROLE, ask: 'x', at: '2026-12-08T00:00:00.000Z', could_do: true, why: 'desk could not route it: no Jira user matches "Settings"' } })}\n`);
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ text: () => { calls.push('text'); return { text: '' }; } }) });
  t('a could_do naming an owner who did not resolve is re-decided by role, with no ticket read', [calls, readRouted(state)['SV-10']?.to, readRouted(state)['SV-10']?.routed], [['resolve Sadegh Ops', 'route SV-10 acc-sadegh'], 'Sadegh Ops', true]);
  writeFileSync(join(state, ROUTED_FILE), `${JSON.stringify({ 'SV-10': { to: 'Settings', role: TICKET_ROLE, ask: 'x', at: '2026-12-08T00:00:00.000Z', could_do: true, why: 'desk could not route it: no Jira user matches "Settings"' } })}\n`);
  calls.length = 0;
  routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io({ resolve: (n) => { calls.push(`resolve ${n}`); return { why: `no Jira user matches "${n}"` }; } }) });
  const still = readRouted(state)['SV-10'];
  t('one whose role\'s person does not resolve either is kept by role, and not decided again', [calls, still?.to, still?.by_role, routeIdle({ state, left, perm: 'yes', people: PEOPLE, me: ME, now, io: io() })], [['resolve Sadegh Ops', 'ask SV-10'], 'Sadegh Ops', true, []]);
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
  t('namedOwners reads owner fields only, never running text, with the kind of step each is for', namedOwners(desc), [
    { who: 'Mira Chen', hint: 'product-owner' }, { who: 'Joni Park', hint: 'designer' }, { who: 'Sadegh Ops', hint: null }, { who: ME, hint: 'code-reviewer' }]);
  t('AC1 a copy step: the copy owner', ticketOwner(desc, 'product-owner', { me: ME }), { role: TICKET_ROLE, label: 'owner the ticket names', name: 'Mira Chen', ticket: true });
  t('AC1 a design step: the designer the ticket names', ticketOwner(desc, 'designer', { me: ME })?.name, 'Joni Park');
  t('AC5 a review step the ticket gives the person is theirs: no owner, and no §4 People row either', [ticketOwner(desc, 'code-reviewer', { me: ME }), ownerFor('code-reviewer', desc, PEOPLE, { me: ME })], [null, null]);
  t('AC1 two different owners for one kind of step name no one', ticketOwner('Copy owner: Mira Chen\nWording owner: Ben Lavender', 'product-owner', { me: ME }), null);
  t('AC1 a Jira mention carries its account', ticketOwner('Design sign-off by: [~accountid:557058:x-1]', 'designer', { me: ME }), { role: TICKET_ROLE, label: 'owner the ticket names', name: '[~accountid:557058:x-1]', ticket: true, account: '557058:x-1' });
  t('AC5 the person, named by first name, is never the owner', ticketOwner('Owner: Avaneesh', 'designer', { me: ME }), null);
  // Only an explicit owner field or a Jira account mention names an owner.
  const settings = 'To fix it, go to Settings and change the copy. Hand the copy to Settings > Billing once done.\nThe ticket gives the wording to Mira Chen.\nDesigner - Settings page';
  t('a free-text "Settings" instruction names no owner', [namedOwners(settings), ticketOwner(settings, 'product-owner', { me: ME })], [[], null]);
  t('and the step goes to its §4 People row', ownerFor('product-owner', settings, PEOPLE, { me: ME })?.name, 'Ben Lavender');
  t('a mention in running text names its account, and nothing after it', namedOwners('Please [~accountid:557058:x-1] Review the new copy wording.'), [{ who: '[~accountid:557058:x-1]', hint: null }]);
  t('a mention in an owner field is read once', namedOwners('Copy owner: [~accountid:557058:x-1] Thanks'), [{ who: '[~accountid:557058:x-1]', hint: 'product-owner' }]);
  t('an owner field naming a person by a partial name still names that name, which then must resolve exactly', ownersFor('product-owner', 'Copy owner: Mira', PEOPLE, { me: ME }),
    { owner: { role: TICKET_ROLE, label: 'owner the ticket names', name: 'Mira', ticket: true }, fallback: { role: 'product-owner', label: 'Product owner', name: 'Ben Lavender' } });
  // A mention of the person's own §1 Jira account id is the person.
  const mine = 'Copy owner: [~accountid:acc-me]';
  t('AC5 a mention of the person\'s own account is the person: their step, never routed', [ticketOwner(mine, 'product-owner', { me: ME, meAccount: 'acc-me' }), ownerFor('product-owner', mine, PEOPLE, { me: ME, meAccount: 'acc-me' })], [null, null]);
  t('AC5 so is one in a comment, among the text read', ownerFor('product-owner', 'h2. Problem\n\nSome text\n\n[~accountid:acc-me] will write the new copy', PEOPLE, { me: ME, meAccount: 'acc-me' }), null);
  t('a mention of someone else is not the person', ticketOwner(mine, 'product-owner', { me: ME, meAccount: 'acc-other' })?.account, 'acc-me');
  t('the person\'s account id read from config, null where unset or unreadable', [personAccount(() => 'acc-me'), personAccount(() => null), personAccount(() => { throw new Error('no config'); })], ['acc-me', null, null]);
  t('ticket-owner is a role needs_role may name', stepRole({ needsRole: 'ticket-owner', text: 'x', people: PEOPLE, me: ME }), TICKET_ROLE);
  t('ownerFor: the ticket\'s owner, else the §4 People row, never past a row naming the person', [ownerFor('product-owner', 'Copy owner: Mira Chen', PEOPLE, { me: ME })?.name, ownerFor('product-owner', '', PEOPLE, { me: ME })?.name,
    ownerFor('product-owner', 'Copy owner: Mira Chen', { 'product-owner': 'you' }, { me: ME }), ownerFor(TICKET_ROLE, '', PEOPLE, { me: ME })], ['Mira Chen', 'Ben Lavender', null, null]);
  const getDesc = { status: 0, stdout: JSON.stringify({ fields: { description: 'Owner: Mira Chen' } }) };
  const cmts = [{ body: 'Copy owner: [~accountid:557058:x-1]' }, { body: `[~accountid:557058:x-9], desk needs one step ${routeMarker('SV-1')}` }];
  t('the ticket\'s text is its description and its comments, not desk\'s own', readTicketText('SV-1', jira({ get: getDesc, comments: { status: 0, stdout: JSON.stringify(cmts) } }).run), { text: 'Owner: Mira Chen\n\nCopy owner: [~accountid:557058:x-1]' });
  t('and a read Jira refused says why', readTicketText('SV-1', jira({ get: { status: 1, stderr: 'HTTP 404' } }).run), { why: 'desk-jira get SV-1: HTTP 404' });
  t('as do comments it could not read', readTicketText('SV-1', jira({ get: getDesc, comments: { status: 1, stderr: 'HTTP 502' } }).run), { why: 'desk-jira comments SV-1: HTTP 502' });
  t('the comment to a ticket-named owner', routeBody({ key: 'SV-1', owner: ticketOwner('Owner: Mira Chen', 'designer'), ask: 'Which layout?', person: ME }).split('\n\n').slice(0, 2),
    ['Mira Chen, desk needs one step on SV-1 that the ticket gives to you: Which layout?', `${ME} cannot take it: the ticket names Mira Chen as the owner of this step.`]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
