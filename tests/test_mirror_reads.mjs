// suite: mirror-reads (the gate, the pass and the merge driver reading PRs from the GitHub mirror, the confirming read before a merge)
// layer: L3
// covers: desk/bin/mirror/reads.mjs desk/bin/mirror/store.mjs desk/bin/gate.mjs desk/bin/gh-confirm.mjs desk/bin/gh-calls.mjs desk/bin/review-threads.mjs
// A stub mirror store (a daemon record naming this process, so it reads as running) holding fresh, old,
// missing, merged and partial copies; replayed PR fixtures, each as the mirror's snapshot node and as
// gh's live `pr view` answer for the same PR; the real `gate.mjs pr` against a counting fake gh, with
// mirror reads on, off and degraded. Scratch directory only: nothing touches GitHub or your real mirror.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('mirror-reads-');
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(SRC, 'desk', 'bin');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_') || k === 'GH_TOKEN' || k === 'GITHUB_TOKEN') delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'no-machine.md');
const S = await import('../desk/bin/mirror/store.mjs');
const RD = await import('../desk/bin/mirror/reads.mjs');
const { prOf } = await import('../desk/bin/mirror/mirror.mjs');
const { readThreads, readVerdict } = await import('../desk/bin/review-threads.mjs');
const { record } = await import('../desk/bin/gh-calls.mjs');
const GC = await import('../desk/bin/gh-confirm.mjs');

const NOW = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const SLUG = 'acme__widgets';
const ON = { mode: 'on', why: null };

