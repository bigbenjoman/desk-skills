// suite: pass PR facts (mirror reads, the confirming read before a write, and the write notice)
// layer: L1
// covers: desk/bin/pass/pr-facts.mjs desk/bin/mirror/reads.mjs
// A stub mirror store and a `run` that counts the gh calls it is given: a draft and a parked ticket's
// PR are read from the mirror, a copy over 2 minutes old is unread with a refresh asked and no live
// read but a draft's, a mirror down reads live and marked degraded, and each write gets one confirming read that
// skips it on a contradiction. With mirror reads off, reads are as before. No process starts.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-facts-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'machine.md');
const profile = (v) => writeFileSync(process.env.DESK_MACHINE, `# Machine profile\n\n## Sizing\n\n| Key | Value | Why |\n|---|---|---|\n| \`github-mirror-reads\` | \`${v}\` | test |\n`);
const E = await import('../desk/bin/desk-env.mjs');
const S = await import('../desk/bin/mirror/store.mjs');
const { degradedRun, listRead } = await import('../desk/bin/mirror/reads.mjs');
const { prFacts, writtenPrs } = await import('../desk/bin/pass/pr-facts.mjs');
const { checksView, tickAnswer } = await import('../desk/bin/pass/pr-read.mjs');
// The pass's own checks reader, which parked() leaves in place; no live read is expected of it here.
const checks = (n) => checksView(n, { repo: 'o/r', run: () => { throw new Error('read live'); } });

