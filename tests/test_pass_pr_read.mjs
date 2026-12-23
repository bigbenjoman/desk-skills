// suite: pass PR read (where the pass's status read of a PR takes its view from: the tick, the mirror or GitHub)
// layer: L1
// covers: desk/bin/pass/pr-read.mjs
// The tick's read answers a PR with no GitHub read unless its worker just finished; with no mirror the
// read is live, and only a first read this pass is live to compare. No process starts: `run` is a stub.
import { join } from 'node:path';
import { scratch } from './scratch.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const T = scratch('pass-pr-read-');
for (const k of Object.keys(process.env)) if (k.startsWith('DESK_')) delete process.env[k];
process.env.HOME = join(T, 'home');
process.env.DESK_HOME = join(T, 'home', '.claude', 'desk');
process.env.DESK_CONFIG_ROOT = join(T, 'config');
process.env.DESK_MACHINE = join(T, 'no-machine.md');
process.env.DESK_MIRROR_DIR = join(T, 'no-mirror');
const { prView, finishedAt, dropWritten, afterSync, rereadWhere } = await import('../desk/bin/pass/pr-read.mjs');

const args = ['pr', 'view', '7'];
const ticked = { state: 'OPEN', headRefOid: 'tick' };
const setup = (earlier) => {
  const calls = [];
  return {
    calls,
    o: { repo: 'o/r', args, tick: new Map([[7, ticked]]), before: () => earlier, run: (a, opts) => { calls.push([a, opts]); return JSON.stringify({ state: 'OPEN', headRefOid: 'live' }); } },
  };
};

let s = setup(undefined);
t('a PR the tick covers is its read, copied, with no GitHub read', [prView(7, s.o), s.calls.length], [{ v: ticked, copied: true, live: false }, 0]);
s = setup(undefined);
const r = prView(7, { ...s.o, finished: 0 });
t('a finished read drops the PR from the tick and reads it from GitHub, live', [r, s.calls.length, s.o.tick.has(7)], [{ v: { state: 'OPEN', headRefOid: 'live' }, copied: false, live: true }, 1, false]);
s = setup('answered');
t('a read this pass already made is not live to compare', prView(7, { ...s.o, finished: 0 })?.live, false);
s = setup(undefined);
s.o.run = () => 'not json';
t('an answer that does not parse is a failed read', prView(7, { ...s.o, finished: 0 }), null);
t('a ticket with no log has an unknown finish, 0', finishedAt(join(T, 'state'), 'X-1'), 0);

