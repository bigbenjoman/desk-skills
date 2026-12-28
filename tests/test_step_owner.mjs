// suite: whose step it is: credentials an environment needs, code reviewers, and the approvals a pass asks for
// layer: L1
// covers: desk/bin/env-access.mjs desk/bin/step-owner.mjs desk/bin/pass/ask-approvals.mjs
import { readAsks } from '../desk/bin/asks.mjs';
import { personGapLines } from '../desk/bin/fix-tries.mjs';
import { newHolds, writeHoldAsks } from '../desk/bin/new-holds.mjs';
import { mergeNote, promotionNote } from '../desk/bin/desk-q-merge-holds.mjs';
import { NOBODY, prNeed } from '../desk/bin/desk-q-model.mjs';
import { envsNeeded, lackedEnv, lackedEnvs } from '../desk/bin/env-access.mjs';
import { decideAskApprovals, requestsNow } from '../desk/bin/pass/ask-approvals.mjs';
import { causedReport } from '../desk/bin/pass/causes.mjs';
import { statusOfView } from '../desk/bin/pass/pr-status.mjs';
import { runSteps } from '../desk/bin/pass/run-phase.mjs';
import { ownerOf, peopleRows, rowIsPerson, stepRole } from '../desk/bin/route-step.mjs';
import { batchPr, batchPrStep, blockerOwner, handAsk, handed, handedAsk, heldWait, keepReview, measureGap, mergeSteps, mergeTaker, nameOfLogin, peopleIn, prCause, reviewAnswers, reviewWaits, stepWords, stillAsked, theirParks, whoseSteps } from '../desk/bin/step-owner.mjs';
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
  'run `node scripts/backfill.mjs` against production': ['production'],
  'scripts/backfill-captions.mjs --apply on production': ['production'],
  'run `scripts/backfill_captions.py` on staging': ['staging'],
  'pnpm backfill:captions on production': ['production'],
};
t('AC3 steps that need an environment\'s credentials', Object.keys(NEEDS).map((s) => envsNeeded(s)), Object.values(NEEDS));
const FREE = ['Which colour should the production banner be?', 'Open the pricing page on production and check the total', 'Check that staging shows the new copy',
  'The backfill ran in CI. Check the page on staging.', 'the page on production has access to the new font', 'Which wording for the empty state?', 'run the backfill locally',
  'Check the production banner and access the page', 'run `node scripts/backfill.mjs`', 'After the backfill, check the page on staging', 'Read the log of scripts/backfill.mjs. Check the page on staging.'];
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
t('AC1 a login on its own takes the name before it, never the person\'s', [peopleIn('Sam, @sam', me), peopleIn('you, @mousedown', me), peopleIn('Avery Dev, @mousedown', me)], [[{ name: 'Sam', login: 'sam' }], ...Array(2).fill([{ name: 'mousedown', login: 'mousedown' }])]);
{
  const SAM = [{ name: 'Sam Reviewer', login: 'sam-reviewer' }];
  const forms = ['(GitHub `sam-reviewer`)', '(GitHub: sam-reviewer)', '(`sam-reviewer`)', '(sam-reviewer)', '\\(sam-reviewer)', '\\(sam-reviewer\\)', '(@sam-reviewer)'];
  t('DS-2010 AC1 a login is read in each form it is written in', forms.map((f) => peopleIn(`Sam Reviewer ${f}`, me)), forms.map(() => SAM));
  t('DS-2010 AC1 the word GitHub alone is no login', peopleIn('Sam Reviewer (GitHub)', me), [{ name: 'Sam Reviewer', login: null }]);
}
t('AC2 steps by their owner', [stepWords(['A-1', 'A-2']), stepWords(['A-1', 'A-2'], (k) => (k === 'A-1' ? 'Chris' : null))], ['your step A-1, A-2', "Chris's step A-1, your step A-2"]);

