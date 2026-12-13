// suite: revert-first (a merge red on a lane that runs only after merge: re-run once, judged, shadow-logged)
// layer: L2
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { revertFirstMode, revertFirstStep, revertFirstDue, judge, revertVerdict, runnerOnly, readState, landings, ghIo } from '../desk/bin/revert-first.mjs';
import { scratch } from './scratch.mjs';
let fails = 0;
const t = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-11-29T12:00:00Z');
const H = 3_600_000;
const M = 'a'.repeat(40), P = 'b'.repeat(40);
const queue = { tickets: { 'DS-1': { merged_at: new Date(NOW - 2 * H).toISOString(), pr_status: { pr: 12, merge_commit: M, base: 'main' } } } };

// The runs GitHub would give: tests (ran on the PR too, workflow 1) and macOS (push only, workflow 2).
const run = (id, wf, conclusion, attempt = 1, name = wf === 1 ? 'tests' : 'nightly-macos') => ({ id, name, workflow_id: wf, status: conclusion ? 'completed' : 'in_progress', conclusion, attempt, url: `https://github.com/o/r/actions/runs/${id}` });
const codeFail = { jobs: [{ name: 'shard 1/4', conclusion: 'failure', databaseId: 7, steps: [{ name: 'Run tests', conclusion: 'failure' }] }] };
const timeoutFail = { jobs: [{ name: 'shard 1/4', conclusion: 'timed_out', databaseId: 7, steps: [] }] };

// An io whose reads are set per test, recording what was written.
function stubIo({ runs, parentRuns = [run(90, 1, 'success'), run(91, 2, 'success')], pr = [1], views = {}, revertable = { later: [], clean: true }, rerun = () => true } = {}) {
  const io = { reran: [], logged: [], saved: null, reads: 0 };
  Object.assign(io, {
    runs: (sha) => { io.reads++; return sha === M ? runs() : sha === P ? parentRuns : null; },
    prWorkflows: () => pr,
    parent: () => P,
    view: (id) => views[id] ?? codeFail,
    notes: () => [],
    rerun: (id) => { io.reran.push(id); return rerun(id); },
    revertable: () => revertable,
    log: (l) => io.logged.push(l),
    save: (k) => { io.saved = k; },
  });
  return io;
}
const passes = (state, io, { mode = 'shadow', perm = 'yes', times = 1 } = {}) => {
  let lines = [];
  for (let i = 0; i < times; i++) {
    lines = lines.concat(revertFirstStep({ state, queue, branch: 'main', mode, perm, io, now: NOW }));
    writeFileSync(join(state, 'revert-first.json'), JSON.stringify(io.saved));
  }
  return lines;
};

// The row.
t('the row is shadow when unset', revertFirstMode(null), 'shadow');
t('the row reads off, shadow and on, case-blind', ['OFF', 'shadow', 'On'].map(revertFirstMode), ['off', 'shadow', 'on']);
t('an unknown value is shadow', revertFirstMode('maybe'), 'shadow');
t('a row with another default passes it: unset or unknown is that default', [revertFirstMode(null, 'off'), revertFirstMode('maybe', 'off'), revertFirstMode('On', 'off')], ['off', 'off', 'on']);

// AC1: red on a post-merge lane, green at its first parent, still red after one re-run: a revert candidate.
{
  const state = scratch('revert-first-');
  let attempt = 1;
  const io = stubIo({ runs: () => [run(10, 1, 'success'), run(20, 2, 'failure', attempt)] });
  const first = passes(state, io);
  t('AC1 the failed post-merge lane is re-run once', io.reran, ['20']);
  t('AC1 the re-run is said', first.length === 1 && /re-run once/.test(first[0]), true);
  t('AC1 nothing is logged before the re-run ends', io.logged.length, 0);
  attempt = 2;
  const second = passes(state, io);
  t('AC1 not re-run a second time', io.reran, ['20']);
  t('AC1 one would-revert line is logged', io.logged.map((l) => [l.verdict, l.would, l.ticket, l.pr, l.sha, l.parent]), [['red', 'revert', 'DS-1', 12, M, P]]);
  t('AC1 the lane is named', io.logged[0].lanes, [{ name: 'nightly-macos', id: '20', url: 'https://github.com/o/r/actions/runs/20' }]);
  t('AC1 the pass says a revert would open', second.length === 1 && /at on, desk opens a revert of it/.test(second[0]), true);
  // AC7: at shadow only one line, and the merge settled so no later pass reads it again.
  const reads = io.reads;
  t('AC7 a later pass says nothing more', passes(state, io), []);
  t('AC7 and logs nothing more', io.logged.length, 1);
  t('AC7 and reads no runs', io.reads, reads);
  t('AC7 the merge is kept settled', readState(state).merges[M].settled.verdict, 'red');
}

