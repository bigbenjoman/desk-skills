# shellcheck shell=bash
# Sourced by every tests/test_merge_driver_*.sh suite: the setup they share. Each suite runs the real
# merge-driver.sh and gate.mjs with MERGE_DRIVER_ONE_LOOP=1 against a fake gh that keeps its PRs in a
# JSON file: `pr merge` flips one to merged, so the next loop and release_chain see it. The fake sleep
# records the call and stops the driver, so a loop that sleeps cannot hang a suite. A suite needs
# nothing but this: a throwaway HOME, repo, queue and state of its own.
# shellcheck disable=SC2034  # the variables and helpers here are read by the suite that sources this
set -u
S="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; SRC="$(cd "$S/.." && pwd)"; B="$SRC/desk/bin"
NODE="$(node -p process.execPath)"
T="$(mktemp -d "${TMPDIR:-/tmp}/merge-driver.XXXXXX")"; T="$(cd "$T" && pwd -P)"
mkdir -p "$T/home" "$T/state" "$T/stub"
export HOME="$T/home" GIT_CONFIG_GLOBAL="$T/gitconfig" GIT_CONFIG_NOSYSTEM=1; : > "$GIT_CONFIG_GLOBAL"
git config --global user.email t@example.com; git config --global user.name t
unset DESK_REPO_OVERRIDE DESK_SLUG DESK_STATE DESK_REPO_DIR DESK_REPO_ROOT DESK_WORKTREES_DIR DESK_DEFAULT_BRANCH \
  DESK_BIN DESK_QUEUE DESK_SKILLS_DIR DESK_MEMORY_DIR DESK_GH_REPO DESK_CONFIG_ROOT DESK_ENV_MJS DESK_ENV_DIR \
  DESK_GITHUB_HANDLE DESK_JIRA_NAME MERGE_DRIVER_RELEASE_ONLY MERGE_DRIVER_ONE_LOOP MERGE_DRIVER_GREEN_SECS GH_TOKEN GITHUB_TOKEN
PASS=0; FAIL=0
check(){ if eval "$2"; then PASS=$((PASS+1)); echo "ok   $1"; else FAIL=$((FAIL+1)); echo "FAIL $1"; echo "     out: ${out:-}"; fi; }
# finish <name>: the suite's last line, and its exit status.
finish(){ echo "merge driver $1: $PASS passed, $FAIL failed"; [ "$FAIL" -eq 0 ]; }
# shellcheck source=lib/stray_drivers.sh
. "$S/lib/stray_drivers.sh"
# A driver a suite started in the background (TERM's check, the lease wait) is stopped with the suite.
trap 'stop_drivers "$T"; rm -rf "$T"' EXIT