// ---- the pass's lines: whose the steps holding a merge are, and whose a stuck PR is
process.env.DESK_CONFIG_ROOT = scratch('desk-step-owner-');
const SLUG = 'acme__owner';
// SLUG's §3 pr-request-review is unset, so desk asks no reviewer; ASKING's is yes; ALONE's too, with no reviewer but the person.
const ASKING = 'acme__asking', ALONE = 'acme__alone', NO_LOGIN = 'acme__nologin';
for (const [slug, reviewers, may] of [[NO_LOGIN, 'Chris Anthony', 'yes'],[SLUG, 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)', null], [ASKING, 'Avery Dev (@acme-dev), Chris Anthony (@mousedown)', 'yes'], [ALONE, 'Avery Dev (@acme-dev)', 'yes']]) {
  mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
  writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), '## 1. Who you are\n\n| Field | Value |\n|---|---|\n| GitHub handle | `acme-dev` |\n| Jira display name | `Avery Dev` |\n\n'
    + (may ? `## 3. Permissions\n\n| Key | Action | Recommended | Your setting |\n|---|---|---|---|\n| \`pr-request-review\` | Request a review | \`ask\` | \`${may}\` |\n\n` : '')
    + `## 4. Repo\n\n| Field | Value |\n|---|---|\n| Environments you cannot reach | \`staging\` |\n| Review account | \`desk-pull: ~/.config/gh-desk-pull\` |\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n| Code reviewer | \`${reviewers}\` | \`yes\` |\n| Staging owner | \`Sam Ops\` | \`yes\` |\n`);
}
// ---- a review gap asking for a measurement: who runs its command
{
  const gapOf = (cmd, why = 'it is refused for workers') => `PERSON'S CALL · AC3: "under 300 rows on staging's database" — MEASURE: \`${cmd}\`: ${why}`;
  const asked = (gap) => personGapLines([gap])[0];
  // Two more configs with staging out of reach: the infra owner's where no staging owner is named, and no one's.
  for (const [slug, people] of [['acme__infra', '| Infra and security owner | `Jo Park` | `yes` |\n| Staging owner | `none` | `yes` |\n'], ['acme__nobody', '| Staging owner | `TODO` | |\n']]) {
    mkdirSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug), { recursive: true });
    writeFileSync(join(process.env.DESK_CONFIG_ROOT, 'repos', slug, 'config.md'), `## 1. Who you are\n\n| Field | Value |\n|---|---|\n| Name | \`Avery Dev\` |\n\n## 4. Repo\n\n| Field | Value |\n|---|---|\n| Environments you cannot reach | \`staging\` |\n\n### People, by role\n\n| Role | Currently | Confirmed |\n|---|---|---|\n${people}`);
  }
  const CMD = 'node scripts/count.mjs --all', NEEDS_IT = gapOf(CMD, 'it needs staging credentials');
  const TAIL = `to run \`${CMD}\`, and reply with the number they get, naming AC3 ("AC3: <number>"); answer.mjs writes it into the ticket's Decisions, which settles it, so it is not asked again]`;
  const LEAD = `${NEEDS_IT} [no worker can run this measurement: it needs staging credentials, which config §4 says you do not have,`;
  t('DS-1937 AC1 a measurement needing staging credentials names the Staging owner as the one to run it', measureGap(SLUG, asked(NEEDS_IT)), `${LEAD} so ask Sam Ops, the Staging owner, ${TAIL}`);
  t('DS-1937 AC1 so does one a stuck reason quotes with no ask', measureGap(SLUG, NEEDS_IT), measureGap(SLUG, asked(NEEDS_IT)));
  t('DS-1937 AC1 with no staging owner it is the infra owner\'s, as for any step', measureGap('acme__infra', asked(NEEDS_IT)), `${LEAD} so ask Jo Park, the Infra and security owner, ${TAIL}`);
  t('DS-1937 AC2 with no owner named it says so and which config row to fill in', measureGap('acme__nobody', asked(NEEDS_IT)), `${LEAD} and no owner is named for them: fill in the Staging owner row of config §4 People with /desk-setup, then ask that person ${TAIL}`);
  const byStaging = (gap) => measureGap(SLUG, asked(gap)).includes('so ask Sam Ops, the Staging owner,');
  t('DS-1937 AC1 the command alone can say it, and words that make a step the person\'s do not hide it',
    [gapOf('psql "$STAGING_DATABASE_URL" -c "select count(*) from orders"'), gapOf(CMD, 'sign in with the staging credentials first')].map(byStaging), [true, true]);
  // The criterion's own words name staging's database, which its command does not need.
  const free = [gapOf(CMD), gapOf(CMD, 'it needs production credentials'), 'PERSON\'S CALL · AC2: "x" — it needs staging credentials', 'AC5: "x" — the badge is missing'];
  t('DS-1937 AC3 one needing no credentials the person lacks, and any other gap, reads as it did', free.map((g) => measureGap(SLUG, asked(g))), free.map(asked));
  t('DS-1937 AC3 and with no config to read', measureGap('acme__none', asked(NEEDS_IT)), asked(NEEDS_IT));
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
{
  // The person gives the approval on a PR someone else opened for the person's own ticket, beside a check whose
  // command needs credentials they lack.
  const beside = { why: 'still red', checks: [{ name: 'gate' }, { name: 'migrate', command: 'run the migrations against staging' }, { name: 'lint' }] };
  t('AC3 a step needing credentials the person lacks, beside their own approval, names that environment\'s owner', prCause(SLUG, gated('other'), { assignee: 'Avery Dev' }, beside),
    { cause: 'step', adds: 'Clearing "migrate" is Sam Ops\'s step, not yours: it needs staging credentials, which config §4 says you do not have, and gives to them as Staging owner' });
  // A draft has no note of the merge driver's: the hold a later push put it under is the one the pass kept.
  const draft = (pr, author) => ({ ...gated(author, []), hold_read: { pr, hold: 'merge hold: code-owner approval — `infra/**`' } });
  t('AC1 whose merge a held draft\'s is goes by the hold the pass read on that PR', [mergeTaker(SLUG, draft(1, 'acme-dev'), null), mergeTaker(SLUG, draft(2, 'acme-dev'), null), mergeTaker(SLUG, draft(1, 'other'), null)], ['Chris Anthony', null, null]);
}
// DS-2020: who a ticket's PR still waits on for a review, and whether that wait is all there is on it.
{
  const NOTE = { code: 'approval', text: 'approval: GitHub needs an approving review' };
  const at = '2026-12-20T00:00:00.000Z', later = '2026-12-20T01:00:00Z';
  const askedOf = (status = {}, more = {}) => ({ ...gated('acme-dev', []), state: 'done', approval_asked: { pr: 1, head: 'h1', to: ['mousedown', 'joni-p'], at }, ...more, pr_status: { ...gated('acme-dev', []).pr_status, ...status } });
  const comment = { answers: [{ by: 'mousedown', state: 'COMMENTED', at: later }] };
  t('DS-2020 AC1 a request stands for each reviewer until they approve or submit a review', [askedOf(), askedOf({ approvals: ['mousedown'] }), askedOf(comment), askedOf({}, { approval_asked: { pr: 1, to: ['mousedown'], why: 'refused' } })].map((x) => stillAsked(x).map((p) => p.login).join()),
    ['mousedown,joni-p', 'joni-p', 'joni-p', '']);
  t('DS-2020 AC1 an approval alone, asked for, is not the person\'s; one answered with a comment is, until that reviewer is asked again',
    [reviewWaits(SLUG, askedOf(), NOTE, ['mousedown']), reviewWaits(SLUG, askedOf(comment), NOTE, ['joni-p']), reviewWaits(SLUG, askedOf(comment), NOTE, ['joni-p', 'MouseDown'])], [true, false, true]);
  t('DS-2020 AC1 a PR with a check of its own red is the person\'s', reviewWaits(SLUG, gated('acme-dev'), { code: 'red', names: ['gate', 'lint'] }, ['mousedown']), false);
  t('DS-2020 AC1 one with only the merge left waits for the review asked for, but not once a reviewer asked for changes',
    [reviewWaits(SLUG, askedOf(), { code: 'green' }, ['mousedown']), reviewWaits(SLUG, askedOf(), { code: 'running' }, ['mousedown']), reviewWaits(SLUG, askedOf({ answers: [{ by: 'mousedown', state: 'CHANGES_REQUESTED', at: later }] }), { code: 'green' }, ['joni-p'])], [true, true, false]);
  t('DS-2020 AC1 nor while a reviewer asked by hand on GitHub wants changes, or a merge hold the pass read wants a step first',
    [askedOf({ answers: [{ by: 'joni-p', state: 'CHANGES_REQUESTED', at: later }] }, { approval_asked: null }), askedOf({}, { hold_read: { pr: 1, hold: 'merge hold: apply the migration first — `db/**`' } })].map((x) => reviewWaits(SLUG, x, { code: 'green' }, ['mousedown'])), [false, false]);
  t('DS-2020 AC1 handing the PR to a second reviewer keeps one asked again after an earlier review', handedAsk({ ...askedOf({ answers: [{ by: 'mousedown', state: 'COMMENTED', at: '2026-12-19T00:00:00Z' }] }, { approval_asked: { pr: 1, head: 'h1', to: ['mousedown'], at } }) }, 'joni-p', later).to, ['mousedown', 'joni-p']);
  t('DS-2020 AC4 a login is named as config §4 People names it', [nameOfLogin(SLUG, 'MouseDown'), nameOfLogin(SLUG, 'someone')], ['Chris Anthony', 'someone']);
}
const parkOf = (key, more = {}) => ({ key, state: 'parked', park: { question: 'q', since: '2026-12-20T00:00:00.000Z' }, ...more });
t('AC2 another person\'s park the person answered is acted on, so it is left out of theirs',
  [...theirParks([parkOf('P-1'), parkOf('P-2'), parkOf('P-3'), parkOf('P-4', { state: 'done' })], (x) => x.key !== 'P-3', (x) => x.key === 'P-2')], ['P-1']);

