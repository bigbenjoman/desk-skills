// suite: mirror-events (the GitHub mirror on the relay's hints: what each hint reads, the coalesced check
// reads, the mode and its fallback to polling, the reconciles and the queue read through the aws CLI)
// layer: L1
// covers: desk/bin/mirror/events.mjs, desk/bin/mirror/mirror.mjs
// Scripted hint sequences on a fake clock against a counting stub GitHub (a function standing in for gh)
// and a stub aws CLI (an exec function, so no process starts). Scratch directory only: nothing touches GitHub, AWS or your real ~/.claude.
import { chmodSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('mirror-events-');
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const M = await import('../desk/bin/mirror/mirror.mjs');
const S = await import('../desk/bin/mirror/store.mjs');
const V = await import('../desk/bin/mirror/events.mjs');
const RD = await import('../desk/bin/mirror/reads.mjs');
const H = await import('../desk/bin/health.mjs');
const { benchSettingError, RELAY_QUEUE_KEY } = await import('../desk/bin/machine.mjs');

// ---- the stub GitHub: open PRs as GraphQL nodes, every call counted by what it asked for ----------------
const node = (n, { head = `sha${n}`, check = 'SUCCESS', decision = null, reviews = [], comments = null } = {}) => ({
  number: n, title: `PR ${n}`, state: 'OPEN', isDraft: false, author: { login: 'octo' }, headRefName: `b${n}`, headRefOid: head, baseRefName: 'main',
  updatedAt: '2026-12-16T00:00:00Z', mergeStateStatus: 'CLEAN', mergeable: 'MERGEABLE', reviewDecision: decision, autoMergeRequest: null,
  reviews: { nodes: reviews },
  ...(comments ? { comments: { totalCount: comments.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes: comments } } : {}),
  reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: check,
    contexts: { totalCount: 1, pageInfo: { hasNextPage: false }, nodes: [{ __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: check }] } } } }] },
});
// The fields a part read asks for, as GitHub answers them: the rest of the PR is left out.
const MERGE = ['mergeStateStatus', 'mergeable'];
const PART = { reviews: ['number', 'headRefOid', 'updatedAt', ...MERGE, 'reviewDecision', 'reviews', 'reviewThreads'], checks: ['number', 'headRefOid', 'updatedAt', ...MERGE, 'commits'],
  comments: ['number', 'headRefOid', 'updatedAt', ...MERGE, 'comments'], merge: ['number', 'state', 'headRefOid', ...MERGE, 'commits'] };
const only = (p, kind) => (p && PART[kind] ? Object.fromEntries(PART[kind].map((k) => [k, p[k]])) : p);
const comment = (id, login, body) => ({ id: `IC_${id}`, author: { login }, authorAssociation: 'OWNER', body, createdAt: '2026-12-16T09:00:00Z',
  includesCreatedEdit: false, isMinimized: false, minimizedReason: null, url: `https://github.com/acme/widgets/pull/1#issuecomment-${id}` });
// A REST issue as GitHub lists it; `pr` marks one that is a pull request, which the issues list includes.
const restIssue = (n, { pr = false } = {}) => ({ number: n, title: `main is red ${n}`, html_url: `https://github.com/acme/widgets/issues/${n}`, created_at: '2026-12-16T08:00:00Z',
  body: 'which lane failed', ...(pr ? { pull_request: { url: 'x' } } : {}) });
function github(prs) {
  // `fail` fails every PR read, `failKinds` the PR reads of those kinds; `list304` answers the list unchanged.
  // `issues` is the ci-main-red issues list REST answers, with an etag that moves when it changes.
  const w = { prs, calls: [], fail: false, failKinds: new Set(), list304: false, issues: [] };
  const answer = (body) => ({ status: 0, stdout: `HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: graphql\r\n\r\n${JSON.stringify(body)}`, stderr: '' });
  w.run = (args, env) => {
    if (args[0] === 'api' && args[1] === '-i' && /\/issues\?/.test(args[2])) {
      const etag = `"i${[...JSON.stringify(w.issues)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7)}"`;
      const same = args.includes(`If-None-Match: ${etag}`);
      w.calls.push({ kind: 'issues', path: args[2], token: env?.GH_TOKEN ?? null, status: same ? 304 : 200 });
      if (same) return { status: 1, stdout: 'HTTP/2.0 304 Not Modified\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: core\r\n\r\n', stderr: '' };
      return { status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: ${etag}\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: core\r\n\r\n${JSON.stringify(w.issues)}`, stderr: '' };
    }
    if (args[0] === 'api' && args[1] === '-i' && /\/pulls\?/.test(args[2])) {
      w.calls.push({ kind: 'list' });
      if (w.list304) return { status: 1, stdout: 'HTTP/2.0 304 Not Modified\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: core\r\n\r\n', stderr: '' };
      return { status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: "v${Math.random()}"\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: core\r\n\r\n${w.prs.length}`, stderr: '' };
    }
    const query = args.find((a) => a.startsWith('query='))?.slice(6) ?? '';
    const named = [...query.matchAll(/pr\d+: pullRequest\(number: (\d+)\)/g)].map((m) => Number(m[1]));
    if (named.length) {
      const kind = query.includes('statusCheckRollup') ? (query.includes('reviewThreads') ? 'whole' : query.includes('totalCount') ? 'checks' : 'merge') : query.includes('reviewThreads') ? 'reviews' : 'comments';
      w.calls.push({ kind, numbers: named });
      if (w.fail || w.failKinds.has(kind)) return { status: 1, stdout: 'HTTP/2.0 502 Bad Gateway\r\n\r\n', stderr: 'HTTP 502' };
      const repository = Object.fromEntries(named.map((n) => [`pr${n}`, only(w.prs.find((p) => p.number === n), kind) ?? null]));
      return answer({ data: { rateLimit: { cost: 1 }, repository } });
    }
    const light = !query.includes('reviewThreads');
    w.calls.push({ kind: 'snapshot', light });
    const page = w.prs.map((p) => (light ? { ...p, reviews: undefined, reviewThreads: undefined, comments: undefined,
      commits: { nodes: [{ commit: { oid: p.headRefOid, statusCheckRollup: { state: p.commits.nodes[0].commit.statusCheckRollup.state } } }] } } : p));
    return answer({ data: { rateLimit: { cost: light ? 1 : 3 }, repository: { pullRequests: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: page } } } });
  };
  w.kinds = () => w.calls.map((c) => c.kind);
  return w;
}

