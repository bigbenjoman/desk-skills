// suite: pass PR lists (the open and merged PR lists every batch's pass shares, kept on disk)
// layer: L1
// covers: desk/bin/pass/pr-lists.mjs
// Read per pass, the two lists would be most of a repo's `gh pr list` calls.
// Each list is read once per LIST_MS for every pass, the review requests a token cannot read are left out
// for REVIEWS_UNREAD_MS after one failed read, and the pass's own PR create, close, reopen or merge drops
// the file. No process starts: `run` is a stub.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-lists-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
const { prLists, listsPath, branchPrOf, FULL_MS, LIST_MS, REVIEWS_UNREAD_MS } = await import('../desk/bin/pass/pr-lists.mjs');

const REPO = 'acme/widgets';
const path = listsPath(join(T, 'cache'), REPO);
// A fake gh: each call logged as its --state and --json, answering `open` and `merged` with `prs`; `refuse`
// fails any read asking for reviewRequests, as a token that cannot read a team reviewer does (DS-1235), and
// `blip` fails the first such read with a server error.
const fake = ({ refuse = false, blip = false, fail = false, prs = { open: [{ number: 1 }], merged: [{ number: 2 }] } } = {}) => {
  const calls = [];
  const sent = [];
  const run = (what, args) => {
    const json = args[args.indexOf('--json') + 1];
    const state = args[args.indexOf('--state') + 1];
    calls.push(`${state} ${json.includes('reviewRequests') ? '+requests' : ''}`.trim());
    sent.push(json);
    if (fail) throw new Error(`${what}: HTTP 502`);
    if (refuse && json.includes('reviewRequests')) throw new Error(`${what}: GraphQL: Resource not accessible by integration (repository.pullRequests.nodes.0.reviewRequests)`);
    if (blip && json.includes('reviewRequests') && calls.length === 1) throw new Error(`${what}: HTTP 502`);
    return JSON.stringify(state === 'open' ? prs.open.map((p) => ({ ...p, ...(json.includes('reviewRequests') ? { reviewRequests: null } : {}) })) : prs.merged);
  };
  return { calls, sent, run };
};
let clock = Date.parse('2026-12-13T10:00:00Z');
const now = () => clock;