// ---- the approvals a pass asks for on GitHub
const LINE = 'Approval required — 1 protected file(s): `apps/web/package.json`.';
const pr = (n, more = {}, status = {}) => ({ key: `K-${n}`, state: 'done', result: { pr: n }, ...more,
  pr_status: { pr: n, state: 'OPEN', isDraft: false, author: 'acme-dev', head: `h${n}`, approvals: [], checks: [{ name: 'gate', error: LINE }], ...status } });
function drive(tickets, more = {}, answer = { ok: true, out: '' }) {
  const s = { tickets: Object.fromEntries(tickets.map((x) => [x.key, x])), own: (x) => x.pr_status.author === 'acme-dev', red: () => false, reviewers: [{ name: 'Chris', login: 'mousedown' }, { name: 'Jo', login: null }], requested: () => ({ logins: [], at: null }), perm: 'yes', passAt: '2026-12-20T00:00:00.000Z', dry: false, ...more };
  return runSteps({ name: 'approvals asked', snapshot: () => s, decide: decideAskApprovals, report: { failed: [] }, handlers: { set: () => null, report: () => null, 'request-review': () => answer } });
}
const asked = (as) => as.filter((a) => a.type === 'request-review').map((a) => `${a.pr} ${a.to.join()}`);
const record = (as) => as.filter((a) => a.type === 'set').map((a) => JSON.parse(a.fields[0].slice('approval_asked='.length)));
t('AC1 a review of the person\'s own PR is requested from the reviewers with a login, and recorded', [asked(drive([pr(1)])), record(drive([pr(1)]))], [['1 mousedown'], [{ pr: 1, head: 'h1', to: ['mousedown'], at: '2026-12-20T00:00:00.000Z' }]]);
t('AC1 so is one held by GitHub\'s review decision alone', asked(drive([pr(2, { merge_blocked: 'approval: GitHub needs an approving review' }, { checks: [] })])), ['2 mousedown']);
const heldFor = (n, why) => pr(n, { merge_blocked: `merge hold: ${why} — \`apps/web/**\`` }, { checks: [] });
t('AC1 so is one a merge hold keeps for an approving review, never one held for a sign-off elsewhere or with a check failing',
  [asked(drive([heldFor(8, 'needs an approving review')])), asked(drive([heldFor(9, 'legal signs off the copy in Jira')])), asked(drive([heldFor(8, 'needs an approving review')], { red: () => true }))], [['8 mousedown'], [], []]);
t('AC1 a code-owner hold is one in any spelling, as gate.mjs words it with the owners it names',
  ['code-owner approval from @acme/finance (code-owner approval from @acme/finance)', 'needs codeowner review', 'Code owner approval', 'owner sign-off'].map((why) => asked(drive([heldFor(8, why)])).length), [1, 1, 1, 0]);
// An adopted PR's number is text until a fix try writes it as a number: the request made before that still stands.
{
  const adopted = pr(1, { result: { pr: 1 }, approval_asked: { pr: '1', head: 'h0', to: ['mousedown'], at: '2026-12-20T00:00:00Z' } }, { answers: [{ by: 'mousedown', state: 'CHANGES_REQUESTED', at: '2026-12-20T01:00:00Z' }] });
  t('AC1 a request made on a PR number kept as text is not made again once it is a number, and its answer is still read',
    [asked(drive([adopted])), asked(drive([pr(1, { result: { pr: '1' } })])), prCause(ASKING, adopted, null, red('gate'))], [[], ['1 mousedown'], { cause: 'step', adds: 'Its approval is not yours to give: @mousedown requested changes, so settle them, then ask @mousedown to review it again' }]);
}
t('AC1 never for a PR someone else opened, a draft, one closed, one approved, or one asking for no approval',
  asked(drive([pr(3, {}, { author: 'other' }), pr(4, {}, { isDraft: true }), pr(5, {}, { state: 'CLOSED' }), pr(6, {}, { approvals: ['mousedown'] }), pr(7, {}, { checks: [{ name: 'lint', error: 'x is unused' }] })])), []);
