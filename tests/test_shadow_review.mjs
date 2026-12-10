// suite: shadow review (every cloud verdict the pass takes is reviewed locally too, logged side by side, a missed P0/P1 holds the merge)
// layer: L1
// covers: desk/bin/shadow-review.mjs desk/bin/ticket-ledger.mjs desk/bin/review-threads.mjs desk/bin/pass.mjs desk/bin/spawn-order.mjs
// runShadows() runs on a scratch HOME with a stub review worker: its spawn, end, review body, PR read,
// post and ledger write are functions the test supplies. No process starts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };
const T = scratch('shadow-review-');
for (const k of Object.keys(process.env)) if (/^(DESK_|AUTOPILOT_)/.test(k)) delete process.env[k];
Object.assign(process.env, { HOME: join(T, 'home'), DESK_HOME: join(T, 'deskhome'), DESK_CONFIG_ROOT: join(T, 'config'), DESK_MACHINE: join(T, 'none.md') });
mkdirSync(join(T, 'home'), { recursive: true });

const S = await import('../desk/bin/shadow-review.mjs');
const L = await import('../desk/bin/ticket-ledger.mjs');
const { readVerdict } = await import('../desk/bin/review-threads.mjs');
const { shadowFirstSlots, shadowFirstLine } = await import('../desk/bin/spawn-order.mjs');

const SLUG = 'o-r';
const CLEAN = 'p0=0 p1=0 p2=0 deferred=0 gaps=0 unrefuted=0 partial=0';
const sha = (n) => String(n).padStart(40, '0').replace(/[^0-9a-f]/g, 'a');
// A posted desk-review body at `head`, its counts in the marker and its findings under their headings.
const body = (head, { p0 = [], p1 = [], p2 = [], vendor = 'same-vendor' } = {}) => [
  '<!-- desk-review:local -->',
  `<!-- desk-review:verdict v=1 sha=${head} p0=${p0.length} p1=${p1.length} p2=${p2.length} deferred=0 gaps=0 unrefuted=0 partial=0 vendor=${vendor} round=1 -->`,
  `**desk-review, round 1: ${p0.length + p1.length + p2.length ? 'not clean' : 'No P0, P1 or P2 findings'} at \`${head.slice(0, 7)}\`**`, '',
  ...[['P0', p0], ['P1', p1], ['P2', p2]].flatMap(([s, list]) => (list.length ? [`### ${s} (${list.length})`, ...list.map((f) => `- ${f}`), ''] : [])),
].join('\n');
const MIN = 60_000;
const NOW = Date.parse('2026-11-28T12:00:00Z');

