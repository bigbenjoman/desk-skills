// suite: pr-status-batch (every open ticket PR's status read once per supervisor tick in batched GraphQL queries)
// layer: L1
// covers: desk/bin/pr-status-batch.mjs desk/bin/pass/pr-status.mjs
// A counting fake gh for the batched queries, and fixture PRs written both as GitHub's GraphQL answer
// and as `gh pr view --json` prints them, so the batched read is checked against the read it stands in
// for. Scratch directory only: nothing touches GitHub or your real mirror.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pr-status-batch-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const B = await import('../desk/bin/pr-status-batch.mjs');
const { statusOfView, decidePrStatus } = await import('../desk/bin/pass/pr-status.mjs');
const S = await import('../desk/bin/mirror/store.mjs');
const { openTicketPrs } = await import('../desk/bin/batch-state.mjs');

const NOW = Date.parse('2026-12-06T12:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const ZERO = '0001-01-01T00:00:00Z';
const REPO = 'acme/widgets';

// ---- fixture PRs: one spec, written as GitHub's GraphQL node and as gh prints the same PR ----------
// checks: [name, status, conclusion|null, workflow|null]; status contexts: [context, state].
const spec = (n, f = {}) => ({ n, state: 'OPEN', draft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', decision: null, merged: false,
  checks: [['tests', 'COMPLETED', 'SUCCESS', 'ci']], contexts: [], reviews: [], ...f });
const head = (s) => `h${s.n}`;
const gql = (s) => ({
  state: s.state, url: `https://github.com/${REPO}/pull/${s.n}`, mergedAt: s.merged ? iso(NOW - 60000) : null, isDraft: s.draft,
  reviewDecision: s.decision, mergeable: s.mergeable, mergeStateStatus: s.mergeState, headRefOid: head(s), headRefName: `fix/K-${s.n}`,
  baseRefName: 'main', baseRefOid: 'base1', author: { __typename: s.app ? 'Bot' : 'User', login: s.app ?? 'me' }, mergeCommit: s.merged ? { oid: `m${s.n}` } : null,
  reviews: { totalCount: s.reviews.length, nodes: s.reviews.map(([login, state, commit], i) => ({ id: `R${s.n}-${i}`, author: { login }, authorAssociation: 'OWNER', body: `review ${i}`, state, submittedAt: iso(NOW - 120000), commit: { oid: commit } })) },
  commits: { nodes: [{ commit: { oid: head(s), committedDate: iso(NOW - 3600000), statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [
    ...s.checks.map(([name, status, conclusion, wf], i) => ({ __typename: 'CheckRun', name, status, conclusion, startedAt: status === 'QUEUED' ? null : iso(NOW - 600000),
      completedAt: conclusion ? iso(NOW - 300000) : null, detailsUrl: `https://github.com/${REPO}/actions/runs/${900 + i}/job/${100 + i}`,
      checkSuite: { workflowRun: wf ? { workflow: { name: wf } } : null } })),
    ...s.contexts.map(([context, state]) => ({ __typename: 'StatusContext', context, state, targetUrl: 'https://deploy.example/1', createdAt: iso(NOW - 500000) })),
  ] } } } }] },
});
// As gh prints it (cli/cli api/export_pr.go, and a live `gh pr view` of desk-skills#2291 and #2277): unset
// times as the zero time, an empty enum as '', every commit of the PR, and fields the pass never reads.
const ghView = (s) => ({
  state: s.state, url: `https://github.com/${REPO}/pull/${s.n}`, mergedAt: s.merged ? iso(NOW - 60000) : null, isDraft: s.draft,
  reviewDecision: s.decision ?? '',
  reviews: s.reviews.map(([login, state, commit], i) => ({ id: `R${s.n}-${i}`, author: { login }, authorAssociation: 'OWNER', body: `review ${i}`, submittedAt: iso(NOW - 120000),
    includesCreatedEdit: false, reactionGroups: [], state, commit: { oid: commit } })),
  mergeable: s.mergeable, mergeStateStatus: s.mergeState, headRefOid: head(s), headRefName: `fix/K-${s.n}`, baseRefName: 'main', baseRefOid: 'base1',
  // gh prints an App's PR author as app/<slug> (seen on cli/cli#15205, Dependabot's).
  author: s.app ? { is_bot: true, login: `app/${s.app}` } : { id: 'U_1', is_bot: false, login: 'me', name: 'Me' },
  statusCheckRollup: [
    ...s.checks.map(([name, status, conclusion, wf], i) => ({ __typename: 'CheckRun', completedAt: conclusion ? iso(NOW - 300000) : ZERO, conclusion: conclusion ?? '',
      detailsUrl: `https://github.com/${REPO}/actions/runs/${900 + i}/job/${100 + i}`, name, startedAt: status === 'QUEUED' ? ZERO : iso(NOW - 600000), status, workflowName: wf ?? '' })),
    ...s.contexts.map(([context, state]) => ({ __typename: 'StatusContext', context, startedAt: iso(NOW - 500000), state, targetUrl: 'https://deploy.example/1' })),
  ],
  commits: [{ authoredDate: iso(NOW - 7200000), authors: [], committedDate: iso(NOW - 7200000), messageBody: '', messageHeadline: 'first', oid: `p${s.n}` },
    { authoredDate: iso(NOW - 3600000), authors: [], committedDate: iso(NOW - 3600000), messageBody: '', messageHeadline: 'head', oid: head(s) }],
  mergeCommit: s.merged ? { oid: `m${s.n}` } : null,
});