t('AC1 nothing is asked unless §3 pr-request-review is yes, nor with no login to ask, nor on a dry run', [asked(drive([pr(1)], { perm: 'ask' })), asked(drive([pr(1)], { reviewers: [{ name: 'Jo', login: null }] })), asked(drive([pr(1)], { dry: true }))], [[], [], []]);
const was = (more) => ({ approval_asked: { pr: 1, head: 'h0', to: ['mousedown'], at: 'x', ...more } });
const OLD_APPROVAL = { answers: [{ by: 'mousedown', state: 'OUTDATED', at: null }] };
t('AC1 it is asked once a PR: again at a new head only where it was refused or its approval was outdated',
  [drive([pr(1, was({}))]), drive([pr(1, was({ why: 'no' }))]), drive([pr(1, was({ why: 'no', head: 'h1' }))]), drive([pr(1, was({}), OLD_APPROVAL)]), drive([pr(1, was({ head: 'h1' }), OLD_APPROVAL)]), drive([pr(1, was({ pr: 9 }))])].map((as) => asked(as).length), [0, 1, 0, 1, 0, 1]);
t('AC1 a request is kept with the time it was made, which its answers are read against', record(drive([pr(1)], {}, { ok: true, out: '', at: '2026-12-20T00:03:00.000Z' }))[0].at, '2026-12-20T00:03:00.000Z');
t('AC1 a refused request is recorded with GitHub\'s reason and reported as failed', [record(drive([pr(1)], {}, { ok: false, out: 'x\nnot a collaborator' }))[0].why, drive([pr(1)], {}, { ok: false, out: 'no' }).find((a) => a.type === 'report').list], ['not a collaborator', 'failed']);

// A review GitHub already lists as requested is kept as asked, and never requested again.
{
  const AT = '2026-12-20T02:00:00.000Z', on = (...logins) => ({ requested: () => ({ logins, at: AT }) });
  const TWO = { reviewers: [{ name: 'Chris', login: 'MouseDown' }, { name: 'Joni', login: 'joni-p' }] };
  const got = (...a) => { const as = drive(...a); return [asked(as), record(as)]; };
  const kept = (to, more = {}) => ({ pr: 1, head: 'h1', to, at: AT, found: true, ...more });
  t('DS-2010 AC3 a reviewer already requested on GitHub is not asked again, and their request is kept', got([pr(1)], on('mousedown')), [[], [kept(['mousedown'])]]);
  t('DS-2010 AC3 so is it where desk may not ask, as keeping it asks nobody', got([pr(1)], { ...on('mousedown'), perm: 'ask' }), [[], [kept(['mousedown'])]]);
  t('DS-2010 AC3 someone else\'s request is not the reviewer\'s', [got([pr(1)], { ...on('someone'), perm: 'ask' }), asked(drive([pr(1)], on('someone')))], [[[], []], ['1 mousedown']]);
  t('DS-2010 AC3 of two reviewers only the one not yet requested is asked, and both are kept; refused, the one that stands is', [got([pr(1)], { ...on('mousedown'), ...TWO }), got([pr(1)], { ...on('mousedown'), ...TWO }, { ok: false, out: 'no' })],
    [[['1 joni-p'], [kept(['MouseDown']), kept(['MouseDown', 'joni-p'])]], [['1 joni-p'], [kept(['MouseDown'])]]]);
  const commented = pr(1, { approval_asked: { pr: 1, head: 'h1', to: ['mousedown'], at: '2026-12-20T00:00:00Z' } }, { answers: [{ by: 'mousedown', state: 'COMMENTED', at: '2026-12-20T01:00:00Z' }] });
  t('DS-2010 AC3 one the person requested again after an answer stands anew', got([commented], on('mousedown')), [[], [kept(['mousedown'])]]);
  // Of two asked, one answered and the other has not: the answer stays the person's to settle.
  const half = (state, head = 'h1') => pr(1, { approval_asked: { pr: 1, head, to: ['MouseDown', 'joni-p'], at: '2026-12-20T00:00:00Z' } }, { answers: [{ by: 'mousedown', state, at: '2026-12-20T01:00:00Z' }] });
  t('DS-2010 AC3 a reviewer still requested takes no place of a request another has answered', ['COMMENTED', 'CHANGES_REQUESTED', 'OUTDATED'].map((x) => got([half(x, 'h0')], { ...on('joni-p'), ...TWO, perm: x === 'OUTDATED' ? 'ask' : 'yes' })), Array(3).fill([[], []]));
  t('DS-2010 AC3 an outdated one is asked for again beside it, and a refusal is kept, so it is not tried each pass', [got([half('OUTDATED', 'h0')], { ...on('joni-p'), ...TWO }), got([half('OUTDATED', 'h0')], { ...on('joni-p'), ...TWO }, { ok: false, out: 'no' })],
    [[['1 MouseDown'], [kept(['joni-p', 'MouseDown'])]], [['1 MouseDown'], [{ pr: 1, head: 'h1', to: ['MouseDown'], at: '2026-12-20T00:00:00.000Z', why: 'no' }]]]);
  // A PR whose request desk knows of, one it asks for no approval, and a dry run.
  const never = { requested: () => { throw new Error('read'); } };
  t('DS-2010 AC3 GitHub is not read for a PR that needs no asking', [got([pr(1, { approval_asked: { pr: 1, head: 'h0', to: ['mousedown'], at: 'x' } })], never), got([pr(1, {}, { isDraft: true })], never)], [[[], []], [[], []]]);
  t('DS-2010 AC3 a dry run keeps nothing', got([pr(1)], { ...on('mousedown'), dry: true }), [[], []]);
  t('DS-2010 AC3 the batch\'s own PR is kept the same way', drive([], { ...on('mousedown'), batchPr: { ...pr(70), key: 'batch PR' } }).filter((a) => a.type === 'set-batch').map((a) => a.fields[0]),
    [`promotion.approval_asked=${JSON.stringify({ pr: 70, head: 'h70', to: ['mousedown'], at: AT, found: true })}`]);
  let reads = 0;
  const list = requestsNow(() => { reads++; return { prs: [{ number: 1, reviewRequests: [{ login: 'MouseDown' }, { slug: 'core' }] }, { number: 2 }] }; }, () => Date.parse(AT));
  t('DS-2010 AC3 the open-PR list is read once, a team or an unread request naming no login, with a time before the read', [reads, list(1), list('2').logins, list(3).logins, reads], [0, { at: '2026-12-20T01:59:30.000Z', logins: ['mousedown'] }, [], [], 1]);
  t('DS-2010 AC3 and one that cannot be read names no one', requestsNow(() => { throw new Error('HTTP 502'); })(1).logins, []);
}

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
    [[`promotion.review=${JSON.stringify(p.review)}`], { pr: 70, state: 'OPEN', draft: false, head: 'e1', author: 'acme-dev', approvals: ['mousedown'], answers: [{ by: 'joni-p', state: 'OUTDATED', at: null }] }]);
  t('AC1 one read with no author records nothing', [keepReview({ pr: 70 }, { state: 'OPEN' }, (f) => wrote.push(f)), wrote.length], [{ pr: 70 }, 1]);
}
const stepOfBatch = (...a) => { const s = batchPrStep(ASKING, batchOf(...a)); return s && [s.cause, s.who ?? null, s.sent]; };
t('AC1 the person\'s own batch PR held for an approval is its reviewer\'s step; another\'s, an approved one, one held for another step and one unread are not',
  [stepOfBatch(read('acme-dev')), stepOfBatch(read('other')), stepOfBatch(read('acme-dev', ['mousedown'])), stepOfBatch(read('acme-dev'), { merge_blocked: APPLY }), stepOfBatch(null)],
  [['others-step', 'Chris Anthony', true], null, null, null, null]);
{
  const counted = { merge_blocked: `${APPROVE} (and 1 more merge hold(s))` };
  t('AC1 nor is one whose note counts another hold, whose step may be the person\'s, and no review of it is requested',
    [stepOfBatch(read('acme-dev'), counted), asked(drive([], { batchPr: batchPr(batchOf(read('acme-dev'), counted)) }))], [null, []]);
}
t('DS-2010 AC4 with no login to ask, a bot\'s approval or none, the batch PR and a stuck PR say to add one',
  [...[[], ['github-actions']].map((approvals) => batchPrStep(NO_LOGIN, batchOf(read('acme-dev', approvals))).said), prCause(NO_LOGIN, gated('acme-dev'), null, red('gate')).adds],
  [...Array(2).fill('Your account opened it, so its approval is not yours to give: '), 'Its approval is not yours to give: '].map((lead, i) => `${lead}config §4 Code reviewer gives no GitHub login for Chris Anthony, so add it there with /desk-setup, written "Chris Anthony (login)", for desk to ask them${i < 2 ? '.' : ''}`));