// A world of stubs: each PR's local review body, its PR state, and what was posted and logged. With
// `ledgerAt`, a real ticket ledger there takes each log, and the trial's record is read back from it.
function world({ local = {}, pr = {}, ledgerAt = null } = {}) {
  const w = { spawned: [], posted: [], logged: [], holds: [], cleaned: [], endedKeys: new Set(), ledgerOk: true, postOk: true };
  const write = (type, item, data, id) => { if (ledgerAt) L.append(ledgerAt, [{ id, type, batch: 'B1', key: item.ticket, data }], { by: 'test' }); };
  w.deps = {
    slug: SLUG, repo: 'o/r',
    spawn: ({ key, item, task, out }) => { w.spawned.push({ key, pr: item.pr, task, out }); return { session: `sid-${item.pr}`, worktree: `/wt/${key}`, state: '/state' }; },
    outFile: (item) => `/state/reviews/${item.key}/shadow-review.md`,
    ended: (item) => (w.endedKeys.has(item.pr) ? { at: new Date(NOW).toISOString() } : null),
    body: (item) => local[item.pr] ?? null,
    prHead: (n) => pr[n] ?? { state: 'OPEN', head: sha(n) },
    post: (item, text) => { if (!w.postOk) return { ok: false, why: 'gh: 502' }; w.posted.push({ pr: item.pr, head: item.head, text }); return { ok: true }; },
    ledger: (item, rec) => {
      if (!w.ledgerOk) return false;
      w.logged.push({ ticket: item.ticket, pr: item.pr, head: item.head, ...rec });
      write('shadow_review', item, { pr: item.pr, head_sha: item.head, cloud: rec.cloud, local: rec.local, missed: rec.missed, round: rec.round }, `shadow_review:${item.ticket}:${item.pr}:${item.head}`);
      return true;
    },
    ledgerHold: (item, outcome, head) => { w.holds.push({ pr: item.pr, outcome, head }); write('shadow_hold', item, { pr: item.pr, head_sha: head, outcome }, `shadow_hold:${item.ticket}:${item.pr}:${head}:${outcome}`); return true; },
    readLedger: () => (ledgerAt ? S.trialFromLedger(ledgerAt) : null),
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

// AC1: cloud PRs are enrolled, one shadow review runs at a time, each in the background.
{
  for (let n = 1; n <= 10; n++) S.enroll(file, { ticket: `issue-${n}`, pr: n, head: sha(n), base: 'main', body: body(sha(n), { p1: n === 3 ? ['src/a.ts:10 off by one'] : [] }), now: NOW + n * MIN });
  const q = JSON.parse(readFileSync(file, 'utf8'));
  t('issue-1557 AC1 each cloud PR is enrolled', Object.keys(q.items).length, 10);
  t('issue-1981 AC2 an 11th cloud PR is still wanted', S.wanted(file, 'issue-11', 11), true);
  t('issue-1981 AC2 a cloud verdict that is cross-vendor already enrolls nothing', S.enroll(S.shadowFile('cross'), { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1), { vendor: 'codex-cross' }) }), null);
  t('issue-1981 AC2 the §3b row is on unset, and off only at off', [S.shadowOn(undefined), S.shadowOn('on'), S.shadowOn('OFF'), S.shadowOn(' off ')], [true, true, false, false]);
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
const LEDGER = scratch('shadow-ledger-');
const w = world({ local, pr: { 5: { state: 'MERGED', head: sha(5) } }, ledgerAt: LEDGER });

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
  t('issue-1557 AC3 a missed P0 on a PR merged since is logged, not posted, and says why', [w.posted.some((p) => p.pr === 5), at5.hold.active, at5.hold.why], [false, false, `PR #5 merged at ${sha(5).slice(0, 12)} before its shadow review was logged`]);
  t('issue-1557 AC3 a PR that merged with its missed P0 unheld is logged as a missed hold', w.holds, [{ pr: 5, outcome: 'missed', head: sha(5) }]);
  const items = JSON.parse(readFileSync(file, 'utf8')).items;
  t('issue-1557 AC3 a logged clean review holds no merge; the PR with a missed P1 stays held', [S.heldBy(items, 1), S.heldBy(items, 5), !!S.heldBy(items, 3)], [null, null, true]);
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
  t('issue-1557 AC2 and lists each by PR, then the missed hold', last.summary.filter((l) => l.startsWith('  ')), ['  P0 issue-5 PR #5: src/db.ts:9 drops the write', '  P1 issue-3 PR #3: src/auth.ts:42 the token is never checked', '  P2 issue-3 PR #3: src/x.ts:1 naming', `  missed hold issue-5 PR #5 merged at ${sha(5).slice(0, 12)}`]);
  t('issue-1557 AC2 the summary counts the merges held and the missed holds', last.summary.find((l) => l.startsWith('merges held')), 'merges held for a missed P0/P1: 2 PR(s), 0 lifted by a clean local review at a later head; missed holds (merged with it not held): 1');
  // The ledger is the record: with the file's logged items gone, the count and the summary still read 10.
  const trial = S.trialFromLedger(LEDGER);
  t('issue-1557 the count is read back from the ticket ledger, not the file', trial.reviews.length, 10);
  t('issue-1981 AC2 a PR the ledger logged is not taken again; a new one past 10 is', [S.wanted(S.shadowFile('empty-cache'), 'issue-1', 1, trial), S.wanted(S.shadowFile('empty-cache'), 'issue-12', 12, trial)], [false, true]);
  t('issue-1557 the summary is read back from the ticket ledger', S.summaryLines(trial).slice(0, 2), last.summary.slice(0, 2));
  t('issue-1557 AC2 the summary prints once', (await S.runShadows({ ...w.deps, now: NOW + 60 * MIN })).summary, null);
  // AC4: the 11th cloud PR still gets a shadow review, once the trial's 10 are logged.
  t('issue-1981 AC4 the 11th cloud PR is enrolled past the trial', S.enroll(file, { ticket: 'issue-11', pr: 11, head: sha(11), base: 'main', body: body(sha(11)), trial, now: NOW + 61 * MIN })?.state, 'queued');
  const r11 = await S.runShadows({ ...w.deps, now: NOW + 62 * MIN });
  t('issue-1981 AC4 and its local review starts', r11.started.map((i) => i.pr), [11]);
  t('issue-1981 AC4 and it holds the merge until logged', S.heldLabel(JSON.parse(readFileSync(file, 'utf8')).items, 11), 'held by shadow review (not logged yet)');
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

// The P0 of round 2: two sibling batches' passes on one repo never start the same queued review. The
// first claims it `starting` under the lock before it spawns; the second, in that window, sees it busy.
{
  const f = S.shadowFile('race-repo');
  S.enroll(f, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)), now: NOW });
  S.enroll(f, { ticket: 'issue-2', pr: 2, head: sha(2), body: body(sha(2)), now: NOW + MIN });
  const a = world(); a.deps.slug = 'race-repo';
  const b = world(); b.deps.slug = 'race-repo';
  let release;
  const gate = new Promise((r) => { release = r; });
  a.deps.spawn = async ({ key, item }) => { a.spawned.push({ key, pr: item.pr }); await gate; return { session: 'sid-a', worktree: `/wt/${key}`, state: '/state-a' }; };
  const first = S.runShadows({ ...a.deps, now: NOW + 2 * MIN });
  await new Promise((r) => setImmediate(r));
  const items = () => JSON.parse(readFileSync(f, 'utf8')).items;
  t('issue-1557 P0 the review being spawned is claimed starting under the lock', [items()['issue-1#1'].state, !!items()['issue-1#1'].starting_at], ['starting', true]);
  t('issue-1557 P0 a claimed start counts as a running worker', S.shadowsRunning('race-repo', null, NOW + 2 * MIN), 1);
  const second = await S.runShadows({ ...b.deps, now: NOW + 2 * MIN });
  t('issue-1557 P0 a sibling pass in that window starts nothing: not the same review, nor another', [b.spawned.length, second.started.length], [0, 0]);
  release();
  const r = await first;
  t('issue-1557 P0 the first pass records its worker, once', [r.started.map((i) => i.session), items()['issue-1#1'].state, items()['issue-1#1'].starting_at], [['sid-a'], 'running', undefined]);
  // A spawn that waits, or fails, puts the review back to queued for a later pass.
  const g = S.shadowFile('wait-claim');
  S.enroll(g, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)), now: NOW });
  const c = world(); c.deps.slug = 'wait-claim';
  c.deps.spawn = () => ({ wait: 'window_tight', why: 'usage pacing is holding spawns' });
  await S.runShadows({ ...c.deps, now: NOW + MIN });
  t('issue-1557 P0 a start that waits goes back to queued, untried', [JSON.parse(readFileSync(g, 'utf8')).items['issue-1#1'].state, JSON.parse(readFileSync(g, 'utf8')).items['issue-1#1'].tries], ['queued', 0]);
  c.deps.spawn = () => ({ error: 'preflight failed' });
  await S.runShadows({ ...c.deps, now: NOW + 2 * MIN });
  t('issue-1557 P0 a start that fails goes back to queued, a try spent', [JSON.parse(readFileSync(g, 'utf8')).items['issue-1#1'].state, JSON.parse(readFileSync(g, 'utf8')).items['issue-1#1'].tries], ['queued', 1]);
  // A start a crashed pass left part way is taken again once its retry window has passed.
  const h = S.shadowFile('stale-claim');
  S.enroll(h, { ticket: 'issue-1', pr: 1, head: sha(1), body: body(sha(1)), now: NOW });
  const d = world(); d.deps.slug = 'stale-claim';
  d.deps.spawn = () => new Promise(() => {});
  S.runShadows({ ...d.deps, now: NOW });
  await new Promise((r2) => setImmediate(r2));
  const e = world(); e.deps.slug = 'stale-claim';
  t('issue-1557 a start left part way blocks another within its window', (await S.runShadows({ ...e.deps, now: NOW + 30 * MIN })).started.length, 0);
  t('issue-1557 and is taken again past it', (await S.runShadows({ ...e.deps, now: NOW + 61 * MIN })).started.length, 1);
}