const T0 = Date.parse('2026-12-16T10:00:00Z');
const sec = (s) => T0 + s * 1000;
const at = (min) => T0 + min * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
let logs = [];
const log = (l) => logs.push(l);
const REPO = { slug: 'acme__widgets', ghRepo: 'acme/widgets' };
const beat = (ms) => ({ event: 'heartbeat', at: iso(ms) });
const hint = (event, action, more = {}) => ({ delivery: `d-${Math.random()}`, event, action, repo: 'acme/widgets', installation: 1, ...more });
// A store reconciled at T0, with the relay state fresh, the relay beating at `beatAt`. `assignee` names
// the login whose ci-main-red issues each repo lists (none by default), `auth` who reads it.
function setup(name, prs = [node(1), node(2, { head: 'shaB' }), node(3, { head: 'shaB' })], { assignee = () => null, auth = null, repoPoints = null } = {}) {
  const root = join(T, name);
  const w = github(prs);
  M.cycle({ repos: [REPO], root, now: T0, run: w.run, log, rand: () => 0.5, startedAt: iso(T0), assignee, auth });
  w.calls.length = 0;
  logs = [];
  const ev = V.newState();
  const turn = (now, read = null, tick = false) => M.relayTurn({ ev, read, tick, repos: [REPO], root, now, run: w.run, log, rand: () => 0.5, startedAt: iso(T0), defaultBranch: () => 'main', assignee, auth, repoPoints });
  return { root, w, ev, turn };
}
const ok = (...hints) => ({ ok: true, hints, unread: 0 });

// ---- AC1: a review hint reads only that PR's review decision, latest reviews and threads -----------------
{
  const { root, w, turn } = setup('ac1');
  const before = S.readPrs(REPO.slug, root).prs[1];
  w.prs[0] = node(1, { decision: 'APPROVED', reviews: [{ id: 'R1', author: { login: 'rev' }, body: 'ok', state: 'APPROVED', submittedAt: '2026-12-16T10:00:01Z', commit: { oid: 'sha1' } }] });
  turn(sec(1), ok(beat(sec(1)), hint('pull_request_review', 'submitted', { prs: [1] })));
  t('AC1 a review hint makes one GitHub read, of that PR\'s reviews alone', w.calls, [{ kind: 'reviews', numbers: [1] }]);
  const after = S.readPrs(REPO.slug, root).prs[1];
  t('AC1 the PR\'s review decision and reviews are the ones read', [after.value.review_decision, after.value.reviews.map((r) => r.id)], ['APPROVED', ['R1']]);
  t('AC1 its checks are kept as they were', after.value.checks, before.value.checks);
  t('AC1 the copy is marked fetched from the hint', [after.source, after.fetched_at], ['hint', iso(sec(1))]);
  t('AC1 the review threads hint reads the same part', (() => { w.calls.length = 0; turn(sec(2), ok(hint('pull_request_review_thread', 'resolved', { prs: [2] }))); return w.calls; })(), [{ kind: 'reviews', numbers: [2] }]);
}

// ---- AC2: 40 check hints for one head in 10 seconds make at most 2 rollup reads for it -------------------
{
  const { root, w, turn } = setup('ac2', [node(1), node(2, { head: 'shaB', decision: 'APPROVED' }), node(3, { head: 'shaB' })]);
  for (let i = 0; i < 40; i++) turn(sec(i * 0.25), ok(hint('check_run', 'completed', { head_sha: 'shaB', prs: [2], check: `c${i}`, conclusion: 'SUCCESS' })));
  for (let s = 10; s <= 30; s++) turn(sec(s));
  const reads = w.calls.filter((c) => c.kind === 'checks');
  t('AC2 40 check hints for one head in 10 seconds: at most 2 rollup reads for it', reads.length <= 2 && reads.length >= 1, true);
  t('AC2 and no other GitHub read', w.calls.every((c) => c.kind === 'checks'), true);
  w.prs[1] = node(2, { head: 'shaB', check: 'ERROR' });
  turn(sec(40), ok(hint('check_suite', 'completed', { head_sha: 'shaB' })));
  t('AC2 nothing is read before the burst settles', w.calls.length, reads.length);
  turn(sec(46));
  t('AC2 a hint naming no PR reads every open PR at that head, in one query', w.calls.at(-1), { kind: 'checks', numbers: [2, 3] });
  t('AC2 the stored checks are the ones read', S.readPrs(REPO.slug, root).prs[2].value.checks.state, 'ERROR');
  t('AC2 a check read keeps the PR\'s review decision', S.readPrs(REPO.slug, root).prs[2].value.review_decision, 'APPROVED');
  w.calls.length = 0;
  turn(sec(50), ok(hint('check_run', 'completed', { head_sha: 'shaNEW', prs: [1] })));
  w.prs[0] = node(1, { head: 'shaNEW' });
  turn(sec(56));
  t('AC2 a PR whose head moved from the stored one is read whole', w.kinds(), ['checks', 'whole']);
  t('AC2 its stored head is the new one', S.readPrs(REPO.slug, root).prs[1].value.head_sha, 'shaNEW');
}

// ---- AC3: a closed hint marks the PR closed with no GitHub read -------------------------------------------
{
  const { root, w, turn } = setup('ac3');
  const seq = S.readSeq(REPO.slug, root);
  turn(sec(5), ok(hint('pull_request', 'closed', { prs: [3], merged: false, at: iso(sec(4)) }), hint('pull_request', 'closed', { prs: [1], merged: true, merge_commit: 'mc1' })));
  t('AC3 a closed hint reads nothing from GitHub', w.calls.length, 0);
  t('AC3 the PR leaves the open set', Object.keys(S.readPrs(REPO.slug, root).prs), ['2']);
  const closed = S.readClosed(REPO.slug, root).prs;
  t('AC3 it is kept closed, closed when the hint says', [closed[3].value.state, closed[3].value.closed_at, closed[3].source], ['CLOSED', iso(sec(4)), 'hint']);
  t('AC3 a merged one is kept merged, with its merge commit', [closed[1].value.state, closed[1].value.merge_commit], ['MERGED', 'mc1']);
  t('AC3 a waiter is woken', S.readSeq(REPO.slug, root) > seq, true);
  t('AC3 a read of it answers closed', S.readPr(REPO.slug, 3, { root, now: sec(6) }).value.state, 'CLOSED');
  w.calls.length = 0;
  turn(sec(7), ok(hint('pull_request', 'reopened', { prs: [3] })));
  t('AC3 any other pull request hint reads that PR whole', w.calls, [{ kind: 'whole', numbers: [3] }]);
  t('AC3 a reopened PR is back in the open set', Object.keys(S.readPrs(REPO.slug, root).prs).sort(), ['2', '3']);
}

// ---- AC4: a push hint to the default branch records the base tip with no GitHub read ---------------------
{
  const { root, w, turn } = setup('ac4');
  turn(sec(5), ok(hint('push', null, { ref: 'refs/heads/main', after: 'tip1', at: iso(sec(4)) })));
  t('AC4 a push hint reads nothing from GitHub', w.calls.length, 0);
  t('AC4 the base tip is recorded from the hint', S.readRepo(REPO.slug, root).base_tip, { ref: 'refs/heads/main', sha: 'tip1', at: iso(sec(4)), source: 'hint' });
  turn(sec(6), ok(hint('push', null, { ref: 'refs/heads/feature', after: 'other' })));
  t('AC4 a push to another branch records nothing', S.readRepo(REPO.slug, root).base_tip.sha, 'tip1');
  turn(sec(7), ok(hint('push', null, { ref: 'refs/heads/trunk', after: 'tip2', default_branch: 'trunk' })));
  t('AC4 the hint\'s default branch wins over the config\'s', S.readRepo(REPO.slug, root).base_tip.sha, 'tip2');
  t('AC4 status shows it', S.status({ root, now: sec(8) }).repos[0].base_tip.sha, 'tip2');
}