git init -q -b main "$T/repo"; git -C "$T/repo" commit -q --allow-empty -m init
cat > "$T/config.md" <<EOF
## 0. Repo
| Field | Value |
|---|---|
| GitHub repo | \`acme/widgets\` |
| Default branch | \`main\` |

## 1. Who you are
| Field | Value |
|---|---|
| GitHub handle | \`tester\` |
| Name | \`Tester\` |

## 2. Paths
| Field | Value |
|---|---|
| Primary repo root | \`$T/repo\` |

## 3. Permissions
| Key | Capability | Recommended | Your setting |
|---|---|---|---|
| \`autopilot-merge\` | Merge batch PRs | \`no\` | \`yes\` |
| \`pr-merge-green\` | Merge on green | \`no\` | \`yes\` |
| \`ci-rerun\` | Rerun CI | \`yes\` | \`no\` |
| \`pr-ready\` | Undraft | \`yes\` | \`yes\` |

## 4. Tracker, tools and team
| Field | Value |
|---|---|
| Tracker | \`none\` |
| Ticket key pattern | \`T-[0-9]+\` |
| Merge method | \`squash\` |
| Required checks | \`test\` |
| Merge holds | \`none\` |
| Re-check on a newer base | \`none\` |
EOF
# The re-check is off here: a suite's PR heads are not commits its repo has, so the re-check could never
# read them. test_merge_driver_stale.sh turns it on against a real scratch origin.

# The fake gh. PRs live in prs.json: { "<n>": { head, base, sha, state, draft, checks: [[name, conclusion]] } }.
cat > "$T/stub/gh" <<EOF
#!$NODE
const fs = require('fs');
const F = '$T/prs.json';
const a = process.argv.slice(2);
const at = (flag) => a[a.indexOf(flag) + 1];
// An api call's endpoint: its first argument, or the one after -X's method where flags come first
// (desk-ci.mjs ghCall: api -H <accept> -X <method> <path>).
const apiPath = a[0] === 'api' && String(a[1]).startsWith('-') && a.includes('-X') ? a[a.indexOf('-X') + 2] : a[1];
fs.appendFileSync('$T/gh.log', a.join(' ') + '\n');
// gh.signedout: what gh says, and its exit code, signed out; gh.broken: any other failure.
if (fs.existsSync('$T/gh.signedout')) { console.error('To get started with GitHub CLI, please run:  gh auth login'); process.exit(4); }
if (fs.existsSync('$T/gh.broken')) { console.error('error connecting to api.github.com'); process.exit(1); }
// gh.held: the desk gh wrapper holding a read for the GitHub budget, with its exit code (gh-budget.mjs BUDGET_EXIT).
if (fs.existsSync('$T/gh.held')) { console.error('desk gh wrapper: this background read was not sent'); process.exit(75); }
// gh.refuse-from <n>: a pass's PR status read (pr view … --json state,url,…) is refused from the nth on, as
// GitHub refuses once a counter is spent.
if (a[0] === 'pr' && a[1] === 'view' && String(at('--json')).startsWith('state,url,') && fs.existsSync('$T/gh.refuse-from')) {
  const n = fs.readFileSync('$T/gh.log', 'utf8').split('\n').filter((l) => l.startsWith('pr view ') && l.includes('--json state,url,')).length;
  if (n >= Number(fs.readFileSync('$T/gh.refuse-from', 'utf8'))) { console.error('GraphQL: API rate limit already exceeded for user ID 1.'); process.exit(1); }
}
// A shell command run once, so the queue changes mid-loop: gh.midloop at the review read, between a PR's
// gate and its merge; gh.atlist at the PR list, once the queue's tickets are read and before any gate;
// gh.aftermerge at an epic or promotion PR's merged read, after its merge and before it is recorded.
const states = a[0] === 'api' && a.includes('graphql') && a.some((x) => x.includes('query PrStates'));
const hook = a[0] === 'api' && a.includes('graphql') && !states ? '$T/gh.midloop' : a[1] === 'list' ? '$T/gh.atlist'
  : a[0] === 'pr' && a[1] === 'view' && at('--json') === 'mergedAt,mergeCommit' ? '$T/gh.aftermerge' : null;
if (hook && fs.existsSync(hook)) {
  const c = fs.readFileSync(hook, 'utf8');
  fs.rmSync(hook);
  require('child_process').execSync(c, { stdio: 'ignore' });
}
const prs = JSON.parse(fs.readFileSync(F, 'utf8'));
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x));
// A PR's checks as GitHub's statusCheckRollup gives them. A conclusion of QUEUED is a check run not yet
// started: status QUEUED, no conclusion.
const rollup = (p) => (p.checks ?? []).map(([name, conclusion, run, job, startedAt]) => ({ __typename: 'CheckRun', name, status: conclusion === 'QUEUED' ? 'QUEUED' : 'COMPLETED', conclusion: conclusion === 'QUEUED' ? null : conclusion, workflowName: 'ci', startedAt,
  detailsUrl: run ? 'https://github.com/acme/widgets/actions/runs/' + run + '/job/' + (job ?? run) : undefined }));
if (a[0] === 'pr' && a[1] === 'list') {
  // DS-1332, DS-1334: an --author or --search list is refused, as GitHub refused searches for 40 minutes
  // while ordinary reads worked: the driver lists by base and state and filters locally.
  if (a.includes('--author') || a.includes('--search')) {
    console.error('GraphQL: API rate limit exceeded for search'); process.exit(1);
  }
  const listed = Object.entries(prs).filter(([, p]) => p.state === at('--state') && (!a.includes('--base') || p.base === at('--base'))
      && (!a.includes('--head') || p.head === at('--head')) && (!a.includes('--author') || (p.author ?? 'tester') === at('--author')))
    .map(([n, p]) => ({ number: Number(n), title: p.title ?? 't', headRefName: p.head, baseRefName: p.base, isDraft: p.draft, headRefOid: p.sha, mergeStateStatus: p.mergeState ?? 'CLEAN',
      reviewDecision: (p.feedback ?? '').split(' ')[0], autoMergeRequest: p.autoMerge ? { enabledAt: '2026-01-01T00:00:00Z' } : null, statusCheckRollup: rollup(p),
      body: p.body ?? '', createdAt: p.createdAt ?? '2026-11-29T10:00:00Z', author: { login: p.author ?? 'tester' } }))
    // Only the fields --json names, as gh returns them, so a read of a field never asked for shows.
    .map((o) => (at('--json') ? Object.fromEntries(at('--json').split(',').map((k) => [k, o[k]])) : o));
  // GitHub's GraphQL times out a list asking every PR's checks once it is long (HTTP 504 after about 11s on
  // 118 open PRs): here, past 30 PRs. gh.listbroken: the list of every base (no --base) fails with what it holds.
  if (String(at('--json') ?? '').includes('statusCheckRollup') && listed.length > 30) { console.error('HTTP 504: We couldn\'t respond to your request in time. (https://api.github.com/graphql)'); process.exit(1); }
  if (!a.includes('--base') && fs.existsSync('$T/gh.listbroken')) { console.error(fs.readFileSync('$T/gh.listbroken', 'utf8').trim()); process.exit(1); }
  // -q '.[0].number': the first PR's number, or nothing, as gh prints it.
  if (at('-q') === '.[0].number') console.log(listed[0]?.number ?? ''); else out(listed);
  // gh.afterdependabot: a shell command run once, after the Dependabot list has answered and before any gate.
  // Only the Dependabot list's fields start number,title,isDraft, whatever state fields follow them.
  const after = '$T/gh.afterdependabot';
  if (String(at('--json') ?? '').startsWith('number,title,isDraft,') && fs.existsSync(after)) {
    const c = fs.readFileSync(after, 'utf8');
    fs.rmSync(after);
    require('child_process').execSync(c, { stdio: 'ignore' });
  }
} else if (a[0] === 'pr' && a[1] === 'view' && at('--json') === 'state') {
  out(String(prs[a[2]]?.state ?? '').toUpperCase());
} else if (a[0] === 'pr' && a[1] === 'view' && at('--json') === 'mergedAt,headRefName,baseRefName') {
  // GitHub's merge time, a PR's "mergedAt" or gh's unset time, its branch and its base, tab-separated.
  out((prs[a[2]]?.mergedAt ?? '0001-01-01T00:00:00Z') + '\t' + (prs[a[2]]?.head ?? '') + '\t' + (prs[a[2]]?.base ?? ''));
} else if (a[0] === 'pr' && a[1] === 'view' && at('--json') === 'mergedAt,mergeCommit') {
  // The epic PR's merge time and commit: a PR's "mergedAt" and "mergeCommit", null where unset.
  out({ mergedAt: prs[a[2]]?.mergedAt ?? null, mergeCommit: prs[a[2]]?.mergeCommit ? { oid: prs[a[2]].mergeCommit } : null });
} else if (a[0] === 'pr' && a[1] === 'view' && String(at('--json') ?? '').startsWith('state,headRefOid,mergedBy')) {
  // merge-log.mjs's read (ghMerged): a PR's "premergedBy" (someone merged it since the gate, "" naming
  // nobody) reads MERGED at its "premergedHead" (else its sha); otherwise its own state. The merger is
  // "premergedBy" or "mergedBy", null (or "") for none, tester where unset. The merge's confirming read
  // (gh-confirm.mjs) asks for its draft state, review decision, checks and base too; gh.confirmfail fails it.
  if (at('--json') !== 'state,headRefOid,mergedBy' && fs.existsSync('$T/gh.confirmfail')) { console.error('HTTP 502: Bad Gateway'); process.exit(1); }
  const p = prs[a[2]] ?? {};
  const m = p.premergedBy ?? p.mergedBy;
  const o = { state: 'premergedBy' in p ? 'MERGED' : String(p.state ?? '').toUpperCase(), headRefOid: p.premergedHead ?? p.sha ?? null,
    mergedBy: m === null ? null : { login: m ?? 'tester' }, isDraft: !!p.draft, reviewDecision: (p.feedback ?? '').split(' ')[0], statusCheckRollup: rollup(p), baseRefName: p.base,
    autoMergeRequest: p.autoMerge ? { enabledAt: '2026-01-01T00:00:00Z' } : null };
  out(Object.fromEntries(at('--json').split(',').map((k) => [k, o[k]])));
} else if (a[0] === 'pr' && a[1] === 'view' && at('--json') === 'state,closingIssuesReferences') {
  // issue-close.mjs's read: a PR's state, and the issues its "closes" names (its body's closing keywords).
  out({ state: String(prs[a[2]]?.state ?? '').toUpperCase(), closingIssuesReferences: (prs[a[2]]?.closes ?? []).map((number) => ({ number })) });
} else if (a[0] === 'pr' && a[1] === 'view') {
  const p = prs[a[2]];
  out({ number: Number(a[2]), title: p.title ?? 't', headRefOid: p.sha, headRefName: p.head, baseRefName: p.base, isDraft: p.draft, author: { login: p.author ?? 'tester' },
    state: p.state.toUpperCase(), mergeable: p.mergeState === 'DIRTY' ? 'CONFLICTING' : 'MERGEABLE', mergeStateStatus: p.mergeState ?? 'CLEAN', reviewDecision: (p.feedback ?? '').split(' ')[0], autoMergeRequest: p.autoMerge ? { enabledAt: '2026-01-01T00:00:00Z' } : null,
    statusCheckRollup: rollup(p) });
} else if (states) {
  // pr-states.mjs's page: each PR p<n> by number, as GitHub answers it; gh.statesbroken fails every page.
  if (fs.existsSync('$T/gh.statesbroken')) { console.error('HTTP 502: Bad Gateway (https://api.github.com/graphql)'); process.exit(1); }
  const q = a.find((x) => x.includes('query PrStates'));
  const repo = {};
  for (const [, n] of q.matchAll(/p(\d+):pullRequest/g)) {
    const p = prs[n];
    repo['p' + n] = p ? { number: Number(n), headRefOid: p.sha, mergeStateStatus: p.mergeState ?? 'CLEAN', reviewDecision: (p.feedback ?? '').split(' ')[0] || null,
      autoMergeRequest: p.autoMerge ? { enabledAt: '2026-01-01T00:00:00Z' } : null,
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: rollup(p).map(({ workflowName, ...c }) => ({ ...c, checkSuite: { workflowRun: { workflow: { name: workflowName } } } })) } } } }] } } : null;
  }
  out({ data: { repository: repo } });
} else if (a[0] === 'api' && fs.existsSync('$T/api-out.json') && JSON.parse(fs.readFileSync('$T/api-out.json', 'utf8'))[apiPath] !== undefined) {
  // api-out.json: an endpoint's output as gh prints it with its --jq already applied (the base reads
  // stale-base.mjs makes, base-reads.mjs); a null one is a read GitHub refuses. One asked for with -i (a
  // conditional read, read-cache.mjs condGet) is printed as gh prints it then: a 200 and its JSON body.
  const v = JSON.parse(fs.readFileSync('$T/api-out.json', 'utf8'))[apiPath];
  if (v === null) { console.error('gh: Server Error (HTTP 502)'); process.exit(1); }
  if (a.includes('-i')) out('HTTP/2.0 200 OK\r\n\r\n' + (typeof v === 'string' ? v : JSON.stringify(v)));
  else out(v);
} else if (a[0] === 'api' && /check-runs\/\d+\/annotations/.test(a[1] ?? '')) {
  // A job's annotations: annotations.json maps a job id to the error its run gave, or to its annotations.
  const id = /check-runs\/(\d+)/.exec(a[1])[1];
  const m = fs.existsSync('$T/annotations.json') ? JSON.parse(fs.readFileSync('$T/annotations.json', 'utf8'))[id] : null;
  out(Array.isArray(m) ? m : m ? [{ annotation_level: 'failure', message: m }] : []);
} else if (a[0] === 'run' && a[1] === 'list') {
  out([]);
} else if (a[0] === 'run' && a[1] === 'rerun') {
  // recorded in gh.log above; run 9116 is one GitHub refuses to rerun
  if (a[2] === '9116') { console.error('run 9116 cannot be rerun'); process.exit(1); }
} else if (a[0] === 'api' && a.includes('graphql') && a.some((x) => x.includes('resolveReviewThread'))) {
  // Resolving a thread: recorded in resolved.log; an id with REFUSED in it is one GitHub refuses.
  const id = (a.find((x) => x.startsWith('id=')) ?? '').slice(3);
  if (id.includes('REFUSED')) { console.error('Resource not accessible by integration'); process.exit(1); }
  fs.appendFileSync('$T/resolved.log', id + '\n');
  out('true');
} else if (a[0] === 'api' && a.includes('graphql')) {
  // A PR's review decision, reviews and threads. "payload" is a recorded GraphQL response (its threads
  // plus "extra" ones), its ids prefixed with the PR number; "feedback" ("<decision> <n>") is n
  // threads someone else opened. A thread id in resolved.log reads as resolved.
  const n = (a.find((x) => x.startsWith('n=')) ?? '').slice(2), p = prs[n] ?? {};
  const done = new Set(fs.existsSync('$T/resolved.log') ? fs.readFileSync('$T/resolved.log', 'utf8').split('\n') : []);
  let pr;
  if (p.payload) {
    pr = JSON.parse(fs.readFileSync(p.payload, 'utf8')).data.repository.pullRequest;
    pr.reviewThreads.nodes.push(...(p.extra ?? []));
  } else {
    const [dec, count] = (p.feedback ?? 'NONE 0').split(' ');
    pr = { reviewDecision: dec === 'NONE' ? null : dec, reviews: { nodes: [] }, reviewThreads: { nodes: Array.from({ length: Number(count) }, (_, i) => ({
      id: 'T' + i, isResolved: false, path: 'src/a.txt', line: 1, comments: { nodes: [{ author: { login: 'someone' }, body: 'a comment', pullRequestReview: null }] } })) } };
  }
  pr.headRefOid = p.sha;
  for (const t of pr.reviewThreads.nodes) { t.id = n + '-' + t.id; if (done.has(t.id)) t.isResolved = true; }
  out({ data: { repository: { pullRequest: pr } } });
} else if (a[0] === 'api' && /^repos\/acme\/widgets\/commits\/[^/?]+(\/check-runs\?filter=latest\b.*)?$/.test(a[1] ?? '')) {
  // The base's first-parent line and its check runs (base-red.mjs), from base.json:
  // { tip, tips?: { <branch>: <sha> }, commits: { <sha>: { parent, runs: [[name, status, conclusion, url]] } } },
  // where a branch in tips has a tip of its own. With none, main's tip passes every check; with
  // base.broken, GitHub refuses the read.
  if (fs.existsSync('$T/base.broken')) { console.error('gh: Server Error (HTTP 502)'); process.exit(1); }
  const tip = 'b'.repeat(40);
  const b = fs.existsSync('$T/base.json') ? JSON.parse(fs.readFileSync('$T/base.json', 'utf8')) : { tip, commits: { [tip]: { parent: null, runs: [['test', 'completed', 'success']] } } };
  const m = /commits\/([^/?]+)(\/check-runs)?/.exec(a[1]);
  const sha = /^[0-9a-f]{40}$/.test(m[1]) ? m[1] : (b.tips ?? {})[decodeURIComponent(m[1])] ?? b.tip;
  const c = b.commits[sha];
  if (!c) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
  // As gh api PATH -i prints it: the status line, a blank line, the REST body (base-red.mjs condGet).
  const http = (body) => process.stdout.write('HTTP/2.0 200 OK\r\n\r\n' + JSON.stringify(body));
  if (m[2]) http({ check_runs: (c.runs ?? []).map(([name, status, conclusion, url]) => ({ name, status, conclusion, details_url: url ?? null })) });
  else http({ sha, parents: c.parent ? [{ sha: c.parent }] : [] });
} else if (a[0] === 'api' && /^repos\/acme\/widgets\/actions\/runs\?head_sha=[0-9a-f]{40}&.*event=push/.test(a[1] ?? '')) {
  // A commit's push runs to the base (base-red.mjs): every Actions run its check runs in base.json name.
  const b = fs.existsSync('$T/base.json') ? JSON.parse(fs.readFileSync('$T/base.json', 'utf8')) : { commits: {} };
  const c = b.commits[/head_sha=([0-9a-f]{40})/.exec(a[1])[1]] ?? {};
  const ids = [...new Set((c.runs ?? []).map((r) => /\/actions\/runs\/(\d+)/.exec(r[3] ?? '')?.[1]).filter(Boolean))];
  process.stdout.write('HTTP/2.0 200 OK\r\n\r\n' + JSON.stringify({ total_count: ids.length, workflow_runs: ids.map((id) => ({ id: Number(id) })) }));
} else if (a[0] === 'api' && a.join(' ').includes('/contents/')) {
  // A file at a ref, from contents/<path>; one with no file there is GitHub's 404. A directory lists
  // each entry's path, as gate.mjs's --jq reads it (readTrackedDesignFolders).
  const p = decodeURIComponent(/contents\/([^?]+)/.exec(a.join(' '))[1]), f = '$T/contents/' + p;
  if (!fs.existsSync(f)) { console.error('gh: Not Found (HTTP 404)'); process.exit(1); }
  if (fs.statSync(f).isDirectory()) out(fs.readdirSync(f).sort().map((e) => p + '/' + e).join('\n'));
  else process.stdout.write(fs.readFileSync(f, 'utf8'));
} else if (a[0] === 'api') {
  const n = /pulls\/(\d+)\/files/.exec(a.join(' '))?.[1];
  // "files": "unreadable": a file list GitHub never returns.
  if (n && prs[n]?.files === 'unreadable') { console.error('gh: Server Error (HTTP 502)'); process.exit(1); }
  // Asked with each file's status (gate.mjs PR_CHANGES_JQ): "changes" ([[status, file, previous?]]), else
  // every file in "files" modified.
  if (a.some((x) => x.includes('@json'))) {
    const ch = (n && prs[n]?.changes) || ((n && prs[n]?.files) || ['src/a.txt']).map((f) => ['modified', f]);
    out(ch.map(([s, f, p]) => JSON.stringify([s, f, p ?? ''])).join('\n'));
  } else out(((n && prs[n]?.files) || ['src/a.txt']).join('\n'));
} else if (a[0] === 'pr' && (a[1] === 'comment' || a[1] === 'update-branch')) {
  // recorded in gh.log above; "update_refused" is the error GitHub gives a PR's update
  if (a[1] === 'update-branch' && prs[a[2]]?.update_refused) { console.error(prs[a[2]].update_refused); process.exit(1); }
} else if (a[0] === 'issue' && a[1] === 'view') {
  // An issue's state: issues.json maps a number to OPEN or CLOSED; any other issue is open.
  const f = '$T/issues.json', is = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  out({ state: is[a[2]] ?? 'OPEN' });
} else if (a[0] === 'issue' && a[1] === 'close') {
  const f = '$T/issues.json', is = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  is[a[2]] = 'CLOSED'; fs.writeFileSync(f, JSON.stringify(is));
} else if (a[0] === 'pr' && a[1] === 'ready') {
  prs[a[2]].draft = false;
  fs.writeFileSync(F, JSON.stringify(prs));
} else if (a[0] === 'pr' && a[1] === 'merge' && a.includes('--disable-auto')) {
  // "refuseDisarm": GitHub will not turn this PR's auto-merge off.
  const p = prs[a[2]];
  if (!p || p.refuseDisarm) { console.error('disarm refused'); process.exit(1); }
  p.autoMerge = false;
  fs.writeFileSync(F, JSON.stringify(prs));
} else if (a[0] === 'pr' && a[1] === 'merge') {
  const p = prs[a[2]];
  // gh.hang: a merge call that does not return for the seconds it holds (30 when empty), merging nothing before then.
  if (fs.existsSync('$T/gh.hang')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, (Number(fs.readFileSync('$T/gh.hang', 'utf8')) || 30) * 1000);
  // "refuse": a PR GitHub will not merge, whatever its head.
  if (!p || p.state !== 'open' || p.refuse || at('--match-head-commit') !== p.sha) { console.error('merge refused'); process.exit(1); }
  p.state = 'merged';
  fs.writeFileSync(F, JSON.stringify(prs));
  fs.appendFileSync('$T/merges.log', a[2] + ' ' + p.base + ' ' + at('--match-head-commit') + '\n');
  // gh.onmerge: a shell command run after each merge with PR set to its number, so a suite with a real
  // origin can land the PR there as GitHub would.
  if (fs.existsSync('$T/gh.onmerge')) require('child_process').execSync(fs.readFileSync('$T/gh.onmerge', 'utf8'), { stdio: 'ignore', env: { ...process.env, PR: a[2] } });
} else {
  console.error('fake gh: unhandled ' + a.join(' ')); process.exit(1);
}
EOF
cat > "$T/stub/sleep" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_SLEEPS"
kill -TERM "$PPID"
EOF
# This sleep, first on PATH, lets the driver loop on: after loop <n> it runs $T/between.<n> where there is
# one, and it stops the driver after loop $FAKE_LOOPS.
mkdir -p "$T/loopstub"
cat > "$T/loopstub/sleep" <<'EOF'
#!/usr/bin/env bash
echo "$*" >> "$FAKE_SLEEPS"
n=$(wc -l < "$FAKE_SLEEPS" | tr -d ' ')
if [ -x "$FAKE_BETWEEN.$n" ]; then "$FAKE_BETWEEN.$n"; fi
if [ "$n" -ge "$FAKE_LOOPS" ]; then kill -TERM "$PPID"; fi
EOF
chmod +x "$T/loopstub/sleep"
# pass.mjs runs beside the driver: the fake registry has no live session.
printf '#!/bin/sh\necho "[]"\n' > "$T/stub/claude"
chmod +x "$T/stub/gh" "$T/stub/sleep" "$T/stub/claude"

export PATH="$T/stub:$PATH" DESK_CONFIG="$T/config.md" DESK_HOME="$SRC/desk" DESK_AUTOPILOT_STATE="$T/state" \
  DESK_QUEUE="$T/queue.json" FAKE_SLEEPS="$T/sleeps"
cd "$T/repo" || exit 1
q(){ node "$B/queue.mjs" "$@" >/dev/null 2>&1; }
qf(){ jq -r --arg k "$1" ".tickets[\$k]$2" "$DESK_QUEUE"; }
# note_is <act code> <key|promotion>: whether the note the driver recorded there reads as that step (step-acts.mjs).
note_is(){
  local note; if [ "$2" = promotion ]; then note=$(jq -r .promotion.merge_blocked "$DESK_QUEUE"); else note=$(qf "$2" .merge_blocked); fi
  [ "$(node --input-type=module -e "const { noteOf } = await import('$B/desk-q-merge-holds.mjs'); console.log(noteOf(process.argv[1])?.act)" -- "$note")" = "$1" ]
}
loop(){ out=$(MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "T-1 T-2 T-4 T-5" 2>&1); rc=$?; }
# One orchestrator pass, its verdict as JSON on stdout.
pj(){ out=$(AUTOPILOT_MIN_AVAIL_GB=0 AUTOPILOT_HEALTH_CHECKS=off node "$B/pass.mjs" --json 2>/dev/null); rc=$?; }
js(){ printf '%s' "$out" | jq -r "$1" 2>/dev/null; }
merged(){ cut -d' ' -f1 "$T/merges.log" 2>/dev/null | paste -sd' ' -; }
# hold_for <secs>: a refusal hold (gh-budget.mjs budget-hold.json) in $T/mirror for this environment's
# GitHub identity, ending <secs> from now: the driver reads it with DESK_MIRROR_DIR="$T/mirror".
hold_for(){
  local id
  id=$(node --input-type=module -e "const C = await import('$B/gh-calls.mjs'); console.log(C.identityOf(process.env));")
  mkdir -p "$T/mirror"
  jq -n --arg id "$id" --argjson u "$(( ($(date +%s) + $1) * 1000 ))" \
    '{($id): {at: "2026-12-06T00:51:00.000Z", until: $u, reset: null, resource: "graphql", from: "a test", why: "a test refusal"}}' > "$T/mirror/budget-hold.json"
}
# The driver's own state: its reruns, cooldowns and green confirmations.
SD="$T/state/merge-driver"

# The fake desk-jira that moves tickets: each ticket's status in jira-status/<key>, In Progress until a
# transition moves it (by name, by the id 31 of its transition to Done, as the pass moves it, or by 32 to Review/QA;
# with $T/jira-transitions, by the ids that file lists and the states they lead to); its web links in jira-links/<key> (none without one). A search finds no other ticket.
stub_jira_close(){
  mkdir -p "$T/jira-status" "$T/jira-links"
  cat > "$T/stub/desk-jira" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$T/jira-close.log"
f="$T/jira-status/\$2"
case "\$1" in
  get) st="In Progress"; [ -f "\$f" ] && st="\$(cat "\$f")"; jq -n --arg s "\$st" '{fields: {status: {name: \$s}}}' ;;
  transitions) if [ -f "$T/jira-transitions" ]; then cat "$T/jira-transitions"; else printf '31\tClose\t-> Done\n32\tReview\t-> Review/QA\n'; fi ;;
  transition) to="\$3"; if [ -f "$T/jira-transitions" ]; then to="\$(awk -F'\t' -v w="\$3" '\$1 == w { sub(/^-> /, "", \$3); print \$3 }' "$T/jira-transitions")"; to="\${to:-\$3}"; elif [ "\$to" = 31 ]; then to=Done; elif [ "\$to" = 32 ]; then to=Review/QA; fi
    printf '%s' "\$to" > "\$f"; echo "\$2 -> \$to" ;;
  comments) exit 0 ;;
  comment) echo "commented \$2" ;;
  api) k="\${2#api/2/issue/}"
    case "\$k" in
      *'?fields=status') k="\${k%%\?*}"; st="In Progress"; [ -f "$T/jira-status/\$k" ] && st="\$(cat "$T/jira-status/\$k")"
        jq -n --arg k "\$k" --arg s "\$st" '{key: \$k, fields: {status: {name: \$s, statusCategory: {key: (if \$s == "Done" then "done" else "indeterminate" end)}}}}' ;;
      *) k="\${k%%/*}"; if [ -f "$T/jira-links/\$k" ]; then cat "$T/jira-links/\$k"; else echo '[]'; fi ;;
    esac ;;
  search) echo '{"issues": []}' ;;
  *) exit 1 ;;
esac
EOF
  chmod +x "$T/stub/desk-jira"
}

# config-rv.md merges a PR only on a clean desk-review verdict at its head.
CLEAN='p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0'
write_rv_config(){
  cp "$T/config.md" "$T/config-rv.md"
  echo '| Local review command | `/desk-review` |' >> "$T/config-rv.md"
  echo '| Clean review verdict | `p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0` |' >> "$T/config-rv.md"
}
# write_flaky_config <name> <items>: a config that reruns, files tickets in Jira, and has <items> as its
# Known flaky checks. FLAKY names `e2e` (and the required `test`).
FLAKY='`e2e: e2e/** playwright.config.ts` `test: src/**` `smoke: smoke/**`'
write_flaky_config(){
  sed -e 's/| `ci-rerun` | Rerun CI | `yes` | `no` |/| `ci-rerun` | Rerun CI | `yes` | `yes` |/' -e 's/| Tracker | `none` |/| Tracker | `jira` |/' "$T/config.md" \
    | awk '{ print } /^\| `pr-ready`/ { print "| `jira-create` | File tickets | `yes` | `yes` |" }' > "$T/$1"
  echo "| Known flaky checks | $2 |" >> "$T/$1"
}
# vp <n> <sha> <counts, or "-" for no review> [<a line of the body>]: PR #n's GraphQL read, with tester's desk-review.
vp(){
  node -e 'const [f, sha, counts, line] = process.argv.slice(1);
    const reviews = counts === "-" ? [] : [{ id: "PRR_1", author: { login: "tester" }, commit: { oid: sha }, body: ["<!-- desk-review:local -->", `<!-- desk-review:verdict v=1 sha=${sha} ${counts} vendor=codex round=2 -->`, "**desk-review, round 2**", ...(line ? [line] : [])].join("\n") }];
    require("fs").writeFileSync(f, JSON.stringify({ data: { repository: { pullRequest: { reviewDecision: null, reviews: { nodes: reviews }, reviewThreads: { nodes: [] } } } } }));' "$T/vp-$1.json" "$2" "$3" "${4:-}"
}
rvloop(){ out=$(DESK_CONFIG="${RV_CONFIG:-$T/config-rv.md}" MERGE_DRIVER_ONE_LOOP=1 MERGE_DRIVER_GREEN_SECS=0 bash "$B/merge-driver.sh" --tickets "$RV_TICKETS" 2>&1); rc=$?; }
