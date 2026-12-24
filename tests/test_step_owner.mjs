// suite: whose step it is: credentials an environment needs, code reviewers, and the approvals a pass asks for
// layer: L1
// covers: desk/bin/env-access.mjs desk/bin/step-owner.mjs desk/bin/pass/ask-approvals.mjs
import { envsNeeded, lackedEnv, lackedEnvs } from '../desk/bin/env-access.mjs';
import { decideAskApprovals } from '../desk/bin/pass/ask-approvals.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { ownerOf, peopleRows, rowIsPerson, stepRole } from '../desk/bin/route-step.mjs';
import { batchPr, batchPrStep, blockerOwner, handAsk, heldWait, keepReview, mergeSteps, peopleIn, prCause, stepWords, theirParks, ticketOwner, whoseSteps } from '../desk/bin/step-owner.mjs';
import { scratch } from './scratch.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

let fails = 0;
const t = (name, got, want) => {
  const [g, w] = [JSON.stringify(got), JSON.stringify(want)];
  if (g !== w) fails++;
  console.log(`${g === w ? 'ok  ' : 'FAIL'} ${name}: ${g}${g === w ? '' : ` (want ${w})`}`);
};

// ---- which environment's credentials a step needs
const NEEDS = {
  'Run the caption backfill against production': ['production'],
  'the production backfill needs MUX and database creds': ['production'],
  'The staging dry run needs AWS credentials': ['staging'],
  'needs staging AWS creds': ['staging'],
  'apply the PR\'s migrations to staging first': ['staging'],
  'set `API_KEY` in the production env vars': ['production'],
  'credentials for the prod account': ['production'],
  'dry run on staging, then the backfill on production': ['staging', 'production'],
  'It needs production Mux and database credentials': ['production'],
  'production Mux, database and AWS credentials': ['production'],
  'Check production works and staging credentials': ['staging'],
};
t('AC3 steps that need an environment\'s credentials', Object.keys(NEEDS).map((s) => envsNeeded(s)), Object.values(NEEDS));
const FREE = ['Which colour should the production banner be?', 'Open the pricing page on production and check the total', 'Check that staging shows the new copy',
  'The backfill ran in CI. Check the page on staging.', 'the page on production has access to the new font', 'Which wording for the empty state?', 'run the backfill locally',
  'Check the production banner and access the page'];
t('AC3 steps that only name one need none', FREE.map((s) => envsNeeded(s)), FREE.map(() => []));
t('AC3 a check held until production runs its operation there, unless it names staging', [envsNeeded('run the caption backfill', { after: 'production' }), envsNeeded('run the caption backfill'), envsNeeded('compare the backfill with staging', { after: 'production' })], [['production'], [], []]);
t('AC3 a step under §3 staging-write writes to staging', envsNeeded('run the seed script', { row: 'staging-write' }), ['staging']);
t('AC3 the config row: its environments, any other word and none left out', [lackedEnvs(['Production', 'none', 'dev']), lackedEnvs(null)], [['production'], []]);
t('AC3 only an environment the person lacks counts', [lackedEnv('the staging dry run', ['production']), lackedEnv('the staging dry run', ['staging']), lackedEnv('the staging dry run', undefined)], [null, 'staging', null]);

// ---- the role a park is routed to
const ROWS = { 'infra-owner': 'Sam Ops', 'production-owner': 'Pat Prod (pat-prod)', 'staging-owner': 'none', 'product-owner': 'Ben' };
const people = peopleRows((id) => ROWS[id], () => ['staging', 'production']);
t('AC3 a park needing credentials the person lacks is that environment\'s owner\'s, else the infra owner\'s',
  ['Run the backfill on production', 'The staging dry run needs AWS credentials'].map((text) => ownerOf(stepRole({ text, people }), people)?.name), ['Pat Prod', 'Sam Ops']);
t('AC3 a worker naming the infra owner gives way to the environment\'s', stepRole({ needsRole: 'infra-owner', text: 'Run the backfill on production', people }), 'production-owner');
t('AC3 an approval the person gives stays theirs', stepRole({ text: 'the production backfill, awaiting approval', people }), null);
t('AC3 with the infra row the person\'s and no environment owner, it is theirs', rowIsPerson('staging-owner', { 'infra-owner': 'you' }), true);
t('AC3 with none lacked the environment rows are not read, and routing is as it was', [peopleRows((id) => ROWS[id] ?? null, () => ['none']), stepRole({ text: 'The staging dry run needs AWS credentials', people: ROWS })],
  [{ designer: null, 'product-owner': 'Ben', 'infra-owner': 'Sam Ops', 'code-reviewer': null }, 'infra-owner']);

