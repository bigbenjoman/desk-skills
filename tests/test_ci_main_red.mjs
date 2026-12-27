// suite: ci main red (the red-main alarm's lane decisions and the macOS nightly gate)
// layer: L2
// The decisions as pure functions, then `alarm` and `nightly-due` end to end against a fake gh.
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testsLane, macosLane, withTrigger, ranSuite, shardStarted, decide, nightlyDue, nightlyTarget, testedOf, TESTS_JOB, PLAN_JOB, shardFindings, suiteIssue, fixtureIssue, stampKey, FIXTURE_ISSUE } from './ci_main_red.mjs';
import { MACOS_SHARD } from '../desk/bin/macos-shards.mjs';
import { scratch } from './scratch.mjs';
import { parseWorkflow, mapping, keyOf, unquote, jobSteps } from '../desk/bin/workflow-yaml.mjs';

let fails = 0;
const t = (name, got, want) => { const ok = got === want; if (!ok) fails++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}${ok ? '' : ` (want ${JSON.stringify(want)})`}`); };

const NOW = Date.parse('2026-11-20T12:00:00Z');
const ago = (h) => new Date(NOW - h * 3600e3).toISOString();
let id = 100;
const run = (conclusion, h, more = {}) => ({ databaseId: id++, conclusion, event: 'push', url: `https://x/runs/${id}`, headSha: 'abcdef0123', createdAt: ago(h), ...more });
const mac = (...runs) => macosLane(runs, NOW);

// The macOS lane.
t('green and fresh', mac(run('success', 2)).red, false);
t('failed', mac(run('failure', 2)).red, true);
const cancelled = mac(run('cancelled', 9, { event: 'schedule' }), run('success', 20));
t('a cancelled scheduled run is red', cancelled.red, true);
t('and says so', /latest schedule run cancelled at abcdef0/.test(cancelled.line), true);
t('a timed-out scheduled run is red', mac(run('timed_out', 9, { event: 'schedule' }), run('success', 20)).red, true);
t('a cancelled push run is red', mac(run('cancelled', 1), run('success', 3)).red, true);
t('a later green push supersedes a cancelled scheduled run', mac(run('success', 1), run('cancelled', 9, { event: 'schedule' })).red, false);
const stale = mac(run('success', 40));
t('a run over 12 h old is red', stale.red, true);
t('and says it is stale, with the age', /stale: the latest run that finished started 40 h ago/.test(stale.line), true);
t('DS-1309 AC5 a run 13 h old is stale', /stale: the latest run that finished started 13 h ago/.test(mac(run('success', 13)).line), true);
t('11 h is still fresh', mac(run('success', 11)).red, false);
t('the age is the latest not-cancelled run, past a cancelled one', /started 50 h ago/.test(mac(run('cancelled', 2), run('success', 50)).line), true);
t('only cancelled runs: red and stale', /stale: no run on main finished without being cancelled/.test(mac(run('cancelled', 2), run('cancelled', 26)).line), true);
t('no run at all is red', mac().red, true);
// A run on main in progress is the latest run, so the lane is not stale while it runs.
t('over 12 h old with a run on main in progress: not stale', macosLane([run('success', 40)], NOW, true).red, false);
t('a run in progress does not hide a failure', macosLane([run('failure', 40)], NOW, true).red, true);
// A scheduled run that skipped the suite is no result; it keeps the lane fresh only on the commit last tested.
t('a skipped schedule run on another commit does not freshen a stale lane', mac(run('success', 1, { event: 'schedule', skipped: true, headSha: 'fedcba9876' }), run('success', 40)).red, true);
t('DS-1308 a skip on the commit last tested keeps a quiet main fresh', mac(run('success', 1, { event: 'schedule', skipped: true }), run('success', 40)).red, false);
t('DS-1308 but not a red one', mac(run('success', 1, { event: 'schedule', skipped: true }), run('failure', 40)).red, true);
t('DS-1308 a skip older than 12 h keeps nothing fresh', mac(run('success', 13,{ event: 'schedule', skipped: true }), run('success', 40)).red, true);
t('DS-1308 a replaced run on that commit is no skip', mac(run('cancelled', 1, { skipped: true }), run('success', 40)).red, true);
t('nor hide a red one', mac(run('success', 1, { event: 'schedule', skipped: true }), run('failure', 20)).red, true);
t('a skipped schedule run over a green lane is green', mac(run('success', 1, { event: 'schedule', skipped: true }), run('success', 20)).red, false);

