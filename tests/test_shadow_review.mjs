// suite: shadow review (the first cloud verdicts the pass takes are reviewed locally too, logged side by side, a missed P0/P1 holds the merge)
// layer: L1
// covers: desk/bin/shadow-review.mjs desk/bin/ticket-ledger.mjs desk/bin/review-threads.mjs desk/bin/pass.mjs
// runShadows() runs on a scratch HOME with a stub review worker: its spawn, end, review body, PR read,
// post and ledger write are functions the test supplies. No process starts.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('shadow-review-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const S = await import('../desk/bin/shadow-review.mjs');
const { readVerdict } = await import('../desk/bin/review-threads.mjs');

const SLUG = 'o-r';
const CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const sha = (n) => String(n).padStart(40, '0').replace(/[^0-9a-f]/g, 'a');
// A posted desk-review body at `head`, its counts in the marker and its findings under their headings.
const body = (head, { p0 = [], p1 = [], p2 = [] } = {}) => [
  '<!-- desk-review:local -->',
  `<!-- desk-review:verdict v=1 sha=${head} p0=${p0.length} p1=${p1.length} p2=${p2.length} deferred=0 gaps=0 unrefuted=0 partial=0 vendor=claude round=1 -->`,
  `**desk-review, round 1: ${p0.length + p1.length + p2.length ? 'not clean' : 'No P0, P1 or P2 findings'} at \`${head.slice(0, 7)}\`**`, '',
  ...[['P0', p0], ['P1', p1], ['P2', p2]].flatMap(([s, list]) => (list.length ? [`### ${s} (${list.length})`, ...list.map((f) => `- ${f}`), ''] : [])),
].join('\n');
const MIN = 60_000;
const NOW = Date.parse('2026-11-28T12:00:00Z');

// A world of stubs: each PR's local review body, its PR state, and what was posted and logged.
function world({ local = {}, pr = {} } = {}) {
  const w = { spawned: [], posted: [], logged: [], cleaned: [], endedKeys: new Set(), ledgerOk: true };
  w.deps = {
    slug: SLUG, repo: 'o/r',
    spawn: ({ key, item, task, out }) => { w.spawned.push({ key, pr: item.pr, task, out }); return { session: `sid-${item.pr}`, worktree: `/wt/${key}`, state: '/state' }; },
    outFile: (item) => `/state/reviews/${item.key}/shadow-review.md`,
    ended: (item) => (w.endedKeys.has(item.pr) ? { at: new Date(NOW).toISOString() } : null),
    body: (item) => local[item.pr] ?? null,
    prHead: (n) => pr[n] ?? { state: 'OPEN', head: sha(n) },
    post: (item, text) => { w.posted.push({ pr: item.pr, text }); return { ok: true }; },
    ledger: (item, rec) => { if (!w.ledgerOk) return false; w.logged.push({ ticket: item.ticket, pr: item.pr, head: item.head, ...rec }); return true; },
    cleanup: (item) => w.cleaned.push(item.key),
  };
  return w;
}
const file = S.shadowFile(SLUG);

// Findings: what a body lists, and what the local review had that the cloud one missed.
{
  const cloud = S.reviewSide(body(sha(1), { p1: ['`src/a.ts:10` — off by one'], p2: ['src/b.ts:4 naming'] }), sha(1));
  t('issue-1557 a review body\'s findings are read with their file:line', cloud.findings.map((f) => [f.sev, f.at]), [['P1', 'src/a.ts:10'], ['P2', 'src/b.ts:4']]);
  t('issue-1557 a body whose verdict is at another head is none', S.reviewSide(body(sha(1)), sha(2)), null);
  const local = S.reviewSide(body(sha(1), { p0: ['src/c.ts:7 drops the write'], p1: ['src/a.ts:12 off by one'], p2: ['src/b.ts:40 naming'] }), sha(1));
  t('issue-1557 a local finding near a cloud one in the same file is not missed; others are', S.missedBy(local, cloud).map((f) => f.at), ['src/c.ts:7', 'src/b.ts:40']);
  t('issue-1557 only a missed P0 or P1 holds', S.blocking(S.missedBy(local, cloud)).map((f) => f.sev), ['P0']);
}