// AC3: the merge is held from the moment the review is queued until it is logged; a missed P1 keeps the
// hold until a local review at a later head is clean, a clean cloud verdict notwithstanding.
{
  const slug = 'hold-repo';
  const f = S.shadowFile(slug);
  const LD = scratch('shadow-hold-ledger-');
  const head2 = 'b'.repeat(40), head3 = 'c'.repeat(40);
  const prs = { 4: { state: 'OPEN', head: sha(4) } };
  const local = { 4: body(sha(4), { p1: ['src/pay.ts:8 charges twice'] }) };
  const v = world({ local, pr: prs, ledgerAt: LD });
  v.deps.slug = slug;
  v.deps.body = (item) => local[item.head] ?? (item.head === sha(4) ? local[4] : null);
  S.enroll(f, { ticket: 'issue-4', pr: 4, head: sha(4), body: body(sha(4)), now: NOW });
  const items = () => JSON.parse(readFileSync(f, 'utf8')).items;
  t('issue-1557 AC3 a queued shadow review holds the merge', S.heldBy(items(), 4), `its shadow review (issue-4: desk's local review beside its cloud verdict at ${sha(4).slice(0, 12)}) is not logged yet`);
  await S.runShadows({ ...v.deps, now: NOW + MIN });
  t('issue-1557 AC3 so does a running one', !!S.heldBy(items(), 4), true);
  t('issue-1557 a PR the trial does not have is not held', S.heldBy(items(), 99), null);
  v.endedKeys.add(4); v.postOk = false;
  const r1 = await S.runShadows({ ...v.deps, now: NOW + 2 * MIN });
  t('issue-1557 AC3 a missed P1 whose post failed still holds the merge, and says so', [!!S.heldBy(items(), 4), items()['issue-4#4'].hold.posted, r1.line.includes('merge held, review not posted')], [true, false, true]);
  await S.runShadows({ ...v.deps, now: NOW + 3 * MIN });
  t('issue-1557 a failed post is tried again each pass', v.posted.length, 0);
  v.postOk = true;
  await S.runShadows({ ...v.deps, now: NOW + 4 * MIN });
  t('issue-1557 until it posts', [v.posted.map((p) => p.head), items()['issue-4#4'].hold.posted], [[sha(4)], true]);
  await S.runShadows({ ...v.deps, now: NOW + 5 * MIN });
  t('issue-1557 and is posted once', v.posted.length, 1);
  // A fix try pushes head2, and the cloud verdict there is clean: the hold stays, and head2 is reviewed locally.
  prs[4] = { state: 'OPEN', head: head2 };
  v.endedKeys.delete(4);
  const r2 = await S.runShadows({ ...v.deps, now: NOW + 6 * MIN });
  t('issue-1557 AC3 a later head is queued for a local review and started, the hold standing', [items()['issue-4#4'].round, items()['issue-4#4'].head, items()['issue-4#4'].state, !!S.heldBy(items(), 4), v.spawned.at(-1).task.includes(head2)], [2, head2, 'running', true, true]);
  t('issue-1557 the pass reports it', r2.line.includes(`issue-4 PR #4 moved to ${head2.slice(0, 12)} under its shadow hold`), true);
  t('issue-1557 a later round does not count as another PR in the trial', S.trialFromLedger(LD).reviews.length, 1);
  // The local review at head2 still finds the P1: still held, posted there.
  local[head2] = body(head2, { p1: ['src/pay.ts:9 charges twice'] });
  v.endedKeys.add(4);
  const r3 = await S.runShadows({ ...v.deps, now: NOW + 7 * MIN });
  t('issue-1557 AC3 a later head whose local review still has a P1 stays held, and the review is posted there', [!!S.heldBy(items(), 4), v.posted.at(-1).head, r3.line.includes('still 1 P0/P1; merge held')], [true, head2, true]);
  // head3 is clean locally: the hold lifts, and the ledger says so.
  prs[4] = { state: 'OPEN', head: head3 };
  v.endedKeys.delete(4);
  await S.runShadows({ ...v.deps, now: NOW + 8 * MIN });
  local[head3] = body(head3);
  v.endedKeys.add(4);
  const r4 = await S.runShadows({ ...v.deps, now: NOW + 9 * MIN });
  t('issue-1557 AC3 a clean local review at a later head lifts the hold', [S.heldBy(items(), 4), r4.line.includes('clean: merge hold lifted'), v.holds], [null, true, [{ pr: 4, outcome: 'lifted', head: head3 }]]);
  const trial = S.trialFromLedger(LD);
  t('issue-1557 the ledger keeps round 1 as the trial\'s review, and the lift', [trial.reviews.map((x) => x.head_sha), trial.holds.map((x) => x.outcome)], [[sha(4)], ['lifted']]);
  t('issue-1557 each round is logged to the ledger', L.fold(LD).tickets['issue-4'].shadow_reviews.map((x) => [x.round, x.head_sha.slice(0, 1)]), [[1, '0'], [2, 'b'], [3, 'c']]);
  // A held PR the person merges anyway is a missed hold.
  const f2 = S.shadowFile('merge-held');
  S.enroll(f2, { ticket: 'issue-6', pr: 6, head: sha(6), body: body(sha(6)), now: NOW });
  const m = world({ local: { 6: body(sha(6), { p0: ['src/q.ts:1 drops rows'] }) }, pr: { 6: { state: 'OPEN', head: sha(6) } } });
  m.deps.slug = 'merge-held';
  await S.runShadows({ ...m.deps, now: NOW + MIN });
  m.endedKeys.add(6);
  await S.runShadows({ ...m.deps, now: NOW + 2 * MIN });
  m.deps.prHead = () => ({ state: 'MERGED', head: sha(6) });
  const rm = await S.runShadows({ ...m.deps, now: NOW + 3 * MIN });
  const i6 = JSON.parse(readFileSync(f2, 'utf8')).items['issue-6#6'];
  t('issue-1557 a held PR merged anyway is a missed hold, logged and said', [m.holds, i6.hold.active, rm.line.includes('merged under its shadow hold: a missed hold')], [[{ pr: 6, outcome: 'missed', head: sha(6) }], false, true]);
  t('issue-1557 with no ledger the file stands in for the summary, and says so', S.summaryLines(S.trialFromCache(JSON.parse(readFileSync(f2, 'utf8'))))[0].endsWith('read from shadow-review.json: the ticket ledger is off'), true);
  t('issue-1557 a round 1 review failed for good holds no merge', S.heldBy({ x: { ticket: 'issue-9', pr: 9, head: sha(9), state: 'failed', round: 1 } }, 9), null);
}

