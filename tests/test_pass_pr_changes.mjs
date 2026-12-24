// suite: pass PR changes (which PRs changed since an earlier pass read them, and the reads kept on that)
// layer: L1
// covers: desk/bin/pass/pr-changes.mjs
// A fake GitHub whose PRs carry an updated_at, answering the change read as REST does, with an ETag and a
// 304 while nothing moved. Each `pass()` opens the kept reads afresh from disk, as the next pass does.
// No process starts: `run` is a stub.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-changes-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
const { prChanges, keptReads, keptIn, changesDir, PAGE, SETTLE_MS, PROVEN_MS } = await import('../desk/bin/pass/pr-changes.mjs');

const REPO = 'acme/widgets';
const MIN = 60 * 1000;
let clock = Date.parse('2026-12-20T10:00:00Z');
const now = () => clock;
let dirs = 0;

function github(prs) {
  const calls = { asked: 0, free: 0 };
  const rest = () => Object.values(prs).sort((a, b) => b.updated - a.updated).slice(0, PAGE).map((p) => ({ number: p.n, state: p.state === 'OPEN' ? 'open' : 'closed',
    merged_at: p.state === 'MERGED' ? new Date(p.updated).toISOString() : null, updated_at: new Date(p.updated).toISOString(), head: { ref: p.branch } }));
  return {
    prs, calls, down: false,
    touch(n, more = {}) { prs[n] = { ...prs[n], ...more, updated: clock }; },
    run(args) {
      calls.asked++;
      if (this.down) return { status: 1, stdout: '' };
      const body = JSON.stringify(rest()), etag = `"${createHash('sha256').update(body).digest('hex')}"`;
      if (args.includes(`If-None-Match: ${etag}`)) { calls.free++; return { status: 1, stdout: `HTTP/2.0 304 Not Modified\r\nEtag: ${etag}\r\n\r\n` }; }
      return { status: 0, stdout: `HTTP/2.0 200 OK\r\nEtag: ${etag}\r\n\r\n${body}` };
    },
  };
}
const pr = (n, more = {}) => ({ n, state: 'OPEN', branch: `b${n}`, updated: clock - 60 * MIN - n, ...more });
const world = (list) => {
  const gh = github(Object.fromEntries(list.map((p) => [p.n, p])));
  const dir = join(T, `d${++dirs}`);
  const live = [];
  // One pass: `read(args, opts)` answers from what is kept, else runs gh, as pass.mjs shOut does.
  const pass = (more = {}) => {
    clock += MIN;
    const changes = prChanges({ repo: REPO, path: join(dir, 'newest.json'), run: (a) => gh.run(a), now });
    const kept = keptReads({ repo: REPO, path: join(dir, 'reads.json'), changes, now, ...more });
    const read = (args, opts = {}) => {
      const had = kept.before(args, opts);
      if (had !== undefined) return had;
      live.push(args.slice(0, 3).join(' '));
      let out;
      if (args[1] === 'view') {
        const p = gh.prs[args[2]], all = { state: p.state, isDraft: false, headRefOid: `h${p.updated}`, mergedAt: p.mergedAt ?? null, reviews: [], comments: [], body: '', statusCheckRollup: [], mergeCommit: null, commits: [] };
        out = args.includes('--jq') ? p.state : JSON.stringify(Object.fromEntries(args[6].split(',').map((f) => [f, all[f]])));
      } else out = String(Object.values(gh.prs).find((p) => p.branch === args[args.indexOf('--head') + 1])?.n ?? '');
      kept.after(args, out, opts);
      return out;
    };
    return { changes, kept, read };
  };
  return { gh, pass, live, took: () => live.splice(0) };
};
const view = (n, fields, ...more) => ['pr', 'view', String(n), '--repo', REPO, '--json', fields, ...more];
const list = (branch, fields = 'number') => ['pr', 'list', '--repo', REPO, '--head', branch, '--state', 'merged', '--json', fields, '-q', '.[0].number'];