// Which runs skipped the suite.
t('only the plan job ran: skipped', ranSuite([{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard ${{ matrix.shard }}/${{ matrix.of }}', conclusion: 'skipped' }]), false);
t('a shard ran: not skipped', ranSuite([{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/4', conclusion: 'success' }]), true);
t('the one-job nightly before the lane ran the suite', ranSuite([{ name: 'nightly macOS full suite', conclusion: 'success' }]), true);

// Push runs share one concurrency group, so a newer push replaces the waiting run, cancelled with no jobs.
const step = [{ name: 'Set up job', conclusion: 'success' }];
t('DS-1224 AC2 a replaced run, no jobs: no shard started', shardStarted([]), false);
t('DS-1224 AC2 a shard cancelled before a runner took it: not started', shardStarted([{ name: PLAN_JOB, conclusion: 'success', steps: step }, { name: 'macOS shard 1/4', conclusion: 'cancelled', steps: [] }]), false);
t('DS-1224 AC3 a shard cancelled at its time limit: started', shardStarted([{ name: PLAN_JOB, conclusion: 'success', steps: step }, { name: 'macOS shard 1/4', conclusion: 'cancelled', steps: step }]), true);
t('DS-1224 AC2 a replaced latest run is passed over for the run that ran the suite', mac(run('cancelled', 1, { skipped: true }), run('success', 3)).red, false);
t('DS-1224 AC2 and the lane is judged on that run', mac(run('cancelled', 1, { skipped: true }), run('failure', 3)).red, true);
t('DS-1224 AC3 a run cancelled after its shards started is still red', mac(run('cancelled', 1, { skipped: false }), run('success', 3)).red, true);

// The tests lane: a cancelled run says nothing.
t('tests: latest failed is red', testsLane([run('failure', 1), run('success', 2)]).red, true);
t('tests: a cancelled run is passed over', testsLane([run('cancelled', 1), run('success', 2)]).red, false);
t('tests: timed out is red', testsLane([run('timed_out', 1)]).red, true);
t('tests: no run is not red', testsLane([]).red, false);

// The triggering run takes its own place, with its own conclusion, whether or not the listing has it.
const listed = [run('success', 1), run('success', 3)];
t('the trigger replaces its listed copy', withTrigger(listed, { ...listed[0], conclusion: 'failure' }).map((r) => r.conclusion).join(), 'failure,success');
t('an unlisted newer trigger goes first', withTrigger(listed, run('failure', 0)).map((r) => r.conclusion).join(), 'failure,success,success');
t('no trigger leaves the list', withTrigger(listed, null), listed);

// What happens to the issue.
const red = [{ red: true, line: 'macOS: stale' }, { red: false, line: 'tests: ok' }];
const green = [{ red: false, line: 'macOS: ok' }, { red: false, line: 'tests: ok' }];
const trig = (conclusion) => ({ name: 'macOS', conclusion, headSha: 'abcdef0123', url: 'u' });
t('red, no issue: create', decide({ lanes: red, issue: null, trigger: trig('cancelled') }).action, 'create');
t('the body lists the red lane', /Red now:\n- macOS: stale/.test(decide({ lanes: red, issue: null, trigger: null }).body), true);
t('red, an issue, a red trigger: comment', decide({ lanes: red, issue: 7, trigger: trig('cancelled') }).action, 'comment');
t('red, an issue, a green trigger: assign only', decide({ lanes: red, issue: 7, trigger: trig('success') }).action, 'assign');
t('red, an issue, the daily check: assign only', decide({ lanes: red, issue: 7, trigger: null }).action, 'assign');
t('green, an issue: close', decide({ lanes: green, issue: 7, trigger: trig('success') }).action, 'close');
t('green, no issue: nothing', decide({ lanes: green, issue: null, trigger: null }).action, 'none');
const replacedNew = decide({ lanes: red, issue: null, trigger: trig('cancelled'), replaced: true });
t('DS-1340 AC3 a run replaced before any shard started is named in a new issue', [replacedNew.action, replacedNew.body.startsWith('**macOS** finished **cancelled** before any shard started on main at abcdef0: u\n'), /daily check/.test(replacedNew.body)].join(), 'create,true,false');
t('DS-1340 AC3 but adds no comment to an open one', decide({ lanes: red, issue: 7, trigger: trig('cancelled'), replaced: true }).action, 'assign');
t('DS-1340 AC3 nor is named as passing when the issue closes', /macOS\*\* passed/.test(decide({ lanes: green, issue: 7, trigger: trig('cancelled'), replaced: true }).body), false);
t('DS-1340 AC3 only the scheduled check is the daily check', /^The daily check of main\n/.test(decide({ lanes: red, issue: null, trigger: null }).body), true);

// A red run names the commits since the last green run that ran the suite.
const sched = (conclusion, h, sha, more = {}) => run(conclusion, h, { event: 'schedule', headSha: sha, ...more });
const redLine = macosLane([sched('failure', 1, 'c3c3c3c3c3'), sched('success', 4, 'b2b2b2b2b2', { skipped: true }), sched('success', 7, 'a1a1a1a1a1')], NOW, false, 'acme/x').line;
t('DS-1308 AC4 a red run names the range since the last green run', redLine.includes('commits since the last green run: a1a1a1a..c3c3c3c https://github.com/acme/x/compare/a1a1a1a1a1...c3c3c3c3c3'), true);
t('DS-1308 AC4 past a run that skipped the suite', mac(sched('cancelled', 1, 'c3c3c3c3c3', { skipped: false }), sched('success', 4, 'b2b2b2b2b2', { skipped: true }), sched('failure', 5, 'b1b1b1b1b1'), sched('success', 7, 'a1a1a1a1a1')).line.includes('a1a1a1a..c3c3c3c'), true);
t('DS-1308 AC4 a red rerun of the last green commit says so', /the last green run tested the same commit/.test(mac(sched('failure', 1, 'a1a1a1a1a1'), sched('success', 7, 'a1a1a1a1a1')).line), true);
t('DS-1308 AC4 no green run read: says so', /no green run among the runs read/.test(mac(sched('failure', 1, 'c3c3c3c3c3')).line), true);
t('DS-1308 AC4 a green lane names no range', /commits since/.test(mac(sched('success', 1, 'c3c3c3c3c3'), sched('failure', 7, 'a1a1a1a1a1')).line), false);

// The schedule's gate: run only when main's head is not the commit the lane last tested.
const HEAD = 'c3c3c3c3c3';
t('DS-1308 AC1 main moved past the last tested commit: due', nightlyDue([sched('success', 6, 'a1a1a1a1a1')], HEAD), true);
t('DS-1308 AC2 main is the commit a green run tested: not due', nightlyDue([sched('success', 6, HEAD)], HEAD), false);
t('DS-1308 AC2 main is the commit a red run tested: not due', nightlyDue([sched('failure', 6, HEAD, { skipped: false })], HEAD), false);
t('DS-1308 AC2 a run cancelled at its time limit tested it: not due', nightlyDue([sched('cancelled', 6, HEAD, { skipped: false })], HEAD), false);
t('DS-1308 AC2 a skip on main\'s head: not due', nightlyDue([sched('success', 1, HEAD, { skipped: true }), sched('success', 7, HEAD)], HEAD), false);
t('DS-1308 AC1 a run replaced before its shards started tested nothing: due', nightlyDue([sched('cancelled', 1, HEAD, { skipped: true }), sched('success', 7, 'a1a1a1a1a1')], HEAD), true);
t('DS-1308 AC1 a startup failure tested nothing: due', nightlyDue([sched('startup_failure', 1, HEAD, { skipped: true })], HEAD), true);
t('DS-1308 AC1 a dispatch tests the head it ran on', nightlyDue([sched('success', 1, HEAD, { event: 'workflow_dispatch' })], HEAD), false);
t('DS-1308 AC1 no run yet: due', nightlyDue([], HEAD), true);
t('DS-1308 AC1 no head given: due', nightlyDue([sched('success', 1, HEAD)], ''), true);

// DS-1494 AC2: a scheduled run tests the newest main commit whose tests run passed, and its shards say which.
const P1 = '1111111111111111111111111111111111111111';
t('DS-1494 AC2 the target is the newest commit whose tests run passed', nightlyTarget([{ conclusion: 'cancelled', headSha: 'c0' }, { conclusion: 'success', headSha: P1 }, { conclusion: 'success', headSha: 'old' }], HEAD), P1);
t('DS-1494 AC2 none passed: main\'s head', nightlyTarget([{ conclusion: 'failure', headSha: 'f0' }], HEAD), HEAD);
t('DS-1494 AC2 a run that failed after its tests job passed counts', nightlyTarget([{ conclusion: 'failure', headSha: 'f1' }, { conclusion: 'success', headSha: 'old' }], HEAD, () => [{ name: TESTS_JOB, conclusion: 'success' }, { name: 'record main', conclusion: 'failure' }]), 'f1');
t('DS-1494 AC2 a run whose tests job failed does not', nightlyTarget([{ conclusion: 'failure', headSha: 'f1' }, { conclusion: 'success', headSha: 'old' }], HEAD, () => [{ name: TESTS_JOB, conclusion: 'failure' }]), 'old');
t('DS-1494 AC2 the tested commit is read from the shard job\'s name', testedOf({ headSha: HEAD }, [{ name: PLAN_JOB }, { name: `macOS shard 1/4 on ${P1}` }]), P1);
t('DS-1494 AC2 a run from before names none: its head', testedOf({ headSha: HEAD }, [{ name: PLAN_JOB }, { name: 'macOS shard 1/4' }]), HEAD);
t('DS-1494 AC2 the pick a run on a newer head tested: not due', nightlyDue([{ ...sched('success', 6, HEAD), tested: P1 }], P1), false);
t('DS-1494 AC2 a new pick: due', nightlyDue([{ ...sched('success', 6, HEAD), tested: P1 }], HEAD), true);

// The schedule's slots in a day: at most 4, about 6 h apart.
const WF = parseWorkflow(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'nightly-macos.yml'), 'utf8'));
const triggers = mapping(WF.on.block);
{
  // Plan and shards run the plan's pick: the plan checks it out before planning, each shard checks it
  // out and names it, and the plan exports it.
  const job = (id) => WF.jobs.find((j) => j.id === id);
  const refs = (id) => jobSteps(job(id)).filter((st) => st.uses?.value.startsWith('actions/checkout')).map((st) => unquote(mapping(st.with?.block ?? []).ref?.value ?? ''));
  const names = jobSteps(job('plan')).map((st) => unquote(st.name?.value ?? st.uses?.value ?? ''));
  t('DS-1494 AC2 the plan exports the pick', unquote(mapping(job('plan').keys.outputs.block).sha?.value ?? ''), '${{ steps.target.outputs.sha }}');
  t('DS-1494 AC2 the plan plans the pick\'s tree', [refs('plan').at(-1), names.indexOf('Pick the commit') < names.lastIndexOf('actions/checkout@v4'), names.lastIndexOf('actions/checkout@v4') < names.indexOf('Plan the shards')].join(), '${{ steps.target.outputs.sha }},true,true');
  const shardName = unquote(job('shard').keys.name.value);
  t('DS-1494 AC2 each shard checks out the pick and names it', [refs('shard').join(), shardName.endsWith(' ${{ matrix.shard }}/${{ matrix.of }} on ${{ needs.plan.outputs.sha }}')].join(), '${{ needs.plan.outputs.sha }},true');
  // A desk from before the pick reads jobs whose names start with `macOS shard` as tests of the run's head.
  const [, headName, pickName] = /^\$\{\{ needs\.plan\.outputs\.sha == github\.sha && '([^']+)' \|\| '([^']+)' \}\} /.exec(shardName) ?? [];
  t('DS-1565 AC2 AC3 only a run testing its own head names shards as a desk from before the pick reads them', [headName?.startsWith('macOS shard'), pickName?.startsWith('macOS shard')].join(), 'true,false');
  t('DS-1565 AC2 desk reads both names', [headName, pickName].map((n) => new RegExp(MACOS_SHARD).test(n ?? '')).join(), 'true,true');
  // The plan's own pick script, run as a dispatch.
  const pick = jobSteps(job('plan')).find((st) => unquote(st.name?.value ?? '') === 'Pick the commit');
  t('DS-1963 AC1 the pick reads the dispatch\'s sha input', [mapping(triggers.workflow_dispatch?.block ?? []).inputs ? 'inputs' : '', mapping(pick.env.block).PICK?.value].join(), 'inputs,${{ inputs.sha }}');
  const T = scratch('desk-macos-pick-');
  const picked = (sha) => {
    const out = join(T, 'out');
    writeFileSync(out, '');
    const r = spawnSync('bash', ['-c', pick.run.block.map((l) => l.text).join('\n')], { encoding: 'utf8', env: { PATH: process.env.PATH, EVENT: 'workflow_dispatch', GITHUB_SHA: HEAD, PICK: sha, GITHUB_OUTPUT: out } });
    return `${r.status} ${readFileSync(out, 'utf8').trim()}`;
  };
  t('DS-1963 AC1 a dispatch tests the commit it is given, else its own head', [picked(P1), picked('')].join(), `0 sha=${P1},0 sha=${HEAD}`);
  t('DS-1963 AC1 and refuses one that is not a full commit', [picked('main'), picked(`${P1}\ndue=x`)].join(), '1 ,1 ');
  t('DS-1565 AC1 so does the red-main alarm', [headName, pickName].map((n) => testedOf({ headSha: HEAD }, [{ name: PLAN_JOB }, { name: `${n} 1/4 on ${P1}` }])).join(), `${P1},${P1}`);
}
const crons = (triggers.schedule?.block ?? []).map(keyOf).filter((kv) => kv?.key === 'cron').map((kv) => unquote(kv.value).split(/\s+/));
const hoursOf = (f) => (f.startsWith('*/') ? Array.from({ length: Math.ceil(24 / Number(f.slice(2))) }, (_, i) => i * Number(f.slice(2))) : f.split(',').map(Number));
const slots = crons.flatMap(([min, hr, dom, mon, dow]) => (dom === '*' && mon === '*' && dow === '*' ? hoursOf(hr).map((h) => h * 60 + Number(min)) : [NaN])).sort((a, b) => a - b);
const gaps = slots.map((s, i) => ((slots[(i + 1) % slots.length] - s + 1440) % 1440 || 1440) / 60);
t('DS-1308 AC3 at most 4 slots a day, every day', slots.length >= 1 && slots.length <= 4 && slots.every(Number.isFinite), true);
t('DS-1308 AC3 about 6 h apart', gaps.every((g) => g >= 5 && g <= 7), true);
t('DS-1308 AC1 the lane runs on its schedule and a dispatch, never a push', `${WF.on.value || '(block)'} ${Object.keys(triggers).join()}`, '(block) schedule,workflow_dispatch');

// The alarm starts only for main's runs, so another branch's run never replaces main's waiting one in
// its concurrency group; the job's condition still keeps only main's own runs.
{
  const red = parseWorkflow(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '.github', 'workflows', 'ci-main-red.yml'), 'utf8'));
  const on = mapping(red.on.block), run = mapping(on.workflow_run?.block ?? []);
  t('DS-1361 AC1 a completed run starts the alarm only on main', `${run.workflows?.value} ${run.types?.value} ${run.branches?.value}`, '[tests, macOS] [completed] [main]');
  t('DS-1361 AC4 the daily schedule still runs it', `${Object.keys(on).join()} ${(on.schedule?.block ?? []).map(keyOf).map((kv) => kv && unquote(kv.value)).join()}`, "workflow_run,schedule 47 6 * * *");
  const alarmStep = jobSteps(red.jobs.find((j) => j.id === 'track')).find((x) => String(x.run?.value ?? '').endsWith('ci_main_red.mjs alarm'));
  t('DS-1954 AC4 the alarm is told which attempt finished', mapping(alarmStep?.env?.block ?? []).RUN_ATTEMPT?.value, '${{ github.event.workflow_run.run_attempt }}');
  const cond = red.jobs.find((j) => j.id === 'track')?.keys.if?.block.map((l) => l.text).join(' ') ?? '';
  const fstep = (jobSteps(red.jobs.find((j) => j.id === 'track')).find((x) => String(x.run?.value ?? '').includes('fixture-dates'))) ?? {};
  t('DS-1519 AC3 the daily run opens or extends the fixture-expiry issue, whether or not the alarm step reached GitHub', `${fstep.run?.value} | ${fstep.if?.value}`, "node tests/ci_main_red.mjs fixture-dates | ${{ !cancelled() && github.event_name == 'schedule' }}");
  t('DS-1361 AC2 AC3 the job still keeps only main\'s own push, schedule and dispatch runs', ['github.event_name == \'schedule\'', 'head_branch == \'main\'', 'head_repository.full_name == github.repository', 'event == \'push\'', 'event == \'schedule\'', 'event == \'workflow_dispatch\''].every((s) => cond.includes(s)), true);
}

// The slow and flaky suites in the shard result files.
const shards = ['rc=0\nfailed=\nflaked=test_b.sh\nslow=test_a.mjs=41.250/30\n', 'rc=0\nfailed=\nflaked=test_b.sh test_c.mjs\nslow=\n', 'rc=0\nfailed=\nflaked=\n'];
t('DS-927 AC8 AC9 each slow and flaked suite once, across shards', JSON.stringify(shardFindings(shards)), JSON.stringify({ slow: ['test_a.mjs=41.250/30'], flaked: ['test_b.sh', 'test_c.mjs'] }));
const runRef = { sha: 'abcdef0123', url: 'https://x/runs/9' };
const slowIssue = suiteIssue('slow', ['test_a.mjs=41.250/30'], null, runRef);
t('DS-927 AC8 a slow suite with no open ci-slow issue: create', slowIssue.action, 'create');
t('DS-927 AC8 naming the suite, its CPU seconds and its budget', slowIssue.body, '**tests** on main at abcdef0: https://x/runs/9\n\nSuites over their CPU budget:\n- test_a.mjs: 41.250 CPU seconds, budget 30\n');
t('DS-927 AC9 a flaked suite with an open ci-flaky issue: comment, naming it', [suiteIssue('flaked', ['test_b.sh'], 12, runRef).action, /\n- test_b\.sh\n$/.test(suiteIssue('flaked', ['test_b.sh'], 12, runRef).body)].join(), 'comment,true');
t('DS-927 AC8 AC9 nothing slow or flaked: no issue', suiteIssue('slow', [], null, runRef), null);

// DS-1519 AC3: the fixture-expiry issue, from what fixture_dates.mjs expiring names.
const st = (line, ts) => ({ file: 'tests/test_a.mjs', line, ts, what: `comes on ${ts.slice(0, 10)}; its line says why no block reads it on the real clock` });
const fx = fixtureIssue([st(3, '2020-01-20T00:00:00Z')], null);
t('DS-1519 AC3 a timestamp going off within 30 days with no issue open: open one naming its file, line and day', [fx.action, fx.body.includes('- `tests/test_a.mjs:3 2020-01-20T00:00:00Z` comes on 2020-01-20')].join(), 'create,true');
const ext = fixtureIssue([st(3, '2020-01-20T00:00:00Z'), st(9, '2020-01-25T00:00:00Z')], 7, fx.body);
t('DS-1519 AC3 with one open, extend it with a comment naming only those it does not name yet', [ext.action, ext.body.includes(stampKey(st(9, '2020-01-25T00:00:00Z'))), ext.body.includes('test_a.mjs:3 ')].join(), 'comment,true,false');
t('DS-1519 AC3 and nothing when it names each already, or none goes off', [fixtureIssue([st(3, '2020-01-20T00:00:00Z')], 7, fx.body), fixtureIssue([], null)].join(), ',');

// End to end with a fake gh: `run list`/`run view`/`issue list` answer from files, everything is logged.
const T = scratch('desk-ci-red-');
try {
  const BIN = join(T, 'bin');
  mkdirSync(BIN);
  const LOG = join(T, 'gh.log');
  writeFileSync(join(BIN, 'gh'), `#!/bin/sh
printf '%s\\n' "$*" >> "${LOG}"
case "$1 $2" in
  "run list") w=$4; case "$*" in
    *"--status completed"*"--limit 500"*) if [ -f "${T}/runs-$w-500.json" ]; then cat "${T}/runs-$w-500.json"; else cat "${T}/runs-$w.json"; fi ;;
    *"--status completed"*) cat "${T}/runs-$w.json" ;;
    *) if [ -f "${T}/live-$w.json" ]; then cat "${T}/live-$w.json"; else echo '[]'; fi ;;
  esac ;;
  "run view") if [ -f "${T}/flaky-$3" ]; then n=$(cat "${T}/flaky-$3"); echo $((n+1)) > "${T}/flaky-$3"; if [ "$n" -lt "$(cat "${T}/flaky-$3.limit")" ]; then echo "HTTP $(cat "${T}/flaky-$3.code"): Server Error (https://api.github.com/x)" >&2; exit 1; fi; fi; cat "${T}/jobs-$3.json" ;;
  "issue comment") if [ -f "${T}/comment-fails" ]; then case "$*" in *"Recorded late"*) echo "HTTP 500: Server Error (https://api.github.com/x)" >&2; exit 1 ;; esac; fi ;;
  "issue list") echo '[]' ;;
  "issue create") printf '[{"number":42}]' > "${T}/created-$4.json"; echo "https://github.com/acme/x/issues/42" ;;
esac
case "$1 $2" in "api repos/{owner}/{repo}/issues/"*"/comments"*) if [ -f "${T}/comments.txt" ]; then cat "${T}/comments.txt"; fi ;; esac
case "$1 $2" in "api repos/{owner}/{repo}/issues?labels="*)
  case "$2" in *fixture-expiry*) l=fixture-expiry; f=issues-fixture.json ;; *ci-slow*) l=ci-slow; f=issues-slow.json ;; *ci-flaky*) l=ci-flaky; f=issues-flaky.json ;; *) l=ci-main-red; f=issues.json ;; esac
  if [ -f "${T}/created-$l.json" ]; then cat "${T}/created-$l.json"; else cat "${T}/$f"; fi ;;
esac
exit 0
`, { mode: 0o755 });
  const live = (h) => new Date(Date.now() - h * 3600e3).toISOString();
  const put = (f, v) => writeFileSync(join(T, f), JSON.stringify(v));
  const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'ci_main_red.mjs');
  // REST (`gh api …/issues`) sees an issue the moment `issue create` makes it; `issue list` answers from
  // search, which lags, so here it never sees one. Each call starts from the issues files alone unless
  // `keep` carries the issues the previous call created.
  const forget = () => { for (const l of ['ci-main-red', 'ci-slow', 'ci-flaky', 'fixture-expiry']) rmSync(join(T, `created-${l}.json`), { force: true }); };
  const cli = (args, env = {}, keep = false) => {
    if (!keep) forget();
    writeFileSync(LOG, '');
    const out = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, GH_REPO: 'acme/x', OWNER: 'owner1', RETRY_WAIT_MS: '0', GITHUB_OUTPUT: join(T, 'out'), ...env } });
    return { out, gh: readFileSync(LOG, 'utf8').trim().split('\n') };
  };
  put('runs-tests.yml.json', [{ databaseId: 1, conclusion: 'success', event: 'push', url: 'u1', headSha: 'aaaaaaa', createdAt: live(1) }]);
  // The latest macOS run is a scheduled skip; the one before it was cancelled at its timeout.
  put('runs-nightly-macos.yml.json', [
    { databaseId: 5, conclusion: 'success', event: 'schedule', url: 'u5', headSha: 'bbbbbbb', createdAt: live(1) },
    { databaseId: 4, conclusion: 'cancelled', event: 'schedule', url: 'u4', headSha: 'ccccccc', createdAt: live(25) },
    { databaseId: 3, conclusion: 'success', event: 'push', url: 'u3', headSha: 'ddddddd', createdAt: live(49) },
  ]);
  put('jobs-5.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard', conclusion: 'skipped' }] });
  put('jobs-4.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'macOS shard 1/4', conclusion: 'cancelled', steps: [{ name: 'Set up job' }] }] });
  put('jobs-3.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/4', conclusion: 'success' }] });
  put('issues.json', []);
  const a = cli(['alarm']);
  t('alarm: reads jobs only of passed and cancelled runs, newest first, until one ran the suite', a.gh.filter((l) => l.startsWith('run view')).join(' | '), 'run view 5 --json jobs | run view 4 --json jobs | run view 3 --json jobs');
  t('alarm: a cancelled latest run opens the issue', a.gh.some((l) => l.startsWith('issue create --label ci-main-red')), true);
  t('alarm: and assigns it to the owner', a.gh.includes('issue edit 42 --add-assignee owner1'), true);
  t('alarm: and says what it did', /^macOS: latest schedule run cancelled at ccccccc u4, commits since the last green run: ddddddd\.\.ccccccc https:\/\/github\.com\/acme\/x\/compare\/ddddddd\.\.\.ccccccc; stale: the latest run that finished started 49 h ago/m.test(a.out), true);
  t('DS-1308 AC4 alarm: the new issue names the commits since the last green run', /^issue create --label ci-main-red [^]*?commits since the last green run: ddddddd\.\.ccccccc/m.test(a.gh.join('\n')), true);

  // A red scheduled run on head 9999999 tested the older pick, as did the green run before it.
  const PICK = 'b'.repeat(40), WAS = 'a'.repeat(40);
  const shardJobs = (conclusion, sha, kind = 'macOS picked shard') => ({ jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: `${kind} 1/4 on ${sha}`, conclusion, steps: [{ name: 'Set up job' }] }] });
  put('runs-nightly-macos.yml.json', [
    { databaseId: 52, conclusion: 'failure', event: 'schedule', url: 'u52', headSha: '9999999', createdAt: live(1) },
    { databaseId: 51, conclusion: 'success', event: 'schedule', url: 'u51', headSha: '8888888', createdAt: live(7) },
  ]);
  put('jobs-52.json', shardJobs('failure', PICK)); put('jobs-51.json', shardJobs('success', WAS));
  const pickTrig = { RUN_ID: '52', RUN_NAME: 'macOS', RUN_EVENT: 'schedule', RUN_URL: 'u52', RUN_SHA: '9999999', RUN_CONCLUSION: 'failure', RUN_CREATED: live(1) };
  const pickIssue = cli(['alarm'], pickTrig).gh.join('\n');
  t('DS-1565 AC1 alarm: a red macOS run is named by the commit it tested', [/\*\*macOS\*\* finished \*\*failure\*\* on main at bbbbbbb: u52/.test(pickIssue), pickIssue.includes('latest schedule run failure at bbbbbbb u52')].join(), 'true,true');
  t('DS-1565 AC1 alarm: and so is the range since the last green run', pickIssue.includes(`commits since the last green run: aaaaaaa..bbbbbbb https://github.com/acme/x/compare/${WAS}...${PICK}`), true);
  t('DS-1565 AC1 alarm: no head the lane did not test is named', /9999999|8888888/.test(pickIssue), false);
  put('jobs-51.json', shardJobs('success', PICK, 'macOS shard'));
  t('DS-1565 AC1 alarm: a red rerun of the pick the last green run tested says so', cli(['alarm'], pickTrig).gh.join('\n').includes('the last green run tested the same commit (success at bbbbbbb u51)'), true);

  // The triggering push run, not listed yet, ran the suite and passed.
  put('issues.json', [{ number: 9 }]);
  put('jobs-6.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/4', conclusion: 'success' }] });
  const c = cli(['alarm'], { RUN_ID: '6', RUN_NAME: 'macOS', RUN_EVENT: 'push', RUN_URL: 'u6', RUN_SHA: 'eeeeeee', RUN_CONCLUSION: 'success', RUN_CREATED: live(0) });
  t('alarm: the unlisted trigger is read first, and settles it', c.gh.filter((l) => l.startsWith('run view')).join(' | '), 'run view 6 --json jobs');
  t('alarm: every lane green and fresh closes the issue', c.gh.filter((l) => /^issue (comment|close) 9/.test(l)).length, 2);

  // The trigger is a waiting push run a newer push replaced, cancelled with no jobs, over a
  // push run that ran the suite and passed.
  put('runs-nightly-macos.yml.json', [
    { databaseId: 11, conclusion: 'cancelled', event: 'push', url: 'u11', headSha: '1111111', createdAt: live(1) },
    { databaseId: 10, conclusion: 'success', event: 'push', url: 'u10', headSha: '0000000', createdAt: live(3) },
  ]);
  put('jobs-11.json', { jobs: [] });
  put('jobs-10.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/4', conclusion: 'success' }] });
  const replaced = { RUN_ID: '11', RUN_NAME: 'macOS', RUN_EVENT: 'push', RUN_URL: 'u11', RUN_SHA: '1111111', RUN_CONCLUSION: 'cancelled', RUN_CREATED: live(1) };
  const r = cli(['alarm'], replaced);
  t('DS-1224 AC2 alarm: a replaced run is passed over, and the lane reads the run that ran the suite', /^macOS: success at 0000000 u10$/m.test(r.out), true);
  t('DS-1224 AC2 alarm: the open issue closes, without naming the replaced run as passing', [r.gh.includes('issue close 9'), r.gh.some((l) => /^issue comment 9 --body Green again: the latest/.test(l))].join(), 'true,true');
  put('issues.json', []);
  t('DS-1224 AC2 alarm: no issue opens for it', cli(['alarm'], replaced).gh.some((l) => l.startsWith('issue create')), false);

  // A tests push run finishes while that push's macOS run, after a 40 h gap, is still running.
  put('issues.json', []);
  put('runs-nightly-macos.yml.json', [{ databaseId: 3, conclusion: 'success', event: 'push', url: 'u3', headSha: 'ddddddd', createdAt: live(40) }]);
  put('live-nightly-macos.yml.json', [{ databaseId: 7, status: 'in_progress' }, { databaseId: 3, status: 'completed' }]);
  const g = cli(['alarm'], { RUN_ID: '8', RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: 'u8', RUN_SHA: 'fffffff', RUN_CONCLUSION: 'success', RUN_CREATED: live(0) });
  t('alarm: a macOS run in progress keeps an old lane from reading stale', `${g.gh.some((l) => l.startsWith('issue create'))} ${g.out.trim().split('\n').pop()}`, 'false main is green and no issue is open');
  put('live-nightly-macos.yml.json', []);
  t('alarm: with none running, the same lane is stale', cli(['alarm']).gh.some((l) => l.startsWith('issue create')), true);

  // Two runs seconds apart while the lane stays red: the second finds the issue the first opened.
  const first = cli(['alarm']);
  const second = cli(['alarm'], { RUN_ID: '21', RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: 'u21', RUN_SHA: 'fffffff', RUN_CONCLUSION: 'failure', RUN_CREATED: live(0) }, true);
  t('DS-1340 AC1 alarm: an issue just opened is found by the next run, which comments on it', [first.gh.filter((l) => l.startsWith('issue create')).length, second.gh.some((l) => l.startsWith('issue create')), second.gh.some((l) => l.startsWith('issue comment 42 '))].join(), '1,false,true');
  t('DS-1340 AC1 alarm: the open issue is read through REST, never search', [second.gh.some((l) => l.startsWith('api repos/{owner}/{repo}/issues?labels=ci-main-red&state=open')), second.gh.some((l) => l.startsWith('issue list'))].join(), 'true,false');

  // A replaced run triggers the alarm over a red run whose shards ran: the new issue names it.
  put('runs-nightly-macos.yml.json', [
    { databaseId: 11, conclusion: 'cancelled', event: 'push', url: 'u11', headSha: '1111111', createdAt: live(1) },
    { databaseId: 12, conclusion: 'failure', event: 'push', url: 'u12', headSha: '0000000', createdAt: live(3) },
  ]);
  put('jobs-12.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'macOS shard 1/4', conclusion: 'failure', steps: [{ name: 'Set up job' }] }] });
  const named = cli(['alarm'], replaced);
  t('DS-1340 AC3 alarm: a new issue for a replaced run names it, not the daily check', /^issue create --label ci-main-red --title [^\n]* --body \*\*macOS\*\* finished \*\*cancelled\*\* before any shard started on main at 1111111: u11$/m.test(named.gh.join('\n')), true);
  put('issues.json', [{ number: 9 }]);
  t('DS-1340 AC3 alarm: and an open issue gets no comment for it', cli(['alarm'], replaced).gh.some((l) => l.startsWith('issue comment')), false);

  // Run 61 timed out over the green run 60. It ended `h` hours ago, at `attempt`, its shard 2
  // timed out and its shard 3 with the given conclusion.
  const GREEN60 = { databaseId: 60, conclusion: 'success', event: 'schedule', url: 'u60', headSha: '6060606', createdAt: live(14), attempt: 1 };
  put('jobs-60.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/3', conclusion: 'success' }] });
  const timedOutRun = (h, attempt, { third = 'success', before = GREEN60 } = {}) => {
    const conclusion = third === 'failure' ? 'failure' : 'cancelled';
    const shard = (n, c, mins) => ({ name: `macOS shard ${n}/3`, conclusion: c, startedAt: live(h + mins / 60), completedAt: live(h), steps: [{ name: 'Set up job' }] });
    put('jobs-61.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success', startedAt: live(h + 1), completedAt: live(h + 1), steps: [{ name: 'Set up job' }] }, shard(1, 'success', 25), shard(2, 'cancelled', 40.2), shard(3, third, 20)] });
    put('runs-nightly-macos.yml.json', [{ databaseId: 61, conclusion, event: 'schedule', url: 'u61', headSha: '6161616', createdAt: live(h + 1), attempt }, before]);
    return { RUN_ID: '61', RUN_NAME: 'macOS', RUN_EVENT: 'schedule', RUN_URL: 'u61', RUN_SHA: '6161616', RUN_CONCLUSION: conclusion, RUN_CREATED: live(h + 1), RUN_ATTEMPT: String(attempt) };
  };
  const wrote = (r) => r.gh.filter((l) => /^issue (create|comment|close)/.test(l)).map((l) => l.split(' ')[1]).join();
  put('issues.json', []);
  const first61 = cli(['alarm'], timedOutRun(0, 1));
  t('DS-1954 AC4 alarm: a first attempt whose only faults are timed-out shards opens no issue, and says it waits, though the green run is over 12 h old', [wrote(first61), /^macOS: success at 6060606 u60; waiting for the re-run of the shards that timed out at 6161616 u61$/m.test(first61.out)].join(), ',true');
  t('DS-1954 AC4 alarm: a later check inside the 3 hours waits too', wrote(cli(['alarm'], (timedOutRun(2.9, 1), {}))), '');
  t('DS-1954 AC4 alarm: with no re-run 3 hours on, main is red', wrote(cli(['alarm'], (timedOutRun(3.1, 1), {}))), 'create');
  t('DS-1954 AC4 alarm: a second attempt that times out is red at once', wrote(cli(['alarm'], timedOutRun(0, 2))), 'create');
  t('DS-1954 AC4 alarm: a first attempt with a failed shard too is red at once', wrote(cli(['alarm'], timedOutRun(0, 1, { third: 'failure' }))), 'create');
  t('DS-1954 AC4 alarm: so is one with a shard cancelled short of its limit', wrote(cli(['alarm'], timedOutRun(0, 1, { third: 'cancelled' }))), 'create');
  put('issues.json', [{ number: 9 }]);
  t('DS-1954 AC4 alarm: an open issue is neither closed nor commented on while the lane waits', wrote(cli(['alarm'], timedOutRun(0, 1))), '');
  t('DS-1954 AC4 alarm: nor commented on over an earlier red run, which keeps the lane red', wrote(cli(['alarm'], timedOutRun(0, 1, { before: { ...GREEN60, databaseId: 12, conclusion: 'failure' } }))), '');
  // The re-run started before the alarm ran: `run view` now shows the second attempt's jobs.
  const early = timedOutRun(0, 1);
  put('jobs-61.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'macOS shard 1/3', conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'macOS shard 2/3', conclusion: '', steps: [] }] });
  put('live-nightly-macos.yml.json', [{ databaseId: 61, status: 'queued', attempt: 2 }]);
  put('issues.json', []);
  t('DS-1954 AC4 alarm: a re-run already started is waited for', wrote(cli(['alarm'], early)), '');
  put('issues.json', [{ number: 9 }]);
  put('runs-nightly-macos.yml.json', [GREEN60]);
  t('DS-1954 AC4 alarm: while it runs, a passed tests run closes no issue', wrote(cli(['alarm'], { RUN_ID: '62', RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: 'u62', RUN_SHA: '6262626', RUN_CONCLUSION: 'success', RUN_CREATED: live(0), RUN_ATTEMPT: '1' })), '');
  put('live-nightly-macos.yml.json', [{ databaseId: 61, status: 'in_progress', attempt: 2 }]);
  put('jobs-61.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/3', conclusion: 'success' }] });
  t('DS-1954 AC4 alarm: the second attempt passing closes it, its own row lagging', wrote(cli(['alarm'], { ...early, RUN_CONCLUSION: 'success', RUN_ATTEMPT: '2' })), 'comment,close');
  put('live-nightly-macos.yml.json', []);

  // DS-1359: pushes to main share one tests group too, so a waiting tests run can be replaced.
  const testsCut = (id) => ({ RUN_ID: id, RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: `u${id}`, RUN_SHA: '3333333', RUN_CONCLUSION: 'cancelled', RUN_CREATED: live(0) });
  put('jobs-30.json', { jobs: [] });
  put('jobs-31.json', { jobs: [{ name: 'plan', conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'shard 1/6', conclusion: 'cancelled', steps: [{ name: 'Set up job' }] }] });
  const redCut = cli(['alarm'], testsCut('30'));
  t('DS-1359 alarm: a replaced tests run adds no comment to the open issue', [redCut.gh.some((l) => l.startsWith('issue comment')), redCut.gh.includes('issue edit 9 --add-assignee owner1')].join(), 'false,true');
  t('DS-1359 alarm: a tests run cancelled after its jobs started still comments', cli(['alarm'], testsCut('31')).gh.some((l) => l.startsWith('issue comment 9 --body **tests** finished **cancelled** on main')), true);
  put('runs-nightly-macos.yml.json', [{ databaseId: 10, conclusion: 'success', event: 'push', url: 'u10', headSha: '0000000', createdAt: live(3) }]);
  const greenCut = cli(['alarm'], testsCut('30'));
  t('DS-1359 alarm: the issue closes without naming a replaced tests run as passing', [greenCut.gh.includes('issue close 9'), greenCut.gh.some((l) => /^issue comment 9 --body Green again: the latest/.test(l))].join(), 'true,true');
  put('issues.json', []);

  // 60 runs replaced before any shard started fill the first page and more; the green run is 61st.
  const replacedRuns = Array.from({ length: 60 }, (_, i) => ({ databaseId: 400 + i, conclusion: 'cancelled', event: 'push', url: `u${400 + i}`, headSha: '2222222', createdAt: live(0.1 * (i + 1)) }));
  for (const c of replacedRuns) put(`jobs-${c.databaseId}.json`, { jobs: [] });
  put('runs-nightly-macos.yml.json', replacedRuns.slice(0, 50));
  put('runs-nightly-macos.yml-500.json', [...replacedRuns, { databaseId: 3, conclusion: 'success', event: 'push', url: 'u3', headSha: 'ddddddd', createdAt: live(7) }]);
  const past = cli(['alarm']);
  t('DS-1340 AC2 alarm: past 60 runs replaced before any shard started, the green run is found', `${/^macOS: success at ddddddd u3$/m.test(past.out)} ${past.gh.some((l) => l.startsWith('issue create'))}`, 'true false');
  rmSync(join(T, 'runs-nightly-macos.yml-500.json'));

  // A quiet main: the first page is 50 skips of the commit the lane last tested, and the run that tested
  // it is on the next page.
  const skips = Array.from({ length: 50 }, (_, i) => ({ databaseId: 200 + i, conclusion: 'success', event: 'schedule', url: `u${200 + i}`, headSha: 'ddddddd', createdAt: live(1 + 6 * i) }));
  for (const s of skips) put(`jobs-${s.databaseId}.json`, { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard', conclusion: 'skipped' }] });
  put('runs-nightly-macos.yml.json', skips);
  put('runs-nightly-macos.yml-500.json', [...skips, { databaseId: 3, conclusion: 'success', event: 'schedule', url: 'u3', headSha: 'ddddddd', createdAt: live(305) }]);
  const quiet = cli(['alarm']);
  t('DS-1308 alarm: past 50 skips, the next page finds the run that tested main, still fresh', `${/^macOS: success at ddddddd u3$/m.test(quiet.out)} ${quiet.gh.some((l) => l.startsWith('issue create'))}`, 'true false');
  t('DS-1308 alarm: each run\'s jobs are read once across pages', quiet.gh.filter((l) => l.startsWith('run view')).length, 51);
  rmSync(join(T, 'runs-nightly-macos.yml-500.json'));

  put('runs-nightly-macos.yml.json', [{ databaseId: 3, conclusion: 'success', event: 'schedule', url: 'u3', headSha: 'ddddddd', createdAt: live(30) }]);
  t('DS-1308 AC2 nightly-due: main is the commit last tested, skip', cli(['nightly-due', '--head', 'ddddddd', '--github-output']).out.trim(), 'due=false');
  t('nightly-due: writes the output', readFileSync(join(T, 'out'), 'utf8'), 'due=false\n');
  t('DS-1308 AC1 nightly-due: main moved, run it', cli(['nightly-due', '--head', 'eeeeeee']).out.trim(), 'due=true');
  // runs-tests.yml.json: the newest completed tests push run, then one that passed.
  const testsRuns = readFileSync(join(T, 'runs-tests.yml.json'), 'utf8');
  put('runs-tests.yml.json', [{ databaseId: 41, conclusion: 'cancelled', event: 'push', url: 'u41', headSha: 'eeeeeee', createdAt: live(1) }, { databaseId: 40, conclusion: 'success', event: 'push', url: 'u40', headSha: 'ddddddd', createdAt: live(2) }]);
  const tgt = cli(['nightly-target', '--head', 'fffffff', '--github-output']);
  t('DS-1494 AC2 nightly-target: the newest commit whose tests push run passed', `${tgt.out.trim()} ${readFileSync(join(T, 'out'), 'utf8').trim().split('\n').pop()}`, 'sha=ddddddd sha=ddddddd');
  t('DS-1494 AC2 nightly-target: reads main\'s completed tests push runs', tgt.gh.some((l) => l.startsWith('run list --workflow tests.yml --branch main --status completed --event push')), true);
  writeFileSync(join(T, 'runs-tests.yml.json'), testsRuns);
  // Newest first: a run replaced before its shards started, then a red run whose shards ran, on main's head.
  put('runs-nightly-macos.yml.json', [
    { databaseId: 13, conclusion: 'cancelled', event: 'schedule', url: 'u13', headSha: 'eeeeeee', createdAt: live(1) },
    { databaseId: 12, conclusion: 'failure', event: 'schedule', url: 'u12', headSha: 'eeeeeee', createdAt: live(7) },
    { databaseId: 3, conclusion: 'success', event: 'schedule', url: 'u3', headSha: 'ddddddd', createdAt: live(30) },
  ]);
  put('jobs-13.json', { jobs: [] });
  put('jobs-12.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success', steps: [{ name: 'Set up job' }] }, { name: 'macOS shard 1/4', conclusion: 'failure', steps: [{ name: 'Set up job' }] }] });
  const red12 = cli(['nightly-due', '--head', 'eeeeeee']);
  t('DS-1308 AC2 nightly-due: past a replaced run, a red run tested main\'s head, skip', red12.out.trim(), 'due=false');
  t('DS-1308 nightly-due: reads jobs only until the run that tested a commit', red12.gh.filter((l) => l.startsWith('run view')).join(' | '), 'run view 13 --json jobs | run view 12 --json jobs');

  // A 5xx on a read is retried, a 4xx is not, and a later alarm run records the failure an earlier one missed.
  const flaky = (id, code, limit) => { writeFileSync(join(T, `flaky-${id}`), '0'); writeFileSync(join(T, `flaky-${id}.limit`), String(limit)); writeFileSync(join(T, `flaky-${id}.code`), code); };
  const fail = { databaseId: 31, conclusion: 'failure', event: 'push', url: 'u31', headSha: '3131313', createdAt: live(1) };
  put('runs-tests.yml.json', [fail]);
  put('runs-nightly-macos.yml.json', [{ databaseId: 3, conclusion: 'success', event: 'push', url: 'u3', headSha: 'ddddddd', createdAt: live(1) }]);
  put('jobs-3.json', { jobs: [{ name: PLAN_JOB, conclusion: 'success' }, { name: 'macOS shard 1/4', conclusion: 'success' }] });
  put('issues.json', [{ number: 9, body: 'opened', created_at: live(5) }]);
  const trig = { RUN_ID: '31', RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: 'u31', RUN_SHA: '3131313', RUN_CONCLUSION: 'failure', RUN_CREATED: live(1) };
  const views = () => readFileSync(LOG, 'utf8').split('\n').filter((l) => l === 'run view 3 --json jobs').length;
  const raw = (extra) => spawnSync(process.execPath, [SCRIPT, 'alarm'], { encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, GH_REPO: 'acme/x', OWNER: 'owner1', RETRY_WAIT_MS: '0', ...extra } });
  flaky(3, '502', 1);
  const r1 = cli(['alarm'], trig);
  t('DS-1385 AC1 a 502 on a jobs read, then success: the failure is recorded, the step passes', [views(), r1.gh.some((l) => /^issue comment 9 --body \*\*tests\*\* finished \*\*failure\*\* on main at 3131313: u31/.test(l))].join(), '2,true');
  flaky(3, '502', 99);
  writeFileSync(LOG, '');
  const r2 = raw(trig);
  t('DS-1385 AC2 every attempt 502: 4 attempts, then non-zero naming the read', [views(), r2.status, /gh run view 3 --json jobs failed after 4 attempts/.test(r2.stderr)].join(), '4,1,true');
  flaky(3, '404', 99);
  writeFileSync(LOG, '');
  const r3 = raw(trig);
  t('DS-1385 AC4 a 404 is not retried', [views(), r3.status].join(), '1,1');
  rmSync(join(T, 'flaky-3'));
  // The earlier alarm run for run 31 died: the next one (run 32 passed) finds 31 named nowhere on the issue.
  put('runs-tests.yml.json', [{ databaseId: 32, conclusion: 'success', event: 'push', url: 'u32', headSha: '3232323', createdAt: live(0.5) }, fail]);
  const late = /^issue comment 9 --body \*\*tests\*\* finished \*\*failure\*\* on main at 3131313: u31\n\nRecorded late/m;
  t('DS-1385 AC3 a later alarm run records the failed run an earlier one missed', cli(['alarm'], { RUN_ID: '32', RUN_NAME: 'tests', RUN_EVENT: 'push', RUN_URL: 'u32', RUN_SHA: '3232323', RUN_CONCLUSION: 'success', RUN_CREATED: live(0.5) }).gh.join('\n').match(late) !== null, true);
  t('DS-1385 AC3 the daily check records it too', cli(['alarm']).gh.join('\n').match(late) !== null, true);
  writeFileSync(join(T, 'comments.txt'), 'tests failed: u31\n');
  const commented = cli(['alarm']);
  t('DS-1385 AC3 a run a comment already names is not recorded again', commented.gh.some((l) => /Recorded late/.test(l)), false);
  t('DS-1385 AC3 every page of the issue\'s comments is read', commented.gh.some((l) => /^api repos\/\{owner\}\/\{repo\}\/issues\/9\/comments\?per_page=100 --paginate/.test(l)), true);
  rmSync(join(T, 'comments.txt'));
  // A run that failed after the one the issue names but before the issue opened (two pushes overlapped) is recorded too.
  put('runs-tests.yml.json', [{ databaseId: 32, conclusion: 'success', event: 'push', url: 'u32', headSha: '3232323', createdAt: live(0.5) }, fail, { databaseId: 30, conclusion: 'success', event: 'push', url: 'u30', headSha: '3030303', createdAt: live(2) }]);
  put('issues.json', [{ number: 9, body: 'opened: u30', created_at: live(0.8) }]);
  t('DS-1385 AC3 a run that failed after the run the issue names but before it opened is recorded', cli(['alarm']).gh.join('\n').match(late) !== null, true);
  // A comment that cannot be posted fails the alarm before the trigger's comment, which would name a newer run and hide this one.
  put('runs-tests.yml.json', [fail, { databaseId: 29, conclusion: 'failure', event: 'push', url: 'u29', headSha: '2929292', createdAt: live(1.5) }, { databaseId: 28, conclusion: 'success', event: 'push', url: 'u28', headSha: '2828282', createdAt: live(3) }]);
  put('issues.json', [{ number: 9, body: 'opened: u28', created_at: live(5) }]);
  writeFileSync(join(T, 'comment-fails'), '');
  writeFileSync(LOG, '');
  const unposted = raw(trig);
  rmSync(join(T, 'comment-fails'));
  t('DS-1385 AC3 a comment that fails to post fails the alarm and leaves the trigger\'s comment for the next run', [unposted.status, /^issue comment 9 --body \*\*tests\*\* finished \*\*failure\*\* on main at 3131313: u31\n(?!\nRecorded)/m.test(readFileSync(LOG, 'utf8'))].join(), '1,false');
  put('issues.json', [{ number: 9, body: 'opened: u28', created_at: live(5) }]);
  const again = cli(['alarm'], trig).gh.join('\n');
  t('DS-1385 AC3 the next alarm run then records both', [again.includes(': u29\n\nRecorded late'), again.includes('on main at 3131313: u31\n\nRed now')].join(), 'true,true');
  put('runs-tests.yml.json', [fail, { databaseId: 30, conclusion: 'failure', event: 'push', url: 'u30', headSha: '3030303', createdAt: live(9) }]);
  put('issues.json', [{ number: 9, body: 'opened: u31', created_at: live(5) }]);
  t('DS-1385 AC3 a run older than the one the issue names is not recorded', cli(['alarm']).gh.some((l) => /Recorded late/.test(l)), false);
  put('issues.json', []);
  put('runs-tests.yml.json', [{ databaseId: 1, conclusion: 'success', event: 'push', url: 'u1', headSha: 'aaaaaaa', createdAt: live(1) }]);

  // The record job's issues, from a push run's shard results: no ci-slow issue open, a ci-flaky one is.
  const RES = join(T, 'results'); mkdirSync(RES);
  writeFileSync(join(RES, 'shard-1.txt'), 'rc=0\nfailed=\nflaked=test_b.sh\nslow=test_a.mjs=41.250/30\n');
  writeFileSync(join(RES, 'shard-2.txt'), 'rc=0\nfailed=\nflaked=\nslow=\n');
  writeFileSync(join(RES, 'bash32-1.txt'), 'rc=0\nfailed=\nflaked=test_c.sh\nslow=\n');
  writeFileSync(join(RES, 'durations-1.json'), '{}');
  put('issues-slow.json', []); put('issues-flaky.json', [{ number: 12 }]);
  const s = cli(['suites', RES], { RUN_URL: 'https://x/runs/9', RUN_SHA: 'abcdef0123' });
  const created = s.gh.filter((l) => l.startsWith('issue create'));
  const all = s.gh.join('\n');
  t('DS-927 AC8 a suite over budget opens one ci-slow issue, assigned to the owner', [created.length, /^issue create --label ci-slow --title slow suites: over their CPU budget on main --body [^]*?\n- test_a\.mjs: 41\.250 CPU seconds, budget 30$/m.test(all), s.gh.includes('issue edit 42 --add-assignee owner1')].join(), '1,true,true');
  t('DS-927 AC8 and no ci-main-red issue', /ci-main-red/.test(all), false);
  t('DS-927 AC9 a flaked suite comments on the open ci-flaky issue, naming it, assigned to the owner', [/^issue comment 12 --body [^]*?\n- test_b\.sh$/m.test(all), s.gh.includes('issue edit 12 --add-assignee owner1')].join(), 'true,true');
  t('DS-1312 a suite flaked in a bash 3.2 shard is named on the ci-flaky issue too', /^issue comment 12 --body [^]*?\n- test_b\.sh\n- test_c\.sh$/m.test(all), true);
  // gh's answer for the ci-slow issue cannot be read: the ci-flaky issue is still updated, and the step fails.
  writeFileSync(join(T, 'issues-slow.json'), 'not json');
  forget();
  writeFileSync(LOG, '');
  const broken = spawnSync(process.execPath, [SCRIPT, 'suites', RES], { encoding: 'utf8', env: { PATH: `${BIN}:${process.env.PATH}`, GH_REPO: 'acme/x', OWNER: 'owner1', RUN_URL: 'https://x/runs/9', RUN_SHA: 'abcdef0123' } });
  t('DS-927 AC8 AC9 a ci-slow issue gh cannot update still lets the ci-flaky one be updated, and fails', [broken.status, /^ci-slow: could not open or update its issue/m.test(broken.stdout), /^issue comment 12 /m.test(readFileSync(LOG, 'utf8'))].join(), '1,true,true');
  writeFileSync(join(RES, 'shard-1.txt'), 'rc=0\nfailed=\nflaked=\nslow=\n');
  writeFileSync(join(RES, 'bash32-1.txt'), 'rc=0\nfailed=\nflaked=\nslow=\n');
  t('DS-927 AC8 AC9 a run with nothing slow or flaked touches no issue', cli(['suites', RES]).gh.filter((l) => /^(issue|label)/.test(l)).length, 0);

  // DS-1519 AC3 fixture-dates: a tree with one reasoned timestamp 10 days out, read at a fixed clock.
  const FT = join(T, 'tree'); mkdirSync(join(FT, 'tests'), { recursive: true });
  writeFileSync(join(FT, 'tests', 'test_a.mjs'), "const now = Date.now();\nconst AT = '2020-01-11T00:00:00Z'; // fixture-date-ok: a label\n");
  const fenv = { FIXTURE_DATES_ROOT: FT, FIXTURE_DATES_NOW: '2020-01-01T00:00:00Z' };
  put('issues-fixture.json', []);
  const f1 = cli(['fixture-dates'], fenv);
  t('DS-1519 AC3 fixture-dates opens a fixture-expiry issue naming it, assigned to the owner', [/^issue create --label fixture-expiry --title fixture timestamps going off within 30 days --body [^]*?- `tests\/test_a\.mjs:2 2020-01-11T00:00:00Z` comes on 2020-01-11/m.test(f1.gh.join('\n')), f1.gh.includes('issue edit 42 --add-assignee owner1')].join(), 'true,true');
  put('issues-fixture.json', [{ number: 15, body: '' }]);
  writeFileSync(join(T, 'comments.txt'), 'earlier comment naming nothing\n');
  const f2 = cli(['fixture-dates'], fenv);
  t('DS-1519 AC3 with one open that does not name it, fixture-dates extends it with a comment', /^issue comment 15 --body [^]*?test_a\.mjs:2 2020-01-11/m.test(f2.gh.join('\n')), true);
  writeFileSync(join(T, 'comments.txt'), `${stampKey({ file: 'tests/test_a.mjs', line: 2, ts: '2020-01-11T00:00:00Z' })}\n`);
  const f3 = cli(['fixture-dates'], fenv);
  t('DS-1519 AC3 one that names it already is left alone', [f3.gh.some((l) => /^issue (create|comment)/.test(l)), /#15 names each already/.test(f3.out)].join(), 'false,true');
  const f4 = cli(['fixture-dates'], { ...fenv, FIXTURE_DATES_NOW: '2019-11-01T00:00:00Z' });
  t('DS-1519 AC3 nothing within 30 days touches no issue', f4.gh.filter((l) => /^(issue|label|api)/.test(l)).length, 0);
  rmSync(join(T, 'comments.txt'), { force: true });
} finally { rmSync(T, { recursive: true, force: true }); }

console.log(fails ? `${fails} FAILED` : 'all ok');
process.exit(fails ? 1 : 0);