// issue-1981 AC1/AC4: an enrolled cloud PR whose review is not logged is shown held, and gets no merge line.
{
  const f = S.shadowFile('held-label');
  S.enroll(f, { ticket: 'issue-1972', pr: 1972, head: sha(1972), body: body(sha(1972)), now: NOW });
  const items = JSON.parse(readFileSync(f, 'utf8')).items;
  t('issue-1981 AC4 an enrolled, unlogged cloud PR is shown as held', S.heldLabel(items, 1972), 'held by shadow review (not logged yet)');
  t('issue-1981 a PR no shadow review has is not held', S.heldLabel(items, 1), null);
  t('issue-1981 a missed P0/P1 not fixed yet is held too', S.heldLabel({ x: { ticket: 'a', pr: 2, state: 'logged', first: {}, hold: { active: true } } }, 2), 'held by shadow review (a P0/P1 the cloud review missed is not fixed yet)');
  t('issue-1981 the repo\'s items are read for the pass', Object.keys(S.shadowItems('held-label')), ['issue-1972#1972']);
  t('issue-1981 none where the repo has no file', S.shadowItems('no-such-repo'), {});
}

// issue-1981 AC3 (narrowed to the title): a cloud PR merged before its shadow review was logged is
// reviewed anyway, and a P0 it finds is logged as a missed hold.
{
  const f = S.shadowFile('merged-early');
  S.enroll(f, { ticket: 'issue-1973', pr: 1973, head: sha(1973), body: body(sha(1973)), now: NOW });
  const w2 = world({ local: { 1973: body(sha(1973), { p0: ['src/merge.ts:3 drops the hold'] }) }, pr: { 1973: { state: 'MERGED', head: sha(1973) } } });
  w2.deps.slug = 'merged-early';
  const r1 = await S.runShadows({ ...w2.deps, now: NOW + MIN });
  t('issue-1981 AC3 a PR merged before its review is logged still has its shadow review run', r1.started.map((i) => i.pr), [1973]);
  w2.endedKeys.add(1973);
  await S.runShadows({ ...w2.deps, now: NOW + 2 * MIN });
  t('issue-1981 AC3 a P0 it finds after the merge is logged as a missed hold', w2.holds, [{ pr: 1973, outcome: 'missed', head: sha(1973) }]);
}