// ---- the people a row names, less the person
const me = { login: 'acme-dev', names: ['Avery Dev'] };
t('AC1 each reviewer with a login but the person', peopleIn('Avery Dev (@acme-dev), Chris Anthony (@mousedown) and Joni Park (joni-p); reviews apps/web', me), [{ name: 'Chris Anthony', login: 'mousedown' }, { name: 'Joni Park', login: 'joni-p' }]);
t('AC1 names with no login, `you`, a login alone and no row', [peopleIn('Chris Anthony', me), peopleIn('you', me), peopleIn('@mousedown', me), peopleIn(null, me)], [[{ name: 'Chris Anthony', login: null }], [], [{ name: 'mousedown', login: 'mousedown' }], []]);
t('AC2 steps by their owner', [stepWords(['A-1', 'A-2']), stepWords(['A-1', 'A-2'], (k) => (k === 'A-1' ? 'Chris' : null))], ['your step A-1, A-2', "Chris's step A-1, your step A-2"]);

// ---- the pass's lines: whose the steps holding a merge are, and whose a stuck PR is
process.env.DESK_CONFIG_ROOT = scratch('desk-step-owner-');
const SLUG = 'acme__owner';
// SLUG's §3 pr-request-review is unset, so desk asks no reviewer; ASKING's is yes; ALONE's too, with no reviewer but the person.
const ASKING = 'acme__asking', ALONE = 'acme__alone';
for (const [slug, reviewers, may] of [[SLUG, 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)', null], [ASKING, 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)', 'yes'], [ALONE, 'Avery Dev (@acme-dev)', 'yes']]) {
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | `acme-dev` |\n| Jira display name | `Avery Dev` |\n\n'
    + (may ? `## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`pr-request-review\` | Request a review | \`ask\` | \`${may}\` |\n\n` : '')
    + `## 4. Repo\n\n| Field | Value |\n|---|---|\n| Environments you cannot reach | \`staging\` |\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | \`${reviewers}\` | \`yes\` |\n| Staging owner | \`Sam Ops\` | \`yes\` |\n`);
}
const rec = { blockers: [{ key: 'A-1', assignee: 'Chris Anthony' }, { key: 'B-1', assignee: 'Avery Dev' }, { key: 'B-2', assignee: null }, { key: 'A-2', assignee: 'Jo Park' }] };
const merge = (m) => { const { steps, admit, words, cause } = mergeSteps(SLUG, {}, rec, { steps: [], admit: [], order: [], gate: [], ...m }); return [steps, admit, words, cause]; };
t('AC2 a merge held only by other people\'s steps, admitted or not, is not the person\'s', [merge({ steps: ['A-1'] }), merge({ steps: ['A-1'], admit: ['A-2'] })],
  [[['A-1'], [], "Chris Anthony's step A-1", 'others-step'], [['A-1', 'A-2'], [], "Chris Anthony's step A-1, Jo Park's step A-2", 'others-step']]);
t('AC2 held by another\'s step and by a ticket the person must admit, it is the person\'s and names both', merge({ steps: ['A-1'], admit: ['B-2'] }),
  [['A-1'], ['B-2'], "Chris Anthony's step A-1 and B-2 (in no batch, so nothing builds it: admit it with /desk-admit B-2)", 'step']);
t('AC2 of two tickets in no batch only the one that is not another\'s is the person\'s to admit', merge({ admit: ['A-2', 'B-2'] }).slice(0, 2), [['A-2'], ['B-2']]);
t('AC2 one of the person\'s own steps beside another\'s keeps it theirs', merge({ steps: ['A-1', 'B-1'] })[3], 'step');
const gated = (author, checks = [{ name: 'gate', error: 'Approval required — 1 protected file(s): `apps/web/package.json`.' }]) => ({ key: 'K-1', result: { pr: 1 }, pr_status: { pr: 1, state: 'OPEN', author, approvals: [], checks } });
const red = (...names) => ({ why: 'still red after 2 fix tries', checks: names.map((name) => ({ name })) });
t('AC1 a stuck PR of the person\'s own waiting only on an approval is its reviewer\'s; beside another red check, or opened by someone else, it is the person\'s',
  [prCause(SLUG, gated('acme-dev'), null, red('gate')), prCause(SLUG, gated('acme-dev'), null, red('gate', 'lint')), prCause(SLUG, gated('other'), null, red('gate'))], [{ cause: 'others-step', who: 'Chris Anthony' }, 'step', 'step']);