const FIXTURES = {
  draft: spec(1, { draft: true, mergeState: 'DRAFT' }),
  conflicting: spec(2, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }),
  green: spec(3, { checks: [['tests', 'COMPLETED', 'SUCCESS', 'ci'], ['lint', 'COMPLETED', 'SKIPPED', 'ci'], ['external', 'COMPLETED', 'NEUTRAL', null]] }),
  red: spec(4, { mergeState: 'UNSTABLE', checks: [['tests', 'COMPLETED', 'FAILURE', 'ci'], ['lint', 'COMPLETED', 'SUCCESS', 'ci']], contexts: [['deploy', 'ERROR']] }),
  pending: spec(5, { mergeState: 'BLOCKED', checks: [['tests', 'IN_PROGRESS', null, 'ci'], ['lint', 'QUEUED', null, 'ci']], contexts: [['deploy', 'PENDING']] }),
  approved: spec(6, { decision: 'APPROVED', reviews: [['alice', 'APPROVED', 'h6'], ['bob', 'APPROVED', 'old'], ['me', 'COMMENTED', 'h6']] }),
  'changes requested': spec(7, { decision: 'CHANGES_REQUESTED', mergeState: 'BLOCKED', reviews: [['alice', 'CHANGES_REQUESTED', 'h7']] }),
  merged: spec(8, { state: 'MERGED', merged: true, mergeable: 'UNKNOWN', mergeState: 'UNKNOWN' }),
};

// A fake gh for the batched queries: answers each `pr<n>` alias from `nodes`, counts its calls, and
// gives each query a rate-limit cost. `missing` PRs answer as GitHub does a number it has no PR for.
function fakeGh(nodes, { missing = [], fail = false } = {}) {
  const calls = [];
  const run = (args) => {
    const query = args[args.indexOf('-f') + 1].replace(/^query=/, '');
    const asked = [...query.matchAll(/pr(\d+): pullRequest\(number: (\d+)\)/g)].map((m) => Number(m[2]));
    calls.push({ args, asked, repo: /repository\(owner: "([^"]+)", name: "([^"]+)"\)/.exec(query)?.slice(1).join('/') });
    if (fail) return { status: 1, stdout: '', stderr: 'HTTP 502: Bad Gateway\n' };
    const repository = Object.fromEntries(asked.map((n) => [`pr${n}`, missing.includes(n) ? null : nodes[n] ?? gql(spec(n))]));
    const errors = asked.filter((n) => missing.includes(n)).map((n) => ({ type: 'NOT_FOUND', path: ['repository', `pr${n}`], message: `Could not resolve to a PullRequest with the number of ${n}.` }));
    return { status: errors.length ? 1 : 0, stdout: JSON.stringify({ data: { rateLimit: { cost: calls.length, remaining: 4000, resetAt: iso(NOW) }, repository }, ...(errors.length ? { errors } : {}) }), stderr: '' };
  };
  return { run, calls };
}