// DS-1240: a shadow review holding a merge takes a free local slot before a new ticket. A stubbed queue:
// the repo's shadow-review.json, a ticket ready to start, and one local slot free.
{
  const slug = 'spawn-first';
  const f = S.shadowFile(slug);
  S.enroll(f, { ticket: 'DS-1', pr: 11, head: sha(11), body: body(sha(11)), now: NOW });
  const items = () => S.shadowItems(slug);
  const open = { prState: () => 'OPEN', now: NOW + MIN };
  // AC1: its PR is held by it (round 1 not logged), so new tickets get one fewer slot and the review the free one.
  const ahead = S.shadowAhead(items(), open);
  t('DS-1240 AC1 the queued review holding its PR is the one ahead', ahead && [ahead.key, ahead.pr], ['shadow.DS-1', 11]);
  t('DS-1240 AC1 the new ticket does not take the one free local slot', shadowFirstSlots(1, 1, ahead), 0);
  t('DS-1240 AC1 with two free, the new ticket takes the other', shadowFirstSlots(2, 2, ahead), 1);
  t('DS-1240 AC1 tickets capped below the review\'s room keep theirs', shadowFirstSlots(1, 3, ahead), 1);
  t('DS-1240 AC1 no room for the review keeps nothing', shadowFirstSlots(2, 0, ahead), 2);
  t('DS-1240 an unread PR still counts as held', !!S.shadowAhead(items(), { prState: () => null, now: NOW + MIN }), true);
  // The review runShadows then starts is that same one, within the slot the tickets left.
  const w2 = world();
  w2.deps.slug = slug;
  const attempts = shadowFirstSlots(1, 1, ahead);
  const r = await S.runShadows({ ...w2.deps, now: NOW + MIN, room: () => (attempts >= 1 ? 'no room' : null) });
  t('DS-1240 AC1 the review starts in the slot kept for it', r.started.map((i) => i.key), ['shadow.DS-1']);
  // AC3: the pass names which review took the slot ahead of which ticket.
  t('DS-1240 AC3 the line names the review and the ticket', shadowFirstLine(r.started[0], 'DS-9'),
    'shadow.DS-1: shadow review of PR #11, holding its merge, took the free local slot ahead of DS-9');
  // None is due while one runs: one shadow review at a time, so nothing more is kept.
  t('DS-1240 none ahead while a review runs', S.shadowAhead(items(), open), null);
}
// AC2: a shadow review holding no merge (its PR merged or closed under it, or logged clean) keeps the normal order.
{
  const slug = 'spawn-normal';
  const f = S.shadowFile(slug);
  S.enroll(f, { ticket: 'DS-2', pr: 22, head: sha(22), body: body(sha(22)), now: NOW });
  const items = () => S.shadowItems(slug);
  for (const st of ['MERGED', 'CLOSED']) {
    const ahead = S.shadowAhead(items(), { prState: () => st, now: NOW + MIN });
    t(`DS-1240 AC2 a review of a ${st} PR is not ahead`, ahead, null);
    t(`DS-1240 AC2 so the new ticket takes the free slot (${st})`, shadowFirstSlots(1, 1, ahead), 1);
  }
  t('DS-1240 AC2 no queued review: none ahead', S.shadowAhead({}, { prState: () => 'OPEN' }), null);
  // A logged review with no hold is not queued, and holds nothing.
  const logged = { 'DS-3#33': { ticket: 'DS-3', pr: 33, head: sha(33), key: 'shadow.DS-3', state: 'logged', round: 1, first: { head: sha(33) }, queued_at: new Date(NOW).toISOString() } };
  t('DS-1240 AC2 a logged review with no hold is not ahead', S.shadowAhead(logged, { prState: () => 'OPEN' }), null);
  // A later round queued under a standing hold holds the merge too.
  const again = { 'DS-4#44': { ticket: 'DS-4', pr: 44, head: sha(45), key: 'shadow.DS-4', state: 'queued', round: 2, first: { head: sha(44) }, hold: { active: true, head: sha(44) }, queued_at: new Date(NOW).toISOString() } };
  t('DS-1240 a later round under its hold is ahead', S.shadowAhead(again, { prState: () => 'OPEN' })?.key, 'shadow.DS-4');
  t('DS-1240 AC2 one whose hold was lifted is not ahead', S.shadowAhead({ 'DS-4#44': { ...again['DS-4#44'], hold: { active: false } } }, { prState: () => 'OPEN' }), null);
}