t('AC2 a line on a PR whose ticket is someone else\'s is theirs, stuck or not; the person\'s, no one\'s and one with no record are the person\'s',
  [prCause(SLUG, gated('acme-dev', []), { assignee: 'Chris Anthony' }, red('lint')), ...['Chris Anthony', 'Avery Dev', null].map((assignee) => prCause(SLUG, gated('acme-dev', []), { assignee })), prCause(SLUG, gated('acme-dev', []), null), prCause(null, gated('acme-dev'), { assignee: 'Chris Anthony' })],
  [...Array(2).fill({ cause: 'others-step', who: 'Chris Anthony' }), 'step', 'step', 'step', 'step']);
const parkOf = (key, more = {}) => ({ key, state: 'parked', park: { question: 'q', since: '2026-12-20T00:00:00.000Z' }, ...more });
t('AC2 another person\'s park the person answered is acted on, so it is left out of theirs',
  [...theirParks([parkOf('P-1'), parkOf('P-2'), parkOf('P-3'), parkOf('P-4', { state: 'done' })], (x) => x.key !== 'P-3', (x) => x.key === 'P-2')], ['P-1']);

// ---- the approvals a pass asks for on GitHub
const LINE = 'Approval required — 1 protected file(s): `apps/web/package.json`.';
const pr = (n, more = {}, status = {}) => ({ key: `K-${n}`, state: 'done', result: { pr: n }, ...more,
  pr_status: { pr: n, state: 'OPEN', isDraft: false, author: 'acme-dev', head: `h${n}`, approvals: [], checks: [{ name: 'gate', error: LINE }], ...status } });
function drive(tickets, more = {}, answer = { ok: true, out: '' }) {
  const s = { tickets: Object.fromEntries(tickets.map((x) => [x.key, x])), own: (x) => x.pr_status.author === 'acme-dev', red: () => false, reviewers: [{ name: 'Chris', login: 'mousedown' }, { name: 'Jo', login: null }], perm: 'yes', passAt: '2026-12-20T00:00:00.000Z', dry: false, ...more };
  return runSteps({ name: 'approvals asked', snapshot: () => s, decide: decideAskApprovals, report: { failed: [] }, handlers: { set: () => null, report: () => null, 'request-review': () => answer } });
}
const asked = (as) => as.filter((a) => a.type === 'request-review').map((a) => `${a.pr} ${a.to.join()}`);
const record = (as) => as.filter((a) => a.type === 'set').map((a) => JSON.parse(a.fields[0].slice('approval_asked='.length)));
t('AC1 a review of the person\'s own PR is requested from the reviewers with a login, and recorded', [asked(drive([pr(1)])), record(drive([pr(1)]))], [['1 mousedown'], [{ pr: 1, head: 'h1', to: ['mousedown'], at: '2026-12-20T00:00:00.000Z' }]]);
t('AC1 so is one held by GitHub\'s review decision alone', asked(drive([pr(2, { merge_blocked: 'approval: GitHub needs an approving review' }, { checks: [] })])), ['2 mousedown']);
const heldFor = (n, why) => pr(n, { merge_blocked: `merge hold: ${why} — \`apps/web/**\`` }, { checks: [] });
t('AC1 so is one a merge hold keeps for an approving review, never one held for a sign-off elsewhere or with a check failing',
  [asked(drive([heldFor(8, 'needs an approving review')])), asked(drive([heldFor(9, 'legal signs off the copy in Jira')])), asked(drive([heldFor(8, 'needs an approving review')], { red: () => true }))], [['8 mousedown'], [], []]);
t('AC1 never for a PR someone else opened, a draft, one closed, one approved, or one asking for no approval',
  asked(drive([pr(3, {}, { author: 'other' }), pr(4, {}, { isDraft: true }), pr(5, {}, { state: 'CLOSED' }), pr(6, {}, { approvals: ['mousedown'] }), pr(7, {}, { checks: [{ name: 'lint', error: 'x is unused' }] })])), []);