// ---- a hint naming a PR a request waits on (a pass wrote to it) reads it whole --------------------------
{
  const { root, w, turn } = setup('hint-asked', [node(1, { comments: [comment(1, 'ben', 'first')] }), node(2, { head: 'shaB' })]);
  S.writeRequest(REPO.slug, 1, { at: iso(sec(1)), why: 'a pass wrote to it' }, root);
  turn(sec(2), ok(beat(sec(2)), hint('issue_comment', 'created', { prs: [1] })));
  t('a comment hint on a PR a request waits on reads it whole, not its comments alone', w.calls, [{ kind: 'whole', numbers: [1] }]);
  t('so the copy that answers the request was read whole after it', [S.asksPast(S.readRequest(REPO.slug, 1, root), S.readPrs(REPO.slug, root).prs[1]),
    S.readPrs(REPO.slug, root).prs[1].full_at], [false, iso(sec(2))]);
  w.calls.length = 0;
  turn(sec(3), ok(hint('issue_comment', 'created', { prs: [2] })));
  t('a comment hint on a PR no request waits on still reads its comments alone', w.calls, [{ kind: 'comments', numbers: [2] }]);
}

// ---- DS-1273 AC1: a comment hint marks that PR's comments dirty, and they are read again ------------------
{
  const c1 = comment(1, 'ben', 'first'), c2 = comment(2, 'rev', 'second'), c3 = comment(3, 'rev', 'third');
  const { root, w, turn } = setup('comments', [node(1, { comments: [c1] }), node(2, { head: 'shaB' })]);
  const stored = () => S.readPrs(REPO.slug, root).prs[1].value.comments;
  t('DS-1273 a whole read keeps the PR\'s conversation comments', stored(), { total: 1, complete: true, list: [{ id: 'IC_1', author: 'ben', association: 'OWNER', body: 'first',
    created_at: '2026-12-16T09:00:00Z', edited: false, minimized: false, minimized_reason: null, url: 'https://github.com/acme/widgets/pull/1#issuecomment-1' }] });
  w.prs[0] = node(1, { comments: [c1, c2] });
  turn(sec(1), ok(beat(sec(1)), hint('issue_comment', 'created', { prs: [1] })));
  t('DS-1273 AC1 a comment hint makes one GitHub read, of that PR\'s comments alone', w.calls, [{ kind: 'comments', numbers: [1] }]);
  t('DS-1273 AC1 the comments read replace the stored ones, not dirty, and the rest is kept', [stored().list.map((c) => c.body), stored().dirty ?? null, S.readPrs(REPO.slug, root).prs[1].value.checks.state],
    [['first', 'second'], null, 'SUCCESS']);
  w.failKinds.add('comments');
  w.prs[0] = node(1, { comments: [c1, c2, c3] });
  turn(sec(2), ok(hint('issue_comment', 'created', { prs: [1] })));
  t('DS-1273 AC1 a comment hint whose read fails leaves the stored comments marked dirty', [stored().dirty, stored().list.length], [iso(sec(2)), 2]);
  w.failKinds.delete('comments');
  w.calls.length = 0;
  turn(sec(3), ok(hint('issue_comment', 'edited', { prs: [1] })));
  t('DS-1273 AC1 the next comment hint reads that PR whole, as an earlier read did not happen', w.calls, [{ kind: 'whole', numbers: [1] }]);
  t('DS-1273 AC1 and its comments are current again, not dirty', [stored().list.length, stored().dirty ?? null], [3, null]);
  w.calls.length = 0;
  turn(sec(4), ok(hint('issue_comment', 'created', { prs: [] })));
  t('DS-1273 a comment hint on an issue, naming no PR, reads nothing', w.calls, []);
  M.cycle({ repos: [REPO], root, now: at(6), run: w.run, log, rand: () => 0.5, startedAt: iso(T0) });
  t('DS-1273 a light snapshot keeps the stored comments', [w.calls.filter((c) => c.kind === 'snapshot').map((c) => c.light), stored().list.length], [[true], 3]);
  t('DS-1273 a repo with no login configured lists no issues', w.kinds().includes('issues'), false);
}

// ---- DS-1273 AC3 AC4: the ci-main-red issues assigned to the configured login, as the App reads them ----
{
  const auth = { as: (owner) => ({ app: true, owner, token: 'ghs_app', identity: 'app installation', installation: 9 }), status: () => ({ available: true }), renew: () => null, refuse: () => {} };
  const { root, w, turn } = setup('issues', undefined, { assignee: () => '@Ben', auth });
  const PATH = 'repos/acme/widgets/issues?labels=ci-main-red&state=open&assignee=Ben&per_page=100';
  t('DS-1273 AC4 a cycle lists the issues assigned to the configured login, though it reads as the App', [S.readIssues(REPO.slug, root)?.login, S.readIssues(REPO.slug, root)?.list], ['Ben', []]);
  w.issues = [restIssue(5), restIssue(6, { pr: true })];
  turn(sec(1), ok(beat(sec(1)), hint('issues', 'opened')));
  t('DS-1273 AC4 an issues hint lists them again, filtered on the login and not on the token\'s identity', w.calls, [{ kind: 'issues', path: PATH, token: 'ghs_app', status: 200 }]);
  t('DS-1273 AC3 the mirror keeps the issues, not the pull requests the list includes', S.readIssues(REPO.slug, root).list,
    [{ number: 5, title: 'main is red 5', url: 'https://github.com/acme/widgets/issues/5', createdAt: '2026-12-16T08:00:00Z' }]);
  w.calls.length = 0;
  turn(at(1), null, true);
  t('DS-1273 an events-mode reconcile lists them again, conditionally, and an unchanged list costs a 304', w.calls.filter((c) => c.kind === 'issues').map((c) => c.status), [304]);
  t('DS-1273 a 304 confirms the list as of then', S.readIssues(REPO.slug, root).at, iso(at(1)));
  w.calls.length = 0;
  turn(at(2), null, true);
  t('DS-1273 an events-mode cycle with no reconcile due lists nothing', w.kinds().filter((k) => k === 'issues' || k === 'list'), []);
  w.calls.length = 0;
  turn(at(2.5), ok(beat(at(2.5)), hint('issues', 'closed')));
  t('DS-1273 issuesRead answers from the mirror for that login', RD.issuesRead('acme/widgets', 'ben', { root, now: at(3), mode: { mode: 'on' } }).list.map((i) => i.number), [5]);
  t('DS-1273 and reads live for another login, or a list over two reconciles old', [RD.issuesRead('acme/widgets', 'other', { root, now: at(3), mode: { mode: 'on' } }).source,
    RD.issuesRead('acme/widgets', 'ben', { root, now: at(23), mode: { mode: 'on' } }).source], ['live', 'live']);
}