// DS-1239: a P0 or P1 a shadow review finds on a PR merged before that review was logged is filed once
// as a follow-up in the repo's tracker under its create grant, else put to the person once.
{
  // A stub tracker: what it was asked to create, and the needs-you items, as asks.mjs keeps them (one of each text).
  const tracker = ({ grant = 'yes', fail = 0 } = {}) => {
    const tr = { created: [], asks: [], askCalls: 0, fail };
    tr.followUp = S.followUpVia({
      grant, row: 'Jira: create tickets',
      create: (title, body) => { if (tr.fail > 0) { tr.fail--; return { ok: false, why: 'jira: 503' }; } tr.created.push({ title, body }); return { ok: true, ref: `DS-${900 + tr.created.length}` }; },
      ask: (text) => { tr.askCalls++; if (!tr.asks.includes(text)) tr.asks.push(text); },
    });
    return tr;
  };
  // A cloud PR merged before its shadow review was logged, whose local review found `local`.
  const merged = (slug, pr, local, tr) => {
    S.enroll(S.shadowFile(slug), { ticket: `issue-${pr}`, pr, head: sha(pr), body: body(sha(pr)), now: NOW });
    const v = world({ local: { [pr]: local }, pr: { [pr]: { state: 'MERGED', head: 'd'.repeat(40) } } });
    Object.assign(v.deps, { slug, repo: 'o/r', followUp: tr.followUp });
    return v;
  };
  const drive = async (v, pr, passes = 3) => {
    const rs = [await S.runShadows({ ...v.deps, now: NOW + MIN })];
    v.endedKeys.add(pr);
    for (let n = 2; n <= passes + 1; n++) rs.push(await S.runShadows({ ...v.deps, now: NOW + n * MIN }));
    return rs;
  };
  const followupOf = (slug, pr) => JSON.parse(readFileSync(S.shadowFile(slug), 'utf8')).items[`issue-${pr}#${pr}`].hold?.followup;

  // AC1 and AC4: a missed P0 after the merge files one follow-up, naming its file:line and the PR's full URL.
  const tr = tracker();
  const v = merged('fu-yes', 2001, body(sha(2001), { p0: ['src/merge.ts:3 drops the hold'], p2: ['src/n.ts:1 naming'] }), tr);
  const rs = await drive(v, 2001);
  t('DS-1239 AC4 a missed P0 after merge files a follow-up, once', tr.created.length, 1);
  t('DS-1239 AC1 the follow-up names the finding\'s file:line', [tr.created[0].title.includes('src/merge.ts:3'), tr.created[0].body.includes('- src/merge.ts:3 (P0): src/merge.ts:3 drops the hold')], [true, true]);
  t('DS-1239 AC1 and links the merged PR by its full URL, not #<pr>', [tr.created[0].body.includes('https://github.com/o/r/pull/2001'), /(^|\s)#2001\b/.test(tr.created[0].body)], [true, false]);
  t('DS-1239 AC1 the P2 beside it is not in the follow-up', tr.created[0].body.includes('src/n.ts:1'), false);
  t('DS-1239 AC1 the follow-up is recorded on the hold, and the merge still logged as a missed hold', [followupOf('fu-yes', 2001).state, followupOf('fu-yes', 2001).ref, v.holds.map((h) => h.outcome)], ['filed', 'DS-901', ['missed']]);
  t('DS-1239 AC1 the pass reports it', rs.some((r) => r.line?.includes('issue-2001 PR #2001 merged before its shadow review was logged: follow-up DS-901 filed')), true);
  t('DS-1239 AC1 nothing is put to the person when it is filed', tr.asks, []);

  // A P1 too, and a create that fails is tried again on a later pass, filed once.
  const tf = tracker({ fail: 1 });
  const vf = merged('fu-retry', 2002, body(sha(2002), { p1: ['src/auth.ts:42 the token is never checked'] }), tf);
  const rf = await drive(vf, 2002);
  t('DS-1239 AC1 a missed P1 is filed too, after a create that failed is tried again, once', [tf.created.length, tf.created[0]?.title.includes('src/auth.ts:42'), rf.some((r) => r.line?.includes('follow-up not filed yet, tried again next pass: jira: 503'))], [1, true, true]);

  // AC2: no create grant puts one needs-you item naming the finding and the PR, once.
  for (const grant of ['ask', 'no', 'never', 'stop']) {
    const ta = tracker({ grant });
    const va = merged(`fu-${grant}`, 2003, body(sha(2003), { p0: ['src/db.ts:9 drops the write'] }), ta);
    await drive(va, 2003);
    await S.runShadows({ ...va.deps, now: NOW + 9 * MIN });
    t(`DS-1239 AC2 at create grant ${grant} nothing is filed, and one needs-you item is raised`, [ta.created.length, ta.askCalls, followupOf(`fu-${grant}`, 2003).state], [0, 1, 'asked']);
    t(`DS-1239 AC2 at ${grant} it names the finding and the PR`, [ta.asks[0].includes('P0 at src/db.ts:9'), ta.asks[0].includes('https://github.com/o/r/pull/2003'), ta.asks[0].includes(`is "${grant}"`)], [true, true, true]);
  }

  // AC3: a P2 only files nothing and asks nothing.
  const t3 = tracker();
  const v3 = merged('fu-p2', 2004, body(sha(2004), { p2: ['src/x.ts:1 naming'] }), t3);
  await drive(v3, 2004);
  t('DS-1239 AC3 a P2 only files nothing and asks nothing', [t3.created.length, t3.askCalls, followupOf('fu-p2', 2004) ?? null], [0, 0, null]);

  // An open PR with a missed P0 is held, not filed: the follow-up is only for one already merged.
  const to = tracker();
  const vo = merged('fu-open', 2005, body(sha(2005), { p0: ['src/q.ts:1 drops rows'] }), to);
  vo.deps.prHead = () => ({ state: 'OPEN', head: sha(2005) });
  await drive(vo, 2005);
  t('DS-1239 an open PR with a missed P0 is held, not filed', [to.created.length, to.askCalls, vo.posted.length], [0, 0, 1]);

  // A follow-up a sibling batch's pass has claimed (under the lock) is not filed again within its window.
  const ts = tracker();
  const vs = merged('fu-race', 2006, body(sha(2006), { p0: ['src/r.ts:5 races'] }), ts);
  const offline = () => ({ ok: false, why: 'offline' });
  await S.runShadows({ ...vs.deps, followUp: offline, now: NOW + MIN });
  vs.endedKeys.add(2006);
  await S.runShadows({ ...vs.deps, followUp: offline, now: NOW + 2 * MIN });
  const f = S.shadowFile('fu-race');
  const q = JSON.parse(readFileSync(f, 'utf8'));
  q.items['issue-2006#2006'].hold.followup.filing_at = new Date(NOW + 3 * MIN).toISOString();
  writeFileSync(f, JSON.stringify(q));
  await S.runShadows({ ...vs.deps, now: NOW + 4 * MIN });
  t('DS-1239 a follow-up another pass has claimed is not filed again within its window', ts.created.length, 0);
  await S.runShadows({ ...vs.deps, now: NOW + 20 * MIN });
  await S.runShadows({ ...vs.deps, now: NOW + 21 * MIN });
  t('DS-1239 and is filed once past it', ts.created.length, 1);

  // DS-1516 AC2/AC6: a follow-up the tracker refuses twice goes to needs-you once, with the refusal and
  // the findings, and is not tried again.
  const tz = tracker();
  let tries = 0;
  tz.followUp = S.followUpVia({ grant: 'yes', row: 'Jira: create tickets',
    create: () => { tries++; return { ok: false, why: 'desk-jira: not created: the ticket has blocking findings' }; },
    ask: (text) => { tz.askCalls++; tz.asks.push(text); } });
  const vz = merged('fu-refused', 2007, body(sha(2007), { p1: ['src/z.ts:8 loses the write'] }), tz);
  vz.deps.followUp = tz.followUp;
  await drive(vz, 2007, 5);
  t('DS-1516 AC2 a refused follow-up is tried twice, then put to the person once, and not tried again', [tries, tz.askCalls, followupOf('fu-refused', 2007).state], [2, 1, 'asked']);
  t('DS-1516 AC2 the needs-you item names the refusal, the finding and the PR', [tz.asks[0].includes('blocking findings'), tz.asks[0].includes('P1 at src/z.ts:8'), tz.asks[0].includes('https://github.com/o/r/pull/2007')], [true, true, true]);
  t('DS-1516 AC2 the refusal is recorded on the follow-up', followupOf('fu-refused', 2007).refused, 'desk-jira: not created: the ticket has blocking findings');

  // DS-1516 AC3: a ticket that already files the finding is recorded as the follow-up; nothing is filed.
  const te = tracker();
  const ve = merged('fu-exists', 2008, body(sha(2008), { p0: ['src/e.ts:20 drops rows'] }), te);
  const seen = [];
  ve.deps.filed = (item, findings) => { seen.push(findings.map((f) => f.at)); return S.alreadyFiled([{ key: 'DS-77', text: 'Found on https://github.com/o/r/pull/2008: src/e.ts:21 drops rows', links: [] }], item, findings, { repo: 'o/r' }); };
  const re = await drive(ve, 2008);
  t('DS-1516 AC3 the existing ticket is recorded as the follow-up, and nothing is filed or asked', [te.created.length, te.askCalls, followupOf('fu-exists', 2008).state, followupOf('fu-exists', 2008).ref, followupOf('fu-exists', 2008).existing], [0, 0, 'filed', 'DS-77', true]);
  t('DS-1516 AC3 it is looked up with the finding\'s file:line', seen[0], ['src/e.ts:20']);
  t('DS-1516 AC3 the pass says so', re.some((r) => r.line?.includes('issue-2008 PR #2008 merged before its shadow review was logged: its P0/P1 is filed already as DS-77')), true);
}

// DS-1516 AC3: which ticket files a finding already: one naming the merged PR (its URL or PR #n) that
// cites the finding's file:line within LINE_NEAR lines.
{
  const item = { ticket: 'DS-1239', pr: 2001 };
  const fs = [{ sev: 'P0', at: 'desk/bin/a.mjs:100' }];
  const filedIn = (tickets) => S.alreadyFiled(tickets, item, fs, { repo: 'o/r' });
  t('DS-1516 AC3 a ticket naming the PR\'s URL and the file:line', filedIn([{ key: 'DS-1', text: 'https://github.com/o/r/pull/2001 broke desk/bin/a.mjs:102' }]), 'DS-1');
  t('DS-1516 AC3 a ticket naming PR #n and a shorter path with a directory', filedIn([{ key: 'DS-2', text: 'PR #2001: bin/a.mjs:100 is wrong' }]), 'DS-2');
  const adf = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'the PR', marks: [{ type: 'link', attrs: { href: 'https://github.com/o/r/pull/2001' } }] }, { type: 'text', text: ' see ' }, { type: 'text', text: 'desk/bin/a.mjs:99', marks: [{ type: 'code' }] }] }] };
  t('DS-1516 AC3 a Jira document linking the PR and citing the file:line', filedIn([{ key: 'DS-3', text: adf }]), 'DS-3');
  t('DS-1516 AC3 not one naming the PR and only the file\'s name', filedIn([{ key: 'DS-7', text: 'PR #2001: a.mjs:100 is wrong' }]), null);
  t('DS-1516 AC3 not one naming the PR and the file with no line', filedIn([{ key: 'DS-8', text: 'PR #2001: desk/bin/a.mjs is wrong' }]), null);
  t('DS-1516 AC3 not one that cites the file:line without naming the PR', filedIn([{ key: 'DS-9', text: 'blocked by DS-1239: desk/bin/a.mjs:100' }]), null);
  t('DS-1516 AC3 not one about another PR', filedIn([{ key: 'DS-4', text: 'https://github.com/o/r/pull/20011 desk/bin/a.mjs:100' }]), null);
  t('DS-1516 AC3 not one citing the file far from the finding', filedIn([{ key: 'DS-5', text: 'PR #2001 desk/bin/a.mjs:140' }]), null);
  t('DS-1516 AC3 not one citing another file', filedIn([{ key: 'DS-6', text: 'PR #2001 desk/bin/b.mjs:100' }]), null);
}