t('AC1 nothing is asked unless §3 pr-request-review is yes, nor with no login to ask, nor on a dry run', [asked(drive([pr(1)], { perm: 'ask' })), asked(drive([pr(1)], { reviewers: [{ name: 'Jo', login: null }] })), asked(drive([pr(1)], { dry: true }))], [[], [], []]);
const was = (more) => ({ approval_asked: { pr: 1, head: 'h0', to: ['mousedown'], at: 'x', ...more } });
const STALE = `${LINE.slice(0, -1)} — and mousedown's approval predates 9354a90.`;
t('AC1 it is asked once a PR: again at a new head only where it was refused or an approval went stale',
  [drive([pr(1, was({}))]), drive([pr(1, was({ why: 'no' }))]), drive([pr(1, was({ why: 'no', head: 'h1' }))]), drive([pr(1, was({}), { checks: [{ name: 'gate', error: STALE }] })]), drive([pr(1, was({ pr: 9 }))])].map((as) => asked(as).length), [0, 1, 0, 1, 1]);
t('AC1 a refused request is recorded with GitHub\'s reason and reported as failed', [record(drive([pr(1)], {}, { ok: false, out: 'x\nnot a collaborator' }))[0].why, drive([pr(1)], {}, { ok: false, out: 'no' }).find((a) => a.type === 'report').list], ['not a collaborator', 'failed']);

// ---- the batch's own PR, its epic or promotion PR
const APPROVE = 'merge hold: a code owner must approve it — `db/**`', APPLY = 'merge hold: apply the migration first — `db/**`';
const CHRIS = { cause: 'others-step', who: 'Chris Anthony' };
const read = (author, approvals = []) => ({ state: 'OPEN', isDraft: false, headRefOid: 'e1', author: { login: author }, reviews: approvals.map((login) => ({ state: 'APPROVED', commit: { oid: 'e1' }, author: { login } })) });
const batchOf = (v, promotion = {}, tickets = {}) => { const q = { tickets, promotion: { pr: 70, merge_blocked: APPROVE, ...promotion } }; keepReview(q.promotion, v, () => {}); return q; };
{
  const wrote = [], p = { pr: 70 };
  const v = { ...read('acme-dev', ['mousedown']), reviews: [...read('x', ['mousedown']).reviews, { state: 'APPROVED', commit: { oid: 'old' }, author: { login: 'joni-p' } }] };
  keepReview(p, v, (f) => wrote.push(f));
  keepReview(p, v, (f) => wrote.push(f));
  t('AC1 the batch PR\'s author and the approvals of its head are kept on the promotion record, written once while they stand', [wrote, p.review],
    [[`promotion.review=${JSON.stringify(p.review)}`], { pr: 70, state: 'OPEN', draft: false, head: 'e1', author: 'acme-dev', approvals: ['mousedown'] }]);
  t('AC1 one read with no author records nothing', [keepReview({ pr: 70 }, { state: 'OPEN' }, (f) => wrote.push(f)), wrote.length], [{ pr: 70 }, 1]);
}
const stepOfBatch = (...a) => { const s = batchPrStep(ASKING, batchOf(...a)); return s && [s.cause, s.who ?? null, s.sent]; };
t('AC1 the person\'s own batch PR held for an approval is its reviewer\'s step; another\'s, an approved one, one held for another step and one unread are not',
  [stepOfBatch(read('acme-dev')), stepOfBatch(read('other')), stepOfBatch(read('acme-dev', ['mousedown'])), stepOfBatch(read('acme-dev'), { merge_blocked: APPLY }), stepOfBatch(null)],
  [['others-step', 'Chris Anthony', true], null, null, null, null]);
const kidHeld = (k, hold) => ({ key: k, merged_at: '2026-12-02T00:00:00Z', promotion_hold: hold });
t('AC1 so is one held by an approval its children carried in, but not beside a carried step the person takes',
  [stepOfBatch(read('acme-dev'), { merge_blocked: null }, { A: kidHeld('A', 'a code owner must approve it — `db/**`') }), stepOfBatch(read('acme-dev'), { merge_blocked: null }, { A: kidHeld('A', 'a code owner must approve it — `db/**`; apply the migration first — `db/**`') })],
  [['others-step', 'Chris Anthony', true], null]);