t('the file is the repo\'s, under the cache directory', path, join(T, 'cache', 'pr-lists', 'acme__widgets.json'));
t('no cache directory or no repo keeps nothing', [listsPath(null, REPO), listsPath(join(T, 'c'), 'nope')], [null, null]);
{
  const gh = fake();
  const a = prLists({ repo: REPO, path, run: gh.run, now });
  t('the open list asks for the review requests', a.open(), { prs: [{ number: 1, reviewRequests: [] }], reviewsUnread: false });
  t('the merged list', a.merged(), [{ number: 2 }]);
  t('each read once a pass', [a.open().prs.length, a.merged().length, gh.calls], [1, 1, ['open +requests', 'merged']]);
  clock += LIST_MS - 1000;
  const b = prLists({ repo: REPO, path, run: gh.run, now });
  t('another batch\'s pass inside LIST_MS reads both from the file, with no gh call', [b.open().prs, b.merged(), gh.calls.length], [[{ number: 1, reviewRequests: [] }], [{ number: 2 }], 2]);
  clock += 2000;
  const c = prLists({ repo: REPO, path, run: gh.run, now });
  c.open();
  t('past LIST_MS the list is read again', gh.calls.slice(2), ['open +requests']);
}
{
  clock += LIST_MS + 1;
  const gh = fake({ refuse: true });
  const a = prLists({ repo: REPO, path, run: gh.run, now });
  t('a token that cannot read the review requests: read again without them, and said', [a.open(), gh.calls], [{ prs: [{ number: 1 }], reviewsUnread: true }, ['open +requests', 'open']]);
  clock += LIST_MS + 1;
  const b = prLists({ repo: REPO, path, run: gh.run, now });
  b.open();
  t('the next read inside REVIEWS_UNREAD_MS goes without them: one call, not two', gh.calls.slice(2), ['open']);
  clock += REVIEWS_UNREAD_MS;
  prLists({ repo: REPO, path, run: gh.run, now }).open();
  t('past REVIEWS_UNREAD_MS they are asked for again', gh.calls.slice(3), ['open +requests', 'open']);
}
{
  clock += REVIEWS_UNREAD_MS + 1;
  const gh = fake({ blip: true });
  const a = prLists({ repo: REPO, path, run: gh.run, now });
  t('a server error on the read with the review requests leaves them out of that read alone', [a.open(), gh.calls], [{ prs: [{ number: 1 }], reviewsUnread: true }, ['open +requests', 'open']]);
  clock += LIST_MS + 1;
  prLists({ repo: REPO, path, run: gh.run, now }).open();
  t('so the next read asks for them again', gh.calls.slice(2), ['open +requests']);
}
{
  clock += LIST_MS + 1;
  const gh = fake();
  prLists({ repo: REPO, path, run: gh.run, now }).open();
  t('the open list asks gh for the fields the pass reads from it', gh.sent[0].split(',').filter((f) => ['number', 'headRefName', 'headRefOid', 'baseRefName', 'isCrossRepository', 'title', 'author', 'body'].includes(f)).length, 8);
}
{
  // A worker opens or merges its PR in its own process, which never drops the file: a reader acting on
  // finding none reads the list live before it takes the kept copy's word.
  clock += LIST_MS + 1;
  const before = fake();
  const p = prLists({ repo: REPO, path, run: before.run, now });
  p.open();
  p.merged();
  const gh = fake({ prs: { open: [{ number: 1 }, { number: 3 }], merged: [{ number: 2 }, { number: 4 }] } });
  const a = prLists({ repo: REPO, path, run: gh.run, now });
  const three = (l) => l.prs.filter((x) => x.number === 3);
  t('a kept copy that has what is asked for is taken, with no gh call', [a.openConfirmed((l) => l.prs.filter((x) => x.number === 1)).length, gh.calls], [1, []]);
  t('one that finds none is read again live, and the live list has it', [a.openConfirmed(three), gh.calls], [[{ number: 3, reviewRequests: [] }], ['open +requests']]);
  t('the live read is kept for the pass: a later miss, and the plain list, read nothing more', [a.openConfirmed((l) => l.prs.filter((x) => x.number === 9)), a.open().prs.length, gh.calls.length], [[], 2, 1]);
  t('and written for the other passes', prLists({ repo: REPO, path, run: gh.run, now }).open().prs.length, 2);
  t('the merged list the same way', [a.mergedConfirmed((l) => l.find((x) => x.number === 4) ?? null), gh.calls.slice(1)], [{ number: 4 }, ['merged']]);
  const c = fake();
  const fresh = prLists({ repo: REPO, path: null, run: c.run, now });
  t('a list this pass read live is not read again on a miss', [fresh.mergedConfirmed(() => null), c.calls], [null, ['merged']]);
}
{
  clock += REVIEWS_UNREAD_MS + 1;
  const gh = fake();
  const a = prLists({ repo: REPO, path, run: gh.run, now });
  a.open();
  a.wrote('gh', ['pr', 'comment', '5']);
  a.wrote('git', ['push']);
  t('a write that opens, closes or merges no PR keeps the file', existsSync(path), true);
  a.wrote('gh', ['pr', 'create', '--draft']);
  t('the pass\'s own gh pr create drops it', existsSync(path), false);
  a.open();
  t('so its next read is live', gh.calls, ['open +requests', 'open +requests']);
  for (const w of ['close', 'reopen', 'merge']) { a.open(); a.wrote('gh', ['pr', w, '7']); t(`gh pr ${w} drops it too`, existsSync(path), false); }
}
{
  const gh = fake({ fail: true });
  const a = prLists({ repo: REPO, path: null, run: gh.run, now });
  let said = [];
  for (let i = 0; i < 2; i++) try { a.merged(); } catch (e) { said.push(e.message); }
  t('a failed read throws, and throws again with no second read', [said, gh.calls], [['gh pr list --state merged: HTTP 502', 'gh pr list --state merged: HTTP 502'], ['merged']]);
  const odd = prLists({ repo: REPO, path: null, run: () => '{"x":1}', now });
  said = [];
  try { odd.open(); } catch (e) { said.push(e.message); }
  t('an open list that is not a list throws; a merged one reads as empty', [said, odd.merged()], [['gh pr list --state open: not a PR list'], []]);
}