// AC2: the re-run passes: no revert.
{
  const state = scratch('revert-first-');
  let st = ['failure', 1];
  const io = stubIo({ runs: () => [run(10, 1, 'success'), run(20, 2, st[0], st[1])] });
  passes(state, io);
  st = [null, 2];
  t('AC2 a re-run still going settles nothing', passes(state, io), []);
  st = ['success', 2];
  const lines = passes(state, io);
  t('AC2 a re-run that passes says no revert', lines, []);
  t('AC2 it is logged as passed on its re-run, with no revert', io.logged.map((l) => [l.verdict, l.would]), [['passed-on-rerun', null]]);
}

// AC3: every failed job is the runner's: re-run, and no revert.
{
  const state = scratch('revert-first-');
  let attempt = 1;
  const io = stubIo({ runs: () => [run(20, 2, 'failure', attempt)], views: { 20: timeoutFail } });
  passes(state, io);
  t('AC3 the runner-failed jobs are re-run', io.reran, ['20']);
  attempt = 2;
  t('AC3 failing again on the runner says no revert', passes(state, io), []);
  t('AC3 logged as the runner\'s', io.logged.map((l) => [l.verdict, l.would]), [['runner', null]]);
  t('runnerOnly: a timed-out job', runnerOnly(timeoutFail), true);
  t('runnerOnly: a failed setup step', runnerOnly({ jobs: [{ name: 'j', conclusion: 'failure', steps: [{ name: 'Install dependencies', conclusion: 'failure' }] }] }), true);
  t('runnerOnly: a killed runner', runnerOnly({ jobs: [{ name: 'j', conclusion: 'failure', databaseId: 3, steps: [] }] }, () => [{ annotation_level: 'failure', message: 'Process completed with exit code 137.' }]), true);
  t('runnerOnly: a failing test', runnerOnly(codeFail), false);
}

// AC4: a later commit on a file the merge changed, or a revert that does not apply: a repair.
t('AC4 a later commit touching its files is a repair', revertVerdict({ later: ['a.mjs'], clean: true }).would, 'repair');
t('AC4 a revert that does not apply is a repair', revertVerdict({ later: [], clean: false }).would, 'repair');
t('AC4 unread is a repair, never a revert', [revertVerdict({ later: null, clean: true }).would, revertVerdict({ later: [], clean: null }).would], ['repair', 'repair']);
t('AC4 clean and untouched is a revert', revertVerdict({ later: [], clean: true }).would, 'revert');
{
  const state = scratch('revert-first-');
  let attempt = 1;
  const io = stubIo({ runs: () => [run(20, 2, 'failure', attempt)], revertable: { later: ['desk/bin/a.mjs'], clean: true } });
  passes(state, io);
  attempt = 2;
  const lines = passes(state, io);
  t('AC4 the pass says a repair would be admitted', lines.length === 1 && /touches `desk\/bin\/a.mjs`.*at on, desk admits a repair/.test(lines[0]), true);
  t('AC4 logged as would-repair', io.logged.map((l) => [l.verdict, l.would]), [['red', 'repair']]);
}