// ---- AC5: no heartbeat for 12 minutes switches to polling, and health shows it -----------------------------
{
  const { root, w, ev, turn } = setup('ac5');
  turn(at(0.5), ok(beat(at(0.5))));
  t('AC5 a heartbeat puts the mirror on events', turn(at(1), null, true).mode, 'events');
  w.calls.length = 0;
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  t('AC5 an events cycle with no reconcile due reads the open PRs\' merge states in one query, and nothing else', w.calls, [{ kind: 'merge', numbers: [1, 2, 3] }]);
  t('AC5 and the stored PRs count as fetched 30s before the last queue read began', S.readPr(REPO.slug, 1, { root, now: at(2), live: () => true }).fetched_at, iso(at(1.3)));
  t('AC5 at 11 minutes quiet it is still on events', turn(at(11.5), null, true).mode, 'events');
  t('AC5 at 12 minutes quiet it switches to polling', turn(at(12.6), null, true).mode, 'polling');
  t('AC5 the switch is logged once', logs.filter((l) => /no relay heartbeat for 12 minutes/.test(l)).length, 1);
  w.calls.length = 0;
  turn(at(13.6), null, true);
  t('AC5 a polling cycle reads GitHub as with no relay', w.kinds()[0], 'list');
  S.writeMirror({ pid: process.pid, started_at: iso(T0), cycle_at: iso(at(13.6)), on: true, events: V.summary(ev, at(13.6)) }, root);
  t('AC5 health shows the mirror polling, and why', H.mirrorEventsNotes({ root, now: at(13.6) }),
    [`GitHub mirror: polling, not on relay events, since ${iso(at(12.6))} (no relay heartbeat for 13 minutes (the last at ${iso(at(0.5))}))`]);
  t('AC5 status shows the mode', S.status({ root, now: at(13.6) }).events.mode, 'polling');
  turn(at(14), ok(beat(at(14))));
  t('AC5 a heartbeat again puts it back on events', turn(at(14.6), null, true).mode, 'events');
  S.writeMirror({ pid: process.pid, started_at: iso(T0), cycle_at: iso(at(14.6)), on: true, events: V.summary(ev, at(14.6)) }, root);
  t('AC5 health has no relay note on events', H.mirrorEventsNotes({ root, now: at(14.6) }), []);
}

// ---- on events, a stored UNKNOWN merge state is read again at the next cycle --------------------
{
  const { root, w, turn } = setup('unknown', [{ ...node(1), mergeStateStatus: 'UNKNOWN', mergeable: 'UNKNOWN' }, node(2, { head: 'shaB' })]);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  w.prs[0] = node(1);
  w.calls.length = 0;
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  t('DS-1788 AC2 an events cycle reads the merge state GitHub answered UNKNOWN for again', w.calls, [{ kind: 'merge', numbers: [1, 2] }]);
  const prs = S.readPrs(REPO.slug, root).prs;
  t('DS-1788 AC2 its stored merge state is the one read, and both PRs count current',
    [prs[1].value.merge_state, prs[1].value.mergeable, prs[1].source, prs[2].source], ['CLEAN', 'MERGEABLE', 'events', 'events']);
  w.prs[1] = { ...node(2, { head: 'shaB' }), mergeStateStatus: 'UNKNOWN' };
  turn(at(2.9), { ...ok(), began: at(2.8) });
  turn(at(3), null, true);
  const next = S.readPrs(REPO.slug, root).prs;
  t('DS-1788 AC2 one GitHub answers UNKNOWN for does not count current', [next[1].fetched_at, next[2].fetched_at], [iso(at(2.3)), iso(at(1.3))]);
}