// F1 of PR #2924's review: whenever the line is the reviewers', a request for their review stands or the very next
// pass makes one; whenever nobody is asked it is the person's, saying what to do.
{
  const draft = (v) => ({ ...v, isDraft: true }), ASKED = { approval_asked: { pr: 70, head: 'e1', to: ['mousedown'] } };
  const later = { ...read('acme-dev'), headRefOid: 'e2', reviews: read('x', ['mousedown']).reviews };
  const cases = { ready: [ASKING, read('acme-dev')], draft: [ASKING, draft(read('acme-dev'))], 'not granted': [SLUG, read('acme-dev')], 'draft, not granted': [SLUG, draft(read('acme-dev'))], 'no other reviewer': [ALONE, read('acme-dev')],
    asked: [ASKING, read('acme-dev'), ASKED], 'asked, now a draft': [ASKING, draft(read('acme-dev')), ASKED], refused: [ASKING, read('acme-dev'), { approval_asked: { ...ASKED.approval_asked, why: 'not a collaborator' } }],
    'approved, then pushed to': [ASKING, later, ASKED], 'the same, a draft': [ASKING, draft(later), ASKED] };
  const requests = ([slug, v, more]) => asked(drive([], { batchPr: batchPr(batchOf(v, more)), perm: slug === SLUG ? 'ask' : 'yes', reviewers: slug === ALONE ? [] : [{ name: 'Chris', login: 'mousedown' }] })).length;
  const got = Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, [batchPrStep(c[0], batchOf(c[1], c[2])).cause, requests(c)]]));
  t('AC1 the batch PR is the reviewers\' only where a review stands requested or the next pass requests it, a draft and no grant included', got,
    { ready: ['others-step', 1], draft: ['step', 0], 'not granted': ['step', 0], 'draft, not granted': ['step', 0], 'no other reviewer': ['step', 0], asked: ['others-step', 0], 'asked, now a draft': ['others-step', 0], refused: ['step', 0], 'approved, then pushed to': ['others-step', 1], 'the same, a draft': ['step', 0] });
  const said = (k) => batchPrStep(cases[k][0], batchOf(cases[k][1], cases[k][2])).said;
  t('AC1 and where nobody is asked it says what the person does', ['draft', 'not granted', 'no other reviewer', 'refused'].map(said), [
    'Your account opened it, so its approval is not yours to give: ask Chris Anthony to review it, then mark it ready.',
    'Your account opened it, so its approval is not yours to give: ask Chris Anthony to review it.',
    'Your account opened it, so its approval is not yours to give: name another reviewer in config §4 Code reviewer with /desk-setup and ask them.',
    "Your account opened it, so its approval is not yours to give: desk's review request was refused (not a collaborator), so ask Chris Anthony to review it."]);
}
t('AC1 a promotion PR already merged is no one\'s step', [batchPr(batchOf(read('acme-dev'), { merged_at: 'x' })), batchPr(batchOf(read('acme-dev'), { merged: [{ pr: 70 }] })), batchPr({ tickets: {} })], [null, null, null]);
t('AC1 desk pushes it as asking the reviewer until a review is asked for, then not at all, and pushes another hold as before',
  [heldWait(SLUG, { hold: APPROVE, batch: batchOf(read('acme-dev')) }), heldWait(SLUG, { hold: APPROVE, batch: batchOf(read('acme-dev'), { approval_asked: { pr: 70, to: ['mousedown'] } }) }), heldWait(SLUG, { hold: APPLY, batch: batchOf(read('acme-dev'), { merge_blocked: APPLY }) })],
  [{ ask: 'its approval, which you cannot give, as your account opened it: ask Chris Anthony to review it' }, { theirs: true }, null]);
{
  const go = (v, promotion) => drive([], { batchPr: batchPr(batchOf(v, promotion)) });
  const as = go(read('acme-dev'));
  t('AC1 a review of the person\'s own batch PR is requested, and kept on the promotion record', [asked(as), as.filter((a) => a.type === 'set-batch').map((a) => a.fields[0])],
    [['70 mousedown'], [`promotion.approval_asked=${JSON.stringify({ pr: 70, head: 'e1', to: ['mousedown'], at: '2026-12-20T00:00:00.000Z' })}`]]);
  t('AC1 never twice, for another\'s, for one approved, or for another hold', [go(read('acme-dev'), { approval_asked: { pr: 70, head: 'e1', to: ['mousedown'] } }), go(read('other')), go(read('acme-dev', ['mousedown'])), go(read('acme-dev'), { merge_blocked: APPLY })].map((x) => asked(x).length), [0, 0, 0, 0]);
}