// Not this rule's: a red tests lane (it ran on the PR), a lane already red at the parent, no rerun grant, off.
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(10, 1, 'failure'), run(20, 2, 'success')] });
  t('a red lane that ran on the PR is not re-run', [passes(state, io), io.reran, io.logged], [[], [], []]);
  t('and is settled', readState(state).merges[M].settled.verdict, 'not-post-merge');
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure')], parentRuns: [run(91, 2, 'failure')] });
  passes(state, io);
  t('a lane red at the first parent is not re-run', io.reran, []);
  t('and is logged as red before the merge', io.logged.map((l) => l.verdict), ['parent-red']);
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, null), run(10, 1, 'failure')] });
  passes(state, io);
  t('nothing is judged while a push run is still going', [io.reran, io.logged, readState(state).merges[M]?.settled ?? null], [[], [], null]);
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure')] });
  passes(state, io, { perm: 'ask' });
  t('without the ci-rerun grant it is not re-run', [io.reran, io.logged.map((l) => l.verdict)], [[], ['no-rerun']]);
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure')], rerun: () => 'HTTP 403' });
  const lines = passes(state, io);
  t('a refused re-run settles as not re-run and says so', [io.logged.map((l) => l.verdict), /refused it \(run 20: HTTP 403\)/.test(lines[0])], [['no-rerun'], true]);
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure')] });
  t('off reads nothing', [passes(state, io, { mode: 'off' }), io.reads, io.saved], [[], 0, null]);
}
{
  const state = scratch('revert-first-');
  const old = { tickets: { 'DS-1': { ...queue.tickets['DS-1'], merged_at: new Date(NOW - 30 * H).toISOString() } } };
  const io = stubIo({ runs: () => [run(20, 2, 'failure')] });
  t('a merge older than the window is not read', [revertFirstStep({ state, queue: old, branch: 'main', mode: 'shadow', perm: 'yes', io, now: NOW }), io.reads], [[], 0]);
}
t('judge waits on unread runs', judge(null, { runs: () => null }, { perm: 'yes' }).wait != null, true);
t('judge waits while GitHub lists no push run yet, never green', judge(null, { runs: () => [] }, { perm: 'yes' }), { wait: 'no push run on it yet' });

// A lane red at the parent does not hide one this merge turned red.
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure'), run(30, 3, 'failure', 1, 'deploy')], parentRuns: [run(91, 2, 'failure'), run(92, 3, 'success')] });
  passes(state, io);
  t('a newly red lane beside one red at the parent is re-run', io.reran, ['30']);
}
// One re-run refused and one started: judged on the one started.
{
  const state = scratch('revert-first-');
  let attempt = 1;
  const io = stubIo({ runs: () => [run(20, 2, 'failure', attempt), run(30, 3, 'failure', attempt, 'deploy')], parentRuns: [run(91, 2, 'success'), run(92, 3, 'success')], rerun: (id) => (id === '20' ? 'HTTP 403' : true) });
  const first = passes(state, io);
  t('a partly refused re-run keeps the started one', [readState(state).merges[M].reran, readState(state).merges[M].settled ?? null], [[{ id: '30', attempt: 1 }], null]);
  t('and says it is judged on the rest', /refused some \(run 20: HTTP 403\), so it is judged on the rest/.test(first[0]), true);
  attempt = 2;
  passes(state, io);
  t('and settles on it', io.logged.map((l) => [l.verdict, l.would, l.lanes.map((x) => x.id)]), [['red', 'revert', ['30']]]);
}
// Still waiting when the window ends: logged and settled, not dropped.
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [run(20, 2, 'failure'), run(40, 4, null, 1, 'deploy')] });
  passes(state, io);
  const late = { tickets: { 'DS-1': { ...queue.tickets['DS-1'], merged_at: new Date(NOW - 30 * H).toISOString() } } };
  const lines = revertFirstStep({ state, queue: late, branch: 'main', mode: 'shadow', perm: 'yes', io, now: NOW });
  t('a merge still waiting when the window ends is said', lines.length === 1 && /not judged, still waiting when its 24 hours ended: its push runs are still going/.test(lines[0]), true);
  t('and logged as unsettled', io.logged.map((l) => l.verdict), ['unsettled']);
  t('and kept settled', io.saved.merges[M].settled.verdict, 'unsettled');
}
{
  const state = scratch('revert-first-');
  const io = stubIo({ runs: () => [] });
  passes(state, io);
  t('a merge being judged makes a pass due', revertFirstDue({ state, now: NOW }), true);
  t('but one with no push run an hour on wakes nothing', revertFirstDue({ state, now: NOW + 2 * H }), false);
  const late = { tickets: { 'DS-1': { ...queue.tickets['DS-1'], merged_at: new Date(NOW - 30 * H).toISOString() } } };
  t('one that never had a push run settles unlogged at the window', [revertFirstStep({ state, queue: late, branch: 'main', mode: 'shadow', perm: 'yes', io, now: NOW }), io.logged], [[], []]);
  writeFileSync(join(state, 'revert-first.json'), JSON.stringify(io.saved));
  t('and no pass is due for it', revertFirstDue({ state, now: NOW }), false);
}
// A batch child merged into its feature branch is judged on the promotion that landed it on main.
{
  const C = 'c'.repeat(40);
  const child = (pr) => ({ merged_at: new Date(NOW - 5 * H).toISOString(), pr_status: { pr, merge_commit: 'd'.repeat(40), base: 'feat/x' } });
  const q = { tickets: { 'DS-2': child(21), 'DS-3': child(22) }, promotion: { pr: 30, merged_at: new Date(NOW - 2 * H).toISOString(), merge_commit: C } };
  t('promoted children land once, on the promotion', landings(q, 'main'), [{ sha: C, pr: 30, merged_at: q.promotion.merged_at, ticket: 'DS-2, DS-3' }]);
  t('a merge into the default branch lands on its own commit', landings(queue, 'main').map((l) => [l.sha, l.pr]), [[M, 12]]);
}

