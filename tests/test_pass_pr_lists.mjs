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
const { prLists, listsPath, branchPrOf, LIST_MS, REVIEWS_UNREAD_MS } = await import('../desk/bin/pass/pr-lists.mjs');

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