// DS-1516 AC1/AC6: the follow-up's body passes desk-jira's lint once linked to the merged PR's ticket,
// whatever the findings' own words say, and the link is made once it is filed.
{
  const { lintTicket } = await import('../desk/bin/ticket-lint.mjs');
  const item = { ticket: 'DS-1239', pr: 2001, head: sha(2001) };
  const fs = [{ sev: 'P0', at: 'src/merge.ts:3', text: 'src/merge.ts:3 drops the hold: TODO decide? see DS-77' }, { sev: 'P1', at: null, text: 'the operator runs it by hand in production' }];
  const { body: b } = S.followUpText(item, fs, { repo: 'o/r', head: 'd'.repeat(40) });
  const lint = (blocks) => lintTicket({ key: 'the new ticket', type: 'Bug', text: b, wiki: false, size: 'S', blocks }, { keyPattern: 'DS-[0-9]+' }).map((f) => `${f.severity} ${f.rule}`);
  t('DS-1516 AC1 the follow-up body has no lint finding, blocking or advisory, linked to the merged PR\'s ticket', lint(['DS-1239']), []);
  t('DS-1516 AC1 unlinked, lint wants only that link', lint([]), ['advisory dependency']);
  t('DS-1516 AC1 it keeps a criterion per finding and the findings\' words', [/AC2: Given/.test(b), b.includes('- src/merge.ts:3 (P0): src/merge.ts:3 drops the hold')], [true, true]);
  const links = [];
  const via = S.followUpVia({ grant: 'yes', row: 'r', create: () => ({ ok: true, ref: 'DS-950' }), ask: () => {}, link: (ref, it) => links.push([ref, it.ticket]) });
  t('DS-1516 AC1 a filed follow-up is linked to the merged PR\'s ticket', [via(item, S.followUpText(item, fs, { repo: 'o/r', head: 'd'.repeat(40) })).ref, links], ['DS-950', [['DS-950', 'DS-1239']]]);
  // A link the tracker refused: still filed, and the person is asked once to link it.
  const asked = [];
  const unl = S.followUpVia({ grant: 'yes', row: 'r', create: () => ({ ok: true, ref: 'DS-951' }), ask: (x) => asked.push(x), link: () => ({ ok: false, err: 'config §3 jira-edit is "no"' }) })(item, S.followUpText(item, fs, { repo: 'o/r', head: 'd'.repeat(40) }));
  t('DS-1516 AC1 a follow-up whose link was refused is filed, says so and goes to the person to link', [unl.ok, unl.ref, unl.unlinked, asked.length, asked[0]?.includes('DS-951') && asked[0]?.includes('blocked by DS-1239')],
    [true, 'DS-951', 'config §3 jira-edit is "no"', 1, true]);
}