const SLUG = 'o__r';
const iso = (ms) => new Date(ms).toISOString();
const value = (n, o = {}) => ({ number: n, state: 'OPEN', draft: true, head_sha: `head${n}`, head_ref: `b${n}`, base_ref: 'main', author: 'ben', body: 'mirrored', reviews: [], checks: { complete: true, contexts: [{ kind: 'check', name: 'tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] }, ...o });
// A mirror with a daemon whose last cycle was `beat` ms ago, and each PR's copy `ago` ms old.
function mirror(name, prs, { beat = 10000 } = {}) {
  const root = join(T, name), now = Date.now();
  mkdirSync(join(root, SLUG), { recursive: true });
  process.env.DESK_MIRROR_DIR = root;
  S.writeMirror({ pid: process.pid, started_at: iso(now - 3600000), cycle_at: iso(now - beat), on: true }, root);
  S.writeRepo(SLUG, { repo: 'o/r', snapshot_at: iso(now - 30000), synced_at: iso(now - 30000) }, root);
  S.writePrs(SLUG, { prs: Object.fromEntries(prs.map(([v, ago = 10000]) => [v.number, { value: v, fetched_at: iso(now - ago), source: 'snapshot', fingerprint: 'f' }])) }, root);
  return root;
}
// A pass's facts over a `run` that records each gh call and answers with `answer`.
function facts(answer = {}) {
  const calls = [];
  const F = prFacts({ repo: () => 'o/r', run: (args, opts) => { calls.push([args.join(' '), opts?.env?.DESK_GH_MIRROR ?? (opts?.fresh ? 'confirm' : null)]); return { ok: true, out: JSON.stringify(answer) }; } });
  return { F, calls };
}
const throws = (f) => { try { f(); return null; } catch (e) { return e.message; } };
const live = { pr: () => 'live pr', checks: () => 'live checks', reviews: () => 'live reviews' };

profile('on');
mirror('fresh', [[value(1)], [value(2, { draft: false })]]);
{
  const { F, calls } = facts({ body: 'live body', comments: [] });
  const v = F.draft(1);
  t('AC1 AC4 a draft is the mirror\'s copy, but its body and comments are read live', [v.headRefOid, v.statusCheckRollup.map((c) => c.conclusion), v.body, calls], ['head1', ['SUCCESS'], 'live body', [['pr view 1 --repo o/r --json body,comments', null]]]);
}
{
  const { F, calls } = facts();
  const p = F.parked(live);
  t('AC2 a parked ticket\'s PR, checks, reviews and state come from the mirror, with no read', [p.pr(2).state, checks(2).headRefOid, p.reviews(2).headRefOid, F.state(2), F.openOf('b2', 'number').number, p.checks, calls.length], ['OPEN', 'head2', 'head2', 'OPEN', 2, undefined, 0]);
  t('AC2 another repo\'s PR is read as before', p.pr(2, 'x/y'), 'live pr');
}
{
  const { F, calls } = facts();
  const read = (clear) => F.onBranch({ branch: 'b2' }, 'number,headRefOid', (r) => r().headRefOid, { clear, before: () => 'as before' });
  t('AC2 a park clear reads a branch\'s PR from the mirror, and a worker\'s exit as before', [read(true), read(false), calls.length], ['head2', 'as before', 0]);
}
{
  const root = mirror('old', [[value(1), 130000]]);
  const { F, calls } = facts();
  t('AC7 a parked ticket\'s condition read throws, so it is unread rather than false', [/unread this pass/.test(throws(() => F.parked(live).pr(1))), F.state(1), F.openOf('b1', 'number'), calls.length], [true, null, null, 0]);
  t('AC7 with a refresh asked', !!S.readRequest(SLUG, 1, root), true);
}
{
  mirror('live-draft', [[value(1)]]);
  const { F, calls } = facts({ headRefOid: 'now' });
  t('DS-2114 a draft asked for live is read so, however fresh its copy or the tick\'s', [F.draft(1, new Map([[1, { headRefOid: 'head1' }]]), undefined, { live: true }).headRefOid, calls.map((c) => c[1])], ['now', ['confirm']]);
}
// A draft is read live, once, where its copy is past the mirror's own cadence, so it always undrafts.
const DRAFT_FIELDS = 'headRefOid,headRefName,baseRefName,mergeable,mergeStateStatus,body,reviews,comments,statusCheckRollup';
const cadence = (root, ms) => S.writeRepo(SLUG, { ...S.readRepo(SLUG, root), cadence_ms: ms }, root);
{
  const root = mirror('old-draft', [[value(1), 130000]]);
  const { F, calls } = facts({ headRefOid: 'now' });
  const v = F.draft(1);
  t('DS-1942 AC1 a draft whose copy is past its window is read live, with one confirming read', [v.headRefOid, v.mirrored ?? false, calls], ['now', false, [[`pr view 1 --repo o/r --json ${DRAFT_FIELDS}`, 'confirm']]]);
  t('DS-1942 AC1 and a refresh is still asked of the mirror', !!S.readRequest(SLUG, 1, root), true);
}
{
  cadence(mirror('idle-draft', [[value(1), 330000]]), S.SNAPSHOT_IDLE_MS);
  const { F, calls } = facts({ body: 'live body', comments: [] });
  t('DS-1942 AC2 a copy as old as the mirror\'s cadence leaves it is taken, its text alone read', [F.draft(1).headRefOid, calls.map((c) => c[0])], ['head1', ['pr view 1 --repo o/r --json body,comments']]);
  t('DS-1942 AC2 but not where the supervisor tick has seen another head since', [F.draft(1, new Map([[1, { headRefOid: 'pushed' }]])).mirrored ?? false, calls.at(-1)[1]], [false, 'confirm']);
}
{
  const root = mirror('failed-draft', [[value(1), 130000]]);
  const why = [];
  const F = prFacts({ repo: () => 'o/r', run: () => ({ ok: false, out: 'HTTP 502' }) });
  t('DS-1942 AC3 a live read that fails gives null, with its reason', [F.draft(1, null, (w) => why.push(w)), why], [null, ['HTTP 502']]);
  S.writeClosed(SLUG, { prs: { 9: { value: null, fetched_at: iso(Date.now()), source: 'request', fingerprint: null } } }, root);
  t('DS-1942 AC3 so does a PR GitHub has none of', [F.draft(9, null, (w) => why.push(w)), why.at(-1)], [null, 'GitHub has no PR 9 in this repo']);
}
// Each in its own mirror: a first read asks for a newer copy, which by itself leaves the next unread.
function shut(name, ago, o = {}) {
  const root = mirror(name, []);
  S.writeClosed(SLUG, { prs: { 3: { value: value(3, { state: 'CLOSED', ...o }), fetched_at: iso(Date.now() - ago), source: 'request', fingerprint: 'f' } } }, root);
  return facts();
}
{
  const { F, calls } = shut('shut', 180000);
  t('AC2 a closed unmerged PR the mirror fetched a pass ago is read as closed, not left unread for ever', [F.state(3), calls.length], ['CLOSED', 0]);
}
{
  const { F, calls } = shut('shut-long-ago', 11 * 60 * 1000);
  t('AC7 one fetched long before is unread', [F.state(3), calls.length], [null, 0]);
}
{
  const { F, calls } = shut('shut-cut', 180000, { checks: { complete: false, contexts: [] } });
  t('AC2 a closed PR copy holding only the first of its checks answers no check condition', [!!checks(3).unread, calls.length], [true, 0]);
}
{
  shut('shut-whole', 180000);
  t('AC2 a closed PR copy the mirror fetched a pass ago answers a check condition', checks(3).headRefOid, 'head3');
}
{
  const root = mirror('old-list', [[value(1)]]);
  S.writeRepo(SLUG, { repo: 'o/r', snapshot_at: iso(Date.now() - 130000), synced_at: iso(Date.now() - 130000) }, root);
  const { F, calls } = facts();
  t('AC7 a list of open PRs confirmed over 2 minutes ago names no PR for a branch, with no live read', [F.openOf('b1', 'number'), calls.length], [null, 0]);
}
{
  const tick = new Map([[1, { headRefOid: 'tick' }]]);
  const args = ['pr', 'view', '1', '--repo', 'o/r', '--json', 'headRefOid'];
  t('AC8 a read made with the mirror down is not answered from the supervisor tick', [tickAnswer(tick, 'o/r', 'gh', args, degradedRun('degraded')) ?? null, tickAnswer(tick, 'o/r', 'gh', args)], [null, '{"headRefOid":"tick"}']);
}
mirror('down', [[value(1)]], { beat: 11 * 60 * 1000 });
{
  const { F, calls } = facts({ state: 'OPEN' });
  F.draft(1); F.parked(live).pr(1); F.openOf('b1', 'number');
  t('AC8 with no heartbeat for over 10 minutes, each is read live, marked degraded', calls.map((c) => c[1]), ['degraded', 'degraded', 'degraded']);
  const ticked = new Map([[1, Object.fromEntries(DRAFT_FIELDS.split(',').map((f) => [f, `tick ${f}`]))]]);
  t('AC3 AC8 with the mirror down a draft the supervisor tick holds is still read live, so ready follows one confirming read', [F.draft(1, ticked).headRefOid ?? null, calls.length], [null, 4]);
}

// ---- the confirming read -------------------------------------------------
mirror('confirm', [[value(1)]]);
const HEAD = 'head1abc';
const open = { state: 'OPEN', isDraft: true, headRefOid: HEAD, statusCheckRollup: [], reviews: [] };
const write = (kind, answer, decided = {}) => {
  const { F, calls } = facts(answer);
  let made = 0;
  const r = F.write(kind, { pr: 1, head: HEAD, ...decided }, () => { made++; return { ok: true }; });
  return [r.ok, made, calls.length, calls[0]?.[1], r.out ?? null];
};
const why = (kind, answer, decided) => write(kind, answer, decided)[4]?.replace('skipped after its live read: ', '') ?? null;
t('AC3 one confirming read, then the write', write('ready', open), [true, 1, 1, 'confirm', null]);
t('AC3 a PR the live read shows merged is not closed, and the refusal says why', write('close', { ...open, state: 'MERGED' }), [false, 0, 1, 'confirm', 'skipped after its live read: it is merged']);
t('AC3 a head that moved is not marked ready', why('ready', { ...open, headRefOid: 'abcdef1234567890' }), 'it is open at abcdef1234567890, not head1abc');
const red = { __typename: 'CheckRun', name: 'tests', status: 'COMPLETED', conclusion: 'FAILURE' };
t('AC3 a check failed since the decision stops ready', why('ready', { ...open, statusCheckRollup: [red] }, { seen: [] }), 'tests failed');
t('AC3 one already failed then does not', why('ready', { ...open, statusCheckRollup: [red] }, { seen: [red] }), null);
const was = { id: 'PRR_1', body: 'clean' };
t('AC3 a review posted since the decision stops ready, whatever the head', why('ready', { ...open, reviews: [was, { id: 'PRR_2', body: 'P1 (1)' }] }, { reviews: [was] }), 'a review was posted since it was read');
t('AC3 the reviews it was decided from, and a reply with no body, do not', why('ready', { ...open, reviews: [was, { id: 'PRR_3', body: '' }] }, { reviews: [was] }), null);
t('AC3 ready on a PR already out of draft, reopen on an open one, update of a closed one are contradicted', [why('ready', { ...open, isDraft: false }), why('reopen', open), why('update-branch', { ...open, state: 'CLOSED' })], ['it is already out of draft', 'it is open, not closed', 'it is closed']);
t('AC3 reopen of a closed PR goes ahead', why('reopen', { ...open, state: 'CLOSED' }), null);
t('AC3 a read GitHub does not answer skips the write', why('ready', null), 'GitHub could not be read for PR #1');
// Why each confirming read was unread, over a `run` that answers with `r`: before a write of `kind`, and the live reviews.
const unreadOf = (r, kind = 'ready') => {
  const F = prFacts({ repo: () => 'o/r', run: () => r }), whys = [];
  F.write(kind, { pr: 1, head: HEAD }, () => ({ ok: true }), (w) => whys.push(w));
  F.liveReviews(1, (w) => whys.push(w));
  return whys;
};
const answers = (v) => ({ ok: true, out: JSON.stringify(v) });
t('DS-1961 a confirming read that fails says why, before ready, a branch update and a review try', [unreadOf({ ok: false, out: 'HTTP 502' }), unreadOf({ ok: false, out: 'HTTP 502' }, 'update-branch')], [['HTTP 502', 'HTTP 502'], ['HTTP 502', 'HTTP 502']]);
t('DS-1961 so does one that gives no state or head', unreadOf(answers({ state: 'OPEN' })), Array(2).fill('GitHub gave no state or head for it'));
t('DS-1961 AC8 one that answers with a moved head, or a merged PR, is not unread', [unreadOf(answers({ ...open, headRefOid: 'abcdef1234567890' })), unreadOf(answers({ ...open, state: 'MERGED' }))], [[], []]);

// ---- the write notice ----------------------------------------------------
{
  const root = mirror('notice', [[value(1)], [value(2)]]);
  const { F } = facts();
  const memo = F.memo('kept');
  memo.after('gh', ['pr', 'view', '1', '--repo', 'o/r']);
  t('a read asks nothing of the mirror', S.readRequest(SLUG, 1, root), null);
  await new Promise((r) => setTimeout(r, 20));
  memo.after('gh', ['pr', 'ready', '1', '--repo', 'o/r']);
  t('AC5 after a write, the next read by any process is unread until the mirror has fetched it again, and a draft\'s is live', [F.state(1), F.draft(1).mirrored ?? false, listRead('o/r', { root }).list.map((p) => [p.number, !!p.unread])], [null, false, [[2, false], [1, true]]]);
  t('with mirror reads on nothing is answered from the pass\'s kept reads', memo.before('gh', ['pr', 'view', '1']), undefined);
  t('a push names the PRs open on its branch', writtenPrs(SLUG, 'git', ['-C', '/wt', 'push', '--force-with-lease=x', 'origin', 'abc:refs/heads/b2']), [2]);
  t('a gh read names none', [writtenPrs(SLUG, 'gh', ['pr', 'list']), writtenPrs(SLUG, 'git', ['-C', '/wt', 'fetch', 'origin', 'b2'])], [[], []]);
  F.wrote(2);
  t('AC5 a write no gh pr command names, a thread reply or resolve, is told to the mirror too', [!!S.readRequest(SLUG, 2, root), F.state(2)], [true, null]);
}

// ---- DS-1273: a body or comments from the mirror, with the relay in events mode ----
{
  const relay = (mode) => S.writeMirror({ ...S.readMirror(), events: { mode } });
  const c = (id, author, body) => ({ id: `IC_${id}`, author, association: 'OWNER', body, created_at: '2026-12-16T09:00:00Z', edited: false, minimized: false, minimized_reason: null, url: `https://github.com/o/r/pull/1#issuecomment-${id}` });
  const root = mirror('text', [[value(1, { comments: { total: 2, complete: true, list: [c(11, 'Ben', 'ledger'), c(12, 'rev', 'hi')] } })],
    [value(2, { comments: { total: 1, complete: true, list: [c(21, 'rev', 'old')], dirty: iso(Date.now() - 1000) } })],
    [value(3, { comments: { total: 101, complete: false, list: [] } })], [value(4), 130000]]);
  relay('events');
  process.env.DESK_GITHUB_HANDLE = 'ben';
  const { F, calls } = facts();
  const memo = F.memo('kept');
  const view = (n, fields, ...more) => memo.before('gh', ['pr', 'view', String(n), '--repo', 'o/r', '--json', fields, ...more]);
  const got = JSON.parse(view(1, 'body,comments'));
  t('DS-1273 AC2 a body and comments not dirty come from the mirror, as gh gives them, with no GitHub call', [got.body, got.comments.map((x) => [x.author.login, x.body, x.viewerDidAuthor, x.url]), calls.length],
    ['mirrored', [['Ben', 'ledger', true, 'https://github.com/o/r/pull/1#issuecomment-11'], ['rev', 'hi', false, 'https://github.com/o/r/pull/1#issuecomment-12']], 0]);
  t('DS-1273 AC2 a body alone, and through --jq', [view(1, 'body'), view(1, 'body', '--jq', '.body')], ['{"body":"mirrored"}', 'mirrored']);
  t('DS-1273 AC1 comments a hint marked dirty are not taken from the mirror: they are read again', [view(2, 'comments'), view(2, 'body')], [undefined, '{"body":"mirrored"}']);
  t('DS-1273 comments the mirror does not hold whole, and a copy over 2 minutes old, are read live', [view(3, 'comments'), view(4, 'body')], [undefined, undefined]);
  t('DS-1273 another repo\'s PR, a field the mirror does not hold, and a read of no text are read as before', [memo.before('gh', ['pr', 'view', '1', '--repo', 'x/y', '--json', 'body']), view(1, 'body,files'), view(1, 'state')], [undefined, undefined, undefined]);
  process.env.DESK_GITHUB_HANDLE = '';
  t('DS-1273 with no GitHub handle to read viewerDidAuthor against, comments are read live', [view(1, 'comments'), view(1, 'body')], [undefined, '{"body":"mirrored"}']);
  delete process.env.DESK_GITHUB_HANDLE;
  relay('polling');
  t('DS-1273 AC5 with the relay polling, a body or comments are read live as before', [view(1, 'body'), view(1, 'comments')], [undefined, undefined]);
  relay('events');
  await new Promise((r) => setTimeout(r, 20));
  memo.after('gh', ['pr', 'comment', '1', '--repo', 'o/r']);
  t('DS-1273 after a write to the PR, its text is read live until the mirror fetches it again', [view(1, 'body'), !!S.readRequest(SLUG, 1, root)], [undefined, true]);
}

// ---- mirror reads off ----------------------------------------------------
// The machine profile is kept once read, so it is forgotten after the row is rewritten.
profile('off');
E.forgetMachineProfile();
mirror('off', [[value(1)]]);
{
  const { F, calls } = facts({ state: 'OPEN' });
  F.draft(1);
  const p = F.parked(live);
  const before = F.onBranch({ branch: 'b1' }, 'number', () => 'decided', { clear: true, before: () => 'as before' });
  t('AC6 with mirror reads off, a draft and a branch\'s PR are read as before', [before, calls], ['as before', [[`pr view 1 --repo o/r --json ${DRAFT_FIELDS}`, null]]]);
  const ticked = Object.fromEntries(DRAFT_FIELDS.split(',').map((f) => [f, `tick ${f}`]));
  t('with mirror reads off, a draft the supervisor tick holds is not read again', [F.draft(1, new Map([[1, ticked]])).headRefOid, calls.length], ['tick headRefOid', 1]);
  const asked = [];
  const R = prFacts({ repo: () => 'o/r', run: (args, opts) => { asked.push([args.join(' '), !!opts?.proven, !!opts?.fresh]); return { ok: true, out: JSON.stringify({ state: 'OPEN', headRefOid: 'h1', reviews: [{ id: 'r' }] }) }; } });
  t('DS-1915 AC1 with mirror reads off, a draft\'s live reviews may be an earlier pass\'s once GitHub says it is unchanged', [R.liveReviews(1), asked],
    [{ headRefOid: 'h1', reviews: [{ id: 'r' }] }, [['pr view 1 --repo o/r --json state,headRefOid,reviews', true, false]]]);
  const lost = (r) => { const whys = []; prFacts({ repo: () => 'o/r', run: () => r }).liveReviews(1, (w) => whys.push(w)); return whys; };
  t('DS-1961 AC1 with mirror reads off, live reviews that fail say why, and a closed PR\'s are not unread', [lost({ ok: false, out: 'HTTP 502' }), lost({ ok: true, out: '{}' }), lost({ ok: true, out: '{"state":"CLOSED","headRefOid":"h1"}' })], [['HTTP 502'], ['GitHub gave no state or head for it'], []]);
  const read = { ...live, ...p };
  t('AC6 a parked ticket\'s condition is read by the pass\'s own readers', [read.pr(1), read.checks(1), read.reviews(1)], ['live pr', 'live checks', 'live reviews']);
  t('AC6 no confirming read is added, and the kept reads stay', [F.confirm('ready', 1, {}), F.memo('kept'), calls.length], [null, 'kept', 1]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
