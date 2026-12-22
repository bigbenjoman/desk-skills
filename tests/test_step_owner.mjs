// suite: whose step it is: credentials an environment needs, code reviewers, and the approvals a pass asks for
// layer: L1
// covers: desk/bin/env-access.mjs desk/bin/step-owner.mjs desk/bin/pass/ask-approvals.mjs
import { envsNeeded, lackedEnv, lackedEnvs } from '../desk/bin/env-access.mjs';
import { decideAskApprovals } from '../desk/bin/pass/ask-approvals.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { ownerOf, peopleRows, rowIsPerson, stepRole } from '../desk/bin/route-step.mjs';
import { mergeSteps, peopleIn, prCause, stepWords, theirParks } from '../desk/bin/step-owner.mjs';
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
mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG), { recursive: true });
writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', SLUG, 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | `acme-dev` |\n| Jira display name | `Avery Dev` |\n\n'
  + '## 4. Repo\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | `Avery Dev (@acme-dev), Chris Anthony (@mousedown)` | `yes` |\n');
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

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