// AC1: the first 10 cloud PRs are enrolled, one shadow review runs at a time, each in the background.
{
  for (let n = 1; n <= 11; n++) S.enroll(file, { ticket: `issue-${n}`, pr: n, head: sha(n), base: 'main', body: body(sha(n), { p1: n === 3 ? ['src/a.ts:10 off by one'] : [] }), now: NOW + n * MIN });
  const q = JSON.parse(readFileSync(file, 'utf8'));
  t('issue-1557 AC1 only the first 10 cloud PRs are enrolled', Object.keys(q.items).length, 10);
  t('issue-1557 AC1 an 11th cloud PR is not wanted', S.wanted(file, 'issue-11', 11), false);
  t('issue-1557 a PR enrolled already is not enrolled again', S.enroll(file, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)) }), null);
  t('issue-1557 a body with no verdict at the head enrolls nothing', S.enroll(S.shadowFile('other'), { ticket: 'issue-1', pr: 1, head: sha(1), body: 'LGTM' }), null);
  t('issue-1557 AC1 the cloud review\'s findings are kept with the item', q.items['issue-3#3'].cloud.findings.map((f) => f.at), ['src/a.ts:10']);
}

const local = {};
for (let n = 1; n <= 10; n++) local[n] = body(sha(n));
// PR 3: the cloud review had the P1 at src/a.ts:10; the local review has it too, and a P1 the cloud missed.
local[3] = body(sha(3), { p1: ['src/a.ts:11 off by one', 'src/auth.ts:42 the token is never checked'], p2: ['src/x.ts:1 naming'] });
// PR 5: a P0 the cloud missed, but the PR has merged since.
local[5] = body(sha(5), { p0: ['src/db.ts:9 drops the write'] });
// PR 7: its worker wrote no body.
delete local[7];
const w = world({ local, pr: { 5: { state: 'MERGED', head: sha(5) } } });

{
  const r = await S.runShadows({ ...w.deps, now: NOW + 20 * MIN });
  t('issue-1557 AC1 the oldest queued PR\'s local review starts, at its cloud verdict\'s head', w.spawned.map((s) => [s.key, s.pr]), [['shadow.issue-1', 1]]);
  t('issue-1557 AC1 its task reviews that head against the PR\'s base, posts nothing, and writes its body where the pass reads it', [w.spawned[0].task.includes(`origin/main...${sha(1)}`), w.spawned[0].task.includes('Post nothing anywhere'), w.spawned[0].task.includes(w.spawned[0].out)], [true, true, true]);
  t('issue-1557 the pass reports it', r.line, `shadow reviews: issue-1 PR #1 local review started at ${sha(1).slice(0, 12)}`);
  await S.runShadows({ ...w.deps, now: NOW + 21 * MIN });
  t('issue-1557 one shadow review runs at a time per repo', w.spawned.length, 1);
  t('issue-1557 a running shadow review counts as a worker', S.shadowsRunning(SLUG), 1);
  t('issue-1557 for the person-use floor it counts only for the batch whose state folder spawned it', [S.shadowsRunning(SLUG, '/state'), S.shadowsRunning(SLUG, '/other-batch')], [1, 0]);
  t('issue-1557 no room: none starts', (await S.runShadows({ ...w.deps, room: () => 'no room' })).started.length, 0);
}