// ---- whose step a line, an ask, a blocker's PR and a desk-q row is, by its ticket's assignee
{
  const tickets = { 'A-1': { key: 'A-1', state: 'done', result: { pr: 1 } }, 'B-1': { key: 'B-1', state: 'done', result: { pr: 2 } } };
  const recs = { 'A-1': { assignee: 'Chris Anthony' }, 'B-1': { assignee: 'Avery Dev', blockers: [{ key: 'X-1', assignee: 'Jo Park' }, { key: 'X-2', assignee: 'Avery Dev' }] } };
  const { whoseStep, whoseKey } = whoseSteps(() => SLUG, () => tickets, (k) => recs[k] ?? null);
  t('AC2 a line on a ticket is its assignee\'s, else the person\'s by the cause it names', [whoseStep(tickets['A-1']), whoseKey('A-1', 'grant'), whoseStep(tickets['B-1']), whoseKey('B-1', 'grant')], [CHRIS, CHRIS, 'step', 'grant']);
  t('AC2 one on a ticket in no queue goes by the assignee last read of it as a blocker', [whoseKey('X-1'), whoseKey('X-2'), whoseKey('X-3')], [{ cause: 'others-step', who: 'Jo Park' }, 'step', 'step']);
  t('AC2 outside a repo every line is the person\'s', whoseSteps(() => { throw new Error('no repo'); }, () => tickets, (k) => recs[k]).whoseKey('A-1'), 'step');
  t('AC2 a blocker\'s PR is its assignee\'s', ['X-1', 'X-2', 'X-3'].map((k) => blockerOwner(SLUG, [[null, tickets['B-1']]], k, (_, x) => recs[x])?.name ?? null), ['Jo Park', null, null]);
  const batches = [{ slug: SLUG, q: { tickets } }], triage = (b, k) => recs[k] ?? null, item = { kind: 'ask', need: 'Move it to Done', actions: [['done', 'once moved']] };
  const ask = (a) => { const i = handAsk(SLUG, a, item, batches, triage); return [i.fyi === true, i.owner ?? null, i.need]; };
  t('AC2 an ask for a step on another person\'s ticket is listed as theirs', ask({ on: 'A-1' }), [true, 'Chris Anthony', "Move it to Done. This is Chris Anthony's step, not yours: its ticket is assigned to them in Jira."]);
  t('AC2 one on the person\'s ticket, one of no queue and one naming none stay theirs', [ask({ on: 'B-1' }), ask({ on: 'Z-1' }), ask({})].map((x) => x[0]), [false, false, false]);
  t('AC2 a merge ask is too, under its hold', ask({ on: 'A-1', hold: APPLY }).slice(0, 2), [true, 'Chris Anthony']);
  // `on` or not, an ask's own words say whether it needs credentials the person lacks; a choice, and one desk settles, stay theirs.
  const DRY_RUN = { text: 'run the staging dry run and paste its output' };
  t('AC3 an ask needing credentials the person lacks is their owner\'s, naming a ticket or not; a choice and desk\'s own are not',
    [ask(DRY_RUN), ask({ ...DRY_RUN, on: 'B-1' }), ask({ ...DRY_RUN, on: 'A-1' }), ask({ ...DRY_RUN, options: ['now', 'later'] }), ask({ ...DRY_RUN, settles: 'promise' }), ask({ text: 'reply to the invoice email' })].map((x) => x[1]),
    ['Sam Ops', 'Sam Ops', 'Chris Anthony', null, null, null]);
  const parkedOn = (key, question) => ({ key, state: 'parked', park: { question } });
  t('AC2 desk-q names who a park waits on, but not on the person\'s own config, a hold or their own ticket',
    [ticketOwner(SLUG, parkedOn('A-1', 'Which name?'), recs['A-1']), ticketOwner(SLUG, parkedOn('A-1', 'config §3 pr-edit is "no"'), recs['A-1']), ticketOwner(SLUG, { ...tickets['A-1'], state: 'running' }, recs['A-1']), ticketOwner(SLUG, parkedOn('B-1', 'Which name?'), recs['B-1']), ticketOwner(SLUG, tickets['A-1'], recs['A-1'], { code: 'hold' })],
    ['Chris Anthony', null, null, null, 'Chris Anthony']);
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