// Given the pass's change reads (pr-changes.mjs), a list is read in full once and then kept as GitHub has it.
{
  const cp = join(T, 'cache-changes', 'l.json');
  let rows = [], unread = false, again = 0, later = null;
  // `later`: PRs that changed after the pass's first change read, seen only by one made since.
  const changes = { mark: () => (unread ? null : clock), since: (m) => (unread ? null : rows.filter((r) => r.updated > m)), again: () => { again++; }, within: () => { rows = later ?? rows; } };
  const row = (n, state, more = {}) => ({ number: n, state, title: `t${n}`, html_url: `u${n}`, body: null, created_at: 'c', merged_at: state === 'MERGED' ? 'm' : null, updated: clock,
    user: { login: 'me', type: 'User' }, head: { ref: `b${n}`, sha: `h${n}`, repo: { full_name: REPO } }, base: { ref: 'main', repo: { full_name: REPO } }, requested_reviewers: [], requested_teams: [], ...more });
  const gh = fake();
  const pass = () => { clock += 60 * 1000; return prLists({ repo: REPO, path: cp, run: gh.run, changes, now }); };
  const missing = (l) => (l.prs ?? l).filter((p) => p.number === 99);
  const first = pass();
  first.openConfirmed(missing);
  first.mergedConfirmed(missing);
  t('with change reads, the first pass reads each list once', gh.calls, ['open +requests', 'merged']);
  for (let i = 0; i < 3; i++) { const p = pass(); p.openConfirmed(missing); p.mergedConfirmed(missing); p.open(); }
  clock += LIST_MS;
  pass().openConfirmed(missing);
  t('AC2 later passes that find none read neither again, past LIST_MS too', gh.calls.length, 2);
  clock += 60 * 1000;
  rows = [row(3, 'OPEN', { user: { login: 'robo[bot]', type: 'Bot' }, requested_reviewers: [{ login: 'ann', type: 'User' }], requested_teams: [{ name: 'Core', slug: 'core' }] }), row(4, 'MERGED'), row(1, 'CLOSED')];
  let p = pass();
  t('a PR opened since is found on a miss, as gh prints it, and one closed is gone', [p.openConfirmed((l) => l.prs.filter((x) => x.number === 3)), p.open().prs.map((x) => x.number), gh.calls.length],
    [[{ number: 3, title: 't3', url: 'u3', headRefName: 'b3', headRefOid: 'h3', baseRefName: 'main', body: '', createdAt: 'c', author: { is_bot: true, login: 'app/robo' }, isCrossRepository: false,
      reviewRequests: [{ __typename: 'User', login: 'ann' }, { __typename: 'Team', name: 'Core', slug: 'core' }] }], [3], 2]);
  t('one merged since is in the merged list', [p.mergedConfirmed((l) => l.find((x) => x.number === 4) ?? null)?.headRefName, gh.calls.length], ['b4', 2]);
  p = pass();
  p.wrote('gh', ['pr', 'create']);
  rows = [row(5, 'OPEN', { head: { ref: 'b5', sha: 'h5', repo: null } })];
  t('the pass\'s own create puts the new PR in with no list read, a deleted fork\'s as another repo\'s', [p.open().prs.map((x) => [x.number, x.isCrossRepository]), again, gh.calls.length], [[[5, true], [3, false]], 1, 2]);
  p = pass();
  p.open();
  later = [row(99, 'OPEN')];
  t('a PR another process opened after the pass\'s first change read is found on a miss', [p.openConfirmed(missing).map((x) => x.number), gh.calls.length], [[99], 2]);
  clock += LIST_MS;
  p = pass();
  p.merged();
  clock += 1000;
  later = [row(99, 'MERGED')];
  t('and one merged since, by a list past LIST_MS patched earlier in the pass', [p.mergedConfirmed(missing).map((x) => x.number), gh.calls.length], [[99], 2]);
  p.open();
  clock += 1000;
  later = [row(98, 'OPEN')];
  t('the list a step acts on is as it is now, though a PR it wants is in the one held', [p.openNow().prs.some((x) => x.number === 98), gh.calls.length], [true, 2]);
  later = null;
  unread = true;
  pass().openConfirmed(missing);
  t('where the changes cannot be told, a miss reads the list live as before', gh.calls.slice(2), ['open +requests']);
  unread = false;
  clock += LIST_MS;
  pass().open();
  clock += FULL_MS - LIST_MS;
  pass().open();
  t('it is kept up to FULL_MS', gh.calls.length, 4);
  clock += LIST_MS;
  pass().open();
  t('and past that read in full again', gh.calls.length, 5);
}