t('DS-2010 AC5 under a merge hold too, a bot\'s approval, desk\'s review account\'s included, leaves the PR its reviewer\'s step; a person\'s settles it, on the Code reviewer row or not',
  [['github-actions'], ['desk-pull'], ['joni-p'], ['github-actions', 'joni-p']].map((by) => stepOfBatch(read('acme-dev', by))), [...Array(2).fill(['others-step', 'Chris Anthony', true]), null, null]);
const kidHeld = (k, hold) => ({ key: k, merged_at: '2026-12-02T00:00:00Z', promotion_hold: hold });
t('AC1 so is one held by an approval its children carried in, but not beside a carried step the person takes',
  [stepOfBatch(read('acme-dev'), { merge_blocked: null }, { A: kidHeld('A', 'a code owner must approve it — `db/**`') }), stepOfBatch(read('acme-dev'), { merge_blocked: null }, { A: kidHeld('A', 'a code owner must approve it — `db/**`; apply the migration first — `db/**`') })],
  [['others-step', 'Chris Anthony', true], null]);
// Whenever the line is the reviewers', a request for their review stands or the very next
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
// A request stands only while the reviewer it asked has submitted nothing since. Each
// case is read by both reads of a PR, a ticket's and the batch's own, under a merge hold and an `approval:` note,
// asked at head e1 at noon: whose step it is, whether the pass asks again, and what the line says.
{
  const NOTE = 'approval: GitHub needs an approving review: a person approves it before desk merges it';
  const rv = (state, at = '12:30', oid = 'e1', login = 'mousedown') => ({ state, submittedAt: `2026-12-20T${at}:00Z`, commit: { oid }, author: { login } });
  const REQUEST = { pr: 70, head: 'e1', to: ['mousedown'], at: '2026-12-20T12:00:00.400Z' };
  const theirs = (said) => ['Chris Anthony', 0, said], again = (said) => ['Chris Anthony', 1, said], mine = (said) => [null, 0, said];
  const STANDS = theirs('Desk requested a review from @mousedown on GitHub.');
  const CHANGES = mine('@mousedown requested changes, so settle them, then ask @mousedown to review it again.');
  const COMMENT = mine('@mousedown answered with a comment and no approval, so settle what it says, then ask @mousedown to review it again.');
  const cases = {
    'nothing submitted': ['e1', [], STANDS],
    'nothing submitted, then pushed to': ['e2', [], STANDS],
    'a comment before the request': ['e1', [rv('COMMENTED', '11:59')], STANDS],
    'another person\'s comment': ['e1', [rv('COMMENTED', '12:30', 'e1', 'joni-p')], STANDS],
    'approved, then dismissed by a push': ['e2', [rv('DISMISSED')], again('The review from @mousedown was dismissed, so the next pass requests their review again on GitHub.')],
    'dismissed with no push': ['e1', [rv('DISMISSED')], mine('the review from @mousedown was dismissed, so ask @mousedown to review it again.')],
    'approved, then outdated by a push': ['e2', [rv('APPROVED')], again('A push outdated the approval from @mousedown, so the next pass requests their review again on GitHub.')],
    'changes requested': ['e1', [rv('CHANGES_REQUESTED')], CHANGES],
    'changes requested, then pushed to': ['e2', [rv('CHANGES_REQUESTED')], CHANGES],
    'changes requested, then a comment': ['e2', [rv('CHANGES_REQUESTED'), rv('COMMENTED', '12:40')], CHANGES],
    'a comment in the second it was asked': ['e1', [rv('COMMENTED', '12:00')], COMMENT],
    'a comment, then pushed to': ['e2', [rv('COMMENTED')], COMMENT],
    'a comment, then an outdated approval': ['e2', [rv('COMMENTED'), rv('APPROVED', '12:40')], again('A push outdated the approval from @mousedown, so the next pass requests their review again on GitHub.')],
  };
  const reviewers = [{ name: 'Chris', login: 'mousedown' }];
  const view = (head, reviews) => ({ ...read('acme-dev'), headRefOid: head, reviews });
  const onTicket = (note, head, reviews, slug = ASKING, request = REQUEST) => {
    const x = { key: 'K-70', state: 'done', result: { pr: 70 }, merge_blocked: note, approval_asked: request, pr_status: statusOfView(view(head, reviews), 70) };
    const i = handed({ slug }, x, { need: 'N.', actions: [['waiting', 'why']] }, { w: note === NOTE ? { code: 'approval', text: NOTE } : { code: 'hold', why: 'a code owner must approve it' } });
    return { who: i.owner ?? null, requests: asked(drive([x], { reviewers })).length, said: i.need, wait: heldWait(slug, { hold: APPROVE, t: x }), advised: i.actions.some(([, why]) => why) };
  };
  const onBatch = (note, head, reviews, slug = ASKING, request = REQUEST) => {
    const q = batchOf(view(head, reviews), { merge_blocked: note, approval_asked: request }), s = batchPrStep(slug, q);
    return { who: s.who ?? null, requests: asked(drive([], { batchPr: batchPr(q), reviewers })).length, said: s.said, wait: heldWait(slug, { hold: APPROVE, batch: q }) };
  };
  for (const [what, on] of [['a ticket\'s PR', onTicket], ['the batch\'s own PR', onBatch]]) {
    for (const [under, note] of [['a merge hold', APPROVE], ['an approval: note', NOTE]]) {
      for (const [name, [head, reviews, [who, requests, said]]] of Object.entries(cases)) {
        const got = on(note, head, reviews);
        t(`AC1 ${what} under ${under}, ${name}`, [got.who, got.requests, got.said.endsWith(said) || got.said], [who, requests, true]);
        // What is pushed: nothing while someone is asked, else what the reviewer answered.
        t(`AC1 ${what} under ${under}, ${name}: its push`, got.wait.theirs === true || got.wait.ask, who ? true : `its approval, which you cannot give, as your account opened it: ${said.slice(0, -1)}`);
      }
    }
  }
  // GitHub can want more than the approval the head has: two, a code owner's, or one from someone with write
  // access. Nobody is then asked, unless another reviewer has still to answer, so it is not said that someone is.
  const TWO = { ...REQUEST, to: ['mousedown', 'joni-p'] }, STILL = '@mousedown approved this commit and it still wants an approval, so see on GitHub whose is missing and ask them.';
  for (const [what, on] of [['a ticket\'s PR', onTicket], ['the batch\'s own PR', onBatch]]) {
    const got = (request) => { const g = on(NOTE, 'e1', [rv('APPROVED')], ASKING, request); return [g.who, g.requests, g.said.endsWith(STILL)]; };
    t(`AC1 ${what} approved at its head and still held for an approval is the person's, asked of the approver or of no one`, [got(REQUEST), got(null)], [[null, 0, true], [null, 0, true]]);
    t(`AC1 ${what} the same, while another reviewer asked has not answered, is still theirs`, got(TWO), ['Chris Anthony', 0, false]);
  }
  // The request the person's hand makes keeps those desk asked before who have not answered, and no one else.
  const handed2 = (asked_, status) => handedAsk({ result: { pr: 70 }, approval_asked: asked_, pr_status: { head: 'e2', ...status } }, 'mousedown', 'T');
  t('AC1 a review asked for by hand is kept beside the requests still open', [handed2(TWO, {}), handed2(TWO, { answers: [{ by: 'joni-p', state: 'COMMENTED' }] }), handed2({ ...TWO, why: 'no' }, {}), handed2(null, {})].map((x) => [x.pr, x.head, x.at, x.to.join()]),
    [['joni-p,mousedown'], ['mousedown'], ['mousedown'], ['mousedown']].map(([to]) => [70, 'e2', 'T', to]));
  // The pass's line on a ticket stuck on the check that asks for that approval: said as the person's, with the answer.
  const stuckOn = (reviews) => { const report = causedReport({ waiting: [], waits: [] }); report.say(prCause(ASKING, { ...gated('acme-dev'), state: 'done', approval_asked: { ...REQUEST, pr: 1 }, pr_status: { ...gated('acme-dev').pr_status, head: 'e1', answers: reviewAnswers(reviews, 'e1') } }, null, red('gate')), 'K-1: STUCK'); return [report.waiting, report.waits]; };
  t('AC1 the pass\'s line on a PR stuck on that approval is the reviewer\'s while they are asked, then the person\'s, saying what was answered', [stuckOn([]), stuckOn([rv('COMMENTED')])],
    [[[], ["K-1: STUCK (Chris Anthony's step, not yours)"]], [['K-1: STUCK. Its approval is not yours to give: @mousedown answered with a comment and no approval, so settle what it says, then ask @mousedown to review it again'], []]]);
  t('AC1 a step the reviewer handed back recommends the person nothing', onTicket(APPROVE, 'e1', [rv('CHANGES_REQUESTED')]).advised, false);
  // With no grant to ask again, an approval a push outdated is the person's to ask for, on either PR.
  t('AC1 where desk may not ask again, an outdated approval is the person\'s to ask for',
    [onTicket, onBatch].map((on) => { const { who, said } = on(APPROVE, 'e2', [rv('APPROVED')], SLUG); return [who, said.endsWith('a push outdated the approval from @mousedown, so ask @mousedown to review it again.')]; }), [[null, true], [null, true]]);
  t('AC1 an approval of the head ends no request, nor does a comment beside it', reviewAnswers([rv('APPROVED'), rv('COMMENTED', '12:40'), rv('PENDING')], 'e1'), []);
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
  // Three pushes to the person's own PR: it opens under a hold that is no approval, a second push adds a file
  // under a code owner's, which is when the merge is asked for, and a third reverts the first file.
  {
    const state = scratch('desk-hold-ask-');
    const ci = { glob: '.github/**', why: 'workflow change', files: ['.github/workflows/ci.yml'] }, db = { glob: 'db/**', why: 'a code owner must approve it', files: ['db/m.sql'] };
    let own = { ...gated('acme-dev', []), state: 'done' }, said = null;
    const push = (head, holds) => {
      const r = newHolds(own, { state: 'OPEN', pr: 1, head, base: 'main' }, { defaultBranch: 'main', read: () => ({ head, holds }), waitOf: (hold, x) => heldWait(SLUG, { hold, t: x }) });
      said = r.line ?? null;
      own = { ...own, hold_read: writeHoldAsks(state, r), new_holds: r.holds };
    };
    const listed = (more = {}) => readAsks(state).map((a) => { const i = handAsk(SLUG, a, item, [{ slug: SLUG, q: { tickets: { 'K-1': { ...own, ...more } } } }], () => null); return [a.hold, i.owner ?? null]; });
    const WORKFLOW = 'merge hold: workflow change — `.github/**`', COUNTED = `${APPROVE} (and 1 more merge hold(s))`;
    // The PR's own item out of draft, the reviews the next pass requests on it, and who desk-q says merges it.
    const itself = (merge_blocked, more = {}) => {
      const x = { ...own, merge_blocked, ...more, pr_status: { ...own.pr_status, isDraft: false } };
      return [handed({ slug: ASKING }, x, { need: 'N.', actions: [] }, { w: { code: 'hold' } }).owner ?? null, asked(drive([x])).length, mergeTaker(ASKING, x, null)];
    };
    const asDraft = (merge_blocked, isDraft = true) => ({ merge_blocked, pr_status: { ...own.pr_status, isDraft } });
    push('a1', [ci]);
    push('b2', [ci, db]);
    t('AC1 the PR\'s own item is the person\'s, with no review requested, where the merge driver\'s note names the approval and only counts the other hold', itself(COUNTED), [null, 0, null]);
    t('AC1 a merge ask under a hold that is no approval is the person\'s, also where the merge driver\'s note names the approval and only counts that hold',
      [listed(), listed({ merge_blocked: COUNTED })], Array(2).fill([[WORKFLOW, null]]));
    push('c3', [db]);
    t('AC1 it is the reviewer\'s once both holds want an approval, a count in the note or not', [itself(APPROVE), itself(COUNTED, { merge_blocked_approval: true }), itself(WORKFLOW)], [['Chris Anthony', 1, 'Chris Anthony'], ['Chris Anthony', 1, 'Chris Anthony'], [null, 0, null]]);
    // §4 Merge holds edited with no push: the driver counts a hold the pass's read of the same commit does not have.
    for (const [what, hold] of [['no hold', null], ['only the approval', APPROVE]]) {
      const read = { ...own.hold_read, head: 'c3', hold };
      t(`AC1 a counted note stays the person's where the pass recorded ${what} at the same commit, unless the merge driver recorded that every hold wants an approval`,
        [{}, { merge_blocked_approval: false }, { merge_blocked_approval: true }].map((x) => itself(COUNTED, { hold_read: read, ...x })), [[null, 0, null], [null, 0, null], ['Chris Anthony', 1, 'Chris Anthony']]);
    }
    // The pass's read of c3 names a hold since taken out of §4 Merge holds, and the driver has read that commit since.
    {
      const old = { hold_read: { ...own.hold_read, head: 'c3', hold: WORKFLOW }, merge_blocked_approval: true }, REVIEWERS = ['Chris Anthony', 1, 'Chris Anthony'], MINE = [null, 0, null];
      t('DS-1938 AC1 a hold the pass read is dropped once the merge driver records, later and at the same commit, that every hold wants an approval',
        [itself(APPROVE, { ...old, merge_blocked_head: 'c3' }), itself(COUNTED, { ...old, merge_blocked_head: 'c3' })], [REVIEWERS, REVIEWERS]);
      t('DS-1938 AC1 so is it for the merge ask', listed({ ...old, merge_blocked: APPROVE, merge_blocked_head: 'c3' }), [[WORKFLOW, 'Chris Anthony']]);
      t('DS-1938 AC2 a commit pushed after the merge driver\'s record, read by the pass under a hold that wants more, stays the person\'s',
        [itself(APPROVE, { ...old, merge_blocked_head: 'b2' }), itself(APPROVE, { ...old, merge_blocked_head: null })], [MINE, MINE]);
      t('DS-1938 the pass\'s read counts where the driver recorded that a hold wants more, and on a draft, which the driver does not read',
        [itself(COUNTED, { ...old, merge_blocked_approval: false, merge_blocked_head: 'c3' })[0], mergeTaker(ASKING, { ...own, ...old, ...asDraft(APPROVE), merge_blocked_head: 'c3' }, null)], [null, null]);
    }
    t('AC1 the review an ask says the next pass requests is requested, though the merge driver has written no note', itself(null), ['Chris Anthony', 1, 'Chris Anthony']);
    t('AC1 a note counting a hold no pass has read stays the person\'s', itself(COUNTED, { hold_read: null }), [null, 0, null]);
    t('AC1 on a PR put back to draft, the merge driver\'s old note keeps no ask on the person\'s list; out of draft its note counts', [listed(asDraft(WORKFLOW)), listed(asDraft(WORKFLOW, false))], [[[WORKFLOW, 'Chris Anthony']], [[WORKFLOW, null]]]);
    t('AC1 nor does it say who merges that draft', mergeTaker(SLUG, { ...own, ...asDraft(WORKFLOW) }, null), 'Chris Anthony');
    t('AC1 a draft with that old note and no read of the pass\'s goes by the hold the ask was raised under', listed({ ...asDraft(APPROVE), hold_read: null }), [[WORKFLOW, null]]);
    t('AC1 once a push leaves only the code owner\'s hold, that ask is the reviewer\'s, on a draft and under the merge driver\'s note', [listed(), listed({ merge_blocked: APPROVE })], Array(2).fill([[WORKFLOW, 'Chris Anthony']]));
    t('AC1 that ask stays the person\'s while the merge driver\'s note names a hold whose desk check did not run, which the pass\'s read leaves out',
      listed({ merge_blocked: 'merge hold: apply the migration first — db/**, 1 file(s), e.g. db/m.sql; check `migrated` not run: it also touches a hold no check clears: a code owner must approve it — db/**' }), [[WORKFLOW, null]]);
    t('AC1 with no read of the pass\'s, the ask goes by the merge driver\'s note, else by the hold it was raised under', [listed({ hold_read: null, merge_blocked: APPROVE }), listed({ hold_read: null })], [[[WORKFLOW, 'Chris Anthony']], [[WORKFLOW, null]]]);
    // A draft's later push, the hold last read gone: its line goes by this pass's read.
    own = { ...own, ...asDraft(WORKFLOW), hold_read: { ...own.hold_read, files: [], hold: WORKFLOW } };
    push('d4', [{ ...db, files: ['db/n.sql'] }]);
    t('AC1 the line on a draft\'s new hold goes by the holds just read', said?.startsWith('K-1: PR #1 now needs Chris Anthony: db/n.sql'), true);
  }
  // `on` or not, an ask's own words say whether it needs credentials the person lacks; a choice, and one desk settles, stay theirs.
  const DRY_RUN = { text: 'run the staging dry run and paste its output' };
  t('AC3 an ask needing credentials the person lacks is their owner\'s, naming a ticket or not; a choice and desk\'s own are not',
    [ask(DRY_RUN), ask({ ...DRY_RUN, on: 'B-1' }), ask({ ...DRY_RUN, on: 'A-1' }), ask({ ...DRY_RUN, options: ['now', 'later'] }), ask({ ...DRY_RUN, settles: 'promise' }), ask({ text: 'reply to the invoice email' })].map((x) => x[1]),
    ['Sam Ops', 'Sam Ops', 'Chris Anthony', null, null, null]);
  const script = (text) => ask({ text, on: 'B-1' }).slice(0, 2);
  t('DS-1939 AC1 a step running a backfill script against staging is listed as the Staging owner\'s, for information', script('run `node scripts/backfill.mjs` against staging'), [true, 'Sam Ops']);
  t('DS-1939 AC2 so is one running a package script', script('pnpm backfill:captions on staging'), [true, 'Sam Ops']);
  t('DS-1939 AC3 one naming a backfill script and no environment stays the person\'s', ['run `node scripts/backfill.mjs`', 'pnpm backfill:captions'].map(script), Array(2).fill([false, null]));
  t('AC2 desk-q names who merges a held PR on another person\'s ticket, and no one on the person\'s own', [mergeTaker(SLUG, tickets['A-1'], recs['A-1']), mergeTaker(SLUG, tickets['B-1'], recs['B-1'])], ['Chris Anthony', null]);
}

