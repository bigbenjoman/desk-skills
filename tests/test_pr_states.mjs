// suite: pr-states (the merge driver's checks read for only the author's open PRs)
// layer: L2
// pr-states.mjs reads PR_STATE_FIELDS for a list of PRs a page of numbers at a time, shaped as
// `gh pr list --json` gives them; a page that times out is split in two and asked once more; a PR whose
// page still fails keeps its listed fields and none of these, and the read says gh's error.
import { spawnSync } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

const P = await import('../desk/bin/pr-states.mjs');
const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'desk', 'bin', 'pr-states.mjs');
let fails = 0;
const t = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fails += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} (want ${JSON.stringify(want)})`}`);
};

const node = (n) => ({ number: n, headRefOid: `sha${n}`, mergeStateStatus: 'CLEAN', reviewDecision: null, autoMergeRequest: null, updatedAt: `2026-12-0${(n % 9) + 1}T00:00:00Z`,
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [
    { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: 's', completedAt: 'c', detailsUrl: 'u', checkSuite: { workflowRun: { workflow: { name: 'ci' } } } },
    { __typename: 'StatusContext', context: 'vercel', state: 'SUCCESS', targetUrl: 'v', createdAt: 'a' },
  ] } } } }] } });
const numsOf = (args) => [...args.find((a) => a.startsWith('query=')).matchAll(/p(\d+):pullRequest/g)].map((m) => Number(m[1]));
// fake(fail): gh answering each page, or failing one fail(nums) names with its stderr.
const fake = (fail = () => null, calls = []) => (args) => {
  const nums = numsOf(args);
  calls.push(nums);
  const err = fail(nums);
  if (err) return { status: 1, stdout: '', stderr: err };
  return { status: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(nums.map((n) => [`p${n}`, node(n)])) } }), stderr: '' };
};

// ---- pages and shape -------------------------------------------------------------------------------
const list = Array.from({ length: 45 }, (_, i) => ({ number: i + 1, title: 't', author: { login: 'me' } }));
let calls = [];
let r = P.withStates(list, 'acme/widgets', { run: fake(() => null, calls) });
t('45 PRs are read 20 to a query, in three queries', calls.map((c) => c.length), [20, 20, 5]);
t('every PR keeps its listed fields and gains its state', [r.err, r.list.length, r.list.every((p) => p.title === 't' && p.headRefOid === `sha${p.number}`)], [null, 45, true]);
t('statusCheckRollup is shaped as gh --json gives it', r.list[0].statusCheckRollup, [
  { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', startedAt: 's', completedAt: 'c', detailsUrl: 'u', workflowName: 'ci' },
  { __typename: 'StatusContext', context: 'vercel', state: 'SUCCESS', targetUrl: 'v', startedAt: 'a' },
]);
t('a null review decision reads as gh gives it, empty', [r.list[0].reviewDecision, r.list[0].mergeStateStatus, r.list[0].autoMergeRequest], ['', 'CLEAN', null]);
// updatedAt keys a PR's kept review threads with its head (merge-driver.sh pr_fingerprint).
t('each PR gains its updatedAt, which the query asks for', [r.list[0].updatedAt, P.statesQuery([1]).includes(' updatedAt ')], ['2026-12-02T00:00:00Z', true]);
t('an empty list asks nothing', (() => { const c = []; P.withStates([], 'a/b', { run: fake(() => null, c) }); return c.length; })(), 0);

// ---- a page that times out is split in two -------------------------------------------------------
calls = [];
r = P.withStates(list.slice(0, 20), 'acme/widgets', { run: fake((nums) => (nums.length > 10 ? 'HTTP 504: We couldn\'t respond to your request in time.' : null), calls) });
t('a page that times out is split in two and each half answers', [calls.map((c) => c.length), r.err, r.list.filter((p) => p.statusCheckRollup).length], [[20, 10, 10], null, 20]);
calls = [];
r = P.withStates(list.slice(0, 20), 'acme/widgets', { run: fake((nums) => (nums.includes(3) ? 'HTTP 502: Bad Gateway' : null), calls) });
t('a half that still fails keeps its PRs without state, and says gh\'s error', [calls.map((c) => c.length), r.err, r.list.filter((p) => p.statusCheckRollup).length, r.list.find((p) => p.number === 3).headRefOid],
  [[20, 10, 10], 'HTTP 502: Bad Gateway', 10, undefined]);
calls = [];
r = P.withStates(list.slice(0, 20), 'acme/widgets', { run: (args) => { const nums = numsOf(args); if (nums.length > 10) { calls.push(nums); return { status: null, stdout: '', stderr: '', error: { code: 'ETIMEDOUT' } }; } return fake(() => null, calls)(args); } });
t('a page gh is ended on at its own timeout, saying nothing, is split in two as a timeout', [calls.map((c) => c.length), r.err, r.list.filter((p) => p.statusCheckRollup).length], [[20, 10, 10], null, 20]);
let sent = [];
P.withStates(list.slice(0, 1), 'acme/123', { run: (args) => { sent = args; return fake()(args); } });
t('the repo owner and name go as strings (-f), so a name like 123 is not sent as a number', sent.slice(4), ['-f', 'owner=acme', '-f', 'name=123']);
calls = [];
r = P.withStates(list.slice(0, 20), 'acme/widgets', { run: fake(() => 'GraphQL: API rate limit already exceeded for user ID 1.', calls) });
t('a refusal for the rate limit is not split', [calls.length, r.err], [1, 'GraphQL: API rate limit already exceeded for user ID 1.']);
// gh exits 1 when GitHub's reply carries errors beside its data (an alias it could not resolve).
const partial = (args) => {
  const nums = numsOf(args);
  return { status: 1, stderr: 'gh: Could not resolve to a PullRequest with the number of 2.',
    stdout: JSON.stringify({ data: { repository: Object.fromEntries(nums.map((n) => [`p${n}`, n === 2 ? null : node(n)])) }, errors: [{ type: 'NOT_FOUND', path: ['repository', 'p2'] }] }) };
};
r = P.withStates(list.slice(0, 3), 'acme/widgets', { run: partial });
t('a partial answer keeps every PR it gives, and says gh\'s error', [r.list.map((p) => Boolean(p.statusCheckRollup)), r.err], [[true, false, true], 'gh: Could not resolve to a PullRequest with the number of 2.']);

// ---- the CLI -----------------------------------------------------------------------------------
const T = scratch('pr-states-');
writeFileSync(join(T, 'gh'), `#!/bin/sh\necho 'HTTP 504: timed out' >&2\nexit 1\n`);
chmodSync(join(T, 'gh'), 0o755);
const env = { ...process.env, PATH: `${T}:${process.env.PATH}` };
let c = spawnSync(process.execPath, [BIN, '--repo', 'acme/widgets'], { input: JSON.stringify([{ number: 7, title: 'x' }]), encoding: 'utf8', env });
t('the CLI prints the list unread, says gh\'s error and exits 1 when no page answers', [c.status, JSON.parse(c.stdout), c.stderr.trim()], [1, [{ number: 7, title: 'x' }], 'HTTP 504: timed out']);
c = spawnSync(process.execPath, [BIN, '--repo', 'acme/widgets'], { input: '{}', encoding: 'utf8', env });
t('the CLI refuses input that is not a list, printing nothing', [c.status, c.stdout], [2, '']);

console.log(`pr-states: ${fails ? `${fails} failed` : 'all passed'}`);
process.exit(fails ? 1 : 0);