// One PR as a fixture: the mirror's GraphQL snapshot node, and gh's live `pr view` answer, for the same PR.
// checks: [name, status, conclusion] for a check run, or ['status', context, state] for a status context.
function fixture(n, { head = `h${n}`, draft = false, merge = 'CLEAN', review = null, checks = [['tests', 'COMPLETED', 'SUCCESS']], reviews = [], threads = [] } = {}) {
  const ctx = (c) => (c[0] === 'status'
    ? { node: { __typename: 'StatusContext', context: c[1], state: c[2], description: `${c[1]} said ${c[2]}`, targetUrl: 'https://ci.example/1', createdAt: iso(NOW - 600000) },
      live: { __typename: 'StatusContext', context: c[1], state: c[2], description: `${c[1]} said ${c[2]}`, targetUrl: 'https://ci.example/1', startedAt: iso(NOW - 600000) } }
    : { node: { __typename: 'CheckRun', name: c[0], status: c[1], conclusion: c[2], startedAt: iso(NOW - 600000), completedAt: c[2] ? iso(NOW - 300000) : null,
      detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1', checkSuite: { workflowRun: { workflow: { name: 'ci' } } } },
    live: { __typename: 'CheckRun', name: c[0], status: c[1], conclusion: c[2], workflowName: 'ci', startedAt: iso(NOW - 600000), completedAt: c[2] ? iso(NOW - 300000) : '0001-01-01T00:00:00Z',
      detailsUrl: 'https://github.com/acme/widgets/actions/runs/9/job/1' } });
  const cs = checks.map(ctx);
  const node = { number: n, title: `PR ${n}`, url: `https://github.com/acme/widgets/pull/${n}`, body: 'b', createdAt: iso(NOW - 86400000), state: 'OPEN', isDraft: draft,
    author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main', baseRefOid: 'base1', mergeCommit: null, updatedAt: iso(NOW),
    mergeStateStatus: merge, mergeable: 'MERGEABLE', reviewDecision: review, autoMergeRequest: null,
    reviews: { nodes: reviews }, reviewThreads: { totalCount: threads.length, pageInfo: { hasNextPage: false }, nodes: threads },
    commits: { nodes: [{ commit: { oid: head, committedDate: iso(NOW - 3600000), statusCheckRollup: { state: 'SUCCESS', contexts: { totalCount: cs.length, pageInfo: { hasNextPage: false }, nodes: cs.map((c) => c.node) } } } }] } };
  const live = { number: n, title: `PR ${n}`, headRefOid: head, headRefName: `b${n}`, baseRefName: 'main', isDraft: draft, mergeStateStatus: merge, reviewDecision: review ?? '',
    autoMergeRequest: null, statusCheckRollup: cs.map((c) => c.live) };
  return { node, live, threads: { data: { repository: { pullRequest: { headRefOid: head, reviewDecision: review, author: { login: 'octo' }, reviews: { nodes: reviews }, reviewThreads: { nodes: threads } } } } } };
}
// A mirror root with a daemon running (this process) whose last cycle was `beat` ms ago, the repo
// reconciled and confirmed whole `synced` ms ago, and each PR stored as `prs` gives them:
// { <n>: { node, fetchedAgo } }.
function mirror(name, prs, { beat = 10000, on = true, synced = 30000, daemon = true } = {}) {
  const root = join(T, name);
  mkdirSync(join(root, SLUG), { recursive: true });
  if (daemon) S.writeMirror({ pid: process.pid, started_at: iso(NOW - 3600000), cycle_at: iso(NOW - beat), on, commit: 'x' }, root);
  S.writeRepo(SLUG, { repo: 'acme/widgets', snapshot_at: iso(NOW - synced), synced_at: iso(NOW - synced) }, root);
  S.writePrs(SLUG, { at: iso(NOW), prs: Object.fromEntries(Object.entries(prs).map(([n, p]) => {
    const value = prOf(p.node);
    return [n, { value, fetched_at: iso(NOW - p.fetchedAgo), source: 'snapshot', fingerprint: S.fingerprint(value) }];
  })) }, root);
  return root;
}

// ---- the mode: off by default, degraded with no heartbeat for 10 minutes, on otherwise ----------------------
{
  const root = mirror('mode', {});
  t('AC9 off: the machine profile row is off by default', [RD.readsOn(), RD.readMode({ root, now: NOW }).mode], [false, 'off']);
  const on = () => true;
  t('mode on with a heartbeat 10s old', RD.readMode({ root, now: NOW, on }).mode, 'on');
  t('AC8 degraded: the mirror\'s last heartbeat over 10 minutes old', RD.readMode({ root: mirror('mode-old', {}, { beat: 11 * 60000 }), now: NOW, on }).mode, 'degraded');
  t('AC8 degraded: no mirror daemon has ever run', RD.readMode({ root: mirror('mode-none', {}, { daemon: false }), now: NOW, on }), { mode: 'degraded', why: 'no mirror daemon has run on this computer' });
  t('AC8 degraded: the mirror idle with its own row off', RD.readMode({ root: mirror('mode-idle', {}, { on: false }), now: NOW, on }).mode, 'degraded');
  writeFileSync(process.env.DESK_MACHINE, '# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| `github-mirror-reads` | `on` | test |\n');
  const E = await import('../desk/bin/desk-env.mjs');
  E.forgetMachineProfile();
  t('the machine profile row turns it on', RD.readsOn(), true);
  writeFileSync(process.env.DESK_MACHINE, '');
  E.forgetMachineProfile();
}

// ---- one PR: a fresh copy is read, an old or missing one is unread and asked for again ----------------------
{
  const merged = fixture(4);
  merged.node.state = 'MERGED';
  const partial = fixture(5);
  partial.node.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
  const root = mirror('pr', { 1: { node: fixture(1).node, fetchedAgo: 60000 }, 2: { node: fixture(2).node, fetchedAgo: 150000 },
    4: { node: merged.node, fetchedAgo: 3600000 }, 5: { node: partial.node, fetchedAgo: 30000 } });
  const r = RD.prRead('acme/widgets', 1, { root, now: NOW, mode: ON });
  t('AC2 a copy fetched 60s ago is read from the mirror, with its fingerprint', [r.source, r.view.headRefOid, r.fingerprint === S.fingerprint(prOf(fixture(1).node))], ['mirror', 'h1', true]);
  const old = RD.prRead('acme/widgets', 2, { root, now: NOW, mode: ON });
  t('AC5 a copy fetched 150s ago is unread', old, { source: 'unread', why: 'its copy fetched 150s ago, over 120s' });
  t('AC5 and a fresh copy is asked of the mirror', [S.readRequest(SLUG, 2, root)?.at, S.readRequest(SLUG, 2, root)?.why], [iso(NOW), 'a read found its copy fetched 150s ago, over 120s']);
  t('AC5 a PR the mirror holds no copy of is unread and asked for', [RD.prRead('acme/widgets', 3, { root, now: NOW, mode: ON }).source, !!S.readRequest(SLUG, 3, root)], ['unread', true]);
  t('a merged PR\'s copy reads however old it is', RD.prRead('acme/widgets', 4, { root, now: NOW, mode: ON }).source, 'mirror');
  t('a copy holding only the first of its checks reads live', RD.prRead('acme/widgets', 5, { root, now: NOW, mode: ON }), { source: 'live', mode: 'degraded', why: 'the mirror holds only the first of its checks' });
  t('but a read of its review threads alone takes that copy', RD.threadsRead('acme/widgets', 5, { root, now: NOW, mode: ON }).source, 'mirror');
  // A read just after a worker finished: a copy fetched before then may predate its push.
  t('a fresh copy fetched after `since` reads from the mirror', RD.prRead('acme/widgets', 1, { root, now: NOW, mode: ON, since: NOW - 90000 }).source, 'mirror');
  t('AC5 a fresh copy fetched before `since` is unread, and a copy fetched after it is asked of the mirror',
    [RD.prRead('acme/widgets', 1, { root, now: NOW, mode: ON, since: NOW - 30000 }), !!S.readRequest(SLUG, 1, root)],
    [{ source: 'unread', why: `its copy fetched at ${iso(NOW - 60000)}, not after ${iso(NOW - 30000)}` }, true]);
  // The pass's draft read may take a copy as old as the mirror's own cadence leaves it.
  const wide = mirror('pr-wide', { 1: { node: fixture(1).node, fetchedAgo: 330000 } });
  const window = (more) => { S.writeRepo(SLUG, { ...S.readRepo(SLUG, wide), ...more }, wide); return RD.draftWindowMs('acme/widgets', { root: wide }); };
  t('DS-1942 AC2 a draft\'s window is the repo\'s cadence and a cycle, never under 2 minutes', [window({}), window({ cadence_ms: S.CYCLE_MS }), window({ cadence_ms: S.SNAPSHOT_IDLE_MS })], [120000, 120000, 360000]);
  t('DS-1942 AC2 a copy inside it reads from the mirror, though past the store\'s own stale limit, and asks nothing',
    [RD.prRead('acme/widgets', 1, { root: wide, now: NOW, mode: ON, maxAgeMs: 360000 }).source, S.readRequest(SLUG, 1, wide)], ['mirror', null]);
  t('DS-1942 any other read of that copy is unread as before', RD.prRead('acme/widgets', 1, { root: wide, now: NOW, mode: ON }).source, 'unread');
  t('DS-1942 AC2 and once a newer copy is asked for it is unread inside the window too', RD.prRead('acme/widgets', 1, { root: wide, now: NOW, mode: ON, maxAgeMs: 360000 }).source, 'unread');
  S.writeMirror({ ...S.readMirror(wide), events: { mode: 'events' } }, wide);
  t('DS-1942 AC2 on relay events, where every current copy is marked each cycle, the window stays 2 minutes', window({ cadence_ms: 600000 }), 120000);
  t('AC9 with the row off, every read is live', RD.prRead('acme/widgets', 1, { root, now: NOW, mode: { mode: 'off', why: 'x' } }).source, 'live');
  // GitHub answered it has no PR 9: the mirror's served copy holds null. That answer is read as such on
  // every read, never unread (a refresh would only store the same null again).
  S.writeClosed(SLUG, { prs: { 9: { value: null, fetched_at: iso(NOW - 20000), source: 'request', fingerprint: null } } }, root);
  const gone = [1, 2].map(() => RD.prRead('acme/widgets', 9, { root, now: NOW, mode: ON }));
  t('a served copy GitHub answered as no such PR reads gone on every read, and asks no refresh',
    [gone.map((g) => g.source), gone[1].why, !!S.readRequest(SLUG, 9, root)], [['gone', 'gone'], 'GitHub has no PR 9 in this repo', false]);
  t('a finished read takes that answer when fetched after `since`', RD.prRead('acme/widgets', 9, { root, now: NOW, mode: ON, since: NOW - 30000 }).source, 'gone');
  t('but one fetched before `since` is unread, and asks a refresh',
    [RD.prRead('acme/widgets', 9, { root, now: NOW, mode: ON, since: NOW - 10000 }).source, !!S.readRequest(SLUG, 9, root)], ['unread', true]);
  t('and a null copy a refresh was asked past is unread until served', RD.prRead('acme/widgets', 9, { root, now: NOW, mode: ON }).source, 'unread');
}

// ---- the open-PR list, and a PR's review threads ---------------------------------------------------------------
{
  // PR 1 was opened after PR 3, so the order below is the PR number's, not the creation time's.
  const one = fixture(1), other = fixture(3);
  one.node.createdAt = iso(NOW - 3600000);
  other.node.baseRefName = 'feat/x';
  other.node.createdAt = iso(NOW - 2 * 86400000);
  const root = mirror('list', { 1: { node: one.node, fetchedAgo: 30000 }, 3: { node: other.node, fetchedAgo: 30000 } });
  const l = RD.listRead('acme/widgets', { root, now: NOW, mode: ON });
  t('AC7 the open PRs come from the mirror, highest number first as gh pr list orders them, each with its fingerprint', [l.source, l.list.map((p) => [p.number, p.baseRefName, !!p.fingerprint])], ['mirror', [[3, 'feat/x', true], [1, 'main', true]]]);
  t('AC7 the list carries every field the driver reads from gh pr list', Object.keys(l.list[1]).filter((k) => ['number', 'title', 'headRefName', 'baseRefName', 'isDraft', 'author', 'body', 'createdAt', 'headRefOid', 'mergeStateStatus', 'reviewDecision', 'autoMergeRequest', 'statusCheckRollup'].includes(k)).length, 13);
  t('AC7 a list of one base', RD.listRead('acme/widgets', { base: 'main', root, now: NOW, mode: ON }).list.map((p) => p.number), [1]);
  t('AC5 a list the mirror last confirmed 3 minutes ago is unread', RD.listRead('acme/widgets', { root: mirror('list-old', {}, { synced: 180000 }), now: NOW, mode: ON }).source, 'unread');
  // A fresh list holding one PR the mirror left old (a process asked it to fetch that one again).
  const mixed = mirror('list-mixed', { 1: { node: fixture(1).node, fetchedAgo: 30000 }, 2: { node: fixture(2).node, fetchedAgo: 150000 } });
  const ml = RD.listRead('acme/widgets', { root: mixed, now: NOW, mode: ON, fields: ['number', 'headRefOid'] });
  t('AC5 a PR whose own copy is old is listed unread, with no fingerprint to reuse a verdict on, and asked for again',
    [ml.list.map((p) => [p.number, p.unread ?? false, !!p.fingerprint]), !!S.readRequest(SLUG, 2, mixed), !!S.readRequest(SLUG, 1, mixed)], [[[2, true, false], [1, false, true]], true, false]);
  t('a list asked for some fields gives those and its fingerprint', Object.keys(ml.list[1]), ['number', 'headRefOid', 'fingerprint']);
  t('a field the mirror\'s copy does not hold is refused, as gh refuses one', (() => { try { RD.listRead('acme/widgets', { root: mixed, now: NOW, mode: ON, fields: ['number', 'milestone'] }); return null; } catch (e) { return e.message; } })(),
    'the mirror\'s copy of a PR has no milestone');

  const review = (id, sha, body) => ({ id, author: { login: 'tester' }, body, state: 'COMMENTED', submittedAt: iso(NOW - 7200000), commit: { oid: sha } });
  const thread = (id, opener, resolved = false) => ({ id, isResolved: resolved, path: 'a.js', line: 3, originalLine: 3,
    comments: { nodes: [{ author: { login: 'tester' }, body: 'P1: a finding', pullRequestReview: { id: opener, commit: { oid: 'h7' } } }] },
    latest: { nodes: [{ author: { login: 'someone' }, body: 'a reply', createdAt: iso(NOW - 3600000) }] } });
  const clean = 'p0=0 p1=0', sha6 = '6'.repeat(40), sha7 = '7'.repeat(40);
  const verdict = (sha, p1, round) => `<!-- desk-review:local -->\n<!-- desk-review:verdict v=1 sha=${sha} p0=0 p1=${p1} p2=0 deferred=0 gaps=0 unrefuted=0 partial=0 vendor=codex-cross round=${round} -->`;
  const reviews = [review('R1', sha6, verdict(sha6, 1, 1)), review('R2', sha7, verdict(sha7, 0, 2)),
    // After that clean verdict: the PR author's own review, never late, and another reviewer's, which is.
    { ...review('R3', sha7, 'answered above'), author: { login: 'octo' }, submittedAt: iso(NOW - 1800000) },
    { ...review('R4', sha7, 'P1: a late finding at a.js:3'), author: { login: 'codex' }, submittedAt: iso(NOW - 1800000) }];
  const f = fixture(7, { head: sha7, review: 'APPROVED', reviews, threads: [thread('T1', 'R1'), thread('T2', 'R2'), thread('T3', 'R1', true)] });
  const root2 = mirror('threads', { 7: { node: f.node, fetchedAgo: 30000 } });
  const m = RD.threadsRead('acme/widgets', 7, { root: root2, now: NOW, mode: ON });
  t('AC6 the threads read from the mirror settle and hold exactly the threads the live read does',
    readThreads(m.payload, { handle: 'tester', clean }), readThreads(f.threads, { handle: 'tester', clean }));
  t('AC6 the clean verdict settles the earlier round\'s open thread alone', (({ verdict: v, resolve, left }) => [v, resolve.map((x) => x.id), left.map((x) => x.id)])(readThreads(m.payload, { handle: 'tester', clean })), [sha7, ['T1'], ['T2']]);
  t('AC6 a review after the clean verdict is late from the mirror too, the PR author\'s own never', readThreads(m.payload, { handle: 'tester', clean }).late.map((p) => p.id), ['R4']);
  t('AC6 and give the same review verdict at the head', readVerdict(m.payload, { handle: 'tester', clean }), readVerdict(f.threads, { handle: 'tester', clean }));
}

// ---- the call log: a confirming read and a degraded read are marked ------------------------------------------
{
  const args = ['pr', 'view', '1', '--repo', 'acme/widgets', '--json', 'state,headRefOid,mergedBy,isDraft,reviewDecision,statusCheckRollup,baseRefName'];
  const rec = (env) => record({ args, exit: 0, env, caller: 't' });
  t('AC10 a read under DESK_GH_CONFIRM=1 is logged as a confirming read', [rec({ DESK_GH_CONFIRM: '1' }).confirm, rec({}).confirm], [true, undefined]);
  t('AC8 a read under DESK_GH_MIRROR=degraded is logged as mirror-degraded', [rec({ DESK_GH_MIRROR: 'degraded' }).mirror, rec({}).mirror], ['degraded', undefined]);
  let seen = null;
  const run = (cmd, a, o) => { seen = { cmd, a, confirm: o.env.DESK_GH_CONFIRM }; return { status: 0, stdout: JSON.stringify({ state: 'OPEN', headRefOid: 'a'.repeat(40), mergedBy: null }) }; };
  t('AC10 the confirm helper reads with DESK_GH_CONFIRM=1', [GC.confirmPr('acme/widgets', 1, { run }).head, seen.confirm, seen.a.join(' ')], ['a'.repeat(40), '1', args.join(' ')]);
  const read = (g) => () => g;
  const sha = 'a'.repeat(40);
  t('AC4 open at the gate\'s head: merged, pinned to the head the live read gave', GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: read({ merged: false, head: sha }) }), { code: 0, line: `ok\t${sha}` });
  t('AC4 open at another head: not merged on the gate\'s verdict', GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: read({ merged: false, head: 'b'.repeat(40) }) }), { code: 3, line: `moved\t${'b'.repeat(40)}` });
  t('AC4 a live read that fails is unread', GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: read(null) }).code, 4);
  const path = join(T, 'merges.jsonl');
  const done = GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: read({ merged: true, head: sha, login: 'octo' }), path });
  t('AC4 already merged on GitHub: recorded as someone else\'s merge, not merged again', [done.code, done.line, JSON.parse(readFileSync(path, 'utf8')).by], [5, 'merged\talready merged on GitHub by github octo', 'github octo']);
  // The loop's state of the PR (merge-driver.sh pr_state): its review decision and checks, each a JSON array.
  const state = { sha, review: 'APPROVED', checks: [JSON.stringify(['CheckRun', 'lint', 'ci', 'COMPLETED', 'FAILURE']), JSON.stringify(['CheckRun', 'test', 'ci', 'COMPLETED', 'SUCCESS'])] };
  const live = (over) => read({ merged: false, head: sha, state: 'OPEN', draft: false, review: 'APPROVED', rollup: [{ name: 'lint', workflowName: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }, { name: 'test', workflowName: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }], ...over });
  const at = (over) => GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state, read: live(over) });
  t('AC4 at the gate\'s head, nothing moved since the loop\'s state (a check failing then too): merged', at({}), { code: 0, line: `ok\t${sha}` });
  t('AC4 at the gate\'s head but a draft, closed, its review decision changed or a check newly failed: not merged',
    [at({ draft: true }), at({ state: 'CLOSED' }), at({ review: 'CHANGES_REQUESTED' }), at({ rollup: [{ name: 'test', workflowName: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }), at({ rollup: [{ context: 'deploy', state: 'ERROR' }] }),
      at({ rollup: [{ name: 'test', workflowName: 'ci', status: 'COMPLETED', conclusion: 'STALE' }] })].map((r) => r.line),
    ['changed\tit is a draft', 'changed\tit is closed', 'changed\tits review decision is CHANGES_REQUESTED, not APPROVED', 'changed\tci / test failed', 'changed\tdeploy failed', 'changed\tci / test failed']);
  // The gate judges a check by its latest run (gate.mjs latestPerCheck): a check whose older run failed and
  // whose latest passed in the loop's state, failing again on a newer run, is a new failure.
  const checkRun = (id, conclusion) => JSON.stringify(['CheckRun', 'lint', 'ci', 'COMPLETED', conclusion, `https://github.com/acme/widgets/actions/runs/${id}/job/${id}`, null, null]);
  const rerun = { sha, review: 'APPROVED', checks: [checkRun(1, 'FAILURE'), checkRun(2, 'SUCCESS')] };
  const lint = (id, conclusion) => ({ name: 'lint', workflowName: 'ci', status: 'COMPLETED', conclusion, detailsUrl: `https://github.com/acme/widgets/actions/runs/${id}/job/${id}` });
  t('AC4 a check failing again on its latest run, after an older failure and a pass, is a new failure',
    [GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state: rerun, read: live({ rollup: [lint(1, 'FAILURE'), lint(2, 'SUCCESS'), lint(3, 'FAILURE')] }) }).line,
      GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state: rerun, read: live({ rollup: [lint(1, 'FAILURE'), lint(2, 'SUCCESS')] }) }).line],
    ['changed\tci / lint failed', `ok\t${sha}`]);
  // The loop's list may hold only the first page of a PR's checks (the mirror keeps 50): the failures the
  // gate judged (its checksFailed, passed as the state's `failed`) are the ones already failed.
  const paged = { sha, review: 'APPROVED', checks: [], failed: ['ci / lint'] };
  t('AC4 a failure the gate already judged, past the page the loop\'s list holds, is not a new failure; another check failing is',
    [GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state: paged, read: live({ rollup: [lint(1, 'FAILURE')] }) }).line,
      GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state: paged, read: live({ rollup: [lint(1, 'FAILURE'), { name: 'test', workflowName: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }] }) }).line],
    [`ok\t${sha}`, 'changed\tci / test failed']);
  // The required checks the gate judged passed (its checksPassed, passed as the state's `passed`).
  const test = (id, status, conclusion = null) => ({ name: 'test', workflowName: 'ci', status, conclusion, detailsUrl: `https://github.com/acme/widgets/actions/runs/${id}/job/${id}` });
  const judged = (passed, ...rollup) => GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state: { sha, review: 'APPROVED', failed: [], passed }, read: live({ rollup }) }).line;
  t('DS-2111 AC7 a required check that had passed, queued or running again at the same head: not merged, naming it',
    [judged(['test'], test(1, 'QUEUED')), judged(['test'], test(1, 'IN_PROGRESS')), judged(['test'], test(1, 'COMPLETED', 'SUCCESS'), test(2, 'QUEUED'))],
    ['changed\ttest is queued or running again', 'changed\ttest is queued or running again', 'changed\ttest is queued or running again']);
  t('DS-2111 AC7 still passed on its latest run, or a check that is not required running: merged',
    [judged(['test'], test(1, 'IN_PROGRESS'), test(2, 'COMPLETED', 'SUCCESS')), judged(['test'], test(1, 'COMPLETED', 'SUCCESS'), { name: 'docs', workflowName: 'ci', status: 'QUEUED', conclusion: null }), judged([], test(1, 'QUEUED'))],
    [`ok\t${sha}`, `ok\t${sha}`, `ok\t${sha}`]);
  // A promotion or epic PR's merge passes the target its gate read (--base): GitHub pins a merge to its
  // head, never to its target, so one retargeted since is not merged into.
  t('AC4 a promotion or epic PR still targeting the branch its gate read merges; one retargeted since does not',
    [GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state, base: 'main', read: live({ base: 'main' }) }).line,
      GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state, base: 'main', read: live({ base: 'feat/x' }) }).line,
      GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, state, read: live({ base: 'feat/x' }) }).line],
    [`ok\t${sha}`, 'changed\tit targets feat/x, not main', `ok\t${sha}`]);
  t('AC4 with no loop state, only a draft or closed PR is held back', [GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: live({ review: 'CHANGES_REQUESTED' }) }).code, GC.beforeMerge({ repo: 'acme/widgets', pr: 1, sha, read: live({ draft: true }) }).code], [0, 3]);
}

