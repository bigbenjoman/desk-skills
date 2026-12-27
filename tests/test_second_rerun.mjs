// suite: second reruns (what each attempt of a rerun check failed on, the rule that skips a repeat, and its report)
// layer: L2
// covers: desk/bin/second-rerun.mjs desk/bin/pass/unfinished.mjs
// The job lists and annotations are the shapes GitHub gave for this repo's run 52103025064, three attempts, on
// 27 December 2026: a job carried into a later attempt has a new id and its old start time.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rerunRecords } from '../desk/bin/pass/unfinished.mjs';
import { recordReruns, reportLines, secondRerun, skipResults } from '../desk/bin/second-rerun.mjs';
import { scratch } from './scratch.mjs';

let fails = 0;
const j = (x) => JSON.stringify(x);
const t = (name, got, want) => { const ok = j(got) === j(want); if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${j(got)}${ok ? '' : ` (want ${j(want)})`}`); };

const HEAD = 'a'.repeat(40);
const S = scratch('second-rerun-');

// ---- the rule ---------------------------------------------------------------------------------------
{
  const at = (lines, o = {}) => [1, 2].map((attempt) => ({ run: '1', attempt, result: 'failure', lines, ...o }));
  const two = (a, b) => [{ run: '1', attempt: 1, result: 'failure', lines: a }, { run: '1', attempt: 2, result: 'failure', lines: b }];
  const rule = (o, flaky) => secondRerun(Object.keys(o), new Map(Object.entries(o)), flaky);
  t('AC2 every check failing the same way twice is a skip', rule({ a: at(['x failed']), b: at(['y failed']) }).skip, true);
  t('AC2 so are lines in another order, with other ids and times', rule({ a: two(['x failed (12ms)', 'run 123456 failed'], ['run 654321 failed', 'x failed (1.4s)']) }).skip, true);
  t('AC3 one check of two failing differently keeps the rerun', rule({ a: at(['x failed']), b: two(['y failed'], ['z failed']) }).why, '"b" failed differently on attempt 2');
  t('AC3 so does one whose lines could not be read', rule({ a: at(null) }).skip, false);
  t('AC3 so does one with a single attempt', rule({ a: at(['x failed']).slice(0, 1) }).skip, false);
  t('AC3 so does one with none, as a check with no run', rule({ a: [] }).skip, false);
  for (const result of ['cancelled', 'timed_out', 'success']) t(`AC3 so does one that ended ${result}`, rule({ a: at(['x failed'], { result }) }).skip, false);
  t('AC3 so does one its runner ended', rule({ a: at(['x failed'], { stopped: 'exit code 137' }) }).skip, false);
  t('AC3 so does a known flaky check', rule({ a: at(['x failed']) }, ['a']).skip, false);
  t('a check that only reports another job follows that job', rule({ 'shard 1': at(['x failed']), tests: at(['shards: failure']) }).skip, true);
  t('and alone, or beside only another run\'s job, it keeps the rerun', [rule({ tests: at(['shards: failure']) }).skip, rule({ tests: at(['shards: failure']), lint: at(['y failed'], { run: '2' }) }).skip], [false, false]);
}

// ---- recording --------------------------------------------------------------------------------------
{
  const job = (id, name, attempt, conclusion, started, o = {}) => ({ id, name, attempt, status: 'completed', conclusion, started, steps: [{ name: 'Run', status: 'completed', conclusion }], ...o });
  const note = (message, o = {}) => ({ annotation_level: 'failure', path: '.github', title: null, message, ...o });
  const EXIT = note('Process completed with exit code 1.');
  const JOBS = [job(11, 'shard 3/6', 1, 'failure', 'T1'), job(12, 'tests', 1, 'failure', 'T2'), job(13, 'types', 1, 'failure', 'T1'),
    job(21, 'shard 3/6', 2, 'failure', 'T3'), job(22, 'tests', 2, 'failure', 'T4'), job(23, 'types', 2, 'failure', 'T1')];
  const NOTES = { 11: [EXIT, note('expected 1 to be 2', { path: 'tests/a.mjs', title: 'adds' })], 21: [EXIT, note('The action \'run\' has timed out after 20 minutes.')], 12: [EXIT], 22: [EXIT], 13: [EXIT, note('no types')], 23: [EXIT, note('no types')] };
  const gh = (jobs, asked = []) => (args) => {
    asked.push(args.join(' '));
    if (args[1].includes('/jobs?')) return jobs.map(j).join('\n');
    const id = /check-runs\/(\d+)/.exec(args[1])?.[1];
    if (id) return j(NOTES[id]);
    return `tests\tEvery shard passed\t2026-12-27T12:44:49.1747382Z shard 3/6 failed: test_a.mjs\ntests\tEvery shard passed\t2026-12-27T12:44:49.2097709Z shards: failure`;
  };
  const dir = join(S, 'rec'), log = () => readFileSync(join(dir, 'rerun-attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const watch = `rerun-watch-7-${HEAD}-1000`, watched = () => readdirSync(dir).filter((f) => f.startsWith('rerun-watch-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, watch), '900\t2\tshard 3/6\n900\t2\ttests\n');
  const now = 1000 * 1000;
  recordReruns(dir, 'acme/widgets', { run: () => { throw new Error('HTTP 502'); }, now });
  t('AC1 a run that cannot be read is left for the next call', watched(), [watch]);
  recordReruns(dir, 'acme/widgets', { run: gh([...JOBS.slice(0, 3), { ...JOBS[3], status: 'in_progress', conclusion: null }]), now });
  t('AC1 a rerun still going is watched on', watched(), [watch]);
  recordReruns(dir, 'acme/widgets', { pr: 8, run: gh(JOBS), now });
  t('AC1 another PR\'s call leaves it', watched(), [watch]);
  recordReruns(dir, 'acme/widgets', { run: gh(JOBS), now });
  t('AC1 finished, each attempt is recorded once with its PR, head, result and lines', log().map((e) => [e.pr, e.head === HEAD, e.check, e.run, e.attempt, e.result, e.lines, e.stopped ?? null]).sort((a, b) => j(a).localeCompare(j(b))), [
    [7, true, 'shard 3/6', '900', 1, 'failure', ['tests/a.mjs: adds: expected 1 to be 2'], null],
    [7, true, 'shard 3/6', '900', 2, 'failure', ["The action 'run' has timed out after 20 minutes."], 'it timed out'],
    [7, true, 'tests', '900', 1, 'failure', ['shard 3/6 failed: test_a.mjs', 'shards: failure'], null],
    [7, true, 'tests', '900', 2, 'failure', ['shard 3/6 failed: test_a.mjs', 'shards: failure'], null]]);
  t('AC1 and it is watched no more', watched(), []);
  writeFileSync(join(dir, watch), '900\t2\ttypes\n');
  recordReruns(dir, 'acme/widgets', { run: gh(JOBS), now });
  t('a job carried into a later attempt without running is no attempt of its own', [log().filter((e) => e.check === 'types').map((e) => e.attempt), watched().length], [[1], 1]);
  recordReruns(dir, 'acme/widgets', { run: gh(JOBS), now: now + 8 * 86_400_000 });
  t('one with nothing finished after a week is given up', watched(), []);
}

// ---- the report -------------------------------------------------------------------------------------
{
  const weighed = (pr, answer = 'skip', mode = 'report') => ({ event: 'weighed', pr, head: HEAD, answer, mode, checks: { a: { run: '1', attempt: 2 }, b: { run: '1', attempt: 2 } } });
  const got = (pr, check, result, attempt = 3, head = HEAD) => ({ event: 'attempt', pr, head, check, run: '1', attempt, result });
  const events = [
    weighed(1), got(1, 'a', 'failure'), got(1, 'b', 'failure'),
    weighed(2), got(2, 'a', 'failure'), got(2, 'b', 'success'),
    weighed(3), got(3, 'a', 'failure'),
    weighed(4), got(4, 'a', 'cancelled'), got(4, 'b', 'cancelled'),
    weighed(5, 'skip', 'on'),
    weighed(6, 'rerun'), got(6, 'a', 'success'),
    weighed(7), got(7, 'a', 'success', 2), got(7, 'b', 'success', 3, 'b'.repeat(40)),
  ];
  const skips = skipResults(events);
  t('AC7 each skip is right, wrong or unknown by the rerun after it at that head', skips.map((s) => [s.pr, s.result]), [[1, 'right'], [2, 'wrong'], [3, 'unknown'], [4, 'unknown'], [5, 'unknown'], [7, 'unknown']]);
  t('AC7 the report prints skips, wrong skips and unknown results apart', reportLines(skips, 'report').slice(1), ['skips: 6 (1 made with the row on, so no second rerun was started)', 'wrong skips: 1 of 2 with a result (50%)', 'unknown results: 4', '  wrong: #2 at aaaaaaaaa, "b" went green when rerun']);
  t('AC7 with nothing recorded it prints noughts', reportLines([], 'report').slice(1), ['skips: 0', 'wrong skips: 0', 'unknown results: 0']);
}

// ---- its readers ------------------------------------------------------------------------------------
{
  const files = { [`reruns-7-${HEAD}`]: ['a'], [`reruns-ok-7-${HEAD}`]: ['a'], [`rerun-skips-7-${HEAD}`]: ['a'] };
  const r = rerunRecords((f) => files[f] ?? []).of(7, HEAD);
  t('AC6 the pass reads a skip apart from the one rerun made', [r.reruns('a'), r.rerunsOk('a'), r.rerunSkipped('a'), r.rerunSkipped('b')], [1, 1, true, false]);
}

console.log(fails ? `second rerun: ${fails} failed` : 'second rerun: all passed');
process.exit(fails ? 1 : 0);