// ---- a merge note naming a commit the PR has moved past
{
  const HEAD = '36588b586' + '0'.repeat(31), OLD = 'dbd831a84';
  const noted = (note, head = HEAD) => ({ merge_blocked: note, pr_status: { head } });
  const approval = (sha) => `approval: "gate" needs approval from a human reviewer at ${sha}: a person approves it before desk merges it`;
  const used = (note, head) => mergeNote(noted(note, head)) === note;
  t('DS-2011 AC5 a note naming a commit other than the head is not used; one naming the head, or with no head read, is',
    [used(approval(OLD)), used(approval(HEAD.slice(0, 9))), used(approval(OLD), null)], [false, true, true]);
  t('DS-2011 AC5 so for a hold check that failed at an older commit and an old merge ref',
    [used(`merge hold: apply it — \`db/**\`; check \`m\` failed at ${OLD}: no`), used(`merge ref: no answer at ${OLD} for 75 minutes: push`)], [false, false]);
  t('DS-2011 AC5 a commit that is not the PR\'s own head is not read as one',
    [used(`merged-tree check: merged into main at ${OLD}, it fails`), used(`review feedback: 1 unresolved thread on a green PR, first a.ts:1 "broken at ${OLD}"`), used('merge hold: a code owner must approve it — `db/**`')], [true, true, true]);
  const stale = (sha) => prNeed({ tickets: {} }, { key: 'K-9', state: 'done', result: { pr: 9 }, merge_blocked: approval(sha), pr_status: { pr: 9, state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', head: HEAD, checks: [{ name: 'gate', status: 'completed', conclusion: 'success' }] } }, NOBODY, null).why?.code;
  t('DS-2011 AC5 a green PR under a note from an older commit is not put to the person as an approval', [stale(OLD) === 'approval', stale(HEAD.slice(0, 9))], [false, 'approval']);
  t('DS-2011 AC5 so for the batch\'s own PR, against the head kept on its promotion record',
    [approval(OLD), approval(HEAD.slice(0, 9)), `review gate: at ${OLD} "gate" says: 1 outstanding finding(s)`].map((note) => promotionNote({ pr: 7, merge_blocked: note, review: { pr: 7, head: HEAD } }) === note), [false, true, false]);
  t('DS-2011 AC5 with no read of that PR, its note stands', promotionNote({ pr: 7, merge_blocked: approval(OLD), review: { pr: 6, head: HEAD } }), approval(OLD));
  t('DS-2011 AC5 nor is a review of it requested', [OLD, 'h7'].map((sha) => asked(drive([pr(7, { merge_blocked: approval(sha === 'h7' ? HEAD.slice(0, 9) : sha) }, { head: HEAD, checks: [] })])).length), [0, 1]);
}

console.log(fails ? `\n${fails} check(s) did not pass` : '\nall passed');
process.exit(fails ? 1 : 0);