// Whether a blocker's code landed (intake.mjs blockerTruth) is read through the pass's lists: the open one
// it already has, and the merged and closed ones kept and patched as it is.
{
  const { blockerTruth, readThrough, unpromotedBase } = await import('../desk/bin/intake.mjs');
  let rows = [];
  const changes = { mark: () => clock, since: (m) => rows.filter((r) => r.updated > m), again: () => {}, within: () => {} };
  const at = (n, state, more = {}) => ({ number: n, state, title: `A-${n} x`, headRefName: `b${n}`, headRefOid: '', baseRefName: 'main', author: { login: 'me' }, mergeCommit: null, mergedAt: null, createdAt: 'c', ...more });
  const prs = { open: [at(1, 'OPEN')], merged: [at(2, 'MERGED', { mergedAt: '2026-12-01T00:00:00Z' })], closed: [at(3, 'CLOSED'), at(2, 'MERGED')] };
  const calls = [];
  const run = (what, args) => { const s = args[args.indexOf('--state') + 1]; calls.push(s); return JSON.stringify(prs[s]); };
  const cp = join(T, 'cache-blockers', 'l.json');
  const pass = () => { clock += 60 * 1000; const l = prLists({ repo: REPO, path: cp, run, changes, now }); l.open(); return l; };
  const p = pass();
  t('AC2 the blocker read\'s open PRs are the pass\'s own list, and its merged and closed ones are read once', [p.inState('open').map((x) => [x.number, x.state]), p.inState('merged').map((x) => x.number), p.inState('closed').map((x) => x.number), calls],
    [[[1, 'OPEN']], [2], [3], ['open', 'merged', 'closed']]);
  clock += LIST_MS;
  clock += 1000;
  rows = [{ number: 1, state: 'MERGED', title: 'A-1 x', html_url: 'u1', created_at: 'c', merged_at: '2026-12-02T00:00:00Z', merge_commit_sha: 'm1', updated: clock + 1, user: { login: 'me', type: 'User' }, head: { ref: 'b1', sha: 'h1' }, base: { ref: 'feat/x' } }];
  const later = pass();
  t('a later pass reads none again, and one merged since moves from the open list to the merged one with its merge commit',
    [later.inState('open'), later.inState('merged').map((x) => [x.number, x.state, x.baseRefName, x.mergeCommit?.oid ?? null]), later.inState('closed').map((x) => x.number), calls.length], [[], [[2, 'MERGED', 'main', null], [1, 'MERGED', 'feat/x', 'm1']], [3], 3]);
  t('with no change reads it holds none, and intake reads its own', prLists({ repo: REPO, path: null, run, now }).inState('open'), undefined);

  const where = { repo: REPO, root: T }, asked = [];
  readThrough({ inState: (repo, s) => (repo === REPO ? later.inState(s) : undefined), gh: (args) => { asked.push(args.join(' ')); return '[]'; } });
  t('a blocker merged into main has landed there, with no gh call', [blockerTruth('A-2', 'main', 'main', where), asked], [{ landed: true, onBase: true, open: [] }, []]);
  t('one merged into a feature branch has not, asked through the pass\'s kept reads', [blockerTruth('A-1', 'main', 'main', where).landed, asked],
    [false, [`pr list --repo ${REPO} --state merged --head feat/x --base main --json number,mergedAt --limit 50`]]);
  readThrough({ inState: () => { throw new Error('HTTP 502'); }, gh: () => null });
  t('a list the pass could not read leaves a blocker unread, never landed', blockerTruth('B-1', 'main', 'main', { repo: 'acme/other', root: T }), { landed: null, onBase: null, open: [] });

  // The feature branch's own open promotion PR, found in the pass's list and read as any PR of it.
  readThrough({
    inState: (_r, s) => ({ open: [at(8, 'OPEN', { headRefName: 'feat/y' })], merged: [at(9, 'MERGED', { baseRefName: 'feat/y', mergedAt: '2026-12-03T00:00:00Z' })], closed: [] })[s],
    gh: (args) => { asked.push(args.slice(0, 3).join(' ')); return '[]'; },
    view: (n) => { asked.push(`view ${n}`); return { isDraft: true, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [] }; },
  });
  asked.length = 0;
  t('the promotion PR a blocker waits on is found in that list too, and only it is viewed', [unpromotedBase('A-9', 'main')?.pr ?? null, asked], [8, ['pr list --repo', 'view 8']]);
  readThrough(null);
}