// ---- The pass's other PR views, and the undraft step's, from the tick ----
{
  const { tickAnswer, tickView, headMoved, TICK_SERVED, UNDRAFT_FIELDS } = await import('../desk/bin/pass/pr-read.mjs');
  const v = { state: 'OPEN', isDraft: true, headRefOid: 'h9', headRefName: 'b9', baseRefName: 'main', mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    reviews: [{ id: 'R1' }], statusCheckRollup: [], commits: [{ oid: 'h9' }], body: 'b', comments: [{ id: 'C1' }], mergedAt: null };
  const tick = new Map([[9, v]]);
  const view = (n, fields, ...more) => ['pr', 'view', String(n), '--repo', 'o/r', '--json', fields, ...more];
  t('a view of fields the tick holds is answered from it', tickAnswer(tick, 'o/r', 'gh', view(9, 'state,isDraft,mergedAt')), JSON.stringify({ state: 'OPEN', isDraft: true, mergedAt: null }));
  t('a --jq of one field prints that field', tickAnswer(tick, 'O/R', 'gh', view(9, 'state', '--jq', '.state')), 'OPEN');
  t('a body, comments or commits are never answered from the tick', ['body', 'headRefOid,comments', 'commits'].map((f) => tickAnswer(tick, 'o/r', 'gh', view(9, f))), [undefined, undefined, undefined]);
  t('a field the tick lacks, a PR it lacks, another repo or another command is run',
    [tickAnswer(tick, 'o/r', 'gh', view(9, 'state,title')), tickAnswer(tick, 'o/r', 'gh', view(8, 'state')), tickAnswer(tick, 'o/other', 'gh', view(9, 'state')),
      tickAnswer(tick, 'o/r', 'gh', ['pr', 'list', '--repo', 'o/r']), tickAnswer(tick, 'o/r', 'git', view(9, 'state')), tickAnswer(new Map(), 'o/r', 'gh', view(9, 'state'))],
    [undefined, undefined, undefined, undefined, undefined, undefined]);
  t('the undraft read takes the body and comments from the tick', tickView(tick, 9, UNDRAFT_FIELDS),
    Object.fromEntries(UNDRAFT_FIELDS.split(',').map((f) => [f, v[f]])));
  t('and notes the PR as read from it', TICK_SERVED.has(9), true);
  const old = { ...v };
  delete old.body;
  t('a tick view without the body (an older tick file) gives none, and the PR is read live', [tickView(new Map([[7, old]]), 7, UNDRAFT_FIELDS), TICK_SERVED.has(7)], [null, false]);
  const calls = [];
  const live = (out) => (args) => { calls.push(args.join(' ')); return { ok: true, out: JSON.stringify(out) }; };
  t('an undraft read from the tick, its head unmoved, goes on after one fresh read', [headMoved({ pr: 9, head: 'h9' }, live({ headRefOid: 'h9', isDraft: true }), 'o/r'), calls],
    [null, ['pr view 9 --repo o/r --json headRefOid,isDraft']]);
  t('its head moved since: no undraft', headMoved({ pr: 9, head: 'h9' }, live({ headRefOid: 'h10', isDraft: true }), 'o/r'),
    { ok: false, moved: true, out: 'its head moved to h10 since the supervisor tick\'s read' });
  t('out of draft already: no undraft', headMoved({ pr: 9, head: 'h9' }, live({ headRefOid: 'h9', isDraft: false }), 'o/r').moved, true);
  calls.length = 0;
  t('a PR read live, or a ready with no head (the epic PR), is not read again', [headMoved({ pr: 8, head: 'x' }, live({}), 'o/r'), headMoved({ pr: 9 }, live({}), 'o/r'), calls.length], [null, null, 0]);
  t('a fresh read that fails waits: the undraft is not decided on the tick\'s head alone', headMoved({ pr: 9, head: 'h9' }, () => ({ ok: false, out: 'HTTP 502' }), 'o/r'),
    { ok: false, moved: true, out: 'its head could not be confirmed since the supervisor tick\'s read (HTTP 502)' });
  t('so does one that does not parse, or gives no head or draft state', [() => ({ ok: true, out: 'nope' }), live({ isDraft: true }), live({ headRefOid: 'h9' })].map((f) => headMoved({ pr: 9, head: 'h9' }, f, 'o/r')?.moved),
    [true, true, true]);
  const { tickFields, tickOnBranch } = await import('../desk/bin/pass/pr-read.mjs');
  TICK_SERVED.clear();
  t('a first look at a PR\'s fields takes the body and comments from the tick, and leaves the undraft confirm alone',
    [tickFields(tick, 9, 'state,body,comments'), tickFields(tick, 8, 'state'), tickFields(new Map(), 9, 'state'), TICK_SERVED.has(9)],
    [{ state: 'OPEN', body: 'b', comments: [{ id: 'C1' }] }, null, null, false]);
  const branches = new Map([[3, { ...v, state: 'CLOSED', headRefName: 'b9' }], [9, v]]);
  t('the open PR from a branch is found in the tick, with its number, as gh pr list --head prints it',
    tickOnBranch(branches, 'b9', 'number,isDraft,headRefOid,statusCheckRollup'), { number: 9, isDraft: true, headRefOid: 'h9', statusCheckRollup: [] });
  t('a branch with no open PR in the tick, or a field it lacks, gives none: read live',
    [tickOnBranch(branches, 'other', 'number,headRefOid'), tickOnBranch(branches, 'b9', 'number,title'), tickOnBranch(new Map(), 'b9', 'number'), tickOnBranch(branches, '', 'number')],
    [null, null, null, null]);
}

// A PR the tick lacks is read into it, with the others dropped, in one query.
{
  const { PrTick, tickable } = await import('../desk/bin/pass/pr-read.mjs');
  const asked = [];
  const read = (numbers) => { asked.push(numbers); return { views: Object.fromEntries(numbers.filter((n) => n !== 99).map((n) => [n, { state: 'OPEN', n }])) }; };
  const views = () => new Map([[1, { state: 'OPEN' }], [2, { state: 'OPEN' }], [3, { state: 'OPEN' }]]);
  let tick = new PrTick(views(), read);
  t('a PR it holds asks nothing', [tick.topUp([1]), asked.length], [true, 0]);
  tick.delete(1);
  tick.delete(2);
  t('one it lacks is read with every other dropped so far', [tick.topUp([7]), asked, [...tick.keys()].sort()], [true, [[7, 1, 2]], [1, 2, 3, 7]]);
  t('one the query did not give is asked for once, then read live', [tick.topUp([99]), tick.topUp([99]), asked.length], [false, false, 2]);
  tick.clear();
  t('a cleared tick is read again whole', [tick.topUp([3]), asked.at(-1).length, tick.size], [true, 4, 4]);
  t('a query that throws leaves each PR to its live read', new PrTick(views(), () => { throw new Error('x'); }).topUp([7]), false);
  t('a pass with no tick asks nothing', new PrTick(new Map()).topUp([7]), false);
  tick = new PrTick(views(), read);
  s = setup(undefined);
  t('a finished PR is read after its worker\'s push by that query, not one by one', [prView(3, { ...s.o, tick, finished: 0 })?.v, s.calls.length], [{ state: 'OPEN', n: 3 }, 0]);
  const ask = (fields, repo = 'o/r') => tickable('o/r', 'gh', ['pr', 'view', '5', '--repo', repo, '--json', fields]);
  t('only a view of fields the batched read gives is one it can answer', [ask('state,statusCheckRollup'), ask('state,title'), ask('body'), ask('commits'), ask('state', 'o/x')], [5, null, null, null, null]);
}