t('the files are the repo\'s own, and none without a cache directory or a repo', [changesDir('/c', REPO), changesDir(null, REPO), changesDir('/c', 'nope')], ['/c/pr-changes/acme__widgets', null, null]);
{
  const w = world([pr(1), pr(2)]);
  w.pass().read(view(1, 'state,mergedAt'));
  t('a first read is made', w.took(), ['pr view 1']);
  const again = w.pass();
  t('the next pass, the PR unchanged, answers it with no read of the PR, on a change read GitHub does not count',
    [again.read(view(1, 'state,mergedAt')), w.took(), w.gh.calls.free], [JSON.stringify({ state: 'OPEN', mergedAt: null }), [], 1]);
  w.gh.touch(2);
  w.pass().read(view(1, 'state,mergedAt'));
  t('another PR changing leaves it kept', w.took(), []);
  clock += MIN;
  w.gh.touch(1, { state: 'CLOSED' });
  t('the PR changed: read again, and the new answer given', [w.pass().read(view(1, 'state,mergedAt')), w.took()], [JSON.stringify({ state: 'CLOSED', mergedAt: null }), ['pr view 1']]);
  w.pass().read(view(1, 'state,mergedAt'));
  w.took();
  w.pass().read(view(1, 'state,mergedAt'));
  t('and kept again from there', w.took(), []);
  w.pass().read(view(1, 'state,headRefOid'));
  const p = w.pass();
  p.read(view(1, 'state,headRefOid'));
  p.read(view(1, 'state,mergedAt'));
  p.read(view(1, 'state', '--jq', '.state'));
  t('a read of one more field is made once, and both reads stand after it', w.took(), ['pr view 1']);
}
{
  const w = world([pr(1)]);
  w.pass().read(view(1, 'headRefOid,statusCheckRollup'));
  w.pass().read(view(1, 'headRefOid,statusCheckRollup'));
  t('an open PR\'s checks are never answered from a kept read: they move without the PR', w.took().length, 2);
  w.pass().read(view(1, 'state,comments'));
  w.pass().read(view(1, 'state,comments'));
  t('nor its comments, for a caller that does not take them as proven', w.took().length, 2);
  w.pass().read(view(1, 'state,comments'), { proven: true });
  w.pass().read(view(1, 'state,comments'), { proven: true });
  t('a caller that does is answered while the PR is unchanged', w.took(), ['pr view 1']);
  const p = w.pass();
  p.changes.mark();
  w.gh.touch(1);
  clock += PROVEN_MS + 1000;
  p.read(view(1, 'state,comments'), { proven: true });
  t('on a change read just made, not the pass\'s earlier one', w.took(), ['pr view 1']);
}
{
  const w = world([pr(1, { state: 'MERGED' })]);
  w.pass().read(view(1, 'state,mergeCommit,statusCheckRollup'));
  w.gh.touch(1);
  w.gh.down = true;
  w.pass().read(view(1, 'state,mergeCommit,statusCheckRollup'));
  t('a merged PR is read once for good, whatever is said on it after', w.took(), ['pr view 1']);
}
{
  const w = world([pr(1)]);
  w.pass().read(view(1, 'state,mergedAt'));
  const p = w.pass();
  p.changes.mark();
  w.gh.touch(1, { state: 'MERGED', mergedAt: '2026-12-20T10:05:00Z' });
  p.read(view(1, 'state,headRefOid'));
  t('a PR merged between the change read and a read of another field keeps nothing read while it was open',
    w.pass().read(view(1, 'state,mergedAt')), JSON.stringify({ state: 'MERGED', mergedAt: '2026-12-20T10:05:00Z' }));
}
{
  const w = world([pr(1), pr(2)]);
  w.pass().read(list('b9'));
  w.pass().read(list('b9'));
  t('a branch with no PR is listed once', w.took(), ['pr list --repo']);
  clock += MIN;
  w.gh.prs[9] = pr(9, { updated: clock });
  t('and again once a PR from it shows', [w.pass().read(list('b9')), w.took()], ['9', ['pr list --repo']]);
  w.pass().read(list('b1', 'number,statusCheckRollup'));
  w.pass().read(list('b1', 'number,statusCheckRollup'));
  t('a list with checks is not kept', w.took().length, 2);
}
{
  const w = world([pr(1), pr(2)]);
  w.pass().read(view(1, 'state'));
  w.took();
  w.gh.down = true;
  w.pass().read(view(1, 'state'));
  w.pass().read(view(1, 'state'));
  t('a change read that failed proves nothing: each pass reads the PR', w.took().length, 2);
  w.gh.down = false;
  w.pass().read(view(1, 'state'));
  t('and the read kept before it stands once GitHub answers', w.took(), []);
}
{
  const w = world(Array.from({ length: PAGE + 5 }, (_, i) => pr(i + 1)));
  w.pass().read(view(1, 'state'));
  w.took();
  clock += 10 * MIN;
  for (let n = 2; n <= PAGE + 1; n++) w.gh.touch(n);
  w.pass().read(view(1, 'state'));
  t('more PRs changed than one change read lists: what changed is unknown, so it is read', w.took(), ['pr view 1']);
  for (let n = 2; n <= PAGE + 1; n++) { clock += 2 * MIN; w.gh.touch(n); clock += 2 * MIN; w.pass().read(view(1, 'state')); }
  t('as many changing one after another, a pass between each, leaves it kept', w.took(), []);
}
{
  const w = world([pr(1)]);
  w.gh.prs[1].updated = clock + MIN - 10 * 1000; // ten seconds before the first pass's change read
  for (let i = 0; i < 3; i++) w.pass().read(view(1, 'state'));
  t(`a PR updated within ${SETTLE_MS / 1000}s of the change read reads as changed once more, in case GitHub was still to show an update`, w.took().length, 2);
}
{
  const reads = (write, more) => {
    const w = world([pr(1), pr(2)]);
    const all = [view(1, 'state'), view(2, 'state,headRefOid'), list('b1')];
    const first = w.pass();
    all.forEach((a) => first.read(a));
    w.took();
    const p = w.pass(more);
    write(p.kept);
    return all.map((a) => { p.read(a); return w.took().length; });
  };
  t('after the pass\'s own write to one PR, that PR and the branch lists are read live', reads((k) => k.wrote('gh', ['pr', 'close', '1', '--repo', REPO])), [1, 0, 1]);
  t('after its push, what a push moves is, and that branch\'s list', reads((k) => k.wrote('git', ['-C', '/r', 'push', 'origin', 'x:refs/heads/b1'])), [0, 1, 1]);
  const branchOf = (n) => `b${n}`;
  t('a PR known to be from another branch keeps its head through a push, and one from the pushed branch does not',
    [reads((k) => k.pushed('b1'), { branchOf }), reads((k) => k.pushed('b2'), { branchOf })], [[0, 0, 1], [0, 1, 0]]);
  t('after a PR it opened, the same', reads((k) => k.wrote('gh', ['pr', 'create', '--head', 'b1'])), [0, 1, 1]);
  t('after a merge, or a push naming no branch, everything is', [reads((k) => k.wrote('gh', ['pr', 'merge', '1'])), reads((k) => k.wrote('git', ['push']))], [[1, 1, 1], [1, 1, 1]]);
  t('a rerun changes none of it', reads((k) => k.wrote('gh', ['run', 'rerun', '9'])), [0, 0, 0]);
}

{
  const w = world([pr(1)]);
  let ran = 0;
  const read = () => { ran++; return '{"state":"OPEN"}'; };
  const through = (dir) => keptIn(dir, REPO, { run: (a) => w.gh.run(a), now }).through(view(1, 'state'), read);
  const said = [through(join(T, 'cache')), through(join(T, 'cache'))];
  t('a read through what is kept is made once over two passes', [said, ran], [['{"state":"OPEN"}', '{"state":"OPEN"}'], 1]);
  t('and with nowhere to keep it, each time', [through(null), ran], ['{"state":"OPEN"}', 2]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