// ---- AC6 and AC2: the real gate.mjs pr decides the same from the mirror's copy as from live reads -------------
{
  const stub = join(T, 'stub');
  mkdirSync(stub, { recursive: true });
  // Answers a PR view with the fields it asks for, from GH_VIEW; every other read with nothing. Each call
  // is logged with the env markers it ran under.
  writeFileSync(join(stub, 'gh'), `#!${process.execPath}
const fs = require('fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.GH_LOG, a.join(' ') + (process.env.DESK_GH_MIRROR ? ' [mirror=' + process.env.DESK_GH_MIRROR + ']' : '') + '\\n');
if (a[0] === 'pr' && a[1] === 'view') {
  const v = JSON.parse(fs.readFileSync(process.env.GH_VIEW, 'utf8'));
  const want = a[a.indexOf('--json') + 1].split(',');
  console.log(JSON.stringify(Object.fromEntries(want.filter((k) => k in v).map((k) => [k, v[k]]))));
} else console.log('[]');
`, { mode: 0o755 });
  const config = join(T, 'config.md');
  writeFileSync(config, ['## 0. Repo', '| Field | Value |', '|---|---|', '| GitHub repo | `acme/widgets` |', '| Default branch | `main` |', '',
    '## 4. Tracker, tools and team', '| Field | Value |', '|---|---|', '| Tracker | `none` |', '| Required checks | `tests` |', '| Merge holds | `none` |', ''].join('\n'));
  const profile = (v) => { const f = join(T, `machine-${v}.md`); writeFileSync(f, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`github-mirror-reads\` | \`${v}\` | test |\n`); return f; };
  const gate = (name, n, { root, reads, view }) => {
    const log = join(T, `gh-${name}.log`), vf = join(T, `view-${name}.json`);
    writeFileSync(vf, JSON.stringify(view));
    const r = spawnSync(process.execPath, [join(BIN, 'gate.mjs'), 'pr', String(n), '--repo', 'acme/widgets'], { encoding: 'utf8',
      env: { ...process.env, PATH: `${stub}:${process.env.PATH}`, DESK_CONFIG: config, DESK_MIRROR_DIR: root, DESK_MIRROR_SHADOW_DIR: join(T, `shadow-${name}`),
        DESK_MACHINE: profile(reads), GH_LOG: log, GH_VIEW: vf } });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    let out = null;
    try { out = JSON.parse(r.stdout); } catch { /* none */ }
    return { status: r.status, out, err: r.stderr.trim(), calls };
  };
  const strip = (o) => { if (!o) return o; const { read: _, ...rest } = o; return rest; };
  const cases = {
    green: fixture(11),
    red: fixture(12, { checks: [['tests', 'COMPLETED', 'FAILURE'], ['lint', 'COMPLETED', 'SUCCESS']] }),
    pending: fixture(13, { checks: [['tests', 'IN_PROGRESS', null]] }),
    'a failed status context': fixture(14, { checks: [['tests', 'COMPLETED', 'SUCCESS'], ['status', 'deploy', 'FAILURE']] }),
    'a draft waiting on a review': fixture(15, { draft: true, merge: 'BLOCKED', review: 'REVIEW_REQUIRED' }),
  };
  const root = mirror('gate', Object.fromEntries(Object.values(cases).map((c) => [c.node.number, { node: c.node, fetchedAgo: 20000 }])));
  for (const [name, c] of Object.entries(cases)) {
    const n = c.node.number;
    const live = gate(`${n}-live`, n, { root: join(T, 'gate-none'), reads: 'off', view: c.live });
    const fromMirror = gate(`${n}-mirror`, n, { root, reads: 'on', view: { number: n, title: 'a different PR', headRefOid: 'nope', statusCheckRollup: [] } });
    t(`AC6 ${name}: the verdict from the mirror's copy equals the verdict from the live read`, [fromMirror.status, strip(fromMirror.out)], [0, strip(live.out)]);
    t(`AC2 ${name}: the gate read the PR from the mirror, and sent no PR read`, [fromMirror.out?.read, fromMirror.calls.filter((l) => l.startsWith('pr view')).length], ['mirror', 0]);
    if (name === 'red') t('AC4 the gate reports the one check it judged failed (checksFailed), the baseline of the merge\'s confirming read', [fromMirror.out?.checksFailed?.length, fromMirror.out?.checksFailed?.[0]?.endsWith('tests')], [1, true]);
  }
  t('AC9 with the row off the gate reads the PR live, with today\'s fields', gate('off', 11, { root: join(T, 'gate-none'), reads: 'off', view: cases.green.live }).calls[0],
    'pr view 11 --repo acme/widgets --json number,title,headRefOid,headRefName,baseRefName,isDraft,mergeStateStatus,reviewDecision,autoMergeRequest,statusCheckRollup');
  const old = mirror('gate-old', { 11: { node: cases.green.node, fetchedAgo: 150000 } });
  const unread = gate('old', 11, { root: old, reads: 'on', view: cases.green.live });
  t('AC5 a copy over 2 minutes old: the gate exits unread, sends no read, and asks the mirror for a fresh copy',
    [unread.status, /PR #11 is unread this loop: its copy fetched 1\d\ds ago, over 120s/.test(unread.err), unread.calls.length, !!S.readRequest(SLUG, 11, old)], [1, true, 0, true]);
  const down = mirror('gate-down', { 11: { node: cases.green.node, fetchedAgo: 20000 } }, { beat: 11 * 60000 });
  const degraded = gate('down', 11, { root: down, reads: 'on', view: cases.green.live });
  t('AC8 the mirror\'s heartbeat over 10 minutes old: the gate reads live through gh, every call marked mirror-degraded',
    [degraded.out?.read, degraded.calls.length > 0, degraded.calls.every((l) => l.endsWith('[mirror=degraded]')), degraded.calls[0].startsWith('pr view 11 ')], ['live', true, true, true]);
}

// The number a loop waits from (reads.mjs lookSeq): one less while the mirror has moved it for PRs it has not
// yet written, so that loop's wait ends at once; the number itself once they are written, or once the gap is
// older than PUBLISH_MS (a write that failed, which the mirror's next cycle moves the number for again).
{
  const root = join(T, 'lookseq'), dir = S.repoDir(SLUG, root), sec = (ms) => ms / 1000;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'seq'), '7\n'); writeFileSync(join(dir, 'prs.json'), '{}');
  utimesSync(join(dir, 'seq'), sec(NOW - 2000), sec(NOW - 2000)); utimesSync(join(dir, 'prs.json'), sec(NOW - 1000), sec(NOW - 1000));
  t('DS-1266 AC1: the PRs written after the number moved: a loop waits from the number', RD.lookSeq(SLUG, { root, now: NOW }), 7);
  utimesSync(join(dir, 'prs.json'), sec(NOW - 3000), sec(NOW - 3000));
  t('DS-1266 AC1: the number moved and its PRs not yet written: a loop waits from one less, so the write wakes it', RD.lookSeq(SLUG, { root, now: NOW }), 6);
  t('DS-1266 AC1: a gap older than PUBLISH_MS is a failed write: the number itself', RD.lookSeq(SLUG, { root, now: NOW + RD.PUBLISH_MS }), 7);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