// ---- AC1: 60 open PRs in GraphQL queries of at most 50, each query's cost logged ---------------------
{
  const numbers = Array.from({ length: 60 }, (_, i) => 101 + i);
  const gh = fakeGh({});
  const r = B.readStatuses({ repo: REPO, numbers, run: gh.run });
  t('AC1 60 PRs are read in two queries', gh.calls.length, 2);
  t('AC1 of at most 50 PRs each, every PR asked once', gh.calls.map((c) => c.asked.length), [50, 10]);
  t('AC1 every PR asked for is one of the 60, none twice', [...new Set(gh.calls.flatMap((c) => c.asked))].length, 60);
  t('AC1 each query is one gh api graphql call naming the repo and asking its rate-limit cost',
    gh.calls.map((c) => [c.args[0], c.args[1], c.repo, /rateLimit \{ cost/.test(c.args[3])]), [['api', 'graphql', REPO, true], ['api', 'graphql', REPO, true]]);
  t('AC1 each query\'s cost is kept with the PRs it read', r.queries.map((q) => [q.prs.length, q.cost]), [[50, 1], [10, 2]]);
  t('AC1 and every PR has its view', Object.keys(r.views).length, 60);
  t('AC1 the supervisor\'s line says how many PRs, in how many queries, at what cost', B.tickLine(numbers, r), 'PR status: 60 of 60 open ticket PRs read in 2 queries (cost 1, 2)');
  t('a repeated or non-number PR is asked once, and not at all', (() => { const g = fakeGh({}); B.readStatuses({ repo: REPO, numbers: [5, 5, '5', 0, null, 'x'], run: g.run }); return g.calls.map((c) => c.asked); })(), [[5]]);
  t('no PRs, no query', (() => { const g = fakeGh({}); B.readStatuses({ repo: REPO, numbers: [], run: g.run }); return g.calls.length; })(), 0);
}

// ---- a PR the batched read cannot give whole is left to the pass's live read --------------------------
{
  const more = gql(spec(11));
  more.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
  const manyReviews = gql(spec(12, { reviews: [['alice', 'COMMENTED', 'h12']] }));
  manyReviews.reviews.totalCount = 101;
  const gh = fakeGh({ 11: more, 12: manyReviews }, { missing: [13] });
  const r = B.readStatuses({ repo: REPO, numbers: [10, 11, 12, 13], run: gh.run });
  t('a PR with more checks than one page, or more reviews, or one GitHub has not got, has no view', Object.keys(r.views), ['10']);
  t('the error GitHub gave for the missing PR is kept with the query, the rest of its answer still read', [r.queries[0].error, r.queries[0].cost],
    ['Could not resolve to a PullRequest with the number of 13.', 1]);
  t('the line says how many are left to the passes', B.tickLine([10, 11, 12, 13], r), 'PR status: 1 of 4 open ticket PRs read in 1 query (cost 1); 3 left to each pass\'s live read; GitHub said: Could not resolve to a PullRequest with the number of 13.');
  const failed = B.readStatuses({ repo: REPO, numbers: [10, 11], run: fakeGh({}, { fail: true }).run });
  t('a query GitHub did not answer gives no views, and says why', [Object.keys(failed.views), failed.queries], [[], [{ prs: [10, 11], cost: null, error: 'HTTP 502: Bad Gateway' }]]);
  let sent = 0;
  const hung = B.readStatuses({ repo: REPO, numbers: Array.from({ length: 60 }, (_, i) => 201 + i), run: () => (sent++, { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } }) });
  t('a query that timed out sends no more, and leaves every PR to the live read', [sent, Object.keys(hung.views).length, hung.queries.map((q) => [q.prs.length, q.error])],
    [1, 0, [[50, `no answer in ${B.QUERY_TIMEOUT_MS / 1000}s`]]]);
}