// ---- what GitHub changes with no hint is read again within a minute -------------------------------
const run2 = (name, status, conclusion) => ({ __typename: 'CheckRun', name, status, conclusion });
const withRuns = (p, state, ...nodes) => ({ ...p, commits: { nodes: [{ commit: { oid: p.headRefOid, statusCheckRollup: { state, contexts: { totalCount: nodes.length, pageInfo: { hasNextPage: false }, nodes } } } }] } });
{
  // Two failed checks, one run again: the relay publishes completed checks only, and the rollup stays FAILURE.
  const failed = [run2('shard 1', 'COMPLETED', 'FAILURE'), run2('lint', 'COMPLETED', 'FAILURE')];
  const { root, w, turn } = setup('ds2072-rerun', [withRuns(node(1), 'FAILURE', ...failed), node(2, { head: 'shaB' })]);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  w.prs[0] = withRuns(node(1), 'FAILURE', run2('shard 1', 'IN_PROGRESS', null), failed[1]);
  w.calls.length = 0;
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  t('DS-2072 AC1 a cycle reads the checks of the PR with a failed one, and of no other', w.calls, [{ kind: 'merge', numbers: [1, 2] }, { kind: 'checks', numbers: [1] }]);
  const p = S.readPrs(REPO.slug, root).prs[1];
  t('DS-2072 AC1 the copy shows the new run, not the old failure', p.value.checks.contexts.map((c) => [c.name, c.status, c.conclusion === 'FAILURE']), [['shard 1', 'IN_PROGRESS', false], ['lint', 'COMPLETED', true]]);
  t('DS-2072 AC1 and counts current', [p.source, p.fetched_at], ['events', iso(at(1.3))]);
  w.prs[1] = withRuns(node(2, { head: 'shaB' }), 'PENDING', run2('tests', 'QUEUED', null));
  w.failKinds.add('checks');
  turn(at(2.9), { ...ok(), began: at(2.8) });
  turn(at(3), null, true);
  const prs = S.readPrs(REPO.slug, root).prs;
  t('DS-2072 AC1 a PR whose checks moved, or failed, and could not be read does not count current', [prs[1].fetched_at, prs[2].fetched_at], [iso(at(1.3)), iso(at(1.3))]);
  w.failKinds.delete('checks');
  turn(at(4), null, true);
  t('DS-2072 AC1 a passed check started again is read at the next cycle', S.readPrs(REPO.slug, root).prs[2].value.checks.contexts.map((c) => c.status), ['QUEUED']);
}
{
  // A review hint for a PR with a failed check, run again since: with room in the budget, and with none.
  const reviewed = (name, repoPoints) => {
    const { root, w, turn } = setup(name, [withRuns(node(1), 'FAILURE', run2('tests', 'COMPLETED', 'FAILURE')), node(2, { head: 'shaB' })], { repoPoints });
    w.prs[0] = withRuns(node(1), 'PENDING', run2('tests', 'IN_PROGRESS', null));
    turn(sec(1), ok(beat(sec(1)), hint('pull_request_review', 'submitted', { prs: [1, 2] })));
    const p = S.readPrs(REPO.slug, root).prs[1];
    return [w.calls, p.value.checks.contexts[0].status, p.fetched_at];
  };
  t('DS-2072 AC1 a review hint reads the checks of the PR with a failed one too', reviewed('ds2072-hint', null),
    [[{ kind: 'reviews', numbers: [1, 2] }, { kind: 'checks', numbers: [1] }], 'IN_PROGRESS', iso(sec(1))]);
  t('DS-2072 AC4 with no room for that, the PR does not count as fetched by the hint', reviewed('ds2072-hint-spent', 1),
    [[{ kind: 'reviews', numbers: [1, 2] }], 'COMPLETED', iso(T0)]);
}
{
  const state = (p, mergeStateStatus, mergeable = 'MERGEABLE') => ({ ...p, mergeStateStatus, mergeable });
  const pending = withRuns(node(1), 'PENDING', run2('tests', 'IN_PROGRESS', null));
  const { root, w, turn } = setup('ds2072-merge', [state(pending, 'BLOCKED'), node(2, { head: 'shaB' }), state(node(3, { head: 'shaC' }), 'BLOCKED')]);
  const stored = () => Object.values(S.readPrs(REPO.slug, root).prs).map((p) => p.value.merge_state);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  // The last check ends; GitHub still answers BLOCKED when the hint's read goes out, and CLEAN after it.
  w.prs[0] = state(node(1), 'BLOCKED');
  turn(at(1.2), ok(hint('check_run', 'completed', { head_sha: 'sha1', prs: [1] })));
  turn(at(1.3));
  t('DS-2072 AC2 the last check\'s hint reads the checks and a merge state still BLOCKED', [stored()[0], S.readPrs(REPO.slug, root).prs[1].value.checks.state], ['BLOCKED', 'SUCCESS']);
  w.prs[0] = node(1);
  turn(at(2), null, true);
  t('DS-2072 AC2 the next cycle, within a minute, stores CLEAN', stored(), ['CLEAN', 'CLEAN', 'BLOCKED']);
  turn(at(2.2), ok(hint('push', null, { ref: 'refs/heads/main', after: 'tip2' })));
  w.prs[1] = state(w.prs[1], 'DIRTY', 'CONFLICTING');
  w.prs[2] = state(w.prs[2], 'DIRTY', 'CONFLICTING');
  turn(at(3), null, true);
  t('DS-2072 AC3 a base that moved: the next cycle stores the conflict, over CLEAN and over BLOCKED', stored(), ['CLEAN', 'DIRTY', 'DIRTY']);
  w.prs[1] = state(w.prs[1], 'CLEAN');
  turn(sec(200), ok(hint('check_run', 'completed', { head_sha: 'shaB', prs: [2] })));
  turn(sec(206));
  t('DS-2072 AC2 a check hint\'s read carries the merge state too', stored()[1], 'CLEAN');
  w.prs[2] = node(3, { head: 'shaD' });
  w.calls.length = 0;
  turn(at(4), null, true);
  t('DS-2072 a PR found at another head is read whole', [w.kinds(), S.readPrs(REPO.slug, root).prs[3].value.head_sha], [['merge', 'whole'], 'shaD']);
}
{
  // An hour with a failed check, so each cycle reads merge states and checks, under a small budget, and a
  // process reading every PR for a verdict each minute, which asks again for a copy grown old.
  const prs = () => [withRuns(node(1), 'FAILURE', run2('tests', 'COMPLETED', 'FAILURE')), { ...node(2, { head: 'shaB' }), mergeStateStatus: 'BLOCKED' }, node(3)];
  const hour = (name, repoPoints) => {
    const { root, w, turn } = setup(name, prs(), { repoPoints });
    let made = 0, asked = 0;
    // The hour's spend after each cycle that made a recheck or served a request (a reconcile is read whatever was spent).
    let most = 0;
    for (let m = 1; m <= 60; m++) {
      turn(at(m - 0.5), { ...ok(beat(at(m - 0.5))), began: at(m - 0.5) });
      w.calls.length = 0;
      turn(at(m), null, true);
      made += w.kinds().includes('merge') ? 1 : 0;
      if (w.kinds().some((k) => k === 'merge' || k === 'whole')) most = Math.max(most, M.spentIn(S.readRepo(REPO.slug, root), at(m)));
      S.writeMirror({ pid: process.pid, started_at: iso(T0), cycle_at: iso(at(m)), on: true }, root);
      for (const n of [1, 2, 3]) RD.prRead(REPO.slug, n, { root, now: at(m), mode: { mode: 'on' } });
      asked += S.readRequests(root).length;
    }
    return { most, asked, rechecks: made, prs: S.readPrs(REPO.slug, root).prs };
  };
  const usual = hour('ds2072-hour', null);
  t('DS-2072 AC4 an hour of rechecks stays inside the repo\'s default budget', [usual.most < 1250, usual.rechecks], [true, 54]);
  const small = hour('ds2072-small', 40);
  t('DS-2072 AC4 under a small budget the rechecks, and the reads asked for as a copy grew old, stop before they pass it', [small.most <= 40, small.rechecks < 54, small.asked > 0], [true, true, true]);
  t('DS-2072 AC4 a PR not rechecked counts current only where it is settled', ['1', '2', '3'].map((n) => small.prs[n].fetched_at === iso(at(59))), [false, false, true]);
}
{
  // Requests made as a copy grew old, with the hourly budget spent: an open PR's waits, one outside the open set is read.
  const { root, w } = setup('ds2072-aged-closed', [node(1)]);
  w.prs.push(node(9));
  for (const n of [1, 9]) S.writeRequest(REPO.slug, n, { at: iso(sec(5)), why: 'old', aged: true }, root);
  M.serve({ repos: [REPO], root, now: sec(6), run: w.run, log, rand: () => 0.5, repoPoints: 1 });
  t('DS-2072 AC4 the budget spent holds an old copy\'s request for an open PR alone', [w.calls, S.readRequests(root).map((q) => q.number)], [[{ kind: 'whole', numbers: [9] }], [1]]);
}