// ghIo.revertable on a real history: the revert's cleanliness and a later commit on its files.
{
  const dir = scratch('revert-first-git-');
  const src = join(dir, 'src'), work = join(dir, 'work');
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', cwd, ...a], { encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '-b', 'main', src]);
  const put = (f, s, msg) => { writeFileSync(join(src, f), s); git(src, 'add', f); git(src, 'commit', '-q', '-m', msg); return git(src, 'rev-parse', 'HEAD'); };
  put('a.txt', 'one\n', 'base'); put('b.txt', 'x\n', 'base b');
  const merge = put('a.txt', 'two\n', 'Merge pull request #12 from o/x');
  execFileSync('git', ['clone', '-q', src, work]);
  const io = ghIo({ state: dir, repo: 'o/r', branch: 'main', cwd: work, gh: () => { throw new Error('no gh'); } });
  t('ghIo: a merge nothing touched since reverts cleanly', io.revertable(merge), { later: [], clean: true });
  t('ghIo: its first parent is read from git', io.parent(merge), git(src, 'rev-parse', `${merge}^1`));
  put('b.txt', 'y\n', 'unrelated');
  const io2 = ghIo({ state: dir, repo: 'o/r', branch: 'main', cwd: work, gh: () => { throw new Error('no gh'); } });
  t('ghIo: a later commit on another file leaves it clean', io2.revertable(merge), { later: [], clean: true });
  put('a.txt', 'three\n', 'later on a.txt');
  const io3 = ghIo({ state: dir, repo: 'o/r', branch: 'main', cwd: work, gh: () => { throw new Error('no gh'); } });
  t('ghIo: a later commit on its file is named, and the revert conflicts', io3.revertable(merge), { later: ['a.txt'], clean: false });
  // A later merge on the branch that changes one of its files is named by its first-parent diff.
  const src2 = join(dir, 'src2'), work2 = join(dir, 'work2');
  execFileSync('git', ['init', '-q', '-b', 'main', src2]);
  const put2 = (f, s, msg) => { writeFileSync(join(src2, f), s); git(src2, 'add', f); git(src2, 'commit', '-q', '-m', msg); return git(src2, 'rev-parse', 'HEAD'); };
  put2('a.txt', '1\n2\n3\n4\n5\n6\n', 'base');
  const m2 = put2('a.txt', 'one\n2\n3\n4\n5\n6\n', 'Merge pull request #13 from o/y');
  git(src2, 'checkout', '-q', '-b', 'side');
  put2('a.txt', 'one\n2\n3\n4\n5\nsix\n', 'side edit');
  git(src2, 'checkout', '-q', 'main');
  git(src2, 'merge', '-q', '--no-ff', '-m', 'Merge pull request #14 from o/side', 'side');
  execFileSync('git', ['clone', '-q', src2, work2]);
  const io4 = ghIo({ state: dir, repo: 'o/r', branch: 'main', cwd: work2, gh: () => { throw new Error('no gh'); } });
  t('ghIo: a later merge on its file is named', io4.revertable(m2).later, ['a.txt']);
  const io5 = ghIo({ state: dir, repo: 'o/r', branch: 'main', cwd: join(dir, 'nowhere'), gh: () => { throw new Error('no gh'); } });
  t('ghIo: a fetch that fails reads as unread, never a clean revert', io5.revertable(m2), { later: null, clean: null });
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('all passed');