// ---- a PR whose lists run past one page has the rest read in the tick, so no pass reads it live --------
{
  const node = gql(spec(21, { reviews: [['zed', 'COMMENTED', 'h21']] }));
  const contexts = (nodes, pageInfo) => ({ nodes: [{ commit: { oid: 'h21', committedDate: iso(NOW), statusCheckRollup: { contexts: { pageInfo, nodes } } } }] });
  node.reviews = { ...node.reviews, totalCount: 3, pageInfo: { startCursor: 'R2' } };
  node.commits = contexts([{ __typename: 'StatusContext', context: 'one', state: 'SUCCESS' }], { hasNextPage: true, endCursor: 'C1' });
  const review = (id) => ({ id, author: { login: 'ann' }, state: 'COMMENTED', commit: { oid: 'h21' } });
  const pages = [
    { headRefOid: 'h21', reviews: { totalCount: 3, pageInfo: { startCursor: 'R1' }, nodes: [review('second')] }, commits: contexts([{ __typename: 'StatusContext', context: 'two', state: 'SUCCESS' }], { hasNextPage: false }) },
    { headRefOid: 'h21', reviews: { totalCount: 3, pageInfo: { startCursor: 'R0' }, nodes: [review('first')] } },
  ];
  const read = (answers) => {
    const asked = [];
    const r = B.readStatuses({ repo: REPO, numbers: [21, 22], run: (args) => {
      asked.push(args[3]);
      const at = asked.length - 1;
      return { status: 0, stdout: JSON.stringify({ data: { rateLimit: { cost: 1 }, repository: at === 0 ? { pr21: node, pr22: gql(spec(22)) } : { pr21: answers[at - 1] } } }) };
    } });
    return { r, asked };
  };
  const { r, asked } = read(pages);
  t('its reviews, oldest first, and its checks are whole', [r.views[21].reviews.map((x) => x.id), r.views[21].statusCheckRollup.map((c) => c.context)], [['first', 'second', 'R21-0'], ['one', 'two']]);
  t('each further query is for that PR, from the page before', [asked.length, /pr22/.test(asked[1]), /before: "R2"/.test(asked[1]), /after: "C1"/.test(asked[1]), /before: "R1"/.test(asked[2]), /contexts/.test(asked[2])], [3, false, true, true, true, false]);
  t('and is counted', r.queries.map((q) => q.prs), [[21, 22], [21], [21]]);
  t('a head that moved between pages, or a page not read, leaves the PR to a live read, the others kept',
    [Object.keys(read([{ ...pages[0], headRefOid: 'moved' }]).r.views), Object.keys(read([null]).r.views)], [['22'], ['22']]);
  // However many pages it has: a limit would leave the PR to a live read in every pass while it is open.
  const LONG = 31;
  const long = { ...gql(spec(21)), reviews: { totalCount: LONG, pageInfo: { startCursor: 'L0' }, nodes: [review('r0')] } };
  const longRead = (page) => {
    let n = 0;
    return [B.readStatuses({ repo: REPO, numbers: [21], run: () => {
      const pr21 = n === 0 ? long : page(n);
      n += 1;
      return { status: 0, stdout: JSON.stringify({ data: { rateLimit: { cost: 1 }, repository: { pr21 } } }) };
    } }).views[21]?.reviews.length ?? null, () => n];
  };
  const [whole, asks] = longRead((n) => ({ headRefOid: 'h21', reviews: { totalCount: LONG, pageInfo: { startCursor: `L${n}` }, nodes: [review(`r${n}`)] } }));
  t('DS-1915 AC1 a PR with 30 further pages is read whole in the tick', [whole, asks()], [LONG, LONG]);
  const [stalled, asked2] = longRead(() => ({ headRefOid: 'h21', reviews: { totalCount: LONG, pageInfo: { startCursor: 'L0' }, nodes: [] } }));
  t('and a page that adds nothing ends the read, leaving the PR to a live one', [stalled, asked2()], [null, 2]);
}