// ---- DS-2111 AC8, AC9: every copy stays fresh in a repo of many PRs with failed checks --------------------
// GitHub's counts of a head's check runs by state, beside its contexts.
const counted = (p) => {
  const c = p.commits.nodes[0].commit.statusCheckRollup.contexts, by = {};
  for (const n of c.nodes) { const s = n.status === 'COMPLETED' ? n.conclusion : n.status; by[s] = (by[s] ?? 0) + 1; }
  c.checkRunCountsByState = ['SUCCESS', 'FAILURE', 'QUEUED', 'IN_PROGRESS'].map((state) => ({ state, count: by[state] ?? 0 }));
  c.statusContextCountsByState = [{ state: 'SUCCESS', count: 0 }];
  return p;
};
{
  const failed = [run2('shard 1', 'COMPLETED', 'FAILURE'), run2('lint', 'COMPLETED', 'FAILURE')];
  const { root, w, turn } = setup('ds2111-counts', [counted(withRuns(node(1), 'FAILURE', ...failed)), counted(node(2, { head: 'shaB' }))]);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  w.calls.length = 0;
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  t('DS-2111 AC8 a PR with a failed check whose counts are unchanged has its checks read no more', w.calls, [{ kind: 'merge', numbers: [1, 2] }]);
  t('DS-2111 AC8 and counts current', S.readPrs(REPO.slug, root).prs[1].fetched_at, iso(at(1.3)));
  w.prs[0] = counted(withRuns(node(1), 'FAILURE', run2('shard 1', 'QUEUED', null), failed[1]));
  w.calls.length = 0;
  turn(at(3), null, true);
  t('DS-2111 AC8 one of them run again, the rollup still FAILURE, moves the counts, so its checks are read',
    [w.calls, S.readPrs(REPO.slug, root).prs[1].value.checks.contexts.map((c) => c.status)], [[{ kind: 'merge', numbers: [1, 2] }, { kind: 'checks', numbers: [1] }], ['QUEUED', 'COMPLETED']]);
}
{
  // Between cycles, a queue read that answers marks the copies current again, never past the last recheck,
  // and never one it left.
  const { root, w, ev, turn } = setup('ds2111-remark', [node(1), node(2, { head: 'shaB' })]);
  const fetched = () => Object.values(S.readPrs(REPO.slug, root).prs).map((p) => p.fetched_at);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  turn(sec(110), { ...ok(), began: sec(90) });
  w.prs[1] = { ...w.prs[1], mergeStateStatus: 'UNKNOWN' };
  turn(at(2), null, true);
  t('DS-2111 AC8 a cycle marks the copies current as of 30s before the last queue read began', fetched(), [iso(sec(60)), iso(sec(60))]);
  turn(sec(130), { ...ok(), began: sec(110) });
  t('DS-2111 AC8 the next queue read moves that on, bar a PR the recheck left', fetched(), [iso(sec(80)), iso(sec(60))]);
  turn(sec(170), { ...ok(), began: sec(165) });
  t('DS-2111 AC8 and never past the recheck', fetched(), [iso(at(2)), iso(sec(60))]);
  turn(sec(175), { ok: false, error: 'no answer' });
  t('DS-2111 AC8 a failed queue read ends it until the next recheck', [ev.rechecked, fetched()], [null, [iso(at(2)), iso(sec(60))]]);
}
{
  // The daemon for 75 minutes on a repo as studia-web was on 2026-12-29: 169 open PRs, 161 with a failed
  // check, 6 with one queued, most BLOCKED, and nothing changing. GitHub answers a query for the checks of more than 25
  // of them 504 after 10 seconds; any other read takes a second, or three where it reads checks. The queue
  // answers empty after 20 seconds, or at once with the heartbeat it is sent every 5 minutes.
  const root = join(T, 'ds2111-large');
  const prs = Array.from({ length: 169 }, (_, i) => counted(withRuns({ ...node(i + 1), mergeStateStatus: i < 115 ? 'BLOCKED' : i < 153 ? 'DIRTY' : 'CLEAN' }, i < 161 ? 'FAILURE' : 'SUCCESS',
    run2('a', 'COMPLETED', 'SUCCESS'), run2('b', 'COMPLETED', i < 161 ? 'FAILURE' : 'SUCCESS'), ...(i < 6 ? [run2('c', 'QUEUED', null)] : []))));
  const SLOW = 25, START = T0;
  let now = START, oldest = 0, spent = [], refused = 0;
  const sample = () => {
    if (now < START + 10 * 60000) return;
    for (const p of Object.values(S.readPrs(REPO.slug, root)?.prs ?? {})) oldest = Math.max(oldest, now - Date.parse(p.fetched_at));
  };
  const answer = (body, cost) => {
    spent.push([now, cost]);
    return { status: 0, stdout: `HTTP/2.0 200 OK\r\nX-Ratelimit-Limit: 5400\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: graphql\r\n\r\n${JSON.stringify({ data: { rateLimit: { cost }, ...body } })}`, stderr: '' };
  };
  const run = (args) => {
    const query = args.find((a) => a.startsWith('query='))?.slice(6);
    if (!query) { now += 1000; return { status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: "v1"\r\nX-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 4000\r\nX-Ratelimit-Reset: 2000000000\r\nX-Ratelimit-Resource: core\r\n\r\n169`, stderr: '' }; }
    const named = [...query.matchAll(/pr(\d+): pullRequest/g)].map((m) => Number(m[1]));
    const size = named.length || Number(/pullRequests\([^)]*first: (\d+)/.exec(query)[1]);
    const heavy = query.includes('totalCount'), connections = query.includes('reviewThreads') ? 5 : query.includes('contexts(') ? 2 : 1;
    now += heavy && size > SLOW ? 10000 : heavy ? 3000 : 1000;
    sample();
    if (heavy && size > SLOW) { refused++; return { status: 1, stdout: 'HTTP/2.0 504 Gateway Timeout\r\n\r\n<html>', stderr: 'HTTP 504' }; }
    const cost = Math.max(1, Math.ceil((connections * size) / 100));
    if (named.length) return answer({ repository: Object.fromEntries(named.map((n) => [`pr${n}`, prs[n - 1]])) }, cost);
    const from = Number(args.find((a) => a.startsWith('after='))?.slice(7) ?? 0), more = from + size < prs.length;
    return answer({ repository: { pullRequests: { pageInfo: { hasNextPage: more, endCursor: more ? `c${from + size}` : null }, nodes: prs.slice(from, from + size) } } }, cost);
  };
  let ends = null, reply = null, nextBeat = START;
  const queue = () => new Promise((resolve) => { ends = Math.min(now + 20000, Math.max(now, nextBeat)); reply = resolve; });
  const sleep = async (ms, _since, also) => {
    const wake = now + ms;
    if (ends != null && ends <= wake) {
      now = Math.max(now, ends); ends = null;
      const due = now >= nextBeat;
      if (due) nextBeat += 5 * 60000;
      reply(due ? ok(beat(now)) : ok());
      await also;
    } else now = wake;
    sample();
  };
  await M.daemon({ root, log: () => {}, run, rand: () => 0.5, clock: () => now, sleep, on: () => true, reserve: () => 0, repoPoints: () => null, assignee: () => null,
    relay: () => V.relayOf('https://sqs.eu-west-2.amazonaws.com/123456789012/q'), queue, defaultBranch: () => 'main', repos: () => [REPO], commit: () => (now < START + 75 * 60000 ? 'c1' : 'c2') });
  t('DS-2111 AC8 after ten minutes on relay events, no copy is ever over 120 seconds old', [oldest > 0, oldest <= 120000], [true, true]);
  const hour = spent.filter(([ms]) => ms >= START + 10 * 60000 && ms < START + 70 * 60000).reduce((s, [, c]) => s + c, 0);
  t('DS-2111 AC9 an hour of those reads stays inside the repo\'s hourly budget', [hour > 0, hour <= Math.floor(5400 * M.REPO_POINTS_SHARE)], [true, true]);
  t('DS-2111 AC8 a query GitHub times out is asked again smaller, not every cycle', [refused > 0, refused < 20], [true, true]);
  console.log(`     (the oldest copy was ${Math.round(oldest / 1000)}s, the hour cost ${hour} points, ${refused} queries timed out)`);
}

// ---- AC6: the queue back after a gap reconciles every repo before its hints are handled ---------------------
{
  const { w, ev, turn } = setup('ac6');
  turn(at(1), { ok: false, error: 'Unable to locate credentials' });
  t('AC6 a failed queue read puts the mirror on polling', turn(at(1.1), null, true).mode, 'polling');
  t('AC6 and is read again a minute later', ev.queue.retry_at, at(1) + V.RETRY_MS);
  w.calls.length = 0;
  const r = turn(at(5), ok(beat(at(5)), hint('pull_request', 'synchronize', { prs: [1] })));
  t('AC6 the read that answers after the gap reconciles every repo first', r.reconciled, { repos: 1, changed: 0 });
  t('AC6 the snapshot comes before the hint\'s read', w.kinds(), ['list', 'snapshot', 'whole']);
  t('AC6 the reconcile is logged', logs.some((l) => /the relay queue answers again \(unread since .*\), so every repo is reconciled/.test(l)), true);
}
// A repo the reconnect's reconcile cannot read yet (here, backing off) keeps its reconcile due, and its
// hints wait for it.
{
  const { root, w, ev, turn } = setup('ac6-held');
  turn(at(1), { ok: false, error: 'Unable to locate credentials' });
  turn(at(1.1), null, true);
  S.writeRepo(REPO.slug, { ...S.readRepo(REPO.slug, root), backoff_until: iso(at(7)) }, root);
  w.calls.length = 0;
  const r = turn(at(5), ok(beat(at(5)), hint('pull_request', 'synchronize', { prs: [1] })));
  t('AC6 a repo backing off is not reconciled, and its hint is not read', [r.reconciled, w.kinds()], [{ repos: 0, changed: 0 }, ['list', 'merge']]);
  t('AC6 its reconcile stays due, and the hint waits', [[...ev.reconcile_due], ev.pending.size, V.nextDue(ev)], [[REPO.slug], 1, Infinity]);
  t('AC6 the wait is logged', logs.some((l) => /acme__widgets could not be reconciled yet, so its hints wait/.test(l)), true);
  turn(at(6), null, true);
  t('AC6 a cycle still in the back-off reads no PR, and the hint still waits', [w.kinds().includes('whole'), ev.pending.size], [false, 1]);
  w.calls.length = 0;
  turn(at(8), null, true);
  t('AC6 once the repo is reconciled its hint is read, after the snapshot', [w.kinds(), ev.reconcile_due.size, ev.pending.size], [['list', 'snapshot', 'whole'], 0, 0]);
}

// ---- AC7: an hour on events reconciles every 10 minutes and counts what the events missed ----------------
{
  const { w, ev, turn } = setup('ac7');
  const reconciledAt = [];
  let missedBy21 = null;
  for (let m = 1; m <= 60; m++) {
    if (m % 5 === 0 || m === 1) turn(at(m - 0.5), ok(beat(at(m - 0.5))));
    // Reviews the events missed that leave each PR's updatedAt as it was, which no recheck reads.
    if (m === 15) w.prs[1] = node(2, { head: 'shaB', reviews: [{ id: 'R8', author: { login: 'rev' }, body: 'hm', state: 'COMMENTED', submittedAt: '2026-12-16T10:15:00Z', commit: { oid: 'shaB' } }] });
    if (m === 12) w.prs[2] = node(3, { head: 'shaB', reviews: [{ id: 'R9', author: { login: 'rev' }, body: 'hm', state: 'COMMENTED', submittedAt: '2026-12-16T10:12:00Z', commit: { oid: 'shaB' } }] });
    const r = turn(at(m), null, true);
    if (r.reconciled) reconciledAt.push(m);
    if (m === 21) missedBy21 = V.summary(ev, at(21)).missed_last_hour;
  }
  t('AC7 an hour on events reconciles every 10 minutes', reconciledAt, [1, 11, 21, 31, 41, 51]);
  t('AC7 a reconcile reads every PR whole, so a missed change that leaves updatedAt is counted at the next one', missedBy21, 2);
  t('AC7 the reconciles count the changes the events missed', V.summary(ev, at(60)).missed_last_hour, 2);
  t('AC7 each reconcile logs its count', logs.filter((l) => /^reconciled 1 repo: \d+ changes? the relay events missed$/.test(l)).length, 6);
  t('AC7 no hint read anything', w.kinds().filter((k) => k === 'reviews' || k === 'checks').length, 0);
}

// ---- a hinted read that did not happen leaves the PR unread until a read or a snapshot reads it -----------
{
  const { root, w, ev, turn } = setup('unread');
  const unread = (n) => V.unreadFor(ev, REPO.slug, n, S.readPrs(REPO.slug, root).prs[n]);
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  w.fail = true;
  turn(at(1.2), ok(hint('pull_request_review_thread', 'resolved', { prs: [1] }), hint('pull_request_review', 'submitted', { prs: [2] })));
  t('a failed hint read leaves the PR unread', [unread(1), unread(2), unread(3)], [true, true, false]);
  w.fail = false;
  w.calls.length = 0;
  turn(at(1.25), ok(hint('check_run', 'completed', { head_sha: 'shaB', prs: [3] })));
  turn(at(1.4));
  t('a part read of another PR leaves the marks', [unread(1), unread(2), unread(3)], [true, true, false]);
  t('a part hint for a PR left unread reads it whole, not in part', (() => { w.calls.length = 0; turn(at(1.45), ok(hint('pull_request_review', 'submitted', { prs: [1] }))); return [w.calls, unread(1)]; })(),
    [[{ kind: 'whole', numbers: [1] }], false]);
  w.fail = true;
  turn(at(1.5), ok(hint('pull_request_review', 'submitted', { prs: [1] })));
  w.fail = false;
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  const prs = S.readPrs(REPO.slug, root).prs;
  t('an events cycle does not count it current, and keeps a hint\'s newer read', [prs[1].fetched_at, prs[3].fetched_at], [iso(at(1.45)), iso(at(1.4))]);
  S.writeRequest(REPO.slug, 2, { at: iso(at(2.6)), why: 'test' }, root);
  M.serve({ repos: [REPO], root, now: at(2.7), run: w.run, log, rand: () => 0.5, cycleAt: at(2) });
  turn(at(3), null, true);
  t('a whole read on request counts it read, and its mark goes', [unread(2), ev.unread.get(REPO.slug)?.prs.has(2)], [false, false]);
  w.calls.length = 0;
  turn(at(11), null, true);
  t('a reconcile does not keep an unread PR as stored: it reads every PR whole', [w.calls.filter((c) => c.kind === 'snapshot').map((c) => c.light), unread(1), ev.unread.size], [[false], false, 0]);
  w.fail = true;
  turn(at(11.2), ok(hint('pull_request', 'synchronize', { prs: [3] })));
  t('a whole hint read that fails marks it', unread(3), true);
  w.fail = false;
  turn(at(11.3), ok(hint('pull_request', 'synchronize', { prs: [3] })));
  t('a whole hint read that answers counts it read', unread(3), false);
}
// Two part reads of one PR in one turn: the check part answering does not cancel the review part failing,
// and the PR keeps the freshness it had.
{
  const { root, w, ev, turn } = setup('unread-parts');
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  w.failKinds.add('reviews');
  turn(at(1.1), ok(hint('check_run', 'completed', { head_sha: 'shaB', prs: [2] })));
  turn(at(1.2), ok(hint('pull_request_review', 'submitted', { prs: [2] })));
  t('both parts are read in one turn', w.kinds().filter((k) => k !== 'list' && k !== 'snapshot'), ['reviews', 'checks']);
  const p = S.readPrs(REPO.slug, root).prs[2];
  t('a failed part read keeps its mark though another part answered', V.unreadFor(ev, REPO.slug, 2, p), true);
  t('and the PR is not stamped fresh by the part that answered', [p.fetched_at, p.source], [iso(at(1)), 'snapshot']);
}
// A PR left unread is not stamped current by a polling cycle's unchanged list.
{
  const { root, w } = setup('unread-304');
  S.writeRepo(REPO.slug, { ...S.readRepo(REPO.slug, root), backoff_until: iso(at(30)) }, root);
  w.list304 = true;
  M.cycle({ repos: [REPO], root, now: at(2), run: w.run, log, rand: () => 0.5, startedAt: iso(T0), unread: (slug, n) => String(n) === '1' });
  const prs = S.readPrs(REPO.slug, root).prs;
  t('an unchanged list stamps the stored PRs current, but not one left unread', [prs[1].fetched_at, prs[2].fetched_at, prs[2].source], [iso(T0), iso(at(2)), 'list 304']);
}
// A close hint whose store write fails leaves the PR open on disk, so it is marked unread.
{
  const { root, ev, turn } = setup('unread-close');
  turn(at(0.5), ok(beat(at(0.5))));
  turn(at(1), null, true);
  chmodSync(join(root, REPO.slug), 0o500);
  turn(at(1.1), ok(hint('pull_request', 'closed', { prs: [3], merged: false })));
  chmodSync(join(root, REPO.slug), 0o700);
  const p = S.readPrs(REPO.slug, root).prs[3];
  t('a close the store did not keep marks the PR unread', [!!p, V.unreadFor(ev, REPO.slug, 3, p)], [true, true]);
  turn(at(1.9), { ...ok(), began: at(1.8) });
  turn(at(2), null, true);
  t('so an events cycle does not stamp it current', S.readPrs(REPO.slug, root).prs[3].fetched_at, iso(at(1)));
}

// ---- the queue read through the aws CLI -------------------------------------------------------------------
{
  const relay = V.relayOf('https://sqs.eu-west-2.amazonaws.com/123456789012/desk-relay-mini', 'desk-relay');
  t('relayOf reads the region from the URL', relay, { url: 'https://sqs.eu-west-2.amazonaws.com/123456789012/desk-relay-mini', region: 'eu-west-2', profile: 'desk-relay' });
  t('relayOf: off, or unset, reads no queue', [V.relayOf('off'), V.relayOf(null)], [null, null]);
  const calls = [];
  const sns = (h) => JSON.stringify({ Type: 'Notification', Message: JSON.stringify(h) });
  const exec = async (args) => {
    calls.push(args);
    if (args[1] === 'receive-message') return { status: 0, stdout: JSON.stringify({ Messages: [{ Body: sns(beat(T0)), ReceiptHandle: 'h1' }, { Body: JSON.stringify(hint('pull_request', 'closed', { prs: [1] })), ReceiptHandle: 'h2' }, { Body: 'not json', ReceiptHandle: 'h3' }] }), stderr: '' };
    return { status: 0, stdout: '{}', stderr: '' };
  };
  const r = await V.readQueue(relay, { exec });
  t('readQueue takes a hint from an SNS envelope or a raw message', r.hints.map((h) => h.event), ['heartbeat', 'pull_request']);
  t('readQueue counts a message that is no hint', r.unread, 1);
  t('readQueue long-polls as the profile, in the queue\'s region', calls[0], ['sqs', 'receive-message', '--queue-url', relay.url, '--max-number-of-messages', '10', '--wait-time-seconds', '20', '--region', 'eu-west-2', '--profile', 'desk-relay', '--output', 'json']);
  t('readQueue deletes every message it read', JSON.parse(calls[1][calls[1].indexOf('--entries') + 1]).map((e) => e.ReceiptHandle), ['h1', 'h2', 'h3']);
  t('readQueue: a failed read is no hints', await V.readQueue(relay, { exec: async () => ({ status: 255, stdout: '', stderr: 'Error when retrieving credentials from custom-process' }) }),
    { ok: false, error: 'Error when retrieving credentials from custom-process' });
  t('readQueue: an empty long poll is no hints', await V.readQueue(relay, { exec: async () => ({ status: 0, stdout: '', stderr: '' }) }), { ok: true, hints: [], unread: 0 });
  t('the queue row takes an SQS URL or off', [benchSettingError(RELAY_QUEUE_KEY, relay.url), benchSettingError(RELAY_QUEUE_KEY, 'off'), /want this computer's SQS queue URL/.test(benchSettingError(RELAY_QUEUE_KEY, 'https://example.com/q') ?? '')], [null, null, true]);
}

// ---- the daemon reads the queue between cycles and applies its hints ---------------------------------------
{
  const root = join(T, 'daemon');
  const w = github([node(1), node(2, { head: 'shaB' })]);
  let now = T0, turns = 0, reads = 0;
  const queue = async () => (reads++ === 0 ? ok(beat(now), hint('pull_request_review', 'submitted', { prs: [1] })) : ok());
  const code = await M.daemon({ root, log, run: w.run, rand: () => 0.5, clock: () => now, sleep: async (ms) => { now += ms; },
    on: () => true, reserve: () => 0, repoPoints: () => null, relay: () => V.relayOf('https://sqs.eu-west-2.amazonaws.com/123456789012/q'), queue,
    defaultBranch: () => 'main', repos: () => [REPO], commit: () => (turns++ < 6 ? 'c1' : 'c2') });
  t('daemon: exits 0 once desk moves', code, 0);
  t('daemon: the queue was read', reads > 0, true);
  t('daemon: the review hint read that PR\'s reviews', w.calls.some((c) => c.kind === 'reviews' && c.numbers.join() === '1'), true);
  t('daemon: mirror.json names the relay mode', S.readMirror(root).events?.mode, 'events');
}
{
  // A queue read that answers during a nap, as the queue row turns off at the next cycle, is dropped and
  // the daemon naps on: every pass but the last sleeps.
  const root = join(T, 'daemon-off');
  const w = github([node(1)]);
  let now = T0, passes = 0, sleeps = 0, relays = 0;
  const code = await M.daemon({ root, log, run: w.run, rand: () => 0.5, clock: () => now,
    sleep: async (ms, since, also) => { sleeps++; now += Math.max(ms, S.CYCLE_MS); if (also) await also; },
    on: () => true, reserve: () => 0, repoPoints: () => null, relay: () => (relays++ === 0 ? V.relayOf('https://sqs.eu-west-2.amazonaws.com/123456789012/q') : null),
    queue: async () => ok(beat(now)), defaultBranch: () => 'main', repos: () => [REPO], commit: () => (passes++ < 6 ? 'c1' : 'c2') });
  t('daemon: a read left as the queue row turns off is dropped, and every pass naps', [code, sleeps], [0, passes - 2]);
}

if (fails) { console.log(`${fails} check(s) did not pass`); process.exit(1); }
console.log('all passed');