// The tick's reads outlive the pass's own writes that cannot change them.
{
  const tick = () => new Map([[12, { state: 'OPEN' }], [13, { state: 'OPEN' }]]);
  const a = tick(); dropWritten(a, 'gh', ['pr', 'edit', '12', '--repo', 'acme/w', '--body', 'x']);
  t('a write to one PR drops only that PR from the tick', [...a.keys()], [13]);
  const b = tick(); dropWritten(b, 'git', ['-C', '/r', 'push', 'origin', 'b']);
  t('a push drops every PR', b.size, 0);
  const c = tick(); dropWritten(c, 'gh', ['pr', 'merge', '12', '--repo', 'acme/w']);
  t('a merge drops every PR', c.size, 0);
  const run = (id) => [{ detailsUrl: `https://github.com/acme/w/actions/runs/${id}/job/1` }];
  const branched = () => new Map([[12, { headRefName: 'x', baseRefName: 'main', statusCheckRollup: run(7) }], [13, { headRefName: 'y', baseRefName: 'x' }], [14, { headRefName: 'z', baseRefName: 'main' }]]);
  const left = (cmd, args) => { const m = branched(); dropWritten(m, cmd, args); return [...m.keys()]; };
  t('a push of a branch drops the PR from it and those into it', left('git', ['-C', '/r', '-c', 'core.hooksPath=/x', 'push', '--no-verify', 'origin', 'abc:refs/heads/x']), [14]);
  t('a push that names no branch, or two, drops every PR', [left('git', ['push']), left('git', ['push', 'origin', 'x', 'y'])], [[], []]);
  t('a PR created drops none', left('gh', ['pr', 'create', '--head', 'x']), [12, 13, 14]);
  t('a rerun drops the PR whose checks its run holds, or every PR where none does', [left('gh', ['run', 'rerun', '7', '--failed']), left('gh', ['run', 'rerun', '8'])], [[13, 14], []]);
  let cleared = 0;
  const clear = () => { cleared += 1; };
  const alls = [];
  afterSync({ ok: true, pushed: true }, (all) => alls.push(all));
  afterSync({ ok: false, reason: 'conflict' }, (all) => alls.push(all));
  afterSync({ ok: true, pushed: true, recreated: { at: 'a' } }, (all) => alls.push(all));
  t('a sync that pushed moved its base\'s PRs alone; one that failed or recreated the base may have moved any', alls, [false, true, true]);
  const r = afterSync({ ok: true, merged: 0, pushed: false, retried: false }, clear);
  t('a base sync that pushed nothing keeps the reads, and its result is given back', [cleared, r.ok], [0, true]);
  afterSync({ ok: true, merged: 2, pushed: true }, clear);
  afterSync({ ok: false, reason: 'conflict', files: ['a'] }, clear);
  afterSync({ ok: true, pushed: false, recreated: true }, clear);
  t('a sync that pushed, failed part-way or recreated the base drops them', cleared, 3);
  let reread = 0;
  const fresh = () => { reread += 1; return { pr: 5, state: 'OPEN', fresh: true }; };
  const red = (v) => v.unreadable || v.red;
  t('a read that decides no write stands', [rereadWhere({ pr: 5, red: false }, red, fresh), reread], [{ pr: 5, red: false }, 0]);
  t('a read that may decide a write is made fresh', [rereadWhere({ pr: 5, red: true }, red, fresh).fresh, rereadWhere({ pr: 5, unreadable: true }, red, fresh).fresh, reread], [true, true, 2]);
  t('no read, no reread', [rereadWhere(null, red, fresh), reread], [null, 2]);
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