// ---- AC4: the batched read gives the same status, and the same pass decisions, as readPrStatus's read ----
{
  const at = new Date(NOW);
  const nodes = Object.fromEntries(Object.values(FIXTURES).map((s) => [s.n, gql(s)]));
  const r = B.readStatuses({ repo: REPO, numbers: Object.values(FIXTURES).map((s) => s.n), run: fakeGh(nodes).run });
  for (const [name, s] of Object.entries(FIXTURES)) {
    const live = statusOfView(ghView(s), s.n, { handle: 'me', now: at });
    const batched = statusOfView(r.views[s.n], s.n, { handle: 'me', now: at });
    t(`AC4 ${name}: every status field matches the live read's`, batched, live);
  }
  const live = Object.fromEntries(Object.values(FIXTURES).map((s) => [s.n, statusOfView(ghView(s), s.n, { handle: 'me', now: at })]));
  const batched = Object.fromEntries(Object.values(FIXTURES).map((s) => [s.n, statusOfView(r.views[s.n], s.n, { handle: 'me', now: at })]));
  t('AC4 the fixtures read as their kinds', Object.values(live).map((s) => [s.state, s.isDraft, s.mergeState, s.reviewDecision, s.approvals.join('|'), s.checks.map((c) => `${c.name}:${c.status}/${c.conclusion}`).join(' ')]), [
    ['OPEN', true, 'DRAFT', null, '', 'tests:completed/success'],
    ['OPEN', false, 'DIRTY', null, '', 'tests:completed/success'],
    ['OPEN', false, 'CLEAN', null, '', 'tests:completed/success lint:completed/skipped external:completed/neutral'],
    ['OPEN', false, 'UNSTABLE', null, '', 'deploy:completed/error tests:completed/failure lint:completed/success'],
    ['OPEN', false, 'BLOCKED', null, '', 'deploy:in_progress/null tests:in_progress/null lint:queued/null'],
    ['OPEN', false, 'CLEAN', 'APPROVED', 'alice', 'tests:completed/success'],
    ['OPEN', false, 'BLOCKED', 'CHANGES_REQUESTED', '', 'tests:completed/success'],
    ['MERGED', false, 'UNKNOWN', null, '', 'tests:completed/success'],
  ]);
  // The pass's decision over every fixture's done ticket, fed each read in turn.
  const decide = (reads) => {
    const tickets = Object.fromEntries(Object.values(FIXTURES).map((s) => [`K-${s.n}`, { key: `K-${s.n}`, state: 'done', branch: `fix/K-${s.n}`, result: { pr: s.n } }]));
    const steps = decidePrStatus({ tickets, dry: false, passAt: iso(NOW), logins: 'me', repo: REPO });
    const acts = [];
    for (let x = steps.next(); !x.done; x = steps.next(x.value.type === 'read-pr' ? reads[x.value.pr] : x.value.type === 'merged' ? `merged_at=${x.value.at}` : x.value.type === 'set' ? true : undefined)) acts.push(x.value);
    const l = acts.at(-1);
    return { acts: acts.map((a) => (a.type === 'lists' ? { ...a, drafts: a.drafts.map((d) => d.t.key), undrafted: a.undrafted.map((d) => d.t.key), reopens: a.reopens.map((d) => d.t.key) } : a)), lists: l };
  };
  const a = decide(live), b = decide(batched);
  t('AC4 the pass decides the same from the batched read: every action, in order', b.acts, a.acts);
  t('AC4 and those decisions are the fixtures\' own: a draft, six ready, a merge recorded',
    [a.lists.drafts.map((d) => d.t.key), a.lists.undrafted.length, a.acts.filter((x) => x.type === 'merged').map((x) => x.key), a.lists.prStates[8]], [['K-1'], 6, ['K-8'], 'MERGED']);
  // A PR an App opened: gh names its author app/<slug>, so the batched read must too, or the pass reads
  // the PR as opened by another account than the live read does.
  const bot = spec(9, { app: 'desk-bot' });
  const botView = B.readStatuses({ repo: REPO, numbers: [9], run: fakeGh({ 9: gql(bot) }).run }).views[9];
  t('AC4 a PR an App opened: its author reads as gh prints it', [botView.author.login, statusOfView(botView, 9, { now: at })], ['app/desk-bot', statusOfView(ghView(bot), 9, { now: at })]);
}