// DS-1516 AC4/AC6: a PR held for its round 1 shadow review that has not started past §3b "Shadow review
// hold limit" takes the very next slot, ahead of a resume or handoff too; at twice the limit the hold
// lifts, logged as `timed_out`.
{
  const { shadowSlotPlan } = await import('../desk/bin/spawn-order.mjs');
  t('DS-1516 AC4 the row reads minutes, unset 30, 0 no limit', ['', 'TODO', '45', '0'].map((x) => S.shadowHoldLimit(x).minutes), [30, 30, 45, 0]);
  t('DS-1516 AC4 a value that is not a number is said, and read as 30', S.shadowHoldLimit('soon'), { minutes: 30, bad: 'config §3b "Shadow review hold limit" is "soon": want a number of minutes, or 0 for no limit; read as 30' });
  const slug = 'hold-limit';
  const f = S.shadowFile(slug);
  S.enroll(f, { ticket: 'DS-8', pr: 80, head: sha(80), body: body(sha(80)), now: NOW });
  const items = () => S.shadowItems(slug);
  const LIMIT = 30 * MIN;
  t('DS-1516 AC4 not overdue within the limit', S.overdue(S.nextDue(items()), LIMIT, NOW + 29 * MIN), false);
  t('DS-1516 AC4 overdue past it', S.overdue(S.nextDue(items()), LIMIT, NOW + 30 * MIN), true);
  t('DS-1516 AC4 a limit of 0 is never overdue', S.overdue(S.nextDue(items()), 0, NOW + 900 * MIN), false);
  // The batch is full (its review limit 0) but the machine has a slot: the overdue review gets it, and a
  // resume or handoff that would take the batch's slot is held to one fewer.
  const ahead = S.shadowAhead(items(), { prState: () => 'OPEN', now: NOW + 31 * MIN });
  const plan = (overdue) => shadowSlotPlan({ ahead, overdue, limit: 0, machine: 1, repo: 2, person: Infinity, priority: Infinity });
  t('DS-1516 AC4 within the limit the batch\'s full number leaves the review no room, and bounds it', [plan(false).room, plan(false).batchCapped], [0, true]);
  t('DS-1516 AC4 past it the review has the machine\'s free slot, whatever the batch\'s number', [plan(true).room, plan(true).batchCapped], [1, false]);
  t('DS-1516 AC4 within the limit a resume or handoff keeps its slot', plan(false).resumeSlots(1), 1);
  t('DS-1516 AC4 past it a resume or handoff does not take the review\'s slot, nor a new ticket', [plan(true).resumeSlots(1), plan(true).newSlots(1)], [0, 0]);
  // A review a crashed pass left `starting`, past its retry window, is unstarted too.
  const stale = { ...S.nextDue(items()), state: 'starting', starting_at: new Date(NOW).toISOString() };
  t('DS-1516 AC4 a start left part way counts as unstarted once its retry window passes', [S.overdue(stale, LIMIT, NOW + 59 * MIN), S.overdue(stale, LIMIT, NOW + 60 * MIN)], [false, true]);
  // Never started (no room), it lifts at twice the limit, once, logged as timed_out.
  const w2 = world();
  w2.deps.slug = slug;
  w2.ledgerHoldOk = false;
  const ledgerHold = (item, outcome, head) => { if (!w2.ledgerHoldOk) return false; w2.holds.push({ pr: item.pr, outcome, head }); return true; };
  const pass = (m) => S.runShadows({ ...w2.deps, ledgerHold, room: () => 'no room', holdLimitMs: LIMIT, now: NOW + m * MIN });
  await pass(59);
  t('DS-1516 AC4 before twice the limit the merge is still held', [!!S.heldBy(items(), 80), w2.spawned.length], [true, 0]);
  const r = await pass(60);
  t('DS-1516 AC4 at twice the limit the hold lifts, so the PR merges on its own verdict', [S.heldBy(items(), 80), S.heldLabel(items(), 80), S.holdOf(items(), 80)], [null, null, null]);
  t('DS-1516 AC4 the pass says so', r.line?.includes('DS-8 PR #80 waited 60 min for its shadow review to start: its merge hold is lifted (timed_out)'), true);
  t('DS-1516 AC4 and it is no longer ahead of new tickets', S.shadowAhead(items(), { prState: () => 'OPEN', now: NOW + 61 * MIN }), null);
  w2.ledgerHoldOk = true;
  await pass(61);
  await pass(62);
  t('DS-1516 AC4 logged as shadow_hold timed_out, once, after a ledger that could not take it', w2.holds, [{ pr: 80, outcome: 'timed_out', head: sha(80) }]);
  t('DS-1516 AC4 the review stays queued, to run when it can', items()['DS-8#80'].state, 'queued');
}

// DS-1516 AC5: desk-q's hold reading: what holds the PR and since when.
{
  const q = { a: { ticket: 'DS-9', pr: 90, state: 'queued', queued_at: new Date(NOW).toISOString() }, b: { ticket: 'DS-10', pr: 91, state: 'logged', first: {}, hold: { active: true, since: new Date(NOW + MIN).toISOString() } } };
  t('DS-1516 AC5 a PR waiting on its round 1 review, since it was queued', S.holdOf(q, 90), { kind: 'review', since: new Date(NOW).toISOString() });
  t('DS-1516 AC5 a PR held for a missed P0/P1, since the hold', S.holdOf(q, 91), { kind: 'finding', since: new Date(NOW + MIN).toISOString() });
  t('DS-1516 AC5 a PR nothing holds', S.holdOf(q, 92), null);
}

console.log(fails ? `${fails} failed` : 'all checks passed');
process.exit(fails ? 1 : 0);