// The free-slot listing's merged PRs into a base, and the files of the recent ones: a merged PR's files are
// listed once, and again only when another has merged.
{
  let rows = [], clockNow = clock;
  const changes = { mark: () => clockNow, since: (m) => rows.filter((r) => r.updated > m), again: () => {}, within: () => {} };
  const pr = (n, base, mergedAt) => ({ number: n, state: 'MERGED', title: `A-${n} x`, headRefName: `b${n}`, baseRefName: base, mergedAt });
  const prs = [pr(9, 'feat/x', '2026-12-05T00:00:00Z'), pr(8, 'main', '2026-12-05T00:00:00Z'), pr(2, 'main', '2026-12-04T00:00:00Z'), pr(1, 'main', '2026-11-01T00:00:00Z')];
  let filed = [{ number: 8, files: [{ path: 'a.mjs' }] }];
  const calls = [];
  const run = (what, args) => { const files = args.includes('number,files'); calls.push(files ? 'files' : 'merged'); return JSON.stringify(files ? filed : prs); };
  const pass = () => { clockNow += 60 * 1000; return prLists({ repo: REPO, path: join(T, 'cache-files', 'l.json'), run, changes, now: () => clockNow }); };
  const since = new Date('2026-12-01T00:00:00Z');
  const files = (l) => l.mergedFiles('main', since, 100).map((p) => [p.number, p.files]);
  const a = pass();
  t('DS-1915 the merged PRs into a base, and those merged since a date with their files, one past the list\'s end with none',
    [a.mergedNow('main').map((p) => p.number), files(a), calls], [[8, 2, 1], [[8, ['a.mjs']], [2, []]], ['merged', 'files']]);
  t('DS-1915 a later pass with no merge since lists neither again', [files(pass()), calls.length], [[[8, ['a.mjs']], [2, []]], 2]);
  const b = pass();
  b.mergedNow('main');
  rows = [{ number: 10, state: 'MERGED', title: 'A-10 x', created_at: 'c', merged_at: '2026-12-06T00:00:00Z', updated: clockNow + 1, user: { login: 'me', type: 'User' }, head: { ref: 'b10' }, base: { ref: 'main' } }];
  t('DS-1915 one merged since the pass\'s last look is there at the next', b.mergedNow('main').map((p) => p.number), [10, 8, 2, 1]);
  t('DS-1915 one the files list does not show yet is left out, and asked for again', [files(b), files(b), calls.slice(2)], [[[8, ['a.mjs']], [2, []]], [[8, ['a.mjs']], [2, []]], ['files', 'files']]);
  filed = [{ number: 10, files: [{ path: 'b.mjs' }] }, ...filed];
  t('DS-1915 and once it does, its files are kept', [files(b)[0], files(b)[0], calls.length], [[10, ['b.mjs']], [10, ['b.mjs']], 5]);
  t('DS-1915 with no change reads it holds neither, and the listing reads its own', [prLists({ repo: REPO, path: null, run, now }).mergedNow('main'), prLists({ repo: REPO, path: null, run, now }).mergedFiles('main', since, 100)], [undefined, undefined]);
}

// The advance step's open PR from a ticket's branch comes from the shared list, not a per-branch read.
{
  const open = [{ number: 7, headRefName: 'fix/A-1', isCrossRepository: true }, { number: 8, headRefName: 'fix/A-1', isCrossRepository: false }, { number: 9, headRefName: 'fix/B-1' }];
  const gh = fake({ prs: { open, merged: [] } });
  const bp = join(T, 'cache-branch', 'l.json');
  const a = prLists({ repo: REPO, path: bp, run: gh.run, now });
  t('the open PR from a branch, not a fork\'s, by number as gh pr list --head prints it', [branchPrOf(a, 'fix/A-1'), branchPrOf(a, 'fix/B-1')], ['8', '9']);
  t('one list read serves every branch in the pass, none per branch', gh.calls, ['open +requests']);
  const b = prLists({ repo: REPO, path: bp, run: gh.run, now });
  t('a branch the kept copy has no PR from is read live once, then found empty', [branchPrOf(b, 'fix/C-1'), branchPrOf(b, 'fix/D-1'), gh.calls.length], ['', '', 2]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