// ---- The body and conversation comments the undraft step reads of a draft come in the batch ----
{
  const node = { ...gql(FIXTURES.draft), body: 'the body', createdAt: iso(NOW - 86400000),
    comments: { totalCount: 1, nodes: [{ id: 'IC_1', author: { login: 'alice' }, authorAssociation: 'MEMBER', body: 'a comment', createdAt: iso(NOW - 60000), url: 'https://x/1' }] } };
  const v = B.viewOf(node);
  t('DS-1658 the view holds the body, createdAt and comments as gh pr view --json prints the fields desk reads', [v.body, v.createdAt, v.comments],
    ['the body', iso(NOW - 86400000), [{ id: 'IC_1', author: { login: 'alice' }, authorAssociation: 'MEMBER', body: 'a comment', createdAt: iso(NOW - 60000), url: 'https://x/1' }]]);
  t('DS-1658 a PR with more comments than one page has no view, so it is read live', B.viewOf({ ...node, comments: { ...node.comments, totalCount: 101 } }), null);
  t('DS-1658 a node from a query without them (an older tick file) holds none of them', ['body', 'createdAt', 'comments'].filter((f) => f in B.viewOf(gql(FIXTURES.draft))), []);
  const q = fakeGh({});
  B.readStatuses({ repo: REPO, numbers: [1], run: q.run });
  t('DS-1658 the batched query asks for them', [/body author \{ __typename/, /updatedAt createdAt/, /comments\(last: 100\) \{ totalCount/].map((re) => re.test(q.calls[0].args[3])), [true, true, true]);
}

// ---- the tick file: written by the supervisor, read by each pass in that tick ------------------------
{
  const file = join(T, 'repo-state', B.TICK_FILE);
  mkdirSync(join(T, 'repo-state'), { recursive: true });
  const view = B.viewOf(gql(FIXTURES.green));
  t('DS-1668 a review keeps its author association, as gh pr view gives it', B.viewOf(gql({ ...FIXTURES.green, reviews: [['rev', 'COMMENTED', 'h1']] })).reviews[0].authorAssociation, 'OWNER');
  B.writeTick(file, { repo: REPO, at: iso(Date.now()), prs: { 3: view }, queries: [{ prs: [3], cost: 1 }] });
  t('AC2 a pass reads the tick\'s PRs from its file', [...B.readTick(file, REPO).keys()], [3]);
  t('AC2 as the view the batched read made', B.readTick(file, REPO).get(3), view);
  t('the repo is matched without regard to case', B.readTick(file, 'ACME/Widgets').size, 1);
  t('a file for another repo is not read', B.readTick(file, 'acme/other').size, 0);
  t('no file named (a pass the supervisor did not start) reads nothing', [B.readTick(undefined, REPO).size, B.readTick(join(T, 'none.json'), REPO).size], [0, 0]);
  B.writeTick(file, { repo: REPO, at: iso(Date.now() - 31 * 60 * 1000), prs: { 3: view } });
  t('an earlier tick\'s file, over 30 minutes old, is not read', B.readTick(file, REPO).size, 0);
  writeFileSync(file, '{ not json');
  t('an unreadable file reads nothing', B.readTick(file, REPO).size, 0);
}

// ---- which PRs the tick reads: each ticket's own PR not already known merged or closed ----------------
{
  const queues = [
    { tickets: { A: { key: 'A', state: 'done', result: { pr: 5 } }, B: { key: 'B', state: 'done', result: { pr: 6 }, pr_status: { pr: 6, state: 'MERGED' } },
      C: { key: 'C', state: 'running' }, D: { key: 'D', state: 'parked', draft_pr: 9 } } },
    { tickets: { E: { key: 'E', state: 'done', result: { pr: 7 }, pr_status: { pr: 4, state: 'CLOSED' } }, F: { key: 'F', state: 'done', result: { pr: 5 } },
      G: { key: 'G', state: 'done', result: { pr: 8 }, pr_status: { pr: 8, state: 'CLOSED' } } } },
    null,
  ];
  t('AC2 every batch\'s ticket PRs, once each, but those known merged or closed', openTicketPrs(queues), [5, 7, 9]);
}

// ---- AC5: with mirror reads on, a mirror copy over 90 seconds old gives way to the batched read ----------
{
  const root = join(T, 'mirror');
  const slug = 'acme__widgets';
  mkdirSync(join(root, slug), { recursive: true });
  const now = Date.now();
  S.writeMirror({ pid: process.pid, started_at: iso(now - 3600000), cycle_at: iso(now - 5000), on: true, commit: 'x' }, root);
  S.writeRepo(slug, { repo: REPO, snapshot_at: iso(now - 10000) }, root);
  const copy = (ago) => ({ value: { number: 1 }, fetched_at: iso(now - ago), source: 'snapshot', fingerprint: 'f' });
  S.writePrs(slug, { at: iso(now), prs: { 1: copy(30000), 2: copy(89000), 3: copy(91000), 4: copy(600000) } }, root);
  const read = (n) => S.readPr(slug, n, { root, now });
  t('AC5 a copy 30s and 89s old is read from the mirror', [B.statusSource(read(1), now), B.statusSource(read(2), now)], ['mirror', 'mirror']);
  t('AC5 one 91s or ten minutes old uses the batched read', [B.statusSource(read(3), now), B.statusSource(read(4), now)], ['batch', 'batch']);
  t('AC5 no copy at all uses the batched read', B.statusSource(read(5), now), 'batch');
  t('AC5 a fresh copy the mirror marks stale uses the batched read', B.statusSource({ ...read(1), stale: true }, now), 'batch');
  t('the tick\'s line counts the PRs the mirror would serve', B.mirrorServes([1, 2, 3, 4, 5], read, now), 2);
  t('and says so', B.tickLine([1, 2, 3, 4, 5], { views: { 1: {}, 2: {}, 3: {}, 4: {}, 5: {} }, queries: [{ prs: [1, 2, 3, 4, 5], cost: 1 }] }, 2),
    'PR status: 5 of 5 open ticket PRs read in 1 query (cost 1); the mirror held 2 under 90s old');
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
