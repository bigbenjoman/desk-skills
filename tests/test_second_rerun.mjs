// suite: second reruns (what each attempt of a rerun check failed on, the rule that skips a repeat, and its report)
// layer: L1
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
  t('AC3 so does one whose log may name more errors than were read', rule({ a: at(['x failed'], { more: true }) }).skip, false);
  t('AC3 so does a known flaky check', rule({ a: at(['x failed']) }, ['a']).skip, false);
  t('AC3 so does one name red in two runs, whose attempts it cannot tell apart', secondRerun(['a', 'a'], new Map([['a', at(['x failed'])]])).why, '"a" is red in more than one run');
  t('a check that only reports another job follows that job', rule({ 'shard 1': at(['x failed']), tests: at(['shards: failure']) }).skip, true);
  t('and alone, or beside only another run\'s job, it keeps the rerun', [rule({ tests: at(['shards: failure']) }).skip, rule({ tests: at(['shards: failure']), lint: at(['y failed'], { run: '2' }) }).skip], [false, false]);
}

// ---- recording --------------------------------------------------------------------------------------
{
  const day = (time) => `2026-12-27T${time}Z`;
  // The step that failed ran in the minute after its job started.
  const job = (id, name, attempt, conclusion, started, o = {}) => ({ id, name, attempt, status: 'completed', conclusion, started: day(`${started}:00`), steps: [{ name: 'Set up', status: 'completed', conclusion: 'success', started: day(`${started}:00`), completed: day(`${started}:04`) }, { name: 'Run', status: 'completed', conclusion, started: day(`${started}:05`), completed: day(`${started}:59`) }], ...o });
  const note = (message, o = {}) => ({ annotation_level: 'failure', path: '.github', title: null, message, ...o });
  const EXIT = note('Process completed with exit code 1.');
  const JOBS = [job(11, 'shard 3/6', 1, 'failure', '11:41'), job(12, 'tests', 1, 'failure', '12:01'), job(13, 'types', 1, 'failure', '11:41'),
    job(21, 'shard 3/6', 2, 'failure', '12:06'), job(22, 'tests', 2, 'failure', '12:24'), job(23, 'types', 2, 'failure', '11:41')];
  const NOTES = { 11: [EXIT, note('expected 1 to be 2', { path: 'tests/a.mjs', title: 'adds' })], 21: [EXIT, note('The action \'run\' has timed out after 20 minutes.')], 12: [EXIT], 22: [EXIT], 13: [EXIT, note('no types')], 23: [EXIT, note('no types')] };
  // Attempt 1's log comes whole, no step named, and the latest's by step; asked for with no attempt, or another
  // one than the job's, gh gives the latest's whichever job it is asked for.
  const LOGS = {
    12: ['12:01:02.1Z Set up error: cache miss', '12:01:37.1Z shard 3/6 failed: test_a.mjs', '12:01:37.2Z shards: failure'].map((l) => `tests\tUNKNOWN STEP\t2026-12-27T${l}`).join('\n'),
    22: ['12:24:21.1Z shard 3/6 failed: test_b.mjs', '12:24:21.2Z shards: failure'].map((l) => `tests\tEvery shard passed\t2026-12-27T${l}`).join('\n'),
  };
  const gh = (jobs) => (args) => {
    if (args[1].includes('/jobs?')) return jobs.map(j).join('\n');
    const id = /check-runs\/(\d+)/.exec(args[1])?.[1];
    if (id) return j(NOTES[id]);
    return LOGS[args[args.indexOf('--attempt') + 1] === '1' ? 12 : 22];
  };
  const dir = join(S, 'rec'), log = () => readFileSync(join(dir, 'rerun-attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const asked = Date.parse(day('12:05:00')), now = asked + 3_600_000;
  const watch = `rerun-watch-7-${HEAD}-${asked / 1000}`, watched = () => readdirSync(dir).filter((f) => f.startsWith('rerun-watch-'));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, watch), '900\tshard 3/6\n900\ttests\n');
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
    [7, true, 'tests', '900', 2, 'failure', ['shard 3/6 failed: test_b.mjs', 'shards: failure'], null]]);
  t('AC3 so a check that failed differently, read from its logs once both attempts are over, keeps its rerun', secondRerun(['tests'], new Map([['tests', log().filter((e) => e.check === 'tests')]])).why, '"tests" failed differently on attempt 2');
  t('AC1 and it is watched no more', watched(), []);
  // The run was rerun outside rerun.sh before: attempt 2 is over, and the attempt asked for here is the third.
  const later = `rerun-watch-7-${HEAD}-${Date.parse(day('12:30:00')) / 1000}`, third = (o) => job(31, 'tests', 3, 'success', '12:31', o);
  writeFileSync(join(dir, later), '900\ttests\n');
  recordReruns(dir, 'acme/widgets', { run: gh([...JOBS, third({ status: 'in_progress', conclusion: null })]), now });
  t('AC1 an earlier attempt that finished before the rerun was asked for does not end its watch', watched(), [later]);
  recordReruns(dir, 'acme/widgets', { run: gh([...JOBS, third()]), now });
  t('AC1 its own attempt does, and is recorded', [watched(), log().filter((e) => e.check === 'tests').map((e) => [e.attempt, e.result])], [[], [[1, 'failure'], [2, 'failure'], [3, 'success']]]);
  writeFileSync(join(dir, watch), '900\ttypes\n');
  recordReruns(dir, 'acme/widgets', { run: gh(JOBS), now });
  t('a job carried into a later attempt without running is no attempt of its own', [log().filter((e) => e.check === 'types').map((e) => e.attempt), watched().length], [[1], 1]);
  recordReruns(dir, 'acme/widgets', { run: gh(JOBS), now: now + 8 * 86_400_000 });
  t('one with nothing finished after a week is given up', watched(), []);
  // GitHub keeps ten error annotations of a step, the exit code's among them, so ten may not be all of them.
  const full = join(S, 'full'), TEN = [EXIT, ...Array.from({ length: 9 }, (_, i) => note(`test ${i} failed`))];
  Object.assign(NOTES, { 41: TEN, 42: TEN, 51: TEN.slice(1), 52: TEN.slice(1) });
  mkdirSync(full, { recursive: true });
  writeFileSync(join(full, watch), '900\tten\n900\tnine\n');
  recordReruns(full, 'acme/widgets', { run: gh([job(41, 'ten', 1, 'failure', '11:41'), job(42, 'ten', 2, 'failure', '12:06'), job(51, 'nine', 1, 'failure', '11:41'), job(52, 'nine', 2, 'failure', '12:06')]), now });
  const kept = readFileSync(join(full, 'rerun-attempts.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const ruled = (name) => secondRerun([name], new Map([[name, kept.filter((e) => e.check === name)]]));
  t('AC3 a check with as many annotations as GitHub keeps may name more errors, so it keeps its rerun; one fewer is all of them', [ruled('ten').why, ruled('nine').skip], ['"ten" may name more errors than were read on attempt 1', true]);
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
