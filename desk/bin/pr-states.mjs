#!/usr/bin/env node
// pr-states.mjs --repo <owner/name> [--page <n>] < PR list JSON -> the same list on stdout, each PR with
// the state fields a merge driver reuses a verdict on (merge-driver-lib.sh PR_STATE_FIELDS): headRefOid,
// mergeStateStatus, reviewDecision, autoMergeRequest and statusCheckRollup, shaped as
// `gh pr list --json` gives them.
//
// Why: `gh pr list --json ...,statusCheckRollup` reads every listed PR's checks in pages of 100, which
// GitHub's GraphQL times out (HTTP 502/504 after about 11 seconds) on a repo with many open PRs, old
// ones with long check histories above all: sophos-education/studia-web's 118 stopped every merge for
// two days. A driver now lists every author's open PRs without their checks, which is cheap, keeps the
// author's, and reads the checks of only those here, PAGE (default 20) PRs to a query by number.
//
// A page GitHub answers with a server error or a timeout is split in two and each half asked once more.
// A PR whose page still fails keeps the fields it was listed with and none of these: the driver's gate
// then reads it afresh (merge-driver.sh pr_state reuses no verdict without a statusCheckRollup list).
// Exit 0 when every page answered; otherwise the list is still printed, gh's last error line goes to
// stderr, and the exit is 4 where gh was signed out (merge-driver-lib.sh signed_out), else 1. Input
// that is not a JSON list is exit 2 with nothing printed.
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const PAGE = 20;
// A CheckRun or StatusContext node as gh's --json statusCheckRollup gives it.
const CONTEXTS = 'contexts(last:100){nodes{__typename ... on CheckRun{name status conclusion startedAt completedAt detailsUrl checkSuite{workflowRun{workflow{name}}}} ... on StatusContext{context state targetUrl createdAt}}}';
const FIELDS = `number headRefOid mergeStateStatus reviewDecision autoMergeRequest{enabledAt} commits(last:1){nodes{commit{statusCheckRollup{${CONTEXTS}}}}}`;

// The query for one page of PR numbers, each aliased p<n>.
export const statesQuery = (numbers) =>
  `query PrStates($owner:String!,$name:String!){repository(owner:$owner,name:$name){${numbers.map((n) => `p${Number(n)}:pullRequest(number:${Number(n)}){${FIELDS}}`).join(' ')}}}`;

// A GraphQL context node -> gh's statusCheckRollup entry.
export function rollupEntry(c) {
  if (c?.__typename === 'StatusContext') return { __typename: 'StatusContext', context: c.context, state: c.state, targetUrl: c.targetUrl, startedAt: c.createdAt };
  return { __typename: c?.__typename ?? 'CheckRun', name: c?.name, status: c?.status, conclusion: c?.conclusion, startedAt: c?.startedAt, completedAt: c?.completedAt,
    detailsUrl: c?.detailsUrl, workflowName: c?.checkSuite?.workflowRun?.workflow?.name ?? '' };
}
// A pullRequest node -> the state fields, as gh pr list --json names them.
export function stateOf(p) {
  const ctx = p?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes;
  return { headRefOid: p.headRefOid, mergeStateStatus: p.mergeStateStatus, reviewDecision: p.reviewDecision ?? '', autoMergeRequest: p.autoMergeRequest ?? null,
    statusCheckRollup: (ctx ?? []).map(rollupEntry) };
}

// A failure worth a smaller page: a server error, a timeout or a dropped connection, never a refusal.
const SPLITS = /HTTP 50[0-9]|timed? ?out|timeout|EOF|connection reset|stream error/i;

// readStates(repo, numbers, { run, page }) -> { states: Map<n, state>, err: null | { line, rc } }.
// run(args) -> { status, stdout, stderr }, gh's.
export function readStates(repo, numbers, { run = ghRun, page = PAGE } = {}) {
  const [owner, name] = String(repo).split('/');
  const states = new Map();
  let err = null;
  const ask = (nums, split) => {
    const r = run(['api', 'graphql', '-f', `query=${statesQuery(nums)}`, '-F', `owner=${owner}`, '-F', `name=${name}`]);
    let data = null;
    if (r.status === 0) { try { data = JSON.parse(r.stdout)?.data?.repository ?? null; } catch { data = null; } }
    if (!data) {
      const line = String(r.stderr || r.stdout || '').trim().split('\n').filter(Boolean).pop() || `gh exited ${r.status}`;
      if (split && nums.length > 1 && SPLITS.test(line)) {
        const h = Math.ceil(nums.length / 2);
        ask(nums.slice(0, h), false); ask(nums.slice(h), false);
        return;
      }
      err = { line, rc: r.status === 4 || /gh auth login|not logged in|HTTP 401|bad credentials/i.test(line) ? 4 : 1 };
      return;
    }
    // A PR GitHub gave no node for (null: gone, or a partial answer) keeps its listed fields.
    for (const n of nums) { const p = data[`p${Number(n)}`]; if (p) states.set(Number(n), stateOf(p)); }
  };
  for (let i = 0; i < numbers.length; i += page) ask(numbers.slice(i, i + page), true);
  return { states, err };
}

const ghRun = (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60000 });

// withStates(list, repo, opts) -> { list, err }: the list, each PR read merged in.
export function withStates(list, repo, opts = {}) {
  const nums = [...new Set(list.map((p) => Number(p?.number)).filter((n) => Number.isInteger(n) && n > 0))];
  const { states, err } = nums.length ? readStates(repo, nums, opts) : { states: new Map(), err: null };
  return { list: list.map((p) => (states.has(Number(p?.number)) ? { ...p, ...states.get(Number(p.number)) } : p)), err };
}

function main(argv) {
  const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
  const repo = at('--repo');
  const page = Number(at('--page') ?? process.env.MERGE_DRIVER_STATE_PAGE ?? PAGE);
  if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo) || !Number.isInteger(page) || page < 1) {
    process.stderr.write('usage: pr-states.mjs --repo <owner/name> [--page <n>] < PR list JSON\n'); return 2;
  }
  let list;
  try { list = JSON.parse(readFileSync(0, 'utf8')); } catch { list = null; }
  if (!Array.isArray(list)) { process.stderr.write('pr-states: input is not a PR list\n'); return 2; }
  const { list: out, err } = withStates(list, repo, { page });
  process.stdout.write(JSON.stringify(out));
  if (err) { process.stderr.write(`${err.line}\n`); return err.rc; }
  return 0;
}

const self = (() => { try { return realpathSync(fileURLToPath(import.meta.url)); } catch { return null; } })();
const invoked = (() => { try { return realpathSync(process.argv[1]); } catch { return null; } })();
if (self && self === invoked) process.exitCode = main(process.argv.slice(2));