// Drive every review to its end, one pass each.
const passes = [];
for (let n = 1; n <= 10; n++) {
  w.endedKeys.add(n);
  passes.push(await S.runShadows({ ...w.deps, now: NOW + (30 + n) * MIN }));
}
{
  const at3 = w.logged.find((l) => l.pr === 3);
  t('issue-1557 AC1 each PR is logged to the ticket ledger once, both reviews side by side', w.logged.map((l) => l.pr), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  t('issue-1557 AC1 the log holds the cloud and the local findings, and what the cloud missed', [at3.cloud.findings.map((f) => f.at), at3.local.findings.map((f) => f.at), at3.missed.map((f) => [f.sev, f.at])],
    [['src/a.ts:10'], ['src/a.ts:11', 'src/auth.ts:42', 'src/x.ts:1'], [['P1', 'src/auth.ts:42'], ['P2', 'src/x.ts:1']]]);
  t('issue-1557 a worker that wrote no body is logged with no local side', w.logged.find((l) => l.pr === 7).local, null);
  t('issue-1557 each ended worktree is cleaned up', w.cleaned.length, 10);
  // AC3: the missed P1 is posted as the local review at the head, which holds the merge.
  t('issue-1557 AC3 a missed P1 on an open PR at that head posts the local review: the merge is held', w.posted.map((p) => p.pr), [3]);
  const posted = w.posted[0].text;
  t('issue-1557 AC3 the posted review names the missed finding, by its file first', posted.includes('- src/auth.ts:42 (P1)'), true);
  const payload = (reviews) => ({ data: { repository: { pullRequest: { headRefOid: sha(3), reviews: { nodes: reviews } } } } });
  const cloudOnly = payload([{ author: { login: 'ben' }, body: body(sha(3), {}), commit: { oid: sha(3) } }]);
  const withLocal = payload([{ author: { login: 'ben' }, body: body(sha(3), {}), commit: { oid: sha(3) } }, { author: { login: 'ben' }, body: posted, commit: { oid: sha(3) } }]);
  t('issue-1557 AC3 the head read clean on the cloud verdict alone', readVerdict(cloudOnly, { handle: 'ben', clean: CLEAN }).clean, true);
  t('issue-1557 AC3 with the local review posted the head is not clean, so the merge driver holds it until a new head reads clean', readVerdict(withLocal, { handle: 'ben', clean: CLEAN }).clean, false);
  const at5 = JSON.parse(readFileSync(file, 'utf8')).items['issue-5#5'];
  t('issue-1557 AC3 a missed P0 on a PR merged since is logged, not posted, and says why', [w.posted.some((p) => p.pr === 5), at5.hold], [false, { posted: false, why: 'PR #5 is merged' }]);
  t('issue-1557 the pass reports the hold', passes[2].line.includes('issue-3 PR #3 logged (the cloud review missed 2; merge held)'), true);
}

// AC2: once 10 are logged, the summary prints, once, by severity.
{
  const last = passes.at(-1);
  t('issue-1557 AC2 no summary before the 10th is logged', passes.slice(0, -1).every((p) => p.summary == null), true);
  t('issue-1557 AC2 after the 10th, the summary prints what the local review had that the cloud one missed, by severity', last.summary.slice(0, 2), [
    'shadow trial of cloud verdicts: 10 PR(s) reviewed locally at the cloud verdict\'s head (1 with no local review body)',
    'findings the local review had that the cloud review missed: P0 1, P1 1, P2 1',
  ]);
  t('issue-1557 AC2 and lists each by PR', last.summary.filter((l) => l.startsWith('  ')), ['  P0 issue-5 PR #5: src/db.ts:9 drops the write', '  P1 issue-3 PR #3: src/auth.ts:42 the token is never checked', '  P2 issue-3 PR #3: src/x.ts:1 naming']);
  t('issue-1557 AC2 the summary prints once', (await S.runShadows({ ...w.deps, now: NOW + 60 * MIN })).summary, null);
  t('issue-1557 a full trial enrolls no more', S.enroll(file, { ticket: 'issue-12', pr: 12, head: sha(12), body: body(sha(12)) }), null);
}

// A ledger that has not named the batch yet: the review waits a pass, nothing posted or cleaned.
{
  const f2 = S.shadowFile('wait-repo');
  S.enroll(f2, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)), now: NOW });
  const v = world({ local: { 1: body(sha(1), { p1: ['src/z.ts:1 bad'] }) } });
  v.deps.slug = 'wait-repo';
  await S.runShadows({ ...v.deps, now: NOW + MIN });
  v.endedKeys.add(1); v.ledgerOk = false;
  const r = await S.runShadows({ ...v.deps, now: NOW + 2 * MIN });
  t('issue-1557 a review the ledger cannot log yet waits, posting nothing', [r.logged.length, v.posted.length, v.cleaned.length], [0, 0, 0]);
  v.ledgerOk = true;
  const r2 = await S.runShadows({ ...v.deps, now: NOW + 3 * MIN });
  t('issue-1557 and is logged and held on a later pass', [r2.logged.length, v.posted.length], [1, 1]);
}

// A spawn that keeps failing gives its place to the next cloud PR.
{
  const f3 = S.shadowFile('fail-repo');
  S.enroll(f3, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)), now: NOW });
  const v = world();
  v.deps.slug = 'fail-repo';
  v.deps.spawn = () => ({ error: 'preflight failed' });
  for (let i = 0; i < S.SPAWN_TRIES; i++) await S.runShadows({ ...v.deps, now: NOW + (i + 1) * MIN });
  t('issue-1557 a spawn failed SPAWN_TRIES times is left failed', JSON.parse(readFileSync(f3, 'utf8')).items['issue-1#1'].state, 'failed');
  t('issue-1557 and frees its place in the trial', S.wanted(f3, 'issue-2', 2), true);
  t('issue-1557 a missing state file runs nothing', (await S.runShadows({ ...world().deps, slug: 'none-repo' })).line, null);
  t('issue-1557 nothing is written for a repo with no enrolled PR', existsSync(S.shadowFile('none-repo')), false);
}

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
